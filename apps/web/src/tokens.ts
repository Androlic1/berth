import { TESTNET, assetInfo, fromUnits, nativeToken } from '@berth/sdk';

/** What the page knows about a token contract. */
export interface TokenLabel {
  /** The short name printed after amounts, e.g. `XLM`. */
  name: string;
  /** The issuing address, for a classic asset. */
  issuer?: string;
  /** True for the test asset this browser's sandbox issued itself. */
  sandbox?: boolean;
}

const labels = new Map<string, TokenLabel>([[nativeToken(TESTNET), { name: 'XLM' }]]);

const brief = (text: string) => `${text.slice(0, 4)}…${text.slice(-4)}`;

/** Tells the page what to call a token. */
export function labelToken(token: string, label: TokenLabel): void {
  labels.set(token, label);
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
  if (!label) return `Token contract ${brief(token)}.`;
  if (label.sandbox) {
    return `Test ${label.name} issued by this sandbox on testnet. It is not Circle’s USDC and is worth nothing.`;
  }
  if (label.issuer) {
    return `${label.name} here is a testnet asset issued by ${brief(label.issuer)}. Anyone can issue an asset with this code; it is not Circle’s unless that is Circle’s issuer.`;
  }
  return undefined;
}

/**
 * Asks the network about tokens the page has no name for. Resolves to
 * true when a name was learned, so the caller can draw again.
 */
export async function learnTokens(tokens: string[]): Promise<boolean> {
  const unknown = [...new Set(tokens)].filter((token) => !labels.has(token));
  const found = await Promise.all(unknown.map((token) => assetInfo(TESTNET, token).catch(() => undefined)));
  let learned = false;
  unknown.forEach((token, i) => {
    const info = found[i];
    // The sandbox may have named it while the question was out.
    if (!info || labels.has(token)) return;
    labels.set(token, { name: info.code, issuer: info.issuer });
    learned = true;
  });
  return learned;
}
