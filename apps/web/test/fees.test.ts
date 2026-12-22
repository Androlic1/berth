import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UNUSUAL_FEE, feeText } from '../src/fees';

test('a fee is written in XLM, to four decimals at most', () => {
  assert.equal(feeText(87_931_128n), '8.7931');
  assert.equal(feeText(1_963n), '0.0002');
  assert.equal(feeText(10_000_000n), '1');
  assert.equal(feeText(259_162_907n), '25.9163');
  assert.equal(feeText(49n), '0');
  assert.equal(feeText(12_500_000n), '1.25');
  assert.ok(87_931_128n > UNUSUAL_FEE && 1_790_000n < UNUSUAL_FEE);
});
