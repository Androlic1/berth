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
 * A built transaction could run contract code other than the code the
 * caller allows. Nothing was signed or sent. `found` holds the SHA-256 of
 * each piece of code that is not allowed; it is empty when the transaction
 * has no footprint to read, so nothing could be established.
 */
export class UnexpectedCodeError extends Error {
  constructor(readonly found: string[]) {
    super(
      found.length > 0
        ? `this transaction would run contract code that is not expected (${found.map((one) => `${one.slice(0, 8)}…`).join(', ')}). Nothing was signed and nothing was sent`
        : 'what code this transaction would run could not be read from it. Nothing was signed and nothing was sent',
    );
    this.name = 'UnexpectedCodeError';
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
 * The network did not take a transaction: it is in no queue and no ledger
 * will apply it. Nothing changed, and the same call can be made again
 * without a risk of doing it twice.
 */
export class NotSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotSentError';
  }
}

/**
 * A transaction was sent and what became of it could not be read, for as
 * long as it could still be applied and two minutes more. It may have been
 * applied. Look the hash up before making the call again.
 */
export class OutcomeUnknownError extends Error {
  constructor(readonly hash: string) {
    super(
      `transaction ${hash} was sent and its outcome could not be read. It may have been applied: look it up before making this call again`,
    );
    this.name = 'OutcomeUnknownError';
  }
}

/**
 * The sentence inside whatever was thrown. Most failures are an `Error`.
 * A server that answers a request with an error of its own is passed on by
 * the Stellar SDK as the plain object the server sent (`{ code, message }`),
 * which would otherwise print as "[object Object]".
 */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const inside = error as { message?: unknown; error?: unknown; detail?: unknown; code?: unknown };
    if (typeof inside.message === 'string' && inside.message) return inside.message;
    if (typeof inside.error === 'string' && inside.error) return inside.error;
    if (inside.error && typeof inside.error === 'object') return errorText(inside.error);
    if (typeof inside.detail === 'string' && inside.detail) return inside.detail;
    try {
      return `the server answered with an error it did not explain: ${JSON.stringify(error)}`;
    } catch {
      return 'the server answered with an error it did not explain';
    }
  }
  return String(error);
}

/**
 * True when a server answered the request itself with an error: the plain
 * `{ code, message }` object of JSON-RPC, not a failed simulation and not a
 * refusal by a contract. Such an answer says the server could not do the
 * work just now, and a read can be asked again.
 */
export function isServerAnswer(error: unknown): boolean {
  return (
    !(error instanceof Error) &&
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { code?: unknown }).code === 'number'
  );
}

/**
 * Rethrows a failed simulation or submission as a `BerthError` when the
 * failure is a contract error, and unchanged otherwise.
 */
export function rethrow(error: unknown): never {
  const text = errorText(error);
  const match = /Error\(Contract, #(\d+)\)/.exec(text);
  if (match) {
    const code = Number(match[1]);
    throw new BerthError(code, errorName(code));
  }
  if (/requires signatures from/.test(text)) {
    throw new WrongSignerError(text.match(/\b[GC][A-Z2-7]{55}\b/g) ?? ['another address']);
  }
  // Whatever is thrown on from here is an Error with a sentence in it.
  throw error instanceof Error ? error : new Error(text);
}
