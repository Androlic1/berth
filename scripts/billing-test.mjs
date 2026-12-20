// A test of billing against testnet: `npm run billing:test`. About five minutes.
//
// It deploys a fresh contract with keys made on the spot and checks the two
// things billing promises.
//
// 1. A period is charged once. Six billers with the same merchant key are
//    started in the same instant, for four periods in a row, on a
//    subscription whose limit would allow three charges per period. No
//    period may end charged twice.
// 2. An account that runs short is handled without charging twice or
//    nagging twice: it is reported past due once, lapsed once after the
//    grace time, charged when it is topped up, and ended by the biller only
//    when the merchant asked for that. Every notice is checked against the
//    shared secret by a receiver started here.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { Keypair } from '@stellar/stellar-sdk';
import { Biller, verifyNotice } from '@berth/attester';
import { TESTNET, Berth, deployBerth, fundWithFriendbot, nativeToken, toUnits, uploadWasm } from '@berth/sdk';

const network = TESTNET;
const xlm = nativeToken(network);
const started = Date.now();
const log = (...text) =>
  console.log(`[${String(Math.round((Date.now() - started) / 1000)).padStart(4)}s]`, ...text);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const check = (ok, what) => {
  if (!ok) failed += 1;
  log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};

const BILLERS = Number(process.env.BILLERS ?? 6);
const PERIODS = Number(process.env.PERIODS ?? 4);
const PERIOD = 20;
const price = toUnits('0.1');

// ---- a fresh deployment ----------------------------------------------------

const keys = { admin: Keypair.random(), merchant: Keypair.random(), customer: Keypair.random() };
await Promise.all(Object.values(keys).map((key) => fundWithFriendbot(network, key.publicKey())));
const wasm = readFileSync(new URL('../packages/cli/wasm/berth.wasm', import.meta.url));
const { wasmHash } = await uploadWasm({ network, deployer: keys.admin, wasm });
const deployed = await deployBerth({
  network,
  deployer: keys.admin,
  wasmHash,
  admin: keys.admin.publicKey(),
  attesters: [keys.admin.publicKey()],
  config: { threshold: 1 },
});
const berth = new Berth({ contractId: deployed.contractId, network });
const merchant = berth.as(keys.merchant);
const customer = berth.as(keys.customer);
const merchantAccount = (await merchant.openAccount()).value;
log(`contract ${deployed.contractId}, merchant account ${merchantAccount}`);

/** Opens an account for the customer with `funds` in it and subscribes it to the merchant. */
const subscriber = async (funds, limit) => {
  const account = (await customer.openAccount()).value;
  await customer.deposit(account, xlm, funds);
  const number = (
    await customer.subscribe({
      payer: account,
      merchant: merchantAccount,
      token: xlm,
      limit,
      periodSeconds: PERIOD,
    })
  ).value;
  return { account, number, name: `${account}/${number}` };
};

/** Waits until the subscription is in a period that is not paid yet. */
const unpaidPeriod = async ({ account, number }) => {
  for (;;) {
    const now = await berth.billing(account, number, price);
    if (now.state !== 'paid') return now;
    await sleep(2000);
  }
};

// ---- 1. several billers, one key, the same instant ---------------------------

log(`1. ${BILLERS} billers with one key at the same instant, ${PERIODS} periods of ${PERIOD} s`);
const raced = await subscriber(toUnits('5'), price * 3n);
log(`subscription ${raced.name}: 0.1 XLM is the price, the limit would allow 0.3 XLM per period`);
// A biller that loses the race for the key's sequence number builds again,
// and by then the next period may have begun: that charge is the next
// period's, and right. So what is counted is periods, as the ledger dates
// them: no period may be charged twice, whatever round the charge came from.
const periodsCharged = new Set();
for (let round = 1; round <= PERIODS; round += 1) {
  await unpaidPeriod(raced);
  const began = Date.now();
  const results = await Promise.allSettled(
    Array.from({ length: BILLERS }, () =>
      // Each its own client, as separate programs would have.
      berth.as(keys.merchant).bill(raced.account, raced.number, price),
    ),
  );
  const charges = results.filter((r) => r.status === 'fulfilled' && r.value.charged > 0n).map((r) => r.value);
  const nothing = results.filter((r) => r.status === 'fulfilled' && r.value.charged === 0n).length;
  const gaveUp = results.filter((r) => r.status === 'rejected');
  let twice = 0;
  for (const charge of charges) {
    const period = charge.before.periodStart.toString();
    if (periodsCharged.has(period) || charge.charged !== price) twice += 1;
    periodsCharged.add(period);
  }
  const after = await berth.subscription(raced.account, raced.number);
  check(
    charges.length >= 1 &&
      twice === 0 &&
      after.charged_total === price * BigInt(periodsCharged.size) &&
      after.charged_in_period <= price,
    `round ${round}: ${BILLERS} at once, ${charges.length} charged` +
      (charges.length > 1 ? ' (each a period of its own: the round ran into the next one)' : '') +
      `, ${nothing} found nothing due, ${gaveUp.length} gave up without sending ` +
      `(${Math.round((Date.now() - began) / 1000)} s); ${periodsCharged.size} periods charged, ` +
      `${berthUnits(after.charged_total)} XLM in all`,
  );
  for (const reason of new Set(gaveUp.map((r) => String(r.reason?.message ?? r.reason).slice(0, 100)))) {
    log(`       ${reason}`);
  }
}
check(
  (await berth.subscription(raced.account, raced.number)).charged_total ===
    price * BigInt(periodsCharged.size),
  `${periodsCharged.size} periods were charged ${BILLERS * PERIODS} times over at once, and each was paid once`,
);

function berthUnits(units) {
  const text = units.toString().padStart(8, '0');
  return `${text.slice(0, -7)}.${text.slice(-7)}`.replace(/\.?0+$/, '');
}

// ---- 2. an account that runs short -------------------------------------------

log('2. an account that runs short, with a receiver that checks every notice');
const SECRET = 'whsec_billing_test';
const got = [];
let badSignatures = 0;
const receiver = http.createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', async () => {
    if (await verifyNotice(SECRET, request.headers['berth-signature'], body)) got.push(JSON.parse(body));
    else badSignatures += 1;
    response.writeHead(200).end();
  });
});
await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${receiver.address().port}/billing`;

// Enough for one period and half of the next.
const short = await subscriber(toUnits('0.15'), price);
log(`subscription ${short.name}: 0.15 XLM in the account, 0.1 XLM every ${PERIOD} s`);
// The other subscription fits the plan too; it is ended so only this one is billed here.
await customer.cancelSubscription(raced.account, raced.number);

const saved = { value: undefined };
const store = { load: () => saved.value, save: (next) => (saved.value = structuredClone(next)) };
const since = await berth.since();
const biller = (extra = {}) =>
  new Biller({
    berth: merchant,
    rpcUrl: network.rpcUrl,
    merchant: merchantAccount,
    plans: [{ name: 'test', token: xlm, price, periodSeconds: PERIOD }],
    delivery: { url, secret: SECRET },
    startLedger: since,
    graceSeconds: 25,
    store,
    ...extra,
  });
const types = () => got.filter((notice) => notice.data.subscription === short.name).map((n) => n.type);

let running = biller();
let round = await running.round();
check(
  round.charged === 1 && types().join() === 'billing.paid',
  `the first period is charged and reported: ${types().join()}`,
);
const first = got.findLast((notice) => notice.type === 'billing.paid');
check(
  first?.txHash?.length === 64 && first.data.amount === price.toString(),
  'the notice names the transaction and the amount',
);

let standing = await unpaidPeriod(short);
check(standing.state === 'short', `in the second period the account holds 0.05 XLM and is ${standing.state}`);
round = await running.round();
check(
  round.short === 1 && round.charged === 0 && types().join() === 'billing.paid,billing.past_due',
  `nothing is charged and it is reported past due: ${types().join()}`,
);
await running.round();
check(
  types().filter((type) => type === 'billing.past_due').length === 1,
  'past due is said once, not every run',
);
running = biller();
await running.round();
check(
  types().join() === 'billing.paid,billing.past_due',
  'a biller started again from its file repeats nothing',
);
log('     waiting out the grace time of 25 s');
await sleep(27_000);
round = await running.round();
check(
  round.lapsed === 1 && types().at(-1) === 'billing.lapsed',
  `after the grace time it is reported lapsed: ${types().join()}`,
);
check(
  (await berth.subscription(short.account, short.number)).active,
  'the subscription is still on: ending it is the merchant’s decision',
);

await customer.deposit(short.account, xlm, toUnits('0.1'));
round = await running.round();
const recovered = got.findLast((notice) => notice.type === 'billing.paid');
check(
  round.charged === 1 && types().at(-1) === 'billing.paid' && recovered?.data.recovered === true,
  `topped up: charged at the next run and reported as recovered: ${types().join()}`,
);

await unpaidPeriod(short);
running = biller({ cancelLapsed: true, graceSeconds: 5 });
await running.round();
await sleep(7000);
await running.round();
await running.round();
const end = await berth.subscription(short.account, short.number);
check(
  !end.active,
  'short again, with the merchant asking for lapsed subscriptions to be ended: ended on the ledger',
);
check(
  types().slice(-3).join() === 'billing.past_due,billing.lapsed,billing.ended',
  `reported: ${types().slice(-3).join()}`,
);
check(
  end.charged_total === price * 2n,
  `charged ${berthUnits(end.charged_total)} XLM in all: two periods, neither twice`,
);
check(badSignatures === 0, `every notice carried a valid signature (${got.length} notices)`);
check(new Set(got.map((notice) => notice.id)).size === got.length, 'no notice arrived twice');
receiver.close();

log(failed === 0 ? 'PASSED' : `FAILED: ${failed} check(s)`);
process.exit(failed === 0 ? 0 : 1);
