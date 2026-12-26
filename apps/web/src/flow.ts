/**
 * What is left of a flow that takes several signatures.
 *
 * A Stellar transaction carries one contract call, so a flow of several
 * calls is several transactions and the wallet is asked once for each. A
 * page can still start all of it from one button: it reads from the ledger
 * what is done, asks for the next signature, and reads again. The functions
 * here decide what is left. They look only at what the ledger says, so a
 * step that is done is never sent a second time, whether the page was
 * reloaded, a signature was declined, or another tab did the step.
 */

/** One signature on the way to a subscription. */
export type SubscribeStep = 'open' | 'deposit' | 'enroll' | 'allow' | 'agree';

/** What the ledger says the subscriber's address has, as far as the plan is concerned. */
export interface SubscribeStanding {
  /** The account that pays, when the address owns one. */
  account?: bigint;
  /** What that account holds in the plan's token. */
  balance: bigint;
  /** Set when the account already pays for this plan. */
  subscribed?: unknown;
  /** Whether the address is the wallet the purse takes from for the account; undefined when unread. */
  enrolled?: boolean;
  /** What the address lets the purse take of the plan's token; undefined when unread. */
  allowance?: bigint;
}

/** How the subscriber chose to pay. */
export interface SubscribeWay {
  price: bigint;
  /** True to pay from the wallet at each charge, false to pay money in ahead. */
  fromWallet: boolean;
  /** What the subscriber asked to pay in on top of what the account holds; zero for no more than is missing. */
  payIn: bigint;
}

/** Every step of a way of paying, in the order they are signed. */
export function subscribeSteps(fromWallet: boolean): SubscribeStep[] {
  return fromWallet ? ['open', 'enroll', 'allow', 'agree'] : ['open', 'deposit', 'agree'];
}

/** The steps the ledger does not show as done, in the order they are signed. Empty once subscribed. */
export function subscribeStepsLeft(now: SubscribeStanding, way: SubscribeWay): SubscribeStep[] {
  if (now.subscribed) return [];
  const left: SubscribeStep[] = [];
  if (now.account === undefined) left.push('open');
  if (way.fromWallet) {
    if (now.account === undefined || now.enrolled !== true) left.push('enroll');
    if ((now.allowance ?? 0n) < way.price) left.push('allow');
  } else if (now.balance < way.price || way.payIn > 0n) {
    left.push('deposit');
  }
  left.push('agree');
  return left;
}

/**
 * What the deposit step pays in: what was asked for, or else what the
 * account is short of one period's price. Zero when nothing is to be paid in.
 */
export function payInAmount(now: Pick<SubscribeStanding, 'balance'>, way: SubscribeWay): bigint {
  if (way.payIn > 0n) return way.payIn;
  return now.balance < way.price ? way.price - now.balance : 0n;
}

/**
 * True when the page cannot tell whether a step is done: paying from the
 * wallet with an account whose purse could not be read. Nothing is sent
 * then; the next read decides.
 */
export function subscribeUnread(now: SubscribeStanding, way: SubscribeWay): boolean {
  if (!way.fromWallet || now.account === undefined || now.subscribed) return false;
  return now.enrolled === undefined || now.allowance === undefined;
}

/** `3 signatures`, `1 signature`. */
export function signatures(count: number): string {
  return `${count} signature${count === 1 ? '' : 's'}`;
}

/** Thrown when a flow stops before its last step: at which step, when one was begun, and why. */
export class FlowStopped extends Error {
  constructor(
    readonly step: SubscribeStep | undefined,
    readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'FlowStopped';
  }
}

/** What the ledger showed after a step was sent; `now` is absent when it could not be read. */
export interface StepSent<S> {
  hash: string;
  now?: S;
}

/** Said when a step was sent and the ledger does not show it yet. */
export const NOT_SHOWN_YET =
  'This step was sent, but the page cannot read from the ledger yet that it is done, so it asked for nothing more. Press Continue in a moment.';
/** Said when the purse could not be read. */
export const PURSE_UNREAD =
  'The page could not read from the purse whether your wallet pays for this account. Nothing was sent.';

/**
 * Goes through every step of a subscription that the ledger does not show
 * as done, in order, one signature each. It reads the ledger first, so it
 * can be called again after a stop, or after a reload, and begins at the
 * first step that is left. It stops, with `FlowStopped`, when a step
 * throws, and when a step was sent and the ledger does not show it: going
 * on then could send the same step twice.
 */
export async function runSubscribe<S extends SubscribeStanding>(run: {
  way: SubscribeWay;
  /** Reads the ledger afresh. */
  read(): Promise<S>;
  /** Makes the call of one step and reads the ledger until it shows; throws when the call was not made. */
  step(key: SubscribeStep, now: S, way: SubscribeWay): Promise<StepSent<S>>;
  /** Told every state the ledger was read in. */
  onRead?(now: S): void;
  /** Told each step that was sent, with its transaction. */
  onSent?(key: SubscribeStep, hash: string): void;
}): Promise<void> {
  let payIn = run.way.payIn;
  let at: SubscribeStep | undefined;
  try {
    let now = await run.read();
    // No way of paying has more steps than this; a ledger that never shows a step cannot keep the loop going.
    for (let turns = 0; turns < 6; turns += 1) {
      const here: SubscribeWay = { ...run.way, payIn };
      run.onRead?.(now);
      if (subscribeUnread(now, here)) throw new Error(PURSE_UNREAD);
      const todo = subscribeStepsLeft(now, here);
      if (todo.length === 0) return;
      const doing = todo[0]!;
      at = doing;
      const sent = await run.step(doing, now, here);
      run.onSent?.(doing, sent.hash);
      // What was asked to be paid in is paid in once.
      if (doing === 'deposit') payIn = 0n;
      if (!sent.now || subscribeStepsLeft(sent.now, { ...here, payIn })[0] === doing) {
        throw new Error(NOT_SHOWN_YET);
      }
      now = sent.now;
    }
    throw new Error(NOT_SHOWN_YET);
  } catch (error) {
    throw new FlowStopped(at, error);
  }
}
