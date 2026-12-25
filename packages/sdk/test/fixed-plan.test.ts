import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import {
  FIXED_PLAN_ERRORS,
  FixedPlanError,
  TESTNET,
  deployFixedPlan,
  fixedPlanOwning,
  fixedPlanRefundAt,
  nativeToken,
} from '../src/index.js';

const options = (over: object) => ({
  network: TESTNET,
  payer: Keypair.random(),
  wasmHash: '00'.repeat(32),
  salt: new Uint8Array(32),
  berth: 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A',
  token: nativeToken(TESTNET),
  merchant: Keypair.random().publicKey(),
  price: 10_000_000n,
  periodSeconds: 3600,
  ...over,
});

test('terms the plan contract would refuse are refused before anything is sent', async () => {
  // None of these reaches the network: the payer does not exist there.
  for (const bad of [{ price: 0n }, { price: -1n }, { periodSeconds: 0 }, { undoSeconds: 3601 }]) {
    await assert.rejects(deployFixedPlan(options(bad)), (error: unknown) => {
      assert.ok(error instanceof FixedPlanError);
      assert.equal(error.code, 101);
      assert.equal(error.reason, 'BadTerms');
      return true;
    });
  }
  await assert.rejects(deployFixedPlan(options({ salt: new Uint8Array(31) })), /32-byte salt/);
});

test('the plan\u2019s refusals are numbered clear of Berth\u2019s and each has a name', () => {
  const codes = Object.keys(FIXED_PLAN_ERRORS).map(Number);
  assert.deepEqual(
    codes,
    Array.from({ length: 12 }, (_, index) => 101 + index),
  );
  assert.equal(new Set(Object.values(FIXED_PLAN_ERRORS)).size, codes.length);
  assert.match(new FixedPlanError(108, FIXED_PLAN_ERRORS[108]!).message, /HeldBack \(plan error 108\)/);
});

test('the SDK names every refusal exactly as the plan contract numbers it', () => {
  const source = readFileSync(new URL('../../../contracts/plan/src/lib.rs', import.meta.url), 'utf8');
  const body = /pub enum Error \{([\s\S]*?)\n\}/.exec(source)![1]!;
  const inContract = Object.fromEntries(
    [...body.matchAll(/^\s*(\w+) = (\d+),$/gm)].map((found) => [Number(found[2]), found[1]]),
  );
  assert.ok(Object.keys(inContract).length > 0);
  assert.deepEqual(FIXED_PLAN_ERRORS, inContract);
});

test('an account owned by a key is bound by no plan, and nothing is asked of the network to say so', async () => {
  // The network named here does not exist: a call to it would fail, so `undefined` shows none was made.
  const nowhere = { ...TESTNET, rpcUrl: 'http://127.0.0.1:9' };
  assert.equal(
    await fixedPlanOwning(nowhere, {
      berth: 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A',
      account: 1n,
      owner: Keypair.random().publicKey(),
      planCode: '00'.repeat(32),
    }),
    undefined,
  );
});

test('what a cancellation returns is counted as the contract counts it', () => {
  const terms = { periodSeconds: 86_400, undoSeconds: 21_600 };
  const bill = {
    amount: 50_000_000n,
    at: 1_000_000,
    from: 1_000_000,
    held: true,
    pausedUntil: 0,
    released: 0n,
    undoable: true,
  };
  // All of it while it can be undone.
  assert.equal(fixedPlanRefundAt(terms, bill, 1_000_000 + 21_599), 50_000_000n);
  // Afterwards the share for the rest of the period: nine hours of twenty-four used.
  assert.equal(fixedPlanRefundAt(terms, bill, 1_000_000 + 9 * 3600), 50_000_000n - 18_750_000n);
  // A charge whose undo was used up is counted by time from its first second.
  assert.equal(fixedPlanRefundAt(terms, { ...bill, undoable: false }, 1_000_000 + 3 * 3600), 43_750_000n);
  // A share that does not divide is rounded up, to the subscriber's side: 2.9 of 7 earned, 5 back.
  assert.equal(fixedPlanRefundAt(terms, { ...bill, amount: 7n, undoable: false }, 1_000_000 + 36_000), 5n);
  // A late charge is counted from the day it fell due, not from when it was made.
  assert.equal(
    fixedPlanRefundAt(terms, { ...bill, at: 1_018_000, from: 1_000_000 }, 1_018_000 + 21_600),
    50_000_000n - (50_000_000n * 39_600n) / 86_400n,
  );
  // Nothing once the period is over, and nothing for a charge that is no longer set aside.
  assert.equal(fixedPlanRefundAt(terms, bill, 1_000_000 + 86_400), 0n);
  assert.equal(fixedPlanRefundAt(terms, { ...bill, held: false }, 1_000_000 + 10), 0n);
});
