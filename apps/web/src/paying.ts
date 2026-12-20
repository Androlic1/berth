import { useEffect, useState } from 'react';

// One browser can show the same invoice in several tabs: the sandbox, the
// page the customer gets, a second window. Each tab reads the ledger on its
// own clock, so for a few seconds after one of them pays, the others still
// show the old amount due and would pay it again. A tab that starts a
// payment says so to the other tabs, and they wait. It is a courtesy between
// tabs of one browser, not a rule: the contract holds any extra apart
// whatever a page does.
//
// Two things carry the word. A lock of the browser (Web Locks) is held for
// as long as the payment is being made, however long a wallet takes to
// answer, and the browser lets go of it by itself when the tab is closed.
// A mark in storage, with the time it was written, covers the seconds after
// the payment was sent, until the other tabs have read it from the ledger,
// and stands in for the lock in a browser that has none.

/** How long a mark keeps other tabs waiting after it was last written. */
const HOLD = 45_000;
/** How often a tab that is still paying writes its mark again. */
const BEAT = 5_000;
/** Without browser locks: how long a tab waits to see whether another marked in the same instant. */
const SETTLE = 150;

/** Marks this tab wrote. */
const mine = new Set<string>();
/**
 * Marks of payments this tab has started and not yet handed to the
 * network, by the name they are written under. If the tab is reloaded or
 * closed now, nothing is on its way, so the mark is taken back and the
 * other tabs, and this one after the reload, need not wait for it to age.
 */
const unsent = new Map<string, string>();

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', (event) => {
    // A page kept for the back button goes on with its payment when it returns.
    if (event.persisted) return;
    for (const [name, mark] of unsent) erase(name, mark);
  });
}

/** Handed to the work of `payingAlone`. */
export interface Paying {
  /** To be called right before the payment is handed to the network. */
  sending(): void;
}
/** Locks this tab holds. */
const holding = new Set<string>();

const key = (contractId: string, id: bigint) => `berth.paying.${contractId}.${id}`;
const locks = (): LockManager | undefined => (typeof navigator === 'undefined' ? undefined : navigator.locks);

/** Thrown when another tab of this browser is paying the same id. */
export class PayingElsewhere extends Error {
  constructor() {
    super('This invoice is being paid from another tab of this browser, so nothing was sent from this one.');
    this.name = 'PayingElsewhere';
  }
}

function write(name: string, mark: string): void {
  try {
    localStorage.setItem(name, `${Date.now()}.${mark}`);
  } catch {
    // Storage is off; the lock still works where the browser has one.
  }
}

function erase(name: string, mark: string): void {
  try {
    if (localStorage.getItem(name)?.endsWith(`.${mark}`)) localStorage.removeItem(name);
  } catch {
    // Nothing to take back.
  }
}

/** True while another tab's mark for `id` is fresh. */
function marked(name: string): boolean {
  let value: string | null = null;
  try {
    value = localStorage.getItem(name);
  } catch {
    return false;
  }
  if (!value) return false;
  const dot = value.indexOf('.');
  if (mine.has(value.slice(dot + 1))) return false;
  const age = Date.now() - Number(value.slice(0, dot));
  return age >= 0 && age < HOLD;
}

/** True while another tab holds the browser lock for `id`. */
async function lockedElsewhere(name: string): Promise<boolean> {
  const manager = locks();
  if (!manager || holding.has(name)) return false;
  try {
    const state = await manager.query();
    return (state.held ?? []).some((lock) => lock.name === name);
  } catch {
    return false;
  }
}

/** True while another tab of this browser has recently started paying `id`. Quick, from the mark alone. */
export function payingElsewhere(contractId: string, id: bigint): boolean {
  return marked(key(contractId, id));
}

/**
 * Runs `work`, which pays `id`, only if no other tab of this browser is
 * paying it, and keeps the others waiting until it has finished and for a
 * little while after it has sent. `work` says when it is about to send;
 * a tab reloaded before that takes its mark back. Throws `PayingElsewhere` when another tab
 * is at it, and whatever `work` throws; then the mark is taken back, since
 * nothing was sent.
 */
export async function payingAlone<T>(
  contractId: string,
  id: bigint,
  work: (paying: Paying) => Promise<T>,
): Promise<T> {
  const name = key(contractId, id);
  if (marked(name)) throw new PayingElsewhere();
  const mark = Math.random().toString(36).slice(2);
  mine.add(mark);
  const marking = async (): Promise<T> => {
    write(name, mark);
    // Work that does not say when it sends is taken to send from the start.
    if (work.length > 0) unsent.set(name, mark);
    const beat = setInterval(() => write(name, mark), BEAT);
    try {
      const result = await work({ sending: () => unsent.delete(name) });
      // Sent: the others wait from now until they have read it themselves.
      write(name, mark);
      return result;
    } catch (error) {
      erase(name, mark);
      throw error;
    } finally {
      unsent.delete(name);
      clearInterval(beat);
    }
  };
  const manager = locks();
  if (manager) {
    return manager.request(name, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new PayingElsewhere();
      holding.add(name);
      try {
        return await marking();
      } finally {
        holding.delete(name);
      }
    });
  }
  // No browser locks. Two tabs pressed in the same instant both find the id
  // free; each writes its mark and the later write stays. After a short
  // wait the tab whose mark was overwritten steps back.
  write(name, mark);
  await new Promise((resolve) => setTimeout(resolve, SETTLE));
  if (marked(name)) {
    mine.delete(mark);
    throw new PayingElsewhere();
  }
  return marking();
}

/** Whether another tab of this browser is paying `id`, kept up to date for a component. */
export function usePayingElsewhere(contractId: string, id: bigint): boolean {
  const [elsewhere, setElsewhere] = useState(() => payingElsewhere(contractId, id));
  useEffect(() => {
    let live = true;
    const name = key(contractId, id);
    const look = async () => {
      const busy = marked(name) || (await lockedElsewhere(name));
      if (live) setElsewhere(busy);
    };
    void look();
    const timer = setInterval(() => void look(), 1000);
    const heard = () => void look();
    window.addEventListener('storage', heard);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('storage', heard);
    };
  }, [contractId, id]);
  return elsewhere;
}
