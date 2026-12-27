import { Buffer } from 'buffer';
import {
  Address,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  authorizeEntry,
  hash as sha256,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { Client } from './bindings.js';
import type { OwnerCall } from './calls.js';
import { contractCreatedBy } from './envelope.js';
import { rethrow } from './errors.js';
import { allowsHttp, rpcServer, INCLUSION_FEE, type Network } from './networks.js';

/**
 * A Berth account for someone with no wallet. Its owner is a small contract
 * (contracts/passkey) that holds the public key of one passkey and
 * authorizes exactly what that passkey signed. The person approves with a
 * fingerprint or a face; a key that is not theirs (`payer`: the merchant's,
 * or one the page makes) only pays the network's fee and can decide nothing.
 */

/** What a passkey returns when it signs, as the contract expects it. */
export interface PasskeyAssertion {
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** The P-256 signature as r then s, 64 bytes, with s in the lower half. */
  signature: Uint8Array;
}

/** Asks the passkey to sign these 32 bytes as its WebAuthn challenge. */
export type PasskeySign = (challenge: Uint8Array) => Promise<PasskeyAssertion>;

/** The order of the P-256 curve, and half of it. */
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const HALF_N = N >> 1n;

const toBig = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).toString('hex') || '0'}`);
const to32 = (value: bigint) => Uint8Array.from(Buffer.from(value.toString(16).padStart(64, '0'), 'hex'));

/**
 * A passkey's signature as browsers return it (ASN.1 DER) turned into the
 * 64 bytes the network checks: r then s, with s moved to the lower half of
 * the curve's order, which is the only form the network accepts.
 */
export function passkeySignatureFromDer(der: Uint8Array): Uint8Array {
  const fail = () => new Error('not a DER signature of two integers');
  let at = 0;
  const byte = () => {
    if (at >= der.length) throw fail();
    return der[at++]!;
  };
  const length = () => {
    const first = byte();
    if (first < 0x80) return first;
    if (first !== 0x81) throw fail();
    return byte();
  };
  const integer = () => {
    if (byte() !== 0x02) throw fail();
    const size = length();
    if (size === 0 || at + size > der.length) throw fail();
    const value = toBig(der.subarray(at, at + size));
    at += size;
    if (value === 0n || value >= N) throw fail();
    return value;
  };
  if (byte() !== 0x30) throw fail();
  if (length() !== der.length - at) throw fail();
  const r = integer();
  let s = integer();
  if (at !== der.length) throw fail();
  if (s > HALF_N) s = N - s;
  const out = new Uint8Array(64);
  out.set(to32(r), 0);
  out.set(to32(s), 32);
  return out;
}

/** The start of every P-256 public key in the form browsers export (SubjectPublicKeyInfo). */
const SPKI_P256 = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');

/** The 65 bytes of a passkey's public key, from what `getPublicKey()` of a new credential returns. */
export function passkeyPublicKeyFromSpki(spki: Uint8Array): Uint8Array {
  const head = Buffer.from(spki.subarray(0, SPKI_P256.length));
  if (spki.length !== SPKI_P256.length + 65 || !head.equals(SPKI_P256) || spki[SPKI_P256.length] !== 0x04) {
    throw new Error('not a P-256 public key: this passkey uses another kind of key');
  }
  return Uint8Array.from(spki.subarray(SPKI_P256.length));
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A public node under load refuses a simulation it would run a moment later; such a request is asked again. */
async function whenFree<T>(ask: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await ask();
    } catch (error) {
      const text = error instanceof Error ? error.message : JSON.stringify(error);
      if (tries >= 4 || !/queue full|retry later|processing limit|rate limit|too many requests/i.test(text))
        throw error;
      await pause(1500 * 2 ** tries);
    }
  }
}

/** Simulates, signs with the fee payer, sends and waits. Returns the hash and what the call returned. */
export async function send(
  network: Network,
  payer: Keypair,
  operation: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation,
  authorize?: (
    entries: xdr.SorobanAuthorizationEntry[],
    latestLedger: number,
  ) => Promise<xdr.SorobanAuthorizationEntry[]>,
): Promise<{ hash: string; returned?: xdr.ScVal }> {
  const server = rpcServer(network);
  const build = async (auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(await server.getAccount(payer.publicKey()), {
      fee: INCLUSION_FEE,
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(operation(auth))
      .setTimeout(120)
      .build();
  const simulated = async (auth?: xdr.SorobanAuthorizationEntry[]) => {
    const tx = await build(auth);
    const sim = await whenFree(() => server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    if (rpc.Api.isSimulationRestore(sim))
      throw new Error('an entry this call needs has expired and must be restored first');
    return { tx, sim };
  };
  // First to learn what must be authorized, then again with the signatures in
  // place, so that the fee and the footprint include checking them.
  let { tx, sim } = await simulated();
  if (authorize) {
    const signed = await authorize(sim.result?.auth ?? [], sim.latestLedger);
    ({ tx, sim } = await simulated(signed));
  }
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(payer);
  const sent = await server.sendTransaction(ready);
  if (sent.status === 'ERROR')
    throw new Error(
      `the network refused the transaction: ${sent.errorResult?.toXDR('base64') ?? 'no reason given'}`,
    );
  for (let tries = 0; tries < 60; tries += 1) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS)
      return { hash: sent.hash, returned: got.returnValue };
    if (got.status === rpc.Api.GetTransactionStatus.FAILED)
      throw new Error(`transaction ${sent.hash} failed on the ledger`);
    await pause(1000);
  }
  throw new Error(`transaction ${sent.hash} was not seen on the ledger within a minute`);
}

/**
 * Makes the account contract for a passkey, unless it is there already.
 * `wasmHash` is the hash of contracts/passkey as uploaded to the network;
 * `publicKey` is the passkey's 65-byte key; `salt` is any 32 bytes, the
 * hash of the credential's id for one account per passkey. The address
 * depends on `payer` and `salt`, so keep it: it is the owner from now on.
 */
export async function deployPasskeyAccount(options: {
  network: Network;
  payer: Keypair;
  wasmHash: string;
  publicKey: Uint8Array;
  /** Have the account refuse a signature made without a fingerprint, a face or a PIN. For a passkey whose device checks one. */
  verified?: boolean;
  /** SHA-256 of the name of the site the passkey was made on (its relying party id): the account takes signatures made for that site only. */
  site: Uint8Array;
  salt: Uint8Array;
}): Promise<{ account: string; hash?: string }> {
  const { network, payer } = options;
  if (options.publicKey.length !== 65 || options.salt.length !== 32 || options.site.length !== 32)
    throw new Error('a passkey account needs a 65-byte key, a 32-byte salt and the 32-byte hash of its site');
  const account = contractCreatedBy(network, payer.publicKey(), Buffer.from(options.salt).toString('hex'));
  try {
    await rpcServer(network).getContractData(account, xdr.ScVal.scvLedgerKeyContractInstance());
    return { account };
  } catch {
    // Not there yet.
  }
  const { hash } = await send(network, payer, () =>
    Operation.createCustomContract({
      address: Address.fromString(payer.publicKey()),
      wasmHash: Buffer.from(options.wasmHash, 'hex'),
      salt: Buffer.from(options.salt),
      constructorArgs: [
        xdr.ScVal.scvBytes(Buffer.from(options.publicKey)),
        xdr.ScVal.scvBool(options.verified === true),
        xdr.ScVal.scvBytes(Buffer.from(options.site)),
      ],
    }),
  );
  return { account, hash };
}

/** The passkey's public key as an account contract holds it, or nothing if `account` is no such contract. */
export async function passkeyOf(network: Network, account: string): Promise<Uint8Array | undefined> {
  try {
    const entry = await rpcServer(network).getContractData(account, xdr.ScVal.scvLedgerKeyContractInstance());
    const data = entry.val;
    if (data.type !== 'contractData') return undefined;
    const instance = data.contractData.val;
    if (instance.type !== 'scvContractInstance') return undefined;
    for (const one of instance.instance.storage ?? []) {
      if (
        one.key.type === 'scvSymbol' &&
        Buffer.from(one.key.sym.bytes).toString() === 'key' &&
        one.val.type === 'scvBytes'
      ) {
        return Uint8Array.from(one.val.bytes.value);
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** The assertion as the contract's `Signature` type: a map with its fields in order. */
export function signatureValue(assertion: PasskeyAssertion): xdr.ScVal {
  if (assertion.signature.length !== 64) throw new Error('a passkey signature is 64 bytes');
  const field = (name: string, bytes: Uint8Array) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: xdr.ScVal.scvBytes(Buffer.from(bytes)) });
  return xdr.ScVal.scvMap([
    field('authenticator_data', assertion.authenticatorData),
    field('client_data_json', assertion.clientDataJSON),
    field('signature', assertion.signature),
  ]);
}

/**
 * Makes one call of a Berth contract as the owner of an account, where the
 * owner is a passkey account. The passkey signs the authorization; `payer`
 * signs the transaction and pays its fee, and has no say in what happens.
 * Returns the transaction and, for `open_account` and `subscribe`, the new
 * account's id or the subscription's number.
 */
export async function callAsPasskey(options: {
  network: Network;
  contractId: string;
  /** Pays the fee. Any funded key. */
  payer: Keypair;
  /** The passkey account: the owner the contract expects. */
  account: string;
  sign: PasskeySign;
  call: OwnerCall;
  /** Ledgers the signature stays good for. About five minutes unless given. */
  validForLedgers?: number;
}): Promise<{ hash: string; value?: bigint | number }> {
  const { network, contractId, payer, account, call } = options;
  const client = new Client({
    contractId,
    rpcUrl: network.rpcUrl,
    allowHttp: allowsHttp(network),
    networkPassphrase: network.networkPassphrase,
  });
  const args = (() => {
    switch (call.call) {
      case 'open_account':
        return { owner: account };
      case 'deposit':
        return { from: account, to: call.to, token: call.token, amount: call.amount };
      case 'subscribe':
        return {
          payer: call.payer,
          terms: {
            merchant: call.merchant,
            token: call.token,
            limit: call.limit,
            period: BigInt(call.periodSeconds),
            max_total: call.maxTotal ?? 0n,
            expires_at: call.expiresAt ?? 0n,
          },
        };
      case 'cancel_subscription':
        return { caller: account, payer: call.payer, number: call.number };
      case 'withdraw':
        return { id: call.id, token: call.token, to: call.to, amount: call.amount };
    }
  })();
  const values = client.spec.funcArgsToScVals(call.call, args);
  try {
    const { hash, returned } = await send(
      network,
      payer,
      (auth) =>
        Operation.invokeContractFunction({ contract: contractId, function: call.call, args: values, auth }),
      async (entries, latestLedger) => {
        const validUntil = latestLedger + (options.validForLedgers ?? 60);
        const signed: xdr.SorobanAuthorizationEntry[] = [];
        for (const entry of entries) {
          const credentials = entry.credentials;
          const mine =
            credentials.type !== 'sorobanCredentialsSourceAccount' &&
            credentials.type !== 'sorobanCredentialsAddressWithDelegates' &&
            Address.fromScAddress(credentials.value.address).toString() === account;
          if (!mine) {
            signed.push(entry);
            continue;
          }
          // The Stellar SDK builds what is signed (it differs by the kind of credentials);
          // the passkey signs those 32 bytes as its challenge.
          signed.push(
            await authorizeEntry(
              entry,
              async (_, payload) => ({
                signatureScVal: signatureValue(await options.sign(payload)),
                address: account,
              }),
              validUntil,
              network.networkPassphrase,
              account,
            ),
          );
        }
        return signed;
      },
    );
    if (!returned || (call.call !== 'open_account' && call.call !== 'subscribe')) return { hash };
    // Both return Result<number, Error>; a failure would have failed the transaction.
    const native = client.spec.funcResToNative(call.call, returned) as
      { unwrap?: () => bigint | number } | bigint | number;
    const value =
      typeof native === 'object' && native !== null && native.unwrap
        ? native.unwrap()
        : (native as bigint | number);
    return { hash, value };
  } catch (error) {
    return rethrow(error);
  }
}
