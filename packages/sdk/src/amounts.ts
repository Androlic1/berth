/**
 * Converts a decimal string such as "12.5" to the token's smallest unit.
 * Stellar assets use 7 decimals.
 */
export function toUnits(value: string, decimals = 7): bigint {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(value.trim());
  if (!match) throw new Error(`not a decimal amount: ${value}`);
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) throw new Error(`more than ${decimals} decimals: ${value}`);
  const units = BigInt(match[1]! + fraction.padEnd(decimals, '0'));
  // Token amounts are 128-bit signed numbers; nothing larger can be sent.
  if (units >= 1n << 127n) throw new Error(`too large for a token amount: ${value}`);
  return units;
}

/** Converts smallest units back to a decimal string without trailing zeros. */
export function fromUnits(units: bigint, decimals = 7): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return (negative ? '-' : '') + whole + (fraction ? '.' + fraction : '');
}
