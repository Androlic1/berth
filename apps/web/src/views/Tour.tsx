import { useState } from 'react';
import { InvoiceStatus, isInvoiceId } from '@berth/sdk';
import { XLM, type Snapshot } from '../sandbox';

const FLAG = 'berth.sandbox.v3.tour.';
const COUNT: Record<number, string> = { 8: 'Eight', 9: 'Nine', 10: 'Ten' };

/** Marks a step of the tour that the page cannot read off the ledger. */
export function markTour(step: 'cheat' | 'books'): void {
  localStorage.setItem(FLAG + step, '1');
}

/**
 * A short list of things worth trying, ticked off as they happen. Most
 * ticks are read from the contract, not remembered by the page.
 */
export function Tour(props: {
  snap: Snapshot;
  go: (tab: 'checkout' | 'accounts' | 'subscriptions' | 'attesters' | 'books') => void;
}) {
  const { snap, go } = props;
  const [open, setOpen] = useState(() => localStorage.getItem(FLAG + 'closed') !== '1');
  const flag = (step: string) => localStorage.getItem(FLAG + step) === '1';
  const credited = snap.report.deposits.filter((d) => d.verdict === 'credited');
  const steps = [
    { tab: 'checkout', text: 'Create an invoice', done: snap.invoices.length > 0 },
    {
      tab: 'checkout',
      text: 'Pay it from the customer wallet and watch it settle',
      done: snap.invoices.some((i) => i.status === InvoiceStatus.Paid),
    },
    {
      tab: 'checkout',
      text: 'Pay an invoice with no attester, through its drop address',
      // A drop is a contract, so the sender of such a deposit starts with C.
      done: snap.events.some(
        (e) => e.name === 'deposited' && String((e.data as { from: string }).from).startsWith('C'),
      ),
    },
    {
      tab: 'checkout',
      text: 'Create and pay an invoice in test USDC',
      done: snap.invoices.some((i) => i.status === InvoiceStatus.Paid && i.token !== XLM),
    },
    {
      tab: 'accounts',
      text: 'Send a plain transfer to an account’s address',
      done: credited.some((d) => d.deposit.id !== undefined && !isInvoiceId(d.deposit.id)),
    },
    {
      tab: 'accounts',
      text: 'Share an account’s income with the partner',
      done: snap.events.some(
        (e) => e.name === 'credited' && Number((e.data as { source: number }).source) === 5,
      ),
    },
    {
      tab: 'subscriptions',
      text: 'Subscribe with a limit, then charge past it',
      done: snap.events.some((e) => e.name === 'subscription_charged'),
    },
    {
      tab: 'attesters',
      text: 'Require two attesters, switch one off, pay again',
      done: snap.config.threshold >= 2,
    },
    { tab: 'attesters', text: 'Make an attester lie', done: flag('cheat') },
    { tab: 'books', text: 'Read the audit', done: flag('books') },
  ] as const;
  const done = steps.filter((s) => s.done).length;

  return (
    <div className="tour">
      <button
        type="button"
        className="tour-head"
        aria-expanded={open}
        onClick={() => {
          localStorage.setItem(FLAG + 'closed', open ? '1' : '0');
          setOpen(!open);
        }}
      >
        <span>{COUNT[steps.length] ?? steps.length} things to try</span>
        <span className="mono">
          {done}/{steps.length} {open ? '▾' : '▸'}
        </span>
      </button>
      {open && (
        <ol>
          {steps.map((step) => (
            <li key={step.text} className={step.done ? 'tour-done' : ''}>
              <button type="button" onClick={() => go(step.tab)}>
                <span className="tour-mark" aria-hidden>
                  {step.done ? '✓' : ''}
                </span>
                {step.text}
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
