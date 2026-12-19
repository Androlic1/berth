import { invoiceLabel, isInvoiceId, type DecodedEvent } from '@berth/sdk';
import type { ViewProps } from '../App';
import { ROLE_LABEL, type Sandbox } from '../sandbox';
import { Tx, short, xlm } from '../ui';

const SOURCE = [
  'paid through the contract',
  'attested deposit',
  'internal transfer',
  'invoice settled',
  'fee',
  'share of income',
  'subscription',
  'returned',
];

export function target(id: bigint): string {
  if (id === 0n) return 'the house account';
  return isInvoiceId(id) ? `invoice ${invoiceLabel(id)}` : `account ${id}`;
}

export function who(sandbox: Sandbox, address: string): string {
  const role = sandbox.roleOf(address);
  return role ? ROLE_LABEL[role] : short(address, 4, 4);
}

/** The fields contract events carry; each event has some of them. */
interface Fields {
  owner: string;
  to: string;
  amount: bigint;
  fee: bigint;
  id: bigint;
  source: number;
  approvals: number;
  status: number;
  threshold: number;
  maturity_ledgers: number;
  fee_bps: number;
  count: number;
  paused: boolean;
  shares: number;
  merchant: bigint;
  limit: bigint;
  period: bigint;
}

/** One contract event as a sentence. Returns undefined for noise. */
function describe(sandbox: Sandbox, e: DecodedEvent): { text: string; tone: string } | undefined {
  const t = e.topics as bigint[];
  const d = e.data as Fields;
  switch (e.name) {
    case 'account_opened':
      return { text: `Account ${t[0]} opened for ${who(sandbox, d.owner)}`, tone: 'info' };
    case 'credited':
      return {
        text: `${xlm(d.amount)} credited to ${target(t[0]!)} (${SOURCE[Number(d.source)]})`,
        tone: 'ok',
      };
    case 'attested':
      return {
        text: `${who(sandbox, String(e.topics[1]))} reported a deposit, ${d.approvals} approval(s)`,
        tone: 'mute',
      };
    case 'receipt_pending':
      return {
        text: `${xlm(d.amount)} for ${target(d.id)} accepted, waiting out the challenge window`,
        tone: 'wait',
      };
    case 'receipt_rejected':
      return { text: `Operator rejected a claim of ${xlm(d.amount)} for ${target(d.id)}`, tone: 'bad' };
    case 'claim_reinstated':
      return { text: 'Operator reinstated a rejected claim', tone: 'info' };
    case 'unmatched':
      return {
        text: `${xlm(d.amount)} sent to id ${t[0]} matched nothing and went to the house account`,
        tone: 'wait',
      };
    case 'withdrawn':
      return {
        text: `${xlm(d.amount)} withdrawn from ${target(t[0]!)} to ${who(sandbox, d.to)}`,
        tone: 'info',
      };
    case 'transferred':
      return { text: `${xlm(d.amount)} moved from ${target(t[0]!)} to ${target(t[1]!)}`, tone: 'info' };
    case 'invoice_created':
      return { text: `Invoice ${invoiceLabel(t[0]!)} created for ${xlm(d.amount)}`, tone: 'info' };
    case 'invoice_payment':
      return { text: `${xlm(d.amount)} received on ${target(t[0]!)}`, tone: 'mute' };
    case 'invoice_paid':
      return { text: `${target(t[0]!)} paid: ${xlm(d.amount)}, fee ${xlm(d.fee)}`, tone: 'ok' };
    case 'invoice_closed':
      return { text: `${target(t[0]!)} ${Number(d.status) === 3 ? 'cancelled' : 'expired'}`, tone: 'wait' };
    case 'invoice_refunded':
      return {
        text: `${xlm(d.amount)} refunded from ${target(t[0]!)} to ${who(sandbox, d.to)}`,
        tone: 'info',
      };
    case 'invoice_swept':
      return { text: `${xlm(d.amount)} swept from ${target(t[0]!)} to the merchant`, tone: 'info' };
    case 'invoice_returned':
      return {
        text: `${xlm(d.amount)} that ${target(t[0]!)} did not ask for went back to its sender`,
        tone: 'info',
      };
    case 'rule_set':
      return { text: `${target(t[0]!)} now passes on its income by rule`, tone: 'info' };
    case 'rule_cleared':
      return { text: `${target(t[0]!)} keeps its income again`, tone: 'mute' };
    case 'forwarded':
      return {
        text: `${xlm(d.amount)} forwarded from ${target(t[0]!)} to ${who(sandbox, d.to)}`,
        tone: 'info',
      };
    case 'forward_failed':
      return {
        text: `Forwarding ${xlm(d.amount)} from ${target(t[0]!)} failed; it stays in the account`,
        tone: 'wait',
      };
    case 'subscribed':
      return {
        text: `${target(t[0]!)} lets ${target(d.merchant)} take up to ${xlm(d.limit)} per period (subscription ${t[0]}/${t[1]})`,
        tone: 'info',
      };
    case 'subscription_charged':
      return { text: `${xlm(d.amount)} charged under subscription ${t[0]}/${t[1]}`, tone: 'ok' };
    case 'subscription_cancelled':
      return { text: `Subscription ${t[0]}/${t[1]} ended`, tone: 'wait' };
    case 'config_changed':
      return {
        text: `Settings changed: ${d.threshold} attester(s) must agree, window ${d.maturity_ledgers} ledgers, fee ${Number(d.fee_bps) / 100}%`,
        tone: 'mute',
      };
    case 'attesters_changed':
      return { text: `Attester set changed, ${d.count} attester(s)`, tone: 'mute' };
    case 'paused_changed':
      return { text: d.paused ? 'Contract paused' : 'Contract resumed', tone: d.paused ? 'bad' : 'ok' };
    case 'approved':
      return {
        text: `${target(t[0]!)} allowed ${who(sandbox, String(e.topics[1]))} to move ${xlm(d.amount)}`,
        tone: 'mute',
      };
    case 'receipt_credited':
      return undefined; // "credited" already says it.
    default:
      return { text: e.name.replace(/_/g, ' '), tone: 'mute' };
  }
}

function capital<T extends { text: string }>(line: T | undefined): T | undefined {
  return line && { ...line, text: line.text[0]!.toUpperCase() + line.text.slice(1) };
}

export function Feed({ sandbox, snap }: ViewProps) {
  const rows = snap.events
    .map((event, index) => ({ event, index, line: capital(describe(sandbox, event)) }))
    .filter((row) => row.line)
    .slice(0, 40);
  return (
    <div className="feed">
      <h3>
        From the ledger <span className="live" aria-hidden />
      </h3>
      {rows.length === 0 && <p className="empty">Events the contract publishes appear here.</p>}
      <ul>
        {rows.map(({ event, index, line }) => (
          <li key={`${event.txHash}-${index}`} className={`feed-row tone-${line!.tone}`}>
            <span>{line!.text}</span>
            <small>
              ledger {event.ledger.toLocaleString('en-US')} · <Tx hash={event.txHash} />
            </small>
          </li>
        ))}
      </ul>
    </div>
  );
}
