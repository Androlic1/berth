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
 * A call was prepared and not sent, because the network would charge more
 * for it than the limit the caller set (`maxFee`). Nothing changed. The
 * network's price for storage moves with how much it holds, so the same
 * call can cost many times more on one day than on the day before; this is
 * how a program that pays for calls on its own keeps that from emptying
 * its key.
 */
export class FeeTooHighError extends NotSentError {
  constructor(
    /** What the transaction would pay at most, in stroops (ten-millionths of an XLM). */
    readonly fee: bigint,
    /** The limit that was set, in stroops. */
    readonly maxFee: bigint,
  ) {
    super(
      maxFee === MOST_ANY_TRANSACTION_PAYS
        ? `the network asks ${xlm(fee)} XLM for this call, more than one transaction can pay at all (${xlm(maxFee)} XLM). Nothing was sent`
        : `the network fee for this call is ${xlm(fee)} XLM, above the limit of ${xlm(maxFee)} XLM set for it. Nothing was sent`,
    );
    this.name = 'FeeTooHighError';
  }
}

/** The fee field of a transaction is 32 bits of stroops: no transaction can offer more. */
export const MOST_ANY_TRANSACTION_PAYS = 4_294_967_295n;

const xlm = (stroops: bigint) => {
  const whole = stroops / 10_000_000n;
  const rest = (stroops % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return rest ? `${whole}.${rest}` : whole.toString();
};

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

/** The number of a contract error in what a simulation or a send answered, if it names one. */
export function contractErrorCode(error: unknown): string | undefined {
  return /Error\(Contract, #(\d+)\)/.exec(errorText(error))?.[1];
}

/**
 * What the token meant by refusing a transfer, in words the caller can act
 * on, or nothing when the number is not one of these.
 *
 * The network's answer is only a number, and the Stellar asset contract
 * numbers its errors as Berth numbers its own. Which of the two refused has
 * to be told from the call: this is for a call that moves the token `in`
 * from the signing account or `out` to an address, and for a number the
 * contract itself does not give for that call.
 */
export function tokenRefusal(code: string | undefined, moves: 'in' | 'out'): string | undefined {
  if (code === '12') return 'the amount is more than the token can hold';
  if (moves === 'in') {
    if (code === '10') return 'the signing account does not hold enough of this token';
    if (code === '11') return 'the signing account is not authorised by the issuer to use this asset';
    if (code === '13') {
      return 'the signing account has no trustline to this asset. Add the trustline, get some of the asset and try again';
    }
    return undefined;
  }
  if (code === '6') {
    return 'the receiving address does not exist on the network yet: it has never held XLM, so nothing can be sent to it';
  }
  if (code === '11') return 'the receiving address is not authorised by the issuer to hold this asset';
  if (code === '13') {
    return 'the receiving address has no trustline to this asset. Add the trustline there and try again';
  }
  if (code === '14') {
    return 'the receiving address has never held XLM, and this amount is less than a new account must hold. Send at least 1 XLM, or send to an address that exists';
  }
  return undefined;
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
  // A call priced above what a transaction can offer cannot be built; said as the fee it is.
  const beyond = /exceeds the maximum uint32 value \(4294967295\)\. Got (\d+)/.exec(text);
  if (beyond) throw new FeeTooHighError(BigInt(beyond[1]!), MOST_ANY_TRANSACTION_PAYS);
  // Whatever is thrown on from here is an Error with a sentence in it.
  throw error instanceof Error ? error : new Error(text);
}
