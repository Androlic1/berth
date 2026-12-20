import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Account, Keypair, SorobanDataBuilder, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import { Berth, BerthError, TESTNET, buildCall, type OwnerCall } from '../src/index.js';
import { BERTH, TOKEN } from './fixtures.js';

const from = Keypair.random().publicKey();

/** Puts a fake server under the SDK for one test. Returns what was simulated and a way back. */
function serverThat(answer: {
  account?: () => Promise<Account>;
  simulate?: (tx: unknown) => Promise<unknown>;
}) {
  const proto = rpc.Server.prototype as unknown as Record<string, unknown>;
  const real = { account: proto.getAccount, simulate: proto.simulateTransaction };
  const simulated: { toXDR(): string }[] = [];
  proto.getAccount = answer.account ?? (async (address: string) => new Account(address, '41'));
  proto.simulateTransaction = async (tx: { toXDR(): string }) => {
    simulated.push(tx);
    return answer.simulate ? answer.simulate(tx) : ok();
  };
  return {
    simulated,
    back: () => {
      proto.getAccount = real.account;
      proto.simulateTransaction = real.simulate;
    },
  };
}

const ok = () => ({
  _parsed: true,
  id: '1',
  latestLedger: 100,
  events: [],
  transactionData: new SorobanDataBuilder(),
  minResourceFee: '5000',
  result: { auth: [], retval: xdr.ScVal.scvVoid() },
});

const refusal = (error: string) => ({ _parsed: true, id: '1', latestLedger: 100, events: [], error });

const options = { network: TESTNET, contractId: BERTH, from };

/** The one contract call inside a built transaction. */
function callIn(built: string) {
  const tx = TransactionBuilder.fromXDR(built, TESTNET.networkPassphrase) as unknown as {
    source: string;
    sequence: string;
    timeBounds?: { maxTime: string };
    operations: { type: string; func: unknown }[];
  };
  // The decoded call, in the shape this SDK prints it.
  const invoke = (
    JSON.parse(
      JSON.stringify(tx.operations[0]!.func, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ) as {
      invoke_contract: { contract_address: string; function_name: string; args: unknown[] };
    }
  ).invoke_contract;
  return {
    tx,
    contract: invoke.contract_address,
    name: invoke.function_name,
    args: invoke.args.length,
    operations: tx.operations.length,
  };
}

test('every call an owner makes is built for the signing address, with its own function', async () => {
  const server = serverThat({});
  try {
    const calls: [OwnerCall, string, number][] = [
      [{ call: 'open_account' }, 'open_account', 1],
      [{ call: 'deposit', to: 3n, token: TOKEN, amount: 10n }, 'deposit', 4],
      [
        { call: 'subscribe', payer: 3n, merchant: 1n, token: TOKEN, limit: 10n, periodSeconds: 60 },
        'subscribe',
        2,
      ],
      [{ call: 'cancel_subscription', payer: 3n, number: 1 }, 'cancel_subscription', 3],
      [{ call: 'withdraw', id: 3n, token: TOKEN, to: from, amount: 10n }, 'withdraw', 4],
    ];
    for (const [call, name, args] of calls) {
      const built = callIn(await buildCall(options, call));
      assert.equal(built.name, name);
      assert.equal(built.contract, BERTH);
      assert.equal(built.args, args);
      assert.equal(built.operations, 1);
      assert.equal(built.tx.source, from);
      // The sequence number after the one the account has now.
      assert.equal(built.tx.sequence, '42');
    }
  } finally {
    server.back();
  }
});

test('a built call is good for as long as the signer was given, and no longer', async () => {
  const server = serverThat({});
  try {
    const now = Math.floor(Date.now() / 1000);
    const short = callIn(await buildCall(options, { call: 'open_account' }));
    const long = callIn(await buildCall({ ...options, validFor: 330 }, { call: 'open_account' }));
    const left = (built: typeof short) => Number(built.tx.timeBounds!.maxTime) - now;
    assert.ok(left(short) >= 118 && left(short) <= 122, `two minutes unless given: ${left(short)}`);
    assert.ok(left(long) >= 328 && left(long) <= 332, `as given: ${left(long)}`);
  } finally {
    server.back();
  }
});

test('a call the contract would refuse fails with the contract’s error before a wallet is asked', async () => {
  const server = serverThat({ simulate: async () => refusal('HostError: Error(Contract, #4)\n\nEvent log') });
  try {
    await assert.rejects(
      buildCall(options, {
        call: 'subscribe',
        payer: 3n,
        merchant: 9n,
        token: TOKEN,
        limit: 1n,
        periodSeconds: 60,
      }),
      (error: unknown) => error instanceof BerthError && error.errorName === 'AccountNotFound',
    );
  } finally {
    server.back();
  }
});

test('a deposit the token refuses says why in words', async () => {
  const deposit: OwnerCall = { call: 'deposit', to: 3n, token: TOKEN, amount: 10n };
  let server = serverThat({ simulate: async () => refusal('HostError: Error(Contract, #10)') });
  try {
    await assert.rejects(buildCall(options, deposit), /does not hold enough of this token/);
  } finally {
    server.back();
  }
  server = serverThat({ simulate: async () => refusal('HostError: Error(Contract, #13)') });
  try {
    await assert.rejects(buildCall(options, deposit), /no trustline/);
  } finally {
    server.back();
  }
  // The same numbers mean something else in a call that moves no token from a wallet.
  server = serverThat({ simulate: async () => refusal('HostError: Error(Contract, #10)') });
  try {
    await assert.rejects(
      buildCall(options, { call: 'cancel_subscription', payer: 3n, number: 1 }),
      (error: unknown) => error instanceof BerthError && error.code === 10,
    );
  } finally {
    server.back();
  }
});

test('a call signed by somebody who is not the owner is refused in words', async () => {
  const server = serverThat({
    simulate: async () => refusal('HostError: Error(Auth, InvalidAction)\n\nEvent log (newest first)'),
  });
  try {
    await assert.rejects(
      buildCall(options, { call: 'withdraw', id: 3n, token: TOKEN, to: from, amount: 1n }),
      /only the owner of the account can make it/,
    );
  } finally {
    server.back();
  }
});

test('an address that never held XLM is named as the problem', async () => {
  const server = serverThat({
    account: async () => {
      throw new Error(`Account not found: ${from}`);
    },
  });
  try {
    await assert.rejects(buildCall(options, { call: 'open_account' }), /has never held XLM/);
    assert.equal(server.simulated.length, 0);
  } finally {
    server.back();
  }
});

test('a dropped connection while building is tried again, since nothing was sent', async () => {
  let failures = 2;
  const server = serverThat({
    simulate: async () => {
      if (failures-- > 0) throw new Error('fetch failed');
      return ok();
    },
  });
  try {
    const built = callIn(await buildCall(options, { call: 'open_account' }));
    assert.equal(built.name, 'open_account');
    assert.equal(server.simulated.length, 3);
  } finally {
    server.back();
  }
});

test('a connection that stays down ends with its error, not a hang', async () => {
  const server = serverThat({
    simulate: async () => {
      throw new Error('fetch failed');
    },
  });
  try {
    await assert.rejects(buildCall(options, { call: 'open_account' }), /fetch failed/);
    assert.equal(server.simulated.length, 3);
  } finally {
    server.back();
  }
});

test('an archived entry is reported, not built into a call that would fail', async () => {
  const server = serverThat({
    simulate: async () => ({
      ...ok(),
      restorePreamble: { minResourceFee: '100', transactionData: new SorobanDataBuilder() },
    }),
  });
  try {
    await assert.rejects(buildCall(options, { call: 'open_account' }), /archived/);
  } finally {
    server.back();
  }
});

/** A Berth whose account reads come from a list of owners; account `i + 1` is owned by `owners[i]`. */
function berthWith(owners: string[]) {
  const berth = new Berth({ contractId: BERTH, network: TESTNET });
  const client = (berth as unknown as { client: Record<string, unknown> }).client;
  const reads: bigint[] = [];
  client.account_count = async () => ({ result: BigInt(owners.length), simulation: { latestLedger: 1 } });
  client.account = async ({ id }: { id: bigint }) => {
    reads.push(id);
    const owner = owners[Number(id) - 1];
    return {
      result: owner ? { owner, created_ledger: 1, handovers: 0 } : undefined,
      simulation: { latestLedger: 1 },
    };
  };
  return { berth, reads };
}

test('the accounts of an owner are found newest first', async () => {
  const other = Keypair.random().publicKey();
  const owners = Array.from({ length: 47 }, (_, i) => (i === 4 || i === 30 || i === 46 ? from : other));
  const { berth, reads } = berthWith(owners);
  assert.deepEqual(await berth.accountsOf(from), [47n, 31n, 5n]);
  assert.equal(reads.length, 47);
  assert.ok(!reads.includes(0n), 'the house account is not an owner’s account');
});

test('only the newest accounts are read when there are many', async () => {
  const other = Keypair.random().publicKey();
  const owners = Array.from({ length: 100 }, (_, i) => (i === 10 || i === 95 ? from : other));
  const { berth, reads } = berthWith(owners);
  assert.deepEqual(await berth.accountsOf(from, 30), [96n]);
  assert.equal(reads.length, 30);
  assert.equal(
    reads.reduce((least, id) => (id < least ? id : least)),
    71n,
  );
});

test('a contract with no accounts has none to find', async () => {
  const { berth, reads } = berthWith([]);
  assert.deepEqual(await berth.accountsOf(from), []);
  assert.equal(reads.length, 0);
});
