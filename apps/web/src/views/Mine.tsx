import { useCallback, useEffect, useRef, useState } from 'react';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  Berth,
  WrongSignerError,
  approvePurse,
  billFromWallet,
  buildCall,
  buildPurseCall,
  depositAddress,
  enrollPurse,
  purseWalletOf,
  submitSigned,
  type PurseCall,
  type WalletCall,
} from '@berth/sdk';
import { periodText } from '../plan';
import { PLAN_CODE } from '../plan-code';
import { TESTNET_PLACE, localKeyMaySign } from '../places';
import { PlanRecord } from '../record';
import { PURSE_CODE, REFERENCE_CONTRACT, REFERENCE_PURSE } from '../reference';
import { NETWORK, XLM } from '../sandbox';
import { SignerClock, SignerPick, SignerSending, type Signer } from '../signer';
import { STORY } from '../story';
import { readPlace, standing, type Past, type Row, type State } from '../subscriptions';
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
import { fundedVisitor, loadVisitor, walletPaidAccount } from './Live';
import { PublicShell } from './PublicPay';
import { NetworkSwitch } from './Real';
import { when } from './PublicSubscribe';

const berth = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Everything `owner` has in the reference contract and its purse. */
const readAll = (owner: string, known?: readonly bigint[]) => readPlace(TESTNET_PLACE, owner, known);

/** The accounts this browser remembers opening with its test key; the ledger is asked who owns them. */
function rememberedAccounts(owner: string): bigint[] {
  const visitor = loadVisitor();
  if (!visitor || Keypair.fromSecret(visitor.secret).publicKey() !== owner) return [];
  return [visitor.id, visitor.fromWallet].flatMap((id) => (id ? [BigInt(id)] : []));
}

/** What the allowance of the one-press demo covers: this charge and two more. */
const DEMO_CHARGES = 3n;

/** The test key this browser made on the first page, as something that signs. */
function demoSigner(key: Keypair): Signer {
  // A key made by this site signs on the test network and nowhere else.
  localKeyMaySign(NETWORK);
  const sign = async (built: string, answered?: () => void, beforeSending?: () => Promise<void>) => {
    localKeyMaySign(NETWORK);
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

/** One ended subscription: what it was, and what the plan's own event says came back. */
function PastRow({ past }: { past: Past }) {
  const s = past.subscription;
  return (
    <li data-mine-ended={`${past.account}/${past.number}`}>
      <strong>
        {past.plan
          ? `${money(past.plan.terms.price, s.token)} every ${periodText(past.plan.terms.periodSeconds)}`
          : `Up to ${money(s.limit, s.token)} every ${periodText(Number(s.period))}`}
      </strong>{' '}
      to account {s.merchant.toString()}
      {past.plan && (
        <>
          , owned by the plan{' '}
          <a
            className="mono link"
            href={`https://stellar.expert/explorer/testnet/contract/${past.plan.plan}`}
            target="_blank"
            rel="noreferrer"
          >
            {short(past.plan.plan, 4, 4)}
          </a>
        </>
      )}
      , from account {past.account.toString()}.{' '}
      {past.cancelled ? (
        <>
          Cancelled{' '}
          {new Date(past.cancelled.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
          : <strong>{money(past.cancelled.refund, s.token)} came back</strong> in the same transaction and the
          merchant kept {money(past.cancelled.kept, s.token)} for the time used.{' '}
          <Tx hash={past.cancelled.hash} />
        </>
      ) : (
        <>Ended: nothing more can be charged under it.</>
      )}
    </li>
  );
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
    const look = (known?: readonly bigint[]) =>
      readAll(owner, known).then(
        (now) => {
          if (!live || busyNow.current) return;
          setState(now);
          setProblem(null);
          // The accounts this browser remembers are shown at once; the search for others follows.
          if (now.partial) void look();
        },
        (error: unknown) => live && setProblem(explain(error)),
      );
    void look(rememberedAccounts(owner));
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
      fromBalance > 0
        ? `Stopped. No charge is paid from this wallet, for any merchant, until you resume. ${fromBalance === 1 ? 'One subscription below is' : `${fromBalance} subscriptions below are`} paid from a balance in the contract and not stopped by this: cancel ${fromBalance === 1 ? 'it' : 'them'} to end ${fromBalance === 1 ? 'it' : 'them'}.`
        : 'Stopped. No charge is paid from this wallet, for any merchant, until you resume.',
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

  /**
   * The test wallet subscribes to the standing demo plan and is billed once,
   * from the wallet: its account in the contract holds nothing, so every
   * charge goes through the purse, where the budget and the switch are kept.
   */
  const makeOne = async () => {
    if (busy !== null) return;
    setBusy('make');
    setNote(null);
    try {
      setMaking(
        'Step 1 of 5: getting test coins from the testnet faucet for a test wallet made in this browser…',
      );
      await fundedVisitor();
      const key = Keypair.fromSecret(loadVisitor()!.secret);
      const wallet = key.publicKey();
      const mine = demoSigner(key);
      setSigner(mine);
      // A test wallet that is subscribed this way and paid up is shown as it is; nothing is sent.
      const has = await readAll(wallet);
      const standingOne = has.rows.find((r) => r.subscription.merchant === STORY.account && r.fromWallet);
      if (standingOne?.plan?.bill.held) {
        setState(has);
        return;
      }
      const asKey = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK, signer: key });
      setMaking('Step 2 of 5: opening an account in the contract. Nothing is paid into it…');
      const { id } = await walletPaidAccount(asKey);
      setMaking(
        `Step 3 of 5: subscribing to the demo plan, ${money(STORY.price, XLM)} every ${periodText(STORY.periodSeconds)}…`,
      );
      // One that an earlier press agreed to and did not get billed is used; a second is not signed.
      const number =
        standingOne?.account === id
          ? standingOne.number
          : (
              await asKey.subscribe({
                payer: id,
                merchant: STORY.account,
                token: XLM,
                limit: STORY.price,
                periodSeconds: STORY.periodSeconds,
              })
            ).value;
      setMaking(
        `Step 4 of 5: letting the purse contract take up to ${money(STORY.price * DEMO_CHARGES, XLM)} from the wallet for charges inside that limit…`,
      );
      if ((await purseWalletOf(NETWORK, REFERENCE_PURSE, id)) !== wallet) {
        await enrollPurse({ network: NETWORK, purse: REFERENCE_PURSE, payer: key, account: id, wallet: key });
      }
      await approvePurse({
        network: NETWORK,
        wallet: key,
        purse: REFERENCE_PURSE,
        token: XLM,
        amount: STORY.price * DEMO_CHARGES,
      });
      setMaking(
        'Step 5 of 5: the plan bills its price once, and the money leaves the wallet in that transaction…',
      );
      const billed = await billFromWallet({
        network: NETWORK,
        purse: REFERENCE_PURSE,
        plan: STORY.plan,
        payer: key,
        subscriber: id,
        number,
      });
      let read = await readAll(wallet);
      // The server may answer from a ledger before the one that took the charge.
      for (
        let tries = 0;
        tries < 6 &&
        !read.rows.some((r) => r.account === id && r.number === number && r.fromWallet && r.plan?.bill.held);
        tries += 1
      ) {
        await pause(1500);
        read = await readAll(wallet);
      }
      setState(read);
      setNote({
        ok: true,
        text: `The test wallet subscribed to the demo plan and was billed ${show(STORY.price, XLM)}, taken from the wallet in that transaction: nothing was paid in ahead. Set a budget or press Stop all below; both cover this subscription.`,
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
  // Nor has it ever had anything: a wallet whose subscriptions have ended is shown with what the ledger says of them.
  const empty =
    demo &&
    state !== undefined &&
    !state.partial &&
    state.rows.length === 0 &&
    state.ended === 0 &&
    budgets.length === 0 &&
    !state.purse.stopped;
  const start =
    !signer || empty || (busy === 'make' && (state?.rows.length ?? 0) === 0 && (state?.ended ?? 0) === 0);
  const hasDemoPlan =
    state?.rows.some((r) => r.subscription.merchant === STORY.account && r.fromWallet) === true;
  // Paid from a balance kept in the contract: the purse is not asked, so its budget and switch do not cover these.
  const fromBalance = state?.rows.filter((r) => !r.fromWallet).length ?? 0;
  const held = (account: bigint, of: string) =>
    state?.accounts.find((a) => a.id === account)?.balances[of] ?? 0n;

  return (
    <PublicShell contractId={REFERENCE_CONTRACT} testKey>
      <div className="pub-card pub-wide mine" data-mine>
        <span className="eyebrow">Stellar testnet</span>
        <h1>My subscriptions</h1>
        <NetworkSwitch here="testnet" />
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
              {money(STORY.price, XLM)} of test money once, straight from the wallet.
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
          <p className="hint" role="status" data-mine-reading>
            <span className="spinner" aria-hidden /> Reading from the ledger what {short(signer.address)} has:
            its accounts in the contract, their subscriptions, and each plan’s terms and record.
            {rememberedAccounts(signer.address).length === 0 &&
              ' The contract keeps no list of accounts by owner, so its newest 400 accounts are looked through, which takes a few seconds.'}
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
              {state.ended > 0 &&
                ` ${state.ended} ended earlier${state.past.length > 0 ? ', shown below' : ''}.`}
              {state.partial && ' Looking through the contract for other accounts of this wallet…'}
            </p>

            <ul className="account-subs mine-subs">
              {state.rows.map((row) => {
                const key = `${row.account}/${row.number}`;
                const s = row.subscription;
                const { refund, whole, due } = standing(row, now);
                const inAccount = held(row.account, s.token);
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
                            : `, from the ${show(inAccount, s.token)} account ${row.account} holds`}
                        </dd>
                      </div>
                      {!row.fromWallet && (
                        <div data-mine-uncovered>
                          <dt>Not covered</dt>
                          <dd>
                            The budget and Stop all below do not reach this one: it is paid from money already
                            in the contract, not from your wallet. To end it, cancel it here.
                          </dd>
                        </div>
                      )}
                      {row.fromWallet && inAccount > 0n && (
                        <div data-mine-uncovered>
                          <dt>Not covered</dt>
                          <dd>
                            Account {row.account.toString()} also holds {show(inAccount, s.token)} in the
                            contract. A charge uses that first, and the budget and Stop all below do not reach
                            it.
                          </dd>
                        </div>
                      )}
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

            {state.past.length > 0 && (
              <section className="mine-past" data-mine-past>
                <h2 className="pub-h2">Ended</h2>
                <ul>
                  {state.past.map((past) => (
                    <PastRow key={`${past.account}/${past.number}`} past={past} />
                  ))}
                </ul>
                {state.accounts
                  .filter((a) => (a.balances[XLM] ?? 0n) > 0n)
                  .map((a) => (
                    <p key={a.id.toString()} className="hint" data-mine-holds>
                      Account {a.id.toString()} holds {show(a.balances[XLM]!, XLM)} in the contract.{' '}
                      <a className="link" href={`#/account/${depositAddress(REFERENCE_CONTRACT, a.id)}`}>
                        Take it out
                      </a>
                    </p>
                  ))}
              </section>
            )}

            {demo && !hasDemoPlan && !state.purse.stopped && (
              <div className="account-sub-act" data-mine-next-step>
                <button
                  type="button"
                  className={state.rows.length === 0 ? 'btn btn-primary' : 'btn btn-plain'}
                  data-action="mine-make"
                  disabled={busy !== null}
                  aria-busy={busy === 'make'}
                  onClick={() => void makeOne()}
                >
                  {busy === 'make' && <span className="spinner" aria-hidden />}
                  {state.ended > 0
                    ? 'Subscribe again, paid from the wallet'
                    : 'Subscribe the test wallet to the demo plan'}
                </button>
                <span className="hint">
                  Up to a minute. It is billed {money(STORY.price, XLM)} of test money once, straight from the
                  wallet; then set a budget or press Stop all and see both cover it.
                </span>
              </div>
            )}

            <div className="mine-purse" data-mine-purse>
              <section data-mine-budgets>
                <h2 className="pub-h2">Budget</h2>
                <p className="hint">
                  The most that may leave this wallet for all its subscriptions together. A charge above it is
                  refused whole.
                  {fromBalance > 0 &&
                    ` It does not count the ${fromBalance === 1 ? 'subscription' : `${fromBalance} subscriptions`} above paid from a balance in the contract.`}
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
                    {fromBalance > 0 && (
                      <strong data-mine-still>
                        {' '}
                        {fromBalance === 1
                          ? 'One subscription above is'
                          : `${fromBalance} subscriptions above are`}{' '}
                        paid from a balance in the contract and can still be charged: cancel{' '}
                        {fromBalance === 1 ? 'it' : 'them'} there.
                      </strong>
                    )}
                  </p>
                ) : (
                  <p className="hint">
                    One transaction stops every charge paid from this wallet, for all merchants at once.
                    {fromBalance > 0
                      ? ` It does not stop the ${fromBalance === 1 ? 'subscription' : `${fromBalance} subscriptions`} above paid from a balance in the contract: cancel ${fromBalance === 1 ? 'that one' : 'those'} there.`
                      : ' A subscription paid from a balance kept in the contract would not be stopped by it; this wallet has none.'}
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
