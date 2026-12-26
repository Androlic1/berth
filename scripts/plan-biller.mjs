// The unattended biller of a plan contract, end to end on testnet.
//
// Three new subscribers agree to the reference plan in packages/cli/plan.json
// (8 XLM every two minutes): one pays 20 XLM into its account, one keeps its
// money in its wallet and lets the purse take it, one pays nothing in. The
// biller is `berth bill once --fixed-plan`, run as a process of its own for
// every round with a key that is nobody's. It bills each subscriber that is
// due, from the account or from the wallet, passes over the one that cannot
// pay and reports it, bills nothing twice in a period, bills the one that
// was short after it paid in, bills the next period once, and frees for the
// merchant what a charge earned once its period is over. It is stopped and
// started between rounds and goes on from its file; a second biller with no
// file and another key bills nothing more.
//
// The plan has subscribers from the run that made it. The biller bills
// those too when they are due: that is what it is for.
//
//   node scripts/plan-biller.mjs
//
// OUT=<file> writes what happened, for `berth verify`.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import {
  Berth,
  TESTNET,
  approvePurse,
  enrollPurse,
  fixedPlanBill,
  fixedPlanDue,
  fixedPlanHeld,
  fixedPlanRecord,
  fixedPlanTerms,
  fromUnits,
  fundWithFriendbot,
  nativeToken,
  purseWalletOf,
  toUnits,
  tokenBalance,
} from '@berth/sdk';

const at = (path) => new URL(`../${path}`, import.meta.url);
const recorded = JSON.parse(readFileSync(at('packages/cli/plan.json'), 'utf8'));
const contract = recorded.contract;
const plan = recorded.expect.find((one) => one.check === 'plan').plan;
const purse = /REFERENCE_PURSE = '(C[A-Z2-7]{55})'/.exec(
  readFileSync(at('apps/web/src/reference.ts'), 'utf8'),
)?.[1];
if (!purse) throw new Error('no reference purse in apps/web/src/reference.ts');
const network = TESTNET;
const token = nativeToken(network);
const xlm = (n) => toUnits(String(n));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`);
};

const berth = new Berth({ contractId: contract, network });
const terms = await fixedPlanTerms(network, plan);
const before = await fixedPlanRecord(network, plan);
console.log(
  `plan ${plan}: ${fromUnits(terms.price)} XLM every ${terms.periodSeconds} s, account ${terms.account}`,
);

// Three subscribers, the key the biller sends with, and a second key for a biller that starts from nothing.
const keys = {
  funded: Keypair.random(),
  wallet: Keypair.random(),
  short: Keypair.random(),
  sender: Keypair.random(),
  other: Keypair.random(),
};
mkdirSync(at('.berth/keys'), { recursive: true });
for (const [name, key] of Object.entries(keys)) {
  writeFileSync(at(`.berth/keys/plan-biller-${name}.secret`), `${key.secret()}\n`, { mode: 0o600 });
}
await Promise.all(Object.values(keys).map((key) => fundWithFriendbot(network, key.publicKey())));

/** One round of the biller: the command a merchant would run, as its own process, with its own file. */
const stateDir = fileURLToPath(at(`.berth/plan-biller-run-${Date.now()}`));
mkdirSync(stateDir, { recursive: true });
let rounds = 0;
function round(key = keys.sender, state = 'state.json') {
  rounds += 1;
  const number = rounds;
  return new Promise((resolve, reject) => {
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
        `${stateDir}/${state}`,
        '--json',
      ],
      { env: { ...process.env, BERTH_SECRET: key.secret() }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const lines = stderr.split('\n').filter((line) => /^\d\d:\d\d:\d\d /.test(line));
        // The plan has many ended subscriptions from before; they are counted, not printed.
        const quiet = lines.filter((line) => !/ (found|ended) /.test(line));
        console.log(`\nround ${number}`);
        for (const line of quiet) console.log(`  ${line}`);
        if (error) return reject(new Error(`the biller failed: ${stderr || error.message}`));
        resolve(JSON.parse(stdout));
      },
    );
  });
}

const subscriber = async (key) => {
  const as = berth.as(key);
  const account = (await as.openAccount()).value;
  const agreed = await as.subscribe({
    payer: account,
    merchant: terms.account,
    token,
    limit: terms.price,
    periodSeconds: terms.periodSeconds,
  });
  return { as, account, number: agreed.value, name: `${account}/${agreed.value}`, agreed: agreed.hash };
};
const funded = await subscriber(keys.funded);
const walleted = await subscriber(keys.wallet);
const short = await subscriber(keys.short);
const paidIn = await funded.as.deposit(funded.account, token, xlm(20));
const enrolled = await enrollPurse({
  network,
  purse,
  payer: keys.wallet,
  account: walleted.account,
  wallet: keys.wallet,
});
const approved = await approvePurse({ network, wallet: keys.wallet, purse, token, amount: xlm(40) });
check(
  'Three subscribers agree to the plan: one with 20 XLM in its account, one backed by its wallet, one with nothing',
  (await berth.balance(funded.account, token)) === xlm(20) &&
    (await berth.balance(walleted.account, token)) === 0n &&
    (await purseWalletOf(network, purse, walleted.account)) === keys.wallet.publicKey() &&
    (await berth.balance(short.account, token)) === 0n,
  `${funded.name} ${walleted.name} ${short.name}`,
);

// Subscribers from earlier runs that are still active: the biller bills them too when they are due.
const earlier = [];
for (const one of recorded.expect) {
  if (one.check !== 'subscription' || !one.active) continue;
  const found = await berth.subscription(BigInt(one.payer), one.number);
  if (found?.active) earlier.push({ name: `${one.payer}/${one.number}`, before: found.charged_total });
}
const total = async (name) => {
  const [payer, number] = name.split('/');
  return (await berth.subscription(BigInt(payer), Number(number))).charged_total;
};
const split = (name) => ({ account: BigInt(name.split('/')[0]), number: Number(name.split('/')[1]) });
const billsOf = (result, name) => result.bills.filter((one) => one.subscription === name);

// The plan gives a new account a trial; nothing is due before it is over.
const due = Math.max(
  ...(await Promise.all(
    [funded, walleted, short].map((one) => fixedPlanDue(network, plan, one.account, one.number)),
  )),
);
const waitUntil = async (time, why) => {
  for (;;) {
    const now = Number(await berth.ledgerTime());
    if (now > time) return;
    console.log(`waiting ${time - now + 1} s ${why}`);
    await sleep(Math.min(time - now + 1, 15) * 1000);
  }
};
await waitUntil(due, 'for the trial to be over');

const inWallet = () => tokenBalance(network, token, keys.wallet.publicKey());
let walletBefore = await inWallet();
const first = await round();
const firstFunded = billsOf(first, funded.name)[0];
const firstWallet = billsOf(first, walleted.name)[0];
check(
  'The biller, with a key that is nobody’s, bills the subscriber that holds the money in its account',
  firstFunded !== undefined &&
    (await total(funded.name)) === terms.price &&
    (await berth.balance(funded.account, token)) === xlm(20) - terms.price,
  firstFunded?.hash,
);
check(
  'It bills the subscriber whose account holds nothing from its wallet, through the purse',
  firstWallet?.moved === terms.price.toString() &&
    (await total(walleted.name)) === terms.price &&
    walletBefore - (await inWallet()) === terms.price &&
    (await berth.balance(walleted.account, token)) === 0n,
  firstWallet?.hash,
);
check(
  'The subscriber that cannot pay is passed over and reported short; nothing is taken from it',
  billsOf(first, short.name).length === 0 &&
    first.subscriptions[short.name]?.state === 'short' &&
    (await total(short.name)) === 0n,
);
const earlierBills = [];
for (const one of earlier) {
  const sent = billsOf(first, one.name)[0];
  if (sent) earlierBills.push({ ...one, hash: sent.hash, round: 1 });
  check(
    `A subscriber from an earlier run, ${one.name}, is billed when it is due and can pay, and not otherwise`,
    (await total(one.name)) === one.before + (sent ? terms.price : 0n),
    sent?.hash ?? 'not billed in this round',
  );
}

const second = await round();
check(
  'A second round in the same period bills nothing: every bill of the first round stands alone',
  second.billed === 0 && second.bills.length === 0 && second.short === 1 && second.failed === 0,
  `${second.paid} paid for their period, ${second.short} short`,
);
const third = await round(keys.other, 'another.json');
check(
  'A second biller, with another key and no file to go on, bills nothing either',
  third.billed === 0 &&
    third.failed === 0 &&
    (await total(funded.name)) === terms.price &&
    (await total(walleted.name)) === terms.price,
  `it found ${third.watching} subscriptions for itself`,
);

const toppedUp = await short.as.deposit(short.account, token, terms.price);
const fourth = await round();
const shortBill = billsOf(fourth, short.name)[0];
check(
  'After the short subscriber pays in, the next round bills it, and only it',
  fourth.billed === 1 && shortBill !== undefined && (await total(short.name)) === terms.price,
  shortBill?.hash,
);

// The next period: when every charge of the first round has had its two minutes.
const next = Math.max(
  ...(await Promise.all(
    [funded, walleted, short, ...earlierBills.map((one) => split(one.name))].map((one) =>
      fixedPlanDue(network, plan, one.account, one.number),
    ),
  )),
);
await waitUntil(next, 'for the next period');
walletBefore = await inWallet();
const heldBefore = await fixedPlanHeld(network, plan);
const fifth = await round();
const secondFunded = billsOf(fifth, funded.name)[0];
const secondWallet = billsOf(fifth, walleted.name)[0];
check(
  'In the next period the two that can pay are billed once more, one from its account and one from its wallet',
  secondFunded !== undefined &&
    secondWallet?.moved === terms.price.toString() &&
    (await total(funded.name)) === terms.price * 2n &&
    (await total(walleted.name)) === terms.price * 2n &&
    walletBefore - (await inWallet()) === terms.price,
  `${secondFunded?.hash} ${secondWallet?.hash}`,
);
for (const one of earlier) {
  const sent = billsOf(fifth, one.name)[0];
  if (sent) earlierBills.push({ ...one, hash: sent.hash, round: 5 });
}
const shortCharge = await fixedPlanBill(network, plan, short.account, short.number);
check(
  'The one that paid in once is short again; what its charge earned in the period that is over is freed for the merchant',
  billsOf(fifth, short.name).length === 0 &&
    fifth.subscriptions[short.name]?.state === 'short' &&
    fifth.releases.length > 0 &&
    shortCharge.released === shortCharge.amount &&
    !shortCharge.held,
  fifth.releases.join(' '),
);
console.log(
  `the plan set aside ${fromUnits(heldBefore)} XLM before this round and ${fromUnits(await fixedPlanHeld(network, plan))} XLM after it`,
);

// The three leave by Berth's own cancel, which needs no plan and returns nothing: later runs find nothing to bill.
const left = [];
for (const one of [funded, walleted, short]) {
  left.push((await one.as.cancelSubscription(one.account, one.number)).hash);
}
const sixth = await round();
check(
  'After the three end their subscriptions the biller finds them ended and bills nobody',
  sixth.billed === 0 &&
    [funded, walleted, short].every((one) => sixth.subscriptions[one.name]?.ended === 'cancelled'),
  `${sixth.ended} ended`,
);
const after = await fixedPlanRecord(network, plan);
check(
  'The plan’s own record counts the charges and nothing else: no undo, no refund, no price change',
  after.undone === before.undone &&
    after.cancelled === before.cancelled &&
    after.refunded === before.refunded &&
    after.priceRises === before.priceRises &&
    after.charges - before.charges === 5 + earlierBills.length,
  `${after.charges - before.charges} charges in this run`,
);

if (process.env.OUT && !failed) {
  const codeOf = (name) =>
    createHash('sha256')
      .update(readFileSync(at(`packages/cli/wasm/${name}`)))
      .digest('hex');
  const call = (what, hash, fn, of) => ({ what, hash, does: { kind: 'call', fn, ...(of ? { of } : {}) } });
  const price = fromUnits(terms.price);
  const subscription = async (name, active, says) => ({
    check: 'subscription',
    payer: name.split('/')[0],
    number: Number(name.split('/')[1]),
    active,
    chargedTotal: String(await total(name)),
    says,
  });
  writeFileSync(
    process.env.OUT,
    `${JSON.stringify(
      {
        network: 'testnet',
        contract,
        codeHash: codeOf('berth.wasm'),
        dropCodeHash: codeOf('berth_drop.wasm'),
        transactions: [
          call(
            `A subscriber agrees to the plan’s ${price} XLM every two minutes`,
            funded.agreed,
            'subscribe',
          ),
          call('It pays 20 XLM into its account', paidIn.hash, 'deposit'),
          call('A second subscriber agrees and pays nothing in', walleted.agreed, 'subscribe'),
          call('Its wallet enrolls the account with the purse', enrolled.hash, 'enroll', purse),
          call('The wallet allows the purse up to 40 XLM', approved.hash, 'approve', token),
          call('A third subscriber agrees and pays nothing in', short.agreed, 'subscribe'),
          call(
            `Round 1: the biller bills the first ${price} XLM from its account`,
            firstFunded.hash,
            'bill',
            plan,
          ),
          call(
            `Round 1: the biller bills the second ${price} XLM from its wallet`,
            firstWallet.hash,
            'fund_and_bill',
            purse,
          ),
          ...earlierBills
            .filter((one) => one.round === 1)
            .map((one) =>
              call(
                `Round 1: the biller bills ${one.name}, a subscriber from the run that made the plan`,
                one.hash,
                'bill',
                plan,
              ),
            ),
          call(`The third subscriber pays ${price} XLM in`, toppedUp.hash, 'deposit'),
          call('Round 4: the biller bills the third, which was short before', shortBill.hash, 'bill', plan),
          call('Round 5, the next period: the first is billed again', secondFunded.hash, 'bill', plan),
          call(
            'Round 5: the second is billed again from its wallet',
            secondWallet.hash,
            'fund_and_bill',
            purse,
          ),
          ...earlierBills
            .filter((one) => one.round === 5)
            .map((one) => call(`Round 5: ${one.name} is billed again`, one.hash, 'bill', plan)),
          ...fifth.releases.map((hash) =>
            call(
              'Round 5: the biller frees what charges of the period that is over have earned',
              hash,
              'release_all',
              plan,
            ),
          ),
          ...left.map((hash, index) =>
            call(
              `The ${['first', 'second', 'third'][index]} subscriber ends its subscription in Berth itself`,
              hash,
              'cancel_subscription',
            ),
          ),
        ],
        expect: [
          {
            check: 'plan',
            account: String(terms.account),
            plan,
            price: String(terms.price),
            undone: after.undone,
            cancelled: after.cancelled,
            refunded: String(after.refunded),
            priceRises: after.priceRises,
            says: 'the plan of the earlier run; the biller’s rounds added charges to its record and nothing else',
          },
          await subscription(
            funded.name,
            false,
            'billed twice from its account, once in each of two periods, over six rounds of the biller',
          ),
          await subscription(
            walleted.name,
            false,
            'billed twice from its wallet through the purse; its account never held anything',
          ),
          {
            check: 'purse',
            purse,
            account: String(walleted.account),
            wallet: keys.wallet.publicKey(),
            says: 'the wallet that backed the second subscriber',
          },
          await subscription(
            short.name,
            false,
            'passed over while it held nothing, billed once after it paid in, passed over again in the next period',
          ),
          ...(await Promise.all(
            earlier.map((one) =>
              subscription(
                one.name,
                true,
                `a subscriber from the run that made the plan; the biller billed it ${earlierBills.filter((bill) => bill.name === one.name).length} time(s) in this run`,
              ),
            ),
          )),
        ],
      },
      null,
      2,
    )}\n`,
  );
  console.log(`\nwrote ${process.env.OUT}`);
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
