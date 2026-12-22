/**
 * Above this a fee is said to be unusual: two XLM. A call of this contract
 * costs a fraction of one, and the most a request offers on top for being
 * included is one XLM (collecting).
 */
export const UNUSUAL_FEE = 20_000_000n;

/** A fee in XLM, to four decimals at most: 87931128 stroops is 8.7931. */
export function feeText(stroops: bigint): string {
  const tenThousandths = (stroops + 500n) / 1000n;
  const whole = tenThousandths / 10_000n;
  const rest = (tenThousandths % 10_000n).toString().padStart(4, '0').replace(/0+$/, '');
  return rest ? `${whole}.${rest}` : whole.toString();
}
