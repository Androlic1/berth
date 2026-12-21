import { Keypair, rpc, xdr } from '@stellar/stellar-sdk';
import { isInvoiceId } from './ids.js';
import { Client } from './bindings.js';
import { allowOnlyCode } from './envelope.js';
import { NotSentError, WrongSignerError, errorText, rethrow } from './errors.js';
import { isNetworkError, rpcServer, type Network } from './networks.js';

/**
 * A call that the owner of an account makes, for a wallet to sign. These
 * are the calls a payer needs for a subscription: an account of their own,
 * money in it, the agreement itself, and the ways out of it.
 */
export type OwnerCall =
  /** Opens an account owned by the signing address. */
  | { call: 'open_account' }
  /** Moves `amount` of `token` from the signing address into account `to`. */
  | { call: 'deposit'; to: bigint; token: string; amount: bigint }
  /** Lets account `merchant` take at most `limit` per period from account `payer`. */
  | {
      call: 'subscribe';
      payer: bigint;
      merchant: bigint;
      token: string;
      limit: bigint;
      periodSeconds: number;
      maxTotal?: bigint;
      expiresAt?: bigint;
    }
  /** Ends subscription `number` of account `payer` for good. */
  | { call: 'cancel_subscription'; payer: bigint; number: number }
  /** Sends `amount` of `token` from account `id` to any address. */
  | { call: 'withdraw'; id: bigint; token: string; to: string; amount: bigint };

/** The simulated call as the Stellar SDK hands it back. */
interface Assembled {
  built?: { toXDR(): string };
  simulation?: rpc.Api.SimulateTransactionResponse;
  /** The addresses, other than the one that sends the transaction, whose signature the call needs. */
  needsNonInvokerSigningBy(): string[];
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Builds one call of the contract for a wallet to sign: simulated, with its
 * fee and footprint, valid for `validFor` seconds. Returns the transaction
 * as base64 XDR. Nothing is signed and nothing is sent here, so a failure
 * of the connection is simply tried again.
 *
 * `from` is the `G...` address that signs. It must be the address the
 * contract expects: the owner of the account the call is about. A call the
 * contract would refuse fails here with the contract's own error, before a
 * wallet is asked anything. So does a call that needs the signature of
 * another address, which a simulation lets through and the ledger would
 * not: it ends with `WrongSignerError` naming who would have to sign.
 *
 * With `onlyCode` the built transaction is also held to the contract code
 * it may run. The ledger runs only code the transaction names, so a
 * contract that is upgraded after this check cannot run its new code
 * under the signature: the transaction fails instead.
 */
export async function buildCall(
  options: {
    network: Network;
    contractId: string;
    from: string;
    /** Seconds the signer has to sign and send it. Two minutes unless given. */
    validFor?: number;
    /**
     * The SHA-256 of each piece of contract code the call may run. When
     * given, a call that could run any other code ends with
     * `UnexpectedCodeError`. A page that signs for a contract named in a
     * link passes the hash of the code it knows.
     */
    onlyCode?: string[];
  },
  call: OwnerCall,
): Promise<string> {
  const { network, from } = options;
  const client = new Client({
    contractId: options.contractId,
    rpcUrl: network.rpcUrl,
    server: rpcServer(network),
    networkPassphrase: network.networkPassphrase,
    publicKey: from,
  });
  const how = { timeoutInSeconds: options.validFor ?? 120 };
  const make = (): Promise<Assembled> => {
    switch (call.call) {
      case 'open_account':
        return client.open_account({ owner: from }, how);
      case 'deposit':
        return client.deposit({ from, to: call.to, token: call.token, amount: call.amount }, how);
      case 'subscribe':
        return client.subscribe(
          {
            payer: call.payer,
            terms: {
              merchant: call.merchant,
              token: call.token,
              limit: call.limit,
              period: BigInt(call.periodSeconds),
              max_total: call.maxTotal ?? 0n,
              expires_at: call.expiresAt ?? 0n,
            },
          },
          how,
        );
      case 'cancel_subscription':
        return client.cancel_subscription({ caller: from, payer: call.payer, number: call.number }, how);
      case 'withdraw':
        return client.withdraw({ id: call.id, token: call.token, to: call.to, amount: call.amount }, how);
    }
  };
  for (let attempt = 1; ; attempt += 1) {
    let assembled: Assembled;
    try {
      assembled = await make();
    } catch (error) {
      if (attempt < 3 && isNetworkError(error)) {
        await pause(500 * attempt);
        continue;
      }
      if (/account not found/i.test(errorText(error))) {
        // The Stellar SDK says this for any failure of the lookup, a dropped
        // connection included. The ledger is asked whether the account is there.
        const there = await accountExists(rpcServer(network), from).catch(() => undefined);
        if (there === false) {
          throw new Error(
            `the signing account does not exist on ${network.name} yet: it has never held XLM. Fund it and try again`,
          );
        }
        if (attempt < 3) {
          await pause(500 * attempt);
          continue;
        }
        throw new NotSentError(
          'the signing account could not be read from the ledger just now. Nothing was sent; try again in a moment',
        );
      }
      rethrow(error);
    }
    const simulation = assembled.simulation;
    if (!simulation || rpc.Api.isSimulationError(simulation)) {
      refused(simulation?.error ?? 'the call could not be simulated', call);
    }
    if (rpc.Api.isSimulationRestore(simulation)) {
      throw new NotSentError(
        'part of what this call touches has been archived by the network and must be restored first. Nothing was sent',
      );
    }
    // A simulation does not fail when someone else would have to sign: it
    // only lists them. Sent with one signature the call would fail on the
    // ledger and cost its fee.
    const others = assembled.needsNonInvokerSigningBy();
    if (others.length > 0) throw new WrongSignerError(others);
    if (!assembled.built) throw new NotSentError('the call could not be built. Nothing was sent');
    const built = assembled.built.toXDR();
    if (options.onlyCode) allowOnlyCode(built, options.onlyCode);
    return built;
  }
}

/** Whether an account is on the ledger. Throws when the ledger could not be read. */
async function accountExists(server: rpc.Server, address: string): Promise<boolean> {
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrPublicKey() }),
  );
  return (await server.getLedgerEntries(key)).entries.length > 0;
}

/**
 * Says why a simulation refused the call, in words where the reason is a
 * common one.
 *
 * The network's answer is only a number, and the token numbers its errors
 * too. Which of the two refused is told from the call: `deposit` and
 * `withdraw` are the calls that move the token, and the numbers below are
 * ones the contract itself never gives for them.
 */
function refused(text: string, call: OwnerCall): never {
  const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
  if (call.call === 'deposit') {
    if (code === '10') throw new Error('the signing account does not hold enough of this token');
    if (code === '11') {
      throw new Error('the signing account is not authorised by the issuer to use this asset');
    }
    // For an invoice the contract has an error with this number of its own.
    if (code === '13' && !isInvoiceId(call.to)) {
      throw new Error(
        'the signing account has no trustline to this asset. Add the trustline, get some of the asset and try again',
      );
    }
  }
  if (call.call === 'withdraw') {
    if (code === '6') {
      throw new Error(
        'the receiving address does not exist on the network yet: it has never held XLM, so nothing can be sent to it',
      );
    }
    if (code === '11') {
      throw new Error('the receiving address is not authorised by the issuer to hold this asset');
    }
    if (code === '13') {
      throw new Error(
        'the receiving address has no trustline to this asset. Add the trustline there and try again',
      );
    }
  }
  if (/Error\(Context, InvalidAction\)|Error\(WasmVm, |Error\(Storage, MissingValue\)/.test(text)) {
    throw new Error(
      'the call cannot run: the contract or the token it names is not what this call expects. Nothing was sent',
    );
  }
  rethrow(new Error(text));
}
