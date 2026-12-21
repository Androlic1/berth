import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audit } from '@berth/attester';
import {
  InvoiceStatus,
  Berth,
  contractCreatedBy,
  depositAddress,
  nativeToken,
  parseDepositAddress,
  findTransaction,
  rpcServer,
  tokenBalance,
  type Asked,
} from '@berth/sdk';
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
  transactions: { what: string; hash: string; does?: Does }[];
  expect: Expectation[];
}

/**
 * What a listed transaction is said to do, so that the checker can read
 * the transaction and see that it does. Without it only the transaction's
 * existence and success can be confirmed.
 */
export type Does =
  /** Creates the contract from the recorded code. */
  | { kind: 'deploy' }
  /** Calls this function of the contract. */
  | { kind: 'call'; fn: string }
  /** Transfers XLM to the W address or the drop address of this id. */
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
      says: string;
    }
  | { check: 'drop'; id: string; address: string; says: string };

const here = dirname(fileURLToPath(import.meta.url));
/** The record of the reference deployment the README describes. */
export const REFERENCE_RECORD = join(here, '..', 'reference.json');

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
  const record = JSON.parse(readFileSync(path, 'utf8')) as DemoRecord;
  if (record.network !== c.network.name) {
    throw new UsageError(`the record is of ${record.network}; run this with --network ${record.network}`);
  }
  const network = c.network;
  const berth = new Berth({ contractId: record.contract, network });
  const xlm = nativeToken(network);
  const counts = { ok: 0, failed: 0, unknown: 0 };
  const results: { result: 'ok' | 'FAIL' | '?' | 'note'; what: string }[] = [];
  const line = (result: 'ok' | 'FAIL' | '?', what: string) => {
    counts[result === 'ok' ? 'ok' : result === 'FAIL' ? 'failed' : 'unknown'] += 1;
    results.push({ result, what });
    if (!c.json) c.out(`${result.padEnd(5)} ${what}`);
  };
  /** Runs one check; a check that cannot reach the network is unknown, not failed. */
  const attempt = async (what: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      line('?', `${what}: could not be checked (${error instanceof Error ? error.message : String(error)})`);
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
      const made = asked.some(
        (one) => one.does === 'call' && one.contract === record.contract && one.fn === does.fn,
      );
      return made
        ? { ok: true, text: `calls ${does.fn} of this contract` }
        : { ok: false, text: `does not call ${does.fn} of this contract` };
    }
    const id = BigInt(does.id);
    const to = does.via === 'w' ? depositAddress(record.contract, id) : berth.dropAddress(id);
    const paid = asked.some(
      (one) =>
        one.does === 'call' && one.contract === xlm && one.fn === 'transfer' && hasAddress(one.args, to),
    );
    const where = does.via === 'w' ? 'the W address' : 'the drop address';
    return paid
      ? { ok: true, text: `transfers XLM to ${where} this contract gives that id (${to.slice(0, 6)}…)` }
      : { ok: false, text: `does not transfer XLM to ${where} this contract gives that id` };
  };
  for (const { what, hash, does } of record.transactions) {
    const found = await findTransaction(network, hash);
    if (found === 'absent') {
      line(
        'FAIL',
        `${what}: there is no transaction ${hash}: the RPC server and Horizon both answer that they have none`,
      );
    } else if (!found) {
      line('?', `${what}: transaction ${hash} could not be looked up just now; ${network.explorerTx(hash)}`);
    } else if (!found.successful) {
      line('FAIL', `${what}: transaction ${hash} failed`);
    } else if (!does) {
      line('ok', `${what}: transaction ${brief(hash)} is on the ledger and succeeded`);
    } else {
      const said = read(does, found.asked);
      line(
        said.ok ? 'ok' : 'FAIL',
        said.ok
          ? `${what}: transaction ${brief(hash)} succeeded and ${said.text}`
          : `${what}: transaction ${hash} succeeded but ${said.text}`,
      );
    }
  }

  // A record may say more about a state than can be read back from it, such
  // as how it came about. That is shown apart from what was checked.
  const noted = (says: string) => ` [the record's note, not checked: ${says}]`;
  // The state the demo left, which only its keys could change.
  for (const expected of record.expect) {
    await attempt(expected.says, async () => {
      if (expected.check === 'invoice') {
        const invoice = await berth.invoice(BigInt(expected.id));
        const status = invoice ? InvoiceStatus[invoice.status] : 'missing';
        line(
          status === expected.status ? 'ok' : 'FAIL',
          `invoice ${expected.label} is ${status}${noted(expected.says)}`,
        );
      } else if (expected.check === 'rule') {
        const rule = await berth.rule(BigInt(expected.account));
        const share = rule?.shares.find((s) => s.to === BigInt(expected.to));
        const percent = share ? share.bps / 100 : 0;
        line(
          percent === expected.percent ? 'ok' : 'FAIL',
          `account ${expected.account} gives ${percent}% of its income to account ${expected.to}${noted(expected.says)}`,
        );
      } else if (expected.check === 'subscription') {
        const s = await berth.subscription(BigInt(expected.payer), expected.number);
        const same =
          s !== undefined &&
          s.active === expected.active &&
          s.charged_total === BigInt(expected.chargedTotal);
        line(
          same ? 'ok' : 'FAIL',
          `subscription ${expected.payer}/${expected.number} ${
            s
              ? `was charged ${c.show(s.charged_total, s.token)} in all and is ${s.active ? 'active' : 'ended'}`
              : 'is missing'
          }${noted(expected.says)}`,
        );
      } else {
        const id = BigInt(expected.id);
        const [derived, asked] = [berth.dropAddress(id), await berth.dropAddressOnLedger(id)];
        line(
          derived === asked && derived === expected.address ? 'ok' : 'FAIL',
          `the drop address worked out here is the one the contract gives (${derived.slice(0, 6)}…)${noted(expected.says)}`,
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
    const [held, owed] = await Promise.all([
      tokenBalance(network, xlm, record.contract),
      berth.liabilities(xlm),
    ]);
    line(
      held >= owed ? 'ok' : 'FAIL',
      `the contract holds ${c.show(held, xlm)} and owes ${c.show(owed, xlm)}`,
    );
  });
  await attempt('the audit', async () => {
    const report = await audit({ berth, tokens: [xlm] });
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
