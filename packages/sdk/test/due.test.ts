import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  InvoiceStatus,
  ReceiptStatus,
  StillChanging,
  readDue,
  type Deposit,
  type DueReads,
  type Invoice,
  type Receipt,
} from '../src/index.js';
import { PAYER, TOKEN } from './fixtures.js';

const OTHER_TOKEN = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const AMOUNT = 125_000_000n;

/**
 * A small ledger an invoice lives on: what it was credited, what waits at
 * its drop address, the transfers to its W address and their receipts. The
 * reads answer from it one at a time, as the real ones do, and `before`
 * lets a test change the ledger right before one particular read answers.
 */
function ledgerWith(start: { received?: bigint; drop?: bigint; status?: InvoiceStatus } = {}) {
  const state = {
    ledger: 100,
    received: start.received ?? 0n,
    status: start.status ?? InvoiceStatus.Open,
    drop: start.drop ?? 0n,
    deposits: [] as Deposit[],
    receipts: new Map<Deposit, ReceiptStatus>(),
    rejected: new Set<Deposit>(),
    exists: true,
  };
  const asked: string[] = [];
  const before: Partial<Record<keyof DueReads, (n: number) => void>> = {};
  const count: Record<string, number> = {};
  const answer = <T>(name: keyof DueReads, value: () => T, ledger = () => state.ledger) => {
    count[name] = (count[name] ?? 0) + 1;
    asked.push(name);
    before[name]?.(count[name]);
    return Promise.resolve({ value: value(), ledger: ledger() });
  };
  const invoice = (): Invoice | undefined =>
    state.exists
      ? ({ amount: AMOUNT, received: state.received, status: state.status, token: TOKEN } as Invoice)
      : undefined;
  const reads: DueReads = {
    invoice: () => answer('invoice', invoice),
    deposits: () => answer('deposits', () => [...state.deposits]),
    atDrop: () => answer('atDrop', () => state.drop),
    receipt: (deposit) =>
      answer('receipt', () =>
        state.receipts.has(deposit) ? ({ status: state.receipts.get(deposit) } as Receipt) : undefined,
      ),
    rejected: (deposit) => answer('rejected', () => state.rejected.has(deposit)),
  };
  let next = 0;
  const sent = (amount: bigint, token = TOKEN): Deposit => {
    next += 1;
    const deposit: Deposit = {
      event: { ledger: state.ledger, txHash: `${next}`.padStart(64, '0'), opIndex: 0, eventIndex: 0 },
      token,
      from: PAYER,
      id: 1n,
      amount,
      kind: 'transfer',
      closedAt: '2026-12-20T00:00:00Z',
    };
    state.deposits.push(deposit);
    return deposit;
  };
  /** What `collect` does: the money leaves the drop address and is credited. */
  const collect = () => {
    state.ledger += 1;
    state.received += state.drop;
    state.drop = 0n;
    if (state.received >= AMOUNT) state.status = InvoiceStatus.Paid;
  };
  /** What the attesters do: the deposit gets its receipt and is credited. */
  const credit = (deposit: Deposit) => {
    state.ledger += 1;
    state.receipts.set(deposit, ReceiptStatus.Credited);
    state.received += deposit.amount;
    if (state.received >= AMOUNT) state.status = InvoiceStatus.Paid;
  };
  return { state, reads, before, asked, count, sent, collect, credit };
}

const quick = (reads: DueReads, attempts = 4) => readDue(reads, attempts, 0);

test('an invoice nobody paid is due in full', async () => {
  const { reads } = ledgerWith();
  const now = await quick(reads);
  assert.deepEqual(
    { open: now.open, due: now.due, atDrop: now.atDrop, onWay: now.onWay, left: now.left },
    { open: true, due: AMOUNT, atDrop: 0n, onWay: 0n, left: AMOUNT },
  );
});

test('money waiting at the drop address and money credited both count as paid', async () => {
  const { reads } = ledgerWith({ received: 25_000_000n, drop: 50_000_000n });
  const now = await quick(reads);
  assert.equal(now.due, 100_000_000n);
  assert.equal(now.atDrop, 50_000_000n);
  assert.equal(now.left, 50_000_000n);
});

test('more waiting than is due leaves nothing to pay, never a negative amount', async () => {
  const { reads } = ledgerWith({ drop: AMOUNT + 1n });
  assert.equal((await quick(reads)).left, 0n);
});

test('a transfer to the W address counts until it is credited or refused', async () => {
  const world = ledgerWith();
  const unreported = world.sent(10_000_000n);
  const pending = world.sent(20_000_000n);
  const refused = world.sent(30_000_000n);
  world.sent(40_000_000n, OTHER_TOKEN);
  world.state.receipts.set(pending, ReceiptStatus.Pending);
  world.state.rejected.add(refused);
  let now = await quick(world.reads);
  // The unreported one and the pending one are on their way. The refused
  // one will not be credited, and the other token is not what is asked for.
  assert.equal(now.onWay, 30_000_000n);
  assert.equal(now.left, AMOUNT - 30_000_000n);

  world.credit(unreported);
  now = await quick(world.reads);
  assert.equal(now.onWay, 20_000_000n);
  assert.equal(now.due, AMOUNT - 10_000_000n);
  assert.equal(now.left, AMOUNT - 30_000_000n);
});

test('a collect that lands between two reads does not make paid money due again', async () => {
  const world = ledgerWith({ drop: AMOUNT });
  // The invoice has been read as unpaid; the collect lands right before the
  // drop address is read, which then answers that nothing waits there.
  world.before.atDrop = (n) => n === 1 && world.collect();
  const now = await quick(world.reads);
  assert.equal(now.left, 0n);
  assert.equal(now.due, 0n);
  assert.equal(now.open, false);
  assert.equal(now.invoice.received, AMOUNT);
  assert.equal(world.count.atDrop, 2, 'everything was read again after the invoice was seen to change');
});

test('a partial collect between two reads gives what is really left', async () => {
  const world = ledgerWith({ drop: 50_000_000n });
  world.before.atDrop = (n) => n === 1 && world.collect();
  const now = await quick(world.reads);
  assert.equal(now.invoice.received, 50_000_000n);
  assert.equal(now.left, 75_000_000n);
});

test('a deposit credited between two reads does not make paid money due again', async () => {
  const world = ledgerWith();
  const deposit = world.sent(AMOUNT);
  // The invoice has been read as unpaid; the attesters credit the deposit
  // right before its receipt is read, which then says it is no longer on its way.
  world.before.receipt = (n) => n === 1 && world.credit(deposit);
  const now = await quick(world.reads);
  assert.equal(now.left, 0n);
  assert.equal(now.onWay, 0n);
  assert.equal(now.invoice.received, AMOUNT);
});

test('a change that lands right before the last read is caught as well', async () => {
  const world = ledgerWith({ drop: AMOUNT });
  // Second read of the invoice in the first round: the collect has just landed.
  world.before.invoice = (n) => n === 2 && world.collect();
  const now = await quick(world.reads);
  // The drop address was read as full and the invoice as paid: counting both
  // would only ask for less, but the answer must still be one moment's truth.
  assert.equal(now.atDrop, 0n);
  assert.equal(now.due, 0n);
  assert.equal(now.left, 0n);
});

test('an answer from a server that is behind the others is not believed', async () => {
  const world = ledgerWith({ drop: AMOUNT });
  const real = world.reads.invoice;
  const stale = {
    value: { amount: AMOUNT, received: 0n, status: InvoiceStatus.Open, token: TOKEN },
    ledger: 100,
  };
  world.before.atDrop = (n) => n === 1 && world.collect();
  // The last read of the first round comes from a server one ledger behind:
  // it still shows the invoice as unpaid, exactly as the first read did.
  world.reads.invoice = async () => {
    const fresh = await real();
    if (world.count.invoice === 2) return stale as Awaited<ReturnType<DueReads['invoice']>>;
    return fresh;
  };
  const now = await quick(world.reads);
  assert.equal(now.left, 0n, 'the older ledger number gave the stale answer away');
  assert.equal(now.invoice.received, AMOUNT);

  // A server that stays behind for every round: no answer rather than a wrong one.
  const stuck = ledgerWith({ drop: AMOUNT });
  stuck.before.atDrop = (n) => n === 1 && stuck.collect();
  stuck.reads.invoice = () => Promise.resolve(stale as Awaited<ReturnType<DueReads['invoice']>>);
  await assert.rejects(quick(stuck.reads), StillChanging);
});

test('an invoice that changes in every round gives no answer, and says why', async () => {
  const world = ledgerWith();
  world.before.atDrop = () => {
    world.state.ledger += 1;
    world.state.received += 1n;
  };
  await assert.rejects(quick(world.reads, 3), (error: Error) => {
    assert.ok(error instanceof StillChanging);
    assert.match(error.message, /kept changing/);
    return true;
  });
  assert.equal(world.count.atDrop, 3, 'it stops after the rounds it was given');
});

test('a closed invoice has nothing left to pay, whatever is on its way', async () => {
  for (const status of [InvoiceStatus.Paid, InvoiceStatus.Expired, InvoiceStatus.Cancelled]) {
    const { reads } = ledgerWith({ status, drop: 30_000_000n });
    const now = await quick(reads);
    assert.equal(now.open, false);
    assert.equal(now.left, 0n);
    assert.equal(now.atDrop, 30_000_000n);
  }
});

test('any read that fails stops the sum: an unread amount is not zero', async () => {
  for (const name of ['invoice', 'deposits', 'atDrop', 'receipt', 'rejected'] as const) {
    const world = ledgerWith({ drop: 10_000_000n });
    world.sent(10_000_000n);
    world.reads[name] = () => Promise.reject(new Error(`${name} could not be read`));
    await assert.rejects(quick(world.reads), new RegExp(`${name} could not be read`));
  }
  // The second read of the invoice failing counts just the same.
  const world = ledgerWith();
  const real = world.reads.invoice;
  world.reads.invoice = () => (world.count.invoice === 1 ? Promise.reject(new Error('gone')) : real());
  await assert.rejects(quick(world.reads), /gone/);
});

test('an invoice that is not on the ledger is an error, not a zero', async () => {
  const world = ledgerWith();
  world.state.exists = false;
  await assert.rejects(quick(world.reads), /not on the ledger/);
});

/** Makes the first answer of one read come from a server that is `behind` ledgers back, with what it saw then. */
function behindOnce<K extends 'atDrop' | 'deposits'>(
  world: ReturnType<typeof ledgerWith>,
  name: K,
  old: Awaited<ReturnType<NonNullable<DueReads[K]>>>['value'],
  always = false,
) {
  const real = world.reads[name] as () => Promise<{ value: unknown; ledger: number }>;
  let asked = 0;
  (world.reads[name] as unknown) = async () => {
    const fresh = await real();
    asked += 1;
    return always || asked === 1 ? { value: old, ledger: world.state.ledger - 1 } : fresh;
  };
}

test('a drop address read from before the first read of the invoice is not believed', async () => {
  // The payment reached the drop address in the ledger the invoice was read
  // from. A server one ledger behind still answers that nothing waits there.
  const world = ledgerWith({ drop: AMOUNT });
  behindOnce(world, 'atDrop', 0n);
  const now = await quick(world.reads);
  assert.equal(now.atDrop, AMOUNT);
  assert.equal(now.left, 0n, 'money that waits at the drop address is not asked for again');
  assert.equal(world.count.atDrop, 2, 'everything was read again');
});

test('an older drop address read next to a W payment is not believed either', async () => {
  const world = ledgerWith({ drop: 50_000_000n });
  world.sent(25_000_000n);
  behindOnce(world, 'atDrop', 0n);
  const now = await quick(world.reads);
  assert.deepEqual([now.atDrop, now.onWay, now.left], [50_000_000n, 25_000_000n, 50_000_000n]);
});

test('a list of deposits read from before the first read of the invoice is not believed', async () => {
  // The payment to the W address is on the ledger; the list comes from a
  // server that has not seen that ledger yet and is empty.
  const world = ledgerWith();
  world.sent(AMOUNT);
  behindOnce(world, 'deposits', []);
  const now = await quick(world.reads);
  assert.equal(now.onWay, AMOUNT);
  assert.equal(now.left, 0n);
  assert.equal(world.count.deposits, 2);
});

test('a server that stays behind for the reads in between gives no answer, not a wrong one', async () => {
  const drop = ledgerWith({ drop: AMOUNT });
  behindOnce(drop, 'atDrop', 0n, true);
  await assert.rejects(quick(drop.reads), StillChanging);

  const list = ledgerWith();
  list.sent(AMOUNT);
  behindOnce(list, 'deposits', [], true);
  await assert.rejects(quick(list.reads), StillChanging);
});

test('where drop addresses are off nothing is read there and nothing waits there', async () => {
  const world = ledgerWith({ drop: 30_000_000n });
  world.sent(20_000_000n);
  delete world.reads.atDrop;
  const now = await quick(world.reads);
  assert.deepEqual([now.atDrop, now.onWay, now.left], [0n, 20_000_000n, AMOUNT - 20_000_000n]);
  assert.equal(world.count.atDrop, undefined);
});

test('each of the two reads about a deposit is held to the bounds, not only the newer one', async () => {
  // The invoice already holds the 2.5 XLM this deposit paid. A receipt read
  // from before the first read of the invoice does not show that yet, and
  // would have the same money counted as received and as still coming.
  for (const behind of ['receipt', 'rejected'] as const) {
    const world = ledgerWith({ received: 75_000_000n });
    const deposit = world.sent(25_000_000n);
    world.state.receipts.set(deposit, ReceiptStatus.Credited);
    const real = world.reads[behind];
    let asked = 0;
    (world.reads[behind] as unknown) = async (...args: [Deposit]) => {
      asked += 1;
      if (asked > 1) return real(...args);
      await real(...args);
      // What a server one ledger behind says: no receipt, not refused.
      return { value: behind === 'receipt' ? undefined : false, ledger: world.state.ledger - 1 };
    };
    if (behind === 'rejected') {
      // The receipt read is fresh and empty only while the deposit is unreported.
      world.state.receipts.delete(deposit);
      world.state.received = 50_000_000n;
    }
    const now = await quick(world.reads);
    assert.equal(asked >= 2, true, `${behind}: everything was read again`);
    if (behind === 'receipt') {
      assert.deepEqual([now.onWay, now.left], [0n, 50_000_000n]);
    } else {
      assert.deepEqual([now.onWay, now.left], [25_000_000n, 50_000_000n]);
    }
  }
});
