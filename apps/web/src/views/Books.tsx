import { InvoiceStatus } from '@berth/sdk';
import type { ViewProps } from '../App';
import { Chip, Panel, xlm } from '../ui';

export function Books({ snap }: ViewProps) {
  const { report } = snap;
  const book = report.books[0]!;
  const accounts = snap.accounts.reduce((sum, a) => sum + a.balance, 0n);
  const escrow = snap.invoices.reduce((sum, i) => sum + i.escrow, 0n);
  const pending = report.deposits
    .filter((d) => d.verdict === 'pending')
    .reduce((sum, d) => sum + d.deposit.amount, 0n);
  const explained = accounts + escrow + pending;
  const count = (verdict: string) => report.deposits.filter((d) => d.verdict === verdict).length;
  const openInvoices = snap.invoices.filter((i) => i.status === InvoiceStatus.Open).length;
  const scale = book.held > 0n ? book.held : 1n;
  const share = (part: bigint) => `${Math.max(0, Math.min(100, Number((part * 1000n) / scale) / 10))}%`;

  const checks = [
    {
      ok: count('MISMATCH') === 0,
      title: 'Every deposit got the credit the ledger says it should',
      detail: `${report.deposits.length} deposits from outside: ${count('credited')} credited as paid, ${count('pending')} in the challenge window, ${count('unreported')} not reported yet, ${count('rejected')} rejected, ${count('MISMATCH')} credited differently.`,
    },
    {
      ok: report.unexplained.length === 0,
      title: 'Nothing was credited that the ledger does not show',
      detail: `${report.unexplained.length} accepted receipts without a matching deposit.`,
    },
    {
      ok: book.held >= book.owed,
      title: 'The contract holds at least what it owes',
      detail: `It holds ${xlm(book.held)} and owes ${xlm(book.owed)}.`,
    },
  ];

  return (
    <div className="stack">
      <Panel
        title="The audit"
        aside={
          report.ok ? (
            <Chip tone="ok">nothing contradicts the ledger</Chip>
          ) : (
            <Chip tone="bad">problem found</Chip>
          )
        }
      >
        <p className="prose">
          This page does not ask the contract whether it is honest. It reads the token’s transfer events from
          the ledger, works out what each deposit should have become, and compares that with what the contract
          did. It needs no key, and anyone can run the same check with <code>berth audit</code>.
        </p>
        <ul className="checks">
          {checks.map((check) => (
            <li key={check.title} className={check.ok ? 'check check-ok' : 'check check-bad'}>
              <span className="check-mark" aria-hidden>
                {check.ok ? '✓' : '!'}
              </span>
              <span>
                <strong>{check.title}</strong>
                <small>{check.detail}</small>
              </span>
            </li>
          ))}
        </ul>
        {report.problems.map((problem) => (
          <p key={problem} className="error">
            {problem}
          </p>
        ))}
      </Panel>

      <Panel title="What the contract holds, and whose it is">
        <div className="bar" role="img" aria-label="Composition of the contract's holdings">
          <span className="bar-accounts" style={{ width: share(accounts) }} />
          <span className="bar-escrow" style={{ width: share(escrow) }} />
          <span className="bar-pending" style={{ width: share(pending) }} />
          <span className="bar-surplus" style={{ width: share(book.surplus) }} />
        </div>
        <div className="table-wrap">
          <table className="ledger">
            <tbody>
              <tr>
                <td>
                  <i className="dot bar-accounts" /> Account balances
                </td>
                <td className="mono num">{xlm(accounts)}</td>
                <td>{snap.accounts.length} accounts, including the house account</td>
              </tr>
              <tr>
                <td>
                  <i className="dot bar-escrow" /> Held by invoices
                </td>
                <td className="mono num">{xlm(escrow)}</td>
                <td>part payments, overpayments and late payments; {openInvoices} open</td>
              </tr>
              <tr>
                <td>
                  <i className="dot bar-pending" /> Waiting in the challenge window
                </td>
                <td className="mono num">{xlm(pending)}</td>
                <td>accepted, not spendable yet</td>
              </tr>
              <tr className="total">
                <td>Owed, added up here</td>
                <td className="mono num">{xlm(explained)}</td>
                <td>
                  {explained === book.owed ? (
                    <Chip tone="ok">equals what the contract reports</Chip>
                  ) : (
                    <Chip tone="wait">contract reports {xlm(book.owed)}, a moment behind</Chip>
                  )}
                </td>
              </tr>
              <tr>
                <td>
                  <i className="dot bar-surplus" /> Not credited to anyone
                </td>
                <td className="mono num">{xlm(book.surplus)}</td>
                <td>
                  {book.surplus === 0n
                    ? 'nothing'
                    : book.unreported === book.surplus
                      ? 'deposits on the ledger that attesters have not reported, or the operator rejected'
                      : `${xlm(book.unreported)} of it are deposits not credited yet`}
                </td>
              </tr>
              <tr className="total">
                <td>Held, according to the token</td>
                <td className="mono num">{xlm(book.held)}</td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
