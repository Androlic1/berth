import { useCallback, useEffect, useState } from 'react';
import { StrKey } from '@stellar/stellar-sdk';
import { audit, type AuditReport } from '@berth/attester';
import { Berth, invoiceLabel, isInvoiceId, type Config } from '@berth/sdk';
import { NETWORK, Sandbox, XLM } from '../sandbox';
import { REFERENCE_CONTRACT } from '../reference';
import { Chip, Copy, explain, money, short, tokenName, tokenNote, useTokenNames } from '../ui';
import { PublicShell } from './PublicPay';

interface Result {
  report: AuditReport;
  config: Config;
  attesters: string[];
  paused: boolean;
  accounts: bigint;
  admin: string;
  at: number;
}

const target = (id: bigint | undefined) =>
  id === undefined || id === 0n
    ? 'house account'
    : isInvoiceId(id)
      ? `invoice ${invoiceLabel(id)}`
      : `account ${id}`;

/**
 * The audit of any Berth deployment, run in the visitor's browser. Paste a
 * contract id, get a verdict. It needs no key and asks no server of ours:
 * the only thing it talks to is the public RPC.
 */
export function PublicAudit({ contract }: { contract: string }) {
  const [input, setInput] = useState(contract);
  const valid = StrKey.isValidContract(contract);
  const [result, setResult] = useState<Result | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    if (!valid) return;
    setBusy(true);
    setProblem(null);
    try {
      const berth = new Berth({ contractId: contract, network: NETWORK });
      // XLM always. A sandbox made in this browser also knows its own test
      // USDC. Every other token the contract was paid in is found by the
      // audit itself, from the deposits.
      const own = Sandbox.load();
      const tokens = own?.contractId === contract ? own.tokens : [XLM];
      const [report, config, attesters, paused, accounts, admin] = await Promise.all([
        audit({ berth, tokens }),
        berth.config(),
        berth.attesters(),
        berth.paused(),
        berth.accountCount(),
        berth.admin(),
      ]);
      setResult({ report, config, attesters, paused, accounts, admin, at: Date.now() });
    } catch (error) {
      setResult(null);
      setProblem(explain(error));
    } finally {
      setBusy(false);
    }
  }, [contract, valid]);

  useEffect(() => {
    setInput(contract);
    setResult(null);
    void check();
  }, [contract, check]);

  const go = (id: string) => {
    location.hash = `/audit/${id.trim()}`;
  };
  const report = result?.report;
  useTokenNames(report?.books.map((b) => b.token) ?? []);
  const notes = (report?.books ?? []).filter((b) => tokenNote(b.token) !== undefined);
  const count = (verdict: string) => report?.deposits.filter((d) => d.verdict === verdict).length ?? 0;

  return (
    <PublicShell>
      <div className="pub-card pub-wide">
        <span className="eyebrow">Public audit</span>
        <h1>Check any Berth contract against the ledger</h1>
        <p className="lead">
          This does not ask the contract whether it is honest. It reads every transfer the token recorded,
          works out what each deposit should have become, and compares that with what the contract did.
        </p>
        <form
          className="pub-form"
          onSubmit={(e) => {
            e.preventDefault();
            go(input);
          }}
        >
          <input
            className="mono"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="C… contract id on testnet"
            aria-label="Contract id"
            spellCheck={false}
          />
          <button className="btn btn-primary" type="submit" disabled={!StrKey.isValidContract(input.trim())}>
            Audit
          </button>
          {contract !== REFERENCE_CONTRACT && (
            <button className="btn btn-plain" type="button" onClick={() => go(REFERENCE_CONTRACT)}>
              Use the reference deployment
            </button>
          )}
        </form>
        {!valid && contract !== '' && <p className="error">That is not a contract id.</p>}
        {busy && !result && (
          <div className="loading">Reading the ledger since this contract was deployed…</div>
        )}
        {problem && (
          <p className="error">
            Could not audit this contract: {problem} It may not be a Berth contract, or not on testnet.
          </p>
        )}

        {result && report && (
          <>
            <div className={report.ok ? 'verdict verdict-ok' : 'verdict verdict-bad'}>
              <span className="verdict-mark" aria-hidden>
                {report.ok ? '✓' : '!'}
              </span>
              <div>
                <strong>{report.ok ? 'Nothing contradicts the ledger' : 'The audit found a problem'}</strong>
                <span>
                  ledgers {report.fromLedger.toLocaleString('en-US')} to{' '}
                  {report.toLedger.toLocaleString('en-US')}, checked{' '}
                  {new Date(result.at).toLocaleTimeString()}
                </span>
              </div>
              <button
                className="btn btn-plain btn-small"
                type="button"
                disabled={busy}
                onClick={() => void check()}
              >
                {busy ? 'Checking…' : 'Check again'}
              </button>
            </div>
            {report.problems.map((p) => (
              <p key={p} className="error">
                {p}
              </p>
            ))}

            <div className="stat-grid">
              {report.books.map((b) => (
                <div key={b.token} className="stat">
                  <small>holds / owes, {tokenName(b.token)}</small>
                  <strong className="mono">
                    {money(b.held, b.token)} / {money(b.owed, b.token)}
                  </strong>
                  <span>{b.held >= b.owed ? 'every balance is backed' : 'NOT BACKED'}</span>
                </div>
              ))}
              <div className="stat">
                <small>deposits from outside</small>
                <strong className="mono">{report.deposits.length}</strong>
                <span>
                  {count('credited')} credited as paid, {count('pending') + count('unreported')} waiting,{' '}
                  {count('rejected')} refused, {count('MISMATCH')} wrong
                </span>
              </div>
              <div className="stat">
                <small>credits without a deposit</small>
                <strong className="mono">{report.unexplained.length}</strong>
                <span>
                  receipts the ledger does not explain
                  {report.beyond.length > 0
                    ? `; ${report.beyond.length} more are for deposits older than the events the RPC keeps, ${report.beyond.filter((one) => one.archive === 'matches').length} of them found in the ledger’s archive and matching`
                    : ''}
                </span>
              </div>
              <div className="stat">
                <small>who confirms deposits</small>
                <strong className="mono">
                  {result.config.threshold} of {result.attesters.length}
                </strong>
                <span>
                  attesters must agree
                  {result.config.maturity_ledgers > 0
                    ? `, then a ${result.config.maturity_ledgers}-ledger challenge window`
                    : ''}
                </span>
              </div>
              <div className="stat">
                <small>accounts</small>
                <strong className="mono">{result.accounts.toString()}</strong>
                <span>
                  fee {result.config.fee_bps / 100}% on settled invoices
                  {result.paused ? ' · PAUSED' : ''}
                </span>
              </div>
            </div>

            {notes.map((b) => (
              <p key={b.token} className="hint">
                {tokenNote(b.token)}
              </p>
            ))}

            <h2 className="pub-h2">Deposits, newest first</h2>
            {report.deposits.length === 0 && (
              <p className="empty">No deposit in the ledgers the RPC keeps.</p>
            )}
            <div className="table-wrap">
              <table className="table audit-deposits">
                <tbody>
                  {[...report.deposits]
                    .reverse()
                    .slice(0, 100)
                    .map((d) => (
                      <tr key={`${d.deposit.event.txHash}-${d.deposit.event.eventIndex}`}>
                        <td className="mono">{d.deposit.event.ledger.toLocaleString('en-US')}</td>
                        <td>
                          <a
                            className="mono link"
                            href={NETWORK.explorerTx(d.deposit.event.txHash)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {d.deposit.event.txHash.slice(0, 10)}↗
                          </a>
                        </td>
                        <td className="mono num">{money(d.deposit.amount, d.deposit.token)}</td>
                        <td>{target(d.deposit.id)}</td>
                        <td>
                          <Chip
                            tone={
                              d.verdict === 'credited'
                                ? 'ok'
                                : d.verdict === 'MISMATCH' || d.verdict === 'rejected'
                                  ? 'bad'
                                  : 'wait'
                            }
                          >
                            {d.verdict === 'credited' ? 'credited as paid' : d.verdict}
                          </Chip>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <p className="hint">
              Contract <span className="mono">{short(contract, 6, 6)}</span> <Copy text={contract} />,
              operator <span className="mono">{short(result.admin, 4, 4)}</span>. The same check from a
              terminal: <code>berth audit --contract {contract}</code>. Share this page:{' '}
              <Copy text={location.href} label="copy link" />
            </p>
          </>
        )}
      </div>
    </PublicShell>
  );
}
