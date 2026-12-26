import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Keypair } from '@stellar/stellar-sdk';
import {
  Berth,
  BerthError,
  FeeTooHighError,
  FixedPlanError,
  PurseError,
  TransactionFailedError,
  WrongSignerError,
  billFixedPlan,
  cancelFixedPlan,
  fixedPlanRecord,
  type FixedPlanRecord,
  deployFixedPlan,
  fixedPlanDue,
  fixedPlanTerms,
  pauseFixedPlan,
  payOutFixedPlan,
  undoFixedPlanBill,
  depositAddress,
  OutcomeUnknownError,
  callAsPasskey,
  deployPasskeyAccount,
  fundWithFriendbot,
  latestLedger,
  passkeyPublicKeyFromSpki,
  passkeySignatureFromDer,
  approvePurse,
  chargeFromWallet,
  enrollPurse,
  payToAddress,
  purseRoom,
  purseWalletOf,
  type PasskeySign,
  toUnits,
  tokenBalance,
} from '@berth/sdk';
import { PASSKEY_ACCOUNT_CODE } from '../passkey-code';
import { PLAN_CODE } from '../plan-code';
import { REFERENCE_CONTRACT, REFERENCE_PURSE } from '../reference';
import { SHARED_DEMO } from '../shared-demo';
import { SHARED_USDC } from '../shared-usdc';
import { STORY } from '../story';
import { PlanRecord } from '../record';
import { periodText } from '../plan';
import { labelToken } from '../tokens';
import { NETWORK, XLM } from '../sandbox';
import { Chip, How, Tx, explain, money, short } from '../ui';
import { MAINNET_OFFERED, MainnetCard } from './Real';

/** What the page reads from the live contract when it opens. Nothing here needs a key. */
interface Facts {
  accounts: bigint;
  held: bigint;
  owed: bigint;
  attesters: number;
  threshold: number;
  paused: boolean;
  /** The first sixteen hex digits of the guardian key's hash, when one is set. */
  guardian?: string;
  ledger: number;
}

async function readFacts(): Promise<Facts> {
  const berth = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK });
  const [accounts, held, owed, attesters, config, paused, guardian, ledger] = await Promise.all([
    berth.accountCount(),
    tokenBalance(NETWORK, XLM, REFERENCE_CONTRACT),
    berth.liabilities(XLM),
    berth.attesters(),
    berth.config(),
    berth.paused(),
    berth.guardian().catch(() => undefined),
    latestLedger(NETWORK),
  ]);
  return {
    accounts,
    held,
    owed,
    attesters: attesters.length,
    threshold: config.threshold,
    paused,
    guardian: guardian?.keyHash.slice(0, 16),
    ledger,
  };
}

/**
 * The visitor's own key and account on the live contract, kept in this
 * browser so that a second visit finds the same account. It is a testnet
 * key made here; it never leaves the browser.
 */
interface Visitor {
  contract: string;
  secret: string;
  funded?: boolean;
  /** The account this key opened, as text. */
  id?: string;
  /** A second key made here that plays the shop in the subscription, and its account. */
  shop?: { secret: string; funded?: boolean; id?: string };
  /** A second account of this key that is paid from the wallet: nothing is ever paid into it ahead. */
  fromWallet?: string;
}

// Not among the sandbox's own entries: starting or resetting a sandbox leaves the visitor's account alone.
const STORE = 'berth.visitor.v1';

/** The visitor as last saved here; what the page goes by when the browser keeps nothing. */
let remembered: Visitor | undefined;

function usable(found: Visitor | null | undefined): Visitor | undefined {
  if (!found || found.contract !== REFERENCE_CONTRACT || typeof found.secret !== 'string') return undefined;
  try {
    Keypair.fromSecret(found.secret);
  } catch {
    return undefined;
  }
  // An id that is not a number is dropped; the account is then looked up on the ledger.
  const number = (value: unknown) =>
    typeof value === 'string' && /^\d{1,19}$/.test(value) ? value : undefined;
  let shop: Visitor['shop'];
  try {
    if (found.shop && typeof found.shop.secret === 'string') {
      Keypair.fromSecret(found.shop.secret);
      shop = { secret: found.shop.secret, funded: found.shop.funded === true, id: number(found.shop.id) };
    }
  } catch {
    // A shop key that is not a key is dropped; the next subscription makes a new one.
  }
  return {
    contract: found.contract,
    secret: found.secret,
    funded: found.funded === true,
    id: number(found.id),
    shop,
    fromWallet: number(found.fromWallet),
  };
}

/**
 * What the browser keeps comes first, so that another tab's key and account
 * are seen here too; the copy in memory serves a browser that keeps nothing.
 */
export function loadVisitor(): Visitor | undefined {
  try {
    const stored = usable(JSON.parse(localStorage.getItem(STORE) ?? 'null') as Visitor | null);
    if (stored) {
      remembered = stored;
      return stored;
    }
  } catch {
    // Unreadable: go by what this tab remembers.
  }
  return usable(remembered);
}

function saveVisitor(visitor: Visitor): void {
  remembered = visitor;
  try {
    localStorage.setItem(STORE, JSON.stringify(visitor));
  } catch {
    // A browser that keeps nothing still gets through this one visit.
  }
}

/** Runs one thing at a time across the tabs of this browser, where the browser can do that. */
function oneTabAtATime<T>(name: string, work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? (locks.request(name, work) as Promise<T>) : work();
}

/**
 * The visitor's key, made and funded by the faucet. The page starts this
 * when it opens, so that the faucet's few seconds are over by the time the
 * button is pressed; it sends nothing to the contract by itself. Two tabs
 * opened together make one key between them.
 */
let funding: Promise<void> | undefined;
export function fundedVisitor(): Promise<void> {
  funding ??= oneTabAtATime('berth.visitor.key', async () => {
    let visitor = loadVisitor() ?? { contract: REFERENCE_CONTRACT, secret: Keypair.random().secret() };
    saveVisitor(visitor);
    if (!visitor.funded) {
      await fundWithFriendbot(NETWORK, Keypair.fromSecret(visitor.secret).publicKey());
      // Whatever the click path saved meanwhile is kept.
      visitor = { ...(loadVisitor() ?? visitor), funded: true };
      saveVisitor(visitor);
    }
  });
  // A failed attempt is not kept: the next call asks the faucet again.
  funding.catch(() => (funding = undefined));
  return funding;
}

/** `skipped`: the step did not do what its title says, for a reason the page states; it is not shown as done. */
type StepState = 'todo' | 'running' | 'done' | 'failed' | 'skipped';
interface Step {
  title: string;
  state: StepState;
  detail?: string;
  hash?: string;
  /** What the step is waiting for right now, while it runs. */
  doing?: string;
}

const AMOUNT = toUnits('5');

const PLAN = [
  'A key made in this browser, funded by the testnet faucet',
  'Your own account on the live contract',
  '5 XLM sent to its drop address: one plain transfer',
  'Collected: the contract credits exactly what arrived',
];

/**
 * The payment under way. It is kept outside the component: a visitor who
 * leaves the page and comes back finds the same payment still running, not
 * a button that would start a second one.
 */
interface Payment {
  steps: Step[] | null;
  busy: boolean;
  problem: string | null;
  /** The visitor's account as the payment last left it. */
  credited?: { id: bigint; balance: bigint };
  /** It stopped because the network asked more for a step than the page lets one cost. */
  tooDear?: boolean;
}
let payment: Payment = { steps: null, busy: false, problem: null };
const watchers = new Set<() => void>();
function show(next: Partial<Payment>): void {
  payment = { ...payment, ...next };
  for (const tell of watchers) tell();
}

const ELSEWHERE =
  'A payment is already under way in another tab of this browser. Wait for it to finish there.';

/**
 * The most one step may pay the network: 300 XLM. No transaction can offer
 * more than about 429, and a key gets 10,000 from the faucet for up to eight
 * calls. Above this the step is not sent and the page says why, and offers
 * the run on the shared demo accounts, which opens nothing.
 */
const MOST_FEE = 3_000_000_000n;

/** Runs step `index`; `say` tells the visitor what the step is waiting for while it runs. */
type Run = ((
  index: number,
  work: (say: (doing: string) => void) => Promise<Partial<Step> | void>,
) => Promise<void>) & {
  /** Waits for the visitor's test key to be funded, saying so on the first step: the faucet can take a while. */
  funded: () => Promise<void>;
};

/** The faucet answered in 3 to 5 seconds when this was measured; it is a public service and can take longer. */
const FAUCET =
  'getting test coins from the testnet faucet for a test wallet made in this browser. This happens once, usually in about 5 seconds, longer when the faucet is busy…';

/**
 * Goes through the steps of `plan` one after another, showing each as it
 * runs, with one flow at a time across the tabs of this browser.
 */
async function inSteps(
  plan: readonly string[],
  tell: (next: Partial<Payment>) => void,
  body: (run: Run) => Promise<void>,
): Promise<void> {
  const list: Step[] = plan.map((title) => ({ title, state: 'todo' }));
  const draw = () => tell({ steps: list.map((step) => ({ ...step })) });
  tell({ busy: true, problem: null, tooDear: false });
  const step = async (
    index: number,
    work: (say: (doing: string) => void) => Promise<Partial<Step> | void>,
  ) => {
    list[index]!.state = 'running';
    draw();
    const say = (doing: string) => {
      list[index]!.doing = doing;
      draw();
    };
    try {
      Object.assign(list[index]!, (await work(say)) ?? {});
    } catch (error) {
      list[index]!.state = 'failed';
      list[index]!.doing = undefined;
      draw();
      throw error;
    }
    list[index]!.doing = undefined;
    // A step that said it did not do its work keeps saying so.
    if (list[index]!.state === 'running') list[index]!.state = 'done';
    draw();
  };
  const run: Run = Object.assign(step, {
    funded: async () => {
      const first = list[0]!;
      if (loadVisitor()?.funded) return fundedVisitor();
      first.state = 'running';
      first.doing = FAUCET;
      draw();
      try {
        await fundedVisitor();
      } catch (error) {
        first.state = 'failed';
        first.doing = undefined;
        draw();
        throw error;
      }
      first.doing = undefined;
      draw();
    },
  });
  const all = async () => {
    draw();
    await body(run);
  };
  try {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (locks) {
      await locks.request('berth.visitor.pay', { ifAvailable: true }, async (lock) => {
        if (!lock) {
          tell({ steps: null, problem: ELSEWHERE });
          return;
        }
        await all();
      });
    } else {
      await all();
    }
  } catch (error) {
    tell({
      tooDear: error instanceof FeeTooHighError,
      problem:
        error instanceof OutcomeUnknownError
          ? 'The network did not report the outcome of the last step in time.'
          : error instanceof FeeTooHighError
            ? `${explain(error)} That is testnet’s price for storage, which is far above its usual right now, and not the contract; the test key made here could not pay for the remaining steps.`
            : explain(error),
    });
  } finally {
    tell({ busy: false });
  }
}

/** Above this an account's opening is far from its usual price and the page says so: 10 XLM. */
const DEAR = 100_000_000n;

/**
 * What a step says when the biller charged nothing. Only a period that is
 * already paid is passed over; an ended subscription or an account that is
 * short is a failure and is said as one.
 */
function alreadyCharged(state: string, paid: string): Partial<Step> {
  if (state === 'paid') return { state: 'skipped', detail: paid };
  if (state === 'ended') {
    throw new Error(
      'the subscription is no longer active, so nothing can be charged under it. On the shared demo accounts that means someone ended it with the public demo key',
    );
  }
  throw new Error('the paying account holds less than the price, so nothing was charged');
}

/** A charge above the limit: only the contract's own refusal of it counts as the expected outcome. */
function refusedOverLimit(error: unknown): Partial<Step> {
  if (error instanceof BerthError && error.errorName === 'LimitExceeded') {
    return { detail: 'refused by the contract (LimitExceeded): nothing was sent and nothing moved' };
  }
  throw error;
}

/** The shared subscription in Circle's test USDC, when it belongs to the contract this page shows. */
const stable = SHARED_USDC.contract === REFERENCE_CONTRACT ? SHARED_USDC : undefined;
if (stable) {
  labelToken(stable.token, {
    name: 'USDC',
    issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  });
}
/** What one press takes, and what the second try asks for: more than a whole minute's limit of 0.05, so it is refused in any minute. */
const USDC_PRICE = toUnits('0.01');
const USDC_OVER = toUnits('0.06');
const USDC_PLAN = [
  'The demo account’s balance in Circle’s test USDC, read from the contract',
  'The demo shop charges 0.01 USDC under a standing limit, with no signature of the payer',
  'The shop tries to take 0.06 USDC, more than the limit of a minute',
  'The demo shop sends back what reached it: the charge less the fee Berth keeps',
];
/** The run in USDC; kept outside the component like the payment. */
let stablecoin: Payment = { steps: null, busy: false, problem: null };
function showStablecoin(next: Partial<Payment>): void {
  stablecoin = { ...stablecoin, ...next };
  for (const tell of watchers) tell();
}

const anyBusy = () =>
  telling.busy ||
  payment.busy ||
  subscribing.busy ||
  sharing.busy ||
  stablecoin.busy ||
  passkeying.busy ||
  planning.busy ||
  pursing.busy;

/** The standing plan of the first card, when it belongs to the contract this page shows. */
const story = STORY.contract === REFERENCE_CONTRACT ? STORY : undefined;
const STORY_PRICE = money(STORY.price, XLM);
const STORY_EVERY = periodText(STORY.periodSeconds);
const STORY_PLAN = [
  'You get a test wallet and an account of your own in the contract, with 5 XLM in it',
  `You subscribe to a plan that bills ${STORY_PRICE} every ${STORY_EVERY}, and sign that as your ceiling`,
  `The plan bills you ${STORY_PRICE}. Nobody signs: any key can send this transaction`,
  `A second charge is asked for in the same ${STORY_EVERY}`,
  'You cancel. The plan returns what you paid for and did not use',
];
/** The story of one subscription; kept outside the component like the payment. */
interface StoryRun extends Payment {
  /** What the plan's own contract counted, read after the run. */
  record?: FixedPlanRecord;
  /** What came back at the end, and what the merchant kept. */
  back?: { refund: bigint; kept: bigint };
}
let telling: StoryRun = { steps: null, busy: false, problem: null };
function showTelling(next: Partial<StoryRun>): void {
  telling = { ...telling, ...next };
  for (const tell of watchers) tell();
}

/**
 * The account of the visitor's key that holds a balance in the contract:
 * the one this browser remembers, else one found on the ledger, else a new
 * one. Never the account that is paid from the wallet, into which nothing
 * is paid ahead.
 */
export async function visitorAccount(berth: Berth): Promise<{ id: bigint; hash?: string }> {
  const visitor = loadVisitor()!;
  if (visitor.id) return { id: BigInt(visitor.id) };
  // The ledger is asked first, so that an account opened before a reload is not opened twice.
  const owned = await berth.accountsOf(Keypair.fromSecret(visitor.secret).publicKey());
  const mine = owned.filter((id) => id.toString() !== visitor.fromWallet);
  let id: bigint;
  let hash: string | undefined;
  if (mine.length > 0) {
    id = mine.reduce((a, b) => (a > b ? a : b));
  } else {
    const opened = await berth.openAccount();
    id = opened.value;
    hash = opened.hash;
  }
  saveVisitor({ ...(loadVisitor() ?? visitor), id: id.toString() });
  return { id, hash };
}

/**
 * The account of the visitor's key that is paid from the wallet: opened
 * once, remembered, and never paid into ahead, so that every charge on it
 * goes through the purse and is covered by the wallet's budget and switch.
 */
export async function walletPaidAccount(berth: Berth): Promise<{ id: bigint; hash?: string }> {
  const kept = loadVisitor()!.fromWallet;
  if (kept) return { id: BigInt(kept) };
  const opened = await berth.openAccount();
  saveVisitor({ ...loadVisitor()!, fromWallet: opened.value.toString() });
  return { id: opened.value, hash: opened.hash };
}

/**
 * One subscription from start to refund, on a plan that stands on the
 * ledger: the visitor's test key subscribes, the plan bills its price, a
 * second charge in the same period is refused, and the visitor cancels and
 * gets back the part of the period that was not used. The merchant's
 * account belongs to the plan contract; no key can charge it another way.
 */
async function runStory(): Promise<void> {
  if (anyBusy() || !story) return;
  showTelling({ record: undefined, back: undefined });
  await inSteps(STORY_PLAN, showTelling, async (run) => {
    await run.funded();
    const key = Keypair.fromSecret(loadVisitor()!.secret);
    const berth = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: key,
      maxFee: MOST_FEE,
    });
    let id = 0n;
    await run(0, async (say) => {
      say('opening your account in the contract…');
      const opened = await visitorAccount(berth);
      id = opened.id;
      let hash = opened.hash;
      let held = await berth.balance(id, XLM);
      if (held < story.price) {
        say(`paying ${money(AMOUNT, XLM)} of test money into account ${id}…`);
        hash = (await berth.deposit(id, XLM, AMOUNT)).hash;
        held = await berth.balance(id, XLM);
      }
      return {
        detail: `wallet ${short(key.publicKey(), 6, 6)} owns account ${id}, which holds ${money(held, XLM)}`,
        hash,
      };
    });
    const payer = id;
    let number = 0;
    await run(1, async () => {
      const agreed = await berth.subscribe({
        payer,
        merchant: story.account,
        token: XLM,
        limit: story.price,
        periodSeconds: story.periodSeconds,
      });
      number = agreed.value;
      return {
        detail: `subscription ${payer}/${number}: at most ${STORY_PRICE} every ${STORY_EVERY} to the plan’s account, ${story.account}. The contract refuses anything above that`,
        hash: agreed.hash,
      };
    });
    await run(2, async () => {
      const billed = await billFixedPlan({
        network: NETWORK,
        plan: story.plan,
        payer: key,
        subscriber: payer,
        number,
      });
      return {
        detail: `${money(billed.amount, XLM)} moved from your account to the plan’s. It is set aside there: the merchant can take out only what the time that has passed has earned`,
        hash: billed.hash,
      };
    });
    await run(3, async () => {
      try {
        await billFixedPlan({ network: NETWORK, plan: story.plan, payer: key, subscriber: payer, number });
      } catch (error) {
        return refusedByPlan(
          error,
          'one charge a period, whoever asks. The merchant has no other way to charge you: the account your money went to is owned by the plan contract, not by a key',
        );
      }
      throw new Error('a second charge in the same period went through');
    });
    await run(4, async () => {
      const cancelled = await cancelFixedPlan({
        network: NETWORK,
        plan: story.plan,
        payer: key,
        subscriber: payer,
        number,
        signer: key,
      });
      const kept = story.price - cancelled.refund;
      // The seconds the plan counted, worked out from what it kept: the price is earned evenly over the period.
      const period = BigInt(story.periodSeconds);
      const seconds = Number((kept * period + story.price / 2n) / story.price);
      showTelling({ back: { refund: cancelled.refund, kept } });
      return {
        detail: `${money(cancelled.refund, XLM)} came back to your account. The plan counts your period from the moment you subscribed, and ${seconds} of its ${story.periodSeconds} seconds had passed on the ledger: the merchant keeps ${money(kept, XLM)} for them. Nobody was asked`,
        hash: cancelled.hash,
      };
    });
    // The plan's own count, read after the run. Shown when it arrives; the run does not depend on it.
    fixedPlanRecord(NETWORK, story.plan).then(
      (record) => showTelling({ record }),
      () => undefined,
    );
  });
}

/**
 * A charge in a stablecoin on the live contract: the demo shop takes 0.01
 * USDC from an account that agreed to at most 0.05 USDC a minute, and is
 * refused when it asks for more than the minute allows. The visitor needs
 * no USDC and signs nothing; the shop's public demo key pays the fees.
 */
async function runStablecoin(): Promise<void> {
  if (anyBusy() || !stable) return;
  await inSteps(USDC_PLAN, showStablecoin, async (run) => {
    const asShop = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: Keypair.fromSecret(stable.shopSecret),
      maxFee: MOST_FEE,
    });
    await run(0, async () => {
      const held = await asShop.balance(stable.payer, stable.token);
      return { detail: `account ${stable.payer} holds ${money(held, stable.token)}` };
    });
    await run(1, async () => {
      // Each press is a charge of its own: five fit inside the limit of a minute, so two visitors
      // in the same minute both see their own transaction.
      try {
        const charged = await asShop.charge(stable.payer, stable.subscription, USDC_PRICE);
        return {
          detail: `${money(USDC_PRICE, stable.token)} moved from account ${stable.payer} to the shop’s, account ${stable.shop}`,
          hash: charged.hash,
        };
      } catch (error) {
        if (error instanceof BerthError && error.errorName === 'LimitExceeded') {
          // Five presses have used this minute's limit. That is said as what it is, not shown as a charge.
          return {
            state: 'skipped',
            detail:
              'not charged: visitors have already taken the whole 0.05 USDC this minute allows, so the contract refused this one too (LimitExceeded). Press again in a minute',
          };
        }
        throw error;
      }
    });
    await run(2, async () => {
      try {
        const taken = await asShop.charge(stable.payer, stable.subscription, USDC_OVER);
        return { detail: 'the contract let this through, which it should not have', hash: taken.hash };
      } catch (error) {
        return refusedOverLimit(error);
      }
    });
    await run(3, async () => {
      // The shop's account keeps whatever earlier presses took; all of it goes back.
      const kept = await asShop.balance(stable.shop, stable.token);
      if (kept === 0n) return { detail: 'the shop holds nothing to send back' };
      try {
        const back = await asShop.transfer(stable.shop, stable.payer, stable.token, kept);
        return {
          detail: `${money(kept, stable.token)} moved back to account ${stable.payer}. Berth kept its fee on the charge, so the demo balance is lower by that fee after every press`,
          hash: back.hash,
        };
      } catch {
        // Two visitors at once: the other run has already sent the same money back.
        return { detail: 'the shop holds nothing to send back: another visitor’s run has just returned it' };
      }
    });
  });
}

/**
 * A subscriber with no wallet. The owner of the account is a small contract
 * that holds the public key of a passkey made on this device and authorizes
 * only what that passkey signed. The key made in this browser pays the
 * network's fees and sends the test money, as a shop and an exchange would;
 * it cannot decide anything about the account.
 */
interface Passkey {
  contract: string;
  /** The credential's id, base64url. It names the passkey to the device; it is no secret. */
  credential: string;
  /** The passkey's public key, hex. */
  key: string;
  /** Whether the device checked a fingerprint, a face or a PIN when it made the passkey; the account then asks for that every time. */
  verified?: boolean;
  /** The account contract made for it. */
  account?: string;
  /** The Berth account it owns, as text. */
  id?: string;
}
const PASSKEY_STORE = 'berth.passkey.v1';
let rememberedPasskey: Passkey | undefined;

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const fromBase64Url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

function loadPasskey(): Passkey | undefined {
  const usablePasskey = (found: Passkey | null | undefined) =>
    found &&
    found.contract === REFERENCE_CONTRACT &&
    typeof found.credential === 'string' &&
    /^[\w-]{8,1400}$/.test(found.credential) &&
    typeof found.key === 'string' &&
    /^04[0-9a-f]{128}$/.test(found.key)
      ? {
          contract: found.contract,
          credential: found.credential,
          key: found.key,
          verified: found.verified === true,
          account:
            typeof found.account === 'string' && /^C[A-Z2-7]{55}$/.test(found.account)
              ? found.account
              : undefined,
          id: typeof found.id === 'string' && /^\d{1,19}$/.test(found.id) ? found.id : undefined,
        }
      : undefined;
  try {
    const stored = usablePasskey(JSON.parse(localStorage.getItem(PASSKEY_STORE) ?? 'null') as Passkey | null);
    if (stored) {
      rememberedPasskey = stored;
      return stored;
    }
  } catch {
    // Unreadable: go by what this tab remembers.
  }
  return usablePasskey(rememberedPasskey);
}

function savePasskey(passkey: Passkey): void {
  rememberedPasskey = passkey;
  try {
    localStorage.setItem(PASSKEY_STORE, JSON.stringify(passkey));
  } catch {
    // A browser that keeps nothing still gets through this one visit.
  }
}

/** Whether this browser can make and use passkeys at all. */
const passkeysHere = () =>
  typeof window !== 'undefined' &&
  typeof window.PublicKeyCredential === 'function' &&
  typeof navigator.credentials?.create === 'function';

/**
 * Seconds the page waits for the device to answer a passkey prompt. A device
 * with a screen lock answers in a few; a browser with no authenticator at
 * all never does, and would otherwise hold the card on its first step.
 */
const PASSKEY_WAIT = 120;

/** The prompt being waited for, while there is one: the page can stop waiting. */
let passkeyPrompt: { stop: () => void } | undefined;

/**
 * Asks the device and waits no longer than `PASSKEY_WAIT`. When the time is
 * up, or the visitor stops the wait, the browser is told to close its prompt
 * and the step ends with a sentence that says what happened. Nothing was
 * signed by then, so nothing is sent.
 */
async function askDevice<T>(ask: (giveUp: AbortSignal) => Promise<T>): Promise<T> {
  const giveUp = new AbortController();
  let why: 'time' | 'stopped' | undefined;
  const end = (reason: 'time' | 'stopped') => {
    why ??= reason;
    giveUp.abort();
  };
  const timer = setTimeout(() => end('time'), PASSKEY_WAIT * 1000);
  passkeyPrompt = { stop: () => end('stopped') };
  for (const tell of watchers) tell();
  // A browser that does not heed the signal is not waited for either.
  const gaveUp = new Promise<never>((_, reject) =>
    giveUp.signal.addEventListener('abort', () => reject(new DOMException('given up', 'AbortError'))),
  );
  const answer = ask(giveUp.signal);
  answer.catch(() => undefined);
  try {
    return await Promise.race([answer, gaveUp]);
  } catch (error) {
    if (why === 'time') {
      throw new Error(
        `this device did not answer the passkey prompt in ${PASSKEY_WAIT / 60} minutes, so nothing was signed and nothing was sent. A browser with no screen lock, fingerprint reader or security key shows no prompt at all; on a phone or a computer that has one, try again.`,
      );
    }
    if (why === 'stopped') {
      throw new Error(
        'you stopped waiting for the passkey prompt, so nothing was signed and nothing was sent.',
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
    passkeyPrompt = undefined;
    for (const tell of watchers) tell();
  }
}

/** Asks the device for a new passkey with a P-256 key and returns its id and public key. */
async function makePasskey(): Promise<{ credential: string; key: string; verified: boolean }> {
  const made = (await askDevice((signal) =>
    navigator.credentials.create({
      signal,
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: 'Berth' },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: 'Berth test account',
          displayName: 'Berth test account',
        },
        // -7 is ES256: ECDSA on P-256 with SHA-256, the signature the network can check.
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
        attestation: 'none',
      },
    }),
  )) as PublicKeyCredential | null;
  const spki = (made?.response as AuthenticatorAttestationResponse | undefined)?.getPublicKey?.();
  if (!made || !spki) throw new Error('the device made no passkey with a P-256 key');
  // Byte 32 of the authenticator's data holds its flags; bit 2 says it verified who the person is.
  const data = new Uint8Array(
    (made.response as AuthenticatorAttestationResponse).getAuthenticatorData?.() ?? [],
  );
  return {
    credential: toBase64Url(new Uint8Array(made.rawId)),
    key: toHex(passkeyPublicKeyFromSpki(new Uint8Array(spki))),
    verified: ((data[32] ?? 0) & 4) === 4,
  };
}

/** Signing with the passkey: the device asks the person, and signs the 32 bytes as its challenge. */
function signWithPasskey(credential: string, verified: boolean): PasskeySign {
  return async (challenge) => {
    const got = (await askDevice((signal) =>
      navigator.credentials.get({
        signal,
        publicKey: {
          challenge: challenge as BufferSource,
          allowCredentials: [{ type: 'public-key', id: fromBase64Url(credential) }],
          userVerification: verified ? 'required' : 'discouraged',
        },
      }),
    )) as PublicKeyCredential | null;
    if (!got) throw new Error('the device returned no signature');
    const response = got.response as AuthenticatorAssertionResponse;
    return {
      authenticatorData: new Uint8Array(response.authenticatorData),
      clientDataJSON: new Uint8Array(response.clientDataJSON),
      signature: passkeySignatureFromDer(new Uint8Array(response.signature)),
    };
  };
}

/** A person who closes the device's prompt has refused, which is no fault of the page or the contract. */
function passkeyProblem(error: unknown): never {
  if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')) {
    throw new Error(
      'the device’s prompt was closed or timed out, so nothing was signed and nothing was sent.',
    );
  }
  throw error;
}

const PASSKEY_PAID = toUnits('5');
const PASSKEY_LIMIT = toUnits('2');
const PASSKEY_PRICE = toUnits('1');
const PASSKEY_PLAN = [
  'A passkey made on this device; its key never leaves it',
  'An account contract that only this passkey can sign for',
  'A Berth account owned by the passkey: the device asks you to approve',
  '5 XLM sent to the account’s own address by a plain payment',
  'The passkey agrees: the demo shop may take at most 2 XLM a minute',
  'The demo shop charges 1 XLM with its own key; the device is not asked',
];
const PASSKEY_END_PLAN = [
  'The passkey cancels the subscription',
  'The demo shop tries to charge once more',
  'The passkey sends what is left to an address it names',
];
/** The run with a passkey; kept outside the component like the payment. */
interface PasskeyRun extends Payment {
  /** The passkey's account and the subscription that stands, once the first run is through. */
  standing?: { id: bigint; number: number };
  /** The account was emptied by the passkey: the whole way in and out is done. */
  left?: boolean;
  /** What the ledger says the standing subscription was charged so far, read when the page opens. */
  charged?: bigint;
}
let passkeying: PasskeyRun = { steps: null, busy: false, problem: null };
function showPasskeying(next: Partial<PasskeyRun>): void {
  passkeying = { ...passkeying, ...next };
  for (const tell of watchers) tell();
}

/** The demo shop of the shared accounts: its key is public on purpose and only charges. */
const demoShop = () =>
  new Berth({
    contractId: REFERENCE_CONTRACT,
    network: NETWORK,
    signer: Keypair.fromSecret(SHARED_DEMO.shopSecret),
    maxFee: MOST_FEE,
  });

/**
 * An account with no wallet, from nothing to a charged subscription: a
 * passkey, its account contract, a Berth account it owns, money at the
 * account's own address, a limit the passkey agrees to, and a charge.
 * Whatever a former run left is used again.
 */
async function runPasskey(): Promise<void> {
  if (anyBusy() || !passkeysHere()) return;
  showPasskeying({ standing: undefined, left: false, charged: undefined });
  await inSteps(PASSKEY_PLAN, showPasskeying, async (run) => {
    await run.funded();
    const fees = Keypair.fromSecret(loadVisitor()!.secret);
    const berth = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: fees,
      maxFee: MOST_FEE,
    });
    await run(0, async () => {
      if (loadPasskey()) return { detail: 'the one this browser made before' };
      const made = await makePasskey().catch(passkeyProblem);
      savePasskey({ contract: REFERENCE_CONTRACT, ...made });
      return { detail: `a P-256 key; the page holds only its public half, ${made.key.slice(2, 14)}…` };
    });
    const sign = signWithPasskey(loadPasskey()!.credential, loadPasskey()!.verified === true);
    await run(1, async () => {
      const kept = loadPasskey()!;
      if (kept.account) return { detail: `${short(kept.account)}, made before` };
      const digest = await crypto.subtle.digest('SHA-256', fromBase64Url(kept.credential));
      const made = await deployPasskeyAccount({
        network: NETWORK,
        payer: fees,
        wasmHash: PASSKEY_ACCOUNT_CODE,
        publicKey: fromHex(kept.key),
        verified: kept.verified === true,
        // A passkey signs for the site it was made on; the account takes no signature made for another.
        site: new Uint8Array(
          await crypto.subtle.digest('SHA-256', new TextEncoder().encode(location.hostname)),
        ),
        salt: new Uint8Array(digest),
      });
      savePasskey({ ...loadPasskey()!, account: made.account });
      return { detail: `${short(made.account)}: it holds the public key and no money`, hash: made.hash };
    });
    const account = loadPasskey()!.account!;
    const asPasskey = (call: Parameters<typeof callAsPasskey>[0]['call']) =>
      callAsPasskey({
        network: NETWORK,
        contractId: REFERENCE_CONTRACT,
        payer: fees,
        account,
        sign,
        call,
      }).catch(passkeyProblem);
    await run(2, async () => {
      const kept = loadPasskey()!;
      if (kept.id) return { detail: `account ${kept.id}, opened before` };
      // The ledger is asked first: an account opened by a run that was cut short is used.
      const theirs = await berth.accountsOf(account);
      if (theirs.length > 0) {
        const found = theirs.reduce((a, b) => (a > b ? a : b));
        savePasskey({ ...loadPasskey()!, id: found.toString() });
        return { detail: `account ${found}, opened before` };
      }
      const opened = await asPasskey({ call: 'open_account' });
      savePasskey({ ...loadPasskey()!, id: String(opened.value) });
      return {
        detail: `account ${String(opened.value)}; its owner is the passkey’s contract, not a wallet`,
        hash: opened.hash,
      };
    });
    const id = BigInt(loadPasskey()!.id!);
    await run(3, async () => {
      const held = await berth.balance(id, XLM);
      if (held >= PASSKEY_LIMIT) return { detail: `the account already holds ${money(held, XLM)}` };
      const paid = await payToAddress({
        network: NETWORK,
        signer: fees,
        to: berth.dropAddress(id),
        token: XLM,
        amount: PASSKEY_PAID,
        maxFee: MOST_FEE,
      });
      await berth.collect(id, XLM);
      return {
        detail: `collected: account ${id} holds ${money(await berth.balance(id, XLM), XLM)}`,
        hash: paid,
      };
    });
    const shop = BigInt(SHARED_DEMO.shop);
    let number = 0;
    // A subscription is charged once when it begins. One that stands already was charged then.
    let chargedBefore = 0n;
    await run(4, async () => {
      const running = (await berth.subscriptions(id)).filter(
        (found) =>
          found.subscription.active &&
          found.subscription.merchant === shop &&
          found.subscription.token === XLM &&
          found.subscription.limit === PASSKEY_LIMIT,
      );
      if (running.length > 0) {
        const last = running[running.length - 1]!;
        number = last.number;
        chargedBefore = last.subscription.charged_total;
        return { detail: `subscription ${id}/${number} already stands on the ledger` };
      }
      const agreed = await asPasskey({
        call: 'subscribe',
        payer: id,
        merchant: shop,
        token: XLM,
        limit: PASSKEY_LIMIT,
        periodSeconds: 60,
      });
      number = Number(agreed.value);
      return { detail: `subscription ${id}/${number}, signed by the passkey alone`, hash: agreed.hash };
    });
    await run(5, async () => {
      if (chargedBefore > 0n) {
        return {
          detail: `${money(chargedBefore, XLM)} was charged when this subscription began; nothing is charged again`,
        };
      }
      try {
        const charged = await demoShop().charge(id, number, PASSKEY_PRICE);
        return {
          detail: `1 XLM moved from account ${id} to the shop’s, account ${shop}`,
          hash: charged.hash,
        };
      } catch (error) {
        return refusedOverLimit(error);
      }
    });
    showPasskeying({ standing: { id, number } });
  });
}

/**
 * A page opened again asks the ledger whether this device's passkey is subscribed already. If it
 * is, the page offers the way out and charges nothing: opening a page is not agreeing to a charge.
 */
async function recallPasskey(): Promise<void> {
  const kept = loadPasskey();
  if (!kept?.id || passkeying.steps !== null || passkeying.standing || anyBusy()) return;
  const id = BigInt(kept.id);
  const shop = BigInt(SHARED_DEMO.shop);
  const berth = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK });
  const running = (await berth.subscriptions(id)).filter(
    (found) =>
      found.subscription.active &&
      found.subscription.merchant === shop &&
      found.subscription.token === XLM &&
      found.subscription.limit === PASSKEY_LIMIT,
  );
  const last = running[running.length - 1];
  if (!last || passkeying.steps !== null || passkeying.standing) return;
  showPasskeying({ standing: { id, number: last.number }, charged: last.subscription.charged_total });
}

/** The way out, by the passkey alone: it cancels, the shop is refused, and what is left goes where the passkey says. */
async function endPasskey(): Promise<void> {
  const standing = passkeying.standing;
  const kept = loadPasskey();
  if (anyBusy() || !standing || !kept?.account) return;
  await inSteps(PASSKEY_END_PLAN, showPasskeying, async (run) => {
    await run.funded();
    const fees = Keypair.fromSecret(loadVisitor()!.secret);
    const berth = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK });
    const asPasskey = (call: Parameters<typeof callAsPasskey>[0]['call']) =>
      callAsPasskey({
        network: NETWORK,
        contractId: REFERENCE_CONTRACT,
        payer: fees,
        account: kept.account!,
        sign: signWithPasskey(kept.credential, kept.verified === true),
        call,
      }).catch(passkeyProblem);
    await run(0, async () => {
      const cancelled = await asPasskey({
        call: 'cancel_subscription',
        payer: standing.id,
        number: standing.number,
      });
      return {
        detail: `subscription ${standing.id}/${standing.number} is ended for good`,
        hash: cancelled.hash,
      };
    });
    await run(1, async () => {
      try {
        await demoShop().charge(standing.id, standing.number, PASSKEY_PRICE);
      } catch (error) {
        if (error instanceof BerthError && error.errorName === 'SubscriptionEnded') {
          return { detail: 'refused by the contract (SubscriptionEnded): nothing moved' };
        }
        throw error;
      }
      throw new Error('the shop charged a subscription that was cancelled');
    });
    await run(2, async () => {
      const left = await berth.balance(standing.id, XLM);
      if (left === 0n) return { detail: 'the account was empty already' };
      const out = await asPasskey({
        call: 'withdraw',
        id: standing.id,
        token: XLM,
        to: fees.publicKey(),
        amount: left,
      });
      return {
        detail: `${money(left, XLM)} left account ${standing.id} for ${short(fees.publicKey())}`,
        hash: out.hash,
      };
    });
    showPasskeying({ standing: undefined, left: true });
  });
}

async function pay(): Promise<void> {
  if (anyBusy()) return;
  await inSteps(PLAN, show, async (run) => {
    let visitor: Visitor = { contract: REFERENCE_CONTRACT, secret: '' };
    await run(0, async () => {
      await run.funded();
      // Read after the wait: an earlier payment, here or in another tab, may have opened the account meanwhile.
      visitor = loadVisitor()!;
      return { detail: short(Keypair.fromSecret(visitor.secret).publicKey(), 8, 8) };
    });
    // The shop's key is funded meanwhile; if that fails here, Subscribe does it.
    fundedShop().catch(() => undefined);
    const key = Keypair.fromSecret(visitor.secret);
    const berth = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: key,
      maxFee: MOST_FEE,
    });

    let id = visitor.id ? BigInt(visitor.id) : undefined;
    await run(1, async () => {
      let hash: string | undefined;
      if (id === undefined) {
        // The ledger is asked first: an account opened just before a reload, or one whose
        // outcome was never read, is found here and not opened a second time.
        const mine = await berth.accountsOf(key.publicKey());
        if (mine.length > 0) {
          id = mine.reduce((a, b) => (a > b ? a : b));
        } else {
          const opened = await berth.openAccount();
          id = opened.value;
          hash = opened.hash;
        }
        visitor = { ...(loadVisitor() ?? visitor), id: id.toString() };
        saveVisitor(visitor);
      }
      return {
        detail: `account ${id}, address ${short(depositAddress(REFERENCE_CONTRACT, id), 8, 8)}`,
        hash,
      };
    });

    const drop = berth.dropAddress(id!);
    // The contract opens one account per ledger, so the shop's is opened only now, while the
    // transfer and the collection run under the visitor's key.
    readyShop().catch(() => undefined);
    await run(2, async () => {
      // Money that already waits there (a transfer whose outcome was not read, or a collect that
      // failed) is not sent again.
      // A read that fails is not an answer of nothing: the step stops, and Go on asks again.
      const waiting = await tokenBalance(NETWORK, XLM, drop);
      if (waiting >= AMOUNT) {
        return {
          detail: `${money(waiting, XLM)} already waits at ${short(drop, 8, 8)}; nothing more is sent`,
        };
      }
      const hash = await payToAddress({
        network: NETWORK,
        signer: key,
        token: XLM,
        to: drop,
        amount: AMOUNT,
        maxFee: MOST_FEE,
      });
      return { detail: `to ${short(drop, 8, 8)}`, hash };
    });

    await run(3, async () => {
      const collected = await berth.collect(id!, XLM);
      show({ credited: { id: id!, balance: await berth.balance(id!, XLM) } });
      return {
        detail: `no attester, no trust: ${money(collected.value, XLM)} credited`,
        hash: collected.hash,
      };
    });
  });
}

/** The shared demo accounts, when they belong to the contract this page shows. */
const shared = SHARED_DEMO.contract === REFERENCE_CONTRACT ? SHARED_DEMO : undefined;

const SHARED_PLAN = [
  'A key made in this browser, funded by the testnet faucet',
  '5 XLM sent to the drop address of the shared demo account: one plain transfer',
  'Collected: the contract credits exactly what arrived',
  'The demo shop charges 0.2 XLM under a standing limit of 1 XLM a minute, with no signature of the payer',
  'The shop tries to take 1.2 XLM, more than the limit of a minute',
];
/** What one press takes, and what the second try asks for: more than a whole minute's limit, so it is refused in any minute. */
const SHARED_PRICE = toUnits('0.2');
const SHARED_OVER = toUnits('1.2');

/** The run on the shared accounts; kept outside the component like the payment. */
const MERCHANT_PLAN = [
  'A plan is made with you as its merchant: 1 XLM every ten minutes, written in a contract',
  'A subscriber with a key of their own agrees to at most 3 XLM every ten minutes',
  'The plan bills 1 XLM; the transaction asks for nobody’s signature',
  'You, the merchant, try to charge 2 XLM more with your own key',
  'You try to bill a second time in the same ten minutes',
  'You try to take the 1 XLM out while it can still be undone',
];
const SUBSCRIBER_PLAN = [
  'The subscriber pauses for five minutes: nothing can be billed until then',
  'The subscriber undoes the charge instead, with their own key',
  'The subscription is over; you take out only what was yours',
];
const PLAN_PRICE = toUnits('1');
/** What the merchant puts in so that a charge can be given back whole though Berth kept its fee. */
const PLAN_FLOAT = toUnits('0.1');
/** Being the merchant of a plan; kept outside the component like the payment. */
interface PlanRun extends Payment {
  /** The plan, its subscriber and the subscription, once the first run is through. */
  standing?: { plan: string; account: bigint; subscriber: string; payer: bigint; number: number };
  /** The subscriber undid the charge: the whole way is done. */
  left?: boolean;
}
let planning: PlanRun = { steps: null, busy: false, problem: null };
function showPlanning(next: Partial<PlanRun>): void {
  planning = { ...planning, ...next };
  for (const tell of watchers) tell();
}
/** What a step shows when the plan, or Berth, refused what the merchant tried. */
function refusedByPlan(error: unknown, why: string): Partial<Step> {
  if (error instanceof FixedPlanError) return { detail: `refused by the plan (${error.reason}): ${why}` };
  if (error instanceof WrongSignerError) {
    return { detail: `refused before it was sent: ${why}` };
  }
  if (error instanceof TransactionFailedError) {
    return { detail: `sent, and refused by the ledger: ${why}`, hash: error.hash };
  }
  throw error;
}

/**
 * The visitor as the merchant of a plan they cannot break: the test key of
 * this browser makes a plan, a subscriber with another key agrees to a
 * limit, the plan bills its price, and then the merchant's own key is used
 * for everything a merchant might try beyond the plan.
 */
async function runPlan(): Promise<void> {
  if (anyBusy()) return;
  showPlanning({ standing: undefined, left: false });
  await inSteps(MERCHANT_PLAN, showPlanning, async (run) => {
    await run.funded();
    const merchant = Keypair.fromSecret(loadVisitor()!.secret);
    const subscriber = Keypair.random();
    const read = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK });
    const asMerchant = read.as(merchant);
    const asSubscriber = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: subscriber,
      maxFee: MOST_FEE,
    });
    let plan = '';
    let account = 0n;
    let payer = 0n;
    let number = 0;
    await run(0, async () => {
      const made = await deployFixedPlan({
        network: NETWORK,
        payer: merchant,
        wasmHash: PLAN_CODE,
        salt: crypto.getRandomValues(new Uint8Array(32)),
        berth: REFERENCE_CONTRACT,
        token: XLM,
        merchant: merchant.publicKey(),
        price: PLAN_PRICE,
        periodSeconds: 600,
        undoSeconds: 600,
        noticeSeconds: 600,
        maxPauseSeconds: 600,
      });
      plan = made.plan;
      account = (await fixedPlanTerms(NETWORK, plan)).account;
      const owner = (await read.account(account))?.owner;
      if (owner !== plan) throw new Error('the merchant account is not owned by the plan');
      // Berth keeps its fee from a charge; this lets the plan give the whole price back.
      await asMerchant.deposit(account, XLM, PLAN_FLOAT);
      return {
        detail: `plan ${short(plan)} opened merchant account ${account} for itself: its owner is the plan, not your key. You put 0.1 XLM of your own in`,
        hash: made.hash,
      };
    });
    await run(1, async () => {
      await fundWithFriendbot(NETWORK, subscriber.publicKey());
      payer = (await asSubscriber.openAccount()).value;
      await asSubscriber.deposit(payer, XLM, toUnits('5'));
      const agreed = await asSubscriber.subscribe({
        payer,
        merchant: account,
        token: XLM,
        limit: toUnits('3'),
        periodSeconds: 600,
      });
      number = agreed.value;
      return {
        detail: `account ${payer} holds 5 XLM and signed subscription ${payer}/${number} for the plan’s account`,
        hash: agreed.hash,
      };
    });
    await run(2, async () => {
      const billed = await billFixedPlan({
        network: NETWORK,
        plan,
        payer: merchant,
        subscriber: payer,
        number,
      });
      return {
        detail: `${money(billed.amount, XLM)} moved from account ${payer} to the plan’s account; your key only paid the fee`,
        hash: billed.hash,
      };
    });
    await run(3, async () => {
      try {
        await asMerchant.charge(payer, number, toUnits('2'));
      } catch (error) {
        return refusedByPlan(
          error,
          'the subscriber’s limit would allow 2 XLM more, but only the plan can charge and it charges its price',
        );
      }
      throw new Error('the merchant’s own charge went through');
    });
    await run(4, async () => {
      try {
        await billFixedPlan({ network: NETWORK, plan, payer: merchant, subscriber: payer, number });
      } catch (error) {
        return refusedByPlan(error, 'one charge a period, whoever asks');
      }
      throw new Error('a second bill in the same period went through');
    });
    await run(5, async () => {
      try {
        await payOutFixedPlan({
          network: NETWORK,
          plan,
          payer: merchant,
          merchant,
          to: merchant.publicKey(),
          amount: PLAN_PRICE,
        });
      } catch (error) {
        return refusedByPlan(error, 'for ten minutes the subscriber can take it back, so it stays');
      }
      throw new Error('the charge left while it could still be undone');
    });
    showPlanning({ standing: { plan, account, subscriber: subscriber.secret(), payer, number } });
  });
}

/** The subscriber's side of the same plan: a pause, then the charge taken back whole. */
async function endPlan(): Promise<void> {
  const standing = planning.standing;
  if (anyBusy() || !standing) return;
  await inSteps(SUBSCRIBER_PLAN, showPlanning, async (run) => {
    const { plan, account, payer, number } = standing;
    const merchant = Keypair.fromSecret(loadVisitor()!.secret);
    const subscriber = Keypair.fromSecret(standing.subscriber);
    const read = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK });
    await run(0, async () => {
      const until = Math.floor(Date.now() / 1000) + 300;
      const paused = await pauseFixedPlan({
        network: NETWORK,
        plan,
        payer: subscriber,
        subscriber: payer,
        number,
        until,
        signer: subscriber,
      });
      const due = await fixedPlanDue(NETWORK, plan, payer, number);
      if (due < until) throw new Error('the pause did not move the next charge');
      return {
        detail: `the plan will bill nothing before ${new Date(due * 1000).toLocaleTimeString()}; the merchant has no say in it`,
        hash: paused.hash,
      };
    });
    await run(1, async () => {
      const undone = await undoFixedPlanBill({
        network: NETWORK,
        plan,
        payer: subscriber,
        subscriber: payer,
        number,
        signer: subscriber,
      });
      const balance = await read.balance(payer, XLM);
      if (balance !== toUnits('5')) throw new Error('the charge did not come back whole');
      return {
        detail: `${money(undone.amount, XLM)} came back: account ${payer} holds 5 XLM again, all of it, though Berth kept a fee from the charge`,
        hash: undone.hash,
      };
    });
    await run(2, async () => {
      const active = (await read.subscription(payer, number))?.active;
      if (active !== false) throw new Error('the subscription still stands');
      const left = await read.balance(account, XLM);
      const out = await payOutFixedPlan({
        network: NETWORK,
        plan,
        payer: merchant,
        merchant,
        to: merchant.publicKey(),
        amount: left,
      });
      return {
        detail: `subscription ${payer}/${number} is ended; ${money(left, XLM)} of your own 0.1 XLM left the plan’s account for your key. The rest paid Berth’s fee on the charge you gave back`,
        hash: out.hash,
      };
    });
    showPlanning({ standing: undefined, left: true });
  });
}

let sharing: Payment = { steps: null, busy: false, problem: null };
function showSharing(next: Partial<Payment>): void {
  sharing = { ...sharing, ...next };
  for (const tell of watchers) tell();
}

/**
 * What the network asks right now for opening an account, which is the
 * first thing a new visitor's payment does. It is read by preparing the
 * call under a limit of nothing, so the call is priced and never sent.
 */
let openingCosts: bigint | undefined;
let asking: Promise<void> | undefined;
function askOpeningCost(): Promise<void> {
  asking ??= (async () => {
    await fundedVisitor();
    const visitor = loadVisitor()!;
    if (visitor.id) return;
    const berth = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: Keypair.fromSecret(visitor.secret),
      maxFee: 1n,
    });
    try {
      await berth.openAccount();
    } catch (error) {
      if (!(error instanceof FeeTooHighError)) throw error;
      openingCosts = error.fee;
      for (const tell of watchers) tell();
    }
  })();
  asking.catch(() => (asking = undefined));
  // The price moves by the hour, so an answer is good for a minute.
  const mine = asking;
  void mine.then(
    () => setTimeout(() => asking === mine && (asking = undefined), 60_000),
    () => undefined,
  );
  return asking;
}

/**
 * The payment and the charge on accounts that already exist: the visitor's
 * key pays 5 XLM into the shared demo account through its drop address, and
 * the demo shop charges the standing subscription once and is refused a
 * second time. Nothing is opened, so each step costs the network's floor.
 */
async function runShared(): Promise<void> {
  if (anyBusy() || !shared) return;
  await inSteps(SHARED_PLAN, showSharing, async (run) => {
    let key = Keypair.random();
    await run(0, async () => {
      await run.funded();
      key = Keypair.fromSecret(loadVisitor()!.secret);
      return { detail: short(key.publicKey(), 8, 8) };
    });
    const berth = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: key,
      maxFee: MOST_FEE,
    });
    const drop = berth.dropAddress(shared.payer);
    await run(1, async () => {
      const hash = await payToAddress({
        network: NETWORK,
        signer: key,
        token: XLM,
        to: drop,
        amount: AMOUNT,
        maxFee: MOST_FEE,
      });
      return { detail: `to ${short(drop, 8, 8)}, the drop address of account ${shared.payer}`, hash };
    });
    await run(2, async () => {
      try {
        const collected = await berth.collect(shared.payer, XLM);
        return {
          detail: `no attester, no trust: ${money(collected.value, XLM)} credited to account ${shared.payer}`,
          hash: collected.hash,
        };
      } catch (error) {
        // Anyone may collect, so another visitor's run can have brought this transfer in already.
        // Only that is passed over; any other refusal stops the run.
        if (error instanceof BerthError && error.errorName === 'NothingToCollect') {
          return { detail: 'another visitor’s run collected it a moment ago' };
        }
        throw error;
      }
    });
    const asShop = berth.as(Keypair.fromSecret(shared.shopSecret));
    await run(3, async () => {
      // Each press is a charge of its own: five fit inside the limit of a minute.
      try {
        const charged = await asShop.charge(shared.payer, shared.subscription, SHARED_PRICE);
        return {
          detail: `${money(SHARED_PRICE, XLM)} moved from account ${shared.payer} to the shop’s, account ${shared.shop}`,
          hash: charged.hash,
        };
      } catch (error) {
        if (error instanceof BerthError && error.errorName === 'LimitExceeded') {
          return {
            state: 'skipped',
            detail:
              'not charged: visitors have already taken the whole 1 XLM this minute allows, so the contract refused this one too (LimitExceeded). Press again in a minute',
          };
        }
        throw error;
      }
    });
    await run(4, async () => {
      try {
        const taken = await asShop.charge(shared.payer, shared.subscription, SHARED_OVER);
        return { detail: 'the contract let this through, which it should not have', hash: taken.hash };
      } catch (error) {
        return refusedOverLimit(error);
      }
    });
  });
}

/** What the subscription on the landing page costs per period, and the period: 1 XLM a day. */
const PRICE = toUnits('1');
const PERIOD = 86_400;

const SUBSCRIPTION_PLAN = [
  'A second key made here plays the shop, with an account of its own',
  'You agree to at most 1 XLM a day: one signature of your key',
  'The shop charges 1 XLM, with no signature of yours',
  'The shop tries to take 1 XLM more the same day',
  'You end the subscription',
];

interface Shop {
  key: Keypair;
  id: bigint;
  /** The transaction that opened its account, until a run has shown it. */
  opened?: string;
}

/**
 * The shop of the subscription: a second key made here, funded by the
 * faucet, with an account of its own on the live contract. A payment starts
 * this alongside its own steps, the faucet at once and the account after
 * the visitor's own, so that it is there when the visitor presses Subscribe. Whatever
 * is already kept or on the ledger is used; two tabs make one shop.
 */
let shopFunding: Promise<void> | undefined;
/** The shop's key, made and funded by the faucet; nothing is sent to the contract. */
function fundedShop(): Promise<void> {
  shopFunding ??= oneTabAtATime('berth.visitor.shop.key', async () => {
    await fundedVisitor();
    const shop = loadVisitor()?.shop ?? { secret: Keypair.random().secret() };
    saveVisitor({ ...loadVisitor()!, shop });
    if (!shop.funded) {
      await fundWithFriendbot(NETWORK, Keypair.fromSecret(shop.secret).publicKey());
      saveVisitor({ ...loadVisitor()!, shop: { ...(loadVisitor()?.shop ?? shop), funded: true } });
    }
  });
  shopFunding.catch(() => (shopFunding = undefined));
  return shopFunding;
}

let shopping: Promise<Shop> | undefined;
function readyShop(): Promise<Shop> {
  shopping ??= oneTabAtATime('berth.visitor.shop', async () => {
    await fundedShop();
    const shop = loadVisitor()!.shop!;
    const key = Keypair.fromSecret(shop.secret);
    if (shop.id) return { key, id: BigInt(shop.id) };
    const berth = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: key,
      maxFee: MOST_FEE,
    });
    // The ledger is asked first, as for the visitor's own account.
    const theirs = await berth.accountsOf(key.publicKey());
    let opened: string | undefined;
    let id: bigint;
    if (theirs.length > 0) {
      id = theirs.reduce((a, b) => (a > b ? a : b));
    } else {
      const sent = await berth.openAccount();
      id = sent.value;
      opened = sent.hash;
    }
    saveVisitor({ ...loadVisitor()!, shop: { ...(loadVisitor()?.shop ?? shop), id: id.toString() } });
    return { key, id, opened };
  });
  // A failed attempt is not kept: the next call starts again from what is on the ledger.
  shopping.catch(() => (shopping = undefined));
  return shopping;
}

/** The subscription under way; kept outside the component like the payment. */
let subscribing: Payment = { steps: null, busy: false, problem: null };
function showSubscribing(next: Partial<Payment>): void {
  subscribing = { ...subscribing, ...next };
  for (const tell of watchers) tell();
}

/** What the subscriber lets the shop take a day when the money stays in the wallet, and what the shop asks beyond it. */
const WALLET_LIMIT = toUnits('2');
const WALLET_OVER = toUnits('1');
const WALLET_PLAN = [
  'Your test wallet opens an account on the live contract and pays nothing in',
  'It signs a limit for a demo shop: at most 2 XLM a day',
  'It names itself to the purse contract as the wallet behind that account',
  'It lets the purse take up to 2 XLM: an ordinary token allowance',
  'The shop charges 2 XLM; the money leaves the wallet in that same transaction',
  'The shop tries to take 1 XLM more the same day',
];
/** The run that is paid from the wallet; kept outside the component like the payment. */
interface PurseRun extends Payment {
  /** The whole way went through: the charge was paid from the wallet and the second was refused. */
  shown?: boolean;
}
let pursing: PurseRun = { steps: null, busy: false, problem: null };
function showPursing(next: Partial<PurseRun>): void {
  pursing = { ...pursing, ...next };
  for (const tell of watchers) tell();
}

/**
 * A subscription with nothing paid in ahead. The visitor's key opens an
 * account that stays empty, signs a limit for the shop, and gives the purse
 * contract an allowance on the wallet. When the shop charges, the purse
 * moves the amount from the wallet into the account and Berth charges it,
 * in one transaction; a charge above the limit moves nothing. What is
 * already on the ledger is used, so a second press opens nothing twice.
 */
async function runPurse(): Promise<void> {
  if (anyBusy()) return;
  showPursing({ shown: false });
  await inSteps(WALLET_PLAN, showPursing, async (run) => {
    await run.funded();
    const key = Keypair.fromSecret(loadVisitor()!.secret);
    const wallet = key.publicKey();
    const berth = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: key,
      maxFee: MOST_FEE,
    });
    // The shop is another key, so its faucet and its account go on beside the first step.
    readyShop().catch(() => undefined);

    let id = 0n;
    await run(0, async () => {
      const opened = await walletPaidAccount(berth);
      id = opened.id;
      const hash = opened.hash;
      const [held, inWallet] = await Promise.all([
        berth.balance(id, XLM),
        tokenBalance(NETWORK, XLM, wallet),
      ]);
      return {
        detail: `account ${id} holds ${money(held, XLM)} in the contract; the wallet ${short(wallet, 6, 6)} holds ${money(inWallet, XLM)}`,
        hash,
      };
    });

    let shopId = 0n;
    let shopKey = Keypair.random();
    let number = 0;
    await run(1, async () => {
      const shop = await readyShop();
      shopKey = shop.key;
      shopId = shop.id;
      // One that still has the whole day's limit left is used; a second is not signed.
      const standing = (await berth.subscriptions(id)).filter(
        (found) =>
          found.subscription.active &&
          found.subscription.merchant === shopId &&
          found.subscription.token === XLM &&
          found.subscription.limit === WALLET_LIMIT &&
          found.subscription.period === BigInt(PERIOD),
      );
      for (const found of standing.reverse()) {
        if ((await purseRoom(NETWORK, REFERENCE_PURSE, id, found.number)) >= WALLET_LIMIT) {
          number = found.number;
          return {
            detail: `subscription ${id}/${number} to the shop, account ${shopId}, already stands on the ledger`,
          };
        }
      }
      const agreed = await berth.subscribe({
        payer: id,
        merchant: shopId,
        token: XLM,
        limit: WALLET_LIMIT,
        periodSeconds: PERIOD,
      });
      number = agreed.value;
      return {
        detail: `subscription ${id}/${number} to the shop, account ${shopId}, a second key made here`,
        hash: agreed.hash,
      };
    });

    await run(2, async () => {
      if ((await purseWalletOf(NETWORK, REFERENCE_PURSE, id)) === wallet) {
        return { detail: `the purse ${short(REFERENCE_PURSE)} already names this wallet for account ${id}` };
      }
      const enrolled = await enrollPurse({
        network: NETWORK,
        purse: REFERENCE_PURSE,
        payer: key,
        account: id,
        wallet: key,
      });
      return {
        detail: `the purse ${short(REFERENCE_PURSE)} now pays account ${id} from this wallet and no other. This alone moves nothing`,
        hash: enrolled.hash,
      };
    });

    await run(3, async () => {
      const allowed = await approvePurse({
        network: NETWORK,
        wallet: key,
        purse: REFERENCE_PURSE,
        token: XLM,
        amount: WALLET_LIMIT,
      });
      return {
        detail: `2 XLM until ledger ${allowed.until}. The purse takes only what a charge inside the signed limit needs, and pays it into your own account`,
        hash: allowed.hash,
      };
    });

    let left = 0n;
    await run(4, async () => {
      const before = await tokenBalance(NETWORK, XLM, wallet);
      const charged = await chargeFromWallet({
        network: NETWORK,
        purse: REFERENCE_PURSE,
        merchant: shopKey,
        subscriber: id,
        number,
        amount: WALLET_LIMIT,
      });
      const read = () => Promise.all([tokenBalance(NETWORK, XLM, wallet), berth.balance(id, XLM)]);
      let [after, held] = await read();
      // The server may answer from a ledger before the one that took the charge: read again before judging.
      for (let tries = 0; tries < 6 && before - after !== charged.moved; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        [after, held] = await read();
      }
      left = after;
      if (before - after !== charged.moved) {
        throw new Error(
          `the wallet held ${money(before, XLM)} and now holds ${money(after, XLM)}, which is not the ${money(charged.moved, XLM)} the purse reported`,
        );
      }
      return {
        detail: `signed by the shop alone. The wallet held ${money(before, XLM)} and holds ${money(after, XLM)}: ${money(charged.moved, XLM)} left it. Account ${id} holds ${money(held, XLM)} in the contract, as before`,
        hash: charged.hash,
      };
    });

    await run(5, async () => {
      try {
        await chargeFromWallet({
          network: NETWORK,
          purse: REFERENCE_PURSE,
          merchant: shopKey,
          subscriber: id,
          number,
          amount: WALLET_OVER,
        });
      } catch (error) {
        if (!(error instanceof PurseError) || error.reason !== 'AboveLimit') throw error;
        const now = await tokenBalance(NETWORK, XLM, wallet);
        if (now !== left) throw new Error('the wallet changed though the charge was refused');
        return {
          detail: `refused by the purse (AboveLimit): nothing was sent, and the wallet still holds ${money(now, XLM)}`,
        };
      }
      throw new Error('a charge above the limit went through');
    });
    showPursing({ shown: true });
  });
}

/**
 * A subscription on the live contract, from the visitor's account to a shop
 * that is a second key of this browser: agreed to once, charged by the shop
 * alone, a charge above the limit refused by the contract, and ended by the
 * visitor. Every step first reads what is already on the ledger, so a
 * reload or a second press goes on and does nothing twice.
 */
async function subscribe(): Promise<void> {
  if (anyBusy()) return;
  await inSteps(SUBSCRIPTION_PLAN, showSubscribing, async (run) => {
    await run.funded();
    const visitor = loadVisitor()!;
    if (!visitor.id) throw new Error('make the payment first: the subscription is paid from your account');
    const id = BigInt(visitor.id);
    const key = Keypair.fromSecret(visitor.secret);
    const berth = new Berth({
      contractId: REFERENCE_CONTRACT,
      network: NETWORK,
      signer: key,
      maxFee: MOST_FEE,
    });

    let shopId: bigint | undefined;
    let shopKey = Keypair.random();
    await run(0, async () => {
      const shop = await readyShop();
      shopKey = shop.key;
      shopId = shop.id;
      const hash = shop.opened;
      shop.opened = undefined;
      return { detail: `the shop is account ${shopId}, key ${short(shopKey.publicKey(), 6, 6)}`, hash };
    });
    const asShop = berth.as(shopKey);

    let number = 0;
    await run(1, async () => {
      // One that is already agreed to and still runs is used; a second is not signed.
      const running = (await berth.subscriptions(id)).filter(
        (found) =>
          found.subscription.active &&
          found.subscription.merchant === shopId &&
          found.subscription.token === XLM &&
          found.subscription.limit === PRICE &&
          found.subscription.period === BigInt(PERIOD),
      );
      if (running.length > 0) {
        number = running[running.length - 1]!.number;
        return { detail: `subscription ${id}/${number} already stands on the ledger` };
      }
      const agreed = await berth.subscribe({
        payer: id,
        merchant: shopId!,
        token: XLM,
        limit: PRICE,
        periodSeconds: PERIOD,
      });
      number = agreed.value;
      return {
        detail: `subscription ${id}/${number}: the limit is on the ledger, not with the shop`,
        hash: agreed.hash,
      };
    });

    await run(2, async () => {
      const billed = await asShop.bill(id, number, PRICE);
      return billed.charged > 0n
        ? { detail: `${money(billed.charged, XLM)} moved from your account to the shop’s`, hash: billed.hash }
        : alreadyCharged(billed.before.state, 'today is already charged; nothing more was taken');
    });

    await run(3, async () => {
      try {
        const taken = await asShop.charge(id, number, PRICE);
        // Only a subscription kept from an earlier run can see a day end between the two charges.
        return { detail: 'a new day had begun, so this charge was inside the limit', hash: taken.hash };
      } catch (error) {
        return refusedOverLimit(error);
      }
    });

    await run(4, async () => {
      const ended = await berth.cancelSubscription(id, number);
      show({ credited: { id, balance: await berth.balance(id, XLM) } });
      return { detail: 'nothing more can be charged under it', hash: ended.hash };
    });
  });
}

/**
 * The live contract on the landing page: what it holds right now, and a
 * payment into it that the visitor makes on the spot. There is no server of
 * ours behind either; the page talks to the public RPC and the faucet.
 */
export function Live(props: { sandbox?: ReactNode; sandboxOpen?: boolean }) {
  const [facts, setFacts] = useState<Facts | null>(null);
  const [unread, setUnread] = useState(false);
  const [{ steps, busy, problem, tooDear }, setPayment] = useState(payment);
  const [sub, setSub] = useState(subscribing);
  const [share, setShare] = useState(sharing);
  const [usdc, setUsdc] = useState(stablecoin);
  const [pk, setPk] = useState(passkeying);
  const [plan, setPlan] = useState(planning);
  const [purse, setPurse] = useState(pursing);
  const [told, setTold] = useState(telling);
  const [prompting, setPrompting] = useState(false);
  const [cost, setCost] = useState(openingCosts);
  // Which of the things under “Try more” are open: none on a first visit, and one whose run is on the page.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    const shown: [string, boolean][] = [
      ['usdc', stablecoin.steps !== null],
      ['plan', planning.steps !== null],
      ['purse', pursing.steps !== null],
      ['passkey', passkeying.steps !== null],
      ['own', payment.steps !== null || subscribing.steps !== null],
      ['shared', sharing.steps !== null],
    ];
    return new Set(shown.filter(([, on]) => on).map(([id]) => id));
  });
  const [mine, setMine] = useState<{ id: bigint; balance: bigint } | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await readFacts();
      if (!alive.current) return;
      setFacts(next);
      setUnread(false);
    } catch {
      if (alive.current) setUnread(true);
    }
    const visitor = loadVisitor();
    if (visitor?.id) {
      try {
        const id = BigInt(visitor.id);
        const balance = await new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK }).balance(
          id,
          XLM,
        );
        if (alive.current) setMine({ id, balance });
      } catch {
        // Shown again at the next read.
      }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    fundedVisitor().catch(() => undefined);
    askOpeningCost().catch(() => undefined);
    const timer = setInterval(() => {
      void refresh();
      askOpeningCost().catch(() => undefined);
    }, 10_000);
    let wasBusy = anyBusy();
    const tell = () => {
      setPayment(payment);
      setSub(subscribing);
      setShare(sharing);
      setUsdc(stablecoin);
      setPk(passkeying);
      setPlan(planning);
      setPurse(pursing);
      setTold(telling);
      setPrompting(passkeyPrompt !== undefined);
      setCost(openingCosts);
      if (payment.credited) {
        // Shown once: a later read of the ledger is newer than this.
        setMine(payment.credited);
        payment = { ...payment, credited: undefined };
      }
      // A payment that just ended changed the figures.
      const nowBusy = anyBusy();
      if (wasBusy && !nowBusy) void refresh();
      wasBusy = nowBusy;
    };
    watchers.add(tell);
    tell();
    if (SHARED_DEMO.contract === REFERENCE_CONTRACT) void recallPasskey().catch(() => undefined);
    return () => {
      alive.current = false;
      clearInterval(timer);
      watchers.delete(tell);
    };
  }, [refresh]);

  const address = mine ? depositAddress(REFERENCE_CONTRACT, mine.id) : undefined;
  const balanced = facts ? facts.held >= facts.owed : undefined;

  const anyOn =
    busy || sub.busy || share.busy || usdc.busy || pk.busy || plan.busy || purse.busy || told.busy;

  // A run stopped because a step cost more than the page lets one cost, or opening an account does
  // right now: the shared demo accounts, which open nothing, are then shown without being asked for.
  const dear =
    tooDear === true ||
    sub.tooDear === true ||
    told.tooDear === true ||
    purse.tooDear === true ||
    (!mine && cost !== undefined && cost > MOST_FEE);
  const opened = (id: string) =>
    open.has(id) || (id === 'shared' && dear) || (id === 'sandbox' && props.sandboxOpen === true);
  // The fold with the further demos is open when asked for, and whenever one of the demos in it is.
  const isOpen = (id: string) => opened(id) || (id === 'rest' && REST.some(opened));
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (id === 'rest' && isOpen('rest')) {
        // Closing the fold closes the demos in it, or it would stay open for them.
        for (const one of ['rest', ...REST]) next.delete(one);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const item = (id: string, title: string, text: string, time: string, body: ReactNode) => (
    <TryItem id={id} title={title} text={text} time={time} open={isOpen(id)} onToggle={() => toggle(id)}>
      {body}
    </TryItem>
  );

  return (
    <section className="live-now" aria-label="The live contract">
      {story && (
        <article className="live-card live-try live-story" data-live-story>
          <header>
            <span className="eyebrow">One subscription, start to refund</span>
            <Chip tone="info">about 50 seconds</Chip>
          </header>
          {!told.steps && (
            <>
              <p className="live-pitch">
                Subscribe to a plan of {STORY_PRICE} every {STORY_EVERY}, be charged once, see a second charge
                refused, then cancel and get the unused part back.
              </p>
              <p className="hint">
                Five steps on Stellar testnet. Four send real transactions and link to them; one is a charge
                the plan refuses, which sends nothing. No wallet, no sign-up, test money only. About 50
                seconds on a first visit, which waits for the testnet faucet and opens an account, and about
                15 after.
              </p>
            </>
          )}
          {told.steps && <StepList steps={told.steps} />}
          {told.back && !told.busy && !told.problem && (
            <p data-story-result>
              You paid <strong>{money(story.price - told.back.refund, XLM)}</strong> for the time you used and
              got <strong>{money(told.back.refund, XLM)}</strong> back, without asking the merchant.{' '}
              {told.record && <PlanRecord record={told.record} />}{' '}
              <a className="link" href="#/mine" data-story-mine>
                See this wallet’s subscriptions, with the one you just cancelled
              </a>
            </p>
          )}
          {told.problem === ELSEWHERE ? (
            <p className="error">{told.problem}</p>
          ) : (
            told.problem && (
              <p className="error">
                That did not go through: {told.problem} Press the button to run it again; a subscription left
                open by this run can be ended on{' '}
                <a className="link" href="#/mine">
                  your subscriptions
                </a>
                .
              </p>
            )
          )}
          <div className="hero-cta">
            <button
              type="button"
              className="btn btn-primary"
              disabled={anyOn}
              aria-busy={told.busy}
              data-testid="live-story"
              data-action="hero-charge"
              onClick={() => void runStory()}
            >
              {told.busy && <span className="spinner" aria-hidden />}
              {told.steps && !told.busy ? 'Run it again' : 'Subscribe, be charged, cancel, get the rest back'}
            </button>
          </div>
          {shared && !mine && cost !== undefined && cost > DEAR && !anyOn && (
            <p
              className={cost > MOST_FEE ? 'hint fee-note-high' : 'hint'}
              data-opening-cost={cost.toString()}
            >
              Testnet asks {money(cost, XLM)} to open an account right now; it is a fraction of an XLM when
              the network’s price for storage is normal.{' '}
              {cost > MOST_FEE ? (
                <>
                  That is more than this page lets one step cost, so a first run would stop there.{' '}
                  <button
                    type="button"
                    className="link"
                    data-action="live-use-shared"
                    onClick={() =>
                      document
                        .querySelector('[data-try="shared"]')
                        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                    }
                  >
                    The shared demo accounts open nothing and still work
                  </button>
                  .
                </>
              ) : (
                'The test key made here can pay it.'
              )}
            </p>
          )}
          <How>
            The plan is a contract that owns the merchant’s account, so no key of the merchant can charge it
            another way. Every charge is set aside and earned by time: the merchant can take out only what the
            time that has passed has earned, so a refund never waits on the merchant. A first visit takes
            about 50 seconds, because the page opens an account for your test wallet; later runs take about
            15.
          </How>
        </article>
      )}

      <h2 className="section-title" id="try-more">
        Try more
      </h2>
      <div className="try-list" data-try-more>
        {item(
          'plan',
          'Be the merchant of a plan',
          'You make a plan, and your own merchant key is refused three times.',
          '80 seconds',
          <article className="live-card live-try live-shared" data-live-plan>
            {!plan.steps && (
              <p>
                You are the merchant: your test key makes a plan of 1 XLM every ten minutes, a subscriber is
                billed, and then your key tries to charge more, to charge twice and to take the money out
                early.
              </p>
            )}
            {plan.steps && <StepList steps={plan.steps} />}
            {plan.standing && !plan.busy && !plan.problem && (
              <p>
                Three refusals, all from the plan: the subscriber’s own limit, 3 XLM every ten minutes, would
                have allowed more. Now take the other side.
              </p>
            )}
            {plan.left && !plan.busy && (
              <p>
                The subscriber paused and then took the last charge back in full, with no one’s leave. The
                merchant lost only the fee on a charge it did not keep.
              </p>
            )}
            {plan.problem === ELSEWHERE ? (
              <p className="error">{plan.problem}</p>
            ) : (
              plan.problem && (
                <p className="error">
                  That did not go through: {plan.problem} Press the button to start again.
                </p>
              )
            )}
            <div className="hero-cta">
              {plan.standing && !plan.problem ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={anyOn}
                  aria-busy={plan.busy}
                  data-testid="live-plan-end"
                  onClick={() => void endPlan()}
                >
                  {plan.busy && <span className="spinner" aria-hidden />}
                  Now be the subscriber: pause, then undo the charge
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={anyOn}
                  aria-busy={plan.busy}
                  data-testid="live-plan"
                  onClick={() => void runPlan()}
                >
                  {plan.busy && <span className="spinner" aria-hidden />}
                  {plan.problem && plan.problem !== ELSEWHERE
                    ? 'Start again'
                    : plan.left
                      ? 'Be the merchant once more'
                      : 'Be the merchant and try to overcharge'}
                </button>
              )}
            </div>
            <p className="hint">
              With a wallet of your own instead of a test key:{' '}
              <a className="link" href="#/merchant" data-plan-merchant>
                make a plan, share its link and get paid, in three steps
              </a>
              .
            </p>
            <How>
              A subscriber’s limit says how much a merchant can take. A plan says what the merchant will take,
              and the merchant cannot break it: the plan is a contract that opens the merchant account for
              itself, so it is the only owner that account ever has. The subscriber agrees to at most 3 XLM
              every ten minutes and is billed the price, 1 XLM.
            </How>
          </article>,
        )}
        {item(
          'purse',
          'Pay from your own wallet',
          'The money leaves the wallet at the moment of the charge; nothing is paid in ahead.',
          'a minute',
          <article className="live-card live-try live-shared" data-live-purse>
            {!purse.steps && (
              <p>
                The money stays in the wallet until the moment of the charge. Your test wallet signs a limit
                of 2 XLM a day for a demo shop; the shop charges 2 XLM, then asks for more and is refused.
              </p>
            )}
            {purse.steps && <StepList steps={purse.steps} />}
            {purse.shown && !purse.busy && !purse.problem && (
              <p>
                Nothing was paid in ahead, and the shop held no allowance: the allowance belongs to the purse,
                which moves money only for a charge inside the limit you signed.
              </p>
            )}
            {purse.problem === ELSEWHERE ? (
              <p className="error">{purse.problem}</p>
            ) : (
              purse.problem && (
                <p className="error">
                  That did not go through: {purse.problem} Press the button to go on: the page first reads
                  what is already on the ledger, so nothing is opened twice.
                </p>
              )
            )}
            <div className="hero-cta">
              <button
                type="button"
                className="btn btn-primary"
                disabled={anyOn}
                aria-busy={purse.busy}
                data-testid="live-purse"
                onClick={() => void runPurse()}
              >
                {purse.busy && <span className="spinner" aria-hidden />}
                {purse.problem && purse.problem !== ELSEWHERE
                  ? 'Go on'
                  : purse.shown
                    ? 'Be charged from the wallet once more'
                    : 'Be charged from your wallet, with nothing paid in'}
              </button>
            </div>
            <How>
              Elsewhere on this page a charge comes out of what an account holds in the contract. Here the
              account stays empty and the money stays in the wallet until the moment of the charge. The wallet
              gives a small contract, the purse, an ordinary token allowance, which expires and is renewed.
              When the shop charges, the purse moves the amount from the wallet into your account and the
              contract charges it, in one transaction.
            </How>
          </article>,
        )}
        {SHARED_DEMO.contract === REFERENCE_CONTRACT &&
          item(
            'passkey',
            'Subscribe with a passkey, no wallet',
            'A passkey of this device owns the account: no wallet and no seed phrase.',
            'a minute',
            <article className="live-card live-try live-shared" data-live-passkey>
              {!pk.steps && !pk.standing && (
                <p>
                  For a subscriber with no wallet and no seed phrase: your device makes a passkey, which opens
                  an account, agrees that a demo shop takes at most 2 XLM a minute, and is charged 1 XLM. The
                  device asks you three times.
                </p>
              )}
              {pk.steps && <StepList steps={pk.steps} />}
              {prompting && (
                <p className="hint" role="status" data-passkey-waiting>
                  Waiting for this device to show its passkey prompt and for your answer. If no prompt
                  appears, this browser has nothing to make a passkey with; the page stops waiting after{' '}
                  {PASSKEY_WAIT / 60} minutes.{' '}
                  <button
                    type="button"
                    className="link"
                    data-action="passkey-stop"
                    onClick={() => passkeyPrompt?.stop()}
                  >
                    Stop waiting
                  </button>
                </p>
              )}
              {pk.standing && pk.charged !== undefined && !pk.busy && !pk.left && (
                <p data-passkey-standing>
                  This device’s passkey is subscribed already: account {String(pk.standing.id)}, charged{' '}
                  {money(pk.charged, XLM)} so far. Opening this page charges nothing more.
                </p>
              )}
              {pk.left && !pk.busy && (
                <p>
                  Everything the account did was signed by the passkey: it was opened, it agreed to a limit,
                  it cancelled, and it sent its money out. No wallet took part.
                </p>
              )}
              {pk.problem === ELSEWHERE ? (
                <p className="error">{pk.problem}</p>
              ) : (
                pk.problem && (
                  <p className="error">That did not go through: {pk.problem} Press the button to go on.</p>
                )
              )}
              <div className="hero-cta">
                {!passkeysHere() ? (
                  <span className="hint">This browser has no passkeys, so this run is not offered here.</span>
                ) : pk.standing && !pk.problem ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={anyOn}
                    aria-busy={pk.busy}
                    data-testid="live-passkey-end"
                    onClick={() => void endPasskey()}
                  >
                    {pk.busy && <span className="spinner" aria-hidden />}
                    Cancel and take the money out with the passkey
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={anyOn}
                    aria-busy={pk.busy}
                    data-testid="live-passkey"
                    onClick={() => void (pk.standing ? endPasskey() : runPasskey())}
                  >
                    {pk.busy && <span className="spinner" aria-hidden />}
                    {pk.problem && pk.problem !== ELSEWHERE
                      ? 'Go on'
                      : pk.left
                        ? 'Subscribe with the passkey once more'
                        : 'Subscribe with a passkey, no wallet'}
                  </button>
                )}
              </div>
              <How>
                A small contract that holds the passkey’s public key becomes the owner of a new account on the
                live contract, and checks the passkey’s signature on chain. Money reaches the account at its
                own address by a plain payment. The device asks to make the passkey, to open the account and
                to agree to the limit. The test key of this browser pays the network’s fees and can decide
                nothing.
              </How>
            </article>,
          )}
        {item(
          'mainnet',
          'On mainnet, with real XLM',
          'With your own wallet: subscribe to a tiny plan, be billed, cancel and get the unused part back.',
          MAINNET_OFFERED ? 'five signatures' : 'not available yet',
          <MainnetCard />,
        )}
        {item(
          'rest',
          'More demos',
          'A charge in test USDC, an account of your own, the shared demo accounts, a sandbox and the demo shop.',
          `${REST.length} more`,
          <div className="try-list try-rest" data-try-rest>
            {stable &&
              item(
                'usdc',
                'Charge a subscription in test USDC',
                'A shop charges 0.01 USDC under a standing limit and is refused above it.',
                '15 seconds',
                <article className="live-card live-try live-shared" data-live-usdc>
                  {!usdc.steps && (
                    <p>
                      The demo shop charges 0.01 of Circle’s test USDC, then asks for more than the limit of a
                      minute and is refused. You need no USDC and sign nothing.
                    </p>
                  )}
                  {usdc.steps && <StepList steps={usdc.steps} />}
                  {usdc.problem === ELSEWHERE ? (
                    <p className="error">{usdc.problem}</p>
                  ) : (
                    usdc.problem && (
                      <p className="error">
                        That did not go through: {usdc.problem} Press the button to run it again.
                      </p>
                    )
                  )}
                  <div className="hero-cta">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={anyOn}
                      aria-busy={usdc.busy}
                      data-testid="live-usdc"
                      onClick={() => void runStablecoin()}
                    >
                      {usdc.busy && <span className="spinner" aria-hidden />}
                      {usdc.steps && !usdc.busy ? 'Charge it once more' : 'Charge a subscription in USDC'}
                    </button>
                  </div>
                  <How>
                    Account {stable.payer.toString()} keeps test USDC in the contract and signed once that the
                    demo shop takes at most 0.05 USDC a minute. A charge comes out of that balance, not out of
                    a wallet, which is why the payer signs nothing more. The shop sends back what reached it,
                    which is the charge less Berth’s fee of 1%, so the demo balance is 0.0001 USDC lower after
                    every press.
                  </How>
                </article>,
              )}
            {item(
              'own',
              'Open an account of your own, pay in, subscribe',
              'A test key opens your account, pays 5 XLM into it, and a shop charges it under your limit.',
              '40 seconds',
              <>
                <article className="live-card live-try" data-live-pay>
                  {!steps && !mine && (
                    <p>
                      One press makes a test key, opens your own account on the live contract and pays 5 test
                      XLM into it. No wallet, no sign-up.
                    </p>
                  )}
                  {steps && <StepList steps={steps} />}
                  {mine && address && (
                    <p className="live-line">
                      Your account <strong>{mine.id.toString()}</strong> on the live contract holds{' '}
                      <strong data-testid="live-balance">{money(mine.balance, XLM)}</strong>.{' '}
                      <a className="link" href={`#/account/${address}`}>
                        Open its page
                      </a>{' '}
                      ·{' '}
                      <a className="link" href={`#/pay/${address}`}>
                        its payment page
                      </a>
                    </p>
                  )}
                  {problem === ELSEWHERE ? (
                    <p className="error">{problem}</p>
                  ) : (
                    problem && (
                      <p className="error">
                        That did not go through: {problem} Press the button to go on: the page first checks
                        what already arrived, so nothing is opened or sent twice.
                      </p>
                    )
                  )}
                  <div className="hero-cta">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={anyOn}
                      aria-busy={busy}
                      data-testid="live-pay"
                      onClick={() => void pay()}
                    >
                      {busy && <span className="spinner" aria-hidden />}
                      {problem && problem !== ELSEWHERE
                        ? 'Go on'
                        : mine
                          ? 'Pay 5 XLM more'
                          : 'Make a live payment'}
                    </button>
                  </div>
                  <How>
                    The faucet funds the key, then three real transactions follow, each with a link to the
                    explorer: the account is opened, 5 XLM go to its drop address by one plain transfer, and
                    the contract credits exactly what arrived, with no attester.
                  </How>
                </article>
                {(mine || sub.steps) && (
                  <article className="live-card live-try" data-live-subscribe>
                    <header>
                      <span className="eyebrow">Then subscribe, and be charged</span>
                      <Chip tone="info">about 15 seconds</Chip>
                    </header>
                    {!sub.steps && (
                      <p>
                        Your account agrees to pay a shop at most 1 XLM a day; the shop charges it, is refused
                        a second XLM, and you end the subscription.
                      </p>
                    )}
                    {sub.steps && <StepList steps={sub.steps} />}
                    {sub.problem === ELSEWHERE ? (
                      <p className="error">{sub.problem}</p>
                    ) : (
                      sub.problem && (
                        <p className="error">
                          That did not go through: {sub.problem} Press the button to go on: the page first
                          reads what is already on the ledger, so nothing is signed or charged twice.
                        </p>
                      )
                    )}
                    <div className="hero-cta">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={anyOn || !mine || mine.balance < PRICE}
                        aria-busy={sub.busy}
                        data-testid="live-subscribe"
                        onClick={() => void subscribe()}
                      >
                        {sub.busy && <span className="spinner" aria-hidden />}
                        {sub.problem && sub.problem !== ELSEWHERE
                          ? 'Go on'
                          : sub.steps && !sub.busy
                            ? 'Subscribe once more'
                            : 'Subscribe for 1 XLM a day'}
                      </button>
                      {mine && mine.balance < PRICE && !sub.busy && !payment.busy && (
                        <span className="hint">
                          Your account holds less than 1 XLM: make a payment first.
                        </span>
                      )}
                    </div>
                    <How>
                      The shop is a second test key made in this browser, and charges with no signature of
                      yours. The limit is kept on the ledger, where the shop cannot change it.
                    </How>
                  </article>
                )}
              </>,
            )}
            {shared &&
              item(
                'shared',
                'Use the shared demo accounts',
                'The same payment and charge on accounts that exist already, for when testnet prices new ones high.',
                '20 seconds',
                <article className="live-card live-try live-shared" data-live-shared>
                  {!share.steps && (
                    <p>
                      Your test key pays 5 XLM into a demo account every visitor shares, and the demo shop
                      charges it once and is refused a second time. Each step costs a fraction of a cent.
                    </p>
                  )}
                  {share.steps && <StepList steps={share.steps} />}
                  {share.problem === ELSEWHERE ? (
                    <p className="error">{share.problem}</p>
                  ) : (
                    share.problem && (
                      <p className="error">
                        That did not go through: {share.problem} Press the button to run it again.
                      </p>
                    )
                  )}
                  <div className="hero-cta">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={anyOn}
                      aria-busy={share.busy}
                      data-testid="live-shared"
                      onClick={() => void runShared()}
                    >
                      {share.busy && <span className="spinner" aria-hidden />}
                      {share.steps && !share.busy
                        ? 'Run it once more'
                        : 'Pay and be charged on the shared accounts'}
                    </button>
                  </div>
                  <How>
                    When testnet prices new entries high, for every contract alike, this run still costs next
                    to nothing, because it opens nothing. The payment goes into demo account{' '}
                    {shared.payer.toString()}, and the shop charges its standing subscription, at most 1 XLM a
                    minute. Each step is a transaction on the live contract.
                  </How>
                </article>,
              )}
            {props.sandbox &&
              item(
                'sandbox',
                'Run every role in a sandbox',
                'The page deploys its own copy of the contract; you play merchant, customer, attester and operator.',
                'half a minute to set up',
                props.sandbox,
              )}
            {item(
              'shop',
              'Buy from the demo shop',
              'A small shop takes an order and is paid on testnet, with a receipt and an audit.',
              'a minute',
              <div className="live-card">
                <p>
                  The shop opens a sandbox of its own if this browser has none. Nothing touches real money.
                </p>
                <div className="hero-cta">
                  <a className="btn btn-primary" href="#/shop">
                    Open the demo shop
                  </a>
                </div>
              </div>,
            )}
          </div>,
        )}
      </div>

      <article className="live-card live-facts-card">
        <header>
          <span className="eyebrow">The live contract, read just now</span>
          {facts ? (
            <Chip tone={facts.paused ? 'wait' : 'ok'}>
              {facts.paused ? 'paused' : `ledger ${facts.ledger}`}
            </Chip>
          ) : (
            <Chip tone={unread ? 'bad' : 'mute'}>{unread ? 'testnet did not answer' : 'reading…'}</Chip>
          )}
        </header>
        <dl className="live-facts">
          <div>
            <dt>accounts</dt>
            <dd>{facts ? facts.accounts.toString() : '…'}</dd>
          </div>
          <div>
            <dt>holds</dt>
            <dd>{facts ? money(facts.held, XLM) : '…'}</dd>
          </div>
          <div>
            <dt>owes</dt>
            <dd>{facts ? money(facts.owed, XLM) : '…'}</dd>
          </div>
          <div>
            <dt>attesters</dt>
            <dd>{facts ? `${facts.threshold} of ${facts.attesters}` : '…'}</dd>
          </div>
        </dl>
        <p className="live-line">
          {balanced === undefined ? (
            'Reading the ledger…'
          ) : balanced ? (
            <span className="live-held">
              <span className="tick">✓</span> It holds everything it owes.
            </span>
          ) : (
            'It holds less than it owes.'
          )}{' '}
          {facts?.guardian && (
            <span className="live-held">
              <span className="tick">✓</span> A post-quantum guardian key ({facts.guardian}…) has to sign
              before its code can change.
            </span>
          )}{' '}
          On this demo deployment the author runs every attester and holds the admin key.
        </p>
        <div className="hero-cta">
          <a className="btn btn-plain" href={`#/audit/${REFERENCE_CONTRACT}`}>
            Audit it yourself
          </a>
          <a className="btn btn-plain" href={`#/account/${depositAddress(REFERENCE_CONTRACT, 1n)}`}>
            Open the merchant’s account
          </a>
        </div>
      </article>
    </section>
  );
}

/**
 * One further thing to try, closed until asked for: a title, one sentence
 * and how long it takes. What is inside stays on the page while closed, so
 * a run that is under way goes on.
 */
/** The demos kept behind the last row of “Try more”: they are not part of the subscription story. */
const REST = ['usdc', 'own', 'shared', 'sandbox', 'shop'];

function TryItem(props: {
  id: string;
  title: string;
  text: string;
  time: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className={props.open ? 'try try-open' : 'try'} data-try={props.id}>
      <button
        type="button"
        className="try-head"
        aria-expanded={props.open}
        aria-controls={`try-${props.id}`}
        data-try-toggle={props.id}
        onClick={props.onToggle}
      >
        <span className="try-words">
          <strong>{props.title}</strong>
          <span>{props.text}</span>
        </span>
        <span className="try-time">{props.time}</span>
        <span className="try-mark" aria-hidden>
          {props.open ? '−' : '+'}
        </span>
      </button>
      <div id={`try-${props.id}`} className="try-body" hidden={!props.open}>
        {props.children}
      </div>
    </section>
  );
}

/** The seconds a step has been waiting for what it says, counted on the page; shown from the third second. */
function Waited() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return seconds < 3 ? null : <span data-waited>({seconds} s so far)</span>;
}

function StepList({ steps }: { steps: Step[] }) {
  return (
    <ol className="steps">
      {steps.map((step) => (
        <li key={step.title} className={`step step-${step.state}`}>
          <span className="step-mark" aria-hidden>
            {step.state === 'done' ? (
              '✓'
            ) : step.state === 'running' ? (
              <span className="spinner" />
            ) : step.state === 'failed' ? (
              '!'
            ) : step.state === 'skipped' ? (
              '–'
            ) : (
              ''
            )}
          </span>
          <span>
            {step.title}
            {step.doing && step.state === 'running' && (
              <small className="step-doing" role="status">
                {step.doing} <Waited key={step.doing} />
              </small>
            )}
            {step.detail && <small>{step.detail}</small>}
            {step.hash && (
              <small>
                <Tx hash={step.hash} />
              </small>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}
