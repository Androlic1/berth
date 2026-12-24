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
    Array.from({ length: 11 }, (_, index) => 101 + index),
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
