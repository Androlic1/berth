import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Address, Keypair, StrKey, xdr } from '@stellar/stellar-sdk';
import type { RawEvent } from '../src/index.js';
import {
  HOUSE_ACCOUNT,
  INVOICE_FLAG,
  TESTNET,
  TransactionFailedError,
  Berth,
  BerthError,
  isNetworkError,
  isServerAnswer,
  claimHash,
  cursorLedger,
  depositAddress,
  dropAddress,
  errorName,
  errorText,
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
import {
  PAYER,
  TOKEN,
  BERTH,
  creditedEvent,
  depositedEvent,
  eventId,
  fakeRpc,
  transferEvent,
} from './fixtures.js';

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
  assert.equal(parseDeposit(depositedEvent({ amount: 5n, txHash: 'ab'.repeat(32) })), undefined);
});

test('a direct deposit is set aside and never attested', () => {
  const tx = 'cd'.repeat(32);
  const events = [
    transferEvent({ amount: 20n, txHash: tx, index: 0 }),
    depositedEvent({ amount: 20n, txHash: tx, index: 1 }),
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
    depositedEvent({ amount: 20n, txHash: tx, index: 3 }),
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

test('a direct deposit into an invoice is set aside too', () => {
  // Paying an invoice through `deposit` publishes no `credited` with
  // source 0, only `deposited` and the invoice's own events. Going by
  // `credited` would report this transfer a second time, for the house.
  const tx = '56'.repeat(32);
  const invoice = invoiceId(2n, 1n);
  const events = [
    transferEvent({ amount: 100n, txHash: tx, index: 0 }),
    depositedEvent({ amount: 100n, txHash: tx, index: 1, id: invoice }),
    creditedEvent({ amount: 100n, source: 3, txHash: tx, index: 2, id: 2n }),
  ];
  const { deposits, direct } = sortDeposits(events, BERTH);
  assert.equal(deposits.length, 0);
  assert.equal(direct.length, 1);
});

test('a scan asks the RPC for the record of direct deposits', async () => {
  // The fake RPC returns only what the filters ask for, as the real one
  // does. A scan that forgot to ask for `deposited` would report this
  // transfer as waiting for an attester.
  const tx = '78'.repeat(32);
  const rpc = fakeRpc(
    [
      transferEvent({ amount: 100n, txHash: tx, index: 0 }),
      depositedEvent({ amount: 100n, txHash: tx, index: 1 }),
      creditedEvent({ amount: 100n, source: 0, txHash: tx, index: 2 }),
    ],
    1010,
  );
  const scan = await scanDeposits({
    rpcUrl: 'http://rpc',
    contractId: BERTH,
    startLedger: 1,
    fetch: rpc.fetch,
  });
  assert.equal(scan.deposits.length, 0);
  assert.equal(scan.direct.length, 1);
});

test('a deposit by the issuer of the asset shows as a mint and is set aside too', () => {
  // The asset contract reports a transfer from its issuer as `mint`.
  const tx = '9a'.repeat(32);
  const transfer = transferEvent({ amount: 500n, txHash: tx, index: 0 });
  const mint: RawEvent = {
    ...transfer,
    topic: [
      xdr.ScVal.scvSymbol('mint').toXDR('base64'),
      new Address(BERTH).toScVal().toXDR('base64'),
      xdr.ScVal.scvString('USD:G...').toXDR('base64'),
    ],
  };
  const { deposits, direct } = sortDeposits(
    [mint, depositedEvent({ amount: 500n, txHash: tx, index: 1 })],
    BERTH,
  );
  assert.equal(deposits.length, 0);
  assert.equal(direct.length, 1);
  assert.equal(direct[0]!.kind, 'mint');
  // A mint that no `deposited` accounts for still needs an attester.
  assert.equal(sortDeposits([mint], BERTH).deposits.length, 1);
});

test('a scan from the start still works while the oldest ledger kept moves on', async () => {
  // Each answer names an oldest ledger that is already gone by the next request.
  const rpc = fakeRpc([transferEvent({ amount: 9n, ledger: 950 })], 1000, 900, 1);
  const scan = await scanDeposits({
    rpcUrl: 'http://rpc',
    contractId: BERTH,
    startLedger: 1,
    fetch: rpc.fetch,
  });
  assert.equal(scan.deposits.length, 1);
  assert.ok(scan.skippedTo !== undefined && scan.skippedTo >= 900);
});

test('an amount too large for a token is refused when it is read', () => {
  assert.equal(toUnits('17014118346046923173168730371588.4105727'), (1n << 127n) - 1n);
  assert.throws(() => toUnits('17014118346046923173168730371588.4105728'), /too large/);
  assert.throws(() => toUnits('9'.repeat(54)), /too large/);
});

test('credits alone cancel nothing, whatever their source', () => {
  const tx = '12'.repeat(32);
  const events = [
    transferEvent({ amount: 20n, txHash: tx, index: 0 }),
    creditedEvent({ amount: 20n, source: 0, txHash: tx, index: 3 }),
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
    depositedEvent({ amount: 20n, txHash: tx, index: 1 }),
  ];
  const { deposits, direct } = sortDeposits(events, BERTH);
  assert.equal(direct.length, 0);
  assert.equal(deposits.length, 1);
});

test('a collection cancels the sweep from its drop, not a transfer of the same amount beside it', () => {
  // One operation that both sends 20 to the contract and collects 20 from a
  // drop. The plain transfer still needs an attester; the sweep does not.
  const tx = '56'.repeat(32);
  const drop = dropAddress(BERTH, 7n, TESTNET.networkPassphrase);
  const events = [
    transferEvent({ amount: 20n, txHash: tx, index: 0 }),
    transferEvent({ amount: 20n, txHash: tx, index: 1, from: drop }),
    depositedEvent({ amount: 20n, txHash: tx, index: 2, id: 7n, from: drop }),
  ];
  const { deposits, direct } = sortDeposits(events, BERTH);
  assert.deepEqual(
    direct.map((d) => d.from),
    [drop],
  );
  assert.deepEqual(
    deposits.map((d) => d.from),
    [PAYER],
  );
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

test('a read asks again when the connection fails, a write does not', async () => {
  const berth = new Berth({ contractId: BERTH, network: TESTNET, signer: Keypair.random() });
  const client = (berth as unknown as { client: Record<string, unknown> }).client;
  let reads = 0;
  client.paused = async () => {
    reads += 1;
    if (reads < 3) throw Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
    return { result: true };
  };
  assert.equal(await berth.paused(), true);
  assert.equal(reads, 3);

  // A connection that stays down is reported after three tries.
  reads = 0;
  client.paused = async () => {
    reads += 1;
    throw new TypeError('fetch failed');
  };
  await assert.rejects(berth.paused(), /fetch failed/);
  assert.equal(reads, 3);

  // What the contract answers is never asked twice.
  reads = 0;
  client.paused = async () => {
    reads += 1;
    throw new Error('HostError: Error(Contract, #3)');
  };
  await assert.rejects(berth.paused(), BerthError);
  assert.equal(reads, 1);

  // A write whose answer never came may have been applied: it is not sent again.
  let writes = 0;
  client.open_account = async () => ({
    signAndSend: async () => {
      writes += 1;
      throw new Error('socket hang up');
    },
  });
  await assert.rejects(berth.openAccount(), /socket hang up/);
  assert.equal(writes, 1);

  assert.ok(isNetworkError(new Error('The operation was aborted due to timeout')));
  assert.ok(!isNetworkError(new Error('Error(Contract, #5)')));
});

test('a drop address is a contract address fixed by the contract, the id and the network', () => {
  const testnet = 'Test SDF Network ; September 2015';
  const a = dropAddress(BERTH, 1n, testnet);
  assert.ok(StrKey.isValidContract(a));
  assert.equal(dropAddress(BERTH, 1n, testnet), a);
  assert.notEqual(dropAddress(BERTH, 2n, testnet), a);
  assert.notEqual(dropAddress(BERTH, invoiceId(1n, 1n), testnet), a);
  assert.notEqual(dropAddress(BERTH, 1n, 'Public Global Stellar Network ; September 2015'), a);
  assert.notEqual(dropAddress(TOKEN, 1n, testnet), a);
  assert.throws(() => dropAddress(BERTH, 1n << 64n, testnet), RangeError);
});

test('a transaction the network refuses is explained in words, whatever its code', async () => {
  const { networkRefusal } = await import('../src/index.js');
  const codes = [
    'txTooLate',
    'txTooEarly',
    'txBadSeq',
    'txInsufficientBalance',
    'txInsufficientFee',
    'txNoAccount',
    'txBadAuth',
    'txBadAuthExtra',
    'txMalformed',
    'txSorobanInvalid',
    'txFailed',
    'txInternalError',
  ];
  for (const code of codes) {
    const text = networkRefusal(code);
    assert.ok(/Nothing was paid/.test(text), `${code}: says nothing was paid`);
    assert.ok(!/\btx[A-Z]/.test(text), `${code}: no bare code in "${text}"`);
    assert.ok(!/[{}"]/.test(text), `${code}: no JSON in "${text}"`);
  }
  // A code nobody listed is still a sentence, with the code for whoever looks it up.
  assert.equal(
    networkRefusal('txSomethingNew'),
    'the network refused the transaction (its code: txSomethingNew). Nothing was paid; start again',
  );
  assert.equal(networkRefusal(''), 'the network refused the transaction. Nothing was paid; start again');
});

test('an error a server sends as a plain object is still told in words', () => {
  // What the Stellar SDK throws when the RPC answers a request with an error of its own.
  const busy = { code: -32603, message: 'internal error: too many requests' };
  assert.equal(errorText(busy), 'internal error: too many requests');
  assert.equal(errorText(new Error('plain')), 'plain');
  assert.equal(errorText('text'), 'text');
  assert.equal(errorText({ error: { message: 'nested' } }), 'nested');
  assert.equal(errorText({ error: 'short' }), 'short');
  assert.doesNotMatch(errorText({ code: 7 }), /object Object/);
  assert.match(errorText({ code: 7 }), /"code":7/);
  assert.equal(errorText(undefined), 'undefined');

  assert.equal(isServerAnswer(busy), true);
  assert.equal(isServerAnswer(new Error('HostError: Error(Contract, #13)')), false);
  assert.equal(isServerAnswer('text'), false);
  assert.equal(isServerAnswer(null), false);

  // Passed through `rethrow` it becomes an Error with that sentence, never the bare object.
  assert.throws(
    () => rethrow(busy),
    (error: unknown) => error instanceof Error && error.message === 'internal error: too many requests',
  );
  // A contract's refusal inside such an object is still recognised.
  assert.throws(
    () => rethrow({ code: -32603, message: 'HostError: Error(Contract, #6)' }),
    (error: unknown) => error instanceof BerthError && error.code === 6,
  );
});
