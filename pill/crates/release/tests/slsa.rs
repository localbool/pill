//! A `stable` release's provenance: real bundles against the roots they were
//! made under, and every way one may be wrong.

use std::cell::RefCell;
use std::collections::HashMap;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use pill_release::keys::{self, test};
use pill_release::sigstore::{self, Needs, TrustedRoot};
use pill_release::slsa::test::{for_timestamps, limits_names, may_issue, require_provenance, root_of, signed_root, signs_certificates, unread, Provenance, ROTATED, SIGSTORE, STRANGER};
use pill_release::slsa::{attest_blocking, folders, Attested, Mode, SigstoreRoot, Verdict, BUNDLE, MOST, MOST_AHEAD, MOST_SIGNATURES, ROOT_UPDATE, SIGSTORE_ROOT_NAMESPACE};
use pill_release::sshsig::sign_ed25519;
use pill_release::webauthn::sign_webauthn_for_tests;
use pill_release::{split_signatures, Artifact, Error, Manifest, ProtocolRange, Root, RootKey, TrustState};
use serde_json::{json, Value};

const NOW: u64 = 1_800_000_000;
const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

macro_rules! fixture {
    ($name:literal) => {
        include_bytes!(concat!("fixtures/sigstore/", $name))
    };
}

fn manifest() -> Manifest {
    let artifact = |name: &str, digit: &str| Artifact {
        name: name.into(),
        os: "linux".into(),
        arch: "x86_64".into(),
        kind: "cli".into(),
        sha256: digit.repeat(64),
        size: 1,
        url: format!("https://releases.example/v1.2.3/{name}"),
        mirrors: vec![format!("https://github.example/download/v1.2.3/{name}")],
    };
    Manifest {
        schema: 1,
        channel: "stable".into(),
        version: "1.2.3".into(),
        manifest_seq: 9,
        published_at: NOW,
        expires_at: NOW + 1000,
        root_version: 1,
        commit: COMMIT.into(),
        protocol_range: ProtocolRange { min: 1, max: 1 },
        min_node_version: String::new(),
        min_native_version: None,
        schema_version: 1,
        notes: String::new(),
        interrupts_threads: None,
        node_version: String::new(),
        installers: Default::default(),
        artifacts: vec![artifact("pill.tar.gz", "a"), artifact("other.tar.gz", "b")],
    }
}

/// A trust state of the test keys, that holds releases to [`SIGSTORE`].
fn trust() -> TrustState {
    let mut trust = TrustState::with_root(test::root());
    require_provenance(&mut trust);
    trust
}

/// `root`'s signatures, as its signature file holds them.
fn signed(root: &str) -> Vec<String> {
    split_signatures(&signed_root(root)).into_iter().map(str::to_owned).collect()
}

fn check(bundle: &[u8]) -> Result<Attested, Error> {
    let manifest = manifest();
    trust().verify_provenance(&manifest, &manifest.artifacts[0], bundle)
}

fn made(change: impl FnOnce(&mut Provenance)) -> Vec<u8> {
    let mut provenance = Provenance::of(&manifest(), NOW);
    change(&mut provenance);
    provenance.bundle()
}

#[track_caller]
fn refused(bundle: &[u8], why: &str) {
    let err = check(bundle).expect_err("taken");
    assert_eq!(err.code(), "bad_provenance");
    assert!(err.to_string().contains(why), "{why:?} is not why: {err}");
}

// --- Real bundles ----------------------------------------------------------

#[test]
fn every_file_of_the_releases_published_is_attested_under_the_pinned_root() {
    let root = SigstoreRoot::pinned();
    for (bundle, manifest, git_ref) in [
        (&fixture!("v1.0.1.slsa-provenance.sigstore.json")[..], &fixture!("v1.0.1.manifest.json")[..], "refs/heads/main"),
        (fixture!("v1.0.2.slsa-provenance.sigstore.json"), fixture!("v1.0.2.manifest.json"), "refs/heads/release/v1.0.2"),
    ] {
        let mut manifest = Manifest::parse(manifest).unwrap();
        assert!(manifest.artifacts.len() > 20);
        for artifact in &manifest.artifacts {
            let attested = root.verify(bundle, &manifest, artifact).unwrap();
            assert_eq!((attested.instance.as_str(), attested.runner.as_str(), attested.git_ref.as_str()), ("public-good", "github-hosted", git_ref));
            assert_eq!(attested.commit, manifest.commit);
            assert!(attested.signed_at.abs_diff(manifest.published_at) < 86_400);
        }
        // The very same bundle, asked of a file, a commit or a release that is not its own.
        let artifact = manifest.artifacts[0].clone();
        let of = |manifest: &Manifest, artifact: &Artifact| root.verify(bundle, manifest, artifact).unwrap_err().to_string();
        assert!(of(&manifest, &Artifact { sha256: "0".repeat(64), ..artifact.clone() }).contains("does not attest"));
        assert!(of(&manifest, &Artifact { name: "x".into(), ..artifact.clone() }).contains("does not attest"));
        manifest.commit = COMMIT.into();
        assert!(of(&manifest, &artifact).contains("built from the commit"));
        // One byte of what was signed, and of what signed it.
        for at in ["/dsseEnvelope/payload", "/dsseEnvelope/signatures/0/sig", "/verificationMaterial/certificate/rawBytes"] {
            assert!(root.verify(&flipped(bundle, at), &manifest, &artifact).is_err(), "{at}");
        }
    }
    // A test's Sigstore vouches for nothing real, nor the real one for a test's.
    let manifest = Manifest::parse(fixture!("v1.0.2.manifest.json")).unwrap();
    assert!(trust().verify_provenance(&manifest, &manifest.artifacts[0], fixture!("v1.0.2.slsa-provenance.sigstore.json")).is_err());
    let forged = Provenance::of(&manifest, NOW).bundle();
    assert!(root.verify(&forged, &manifest, &manifest.artifacts[0]).is_err());
}

#[test]
fn githubs_own_sigstore_and_the_log_to_come_are_read() {
    let own: TrustedRoot = serde_json::from_slice(fixture!("github-instance.trusted_root.json")).unwrap();
    let bundle = fixture!("github-instance.sigstore.json");
    let timestamps = Needs { tlog: false, sct: false };
    let signed = sigstore::verify(bundle, &own, timestamps).unwrap();
    assert_eq!(signed.signer.san, "https://dotcom.releases.github.com");
    // It has no log: never taken where one is needed, nor under the public root.
    assert!(sigstore::verify(bundle, &own, Needs { tlog: true, sct: false }).unwrap_err().contains("no transparency log"));
    let public = &SigstoreRoot::pinned().instances[0].trusted_root;
    assert!(sigstore::verify(bundle, public, timestamps).is_err());
    // Its timestamp is of its signature alone.
    assert!(sigstore::verify(&stamp_flipped(bundle), &own, timestamps).is_err());

    let v2: TrustedRoot = serde_json::from_slice(fixture!("rekor-v2.trusted_root.json")).unwrap();
    let bundle = fixture!("rekor-v2.sigstore.json");
    let all = Needs { tlog: true, sct: true };
    assert!(sigstore::verify(bundle, &v2, all).unwrap().signer.san.starts_with("https://github.com/sigstore-conformance/"));
    let mut untimed: Value = serde_json::from_slice(bundle).unwrap();
    untimed["verificationMaterial"]["timestampVerificationData"] = json!({});
    assert!(sigstore::verify(untimed.to_string().as_bytes(), &v2, all).unwrap_err().contains("vouches for when"));
}

/// `bundle` with one bit of the base64 at `pointer` changed, in its middle.
fn flipped(bundle: &[u8], pointer: &str) -> Vec<u8> {
    flipped_at(bundle, pointer, |length| length / 2)
}

/// Its first timestamp with one bit of the authority's signature, which ends
/// it, changed.
fn stamp_flipped(bundle: &[u8]) -> Vec<u8> {
    flipped_at(bundle, "/verificationMaterial/timestampVerificationData/rfc3161Timestamps/0/signedTimestamp", |length| length - 5)
}

fn flipped_at(bundle: &[u8], pointer: &str, place: impl FnOnce(usize) -> usize) -> Vec<u8> {
    let mut bundle: Value = serde_json::from_slice(bundle).unwrap();
    let at = bundle.pointer_mut(pointer).unwrap_or_else(|| panic!("{pointer}"));
    let mut bytes = STANDARD.decode(at.as_str().unwrap()).unwrap();
    let place = place(bytes.len());
    bytes[place] ^= 1;
    *at = json!(STANDARD.encode(bytes));
    bundle.to_string().into_bytes()
}

// --- What one must say -----------------------------------------------------

#[test]
fn a_release_is_attested_from_each_ref_it_may_be_built_on() {
    for git_ref in ["refs/heads/main", "refs/heads/release/v1.2.3", "refs/tags/v1.2.3"] {
        let attested = check(&made(|p| { p.on(git_ref); })).unwrap();
        let want = Attested {
            instance: "test-a".into(),
            repository: "https://github.com/pill-tech/pill".into(),
            git_ref: git_ref.into(),
            commit: COMMIT.into(),
            runner: "github-hosted".into(),
            signed_at: NOW,
        };
        assert_eq!(attested, want);
    }
    for git_ref in ["refs/heads/wip/x", "refs/tags/v1.2.4", "refs/heads/release/v1.2.4", "refs/pull/7/merge", "refs/heads/main2", "main", ""] {
        refused(&made(|p| { p.on(git_ref); }), "is not released from");
    }
}

#[test]
fn who_built_it_is_held_to_the_release_workflow() {
    let repository = |p: &mut Provenance, repository: &str| {
        p.repository = repository.into();
        p.on("refs/heads/main");
    };
    refused(&made(|p| repository(p, "https://github.com/acme/pill")), "source repository");
    refused(&made(|p| p.signer = p.signer.replace("release.yml", "ci.yml")), "build signer");
    refused(&made(|p| p.san = p.san.replace("release.yml", "ci.yml")), "it was signed by");
    // Another repository's workflow, called from this one.
    refused(&made(|p| p.signer = p.signer.replace("pill-tech/pill", "acme/ci")), "build signer");
    refused(&made(|p| p.issuer = "https://gitlab.com".into()), "identity issuer");
    refused(&made(|p| p.runner = "self-hosted".into()), "`self-hosted` runner");
    refused(&made(|p| p.commit = "f".repeat(40)), "built from the commit");
    // A manifest that names no full commit says nothing to hold one to.
    for commit in ["", "0123456", &COMMIT[..39], "main", &"g".repeat(40)] {
        let mut unnamed = manifest();
        unnamed.commit = commit.into();
        let err = trust().verify_provenance(&unnamed, &unnamed.artifacts[0], &made(|p| p.commit = commit.into())).unwrap_err();
        assert!(err.to_string().contains("names no full commit"), "{commit:?}: {err}");
    }
}

#[test]
fn what_was_built_is_held_to_the_file() {
    refused(&made(|p| p.subjects[0].1 = "c".repeat(64)), "does not attest pill.tar.gz");
    // Its hash under another file's name.
    refused(&made(|p| p.subjects = vec![("other.tar.gz".into(), "a".repeat(64))]), "does not attest pill.tar.gz");
    refused(&made(|p| p.subjects.clear()), "does not attest");
    assert!(check(&made(|p| p.subjects[0].1 = "A".repeat(64))).is_ok(), "the same digest, written another way");
    refused(&made(|p| p.predicate_type = "https://in-toto.io/attestation/release/v0.1".into()), "not SLSA provenance");
}

// --- The signature, the log, the time, the authority -------------------------

#[test]
fn what_was_signed_is_what_is_read() {
    let good = made(|_| ());
    assert!(check(&good).is_ok());
    for at in ["/dsseEnvelope/payload", "/dsseEnvelope/signatures/0/sig"] {
        refused(&flipped(&good, at), "not by the bundle's certificate");
    }
    let edit = |change: &dyn Fn(&mut Value)| {
        let mut bundle = Provenance::of(&manifest(), NOW).bundle_value();
        change(&mut bundle);
        bundle.to_string().into_bytes()
    };
    refused(&edit(&|b| b["dsseEnvelope"]["payloadType"] = json!("text/plain")), "not application/vnd.in-toto+json");
    refused(&edit(&|b| b["mediaType"] = json!("application/vnd.dev.sigstore.bundle.v0.9+json")), "not Sigstore's v0.3");
    refused(&edit(&|b| b["dsseEnvelope"]["signatures"] = json!([])), "0 signatures");
    refused(&edit(&|b| { let one = b["dsseEnvelope"]["signatures"][0].clone(); b["dsseEnvelope"]["signatures"] = json!([one, one]); }), "2 signatures");
    // Another statement of the same signer's, with this one's entry in the log.
    let other = made(|p| p.subjects.truncate(1));
    let other: Value = serde_json::from_slice(&other).unwrap();
    refused(&edit(&|b| b["verificationMaterial"]["tlogEntries"] = other["verificationMaterial"]["tlogEntries"].clone()), "of something else");
    for bad in [&b""[..], b"{}", b"[]", b"null", &good[..good.len() / 2]] {
        refused(bad, "not a Sigstore bundle");
    }
    refused(&edit(&|b| b["verificationMaterial"]["certificate"]["rawBytes"] = json!("AAAA")), "does not read");
}

#[test]
fn the_log_vouches_for_the_time_or_an_authority_does() {
    let entry = "/verificationMaterial/tlogEntries/0";
    // The log's signed time, its body, its path and its checkpoint, a bit off each.
    for (part, why) in [
        ("inclusionPromise/signedEntryTimestamp", "did not sign for the time"),
        ("inclusionProof/rootHash", "does not lead to the log's root"),
        ("inclusionProof/hashes/1", "does not lead to the log's root"),
        ("logId/keyId", "does not name"),
    ] {
        refused(&flipped(&made(|_| ()), &format!("{entry}/{part}")), why);
    }
    let edit = |change: &dyn Fn(&mut Value)| {
        let mut bundle = Provenance::of(&manifest(), NOW).bundle_value();
        change(bundle.pointer_mut(entry).unwrap());
        bundle.to_string().into_bytes()
    };
    refused(&edit(&|e| e["integratedTime"] = json!((NOW + 1).to_string())), "did not sign for the time");
    refused(&edit(&|e| e["logIndex"] = json!("1003")), "did not sign for the time");
    refused(&edit(&|e| e["inclusionProof"]["treeSize"] = json!("4")), "proof");
    refused(&edit(&|e| e["inclusionProof"]["logIndex"] = json!("5")), "not one of a tree");
    refused(&edit(&|e| e["inclusionProof"] = Value::Null), "has no proof");
    refused(&edit(&|e| { let note = e["inclusionProof"]["checkpoint"]["envelope"].as_str().unwrap().replace("test.rekor - 1", "test.rekor - 2"); e["inclusionProof"]["checkpoint"]["envelope"] = json!(note); }), "did not sign its checkpoint");
    refused(&edit(&|e| e["kindVersion"]["kind"] = json!("intoto")), "of something else");

    // No log, no time: refused, and so is a time only said.
    refused(&made(|p| p.log = false), "no transparency log");
    refused(&made(|p| p.promise = false), "vouches for when");
    // An authority's in the place of the log's, but never of the log itself.
    let stamped = |p: &mut Provenance| (p.promise, p.stamped_at) = (false, Some(NOW + 5));
    assert_eq!(check(&made(stamped)).unwrap().signed_at, NOW + 5);
    refused(&made(|p| (p.log, p.stamped_at) = (false, Some(NOW))), "no transparency log");
    refused(&stamp_flipped(&made(stamped)), "timestamp");
    // A stamp of another signature.
    let other: Value = serde_json::from_slice(&made(|p| { stamped(p); p.subjects.truncate(1); })).unwrap();
    let mut swapped: Value = serde_json::from_slice(&made(stamped)).unwrap();
    swapped["verificationMaterial"]["timestampVerificationData"] = other["verificationMaterial"]["timestampVerificationData"].clone();
    refused(swapped.to_string().as_bytes(), "of another signature");
}

#[test]
fn a_certificate_is_good_only_for_its_ten_minutes_and_from_a_known_authority() {
    for at in [NOW - 61, NOW + 541, NOW + 86_400] {
        refused(&made(|p| p.integrated_at = at), "the certificate was good from");
        refused(&made(|p| p.stamped_at = Some(at)), "the certificate was good from");
    }
    for at in [NOW - 60, NOW + 540] {
        assert!(check(&made(|p| p.integrated_at = at)).is_ok());
    }
    // Before the authority itself was: 2019.
    refused(&Provenance::of(&manifest(), 1_560_000_000).bundle(), "was not good");
    // Another Sigstore, whole; and one that only says it is this one.
    refused(&made(|p| { p.signed_by(STRANGER); }), "does not name");
    refused(&made(|p| p.issued_by = STRANGER), "not signed by the one above it");
    refused(&made(|p| p.sct = false), "in no certificate log");
}

fn instance_root(instance: &Value) -> TrustedRoot {
    serde_json::from_value(instance["trusted_root"].clone()).unwrap()
}

/// What an authority's certificate says it may not do, it has not done: but
/// for the last of a chain, which the root trusts for itself.
#[test]
fn an_authority_issues_only_what_its_certificate_lets_it() {
    let needs = Needs { tlog: true, sct: true };
    let plain = made(|_| ());
    // One timed by an authority of the same chain.
    let stamped = made(|p| (p.promise, p.stamped_at) = (false, Some(NOW)));
    let ca = may_issue(None);
    let good = [
        SIGSTORE.instance_through(&[may_issue(Some(0)), signs_certificates(true)], None),
        SIGSTORE.instance_through(&[ca.clone(), unread(false)], None),
        SIGSTORE.instance_through(&[may_issue(Some(0)), signs_certificates(true)], Some(&[may_issue(Some(1)), signs_certificates(true)])),
        SIGSTORE.instance_with_a_namesake(),
    ];
    for instance in &good {
        for bundle in [&plain, &stamped] {
            sigstore::verify(bundle, &instance_root(instance), needs).unwrap();
        }
        SigstoreRoot::parse(root_of(1, std::slice::from_ref(instance)).as_bytes()).unwrap();
    }
    let (signs, limit, below) = ("not one for signing certificates", "a limit this build does not read", "more authorities below it");
    for (why, instance) in [
        (signs, SIGSTORE.instance_through(&[ca.clone(), signs_certificates(false)], None)),
        (signs, SIGSTORE.instance_through(std::slice::from_ref(&ca), Some(&[ca.clone(), signs_certificates(false)]))),
        (below, SIGSTORE.instance_through(std::slice::from_ref(&ca), Some(&[may_issue(Some(0))]))),
        (limit, SIGSTORE.instance_through(&[ca.clone(), unread(true)], None)),
        (limit, SIGSTORE.instance_through(std::slice::from_ref(&ca), Some(&[ca.clone(), limits_names(true)]))),
        (limit, SIGSTORE.instance_through(&[ca.clone(), limits_names(false)], None)),
        ("not one for issuing this", SIGSTORE.instance_through(&[ca.clone(), for_timestamps()], None)),
    ] {
        let err = sigstore::verify(&plain, &instance_root(&instance), needs).unwrap_err();
        assert!(err.contains(why), "{why:?} is not why: {err}");
        // Nor is a root taken that has no other.
        assert!(SigstoreRoot::parse(root_of(1, &[instance]).as_bytes()).is_err(), "{why}");
    }
    // The timestamps' own chain is held to it too.
    let instance = SIGSTORE.instance_through(std::slice::from_ref(&ca), Some(&[ca.clone(), signs_certificates(false)]));
    assert!(sigstore::verify(&stamped, &instance_root(&instance), Needs { tlog: false, sct: false }).unwrap_err().contains(signs));
}

/// A log whose key was let go of before: whether it signed for the time
/// itself, or another did.
#[test]
fn a_logs_key_must_have_been_good_at_every_time_vouched_for() {
    let mut instance = SIGSTORE.instance();
    instance["trusted_root"]["tlogs"][0]["publicKey"]["validFor"]["end"] = json!("2021-01-01T00:00:00Z");
    let root = instance_root(&instance);
    for bundle in [made(|_| ()), made(|p| (p.promise, p.stamped_at) = (false, Some(NOW)))] {
        assert!(sigstore::verify(&bundle, &root, Needs { tlog: true, sct: true }).unwrap_err().contains("log's key was not good"));
    }
}

/// GitHub's own Sigstore, for a private repository on a runner of its own:
/// an instance beside the public one, each held to its own rules.
#[test]
fn a_private_repositorys_instance_is_apart_from_the_public_one() {
    let mut private = ROTATED.instance();
    private["runner_environments"] = json!(["self-hosted", "github-hosted"]);
    (private["require_tlog"], private["require_sct"]) = (json!(false), json!(false));
    let root = SigstoreRoot::parse(root_of(1, &[SIGSTORE.instance(), private]).as_bytes()).unwrap();
    let manifest = manifest();
    let check = |change: &dyn Fn(&mut Provenance)| root.verify(&made(change), &manifest, &manifest.artifacts[0]).map(|a| (a.instance, a.runner)).map_err(|err| err.to_string());
    let as_private = |p: &mut Provenance| {
        p.signed_by(ROTATED);
        (p.log, p.sct, p.stamped_at, p.runner) = (false, false, Some(NOW), "self-hosted".into());
    };
    assert_eq!(check(&|_| ()), Ok(("test-a".into(), "github-hosted".into())));
    assert_eq!(check(&as_private), Ok(("test-b".into(), "self-hosted".into())));
    // What the private one lets by is refused of the public one.
    assert!(check(&|p| { as_private(p); p.signed_by(SIGSTORE); }).is_err());
    assert!(check(&|p| p.runner = "self-hosted".into()).unwrap_err().contains("`self-hosted` runner"));
}

// --- Who is held to it -------------------------------------------------------

#[test]
fn stable_is_held_to_its_provenance_and_nothing_else_is() {
    let real = TrustState::pinned();
    // Whichever release root this build was given: a real one is held to it.
    assert_eq!(real.needs_provenance("stable"), !real.root.test || SigstoreRoot::pinned().test);
    assert!(!real.needs_provenance("redpill") && !real.needs_provenance("beta"));
    // Test keys: only where a test asked for it.
    assert!(!TrustState::with_root(test::root()).needs_provenance("stable"));
    assert!(trust().needs_provenance("stable") && !trust().needs_provenance("redpill"));
}

// --- A newer root --------------------------------------------------------------

#[test]
fn a_newer_root_is_taken_only_from_the_release_keys_and_never_back() {
    let mut state = trust();
    let next = ROTATED.root(5);
    let rotated = made(|p| { p.signed_by(ROTATED); });
    let manifest = manifest();
    assert!(state.verify_provenance(&manifest, &manifest.artifacts[0], &rotated).is_err());

    let by = |key: &str, namespace: &str| [sign_ed25519(&test::by_name(key).unwrap(), next.as_bytes(), namespace)];
    assert_eq!(state.advance_sigstore(next.as_bytes(), &by("stranger", SIGSTORE_ROOT_NAMESPACE)).unwrap_err().code(), "unknown_key");
    assert_eq!(state.advance_sigstore(next.as_bytes(), &by("redpill-primary", SIGSTORE_ROOT_NAMESPACE)).unwrap_err().code(), "unknown_key");
    assert_eq!(state.advance_sigstore(next.as_bytes(), &by("primary", "pill-release")).unwrap_err().code(), "bad_signature");
    assert!(state.advance_sigstore(next.as_bytes(), &[]).is_err());
    assert!(state.advance_sigstore(ROTATED.root(6).as_bytes(), &by("primary", SIGSTORE_ROOT_NAMESPACE)).is_err(), "signed, but not this");
    assert_eq!(state, trust(), "nothing changed");

    // Several on at once: a machine off for a year.
    assert!(state.advance_sigstore(next.as_bytes(), &by("backup", SIGSTORE_ROOT_NAMESPACE)).unwrap());
    assert!(state.verify_provenance(&manifest, &manifest.artifacts[0], &rotated).is_ok());
    assert!(state.verify_provenance(&manifest, &manifest.artifacts[0], &made(|_| ())).is_err(), "the old keys are let go");
    // The same again, and an older one signed as well: nothing.
    for old in [next.clone(), SIGSTORE.root(4)] {
        assert!(!state.advance_sigstore(old.as_bytes(), &signed(&old)).unwrap());
        assert_eq!(state.sigstore_root().sigstore_version, 5);
    }

    // Kept with the rest of the trust state.
    let dir = std::env::temp_dir().join(format!("pill-release-sigstore-{}", std::process::id()));
    let path = dir.join("release-trust.json");
    state.save(&path).unwrap();
    assert_eq!(TrustState::load_with(&path, &test::root()).unwrap(), state);
    // Under real release keys, a test's root is let go with the test's keys.
    let real = TrustState::load(&path).unwrap();
    if !keys::ROOT_FROM_ENV {
        assert_eq!(real.sigstore, None);
        assert_eq!(real.sigstore_root(), SigstoreRoot::pinned());
    }
    // One a later build saved, of a shape not read here, is no reason not to
    // load; nor is one nobody signed, which is not taken for being on disk.
    let whole: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    for other in [json!("{}"), json!({ "of": "another shape" }), Value::Null, json!({ "root": "{\"schema\":2}", "signatures": [] }), json!({ "root": next, "signatures": [] })] {
        let mut saved = whole.clone();
        saved["sigstore"] = other.clone();
        std::fs::write(&path, saved.to_string()).unwrap();
        assert_eq!(TrustState::load_with(&path, &test::root()).unwrap().sigstore, None, "{other}");
    }
    // A state from before there was any.
    let mut old = whole;
    old.as_object_mut().unwrap().remove("sigstore");
    std::fs::write(&path, old.to_string()).unwrap();
    assert_eq!(TrustState::load_with(&path, &test::root()).unwrap().sigstore, None);
    std::fs::remove_dir_all(&dir).unwrap();
}

// The owner's four keys, each on the YubiKey its id says.
const SITE: &str = "release-sign.pill.dev";

/// A release root of them, which is no test's: what `keys/root.json` is.
fn yubikeys() -> Root {
    let key = |id: &str, key: String, require_uv| RootKey { id: id.into(), key, require_uv, device: None };
    Root {
        test: false,
        keys: vec![
            key("yubikey-primary", test::openssh(&test::primary()), false),
            key("yubikey-backup", test::openssh(&test::backup()), false),
            key("yubikey-web-primary", test::webauthn_line(&test::webauthn_primary(), SITE), true),
            key("yubikey-web-backup", test::webauthn_line(&test::webauthn_stranger(), SITE), true),
        ],
        ..test::root()
    }
}

fn sign_as(id: &str, root: &str) -> String {
    let ssh = |key| sign_ed25519(&key, root.as_bytes(), SIGSTORE_ROOT_NAMESPACE);
    let web = |key| sign_webauthn_for_tests(&key, SITE, 5, root.as_bytes(), SIGSTORE_ROOT_NAMESPACE, false).to_armored();
    match id {
        "yubikey-primary" => ssh(test::primary()),
        "yubikey-backup" => ssh(test::backup()),
        "yubikey-web-primary" => web(test::webauthn_primary()),
        "yubikey-web-backup" => web(test::webauthn_stranger()),
        "yubikey-primary-2" | "rotated" => ssh(test::rotated()),
        "yubikey-web-primary-2" => web(test::webauthn_primary()),
        other => panic!("{other}"),
    }
}

fn signed_by(ids: &[&str], root: &str) -> Vec<String> {
    ids.iter().map(|id| sign_as(id, root)).collect()
}

/// The real Sigstore root this build pins, at another version and changed.
fn real_root(version: u64, change: impl FnOnce(&mut Value)) -> String {
    let mut root: Value = serde_json::from_str(include_str!("../keys/sigstore-trusted-root.json")).unwrap();
    root["sigstore_version"] = json!(version);
    change(&mut root);
    root.to_string()
}

#[test]
fn a_newer_root_needs_two_yubikeys_and_two_keys_of_one_are_one() {
    let next = real_root(2, |_| ());
    let take = |root: Root, ids: &[&str]| TrustState::with_root(root).advance_sigstore(next.as_bytes(), &signed_by(ids, &next));
    let (primary, backup, web_primary, web_backup) = ("yubikey-primary", "yubikey-backup", "yubikey-web-primary", "yubikey-web-backup");
    for few in [&[primary][..], &[backup], &[web_primary], &[web_backup], &[primary, primary], &[primary, web_primary], &[web_backup, backup], &[primary, web_primary, primary]] {
        let err = take(yubikeys(), few).unwrap_err();
        assert!(err.code() == "bad_signature" && err.to_string().contains("needs 2 different YubiKeys"), "{few:?}: {err}");
    }
    for enough in [&[primary, backup][..], &[primary, web_backup], &[web_primary, backup], &[web_backup, web_primary], &[primary, web_primary, backup]] {
        assert_eq!(take(yubikeys(), enough), Ok(true), "{enough:?}");
    }
    // One of them is enough for a manifest still.
    assert!(yubikeys().check(b"x", "pill-release", &[sign_ed25519(&test::primary(), b"x", "pill-release")]).is_ok());
    // One signature that does not count takes nothing from two that do. It is
    // good, and kept for an install that may know its key.
    let mut state = TrustState::with_root(yubikeys());
    let three = [signed_by(&["rotated"], &next), signed_by(&[primary, backup], &next)].concat();
    assert_eq!(state.advance_sigstore(next.as_bytes(), &three), Ok(true));
    assert_eq!(state.sigstore.unwrap().signatures, three);

    // A key whose root says which device holds it.
    let mut said = yubikeys();
    said.keys.push(RootKey { id: "rotated".into(), key: test::openssh(&test::rotated()), require_uv: false, device: Some(primary.into()) });
    assert!(take(said.clone(), &["rotated", primary]).is_err());
    assert_eq!(take(said.clone(), &["rotated", backup]), Ok(true));
    // A release root that asks for three of everything asks it here too.
    said.keys[4].device = Some("a third".into());
    said.threshold = 3;
    assert!(take(said.clone(), &[primary, backup, web_backup]).is_err());
    assert_eq!(take(said, &[primary, backup, "rotated"]), Ok(true));
}

/// The YubiKey that takes a lost one's place holds two keys too: taken for two
/// YubiKeys, it alone would say whose provenance is good.
#[test]
fn a_key_whose_yubikey_is_not_said_counts_for_none() {
    let next = real_root(2, |_| ());
    let (ssh, web) = ("yubikey-primary-2", "yubikey-web-primary-2");
    let root = |ssh_on: Option<&str>, web_on: Option<&str>| {
        let mut root = yubikeys();
        let key = |id: &str, key: String, on: Option<&str>| RootKey { id: id.into(), key, require_uv: false, device: on.map(str::to_owned) };
        root.keys = vec![
            key(ssh, test::openssh(&test::rotated()), ssh_on),
            key(web, test::webauthn_line(&test::webauthn_primary(), SITE), web_on),
            root.keys.remove(1),
        ];
        root
    };
    let take = |root: Root, ids: &[&str]| TrustState::with_root(root).advance_sigstore(next.as_bytes(), &signed_by(ids, &next)).map_err(|err| err.to_string());
    for unsaid in [None, Some(""), Some("  ")] {
        let err = take(root(unsaid, unsaid), &[ssh, web]).unwrap_err();
        assert!(err.contains("does not say which YubiKey") && err.contains(ssh) && err.contains(web), "{unsaid:?}: {err}");
        // Nor beside one that is known, or one that says.
        assert!(take(root(unsaid, unsaid), &[ssh, "yubikey-backup"]).is_err(), "{unsaid:?}");
        assert!(take(root(Some("stick-2"), unsaid), &[ssh, web]).is_err(), "{unsaid:?}");
        assert_eq!(root(Some("stick-2"), unsaid).without_a_device(), [web]);
    }
    let err = take(root(Some("stick-2"), Some("stick-2")), &[ssh, web]).unwrap_err();
    assert!(err.contains("is signed by stick-2") && !err.contains("does not say"), "{err}");
    assert_eq!(take(root(Some("stick-2"), Some("stick-3")), &[ssh, web]), Ok(true));
    assert_eq!(take(root(Some("stick-2"), Some("stick-2")), &[web, "yubikey-backup"]), Ok(true));
    // One that does not count takes nothing from two that do.
    assert_eq!(take(root(Some("stick-2"), None), &[ssh, web, "yubikey-backup"]), Ok(true));
    // A known YubiKey, called by the id of its other key, is no second one.
    assert!(take(root(Some("yubikey-web-backup"), None), &[ssh, "yubikey-backup"]).is_err());
    // It signs a release as ever.
    assert!(root(None, None).check(b"x", "pill-release", &[sign_ed25519(&test::rotated(), b"x", "pill-release")]).is_ok());
}

#[test]
fn a_newer_root_changes_sigstores_keys_and_nothing_a_release_is_held_to() {
    let take = |next: &str| TrustState::with_root(yubikeys()).advance_sigstore(next.as_bytes(), &signed_by(&["yubikey-primary", "yubikey-backup"], next));
    let public = || serde_json::from_str::<Value>(&real_root(1, |_| ())).unwrap()["instances"][0].clone();
    for (why, next) in [
        ("builder.issuer", real_root(2, |r| r["builder"]["issuer"] = json!("https://gitlab.com"))),
        ("builder.repository", real_root(2, |r| r["builder"]["repository"] = json!("https://github.com/acme/other"))),
        ("builder.workflow", real_root(2, |r| r["builder"]["workflow"] = json!(".github/workflows/ci.yml"))),
        ("builder.default_branch", real_root(2, |r| r["builder"]["default_branch"] = json!("next"))),
        ("require_tlog", real_root(2, |r| r["instances"][0]["require_tlog"] = json!(false))),
        ("require_sct", real_root(2, |r| r["instances"][0]["require_sct"] = json!(false))),
        ("self-hosted", real_root(2, |r| r["instances"][0]["runner_environments"] = json!(["github-hosted", "self-hosted"]))),
        // Under another name, and beside the one that is as it was.
        ("more: require_sct", real_root(2, |r| {
            let mut more = public();
            (more["id"], more["require_sct"]) = (json!("more"), json!(false));
            r["instances"].as_array_mut().unwrap().push(more);
        })),
    ] {
        let err = take(&next).unwrap_err().to_string();
        assert!(err.contains(why) && err.contains("never what a release is held to"), "{why}: {err}");
    }
    // Keys let go of, and another Sigstore held to the same.
    let fewer = real_root(2, |r| { r["instances"][0]["trusted_root"]["certificateAuthorities"].as_array_mut().unwrap().remove(0); });
    let another = real_root(2, |r| {
        let mut more = ROTATED.instance();
        more["id"] = json!("more");
        r["instances"].as_array_mut().unwrap().push(more);
    });
    for next in [fewer, another] {
        assert_eq!(take(&next), Ok(true));
    }
}

#[test]
fn a_root_goes_with_the_keys_that_signed_it_and_the_next_one_is_taken() {
    let dir = std::env::temp_dir().join(format!("pill-release-sigstore-revoked-{}", std::process::id()));
    let path = dir.join("release-trust.json");
    let mut state = TrustState::with_root(yubikeys());
    let stolen = real_root(9, |_| ());
    let by = signed_by(&["yubikey-primary", "yubikey-backup"], &stolen);
    assert_eq!(state.advance_sigstore(stolen.as_bytes(), &by), Ok(true));
    state.save(&path).unwrap();
    assert_eq!(TrustState::load_with(&path, &yubikeys()).unwrap(), state, "kept while its keys are");

    // A later release root revokes the primary YubiKey's keys, and names another.
    let mut later = yubikeys();
    later.root_version = 2;
    later.revoked = ["yubikey-primary", "yubikey-web-primary"].map(|id| pill_release::root::ReleaseKey::parse(&later.keys.iter().find(|k| k.id == id).unwrap().key).unwrap().fingerprint()).into();
    later.keys.push(RootKey { id: "rotated".into(), key: test::openssh(&test::rotated()), require_uv: false, device: Some("rotated".into()) });
    let mut state = TrustState::load_with(&path, &later).unwrap();
    assert_eq!((state.sigstore.as_ref(), state.sigstore_root()), (None, SigstoreRoot::pinned()));
    assert!(state.advance_sigstore(stolen.as_bytes(), &by).is_err());
    // The good one after it, though of a lower version than the one let go.
    let good = real_root(2, |_| ());
    assert_eq!(state.advance_sigstore(good.as_bytes(), &signed_by(&["yubikey-web-backup", "rotated"], &good)), Ok(true));
    assert_eq!(state.sigstore_root().sigstore_version, 2);
    // At once, too, where the release root moves on with no load between.
    state.root.revoked.push(pill_release::root::ReleaseKey::parse(&test::openssh(&test::rotated())).unwrap().fingerprint());
    assert_eq!(state.sigstore_root(), SigstoreRoot::pinned());
    std::fs::remove_dir_all(&dir).unwrap();
}

/// The owner's YubiKeys once the backup (B) is replaced by a third (C).
fn yubikeys_since() -> Root {
    let mut root = yubikeys();
    root.root_version = 2;
    root.keys.retain(|key| key.signer_device() == Some("yubikey-primary"));
    root.keys.push(RootKey { id: "yubikey-primary-2".into(), key: test::openssh(&test::rotated()), require_uv: false, device: Some("stick-3".into()) });
    root
}

fn fingerprint_of(root: &Root, id: &str) -> String {
    pill_release::root::ReleaseKey::parse(&root.keys.iter().find(|k| k.id == id).unwrap().key).unwrap().fingerprint()
}

/// A hub on the new release root hands a Sigstore root on to a node still on
/// the old one: with the retired YubiKey's signature, which the hub itself does
/// not know, or the node could not take it.
#[test]
fn a_hub_hands_on_the_signatures_only_an_older_install_knows() {
    let (a, b, c) = ("yubikey-primary", "yubikey-backup", "yubikey-primary-2");
    let (one, two) = (SIGSTORE.root(1), ROTATED.root(2));
    let start = |release: Root, ids: &[&str]| {
        let mut state = TrustState::with_root(release);
        assert_eq!(state.advance_sigstore(one.as_bytes(), &signed_by(ids, &one)), Ok(true));
        state
    };
    let (hub, node) = (start(yubikeys_since(), &[a, c]), start(yubikeys(), &[a, b]));
    let web = |with_root: Option<&[&str]>| {
        let mut web = Web::default();
        web.put(OWN, BUNDLE, made(|p| { p.signed_by(ROTATED); }));
        if let Some(ids) = with_root {
            web.put(OWN, ROOT_UPDATE, two.clone());
            web.put(OWN, &format!("{ROOT_UPDATE}.sig"), signed_by(ids, &two).concat());
        }
        web
    };
    let evidence = |web: &Web, trust: &TrustState| {
        let Verdict::Attested(evidence) = web.attest(trust, Mode::Enforce).unwrap() else { panic!("not attested") };
        evidence
    };

    // As it is had, and once it is saved and beside the release no more.
    let live = evidence(&web(Some(&[a, b, c])), &hub);
    let mut saved = hub.clone();
    assert_eq!(live.adopt(&mut saved), Ok(true));
    let dir = std::env::temp_dir().join(format!("pill-release-sigstore-relay-{}", std::process::id()));
    let path = dir.join("release-trust.json");
    saved.save(&path).unwrap();
    let loaded = TrustState::load_with(&path, &yubikeys_since()).unwrap();
    assert_eq!(loaded, saved);
    std::fs::remove_dir_all(&dir).unwrap();
    for handed in [live, evidence(&web(None), &loaded)] {
        assert_eq!(handed.root_update, Some((two.clone().into_bytes(), signed_by(&[a, b, c], &two).concat().into_bytes())));
        let mut node = node.clone();
        assert_eq!(handed.adopt(&mut node), Ok(true));
        assert_eq!(node.sigstore_root().sigstore_version, 2);
        // And from the node on, to whoever knows the new one.
        let mut other = hub.clone();
        assert_eq!(evidence(&web(None), &node).adopt(&mut other), Ok(true));
    }
    // With the hub's own two alone the node could not.
    assert!(evidence(&web(Some(&[a, c])), &hub).adopt(&mut node.clone()).is_err());

    // Revoked before it came, or since it was saved, or signed on the very root
    // held: B's is handed on to nobody.
    let revoke = |mut trust: TrustState| {
        trust.root.revoked = vec![fingerprint_of(&yubikeys(), b)];
        trust
    };
    let without = signed_by(&[a, c], &two).concat().into_bytes();
    let mut came = revoke(hub.clone());
    let handed = evidence(&web(Some(&[a, b, c])), &came);
    assert_eq!(handed.root_update.as_ref().unwrap().1, without);
    assert_eq!(handed.adopt(&mut came), Ok(true));
    assert_eq!(came.sigstore.unwrap().signatures, signed_by(&[a, c], &two));
    let handed = evidence(&web(None), &revoke(loaded));
    assert_eq!(handed.root_update.as_ref().unwrap().1, without);
    assert!(handed.adopt(&mut node.clone()).is_err());
    let mut held = Web::default();
    held.put(OWN, BUNDLE, made(|_| ()));
    held.put(OWN, ROOT_UPDATE, one.clone());
    held.put(OWN, &format!("{ROOT_UPDATE}.sig"), signed_by(&[a, b, c], &one).concat());
    assert_eq!(evidence(&held, &hub).root_update.unwrap().1, signed_by(&[a, b, c], &one).concat().into_bytes());
    assert_eq!(evidence(&held, &revoke(hub)).root_update.unwrap().1, signed_by(&[a, c], &one).concat().into_bytes());
}

/// A signature by a key not known is kept for others, and counts for nothing:
/// anyone can make one, so only so many are, and never in place of one that does.
#[test]
fn a_signature_kept_for_others_counts_for_nothing_and_only_so_many_are() {
    let next = real_root(2, |_| ());
    let other = real_root(3, |_| ());
    let (a, b) = ("yubikey-primary", "yubikey-backup");
    let stranger = |n: u8, of: &str, namespace: &str| sign_ed25519(&ed25519_dalek::SigningKey::from_bytes(&[n; 32]), of.as_bytes(), namespace);
    let good = |n: u8| stranger(n, &next, SIGSTORE_ROOT_NAMESPACE);
    let take = |release: Root, signatures: &[String]| {
        let mut state = TrustState::with_root(release);
        state.advance_sigstore(next.as_bytes(), signatures).map(|taken| {
            assert!(taken);
            state.sigstore.unwrap().signatures
        })
    };
    let [by_a, by_b] = [a, b].map(|id| sign_as(id, &next));

    // However many there are, they are not the second YubiKey.
    let crowd: Vec<String> = (1..=40).map(good).collect();
    let err = take(yubikeys(), &[&crowd[..], std::slice::from_ref(&by_a)].concat()).unwrap_err();
    assert!(err.to_string().contains("needs 2 different YubiKeys, and is signed by yubikey-primary"), "{err}");
    assert_eq!(take(yubikeys(), &crowd).unwrap_err().code(), "unknown_key");

    // Those that count are kept though they come last, and the order is as it was.
    let kept = take(yubikeys(), &[&crowd[..], &[by_a.clone(), by_b.clone()]].concat()).unwrap();
    assert_eq!(kept.len(), MOST_SIGNATURES);
    assert_eq!(kept, [&crowd[..MOST_SIGNATURES - 2], &[by_a.clone(), by_b.clone()]].concat());

    // One of each key's; and none that is of something else, or of nothing.
    let mut revoking = yubikeys();
    revoking.revoked = vec![fingerprint_of(&yubikeys(), "yubikey-web-backup")];
    let mut forged = good(9);
    let at = forged.len() - 60;
    forged.replace_range(at..at + 1, if &forged[at..at + 1] == "A" { "B" } else { "A" });
    let mixed = [
        good(1),
        stranger(2, &other, SIGSTORE_ROOT_NAMESPACE),
        stranger(3, &next, "pill-release"),
        "nonsense".to_owned(),
        forged,
        sign_as("yubikey-web-backup", &next),
        by_a.clone(),
        sign_as(b, &other),
        good(1),
        by_a.clone(),
        by_b.clone(),
        good(4),
    ];
    assert_eq!(take(revoking, &mixed).unwrap(), [good(1), by_a.clone(), by_b.clone(), good(4)]);

    // Nor more of them than an update fetches of a file.
    let padded = |n: u8| good(n).replace("\n-----END", &format!("{}-----END", "\n".repeat(400_000)));
    let kept = take(yubikeys(), &[padded(1), padded(2), padded(3), good(4), by_a.clone(), by_b.clone()]).unwrap();
    assert_eq!(kept, [padded(1), padded(2), good(4), by_a, by_b]);
    assert!(kept.iter().map(|sig| sig.len() as u64).sum::<u64>() <= MOST);
    // To the byte, a last line that is not ended counted as it will be written.
    let [by_a, by_b] = [a, b].map(|id| sign_as(id, &next));
    let room = MOST as usize - by_a.len() - by_b.len() - good(1).len();
    let filled = |more: usize| good(1).replace("\n-----END", &format!("{}-----END", "\n".repeat(1 + more)));
    for (first, fits) in [(filled(room), true), (filled(room + 1), false), (filled(room).trim_end().to_owned(), true), (filled(room + 1).trim_end().to_owned(), false)] {
        let kept = take(yubikeys(), &[first.clone(), by_a.clone(), by_b.clone()]).unwrap();
        assert_eq!(kept.contains(&first), fits);
    }
}

/// An install that knows a replaced YubiKey may ask for its PIN: of two
/// signatures by it, one made without does not go in place of one made with.
#[test]
fn of_two_by_a_key_not_known_the_one_with_its_pin_is_handed_on() {
    let (a, b, c) = ("yubikey-primary", "yubikey-web-backup", "yubikey-primary-2");
    let next = real_root(2, |_| ());
    let by_b = |flags: u8| sign_webauthn_for_tests(&test::webauthn_stranger(), SITE, flags, next.as_bytes(), SIGSTORE_ROOT_NAMESPACE, false).to_armored();
    let (touched, with_pin) = (by_b(1), by_b(5));
    let [by_a, by_c] = [a, c].map(|id| sign_as(id, &next));
    let kept = |last: &[&String]| {
        let mut hub = TrustState::with_root(yubikeys_since());
        let signatures: Vec<String> = [&by_a, &by_c].into_iter().chain(last.iter().copied()).cloned().collect();
        assert_eq!(hub.advance_sigstore(next.as_bytes(), &signatures), Ok(true));
        hub.sigstore.unwrap().signatures
    };
    let an_older_install = |signatures: &[String]| TrustState::with_root(yubikeys()).advance_sigstore(next.as_bytes(), signatures);
    for both in [[&touched, &with_pin], [&with_pin, &touched]] {
        let kept = kept(&both);
        assert_eq!(kept, [by_a.clone(), by_c.clone(), with_pin.clone()]);
        assert_eq!(an_older_install(&kept), Ok(true), "{b} is held to its PIN there");
    }
    // Alone it is kept, for an install that does not ask; this one does.
    let kept = kept(&[&touched]);
    assert_eq!(kept, [by_a.clone(), by_c.clone(), touched.clone()]);
    assert!(an_older_install(&kept).is_err());
}

/// So of two by a key this root names and asks no PIN of: another may ask. And
/// one made by touch alone still counts before any by a key it does not name.
#[test]
fn of_two_by_a_key_named_the_one_with_its_pin_is_handed_on() {
    let next = real_root(2, |_| ());
    let by_b = |flags: u8| sign_webauthn_for_tests(&test::webauthn_stranger(), SITE, flags, next.as_bytes(), SIGSTORE_ROOT_NAMESPACE, false).to_armored();
    let (touched, with_pin, by_a) = (by_b(1), by_b(5), sign_as("yubikey-primary", &next));
    let mut asks_none = yubikeys();
    asks_none.keys.iter_mut().for_each(|key| key.require_uv = false);
    let taken = |release: Root, signatures: &[String]| {
        let mut state = TrustState::with_root(release);
        state.advance_sigstore(next.as_bytes(), signatures).map(|_| state.sigstore.unwrap().signatures)
    };
    for both in [[&touched, &with_pin], [&with_pin, &touched]] {
        let kept = taken(asks_none.clone(), &[both[0].clone(), by_a.clone(), both[1].clone()]).unwrap();
        assert_eq!(kept.len(), 2);
        assert!(kept.contains(&with_pin) && kept.contains(&by_a));
        assert!(taken(yubikeys(), &kept).is_ok(), "an install that asks for the PIN takes it");
    }
    let crowd: Vec<String> = (1..=40).map(|n| sign_ed25519(&ed25519_dalek::SigningKey::from_bytes(&[n; 32]), next.as_bytes(), SIGSTORE_ROOT_NAMESPACE)).collect();
    let kept = taken(asks_none, &[&crowd[..], &[touched.clone(), by_a.clone()]].concat()).unwrap();
    assert_eq!(kept, [&crowd[..MOST_SIGNATURES - 2], &[touched.clone(), by_a.clone()]].concat());
    assert!(taken(yubikeys(), &[touched, by_a]).is_err());
}

/// What a build passes over is said to whoever signs a root: a later one may
/// read it, and trust its key.
#[test]
fn a_log_or_an_authority_not_read_is_counted_and_said() {
    let root = |change: &dyn Fn(&mut Value)| {
        let mut root: Value = serde_json::from_str(&real_root(2, |_| ())).unwrap();
        change(&mut root["instances"][0]["trusted_root"]);
        SigstoreRoot::parse(root.to_string().as_bytes()).unwrap()
    };
    let plain = root(&|_| ());
    assert_eq!(plain.skipped_unreadable(), 0);
    assert!(!plain.describe().iter().any(|line| line.contains("skipped")));
    let add = |r: &mut Value, list: &str, one: Value| r[list].as_array_mut().unwrap().push(one);
    let unread = json!({ "publicKey": { "rawBytes": "AAAA" } });
    for (list, what) in [("tlogs", "transparency log"), ("certificateAuthorities", "certificate authority"), ("ctlogs", "certificate log"), ("timestampAuthorities", "timestamp authority")] {
        for count in [1, 2] {
            let with = root(&|r| (0..count).for_each(|_| add(r, list, unread.clone())));
            assert_eq!(with.skipped_unreadable(), count, "{list}");
            assert_ne!(with, plain, "{list}");
            let mut lines = with.describe();
            let said = lines.iter().position(|line| *line == format!("public-good: {what}: {count} skipped, which this build does not read")).unwrap_or_else(|| panic!("{list}: {lines:?}"));
            lines.remove(said);
            assert_eq!(lines, plain.describe(), "the others are said as they were");
        }
    }
    let all = root(&|r| ["tlogs", "certificateAuthorities", "ctlogs", "timestampAuthorities"].iter().for_each(|list| add(r, list, unread.clone())));
    assert_eq!((all.skipped_unreadable(), all.describe().iter().filter(|line| line.contains(": 1 skipped")).count()), (4, 4));
}

#[test]
fn a_version_goes_up_only_so_far_at_once() {
    let mut state = TrustState::with_root(yubikeys());
    let mut take = |version: u64| {
        let next = real_root(version, |_| ());
        state.advance_sigstore(next.as_bytes(), &signed_by(&["yubikey-primary", "yubikey-backup"], &next))
    };
    for far in [u64::MAX, u64::MAX - 1, MOST_AHEAD + 2] {
        let err = take(far).unwrap_err().to_string();
        assert!(err.contains("past 1, the one held") && err.contains("install a newer release") && err.contains("sigstore-root adopt"), "{far}: {err}");
    }
    assert_eq!(take(MOST_AHEAD + 1), Ok(true));
    assert_eq!(take(MOST_AHEAD + 2), Ok(true));
    assert_eq!(take(0), Ok(false));
}

#[test]
fn a_root_that_could_check_nothing_is_never_taken_and_a_key_not_known_yet_is_no_harm() {
    let edit = |change: &dyn Fn(&mut Value)| {
        let mut root: Value = serde_json::from_str(&SIGSTORE.root(9)).unwrap();
        change(&mut root);
        root.to_string()
    };
    let unread = json!({ "publicKey": { "rawBytes": "AAAA" }, "logId": { "keyId": "AAAAAA==" } });
    for (what, root) in [
        ("another shape", edit(&|r| r["schema"] = json!(2))),
        ("no instance", edit(&|r| r["instances"] = json!([]))),
        ("no authority", edit(&|r| r["instances"][0]["trusted_root"]["certificateAuthorities"] = json!([]))),
        ("no log read", edit(&|r| r["instances"][0]["trusted_root"]["tlogs"] = json!([unread]))),
        ("no certificate log", edit(&|r| r["instances"][0]["trusted_root"]["ctlogs"] = json!([]))),
        ("no runner", edit(&|r| r["instances"][0]["runner_environments"] = json!([]))),
        ("no workflow", edit(&|r| r["builder"]["workflow"] = json!(""))),
    ] {
        let mut state = trust();
        assert!(state.advance_sigstore(root.as_bytes(), &signed(&root)).is_err(), "{what}");
        assert_eq!(state, trust(), "{what}");
    }
    let more = edit(&|r| {
        r["added_later"] = json!(true);
        let trusted = &mut r["instances"][0]["trusted_root"];
        trusted["tlogs"].as_array_mut().unwrap().insert(0, unread.clone());
        // One with no id, and one of no shape at all.
        let nameless = json!({ "publicKey": trusted["tlogs"][1]["publicKey"] });
        trusted["tlogs"].as_array_mut().unwrap().splice(0..0, [nameless, json!("?")]);
        trusted["certificateAuthorities"].as_array_mut().unwrap().insert(0, json!({ "certChain": { "certificates": [{ "rawBytes": "AAAA" }] } }));
    });
    let mut state = trust();
    assert!(state.advance_sigstore(more.as_bytes(), &signed(&more)).unwrap());
    let manifest = manifest();
    assert!(state.verify_provenance(&manifest, &manifest.artifacts[0], &made(|_| ())).is_ok());
}

// --- The gate every updater runs ------------------------------------------------

/// Files by URL, and what was asked for.
#[derive(Default)]
struct Web(HashMap<String, Vec<u8>>, RefCell<Vec<String>>);

impl Web {
    fn put(&mut self, folder: &str, name: &str, bytes: impl Into<Vec<u8>>) {
        self.0.insert(format!("{folder}/{name}"), bytes.into());
    }

    fn attest(&self, trust: &TrustState, mode: Mode) -> Result<Verdict, Error> {
        self.attest_of(trust, &manifest(), mode)
    }

    fn attest_of(&self, trust: &TrustState, manifest: &Manifest, mode: Mode) -> Result<Verdict, Error> {
        let artifact = &manifest.artifacts[0];
        let folders = folders(["https://mirror.example/v1.2.3".to_owned()], artifact);
        attest_blocking(trust, manifest, artifact, &folders, mode, |url| {
            self.1.borrow_mut().push(url.to_owned());
            self.0.get(url).cloned().ok_or(format!("{url}: 404"))
        })
    }
}

const MIRROR: &str = "https://mirror.example/v1.2.3";
const OWN: &str = "https://releases.example/v1.2.3";
const GITHUB: &str = "https://github.example/download/v1.2.3";

#[test]
fn a_release_with_none_goes_on_only_when_warned_of() {
    let web = Web::default();
    let err = web.attest(&trust(), Mode::Enforce).unwrap_err();
    assert_eq!(err.code(), "no_provenance");
    assert_eq!(*web.1.borrow(), [MIRROR, OWN, GITHUB].map(|folder| format!("{folder}/{BUNDLE}")));
    let Verdict::Unproven(said) = web.attest(&trust(), Mode::Warn).unwrap() else { panic!("not said") };
    assert_eq!(said, err);

    let mut web = Web::default();
    web.put(MIRROR, BUNDLE, made(|p| p.runner = "self-hosted".into()));
    assert_eq!(web.attest(&trust(), Mode::Enforce).unwrap_err().code(), "bad_provenance");
    assert!(matches!(web.attest(&trust(), Mode::Warn), Ok(Verdict::Unproven(Error::BadProvenance { .. }))));
}

#[test]
fn an_exempt_release_is_asked_nothing_of() {
    let web = Web::default();
    let mut redpill = manifest();
    redpill.channel = "redpill".into();
    for (trust, manifest) in [(trust(), redpill.clone()), (TrustState::pinned(), redpill), (TrustState::with_root(test::root()), manifest())] {
        assert!(matches!(web.attest_of(&trust, &manifest, Mode::Enforce), Ok(Verdict::Exempt)));
    }
    assert!(web.1.borrow().is_empty());
}

#[test]
fn a_bad_copy_in_one_place_is_not_the_last_word() {
    let mut web = Web::default();
    web.put(MIRROR, BUNDLE, "<html>");
    web.put(GITHUB, BUNDLE, made(|_| ()));
    let Verdict::Attested(evidence) = web.attest(&trust(), Mode::Enforce).unwrap() else { panic!("not attested") };
    assert_eq!((evidence.bundle, evidence.root_update), (made(|_| ()), None));
}

#[test]
fn an_install_whose_root_is_out_of_date_takes_the_new_one_beside_the_release() {
    let mut web = Web::default();
    let next = ROTATED.root(2);
    web.put(OWN, BUNDLE, made(|p| { p.signed_by(ROTATED); }));
    // Not there yet, and not signed by the release keys: refused, and why is said.
    assert!(web.attest(&trust(), Mode::Enforce).is_err());
    web.put(OWN, ROOT_UPDATE, next.clone());
    web.put(OWN, &format!("{ROOT_UPDATE}.sig"), sign_ed25519(&test::stranger(), next.as_bytes(), SIGSTORE_ROOT_NAMESPACE));
    let err = web.attest(&trust(), Mode::Enforce).unwrap_err();
    assert!(err.to_string().contains("newer Sigstore root beside it was refused"), "{err}");

    web.put(OWN, &format!("{ROOT_UPDATE}.sig"), signed_root(&next));
    let mut state = trust();
    for already in [false, true] {
        let Verdict::Attested(evidence) = web.attest(&state, Mode::Enforce).unwrap() else { panic!("not attested") };
        assert_eq!(evidence.root_update.as_ref().unwrap().0, next.as_bytes(), "handed on, held already or not");
        assert_eq!(evidence.adopt(&mut state).unwrap(), !already);
        assert_eq!(state.sigstore_root().sigstore_version, 2);
    }
    // A bad one beside a bundle that is good without it changes nothing.
    let mut web = Web::default();
    web.put(OWN, BUNDLE, made(|_| ()));
    web.put(OWN, ROOT_UPDATE, "{}");
    web.put(OWN, &format!("{ROOT_UPDATE}.sig"), "nonsense");
    let Verdict::Attested(evidence) = web.attest(&trust(), Mode::Enforce).unwrap() else { panic!("not attested") };
    assert!(evidence.root_update.is_none());
}

/// The new root beside a bundle that is spoilt, and the good bundle where the
/// root is not: whoever takes the one is given the other.
#[test]
fn a_root_found_in_one_place_goes_with_the_bundle_it_proves_from_another() {
    let next = ROTATED.root(2);
    let bundle = made(|p| { p.signed_by(ROTATED); });
    for spoilt in [b"<html>".to_vec(), made(|_| ())] {
        let mut web = Web::default();
        web.put(MIRROR, BUNDLE, spoilt);
        web.put(MIRROR, ROOT_UPDATE, next.clone());
        web.put(MIRROR, &format!("{ROOT_UPDATE}.sig"), signed_root(&next));
        web.put(OWN, BUNDLE, bundle.clone());
        let mut state = trust();
        let Verdict::Attested(evidence) = web.attest(&state, Mode::Enforce).unwrap() else { panic!("not attested") };
        assert_eq!(evidence.bundle, bundle);
        assert_eq!(evidence.root_update, Some((next.clone().into_bytes(), signed_root(&next).into_bytes())));
        // What the desktop app does before it puts a build in: asked again of what was kept.
        let manifest = manifest();
        assert!(state.verify_provenance(&manifest, &manifest.artifacts[0], &evidence.bundle).is_err());
        assert_eq!(evidence.adopt(&mut state), Ok(true));
        assert_eq!(state.sigstore_root().sigstore_version, 2);
        assert!(state.verify_provenance(&manifest, &manifest.artifacts[0], &evidence.bundle).is_ok());

        // An older one beside the good bundle does not take its place.
        let old = SIGSTORE.root(1);
        web.put(OWN, ROOT_UPDATE, old.clone());
        web.put(OWN, &format!("{ROOT_UPDATE}.sig"), signed_root(&old));
        let Verdict::Attested(evidence) = web.attest(&trust(), Mode::Enforce).unwrap() else { panic!("not attested") };
        assert_eq!(evidence.root_update.unwrap().0, next.as_bytes());
    }
}

/// What is handed on with a bundle is the root it was checked against, had
/// before the update or found in it, and never an older one passed over: a hub
/// whose node has no other way out gives it both.
#[test]
fn the_root_handed_on_is_the_one_the_bundle_was_checked_against() {
    let manifest = manifest();
    let put = |web: &mut Web, folder: &str, root: &str| {
        web.put(folder, ROOT_UPDATE, root);
        web.put(folder, &format!("{ROOT_UPDATE}.sig"), signed_root(root));
    };
    let handed_on = |web: &Web, state: &TrustState, root: &str| {
        let Verdict::Attested(evidence) = web.attest(state, Mode::Enforce).unwrap() else { panic!("not attested") };
        assert_eq!(evidence.root_update, Some((root.as_bytes().to_vec(), signed_root(root).into_bytes())));
        // Whoever has only what is handed on checks it with no network.
        let mut fresh = trust();
        assert!(fresh.verify_provenance(&manifest, &manifest.artifacts[0], &evidence.bundle).is_err());
        assert_eq!(evidence.adopt(&mut fresh), Ok(true));
        assert!(fresh.verify_provenance(&manifest, &manifest.artifacts[0], &evidence.bundle).is_ok());
    };
    let (one, two, three) = (SIGSTORE.root(1), SIGSTORE.root(2), ROTATED.root(3));
    let rotated = made(|p| { p.signed_by(ROTATED); });

    // Saved from an update before this one: beside the release is an older
    // root, signed as well, or none.
    let second = ROTATED.root(2);
    let mut saved = trust();
    assert_eq!(saved.advance_sigstore(second.as_bytes(), &signed(&second)), Ok(true));
    let mut web = Web::default();
    web.put(OWN, BUNDLE, rotated.clone());
    handed_on(&web, &saved, &second);
    put(&mut web, OWN, &one);
    handed_on(&web, &saved, &second);

    // An older one, newer than what is held, beside a bad bundle; a newer
    // still beside the good one. And the other way about.
    for (first, then) in [(&two, &three), (&three, &two)] {
        let mut web = Web::default();
        web.put(MIRROR, BUNDLE, "<html>");
        put(&mut web, MIRROR, first);
        web.put(OWN, BUNDLE, rotated.clone());
        put(&mut web, OWN, then);
        handed_on(&web, &trust(), &three);
        handed_on(&web, &saved, &three);
    }

    // The very one held, signed, is handed on; another of its version is not.
    let mut web = Web::default();
    web.put(OWN, BUNDLE, made(|_| ()));
    for (root, on) in [(&one, true), (&ROTATED.root(1), false), (&SIGSTORE.root(0), false)] {
        put(&mut web, OWN, root);
        let Verdict::Attested(evidence) = web.attest(&trust(), Mode::Enforce).unwrap() else { panic!("not attested") };
        assert_eq!(evidence.root_update.is_some(), on, "{root}");
    }
}

/// A hub-only release carries an older node build's manifest: its files'
/// provenance is that build's own release's.
#[test]
fn a_carried_node_builds_provenance_is_its_own_releases() {
    let mut node = manifest();
    node.version = "1.2.0".into();
    for artifact in &mut node.artifacts {
        artifact.url = artifact.url.replace("v1.2.3", "v1.2.0");
        artifact.sha256 = "d".repeat(64);
        artifact.mirrors.clear();
    }
    let mut web = Web::default();
    // The hub's newer release has one too, which says nothing of the node's.
    web.put(MIRROR, BUNDLE, made(|_| ()));
    assert_eq!(web.attest_of(&trust(), &node, Mode::Enforce).unwrap_err().code(), "bad_provenance");
    let mut own = Provenance::of(&node, NOW);
    own.on("refs/tags/v1.2.0");
    web.put("https://releases.example/v1.2.0", BUNDLE, own.bundle());
    let Verdict::Attested(evidence) = web.attest_of(&trust(), &node, Mode::Enforce).unwrap() else { panic!("not attested") };
    assert_eq!(evidence.attested.git_ref, "refs/tags/v1.2.0");
}
