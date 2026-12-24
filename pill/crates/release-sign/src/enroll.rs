//! Enrolling a YubiKey: what a browser's `navigator.credentials.create`
//! answers, read into a release key, then the key tried once before it is
//! ever shown to anyone. Nothing here trusts the key: it is written into
//! `root.json` by a rotation the present keys sign, never by this program.

use pill_release::webauthn::{check_authenticator_data, check_client_data};
use pill_release::WebAuthnKey;

use crate::cbor::{self, Value};

/// `authenticatorData` says there is a new credential in it.
const FLAG_ATTESTED: u8 = 0x40;
/// It says there are extensions after it.
const FLAG_EXTENSIONS: u8 = 0x80;
/// The key can be copied off the device it is on (0x08), or has been (0x10,
/// which no authenticator may say without the first): a passkey, not a
/// YubiKey's.
const FLAGS_BACKUP: u8 = 0x08 | 0x10;

/// Refuses a key that can leave the hardware it is on. A release key never
/// can: a passkey synced by a phone or a password manager is one that many
/// machines, and a company's servers, hold.
pub fn check_hardware(flags: u8) -> Result<(), String> {
    if flags & FLAGS_BACKUP != 0 {
        return Err("this is a synced passkey, not a security key: use the YubiKey".into());
    }
    Ok(())
}

/// The new key, from the browser's answer to `challenge`: ES256, on this
/// site, touched, with its PIN, on hardware.
pub fn read_new_key(attestation_object: &[u8], client_data: &[u8], challenge: &str, rp_id: &str) -> Result<WebAuthnKey, String> {
    check_client_data(client_data, "webauthn.create", challenge, rp_id).map_err(|e| e.to_string())?;
    let (object, after) = cbor::read(attestation_object)?;
    if !after.is_empty() {
        return Err("bytes after the attestation object".into());
    }
    let auth = object.get(&Value::Text("authData".into())).and_then(Value::bytes).ok_or("the attestation object has no authData")?;
    let flags = check_authenticator_data(auth, rp_id, true).map_err(|e| e.to_string())?;
    check_hardware(flags)?;
    if flags & FLAG_ATTESTED == 0 {
        return Err("the security key gave no new key".into());
    }
    // After the site, flags and counter (37 bytes): the authenticator's
    // model (16), the credential's id behind its length (2), the key.
    let short = || "the new key is cut short".to_owned();
    let new = auth.get(37 + 16..).ok_or_else(short)?;
    let (len, new) = new.split_first_chunk::<2>().ok_or_else(short)?;
    let (id, key) = new.split_at_checked(usize::from(u16::from_be_bytes(*len))).ok_or_else(short)?;
    let (key, after) = cbor::read(key)?;
    let after = if flags & FLAG_EXTENSIONS != 0 {
        let (extensions, after) = cbor::read(after)?;
        if !matches!(extensions, Value::Map(_)) {
            return Err("the new key's extensions are not a map".into());
        }
        after
    } else {
        after
    };
    if !after.is_empty() {
        return Err("bytes after the new key".into());
    }
    // COSE (RFC 9052): kty 1 = EC2 (2), alg 3 = ES256 (-7), crv -1 = P-256
    // (1), x -2, y -3.
    let of = |label: i64| key.get(&Value::Int(label));
    if of(1) != Some(&Value::Int(2)) || of(3) != Some(&Value::Int(-7)) || of(-1) != Some(&Value::Int(1)) {
        return Err("the new key is not an ES256 key (ECDSA on P-256)".into());
    }
    let half = |label: i64| -> Result<[u8; 32], String> { of(label).and_then(Value::bytes).and_then(|b| b.try_into().ok()).ok_or_else(|| "the new key's point is not two numbers of 32 bytes".to_owned()) };
    WebAuthnKey::from_coordinates(rp_id, &half(-2)?, &half(-3)?, Some(id.to_vec())).map_err(|e| e.to_string())
}

/// Whether `id` can name a key in a root and in the installers' block: one
/// plain word.
pub fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}
