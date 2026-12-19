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
import { Chip, Copy, DepositAddress, Qr, clock, explain, parseAmount, short, useCountdown } from '../ui';
import { fromUnits } from '@berth/sdk';
import { hasFreighter, payWithFreighter } from '../wallet';

interface State {
  invoice?: Invoice;
  account?: Account;
  report: AuditReport;
  /** Sent back to payers by an exact invoice: amount and transaction. */
  returned: { amount: bigint; txHash: string }[];
  at: number;
}

const tokenName = (token: string) => (token === XLM ? 'XLM' : short(token, 4, 4));
const money = (units: bigint, token: string) => `${fromUnits(units)} ${tokenName(token)}`;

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
      let before = await read();
      let [invoice, account] = before;
      let report: AuditReport;
      let events: Awaited<ReturnType<typeof scanContractEvents>>;
      for (let attempt = 0; ; attempt += 1) {
        const token = before[0]?.token ?? XLM;
        [report, events] = await Promise.all([
          audit({ berth, tokens: [token] }),
          scanContractEvents({ rpcUrl: NETWORK.rpcUrl, contractId }),
        ]);
        const after = await read();
        [invoice, account] = after;
        if (same(before, after) || attempt >= 2) break;
        before = after;
      }
      const returned = events.decoded
        .filter((e) => e.name === 'invoice_returned' && e.topics[0] === id)
        .map((e) => ({ amount: (e.data as { amount: bigint }).amount, txHash: e.txHash }));
      setState({ invoice, account, report, returned, at: Date.now() });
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
      {isInvoiceId(id) ? (
        state.invoice ? (
          <InvoicePage
            address={address}
            id={id}
            invoice={state.invoice}
            payments={payments}
            returned={state.returned}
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
          payments={payments}
          contractId={contractId}
          refresh={refresh}
        />
      )}
      {problem && <p className="pub-foot">Last read failed, trying again: {problem}</p>}
    </PublicShell>
  );
}

type Payments = AuditReport['deposits'];

function InvoicePage(props: {
  address: string;
  id: bigint;
  invoice: Invoice;
  payments: Payments;
  returned: State['returned'];
  contractId: string;
  refresh: () => Promise<void>;
}) {
  const { invoice, payments } = props;
  const left = useCountdown(invoice.expires_at);
  const paid = invoice.status === InvoiceStatus.Paid;
  const open = invoice.status === InvoiceStatus.Open;
  const due = invoice.amount > invoice.received ? invoice.amount - invoice.received : 0n;
  const waiting = payments.filter((d) => d.verdict === 'unreported' || d.verdict === 'pending');
  const stage = paid ? 3 : waiting.length > 0 ? 1 : invoice.received > 0n ? 2 : 0;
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
        {['Waiting for payment', 'Seen on the ledger', 'Confirmed by attesters', 'Settled'].map(
          (label, index) => (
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
          ),
        )}
      </ol>

      {open && due > 0n && (
        <HowToPay
          address={props.address}
          token={invoice.token}
          amount={due}
          contractId={props.contractId}
          refresh={props.refresh}
          settled={`${invoice.status}:${invoice.received}`}
          note={
            invoice.refund_excess
              ? 'This invoice is exact. If you send more than is due, the extra comes back to your wallet by itself.'
              : 'Send exactly what is due. Anything extra is held apart until the merchant refunds it.'
          }
        />
      )}
      <Receipt payments={payments} returned={props.returned} token={invoice.token} paid={paid} />
    </div>
  );
}

function AccountPage(props: {
  address: string;
  id: bigint;
  exists: boolean;
  payments: Payments;
  contractId: string;
  refresh: () => Promise<void>;
}) {
  const [amount, setAmount] = useState('10');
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
          <span className="pay-sub">any amount, any time, from any wallet</span>
        </div>
      </div>
      <label className="field pub-amount">
        <span className="field-label">Amount to send, XLM</span>
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          inputMode="decimal"
          aria-invalid={!units}
        />
      </label>
      <HowToPay
        address={props.address}
        token={XLM}
        amount={units}
        contractId={props.contractId}
        refresh={props.refresh}
        settled={String(props.payments.length)}
        note="The address itself says which account is credited. There is no memo to forget."
      />
      <Receipt payments={props.payments} returned={[]} token={XLM} paid={false} />
    </div>
  );
}

function HowToPay(props: {
  address: string;
  token: string;
  amount: bigint | undefined;
  contractId: string;
  refresh: () => Promise<void>;
  /** Changes when the page sees the payment arrive. */
  settled: string;
  note: string;
}) {
  const [freighter, setFreighter] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // A payment that was sent and has not shown up yet. Until it does, the
  // buttons stay locked, so nobody pays a second time while waiting.
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => {
    if (sent === null) return;
    if (sent !== props.settled) return setSent(null);
    const timer = setTimeout(() => setSent(null), 120_000);
    return () => clearTimeout(timer);
  }, [sent, props.settled]);
  const locked = busy !== null || sent !== null;
  const [result, setResult] = useState<{ ok: boolean; text: string; hash?: string } | null>(null);
  // A sandbox made in this browser can pay its own contract's addresses.
  const sandbox = useMemo(() => {
    const own = Sandbox.load();
    return own && own.contractId === props.contractId && props.token === XLM ? own : null;
  }, [props.contractId, props.token]);

  useEffect(() => {
    let live = true;
    void hasFreighter().then((yes) => live && setFreighter(yes));
    return () => {
      live = false;
    };
  }, []);

  const pay = async (how: 'freighter' | 'sandbox') => {
    if (locked || !props.amount) return;
    setBusy(how);
    setResult(null);
    try {
      const hash =
        how === 'freighter'
          ? await payWithFreighter({
              network: NETWORK,
              token: props.token,
              to: props.address,
              amount: props.amount,
            })
          : await sandbox!.pay('customer', props.address, props.amount);
      setSent(props.settled);
      setResult({
        ok: true,
        text: 'Payment sent. Attesters confirm it within a few ledgers; there is no need to pay again.',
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
      <div className="pay-body">
        <Qr text={props.address} />
        <div className="pay-how">
          <span className="eyebrow">Send {tokenName(props.token)} to this address</span>
          <DepositAddress address={props.address} full />
          <p className="hint">{props.note}</p>
        </div>
      </div>
      <div className="pay-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!freighter || !props.amount || locked}
          aria-busy={busy === 'freighter'}
          onClick={() => void pay('freighter')}
        >
          {busy === 'freighter' && <span className="spinner" aria-hidden />}
          Pay {props.amount ? money(props.amount, props.token) : ''} with Freighter
        </button>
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
        {!freighter && (
          <span className="hint">
            Freighter (now called Varial) is not installed in this browser. Any wallet that can send to a W
            address works: copy the address or scan the code.
          </span>
        )}
      </div>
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
  returned,
  token,
  paid,
}: {
  payments: Payments;
  returned: State['returned'];
  token: string;
  paid: boolean;
}) {
  if (payments.length === 0) return null;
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
              <span className="mono">{money(p.deposit.amount, token)}</span>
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

export function PublicShell(props: { contractId?: string; children: React.ReactNode }) {
  return (
    <div className="pub">
      <header className="pub-top">
        <a className="brand" href="#">
          <Logo />
          <div>
            <strong>Berth</strong>
            <span>Stellar testnet</span>
          </div>
        </a>
        {props.contractId && (
          <a className="link pub-audit" href={`#/audit/${props.contractId}`}>
            Check this contract’s books ↗
          </a>
        )}
      </header>
      <main className="pub-main">{props.children}</main>
      <footer className="pub-foot">
        This page holds no key and trusts no server. It reads the token’s transfer events and the contract
        from the public ledger.
      </footer>
    </div>
  );
}
