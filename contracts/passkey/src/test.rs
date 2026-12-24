extern crate std;

use super::*;
use p256::ecdsa::{signature::Signer, Signature as P256Signature, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    testutils::{storage::Instance as _, BytesN as _, Ledger as _},
    vec, IntoVal,
};
use std::{format, string::String};

fn b64(bytes: &[u8; 32]) -> String {
    String::from_utf8(base64url(bytes).to_vec()).unwrap()
}

struct Setup {
    env: Env,
    account: soroban_sdk::Address,
    passkey: SigningKey,
}

/// The hash of the site's name the test passkey was made on.
const SITE: [u8; 32] = [3u8; 32];

fn setup() -> Setup {
    setup_with(false)
}

fn setup_with(verified: bool) -> Setup {
    let env = Env::default();
    let passkey = SigningKey::from_slice(&[7u8; 32]).unwrap();
    let public = passkey.verifying_key().to_encoded_point(false);
    let key = BytesN::<65>::from_array(&env, public.as_bytes().try_into().unwrap());
    let account = env.register(
        PasskeyAccount,
        (key, verified, BytesN::<32>::from_array(&env, &SITE)),
    );
    Setup {
        env,
        account,
        passkey,
    }
}

/// What a browser and an authenticator would return for this challenge.
fn signed(
    s: &Setup,
    key: &SigningKey,
    challenge: &[u8; 32],
    flags: u8,
    json: Option<String>,
) -> Signature {
    let mut authenticator_data = [0u8; 37];
    authenticator_data[..32].copy_from_slice(&SITE);
    authenticator_data[32] = flags;
    let json = json.unwrap_or_else(|| {
        format!(
            "{{\"type\":\"webauthn.get\",\"challenge\":\"{}\",\"origin\":\"https://example.org\",\"crossOrigin\":false}}",
            b64(challenge)
        )
    });
    let mut message = authenticator_data.to_vec();
    message.extend_from_slice(&Sha256::digest(json.as_bytes()));
    let signature: P256Signature = key.sign(&message);
    let signature = signature.normalize_s().unwrap_or(signature);
    Signature {
        authenticator_data: Bytes::from_slice(&s.env, &authenticator_data),
        client_data_json: Bytes::from_slice(&s.env, json.as_bytes()),
        signature: BytesN::from_array(&s.env, &signature.to_bytes().into()),
    }
}

fn check(
    s: &Setup,
    payload: &[u8; 32],
    signature: Signature,
) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
    s.env.try_invoke_contract_check_auth::<Error>(
        &s.account,
        &BytesN::from_array(&s.env, payload),
        signature.into_val(&s.env),
        &vec![&s.env],
    )
}

#[test]
fn the_key_it_was_made_with_is_readable() {
    let s = setup();
    let client = PasskeyAccountClient::new(&s.env, &s.account);
    let public = s.passkey.verifying_key().to_encoded_point(false);
    assert_eq!(client.key().to_array().as_slice(), public.as_bytes());
}

#[test]
fn what_the_passkey_signed_is_authorized() {
    let s = setup();
    let payload = BytesN::<32>::random(&s.env).to_array();
    assert_eq!(
        check(&s, &payload, signed(&s, &s.passkey, &payload, 0x05, None)),
        Ok(())
    );
}

#[test]
fn a_signature_for_another_authorization_is_refused() {
    let s = setup();
    let payload = [1u8; 32];
    let other = [2u8; 32];
    // The passkey signed `other`; it is offered for `payload`.
    assert_eq!(
        check(&s, &payload, signed(&s, &s.passkey, &other, 0x05, None)),
        Err(Ok(Error::WrongChallenge))
    );
}

#[test]
fn another_key_is_refused() {
    let s = setup();
    let payload = [3u8; 32];
    let stranger = SigningKey::from_slice(&[9u8; 32]).unwrap();
    assert!(check(&s, &payload, signed(&s, &stranger, &payload, 0x05, None)).is_err());
}

#[test]
fn a_changed_signature_is_refused() {
    let s = setup();
    let payload = [4u8; 32];
    let mut signature = signed(&s, &s.passkey, &payload, 0x05, None);
    let mut bytes = signature.signature.to_array();
    bytes[10] ^= 1;
    signature.signature = BytesN::from_array(&s.env, &bytes);
    assert!(check(&s, &payload, signature).is_err());
}

#[test]
fn changed_authenticator_data_is_refused() {
    let s = setup();
    let payload = [5u8; 32];
    let mut signature = signed(&s, &s.passkey, &payload, 0x05, None);
    let mut data = [0u8; 37];
    data[32] = 0x05;
    data[36] = 1;
    signature.authenticator_data = Bytes::from_slice(&s.env, &data);
    assert!(check(&s, &payload, signature).is_err());
}

#[test]
fn a_signature_made_for_another_site_is_refused() {
    let s = setup();
    let payload = [10u8; 32];
    // The passkey's own signature, over data that names another site.
    let mut data = [0u8; 37];
    data[..32].copy_from_slice(&[4u8; 32]);
    data[32] = 0x05;
    let good = signed(&s, &s.passkey, &payload, 0x05, None);
    let mut message = data.to_vec();
    let mut json = [0u8; 512];
    let len = good.client_data_json.len() as usize;
    good.client_data_json.copy_into_slice(&mut json[..len]);
    message.extend_from_slice(&Sha256::digest(&json[..len]));
    let signature: P256Signature = s.passkey.sign(&message);
    let signature = signature.normalize_s().unwrap_or(signature);
    let elsewhere = Signature {
        authenticator_data: Bytes::from_slice(&s.env, &data),
        client_data_json: good.client_data_json.clone(),
        signature: BytesN::from_array(&s.env, &signature.to_bytes().into()),
    };
    assert_eq!(check(&s, &payload, elsewhere), Err(Ok(Error::WrongSite)));
    assert_eq!(check(&s, &payload, good), Ok(()));
    assert_eq!(
        PasskeyAccountClient::new(&s.env, &s.account).site(),
        BytesN::from_array(&s.env, &SITE)
    );
}

#[test]
fn an_account_that_asks_for_verification_refuses_a_bare_touch() {
    let s = setup_with(true);
    let payload = [8u8; 32];
    // Present, not verified: a security key that was only touched.
    assert_eq!(
        check(&s, &payload, signed(&s, &s.passkey, &payload, 0x01, None)),
        Err(Ok(Error::NotVerified))
    );
    // Present and verified: a fingerprint, a face or a PIN.
    assert_eq!(
        check(&s, &payload, signed(&s, &s.passkey, &payload, 0x05, None)),
        Ok(())
    );
    assert!(PasskeyAccountClient::new(&s.env, &s.account).verified());
}

#[test]
fn an_account_that_does_not_ask_accepts_a_touch() {
    let s = setup();
    let payload = [9u8; 32];
    assert_eq!(
        check(&s, &payload, signed(&s, &s.passkey, &payload, 0x01, None)),
        Ok(())
    );
    assert!(!PasskeyAccountClient::new(&s.env, &s.account).verified());
}

#[test]
fn a_signature_made_with_nobody_present_is_refused() {
    let s = setup();
    let payload = [6u8; 32];
    assert_eq!(
        check(&s, &payload, signed(&s, &s.passkey, &payload, 0x00, None)),
        Err(Ok(Error::NobodyPresent))
    );
}

#[test]
fn a_challenge_hidden_later_in_the_text_does_not_count() {
    let s = setup();
    let payload = [8u8; 32];
    // The right challenge is there, but not where a browser puts it: a site
    // could have chosen this text, with its own challenge in the real place.
    let json = format!(
        "{{\"type\":\"webauthn.get\",\"challenge\":\"{}\",\"origin\":\"https://x\",\"extra\":\"\\\"challenge\\\":\\\"{}\\\"\"}}",
        b64(&[0u8; 32]),
        b64(&payload)
    );
    assert_eq!(
        check(
            &s,
            &payload,
            signed(&s, &s.passkey, &payload, 0x05, Some(json))
        ),
        Err(Ok(Error::WrongChallenge))
    );
}

#[test]
fn a_registration_cannot_pass_for_a_signature() {
    let s = setup();
    let payload = [10u8; 32];
    let json = format!(
        "{{\"type\":\"webauthn.create\",\"challenge\":\"{}\",\"origin\":\"https://example.org\"}}",
        b64(&payload)
    );
    assert_eq!(
        check(
            &s,
            &payload,
            signed(&s, &s.passkey, &payload, 0x05, Some(json))
        ),
        Err(Ok(Error::WrongChallenge))
    );
}

#[test]
fn base64url_matches_known_values() {
    assert_eq!(
        b64(&[0u8; 32]),
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    );
    assert_eq!(
        b64(&[0xffu8; 32]),
        "__________________________________________8"
    );
    let mut counting = [0u8; 32];
    for (i, b) in counting.iter_mut().enumerate() {
        *b = i as u8;
    }
    assert_eq!(
        b64(&counting),
        "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    );
}

#[test]
fn using_the_account_keeps_it_on_the_ledger() {
    let fresh = || {
        let s = setup();
        s.env
            .ledger()
            .with_mut(|ledger| ledger.max_entry_ttl = 100 * DAY);
        s
    };
    let left = |s: &Setup| {
        s.env
            .as_contract(&s.account, || s.env.storage().instance().get_ttl())
    };
    let payload = [11u8; 32];

    let s = fresh();
    assert!(left(&s) < KEEP_BELOW);
    assert_eq!(
        check(&s, &payload, signed(&s, &s.passkey, &payload, 0x05, None)),
        Ok(())
    );
    assert_eq!(left(&s), KEEP_FOR);

    // A refused signature extends nothing.
    let s = fresh();
    let before = left(&s);
    assert!(check(
        &s,
        &payload,
        signed(&s, &s.passkey, &[12u8; 32], 0x05, None)
    )
    .is_err());
    assert_eq!(left(&s), before);
}
