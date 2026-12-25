import QRCode from 'qrcode';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { BerthError, PurseError, errorText, toUnits, type Network } from '@berth/sdk';
import { NETWORK } from './sandbox';
import { learnTokens, tokenKnowledge, tokenName } from './tokens';

export { money, tokenName, tokenNote, tokenStanding } from './tokens';

export function short(text: string, head = 6, tail = 6): string {
  return text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(-tail)}`;
}

export function parseAmount(text: string): bigint | undefined {
  try {
    const units = toUnits(text);
    return units > 0n ? units : undefined;
  } catch {
    return undefined;
  }
}

/** Turns anything thrown by an action into a sentence for a person. */
export function explain(error: unknown): string {
  if (error instanceof BerthError) {
    const known: Record<string, string> = {
      Paused: 'The contract is paused. Resume it under Settings.',
      InsufficientBalance: 'That account does not hold enough.',
      NotBacked: 'The contract does not hold tokens to back this claim.',
      InvoiceClosed: 'This invoice is closed.',
      InvoiceOpen: 'This invoice is still open.',
      InsufficientEscrow: 'The invoice does not hold that much.',
      NotMature: 'The challenge window has not passed yet.',
      ClaimRejected: 'The operator rejected this claim.',
      InvalidConfig: 'The contract refused these settings.',
      LimitExceeded: 'Refused: that is more than the subscriber allowed.',
      SubscriptionEnded: 'This subscription has ended.',
      SubscriptionNotFound: 'There is no such subscription.',
      InvalidRule:
        'The contract refused this rule: shares must add up to at most 100% and name other accounts.',
      NotParty: 'Only the subscriber or the merchant can end a subscription.',
      InvalidAmount: 'The contract refused that amount.',
    };
    return known[error.errorName] ?? `The contract refused: ${error.errorName}.`;
  }
  if (error instanceof PurseError) {
    if (error.reason === 'Stopped') {
      return 'Refused by the purse (Stopped): this wallet has stopped everything paid from it. Nothing left the wallet. Resume under “My subscriptions”.';
    }
    if (error.reason === 'OverBudget') {
      return 'Refused by the purse (OverBudget): the charge would take this wallet above the budget it set for all its subscriptions together. Nothing left the wallet.';
    }
  }
  const raw = errorText(error);
  // A sentence starts with a capital, a name such as xBull keeps its own spelling.
  const named = /^[a-z]+[A-Z]/.test(raw);
  const text = named ? raw : raw.charAt(0).toUpperCase() + raw.slice(1);
  if (text.length > 220) return `${text.slice(0, 220)}…`;
  return /[.!?…:]$/.test(text) || text === '' ? text : `${text}.`;
}

// ---- actions and toasts ----------------------------------------------------

interface Toast {
  id: number;
  kind: 'ok' | 'error';
  text: string;
  hash?: string;
}

interface Actions {
  /** Keys of the actions that are running now. */
  busy: Set<string>;
  /** Runs an action, shows its outcome and refreshes the page's data. */
  run: (key: string, done: string, work: () => Promise<string | void>, lock?: string) => Promise<void>;
}

/** How a lock is kept among the busy keys. Buttons that share a lock wait for each other. */
const locked = (lock: string) => `lock:${lock}`;

const ActionsContext = createContext<Actions>({ busy: new Set(), run: async () => {} });
export const useActions = () => useContext(ActionsContext);

export function ActionsProvider(props: { refresh: () => void; children: ReactNode }) {
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const counter = useRef(0);
  const running = useRef(new Set<string>());
  const { refresh } = props;

  const push = useCallback((toast: Omit<Toast, 'id'>) => {
    const id = ++counter.current;
    setToasts((list) => [...list, { ...toast, id }]);
    setTimeout(
      () => setToasts((list) => list.filter((t) => t.id !== id)),
      toast.kind === 'ok' ? 6000 : 10000,
    );
  }, []);

  const run = useCallback<Actions['run']>(
    async (key, done, work, lock) => {
      // The button is disabled on the next render, which is too late for a
      // double click: both clicks arrive before it. This is checked at once.
      // A lock does the same for different buttons that must not run together,
      // such as two ways to pay one invoice.
      const keys = lock ? [key, locked(lock)] : [key];
      if (keys.some((k) => running.current.has(k))) return;
      for (const k of keys) running.current.add(k);
      setBusy((set) => {
        const next = new Set(set);
        for (const k of keys) next.add(k);
        return next;
      });
      try {
        const hash = await work();
        push({ kind: 'ok', text: done, hash: hash || undefined });
      } catch (error) {
        push({ kind: 'error', text: explain(error) });
      } finally {
        for (const k of keys) running.current.delete(k);
        setBusy((set) => {
          const next = new Set(set);
          for (const k of keys) next.delete(k);
          return next;
        });
        refresh();
      }
    },
    [push, refresh],
  );

  return (
    <ActionsContext.Provider value={{ busy, run }}>
      {props.children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.kind}`}>
            <span>{toast.text}</span>
            {toast.hash && (
              <a href={NETWORK.explorerTx(toast.hash)} target="_blank" rel="noreferrer">
                transaction ↗
              </a>
            )}
          </div>
        ))}
      </div>
    </ActionsContext.Provider>
  );
}

export function Button(props: {
  /** Identifies the action; the button shows progress while it runs. */
  action?: string;
  /** Buttons with the same lock are all disabled while one of them runs. */
  lock?: string;
  onClick: () => void;
  children: ReactNode;
  kind?: 'primary' | 'plain' | 'danger' | 'ghost';
  disabled?: boolean;
  title?: string;
  small?: boolean;
}) {
  const { busy } = useActions();
  const running = props.action !== undefined && busy.has(props.action);
  const waits = props.lock !== undefined && busy.has(locked(props.lock));
  return (
    <button
      type="button"
      className={`btn btn-${props.kind ?? 'plain'}${props.small ? ' btn-small' : ''}`}
      disabled={props.disabled || running || waits}
      onClick={props.onClick}
      title={props.title}
      aria-busy={running}
      data-action={props.action}
    >
      {running && <span className="spinner" aria-hidden />}
      {props.children}
    </button>
  );
}

// ---- small pieces ----------------------------------------------------------

export function Copy(props: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="copy"
      title="Copy"
      onClick={() => {
        // The browser may refuse, for example without permission or focus.
        // Then nothing was copied and the button must not say it was.
        void (async () => {
          try {
            if (!navigator.clipboard) return;
            await navigator.clipboard.writeText(props.text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          } catch {
            // Left as it is; the text is on the page to select by hand.
          }
        })();
      }}
    >
      {copied ? 'copied' : (props.label ?? 'copy')}
    </button>
  );
}

/** A deposit address with the part that carries the id set apart. */
export function DepositAddress(props: { address: string; full?: boolean; plain?: boolean }) {
  const { address } = props;
  // The last 13 characters of a W address hold the 64-bit id and the
  // checksum. A plain address has no such part to point out.
  const cut = props.plain ? 0 : 16;
  const head = address.slice(0, address.length - cut);
  const tail = address.slice(address.length - cut);
  return (
    <span className="address" title={address}>
      <span className="address-head">{props.full ? head : `${head.slice(0, 8)}…${head.slice(-6)}`}</span>
      <span className="address-tail">{tail}</span>
      <Copy text={address} />
    </span>
  );
}

export function Qr(props: { text: string; size?: number }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    let live = true;
    void QRCode.toString(props.text, {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#04050d', light: '#ffffff' },
    }).then((out) => {
      if (live) setSvg(out);
    });
    return () => {
      live = false;
    };
  }, [props.text]);
  const size = props.size ?? 168;
  return (
    <div
      className="qr"
      style={{ width: size, height: size }}
      role="img"
      aria-label="QR code of the deposit address"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

export function Chip(props: { tone: 'ok' | 'wait' | 'bad' | 'mute' | 'info'; children: ReactNode }) {
  return <span className={`chip chip-${props.tone}`}>{props.children}</span>;
}

/** The choice of token for an amount. */
/** The longer explanation of a card or a control, closed until asked for. */
export function How(props: { children: ReactNode; label?: string }) {
  return (
    <details className="how">
      <summary>{props.label ?? 'How this works'}</summary>
      <div className="how-body">{props.children}</div>
    </details>
  );
}

export function TokenSelect(props: {
  tokens: string[];
  value: string;
  onChange: (token: string) => void;
  label?: string;
}) {
  return (
    <select
      className="token-select"
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      aria-label={props.label ?? 'Token'}
    >
      {props.tokens.map((token) => (
        <option key={token} value={token}>
          {tokenName(token)}
        </option>
      ))}
    </select>
  );
}

/**
 * Looks up tokens the page has not asked about yet and draws again once
 * something is known. Until then such a token shows as its address. A
 * token that could not be read is asked about again every few seconds.
 */
export function useTokenNames(tokens: string[]): void {
  // Drawn again whenever anything is learned about a token, by this
  // component or by another that asked about the same token first.
  useSyncExternalStore(tokenKnowledge.subscribe, tokenKnowledge.version);
  const wanted = [...new Set(tokens)].sort().join(' ');
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () =>
      void learnTokens(wanted.split(' ')).then(({ unread }) => {
        if (!live) return;
        if (unread) timer = setTimeout(ask, 4000);
      });
    if (wanted) ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wanted]);
}

export function Tx(props: { hash: string; network?: Network }) {
  return (
    <a
      className="mono link"
      href={(props.network ?? NETWORK).explorerTx(props.hash)}
      target="_blank"
      rel="noreferrer"
    >
      {props.hash.slice(0, 8)}↗
    </a>
  );
}

export function Field(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{props.label}</span>
      {props.children}
      {props.hint && <span className="field-hint">{props.hint}</span>}
    </label>
  );
}

export function Panel(props: {
  title?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel ${props.className ?? ''}`}>
      {(props.title || props.aside) && (
        <header className="panel-head">
          <h2>{props.title}</h2>
          {props.aside}
        </header>
      )}
      {props.children}
    </section>
  );
}

/** Seconds until a unix time, ticking. */
export function useCountdown(until: bigint): number | undefined {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (until === 0n) return;
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, [until]);
  return until === 0n ? undefined : Number(until) - now;
}

export function clock(seconds: number): string {
  const s = Math.max(0, seconds);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
    : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}
