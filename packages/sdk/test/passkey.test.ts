import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { test } from 'node:test';
import { passkeyPublicKeyFromSpki, passkeySignatureFromDer } from '../src/index.js';

/** The order of P-256. */
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const big = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
const p256 = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });

/** A DER signature of the two integers given, as an authenticator would return it. */
function der(r: bigint, s: bigint): Uint8Array {
  const integer = (value: bigint) => {
    let hex = value.toString(16);
    if (hex.length % 2) hex = `0${hex}`;
    if (parseInt(hex.slice(0, 2), 16) >= 0x80) hex = `00${hex}`;
    return Buffer.concat([Buffer.from([0x02, hex.length / 2]), Buffer.from(hex, 'hex')]);
  };
  const body = Buffer.concat([integer(r), integer(s)]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}

/** The two integers of a DER signature, read the plain way. */
function derIntegers(signature: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let at = 2;
  for (let i = 0; i < 2; i += 1) {
    const size = signature[at + 1]!;
    out.push(signature.subarray(at + 2, at + 2 + size));
    at += 2 + size;
  }
  return out;
}

test('a passkey signature becomes r then s, with s in the lower half, and still verifies', () => {
  const { privateKey, publicKey } = p256();
  let high = 0;
  for (let i = 0; i < 60; i += 1) {
    const message = Buffer.from(`message ${i}`);
    const signature = sign('sha256', message, privateKey);
    const raw = passkeySignatureFromDer(signature);
    assert.equal(raw.length, 64);
    const s = big(raw.subarray(32));
    assert.ok(s > 0n && s <= N >> 1n, 's is in the lower half');
    // It verifies as it is: a mirrored s is as good a signature as the one that was made.
    assert.ok(verify('sha256', message, { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw));
    // r is untouched; s is the one signed or its mirror.
    const made = big(derIntegers(signature)[1]!);
    assert.equal(big(raw.subarray(0, 32)), big(derIntegers(signature)[0]!));
    assert.ok(s === made || s === N - made);
    const original = made;
    if (original !== s) high += 1;
  }
  // Half of all signatures come with s in the upper half; some of sixty did.
  assert.ok(high > 0, 'some signatures had to be mirrored');
});

test('known integers come out in place, padded to 32 bytes each', () => {
  const raw = passkeySignatureFromDer(der(1n, 2n));
  assert.equal(Buffer.from(raw).toString('hex'), `${'00'.repeat(31)}01${'00'.repeat(31)}02`);
  // s just above the half is mirrored to just below; s at the half stays.
  const half = N >> 1n;
  assert.equal(big(passkeySignatureFromDer(der(5n, half + 1n)).subarray(32)), half);
  assert.equal(big(passkeySignatureFromDer(der(5n, half)).subarray(32)), half);
  assert.equal(big(passkeySignatureFromDer(der(N - 1n, N - 1n)).subarray(0, 32)), N - 1n);
  assert.equal(big(passkeySignatureFromDer(der(N - 1n, N - 1n)).subarray(32)), 1n);
});

test('what is not a signature of two integers on the curve is refused', () => {
  const good = Buffer.from(der(7n, 9n));
  const refused = (bytes: Uint8Array) =>
    assert.throws(() => passkeySignatureFromDer(bytes), /not a DER signature/);
  refused(new Uint8Array());
  refused(good.subarray(0, good.length - 1));
  refused(Buffer.concat([good, Buffer.from([0])]));
  refused(Buffer.from([0x31, ...good.subarray(1)]));
  refused(Buffer.from([0x30, 6, 0x03, 1, 7, 0x02, 1, 9]));
  refused(Buffer.from([0x30, 4, 0x02, 0, 0x02, 0]));
  refused(der(0n, 9n));
  refused(der(7n, 0n));
  refused(der(N, 9n));
  refused(der(7n, N));
  // A length that claims more than is there.
  refused(Buffer.from([0x30, 6, 0x02, 9, 7, 0x02, 1, 9]));
});

test('the public key of a passkey is read from what the browser exports', () => {
  const { publicKey } = p256();
  const key = passkeyPublicKeyFromSpki(publicKey.export({ type: 'spki', format: 'der' }));
  assert.equal(key.length, 65);
  assert.equal(key[0], 4);
  const jwk = publicKey.export({ format: 'jwk' });
  assert.equal(Buffer.from(key.subarray(1, 33)).toString('base64url'), jwk.x);
  assert.equal(Buffer.from(key.subarray(33)).toString('base64url'), jwk.y);
  // Round trip: the 65 bytes are the same key.
  const again = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
  assert.ok(again.equals(publicKey));
});

test('a key of another kind is refused, not misread', () => {
  const other = (options: Parameters<typeof generateKeyPairSync>[1], kind: 'ec' | 'ed25519' = 'ec') =>
    (generateKeyPairSync as (kind: string, options: unknown) => ReturnType<typeof p256>)(
      kind,
      options,
    ).publicKey.export({
      type: 'spki',
      format: 'der',
    });
  for (const spki of [
    other({ namedCurve: 'P-384' }),
    other({ namedCurve: 'secp256k1' }),
    other({}, 'ed25519'),
  ]) {
    assert.throws(() => passkeyPublicKeyFromSpki(spki), /not a P-256 public key/);
  }
  assert.throws(() => passkeyPublicKeyFromSpki(new Uint8Array(91)), /not a P-256 public key/);
});
