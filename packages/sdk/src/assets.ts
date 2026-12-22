import {
  Account,
  Asset,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { rpcServer, type Network } from './networks.js';
import { pricedAgain } from './priced.js';

/**
 * Helpers for classic Stellar assets (a code and an issuer, such as a
 * stablecoin) and the contract each one has on the network. Berth itself
 * only ever sees the contract; these are for setting an asset up and for
 * moving it between ordinary wallets.
 */

/** A classic asset by code and issuer. */
export interface AssetRef {
  code: string;
  /** The issuing `G...` address. */
  issuer: string;
}

/** What an asset's contract says about itself. */
export interface AssetInfo {
  /** The asset code, or `XLM` for the native asset. */
  code: string;
  /** The issuing `G...` address. The native asset and tokens that are not classic assets have none. */
  issuer?: string;
}

const toAsset = (asset: AssetRef) => new Asset(asset.code, asset.issuer);

/** The address of the asset's contract on a network. It is fixed by the asset, deployed or not. */
export function assetContractId(network: Network, asset: AssetRef): string {
  return toAsset(asset).contractId(network.networkPassphrase);
}

/**
 * Reads the text a Stellar asset contract returns from `name()`:
 * `native` for XLM and `CODE:ISSUER` for every other asset. Returns
 * undefined for anything else, such as the name of a custom token.
 */
export function parseAssetName(name: string): AssetInfo | undefined {
  if (name === 'native') return { code: 'XLM' };
  const match = /^([A-Za-z0-9]{1,12}):(G[A-Z2-7]{55})$/.exec(name);
  return match ? { code: match[1]!, issuer: match[2]! } : undefined;
}

/**
 * The operation with which `account` agrees to hold the asset. Without it
 * a wallet can neither receive nor send the asset. A `limit` of `'0'`
 * removes the trustline again.
 */
export function trustlineOperation(asset: AssetRef, account?: string, limit?: string): xdr.Operation {
  return Operation.changeTrust({ asset: toAsset(asset), limit, source: account });
}

/**
 * A classic payment of the asset. `amount` is in the asset's smallest
 * unit, like every amount in this library. Paid by the issuer it creates
 * new units; paid to the issuer it destroys them.
 */
export function assetPaymentOperation(options: {
  asset: AssetRef;
  /** The paying account. Defaults to the transaction's source. */
  from?: string;
  to: string;
  amount: bigint;
}): xdr.Operation {
  return Operation.payment({
    asset: toAsset(options.asset),
    destination: options.to,
    amount: classicAmount(options.amount),
    source: options.from,
  });
}

/** The operation that deploys the asset's contract. It must be the only operation of its transaction. */
export function assetContractOperation(asset: AssetRef): xdr.Operation {
  return Operation.createStellarAssetContract({ asset: toAsset(asset) });
}

/** Smallest units as the decimal text classic operations take, e.g. `12.5000000`. */
export function classicAmount(units: bigint): string {
  if (units <= 0n) throw new Error(`not a positive amount: ${units}`);
  // Classic amounts are 64-bit signed numbers.
  if (units >= 1n << 63n) throw new Error(`too large for a classic amount: ${units}`);
  const digits = units.toString().padStart(8, '0');
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`;
}

/**
 * Builds a transaction of classic operations, ready to sign. Every account
 * an operation names as its source has to sign as well as `source`.
 */
export function buildClassicTransaction(options: {
  network: Network;
  /** The account that pays the fee, with its current sequence number. */
  source: Account;
  operations: xdr.Operation[];
}): Transaction {
  if (options.operations.length === 0) throw new Error('a transaction needs an operation');
  const builder = new TransactionBuilder(options.source, {
    // Per operation, and a ceiling: the network charges what the ledger asks.
    fee: '10000',
    networkPassphrase: options.network.networkPassphrase,
  });
  for (const operation of options.operations) builder.addOperation(operation);
  return builder.setTimeout(120).build();
}

/**
 * Sends classic operations in one transaction and waits for it. All of
 * them happen or none does. `signers[0]` pays the fee; the others sign for
 * the operations that name them as source. Returns the transaction hash.
 */
export async function sendClassic(options: {
  network: Network;
  signers: Keypair[];
  operations: xdr.Operation[];
}): Promise<string> {
  const { network, signers } = options;
  const payer = signers[0];
  if (!payer) throw new Error('a transaction needs a signer');
  const server = rpcServer(network);
  const tx = buildClassicTransaction({
    network,
    source: await server.getAccount(payer.publicKey()),
    operations: options.operations,
  });
  tx.sign(...signers);
  return submit(server, tx, 'transaction');
}

/** Lets `account` hold the asset. Returns the transaction hash. */
export function addTrustline(options: {
  network: Network;
  account: Keypair;
  asset: AssetRef;
}): Promise<string> {
  return sendClassic({
    network: options.network,
    signers: [options.account],
    operations: [trustlineOperation(options.asset)],
  });
}

/** A classic payment of the asset from a key held here. Returns the transaction hash. */
export function payAsset(options: {
  network: Network;
  signer: Keypair;
  asset: AssetRef;
  to: string;
  amount: bigint;
}): Promise<string> {
  return sendClassic({
    network: options.network,
    signers: [options.signer],
    operations: [assetPaymentOperation(options)],
  });
}

/** True when the asset's contract is deployed on the network. */
export async function assetContractExists(network: Network, asset: AssetRef): Promise<boolean> {
  // The entry that holds the contract itself.
  const key = new Contract(assetContractId(network, asset)).getFootprint();
  return (await rpcServer(network).getLedgerEntries(key)).entries.length > 0;
}

/**
 * Makes sure the asset's contract is on the network, deploying it when it
 * is not. Anyone may deploy it; `source` only pays. Returns the contract
 * address and the hash of the deployment, if this call made one.
 */
export async function ensureAssetContract(options: {
  network: Network;
  /** Pays for the deployment. */
  source: Keypair;
  asset: AssetRef;
}): Promise<{ contractId: string; hash?: string }> {
  const { network, source, asset } = options;
  const contractId = assetContractId(network, asset);
  if (await assetContractExists(network, asset)) return { contractId };
  const server = rpcServer(network);
  try {
    const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), {
      fee: '1000000',
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(assetContractOperation(asset))
      .setTimeout(120)
      .build();
    const prepared = await pricedAgain(server, tx);
    prepared.sign(source);
    return { contractId, hash: await submit(server, prepared, 'asset contract deployment') };
  } catch (error) {
    // Someone else may have deployed it in the meantime, which is just as good.
    if (await assetContractExists(network, asset)) return { contractId };
    throw error;
  }
}

/**
 * Asks a token contract which asset it is. Undefined when the contract is
 * not a Stellar asset contract or cannot be read.
 *
 * Any contract can answer `name()` with `native` or with the code and
 * issuer of an asset that is not its own. The address of an asset's
 * contract follows from the asset, so the answer is believed only when it
 * leads back to the contract that gave it.
 */
export async function assetInfo(network: Network, token: string): Promise<AssetInfo | undefined> {
  // A simulation is never submitted, so its source account does not have to exist.
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), {
    fee: '100',
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(new Contract(token).call('name'))
    .setTimeout(30)
    .build();
  const sim = await rpcServer(network).simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) return undefined;
  const name: unknown = scValToNative(sim.result.retval);
  return typeof name === 'string' ? assetNamed(network, token, name) : undefined;
}

/** The asset `name` describes, if `token` is that asset's own contract. */
export function assetNamed(network: Network, token: string, name: string): AssetInfo | undefined {
  const claimed = parseAssetName(name);
  if (!claimed) return undefined;
  try {
    const own = claimed.issuer
      ? assetContractId(network, { code: claimed.code, issuer: claimed.issuer })
      : Asset.native().contractId(network.networkPassphrase);
    return own === token ? claimed : undefined;
  } catch {
    // A code or issuer that is no asset at all.
    return undefined;
  }
}

async function submit(server: rpc.Server, tx: Transaction, what: string): Promise<string> {
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') {
    throw new Error(`${what} rejected: ${JSON.stringify(sent.errorResult ?? sent.status)}`);
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`${what} ${sent.hash} ended as ${final.status}`);
  }
  return sent.hash;
}
