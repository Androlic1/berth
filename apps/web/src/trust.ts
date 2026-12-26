import { Buffer } from 'buffer';
import { useEffect, useState } from 'react';
import { hash } from '@stellar/stellar-sdk';
import { UnexpectedCodeError, allowOnlyCode, contractCodeHash } from '@berth/sdk';
import { PLAN_CODE } from './plan-code';
import dropUrl from '../../../packages/cli/wasm/berth_drop.wasm?url';
import wasmUrl from '../../../packages/cli/wasm/berth.wasm?url';
import { NETWORK } from './sandbox';

/**
 * What this site lets a wallet be asked to sign.
 *
 * A page that asks a wallet to sign a call is asking the person to run the
 * code at an address, and on the pay, subscribe and account pages that
 * address comes from a link anyone can write. A contract can be given
 * functions with Berth's names that do something else with the signature,
 * and a token can be a contract of its own. So there are two checks.
 *
 * Before a wallet is offered, the page reads the hash of the contract's
 * code and compares it with the contract file this site carries, which is
 * the code in the repository (`useRunsBerth`). That check is for the
 * person: it says why no wallet is offered.
 *
 * The check that holds is on each transaction, right before the wallet is
 * asked (`heldToKnownCode`): the code it can run, read from its footprint,
 * must be this site's Berth contract and drop contract and nothing else.
 * Stellar asset contracts are built in and have no code of their own. The
 * ledger runs no code a transaction does not name, so a contract that is
 * upgraded after the page looked, or between two steps, cannot run its
 * new code under the signature: the transaction fails instead.
 */

/** The SHA-256 of a file this site carries, as hex. */
async function hashOf(url: string): Promise<string> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`the contract file could not be loaded (${answer.status})`);
  return Buffer.from(hash(Buffer.from(await answer.arrayBuffer()))).toString('hex');
}

let own: Promise<{ berth: string; drop: string }> | undefined;
/** The hashes of the Berth contract and the drop contract this site carries. */
function ownCode(): Promise<{ berth: string; drop: string }> {
  own ??= Promise.all([hashOf(wasmUrl), hashOf(dropUrl)])
    .then(([berth, drop]) => ({ berth, drop }))
    .catch((error: unknown) => {
      own = undefined;
      throw error;
    });
  return own;
}

const verdicts = new Map<string, boolean>();
const watchers = new Set<() => void>();

/** True when the contract runs this site's Berth code. Throws when that could not be read. */
export async function runsBerth(contractId: string): Promise<boolean> {
  const known = verdicts.get(contractId);
  if (known !== undefined) return known;
  const [mine, theirs] = await Promise.all([ownCode(), contractCodeHash(NETWORK, contractId)]);
  const verdict = theirs === mine.berth;
  // Kept so that a page does not ask again at every step. It decides nothing
  // by itself: every transaction is held to the code again when it is built.
  // A no is not kept, so a contract that is deployed a moment later is found.
  if (verdict) verdicts.set(contractId, true);
  return verdict;
}

/**
 * The code a call of this site's contracts may run: Berth, the contract
 * behind drop addresses and the plan. A call that goes through the purse
 * is held to these and the purse's own.
 */
export async function knownCode(): Promise<string[]> {
  const mine = await ownCode();
  return [mine.berth, mine.drop, PLAN_CODE];
}

/**
 * Refuses a transaction, built for a wallet to sign, that could run code
 * other than this site's. Throws a sentence for the page to show, and has
 * the pages look at the contract again.
 */
export async function heldToKnownCode(built: string, contractId: string): Promise<void> {
  const mine = await ownCode();
  try {
    // A subscriber's call of a plan runs the plan's code, which calls Berth; the plan is known by its hash.
    allowOnlyCode(built, [mine.berth, mine.drop, PLAN_CODE]);
  } catch (error) {
    if (!(error instanceof UnexpectedCodeError)) throw error;
    verdicts.delete(contractId);
    for (const watcher of watchers) watcher();
    throw new Error(
      error.found.length > 0
        ? `This would run contract code this site does not know (${error.found[0]!.slice(0, 8)}…): the contract or the token may have been changed since the page checked it. Nothing was signed and nothing was sent`
        : 'What code this would run could not be read from the transaction, so no wallet was asked. Nothing was signed and nothing was sent',
    );
  }
}

/**
 * Builds a transaction for a wallet, and when that fails looks at the
 * contract's code before saying why. A contract that was changed can make
 * the build itself fail (a call it no longer has, a price no transaction can
 * pay), and then there is no transaction for `heldToKnownCode` to refuse:
 * the visitor is told about the code, which is the reason that matters.
 */
export async function builtOnKnownCode<T>(
  contractId: string,
  build: () => Promise<T>,
  network = NETWORK,
): Promise<T> {
  try {
    return await build();
  } catch (error) {
    let theirs: string | undefined;
    let mine: Awaited<ReturnType<typeof ownCode>>;
    try {
      [mine, theirs] = await Promise.all([ownCode(), contractCodeHash(network, contractId)]);
    } catch {
      throw error;
    }
    if (!theirs || theirs === mine.berth) throw error;
    verdicts.delete(contractId);
    for (const watcher of watchers) watcher();
    throw new Error(
      `This would run contract code this site does not know (${theirs.slice(0, 8)}…): the contract or the token may have been changed since the page checked it. Nothing was signed and nothing was sent`,
    );
  }
}

/** The same for a page: undefined while it is being read, asked again when the read fails. */
export function useRunsBerth(contractId: string): boolean | undefined {
  const [verdict, setVerdict] = useState<boolean | undefined>(() => verdicts.get(contractId));
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      clearTimeout(timer);
      setVerdict(verdicts.get(contractId));
      void runsBerth(contractId).then(
        (answer) => live && setVerdict(answer),
        () => {
          if (live) timer = setTimeout(ask, 4000);
        },
      );
    };
    ask();
    // A transaction that turned out to run other code has the page look again.
    watchers.add(ask);
    return () => {
      live = false;
      clearTimeout(timer);
      watchers.delete(ask);
    };
  }, [contractId]);
  return verdict;
}
