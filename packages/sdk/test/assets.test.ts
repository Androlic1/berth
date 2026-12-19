import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Buffer } from 'buffer';
import { Account, Asset, Keypair, Networks, Operation, StrKey } from '@stellar/stellar-sdk';
import {
  MAINNET,
  TESTNET,
  assetContractId,
  assetContractOperation,
  assetPaymentOperation,
  assetToken,
  buildClassicTransaction,
  classicAmount,
  nativeToken,
  parseAssetName,
  sendClassic,
  toUnits,
  trustlineOperation,
} from '../src/index.js';

// Fixed keys, so the addresses are the same on every run.
const ISSUER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey();
const HOLDER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
const USDC = { code: 'USDC', issuer: ISSUER };
type Shape = any;

test('an asset has one contract address per network', () => {
  const id = assetContractId(TESTNET, USDC);
  assert.ok(StrKey.isValidContract(id));
  assert.equal(id, new Asset('USDC', ISSUER).contractId(Networks.TESTNET));
  assert.equal(id, assetToken(TESTNET, 'USDC', ISSUER));
  assert.notEqual(id, assetContractId(MAINNET, USDC));
  assert.notEqual(id, assetContractId(TESTNET, { code: 'USDC', issuer: HOLDER }));
  assert.notEqual(id, nativeToken(TESTNET));
});

test('classic amounts are written with seven decimals', () => {
  assert.equal(classicAmount(1n), '0.0000001');
  assert.equal(classicAmount(10_000_000n), '1.0000000');
  assert.equal(classicAmount(toUnits('1000')), '1000.0000000');
  assert.equal(classicAmount(toUnits('12.5')), '12.5000000');
  assert.equal(classicAmount((1n << 63n) - 1n), '922337203685.4775807');
  assert.throws(() => classicAmount(0n), /not a positive amount/);
  assert.throws(() => classicAmount(-5n), /not a positive amount/);
  assert.throws(() => classicAmount(1n << 63n), /too large/);
});

test('the name of an asset contract tells the asset', () => {
  assert.deepEqual(parseAssetName('native'), { code: 'XLM' });
  assert.deepEqual(parseAssetName(`USDC:${ISSUER}`), { code: 'USDC', issuer: ISSUER });
  assert.deepEqual(parseAssetName(`yieldBearing:${ISSUER}`), { code: 'yieldBearing', issuer: ISSUER });
  assert.equal(parseAssetName('USD Coin'), undefined);
  assert.equal(parseAssetName('USDC:not-an-address'), undefined);
  assert.equal(parseAssetName(`USDC:${ISSUER}:more`), undefined);
  assert.equal(parseAssetName(''), undefined);
});

test('a trustline operation names the asset and, when given, the account', () => {
  const own = Operation.fromXDRObject(trustlineOperation(USDC)) as Operation.ChangeTrust;
  assert.equal(own.type, 'changeTrust');
  assert.equal(own.source, undefined);
  assert.deepEqual([(own.line as Asset).getCode(), (own.line as Asset).getIssuer()], ['USDC', ISSUER]);
  // No limit given means the largest one.
  assert.equal(own.limit, '922337203685.4775807');

  const other = Operation.fromXDRObject(trustlineOperation(USDC, HOLDER, '0')) as Operation.ChangeTrust;
  assert.equal(other.source, HOLDER);
  assert.equal(other.limit, '0.0000000');
});

test('a payment operation carries the amount in the smallest unit', () => {
  const op = Operation.fromXDRObject(
    assetPaymentOperation({ asset: USDC, to: HOLDER, amount: toUnits('1000') }),
  ) as Operation.Payment;
  assert.equal(op.type, 'payment');
  assert.equal(op.destination, HOLDER);
  assert.equal(op.amount, '1000.0000000');
  assert.equal(op.asset.getCode(), 'USDC');
  assert.equal(op.asset.getIssuer(), ISSUER);
  assert.equal(op.source, undefined);
  const from = Operation.fromXDRObject(
    assetPaymentOperation({ asset: USDC, from: ISSUER, to: HOLDER, amount: 1n }),
  ) as Operation.Payment;
  assert.equal(from.source, ISSUER);
  assert.equal(from.amount, '0.0000001');
});

test('the deployment operation creates the contract of that asset', () => {
  const op = Operation.fromXDRObject(assetContractOperation(USDC)) as Operation.InvokeHostFunction;
  assert.equal(op.type, 'invokeHostFunction');
  // The decoded host function, down to the asset the contract is made for.
  const create = (op.func as unknown as { createContract: Shape }).createContract;
  assert.equal(create.contractIdPreimage.type, 'contractIdPreimageFromAsset');
  assert.equal(create.executable.type, 'contractExecutableStellarAsset');
  const alpha = create.contractIdPreimage.fromAsset.alphaNum4;
  assert.equal(Buffer.from(alpha.assetCode.value).toString(), 'USDC');
  assert.equal(StrKey.encodeEd25519PublicKey(Buffer.from(alpha.issuer.ed25519.value)), ISSUER);
});

test('a classic transaction keeps its operations in order and needs every source to sign', () => {
  const issuer = Keypair.random();
  const holder = Keypair.random();
  const asset = { code: 'USDC', issuer: issuer.publicKey() };
  const tx = buildClassicTransaction({
    network: TESTNET,
    source: new Account(issuer.publicKey(), '41'),
    operations: [
      trustlineOperation(asset, holder.publicKey()),
      assetPaymentOperation({ asset, to: holder.publicKey(), amount: toUnits('1000') }),
    ],
  });
  assert.equal(tx.source, issuer.publicKey());
  assert.equal(tx.sequence, '42');
  assert.equal(tx.networkPassphrase, Networks.TESTNET);
  assert.deepEqual(
    tx.operations.map((op) => op.type),
    ['changeTrust', 'payment'],
  );
  assert.equal(tx.operations[0]!.source, holder.publicKey());
  // The fee is a ceiling per operation.
  assert.equal(tx.fee, '20000');
  tx.sign(issuer, holder);
  assert.equal(tx.signatures.length, 2);
  assert.ok(issuer.verify(tx.hash(), Buffer.from((tx.signatures[0] as Shape).signature.value)));
  assert.ok(holder.verify(tx.hash(), Buffer.from((tx.signatures[1] as Shape).signature.value)));
});

test('nothing is built or sent without an operation or a signer', async () => {
  assert.throws(
    () => buildClassicTransaction({ network: TESTNET, source: new Account(ISSUER, '1'), operations: [] }),
    /needs an operation/,
  );
  await assert.rejects(
    sendClassic({ network: TESTNET, signers: [], operations: [trustlineOperation(USDC)] }),
    /needs a signer/,
  );
});
