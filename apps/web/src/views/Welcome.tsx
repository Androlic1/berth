import { Logo } from '../App';
import { REFERENCE_CONTRACT } from '../reference';
import type { SetupStep } from '../sandbox';
import { Button } from '../ui';
import { Live } from './Live';

const FEATURES = [
  {
    mark: 'W',
    title: 'An address for every customer and every invoice',
    text: 'The id sits inside the address. Payers send one plain transfer. No memo to forget and no contract call.',
  },
  {
    mark: '0',
    title: 'Drop addresses: nobody to trust',
    text: 'Every id also has a contract address of its own. A transfer to it is credited by the contract itself, exactly as much as arrived, with no attester at all.',
  },
  {
    mark: 'k/n',
    title: 'Several attesters must agree',
    text: 'A deposit to a W address is credited only when enough independent attesters report the same event. One that lies gets nowhere, and the contract never credits more than it holds.',
  },
  {
    mark: '✓',
    title: 'Books anyone can audit',
    text: 'A public page and one command compare every credit with the ledger’s own transfer events. No key, no trust in the operator.',
  },
  {
    mark: '↻',
    title: 'Subscriptions the payer limits, billed by themselves',
    text: 'The customer signs once: at most this much per period. A biller charges each period exactly once, tells your server what was paid and what is past due, and the contract refuses anything above the limit.',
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
    mark: 'PQ',
    title: 'A post-quantum guardian key',
    text: 'A second key of the ML-DSA-65 kind, verified by the ledger since Protocol 30. The code changes only with both signatures, and the guardian can put a new operator in if the first key is lost or stolen.',
  },
  {
    mark: '$',
    title: 'XLM, USDC, any Stellar asset',
    text: 'Balances, invoices, subscriptions and the audit work per token. The sandbox issues a test USDC so you can try it with a stablecoin.',
  },
  {
    mark: '→',
    title: 'Signed notices to your server',
    text: 'Paid, credited, charged: each event is posted with an HMAC signature and repeated with growing pauses until your server answers.',
  },
  {
    mark: '▸',
    title: 'A subscribe button for any site',
    text: 'One script tag on the merchant’s own page becomes a button that opens the plan. It is a link and nothing else: no key, no cookie, no request from the page it sits on.',
  },
  {
    mark: '{ }',
    title: 'SDK, CLI, shop and paid-API examples',
    text: 'Typed client, attester, auditor and notifier as libraries, a command for every action, a web shop with a pay button and an API that bills per call.',
  },
];

const NUMBERS = [
  { value: '1', text: 'contract holds every balance, invoice and subscription' },
  { value: '2', text: 'kinds of deposit address for every id: W and drop' },
  { value: '0', text: 'keys needed to audit the books against the ledger' },
  { value: '4·10⁹', text: 'invoice addresses for every account' },
];

const PERSONAS = [
  {
    who: 'Exchanges and custodians',
    why: 'A deposit address per customer instead of a shared address and a memo.',
  },
  {
    who: 'Shops and payment processors',
    why: 'An invoice per order that settles, expires and refunds by itself.',
  },
  { who: 'Marketplaces', why: 'Income that is shared with partners in the transaction that credits it.' },
  {
    who: 'Subscription services',
    why: 'Monthly charges inside a limit the customer signed once, with a wallet or with only a passkey.',
  },
  { who: 'APIs and AI agents', why: 'Pay per call inside a budget, with no key handed over.' },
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
          <span className="badge">
            <i aria-hidden /> Live on Stellar testnet · Protocol 30
          </span>
          <h1>
            Subscriptions the merchant <em>cannot overcharge</em>, that give back the days you did not use,
            under one budget you set.
          </h1>
          <p className="lead">
            A plan is a contract that owns the merchant’s account: it bills exactly the price, once a period,
            and when you cancel in the middle of a period it returns the unused share at once, without asking
            the merchant. Your wallet sets one budget across everything it subscribes to and has one switch
            that stops it all. Every plan shows its own record before you sign. Soroban contracts on Stellar,
            with books anyone can audit.
          </p>
          {!steps ? (
            <>
              <div className="hero-cta">
                <button
                  type="button"
                  className="btn btn-primary"
                  data-action="hero-charge"
                  onClick={() => {
                    const card = document.querySelector('[data-live-story], [data-live-usdc]');
                    card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    // The card's own button starts the charge, so one press here is enough.
                    card?.querySelector<HTMLButtonElement>('button.btn-primary:not(:disabled)')?.click();
                  }}
                >
                  Subscribe, be charged, cancel, get the rest back
                </button>
                <Button kind="plain" onClick={props.onStart}>
                  Start the sandbox
                </Button>
                <a className="btn btn-plain" href="#/mine">
                  My subscriptions
                </a>
                <a className="btn btn-plain" href="#/shop">
                  Try the demo shop
                </a>
                <a className="btn btn-plain" href={`#/audit/${REFERENCE_CONTRACT}`}>
                  See a public audit
                </a>
              </div>
              <p className="note">
                The first button takes about 50 seconds on a first visit, 15 after that, and needs nothing:
                one subscription from start to refund, in five real transactions. The sandbox takes about half
                a minute: the page creates seven test keys in this browser, funds them from the testnet
                faucet, deploys its own copy of the contract and issues a test USDC of its own. You then play
                merchant, customer, partner, attester and operator. Nothing here touches real money.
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

        <div className="flow" aria-label="How a subscription is held to its terms">
          <div className="flow-node">
            <small>the customer signs once</small>
            <strong>at most 5 USDC every 30 days</strong>
          </div>
          <div className="flow-line" aria-hidden>
            <i />
          </div>
          <div className="flow-node flow-address">
            <small>a plan owns the merchant account</small>
            <strong>bills the price, once a period</strong>
          </div>
          <div className="flow-line" aria-hidden>
            <i />
          </div>
          <div className="flow-node">
            <small>the contract refuses</small>
            <strong>more than the limit · twice · off the plan</strong>
          </div>
          <div className="flow-line" aria-hidden>
            <i />
          </div>
          <div className="flow-node flow-end">
            <small>the customer cancels</small>
            <strong>
              <span className="tick">✓</span> the unused days come back, without asking
            </strong>
          </div>
        </div>
      </section>

      <h2 className="section-title">Live on testnet right now</h2>
      <Live />

      <section className="numbers" aria-label="Berth in four numbers">
        {NUMBERS.map((n) => (
          <div key={n.text} className="number">
            <strong>{n.value}</strong>
            <span>{n.text}</span>
          </div>
        ))}
      </section>

      <h2 className="section-title">Two ways in, for every id</h2>
      <section className="two-ways">
        <article className="way">
          <small>W address · one plain transfer</small>
          <h3>Pay like you pay a person</h3>
          <p>
            The token moves the money and writes the id into its event. Attesters read the ledger and report
            it; the contract credits it when enough of them agree and it holds the money.
          </p>
          <code>
            WAD3U5GPYL…BIVVU7HHWMCETMTZ<b>HAAAAAAAAAAAAG3VS</b>
          </code>
        </article>
        <article className="way way-drop">
          <small>Drop address · no attester</small>
          <h3>Trust nobody at all</h3>
          <p>
            A contract address that belongs to one id. Whatever is sent there is brought in by anyone with one
            call, and the contract credits exactly what the token moved. Nothing to forge, nobody to ask.
          </p>
          <code>
            <b>C</b>BVCLHCCNZGRAG3OMVFIZSDOD3PCNKRLPH3TC5KHCXRCJ5BV7I52IDPP
          </code>
        </article>
      </section>

      <h2 className="section-title">Who it is for</h2>
      <section className="who-for">
        {PERSONAS.map((p) => (
          <div key={p.who} className="persona">
            <strong>{p.who}</strong>
            <span>{p.why}</span>
          </div>
        ))}
      </section>

      <h2 className="section-title">How a W address is built</h2>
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

      <h2 className="section-title">What is in the box</h2>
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
        Open source, Apache-2.0:{' '}
        <a className="link" href="https://github.com/Androlic1/berth" target="_blank" rel="noreferrer">
          the code
        </a>
        . Runs on Stellar testnet, and the same contract is{' '}
        <a
          className="link"
          href="https://stellar.expert/explorer/public/contract/CD7FV6KL2WPISAR75NSZS3RJZSD7OHL7TYARSBGOJE4G6ZNHT7RU2D7P"
          target="_blank"
          rel="noreferrer"
        >
          on mainnet
        </a>
        . Built for Stellar Hacks: Full Orbit.
      </footer>
    </div>
  );
}
