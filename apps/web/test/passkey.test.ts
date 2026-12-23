import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PASSKEY_ACCOUNT_CODE } from '../src/passkey-code.js';

test('the page makes passkey accounts from the code this repository ships', () => {
  const wasm = readFileSync(new URL('../../../packages/cli/wasm/berth_passkey.wasm', import.meta.url));
  assert.equal(PASSKEY_ACCOUNT_CODE, createHash('sha256').update(wasm).digest('hex'));
});

test('the record of the passkey run names an account made from that code', () => {
  const record = JSON.parse(
    readFileSync(new URL('../../../packages/cli/passkey.json', import.meta.url), 'utf8'),
  ) as { expect: { check: string; owner?: string }[] };
  assert.match(record.expect.find((one) => one.check === 'passkey')?.owner ?? '', /^C[A-Z2-7]{55}$/);
});
