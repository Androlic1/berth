import { useCallback, useEffect, useRef, useState } from 'react';
import { WrongSignerError, tokenBalance, nativeToken, type WalletCall } from '@berth/sdk';
import { feeText } from '../fees';
import { periodText } from '../plan';
import { OFFERED_PLACE, signerMaySign, type Place } from '../places';
import { SignerClock, SignerPick, SignerSending, type Signer } from '../signer';
import { readPlace, standing, type Row, type State } from '../subscriptions';
import { Tx, explain, money, short } from '../ui';
import { PublicShell } from './PublicPay';
import { when } from './PublicSubscribe';

/**
 * My subscriptions on mainnet: one small standing plan, subscribed to,
 * billed and cancelled with the visitor's own wallet and real XLM.
 *
 * Nothing on this page makes or keeps a key. Every call is built for the
 * connected wallet, shown by it and signed in it; `signerMaySign` refuses
 * anything else before a transaction is built, and the wallet layer does
 * not put a call to the wallet whose fee is above 1 XLM.
 */

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** What a wallet should hold for one run: the network's reserve, the price and the fees. */
const NEEDED = 15_000_000n;
const LIMITS = 'https://github.com/Androlic1/berth/blob/main/docs/LIMITS.md';

/** The two networks "My subscriptions" can be read on. */
export function NetworkSwitch(props: { here: 'testnet' | 'mainnet' }) {
  const tab = (id: 'testnet' | 'mainnet', href: string, label: string) => (
    <a
      className={props.here === id ? 'net-tab net-tab-on' : 'net-tab'}
      href={href}
      aria-current={props.here === id ? 'page' : undefined}
      data-net={id}
    >
      {label}
    </a>
  );
  return (
    <nav className="net-switch" aria-label="Network" data-net-switch>
      {tab('testnet', '#/mine', 'Testnet · test money')}
      {tab('mainnet', '#/mainnet', 'Mainnet · real XLM')}
    </nav>
  );
}

/** What is said in place of the page while no plan is recorded on mainnet. */
export const NOT_ON_MAINNET =
  'Nothing is offered on mainnet yet. The Berth contract is deployed there, but the demo plan is not, so this page asks no wallet for anything. Everything can be tried on testnet with test money.';

/** True once there is something to do on mainnet. */
export const MAINNET_OFFERED = OFFERED_PLACE?.plan !== undefined;

/** The card under "Try more" on the first page: the way to the mainnet page, or why there is none yet. */
export function MainnetCard() {
  const place = OFFERED_PLACE;
  return (
    <div className="live-card" data-live-mainnet={place?.plan ? 'on' : 'off'}>
      {place?.plan ? (
        <>
          <p>
            This is real money, kept tiny on purpose: {money(place.plan.price, nativeToken(place.network))}{' '}
            every {periodText(place.plan.periodSeconds)}, plus the network’s fee for each signature. The
            contracts are not audited. Only your own wallet signs; no test key is used there.
          </p>
          <div className="hero-cta">
            <a className="btn btn-plain" href="#/mainnet">
              Open My subscriptions on mainnet
            </a>
          </div>
        </>
      ) : (
        <p>{NOT_ON_MAINNET}</p>
      )}
    </div>
  );
}

export function Real() {
  const place = OFFERED_PLACE;
  if (!place?.plan) {
    return (
      <PublicShell network="mainnet">
        <div className="pub-card pub-wide mine" data-real="absent">
          <span className="eyebrow">Stellar mainnet</span>
          <h1>My subscriptions</h1>
          <NetworkSwitch here="mainnet" />
          <p className="lead" data-real-absent>
            {NOT_ON_MAINNET}
          </p>
          <a className="btn btn-primary" href="#/mine">
            Open My subscriptions on testnet
          </a>
        </div>
      </PublicShell>
    );
  }
  return <RealPlan place={place} plan={place.plan} />;
}

type Step = 'open' | 'deposit' | 'subscribe' | 'bill' | 'cancel';
const ORDER: Step[] = ['open', 'deposit', 'subscribe', 'bill', 'cancel'];

function RealPlan(props: { place: Place; plan: NonNullable<Place['plan']> }) {
  const { place, plan } = props;
  const XLM = nativeToken(place.network);
  const [signer, setSigner] = useState<Signer | null>(null);
  const [state, setState] = useState<State>();
  const [wallet, setWallet] = useState<bigint>();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [signed, setSigned] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [log, setLog] = useState<{ what: string; hash: string }[]>([]);
  const [, setTick] = useState(0);
  // True once the subscription to the demo plan was cancelled here, until the visitor asks to run it again.
  const [finished, setFinished] = useState(false);
  const owner = signer?.address;

  const read = useCallback(
    async (of: string) => {
      const [now, holds] = await Promise.all([
        readPlace(place, of),
        tokenBalance(place.network, XLM, of).catch(() => undefined),
      ]);
      return { now, holds };
    },
    [place, XLM],
  );

  const busyNow = useRef(false);
  busyNow.current = busy !== null;
  useEffect(() => {
    setState(undefined);
    setWallet(undefined);
    if (!owner) return;
    let live = true;
    const look = () =>
      read(owner).then(
        ({ now, holds }) => {
          if (!live || busyNow.current) return;
          setState(now);
          setWallet(holds);
          setProblem(null);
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
  }, [owner, read]);

  const now = state ? state.ledgerNow + Math.floor((Date.now() - state.readAt) / 1000) : 0;
  const show = (amount: bigint) => money(amount, XLM);
  const price = show(plan.price);
  const every = periodText(plan.periodSeconds);

  // Where this wallet stands with the demo plan.
  const account = state?.accounts[0];
  const balance = account?.balances[XLM] ?? 0n;
  const row = state?.rows.find((r) => r.subscription.merchant === plan.account && r.plan);
  const billed = row?.plan?.bill.held === true;
  const at = row ? standing(row, now) : undefined;
  const next: Step | 'wait' | undefined = !state
    ? undefined
    : !account
      ? 'open'
      : !row
        ? balance < plan.price
          ? 'deposit'
          : 'subscribe'
        : billed
          ? 'cancel'
          : at && at.due > now
            ? 'wait'
            : balance < plan.price
              ? 'deposit'
              : 'bill';

  /** What each signature moves, said before it is asked for. */
  const asks: Record<Step, { title: string; sign: string; moves: string; done: string }> = {
    open: {
      title: 'Open an account in the contract',
      sign: 'open an account',
      moves: 'Moves no money. The account is a number in the contract that belongs to your wallet.',
      done: 'Your account in the contract is open.',
    },
    deposit: {
      title: `Pay ${price} into your account`,
      sign: `pay ${price} in`,
      moves: `${price} leaves your wallet and is held by the contract for your account. You can take it out again below until it is billed.`,
      done: `${price} is in your account.`,
    },
    subscribe: {
      title: `Subscribe: at most ${price} every ${every}`,
      sign: 'subscribe',
      moves: `Moves no money. It signs a limit: the plan may take at most ${price} every ${every} from your account, and nothing above it, ever.`,
      done: 'You are subscribed. The plan can bill its price now.',
    },
    bill: {
      title: `Bill ${price}`,
      sign: `bill ${price}`,
      moves: `The plan takes its price, ${price}, from your account. Anyone can send this call; here your wallet does, and pays only the fee.`,
      done: `The plan billed ${price}. What cancelling returns is counted down below.`,
    },
    cancel: {
      title: 'Cancel and get the unused part back',
      sign: 'cancel',
      moves: `Ends the subscription. The plan sends the unused share of the ${every}${at && at.refund > 0n ? `, about ${show(at.refund)},` : ''} to your wallet in the same transaction. The merchant is not asked.`,
      done: 'The subscription is ended and the unused share is back in your wallet.',
    },
  };
  const feeOf = (step: Step): bigint | undefined => place.fees?.[step];
  const known = ORDER.map(feeOf).filter((fee): fee is bigint => fee !== undefined);
  const allFees = known.length === ORDER.length ? known.reduce((sum, fee) => sum + fee, 0n) : undefined;

  /** Sends one call with the connected wallet and reads the ledger until it shows what the call did. */
  const act = async (
    key: string,
    what: string,
    call: WalletCall,
    done: string,
    shows: (now: State) => boolean,
  ) => {
    if (busy !== null || !signer || !owner) return;
    setBusy(key);
    setSigned(false);
    setNote(null);
    try {
      let hash: string;
      try {
        // Where money is real only a wallet that shows the call to its owner signs.
        signerMaySign(place, { name: signer.name, local: !signer.asks });
        hash = await signer.send(call, undefined, () => setSigned(true));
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
      setLog((before) => [...before, { what, hash }]);
      let said = done;
      try {
        let got = await read(owner);
        for (let tries = 0; tries < 8 && !shows(got.now); tries += 1) {
          await pause(1500);
          got = await read(owner);
        }
        setState(got.now);
        setWallet(got.holds);
      } catch {
        said = `${done} The page could not read the ledger just now and shows the change as soon as it can.`;
      }
      setNote({ ok: true, text: said });
    } finally {
      setBusy(null);
      setSigned(false);
    }
  };

  const has = (merchant: bigint, wanted: (r: Row) => boolean) => (got: State) =>
    got.rows.some((r) => r.subscription.merchant === merchant && wanted(r));
  const run = (step: Step) => {
    const { title, done } = asks[step];
    if (step === 'open')
      return act(step, title, { call: 'open_account' }, done, (got) => got.accounts.length > 0);
    if (!account) return;
    if (step === 'deposit')
      return act(
        step,
        title,
        { call: 'deposit', to: account.id, token: XLM, amount: plan.price },
        done,
        (got) => (got.accounts[0]?.balances[XLM] ?? 0n) >= balance + plan.price,
      );
    if (step === 'subscribe')
      return act(
        step,
        title,
        {
          call: 'subscribe',
          payer: account.id,
          merchant: plan.account,
          token: XLM,
          limit: plan.price,
          periodSeconds: plan.periodSeconds,
        },
        done,
        has(plan.account, () => true),
      );
    if (!row) return;
    if (step === 'bill')
      return act(
        step,
        title,
        { call: 'plan_bill', plan: plan.plan, payer: row.account, number: row.number },
        done,
        has(plan.account, (r) => r.plan?.bill.held === true),
      );
    return cancel(row);
  };
  const cancel = (of: Row) =>
    act(
      `cancel-${of.account}-${of.number}`,
      `Cancel subscription ${of.account}/${of.number}`,
      of.plan
        ? { call: 'plan_cancel', plan: of.plan.plan, payer: of.account, number: of.number, toWallet: true }
        : { call: 'cancel_subscription', payer: of.account, number: of.number },
      of.plan
        ? asks.cancel.done
        : `Subscription ${of.account}/${of.number} is ended. Nothing more can be charged under it.`,
      (got) => {
        const gone = !got.rows.some((r) => r.account === of.account && r.number === of.number);
        if (gone && of.subscription.merchant === plan.account) setFinished(true);
        return gone;
      },
    );
  const takeOut = (id: bigint, amount: bigint) =>
    act(
      `out-${id}`,
      `Take ${show(amount)} out of account ${id}`,
      { call: 'withdraw', id, token: XLM, to: owner!, amount },
      `${show(amount)} is back in your wallet.`,
      (got) => (got.accounts.find((a) => a.id === id)?.balances[XLM] ?? 0n) === 0n,
    );

  const paid = billed || next === 'wait';
  const doneOf: Record<Step, boolean> = {
    open: account !== undefined,
    deposit: account !== undefined && (balance >= plan.price || paid),
    subscribe: row !== undefined,
    bill: paid,
    cancel: false,
  };
  return (
    <PublicShell network={place.rehearsal ? 'testnet' : 'mainnet'}>
      <div className="pub-card pub-wide mine real" data-real={place.rehearsal ? 'rehearsal' : 'mainnet'}>
        <span className="eyebrow">{place.rehearsal ? 'Stellar testnet' : 'Stellar mainnet · real XLM'}</span>
        <h1>My subscriptions</h1>
        <NetworkSwitch here="mainnet" />
        {place.rehearsal && (
          <p className="notice" data-real-rehearsal>
            This build runs the mainnet page against a plan on testnet, to test it. No real money moves here.
          </p>
        )}

        <div className="notice real-notice" data-real-notice>
          <strong>This is real money, kept tiny on purpose.</strong>
          <ul>
            <li>
              One demo plan: <strong>{price}</strong> every {every}. That is all this page asks you to pay in.
            </li>
            <li>
              Each signature also pays the network a fee
              {allFees !== undefined
                ? `, about ${feeText(allFees)} XLM for all five`
                : ', a few tenths of an XLM in all'}
              : more than the price itself. The fee is shown before you sign, and this page does not ask your
              wallet for any call above 1 XLM.
            </li>
            <li>
              The contracts are <strong>not audited</strong>. Do not put in more than the page asks for. Only
              your own wallet signs; this page makes and keeps no key.
            </li>
            <li>
              While you stay subscribed, anyone can bill {price} once every {every}, as long as your account
              in the contract holds it. Cancel at the end and nothing more can be charged.
            </li>
          </ul>
          <a className="link" href={LIMITS} target="_blank" rel="noreferrer">
            All limits ↗
          </a>
        </div>

        <SignerPick
          contractId={place.contract}
          network={place.network}
          signer={signer}
          onChange={(nextSigner) => {
            setNote(null);
            setLog([]);
            setFinished(false);
            setSigner(nextSigner);
          }}
          locked={busy !== null}
        />
        {!signer && (
          <p className="hint">
            The wallet must be on {place.rehearsal ? 'testnet' : 'mainnet'} and hold about 1 XLM more than the
            1 XLM the network keeps in every account.
          </p>
        )}

        {note && (
          <p className={note.ok ? 'notice notice-ok' : 'error'} role="status" data-real-note>
            {note.text}
          </p>
        )}
        {busy && signer?.asks && !signed && <SignerClock name={signer.name} />}
        {busy && signer && signed && <SignerSending name={signer.name} />}

        {signer && !state && (
          <p className="hint">
            Reading what {short(signer.address)} has in the contract…
            {problem && ` Could not read it, trying again: ${problem}`}
          </p>
        )}

        {signer && state && (
          <>
            <p className="hint" data-real-wallet>
              {wallet !== undefined && `Your wallet holds ${show(wallet)}. `}
              {account
                ? `Your account in the contract is number ${account.id} and holds ${show(balance)}.`
                : 'This wallet has no account in the contract yet.'}
            </p>

            {wallet !== undefined && wallet < NEEDED && !row && (
              <p className="error" data-real-low>
                {wallet === 0n
                  ? `This address holds no XLM on ${place.network.name}. Check that the wallet is on ${place.network.name}.`
                  : 'This wallet holds little.'}{' '}
                One run needs about 1.5 XLM in the wallet: the 1 XLM the network keeps in every account,{' '}
                {price} for the plan and the fees.
              </p>
            )}
            <ol className="steps real-steps" data-real-steps>
              {ORDER.map((step, i) => {
                const here = !finished && next === step;
                const done = finished || (!here && doneOf[step]);
                const fee = feeOf(step);
                return (
                  <li
                    key={step}
                    className={done ? 'step step-done' : here ? 'step step-running' : 'step'}
                    data-real-step={step}
                    data-state={done ? 'done' : here ? 'next' : 'later'}
                  >
                    <span className="step-mark">{done ? '✓' : i + 1}</span>
                    <span>
                      {asks[step].title}
                      {here && (
                        <span className="real-ask" data-real-ask>
                          <span>
                            <strong>Real XLM.</strong> {asks[step].moves}
                          </span>
                          <span>
                            Network fee:{' '}
                            {fee !== undefined
                              ? `about ${feeText(fee)} XLM when it was last measured`
                              : 'a few hundredths of an XLM'}
                            ; the exact fee is shown here and in your wallet before you confirm.
                          </span>
                          <button
                            type="button"
                            className="btn btn-primary"
                            data-action={`real-${step}`}
                            disabled={busy !== null}
                            aria-busy={busy === step}
                            onClick={() => void run(step)}
                          >
                            {busy === step && <span className="spinner" aria-hidden />}
                            Sign with {signer.name}: {asks[step].sign}
                          </button>
                        </span>
                      )}
                      {step === 'bill' && next === 'wait' && at && (
                        <small data-real-wait>
                          This period is paid. The plan can bill again from {when(BigInt(at.due))}.
                        </small>
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>

            {finished && (
              <p className="notice notice-ok" data-real-done>
                All five are done: you subscribed, were billed {price}, cancelled, and the plan sent the
                unused part back. Nothing of yours is left in the contract unless it is listed below.{' '}
                <button
                  type="button"
                  className="link"
                  disabled={busy !== null}
                  onClick={() => setFinished(false)}
                >
                  Run it again
                </button>
              </p>
            )}
            {log.length > 0 && (
              <ul className="real-log" data-real-log>
                {log.map((entry) => (
                  <li key={entry.hash}>
                    {entry.what} <Tx hash={entry.hash} network={place.network} />
                  </li>
                ))}
              </ul>
            )}

            <h2 className="pub-h2">On the ledger now</h2>
            <p className="mine-summary" data-real-summary>
              {state.rows.length === 0
                ? 'This wallet has no active subscription on this contract.'
                : `${state.rows.length} active ${state.rows.length === 1 ? 'subscription' : 'subscriptions'}.`}
              {state.ended > 0 && ` ${state.ended} ended earlier.`}
            </p>
            <ul className="account-subs mine-subs">
              {state.rows.map((r) => {
                const key = `${r.account}/${r.number}`;
                const s = r.subscription;
                const { refund, due } = standing(r, now);
                const acting = busy === `cancel-${r.account}-${r.number}`;
                return (
                  <li key={key} data-real-sub={key}>
                    <div className="account-sub-head">
                      <strong>
                        {r.plan
                          ? `${money(r.plan.terms.price, s.token)} every ${periodText(r.plan.terms.periodSeconds)}`
                          : `Up to ${money(s.limit, s.token)} every ${periodText(Number(s.period))}`}
                      </strong>
                      <span className="mono">subscription {key}</span>
                    </div>
                    <dl className="mine-facts">
                      <div>
                        <dt>Next charge</dt>
                        <dd>
                          {r.plan
                            ? due > now
                              ? `${money(r.plan.terms.price, s.token)} from ${when(BigInt(due))}`
                              : `${money(r.plan.terms.price, s.token)}, due now`
                            : `up to ${money(r.billing.due, s.token)} can be charged now`}
                        </dd>
                      </div>
                      <div>
                        <dt>If you cancel now</dt>
                        <dd data-real-refund>
                          {r.plan && refund > 0n ? (
                            <>
                              <strong>{money(refund, s.token)}</strong> comes back to your wallet at once, for
                              the time you have not used.
                            </>
                          ) : (
                            'nothing more can be charged'
                          )}
                        </dd>
                      </div>
                    </dl>
                    <div className="account-sub-act">
                      <button
                        type="button"
                        className="btn btn-danger btn-small"
                        data-action={`real-cancel-${r.account}-${r.number}`}
                        disabled={busy !== null}
                        aria-busy={acting}
                        onClick={() => void cancel(r)}
                      >
                        {acting && <span className="spinner" aria-hidden />}
                        {r.plan && refund > 0n ? `Cancel and get ${money(refund, s.token)} back` : 'Cancel'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
            {state.accounts
              .filter((a) => (a.balances[XLM] ?? 0n) > 0n)
              .map((a) => (
                <p key={a.id.toString()} className="hint real-out" data-real-out={a.id.toString()}>
                  Account {a.id.toString()} holds {show(a.balances[XLM]!)}.{' '}
                  <button
                    type="button"
                    className="link"
                    data-action={`real-out-${a.id}`}
                    disabled={busy !== null}
                    onClick={() => void takeOut(a.id, a.balances[XLM]!)}
                  >
                    Take it out to your wallet
                  </button>
                </p>
              ))}
          </>
        )}
      </div>
    </PublicShell>
  );
}
