import { Errors } from './bindings.js';

/** A call the contract refused, with the contract's own error name. */
export class BerthError extends Error {
  constructor(
    readonly code: number,
    readonly errorName: string,
  ) {
    super(`${errorName} (contract error ${code})`);
    this.name = 'BerthError';
  }
}

const NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(Errors).map(([code, { message }]) => [Number(code), message]),
);

/** The contract's name for an error code, e.g. 5 is "InsufficientBalance". */
export function errorName(code: number): string {
  return NAMES[code] ?? `Unknown(${code})`;
}

/** The call needs the signature of an address other than the signer. */
export class WrongSignerError extends Error {
  constructor(readonly needed: string[]) {
    super(`this call must be signed by ${needed.join(' and ')}, not by the key that was used`);
    this.name = 'WrongSignerError';
  }
}

/**
 * The transaction was accepted but failed when the ledger applied it, and
 * so changed nothing. Usually another transaction got there first.
 */
export class TransactionFailedError extends Error {
  constructor(
    readonly hash: string,
    readonly status: string,
  ) {
    super(`transaction ${hash} was not applied (${status}); nothing changed, try again`);
    this.name = 'TransactionFailedError';
  }
}

/**
 * Rethrows a failed simulation or submission as a `BerthError` when the
 * failure is a contract error, and unchanged otherwise.
 */
export function rethrow(error: unknown): never {
  const text = error instanceof Error ? error.message : String(error);
  const match = /Error\(Contract, #(\d+)\)/.exec(text);
  if (match) {
    const code = Number(match[1]);
    throw new BerthError(code, errorName(code));
  }
  if (/requires signatures from/.test(text)) {
    throw new WrongSignerError(text.match(/\b[GC][A-Z2-7]{55}\b/g) ?? ['another address']);
  }
  throw error;
}
