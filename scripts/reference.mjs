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

const explorer = 'https://stellar.expert/explorer/testnet';
const rows = [
  ['Contract', `[\`${record.contract}\`](${explorer}/contract/${record.contract})`],
  ['Code hash', `\`${record.codeHash}\``],
  ['Code hash of a drop', `\`${record.dropCodeHash}\``],
  ...record.transactions.map(({ what, hash }) => [what, `[\`${hash}\`](${explorer}/tx/${hash})`]),
];
const table = [
  '| What | Value |',
  '| --- | --- |',
  ...rows.map(([what, value]) => `| ${what} | ${value} |`),
].join('\n');

const START = '<!-- reference:start -->';
const END = '<!-- reference:end -->';
const readme = readFileSync(at('README.md'), 'utf8');
const from = readme.indexOf(START);
const to = readme.indexOf(END);
if (from < 0 || to < from) throw new Error('README.md has lost the markers around the reference table');
let next = `${readme.slice(0, from + START.length)}\n\n${table}\n\n${readme.slice(to)}`;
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
