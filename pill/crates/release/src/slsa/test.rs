//! A Sigstore of test keys, beside [`crate::keys::test`]: from fixed seeds,
//! so the tests of every updater make provenance a trust state given
//! [`Sigstore::root`] takes, and that no other does. Its keys are in this
//! source for anyone to sign with: a [`SigstoreRoot`](super::SigstoreRoot) of
//! them says `test`, and only a trust state of test keys takes it.

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use der::asn1::ObjectIdentifier;
use p256::ecdsa::signature::Signer as _;
use p256::ecdsa::{DerSignature, SigningKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::manifest::Manifest;
use crate::sigstore as s;
use crate::sigstore::tlv;

/// One Sigstore: a certificate authority, its two logs and a timestamp
/// authority, all of one label.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sigstore(pub &'static str);

/// The one most tests use.
pub const SIGSTORE: Sigstore = Sigstore("a");
/// One it changes its keys to.
pub const ROTATED: Sigstore = Sigstore("b");
/// One no root names.
pub const STRANGER: Sigstore = Sigstore("stranger");

/// From when the test authorities are good (2020), and until when (2100).
const FROM: u64 = 1_577_836_800;
const UNTIL: u64 = 4_102_444_800;

impl Sigstore {
    fn key(&self, of: &str) -> SigningKey {
        let seed: [u8; 32] = Sha256::digest(format!("pill-release test sigstore: {} {of}", self.0).as_bytes()).into();
        SigningKey::from_bytes(&seed.into()).expect("the seed is a P-256 scalar")
    }

    fn name(&self, of: &str) -> Vec<u8> {
        let common_name = [oid(ObjectIdentifier::new_unwrap("2.5.4.3")), tlv(0x0c, format!("test {} {of}", self.0).as_bytes())].concat();
        tlv(0x30, &tlv(0x31, &tlv(0x30, &common_name)))
    }

    /// The certificate of `of`, issued by `by`.
    fn authority(&self, of: &str, by: &str, extensions: &[Vec<u8>]) -> Vec<u8> {
        certificate(&tbs(&self.name(by), (FROM, UNTIL), &self.name(of), &spki(&self.key(of)), extensions), &self.key(by))
    }

    /// The instance, as a [`SigstoreRoot`](super::SigstoreRoot) names one:
    /// the public Sigstore's kind, a log and hosted runners required.
    pub fn instance(&self) -> Value {
        self.instance_through(&[may_issue(None)], None)
    }

    /// [`Sigstore::instance`], the certificate that issues its signers'
    /// having these extensions; and where `above` are given, one between it
    /// (and the timestamps') and the top, having those.
    pub fn instance_through(&self, issuing: &[Vec<u8>], above: Option<&[Vec<u8>]>) -> Value {
        let over = if above.is_some() { "middle" } else { "root" };
        let issuer = self.authority("intermediate", over, issuing);
        self.instance_of(vec![issuer], above.map(|extensions| self.authority(over, "root", extensions)), over)
    }

    /// [`Sigstore::instance`], and before the certificate that issues its
    /// signers', another of the same name and of another key.
    pub fn instance_with_a_namesake(&self) -> Value {
        let name = self.name("intermediate");
        let namesake = certificate(&tbs(&name, (FROM, UNTIL), &name, &spki(&self.key("namesake")), &[may_issue(None)]), &self.key("intermediate"));
        self.instance_of(vec![namesake, self.authority("intermediate", "root", &[may_issue(None)])], None, "root")
    }

    fn instance_of(&self, issuers: Vec<Vec<u8>>, middle: Option<Vec<u8>>, over: &str) -> Value {
        let top = self.authority("root", "root", &[may_issue(None)]);
        let timestamper = self.authority("timestamps", over, &[usage(), purpose(s::TIME_STAMPING)]);
        let chain = |first: Vec<Vec<u8>>| -> Vec<Value> { first.iter().chain(&middle).chain([&top]).map(|cert| json!({ "rawBytes": STANDARD.encode(cert) })).collect() };
        let log = |of: &str| {
            let key = spki(&self.key(of));
            json!([{ "publicKey": { "rawBytes": STANDARD.encode(&key), "validFor": { "start": "2020-01-01T00:00:00Z" } }, "logId": { "keyId": STANDARD.encode(Sha256::digest(&key)) } }])
        };
        json!({
            "id": format!("test-{}", self.0),
            "runner_environments": ["github-hosted"],
            "require_tlog": true,
            "require_sct": true,
            "trusted_root": {
                "mediaType": "application/vnd.dev.sigstore.trustedroot+json;version=0.1",
                "tlogs": log("rekor"),
                "ctlogs": log("ctlog"),
                "certificateAuthorities": [{ "certChain": { "certificates": chain(issuers) }, "validFor": { "start": "2020-01-01T00:00:00Z" } }],
                "timestampAuthorities": [{ "certChain": { "certificates": chain(vec![timestamper]) }, "validFor": { "start": "2020-01-01T00:00:00.000Z" } }],
            },
        })
    }

    /// The root that names this one alone.
    pub fn root(&self, version: u64) -> String {
        root_of(version, &[self.instance()])
    }
}

/// A test root of these instances, for this repository's release workflow.
pub fn root_of(version: u64, instances: &[Value]) -> String {
    json!({
        "schema": super::SIGSTORE_ROOT_SCHEMA,
        "sigstore_version": version,
        "builder": {
            "issuer": "https://token.actions.githubusercontent.com",
            "repository": "https://github.com/pill-tech/pill",
            "workflow": ".github/workflows/release.yml",
            "default_branch": "main",
        },
        "instances": instances,
        "test": true,
    })
    .to_string()
}

/// `root`'s signature file, as the release root's keys sign one: by the test
/// keys standing in for both YubiKeys.
pub fn signed_root(root: &str) -> String {
    signatures(root).concat()
}

fn signatures(root: &str) -> [String; 2] {
    use crate::keys::test::{backup, primary};
    [primary(), backup()].map(|key| crate::sshsig::sign_ed25519(&key, root.as_bytes(), super::SIGSTORE_ROOT_NAMESPACE))
}

/// Has `trust` hold test releases to provenance by [`SIGSTORE`].
pub fn require_provenance(trust: &mut crate::TrustState) {
    let root = SIGSTORE.root(1);
    trust.sigstore = Some(crate::trust::SignedSigstoreRoot { signatures: signatures(&root).into(), root });
    assert!(trust.needs_provenance(crate::keys::STABLE_CHANNEL), "a trust state of test keys");
}

/// The provenance `release.yml` makes of a release, each part of it to be
/// changed.
#[derive(Clone, Debug)]
pub struct Provenance {
    pub by: Sigstore,
    /// Whose key signs the certificate, whoever it says issued it.
    pub issued_by: Sigstore,
    /// Unix seconds: when it is signed; the certificate is good from a minute
    /// before to nine after.
    pub at: u64,
    pub issuer: String,
    pub repository: String,
    /// `<repository>/<workflow>@<ref>`, in the certificate's name and
    /// extension both.
    pub signer: String,
    pub san: String,
    pub git_ref: String,
    pub commit: String,
    pub runner: String,
    pub predicate_type: String,
    /// (name, SHA-256)
    pub subjects: Vec<(String, String)>,
    /// The time its log signs for.
    pub integrated_at: u64,
    pub log: bool,
    pub promise: bool,
    /// An RFC 3161 timestamp, at this time.
    pub stamped_at: Option<u64>,
    pub sct: bool,
}

impl Provenance {
    /// `manifest`'s release, built on the default branch and signed at `at`.
    pub fn of(manifest: &Manifest, at: u64) -> Provenance {
        let subjects = manifest.artifacts.iter().map(|a| (a.name.clone(), a.sha256.clone())).collect();
        let repository = "https://github.com/pill-tech/pill".to_owned();
        let mut made = Provenance {
            by: SIGSTORE,
            issued_by: SIGSTORE,
            at,
            issuer: "https://token.actions.githubusercontent.com".into(),
            signer: String::new(),
            san: String::new(),
            repository,
            git_ref: String::new(),
            commit: manifest.commit.clone(),
            runner: "github-hosted".into(),
            predicate_type: "https://slsa.dev/provenance/v1".into(),
            subjects,
            integrated_at: at,
            log: true,
            promise: true,
            stamped_at: None,
            sct: true,
        };
        made.on("refs/heads/main");
        made
    }

    /// Built on `git_ref`.
    pub fn on(&mut self, git_ref: &str) -> &mut Provenance {
        self.git_ref = git_ref.to_owned();
        self.signer = format!("{}/.github/workflows/release.yml@{git_ref}", self.repository);
        self.san = self.signer.clone();
        self
    }

    pub fn signed_by(&mut self, sigstore: Sigstore) -> &mut Provenance {
        (self.by, self.issued_by) = (sigstore, sigstore);
        self
    }

    fn leaf(&self) -> Vec<u8> {
        let text = |n: u32, value: &str| {
            let value = if n < 8 { value.as_bytes().to_vec() } else { tlv(0x0c, value.as_bytes()) };
            extension(ObjectIdentifier::new_unwrap(&format!("1.3.6.1.4.1.57264.1.{n}")), false, &value)
        };
        let mut extensions = vec![
            usage(),
            purpose(s::CODE_SIGNING),
            extension(s::SUBJECT_ALT_NAME, true, &tlv(0x30, &tlv(0x86, self.san.as_bytes()))),
            text(1, &self.issuer),
            text(8, &self.issuer),
            text(9, &self.signer),
            text(10, &self.commit),
            text(11, &self.runner),
            text(12, &self.repository),
            text(13, &self.commit),
            text(14, &self.git_ref),
        ];
        let ca = self.by;
        let make = |extensions: &[Vec<u8>]| tbs(&ca.name("intermediate"), (self.at - 60, self.at + 540), &tlv(0x30, &[]), &spki(&ca.key("leaf")), extensions);
        if self.sct {
            let before = make(&extensions);
            let mut signed = vec![0, 0];
            let millis = (self.at * 1000).to_be_bytes();
            signed.extend(millis);
            signed.extend([0, 1]);
            signed.extend(Sha256::digest(spki(&ca.key("intermediate"))));
            signed.extend(&(before.len() as u32).to_be_bytes()[1..]);
            signed.extend(&before);
            signed.extend([0, 0]);
            let log = ca.key("ctlog");
            let signature = sign(&log, &signed);
            let sct = [&[0][..], &Sha256::digest(spki(&log)), &millis, &[0, 0, 4, 3], &(signature.len() as u16).to_be_bytes(), &signature].concat();
            let list = [&(sct.len() as u16).to_be_bytes()[..], &sct].concat();
            let list = [&(list.len() as u16).to_be_bytes()[..], &list].concat();
            extensions.push(extension(s::SCT_LIST, false, &tlv(0x04, &list)));
        }
        certificate(&make(&extensions), &self.issued_by.key("intermediate"))
    }

    /// The bundle, as `actions/attest-build-provenance` writes one.
    pub fn bundle(&self) -> Vec<u8> {
        self.bundle_value().to_string().into_bytes()
    }

    pub fn bundle_value(&self) -> Value {
        let subjects: Vec<Value> = self.subjects.iter().map(|(name, sha256)| json!({ "name": name, "digest": { "sha256": sha256 } })).collect();
        let payload = json!({ "_type": "https://in-toto.io/Statement/v1", "subject": subjects, "predicateType": self.predicate_type, "predicate": {} }).to_string();
        let leaf = self.leaf();
        let signature = sign(&self.by.key("leaf"), &s::pae(s::IN_TOTO, payload.as_bytes()));
        let mut entries = Vec::new();
        if self.log {
            entries.push(self.entry(payload.as_bytes(), &signature, &leaf));
        }
        let stamps: Vec<Value> = self.stamped_at.iter().map(|at| json!({ "signedTimestamp": STANDARD.encode(self.stamp(*at, &signature)) })).collect();
        json!({
            "mediaType": "application/vnd.dev.sigstore.bundle.v0.3+json",
            "verificationMaterial": {
                "certificate": { "rawBytes": STANDARD.encode(&leaf) },
                "tlogEntries": entries,
                "timestampVerificationData": { "rfc3161Timestamps": stamps },
            },
            "dsseEnvelope": { "payload": STANDARD.encode(&payload), "payloadType": s::IN_TOTO, "signatures": [{ "sig": STANDARD.encode(&signature) }] },
        })
    }

    /// Its entry in the log: the third leaf of five.
    fn entry(&self, payload: &[u8], signature: &[u8], leaf: &[u8]) -> Value {
        let pem = format!("-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n", STANDARD.encode(leaf));
        let body = json!({
            "apiVersion": "0.0.1",
            "kind": "dsse",
            "spec": {
                "payloadHash": { "algorithm": "sha256", "value": crate::trust::hex(&Sha256::digest(payload)) },
                "signatures": [{ "signature": STANDARD.encode(signature), "verifier": STANDARD.encode(pem) }],
            },
        })
        .to_string();
        let log = self.by.key("rekor");
        let id = Sha256::digest(spki(&log));
        let path = [[1u8; 32], [2; 32], [3; 32]];
        let hash = Sha256::new().chain_update([0]).chain_update(&body).finalize().into();
        let top = s::merkle_root(hash, 2, 5, &path).expect("a path of a tree of five");
        let note = format!("test.rekor - 1\n5\n{}\n", STANDARD.encode(top));
        let note_signature = [&id[..4], &sign(&log, note.as_bytes())].concat();
        let body64 = STANDARD.encode(&body);
        let mut entry = json!({
            "logIndex": "1002",
            "logId": { "keyId": STANDARD.encode(id) },
            "kindVersion": { "kind": "dsse", "version": "0.0.1" },
            "integratedTime": self.integrated_at.to_string(),
            "inclusionProof": {
                "logIndex": "2",
                "treeSize": "5",
                "rootHash": STANDARD.encode(top),
                "hashes": path.map(|hash| STANDARD.encode(hash)),
                "checkpoint": { "envelope": format!("{note}\n\u{2014} test.rekor {}\n", STANDARD.encode(note_signature)) },
            },
            "canonicalizedBody": body64,
        });
        if self.promise {
            let promised = format!(r#"{{"body":"{body64}","integratedTime":{},"logID":"{}","logIndex":1002}}"#, self.integrated_at, crate::trust::hex(&id));
            entry["inclusionPromise"] = json!({ "signedEntryTimestamp": STANDARD.encode(sign(&log, promised.as_bytes())) });
        }
        entry
    }

    /// An RFC 3161 answer: `signature` was there at `at`.
    fn stamp(&self, at: u64, signature: &[u8]) -> Vec<u8> {
        let sha256 = tlv(0x30, &oid(s::SHA256));
        let imprint = tlv(0x30, &[sha256.clone(), tlv(0x04, &Sha256::digest(signature))].concat());
        let policy = oid(ObjectIdentifier::new_unwrap("1.3.6.1.4.1.57264.2"));
        let info = tlv(0x30, &[tlv(0x02, &[1]), policy, imprint, tlv(0x02, &[7]), time(at)].concat());
        let attribute = |id, value: Vec<u8>| tlv(0x30, &[oid(id), tlv(0x31, &value)].concat());
        let attributes = [attribute(s::CONTENT_TYPE, oid(s::TST_INFO)), attribute(s::MESSAGE_DIGEST, tlv(0x04, &Sha256::digest(&info)))].concat();
        let signed = sign(&self.by.key("timestamps"), &tlv(0x31, &attributes));
        let who = tlv(0x30, &[self.by.name("root"), tlv(0x02, &[1])].concat());
        let signer = tlv(0x30, &[tlv(0x02, &[1]), who, sha256.clone(), tlv(0xa0, &attributes), tlv(0x30, &oid(s::ECDSA_SHA256)), tlv(0x04, &signed)].concat());
        let content = tlv(0x30, &[oid(s::TST_INFO), tlv(0xa0, &tlv(0x04, &info))].concat());
        let data = tlv(0x30, &[tlv(0x02, &[3]), tlv(0x31, &sha256), content, tlv(0x31, &signer)].concat());
        let token = tlv(0x30, &[oid(s::SIGNED_DATA), tlv(0xa0, &data)].concat());
        tlv(0x30, &[tlv(0x30, &tlv(0x02, &[0])), token].concat())
    }
}

fn sign(key: &SigningKey, message: &[u8]) -> Vec<u8> {
    let signature: DerSignature = key.sign(message);
    signature.as_bytes().to_vec()
}

fn oid(id: ObjectIdentifier) -> Vec<u8> {
    tlv(0x06, id.as_bytes())
}

/// A `GeneralizedTime`.
fn time(at: u64) -> Vec<u8> {
    let at = der::DateTime::from_unix_duration(std::time::Duration::from_secs(at)).expect("a time a certificate can hold");
    tlv(0x18, format!("{:04}{:02}{:02}{:02}{:02}{:02}Z", at.year(), at.month(), at.day(), at.hour(), at.minutes(), at.seconds()).as_bytes())
}

fn spki(key: &SigningKey) -> Vec<u8> {
    let point = key.verifying_key().to_encoded_point(false);
    let algorithm = tlv(0x30, &[oid(s::EC_PUBLIC_KEY), oid(s::P256)].concat());
    tlv(0x30, &[algorithm, bits(point.as_bytes())].concat())
}

fn bits(bytes: &[u8]) -> Vec<u8> {
    tlv(0x03, &[&[0], bytes].concat())
}

fn extension(id: ObjectIdentifier, critical: bool, value: &[u8]) -> Vec<u8> {
    let critical = if critical { tlv(0x01, &[0xff]) } else { Vec::new() };
    tlv(0x30, &[oid(id), critical, tlv(0x04, value)].concat())
}

/// For signatures.
fn usage() -> Vec<u8> {
    extension(s::KEY_USAGE, true, &tlv(0x03, &[7, 0x80]))
}

fn purpose(purpose: ObjectIdentifier) -> Vec<u8> {
    extension(s::EXTENDED_KEY_USAGE, false, &tlv(0x30, &oid(purpose)))
}

/// Of one that issues certificates, with no more than `below` authorities
/// under it.
pub fn may_issue(below: Option<u8>) -> Vec<u8> {
    let below = below.map(|most| tlv(0x02, &[most])).unwrap_or_default();
    extension(s::BASIC_CONSTRAINTS, true, &tlv(0x30, &[tlv(0x01, &[0xff]), below].concat()))
}

/// What an authority's key is for: signing certificates, or (as if by
/// mistake) lists of those revoked alone.
pub fn signs_certificates(so: bool) -> Vec<u8> {
    extension(s::KEY_USAGE, true, &tlv(0x03, if so { &[1, 0x06] } else { &[1, 0x02] }))
}

/// For timestamps, and nothing else.
pub fn for_timestamps() -> Vec<u8> {
    purpose(s::TIME_STAMPING)
}

/// A limit on the names it may issue certificates for.
pub fn limits_names(critical: bool) -> Vec<u8> {
    extension(s::NAME_CONSTRAINTS, critical, &tlv(0x30, &[]))
}

/// An extension no build reads.
pub fn unread(critical: bool) -> Vec<u8> {
    extension(ObjectIdentifier::new_unwrap("1.3.6.1.4.1.57264.99"), critical, &tlv(0x05, &[]))
}

fn tbs(issuer: &[u8], (from, until): (u64, u64), subject: &[u8], spki: &[u8], extensions: &[Vec<u8>]) -> Vec<u8> {
    let version = tlv(0xa0, &tlv(0x02, &[2]));
    let validity = tlv(0x30, &[time(from), time(until)].concat());
    let algorithm = tlv(0x30, &oid(s::ECDSA_SHA256));
    let extensions = tlv(0xa3, &tlv(0x30, &extensions.concat()));
    tlv(0x30, &[&version[..], &tlv(0x02, &[1]), &algorithm, issuer, &validity, subject, spki, &extensions].concat())
}

fn certificate(tbs: &[u8], by: &SigningKey) -> Vec<u8> {
    let algorithm = tlv(0x30, &oid(s::ECDSA_SHA256));
    tlv(0x30, &[tbs, &algorithm, &bits(&sign(by, tbs))].concat())
}
