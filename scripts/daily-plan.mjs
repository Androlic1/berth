// Makes the standing daily plan that .github/workflows/daily-bill.yml bills:
// 0.5 XLM every day, written in a plan contract on the reference deployment,
// with two standing subscribers. One pays 2,000 XLM into its account, which
// covers 4,000 days. The other pays nothing in: its wallet enrolls the
// account with the purse and allows it 100 XLM for 175 days, the longest an
// allowance on testnet lasts, and each bill takes the price from the wallet.
//
//   npm run build
//   node scripts/daily-plan.mjs
//
// It then runs the first round of the biller, `node scripts/daily-bill.mjs`,
// which bills both, and writes
//   packages/cli/daily-plan.json   the record `npm run verify:daily-plan` and `npm run judge` check
//   apps/web/src/daily-plan.ts     the plan, for the one line the site says about it
//   scripts/daily-key.mjs          the key the job sends with, once; it is kept when it exists
//   docs/DEPLOYMENTS.md            the passage between the marks daily-plan:start and daily-plan:end
//
// The keys of the plan's merchant and of the two subscribers are kept in
// .berth/keys, which git ignores. The merchant's is used for nothing after
// this run, so nobody changes the price, closes the plan or takes its
// income out. `node scripts/daily-plan.mjs --renew` gives the wallet's
// allowance again for 175 days, with the key this run kept.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  approvePurse,
  contractCodeHash,
  deployFixedPlan,
  enrollPurse,
  fixedPlanTerms,
  fromUnits,
  fundWithFriendbot,
  nativeToken,
  purseAllowance,
  purseWalletOf,
  toUnits,
} from '@berth/sdk';

const at = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(at(path), 'utf8');
const contract = /REFERENCE_CONTRACT = '(C[A-Z2-7]{55})'/.exec(read('apps/web/src/reference.ts'))?.[1];
const purse = /REFERENCE_PURSE = '(C[A-Z2-7]{55})'/.exec(read('apps/web/src/reference.ts'))?.[1];
const planCode = /PLAN_CODE = '([0-9a-f]{64})'/.exec(read('apps/web/src/plan-code.ts'))?.[1];
if (!contract || !purse || !planCode)
  throw new Error('no reference contract, purse or plan code in apps/web/src');
const network = TESTNET;
const token = nativeToken(network);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();
const keyFile = (name) => at(`.berth/keys/daily-${name}.secret`);

const PRICE = toUnits('0.5');
const PERIOD = 86_400;
const PAID_IN = toUnits('2000');
const ALLOWED = toUnits('100');
const ALLOWANCE_DAYS = 175;
const FLOAT = toUnits('5');
const RUNS = 'https://github.com/Androlic1/berth/actions/workflows/daily-bill.yml';

if (process.argv.includes('--renew')) {
  if (!existsSync(keyFile('wallet')))
    throw new Error(
      '.berth/keys/daily-wallet.secret is not here: only the machine that made the plan can renew',
    );
  const wallet = Keypair.fromSecret(read('.berth/keys/daily-wallet.secret').trim());
  const renewed = await approvePurse({
    network,
    wallet,
    purse,
    token,
    amount: ALLOWED,
    days: ALLOWANCE_DAYS,
  });
  console.log(
    `the wallet ${wallet.publicKey()} allows the purse ${fromUnits(ALLOWED)} XLM until ledger ${renewed.until}  ${renewed.hash}`,
  );
  process.exit(0);
}

if ((await contractCodeHash(network, contract)) === undefined) {
  throw new Error(
    `the reference contract ${contract} is not on testnet: make the reference deployment first`,
  );
}

// The key the job sends with is public on purpose and made once.
if (!existsSync(at('scripts/daily-key.mjs'))) {
  const biller = Keypair.random();
  writeFileSync(
    at('scripts/daily-key.mjs'),
    `/**
 * The key the daily job sends its bills with (scripts/daily-bill.mjs,
 * .github/workflows/daily-bill.yml). It is a testnet key and public on
 * purpose, like the shop key in apps/web/src/shared-demo.ts.
 *
 * A plan's bill and the purse's can be sent by anyone and do the same
 * whoever sends them, so this key holds no right over the plan, its income
 * or any subscriber: it pays the network's fees and nothing else. Anyone
 * who takes it can spend its test XLM, which the job gets again from the
 * testnet faucet, or bill the plan, which is what the job does. It is made
 * by scripts/daily-plan.mjs, which writes this file once.
 */
export const DAILY_BILLER = {
  address: '${biller.publicKey()}',
  secret: '${biller.secret()}',
};
`,
  );
}
const { DAILY_BILLER } = await import('./daily-key.mjs');

const keys = { merchant: Keypair.random(), account: Keypair.random(), wallet: Keypair.random() };
mkdirSync(at('.berth/keys'), { recursive: true });
for (const [name, key] of Object.entries(keys)) {
  writeFileSync(keyFile(name), `${key.secret()}\n`, { mode: 0o600 });
}
await Promise.all(
  [...Object.values(keys).map((key) => key.publicKey()), DAILY_BILLER.address].map((address) =>
    fundWithFriendbot(network, address),
  ),
);

const steps = [];
const step = (what, hash, fn, of) => {
  steps.push({
    what,
    hash,
    does: fn === 'deploy' ? { kind: 'deploy', of } : { kind: 'call', fn, ...(of ? { of } : {}) },
  });
  console.log(`${what}  ${hash}`);
};

const made = await deployFixedPlan({
  network,
  payer: keys.merchant,
  wasmHash: planCode,
  salt: sha256(Buffer.from(keys.merchant.publicKey())),
  berth: contract,
  token,
  merchant: keys.merchant.publicKey(),
  price: PRICE,
  periodSeconds: PERIOD,
  // A higher price could be charged only a week after it was announced, and nobody uses the key to announce one.
  noticeSeconds: 7 * 86_400,
  maxUndos: 0,
});
const plan = made.plan;
const terms = await fixedPlanTerms(network, plan);
step(
  `A plan is made: ${fromUnits(PRICE)} XLM every day, a week of notice before a higher price; it opens merchant account ${terms.account}`,
  made.hash,
  'deploy',
  plan,
);
const berth = new Berth({ contractId: contract, network });
const float = await berth.as(keys.merchant).deposit(terms.account, token, FLOAT);
step(`The merchant puts ${fromUnits(FLOAT)} XLM of its own into the plan’s account`, float.hash, 'deposit');

const subscribe = async (key) => {
  const as = berth.as(key);
  const opened = await as.openAccount();
  const agreed = await as.subscribe({
    payer: opened.value,
    merchant: terms.account,
    token,
    limit: PRICE,
    periodSeconds: PERIOD,
  });
  return { as, account: opened.value, number: agreed.value, opened: opened.hash, agreed: agreed.hash };
};
const first = await subscribe(keys.account);
step(`The first subscriber opens account ${first.account}`, first.opened, 'open_account');
step(`It signs a limit for the plan: at most ${fromUnits(PRICE)} XLM every day`, first.agreed, 'subscribe');
const paidIn = await first.as.deposit(first.account, token, PAID_IN);
step(`It pays ${fromUnits(PAID_IN)} XLM into its account, the price of 4,000 days`, paidIn.hash, 'deposit');

const second = await subscribe(keys.wallet);
step(
  `The second subscriber opens account ${second.account} and pays nothing in`,
  second.opened,
  'open_account',
);
step('It signs the same limit', second.agreed, 'subscribe');
const enrolled = await enrollPurse({
  network,
  purse,
  payer: keys.wallet,
  account: second.account,
  wallet: keys.wallet,
});
step('Its wallet enrolls the account with the purse', enrolled.hash, 'enroll', purse);
const approved = await approvePurse({
  network,
  wallet: keys.wallet,
  purse,
  token,
  amount: ALLOWED,
  days: ALLOWANCE_DAYS,
});
step(
  `The wallet allows the purse up to ${fromUnits(ALLOWED)} XLM for ${ALLOWANCE_DAYS} days`,
  approved.hash,
  'approve',
  token,
);
if (
  (await purseWalletOf(network, purse, second.account)) !== keys.wallet.publicKey() ||
  (await purseAllowance(network, { token, wallet: keys.wallet.publicKey(), purse })) !== ALLOWED ||
  (await berth.balance(first.account, token)) !== PAID_IN ||
  (await berth.balance(second.account, token)) !== 0n
) {
  throw new Error('the two subscribers do not stand as they should');
}

const codeOf = (name) => sha256(readFileSync(at(`packages/cli/wasm/${name}`))).toString('hex');
const names = { first: `${first.account}/${first.number}`, second: `${second.account}/${second.number}` };
const writeRecord = (charged) =>
  writeFileSync(
    at('packages/cli/daily-plan.json'),
    `${JSON.stringify(
      {
        network: 'testnet',
        contract,
        codeHash: codeOf('berth.wasm'),
        dropCodeHash: codeOf('berth_drop.wasm'),
        transactions: steps,
        expect: [
          {
            check: 'plan',
            account: String(terms.account),
            plan,
            price: String(PRICE),
            says: 'the standing daily plan; the key that made it is used for nothing since',
          },
          {
            check: 'subscription',
            payer: String(first.account),
            number: first.number,
            active: true,
            chargedTotal: String(charged),
            standing: true,
            says: 'pays from its account, which was given the price of 4,000 days; billed again every day by the public job',
          },
          {
            check: 'subscription',
            payer: String(second.account),
            number: second.number,
            active: true,
            chargedTotal: String(charged),
            standing: true,
            says: 'pays from its wallet through the purse; its account holds nothing; billed again every day by the public job',
          },
          {
            check: 'purse',
            purse,
            account: String(second.account),
            wallet: keys.wallet.publicKey(),
            says: 'the wallet that pays for the second subscriber at each bill',
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
// The job reads the plan from the record, so the record is written before its first round and again after it.
writeRecord(0n);

// ---- the first round: the command the workflow runs ---------------------------
const outFile = fileURLToPath(at('.berth/daily-first-round.json'));
const report = await new Promise((resolve, reject) => {
  execFile(
    process.execPath,
    [fileURLToPath(at('scripts/daily-bill.mjs')), '--out', outFile],
    { maxBuffer: 16 * 1024 * 1024 },
    (error, stdout, stderr) =>
      error ? reject(new Error(`the first round failed: ${stdout}\n${stderr}`)) : resolve(stdout),
  );
});
console.log(`\n${report}`);
const round = JSON.parse(readFileSync(outFile, 'utf8'));
const billOf = (name) => round.bills.find((one) => one.subscription === name);
const [billA, billB] = [billOf(names.first), billOf(names.second)];
if (!billA || billA.moved !== undefined || !billB || billB.moved !== String(PRICE)) {
  throw new Error('the first round did not bill one from its account and one from its wallet');
}
step(
  `The first round of the job bills ${names.first} ${fromUnits(PRICE)} XLM from its account`,
  billA.hash,
  'bill',
  plan,
);
step(
  `The same round bills ${names.second} ${fromUnits(PRICE)} XLM from its wallet, through the purse`,
  billB.hash,
  'fund_and_bill',
  purse,
);
writeRecord(PRICE);

writeFileSync(
  at('apps/web/src/daily-plan.ts'),
  `/**
 * The standing plan that a public job bills every day, on the reference
 * deployment: ${fromUnits(PRICE)} XLM every day, with two standing subscribers, one
 * paying from its account and one from its wallet through the purse. The
 * job is .github/workflows/daily-bill.yml; \`runs\` is the page that lists
 * what each day's run did. It is made by scripts/daily-plan.mjs, which
 * writes this file.
 */
export const DAILY_PLAN = {
  contract: '${contract}',
  plan: '${plan}',
  account: ${terms.account}n,
  price: ${PRICE}n,
  periodSeconds: ${PERIOD},
  runs: '${RUNS}',
};
`,
);

// ---- the passage of docs/DEPLOYMENTS.md ----------------------------------------
const xlm = (amount) => amount.toFixed(7).replace(/0+$/, '').replace(/\.$/, '');
const rows = [];
for (const { what, hash } of steps) {
  let fee = '';
  for (let tries = 0; tries < 5 && fee === ''; tries += 1) {
    const response = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`).catch(
      () => undefined,
    );
    if (response?.ok) fee = xlm(Number((await response.json()).fee_charged) / 1e7);
    else await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  rows.push(
    `| ${what.replaceAll('|', '/')} | [\`${hash.slice(0, 8)}…\`](${network.explorerTx(hash)}) | ${fee} |`,
  );
}
const day = new Date().toLocaleDateString('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const dueAt = new Date(
  (Number((await berth.subscription(first.account, first.number)).period_start) + PERIOD) * 1000,
)
  .toISOString()
  .slice(11, 16);
const START = '<!-- daily-plan:start -->';
const END = '<!-- daily-plan:end -->';
const passage = `${START}

A plan stands on testnet that a public job bills every day: [\`${plan}\`](https://stellar.expert/explorer/testnet/contract/${plan}), ${fromUnits(PRICE)} XLM every day, merchant account ${terms.account}. It was made on ${day} by \`node scripts/daily-plan.mjs\`, and the key that made it is used for nothing since. It has two standing subscribers. Account ${first.account} paid ${fromUnits(PAID_IN)} XLM in, the price of 4,000 days. Account ${second.account} paid nothing in: its wallet \`${keys.wallet.publicKey()}\` enrolled it with the purse and allowed the purse ${fromUnits(ALLOWED)} XLM until ledger ${approved.until}, about ${ALLOWANCE_DAYS} days, the longest an allowance on testnet lasts. Both fall due at ${dueAt} UTC each day.

The job is [\`.github/workflows/daily-bill.yml\`](../.github/workflows/daily-bill.yml). Once a day it runs \`node scripts/daily-bill.mjs\`: one round of \`berth bill once --fixed-plan\` with the purse, sent by \`${DAILY_BILLER.address}\`, a testnet key that is public on purpose (\`scripts/daily-key.mjs\`) and holds no right over the plan or anyone's money. Each run writes what it did to its summary: who was due, each charge with its transaction, who was not billed and why. [Its runs are listed here](${RUNS}). The last two rows of the table are the first round, run by hand with the same command on the day the plan was made.

| Step | Transaction | Fee paid, XLM |
| --- | --- | --- |
${rows.join('\n')}

\`npm run verify:daily-plan\` reads from the network that each transaction did what the table says, that the plan runs the code in this repository and has this price written in it, that both subscriptions are active and were charged at least the ${fromUnits(PRICE)} XLM of the first round, and that the purse names that wallet for account ${second.account}. The sums grow by ${fromUnits(PRICE)} XLM a day, so the record names the least. When the allowance runs out the job reports the second subscriber as not billed, with the reason; \`node scripts/daily-plan.mjs --renew\` gives it again on the machine that keeps the wallet's key. After a reset of testnet the plan is gone, the job says so and exits with code 2, and \`node scripts/daily-plan.mjs\` makes a new one.

${END}`;
const listPath = at('docs/DEPLOYMENTS.md');
const list = readFileSync(listPath, 'utf8');
const from = list.indexOf(START);
const to = list.indexOf(END);
const head = '### A standing plan billed every day by a public job';
if (from >= 0 && to > from) {
  writeFileSync(listPath, list.slice(0, from) + passage + list.slice(to + END.length));
} else {
  const before = list.indexOf('## On mainnet');
  if (before < 0)
    throw new Error('docs/DEPLOYMENTS.md has no heading "On mainnet" to put the passage before');
  writeFileSync(listPath, `${list.slice(0, before)}${head}\n\n${passage}\n\n${list.slice(before)}`);
}
console.log(
  `\nplan ${plan}, merchant account ${terms.account}; subscribers ${names.first} (account) and ${names.second} (wallet ${keys.wallet.publicKey()}).`,
);
console.log(
  'wrote packages/cli/daily-plan.json, apps/web/src/daily-plan.ts and the passage of docs/DEPLOYMENTS.md; run `npm run format`.',
);
