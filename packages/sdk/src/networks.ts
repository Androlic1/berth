import { Asset, Networks, rpc } from '@stellar/stellar-sdk';

export interface Network {
  name: string;
  rpcUrl: string;
  networkPassphrase: string;
  /** Faucet that funds new accounts. Test networks only. */
  friendbotUrl?: string;
  /** Explorer link for a transaction hash. */
  explorerTx: (hash: string) => string;
  /** A Horizon server, which keeps transactions for longer than an RPC does. Only used to look one up. */
  horizonUrl?: string;
}

/** No request to an RPC waits longer than this, in milliseconds. */
export const RPC_TIMEOUT_MS = 30_000;

/**
 * A connection to the network's RPC whose requests time out. Without a
 * limit, one request that the other side never answers would leave the
 * caller waiting for ever.
 */
/** True when the RPC address is plain http, as a server run locally is. */
export function allowsHttp(network: Network): boolean {
  return network.rpcUrl.startsWith('http://');
}

export function rpcServer(network: Network): rpc.Server {
  // A server on this machine is reached over plain http; the SDK asks to be told so.
  return new rpc.Server(network.rpcUrl, { timeout: RPC_TIMEOUT_MS, allowHttp: allowsHttp(network) });
}

/** True for an error of the connection, not an answer from the network. */
export function isNetworkError(error: unknown): boolean {
  const e = error as { name?: string; code?: string; message?: string } | undefined;
  const text = `${e?.name ?? ''} ${e?.code ?? ''} ${e?.message ?? ''}`;
  return /timeout|timed out|aborted|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network error/i.test(
    text,
  );
}

export const TESTNET: Network = {
  name: 'testnet',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: Networks.TESTNET,
  friendbotUrl: 'https://friendbot.stellar.org',
  explorerTx: (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
  horizonUrl: 'https://horizon-testnet.stellar.org',
};

export const MAINNET: Network = {
  name: 'mainnet',
  rpcUrl: 'https://mainnet.sorobanrpc.com',
  networkPassphrase: Networks.PUBLIC,
  explorerTx: (hash) => `https://stellar.expert/explorer/public/tx/${hash}`,
  horizonUrl: 'https://horizon.stellar.org',
};

/** The contract address of the native asset (XLM) on a network. */
export function nativeToken(network: Network): string {
  return Asset.native().contractId(network.networkPassphrase);
}

/** The contract address of a classic asset on a network. */
export function assetToken(network: Network, code: string, issuer: string): string {
  return new Asset(code, issuer).contractId(network.networkPassphrase);
}

/**
 * What a transaction offers the network to be taken into a ledger, in
 * stroops per operation, on top of what the call itself costs. It is a
 * ceiling: the network charges the least that gets the transaction in, so
 * on a quiet ledger this costs the minimum of 100. Offering only that
 * minimum had a transaction refused on mainnet ("fee too low right now")
 * on a busy day, 27 December 2026, when most contract calls paid 200.
 */
export const INCLUSION_FEE = '10000';
