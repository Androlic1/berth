import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, rpc } from '@stellar/stellar-sdk';
import {
  Berth,
  BerthError,
  NotSentError,
  TESTNET,
  billingOf,
  planOf,
  readBilling,
  type Account,
  type BillingReads,
  type Plan,
  type Subscription,
} from '../src/index.js';
import { BERTH, PAYER, TOKEN } from './fixtures.js';

const OTHER_TOKEN = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
/** Stands for a purse contract; nothing is asked of it here. */
const PURSE = OTHER_TOKEN;
const PRICE = 50_000_000n;
const MONTH = 2_592_000n;
const START = 1_800_000_000n;

function subscription(change: Partial<Subscription> = {}): Subscription {
  return {
    active: true,
    charged_in_period: 0n,
    charged_total: 0n,
    expires_at: 0n,
    handovers: 0,
    limit: PRICE,
    max_total: 0n,
    merchant: 1n,
    owner: PAYER,
    period: MONTH,
    period_start: START,
    token: TOKEN,
    ...change,
  };
}

const owner: Account = { created_ledger: 10, handovers: 0, owner: PAYER };

test('a new subscription owes the price of its first period', () => {
  const billing = billingOf(subscription(), PRICE, START + 5n);
  assert.equal(billing.state, 'due');
  assert.equal(billing.due, PRICE);
  assert.equal(billing.periodStart, START);
  assert.equal(billing.periodEnd, START + MONTH);
  assert.equal(billing.paidThrough, 0n);
});

test('a period that was charged is paid to its end, and owes nothing', () => {
  const billing = billingOf(
    subscription({ charged_in_period: PRICE, charged_total: PRICE }),
    PRICE,
    START + 99n,
  );
  assert.equal(billing.state, 'paid');
  assert.equal(billing.due, 0n);
  assert.equal(billing.paidThrough, START + MONTH);
});

test('the last second of a period still belongs to it, the next second does not', () => {
  const paid = subscription({ charged_in_period: PRICE, charged_total: PRICE });
  assert.equal(billingOf(paid, PRICE, START + MONTH - 1n).state, 'paid');
  const next = billingOf(paid, PRICE, START + MONTH);
  assert.equal(next.state, 'due');
  assert.equal(next.due, PRICE);
  assert.equal(next.periodStart, START + MONTH);
  assert.equal(next.paidThrough, 0n);
});

test('after several periods without a charge the count is for the period of now', () => {
  const stale = subscription({ charged_in_period: PRICE, charged_total: PRICE });
  const billing = billingOf(stale, PRICE, START + MONTH * 3n + 17n);
  assert.equal(billing.state, 'due');
  assert.equal(billing.periodStart, START + MONTH * 3n);
  assert.equal(billing.periodEnd, START + MONTH * 4n);
  assert.equal(billing.charged, 0n);
});

test('a period charged in part owes the rest, not the whole price again', () => {
  const billing = billingOf(
    subscription({ charged_in_period: 20_000_000n, charged_total: 20_000_000n }),
    PRICE,
    START + 60n,
  );
  assert.equal(billing.state, 'due');
  assert.equal(billing.due, 30_000_000n);
  assert.equal(billing.charged, 20_000_000n);
});

test('a time from before the period started is taken as its start', () => {
  const billing = billingOf(subscription({ charged_in_period: PRICE }), PRICE, START - 4n);
  assert.equal(billing.state, 'paid');
  assert.equal(billing.periodStart, START);
});

test('an account that holds less than what is due is short, one that holds exactly enough is due', () => {
  assert.equal(billingOf(subscription(), PRICE, START, { balance: PRICE - 1n }).state, 'short');
  assert.equal(billingOf(subscription(), PRICE, START, { balance: PRICE }).state, 'due');
  assert.equal(billingOf(subscription(), PRICE, START, { balance: PRICE - 1n }).due, PRICE);
});

test('a cancelled subscription has ended, and keeps the period it paid for', () => {
  const billing = billingOf(
    subscription({ active: false, charged_in_period: PRICE, charged_total: PRICE }),
    PRICE,
    START + 10n,
  );
  assert.equal(billing.state, 'ended');
  assert.equal(billing.reason, 'cancelled');
  assert.equal(billing.due, 0n);
  assert.equal(billing.paidThrough, START + MONTH);
});

test('a subscription past the end date its subscriber set has ended', () => {
  const dated = subscription({ expires_at: START + 100n });
  assert.equal(billingOf(dated, PRICE, START + 100n).state, 'due');
  const after = billingOf(dated, PRICE, START + 101n);
  assert.equal(after.state, 'ended');
  assert.equal(after.reason, 'expired');
});

test('a paying account that changed owner ends the subscription, even back in the same hands', () => {
  const sold = billingOf(subscription(), PRICE, START, {
    account: { ...owner, owner: Keypair.random().publicKey(), handovers: 1 },
  });
  assert.equal(sold.reason, 'owner changed');
  const back = billingOf(subscription(), PRICE, START, { account: { ...owner, handovers: 2 } });
  assert.equal(back.state, 'ended');
  assert.equal(back.reason, 'owner changed');
  assert.equal(billingOf(subscription(), PRICE, START, { account: owner }).state, 'due');
});

test('a total that leaves less than what is due ends it; a total that covers it does not', () => {
  const capped = subscription({ max_total: PRICE * 2n, charged_total: PRICE * 2n - 1n });
  const billing = billingOf(capped, PRICE, START + MONTH * 2n);
  assert.equal(billing.state, 'ended');
  assert.equal(billing.reason, 'total reached');
  const enough = subscription({ max_total: PRICE * 2n, charged_total: PRICE });
  assert.equal(billingOf(enough, PRICE, START + MONTH).state, 'due');
});

test('a limit below the price can never pay it', () => {
  const billing = billingOf(subscription({ limit: PRICE - 1n }), PRICE, START);
  assert.equal(billing.state, 'ended');
  assert.equal(billing.reason, 'limit below price');
});

test('a subscription pays for the dearest plan its limit covers, in its own token and period', () => {
  const plans: Plan[] = [
    { name: 'basic', token: TOKEN, price: 10_000_000n, periodSeconds: Number(MONTH) },
    { name: 'pro', token: TOKEN, price: PRICE, periodSeconds: Number(MONTH) },
    { name: 'team', token: TOKEN, price: PRICE * 4n, periodSeconds: Number(MONTH) },
    { name: 'weekly', token: TOKEN, price: PRICE, periodSeconds: 604_800 },
    { name: 'other money', token: OTHER_TOKEN, price: PRICE, periodSeconds: Number(MONTH) },
  ];
  assert.equal(planOf(subscription(), plans)?.name, 'pro');
  assert.equal(planOf(subscription({ limit: PRICE - 1n }), plans)?.name, 'basic');
  assert.equal(planOf(subscription({ limit: 1n }), plans), undefined);
  assert.equal(planOf(subscription({ period: 604_800n }), plans)?.name, 'weekly');
  assert.equal(planOf(subscription({ token: OTHER_TOKEN }), plans)?.name, 'other money');
  assert.equal(planOf(subscription({ period: 60n }), plans), undefined);
});

/**
 * The few things on a ledger a charge is decided on: the merchant key's
 * sequence number, one subscription, the payer's balance and the time. A
 * charge is a transaction with a number, and the ledger applies it only
 * when the number is the next one, as the real ledger does.
 */
function ledgerWith(start: Partial<Subscription> = {}) {
  const state = {
    ledger: 100,
    time: START + 30n,
    sequence: 5n,
    balance: PRICE * 10n,
    subscription: subscription(start) as Subscription | undefined,
    applied: [] as bigint[],
    refused: 0,
  };
  const apply = (sequence: bigint, amount: bigint): boolean => {
    if (sequence !== state.sequence + 1n) {
      state.refused += 1;
      return false;
    }
    state.sequence = sequence;
    state.ledger += 1;
    const sub = state.subscription!;
    const elapsed = state.time - sub.period_start;
    if (elapsed >= sub.period) {
      sub.period_start += (elapsed / sub.period) * sub.period;
      sub.charged_in_period = 0n;
    }
    sub.charged_in_period += amount;
    sub.charged_total += amount;
    state.balance -= amount;
    state.applied.push(amount);
    return true;
  };
  return { state, apply };
}

/** A Berth whose reads and charges go to `world` instead of a network. */
function berthOn(
  world: ReturnType<typeof ledgerWith>,
  hooks: {
    beforeBuild?: () => Promise<void>;
    staleReads?: number;
    /** A purse, and whether the subscriber's wallet enrolled with it and allows it enough. */
    purse?: { backed: boolean };
  } = {},
) {
  const key = Keypair.random();
  const berth = new Berth({
    contractId: BERTH,
    network: TESTNET,
    signer: key,
    ...(hooks.purse ? { purse: PURSE } : {}),
  });
  const client = (berth as unknown as { client: Record<string, unknown> }).client;
  const { state } = world;
  let stale = hooks.staleReads ?? 0;
  const read =
    <T>(value: () => T) =>
    async () => {
      await Promise.resolve();
      return { result: value(), simulation: { latestLedger: stale-- > 0 ? state.ledger - 5 : state.ledger } };
    };
  client.subscription = () => read(() => (state.subscription ? { ...state.subscription } : undefined))();
  client.account = () => read(() => owner)();
  client.balance = () => read(() => state.balance)();
  let builds = 0;
  client.charge = async ({ amount }: { amount: bigint }) => {
    builds += 1;
    await hooks.beforeBuild?.();
    const sequence = state.sequence + 1n;
    return {
      built: { sequence: sequence.toString() },
      signAndSend: async () => {
        if (!world.apply(sequence, amount)) {
          throw new Error(
            'Sending the transaction to the network failed!\n' +
              JSON.stringify({ status: 'ERROR', errorResult: { result: 'tx_bad_seq' } }),
          );
        }
        return {
          sendTransactionResponse: { hash: `charge${state.applied.length}` },
          getTransactionResponse: { status: 'SUCCESS' },
          result: undefined,
        };
      },
    };
  };
  // The purse's call: the wallet pays in what the account is short of, and the charge follows in the same transaction.
  let fromWallet = 0;
  (berth as unknown as Record<string, unknown>).chargeFromWallet = async (
    _payer: bigint,
    _number: number,
    amount: bigint,
  ) => {
    if (!hooks.purse?.backed) return undefined;
    fromWallet += 1;
    const sequence = state.sequence + 1n;
    return {
      built: { sequence: sequence.toString() },
      signAndSend: async () => {
        const short = amount - state.balance;
        if (short > 0n) state.balance += short;
        if (!world.apply(sequence, amount)) {
          throw new Error(
            'Sending the transaction to the network failed!\n' +
              JSON.stringify({ status: 'ERROR', errorResult: { result: 'tx_bad_seq' } }),
          );
        }
        return {
          sendTransactionResponse: { hash: `purse${state.applied.length}` },
          getTransactionResponse: { status: 'SUCCESS' },
          result: undefined,
        };
      },
    };
  };
  return { berth, builds: () => builds, fromWallet: () => fromWallet };
}

/** Points the server reads the SDK makes itself at `world`, until `restore`. */
function serverOn(world: ReturnType<typeof ledgerWith>) {
  const proto = rpc.Server.prototype as unknown as Record<string, unknown>;
  const real = { entries: proto.getLedgerEntries, latest: proto.getLatestLedger };
  proto.getLedgerEntries = async () => ({
    entries: [{ val: { type: 'account', value: { seqNum: world.state.sequence } } }],
    latestLedger: world.state.ledger,
  });
  proto.getLatestLedger = async () => ({
    sequence: world.state.ledger,
    closeTime: world.state.time.toString(),
  });
  return () => {
    proto.getLedgerEntries = real.entries;
    proto.getLatestLedger = real.latest;
  };
}

function readsOf(
  world: ReturnType<typeof ledgerWith>,
  ledgers: { subscription?: number[] } = {},
): BillingReads {
  const { state } = world;
  const answers = [...(ledgers.subscription ?? [])];
  return {
    sequence: async () => ({ value: state.sequence, ledger: state.ledger }),
    subscription: async () => ({
      value: state.subscription,
      ledger: answers.length ? answers.shift()! : state.ledger,
    }),
    account: async () => ({ value: owner, ledger: state.ledger }),
    balance: async () => ({ value: state.balance, ledger: state.ledger }),
    clock: async () => state.time,
  };
}

test('what is read for a charge holds for the sequence number that was read first', async () => {
  const world = ledgerWith();
  const read = await readBilling(readsOf(world), PRICE, 4, 0);
  assert.equal(read.sequence, 5n);
  assert.equal(read.billing.state, 'due');
  assert.equal(read.billing.due, PRICE);
});

test('a subscription read from an older ledger than the sequence number is read again', async () => {
  const world = ledgerWith();
  // The first answer is from ledger 95, before the number was read at 100.
  const read = await readBilling(readsOf(world, { subscription: [95] }), PRICE, 4, 0);
  assert.equal(read.billing.state, 'due');
  await assert.rejects(
    readBilling(readsOf(world, { subscription: [95, 96, 97, 98] }), PRICE, 4, 0),
    (error: unknown) => {
      assert.ok(error instanceof NotSentError);
      assert.match(error.message, /older ledger.*Nothing was sent/);
      return true;
    },
  );
});

test('a server that does not say which ledger it read from is taken at its word', async () => {
  const world = ledgerWith();
  const read = await readBilling(readsOf(world, { subscription: [0] }), PRICE, 4, 0);
  assert.equal(read.billing.state, 'due');
});

test('a subscription that is not on the ledger cannot be billed', async () => {
  const world = ledgerWith();
  world.state.subscription = undefined;
  await assert.rejects(readBilling(readsOf(world), PRICE, 4, 0), /not on the ledger/);
});

test('billing charges what is due, once, and then nothing however often it is asked', async () => {
  const world = ledgerWith();
  const restore = serverOn(world);
  try {
    const { berth, builds } = berthOn(world);
    const first = await berth.bill(7n, 1, PRICE);
    assert.equal(first.charged, PRICE);
    assert.equal(first.hash, 'charge1');
    assert.equal(first.before.state, 'due');
    for (let again = 0; again < 3; again += 1) {
      const next = await berth.bill(7n, 1, PRICE);
      assert.equal(next.charged, 0n);
      assert.equal(next.hash, undefined);
      assert.equal(next.before.state, 'paid');
    }
    assert.deepEqual(world.state.applied, [PRICE]);
    assert.equal(builds(), 1, 'no transaction was even built for a period that is paid');
  } finally {
    restore();
  }
});

test('billing charges again when the next period has begun, and not before', async () => {
  const world = ledgerWith();
  const restore = serverOn(world);
  try {
    const { berth } = berthOn(world);
    await berth.bill(7n, 1, PRICE);
    world.state.time = START + MONTH - 1n;
    assert.equal((await berth.bill(7n, 1, PRICE)).charged, 0n);
    world.state.time = START + MONTH;
    const second = await berth.bill(7n, 1, PRICE);
    assert.equal(second.charged, PRICE);
    assert.equal(second.before.periodStart, START + MONTH);
    assert.deepEqual(world.state.applied, [PRICE, PRICE]);
  } finally {
    restore();
  }
});

test('billing sends nothing when the account is short, and charges once the money is there', async () => {
  const world = ledgerWith();
  world.state.balance = PRICE - 1n;
  const restore = serverOn(world);
  try {
    const { berth, builds } = berthOn(world);
    const short = await berth.bill(7n, 1, PRICE);
    assert.equal(short.charged, 0n);
    assert.equal(short.before.state, 'short');
    assert.equal(builds(), 0);
    world.state.balance = PRICE;
    assert.equal((await berth.bill(7n, 1, PRICE)).charged, PRICE);
  } finally {
    restore();
  }
});

test('billing takes only the rest of a period that was charged in part', async () => {
  const world = ledgerWith({ limit: PRICE * 3n, charged_in_period: 20_000_000n, charged_total: 20_000_000n });
  const restore = serverOn(world);
  try {
    const { berth } = berthOn(world);
    assert.equal((await berth.bill(7n, 1, PRICE)).charged, 30_000_000n);
    assert.equal(world.state.subscription!.charged_in_period, PRICE);
  } finally {
    restore();
  }
});

test('billing reports an ended subscription and sends nothing', async () => {
  const world = ledgerWith({ active: false });
  const restore = serverOn(world);
  try {
    const { berth, builds } = berthOn(world);
    const billed = await berth.bill(7n, 1, PRICE);
    assert.equal(billed.before.state, 'ended');
    assert.equal(billed.before.reason, 'cancelled');
    assert.equal(builds(), 0);
  } finally {
    restore();
  }
});

test('two billers with one key at the same moment charge a period once, even under a limit that would allow three', async () => {
  const world = ledgerWith({ limit: PRICE * 3n });
  const restore = serverOn(world);
  try {
    const one = berthOn(world).berth;
    const other = berthOn(world).berth;
    // Same key on the ledger: one line of sequence numbers.
    const [a, b] = await Promise.all([one.bill(7n, 1, PRICE), other.bill(7n, 1, PRICE)]);
    assert.deepEqual(world.state.applied, [PRICE]);
    assert.deepEqual([a.charged, b.charged].sort(), [0n, PRICE]);
    assert.equal(world.state.refused, 1, 'the second transaction carried a spent number and was refused');
  } finally {
    restore();
  }
});

test('a charge by someone else between the reads and the build is noticed by the sequence number', async () => {
  const world = ledgerWith({ limit: PRICE * 3n });
  const restore = serverOn(world);
  try {
    const first = berthOn(world).berth;
    // While the slow biller is about to build, the other one bills the period.
    let interrupted = false;
    const slow = berthOn(world, {
      beforeBuild: async () => {
        if (interrupted) return;
        interrupted = true;
        assert.equal((await first.bill(7n, 1, PRICE)).charged, PRICE);
      },
    });
    const billed = await slow.berth.bill(7n, 1, PRICE);
    assert.equal(billed.charged, 0n, 'the slow biller read again and found the period paid');
    assert.equal(billed.before.state, 'paid');
    assert.deepEqual(world.state.applied, [PRICE]);
    assert.equal(world.state.refused, 0, 'it never sent the transaction it had built on a newer number');
    assert.equal(slow.builds(), 1);
  } finally {
    restore();
  }
});

test('a key that keeps being used elsewhere stops the charge with nothing sent', async () => {
  const world = ledgerWith({ limit: PRICE * 3n });
  const restore = serverOn(world);
  try {
    // Something else spends a sequence number every time a charge is about to be built.
    const busy = berthOn(world, {
      beforeBuild: async () => {
        world.state.sequence += 1n;
      },
    });
    await assert.rejects(busy.berth.bill(7n, 1, PRICE), (error: unknown) => {
      assert.ok(error instanceof NotSentError);
      assert.match(error.message, /used by another program.*Nothing was sent/);
      return true;
    });
    assert.deepEqual(world.state.applied, []);
  } finally {
    restore();
  }
});

test('a contract refusal while billing is passed on by its name', async () => {
  const world = ledgerWith();
  const restore = serverOn(world);
  try {
    const { berth } = berthOn(world);
    const client = (berth as unknown as { client: Record<string, unknown> }).client;
    client.charge = async () => {
      throw new Error('HostError: Error(Contract, #5)');
    };
    await assert.rejects(berth.bill(7n, 1, PRICE), (error: unknown) => {
      assert.ok(error instanceof BerthError);
      return true;
    });
  } finally {
    restore();
  }
});

test('with a purse, an account that is short is charged from the wallet, once a period', async () => {
  const world = ledgerWith();
  world.state.balance = 0n;
  const restore = serverOn(world);
  try {
    const { berth, builds, fromWallet } = berthOn(world, { purse: { backed: true } });
    const billed = await berth.bill(7n, 1, PRICE);
    assert.equal(billed.before.state, 'short');
    assert.equal(billed.charged, PRICE);
    assert.equal(billed.hash, 'purse1');
    // The plain charge was never built: the account could not have paid it.
    assert.equal(builds(), 0);
    assert.equal(world.state.balance, 0n);
    const again = await berth.bill(7n, 1, PRICE);
    assert.equal(again.before.state, 'paid');
    assert.equal(again.charged, 0n);
    assert.equal(fromWallet(), 1);
    assert.deepEqual(world.state.applied, [PRICE]);
  } finally {
    restore();
  }
});

test('with a purse, a wallet that has not enrolled or allows too little leaves the account short', async () => {
  const world = ledgerWith();
  world.state.balance = PRICE - 1n;
  const restore = serverOn(world);
  try {
    const { berth, builds, fromWallet } = berthOn(world, { purse: { backed: false } });
    const billed = await berth.bill(7n, 1, PRICE);
    assert.equal(billed.before.state, 'short');
    assert.equal(billed.charged, 0n);
    assert.equal(billed.hash, undefined);
    assert.equal(builds() + fromWallet(), 0);
    assert.deepEqual(world.state.applied, []);
  } finally {
    restore();
  }
});

test('with a purse, an account that holds the price is charged from the account as ever', async () => {
  const world = ledgerWith();
  const restore = serverOn(world);
  try {
    const { berth, builds, fromWallet } = berthOn(world, { purse: { backed: true } });
    const billed = await berth.bill(7n, 1, PRICE);
    assert.equal(billed.before.state, 'due');
    assert.equal(billed.hash, 'charge1');
    assert.equal(builds(), 1);
    assert.equal(fromWallet(), 0);
  } finally {
    restore();
  }
});

test('two billers with a purse and one key do not take a period from the wallet twice', async () => {
  const world = ledgerWith({ limit: PRICE * 3n });
  world.state.balance = 0n;
  const restore = serverOn(world);
  try {
    const one = berthOn(world, { purse: { backed: true } }).berth;
    const other = berthOn(world, { purse: { backed: true } }).berth;
    const billed = await Promise.all([one.bill(7n, 1, PRICE), other.bill(7n, 1, PRICE)]);
    assert.equal(billed[0].charged + billed[1].charged, PRICE);
    assert.deepEqual(world.state.applied, [PRICE]);
  } finally {
    restore();
  }
});

test('the purse a deployment was given stays with it under another key or fee limit', () => {
  const berth = new Berth({ contractId: BERTH, network: TESTNET });
  assert.equal(berth.purse, undefined);
  const withPurse = berth.withPurse(PURSE);
  assert.equal(withPurse.purse, PURSE);
  assert.equal(withPurse.as(Keypair.random()).purse, PURSE);
  assert.equal(withPurse.withMaxFee(1_000_000n).purse, PURSE);
  assert.equal(withPurse.withMaxFee(1_000_000n).maxFee, 1_000_000n);
  assert.equal(withPurse.withPurse(undefined).purse, undefined);
});

test('a price of nothing is refused before anything is read', async () => {
  const world = ledgerWith();
  const { berth } = berthOn(world);
  await assert.rejects(berth.bill(7n, 1, 0n), /more than zero/);
});
