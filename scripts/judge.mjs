// Checks every record in packages/cli against the networks, all at once.
//
//   npm run judge
//
// Each record is checked by `berth verify`, as running it by hand would;
// the checks only read, so they run side by side and their reports are
// printed one after another in a fixed order. There are nine, and a
// tenth once a plan is recorded on mainnet (packages/cli/mainnet-plan.json,
// written by scripts/mainnet-plan.mjs). The exit code is zero
// only when every check passed.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = 'packages/cli/dist/main.js';
const checks = [
  ['the reference deployment', ['verify']],
  ['a stablecoin: USDC', ['verify', 'packages/cli/usdc.json']],
  ['a subscriber with only a passkey', ['verify', 'packages/cli/passkey.json']],
  ['a passkey subscriber in USDC', ['verify', 'packages/cli/passkey-usdc.json']],
  ['a plan the merchant cannot break', ['verify', 'packages/cli/plan.json']],
  ['paid from the wallet', ['verify', 'packages/cli/purse.json']],
  ['a plan billed unattended', ['verify', 'packages/cli/plan-biller.json']],
  ['a standing plan billed every day', ['verify', 'packages/cli/daily-plan.json']],
  ['mainnet', ['--network', 'mainnet', 'verify', 'packages/cli/mainnet.json']],
];
if (existsSync(new URL('../packages/cli/mainnet-plan.json', import.meta.url))) {
  checks.push(['a plan on mainnet', ['--network', 'mainnet', 'verify', 'packages/cli/mainnet-plan.json']]);
}

const started = Date.now();
const runs = checks.map(
  ([, args]) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [cli, ...args], { cwd: root });
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      child.on('close', (code) => resolve({ code: code ?? 1, output }));
      child.on('error', (error) => resolve({ code: 1, output: String(error) }));
    }),
);

let failed = 0;
for (const [index, [name, args]] of checks.entries()) {
  const { code, output } = await runs[index];
  console.log(`\n== ${name}: berth ${args.join(' ')}`);
  process.stdout.write(output.endsWith('\n') ? output : `${output}\n`);
  if (code !== 0) failed += 1;
}
const seconds = Math.round((Date.now() - started) / 1000);
console.log(
  failed
    ? `\n${failed} of ${checks.length} checks FAILED (${seconds} s)`
    : `\nAll ${checks.length} checks passed in ${seconds} s.`,
);
process.exit(failed ? 1 : 0);
