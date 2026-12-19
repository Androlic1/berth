import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  HOUSE_ACCOUNT,
  INVOICE_FLAG,
  TESTNET,
  TransactionFailedError,
  Berth,
  BerthError,
  claimHash,
  cursorLedger,
  depositAddress,
  errorName,
  fromUnits,
  invoiceId,
  invoiceParts,
  invoiceLabel,
  isDepositAddress,
  isInvoiceId,
  parseDeposit,
  parseDepositAddress,
  readEvents,
  scanDeposits,
  sortDeposits,
  toClaim,
  toUnits,
} from '../src/index.js';
import { rethrow } from '../src/errors.js';
import { PAYER, TOKEN, BERTH, creditedEvent, eventId, fakeRpc, transferEvent } from './fixtures.js';

test('a deposit address is the contract plus a 64-bit id', () => {
  for (const id of [0n, 1n, 42n, INVOICE_FLAG | 7n, (1n << 64n) - 1n]) {
    const address = depositAddress(BERTH, id);
    assert.equal(address[0], 'W');
    assert.ok(isDepositAddress(address));
    assert.deepEqual(parseDepositAddress(address), { contractId: BERTH, id });
  }
});

test('the id sits in the last 8 bytes, big endian', () => {
  const payload = Buffer.from(StrKey.decodeMuxedContract(depositAddress(BERTH, 0x0102030405060708n)));
  assert.equal(payload.length, 40);
  assert.deepEqual(payload.subarray(0, 32), Buffer.from(StrKey.decodeContract(BERTH)));
  assert.equal(payload.subarray(32).toString('hex'), '0102030405060708');
});

test('ids that do not fit are refused', () => {
  assert.throws(() => depositAddress(BERTH, -1n), RangeError);
  assert.throws(() => depositAddress(BERTH, 1n << 64n), RangeError);
  assert.equal(isDepositAddress(BERTH), false);
  assert.equal(isDepositAddress(PAYER), false);
  assert.throws(() => parseDepositAddress(BERTH));
});

test('invoice ids live in the upper half of the id space', () => {
  // The house account's first invoice, then the fifth invoice of account 2.
  assert.equal(invoiceId(0n, 1n), 9223372036854775809n);
  assert.equal(invoiceId(2n, 5n), (1n << 63n) | (2n << 32n) | 5n);
  assert.deepEqual(invoiceParts(invoiceId(7n, 123n)), { account: 7n, number: 123n });
  assert.equal(invoiceLabel(invoiceId(7n, 123n)), '7-123');
  assert.ok(isInvoiceId(invoiceId(0n, 1n)));
  assert.ok(!isInvoiceId(5n));
  // The largest of each still fits in 64 bits and comes back unchanged.
  const last = invoiceId((1n << 31n) - 1n, (1n << 32n) - 1n);
  assert.equal(last, (1n << 64n) - 1n);
  assert.deepEqual(invoiceParts(last), { account: (1n << 31n) - 1n, number: (1n << 32n) - 1n });
  assert.throws(() => invoiceId(1n, 0n), RangeError);
  assert.throws(() => invoiceId(1n, 1n << 32n), RangeError);
  assert.throws(() => invoiceId(1n << 31n, 1n), RangeError);
  assert.throws(() => invoiceParts(5n), RangeError);
});

test('amounts convert exactly', () => {
  assert.equal(toUnits('1.5'), 15_000_000n);
  assert.equal(toUnits('0.0000001'), 1n);
  assert.equal(toUnits('12'), 120_000_000n);
  assert.equal(toUnits('3.'), 30_000_000n);
  assert.equal(fromUnits(15_000_000n), '1.5');
  assert.equal(fromUnits(1n), '0.0000001');
  assert.equal(fromUnits(0n), '0');
  assert.equal(fromUnits(-25_000_000n), '-2.5');
  assert.equal(toUnits('1.25', 2), 125n);
  assert.throws(() => toUnits('1.00000001'));
  assert.throws(() => toUnits('-1'));
  assert.throws(() => toUnits('1e3'));
  assert.throws(() => toUnits(''));
  for (const text of ['0.1', '123456789.1234567', '7']) assert.equal(fromUnits(toUnits(text)), text);
});

test('contract errors carry their names', () => {
  assert.equal(errorName(5), 'InsufficientBalance');
  assert.equal(errorName(6), 'NotAttester');
  assert.equal(errorName(999), 'Unknown(999)');
  assert.throws(
    () => rethrow(new Error('HostError: Error(Contract, #9)\n event log ...')),
    (error: unknown) => error instanceof BerthError && error.code === 9 && error.errorName === 'NotBacked',
  );
  const other = new Error('network down');
  assert.throws(
    () => rethrow(other),
    (error: unknown) => error === other,
  );
});

test('a transfer with a muxed id parses into a deposit', () => {
  const deposit = parseDeposit(transferEvent({ amount: 50_000_000n, id: 1n, ledger: 77, index: 3 }));
  assert.ok(deposit);
  assert.equal(deposit.amount, 50_000_000n);
  assert.equal(deposit.id, 1n);
  assert.equal(deposit.token, TOKEN);
  assert.equal(deposit.from, PAYER);
  assert.deepEqual(
    { ledger: deposit.event.ledger, opIndex: deposit.event.opIndex, eventIndex: deposit.event.eventIndex },
    { ledger: 77, opIndex: 0, eventIndex: 3 },
  );
});

test('a transfer without an id, or with a text memo, has no id', () => {
  assert.equal(parseDeposit(transferEvent({ amount: 5n }))?.id, undefined);
  assert.equal(parseDeposit(transferEvent({ amount: 5n, id: 'order 17' }))?.id, undefined);
  assert.equal(toClaim(parseDeposit(transferEvent({ amount: 5n }))!).id, HOUSE_ACCOUNT);
});

test('events that are not deposits are ignored', () => {
  assert.equal(parseDeposit(transferEvent({ amount: 0n })), undefined);
  assert.equal(parseDeposit(transferEvent({ amount: -4n })), undefined);
  assert.equal(parseDeposit(transferEvent({ amount: 5n, failed: true })), undefined);
  assert.equal(parseDeposit(creditedEvent({ amount: 5n, source: 0, txHash: 'ab'.repeat(32) })), undefined);
});

test('a direct deposit is set aside and never attested', () => {
  const tx = 'cd'.repeat(32);
  const events = [
    transferEvent({ amount: 20n, txHash: tx, index: 0 }),
    creditedEvent({ amount: 20n, source: 0, txHash: tx, index: 1 }),
    transferEvent({ amount: 20n, id: 4n, index: 2 }),
    transferEvent({ amount: 20n, index: 3 }),
  ];
  const { deposits, direct } = sortDeposits(events, BERTH);
  assert.equal(direct.length, 1);
  assert.equal(direct[0]!.event.txHash, tx);
  assert.deepEqual(
    deposits.map((d) => d.id),
    [4n, undefined],
  );
});

test('one direct credit cancels exactly one transfer of the transaction', () => {
  const tx = 'ef'.repeat(32);
  const events = [
    transferEvent({ amount: 7n, txHash: tx, index: 0 }),
    transferEvent({ amount: 20n, txHash: tx, index: 1 }),
    transferEvent({ amount: 20n, txHash: tx, index: 2 }),
    creditedEvent({ amount: 20n, source: 0, txHash: tx, index: 3 }),
  ];
  const { deposits, direct } = sortDeposits(events, BERTH);
  assert.deepEqual(
    direct.map((d) => d.event.eventIndex),
    [1],
  );
  assert.deepEqual(
    deposits.map((d) => d.event.eventIndex),
    [0, 2],
  );
});

test('credits from attestations or invoices cancel nothing', () => {
  const tx = '12'.repeat(32);
  const events = [
    transferEvent({ amount: 20n, txHash: tx, index: 0 }),
    creditedEvent({ amount: 20n, source: 1, txHash: tx, index: 1 }),
    creditedEvent({ amount: 20n, source: 3, txHash: tx, index: 2 }),
  ];
  const { deposits, direct } = sortDeposits(events, BERTH);
  assert.equal(direct.length, 0);
  assert.equal(deposits.length, 1);
});

test('a muxed transfer in a direct-deposit transaction still counts', () => {
  const tx = '34'.repeat(32);
  const events = [
    transferEvent({ amount: 20n, id: 9n, txHash: tx, index: 0 }),
    creditedEvent({ amount: 20n, source: 0, txHash: tx, index: 1 }),
  ];
  const { deposits, direct } = sortDeposits(events, BERTH);
  assert.equal(direct.length, 0);
  assert.equal(deposits.length, 1);
});

test('the local claim hash equals the one the contract computes', () => {
  // The expected values are what the contract's own claim_hash returns for
  // these claims, without a sender and with one.
  const claim = {
    event: {
      ledger: 6330696,
      tx_hash: Buffer.from('a45e476c977e8d21c6263066084b4063044790d7970cbf20d3e7c39e99ee9ff0', 'hex'),
      op_index: 0,
      event_index: 0,
    },
    token: TOKEN,
    id: 1n,
    amount: 50_000_000n,
    from: undefined,
  };
  assert.equal(claimHash(claim), '56759f2dea2b14f27bfd0d9ba215f46cfaac89b5f0d78d3b751836c683c04a9a');
  assert.equal(
    claimHash({ ...claim, from: PAYER }),
    '9a6df95cd48dba197eded4048051bb0e2bd41c7584919c4d1d989fd75546bbca',
  );
});

test('any change to a claim changes its hash', () => {
  const base = toClaim(parseDeposit(transferEvent({ amount: 10n, id: 2n, txHash: '56'.repeat(32) }))!);
  const hashes = new Set([
    claimHash(base),
    claimHash({ ...base, amount: 11n }),
    claimHash({ ...base, id: 3n }),
    claimHash({ ...base, token: BERTH }),
    claimHash({ ...base, from: BERTH }),
    claimHash({ ...base, from: undefined }),
    claimHash({ ...base, event: { ...base.event, event_index: 1 } }),
    claimHash({ ...base, event: { ...base.event, ledger: base.event.ledger + 1 } }),
  ]);
  assert.equal(hashes.size, 8);
});

test('the cursor encodes the ledger it points into', () => {
  assert.equal(cursorLedger(eventId(6330696, 4)), 6330696);
});

test('reading events pages until the tip of the ledger', async () => {
  const events = Array.from({ length: 7 }, (_, i) =>
    transferEvent({ amount: BigInt(i + 1), id: 1n, ledger: 100 + i }),
  );
  const rpc = fakeRpc(events, 500);
  const scan = await scanDeposits({ rpcUrl: 'http://rpc', contractId: BERTH, pageSize: 3, fetch: rpc.fetch });
  assert.deepEqual(
    scan.deposits.map((d) => d.amount),
    [1n, 2n, 3n, 4n, 5n, 6n, 7n],
  );
  assert.equal(rpc.calls.length, 3);
  assert.equal(cursorLedger(scan.cursor), 500);

  const next = await scanDeposits({
    rpcUrl: 'http://rpc',
    contractId: BERTH,
    cursor: scan.cursor,
    fetch: rpc.fetch,
  });
  assert.equal(next.deposits.length, 0);
});

test('a start before the oldest kept ledger begins at the oldest', async () => {
  const rpc = fakeRpc([transferEvent({ amount: 9n, ledger: 250 })], 300, 200);
  const page = await readEvents({
    rpcUrl: 'http://rpc',
    startLedger: 1,
    filters: [{ type: 'contract', topics: [['**']] }],
    fetch: rpc.fetch,
  });
  assert.equal(page.events.length, 1);
  assert.equal(page.oldestLedger, 200);
  assert.equal(rpc.calls[1]!.startLedger, 200);
});

test('an RPC failure is reported, not swallowed', async () => {
  const failing = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch;
  await assert.rejects(
    scanDeposits({ rpcUrl: 'http://rpc', contractId: BERTH, fetch: failing }),
    /RPC answered 503/,
  );
});

/** A Berth whose `open_account` call answers with the given ledger outcomes in turn. */
function berthAnswering(statuses: string[]) {
  const berth = new Berth({ contractId: BERTH, network: TESTNET, signer: Keypair.random() });
  let sent = 0;
  const client = (berth as unknown as { client: Record<string, unknown> }).client;
  client.open_account = async () => ({
    signAndSend: async () => {
      const status = statuses[Math.min(sent, statuses.length - 1)]!;
      sent += 1;
      return {
        sendTransactionResponse: { hash: `tx${sent}` },
        getTransactionResponse: { status },
        result: 7n,
      };
    },
  });
  return { berth, sent: () => sent };
}

test('a call that loses a race on the ledger is simulated and sent again', async () => {
  const { berth, sent } = berthAnswering(['FAILED', 'FAILED', 'SUCCESS']);
  assert.deepEqual(await berth.openAccount(), { value: 7n, hash: 'tx3' });
  assert.equal(sent(), 3);
});

test('a call that keeps failing on the ledger is reported, not repeated forever', async () => {
  const { berth, sent } = berthAnswering(['FAILED']);
  await assert.rejects(berth.openAccount(), (error: unknown) => {
    assert.ok(error instanceof TransactionFailedError);
    assert.equal(error.status, 'FAILED');
    return true;
  });
  assert.equal(sent(), 8);
});
