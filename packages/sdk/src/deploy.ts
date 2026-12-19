import { Buffer } from 'buffer';
import { Keypair, Operation, TransactionBuilder, hash as sdkHash, rpc } from '@stellar/stellar-sdk';
import { basicNodeSigner } from '@stellar/stellar-sdk/contract';
import { Client, type Config } from './bindings.js';
import { rethrow } from './errors.js';
import { HOUSE_ACCOUNT } from './ids.js';
import type { Network } from './networks.js';

/** Settings that suit a single operator: one attester, instant credit. */
export const DEFAULT_CONFIG: Config = {
  threshold: 1,
  maturity_ledgers: 0,
  open_registration: true,
  fee_bps: 0,
  fee_account: HOUSE_ACCOUNT,
};

/**
 * Deploys a new Berth from code that is already on the network and returns
 * its contract address. `wasmHash` is the hash printed by
 * `stellar contract upload`.
 */
export async function deployBerth(options: {
  network: Network;
  /** Pays for the deployment. */
  deployer: Keypair;
  wasmHash: string;
  admin: string;
  attesters: string[];
  config?: Partial<Config>;
}): Promise<{ contractId: string; hash: string }> {
  const { network, deployer } = options;
  try {
    const tx = await Client.deploy(
      {
        admin: options.admin,
        attesters: options.attesters,
        config: { ...DEFAULT_CONFIG, ...options.config },
      },
      {
        wasmHash: options.wasmHash,
        format: 'hex',
        rpcUrl: network.rpcUrl,
        networkPassphrase: network.networkPassphrase,
        publicKey: deployer.publicKey(),
        ...basicNodeSigner(deployer, network.networkPassphrase),
      },
    );
    const sent = await tx.signAndSend();
    return {
      contractId: sent.result.options.contractId,
      hash: sent.sendTransactionResponse?.hash ?? '',
    };
  } catch (error) {
    rethrow(error);
  }
}

/**
 * Puts the contract code on the network and returns its hash, ready for
 * `deployBerth`. Uploading code that is already there is harmless.
 */
export async function uploadWasm(options: {
  network: Network;
  /** Pays for the upload. */
  deployer: Keypair;
  wasm: Uint8Array;
}): Promise<{ wasmHash: string; hash: string }> {
  const { network, deployer } = options;
  const server = new rpc.Server(network.rpcUrl);
  const source = await server.getAccount(deployer.publicKey());
  const tx = new TransactionBuilder(source, {
    fee: '10000000',
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(Operation.uploadContractWasm({ wasm: Buffer.from(options.wasm) }))
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(deployer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') {
    throw new Error(`upload rejected: ${JSON.stringify(sent.errorResult ?? sent.status)}`);
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`upload ${sent.hash} ended as ${final.status}`);
  }
  return {
    wasmHash: Buffer.from(sdkHash(Buffer.from(options.wasm))).toString('hex'),
    hash: sent.hash,
  };
}

/** The number of the most recent closed ledger. */
export async function latestLedger(network: Network): Promise<number> {
  return (await new rpc.Server(network.rpcUrl).getLatestLedger()).sequence;
}
