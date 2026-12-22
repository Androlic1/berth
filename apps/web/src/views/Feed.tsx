import { fromUnits, invoiceLabel, isInvoiceId, type DecodedEvent } from '@berth/sdk';
import type { ViewProps } from '../App';
import { ROLE_LABEL, type Sandbox, type Snapshot } from '../sandbox';
import { Tx, money, short } from '../ui';

const SOURCE = [
  'paid through the contract',
  'attested deposit',
  'internal transfer',
  'invoice settled',
  'fee',
  'share of income',
  'subscription',
  'returned',
  'paid to its drop address, no attester',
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

/**
 * The token an event's amounts are in. Most events name it. Those about an
 * invoice or a subscription do not, because the invoice or subscription
 * fixes it.
 */
function tokenOf(snap: Snapshot, e: DecodedEvent): string | undefined {
  const d = e.data as { token?: unknown } | null;
  if (typeof d?.token === 'string') return d.token;
  // Ids and addresses share the topics. The token is a contract address and comes last.
  const named = [...e.topics]
    .reverse()
    .find((topic) => typeof topic === 'string' && /^C[A-Z2-7]{55}$/.test(topic));
  if (typeof named === 'string') return named;
  if (e.name.startsWith('invoice_')) return snap.invoices.find((i) => i.id === e.topics[0])?.token;
  if (e.name.startsWith('subscription_')) {
    return snap.subscriptions.find((s) => s.payer === e.topics[0] && s.number === Number(e.topics[1]))?.token;
  }
  return undefined;
}

/** One contract event as a sentence. Returns undefined for noise. */
function describe(
  sandbox: Sandbox,
  snap: Snapshot,
  e: DecodedEvent,
): { text: string; tone: string } | undefined {
  const t = e.topics as bigint[];
  const d = e.data as Fields;
  const token = tokenOf(snap, e);
  // An amount whose token the page cannot tell is shown without a name rather than with a wrong one.
  const show = (units: bigint) => (token ? money(units, token) : fromUnits(units));
  switch (e.name) {
    case 'account_opened':
      return { text: `Account ${t[0]} opened for ${who(sandbox, d.owner)}`, tone: 'info' };
    case 'credited':
      return {
        text: `${show(d.amount)} credited to ${target(t[0]!)} (${SOURCE[Number(d.source)]})`,
        tone: 'ok',
      };
    case 'deposited':
      // A wallet's own deposit is told by "credited". A drop is a contract.
      if (!String((d as unknown as { from: string }).from).startsWith('C')) return undefined;
      return {
        text: `${show(d.amount)} collected from the drop address of ${target(t[0]!)}, no attester involved`,
        tone: 'ok',
      };
    case 'attested':
      return {
        text: `${who(sandbox, String(e.topics[1]))} reported a deposit, ${d.approvals} approval(s)`,
        tone: 'mute',
      };
    case 'receipt_pending':
      return {
        text: `${show(d.amount)} for ${target(d.id)} accepted, waiting out the challenge window`,
        tone: 'wait',
      };
    case 'receipt_rejected':
      return { text: `Operator rejected a claim of ${show(d.amount)} for ${target(d.id)}`, tone: 'bad' };
    case 'claim_reinstated':
      return { text: 'Operator reinstated a rejected claim', tone: 'info' };
    case 'unmatched':
      return {
        text: `${show(d.amount)} sent to id ${t[0]} matched nothing and went to the house account`,
        tone: 'wait',
      };
    case 'withdrawn':
      return {
        text: `${show(d.amount)} withdrawn from ${target(t[0]!)} to ${who(sandbox, d.to)}`,
        tone: 'info',
      };
    case 'transferred':
      return { text: `${show(d.amount)} moved from ${target(t[0]!)} to ${target(t[1]!)}`, tone: 'info' };
    case 'invoice_created':
      return { text: `Invoice ${invoiceLabel(t[0]!)} created for ${show(d.amount)}`, tone: 'info' };
    case 'invoice_payment':
      return { text: `${show(d.amount)} received on ${target(t[0]!)}`, tone: 'mute' };
    case 'invoice_paid':
      return { text: `${target(t[0]!)} paid: ${show(d.amount)}, fee ${show(d.fee)}`, tone: 'ok' };
    case 'invoice_closed':
      return { text: `${target(t[0]!)} ${Number(d.status) === 3 ? 'cancelled' : 'expired'}`, tone: 'wait' };
    case 'invoice_refunded':
      return {
        text: `${show(d.amount)} refunded from ${target(t[0]!)} to ${who(sandbox, d.to)}`,
        tone: 'info',
      };
    case 'invoice_swept':
      return { text: `${show(d.amount)} swept from ${target(t[0]!)} to the merchant`, tone: 'info' };
    case 'invoice_returned':
      return {
        text: `${show(d.amount)} that ${target(t[0]!)} did not ask for went back to its sender`,
        tone: 'info',
      };
    case 'rule_set':
      return { text: `${target(t[0]!)} now passes on its income by rule`, tone: 'info' };
    case 'rule_cleared':
      return { text: `${target(t[0]!)} keeps its income again`, tone: 'mute' };
    case 'forwarded':
      return {
        text: `${show(d.amount)} forwarded from ${target(t[0]!)} to ${who(sandbox, d.to)}`,
        tone: 'info',
      };
    case 'forward_failed':
      return {
        text: `Forwarding ${show(d.amount)} from ${target(t[0]!)} failed; it stays in the account`,
        tone: 'wait',
      };
    case 'subscribed':
      return {
        text: `${target(t[0]!)} lets ${target(d.merchant)} take up to ${show(d.limit)} per period (subscription ${t[0]}/${t[1]})`,
        tone: 'info',
      };
    case 'subscription_charged':
      return { text: `${show(d.amount)} charged under subscription ${t[0]}/${t[1]}`, tone: 'ok' };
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
    case 'admin_proposed':
      return {
        text: `${who(sandbox, (e.data as { new_admin: string }).new_admin)} was named as the next operator; nothing changes until that key accepts`,
        tone: 'wait',
      };
    case 'drop_code_set':
      return { text: 'Drop addresses turned on', tone: 'mute' };
    case 'guardian_changed': {
      const hash = (e.data as { key_hash?: Uint8Array } | null)?.key_hash;
      const set = hash !== undefined && hash.some((byte) => byte !== 0);
      return {
        text: set
          ? 'Guardian key set: the code now changes only with its signature too'
          : 'Guardian key removed',
        tone: set ? 'ok' : 'mute',
      };
    }
    case 'recovery_started': {
      const started = e.data as { new_admin: string; ready_ledger: number };
      return {
        text: `The guardian named ${who(sandbox, started.new_admin)} as operator, from ledger ${started.ready_ledger}`,
        tone: 'wait',
      };
    }
    case 'admin_changed':
      return {
        text: `The operator role is now with ${who(sandbox, (e.data as { admin: string }).admin)}`,
        tone: 'ok',
      };
    case 'upgraded':
      return { text: 'Contract code replaced', tone: 'info' };
    case 'approved':
      return {
        text: `${target(t[0]!)} allowed ${who(sandbox, String(e.topics[1]))} to move ${show(d.amount)}`,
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
    .map((event, index) => ({ event, index, line: capital(describe(sandbox, snap, event)) }))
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
