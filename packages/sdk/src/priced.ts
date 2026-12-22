import type { rpc } from '@stellar/stellar-sdk';
import { isServerAnswer } from './errors.js';
import { isNetworkError } from './networks.js';

/**
 * Has the server price a transaction, and asks again when the connection
 * broke or the server said it was too busy ("preflight queue full").
 * Pricing sends nothing, so asking again cannot do anything twice.
 */
export async function pricedAgain<T extends Parameters<rpc.Server['prepareTransaction']>[0]>(
  server: rpc.Server,
  tx: T,
): ReturnType<rpc.Server['prepareTransaction']> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await server.prepareTransaction(tx);
    } catch (error) {
      if (attempt >= 4 || !(isNetworkError(error) || isServerAnswer(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}
