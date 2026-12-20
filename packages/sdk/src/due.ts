import { InvoiceStatus, ReceiptStatus, type Invoice, type Receipt } from './bindings.js';
import type { Deposit } from './deposits.js';

/** What an invoice still needs, as the ledger shows it at one moment. */
export interface Due {
  invoice: Invoice;
  /** The invoice takes payments: it is open. */
  open: boolean;
  /** Amount of the invoice not credited yet. */
  due: bigint;
  /** Waiting at the invoice's drop address, sent there and not collected. */
  atDrop: bigint;
  /** Sent to the invoice's W address, on the ledger, and not credited yet. */
  onWay: bigint;
  /** What is left to pay once both of those are credited. Zero for a closed invoice. */
  left: bigint;
}

/** A value read from the ledger, and the ledger the server answered from (0 when it did not say). */
export interface At<T> {
  value: T;
  ledger: number;
}

/** The separate reads `readDue` puts together. `Berth.dueReads` gives the real ones. */
export interface DueReads {
  invoice(): Promise<At<Invoice | undefined>>;
  /** Every plain transfer to the invoice's W address, in any token. */
  deposits(): Promise<At<Deposit[]>>;
  /** What waits at the invoice's drop address in `token`. Left out where drop addresses are off. */
  atDrop?(token: string): Promise<At<bigint>>;
  receipt(deposit: Deposit): Promise<At<Receipt | undefined>>;
  /** Whether the operator refused to credit the deposit. */
  rejected(deposit: Deposit): Promise<At<boolean>>;
}

/** Thrown when an invoice kept changing on the ledger for as long as it was read. */
export class StillChanging extends Error {
  constructor() {
    super('the invoice kept changing on the ledger while it was read; nothing can be said about what is due');
    this.name = 'StillChanging';
  }
}

/**
 * Works out what is left to pay on an invoice from several reads of the
 * ledger. It counts money that is already on its way: waiting at the drop
 * address, or sent to the W address and not credited yet.
 *
 * The reads are separate requests, and the ledger moves between them. A
 * collect that lands after the invoice was read and before its drop
 * address is read would show an invoice with nothing credited next to an
 * empty drop address, and the sum would ask for money that has just been
 * paid. So the invoice is read first and last, and the answer is given
 * only when both reads agree and every read in between comes from a ledger
 * no older than the first read and no newer than the last. Money can leave
 * the drop address or the waiting deposits only by being credited to the
 * invoice, so an unchanged invoice means the amounts read in between belong
 * with it. A read from before the first one proves nothing of the kind: a
 * server that is behind would still show an empty drop address after the
 * payment arrived. Otherwise everything is read again, and after `attempts`
 * rounds the call fails.
 *
 * Any read that fails makes the whole call fail. An amount that could not
 * be read is not zero, and a payment sent on a guess could pay twice.
 */
export async function readDue(reads: DueReads, attempts = 4, pauseMs = 500): Promise<Due> {
  for (let attempt = 1; ; attempt += 1) {
    const [first, scan] = await Promise.all([reads.invoice(), reads.deposits()]);
    if (!first.value) throw new Error('this invoice is not on the ledger');
    const token = first.value.token;
    const [drop, waiting] = await Promise.all([
      reads.atDrop?.(token),
      Promise.all(
        scan.value
          .filter((deposit) => deposit.token === token)
          .map(async (deposit): Promise<{ value: bigint; ledgers: number[] }> => {
            const receipt = await reads.receipt(deposit);
            if (receipt.value) {
              const pending = receipt.value.status === ReceiptStatus.Pending;
              return { value: pending ? deposit.amount : 0n, ledgers: [receipt.ledger] };
            }
            // A deposit the operator refused stays uncredited; it is not on its way.
            const rejected = await reads.rejected(deposit);
            // Both reads decided this, so both are held to the bounds below.
            return {
              value: rejected.value ? 0n : deposit.amount,
              ledgers: [receipt.ledger, rejected.ledger],
            };
          }),
      ),
    ]);
    const last = await reads.invoice();
    const between = [scan.ledger, ...(drop ? [drop.ledger] : []), ...waiting.flatMap((read) => read.ledgers)];
    const invoice = last.value;
    if (
      invoice &&
      invoice.status === first.value.status &&
      invoice.received === first.value.received &&
      invoice.amount === first.value.amount &&
      invoice.token === token &&
      first.ledger <= Math.min(...between) &&
      last.ledger >= Math.max(...between)
    ) {
      const atDrop = drop?.value ?? 0n;
      const onWay = waiting.reduce((sum, read) => sum + read.value, 0n);
      const open = invoice.status === InvoiceStatus.Open;
      const due = invoice.amount > invoice.received ? invoice.amount - invoice.received : 0n;
      const covered = atDrop + onWay;
      return { invoice, open, due, atDrop, onWay, left: open && due > covered ? due - covered : 0n };
    }
    if (attempt >= attempts) throw new StillChanging();
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}
