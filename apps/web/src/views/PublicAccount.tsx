import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Berth,
  WrongSignerError,
  billingOf,
  fixedPlanBill,
  fixedPlanOwning,
  fixedPlanRefundAt,
  type FixedPlanBill,
  type FixedPlanTerms,
  isDepositAddress,
  isInvoiceId,
  parseDepositAddress,
  type Account,
  type Billing,
  type WalletCall,
  type Subscription,
} from '@berth/sdk';
import { periodText } from '../plan';
import { PLAN_CODE } from '../plan-code';
import { NETWORK, XLM } from '../sandbox';
import { SignerClock, SignerPick, SignerSending, ownSandbox, type Signer } from '../signer';
import { useRunsBerth } from '../trust';
import {
  Chip,
  TokenSelect,
  explain,
  money,
  parseAmount,
  short,
  tokenName,
  tokenStanding,
  useTokenNames,
} from '../ui';
import { PublicShell } from './PublicPay';
import { when } from './PublicSubscribe';

interface Row {
  number: number;
  subscription: Subscription;
  /** The period the ledger's clock is in and what was charged in it. */
  billing: Billing;
  /** Why nothing more can be charged under it, when that is so. */
  ended?: string;
  /** The plan that binds the merchant, when the merchant account is owned by one, and what it holds about this subscription. */
  plan?: Bound;
}

/** A merchant bound by a plan, as one subscription sees it. */
interface Bound {
  plan: string;
  terms: FixedPlanTerms;
  bill: FixedPlanBill;
  /** Unix time until which the latest charge can be taken back; 0 when it cannot. */
  undoUntil: number;
  /** What cancelling at the ledger's time would return of the latest charge. */
  refund: bigint;
  /** The latest time a pause may run to; 0 when none is allowed now. */
  pauseUntil: number;
}

/** What the plan lets the subscriber do about this subscription at `now`. */
function boundBy(
  plan: string,
  terms: FixedPlanTerms,
  bill: FixedPlanBill,
  s: Subscription,
  now: number,
): Bound {
  const undoUntil =
    bill.held && bill.undoable && now < bill.at + terms.undoSeconds ? bill.at + terms.undoSeconds : 0;
  const due = bill.at === 0 ? Number(s.period_start) + terms.trialSeconds : bill.from + terms.periodSeconds;
  const latest = due + terms.maxPauseSeconds;
  return {
    plan,
    terms,
    bill,
    undoUntil,
    refund: fixedPlanRefundAt(terms, bill, now),
    pauseUntil: terms.maxPauseSeconds > 0 && latest > now + 60 ? latest : 0,
  };
}

interface State {
  account: Account;
  /** By token: XLM, and every token a subscription of the account is in. */
  balances: Record<string, bigint>;
  rows: Row[];
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Why nothing more can be charged under a subscription; undefined while something can. */
function endOf(s: Subscription, account: Account, now: bigint): string | undefined {
  if (!s.active) return 'cancelled';
  if (s.expires_at !== 0n && now > s.expires_at) return 'expired';
  if (account.owner !== s.owner || account.handovers !== s.handovers) return 'the account changed owner';
  if (s.max_total !== 0n && s.charged_total >= s.max_total) return 'its total was reached';
  return undefined;
}

/**
 * What an account holds and what it has agreed to, for its owner: every
 * subscription with its limit and what was charged, a way to end each one
 * and a way to take the money out. Anyone with the address can read it,
 * as anyone can read the ledger; only the owner's wallet can change
 * anything. It works for any Berth deployment on testnet, and asks a wallet
 * to sign only for a contract that runs this site's Berth code.
 */
export function PublicAccount({ address }: { address: string }) {
  const parsed = useMemo(() => {
    try {
      const found = isDepositAddress(address) ? parseDepositAddress(address) : undefined;
      return found && found.id !== 0n && !isInvoiceId(found.id) ? found : undefined;
    } catch {
      return undefined;
    }
  }, [address]);
  if (!parsed) {
    return (
      <PublicShell>
        <div className="pub-card">
          <h1>This is not the address of an account</h1>
          <p className="lead">
            The link should end in the account’s own address, which starts with W and is 69 characters long.
            This one does not parse: <code className="mono wrap">{address || '(empty)'}</code>
          </p>
        </div>
      </PublicShell>
    );
  }
  return <Owned address={address} contractId={parsed.contractId} id={parsed.id} />;
}

function Owned({ address, contractId, id }: { address: string; contractId: string; id: bigint }) {
  const berth = useMemo(() => new Berth({ contractId, network: NETWORK }), [contractId]);
  const genuine = useRunsBerth(contractId);
  const [state, setState] = useState<State | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [signer, setSigner] = useState<Signer | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [signed, setSigned] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  const [ending, setEnding] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const [chosen, setChosen] = useState(XLM);
  const sandboxTokens = useMemo(() => ownSandbox(contractId)?.tokens ?? [], [contractId]);

  const read = useCallback(async (): Promise<State | null> => {
    const [account, subscriptions, now] = await Promise.all([
      berth.account(id),
      berth.subscriptions(id),
      berth.ledgerTime(),
    ]);
    if (!account) return null;
    const tokens = [...new Set([XLM, ...sandboxTokens, ...subscriptions.map((s) => s.subscription.token)])];
    const held = await Promise.all(tokens.map((token) => berth.balance(id, token)));
    // A merchant account owned by a plan is bound by it; what the plan allows the subscriber is shown with the subscription.
    const merchants = [
      ...new Set(subscriptions.filter((s) => s.subscription.active).map((s) => s.subscription.merchant)),
    ];
    const plans = new Map<bigint, { plan: string; terms: FixedPlanTerms }>();
    await Promise.all(
      merchants.map(async (merchant) => {
        const owner = (await berth.account(merchant))?.owner;
        const found = owner
          ? await fixedPlanOwning(NETWORK, {
              berth: contractId,
              account: merchant,
              owner,
              planCode: PLAN_CODE,
            }).catch(() => undefined)
          : undefined;
        if (found) plans.set(merchant, found);
      }),
    );
    const bound = new Map<number, Bound>();
    await Promise.all(
      subscriptions.map(async ({ number, subscription }) => {
        const of = subscription.active ? plans.get(subscription.merchant) : undefined;
        if (!of || of.terms.token !== subscription.token) return;
        const bill = await fixedPlanBill(NETWORK, of.plan, id, number).catch(() => undefined);
        if (bill) bound.set(number, boundBy(of.plan, of.terms, bill, subscription, Number(now)));
      }),
    );
    return {
      account,
      balances: Object.fromEntries(tokens.map((token, i) => [token, held[i]!])),
      rows: subscriptions
        .map(({ number, subscription }) => ({
          number,
          subscription,
          billing: billingOf(subscription, subscription.limit, now),
          ended: endOf(subscription, account, now),
          plan: bound.get(number),
        }))
        .reverse(),
    };
  }, [berth, id, sandboxTokens, contractId]);

  const busyNow = useRef(false);
  busyNow.current = busy !== null;
  useEffect(() => {
    let live = true;
    const look = async () => {
      if (busyNow.current) return;
      try {
        const now = await read();
        if (!live || busyNow.current) return;
        setState(now);
        setProblem(null);
      } catch (error) {
        if (live) setProblem(explain(error));
      }
    };
    void look();
    const timer = setInterval(() => void look(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [read]);

  const tokens = Object.keys(state?.balances ?? { [XLM]: 0n });
  useTokenNames(tokens);
  const token = tokens.includes(chosen) ? chosen : XLM;
  const balance = state?.balances[token] ?? 0n;
  // What was said about one wallet's action is not left on screen for another wallet.
  const signerAddress = signer?.address;
  useEffect(() => setNote(null), [signerAddress]);
  const isOwner = signer !== null && state?.account.owner === signer.address;
  const with_ = signer?.asks ? ` with ${signer.name}` : '';

  /**
   * Makes one call as the owner, then reads until the ledger shows what it
   * did. Resolves to true when the call was made.
   */
  const act = async (
    key: string,
    call: WalletCall,
    done: string,
    shows: (now: State) => boolean,
  ): Promise<boolean> => {
    if (busy !== null || !signer || !isOwner || genuine !== true) return false;
    setBusy(key);
    setSigned(false);
    setNote(null);
    try {
      let hash: string;
      try {
        hash = await signer.send(call, undefined, () => setSigned(true));
      } catch (error) {
        setNote({
          ok: false,
          text:
            error instanceof WrongSignerError
              ? `This needs the signature of ${error.needed.map((who) => short(who)).join(' and ')}, not of the connected address. Nothing was sent.`
              : explain(error),
        });
        return false;
      }
      // The call is on the ledger. From here on nothing that goes wrong is a
      // failure of the call, only of reading what it did.
      let said = done;
      try {
        // The server may answer from a ledger before the one that took the call.
        let now = await read();
        for (let tries = 0; tries < 8 && now && !shows(now); tries += 1) {
          await pause(1500);
          now = await read();
        }
        setState(now);
      } catch {
        said = `${done} The page could not read the contract just now and shows the change as soon as it can.`;
      }
      setNote({ ok: true, text: said, hash });
      return true;
    } finally {
      setBusy(null);
      setSigned(false);
      setEnding(null);
    }
  };

  const end = (row: Row) =>
    act(
      `end-${row.number}`,
      { call: 'cancel_subscription', payer: id, number: row.number },
      `Subscription ${id.toString()}/${row.number} is ended. Nothing more can be charged under it.`,
      (now) => now.rows.find((r) => r.number === row.number)?.subscription.active === false,
    );
  const undo = (row: Row) =>
    row.plan &&
    act(
      `undo-${row.number}`,
      { call: 'plan_undo', plan: row.plan.plan, payer: id, number: row.number },
      `The last charge of ${money(row.plan.bill.amount, row.subscription.token)} is back in this account, and subscription ${id.toString()}/${row.number} is ended.`,
      (now) => now.rows.find((r) => r.number === row.number)?.subscription.active === false,
    );
  const cancelPlan = (row: Row) =>
    row.plan &&
    act(
      `plan-cancel-${row.number}`,
      { call: 'plan_cancel', plan: row.plan.plan, payer: id, number: row.number },
      `Subscription ${id.toString()}/${row.number} is ended, and the plan returned to this account the share of the last charge that paid for time not used.`,
      (now) => now.rows.find((r) => r.number === row.number)?.subscription.active === false,
    );
  const pauseBilling = (row: Row, until: number) =>
    row.plan &&
    act(
      `pause-${row.number}`,
      { call: 'plan_pause', plan: row.plan.plan, payer: id, number: row.number, until },
      until === 0
        ? `The pause of subscription ${id.toString()}/${row.number} is over.`
        : `Nothing is billed under subscription ${id.toString()}/${row.number} until ${when(BigInt(until))}.`,
      (now) => (now.rows.find((r) => r.number === row.number)?.plan?.bill.pausedUntil ?? -1) === until,
    );
  const typed = parseAmount(amount);
  /** A token this page cannot identify is not one it asks a wallet to sign for. */
  const known = tokenStanding(token) === 'asset';
  const takeOut = () =>
    known &&
    typed !== undefined &&
    typed > 0n &&
    typed <= balance &&
    act(
      'withdraw',
      { call: 'withdraw', id, token, to: signer!.address, amount: typed },
      `${money(typed, token)} was sent to your wallet.`,
      (now) => (now.balances[token] ?? 0n) <= balance - typed,
    ).then((made) => made && setAmount(''));

  if (genuine === false) {
    return (
      <PublicShell>
        <div className="pub-card">
          <h1>This address is not an account this site can show</h1>
          <p className="lead" data-refused="contract">
            The contract in this address, <span className="mono">{short(contractId, 5, 5)}</span>, does not
            run the Berth code this site was built with, or nothing is deployed there. The page cannot tell
            what a call to it would do, so it shows nothing from it and asks no wallet to sign anything.
          </p>
          {note && !note.ok && <p className="error">{note.text}</p>}
        </div>
      </PublicShell>
    );
  }
  if (state === undefined) {
    return (
      <PublicShell contractId={contractId}>
        <div className="pub-card">
          <p className="lead">Reading the account from the ledger…</p>
          {problem && <p className="pub-foot">Could not read it, trying again: {problem}</p>}
        </div>
      </PublicShell>
    );
  }
  if (state === null) {
    return (
      <PublicShell contractId={contractId}>
        <div className="pub-card">
          <h1>No such account</h1>
          <p className="lead">
            Account {id.toString()} does not exist in contract{' '}
            <span className="mono">{short(contractId, 5, 5)}</span>.
          </p>
        </div>
      </PublicShell>
    );
  }

  return (
    <PublicShell contractId={contractId}>
      <div className="pub-card pub-wide account">
        <span className="eyebrow">
          Account {id.toString()} · contract {short(contractId, 5, 5)}
        </span>
        <h1>Account {id.toString()}</h1>
        <dl className="facts">
          {tokens.map((t) => (
            <div key={t}>
              <dt>holds, {tokenName(t)}</dt>
              <dd data-balance={tokenName(t)}>{money(state.balances[t] ?? 0n, t)}</dd>
            </div>
          ))}
          <div>
            <dt>owner</dt>
            <dd className="mono" title={state.account.owner}>
              {short(state.account.owner, 5, 5)}
            </dd>
          </div>
        </dl>
        <p className="hint">
          Money comes in through the account’s own address:{' '}
          <a className="link" href={`#/pay/${address}`}>
            add money from any wallet ↗
          </a>
          . Only the owner’s wallet can take it out or agree to a subscription.
        </p>

        <h2 className="pub-h2">Subscriptions</h2>
        {state.rows.length === 0 && <p className="hint">This account has not agreed to any subscription.</p>}
        <ul className="account-subs">
          {state.rows.map((row) => {
            const s = row.subscription;
            const show = (units: bigint) => money(units, s.token);
            const active = row.ended === undefined;
            return (
              <li key={row.number} data-subscription={`${id.toString()}/${row.number}`}>
                <div className="account-sub-head">
                  <strong>
                    {id.toString()}/{row.number} · to account {s.merchant.toString()}
                  </strong>
                  {active ? <Chip tone="ok">active</Chip> : <Chip tone="mute">ended: {row.ended}</Chip>}
                </div>
                <dl className="facts">
                  <div>
                    <dt>limit</dt>
                    <dd>
                      {show(s.limit)} every {periodText(Number(s.period))}
                    </dd>
                  </div>
                  <div>
                    <dt>charged this period</dt>
                    <dd>{show(row.billing.charged)}</dd>
                  </div>
                  <div>
                    <dt>charged in all</dt>
                    <dd>
                      {show(s.charged_total)}
                      {s.max_total > 0n ? ` of at most ${show(s.max_total)}` : ''}
                    </dd>
                  </div>
                  {active && (
                    <div>
                      <dt>this period ends</dt>
                      <dd>{when(row.billing.periodEnd)}</dd>
                    </div>
                  )}
                </dl>
                {active && row.plan && (
                  <div className="account-plan" data-plan={row.plan.plan}>
                    <p className="hint">
                      This merchant is bound by a plan, a contract that owns its account: it bills{' '}
                      <b>
                        {show(row.plan.terms.price)} every {periodText(row.plan.terms.periodSeconds)}
                      </b>{' '}
                      and nothing else, and its own key cannot charge.
                      {row.plan.terms.nextFrom
                        ? ` From ${when(BigInt(row.plan.terms.nextFrom))} the price is ${show(row.plan.terms.nextPrice ?? 0n)}.`
                        : ''}
                      {row.plan.bill.at > 0
                        ? ` The last charge was ${show(row.plan.bill.amount)} on ${when(BigInt(row.plan.bill.at))}.`
                        : ' Nothing has been billed yet.'}
                      {row.plan.undoUntil
                        ? ` You can take it back in full until ${when(BigInt(row.plan.undoUntil))}.`
                        : row.plan.refund > 0n
                          ? ` If you cancel now, about ${show(row.plan.refund)} of it comes back to this account: the share that pays for time you have not used. It grows smaller as the period passes.`
                          : ''}
                      {row.plan.bill.pausedUntil * 1000 > Date.now()
                        ? ` Billing is paused until ${when(BigInt(row.plan.bill.pausedUntil))}.`
                        : ''}
                    </p>
                    {isOwner && (
                      <div className="account-sub-act">
                        {row.plan.undoUntil > 0 && (
                          <button
                            type="button"
                            className="btn btn-plain btn-small"
                            data-action={`undo-${row.number}`}
                            disabled={busy !== null}
                            aria-busy={busy === `undo-${row.number}`}
                            onClick={() => void undo(row)}
                          >
                            {busy === `undo-${row.number}` && <span className="spinner" aria-hidden />}
                            Take the last charge back and leave{with_}
                          </button>
                        )}
                        {row.plan.undoUntil === 0 && row.plan.refund > 0n && (
                          <button
                            type="button"
                            className="btn btn-plain btn-small"
                            data-action={`plan-cancel-${row.number}`}
                            disabled={busy !== null}
                            aria-busy={busy === `plan-cancel-${row.number}`}
                            onClick={() => void cancelPlan(row)}
                          >
                            {busy === `plan-cancel-${row.number}` && <span className="spinner" aria-hidden />}
                            Cancel and get the unused share back{with_}
                          </button>
                        )}
                        {row.plan.bill.pausedUntil * 1000 > Date.now() ? (
                          <button
                            type="button"
                            className="btn btn-plain btn-small"
                            data-action={`resume-${row.number}`}
                            disabled={busy !== null}
                            aria-busy={busy === `pause-${row.number}`}
                            onClick={() => void pauseBilling(row, 0)}
                          >
                            End the pause
                          </button>
                        ) : (
                          row.plan.pauseUntil > 0 && (
                            <button
                              type="button"
                              className="btn btn-plain btn-small"
                              data-action={`pause-${row.number}`}
                              disabled={busy !== null}
                              aria-busy={busy === `pause-${row.number}`}
                              onClick={() => void pauseBilling(row, row.plan!.pauseUntil)}
                            >
                              {busy === `pause-${row.number}` && <span className="spinner" aria-hidden />}
                              Pause billing until {when(BigInt(row.plan.pauseUntil))}
                            </button>
                          )
                        )}
                      </div>
                    )}
                  </div>
                )}
                {active && isOwner && (
                  <div className="account-sub-act">
                    {ending === row.number ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-danger btn-small"
                          data-action={`end-${row.number}-yes`}
                          disabled={busy !== null}
                          aria-busy={busy === `end-${row.number}`}
                          onClick={() => void end(row)}
                        >
                          {busy === `end-${row.number}` && <span className="spinner" aria-hidden />}
                          End it for good{with_}
                        </button>
                        <button
                          type="button"
                          className="link"
                          disabled={busy !== null}
                          onClick={() => setEnding(null)}
                        >
                          keep it
                        </button>
                        <span className="hint">An ended subscription cannot be started again.</span>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-plain btn-small"
                        data-action={`end-${row.number}`}
                        disabled={busy !== null}
                        onClick={() => setEnding(row.number)}
                      >
                        End this subscription
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        <h2 className="pub-h2">Change something</h2>
        {genuine === undefined && <p className="pub-foot">Checking the contract in this address…</p>}
        {genuine && (
          <SignerPick contractId={contractId} signer={signer} onChange={setSigner} locked={busy !== null} />
        )}
        {signer && !isOwner && (
          <p className="error">
            This account belongs to <span className="mono">{short(state.account.owner, 5, 5)}</span>, not to
            the connected address. Connect that wallet to end a subscription or take money out.
          </p>
        )}
        {isOwner && (
          <div className="account-out">
            <span className="who">take money out, to your wallet</span>
            <div className="sub-act">
              <input
                className="sub-amount"
                aria-label="Amount to take out"
                inputMode="decimal"
                placeholder={money(balance, token)}
                value={amount}
                disabled={busy !== null}
                onChange={(e) => setAmount(e.target.value)}
              />
              {tokens.length > 1 && <TokenSelect tokens={tokens} value={token} onChange={setChosen} />}
              <button
                type="button"
                className="btn btn-plain"
                data-action="account-withdraw"
                disabled={busy !== null || !known || typed === undefined || typed <= 0n || typed > balance}
                aria-busy={busy === 'withdraw'}
                onClick={() => void takeOut()}
              >
                {busy === 'withdraw' && <span className="spinner" aria-hidden />}
                Take out{with_}
              </button>
              <button
                type="button"
                className="link"
                disabled={busy !== null || balance === 0n}
                onClick={() => setAmount(money(balance, token).split(' ')[0]!)}
              >
                all of it
              </button>
            </div>
            {typed !== undefined && typed > balance && (
              <p className="hint">The account holds {money(balance, token)}.</p>
            )}
            {!known && (
              <p className="hint" data-refused="token">
                {tokenStanding(token) === 'unread'
                  ? 'Checking this token…'
                  : 'This token is not XLM or another Stellar asset this page can identify. Taking it out would run its own code under your signature, so the page does not ask a wallet to sign for it.'}
              </p>
            )}
            <p className="hint">
              A plan whose price is not in the account when its period comes goes past due, and the merchant
              may end it after a while. Nothing is owed later for a period that was not charged.
            </p>
          </div>
        )}
        {signer?.asks && busy !== null && !signed && <SignerClock name={signer.name} />}
        {signer && busy !== null && signed && <SignerSending name={signer.name} />}
        {note && (
          <p className={note.ok ? 'notice notice-ok' : 'error'}>
            {note.text}{' '}
            {note.hash && (
              <a className="link" href={NETWORK.explorerTx(note.hash)} target="_blank" rel="noreferrer">
                transaction ↗
              </a>
            )}
          </p>
        )}
        {problem && <p className="pub-foot">Last read failed, trying again: {problem}</p>}
      </div>
    </PublicShell>
  );
}
