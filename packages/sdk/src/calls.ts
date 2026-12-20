import { rpc } from '@stellar/stellar-sdk';
import { Client } from './bindings.js';
import { NotSentError, errorText, rethrow } from './errors.js';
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
 * wallet is asked anything.
 */
export async function buildCall(
  options: {
    network: Network;
    contractId: string;
    from: string;
    /** Seconds the signer has to sign and send it. Two minutes unless given. */
    validFor?: number;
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
        throw new Error(
          `the signing account does not exist on ${network.name} yet: it has never held XLM. Fund it and try again`,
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
    if (!assembled.built) throw new NotSentError('the call could not be built. Nothing was sent');
    return assembled.built.toXDR();
  }
}

/** Says why a simulation refused the call, in words where the reason is a common one. */
function refused(text: string, call: OwnerCall): never {
  if (call.call === 'deposit') {
    // The token refuses a deposit with its own errors, not the contract's.
    const inToken = /Error\(Contract, #(10|13)\)/.exec(text)?.[1];
    if (inToken === '10') throw new Error('the signing account does not hold enough of this token');
    if (inToken === '13') {
      throw new Error(
        'the signing account has no trustline to this asset. Add the trustline, get some of the asset and try again',
      );
    }
  }
  if (/Error\(Auth, /.test(text)) {
    throw new Error(
      'the signing address is not the one this call needs: only the owner of the account can make it',
    );
  }
  rethrow(new Error(text));
}
