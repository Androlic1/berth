import { MAINNET, TESTNET, assetInfo, fromUnits, nativeToken } from '@berth/sdk';

/** What the page knows about a token contract. */
export interface TokenLabel {
  /** The short name printed after amounts, e.g. `XLM`. */
  name: string;
  /** The issuing address, for a classic asset. */
  issuer?: string;
  /** True for the test asset this browser's sandbox issued itself. */
  sandbox?: boolean;
}

const labels = new Map<string, TokenLabel>([
  [nativeToken(TESTNET), { name: 'XLM' }],
  [nativeToken(MAINNET), { name: 'XLM' }],
]);
/** Contracts that were asked and are not a Stellar asset the page can identify. */
const strangers = new Set<string>();
/** Circle's issuer of USDC on Stellar testnet. */
const CIRCLE_TESTNET = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

const brief = (text: string) => `${text.slice(0, 4)}…${text.slice(-4)}`;

// Everything drawn from what is known about tokens is drawn again when
// that changes, whichever part of the page asked.
let version = 0;
const watchers = new Set<() => void>();
function changed(): void {
  version += 1;
  for (const watcher of watchers) watcher();
}
/** For `useSyncExternalStore`: a number that changes whenever something is learned about a token. */
export const tokenKnowledge = {
  subscribe(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => watchers.delete(watcher);
  },
  version: () => version,
};

/** Tells the page what to call a token. */
export function labelToken(token: string, label: TokenLabel): void {
  labels.set(token, label);
  strangers.delete(token);
  changed();
}

/**
 * What the page knows about a token contract: `asset` when it is XLM or a
 * Stellar asset whose name leads back to this very contract, `stranger`
 * when it was asked and is neither, `unread` while that is not known yet.
 *
 * It matters because paying with a token runs that token's code under the
 * payer's signature. The code of a Stellar asset is the network's own. The
 * code of any other contract can do whatever its author wrote, so the
 * pages ask no wallet to sign a call that runs it.
 */
export function tokenStanding(token: string): 'asset' | 'stranger' | 'unread' {
  return labels.has(token) ? 'asset' : strangers.has(token) ? 'stranger' : 'unread';
}

/** The name of a token: its asset code when known, else its shortened contract address. */
export function tokenName(token: string): string {
  return labels.get(token)?.name ?? brief(token);
}

/** An amount with the name of its token. Stellar assets all have 7 decimals. */
export function money(units: bigint, token: string): string {
  return `${fromUnits(units)} ${tokenName(token)}`;
}

/**
 * What a person should know about a token besides its name. Nothing for
 * XLM. An asset code proves nothing by itself, so for every other token
 * this says who issued it.
 */
export function tokenNote(token: string): string | undefined {
  const label = labels.get(token);
  if (!label) {
    return strangers.has(token)
      ? `Token contract ${brief(token)}. It is not a Stellar asset this page can identify, so its amounts may not mean what they seem to and the page offers no wallet button for it.`
      : `Token contract ${brief(token)}.`;
  }
  if (label.sandbox) {
    return `Test ${label.name} issued by this sandbox on testnet. It is not Circle’s USDC and is worth nothing.`;
  }
  if (label.issuer === CIRCLE_TESTNET && label.name === 'USDC') {
    return `Circle’s test USDC on Stellar testnet, issued by ${brief(label.issuer)}. It is test money and is worth nothing.`;
  }
  if (label.issuer) {
    return `${label.name} here is a testnet asset issued by ${brief(label.issuer)}. Anyone can issue an asset with this code; it is not Circle’s unless that is Circle’s issuer.`;
  }
  return undefined;
}

/**
 * Asks the network about tokens the page has not asked about yet. Resolves
 * to what changed and whether any of them could not be read, so the caller
 * can draw again and ask once more.
 */
export async function learnTokens(tokens: string[]): Promise<{ learned: boolean; unread: boolean }> {
  const unknown = [...new Set(tokens)].filter((token) => tokenStanding(token) === 'unread');
  const found = await Promise.all(
    unknown.map((token) =>
      assetInfo(TESTNET, token).then(
        (info) => ({ info }),
        () => undefined,
      ),
    ),
  );
  let learned = false;
  let unread = false;
  unknown.forEach((token, i) => {
    const answer = found[i];
    // The sandbox may have named it while the question was out.
    if (labels.has(token)) return;
    if (!answer) {
      unread = true;
    } else if (answer.info) {
      labels.set(token, { name: answer.info.code, issuer: answer.info.issuer });
      learned = true;
    } else {
      strangers.add(token);
      learned = true;
    }
  });
  if (learned) changed();
  return { learned, unread };
}
