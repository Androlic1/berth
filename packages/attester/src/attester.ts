import { Buffer } from 'buffer';
import {
  AttestOutcome,
  ReceiptStatus,
  BerthError,
  claimHash,
  errorText,
  scanDeposits,
  toClaim,
  toEventRef,
  type Deposit,
  type Berth,
} from '@berth/sdk';

/** What the attester remembers between runs. */
export interface AttesterState {
  /** Where the last scan stopped. */
  cursor?: string;
  /** Deposits that could not be reported yet and are tried again. */
  retry: StoredDeposit[];
  /** Deposits waiting in the contract's challenge window. */
  maturing: StoredDeposit[];
}

/** A deposit in a form that survives JSON. */
export type StoredDeposit = Omit<Deposit, 'amount' | 'id'> & {
  amount: string;
  id?: string;
  /** How many rounds have already failed to report it. */
  attempts?: number;
};

/** Loads and saves the attester's state. */
export interface StateStore {
  load(): Partial<AttesterState> | undefined;
  save(state: AttesterState): void;
}

export interface AttesterOptions {
  /** The deployment, with the attester's key as signer. */
  berth: Berth;
  /** Token contracts to watch. Leave empty to watch every token. */
  tokens?: string[];
  /**
   * Where the state is kept between runs. Omit to keep it in memory only.
   * `fileStore` from `@berth/attester/file` keeps it in a file.
   */
  store?: StateStore;
  /** First ledger to scan when there is no saved cursor. */
  startLedger?: number;
  /**
   * Rounds after which a deposit that still cannot be reported is given up
   * and listed as refused. Default 200.
   */
  maxAttempts?: number;
  log?: (line: string) => void;
  /** Replaces the global `fetch` for RPC reads, mainly for tests. */
  fetch?: typeof fetch;
}

export interface RoundResult {
  seen: number;
  credited: number;
  pending: number;
  recorded: number;
  /** Deposits the contract already had this attester's report for. */
  known: number;
  finalized: number;
  retrying: number;
  /** Deposits the contract will never accept from this attester. */
  refused: { deposit: Deposit; reason: string }[];
}

/**
 * Reports deposits to a Berth contract.
 *
 * Each round reads the transfer events that paid the contract since the
 * last round and attests every one of them. The contract makes this safe to
 * repeat: reporting a deposit twice changes nothing. So the attester keeps
 * no record of what it has reported, only a cursor, and after a crash it
 * resumes from the last saved cursor and re-reports at most one page.
 */
export class Attester {
  private state: AttesterState;
  private readonly log: (line: string) => void;

  constructor(private readonly options: AttesterOptions) {
    this.log = options.log ?? (() => {});
    this.state = { retry: [], maturing: [] };
    this.state = { ...this.state, ...options.store?.load() };
  }

  get cursor(): string | undefined {
    return this.state.cursor;
  }

  /**
   * One pass: scan, attest, finalize what has matured.
   *
   * With `rescan` the pass reads everything the RPC still has instead of
   * continuing from the cursor. That picks up deposits an earlier pass gave
   * up on, or a claim the admin reinstated. It costs only reads for
   * deposits the contract already knows.
   */
  async round(options: { rescan?: boolean } = {}): Promise<RoundResult> {
    const { berth } = this.options;
    const result: RoundResult = {
      seen: 0,
      credited: 0,
      pending: 0,
      recorded: 0,
      known: 0,
      finalized: 0,
      retrying: 0,
      refused: [],
    };

    const scan = await scanDeposits({
      rpcUrl: berth.network.rpcUrl,
      contractId: berth.contractId,
      tokens: this.options.tokens,
      cursor: options.rescan ? undefined : this.state.cursor,
      startLedger: this.options.startLedger ?? (await berth.since()),
      fetch: this.options.fetch,
    });
    result.seen = scan.deposits.length;
    if (scan.skippedTo !== undefined && this.state.cursor !== undefined && !options.rescan) {
      this.log(
        `GAP      the RPC no longer keeps events before ledger ${scan.skippedTo}; ` +
          'deposits made before it while this attester was not running were not seen and have to be reported by hand',
      );
    }

    const attempts = new Map<Deposit, number>();
    const queue: Deposit[] = [];
    for (const stored of this.state.retry) {
      const deposit = revive(stored);
      attempts.set(deposit, stored.attempts ?? 0);
      queue.push(deposit);
    }
    queue.push(...scan.deposits);
    const maxAttempts = this.options.maxAttempts ?? 200;
    const retry: StoredDeposit[] = [];
    const again = (deposit: Deposit, reason: string, label: string) => {
      const tried = (attempts.get(deposit) ?? 0) + 1;
      if (tried >= maxAttempts) {
        result.refused.push({ deposit, reason: `${reason}, given up after ${tried} rounds` });
        this.log(`GAVE UP  ${label}: ${reason}`);
      } else {
        retry.push({ ...store(deposit), attempts: tried });
        this.log(`retry    ${label}: ${reason}`);
      }
    };
    const maturing = this.state.maturing.map(revive);
    for (const deposit of queue) {
      const label = `${deposit.amount} of ${deposit.token} for id ${deposit.id ?? 'none'} (${deposit.event.txHash.slice(0, 8)})`;
      try {
        const claim = toClaim(deposit);
        // Reading is free, a transaction is not. Skip what the contract
        // already knows, so a restart with empty state costs nothing.
        const existing = await berth.receipt(claim.event);
        if (existing) {
          if (Buffer.from(existing.claim_hash).toString('hex') !== claimHash(claim)) {
            result.refused.push({ deposit, reason: 'ConflictingReceipt' });
            this.log(`REFUSED  ${label}: the contract accepted a different claim for this event`);
          } else {
            result.known += 1;
            if (existing.status === ReceiptStatus.Pending && !maturing.some((m) => same(m, deposit))) {
              maturing.push(deposit);
            }
          }
          continue;
        }
        const me = berth.signer?.publicKey();
        if (me && (await berth.approvals(claim)).includes(me)) {
          result.known += 1;
          continue;
        }
        const { value } = await berth.attest(claim);
        if (value === AttestOutcome.Credited) {
          result.credited += 1;
          this.log(`credited ${label}`);
        } else if (value === AttestOutcome.Pending) {
          result.pending += 1;
          maturing.push(deposit);
          this.log(`pending  ${label}`);
        } else {
          result.recorded += 1;
          this.log(`recorded ${label}, waiting for other attesters`);
        }
      } catch (error) {
        if (error instanceof BerthError) {
          if (error.errorName === 'NotBacked' || error.errorName === 'Paused') {
            // Not backed yet means an earlier credit used the surplus this
            // deposit should cover, or the RPC and the contract disagree
            // for a moment. Paused ends when the admin resumes. Try again.
            again(deposit, error.errorName, label);
          } else {
            result.refused.push({ deposit, reason: error.errorName });
            this.log(`REFUSED  ${label}: ${error.errorName}`);
          }
        } else {
          again(deposit, errorText(error), label);
        }
      }
    }

    const stillMaturing: Deposit[] = [];
    for (const deposit of maturing) {
      const event = toEventRef(deposit.event);
      try {
        const receipt = await berth.receipt(event);
        if (!receipt || receipt.status !== ReceiptStatus.Pending) continue;
        await berth.finalize(event);
        result.finalized += 1;
        this.log(`finalized ${deposit.event.txHash.slice(0, 8)}`);
      } catch (error) {
        stillMaturing.push(deposit);
        if (!(error instanceof BerthError && error.errorName === 'NotMature')) {
          this.log(`finalize ${deposit.event.txHash.slice(0, 8)}: ${errorText(error)}`);
        }
      }
    }

    result.retrying = retry.length;
    this.state = {
      cursor: scan.cursor,
      retry,
      maturing: stillMaturing.map(store),
    };
    this.save();
    return result;
  }

  /**
   * Runs rounds until `signal` aborts. Every `rescanEvery` rounds (default
   * 120, 0 for never) the round is a full rescan.
   */
  async run(intervalMs: number, signal?: AbortSignal, rescanEvery = 120): Promise<void> {
    for (let count = 1; !signal?.aborted; count += 1) {
      try {
        await this.round({ rescan: rescanEvery > 0 && count % rescanEvery === 0 });
      } catch (error) {
        this.log(`round failed: ${errorText(error)}`);
      }
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', wake);
          resolve();
        };
        const timer = setTimeout(wake, intervalMs);
        signal?.addEventListener('abort', wake, { once: true });
      });
    }
  }

  private save(): void {
    this.options.store?.save(this.state);
  }
}

function same(a: Deposit, b: Deposit): boolean {
  return a.event.txHash === b.event.txHash && a.event.eventIndex === b.event.eventIndex;
}

function store(deposit: Deposit): StoredDeposit {
  return { ...deposit, amount: deposit.amount.toString(), id: deposit.id?.toString() };
}

function revive(stored: StoredDeposit): Deposit {
  return {
    ...stored,
    amount: BigInt(stored.amount),
    id: stored.id === undefined ? undefined : BigInt(stored.id),
  };
}
