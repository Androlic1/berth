#![no_std]
//! An account that a passkey signs for.
//!
//! Berth asks the owner of an account to authorize what is done with it. The
//! owner is usually a wallet's key. This contract is an owner for someone
//! with no wallet: it holds the public key of one passkey (a P-256 key that
//! lives in a phone or a computer and is unlocked by a fingerprint or a
//! face), and authorizes exactly what that passkey signed.
//!
//! It holds no money and has no other function. Nobody can change its key
//! and its code cannot be replaced: a lost passkey is a lost owner, as a lost
//! wallet key is.
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    symbol_short, Bytes, BytesN, Env, Symbol, Vec,
};

const KEY: Symbol = symbol_short!("key");
const VERIFIED: Symbol = symbol_short!("verified");
const SITE: Symbol = symbol_short!("site");

/// A conservative ledger count for one day (5 second ledgers).
const DAY: u32 = 17_280;
/// Every use keeps the account alive for this long, once less than `KEEP_BELOW` is left.
const KEEP_FOR: u32 = 60 * DAY;
const KEEP_BELOW: u32 = 30 * DAY;

/// What a passkey returns when it signs, as WebAuthn defines it.
#[contracttype]
#[derive(Clone)]
pub struct Signature {
    /// The authenticator's own data: which site, whether the person was present.
    pub authenticator_data: Bytes,
    /// What the browser says was signed; it names the challenge.
    pub client_data_json: Bytes,
    /// The P-256 signature, r then s, with s in the lower half.
    pub signature: BytesN<64>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// What the browser says was signed is not this authorization.
    WrongChallenge = 1,
    /// The authenticator does not say that a person was present.
    NobodyPresent = 2,
    /// This account asks for a fingerprint, a face or a PIN, and the authenticator does not say it checked one.
    NotVerified = 3,
    /// The signature was made for another site than the one this account was made on.
    WrongSite = 4,
}

#[contract]
pub struct PasskeyAccount;

#[contractimpl]
impl PasskeyAccount {
    /// `key` is the passkey's public key: 65 bytes, uncompressed.
    ///
    /// With `verified`, every signature must say that the authenticator
    /// checked who the person is (a fingerprint, a face or a PIN), so that a
    /// phone or a security key in somebody else's hands signs nothing. An
    /// authenticator that cannot check that needs an account made without it.
    ///
    /// `site` is the SHA-256 of the site's name the passkey was made on (its
    /// relying party id), which the authenticator puts first in everything it
    /// signs. Every signature must carry it.
    /// None of the three can be changed afterwards.
    pub fn __constructor(env: Env, key: BytesN<65>, verified: bool, site: BytesN<32>) {
        env.storage().instance().set(&KEY, &key);
        env.storage().instance().set(&SITE, &site);
        env.storage().instance().set(&VERIFIED, &verified);
    }

    /// The hash of the site's name every signature must carry.
    pub fn site(env: Env) -> BytesN<32> {
        env.storage().instance().get(&SITE).unwrap()
    }

    /// Whether every signature must say that the person was verified.
    pub fn verified(env: Env) -> bool {
        env.storage().instance().get(&VERIFIED).unwrap()
    }

    /// The passkey's public key.
    pub fn key(env: Env) -> BytesN<65> {
        env.storage().instance().get(&KEY).unwrap()
    }
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/// How the browser opens what it signed for a signature: fixed by WebAuthn.
const OPENING: &[u8] = b"{\"type\":\"webauthn.get\",\"challenge\":\"";

/// 32 bytes in base64url without padding: 43 characters.
fn base64url(bytes: &[u8; 32]) -> [u8; 43] {
    let mut out = [0u8; 43];
    let mut o = 0;
    let mut i = 0;
    while i < 30 {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8) | bytes[i + 2] as u32;
        out[o] = ALPHABET[(n >> 18) as usize & 63];
        out[o + 1] = ALPHABET[(n >> 12) as usize & 63];
        out[o + 2] = ALPHABET[(n >> 6) as usize & 63];
        out[o + 3] = ALPHABET[n as usize & 63];
        o += 4;
        i += 3;
    }
    let n = ((bytes[30] as u32) << 16) | ((bytes[31] as u32) << 8);
    out[40] = ALPHABET[(n >> 18) as usize & 63];
    out[41] = ALPHABET[(n >> 12) as usize & 63];
    out[42] = ALPHABET[(n >> 6) as usize & 63];
    out
}

#[contractimpl]
impl CustomAccountInterface for PasskeyAccount {
    type Signature = Signature;
    type Error = Error;

    /// Passes only if the passkey signed this very authorization.
    ///
    /// A passkey signs `authenticator_data || sha256(client_data_json)`, and
    /// the browser puts the challenge it was given into `client_data_json`.
    /// So the check is: the challenge named there is `payload`, a person was
    /// present (and verified, if this account asks for it), and the signature
    /// over the two is the passkey's.
    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        payload: Hash<32>,
        signature: Signature,
        _contexts: Vec<Context>,
    ) -> Result<(), Error> {
        // The browser writes `{"type":"webauthn.get","challenge":"<payload>",` first, always in this order.
        let challenge = base64url(&payload.to_array());
        let mut expected = Bytes::from_slice(&env, OPENING);
        expected.extend_from_array(&challenge);
        expected.push_back(b'"');
        let said = &signature.client_data_json;
        if said.len() <= expected.len() || said.slice(0..expected.len()) != expected {
            return Err(Error::WrongChallenge);
        }
        // Byte 32 of the authenticator's data holds its flags; bit 0 says a person was present.
        // The first 32 bytes of the authenticator's data are the hash of the site it signed for.
        let site: BytesN<32> = env.storage().instance().get(&SITE).unwrap();
        let data = &signature.authenticator_data;
        if data.len() < 37 || data.slice(0..32) != Bytes::from_array(&env, &site.to_array()) {
            return Err(Error::WrongSite);
        }
        // Bit 2 says the authenticator verified who that person is.
        let flags = match signature.authenticator_data.get(32) {
            Some(flags) if flags & 1 == 1 => flags,
            _ => return Err(Error::NobodyPresent),
        };
        let verified: bool = env.storage().instance().get(&VERIFIED).unwrap();
        if verified && flags & 4 == 0 {
            return Err(Error::NotVerified);
        }
        let mut signed = signature.authenticator_data.clone();
        signed.extend_from_array(&env.crypto().sha256(said).to_array());
        let key: BytesN<65> = env.storage().instance().get(&KEY).unwrap();
        // Fails the whole call if the signature is not this key's.
        env.crypto()
            .secp256r1_verify(&key, &env.crypto().sha256(&signed), &signature.signature);
        // An account that is used stays on the ledger; one left alone for months can be restored by anyone.
        let most = env.storage().max_ttl();
        env.storage()
            .instance()
            .extend_ttl(KEEP_BELOW.min(most), KEEP_FOR.min(most));
        Ok(())
    }
}

#[cfg(test)]
mod test;
