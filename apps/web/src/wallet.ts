import { getNetworkDetails, isConnected, requestAccess, signTransaction } from '@stellar/freighter-api';
import { buildPayment, submitSigned, type Network } from '@berth/sdk';

/** True when the Freighter extension answers in this browser. */
export async function hasFreighter(): Promise<boolean> {
  try {
    return (await isConnected()).isConnected === true;
  } catch {
    return false;
  }
}

/**
 * Pays `amount` of `token` to a deposit address from the Freighter wallet.
 * The wallet shows the transfer and signs it; the key never comes here.
 * Returns the transaction hash.
 */
export async function payWithFreighter(options: {
  network: Network;
  token: string;
  to: string;
  amount: bigint;
}): Promise<string> {
  const { network } = options;
  const access = await requestAccess();
  if (access.error || !access.address) {
    throw new Error(access.error?.message ?? 'Freighter did not share an address.');
  }
  const details = await getNetworkDetails();
  if (details.error) throw new Error(details.error.message);
  if (details.networkPassphrase !== network.networkPassphrase) {
    throw new Error(`Freighter is on ${details.network}. Switch it to ${network.name} and try again.`);
  }
  const xdr = await buildPayment({ ...options, from: access.address });
  const signed = await signTransaction(xdr, {
    networkPassphrase: network.networkPassphrase,
    address: access.address,
  });
  if (signed.error || !signed.signedTxXdr) {
    throw new Error(signed.error?.message ?? 'Freighter did not sign the payment.');
  }
  return submitSigned(network, signed.signedTxXdr);
}
