import { useCallback, useEffect, useRef, useState } from 'react';
import { PublicAudit } from './views/PublicAudit';
import { PublicPay } from './views/PublicPay';
import { Subscriptions } from './views/Subscriptions';
import { ROLE_LABEL, Sandbox, type SetupStep, type Snapshot } from './sandbox';
import { ActionsProvider, Chip, Copy, explain, short, xlm } from './ui';
import { Accounts } from './views/Accounts';
import { Attesters } from './views/Attesters';
import { Books } from './views/Books';
import { Checkout } from './views/Checkout';
import { Feed } from './views/Feed';
import { Settings } from './views/Settings';
import { Tour, markTour } from './views/Tour';
import { Welcome } from './views/Welcome';

const TABS = [
  { key: 'checkout', label: 'Checkout', hint: 'invoices and payment pages' },
  { key: 'accounts', label: 'Accounts', hint: 'addresses, balances, income rules' },
  { key: 'subscriptions', label: 'Subscriptions', hint: 'charges inside the payer’s limit' },
  { key: 'attesters', label: 'Attesters', hint: 'who reports deposits' },
  { key: 'books', label: 'Books', hint: 'audit against the ledger' },
  { key: 'settings', label: 'Settings', hint: 'fees, pause, keys' },
] as const;
type Tab = (typeof TABS)[number]['key'];

export interface ViewProps {
  sandbox: Sandbox;
  snap: Snapshot;
}

/** The part of the address after `#`, kept current. */
function useHash(): string {
  const [hash, setHash] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const read = () => setHash(location.hash.slice(1));
    addEventListener('hashchange', read);
    return () => removeEventListener('hashchange', read);
  }, []);
  return hash;
}

/** A link's last part as text. A mangled link is passed on as it is and shown as not valid. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function App() {
  const hash = useHash();
  // Pages anyone can open with a link. They need no sandbox and no key.
  if (hash.startsWith('/pay/')) return <PublicPay address={decoded(hash.slice(5))} />;
  if (hash.startsWith('/audit')) return <PublicAudit contract={decoded(hash.slice(7))} />;
  return <Home />;
}

function Home() {
  const [sandbox, setSandbox] = useState<Sandbox | null>(() => Sandbox.load());
  const [steps, setSteps] = useState<SetupStep[] | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);

  const start = useCallback(async () => {
    setSetupError(null);
    try {
      setSandbox(await Sandbox.create(setSteps));
    } catch (error) {
      setSetupError(explain(error));
    } finally {
      setSteps(null);
    }
  }, []);

  if (!sandbox) return <Welcome steps={steps} error={setupError} onStart={() => void start()} />;
  return (
    <Workspace
      key={sandbox.contractId}
      sandbox={sandbox}
      onReset={() => {
        Sandbox.forget();
        setSandbox(null);
      }}
    />
  );
}

function Workspace(props: { sandbox: Sandbox; onReset: () => void }) {
  const { sandbox } = props;
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(() => {
    const wanted = location.hash.slice(1) as Tab;
    return TABS.some((t) => t.key === wanted) ? wanted : 'checkout';
  });
  const reading = useRef(false);
  const again = useRef(false);

  const refresh = useCallback(() => {
    if (reading.current) {
      again.current = true;
      return;
    }
    reading.current = true;
    sandbox
      .snapshot()
      .then((next) => {
        setSnap(next);
        setProblem(null);
      })
      .catch((error: unknown) => setProblem(explain(error)))
      .finally(() => {
        reading.current = false;
        if (again.current) {
          again.current = false;
          refresh();
        }
      });
  }, [sandbox]);

  // Keep the page current, and let the attesters that are switched on work.
  useEffect(() => {
    let stopped = false;
    refresh();
    const poll = setInterval(refresh, 5000);
    const work = async () => {
      while (!stopped) {
        for (const who of ['attesterA', 'attesterB'] as const) {
          if (stopped || !sandbox.auto[who]) continue;
          try {
            const result = await sandbox.attest(who);
            if (result.credited + result.pending + result.recorded + result.finalized > 0) refresh();
          } catch {
            // The next pass tries again.
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    };
    void work();
    return () => {
      stopped = true;
      clearInterval(poll);
    };
  }, [sandbox, refresh]);

  useEffect(() => {
    history.replaceState(null, '', `#${tab}`);
    if (tab === 'books') markTour('books');
  }, [tab]);

  const book = snap?.report.books[0];
  return (
    <ActionsProvider refresh={refresh}>
      <div className="shell">
        <header className="top">
          <div className="brand">
            <Logo />
            <div>
              <strong>Berth</strong>
              <span>sandbox on Stellar testnet</span>
            </div>
          </div>
          <div className="top-facts">
            <span className="fact">
              <em>contract</em>
              <a
                className="mono link"
                href={`https://stellar.expert/explorer/testnet/contract/${sandbox.contractId}`}
                target="_blank"
                rel="noreferrer"
              >
                {short(sandbox.contractId, 5, 5)}↗
              </a>
              <Copy text={sandbox.contractId} />
            </span>
            {snap && (
              <span className="fact">
                <em>ledger</em>
                <span className="mono">{snap.ledger.toLocaleString('en-US')}</span>
              </span>
            )}
            {snap && book && (
              <span className="fact">
                <em>books</em>
                {snap.report.ok ? (
                  <Chip tone="ok">
                    holds {xlm(book.held)} · owes {xlm(book.owed)}
                  </Chip>
                ) : (
                  <Chip tone="bad">the audit found a problem</Chip>
                )}
              </span>
            )}
            {snap?.paused && <Chip tone="bad">paused</Chip>}
          </div>
        </header>

        <nav className="tabs" aria-label="Sections">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              className={t.key === tab ? 'tab tab-on' : 'tab'}
              aria-current={t.key === tab ? 'page' : undefined}
              onClick={() => setTab(t.key)}
            >
              <span>{t.label}</span>
              <small>{t.hint}</small>
            </button>
          ))}
        </nav>

        {problem && <div className="banner">Could not read the network: {problem} Trying again.</div>}

        <div className="columns">
          <main className="main">
            {!snap ? (
              <div className="loading">Reading the contract from the ledger…</div>
            ) : tab === 'checkout' ? (
              <Checkout sandbox={sandbox} snap={snap} />
            ) : tab === 'accounts' ? (
              <Accounts sandbox={sandbox} snap={snap} />
            ) : tab === 'subscriptions' ? (
              <Subscriptions sandbox={sandbox} snap={snap} />
            ) : tab === 'attesters' ? (
              <Attesters sandbox={sandbox} snap={snap} />
            ) : tab === 'books' ? (
              <Books sandbox={sandbox} snap={snap} />
            ) : (
              <Settings sandbox={sandbox} snap={snap} onReset={props.onReset} />
            )}
          </main>
          <aside className="rail">
            {snap && <Tour snap={snap} go={setTab} />}
            {snap && (
              <div className="wallets">
                <h3>Wallets outside the contract</h3>
                {(['customer', 'merchant', 'partner'] as const).map((role) => (
                  <div key={role} className="wallet">
                    <span>{ROLE_LABEL[role]}</span>
                    <span className="mono">{xlm(snap.wallets[role])}</span>
                  </div>
                ))}
              </div>
            )}
            {snap && <Feed sandbox={sandbox} snap={snap} />}
          </aside>
        </div>
      </div>
    </ActionsProvider>
  );
}

export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="7" />
      <path d="M6 11h20M6 16h20M10 8v16M16 8v16M22 8v16" />
    </svg>
  );
}
