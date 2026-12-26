import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeToScVal } from '@stellar/stellar-sdk';
import {
  BerthError,
  FixedPlanError,
  NotSentError,
  OutcomeUnknownError,
  PurseError,
  type FixedPlanBill,
  type FixedPlanTerms,
  type Subscription,
} from '@berth/sdk';
import {
  PlanBiller,
  planEarnedNotFreed,
  verifyNotice,
  type Notice,
  type PlanBillerState,
  type PlanLedger,
} from '../src/index.js';
import { BERTH, PAYER, TOKEN, contractEvent, fakeRpc } from '../../sdk/test/fixtures.js';

const u64 = (n: bigint) => nativeToScVal(n, { type: 'u64' });
const u32 = (n: number) => nativeToScVal(n, { type: 'u32' });
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });

const PLAN = 'CDCVADNYKHBQ7GWMAMMQOKAKRQ5O3VCFO5BVO4AINPJNC22TOZXHKFWI';
const PRICE = 50_000_000n;
const MONTH = 2_592_000;
const START = 1_800_000_000;
const ACCOUNT = 9n;
const WALLET = 'GDLMQINJGAIASNT3AHQDWCA6RES3JZ3FE7DLADYBITAAE7AI7KZWJM6N';

const NO_BILL: FixedPlanBill = {
  amount: 0n,
  at: 0,
  held: false,
  pausedUntil: 0,
  released: 0n,
  from: 0,
  undoable: false,
};

/**
 * A plan contract with subscribers, kept in memory. `bill` follows the
 * rules of contracts/plan: nothing before it is due, the schedule kept when
 * a bill comes late by less than a period, the charge before freed, and
 * `FloatTooLow` when the account could not give everything back. The purse
 * moves what an account is short of when its wallet allows it. The clock is
 * the test's.
 */
function planWith(change: Partial<FixedPlanTerms> = {}) {
  const world = {
    time: START + 60,
    terms: {
      berth: BERTH,
      account: ACCOUNT,
      token: TOKEN,
      merchant: WALLET,
      price: PRICE,
      periodSeconds: MONTH,
      trialSeconds: 0,
      undoSeconds: 0,
      noticeSeconds: 604_800,
      maxPauseSeconds: 0,
      closed: false,
      maxUndos: 1,
      ...change,
    } as FixedPlanTerms,
    subscriptions: new Map<string, Subscription>(),
    bills: new Map<string, FixedPlanBill>(),
    balances: new Map<bigint, bigint>(),
    /** Wallets enrolled with the purse, by account, and what each still lets through. */
    wallets: new Map<bigint, { holds: bigint; refuses?: string }>(),
    /** What the plan's account holds of the merchant's own, and what the plan has set aside. */
    float: PRICE,
    held: 0n,
    sent: [] as { name: string; amount: bigint; at: number; from: number; moved?: bigint }[],
    released: [] as string[][],
    /** Thrown by the next `bill`, once; with `loseAnswerNext` the bill goes through first. */
    failNext: undefined as Error | undefined,
    loseAnswerNext: false,
    accounts: 0n,
    paused: false,
  };
  const subscribe = (payer: bigint, change: Partial<Subscription> = {}, balance = PRICE * 10n) => {
    const count = [...world.subscriptions.keys()].filter((name) => name.startsWith(`${payer}/`)).length;
    const name = `${payer}/${count + 1}`;
    world.subscriptions.set(name, {
      active: true,
      charged_in_period: 0n,
      charged_total: 0n,
      expires_at: 0n,
      handovers: 0,
      limit: PRICE,
      max_total: 0n,
      merchant: ACCOUNT,
      owner: PAYER,
      period: BigInt(MONTH),
      period_start: BigInt(world.time),
      token: TOKEN,
      ...change,
    });
    if (!world.balances.has(payer)) world.balances.set(payer, balance);
    if (payer > world.accounts) world.accounts = payer;
    return name;
  };
  const billOf = (name: string) => world.bills.get(name) ?? { ...NO_BILL };
  const dueOf = (name: string) => {
    const bill = billOf(name);
    if (bill.at !== 0) return bill.from + world.terms.periodSeconds;
    return Number(world.subscriptions.get(name)!.period_start) + world.terms.trialSeconds;
  };
  /** The plan's `bill`, with the refusals the contract gives. */
  const bill = (name: string) => {
    const sub = world.subscriptions.get(name)!;
    const payer = BigInt(name.split('/')[0]!);
    if (world.paused) throw new BerthError(1, 'Paused');
    if (world.terms.closed) throw new FixedPlanError(109, 'Closed');
    const before = billOf(name);
    if (world.time < before.pausedUntil) throw new FixedPlanError(104, 'Paused');
    const due = dueOf(name);
    if (world.time < due) throw new FixedPlanError(103, 'NotDue');
    if (!sub.active) throw new BerthError(28, 'SubscriptionEnded');
    if (sub.limit < world.terms.price) throw new BerthError(29, 'LimitExceeded');
    if (world.balances.get(payer)! < world.terms.price) throw new BerthError(5, 'InsufficientBalance');
    let held = world.held;
    if (before.held) held -= before.amount - before.released;
    held += world.terms.price;
    // Berth keeps 1% of a charge; the account must still hold everything set aside.
    const arrives = world.terms.price - world.terms.price / 100n;
    if (world.float + arrives < world.terms.price) throw new FixedPlanError(107, 'FloatTooLow');
    world.float += arrives - world.terms.price;
    world.held = held;
    world.balances.set(payer, world.balances.get(payer)! - world.terms.price);
    sub.charged_total += world.terms.price;
    const start = Math.max(due, before.pausedUntil);
    const from = world.time - start < world.terms.periodSeconds ? start : world.time;
    world.bills.set(name, {
      amount: world.terms.price,
      at: world.time,
      held: true,
      pausedUntil: before.pausedUntil,
      released: 0n,
      from,
      undoable: world.terms.undoSeconds > 0,
    });
    world.sent.push({ name, amount: world.terms.price, at: world.time, from });
  };
  const failing = () => {
    if (!world.failNext) return;
    const error = world.failNext;
    world.failNext = undefined;
    throw error;
  };
  const ledger: PlanLedger = {
    contractId: BERTH,
    plan: PLAN,
    terms: async () => ({ ...world.terms }),
    ledgerTime: async () => BigInt(world.time),
    accountCount: async () => world.accounts,
    subscriptions: async (payer) =>
      [...world.subscriptions]
        .filter(([name]) => name.startsWith(`${payer}/`))
        .map(([name, subscription]) => ({
          number: Number(name.split('/')[1]),
          subscription: { ...subscription },
        })),
    subscription: async (payer, number) => {
      const found = world.subscriptions.get(`${payer}/${number}`);
      return found ? { ...found } : undefined;
    },
    balance: async (account) => world.balances.get(account) ?? 0n,
    billOf: async (payer, number) => ({ ...billOf(`${payer}/${number}`) }),
    due: async (payer, number) => dueOf(`${payer}/${number}`),
    bill: async (payer, number) => {
      failing();
      bill(`${payer}/${number}`);
      if (world.loseAnswerNext) {
        world.loseAnswerNext = false;
        throw new OutcomeUnknownError('cafe');
      }
      return { hash: `tx${world.sent.length}`, amount: world.terms.price };
    },
    release: async (subscriptions) => {
      const names = subscriptions.map((one) => `${one.payer}/${one.number}`);
      for (const name of names) {
        const found = billOf(name);
        const earned = planEarnedNotFreed(world.terms, found, world.time);
        if (earned === 0n) continue;
        world.held -= earned;
        found.released += earned;
        found.held = found.released < found.amount;
        world.bills.set(name, found);
      }
      world.released.push(names);
      return { hash: `release${world.released.length}` };
    },
  };
  /** The same ledger with a purse beside it. */
  const withPurse: PlanLedger = {
    ...ledger,
    walletOf: async (payer) => (world.wallets.has(payer) ? WALLET : undefined),
    billFromWallet: async (payer, number) => {
      failing();
      const wallet = world.wallets.get(payer);
      if (!wallet) throw new PurseError(201, 'NotEnrolled');
      if (wallet.refuses) throw new PurseError(212, wallet.refuses);
      const moved = world.terms.price - (world.balances.get(payer) ?? 0n);
      if (wallet.holds < moved) throw new PurseError(208, 'WalletTooLow');
      world.balances.set(payer, world.terms.price);
      try {
        bill(`${payer}/${number}`);
      } catch (error) {
        // One transaction: a bill that is refused takes nothing from the wallet.
        world.balances.set(payer, world.terms.price - moved);
        throw error;
      }
      wallet.holds -= moved;
      world.sent[world.sent.length - 1]!.moved = moved;
      return { hash: `tx${world.sent.length}`, moved };
    },
  };
  return { world, ledger, withPurse, subscribe };
}

function receiver() {
  const got: { notice: Notice; signature: string; body: string }[] = [];
  const post = (async (_url: unknown, init?: { body?: unknown; headers?: Record<string, string> }) => {
    const body = String(init?.body);
    got.push({
      notice: JSON.parse(body) as Notice,
      signature: init?.headers?.['berth-signature'] ?? '',
      body,
    });
    return new Response('', { status: 200 });
  }) as unknown as typeof fetch;
  return { post, got, types: () => got.map((item) => item.notice.type) };
}

function memory() {
  let state: PlanBillerState | undefined;
  return {
    load: () => state,
    save: (next: PlanBillerState) => void (state = structuredClone(next)),
    peek: () => state,
  };
}

const subscribed = (payer: bigint, number: number, merchant = ACCOUNT, ledger = 1000) =>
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

const SECRET = 'whsec_plan';

function biller(
  ledger: PlanLedger,
  extra: Partial<ConstructorParameters<typeof PlanBiller>[0]> = {},
  shop = receiver(),
) {
  const rpc = fakeRpc([], 1010);
  const log: string[] = [];
  const made = new PlanBiller({
    ledger,
    rpcUrl: 'http://rpc',
    delivery: { url: 'https://shop.example/billing', secret: SECRET, post: shop.post },
    fetch: rpc.fetch,
    log: (line) => log.push(line),
    ...extra,
  });
  return { biller: made, shop, log };
}

const NOW = 1_800_000_100_000;

test('subscribers of a plan are found on the ledger, billed its price by a key that signs nothing, and reported paid', async () => {
  const plan = planWith();
  const name = plan.subscribe(7n);
  plan.subscribe(8n, { merchant: 3n });
  const { biller: b, shop } = biller(plan.ledger);

  const round = await b.round(NOW);
  assert.equal(round.watching, 1, 'a subscription to another merchant is not this plan’s');
  assert.equal(round.billed, 1);
  assert.equal(round.paid, 1);
  assert.deepEqual(round.bills, [{ subscription: name, hash: 'tx1', amount: PRICE.toString() }]);
  assert.deepEqual(plan.world.sent, [{ name, amount: PRICE, at: START + 60, from: START + 60 }]);

  const { notice, signature, body } = shop.got[0]!;
  assert.equal(notice.type, 'billing.paid');
  assert.equal(notice.txHash, 'tx1');
  assert.deepEqual(notice.data, {
    subscription: '7/1',
    payer: '7',
    number: 1,
    plan: PLAN,
    token: TOKEN,
    price: PRICE.toString(),
    period_start: String(START + 60),
    period_end: String(START + 60 + MONTH),
    amount: PRICE.toString(),
    paid_through: String(START + 60 + MONTH),
    recovered: false,
  });
  assert.equal(await verifyNotice(SECRET, signature, body, 300, NOW), true);
});

test('a new subscription is found from the contract’s events without going through the accounts again', async () => {
  const plan = planWith();
  plan.subscribe(7n);
  const store = memory();
  const rpc = fakeRpc([], 1010);
  const first = new PlanBiller({ ledger: plan.ledger, rpcUrl: 'http://rpc', fetch: rpc.fetch, store });
  await first.round(NOW);
  assert.equal(store.peek()!.swept, true);

  plan.subscribe(12n);
  plan.subscribe(13n, { merchant: 3n });
  let swept = 0;
  const counting: PlanLedger = { ...plan.ledger, accountCount: async () => ((swept += 1), 13n) };
  const later = fakeRpc([subscribed(12n, 1, ACCOUNT, 1020), subscribed(13n, 1, 3n, 1021)], 1030);
  const second = new PlanBiller({ ledger: counting, rpcUrl: 'http://rpc', fetch: later.fetch, store });
  const round = await second.round(NOW + 1000);
  assert.equal(swept, 0);
  assert.equal(round.watching, 2);
  assert.equal(round.billed, 1);
  assert.deepEqual(Object.keys(second.known).sort(), ['12/1', '7/1']);
});

test('rounds within one period bill nothing more and say nothing more', async () => {
  const plan = planWith();
  plan.subscribe(7n);
  const { biller: b, shop } = biller(plan.ledger);
  await b.round(NOW);
  for (let again = 1; again <= 5; again += 1) {
    plan.world.time += 3600;
    const round = await b.round(NOW + again * 3_600_000);
    assert.equal(round.billed, 0);
    assert.equal(round.paid, 1);
  }
  assert.equal(plan.world.sent.length, 1);
  assert.deepEqual(shop.types(), ['billing.paid']);
});

test('every new period is billed once, and a late bill does not move the schedule', async () => {
  const plan = planWith();
  plan.subscribe(7n);
  const { biller: b, shop } = biller(plan.ledger);
  await b.round(NOW);
  for (let period = 1; period <= 3; period += 1) {
    plan.world.time = START + 60 + MONTH * period + 500;
    await b.round(NOW + period * MONTH * 1000);
    await b.round(NOW + period * MONTH * 1000 + 60_000);
  }
  assert.equal(plan.world.sent.length, 4);
  assert.deepEqual(
    plan.world.sent.map((one) => one.from),
    [0, 1, 2, 3].map((period) => START + 60 + MONTH * period),
    'each charge pays for the period that began when it fell due',
  );
  assert.equal(new Set(shop.got.map((item) => item.notice.id)).size, 4);
});

test('a subscriber who cannot pay is passed over, reported once, and billed in the round after the money is there', async () => {
  const plan = planWith();
  const poor = plan.subscribe(7n, {}, 0n);
  plan.subscribe(8n);
  const { biller: b, shop, log } = biller(plan.ledger);

  const first = await b.round(NOW);
  assert.equal(first.billed, 1, 'the others are billed all the same');
  assert.equal(first.short, 1);
  await b.round(NOW + 60_000);
  await b.round(NOW + 120_000);
  assert.equal(plan.world.sent.filter((one) => one.name === poor).length, 0);
  assert.equal(shop.types().filter((type) => type === 'billing.past_due').length, 1);
  assert.equal(log.filter((line) => line.startsWith('short')).length, 1);
  assert.equal(b.known[poor]!.state, 'short');

  plan.world.balances.set(7n, PRICE);
  plan.world.time += 600;
  const after = await b.round(NOW + 600_000);
  assert.equal(after.billed, 1);
  assert.equal(after.short, 0);
  const paid = shop.got.find(
    (item) => item.notice.type === 'billing.paid' && item.notice.data.subscription === poor,
  )!;
  assert.equal(paid.notice.data.recovered, true);
  assert.equal(paid.notice.data.period_start, String(START + 60), 'the period began when it fell due');
});

test('with a purse an account that holds nothing is billed from the wallet that enrolled it', async () => {
  const plan = planWith();
  const name = plan.subscribe(7n, {}, 0n);
  plan.world.wallets.set(7n, { holds: PRICE * 3n });
  const { biller: b, log } = biller(plan.withPurse);

  const round = await b.round(NOW);
  assert.equal(round.billed, 1);
  assert.equal(round.fromWallet, 1);
  assert.deepEqual(round.bills, [
    { subscription: name, hash: 'tx1', amount: PRICE.toString(), moved: PRICE.toString() },
  ]);
  assert.equal(plan.world.wallets.get(7n)!.holds, PRICE * 2n);
  assert.equal(plan.world.balances.get(7n), 0n, 'the account in the contract holds nothing afterwards');
  assert.ok(log.some((line) => /^billed {3}7\/1: .*from the wallet/.test(line)));
});

test('a wallet that stopped, or holds too little, takes nothing; the subscriber is reported short with the reason', async () => {
  const plan = planWith();
  const stopped = plan.subscribe(7n, {}, 0n);
  const empty = plan.subscribe(8n, {}, 0n);
  const none = plan.subscribe(10n, {}, 0n);
  plan.world.wallets.set(7n, { holds: PRICE, refuses: 'Stopped' });
  plan.world.wallets.set(8n, { holds: 1n });
  const { biller: b, shop } = biller(plan.withPurse);

  const round = await b.round(NOW);
  assert.equal(round.billed, 0);
  assert.equal(round.short, 3);
  assert.equal(plan.world.wallets.get(7n)!.holds, PRICE);
  const why = Object.fromEntries(
    shop.got.map((item) => [item.notice.data.subscription as string, item.notice.data.reason as string]),
  );
  assert.match(why[stopped]!, /stopped everything paid from it/);
  assert.match(why[empty]!, /wallet holds too little/);
  assert.match(why[none]!, /no wallet backs it/);

  // The wallet resumes: the next round bills it, with no word from anyone.
  plan.world.wallets.set(7n, { holds: PRICE });
  const next = await b.round(NOW + 60_000);
  assert.equal(next.billed, 1);
  assert.equal(next.short, 2);
});

test('without a purse an account that holds too little is not billed from anywhere', async () => {
  const plan = planWith();
  plan.subscribe(7n, {}, PRICE - 1n);
  plan.world.wallets.set(7n, { holds: PRICE });
  const { biller: b } = biller(plan.ledger);
  const round = await b.round(NOW);
  assert.equal(round.billed, 0);
  assert.equal(round.short, 1);
  assert.equal(plan.world.wallets.get(7n)!.holds, PRICE);
});

test('billers that run at the same moment, or one that lost its file, never bill a period twice', async () => {
  const plan = planWith();
  plan.subscribe(7n);
  plan.subscribe(8n);
  const six = Array.from({ length: 6 }, () => biller(plan.ledger).biller);
  const rounds = await Promise.all(six.map((b) => b.round(NOW)));
  assert.equal(plan.world.sent.length, 2, 'the plan refuses the second bill of a period, whoever sends it');
  assert.equal(
    rounds.reduce((sum, round) => sum + round.billed, 0),
    2,
  );
  assert.equal(
    rounds.reduce((sum, round) => sum + round.failed, 0),
    0,
    'a bill someone else made first is not a failure',
  );

  const fresh = biller(plan.ledger).biller;
  const again = await fresh.round(NOW + 1000);
  assert.equal(again.billed, 0);
  assert.equal(again.paid, 2);
  assert.equal(plan.world.sent.length, 2);
});

test('a biller that is stopped and started again goes on from its file and repeats no notice', async () => {
  const plan = planWith();
  plan.subscribe(7n);
  plan.subscribe(8n, {}, 0n);
  const store = memory();
  const shop = receiver();
  await biller(plan.ledger, { store }, shop).biller.round(NOW);
  assert.deepEqual(shop.types().sort(), ['billing.paid', 'billing.past_due']);

  const restarted = biller(plan.ledger, { store }, shop);
  const round = await restarted.biller.round(NOW + 60_000);
  assert.equal(round.billed, 0);
  assert.equal(round.paid, 1);
  assert.equal(round.short, 1);
  assert.equal(shop.got.length, 2, 'what was said before the stop is not said again');
  assert.equal(restarted.log.filter((line) => line.startsWith('went through')).length, 0);
});

test('a paused subscription is not billed, and one that ended is reported once and left alone', async () => {
  const plan = planWith();
  const paused = plan.subscribe(7n);
  const gone = plan.subscribe(8n);
  plan.world.bills.set(paused, { ...NO_BILL, pausedUntil: START + 5000 });
  plan.world.subscriptions.get(gone)!.active = false;
  const { biller: b, shop } = biller(plan.ledger);

  const round = await b.round(NOW);
  assert.equal(round.billed, 0);
  assert.equal(round.paused, 1);
  assert.equal(round.ended, 1);
  assert.equal(b.known[gone]!.ended, 'cancelled');
  const next = await b.round(NOW + 60_000);
  assert.equal(next.watching, 1);
  assert.equal(next.ended, 0);
  assert.deepEqual(shop.types(), ['billing.ended']);

  plan.world.time = START + 5001;
  const after = await b.round(NOW + 5_000_000);
  assert.equal(after.billed, 1, 'billed once the pause is over');
});

test('a subscription whose signed limit is below the price is not sent a bill, and that is said once', async () => {
  const plan = planWith();
  plan.subscribe(7n, { limit: PRICE - 1n });
  const { biller: b, log } = biller(plan.ledger);
  const round = await b.round(NOW);
  await b.round(NOW + 60_000);
  assert.equal(round.unbillable, 1);
  assert.equal(plan.world.sent.length, 0);
  assert.equal(log.filter((line) => line.startsWith('no bill')).length, 1);
});

test('when the plan’s float is too low the round stops billing and says why; a closed plan bills nobody', async () => {
  const plan = planWith();
  plan.subscribe(7n);
  plan.subscribe(8n);
  plan.world.float = 0n;
  const { biller: b, log } = biller(plan.ledger);
  const round = await b.round(NOW);
  assert.equal(round.billed, 0);
  assert.equal(round.waiting, 2);
  assert.match(round.stopped!, /FloatTooLow/);
  assert.equal(log.filter((line) => line.startsWith('STOPPED')).length, 1);

  plan.world.float = PRICE;
  assert.equal((await b.round(NOW + 60_000)).billed, 2, 'billed in the round after the float is back');

  const closed = planWith({ closed: true });
  closed.subscribe(7n);
  const shut = await biller(closed.ledger).biller.round(NOW);
  assert.equal(shut.billed, 0);
  assert.equal(shut.waiting, 1);
  assert.match(shut.stopped!, /closed/);
});

test('while Berth is paused by its admin nothing is billed, and the round says so', async () => {
  const plan = planWith();
  plan.subscribe(7n);
  plan.world.paused = true;
  const { biller: b } = biller(plan.ledger);
  const round = await b.round(NOW);
  assert.equal(round.billed, 0);
  assert.match(round.stopped!, /Berth is paused/);
  plan.world.paused = false;
  assert.equal((await b.round(NOW + 60_000)).billed, 1);
});

test('a bill whose outcome is unknown is left alone for six minutes and never sent twice', async () => {
  const plan = planWith();
  plan.subscribe(7n);
  plan.world.loseAnswerNext = true;
  const { biller: b, log } = biller(plan.ledger);
  const round = await b.round(NOW);
  assert.equal(round.failed, 1);
  assert.ok(log.some((line) => line.startsWith('UNKNOWN')));
  assert.equal((await b.round(NOW + 60_000)).failed, 1, 'not looked at while the bill may still land');
  const after = await b.round(NOW + 7 * 60_000);
  assert.equal(after.billed, 0);
  assert.equal(after.paid, 1);
  assert.equal(plan.world.sent.length, 1);
});

test('a bill that was not sent is tried again in the next round', async () => {
  const plan = planWith();
  plan.subscribe(7n);
  plan.world.failNext = new NotSentError('the network is busy. Nothing was sent');
  const { biller: b, log } = biller(plan.ledger);
  assert.equal((await b.round(NOW)).failed, 1);
  assert.ok(log.some((line) => line.startsWith('not sent')));
  assert.equal((await b.round(NOW + 60_000)).billed, 1);
});

test('what a charge earned is freed for the merchant once its period is over and nobody billed again', async () => {
  const plan = planWith();
  const short = plan.subscribe(7n, {}, PRICE);
  const steady = plan.subscribe(8n);
  const { biller: b } = biller(plan.ledger);
  await b.round(NOW);
  assert.equal(plan.world.held, PRICE * 2n);

  // In the middle of the period nothing is released: the next bill would free it anyway.
  plan.world.time += MONTH / 2;
  const mid = await b.round(NOW + 1000);
  assert.equal(mid.released, 0);
  assert.equal(plan.world.released.length, 0);

  // A period later one subscriber has run out of money. Its last charge is earned whole and still set aside.
  plan.world.time = START + 60 + MONTH + 10;
  const next = await b.round(NOW + 2000);
  assert.equal(next.billed, 1);
  assert.equal(next.short, 1);
  assert.equal(next.released, 1);
  assert.deepEqual(plan.world.released, [[short]]);
  assert.deepEqual(next.releases, ['release1']);
  assert.equal(plan.world.held, PRICE, 'only the running period of the other subscriber is still set aside');
  assert.equal(plan.world.bills.get(steady)!.held, true);

  const later = await b.round(NOW + 3000);
  assert.equal(later.released, 0, 'what is freed is not freed again');
});

test('a subscription ended in Berth itself, outside the plan, still has its last charge freed once the period is over', async () => {
  const plan = planWith();
  const name = plan.subscribe(7n);
  const store = memory();
  const { biller: b } = biller(plan.ledger, { store });
  await b.round(NOW);
  // Berth's own cancel returns nothing and tells the plan nothing: the charge stays set aside.
  plan.world.subscriptions.get(name)!.active = false;
  plan.world.time += 3600;
  const ended = await b.round(NOW + 1000);
  assert.equal(ended.ended, 1);
  assert.equal(ended.released, 0);
  assert.equal(store.peek()!.known[name]!.unfreed, true);

  plan.world.time = START + 60 + MONTH + 1;
  const over = await biller(plan.ledger, { store }).biller.round(NOW + 2000);
  assert.equal(over.watching, 0);
  assert.equal(over.released, 1);
  assert.equal(plan.world.held, 0n);
  const after = await biller(plan.ledger, { store }).biller.round(NOW + 3000);
  assert.equal(after.released, 0);
  assert.equal(store.peek()!.known[name]!.unfreed, undefined);
  assert.equal(plan.world.released.length, 1);
});

test('with freeEarned a running period’s earnings are freed too, but never a charge that can still be undone', async () => {
  const plan = planWith({ undoSeconds: 3600 });
  plan.subscribe(7n);
  const { biller: b } = biller(plan.ledger, { freeEarned: true });
  await b.round(NOW);
  plan.world.time += 600;
  assert.equal((await b.round(NOW + 1000)).released, 0, 'inside the time to undo nothing is earned yet');
  plan.world.time += MONTH / 2;
  const mid = await b.round(NOW + 2000);
  assert.equal(mid.released, 1);
  assert.ok(plan.world.held < PRICE && plan.world.held > 0n);
});
