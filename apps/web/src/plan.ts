import { StrKey } from '@stellar/stellar-sdk';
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
 * Characters that are not shown, or that turn the text around them: nothing
 * a plan's name needs. Control and format characters (the ones that change
 * the direction of text among them), line and paragraph separators,
 * private-use and unassigned characters, variation selectors, and the
 * letters that are drawn as nothing.
 */
const UNSEEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;

/**
 * Reads a plan from the part of a subscribe link after `/subscribe/`, as
 * it stands in the page's address: its parts are still percent-encoded,
 * so a name with `&` or `+` in it comes through whole.
 * Returns a sentence instead when the link does not describe a plan.
 */
export function parsePlanLink(target: string): LinkedPlan | string {
  const at = target.indexOf('?');
  let address = at < 0 ? target : target.slice(0, at);
  try {
    address = decodeURIComponent(address);
  } catch {
    // Left as it is; it will not be an address.
  }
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
  // A link that says something twice could show one thing and mean another.
  for (const key of ['price', 'every', 'token', 'name']) {
    if (query.getAll(key).length > 1) return `It says "${key}" more than once.`;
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
  if (!StrKey.isValidContract(token)) return 'The token in it is not a token contract.';
  // Cut by characters, not by halves of one.
  const name = [...(query.get('name') ?? '').replace(UNSEEN, '').replace(/\s+/g, ' ').trim()]
    .slice(0, 60)
    .join('')
    .trim();
  return { contractId: parsed.contractId, merchant: parsed.id, address, token, price, period, name };
}

/** How long an allowance to the purse given from the subscribe page lasts, in days, and the most charges it covers. */
export const ALLOWANCE_DAYS = 90;
const ALLOWANCE_CHARGES = 100;

/**
 * How many charges an allowance given from the subscribe page covers: those
 * that fall in its 90 days, at most a hundred. The purse takes one price a
 * period whatever the allowance is; this only bounds how long it lasts.
 */
export function chargesAllowed(periodSeconds: number): number {
  const fit = Math.ceil((ALLOWANCE_DAYS * 86_400) / Math.max(1, periodSeconds));
  return Math.max(1, Math.min(ALLOWANCE_CHARGES, fit));
}
