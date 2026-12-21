// Makes a run of the demo the reference deployment that the README, the
// landing page and `berth verify` point at:
//
//   npm run demo
//   node scripts/reference.mjs .berth/record.json ["Charge by the paid-API server=<hash>" ...]
//
// It copies the record to packages/cli/reference.json (with any further
// transactions named on the command line, each a charge under a
// subscription made by one of the examples), rewrites the table between the
// two markers in README.md and sets the contract in apps/web/src/reference.ts.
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

// The same fees as a merchant meets them, for the README's section on cost.
const feeOf = (what) => {
  const found = record.transactions.find((one) => one.what === what);
  if (!found) throw new Error(`the record has no transaction called "${what}"`);
  return fees.get(found.hash);
};
// A deployment's first call of a kind also pays to keep the contract's code
// on the ledger for longer, so the tables use the second one of each.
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
const perUse = [
  '| What happens | Who pays the network | Fee, XLM |',
  '| --- | --- | --- |',
  `| A customer pays a deposit address | the customer | ${xlm(feeOf('Part of the invoice is paid'))} |`,
  `| An attester reports a deposit | the attester | ${xlm(feeOf('A false report by one attester'))} |`,
  `| A payment to a drop address is collected, no attester | whoever collects | ${xlm(feeOf('Its collection by a bystander'))} |`,
  `| A merchant creates an invoice | the merchant | ${xlm(feeOf('An exact invoice is created'))} |`,
  `| A customer signs a subscription limit, once | the customer | ${xlm(feeOf('The customer signs up for a plan'))} |`,
  `| A period of a subscription is charged | the merchant | ${xlm(feeOf('Billing, next period'))} |`,
  `| A merchant withdraws | the merchant | ${xlm(feeOf('Withdrawal'))} |`,
  `| A guardian key is set, once | the operator | ${xlm(feeOf('The guardian key is set'))} |`,
].join('\n');

const START = '<!-- reference:start -->';
const END = '<!-- reference:end -->';
const readme = readFileSync(at('README.md'), 'utf8');
const from = readme.indexOf(START);
const to = readme.indexOf(END);
if (from < 0 || to < from) throw new Error('README.md has lost the markers around the reference table');
let next = `${readme.slice(0, from + START.length)}\n\n${table}\n\n${readme.slice(to)}`;
// The tables on cost, between their own markers.
const COSTS_START = '<!-- costs:start -->';
const COSTS_END = '<!-- costs:end -->';
const costsFrom = next.indexOf(COSTS_START);
const costsTo = next.indexOf(COSTS_END);
if (costsFrom < 0 || costsTo < costsFrom)
  throw new Error('README.md has lost the markers around the cost tables');
next = `${next.slice(0, costsFrom + COSTS_START.length)}\n\n${costs}\n\n${perUse}\n\n${next.slice(costsTo)}`;
// The commands under the table name the contract too.
const before = next.match(/BERTH_CONTRACT=(C[A-Z2-7]{55})/)?.[1];
if (before) next = next.replaceAll(before, record.contract);
writeFileSync(at('README.md'), next);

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
