import { getNetworkDetails, isConnected, requestAccess, signTransaction } from '@stellar/freighter-api';
import { buildCollect, buildPayment, submitSigned, type Network } from '@berth/sdk';

/** True when the Freighter extension answers in this browser. */
export async function hasFreighter(): Promise<boolean> {
  try {
    return (await isConnected()).isConnected === true;
  } catch {
    return false;
  }
}

/** Asks Freighter for its address and checks that it is on the right network. */
async function connect(network: Network): Promise<string> {
  const access = await requestAccess();
  if (access.error || !access.address) {
    throw new Error(access.error?.message ?? 'Freighter did not share an address.');
  }
  const details = await getNetworkDetails();
  if (details.error) throw new Error(details.error.message);
  if (details.networkPassphrase !== network.networkPassphrase) {
    throw new Error(`Freighter is on ${details.network}. Switch it to ${network.name} and try again.`);
  }
  return access.address;
}

async function signAndSend(network: Network, address: string, xdr: string, what: string): Promise<string> {
  const signed = await signTransaction(xdr, { networkPassphrase: network.networkPassphrase, address });
  if (signed.error || !signed.signedTxXdr) {
    throw new Error(signed.error?.message ?? `Freighter did not sign the ${what}.`);
  }
  return submitSigned(network, signed.signedTxXdr);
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
  const address = await connect(options.network);
  const xdr = await buildPayment({ ...options, from: address });
  return signAndSend(options.network, address, xdr, 'payment');
}

/**
 * Collects what waits at the drop address of `id`, with the Freighter
 * wallet paying for the transaction. Returns the transaction hash.
 */
export async function collectWithFreighter(options: {
  network: Network;
  contractId: string;
  id: bigint;
  token: string;
}): Promise<string> {
  const address = await connect(options.network);
  const xdr = await buildCollect({ ...options, from: address });
  return signAndSend(options.network, address, xdr, 'collection');
}
