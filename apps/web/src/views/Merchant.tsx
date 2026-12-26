import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Berth,
  FixedPlanError,
  PurseError,
  WrongSignerError,
  depositAddress,
  fromUnits,
  type FixedPlanMaking,
  type WalletCall,
} from '@berth/sdk';
import { buttonDemoLink, buttonTag, type ButtonPlan } from '../button';
import { DAILY_PLAN } from '../daily-plan';
import {
  earnedNotFreed,
  feeOn,
  freesFirst,
  paidFrom,
  readPlan,
  refusalText,
  subscriberState,
  type PlanState,
} from '../merchant';
import { periodText, planLink } from '../plan';
import { TESTNET_PLACE } from '../places';
import { recordText } from '../record';
import { REFERENCE_CONTRACT } from '../reference';
import { XLM } from '../sandbox';
import { signatures } from '../flow';
import { SignerClock, SignerPick, SignerSending, type Signer } from '../signer';
import {
  Chip,
  Copy,
  TokenSelect,
  Tx,
  explain,
  money,
  parseAmount,
  short,
  tokenName,
  useTokenNames,
} from '../ui';
import { BerthAdmin } from './BerthAdmin';
import { PublicShell } from './PublicPay';
import { when } from './PublicSubscribe';

/** The contract of Circle's test USDC on Stellar testnet. */
const TEST_USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The periods the page offers. The first is for trying it: a second charge falls due while you watch. */
const PERIODS: [number, string][] = [
  [600, '10 minutes (to try it)'],
  [86_400, 'day'],
  [604_800, '7 days'],
  [2_592_000, '30 days'],
];

/** How many subscribers billed in one period the float put in here covers. */
const FLOAT_FOR = 10n;

/** The plans made in this browser, by address. They are public; the list only saves typing. */
const MADE = 'berth.merchant.plans.v1';
function madeHere(): string[] {
  try {
    const kept = JSON.parse(localStorage.getItem(MADE) ?? '[]') as unknown;
    return Array.isArray(kept)
      ? kept.filter((one): one is string => /^C[A-Z2-7]{55}$/.test(String(one)))
      : [];
  } catch {
    return [];
  }
}
function remember(plan: string): void {
  try {
    localStorage.setItem(
      MADE,
      JSON.stringify([plan, ...madeHere().filter((one) => one !== plan)].slice(0, 8)),
    );
  } catch {
    // A browser that keeps nothing: the plan's address is in the page's own address.
  }
}

/** What one press of “Bill what is due” did about one subscriber. */
type BillResult = { name: string } & (
  | { did: 'billed'; from: 'account' | 'wallet'; hash: string }
  /** The purse would not take the price from the wallet; its own name for why. */
  | { did: 'refused'; reason: string }
  /** Someone else billed it in the meantime. */
  | { did: 'paid' }
  | { did: 'failed'; why: string }
);

/** The one line a step shows under its number. */
function StepHead(props: { n: number; title: string; done?: boolean; children?: React.ReactNode }) {
  return (
    <header className="merchant-step-head">
      <span className={props.done ? 'merchant-n merchant-n-done' : 'merchant-n'} aria-hidden>
        {props.done ? '✓' : props.n}
      </span>
      <h2>{props.title}</h2>
      {props.children}
    </header>
  );
}

/**
 * A merchant's way in with a wallet of their own: make a plan, hand its
 * subscribe link or button to customers, bill what is due and take out what
 * has been earned. `plan` is the address in the page's link once a plan
 * exists; everything shown about it is read from the ledger.
 */
export function Merchant({ plan }: { plan?: string }) {
  const [signer, setSigner] = useState<Signer | null>(null);
  const [state, setState] = useState<PlanState>();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [signed, setSigned] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  // What the last press of the bill button did, by subscriber, and which one is being billed now.
  const [results, setResults] = useState<BillResult[]>([]);
  const [billing, setBilling] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const [name, setName] = useState('');
  const [price, setPrice] = useState('2');
  const [token, setToken] = useState(XLM);
  const [every, setEvery] = useState(600);
  const [opening, setOpening] = useState('');
  // What one press of “Make the plan” has sent so far, by the plan it made.
  const [making, setMaking] = useState<{ plan?: string; made?: string; float?: string } | null>(null);
  // What one press of “Free what is earned and take it out” has sent so far.
  const [taking, setTaking] = useState<{ freed?: string; paid?: string } | null>(null);
  // What Berth keeps of a charge on this deployment, read before a plan exists to say what its float will be.
  const [feeBps, setFeeBps] = useState<number>();
  useEffect(() => {
    let live = true;
    new Berth({ contractId: REFERENCE_CONTRACT, network: TESTNET_PLACE.network }).config().then(
      (config) => live && setFeeBps(Number(config.fee_bps)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  useTokenNames([XLM, TEST_USDC]);

  const valid = plan === undefined || /^C[A-Z2-7]{55}$/.test(plan);
  const busyNow = useRef(false);
  busyNow.current = busy !== null;
  useEffect(() => {
    setState(undefined);
    setProblem(null);
    setResults([]);
    setTaking(null);
    if (!plan || !valid) return;
    let live = true;
    const look = () =>
      readPlan(TESTNET_PLACE, plan).then(
        (now) => {
          if (!live || busyNow.current) return;
          setState(now);
          setProblem(null);
          // Older subscriptions are still being looked for: read again soon.
          if (!now.whole) setTimeout(() => live && !busyNow.current && void look(), 4000);
        },
        (error: unknown) => live && setProblem(explain(error)),
      );
    void look();
    const again = setInterval(() => !busyNow.current && void look(), 12_000);
    const tick = setInterval(() => setTick((n) => n + 1), 1000);
    return () => {
      live = false;
      clearInterval(again);
      clearInterval(tick);
    };
  }, [plan, valid]);

  const now = state ? state.ledgerNow + Math.floor((Date.now() - state.readAt) / 1000) : 0;

  /** Sends what `send` asks the wallet for, then reads the plan until it shows what was done. */
  const act = useCallback(
    async (
      key: string,
      send: (answered: () => void) => Promise<string>,
      done: string,
      shows: (read: PlanState) => boolean,
    ) => {
      if (busy !== null || !plan) return;
      setBusy(key);
      setSigned(false);
      setNote(null);
      try {
        let hash: string;
        try {
          hash = await send(() => setSigned(true));
        } catch (error) {
          setNote({
            ok: false,
            text:
              error instanceof WrongSignerError
                ? `This needs the signature of ${error.needed.map((who) => short(who)).join(' and ')}, not of the connected address. Nothing was sent.`
                : explain(error),
          });
          return;
        }
        let said = done;
        try {
          // The server may answer from a ledger before the one that took the call.
          let read = await readPlan(TESTNET_PLACE, plan);
          for (let tries = 0; tries < 8 && !shows(read); tries += 1) {
            await pause(1500);
            read = await readPlan(TESTNET_PLACE, plan);
          }
          setState(read);
        } catch {
          said = `${done} The page could not read the ledger just now and shows the change as soon as it can.`;
        }
        setNote({ ok: true, text: said, hash });
      } finally {
        setBusy(null);
        setSigned(false);
      }
    },
    [busy, plan],
  );
  const call = (what: WalletCall) => (answered: () => void) => signer!.send(what, undefined, answered);

  const typed = parseAmount(price);
  // The float a new plan needs before it bills anyone, as far as the page can tell before the plan exists.
  const floatFor =
    feeBps !== undefined && typed !== undefined && typed > 0n ? feeOn(typed, feeBps) * FLOAT_FOR : undefined;
  /**
   * One press: makes the plan, then puts its float in. Two transactions, so
   * the wallet is asked twice. If the second is declined or fails the plan
   * stands, and the page offers the float alone, as it does after a reload.
   */
  const make = async () => {
    if (busy !== null || !signer?.makePlan || typed === undefined || typed <= 0n) return;
    setBusy('make');
    setSigned(false);
    setNote(null);
    setMaking({});
    const terms: Omit<FixedPlanMaking, 'berth' | 'merchant'> = {
      token,
      price: typed,
      periodSeconds: every,
      // A higher price holds only after a week's notice, or after one period where that is longer.
      noticeSeconds: Math.max(every, 604_800),
    };
    try {
      let made: { plan: string; hash: string };
      try {
        made = await signer.makePlan(terms, () => setSigned(true));
      } catch (error) {
        setMaking(null);
        setNote({ ok: false, text: explain(error) });
        return;
      }
      remember(made.plan);
      setMaking({ plan: made.plan, made: made.hash });
      const label = name.trim();
      location.hash = `/merchant/${made.plan}${label ? `?name=${encodeURIComponent(label)}` : ''}`;
      const kept = `The plan is made. Its address is ${made.plan}; keep this page’s link to come back to it.`;
      // The server may answer from a ledger before the one that made the plan.
      let read: PlanState | undefined;
      for (let tries = 0; tries < 8 && !read; tries += 1) {
        read = await readPlan(TESTNET_PLACE, made.plan).catch(() => undefined);
        if (!read) await pause(1500);
      }
      if (!read) {
        setNote({
          ok: true,
          text: `${kept} The page could not read it from the ledger just now, so its float is not in yet; the page offers it as soon as it has read the plan.`,
          hash: made.hash,
        });
        return;
      }
      setState(read);
      setProblem(null);
      const fee = feeOn(read.terms.price, read.feeBps);
      if (fee === 0n || read.balance - read.held >= fee) {
        setNote({ ok: true, text: kept, hash: made.hash });
        return;
      }
      setBusy('make-float');
      setSigned(false);
      let hash: string;
      try {
        hash = await signer.send(
          { call: 'deposit', to: read.terms.account, token: read.terms.token, amount: fee * FLOAT_FOR },
          undefined,
          () => setSigned(true),
        );
      } catch (error) {
        setNote({
          ok: false,
          text: `The plan is made, and its float is not in yet: ${explain(error)} The button in step 1 puts it in; the plan is not made a second time.`,
        });
        return;
      }
      setMaking({ plan: made.plan, made: made.hash, float: hash });
      try {
        let after = await readPlan(TESTNET_PLACE, made.plan);
        for (let tries = 0; tries < 8 && after.balance - after.held < fee; tries += 1) {
          await pause(1500);
          after = await readPlan(TESTNET_PLACE, made.plan);
        }
        setState(after);
      } catch {
        // The page reads again by itself.
      }
      setNote({
        ok: true,
        text: `The plan is made and holds its float, so it can bill. Its address is ${made.plan}; keep this page’s link to come back to it.`,
      });
    } finally {
      setBusy(null);
      setSigned(false);
    }
  };

  const show = (amount: bigint) => money(amount, state?.terms.token ?? token);
  const terms = state?.terms;
  const fee = state && terms ? feeOn(terms.price, state.feeBps) : 0n;
  // The plan bills only while its account holds everything set aside; Berth's fee on a charge has to be there already.
  const spare = state ? state.balance - state.held : 0n;
  const needsFloat = state !== undefined && fee > 0n && spare < fee;
  const float = fee * FLOAT_FOR;
  // The float is left in when income is taken out: without it the plan bills nobody.
  const payable = state ? (state.free > float ? state.free - float : 0n) : 0n;
  const putFloat = () =>
    act(
      'float',
      call({ call: 'deposit', to: terms!.account, token: terms!.token, amount: float }),
      `${show(float)} of your own is in the plan’s account. The plan can bill now.`,
      (read) => read.balance - read.held >= fee,
    );

  const active = state?.subscribers.filter((one) => one.subscription.active) ?? [];
  // Everything a bill can be sent for: an account that holds the price, or one a wallet backs.
  const due = state
    ? active.filter((one) => ['due', 'refused'].includes(subscriberState(state, one, now)))
    : [];
  /**
   * Bills every subscriber that is due, one transaction each: the plan's
   * own bill where the account holds the price, the purse's where the
   * subscriber's wallet pays. A refusal by a subscriber's wallet is built
   * into no transaction and asks no signature; the others are still billed.
   */
  const billDue = async () => {
    if (busy !== null || !plan || !signer || !state || !terms || due.length === 0) return;
    const purse = TESTNET_PLACE.purse?.address;
    setBusy('bill');
    setNote(null);
    setResults([]);
    const done: BillResult[] = [];
    try {
      for (const one of due) {
        const name = `${one.account}/${one.number}`;
        const from = paidFrom(state, one);
        setBilling(name);
        setSigned(false);
        try {
          let hash: string;
          if (from === 'account') {
            hash = await signer.send(
              { call: 'plan_bill', plan, payer: one.account, number: one.number },
              undefined,
              () => setSigned(true),
            );
          } else if (from === 'wallet' && purse && signer.sendPurse) {
            hash = await signer.sendPurse(
              { call: 'purse_bill', purse, plan, payer: one.account, number: one.number },
              () => setSigned(true),
            );
          } else {
            continue;
          }
          done.push({ name, did: 'billed', from: from, hash });
        } catch (error) {
          if (error instanceof PurseError) {
            done.push({ name, did: 'refused', reason: error.reason });
          } else if (error instanceof FixedPlanError && error.reason === 'NotDue') {
            done.push({ name, did: 'paid' });
          } else {
            // The wallet said no, or the network did not answer: nobody else is asked in this press.
            done.push({
              name,
              did: 'failed',
              why:
                error instanceof WrongSignerError
                  ? 'This needs another signature than the connected address. Nothing was sent.'
                  : explain(error),
            });
            setResults([...done]);
            break;
          }
        }
        setResults([...done]);
      }
      const billed = done.filter((one) => one.did === 'billed');
      const refused = done.filter((one) => one.did === 'refused');
      const failed = done.find((one) => one.did === 'failed');
      try {
        // The server may answer from a ledger before the one that took the last bill.
        const shows = (read: PlanState) =>
          billed.every((sent) =>
            read.subscribers.some(
              (r) =>
                `${r.account}/${r.number}` === sent.name &&
                r.bill.at > (due.find((d) => `${d.account}/${d.number}` === sent.name)?.bill.at ?? 0),
            ),
          );
        let read = await readPlan(TESTNET_PLACE, plan);
        for (let tries = 0; tries < 8 && !shows(read); tries += 1) {
          await pause(1500);
          read = await readPlan(TESTNET_PLACE, plan);
        }
        setState(read);
      } catch {
        // The page reads again by itself.
      }
      const fromWallet = billed.filter((one) => one.did === 'billed' && one.from === 'wallet').length;
      const count = (n: number) => `${n} subscription${n === 1 ? '' : 's'}`;
      const said = [
        billed.length > 0
          ? `Billed ${count(billed.length)} ${show(terms.price)}${billed.length === 1 ? '' : ' each'}: ${billed.length - fromWallet} from the account, ${fromWallet} from the wallet. A charge is set aside in the plan’s account and becomes yours as the period passes.`
          : 'Nothing was billed.',
        refused.length > 0
          ? `${count(refused.length)} refused by the subscriber’s wallet (${[...new Set(refused.map((one) => (one.did === 'refused' ? one.reason : '')))].join(', ')}); nothing left the wallet.`
          : '',
        failed && failed.did === 'failed' ? `Stopped at ${failed.name}: ${failed.why}` : '',
      ];
      setNote({ ok: billed.length > 0 && !failed, text: said.filter(Boolean).join(' ') });
    } finally {
      setBusy(null);
      setBilling(null);
      setSigned(false);
    }
  };
  const earned =
    state && terms
      ? state.subscribers.reduce((sum, one) => sum + earnedNotFreed(terms, one.bill, now), 0n)
      : 0n;
  const freeing =
    state && terms ? state.subscribers.filter((one) => earnedNotFreed(terms, one.bill, now) > 0n) : [];
  const release = () =>
    act(
      'release',
      call({
        call: 'plan_release',
        plan: plan!,
        subscriptions: freeing.map((one) => ({ payer: one.account, number: one.number })),
      }),
      'What the charges have earned so far is freed. It can be taken out now.',
      (read) => read.held < state!.held,
    );
  const isMerchant = signer !== null && terms !== undefined && signer.address === terms.merchant;
  // Where most of what the merchant could take is still to be freed, one press frees it and takes it out.
  const freeFirst = isMerchant && state !== undefined && freesFirst({ earned, free: state.free, float });
  /**
   * One press: frees what the charges have earned, then sends everything
   * above the float to the merchant's wallet. Two transactions, so the
   * wallet is asked twice. If the second is declined or fails, what was
   * freed stays free and the page offers to take it out alone.
   */
  const freeAndPayOut = async () => {
    if (busy !== null || !plan || !signer || !state || !terms) return;
    setBusy('release');
    setSigned(false);
    setNote(null);
    setTaking({});
    const wrong = (error: unknown) =>
      error instanceof WrongSignerError
        ? `This needs the signature of ${error.needed.map((who) => short(who)).join(' and ')}, not of the connected address. Nothing was sent.`
        : explain(error);
    try {
      let freed: string;
      try {
        freed = await signer.send(
          {
            call: 'plan_release',
            plan,
            subscriptions: freeing.map((one) => ({ payer: one.account, number: one.number })),
          },
          undefined,
          () => setSigned(true),
        );
      } catch (error) {
        setTaking(null);
        setNote({ ok: false, text: wrong(error) });
        return;
      }
      setTaking({ freed });
      let read: PlanState;
      try {
        // The server may answer from a ledger before the one that took the call.
        read = await readPlan(TESTNET_PLACE, plan);
        for (let tries = 0; tries < 8 && read.held >= state.held; tries += 1) {
          await pause(1500);
          read = await readPlan(TESTNET_PLACE, plan);
        }
        setState(read);
      } catch {
        setNote({
          ok: true,
          text: 'What the charges have earned so far is freed. The page could not read the ledger just now; it offers to take the income out as soon as it has.',
          hash: freed,
        });
        return;
      }
      const amount = read.free > float ? read.free - float : 0n;
      if (amount <= 0n) {
        setNote({
          ok: true,
          text: 'What the charges have earned so far is freed. Nothing is above the float yet, so nothing was taken out.',
          hash: freed,
        });
        return;
      }
      setBusy('payout');
      setSigned(false);
      let paid: string;
      try {
        paid = await signer.send({ call: 'plan_pay_out', plan, to: signer.address, amount }, undefined, () =>
          setSigned(true),
        );
      } catch (error) {
        setNote({
          ok: false,
          text: `What the charges have earned so far is freed, and it was not taken out: ${wrong(error)} The button below takes it out; nothing is freed a second time.`,
        });
        return;
      }
      setTaking({ freed, paid });
      try {
        let after = await readPlan(TESTNET_PLACE, plan);
        for (let tries = 0; tries < 8 && after.free >= read.free; tries += 1) {
          await pause(1500);
          after = await readPlan(TESTNET_PLACE, plan);
        }
        setState(after);
      } catch {
        // The page reads again by itself.
      }
      setNote({ ok: true, text: `${show(amount)} left the contract for ${short(signer.address)}.` });
    } finally {
      setBusy(null);
      setSigned(false);
    }
  };
  const payOut = () => {
    setTaking(null);
    return act(
      'payout',
      call({ call: 'plan_pay_out', plan: plan!, to: signer!.address, amount: payable }),
      `${show(payable)} left the contract for ${short(signer!.address)}.`,
      (read) => read.free < state!.free,
    );
  };

  const label = (() => {
    try {
      return new URLSearchParams(location.hash.split('?')[1] ?? '').get('name')?.slice(0, 60) ?? '';
    } catch {
      return '';
    }
  })();
  const site = new URL('.', location.href.split('#')[0]).href;
  const linked: ButtonPlan | undefined = terms
    ? {
        address: depositAddress(REFERENCE_CONTRACT, terms.account),
        price: fromUnits(terms.price),
        period: terms.periodSeconds,
        token: terms.token,
        name: label || undefined,
      }
    : undefined;
  const link = linked ? `${site}#${planLink(linked)}` : '';
  const made = madeHere().filter((one) => one !== plan);

  return (
    <PublicShell contractId={REFERENCE_CONTRACT}>
      <div className="pub-card pub-wide merchant" data-merchant>
        <span className="eyebrow">Stellar testnet</span>
        <h1>For merchants</h1>
        <p className="lead">
          A subscription that binds you as well as the customer. Three steps with a testnet wallet, about five
          minutes.
        </p>
        <p className="merchant-cost" data-merchant-cost>
          <strong>What it costs you.</strong> You can charge only the price, a subscriber who cancels gets the
          unused part of the period back without asking you, and Berth keeps{' '}
          {state ? `${state.feeBps / 100}%` : '1%'} of each charge. <strong>Why accept it.</strong> Your
          subscribe page can show, from the ledger, that you cannot overcharge and that leaving is free: an
          easier first payment from a customer who does not know you, and no refund requests to argue over. No
          merchant uses this in production yet.
        </p>

        {!valid && (
          <p className="error" data-merchant-bad>
            This link does not name a plan: a plan’s address starts with C and is 56 characters long.{' '}
            <a className="link" href="#/merchant">
              Start again
            </a>
          </p>
        )}
        {plan && valid && problem && !state && (
          <p className="error" data-merchant-bad>
            {problem}{' '}
            <a className="link" href="#/merchant">
              Make a plan
            </a>
          </p>
        )}

        {(!plan || (valid && state)) && (
          <SignerPick
            contractId={REFERENCE_CONTRACT}
            signer={signer}
            onChange={(next) => {
              setNote(null);
              setSigner(next);
            }}
            locked={busy !== null}
          />
        )}
        {note && (
          <p className={note.ok ? 'notice notice-ok' : 'error'} role="status" data-merchant-note>
            {note.text} {note.hash && <Tx hash={note.hash} />}
          </p>
        )}
        {busy && signer?.asks && !signed && <SignerClock key={billing ?? busy} name={signer.name} />}
        {busy && signer && signed && <SignerSending name={signer.name} />}

        <ol className="merchant-steps">
          <li className="merchant-step" data-merchant-step="1">
            <StepHead n={1} title="Make the plan" done={state !== undefined && !needsFloat} />
            {!plan && (
              <>
                <div className="mine-set merchant-form">
                  <label>
                    Price
                    <input
                      className="sub-amount"
                      inputMode="decimal"
                      value={price}
                      onChange={(e) => setPrice(e.target.value)}
                      aria-label="Price"
                      data-merchant-price
                    />
                  </label>
                  <TokenSelect tokens={[XLM, TEST_USDC]} value={token} onChange={setToken} />
                  <label>
                    every
                    <select
                      className="token-select"
                      value={every}
                      onChange={(e) => setEvery(Number(e.target.value))}
                      aria-label="Period"
                      data-merchant-every
                    >
                      {PERIODS.map(([seconds, text]) => (
                        <option key={seconds} value={seconds}>
                          {text}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="merchant-name">
                    Name (optional)
                    <input
                      className="sub-amount"
                      value={name}
                      maxLength={60}
                      onChange={(e) => setName(e.target.value)}
                      aria-label="Name of the plan"
                      placeholder="Pro"
                    />
                  </label>
                </div>
                <div className="account-sub-act">
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-action="merchant-make"
                    disabled={busy !== null || !signer?.makePlan || typed === undefined || typed <= 0n}
                    aria-busy={busy === 'make'}
                    onClick={() => void make()}
                  >
                    {busy === 'make' && <span className="spinner" aria-hidden />}
                    Make the plan
                  </button>
                  <span className="hint" data-merchant-asks>
                    {signer
                      ? feeBps === 0
                        ? 'One signature. It creates a small contract that owns your merchant account; from then on only that contract can charge your subscribers.'
                        : `Your wallet asks for ${signatures(2)}, one after another. The first creates a small contract that owns your merchant account; from then on only that contract can charge your subscribers. The second puts ${floatFor !== undefined ? show(floatFor) : 'a small float'} of your own into that account. A Stellar transaction carries one contract call, so each is a transaction of its own.`
                      : 'Connect a wallet above first. No wallet at hand? '}
                    {!signer && (
                      <a className="link" href="#">
                        The first page does the same with a test key, under “Be the merchant of a plan”.
                      </a>
                    )}
                  </span>
                </div>
                {signer && feeBps !== 0 && (
                  <p className="hint" data-merchant-float-why>
                    Why the float: Berth keeps{' '}
                    {feeBps !== undefined && typed !== undefined && typed > 0n
                      ? show(feeOn(typed, feeBps))
                      : 'a share'}{' '}
                    of each charge, and a refund is counted on the whole price, so the plan bills only while
                    its account already holds that difference.{' '}
                    {floatFor !== undefined ? show(floatFor) : 'The float'} covers {FLOAT_FOR.toString()}{' '}
                    subscribers billed in the same period; it stays yours.
                  </p>
                )}
                {busy === 'make' && (
                  <ol className="flow-steps" data-merchant-made>
                    <li data-state="running">
                      <span className="spinner" aria-hidden /> Making the plan…
                    </li>
                    {feeBps !== 0 && <li data-state="waiting">Then its float.</li>}
                  </ol>
                )}
                <p className="hint">
                  A higher price can be charged only after {periodText(Math.max(every, 604_800))} of notice. A
                  trial, a time to undo a charge and a pause are set when the plan is made from the SDK; this
                  page makes the plain plan.
                </p>
              </>
            )}
            {plan && valid && !state && !problem && (
              <p className="hint" role="status">
                <span className="spinner" aria-hidden /> Reading the plan {short(plan, 4, 4)} from the ledger:
                its terms, its record and its subscribers…
              </p>
            )}
            {state && terms && (
              <>
                <p data-merchant-plan>
                  <strong>
                    {label ? `${label}: ` : ''}
                    {show(terms.price)} every {periodText(terms.periodSeconds)}
                  </strong>
                  . Plan{' '}
                  <a
                    className="mono link"
                    href={`https://stellar.expert/explorer/testnet/contract/${state.plan}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {short(state.plan, 4, 4)}
                  </a>{' '}
                  owns merchant account {terms.account.toString()}; income is taken out by{' '}
                  <span className="mono">{short(terms.merchant, 4, 4)}</span>.
                </p>
                {making && making.plan === plan && (
                  <ol className="flow-steps" data-merchant-made>
                    <li data-state="done">
                      ✓ The plan is made. <Tx hash={making.made!} />
                    </li>
                    {(making.float || needsFloat) && (
                      <li data-state={making.float ? 'done' : busy === 'make-float' ? 'running' : 'waiting'}>
                        {making.float ? (
                          <>
                            ✓ {show(float)} of your own is in its account as the float.{' '}
                            <Tx hash={making.float} />
                          </>
                        ) : busy === 'make-float' ? (
                          <>
                            <span className="spinner" aria-hidden /> Putting the float in…
                          </>
                        ) : (
                          'The float is not in yet.'
                        )}
                      </li>
                    )}
                  </ol>
                )}
                {needsFloat && busy !== 'make-float' && (
                  <div className="account-sub-act" data-merchant-float>
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-action="merchant-float"
                      disabled={busy !== null || !signer}
                      aria-busy={busy === 'float'}
                      onClick={() => void putFloat()}
                    >
                      {busy === 'float' && <span className="spinner" aria-hidden />}
                      Put {show(float)} in
                    </button>
                    <span className="hint">
                      One signature{signer ? '' : ', with a wallet connected above'}; the plan is made
                      already. Berth keeps {show(fee)} of each charge, and a refund is counted on the whole
                      price, so the plan bills only while its account already holds that difference.{' '}
                      {show(float)} covers {FLOAT_FOR.toString()} subscribers billed in the same period; it
                      stays yours.
                    </span>
                  </div>
                )}
              </>
            )}
          </li>

          <li className="merchant-step" data-merchant-step="2">
            <StepHead n={2} title="Give customers the link" done={active.length > 0} />
            {!linked ? (
              <p className="hint">
                The plan gets a subscribe page of its own. You send its link, or paste one script tag into
                your site, which becomes a subscribe button.
              </p>
            ) : (
              <>
                <p className="merchant-link">
                  <a className="mono link" href={link} target="_blank" rel="noreferrer" data-merchant-link>
                    {link.length > 70 ? `${link.slice(0, 46)}…${link.slice(-18)}` : link}
                  </a>{' '}
                  <Copy text={link} label="copy the link" />
                </p>
                <p className="hint">
                  A customer opens it, connects a wallet, puts money into an account of their own and signs
                  “at most {show(terms!.price)} every {periodText(terms!.periodSeconds)}”. The page shows them
                  that this plan binds you, and its record.
                </p>
                <details className="plan-button" data-plan-button>
                  <summary>A subscribe button for your own site: one script tag</summary>
                  <pre className="plan-button-tag mono" data-button-tag>
                    {buttonTag(site, linked)}
                  </pre>
                  <p className="hint">
                    <Copy text={buttonTag(site, linked)} label="copy the tag" />{' '}
                    <a className="link" href={buttonDemoLink(site, linked)} target="_blank" rel="noreferrer">
                      see it on a sample shop page ↗
                    </a>{' '}
                    The button is a link and nothing more: it holds no key and reads nothing from your page.
                  </p>
                </details>
              </>
            )}
          </li>

          <li className="merchant-step" data-merchant-step="3">
            <StepHead
              n={3}
              title="Bill, and take out what is earned"
              done={(state?.record.charges ?? 0) > 0}
            />
            {!state || !terms ? (
              <p className="hint">
                Once a period, anyone can send the transaction that bills a subscriber exactly the price: this
                page with your wallet, or a scheduled job. What a charge has earned by time is yours to take
                out; the rest waits for the period to pass.
              </p>
            ) : (
              <>
                <p className="merchant-record" data-merchant-record>
                  The plan’s own record: <b>{recordText(state.record)}</b>.
                  {!state.whole && ' Looking through the contract for subscriptions older than a week…'}
                </p>
                {state.subscribers.length === 0 ? (
                  <p className="hint" data-merchant-none>
                    Nobody has subscribed yet. Open the link in step 2 with another wallet to be your own
                    first customer; this list updates by itself.
                  </p>
                ) : (
                  <ul className="merchant-subs">
                    {state.subscribers.map((one) => {
                      const where = subscriberState(state, one, now);
                      const name = `${one.account}/${one.number}`;
                      const from = paidFrom(state, one);
                      const result = results.find((r) => r.name === name);
                      const source =
                        from === 'wallet'
                          ? 'from its wallet, at the moment of the bill'
                          : from === 'account'
                            ? `from its account, which holds ${show(one.holds)}`
                            : '';
                      return (
                        <li key={name} data-merchant-sub={name} data-merchant-pays={from ?? 'nothing'}>
                          <span>
                            <strong>Account {one.account.toString()}</strong>, subscription {one.number}{' '}
                            {where === 'ended' ? (
                              <Chip tone="mute">ended</Chip>
                            ) : where === 'paid' ? (
                              <Chip tone="ok">{one.bill.at === 0 ? 'in its trial' : 'paid'}</Chip>
                            ) : where === 'paused' ? (
                              <Chip tone="mute">paused</Chip>
                            ) : where === 'short' ? (
                              <Chip tone="wait">short of money</Chip>
                            ) : where === 'refused' ? (
                              <Chip tone="wait">refused by its wallet</Chip>
                            ) : (
                              <Chip tone="info">due now</Chip>
                            )}
                            <small>
                              {where === 'ended'
                                ? one.bill.at === 0
                                  ? 'never billed'
                                  : `last billed ${when(BigInt(one.bill.at))}`
                                : where === 'paid'
                                  ? `next charge from ${when(BigInt(one.due))}${source ? `, ${source}` : ''}`
                                  : where === 'paused'
                                    ? `by the subscriber, until ${when(BigInt(one.bill.pausedUntil))}`
                                    : where === 'short'
                                      ? `its account holds ${show(one.holds)} and no wallet backs it; it can be billed once the subscriber tops it up`
                                      : where === 'refused'
                                        ? `${refusalText(one.refusal!)}. Nothing leaves the wallet; a bill goes through once the subscriber changes that`
                                        : `pays ${source}`}
                            </small>
                            {result && (
                              <small
                                className={
                                  result.did === 'billed' || result.did === 'paid'
                                    ? 'merchant-did'
                                    : 'merchant-not'
                                }
                                data-merchant-result={result.did === 'billed' ? result.from : result.did}
                              >
                                {result.did === 'billed' ? (
                                  <>
                                    Billed {show(terms.price)} from the{' '}
                                    {result.from === 'wallet' ? 'wallet' : 'account'}.{' '}
                                    <Tx hash={result.hash} />
                                  </>
                                ) : result.did === 'refused' ? (
                                  `Not billed. The subscriber’s wallet refused it, ${refusalText(result.reason)}.`
                                ) : result.did === 'paid' ? (
                                  'Someone else billed it a moment ago; nothing was sent from here.'
                                ) : (
                                  `Not billed. ${result.why}`
                                )}
                              </small>
                            )}
                          </span>
                          {billing === name && <span className="spinner" aria-hidden />}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {due.length > 0 && (
                  <div className="account-sub-act" data-merchant-bill>
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-action="merchant-bill"
                      disabled={busy !== null || !signer || needsFloat}
                      aria-busy={busy === 'bill'}
                      onClick={() => void billDue()}
                    >
                      {busy === 'bill' && <span className="spinner" aria-hidden />}
                      Bill what is due
                    </button>
                    <span className="hint">
                      {signer
                        ? `${due.length} subscriber${due.length === 1 ? '' : 's'}, ${show(terms.price)} each, one transaction for each; your wallet pays only the network fee. One that pays from its wallet is billed through the purse, which takes the price from that wallet in the same transaction.`
                        : 'Connect a wallet above to bill.'}
                    </span>
                  </div>
                )}
                {active.length > 0 && (
                  <p className="hint" data-merchant-unattended>
                    Any funded key may send a bill, so a process can do it for you every period without your
                    key:{' '}
                    <span className="mono">
                      berth bill run --fixed-plan {short(state.plan, 4, 4)}
                      {TESTNET_PLACE.purse ? ` --purse ${short(TESTNET_PLACE.purse.address, 4, 4)}` : ''}
                    </span>{' '}
                    bills every subscriber that is due, from the account or from the wallet, and frees what
                    has been earned.
                  </p>
                )}

                <div className="merchant-income" data-merchant-income>
                  <span>
                    <strong data-merchant-free>{show(payable)}</strong> can be taken out now.{' '}
                    {float > 0n &&
                      state.free > 0n &&
                      `${show(state.free < float ? state.free : float)} of your own stays in as the float. `}
                    {earned > 0n && (
                      <>
                        About <strong>{show(earned)}</strong> more has been earned by time and is freed by one
                        transaction.{' '}
                      </>
                    )}
                    {state.held - earned > 0n &&
                      `${show(state.held - earned)} is set aside for time subscribers have paid for and not used yet.`}
                  </span>
                  <div className="account-sub-act">
                    {earned > 0n && !freeFirst && (
                      <button
                        type="button"
                        className="btn btn-plain btn-small"
                        data-action="merchant-release"
                        disabled={busy !== null || !signer}
                        aria-busy={busy === 'release'}
                        onClick={() => void release()}
                      >
                        {busy === 'release' && <span className="spinner" aria-hidden />}
                        Free what is earned
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-plain btn-small"
                      data-action="merchant-payout"
                      data-frees-first={freeFirst ? 'yes' : 'no'}
                      disabled={busy !== null || !isMerchant || (!freeFirst && payable <= 0n)}
                      aria-busy={busy === 'payout' || (freeFirst && busy === 'release')}
                      onClick={() => void (freeFirst ? freeAndPayOut() : payOut())}
                    >
                      {(busy === 'payout' || (freeFirst && busy === 'release')) && (
                        <span className="spinner" aria-hidden />
                      )}
                      {freeFirst
                        ? 'Free what is earned and take it out'
                        : `Take ${show(payable)} out to my wallet`}
                    </button>
                  </div>
                  {freeFirst && !taking && (
                    <span className="hint" data-merchant-take-asks>
                      Your wallet asks for {signatures(2)}, one after another: one frees what the charges have
                      earned, one sends everything above the float to your wallet. A Stellar transaction
                      carries one contract call, so each is a transaction of its own.
                    </span>
                  )}
                  {taking && (
                    <ol className="flow-steps" data-merchant-taking>
                      <li data-state={taking.freed ? 'done' : 'running'}>
                        {taking.freed ? (
                          <>
                            ✓ What the charges have earned is freed. <Tx hash={taking.freed} />
                          </>
                        ) : (
                          <>
                            <span className="spinner" aria-hidden /> Freeing what the charges have earned…
                          </>
                        )}
                      </li>
                      <li data-state={taking.paid ? 'done' : busy === 'payout' ? 'running' : 'waiting'}>
                        {taking.paid ? (
                          <>
                            ✓ It is sent to your wallet. <Tx hash={taking.paid} />
                          </>
                        ) : busy === 'payout' ? (
                          <>
                            <span className="spinner" aria-hidden /> Sending it to your wallet…
                          </>
                        ) : busy === 'release' ? (
                          'Then it is sent to your wallet.'
                        ) : (
                          'It is not taken out yet.'
                        )}
                      </li>
                    </ol>
                  )}
                  {signer && !isMerchant && (
                    <span className="hint">
                      Taking income out is signed by {short(terms.merchant, 4, 4)}, the wallet that made the
                      plan; the connected one can bill and free, which anyone may.
                    </span>
                  )}
                </div>
              </>
            )}
            {DAILY_PLAN.contract === REFERENCE_CONTRACT && (
              <p className="hint" data-merchant-daily>
                <a className="link" href={`#/merchant/${DAILY_PLAN.plan}`}>
                  A standing plan
                </a>{' '}
                of {money(DAILY_PLAN.price, XLM)} a day is billed this way every day by a public job:{' '}
                <a className="link" href={DAILY_PLAN.runs} target="_blank" rel="noreferrer">
                  its runs ↗
                </a>
              </p>
            )}
          </li>
        </ol>

        <div className="hint" data-merchant-admin>
          <BerthAdmin contractId={REFERENCE_CONTRACT} network={TESTNET_PLACE.network} />
        </div>

        <div className="merchant-open">
          {made.length > 0 && (
            <p className="hint" data-merchant-made>
              Plans made in this browser:{' '}
              {made.map((one) => (
                <a key={one} className="mono link" href={`#/merchant/${one}`}>
                  {short(one, 4, 4)}
                </a>
              ))}
            </p>
          )}
          <form
            className="mine-set"
            onSubmit={(e) => {
              e.preventDefault();
              if (/^C[A-Z2-7]{55}$/.test(opening.trim())) location.hash = `/merchant/${opening.trim()}`;
            }}
          >
            <label>
              {plan ? 'Open another plan' : 'Open a plan you made before'}
              <input
                className="sub-amount merchant-address"
                value={opening}
                onChange={(e) => setOpening(e.target.value)}
                placeholder="C… the plan’s address"
                aria-label="A plan’s address"
              />
            </label>
            <button
              type="submit"
              className="btn btn-plain btn-small"
              disabled={!/^C[A-Z2-7]{55}$/.test(opening.trim())}
            >
              Open
            </button>
            {plan && (
              <a className="link" href="#/merchant">
                Make a new plan
              </a>
            )}
          </form>
          <p className="hint">
            On the test network: the money is test money. The steps are the same from a server with the SDK
            and the command line; docs/TRY.md in the repository has them. {tokenName(XLM)} and Circle’s test
            USDC are offered here; a plan in any other Stellar asset is made the same way from the SDK.
          </p>
        </div>
      </div>
    </PublicShell>
  );
}
