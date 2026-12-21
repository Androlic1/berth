import { useCallback, useEffect, useRef, useState } from 'react';
import { Keypair } from '@stellar/stellar-sdk';
import {
  Berth,
  depositAddress,
  fundWithFriendbot,
  latestLedger,
  payToAddress,
  toUnits,
  tokenBalance,
} from '@berth/sdk';
import { REFERENCE_CONTRACT } from '../reference';
import { NETWORK, XLM } from '../sandbox';
import { Chip, Tx, explain, money, short } from '../ui';

/** What the page reads from the live contract when it opens. Nothing here needs a key. */
interface Facts {
  accounts: bigint;
  held: bigint;
  owed: bigint;
  attesters: number;
  threshold: number;
  paused: boolean;
  /** The first sixteen hex digits of the guardian key's hash, when one is set. */
  guardian?: string;
  ledger: number;
}

async function readFacts(): Promise<Facts> {
  const berth = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK });
  const [accounts, held, owed, attesters, config, paused, guardian, ledger] = await Promise.all([
    berth.accountCount(),
    tokenBalance(NETWORK, XLM, REFERENCE_CONTRACT),
    berth.liabilities(XLM),
    berth.attesters(),
    berth.config(),
    berth.paused(),
    berth.guardian().catch(() => undefined),
    latestLedger(NETWORK),
  ]);
  return {
    accounts,
    held,
    owed,
    attesters: attesters.length,
    threshold: config.threshold,
    paused,
    guardian: guardian?.keyHash.slice(0, 16),
    ledger,
  };
}

/**
 * The visitor's own key and account on the live contract, kept in this
 * browser so that a second visit finds the same account. It is a testnet
 * key made here; it never leaves the browser.
 */
interface Visitor {
  contract: string;
  secret: string;
  funded?: boolean;
  /** The account this key opened, as text. */
  id?: string;
}

// Not among the sandbox's own entries: starting or resetting a sandbox leaves the visitor's account alone.
const STORE = 'berth.visitor.v1';

/** The visitor as last saved; what the page goes by when the browser keeps nothing. */
let remembered: Visitor | undefined;

function loadVisitor(): Visitor | undefined {
  if (remembered?.contract === REFERENCE_CONTRACT) return remembered;
  try {
    const found = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Visitor | null;
    if (found && found.contract === REFERENCE_CONTRACT && typeof found.secret === 'string') {
      Keypair.fromSecret(found.secret);
      remembered = found;
      return found;
    }
  } catch {
    // Unreadable, or not a key: start again.
  }
  return undefined;
}

function saveVisitor(visitor: Visitor): void {
  remembered = visitor;
  try {
    localStorage.setItem(STORE, JSON.stringify(visitor));
  } catch {
    // A browser that keeps nothing still gets through this one visit.
  }
}

/**
 * The visitor's key, made and funded by the faucet. The page starts this
 * when it opens, so that the faucet's few seconds are over by the time the
 * button is pressed; it sends nothing to the contract by itself.
 */
let funding: Promise<void> | undefined;
function fundedVisitor(): Promise<void> {
  funding ??= (async () => {
    let visitor = loadVisitor() ?? { contract: REFERENCE_CONTRACT, secret: Keypair.random().secret() };
    saveVisitor(visitor);
    if (!visitor.funded) {
      await fundWithFriendbot(NETWORK, Keypair.fromSecret(visitor.secret).publicKey());
      // Whatever the click path saved meanwhile is kept.
      visitor = { ...(loadVisitor() ?? visitor), funded: true };
      saveVisitor(visitor);
    }
  })();
  // A failed attempt is not kept: the next call asks the faucet again.
  funding.catch(() => (funding = undefined));
  return funding;
}

type StepState = 'todo' | 'running' | 'done';
interface Step {
  title: string;
  state: StepState;
  detail?: string;
  hash?: string;
}

const AMOUNT = toUnits('5');

const PLAN = [
  'A key made in this browser, funded by the testnet faucet',
  'Your own account on the live contract',
  '5 XLM sent to its drop address: one plain transfer',
  'Collected: the contract credits exactly what arrived',
];

/**
 * The live contract on the landing page: what it holds right now, and a
 * payment into it that the visitor makes on the spot. There is no server of
 * ours behind either; the page talks to the public RPC and the faucet.
 */
export function Live() {
  const [facts, setFacts] = useState<Facts | null>(null);
  const [unread, setUnread] = useState(false);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [mine, setMine] = useState<{ id: bigint; balance: bigint } | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await readFacts();
      if (!alive.current) return;
      setFacts(next);
      setUnread(false);
    } catch {
      if (alive.current) setUnread(true);
    }
    const visitor = loadVisitor();
    if (visitor?.id) {
      try {
        const id = BigInt(visitor.id);
        const balance = await new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK }).balance(
          id,
          XLM,
        );
        if (alive.current) setMine({ id, balance });
      } catch {
        // Shown again at the next read.
      }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    fundedVisitor().catch(() => undefined);
    const timer = setInterval(() => void refresh(), 10_000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refresh]);

  const pay = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const list: Step[] = PLAN.map((title) => ({ title, state: 'todo' }));
    const show = () => alive.current && setSteps(list.map((step) => ({ ...step })));
    const run = async (index: number, work: () => Promise<Partial<Step> | void>) => {
      list[index]!.state = 'running';
      show();
      Object.assign(list[index]!, (await work()) ?? {});
      list[index]!.state = 'done';
      show();
    };
    try {
      let visitor: Visitor = { contract: REFERENCE_CONTRACT, secret: '' };
      await run(0, async () => {
        await fundedVisitor();
        // Read after the wait: an earlier payment may have opened the account meanwhile.
        visitor = loadVisitor()!;
        return { detail: short(Keypair.fromSecret(visitor.secret).publicKey(), 8, 8) };
      });
      const key = Keypair.fromSecret(visitor.secret);
      const berth = new Berth({ contractId: REFERENCE_CONTRACT, network: NETWORK, signer: key });

      let id = visitor.id ? BigInt(visitor.id) : undefined;
      await run(1, async () => {
        let hash: string | undefined;
        if (id === undefined) {
          const opened = await berth.openAccount();
          id = opened.value;
          hash = opened.hash;
          visitor = { ...visitor, id: id.toString() };
          saveVisitor(visitor);
        }
        return {
          detail: `account ${id}, address ${short(depositAddress(REFERENCE_CONTRACT, id), 8, 8)}`,
          hash,
        };
      });

      const drop = berth.dropAddress(id!);
      await run(2, async () => {
        const hash = await payToAddress({
          network: NETWORK,
          signer: key,
          token: XLM,
          to: drop,
          amount: AMOUNT,
        });
        return { detail: `to ${short(drop, 8, 8)}`, hash };
      });

      await run(3, async () => {
        const collected = await berth.collect(id!, XLM);
        const balance = await berth.balance(id!, XLM);
        if (alive.current) setMine({ id: id!, balance });
        return {
          detail: `no attester, no trust: ${money(collected.value, XLM)} credited`,
          hash: collected.hash,
        };
      });
      void refresh();
    } catch (error) {
      if (alive.current) setProblem(explain(error));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const address = mine ? depositAddress(REFERENCE_CONTRACT, mine.id) : undefined;
  const balanced = facts ? facts.held >= facts.owed : undefined;

  return (
    <section className="live-now" aria-label="The live contract">
      <article className="live-card">
        <header>
          <span className="eyebrow">The live contract, read just now</span>
          {facts ? (
            <Chip tone={facts.paused ? 'wait' : 'ok'}>
              {facts.paused ? 'paused' : `ledger ${facts.ledger}`}
            </Chip>
          ) : (
            <Chip tone={unread ? 'bad' : 'mute'}>{unread ? 'testnet did not answer' : 'reading…'}</Chip>
          )}
        </header>
        <p className="mono live-id">{short(REFERENCE_CONTRACT, 10, 10)}</p>
        <dl className="live-facts">
          <div>
            <dt>accounts</dt>
            <dd>{facts ? facts.accounts.toString() : '…'}</dd>
          </div>
          <div>
            <dt>holds</dt>
            <dd>{facts ? money(facts.held, XLM) : '…'}</dd>
          </div>
          <div>
            <dt>owes</dt>
            <dd>{facts ? money(facts.owed, XLM) : '…'}</dd>
          </div>
          <div>
            <dt>attesters</dt>
            <dd>{facts ? `${facts.threshold} of ${facts.attesters}` : '…'}</dd>
          </div>
        </dl>
        <p className="live-line">
          {balanced === undefined ? (
            'Reading the ledger…'
          ) : balanced ? (
            <>
              <span className="tick">✓</span> It holds everything it owes.
            </>
          ) : (
            'It holds less than it owes.'
          )}{' '}
          {facts?.guardian && (
            <>
              <span className="tick">✓</span> A post-quantum guardian key ({facts.guardian}…) has to sign
              before its code can change.
            </>
          )}
        </p>
        <div className="hero-cta">
          <a className="btn btn-plain" href={`#/audit/${REFERENCE_CONTRACT}`}>
            Audit it yourself
          </a>
          <a className="btn btn-plain" href={`#/account/${depositAddress(REFERENCE_CONTRACT, 1n)}`}>
            Open the merchant’s account
          </a>
        </div>
      </article>

      <article className="live-card live-try">
        <header>
          <span className="eyebrow">Pay into it yourself</span>
          <Chip tone="info">about 25 seconds</Chip>
        </header>
        {!steps && !mine && (
          <p>
            One click makes a test key in this browser, opens your own account on the contract above and pays
            5 test XLM into it through a drop address. Four real transactions, each with a link to the
            explorer. No wallet, no sign-up.
          </p>
        )}
        {steps && (
          <ol className="steps">
            {steps.map((step) => (
              <li key={step.title} className={`step step-${step.state}`}>
                <span className="step-mark" aria-hidden>
                  {step.state === 'done' ? '✓' : step.state === 'running' ? <span className="spinner" /> : ''}
                </span>
                <span>
                  {step.title}
                  {step.detail && <small>{step.detail}</small>}
                  {step.hash && (
                    <small>
                      <Tx hash={step.hash} />
                    </small>
                  )}
                </span>
              </li>
            ))}
          </ol>
        )}
        {mine && address && (
          <p className="live-line">
            Your account <strong>{mine.id.toString()}</strong> on the live contract holds{' '}
            <strong data-testid="live-balance">{money(mine.balance, XLM)}</strong>.{' '}
            <a className="link" href={`#/account/${address}`}>
              Open its page
            </a>{' '}
            ·{' '}
            <a className="link" href={`#/pay/${address}`}>
              its payment page
            </a>
          </p>
        )}
        {problem && <p className="error">That did not go through: {problem} Press the button to go on.</p>}
        <div className="hero-cta">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            aria-busy={busy}
            data-testid="live-pay"
            onClick={() => void pay()}
          >
            {busy && <span className="spinner" aria-hidden />}
            {mine || steps ? 'Pay 5 XLM more' : 'Make a live payment'}
          </button>
        </div>
      </article>
    </section>
  );
}
