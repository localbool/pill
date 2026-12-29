//! What a verifier remembers between updates, and the one check every
//! update runs before it executes a byte: [`TrustState::verify`].
//!
//! It holds, for each channel, the root it trusts now (the pinned one, or a
//! later one it walked to), and the highest `manifest_seq` it has taken
//! with that manifest's digest. `stable`'s root is `root` (where every
//! saved state has always kept it); another channel's, such as `redpill`'s,
//! is in `channel_roots`, or that channel's pinned root while none is
//! saved ([`crate::keys::pinned_root_for`]). A channel's root is only ever
//! used for that channel's manifests: a key of `redpill` never signs a
//! `stable` release, and rotating one channel's root leaves the others as
//! they were. A manifest is taken only when:
//!
//! 1. at least `threshold` keys of its channel's root signed its exact
//!    bytes, under the `pill-release` namespace, none of them revoked;
//! 2. it is of this verifier's channel;
//! 3. it is not past `expires_at`;
//! 4. its `manifest_seq` is not below the highest taken (an old manifest
//!    replayed), and at the same seq it is the very same manifest (no two
//!    different manifests under one seq);
//! 5. its version is not below the one running, unless the member asked
//!    for a downgrade in so many words (`--allow-downgrade`).
//!
//! Then each artifact must match its SHA-256 and size exactly
//! ([`verify_file`], [`verify_bytes`]) before it is unpacked, and a `stable`
//! one must have been built by this repository's release workflow
//! ([`crate::slsa`]).

use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::manifest::{Artifact, Manifest, MANIFEST_NAMESPACE};
use crate::root::Root;
use crate::version::Version;
use crate::whats_new::WhatsNewFeed;
use crate::Error;

/// The trust state's file in a hub's or a node's data folder.
pub const TRUST_FILE: &str = "release-trust.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrustState {
    /// The `stable` channel's root.
    pub root: Root,
    /// Every other channel's root, by channel, once it differs from that
    /// channel's pin or was walked forward; absent, the channel's pinned
    /// root ([`crate::keys::pinned_root_for`]). Never `stable`'s. Left out
    /// of the file while empty, so a state with none reads and writes as an
    /// older build's.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub channel_roots: BTreeMap<String, Root>,
    /// For each channel: the highest seq taken, and that manifest's digest.
    #[serde(default)]
    pub seen: BTreeMap<String, Seen>,
    /// What `stable`'s provenance is checked against, once it is a later one
    /// than this build pins ([`TrustState::advance_sigstore`]). Left out of
    /// the file while there is none, and lost to an older build that saves
    /// the file: it is found again beside the next release.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "if_read")]
    pub sigstore: Option<SignedSigstoreRoot>,
}

/// A [`crate::slsa::SigstoreRoot`] as it was signed: its exact text, and the
/// signatures. Kept whole, never as what was once made of it: whether it is
/// trusted is asked each time, of the release root held then, so a key revoked
/// since takes what it signed with it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SignedSigstoreRoot {
    pub root: String,
    pub signatures: Vec<String>,
}

/// One this build does not read is none, never a state that does not load.
fn if_read<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<SignedSigstoreRoot>, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(from)?).ok())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Seen {
    pub seq: u64,
    pub sha256: String,
    pub version: String,
}

/// What a manifest is checked against beside the state.
#[derive(Clone, Debug)]
pub struct Check<'a> {
    pub channel: &'a str,
    /// Unix seconds.
    pub now: u64,
    /// The version running now, if any.
    pub current: Option<&'a str>,
    pub allow_downgrade: bool,
}

impl TrustState {
    /// A verifier that has seen nothing but the pinned root.
    pub fn pinned() -> TrustState {
        TrustState::with_root(crate::keys::pinned_root())
    }

    /// A state whose `stable` root is `root`; every other channel on its
    /// pinned root.
    pub fn with_root(root: Root) -> TrustState {
        TrustState { root, channel_roots: BTreeMap::new(), seen: BTreeMap::new(), sigstore: None }
    }

    /// A state that trusts `root` for `channel` alone; every other channel
    /// on its pinned root. Refused for a channel with no root of its own.
    pub fn with_channel_root(channel: &str, root: Root) -> Result<TrustState, Error> {
        let mut state = TrustState::pinned();
        *state.root_mut(channel)? = root;
        Ok(state)
    }

    /// The root `channel`'s manifests are checked against: never another
    /// channel's. A channel with no root of its own is refused.
    pub fn root_for(&self, channel: &str) -> Result<Root, Error> {
        if channel == crate::keys::STABLE_CHANNEL {
            return Ok(self.root.clone());
        }
        let pinned = crate::keys::pinned_root_for(channel)?;
        Ok(self.channel_roots.get(channel).cloned().unwrap_or(pinned))
    }

    /// Trusts `root` for `channel` from now on, every other channel's root
    /// as it was. Refused for a channel with no root of its own.
    pub fn set_channel_root(&mut self, channel: &str, root: Root) -> Result<(), Error> {
        *self.root_mut(channel)? = root;
        Ok(())
    }

    /// `channel`'s root, to change: kept in `channel_roots` from now on for
    /// any channel but `stable`.
    fn root_mut(&mut self, channel: &str) -> Result<&mut Root, Error> {
        if channel == crate::keys::STABLE_CHANNEL {
            return Ok(&mut self.root);
        }
        let pinned = crate::keys::pinned_root_for(channel)?;
        Ok(self.channel_roots.entry(channel.to_owned()).or_insert(pinned))
    }

    /// Reads the state kept at `path`, or the pinned one when there is none,
    /// made to agree with the root this build pins ([`TrustState::reconcile`]).
    pub fn load(path: &Path) -> Result<TrustState, Error> {
        TrustState::load_with(path, &crate::keys::pinned_root())
    }

    /// [`TrustState::load`] against a pinned `stable` root given here: what
    /// the tests use, so they hold on the day the pinned root becomes the
    /// YubiKeys'. Every other channel is reconciled with its own pin.
    pub fn load_with(path: &Path, pinned: &Root) -> Result<TrustState, Error> {
        TrustState::load_channel_with(path, crate::keys::STABLE_CHANNEL, pinned)
    }

    /// [`TrustState::load`] with `pinned` standing in for `channel`'s pin
    /// (`pill-release verify --channel redpill --root …`); every other
    /// channel against its own. Refused for a channel with no root.
    pub fn load_channel_with(path: &Path, channel: &str, pinned: &Root) -> Result<TrustState, Error> {
        crate::keys::pinned_root_for(channel)?;
        match std::fs::read(path) {
            Ok(bytes) => {
                let saved: TrustState = serde_json::from_slice(&bytes).map_err(|err| Error::Malformed(format!("{}: {err}", path.display())))?;
                Ok(saved.reconcile_with(channel, pinned))
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => TrustState::with_channel_root(channel, pinned.clone()),
            Err(err) => Err(Error::Io(format!("{}: {err}", path.display()))),
        }
    }

    /// A saved state, made to agree with the roots a build pins: `stable`'s
    /// with `pinned`, every other channel's with its own pin
    /// ([`crate::keys::pinned_root_for`]). A saved root of a channel this
    /// build has no root for is dropped, as is one saved for `stable` among
    /// the other channels' (`stable`'s is `root`, always).
    ///
    /// Each channel's saved root is dropped for its pinned one when:
    ///
    /// - it fails the checks a `root.json` gets ([`Root::validate`]), such
    ///   as a threshold of 0;
    /// - it is the test keys' and the build pins a real root (what that
    ///   channel had seen was test releases, and is forgotten too);
    /// - in a shipped build ([`crate::keys::TEST_FIXTURES`] off), under a
    ///   real pin, it names a published test key, whatever its `test` mark
    ///   says: a test fixture's root (`keys::test::fixture_root`) left in a
    ///   real data folder, which anyone could sign for (forgotten the same
    ///   way);
    /// - it is older than the pinned one (a lower `root_version`), or
    ///   another root at the same version.
    ///
    /// A saved root newer than the pinned one (walked to with
    /// [`TrustState::advance_root`]) is kept, and a real one is never
    /// swapped for the test keys. Whatever either root revoked stays
    /// revoked in the root kept. One channel's root, and what it had seen,
    /// never moves another's.
    pub fn reconcile(self, pinned: &Root) -> TrustState {
        self.reconcile_with(crate::keys::STABLE_CHANNEL, pinned)
    }

    /// [`TrustState::reconcile`] with `pinned` as `channel`'s pin, every
    /// other channel against its own. A channel other than `stable` with no
    /// saved root takes `pinned` as its root, as a state that had never
    /// seen any would.
    pub fn reconcile_with(self, channel: &str, pinned: &Root) -> TrustState {
        let stable_pin = if channel == crate::keys::STABLE_CHANNEL { pinned.clone() } else { crate::keys::pinned_root() };
        let mut state = self.reconcile_channel(crate::keys::STABLE_CHANNEL, &stable_pin);
        let saved: Vec<String> = state.channel_roots.keys().cloned().collect();
        for other in saved {
            let pin = match crate::keys::pinned_root_for(&other) {
                Ok(_) if other == crate::keys::STABLE_CHANNEL => None,
                Ok(_) if other == channel => Some(pinned.clone()),
                Ok(pin) => Some(pin),
                Err(_) => None,
            };
            match pin {
                Some(pin) => state = state.reconcile_channel(&other, &pin),
                None => {
                    state.channel_roots.remove(&other);
                }
            }
        }
        if channel != crate::keys::STABLE_CHANNEL && crate::keys::pinned_root_for(channel).is_ok() {
            state.channel_roots.entry(channel.to_owned()).or_insert_with(|| pinned.clone());
        }
        state.reconcile_sigstore();
        state
    }

    /// [`TrustState::reconcile`] of one channel's saved root against
    /// `pinned`, that channel's pin; the other channels left as they are.
    /// For a channel with no saved root (it is on its pin) nothing changes.
    pub fn reconcile_channel(mut self, channel: &str, pinned: &Root) -> TrustState {
        let stable = channel == crate::keys::STABLE_CHANNEL;
        if !stable && !self.channel_roots.contains_key(channel) {
            return self;
        }
        let held = if stable { &mut self.root } else { self.channel_roots.get_mut(channel).expect("a saved root, looked for above") };
        if reconcile_root(held, pinned) {
            self.seen.remove(channel);
        }
        self
    }

    /// Keeps the state at `path`, whole or not at all.
    pub fn save(&self, path: &Path) -> Result<(), Error> {
        let text = serde_json::to_vec_pretty(self).map_err(|err| Error::Io(err.to_string()))?;
        write_atomic(path, &text)
    }

    /// Walks the `stable` root forward to `next`, signed by the keys of the
    /// root held.
    pub fn advance_root(&mut self, next: &[u8], signatures: &[String]) -> Result<(), Error> {
        self.advance_channel_root(crate::keys::STABLE_CHANNEL, next, signatures)
    }

    /// Walks `channel`'s root forward to `next`, signed by the keys of that
    /// channel's root held. No other channel's root moves.
    pub fn advance_channel_root(&mut self, channel: &str, next: &[u8], signatures: &[String]) -> Result<(), Error> {
        let advanced = self.root_for(channel)?.advance(next, signatures)?;
        *self.root_mut(channel)? = advanced;
        Ok(())
    }

    /// The check of a manifest's bytes and signatures, without taking it:
    /// against the root of the verifier's channel (`check.channel`) alone.
    pub fn verify(&self, bytes: &[u8], signatures: &[String], check: &Check<'_>) -> Result<Manifest, Error> {
        let root = self.root_for(check.channel)?;
        root.check(bytes, MANIFEST_NAMESPACE, signatures)?;
        let manifest = Manifest::parse(bytes)?;
        if manifest.channel != check.channel {
            return Err(Error::WrongChannel { got: manifest.channel, want: check.channel.to_owned() });
        }
        if manifest.root_version > root.root_version {
            return Err(Error::NeedsNewerRoot { manifest: manifest.root_version, held: root.root_version });
        }
        if check.now >= manifest.expires_at {
            return Err(Error::Expired { expires_at: manifest.expires_at, now: check.now });
        }
        let digest = hex(&Sha256::digest(bytes));
        if let Some(seen) = self.seen.get(&manifest.channel) {
            if manifest.manifest_seq < seen.seq {
                return Err(Error::StaleSeq { got: manifest.manifest_seq, highest: seen.seq });
            }
            if manifest.manifest_seq == seen.seq && digest != seen.sha256 {
                return Err(Error::StaleSeq { got: manifest.manifest_seq, highest: seen.seq });
            }
        }
        if let Some(current) = check.current {
            let (to, from) = (Version::parse(&manifest.version)?, Version::parse(current)?);
            if to < from && !check.allow_downgrade {
                return Err(Error::Downgrade { to: manifest.version.clone(), from: current.to_owned() });
            }
        }
        Ok(manifest)
    }

    /// A rollout's pinned manifest checked again from its bytes: signed by
    /// `channel`'s root alone, of `channel`, and of a root this verifier
    /// holds. Not refused for having expired since, nor for a newer manifest
    /// taken since: its rollout began while it was the newest and good. The
    /// caller checks its version and digest.
    pub fn verify_pinned(&self, channel: &str, bytes: &[u8], signatures: &[String]) -> Result<Manifest, Error> {
        let root = self.root_for(channel)?;
        root.check(bytes, MANIFEST_NAMESPACE, signatures)?;
        let manifest = Manifest::parse(bytes)?;
        if manifest.channel != channel {
            return Err(Error::WrongChannel { got: manifest.channel, want: channel.to_owned() });
        }
        if manifest.root_version > root.root_version {
            return Err(Error::NeedsNewerRoot { manifest: manifest.root_version, held: root.root_version });
        }
        Ok(manifest)
    }

    /// A channel's What's New feed (`channels/<channel>-whats-new.json`),
    /// checked as a manifest is before anything in it is shown: signed under
    /// [`crate::whats_new::WHATS_NEW_NAMESPACE`] by `channel`'s root alone,
    /// a feed of a good shape ([`WhatsNewFeed::parse_structural`]), and of
    /// `channel`. Its wording was linted when it was signed
    /// (`pill-release whats-new sign`); it is not linted again here, so a
    /// later build's stricter wording rules never refuse a feed already
    /// published.
    pub fn verify_whats_new(&self, channel: &str, bytes: &[u8], signatures: &[String]) -> Result<WhatsNewFeed, Error> {
        self.root_for(channel)?.check(bytes, crate::whats_new::WHATS_NEW_NAMESPACE, signatures)?;
        let feed = WhatsNewFeed::parse_structural(bytes)?;
        if feed.channel != channel {
            return Err(Error::WrongChannel { got: feed.channel, want: channel.to_owned() });
        }
        Ok(feed)
    }

    /// Takes a manifest [`TrustState::verify`] passed: its seq is now the
    /// floor.
    pub fn accept(&mut self, manifest: &Manifest, bytes: &[u8]) {
        let seen = Seen { seq: manifest.manifest_seq, sha256: hex(&Sha256::digest(bytes)), version: manifest.version.clone() };
        let keep = self.seen.get(&manifest.channel).is_none_or(|old| old.seq <= seen.seq);
        if keep {
            self.seen.insert(manifest.channel.clone(), seen);
        }
    }
}

/// One channel's saved root, made to agree with that channel's pin (the
/// rules on [`TrustState::reconcile`]). Answers whether what the channel had
/// seen is to be forgotten: its root was the test keys'.
fn reconcile_root(held: &mut Root, pinned: &Root) -> bool {
    let saved = &*held;
    let stray_fixture = !crate::keys::TEST_FIXTURES && !pinned.test && crate::keys::test::names_a_published_key(saved);
    let test_to_real = (saved.test || stray_fixture) && !pinned.test;
    let replace = if saved.validate().is_err() || test_to_real {
        true
    } else if !saved.test && pinned.test {
        false
    } else if saved.root_version != pinned.root_version {
        saved.root_version < pinned.root_version
    } else {
        !same_keys(saved, pinned)
    };
    if replace {
        let revoked = std::mem::take(&mut held.revoked);
        *held = pinned.clone();
        merge_revoked(held, &revoked);
    }
    merge_revoked(held, &pinned.revoked);
    test_to_real
}

/// Two roots alike but for what they revoke.
fn same_keys(a: &Root, b: &Root) -> bool {
    a.schema == b.schema && a.root_version == b.root_version && a.threshold == b.threshold && a.keys == b.keys && a.test == b.test
}

fn merge_revoked(root: &mut Root, revoked: &[String]) {
    for r in revoked {
        if !root.revoked.contains(r) {
            root.revoked.push(r.clone());
        }
    }
}

/// The artifact's bytes, checked whole against its digest and size.
pub fn verify_bytes(bytes: &[u8], artifact: &Artifact) -> Result<(), Error> {
    if bytes.len() as u64 != artifact.size {
        return Err(Error::SizeMismatch { name: artifact.name.clone(), got: bytes.len() as u64, want: artifact.size });
    }
    let got = hex(&Sha256::digest(bytes));
    if got != artifact.sha256 {
        return Err(Error::HashMismatch { name: artifact.name.clone(), got, want: artifact.sha256.clone() });
    }
    Ok(())
}

/// The file, checked whole against the artifact's digest and size: both of
/// the bytes read, in one pass over one open file.
pub fn verify_file(path: &Path, artifact: &Artifact) -> Result<(), Error> {
    let (got, size) = digest_file(path)?;
    if size != artifact.size {
        return Err(Error::SizeMismatch { name: artifact.name.clone(), got: size, want: artifact.size });
    }
    if got != artifact.sha256 {
        return Err(Error::HashMismatch { name: artifact.name.clone(), got, want: artifact.sha256.clone() });
    }
    Ok(())
}

/// A file's SHA-256, in lowercase hex.
pub fn sha256_file(path: &Path) -> Result<String, Error> {
    digest_file(path).map(|(digest, _)| digest)
}

/// The SHA-256 of all `from` holds, in lowercase hex: of a file already open,
/// whatever its path names meanwhile.
pub fn sha256_of(from: impl Read) -> std::io::Result<String> {
    digest(from).map(|(digest, _)| digest)
}

/// A file's SHA-256, in lowercase hex, and how many bytes it is of.
fn digest_file(path: &Path) -> Result<(String, u64), Error> {
    std::fs::File::open(path).and_then(digest).map_err(|err| Error::Io(format!("{}: {err}", path.display())))
}

fn digest(mut from: impl Read) -> std::io::Result<(String, u64)> {
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut size = 0u64;
    loop {
        let n = from.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    Ok((hex(&hasher.finalize()), size))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Writes a file whole or not at all: a new temporary beside it, of a name
/// no one can tell beforehand and never one already there, synced, then
/// renamed over it, and the folder synced so the rename survives a crash.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), Error> {
    use std::io::Write;
    let io = |err: std::io::Error| Error::Io(format!("{}: {err}", path.display()));
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(io)?;
    }
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).map_err(|err| Error::Io(format!("{}: no random bytes: {err}", path.display())))?;
    let tmp = path.with_extension(format!("tmp.{}", hex(&random)));
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(io)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if let Err(err) = written.and_then(|()| std::fs::rename(&tmp, path)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(io(err));
    }
    sync_dir(path).map_err(io)
}

/// Syncs the folder that holds `path`, where a folder can be opened to
/// sync (not on Windows, where the rename is durable on its own).
fn sync_dir(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        let dir = match path.parent() {
            Some(dir) if !dir.as_os_str().is_empty() => dir,
            _ => Path::new("."),
        };
        std::fs::File::open(dir)?.sync_all()?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}
