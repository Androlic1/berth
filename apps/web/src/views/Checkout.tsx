import { useEffect, useState } from 'react';
import { InvoiceStatus, invoiceLabel, toUnits } from '@berth/sdk';
import { UNREADABLE, leftToPay, type Due } from '../due';
import { payingAlone, payingElsewhere, usePayingElsewhere } from '../paying';
import type { ViewProps } from '../App';
import { XLM, type Snapshot } from '../sandbox';
import {
  Button,
  Chip,
  Copy,
  DepositAddress,
  Field,
  Panel,
  Qr,
  TokenSelect,
  clock,
  money,
  parseAmount,
  tokenName,
  tokenNote,
  useActions,
  useCountdown,
} from '../ui';

type Row = Snapshot['invoices'][number];

const EXPIRY = [
  { label: 'never', seconds: 0 },
  { label: 'in 2 minutes', seconds: 120 },
  { label: 'in 15 minutes', seconds: 900 },
  { label: 'in 1 hour', seconds: 3600 },
];

/** One whole unit of a token. */
const ONE = toUnits('1');

function overdue(invoice: Row): boolean {
  return (
    invoice.status === InvoiceStatus.Open &&
    invoice.expires_at !== 0n &&
    Date.now() / 1000 >= Number(invoice.expires_at)
  );
}

function StatusChip({ invoice }: { invoice: Row }) {
  if (overdue(invoice)) return <Chip tone="wait">expired</Chip>;
  switch (invoice.status) {
    case InvoiceStatus.Paid:
      return <Chip tone="ok">paid</Chip>;
    case InvoiceStatus.Open:
      return invoice.received > 0n ? <Chip tone="wait">part paid</Chip> : <Chip tone="info">open</Chip>;
    case InvoiceStatus.Expired:
      return <Chip tone="wait">expired</Chip>;
    default:
      return <Chip tone="mute">cancelled</Chip>;
  }
}

export function Checkout({ sandbox, snap }: ViewProps) {
  const { run } = useActions();
  const [amount, setAmount] = useState('12.5');
  const [token, setToken] = useState(XLM);
  const [memo, setMemo] = useState('Order 1001');
  const [expiry, setExpiry] = useState(900);
  const [exact, setExact] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const invoices = [...snap.invoices].reverse();
  const current = invoices.find((i) => i.number === picked) ?? invoices[0];
  const units = parseAmount(amount);
  const merchantAccount = snap.accounts.find((a) => a.id !== 0n && a.owner === sandbox.address('merchant'));

  const create = () =>
    run('invoice-create', 'Invoice created', async () => {
      const sent = await sandbox.queue('merchant', () =>
        sandbox.as('merchant').createInvoice({
          merchant: merchantAccount!.id,
          token,
          amount: units!,
          memo: memo.trim(),
          expiresAt: expiry ? BigInt(Math.floor(Date.now() / 1000) + expiry) : undefined,
          refundExcess: exact,
        }),
      );
      setPicked(invoiceLabel(sent.value.id));
      return sent.hash;
    });

  return (
    <div className="grid-2">
      <div className="stack">
        <Panel title="New invoice" aside={<span className="who">as the merchant</span>}>
          <div className="form-row form-token">
            <Field label="Amount">
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="decimal"
                aria-label={`Amount, ${tokenName(token)}`}
                aria-invalid={!units}
              />
            </Field>
            <Field label="Token">
              <TokenSelect tokens={sandbox.tokens} value={token} onChange={setToken} />
            </Field>
            <Field label="Expires">
              <select value={expiry} onChange={(e) => setExpiry(Number(e.target.value))}>
                {EXPIRY.map((option) => (
                  <option key={option.seconds} value={option.seconds}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {tokenNote(token) && <p className="hint">{tokenNote(token)}</p>}
          <Field label="Note for the merchant’s records">
            <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={64} />
          </Field>
          <label className="check-row">
            <input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} />
            <span>
              <strong>Exact.</strong> Anything the invoice did not ask for, an overpayment or a payment after
              it closed, goes straight back to its sender.
            </span>
          </label>
          <Button
            kind="primary"
            action="invoice-create"
            disabled={!units || !merchantAccount}
            onClick={create}
          >
            Create invoice
          </Button>
          <p className="hint">
            Creating an invoice reserves nothing on the ledger for the payer. Its address exists the moment
            the invoice does, and the {Number(snap.config.fee_bps) / 100}% fee is taken only when it settles.
          </p>
        </Panel>

        <Panel title="Invoices">
          {invoices.length === 0 && <p className="empty">No invoices yet. Create the first one above.</p>}
          <ul className="list">
            {invoices.map((invoice) => (
              <li key={invoice.number}>
                <button
                  type="button"
                  className={invoice === current ? 'row row-on' : 'row'}
                  onClick={() => setPicked(invoice.number)}
                >
                  <span className="row-main">
                    <strong>#{invoice.number}</strong>
                    <span>
                      {invoice.memo || 'no note'}
                      {invoice.refund_excess ? ' · exact' : ''}
                    </span>
                  </span>
                  <span className="mono">{money(invoice.amount, invoice.token)}</span>
                  <StatusChip invoice={invoice} />
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      {current ? (
        <PayPage key={current.number} sandbox={sandbox} snap={snap} invoice={current} />
      ) : (
        <EmptyPay />
      )}
    </div>
  );
}

function EmptyPay() {
  return (
    <Panel className="pay pay-empty">
      <p className="empty">
        The payment page of the selected invoice shows here, the way the customer sees it.
      </p>
    </Panel>
  );
}

function PayPage({ sandbox, snap, invoice }: ViewProps & { invoice: Row }) {
  const { run } = useActions();
  const { token } = invoice;
  const name = tokenName(token);
  const show = (units: bigint) => money(units, token);
  const left = useCountdown(invoice.expires_at);
  const due = invoice.amount > invoice.received ? invoice.amount - invoice.received : 0n;
  const open = invoice.status === InvoiceStatus.Open && !overdue(invoice);
  const closed = invoice.status !== InvoiceStatus.Open;
  const mine = snap.report.deposits.filter((d) => d.deposit.id === invoice.id);
  const waiting = mine.filter((d) => d.verdict === 'unreported' || d.verdict === 'pending');
  // Money somebody already sent to the invoice's drop address and nobody has
  // collected yet. It is not credited, so the invoice still reads as unpaid;
  // paying the whole amount on top of it would pay twice. It is read again
  // with every refresh of the page and once more at each click.
  const [dropped, setDropped] = useState<{ id: bigint; units: bigint }>();
  const [unread, setUnread] = useState<bigint>();
  // The invoice on the page was read a moment before its drop address. If
  // it was credited in between, the two do not belong together: an invoice
  // shown as unpaid beside a drop address that has just been emptied into
  // it. The invoice is looked at once more, and when it has moved on, paying
  // waits for the page to catch up.
  const [behind, setBehind] = useState<bigint>();
  const { status, received } = invoice;
  useEffect(() => {
    let live = true;
    (async () => {
      const units = await sandbox.berth.collectable(invoice.id, token);
      const fresh = await sandbox.berth.invoice(invoice.id);
      return { units, moved: !fresh || fresh.status !== status || fresh.received !== received };
    })().then(
      ({ units, moved }) => {
        if (!live) return;
        setDropped({ id: invoice.id, units });
        setUnread(undefined);
        setBehind(moved ? invoice.id : undefined);
      },
      // A read that failed is not a zero: the last amount stays on the page
      // and paying waits until a read works again.
      () => live && setUnread(invoice.id),
    );
    return () => {
      live = false;
    };
  }, [sandbox, invoice.id, token, status, received, snap.at]);
  const atDrop = dropped?.id === invoice.id ? dropped.units : 0n;
  /** What is left to pay once the money at the drop address is collected. */
  const owed = due > atDrop ? due - atDrop : 0n;
  const stage =
    invoice.status === InvoiceStatus.Paid
      ? 3
      : waiting.length > 0 || atDrop > 0n
        ? 1
        : invoice.received > 0n
          ? 2
          : 0;
  // Every way to pay this invoice shares one lock, so a second payment cannot
  // start beside the first. The lock then holds until the page has read the
  // result, and while a payment is still on its way to being credited: until
  // then the amount due is the old one and paying again would pay twice.
  const lock = `pay-${invoice.number}`;
  const mark = `${invoice.status}/${invoice.received}/${invoice.escrow}/${mine.length}`;
  const [sent, setSent] = useState<string>();
  useEffect(() => {
    if (sent === undefined) return;
    if (sent !== mark) return setSent(undefined);
    const timer = setTimeout(() => setSent(undefined), 30_000);
    return () => clearTimeout(timer);
  }, [sent, mark]);
  // Another tab of this browser may be paying the same invoice.
  const elsewhere = usePayingElsewhere(sandbox.contractId, invoice.id);
  const dropUnread = unread === invoice.id;
  const pageBehind = behind === invoice.id;
  const onItsWay = sent !== undefined || waiting.length > 0 || elsewhere || dropUnread || pageBehind;
  const send = (key: string, done: string, work: (sending: () => void) => Promise<string | void>) => {
    // Asked again at the click: the other tab may have started a moment ago.
    if (payingElsewhere(sandbox.contractId, invoice.id)) return Promise.resolve();
    return run(
      `${lock}-${key}`,
      done,
      () =>
        payingAlone(sandbox.contractId, invoice.id, async (paying) => {
          if (open) {
            // The page may be a few seconds behind the ledger: the invoice,
            // its drop address and payments still on their way are read
            // once more before anything is sent.
            let now: Due;
            try {
              now = await leftToPay(sandbox.berth, invoice.id, true);
            } catch {
              throw new Error(UNREADABLE);
            }
            if (now.atDrop !== atDrop) setDropped({ id: invoice.id, units: now.atDrop });
            if (now.invoice.status !== invoice.status || now.invoice.received !== invoice.received) {
              throw new Error(
                'This invoice changed on the ledger a moment ago, so nothing was sent. The page now shows what is left to pay.',
              );
            }
            if (now.atDrop !== atDrop) {
              throw new Error(
                `${show(now.atDrop)} is now waiting at the drop address of this invoice, so nothing was sent. The page now shows what is left to pay.`,
              );
            }
            if (now.onWay > 0n) {
              throw new Error(
                `${show(now.onWay)} for this invoice is on the ledger and waiting to be credited, so nothing was sent.`,
              );
            }
          }
          // The work says when it hands the payment to the network.
          const hash = await work(paying.sending);
          setSent(mark);
          return hash;
        }),
      lock,
    );
  };
  const pay = (key: string, amount: bigint, done: string) =>
    send(key, done, (sending) => sandbox.pay('customer', invoice.address, amount, token, sending));
  const percent =
    invoice.amount === 0n ? 0 : Math.min(100, Number((invoice.received * 100n) / invoice.amount));
  // Offered only while something is left to pay and nothing is on its way, for exactly that amount.
  const command =
    open && owed > 0n && !onItsWay
      ? `stellar contract invoke --network testnet --source YOUR_KEY --id ${token} -- transfer --from YOUR_ADDRESS --to ${invoice.address} --amount ${owed}`
      : undefined;

  return (
    <Panel className="pay">
      <div className="pay-head">
        <div>
          <span className="eyebrow">
            Invoice #{invoice.number}
            {invoice.memo ? ` · ${invoice.memo}` : ''}
          </span>
          <div className="pay-amount">
            {show(invoice.status === InvoiceStatus.Paid ? invoice.amount : due || invoice.amount)}
          </div>
          <span className="pay-sub">
            {invoice.status === InvoiceStatus.Paid
              ? 'paid in full'
              : invoice.received > 0n
                ? `still due, ${show(invoice.received)} of ${show(invoice.amount)} received`
                : 'due'}
          </span>
        </div>
        <div className="pay-status">
          <StatusChip invoice={invoice} />
          {open && left !== undefined && <span className="countdown mono">{clock(left)}</span>}
        </div>
      </div>

      <div className="progress" aria-hidden>
        <span style={{ width: `${percent}%` }} />
      </div>

      <ol className="stages">
        {['Waiting for payment', 'Seen on the ledger', 'Reported by attesters', 'Settled'].map(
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

      <div className="pay-body">
        <Qr text={invoice.address} />
        <div className="pay-how">
          <span className="eyebrow">Send {name} to this address</span>
          <DepositAddress address={invoice.address} full />
          {tokenNote(token) && (
            <p className="hint">{tokenNote(token)} A wallet needs a trustline to it before it can pay.</p>
          )}
          <p className="hint">
            A plain transfer. No memo to forget and no contract call: the address itself says which invoice is
            being paid.
          </p>
          <a className="link open-page" href={`#/pay/${invoice.address}`} target="_blank" rel="noreferrer">
            Open the page the customer gets ↗
          </a>
          {command && (
            <details>
              <summary>Pay from your own terminal instead</summary>
              <code className="command">{command}</code>
              <Copy text={command} label="copy command" />
              <p className="hint">
                The amount is what is left to pay right now, {show(owed)}, in the token’s smallest units. Copy
                it again if the invoice changes before you run it.
              </p>
            </details>
          )}
        </div>
      </div>

      <div className="pay-actions">
        <span className="who">as the customer</span>
        {atDrop > 0n && (
          <div className="notice notice-wait drop-waiting">
            <span>
              <strong>{show(atDrop)}</strong> is waiting at the drop address of this invoice, sent there and
              not collected yet. Anyone can bring it in.
              {open && owed > 0n && ` After that ${show(owed)} is left to pay.`}
              {open && owed === 0n && ' It covers the invoice, so there is nothing more to pay.'}
              {!open && ' The invoice has closed, so it will be held apart as a late payment.'}
            </span>
            <span className="drop-actions">
              <Button
                kind="primary"
                small
                action={`pay-${invoice.number}-collect`}
                lock={lock}
                onClick={() =>
                  run(
                    `pay-${invoice.number}-collect`,
                    'Collected and credited with no attester',
                    async () => {
                      const hash = await sandbox.collect('customer', invoice.id, token);
                      setSent(mark);
                      return hash;
                    },
                    lock,
                  )
                }
              >
                Collect
              </Button>
            </span>
          </div>
        )}
        {open && pageBehind && (
          // What is left to pay is not known while the page is behind the
          // ledger, so no amount is shown at all until it has caught up.
          <span className="hint">
            This invoice changed on the ledger a moment ago. The buttons return when the page has read it
            again, so the same invoice is not paid twice by accident.
          </span>
        )}
        {open && owed > 0n && !pageBehind && (
          <>
            <Button
              kind="primary"
              action={`pay-${invoice.number}-full`}
              lock={lock}
              disabled={onItsWay}
              onClick={() => pay('full', owed, 'Payment sent')}
            >
              Pay {show(owed)}
            </Button>
            <Button
              action={`pay-${invoice.number}-drop`}
              lock={lock}
              disabled={onItsWay}
              title="A plain transfer to the invoice's drop address, collected right away. No attester sees it."
              onClick={() =>
                send('drop', 'Paid and credited with no attester', (sending) =>
                  sandbox.payDrop('customer', invoice.id, owed, token, sending),
                )
              }
            >
              Pay with no attester
            </Button>
            {owed > 1n && (
              <Button
                action={`pay-${invoice.number}-half`}
                lock={lock}
                disabled={onItsWay}
                onClick={() => pay('half', owed / 2n, 'Part payment sent')}
              >
                Pay half
              </Button>
            )}
            <Button
              action={`pay-${invoice.number}-over`}
              lock={lock}
              disabled={onItsWay}
              onClick={() => pay('over', owed + ONE, 'Overpayment sent')}
            >
              Overpay by {show(ONE)}
            </Button>
            {onItsWay && (
              <span className="hint">
                {dropUnread
                  ? 'What waits at the drop address of this invoice could not be read just now. The buttons return once it is known'
                  : elsewhere && waiting.length === 0 && sent === undefined
                    ? 'This invoice is being paid from another tab of this browser. The buttons return when it is credited'
                    : 'A payment is on its way. The buttons return when it is credited'}
                , so the same invoice is not paid twice by accident.
              </span>
            )}
          </>
        )}
        {!open && (
          <Button
            action={`pay-${invoice.number}-late`}
            lock={lock}
            disabled={onItsWay}
            onClick={() => pay('late', 2n * ONE, 'Late payment sent')}
          >
            Send {show(2n * ONE)} anyway
          </Button>
        )}
      </div>

      {(invoice.escrow > 0n || open) && (
        <div className="pay-actions pay-merchant">
          <span className="who">as the merchant</span>
          {invoice.escrow > 0n && closed && (
            <>
              <span className="hint">
                {show(invoice.escrow)} arrived that the invoice did not ask for. It is held apart until the
                merchant decides.
              </span>
              <Button
                action={`refund-${invoice.number}`}
                onClick={() =>
                  run(`refund-${invoice.number}`, 'Refunded to the customer', async () => {
                    const sent = await sandbox.queue('merchant', () =>
                      sandbox
                        .as('merchant')
                        .refundInvoice(invoice.id, sandbox.address('customer'), invoice.escrow),
                    );
                    return sent.hash;
                  })
                }
              >
                Refund it
              </Button>
              <Button
                action={`sweep-${invoice.number}`}
                onClick={() =>
                  run(`sweep-${invoice.number}`, 'Moved to the merchant', async () => {
                    const sent = await sandbox.queue('merchant', () =>
                      sandbox.as('merchant').sweepInvoice(invoice.id),
                    );
                    return sent.hash;
                  })
                }
              >
                Keep it
              </Button>
            </>
          )}
          {invoice.status === InvoiceStatus.Open && (
            <Button
              kind="ghost"
              action={`cancel-${invoice.number}`}
              onClick={() =>
                run(`cancel-${invoice.number}`, 'Invoice cancelled', async () => {
                  const sent = await sandbox.queue('merchant', () =>
                    sandbox.as('merchant').cancelInvoice(invoice.id),
                  );
                  return sent.hash;
                })
              }
            >
              Cancel invoice
            </Button>
          )}
        </div>
      )}

      {invoice.refund_excess && (
        <p className="hint">
          This invoice is exact: it keeps {show(invoice.amount)} and no more. Try “Overpay by {show(ONE)}” and
          watch the customer’s wallet get the extra back in the same transaction that settles the invoice.
        </p>
      )}

      {waiting.length > 0 && (
        <p className="notice">
          {waiting.length === 1 ? 'A payment is' : `${waiting.length} payments are`} on the ledger and not
          credited yet.{' '}
          {sandbox.auto.attesterA || sandbox.auto.attesterB
            ? 'The attesters are reporting it.'
            : 'Both attesters are switched off, see the Attesters tab.'}
        </p>
      )}
    </Panel>
  );
}
