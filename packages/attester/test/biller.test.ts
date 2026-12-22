import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeToScVal } from '@stellar/stellar-sdk';
import {
  BerthError,
  FeeTooHighError,
  NotSentError,
  OutcomeUnknownError,
  billingOf,
  type Billed,
  type Plan,
  type Subscription,
} from '@berth/sdk';
import { Biller, verifyNotice, type BillerState, type BillingLedger, type Notice } from '../src/index.js';
import { BERTH, PAYER, TOKEN, contractEvent, fakeRpc } from '../../sdk/test/fixtures.js';

const u64 = (n: bigint) => nativeToScVal(n, { type: 'u64' });
const u32 = (n: number) => nativeToScVal(n, { type: 'u32' });
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });

const PRICE = 50_000_000n;
const MONTH = 2_592_000;
const START = 1_800_000_000n;
const MERCHANT = 1n;
const PRO: Plan = { name: 'pro', token: TOKEN, price: PRICE, periodSeconds: MONTH };
const BASIC: Plan = { name: 'basic', token: TOKEN, price: 10_000_000n, periodSeconds: MONTH };

/**
 * A ledger with accounts that subscribed to merchant 1. `bill` does what
 * the SDK's does: works out where the subscription stands from what the
 * ledger holds and charges only what is due. The clock is the test's.
 */
function ledgerWith() {
  const world = {
    time: START + 60n,
    subscriptions: new Map<string, Subscription>(),
    balances: new Map<bigint, bigint>(),
    charges: [] as { name: string; amount: bigint; at: bigint }[],
    cancelled: [] as string[],
    /** Thrown by the next `bill`, once. */
    failNext: undefined as Error | undefined,
    /** Like `failNext`, but the charge goes through before the error is thrown. */
    loseAnswerNext: false,
    reads: 0,
    accounts: 0n,
  };
  const subscribe = (payer: bigint, change: Partial<Subscription> = {}, balance = PRICE * 10n) => {
    const count = [...world.subscriptions.keys()].filter((name) => name.startsWith(`${payer}/`)).length;
    const number = count + 1;
    world.subscriptions.set(`${payer}/${number}`, {
      active: true,
      charged_in_period: 0n,
      charged_total: 0n,
      expires_at: 0n,
      handovers: 0,
      limit: PRICE,
      max_total: 0n,
      merchant: MERCHANT,
      owner: PAYER,
      period: BigInt(MONTH),
      period_start: world.time,
      token: TOKEN,
      ...change,
    });
    if (!world.balances.has(payer)) world.balances.set(payer, balance);
    if (payer > world.accounts) world.accounts = payer;
    return `${payer}/${number}`;
  };
  const charge = (name: string, amount: bigint) => {
    const sub = world.subscriptions.get(name)!;
    const payer = BigInt(name.split('/')[0]!);
    const elapsed = world.time - sub.period_start;
    if (elapsed >= sub.period) {
      sub.period_start += (elapsed / sub.period) * sub.period;
      sub.charged_in_period = 0n;
    }
    sub.charged_in_period += amount;
    sub.charged_total += amount;
    world.balances.set(payer, world.balances.get(payer)! - amount);
    world.charges.push({ name, amount, at: world.time });
  };
  const berth: BillingLedger = {
    contractId: BERTH,
    accountCount: async () => world.accounts,
    subscriptions: async (payer) =>
      [...world.subscriptions]
        .filter(([name]) => name.startsWith(`${payer}/`))
        .map(([name, subscription]) => ({
          number: Number(name.split('/')[1]),
          subscription: { ...subscription },
        })),
    subscription: async (payer, number) => {
      world.reads += 1;
      const found = world.subscriptions.get(`${payer}/${number}`);
      return found ? { ...found } : undefined;
    },
    bill: async (payer, number, price): Promise<Billed> => {
      const name = `${payer}/${number}`;
      if (world.failNext) {
        const error = world.failNext;
        world.failNext = undefined;
        throw error;
      }
      const sub = world.subscriptions.get(name)!;
      const before = billingOf({ ...sub }, price, world.time, {
        account: { created_ledger: 1, handovers: 0, owner: PAYER },
        balance: world.balances.get(payer)!,
      });
      if (before.state !== 'due') return { before, charged: 0n };
      charge(name, before.due);
      if (world.loseAnswerNext) {
        world.loseAnswerNext = false;
        throw new OutcomeUnknownError('cafe');
      }
      return { before, charged: before.due, hash: `tx${world.charges.length}` };
    },
    cancelSubscription: async (payer, number) => {
      const name = `${payer}/${number}`;
      world.subscriptions.get(name)!.active = false;
      world.cancelled.push(name);
      return { value: undefined, hash: 'cancel' };
    },
  };
  return { world, berth, subscribe };
}

function receiver(statuses: number[] = []) {
  const got: { notice: Notice; signature: string; body: string }[] = [];
  let call = 0;
  const post = (async (_url: unknown, init?: { body?: unknown; headers?: Record<string, string> }) => {
    const status = statuses[call] ?? 200;
    call += 1;
    if (status === 0) throw new Error('connection refused');
    const body = String(init?.body);
    if (status === 200) {
      got.push({
        notice: JSON.parse(body) as Notice,
        signature: init?.headers?.['berth-signature'] ?? '',
        body,
      });
    }
    return new Response('', { status });
  }) as unknown as typeof fetch;
  return { post, got, types: () => got.map((item) => item.notice.type) };
}

function memory() {
  let state: BillerState | undefined;
  return {
    load: () => state,
    save: (next: BillerState) => void (state = structuredClone(next)),
    peek: () => state,
  };
}

const subscribed = (payer: bigint, number: number, merchant = MERCHANT, ledger = 1000) =>
  contractEvent({
    name: 'subscribed',
    topics: [u64(payer), u32(number)],
    data: {
      merchant: u64(merchant),
      token: nativeToScVal(TOKEN, { type: 'address' }),
      limit: i128(PRICE),
      period: u64(BigInt(MONTH)),
      max_total: i128(0n),
      expires_at: u64(0n),
    },
    ledger,
    index: Number(payer),
  });

const SECRET = 'whsec_billing';

function biller(
  ledger: ReturnType<typeof ledgerWith>,
  extra: Partial<ConstructorParameters<typeof Biller>[0]> = {},
  shop = receiver(),
) {
  const rpc = fakeRpc([], 1010);
  const log: string[] = [];
  const made = new Biller({
    berth: ledger.berth,
    rpcUrl: 'http://rpc',
    merchant: MERCHANT,
    plans: [PRO, BASIC],
    delivery: { url: 'https://shop.example/billing', secret: SECRET, post: shop.post },
    fetch: rpc.fetch,
    log: (line) => log.push(line),
    ...extra,
  });
  return { biller: made, shop, log };
}

const NOW = 1_800_000_100_000;

test('a subscription is found on the ledger, charged its plan and reported paid, signed', async () => {
  const ledger = ledgerWith();
  const name = ledger.subscribe(7n);
  const { biller: b, shop } = biller(ledger);

  const round = await b.round(NOW);
  assert.equal(round.watching, 1);
  assert.equal(round.charged, 1);
  assert.equal(round.paid, 1);
  assert.equal(round.delivered, 1);
  assert.deepEqual(ledger.world.charges, [{ name, amount: PRICE, at: ledger.world.time }]);

  const { notice, signature, body } = shop.got[0]!;
  assert.equal(notice.type, 'billing.paid');
  assert.equal(notice.txHash, 'tx1');
  assert.equal(notice.contract, BERTH);
  assert.deepEqual(notice.data, {
    subscription: '7/1',
    payer: '7',
    number: 1,
    plan: 'pro',
    token: TOKEN,
    price: PRICE.toString(),
    period_start: (START + 60n).toString(),
    period_end: (START + 60n + BigInt(MONTH)).toString(),
    amount: PRICE.toString(),
    paid_through: (START + 60n + BigInt(MONTH)).toString(),
    recovered: false,
  });
  assert.equal(await verifyNotice(SECRET, signature, body, 300, NOW), true);
  assert.equal(await verifyNotice('another secret', signature, body, 300, NOW), false);
});

test('rounds within one period charge nothing more and say nothing more', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  const { biller: b, shop } = biller(ledger);
  await b.round(NOW);
  for (let again = 1; again <= 5; again += 1) {
    ledger.world.time += 3600n;
    const round = await b.round(NOW + again * 3_600_000);
    assert.equal(round.charged, 0);
    assert.equal(round.paid, 1);
  }
  assert.equal(ledger.world.charges.length, 1);
  assert.deepEqual(shop.types(), ['billing.paid']);
});

test('every new period is charged once, for as many periods as pass', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  const { biller: b, shop } = biller(ledger);
  await b.round(NOW);
  for (let period = 1; period <= 3; period += 1) {
    ledger.world.time = START + 60n + BigInt(MONTH * period) + 5n;
    await b.round(NOW + period * MONTH * 1000);
    await b.round(NOW + period * MONTH * 1000 + 60_000);
  }
  assert.equal(ledger.world.charges.length, 4);
  assert.deepEqual(shop.types(), ['billing.paid', 'billing.paid', 'billing.paid', 'billing.paid']);
  assert.equal(
    new Set(shop.got.map((item) => item.notice.id)).size,
    4,
    'each period has a notice of its own',
  );
});

test('a biller that lost its file charges nothing twice: the ledger is the record', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  await biller(ledger).biller.round(NOW);
  // A new biller with no memory at all, in the same period.
  const fresh = biller(ledger);
  const round = await fresh.biller.round(NOW + 5000);
  assert.equal(round.charged, 0);
  assert.equal(round.paid, 1);
  assert.equal(ledger.world.charges.length, 1);
  // It tells the merchant the period is paid, once: it cannot know the first one did.
  assert.deepEqual(fresh.shop.types(), ['billing.paid']);
  assert.equal(fresh.shop.got[0]!.notice.data.amount, null);
  await fresh.biller.round(NOW + 10_000);
  assert.equal(fresh.shop.got.length, 1);
});

test('a biller restarted from its file neither charges nor reports the period again', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  const store = memory();
  const shop = receiver();
  await biller(ledger, { store }, shop).biller.round(NOW);
  await biller(ledger, { store }, shop).biller.round(NOW + 5000);
  assert.equal(ledger.world.charges.length, 1);
  assert.deepEqual(shop.types(), ['billing.paid']);
  assert.equal(store.peek()!.known['7/1']!.paidPeriod, (START + 60n).toString());
});

test('subscriptions are found from events, and only those to this merchant', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  ledger.subscribe(8n, { merchant: 2n });
  ledger.subscribe(9n);
  const rpc = fakeRpc([subscribed(7n, 1), subscribed(8n, 1, 2n), subscribed(9n, 1)], 1010);
  const store = memory();
  // The sweep is already done, so only the events can tell.
  store.save({ swept: true, known: {}, queue: [] });
  const { biller: b } = biller(ledger, { fetch: rpc.fetch, store });
  const round = await b.round(NOW);
  assert.equal(round.watching, 2);
  assert.deepEqual(Object.keys(b.known).sort(), ['7/1', '9/1']);
  assert.deepEqual(ledger.world.charges.map((c) => c.name).sort(), ['7/1', '9/1']);
});

test('subscriptions older than the events the RPC keeps are found by going through the accounts, once', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(3n);
  ledger.subscribe(4n, { merchant: 2n });
  ledger.subscribe(5n);
  ledger.subscribe(5n, { limit: 10_000_000n });
  const store = memory();
  const { biller: b, log } = biller(ledger, { store });
  await b.round(NOW);
  assert.deepEqual(Object.keys(b.known).sort(), ['3/1', '5/1', '5/2']);
  assert.equal(store.peek()!.swept, true);
  assert.equal(log.filter((line) => line.startsWith('went through')).length, 1);
  await b.round(NOW + 1000);
  assert.equal(log.filter((line) => line.startsWith('went through')).length, 1, 'not gone through again');
  // 5/2 has a limit that covers only the basic plan.
  assert.deepEqual(ledger.world.charges.map((c) => `${c.name}:${c.amount}`).sort(), [
    '3/1:50000000',
    '5/1:50000000',
    '5/2:10000000',
  ]);
});

test('a gap in the events sends the biller through the accounts again', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(3n);
  const store = memory();
  // A cursor from ledger 10, while the RPC now starts at ledger 900.
  store.save({
    cursor: `${(10n << 32n).toString().padStart(19, '0')}-0000000000`,
    swept: true,
    known: {},
    queue: [],
  });
  const rpc = fakeRpc([], 1010, 900);
  const { biller: b } = biller(ledger, { fetch: rpc.fetch, store });
  await b.round(NOW);
  assert.deepEqual(Object.keys(b.known), ['3/1']);
});

test('an account that is short is not charged, is reported once, and is charged the round after it is topped up', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n, {}, PRICE - 1n);
  const { biller: b, shop } = biller(ledger);

  let round = await b.round(NOW);
  assert.equal(round.short, 1);
  assert.equal(round.charged, 0);
  await b.round(NOW + 60_000);
  await b.round(NOW + 120_000);
  assert.deepEqual(shop.types(), ['billing.past_due']);
  assert.equal(shop.got[0]!.notice.data.due, PRICE.toString());
  assert.equal(ledger.world.charges.length, 0);

  ledger.world.balances.set(7n, PRICE);
  round = await b.round(NOW + 180_000);
  assert.equal(round.charged, 1);
  assert.deepEqual(shop.types(), ['billing.past_due', 'billing.paid']);
  assert.equal(shop.got[1]!.notice.data.recovered, true);
});

test('a subscription short for the whole grace time is reported lapsed once, and can still recover', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n, {}, 0n);
  const { biller: b, shop } = biller(ledger, { graceSeconds: 3600 });
  await b.round(NOW);
  assert.equal((await b.round(NOW + 3_599_000)).lapsed, 0);
  assert.equal((await b.round(NOW + 3_600_000)).lapsed, 1);
  assert.equal((await b.round(NOW + 7_200_000)).lapsed, 0);
  assert.deepEqual(shop.types(), ['billing.past_due', 'billing.lapsed']);
  assert.deepEqual(ledger.world.cancelled, [], 'the merchant decides what lapsing means');

  ledger.world.balances.set(7n, PRICE);
  await b.round(NOW + 7_300_000);
  assert.deepEqual(shop.types(), ['billing.past_due', 'billing.lapsed', 'billing.paid']);
  // Short again in a later period: reported again.
  ledger.world.time += BigInt(MONTH);
  await b.round(NOW + MONTH * 1000);
  assert.equal(shop.types().filter((type) => type === 'billing.past_due').length, 2);
});

test('with cancelLapsed a lapsed subscription is ended on the ledger and reported ended', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n, {}, 0n);
  const { biller: b, shop } = biller(ledger, { graceSeconds: 60, cancelLapsed: true });
  await b.round(NOW);
  await b.round(NOW + 60_000);
  assert.deepEqual(ledger.world.cancelled, ['7/1']);
  const round = await b.round(NOW + 120_000);
  assert.equal(round.ended, 1);
  assert.deepEqual(shop.types(), ['billing.past_due', 'billing.lapsed', 'billing.ended']);
  assert.equal(shop.got[2]!.notice.data.reason, 'cancelled');
  // Ended for good: never looked at again.
  const reads = ledger.world.reads;
  assert.equal((await b.round(NOW + 180_000)).watching, 0);
  assert.equal(ledger.world.reads, reads);
});

test('a cancelled subscription is reported ended with the period it paid for, and not charged again', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  const { biller: b, shop } = biller(ledger);
  await b.round(NOW);
  ledger.world.subscriptions.get('7/1')!.active = false;
  const round = await b.round(NOW + 1000);
  assert.equal(round.ended, 1);
  assert.equal(shop.got[1]!.notice.type, 'billing.ended');
  assert.equal(shop.got[1]!.notice.data.paid_through, (START + 60n + BigInt(MONTH)).toString());
  ledger.world.time += BigInt(MONTH) * 2n;
  await b.round(NOW + MONTH * 2000);
  assert.equal(ledger.world.charges.length, 1);
});

test('a subscription past its end date, or out of its total, is reported ended with the reason', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n, { expires_at: START + 100n });
  ledger.subscribe(8n, { max_total: PRICE });
  const { biller: b, shop } = biller(ledger);
  await b.round(NOW);
  assert.equal(ledger.world.charges.length, 2);
  ledger.world.time = START + 60n + BigInt(MONTH) + 1n;
  await b.round(NOW + MONTH * 1000);
  const ended = shop.got.filter((item) => item.notice.type === 'billing.ended');
  assert.deepEqual(
    ended.map((item) => `${item.notice.data.subscription}: ${item.notice.data.reason}`).sort(),
    ['7/1: expired', '8/1: total reached'],
  );
  assert.equal(ledger.world.charges.length, 2);
});

test('a subscription that fits no plan is left alone, and billed once a plan fits', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n, { period: 60n });
  const store = memory();
  const first = biller(ledger, { store });
  const round = await first.biller.round(NOW);
  assert.equal(round.unplanned, 1);
  await first.biller.round(NOW + 1000);
  assert.equal(first.log.filter((line) => line.startsWith('no plan')).length, 1, 'said once');
  assert.equal(ledger.world.charges.length, 0);
  // The merchant adds a plan with that period.
  const minute: Plan = { name: 'minute', token: TOKEN, price: PRICE, periodSeconds: 60 };
  const second = biller(ledger, { store, plans: [PRO, minute] });
  assert.equal((await second.biller.round(NOW + 2000)).charged, 1);
  assert.equal(store.peek()!.known['7/1']!.plan, 'minute');
});

test('a charge whose outcome is unknown is left alone for six minutes, then read from the ledger', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n, { limit: PRICE * 3n });
  const { biller: b, shop, log } = biller(ledger);
  ledger.world.loseAnswerNext = true;
  let round = await b.round(NOW);
  assert.equal(round.failed, 1);
  assert.match(log.join('\n'), /UNKNOWN  7\/1: transaction cafe was sent/);
  // Asked again within six minutes: not even read.
  const reads = ledger.world.reads;
  round = await b.round(NOW + 5 * 60_000);
  assert.equal(round.failed, 1);
  assert.equal(ledger.world.reads, reads);
  // After that the ledger shows it went through: nothing more is charged.
  round = await b.round(NOW + 6 * 60_000);
  assert.equal(round.charged, 0);
  assert.equal(round.paid, 1);
  assert.equal(ledger.world.charges.length, 1);
  assert.deepEqual(shop.types(), ['billing.paid']);
});

test('one subscription that fails does not stop the others, and is tried again next round', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  ledger.subscribe(8n);
  ledger.subscribe(9n);
  const { biller: b, log } = biller(ledger);
  ledger.world.failNext = new BerthError(5, 'InsufficientBalance');
  let round = await b.round(NOW);
  assert.equal(round.failed, 1);
  assert.equal(round.charged, 2);
  assert.match(log.join('\n'), /refused  7\/1: InsufficientBalance/);
  round = await b.round(NOW + 1000);
  assert.equal(round.charged, 1);
  assert.equal(ledger.world.charges.length, 3);

  ledger.world.time += BigInt(MONTH);
  ledger.world.failNext = new NotSentError('the network is too busy');
  round = await b.round(NOW + MONTH * 1000);
  assert.equal(round.failed, 1);
  assert.equal(round.charged, 2);
  ledger.world.failNext = new Error('fetch failed');
  round = await b.round(NOW + MONTH * 1000 + 1000);
  assert.equal(round.failed, 1);
  round = await b.round(NOW + MONTH * 1000 + 2000);
  assert.equal(ledger.world.charges.length, 6);
});

test('a charge the network prices above the limit is not sent, and the period is charged once the price is down', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  const { biller: b, log, shop } = biller(ledger);
  // What `Berth.bill` throws when `maxFee` is set and the call would cost more.
  ledger.world.failNext = new FeeTooHighError(73_925_399n, 500_000n);
  let round = await b.round(NOW);
  assert.equal(round.failed, 1);
  assert.equal(round.charged, 0);
  assert.equal(ledger.world.charges.length, 0, 'nothing was taken');
  assert.deepEqual(shop.types(), [], 'and the merchant is told nothing yet');
  assert.ok(
    log.some((line) =>
      /^not sent 7\/1: the network fee for this call is 7\.3925399 XLM, above the limit of 0\.05 XLM/.test(
        line,
      ),
    ),
    log.join('\n'),
  );
  // The next round, with the price back down, charges the same period.
  round = await b.round(NOW + 60_000);
  assert.equal(round.charged, 1);
  assert.equal(round.failed, 0);
  assert.equal(ledger.world.charges.length, 1);
  assert.deepEqual(shop.types(), ['billing.paid']);
});

test('a notice the merchant does not take is kept and delivered later, and billing goes on meanwhile', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  const shop = receiver([500, 0]);
  const store = memory();
  const { biller: b } = biller(ledger, { store }, shop);
  let round = await b.round(NOW);
  assert.equal(round.charged, 1);
  assert.equal(round.delivered, 0);
  assert.equal(round.pending, 1);
  assert.equal(store.peek()!.queue.length, 1);
  round = await b.round(NOW + 5000);
  assert.equal(round.pending, 1, 'not tried again before its pause is over');
  // The second try finds the receiver unreachable; the third, after a longer pause, gets through.
  round = await b.round(NOW + 11_000);
  assert.equal(round.delivered, 0);
  round = await b.round(NOW + 30_000);
  assert.equal(round.pending, 1);
  round = await b.round(NOW + 32_000);
  assert.equal(round.delivered, 1);
  assert.equal(round.pending, 0);
  assert.equal(shop.got.length, 1);
});

test('without a place to post, the biller still bills and keeps no queue', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  const store = memory();
  const { biller: b } = biller(ledger, { delivery: undefined, store });
  const round = await b.round(NOW);
  assert.equal(round.charged, 1);
  assert.equal(round.pending, 0);
  assert.equal(store.peek()!.queue.length, 0);
});

test('events that cannot be read do not stop what is already known from being billed', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n);
  const store = memory();
  await biller(ledger, { store }).biller.round(NOW);
  ledger.world.time += BigInt(MONTH);
  const broken = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
  const { biller: b } = biller(ledger, { store, fetch: broken });
  const round = await b.round(NOW + MONTH * 1000);
  assert.match(round.readError ?? '', /503/);
  assert.equal(round.charged, 1);
});

test('plans that cannot be billed are refused when the biller is made', () => {
  const ledger = ledgerWith();
  const make = (plans: Plan[]) => () => biller(ledger, { plans });
  assert.throws(make([{ ...PRO, price: 0n }]), /price must be more than zero/);
  assert.throws(make([{ ...PRO, periodSeconds: 0 }]), /period must be more than zero/);
  assert.throws(make([PRO, { ...BASIC, name: 'pro' }]), /two plans are named pro/);
});

test('with cancelLapsed a cancel that fails is made again in the next round', async () => {
  const ledger = ledgerWith();
  ledger.subscribe(7n, {}, 0n);
  const { biller: b, shop } = biller(ledger, { graceSeconds: 60, cancelLapsed: true });
  const cancel = ledger.berth.cancelSubscription;
  let failures = 1;
  ledger.berth.cancelSubscription = async (payer, number) => {
    if (failures-- > 0) throw new Error('fetch failed');
    return cancel(payer, number);
  };
  await b.round(NOW);
  await b.round(NOW + 60_000).catch(() => undefined);
  assert.deepEqual(ledger.world.cancelled, []);
  await b.round(NOW + 120_000);
  assert.deepEqual(ledger.world.cancelled, ['7/1']);
  // Said once, however many rounds the cancel took.
  assert.equal(shop.types().filter((type) => type === 'billing.lapsed').length, 1);
});
