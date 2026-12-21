import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { Address, hash } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';

/**
 * The guardian key: a second key over a Berth contract, of a kind a quantum
 * computer is not known to break (ML-DSA-65, FIPS 204), verified by the
 * ledger itself since Protocol 30.
 *
 * While one is set, the contract's code is replaced only with the admin's
 * signature and the guardian's together, and the guardian alone can move
 * the admin role to a new address after a delay. The guardian key never
 * signs a transaction and needs no account: it signs a short message, which
 * anyone can then send. It can be kept on a machine that is never online.
 */

/** Bytes of the pieces, as the standard fixes them. */
export const GUARDIAN_SEED_BYTES = 32;
export const GUARDIAN_KEY_BYTES = 1952;
export const GUARDIAN_SIGNATURE_BYTES = 3309;

/** The longest delay a guardian can have: 30 days of ledgers. */
export const MAX_RECOVERY_DELAY = 30 * 17_280;

/** What a guardian signature is for. The numbers are the contract's. */
export const GuardianAction = { Upgrade: 1, SetGuardian: 2, Recover: 3 } as const;
export type GuardianAction = (typeof GuardianAction)[keyof typeof GuardianAction];

const PREFIX = new TextEncoder().encode('berth guardian v1');
const CONTEXT = new TextEncoder().encode('berth');

export interface GuardianKey {
  /** The secret: 32 bytes the whole key is made from. Whoever has it is the guardian. */
  seed: Uint8Array;
  /** The public key the contract stores, 1952 bytes. */
  publicKey: Uint8Array;
}

/** Makes a guardian key, from the given seed or from fresh randomness. */
export function guardianKey(seed?: Uint8Array): GuardianKey {
  const from = seed ?? crypto.getRandomValues(new Uint8Array(GUARDIAN_SEED_BYTES));
  if (from.length !== GUARDIAN_SEED_BYTES) {
    throw new Error(`a guardian seed is ${GUARDIAN_SEED_BYTES} bytes, not ${from.length}`);
  }
  return { seed: Uint8Array.from(from), publicKey: ml_dsa65.keygen(from).publicKey };
}

/** The SHA-256 of a guardian public key in hex: how the contract names it. */
export function guardianKeyHash(publicKey: Uint8Array): string {
  return Buffer.from(hash(Buffer.from(checked(publicKey, GUARDIAN_KEY_BYTES, 'guardian key')))).toString(
    'hex',
  );
}

/** What is signed for replacing the code with the code of this hash. */
export function upgradePayload(wasmHash: string | Uint8Array): Uint8Array {
  return checked(bytes(wasmHash, 'code hash'), 32, 'code hash');
}

/** What is signed for putting `newKey` in as guardian, or `null` for removing the guardian. */
export function setGuardianPayload(newKey: Uint8Array | null, delayLedgers: number): Uint8Array {
  const out = new Uint8Array(36);
  if (newKey) out.set(Buffer.from(guardianKeyHash(newKey), 'hex'), 0);
  new DataView(out.buffer).setUint32(32, u32(delayLedgers, 'delay'), false);
  return out;
}

/** What is signed for moving the admin role to `newAdmin`. */
export function recoverPayload(newAdmin: string): Uint8Array {
  return Uint8Array.from(Address.fromString(newAdmin).toScVal().toXDR());
}

export interface GuardianMessageParts {
  networkPassphrase: string;
  contractId: string;
  action: GuardianAction;
  /** The number the contract expects next; `guardian()` gives it. */
  nonce: number;
  payload: Uint8Array;
}

/**
 * The exact bytes a guardian signs. The network, the contract, the action
 * and a number used once are all part of them, so a signature fits one
 * action on one contract on one network, once.
 */
export function guardianMessage(parts: GuardianMessageParts): Uint8Array {
  const network = hash(Buffer.from(parts.networkPassphrase));
  const contract = Address.fromString(parts.contractId);
  if (!parts.contractId.startsWith('C')) throw new Error('a guardian message names a contract (C…)');
  const address = contract.toScVal().toXDR();
  const nonce = new Uint8Array(4);
  new DataView(nonce.buffer).setUint32(0, u32(parts.nonce, 'nonce'), false);
  return Uint8Array.from(
    Buffer.concat([PREFIX, network, address, Uint8Array.of(parts.action), nonce, parts.payload]),
  );
}

/** The guardian's word on one action: its public key and its signature over the message for it. */
export interface GuardianProof {
  key: Uint8Array;
  signature: Uint8Array;
}

/**
 * Signs a guardian message with the key made from `seed` and gives the
 * public key with it, which is what the contract asks for: it keeps only
 * the key's hash.
 */
export function guardianProof(seed: Uint8Array, message: Uint8Array): GuardianProof {
  return { key: guardianKey(seed).publicKey, signature: signGuardianMessage(seed, message) };
}

/** A proof as one line of hex, key first: how it travels from the machine that signs to the one that sends. */
export function encodeGuardianProof(proof: GuardianProof): string {
  checked(proof.key, GUARDIAN_KEY_BYTES, 'guardian key');
  checked(proof.signature, GUARDIAN_SIGNATURE_BYTES, 'guardian signature');
  return Buffer.concat([proof.key, proof.signature]).toString('hex');
}

/** Reads a proof written by `encodeGuardianProof`. */
export function decodeGuardianProof(text: string): GuardianProof {
  const all = bytes(text.trim(), 'guardian proof');
  checked(all, GUARDIAN_KEY_BYTES + GUARDIAN_SIGNATURE_BYTES, 'guardian proof');
  return { key: all.slice(0, GUARDIAN_KEY_BYTES), signature: all.slice(GUARDIAN_KEY_BYTES) };
}

/** Signs a guardian message with the key made from `seed`. */
export function signGuardianMessage(seed: Uint8Array, message: Uint8Array): Uint8Array {
  const { secretKey } = ml_dsa65.keygen(checked(seed, GUARDIAN_SEED_BYTES, 'guardian seed'));
  return ml_dsa65.sign(message, secretKey, { context: CONTEXT });
}

/** Whether `signature` is the signature of `publicKey` over `message`, as the contract would find. */
export function verifyGuardianSignature(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  if (publicKey.length !== GUARDIAN_KEY_BYTES || signature.length !== GUARDIAN_SIGNATURE_BYTES) return false;
  try {
    return ml_dsa65.verify(signature, message, publicKey, { context: CONTEXT });
  } catch {
    return false;
  }
}

/** The contract did not accept a guardian signature. Nothing changed. */
export class GuardianSignatureError extends Error {
  constructor() {
    super(
      'the guardian signature was not accepted: it is for another action, contract or network, or it was used already. Nothing changed',
    );
    this.name = 'GuardianSignatureError';
  }
}

function bytes(value: string | Uint8Array, what: string): Uint8Array {
  if (typeof value !== 'string') return value;
  if (!/^([0-9a-f]{2})*$/i.test(value)) throw new Error(`the ${what} is not written in hex`);
  return Uint8Array.from(Buffer.from(value, 'hex'));
}

function checked(value: Uint8Array, length: number, what: string): Uint8Array {
  if (value.length !== length) throw new Error(`a ${what} is ${length} bytes, not ${value.length}`);
  return value;
}

function u32(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new Error(`the ${what} is a whole number from 0 to 4294967295`);
  }
  return value;
}
