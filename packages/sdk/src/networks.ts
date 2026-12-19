import { Asset, Networks } from '@stellar/stellar-sdk';

export interface Network {
  name: string;
  rpcUrl: string;
  networkPassphrase: string;
  /** Faucet that funds new accounts. Test networks only. */
  friendbotUrl?: string;
  /** Explorer link for a transaction hash. */
  explorerTx: (hash: string) => string;
}

export const TESTNET: Network = {
  name: 'testnet',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: Networks.TESTNET,
  friendbotUrl: 'https://friendbot.stellar.org',
  explorerTx: (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
};

export const MAINNET: Network = {
  name: 'mainnet',
  rpcUrl: 'https://mainnet.sorobanrpc.com',
  networkPassphrase: Networks.PUBLIC,
  explorerTx: (hash) => `https://stellar.expert/explorer/public/tx/${hash}`,
};

/** The contract address of the native asset (XLM) on a network. */
export function nativeToken(network: Network): string {
  return Asset.native().contractId(network.networkPassphrase);
}

/** The contract address of a classic asset on a network. */
export function assetToken(network: Network, code: string, issuer: string): string {
  return new Asset(code, issuer).contractId(network.networkPassphrase);
}
