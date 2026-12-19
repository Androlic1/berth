import { useState } from 'react';
import { InvoiceStatus, invoiceLabel, toUnits } from '@berth/sdk';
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
  const stage =
    invoice.status === InvoiceStatus.Paid ? 3 : waiting.length > 0 ? 1 : invoice.received > 0n ? 2 : 0;
  const pay = (key: string, amount: bigint, done: string) =>
    run(`pay-${invoice.number}-${key}`, done, () => sandbox.pay('customer', invoice.address, amount, token));
  const percent =
    invoice.amount === 0n ? 0 : Math.min(100, Number((invoice.received * 100n) / invoice.amount));
  const command = `stellar contract invoke --network testnet --source YOUR_KEY --id ${token} -- transfer --from YOUR_ADDRESS --to ${invoice.address} --amount ${due || invoice.amount}`;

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
          <span className="eyebrow">Send {name} to this address from any wallet</span>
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
          <details>
            <summary>Pay from your own terminal instead</summary>
            <code className="command">{command}</code>
            <Copy text={command} label="copy command" />
          </details>
        </div>
      </div>

      <div className="pay-actions">
        <span className="who">as the customer</span>
        {open && due > 0n && (
          <>
            <Button
              kind="primary"
              action={`pay-${invoice.number}-full`}
              onClick={() => pay('full', due, 'Payment sent')}
            >
              Pay {show(due)}
            </Button>
            <Button
              action={`pay-${invoice.number}-drop`}
              title="A plain transfer to the invoice's drop address, collected right away. No attester sees it."
              onClick={() =>
                run(`pay-${invoice.number}-drop`, 'Paid and credited with no attester', () =>
                  sandbox.payDrop('customer', invoice.id, due, token),
                )
              }
            >
              Pay with no attester
            </Button>
            {due > 1n && (
              <Button
                action={`pay-${invoice.number}-half`}
                onClick={() => pay('half', due / 2n, 'Part payment sent')}
              >
                Pay half
              </Button>
            )}
            <Button
              action={`pay-${invoice.number}-over`}
              onClick={() => pay('over', due + ONE, 'Overpayment sent')}
            >
              Overpay by {show(ONE)}
            </Button>
          </>
        )}
        {!open && (
          <Button
            action={`pay-${invoice.number}-late`}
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
