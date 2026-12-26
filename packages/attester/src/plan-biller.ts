import type { Keypair } from '@stellar/stellar-sdk';
import {
  BerthError,
  FixedPlanError,
  NotSentError,
  OutcomeUnknownError,
  PurseError,
  billFixedPlan,
  billFromWallet,
  errorText,
  fixedPlanBill,
  fixedPlanDue,
  fixedPlanTerms,
  purseWalletOf,
  releaseFixedPlanBills,
  scanContractEvents,
  type Berth,
  type FixedPlanBill,
  type FixedPlanTerms,
  type Network,
  type Subscription,
} from '@berth/sdk';
import type { Notice } from './notifier.js';
import { deliverQueue, type Delivery, type Queued } from './outbox.js';

/**
 * What the plan biller needs from a deployment: reads of Berth and of the
 * plan contract, and the three calls anyone may send. `planLedger` in the
 * command line builds one from the SDK with any funded key.
 */
export interface PlanLedger {
  /** The Berth contract the plan bills through; its events name new subscriptions. */
  readonly contractId: string;
  /** The plan contract. */
  readonly plan: string;
  terms(): Promise<FixedPlanTerms>;
  /** The ledger's clock, Unix seconds. */
  ledgerTime(): Promise<bigint>;
  accountCount(): Promise<bigint>;
  subscriptions(payer: bigint): Promise<{ number: number; subscription: Subscription }[]>;
  subscription(payer: bigint, number: number): Promise<Subscription | undefined>;
  /** What an account holds in Berth in `token`. */
  balance(account: bigint, token: string): Promise<bigint>;
  /** What the plan remembers of a subscription: its latest charge and any pause. */
  billOf(payer: bigint, number: number): Promise<FixedPlanBill>;
  /** The Unix time from which the plan bills this subscription next, as the plan works it out. */
  due(payer: bigint, number: number): Promise<number>;
  /** The plan's `bill`: takes the price from the account's balance in Berth. */
  bill(payer: bigint, number: number): Promise<{ hash: string; amount: bigint }>;
  /** The plan's `release_all`: frees for the merchant what these charges have earned. */
  release(subscriptions: { payer: bigint; number: number }[]): Promise<{ hash: string }>;
  /** With a purse: the wallet that backs an account, if one enrolled. */
  walletOf?(payer: bigint): Promise<string | undefined>;
  /** With a purse: `fund_and_bill`, which moves what the account is short of from the wallet and bills. */
  billFromWallet?(payer: bigint, number: number): Promise<{ hash: string; moved: bigint }>;
}

/**
 * A `PlanLedger` over the network. `payer` is any funded key: it pays the
 * network's fees and authorizes nothing, since the plan asks nobody's
 * signature for a bill or a release. With `purse`, an account that holds
 * too little is billed from the wallet that enrolled it there.
 */
export function planLedger(options: {
  berth: Berth;
  network: Network;
  plan: string;
  payer: Keypair;
  purse?: string;
}): PlanLedger {
  const { berth, network, plan, payer, purse } = options;
  return {
    contractId: berth.contractId,
    plan,
    terms: () => fixedPlanTerms(network, plan),
    ledgerTime: () => berth.ledgerTime(),
    accountCount: () => berth.accountCount(),
    subscriptions: (account) => berth.subscriptions(account),
    subscription: (account, number) => berth.subscription(account, number),
    balance: (account, token) => berth.balance(account, token),
    billOf: (account, number) => fixedPlanBill(network, plan, account, number),
    due: (account, number) => fixedPlanDue(network, plan, account, number),
    bill: (account, number) => billFixedPlan({ network, plan, payer, subscriber: account, number }),
    release: (subscriptions) =>
      releaseFixedPlanBills({
        network,
        plan,
        payer,
        subscriptions: subscriptions.map((one) => ({ subscriber: one.payer, number: one.number })),
      }),
    ...(purse
      ? {
          walletOf: (account: bigint) => purseWalletOf(network, purse, account),
          billFromWallet: (account: bigint, number: number) =>
            billFromWallet({ network, purse, plan, payer, subscriber: account, number }),
        }
      : {}),
  };
}

/** What the plan biller remembers about one subscription between rounds. */
export interface PlanKnown {
  /** Where it stood at the last look. */
  state?: 'paid' | 'short' | 'paused' | 'unbillable' | 'ended';
  /** Start of the last period a `billing.paid` notice was made for, Unix seconds. */
  paidPeriod?: string;
  /** End of the period that is paid for, Unix seconds. */
  paidThrough?: string;
  /** The due time it was first found short at, why, and when that was, Unix seconds. */
  shortDue?: string;
  shortWhy?: string;
  shortSince?: number;
  /** Why it cannot be billed at all, as last said in the log. */
  unbillable?: string;
  /** It has ended for good and is not billed again. */
  ended?: string;
  /** It ended with a charge still set aside in the plan; kept until that charge is freed for the merchant. */
  unfreed?: boolean;
  /** Unix milliseconds before which it is left alone: a bill is out and its outcome is not known. */
  holdUntil?: number;
}

export interface PlanBillerState {
  /** Where the read of the contract's events stopped. */
  cursor?: string;
  /** The accounts on the ledger have been gone through for subscriptions older than the events kept. */
  swept?: boolean;
  /** By `payer/number`. */
  known: Record<string, PlanKnown>;
  /** Notices not delivered yet. */
  queue: Queued[];
}

export interface PlanBillerStore {
  load(): Partial<PlanBillerState> | undefined;
  save(state: PlanBillerState): void;
}

export interface PlanBillerOptions {
  ledger: PlanLedger;
  rpcUrl: string;
  /** Where the cursor, what is known and undelivered notices are kept between runs. */
  store?: PlanBillerStore;
  /** Where signed notices are posted. Without it nothing is posted and the log is the only report. */
  delivery?: Delivery;
  /**
   * Also free what charges of periods still running have earned so far,
   * every round. Without it only a charge whose period is over and that no
   * later bill freed is released. Each release is a transaction and a fee.
   */
  freeEarned?: boolean;
  /** First ledger to read events from when there is no saved cursor. */
  startLedger?: number;
  log?: (line: string) => void;
  /** How an amount is written in the log, e.g. `5 USDC`. Default: its units. */
  show?: (amount: bigint, token: string) => string;
  /** Replaces `fetch` for reading events, mainly for tests. */
  fetch?: typeof fetch;
}

export interface PlanBillerRound {
  /** Subscriptions to the plan that are known and have not ended. */
  watching: number;
  /** Billed in this round, and of those how many were paid from the subscriber's wallet. */
  billed: number;
  fromWallet: number;
  /** Each bill of this round with its transaction; `moved` is what left the wallet, when a purse paid. */
  bills: { subscription: string; hash: string; amount: string; moved?: string }[];
  /** Paid for their current period, whether billed now or before. */
  paid: number;
  /** Due and not billed because the money was not there. */
  short: number;
  /** Paused by their subscriber. */
  paused: number;
  /** Cannot be billed as they stand: the signed limit is below the price. */
  unbillable: number;
  /** Found ended in this round. */
  ended: number;
  /** Due and not billed because billing has stopped for everyone, see `stopped`; tried again in the next round. */
  waiting: number;
  /** Could not be looked at or billed this round; tried again in the next. */
  failed: number;
  /** Charges whose earnings were freed for the merchant, and the transactions that did it. */
  released: number;
  releases: string[];
  /** Set when the round stopped billing: the plan is closed, its float is too low, or Berth is paused. */
  stopped?: string;
  delivered: number;
  /** Notices still to deliver. */
  pending: number;
  /** Set when the events could not be read this round. */
  readError?: string;
}

const key = (payer: bigint, number: number) => `${payer}/${number}`;
const iso = (seconds: number | bigint) => new Date(Number(seconds) * 1000).toISOString();

/** How many accounts are asked for their subscriptions at the same time. */
const SWEEP_AT_ONCE = 20n;

/** How many subscriptions one `release_all` names. */
const RELEASE_AT_ONCE = 20;

/** Why a purse did not pay, in words for the log and the notice. */
const PURSE_WHY: Record<string, string> = {
  NotEnrolled: 'no wallet backs the account',
  AllowanceTooLow: 'the wallet’s allowance to the purse is too small or has expired',
  WalletTooLow: 'the wallet holds too little',
  Stopped: 'the wallet has stopped everything paid from it',
  OverBudget: 'the charge is above what the wallet’s budget leaves in this period',
  AboveLimit: 'the price is above what the signed limit leaves in this period',
  NotCovered: 'a rule of the account passes on what is paid in',
};

/** What a charge has earned by `now` and the plan has not freed yet: the contract's own arithmetic. */
export function planEarnedNotFreed(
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

/**
 * Bills every subscriber of a plan contract once per period, for as long
 * as it runs, with no key of the merchant: the plan's `bill` can be sent
 * by anyone, and takes exactly the price whoever sends it.
 *
 * Each round it finds the subscriptions made out to the plan's account,
 * asks the plan when each is due, and sends `bill` for those that are due
 * and can pay. An account that holds too little is billed from its owner's
 * wallet when a purse is given and the wallet enrolled with it; otherwise
 * it is reported once as short and looked at again every round, so the
 * bill goes through in the round after the money is there.
 *
 * It keeps no record of what was billed. The plan contract does: it
 * refuses a second bill in a period (`NotDue`), so a biller that is
 * stopped, restarted, run twice or loses its file never bills a period
 * twice. What it does keep is small and can be lost: which subscriptions
 * exist, so it need not search, and what it has already said, so it does
 * not say it twice.
 *
 * It also frees what the merchant has earned where the plan does not do so
 * by itself: a charge whose period is over and that no later bill of the
 * same subscription freed, because the subscriber paused, ran short or
 * left. `release_all` can be sent by anyone as well.
 */
export class PlanBiller {
  private state: PlanBillerState;
  private readonly log: (line: string) => void;

  constructor(private readonly options: PlanBillerOptions) {
    const loaded = options.store?.load();
    this.state = {
      cursor: loaded?.cursor,
      swept: loaded?.swept ?? false,
      known: loaded?.known ?? {},
      queue: loaded?.queue ?? [],
    };
    this.log = options.log ?? (() => {});
  }

  /** What is known about each subscription, by `payer/number`. */
  get known(): Readonly<Record<string, PlanKnown>> {
    return this.state.known;
  }

  /** Notices not delivered yet. */
  get pending(): number {
    return this.state.queue.length;
  }

  async round(now = Date.now()): Promise<PlanBillerRound> {
    const started = Date.now();
    const { ledger } = this.options;
    const result: PlanBillerRound = {
      watching: 0,
      billed: 0,
      fromWallet: 0,
      bills: [],
      paid: 0,
      short: 0,
      paused: 0,
      unbillable: 0,
      ended: 0,
      waiting: 0,
      failed: 0,
      released: 0,
      releases: [],
      delivered: 0,
      pending: 0,
    };
    // The terms are read every round: the price can change, and the plan can be closed.
    const [terms, clock] = await Promise.all([ledger.terms(), ledger.ledgerTime()]);
    const ledgerNow = Number(clock);
    await this.discover(terms, result);
    if (terms.closed) this.stop(result, 'the plan is closed: it bills nobody');

    const toFree: { payer: bigint; number: number }[] = [];
    for (const [name, known] of Object.entries(this.state.known)) {
      if (known.ended) {
        // One that ended outside the plan, by Berth's own cancel, leaves its last charge set aside until it is freed.
        if (known.unfreed) {
          try {
            const [payer, number] = [BigInt(name.split('/')[0]!), Number(name.split('/')[1])];
            const bill = await ledger.billOf(payer, number);
            if (!bill.held) known.unfreed = undefined;
            else if (
              planEarnedNotFreed(terms, bill, ledgerNow) > 0n &&
              ledgerNow - bill.from >= terms.periodSeconds
            ) {
              toFree.push({ payer, number });
            }
          } catch (error) {
            this.log(`failed   ${name}: ${errorText(error)}`);
          }
        }
        continue;
      }
      result.watching += 1;
      if (known.holdUntil && known.holdUntil > now) {
        result.failed += 1;
        continue;
      }
      const [payer, number] = [BigInt(name.split('/')[0]!), Number(name.split('/')[1])];
      try {
        const bill = await this.look(name, payer, number, known, terms, ledgerNow, now, result);
        // A charge that was not followed by a new one may hold earnings nobody has freed.
        if (bill) {
          if (known.ended && bill.held) known.unfreed = true;
          const earned = planEarnedNotFreed(terms, bill, ledgerNow);
          const over = ledgerNow - bill.from >= terms.periodSeconds;
          if (earned > 0n && (over || this.options.freeEarned)) toFree.push({ payer, number });
        }
      } catch (error) {
        result.failed += 1;
        if (error instanceof OutcomeUnknownError) {
          // A bill was sent and may still be applied for as long as it is
          // valid. Until then nothing is decided and nothing is sent.
          known.holdUntil = now + 6 * 60_000;
          this.log(`UNKNOWN  ${name}: ${error.message}. Left alone for six minutes, then read again`);
        } else if (error instanceof NotSentError) {
          this.log(`not sent ${name}: ${error.message}`);
        } else {
          this.log(`failed   ${name}: ${errorText(error)}`);
        }
      }
      // Saved after every subscription: a crash repeats a look, never a notice.
      this.save();
    }

    for (let from = 0; from < toFree.length; from += RELEASE_AT_ONCE) {
      const some = toFree.slice(from, from + RELEASE_AT_ONCE);
      try {
        const sent = await ledger.release(some);
        result.released += some.length;
        result.releases.push(sent.hash);
        this.log(
          `released what ${some.length} charge(s) have earned, for the merchant to take out  ${sent.hash}`,
        );
      } catch (error) {
        // Nothing is lost: what was earned stays set aside and is freed by a later round or bill.
        this.log(`release failed: ${errorText(error)}; tried again next round`);
      }
    }

    if (this.options.delivery) {
      const sent = await deliverQueue(this.state.queue, this.options.delivery, now, started, this.log);
      this.state.queue = sent.left;
      result.delivered = sent.delivered;
    }
    result.pending = this.state.queue.length;
    this.save();
    return result;
  }

  /** Billing has stopped for this round, for a reason that holds for every subscriber alike. */
  private stop(result: PlanBillerRound, why: string): void {
    if (result.stopped) return;
    result.stopped = why;
    this.log(`STOPPED  ${why}`);
  }

  /** Finds subscriptions to the plan's account: new ones from events, old ones by going through the accounts. */
  private async discover(terms: FixedPlanTerms, result: PlanBillerRound): Promise<void> {
    const { options } = this;
    try {
      const page = await scanContractEvents({
        rpcUrl: options.rpcUrl,
        contractId: options.ledger.contractId,
        names: ['subscribed'],
        cursor: this.state.cursor,
        startLedger: options.startLedger ?? 1,
        fetch: options.fetch,
      });
      // Events from before what the RPC keeps are gone. Whatever was agreed
      // to in that gap is still on the ledger, so the accounts are gone
      // through again.
      if (page.skippedTo !== undefined && this.state.cursor !== undefined) this.state.swept = false;
      for (const event of page.decoded) {
        const data = event.data as { merchant?: unknown } | undefined;
        if (data?.merchant === undefined || BigInt(data.merchant as bigint) !== terms.account) continue;
        this.add(BigInt(event.topics[0] as bigint), Number(event.topics[1]));
      }
      this.state.cursor = page.cursor;
      // The sweep comes after the events were read, so a subscription made
      // while it runs is either seen by it or is in the events still to come.
      if (!this.state.swept) {
        const accounts = await options.ledger.accountCount();
        // Twenty accounts are asked at a time; a deployment with many accounts is still gone through once.
        for (let low = 1n; low <= accounts; low += SWEEP_AT_ONCE) {
          const ids: bigint[] = [];
          for (let id = low; id < low + SWEEP_AT_ONCE && id <= accounts; id += 1n) {
            if (id !== terms.account) ids.push(id);
          }
          const lists = await Promise.all(ids.map((id) => options.ledger.subscriptions(id)));
          lists.forEach((list, index) => {
            for (const found of list) {
              if (found.subscription.merchant === terms.account) this.add(ids[index]!, found.number);
            }
          });
        }
        this.state.swept = true;
        this.log(`went through ${accounts} accounts for subscriptions to account ${terms.account}`);
      }
    } catch (error) {
      // What is already known is still billed.
      result.readError = errorText(error);
      this.log(`read failed: ${result.readError}`);
    }
    this.save();
  }

  private add(payer: bigint, number: number): void {
    const name = key(payer, number);
    if (this.state.known[name]) return;
    this.state.known[name] = {};
    this.log(`found    ${name}`);
  }

  /**
   * Looks at one subscription and bills it when it is due and the money is
   * there. Returns the plan's latest charge of it when no new one was made
   * in this look, for the release that follows the round.
   */
  private async look(
    name: string,
    payer: bigint,
    number: number,
    known: PlanKnown,
    terms: FixedPlanTerms,
    ledgerNow: number,
    now: number,
    result: PlanBillerRound,
  ): Promise<FixedPlanBill | undefined> {
    const { ledger } = this.options;
    const show = (amount: bigint) => this.options.show?.(amount, terms.token) ?? amount.toString();
    const [subscription, bill] = await Promise.all([
      ledger.subscription(payer, number),
      ledger.billOf(payer, number),
    ]);
    if (!subscription) throw new Error('it is not on the ledger');
    known.holdUntil = undefined;
    if (subscription.merchant !== terms.account || subscription.token !== terms.token) {
      this.end(name, known, 'it does not pay this plan', payer, number, now, result);
      return undefined;
    }
    if (!subscription.active) {
      this.end(name, known, 'cancelled', payer, number, now, result);
      return bill;
    }
    if (subscription.expires_at !== 0n && BigInt(ledgerNow) > subscription.expires_at) {
      this.end(name, known, 'expired', payer, number, now, result);
      return bill;
    }
    if (bill.pausedUntil > ledgerNow) {
      result.paused += 1;
      if (known.state !== 'paused') {
        this.log(`paused   ${name}: its subscriber paused it until ${iso(bill.pausedUntil)}`);
      }
      known.state = 'paused';
      return bill;
    }
    const due = await ledger.due(payer, number);
    if (ledgerNow < due) {
      // Billed for the period that is running, or still inside its trial.
      result.paid += 1;
      known.state = 'paid';
      known.paidThrough = String(due);
      known.shortDue = known.shortWhy = known.shortSince = known.unbillable = undefined;
      // A bill by an earlier run that stopped before it could say so, or by someone else.
      if (bill.at !== 0 && known.paidPeriod !== String(bill.from)) {
        known.paidPeriod = String(bill.from);
        this.paidNotice(name, payer, number, terms, bill.from, null, now, '');
      }
      return bill;
    }
    if (result.stopped) {
      result.waiting += 1;
      return bill;
    }
    // Berth refuses a charge above the signed limit, or above what is left of a total: said once, not sent.
    const cannot =
      subscription.limit < terms.price
        ? `its signed limit of ${show(subscription.limit)} is below the price of ${show(terms.price)}`
        : subscription.max_total !== 0n && subscription.charged_total + terms.price > subscription.max_total
          ? 'the total its subscriber set is used up'
          : undefined;
    if (cannot) {
      result.unbillable += 1;
      if (known.unbillable !== cannot) this.log(`no bill  ${name}: ${cannot}; not billed`);
      known.state = 'unbillable';
      known.unbillable = cannot;
      return bill;
    }
    known.unbillable = undefined;

    const holds = await ledger.balance(payer, terms.token);
    let sent: { hash: string; amount: bigint; moved?: bigint } | undefined;
    let why: string | undefined;
    try {
      if (holds >= terms.price) {
        sent = await ledger.bill(payer, number);
      } else if (ledger.walletOf && ledger.billFromWallet && (await ledger.walletOf(payer))) {
        const paid = await ledger.billFromWallet(payer, number);
        sent = { hash: paid.hash, amount: terms.price, moved: paid.moved };
      } else {
        why = `the account holds ${show(holds)}` + (ledger.walletOf ? ' and no wallet backs it' : '');
      }
    } catch (error) {
      if (error instanceof FixedPlanError) {
        if (error.reason === 'NotDue') {
          // Someone else billed it between the read and the call. It is paid; the next round says so.
          result.paid += 1;
          known.state = 'paid';
          return undefined;
        }
        if (error.reason === 'Paused') {
          result.paused += 1;
          known.state = 'paused';
          return bill;
        }
        if (error.reason === 'FloatTooLow') {
          result.waiting += 1;
          this.stop(
            result,
            'the plan’s account holds too little of the merchant’s own to cover what it has set aside (FloatTooLow): nobody is billed until the merchant puts more in',
          );
          return bill;
        }
        if (error.reason === 'Closed') {
          result.waiting += 1;
          this.stop(result, 'the plan is closed: it bills nobody');
          return bill;
        }
        throw error;
      }
      if (error instanceof PurseError) {
        why = PURSE_WHY[error.reason] ?? error.reason;
      } else if (error instanceof BerthError) {
        if (error.errorName === 'SubscriptionEnded') {
          this.end(name, known, 'ended', payer, number, now, result);
          return bill;
        }
        if (error.errorName === 'Paused') {
          result.waiting += 1;
          this.stop(result, 'Berth is paused by its admin: nothing can be billed until it is resumed');
          return bill;
        }
        if (error.errorName === 'InsufficientBalance') why = 'the account holds too little';
        else if (error.errorName === 'LimitExceeded')
          why = 'the price is above what the signed limit leaves in this period';
        else throw error;
      } else {
        throw error;
      }
    }

    if (sent) {
      result.billed += 1;
      result.paid += 1;
      if (sent.moved !== undefined) result.fromWallet += 1;
      result.bills.push({
        subscription: name,
        hash: sent.hash,
        amount: sent.amount.toString(),
        ...(sent.moved !== undefined ? { moved: sent.moved.toString() } : {}),
      });
      const recovered = known.shortSince !== undefined;
      // The plan says which period the charge paid for: the one that began when it fell due, or now when it came a period late.
      const after = await ledger.billOf(payer, number).catch(() => undefined);
      const from = after && after.at !== 0 ? after.from : due;
      known.state = 'paid';
      known.paidPeriod = String(from);
      known.paidThrough = String(from + terms.periodSeconds);
      known.shortDue = known.shortWhy = known.shortSince = undefined;
      this.paidNotice(name, payer, number, terms, from, sent.amount, now, sent.hash, recovered);
      this.log(
        `billed   ${name}: ${show(sent.amount)} for the period to ${iso(from + terms.periodSeconds)}` +
          (sent.moved !== undefined ? `, ${show(sent.moved)} of it from the wallet` : '') +
          `  ${sent.hash}`,
      );
      // The bill freed whatever the charge before it still held.
      return undefined;
    }

    // Due and not paid. Said when it first falls short and when the reason changes; tried again every round.
    result.short += 1;
    known.state = 'short';
    const first = known.shortDue !== String(due);
    if (first || known.shortWhy !== why) {
      this.log(`short    ${name}: ${show(terms.price)} is due since ${iso(due)} and ${why}`);
    }
    if (first) {
      known.shortDue = String(due);
      known.shortSince = Math.floor(now / 1000);
      this.notice(
        'billing.past_due',
        `${name}:${due}`,
        {
          ...this.common(name, payer, number, terms),
          due: terms.price.toString(),
          due_since: String(due),
          reason: why ?? null,
        },
        now,
      );
    }
    known.shortWhy = why;
    return bill;
  }

  private common(name: string, payer: bigint, number: number, terms: FixedPlanTerms) {
    return {
      subscription: name,
      payer: payer.toString(),
      number,
      plan: this.options.ledger.plan,
      token: terms.token,
      price: terms.price.toString(),
    };
  }

  private paidNotice(
    name: string,
    payer: bigint,
    number: number,
    terms: FixedPlanTerms,
    from: number,
    amount: bigint | null,
    now: number,
    hash: string,
    recovered = false,
  ): void {
    this.notice(
      'billing.paid',
      `${name}:${from}`,
      {
        ...this.common(name, payer, number, terms),
        period_start: String(from),
        period_end: String(from + terms.periodSeconds),
        amount: amount === null ? null : amount.toString(),
        paid_through: String(from + terms.periodSeconds),
        recovered,
      },
      now,
      hash,
    );
  }

  private end(
    name: string,
    known: PlanKnown,
    reason: string,
    payer: bigint,
    number: number,
    now: number,
    result: PlanBillerRound,
  ): void {
    known.ended = reason;
    known.state = 'ended';
    result.ended += 1;
    this.log(`ended    ${name}: ${reason}`);
    this.notice(
      'billing.ended',
      name,
      {
        subscription: name,
        payer: payer.toString(),
        number,
        plan: this.options.ledger.plan,
        reason,
        paid_through: known.paidThrough ?? null,
      },
      now,
    );
  }

  private notice(type: string, about: string, data: Notice['data'], now: number, txHash = ''): void {
    if (!this.options.delivery) return;
    this.state.queue.push({
      notice: {
        id: `${type}:${about}`,
        type,
        contract: this.options.ledger.contractId,
        ledger: 0,
        txHash,
        at: new Date(now).toISOString(),
        data,
      },
      attempts: 0,
      notBefore: 0,
    });
  }

  /** Runs rounds until `signal` aborts. */
  async run(intervalMs: number, signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted) {
      try {
        await this.round();
      } catch (error) {
        this.log(`round failed: ${errorText(error)}`);
      }
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', wake);
          resolve();
        };
        const timer = setTimeout(wake, intervalMs);
        signal?.addEventListener('abort', wake, { once: true });
      });
    }
  }

  private save(): void {
    this.options.store?.save(this.state);
  }
}
