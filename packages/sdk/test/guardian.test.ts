import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import {
  GuardianAction,
  decodeGuardianProof,
  encodeGuardianProof,
  guardianProof,
  guardianKey,
  guardianKeyHash,
  guardianMessage,
  recoverPayload,
  setGuardianPayload,
  signGuardianMessage,
  upgradePayload,
  verifyGuardianSignature,
} from '../src/index.js';

const CONTRACT = 'CAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSBFLM';
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

test('the guardian message is laid out as the contract lays it out', () => {
  // The same vector as `the_guardian_message_is_laid_out_as_documented` in the contract's tests.
  const message = guardianMessage({
    networkPassphrase: Networks.TESTNET,
    contractId: CONTRACT,
    action: GuardianAction.Upgrade,
    nonce: 0,
    payload: upgradePayload('ab'.repeat(32)),
  });
  const id = Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0')).join('');
  assert.equal(
    hex(message),
    hex(new TextEncoder().encode('berth guardian v1')) +
      'cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd472' +
      '0000001200000001' +
      id +
      '01' +
      '00000000' +
      'ab'.repeat(32),
  );
  assert.equal(message.length, 126);
});

test('a key made from a seed is the key the contract tests make from it', () => {
  // The hash the contract reports for the key of seed 7, 7, 7, … in its tests.
  const key = guardianKey(new Uint8Array(32).fill(7));
  assert.equal(key.publicKey.length, 1952);
  assert.equal(
    guardianKeyHash(key.publicKey),
    'd3a1e51ecf491b79ca7691bd269271f8d8e8d94313a6abcc6c8ae8bc34b5f9aa',
  );
  assert.notEqual(hex(guardianKey().seed), hex(guardianKey().seed));
  assert.throws(() => guardianKey(new Uint8Array(31)), /32 bytes/);
});

test('a signature fits one message and one key', () => {
  const key = guardianKey(new Uint8Array(32).fill(1));
  const other = guardianKey(new Uint8Array(32).fill(2));
  const parts = {
    networkPassphrase: Networks.TESTNET,
    contractId: CONTRACT,
    action: GuardianAction.Upgrade,
    nonce: 4,
    payload: upgradePayload('11'.repeat(32)),
  };
  const message = guardianMessage(parts);
  const signature = signGuardianMessage(key.seed, message);
  assert.equal(signature.length, 3309);
  assert.ok(verifyGuardianSignature(key.publicKey, message, signature));
  assert.ok(!verifyGuardianSignature(other.publicKey, message, signature));
  for (const changed of [
    { ...parts, nonce: 5 },
    { ...parts, action: GuardianAction.Recover },
    { ...parts, networkPassphrase: Networks.PUBLIC },
    { ...parts, contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAK3IM'.slice(0, 56) },
    { ...parts, payload: upgradePayload('12'.repeat(32)) },
  ]) {
    let different: Uint8Array;
    try {
      different = guardianMessage(changed);
    } catch {
      continue;
    }
    assert.notEqual(hex(different), hex(message));
    assert.ok(!verifyGuardianSignature(key.publicKey, different, signature));
  }
  assert.ok(!verifyGuardianSignature(key.publicKey, message, signature.slice(1)));
});

test('payloads say what is being signed for', () => {
  const key = guardianKey(new Uint8Array(32).fill(7));
  const set = setGuardianPayload(key.publicKey, 17_280);
  assert.equal(hex(set), guardianKeyHash(key.publicKey) + '00004380');
  assert.equal(hex(setGuardianPayload(null, 0)), '00'.repeat(36));
  assert.throws(() => setGuardianPayload(null, -1), /whole number/);
  assert.throws(() => upgradePayload('abcd'), /32 bytes/);
  assert.throws(() => upgradePayload('zz'), /hex/);
  const admin = Keypair.random().publicKey();
  const recover = recoverPayload(admin);
  assert.equal(hex(recover.slice(0, 12)), '000000120000000000000000');
  assert.equal(recover.length, 44);
  assert.throws(() => recoverPayload('nobody'));
  assert.throws(
    () =>
      guardianMessage({
        networkPassphrase: Networks.TESTNET,
        contractId: admin,
        action: GuardianAction.Recover,
        nonce: 0,
        payload: recover,
      }),
    /contract/,
  );
});

test('a proof carries the key with the signature and survives being written down', () => {
  const key = guardianKey(new Uint8Array(32).fill(3));
  const message = guardianMessage({
    networkPassphrase: Networks.TESTNET,
    contractId: CONTRACT,
    action: GuardianAction.Recover,
    nonce: 0,
    payload: recoverPayload(Keypair.random().publicKey()),
  });
  const proof = guardianProof(key.seed, message);
  assert.equal(hex(proof.key), hex(key.publicKey));
  assert.ok(verifyGuardianSignature(proof.key, message, proof.signature));
  const text = encodeGuardianProof(proof);
  assert.equal(text.length, 2 * (1952 + 3309));
  const back = decodeGuardianProof(`${text}\n`);
  assert.equal(hex(back.key), hex(proof.key));
  assert.equal(hex(back.signature), hex(proof.signature));
  assert.throws(() => decodeGuardianProof(text.slice(2)), /bytes/);
  assert.throws(() => decodeGuardianProof('not hex'), /hex/);
  assert.throws(() => encodeGuardianProof({ key: proof.key, signature: proof.signature.slice(1) }), /bytes/);
});
