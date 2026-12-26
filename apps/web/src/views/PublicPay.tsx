import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { audit, type AuditReport } from '@berth/attester';
import {
  Berth,
  InvoiceStatus,
  invoiceLabel,
  isDepositAddress,
  isInvoiceId,
  parseDepositAddress,
  scanContractEvents,
  type Account,
  type Invoice,
} from '@berth/sdk';
import { Logo } from '../App';
import { NETWORK, Sandbox, XLM } from '../sandbox';
import {
  Chip,
  Copy,
  DepositAddress,
  Qr,
  TokenSelect,
  clock,
  explain,
  money,
  parseAmount,
  short,
  tokenName,
  tokenNote,
  tokenStanding,
  useCountdown,
  useTokenNames,
} from '../ui';
import { FeeNote, SignerSending } from '../signer';
import { useRunsBerth } from '../trust';
import { UNREADABLE, leftToPay, whyNot, type Due } from '../due';
import { payingAlone, payingElsewhere, usePayingElsewhere, type Paying } from '../paying';
import {
  ANSWER_TIME,
  WALLETS,
  collectWithWallet,
  connectWallet,
  payWithWallet,
  usableWallets,
  type Connected,
  type Wallet,
} from '../wallet';

interface State {
  invoice?: Invoice;
  account?: Account;
  report: AuditReport;
  /** Sent back to payers by an exact invoice: amount and transaction. */
  returned: { amount: bigint; txHash: string }[];
  /** The drop address of this id, when the deployment has drop addresses turned on. */
  drop?: string;
  /** What waits at the drop address, by token. Only tokens with something waiting. */
  waiting: Record<string, bigint>;
  /** The last read of the drop address failed, so `waiting` may be out of date. */
  unread: boolean;
  /** Credited through the contract itself: collected from the drop address, or deposited directly. */
  direct: Direct[];
  at: number;
}

interface Direct {
  amount: bigint;
  token: string;
  txHash: string;
  /** True when it came through the drop address. */
  drop: boolean;
}

/** The sandbox made in this browser, when the page shows one of its own contract's addresses. */
function ownSandbox(contractId: string): Sandbox | null {
  const own = Sandbox.load();
  return own && own.contractId === contractId ? own : null;
}

/**
 * The page a payer gets: one deposit address, what is due, and whether the
 * ledger has seen the money yet. It works for any Berth deployment on
 * testnet and holds no key. Everything it shows is read from the ledger.
 */
export function PublicPay({ address }: { address: string }) {
  const parsed = useMemo(() => {
    try {
      return isDepositAddress(address) ? parseDepositAddress(address) : undefined;
    } catch {
      return undefined;
    }
  }, [address]);
  if (!parsed) {
    return (
      <PublicShell>
        <div className="pub-card">
          <h1>This is not a deposit address</h1>
          <p className="lead">
            A Berth payment link ends in an address that starts with W and is 69 characters long. This one
            does not parse: <code className="mono wrap">{address || '(empty)'}</code>
          </p>
        </div>
      </PublicShell>
    );
  }
  return <Pay address={address} contractId={parsed.contractId} id={parsed.id} />;
}

function Pay({ address, contractId, id }: { address: string; contractId: string; id: bigint }) {
  const berth = useMemo(() => new Berth({ contractId, network: NETWORK }), [contractId]);
  const [state, setState] = useState<State | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const reading = useRef(false);
  // Whether drop addresses are on never changes back, so it is asked until it is yes.
  const drops = useRef(false);
  // What was last read at the drop address, by token.
  const lastHeld = useRef<Record<string, bigint>>({});

  const refresh = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    try {
      const read = () =>
        isInvoiceId(id)
          ? berth.invoice(id).then((invoice) => [invoice, undefined] as const)
          : berth.account(id).then((account) => [undefined, account] as const);
      // Reading the payments takes a few seconds. If the invoice changed
      // while that went on, the two would not belong together (a payment
      // shown as credited next to an invoice still shown as open), so the
      // payments are read again against the newer invoice.
      const same = (x: Awaited<ReturnType<typeof read>>, y: Awaited<ReturnType<typeof read>>) =>
        x[0]?.status === y[0]?.status && x[0]?.received === y[0]?.received;
      if (!drops.current) drops.current = (await berth.dropCode()) !== undefined;
      const drop = drops.current ? berth.dropAddress(id) : undefined;
      let before = await read();
      let [invoice, account] = before;
      let waiting: State['waiting'] = {};
      let unread = false;
      let report: AuditReport;
      let events: Awaited<ReturnType<typeof scanContractEvents>>;
      for (let attempt = 0; ; attempt += 1) {
        // An account can be paid in any token, so every token this page can
        // name is checked; the audit adds the ones it finds deposits in.
        const tokens = [...new Set([before[0]?.token ?? XLM, ...(ownSandbox(contractId)?.tokens ?? [])])];
        // An invoice takes one token. An account takes any, so each is looked at.
        const dropTokens = !drop ? [] : before[0] ? [before[0].token] : tokens;
        let held: (bigint | undefined)[];
        [report, events, held] = await Promise.all([
          audit({ berth, tokens }),
          scanContractEvents({ rpcUrl: NETWORK.rpcUrl, contractId, startLedger: await berth.since() }),
          Promise.all(dropTokens.map((token) => berth.collectable(id, token).catch(() => undefined))),
        ]);
        waiting = {};
        unread = false;
        dropTokens.forEach((token, i) => {
          // A read that failed is not a zero: the last amount that was read
          // stays on the page and paying waits until the next read works.
          const units = held[i];
          if (units === undefined) unread = true;
          else lastHeld.current[token] = units;
          const shown = units ?? lastHeld.current[token] ?? 0n;
          if (shown > 0n) waiting[token] = shown;
        });
        const after = await read();
        [invoice, account] = after;
        if (same(before, after) || attempt >= 2) break;
        before = after;
      }
      const returned = events.decoded
        .filter((e) => e.name === 'invoice_returned' && e.topics[0] === id)
        .map((e) => ({ amount: (e.data as { amount: bigint }).amount, txHash: e.txHash }));
      const direct = events.decoded
        .filter((e) => e.name === 'deposited' && e.topics[0] === id)
        .map((e) => {
          const data = e.data as { amount: bigint; from: string };
          return {
            amount: data.amount,
            token: String(e.topics[1]),
            txHash: e.txHash,
            drop: data.from === drop,
          };
        });
      setState({ invoice, account, report, returned, drop, waiting, unread, direct, at: Date.now() });
      setProblem(null);
    } catch (error) {
      setProblem(explain(error));
    } finally {
      reading.current = false;
    }
  }, [berth, contractId, id]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 4000);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!state) {
    return (
      <PublicShell>
        <div className="pub-card">
          {problem ? (
            <p className="error">Could not read the contract: {problem}</p>
          ) : (
            <div className="loading">Reading the ledger…</div>
          )}
        </div>
      </PublicShell>
    );
  }
  const payments = state.report.deposits.filter((d) => d.deposit.id === id);
  return (
    <PublicShell contractId={contractId}>
      <TokenNames tokens={[...state.report.books.map((b) => b.token), state.invoice?.token ?? XLM]} />
      {isInvoiceId(id) ? (
        state.invoice ? (
          <InvoicePage
            address={address}
            id={id}
            invoice={state.invoice}
            payments={payments}
            returned={state.returned}
            drop={state.drop}
            waiting={state.waiting}
            unread={state.unread}
            direct={state.direct}
            contractId={contractId}
            refresh={refresh}
          />
        ) : (
          <div className="pub-card">
            <h1>No such invoice</h1>
            <p className="lead">
              Contract {short(contractId, 5, 5)} has no invoice {invoiceLabel(id)}. Do not pay this address:
              money sent to an id that matches nothing goes to the operator’s house account.
            </p>
          </div>
        )
      ) : (
        <AccountPage
          address={address}
          id={id}
          exists={id === 0n || state.account !== undefined}
          tokens={[...new Set([XLM, ...state.report.books.map((b) => b.token)])]}
          payments={payments}
          drop={state.drop}
          waiting={state.waiting}
          direct={state.direct}
          contractId={contractId}
          refresh={refresh}
        />
      )}
      {problem && <p className="pub-foot">Last read failed, trying again: {problem}</p>}
    </PublicShell>
  );
}

type Payments = AuditReport['deposits'];

/** Learns the names of the tokens on the page and draws the page again when they are known. */
function TokenNames({ tokens }: { tokens: string[] }) {
  useTokenNames(tokens);
  return null;
}

function InvoicePage(props: {
  address: string;
  id: bigint;
  invoice: Invoice;
  payments: Payments;
  returned: State['returned'];
  drop?: string;
  waiting: State['waiting'];
  unread: boolean;
  direct: Direct[];
  contractId: string;
  refresh: () => Promise<void>;
}) {
  const { invoice, payments } = props;
  const { contractId, id, drop } = props;
  // What is left to pay at this moment, read from the ledger again.
  const dueNow = useCallback(
    () => leftToPay(new Berth({ contractId, network: NETWORK }), id, drop !== undefined),
    [contractId, id, drop],
  );
  const left = useCountdown(invoice.expires_at);
  const paid = invoice.status === InvoiceStatus.Paid;
  const open = invoice.status === InvoiceStatus.Open;
  const due = invoice.amount > invoice.received ? invoice.amount - invoice.received : 0n;
  const waiting = payments.filter((d) => d.verdict === 'unreported' || d.verdict === 'pending');
  const atDrop = props.waiting[invoice.token] ?? 0n;
  const stage = paid ? 3 : waiting.length > 0 || atDrop > 0n ? 1 : invoice.received > 0n ? 2 : 0;
  const percent =
    invoice.amount === 0n ? 0 : Math.min(100, Number((invoice.received * 100n) / invoice.amount));
  return (
    <div className={paid ? 'pub-card pub-paid' : 'pub-card'}>
      <div className="pay-head">
        <div>
          <span className="eyebrow">
            Invoice {invoiceLabel(props.id)}
            {invoice.memo ? ` · ${invoice.memo}` : ''}
          </span>
          <div className="pay-amount">{money(paid ? invoice.amount : due, invoice.token)}</div>
          <span className="pay-sub">
            {paid
              ? 'paid in full'
              : !open
                ? 'this invoice is closed, do not pay it'
                : invoice.received > 0n
                  ? `still due, ${money(invoice.received, invoice.token)} of ${money(invoice.amount, invoice.token)} received`
                  : 'due'}
          </span>
        </div>
        <div className="pay-status">
          {paid ? (
            <Chip tone="ok">paid</Chip>
          ) : open ? (
            <Chip tone={invoice.received > 0n ? 'wait' : 'info'}>
              {invoice.received > 0n ? 'part paid' : 'open'}
            </Chip>
          ) : (
            <Chip tone="mute">{invoice.status === InvoiceStatus.Expired ? 'expired' : 'cancelled'}</Chip>
          )}
          {open && left !== undefined && <span className="countdown mono">{clock(left)}</span>}
        </div>
      </div>
      <div className="progress" aria-hidden>
        <span style={{ width: `${percent}%` }} />
      </div>
      <ol className="stages">
        {['Waiting for payment', 'Seen on the ledger', 'Confirmed', 'Settled'].map((label, index) => (
          <li
            key={label}
            className={
              index < stage || stage === 3
                ? 'stage stage-done'
                : index === stage
                  ? 'stage stage-now'
                  : 'stage'
            }
          >
            {label}
          </li>
        ))}
      </ol>

      {!open && invoice.escrow > 0n && (
        <p className="notice notice-wait">
          <strong>{money(invoice.escrow, invoice.token)}</strong> arrived that this invoice did not ask for,
          late or extra. The contract holds it apart from the merchant&rsquo;s balance until the merchant
          refunds or accepts it.
        </p>
      )}
      {/* Money can reach the drop address of a closed invoice too, and stays
          there unseen until somebody collects it. */}
      {((open && due > 0n) || atDrop > 0n) && (
        <HowToPay
          address={props.address}
          id={props.id}
          drop={props.drop}
          atDrop={atDrop}
          late={!open}
          token={invoice.token}
          // What already waits at the drop counts towards what is due, so
          // the button asks only for the rest.
          amount={due > atDrop ? due - atDrop : due}
          payable={open && due > atDrop}
          unread={props.unread}
          inFlight={waiting.length > 0}
          dueNow={dueNow}
          contractId={props.contractId}
          refresh={props.refresh}
          settled={`${invoice.status}:${invoice.received}:${atDrop}`}
          note={
            invoice.refund_excess
              ? 'This invoice is exact. If you send more than is due, the extra comes back to your wallet by itself.'
              : 'Send exactly what is due. Anything extra is held apart until the merchant refunds it.'
          }
        />
      )}
      <Receipt
        payments={payments}
        direct={props.direct}
        returned={props.returned}
        token={invoice.token}
        paid={paid}
      />
    </div>
  );
}

function AccountPage(props: {
  address: string;
  id: bigint;
  exists: boolean;
  /** The tokens the page offers to pay in. */
  tokens: string[];
  payments: Payments;
  drop?: string;
  waiting: State['waiting'];
  direct: Direct[];
  contractId: string;
  refresh: () => Promise<void>;
}) {
  const [amount, setAmount] = useState('10');
  const [chosen, setChosen] = useState(XLM);
  const token = props.tokens.includes(chosen) ? chosen : XLM;
  const units = parseAmount(amount);
  if (!props.exists) {
    return (
      <div className="pub-card">
        <h1>No such account</h1>
        <p className="lead">
          Contract {short(props.contractId, 5, 5)} has no account {props.id.toString()}. Do not pay this
          address.
        </p>
      </div>
    );
  }
  return (
    <div className="pub-card">
      <div className="pay-head">
        <div>
          <span className="eyebrow">Deposit address</span>
          <div className="pay-amount">
            {props.id === 0n ? 'House account' : `Account ${props.id.toString()}`}
          </div>
          <span className="pay-sub">any amount, any time</span>
        </div>
      </div>
      <div className="form-row form-tight form-pair pub-amount">
        <label className="field">
          <span className="field-label">Amount to send, {tokenName(token)}</span>
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            aria-invalid={!units}
          />
        </label>
        {props.tokens.length > 1 && (
          <label className="field">
            <span className="field-label">Token</span>
            <TokenSelect tokens={props.tokens} value={token} onChange={setChosen} />
          </label>
        )}
      </div>
      <HowToPay
        address={props.address}
        id={props.id}
        drop={props.drop}
        atDrop={props.waiting[token] ?? 0n}
        token={token}
        amount={units}
        contractId={props.contractId}
        refresh={props.refresh}
        settled={`${props.payments.length}:${props.direct.length}:${props.waiting[token] ?? 0n}`}
        note="The address itself says which account is credited. There is no memo to forget."
      />
      <Receipt payments={props.payments} direct={props.direct} returned={[]} token={token} paid={false} />
    </div>
  );
}

function HowToPay(props: {
  address: string;
  id: bigint;
  /** The drop address of the same id, when the deployment offers one. */
  drop?: string;
  /** What waits at the drop address in this token, not collected yet. */
  atDrop: bigint;
  token: string;
  amount: bigint | undefined;
  /** False when what waits at the drop address already covers what is due. */
  payable?: boolean;
  /** The invoice has closed: what is collected now is a late payment. */
  late?: boolean;
  /** A payment of this invoice is on the ledger and not credited yet. */
  inFlight?: boolean;
  /** For an invoice: what is left to pay right now, read from the ledger. */
  dueNow?: () => Promise<Due>;
  /** The drop address could not be read; what waits there is not known. */
  unread?: boolean;
  contractId: string;
  refresh: () => Promise<void>;
  /** Changes when the page sees the payment arrive. */
  settled: string;
  note: string;
}) {
  // The wallets this browser can use, and the one the payer connected.
  // Web wallets need nothing installed, so they are there from the start;
  // extensions join once they answer.
  const [usable, setUsable] = useState<Wallet[]>(() => WALLETS.filter((w) => w.kind === 'web'));
  const [wallet, setWallet] = useState<Connected | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Whether the wallet has answered the request that is running.
  const [answered, setAnswered] = useState(false);
  // A wallet is asked to sign only what this page can vouch for: a transfer
  // of a Stellar asset, and a call of a contract that runs this site's code.
  // The address and, through the contract, the token come from a link.
  useTokenNames([props.token]);
  const genuine = useRunsBerth(props.contractId);
  const standing = tokenStanding(props.token);
  const signs = genuine === true && standing === 'asset';
  // Which of the two addresses the payer uses.
  const [chosen, setChosen] = useState<'w' | 'drop'>('w');
  const via = props.drop ? chosen : 'w';
  const target = via === 'drop' ? props.drop! : props.address;
  // A payment that was sent and has not shown up yet. Until it does, the
  // buttons stay locked, so nobody pays a second time while waiting.
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => {
    if (sent === null) return;
    if (sent !== props.settled) return setSent(null);
    const timer = setTimeout(() => setSent(null), 120_000);
    return () => clearTimeout(timer);
  }, [sent, props.settled]);
  // Another tab of this browser may be paying the same id; an account takes
  // any number of deposits, an invoice should be paid once.
  const elsewhere = usePayingElsewhere(props.contractId, props.id) && isInvoiceId(props.id);
  const waits = elsewhere || props.inFlight === true || props.unread === true;
  const locked = busy !== null || sent !== null || waits;
  const [result, setResult] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  // A sandbox made in this browser can pay its own contract's addresses.
  const sandbox = useMemo(() => {
    const own = ownSandbox(props.contractId);
    return own && own.tokens.includes(props.token) ? own : null;
  }, [props.contractId, props.token]);
  const note = tokenNote(props.token);

  useEffect(() => {
    let live = true;
    void usableWallets().then((found) => live && setUsable(found));
    return () => {
      live = false;
    };
  }, []);

  const collectWith = (how: 'wallet' | 'sandbox') =>
    how === 'wallet'
      ? collectWithWallet(
          wallet!,
          { network: NETWORK, contractId: props.contractId, id: props.id, token: props.token },
          () => setAnswered(true),
        )
      : sandbox!.collect('customer', props.id, props.token);

  const connect = async (choice: Wallet) => {
    if (busy !== null) return;
    setBusy(`connect-${choice.id}`);
    setResult(null);
    try {
      setWallet(await connectWallet(choice, NETWORK));
      // A wallet that cannot read a W address pays the drop address instead.
      if (!choice.muxed && props.drop) setChosen('drop');
    } catch (error) {
      setResult({ ok: false, text: explain(error) });
    } finally {
      setBusy(null);
    }
  };

  const pay = async (how: 'wallet' | 'sandbox') => {
    if (locked || !props.amount) return;
    if (how === 'wallet' && (!wallet || !signs)) return;
    // Asked again at the click: the other tab may have started a moment ago.
    if (isInvoiceId(props.id) && payingElsewhere(props.contractId, props.id)) return;
    setBusy(how);
    setAnswered(false);
    setResult(null);
    try {
      const amount = props.amount;
      // The page may be behind the ledger, and a wallet can take minutes to
      // answer: what is due is read again before anything is sent.
      const stillDue = async () => {
        if (!props.dueNow) return;
        let now: Due;
        try {
          now = await props.dueNow();
        } catch {
          throw new Error(UNREADABLE);
        }
        const reason = whyNot(now, amount, (units) => money(units, props.token));
        if (reason) {
          void props.refresh();
          throw new Error(reason);
        }
      };
      const send = async (paying?: Paying) => {
        await stillDue();
        if (how === 'wallet') {
          return payWithWallet(
            wallet!,
            { network: NETWORK, contractId: props.contractId, token: props.token, to: target, amount },
            stillDue,
            paying?.sending,
            () => setAnswered(true),
          );
        }
        return sandbox!.pay('customer', target, amount, props.token, paying?.sending);
      };
      // An invoice should be paid once, so the tabs of this browser take
      // turns; an account takes any number of deposits.
      const hash = isInvoiceId(props.id) ? await payingAlone(props.contractId, props.id, send) : await send();
      setSent(props.settled);
      if (via === 'drop' && how === 'wallet' && wallet!.wallet.kind === 'web') {
        // A web wallet signs in a window of its own, and a browser opens
        // one only straight after a click. The payer collects with a
        // second click; until then the money waits at the drop address.
        setResult({
          ok: true,
          text: `Payment sent to the drop address. Press "Collect with ${wallet!.wallet.name}" above to bring it in; no attester is involved.`,
          hash,
        });
      } else if (via === 'drop') {
        setResult({
          ok: true,
          text: 'Payment sent to the drop address. Collecting it now; no attester is involved.',
          hash,
        });
        // The same wallet brings it in. If that fails, the money still
        // waits at the drop address and the button below collects it.
        try {
          // The wallet is asked a second time, for the call that collects.
          setAnswered(false);
          await collectWith(how);
          setResult({
            ok: true,
            text: 'Paid and collected. The contract credited exactly what arrived.',
            hash,
          });
        } catch (error) {
          setResult({
            ok: true,
            text: `Payment sent. It waits at the drop address until someone collects it (${explain(error)}).`,
            hash,
          });
        }
      } else {
        setResult({
          ok: true,
          text: 'Payment sent. Attesters confirm it within a few ledgers; there is no need to pay again.',
          hash,
        });
      }
      await props.refresh();
    } catch (error) {
      setResult({ ok: false, text: explain(error) });
    } finally {
      setBusy(null);
    }
  };

  const collect = async (how: 'wallet' | 'sandbox') => {
    if (busy !== null) return;
    if (how === 'wallet' && !signs) return;
    setBusy(`collect-${how}`);
    setAnswered(false);
    setResult(null);
    try {
      const hash = await collectWith(how);
      setResult({
        ok: true,
        text: hash
          ? 'Collected. The contract credited exactly what arrived.'
          : 'Someone else collected it first.',
        hash,
      });
      await props.refresh();
    } catch (error) {
      setResult({ ok: false, text: explain(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {props.drop && props.payable !== false && (
        <div className="via" role="tablist" aria-label="Which address to pay">
          <button
            type="button"
            role="tab"
            aria-selected={via === 'w'}
            className={via === 'w' ? 'via-tab via-on' : 'via-tab'}
            disabled={locked}
            onClick={() => setChosen('w')}
          >
            <strong>W address</strong>
            <span>plain transfer · attesters confirm</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={via === 'drop'}
            className={via === 'drop' ? 'via-tab via-on' : 'via-tab'}
            disabled={locked}
            onClick={() => setChosen('drop')}
          >
            <strong>No attester</strong>
            <span>drop address · nobody to trust</span>
          </button>
        </div>
      )}
      {props.atDrop > 0n && (
        <div className="notice notice-wait drop-waiting">
          <span>
            <strong>{money(props.atDrop, props.token)}</strong> is waiting at the drop address. Anyone can
            bring it in; whoever does gets nothing for it and chooses nothing.
            {props.late &&
              ' This invoice has closed, so the contract will hold it as a late payment for the merchant to refund or accept.'}
            {!sandbox && !wallet && (
              <>
                {' '}
                From a terminal:{' '}
                <code>
                  berth collect {isInvoiceId(props.id) ? invoiceLabel(props.id) : props.id.toString()}
                </code>
                .
              </>
            )}
          </span>
          <span className="drop-actions">
            {sandbox && (
              <button
                type="button"
                className="btn btn-primary btn-small"
                disabled={busy !== null}
                aria-busy={busy === 'collect-sandbox'}
                onClick={() => void collect('sandbox')}
              >
                {busy === 'collect-sandbox' && <span className="spinner" aria-hidden />}
                Collect
              </button>
            )}
            {wallet && signs && (
              <button
                type="button"
                className="btn btn-plain btn-small"
                disabled={busy !== null}
                aria-busy={busy === 'collect-wallet'}
                onClick={() => void collect('wallet')}
              >
                {busy === 'collect-wallet' && <span className="spinner" aria-hidden />}
                Collect with {wallet.wallet.name}
              </button>
            )}
          </span>
        </div>
      )}
      {props.payable !== false && (
        <>
          <div className="pay-body">
            <Qr text={target} />
            <div className="pay-how">
              <span className="eyebrow">Send {tokenName(props.token)} to this address</span>
              <DepositAddress address={target} full plain={via === 'drop'} />
              <p className="hint">
                {via === 'drop'
                  ? 'This address belongs to this one id and to nothing else. A plain transfer to it is credited by the contract itself, exactly as much as arrived, once anyone collects it. No attester has to see it.'
                  : props.note}
              </p>
              {note && (
                <p className="hint">
                  {note} The paying wallet needs a trustline to this asset and a balance of it before it can
                  pay; without one the wallet refuses the transfer.
                </p>
              )}
            </div>
          </div>
          <div className="pay-actions">
            {genuine === false ? (
              <span className="error" data-refused="contract">
                The contract in this address does not run the Berth code this site was built with, so the page
                asks no wallet to pay it or to call it. Do not pay unless you know where the address comes
                from.
              </span>
            ) : standing === 'stranger' ? (
              <span className="error" data-refused="token">
                This token is not XLM or another Stellar asset this page can identify. Paying with it would
                run its own code under your signature, so the page asks no wallet to sign for it.
              </span>
            ) : !signs ? (
              <span className="hint">Checking the contract and the token before a wallet is asked…</span>
            ) : wallet ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!props.amount || locked || !signs || (via === 'w' && !wallet.wallet.muxed)}
                  aria-busy={busy === 'wallet'}
                  onClick={() => void pay('wallet')}
                >
                  {busy === 'wallet' && <span className="spinner" aria-hidden />}
                  Pay {props.amount ? money(props.amount, props.token) : ''} with {wallet.wallet.name}
                </button>
                <span className="wallet-on">
                  <span className="mono" title={wallet.address}>
                    {wallet.address.slice(0, 4)}…{wallet.address.slice(-4)}
                  </span>
                  <button type="button" className="link" disabled={locked} onClick={() => setWallet(null)}>
                    change wallet
                  </button>
                </span>
              </>
            ) : (
              <div className="wallet-pick" role="group" aria-label="Pay with a wallet">
                <span className="who">pay with a wallet</span>
                {WALLETS.map((choice) => {
                  const here = usable.includes(choice);
                  // An extension that is not installed is left out, except
                  // the first, which stays as the one to install. So is a
                  // wallet that can only pay a drop address where there is none.
                  if (!here && choice !== WALLETS[0]) return null;
                  if (!choice.muxed && !props.drop) return null;
                  return (
                    <button
                      key={choice.id}
                      type="button"
                      className="btn btn-plain wallet-choice"
                      disabled={!here || locked}
                      aria-busy={busy === `connect-${choice.id}`}
                      title={here ? choice.needs : `${choice.name} is not installed in this browser`}
                      onClick={() => void connect(choice)}
                    >
                      {busy === `connect-${choice.id}` && <span className="spinner" aria-hidden />}
                      {choice.name}
                      {!here && <small className="wallet-missing"> · not installed in this browser</small>}
                    </button>
                  );
                })}
              </div>
            )}
            {sandbox && (
              <button
                type="button"
                className="btn btn-plain"
                disabled={!props.amount || locked}
                aria-busy={busy === 'sandbox'}
                onClick={() => void pay('sandbox')}
              >
                {busy === 'sandbox' && <span className="spinner" aria-hidden />}
                Pay from the sandbox customer wallet
              </button>
            )}
            {wallet &&
              (busy === 'wallet' || busy === 'collect-wallet') &&
              (answered ? (
                <SignerSending name={wallet.wallet.name} />
              ) : (
                <AnswerClock name={wallet.wallet.name} />
              ))}
            {wallet && via === 'w' && !wallet.wallet.muxed && (
              <span className="hint">
                {wallet.wallet.name} cannot read a W address yet: its transaction decoder is older than the
                protocol that introduced them. Choose “No attester” above: a drop address is an ordinary
                contract address and {wallet.wallet.name} pays it.
              </span>
            )}
            {waits && busy === null && sent === null && (
              <span className="hint">
                {props.unread
                  ? 'What waits at the drop address of this invoice could not be read just now. The page is trying again; the buttons return once it knows'
                  : elsewhere
                    ? 'This invoice is being paid from another tab of this browser. The buttons return once it is'
                    : 'A payment of this invoice is on the ledger and waiting to be credited. The buttons return once it is'}
                , so the invoice is not paid twice by accident.
              </span>
            )}
            {!wallet && signs && (
              <span className="hint">
                Choosing a wallet only asks it for an address; nothing is paid until the next button.{' '}
                {via === 'drop'
                  ? 'Any other wallet that can send to a contract address works too: copy the address or scan the code.'
                  : 'Any other wallet that can send to a W address works too: copy the address or scan the code.'}
              </span>
            )}
          </div>
        </>
      )}
      {result && (
        <p className={result.ok ? 'notice notice-ok' : 'error'}>
          {result.text}{' '}
          {result.hash && (
            <a className="link" href={NETWORK.explorerTx(result.hash)} target="_blank" rel="noreferrer">
              transaction ↗
            </a>
          )}
        </p>
      )}
    </>
  );
}

const VERDICT: Record<string, { tone: 'ok' | 'wait' | 'bad' | 'mute'; text: string }> = {
  credited: { tone: 'ok', text: 'credited exactly as paid' },
  pending: { tone: 'wait', text: 'confirmed, in the challenge window' },
  unreported: { tone: 'wait', text: 'on the ledger, waiting for attesters' },
  rejected: { tone: 'bad', text: 'refused by the operator' },
  MISMATCH: { tone: 'bad', text: 'credited differently than paid' },
};

/** Every payment to this address, each checked against the ledger. */
function Receipt({
  payments,
  direct,
  returned,
  token,
  paid,
}: {
  payments: Payments;
  direct: Direct[];
  returned: State['returned'];
  token: string;
  paid: boolean;
}) {
  if (payments.length === 0 && direct.length === 0) return null;
  return (
    <div className="receipt">
      <div className="receipt-head">
        <span className="eyebrow">{paid ? 'Receipt' : 'Payments so far'}</span>
        <span className="hint">read from the ledger, not from the merchant</span>
      </div>
      <ul>
        {payments.map((p) => {
          const verdict = VERDICT[p.verdict] ?? { tone: 'mute' as const, text: p.verdict };
          return (
            <li key={`${p.deposit.event.txHash}-${p.deposit.event.eventIndex}`}>
              <span className="mono">{money(p.deposit.amount, p.deposit.token)}</span>
              <Chip tone={verdict.tone}>{verdict.text}</Chip>
              <a
                className="mono link"
                href={NETWORK.explorerTx(p.deposit.event.txHash)}
                target="_blank"
                rel="noreferrer"
              >
                {p.deposit.event.txHash.slice(0, 10)}↗
              </a>
              <Copy text={p.deposit.event.txHash} label="copy hash" />
            </li>
          );
        })}
        {direct.map((d, i) => (
          <li key={`direct-${d.txHash}-${i}`}>
            <span className="mono">{money(d.amount, d.token)}</span>
            <Chip tone="ok">
              {d.drop ? 'credited by the contract itself, no attester' : 'paid through the contract'}
            </Chip>
            <a className="mono link" href={NETWORK.explorerTx(d.txHash)} target="_blank" rel="noreferrer">
              {d.txHash.slice(0, 10)}↗
            </a>
            <Copy text={d.txHash} label="copy hash" />
          </li>
        ))}
        {returned.map((r, i) => (
          <li key={`returned-${r.txHash}-${i}`}>
            <span className="mono">{money(r.amount, token)}</span>
            <Chip tone="info">more than was due, sent back to the payer</Chip>
            <a className="mono link" href={NETWORK.explorerTx(r.txHash)} target="_blank" rel="noreferrer">
              {r.txHash.slice(0, 10)}↗
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PublicShell(props: {
  contractId?: string;
  network?: string;
  /** Set by a page that can sign with the test key kept in this browser; the footer then says so. */
  testKey?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="pub">
      <header className="pub-top pub-top-row">
        <a className="brand" href="#">
          <Logo />
          <div>
            <strong>Berth</strong>
            <span>Stellar {props.network ?? 'testnet'}</span>
          </div>
        </a>
        {props.contractId && (
          <a
            className="link pub-audit"
            href={`#/audit/${props.contractId}`}
            aria-label="Check this contract’s books"
          >
            <span className="pub-audit-long">Check this contract’s books</span>
            <span className="pub-audit-short">Audit</span> ↗
          </a>
        )}
      </header>
      <main className="pub-main">{props.children}</main>
      <footer className="pub-foot">
        {props.testKey
          ? 'This page has no server of its own. With a wallet connected it holds no key; the test wallet it offers is a key kept in this browser, for test money only.'
          : 'This page holds no key and has no server of its own: anything it sends, your wallet signs.'}{' '}
        It reads the token’s transfer events and the contract from the public ledger, through a public RPC
        node.
      </footer>
    </div>
  );
}

/** Counts down the time a wallet has to answer a request to sign. */
function AnswerClock({ name }: { name: string }) {
  const [left, setLeft] = useState(ANSWER_TIME);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(
      () => setLeft(Math.max(0, ANSWER_TIME - Math.floor((Date.now() - started) / 1000))),
      1000,
    );
    return () => clearInterval(timer);
  }, []);
  return (
    <span className={left > 60 ? 'hint answer-clock' : 'hint answer-clock answer-clock-late'}>
      {left > 60
        ? `Waiting for ${name} to answer. The request is good for ${clock(left)} more; after that nothing is paid and you can start again.`
        : left > 0
          ? `${name} has ${clock(left)} left to answer this request. An answer after that is not sent: nothing is paid and you can start again.`
          : `The request to ${name} has expired. Nothing was paid.`}
      {left > 0 && <FeeNote />}
    </span>
  );
}
