import {
  InvoiceStatus,
  ReceiptStatus,
  claimHash,
  scanDeposits,
  toClaim,
  toEventRef,
  type Berth,
  type Invoice,
} from '@berth/sdk';

/** What an invoice still needs, as the ledger shows it at this moment. */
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

/**
 * Reads from the ledger what is left to pay on an invoice. A page shows
 * what it read some seconds ago, and a wallet can take minutes to answer,
 * so this is asked again right before a payment is sent. It counts money
 * that is already on its way: waiting at the drop address, or sent to the
 * W address and not reported by the attesters yet.
 *
 * Any read that fails makes the whole call fail. An amount that could not
 * be read is not zero, and a payment sent on a guess could pay twice.
 */
export async function leftToPay(berth: Berth, id: bigint, hasDrop: boolean): Promise<Due> {
  const [invoice, scan] = await Promise.all([
    berth.invoice(id),
    berth
      .since()
      .then((startLedger) =>
        scanDeposits({ rpcUrl: berth.network.rpcUrl, contractId: berth.contractId, startLedger }),
      ),
  ]);
  if (!invoice) throw new Error('this invoice is not on the ledger');
  const mine = scan.deposits.filter((deposit) => deposit.id === id && deposit.token === invoice.token);
  const [atDrop, waiting] = await Promise.all([
    hasDrop ? berth.collectable(id, invoice.token) : Promise.resolve(0n),
    Promise.all(
      mine.map(async (deposit) => {
        const receipt = await berth.receipt(toEventRef(deposit.event));
        if (receipt) return receipt.status === ReceiptStatus.Pending ? deposit.amount : 0n;
        // A deposit the operator refused stays uncredited; it is not on its way.
        return (await berth.isRejected(claimHash(toClaim(deposit)))) ? 0n : deposit.amount;
      }),
    ),
  ]);
  const onWay = waiting.reduce((sum, amount) => sum + amount, 0n);
  const open = invoice.status === InvoiceStatus.Open;
  const due = invoice.amount > invoice.received ? invoice.amount - invoice.received : 0n;
  const covered = atDrop + onWay;
  const left = open && due > covered ? due - covered : 0n;
  return { invoice, open, due, atDrop, onWay, left };
}

/** Says, in the payer's words, why a payment of `amount` should not be sent now. Undefined when it should. */
export function whyNot(now: Due, amount: bigint, show: (units: bigint) => string): string | undefined {
  if (now.left >= amount) return undefined;
  if (!now.open) return 'This invoice has closed in the meantime, so nothing was sent.';
  if (now.due === 0n) return 'This invoice was paid in the meantime, so nothing was sent.';
  if (now.onWay > 0n) {
    return `${show(now.onWay)} for this invoice is on the ledger and waiting to be credited, so nothing was sent. The page shows what is left once it is.`;
  }
  if (now.atDrop > 0n) {
    return `${show(now.atDrop)} is waiting at the drop address of this invoice, so nothing was sent. The page now shows what is left to pay.`;
  }
  return 'Less is due on this invoice than a moment ago, so nothing was sent. The page now shows what is left to pay.';
}

/** The message for a ledger that could not be read just before a payment. */
export const UNREADABLE =
  'What is due could not be read from the ledger just now, so nothing was sent. Try again in a moment.';
