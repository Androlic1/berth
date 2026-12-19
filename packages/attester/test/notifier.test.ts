import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { invoiceId } from '@berth/sdk';
import { Notifier, signNotice, verifyNotice, type Notice, type NotifierState } from '../src/index.js';
import { BERTH, contractEvent, creditedEvent, fakeRpc } from '../../sdk/test/fixtures.js';

const u64 = (n: bigint) => nativeToScVal(n, { type: 'u64' });
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });

const paid = (ledger: number, index = 0) =>
  contractEvent({
    name: 'invoice_paid',
    topics: [u64(invoiceId(2n, 5n)), u64(2n)],
    data: { amount: i128(125_000_000n), fee: i128(1_250_000n) },
    ledger,
    index,
  });

/** A receiver that answers with the statuses given, then 200. */
function receiver(statuses: number[] = []) {
  const got: { notice: Notice; headers: Record<string, string>; body: string }[] = [];
  let call = 0;
  const post = (async (_url: unknown, init?: { body?: unknown; headers?: Record<string, string> }) => {
    const status = statuses[call] ?? 200;
    call += 1;
    if (status === 0) throw new Error('connection refused');
    const body = String(init?.body);
    if (status === 200) got.push({ notice: JSON.parse(body) as Notice, headers: init?.headers ?? {}, body });
    return new Response('', { status });
  }) as unknown as typeof fetch;
  return { post, got, calls: () => call };
}

function memory() {
  let state: NotifierState | undefined;
  return {
    load: () => state,
    save: (next: NotifierState) => void (state = structuredClone(next)),
    peek: () => state,
  };
}

const base = {
  rpcUrl: 'http://rpc',
  contractId: BERTH,
  url: 'https://shop.example/hook',
  secret: 'whsec_test',
};

test('a paid invoice reaches the merchant as a signed notice it can verify', async () => {
  const rpc = fakeRpc([paid(1000)], 1010);
  const shop = receiver();
  const notifier = new Notifier({ ...base, fetch: rpc.fetch, post: shop.post });

  const now = 1_800_000_000_000;
  const round = await notifier.round(now);
  assert.deepEqual(round, { read: 1, delivered: 1, failed: 0, waiting: 0, dropped: 0 });

  const { notice, headers, body } = shop.got[0]!;
  assert.equal(notice.type, 'invoice_paid');
  assert.equal(notice.contract, BERTH);
  assert.equal(notice.ledger, 1000);
  assert.deepEqual(notice.data, {
    invoice: invoiceId(2n, 5n).toString(),
    invoice_name: '2-5',
    merchant: '2',
    amount: '125000000',
    fee: '1250000',
  });
  assert.equal(headers['berth-delivery'], notice.id);

  // The receiver's side: the signature covers the exact body and its time.
  assert.ok(await verifyNotice('whsec_test', headers['berth-signature'], body, 300, now));
  assert.equal(await verifyNotice('another secret', headers['berth-signature'], body, 300, now), false);
  assert.equal(
    await verifyNotice('whsec_test', headers['berth-signature'], body.replace('125', '925'), 300, now),
    false,
  );
  // An old delivery replayed later is refused.
  assert.equal(await verifyNotice('whsec_test', headers['berth-signature'], body, 300, now + 301_000), false);
  assert.equal(await verifyNotice('whsec_test', 'nonsense', body), false);
  assert.equal(await verifyNotice('whsec_test', undefined, body), false);
  assert.match(await signNotice('s', 5, '{}'), /^t=5,v1=[0-9a-f]{64}$/);
});

test('a receiver that is down gets the notice later, with growing pauses', async () => {
  const rpc = fakeRpc([paid(1000)], 1010);
  const shop = receiver([503, 0]);
  const store = memory();
  const notifier = new Notifier({ ...base, fetch: rpc.fetch, post: shop.post, store });

  let now = 1_800_000_000_000;
  assert.deepEqual(await notifier.round(now), { read: 1, delivered: 0, failed: 1, waiting: 0, dropped: 0 });
  assert.equal(notifier.pending, 1);
  // Too soon: nothing is posted.
  now += 5_000;
  assert.deepEqual(await notifier.round(now), { read: 0, delivered: 0, failed: 0, waiting: 1, dropped: 0 });
  assert.equal(shop.calls(), 1);
  // After 10 s it is tried and fails again; the next pause is 20 s.
  now += 6_000;
  assert.equal((await notifier.round(now)).failed, 1);
  now += 19_000;
  assert.equal((await notifier.round(now)).waiting, 1);
  now += 2_000;
  assert.deepEqual(await notifier.round(now), { read: 0, delivered: 1, failed: 0, waiting: 0, dropped: 0 });
  assert.equal(shop.got.length, 1);
  assert.equal(notifier.pending, 0);
});

test('undelivered notices survive a restart and nothing is sent twice after success', async () => {
  const events = [paid(1000), paid(1001), paid(1002)];
  const rpc = fakeRpc(events, 1010);
  const store = memory();
  const down = receiver([500, 500, 500]);
  await new Notifier({ ...base, fetch: rpc.fetch, post: down.post, store }).round(1_000);
  assert.equal(store.peek()!.queue.length, 3);

  // A new process with the same store picks them up, and reads nothing twice.
  const up = receiver();
  const restarted = new Notifier({ ...base, fetch: rpc.fetch, post: up.post, store });
  assert.equal(restarted.pending, 3);
  const round = await restarted.round(1_000_000);
  assert.deepEqual(round, { read: 0, delivered: 3, failed: 0, waiting: 0, dropped: 0 });
  assert.deepEqual(
    up.got.map((g) => g.notice.ledger),
    [1000, 1001, 1002],
  );
  assert.equal(new Set(up.got.map((g) => g.notice.id)).size, 3);
  assert.deepEqual(await restarted.round(2_000_000), {
    read: 0,
    delivered: 0,
    failed: 0,
    waiting: 0,
    dropped: 0,
  });
});

test('a notice is dropped after the last attempt, and only then', async () => {
  const rpc = fakeRpc([paid(1000)], 1010);
  const shop = receiver([500, 500, 500, 500]);
  const lines: string[] = [];
  const notifier = new Notifier({
    ...base,
    fetch: rpc.fetch,
    post: shop.post,
    maxAttempts: 3,
    log: (line) => lines.push(line),
  });
  let now = 0;
  assert.equal((await notifier.round(now)).failed, 1);
  now += 3_600_000;
  assert.equal((await notifier.round(now)).failed, 1);
  now += 3_600_000;
  assert.deepEqual(await notifier.round(now), { read: 0, delivered: 0, failed: 0, waiting: 0, dropped: 1 });
  assert.equal(notifier.pending, 0);
  assert.ok(lines.some((line) => line.startsWith('DROPPED')));
});

test('only the chosen kinds of events are sent', async () => {
  const events = [
    paid(1000),
    creditedEvent({ amount: 5n, source: 1, txHash: 'ab'.repeat(32), ledger: 1001 }),
    contractEvent({
      name: 'attested',
      topics: [],
      data: { approvals: nativeToScVal(1, { type: 'u32' }) },
      ledger: 1002,
    }),
  ];
  const kinds = async (types?: string[]) => {
    const shop = receiver();
    await new Notifier({ ...base, fetch: fakeRpc(events, 1010).fetch, post: shop.post, types }).round(0);
    return shop.got.map((g) => g.notice.type);
  };
  // By default the merchant hears about money, not about attesters at work.
  assert.deepEqual(await kinds(), ['invoice_paid', 'credited']);
  assert.deepEqual(await kinds(['invoice_paid']), ['invoice_paid']);
  assert.deepEqual(await kinds(['*']), ['invoice_paid', 'credited', 'attested']);
});

test('queued notices are still delivered while the events cannot be read', async () => {
  const store = memory();
  const down = receiver([500]);
  await new Notifier({ ...base, fetch: fakeRpc([paid(1000)], 1010).fetch, post: down.post, store }).round(0);
  const broken = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch;
  const up = receiver();
  const round = await new Notifier({ ...base, fetch: broken, post: up.post, store }).round(60_000);
  assert.equal(round.delivered, 1);
  assert.match(round.readError ?? '', /503/);
  assert.equal(up.got.length, 1);
});

test('a notice is kept for about a day before it is given up', async () => {
  const shop = receiver(Array.from({ length: 40 }, () => 500));
  const notifier = new Notifier({ ...base, fetch: fakeRpc([paid(1000)], 1010).fetch, post: shop.post });
  let now = 0;
  let tries = 0;
  for (; notifier.pending > 0 || tries === 0; tries += 1) {
    const round = await notifier.round(now);
    if (round.dropped) break;
    now += 3_600_000;
  }
  // Pauses of 10 s, 20 s, 40 s ... up to an hour, thirty tries in all.
  const waited = Array.from({ length: 29 }, (_, i) => Math.min(10 * 2 ** i, 3600)).reduce((a, b) => a + b, 0);
  assert.equal(shop.calls(), 30);
  assert.ok(waited > 20 * 3600 && waited < 26 * 3600, `${waited} s`);
});

test('a cursor from before the ledgers the RPC still keeps starts again from the oldest one', async () => {
  const store = memory();
  store.save({ cursor: '0000000004294967296-0000000000', queue: [] });
  // The fake RPC keeps ledgers 900 and later; the saved cursor points at ledger 1.
  const rpc = fakeRpc([paid(1000)], 1010, 900);
  const lines: string[] = [];
  const shop = receiver();
  const round = await new Notifier({
    ...base,
    fetch: rpc.fetch,
    post: shop.post,
    store,
    log: (line) => lines.push(line),
  }).round(0);
  assert.equal(round.readError, undefined);
  assert.equal(round.delivered, 1);
  assert.ok(lines.some((line) => line.startsWith('GAP')));
});
