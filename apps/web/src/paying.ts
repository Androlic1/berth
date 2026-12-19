import { useEffect, useState } from 'react';

// One browser can show the same invoice in several tabs: the sandbox, the
// page the customer gets, a second window. Each tab reads the ledger on its
// own clock, so for a few seconds after one of them pays, the others still
// show the old amount due and would pay it again. A tab that starts a
// payment says so here, in storage every tab of the browser shares, and the
// others wait. It is a courtesy between tabs, not a rule: the contract holds
// any extra apart whatever a page does.

/** How long a started payment keeps other tabs waiting. By then they have read the ledger themselves. */
const HOLD = 45_000;

/** Payments this tab started. */
const mine = new Set<string>();

const key = (contractId: string, id: bigint) => `berth.paying.${contractId}.${id}`;

/** Says, to every tab of this browser, that a payment of `id` has started here. Returns its mark. */
export function markPaying(contractId: string, id: bigint): string {
  const token = `${Date.now()}.${Math.random().toString(36).slice(2)}`;
  mine.add(token);
  try {
    localStorage.setItem(key(contractId, id), token);
  } catch {
    // Storage is off; the tabs cannot warn each other.
  }
  return token;
}

/** How long a tab waits after its mark to see whether another tab marked in the same instant. */
const SETTLE = 150;

/**
 * Marks a payment of `id` as started here and makes sure this tab is the one
 * to send it. Two tabs pressed in the same instant both find the invoice
 * free; each then writes its mark, and the later write stays. After a short
 * wait the tab whose mark was overwritten steps back. Resolves to the mark,
 * or to undefined when another tab is paying.
 */
export async function claimPaying(contractId: string, id: bigint): Promise<string | undefined> {
  if (payingElsewhere(contractId, id)) return undefined;
  const token = markPaying(contractId, id);
  await new Promise((resolve) => setTimeout(resolve, SETTLE));
  if (payingElsewhere(contractId, id)) {
    mine.delete(token);
    return undefined;
  }
  return token;
}

/** Takes the mark back, when the payment was not sent after all. */
export function clearPaying(contractId: string, id: bigint, token: string): void {
  try {
    if (localStorage.getItem(key(contractId, id)) === token) localStorage.removeItem(key(contractId, id));
  } catch {
    // Nothing to take back.
  }
}

/** True while another tab of this browser has recently started paying `id`. */
export function payingElsewhere(contractId: string, id: bigint): boolean {
  let token: string | null = null;
  try {
    token = localStorage.getItem(key(contractId, id));
  } catch {
    return false;
  }
  if (!token || mine.has(token)) return false;
  const age = Date.now() - Number(token.split('.')[0]);
  return age >= 0 && age < HOLD;
}

/** The same, kept up to date for a component. */
export function usePayingElsewhere(contractId: string, id: bigint): boolean {
  const [elsewhere, setElsewhere] = useState(() => payingElsewhere(contractId, id));
  useEffect(() => {
    const look = () => setElsewhere(payingElsewhere(contractId, id));
    look();
    const timer = setInterval(look, 1000);
    window.addEventListener('storage', look);
    return () => {
      clearInterval(timer);
      window.removeEventListener('storage', look);
    };
  }, [contractId, id]);
  return elsewhere;
}
