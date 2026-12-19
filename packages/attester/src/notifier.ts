import { scanContractEvents, invoiceLabel, isInvoiceId, type DecodedEvent } from '@berth/sdk';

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

interface Queued {
  notice: Notice;
  attempts: number;
  /** Unix milliseconds before which it is not tried again. */
  notBefore: number;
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

async function hmac(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The `Berth-Signature` header for a body sent at `timestamp` (Unix seconds). */
export async function signNotice(secret: string, timestamp: number, body: string): Promise<string> {
  return `t=${timestamp},v1=${await hmac(secret, `${timestamp}.${body}`)}`;
}

/**
 * For the receiver: true when `header` is a signature of exactly `body`
 * made with `secret` no more than `toleranceSeconds` ago. Pass the raw
 * request body, before any JSON parsing.
 */
export async function verifyNotice(
  secret: string,
  header: string | null | undefined,
  body: string,
  toleranceSeconds = 300,
  now = Date.now(),
): Promise<boolean> {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!match) return false;
  const timestamp = Number(match[1]);
  if (Math.abs(now / 1000 - timestamp) > toleranceSeconds) return false;
  const expected = await hmac(secret, `${timestamp}.${body}`);
  // Compare without stopping at the first difference.
  let difference = 0;
  for (let i = 0; i < expected.length; i += 1) difference |= expected.charCodeAt(i) ^ match[2]!.charCodeAt(i);
  return difference === 0;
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
      result.readError = error instanceof Error ? error.message : String(error);
      this.log(`read failed: ${result.readError}`);
    }
    // Saved before anything is posted: a crash now repeats a delivery, it
    // never loses one.
    this.state = { cursor, queue };
    this.save();

    const maxAttempts = options.maxAttempts ?? 30;
    const left: Queued[] = [];
    for (const item of queue) {
      if (item.notBefore > now) {
        left.push(item);
        result.waiting += 1;
        continue;
      }
      // Signed with the time of this post, not of the start of the round:
      // a long round must not produce signatures a receiver finds too old.
      const problem = await this.deliver(item.notice, now + (Date.now() - started));
      if (problem === undefined) {
        result.delivered += 1;
        this.log(`delivered ${item.notice.type} ${item.notice.id}`);
        continue;
      }
      const attempts = item.attempts + 1;
      if (attempts >= maxAttempts) {
        result.dropped += 1;
        this.log(`DROPPED  ${item.notice.type} ${item.notice.id} after ${attempts} tries: ${problem}`);
        continue;
      }
      // 10 s, 20 s, 40 s ... capped at an hour.
      const pause = Math.min(10_000 * 2 ** (attempts - 1), 3_600_000);
      left.push({ notice: item.notice, attempts, notBefore: now + pause });
      result.failed += 1;
      this.log(
        `failed   ${item.notice.type} ${item.notice.id}: ${problem}, next try in ${Math.round(pause / 1000)} s`,
      );
    }
    this.state = { cursor, queue: left };
    this.save();
    return result;
  }

  /** Posts one notice. Returns what went wrong, or undefined on success. */
  private async deliver(notice: Notice, now: number): Promise<string | undefined> {
    const body = JSON.stringify(notice);
    try {
      const response = await (this.options.post ?? fetch)(this.options.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'berth-signature': await signNotice(this.options.secret, Math.floor(now / 1000), body),
          'berth-delivery': notice.id,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      return response.ok ? undefined : `receiver answered ${response.status}`;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /** Runs rounds until `signal` aborts. */
  async run(intervalMs: number, signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted) {
      try {
        await this.round();
      } catch (error) {
        this.log(`round failed: ${String(error)}`);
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
