import { useState } from 'react';
import { short } from '../ui';
import type { ViewProps } from '../App';
import { ROLE_LABEL, XLM, type Role, type Snapshot } from '../sandbox';
import {
  Button,
  Chip,
  Copy,
  DepositAddress,
  Field,
  Panel,
  Qr,
  TokenSelect,
  money,
  parseAmount,
  tokenName,
  tokenNote,
  useActions,
} from '../ui';
import { who } from './Feed';

type Row = Snapshot['accounts'][number];

export function Accounts({ sandbox, snap }: ViewProps) {
  const { run } = useActions();
  const [owner, setOwner] = useState<Role>('customer');
  return (
    <div className="stack">
      <Panel
        title="Accounts"
        aside={
          <div className="inline">
            <select
              value={owner}
              onChange={(e) => setOwner(e.target.value as Role)}
              aria-label="Owner of the new account"
            >
              {(['customer', 'merchant', 'partner'] as const).map((role) => (
                <option key={role} value={role}>
                  for the {ROLE_LABEL[role].toLowerCase()}
                </option>
              ))}
            </select>
            <Button
              action="open-account"
              onClick={() =>
                run('open-account', 'Account opened', async () => {
                  const sent = await sandbox.queue(owner, () => sandbox.as(owner).openAccount());
                  return sent.hash;
                })
              }
            >
              Open an account
            </Button>
          </div>
        }
      >
        <p className="hint">
          An account is a balance inside the contract with an owner and a deposit address. Opening one stores
          a single small entry. Money moves between accounts without touching the token at all. One account
          holds any number of tokens, each with a balance of its own.
        </p>
        <p className="hint">{tokenNote(sandbox.usdc)}</p>
      </Panel>
      <div className="cards">
        {snap.accounts.map((account) => (
          <AccountCard key={account.id.toString()} sandbox={sandbox} snap={snap} account={account} />
        ))}
      </div>
    </div>
  );
}

function AccountCard({ sandbox, snap, account }: ViewProps & { account: Row }) {
  const { run } = useActions();
  const [amount, setAmount] = useState('5');
  const [token, setToken] = useState(XLM);
  const balance = account.balances[token] ?? 0n;
  const [to, setTo] = useState('');
  const [showQr, setShowQr] = useState(false);
  const units = parseAmount(amount);
  const role = sandbox.roleOf(account.owner);
  const address = sandbox.berth.addressOf(account.id);
  const key = `acct-${account.id}`;
  const others = snap.accounts.filter((a) => a.id !== account.id);
  const target = others.find((a) => a.id.toString() === to) ?? others[0];
  const house = account.id === 0n;
  const waiting = snap.report.deposits.filter(
    (d) => (d.deposit.id ?? 0n) === account.id && (d.verdict === 'unreported' || d.verdict === 'pending'),
  );
  // What is waiting, added up for each token.
  const waitingByToken = [...new Set(waiting.map((d) => d.deposit.token))].map((t) =>
    money(
      waiting.filter((d) => d.deposit.token === t).reduce((sum, d) => sum + d.deposit.amount, 0n),
      t,
    ),
  );

  return (
    <Panel
      className="account"
      title={
        <>
          {house ? 'House account' : `Account ${account.id}`}
          <span className="who">
            {house ? 'operator · fees and unmatched deposits' : `owner: ${who(sandbox, account.owner)}`}
          </span>
        </>
      }
      aside={
        <span className="balance mono balances">
          {sandbox.tokens.map((t) => (
            <span key={t}>{money(account.balances[t] ?? 0n, t)}</span>
          ))}
        </span>
      }
    >
      <div className="account-address">
        <DepositAddress address={address} />
        <button type="button" className="copy" onClick={() => setShowQr((on) => !on)}>
          {showQr ? 'hide QR' : 'QR'}
        </button>
        <Copy text={sandbox.berth.dropAddress(account.id)} label="copy drop address" />
      </div>
      {showQr && <Qr text={address} size={132} />}
      {waiting.length > 0 && (
        <p className="notice">
          {waitingByToken.join(' and ')} on the ledger, not credited yet{' '}
          <Chip tone="wait">
            {waiting[0]!.verdict === 'pending' ? 'in challenge window' : 'waiting for attesters'}
          </Chip>
        </p>
      )}

      <div className="form-row form-tight form-pair">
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
      </div>
      <div className="actions">
        <Button
          kind="primary"
          small
          action={`${key}-pay`}
          disabled={!units}
          title="A plain token transfer to the deposit address. An attester reports it."
          onClick={() =>
            run(`${key}-pay`, 'Sent to the deposit address', () =>
              sandbox.pay('customer', address, units!, token),
            )
          }
        >
          Customer sends to the address
        </Button>
        <Button
          small
          action={`${key}-drop`}
          disabled={!units}
          title="A plain transfer to the account's drop address, collected right away. No attester sees it."
          onClick={() =>
            run(`${key}-drop`, 'Sent to the drop address and credited with no attester', () =>
              sandbox.payDrop('customer', account.id, units!, token),
            )
          }
        >
          Send with no attester
        </Button>
        <Button
          small
          action={`${key}-direct`}
          disabled={!units}
          title="A call to the contract. Credited in the same transaction, no attester involved."
          onClick={() =>
            run(`${key}-direct`, 'Deposited and credited at once', async () => {
              const sent = await sandbox.queue('customer', () =>
                sandbox.as('customer').deposit(account.id, token, units!),
              );
              return sent.hash;
            })
          }
        >
          Deposit through the contract
        </Button>
        {role && (
          <Button
            small
            action={`${key}-withdraw`}
            disabled={!units || units > balance}
            onClick={() =>
              run(`${key}-withdraw`, 'Withdrawn to the owner’s wallet', async () => {
                const sent = await sandbox.queue(role, () =>
                  sandbox.as(role).withdraw(account.id, token, account.owner, units!),
                );
                return sent.hash;
              })
            }
          >
            Withdraw to owner
          </Button>
        )}
        {role && target && (
          <span className="inline">
            <Button
              small
              action={`${key}-move`}
              disabled={!units || units > balance}
              onClick={() =>
                run(`${key}-move`, 'Moved inside the contract', async () => {
                  const sent = await sandbox.queue(role, () =>
                    sandbox.as(role).transfer(account.id, target.id, token, units!),
                  );
                  return sent.hash;
                })
              }
            >
              Move to
            </Button>
            <select
              value={target.id.toString()}
              onChange={(e) => setTo(e.target.value)}
              aria-label="Destination account"
            >
              {others.map((a) => (
                <option key={a.id.toString()} value={a.id.toString()}>
                  {a.id === 0n ? 'house account' : `account ${a.id}`}
                </option>
              ))}
            </select>
          </span>
        )}
      </div>
      {role && !house && <RuleEditor sandbox={sandbox} snap={snap} account={account} role={role} />}
    </Panel>
  );
}

/** What the account does with money the moment it comes in. */
function RuleEditor({ sandbox, snap, account, role }: ViewProps & { account: Row; role: Role }) {
  const { run } = useActions();
  const others = snap.accounts.filter((a) => a.id !== account.id && a.id !== 0n);
  const [percent, setPercent] = useState('20');
  const [to, setTo] = useState('');
  const [forward, setForward] = useState(false);
  const target =
    others.find((a) => a.id.toString() === to) ??
    others.find((a) => sandbox.roleOf(a.owner) === 'partner') ??
    others[0];
  const share = Number(percent);
  const shareOk =
    percent.trim() === '' ||
    (Number.isFinite(share) && share > 0 && share <= 100 && Math.round(share * 100) === share * 100);
  const wantsShare = percent.trim() !== '' && target !== undefined;
  const key = `rule-${account.id}`;
  const { rule } = account;
  return (
    <details className="income" open={rule !== undefined}>
      <summary>
        <span className="eyebrow">When money comes in</span>
        {rule ? <Chip tone="info">rule on</Chip> : <Chip tone="mute">kept in the account · set a rule</Chip>}
      </summary>
      {rule && (
        <ul className="income-now">
          {rule.shares.map((s) => (
            <li key={s.to.toString()}>
              <strong>{s.bps / 100}%</strong> goes to account {s.to.toString()}
            </li>
          ))}
          <li>
            the rest{' '}
            {rule.forward
              ? `is sent out to ${who(sandbox, rule.forward)}’s wallet ${short(rule.forward, 4, 4)}`
              : 'stays here'}
          </li>
        </ul>
      )}
      <div className="income-form">
        <label className="inline">
          <input
            className="narrow"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
            inputMode="decimal"
            aria-label="Share in percent"
            aria-invalid={!shareOk}
          />
          <span>% to</span>
          <select
            value={target?.id.toString() ?? ''}
            onChange={(e) => setTo(e.target.value)}
            aria-label="Account that gets the share"
          >
            {others.map((a) => (
              <option key={a.id.toString()} value={a.id.toString()}>
                account {a.id.toString()} ({who(sandbox, a.owner)})
              </option>
            ))}
          </select>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={forward} onChange={(e) => setForward(e.target.checked)} />
          <span>send the rest out to the owner’s wallet at once</span>
        </label>
        <div className="actions">
          <Button
            small
            action={`${key}-set`}
            disabled={!shareOk || (!wantsShare && !forward)}
            onClick={() =>
              run(`${key}-set`, 'Rule set', async () => {
                const sent = await sandbox.queue(role, () =>
                  sandbox.as(role).setRule(account.id, {
                    shares: wantsShare ? [{ to: target!.id, percent: share }] : [],
                    forward: forward ? account.owner : undefined,
                  }),
                );
                return sent.hash;
              })
            }
          >
            Set rule
          </Button>
          {rule && (
            <Button
              small
              kind="ghost"
              action={`${key}-clear`}
              onClick={() =>
                run(`${key}-clear`, 'Rule cleared', async () => {
                  const sent = await sandbox.queue(role, () => sandbox.as(role).clearRule(account.id));
                  return sent.hash;
                })
              }
            >
              Clear rule
            </Button>
          )}
        </div>
      </div>
      <p className="hint">
        A rule applies to income only: deposits, settled invoices and subscription charges, in whatever token
        they come. A share that arrives by another account’s rule is never passed on again.
      </p>
    </details>
  );
}
