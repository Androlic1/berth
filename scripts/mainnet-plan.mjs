// Puts one small standing plan on MAINNET, for the page "#/mainnet" of the
// site: 0.1 XLM every 30 days, written in a plan contract that owns its
// merchant account in the Berth contract that is on mainnet already. This
// spends real XLM, almost all of it on storing the plan's code.
//
//   npm run build
//   node scripts/mainnet-plan.mjs                       # dry run: sends nothing, prints every fee
//   node scripts/mainnet-plan.mjs --send --key-file <file> --max-total 37
//
// Without --send nothing is signed and nothing is sent; only the public
// address is needed (--address, the mainnet deployer unless given). Each
// step is simulated against mainnet and its fee printed. A step that needs
// one before it (the plan cannot be made before its code is uploaded) cannot
// be simulated yet; for those the expected fee and the most the step may
// cost are printed, and said to be that.
//
// With --send the same list is printed with its total first. Nothing is
// sent unless --max-total is given and the total, counting every step at
// the most it may cost, is inside it, and the account holds enough beyond
// the 1 XLM the network keeps in every account. Each step is then simulated
// again right before it is signed, and refused if its fee is above the most
// that step may cost.
//
// It can be stopped and run again at any point. Before each step it reads
// the ledger to see whether that step is done (the code is there, the plan
// exists, the float is in, the subscription was billed, it was cancelled)
// and skips it if so; nothing is paid twice. Transaction hashes are kept in
// .berth/mainnet-plan-state.json, which git ignores.
//
// The key is read from --key-file (a file holding one S... secret) or from
// BERTH_MAINNET_SECRET. It is never printed and never written anywhere.
//
// --with-purse also uploads the purse code and makes one purse for the
// contract (about 25 XLM more). The mainnet page does not use it.
//
// --rehearse-on-testnet --out <dir> runs the very same steps against the
// testnet reference deployment with a testnet key, and writes its state and
// both files into <dir> and nowhere else: a way to run the sending path end
// to end without real money. Testnet prices storage differently, so each
// step may cost a hundred times more there.
//
// When every step is done it writes packages/cli/mainnet-plan.json, which
// `npm run verify:mainnet` and `npm run judge` check,
// apps/web/src/mainnet-plan.ts, which turns the mainnet page on, and the
// passage about the plan in docs/DEPLOYMENTS.md.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Address,
  Contract,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import {
  Berth,
  MAINNET,
  TESTNET,
  buildCall,
  codeExists,
  contractCodeHash,
  contractCreatedBy,
  fixedPlanBill,
  fixedPlanRecord,
  fixedPlanTerms,
  nativeToken,
} from '@berth/sdk';

const at = (path) => new URL(`../${path}`, import.meta.url);
const rehearsal = process.argv.includes('--rehearse-on-testnet');
const network = rehearsal ? TESTNET : MAINNET;
const token = nativeToken(network);
const server = new rpc.Server(network.rpcUrl);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();
const xlm = (stroops) => (Number(stroops) / 1e7).toFixed(7);
/** The same without the zeros at the end: 0.1. */
const amount = (units) => xlm(units).replace(/\.?0+$/, '');
const stroops = (text) => BigInt(Math.round(Number(text) * 1e7));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- what is made -----------------------------------------------------------

/** 0.1 XLM every 30 days: small enough that nobody risks anything; the network's fees are larger than the price. */
const PRICE = 1_000_000n;
const PERIOD = 30 * 86_400;
/** A higher price could be charged only a week after it was announced, and never above a subscriber's own limit. */
const NOTICE = 7 * 86_400;
/**
 * The merchant's own money in the plan's account. With Berth's fee at zero, as it is on mainnet, a refund
 * needs none; if a fee were ever set, the plan would cover it on what it gives back out of this.
 */
const FLOAT = 1_000_000n;
/** What every Stellar account must keep and cannot spend. */
const RESERVE = 10_000_000n;
/** Offered on top of the resource fee for being included in a ledger. */
const INCLUSION = '1000';

// ---- arguments --------------------------------------------------------------

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const known = [
  '--send',
  '--dry-run',
  '--with-purse',
  '--key-file',
  '--max-total',
  '--address',
  '--rehearse-on-testnet',
  '--out',
  '--help',
];
for (const [i, arg] of args.entries()) {
  if (
    arg.startsWith('--')
      ? !known.includes(arg)
      : !['--key-file', '--max-total', '--address', '--out'].includes(args[i - 1])
  ) {
    console.error(`unknown argument ${arg}; see the head of scripts/mainnet-plan.mjs`);
    process.exit(2);
  }
}
if (flag('--help')) {
  console.log(readFileSync(at('scripts/mainnet-plan.mjs'), 'utf8').split('\nimport ')[0]);
  process.exit(0);
}
if (flag('--send') && flag('--dry-run')) {
  console.error('--send and --dry-run exclude each other');
  process.exit(2);
}
const sending = flag('--send');
const withPurse = flag('--with-purse');

if (rehearsal && !value('--out')) {
  console.error('--rehearse-on-testnet needs --out <dir>, where its state and files are written');
  process.exit(2);
}
if (!rehearsal && value('--out')) {
  console.error('--out is for --rehearse-on-testnet only');
  process.exit(2);
}
/** Where a file of this run is kept: in the repository, or all in one directory for a rehearsal. */
const out = (path) =>
  rehearsal ? new URL(`${path.split('/').pop()}`, `file://${resolve(value('--out'))}/`) : at(path);
const main = JSON.parse(
  readFileSync(at(rehearsal ? 'packages/cli/reference.json' : 'packages/cli/mainnet.json'), 'utf8'),
);
if (main.network !== network.name)
  throw new Error(`the record of the ${network.name} contract names another network`);
const contract = main.contract;
const berth = new Berth({ contractId: contract, network });

let key;
if (sending || value('--key-file')) {
  const file = value('--key-file');
  const secret = (file ? readFileSync(file, 'utf8') : (process.env.BERTH_MAINNET_SECRET ?? '')).trim();
  if (!secret) {
    console.error('--send needs the key: --key-file <file with one S... secret> or BERTH_MAINNET_SECRET');
    process.exit(2);
  }
  try {
    key = Keypair.fromSecret(secret);
  } catch {
    console.error('the key given is not a Stellar secret key (S...)');
    process.exit(2);
  }
}
const deployer =
  key?.publicKey() ??
  value('--address') ??
  (rehearsal ? undefined : 'GBFQZE2VOAUV6IGSV6MZLUZD4XYJWA7OW3VKQBGBQMQ6JT44YXPWPWQY');
if (!deployer) {
  console.error('a rehearsal needs --address or --key-file');
  process.exit(2);
}

// ---- what was sent before ---------------------------------------------------

const statePath = out('.berth/mainnet-plan-state.json');
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { deployer, steps: {} };
if (state.deployer !== deployer) {
  console.error(
    `${fileURLToPath(statePath)} was written for ${state.deployer}, and this run is for ${deployer}. ` +
      'The plan’s address follows from the key that makes it; use the same key, or move that file away to start anew.',
  );
  process.exit(2);
}
const save = () => {
  mkdirSync(new URL('.', statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
};

// ---- the ledger -------------------------------------------------------------

const plain = (value) =>
  JSON.parse(JSON.stringify(value, (_, x) => (typeof x === 'bigint' ? x.toString() : x)));
/** The XLM an account holds, in stroops; undefined when there is no such account. */
async function balanceOf(address) {
  const found = await server.getLedgerEntries(
    xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() }),
    ),
  );
  const entry = found.entries[0];
  return entry ? BigInt(plain(entry.val).account.balance) : undefined;
}

const planWasm = readFileSync(at('packages/cli/wasm/berth_plan.wasm'));
const purseWasm = readFileSync(at('packages/cli/wasm/berth_purse.wasm'));
const planCode = sha256(planWasm).toString('hex');
const purseCode = sha256(purseWasm).toString('hex');
const planSalt = sha256(Buffer.from('berth mainnet demo plan 1'));
const purseSalt = sha256(Buffer.from('berth mainnet purse 1'));
const plan = contractCreatedBy(network, deployer, planSalt.toString('hex'));
const purse = contractCreatedBy(network, deployer, purseSalt.toString('hex'));

const exists = async (address) => (await contractCodeHash(network, address)) !== undefined;
/** The plan's merchant account, once the plan exists. */
const planAccount = async () =>
  (await exists(plan)) ? (await fixedPlanTerms(network, plan)).account : undefined;
/** The deployer's own account in Berth, which pays in the one rehearsal. */
const ownAccount = async () => (await berth.accountsOf(deployer))[0];
/** The deployer's subscription to the plan, once agreed. */
async function ownSubscription() {
  const [payer, merchant] = await Promise.all([ownAccount(), planAccount()]);
  if (payer === undefined || merchant === undefined) return undefined;
  const found = (await berth.subscriptions(payer)).find((s) => s.subscription.merchant === merchant);
  return found ? { payer, ...found } : undefined;
}

/** A transaction of one operation, simulated and given its fee and footprint. Nothing is signed. */
async function prepared(operation) {
  const tx = new TransactionBuilder(await server.getAccount(deployer), {
    fee: INCLUSION,
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(180)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error.split('\n')[0]);
  return rpc.assembleTransaction(tx, sim).build();
}
/** One call of Berth or of the plan, built as the site builds it for a wallet. */
const called = async (call) =>
  TransactionBuilder.fromXDR(
    await buildCall({ network, contractId: contract, from: deployer, validFor: 180 }, call),
    network.networkPassphrase,
  );
const scv = (value, type) => nativeToScVal(value, { type });

// ---- the steps --------------------------------------------------------------
//
// `done` reads the ledger; `build` makes the transaction, and throws while a
// step before it is missing; `about` is the fee expected and `most` the fee
// above which the step is refused, both in XLM; `moves` is XLM that leaves
// the wallet besides the fee.

/** The most a step may cost, in stroops. Testnet prices storage up to a hundred times higher. */
const mostOf = (step) => stroops(step.most) * (rehearsal ? 100n : 1n);
const steps = [
  {
    id: 'upload-plan',
    what: `The plan’s code is stored on the ledger (${planWasm.length} bytes, sha256 ${planCode.slice(0, 8)}…)`,
    about: '33.72',
    most: '40',
    done: () => codeExists(network, planCode),
    build: () => prepared(Operation.uploadContractWasm({ wasm: planWasm })),
  },
  {
    id: 'make-plan',
    what: `A plan is made: ${amount(PRICE)} XLM every 30 days, no trial, a week of notice before a higher price`,
    about: '0.25',
    most: '1',
    does: { kind: 'deploy', of: plan },
    done: () => exists(plan),
    build: () =>
      prepared(
        Operation.createCustomContract({
          address: Address.fromString(deployer),
          wasmHash: Buffer.from(planCode, 'hex'),
          salt: planSalt,
          constructorArgs: [
            new Address(contract).toScVal(),
            new Address(token).toScVal(),
            new Address(deployer).toScVal(),
            scv(PRICE, 'i128'),
            scv(PERIOD, 'u64'),
            scv(0, 'u64'),
            scv(0, 'u64'),
            scv(NOTICE, 'u64'),
            scv(0, 'u64'),
            scv(0, 'u32'),
          ],
        }),
      ),
  },
  {
    id: 'float',
    what: `The merchant puts ${amount(FLOAT)} XLM of its own into the plan’s account`,
    about: '0.06',
    most: '0.5',
    moves: FLOAT,
    does: { kind: 'call', fn: 'deposit' },
    done: async () => {
      const account = await planAccount();
      if (account === undefined) return false;
      // The steps run in order, so a subscription to the plan means the float went in before it. The balance
      // alone would not say: a refund, or a fee of Berth's, can take it below the float again.
      return (
        state.steps.float?.hash !== undefined ||
        (await ownSubscription()) !== undefined ||
        (await berth.balance(account, token)) >= FLOAT
      );
    },
    build: async () => {
      const account = await planAccount();
      if (account === undefined) throw new Error('the plan is not made yet');
      return called({ call: 'deposit', to: account, token, amount: FLOAT });
    },
  },
  // One run of what the page asks a visitor's wallet to do, with the deployer's own account: it shows that
  // the plan works before anyone is sent to it, and measures what each signature costs.
  {
    id: 'open',
    what: 'The deployer opens an account in Berth to pay from',
    about: '0.05',
    most: '0.5',
    does: { kind: 'call', fn: 'open_account' },
    done: async () => (await ownAccount()) !== undefined,
    build: () => called({ call: 'open_account' }),
  },
  {
    id: 'deposit',
    what: `It pays ${amount(PRICE)} XLM into that account`,
    about: '0.06',
    most: '0.5',
    moves: PRICE,
    does: { kind: 'call', fn: 'deposit' },
    done: async () => {
      const own = await ownAccount();
      if (own === undefined) return false;
      const agreed = await ownSubscription();
      // Once the subscription was billed the money has been used; before that the account must hold the price.
      return (
        (agreed !== undefined && agreed.subscription.charged_total > 0n) ||
        (await berth.balance(own, token)) >= PRICE
      );
    },
    build: async () => {
      const own = await ownAccount();
      if (own === undefined) throw new Error('the account is not open yet');
      return called({ call: 'deposit', to: own, token, amount: PRICE });
    },
  },
  {
    id: 'subscribe',
    what: `It signs a limit for the plan: at most ${amount(PRICE)} XLM every 30 days`,
    about: '0.12',
    most: '0.5',
    does: { kind: 'call', fn: 'subscribe' },
    done: async () => (await ownSubscription()) !== undefined,
    build: async () => {
      const [payer, merchant] = await Promise.all([ownAccount(), planAccount()]);
      if (payer === undefined || merchant === undefined)
        throw new Error('the plan and the account are not both there yet');
      return called({ call: 'subscribe', payer, merchant, token, limit: PRICE, periodSeconds: PERIOD });
    },
  },
  {
    id: 'bill',
    what: `The plan bills its price, ${amount(PRICE)} XLM`,
    about: '0.15',
    most: '1',
    does: { kind: 'call', fn: 'bill', of: plan },
    done: async () => {
      const agreed = await ownSubscription();
      return agreed !== undefined && agreed.subscription.charged_total > 0n;
    },
    build: async () => {
      const agreed = await ownSubscription();
      if (!agreed) throw new Error('nothing is subscribed yet');
      return called({ call: 'plan_bill', plan, payer: agreed.payer, number: agreed.number });
    },
  },
  {
    id: 'cancel',
    what: 'The subscriber cancels; the plan returns the unused part of the 30 days to the wallet',
    about: '0.15',
    most: '1',
    does: { kind: 'call', fn: 'cancel_out', of: plan },
    done: async () => {
      const agreed = await ownSubscription();
      return agreed !== undefined && agreed.subscription.charged_total > 0n && !agreed.subscription.active;
    },
    build: async () => {
      const agreed = await ownSubscription();
      if (!agreed || agreed.subscription.charged_total === 0n) throw new Error('nothing was billed yet');
      return called({
        call: 'plan_cancel',
        plan,
        payer: agreed.payer,
        number: agreed.number,
        toWallet: true,
      });
    },
  },
];
if (withPurse) {
  steps.push(
    {
      id: 'upload-purse',
      what: `The purse’s code is stored on the ledger (${purseWasm.length} bytes, sha256 ${purseCode.slice(0, 8)}…)`,
      about: '24.67',
      most: '30',
      done: () => codeExists(network, purseCode),
      build: () => prepared(Operation.uploadContractWasm({ wasm: purseWasm })),
    },
    {
      id: 'make-purse',
      what: 'A purse is made for this contract',
      about: '0.15',
      most: '1',
      does: { kind: 'deploy', of: purse },
      done: () => exists(purse),
      build: () =>
        prepared(
          Operation.createCustomContract({
            address: Address.fromString(deployer),
            wasmHash: Buffer.from(purseCode, 'hex'),
            salt: purseSalt,
            constructorArgs: [new Address(contract).toScVal()],
          }),
        ),
    },
  );
}

// ---- how long what is stored lives ------------------------------------------

/** Ledgers until an entry is archived, and what extending it to `days` from now would cost; for the report. */
async function rent() {
  const latest = (await server.getLatestLedger()).sequence;
  const day = 17_280;
  const lines = [];
  const look = async (name, keyOf, extendTo) => {
    const entry = (await server.getLedgerEntries(keyOf)).entries[0];
    if (!entry?.liveUntilLedgerSeq) return;
    const left = (entry.liveUntilLedgerSeq - latest) / day;
    let cost = '';
    try {
      const tx = new TransactionBuilder(await server.getAccount(deployer), {
        fee: INCLUSION,
        networkPassphrase: network.networkPassphrase,
      })
        .addOperation(Operation.extendFootprintTtl({ extendTo: extendTo * day }))
        .setSorobanData(new SorobanDataBuilder().setReadOnly([keyOf]).build())
        .setTimeout(180)
        .build();
      const sim = await server.simulateTransaction(tx);
      if (!rpc.Api.isSimulationError(sim))
        cost = `; keeping it until ${extendTo} days from now would cost ${xlm(sim.minResourceFee)} XLM today`;
    } catch {
      // Said without the price.
    }
    lines.push(`  ${name}: ${left.toFixed(0)} days left${cost}`);
  };
  const codeKey = (hash) =>
    xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') }));
  await look('the Berth contract’s code', codeKey(main.codeHash), 179);
  await look('the Berth contract itself', new Contract(contract).getFootprint(), 179);
  if (await codeExists(network, planCode)) await look('the plan’s code', codeKey(planCode), 179);
  if (await exists(plan)) await look('the plan itself', new Contract(plan).getFootprint(), 179);
  return lines;
}

// ---- the run ----------------------------------------------------------------

console.log(`Berth on ${network.name}: ${contract}`);
console.log(`deployer:         ${deployer}`);
console.log(`plan (address it will have): ${plan}`);
if (withPurse) console.log(`purse (address it will have): ${purse}`);
console.log(
  rehearsal
    ? `\nA rehearsal on testnet: no real money. Everything is written to ${resolve(value('--out'))}.\n`
    : sending
      ? '\nThis run SENDS transactions on mainnet and spends real XLM.\n'
      : '\nDry run: nothing is signed and nothing is sent.\n',
);

// What every step would cost now. A step whose fee can be simulated is counted at that fee; one that cannot
// be simulated yet is counted at the most it may cost when the total is held to --max-total.
let expected = 0n;
let atMost = 0n;
// A hash an earlier run wrote down and never saw applied: a transaction lives 180 seconds, so one the ledger
// still does not know after that was never taken, and its record must not count as the step done.
for (const [id, before] of Object.entries(state.steps)) {
  if (!before?.hash || before.fee !== undefined) continue;
  const was = await server.getTransaction(before.hash);
  if (was.status === 'SUCCESS') continue;
  if (was.status === 'NOT_FOUND' && Date.now() - Date.parse(before.sent) < 200_000) {
    console.error(`The outcome of ${before.hash} is not known yet. Wait three minutes and run again.`);
    process.exit(1);
  }
  delete state.steps[id];
  if (sending) save();
}
const todo = [];
for (const step of steps) {
  if (await step.done()) {
    console.log(
      `done      ${step.what}${state.steps[step.id]?.hash ? `  ${state.steps[step.id].hash}` : ''}`,
    );
    continue;
  }
  const moves = step.moves ?? 0n;
  let line;
  try {
    const tx = await step.build();
    const fee = BigInt(tx.fee);
    expected += fee + moves;
    atMost += fee + moves;
    line = `fee ${xlm(fee)} XLM, simulated on ${network.name} now`;
  } catch (error) {
    expected += stroops(step.about) + moves;
    atMost += mostOf(step) + moves;
    line = `fee about ${step.about} XLM, refused above ${xlm(mostOf(step))} XLM (not simulated: ${String(error.message ?? error).slice(0, 90)})`;
  }
  console.log(
    `to do     ${step.what}\n          ${line}${moves ? `; ${xlm(moves)} XLM leaves the wallet besides the fee` : ''}`,
  );
  todo.push(step);
}

const held = await balanceOf(deployer);
const spendable = held === undefined ? 0n : held > RESERVE ? held - RESERVE : 0n;
console.log('');
if (todo.length === 0) {
  console.log('Every step is done.');
} else {
  console.log(`Total expected:               ${xlm(expected)} XLM`);
  console.log(`Total if every step not yet simulated cost the most it may: ${xlm(atMost)} XLM`);
  console.log(
    held === undefined
      ? `The account ${deployer} does not exist on mainnet.`
      : `The account holds ${xlm(held)} XLM, of which ${xlm(spendable)} can be spent (the network keeps 1 XLM in every account).`,
  );
  const missing = expected - spendable;
  if (missing > 0n) {
    // A tenth on top, and at least 1 XLM: the fee for storage moves with the network, and what is left stays in the account.
    const margin = missing / 10n > RESERVE ? missing / 10n : RESERVE;
    console.log(
      `Missing for the expected total: ${xlm(missing)} XLM. With a margin, send ${Math.ceil(Number(missing + margin) / 1e7)} XLM to the account.`,
    );
  }
}
const lifetimes = await rent().catch(() => []);
if (lifetimes.length > 0) {
  console.log('\nHow long what is stored lives before it must be paid for again:');
  for (const line of lifetimes) console.log(line);
}

if (sending && todo.length > 0) {
  const limit = value('--max-total');
  if (limit === undefined || !(Number(limit) > 0)) {
    console.error('\nNothing was sent: --send needs --max-total <XLM>, the most this run may spend in all.');
    process.exit(2);
  }
  if (atMost > stroops(limit)) {
    console.error(
      `\nNothing was sent: the steps could cost up to ${xlm(atMost)} XLM, above --max-total ${limit}.`,
    );
    process.exit(2);
  }
  if (expected > spendable) {
    console.error(
      `\nNothing was sent: the account can spend ${xlm(spendable)} XLM and the steps are expected to cost ${xlm(expected)} XLM.`,
    );
    process.exit(2);
  }
  console.log(`\nSending ${todo.length} steps, at most ${xlm(atMost)} XLM in all (--max-total ${limit}).\n`);
  let spent = 0n;
  for (const step of todo) {
    // Asked again: an earlier run's transaction may have been applied since the list was made.
    if (await step.done()) continue;
    const tx = await step.build();
    const fee = BigInt(tx.fee);
    if (fee > mostOf(step)) {
      console.error(
        `Stopped before "${step.what}": the network asks ${xlm(fee)} XLM, above the ${xlm(mostOf(step))} XLM this step may cost. Nothing was sent for it; run again later.`,
      );
      process.exit(1);
    }
    if (spent + fee + (step.moves ?? 0n) > stroops(limit)) {
      console.error(`Stopped before "${step.what}": with it the run would pass --max-total ${limit}.`);
      process.exit(1);
    }
    tx.sign(key);
    const hash = Buffer.from(tx.hash()).toString('hex');
    // Written before it is sent, so that the hash survives whatever happens next.
    state.steps[step.id] = { hash, sent: new Date().toISOString() };
    save();
    const sent = await server.sendTransaction(tx);
    if (sent.status === 'ERROR') {
      delete state.steps[step.id];
      save();
      console.error(`Stopped: the network refused "${step.what}" before taking it. Nothing was paid for it.`);
      process.exit(1);
    }
    let got;
    for (let i = 0; i < 200; i += 1) {
      got = await server.getTransaction(hash);
      if (got.status !== 'NOT_FOUND') break;
      await pause(1000);
    }
    if (got.status !== 'SUCCESS') {
      if (got.status === 'FAILED') {
        delete state.steps[step.id];
        save();
      }
      console.error(
        got.status === 'FAILED'
          ? `Stopped: "${step.what}" failed on the ledger (${hash}); its fee was paid and nothing else changed. Run again to see what is left.`
          : `Stopped: the outcome of "${step.what}" (${hash}) is not known yet. Wait three minutes and run again; a step that is done is never sent twice.`,
      );
      process.exit(1);
    }
    // What the ledger took, which can be less than the fee offered; the fee offered when that cannot be read.
    let charged = fee;
    try {
      const taken = plain(got.resultXdr)?.fee_charged ?? got.resultXdr?.feeCharged?.().toString();
      if (taken !== undefined) charged = BigInt(taken);
    } catch {
      // The fee offered stands.
    }
    state.steps[step.id].fee = charged.toString();
    save();
    spent += charged + (step.moves ?? 0n);
    console.log(`sent      ${step.what}\n          ${hash}  fee ${xlm(charged)} XLM`);
  }
  console.log(`\nSpent ${xlm(spent)} XLM in this run.`);
}

// ---- the record and the site's file, once everything is there ---------------

const all = await Promise.all(steps.map((step) => step.done()));
if (!all.every(Boolean)) {
  console.log(
    '\nNo record is written until every step is done' + (sending ? '; run again to see what is left.' : '.'),
  );
  process.exit(0);
}
const terms = await fixedPlanTerms(network, plan);
const agreed = await ownSubscription();
const counted = await fixedPlanRecord(network, plan);
const bill = await fixedPlanBill(network, plan, agreed.payer, agreed.number);
if (terms.price !== PRICE || terms.periodSeconds !== PERIOD || terms.berth !== contract || bill.held)
  throw new Error('the plan on the ledger is not the one this script makes; no record was written');

const missingHashes = steps.filter((step) => !state.steps[step.id]?.hash).map((step) => step.id);
const record = {
  network: network.name,
  contract,
  codeHash: main.codeHash,
  dropCodeHash: main.dropCodeHash,
  transactions: steps
    .filter((step) => state.steps[step.id]?.hash)
    .map((step) => ({
      what: step.what,
      hash: state.steps[step.id].hash,
      ...(step.does ? { does: step.does } : {}),
    })),
  // Only what later subscribers cannot change is claimed: the plan's own counts move with every visitor.
  expect: [
    {
      check: 'plan',
      account: terms.account.toString(),
      plan,
      price: PRICE.toString(),
      says: 'the merchant account belongs to the plan from its first moment: 0.1 XLM every 30 days, and the unused part of a period goes back on cancelling',
    },
    {
      check: 'subscription',
      payer: agreed.payer.toString(),
      number: agreed.number,
      active: false,
      chargedTotal: agreed.subscription.charged_total.toString(),
      says: 'billed 0.1 XLM once by the plan and cancelled; the plan sent the unused part back to the wallet in the same transaction',
    },
  ],
};
writeFileSync(out('packages/cli/mainnet-plan.json'), `${JSON.stringify(record, null, 2)}\n`);

const feeOfStep = (id) => (state.steps[id]?.fee ? `${state.steps[id].fee}n` : undefined);
const fees = {
  open: feeOfStep('open'),
  deposit: feeOfStep('deposit') ?? feeOfStep('float'),
  subscribe: feeOfStep('subscribe'),
  bill: feeOfStep('bill'),
  cancel: feeOfStep('cancel'),
};
const feeLines = Object.entries(fees)
  .filter(([, fee]) => fee !== undefined)
  .map(([name, fee]) => `${name}: ${fee}`)
  .join(', ');
const source = readFileSync(at('apps/web/src/mainnet-plan.ts'), 'utf8');
const head = source.slice(0, source.indexOf('export const MAINNET_PLAN'));
writeFileSync(
  out('apps/web/src/mainnet-plan.ts'),
  `${head}export const MAINNET_PLAN: MainnetPlan | undefined = {
  contract: '${contract}',
  plan: '${plan}',
  account: ${terms.account}n,
  price: ${PRICE}n,
  periodSeconds: ${PERIOD},${(await exists(purse)) ? `\n  purse: '${purse}',` : ''}
  fees: { ${feeLines} },
};
`,
);
// The passage of docs/DEPLOYMENTS.md between its two marks, which says before this run that no plan is there.
const START = '<!-- mainnet-plan:start -->';
const END = '<!-- mainnet-plan:end -->';
const rows = steps
  .filter((step) => state.steps[step.id]?.hash)
  .map((step) => {
    const { hash, fee } = state.steps[step.id];
    return `| ${step.what.replaceAll('|', '/')} | [\`${hash.slice(0, 8)}…\`](${network.explorerTx(hash)}) | ${fee ? xlm(fee) : ''} |`;
  });
const paidInAll = steps.reduce((sum, step) => sum + BigInt(state.steps[step.id]?.fee ?? 0), 0n);
const passage = `${START}

One small plan stands on mainnet beside the contract: \`${plan}\`, ${amount(PRICE)} XLM every 30 days,
with a week of notice before a higher price. It owns merchant account ${terms.account}; its code hash is the one of
the plan on testnet (\`${planCode.slice(0, 8)}…\`). The page \`#/mainnet\` of the site subscribes to it with the
visitor's own wallet, has it billed and cancels, and the plan sends the unused part of the 30 days back.
\`npm run verify:mainnet\` checks the record of it, \`packages/cli/mainnet-plan.json\`, as well.

| What happens | Transaction | Fee paid, XLM |
| --- | --- | --- |
${rows.join('\n')}

Making it cost ${xlm(paidInAll)} XLM in fees, nearly all of it for storing ${planWasm.length} bytes of plan code.
The run in the table is the deployer's own account doing once what the page asks of a visitor.

${END}`;
const listPath = rehearsal ? out('DEPLOYMENTS-passage.md') : at('docs/DEPLOYMENTS.md');
if (rehearsal) {
  writeFileSync(listPath, `${passage}\n`);
} else {
  const list = readFileSync(listPath, 'utf8');
  const from = list.indexOf(START);
  const to = list.indexOf(END);
  if (from < 0 || to < from) {
    console.log('docs/DEPLOYMENTS.md has no marks for the plan on mainnet; its passage was not written.');
  } else {
    writeFileSync(listPath, list.slice(0, from) + passage + list.slice(to + END.length));
  }
}
console.log(
  `\nThe plan ${plan} owns merchant account ${terms.account}; its record counts ${counted.charges} charged and ${counted.cancelled} cancelled.`,
);
console.log(
  `Wrote ${fileURLToPath(out('packages/cli/mainnet-plan.json'))} and ${fileURLToPath(out('apps/web/src/mainnet-plan.ts'))}.`,
);
if (missingHashes.length > 0)
  console.log(
    `The record lists no transaction for: ${missingHashes.join(', ')} (done on the ledger before this script, or their hashes were not kept).`,
  );
if (!rehearsal)
  console.log(
    'Also rewrote the passage about the plan in docs/DEPLOYMENTS.md.\nNext: npm run format, npm run verify:mainnet, npm test, npm run web:build, then commit and publish the site.',
  );
