import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  AttestOutcome,
  ReceiptStatus,
  BerthError,
  claimHash,
  errorName,
  parseDeposit,
  depositAddress,
  toClaim,
  type Asked,
  type Claim,
  type EventRef,
  type RawEvent,
  type Receipt,
  type Berth,
} from '@berth/sdk';
import { Attester, audit } from '../src/index.js';
import { fileStore } from '../src/file.js';
import {
  TOKEN,
  BERTH,
  creditedEvent,
  depositedEvent,
  eventId,
  fakeRpc,
  transferEvent,
} from '../../sdk/test/fixtures.js';

const key = (event: EventRef) => `${Buffer.from(event.tx_hash).toString('hex')}:${event.event_index}`;
const fail = (code: number) => new BerthError(code, errorName(code));

/** A contract stand-in that follows the real rules closely enough. */
class FakeBerth {
  contractId = BERTH;
  network = { rpcUrl: 'http://rpc' };
  async since() {
    return 1;
  }
  receipts = new Map<string, Receipt>();
  owed = 0n;
  held = 0n;
  ledger = 2000;
  maturity = 0;
  paused = false;
  attester = true;
  attestCalls = 0;
  signer = { publicKey: () => 'GATTESTER' };
  recorded = new Set<string>();
  threshold = 1;

  rejected = new Set<string>();

  async isRejected(hash: string) {
    return this.rejected.has(hash);
  }

  async approvals(claim: Claim) {
    return this.recorded.has(claimHash(claim)) ? ['GATTESTER'] : [];
  }

  async attest(claim: Claim) {
    this.attestCalls += 1;
    if (this.paused) throw fail(1);
    if (!this.attester) throw fail(6);
    const hash = Buffer.from(claimHash(claim), 'hex');
    if (this.rejected.has(claimHash(claim))) throw fail(8);
    const existing = this.receipts.get(key(claim.event));
    if (existing) {
      if (!hash.equals(Buffer.from(existing.claim_hash))) throw fail(7);
      return {
        value: existing.status === ReceiptStatus.Pending ? AttestOutcome.Pending : AttestOutcome.Credited,
        hash: '',
      };
    }
    if (this.threshold > 1) {
      this.recorded.add(claimHash(claim));
      return { value: AttestOutcome.Recorded, hash: '' };
    }
    if (this.owed + claim.amount > this.held) throw fail(9);
    this.owed += claim.amount;
    const pending = this.maturity > 0;
    this.receipts.set(key(claim.event), {
      claim_hash: hash,
      token: claim.token,
      id: claim.id,
      amount: claim.amount,
      status: pending ? ReceiptStatus.Pending : ReceiptStatus.Credited,
      ready_ledger: this.ledger + this.maturity,
    });
    return { value: pending ? AttestOutcome.Pending : AttestOutcome.Credited, hash: '' };
  }

  async receipt(event: EventRef) {
    return this.receipts.get(key(event));
  }

  async finalize(event: EventRef) {
    const receipt = this.receipts.get(key(event));
    if (!receipt) throw fail(10);
    if (receipt.status !== ReceiptStatus.Pending) throw fail(11);
    if (this.ledger < receipt.ready_ledger) throw fail(12);
    receipt.status = ReceiptStatus.Credited;
    return { value: undefined, hash: '' };
  }

  async liabilities() {
    return this.owed;
  }

  /** Set by a test to answer from another ledger, or with other amounts, read by read. */
  liabilitiesAnswers?: { value: bigint; ledger: number }[];

  async liabilitiesAt() {
    return this.liabilitiesAnswers?.shift() ?? { value: this.owed, ledger: this.ledger };
  }
}

const asBerth = (fake: FakeBerth) => fake as unknown as Berth;

test('every deposit is credited once, and a second round does nothing', async () => {
  const fake = new FakeBerth();
  fake.held = 60n;
  const rpc = fakeRpc(
    [
      transferEvent({ amount: 10n, id: 1n }),
      transferEvent({ amount: 20n, id: 2n }),
      transferEvent({ amount: 30n }),
    ],
    1500,
  );
  const attester = new Attester({ berth: asBerth(fake), fetch: rpc.fetch });
  const first = await attester.round();
  assert.deepEqual([first.seen, first.credited, first.retrying], [3, 3, 0]);
  assert.equal(fake.owed, 60n);
  const second = await attester.round();
  assert.deepEqual([second.seen, second.credited], [0, 0]);
  assert.equal(fake.attestCalls, 3);
});

test('a restart with empty state pays for nothing the contract already has', async () => {
  const fake = new FakeBerth();
  fake.held = 30n;
  const rpc = fakeRpc([transferEvent({ amount: 10n, id: 1n }), transferEvent({ amount: 20n, id: 2n })], 1500);
  await new Attester({ berth: asBerth(fake), fetch: rpc.fetch }).round();
  const fresh = await new Attester({ berth: asBerth(fake), fetch: rpc.fetch }).round();
  assert.deepEqual([fresh.seen, fresh.known, fresh.credited], [2, 2, 0]);
  assert.equal(fake.attestCalls, 2);
});

test('a report that waits for other attesters is not sent twice', async () => {
  const fake = new FakeBerth();
  fake.threshold = 2;
  const rpc = fakeRpc([transferEvent({ amount: 10n, id: 1n })], 1500);
  assert.equal((await new Attester({ berth: asBerth(fake), fetch: rpc.fetch }).round()).recorded, 1);
  const again = await new Attester({ berth: asBerth(fake), fetch: rpc.fetch }).round();
  assert.deepEqual([again.recorded, again.known], [0, 1]);
  assert.equal(fake.attestCalls, 1);
});

test('a conflicting receipt is reported, not fought over', async () => {
  const fake = new FakeBerth();
  fake.held = 100n;
  const event = transferEvent({ amount: 10n, id: 1n });
  await fake.attest({ ...toClaim(parseDeposit(event)!), id: 99n });
  const result = await new Attester({ berth: asBerth(fake), fetch: fakeRpc([event], 1500).fetch }).round();
  assert.equal(result.refused[0]!.reason, 'ConflictingReceipt');
  assert.equal(fake.attestCalls, 1);
});

test('a pending receipt found after a restart is still finalized', async () => {
  const fake = new FakeBerth();
  fake.held = 10n;
  fake.maturity = 5;
  const rpc = fakeRpc([transferEvent({ amount: 10n, id: 1n })], 1500);
  await new Attester({ berth: asBerth(fake), fetch: rpc.fetch }).round();
  fake.ledger += 5;
  const result = await new Attester({ berth: asBerth(fake), fetch: rpc.fetch }).round();
  assert.deepEqual([result.known, result.finalized], [1, 1]);
});

test('a rescan picks up a deposit that was refused and later reinstated', async () => {
  const fake = new FakeBerth();
  fake.held = 10n;
  const event = transferEvent({ amount: 10n, id: 1n });
  const hash = claimHash(toClaim(parseDeposit(event)!));
  fake.rejected.add(hash);
  const rpc = fakeRpc([event], 1500);
  const attester = new Attester({ berth: asBerth(fake), fetch: rpc.fetch });
  assert.equal((await attester.round()).refused[0]!.reason, 'ClaimRejected');
  const rejected = await audit({ berth: asBerth(fake), fetch: rpc.fetch, balanceOf: async () => fake.held });
  assert.equal(rejected.deposits[0]!.verdict, 'rejected');
  assert.ok(rejected.ok);

  fake.rejected.delete(hash);
  assert.equal((await attester.round()).seen, 0);
  assert.equal((await attester.round({ rescan: true })).credited, 1);
});

test('a direct deposit is not reported', async () => {
  const fake = new FakeBerth();
  fake.held = 100n;
  const tx = 'aa'.repeat(32);
  const rpc = fakeRpc(
    [
      transferEvent({ amount: 40n, txHash: tx, index: 0 }),
      depositedEvent({ amount: 40n, txHash: tx, index: 1 }),
    ],
    1500,
  );
  const result = await new Attester({ berth: asBerth(fake), fetch: rpc.fetch }).round();
  assert.equal(result.seen, 0);
  assert.equal(fake.attestCalls, 0);
});

test('a deposit the contract cannot back yet is retried, then credited', async () => {
  const fake = new FakeBerth();
  const rpc = fakeRpc([transferEvent({ amount: 10n, id: 1n })], 1500);
  const attester = new Attester({ berth: asBerth(fake), fetch: rpc.fetch });
  assert.equal((await attester.round()).retrying, 1);
  assert.equal((await attester.round()).retrying, 1);
  fake.held = 10n;
  const third = await attester.round();
  assert.deepEqual([third.credited, third.retrying], [1, 0]);
});

test('a deposit that never becomes reportable is given up after the limit', async () => {
  const fake = new FakeBerth();
  const rpc = fakeRpc([transferEvent({ amount: 10n, id: 1n })], 1500);
  const attester = new Attester({ berth: asBerth(fake), fetch: rpc.fetch, maxAttempts: 3 });
  assert.equal((await attester.round()).retrying, 1);
  assert.equal((await attester.round()).retrying, 1);
  const last = await attester.round();
  assert.equal(last.retrying, 0);
  assert.match(last.refused[0]!.reason, /NotBacked, given up after 3 rounds/);
  assert.equal((await attester.round()).refused.length, 0);
});

test('a pause delays deposits without losing them', async () => {
  const fake = new FakeBerth();
  fake.held = 10n;
  fake.paused = true;
  const rpc = fakeRpc([transferEvent({ amount: 10n, id: 1n })], 1500);
  const attester = new Attester({ berth: asBerth(fake), fetch: rpc.fetch });
  assert.equal((await attester.round()).retrying, 1);
  fake.paused = false;
  assert.equal((await attester.round()).credited, 1);
});

test('a key that is not an attester is refused, not retried', async () => {
  const fake = new FakeBerth();
  fake.held = 10n;
  fake.attester = false;
  const rpc = fakeRpc([transferEvent({ amount: 10n, id: 1n })], 1500);
  const result = await new Attester({ berth: asBerth(fake), fetch: rpc.fetch }).round();
  assert.equal(result.retrying, 0);
  assert.equal(result.refused[0]!.reason, 'NotAttester');
});

test('pending receipts are finalized once the window has passed', async () => {
  const fake = new FakeBerth();
  fake.held = 10n;
  fake.maturity = 50;
  const rpc = fakeRpc([transferEvent({ amount: 10n, id: 1n })], 1500);
  const attester = new Attester({ berth: asBerth(fake), fetch: rpc.fetch });
  const first = await attester.round();
  assert.deepEqual([first.pending, first.finalized], [1, 0]);
  assert.equal((await attester.round()).finalized, 0);
  fake.ledger += 50;
  assert.equal((await attester.round()).finalized, 1);
  assert.equal([...fake.receipts.values()][0]!.status, ReceiptStatus.Credited);
  assert.equal((await attester.round()).finalized, 0);
});

test('state survives a restart', async () => {
  const stateFile = join(mkdtempSync(join(tmpdir(), 'berth-')), 'state.json');
  const fake = new FakeBerth();
  const events = [transferEvent({ amount: 10n, id: 1n })];
  const rpc = fakeRpc(events, 1500);
  await new Attester({ berth: asBerth(fake), fetch: rpc.fetch, store: fileStore(stateFile) }).round();
  const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as { cursor: string; retry: unknown[] };
  assert.equal(saved.retry.length, 1);

  fake.held = 10n;
  const restarted = new Attester({ berth: asBerth(fake), fetch: rpc.fetch, store: fileStore(stateFile) });
  assert.equal(restarted.cursor, saved.cursor);
  const result = await restarted.round();
  assert.deepEqual([result.seen, result.credited], [0, 1]);
});

// ---- audit ---------------------------------------------------------------

function receiptEvent(name: string, receipt: Receipt, txHash: string, ledger = 1200): RawEvent {
  const b64 = (v: xdr.ScVal) => v.toXDR('base64');
  const entry = (k: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val });
  return {
    id: eventId(ledger, 0),
    ledger,
    ledgerClosedAt: '2026-12-19T10:45:35Z',
    contractId: BERTH,
    txHash,
    operationIndex: 0,
    inSuccessfulContractCall: true,
    topic: [b64(xdr.ScVal.scvSymbol(name)), b64(xdr.ScVal.scvBytes(Buffer.from(receipt.claim_hash)))],
    value: b64(
      xdr.ScVal.scvMap([
        entry('amount', nativeToScVal(receipt.amount, { type: 'i128' })),
        entry('id', nativeToScVal(receipt.id, { type: 'u64' })),
        entry('token', new Address(receipt.token).toScVal()),
      ]),
    ),
  };
}

test('the audit passes honest books and explains the surplus', async () => {
  const fake = new FakeBerth();
  fake.held = 35n;
  const events = [transferEvent({ amount: 10n, id: 1n }), transferEvent({ amount: 20n, id: 2n })];
  await new Attester({ berth: asBerth(fake), fetch: fakeRpc(events, 1500).fetch }).round();
  const late = transferEvent({ amount: 5n, id: 3n, ledger: 1400 });
  const report = await audit({
    berth: asBerth(fake),
    fetch: fakeRpc([...events, late], 1500).fetch,
    balanceOf: async () => fake.held,
  });
  assert.ok(report.ok, report.problems.join('; '));
  assert.deepEqual(
    report.deposits.map((d) => d.verdict),
    ['credited', 'credited', 'unreported'],
  );
  assert.deepEqual(report.books, [{ token: TOKEN, held: 35n, owed: 30n, surplus: 5n, unreported: 5n }]);
});

test('the audit catches a credit that differs from the ledger', async () => {
  const fake = new FakeBerth();
  fake.held = 100n;
  const event = transferEvent({ amount: 10n, id: 1n });
  const deposit = parseDeposit(event)!;
  // Dishonest attesters credit the right event to the wrong account.
  await fake.attest({ ...toClaim(deposit), id: 99n });
  const report = await audit({
    berth: asBerth(fake),
    fetch: fakeRpc([event], 1500).fetch,
    balanceOf: async () => fake.held,
  });
  assert.equal(report.ok, false);
  assert.equal(report.deposits[0]!.verdict, 'MISMATCH');
  assert.match(report.problems[0]!, /accepted 10 of .* for id 99/);
});

test('the audit catches a credit for a deposit that never happened', async () => {
  const fake = new FakeBerth();
  fake.held = 100n;
  const invented: Claim = {
    event: { ledger: 1100, tx_hash: Buffer.from('bb'.repeat(32), 'hex'), op_index: 0, event_index: 0 },
    token: TOKEN,
    id: 7n,
    amount: 50n,
  };
  await fake.attest(invented);
  const receipt = [...fake.receipts.values()][0]!;
  const report = await audit({
    berth: asBerth(fake),
    fetch: fakeRpc([receiptEvent('receipt_credited', receipt, 'cc'.repeat(32))], 1500).fetch,
    balanceOf: async () => fake.held,
    tokens: [TOKEN],
  });
  assert.equal(report.ok, false);
  assert.equal(report.unexplained.length, 1);
  assert.equal(report.unexplained[0]!.amount, 50n);
  assert.equal(report.unexplained[0]!.id, 7n);
  // The audit saw the contract's whole life, so nothing is older than it.
  assert.deepEqual(report.beyond, []);
});

test('a receipt for a deposit older than the events the RPC keeps is looked up in the archive', async () => {
  const fake = new FakeBerth();
  fake.held = 100n;
  // The deposit was in ledger 900; the RPC keeps events from 1000 on.
  const depositTx = 'bb'.repeat(32);
  const old: Claim = {
    event: { ledger: 900, tx_hash: Buffer.from(depositTx, 'hex'), op_index: 0, event_index: 0 },
    token: TOKEN,
    id: 7n,
    amount: 50n,
  };
  await fake.attest(old);
  const receipt = [...fake.receipts.values()][0]!;
  const events = [receiptEvent('receipt_credited', receipt, 'cc'.repeat(32))];
  type Archived = { successful: boolean; asked: Asked[] } | undefined | Error;
  /** A transfer as the payer makes it: of this token, to this address, of this amount. */
  const transfer = (to: string, amount: bigint, token = TOKEN): Archived => ({
    successful: true,
    asked: [
      {
        does: 'call',
        contract: token,
        fn: 'transfer',
        args: [{ address: 'GPAYER' }, { address: to }, { i128: amount.toString() }],
      },
    ],
  });
  const asked: string[] = [];
  const run = (named: { ledger: number; txHash: string } | undefined | Error, archive: Archived) =>
    audit({
      berth: asBerth(fake),
      fetch: fakeRpc(events, 1500, 1000).fetch,
      balanceOf: async () => fake.held,
      tokens: [TOKEN],
      depositOf: async (txHash) => {
        asked.push(txHash);
        if (named instanceof Error) throw named;
        return named;
      },
      archived: async (txHash) => {
        asked.push(txHash);
        if (archive instanceof Error) throw archive;
        return archive;
      },
    });
  const right = transfer(depositAddress(BERTH, 7n), 50n);
  const report = await run({ ledger: 900, txHash: depositTx }, right);
  assert.ok(report.ok, report.problems.join('; '));
  assert.deepEqual(report.unexplained, []);
  assert.equal(report.beyond.length, 1);
  assert.equal(report.beyond[0]!.amount, 50n);
  assert.equal(report.beyond[0]!.archive, 'matches');
  // The receipt's transaction was read for the deposit it names, then that deposit in the archive.
  assert.deepEqual(asked, ['cc'.repeat(32), depositTx]);

  // The archive cannot say: not reachable, or the transfer was made from inside another call.
  for (const silent of [
    undefined,
    new Error('no answer'),
    { successful: true, asked: [{ does: 'call', contract: 'CROUTER', fn: 'swap', args: [] }] } as Archived,
  ]) {
    const unread = await run({ ledger: 900, txHash: depositTx }, silent);
    assert.ok(unread.ok);
    assert.equal(unread.beyond[0]!.archive, 'unread');
  }
  // The archive says something else happened: another amount, another id, another token, or it failed.
  for (const other of [
    transfer(depositAddress(BERTH, 7n), 5n),
    transfer(depositAddress(BERTH, 8n), 50n),
    transfer(depositAddress(BERTH, 7n), 50n, BERTH),
    { ...(right as object), successful: false } as Archived,
  ]) {
    const differs = await run({ ledger: 900, txHash: depositTx }, other);
    assert.equal(differs.ok, false);
    assert.equal(differs.unexplained.length, 1);
    assert.deepEqual(differs.beyond, []);
  }
  // A receipt that names a ledger the audit did read has no such excuse,
  // nor one from before the contract existed, nor one that cannot be looked up.
  assert.equal((await run({ ledger: 1100, txHash: depositTx }, right)).ok, false);
  assert.equal((await run({ ledger: 0, txHash: depositTx }, right)).ok, false);
  assert.equal((await run(undefined, right)).ok, false);
  assert.equal((await run(new Error('no answer'), right)).ok, false);
});

test('the audit catches a contract that owes more than it holds', async () => {
  const fake = new FakeBerth();
  fake.held = 10n;
  const event = transferEvent({ amount: 10n, id: 1n });
  await new Attester({ berth: asBerth(fake), fetch: fakeRpc([event], 1500).fetch }).round();
  const report = await audit({
    berth: asBerth(fake),
    fetch: fakeRpc([event], 1500).fetch,
    balanceOf: async () => 4n,
  });
  assert.equal(report.ok, false);
  assert.match(report.problems[0]!, /owes 10 .* holds only 4/);
});

test('the audit does not call a contract short over a withdrawal that lands between its two reads', async () => {
  const fake = new FakeBerth();
  const events = [transferEvent({ amount: 100n, id: 1n })];
  fake.held = 100n;
  await new Attester({ berth: asBerth(fake), fetch: fakeRpc(events, 1500).fetch }).round();
  assert.equal(fake.owed, 100n);
  // Ten are withdrawn. The balance is read after the withdrawal, from the
  // newer ledger; what is owed was read before it, from the older one. Set
  // side by side they would say: owes 100, holds 90.
  fake.liabilitiesAnswers = [{ value: 100n, ledger: 1500 }];
  fake.owed = 90n;
  fake.ledger = 1501;
  let balanceReads = 0;
  const report = await audit({
    berth: asBerth(fake),
    fetch: fakeRpc(events, 1501).fetch,
    balanceOf: async () => {
      balanceReads += 1;
      return { value: 90n, ledger: 1501 };
    },
  });
  assert.ok(report.ok, report.problems.join('; '));
  assert.deepEqual(report.books, [{ token: TOKEN, held: 90n, owed: 90n, surplus: 0n, unreported: 0n }]);
  assert.equal(balanceReads, 2, 'both sides were read again, from one ledger');
});

test('books that cannot be read from one ledger are reported as that, not as a shortfall', async () => {
  const fake = new FakeBerth();
  const events = [transferEvent({ amount: 100n, id: 1n })];
  fake.held = 100n;
  await new Attester({ berth: asBerth(fake), fetch: fakeRpc(events, 1500).fetch }).round();
  // A server that is always one ledger behind for one of the two reads.
  fake.liabilitiesAnswers = Array.from({ length: 20 }, () => ({ value: 100n, ledger: 1500 }));
  const report = await audit({
    berth: asBerth(fake),
    fetch: fakeRpc(events, 1501).fetch,
    balanceOf: async () => ({ value: 90n, ledger: 1501 }),
  });
  assert.equal(report.ok, false);
  assert.match(
    report.problems.join('; '),
    /read from different ledgers \(1500 and 1501\): run the audit again/,
  );
  assert.doesNotMatch(report.problems.join('; '), /holds only/);

  // A real shortfall, both sides from one ledger, is still called what it is.
  const short = new FakeBerth();
  short.held = 100n;
  await new Attester({ berth: asBerth(short), fetch: fakeRpc(events, 1500).fetch }).round();
  const real = await audit({
    berth: asBerth(short),
    fetch: fakeRpc(events, 1500).fetch,
    balanceOf: async () => ({ value: 90n, ledger: short.ledger }),
  });
  assert.equal(real.ok, false);
  assert.match(real.problems.join('; '), /owes 100 of .* but holds only 90/);
});

test('a receipt from a ledger the deposits were not read up to is not called unexplained', async () => {
  const fake = new FakeBerth();
  const first = transferEvent({ amount: 10n, id: 1n });
  const second = transferEvent({ amount: 20n, id: 2n, ledger: 1502 });
  fake.held = 30n;
  await new Attester({ berth: asBerth(fake), fetch: fakeRpc([first, second], 1503).fetch }).round();
  const receipts = [...fake.receipts.values()];
  assert.equal(receipts.length, 2);
  // The deposits are read up to ledger 1501. Then the second deposit lands
  // in 1502 and is credited in 1503, and the receipts are read up to there.
  const upTo1501 = fakeRpc([first], 1501);
  const upTo1503 = fakeRpc(
    [
      first,
      second,
      receiptEvent('receipt_credited', receipts[0]!, 'c1'.repeat(32), 1200),
      receiptEvent('receipt_credited', receipts[1]!, 'c2'.repeat(32), 1503),
    ],
    1503,
  );
  const asksForReceipts = xdr.ScVal.scvSymbol('receipt_credited').toXDR('base64');
  const report = await audit({
    berth: asBerth(fake),
    fetch: ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
      (String(init?.body ?? '').includes(asksForReceipts) ? upTo1503 : upTo1501).fetch(
        input,
        init,
      )) as typeof fetch,
    balanceOf: async () => fake.held,
  });
  assert.equal(report.toLedger, 1501);
  assert.deepEqual(report.unexplained, []);
  assert.ok(report.ok, report.problems.join('; '));
});

test('a false claim the admin rejected in its window no longer fails the audit', async () => {
  const fake = new FakeBerth();
  fake.held = 100n;
  const invented: Claim = {
    event: { ledger: 1100, tx_hash: Buffer.from('bb'.repeat(32), 'hex'), op_index: 0, event_index: 0 },
    token: TOKEN,
    id: 7n,
    amount: 50n,
  };
  await fake.attest(invented);
  const receipt = [...fake.receipts.values()][0]!;
  const read = () =>
    audit({
      berth: asBerth(fake),
      fetch: fakeRpc([receiptEvent('receipt_pending', receipt, 'cc'.repeat(32))], 1500).fetch,
      balanceOf: async () => fake.held,
      tokens: [TOKEN],
    });
  // While it waits it is a receipt with no deposit, and said to be one.
  assert.equal((await read()).unexplained.length, 1);
  // Rejected: the receipt is gone from the contract and the claim is marked.
  fake.receipts.clear();
  fake.liabilities = 0n;
  fake.rejected.add(claimHash(invented));
  const after = await read();
  assert.deepEqual(after.unexplained, []);
  assert.ok(after.ok, after.problems.join('; '));
});

test('a state file that is not a saved state is said to be one, not read as empty or as something else', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'berth-state-')), 'state.json');
  assert.equal(fileStore(file).load(), undefined);
  for (const text of ['{', '"x"', '[]', 'null', '']) {
    writeFileSync(file, text);
    assert.throws(() => fileStore(file).load(), /does not hold a saved state/);
  }
  writeFileSync(file, '{"cursor":"5"}');
  assert.deepEqual(fileStore(file).load(), { cursor: '5' });
});
