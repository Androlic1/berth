import { Buffer } from 'buffer';
import { Address, StrKey, hash, xdr } from '@stellar/stellar-sdk';
import { UnexpectedCodeError } from './errors.js';
import { rpcServer, type Network } from './networks.js';

/**
 * What one operation of a transaction asks of the ledger, as far as
 * contracts go. Arguments are in the JSON form of their XDR, for example
 * `{ address: 'G...' }` or `{ u64: '7' }`.
 */
export type Asked =
  | { does: 'call'; contract: string; fn: string; args: unknown[] }
  /** Creating a contract from code with this SHA-256, by this address with this salt. */
  | { does: 'create'; wasm: string | undefined; deployer: string | undefined; salt: string | undefined }
  | { does: 'other' };

type Json = Record<string, unknown>;
const obj = (value: unknown): Json | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined;

/** An envelope, or the base64 of one, in the JSON form of its XDR. */
function plainOf(envelope: xdr.TransactionEnvelope | string): Json {
  const parsed =
    typeof envelope === 'string' ? xdr.TransactionEnvelope.fromXDR(envelope, 'base64') : envelope;
  return obj(JSON.parse(JSON.stringify(parsed)) as unknown) ?? {};
}

/** The transaction inside an envelope, whether it is a plain one or one whose fee another account pays. */
function transactionOf(envelope: Json): Json | undefined {
  const bumped = obj(obj(obj(envelope.tx_fee_bump)?.tx)?.inner_tx);
  const signed = obj((bumped ?? envelope).tx) ?? obj(envelope.tx_v0);
  return obj(signed?.tx);
}

function operationsOf(envelope: Json): unknown[] {
  const operations = transactionOf(envelope)?.operations;
  return Array.isArray(operations) ? operations : [];
}

/**
 * The SHA-256 of every piece of contract code a built transaction can run.
 *
 * A transaction names in its footprint every ledger entry it touches, the
 * code of each contract it runs among them, and the ledger refuses to run
 * anything else. Stellar asset contracts are built in and have no code
 * entry. So this list is the whole of the code a signature on the
 * transaction can set in motion, even if a contract is upgraded between
 * the moment it was built and the moment it is applied.
 * Undefined when the envelope has no footprint to read.
 */
export function codeRunBy(envelope: xdr.TransactionEnvelope | string): string[] | undefined {
  const footprint = obj(obj(obj(obj(transactionOf(plainOf(envelope))?.ext)?.v1)?.resources)?.footprint);
  const { read_only: readOnly, read_write: readWrite } = footprint ?? {};
  if (!Array.isArray(readOnly) || !Array.isArray(readWrite)) return undefined;
  const hashes = new Set<string>();
  for (const key of [...readOnly, ...readWrite]) {
    const code = obj(obj(key)?.contract_code)?.hash;
    if (typeof code === 'string') hashes.add(code);
  }
  return [...hashes];
}

/**
 * Refuses a built transaction that could run contract code other than the
 * pieces whose SHA-256 are in `allowed`: throws `UnexpectedCodeError`.
 */
export function allowOnlyCode(envelope: xdr.TransactionEnvelope | string, allowed: string[]): void {
  const runs = codeRunBy(envelope);
  if (!runs) throw new UnexpectedCodeError([]);
  const strange = runs.filter((one) => !allowed.includes(one));
  if (strange.length > 0) throw new UnexpectedCodeError(strange);
}

/** The id of the contract that a deployment by `deployer` with `salt` (hex) creates. */
export function contractCreatedBy(network: Network, deployer: string, salt: string): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(network.networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(deployer).toScAddress(),
          salt: Buffer.from(salt, 'hex'),
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}

/** Reads what a signed transaction asks for, from its envelope or the base64 of it. */
export function askedBy(envelope: xdr.TransactionEnvelope | string): Asked[] {
  const plain = plainOf(envelope);
  return operationsOf(plain).map((operation): Asked => {
    const host = obj(obj(obj(obj(operation)?.body)?.invoke_host_function)?.host_function);
    const call = obj(host?.invoke_contract);
    if (call && typeof call.contract_address === 'string' && typeof call.function_name === 'string') {
      return {
        does: 'call',
        contract: call.contract_address,
        fn: call.function_name,
        args: Array.isArray(call.args) ? call.args : [],
      };
    }
    const created = obj(host?.create_contract_v2) ?? obj(host?.create_contract);
    if (created) {
      const wasm = obj(created.executable)?.wasm;
      const from = obj(obj(created.contract_id_preimage)?.address);
      return {
        does: 'create',
        wasm: typeof wasm === 'string' ? wasm : undefined,
        deployer: typeof from?.address === 'string' ? from.address : undefined,
        salt: typeof from?.salt === 'string' ? from.salt : undefined,
      };
    }
    return { does: 'other' };
  });
}

/**
 * Looks a transaction up, on the RPC server and then in Horizon, which
 * keeps history longer. Returns whether it succeeded and what it asked
 * for; `'absent'` when both answered that they have no such transaction;
 * undefined when that could not be found out.
 */
export async function findTransaction(
  network: Network,
  hash: string,
): Promise<{ successful: boolean; asked: Asked[] } | 'absent' | undefined> {
  let missing = false;
  try {
    const seen = await rpcServer(network).getTransaction(hash);
    if (seen.status === 'SUCCESS' || seen.status === 'FAILED') {
      return { successful: seen.status === 'SUCCESS', asked: askedBy(seen.envelopeXdr) };
    }
    missing = seen.status === 'NOT_FOUND';
  } catch {
    // Asked of Horizon below.
  }
  if (!network.horizonUrl) return undefined;
  try {
    const response = await fetch(`${network.horizonUrl}/transactions/${hash}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 404) return missing ? 'absent' : undefined;
    if (!response.ok) return undefined;
    const body = (await response.json()) as { successful?: unknown; envelope_xdr?: unknown };
    if (typeof body.successful !== 'boolean' || typeof body.envelope_xdr !== 'string') return undefined;
    return { successful: body.successful, asked: askedBy(body.envelope_xdr) };
  } catch {
    return undefined;
  }
}

/**
 * Looks a transaction up and reads what it asked for. An RPC keeps about a
 * week of transactions; Horizon keeps them for as long as the network
 * exists, so it is asked when the RPC does not know the hash. Resolves to
 * undefined when neither could say.
 */
export async function readTransaction(
  network: Network,
  hash: string,
): Promise<{ successful: boolean; asked: Asked[] } | undefined> {
  const found = await findTransaction(network, hash);
  return found === 'absent' ? undefined : found;
}

/** The event a claim names: where the deposit is said to be. */
export interface NamedDeposit {
  ledger: number;
  txHash: string;
  opIndex?: number;
  eventIndex?: number;
}

/**
 * The deposit that a call of `attest` or `finalize` of this contract names
 * in its arguments: the ledger it was in and the hash of its transaction.
 * Undefined when the transaction makes no such call.
 */
export function depositNamedBy(asked: Asked[], contractId: string): NamedDeposit | undefined {
  const find = (value: unknown): NamedDeposit | undefined => {
    if (Array.isArray(value)) {
      // An event reference is a map with the entries ledger and tx_hash.
      let ledger: number | undefined;
      let txHash: string | undefined;
      let opIndex: number | undefined;
      let eventIndex: number | undefined;
      for (const item of value) {
        const entry = obj(item);
        const name = obj(entry?.key)?.symbol;
        const val = obj(entry?.val);
        if (name === 'ledger' && typeof val?.u32 === 'number') ledger = val.u32;
        if (name === 'tx_hash' && typeof val?.bytes === 'string') txHash = val.bytes;
        if (name === 'op_index' && typeof val?.u32 === 'number') opIndex = val.u32;
        if (name === 'event_index' && typeof val?.u32 === 'number') eventIndex = val.u32;
      }
      if (ledger !== undefined && txHash !== undefined) return { ledger, txHash, opIndex, eventIndex };
      for (const item of value) {
        const found = find(item);
        if (found) return found;
      }
      return undefined;
    }
    const map = obj(value);
    if (!map) return undefined;
    for (const inner of Object.values(map)) {
      const found = find(inner);
      if (found) return found;
    }
    return undefined;
  };
  for (const one of asked) {
    if (one.does !== 'call' || one.contract !== contractId) continue;
    if (one.fn !== 'attest' && one.fn !== 'finalize') continue;
    const found = find(one.args);
    if (found) return found;
  }
  return undefined;
}
