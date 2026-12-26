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
  readEvents,
  type Billing,
  type FixedPlanBill,
  type FixedPlanRecord,
  type FixedPlanTerms,
  type PurseBudget,
  type Subscription,
} from '@berth/sdk';
import { nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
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

/** A subscription of the wallet that has ended, and what the ledger still says about its end. */
export interface Past {
  account: bigint;
  number: number;
  subscription: Subscription;
  /** The plan that bound the merchant, when the merchant account is owned by one. */
  plan?: { plan: string; terms: FixedPlanTerms };
  /**
   * The plan's own event of the cancellation: what came back, what the
   * merchant kept, and the transaction. The network's servers keep events
   * for about a week; an older end has none here.
   */
  cancelled?: { refund: bigint; kept: bigint; hash: string; at: string };
}

export interface State {
  /** The ledger's time when this was read, and this browser's time then. */
  ledgerNow: number;
  readAt: number;
  accounts: { id: bigint; balances: Record<string, bigint> }[];
  rows: Row[];
  ended: number;
  /** The newest of the ended ones, at most `PAST_SHOWN`. */
  past: Past[];
  /**
   * True when only the accounts the caller named were read. The contract
   * keeps no list of accounts by owner, so finding every one means going
   * through its newest accounts, which takes several seconds.
   */
  partial: boolean;
  tokens: string[];
  purse: {
    stopped: boolean;
    accounts: bigint[];
    budgets: Record<string, PurseBudget | undefined>;
    allowances: Record<string, bigint>;
  };
}

const PAST_SHOWN = 3;

/**
 * The accounts found for an owner, and how many accounts the contract had
 * when they were looked for. The next read looks only at accounts opened
 * since, and asks again who owns the ones it knows.
 */
const found = new Map<string, { ids: bigint[]; upTo: bigint }>();

/** The accounts of `owner`, newest first. `known` are ids the caller believes are the owner's; each is checked. */
async function accountsOwned(
  berth: Berth,
  owner: string,
  known: readonly bigint[] | undefined,
): Promise<{ ids: bigint[]; partial: boolean }> {
  const key = `${berth.contractId}:${owner}`;
  const owns = async (ids: readonly bigint[]) => {
    const accounts = await Promise.all(ids.map((id) => berth.account(id)));
    return ids.filter((_, i) => accounts[i]?.owner === owner);
  };
  const before = found.get(key);
  if (!before && known && known.length > 0) {
    // Shown at once; the whole search follows on the next read.
    return { ids: (await owns([...new Set(known)])).sort((a, b) => (a > b ? -1 : 1)), partial: true };
  }
  const count = await berth.accountCount();
  let ids: bigint[];
  if (before) {
    const fresh: bigint[] = [];
    for (let id = count; id > before.upTo; id -= 1n) fresh.push(id);
    ids = await owns([...fresh, ...before.ids]);
  } else {
    ids = await berth.accountsOf(owner);
  }
  found.set(key, { ids, upTo: count });
  return { ids, partial: false };
}

const symbol = (name: string) => xdr.ScVal.scvSymbol(name).toXDR('base64');

/** What the plan published when subscription `account`/`number` was cancelled, if the servers still have it. */
async function cancellationOf(
  place: Place,
  plan: string,
  account: bigint,
  number: number,
): Promise<Past['cancelled']> {
  const page = await readEvents({
    rpcUrl: place.network.rpcUrl,
    filters: [
      {
        type: 'contract',
        contractIds: [plan],
        topics: [
          [
            symbol('cancelled'),
            nativeToScVal(account, { type: 'u64' }).toXDR('base64'),
            nativeToScVal(number, { type: 'u32' }).toXDR('base64'),
          ],
        ],
      },
    ],
  });
  const event = page.events.filter((one) => one.inSuccessfulContractCall !== false).at(-1);
  if (!event) return undefined;
  const data = scValToNative(xdr.ScVal.fromXDR(event.value, 'base64')) as {
    refund?: unknown;
    kept?: unknown;
  };
  if (typeof data.refund !== 'bigint' || typeof data.kept !== 'bigint') return undefined;
  return { refund: data.refund, kept: data.kept, hash: event.txHash, at: event.ledgerClosedAt };
}

/**
 * Everything `owner` has in the contract of `place` and in its purse, if it
 * has one. Nothing here needs a key. With `known`, the first read looks at
 * those accounts only and says so in `partial`; every later read is whole.
 */
export async function readPlace(place: Place, owner: string, known?: readonly bigint[]): Promise<State> {
  const NETWORK = place.network;
  const XLM = nativeToken(NETWORK);
  const purse = place.purse?.address;
  const berth = new Berth({ contractId: place.contract, network: NETWORK });
  const [{ ids, partial }, ledgerNow, stopped, enrolled] = await Promise.all([
    accountsOwned(berth, owner, known),
    berth.ledgerTime(),
    purse ? purseStopped(NETWORK, purse, owner) : false,
    purse ? purseAccountsOf(NETWORK, purse, owner) : ([] as bigint[]),
  ]);
  const listed = await Promise.all(ids.map((id) => berth.subscriptions(id)));
  const all = listed.flatMap((subscriptions, i) =>
    subscriptions.map(({ number, subscription }) => ({ account: ids[i]!, number, subscription })),
  );
  const active = all.filter((s) => s.subscription.active);
  // The newest ended ones: by account, then by number.
  const ended = all
    .filter((s) => !s.subscription.active)
    .sort((a, b) => (a.account !== b.account ? (a.account > b.account ? -1 : 1) : b.number - a.number))
    .slice(0, PAST_SHOWN);
  const tokens = [...new Set([XLM, ...active.map((s) => s.subscription.token)])];

  // A merchant account owned by a plan is bound by it: found once for each merchant.
  const plans = new Map<bigint, { plan: string; terms: FixedPlanTerms; record?: FixedPlanRecord }>();
  await Promise.all(
    [...new Set([...active, ...ended].map((s) => s.subscription.merchant))].map(async (merchant) => {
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
  const [rows, past, balances, budgets, allowances] = await Promise.all([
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
    Promise.all(
      ended.map(async ({ account, number, subscription }): Promise<Past> => {
        const of = plans.get(subscription.merchant);
        if (!of) return { account, number, subscription };
        // What is known without the event is still shown when the servers cannot give it.
        const cancelled = await cancellationOf(place, of.plan, account, number).catch(() => undefined);
        return { account, number, subscription, plan: { plan: of.plan, terms: of.terms }, cancelled };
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
    past,
    partial,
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
