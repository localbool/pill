//! Where a `stable` release was built, checked with no network and no other
//! program: its SLSA provenance, beside the YubiKeys' signature.
//!
//! `release.yml` attests every file of a release with GitHub's
//! `actions/attest-build-provenance`, and the attestation is published beside
//! them ([`BUNDLE`]). An update of a `stable` install is then held to two
//! things: the manifest signed on a YubiKey, and a Sigstore bundle that says
//! this repository's `release.yml`, on a run from the commit the manifest
//! names, made this very file. The runner a certificate names is the one the
//! workflow's `attest` job ran on, always GitHub's; the files it attests are
//! the ones the run's own jobs built, Linux x86_64's on a larger runner that
//! is not GitHub's.
//!
//! What fails is refused ([`DEFAULT_MODE`]). Until [`LOCKED`] is set,
//! [`MODE_VAR`] saying `warn` has it only said in the log, until Pill is
//! started again without it.
//!
//! - [`SigstoreRoot`]: what a bundle is checked against. The one this build
//!   pins is `keys/sigstore-trusted-root.json`. It is never the last word:
//!   Sigstore changes its keys, so a newer one takes its place
//!   ([`TrustState::advance_sigstore`]) and is kept in `release-trust.json`.
//!   It is published beside a release's bundle ([`ROOT_UPDATE`]), where every
//!   updater looks before it checks one, so an install however old can take
//!   the release that brings it.
//!
//!   A manifest needs one YubiKey, and a newer root two, under
//!   [`SIGSTORE_ROOT_NAMESPACE`] ([`SIGSTORE_ROOT_DEVICES`]): one lost or
//!   stolen signs a manifest, but cannot also say whose provenance is good.
//!   Both together can, for they may name keys of their own as Sigstore's. A
//!   root changes those keys and no more: who builds a release, on what, and
//!   which logs must hold it are this build's own ([`SigstoreRoot::loosens`]).
//! - [`TrustState::verify_provenance`]: the check of one file.
//! - [`attest`]: what each updater runs before it fetches a file: whether the
//!   release needs provenance at all, where it is looked for, and what a
//!   failure does ([`Mode`]).
//!
//! Only `stable` has provenance: a `redpill` build is not `release.yml`'s.
//! Nor is one signed by test keys, unless its trust state was given a test
//! [`SigstoreRoot`] to hold it to.

use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;

use serde::Deserialize;

use crate::manifest::{Artifact, Manifest};
use crate::root::Root;
use crate::sigstore::{self, Needs, TrustedRoot};
use crate::trust::{SignedSigstoreRoot, TrustState};
use crate::Error;

pub mod test;

/// A release's provenance, in its folder: one Sigstore bundle, of every file.
pub const BUNDLE: &str = "slsa-provenance.sigstore.json";
/// A newer [`SigstoreRoot`], beside a release's [`BUNDLE`], and its
/// signature's file is this with `.sig`.
pub const ROOT_UPDATE: &str = "sigstore-trusted-root.json";
/// The namespace a [`SigstoreRoot`] is signed under.
pub const SIGSTORE_ROOT_NAMESPACE: &str = "pill-sigstore-root";
pub const SIGSTORE_ROOT_SCHEMA: u32 = 1;
/// How many different YubiKeys must sign a [`SigstoreRoot`]
/// ([`crate::root::RootKey::signer_device`]), however few sign a release.
pub const SIGSTORE_ROOT_DEVICES: usize = 2;
/// The most a `sigstore_version` may go up at once. Room for a machine that
/// was off through many changes of Sigstore's keys, and none for a version so
/// high that nothing could ever follow it.
pub const MOST_AHEAD: u64 = 16;
/// The most a bundle, a root or a signature may be.
pub const MOST: u64 = 1 << 20;
/// The most signatures of one [`SigstoreRoot`] that are kept and handed on
/// ([`kept_signatures`]).
pub const MOST_SIGNATURES: usize = 16;

const PINNED: &str = match option_env!("PILL_SIGSTORE_ROOT_JSON") {
    Some(text) => text,
    None => include_str!("../keys/sigstore-trusted-root.json"),
};

// ---------------------------------------------------------------------------
// The mode
// ---------------------------------------------------------------------------

/// What an update does with a release whose provenance does not check.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// Says so in the log, and goes on: on the manifest's signature alone, as
    /// before there was any.
    Warn,
    /// Refuses it.
    Enforce,
}

/// Picks the mode: `enforce` or `warn`. It lasts until Pill is started again
/// without it: Pill's own updates and restarts keep it, and any hub or node
/// this process starts inherits it.
pub const MODE_VAR: &str = "PILL_SLSA_VERIFY";
/// The mode with nothing said. `Enforce`, as every updater has been seen to
/// take real releases with it, a change of Sigstore's root among them. Until
/// [`LOCKED`] is set, [`MODE_VAR`] saying `warn` is the way past it in an
/// emergency.
pub const DEFAULT_MODE: Mode = Mode::Enforce;
/// Once set, [`MODE_VAR`] no longer weakens anything: `Enforce`, always.
pub const LOCKED: bool = false;

/// This run's mode.
pub fn mode() -> Mode {
    mode_from(std::env::var(MODE_VAR).ok().as_deref(), DEFAULT_MODE, LOCKED)
}

/// Something else than the two words is taken for the stricter: whoever set
/// it did not ask for `warn`.
fn mode_from(said: Option<&str>, default: Mode, locked: bool) -> Mode {
    if locked {
        return Mode::Enforce;
    }
    match said.map(str::trim).filter(|said| !said.is_empty()) {
        None => default,
        Some(said) if said.eq_ignore_ascii_case("warn") => Mode::Warn,
        Some(_) => Mode::Enforce,
    }
}

// ---------------------------------------------------------------------------
// What a bundle is checked against
// ---------------------------------------------------------------------------

/// Who may have built a release, and which Sigstore says so. A field a later
/// build adds is passed over here; one that must be heeded raises `schema`.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct SigstoreRoot {
    pub schema: u32,
    /// Goes up with each: one is only ever replaced by a higher.
    pub sigstore_version: u64,
    pub builder: Builder,
    /// A bundle must check against one of these, whole.
    pub instances: Vec<Instance>,
    /// Of test keys: taken only by a trust state that is itself a test's.
    #[serde(default)]
    pub test: bool,
}

/// The workflow a release is built by.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Builder {
    /// Who said to Sigstore which workflow it was.
    pub issuer: String,
    /// `https://github.com/<owner>/<repo>`.
    pub repository: String,
    /// `.github/workflows/<file>`.
    pub workflow: String,
    /// The branch any release may be built on (a run started by hand). One
    /// may also be on its own branch, `release/v<version>`, or its own tag,
    /// `v<version>`.
    pub default_branch: String,
}

/// One Sigstore. GitHub has a public repository's workflows sign with
/// Sigstore's public one, and a private repository's with its own, whose
/// certificates and logs are others: each is an instance, with what it is
/// held to. (GitHub replaces its own's every half a year, so one pinned would
/// soon check nothing: it is not. A repository made private again needs a build
/// that pins it first: it has no logs, so no signed root may add it.)
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Instance {
    pub id: String,
    /// The runners its certificates may name: `github-hosted`, `self-hosted`.
    pub runner_environments: Vec<String>,
    /// Whether a signature must be in its transparency log. One with no log
    /// vouches for the time with RFC 3161 timestamps alone.
    pub require_tlog: bool,
    /// Whether a certificate must be in its certificate log.
    pub require_sct: bool,
    /// Sigstore's own `trusted_root.json`, as it is.
    pub trusted_root: TrustedRoot,
}

impl Instance {
    fn needs(&self) -> Needs {
        Needs { tlog: self.require_tlog, sct: self.require_sct }
    }
}

impl SigstoreRoot {
    /// The one this build pins.
    pub fn pinned() -> SigstoreRoot {
        SigstoreRoot::parse(PINNED.as_bytes()).expect("keys/sigstore-trusted-root.json is a valid root")
    }

    /// Whether `text` says just what the one this build pins does.
    pub fn is_pinned(text: &[u8]) -> bool {
        same_json(text, PINNED.as_bytes())
    }

    /// Reads one, and that this build can check bundles with it: a root of
    /// keys it cannot read is refused here, never taken and found out later.
    pub fn parse(bytes: &[u8]) -> Result<SigstoreRoot, Error> {
        let bad = |why: String| Error::Malformed(format!("the Sigstore root: {why}"));
        let root: SigstoreRoot = serde_json::from_slice(bytes).map_err(|err| bad(err.to_string()))?;
        if root.schema != SIGSTORE_ROOT_SCHEMA {
            return Err(bad(format!("of shape {}; this build reads shape {SIGSTORE_ROOT_SCHEMA}", root.schema)));
        }
        let Builder { issuer, repository, workflow, default_branch } = &root.builder;
        if !issuer.starts_with("https://") || !repository.starts_with("https://") || !workflow.starts_with(".github/workflows/") || default_branch.is_empty() {
            return Err(bad("it does not name the workflow releases are built by".into()));
        }
        if root.instances.is_empty() {
            return Err(bad("it names no Sigstore".into()));
        }
        for instance in &root.instances {
            let bad = |why: &str| bad(format!("{}: {why}", instance.id));
            instance.trusted_root.validate(instance.needs()).map_err(|why| bad(&why))?;
            if instance.runner_environments.is_empty() {
                return Err(bad("it names no runner"));
            }
        }
        Ok(root)
    }
}

impl SigstoreRoot {
    /// What this root lets by that `pinned` would not: another builder, or a
    /// Sigstore with fewer logs or more kinds of runner than any of `pinned`'s
    /// own. Empty: it changes Sigstore's keys alone, or is the stricter.
    pub fn loosens(&self, pinned: &SigstoreRoot) -> Vec<String> {
        let mut out = Vec::new();
        let (new, old) = (&self.builder, &pinned.builder);
        for (what, new, old) in [
            ("issuer", &new.issuer, &old.issuer),
            ("repository", &new.repository, &old.repository),
            ("workflow", &new.workflow, &old.workflow),
            ("default_branch", &new.default_branch, &old.default_branch),
        ] {
            if new != old {
                out.push(format!("builder.{what} is `{new}`, not `{old}`"));
            }
        }
        for instance in &self.instances {
            // Any one instance takes a bundle, so each is held to one of
            // `pinned`'s, whatever it calls itself.
            let over = |held: &Instance| -> Vec<String> {
                let off = |what: &str, now: bool, was: bool| (was && !now).then(|| format!("{}: {what} is off", instance.id));
                let runners = instance.runner_environments.iter().filter(|runner| !held.runner_environments.contains(runner));
                off("require_tlog", instance.require_tlog, held.require_tlog)
                    .into_iter()
                    .chain(off("require_sct", instance.require_sct, held.require_sct))
                    .chain(runners.map(|runner| format!("{}: runner_environments has `{runner}`", instance.id)))
                    .collect()
            };
            out.extend(pinned.instances.iter().map(over).min_by_key(Vec::len).unwrap_or_default());
        }
        out
    }

    /// All it says, a line each: its version, who builds a release, and of
    /// each Sigstore what is asked and every key.
    pub fn describe(&self) -> Vec<String> {
        let Builder { issuer, repository, workflow, default_branch } = &self.builder;
        let mut out = vec![
            format!("sigstore_version {}", self.sigstore_version),
            format!("builder.issuer {issuer}"),
            format!("builder.repository {repository}"),
            format!("builder.workflow {workflow}"),
            format!("builder.default_branch {default_branch}"),
        ];
        for Instance { id, runner_environments, require_tlog, require_sct, trusted_root } in &self.instances {
            out.extend([format!("{id}: runner_environments {}", runner_environments.join(", ")), format!("{id}: require_tlog {require_tlog}"), format!("{id}: require_sct {require_sct}")]);
            out.extend(trusted_root.describe().into_iter().map(|key| format!("{id}: {key}")));
        }
        out
    }

    /// How many logs and authorities it names that this build does not read
    /// ([`TrustedRoot::skipped_unreadable`]).
    pub fn skipped_unreadable(&self) -> usize {
        self.instances.iter().map(|instance| instance.trusted_root.skipped_unreadable()).sum()
    }
}

/// Those of `signatures` to keep with the [`SigstoreRoot`] `root`, in their
/// order and one of each key's: every good one by a key `release` names, and
/// every good one by a key it does not. Those last count for nothing where
/// `release` is held ([`Root::check_devices`]), but an install whose own release
/// root is an older one may need them: once a YubiKey is replaced, one install
/// knows the old one and another the new, and the root goes from one to the
/// other. Of two by one key, named or not, the one its PIN was given for, which
/// another install may ask for. Never one by a key `release` revokes, nor one
/// that is not of `root`.
///
/// Anyone can make a key and sign with it, so no more than [`MOST_SIGNATURES`]
/// are kept, nor more than [`MOST`] bytes of them, those that count first.
pub fn kept_signatures(release: &Root, root: &[u8], signatures: &[String]) -> Vec<String> {
    let (mut kept, mut keys, mut size) = (BTreeMap::new(), BTreeSet::new(), 0);
    // Answers whether there is room for more: past it, no more are checked.
    let mut keep = |at: usize, key: (bool, String)| {
        // On lines of its own in the file, whether or not its last is ended.
        let more = signatures[at].len() as u64 + u64::from(!signatures[at].ends_with('\n'));
        if kept.len() < MOST_SIGNATURES && size + more <= MOST && keys.insert(key) {
            size += more;
            kept.insert(at, signatures[at].clone());
        }
        kept.len() < MOST_SIGNATURES
    };
    let mut room = true;
    let mut without_pin = Vec::new();
    for (at, sig) in signatures.iter().enumerate() {
        match release.signer_and_pin(root, SIGSTORE_ROOT_NAMESPACE, sig) {
            Ok((key, true)) => room = keep(at, (true, key.id.clone())),
            Ok((key, false)) => without_pin.push((at, key.id.clone())),
            Err(_) => {}
        }
    }
    for (at, id) in without_pin.drain(..) {
        room = keep(at, (true, id));
    }
    for (at, sig) in signatures.iter().enumerate() {
        if !room {
            break;
        }
        match release.unnamed_signer(root, SIGSTORE_ROOT_NAMESPACE, sig) {
            Ok((fingerprint, true)) => room = keep(at, (false, fingerprint)),
            Ok((fingerprint, false)) => without_pin.push((at, fingerprint)),
            Err(_) => {}
        }
    }
    for (at, fingerprint) in without_pin {
        keep(at, (false, fingerprint));
    }
    kept.into_values().collect()
}

/// The signatures in a [`SigstoreRoot`]'s signature file, each as its bytes are
/// there: what every install reads, and whoever checks a file as one does.
pub fn signatures_of(file: &[u8]) -> Vec<String> {
    crate::split_signatures(&String::from_utf8_lossy(file)).into_iter().map(str::to_owned).collect()
}

/// The signature file `root` is handed on with, by a verifier that holds
/// `release` ([`kept_signatures`], asked again: a key may have been revoked
/// since they were kept).
pub fn signature_file(release: &Root, root: &[u8], signatures: &[String]) -> Vec<u8> {
    // Each on lines of its own, whether or not its last one was ended.
    kept_signatures(release, root, signatures).into_iter().map(|sig| if sig.ends_with('\n') { sig } else { format!("{sig}\n") }).collect::<String>().into_bytes()
}

/// Whether two files say the same, however each is laid out: what this build
/// passes over in one too, for a later build may heed it.
fn same_json(a: &[u8], b: &[u8]) -> bool {
    let read = |text| serde_json::from_slice::<serde_json::Value>(text).ok();
    read(a).is_some_and(|a| read(b) == Some(a))
}

/// What a file's provenance says of it, once checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Attested {
    /// The [`Instance`] that vouches for it.
    pub instance: String,
    pub repository: String,
    /// `refs/heads/main`, `refs/heads/release/v1.2.3` or `refs/tags/v1.2.3`.
    pub git_ref: String,
    pub commit: String,
    pub runner: String,
    /// Unix seconds.
    pub signed_at: u64,
}

/// An in-toto statement of a build.
#[derive(Deserialize)]
struct Statement {
    #[serde(rename = "_type")]
    kind: String,
    #[serde(rename = "predicateType")]
    predicate_type: String,
    subject: Vec<Subject>,
}

#[derive(Deserialize)]
struct Subject {
    #[serde(default)]
    name: String,
    digest: std::collections::BTreeMap<String, String>,
}

impl SigstoreRoot {
    /// Checks that `bundle` says `artifact` of `manifest`'s release was built
    /// by the release workflow, from the commit the manifest names. The
    /// file's own bytes are the caller's to hold to `artifact`'s SHA-256.
    pub fn verify(&self, bundle: &[u8], manifest: &Manifest, artifact: &Artifact) -> Result<Attested, Error> {
        let mut why = Vec::new();
        for instance in &self.instances {
            match self.verify_by(instance, bundle, manifest, artifact) {
                Ok(attested) => return Ok(attested),
                Err(err) => why.push(format!("{}: {err}", instance.id)),
            }
        }
        Err(Error::BadProvenance { name: artifact.name.clone(), why: why.join("; ") })
    }

    fn verify_by(&self, instance: &Instance, bundle: &[u8], manifest: &Manifest, artifact: &Artifact) -> Result<Attested, String> {
        let signed = sigstore::verify(bundle, &instance.trusted_root, instance.needs())?;

        // Who: the certificate, which Sigstore wrote from what GitHub said of
        // the run, never the statement, which the run wrote itself.
        let said = |n: u32, what: &str| signed.signer.fulcio(n)?.ok_or_else(|| format!("the certificate does not say its {what}"));
        let hold = |n: u32, what: &str, want: &str| match said(n, what)? {
            got if got == want => Ok(got),
            got => Err(format!("its {what} is `{got}`, not `{want}`")),
        };
        let builder = &self.builder;
        hold(8, "identity issuer", &builder.issuer)?;
        let repository = hold(12, "source repository", &builder.repository)?;
        let git_ref = said(14, "source ref")?;
        let version = manifest.version.trim_start_matches('v');
        let own = [format!("refs/heads/{}", builder.default_branch), format!("refs/heads/release/v{version}"), format!("refs/tags/v{version}")];
        if !own.contains(&git_ref) {
            return Err(format!("it was built on `{git_ref}`, which v{version} is not released from"));
        }
        let workflow = format!("{}/{}@{git_ref}", builder.repository, builder.workflow);
        hold(9, "build signer", &workflow)?;
        if signed.signer.san != workflow {
            return Err(format!("it was signed by `{}`, not `{workflow}`", signed.signer.san));
        }
        let commit = said(13, "source commit")?;
        let full = |commit: &str| commit.len() == 40 && commit.bytes().all(|b| b.is_ascii_hexdigit());
        if !full(&manifest.commit) {
            return Err(format!("the manifest names no full commit (`{}`) for it to have been built from", manifest.commit));
        }
        if !commit.eq_ignore_ascii_case(&manifest.commit) {
            return Err(format!("it was built from the commit {commit}, not {}, which the manifest names", manifest.commit));
        }
        hold(10, "build signer's commit", &commit)?;
        let runner = said(11, "runner")?;
        if !instance.runner_environments.contains(&runner) {
            return Err(format!("it was built on a `{runner}` runner, not {}", instance.runner_environments.join(" or ")));
        }

        // What: the statement, which must name the file.
        let statement: Statement = serde_json::from_slice(&signed.payload).map_err(|err| format!("the statement does not read: {err}"))?;
        if statement.kind != "https://in-toto.io/Statement/v1" || statement.predicate_type != "https://slsa.dev/provenance/v1" {
            return Err(format!("the statement is a `{}` of `{}`, not SLSA provenance", statement.kind, statement.predicate_type));
        }
        if !statement.subject.iter().any(|subject| subject.name == artifact.name && subject.digest.get("sha256").is_some_and(|sha256| sha256.eq_ignore_ascii_case(&artifact.sha256))) {
            return Err(format!("it does not attest {} with the SHA-256 {}", artifact.name, artifact.sha256));
        }
        Ok(Attested { instance: instance.id.clone(), repository, git_ref, commit, runner, signed_at: signed.signed_at })
    }
}

// ---------------------------------------------------------------------------
// The trust state
// ---------------------------------------------------------------------------

impl TrustState {
    /// What provenance is checked against now: the one advanced to, else the
    /// one this build pins.
    pub fn sigstore_root(&self) -> SigstoreRoot {
        self.saved_sigstore().unwrap_or_else(SigstoreRoot::pinned)
    }

    /// The saved [`SigstoreRoot`], while the release root held still vouches
    /// for it, and it is later than the one this build pins.
    fn saved_sigstore(&self) -> Option<SigstoreRoot> {
        self.vouched(self.sigstore.as_ref()?).ok().filter(|root| root.test || root.sigstore_version > SigstoreRoot::pinned().sigstore_version)
    }

    /// The saved root provenance is checked against now, as it was signed: its
    /// very text, and its signatures' file. None while it is no later than the
    /// one this build pins.
    fn signed_sigstore(&self) -> Option<(Vec<u8>, Vec<u8>)> {
        self.saved_sigstore().filter(|root| root.sigstore_version > SigstoreRoot::pinned().sigstore_version)?;
        let SignedSigstoreRoot { root, signatures } = self.sigstore.as_ref()?;
        Some((root.clone().into_bytes(), signature_file(&self.root, root.as_bytes(), signatures)))
    }

    /// Whether `root` says just what the one provenance is checked against now
    /// does.
    pub fn holds_sigstore(&self, root: &[u8]) -> bool {
        let held = if self.saved_sigstore().is_some() { self.sigstore.as_ref().map_or("", |signed| &signed.root) } else { PINNED };
        same_json(root, held.as_bytes())
    }

    /// Reads `signed`, once enough of the keys `stable`'s release root names
    /// now signed it, none of them revoked: of [`SIGSTORE_ROOT_DEVICES`]
    /// different YubiKeys, each one the release root says holds its key; but
    /// for a test's root, which has its own threshold. Refused if it would let
    /// by what this build does not ([`SigstoreRoot::loosens`]).
    fn vouched(&self, signed: &SignedSigstoreRoot) -> Result<SigstoreRoot, Error> {
        let (text, by) = (signed.root.as_bytes(), &signed.signatures);
        let least = if self.root.test { 1 } else { SIGSTORE_ROOT_DEVICES };
        self.root.check_devices(text, SIGSTORE_ROOT_NAMESPACE, by, least)?;
        let root = SigstoreRoot::parse(text)?;
        if root.test {
            // A root of test keys is a test's alone.
            return if self.is_of_test_keys() { Ok(root) } else { Err(Error::Malformed("the Sigstore root is one of test keys".into())) };
        }
        let looser = root.loosens(&SigstoreRoot::pinned());
        if !looser.is_empty() {
            return Err(Error::Malformed(format!("the Sigstore root may change Sigstore's keys, never what a release is held to: {}", looser.join("; "))));
        }
        Ok(root)
    }

    /// Whether `stable`'s root here is the published test keys'. In a shipped
    /// build it never is: [`TrustState::reconcile`] drops such a one.
    fn is_of_test_keys(&self) -> bool {
        self.root.test || crate::keys::test::names_a_published_key(&self.root)
    }

    /// Whether `channel`'s releases are held to their provenance: `stable`'s,
    /// signed by real keys; and by test keys, where the state holds a test
    /// [`SigstoreRoot`]. A fork's, built with a release root of its own
    /// (`PILL_RELEASE_ROOT_JSON`), are held to it too: it says who builds them
    /// with `PILL_SIGSTORE_ROOT_JSON`.
    pub fn needs_provenance(&self, channel: &str) -> bool {
        channel == crate::keys::STABLE_CHANNEL && (!self.is_of_test_keys() || self.sigstore_root().test)
    }

    /// Takes `next` in the place of the [`SigstoreRoot`] held, when two of
    /// `stable`'s YubiKeys signed it, it is a later one, by no more than
    /// [`MOST_AHEAD`], and it loosens nothing. Answers whether it was taken;
    /// one held already, or an older one, changes nothing.
    ///
    /// It is kept with its signatures, those of keys this release root does not
    /// name among them, for whoever it is handed on to ([`kept_signatures`]).
    pub fn advance_sigstore(&mut self, next: &[u8], signatures: &[String]) -> Result<bool, Error> {
        let text = String::from_utf8(next.to_vec()).map_err(|_| Error::Malformed("the Sigstore root is not text".into()))?;
        let root = self.vouched(&SignedSigstoreRoot { root: text.clone(), signatures: signatures.to_vec() })?;
        let held = self.sigstore_root();
        // A test's first takes the place of the real one pinned.
        if root.test == held.test {
            if root.sigstore_version <= held.sigstore_version {
                return Ok(false);
            }
            if root.sigstore_version - held.sigstore_version > MOST_AHEAD {
                return Err(Error::Malformed(format!("the Sigstore root is version {}, more than {MOST_AHEAD} past {}, the one held: install a newer release over this one, or take a signed one between them first (`sigstore-root adopt`, of a `pill-release` built from source: pill/docs/sigstore-root.md)", root.sigstore_version, held.sigstore_version)));
            }
        }
        let signed = SignedSigstoreRoot { signatures: kept_signatures(&self.root, next, signatures), root: text };
        // What is kept is enough by itself, for it is asked again at each load.
        self.vouched(&signed)?;
        self.sigstore = Some(signed);
        Ok(true)
    }

    /// Lets go of a saved [`SigstoreRoot`] this build has no use for: one no
    /// later than its own, that it cannot read or may not take, or whose
    /// signers the release root no longer trusts.
    pub(crate) fn reconcile_sigstore(&mut self) {
        if self.saved_sigstore().is_none() {
            self.sigstore = None;
        }
    }

    /// Checks that `bundle` attests `artifact` of `manifest`
    /// ([`SigstoreRoot::verify`]), whatever its channel.
    pub fn verify_provenance(&self, manifest: &Manifest, artifact: &Artifact, bundle: &[u8]) -> Result<Attested, Error> {
        self.sigstore_root().verify(bundle, manifest, artifact)
    }
}

// ---------------------------------------------------------------------------
// The updaters' gate
// ---------------------------------------------------------------------------

/// What came of [`attest`].
#[derive(Clone, Debug)]
pub enum Verdict {
    /// The release has no provenance to have.
    Exempt,
    /// It has, and it is good.
    Attested(Evidence),
    /// It could not be had, or is not good, and [`Mode::Warn`] goes on. To be
    /// said in the log.
    Unproven(Error),
}

/// A bundle that checked, and where it was.
#[derive(Clone, Debug)]
pub struct Evidence {
    pub attested: Attested,
    pub bundle: Vec<u8>,
    /// The signed [`SigstoreRoot`] it was checked against, and its signatures'
    /// file: to be adopted, and for whoever hands both on. Always there when
    /// that is a later one than this build pins, wherever it came from: found
    /// beside this bundle, or beside one looked at before it, or saved from an
    /// update long since. The pinned one, only when it was found signed. Never
    /// another than the one it was checked against.
    pub root_update: Option<(Vec<u8>, Vec<u8>)>,
}

impl Evidence {
    /// Takes the [`SigstoreRoot`] it came with into `trust`, if that is a
    /// newer one: answers whether it was, and `trust` is to be saved.
    pub fn adopt(&self, trust: &mut TrustState) -> Result<bool, Error> {
        self.root_update.as_ref().map_or(Ok(false), |(root, sig)| adopt(trust, root, sig))
    }
}

fn adopt(trust: &mut TrustState, root: &[u8], sig: &[u8]) -> Result<bool, Error> {
    trust.advance_sigstore(root, &signatures_of(sig))
}

/// The folders `artifact`'s provenance is looked for in, in order: `first`
/// (where the updater has its releases from), then those the signed manifest
/// says the file itself is in. A release's own, always: a hub-only release
/// that carries an older node build's manifest names that build's files.
pub fn folders(first: impl IntoIterator<Item = String>, artifact: &Artifact) -> Vec<String> {
    let beside = std::iter::once(&artifact.url).chain(&artifact.mirrors).filter_map(|url| url.rsplit_once('/')).map(|(folder, _)| folder.to_owned());
    let mut out: Vec<String> = Vec::new();
    for folder in first.into_iter().map(|folder| folder.trim_end_matches('/').to_owned()).chain(beside) {
        if !out.contains(&folder) {
            out.push(folder);
        }
    }
    out
}

/// Holds `artifact` of `manifest`, which `trust` has verified, to its
/// provenance, before anything of it is used (or fetched: it is checked
/// against the SHA-256 the manifest names, which the bytes are held to after).
///
/// The bundle is looked for in each of `folders`, had by `fetch` (a URL, for
/// no more than [`MOST`] bytes), until one is good. A signed newer
/// [`SigstoreRoot`] beside it is what it is checked against: that is how an
/// install whose own is out of date goes on updating, though that folder's own
/// bundle be spoilt and the good one another's. One that is not good is passed
/// over. `trust` itself is not changed: [`Evidence::adopt`].
pub async fn attest<Fetch, Got>(trust: &TrustState, manifest: &Manifest, artifact: &Artifact, folders: &[String], mode: Mode, fetch: Fetch) -> Result<Verdict, Error>
where
    Fetch: Fn(String) -> Got,
    Got: Future<Output = Result<Vec<u8>, String>>,
{
    if !trust.needs_provenance(&manifest.channel) {
        return Ok(Verdict::Exempt);
    }
    let mut trust = trust.clone();
    let (mut absent, mut bad, mut same) = (Vec::new(), None, None);
    for folder in folders {
        let bundle = match fetch(format!("{folder}/{BUNDLE}")).await {
            Ok(bundle) => bundle,
            Err(err) => {
                absent.push(err);
                continue;
            }
        };
        let update = format!("{folder}/{ROOT_UPDATE}");
        let beside = match fetch(update.clone()).await {
            Ok(root) => fetch(format!("{update}.sig")).await.ok().map(|sig| (root, sig)),
            Err(_) => None,
        };
        let taken = beside.as_ref().map(|(root, sig)| adopt(&mut trust, root, sig));
        // The one held already, signed, is no news here, but may be to whoever
        // this is handed on to. An older one is to nobody.
        if matches!(taken, Some(Ok(_))) && beside.as_ref().is_some_and(|(root, _)| trust.holds_sigstore(root)) {
            same = beside.map(|(root, sig)| {
                let sig = signature_file(&trust.root, &root, &signatures_of(&sig));
                (root, sig)
            });
        }
        match trust.verify_provenance(manifest, artifact, &bundle) {
            Ok(attested) => {
                // The newest taken, now or before, goes with whichever bundle
                // it proves.
                let root_update = trust.signed_sigstore().or(same);
                return Ok(Verdict::Attested(Evidence { attested, bundle, root_update }));
            }
            Err(Error::BadProvenance { name, mut why }) => {
                // Why the root beside it did not help.
                if let Some(Err(err)) = taken {
                    why.push_str(&format!("; the newer Sigstore root beside it was refused: {err}"));
                }
                bad.get_or_insert(Error::BadProvenance { name, why: format!("{folder}: {why}") });
            }
            Err(err) => return Err(err),
        }
    }
    let err = bad.unwrap_or_else(|| Error::NoProvenance { name: artifact.name.clone(), why: absent.join("; ") });
    match mode {
        Mode::Enforce => Err(err),
        Mode::Warn => Ok(Verdict::Unproven(err)),
    }
}

/// [`attest`], for an updater whose `fetch` waits itself.
pub fn attest_blocking(trust: &TrustState, manifest: &Manifest, artifact: &Artifact, folders: &[String], mode: Mode, fetch: impl Fn(&str) -> Result<Vec<u8>, String>) -> Result<Verdict, Error> {
    let asked = std::pin::pin!(attest(trust, manifest, artifact, folders, mode, |url| std::future::ready(fetch(&url))));
    match asked.poll(&mut std::task::Context::from_waker(std::task::Waker::noop())) {
        std::task::Poll::Ready(verdict) => verdict,
        std::task::Poll::Pending => unreachable!("every fetch was ready"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mode_is_the_default_until_said_and_never_weaker_once_locked() {
        use Mode::{Enforce, Warn};
        for default in [Warn, Enforce] {
            for unsaid in [None, Some(""), Some("  ")] {
                assert_eq!(mode_from(unsaid, default, false), default);
            }
            for warn in ["warn", " WARN\n"] {
                assert_eq!(mode_from(Some(warn), default, false), Warn);
            }
            // A word mistyped asked for something: never for less.
            for strict in ["enforce", "Enforce", "enforced", "on", "off", "0"] {
                assert_eq!(mode_from(Some(strict), default, false), Enforce, "{strict}");
            }
            for said in [None, Some("warn"), Some("off"), Some("enforce")] {
                assert_eq!(mode_from(said, default, true), Enforce, "{said:?}");
            }
        }
    }

    #[test]
    fn an_update_is_refused_by_default_and_warn_still_overrides_it() {
        assert_eq!((DEFAULT_MODE, LOCKED), (Mode::Enforce, false));
        assert_eq!(mode_from(None, DEFAULT_MODE, LOCKED), Mode::Enforce);
        assert_eq!(mode_from(Some("warn"), DEFAULT_MODE, LOCKED), Mode::Warn);
    }

    #[test]
    fn the_pinned_root_is_sigstores_public_one_and_this_repositorys_release_workflow() {
        if option_env!("PILL_SIGSTORE_ROOT_JSON").is_some() {
            let _ = SigstoreRoot::pinned();
            return;
        }
        let root = SigstoreRoot::pinned();
        assert!(!root.test);
        assert_eq!(root.sigstore_version, 1);
        let builder = Builder {
            issuer: "https://token.actions.githubusercontent.com".into(),
            repository: "https://github.com/pill-tech/pill".into(),
            workflow: ".github/workflows/release.yml".into(),
            default_branch: "main".into(),
        };
        assert_eq!(root.builder, builder);
        let [public] = &root.instances[..] else { panic!("one instance") };
        assert_eq!((public.id.as_str(), public.runner_environments.as_slice(), public.require_tlog, public.require_sct), ("public-good", &["github-hosted".to_owned()][..], true, true));
    }

    #[test]
    fn provenance_is_looked_for_where_the_release_itself_is() {
        let mut artifact = Artifact {
            name: "a.tar.gz".into(),
            os: "linux".into(),
            arch: "x86_64".into(),
            kind: "cli".into(),
            sha256: "0".repeat(64),
            size: 1,
            url: "https://releases.pill.dev/v1.0.2/a.tar.gz".into(),
            mirrors: vec!["https://github.com/pill-tech/pill/releases/download/v1.0.2/a.tar.gz".into()],
        };
        let own = ["https://releases.pill.dev/v1.0.2", "https://github.com/pill-tech/pill/releases/download/v1.0.2"];
        assert_eq!(folders([], &artifact), own);
        assert_eq!(folders(["https://releases.pill.dev/v1.0.2/".into()], &artifact), own, "once each");
        assert_eq!(folders(["http://10.0.0.2:8080/v1.0.2".into()], &artifact)[0], "http://10.0.0.2:8080/v1.0.2");
        artifact.mirrors.clear();
        assert_eq!(folders([], &artifact), own[..1]);
    }
}
