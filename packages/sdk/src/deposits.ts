import { RPC_TIMEOUT_MS } from './networks.js';
import { Buffer } from 'buffer';
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { Claim, EventRef } from './bindings.js';
import { HOUSE_ACCOUNT } from './ids.js';

/** A token movement into the contract, read from the ledger's events. */
export interface Deposit {
  /** Where the event sits on the ledger. Unique per deposit. */
  event: { ledger: number; txHash: string; opIndex: number; eventIndex: number };
  /** The token contract that emitted the event. */
  token: string;
  /** The payer. Absent for a mint, which has no sender. */
  from?: string;
  /** The muxed id the payer used, or undefined for a transfer without one. */
  id?: bigint;
  amount: bigint;
  kind: 'transfer' | 'mint';
  closedAt: string;
}

export interface ScanOptions {
  rpcUrl: string;
  /** The Berth contract address. */
  contractId: string;
  /** Token contracts to watch. Leave empty to watch every token. */
  tokens?: string[];
  /** First ledger to scan. Ignored when `cursor` is given. */
  startLedger?: number;
  /** Where the previous scan stopped. */
  cursor?: string;
  /** Events per request, at most 10000. */
  pageSize?: number;
  fetch?: typeof fetch;
}

export interface ScanResult {
  /** Deposits that reached the contract from outside and need attesting. */
  deposits: Deposit[];
  /** Transfers the contract credited itself through `deposit`. */
  direct: Deposit[];
  /** Pass to the next scan to continue after the last event seen. */
  cursor: string;
  latestLedger: number;
  oldestLedger: number;
  /**
   * Set when the read could not start where it was asked to, because the
   * RPC no longer keeps those ledgers: the ledger it started from instead.
   * Events before it were not read.
   */
  skippedTo?: number;
}

/** A contract event exactly as the RPC returns it. */
export interface RawEvent {
  id: string;
  ledger: number;
  ledgerClosedAt: string;
  contractId: string;
  txHash: string;
  operationIndex?: number;
  inSuccessfulContractCall?: boolean;
  /** Base64 XDR of each topic. */
  topic: string[];
  /** Base64 XDR of the event data. */
  value: string;
}

export interface EventFilter {
  type: 'contract';
  contractIds?: string[];
  topics: string[][];
}

export interface EventPage {
  events: RawEvent[];
  cursor: string;
  latestLedger: number;
  oldestLedger: number;
  /** As in `ScanResult`: the ledger the read was moved forward to. */
  skippedTo?: number;
}

const symbol = (name: string) => xdr.ScVal.scvSymbol(name).toXDR('base64');

/**
 * Reads every event that matches `filters` from a starting ledger, or from
 * where a previous read stopped, up to the tip of the ledger.
 *
 * The RPC keeps events for about a week. A read that starts before the
 * oldest ledger it still has begins at that ledger instead; compare
 * `oldestLedger` with your start to detect the gap.
 */
export async function readEvents(options: {
  rpcUrl: string;
  filters: EventFilter[];
  startLedger?: number;
  cursor?: string;
  pageSize?: number;
  fetch?: typeof fetch;
  /** The first pause before a request the RPC was too busy for is asked again; it doubles each time. 1.5 s unless given. */
  busyPauseMs?: number;
}): Promise<EventPage> {
  const doFetch = options.fetch ?? fetch;
  const { filters } = options;
  type Reply = { result?: EventPage; error?: { code: number; message: string } };
  const once = async (params: Record<string, unknown>): Promise<Reply & { busy?: string }> => {
    const response = await doFetch(options.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getEvents', params }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if ([429, 502, 503, 504].includes(response.status)) return { busy: `RPC answered ${response.status}` };
    if (!response.ok) throw new Error(`RPC answered ${response.status}`);
    const reply = (await response.json()) as Reply;
    // A public node under load refuses a request it would serve a moment later.
    return reply.error && /processing limit|rate limit|too many requests/i.test(reply.error.message)
      ? { ...reply, busy: `getEvents failed: [${reply.error.code}] ${reply.error.message}` }
      : reply;
  };
  /** A request the RPC was too busy for is asked again, four times at growing pauses, before it counts as failed. */
  const call = async (params: Record<string, unknown>): Promise<Reply> => {
    for (let tries = 0; ; tries += 1) {
      const reply = await once(params);
      if (!reply.busy) return reply;
      if (tries >= 4) throw new Error(reply.busy);
      await new Promise((resolve) => setTimeout(resolve, (options.busyPauseMs ?? 1500) * 2 ** tries));
    }
  };

  const limit = options.pageSize ?? 1000;
  let cursor: string | undefined = options.cursor;
  let startLedger = options.startLedger ?? 1;
  const events: RawEvent[] = [];
  let skippedTo: number | undefined;
  for (;;) {
    const params = cursor
      ? { filters, pagination: { cursor, limit } }
      : { startLedger, filters, pagination: { limit } };
    let reply = await call(params);
    // "startLedger must be within the ledger range: A - B". The RPC keeps
    // about a week of events. A start, or a saved cursor, from before
    // that is moved to the oldest ledger it still has. That ledger moves
    // on every few seconds, so the answer can be out of date by the time
    // it is used; then it is asked again.
    for (let attempt = 0; reply.error && attempt < 5; attempt += 1) {
      const range = /ledger range: (\d+) - (\d+)/.exec(reply.error.message);
      if (!range) break;
      const from = cursor ? cursorLedger(cursor) : startLedger;
      // After the first miss, start a little above the oldest ledger.
      const oldest = Number(range[1]) + attempt * 2;
      const moved = Math.min(Math.max(from, oldest), Number(range[2]));
      // Moved forward past history that is gone, or back because the
      // network was reset and no longer has the ledger asked for.
      if (moved !== from) skippedTo = moved;
      startLedger = moved;
      cursor = undefined;
      reply = await call({ startLedger, filters, pagination: { limit } });
    }
    if (reply.error || !reply.result) {
      throw new Error(`getEvents failed: ${reply.error?.message ?? 'empty reply'}`);
    }
    const page = reply.result;
    if (!page.cursor) throw new Error('getEvents failed: the RPC returned no cursor');
    events.push(...page.events);
    // An RPC that hands back the same cursor with nothing new would be
    // asked the same question forever.
    const stuck = page.cursor === cursor && page.events.length === 0;
    cursor = page.cursor;
    if (stuck) {
      return { events, cursor, latestLedger: page.latestLedger, oldestLedger: page.oldestLedger, skippedTo };
    }
    // One request covers a bounded stretch of ledgers, so a short page does
    // not mean the read is done. It is done when the cursor has reached the
    // tip of the ledger.
    if (page.events.length < limit && cursorLedger(cursor) >= page.latestLedger) {
      return { events, cursor, latestLedger: page.latestLedger, oldestLedger: page.oldestLedger, skippedTo };
    }
  }
}

/** The ledger a paging cursor points into. */
export function cursorLedger(cursor: string): number {
  return Number(BigInt(cursor.split('-')[0] ?? '0') >> 32n);
}

/**
 * Reads the transfers and mints that paid the contract. This is the only
 * place the muxed id of a deposit is visible: the token moves the balance
 * to the contract and reports the id in the event, the contract itself is
 * never called.
 *
 * Money that came in through the contract's own `deposit` function also
 * shows up as a transfer to the contract, but the contract credited it in
 * the same transaction. Those transfers are returned separately as
 * `direct` and must never be attested, or they would be counted twice.
 */
export async function scanDeposits(options: ScanOptions): Promise<ScanResult> {
  const to = new Address(options.contractId).toScVal().toXDR('base64');
  const contractIds = options.tokens?.length ? { contractIds: options.tokens } : {};
  // Stellar asset contracts add a last topic naming the asset; other tokens
  // following SEP-41 do not. Match both shapes.
  const filters: EventFilter[] = [
    [symbol('transfer'), '*', to],
    [symbol('transfer'), '*', to, '*'],
    [symbol('mint'), to],
    [symbol('mint'), to, '*'],
  ].map((topics) => ({ type: 'contract', ...contractIds, topics: [topics] }));
  // The contract's own record of every `deposit` call, to recognise direct
  // deposits. Read in the same request so both views cover the same ledgers.
  filters.push({
    type: 'contract',
    contractIds: [options.contractId],
    topics: [[symbol('deposited'), '*', '*']],
  });
  const page = await readEvents({ ...options, filters });
  const { deposits, direct } = sortDeposits(page.events, options.contractId);
  return {
    deposits,
    direct,
    cursor: page.cursor,
    latestLedger: page.latestLedger,
    oldestLedger: page.oldestLedger,
    skippedTo: page.skippedTo,
  };
}

/**
 * Splits raw events into deposits that need an attestation and transfers
 * the contract already credited itself through `deposit`.
 *
 * A direct deposit is a transfer without a muxed id in a transaction where
 * the contract published `deposited` for the same token. When the asset's
 * issuer deposits, the asset reports a mint instead of a transfer, and that
 * is cancelled the same way. Each such record
 * cancels exactly one transfer: the one from the address the record names,
 * with the same amount, if there is one. The contract publishes `deposited` for every `deposit`, whether it
 * paid an account or an invoice; going by `credited` instead would miss
 * the invoices, and their transfers would be reported a second time.
 */
export function sortDeposits(
  events: RawEvent[],
  contractId: string,
): { deposits: Deposit[]; direct: Deposit[] } {
  const all: Deposit[] = [];
  const credits: { txHash: string; opIndex: number; token: string; amount: bigint; from?: string }[] = [];
  for (const raw of events) {
    if (raw.contractId === contractId) {
      if (raw.inSuccessfulContractCall === false) continue;
      const topics = raw.topic.map((t) => scValToNative(xdr.ScVal.fromXDR(t, 'base64')) as unknown);
      if (topics[0] !== 'deposited') continue;
      const data = scValToNative(xdr.ScVal.fromXDR(raw.value, 'base64')) as {
        amount?: unknown;
        from?: unknown;
      };
      if (typeof data.amount !== 'bigint') continue;
      credits.push({
        txHash: raw.txHash,
        opIndex: raw.operationIndex ?? 0,
        token: String(topics[2]),
        amount: data.amount,
        from: typeof data.from === 'string' ? data.from : undefined,
      });
      continue;
    }
    const deposit = parseDeposit(raw);
    if (deposit) all.push(deposit);
  }

  const direct = new Set<Deposit>();
  for (const credit of credits) {
    const candidates = all.filter(
      (d) =>
        !direct.has(d) &&
        d.id === undefined &&
        d.token === credit.token &&
        d.event.txHash === credit.txHash &&
        d.event.opIndex === credit.opIndex,
    );
    // The record names who the money came from: the depositor, or the drop
    // a collection emptied. The transfer from that same address is the one
    // it stands for, even when another transfer of the same amount sits
    // beside it in the operation. A mint has no sender to compare.
    const match =
      candidates.find((d) => d.from === credit.from && d.amount === credit.amount) ??
      candidates.find((d) => d.from === credit.from) ??
      candidates.find((d) => d.amount === credit.amount) ??
      candidates[0];
    if (match) direct.add(match);
  }
  return { deposits: all.filter((d) => !direct.has(d)), direct: all.filter((d) => direct.has(d)) };
}

/**
 * Reads the events the Berth contract itself published, optionally only
 * those with the given names, e.g. `receipt_credited`.
 */
export async function scanContractEvents(options: {
  rpcUrl: string;
  contractId: string;
  names?: string[];
  startLedger?: number;
  cursor?: string;
  fetch?: typeof fetch;
}): Promise<EventPage & { decoded: DecodedEvent[] }> {
  // A filter matches topics of one exact length, so name filtering is done
  // here rather than by the RPC.
  const page = await readEvents({
    ...options,
    filters: [{ type: 'contract', contractIds: [options.contractId], topics: [['**']] }],
  });
  const wanted = options.names ? new Set(options.names) : undefined;
  const decoded: DecodedEvent[] = [];
  for (const raw of page.events) {
    if (raw.inSuccessfulContractCall === false) continue;
    const topics = raw.topic.map((t) => scValToNative(xdr.ScVal.fromXDR(t, 'base64')) as unknown);
    const name = String(topics[0]);
    if (wanted && !wanted.has(name)) continue;
    decoded.push({
      id: raw.id,
      name,
      topics: topics.slice(1),
      data: scValToNative(xdr.ScVal.fromXDR(raw.value, 'base64')) as unknown,
      ledger: raw.ledger,
      txHash: raw.txHash,
      closedAt: raw.ledgerClosedAt,
    });
  }
  return { ...page, decoded };
}

/** A Berth contract event with its topics and data decoded. */
export interface DecodedEvent {
  /** The RPC's id for the event, unique on the ledger. */
  id: string;
  /** The event name, e.g. `receipt_credited`. */
  name: string;
  /** The topics after the name. */
  topics: unknown[];
  data: unknown;
  ledger: number;
  txHash: string;
  closedAt: string;
}

/** Turns one raw RPC event into a deposit, or undefined if it is not one. */
export function parseDeposit(raw: RawEvent): Deposit | undefined {
  if (raw.inSuccessfulContractCall === false) return undefined;
  const topics = raw.topic.map((t) => scValToNative(xdr.ScVal.fromXDR(t, 'base64')) as unknown);
  const kind = topics[0];
  if (kind !== 'transfer' && kind !== 'mint') return undefined;
  const value = scValToNative(xdr.ScVal.fromXDR(raw.value, 'base64')) as unknown;

  let amount: unknown;
  let id: bigint | undefined;
  if (typeof value === 'bigint') {
    amount = value;
  } else if (value && typeof value === 'object') {
    const map = value as { amount?: unknown; to_muxed_id?: unknown };
    amount = map.amount;
    // Only a numeric id addresses an account or invoice. Text and hash
    // memos, which classic payments can carry, do not.
    if (typeof map.to_muxed_id === 'bigint') id = map.to_muxed_id;
  }
  if (typeof amount !== 'bigint' || amount <= 0n) return undefined;

  return {
    event: {
      ledger: raw.ledger,
      txHash: raw.txHash,
      opIndex: raw.operationIndex ?? 0,
      eventIndex: Number(raw.id.split('-')[1] ?? 0),
    },
    token: raw.contractId,
    from: kind === 'transfer' ? String(topics[1]) : undefined,
    id,
    amount,
    kind,
    closedAt: raw.ledgerClosedAt,
  };
}

export function toEventRef(event: Deposit['event']): EventRef {
  return {
    ledger: event.ledger,
    tx_hash: Buffer.from(event.txHash, 'hex'),
    op_index: event.opIndex,
    event_index: event.eventIndex,
  };
}

/**
 * The claim an attester makes about a deposit. A deposit without a muxed
 * id is claimed for the house account, so the admin can return it.
 */
export function toClaim(deposit: Deposit): Claim {
  return {
    event: toEventRef(deposit.event),
    token: deposit.token,
    id: deposit.id ?? HOUSE_ACCOUNT,
    amount: deposit.amount,
    // The sender is part of the claim: an invoice that returns excess
    // payments returns them there, so attesters must agree on it too.
    from: deposit.from,
  };
}
