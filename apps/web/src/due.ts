import type { Berth, Due } from '@berth/sdk';

export type { Due };

/**
 * Reads from the ledger what is left to pay on an invoice. A page shows
 * what it read some seconds ago, and a wallet can take minutes to answer,
 * so this is asked again right before a payment is sent. The reading and
 * its guards live in the SDK (`Berth.due`): money already on its way counts
 * as paid, the reads are checked against each other, and a read that fails
 * gives no answer at all.
 */
export function leftToPay(berth: Berth, id: bigint, hasDrop: boolean): Promise<Due> {
  return berth.due(id, { drop: hasDrop });
}

/** Says, in the payer's words, why a payment of `amount` should not be sent now. Undefined when it should. */
export function whyNot(now: Due, amount: bigint, show: (units: bigint) => string): string | undefined {
  if (now.left >= amount) return undefined;
  if (!now.open) return 'This invoice has closed in the meantime, so nothing was sent.';
  if (now.due === 0n) return 'This invoice was paid in the meantime, so nothing was sent.';
  if (now.onWay > 0n) {
    return `${show(now.onWay)} for this invoice is on the ledger and waiting to be credited, so nothing was sent. The page shows what is left once it is.`;
  }
  if (now.atDrop > 0n) {
    return `${show(now.atDrop)} is waiting at the drop address of this invoice, so nothing was sent. The page now shows what is left to pay.`;
  }
  return 'Less is due on this invoice than a moment ago, so nothing was sent. The page now shows what is left to pay.';
}

/** The message for a ledger that could not be read just before a payment. */
export const UNREADABLE =
  'What is due could not be read from the ledger just now, so nothing was sent. Try again in a moment.';
