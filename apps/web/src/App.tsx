import { useCallback, useEffect, useRef, useState } from 'react';
import { Merchant } from './views/Merchant';
import { Mine } from './views/Mine';
import { Real } from './views/Real';
import { PublicAccount } from './views/PublicAccount';
import { PublicAudit } from './views/PublicAudit';
import { PublicPay, PublicShell } from './views/PublicPay';
import { PublicSubscribe } from './views/PublicSubscribe';
import { Subscriptions } from './views/Subscriptions';
import { MERCHANT_ACCOUNT, ROLE_LABEL, Sandbox, type SetupStep, type Snapshot } from './sandbox';
import { ActionsProvider, Chip, Copy, explain, money, short, tokenName, tokenNote } from './ui';
import { Accounts } from './views/Accounts';
import { Attesters } from './views/Attesters';
import { Books } from './views/Books';
import { Checkout } from './views/Checkout';
import { Feed } from './views/Feed';
import { Settings } from './views/Settings';
import { Shop } from './views/Shop';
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
  // Keyed by the link, as below: what was read for one address is never shown under another.
  if (hash.startsWith('/pay/')) return <PublicPay key={hash} address={decoded(hash.slice(5))} />;
  if (hash.startsWith('/audit')) return <PublicAudit contract={decoded(hash.slice(7))} />;
  // The plan in a subscribe link has parts of its own, which it decodes itself.
  // Keyed by the link: another plan or another account starts from nothing.
  if (hash.startsWith('/subscribe/')) return <PublicSubscribe key={hash} target={hash.slice(11)} />;
  if (hash.startsWith('/account/')) return <PublicAccount key={hash} address={decoded(hash.slice(9))} />;
  // A small shop on the sandbox's contract; it opens a sandbox itself if this browser has none.
  if (hash === '/shop') return <Shop />;
  // Everything one wallet is subscribed to, across merchants.
  if (hash === '/mine') return <Mine />;
  if (hash === '/mainnet') return <Real />;
  // A merchant's way in: make a plan with a wallet, or open one by its address.
  if (hash === '/merchant' || hash.startsWith('/merchant/') || hash.startsWith('/merchant?')) {
    const plan = hash.startsWith('/merchant/') ? decoded(hash.slice(10).split('?')[0]!) : undefined;
    return <Merchant plan={plan || undefined} />;
  }
  // An address this site has no page for is said to be that; it is not answered with the first page.
  if (hash.startsWith('/')) return <NotFound path={hash} />;
  return <Home />;
}

function NotFound(props: { path: string }) {
  return (
    <PublicShell>
      <div className="pub-card" data-not-found>
        <h1>There is no page at this address</h1>
        <p className="lead">
          This site has no page called <span className="mono">{props.path.slice(0, 60)}</span>. The link may
          have been cut short or mistyped. Nothing was read and nothing was sent.
        </p>
        <div className="account-sub-act">
          <a className="btn btn-primary" href="#">
            The first page
          </a>
          <a className="btn btn-plain" href="#/mine">
            My subscriptions
          </a>
        </div>
      </div>
    </PublicShell>
  );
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
    // The merchant's biller, while it is switched on.
    const bill = async () => {
      while (!stopped) {
        if (sandbox.billing.on) {
          try {
            const round = await sandbox.bill(MERCHANT_ACCOUNT);
            if (round && round.charged + round.ended > 0) refresh();
          } catch {
            // The next pass tries again.
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 6000));
      }
    };
    void bill();
    return () => {
      stopped = true;
      clearInterval(poll);
    };
  }, [sandbox, refresh]);

  useEffect(() => {
    history.replaceState(null, '', `#${tab}`);
    if (tab === 'books') markTour('books');
  }, [tab]);

  // One line of the books for every token the sandbox offers.
  const books = snap?.report.books.filter((b) => sandbox.tokens.includes(b.token)) ?? [];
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
            {snap && !snap.report.ok && (
              <span className="fact">
                <em>books</em>
                <Chip tone="bad">the audit found a problem</Chip>
              </span>
            )}
            {snap?.report.ok &&
              books.map((book) => (
                <span key={book.token} className="fact">
                  <em>books · {tokenName(book.token)}</em>
                  <Chip tone="ok">
                    holds {money(book.held, book.token)} · owes {money(book.owed, book.token)}
                  </Chip>
                </span>
              ))}
            {snap?.paused && <Chip tone="bad">paused</Chip>}
            <a className="link top-shop" href="#/shop">
              Demo shop ↗
            </a>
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
                    <span className="mono wallet-amounts">
                      {sandbox.tokens.map((token) => (
                        <span key={token}>{money(snap.wallets[role][token] ?? 0n, token)}</span>
                      ))}
                    </span>
                  </div>
                ))}
                <p className="hint">{tokenNote(sandbox.usdc)}</p>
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
      <defs>
        <linearGradient id="berth-logo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#22e6ff" />
          <stop offset="1" stopColor="#ff3ddb" />
        </linearGradient>
      </defs>
      <rect x="0.7" y="0.7" width="30.6" height="30.6" rx="7" />
      <path d="M6 11h20M6 16h20M10 8v16M16 8v16M22 8v16" />
    </svg>
  );
}
