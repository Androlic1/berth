// One round of the unattended biller against the standing daily plan on
// testnet (packages/cli/daily-plan.json, made by scripts/daily-plan.mjs).
// The workflow .github/workflows/daily-bill.yml runs it once a day; anyone
// can run it by hand:
//
//   npm run build
//   node scripts/daily-bill.mjs
//
// The round is `berth bill once --fixed-plan <plan> --purse <purse>`, the
// command a merchant would run, started as a process of its own. The plan
// asks nobody's signature for a bill, so the key that sends it holds no
// right over anything: it is a testnet key that is public on purpose
// (scripts/daily-key.mjs) and pays the network's fees. When it holds less
// than 100 XLM it is topped up from the testnet faucet.
//
// What it prints, and writes to the job summary on GitHub: the plan, how
// many subscribers were due, each charge with its transaction, and whoever
// was not billed and why. The plan refuses a second bill in a period, so a
// second run in a day bills nothing and says "not due".
//
// Exit code 0: the round was run, whether or not everyone could pay.
// Exit code 1: a fault. The network or the faucet did not answer, a
//              subscription could not be looked at, or the plan has stopped
//              billing for everyone.
// Exit code 2: the contract or the plan is not on the network: testnet was
//              reset. `node scripts/daily-plan.mjs` makes the plan again.
//
// --top-up-below <XLM> changes when the key is topped up, --out <file>
// writes the round as JSON, --record <file> names another record of a plan
// than packages/cli/daily-plan.json.
import { execFile } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import {
  TESTNET,
  contractCodeHash,
  fixedPlanTerms,
  fromUnits,
  fundWithFriendbot,
  nativeToken,
  toUnits,
  tokenBalance,
} from '@berth/sdk';
import { DAILY_BILLER } from './daily-key.mjs';

const at = (path) => new URL(`../${path}`, import.meta.url);
const network = TESTNET;
const xlmToken = nativeToken(network);
const explorer = 'https://stellar.expert/explorer/testnet';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const flag = (name) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
};

const record = JSON.parse(readFileSync(flag('record') ?? at('packages/cli/daily-plan.json'), 'utf8'));
const contract = record.contract;
const plan = record.expect.find((one) => one.check === 'plan')?.plan;
const purse = record.expect.find((one) => one.check === 'purse')?.purse;
if (!plan || !purse) throw new Error('packages/cli/daily-plan.json names no plan or no purse');
const sender = Keypair.fromSecret(DAILY_BILLER.secret);
const topUpBelow = toUnits(flag('top-up-below') ?? '100');

/** The report: printed, and added to the job summary where GitHub gives a file for one. */
const lines = [];
const say = (line = '') => lines.push(line);
function publish() {
  const text = `${lines.join('\n')}\n`;
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}
const link = (hash) => `[\`${hash.slice(0, 8)}…\`](${explorer}/tx/${hash})`;
const contractLink = (id) => `[\`${id}\`](${explorer}/contract/${id})`;
const utc = (seconds) =>
  `${new Date(Number(seconds) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** Asks the network, three times before giving up: a public server sometimes refuses one request. */
async function asked(what, ask) {
  let last;
  for (let tries = 0; tries < 3; tries += 1) {
    try {
      return await ask();
    } catch (error) {
      last = error;
      await sleep(4000 * (tries + 1));
    }
  }
  throw new Error(`${what}: ${last?.message ?? last}`);
}

function end(code) {
  publish();
  process.exit(code);
}

say('## Daily bill of the standing plan');
say();

// ---- is the plan there? ---------------------------------------------------
let terms;
try {
  const [berthCode, planCode] = await asked('the contracts could not be read', () =>
    Promise.all([contractCodeHash(network, contract), contractCodeHash(network, plan)]),
  );
  if (berthCode === undefined || planCode === undefined) {
    say(
      `**The plan is gone: testnet was reset.** ${berthCode === undefined ? `The Berth contract \`${contract}\`` : `The plan \`${plan}\``} is not on the network, so there is nothing to bill and nothing was sent.`,
    );
    say();
    say(
      'This is not a fault of the job. After a reset the reference deployment is made again (AGENTS.md, "Working on the code"), then `node scripts/daily-plan.mjs` makes the standing plan and its two subscribers again and writes the new record.',
    );
    end(2);
  }
  terms = await asked('the plan’s terms could not be read', () => fixedPlanTerms(network, plan));
} catch (error) {
  say(`**The round did not run.** ${error.message}. Nothing was sent; the next run tries again.`);
  end(1);
}
const price = `${fromUnits(terms.price)} XLM`;
say(
  `Plan ${contractLink(plan)} on testnet: ${price} every ${terms.periodSeconds === 86_400 ? 'day' : `${terms.periodSeconds} seconds`}, merchant account ${terms.account} of the Berth contract ${contractLink(contract)}. An account that holds too little is billed from its wallet through the purse \`${purse.slice(0, 6)}…${purse.slice(-4)}\`.`,
);
say();

// ---- the key that sends -----------------------------------------------------
const server = new rpc.Server(network.rpcUrl);
/** Moves the 10,000 XLM the faucet gives a new account to `to`: the faucet funds an address once. */
async function topUp(to) {
  const fresh = Keypair.random();
  await fundWithFriendbot(network, fresh.publicKey());
  const source = await asked('the faucet did not fund a new account', () =>
    server.getAccount(fresh.publicKey()),
  );
  const tx = new TransactionBuilder(source, { fee: '10000', networkPassphrase: network.networkPassphrase })
    .addOperation(Operation.accountMerge({ destination: to }))
    .setTimeout(120)
    .build();
  tx.sign(fresh);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error('the network refused the top-up');
  for (let tries = 0; tries < 60; tries += 1) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === 'SUCCESS') return sent.hash;
    if (got.status === 'FAILED') throw new Error(`the top-up failed: ${sent.hash}`);
    await sleep(1000);
  }
  throw new Error(`the top-up was not applied in a minute: ${sent.hash}`);
}
try {
  const exists = await asked('the sending key could not be read', () =>
    server.getAccount(sender.publicKey()).then(
      () => true,
      (error) => {
        if (/not found/i.test(String(error?.message ?? error))) return false;
        throw error;
      },
    ),
  );
  let funded = '';
  if (!exists) {
    await asked('the faucet did not answer', async () => {
      await fundWithFriendbot(network, sender.publicKey());
      await server.getAccount(sender.publicKey());
    });
    funded = ' It was not on the network and was funded from the faucet.';
  }
  let holds = await asked('the sending key could not be read', () =>
    tokenBalance(network, xlmToken, sender.publicKey()),
  );
  if (holds < topUpBelow) {
    const hash = await asked('the top-up from the faucet failed', () => topUp(sender.publicKey()));
    const now = await asked('the sending key could not be read', () =>
      tokenBalance(network, xlmToken, sender.publicKey()),
    );
    funded = ` It held ${fromUnits(holds)} XLM, less than ${fromUnits(topUpBelow)}, and was topped up from the faucet (${link(hash)}).`;
    holds = now;
  }
  say(
    `Sent by \`${sender.publicKey()}\`, a testnet key that is public on purpose and holds ${fromUnits(holds).replace(/\.\d+$/, '')} XLM for fees.${funded}`,
  );
  say();
} catch (error) {
  say(`**The round did not run.** ${error.message}. Nothing was billed; the next run tries again.`);
  end(1);
}

// ---- the round ----------------------------------------------------------------
const stateDir = mkdtempSync(join(tmpdir(), 'berth-daily-'));
const once = () =>
  new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [
        fileURLToPath(at('packages/cli/dist/main.js')),
        'bill',
        'once',
        '--fixed-plan',
        plan,
        '--purse',
        purse,
        '--contract',
        contract,
        '--network',
        'testnet',
        '--dir',
        stateDir,
        '--state',
        join(stateDir, 'state.json'),
        '--json',
      ],
      { env: { ...process.env, BERTH_SECRET: sender.secret() }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const said = stderr.trim().split('\n').slice(-3).join(' ');
          return reject(new Error(said || error.message));
        }
        try {
          resolve({ round: JSON.parse(stdout), log: stderr });
        } catch {
          reject(new Error('the biller printed something that is not its report'));
        }
      },
    );
  });

// A round is safe to repeat: the plan refuses a second bill in a period. One that could not look at
// everything is run again, twice, before the job says so.
const bills = [];
const releases = [];
let round;
let fault;
for (let tries = 0; tries < 3; tries += 1) {
  if (tries > 0) await sleep(tries * 45_000);
  try {
    ({ round } = await once());
    fault = undefined;
    bills.push(...round.bills);
    releases.push(...round.releases);
    if (round.failed === 0 && !round.readError) break;
  } catch (error) {
    fault = error.message;
  }
}
rmSync(stateDir, { recursive: true, force: true });
if (!round) {
  say(`**The round did not run.** ${fault}. The next run tries again.`);
  end(1);
}

const known = Object.entries(round.subscriptions ?? {});
const live = known.filter(([, one]) => !one.ended);
const billedNames = new Set(bills.map((one) => one.subscription));
const due = bills.length + round.short + round.unbillable + round.waiting;
const fromWallet = bills.filter((one) => one.moved !== undefined).length;
say(
  due === 0 && round.failed === 0
    ? `**Nothing was due.** ${live.length} subscription${live.length === 1 ? '' : 's'} to the plan, all paid for the current period or paused. Nothing was sent.`
    : bills.length === 0
      ? `**${due} subscriber${due === 1 ? ' was' : 's were'} due; none could be billed.** The table says why.`
      : `**${due} subscriber${due === 1 ? ' was' : 's were'} due; ${bills.length} ${bills.length === 1 ? 'was' : 'were'} billed** ${price}${bills.length === 1 ? '' : ' each'}, ${bills.length - fromWallet} from the account and ${fromWallet} from the wallet.`,
);
say();
if (live.length > 0) {
  say('| Subscription | What happened | Paid from | Transaction |');
  say('| --- | --- | --- | --- |');
  for (const [name, one] of live) {
    const sent = bills.find((bill) => bill.subscription === name);
    const row = sent
      ? [
          `billed ${fromUnits(BigInt(sent.amount))} XLM, paid until ${utc(one.paidThrough)}`,
          sent.moved !== undefined ? 'its wallet, through the purse' : 'its account',
          link(sent.hash),
        ]
      : one.state === 'paid'
        ? [`not due: paid until ${utc(one.paidThrough)}`, '', '']
        : one.state === 'short'
          ? [`due since ${utc(one.shortDue)}, not billed: ${one.shortWhy ?? 'it cannot pay'}`, '', '']
          : one.state === 'paused'
            ? ['not billed: paused by its subscriber', '', '']
            : one.state === 'unbillable'
              ? [`not billed: ${one.unbillable}`, '', '']
              : ['could not be looked at in this round', '', ''];
    say(`| ${name} | ${row[0].replaceAll('|', '/')} | ${row[1]} | ${row[2]} |`);
  }
  say();
}
const ended = known.length - live.length;
if (ended > 0) {
  say(
    `${ended} subscription${ended === 1 ? ' has' : 's have'} ended and ${ended === 1 ? 'is' : 'are'} not listed.`,
  );
  say();
}
if (releases.length > 0) {
  say(
    `What charges of periods that are over have earned was freed for the merchant: ${releases.map(link).join(', ')}.`,
  );
  say();
}
if (billedNames.size !== bills.length) {
  say(
    'A subscription appears twice among the bills of this run. The plan bills a period once; look at the transactions.',
  );
  say();
}

const out = flag('out');
if (out)
  writeFileSync(
    out,
    `${JSON.stringify({ plan, purse, contract, sender: sender.publicKey(), due, bills, releases, round }, null, 2)}\n`,
  );

let code = 0;
if (round.stopped) {
  say(`**Billing has stopped for everyone:** ${round.stopped}.`);
  code = 1;
}
if (round.readError) {
  say(`**New subscriptions could not be read:** ${round.readError}.`);
  code = 1;
}
if (round.failed > 0) {
  say(
    `**${round.failed} subscription${round.failed === 1 ? '' : 's'} could not be looked at or billed** after three tries. Nothing is billed twice: the next run looks again.`,
  );
  code = 1;
}
if (fault) {
  say(`**The last try of the round failed:** ${fault}.`);
  code = 1;
}
end(code);
