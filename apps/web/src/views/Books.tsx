import { InvoiceStatus } from '@berth/sdk';
import type { ViewProps } from '../App';
import type { Snapshot } from '../sandbox';
import { Chip, Panel, money, tokenName, tokenNote, useTokenNames } from '../ui';

export function Books({ snap }: ViewProps) {
  const { report } = snap;
  useTokenNames(report.books.map((b) => b.token));
  const count = (verdict: string) => report.deposits.filter((d) => d.verdict === verdict).length;

  const checks = [
    {
      ok: count('MISMATCH') === 0,
      title: 'Every deposit got the credit the ledger says it should',
      detail: `${report.deposits.length} ${report.deposits.length === 1 ? 'deposit' : 'deposits'} from outside: ${count('credited')} credited as paid, ${count('pending')} in the challenge window, ${count('unreported')} not reported yet, ${count('rejected')} rejected, ${count('MISMATCH')} credited differently. ${report.direct.length} more came in through the contract itself or a drop address, which no attester has to report.`,
    },
    {
      ok: report.unexplained.length === 0,
      title: 'Nothing was credited that the ledger does not show',
      detail:
        `${report.unexplained.length} accepted receipts without a matching deposit.` +
        (report.beyond.length > 0
          ? ` ${report.beyond.length} more are for deposits older than the events the RPC keeps; ${report.beyond.filter((one) => one.archive === 'matches').length} of them were found in the ledger’s archive and match.`
          : ''),
    },
    {
      ok: report.books.every((b) => b.held >= b.owed),
      title: 'The contract holds at least what it owes, in every token',
      detail: report.books
        .map((b) => `It holds ${money(b.held, b.token)} and owes ${money(b.owed, b.token)}.`)
        .join(' '),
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

      {report.books.map((book) => (
        <Holdings key={book.token} snap={snap} book={book} />
      ))}
    </div>
  );
}

/** One token's books: what the contract holds of it and who that belongs to. */
function Holdings({ snap, book }: { snap: Snapshot; book: Snapshot['report']['books'][number] }) {
  const { token } = book;
  const show = (units: bigint) => money(units, token);
  const accounts = snap.accounts.reduce((sum, a) => sum + (a.balances[token] ?? 0n), 0n);
  const invoices = snap.invoices.filter((i) => i.token === token);
  const escrow = invoices.reduce((sum, i) => sum + i.escrow, 0n);
  const pending = snap.report.deposits
    .filter((d) => d.verdict === 'pending' && d.deposit.token === token)
    .reduce((sum, d) => sum + d.deposit.amount, 0n);
  const explained = accounts + escrow + pending;
  const openInvoices = invoices.filter((i) => i.status === InvoiceStatus.Open).length;
  const scale = book.held > 0n ? book.held : 1n;
  const share = (part: bigint) => `${Math.max(0, Math.min(100, Number((part * 1000n) / scale) / 10))}%`;
  return (
    <Panel title={`What the contract holds in ${tokenName(token)}, and whose it is`}>
      {tokenNote(token) && <p className="hint">{tokenNote(token)}</p>}
      <div
        className="bar"
        role="img"
        aria-label={`Composition of the contract's ${tokenName(token)} holdings`}
      >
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
              <td className="mono num">{show(accounts)}</td>
              <td>{snap.accounts.length} accounts, including the house account</td>
            </tr>
            <tr>
              <td>
                <i className="dot bar-escrow" /> Held by invoices
              </td>
              <td className="mono num">{show(escrow)}</td>
              <td>part payments, overpayments and late payments; {openInvoices} open</td>
            </tr>
            <tr>
              <td>
                <i className="dot bar-pending" /> Waiting in the challenge window
              </td>
              <td className="mono num">{show(pending)}</td>
              <td>accepted, not spendable yet</td>
            </tr>
            <tr className="total">
              <td>Owed, added up here</td>
              <td className="mono num">{show(explained)}</td>
              <td>
                {explained === book.owed ? (
                  <Chip tone="ok">equals what the contract reports</Chip>
                ) : (
                  <Chip tone="wait">contract reports {show(book.owed)}, a moment behind</Chip>
                )}
              </td>
            </tr>
            <tr>
              <td>
                <i className="dot bar-surplus" /> Not credited to anyone
              </td>
              <td className="mono num">{show(book.surplus)}</td>
              <td>
                {book.surplus === 0n
                  ? 'nothing'
                  : book.unreported === book.surplus
                    ? 'deposits on the ledger that attesters have not reported, or the operator rejected'
                    : `${show(book.unreported)} of it are deposits not credited yet`}
              </td>
            </tr>
            <tr className="total">
              <td>Held, according to the token</td>
              <td className="mono num">{show(book.held)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
