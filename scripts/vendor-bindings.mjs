// Copies the generated contract bindings into the SDK, keeping only what the
// SDK uses. Run through `npm run bindings` after changing the contract.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

let src = readFileSync('target/bindings/src/index.ts', 'utf8');
src = src
  .replace('export * from "@stellar/stellar-sdk";\n', '')
  .replace('export * as contract from "@stellar/stellar-sdk/contract";\n', '')
  .replace('export * as rpc from "@stellar/stellar-sdk/rpc";\n', '')
  .replace(/if \(typeof window !== "undefined"\) \{[\s\S]*?\n\}\n/, '');
const header =
  '// Generated from the contract by `npm run bindings`. Do not edit by hand.\n' + '/* eslint-disable */\n';
writeFileSync('packages/sdk/src/bindings.ts', header + src);
console.log('packages/sdk/src/bindings.ts updated');

// The command line deploys from this copy, so nobody needs Rust to try it.
copyFileSync('target/wasm32v1-none/release/berth.wasm', 'packages/cli/wasm/berth.wasm');
console.log('packages/cli/wasm/berth.wasm updated');

// The drop contract is deployed from a copy too, and the contract tests
// load it from the first of these.
for (const to of ['contracts/drop/wasm/berth_drop.wasm', 'packages/cli/wasm/berth_drop.wasm']) {
  copyFileSync('target/wasm32v1-none/release/berth_drop.wasm', to);
  console.log(`${to} updated`);
}

// The account a passkey signs for; the page and the checker name it by this copy's hash.
copyFileSync('target/wasm32v1-none/release/berth_passkey.wasm', 'packages/cli/wasm/berth_passkey.wasm');
console.log('packages/cli/wasm/berth_passkey.wasm updated');

// The plan a merchant binds itself with; the checker names it by this copy's hash.
copyFileSync('target/wasm32v1-none/release/berth_plan.wasm', 'packages/cli/wasm/berth_plan.wasm');
console.log('packages/cli/wasm/berth_plan.wasm updated');

// The purse that pays a subscription from the subscriber's wallet; the checker names it by this copy's hash.
copyFileSync('target/wasm32v1-none/release/berth_purse.wasm', 'packages/cli/wasm/berth_purse.wasm');
console.log('packages/cli/wasm/berth_purse.wasm updated');
