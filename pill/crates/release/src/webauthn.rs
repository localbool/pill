//! WebAuthn signatures: a release signed on a YubiKey through a browser
//! (`pill-release-sign`), beside [`crate::sshsig`]'s `ssh-keygen -Y`.
//!
//! The key is a FIDO2 ES256 (ECDSA P-256, SHA-256) credential. A root names
//! it in [`crate::root::RootKey::key`] as one line, beside the OpenSSH ones:
//!
//! ```text
//! webauthn-es256 <rp_id> <spki_der_base64> [<credential_id_base64url>]
//! ```
//!
//! What the YubiKey signs is `authenticatorData || SHA256(clientDataJSON)`.
//! The message is bound to it by the challenge inside `clientDataJSON`:
//!
//! ```text
//! base64url(SHA256("pill-webauthn-v1\0" || namespace || "\0" || SHA256(message)))
//! ```
//!
//! so a signature for one namespace or message is never taken for another.
//! `authenticatorData` holds the hash of the site it was made on (`rp_id`)
//! and the flags that say the key was touched and its PIN given.
//!
//! A P-256 signature has two valid forms, `s` and `n - s`, and a YubiKey
//! makes either. Both are taken, as OpenSSL and .NET take them: `s` is
//! normalised before the check. Its encoding is strict DER all the same.
//!
//! The same checks, in the same terms, are in `install.sh` (`webauthn_ok`)
//! and `install.ps1` (`Test-WebAuthn`); `tests/webauthn.rs` holds the three
//! to one set of vectors.

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use p256::ecdsa::signature::{Signer as _, Verifier as _};
use p256::ecdsa::{DerSignature, Signature, SigningKey, VerifyingKey};
use serde::de::{Deserializer, Error as _, MapAccess, Visitor};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::sshsig::{FLAG_USER_PRESENT, FLAG_USER_VERIFIED};
use crate::Error;

/// The first word of a WebAuthn key's line in a root.
pub const KEY_KIND: &str = "webauthn-es256";
/// The first and last lines of an armored signature.
pub const BEGIN: &str = "-----BEGIN PILL WEBAUTHN SIGNATURE-----";
pub const END: &str = "-----END PILL WEBAUTHN SIGNATURE-----";
/// What every challenge's hash starts with.
pub const CHALLENGE_DOMAIN: &[u8; 17] = b"pill-webauthn-v1\0";
/// The length of an uncompressed P-256 key's SubjectPublicKeyInfo.
pub const SPKI_LEN: usize = 91;
/// All of it but the point: SEQUENCE { { ecPublicKey, prime256v1 }, BIT
/// STRING }. The point (`04 || X || Y`) follows.
const SPKI_PREFIX: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];
/// `authenticatorData` at its shortest: the site's hash, flags, counter.
const AUTH_MIN: usize = 37;
/// More than any authenticator or browser writes; a longer one is refused
/// before it is decoded further. The installers hold the same limit.
const PART_MAX: usize = 4096;

/// A WebAuthn ES256 release key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WebAuthnKey {
    pub rp_id: String,
    /// The key's canonical SubjectPublicKeyInfo.
    pub spki: [u8; SPKI_LEN],
    /// What a browser needs to ask this YubiKey for a signature. No part of
    /// what the key is: neither the check nor the fingerprint reads it.
    pub credential_id: Option<Vec<u8>>,
}

fn malformed(what: impl Into<String>) -> Error {
    Error::Malformed(what.into())
}

fn refused(what: impl Into<String>) -> Error {
    Error::BadSignature(what.into())
}

/// Whether a root's key line is a WebAuthn key's.
pub fn is_webauthn(line: &str) -> bool {
    line.split_whitespace().next() == Some(KEY_KIND)
}

/// Whether `text` is an armored WebAuthn signature, by its first line.
pub fn is_armored(text: &str) -> bool {
    text.starts_with(BEGIN)
}

/// Whether `rp_id` is a host name as a root may hold one: lowercase ASCII
/// letters, digits, `.` and `-`, neither first nor last a mark.
pub fn valid_rp_id(rp_id: &str) -> bool {
    let word = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    let bytes = rp_id.as_bytes();
    matches!((bytes.first(), bytes.last()), (Some(first), Some(last)) if word(*first) && word(*last))
        && bytes.len() <= 253
        && bytes.iter().all(|b| word(*b) || matches!(b, b'.' | b'-'))
}

fn valid_namespace(namespace: &str) -> bool {
    !namespace.is_empty() && namespace.bytes().all(|b| b.is_ascii_graphic())
}

/// Checks an SPKI is exactly an uncompressed P-256 key's, its point on the
/// curve.
fn check_spki(spki: &[u8]) -> Result<([u8; SPKI_LEN], VerifyingKey), Error> {
    let spki: [u8; SPKI_LEN] = spki.try_into().map_err(|_| malformed(format!("a WebAuthn key of {} bytes, not {SPKI_LEN}", spki.len())))?;
    let point = spki.strip_prefix(&SPKI_PREFIX).filter(|p| p[0] == 0x04).ok_or_else(|| malformed("a WebAuthn key that is not an uncompressed P-256 key"))?;
    let key = VerifyingKey::from_sec1_bytes(point).map_err(|_| malformed("a WebAuthn key that is not a point on P-256"))?;
    Ok((spki, key))
}

impl WebAuthnKey {
    /// A key from its point's two coordinates, as a browser's credential
    /// gives them.
    pub fn from_coordinates(rp_id: &str, x: &[u8; 32], y: &[u8; 32], credential_id: Option<Vec<u8>>) -> Result<WebAuthnKey, Error> {
        let mut spki = SPKI_PREFIX.to_vec();
        spki.push(0x04);
        spki.extend_from_slice(x);
        spki.extend_from_slice(y);
        let key = WebAuthnKey { rp_id: rp_id.to_owned(), spki: check_spki(&spki)?.0, credential_id };
        // Held to every rule a root's line is.
        WebAuthnKey::parse(&key.to_line())
    }

    /// Reads a root's line. Only the one way of writing a key is taken, so
    /// two lines are the same key exactly when they say so.
    pub fn parse(line: &str) -> Result<WebAuthnKey, Error> {
        let words: Vec<&str> = line.split(' ').collect();
        let (rp_id, spki, id) = match words.as_slice() {
            [KEY_KIND, rp_id, spki] => (*rp_id, *spki, None),
            [KEY_KIND, rp_id, spki, id] => (*rp_id, *spki, Some(*id)),
            _ => return Err(malformed(format!("a WebAuthn key is `{KEY_KIND} <rp_id> <key> [<credential id>]`"))),
        };
        if !valid_rp_id(rp_id) {
            return Err(malformed("a WebAuthn key's rp_id is not a lowercase host name"));
        }
        let spki = STANDARD.decode(spki).map_err(|err| malformed(format!("a WebAuthn key's base64: {err}")))?;
        let (spki, _) = check_spki(&spki)?;
        let credential_id = match id {
            Some(id) => {
                let id = URL_SAFE_NO_PAD.decode(id).map_err(|err| malformed(format!("a WebAuthn key's credential id: {err}")))?;
                if id.is_empty() || id.len() > 1024 {
                    return Err(malformed("a WebAuthn key's credential id is not 1 to 1024 bytes"));
                }
                Some(id)
            }
            None => None,
        };
        Ok(WebAuthnKey { rp_id: rp_id.to_owned(), spki, credential_id })
    }

    /// The key as a root holds it.
    pub fn to_line(&self) -> String {
        let mut line = format!("{KEY_KIND} {} {}", self.rp_id, self.spki_base64());
        if let Some(id) = &self.credential_id {
            line.push(' ');
            line.push_str(&URL_SAFE_NO_PAD.encode(id));
        }
        line
    }

    pub fn spki_base64(&self) -> String {
        STANDARD.encode(self.spki)
    }

    /// `SHA256:…` over the key and the site it is for: what a root revokes.
    pub fn fingerprint(&self) -> String {
        fingerprint(&self.rp_id, &self.spki)
    }
}

fn fingerprint(rp_id: &str, spki: &[u8; SPKI_LEN]) -> String {
    let mut hash = Sha256::new();
    hash.update(KEY_KIND.as_bytes());
    hash.update([0]);
    hash.update(rp_id.as_bytes());
    hash.update([0]);
    hash.update(spki);
    format!("SHA256:{}", STANDARD_NO_PAD.encode(hash.finalize()))
}

/// The challenge a browser is given to sign `message` under `namespace`.
pub fn challenge(namespace: &str, message: &[u8]) -> Result<[u8; 32], Error> {
    if !valid_namespace(namespace) {
        return Err(malformed("a namespace is one word of ASCII"));
    }
    let mut hash = Sha256::new();
    hash.update(CHALLENGE_DOMAIN);
    hash.update(namespace.as_bytes());
    hash.update([0]);
    hash.update(Sha256::digest(message));
    Ok(hash.finalize().into())
}

/// [`challenge`], as `clientDataJSON` says it.
pub fn challenge_text(namespace: &str, message: &[u8]) -> Result<String, Error> {
    Ok(URL_SAFE_NO_PAD.encode(challenge(namespace, message)?))
}

/// The parts of `clientDataJSON` a check reads. Any other member is let be
/// (browsers add some to see that readers do), but none of these may be said
/// twice: two readers could each take another.
#[derive(Debug, Default, PartialEq, Eq)]
struct ClientData {
    kind: Option<String>,
    challenge: Option<String>,
    origin: Option<String>,
    cross_origin: Option<bool>,
}

impl<'de> Deserialize<'de> for ClientData {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<ClientData, D::Error> {
        struct Members;
        impl<'de> Visitor<'de> for Members {
            type Value = ClientData;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<ClientData, A::Error> {
                fn once<T, E: serde::de::Error>(slot: &mut Option<T>, name: &str, value: T) -> Result<(), E> {
                    match slot.replace(value) {
                        None => Ok(()),
                        Some(_) => Err(E::custom(format!("`{name}` twice"))),
                    }
                }
                let mut out = ClientData::default();
                while let Some(name) = map.next_key::<String>()? {
                    match name.as_str() {
                        "type" => once(&mut out.kind, &name, map.next_value()?)?,
                        "challenge" => once(&mut out.challenge, &name, map.next_value()?)?,
                        "origin" => once(&mut out.origin, &name, map.next_value()?)?,
                        "crossOrigin" => once(&mut out.cross_origin, &name, map.next_value()?)?,
                        _ => {
                            map.next_value::<serde_json::Value>().map_err(A::Error::custom)?;
                        }
                    }
                }
                Ok(out)
            }
        }
        deserializer.deserialize_map(Members)
    }
}

/// Checks `clientDataJSON`: of `kind` (`webauthn.get`, `webauthn.create`),
/// for `challenge`, on `https://<rp_id>` itself and not framed by another.
pub fn check_client_data(client: &[u8], kind: &str, challenge: &str, rp_id: &str) -> Result<(), Error> {
    let text = std::str::from_utf8(client).map_err(|_| refused("clientDataJSON is not UTF-8"))?;
    let said: ClientData = serde_json::from_str(text).map_err(|err| refused(format!("clientDataJSON: {err}")))?;
    if said.kind.as_deref() != Some(kind) {
        return Err(refused(format!("clientDataJSON is not a `{kind}`")));
    }
    if said.origin.as_deref() != Some(format!("https://{rp_id}").as_str()) {
        return Err(refused(format!("it was not made on https://{rp_id}")));
    }
    if said.challenge.as_deref() != Some(challenge) {
        return Err(refused("it was made for something else (another challenge)"));
    }
    if said.cross_origin == Some(true) {
        return Err(refused("it was made in a page framed by another site"));
    }
    Ok(())
}

/// Checks `authenticatorData`'s site and flags, and answers the flags.
pub fn check_authenticator_data(auth: &[u8], rp_id: &str, require_uv: bool) -> Result<u8, Error> {
    if auth.len() < AUTH_MIN {
        return Err(refused("authenticatorData is cut short"));
    }
    if auth[..32] != Sha256::digest(rp_id.as_bytes())[..] {
        return Err(refused(format!("authenticatorData is not {rp_id}'s")));
    }
    let flags = auth[32];
    if flags & FLAG_USER_PRESENT == 0 {
        return Err(refused("the YubiKey was not touched for this signature"));
    }
    if require_uv && flags & FLAG_USER_VERIFIED == 0 {
        return Err(refused("the YubiKey's PIN was not given for this signature"));
    }
    Ok(flags)
}

/// A WebAuthn signature: who signed, under which namespace, and the parts
/// the browser answered with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WebAuthnSig {
    pub namespace: String,
    pub rp_id: String,
    pub spki: [u8; SPKI_LEN],
    pub authenticator_data: Vec<u8>,
    /// The browser's exact bytes: they are what was signed.
    pub client_data: Vec<u8>,
    /// DER.
    pub signature: Vec<u8>,
}

impl WebAuthnSig {
    /// Reads an armored signature. Only the exact text
    /// [`WebAuthnSig::to_armored`] writes is taken: every line, in order,
    /// once, and nothing before or after.
    pub fn parse_armored(text: &str) -> Result<WebAuthnSig, Error> {
        let not = || malformed("not a WebAuthn signature in its one layout");
        // Bounded before anything is decoded: three parts and the rest.
        if text.len() > 3 * PART_MAX * 4 / 3 + 1024 {
            return Err(malformed("a WebAuthn signature too long to be one"));
        }
        let lines: Vec<&str> = text.split('\n').collect();
        let [BEGIN, "v=1", "alg=ES256", ns, rp, key, auth, client, sig, END, ""] = lines.as_slice() else {
            return Err(not());
        };
        let of = |line: &'_ str, name: &str| line.strip_prefix(name).map(str::to_owned).ok_or_else(not);
        let part = |line: &str, name: &str| -> Result<Vec<u8>, Error> {
            let bytes = URL_SAFE_NO_PAD.decode(of(line, name)?).map_err(|err| malformed(format!("a WebAuthn signature's `{name}`: {err}")))?;
            if bytes.is_empty() || bytes.len() > PART_MAX {
                return Err(malformed(format!("a WebAuthn signature's `{name}` is {} bytes", bytes.len())));
            }
            Ok(bytes)
        };
        let spki = STANDARD.decode(of(key, "pub=")?).map_err(|err| malformed(format!("a WebAuthn signature's key: {err}")))?;
        let sig = WebAuthnSig {
            namespace: of(ns, "ns=")?,
            rp_id: of(rp, "rp=")?,
            spki: check_spki(&spki)?.0,
            authenticator_data: part(auth, "auth=")?,
            client_data: part(client, "client=")?,
            signature: part(sig, "sig=")?,
        };
        if !valid_namespace(&sig.namespace) || !valid_rp_id(&sig.rp_id) || sig.to_armored() != text {
            return Err(not());
        }
        Ok(sig)
    }

    pub fn to_armored(&self) -> String {
        format!(
            "{BEGIN}\nv=1\nalg=ES256\nns={}\nrp={}\npub={}\nauth={}\nclient={}\nsig={}\n{END}\n",
            self.namespace,
            self.rp_id,
            STANDARD.encode(self.spki),
            URL_SAFE_NO_PAD.encode(&self.authenticator_data),
            URL_SAFE_NO_PAD.encode(&self.client_data),
            URL_SAFE_NO_PAD.encode(&self.signature),
        )
    }

    /// The fingerprint of the key it says it is by.
    pub fn fingerprint(&self) -> String {
        fingerprint(&self.rp_id, &self.spki)
    }

    /// Whether `key` is the key it says it is by.
    pub fn is_by(&self, key: &WebAuthnKey) -> bool {
        self.rp_id == key.rp_id && self.spki == key.spki
    }

    /// Checks that this signature is over `message` under `namespace`, by
    /// its own key. Says nothing of whether the key is trusted: that is
    /// [`crate::root::Root::check`]'s.
    pub fn verify(&self, message: &[u8], namespace: &str, require_uv: bool) -> Result<(), Error> {
        if self.namespace != namespace {
            return Err(refused(format!("signed for `{}`, not `{namespace}`", self.namespace)));
        }
        if !valid_rp_id(&self.rp_id) {
            return Err(malformed("a WebAuthn signature's rp_id is not a lowercase host name"));
        }
        check_authenticator_data(&self.authenticator_data, &self.rp_id, require_uv)?;
        check_client_data(&self.client_data, "webauthn.get", &challenge_text(namespace, message)?, &self.rp_id)?;
        let (_, key) = check_spki(&self.spki)?;
        let signature = strict_der(&self.signature)?;
        key.verify(&signed_bytes(&self.authenticator_data, &self.client_data), &signature).map_err(|_| refused("the signature does not match"))
    }
}

/// Reads a DER signature, its one encoding alone, with `s` made the lower of
/// its two forms.
fn strict_der(der: &[u8]) -> Result<Signature, Error> {
    let not = |_| refused("not a DER ECDSA signature");
    let sig = Signature::try_from(DerSignature::from_bytes(der).map_err(not)?).map_err(not)?;
    // Whatever the reader lets by, only what it would write is taken.
    if sig.to_der().as_bytes() != der {
        return Err(refused("not a DER ECDSA signature in its one encoding"));
    }
    Ok(sig.normalize_s().unwrap_or(sig))
}

fn signed_bytes(auth: &[u8], client: &[u8]) -> Vec<u8> {
    let mut out = auth.to_vec();
    out.extend_from_slice(&Sha256::digest(client));
    out
}

/// The `clientDataJSON` a browser writes for `challenge`, for the tests.
pub fn client_data_for_tests(kind: &str, challenge: &str, rp_id: &str) -> Vec<u8> {
    format!("{{\"type\":\"{kind}\",\"challenge\":\"{challenge}\",\"origin\":\"https://{rp_id}\",\"crossOrigin\":false}}").into_bytes()
}

/// `authenticatorData` with nothing after the counter, for the tests.
pub fn authenticator_data_for_tests(rp_id: &str, flags: u8, counter: u32) -> Vec<u8> {
    let mut out = Sha256::digest(rp_id.as_bytes()).to_vec();
    out.push(flags);
    out.extend_from_slice(&counter.to_be_bytes());
    out
}

/// Signs the parts given as a YubiKey would, whatever they say: for the
/// tests alone, never for a release. `high_s` picks which of the two forms
/// of `s` comes out.
pub fn sign_parts_for_tests(key: &SigningKey, rp_id: &str, namespace: &str, auth: &[u8], client: &[u8], high_s: bool) -> WebAuthnSig {
    let made: Signature = key.sign(&signed_bytes(auth, client));
    let low = made.normalize_s().unwrap_or(made);
    let sig = if high_s { Signature::from_scalars(low.r().to_bytes(), (-*low.s()).to_bytes()).expect("-s is in range") } else { low };
    let mut spki = SPKI_PREFIX.to_vec();
    spki.extend_from_slice(key.verifying_key().to_encoded_point(false).as_bytes());
    WebAuthnSig {
        namespace: namespace.to_owned(),
        rp_id: rp_id.to_owned(),
        spki: spki.try_into().expect("a P-256 key is 91 bytes"),
        authenticator_data: auth.to_vec(),
        client_data: client.to_vec(),
        signature: sig.to_der().as_bytes().to_vec(),
    }
}

/// Signs `message` under `namespace` as a YubiKey and a browser on
/// `https://<rp_id>` would ([`sign_parts_for_tests`]).
pub fn sign_webauthn_for_tests(key: &SigningKey, rp_id: &str, flags: u8, message: &[u8], namespace: &str, high_s: bool) -> WebAuthnSig {
    let challenge = challenge_text(namespace, message).expect("a namespace");
    let client = client_data_for_tests("webauthn.get", &challenge, rp_id);
    sign_parts_for_tests(key, rp_id, namespace, &authenticator_data_for_tests(rp_id, flags, 7), &client, high_s)
}
