import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Account as StellarAccount,
  Address,
  Asset,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  rpc,
  type Transaction,
  xdr,
} from '@stellar/stellar-sdk';
import type { RawEvent } from '../src/index.js';
import {
  HOUSE_ACCOUNT,
  INVOICE_FLAG,
  TESTNET,
  TransactionFailedError,
  FeeTooHighError,
  NotSentError,
  OutcomeUnknownError,
  SEND_MARGIN,
  submitSigned,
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
import { contractErrorCode, rethrow, tokenRefusal } from '../src/errors.js';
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
  const failing = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch;
  await assert.rejects(
    scanDeposits({ rpcUrl: 'http://rpc', contractId: BERTH, fetch: failing }),
    /RPC answered 500/,
  );
});

test('a node that is too busy is asked again, and the read goes through', async () => {
  const rpc = fakeRpc([transferEvent({ amount: 9n, ledger: 250 })], 300, 200);
  const filters = [{ type: 'contract' as const, topics: [['**']] }];
  // Busy twice, in the two ways a public node says so, then it serves.
  let asked = 0;
  const busyTwice = (async (...request: Parameters<typeof fetch>) => {
    asked += 1;
    if (asked === 1) return new Response('slow down', { status: 429 });
    if (asked === 2) {
      return Response.json({
        error: { code: -32001, message: 'request exceeded processing limit threshold' },
      });
    }
    return rpc.fetch(...request);
  }) as typeof fetch;
  const page = await readEvents({
    rpcUrl: 'http://rpc',
    startLedger: 200,
    filters,
    fetch: busyTwice,
    busyPauseMs: 0,
  });
  assert.equal(page.events.length, 1);
  assert.equal(asked, 3);

  // A node that stays busy is given up on after five requests, with its own words.
  let always = 0;
  const busy = (async () => {
    always += 1;
    return Response.json({ error: { code: -32001, message: 'request exceeded processing limit threshold' } });
  }) as unknown as typeof fetch;
  await assert.rejects(
    readEvents({ rpcUrl: 'http://rpc', startLedger: 200, filters, fetch: busy, busyPauseMs: 0 }),
    /getEvents failed: \[-32001\] request exceeded processing limit threshold/,
  );
  assert.equal(always, 5);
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

/** A Berth whose `open_account` call is answered by the network as the Stellar SDK reports each of `answers`. */
function berthSending(answers: Array<'SUCCESS' | object>) {
  const berth = new Berth({ contractId: BERTH, network: TESTNET, signer: Keypair.random() });
  let sent = 0;
  const client = (berth as unknown as { client: Record<string, unknown> }).client;
  client.open_account = async () => ({
    signAndSend: async () => {
      const answer = answers[Math.min(sent, answers.length - 1)]!;
      sent += 1;
      if (answer !== 'SUCCESS') {
        // The sentence and the JSON after it are what the Stellar SDK throws.
        throw new Error(`Sending the transaction to the network failed!\n${JSON.stringify(answer, null, 2)}`);
      }
      return {
        sendTransactionResponse: { hash: `tx${sent}` },
        getTransactionResponse: { status: 'SUCCESS' },
        result: 7n,
      };
    },
  });
  return { berth, sent: () => sent };
}

const BUSY = { status: 'TRY_AGAIN_LATER', hash: 'aa', latestLedger: 1, latestLedgerCloseTime: '1' };
const BAD_SEQ = {
  status: 'ERROR',
  hash: 'bb',
  errorResult: { fee_charged: '100', result: 'tx_bad_seq', ext: 'v0' },
};

test('a call the network is too busy to take is sent again a moment later', async () => {
  const { berth, sent } = berthSending([BUSY, 'SUCCESS']);
  assert.deepEqual(await berth.openAccount(), { value: 7n, hash: 'tx2' });
  assert.equal(sent(), 2);
});

test('a call the server is too busy to price is priced again, and sent once', async () => {
  const { berth, sent } = berthSending(['SUCCESS']);
  const client = (berth as unknown as { client: Record<string, () => Promise<unknown>> }).client;
  const priced = client.open_account!;
  let asked = 0;
  client.open_account = async () => {
    asked += 1;
    // What the RPC server answers when its queue for simulations is full: a JSON-RPC error, not an Error.
    if (asked <= 2) throw { code: -32603, message: 'preflight queue full; retry later' };
    return priced();
  };
  assert.deepEqual(await berth.openAccount(), { value: 7n, hash: 'tx1' });
  assert.equal(asked, 3);
  assert.equal(sent(), 1);
});

test('a call refused because the same key sent something else first is built and sent again', async () => {
  const { berth, sent } = berthSending([BAD_SEQ, 'SUCCESS']);
  assert.deepEqual(await berth.openAccount(), { value: 7n, hash: 'tx2' });
  assert.equal(sent(), 2);

  // A refusal that repeats is reported in words, as a call that was never sent.
  const stuck = berthSending([BAD_SEQ]);
  await assert.rejects(stuck.berth.openAccount(), (error: unknown) => {
    assert.ok(error instanceof NotSentError);
    assert.equal(
      error.message,
      'the network refused the transaction: another transaction of the same key went through first. Nothing was sent and nothing changed',
    );
    return true;
  });
  assert.equal(stuck.sent(), 3);
});

test('a signed transaction is not sent again once too little of its time is left', async () => {
  const key = Keypair.random();
  const tx = new TransactionBuilder(new StellarAccount(key.publicKey(), '0'), {
    fee: '100',
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(
      Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }),
    )
    .setTimeout(SEND_MARGIN + 1)
    .build();
  tx.sign(key);
  const expires = Number(tx.timeBounds!.maxTime);
  const leftAtEachTry: number[] = [];
  const real = rpc.Server.prototype.sendTransaction;
  rpc.Server.prototype.sendTransaction = (async () => {
    leftAtEachTry.push(expires - Date.now() / 1000);
    return { status: 'TRY_AGAIN_LATER' };
  }) as unknown as typeof real;
  try {
    await assert.rejects(
      submitSigned(TESTNET, tx.toXDR()),
      /too busy to take the transaction while there was still time/,
    );
  } finally {
    rpc.Server.prototype.sendTransaction = real;
  }
  assert.equal(
    leftAtEachTry.length,
    1,
    'tried once; after the wait too little time was left for a second try',
  );
  assert.ok(leftAtEachTry[0]! >= SEND_MARGIN - 1);
});

/** A signed payment with sequence number 6, and a server whose answers the test sets. */
function sentPayment(answers: {
  /** What `getTransaction` says on each poll, with the ledger the answer is from. */
  seen: (poll: number) => { status: string; latestLedger: number };
  /** The account's sequence number on the ledger, and the ledger it is read from. */
  account: () => { sequence: bigint; ledger: number };
}) {
  const key = Keypair.random();
  const tx = new TransactionBuilder(new StellarAccount(key.publicKey(), '5'), {
    fee: '100',
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(
      Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }),
    )
    .setTimeout(120)
    .build();
  tx.sign(key);
  const proto = rpc.Server.prototype as unknown as Record<string, unknown>;
  const real = { send: proto.sendTransaction, get: proto.getTransaction, entries: proto.getLedgerEntries };
  let polls = 0;
  proto.sendTransaction = async () => ({ status: 'PENDING' });
  proto.getTransaction = async () => {
    polls += 1;
    return { latestLedgerCloseTime: '1', ...answers.seen(polls) };
  };
  proto.getLedgerEntries = async () => {
    const now = answers.account();
    return {
      entries: [{ val: { type: 'account', value: { seqNum: now.sequence } } }],
      latestLedger: now.ledger,
    };
  };
  const restore = () => {
    proto.sendTransaction = real.send;
    proto.getTransaction = real.get;
    proto.getLedgerEntries = real.entries;
  };
  return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString('hex'), restore, polls: () => polls };
}

test('a sent transaction whose sequence number another one used is reported at once, not after it expires', async () => {
  // Another transaction of the same account got in first: the number is
  // spent at ledger 101, and every ledger since does not know this one.
  const world = sentPayment({
    seen: (poll) => ({ status: 'NOT_FOUND', latestLedger: 100 + poll }),
    account: () => ({ sequence: 6n, ledger: 101 }),
  });
  const started = Date.now();
  try {
    await assert.rejects(
      submitSigned(TESTNET, world.xdr),
      /transaction [0-9a-f]{64} was not included: another transaction of the same account went through first\. Nothing was paid/,
    );
  } finally {
    world.restore();
  }
  assert.ok(Date.now() - started < 10_000, 'told in seconds, with two minutes of validity still left');
});

test('a sequence number used by the transaction itself is not taken for a miss', async () => {
  // The account read is from ledger 105, where this very transaction was
  // applied. The server asked about the transaction is still at ledger 104
  // and does not know it: that proves nothing. Then it catches up.
  const world = sentPayment({
    seen: (poll) =>
      poll < 5 ? { status: 'NOT_FOUND', latestLedger: 104 } : { status: 'SUCCESS', latestLedger: 105 },
    account: () => ({ sequence: 6n, ledger: 105 }),
  });
  try {
    assert.equal(await submitSigned(TESTNET, world.xdr), world.hash);
  } finally {
    world.restore();
  }
  assert.equal(world.polls(), 5);
});

test('a transaction still waiting its turn is waited for', async () => {
  const world = sentPayment({
    seen: (poll) =>
      poll < 4 ? { status: 'NOT_FOUND', latestLedger: 100 + poll } : { status: 'SUCCESS', latestLedger: 104 },
    account: () => ({ sequence: 5n, ledger: 100 }),
  });
  try {
    assert.equal(await submitSigned(TESTNET, world.xdr), world.hash);
  } finally {
    world.restore();
  }
});

test('two calls that are alike in everything are still two transactions', async () => {
  const key = Keypair.random();
  const berth = new Berth({ contractId: BERTH, network: TESTNET, signer: key });
  const sign = (
    berth as unknown as {
      client: { options: { signTransaction: (xdr: string) => Promise<{ signedTxXdr: string }> } };
    }
  ).client.options.signTransaction;
  // The same account, sequence number, content and time, as two programs
  // sharing a key would build it in the same second.
  const sameCall = () =>
    new TransactionBuilder(new StellarAccount(key.publicKey(), '41'), {
      fee: '100',
      networkPassphrase: TESTNET.networkPassphrase,
      timebounds: { minTime: 0, maxTime: 2_000_000_000 },
    })
      .addOperation(Operation.payment({ destination: PAYER, asset: Asset.native(), amount: '1' }))
      .build();
  assert.equal(sameCall().hash().toString('hex'), sameCall().hash().toString('hex'));

  const signed = [];
  for (let n = 0; n < 2; n += 1) {
    const answer = await sign(sameCall().toXDR());
    signed.push(TransactionBuilder.fromXDR(answer.signedTxXdr, TESTNET.networkPassphrase) as Transaction);
  }
  const [one, two] = signed as [Transaction, Transaction];
  assert.notEqual(one.hash().toString('hex'), two.hash().toString('hex'));
  for (const tx of [one, two]) {
    const from = Number(tx.timeBounds!.minTime);
    assert.ok(from >= 1 && from <= 1_600_000_000, 'valid from a moment long past');
    // Nothing else moved, and the signature is over the marked transaction.
    assert.deepEqual(
      [tx.source, tx.sequence, tx.fee, tx.timeBounds!.maxTime, tx.operations.length, tx.memo.type],
      [key.publicKey(), '42', '100', '2000000000', 1, 'none'],
    );
    assert.equal(tx.signatures.length, 1);
    assert.ok(key.verify(tx.hash(), tx.signatures[0]!.signature as unknown as Buffer));
  }
});

test('a payment whose send got no answer is not reported as failed: it is handed over again and found', async () => {
  const world = sentPayment({
    seen: (poll) => ({ status: poll < 2 ? 'NOT_FOUND' : 'SUCCESS', latestLedger: 100 + poll }),
    account: () => ({ sequence: 5n, ledger: 100 }),
  });
  const proto = rpc.Server.prototype as unknown as Record<string, unknown>;
  let sends = 0;
  proto.sendTransaction = async () => {
    sends += 1;
    // The first send reaches nobody, as far as this program can tell.
    if (sends === 1) throw new Error('socket hang up');
    return { status: 'PENDING' };
  };
  try {
    const hash = await submitSigned(TESTNET, world.xdr);
    assert.match(hash, /^[0-9a-f]{64}$/);
  } finally {
    world.restore();
  }
  assert.equal(sends, 2);
});

test('after a send without an answer a refusal of the next send proves nothing: the ledger is asked', async () => {
  // The first send arrived and was applied. The server asked first is a ledger behind and does not
  // know it yet; handed over again, the transaction is refused because its sequence number is spent.
  const world = sentPayment({
    seen: (poll) => ({ status: poll < 2 ? 'NOT_FOUND' : 'SUCCESS', latestLedger: 100 + poll }),
    account: () => ({ sequence: 6n, ledger: 101 }),
  });
  const proto = rpc.Server.prototype as unknown as Record<string, unknown>;
  let sends = 0;
  proto.sendTransaction = async () => {
    sends += 1;
    if (sends === 1) throw new Error('timeout');
    return { status: 'ERROR', errorResult: { result: { type: 'txBadSeq' } } };
  };
  try {
    assert.match(await submitSigned(TESTNET, world.xdr), /^[0-9a-f]{64}$/, 'reported as paid, which it is');
  } finally {
    world.restore();
  }
  assert.equal(sends, 2, 'handed over once more, and refused');
});

test('a payment with no answer to its send or to anything after says so, with the hash, and does not say it failed', async () => {
  const world = sentPayment({
    seen: () => ({ status: 'NOT_FOUND', latestLedger: 100 }),
    account: () => ({ sequence: 5n, ledger: 100 }),
  });
  const proto = rpc.Server.prototype as unknown as Record<string, unknown>;
  const down = async () => {
    throw new Error('no connection');
  };
  proto.sendTransaction = down;
  proto.getTransaction = down;
  try {
    await assert.rejects(submitSigned(TESTNET, world.xdr, { silence: 1 }), (error: unknown) => {
      const text = (error as Error).message;
      assert.match(
        text,
        /^transaction [0-9a-f]{64} was sent and no answer came back, to the send or to anything asked since/,
      );
      assert.match(text, /It may have gone through: look it up before paying again/);
      assert.doesNotMatch(text, /[Nn]othing was paid/);
      assert.ok(text.length <= 220, 'short enough for the page to show whole');
      return true;
    });
  } finally {
    world.restore();
  }
});

/**
 * A Berth whose `open_account` call is taken into a queue and whose wait
 * then breaks with `broke`, as when a read of the status fails. What the
 * ledger says about the transaction afterwards is set by the test.
 */
function berthWhoseWaitBreaks(answers: {
  /** What `getTransaction` does on each poll: an answer, or an error to throw. */
  seen: (
    poll: number,
    hash: string,
  ) => { status: string; latestLedger: number; returnValue?: unknown } | Error;
  /** The account's sequence number on the ledger; the transactions spend number 6. */
  sequence?: bigint;
  /** Seconds since 1970 at which the transactions run out; far ahead unless given. */
  expires?: number;
  /** How many sends break; later ones succeed in the ordinary way. */
  breaks?: number;
  /**
   * The send itself gets no answer, so the SDK never learns a hash. What a
   * later hand-over of the same signed transaction is answered with.
   */
  unanswered?: (handOver: number) => { status: string } | Error;
}) {
  const key = Keypair.random();
  const berth = new Berth({ contractId: BERTH, network: TESTNET, signer: key });
  const client = (berth as unknown as { client: Record<string, unknown> }).client;
  let sends = 0;
  let polls = 0;
  client.open_account = async () => {
    const tx = new TransactionBuilder(new StellarAccount(key.publicKey(), '5'), {
      fee: '100',
      networkPassphrase: TESTNET.networkPassphrase,
      timebounds: { minTime: 0, maxTime: answers.expires ?? 4_000_000_000 },
    })
      .addOperation(Operation.payment({ destination: PAYER, asset: Asset.native(), amount: '1' }))
      .build();
    tx.sign(key);
    return {
      signed: tx,
      options: { parseResultXdr: (value: unknown) => value },
      signAndSend: async ({ watcher }: { watcher: { onSubmitted: (r: { hash: string }) => void } }) => {
        sends += 1;
        if (sends > (answers.breaks ?? 1)) {
          return {
            sendTransactionResponse: { hash: `tx${sends}` },
            getTransactionResponse: { status: 'SUCCESS' },
            result: 8n,
          };
        }
        if (answers.unanswered) throw new Error('no answer to the send');
        watcher.onSubmitted({ hash: `tx${sends}` });
        throw new Error('the read of the status failed');
      },
    };
  };
  const proto = rpc.Server.prototype as unknown as Record<string, unknown>;
  const real = { get: proto.getTransaction, entries: proto.getLedgerEntries, send: proto.sendTransaction };
  let handOvers = 0;
  proto.sendTransaction = async () => {
    handOvers += 1;
    const answer = answers.unanswered!(handOvers);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  proto.getTransaction = async (hash: string) => {
    polls += 1;
    const answer = answers.seen(polls, hash);
    if (answer instanceof Error) throw answer;
    return { latestLedgerCloseTime: '1', ...answer };
  };
  proto.getLedgerEntries = async () => ({
    entries: [{ val: { type: 'account', value: { seqNum: answers.sequence ?? 5n } } }],
    latestLedger: 100,
  });
  const restore = () => {
    proto.getTransaction = real.get;
    proto.getLedgerEntries = real.entries;
    proto.sendTransaction = real.send;
  };
  return { berth, restore, sends: () => sends, polls: () => polls, handOvers: () => handOvers };
}

test('a read that fails while a call waits does not fail the call: the same transaction is followed', async () => {
  // The read fails once more, then the transaction is not there yet, then it is applied.
  const world = berthWhoseWaitBreaks({
    seen: (poll) =>
      poll === 1
        ? new Error('still no connection')
        : poll === 2
          ? { status: 'NOT_FOUND', latestLedger: 100 }
          : { status: 'SUCCESS', latestLedger: 101, returnValue: 7n },
  });
  try {
    assert.deepEqual(await world.berth.openAccount(), { value: 7n, hash: 'tx1' });
  } finally {
    world.restore();
  }
  assert.equal(world.sends(), 1, 'nothing was sent a second time');
});

test('a followed transaction that failed on the ledger is made again, like any other', async () => {
  const world = berthWhoseWaitBreaks({ seen: () => ({ status: 'FAILED', latestLedger: 101 }) });
  try {
    assert.deepEqual(await world.berth.openAccount(), { value: 8n, hash: 'tx2' });
  } finally {
    world.restore();
  }
  assert.equal(world.sends(), 2);
});

test('a followed transaction that another one pushed aside is made again', async () => {
  const world = berthWhoseWaitBreaks({
    seen: (poll) => ({ status: 'NOT_FOUND', latestLedger: 100 + poll }),
    sequence: 6n,
  });
  try {
    assert.deepEqual(await world.berth.openAccount(), { value: 8n, hash: 'tx2' });
  } finally {
    world.restore();
  }
  assert.equal(world.sends(), 2);
});

test('when nothing can be read about a sent transaction the call says so, with the hash, and sends nothing more', async () => {
  // Its time ran out long ago and every read fails: it may have been applied.
  const world = berthWhoseWaitBreaks({ seen: () => new Error('no connection'), expires: 1000 });
  try {
    await assert.rejects(world.berth.openAccount(), (error: unknown) => {
      assert.ok(error instanceof OutcomeUnknownError);
      assert.equal(error.hash, 'tx1');
      assert.match(
        error.message,
        /tx1 was sent and its outcome could not be read\. It may have been applied/,
      );
      return true;
    });
  } finally {
    world.restore();
  }
  assert.equal(world.sends(), 1);
});

test('a send that gets no answer may have arrived: the signed transaction is followed by its own hash', async () => {
  // The server does not know it at first, so it is handed over once more, and then it is applied.
  const world = berthWhoseWaitBreaks({
    unanswered: () => ({ status: 'PENDING' }),
    seen: (poll) =>
      poll === 1
        ? { status: 'NOT_FOUND', latestLedger: 100 }
        : { status: 'SUCCESS', latestLedger: 101, returnValue: 7n },
  });
  try {
    const made = await world.berth.openAccount();
    assert.equal(made.value, 7n);
    assert.match(made.hash, /^[0-9a-f]{64}$/, "the hash is the signed transaction's own");
  } finally {
    world.restore();
  }
  assert.equal(world.sends(), 1, 'the call was not built a second time');
  assert.equal(world.handOvers(), 1, 'the same signed transaction was handed over once more');
});

test('a send that gets no answer and was applied all the same is found, not sent as a new call', async () => {
  const world = berthWhoseWaitBreaks({
    unanswered: () => new Error('must not be asked'),
    seen: () => ({ status: 'SUCCESS', latestLedger: 101, returnValue: 9n }),
  });
  try {
    assert.equal((await world.berth.openAccount()).value, 9n);
  } finally {
    world.restore();
  }
  assert.deepEqual([world.sends(), world.handOvers()], [1, 0]);
});

test('a send the network never takes, to the end of its time, is reported as not sent and not made again', async () => {
  // Every hand-over finds the network busy, and ledgers close past the transaction's time.
  const nowSeconds = Math.floor(Date.now() / 1000);
  const world = berthWhoseWaitBreaks({
    unanswered: () => ({ status: 'TRY_AGAIN_LATER' }),
    seen: (poll) =>
      ({ status: 'NOT_FOUND', latestLedger: 100 + poll, latestLedgerCloseTime: String(nowSeconds) }) as never,
    expires: nowSeconds - 60,
  });
  try {
    await assert.rejects(world.berth.openAccount(), (error: unknown) => {
      assert.ok(error instanceof NotSentError);
      assert.match(error.message, /did not take the transaction before it ran out\. Nothing changed/);
      return true;
    });
  } finally {
    world.restore();
  }
  assert.equal(world.sends(), 1);
  assert.ok(world.handOvers() >= 1 && world.handOvers() <= 3, 'handed over again, three times at most');
});

test('with no answer to the send and none to anything after, a call says its outcome is unknown within half a minute', async () => {
  const world = berthWhoseWaitBreaks({
    unanswered: () => new Error('no connection'),
    seen: () => new Error('no connection'),
  });
  const began = Date.now();
  try {
    await assert.rejects(world.berth.openAccount(), (error: unknown) => {
      assert.ok(error instanceof OutcomeUnknownError);
      assert.match(error.hash, /^[0-9a-f]{64}$/);
      return true;
    });
  } finally {
    world.restore();
  }
  const took = (Date.now() - began) / 1000;
  assert.ok(took > 29 && took < 40, `waited ${took} s`);
  assert.equal(world.sends(), 1);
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

test('a number the token answers with is said as the token meant it, by the way the money moves', () => {
  assert.equal(contractErrorCode(new Error('HostError: Error(Contract, #10)')), '10');
  assert.equal(contractErrorCode(new Error('fetch failed')), undefined);
  assert.match(tokenRefusal('10', 'in')!, /does not hold enough/);
  assert.match(tokenRefusal('13', 'in')!, /signing account has no trustline/);
  assert.match(tokenRefusal('11', 'in')!, /signing account is not authorised/);
  assert.match(tokenRefusal('6', 'out')!, /does not exist on the network yet/);
  assert.match(tokenRefusal('13', 'out')!, /receiving address has no trustline/);
  assert.match(tokenRefusal('14', 'out')!, /less than a new account must hold/);
  assert.match(tokenRefusal('12', 'in')!, /more than the token can hold/);
  // Numbers that are the contract's own for these calls are left to it.
  assert.equal(tokenRefusal('5', 'out'), undefined);
  assert.equal(tokenRefusal('2', 'in'), undefined);
  assert.equal(tokenRefusal('10', 'out'), undefined);
  assert.equal(tokenRefusal(undefined, 'in'), undefined);
});

test('a server on this machine may be reached over plain http, a public one is not asked to allow it', async () => {
  const { allowsHttp } = await import('../src/networks.js');
  assert.equal(allowsHttp(TESTNET), false);
  assert.equal(allowsHttp({ ...TESTNET, rpcUrl: 'http://127.0.0.1:8000/rpc' }), true);
});

test('a fee limit: the error says both amounts, and a prepared transaction can be asked its fee', async () => {
  const { Account, Keypair, Operation, TransactionBuilder } = await import('@stellar/stellar-sdk');
  const { Berth, FeeTooHighError, NotSentError, TESTNET, feeOf } = await import('../src/index.js');
  const key = Keypair.random();
  const tx = new TransactionBuilder(new Account(key.publicKey(), '7'), {
    fee: '73925399',
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: '9' }))
    .setTimeout(60)
    .build();
  assert.equal(feeOf(tx.toXDR(), TESTNET), 73925399n);
  tx.sign(key);
  assert.equal(feeOf(tx.toXDR(), TESTNET), 73925399n);

  const error = new FeeTooHighError(73925399n, 5_000_000n);
  assert.ok(error instanceof NotSentError, 'nothing was sent, so it can be handled as such');
  assert.equal(
    error.message,
    'the network fee for this call is 7.3925399 XLM, above the limit of 0.5 XLM set for it. Nothing was sent',
  );
  assert.equal(
    new FeeTooHighError(20_000_000n, 10_000_000n).message.includes('is 2 XLM, above the limit of 1 XLM'),
    true,
  );

  const contractId = 'CB375RUL2TJDECUFWPORQYXUPXYZKZ2URAAUCNBMP2VRNMSOWOKPPM4A';
  assert.throws(() => new Berth({ contractId, network: TESTNET, maxFee: 0n }), /more than zero/);
  const limited = new Berth({ contractId, network: TESTNET, maxFee: 5n }).as(key);
  assert.equal(limited.maxFee, 5n, 'the limit goes with the deployment to another key');
  assert.equal(limited.withMaxFee(undefined).maxFee, undefined);
});

test('a call the network prices above what any transaction can pay is said as that, not as an overflow', () => {
  const raw = new Error(
    'Total fee (baseFee * operations + resourceFee) exceeds the maximum uint32 value (4294967295). Got 174257076581.',
  );
  assert.throws(
    () => rethrow(raw),
    (error: unknown) =>
      error instanceof FeeTooHighError &&
      error instanceof NotSentError &&
      error.fee === 174_257_076_581n &&
      error.message ===
        'the network asks 17425.7076581 XLM for this call, more than one transaction can pay at all (429.4967295 XLM). Nothing was sent',
  );
});
