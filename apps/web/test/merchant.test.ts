import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FixedPlanBill } from '@berth/sdk';
import { earnedNotFreed, feeOn, subscriberState, type PlanState, type Subscriber } from '../src/merchant.js';

const terms = { periodSeconds: 600, undoSeconds: 60 };
const bill = (over: Partial<FixedPlanBill> = {}): FixedPlanBill => ({
  amount: 10_000_000n,
  at: 1000,
  held: true,
  pausedUntil: 0,
  released: 0n,
  from: 1000,
  undoable: false,
  ...over,
});

test('what a charge has earned and the plan has not freed follows the plan contract’s arithmetic', () => {
  // Earned second by second over the period it pays for, rounded down.
  assert.equal(earnedNotFreed(terms, bill(), 1000), 0n);
  assert.equal(earnedNotFreed(terms, bill(), 1150), 2_500_000n);
  assert.equal(earnedNotFreed(terms, bill({ amount: 10n }), 1001), 0n);
  // All of it once the period is over, and never more.
  assert.equal(earnedNotFreed(terms, bill(), 1600), 10_000_000n);
  assert.equal(earnedNotFreed(terms, bill(), 99_999), 10_000_000n);
  // What was freed before is not counted twice.
  assert.equal(earnedNotFreed(terms, bill({ released: 2_000_000n }), 1150), 500_000n);
  assert.equal(earnedNotFreed(terms, bill({ released: 3_000_000n }), 1150), 0n);
  // Nothing while the subscriber can still take the whole charge back.
  assert.equal(earnedNotFreed(terms, bill({ undoable: true }), 1059), 0n);
  assert.equal(earnedNotFreed(terms, bill({ undoable: true }), 1060), 1_000_000n);
  // A charge that is no longer set aside has nothing left to free.
  assert.equal(earnedNotFreed(terms, bill({ held: false }), 1300), 0n);
});

test('the float is Berth’s fee on one charge, rounded up, and a subscriber is due only with the money for it', () => {
  assert.equal(feeOn(10_000_000n, 100), 100_000n);
  assert.equal(feeOn(1n, 100), 1n);
  assert.equal(feeOn(12_345n, 30), 38n);
  assert.equal(feeOn(50_000_000n, 0), 0n);

  const state = { terms: { price: 10_000_000n } } as PlanState;
  const one = (over: Partial<Subscriber> & { active?: boolean } = {}): Subscriber =>
    ({
      account: 5n,
      number: 1,
      subscription: { active: over.active ?? true },
      bill: bill(),
      due: 1600,
      holds: 30_000_000n,
      ...over,
    }) as Subscriber;
  assert.equal(subscriberState(state, one(), 1599), 'paid');
  assert.equal(subscriberState(state, one(), 1600), 'due');
  assert.equal(subscriberState(state, one({ holds: 9_999_999n }), 1600), 'short');
  assert.equal(subscriberState(state, one({ bill: bill({ pausedUntil: 2000 }) }), 1700), 'paused');
  assert.equal(subscriberState(state, one({ active: false }), 1700), 'ended');
});

test('the merchant’s page and what it reads with hold no key', () => {
  const src = join(import.meta.dirname, '..', 'src');
  for (const file of ['views/Merchant.tsx', 'merchant.ts']) {
    const text = readFileSync(join(src, file), 'utf8');
    for (const word of [
      'Keypair',
      'fromSecret',
      'loadVisitor',
      'fundedVisitor',
      'tx.sign(',
      'SHARED_',
      "from './Live'",
    ]) {
      assert.equal(text.includes(word), false, `${file} mentions ${word}`);
    }
  }
});
