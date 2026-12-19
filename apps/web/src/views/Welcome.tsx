import { Logo } from '../App';
import { REFERENCE_CONTRACT } from '../reference';
import type { SetupStep } from '../sandbox';
import { Button } from '../ui';

const FEATURES = [
  {
    mark: 'W',
    title: 'An address for every customer and every invoice',
    text: 'The id sits inside the address. Payers send a plain transfer from any wallet. No memo to forget, no contract call, nothing stored until money arrives.',
  },
  {
    mark: '2/3',
    title: 'Several attesters must agree',
    text: 'A deposit is credited only when enough independent attesters report the same event. One that lies gets nowhere, and the contract never credits more than it holds.',
  },
  {
    mark: '✓',
    title: 'Books anyone can audit',
    text: 'A public page and one command compare every credit with the ledger’s own transfer events. No key, no trust in the operator.',
  },
  {
    mark: '↻',
    title: 'Subscriptions the payer limits',
    text: 'The customer signs once: at most this much per period. The merchant charges without asking again and the contract refuses anything above the limit.',
  },
  {
    mark: '%',
    title: 'Income that splits itself',
    text: 'An account can pass a share of everything it earns to partners, or send it straight out to a wallet, in the same transaction that credits it.',
  },
  {
    mark: '=',
    title: 'Exact invoices',
    text: 'Overpaid or paid late? An exact invoice keeps what it asked for and returns the rest to the sender by itself. No support ticket.',
  },
  {
    mark: '→',
    title: 'Signed notices to your server',
    text: 'Paid, credited, charged: each event is posted with an HMAC signature and repeated with growing pauses until your server answers.',
  },
  {
    mark: '{ }',
    title: 'One SDK, one CLI',
    text: 'Typed client, attester, auditor and notifier as libraries, and a command for every action. A paid API for programs is forty lines.',
  },
];

export function Welcome(props: { steps: SetupStep[] | null; error: string | null; onStart: () => void }) {
  const { steps } = props;
  return (
    <div className="landing">
      <header className="landing-top">
        <div className="brand brand-big">
          <Logo />
          <strong>Berth</strong>
        </div>
        <nav>
          <a className="link" href={`#/audit/${REFERENCE_CONTRACT}`}>
            Audit a live contract
          </a>
        </nav>
      </header>

      <section className="hero">
        <div className="hero-text">
          <span className="eyebrow">Stellar · Protocol 30 muxed contract addresses</span>
          <h1>One contract. A deposit address for every customer.</h1>
          <p className="lead">
            Berth is payments infrastructure in a single Soroban contract: pooled balances, invoices,
            subscriptions and revenue sharing, credited by attesters that must agree and checked by an audit
            anyone can run.
          </p>
          {!steps ? (
            <>
              <div className="hero-cta">
                <Button kind="primary" onClick={props.onStart}>
                  Start the sandbox
                </Button>
                <a className="btn btn-plain" href={`#/audit/${REFERENCE_CONTRACT}`}>
                  See a public audit
                </a>
              </div>
              <p className="note">
                Takes about half a minute. The page creates six test keys in this browser, funds them from the
                testnet faucet and deploys its own copy of the contract. You then play merchant, customer,
                partner, attester and operator. Nothing here touches real money.
              </p>
              {props.error && <p className="error">Setup failed: {props.error} Try again.</p>}
            </>
          ) : (
            <ol className="steps">
              {steps.map((step) => (
                <li key={step.title} className={`step step-${step.state}`}>
                  <span className="step-mark" aria-hidden>
                    {step.state === 'done' ? (
                      '✓'
                    ) : step.state === 'running' ? (
                      <span className="spinner" />
                    ) : (
                      ''
                    )}
                  </span>
                  <span>
                    {step.title}
                    {step.detail && <small>{step.detail}</small>}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="flow" aria-label="How a payment travels">
          <div className="flow-node">
            <small>any wallet</small>
            <strong>plain transfer</strong>
          </div>
          <div className="flow-line" aria-hidden>
            <i />
          </div>
          <div className="flow-node flow-address">
            <small>deposit address</small>
            <strong className="mono">WAD3U5…MTZ</strong>
            <strong className="mono flow-id">HAAAAAAAAAAAAG3VS</strong>
          </div>
          <div className="flow-line" aria-hidden>
            <i />
          </div>
          <div className="flow-node">
            <small>attesters</small>
            <strong>
              <span className="tick">✓</span> <span className="tick tick-2">✓</span> agree on the event
            </strong>
          </div>
          <div className="flow-line" aria-hidden>
            <i />
          </div>
          <div className="flow-node flow-end">
            <small>one contract</small>
            <strong>credited, split, settled</strong>
          </div>
        </div>
      </section>

      <section className="anatomy" aria-label="How a deposit address is built">
        <div className="anatomy-row">
          <span className="anatomy-part anatomy-contract">
            <small>the contract, 32 bytes</small>
            WAD3U5GPYLTIQDOIU3OGADSP2BYVNILXOJEHBIVVU7HHWMCETMTZ
          </span>
          <span className="anatomy-part anatomy-id">
            <small>the id, 8 bytes</small>
            HAAAAAAAAAAAAG3VS
          </span>
        </div>
        <p>
          Two billion accounts per contract and four billion invoices for each of them, none of which costs
          anything until it is paid.
        </p>
      </section>

      <section className="features">
        {FEATURES.map((f) => (
          <article key={f.title} className="feature">
            <span className="feature-mark" aria-hidden>
              {f.mark}
            </span>
            <h3>{f.title}</h3>
            <p>{f.text}</p>
          </article>
        ))}
      </section>

      <footer className="landing-foot">
        Open source, Apache-2.0. Runs on Stellar testnet. Built for Stellar Hacks: Full Orbit.
      </footer>
    </div>
  );
}
