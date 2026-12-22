import { useCallback, useEffect, useRef, useState } from 'react';
import { Keypair } from '@stellar/stellar-sdk';
import {
  Berth,
  BerthError,
  FeeTooHighError,
  depositAddress,
  OutcomeUnknownError,
  fundWithFriendbot,
  latestLedger,
  payToAddress,
  toUnits,
  tokenBalance,
} from '@berth/sdk';
import { REFERENCE_CONTRACT } from '../reference';
import { NETWORK, XLM } from '../sandbox';
import { Chip, Tx, explain, money, short } from '../ui';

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
  };
}

/**
 * What the browser keeps comes first, so that another tab's key and account
 * are seen here too; the copy in memory serves a browser that keeps nothing.
 */
function loadVisitor(): Visitor | undefined {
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
function fundedVisitor(): Promise<void> {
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

type StepState = 'todo' | 'running' | 'done' | 'failed';
interface Step {
  title: string;
  state: StepState;
  detail?: string;
  hash?: string;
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
 * The most one step may pay the network: 1,200 XLM. A key gets 10,000 from
 * the faucet and the two flows take up to eight calls, so above this the key
 * would run dry half way; the step is not sent and the page says why.
 */
const MOST_FEE = 12_000_000_000n;

type Run = (index: number, work: () => Promise<Partial<Step> | void>) => Promise<void>;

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
  tell({ busy: true, problem: null });
  const run: Run = async (index, work) => {
    list[index]!.state = 'running';
    draw();
    try {
      Object.assign(list[index]!, (await work()) ?? {});
    } catch (error) {
      list[index]!.state = 'failed';
      draw();
      throw error;
    }
    list[index]!.state = 'done';
    draw();
  };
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

async function pay(): Promise<void> {
  if (payment.busy || subscribing.busy) return;
  await inSteps(PLAN, show, async (run) => {
    let visitor: Visitor = { contract: REFERENCE_CONTRACT, secret: '' };
    await run(0, async () => {
      await fundedVisitor();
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
      const waiting = await tokenBalance(NETWORK, XLM, drop).catch(() => 0n);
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

/**
 * A subscription on the live contract, from the visitor's account to a shop
 * that is a second key of this browser: agreed to once, charged by the shop
 * alone, a charge above the limit refused by the contract, and ended by the
 * visitor. Every step first reads what is already on the ledger, so a
 * reload or a second press goes on and does nothing twice.
 */
async function subscribe(): Promise<void> {
  if (payment.busy || subscribing.busy) return;
  await inSteps(SUBSCRIPTION_PLAN, showSubscribing, async (run) => {
    await fundedVisitor();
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
        : { detail: 'today is already charged; nothing more was taken' };
    });

    await run(3, async () => {
      try {
        await asShop.charge(id, number, PRICE);
      } catch (error) {
        if (error instanceof BerthError) {
          return {
            detail: `refused by the contract (${error.errorName}): nothing was sent and nothing moved`,
          };
        }
        throw error;
      }
      throw new Error('the contract let a second charge through, which it should not have');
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
export function Live() {
  const [facts, setFacts] = useState<Facts | null>(null);
  const [unread, setUnread] = useState(false);
  const [{ steps, busy, problem }, setPayment] = useState(payment);
  const [sub, setSub] = useState(subscribing);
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
    const timer = setInterval(() => void refresh(), 10_000);
    let wasBusy = payment.busy || subscribing.busy;
    const tell = () => {
      setPayment(payment);
      setSub(subscribing);
      if (payment.credited) {
        // Shown once: a later read of the ledger is newer than this.
        setMine(payment.credited);
        payment = { ...payment, credited: undefined };
      }
      // A payment that just ended changed the figures.
      const nowBusy = payment.busy || subscribing.busy;
      if (wasBusy && !nowBusy) void refresh();
      wasBusy = nowBusy;
    };
    watchers.add(tell);
    tell();
    return () => {
      alive.current = false;
      clearInterval(timer);
      watchers.delete(tell);
    };
  }, [refresh]);

  const address = mine ? depositAddress(REFERENCE_CONTRACT, mine.id) : undefined;
  const balanced = facts ? facts.held >= facts.owed : undefined;

  return (
    <section className="live-now" aria-label="The live contract">
      <article className="live-card">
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
        <p className="mono live-id">{short(REFERENCE_CONTRACT, 10, 10)}</p>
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
            <>
              <span className="tick">✓</span> It holds everything it owes.
            </>
          ) : (
            'It holds less than it owes.'
          )}{' '}
          {facts?.guardian && (
            <>
              <span className="tick">✓</span> A post-quantum guardian key ({facts.guardian}…) has to sign
              before its code can change.
            </>
          )}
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

      <article className="live-card live-try">
        <header>
          <span className="eyebrow">Pay into it yourself</span>
          <Chip tone="info">about 25 seconds</Chip>
        </header>
        {!steps && !mine && (
          <p>
            One click makes a test key in this browser, opens your own account on the contract above and pays
            5 test XLM into it through a drop address. The faucet funds the key, then three real transactions
            follow, each with a link to the explorer. No wallet, no sign-up.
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
              That did not go through: {problem} Press the button to go on: the page first checks what already
              arrived, so nothing is opened or sent twice.
            </p>
          )
        )}
        <div className="hero-cta">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || sub.busy}
            aria-busy={busy}
            data-testid="live-pay"
            onClick={() => void pay()}
          >
            {busy && <span className="spinner" aria-hidden />}
            {problem && problem !== ELSEWHERE ? 'Go on' : mine ? 'Pay 5 XLM more' : 'Make a live payment'}
          </button>
        </div>
      </article>

      {(mine || sub.steps) && (
        <article className="live-card live-try live-subscribe" data-live-subscribe>
          <header>
            <span className="eyebrow">Then subscribe, and be charged</span>
            <Chip tone="info">about 15 seconds</Chip>
          </header>
          {!sub.steps && (
            <p>
              Your account agrees to pay a shop at most 1 XLM a day. The shop then charges it with no
              signature of yours, tries to take a second XLM and is refused by the contract, and you end the
              subscription. The shop is a second test key made in this browser; the limit is kept on the
              ledger, where the shop cannot change it.
            </p>
          )}
          {sub.steps && <StepList steps={sub.steps} />}
          {sub.problem === ELSEWHERE ? (
            <p className="error">{sub.problem}</p>
          ) : (
            sub.problem && (
              <p className="error">
                That did not go through: {sub.problem} Press the button to go on: the page first reads what is
                already on the ledger, so nothing is signed or charged twice.
              </p>
            )
          )}
          <div className="hero-cta">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || sub.busy || !mine || mine.balance < PRICE}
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
            {mine && mine.balance < PRICE && !sub.busy && (
              <span className="hint">Your account holds less than 1 XLM: make a payment first.</span>
            )}
          </div>
        </article>
      )}
    </section>
  );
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
            ) : (
              ''
            )}
          </span>
          <span>
            {step.title}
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
