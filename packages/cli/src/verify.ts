import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audit } from '@berth/attester';
import {
  InvoiceStatus,
  Berth,
  invoiceLabel,
  isInvoiceId,
  contractCreatedBy,
  depositAddress,
  nativeToken,
  parseDepositAddress,
  fixedPlanRecord,
  fixedPlanTerms,
  passkeyOf,
  purseBerth,
  purseBudget,
  purseStopped,
  purseWalletOf,
  findTransaction,
  rpcServer,
  tokenBalance,
  type Asked,
} from '@berth/sdk';
import { StrKey } from '@stellar/stellar-sdk';
import { UsageError, type Context } from './context.js';

/**
 * What a run of the demo left behind, written by the demo itself: the
 * contract, the transactions it names, and facts about the state it ended
 * in that nobody without the demo's keys can change afterwards.
 */
export interface DemoRecord {
  network: string;
  contract: string;
  /** SHA-256 of the contract code that was deployed, and of the drop contract. */
  codeHash: string;
  dropCodeHash: string;
  /** The token contract the record's payments are made in; XLM when left out. */
  token?: string;
  transactions: { what: string; hash: string; does?: Does }[];
  expect: Expectation[];
}

/**
 * What a listed transaction is said to do, so that the checker can read
 * the transaction and see that it does. Without it only the transaction's
 * existence and success can be confirmed.
 */
export type Does =
  /**
   * Creates the contract from the recorded code; or, with `of`, creates that contract from the code of a
   * plan, a purse or a passkey account in this repository.
   */
  | { kind: 'deploy'; of?: string }
  /**
   * Calls this function of the contract, or of the contract `of` names: a plan that bills through it, a purse
   * that pays into it, or the token a purse is given an allowance on.
   */
  | { kind: 'call'; fn: string; of?: string }
  /** Transfers the record's token (XLM unless it names another) to the W address or the drop address of this id. */
  | { kind: 'pay'; id: string; via: 'w' | 'drop' };

/** Ids and amounts are decimal strings: JSON has no 64-bit integers. */
export type Expectation =
  | { check: 'invoice'; id: string; label: string; status: 'Paid'; says: string }
  | { check: 'rule'; account: string; to: string; percent: number; says: string }
  | {
      check: 'subscription';
      payer: string;
      number: number;
      active: boolean;
      chargedTotal: string;
      /**
       * True for a subscription that is still billed after the record was written: `chargedTotal` is
       * then the least it was charged in all, not the exact sum.
       */
      standing?: boolean;
      says: string;
    }
  | { check: 'drop'; id: string; address: string; says: string }
  /** The guardian key in place, by the hash of its public key, and the admin it left in charge. */
  | { check: 'guardian'; keyHash: string; delayLedgers: number; admin: string; says: string }
  /** An account whose owner is no wallet: a contract that runs the passkey account code and holds a passkey's key. */
  | { check: 'passkey'; account: string; owner: string; says: string }
  /** A merchant account whose owner is no key: a contract that runs the plan code, with this price written in it. */
  | {
      check: 'plan';
      account: string;
      plan: string;
      price: string;
      /** What the plan's own record counts, when the record claims it: charges undone, cancellations with a refund, all that was returned, price rises. */
      undone?: number;
      cancelled?: number;
      refunded?: string;
      priceRises?: number;
      says: string;
    }
  /**
   * A purse: a contract that runs the purse code, pays into this contract only, holds no money, and names
   * this wallet as the one that backs the account.
   */
  | {
      check: 'purse';
      purse: string;
      account: string;
      wallet: string;
      /** The wallet's budget across all its subscriptions, when the record claims one. */
      budget?: { token: string; limit: string; periodSeconds: number };
      /** Whether the wallet has stopped everything paid from it, when the record says. */
      stopped?: boolean;
      says: string;
    };

const here = dirname(fileURLToPath(import.meta.url));
/** The record of the reference deployment the README describes. */
export const REFERENCE_RECORD = join(here, '..', 'reference.json');

/**
 * What is wrong with the shape of a record, one sentence each; empty when
 * it can be checked. A record is read strictly: a field that is missing,
 * misspelt or of another kind is said, never guessed at, because a guess
 * would check something other than what the record claims.
 */
export function recordProblems(record: unknown): string[] {
  const problems: string[] = [];
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  // A value that is refused is shown as JSON, with the characters JSON leaves
  // as they are but a terminal acts on (direction marks, line separators) escaped too.
  const plain = (json: string) =>
    json.replace(
      /[\p{Cf}\p{Zl}\p{Zp}]/gu,
      (one) => `\\u${one.codePointAt(0)!.toString(16).padStart(4, '0')}`,
    );
  const shown = (value: unknown) => (value === undefined ? 'missing' : plain(JSON.stringify(value)));
  /** Checks the fields of one object and names any it does not know. */
  const fields = (
    where: string,
    value: unknown,
    known: Record<string, (v: unknown) => boolean | string>,
    optional: string[] = [],
  ): value is Record<string, unknown> => {
    if (!isObject(value)) {
      problems.push(`${where} is ${shown(value)}, not an object`);
      return false;
    }
    for (const [name, test] of Object.entries(known)) {
      if (value[name] === undefined && optional.includes(name)) continue;
      const verdict = test(value[name]);
      if (verdict !== true) {
        problems.push(
          `${where}.${name} is ${shown(value[name])}${typeof verdict === 'string' ? `, expected ${verdict}` : ''}`,
        );
      }
    }
    for (const name of Object.keys(value)) {
      if (!Object.hasOwn(known, name))
        problems.push(`${where} has ${plain(JSON.stringify(name))}, which is not a field of a record`);
    }
    return true;
  };
  // Words of the record are printed beside what was checked, so they are one
  // short line of plain text: nothing that could start a line of its own,
  // move the cursor or close the brackets they are shown in.
  const text = (v: unknown) =>
    (typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}[\]]/u.test(v)) ||
    'one line of plain text, at most 200 characters, without square brackets';
  const fnName = (v: unknown) =>
    (typeof v === 'string' && /^[a-z_][a-z0-9_]{0,31}$/.test(v)) || 'the name of a contract function';
  const hex64 = (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)) || '64 hex digits';
  const whole = (v: unknown) =>
    (typeof v === 'string' && /^(0|[1-9]\d{0,38})$/.test(v)) || 'a whole number as text';
  /** An id: a whole number that fits in 64 bits. */
  const id = (v: unknown) =>
    (whole(v) === true && BigInt(v as string) < 2n ** 64n) || 'an id as text, a whole number below 2^64';
  const accountId = (v: unknown) =>
    (id(v) === true && BigInt(v as string) > 0n && !isInvoiceId(BigInt(v as string))) ||
    'the id of an account as text';
  const invoice = (v: unknown) =>
    (id(v) === true && isInvoiceId(BigInt(v as string))) || 'the id of an invoice as text';
  const contract = (v: unknown) => (typeof v === 'string' && StrKey.isValidContract(v)) || 'a contract id';
  const oneOf =
    (...choices: unknown[]) =>
    (v: unknown) =>
      choices.includes(v) || choices.map((choice) => JSON.stringify(choice)).join(' or ');
  const any = () => true;

  if (
    !fields(
      'the record',
      record,
      {
        network: oneOf('testnet', 'mainnet'),
        contract,
        codeHash: hex64,
        dropCodeHash: hex64,
        token: contract,
        transactions: (v) => Array.isArray(v) || 'a list',
        expect: (v) => Array.isArray(v) || 'a list',
      },
      ['token'],
    )
  ) {
    return problems;
  }
  const kinds = ['deploy', 'call', 'pay'];
  for (const [index, one] of (Array.isArray(record.transactions) ? record.transactions : []).entries()) {
    const where = `transactions[${index}]`;
    if (!fields(where, one, { what: text, hash: hex64, does: any }, ['does'])) continue;
    const does = one.does;
    if (does === undefined) continue;
    const kind = isObject(does) ? does.kind : undefined;
    if (!kinds.includes(kind as string)) {
      problems.push(`${where}.does.kind is ${shown(kind)}, expected "deploy", "call" or "pay"`);
    } else if (kind === 'deploy') {
      fields(`${where}.does`, does, { kind: any, of: contract }, ['of']);
    } else if (kind === 'call') {
      fields(`${where}.does`, does, { kind: any, fn: fnName, of: contract }, ['of']);
    } else {
      fields(`${where}.does`, does, { kind: any, id, via: oneOf('w', 'drop') });
    }
  }
  const checks = ['invoice', 'rule', 'subscription', 'drop', 'guardian', 'passkey', 'plan', 'purse'];
  for (const [index, one] of (Array.isArray(record.expect) ? record.expect : []).entries()) {
    const where = `expect[${index}]`;
    const check = isObject(one) ? one.check : undefined;
    if (!checks.includes(check as string)) {
      problems.push(
        `${where}.check is ${shown(check)}, expected "invoice", "rule", "subscription", "drop", "guardian", "passkey", "plan" or "purse"`,
      );
    } else if (check === 'invoice') {
      fields(where, one, { check: any, id: invoice, label: text, status: oneOf('Paid'), says: text });
    } else if (check === 'rule') {
      fields(where, one, {
        check: any,
        account: accountId,
        to: accountId,
        percent: (v) => (typeof v === 'number' && v >= 0 && v <= 100) || 'a number from 0 to 100',
        says: text,
      });
    } else if (check === 'subscription') {
      fields(
        where,
        one,
        {
          check: any,
          payer: accountId,
          number: (v) =>
            (Number.isInteger(v) && (v as number) > 0 && (v as number) < 2 ** 32) ||
            'a whole number above zero',
          active: (v) => typeof v === 'boolean' || 'true or false',
          chargedTotal: whole,
          standing: (v) => typeof v === 'boolean' || 'true or false',
          says: text,
        },
        ['standing'],
      );
    } else if (check === 'guardian') {
      fields(where, one, {
        check: any,
        keyHash: hex64,
        delayLedgers: (v) =>
          (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 2 ** 32) ||
          'a whole number of ledgers',
        admin: (v) =>
          (typeof v === 'string' && (StrKey.isValidEd25519PublicKey(v) || StrKey.isValidContract(v))) ||
          'an address',
        says: text,
      });
    } else if (check === 'passkey') {
      fields(where, one, { check: any, account: accountId, owner: contract, says: text });
    } else if (check === 'plan') {
      const count = (v: unknown) =>
        (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 2 ** 32) || 'a whole number';
      fields(
        where,
        one,
        {
          check: any,
          account: accountId,
          plan: contract,
          price: whole,
          undone: count,
          cancelled: count,
          refunded: whole,
          priceRises: count,
          says: text,
        },
        ['undone', 'cancelled', 'refunded', 'priceRises'],
      );
    } else if (check === 'purse') {
      fields(
        where,
        one,
        {
          check: any,
          purse: contract,
          account: accountId,
          wallet: (v) => (typeof v === 'string' && StrKey.isValidEd25519PublicKey(v)) || 'a wallet address',
          budget: (v) =>
            (isObject(v) &&
              contract(v.token) === true &&
              whole(v.limit) === true &&
              Number.isInteger(v.periodSeconds) &&
              (v.periodSeconds as number) > 0 &&
              Object.keys(v).length === 3) ||
            'a token, a limit as text and a period in seconds',
          stopped: (v) => typeof v === 'boolean' || 'true or false',
          says: text,
        },
        ['budget', 'stopped'],
      );
    } else {
      fields(where, one, { check: any, id, address: contract, says: text });
    }
  }
  // A record that lists nothing claims nothing, and one that lists a thing
  // twice would have it counted twice.
  const list = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : []);
  if (list(record.transactions).length === 0) problems.push('the record lists no transactions');
  if (list(record.expect).length === 0)
    problems.push('the record says nothing about the state that was left');
  const twice = (where: string, keys: string[]) => {
    const seen = new Map<string, number>();
    for (const [index, key] of keys.entries()) {
      const first = seen.get(key);
      if (first !== undefined) problems.push(`${where}[${index}] is the same as ${where}[${first}]`);
      else seen.set(key, index);
    }
  };
  twice(
    'transactions',
    list(record.transactions).map((one) => String((one as { hash?: unknown } | null)?.hash)),
  );
  twice(
    'expect',
    list(record.expect).map((one) => {
      const { says: _says, label: _label, ...rest } = (isObject(one) ? one : {}) as Record<string, unknown>;
      return JSON.stringify(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
    }),
  );
  return problems;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const brief = (hash: string) => `${hash.slice(0, 8)}…`;

/**
 * Checks what the README says about a deployment against the network.
 * It reads only and needs no key. Each line is something a reader would
 * otherwise have to take on trust: that the code on the ledger is the code
 * in this repository, that the listed transactions exist and succeeded,
 * that the state they left is what the demo claims, and that the contract
 * holds what it owes.
 *
 * A line is `ok`, `FAIL`, or `?` when the network could not be asked or no
 * longer keeps what is needed; `?` is never counted as confirmed. A line
 * with no mark only shows something and is not counted at all.
 */
export async function verify(c: Context, file?: string): Promise<void> {
  const path = file ?? REFERENCE_RECORD;
  if (!existsSync(path)) throw new UsageError(`no record at ${path}; "berth demo" writes one`);
  // Every amount here is of XLM or another Stellar asset, which have seven decimals.
  if (c.decimals !== 7) {
    throw new UsageError(
      'verify shows amounts of Stellar assets, which have 7 decimals; leave --decimals out',
    );
  }
  let parsed: unknown;
  try {
    // Some editors put a byte order mark before the text; it is not part of the record.
    parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new UsageError(`${path} is not JSON, so it is not a record`);
  }
  // A record of another network is said first: nothing in it could be looked up here.
  const named = (parsed as { network?: unknown } | null)?.network;
  if ((named === 'testnet' || named === 'mainnet') && named !== c.network.name) {
    throw new UsageError(`the record is of ${named}; run this with --network ${named}`);
  }
  const wrong = recordProblems(parsed);
  if (wrong.length > 0) {
    // Nothing is looked up for a record that does not say clearly what it claims.
    if (c.json) {
      c.out(
        JSON.stringify(
          {
            ok: 0,
            failed: wrong.length,
            unknown: 0,
            results: wrong.map((what) => ({ result: 'FAIL', what })),
          },
          null,
          2,
        ),
      );
    } else {
      for (const what of wrong) c.out(`FAIL  ${what}`);
      c.out('');
      c.out(
        `The record cannot be checked as it is: ${wrong.length === 1 ? 'one thing is' : `${wrong.length} things are`} wrong with it. Nothing was looked up.`,
      );
    }
    process.exitCode = 2;
    return;
  }
  const record = parsed as DemoRecord;
  const network = c.network;
  const berth = new Berth({ contractId: record.contract, network });
  const xlm = nativeToken(network);
  /** What the record's payments are made in, and every token whose books are checked. */
  const paidIn = record.token ?? xlm;
  const tokens = paidIn === xlm ? [xlm] : [xlm, paidIn];
  const counts = { ok: 0, failed: 0, unknown: 0 };
  /** Words of the record shown beside a line: its name for a transaction, or its note about a state. */
  type Words = { listedAs: string } | { note: string };
  const results: { result: 'ok' | 'FAIL' | '?' | 'note'; what: string; record?: Words }[] = [];
  /**
   * One line. `what` is what was read from the network; `words` are the
   * record's own, which were not checked: in the text they follow in square
   * brackets, in JSON they are a field of their own.
   */
  const line = (result: 'ok' | 'FAIL' | '?', what: string, words?: Words) => {
    counts[result === 'ok' ? 'ok' : result === 'FAIL' ? 'failed' : 'unknown'] += 1;
    results.push(words ? { result, what, record: words } : { result, what });
    const said = !words
      ? ''
      : 'listedAs' in words
        ? ` [listed in the record as: ${words.listedAs}]`
        : ` [the record's note, not checked: ${words.note}]`;
    if (!c.json) c.out(`${result.padEnd(5)} ${what}${said}`);
  };
  /** What a thrown thing says, also when it is not an Error. */
  const reason = (error: unknown) =>
    error instanceof Error
      ? error.message
      : typeof (error as { message?: unknown } | null)?.message === 'string'
        ? (error as { message: string }).message
        : typeof error === 'string'
          ? error
          : JSON.stringify(error);
  /** Runs one check; a check that cannot reach the network is unknown, not failed. */
  const attempt = async (what: string, work: () => Promise<void>) => {
    // A public node sometimes refuses one request and serves the next. A check that
    // failed before it reported anything is tried again, twice, before it counts as unknown.
    for (let tries = 0; ; tries++) {
      const before = results.length;
      try {
        await work();
        return;
      } catch (error) {
        if (tries < 2 && results.length === before) {
          await new Promise((resolve) => setTimeout(resolve, 2000 * (tries + 1)));
          continue;
        }
        line('?', `${what}: could not be checked (${reason(error)})`);
        return;
      }
    }
  };

  if (!c.json) {
    c.out(`Checking ${record.contract} on ${network.name}. Reads only, no key.`);
    c.out('');
  }

  // The code. Hashes are worked out here, from the files and from the ledger.
  const local = (name: string) => sha256(readFileSync(join(here, '..', 'wasm', name)));
  await attempt('the contract code', async () => {
    const onLedger = sha256(await rpcServer(network).getContractWasmByContractId(record.contract));
    const mine = local('berth.wasm');
    line(
      onLedger === mine && mine === record.codeHash ? 'ok' : 'FAIL',
      onLedger !== mine
        ? `the contract on the ledger runs ${brief(onLedger)}, the file in this repository is ${brief(mine)}`
        : mine !== record.codeHash
          ? `the contract on the ledger runs the code in this repository (sha256 ${brief(mine)}), but the record names ${brief(record.codeHash)}`
          : `the contract on the ledger runs the code in this repository (sha256 ${brief(mine)})`,
    );
  });
  await attempt('the drop contract code', async () => {
    const onLedger = await berth.dropCode();
    const mine = local('berth_drop.wasm');
    line(
      onLedger === mine && mine === record.dropCodeHash ? 'ok' : 'FAIL',
      onLedger !== mine
        ? `drop addresses run ${onLedger ? brief(onLedger) : 'nothing'}, the file in this repository is ${brief(mine)}`
        : mine !== record.dropCodeHash
          ? `drop addresses run the drop contract in this repository (sha256 ${brief(mine)}), but the record names ${brief(record.dropCodeHash)}`
          : `drop addresses run the drop contract in this repository (sha256 ${brief(mine)})`,
    );
  });

  // The transactions the README lists: that each exists, succeeded, and
  // asks for what the list says it does.
  const hasAddress = (args: unknown[], address: string) =>
    args.some((arg) => (arg as { address?: unknown } | null)?.address === address);
  /** Says what is wrong with what the transaction asked for, or in words what it did. */
  const read = (does: Does, asked: Asked[]): { ok: boolean; text: string } => {
    if (does.kind === 'deploy' && does.of) {
      // A contract that stands beside this one: made from one of the other pieces of code in this repository.
      const beside = {
        purse: 'berth_purse.wasm',
        plan: 'berth_plan.wasm',
        'passkey account': 'berth_passkey.wasm',
      };
      for (const [name, file] of Object.entries(beside)) {
        const code = local(file);
        const made = asked.some(
          (one) =>
            one.does === 'create' &&
            one.wasm === code &&
            one.deployer !== undefined &&
            one.salt !== undefined &&
            contractCreatedBy(network, one.deployer, one.salt) === does.of,
        );
        if (made) {
          return {
            ok: true,
            text: `creates the ${name} ${does.of.slice(0, 6)}… from the code in this repository (sha256 ${brief(code)})`,
          };
        }
      }
      return {
        ok: false,
        text: `does not create ${does.of.slice(0, 6)}… from the code of a plan, a purse or a passkey account in this repository`,
      };
    }
    if (does.kind === 'deploy') {
      // The id of a contract follows from who deployed it and with what salt.
      const made = asked.some(
        (one) =>
          one.does === 'create' &&
          one.wasm === record.codeHash &&
          one.deployer !== undefined &&
          one.salt !== undefined &&
          contractCreatedBy(network, one.deployer, one.salt) === record.contract,
      );
      return made
        ? { ok: true, text: `creates this contract from the code ${brief(record.codeHash)}` }
        : { ok: false, text: 'does not create this contract from the recorded code' };
    }
    if (does.kind === 'call') {
      const target = does.of ?? record.contract;
      // What the other contract is follows from the record's own checks; anything else is a plan.
      const kind = !does.of
        ? ''
        : record.expect.some((one) => one.check === 'purse' && one.purse === does.of)
          ? 'the purse'
          : does.of === paidIn || does.fn === 'approve'
            ? 'the token'
            : 'the plan';
      const whose = does.of ? `${kind} ${does.of.slice(0, 6)}…` : 'this contract';
      const made = asked.some((one) => one.does === 'call' && one.contract === target && one.fn === does.fn);
      return made
        ? { ok: true, text: `calls ${does.fn} of ${whose}` }
        : { ok: false, text: `does not call ${does.fn} of ${whose}` };
    }
    const id = BigInt(does.id);
    const to = does.via === 'w' ? depositAddress(record.contract, id) : berth.dropAddress(id);
    const paid = asked.find(
      (one) =>
        one.does === 'call' && one.contract === paidIn && one.fn === 'transfer' && hasAddress(one.args, to),
    );
    const where = does.via === 'w' ? 'the W address' : 'the drop address';
    const whose = `${where} this contract gives ${c.describeId(id)}`;
    if (!paid || paid.does !== 'call')
      return { ok: false, text: `does not transfer ${c.tokenName(paidIn)} to ${whose}` };
    // The amount is read from the transfer itself, so the line says what was sent.
    const units = paid.args
      .map((arg) => (arg as { i128?: unknown } | null)?.i128)
      .find((value): value is string => typeof value === 'string' && /^\d+$/.test(value));
    return {
      ok: true,
      text: `transfers ${units === undefined ? c.tokenName(paidIn) : c.show(BigInt(units), paidIn)} to ${whose} (${to.slice(0, 6)}…)`,
    };
  };
  // What the record calls a transaction is the record's wording. It is shown
  // as that, after what was read from the transaction itself.
  for (const { what, hash, does } of record.transactions) {
    const words = { listedAs: what };
    await attempt(`transaction ${hash}`, async () => {
      const found = await findTransaction(network, hash);
      if (found === 'absent') {
        // Testnet keeps every transaction until it is reset, so one that both
        // servers lack was never made. Elsewhere a server may have dropped it.
        line(
          network.name === 'testnet' ? 'FAIL' : '?',
          `transaction ${hash}: neither the RPC server nor Horizon has it`,
          words,
        );
      } else if (!found) {
        line('?', `transaction ${hash} could not be looked up just now; ${network.explorerTx(hash)}`, words);
      } else if (!found.successful) {
        line('FAIL', `transaction ${hash} failed`, words);
      } else if (!does) {
        line(
          'ok',
          `transaction ${brief(hash)} is on the ledger and succeeded; what it does was not read`,
          words,
        );
      } else {
        const said = read(does, found.asked);
        line(
          said.ok ? 'ok' : 'FAIL',
          said.ok
            ? `transaction ${brief(hash)} succeeded and ${said.text}`
            : `transaction ${hash} succeeded but ${said.text}`,
          words,
        );
      }
    });
  }

  // The state the demo left, which only its keys could change. What the
  // record says about how a state came about cannot be read back from it and
  // is shown apart from what was checked.
  for (const expected of record.expect) {
    // Named by what is looked up, never by the record's own words.
    const subject =
      expected.check === 'invoice'
        ? `invoice ${invoiceLabel(BigInt(expected.id))}`
        : expected.check === 'rule'
          ? `the rule of account ${expected.account}`
          : expected.check === 'subscription'
            ? `subscription ${expected.payer}/${expected.number}`
            : expected.check === 'guardian'
              ? 'the guardian key'
              : expected.check === 'passkey' || expected.check === 'plan'
                ? `the owner of account ${expected.account}`
                : expected.check === 'purse'
                  ? `the purse ${expected.purse.slice(0, 6)}…`
                  : `the drop address of ${c.describeId(BigInt(expected.id))}`;
    await attempt(subject, async () => {
      if (expected.check === 'invoice') {
        // The label follows from the id; a record that gives another is wrong about it.
        const label = invoiceLabel(BigInt(expected.id));
        const invoice = await berth.invoice(BigInt(expected.id));
        const status = invoice ? InvoiceStatus[invoice.status] : 'missing';
        line(
          status === expected.status && label === expected.label ? 'ok' : 'FAIL',
          `invoice ${label} is ${status}` +
            (label === expected.label ? '' : `, and the record calls it ${expected.label}, which it is not`) +
            (status === expected.status ? '' : `, where the record says ${expected.status}`),
          { note: expected.says },
        );
      } else if (expected.check === 'rule') {
        const rule = await berth.rule(BigInt(expected.account));
        const share = rule?.shares.find((s) => s.to === BigInt(expected.to));
        const percent = share ? share.bps / 100 : 0;
        // "0%" would read as a rule that was looked at; with none, that is said.
        line(
          share !== undefined && percent === expected.percent ? 'ok' : 'FAIL',
          (share
            ? `account ${expected.account} gives ${percent}% of its income to account ${expected.to}`
            : rule
              ? `the rule of account ${expected.account} gives nothing to account ${expected.to}`
              : `account ${expected.account} has no rule`) +
            (share !== undefined && percent === expected.percent
              ? ''
              : `, where the record says ${expected.percent}%`),
          { note: expected.says },
        );
      } else if (expected.check === 'subscription') {
        const s = await berth.subscription(BigInt(expected.payer), expected.number);
        const least = BigInt(expected.chargedTotal);
        const same =
          s !== undefined &&
          s.active === expected.active &&
          (expected.standing ? s.charged_total >= least : s.charged_total === least);
        line(
          same ? 'ok' : 'FAIL',
          `subscription ${expected.payer}/${expected.number} ${
            s
              ? `was charged ${c.show(s.charged_total, s.token)} in all and is ${s.active ? 'active' : 'ended'}`
              : 'is missing'
          }${
            same
              ? expected.standing
                ? `; it is still billed, and the record names ${c.show(least, s?.token ?? xlm)} as the least`
                : ''
              : `, where the record says ${expected.standing ? 'at least ' : ''}${c.show(least, s?.token ?? xlm)} and ${expected.active ? 'active' : 'ended'}`
          }`,
          { note: expected.says },
        );
      } else if (expected.check === 'guardian') {
        const [state, admin] = [await berth.guardian(), await berth.admin()];
        const key = state?.keyHash === expected.keyHash && state.delayLedgers === expected.delayLedgers;
        line(
          key && admin === expected.admin ? 'ok' : 'FAIL',
          (state
            ? `the guardian key is ${brief(state.keyHash)} with a delay of ${state.delayLedgers} ledgers`
            : 'the contract has no guardian key') +
            (key
              ? ''
              : `, where the record says ${brief(expected.keyHash)} and ${expected.delayLedgers} ledgers`) +
            `, and the admin is ${admin.slice(0, 6)}…` +
            (admin === expected.admin ? '' : ', where the record names another'),
          { note: expected.says },
        );
      } else if (expected.check === 'plan') {
        const owner = (await berth.account(BigInt(expected.account)))?.owner;
        const isContract = owner !== undefined && StrKey.isValidContract(owner);
        const runs = isContract
          ? sha256(await rpcServer(network).getContractWasmByContractId(owner))
          : undefined;
        const mine = local('berth_plan.wasm');
        const terms = isContract && runs === mine ? await fixedPlanTerms(network, owner) : undefined;
        const counted = terms !== undefined ? await fixedPlanRecord(network, owner!) : undefined;
        const claims: [string, unknown, unknown][] = [
          ['charges undone', expected.undone, counted?.undone],
          ['cancellations with a refund', expected.cancelled, counted?.cancelled],
          ['returned to subscribers', expected.refunded, counted?.refunded.toString()],
          ['price rises', expected.priceRises, counted?.priceRises],
        ];
        const wrong = claims.filter(([, said, found]) => said !== undefined && said !== found);
        const told = claims
          .filter(([, said]) => said !== undefined)
          .map(([what, said]) => `${said} ${what}`)
          .join(', ');
        const bound =
          terms !== undefined &&
          terms.berth === record.contract &&
          terms.account === BigInt(expected.account) &&
          terms.price === BigInt(expected.price);
        line(
          owner === expected.plan && runs === mine && bound && wrong.length === 0 ? 'ok' : 'FAIL',
          owner === undefined
            ? `account ${expected.account} is missing`
            : owner !== expected.plan
              ? `account ${expected.account} is owned by ${owner.slice(0, 6)}…, where the record names another`
              : runs !== mine
                ? `the owner of account ${expected.account} runs ${runs ? brief(runs) : 'no code'}, the plan in this repository is ${brief(mine)}`
                : !bound
                  ? `the plan that owns account ${expected.account} names another contract, account or price than the record`
                  : wrong.length > 0
                    ? `the plan that owns account ${expected.account} counts ${wrong.map(([what, said, found]) => `${found} ${what}, where the record says ${said}`).join('; ')}`
                    : `merchant account ${expected.account} is owned by no key: its owner ${owner.slice(0, 6)}… runs the plan in this repository (sha256 ${brief(mine)}), bills through this contract and has the recorded price written in it${told ? `; the plan’s own record counts ${told}` : ''}`,
          { note: expected.says },
        );
      } else if (expected.check === 'purse') {
        const mine = local('berth_purse.wasm');
        const runs = sha256(await rpcServer(network).getContractWasmByContractId(expected.purse));
        const [paysInto, wallet, owner, held] =
          runs === mine
            ? await Promise.all([
                purseBerth(network, expected.purse),
                purseWalletOf(network, expected.purse, BigInt(expected.account)),
                berth.account(BigInt(expected.account)).then((account) => account?.owner),
                Promise.all(
                  [...new Set([...tokens, ...(expected.budget ? [expected.budget.token] : [])])].map(
                    (token) => tokenBalance(network, token, expected.purse),
                  ),
                ),
              ])
            : [undefined, undefined, undefined, []];
        const empty = held.every((amount) => amount === 0n);
        const backed = wallet === expected.wallet && owner === expected.wallet;
        const budget =
          runs === mine && expected.budget
            ? await purseBudget(network, {
                purse: expected.purse,
                wallet: expected.wallet,
                token: expected.budget.token,
              })
            : undefined;
        const budgetAsSaid =
          expected.budget === undefined ||
          (budget !== undefined &&
            budget.limit === BigInt(expected.budget.limit) &&
            budget.periodSeconds === expected.budget.periodSeconds);
        const stopped =
          runs === mine && expected.stopped !== undefined
            ? await purseStopped(network, expected.purse, expected.wallet)
            : undefined;
        const switchAsSaid = expected.stopped === undefined || stopped === expected.stopped;
        const more =
          (expected.budget
            ? `; the wallet’s budget for all its subscriptions together is ${c.show(BigInt(expected.budget.limit), expected.budget.token)} every ${expected.budget.periodSeconds} seconds`
            : '') +
          (expected.stopped === undefined
            ? ''
            : expected.stopped
              ? '; the wallet has stopped everything paid from it'
              : '; the wallet has not stopped it');
        const short = expected.purse.slice(0, 6);
        line(
          runs === mine && paysInto === record.contract && backed && empty && budgetAsSaid && switchAsSaid
            ? 'ok'
            : 'FAIL',
          runs !== mine
            ? `the contract ${short}… runs ${brief(runs)}, the purse in this repository is ${brief(mine)}`
            : paysInto !== record.contract
              ? `the purse ${short}… pays into another contract than this one`
              : !empty
                ? `the purse ${short}… holds money, which it should only ever do inside a call`
                : backed && !budgetAsSaid
                  ? `the purse ${short}… holds ${budget ? `a budget of ${budget.limit} every ${budget.periodSeconds} seconds` : 'no budget'} for the wallet, where the record says another`
                  : backed && !switchAsSaid
                    ? `the purse ${short}… says the wallet ${stopped ? 'has' : 'has not'} stopped, where the record says otherwise`
                    : backed
                      ? `the purse ${short}… runs the purse in this repository (sha256 ${brief(mine)}), pays into this contract only, holds nothing, and names the owner of account ${expected.account} as the wallet that backs it${more}`
                      : `the purse ${short}… names ${wallet ? `${wallet.slice(0, 6)}…` : 'no wallet'} for account ${expected.account}, where the record names another, or that wallet no longer owns the account`,
          { note: expected.says },
        );
      } else if (expected.check === 'passkey') {
        const owner = (await berth.account(BigInt(expected.account)))?.owner;
        const isContract = owner !== undefined && StrKey.isValidContract(owner);
        const runs = isContract
          ? sha256(await rpcServer(network).getContractWasmByContractId(owner))
          : undefined;
        const mine = local('berth_passkey.wasm');
        const key = isContract ? await passkeyOf(network, owner) : undefined;
        const holdsKey = key?.length === 65 && key[0] === 4;
        line(
          owner === expected.owner && runs === mine && holdsKey ? 'ok' : 'FAIL',
          owner === undefined
            ? `account ${expected.account} is missing`
            : owner !== expected.owner
              ? `account ${expected.account} is owned by ${owner.slice(0, 6)}…, where the record names another`
              : runs !== mine
                ? `the owner of account ${expected.account} runs ${runs ? brief(runs) : 'no code'}, the passkey account in this repository is ${brief(mine)}`
                : holdsKey
                  ? `account ${expected.account} is owned by no wallet: its owner ${owner.slice(0, 6)}… runs the passkey account in this repository (sha256 ${brief(mine)}) and holds a P-256 key`
                  : `the owner of account ${expected.account} runs the passkey account but holds no P-256 key`,
          { note: expected.says },
        );
      } else {
        const id = BigInt(expected.id);
        const [derived, asked] = [berth.dropAddress(id), await berth.dropAddressOnLedger(id)];
        line(
          derived === asked && derived === expected.address ? 'ok' : 'FAIL',
          derived !== asked
            ? `the drop address of ${c.describeId(id)} worked out here (${derived.slice(0, 6)}…) is not the one the contract gives`
            : derived !== expected.address
              ? `the drop address of ${c.describeId(id)} is ${derived.slice(0, 6)}…, where the record gives another`
              : `the drop address of ${c.describeId(id)} worked out here is the one the contract gives (${derived.slice(0, 6)}…)`,
          { note: expected.says },
        );
      }
    });
  }

  // Addresses are plain arithmetic, so there is nothing on the network to
  // confirm; one is shown so a reader can see it. It is not counted.
  const sample = depositAddress(record.contract, 1n);
  const back = parseDepositAddress(sample);
  if (back.contractId !== record.contract || back.id !== 1n) {
    line('FAIL', `the address of account 1, ${sample}, does not read back as this contract and that id`);
  } else {
    results.push({
      result: 'note',
      what: `the address of account 1 is ${sample}: the contract and the id, nothing stored anywhere`,
    });
    if (!c.json) {
      c.out(
        `      the address of account 1 is ${sample.slice(0, 10)}…${sample.slice(-10)}: the contract and the id, nothing stored anywhere`,
      );
    }
  }

  // What it holds against what it owes.
  await attempt('the books', async () => {
    const each = await Promise.all(
      tokens.map(async (token) => ({
        token,
        held: await tokenBalance(network, token, record.contract),
        owed: await berth.liabilities(token),
      })),
    );
    for (const { token, held, owed } of each) {
      line(
        held >= owed ? 'ok' : 'FAIL',
        `the contract holds ${c.show(held, token)} and owes ${c.show(owed, token)}`,
      );
    }
  });
  await attempt('the audit', async () => {
    const report = await audit({ berth, tokens });
    const credited = report.deposits.filter((d) => d.verdict === 'credited').length;
    line(
      report.ok ? 'ok' : 'FAIL',
      report.ok
        ? report.deposits.length > 0
          ? `the audit passes: ${report.deposits.length} deposits in the events the RPC still keeps, ${credited} credited exactly as paid` +
            (report.beyond.length > 0
              ? `; ${report.beyond.length} receipt(s) are for deposits older than those events, ` +
                `${report.beyond.filter((one) => one.archive === 'matches').length} of them found in the ledger's archive and matching`
              : '')
          : 'the audit passes. The RPC keeps about a week of events and this deployment is older, so no single deposit could be compared; the totals still balance'
        : `the audit found: ${report.problems.join('; ')}`,
    );
  });

  if (c.json) {
    c.out(JSON.stringify({ contract: record.contract, ...counts, results }, null, 2));
  } else {
    c.out('');
    c.out(
      `${counts.ok} confirmed, ${counts.failed} failed, ${counts.unknown} could not be checked` +
        (counts.failed === 0 && counts.unknown === 0 ? '. Everything listed holds.' : ''),
    );
  }
  if (counts.failed > 0) process.exitCode = 2;
  else if (counts.unknown > 0) process.exitCode = 3;
}
