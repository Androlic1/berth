import type { Account, Subscription } from './bindings.js';
import type { At } from './due.js';
import { NotSentError } from './errors.js';

/** What a merchant sells on repeat: a price, taken once every period. */
export interface Plan {
  /** A short name of the merchant's own, e.g. `pro`. */
  name: string;
  token: string;
  /** Taken once per period. */
  price: bigint;
  /** Length of a period in seconds. A subscription fits when its own period is the same. */
  periodSeconds: number;
}

/**
 * Where a subscription stands for a price at one moment.
 *
 * - `paid`: the price of the current period has been charged.
 * - `due`: it has not, and a charge would go through.
 * - `short`: it has not, and the paying account holds too little.
 * - `ended`: nothing can be charged under it any more, see `reason`.
 */
export type BillingState = 'paid' | 'due' | 'short' | 'ended';

export type EndReason =
  /** Either side cancelled it. */
  | 'cancelled'
  /** The end date the subscriber set has passed. */
  | 'expired'
  /** The paying account changed owner, which ends everything the old owner agreed to. */
  | 'owner changed'
  /** The total the subscriber allowed leaves less than the price. */
  | 'total reached'
  /** The limit per period the subscriber set is below the price. */
  | 'limit below price';

export interface Billing {
  state: BillingState;
  /** What is still to be charged for the current period. Zero when paid or ended. */
  due: bigint;
  /** The period this moment falls in, Unix seconds. */
  periodStart: bigint;
  periodEnd: bigint;
  /** The end of the period that is paid for. Zero when the current one is not. */
  paidThrough: bigint;
  /** What the price of the current period has been charged so far. */
  charged: bigint;
  /** Why it ended, when it did. */
  reason?: EndReason;
}

/**
 * Works out where a subscription stands for `price` at `now` (Unix seconds),
 * from what the ledger holds. Nothing is read here and nothing is kept
 * anywhere else: the subscription on the ledger is the whole record.
 *
 * The contract counts what was charged in the period that started at
 * `period_start` and starts a new count once a period has passed, at the
 * next charge. So a count from a period that is over is no longer a count
 * for now; this does the same sum the contract will.
 *
 * Pass `account` (the paying account, as read from the ledger) to notice
 * a change of owner, and `balance` (what it holds in the subscription's
 * token) to tell `due` from `short`. Without them the answer assumes the
 * owner is the same and the money is there.
 */
export function billingOf(
  subscription: Subscription,
  price: bigint,
  now: bigint,
  extra: { account?: Account; balance?: bigint } = {},
): Billing {
  const period = subscription.period;
  // A time from a slightly older ledger than the subscription was read
  // from can lie before the start of its period. The period is the same.
  const at = now > subscription.period_start ? now : subscription.period_start;
  const elapsed = at - subscription.period_start;
  const rolled = period > 0n && elapsed >= period;
  const periodStart = rolled
    ? subscription.period_start + (elapsed / period) * period
    : subscription.period_start;
  const periodEnd = periodStart + period;
  const charged = rolled ? 0n : subscription.charged_in_period;
  const paidThrough = price > 0n && charged >= price ? periodEnd : 0n;
  const base = { periodStart, periodEnd, paidThrough, charged };
  const ended = (reason: EndReason): Billing => ({ state: 'ended', due: 0n, ...base, reason });

  if (!subscription.active) return ended('cancelled');
  if (subscription.expires_at !== 0n && now > subscription.expires_at) return ended('expired');
  if (
    extra.account &&
    (extra.account.owner !== subscription.owner || extra.account.handovers !== subscription.handovers)
  ) {
    return ended('owner changed');
  }
  if (paidThrough !== 0n) return { state: 'paid', due: 0n, ...base };
  if (subscription.limit < price) return ended('limit below price');
  const due = price - charged;
  if (subscription.max_total !== 0n && subscription.max_total - subscription.charged_total < due) {
    return ended('total reached');
  }
  if (extra.balance !== undefined && extra.balance < due) return { state: 'short', due, ...base };
  return { state: 'due', due, ...base };
}

/**
 * The plan a subscription pays for: the same token and period, and a limit
 * that covers the price. When several fit, the dearest one the limit
 * covers, since that is what the subscriber agreed to pay up to.
 */
export function planOf(subscription: Subscription, plans: readonly Plan[]): Plan | undefined {
  let best: Plan | undefined;
  for (const plan of plans) {
    if (plan.token !== subscription.token) continue;
    if (BigInt(plan.periodSeconds) !== subscription.period) continue;
    if (plan.price > subscription.limit) continue;
    if (!best || plan.price > best.price) best = plan;
  }
  return best;
}

/** The separate reads a charge for a period is decided on. `Berth.bill` gives the real ones. */
export interface BillingReads {
  /** The sequence number of the key that will sign the charge. */
  sequence(): Promise<At<bigint>>;
  subscription(): Promise<At<Subscription | undefined>>;
  /** The paying account. */
  account(): Promise<At<Account | undefined>>;
  /** What the paying account holds in `token`. */
  balance(token: string): Promise<At<bigint>>;
  /** The close time of a ledger that has closed, Unix seconds. */
  clock(): Promise<bigint>;
}

/** What `readBilling` found, and the sequence number it holds for. */
export interface BillingRead {
  billing: Billing;
  /** The signing key's sequence number, read before the subscription was. */
  sequence: bigint;
  subscription: Subscription;
}

/**
 * Reads where a subscription stands, in an order that makes one charge per
 * period safe even when two programs bill with the same key.
 *
 * The danger is this. Two billers read the subscription at the same
 * moment, both see the period unpaid and both charge. Where the
 * subscriber's limit is exactly the price the contract refuses the second
 * charge. Where the limit is higher it would go through.
 *
 * Every charge is signed by the merchant's key, and a key's transactions
 * are numbered: the ledger applies number n+1 once and refuses a second
 * transaction with it. So the number is read first and the subscription
 * after it, from a ledger that is not older. A charge by anyone else then
 * either happened before the number was read, in which case the
 * subscription read shows it and nothing is charged; or it happens after,
 * in which case it takes number n+1 and the transaction built here, with
 * the same number, is refused. The caller must build its transaction on
 * `sequence` and nothing newer.
 */
export async function readBilling(
  reads: BillingReads,
  price: bigint,
  attempts = 4,
  pauseMs = 500,
): Promise<BillingRead> {
  for (let attempt = 1; ; attempt += 1) {
    const sequence = await reads.sequence();
    const [found, account, now] = await Promise.all([reads.subscription(), reads.account(), reads.clock()]);
    if (!found.value) throw new Error('this subscription is not on the ledger');
    const subscription = found.value;
    const balance = await reads.balance(subscription.token);
    // A read from before the number was read proves nothing about a charge
    // that came in between. Ledger 0 means the server did not say.
    const behind = [found.ledger, balance.ledger].some((ledger) => ledger !== 0 && ledger < sequence.ledger);
    if (!behind) {
      return {
        billing: billingOf(subscription, price, now, { account: account.value, balance: balance.value }),
        sequence: sequence.value,
        subscription,
      };
    }
    if (attempt >= attempts) {
      throw new NotSentError(
        'the server kept answering from an older ledger than the one the key was read from. Nothing was sent; try again',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}
