import { useState } from 'react';
import { AttestOutcome, BerthError, ReceiptStatus, toEventRef, type EventRef } from '@berth/sdk';
import type { ViewProps } from '../App';
import { ROLE_LABEL, XLM } from '../sandbox';
import { Button, Chip, Panel, Tx, money, useActions } from '../ui';
import { target } from './Feed';
import { markTour } from './Tour';

const WINDOWS = [
  { ledgers: 0, label: 'none, credit at once' },
  { ledgers: 6, label: '6 ledgers, about 30 seconds' },
  { ledgers: 24, label: '24 ledgers, about 2 minutes' },
];

const VERDICT = {
  credited: { tone: 'ok', text: 'credited as paid' },
  pending: { tone: 'wait', text: 'in challenge window' },
  unreported: { tone: 'wait', text: 'not reported yet' },
  rejected: { tone: 'bad', text: 'rejected by operator' },
  MISMATCH: { tone: 'bad', text: 'credited differently' },
} as const;

/** An attester's log line with amounts and ids a person can read. */
function readable(line: string): string {
  const match = /^(\S+)\s+(\d+) of (\S+) for id (\d+|none) \((\w+)\)(.*)$/.exec(line);
  if (!match) return line;
  const [, verb, units, token, id, tx, rest] = match;
  const where = id === 'none' ? 'the house account' : target(BigInt(id!));
  return `${verb!.toLowerCase()} ${money(BigInt(units!), token!)} for ${where}, tx ${tx}${rest}`;
}

export function Attesters({ sandbox, snap }: ViewProps) {
  const { run } = useActions();
  const [, bump] = useState(0);
  const [forged, setForged] = useState<string | null>(null);
  // A false claim names a transaction that does not exist, so it has no row
  // among the deposits below; while it waits it is rejected from here.
  const [waiting, setWaiting] = useState<EventRef | null>(() => sandbox.forgedWaiting()[0] ?? null);
  const threshold = snap.config.threshold;
  const admin =
    <T,>(work: () => Promise<{ hash: string } & T>) =>
    async () =>
      (await sandbox.queue('admin', work)).hash;

  const forge = () =>
    run('forge', 'The false report was sent', async () => {
      const lie = 'Attester A reported 1,000 XLM for account 1 that never arrived.';
      try {
        // What the contract itself answered decides the message. Comparing
        // balances would mistake an honest payment landing meanwhile for the
        // false one.
        const { hash, outcome } = await sandbox.forge('attesterA', 1n);
        markTour('cheat');
        setWaiting(sandbox.forgedWaiting()[0] ?? null);
        setForged(
          outcome === AttestOutcome.Recorded
            ? `${lie} The contract recorded one approval of the ${threshold} it needs and credited nothing.`
            : outcome === AttestOutcome.Pending
              ? `${lie} With a threshold of 1 the contract takes one attester's word, so the claim now waits in the challenge window. Reject it here before it is credited.`
              : `${lie} With a threshold of 1 and no challenge window the contract takes one attester's word, and it held spare XLM nobody was owed, so the claim was credited. This is why a real deployment asks more than one attester.`,
        );
        return hash;
      } catch (error) {
        if (error instanceof BerthError && error.errorName === 'NotBacked') {
          markTour('cheat');
          setForged(
            `${lie} The contract refused: it does not hold 1,000 XLM beyond what it already owes, so there is nothing to credit.`,
          );
          return;
        }
        throw error;
      }
    });

  return (
    <div className="stack">
      <Panel title="Why attesters exist">
        <p className="prose">
          When someone pays a deposit address, the token contract moves the money to Berth and writes the id
          into its event. Berth itself is never called, so it cannot see the payment. An attester reads the
          event from the ledger and reports it. The contract credits a report only when enough attesters agree
          on exactly the same facts and only up to what it really holds, so attesters can delay a credit but
          cannot create money.
        </p>
      </Panel>

      <div className="grid-2">
        {(['attesterA', 'attesterB'] as const).map((who) => {
          const on = sandbox.auto[who];
          const log = sandbox.attesterLog.filter((entry) => entry.who === who).slice(0, 4);
          return (
            <Panel
              key={who}
              title={ROLE_LABEL[who]}
              aside={
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) => {
                      sandbox.setAuto(who, e.target.checked);
                      bump((n) => n + 1);
                    }}
                  />
                  <span>{on ? 'watching the ledger' : 'switched off'}</span>
                </label>
              }
            >
              <div className="actions">
                <Button
                  small
                  action={`round-${who}`}
                  onClick={() =>
                    run(`round-${who}`, `${ROLE_LABEL[who]} read the ledger`, async () => {
                      await sandbox.attest(who, true);
                      bump((n) => n + 1);
                    })
                  }
                >
                  Report now
                </Button>
              </div>
              <ul className="log">
                {log.length === 0 && <li className="empty">Nothing reported yet.</li>}
                {log.map((entry) => (
                  <li key={`${entry.at}-${entry.line}`}>
                    <time>{new Date(entry.at).toLocaleTimeString('en-GB')}</time> {readable(entry.line)}
                  </li>
                ))}
              </ul>
            </Panel>
          );
        })}
      </div>

      <div className="grid-2">
        <Panel title="Rules" aside={<span className="who">as the operator</span>}>
          <div className="rule">
            <span>Attesters that must agree</span>
            <div className="segmented">
              {[1, 2].map((n) => (
                <Button
                  key={n}
                  small
                  kind={threshold === n ? 'primary' : 'plain'}
                  action={`threshold-${n}`}
                  disabled={threshold === n}
                  onClick={() =>
                    run(
                      `threshold-${n}`,
                      `${n} of 2 attesters must now agree`,
                      admin(() => sandbox.as('admin').setAttesters(snap.attesters, n)),
                    )
                  }
                >
                  {n} of 2
                </Button>
              ))}
            </div>
          </div>
          <div className="rule">
            <span>Challenge window before a credit can be spent</span>
            <select
              value={snap.config.maturity_ledgers}
              onChange={(e) =>
                void run('window', 'Challenge window changed', () =>
                  sandbox.configure({ maturity_ledgers: Number(e.target.value) }),
                )
              }
            >
              {WINDOWS.map((w) => (
                <option key={w.ledgers} value={w.ledgers}>
                  {w.label}
                </option>
              ))}
            </select>
          </div>
          <p className="hint">
            During the window anyone can compare the pending credit with the ledger, and the operator can
            reject it. Switch one attester off and require two to watch a deposit wait.
          </p>
        </Panel>

        <Panel title="Try to cheat">
          <p className="prose">
            Make attester A report a deposit of 1,000 XLM to account 1 that never happened.
          </p>
          <Button kind="danger" action="forge" onClick={forge}>
            Send the false report
          </Button>
          {forged && <p className="notice">{forged}</p>}
          {waiting && !forged && (
            <p className="notice">A false claim made earlier still waits in the challenge window.</p>
          )}
          {waiting && (
            <Button
              small
              kind="danger"
              action="rej-forged"
              onClick={() =>
                run('rej-forged', 'The false claim was rejected', async () => {
                  try {
                    const hash = await admin(() => sandbox.as('admin').reject(waiting))();
                    // Rejected for certain: take the button away together with saying so.
                    sandbox.forgedDone(waiting);
                    setWaiting(sandbox.forgedWaiting()[0] ?? null);
                    setForged('The false claim was rejected in its challenge window. Nothing was credited.');
                    return hash;
                  } catch (error) {
                    // The window may have passed meanwhile; then there is nothing left to reject.
                    if (!(error instanceof BerthError) || !/^Receipt/.test(error.errorName)) throw error;
                    const gone = 'The claim no longer waits: its challenge window has passed.';
                    setForged(gone);
                    throw new Error(gone);
                  } finally {
                    const still = await sandbox.berth.receipt(waiting).catch(() => 'unread' as const);
                    if (
                      still === undefined ||
                      (still !== 'unread' && still.status !== ReceiptStatus.Pending)
                    ) {
                      sandbox.forgedDone(waiting);
                      setWaiting(sandbox.forgedWaiting()[0] ?? null);
                    }
                  }
                })
              }
            >
              Reject the false claim
            </Button>
          )}
        </Panel>
      </div>

      <Panel
        title="Deposits on the ledger"
        aside={
          <span className="who">
            ledgers {snap.report.fromLedger.toLocaleString('en-US')} to{' '}
            {snap.report.toLedger.toLocaleString('en-US')}
          </span>
        }
      >
        {snap.report.deposits.length + snap.report.direct.length === 0 && (
          <p className="empty">No deposits yet.</p>
        )}
        <div className="table-wrap">
          <table>
            <tbody>
              {[...snap.report.deposits].reverse().map((d) => {
                const v = VERDICT[d.verdict];
                const event = toEventRef(d.deposit.event);
                const key = d.deposit.event.txHash.slice(0, 10);
                return (
                  <tr key={d.claimHash}>
                    <td>
                      <Tx hash={d.deposit.event.txHash} />
                    </td>
                    <td className="mono num">{money(d.deposit.amount, d.deposit.token)}</td>
                    <td>{d.deposit.id === undefined ? 'no id, house account' : target(d.deposit.id)}</td>
                    <td>
                      <Chip tone={v.tone}>{v.text}</Chip>
                    </td>
                    <td>
                      <div className="row-actions">
                        {d.verdict === 'pending' && (
                          <>
                            <Button
                              small
                              action={`fin-${key}`}
                              title="Anyone may do this once the window has passed"
                              onClick={() =>
                                run(
                                  `fin-${key}`,
                                  'Credited',
                                  async () =>
                                    (
                                      await sandbox.queue('customer', () =>
                                        sandbox.as('customer').finalize(event),
                                      )
                                    ).hash,
                                )
                              }
                            >
                              Finalize
                            </Button>
                            <Button
                              small
                              kind="danger"
                              action={`rej-${key}`}
                              onClick={() =>
                                run(
                                  `rej-${key}`,
                                  'Claim rejected',
                                  admin(() => sandbox.as('admin').reject(event)),
                                )
                              }
                            >
                              Reject
                            </Button>
                          </>
                        )}
                        {d.verdict === 'rejected' && (
                          <Button
                            small
                            action={`re-${key}`}
                            onClick={() =>
                              run(`re-${key}`, 'Reinstated, attesters will report it again', async () => {
                                const hash = (
                                  await sandbox.queue('admin', () =>
                                    sandbox.as('admin').reinstate(d.claimHash),
                                  )
                                ).hash;
                                for (const who of ['attesterA', 'attesterB'] as const) {
                                  if (sandbox.auto[who]) void sandbox.attest(who, true);
                                }
                                return hash;
                              })
                            }
                          >
                            Reinstate
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {[...snap.report.direct].reverse().map((d) => (
                <tr key={`${d.event.txHash}-${d.event.eventIndex}`}>
                  <td>
                    <Tx hash={d.event.txHash} />
                  </td>
                  <td className="mono num">{money(d.amount, d.token)}</td>
                  <td>{d.from?.startsWith('C') ? 'through a drop address' : 'through the contract'}</td>
                  <td>
                    <Chip tone={d.from?.startsWith('C') ? 'ok' : 'mute'}>
                      {d.from?.startsWith('C')
                        ? 'credited with no attester'
                        : 'credited in the same transaction'}
                    </Chip>
                  </td>
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
