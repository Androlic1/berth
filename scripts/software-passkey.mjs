// A passkey made in software, the way an authenticator holds one, for the scripts that run on testnet.
import { createHash, generateKeyPairSync, randomBytes, sign as ecdsaSign } from 'node:crypto';
import { passkeyPublicKeyFromSpki, passkeySignatureFromDer } from '@berth/sdk';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest();

/** A passkey as an authenticator holds it: a P-256 key that signs what WebAuthn says it signs. */
export function softwarePasskey(origin = 'https://berth.example') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = randomBytes(32);
  let counter = 0;
  return {
    id,
    publicKey: passkeyPublicKeyFromSpki(publicKey.export({ type: 'spki', format: 'der' })),
    // `flags` 0x05: a person was present and was verified; 0x01: present only, as with a bare touch.
    sign: async (challenge, flags = 0x05) => {
      counter += 1;
      const authenticatorData = Buffer.concat([
        sha256(new URL(origin).hostname),
        Buffer.from([flags]),
        Buffer.from([0, 0, 0, counter]),
      ]);
      const clientDataJSON = Buffer.from(
        JSON.stringify({
          type: 'webauthn.get',
          challenge: Buffer.from(challenge).toString('base64url'),
          origin,
          crossOrigin: false,
        }),
      );
      const der = ecdsaSign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey);
      return { authenticatorData, clientDataJSON, signature: passkeySignatureFromDer(der) };
    },
  };
}
