import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Berth,
  WrongSignerError,
  billingOf,
  fixedPlanOwning,
  fixedPlanRecord,
  purseAllowance,
  purseAllowanceUntil,
  purseWalletOf,
  type FixedPlanRecord,
  tokenBalance,
  type Billing,
  type FixedPlanTerms,
  type OwnerCall,
  type PurseCall,
} from '@berth/sdk';
import { TESTNET_PLACE } from '../places';
import { ALLOWANCE_DAYS, chargesAllowed, parsePlanLink, periodText, type LinkedPlan } from '../plan';
import { PLAN_CODE } from '../plan-code';
import { PlanRecord } from '../record';
import { NETWORK } from '../sandbox';
import { SignerClock, SignerPick, SignerSending, type Signer } from '../signer';
import { useRunsBerth } from '../trust';
import {
  Copy,
  explain,
  money,
  parseAmount,
  short,
  tokenName,
  tokenNote,
  tokenStanding,
  useTokenNames,
} from '../ui';
import { BerthAdmin } from './BerthAdmin';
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
  /** Whether the address is the wallet that pays for the account through the purse, where the contract has one. */
  enrolled?: boolean;
  /** What the address lets the purse take of the plan's token; zero when that has expired. */
  allowance?: bigint;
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
 * under a limit. On the reference contract, for a merchant bound by a
 * plan, the customer can pay from the wallet at each charge and put
 * nothing in. It holds no key; every call is shown and signed by the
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
  // Both come from a link anyone can write. A wallet is asked to sign only
  // when the contract runs this site's Berth code and the token is an asset
  // the page can identify; otherwise the page cannot say what signing does.
  const genuine = useRunsBerth(contractId);
  const standing = tokenStanding(token);
  const safe = genuine === true && standing === 'asset';
  const show = (units: bigint) => money(units, token);
  const every = periodText(plan.period);

  // Whether there is anybody to pay: undefined while that is being read.
  const [merchant, setMerchant] = useState<boolean>();
  const [unread, setUnread] = useState<string | null>(null);
  // The plan that binds the merchant, when its account is owned by one: null when it is not, undefined while unread.
  const [bound, setBound] = useState<FixedPlanTerms | null>();
  // What that plan has done so far, as its own contract counted it.
  const [record, setRecord] = useState<FixedPlanRecord>();
  useEffect(() => {
    if (genuine !== true) return;
    let live = true;
    const look = () =>
      berth.account(plan.merchant).then(
        (account) => {
          if (!live) return;
          setMerchant(account !== undefined);
          setUnread(null);
          if (account) {
            void fixedPlanOwning(NETWORK, {
              berth: contractId,
              account: plan.merchant,
              owner: account.owner,
              planCode: PLAN_CODE,
            }).then(
              (found) => {
                if (!live) return;
                setBound(found?.terms ?? null);
                if (found) {
                  void fixedPlanRecord(NETWORK, found.plan).then(
                    (counted) => live && setRecord(counted),
                    () => undefined,
                  );
                }
              },
              () => undefined,
            );
          }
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
  }, [berth, plan.merchant, genuine, contractId]);

  const [signer, setSigner] = useState<Signer | null>(null);
  const [mine, setMine] = useState<Mine | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Whether the signer has answered: before that a wallet is being asked, after it the call is on its way.
  const [signed, setSigned] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  const [amount, setAmount] = useState('');
  // The purse of this contract, where this site knows one: the reference deployment.
  const purse = contractId === TESTNET_PLACE.contract ? TESTNET_PLACE.purse?.address : undefined;
  // Whether the visitor chose to pay from the wallet; null until they choose, and then the ledger decides.
  const [viaWallet, setViaWallet] = useState<boolean | null>(null);

  // Which accounts an address owns is found by going through the contract's
  // accounts, which is many reads. It changes only when an account is opened
  // or handed over, so the answer is kept for a minute and thrown away
  // after every call made from here.
  const owned = useRef<{ address: string; accounts: bigint[]; at: number } | null>(null);
  const accountsOf = useCallback(
    async (address: string, fresh: boolean): Promise<bigint[]> => {
      const kept = owned.current;
      if (!fresh && kept && kept.address === address && Date.now() - kept.at < 60_000) return kept.accounts;
      const accounts = await berth.accountsOf(address);
      owned.current = { address, accounts, at: Date.now() };
      return accounts;
    },
    [berth],
  );

  const readMine = useCallback(
    async (address: string, fresh = false): Promise<Mine> => {
      const [accounts, now, held] = await Promise.all([
        accountsOf(address, fresh),
        berth.ledgerTime(),
        // An address without a trustline to the token has no balance to read.
        tokenBalance(NETWORK, token, address).catch(() => undefined),
      ]);
      // An address can own several accounts. One that already pays for this
      // plan is the one to show; otherwise the newest.
      let chosen: Mine = { balance: 0n, held };
      for (const account of accounts) {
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
        if (subscribed) {
          chosen = { account, balance, held, subscribed };
          break;
        }
        if (chosen.account === undefined) chosen = { account, balance, held };
      }
      if (purse && chosen.account !== undefined) {
        const [backing, allowance] = await Promise.all([
          // A failed read leaves both unknown; the next look asks again.
          purseWalletOf(NETWORK, purse, chosen.account).catch(() => null),
          purseAllowance(NETWORK, { token, wallet: address, purse }).catch(() => undefined),
        ]);
        chosen = { ...chosen, enrolled: backing === null ? undefined : backing === address, allowance };
      }
      return chosen;
    },
    [accountsOf, berth, plan.merchant, plan.period, price, token, purse],
  );

  // Kept current while a wallet is connected and nothing is being sent.
  const busyNow = useRef(false);
  busyNow.current = busy !== null;
  useEffect(() => {
    setMine(null);
    setNote(null);
    setViaWallet(null);
    if (!signer) return;
    let live = true;
    // One look at a time: a slow one is not overtaken by the next.
    let looking = false;
    const look = async () => {
      if (busyNow.current || looking) return;
      looking = true;
      try {
        const now = await readMine(signer.address);
        if (live && !busyNow.current) setMine(now);
      } catch {
        // The next look tries again.
      } finally {
        looking = false;
      }
    };
    void look();
    const timer = setInterval(() => void look(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [signer, readMine]);

  /**
   * Makes one call, then reads until the ledger shows what it did. Resolves
   * to true when the call was made.
   */
  const act = async (
    key: string,
    call: (now: Mine) => OwnerCall | PurseCall | Promise<PurseCall>,
    done: string,
    shows: (now: Mine) => boolean,
    /** Says why the call should not be made after all; asked right before building and again before sending. */
    whyNot: (now: Mine) => string | undefined,
  ): Promise<boolean> => {
    if (busy !== null || !signer) return false;
    setBusy(key);
    setSigned(false);
    setNote(null);
    // Only opening an account changes which accounts the address owns.
    const fresh = key === 'open';
    try {
      let hash: string;
      try {
        hash = await alone(`berth-subscribe:${contractId}:${signer.address}`, async () => {
          const check = async (again: boolean) => {
            const now = await readMine(signer.address, again);
            const reason = whyNot(now);
            if (reason) {
              setMine(now);
              throw new Error(reason);
            }
            return now;
          };
          const now = await check(true);
          const what = await call(now);
          if (what.call.startsWith('purse_')) {
            if (!signer.sendPurse) throw new Error('This wallet cannot make that call. Nothing was sent.');
            return signer.sendPurse(what as PurseCall, () => setSigned(true));
          }
          return signer.send(
            what as OwnerCall,
            async () => void (await check(fresh)),
            () => setSigned(true),
          );
        });
      } catch (error) {
        setNote({
          ok: false,
          text:
            error instanceof WrongSignerError
              ? key === 'open'
                ? 'This contract lets only its operator open accounts, so one cannot be opened from here. Nothing was sent. Ask the merchant to open an account for your address.'
                : `This needs the signature of ${error.needed.map((who) => short(who)).join(' and ')}, not of the connected address. Nothing was sent.`
              : explain(error),
        });
        try {
          setMine(await readMine(signer.address, fresh));
        } catch {
          // What the page showed before stays.
        }
        return false;
      }
      // The call is on the ledger. From here on nothing that goes wrong is a
      // failure of the call, only of reading what it did.
      let said = done;
      try {
        // The server may answer from a ledger before the one that took the call.
        let now = await readMine(signer.address, fresh);
        for (let tries = 0; tries < 8 && !shows(now); tries += 1) {
          await pause(1500);
          now = await readMine(signer.address, fresh);
        }
        setMine(now);
      } catch {
        said = `${done} The page could not read the contract just now and shows the change as soon as it can.`;
      }
      setNote({ ok: true, text: said, hash });
      return true;
    } finally {
      setBusy(null);
      setSigned(false);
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
  const deposit = async () => {
    if (typed === undefined || typed <= 0n || !mine) return;
    // What the page showed when the button was pressed. A deposit can be
    // made any number of times, so the one thing that tells a second press
    // from a first is that the balance has moved since.
    const shown = mine.balance;
    const made = await act(
      'deposit',
      (now) => ({ call: 'deposit', to: now.account!, token, amount: typed }),
      `${show(typed)} is in your account.`,
      (now) => now.balance >= shown + typed,
      (now) =>
        now.account === undefined
          ? 'The account could not be found, so nothing was sent.'
          : now.balance !== shown
            ? `The account holds ${show(now.balance)} now, not the ${show(shown)} this page showed when you pressed the button, so nothing was sent. Look at it again and press once more if you still want to add money.`
            : undefined,
    );
    if (made) setAmount('');
  };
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

  // Paying from the wallet is offered where this site knows the purse and a plan bills: its bill can come through the purse.
  const walletOffered =
    purse !== undefined && signer?.sendPurse !== undefined && bound != null && bound.token === token;
  const fromWallet = walletOffered && (viaWallet ?? mine?.enrolled === true);
  const allowed = price * BigInt(chargesAllowed(plan.period));
  const walletReady = mine?.enrolled === true && (mine.allowance ?? 0n) >= price;
  const enroll = () =>
    act(
      'enroll',
      (now) => ({ call: 'purse_enroll', purse: purse!, account: now.account! }),
      'Your wallet is named as the one that pays for this account.',
      (now) => now.enrolled === true,
      (now) =>
        now.account === undefined
          ? 'The account could not be found, so nothing was sent.'
          : now.enrolled
            ? 'Your wallet is named for this account already, so nothing was sent.'
            : undefined,
    );
  const allow = () =>
    act(
      'allow',
      async () => ({
        call: 'purse_approve',
        purse: purse!,
        token,
        amount: allowed,
        until: await purseAllowanceUntil(NETWORK, ALLOWANCE_DAYS),
      }),
      `The purse may take up to ${show(allowed)} from your wallet for charges inside your limit.`,
      (now) => (now.allowance ?? 0n) >= allowed,
      () => undefined,
    );

  const step = !mine
    ? 0
    : mine.subscribed
      ? 4
      : mine.account === undefined
        ? 1
        : mine.balance < price && !(fromWallet && walletReady)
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
        {genuine === false && (
          <p className="error" data-refused="contract">
            The contract in this link does not run the Berth code this site was built with, or nothing is
            deployed there. The page cannot tell what signing a call to it would do, so it asks no wallet to
            sign anything. Do not subscribe; ask whoever sent the link where it comes from.
          </p>
        )}
        {genuine === true && standing === 'stranger' && (
          <p className="error" data-refused="token">
            The token in this link is not XLM or another Stellar asset this page can identify. Paying with it
            would run its own code under your signature, so the page asks no wallet to sign anything. Do not
            subscribe; ask whoever sent the link for one in a Stellar asset.
          </p>
        )}
        {(genuine === undefined || (genuine && standing === 'unread')) && (
          <p className="pub-foot">Checking the contract and the token in this link…</p>
        )}
        {safe && merchant === false && (
          <p className="error">
            Account {plan.merchant.toString()} does not exist in this contract, so there is nobody to pay. Do
            not subscribe; ask whoever sent the link for a new one.
          </p>
        )}
        {safe && unread && merchant === undefined && (
          <p className="pub-foot">Could not read the contract, trying again: {unread}</p>
        )}

        <h2 className="pub-h2">What you agree to</h2>
        <ul className="terms">
          <li>
            The merchant may take{' '}
            <strong>
              at most {show(price)} every {every}
            </strong>{' '}
            from your account in this contract. Anything above that is refused, whoever asks.
          </li>
          <li>
            You sign once. A period is charged once, and a period that was not charged is never owed later.
          </li>
          <li>You can end it at any time and take your money out whenever you like.</li>
          {safe && bound && bound.token === token && (
            <li data-bound-by-plan>
              This merchant has bound itself by a plan. It bills{' '}
              <strong>
                {show(bound.price)} every {periodText(bound.periodSeconds)}
              </strong>{' '}
              and nothing else; the merchant’s own key cannot charge you.
              <ul className="terms-plan">
                {bound.undoSeconds > 0 && bound.maxUndos > 0 && (
                  <li>
                    You can take the latest charge back in full within {periodText(bound.undoSeconds)} of it,
                    without asking{bound.maxUndos === 1 ? ', once' : `, ${bound.maxUndos} times`}.
                  </li>
                )}
                <li>
                  Cancel in the middle of a period and the unused share comes back at once, without asking the
                  merchant.
                </li>
                {bound.trialSeconds > 0 && (
                  <li>
                    Nothing is billed for the first {periodText(bound.trialSeconds)}, once for an account.
                  </li>
                )}
                {bound.maxPauseSeconds > 0 && (
                  <li>You can pause billing for up to {periodText(bound.maxPauseSeconds)}.</li>
                )}
                {bound.noticeSeconds > 0 ? (
                  <li data-plan-notice>
                    A higher price applies only {periodText(bound.noticeSeconds)} after it is announced, never
                    above the limit you sign here.
                  </li>
                ) : (
                  <li data-plan-notice>
                    This plan was made with no notice: a higher price applies as soon as the merchant sets it,
                    never above the limit you sign here.
                  </li>
                )}
                {bound.price > price && (
                  <li>
                    The plan’s price is above the limit in this link, so it could not charge you: ask for a
                    new link.
                  </li>
                )}
                {bound.closed && <li>The merchant has closed this plan: it bills nobody.</li>}
                {record && (
                  <li>
                    <PlanRecord record={record} />
                  </li>
                )}
              </ul>
            </li>
          )}
          {safe && merchant && bound === null && (
            <li className="hint">
              This merchant is not bound by a plan: within your limit, how much it charges and when is up to
              the merchant.
            </li>
          )}
          {safe && (
            <li className="hint">
              <BerthAdmin contractId={contractId} network={NETWORK} />
            </li>
          )}
        </ul>

        {safe && merchant && (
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
                      It holds the money the plan is paid from. Only your wallet can take money out of it.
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
                {fromWallet ? (
                  <li className={`step step-${state(2)}`} data-sub-from="wallet">
                    <span className="step-mark" aria-hidden>
                      {step > 2 ? '✓' : '2'}
                    </span>
                    <span>
                      {walletReady
                        ? 'Paid from your wallet at each charge'
                        : 'Pay from your wallet at each charge'}
                      <small>
                        Nothing is paid in ahead. At each bill the purse contract takes the price from your
                        wallet in the same transaction, never above the limit you sign. You can set a budget
                        or stop it under “My subscriptions”.
                      </small>
                      {step === 2 && (
                        <span className="sub-act">
                          {!mine.enrolled ? (
                            <button
                              type="button"
                              className="btn btn-primary"
                              data-action="sub-enroll"
                              disabled={busy !== null}
                              aria-busy={busy === 'enroll'}
                              onClick={() => void enroll()}
                            >
                              {busy === 'enroll' && <span className="spinner" aria-hidden />}
                              Name my wallet for this account{with_}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-primary"
                              data-action="sub-allow"
                              disabled={busy !== null}
                              aria-busy={busy === 'allow'}
                              onClick={() => void allow()}
                            >
                              {busy === 'allow' && <span className="spinner" aria-hidden />}
                              Let the purse take up to {show(allowed)}
                              {with_}
                            </button>
                          )}
                          <small>
                            Two signatures: one names your wallet for this account, one is an allowance on the
                            token of {show(allowed)}, {chargesAllowed(plan.period)} charges, good for{' '}
                            {ALLOWANCE_DAYS} days. When it is used up or has expired, a bill is refused until
                            you give a new one here.{' '}
                            {!mine.enrolled && (
                              <button
                                type="button"
                                className="link"
                                data-action="sub-from-account"
                                disabled={busy !== null}
                                onClick={() => setViaWallet(false)}
                              >
                                Pay money in instead
                              </button>
                            )}
                          </small>
                        </span>
                      )}
                    </span>
                  </li>
                ) : (
                  <li className={`step step-${state(2)}`}>
                    <span className="step-mark" aria-hidden>
                      {step > 2 ? '✓' : '2'}
                    </span>
                    <span>
                      {mine.account === undefined
                        ? 'Money in the account'
                        : `The account holds ${show(mine.balance)}`}
                      <small>
                        Each period’s {show(price)} is taken from it. If it holds less, the plan is past due
                        until you add money; nothing else of yours can be touched.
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
                            {step === 2 ? 'Put' : 'Add'}{' '}
                            {typed !== undefined && typed > 0n ? show(typed) : ''}{' '}
                            {step === 2 ? 'in the account' : 'more'}
                            {with_}
                          </button>
                          {mine.held !== undefined && (
                            <small>
                              Your wallet holds {show(mine.held)}. One period needs {show(price)}; put in more
                              to pay for several.
                            </small>
                          )}
                          {walletOffered && step === 2 && (
                            <small>
                              <button
                                type="button"
                                className="link"
                                data-action="sub-from-wallet"
                                disabled={busy !== null}
                                onClick={() => setViaWallet(true)}
                              >
                                Or pay from your wallet at each charge, with nothing paid in
                              </button>
                            </small>
                          )}
                        </span>
                      )}
                    </span>
                  </li>
                )}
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
            {step === 4 && billing && manage && (
              <div className="sub-done" data-subscribed={mine!.subscribed!.number}>
                <p>
                  <strong>
                    {billing.state === 'paid'
                      ? `Paid until ${when(billing.paidThrough)}.`
                      : billing.state === 'short' && walletReady
                        ? `The merchant’s next bill takes this period’s ${show(price)} from your wallet.`
                        : billing.state === 'short' && mine!.enrolled
                          ? `Your wallet pays for this account, but its allowance to the purse is below this period’s ${show(price)}: a bill is refused until you give a new one.`
                          : billing.state === 'short'
                            ? `The account holds less than this period’s ${show(price)}. Add money above and the merchant’s next run charges it.`
                            : `The merchant’s biller charges this period’s ${show(price)} at its next run.`}
                  </strong>{' '}
                  Subscription {mine!.account!.toString()}/{mine!.subscribed!.number} is on the ledger.
                </p>
                {mine!.enrolled && !walletReady && mine!.balance < price && signer?.sendPurse && (
                  <p className="sub-act">
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-action="sub-allow"
                      disabled={busy !== null}
                      aria-busy={busy === 'allow'}
                      onClick={() => void allow()}
                    >
                      {busy === 'allow' && <span className="spinner" aria-hidden />}
                      Let the purse take up to {show(allowed)}
                      {with_}
                    </button>
                  </p>
                )}
                <p className="sub-manage">
                  <a className="btn btn-plain" href={manage}>
                    See or end your subscriptions
                  </a>
                  <Copy text={`${location.origin}${location.pathname}${manage}`} label="copy that link" />
                </p>
                <p className="hint">
                  Keep the link: it shows what was charged and lets you end the subscription or take your
                  money out.
                </p>
              </div>
            )}
          </>
        )}
        {/* What a refused step said stays readable after the page has taken the wallet away. */}
        {!(safe && merchant) && note && !note.ok && <p className="error">{note.text}</p>}
      </div>
    </PublicShell>
  );
}
