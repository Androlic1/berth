import {
  Berth,
  billingOf,
  fixedPlanBill,
  fixedPlanOwning,
  fixedPlanRecord,
  fixedPlanRefundAt,
  nativeToken,
  purseAccountsOf,
  purseAllowance,
  purseBudget,
  purseStopped,
  type Billing,
  type FixedPlanBill,
  type FixedPlanRecord,
  type FixedPlanTerms,
  type PurseBudget,
  type Subscription,
} from '@berth/sdk';
import type { Place } from './places';

/**
 * What "My subscriptions" reads from the ledger for one wallet, on the test
 * network or on mainnet. Reading needs no key and holds none.
 */

/** One subscription of the wallet, with everything the page says about it. */
export interface Row {
  account: bigint;
  number: number;
  subscription: Subscription;
  billing: Billing;
  /** Whether a charge is paid from the wallet through the purse, not from a balance paid in ahead. */
  fromWallet: boolean;
  /** The plan that binds the merchant, when the merchant account is owned by one. */
  plan?: { plan: string; terms: FixedPlanTerms; bill: FixedPlanBill; record?: FixedPlanRecord };
}

export interface State {
  /** The ledger's time when this was read, and this browser's time then. */
  ledgerNow: number;
  readAt: number;
  accounts: { id: bigint; balances: Record<string, bigint> }[];
  rows: Row[];
  ended: number;
  tokens: string[];
  purse: {
    stopped: boolean;
    accounts: bigint[];
    budgets: Record<string, PurseBudget | undefined>;
    allowances: Record<string, bigint>;
  };
}

/** Everything `owner` has in the contract of `place` and in its purse, if it has one. Nothing here needs a key. */
export async function readPlace(place: Place, owner: string): Promise<State> {
  const NETWORK = place.network;
  const XLM = nativeToken(NETWORK);
  const purse = place.purse?.address;
  const berth = new Berth({ contractId: place.contract, network: NETWORK });
  const [ids, ledgerNow, stopped, enrolled] = await Promise.all([
    berth.accountsOf(owner),
    berth.ledgerTime(),
    purse ? purseStopped(NETWORK, purse, owner) : false,
    purse ? purseAccountsOf(NETWORK, purse, owner) : ([] as bigint[]),
  ]);
  const listed = await Promise.all(ids.map((id) => berth.subscriptions(id)));
  const all = listed.flatMap((subscriptions, i) =>
    subscriptions.map(({ number, subscription }) => ({ account: ids[i]!, number, subscription })),
  );
  const active = all.filter((s) => s.subscription.active);
  const tokens = [...new Set([XLM, ...active.map((s) => s.subscription.token)])];

  // A merchant account owned by a plan is bound by it: found once for each merchant.
  const plans = new Map<bigint, { plan: string; terms: FixedPlanTerms; record?: FixedPlanRecord }>();
  await Promise.all(
    [...new Set(active.map((s) => s.subscription.merchant))].map(async (merchant) => {
      const account = await berth.account(merchant);
      const found = account
        ? await fixedPlanOwning(NETWORK, {
            berth: place.contract,
            account: merchant,
            owner: account.owner,
            planCode: place.planCode,
          }).catch(() => undefined)
        : undefined;
      if (!found) return;
      const record = await fixedPlanRecord(NETWORK, found.plan).catch(() => undefined);
      plans.set(merchant, { ...found, record });
    }),
  );
  const [rows, balances, budgets, allowances] = await Promise.all([
    Promise.all(
      active.map(async ({ account, number, subscription }): Promise<Row> => {
        const of = plans.get(subscription.merchant);
        const bill =
          of && of.terms.token === subscription.token
            ? await fixedPlanBill(NETWORK, of.plan, account, number).catch(() => undefined)
            : undefined;
        return {
          account,
          number,
          subscription,
          billing: billingOf(subscription, subscription.limit, ledgerNow),
          fromWallet: enrolled.includes(account),
          plan: of && bill ? { ...of, bill } : undefined,
        };
      }),
    ),
    Promise.all(ids.map((id) => Promise.all(tokens.map((token) => berth.balance(id, token))))),
    Promise.all(
      tokens.map((token) =>
        purse ? purseBudget(NETWORK, { purse, wallet: owner, token }) : Promise.resolve(undefined),
      ),
    ),
    Promise.all(
      tokens.map((token) =>
        purse
          ? purseAllowance(NETWORK, { token, wallet: owner, purse }).catch(() => 0n)
          : Promise.resolve(0n),
      ),
    ),
  ]);
  return {
    ledgerNow: Number(ledgerNow),
    readAt: Date.now(),
    accounts: ids.map((id, i) => ({
      id,
      balances: Object.fromEntries(tokens.map((token, t) => [token, balances[i]![t]!])),
    })),
    // Those bound by a plan first, then the newest first.
    rows: rows.sort((a, b) => {
      if ((a.plan === undefined) !== (b.plan === undefined)) return a.plan ? -1 : 1;
      if (a.account !== b.account) return a.account > b.account ? -1 : 1;
      return b.number - a.number;
    }),
    ended: all.length - active.length,
    tokens,
    purse: {
      stopped,
      accounts: enrolled,
      budgets: Object.fromEntries(tokens.map((token, t) => [token, budgets[t]])),
      allowances: Object.fromEntries(tokens.map((token, t) => [token, allowances[t]!])),
    },
  };
}

/** What cancelling `row` at `now` returns, and when the plan can next bill it. */
export function standing(row: Row, now: number) {
  if (!row.plan) return { refund: 0n, whole: false, due: 0 };
  const { terms, bill } = row.plan;
  const refund = fixedPlanRefundAt(terms, bill, now);
  const first = Number(row.subscription.period_start) + terms.trialSeconds;
  const due = Math.max(bill.at === 0 ? first : bill.from + terms.periodSeconds, bill.pausedUntil);
  return { refund, whole: bill.held && bill.undoable && now < bill.at + terms.undoSeconds, due };
}
