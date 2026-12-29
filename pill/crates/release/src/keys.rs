//! The pinned root: the release keys every build trusts first.
//!
//! It is the file `keys/root.json`, baked in at build time: the owner's two
//! YubiKeys (Security Key NFC 5.8.0), a primary and a cold backup, either of
//! which signs a release (`threshold: 1`), each with its PIN (`require_uv`).
//! Each YubiKey holds one OpenSSH resident key (enrolled 7 Dec 2026) and one
//! WebAuthn ES256 credential on `release-sign.pill.dev` (enrolled 23 Dec 2026):
//!
//! | id                    | kind            | fingerprint                                          |
//! |-----------------------|-----------------|------------------------------------------------------|
//! | `yubikey-primary`     | OpenSSH Ed25519 | `SHA256:SgixR0EY2f2an5iqm4AYAj/eTQDbj99cAlFf0+QPpmQ` |
//! | `yubikey-backup`      | OpenSSH Ed25519 | `SHA256:elm2R61OjPEneBq5axhkbFhU148xG24stbRInvskOao` |
//! | `yubikey-web-primary` | WebAuthn ES256  | `SHA256:l9S8C6TyL4WuBhlgFi8d9p2z9SnP4hnx4JI6x8LGz8A` |
//! | `yubikey-web-backup`  | WebAuthn ES256  | `SHA256:aMDATm0jL9o+fzI7y8rVFHtG8e10tP8k9lEkrFDv7Bc` |
//!
//! The OpenSSH keys are resident `ed25519-sk` keys under the `ssh:pill-release`
//! FIDO application:
//!
//! ```text
//! ssh-keygen -t ed25519-sk -O resident -O verify-required -O application=ssh:pill-release -C yubikey-primary
//! ssh-keygen -t ed25519-sk -O resident -O verify-required -O application=ssh:pill-release -C yubikey-backup
//! pill-release root new --key yubikey-primary.pub --device yubikey-primary --key yubikey-backup.pub --device yubikey-backup --require-uv > pill/crates/release/keys/root.json
//! ```
//!
//! The WebAuthn keys (`yubikey-web-primary`, `yubikey-web-backup`) were
//! enrolled at `https://release-sign.pill.dev/enroll` and added to the initial
//! `root_version: 1` before the first public `v1.0.0` stable release, after
//! which `install.sh` and `install.ps1` are synced with:
//!
//! ```text
//! pill/scripts/check-install-keys.sh --write    # what install.sh and install.ps1 bake in
//! ```
//!
//! Once a public `stable` release has shipped, changing keys is a rotation
//! (`root_version` + 1, signed by a key of this root), never an in-place edit
//! of this file: see `pill/docs/distribution.md`.
//!
//! A build may also be given another root at compile time, for a fork's
//! own keys: `PILL_RELEASE_ROOT_JSON="$(cat root.json)" cargo build`.
//! Tests never lean on which root is pinned: they build their roots from
//! [`test`], load saved states with
//! [`crate::trust::TrustState::load_with`], and give a hub or node under
//! test the test keys with `test::seed_trust`, which exists only in a test
//! build ([`TEST_FIXTURES`]).

use ed25519_dalek::SigningKey;
use sha2::{Digest, Sha256};

use crate::root::Root;

const BAKED: &str = match option_env!("PILL_RELEASE_ROOT_JSON") {
    Some(text) => text,
    None => include_str!("../keys/root.json"),
};

/// Whether this build was given its root at compile time
/// (`PILL_RELEASE_ROOT_JSON`) instead of `keys/root.json`.
pub const ROOT_FROM_ENV: bool = option_env!("PILL_RELEASE_ROOT_JSON").is_some();

/// Whether this is a test build: `cfg(test)`, or the `test-fixtures`
/// feature, which only the hub's and node's `[dev-dependencies]` turn on.
/// Only then do `test::fixture_root` and `test::seed_trust` exist, and only
/// then does [`crate::trust::TrustState::reconcile`] keep a saved root that
/// names a published test key under a real pin. Never in a shipped build.
pub const TEST_FIXTURES: bool = cfg!(any(test, feature = "test-fixtures"));

/// The `stable` channel: public releases, signed on the YubiKeys.
pub const STABLE_CHANNEL: &str = "stable";
/// The `redpill` channel: internal dogfood releases, signed by a software
/// key of their own root ([`pinned_redpill_root`]).
pub const REDPILL_CHANNEL: &str = "redpill";
/// Every channel a release is made for, each with its own root
/// ([`pinned_root_for`]). Kept equal to `pill_proto::fleet::CHANNELS`.
pub const CHANNELS: &[&str] = &[STABLE_CHANNEL, REDPILL_CHANNEL];

const BAKED_REDPILL: &str = match option_env!("PILL_REDPILL_RELEASE_ROOT_JSON") {
    Some(text) => text,
    None => include_str!("../keys/redpill-root.json"),
};

/// Whether this build was given its Redpill root at compile time
/// (`PILL_REDPILL_RELEASE_ROOT_JSON`) instead of `keys/redpill-root.json`.
pub const REDPILL_ROOT_FROM_ENV: bool = option_env!("PILL_REDPILL_RELEASE_ROOT_JSON").is_some();

/// The root this build trusts before it has seen any other, for `stable`.
pub fn pinned_root() -> Root {
    Root::parse(BAKED.as_bytes()).expect("keys/root.json is a valid root")
}

/// The root this build trusts for `redpill` before it has seen any other:
/// `keys/redpill-root.json`, never the stable one.
pub fn pinned_redpill_root() -> Root {
    Root::parse(BAKED_REDPILL.as_bytes()).expect("keys/redpill-root.json is a valid root")
}

/// The pinned root of `channel`. A channel with no root of its own is
/// refused: never another channel's root in its place.
pub fn pinned_root_for(channel: &str) -> Result<Root, crate::Error> {
    match channel {
        STABLE_CHANNEL => Ok(pinned_root()),
        REDPILL_CHANNEL => Ok(pinned_redpill_root()),
        other => Err(crate::Error::UnknownChannel(other.to_owned())),
    }
}

/// The test keys: from fixed seeds, so the tests and the e2e sign what a
/// verifier built from this source takes. Never a release's.
pub mod test {
    use super::*;

    /// The seed of a test key, by label.
    fn seed(label: &str) -> [u8; 32] {
        Sha256::digest(format!("pill-release test key: {label}").as_bytes()).into()
    }

    /// Stands in for the primary YubiKey.
    pub fn primary() -> SigningKey {
        SigningKey::from_bytes(&seed("primary"))
    }

    /// Stands in for the cold backup YubiKey.
    pub fn backup() -> SigningKey {
        SigningKey::from_bytes(&seed("backup"))
    }

    /// A key no root names: what an attacker would sign with.
    pub fn stranger() -> SigningKey {
        SigningKey::from_bytes(&seed("stranger"))
    }

    /// A key a rotated root adds.
    pub fn rotated() -> SigningKey {
        SigningKey::from_bytes(&seed("rotated"))
    }

    /// Stands in for the Redpill signing key: never one of stable's test
    /// keys, so a test proves the two channels apart as the real keys are.
    pub fn redpill_primary() -> SigningKey {
        SigningKey::from_bytes(&seed("redpill-primary"))
    }

    /// A second Redpill stand-in, as a rotation or a backup would add.
    pub fn redpill_backup() -> SigningKey {
        SigningKey::from_bytes(&seed("redpill-backup"))
    }

    /// Stands in for a YubiKey's WebAuthn key, used from a browser.
    pub fn webauthn_primary() -> p256::ecdsa::SigningKey {
        webauthn("webauthn-primary")
    }

    /// A WebAuthn key no root names.
    pub fn webauthn_stranger() -> p256::ecdsa::SigningKey {
        webauthn("webauthn-stranger")
    }

    fn webauthn(label: &str) -> p256::ecdsa::SigningKey {
        // A digest is a P-256 scalar but for one in 2^32: fixed labels, so
        // the tests that make these keys say so if one ever is not.
        p256::ecdsa::SigningKey::from_bytes(&seed(label).into()).expect("the seed is a P-256 scalar")
    }

    /// The key of `key` for the site `rp_id`, as a root holds it.
    pub fn webauthn_line(key: &p256::ecdsa::SigningKey, rp_id: &str) -> String {
        let point = key.verifying_key().to_encoded_point(false);
        let half = |half: Option<&p256::FieldBytes>| -> [u8; 32] { (*half.expect("an uncompressed point")).into() };
        crate::webauthn::WebAuthnKey::from_coordinates(rp_id, &half(point.x()), &half(point.y()), None).expect("a P-256 key").to_line()
    }

    pub fn by_name(name: &str) -> Option<SigningKey> {
        match name {
            "primary" => Some(primary()),
            "backup" => Some(backup()),
            "stranger" => Some(stranger()),
            "rotated" => Some(rotated()),
            "redpill-primary" => Some(redpill_primary()),
            "redpill-backup" => Some(redpill_backup()),
            _ => None,
        }
    }

    /// Every test key's name, as [`by_name`] takes them.
    pub const NAMES: [&str; 6] = ["primary", "backup", "stranger", "rotated", "redpill-primary", "redpill-backup"];

    /// The `authorized_keys` line of a test key.
    pub fn openssh(key: &SigningKey) -> String {
        crate::sshsig::PublicKey::Ed25519(key.verifying_key().to_bytes()).to_openssh()
    }

    /// The root of the two test keys, as `keys/root.json` holds it: each stands
    /// in for a YubiKey of its own.
    pub fn root() -> Root {
        Root {
            schema: crate::root::ROOT_SCHEMA,
            root_version: 1,
            threshold: 1,
            keys: vec![
                crate::root::RootKey { id: "test-primary".into(), key: openssh(&primary()), require_uv: false, device: Some("test-primary".into()) },
                crate::root::RootKey { id: "test-backup".into(), key: openssh(&backup()), require_uv: false, device: Some("test-backup".into()) },
            ],
            revoked: Vec::new(),
            test: true,
        }
    }

    /// Whether `key` is one of the test keys above, plain or as a
    /// YubiKey's (`sk-ssh-ed25519`) of the same Ed25519 key: their private
    /// halves are in this source, so anyone can sign as them.
    pub fn is_published(key: &crate::sshsig::PublicKey) -> bool {
        use crate::sshsig::PublicKey;
        let raw = match key {
            PublicKey::Ed25519(raw) | PublicKey::SkEd25519 { key: raw, .. } => raw,
        };
        [primary(), backup(), stranger(), rotated(), redpill_primary(), redpill_backup()].iter().any(|k| k.verifying_key().to_bytes() == *raw)
    }

    /// Whether `key` is one of the WebAuthn test keys, whatever site it is
    /// said to be for.
    pub fn is_published_webauthn(key: &crate::webauthn::WebAuthnKey) -> bool {
        [webauthn_primary(), webauthn_stranger()].iter().any(|k| key.spki.ends_with(k.verifying_key().to_encoded_point(false).as_bytes()))
    }

    /// Whether `root` names a published test key ([`is_published`],
    /// [`is_published_webauthn`]).
    pub fn names_a_published_key(root: &Root) -> bool {
        use crate::root::ReleaseKey;
        root.keys.iter().any(|k| match ReleaseKey::parse(&k.key) {
            Ok(ReleaseKey::OpenSsh(key)) => is_published(&key),
            Ok(ReleaseKey::WebAuthn(key)) => is_published_webauthn(&key),
            Err(_) => false,
        })
    }

    /// The test keys in a root a verifier under test keeps over the pinned
    /// one: not marked `test` and one `root_version` above the pinned root,
    /// as a root walked to by a rotation would be
    /// ([`crate::trust::TrustState::reconcile`] keeps a saved root newer
    /// than the pin). For a hub or node under test that loads its trust
    /// from its data folder: it then takes manifests signed by [`primary`]
    /// or [`backup`] whichever root this build pins. A test build alone
    /// ([`super::TEST_FIXTURES`]): a shipped build's `reconcile` drops a
    /// root that names a published test key under a real pin.
    #[cfg(any(test, feature = "test-fixtures"))]
    pub fn fixture_root() -> Root {
        let mut root = root();
        root.root_version = super::pinned_root().root_version + 1;
        root.test = false;
        for key in &mut root.keys {
            key.id = key.id.replacen("test-", "fixture-", 1);
        }
        root
    }

    /// [`fixture_root`] for `channel`, one `root_version` above that
    /// channel's pinned root: `stable`'s test keys for `stable`, and the
    /// Redpill stand-ins ([`redpill_primary`], [`redpill_backup`]) for
    /// `redpill`, so a hub or node under test takes test-signed releases of
    /// each channel by its own keys alone. A test build alone; `None` for a
    /// channel with no root.
    #[cfg(any(test, feature = "test-fixtures"))]
    pub fn fixture_root_for(channel: &str) -> Option<Root> {
        let pinned = super::pinned_root_for(channel).ok()?;
        let mut root = fixture_root();
        root.root_version = pinned.root_version + 1;
        if channel == super::REDPILL_CHANNEL {
            root.keys = vec![
                crate::root::RootKey { id: "fixture-redpill-primary".into(), key: openssh(&redpill_primary()), require_uv: false, device: None },
                crate::root::RootKey { id: "fixture-redpill-backup".into(), key: openssh(&redpill_backup()), require_uv: false, device: None },
            ];
        }
        Some(root)
    }

    /// The trust state [`seed_trust`] writes: [`fixture_root_for`] each
    /// channel, nothing taken yet. A test build alone.
    #[cfg(any(test, feature = "test-fixtures"))]
    pub fn seeded_trust() -> crate::trust::TrustState {
        let mut state = crate::trust::TrustState::with_root(fixture_root());
        for channel in super::CHANNELS.iter().filter(|c| **c != super::STABLE_CHANNEL) {
            if let Some(root) = fixture_root_for(channel) {
                state.channel_roots.insert((*channel).to_owned(), root);
            }
        }
        state
    }

    /// Writes `<data>/release-trust.json` ([`crate::trust::TRUST_FILE`])
    /// holding [`seeded_trust`]: the file a hub and a node read their trust
    /// from, so the one started on `data` takes releases signed by the test
    /// keys, on every channel. Not the desktop app's, which keeps its own at
    /// `<data>/shell-update/trust.json`. A test build alone.
    #[cfg(any(test, feature = "test-fixtures"))]
    pub fn seed_trust(data: &std::path::Path) -> Result<(), crate::Error> {
        seeded_trust().save(&data.join(crate::trust::TRUST_FILE))
    }
}

#[cfg(test)]
mod tests {
    use crate::root::{ReleaseKey, Root, ROOT_SCHEMA};
    use crate::sshsig::PublicKey;
    use crate::webauthn::WebAuthnKey;

    /// The owner's two YubiKeys, as enrolled: (id, kind, fingerprint).
    const ENROLLED: [(&str, &str, &str); 4] = [
        ("yubikey-primary", "ssh", "SHA256:SgixR0EY2f2an5iqm4AYAj/eTQDbj99cAlFf0+QPpmQ"),
        ("yubikey-backup", "ssh", "SHA256:elm2R61OjPEneBq5axhkbFhU148xG24stbRInvskOao"),
        ("yubikey-web-primary", "webauthn", "SHA256:l9S8C6TyL4WuBhlgFi8d9p2z9SnP4hnx4JI6x8LGz8A"),
        ("yubikey-web-backup", "webauthn", "SHA256:aMDATm0jL9o+fzI7y8rVFHtG8e10tP8k9lEkrFDv7Bc"),
    ];

    #[test]
    fn the_baked_root_is_the_owners_two_yubikeys() {
        if super::ROOT_FROM_ENV {
            // A fork's own root, given at build time: it parsed, which is all
            // this build can say of it.
            let _ = super::pinned_root();
            return;
        }
        let file = include_str!("../keys/root.json");
        let root = Root::parse(file.as_bytes()).expect("keys/root.json is a valid root");
        assert_eq!(root, super::pinned_root());
        assert!(!root.test, "keys/root.json is a real root, never the test keys'");
        assert!(!file.contains("\"test\""), "a real root leaves `test` out");
        assert_eq!(root.schema, ROOT_SCHEMA);
        assert_eq!(root.root_version, 1);
        assert_eq!(root.threshold, 1, "either YubiKey signs a release alone");
        assert!(root.revoked.is_empty());
        assert_eq!(root.keys.len(), ENROLLED.len());
        for (key, (id, kind, fingerprint)) in root.keys.iter().zip(ENROLLED) {
            assert_eq!(key.id, id);
            assert!(key.require_uv, "{id}: its PIN is required");
            match kind {
                "ssh" => {
                    assert!(key.key.starts_with("sk-ssh-ed25519@openssh.com "), "{id}: a YubiKey's OpenSSH key");
                    let public = PublicKey::parse_openssh(&key.key).unwrap();
                    assert!(matches!(&public, PublicKey::SkEd25519 { application, .. } if application == "ssh:pill-release"), "{id}: {public:?}");
                    assert_eq!(public.fingerprint(), fingerprint, "{id}");
                    assert_eq!(public.to_openssh(), key.key, "{id}: stored without a comment");
                }
                "webauthn" => {
                    assert!(key.key.starts_with("webauthn-es256 release-sign.pill.dev "), "{id}: a YubiKey's WebAuthn key");
                    let public = WebAuthnKey::parse(&key.key).unwrap();
                    assert_eq!(public.rp_id, "release-sign.pill.dev", "{id}");
                    assert!(public.credential_id.is_some(), "{id}: browser signing needs its credential id");
                    assert_eq!(public.fingerprint(), fingerprint, "{id}");
                    assert_eq!(public.to_line(), key.key, "{id}: stored in canonical form");
                }
                other => panic!("unexpected enrolled key kind {other}"),
            }
        }
        // A Sigstore root needs two YubiKeys, so each key is of a known one: a
        // key added here says its `device`.
        assert!(root.without_a_device().is_empty(), "say which YubiKey holds {:?}", root.without_a_device());
        assert_eq!(root.keys.iter().filter_map(|key| key.signer_device()).collect::<std::collections::BTreeSet<_>>().len(), 2);
        // Byte for byte what `Root::to_json()` writes.
        assert_eq!(root.to_json(), file, "keys/root.json is not in its canonical form");
    }

    #[test]
    fn the_baked_root_trusts_no_test_key() {
        if super::ROOT_FROM_ENV {
            return;
        }
        let pinned = super::pinned_root();
        assert!(!super::test::names_a_published_key(&pinned));
        for name in super::test::NAMES {
            let key = super::test::openssh(&super::test::by_name(name).unwrap());
            assert!(pinned.keys.iter().all(|k| k.key != key), "the pinned root names the test key `{name}`");
        }
    }

    #[test]
    fn a_root_naming_a_webauthn_test_key_is_told_whatever_its_site_and_credential() {
        use crate::root::RootKey;
        let mut root = super::pinned_root();
        assert!(!super::test::names_a_published_key(&root));
        for (key, rp_id) in [(super::test::webauthn_primary(), "release-sign.pill.dev"), (super::test::webauthn_stranger(), "x.example")] {
            for id in ["", " AQID"] {
                root.keys.push(RootKey { id: "new".into(), key: format!("{}{id}", super::test::webauthn_line(&key, rp_id)), require_uv: true, device: None });
                root.validate().unwrap();
                assert!(super::test::names_a_published_key(&root));
                root.keys.pop();
            }
        }
    }

    #[test]
    fn the_fixture_root_is_kept_over_the_pinned_one_and_takes_the_test_keys() {
        let dir = std::env::temp_dir().join(format!("pill-release-fixture-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        super::test::seed_trust(&dir).unwrap();
        let state = crate::trust::TrustState::load(&dir.join(crate::trust::TRUST_FILE)).unwrap();
        assert_eq!(state, super::test::seeded_trust());
        assert_eq!(state.root, super::test::fixture_root());
        assert!(!state.root.test);
        assert_eq!(state.root.root_version, super::pinned_root().root_version + 1);
        let message = b"a manifest";
        let sig = crate::sshsig::sign_ed25519(&super::test::primary(), message, crate::MANIFEST_NAMESPACE);
        assert_eq!(state.root.check(message, crate::MANIFEST_NAMESPACE, std::slice::from_ref(&sig)).unwrap(), vec!["fixture-primary".to_owned()]);
        // The Redpill fixture: kept over the pinned Redpill root too, and
        // its own keys alone, each channel refusing the other's.
        let redpill = state.root_for(super::REDPILL_CHANNEL).unwrap();
        assert_eq!(redpill.root_version, super::pinned_redpill_root().root_version + 1);
        assert!(!redpill.test);
        assert_eq!(redpill.check(message, crate::MANIFEST_NAMESPACE, std::slice::from_ref(&sig)).unwrap_err().code(), "unknown_key");
        let red = crate::sshsig::sign_ed25519(&super::test::redpill_primary(), message, crate::MANIFEST_NAMESPACE);
        assert_eq!(redpill.check(message, crate::MANIFEST_NAMESPACE, std::slice::from_ref(&red)).unwrap(), vec!["fixture-redpill-primary".to_owned()]);
        assert_eq!(state.root.check(message, crate::MANIFEST_NAMESPACE, &[red]).unwrap_err().code(), "unknown_key");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The Redpill key, as generated: (id, fingerprint).
    const REDPILL: (&str, &str) = ("redpill-release-primary", "SHA256:KR7iS2NzFFychCcomuAB0eSrQdNXdQEJ4wVHkL2h2VM");

    #[test]
    fn the_baked_redpill_root_is_one_software_key_and_shares_nothing_with_stable() {
        if super::REDPILL_ROOT_FROM_ENV {
            let _ = super::pinned_redpill_root();
            return;
        }
        let file = include_str!("../keys/redpill-root.json");
        let root = Root::parse(file.as_bytes()).expect("keys/redpill-root.json is a valid root");
        assert_eq!(root, super::pinned_redpill_root());
        assert_eq!(super::pinned_root_for("redpill").unwrap(), root);
        assert!(!root.test, "keys/redpill-root.json is a real root, never the test keys'");
        assert!(!file.contains("\"test\""), "a real root leaves `test` out");
        assert_eq!(root.schema, ROOT_SCHEMA);
        assert_eq!(root.root_version, 1);
        assert_eq!(root.threshold, 1);
        assert!(root.revoked.is_empty());
        assert_eq!(root.keys.len(), 1);
        let key = &root.keys[0];
        assert_eq!(key.id, REDPILL.0);
        assert!(!key.require_uv, "a software key: no PIN to say");
        assert!(key.key.starts_with("ssh-ed25519 "), "a plain Ed25519 key");
        let public = PublicKey::parse_openssh(&key.key).unwrap();
        assert!(matches!(public, PublicKey::Ed25519(_)));
        assert_eq!(public.fingerprint(), REDPILL.1);
        assert_eq!(public.to_openssh(), key.key, "stored without a comment");
        assert_eq!(root.to_json(), file, "keys/redpill-root.json is not in its canonical form");
        // No key, and no fingerprint, in common with the stable root.
        if !super::ROOT_FROM_ENV {
            let stable = super::pinned_root();
            let prints = |r: &Root| r.keys.iter().map(|k| ReleaseKey::parse(&k.key).unwrap().fingerprint()).collect::<Vec<_>>();
            let (s, r) = (prints(&stable), prints(&root));
            assert!(r.iter().all(|f| !s.contains(f)), "{r:?} overlaps {s:?}");
            assert!(root.keys.iter().all(|k| stable.keys.iter().all(|sk| sk.key != k.key && sk.id != k.id)));
        }
        // Nor with a published test key.
        assert!(!super::test::names_a_published_key(&root));
        for name in super::test::NAMES {
            let key = super::test::openssh(&super::test::by_name(name).unwrap());
            assert!(root.keys.iter().all(|k| k.key != key), "the Redpill root names the test key `{name}`");
        }
    }

    #[test]
    fn each_channel_has_its_own_root_and_no_other_channel_has_one() {
        assert_eq!(super::CHANNELS, ["stable", "redpill"]);
        assert_eq!(super::pinned_root_for("stable").unwrap(), super::pinned_root());
        assert_eq!(super::pinned_root_for("redpill").unwrap(), super::pinned_redpill_root());
        for other in ["", "beta", "Stable", "redpill ", "nightly"] {
            assert_eq!(super::pinned_root_for(other).unwrap_err().code(), "unknown_channel", "{other:?}");
        }
        if !super::ROOT_FROM_ENV && !super::REDPILL_ROOT_FROM_ENV {
            assert!(super::pinned_root().keys.iter().all(|k| k.require_uv), "stable is the YubiKeys', PIN and all");
            assert_ne!(super::pinned_root(), super::pinned_redpill_root());
        }
    }
}
