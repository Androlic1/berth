import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import type { RawEvent } from '../src/index.js';

export const BERTH = 'CAYC22GGAUHLMKWWJCOI2UQYW66GQWGLQBLK2UN47KJRTXMXM22PRYSV';
export const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
export const PAYER = 'GB5MKIOQRVTCSYEXEOCMUPXGPUTTTPPWCZQEZ4MKE3YSDTSQT4ZOXFJ6';

const b64 = (value: xdr.ScVal) => value.toXDR('base64');
const sym = (name: string) => b64(xdr.ScVal.scvSymbol(name));
const addr = (address: string) => b64(new Address(address).toScVal());
const i128 = (amount: bigint) => nativeToScVal(amount, { type: 'i128' });

let counter = 0;

/** The id the RPC gives an event: a ledger position and an index. */
export function eventId(ledger: number, index: number): string {
  return `${(BigInt(ledger) << 32n).toString().padStart(19, '0')}-${index.toString().padStart(10, '0')}`;
}

/** A token transfer to the Berth contract, shaped like the RPC returns it. */
export function transferEvent(options: {
  amount: bigint;
  id?: bigint | string;
  ledger?: number;
  txHash?: string;
  index?: number;
  token?: string;
  to?: string;
  failed?: boolean;
}): RawEvent {
  const ledger = options.ledger ?? 1000;
  let value: xdr.ScVal = i128(options.amount);
  if (options.id !== undefined) {
    value = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('amount'), val: i128(options.amount) }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('to_muxed_id'),
        val:
          typeof options.id === 'bigint'
            ? nativeToScVal(options.id, { type: 'u64' })
            : xdr.ScVal.scvString(options.id),
      }),
    ]);
  }
  counter += 1;
  return {
    id: eventId(ledger, options.index ?? 0),
    ledger,
    ledgerClosedAt: '2026-12-19T10:45:35Z',
    contractId: options.token ?? TOKEN,
    txHash: options.txHash ?? counter.toString(16).padStart(64, '0'),
    operationIndex: 0,
    inSuccessfulContractCall: !options.failed,
    topic: [sym('transfer'), addr(PAYER), addr(options.to ?? BERTH), b64(xdr.ScVal.scvString('native'))],
    value: b64(value),
  };
}

/** The contract's own `credited` event. Source 0 is a direct deposit. */
export function creditedEvent(options: {
  amount: bigint;
  source: number;
  txHash: string;
  ledger?: number;
  index?: number;
  id?: bigint;
}): RawEvent {
  const ledger = options.ledger ?? 1000;
  return {
    id: eventId(ledger, options.index ?? 1),
    ledger,
    ledgerClosedAt: '2026-12-19T10:45:35Z',
    contractId: BERTH,
    txHash: options.txHash,
    operationIndex: 0,
    inSuccessfulContractCall: true,
    topic: [sym('credited'), b64(nativeToScVal(options.id ?? 1n, { type: 'u64' })), addr(TOKEN)],
    value: b64(
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('amount'), val: i128(options.amount) }),
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('source'), val: xdr.ScVal.scvU32(options.source) }),
      ]),
    ),
  };
}

/**
 * A stand-in for the RPC's getEvents. Serves `events` in pages and reports
 * `latestLedger` as the tip.
 */
export function fakeRpc(events: RawEvent[], latestLedger: number, oldestLedger = 1) {
  const calls: Record<string, unknown>[] = [];
  const fetcher = (async (_url: unknown, init?: { body?: unknown }) => {
    const { params } = JSON.parse(String(init?.body)) as {
      params: { startLedger?: number; pagination: { cursor?: string; limit: number } };
    };
    calls.push(params);
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (params.startLedger !== undefined && params.startLedger < oldestLedger) {
      return reply({
        error: {
          code: -32600,
          message: `startLedger must be within the ledger range: ${oldestLedger} - ${latestLedger}`,
        },
      });
    }
    const sorted = [...events].sort((a, b) => (a.id < b.id ? -1 : 1));
    const after = params.pagination.cursor;
    const rest = sorted.filter((e) => (after ? e.id > after : e.ledger >= (params.startLedger ?? 0)));
    const page = rest.slice(0, params.pagination.limit);
    const cursor =
      page.length === params.pagination.limit ? page[page.length - 1]!.id : eventId(latestLedger, 0);
    return reply({ result: { events: page, cursor, latestLedger, oldestLedger } });
  }) as unknown as typeof fetch;
  return { fetch: fetcher, calls };
}

/** Any event published by the Berth contract: a name, topics and a data map. */
export function contractEvent(options: {
  name: string;
  topics?: xdr.ScVal[];
  data?: Record<string, xdr.ScVal>;
  ledger?: number;
  index?: number;
  txHash?: string;
}): RawEvent {
  const ledger = options.ledger ?? 1000;
  counter += 1;
  return {
    id: eventId(ledger, options.index ?? 0),
    ledger,
    ledgerClosedAt: '2026-12-19T10:45:35Z',
    contractId: BERTH,
    txHash: options.txHash ?? counter.toString(16).padStart(64, '0'),
    operationIndex: 0,
    inSuccessfulContractCall: true,
    topic: [sym(options.name), ...(options.topics ?? []).map(b64)],
    value: b64(
      xdr.ScVal.scvMap(
        Object.entries(options.data ?? {})
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
      ),
    ),
  };
}
