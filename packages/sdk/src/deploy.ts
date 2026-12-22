import { Buffer } from 'buffer';
import {
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  hash as sdkHash,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { basicNodeSigner } from '@stellar/stellar-sdk/contract';
import { Client, type Config } from './bindings.js';
import { rethrow } from './errors.js';
import { HOUSE_ACCOUNT } from './ids.js';
import { allowsHttp, rpcServer, type Network } from './networks.js';
import { pricedAgain } from './priced.js';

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
        allowHttp: allowsHttp(network),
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
  const server = rpcServer(network);
  const source = await server.getAccount(deployer.publicKey());
  const tx = new TransactionBuilder(source, {
    fee: '10000000',
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(Operation.uploadContractWasm({ wasm: Buffer.from(options.wasm) }))
    .setTimeout(120)
    .build();
  const prepared = await pricedAgain(server, tx);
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

/**
 * Turns drop addresses on for a deployment: puts the `berth-drop` code on
 * the network and tells the contract its hash. Signed by the admin. It can
 * be done once per deployment.
 */
export async function enableDrops(options: {
  network: Network;
  admin: Keypair;
  contractId: string;
  /** The built `berth_drop.wasm`. */
  wasm: Uint8Array;
}): Promise<{ wasmHash: string; hash: string }> {
  const { network, admin } = options;
  // The code is the same for every deployment, so it is usually there already.
  let wasmHash = Buffer.from(sdkHash(Buffer.from(options.wasm))).toString('hex');
  if (!(await codeExists(network, wasmHash))) {
    ({ wasmHash } = await uploadWasm({ network, deployer: admin, wasm: options.wasm }));
  }
  try {
    const client = new Client({
      contractId: options.contractId,
      rpcUrl: network.rpcUrl,
      allowHttp: allowsHttp(network),
      networkPassphrase: network.networkPassphrase,
      publicKey: admin.publicKey(),
      server: rpcServer(network),
      ...basicNodeSigner(admin, network.networkPassphrase),
    });
    const tx = await client.set_drop_code({ wasm_hash: Buffer.from(wasmHash, 'hex') });
    const sent = await tx.signAndSend();
    return { wasmHash, hash: sent.sendTransactionResponse?.hash ?? '' };
  } catch (error) {
    rethrow(error);
  }
}

/** True when contract code with this hash is on the network and not archived. */
export async function codeExists(network: Network, wasmHash: string): Promise<boolean> {
  const key = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, 'hex') }),
  );
  const server = rpcServer(network);
  const [found, latest] = await Promise.all([server.getLedgerEntries(key), server.getLatestLedger()]);
  const entry = found.entries[0];
  if (!entry) return false;
  return entry.liveUntilLedgerSeq === undefined || entry.liveUntilLedgerSeq > latest.sequence;
}

/**
 * The hash of the code a contract runs, as hex. Undefined when nothing is
 * deployed at the address or it is not a contract with code of its own (a
 * Stellar asset contract has none). It is read from the contract's own
 * entry on the ledger, so it is the code that would run now.
 */
export async function contractCodeHash(network: Network, contractId: string): Promise<string | undefined> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
  const entry = (await rpcServer(network).getLedgerEntries(key)).entries[0];
  if (!entry) return undefined;
  // The entry in the plain form the Stellar SDK prints it in.
  const plain = JSON.parse(
    JSON.stringify(entry.val, (_, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)),
  ) as { contract_data?: { val?: { contract_instance?: { executable?: { wasm?: unknown } } } } };
  const wasm = plain.contract_data?.val?.contract_instance?.executable?.wasm;
  return typeof wasm === 'string' && /^[0-9a-f]{64}$/.test(wasm) ? wasm : undefined;
}

/** The number of the most recent closed ledger. */
export async function latestLedger(network: Network): Promise<number> {
  return (await rpcServer(network).getLatestLedger()).sequence;
}
