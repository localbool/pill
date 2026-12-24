//! SSH signatures, as `ssh-keygen -Y sign` makes them and `ssh-keygen -Y
//! verify` checks them (OpenSSH's `PROTOCOL.sshsig`).
//!
//! Two kinds of key are read:
//!
//! - `ssh-ed25519`: a plain Ed25519 key. The test keys are these, and a
//!   signature by one is made here too ([`sign_ed25519`]) so the tests sign
//!   what `install.sh` then checks with stock `ssh-keygen`.
//! - `sk-ssh-ed25519@openssh.com`: an Ed25519 key that never leaves a
//!   YubiKey (FIDO2). The key signs `sha256(application) || flags ||
//!   counter || sha256(signed data)`, and the flags say whether the key was
//!   touched (user presence) and whether its PIN was given (user
//!   verification). A release key must have been touched; one pinned with
//!   `require_uv` must also have had its PIN.
//!
//! Nothing here reads a private key from a YubiKey: signing with one is
//! `ssh-keygen -Y sign -f <key handle>`, which asks for the touch and PIN.

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine as _;
use ed25519_dalek::{Signature, Signer as _, SigningKey, VerifyingKey};
use sha2::{Digest, Sha256, Sha512};

use crate::Error;

const MAGIC: &[u8; 6] = b"SSHSIG";
pub(crate) const BEGIN: &str = "-----BEGIN SSH SIGNATURE-----";
pub(crate) const END: &str = "-----END SSH SIGNATURE-----";
const ED25519: &str = "ssh-ed25519";
const SK_ED25519: &str = "sk-ssh-ed25519@openssh.com";

/// The FIDO flag a touch sets.
pub const FLAG_USER_PRESENT: u8 = 0x01;
/// The FIDO flag a PIN (or a fingerprint) sets.
pub const FLAG_USER_VERIFIED: u8 = 0x04;

/// A public key, by kind.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PublicKey {
    Ed25519([u8; 32]),
    /// A YubiKey's: its Ed25519 key and the FIDO application (`ssh:`).
    SkEd25519 { key: [u8; 32], application: String },
}

impl PublicKey {
    /// Reads `ssh-ed25519 AAAA… comment` (an `authorized_keys` line, or a
    /// `.pub` file's).
    pub fn parse_openssh(text: &str) -> Result<PublicKey, Error> {
        let mut words = text.split_whitespace();
        let kind = words.next().ok_or_else(|| Error::Malformed("an empty public key".into()))?;
        let blob = words.next().ok_or_else(|| Error::Malformed(format!("`{kind}` with no key after it")))?;
        let blob = STANDARD.decode(blob).map_err(|err| Error::Malformed(format!("a public key's base64: {err}")))?;
        let key = PublicKey::from_blob(&blob)?;
        if key.kind() != kind {
            return Err(Error::Malformed(format!("a key said to be `{kind}` is `{}`", key.kind())));
        }
        Ok(key)
    }

    /// Reads the SSH wire form of a key.
    pub fn from_blob(blob: &[u8]) -> Result<PublicKey, Error> {
        let mut r = Reader(blob);
        let kind = r.string()?;
        let key = match kind {
            k if k == ED25519.as_bytes() => PublicKey::Ed25519(r.key32()?),
            k if k == SK_ED25519.as_bytes() => {
                let key = r.key32()?;
                let application = String::from_utf8(r.string()?.to_vec()).map_err(|_| Error::Malformed("a key's application is not text".into()))?;
                PublicKey::SkEd25519 { key, application }
            }
            other => return Err(Error::Malformed(format!("keys of kind `{}` are not taken", String::from_utf8_lossy(other)))),
        };
        if !r.0.is_empty() {
            return Err(Error::Malformed("bytes after a public key".into()));
        }
        Ok(key)
    }

    pub fn kind(&self) -> &'static str {
        match self {
            PublicKey::Ed25519(_) => ED25519,
            PublicKey::SkEd25519 { .. } => SK_ED25519,
        }
    }

    /// The SSH wire form.
    pub fn blob(&self) -> Vec<u8> {
        let mut out = Vec::new();
        put_string(&mut out, self.kind().as_bytes());
        match self {
            PublicKey::Ed25519(key) => put_string(&mut out, key),
            PublicKey::SkEd25519 { key, application } => {
                put_string(&mut out, key);
                put_string(&mut out, application.as_bytes());
            }
        }
        out
    }

    /// `ssh-ed25519 AAAA…`, without a comment.
    pub fn to_openssh(&self) -> String {
        format!("{} {}", self.kind(), STANDARD.encode(self.blob()))
    }

    /// `SHA256:…`, as `ssh-keygen -l` shows it.
    pub fn fingerprint(&self) -> String {
        format!("SHA256:{}", STANDARD_NO_PAD.encode(Sha256::digest(self.blob())))
    }

    fn ed25519(&self) -> Result<VerifyingKey, Error> {
        let raw = match self {
            PublicKey::Ed25519(key) | PublicKey::SkEd25519 { key, .. } => key,
        };
        VerifyingKey::from_bytes(raw).map_err(|_| Error::Malformed("not an Ed25519 point".into()))
    }
}

/// What a signature says once it is read: who signed, under which
/// namespace, and the signature itself.
#[derive(Clone, Debug)]
pub struct SshSig {
    pub key: PublicKey,
    pub namespace: String,
    pub hash: HashAlg,
    sig: Vec<u8>,
    /// FIDO flags and counter, for a YubiKey's signature.
    pub sk: Option<(u8, u32)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HashAlg {
    Sha256,
    Sha512,
}

impl HashAlg {
    fn name(self) -> &'static str {
        match self {
            HashAlg::Sha256 => "sha256",
            HashAlg::Sha512 => "sha512",
        }
    }

    fn digest(self, message: &[u8]) -> Vec<u8> {
        match self {
            HashAlg::Sha256 => Sha256::digest(message).to_vec(),
            HashAlg::Sha512 => Sha512::digest(message).to_vec(),
        }
    }
}

impl SshSig {
    /// Reads an armored signature (`-----BEGIN SSH SIGNATURE-----`).
    pub fn parse_armored(text: &str) -> Result<SshSig, Error> {
        let text = text.trim();
        let body = text
            .strip_prefix(BEGIN)
            .and_then(|rest| rest.strip_suffix(END))
            .ok_or_else(|| Error::Malformed("not an SSH signature (no BEGIN/END SSH SIGNATURE lines)".into()))?;
        let b64: String = body.chars().filter(|c| !c.is_whitespace()).collect();
        let blob = STANDARD.decode(b64).map_err(|err| Error::Malformed(format!("a signature's base64: {err}")))?;
        SshSig::from_blob(&blob)
    }

    fn from_blob(blob: &[u8]) -> Result<SshSig, Error> {
        let mut r = Reader(blob);
        if r.take(6)? != MAGIC {
            return Err(Error::Malformed("an SSH signature without its SSHSIG mark".into()));
        }
        if r.u32()? != 1 {
            return Err(Error::Malformed("an SSH signature of a version other than 1".into()));
        }
        let key = PublicKey::from_blob(r.string()?)?;
        let namespace = String::from_utf8(r.string()?.to_vec()).map_err(|_| Error::Malformed("a namespace that is not text".into()))?;
        // Signed over as empty ([`signed_data`]): anything here is outside
        // the signature.
        if !r.string()?.is_empty() {
            return Err(Error::Malformed("an SSH signature with its reserved field filled".into()));
        }
        let hash = match r.string()? {
            b"sha256" => HashAlg::Sha256,
            b"sha512" => HashAlg::Sha512,
            other => return Err(Error::Malformed(format!("the hash `{}` is not taken", String::from_utf8_lossy(other)))),
        };
        let mut s = Reader(r.string()?);
        let kind = s.string()?;
        if kind != key.kind().as_bytes() {
            return Err(Error::Malformed("a signature whose kind is not its key's".into()));
        }
        let sig = s.string()?.to_vec();
        let sk = match key {
            PublicKey::SkEd25519 { .. } => Some((s.u8()?, s.u32()?)),
            PublicKey::Ed25519(_) => None,
        };
        if !r.0.is_empty() || !s.0.is_empty() {
            return Err(Error::Malformed("bytes after a signature".into()));
        }
        Ok(SshSig { key, namespace, hash, sig, sk })
    }

    /// Checks that this signature is over `message` under `namespace`, by
    /// its own key. Says nothing of whether the key is trusted: that is
    /// [`crate::root::Root::check`]'s.
    pub fn verify(&self, message: &[u8], namespace: &str, require_uv: bool) -> Result<(), Error> {
        if self.namespace != namespace {
            return Err(Error::BadSignature(format!("signed for `{}`, not `{namespace}`", self.namespace)));
        }
        let signed = signed_data(namespace, self.hash, message);
        let sig = Signature::from_slice(&self.sig).map_err(|_| Error::BadSignature("not an Ed25519 signature".into()))?;
        let key = self.key.ed25519()?;
        // Strict: no small-order keys or malleable signatures.
        match (&self.key, self.sk) {
            (PublicKey::Ed25519(_), None) => key.verify_strict(&signed, &sig).map_err(|_| Error::BadSignature("the signature does not match".into())),
            (PublicKey::SkEd25519 { application, .. }, Some((flags, counter))) => {
                if flags & FLAG_USER_PRESENT == 0 {
                    return Err(Error::BadSignature("the YubiKey was not touched for this signature".into()));
                }
                if require_uv && flags & FLAG_USER_VERIFIED == 0 {
                    return Err(Error::BadSignature("the YubiKey's PIN was not given for this signature".into()));
                }
                let mut over = Vec::with_capacity(69);
                over.extend_from_slice(&Sha256::digest(application.as_bytes()));
                over.push(flags);
                over.extend_from_slice(&counter.to_be_bytes());
                over.extend_from_slice(&Sha256::digest(&signed));
                key.verify_strict(&over, &sig).map_err(|_| Error::BadSignature("the signature does not match".into()))
            }
            _ => Err(Error::Malformed("a signature whose shape is not its key's".into())),
        }
    }
}

/// What the key actually signs: the namespace, the hash's name and the
/// message's digest, so a signature for one use is never taken for another.
fn signed_data(namespace: &str, hash: HashAlg, message: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    put_string(&mut out, namespace.as_bytes());
    put_string(&mut out, b"");
    put_string(&mut out, hash.name().as_bytes());
    put_string(&mut out, &hash.digest(message));
    out
}

/// Signs `message` under `namespace` with a plain Ed25519 key, armored as
/// `ssh-keygen -Y sign` writes it (SHA-512, lines of 70).
pub fn sign_ed25519(key: &SigningKey, message: &[u8], namespace: &str) -> String {
    let public = PublicKey::Ed25519(key.verifying_key().to_bytes());
    let signed = signed_data(namespace, HashAlg::Sha512, message);
    let sig = key.sign(&signed);
    let mut inner = Vec::new();
    put_string(&mut inner, ED25519.as_bytes());
    put_string(&mut inner, &sig.to_bytes());
    let mut blob = Vec::new();
    blob.extend_from_slice(MAGIC);
    blob.extend_from_slice(&1u32.to_be_bytes());
    put_string(&mut blob, &public.blob());
    put_string(&mut blob, namespace.as_bytes());
    put_string(&mut blob, b"");
    put_string(&mut blob, b"sha512");
    put_string(&mut blob, &inner);
    armor(&blob)
}

/// Signs as a YubiKey would: for the tests of the `sk-ssh-ed25519` path
/// alone (flags and counter as given), never for a release.
pub fn sign_sk_for_tests(key: &SigningKey, application: &str, flags: u8, counter: u32, message: &[u8], namespace: &str) -> String {
    let public = PublicKey::SkEd25519 { key: key.verifying_key().to_bytes(), application: application.to_owned() };
    let signed = signed_data(namespace, HashAlg::Sha512, message);
    let mut over = Vec::new();
    over.extend_from_slice(&Sha256::digest(application.as_bytes()));
    over.push(flags);
    over.extend_from_slice(&counter.to_be_bytes());
    over.extend_from_slice(&Sha256::digest(&signed));
    let sig = key.sign(&over);
    let mut inner = Vec::new();
    put_string(&mut inner, SK_ED25519.as_bytes());
    put_string(&mut inner, &sig.to_bytes());
    inner.push(flags);
    inner.extend_from_slice(&counter.to_be_bytes());
    let mut blob = Vec::new();
    blob.extend_from_slice(MAGIC);
    blob.extend_from_slice(&1u32.to_be_bytes());
    put_string(&mut blob, &public.blob());
    put_string(&mut blob, namespace.as_bytes());
    put_string(&mut blob, b"");
    put_string(&mut blob, b"sha512");
    put_string(&mut blob, &inner);
    armor(&blob)
}

fn armor(blob: &[u8]) -> String {
    let b64 = STANDARD.encode(blob);
    let mut out = String::from(BEGIN);
    out.push('\n');
    for line in b64.as_bytes().chunks(70) {
        out.push_str(std::str::from_utf8(line).unwrap_or_default());
        out.push('\n');
    }
    out.push_str(END);
    out.push('\n');
    out
}

fn put_string(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Error> {
        if self.0.len() < n {
            return Err(Error::Malformed("cut short".into()));
        }
        let (head, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(head)
    }

    fn u8(&mut self) -> Result<u8, Error> {
        Ok(self.take(1)?[0])
    }

    fn u32(&mut self) -> Result<u32, Error> {
        let b = self.take(4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn string(&mut self) -> Result<&'a [u8], Error> {
        let n = self.u32()? as usize;
        self.take(n)
    }

    fn key32(&mut self) -> Result<[u8; 32], Error> {
        self.string()?.try_into().map_err(|_| Error::Malformed("an Ed25519 key that is not 32 bytes".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(label: &str) -> SigningKey {
        SigningKey::from_bytes(&Sha256::digest(label.as_bytes()).into())
    }

    #[test]
    fn an_ed25519_signature_round_trips_and_binds_its_message_and_namespace() {
        let k = key("a");
        let armored = sign_ed25519(&k, b"hello", "pill-release");
        let sig = SshSig::parse_armored(&armored).unwrap();
        assert_eq!(sig.key, PublicKey::Ed25519(k.verifying_key().to_bytes()));
        sig.verify(b"hello", "pill-release", false).unwrap();
        assert!(sig.verify(b"hellp", "pill-release", false).is_err());
        assert!(sig.verify(b"hello", "pill-root", false).is_err());
    }

    /// L-6: the reserved field is signed over as empty, so one with words in
    /// it carries what nobody signed.
    #[test]
    fn a_signature_with_its_reserved_field_filled_is_refused() {
        let k = key("a");
        let blob = |reserved: &[u8]| {
            let sig = k.sign(&signed_data("pill-release", HashAlg::Sha512, b"hello"));
            let mut inner = Vec::new();
            put_string(&mut inner, ED25519.as_bytes());
            put_string(&mut inner, &sig.to_bytes());
            let mut blob = MAGIC.to_vec();
            blob.extend_from_slice(&1u32.to_be_bytes());
            for part in [PublicKey::Ed25519(k.verifying_key().to_bytes()).blob().as_slice(), b"pill-release", reserved, b"sha512", &inner] {
                put_string(&mut blob, part);
            }
            armor(&blob)
        };
        SshSig::parse_armored(&blob(b"")).unwrap().verify(b"hello", "pill-release", false).unwrap();
        assert!(SshSig::parse_armored(&blob(b"x")).unwrap_err().to_string().contains("reserved"));
    }

    #[test]
    fn a_yubikey_signature_needs_its_touch_and_where_pinned_its_pin() {
        let k = key("yk");
        let touched_pin = sign_sk_for_tests(&k, "ssh:", FLAG_USER_PRESENT | FLAG_USER_VERIFIED, 7, b"m", "pill-release");
        SshSig::parse_armored(&touched_pin).unwrap().verify(b"m", "pill-release", true).unwrap();
        let touched = sign_sk_for_tests(&k, "ssh:", FLAG_USER_PRESENT, 8, b"m", "pill-release");
        let sig = SshSig::parse_armored(&touched).unwrap();
        sig.verify(b"m", "pill-release", false).unwrap();
        assert!(sig.verify(b"m", "pill-release", true).is_err(), "no PIN");
        let untouched = sign_sk_for_tests(&k, "ssh:", 0, 9, b"m", "pill-release");
        assert!(SshSig::parse_armored(&untouched).unwrap().verify(b"m", "pill-release", false).is_err(), "no touch");
    }

    #[test]
    fn a_public_key_reads_back_from_its_openssh_line_with_its_fingerprint() {
        let k = PublicKey::Ed25519(key("b").verifying_key().to_bytes());
        let line = format!("{} comment here", k.to_openssh());
        assert_eq!(PublicKey::parse_openssh(&line).unwrap(), k);
        assert!(k.fingerprint().starts_with("SHA256:"));
        let sk = PublicKey::SkEd25519 { key: key("c").verifying_key().to_bytes(), application: "ssh:".into() };
        assert_eq!(PublicKey::parse_openssh(&sk.to_openssh()).unwrap(), sk);
    }

    #[test]
    fn garbage_is_refused_not_panicked_on() {
        for text in ["", "-----BEGIN SSH SIGNATURE-----\n-----END SSH SIGNATURE-----", "-----BEGIN SSH SIGNATURE-----\nAAAA\n-----END SSH SIGNATURE-----"] {
            assert!(SshSig::parse_armored(text).is_err());
        }
        assert!(PublicKey::parse_openssh("ssh-rsa AAAAB3NzaC1yc2E=").is_err());
    }
}
