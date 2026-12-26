import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Account, Keypair, SorobanDataBuilder, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import {
  BerthError,
  FIXED_PLAN_ERRORS,
  FixedPlanError,
  LEDGERS_PER_DAY,
  PURSE_ALLOWANCE_DAYS,
  PURSE_ERRORS,
  PurseError,
  TESTNET,
  UnexpectedCodeError,
  approvePurse,
  billFromWallet,
  buildPurseCall,
  chargeFromWallet,
  deployPurse,
  nativeToken,
  purseAllowanceUntil,
  purseErrorOf,
  purseShortfall,
  setPurseBudget,
} from '../src/index.js';

const BERTH = 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A';
const PURSE = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
/** A network that does not exist: a call that reaches it fails, so a refusal in words shows none was made. */
const nowhere = { ...TESTNET, rpcUrl: 'http://127.0.0.1:9' };

test('the SDK names every refusal exactly as the purse contract numbers it', () => {
  const source = readFileSync(new URL('../../../contracts/purse/src/lib.rs', import.meta.url), 'utf8');
  const body = /pub enum Error \{([\s\S]*?)\n\}/.exec(source)![1]!;
  const inContract = Object.fromEntries(
    [...body.matchAll(/^\s*(\w+) = (\d+),$/gm)].map((found) => [Number(found[2]), found[1]]),
  );
  assert.ok(Object.keys(inContract).length > 0);
  assert.deepEqual(PURSE_ERRORS, inContract);
});

test('the purse\u2019s refusals are numbered clear of Berth\u2019s and the plan\u2019s', () => {
  const codes = Object.keys(PURSE_ERRORS).map(Number);
  assert.deepEqual(
    codes,
    Array.from({ length: codes.length }, (_, index) => 201 + index),
  );
  assert.equal(new Set(Object.values(PURSE_ERRORS)).size, codes.length);
  for (const code of codes) assert.equal(FIXED_PLAN_ERRORS[code], undefined);
  assert.match(new PurseError(207, PURSE_ERRORS[207]!).message, /AllowanceTooLow \(purse error 207\)/);
});

test('a refusal is read from what the network answered, and only the purse\u2019s own is the purse\u2019s', () => {
  const answered = (code: number) =>
    new Error(`HostError: Error(Contract, #${code})\n\nEvent log (newest first):\n   0: [Diagnostic Event]`);
  const mine = purseErrorOf(answered(208));
  assert.ok(mine instanceof PurseError);
  assert.equal(mine.code, 208);
  assert.equal(mine.reason, 'WalletTooLow');
  // The plan's refusals and Berth's pass through the purse with their own numbers.
  assert.equal(purseErrorOf(answered(103)), undefined);
  assert.equal(purseErrorOf(answered(29)), undefined);
  assert.equal(purseErrorOf(new Error('fetch failed')), undefined);
  assert.equal(purseErrorOf(undefined), undefined);
});

test('a purse with a salt of the wrong length is refused before anything is sent', async () => {
  const options = {
    network: nowhere,
    payer: Keypair.random(),
    wasmHash: '00'.repeat(32),
    berth: BERTH,
  };
  await assert.rejects(deployPurse({ ...options, salt: new Uint8Array(31) }), /32-byte salt/);
  await assert.rejects(deployPurse({ ...options, salt: new Uint8Array(33) }), /32-byte salt/);
});

test('an allowance that makes no sense is refused before anything is asked of the network', async () => {
  const wallet = Keypair.random();
  await assert.rejects(
    approvePurse({ network: nowhere, wallet, purse: PURSE, token: nativeToken(TESTNET), amount: -1n }),
    /cannot be negative/,
  );
  await assert.rejects(purseAllowanceUntil(nowhere, 0), /more than zero days/);
  await assert.rejects(purseAllowanceUntil(nowhere, -3), /more than zero days/);
  await assert.rejects(
    approvePurse({
      network: nowhere,
      wallet,
      purse: PURSE,
      token: nativeToken(TESTNET),
      amount: 1n,
      days: 0,
    }),
    /more than zero days/,
  );
  assert.equal(PURSE_ALLOWANCE_DAYS * LEDGERS_PER_DAY, 1_555_200);
});

test('nothing is charged, billed or built for a wallet when the network cannot be asked', async () => {
  const key = Keypair.random();
  const failed = (error: unknown) =>
    !(error instanceof PurseError) && !(error instanceof FixedPlanError) && !(error instanceof BerthError);
  await assert.rejects(
    chargeFromWallet({
      network: nowhere,
      purse: PURSE,
      merchant: key,
      subscriber: 3n,
      number: 1,
      amount: 5n,
    }),
    failed,
  );
  await assert.rejects(
    billFromWallet({ network: nowhere, purse: PURSE, plan: BERTH, payer: key, subscriber: 3n, number: 1 }),
    failed,
  );
  await assert.rejects(purseShortfall(nowhere, PURSE, 3n, 1, 5n), failed);
  await assert.rejects(
    buildPurseCall(
      { network: nowhere, from: key.publicKey() },
      { call: 'purse_enroll', purse: PURSE, account: 3n },
    ),
    /could not be read from testnet.*Nothing was sent/,
  );
});

test('a budget that makes no sense is refused before anything is asked of the network', async () => {
  const wallet = Keypair.random();
  const options = { network: nowhere, purse: PURSE, payer: wallet, wallet, token: nativeToken(TESTNET) };
  for (const bad of [
    { limit: -1n, periodSeconds: 86_400 },
    { limit: 5n, periodSeconds: 0 },
  ]) {
    await assert.rejects(setPurseBudget({ ...options, ...bad }), (error: unknown) => {
      assert.ok(error instanceof PurseError);
      assert.equal(error.reason, 'BadBudget');
      return true;
    });
  }
});

test('the purse has no call that moves money without charging it', () => {
  const source = readFileSync(new URL('../../../contracts/purse/src/lib.rs', import.meta.url), 'utf8');
  const calls = [...source.matchAll(/^ {4}pub fn (\w+)\(/gm)].map((found) => found[1]);
  // Every public function of the contract. The only two that take from a wallet charge in the same call.
  assert.deepEqual(calls.sort(), [
    '__constructor',
    'accounts_of',
    'berth',
    'budget',
    'clear_budget',
    'enroll',
    'fund_and_bill',
    'fund_and_charge',
    'leave',
    'resume',
    'room',
    'set_budget',
    'shortfall',
    'stop',
    'stopped',
    'wallet_of',
  ]);
});

/** Puts a fake server under the SDK for one test: every simulation answers with `simulate()`. */
function serverThat(simulate: () => unknown) {
  const proto = rpc.Server.prototype as unknown as Record<string, unknown>;
  const real = { account: proto.getAccount, simulate: proto.simulateTransaction };
  proto.getAccount = async (address: string) => new Account(address, '41');
  proto.simulateTransaction = async () => simulate();
  return () => {
    proto.getAccount = real.account;
    proto.simulateTransaction = real.simulate;
  };
}
const simulated = (codes: string[] = []) => ({
  _parsed: true,
  id: '1',
  latestLedger: 100,
  events: [],
  transactionData: new SorobanDataBuilder().setReadOnly(
    codes.map((hash) =>
      xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') })),
    ),
  ),
  minResourceFee: '5000',
  result: { auth: [], retval: xdr.ScVal.scvVoid() },
});
const refusedWith = (code: number) => ({
  _parsed: true,
  id: '1',
  latestLedger: 100,
  events: [],
  error: `HostError: Error(Contract, #${code})\n\nEvent log (newest first):`,
});
const PLAN = 'CDCVADNYKHBQ7GWMAMMQOKAKRQ5O3VCFO5BVO4AINPJNC22TOZXHKFWI';
const bill = { call: 'purse_bill', purse: PURSE, plan: PLAN, payer: 7n, number: 2 } as const;

test('a bill paid from the subscriber\u2019s wallet is built for any wallet to sign: the purse\u2019s fund_and_bill', async () => {
  const from = Keypair.random().publicKey();
  const back = serverThat(() => simulated());
  try {
    const built = await buildPurseCall({ network: TESTNET, from, validFor: 330 }, bill);
    const tx = TransactionBuilder.fromXDR(built, TESTNET.networkPassphrase) as unknown as {
      source: string;
      sequence: string;
      signatures: unknown[];
      timeBounds?: { maxTime: string };
      operations: { type: string; func: unknown }[];
    };
    const call = (
      JSON.parse(
        JSON.stringify(tx.operations[0]!.func, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
      ) as { invoke_contract: { contract_address: string; function_name: string; args: unknown[] } }
    ).invoke_contract;
    assert.equal(tx.operations.length, 1);
    assert.equal(call.contract_address, PURSE);
    assert.equal(call.function_name, 'fund_and_bill');
    // The plan, the paying account and the number of its subscription: no amount, the plan names the price.
    assert.deepEqual(call.args, [{ address: PLAN }, { u64: '7' }, { u32: 2 }]);
    // The signing wallet pays the fee and is named nowhere in the call.
    assert.equal(tx.source, from);
    assert.equal(tx.sequence, '42');
    assert.equal(JSON.stringify(call.args).includes(from), false);
    assert.equal(tx.signatures.length, 0);
    const left = Number(tx.timeBounds!.maxTime) - Math.floor(Date.now() / 1000);
    assert.ok(left >= 328 && left <= 332, `good for as long as the signer was given: ${left}`);
  } finally {
    back();
  }
});

test('a bill the wallet\u2019s budget, switch or allowance refuses is refused by name before a wallet is asked', async () => {
  const from = Keypair.random().publicKey();
  for (const [code, reason] of [
    [213, 'OverBudget'],
    [212, 'Stopped'],
    [207, 'AllowanceTooLow'],
    [208, 'WalletTooLow'],
    [201, 'NotEnrolled'],
  ] as const) {
    const back = serverThat(() => refusedWith(code));
    try {
      await assert.rejects(
        buildPurseCall({ network: TESTNET, from }, bill),
        (error: unknown) => error instanceof PurseError && error.reason === reason && error.code === code,
      );
    } finally {
      back();
    }
  }
  // The plan's own refusal passes through the purse under its own name: nothing is due yet.
  const notDue = Number(Object.entries(FIXED_PLAN_ERRORS).find(([, name]) => name === 'NotDue')![0]);
  const back = serverThat(() => refusedWith(notDue));
  try {
    await assert.rejects(
      buildPurseCall({ network: TESTNET, from }, bill),
      (error: unknown) => error instanceof FixedPlanError && error.reason === 'NotDue',
    );
  } finally {
    back();
  }
});

test('a bill from the wallet held to known code is refused when it could run any other', async () => {
  const from = Keypair.random().publicKey();
  const [purseCode, planCode, berthCode, other] = ['aa', 'bb', 'cc', 'dd'].map((byte) => byte.repeat(32));
  const held = { network: TESTNET, from, onlyCode: [purseCode!, planCode!, berthCode!] };
  let back = serverThat(() => simulated([purseCode!, planCode!, berthCode!]));
  try {
    assert.ok((await buildPurseCall(held, bill)).length > 0);
  } finally {
    back();
  }
  // The address given as the plan runs something else: nothing is handed to the wallet.
  back = serverThat(() => simulated([purseCode!, other!, berthCode!]));
  try {
    await assert.rejects(
      buildPurseCall(held, bill),
      (error: unknown) =>
        error instanceof UnexpectedCodeError && error.found.length === 1 && error.found[0] === other,
    );
  } finally {
    back();
  }
});
