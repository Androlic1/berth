import { useCallback, useEffect, useRef, useState } from 'react';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  Berth,
  WrongSignerError,
  billFixedPlan,
  billingOf,
  buildCall,
  buildPurseCall,
  depositAddress,
  fixedPlanBill,
  fixedPlanOwning,
  fixedPlanRecord,
  fixedPlanRefundAt,
  purseAccountsOf,
  purseAllowance,
  purseBudget,
  purseStopped,
  submitSigned,
  toUnits,
  type Billing,
  type FixedPlanBill,
  type FixedPlanRecord,
  type FixedPlanTerms,
  type PurseBudget,
  type PurseCall,
  type Subscription,
  type WalletCall,
} from '@berth/sdk';
import { periodText } from '../plan';
import { PLAN_CODE } from '../plan-code';
import { PlanRecord } from '../record';
import { PURSE_CODE, REFERENCE_CONTRACT, REFERENCE_PURSE } from '../reference';
import { NETWORK, XLM } from '../sandbox';
import { SignerClock, SignerPick, SignerSending, type Signer } from '../signer';
import { STORY } from '../story';
import {
  Chip,
  How,
  TokenSelect,
  Tx,
  explain,
  money,
  parseAmount,
  short,
  tokenName,
  useTokenNames,
} from '../ui';
import { fundedVisitor, loadVisitor, visitorAccount } from './Live';
import { PublicShell } from './PublicPay';
import { when } from './PublicSubscribe';

/** One subscription of the wallet, with everything the page says about it. */
interface Row {
  account: bigint;
  number: number;
  subscription: Subscription;
  billing: Billing;
  /** Whether a charge is paid from the wallet through the purse, not from a balance paid in ahead. */
  fromWallet: boolean;
  /** The plan that binds the merchant, when the merchant account is owned by one. */
  plan?: { plan: string; terms: FixedPlanTerms; bill: FixedPlanBill; record?: FixedPlanRecord };
}

interface State {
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

const berth = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Everything `owner` has in the contract and in the purse. Nothing here needs a key. */
async function readAll(owner: string): Promise<State> {
  const [ids, ledgerNow, stopped, enrolled] = await Promise.all([
    berth.accountsOf(owner),
    berth.ledgerTime(),
    purseStopped(NETWORK, REFERENCE_PURSE, owner),
    purseAccountsOf(NETWORK, REFERENCE_PURSE, owner),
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
            berth: REFERENCE_CONTRACT,
            account: merchant,
            owner: account.owner,
            planCode: PLAN_CODE,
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
      tokens.map((token) => purseBudget(NETWORK, { purse: REFERENCE_PURSE, wallet: owner, token })),
    ),
    Promise.all(
      tokens.map((token) =>
        purseAllowance(NETWORK, { token, wallet: owner, purse: REFERENCE_PURSE }).catch(() => 0n),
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

/** The test key this browser made on the first page, as something that signs. */
function demoSigner(key: Keypair): Signer {
  const sign = async (built: string, answered?: () => void, beforeSending?: () => Promise<void>) => {
    const tx = TransactionBuilder.fromXDR(built, NETWORK.networkPassphrase);
    tx.sign(key);
    answered?.();
    await beforeSending?.();
    return submitSigned(NETWORK, tx.toXDR());
  };
  const from = key.publicKey();
  return {
    name: 'the test wallet of this browser',
    address: from,
    asks: false,
    send: async (call, beforeSending, answered) =>
      sign(
        await buildCall({ network: NETWORK, contractId: REFERENCE_CONTRACT, from }, call),
        answered,
        beforeSending,
      ),
    sendPurse: async (call, answered) =>
      sign(await buildPurseCall({ network: NETWORK, from, onlyCode: [PURSE_CODE] }, call), answered),
  };
}

/** What cancelling `row` at `now` returns, and when the plan can next bill it. */
function standing(row: Row, now: number) {
  if (!row.plan) return { refund: 0n, whole: false, due: 0 };
  const { terms, bill } = row.plan;
  const refund = fixedPlanRefundAt(terms, bill, now);
  const first = Number(row.subscription.period_start) + terms.trialSeconds;
  const due = Math.max(bill.at === 0 ? first : bill.from + terms.periodSeconds, bill.pausedUntil);
  return { refund, whole: bill.held && bill.undoable && now < bill.at + terms.undoSeconds, due };
}

const PERIODS: [number, string][] = [
  [86_400, 'day'],
  [604_800, '7 days'],
  [2_592_000, '30 days'],
];

/**
 * Everything one wallet is subscribed to in the contract, across merchants,
 * read from the ledger: the price, the next charge, what cancelling now
 * would return, each plan's own record, and the budget and the switch that
 * cover all of it. The wallet is one the visitor connects, or the test key
 * this browser made on the first page.
 */
export function Mine() {
  const [signer, setSigner] = useState<Signer | null>(() => {
    const visitor = loadVisitor();
    return visitor ? demoSigner(Keypair.fromSecret(visitor.secret)) : null;
  });
  const [state, setState] = useState<State>();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [signed, setSigned] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  const [, setTick] = useState(0);
  // What the one-press demo is doing, while it runs.
  const [making, setMaking] = useState<string | null>(null);
  const [limit, setLimit] = useState('5');
  const [every, setEvery] = useState(86_400);
  const [token, setToken] = useState(XLM);
  // Whether the visitor asked for the wallet chooser in place of the test wallet.
  const [picking, setPicking] = useState(false);
  const owner = signer?.address;
  useTokenNames(state?.tokens ?? [XLM]);

  const busyNow = useRef(false);
  busyNow.current = busy !== null;
  useEffect(() => {
    setState(undefined);
    if (!owner) return;
    let live = true;
    const look = () =>
      readAll(owner).then(
        (now) => {
          if (!live || busyNow.current) return;
          setState(now);
          setProblem(null);
        },
        (error: unknown) => live && setProblem(explain(error)),
      );
    void look();
    const again = setInterval(() => !busyNow.current && void look(), 12_000);
    // What cancelling now returns is counted down between two reads.
    const tick = setInterval(() => setTick((n) => n + 1), 1000);
    return () => {
      live = false;
      clearInterval(again);
      clearInterval(tick);
    };
  }, [owner]);

  const now = state ? state.ledgerNow + Math.floor((Date.now() - state.readAt) / 1000) : 0;
  const show = (amount: bigint, of: string) => money(amount, of);

  /** Sends one call and reads the ledger until it shows what the call did. */
  const act = useCallback(
    async (
      key: string,
      send: (answered: () => void) => Promise<string>,
      done: string,
      shows: (now: State) => boolean,
    ) => {
      if (busy !== null || !owner) return;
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
          let read = await readAll(owner);
          for (let tries = 0; tries < 8 && !shows(read); tries += 1) {
            await pause(1500);
            read = await readAll(owner);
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
    [busy, owner],
  );

  const gone = (row: Row) => (read: State) =>
    !read.rows.some((r) => r.account === row.account && r.number === row.number);
  const cancel = (row: Row) => {
    const call: WalletCall = row.plan
      ? {
          call: 'plan_cancel',
          plan: row.plan.plan,
          payer: row.account,
          number: row.number,
          toWallet: row.fromWallet,
        }
      : { call: 'cancel_subscription', payer: row.account, number: row.number };
    const { refund } = standing(row, now);
    const where = row.fromWallet ? 'your wallet' : `account ${row.account}`;
    return act(
      `cancel-${row.account}-${row.number}`,
      (answered) => signer!.send(call, undefined, answered),
      row.plan && refund > 0n
        ? `Subscription ${row.account}/${row.number} is ended. The plan returned the unused share of the last charge, about ${show(refund, row.subscription.token)}, to ${where} in the same transaction.`
        : `Subscription ${row.account}/${row.number} is ended. Nothing more can be charged under it.`,
      gone(row),
    );
  };
  const purseCall = (key: string, call: PurseCall, done: string, shows: (read: State) => boolean) =>
    act(key, (answered) => signer!.sendPurse!(call, answered), done, shows);
  const stopAll = () =>
    purseCall(
      'stop',
      { call: 'purse_stop', purse: REFERENCE_PURSE },
      'Stopped. No charge is paid from this wallet through the purse, for any merchant, until you resume.',
      (read) => read.purse.stopped,
    );
  const resume = () =>
    purseCall(
      'resume',
      { call: 'purse_resume', purse: REFERENCE_PURSE },
      'Resumed. Charges inside each subscription’s limit and inside your budget are paid from this wallet again.',
      (read) => !read.purse.stopped,
    );
  const typed = parseAmount(limit);
  const setBudget = () =>
    typed !== undefined &&
    purseCall(
      'budget',
      { call: 'purse_budget', purse: REFERENCE_PURSE, token, limit: typed, periodSeconds: every },
      `At most ${show(typed, token)} every ${periodText(every)} now leaves this wallet for all its subscriptions together. A charge that would go above it is refused whole.`,
      (read) =>
        read.purse.budgets[token]?.limit === typed && read.purse.budgets[token]?.periodSeconds === every,
    );
  const clearBudget = (of: string) =>
    purseCall(
      'budget-clear',
      { call: 'purse_clear_budget', purse: REFERENCE_PURSE, token: of },
      `The budget in ${tokenName(of)} is removed. Each subscription’s own limit still holds.`,
      (read) => read.purse.budgets[of] === undefined,
    );

  /** For a visitor with nothing yet: the test wallet subscribes to the standing demo plan and is billed once. */
  const makeOne = async () => {
    if (busy !== null) return;
    setBusy('make');
    setNote(null);
    try {
      setMaking('Making a test key in this browser and funding it from the testnet faucet…');
      await fundedVisitor();
      const key = Keypair.fromSecret(loadVisitor()!.secret);
      const mine = demoSigner(key);
      setSigner(mine);
      // A test wallet that is subscribed to the demo plan already is shown as it is; nothing is sent.
      const has = await readAll(key.publicKey());
      if (has.rows.some((r) => r.subscription.merchant === STORY.account)) {
        setState(has);
        return;
      }
      const asKey = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK, signer: key });
      setMaking('Opening an account in the contract and paying 5 XLM into it…');
      const { id } = await visitorAccount(asKey);
      if ((await asKey.balance(id, XLM)) < STORY.price) await asKey.deposit(id, XLM, toUnits('5'));
      setMaking(
        `Subscribing to the demo plan: ${money(STORY.price, XLM)} every ${periodText(STORY.periodSeconds)}…`,
      );
      const agreed = await asKey.subscribe({
        payer: id,
        merchant: STORY.account,
        token: XLM,
        limit: STORY.price,
        periodSeconds: STORY.periodSeconds,
      });
      setMaking('The plan bills its price once…');
      const billed = await billFixedPlan({
        network: NETWORK,
        plan: STORY.plan,
        payer: key,
        subscriber: id,
        number: agreed.value,
      });
      setState(await readAll(key.publicKey()));
      setNote({
        ok: true,
        text: `The test wallet subscribed to the demo plan and was billed ${show(billed.amount, XLM)}. What cancelling would return is counted down below.`,
        hash: billed.hash,
      });
    } catch (error) {
      setNote({ ok: false, text: explain(error) });
    } finally {
      setBusy(null);
      setMaking(null);
    }
  };

  const sums = new Map<string, bigint>();
  for (const row of state?.rows ?? []) {
    const { refund } = standing(row, now);
    if (refund > 0n) sums.set(row.subscription.token, (sums.get(row.subscription.token) ?? 0n) + refund);
  }
  const back = [...sums].map(([of, amount]) => show(amount, of)).join(' and ');

  const demo = signer !== null && !signer.asks;
  const merchants = new Set(state?.rows.map((r) => r.subscription.merchant)).size;
  const budgets = state ? state.tokens.filter((t) => state.purse.budgets[t]) : [];
  // The test wallet with nothing in it yet is offered the same one button as a visitor with no wallet.
  const empty =
    demo && state !== undefined && state.rows.length === 0 && budgets.length === 0 && !state.purse.stopped;
  const start = !signer || empty || (busy === 'make' && (state?.rows.length ?? 0) === 0);
  const hasDemoPlan = state?.rows.some((r) => r.subscription.merchant === STORY.account) === true;

  return (
    <PublicShell contractId={REFERENCE_CONTRACT}>
      <div className="pub-card pub-wide mine" data-mine>
        <span className="eyebrow">Stellar testnet</span>
        <h1>My subscriptions</h1>
        <p className="lead">
          Everything one wallet is subscribed to, across merchants, read from the ledger. No login.
        </p>

        {start && !picking && (
          <div className="mine-start" data-mine-start>
            <button
              type="button"
              className="btn btn-primary mine-try"
              data-action="mine-make"
              disabled={busy !== null}
              aria-busy={busy === 'make'}
              onClick={() => void makeOne()}
            >
              {busy === 'make' && <span className="spinner" aria-hidden />}
              Try it with a test wallet
            </button>
            <span className="hint">
              Up to a minute: a test wallet made in this browser subscribes to a demo plan and is billed{' '}
              {money(STORY.price, XLM)} of test money once.
            </span>
            <button
              type="button"
              className="link mine-connect"
              data-action="mine-connect"
              disabled={busy !== null}
              onClick={() => {
                setNote(null);
                setSigner(null);
                setPicking(true);
              }}
            >
              Connect your own wallet
            </button>
          </div>
        )}
        {(picking || (signer && !start && (state !== undefined || !demo))) && (
          <SignerPick
            contractId={REFERENCE_CONTRACT}
            signer={signer}
            onChange={(next) => {
              setNote(null);
              setSigner(next);
              setPicking(false);
            }}
            locked={busy !== null}
          />
        )}
        {picking && !signer && (
          <button type="button" className="link mine-connect" onClick={() => setPicking(false)}>
            Back to the test wallet
          </button>
        )}

        {note && (
          <p className={note.ok ? 'notice notice-ok' : 'error'} role="status" data-mine-note>
            {note.text} {note.hash && <Tx hash={note.hash} />}
          </p>
        )}
        {busy && busy !== 'make' && signer?.asks && !signed && <SignerClock name={signer.name} />}
        {busy && busy !== 'make' && signer && signed && <SignerSending name={signer.name} />}

        {making && (
          <p className="hint" role="status">
            {making}
          </p>
        )}
        {signer && !state && !making && !start && (
          <p className="hint">
            Reading what {short(signer.address)} has in the contract…
            {problem && ` Could not read it, trying again: ${problem}`}
          </p>
        )}

        {signer && state && !start && (
          <>
            <p className="mine-summary" data-mine-summary>
              {state.rows.length === 0 ? (
                <>This wallet has no active subscription.</>
              ) : (
                <>
                  <strong>
                    {state.rows.length} active {state.rows.length === 1 ? 'subscription' : 'subscriptions'}
                  </strong>{' '}
                  with {merchants} {merchants === 1 ? 'merchant' : 'merchants'}.
                  {back && (
                    <>
                      {' '}
                      Cancelling everything now would return <strong data-mine-back>{back}</strong>.
                    </>
                  )}
                </>
              )}
              {state.ended > 0 && ` ${state.ended} ended earlier.`}
            </p>

            <ul className="account-subs mine-subs">
              {state.rows.map((row) => {
                const key = `${row.account}/${row.number}`;
                const s = row.subscription;
                const { refund, whole, due } = standing(row, now);
                const held = state.accounts.find((a) => a.id === row.account)?.balances[s.token] ?? 0n;
                const acting = busy === `cancel-${row.account}-${row.number}`;
                return (
                  <li key={key} data-mine-sub={key}>
                    <div className="account-sub-head">
                      <strong>
                        {row.plan
                          ? `${show(row.plan.terms.price, s.token)} every ${periodText(row.plan.terms.periodSeconds)}`
                          : `Up to ${show(s.limit, s.token)} every ${periodText(Number(s.period))}`}
                      </strong>
                      <span className="mine-chips">
                        {row.plan ? <Chip tone="ok">bound by a plan</Chip> : <Chip tone="mute">no plan</Chip>}
                        {row.fromWallet ? (
                          <Chip tone="info">paid from your wallet</Chip>
                        ) : (
                          <Chip tone="mute">paid from account {row.account.toString()}</Chip>
                        )}
                      </span>
                    </div>
                    <dl className="mine-facts">
                      <div>
                        <dt>Merchant</dt>
                        <dd>
                          account {s.merchant.toString()}
                          {row.plan ? (
                            <>
                              , owned by the plan{' '}
                              <a
                                className="mono link"
                                href={`https://stellar.expert/explorer/testnet/contract/${row.plan.plan}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {short(row.plan.plan, 4, 4)}
                              </a>
                              : it bills exactly the price
                            </>
                          ) : (
                            ': inside your ceiling, what it charges is up to the merchant'
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Your ceiling</dt>
                        <dd>
                          at most {show(s.limit, s.token)} every {periodText(Number(s.period))}; anything
                          above is refused
                        </dd>
                      </div>
                      <div>
                        <dt>Next charge</dt>
                        <dd data-mine-next>
                          {row.plan
                            ? row.plan.terms.closed
                              ? 'none: the merchant closed the plan'
                              : row.plan.bill.pausedUntil > now
                                ? `paused until ${when(BigInt(row.plan.bill.pausedUntil))}`
                                : due > now
                                  ? `${show(row.plan.terms.nextFrom && due >= row.plan.terms.nextFrom ? (row.plan.terms.nextPrice ?? 0n) : row.plan.terms.price, s.token)} from ${when(BigInt(due))}`
                                  : `${show(row.plan.terms.price, s.token)}, due now`
                            : row.billing.state === 'paid'
                              ? `this period is charged; the next begins ${when(row.billing.periodEnd)}`
                              : `up to ${show(row.billing.due, s.token)} can be charged now`}
                          {row.fromWallet
                            ? state.purse.stopped
                              ? '. You have stopped charges from your wallet, so it will be refused'
                              : ', taken from your wallet at that moment'
                            : `, from the ${show(held, s.token)} account ${row.account} holds`}
                        </dd>
                      </div>
                      <div>
                        <dt>If you cancel now</dt>
                        <dd data-mine-refund>
                          {row.plan ? (
                            refund > 0n ? (
                              <>
                                <strong>{show(refund, s.token)}</strong> comes back to{' '}
                                {row.fromWallet ? 'your wallet' : `account ${row.account}`} at once
                                {whole
                                  ? `: the whole last charge, until ${when(BigInt(row.plan.bill.at + row.plan.terms.undoSeconds))}`
                                  : ', for the time you have not used'}
                                . The merchant is not asked.
                              </>
                            ) : row.plan.bill.at === 0 ? (
                              'nothing has been charged yet, so nothing is owed either way'
                            ) : (
                              'the period you paid for has passed, so nothing comes back'
                            )
                          ) : (
                            'nothing more can be charged; a refund is up to the merchant, who is not bound by a plan'
                          )}
                        </dd>
                      </div>
                      {row.plan?.record && (
                        <div>
                          <dt>Track record</dt>
                          <dd>
                            <PlanRecord record={row.plan.record} />
                          </dd>
                        </div>
                      )}
                    </dl>
                    <div className="account-sub-act">
                      <button
                        type="button"
                        className="btn btn-danger btn-small"
                        data-action={`mine-cancel-${row.account}-${row.number}`}
                        disabled={busy !== null}
                        aria-busy={acting}
                        onClick={() => void cancel(row)}
                      >
                        {acting && <span className="spinner" aria-hidden />}
                        {row.plan && refund > 0n ? `Cancel and get ${show(refund, s.token)} back` : 'Cancel'}
                      </button>
                      <a
                        className="link"
                        href={`#/account/${depositAddress(REFERENCE_CONTRACT, row.account)}`}
                      >
                        Account {row.account.toString()}: balance, pause, take money out
                      </a>
                    </div>
                  </li>
                );
              })}
            </ul>

            {demo && !hasDemoPlan && (
              <div className="account-sub-act">
                <button
                  type="button"
                  className="btn btn-plain"
                  data-action="mine-make"
                  disabled={busy !== null}
                  aria-busy={busy === 'make'}
                  onClick={() => void makeOne()}
                >
                  {busy === 'make' && <span className="spinner" aria-hidden />}
                  Subscribe the test wallet to the demo plan
                </button>
                <span className="hint">It is billed {money(STORY.price, XLM)} of test money once.</span>
              </div>
            )}

            <div className="mine-purse" data-mine-purse>
              <section data-mine-budgets>
                <h2 className="pub-h2">Budget</h2>
                <p className="hint">
                  The most that may leave this wallet for all its subscriptions together. A charge above it is
                  refused whole.
                </p>
                {budgets.map((of) => {
                  const budget = state.purse.budgets[of]!;
                  const share = budget.limit > 0n ? Number((budget.used * 100n) / budget.limit) : 100;
                  return (
                    <div key={of} className="mine-budget" data-mine-budget={tokenName(of)}>
                      <div className="mine-budget-line">
                        <span>
                          <strong>
                            {show(budget.used, of)} of {show(budget.limit, of)}
                          </strong>{' '}
                          used in this {periodText(budget.periodSeconds)}, by all subscriptions together
                        </span>
                        <button
                          type="button"
                          className="link"
                          data-action="mine-budget-clear"
                          disabled={busy !== null}
                          onClick={() => void clearBudget(of)}
                        >
                          remove
                        </button>
                      </div>
                      <div
                        className="mine-meter"
                        role="meter"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.min(100, share)}
                        aria-label={`Share of the budget in ${tokenName(of)} that is used`}
                      >
                        <i style={{ width: `${Math.min(100, share)}%` }} />
                      </div>
                      <span className="hint">
                        A new period begins {when(BigInt(budget.from + budget.periodSeconds))}.
                      </span>
                    </div>
                  );
                })}
                {signer.sendPurse && (
                  <div className="mine-set">
                    <label>
                      At most
                      <input
                        className="sub-amount"
                        inputMode="decimal"
                        value={limit}
                        onChange={(e) => setLimit(e.target.value)}
                        aria-label="Budget"
                        data-mine-limit
                      />
                    </label>
                    <TokenSelect tokens={state.tokens} value={token} onChange={setToken} />
                    <label>
                      every
                      <select
                        className="token-select"
                        value={every}
                        onChange={(e) => setEvery(Number(e.target.value))}
                        aria-label="Budget period"
                      >
                        {PERIODS.map(([seconds, name]) => (
                          <option key={seconds} value={seconds}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="btn btn-plain btn-small"
                      data-action="mine-budget"
                      disabled={busy !== null || typed === undefined}
                      aria-busy={busy === 'budget'}
                      onClick={() => void setBudget()}
                    >
                      {busy === 'budget' && <span className="spinner" aria-hidden />}
                      {state.purse.budgets[token] ? 'Change the budget' : 'Set the budget'}
                    </button>
                  </div>
                )}
              </section>

              <section data-mine-switch>
                <h2 className="pub-h2">Stop all</h2>
                {state.purse.stopped ? (
                  <p className="mine-stopped" data-mine-stopped>
                    <Chip tone="bad">stopped</Chip> Nothing is paid from this wallet, for any merchant. The
                    subscriptions themselves stand, and go on when you resume.
                  </p>
                ) : (
                  <p className="hint">
                    One transaction stops every charge paid from this wallet, for all merchants at once. A
                    subscription paid from a balance kept in the contract is not stopped by it: cancel that
                    one above.
                  </p>
                )}
                {signer.sendPurse && (
                  <div className="account-sub-act">
                    {state.purse.stopped ? (
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-action="mine-resume"
                        disabled={busy !== null}
                        aria-busy={busy === 'resume'}
                        onClick={() => void resume()}
                      >
                        {busy === 'resume' && <span className="spinner" aria-hidden />}
                        Resume
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-danger"
                        data-action="mine-stop"
                        disabled={busy !== null}
                        aria-busy={busy === 'stop'}
                        onClick={() => void stopAll()}
                      >
                        {busy === 'stop' && <span className="spinner" aria-hidden />}
                        Stop all
                      </button>
                    )}
                  </div>
                )}
              </section>

              {state.tokens.some((of) => (state.purse.allowances[of] ?? 0n) > 0n) && (
                <p className="hint" data-mine-allowance>
                  {state.tokens
                    .filter((of) => (state.purse.allowances[of] ?? 0n) > 0n)
                    .map(
                      (of) =>
                        `The purse may take up to ${show(state.purse.allowances[of]!, of)} from this wallet`,
                    )
                    .join('. ')}
                  : an ordinary token allowance, which expires and is then signed again.
                </p>
              )}
              <How>
                <p>
                  A subscription marked “paid from your wallet” keeps nothing in the contract: at the moment
                  of each charge a small contract, the purse ({short(REFERENCE_PURSE, 4, 4)}), moves the
                  amount from the wallet, inside the limit you signed.{' '}
                  {state.purse.accounts.length === 0
                    ? 'No account of this wallet is paid through the purse yet; a budget set now holds from the first charge.'
                    : `${state.purse.accounts.length === 1 ? 'Account' : 'Accounts'} ${state.purse.accounts.join(', ')} ${state.purse.accounts.length === 1 ? 'is' : 'are'} paid this way.`}
                </p>
                <p>
                  The budget and the switch cover what is paid through the purse. They are kept by the purse
                  contract, enforced in the transaction of the charge, and can be changed only by this wallet.
                  The allowance the purse rests on is an ordinary token allowance: the pages here ask for 90
                  days, after which it is signed again.
                </p>
                <p>
                  A subscription bound by a plan is billed exactly the price, once a period; the merchant’s
                  own key cannot charge it. Cancelling returns the share of the last charge that pays for time
                  not used, in the same transaction.
                </p>
              </How>
            </div>
          </>
        )}
      </div>
    </PublicShell>
  );
}
