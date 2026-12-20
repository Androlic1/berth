import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audit } from '@berth/attester';
import {
  InvoiceStatus,
  Berth,
  depositAddress,
  nativeToken,
  parseDepositAddress,
  rpcServer,
  tokenBalance,
  type Network,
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
  transactions: { what: string; hash: string }[];
  expect: Expectation[];
}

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
 * Looks a transaction up. An RPC keeps about a week of them; Horizon keeps
 * them for as long as the network exists, so it is asked when the RPC does
 * not know the hash. Returns whether it succeeded, or undefined when
 * neither could say.
 */
async function succeeded(network: Network, hash: string): Promise<boolean | undefined> {
  try {
    const seen = await rpcServer(network).getTransaction(hash);
    if (seen.status === 'SUCCESS') return true;
    if (seen.status === 'FAILED') return false;
  } catch {
    // Asked of Horizon below.
  }
  if (!network.horizonUrl) return undefined;
  try {
    const response = await fetch(`${network.horizonUrl}/transactions/${hash}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { successful?: boolean };
    return typeof body.successful === 'boolean' ? body.successful : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks what the README says about a deployment against the network.
 * It reads only and needs no key. Each line is something a reader would
 * otherwise have to take on trust: that the code on the ledger is the code
 * in this repository, that the listed transactions exist and succeeded,
 * that the state they left is what the demo claims, and that the contract
 * holds what it owes.
 *
 * A line is `ok`, `FAIL`, or `?` when the network could not be asked or no
 * longer keeps what is needed; `?` is never counted as confirmed.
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
  const results: { result: 'ok' | 'FAIL' | '?'; what: string }[] = [];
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
      onLedger === mine
        ? `the contract on the ledger runs the code in this repository (sha256 ${brief(mine)})`
        : `the contract on the ledger runs ${brief(onLedger)}, the file in this repository is ${brief(mine)}`,
    );
  });
  await attempt('the drop contract code', async () => {
    const onLedger = await berth.dropCode();
    const mine = local('berth_drop.wasm');
    line(
      onLedger === mine && mine === record.dropCodeHash ? 'ok' : 'FAIL',
      onLedger === mine
        ? `drop addresses run the drop contract in this repository (sha256 ${brief(mine)})`
        : `drop addresses run ${onLedger ? brief(onLedger) : 'nothing'}, the file in this repository is ${brief(mine)}`,
    );
  });

  // The transactions the README lists.
  for (const { what, hash } of record.transactions) {
    const found = await succeeded(network, hash);
    line(
      found === true ? 'ok' : found === false ? 'FAIL' : '?',
      found === true
        ? `${what}: transaction ${brief(hash)} is on the ledger and succeeded`
        : found === false
          ? `${what}: transaction ${hash} failed`
          : `${what}: transaction ${hash} could not be looked up just now; ${network.explorerTx(hash)}`,
    );
  }

  // The state the demo left, which only its keys could change.
  for (const expected of record.expect) {
    await attempt(expected.says, async () => {
      if (expected.check === 'invoice') {
        const invoice = await berth.invoice(BigInt(expected.id));
        const status = invoice ? InvoiceStatus[invoice.status] : 'missing';
        line(
          status === expected.status ? 'ok' : 'FAIL',
          `invoice ${expected.label} is ${status}: ${expected.says}`,
        );
      } else if (expected.check === 'rule') {
        const rule = await berth.rule(BigInt(expected.account));
        const share = rule?.shares.find((s) => s.to === BigInt(expected.to));
        const percent = share ? share.bps / 100 : 0;
        line(
          percent === expected.percent ? 'ok' : 'FAIL',
          `account ${expected.account} gives ${percent}% of its income to account ${expected.to}: ${expected.says}`,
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
              ? `was charged ${c.show(s.charged_total, xlm)} in all and is ${s.active ? 'active' : 'ended'}`
              : 'is missing'
          }: ${expected.says}`,
        );
      } else {
        const id = BigInt(expected.id);
        const [derived, asked] = [berth.dropAddress(id), await berth.dropAddressOnLedger(id)];
        line(
          derived === asked && derived === expected.address ? 'ok' : 'FAIL',
          `the drop address worked out here is the one the contract gives (${derived.slice(0, 6)}…): ${expected.says}`,
        );
      }
    });
  }

  // Addresses are plain arithmetic; shown so a reader can see one.
  await attempt('the deposit address of account 1', async () => {
    const address = depositAddress(record.contract, 1n);
    const back = parseDepositAddress(address);
    line(
      back.contractId === record.contract && back.id === 1n ? 'ok' : 'FAIL',
      `the address of account 1 is ${address.slice(0, 10)}…${address.slice(-10)}: the contract and the id, nothing stored anywhere`,
    );
  });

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
          ? `the audit passes: ${report.deposits.length} deposits in the events the RPC still keeps, ${credited} credited exactly as paid`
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
