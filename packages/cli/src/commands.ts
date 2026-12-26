import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Attester,
  Biller,
  DEFAULT_TYPES,
  EVENT_TYPES,
  Notifier,
  PlanBiller,
  audit,
  planLedger,
} from '@berth/attester';
import { fileStore } from '@berth/attester/file';
import {
  InvoiceStatus,
  ReceiptStatus,
  GuardianAction,
  MAX_RECOVERY_DELAY,
  claimHash,
  codeExists,
  deployBerth,
  depositAddress,
  depositNamedBy,
  dropAddress,
  enableDrops,
  fundWithFriendbot,
  guardianKeyHash,
  guardianMessage,
  isDepositAddress,
  invoiceLabel,
  isInvoiceId,
  latestLedger,
  parseDepositAddress,
  payToAddress,
  readTransaction,
  recoverPayload,
  scanContractEvents,
  scanDeposits,
  setGuardianPayload,
  decodeGuardianProof,
  encodeGuardianProof,
  guardianProof,
  type GuardianProof,
  toClaim,
  toEventRef,
  tokenBalance,
  uploadWasm,
  upgradePayload,
  type Deposit,
  type EventRef,
  type Plan,
  billFixedPlan,
  cancelFixedPlan,
  deployFixedPlan,
  payOutFixedPlan,
  clearPurseBudget,
  fixedPlanFree,
  fixedPlanHeld,
  fixedPlanRecord,
  fixedPlanRefundNow,
  fixedPlanTerms,
  purseAccountsOf,
  purseBerth,
  purseBudget,
  purseStopped,
  resumePurse,
  setPurseBudget,
  stopPurse,
} from '@berth/sdk';
import { StrKey } from '@stellar/stellar-sdk';
import { Context, UsageError, str, type Flags } from './context.js';
import { demo } from './demo.js';
import { verify } from './verify.js';

const HELP = `berth - deposit addresses, pooled balances and invoices on Stellar

Usage: berth <command> [arguments] [flags]

Setup
  key new <name>                 create a key in .berth/keys and fund it on testnet
  key show <name>                print a key's public address
  deploy                         deploy a new Berth and remember it
      --as <key>                 pays and becomes admin
      --attester <key|G...>      may be repeated, defaults to the admin
      --threshold <n>            attesters that must agree, default 1
      --maturity <ledgers>       challenge window, default 0
      --fee-bps <n>              fee on settled invoices, default 0
      --closed                   only the admin opens accounts
      --no-drops                 leave drop addresses off
  drops on                       turn drop addresses on later, signed by the admin
  use <C...>                     work with an existing deployment
  info                           settings, attesters and totals

Accounts
  account open [--owner <addr>]  open an account, prints its id and address
  account show <id>              owner and balance
  address <id>                   the deposit address of an account or invoice, and its drop address
  collect <id>                   credit what was sent to the drop address; no attester, anyone may
  decode <W...>                  the contract and id inside a deposit address
  balance <id>                   balance of an account
  withdraw <id> <amount> --to <addr>
  transfer <from-id> <to-id> <amount>
  approve <id> <spender> <amount> [--ledgers <n>]
  transfer-from <from-id> <to-id> <amount>

Paying in
  pay <address> <amount>         plain token transfer, as any wallet does it
  deposit <id> <amount>          pay through the contract, credited at once

Invoices
  invoice create --merchant <id> --amount <x> [--expires-in <seconds>] [--memo <text>]
      --exact                    keep only what was asked: overpayments and late
                                 payments go straight back to their sender
  invoice show <invoice>
  invoice cancel <invoice>
  invoice refund <invoice> <amount> --to <addr>
  invoice sweep <invoice>

Rules for incoming money
  rule set <id> [--share <id>:<percent>]... [--forward <addr>]
                                 split every incoming amount between accounts,
                                 send what is left out of the contract, or both
  rule show <id>
  rule clear <id>

Subscriptions
  subscribe <payer-id> --merchant <id> --limit <x> --every <period>
      [--max-total <x>] [--expires-in <seconds>]
                                 the payer lets the merchant take at most <x>
                                 per period; a period is 3600, 12h, 30d, 2w...
  subscriptions <payer-id>       what the account has agreed to
  subscription show <payer-id> <number>
  subscription cancel <payer-id> <number>      payer or merchant
  charge <payer-id> <number> <amount>          merchant takes money, no payer signature

Billing
  bill once|run --merchant <id> --plan <name>:<price>:<period> [--plan ...]
      [--url <https://...> --secret <text>] [--grace <period>] [--cancel-lapsed]
      [--interval <s>] [--purse <contract>]
                                 charges every subscription to the merchant the
                                 price of the plan it fits, once per period. Safe
                                 to stop, restart or run again: the ledger is the
                                 record, a period is never charged twice. Accounts
                                 that are short are charged once topped up. Posts
                                 signed notices: billing.paid, billing.past_due,
                                 billing.lapsed, billing.ended. With --purse, an
                                 account that is short is charged from its owner's
                                 wallet where the wallet enrolled with that purse
                                 contract and allows it enough
  bill once|run --fixed-plan <plan> [--purse <contract>] [--free-earned]
      [--url <https://...> --secret <text>] [--interval <s>]
                                 bills every subscriber of a plan contract that is
                                 due, with any funded key: the plan asks nobody's
                                 signature and refuses a second bill in a period.
                                 A subscriber who cannot pay is reported once and
                                 tried again every round. With --purse, an account
                                 that holds too little is billed from the wallet
                                 that enrolled it with that purse. Frees for the
                                 merchant what a charge has earned once its period
                                 is over and nobody billed again; with
                                 --free-earned also what running periods have
                                 earned so far, each round. Safe to stop, restart
                                 or run twice. Posts billing.paid,
                                 billing.past_due and billing.ended
  plan-link --merchant <id> --plan <name>:<price>:<period> [--site <https://...>]
                                 the link a customer opens to subscribe to the plan
                                 with a wallet of their own
  billing <payer-id> <number> --price <x>
                                 where a subscription stands for a price: paid,
                                 due, short or ended. Reads only, needs no key

A plan contract, and paying from the wallet
  fixed-plan create --price <x> --every <period> [--name <text>] [--site <https://...>]
                                 the merchant binds itself: makes a plan contract
                                 that owns a new merchant account and bills exactly
                                 the price once a period. Puts in the small float
                                 the plan needs where Berth keeps a fee, and prints
                                 the link a customer opens to subscribe
  fixed-plan bill <plan> <payer-id> <number>
                                 bills one subscription the price. Any funded key
                                 may send it; nobody's signature is asked
  fixed-plan pay-out <plan> [--to <address>] [--all]
                                 the merchant takes out what has been earned and
                                 freed, to its own address unless --to names one.
                                 The float stays in unless --all is given
  fixed-plan show <plan>         a plan contract's terms and its own record:
                                 charges made, undone, cancelled with a refund,
                                 price rises, and what is set aside and free.
                                 Reads only, needs no key
  fixed-plan refund <plan> <payer-id> <number>
                                 what cancelling now would return. Reads only
  fixed-plan cancel <plan> <payer-id> <number> [--to-wallet]
                                 the subscriber cancels and gets the unused
                                 share of the period back, into the account or
                                 with --to-wallet out to the wallet that owns it
  purse show --purse <contract> [--wallet <address>]
                                 a wallet's budget across all its subscriptions,
                                 what is used in this period, whether it stopped
                                 everything, and its enrolled accounts. Reads only
  purse budget --purse <contract> --limit <x> --every <period>
                                 the wallet lets the purse take at most <x> per
                                 period for all its subscriptions together
  purse budget --purse <contract> --clear
  purse stop|resume --purse <contract>
                                 the wallet stops, or resumes, every
                                 subscription paid from it through the purse

Telling a server
  notify once|run --url <https://...> --secret <text>
      [--types a,b|all] [--interval <s>] [--from-ledger <n>]
                                 posts signed notices (invoice paid, credited,
                                 charged...) and repeats until the server answers

Attesting and checking
  attest once [--rescan]         report new deposits, then stop
                                 --rescan reads everything again, not only what is new
  attest run [--interval <s>]    keep reporting
  deposits                       deposits on the ledger and how each was treated
  finalize <tx-hash>             credit a pending deposit after its window
  reject <tx-hash>               admin: refuse a pending deposit
  reinstate <tx-hash>            admin: undo a refusal made by mistake
  audit                          check the contract's books against the ledger

Administration
  pause | resume
  set-config [--threshold n] [--maturity n] [--fee-bps n] [--fee-account id] [--open|--closed]
  set-attesters <addr>... --threshold <n>
  propose-admin <addr> | accept-admin
  upgrade                        admin: replace the contract's code
      --wasm <file> | --wasm-hash <hex>   the new code, default the code that comes with this tool
      --guardian <name> | --proof <hex|file>   needed when a guardian key is set

Guardian key (a post-quantum second key, ML-DSA-65; it needs no account and can stay offline)
  guardian new <name>            make a guardian key in .berth/keys
  guardian show                  the guardian set on the contract, and a recovery under way
  guardian set <name>            admin: put the key in as guardian
      --delay <ledgers>          how long a recovery waits, default 17280 (about a day)
      --guardian <old> | --proof <hex|file>   needed when a guardian key is already set
  guardian remove                admin: take the guardian away; needs --guardian or --proof
  guardian sign upgrade <wasm-hash> | set <name|none> [--delay n] | recover <new-admin>
      --guardian <name>          the key that signs; prints its proof (key and signature), sends nothing
      --nonce <n>                with --contract, signs without asking the network
      --out <file>               write the proof to a file
  recover start <new-admin>      move the admin role on the guardian's word; any key may send it
      --guardian <name> | --proof <hex|file>
  recover finish                 complete it once the delay has passed; any key may send it

  demo                           run the whole flow on testnet with fresh keys
  verify [record.json]           check what the README says about the reference deployment (or
                                 what a run of the demo recorded) against the network, with no key

Common flags
  --as <key>          key that signs (or set BERTH_SECRET)
  --token <t>         XLM (default), USDC, CODE:ISSUER or C...
  --contract <C...>   deployment to use (or BERTH_CONTRACT)
  --network <name>    testnet (default) or mainnet
  --json              machine-readable output
  --dir <path>        where keys and settings are kept, default .berth (or BERTH_DIR)
  --rpc-url <url>     another RPC server (or BERTH_RPC_URL)
  --max-fee <XLM>     the most one call may pay the network; above it nothing is sent (or BERTH_MAX_FEE)
  --state <file>      where attest, notify and bill keep their place
  --from-ledger <n>   attest, notify, bill: start reading here
  --rescan-every <n>  attest run: read everything again every n rounds, default 120
  --event <index>     reject, reinstate: which deposit of a transaction that holds several
  --no-fund           key new: do not ask the testnet faucet
  --decimals <n>      decimals of a token that is not a Stellar asset, default 7
  --wasm <file>, --wasm-hash <hex>, --drop-wasm <file>   deploy: other contract code
  an invoice is named <account>-<number> (2-1 is the first invoice of
  account 2), or by its W... address or full id
`;

const BOOLEAN = new Set([
  'json',
  'closed',
  'open',
  'help',
  'no-fund',
  'no-drops',
  'rescan',
  'exact',
  'cancel-lapsed',
  'to-wallet',
  'clear',
  'all',
  'free-earned',
]);
const REPEATED = new Set(['attester', 'share', 'plan']);
/** Every flag that takes a value. A flag in neither list is a typing mistake and is refused. */
const VALUED = new Set([
  'amount',
  'as',
  'delay',
  'guardian',
  'nonce',
  'out',
  'proof',
  'attester',
  'contract',
  'decimals',
  'dir',
  'drop-wasm',
  'event',
  'every',
  'expires-in',
  'fee-account',
  'fee-bps',
  'fixed-plan',
  'forward',
  'from-ledger',
  'grace',
  'interval',
  'ledgers',
  'limit',
  'maturity',
  'max-fee',
  'max-total',
  'memo',
  'merchant',
  'name',
  'network',
  'owner',
  'plan',
  'price',
  'purse',
  'rescan-every',
  'rpc-url',
  'secret',
  'share',
  'site',
  'state',
  'threshold',
  'to',
  'token',
  'types',
  'url',
  'wallet',
  'wasm',
  'wasm-hash',
]);
export const KNOWN_FLAGS: ReadonlySet<string> = new Set([...BOOLEAN, ...VALUED]);
const SWITCH: Record<string, boolean | undefined> = { true: true, false: false };

export function parse(argv: string[]): { words: string[]; flags: Flags } {
  const words: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) {
      words.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s) as [string, string | undefined];
    if (!KNOWN_FLAGS.has(name)) throw new UsageError(`unknown option --${name}, see "berth help"`);
    if (BOOLEAN.has(name)) {
      // A switch is on by being there. Written with a value it says so itself,
      // and "--exact=false" must not turn the switch on.
      const on = inline === undefined ? true : SWITCH[inline.toLowerCase()];
      if (on === undefined) throw new UsageError(`--${name} takes no value, or true or false`);
      if (on) flags[name] = true;
      else delete flags[name];
      continue;
    }
    const value = inline ?? argv[++i];
    if (value === undefined) throw new UsageError(`--${name} needs a value`);
    const before = flags[name];
    if (REPEATED.has(name)) flags[name] = [...(Array.isArray(before) ? before : []), value];
    else flags[name] = value;
  }
  return { words, flags };
}

export async function run(argv: string[], ctx?: Context): Promise<void> {
  const { words, flags } = parse(argv);
  const c = ctx ?? new Context(flags);
  const [command, ...args] = words;
  if (!command || flags.help || command === 'help') {
    c.out(HELP);
    return;
  }
  const handler = COMMANDS[command];
  if (!handler) throw new UsageError(`unknown command "${command}", see "berth help"`);
  await handler(c, args);
}

type Handler = (c: Context, args: string[]) => Promise<void>;

/**
 * `bill once|run --fixed-plan <plan>`: bills every subscriber of a plan
 * contract that is due. The key in use pays the network's fees and signs
 * for nothing else; it does not have to be the merchant's.
 */
async function billFixedPlans(c: Context, mode: 'once' | 'run'): Promise<void> {
  const usage =
    'usage: berth bill once|run --fixed-plan <plan> [--purse <contract>] [--free-earned] [--url <https://...> --secret <text>] [--interval <s>]';
  const plan = str(c.flags['fixed-plan']);
  if (!plan || !StrKey.isValidContract(plan)) {
    throw new UsageError(`${usage}\n  a plan is named by the address of its contract (C...)`);
  }
  if (c.flags.plan !== undefined || c.flags.merchant !== undefined) {
    throw new UsageError(
      `${usage}\n  --fixed-plan bills a plan contract, which has its own price and account; leave --plan and --merchant out`,
    );
  }
  const url = str(c.flags.url);
  const secret = str(c.flags.secret) ?? c.env.BERTH_WEBHOOK_SECRET;
  if (url && !/^https?:\/\//.test(url)) throw new UsageError('--url must be an http(s) address');
  if (url && !secret) throw new UsageError('--secret is required with --url (or set BERTH_WEBHOOK_SECRET)');
  const purse = str(c.flags.purse);
  if (purse !== undefined && !StrKey.isValidContract(purse)) {
    throw new UsageError('--purse must be the address of a purse contract (C...)');
  }
  // The key is asked for first: without one nothing is read from the network.
  const sender = c.signer();
  const terms = await fixedPlanTerms(c.network, plan);
  if (terms.berth !== c.contractId) {
    throw new UsageError(
      `this plan bills through ${terms.berth}, not through the contract in use, ${c.contractId}; name that one with --contract`,
    );
  }
  if (purse !== undefined && (await purseBerth(c.network, purse)) !== c.contractId) {
    throw new UsageError('this purse pays into another Berth contract than the one in use');
  }
  const biller = new PlanBiller({
    ledger: planLedger({ berth: c.berth, network: c.network, plan, payer: sender, purse }),
    rpcUrl: c.network.rpcUrl,
    delivery: url ? { url, secret: secret! } : undefined,
    freeEarned: c.flags['free-earned'] === true,
    startLedger: str(c.flags['from-ledger']) ? c.number('from-ledger') : await c.berth.since(),
    store: fileStore(str(c.flags.state) ?? join(c.dir, `plan-biller-${plan.slice(0, 8)}.json`)),
    // With --json the round is the only thing on the standard output; what happened line by line goes beside it.
    log: (line) => (c.json ? console.error : c.out)(`${new Date().toISOString().slice(11, 19)} ${line}`),
    show: (amount, of) => c.show(amount, of),
  });
  if (mode === 'once') {
    const round = await biller.round();
    c.print({ ...round, subscriptions: biller.known }, [
      `${round.watching} subscription(s) to plan ${plan}: ${round.billed} billed now` +
        (round.fromWallet ? ` (${round.fromWallet} from the wallet)` : '') +
        `, ${round.paid} paid for their period, ${round.short} short of money, ${round.paused} paused, ` +
        `${round.unbillable} with a limit below the price, ${round.ended} ended, ` +
        `${round.failed + round.waiting} to look at again` +
        (round.released ? `; earnings of ${round.released} charge(s) freed for the merchant` : '') +
        (url ? `; ${round.delivered} notice(s) delivered, ${round.pending} waiting` : ''),
      ...(round.stopped ? [`billing stopped this round: ${round.stopped}`] : []),
      ...(round.readError ? [`new subscriptions could not be read this round: ${round.readError}`] : []),
    ]);
    return;
  }
  const seconds = c.number('interval', 30, 1);
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  c.out(
    `billing plan ${plan} (${c.show(terms.price, terms.token)} every ${span(terms.periodSeconds)}) ` +
      `with key ${sender.publicKey()}, every ${seconds}s, Ctrl-C stops`,
  );
  await biller.run(seconds * 1000, stop.signal);
}

/** An invoice id from its name `A-N`, `inv:A-N`, a full id or a W... address. */
function invoiceArg(c: Context, value: string | undefined): bigint {
  const id = c.id(value);
  if (!isInvoiceId(id)) {
    throw new UsageError(`${value} is an account; name an invoice as ACCOUNT-NUMBER, for example 2-1`);
  }
  return id;
}

async function findDeposit(c: Context, txHash: string | undefined): Promise<Deposit> {
  if (!txHash) throw new UsageError('a transaction hash is missing');
  const scan = await scanDeposits({
    rpcUrl: c.network.rpcUrl,
    contractId: c.contractId,
    startLedger: await c.berth.since(),
  });
  const matches = scan.deposits.filter((d) => d.event.txHash.startsWith(txHash.toLowerCase()));
  const index = str(c.flags.event);
  const chosen = index === undefined ? matches : matches.filter((d) => d.event.eventIndex === Number(index));
  if (chosen.length === 0) throw new UsageError(`no deposit to this contract in transaction ${txHash}`);
  if (chosen.length > 1) {
    throw new UsageError(
      `transaction ${txHash} holds ${chosen.length} deposits, pick one with --event <index>`,
    );
  }
  return chosen[0]!;
}

/**
 * A claim waiting in the challenge window that the given transaction made,
 * or that names the given transaction as its deposit. A false claim names a
 * transaction with no deposit in it, so it is found by the claim, not by
 * the deposits on the ledger.
 */
async function findWaitingClaim(
  c: Context,
  txHash: string,
): Promise<{ event: EventRef; madeIn: string; names: string } | undefined> {
  const wanted = txHash.toLowerCase();
  const waiting = await scanContractEvents({
    rpcUrl: c.network.rpcUrl,
    contractId: c.contractId,
    startLedger: await c.berth.since(),
    names: ['receipt_pending'],
  });
  for (const made of waiting.decoded) {
    const transaction = await readTransaction(c.network, made.txHash);
    const named = transaction ? depositNamedBy(transaction.asked, c.contractId) : undefined;
    if (!named || named.opIndex === undefined || named.eventIndex === undefined) continue;
    if (!made.txHash.startsWith(wanted) && !named.txHash.startsWith(wanted)) continue;
    const event: EventRef = {
      ledger: named.ledger,
      tx_hash: Buffer.from(named.txHash, 'hex'),
      op_index: named.opIndex,
      event_index: named.eventIndex,
    };
    const receipt = await c.berth.receipt(event);
    if (receipt?.status === ReceiptStatus.Pending) return { event, madeIn: made.txHash, names: named.txHash };
  }
  return undefined;
}

/** True for what a read answers when the contract is missing or is not Berth. */
export function notBerth(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /Error\((Storage, MissingValue|Value, InvalidInput|WasmVm, \w+|Context, InvalidAction)\)|Could not obtain contract/.test(
    text,
  );
}

const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 };

/** Seconds from `3600`, `90m`, `12h`, `30d` or `2w`. */
export function duration(value: string | undefined, what = '--every'): number {
  const match = /^(\d+)([smhdw]?)$/.exec(value ?? '');
  const seconds = match ? Number(match[1]) * UNITS[match[2] || 's']! : 0;
  if (!match || seconds < 1 || seconds > 0xffff_ffff) {
    throw new UsageError(`${what} takes a period such as 3600, 90m, 12h, 30d or 2w`);
  }
  return seconds;
}

/** A number of seconds in the largest unit that divides it. */
export function span(seconds: number): string {
  for (const [unit, name] of [
    ['w', 'week'],
    ['d', 'day'],
    ['h', 'hour'],
    ['m', 'minute'],
  ] as const) {
    const size = UNITS[unit]!;
    if (seconds >= size && seconds % size === 0) {
      const n = seconds / size;
      return n === 1 ? name : `${n} ${name}s`;
    }
  }
  return seconds === 1 ? 'second' : `${seconds} seconds`;
}

/** Ten years: the longest period the subscribe page takes from a link. */
const LONGEST_LINKED_PERIOD = 315_360_000;

/**
 * One argument as a shell takes it: left as it is when it is plain, and in
 * single quotes otherwise, so that a printed command can be pasted.
 */
export function shellWord(text: string): string {
  if (/^[A-Za-z0-9_.:,@%+=/-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * The address a plan link is put after: the site's address without what
 * follows `#` or `?`. One that ends in a folder gets its slash; one that
 * names a file, such as `.../index.html`, is left as it is.
 */
export function siteBase(site: string): string {
  let url: URL;
  try {
    url = new URL(site);
  } catch {
    throw new UsageError('--site must be an http(s) address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError('--site must be an http(s) address');
  }
  const file = /\.[^/.]+$/.test(url.pathname.split('/').pop() ?? '');
  const path = file || url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return `${url.origin}${path}`;
}

/** The plans given with --plan, each `<name>:<price>:<period>`. */
function plansFrom(c: Context, token: string, usage: string): Plan[] {
  const given = c.flags.plan;
  const texts = Array.isArray(given) ? given : given === undefined ? [] : [String(given)];
  if (texts.length === 0) throw new UsageError(`${usage}\n  for example --plan pro:5:30d`);
  return texts.map((text) => {
    const parts = text.split(':');
    if (parts.length !== 3 || !parts[0]) {
      throw new UsageError(`a plan is <name>:<price>:<period>, for example pro:5:30d, not "${text}"`);
    }
    return {
      name: parts[0],
      token,
      price: c.amount(parts[1]),
      periodSeconds: duration(parts[2], `the period of plan ${parts[0]}`),
    };
  });
}

/** The SHA-256 of contract code, which is how the network names it. */
/**
 * What a merchant keeps in a plan's account of its own: Berth's fee on one
 * charge, for ten subscribers billed in the same period. Berth keeps its fee
 * from a charge and a refund is counted on the whole price, so the plan
 * bills only while its account holds the difference.
 */
export function planFloat(price: bigint, feeBps: number): bigint {
  return ((price * BigInt(feeBps) + 9999n) / 10000n) * 10n;
}

function codeHashOf(wasm: Uint8Array): string {
  return createHash('sha256').update(wasm).digest('hex');
}

/** A value the user typed that the library found malformed is a usage error, not a crash. */
function hexArg<T>(make: () => T): T {
  try {
    return make();
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

/** A length of time in ledgers said in everyday units, to the nearest one. */
function roughly(seconds: number): string {
  for (const [size, name] of [
    [86_400, 'day'],
    [3_600, 'hour'],
    [60, 'minute'],
  ] as const) {
    if (seconds >= size) {
      const n = Math.round(seconds / size);
      return `about ${n} ${name}${n === 1 ? '' : 's'}`;
    }
  }
  return seconds === 0 ? 'no time' : `about ${seconds} seconds`;
}

function recoveryLine(recovery: { newAdmin: string; readyLedger: number }, ledger: number): string {
  const left = recovery.readyLedger - ledger;
  return left > 0
    ? `a recovery is under way: ${recovery.newAdmin} can become admin from ledger ${recovery.readyLedger}, in ${left} ledgers (${roughly(left * 5)})`
    : `a recovery is under way and its delay has passed: "berth recover finish" makes ${recovery.newAdmin} the admin`;
}

/**
 * The guardian's word on a call, when the contract has a guardian: given
 * as --proof (hex, or a file that holds it), or made here with
 * the key named by --guardian. Undefined when no guardian is set.
 */
async function guardianSignature(
  c: Context,
  action: GuardianAction,
  payload: Uint8Array,
  toDo: string,
): Promise<GuardianProof | undefined> {
  const state = await c.berth.guardian();
  if (!state) return undefined;
  const given = str(c.flags.proof);
  if (given !== undefined) {
    if (existsSync(given) && !statSync(given).isFile()) {
      throw new UsageError(`--proof: ${given} is not a file`);
    }
    const text = existsSync(given) ? readFileSync(given, 'utf8') : given;
    let proof: GuardianProof;
    try {
      proof = decodeGuardianProof(text);
    } catch {
      throw new UsageError(
        '--proof takes what "berth guardian sign" printed: 10522 hex characters, or a file that holds them',
      );
    }
    if (guardianKeyHash(proof.key) !== state.keyHash) {
      throw new UsageError(
        `that proof is by another key than the guardian key of this contract (${state.keyHash.slice(0, 16)}…)`,
      );
    }
    return proof;
  }
  const name = str(c.flags.guardian);
  if (!name) {
    throw new UsageError(
      `this contract has a guardian key (${state.keyHash.slice(0, 16)}…): to ${toDo}, pass --guardian <name> or --proof <hex|file>`,
    );
  }
  const key = c.loadGuardian(name);
  if (guardianKeyHash(key.publicKey) !== state.keyHash) {
    throw new UsageError(
      `"${name}" is not the guardian key of this contract (that one is ${state.keyHash.slice(0, 16)}…)`,
    );
  }
  const message = guardianMessage({
    networkPassphrase: c.network.networkPassphrase,
    contractId: c.contractId,
    action,
    nonce: state.nonce,
    payload,
  });
  return guardianProof(key.seed, message);
}

const COMMANDS: Record<string, Handler> = {
  async key(c, [action, name]) {
    if (!name) throw new UsageError('usage: berth key new|show <name>');
    if (action === 'show') {
      const address = c.loadKey(name).publicKey();
      c.print({ name, address }, [address]);
      return;
    }
    if (action !== 'new') throw new UsageError('usage: berth key new|show <name>');
    const pair = c.newKey(name);
    const fund = c.flags['no-fund'] !== true && c.network.friendbotUrl !== undefined;
    if (fund) await fundWithFriendbot(c.network, pair.publicKey());
    c.print({ name, address: pair.publicKey(), funded: fund }, [
      `key "${name}": ${pair.publicKey()}`,
      `secret stored in ${c.keyFile(name)}`,
      fund ? `funded by the ${c.network.name} faucet` : 'not funded: send it some XLM before using it',
    ]);
  },

  async deploy(c) {
    const deployer = c.signer();
    const attesters = (Array.isArray(c.flags.attester) ? c.flags.attester : []).map((a) => c.address(a));
    if (attesters.length === 0) attesters.push(deployer.publicKey());
    let wasmHash = str(c.flags['wasm-hash']);
    if (!wasmHash) {
      const file =
        str(c.flags.wasm) ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm', 'berth.wasm');
      const uploaded = await uploadWasm({ network: c.network, deployer, wasm: readFileSync(file) });
      wasmHash = uploaded.wasmHash;
      if (!c.json) c.out(`code uploaded, hash ${wasmHash}`);
    }
    const deployed = await deployBerth({
      network: c.network,
      deployer,
      wasmHash,
      admin: deployer.publicKey(),
      attesters,
      config: {
        threshold: c.number('threshold', 1),
        maturity_ledgers: c.number('maturity', 0),
        fee_bps: c.number('fee-bps', 0),
        open_registration: c.flags.closed !== true,
      },
    });
    c.saveConfig(deployed.contractId);
    // Drop addresses need a second, small contract on the network.
    let drops: string | undefined;
    if (c.flags['no-drops'] !== true) {
      const file =
        str(c.flags['drop-wasm']) ??
        join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm', 'berth_drop.wasm');
      drops = (
        await enableDrops({
          network: c.network,
          admin: deployer,
          contractId: deployed.contractId,
          wasm: readFileSync(file),
        })
      ).wasmHash;
    }
    c.print(
      {
        contract: deployed.contractId,
        wasmHash,
        dropCode: drops,
        admin: deployer.publicKey(),
        attesters,
        hash: deployed.hash,
      },
      [
        `deployed ${deployed.contractId}`,
        `admin ${deployer.publicKey()}`,
        `attesters ${attesters.join(', ')}`,
        drops ? `drop addresses on, code ${drops}` : 'drop addresses off',
        c.tx(deployed.hash),
      ],
    );
  },

  async use(c, [contract]) {
    if (!contract) throw new UsageError('usage: berth use <C...>');
    const berth = new Context({ ...c.flags, contract }, c.env, c.out).berth;
    try {
      await berth.config();
    } catch (error) {
      if (!notBerth(error)) throw error;
      throw new UsageError(`${contract} does not answer as a Berth contract on ${c.network.name}`);
    }
    c.saveConfig(contract);
    c.print({ contract }, [`now using ${contract} on ${c.network.name}`]);
  },

  async info(c) {
    const w = c.berth;
    const [admin, config, attesters, paused, accounts, dropCode, guardian] = await Promise.all([
      w.admin(),
      w.config(),
      w.attesters(),
      w.paused(),
      w.accountCount(),
      w.dropCode(),
      // Code from before the guardian key has no such question to answer.
      w.guardian().catch(() => undefined),
    ]);
    // Every account counts its own invoices. Adding them up takes a read
    // per account, so a very large deployment is not counted here.
    const invoices =
      accounts <= 200n
        ? (
            await Promise.all(
              Array.from({ length: Number(accounts) + 1 }, (_, id) => w.invoiceCount(BigInt(id))),
            )
          ).reduce((sum, n) => sum + n, 0n)
        : undefined;
    const token = c.token();
    const [held, owed] = await Promise.all([
      tokenBalance(c.network, token, w.contractId),
      w.liabilities(token),
    ]);
    c.print(
      {
        contract: w.contractId,
        network: c.network.name,
        admin,
        config,
        attesters,
        paused,
        accounts,
        invoices,
        dropCode,
        guardian,
        token,
        held,
        owed,
      },
      [
        `contract   ${w.contractId} on ${c.network.name}${paused ? '  (PAUSED)' : ''}`,
        `admin      ${admin}`,
        `attesters  ${attesters.length}, ${config.threshold} must agree`,
        ...attesters.map((a) => `           ${a}`),
        `window     ${config.maturity_ledgers === 0 ? 'none, deposits credit at once' : `${config.maturity_ledgers} ledgers`}`,
        `accounts   ${accounts}${config.open_registration ? '' : '  (only the admin opens accounts)'}`,
        `invoices   ${invoices ?? 'many'}, fee ${config.fee_bps / 100}% to ${c.describeId(config.fee_account)}`,
        `drops      ${dropCode ? `on, code ${dropCode}` : 'off: only W addresses take payments here'}`,
        `guardian   ${guardian ? `set, key ${guardian.keyHash.slice(0, 16)}…: the code changes only with its signature, and it can move the admin role after ${guardian.delayLedgers} ledgers` : 'none: the admin key alone replaces the code'}`,
        `holds      ${c.show(held, token)}, owes ${c.show(owed, token)}`,
      ],
    );
  },

  async drops(c, [action]) {
    if (action !== 'on') throw new UsageError('usage: berth drops on');
    const already = await c.berth.dropCode();
    if (already) {
      c.print({ dropCode: already }, [`drop addresses are already on, code ${already}`]);
      return;
    }
    const file =
      str(c.flags['drop-wasm']) ??
      join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm', 'berth_drop.wasm');
    const done = await enableDrops({
      network: c.network,
      admin: c.signer(),
      contractId: c.contractId,
      wasm: readFileSync(file),
    });
    c.print({ dropCode: done.wasmHash, hash: done.hash }, [
      `drop addresses on, code ${done.wasmHash}`,
      c.tx(done.hash),
    ]);
  },

  async account(c, [action, value]) {
    if (action === 'open') {
      const owner = str(c.flags.owner);
      const sent = await c.signing.openAccount(owner ? c.address(owner) : undefined);
      const address = c.berth.addressOf(sent.value);
      c.print({ id: sent.value, address, hash: sent.hash }, [
        `account ${sent.value}`,
        `deposit address ${address}`,
        c.tx(sent.hash),
      ]);
      return;
    }
    if (action !== 'show') throw new UsageError('usage: berth account open|show');
    const id = c.id(value);
    const token = c.token();
    const [account, balance] = await Promise.all([c.berth.account(id), c.berth.balance(id, token)]);
    if (!account) throw new UsageError(`there is no ${c.describeId(id)}`);
    c.print({ id, owner: account.owner, address: c.berth.addressOf(id), token, balance }, [
      `${c.describeId(id)}`,
      `owner           ${account.owner}`,
      `deposit address ${c.berth.addressOf(id)}`,
      `balance         ${c.show(balance, token)}`,
    ]);
  },

  async address(c, [value]) {
    const id = c.id(value);
    const address = depositAddress(c.contractId, id);
    const drop = dropAddress(c.contractId, id, c.network.networkPassphrase);
    c.print({ id, address, drop }, [
      address,
      `drop ${drop}   (no attester needed where "berth info" says drops are on; then: berth collect ${value})`,
    ]);
  },

  async collect(c, [value]) {
    if (!value) throw new UsageError('usage: berth collect <id> [--token <t>]');
    const id = c.id(value);
    const token = c.token();
    if (!(await c.berth.dropCode())) {
      throw new UsageError(
        'drop addresses are off for this contract, so nothing sent to one can be collected yet; its admin turns them on with "berth drops on"',
      );
    }
    const waiting = await c.berth.collectable(id, token);
    if (waiting === 0n) {
      c.print({ id, collected: '0' }, [`nothing is waiting at ${c.berth.dropAddress(id)}`]);
      return;
    }
    const sent = await c.signing.collect(id, token);
    c.print({ id, collected: sent.value.toString(), hash: sent.hash }, [
      `collected ${c.show(sent.value, token)} for ${c.describeId(id)}, credited with no attester`,
      c.tx(sent.hash),
    ]);
  },

  async decode(c, [value]) {
    if (!value || !isDepositAddress(value)) throw new UsageError('usage: berth decode <W...>');
    const parsed = parseDepositAddress(value);
    c.print(parsed, [`contract ${parsed.contractId}`, `id       ${parsed.id} (${c.describeId(parsed.id)})`]);
  },

  async balance(c, [value]) {
    const id = c.id(value);
    const token = c.token();
    const balance = await c.berth.balance(id, token);
    c.print({ id, token, balance }, [c.show(balance, token)]);
  },

  async withdraw(c, [idText, amountText]) {
    const to = str(c.flags.to);
    if (!to) throw new UsageError('usage: berth withdraw <id> <amount> --to <address>');
    const token = c.token();
    const amount = c.amount(amountText);
    const sent = await c.signing.withdraw(c.id(idText), token, c.destination(to), amount);
    c.print({ hash: sent.hash }, [`withdrew ${c.show(amount, token)}`, c.tx(sent.hash)]);
  },

  async transfer(c, [from, to, amountText]) {
    const token = c.token();
    const amount = c.amount(amountText);
    const sent = await c.signing.transfer(c.id(from), c.id(to), token, amount);
    c.print({ hash: sent.hash }, [`moved ${c.show(amount, token)} inside the contract`, c.tx(sent.hash)]);
  },

  async approve(c, [idText, spender, amountText]) {
    if (!spender) throw new UsageError('usage: berth approve <id> <spender> <amount> [--ledgers n]');
    const token = c.token();
    const amount = c.amount(amountText);
    const until = (await latestLedger(c.network)) + c.number('ledgers', 17_280);
    const sent = await c.signing.approve(c.id(idText), c.address(spender), token, amount, until);
    c.print({ hash: sent.hash, expirationLedger: until }, [
      `${c.address(spender)} may move ${c.show(amount, token)} until ledger ${until}`,
      c.tx(sent.hash),
    ]);
  },

  async 'transfer-from'(c, [from, to, amountText]) {
    const token = c.token();
    const amount = c.amount(amountText);
    const sent = await c.signing.transferFrom(c.id(from), c.id(to), token, amount);
    c.print({ hash: sent.hash }, [`moved ${c.show(amount, token)} using an allowance`, c.tx(sent.hash)]);
  },

  async pay(c, [to, amountText]) {
    if (!to) throw new UsageError('usage: berth pay <address> <amount>');
    const token = c.token();
    const amount = c.amount(amountText);
    const hash = await payToAddress({
      network: c.network,
      signer: c.signer(),
      token,
      to: c.destination(to),
      amount,
      maxFee: c.maxFee,
    });
    c.print({ hash }, [`paid ${c.show(amount, token)} to ${to}`, c.tx(hash)]);
  },

  async deposit(c, [idText, amountText]) {
    const token = c.token();
    const sent = await c.signing.deposit(c.id(idText), token, c.amount(amountText));
    c.print({ credited: sent.value, hash: sent.hash }, [
      `credited ${c.show(sent.value, token)}`,
      c.tx(sent.hash),
    ]);
  },

  async invoice(c, [action, value, amountText]) {
    if (action === 'create') {
      const token = c.token();
      const amount = c.amount(str(c.flags.amount));
      const seconds = str(c.flags['expires-in']);
      const sent = await c.signing.createInvoice({
        merchant: c.id(str(c.flags.merchant)),
        token,
        amount,
        expiresAt: seconds ? BigInt(Math.floor(Date.now() / 1000) + c.number('expires-in')) : undefined,
        memo: str(c.flags.memo),
        refundExcess: c.flags.exact === true,
      });
      c.print(
        {
          id: sent.value.id,
          name: invoiceLabel(sent.value.id),
          address: sent.value.address,
          hash: sent.hash,
        },
        [
          `${c.describeId(sent.value.id)} for ${c.show(amount, token)}${c.flags.exact === true ? ', exact: anything else is sent back' : ''}`,
          `pay to ${sent.value.address}`,
          c.tx(sent.hash),
        ],
      );
      return;
    }
    const id = invoiceArg(c, value);
    if (action === 'show') {
      const invoice = await c.berth.invoice(id);
      if (!invoice) throw new UsageError(`there is no ${c.describeId(id)}`);
      const open = invoice.status === InvoiceStatus.Open;
      const due = invoice.amount > invoice.received ? invoice.amount - invoice.received : 0n;
      // For an open invoice: what is already on its way to it, so that
      // nobody pays on top of money that only has to be credited.
      const now = open && due > 0n ? await c.berth.due(id) : undefined;
      const coming = now && (now.atDrop > 0n || now.onWay > 0n) ? now : undefined;
      c.print(
        {
          id,
          address: c.berth.addressOf(id),
          ...invoice,
          status: InvoiceStatus[invoice.status],
          ...(now ? { atDrop: now.atDrop, onWay: now.onWay, left: now.left } : {}),
        },
        [
          `${c.describeId(id)}: ${InvoiceStatus[invoice.status]}${invoice.memo ? `  "${invoice.memo}"` : ''}`,
          `merchant  ${c.describeId(invoice.merchant)}`,
          `amount    ${c.show(invoice.amount, invoice.token)}`,
          `received  ${c.show(invoice.received, invoice.token)}${open && due > 0n ? `, ${c.show(due, invoice.token)} still due` : ''}`,
          ...(coming
            ? [
                `coming    ${[
                  coming.atDrop > 0n
                    ? `${c.show(coming.atDrop, invoice.token)} waiting at the drop address`
                    : '',
                  coming.onWay > 0n ? `${c.show(coming.onWay, invoice.token)} sent and not credited yet` : '',
                ]
                  .filter(Boolean)
                  .join(', ')}`,
                `left      ${c.show(coming.left, invoice.token)} to pay once that is credited`,
              ]
            : []),
          ...(open ? [] : ['closed    it takes no more payments']),
          `escrow    ${c.show(invoice.escrow, invoice.token)}`,
          `extra     ${invoice.refund_excess ? 'sent back to the sender' : 'kept in escrow for a refund or sweep'}`,
          `expires   ${invoice.expires_at === 0n ? 'never' : new Date(Number(invoice.expires_at) * 1000).toISOString()}`,
          `pay to    ${c.berth.addressOf(id)}`,
        ],
      );
    } else if (action === 'cancel') {
      const sent = await c.signing.cancelInvoice(id);
      c.print({ hash: sent.hash }, [`${c.describeId(id)} cancelled`, c.tx(sent.hash)]);
    } else if (action === 'refund') {
      const to = str(c.flags.to);
      if (!to) throw new UsageError('usage: berth invoice refund <invoice> <amount> --to <address>');
      const amount = c.amount(amountText);
      const invoice = await c.berth.invoice(id);
      const sent = await c.signing.refundInvoice(id, c.destination(to), amount);
      c.print({ hash: sent.hash }, [
        `refunded ${c.show(amount, invoice?.token)} from ${c.describeId(id)}`,
        c.tx(sent.hash),
      ]);
    } else if (action === 'sweep') {
      const sent = await c.signing.sweepInvoice(id);
      c.print({ swept: sent.value, hash: sent.hash }, [
        `moved ${c.show(sent.value)} to the merchant`,
        c.tx(sent.hash),
      ]);
    } else {
      throw new UsageError('usage: berth invoice create|show|cancel|refund|sweep');
    }
  },

  async rule(c, [action, value]) {
    const id = c.id(value);
    if (action === 'show') {
      const rule = await c.berth.rule(id);
      c.print(
        { id, rule: rule ?? null },
        rule
          ? [
              `${c.describeId(id)} on every incoming amount:`,
              ...rule.shares.map(
                (s) => `  ${(s.bps / 100).toString().padStart(6)}% to ${c.describeId(s.to)}`,
              ),
              rule.forward ? `  the rest goes out to ${rule.forward}` : '  the rest stays in the account',
            ]
          : [`${c.describeId(id)} has no rule: incoming money stays in the account`],
      );
    } else if (action === 'set') {
      const shares = (Array.isArray(c.flags.share) ? c.flags.share : []).map((text) => {
        const [to, percent] = text.split(':');
        const value = Number(percent);
        if (!to || !percent || !Number.isFinite(value) || value <= 0 || value > 100) {
          throw new UsageError(`--share takes ACCOUNT:PERCENT, for example 3:12.5, not "${text}"`);
        }
        if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-9) {
          throw new UsageError(`a share has at most two decimals: ${percent}`);
        }
        return { to: c.id(to), percent: value };
      });
      const forward = str(c.flags.forward);
      if (shares.length === 0 && !forward) {
        throw new UsageError('usage: berth rule set <id> [--share <id>:<percent>]... [--forward <address>]');
      }
      const sent = await c.signing.setRule(id, { shares, forward: forward ? c.address(forward) : undefined });
      c.print({ hash: sent.hash }, [`rule set for ${c.describeId(id)}`, c.tx(sent.hash)]);
    } else if (action === 'clear') {
      const sent = await c.signing.clearRule(id);
      c.print({ hash: sent.hash }, [`${c.describeId(id)} keeps its income again`, c.tx(sent.hash)]);
    } else {
      throw new UsageError('usage: berth rule set|show|clear <id>');
    }
  },

  async subscribe(c, [payerText]) {
    const payer = c.id(payerText);
    const token = c.token();
    const limit = c.amount(str(c.flags.limit));
    const periodSeconds = duration(str(c.flags.every));
    const maxTotal = str(c.flags['max-total']) ? c.amount(str(c.flags['max-total'])) : undefined;
    const sent = await c.signing.subscribe({
      payer,
      merchant: c.id(str(c.flags.merchant)),
      token,
      limit,
      periodSeconds,
      maxTotal,
      expiresAt: str(c.flags['expires-in'])
        ? BigInt(Math.floor(Date.now() / 1000) + c.number('expires-in'))
        : undefined,
    });
    c.print({ payer, number: sent.value, hash: sent.hash }, [
      `subscription ${payer}/${sent.value}: at most ${c.show(limit, token)} every ${span(periodSeconds)}` +
        (maxTotal ? `, ${c.show(maxTotal)} in all` : ''),
      c.tx(sent.hash),
    ]);
  },

  async subscriptions(c, [payerText]) {
    const payer = c.id(payerText);
    const count = await c.berth.subscriptionCount(payer);
    const all = await Promise.all(
      Array.from({ length: count }, (_, i) => c.berth.subscription(payer, i + 1)),
    );
    c.print(
      all.map((s, i) => ({ number: i + 1, ...s })),
      count === 0
        ? [`${c.describeId(payer)} has agreed to no subscription`]
        : all.map(
            (s, i) =>
              `${payer}/${i + 1}  ${s!.active ? 'active' : 'ended '}  to ${c.describeId(s!.merchant)}, ` +
              `at most ${c.show(s!.limit, s!.token)} every ${span(Number(s!.period))}, ${c.show(s!.charged_total)} charged so far`,
          ),
    );
  },

  async subscription(c, [action, payerText, numberText]) {
    const payer = c.id(payerText);
    const number = Number(numberText);
    if (!/^\d{1,10}$/.test(numberText ?? '') || number < 1 || number > 4_294_967_295) {
      throw new UsageError('usage: berth subscription show|cancel <payer-id> <number>');
    }
    if (action === 'cancel') {
      const sent = await c.signing.cancelSubscription(payer, number);
      c.print({ hash: sent.hash }, [`subscription ${payer}/${number} ended`, c.tx(sent.hash)]);
      return;
    }
    if (action !== 'show') throw new UsageError('usage: berth subscription show|cancel <payer-id> <number>');
    const [s, chargeable] = await Promise.all([
      c.berth.subscription(payer, number),
      c.berth.chargeable(payer, number).catch(() => 0n),
    ]);
    if (!s) throw new UsageError(`${c.describeId(payer)} has no subscription ${number}`);
    c.print({ payer, number, ...s, chargeable }, [
      `subscription ${payer}/${number}: ${s.active ? 'active' : 'ended'}`,
      `pays        ${c.describeId(s.merchant)}`,
      `limit       ${c.show(s.limit, s.token)} every ${span(Number(s.period))}`,
      `this period ${c.show(s.charged_in_period)} charged, since ${new Date(Number(s.period_start) * 1000).toISOString()}`,
      `in all      ${c.show(s.charged_total)} charged${s.max_total > 0n ? ` of at most ${c.show(s.max_total)}` : ''}`,
      `expires     ${s.expires_at === 0n ? 'never' : new Date(Number(s.expires_at) * 1000).toISOString()}`,
      `chargeable  ${c.show(chargeable, s.token)} right now`,
    ]);
  },

  async charge(c, [payerText, numberText, amountText]) {
    const payer = c.id(payerText);
    const number = Number(numberText);
    if (!/^\d{1,10}$/.test(numberText ?? '') || number < 1 || number > 4_294_967_295) {
      throw new UsageError('usage: berth charge <payer-id> <number> <amount>');
    }
    const amount = c.amount(amountText);
    const subscription = await c.berth.subscription(payer, number);
    const sent = await c.signing.charge(payer, number, amount);
    c.print({ hash: sent.hash }, [
      `charged ${c.show(amount, subscription?.token)} under subscription ${payer}/${number}`,
      c.tx(sent.hash),
    ]);
  },

  async bill(c, [mode]) {
    const usage = 'usage: berth bill once|run --merchant <id> --plan <name>:<price>:<period> [--plan ...]';
    if (mode !== 'once' && mode !== 'run') throw new UsageError(usage);
    if (c.flags['fixed-plan'] !== undefined) return billFixedPlans(c, mode);
    const token = c.token();
    const plans = plansFrom(c, token, usage);
    const url = str(c.flags.url);
    const secret = str(c.flags.secret) ?? c.env.BERTH_WEBHOOK_SECRET;
    if (url && !/^https?:\/\//.test(url)) throw new UsageError('--url must be an http(s) address');
    if (url && !secret) throw new UsageError('--secret is required with --url (or set BERTH_WEBHOOK_SECRET)');
    const merchant = c.id(str(c.flags.merchant));
    const purse = str(c.flags.purse);
    if (purse !== undefined && !StrKey.isValidContract(purse)) {
      throw new UsageError('--purse must be the address of a purse contract (C...)');
    }
    const berth = purse ? c.signing.withPurse(purse) : c.signing;
    // Charging is signed by the owner of the merchant account: said before a round, not after it found nothing.
    const account = await c.berth.account(merchant);
    if (!account) throw new UsageError(`${c.describeId(merchant)} does not exist`);
    if (account.owner !== c.signer().publicKey()) {
      throw new UsageError(
        `${c.describeId(merchant)} belongs to ${account.owner}; billing for it is signed by that key, not by ${c.signer().publicKey()}`,
      );
    }
    const biller = new Biller({
      berth,
      rpcUrl: c.network.rpcUrl,
      merchant,
      plans,
      delivery: url ? { url, secret: secret! } : undefined,
      graceSeconds: str(c.flags.grace) ? duration(str(c.flags.grace), '--grace') : undefined,
      cancelLapsed: c.flags['cancel-lapsed'] === true,
      startLedger: str(c.flags['from-ledger']) ? c.number('from-ledger') : await c.berth.since(),
      store: fileStore(
        str(c.flags.state) ?? join(c.dir, `biller-${c.contractId.slice(0, 8)}-${merchant}.json`),
      ),
      log: (line) => c.out(`${new Date().toISOString().slice(11, 19)} ${line}`),
      show: (amount, of) => c.show(amount, of),
    });
    if (mode === 'once') {
      const round = await biller.round();
      c.print({ ...round, subscriptions: biller.known }, [
        `${round.watching} subscription(s) to ${c.describeId(merchant)}: ${round.charged} charged now, ` +
          `${round.paid} paid for their period, ${round.short} short of money` +
          (round.lapsed ? ` (${round.lapsed} lapsed)` : '') +
          `, ${round.ended} ended, ${round.unplanned} fit no plan, ${round.failed} to look at again` +
          (url ? `; ${round.delivered} notice(s) delivered, ${round.pending} waiting` : ''),
        ...(round.readError ? [`new subscriptions could not be read this round: ${round.readError}`] : []),
      ]);
      return;
    }
    const seconds = c.number('interval', 30, 1);
    const stop = new AbortController();
    process.once('SIGINT', () => stop.abort());
    process.once('SIGTERM', () => stop.abort());
    c.out(
      `billing ${plans.map((plan) => `${plan.name} (${c.show(plan.price, token)} every ${span(plan.periodSeconds)})`).join(', ')} ` +
        `for ${c.describeId(merchant)}, every ${seconds}s, Ctrl-C stops`,
    );
    await biller.run(seconds * 1000, stop.signal);
  },

  async 'plan-link'(c) {
    const usage =
      'usage: berth plan-link --merchant <id> --plan <name>:<price>:<period> [--site <https://...>]';
    const token = c.token();
    const plans = plansFrom(c, token, usage);
    if (plans.length !== 1) throw new UsageError(`${usage}\n  one plan per link`);
    const plan = plans[0]!;
    if (plan.price <= 0n) throw new UsageError('the price of a plan must be more than zero');
    const merchant = c.id(str(c.flags.merchant));
    if (merchant === 0n || isInvoiceId(merchant)) throw new UsageError('--merchant is the id of an account');
    // The page reads the price as an amount of a Stellar asset, which has seven decimals.
    if (c.decimals !== 7) {
      throw new UsageError(
        'a plan link works for Stellar assets, which have 7 decimals; leave --decimals out for it',
      );
    }
    if (plan.periodSeconds > LONGEST_LINKED_PERIOD) {
      throw new UsageError('the period of a plan in a link is at most ten years');
    }
    if ([...plan.name].length > 60)
      throw new UsageError('the name of a plan in a link is at most 60 characters');
    const site = str(c.flags.site);
    const base = site === undefined ? undefined : siteBase(site);
    if (!(await c.berth.account(merchant))) throw new UsageError(`${c.describeId(merchant)} does not exist`);
    const query = new URLSearchParams({ price: c.show(plan.price), every: String(plan.periodSeconds) });
    const xlm = token === c.token('XLM');
    if (!xlm) query.set('token', token);
    query.set('name', plan.name);
    const path = `#/subscribe/${depositAddress(c.contractId, merchant)}?${query.toString()}`;
    const link = base === undefined ? path : `${base}${path}`;
    // The biller has to be told the token the same way this command was.
    const given = str(c.flags.token) ?? c.env.BERTH_TOKEN;
    const billing =
      `berth bill run --merchant ${merchant} --plan ${shellWord(`${plan.name}:${c.show(plan.price)}:${plan.periodSeconds}`)}` +
      (xlm ? '' : ` --token ${given ?? token}`);
    c.print({ link, merchant: merchant.toString(), plan: plan.name, token, bill: billing }, [
      link,
      ...(site ? [] : ['put it after the address the web app is served at, or pass that with --site']),
      `a customer who opens it gets an account, puts money in and signs "at most ${c.show(plan.price, token)} every ${span(plan.periodSeconds)}" with a wallet;`,
      `this charges them from then on: ${billing}`,
    ]);
  },

  async billing(c, [payerText, numberText]) {
    const payer = c.id(payerText);
    const number = Number(numberText);
    if (!/^\d{1,10}$/.test(numberText ?? '') || number < 1 || number > 4_294_967_295 || !str(c.flags.price)) {
      throw new UsageError('usage: berth billing <payer-id> <number> --price <x>');
    }
    const price = c.amount(str(c.flags.price));
    const [billing, subscription] = await Promise.all([
      c.berth.billing(payer, number, price),
      c.berth.subscription(payer, number),
    ]);
    if (!billing || !subscription)
      throw new UsageError(`${c.describeId(payer)} has no subscription ${number}`);
    const day = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
    const state: Record<string, string> = {
      paid: `paid until ${day(billing.paidThrough)}`,
      due: `due: ${c.show(billing.due, subscription.token)} can be charged now`,
      short: `short: ${c.show(billing.due, subscription.token)} is due and the account holds less`,
      // The subscription itself may still be active: what has ended is charging it for this price.
      ended:
        (subscription.active ? `cannot be charged (${billing.reason})` : `ended (${billing.reason})`) +
        (billing.paidThrough !== 0n ? `, paid until ${day(billing.paidThrough)}` : ''),
    };
    c.print({ payer, number, price, ...billing }, [
      `subscription ${payer}/${number} for ${c.show(price, subscription.token)} every ${span(Number(subscription.period))}`,
      state[billing.state]!,
      `period      ${day(billing.periodStart)} to ${day(billing.periodEnd)}`,
      `charged     ${c.show(billing.charged, subscription.token)} in this period`,
    ]);
  },

  async 'fixed-plan'(c, [action, plan, payerText, numberText]) {
    const usage =
      'usage: berth fixed-plan show <plan> | create --price <x> --every <period> | bill <plan> <payer-id> <number> | pay-out <plan> [--to <address>] | refund <plan> <payer-id> <number> | cancel <plan> <payer-id> <number> [--to-wallet]';
    if (action === 'create') {
      if (plan !== undefined) throw new UsageError(usage);
      const token = c.token();
      const priceText = str(c.flags.price);
      if (!priceText || !str(c.flags.every)) {
        throw new UsageError(
          'usage: berth fixed-plan create --price <x> --every <period>, for example --price 5 --every 30d',
        );
      }
      const price = c.amount(priceText);
      if (price <= 0n) throw new UsageError('the price of a plan must be more than zero');
      const periodSeconds = duration(str(c.flags.every));
      const name = str(c.flags.name);
      if (name !== undefined && [...name].length > 60) {
        throw new UsageError('the name of a plan in a link is at most 60 characters');
      }
      const site = str(c.flags.site);
      const base = site === undefined ? undefined : siteBase(site);
      const key = c.signer();
      // The plan code that comes with this tool; it must be on the network already, as it is on testnet.
      const wasmHash = codeHashOf(
        readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm', 'berth_plan.wasm')),
      );
      const made = await deployFixedPlan({
        network: c.network,
        payer: key,
        wasmHash,
        salt: randomBytes(32),
        berth: c.contractId,
        token,
        merchant: key.publicKey(),
        price,
        periodSeconds,
        // A higher price holds only after a week's notice, or after one period where that is longer.
        noticeSeconds: Math.max(periodSeconds, 604_800),
      });
      const terms = await fixedPlanTerms(c.network, made.plan);
      // Berth keeps its fee from a charge and a refund is counted on the whole price: the plan bills only
      // while its account holds the difference. Ten subscribers billed in one period are covered here.
      const feeBps = Number((await c.berth.config()).fee_bps);
      const float = planFloat(price, feeBps);
      if (float > 0n) await c.signing.deposit(terms.account, token, float);
      const query = new URLSearchParams({ price: c.show(price), every: String(periodSeconds) });
      if (token !== c.token('XLM')) query.set('token', token);
      if (name) query.set('name', name);
      const path = `#/subscribe/${depositAddress(c.contractId, terms.account)}?${query.toString()}`;
      const link = base === undefined ? path : `${base}${path}`;
      c.print(
        {
          plan: made.plan,
          account: terms.account.toString(),
          hash: made.hash,
          float: float.toString(),
          link,
        },
        [
          `plan ${made.plan}`,
          `bills ${c.show(price, token)} every ${span(periodSeconds)} through merchant account ${terms.account}, which the plan owns; your key cannot charge it`,
          ...(float > 0n
            ? [
                `${c.show(float, token)} of your own is in that account: Berth keeps ${feeBps / 100}% of a charge, and the plan bills only while it could give a subscriber everything back`,
              ]
            : []),
          c.tx(made.hash),
          link,
          ...(site
            ? []
            : ['put the link after the address the web app is served at, or pass that with --site']),
          `bill every subscriber that is due: berth bill run --fixed-plan ${made.plan}   (any funded key)`,
          `bill one subscriber by hand:      berth fixed-plan bill ${made.plan} <payer-id> <number>`,
          `take out what is earned:          berth fixed-plan pay-out ${made.plan}`,
        ],
      );
      return;
    }
    if (!['show', 'refund', 'cancel', 'bill', 'pay-out'].includes(action ?? '') || !plan)
      throw new UsageError(usage);
    if (!StrKey.isValidContract(plan))
      throw new UsageError('a plan is named by the address of its contract (C...)');
    if (action === 'pay-out') {
      if (payerText !== undefined) throw new UsageError(usage);
      const key = c.signer();
      const [terms, all, config] = await Promise.all([
        fixedPlanTerms(c.network, plan),
        fixedPlanFree(c.network, plan),
        c.berth.config(),
      ]);
      if (terms.merchant !== key.publicKey()) {
        throw new UsageError(
          `income of this plan is taken out by ${terms.merchant}; the key in use is ${key.publicKey()}`,
        );
      }
      // The float stays unless --all is given: without it the plan bills nobody where Berth keeps a fee.
      const float = planFloat(terms.price, Number(config.fee_bps));
      const kept = c.flags.all === true || all <= float ? 0n : float;
      const free = c.flags.all === true ? all : all > float ? all - float : 0n;
      if (free <= 0n) {
        c.print({ plan, free: '0', float: (all - free).toString() }, [
          all > 0n
            ? `nothing beyond the float of ${c.show(all, terms.token)} is free to take out yet; --all takes the float too, and the plan then bills nobody until it is put back`
            : 'nothing is free to take out yet: a charge is earned as its period passes, and freed by the next bill of the same subscription',
        ]);
        return;
      }
      const to = str(c.flags.to) ?? key.publicKey();
      const sent = await payOutFixedPlan({
        network: c.network,
        plan,
        payer: key,
        merchant: key,
        to,
        amount: free,
      });
      c.print({ hash: sent.hash, amount: free.toString(), to }, [
        `${c.show(free, terms.token)} left the contract for ${to}` +
          (kept > 0n ? `; ${c.show(kept, terms.token)} stays as the float the plan bills on` : ''),
        c.tx(sent.hash),
      ]);
      return;
    }
    if (action === 'show') {
      const [terms, record, held, free] = await Promise.all([
        fixedPlanTerms(c.network, plan),
        fixedPlanRecord(c.network, plan),
        fixedPlanHeld(c.network, plan),
        fixedPlanFree(c.network, plan),
      ]);
      const day = (seconds: number) => new Date(seconds * 1000).toISOString();
      const times = (count: number) => (count === 0 ? 'never' : count === 1 ? 'once' : `${count} times`);
      c.print({ plan, terms, record, held, free }, [
        `plan ${plan}`,
        `bills       ${c.show(terms.price, terms.token)} every ${span(terms.periodSeconds)}, through merchant account ${terms.account} of ${terms.berth}`,
        `trial       ${terms.trialSeconds ? span(terms.trialSeconds) : 'none'}, once for a paying account`,
        `undo        ${terms.undoSeconds ? `the whole charge within ${span(terms.undoSeconds)}, ${terms.maxUndos} for a paying account` : 'none'}; a cancellation returns the unused share of the period at any time`,
        `price rises after ${span(terms.noticeSeconds || 1)} of notice${terms.nextFrom ? `; ${c.show(terms.nextPrice ?? 0n, terms.token)} from ${day(terms.nextFrom)}` : ''}`,
        `since       ${day(record.since)}${terms.closed ? ', closed' : ''}`,
        `charged     ${times(record.charges)}, ${c.show(record.charged, terms.token)} in all`,
        `undone      ${times(record.undone)}; cancelled with a refund ${times(record.cancelled)}; ${c.show(record.refunded, terms.token)} returned in all`,
        `price       raised ${times(record.priceRises)}, lowered ${times(record.priceCuts)}`,
        `set aside   ${c.show(held, terms.token)} for subscribers; ${c.show(free, terms.token)} free for the merchant`,
      ]);
      return;
    }
    const number = Number(numberText);
    if (!/^\d{1,10}$/.test(numberText ?? '') || number < 1 || number > 4_294_967_295)
      throw new UsageError(usage);
    const payer = c.id(payerText);
    if (action === 'refund') {
      const [terms, refund] = await Promise.all([
        fixedPlanTerms(c.network, plan),
        fixedPlanRefundNow(c.network, plan, payer, number),
      ]);
      c.print({ plan, payer, number, refund }, [
        `cancelling subscription ${payer}/${number} now would return ${c.show(refund, terms.token)}`,
      ]);
      return;
    }
    if (action === 'bill') {
      // The key is asked for first: without one nothing is read from the network.
      const sender = c.signer();
      const [terms, sent] = await Promise.all([
        fixedPlanTerms(c.network, plan),
        billFixedPlan({ network: c.network, plan, payer: sender, subscriber: payer, number }),
      ]);
      c.print({ hash: sent.hash, amount: sent.amount.toString() }, [
        `subscription ${payer}/${number} billed ${c.show(sent.amount, terms.token)}`,
        c.tx(sent.hash),
      ]);
      return;
    }
    const key = c.signer();
    const toWallet = c.flags['to-wallet'] === true;
    const terms = await fixedPlanTerms(c.network, plan);
    const sent = await cancelFixedPlan({
      network: c.network,
      plan,
      payer: key,
      subscriber: payer,
      number,
      signer: key,
      toWallet,
    });
    c.print({ hash: sent.hash, refund: sent.refund }, [
      `subscription ${payer}/${number} ended; ${c.show(sent.refund, terms.token)} returned to ${toWallet ? 'the wallet' : `account ${payer}`}`,
      c.tx(sent.hash),
    ]);
  },

  async purse(c, [action]) {
    const usage =
      'usage: berth purse show|budget|stop|resume --purse <contract> [--wallet <address>] [--limit <x> --every <period> | --clear]';
    if (!['show', 'budget', 'stop', 'resume'].includes(action ?? '')) throw new UsageError(usage);
    const purse = str(c.flags.purse);
    if (!purse || !StrKey.isValidContract(purse)) {
      throw new UsageError('--purse must be the address of a purse contract (C...)');
    }
    const token = c.token();
    if (action === 'show') {
      const wallet = str(c.flags.wallet) ?? c.signer().publicKey();
      const [budget, stopped, accounts] = await Promise.all([
        purseBudget(c.network, { purse, wallet, token }),
        purseStopped(c.network, purse, wallet),
        purseAccountsOf(c.network, purse, wallet),
      ]);
      c.print({ purse, wallet, budget, stopped, accounts }, [
        `wallet ${wallet}`,
        budget
          ? `budget      ${c.show(budget.limit, token)} every ${span(budget.periodSeconds)} for all subscriptions together; ${c.show(budget.used, token)} used since ${new Date(budget.from * 1000).toISOString()}`
          : `budget      none in ${c.tokenName(token)}: only each subscription's own limit and the allowance bound it`,
        stopped ? 'stopped     everything paid from this wallet is stopped' : 'stopped     no',
        `accounts    ${accounts.length ? accounts.join(', ') : 'none enrolled'}`,
      ]);
      return;
    }
    const wallet = c.signer();
    if (action === 'budget') {
      if (c.flags.clear === true) {
        const sent = await clearPurseBudget({ network: c.network, purse, payer: wallet, wallet, token });
        c.print({ hash: sent.hash }, ['the budget is removed', c.tx(sent.hash)]);
        return;
      }
      if (!str(c.flags.limit) || !str(c.flags.every)) throw new UsageError(usage);
      const limit = c.amount(str(c.flags.limit));
      const periodSeconds = duration(str(c.flags.every));
      const sent = await setPurseBudget({
        network: c.network,
        purse,
        payer: wallet,
        wallet,
        token,
        limit,
        periodSeconds,
      });
      c.print({ hash: sent.hash }, [
        `at most ${c.show(limit, token)} every ${span(periodSeconds)} leaves this wallet for all its subscriptions together`,
        c.tx(sent.hash),
      ]);
      return;
    }
    const sent = await (action === 'stop' ? stopPurse : resumePurse)({
      network: c.network,
      purse,
      payer: wallet,
      wallet,
    });
    c.print({ hash: sent.hash }, [
      action === 'stop'
        ? 'stopped: nothing is paid from this wallet through the purse until it resumes'
        : 'resumed: charges are paid from this wallet again',
      c.tx(sent.hash),
    ]);
  },

  async notify(c, [mode]) {
    if (mode !== 'once' && mode !== 'run')
      throw new UsageError('usage: berth notify once|run --url ... --secret ...');
    const url = str(c.flags.url);
    const secret = str(c.flags.secret) ?? c.env.BERTH_WEBHOOK_SECRET;
    if (!url || !/^https?:\/\//.test(url)) throw new UsageError('--url must be an http(s) address');
    if (!secret) throw new UsageError('--secret is required (or set BERTH_WEBHOOK_SECRET)');
    const types = str(c.flags.types);
    const unknown =
      types === undefined || types === 'all'
        ? []
        : types.split(',').filter((type) => !EVENT_TYPES.includes(type));
    if (unknown.length > 0) {
      throw new UsageError(
        `--types names ${unknown.map((type) => `"${type}"`).join(', ')}, which the contract never writes; the types are ${EVENT_TYPES.join(', ')}`,
      );
    }
    const notifier = new Notifier({
      rpcUrl: c.network.rpcUrl,
      contractId: c.contractId,
      url,
      secret,
      types: types === undefined ? DEFAULT_TYPES : types === 'all' ? ['*'] : types.split(','),
      startLedger: str(c.flags['from-ledger']) ? c.number('from-ledger') : await c.berth.since(),
      store: fileStore(str(c.flags.state) ?? join(c.dir, `notifier-${c.contractId.slice(0, 8)}.json`)),
      log: (line) => c.out(`${new Date().toISOString().slice(11, 19)} ${line}`),
    });
    if (mode === 'once') {
      const round = await notifier.round();
      c.print({ ...round, pending: notifier.pending }, [
        `${round.read} new event(s): ${round.delivered} delivered, ${round.failed} failed and kept, ` +
          `${round.waiting} waiting for a later try, ${round.dropped} given up`,
      ]);
      return;
    }
    const seconds = c.number('interval', 5, 1);
    const stop = new AbortController();
    process.once('SIGINT', () => stop.abort());
    process.once('SIGTERM', () => stop.abort());
    c.out(`sending notices for ${c.contractId} to ${url}, every ${seconds}s, Ctrl-C stops`);
    await notifier.run(seconds * 1000, stop.signal);
  },

  async attest(c, [mode]) {
    if (mode !== 'once' && mode !== 'run') throw new UsageError('usage: berth attest once|run');
    const berth = c.signing;
    const attester = new Attester({
      berth,
      store: fileStore(
        str(c.flags.state) ??
          join(
            c.dir,
            `attester-${berth.contractId.slice(0, 8)}-${berth.signer!.publicKey().slice(0, 8)}.json`,
          ),
      ),
      log: (line) => c.out(`${new Date().toISOString().slice(11, 19)} ${line}`),
    });
    if (mode === 'once') {
      const result = await attester.round({ rescan: c.flags.rescan === true });
      c.print(
        { ...result, refused: result.refused.map((r) => ({ tx: r.deposit.event.txHash, reason: r.reason })) },
        [
          `${result.seen} deposit(s) read, ${result.known} already known: ${result.credited} credited, ${result.pending} pending, ` +
            `${result.recorded} waiting for other attesters, ${result.retrying} to retry, ` +
            `${result.refused.length} refused, ${result.finalized} finalized`,
        ],
      );
      return;
    }
    const seconds = c.number('interval', 5, 1);
    const stop = new AbortController();
    process.once('SIGINT', () => stop.abort());
    process.once('SIGTERM', () => stop.abort());
    c.out(
      `attesting for ${berth.contractId} as ${berth.signer!.publicKey()}, every ${seconds}s, Ctrl-C stops`,
    );
    await attester.run(seconds * 1000, stop.signal, c.number('rescan-every', 120));
  },

  async deposits(c) {
    const report = await audit({ berth: c.berth });
    c.print(
      report.deposits.map((d) => ({ ...d.deposit, verdict: d.verdict, claimHash: d.claimHash })),
      [
        `deposits between ledgers ${report.fromLedger} and ${report.toLedger}`,
        ...report.deposits.map(
          (d) =>
            `${d.deposit.event.txHash.slice(0, 12)}  ${d.verdict.padEnd(10)} ${c.show(d.deposit.amount, d.deposit.token).padStart(18)}  ` +
            (d.deposit.id === undefined ? 'no id, house account' : c.describeId(d.deposit.id)),
        ),
        ...report.direct.map(
          (d) =>
            `${d.event.txHash.slice(0, 12)}  ${'direct'.padEnd(10)} ${c.show(d.amount, d.token).padStart(18)}  through the contract`,
        ),
      ],
    );
  },

  async finalize(c, [txHash]) {
    const deposit = await findDeposit(c, txHash);
    const sent = await c.signing.finalize(toEventRef(deposit.event));
    c.print({ hash: sent.hash }, [`credited ${c.show(deposit.amount, deposit.token)}`, c.tx(sent.hash)]);
  },

  async reject(c, [txHash]) {
    let found: Deposit | undefined;
    try {
      found = await findDeposit(c, txHash);
    } catch (error) {
      if (!(error instanceof UsageError) || !error.message.startsWith('no deposit')) throw error;
    }
    if (!found) {
      // No deposit in that transaction: a claim that says there is one is false.
      const claim = await findWaitingClaim(c, txHash!);
      if (!claim) {
        throw new UsageError(
          `no deposit to this contract in transaction ${txHash}, and no waiting claim that names it or was made in it`,
        );
      }
      const sent = await c.signing.reject(claim.event);
      c.print({ hash: sent.hash, matchedLedger: false, madeIn: claim.madeIn, names: claim.names }, [
        `rejected the pending claim made in transaction ${claim.madeIn}`,
        `it names transaction ${claim.names}, which holds no deposit to this contract: the claim was false`,
        c.tx(sent.hash),
      ]);
      return;
    }
    const deposit = found;
    const receipt = await c.berth.receipt(toEventRef(deposit.event));
    if (!receipt || receipt.status !== ReceiptStatus.Pending) {
      throw new UsageError('only a pending deposit can be rejected');
    }
    const sent = await c.signing.reject(toEventRef(deposit.event));
    const honest = Buffer.from(receipt.claim_hash).toString('hex') === claimHash(toClaim(deposit));
    c.print({ hash: sent.hash, matchedLedger: honest }, [
      `rejected the pending claim for ${deposit.event.txHash}`,
      honest
        ? `note: that claim matched the ledger. Until "berth reinstate ${deposit.event.txHash.slice(0, 12)}" the deposit cannot be credited`
        : 'the rejected claim did not match the ledger; the true deposit can still be attested',
      c.tx(sent.hash),
    ]);
  },

  async reinstate(c, [txHash]) {
    const deposit = await findDeposit(c, txHash);
    const hash = claimHash(toClaim(deposit));
    if (!(await c.berth.isRejected(hash)))
      throw new UsageError('the true claim for this deposit is not rejected');
    const sent = await c.signing.reinstate(hash);
    c.print({ hash: sent.hash, claimHash: hash }, [
      `attesters can report ${c.show(deposit.amount, deposit.token)} from ${deposit.event.txHash.slice(0, 12)} again`,
      'a running attester picks it up at its next rescan, or run "berth attest once --rescan"',
      c.tx(sent.hash),
    ]);
  },

  async audit(c) {
    const report = await audit({ berth: c.berth, tokens: [c.token()] });
    const count = (verdict: string) => report.deposits.filter((d) => d.verdict === verdict).length;
    c.print(report, [
      `audit of ${report.contractId}, ledgers ${report.fromLedger} to ${report.toLedger}`,
      `deposits on the ledger: ${report.deposits.length} from outside, ${report.direct.length} through the contract`,
      `  credited as the ledger shows   ${count('credited')}`,
      `  pending in the window          ${count('pending')}`,
      `  not reported yet               ${count('unreported')}`,
      `  refused by the admin           ${count('rejected')}`,
      `  credited differently (BAD)     ${count('MISMATCH')}`,
      `receipts without a deposit (BAD) ${report.unexplained.length}`,
      ...report.unexplained.map(
        (one) =>
          `  ${c.show(one.amount, one.token)} for ${c.describeId(one.id)}, accepted in transaction ${one.txHash}`,
      ),
      ...(report.unexplained.length > 0
        ? [
            '  while such a claim still waits in the challenge window, "berth reject <that transaction>" refuses it',
          ]
        : []),
      ...(report.beyond.length > 0
        ? [
            `receipts for deposits before ledger ${report.fromLedger}, older than the events the RPC keeps: ` +
              `${report.beyond.length}, of which ${report.beyond.filter((one) => one.archive === 'matches').length} ` +
              `match the transaction in the ledger's archive and the rest could not be compared`,
          ]
        : []),
      ...report.books.map(
        (b) =>
          `${c.tokenName(b.token)}: holds ${c.show(b.held)}, owes ${c.show(b.owed)}, surplus ${c.show(b.surplus)}` +
          (b.unreported > 0n ? ` (${c.show(b.unreported)} of it deposits not credited)` : ''),
      ),
      ...report.problems.map((p) => `PROBLEM: ${p}`),
      report.ok ? 'OK: nothing contradicts the ledger' : 'FAILED',
    ]);
    if (!report.ok) process.exitCode = 2;
  },

  async pause(c) {
    const sent = await c.signing.setPaused(true);
    c.print({ hash: sent.hash }, ['paused: no balance moves until "berth resume"', c.tx(sent.hash)]);
  },

  async resume(c) {
    const sent = await c.signing.setPaused(false);
    c.print({ hash: sent.hash }, ['resumed', c.tx(sent.hash)]);
  },

  async 'set-config'(c) {
    const old = await c.berth.config();
    const config = {
      threshold: c.number('threshold', old.threshold),
      maturity_ledgers: c.number('maturity', old.maturity_ledgers),
      fee_bps: c.number('fee-bps', old.fee_bps),
      fee_account: str(c.flags['fee-account']) ? c.id(str(c.flags['fee-account'])) : old.fee_account,
      open_registration:
        c.flags.open === true ? true : c.flags.closed === true ? false : old.open_registration,
    };
    const sent = await c.signing.setConfig(config);
    c.print({ config, hash: sent.hash }, ['settings changed', c.tx(sent.hash)]);
  },

  async 'set-attesters'(c, addresses) {
    if (addresses.length === 0) throw new UsageError('usage: berth set-attesters <addr>... --threshold <n>');
    const list = addresses.map((a) => c.address(a));
    const sent = await c.signing.setAttesters(list, c.number('threshold'));
    c.print({ attesters: list, hash: sent.hash }, [`${list.length} attester(s) set`, c.tx(sent.hash)]);
  },

  async 'propose-admin'(c, [address]) {
    if (!address) throw new UsageError('usage: berth propose-admin <address>');
    const sent = await c.signing.proposeAdmin(c.address(address));
    c.print({ hash: sent.hash }, [`${c.address(address)} can now accept the admin role`, c.tx(sent.hash)]);
  },

  async 'accept-admin'(c) {
    const sent = await c.signing.acceptAdmin();
    c.print({ hash: sent.hash }, ['admin role taken over', c.tx(sent.hash)]);
  },

  async upgrade(c) {
    const admin = c.signer();
    let wasmHash = str(c.flags['wasm-hash']);
    let wasm: Buffer | undefined;
    if (!wasmHash) {
      const file =
        str(c.flags.wasm) ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'wasm', 'berth.wasm');
      wasm = readFileSync(file);
      wasmHash = codeHashOf(wasm);
    }
    // The guardian's word first: without it the call is refused, and code uploaded for it would be paid for nothing.
    const payload = hexArg(() => upgradePayload(wasmHash));
    const signature = await guardianSignature(c, GuardianAction.Upgrade, payload, 'replace the code');
    if (!(await codeExists(c.network, wasmHash))) {
      if (!wasm) {
        throw new UsageError(
          `no code with hash ${wasmHash} is uploaded on ${c.network.name}; pass --wasm <file> to upload it`,
        );
      }
      await uploadWasm({ network: c.network, deployer: admin, wasm });
      if (!c.json) c.out(`code uploaded, hash ${wasmHash}`);
    }
    const sent = await c.signing.upgrade(wasmHash, signature);
    c.print({ wasmHash, guardian: signature !== undefined, hash: sent.hash }, [
      `the contract now runs code ${wasmHash}`,
      signature ? 'signed by the admin and by the guardian key' : 'signed by the admin',
      c.tx(sent.hash),
    ]);
  },

  async guardian(c, [action, first, second]) {
    const usage = 'usage: berth guardian new <name> | show | set <name> | remove | sign <what> ...';
    if (action === 'new') {
      if (!first) throw new UsageError('usage: berth guardian new <name>');
      const key = c.newGuardian(first);
      c.print({ name: first, keyHash: guardianKeyHash(key.publicKey), file: c.guardianFile(first) }, [
        `guardian key "${first}": ${guardianKeyHash(key.publicKey)}`,
        `secret stored in ${c.guardianFile(first)}`,
        'it needs no account and no funds; keep a copy of the file somewhere the admin key is not',
      ]);
      return;
    }
    if (action === 'show') {
      const [state, recovery, ledger] = await Promise.all([
        c.berth.guardian(),
        c.berth.recovery(),
        latestLedger(c.network),
      ]);
      c.print({ guardian: state ?? null, recovery: recovery ?? null, ledger }, [
        state
          ? `guardian key ${state.keyHash}`
          : 'no guardian key: the admin key alone replaces the code, and nothing brings a lost admin key back',
        ...(state
          ? [
              `a recovery waits ${state.delayLedgers} ledgers (${roughly(state.delayLedgers * 5)})`,
              `its next signature carries number ${state.nonce}`,
            ]
          : []),
        ...(recovery ? [recoveryLine(recovery, ledger)] : []),
      ]);
      return;
    }
    if (action === 'set' || action === 'remove') {
      if (action === 'set' && !first)
        throw new UsageError('usage: berth guardian set <name> [--delay <ledgers>]');
      const key = action === 'set' ? c.loadGuardian(first!).publicKey : null;
      const delay = action === 'set' ? c.number('delay', 17_280) : 0;
      if (delay > MAX_RECOVERY_DELAY) {
        throw new UsageError(`--delay is at most ${MAX_RECOVERY_DELAY} ledgers (30 days)`);
      }
      c.signer();
      const signature = await guardianSignature(
        c,
        GuardianAction.SetGuardian,
        setGuardianPayload(key, delay),
        action === 'set' ? 'put another one in' : 'take it away',
      );
      if (action === 'remove' && !signature) throw new UsageError('this contract has no guardian key');
      const sent = await c.signing.setGuardian(key, delay, signature);
      c.print({ keyHash: key ? guardianKeyHash(key) : null, delayLedgers: delay, hash: sent.hash }, [
        key
          ? `guardian key set: ${guardianKeyHash(key)}`
          : 'guardian key removed: the admin key alone replaces the code again',
        ...(key
          ? [
              "from now on the code changes only with this key's signature beside the admin's",
              `it can move the admin role to a new address after ${delay} ledgers (${roughly(delay * 5)})`,
            ]
          : []),
        c.tx(sent.hash),
      ]);
      return;
    }
    if (action === 'sign') {
      const name = str(c.flags.guardian);
      if (!name) throw new UsageError('guardian sign needs --guardian <name>, the key that signs');
      const key = c.loadGuardian(name);
      let what: GuardianAction;
      let payload: Uint8Array;
      let words: string;
      if (first === 'upgrade' && second) {
        what = GuardianAction.Upgrade;
        payload = hexArg(() => upgradePayload(second));
        words = `replacing the code with ${second}`;
      } else if (first === 'set' && second) {
        const next = second === 'none' ? null : c.loadGuardian(second).publicKey;
        const delay = next ? c.number('delay', 17_280) : 0;
        what = GuardianAction.SetGuardian;
        payload = setGuardianPayload(next, delay);
        words = next
          ? `putting key ${guardianKeyHash(next)} in as guardian with a delay of ${delay} ledgers`
          : 'removing the guardian key';
      } else if (first === 'recover' && second) {
        what = GuardianAction.Recover;
        payload = recoverPayload(c.address(second));
        words = `moving the admin role to ${c.address(second)}`;
      } else {
        throw new UsageError(
          'usage: berth guardian sign upgrade <wasm-hash> | set <name|none> [--delay n] | recover <new-admin>',
        );
      }
      // With the number given, nothing is asked of the network: the key can sign on a machine that is never online.
      let nonce: number;
      if (str(c.flags.nonce) !== undefined) {
        nonce = c.number('nonce');
      } else {
        try {
          nonce = (await c.berth.guardian())?.nonce ?? 0;
        } catch (error) {
          if (
            /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network/i.test(
              String((error as Error)?.message ?? error),
            )
          ) {
            throw new UsageError(
              'the network could not be reached to read the number the signature has to carry; to sign offline, pass --nonce <n> (the number "berth guardian show" prints) with --contract',
            );
          }
          throw error;
        }
      }
      const message = guardianMessage({
        networkPassphrase: c.network.networkPassphrase,
        contractId: c.contractId,
        action: what,
        nonce,
        payload,
      });
      const signature = encodeGuardianProof(guardianProof(key.seed, message));
      const out = str(c.flags.out);
      if (out) writeFileSync(out, signature + '\n');
      c.print(
        { for: words, contract: c.contractId, network: c.network.name, nonce, proof: signature },
        out
          ? [
              `signed for ${words}`,
              `on ${c.contractId} (${c.network.name}), number ${nonce}`,
              `proof written to ${out}; pass it as --proof ${out}`,
            ]
          : [signature],
      );
      return;
    }
    throw new UsageError(usage);
  },

  async recover(c, [action, address]) {
    if (action === 'start') {
      if (!address) throw new UsageError('usage: berth recover start <new-admin> --guardian <name>');
      const newAdmin = c.address(address);
      if (newAdmin === c.contractId) {
        throw new UsageError('the contract cannot be its own admin: it has no key to sign with');
      }
      c.signer();
      const state = await c.berth.guardian();
      if (!state)
        throw new UsageError('this contract has no guardian key, so there is nothing to recover with');
      const signature = await guardianSignature(
        c,
        GuardianAction.Recover,
        recoverPayload(newAdmin),
        'start a recovery',
      );
      const sent = await c.signing.startRecovery(newAdmin, signature!);
      c.print({ newAdmin, readyLedger: sent.value, hash: sent.hash }, [
        `recovery started: ${newAdmin} becomes admin`,
        `"berth recover finish" goes through from ledger ${sent.value} (${roughly(state.delayLedgers * 5)} from now)`,
        c.tx(sent.hash),
      ]);
      return;
    }
    if (action === 'finish') {
      c.signer();
      const [recovery, ledger] = await Promise.all([c.berth.recovery(), latestLedger(c.network)]);
      if (!recovery) throw new UsageError('no recovery is under way');
      if (ledger + 1 < recovery.readyLedger) throw new UsageError(recoveryLine(recovery, ledger));
      const sent = await c.signing.finishRecovery();
      c.print({ admin: recovery.newAdmin, hash: sent.hash }, [
        `the admin is now ${recovery.newAdmin}`,
        c.tx(sent.hash),
      ]);
      return;
    }
    throw new UsageError('usage: berth recover start <new-admin> | finish');
  },

  async demo(c) {
    await demo(c);
  },

  async verify(c, [file]) {
    await verify(c, file);
  },
};
