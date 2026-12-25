// Checks what is recorded about mainnet against mainnet, reading only.
//
//   npm run verify:mainnet
//
// The deployment itself (packages/cli/mainnet.json) is always checked. The
// standing plan (packages/cli/mainnet-plan.json) is checked once
// scripts/mainnet-plan.mjs has made it and written its record; until then
// that is said and the check passes on the deployment alone.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const records = ['packages/cli/mainnet.json'];
const plan = 'packages/cli/mainnet-plan.json';
const planned = existsSync(new URL(`../${plan}`, import.meta.url));
if (planned) records.push(plan);

let failed = 0;
for (const record of records) {
  console.log(`\n== berth --network mainnet verify ${record}`);
  const ran = spawnSync(
    process.execPath,
    ['packages/cli/dist/main.js', '--network', 'mainnet', 'verify', record],
    { cwd: root, stdio: 'inherit' },
  );
  if (ran.status !== 0) failed += 1;
}
if (!planned) {
  console.log(`\nNo plan is recorded on mainnet yet (${plan} is absent), so there is nothing more to check.`);
}
process.exit(failed ? 1 : 0);
