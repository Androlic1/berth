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
import {
  FlowStopped,
  payInAmount,
  runSubscribe,
  signatures,
  subscribeSteps,
  subscribeStepsLeft,
  type SubscribeStep,
  type SubscribeWay,
} from '../flow';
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
 * The page a merchant's subscribe link opens. It shows the plan, and one
 * button takes a customer with a wallet through the things the plan needs:
 * an account of their own in the contract, money in it, and their signature
 * under a limit. On the reference contract, for a merchant bound by a
 * plan, the customer can pay from the wallet at each charge and put
 * nothing in. Each of these is a transaction of its own, so the wallet is
 * asked once for each; the page goes through them in order and, when one
 * is declined or fails, goes on from there at the next press. It holds no
 * key; every call is shown and signed by the wallet. It works for any Berth
 * deployment on testnet.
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
  // True from the press of the one button until its last step is done or one stops it.
  const [flowing, setFlowing] = useState(false);
  const running = useRef(false);
  // Where the press stopped and why, until the next press.
  const [stopped, setStopped] = useState<{ step?: SubscribeStep; text: string } | null>(null);
  // The transaction of each step made from this page.
  const [hashes, setHashes] = useState<Partial<Record<SubscribeStep, string>>>({});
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
  busyNow.current = busy !== null || flowing;
  useEffect(() => {
    setMine(null);
    setNote(null);
    setStopped(null);
    setHashes({});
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

  /** What a step that was sent left behind: its transaction, and the ledger read after it, when it could be read. */
  interface Sent {
    hash: string;
    now?: Mine;
  }
  /**
   * Makes one call, then reads until the ledger shows what it did. Throws,
   * with the reason in words, when the call was not made.
   */
  const send = async (
    key: SubscribeStep,
    call: (now: Mine) => OwnerCall | PurseCall | Promise<PurseCall>,
    shows: (now: Mine) => boolean,
    /** Says why the call should not be made after all; asked right before building and again before sending. */
    whyNot: (now: Mine) => string | undefined,
  ): Promise<Sent> => {
    if (!signer) throw new Error('No wallet is connected. Nothing was sent.');
    setBusy(key);
    setSigned(false);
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
        try {
          setMine(await readMine(signer.address, fresh));
        } catch {
          // What the page showed before stays.
        }
        throw new Error(
          error instanceof WrongSignerError
            ? key === 'open'
              ? 'This contract lets only its operator open accounts, so one cannot be opened from here. Nothing was sent. Ask the merchant to open an account for your address.'
              : `This needs the signature of ${error.needed.map((who) => short(who)).join(' and ')}, not of the connected address. Nothing was sent.`
            : explain(error),
        );
      }
      // The call is on the ledger. From here on nothing that goes wrong is a
      // failure of the call, only of reading what it did.
      try {
        // The server may answer from a ledger before the one that took the call.
        let now = await readMine(signer.address, fresh);
        for (let tries = 0; tries < 8 && !shows(now); tries += 1) {
          await pause(1500);
          now = await readMine(signer.address, fresh);
        }
        setMine(now);
        return { hash, now };
      } catch {
        return { hash };
      }
    } finally {
      setBusy(null);
      setSigned(false);
    }
  };

  // Paying from the wallet is offered where this site knows the purse and a plan bills: its bill can come through the purse.
  const walletOffered =
    purse !== undefined && signer?.sendPurse !== undefined && bound != null && bound.token === token;
  // An account the wallet already pays for goes on that way, unless it holds the price itself.
  const fromWallet = walletOffered && (viaWallet ?? (mine?.enrolled === true && mine.balance < price));
  const allowed = price * BigInt(chargesAllowed(plan.period));
  const walletReady = mine?.enrolled === true && (mine.allowance ?? 0n) >= price;
  const with_ = signer?.asks ? ` with ${signer.name}` : '';

  // What the visitor asked to pay in beyond what is missing: zero when nothing is typed, undefined when it is no amount.
  const extra = fromWallet || amount.trim() === '' ? 0n : parseAmount(amount);
  const way: SubscribeWay = { price, fromWallet, payIn: extra ?? 0n };
  const rows = subscribeSteps(fromWallet);
  const left = mine ? subscribeStepsLeft(mine, way) : rows;
  const paysIn = mine ? payInAmount(mine, way) : price;
  // One period's price has to be in the account before the limit is signed.
  const tooLittle = !fromWallet && mine !== null && (extra === undefined || mine.balance + paysIn < price);

  /** The call of each step, as the ledger stands at `now`. */
  const step = (key: SubscribeStep, now: Mine, here: SubscribeWay): Promise<Sent> => {
    if (key === 'open') {
      return send(
        key,
        () => ({ call: 'open_account' }),
        (after) => after.account !== undefined,
        (again) =>
          again.account !== undefined
            ? 'This address has an account here already, so nothing was sent.'
            : undefined,
      );
    }
    if (key === 'deposit') {
      // A deposit can be made any number of times, so the one thing that
      // tells a second from a first is that the balance has moved since.
      const shown = now.balance;
      const pays = payInAmount(now, here);
      return send(
        key,
        (again) => ({ call: 'deposit', to: again.account!, token, amount: pays }),
        (after) => after.balance >= shown + pays,
        (again) =>
          again.account === undefined
            ? 'The account could not be found, so nothing was sent.'
            : again.balance !== shown
              ? `The account holds ${show(again.balance)} now, not the ${show(shown)} this page read a moment ago, so nothing was sent.`
              : undefined,
      );
    }
    if (key === 'enroll') {
      return send(
        key,
        (again) => ({ call: 'purse_enroll', purse: purse!, account: again.account! }),
        (after) => after.enrolled === true,
        (again) =>
          again.account === undefined
            ? 'The account could not be found, so nothing was sent.'
            : again.enrolled
              ? 'Your wallet is named for this account already, so nothing was sent.'
              : undefined,
      );
    }
    if (key === 'allow') {
      return send(
        key,
        async () => ({
          call: 'purse_approve',
          purse: purse!,
          token,
          amount: allowed,
          until: await purseAllowanceUntil(NETWORK, ALLOWANCE_DAYS),
        }),
        (after) => (after.allowance ?? 0n) >= allowed,
        () => undefined,
      );
    }
    return send(
      key,
      (again) => ({
        call: 'subscribe',
        payer: again.account!,
        merchant: plan.merchant,
        token,
        limit: price,
        periodSeconds: plan.period,
      }),
      (after) => after.subscribed !== undefined,
      (again) =>
        again.subscribed
          ? 'You are subscribed to this plan already, so nothing was sent.'
          : again.account === undefined
            ? 'The account could not be found, so nothing was sent.'
            : undefined,
    );
  };

  /**
   * One press: does every step the ledger does not show as done, in order.
   * The wallet is asked once for each. A step that fails, or a signature
   * that is declined, stops it there; the next press reads the ledger again
   * and goes on from the first step that is not done.
   */
  const go = async () => {
    if (running.current || !signer || !mine || tooLittle) return;
    running.current = true;
    setFlowing(true);
    setStopped(null);
    setNote(null);
    try {
      await runSubscribe<Mine>({
        way,
        read: () => readMine(signer.address, true),
        step,
        onRead: setMine,
        onSent: (key, hash) => {
          setHashes((before) => ({ ...before, [key]: hash }));
          if (key === 'deposit') setAmount('');
        },
      });
      setNote({ ok: true, text: 'You are subscribed.' });
    } catch (error) {
      setStopped({
        step: error instanceof FlowStopped ? error.step : undefined,
        text: explain(error instanceof FlowStopped ? error.cause : error),
      });
    } finally {
      running.current = false;
      setFlowing(false);
    }
  };

  /** A new allowance for a subscription that is paid from the wallet, when the old one is used up or has expired. */
  const allow = async () => {
    if (running.current || !mine) return;
    running.current = true;
    setFlowing(true);
    setStopped(null);
    setNote(null);
    try {
      const sent = await step('allow', mine, way);
      setNote({
        ok: true,
        text: `The purse may take up to ${show(allowed)} from your wallet for charges inside your limit.${sent.now ? '' : ' The page could not read the contract just now and shows the change as soon as it can.'}`,
        hash: sent.hash,
      });
    } catch (error) {
      setNote({ ok: false, text: explain(error) });
    } finally {
      running.current = false;
      setFlowing(false);
    }
  };

  const subscribed = mine?.subscribed !== undefined;
  /** What each step is called in the line that counts the signatures. */
  const asks: Record<SubscribeStep, string> = {
    open: 'open your account',
    deposit: `pay in ${show(paysIn)}`,
    enroll: 'name your wallet for the account',
    allow: `allow the purse up to ${show(allowed)}`,
    agree: 'sign the limit',
  };
  const manage = mine?.account !== undefined ? `#/account/${berth.addressOf(mine.account)}` : undefined;
  const billing = mine?.subscribed?.billing;

  return (
    <PublicShell contractId={contractId}>
      <div className={subscribed ? 'pub-card pub-paid' : 'pub-card'}>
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
            <SignerPick
              contractId={contractId}
              signer={signer}
              onChange={setSigner}
              locked={busy !== null || flowing}
            />
            {signer && !mine && <p className="hint">Reading what this address has in the contract…</p>}
            {signer && mine && walletOffered && !subscribed && (
              <div className="sub-way" role="radiogroup" aria-label="How to pay" data-sub-way>
                <label>
                  <input
                    type="radio"
                    name="sub-way"
                    data-action="sub-from-account"
                    checked={!fromWallet}
                    disabled={flowing}
                    onChange={() => setViaWallet(false)}
                  />
                  <span>
                    Pay in ahead
                    <small>
                      Money goes into your account in the contract, and each charge is taken from it.
                    </small>
                  </span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="sub-way"
                    data-action="sub-from-wallet"
                    checked={fromWallet}
                    disabled={flowing}
                    onChange={() => setViaWallet(true)}
                  />
                  <span>
                    Pay from your wallet at each charge
                    <small>Nothing is paid in. It takes one signature more now.</small>
                  </span>
                </label>
              </div>
            )}
            {signer && mine && (
              <ol className="steps sub-steps" data-sub-from={fromWallet ? 'wallet' : 'account'}>
                {rows.map((key, index) => {
                  const done = !left.includes(key);
                  const failed = !done && stopped?.step === key;
                  const state = done ? 'done' : busy === key ? 'running' : 'waiting';
                  return (
                    <li key={key} className={`step step-${state}`} data-sub-step={key} data-state={state}>
                      <span className="step-mark" aria-hidden>
                        {done ? '✓' : index + 1}
                      </span>
                      <span>
                        {key === 'open' &&
                          (mine.account === undefined
                            ? 'An account of your own in this contract'
                            : `Account ${mine.account.toString()} is yours`)}
                        {key === 'deposit' &&
                          (mine.account === undefined
                            ? 'Money in the account'
                            : `The account holds ${show(mine.balance)}`)}
                        {key === 'enroll' &&
                          (mine.enrolled
                            ? 'Your wallet pays for this account'
                            : 'Your wallet named for the account')}
                        {key === 'allow' &&
                          (done
                            ? `The purse may take up to ${show(mine.allowance ?? 0n)} from your wallet`
                            : `An allowance of ${show(allowed)} to the purse`)}
                        {key === 'agree' &&
                          (done ? 'You agreed to the plan' : 'Your signature under the limit')}
                        {busy === key && <span className="spinner" aria-hidden />}{' '}
                        {hashes[key] && (
                          <a
                            className="link"
                            href={NETWORK.explorerTx(hashes[key])}
                            target="_blank"
                            rel="noreferrer"
                            data-sub-tx={key}
                          >
                            transaction ↗
                          </a>
                        )}
                        <small>
                          {key === 'open' &&
                            (fromWallet
                              ? 'The subscription is kept under it. Only your wallet can take money out of it.'
                              : 'It holds the money the plan is paid from. Only your wallet can take money out of it.')}
                          {key === 'deposit' &&
                            `Each period’s ${show(price)} is taken from it. If it holds less, the plan is past due until you add money; nothing else of yours can be touched.`}
                          {key === 'enroll' &&
                            'Nothing is paid in ahead. At each bill the purse contract takes the price from your wallet in the same transaction, never above the limit you sign. You can set a budget or stop it under “My subscriptions”.'}
                          {key === 'allow' &&
                            `It is an allowance on the token of ${show(allowed)}, ${chargesAllowed(plan.period)} charges, good for ${ALLOWANCE_DAYS} days. When it is used up or has expired, a bill is refused until you give a new one here.`}
                          {key === 'agree' &&
                            `At most ${show(price)} every ${every}, to account ${plan.merchant.toString()}.`}
                        </small>
                        {key === 'deposit' && !subscribed && (
                          <span className="sub-act">
                            <input
                              className="sub-amount"
                              aria-label={`Amount to put in, ${tokenName(token)}`}
                              inputMode="decimal"
                              placeholder={mine.balance < price ? show(price - mine.balance) : 'nothing more'}
                              value={amount}
                              disabled={flowing}
                              onChange={(e) => setAmount(e.target.value)}
                            />
                            <small>
                              {mine.held !== undefined && `Your wallet holds ${show(mine.held)}. `}
                              One period needs {show(price)}; put in more to pay for several.
                            </small>
                          </span>
                        )}
                        {failed && (
                          <span className="error sub-stopped" role="alert" data-sub-stopped={key}>
                            {stopped.text}
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
            {signer && mine && !subscribed && (
              <div className="sub-go">
                <button
                  type="button"
                  className="btn btn-primary"
                  data-action="sub-go"
                  data-left={left.length}
                  disabled={flowing || tooLittle}
                  aria-busy={flowing}
                  onClick={() => void go()}
                >
                  {flowing && <span className="spinner" aria-hidden />}
                  {stopped ? 'Continue' : 'Subscribe'}
                  {with_}
                </button>
                <span className="hint" data-sub-asks>
                  {tooLittle
                    ? `One period needs ${show(price)} in the account: put in at least ${show(price - mine.balance)}.`
                    : `${signer.asks ? `${signer.name} asks for` : `It takes`} ${signatures(left.length)}${left.length > 1 ? ', one after another' : ''}: ${left.map((key) => asks[key]).join(', ')}.${
                        left.length > 1
                          ? ' A Stellar transaction carries one contract call, so each is a transaction of its own.'
                          : ''
                      }${stopped ? ' What is done already is not sent again.' : ''}`}
                </span>
              </div>
            )}
            {stopped && stopped.step === undefined && (
              <p className="error" role="alert" data-sub-stopped="read">
                {stopped.text}
              </p>
            )}
            {signer?.asks && busy !== null && !signed && <SignerClock key={busy} name={signer.name} />}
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
            {subscribed && billing && manage && (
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
                            ? `The account holds less than this period’s ${show(price)}. Add money on the page linked below and the merchant’s next run charges it.`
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
                      disabled={flowing}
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
        {!(safe && merchant) && stopped && <p className="error">{stopped.text}</p>}
        {!(safe && merchant) && note && !note.ok && <p className="error">{note.text}</p>}
      </div>
    </PublicShell>
  );
}
