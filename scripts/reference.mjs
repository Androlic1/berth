// Makes a run of the demo the reference deployment that the README, the
// landing page and `berth verify` point at:
//
//   npm run demo
//   node scripts/reference.mjs .berth/record.json ["Charge by the paid-API server=<hash>" ...]
//
// It copies the record to packages/cli/reference.json (with any further
// transactions named on the command line, each a charge under a
// subscription made by one of the examples), rewrites the table between the
// two markers in docs/DEPLOYMENTS.md and sets the contract in apps/web/src/reference.ts.
// With no argument it only rewrites the table from the record already there.
import { readFileSync, writeFileSync } from 'node:fs';

const at = (path) => new URL(`../${path}`, import.meta.url);
const [file, ...more] = process.argv.slice(2);
const record = JSON.parse(readFileSync(file ?? at('packages/cli/reference.json'), 'utf8'));
for (const entry of more) {
  const cut = entry.lastIndexOf('=');
  const what = entry.slice(0, cut);
  const hash = entry.slice(cut + 1);
  if (cut < 1 || !/^[0-9a-f]{64}$/.test(hash))
    throw new Error(`"${entry}" is not of the form "what=<transaction hash>"`);
  record.transactions = record.transactions.filter((known) => known.what !== what);
  // A transaction named here is a charge under a subscription, made by one of the examples.
  record.transactions.push({ what, hash, does: { kind: 'call', fn: 'charge' } });
}
if (record.network !== 'testnet') throw new Error('the reference deployment is one on testnet');
writeFileSync(at('packages/cli/reference.json'), `${JSON.stringify(record, null, 2)}\n`);

// What each transaction paid the network, read from Horizon: the fee the
// explorer shows for it. In XLM, seven decimals.
const fees = new Map();
for (const { hash } of record.transactions) {
  const response = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`);
  if (!response.ok) throw new Error(`Horizon does not know transaction ${hash} (${response.status})`);
  fees.set(hash, Number((await response.json()).fee_charged) / 1e7);
}
const xlm = (amount) => amount.toFixed(7).replace(/0+$/, '').replace(/\.$/, '');

const explorer = 'https://stellar.expert/explorer/testnet';
const rows = [
  ['Contract', `[\`${record.contract}\`](${explorer}/contract/${record.contract})`, ''],
  ['Code hash', `\`${record.codeHash}\``, ''],
  ['Code hash of a drop', `\`${record.dropCodeHash}\``, ''],
  ...record.transactions.map(({ what, hash }) => [
    what,
    `[\`${hash}\`](${explorer}/tx/${hash})`,
    xlm(fees.get(hash)),
  ]),
];
const table = [
  '| What | Value | Fee paid, XLM |',
  '| --- | --- | --- |',
  ...rows.map(([what, value, fee]) => `| ${what} | ${value} | ${fee} |`),
].join('\n');

// The same fees as a merchant meets them, for the tables in docs/COSTS.md.
const feeOf = (what) => {
  const found = record.transactions.find((one) => one.what === what);
  if (!found) throw new Error(`the record has no transaction called "${what}"`);
  return fees.get(found.hash);
};
// The first call of a kind on a deployment, and the first payment to an
// address, cost more than the ones after: the table on fees shows both.
const CUSTOMERS = 10_000;
const count = (n) => n.toLocaleString('en-US');
const opening = feeOf('The partner opens an account');
const costs = [
  `| For ${count(CUSTOMERS)} customers | A Stellar account for each | Berth |`,
  '| --- | --- | --- |',
  `| To have the addresses | ${count(CUSTOMERS)} XLM set aside, 1 XLM minimum balance each, returned only when an account is closed with its key | ${count(Math.round(CUSTOMERS * opening))} XLM paid once, ${xlm(opening)} for each account opened, most of it the network's charge for storing a new entry |`,
  `| To hold USDC as well | ${count(CUSTOMERS / 2)} XLM more, 0.5 XLM for each trustline | nothing more: the contract holds the token, an account is a number |`,
  `| Keys to keep safe | ${count(CUSTOMERS)} | none: an address is the contract and the id |`,
  '| Sweeping the money together | a transaction from each account | none: one contract holds it, and each balance is a number in it |',
].join('\n');
const both = (first, later) => `${xlm(feeOf(first))} | ${xlm(feeOf(later))}`;
const once = (what) => `${xlm(feeOf(what))} | |`.replace('| |', '| not measured apart');
const perUse = [
  '| What happens | Who pays the network | The first time, XLM | Every time after, XLM |',
  '| --- | --- | --- | --- |',
  `| An account is opened (the first on a new deployment, then each one after) | its owner | ${both('An account is opened', 'The partner opens an account')} |`,
  `| A merchant creates an invoice (the same) | the merchant | ${both('An invoice is created', 'An exact invoice is created')} |`,
  `| A customer signs a subscription limit (the same) | the customer | ${both('The customer signs a limit', 'The customer signs up for a plan')} |`,
  `| A customer pays a W deposit address (the first payment a deployment ever gets, then each one after) | the customer | ${both('Payment to a W address', 'Part of the invoice is paid')} |`,
  `| A customer pays a drop address (the first payment to that address, then later ones to it) | the customer | ${both("First payment to an account's drop address", 'A later payment to the same drop address')} |`,
  `| A payment to a drop address is collected, no attester (the first collection from that address, then later ones) | whoever collects | ${both('Its first collection', 'A later collection from it')} |`,
  `| A period of a subscription is charged | the merchant | ${both('Billing, first period', 'Billing, next period')} |`,
  `| An attester reports a deposit | the attester | ${once('A false report by one attester')} |`,
  `| A merchant withdraws | the merchant | ${once('Withdrawal')} |`,
  `| A guardian key is set | the operator | ${once('The guardian key is set')} |`,
].join('\n');

const START = '<!-- reference:start -->';
const END = '<!-- reference:end -->';
const LIST = 'docs/DEPLOYMENTS.md';
const readme = readFileSync(at(LIST), 'utf8');
const from = readme.indexOf(START);
const to = readme.indexOf(END);
if (from < 0 || to < from) throw new Error(`${LIST} has lost the markers around the reference table`);
let next = `${readme.slice(0, from + START.length)}\n\n${table}\n\n${readme.slice(to)}`;
// The tables on cost, between their own markers, in docs/COSTS.md.
const COSTS_START = '<!-- costs:start -->';
const COSTS_END = '<!-- costs:end -->';
const costsDoc = readFileSync(at('docs/COSTS.md'), 'utf8');
const costsFrom = costsDoc.indexOf(COSTS_START);
const costsTo = costsDoc.indexOf(COSTS_END);
if (costsFrom < 0 || costsTo < costsFrom)
  throw new Error('docs/COSTS.md has lost the markers around the cost tables');
writeFileSync(
  at('docs/COSTS.md'),
  `${costsDoc.slice(0, costsFrom + COSTS_START.length)}\n\n${costs}\n\n${perUse}\n\n${costsDoc.slice(costsTo)}`,
);
// The commands under the table name the contract too.
const before = next.match(/BERTH_CONTRACT=(C[A-Z2-7]{55})/)?.[1];
if (before) next = next.replaceAll(before, record.contract);
writeFileSync(at(LIST), next);
// The README names the contract as well.
if (before) {
  const front = readFileSync(at('README.md'), 'utf8');
  writeFileSync(at('README.md'), front.replaceAll(before, record.contract));
}

const source = at('apps/web/src/reference.ts');
writeFileSync(
  source,
  readFileSync(source, 'utf8').replace(
    /REFERENCE_CONTRACT = '[A-Z2-7]+'/,
    `REFERENCE_CONTRACT = '${record.contract}'`,
  ),
);
console.log(
  `reference: ${record.contract}, ${record.transactions.length} transactions. Run prettier, then npm run verify.`,
);

// The sample merchant page names the reference merchant's account (account 1) by its address.
const { depositAddress } = await import('../packages/sdk/dist/index.js');
const demo = at('apps/web/public/button-demo.html');
writeFileSync(
  demo,
  readFileSync(demo, 'utf8').replace(/'W[A-Z2-7]{68}'/, `'${depositAddress(record.contract, 1n)}'`),
);
