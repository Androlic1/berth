import {
  Berth,
  PurseError,
  contractCodeHash,
  fixedPlanBill,
  fixedPlanFree,
  fixedPlanHeld,
  fixedPlanRecord,
  fixedPlanTerms,
  purseShortfall,
  purseWalletOf,
  readEvents,
  type FixedPlanBill,
  type FixedPlanRecord,
  type FixedPlanTerms,
  type Subscription,
} from '@berth/sdk';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import type { Place } from './places';

/**
 * What the merchant's page reads about one plan: its terms, its own record,
 * who is subscribed, what is due, and what can be taken out. All of it comes
 * from the ledger; nothing here needs a key or holds one.
 */

/** One subscription to the plan's account. */
export interface Subscriber {
  account: bigint;
  number: number;
  subscription: Subscription;
  bill: FixedPlanBill;
  /** The Unix time from which the plan can bill it next. */
  due: number;
  /** What the paying account holds in the plan's token. */
  holds: bigint;
  /** The wallet that pays for the account through the purse at the moment of a charge, when one enrolled. */
  wallet?: string;
  /**
   * Set when a bill is due, the account holds too little and the purse
   * would not take the price from the wallet now: the purse's own name for
   * why, for example `OverBudget`. Read from the purse, which asks nobody.
   */
  refusal?: string;
}

export interface PlanState {
  plan: string;
  terms: FixedPlanTerms;
  record: FixedPlanRecord;
  /** What the plan's account holds, what of it is set aside for subscribers, and what the merchant can take out now. */
  balance: bigint;
  held: bigint;
  free: bigint;
  /** What Berth keeps of each charge on this deployment, in hundredths of a percent. */
  feeBps: number;
  /** The ledger's time when this was read, and this browser's time then. */
  ledgerNow: number;
  readAt: number;
  subscribers: Subscriber[];
  /**
   * False while only the subscriptions agreed in the last week are known.
   * The servers keep a week of events; older ones are found by going
   * through every account of the contract once, which takes a little longer.
   */
  whole: boolean;
}

/** What is known of a plan's subscribers between two reads. */
interface Known {
  keys: Set<string>;
  cursor?: string;
  whole: boolean;
  sweeping?: Promise<void>;
}
const known = new Map<string, Known>();

const symbol = (name: string) => xdr.ScVal.scvSymbol(name).toXDR('base64');

/** Subscriptions agreed since the last read, from the contract's own events. */
async function fromEvents(place: Place, account: bigint, into: Known): Promise<void> {
  const page = await readEvents({
    rpcUrl: place.network.rpcUrl,
    filters: [
      { type: 'contract', contractIds: [place.contract], topics: [[symbol('subscribed'), '*', '*']] },
    ],
    cursor: into.cursor,
  });
  for (const event of page.events) {
    if (event.inSuccessfulContractCall === false) continue;
    const data = scValToNative(xdr.ScVal.fromXDR(event.value, 'base64')) as { merchant?: unknown };
    if (typeof data.merchant !== 'bigint' || data.merchant !== account) continue;
    const [, payer, number] = event.topic.map(
      (topic) => scValToNative(xdr.ScVal.fromXDR(topic, 'base64')) as unknown,
    );
    into.keys.add(`${String(payer)}/${String(number)}`);
  }
  into.cursor = page.cursor;
}

/** Every account of the contract, asked once for subscriptions to `account`. */
async function sweep(berth: Berth, account: bigint, into: Known): Promise<void> {
  const count = await berth.accountCount();
  for (let top = count; top >= 1n; top -= 40n) {
    const low = top - 39n > 1n ? top - 39n : 1n;
    const ids = Array.from({ length: Number(top - low) + 1 }, (_, i) => top - BigInt(i));
    const counts = await Promise.all(ids.map((id) => berth.subscriptionCount(id)));
    const having = ids.filter((id, i) => counts[i]! > 0 && id !== account);
    const lists = await Promise.all(having.map((id) => berth.subscriptions(id)));
    lists.forEach((list, i) => {
      for (const found of list) {
        if (found.subscription.merchant === account) into.keys.add(`${having[i]}/${found.number}`);
      }
    });
  }
  into.whole = true;
}

/**
 * Reads a plan for its merchant. Refuses an address that is not a plan this
 * site knows the code of, or a plan of another Berth contract: the page
 * would otherwise show, and ask a wallet to sign for, something it cannot
 * vouch for.
 */
export async function readPlan(place: Place, plan: string): Promise<PlanState> {
  const network = place.network;
  const code = await contractCodeHash(network, plan);
  if (code === undefined) throw new Error('No contract stands at this address on the test network.');
  if (code !== place.planCode) {
    throw new Error('The contract at this address does not run the plan code this site was built with.');
  }
  const terms = await fixedPlanTerms(network, plan);
  if (terms.berth !== place.contract) {
    throw new Error('This plan bills through another Berth contract than the one this site reads.');
  }
  const berth = new Berth({ contractId: place.contract, network });
  let into = known.get(plan);
  if (!into) {
    into = { keys: new Set(), whole: false };
    known.set(plan, into);
  }
  await fromEvents(place, terms.account, into);
  if (!into.whole && !into.sweeping) {
    const mine = into;
    // Runs beside the page; the next read shows what it found. A failure is tried again by a later read.
    mine.sweeping = sweep(berth, terms.account, mine)
      .catch(() => undefined)
      .finally(() => (mine.sweeping = undefined));
  }
  const keys = [...into.keys].map((key) => {
    const [account, number] = key.split('/');
    return { account: BigInt(account!), number: Number(number) };
  });
  const [record, balance, held, free, config, ledgerNow, subscribers] = await Promise.all([
    fixedPlanRecord(network, plan),
    berth.balance(terms.account, terms.token),
    fixedPlanHeld(network, plan),
    fixedPlanFree(network, plan),
    berth.config(),
    berth.ledgerTime(),
    Promise.all(
      keys.map(async ({ account, number }): Promise<Subscriber | undefined> => {
        const [subscription, bill, holds, wallet] = await Promise.all([
          berth.subscription(account, number),
          fixedPlanBill(network, plan, account, number),
          berth.balance(account, terms.token),
          place.purse ? purseWalletOf(network, place.purse.address, account) : undefined,
        ]);
        if (!subscription || subscription.merchant !== terms.account) return undefined;
        const first = Number(subscription.period_start) + terms.trialSeconds;
        const due = Math.max(bill.at === 0 ? first : bill.from + terms.periodSeconds, bill.pausedUntil);
        return { account, number, subscription, bill, due, holds, wallet };
      }),
    ),
  ]);
  const read = subscribers.filter((one): one is Subscriber => one !== undefined);
  // For a bill that is due and would be paid from the wallet, the purse says now whether it would pay.
  await Promise.all(
    read.map(async (one) => {
      if (!place.purse || !one.wallet || !one.subscription.active) return;
      if (one.due > Number(ledgerNow) || one.holds >= terms.price) return;
      try {
        await purseShortfall(network, place.purse.address, one.account, one.number, terms.price);
      } catch (error) {
        // Anything else is a failed read: the bill itself says what is wrong when it is sent.
        if (error instanceof PurseError) one.refusal = error.reason;
      }
    }),
  );
  return {
    plan,
    terms,
    record,
    balance,
    held,
    free,
    feeBps: Number(config.fee_bps),
    ledgerNow: Number(ledgerNow),
    readAt: Date.now(),
    // The active ones first, the one due soonest on top; then the ended ones, newest first.
    subscribers: read.sort((a, b) => {
      if (a.subscription.active !== b.subscription.active) return a.subscription.active ? -1 : 1;
      if (a.subscription.active) return a.due - b.due;
      return a.account === b.account ? b.number - a.number : a.account > b.account ? -1 : 1;
    }),
    whole: into.whole,
  };
}

/** What a charge has earned by `now` and the plan has not freed yet: the contract's own arithmetic. */
export function earnedNotFreed(
  terms: Pick<FixedPlanTerms, 'periodSeconds' | 'undoSeconds'>,
  bill: FixedPlanBill,
  now: number,
): bigint {
  if (!bill.held) return 0n;
  if (bill.undoable && now < bill.at + terms.undoSeconds) return 0n;
  const passed = Math.max(0, now - bill.from);
  const earned =
    passed >= terms.periodSeconds
      ? bill.amount
      : (bill.amount * BigInt(passed)) / BigInt(terms.periodSeconds);
  return earned > bill.released ? earned - bill.released : 0n;
}

/** What Berth keeps of one charge of `price`, rounded up: what the plan's account must hold of the merchant's own. */
export function feeOn(price: bigint, feeBps: number): bigint {
  return (price * BigInt(feeBps) + 9999n) / 10000n;
}

/**
 * Whether taking income out should free what is earned first. Freeing is a
 * transaction of its own. It is worth its signature when it frees more than
 * can be taken out without it, and when something is above the float once
 * it is freed; right after a freeing, what the next seconds earn is not.
 */
export function freesFirst(now: { earned: bigint; free: bigint; float: bigint }): boolean {
  const payable = now.free > now.float ? now.free - now.float : 0n;
  return now.earned > payable && now.free + now.earned > now.float;
}

export type SubscriberState = 'ended' | 'paused' | 'paid' | 'short' | 'refused' | 'due';

/**
 * Where a subscriber stands at `now`, in one word. `short` is an account
 * that holds too little and has no wallet behind it; `refused` one whose
 * wallet would not pay now.
 */
export function subscriberState(state: PlanState, one: Subscriber, now: number): SubscriberState {
  if (!one.subscription.active) return 'ended';
  if (one.bill.pausedUntil > now) return 'paused';
  if (one.due > now) return 'paid';
  if (one.holds >= state.terms.price) return 'due';
  if (!one.wallet) return 'short';
  return one.refusal ? 'refused' : 'due';
}

/**
 * Where the price of the next bill comes from: the account's balance in
 * the contract when that covers it, otherwise the wallet that enrolled the
 * account with the purse. Undefined when neither can pay.
 */
export function paidFrom(
  state: Pick<PlanState, 'terms'>,
  one: Pick<Subscriber, 'holds' | 'wallet'>,
): 'account' | 'wallet' | undefined {
  if (one.holds >= state.terms.price) return 'account';
  return one.wallet ? 'wallet' : undefined;
}

/** Why a purse does not pay, by the purse's own name for it. */
const REFUSALS: Record<string, string> = {
  OverBudget: 'the charge is above what the budget of the subscriber’s wallet leaves in this period',
  Stopped: 'the subscriber has stopped everything paid from the wallet',
  AllowanceTooLow: 'the wallet’s allowance to the purse has expired or is used up',
  WalletTooLow: 'the wallet holds too little',
  AboveLimit: 'the price is above what the limit the subscriber signed leaves in this period',
  NotEnrolled: 'no wallet backs the account any more',
  NotOwner: 'the account has another owner than the wallet that enrolled it',
  NotCovered: 'a rule of the account passes on what is paid in',
};

/** A refusal of the purse in words, with its name first: `OverBudget: the charge is above ...`. */
export function refusalText(reason: string): string {
  return REFUSALS[reason] ? `${reason}: ${REFUSALS[reason]}` : reason;
}
