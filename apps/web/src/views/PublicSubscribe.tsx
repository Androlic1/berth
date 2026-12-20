import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Berth, billingOf, tokenBalance, type Billing, type OwnerCall } from '@berth/sdk';
import { parsePlanLink, periodText, type LinkedPlan } from '../plan';
import { NETWORK } from '../sandbox';
import { SignerClock, SignerPick, type Signer } from '../signer';
import { Copy, explain, money, parseAmount, short, tokenName, tokenNote, useTokenNames } from '../ui';
import { PublicShell } from './PublicPay';

/** What the connected address has in this contract, as far as the plan is concerned. */
interface Mine {
  /** The account that pays, when the address owns one. */
  account?: bigint;
  /** What that account holds in the plan's token. */
  balance: bigint;
  /** What the address itself holds in the plan's token; undefined when that could not be read. */
  held?: bigint;
  /** A subscription of that account that already pays for this plan. */
  subscribed?: { number: number; billing: Billing };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `work` unless another tab of this browser is at the same thing. */
async function alone<T>(name: string, work: () => Promise<T>): Promise<T> {
  const locks = (navigator as { locks?: LockManager }).locks;
  if (!locks) return work();
  return locks.request(name, { ifAvailable: true }, async (lock) => {
    if (!lock) {
      throw new Error('Another tab of this browser is doing this right now, so nothing was sent from here.');
    }
    return work();
  });
}

/** A moment on the ledger's clock, in the reader's own time. */
export function when(seconds: bigint): string {
  return new Date(Number(seconds) * 1000).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * The page a merchant's subscribe link opens. It shows the plan, and takes
 * a customer with a wallet through the three things the plan needs: an
 * account of their own in the contract, money in it, and their signature
 * under a limit. It holds no key; every call is shown and signed by the
 * wallet. It works for any Berth deployment on testnet.
 */
export function PublicSubscribe({ target }: { target: string }) {
  const plan = useMemo(() => parsePlanLink(target), [target]);
  if (typeof plan === 'string') {
    return (
      <PublicShell>
        <div className="pub-card">
          <h1>This subscribe link does not work</h1>
          <p className="lead">{plan} Ask whoever sent it for a new one. Nothing can be signed from here.</p>
        </div>
      </PublicShell>
    );
  }
  return <Subscribe plan={plan} />;
}

function Subscribe({ plan }: { plan: LinkedPlan }) {
  const { contractId, token, price } = plan;
  const berth = useMemo(() => new Berth({ contractId, network: NETWORK }), [contractId]);
  useTokenNames([token]);
  const show = (units: bigint) => money(units, token);
  const every = periodText(plan.period);

  // Whether there is anybody to pay: undefined while that is being read.
  const [merchant, setMerchant] = useState<boolean>();
  const [unread, setUnread] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const look = () =>
      berth.account(plan.merchant).then(
        (account) => {
          if (!live) return;
          setMerchant(account !== undefined);
          setUnread(null);
        },
        (error: unknown) => {
          if (!live) return;
          setUnread(explain(error));
          setTimeout(() => live && void look(), 4000);
        },
      );
    void look();
    return () => {
      live = false;
    };
  }, [berth, plan.merchant]);

  const [signer, setSigner] = useState<Signer | null>(null);
  const [mine, setMine] = useState<Mine | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  const [amount, setAmount] = useState('');

  const readMine = useCallback(
    async (address: string): Promise<Mine> => {
      const [accounts, now, held] = await Promise.all([
        berth.accountsOf(address),
        berth.ledgerTime(),
        // An address without a trustline to the token has no balance to read.
        tokenBalance(NETWORK, token, address).catch(() => undefined),
      ]);
      // An address can own several accounts. One that already pays for this
      // plan is the one to show; otherwise the newest.
      let chosen: Mine = { balance: 0n, held };
      for (const account of accounts.slice(0, 5)) {
        const [balance, subscriptions] = await Promise.all([
          berth.balance(account, token),
          berth.subscriptions(account),
        ]);
        const subscribed = subscriptions
          .filter(
            ({ subscription }) =>
              subscription.merchant === plan.merchant &&
              subscription.token === token &&
              subscription.period === BigInt(plan.period) &&
              subscription.limit >= price,
          )
          .map(({ number, subscription }) => ({
            number,
            billing: billingOf(subscription, price, now, { balance }),
          }))
          .find((found) => found.billing.state !== 'ended');
        if (subscribed) return { account, balance, held, subscribed };
        if (chosen.account === undefined) chosen = { account, balance, held };
      }
      return chosen;
    },
    [berth, plan.merchant, plan.period, price, token],
  );

  // Kept current while a wallet is connected and nothing is being sent.
  const busyNow = useRef(false);
  busyNow.current = busy !== null;
  useEffect(() => {
    setMine(null);
    setNote(null);
    if (!signer) return;
    let live = true;
    const look = async () => {
      if (busyNow.current) return;
      try {
        const now = await readMine(signer.address);
        if (live && !busyNow.current) setMine(now);
      } catch {
        // The next look tries again.
      }
    };
    void look();
    const timer = setInterval(() => void look(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [signer, readMine]);

  /** Makes one call, then reads until the ledger shows what it did. */
  const act = async (
    key: string,
    call: (now: Mine) => OwnerCall,
    done: string,
    shows: (now: Mine) => boolean,
    /** Says why the call should not be made after all; asked right before building and again before sending. */
    whyNot: (now: Mine) => string | undefined,
  ) => {
    if (busy !== null || !signer) return;
    setBusy(key);
    setNote(null);
    try {
      const hash = await alone(`berth-subscribe:${contractId}:${signer.address}`, async () => {
        const check = async () => {
          const now = await readMine(signer.address);
          const reason = whyNot(now);
          if (reason) {
            setMine(now);
            throw new Error(reason);
          }
          return now;
        };
        const now = await check();
        return signer.send(call(now), async () => void (await check()));
      });
      // The server may answer from a ledger before the one that took the call.
      let now = await readMine(signer.address);
      for (let tries = 0; tries < 8 && !shows(now); tries += 1) {
        await pause(1500);
        now = await readMine(signer.address);
      }
      setMine(now);
      setNote({ ok: true, text: done, hash });
    } catch (error) {
      setNote({ ok: false, text: explain(error) });
      try {
        setMine(await readMine(signer.address));
      } catch {
        // What the page showed before stays.
      }
    } finally {
      setBusy(null);
    }
  };

  const missing = mine && mine.balance < price ? price - mine.balance : 0n;
  const typed = amount.trim() === '' ? (missing > 0n ? missing : price) : parseAmount(amount);
  const with_ = signer?.asks ? ` with ${signer.name}` : '';

  const open = () =>
    act(
      'open',
      () => ({ call: 'open_account' }),
      'Your account is open.',
      (now) => now.account !== undefined,
      (now) =>
        now.account !== undefined
          ? 'This address has an account here already, so nothing was sent.'
          : undefined,
    );
  const deposit = () =>
    typed !== undefined &&
    typed > 0n &&
    act(
      'deposit',
      (now) => ({ call: 'deposit', to: now.account!, token, amount: typed }),
      `${show(typed)} is in your account.`,
      (now) => now.balance >= (mine?.balance ?? 0n) + typed,
      (now) =>
        now.account === undefined ? 'The account could not be found, so nothing was sent.' : undefined,
    ).then(() => setAmount(''));
  const agree = () =>
    act(
      'agree',
      (now) => ({
        call: 'subscribe',
        payer: now.account!,
        merchant: plan.merchant,
        token,
        limit: price,
        periodSeconds: plan.period,
      }),
      'You are subscribed.',
      (now) => now.subscribed !== undefined,
      (now) =>
        now.subscribed
          ? 'You are subscribed to this plan already, so nothing was sent.'
          : now.account === undefined
            ? 'The account could not be found, so nothing was sent.'
            : undefined,
    );

  const step = !mine
    ? 0
    : mine.subscribed
      ? 4
      : mine.account === undefined
        ? 1
        : mine.balance < price
          ? 2
          : 3;
  const state = (n: number) => (step > n ? 'done' : step === n ? 'running' : 'waiting');
  const manage = mine?.account !== undefined ? `#/account/${berth.addressOf(mine.account)}` : undefined;
  const billing = mine?.subscribed?.billing;

  return (
    <PublicShell contractId={contractId}>
      <div className={step === 4 ? 'pub-card pub-paid' : 'pub-card'}>
        <div className="pay-head">
          <div>
            <span className="eyebrow">Subscription{plan.name ? ` · ${plan.name}` : ''}</span>
            <div className="pay-amount">{show(price)}</div>
            <span className="pay-sub">every {every}</span>
          </div>
        </div>
        <p className="hint">
          Paid to account {plan.merchant.toString()} of contract{' '}
          <span className="mono">{short(contractId, 5, 5)}</span>. {tokenNote(token)}
        </p>
        {merchant === false && (
          <p className="error">
            Account {plan.merchant.toString()} does not exist in this contract, so there is nobody to pay. Do
            not subscribe; ask whoever sent the link for a new one.
          </p>
        )}
        {unread && merchant === undefined && (
          <p className="pub-foot">Could not read the contract, trying again: {unread}</p>
        )}

        <h2 className="pub-h2">What you agree to</h2>
        <ul className="terms">
          <li>
            The merchant may take{' '}
            <strong>
              at most {show(price)} every {every}
            </strong>{' '}
            from an account you own in this contract. The contract refuses anything above that, whoever asks.
          </li>
          <li>
            You sign once. A period is charged once, and nothing is owed later for a period that was not
            charged.
          </li>
          <li>
            You can end it at any time, and what is in your account stays yours to take out whenever you like.
          </li>
        </ul>

        {merchant && (
          <>
            <h2 className="pub-h2">Subscribe with your wallet</h2>
            <SignerPick contractId={contractId} signer={signer} onChange={setSigner} locked={busy !== null} />
            {signer && !mine && <p className="hint">Reading what this address has in the contract…</p>}
            {signer && mine && (
              <ol className="steps sub-steps">
                <li className={`step step-${state(1)}`}>
                  <span className="step-mark" aria-hidden>
                    {step > 1 ? '✓' : '1'}
                  </span>
                  <span>
                    {mine.account === undefined
                      ? 'An account of your own in this contract'
                      : `Account ${mine.account.toString()} is yours`}
                    <small>
                      It holds the money the plan is paid from. Only your wallet can take money out of it or
                      agree to anything.
                    </small>
                    {step === 1 && (
                      <span className="sub-act">
                        <button
                          type="button"
                          className="btn btn-primary"
                          data-action="sub-open"
                          disabled={busy !== null}
                          aria-busy={busy === 'open'}
                          onClick={() => void open()}
                        >
                          {busy === 'open' && <span className="spinner" aria-hidden />}
                          Open an account{with_}
                        </button>
                      </span>
                    )}
                  </span>
                </li>
                <li className={`step step-${state(2)}`}>
                  <span className="step-mark" aria-hidden>
                    {step > 2 ? '✓' : '2'}
                  </span>
                  <span>
                    {mine.account === undefined
                      ? 'Money in the account'
                      : `The account holds ${show(mine.balance)}`}
                    <small>
                      Each period’s {show(price)} is taken from it. If it holds less when a period starts, the
                      plan is past due until you add money; nothing else of yours can be touched.
                    </small>
                    {(step === 2 || step === 3) && (
                      <span className="sub-act">
                        <input
                          className="sub-amount"
                          aria-label={`Amount to put in, ${tokenName(token)}`}
                          inputMode="decimal"
                          placeholder={missing > 0n ? show(missing) : show(price)}
                          value={amount}
                          disabled={busy !== null}
                          onChange={(e) => setAmount(e.target.value)}
                        />
                        <button
                          type="button"
                          className={step === 2 ? 'btn btn-primary' : 'btn btn-plain'}
                          data-action="sub-deposit"
                          disabled={busy !== null || typed === undefined || typed <= 0n}
                          aria-busy={busy === 'deposit'}
                          onClick={() => void deposit()}
                        >
                          {busy === 'deposit' && <span className="spinner" aria-hidden />}
                          {step === 2 ? 'Put' : 'Add'} {typed !== undefined && typed > 0n ? show(typed) : ''}{' '}
                          {step === 2 ? 'in the account' : 'more'}
                          {with_}
                        </button>
                        {mine.held !== undefined && (
                          <small>
                            Your wallet holds {show(mine.held)}. One period needs {show(price)}; put in more
                            to pay for several.
                          </small>
                        )}
                      </span>
                    )}
                  </span>
                </li>
                <li className={`step step-${state(3)}`}>
                  <span className="step-mark" aria-hidden>
                    {step > 3 ? '✓' : '3'}
                  </span>
                  <span>
                    {step > 3 ? 'You agreed to the plan' : 'Your signature under the limit'}
                    <small>
                      At most {show(price)} every {every}, to account {plan.merchant.toString()}.
                    </small>
                    {step === 3 && (
                      <span className="sub-act">
                        <button
                          type="button"
                          className="btn btn-primary"
                          data-action="sub-agree"
                          disabled={busy !== null}
                          aria-busy={busy === 'agree'}
                          onClick={() => void agree()}
                        >
                          {busy === 'agree' && <span className="spinner" aria-hidden />}
                          Subscribe{with_}
                        </button>
                      </span>
                    )}
                  </span>
                </li>
              </ol>
            )}
            {signer?.asks && busy !== null && <SignerClock name={signer.name} />}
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
            {step === 4 && billing && manage && (
              <div className="sub-done" data-subscribed={mine!.subscribed!.number}>
                <p>
                  <strong>
                    {billing.state === 'paid'
                      ? `Paid until ${when(billing.paidThrough)}.`
                      : billing.state === 'short'
                        ? `The account holds less than this period’s ${show(price)}. Add money above and the merchant’s next run charges it.`
                        : `The merchant’s biller charges this period’s ${show(price)} at its next run.`}
                  </strong>{' '}
                  Subscription {mine!.account!.toString()}/{mine!.subscribed!.number} is on the ledger.
                </p>
                <p className="sub-manage">
                  <a className="btn btn-plain" href={manage}>
                    See or end your subscriptions
                  </a>
                  <Copy text={`${location.origin}${location.pathname}${manage}`} label="copy that link" />
                </p>
                <p className="hint">
                  Keep the link: it shows what was charged and lets you end the subscription or take your
                  money out, with the same wallet.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </PublicShell>
  );
}
