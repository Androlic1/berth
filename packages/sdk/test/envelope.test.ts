import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Account,
  Address,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { TESTNET, askedBy, codeRunBy, contractCreatedBy, depositNamedBy } from '../src/index.js';
import { BERTH, TOKEN } from './fixtures.js';

const key = Keypair.random();
const entry = (name: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val });
const eventRef = (ledger: number) =>
  xdr.ScVal.scvMap([
    entry('event_index', nativeToScVal(0, { type: 'u32' })),
    entry('ledger', nativeToScVal(ledger, { type: 'u32' })),
    entry('op_index', nativeToScVal(0, { type: 'u32' })),
    entry('tx_hash', xdr.ScVal.scvBytes(Buffer.alloc(32, 7))),
  ]);
/** A transaction with these operations, as the network would be handed it. */
const envelope = (...operations: xdr.Operation[]) => {
  const builder = new TransactionBuilder(new Account(key.publicKey(), '1'), {
    fee: '100',
    networkPassphrase: TESTNET.networkPassphrase,
  });
  for (const operation of operations) builder.addOperation(operation);
  const tx = builder.setTimeout(60).build();
  tx.sign(key);
  return tx.toEnvelope();
};

test('a contract call is read from its envelope: which contract, which function, which arguments', () => {
  const call = new Contract(BERTH).call(
    'withdraw',
    nativeToScVal(7n, { type: 'u64' }),
    new Address(TOKEN).toScVal(),
    new Address(key.publicKey()).toScVal(),
    nativeToScVal(30n, { type: 'i128' }),
  );
  const asked = askedBy(envelope(call));
  assert.equal(asked.length, 1);
  const [one] = asked;
  assert.ok(one?.does === 'call');
  assert.equal(one.contract, BERTH);
  assert.equal(one.fn, 'withdraw');
  assert.deepEqual(one.args, [
    { u64: '7' },
    { address: TOKEN },
    { address: key.publicKey() },
    { i128: '30' },
  ]);
  // The same from the base64 a server hands out.
  assert.deepEqual(askedBy(envelope(call).toXDR('base64')), asked);
});

test('an operation that calls no contract is said to be something else', () => {
  const payment = Operation.bumpSequence({ bumpTo: '5' });
  assert.deepEqual(askedBy(envelope(payment)), [{ does: 'other' }]);
});

test('the deposit is read from a call of this contract that names one, and from no other', () => {
  const claim = xdr.ScVal.scvMap([
    entry('amount', nativeToScVal(50n, { type: 'i128' })),
    entry('event', eventRef(900)),
    entry('id', nativeToScVal(7n, { type: 'u64' })),
    entry('token', new Address(TOKEN).toScVal()),
  ]);
  const txHash = '07'.repeat(32);
  const attest = new Contract(BERTH).call('attest', new Address(key.publicKey()).toScVal(), claim);
  assert.deepEqual(depositNamedBy(askedBy(envelope(attest)), BERTH), {
    ledger: 900,
    txHash,
    opIndex: 0,
    eventIndex: 0,
  });
  const finalize = new Contract(BERTH).call('finalize', eventRef(1234));
  assert.deepEqual(depositNamedBy(askedBy(envelope(finalize)), BERTH), {
    ledger: 1234,
    txHash,
    opIndex: 0,
    eventIndex: 0,
  });
  // A call of another function names no deposit, whatever its arguments look like.
  const other = new Contract(BERTH).call('collect', eventRef(900));
  assert.equal(depositNamedBy(askedBy(envelope(other)), BERTH), undefined);
  // Nor does the same call made of another contract.
  const elsewhere = new Contract(TOKEN).call('finalize', eventRef(5));
  assert.equal(depositNamedBy(askedBy(envelope(elsewhere)), BERTH), undefined);
  assert.equal(depositNamedBy([{ does: 'other' }], BERTH), undefined);
});

test('the contract a deployment creates is worked out from who deployed it and the salt', () => {
  // A deployment on testnet: its deployer, its salt and the contract that came of them.
  assert.equal(
    contractCreatedBy(
      TESTNET,
      'GBL7HLK36WJXEHJSQMAWTWDOZGOWBLW74FEMORRTYSM45SYMXNZZEGEG',
      '941d5f402284fc90505fbeb178dbf1cd771b6f43a686942e3518a35b100b9fe3',
    ),
    'CBPVIC4CQREJDCRXAAKDICQHV7MRYHLOTKJGIBFTCAGSSD2FWQUM5FDN',
  );
});

test('the code a built transaction can run is read from its footprint', () => {
  const codeKey = (fill: number) =>
    xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, fill) }));
  const withFootprint = (readOnly: xdr.LedgerKey[], readWrite: xdr.LedgerKey[]) => {
    const builder = new TransactionBuilder(new Account(key.publicKey(), '1'), {
      fee: '100',
      networkPassphrase: TESTNET.networkPassphrase,
    });
    builder.addOperation(new Contract(BERTH).call('collect', nativeToScVal(7n, { type: 'u64' })));
    builder.setSorobanData(
      new xdr.SorobanTransactionData({
        ext: xdr.SorobanTransactionDataExt.v0(),
        resources: new xdr.SorobanResources({
          footprint: new xdr.LedgerFootprint({ readOnly, readWrite }),
          instructions: 0,
          diskReadBytes: 0,
          writeBytes: 0,
        }),
        resourceFee: xdr.Int64.fromString('0'),
      }),
    );
    return builder.setTimeout(60).build().toEnvelope();
  };
  assert.deepEqual(codeRunBy(withFootprint([codeKey(1), codeKey(2)], [codeKey(1)])), [
    '01'.repeat(32),
    '02'.repeat(32),
  ]);
  assert.deepEqual(codeRunBy(withFootprint([], [])), []);
  // A transaction that was never simulated has no footprint, and that is said, not read as "no code".
  assert.equal(codeRunBy(envelope(new Contract(BERTH).call('collect'))), undefined);
});
