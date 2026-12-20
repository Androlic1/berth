import {
  TESTNET,
  isDepositAddress,
  isInvoiceId,
  nativeToken,
  parseDepositAddress,
  toUnits,
} from '@berth/sdk';

/** A plan as a link carries it: who is paid, how much, how often. */
export interface LinkedPlan {
  contractId: string;
  /** The merchant's account. */
  merchant: bigint;
  /** The merchant's `W...` address, as in the link. */
  address: string;
  token: string;
  price: bigint;
  /** Seconds. */
  period: number;
  /** The merchant's name for the plan. Shown as text, never trusted. */
  name: string;
}

/** Ten years: longer than any period a plan is billed by. */
const LONGEST = 315_360_000;

/** "30 days", "2 minutes", "day": a period in words. */
export function periodText(seconds: number): string {
  const units: [number, string][] = [
    [86_400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ];
  for (const [size, name] of units) {
    if (seconds >= size && seconds % size === 0) {
      const count = seconds / size;
      return count === 1 ? name : `${count} ${name}s`;
    }
  }
  return seconds === 1 ? 'second' : `${seconds} seconds`;
}

/** The part of a page address after `#` that asks a customer to subscribe to a plan. */
export function planLink(plan: {
  address: string;
  price: string;
  period: number;
  token: string;
  name?: string;
}): string {
  const query = new URLSearchParams({ price: plan.price, every: String(plan.period) });
  if (plan.token !== nativeToken(TESTNET)) query.set('token', plan.token);
  if (plan.name) query.set('name', plan.name);
  return `/subscribe/${plan.address}?${query.toString()}`;
}

/**
 * Reads a plan from the part of a subscribe link after `/subscribe/`.
 * Returns a sentence instead when the link does not describe a plan.
 */
export function parsePlanLink(target: string): LinkedPlan | string {
  const at = target.indexOf('?');
  const address = at < 0 ? target : target.slice(0, at);
  const query = new URLSearchParams(at < 0 ? '' : target.slice(at + 1));
  let parsed: { contractId: string; id: bigint };
  try {
    if (!isDepositAddress(address)) throw new Error('not an address');
    parsed = parseDepositAddress(address);
  } catch {
    return 'It should name the merchant by an address that starts with W and is 69 characters long.';
  }
  if (parsed.id === 0n || isInvoiceId(parsed.id)) {
    return 'The address in it is not the address of an account, so nobody could be paid.';
  }
  let price: bigint;
  try {
    price = toUnits(query.get('price') ?? '');
  } catch {
    return 'It does not say a price.';
  }
  if (price <= 0n) return 'Its price is not more than zero.';
  const every = query.get('every') ?? '';
  const period = /^\d{1,9}$/.test(every) ? Number(every) : 0;
  if (period < 1 || period > LONGEST) return 'It does not say how often the price is taken.';
  const token = query.get('token') ?? nativeToken(TESTNET);
  if (!/^C[A-Z2-7]{55}$/.test(token)) return 'The token in it is not a token contract.';
  const name = (query.get('name') ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return { contractId: parsed.contractId, merchant: parsed.id, address, token, price, period, name };
}
