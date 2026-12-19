import { useState } from 'react';
import type { ViewProps } from '../App';
import { ROLES, ROLE_LABEL } from '../sandbox';
import { Button, Copy, Field, Panel, money, short, tokenNote, useActions } from '../ui';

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
