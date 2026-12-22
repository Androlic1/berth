import { errorText, scanContractEvents, invoiceLabel, isInvoiceId, type DecodedEvent } from '@berth/sdk';
import { deliverQueue, type Queued } from './outbox.js';

export { signNotice, verifyNotice } from './outbox.js';

/**
 * What a merchant's server receives when something happens in the contract.
 * Amounts and ids are decimal strings, because JSON numbers cannot hold them.
 */
export interface Notice {
  /** Unique per ledger event. The same notice is never a different event. */
  id: string;
  /** The contract's event name, e.g. `invoice_paid`. */
  type: string;
  contract: string;
  ledger: number;
  txHash: string;
  /** When the ledger closed, ISO 8601. */
  at: string;
  data: Record<string, string | number | boolean | null>;
}

export interface NotifierState {
  cursor?: string;
  queue: Queued[];
}

export interface NotifierStore {
  load(): Partial<NotifierState> | undefined;
  save(state: NotifierState): void;
}

export interface NotifierOptions {
  rpcUrl: string;
  contractId: string;
  /** Where notices are posted. */
  url: string;
  /** Shared with the receiver, who uses it to check the signature. */
  secret: string;
  /** Event names to send. Omit for the default set, `['*']` for all. */
  types?: string[];
  /** Where the cursor and undelivered notices are kept between runs. */
  store?: NotifierStore;
  /** First ledger to read when there is no saved cursor. */
  startLedger?: number;
  /** Deliveries after which a notice is dropped. Default 30, about a day. */
  maxAttempts?: number;
  log?: (line: string) => void;
  /** Replaces `fetch` for reading events, mainly for tests. */
  fetch?: typeof fetch;
  /** Replaces `fetch` for posting notices, mainly for tests. */
  post?: typeof fetch;
}

export interface NotifierRound {
  /** New events that became notices. */
  read: number;
  delivered: number;
  /** Refused or unreachable this round, kept for a later try. */
  failed: number;
  /** Waiting for their next try. */
  waiting: number;
  /** Given up for good. */
  dropped: number;
  /** Set when the events could not be read this round. */
  readError?: string;
}

/** Events a merchant usually wants to hear about. */
/** Every event the contract writes, by the name a notice carries as its type. */
export const EVENT_TYPES = [
  'account_opened',
  'owner_changed',
  'deposited',
  'credited',
  'unmatched',
  'attested',
  'receipt_pending',
  'receipt_credited',
  'receipt_rejected',
  'claim_reinstated',
  'withdrawn',
  'transferred',
  'approved',
  'invoice_created',
  'invoice_payment',
  'invoice_paid',
  'invoice_closed',
  'invoice_refunded',
  'invoice_swept',
  'invoice_returned',
  'config_changed',
  'attesters_changed',
  'admin_changed',
  'paused_changed',
  'upgraded',
  'rule_set',
  'rule_cleared',
  'forwarded',
  'forward_failed',
  'subscribed',
  'subscription_charged',
  'subscription_cancelled',
  'guardian_changed',
  'recovery_started',
  'admin_proposed',
  'drop_code_set',
];

export const DEFAULT_TYPES = [
  'invoice_paid',
  'invoice_payment',
  'invoice_returned',
  'invoice_closed',
  'credited',
  'unmatched',
  'subscribed',
  'subscription_charged',
  'subscription_cancelled',
  'forwarded',
  'forward_failed',
];

/** Names of the topics each event carries after its own name. */
const TOPICS: Record<string, string[]> = {
  account_opened: ['id'],
  owner_changed: ['id'],
  credited: ['id', 'token'],
  unmatched: ['id', 'token'],
  attested: ['claim_hash'],
  receipt_pending: ['claim_hash'],
  receipt_credited: ['claim_hash'],
  receipt_rejected: ['claim_hash'],
  claim_reinstated: ['claim_hash'],
  withdrawn: ['id', 'token'],
  transferred: ['from', 'to'],
  approved: ['id', 'spender'],
  invoice_created: ['invoice', 'merchant'],
  invoice_payment: ['invoice'],
  invoice_paid: ['invoice', 'merchant'],
  invoice_closed: ['invoice'],
  invoice_refunded: ['invoice'],
  invoice_swept: ['invoice'],
  invoice_returned: ['invoice'],
  rule_set: ['id'],
  rule_cleared: ['id'],
  forwarded: ['id', 'token'],
  forward_failed: ['id', 'token'],
  subscribed: ['payer', 'number'],
  subscription_charged: ['payer', 'number'],
  subscription_cancelled: ['payer', 'number'],
};

/** Turns a contract event into the notice a receiver gets. */
export function toNotice(contract: string, event: DecodedEvent): Notice {
  const data: Notice['data'] = {};
  const names = TOPICS[event.name] ?? [];
  event.topics.forEach((value, i) => {
    data[names[i] ?? `topic${i}`] = plain(value);
  });
  if (event.data && typeof event.data === 'object' && !(event.data instanceof Uint8Array)) {
    for (const [key, value] of Object.entries(event.data as Record<string, unknown>))
      data[key] = plain(value);
  } else if (event.data !== undefined && event.data !== null) {
    data.value = plain(event.data);
  }
  // An invoice id is a large number; its short name is what people use.
  const invoice =
    typeof data.invoice === 'string' && /^\d+$/.test(data.invoice) ? BigInt(data.invoice) : undefined;
  if (invoice !== undefined && isInvoiceId(invoice)) data.invoice_name = invoiceLabel(invoice);
  return {
    id: event.id,
    type: event.name,
    contract,
    ledger: event.ledger,
    txHash: event.txHash,
    at: event.closedAt,
    data,
  };
}

function plain(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Array.from(value, (b) => b.toString(16).padStart(2, '0')).join('');
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
}

/**
 * Tells a merchant's server what happened in the contract.
 *
 * Each round reads the contract's new events and posts every one of them
 * as a signed JSON notice. A notice the receiver does not answer with a 2xx
 * status is kept and tried again later, with growing pauses, so a receiver
 * that is down for an hour misses nothing. Delivery is at least once: the
 * receiver should treat a notice id it has already seen as done.
 */
export class Notifier {
  private state: NotifierState;
  private readonly log: (line: string) => void;

  constructor(private readonly options: NotifierOptions) {
    const loaded = options.store?.load();
    this.state = { cursor: loaded?.cursor, queue: loaded?.queue ?? [] };
    this.log = options.log ?? (() => {});
  }

  /** Notices not delivered yet. */
  get pending(): number {
    return this.state.queue.length;
  }

  async round(now = Date.now()): Promise<NotifierRound> {
    const { options } = this;
    const result: NotifierRound = { read: 0, delivered: 0, failed: 0, waiting: 0, dropped: 0 };
    const started = Date.now();
    const queue = [...this.state.queue];
    let cursor = this.state.cursor;
    try {
      const page = await scanContractEvents({
        rpcUrl: options.rpcUrl,
        contractId: options.contractId,
        cursor,
        startLedger: options.startLedger ?? 1,
        fetch: options.fetch,
      });
      if (page.skippedTo !== undefined && cursor !== undefined) {
        this.log(
          `GAP      the RPC no longer keeps events before ledger ${page.skippedTo}; ` +
            'anything that happened between the last run and that ledger was not sent',
        );
      }
      const types = options.types ?? DEFAULT_TYPES;
      const all = types.includes('*');
      for (const event of page.decoded) {
        if (!all && !types.includes(event.name)) continue;
        queue.push({ notice: toNotice(options.contractId, event), attempts: 0, notBefore: 0 });
        result.read += 1;
      }
      cursor = page.cursor;
    } catch (error) {
      // Reading failed. What is already queued is still delivered.
      result.readError = errorText(error);
      this.log(`read failed: ${result.readError}`);
    }
    // Saved before anything is posted: a crash now repeats a delivery, it
    // never loses one.
    this.state = { cursor, queue };
    this.save();

    const sent = await deliverQueue(queue, options, now, started, this.log);
    result.delivered = sent.delivered;
    result.failed = sent.failed;
    result.waiting = sent.waiting;
    result.dropped = sent.dropped;
    const left = sent.left;
    this.state = { cursor, queue: left };
    this.save();
    return result;
  }

  /** Runs rounds until `signal` aborts. */
  async run(intervalMs: number, signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted) {
      try {
        await this.round();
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
