import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { FIXED_PLAN_ERRORS, FixedPlanError, TESTNET, deployFixedPlan, nativeToken } from '../src/index.js';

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
