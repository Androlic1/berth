import {
  BerthError,
  NotSentError,
  OutcomeUnknownError,
  errorText,
  planOf,
  scanContractEvents,
  type Billed,
  type Billing,
  type Plan,
  type Sent,
  type Subscription,
} from '@berth/sdk';
import type { Notice } from './notifier.js';
import { deliverQueue, type Delivery, type Queued } from './outbox.js';

/** What the biller needs from a deployment. A `Berth` signing as the merchant's owner is one. */
export interface BillingLedger {
  readonly contractId: string;
  accountCount(): Promise<bigint>;
  subscriptions(payer: bigint): Promise<{ number: number; subscription: Subscription }[]>;
  subscription(payer: bigint, number: number): Promise<Subscription | undefined>;
  bill(payer: bigint, number: number, price: bigint): Promise<Billed>;
  cancelSubscription(payer: bigint, number: number): Promise<Sent<void>>;
}

/** What the biller remembers about one subscription between rounds. */
export interface Known {
  /** The plan it was last billed for. */
  plan?: string;
  /** Where it stood at the last look. */
  state?: Billing['state'] | 'unplanned';
  /** Start of the last period a `billing.paid` notice was made for, Unix seconds. */
  paidPeriod?: string;
  /** End of the period that is paid for, Unix seconds. */
  paidThrough?: string;
  /** Start of the period it was first found short in, and when that was, Unix seconds. */
  shortPeriod?: string;
  shortSince?: number;
  /** A `billing.lapsed` notice was made for the stretch it has been short. */
  lapsed?: boolean;
  /** With `cancelLapsed`: the call that ends it after lapsing has gone through. */
  cancelled?: boolean;
  /** It has ended for good and is not looked at again. */
  ended?: string;
  /** Unix milliseconds before which it is left alone: a charge is out and its outcome is not known. */
  holdUntil?: number;
}

export interface BillerState {
  /** Where the read of the contract's events stopped. */
  cursor?: string;
  /** The accounts on the ledger have been gone through for subscriptions older than the events kept. */
  swept?: boolean;
  /** By `payer/number`. */
  known: Record<string, Known>;
  /** Notices not delivered yet. */
  queue: Queued[];
}

export interface BillerStore {
  load(): Partial<BillerState> | undefined;
  save(state: BillerState): void;
}

export interface BillerOptions {
  /** The deployment, signing as the owner of the merchant account. */
  berth: BillingLedger;
  rpcUrl: string;
  /** The account that is paid. Only subscriptions to it are billed. */
  merchant: bigint;
  plans: readonly Plan[];
  /** Where the cursor, what is known and undelivered notices are kept between runs. */
  store?: BillerStore;
  /** Where signed notices are posted. Without it nothing is posted and the log is the only report. */
  delivery?: Delivery;
  /**
   * Seconds a subscription may stay short of money before it is reported
   * as lapsed. Default three days.
   */
  graceSeconds?: number;
  /** End a lapsed subscription on the ledger. Default false: the merchant decides. */
  cancelLapsed?: boolean;
  /** First ledger to read events from when there is no saved cursor. */
  startLedger?: number;
  log?: (line: string) => void;
  /** How an amount is written in the log, e.g. `5 USDC`. Default: its units. */
  show?: (amount: bigint, token: string) => string;
  /** Replaces `fetch` for reading events, mainly for tests. */
  fetch?: typeof fetch;
}

export interface BillerRound {
  /** Subscriptions to the merchant that are known and have not ended. */
  watching: number;
  /** Charged in this round. */
  charged: number;
  /** Paid for the current period, whether charged now or before. */
  paid: number;
  /** Short of money. */
  short: number;
  /** Of those, reported lapsed in this round. */
  lapsed: number;
  /** Found ended in this round. */
  ended: number;
  /** Fit no plan. */
  unplanned: number;
  /** Could not be looked at or charged this round; tried again in the next. */
  failed: number;
  delivered: number;
  /** Notices still to deliver. */
  pending: number;
  /** Set when the events could not be read this round. */
  readError?: string;
}

const key = (payer: bigint, number: number) => `${payer}/${number}`;

/**
 * Charges every subscription to a merchant once per period, for as long
 * as it runs.
 *
 * A subscription on the ledger says what a customer allows: at most so
 * much per period. A plan says what the merchant asks: a price per period.
 * Each round the biller goes through the subscriptions it knows, finds the
 * plan each one pays for, and charges the price of the current period when
 * it has not been charged yet.
 *
 * It keeps no record of what was charged. The ledger does: the
 * subscription counts what was taken in its current period, so a biller
 * that is stopped, restarted, run twice or loses its file never charges a
 * period twice (`readBilling` in the SDK explains how two billers with the
 * same key are kept apart). What it does keep is small and can be lost:
 * which subscriptions exist, so it need not search, and what it has
 * already told the merchant, so it does not say it twice.
 *
 * An account that holds too little is not charged, which costs nothing:
 * the biller reads before it sends. It is looked at again every round, so
 * the charge goes through in the round after the customer tops up. The
 * merchant is told when a subscription first falls short (`billing.past_due`),
 * when it has stayed short for the grace time (`billing.lapsed`), when a
 * period is paid (`billing.paid`) and when a subscription has ended
 * (`billing.ended`).
 */
export class Biller {
  private state: BillerState;
  private readonly log: (line: string) => void;

  constructor(private readonly options: BillerOptions) {
    const loaded = options.store?.load();
    this.state = {
      cursor: loaded?.cursor,
      swept: loaded?.swept ?? false,
      known: loaded?.known ?? {},
      queue: loaded?.queue ?? [],
    };
    this.log = options.log ?? (() => {});
    const names = new Set<string>();
    for (const plan of options.plans) {
      if (plan.price <= 0n) throw new Error(`plan ${plan.name}: the price must be more than zero`);
      if (!(plan.periodSeconds > 0)) throw new Error(`plan ${plan.name}: the period must be more than zero`);
      if (names.has(plan.name)) throw new Error(`two plans are named ${plan.name}`);
      names.add(plan.name);
    }
  }

  /** What is known about each subscription, by `payer/number`. */
  get known(): Readonly<Record<string, Known>> {
    return this.state.known;
  }

  /** Notices not delivered yet. */
  get pending(): number {
    return this.state.queue.length;
  }

  async round(now = Date.now()): Promise<BillerRound> {
    const started = Date.now();
    const result: BillerRound = {
      watching: 0,
      charged: 0,
      paid: 0,
      short: 0,
      lapsed: 0,
      ended: 0,
      unplanned: 0,
      failed: 0,
      delivered: 0,
      pending: 0,
    };
    await this.discover(result);

    for (const [name, known] of Object.entries(this.state.known)) {
      if (known.ended) continue;
      result.watching += 1;
      if (known.holdUntil && known.holdUntil > now) {
        result.failed += 1;
        continue;
      }
      const [payer, number] = [BigInt(name.split('/')[0]!), Number(name.split('/')[1])];
      try {
        await this.look(name, payer, number, known, now, result);
      } catch (error) {
        result.failed += 1;
        if (error instanceof OutcomeUnknownError) {
          // A charge was sent and may still be applied for as long as it
          // is valid. Until then nothing is decided and nothing is sent.
          known.holdUntil = now + 6 * 60_000;
          this.log(`UNKNOWN  ${name}: ${error.message}. Left alone for six minutes, then read again`);
        } else if (error instanceof BerthError) {
          // The contract refused: the ledger changed between the read and
          // the charge. The next round reads it as it now is.
          this.log(`refused  ${name}: ${error.errorName}, looked at again next round`);
        } else if (error instanceof NotSentError) {
          this.log(`not sent ${name}: ${error.message}`);
        } else {
          this.log(`failed   ${name}: ${errorText(error)}`);
        }
      }
      // Saved after every subscription: a crash repeats a look, never a notice.
      this.save();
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

  /** Finds subscriptions to the merchant: new ones from events, old ones by going through the accounts. */
  private async discover(result: BillerRound): Promise<void> {
    const { options } = this;
    try {
      const page = await scanContractEvents({
        rpcUrl: options.rpcUrl,
        contractId: options.berth.contractId,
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
        if (data?.merchant === undefined || BigInt(data.merchant as bigint) !== options.merchant) continue;
        this.add(BigInt(event.topics[0] as bigint), Number(event.topics[1]));
      }
      this.state.cursor = page.cursor;
      // The sweep comes after the events were read, so a subscription made
      // while it runs is either seen by it or is in the events still to come.
      if (!this.state.swept) {
        const accounts = await options.berth.accountCount();
        for (let payer = 1n; payer <= accounts; payer += 1n) {
          if (payer === options.merchant) continue;
          for (const found of await options.berth.subscriptions(payer)) {
            if (found.subscription.merchant === options.merchant) this.add(payer, found.number);
          }
        }
        this.state.swept = true;
        this.log(`went through ${accounts} accounts for subscriptions to account ${options.merchant}`);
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

  /** Looks at one subscription and charges it when its period is unpaid and the money is there. */
  private async look(
    name: string,
    payer: bigint,
    number: number,
    known: Known,
    now: number,
    result: BillerRound,
  ): Promise<void> {
    const { options } = this;
    const subscription = await options.berth.subscription(payer, number);
    if (!subscription) throw new Error('it is not on the ledger');
    const plan = planOf(subscription, options.plans);
    if (!plan) {
      // Not final: the plans can change. It ends for good only when the ledger says so.
      if (!subscription.active)
        return this.end(name, known, 'cancelled', payer, number, undefined, now, result);
      if (known.state !== 'unplanned') {
        this.log(`no plan  ${name}: its token, period and limit fit none of the plans; not charged`);
      }
      known.state = 'unplanned';
      known.plan = undefined;
      result.unplanned += 1;
      return;
    }
    known.plan = plan.name;
    known.holdUntil = undefined;

    const show = (amount: bigint) => options.show?.(amount, plan.token) ?? amount.toString();
    const billed = await options.berth.bill(payer, number, plan.price);
    let at = billed.before;
    if (billed.charged > 0n) {
      // A charge prepared in the last seconds of a period can land in the
      // next one. The ledger says which period it paid: the subscription's
      // own period start, moved by the charge. An answer from before the
      // charge shows an older start and is not used.
      const after = await options.berth.subscription(payer, number).catch(() => undefined);
      if (after && after.period_start > at.periodStart) {
        at = { ...at, periodStart: after.period_start, periodEnd: after.period_start + after.period };
      }
    }
    const common = {
      subscription: name,
      payer: payer.toString(),
      number,
      plan: plan.name,
      token: plan.token,
      price: plan.price.toString(),
      period_start: at.periodStart.toString(),
      period_end: at.periodEnd.toString(),
    };

    if (billed.charged > 0n || at.state === 'paid') {
      result.paid += 1;
      if (billed.charged > 0n) result.charged += 1;
      const recovered = known.shortSince !== undefined;
      known.state = 'paid';
      known.paidThrough = at.periodEnd.toString();
      known.shortSince = undefined;
      known.shortPeriod = undefined;
      known.lapsed = undefined;
      known.cancelled = undefined;
      // One notice per paid period, whether it was charged just now, by an
      // earlier run that stopped before it could say so, or by hand.
      if (known.paidPeriod !== at.periodStart.toString()) {
        known.paidPeriod = at.periodStart.toString();
        this.notice(
          'billing.paid',
          `${name}:${at.periodStart}`,
          {
            ...common,
            amount: billed.charged > 0n ? billed.charged.toString() : null,
            paid_through: at.periodEnd.toString(),
            recovered,
          },
          now,
          billed.hash,
        );
      }
      if (billed.charged > 0n) {
        this.log(
          `charged  ${name} ${plan.name}: ${show(billed.charged)} for the period to ${iso(at.periodEnd)}  ${billed.hash}`,
        );
      }
      return;
    }

    if (at.state === 'short') {
      result.short += 1;
      known.state = 'short';
      const seconds = Math.floor(now / 1000);
      if (known.shortSince === undefined) {
        known.shortSince = seconds;
        known.shortPeriod = at.periodStart.toString();
        this.log(`short    ${name} ${plan.name}: ${show(at.due)} is due and the account holds less`);
        this.notice(
          'billing.past_due',
          `${name}:${at.periodStart}`,
          { ...common, due: at.due.toString() },
          now,
        );
      }
      const grace = options.graceSeconds ?? 259_200;
      if (!known.lapsed && seconds - known.shortSince >= grace) {
        known.lapsed = true;
        result.lapsed += 1;
        this.log(`LAPSED   ${name} ${plan.name}: short for ${seconds - known.shortSince} s`);
        this.notice(
          'billing.lapsed',
          `${name}:${known.shortPeriod ?? at.periodStart}`,
          { ...common, due: at.due.toString(), short_since: known.shortSince },
          now,
        );
      }
      // Ending it is a call that can fail; it is made again each round until
      // it has gone through, not only in the round the notice was written.
      if (known.lapsed && options.cancelLapsed && !known.cancelled) {
        const sent = await options.berth.cancelSubscription(payer, number);
        known.cancelled = true;
        this.log(`ended    ${name}: cancelled after lapsing  ${sent.hash}`);
      }
      return;
    }

    if (at.state === 'ended') {
      if (at.reason === 'limit below price') {
        // Cannot happen for the plan `planOf` chose; kept so a change there fails loudly.
        throw new Error('its limit is below the price of its plan');
      }
      return this.end(name, known, at.reason ?? 'cancelled', payer, number, at, now, result, plan);
    }
    // `due` with nothing charged: `bill` would have thrown.
    throw new Error(`nothing was charged and the subscription is ${at.state}`);
  }

  private end(
    name: string,
    known: Known,
    reason: string,
    payer: bigint,
    number: number,
    at: Billing | undefined,
    now: number,
    result: BillerRound,
    plan?: Plan,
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
        plan: plan?.name ?? known.plan ?? null,
        reason,
        paid_through: at && at.paidThrough !== 0n ? at.paidThrough.toString() : null,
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
        contract: this.options.berth.contractId,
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

const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
