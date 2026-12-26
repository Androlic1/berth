import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FlowStopped,
  NOT_SHOWN_YET,
  PURSE_UNREAD,
  payInAmount,
  runSubscribe,
  signatures,
  subscribeSteps,
  subscribeStepsLeft,
  subscribeUnread,
  type SubscribeStanding,
  type SubscribeStep,
  type SubscribeWay,
} from '../src/flow.js';

const price = 30_000_000n;
const account: SubscribeWay = { price, fromWallet: false, payIn: 0n };
const wallet: SubscribeWay = { price, fromWallet: true, payIn: 0n };
const nothing: SubscribeStanding = { balance: 0n };

test('paying in ahead is three signatures and paying from the wallet four, in a fixed order', () => {
  assert.deepEqual(subscribeSteps(false), ['open', 'deposit', 'agree']);
  assert.deepEqual(subscribeSteps(true), ['open', 'enroll', 'allow', 'agree']);
  assert.deepEqual(subscribeStepsLeft(nothing, account), ['open', 'deposit', 'agree']);
  assert.deepEqual(subscribeStepsLeft(nothing, wallet), ['open', 'enroll', 'allow', 'agree']);
  assert.equal(signatures(1), '1 signature');
  assert.equal(signatures(4), '4 signatures');
});

test('a step the ledger shows as done is not left, whichever steps came before', () => {
  assert.deepEqual(subscribeStepsLeft({ account: 7n, balance: 0n }, account), ['deposit', 'agree']);
  assert.deepEqual(subscribeStepsLeft({ account: 7n, balance: price }, account), ['agree']);
  assert.deepEqual(subscribeStepsLeft({ account: 7n, balance: price - 1n }, account), ['deposit', 'agree']);
  assert.deepEqual(subscribeStepsLeft({ account: 7n, balance: price, subscribed: {} }, account), []);
  const mine = { account: 7n, balance: 0n };
  assert.deepEqual(subscribeStepsLeft({ ...mine, enrolled: false, allowance: 0n }, wallet), [
    'enroll',
    'allow',
    'agree',
  ]);
  assert.deepEqual(subscribeStepsLeft({ ...mine, enrolled: true, allowance: 0n }, wallet), [
    'allow',
    'agree',
  ]);
  assert.deepEqual(subscribeStepsLeft({ ...mine, enrolled: true, allowance: price }, wallet), ['agree']);
  // An allowance below one charge has to be given again.
  assert.deepEqual(subscribeStepsLeft({ ...mine, enrolled: true, allowance: price - 1n }, wallet), [
    'allow',
    'agree',
  ]);
  // Paying from the wallet pays nothing in, whatever the account holds.
  assert.equal(
    subscribeStepsLeft({ ...mine, enrolled: true, allowance: price }, wallet).includes('deposit'),
    false,
  );
  assert.deepEqual(subscribeStepsLeft({ ...mine, subscribed: {} }, wallet), []);
});

test('what is paid in is what is missing, or what was asked for', () => {
  assert.equal(payInAmount({ balance: 0n }, account), price);
  assert.equal(payInAmount({ balance: 10_000_000n }, account), 20_000_000n);
  assert.equal(payInAmount({ balance: price }, account), 0n);
  assert.equal(payInAmount({ balance: 0n }, { ...account, payIn: 70_000_000n }), 70_000_000n);
  // An account that holds the price is paid into only when more was asked for.
  assert.deepEqual(subscribeStepsLeft({ account: 7n, balance: price }, { ...account, payIn: 1n }), [
    'deposit',
    'agree',
  ]);
});

test('a purse that could not be read stops the flow before anything is sent', () => {
  assert.equal(subscribeUnread({ account: 7n, balance: 0n }, wallet), true);
  assert.equal(subscribeUnread({ account: 7n, balance: 0n, enrolled: true }, wallet), true);
  assert.equal(subscribeUnread({ account: 7n, balance: 0n, enrolled: true, allowance: 0n }, wallet), false);
  assert.equal(subscribeUnread({ balance: 0n }, wallet), false);
  assert.equal(subscribeUnread({ account: 7n, balance: 0n }, account), false);
});

/** A ledger that applies each step once, and a wallet that can decline or lose the answer. */
function ledger(start: SubscribeStanding = nothing) {
  let now: SubscribeStanding = { ...start };
  const sent: SubscribeStep[] = [];
  const amounts: bigint[] = [];
  let decline: SubscribeStep | undefined;
  let stale: SubscribeStep | undefined;
  const apply = (key: SubscribeStep, way: SubscribeWay) => {
    if (key === 'open') now = { ...now, account: 7n, enrolled: false, allowance: 0n };
    if (key === 'deposit') {
      amounts.push(payInAmount(now, way));
      now = { ...now, balance: now.balance + payInAmount(now, way) };
    }
    if (key === 'enroll') now = { ...now, enrolled: true };
    if (key === 'allow') now = { ...now, allowance: way.price * 100n };
    if (key === 'agree') now = { ...now, subscribed: {} };
  };
  return {
    sent,
    amounts,
    declineAt: (key: SubscribeStep) => (decline = key),
    staleAt: (key: SubscribeStep) => (stale = key),
    state: () => now,
    run: (way: SubscribeWay) =>
      runSubscribe({
        way,
        read: async () => ({ ...now }),
        step: async (key, before, here) => {
          if (decline === key) {
            decline = undefined;
            throw new Error('You declined the request.');
          }
          sent.push(key);
          apply(key, here);
          if (stale === key) {
            stale = undefined;
            // The server answers from the ledger before the call.
            return { hash: `tx-${key}`, now: before };
          }
          return { hash: `tx-${key}`, now: { ...now } };
        },
      }),
  };
}

test('one run does every step that is left, each once, for both ways of paying', async () => {
  const paying = ledger();
  await paying.run({ ...account, payIn: 70_000_000n });
  assert.deepEqual(paying.sent, ['open', 'deposit', 'agree']);
  assert.deepEqual(paying.amounts, [70_000_000n]);
  assert.ok(paying.state().subscribed);

  const fromWallet = ledger();
  await fromWallet.run(wallet);
  assert.deepEqual(fromWallet.sent, ['open', 'enroll', 'allow', 'agree']);
  assert.equal(fromWallet.state().balance, 0n);

  // Already subscribed: nothing is sent.
  const done = ledger({ account: 7n, balance: price, subscribed: {} });
  await done.run(account);
  assert.deepEqual(done.sent, []);
});

test('a declined signature stops the run at that step, and the next run sends only what is left', async () => {
  const one = ledger();
  one.declineAt('allow');
  await assert.rejects(one.run(wallet), (error: unknown) => {
    assert.ok(error instanceof FlowStopped);
    assert.equal(error.step, 'allow');
    assert.equal(error.message, 'You declined the request.');
    return true;
  });
  assert.deepEqual(one.sent, ['open', 'enroll']);
  await one.run(wallet);
  assert.deepEqual(one.sent, ['open', 'enroll', 'allow', 'agree']);

  // Declined after money was paid in: the money is not paid in a second time.
  const two = ledger();
  two.declineAt('agree');
  await assert.rejects(two.run({ ...account, payIn: 70_000_000n }), FlowStopped);
  await two.run(account);
  assert.deepEqual(two.sent, ['open', 'deposit', 'agree']);
  assert.deepEqual(two.amounts, [70_000_000n]);
  assert.equal(two.state().balance, 70_000_000n);
});

test('a run that begins in the middle, as after a reload, begins at the first step that is left', async () => {
  const half = ledger({ account: 7n, balance: 0n, enrolled: true, allowance: 0n });
  await half.run(wallet);
  assert.deepEqual(half.sent, ['allow', 'agree']);
  const paid = ledger({ account: 7n, balance: price });
  await paid.run(account);
  assert.deepEqual(paid.sent, ['agree']);
});

test('a step that was sent and is not shown yet stops the run, so it is not sent twice', async () => {
  const slow = ledger();
  slow.staleAt('deposit');
  await assert.rejects(slow.run(account), (error: unknown) => {
    assert.ok(error instanceof FlowStopped);
    assert.equal(error.step, 'deposit');
    assert.equal(error.message, NOT_SHOWN_YET);
    return true;
  });
  assert.deepEqual(slow.sent, ['open', 'deposit']);
  await slow.run(account);
  assert.deepEqual(slow.sent, ['open', 'deposit', 'agree']);
  assert.deepEqual(slow.amounts, [price]);
});

test('an unread purse stops the run with nothing sent', async () => {
  const unread = ledger({ account: 7n, balance: 0n });
  await assert.rejects(unread.run(wallet), (error: unknown) => {
    assert.ok(error instanceof FlowStopped);
    assert.equal(error.step, undefined);
    assert.equal(error.message, PURSE_UNREAD);
    return true;
  });
  assert.deepEqual(unread.sent, []);
});
