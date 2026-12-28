//! `root.json`: the keys a release may be signed with.
//!
//! The first root is baked into every binary and `install.sh`
//! ([`crate::keys::pinned_root`]): two YubiKeys, a primary and a cold
//! backup, either of which signs a release (`threshold: 1`). A root is
//! replaced only by the next one (`root_version` + 1) signed by at least
//! `threshold` keys of the root it replaces, so whoever holds no YubiKey
//! cannot add a key. A root may list keys as revoked (by fingerprint): a
//! revoked key's signature is never taken, under that root or any after.
//! The ceremony to rotate: write the new `root.json` offline, `pill-release
//! root sign` it with a key of the old root, publish both beside the
//! manifest. A verifier takes a new root when a build pinning it is
//! installed ([`crate::trust::TrustState::load`] moves a saved state up to
//! the build's pin); [`Root::advance`] is the signed one-step walk.

use serde::{Deserialize, Serialize};

use crate::sshsig::{PublicKey, SshSig};
use crate::webauthn::{self, WebAuthnKey, WebAuthnSig};
use crate::Error;

pub const ROOT_SCHEMA: u32 = 1;
/// The namespace a root is signed under.
pub const ROOT_NAMESPACE: &str = "pill-root";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Root {
    pub schema: u32,
    pub root_version: u64,
    /// How many of `keys` must sign a release, and the next root.
    pub threshold: u32,
    pub keys: Vec<RootKey>,
    /// Fingerprints (`SHA256:…`) never taken again.
    #[serde(default)]
    pub revoked: Vec<String>,
    /// Set on a root of test keys: no release made with it is real, and
    /// `pill-release publish` refuses it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub test: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RootKey {
    /// `yubikey-primary`, `yubikey-backup`.
    pub id: String,
    /// The `authorized_keys` line, without a comment; or a WebAuthn key's
    /// (`webauthn-es256 <rp_id> <key> [<credential id>]`, [`WebAuthnKey`]).
    pub key: String,
    /// The key's signature must say its PIN was given (a YubiKey key made
    /// with `-O verify-required`).
    #[serde(default)]
    pub require_uv: bool,
    /// The YubiKey that holds it, by a name of its own: the same on every key
    /// it holds, and on no other's. Read through [`RootKey::signer_device`].
    /// Left out of the file while it is not said, so `keys/root.json` is as it
    /// always was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
}

impl RootKey {
    /// The YubiKey in someone's hand that signs with this key. Where two are
    /// needed, two keys of one are one: each of the owner's holds an OpenSSH
    /// key and a WebAuthn one, whose ids are known here for the root written
    /// before `device` was. Of any other key that does not say, `None`: a guess
    /// that it is another YubiKey would let one pass for two.
    pub fn signer_device(&self) -> Option<&str> {
        let said = self.device.as_deref().map(str::trim).filter(|device| !device.is_empty());
        match said.unwrap_or(&self.id) {
            "yubikey-primary" | "yubikey-web-primary" => Some("yubikey-primary"),
            "yubikey-backup" | "yubikey-web-backup" => Some("yubikey-backup"),
            _ => said,
        }
    }
}

/// A root's key, read: one of either kind.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReleaseKey {
    OpenSsh(PublicKey),
    WebAuthn(WebAuthnKey),
}

impl ReleaseKey {
    pub fn parse(line: &str) -> Result<ReleaseKey, Error> {
        if webauthn::is_webauthn(line) {
            WebAuthnKey::parse(line).map(ReleaseKey::WebAuthn)
        } else {
            PublicKey::parse_openssh(line).map(ReleaseKey::OpenSsh)
        }
    }

    pub fn fingerprint(&self) -> String {
        match self {
            ReleaseKey::OpenSsh(key) => key.fingerprint(),
            ReleaseKey::WebAuthn(key) => key.fingerprint(),
        }
    }
}

/// A signature of either kind, told by its first line.
enum ReleaseSig {
    OpenSsh(SshSig),
    WebAuthn(WebAuthnSig),
}

impl ReleaseSig {
    fn parse(armored: &str) -> Result<ReleaseSig, Error> {
        if webauthn::is_armored(armored) {
            WebAuthnSig::parse_armored(armored).map(ReleaseSig::WebAuthn)
        } else {
            SshSig::parse_armored(armored).map(ReleaseSig::OpenSsh)
        }
    }

    fn fingerprint(&self) -> String {
        match self {
            ReleaseSig::OpenSsh(sig) => sig.key.fingerprint(),
            ReleaseSig::WebAuthn(sig) => sig.fingerprint(),
        }
    }

    fn is_by(&self, key: &ReleaseKey) -> bool {
        match (self, key) {
            (ReleaseSig::OpenSsh(sig), ReleaseKey::OpenSsh(key)) => sig.key == *key,
            (ReleaseSig::WebAuthn(sig), ReleaseKey::WebAuthn(key)) => sig.is_by(key),
            _ => false,
        }
    }

    fn verify(&self, message: &[u8], namespace: &str, require_uv: bool) -> Result<(), Error> {
        match self {
            ReleaseSig::OpenSsh(sig) => sig.verify(message, namespace, require_uv),
            ReleaseSig::WebAuthn(sig) => sig.verify(message, namespace, require_uv),
        }
    }
}

impl Root {
    pub fn parse(bytes: &[u8]) -> Result<Root, Error> {
        let root: Root = serde_json::from_slice(bytes).map_err(|err| Error::Malformed(format!("root.json: {err}")))?;
        root.validate()?;
        Ok(root)
    }

    /// The checks [`Root::parse`] runs, for a root that came another way
    /// (a saved trust state). A root that fails them is never trusted.
    pub fn validate(&self) -> Result<(), Error> {
        let root = self;
        if root.schema != ROOT_SCHEMA {
            return Err(Error::Malformed(format!("a root of shape {}; this build reads shape {ROOT_SCHEMA}", root.schema)));
        }
        if root.threshold == 0 || root.threshold as usize > root.keys.len() {
            return Err(Error::Malformed(format!("a threshold of {} over {} keys", root.threshold, root.keys.len())));
        }
        // One key named twice would count twice towards a threshold.
        let (mut ids, mut prints) = (std::collections::BTreeSet::new(), std::collections::BTreeSet::new());
        for key in &root.keys {
            if !ids.insert(key.id.as_str()) {
                return Err(Error::Malformed(format!("two keys named `{}`", key.id)));
            }
            let fingerprint = ReleaseKey::parse(&key.key)?.fingerprint();
            if !prints.insert(fingerprint.clone()) {
                return Err(Error::Malformed(format!("the key {fingerprint} is named twice")));
            }
        }
        Ok(())
    }

    pub fn to_json(&self) -> String {
        let mut text = serde_json::to_string_pretty(self).unwrap_or_default();
        text.push('\n');
        text
    }

    /// The key that made `sig`, if this root trusts it now.
    fn trusted(&self, sig: &ReleaseSig) -> Result<&RootKey, Error> {
        let fingerprint = sig.fingerprint();
        if self.revoked.contains(&fingerprint) {
            return Err(Error::RevokedKey(fingerprint));
        }
        self.keys
            .iter()
            .find(|k| ReleaseKey::parse(&k.key).is_ok_and(|key| sig.is_by(&key)))
            .ok_or(Error::UnknownKey(fingerprint))
    }

    /// The key of this root that made the one signature `armored` of
    /// `message` under `namespace`.
    pub fn signer(&self, message: &[u8], namespace: &str, armored: &str) -> Result<&RootKey, Error> {
        let sig = ReleaseSig::parse(armored)?;
        let key = self.trusted(&sig)?;
        sig.verify(message, namespace, key.require_uv)?;
        Ok(key)
    }

    /// [`Root::signer`], and whether the signature is good where the key's PIN
    /// is asked for: this root may not ask for it, and another may.
    pub fn signer_and_pin(&self, message: &[u8], namespace: &str, armored: &str) -> Result<(&RootKey, bool), Error> {
        let key = self.signer(message, namespace, armored)?;
        let with_pin = key.require_uv || ReleaseSig::parse(armored)?.verify(message, namespace, true).is_ok();
        Ok((key, with_pin))
    }

    /// The fingerprint of the key that made the one signature `armored` of
    /// `message` under `namespace`, where this root neither names that key nor
    /// revokes it: good, and by a key that counts for nothing here. A verifier
    /// that holds another root may know it, and may ask for its PIN: so, with
    /// the fingerprint, whether the signature is good where that is asked. Of
    /// any other signature, why it is not one.
    pub fn unnamed_signer(&self, message: &[u8], namespace: &str, armored: &str) -> Result<(String, bool), Error> {
        let sig = ReleaseSig::parse(armored)?;
        match self.trusted(&sig) {
            Err(Error::UnknownKey(fingerprint)) => {
                let with_pin = sig.verify(message, namespace, true).is_ok();
                if !with_pin {
                    sig.verify(message, namespace, false)?;
                }
                Ok((fingerprint, with_pin))
            }
            Err(err) => Err(err),
            Ok(key) => Err(Error::BadSignature(format!("it is by `{}`, which the root names", key.id))),
        }
    }

    /// The keys that signed, each once, and why the last that did not count
    /// did not.
    fn signers(&self, message: &[u8], namespace: &str, signatures: &[String]) -> (Vec<&RootKey>, Option<Error>) {
        let (mut signed, mut last) = (Vec::<&RootKey>::new(), None);
        for armored in signatures {
            match self.signer(message, namespace, armored) {
                Ok(key) if signed.iter().all(|by| by.id != key.id) => signed.push(key),
                Ok(_) => {}
                Err(err) => last = Some(err),
            }
        }
        (signed, last)
    }

    /// Checks that at least `threshold` distinct keys of this root signed
    /// `message` under `namespace`. Answers the ids of the keys that did.
    pub fn check(&self, message: &[u8], namespace: &str, signatures: &[String]) -> Result<Vec<String>, Error> {
        let (signed, last) = self.signers(message, namespace, signatures);
        if signed.len() >= self.threshold as usize {
            return Ok(signed.into_iter().map(|key| key.id.clone()).collect());
        }
        Err(last.unwrap_or_else(|| Error::BadSignature(format!("{} of {} signatures needed", signed.len(), self.threshold))))
    }

    /// [`Root::check`], by keys of at least `least` different devices
    /// ([`RootKey::signer_device`]), and of `threshold` where that is more. A
    /// key whose device is not known counts for none; but in a root of test
    /// keys, for one of its own. Answers the devices.
    pub fn check_devices(&self, message: &[u8], namespace: &str, signatures: &[String], least: usize) -> Result<Vec<String>, Error> {
        let (signed, last) = self.signers(message, namespace, signatures);
        let (mut devices, mut unsaid) = (std::collections::BTreeSet::<&str>::new(), Vec::new());
        for key in &signed {
            match key.signer_device().or(self.test.then_some(key.id.as_str())) {
                Some(device) => {
                    devices.insert(device);
                }
                None => unsaid.push(key.id.as_str()),
            }
        }
        let needed = least.max(self.threshold as usize);
        if devices.len() >= needed {
            return Ok(devices.into_iter().map(str::to_owned).collect());
        }
        // A signature that does not count is why only where none does: beside
        // a good one, what is missing is another device.
        Err(last.filter(|_| signed.is_empty()).unwrap_or_else(|| {
            let by = if devices.is_empty() { "none".to_owned() } else { devices.into_iter().collect::<Vec<_>>().join(", ") };
            let not_said = if unsaid.is_empty() { String::new() } else { format!("; the release root does not say which YubiKey (`device`) holds {}", unsaid.join(", ")) };
            Error::BadSignature(format!("it needs {needed} different YubiKeys, and is signed by {by}{not_said}"))
        }))
    }

    /// The keys that say no device ([`RootKey::signer_device`]), by id: none of
    /// them can be of the two that sign a Sigstore root.
    pub fn without_a_device(&self) -> Vec<&str> {
        self.keys.iter().filter(|key| key.signer_device().is_none()).map(|key| key.id.as_str()).collect()
    }

    /// The root after this one, if `next` is it and signed by this one's keys.
    ///
    /// No updater walks its own root forward: a new one comes pinned in a
    /// build. One that did would let whoever holds one YubiKey name keys of
    /// their own here, and with those sign for two
    /// ([`crate::slsa::SIGSTORE_ROOT_DEVICES`]).
    pub fn advance(&self, next: &[u8], signatures: &[String]) -> Result<Root, Error> {
        let root = Root::parse(next)?;
        if root.root_version != self.root_version + 1 {
            return Err(Error::Malformed(format!("root {} does not follow root {}", root.root_version, self.root_version)));
        }
        self.check(next, ROOT_NAMESPACE, signatures)?;
        // What this root revoked stays revoked.
        let mut root = root;
        for r in &self.revoked {
            if !root.revoked.contains(r) {
                root.revoked.push(r.clone());
            }
        }
        Ok(root)
    }

    /// `ssh-keygen -Y verify`'s allowed signers file for this root: each
    /// key that is not revoked, for the manifest's namespace.
    ///
    /// `require_uv` is not written as an option: OpenSSH's allowed signers
    /// take only `cert-authority`, `namespaces`, `valid-after` and
    /// `valid-before`, and refuse a whole line with any other ("bad options:
    /// unknown key option"), so a `verify-required` there would refuse every
    /// release. Nor does `ssh-keygen -Y verify` check a YubiKey signature's
    /// touch or PIN flags at all: `install.sh` reads them from `ssh-keygen
    /// -vv` itself; [`Root::check`] checks them here.
    ///
    /// A WebAuthn key is not among them: `ssh-keygen` cannot check one
    /// ([`Root::webauthn_keys`]).
    pub fn allowed_signers(&self, principal: &str) -> String {
        let mut out = String::new();
        for key in &self.keys {
            let Ok(public) = PublicKey::parse_openssh(&key.key) else { continue };
            if self.revoked.contains(&public.fingerprint()) {
                continue;
            }
            out.push_str(&format!("{principal} namespaces=\"pill-release\" {}\n", public.to_openssh()));
        }
        out
    }

    /// The root's WebAuthn keys that are not revoked, by id.
    pub fn webauthn(&self) -> Vec<(&RootKey, WebAuthnKey)> {
        self.keys
            .iter()
            .filter_map(|key| match ReleaseKey::parse(&key.key) {
                Ok(ReleaseKey::WebAuthn(public)) if !self.revoked.contains(&public.fingerprint()) => Some((key, public)),
                _ => None,
            })
            .collect()
    }

    /// What `install.sh` and `install.ps1` bake in of the WebAuthn keys, a
    /// line each: `<id> <rp_id> <1 when its PIN is required, else 0> <key>`.
    /// Empty when the root names none. An id that would not read back as
    /// one word is refused: its line would be another key's.
    pub fn webauthn_keys(&self) -> Result<String, Error> {
        let mut out = String::new();
        for (key, public) in self.webauthn() {
            let word = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-');
            if key.id.is_empty() || !key.id.bytes().all(word) {
                return Err(Error::Malformed(format!("the key id `{}` is not one plain word", key.id)));
            }
            out.push_str(&format!("{} {} {} {}\n", key.id, public.rp_id, u8::from(key.require_uv), public.spki_base64()));
        }
        Ok(out)
    }
}
