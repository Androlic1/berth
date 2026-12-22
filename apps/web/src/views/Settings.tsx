import { useState } from 'react';
import type { ViewProps } from '../App';
import { GUARDIAN_DELAY, ROLES, ROLE_LABEL } from '../sandbox';
import { Button, Chip, Copy, Field, Panel, money, short, tokenNote, useActions } from '../ui';

export function Settings({ sandbox, snap, onReset }: ViewProps & { onReset: () => void }) {
  const { run } = useActions();
  const [fee, setFee] = useState((Number(snap.config.fee_bps) / 100).toString());
  const bps = Math.round(Number(fee) * 100);
  const feeOk = Number.isFinite(bps) && bps >= 0 && bps <= 500;
  const admin = (work: () => Promise<{ hash: string }>) => async () =>
    (await sandbox.queue('admin', work)).hash;
  const cli = `export BERTH_CONTRACT=${sandbox.contractId}\nnpx berth info\nnpx berth deposits\nnpx berth audit`;

  return (
    <div className="stack">
      <div className="grid-2">
        <Panel title="Fee on settled invoices" aside={<span className="who">as the operator</span>}>
          <div className="form-row">
            <Field
              label="Percent, at most 5"
              hint="Taken when an invoice settles and credited to the house account."
            >
              <input
                value={fee}
                onChange={(e) => setFee(e.target.value)}
                inputMode="decimal"
                aria-invalid={!feeOk}
              />
            </Field>
          </div>
          <Button
            action="fee"
            disabled={!feeOk || bps === Number(snap.config.fee_bps)}
            onClick={() => run('fee', 'Fee changed', () => sandbox.configure({ fee_bps: bps }))}
          >
            Save fee
          </Button>
        </Panel>

        <Panel title="Emergency stop" aside={<span className="who">as the operator</span>}>
          <p className="prose">
            Pausing stops every balance change: credits, withdrawals, transfers and invoices. Deposits that
            arrive meanwhile stay on the ledger and are credited after resuming. Reading is never blocked.
          </p>
          {snap.paused ? (
            <Button
              kind="primary"
              action="pause"
              onClick={() =>
                run(
                  'pause',
                  'Resumed',
                  admin(() => sandbox.as('admin').setPaused(false)),
                )
              }
            >
              Resume the contract
            </Button>
          ) : (
            <Button
              kind="danger"
              action="pause"
              onClick={() =>
                run(
                  'pause',
                  'Paused',
                  admin(() => sandbox.as('admin').setPaused(true)),
                )
              }
            >
              Pause the contract
            </Button>
          )}
        </Panel>
      </div>

      <Guardian sandbox={sandbox} snap={snap} />

      <Panel title="Who can open accounts" aside={<span className="who">as the operator</span>}>
        <div className="rule">
          <span>
            {snap.config.open_registration
              ? 'Anyone can open an account for themselves.'
              : 'Only the operator opens accounts.'}
          </span>
          <Button
            small
            action="registration"
            onClick={() =>
              run('registration', 'Registration rule changed', () =>
                sandbox.configure({ open_registration: !snap.config.open_registration }),
              )
            }
          >
            {snap.config.open_registration ? 'Restrict to the operator' : 'Open to everyone'}
          </Button>
        </div>
      </Panel>

      <Panel title="Keys of this sandbox">
        <p className="hint">
          Created in this browser and kept in its local storage. They hold test XLM and the sandbox’s own test
          USDC only. Each one is an ordinary Stellar account you can look up in an explorer.
        </p>
        <div className="table-wrap">
          <table>
            <tbody>
              {ROLES.map((role) => (
                <tr key={role}>
                  <td>{ROLE_LABEL[role]}</td>
                  <td>
                    <a
                      className="mono link"
                      href={`https://stellar.expert/explorer/testnet/account/${sandbox.address(role)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {sandbox.address(role)}
                    </a>
                  </td>
                  <td className="mono num">
                    {sandbox.tokens
                      .filter((token) => snap.wallets[role][token] !== undefined)
                      .map((token) => (
                        <div key={token}>{money(snap.wallets[role][token]!, token)}</div>
                      ))}
                  </td>
                </tr>
              ))}
              <tr>
                <td>Issuer of the test USDC</td>
                <td>
                  <a
                    className="mono link"
                    href={`https://stellar.expert/explorer/testnet/account/${sandbox.usdcAsset.issuer}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {sandbox.usdcAsset.issuer}
                  </a>
                </td>
                <td className="num">issues, holds none</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Test USDC">
        <p className="hint">
          {tokenNote(sandbox.usdc)} It is a classic asset with the code USDC, issued by a key of this sandbox,
          so that invoices can be made in a stable asset. The operator, merchant, customer and partner wallets
          have a trustline to it; the attesters do not need one.
        </p>
        <div className="table-wrap">
          <table>
            <tbody>
              <tr>
                <td>Token contract</td>
                <td>
                  <a
                    className="mono link"
                    href={`https://stellar.expert/explorer/testnet/contract/${sandbox.usdc}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {sandbox.usdc}
                  </a>
                </td>
                <td>
                  <Copy text={sandbox.usdc} />
                </td>
              </tr>
              <tr>
                <td>Asset</td>
                <td className="mono">USDC:{short(sandbox.usdcAsset.issuer, 6, 6)}</td>
                <td>
                  <Copy text={`USDC:${sandbox.usdcAsset.issuer}`} />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="The same deployment from a terminal">
        <p className="hint">Everything this page does is also a command. Reading needs no key.</p>
        <code className="command">{cli}</code>
        <Copy text={cli} label="copy commands" />
      </Panel>

      <Panel title="Start over">
        <p className="prose">
          Forget this sandbox and its keys, then build a new one. The old contract stays on testnet, unused.
        </p>
        <Button
          kind="danger"
          onClick={() => {
            if (confirm('Forget this sandbox and its keys?')) onReset();
          }}
        >
          Reset the sandbox
        </Button>
      </Panel>
    </div>
  );
}

/**
 * The guardian key: a second key of a kind a quantum computer is not known
 * to break, which the ledger itself verifies since Protocol 30.
 */
function Guardian({ sandbox, snap }: ViewProps) {
  const { run } = useActions();
  const [refusal, setRefusal] = useState<string | null>(null);
  const { guardian, recovery } = snap;
  const left = recovery ? recovery.readyLedger - snap.ledger : 0;
  if (!snap.guardianKnown) {
    return (
      <Panel title="Guardian key">
        <p className="hint">
          This sandbox was made before guardian keys existed. Reset it below to get a contract that has them.
        </p>
      </Panel>
    );
  }
  return (
    <Panel
      title="Guardian key, post-quantum"
      aside={<Chip tone={guardian ? 'ok' : 'mute'}>{guardian ? 'set' : 'not set'}</Chip>}
    >
      <p className="prose">
        A second key over the contract, of the ML-DSA-65 kind that the ledger verifies since Protocol 30.
        While it is set, the code changes only with the operator’s signature and the guardian’s together, and
        the guardian alone can put a new operator in after a delay. It needs no account: it signs a short
        message that anyone can send, so it can live on a machine that is never online.
      </p>
      {!guardian ? (
        <Button
          kind="primary"
          action="guardian-set"
          lock="guardian"
          onClick={() => run('guardian-set', 'Guardian key set', () => sandbox.setGuardian(), 'guardian')}
        >
          Set a guardian key
        </Button>
      ) : (
        <>
          <div className="rule">
            <span>
              Key <span className="mono">{guardian.keyHash.slice(0, 16)}…</span>, a recovery waits{' '}
              {guardian.delayLedgers} ledgers, signatures used so far: {guardian.nonce}
            </span>
          </div>
          {!sandbox.holdsGuardian(guardian.keyHash) && (
            <p className="hint">This browser does not hold that key, so it can only watch.</p>
          )}
          <div className="rule">
            <span>
              <strong>A thief has the operator’s key</strong> and tries to put other code in.
              {refusal && (
                <small className="guardian-refusal" data-testid="guardian-refusal">
                  {refusal}
                </small>
              )}
            </span>
            <Button
              small
              kind="danger"
              action="guardian-takeover"
              lock="guardian"
              onClick={() =>
                run(
                  'guardian-takeover',
                  'The contract refused: its code is unchanged',
                  async () => {
                    setRefusal(await sandbox.takeover());
                    return '';
                  },
                  'guardian',
                )
              }
            >
              Try it with the operator key alone
            </Button>
          </div>
          <div className="rule">
            <span>
              <strong>The owner replaces the code</strong> with both signatures, which is the only way that
              works.
            </span>
            <Button
              small
              action="guardian-upgrade"
              lock="guardian"
              disabled={!sandbox.holdsGuardian(guardian.keyHash)}
              onClick={() =>
                run(
                  'guardian-upgrade',
                  'Code replaced, signed by the operator and the guardian',
                  () => sandbox.upgradeWithGuardian(),
                  'guardian',
                )
              }
            >
              Upgrade with both keys
            </Button>
          </div>
          <div className="rule">
            <span>
              <strong>The operator’s key is lost or stolen.</strong>{' '}
              {recovery
                ? left > 0
                  ? `The guardian has named an operator; it takes over in ${left} ledger${left === 1 ? '' : 's'} (about ${left * 5} seconds).`
                  : 'The delay has passed: anyone can finish the recovery now.'
                : `The guardian names an operator, a bystander sends it, and after ${GUARDIAN_DELAY} ledgers anyone can finish it. The sandbox names the operator it already has, so the page keeps working.`}
            </span>
            {recovery ? (
              <Button
                small
                kind="primary"
                action="guardian-finish"
                lock="guardian"
                disabled={left > 0}
                onClick={() =>
                  run('guardian-finish', 'Recovery finished', () => sandbox.finishRecovery(), 'guardian')
                }
              >
                Finish the recovery
              </Button>
            ) : (
              <Button
                small
                action="guardian-recover"
                lock="guardian"
                disabled={!sandbox.holdsGuardian(guardian.keyHash)}
                onClick={() =>
                  run(
                    'guardian-recover',
                    'Recovery started on the guardian’s signature',
                    () => sandbox.startRecovery(),
                    'guardian',
                  )
                }
              >
                Start a recovery
              </Button>
            )}
          </div>
          <div className="rule">
            <span>Taking the guardian away needs its own signature beside the operator’s.</span>
            <Button
              small
              action="guardian-remove"
              lock="guardian"
              disabled={!sandbox.holdsGuardian(guardian.keyHash)}
              onClick={() =>
                run('guardian-remove', 'Guardian key removed', () => sandbox.removeGuardian(), 'guardian')
              }
            >
              Remove the guardian key
            </Button>
          </div>
        </>
      )}
    </Panel>
  );
}
