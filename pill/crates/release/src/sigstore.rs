//! A Sigstore bundle checked with no network and no other program: who
//! signed a DSSE envelope, and when.
//!
//! [`verify`] takes a bundle (`application/vnd.dev.sigstore.bundle.v0.3+json`,
//! what `actions/attest-build-provenance` writes) and a [`TrustedRoot`]
//! (Sigstore's own `trusted_root.json`), and answers the envelope's payload
//! with the certificate that signed it only when:
//!
//! 1. the envelope's one signature is by the bundle's certificate, over the
//!    DSSE encoding of its payload;
//! 2. the time it was signed at is vouched for by a log or an authority the
//!    root names: a Rekor entry's signed timestamp (the SET), or an RFC 3161
//!    timestamp of the signature. A time a bundle only says is never used;
//! 3. where the log is needed ([`Needs::tlog`]), a Rekor entry of this very
//!    payload, signature and certificate is in the log: its Merkle path ends
//!    at the root hash of a checkpoint the log signed;
//! 4. the certificate was issued by a certificate authority the root names,
//!    through the chain the root holds, each valid at that time and, but for
//!    the last, which is trusted for itself, within what it says it may issue
//!    ([`path`]);
//! 5. where its transparency is needed ([`Needs::sct`]), a certificate log
//!    the root names signed for it.
//!
//! What the certificate says of the signer is the caller's to hold to
//! something ([`crate::slsa`]). An entry or a timestamp of a log or an
//! authority the root does not name is passed over, never trusted: a bundle
//! may carry more than this root knows.
//!
//! The DER is read by RustCrypto's `der`, and the signatures checked by
//! `p256`, `p384` and `ed25519-dalek`: all Rust, no OpenSSL.

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use der::asn1::{AnyRef, ObjectIdentifier};
use der::{DateTime, Decode, Reader, SliceReader, Tag, Tagged};
use serde::{Deserialize, Deserializer};
use sha2::{Digest, Sha256, Sha384, Sha512};

const fn oid(text: &str) -> ObjectIdentifier {
    ObjectIdentifier::new_unwrap(text)
}

pub(crate) const EC_PUBLIC_KEY: ObjectIdentifier = oid("1.2.840.10045.2.1");
pub(crate) const P256: ObjectIdentifier = oid("1.2.840.10045.3.1.7");
const P384: ObjectIdentifier = oid("1.3.132.0.34");
const ED25519: ObjectIdentifier = oid("1.3.101.112");
pub(crate) const ECDSA_SHA256: ObjectIdentifier = oid("1.2.840.10045.4.3.2");
const ECDSA_SHA384: ObjectIdentifier = oid("1.2.840.10045.4.3.3");
const ECDSA_SHA512: ObjectIdentifier = oid("1.2.840.10045.4.3.4");
pub(crate) const SHA256: ObjectIdentifier = oid("2.16.840.1.101.3.4.2.1");
const SHA384: ObjectIdentifier = oid("2.16.840.1.101.3.4.2.2");
const SHA512: ObjectIdentifier = oid("2.16.840.1.101.3.4.2.3");
pub(crate) const KEY_USAGE: ObjectIdentifier = oid("2.5.29.15");
pub(crate) const SUBJECT_ALT_NAME: ObjectIdentifier = oid("2.5.29.17");
pub(crate) const BASIC_CONSTRAINTS: ObjectIdentifier = oid("2.5.29.19");
pub(crate) const NAME_CONSTRAINTS: ObjectIdentifier = oid("2.5.29.30");
pub(crate) const EXTENDED_KEY_USAGE: ObjectIdentifier = oid("2.5.29.37");
const ANY_PURPOSE: ObjectIdentifier = oid("2.5.29.37.0");
pub(crate) const CODE_SIGNING: ObjectIdentifier = oid("1.3.6.1.5.5.7.3.3");
pub(crate) const TIME_STAMPING: ObjectIdentifier = oid("1.3.6.1.5.5.7.3.8");
pub(crate) const SCT_LIST: ObjectIdentifier = oid("1.3.6.1.4.1.11129.2.4.2");
pub(crate) const SIGNED_DATA: ObjectIdentifier = oid("1.2.840.113549.1.7.2");
pub(crate) const TST_INFO: ObjectIdentifier = oid("1.2.840.113549.1.9.16.1.4");
pub(crate) const CONTENT_TYPE: ObjectIdentifier = oid("1.2.840.113549.1.9.3");
pub(crate) const MESSAGE_DIGEST: ObjectIdentifier = oid("1.2.840.113549.1.9.4");

/// The payload type of an in-toto statement's envelope.
pub(crate) const IN_TOTO: &str = "application/vnd.in-toto+json";
/// The most log entries, or timestamps, a bundle may carry.
const MOST: usize = 16;

type Said<T> = Result<T, String>;

// ---------------------------------------------------------------------------
// The trusted root
// ---------------------------------------------------------------------------

/// Sigstore's `trusted_root.json`: one instance's certificate authorities,
/// logs and timestamp authorities, each with when it is good for.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedRoot {
    pub media_type: String,
    #[serde(default)]
    tlogs: Listed<Log>,
    #[serde(default)]
    certificate_authorities: Listed<Authority>,
    #[serde(default)]
    ctlogs: Listed<Log>,
    #[serde(default)]
    timestamp_authorities: Listed<Authority>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Log {
    public_key: LogKey,
    log_id: LogId,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LogKey {
    raw_bytes: B64,
    #[serde(default)]
    valid_for: Span,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LogId {
    key_id: B64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Authority {
    cert_chain: CertChain,
    #[serde(default)]
    valid_for: Span,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
struct CertChain {
    certificates: Vec<RawBytes>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawBytes {
    raw_bytes: B64,
}

/// When a key is good for, in unix seconds, both ends of it included.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
struct Span {
    #[serde(default, deserialize_with = "rfc3339")]
    start: Option<u64>,
    #[serde(default, deserialize_with = "rfc3339")]
    end: Option<u64>,
}

impl Span {
    fn holds(&self, at: u64) -> bool {
        self.start.is_none_or(|start| at >= start) && self.end.is_none_or(|end| at <= end)
    }
}

/// Those of a list this build reads: a log or an authority written some other
/// way (a log with no id, say) is passed over, as one of a key it does not
/// know is, and takes nothing from those beside it. How many were is kept, for
/// whoever signs the root: a later build may read them, and trust them.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Listed<T> {
    read: Vec<T>,
    skipped: usize,
}

impl<T> Default for Listed<T> {
    fn default() -> Listed<T> {
        Listed { read: Vec::new(), skipped: 0 }
    }
}

impl<T> std::ops::Deref for Listed<T> {
    type Target = [T];
    fn deref(&self) -> &[T] {
        &self.read
    }
}

impl<'de, T: serde::de::DeserializeOwned> Deserialize<'de> for Listed<T> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Listed<T>, D::Error> {
        let all = Vec::<serde_json::Value>::deserialize(from)?;
        let count = all.len();
        let read: Vec<T> = all.into_iter().filter_map(|one| serde_json::from_value(one).ok()).collect();
        Ok(Listed { skipped: count - read.len(), read })
    }
}

impl std::fmt::Display for Span {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let day = |at: Option<u64>| at.map_or("-".to_owned(), |at| DateTime::from_unix_duration(std::time::Duration::from_secs(at)).map_or(at.to_string(), |at| at.to_string()));
        write!(f, "({} to {})", day(self.start), day(self.end))
    }
}

impl TrustedRoot {
    /// Every key this build reads in it, a line each: what it is of, the
    /// SHA-256 of the key or of each certificate, and when it is good. And of
    /// each list, how many entries it does not read, where there are any. For
    /// whoever signs a root to see what it names.
    pub fn describe(&self) -> Vec<String> {
        let sum = |bytes: &B64| crate::trust::hex(&Sha256::digest(&bytes.0));
        let logs = |what: &'static str, all: &[Log]| all.iter().map(|log| format!("{what} {} {}", sum(&log.public_key.raw_bytes), log.public_key.valid_for)).collect::<Vec<_>>();
        let authorities = |what: &'static str, all: &[Authority]| {
            let certificates = |one: &Authority| one.cert_chain.certificates.iter().map(|cert| sum(&cert.raw_bytes)).collect::<Vec<_>>().join(" < ");
            all.iter().map(|one| format!("{what} {} {}", certificates(one), one.valid_for)).collect::<Vec<_>>()
        };
        let skipped = |what: &str, count: usize| (count > 0).then(|| format!("{what}: {count} skipped, which this build does not read")).into_iter().collect::<Vec<_>>();
        [
            logs("transparency log", &self.tlogs),
            skipped("transparency log", self.tlogs.skipped),
            authorities("certificate authority", &self.certificate_authorities),
            skipped("certificate authority", self.certificate_authorities.skipped),
            logs("certificate log", &self.ctlogs),
            skipped("certificate log", self.ctlogs.skipped),
            authorities("timestamp authority", &self.timestamp_authorities),
            skipped("timestamp authority", self.timestamp_authorities.skipped),
        ]
        .concat()
    }

    /// How many of its logs and authorities this build does not read, and so
    /// passes over. A later build may read them, and trust them.
    pub fn skipped_unreadable(&self) -> usize {
        self.tlogs.skipped + self.certificate_authorities.skipped + self.ctlogs.skipped + self.timestamp_authorities.skipped
    }

    /// Whether this build can check a bundle against it: an authority to
    /// issue certificates, and a key of each kind `needs` asks for (of a
    /// timestamp's, where no log is). Asked when a root is taken, so one that
    /// could check nothing never takes the place of one that can. A key or a
    /// certificate of a kind this build does not read is no fault: Sigstore
    /// may add one beside those it has, and it is passed over.
    pub fn validate(&self, needs: Needs) -> Said<()> {
        if !self.media_type.starts_with("application/vnd.dev.sigstore.trustedroot") {
            return Err(format!("`{}` is no Sigstore trusted root", self.media_type));
        }
        // Its chain from the one above what it signs: of a timestamp's, whose
        // first signs the timestamps itself, from the second.
        let authority = |all: &[Authority], purpose, above: usize| all.iter().any(|authority| authority.chain().is_ok_and(|chain| path(chain.get(above..).unwrap_or_default(), purpose).is_ok()));
        let log = |all: &[Log]| all.iter().any(|log| log.log_id.key_id.0.len() >= 4 && Key::from_spki(&log.public_key.raw_bytes.0).is_ok());
        if !authority(&self.certificate_authorities, CODE_SIGNING, 0) {
            return Err("it names no certificate authority this build reads".into());
        }
        if needs.tlog && !log(&self.tlogs) || needs.sct && !log(&self.ctlogs) {
            return Err("it requires a log, and names none this build reads".into());
        }
        if !needs.tlog && !authority(&self.timestamp_authorities, TIME_STAMPING, 1) {
            return Err("it requires no log, and names no timestamp authority this build reads".into());
        }
        Ok(())
    }
}

impl Authority {
    /// Its certificates, the one that signs first, each signed by the next.
    fn chain(&self) -> Said<Vec<Cert<'_>>> {
        let chain = self.cert_chain.certificates.iter().map(|raw| Cert::parse(&raw.raw_bytes.0)).collect::<Said<Vec<_>>>()?;
        if chain.is_empty() {
            return Err("an authority of the trusted root has no certificate".into());
        }
        for pair in chain.windows(2) {
            pair[0].issued_by(&pair[1])?;
        }
        Ok(chain)
    }
}

// ---------------------------------------------------------------------------
// The bundle
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bundle {
    media_type: String,
    verification_material: Material,
    dsse_envelope: Envelope,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Material {
    certificate: RawBytes,
    #[serde(default)]
    tlog_entries: Vec<TlogEntry>,
    #[serde(default)]
    timestamp_verification_data: Option<Timestamps>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Timestamps {
    #[serde(default)]
    rfc3161_timestamps: Vec<Timestamp>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Timestamp {
    signed_timestamp: B64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Envelope {
    payload: B64,
    payload_type: String,
    signatures: Vec<EnvelopeSignature>,
}

#[derive(Deserialize)]
struct EnvelopeSignature {
    sig: B64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TlogEntry {
    #[serde(default, deserialize_with = "integer")]
    log_index: u64,
    log_id: LogId,
    kind_version: KindVersion,
    #[serde(default, deserialize_with = "integer")]
    integrated_time: u64,
    #[serde(default)]
    inclusion_promise: Option<InclusionPromise>,
    #[serde(default)]
    inclusion_proof: Option<InclusionProof>,
    canonicalized_body: B64,
}

#[derive(Deserialize)]
struct KindVersion {
    kind: String,
    version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InclusionPromise {
    signed_entry_timestamp: B64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InclusionProof {
    #[serde(default, deserialize_with = "integer")]
    log_index: u64,
    #[serde(deserialize_with = "integer")]
    tree_size: u64,
    root_hash: B64,
    #[serde(default)]
    hashes: Vec<B64>,
    checkpoint: Checkpoint,
}

#[derive(Deserialize)]
struct Checkpoint {
    envelope: String,
}

/// What a bundle must carry beside its certificate and a time to be taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Needs {
    /// An entry in a log the root names, with its proof.
    pub tlog: bool,
    /// The certificate signed for by a certificate log the root names.
    pub sct: bool,
}

/// An envelope whose signature, signer and time are checked.
#[derive(Clone, Debug)]
pub struct Signed {
    pub payload: Vec<u8>,
    pub signer: Signer,
    /// When it was signed, as the log or the authority vouches, in unix
    /// seconds.
    pub signed_at: u64,
}

/// What the certificate says of who signed.
#[derive(Clone, Debug)]
pub struct Signer {
    /// Its one subject alternative name, a URI.
    pub san: String,
    extensions: Vec<(ObjectIdentifier, Vec<u8>)>,
}

impl Signer {
    /// Fulcio's extension `1.3.6.1.4.1.57264.1.<n>` as text: raw for the
    /// first six, a DER `UTF8String` for those after. None: it has none.
    pub fn fulcio(&self, n: u32) -> Said<Option<String>> {
        let id = ObjectIdentifier::new(&format!("1.3.6.1.4.1.57264.1.{n}")).map_err(|err| err.to_string())?;
        let Some((_, value)) = self.extensions.iter().find(|(oid, _)| *oid == id) else { return Ok(None) };
        let bytes: &[u8] = if n < 8 {
            value
        } else {
            let any = AnyRef::from_der(value).map_err(|err| format!("the certificate's extension {n}: {err}"))?;
            if any.tag() != Tag::Utf8String {
                return Err(format!("the certificate's extension {n} is not text"));
            }
            any.value()
        };
        String::from_utf8(bytes.to_vec()).map(Some).map_err(|_| format!("the certificate's extension {n} is not text"))
    }
}

/// Checks `bundle` against `root`. See the module.
pub fn verify(bundle: &[u8], root: &TrustedRoot, needs: Needs) -> Said<Signed> {
    let bundle: Bundle = serde_json::from_slice(bundle).map_err(|err| format!("the bundle is not a Sigstore bundle this build reads: {err}"))?;
    if !matches!(bundle.media_type.as_str(), "application/vnd.dev.sigstore.bundle.v0.3+json" | "application/vnd.dev.sigstore.bundle+json;version=0.3") {
        return Err(format!("the bundle is of `{}`, not Sigstore's v0.3", bundle.media_type));
    }
    let envelope = &bundle.dsse_envelope;
    if envelope.payload_type != IN_TOTO {
        return Err(format!("the envelope holds `{}`, not {IN_TOTO}", envelope.payload_type));
    }
    let [EnvelopeSignature { sig: B64(signature) }] = &envelope.signatures[..] else {
        return Err(format!("the envelope has {} signatures, not one", envelope.signatures.len()));
    };
    let material = &bundle.verification_material;
    let leaf_der = &material.certificate.raw_bytes.0;
    let leaf = Cert::parse(leaf_der)?;
    leaf.signs_only(CODE_SIGNING)?;

    let signed = pae(&envelope.payload_type, &envelope.payload.0);
    let hash = leaf.key.own_hash();
    leaf.key.verify(hash, &signed, signature).map_err(|_| "the envelope's signature is not by the bundle's certificate".to_owned())?;

    // The times vouched for.
    let stamps = material.timestamp_verification_data.as_ref().map_or(&[][..], |data| &data.rfc3161_timestamps);
    if stamps.len() > MOST || material.tlog_entries.len() > MOST {
        return Err("the bundle carries more log entries or timestamps than any real one".into());
    }
    let mut times = Vec::new();
    let mut why = Vec::new();
    for stamp in stamps {
        match stamped_at(&stamp.signed_timestamp.0, signature, root) {
            Ok(at) => times.push(at),
            Err(err) => why.push(err),
        }
    }
    let entry = Entry { envelope: &envelope.payload.0, pae: &signed, signature, leaf: leaf_der };
    let mut logs = Vec::new();
    for tlog in &material.tlog_entries {
        match tlog.verify(&entry, root) {
            Ok((at, good)) => {
                logs.push(good);
                times.extend(at);
            }
            Err(err) => why.push(err),
        }
    }
    let why = |what: &str| if why.is_empty() { what.to_owned() } else { format!("{what} ({})", why.join("; ")) };
    if needs.tlog && logs.is_empty() {
        return Err(why("no transparency log this root names holds the signature"));
    }
    let Some(signed_at) = times.iter().copied().min() else {
        return Err(why("nothing this root names vouches for when it was signed"));
    };
    // A log that signs for no time of its own was good at the times others
    // vouch for, of which there is one now.
    if needs.tlog && !logs.iter().any(|good| times.iter().all(|&at| good.holds(at))) {
        return Err("the log's key was not good when it was signed".into());
    }

    // Who issued the certificate, good at every one of those times.
    let mut last = "the certificate was issued by no authority this root names".to_owned();
    for authority in root.certificate_authorities.iter() {
        let Ok(chain) = authority.chain() else { continue };
        // Any of the chain may have issued it: GitHub's own signs its releases
        // with a certificate of the second. All of them are the root's. Two
        // may be of one name, one authority's certificate signed by another.
        for from in (0..chain.len()).filter(|&at| chain[at].subject == leaf.issuer) {
            let chain = &chain[from..];
            match issued(&leaf, chain, authority, &times).and_then(|()| if needs.sct { transparent(&leaf, &chain[0], root) } else { Ok(()) }) {
                Ok(()) => {
                    let extensions = leaf.extensions.iter().map(|ext| (ext.id, ext.value.to_vec())).collect();
                    return Ok(Signed { signer: Signer { san: leaf.san()?, extensions }, signed_at, payload: bundle.dsse_envelope.payload.0 });
                }
                Err(err) => last = err,
            }
        }
    }
    Err(last)
}

/// The bytes a DSSE envelope's signature is over.
pub(crate) fn pae(payload_type: &str, payload: &[u8]) -> Vec<u8> {
    let mut out = format!("DSSEv1 {} {payload_type} {} ", payload_type.len(), payload.len()).into_bytes();
    out.extend_from_slice(payload);
    out
}

/// Whether `chain` issued `leaf`, everything in it good at each of `times`.
fn issued(leaf: &Cert<'_>, chain: &[Cert<'_>], authority: &Authority, times: &[u64]) -> Said<()> {
    leaf.issued_by(&chain[0])?;
    path(chain, CODE_SIGNING)?;
    for &at in times {
        if !leaf.good_at(at) {
            return Err(format!("the certificate was good from {} to {}, and it was signed at {at}", leaf.not_before, leaf.not_after));
        }
        if !authority.valid_for.holds(at) || !chain.iter().all(|cert| cert.good_at(at)) {
            return Err(format!("the authority that issued the certificate was not good at {at}"));
        }
    }
    Ok(())
}

/// Whether `chain`, the authorities above a certificate for `purpose`, may
/// have issued it (RFC 5280, 6.1): the one that did first, and last the one
/// the root trusts for itself, whose own limits are not asked. Each of the
/// others must be let sign certificates, have no more authorities below it
/// than it says, be for `purpose` where it says what for, and have no limit
/// this build does not read.
fn path(chain: &[Cert<'_>], purpose: ObjectIdentifier) -> Said<()> {
    const READ: [ObjectIdentifier; 3] = [KEY_USAGE, BASIC_CONSTRAINTS, EXTENDED_KEY_USAGE];
    let Some((_anchor, between)) = chain.split_last() else { return Ok(()) };
    let mut below = 0;
    for cert in between {
        // Limits on names bind whether or not they are marked critical.
        if let Some(ext) = cert.extensions.iter().find(|ext| ext.id == NAME_CONSTRAINTS || ext.critical && !READ.contains(&ext.id)) {
            return Err(format!("an authority's certificate has a limit this build does not read ({})", ext.id));
        }
        // `keyCertSign` is the sixth bit.
        if cert.usage()?.is_some_and(|bits| bits & 0x04 == 0) {
            return Err("an authority's certificate is not one for signing certificates".into());
        }
        if cert.constraints()?.and_then(|(_, most)| most).is_some_and(|most| below > most) {
            return Err("an authority's certificate has more authorities below it than it may".into());
        }
        let purposes = cert.purposes()?;
        if !purposes.is_empty() && !purposes.contains(&purpose) && !purposes.contains(&ANY_PURPOSE) {
            return Err("an authority's certificate is not one for issuing this".into());
        }
        // One issued by itself, as when it changes its key, is not counted.
        below += u64::from(cert.subject != cert.issuer);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Rekor
// ---------------------------------------------------------------------------

/// What a log's entry must be of.
struct Entry<'a> {
    envelope: &'a [u8],
    pae: &'a [u8],
    signature: &'a [u8],
    leaf: &'a [u8],
}

impl TlogEntry {
    /// The time the log signed for the entry, if it did, once the entry is
    /// of `entry` and in the log; and when the log's key is good, for the
    /// caller to hold to every time vouched for.
    fn verify(&self, entry: &Entry<'_>, root: &TrustedRoot) -> Said<(Option<u64>, Span)> {
        let log = root.tlogs.iter().find(|log| log.log_id == self.log_id).ok_or("the entry is of a log this root does not name")?;
        let key = Key::from_spki(&log.public_key.raw_bytes.0)?;
        entry.is_of(&self.canonicalized_body.0, &self.kind_version)?;

        let proof = self.inclusion_proof.as_ref().ok_or("the log's entry has no proof")?;
        let hashes = proof.hashes.iter().map(|hash| <[u8; 32]>::try_from(&hash.0[..]).map_err(|_| "the entry's proof is not of SHA-256 hashes".to_owned())).collect::<Said<Vec<_>>>()?;
        let leaf = Sha256::new().chain_update([0]).chain_update(&self.canonicalized_body.0).finalize().into();
        let top = merkle_root(leaf, proof.log_index, proof.tree_size, &hashes).ok_or("the entry's proof is not one of a tree of its size")?;
        if top[..] != proof.root_hash.0[..] {
            return Err("the entry's proof does not lead to the log's root".into());
        }
        proof.checkpoint.verify(&key, &self.log_id.key_id.0, proof.tree_size, &top)?;

        let at = match &self.inclusion_promise {
            Some(promise) => {
                let said = format!(
                    r#"{{"body":"{}","integratedTime":{},"logID":"{}","logIndex":{}}}"#,
                    STANDARD.encode(&self.canonicalized_body.0),
                    self.integrated_time,
                    crate::trust::hex(&self.log_id.key_id.0),
                    self.log_index
                );
                key.verify(key.own_hash(), said.as_bytes(), &promise.signed_entry_timestamp.0).map_err(|_| "the log did not sign for the time its entry says")?;
                Some(self.integrated_time)
            }
            // Its time alone, unsigned, is only said: never used.
            None => None,
        };
        let good = log.public_key.valid_for;
        if at.is_some_and(|at| !good.holds(at)) {
            return Err("the log's key was not good when it was signed".into());
        }
        Ok((at, good))
    }
}

impl Entry<'_> {
    /// Whether the log's `body` is of this envelope, signature and
    /// certificate: a `dsse` entry (Rekor v1 and v2), or Rekor v2's
    /// `hashedrekord`, of the bytes signed.
    fn is_of(&self, body: &[u8], said: &KindVersion) -> Said<()> {
        let other = || "the log's entry is of something else than this bundle".to_owned();
        let body: serde_json::Value = serde_json::from_slice(body).map_err(|err| format!("the log's entry is not JSON: {err}"))?;
        if body["kind"] != said.kind.as_str() || body["apiVersion"] != said.version.as_str() {
            return Err(other());
        }
        let bytes = |value: &serde_json::Value| value.as_str().and_then(|text| STANDARD.decode(text).ok()).ok_or_else(other);
        // A digest of `of`, by an algorithm as Sigstore's messages name them.
        let digests = |hash: &serde_json::Value, of: &[u8]| -> Said<bool> {
            let by = match hash["algorithm"].as_str() {
                Some("SHA2_256") => Hash::Sha256,
                Some("SHA2_384") => Hash::Sha384,
                Some("SHA2_512") => Hash::Sha512,
                _ => return Ok(false),
            };
            Ok(bytes(&hash["digest"])? == by.digest(of))
        };
        let signs = |sig: &serde_json::Value| -> Said<bool> { Ok(bytes(&sig["content"])? == self.signature && bytes(&sig["verifier"]["x509Certificate"]["rawBytes"])? == self.leaf) };
        let one = |sigs: &serde_json::Value| sigs.as_array().filter(|sigs| sigs.len() == 1).map(|sigs| sigs[0].clone()).ok_or_else(other);
        let is = match (said.kind.as_str(), said.version.as_str()) {
            ("dsse", "0.0.1") => {
                let spec = &body["spec"];
                let sig = one(&spec["signatures"])?;
                let pem = String::from_utf8(bytes(&sig["verifier"])?).map_err(|_| other())?;
                let hash = &spec["payloadHash"];
                hash["algorithm"] == "sha256" && hash["value"] == crate::trust::hex(&Sha256::digest(self.envelope)).as_str() && bytes(&sig["signature"])? == self.signature && certificate_of_pem(&pem).as_deref() == Some(self.leaf)
            }
            ("dsse", "0.0.2") => {
                let spec = &body["spec"]["dsseV002"];
                digests(&spec["payloadHash"], self.envelope)? && signs(&one(&spec["signatures"])?)?
            }
            ("hashedrekord", "0.0.2") => {
                let spec = &body["spec"]["hashedRekordV002"];
                digests(&spec["data"], self.pae)? && signs(&spec["signature"])?
            }
            (kind, version) => return Err(format!("the log's entry is a `{kind}` {version}, which this build does not read")),
        };
        if is {
            Ok(())
        } else {
            Err(other())
        }
    }
}

/// The one certificate of a PEM file.
fn certificate_of_pem(pem: &str) -> Option<Vec<u8>> {
    let body = pem.trim().strip_prefix("-----BEGIN CERTIFICATE-----")?.strip_suffix("-----END CERTIFICATE-----")?;
    STANDARD.decode(body.split_ascii_whitespace().collect::<String>()).ok()
}

/// The root hash of a tree of `size` leaves with `leaf` at `index`, along
/// `path` (RFC 9162, 2.1.3.2). None: no path of such a tree.
pub(crate) fn merkle_root(leaf: [u8; 32], index: u64, size: u64, path: &[[u8; 32]]) -> Option<[u8; 32]> {
    if index >= size {
        return None;
    }
    let node = |left: &[u8; 32], right: &[u8; 32]| -> [u8; 32] { Sha256::new().chain_update([1]).chain_update(left).chain_update(right).finalize().into() };
    let (mut at, mut last, mut hash) = (index, size - 1, leaf);
    for step in path {
        if last == 0 {
            return None;
        }
        if at & 1 == 1 || at == last {
            hash = node(step, &hash);
            while at & 1 == 0 && at != 0 {
                at >>= 1;
                last >>= 1;
            }
        } else {
            hash = node(&hash, step);
        }
        at >>= 1;
        last >>= 1;
    }
    (last == 0).then_some(hash)
}

impl Checkpoint {
    /// Whether the log of `key` signed for a tree of `size` leaves and this
    /// root hash: a signed note, its key named by the first four bytes of the
    /// log's id. Others may have signed it too.
    fn verify(&self, key: &Key, log_id: &[u8], size: u64, top: &[u8; 32]) -> Said<()> {
        let bad = || "the log's checkpoint does not read as one".to_owned();
        let (text, signatures) = self.envelope.split_once("\n\n").ok_or_else(bad)?;
        let mut lines = text.split('\n');
        let (origin, said_size, said_top) = (lines.next().ok_or_else(bad)?, lines.next().ok_or_else(bad)?, lines.next().ok_or_else(bad)?);
        if origin.is_empty() || said_size.parse() != Ok(size) || STANDARD.decode(said_top).ok().as_deref() != Some(&top[..]) {
            return Err("the log's checkpoint is of another tree than the entry's proof".into());
        }
        let signed = format!("{text}\n");
        let by_log = signatures.lines().filter_map(|line| line.strip_prefix("\u{2014} ")?.split_once(' ')).filter_map(|(_, sig)| STANDARD.decode(sig).ok()).any(|sig| {
            sig.split_at_checked(4).is_some_and(|(hint, sig)| Some(hint) == log_id.get(..4) && key.verify(key.own_hash(), signed.as_bytes(), sig).is_ok())
        });
        if by_log {
            Ok(())
        } else {
            Err("the log did not sign its checkpoint".into())
        }
    }
}

// ---------------------------------------------------------------------------
// RFC 3161 timestamps
// ---------------------------------------------------------------------------

/// When an authority `root` names timestamped `signature`, by its signed
/// answer (`TimeStampResp`).
fn stamped_at(response: &[u8], signature: &[u8], root: &TrustedRoot) -> Said<u64> {
    let stamp = Stamp::parse(response)?;
    if stamp.imprint != stamp.imprint_hash.digest(signature) {
        return Err("the timestamp is of another signature".into());
    }
    let mut last = "the timestamp is by no authority this root names".to_owned();
    for authority in root.timestamp_authorities.iter() {
        let Ok(chain) = authority.chain() else { continue };
        // The authority that signs is the root's own copy of it: one the
        // timestamp brings along is never looked at.
        if chain[0].key.verify(stamp.signature_hash, &stamp.signed_attributes, stamp.signature).is_err() {
            continue;
        }
        if let Err(err) = chain[0].signs_only(TIME_STAMPING).and_then(|()| path(&chain[1..], TIME_STAMPING)) {
            last = err;
        } else if !authority.valid_for.holds(stamp.at) || !chain.iter().all(|cert| cert.good_at(stamp.at)) {
            last = format!("the timestamp's authority was not good at {}", stamp.at);
        } else {
            return Ok(stamp.at);
        }
    }
    Err(last)
}

/// A timestamp read, its own digests checked, its signature not yet.
struct Stamp<'a> {
    imprint_hash: Hash,
    imprint: &'a [u8],
    at: u64,
    /// The attributes as they are signed: a DER `SET`.
    signed_attributes: Vec<u8>,
    signature_hash: Hash,
    signature: &'a [u8],
}

impl<'a> Stamp<'a> {
    fn parse(response: &'a [u8]) -> Said<Stamp<'a>> {
        Stamp::read(response).map_err(|err| format!("the timestamp does not read: {err}"))
    }

    fn read(response: &'a [u8]) -> Said<Stamp<'a>> {
        // TimeStampResp: a status, then the token (CMS SignedData).
        let mut response = Der::whole(response)?.sequence()?;
        let status = response.sequence()?.next()?;
        // Granted, or granted with changes.
        if status.tag != Tag::Integer || !matches!(status.value, [0] | [1]) {
            return Err("it was not granted".into());
        }
        let mut token = response.sequence()?;
        if token.oid()? != SIGNED_DATA {
            return Err("it is not signed data".into());
        }
        let mut data = token.context(0)?.sequence()?;
        data.expect(Tag::Integer)?;
        data.expect(Tag::Set)?;
        let mut content = data.sequence()?;
        if content.oid()? != TST_INFO {
            return Err("it holds no timestamp".into());
        }
        let info = content.context(0)?.expect(Tag::OctetString)?.value;
        // The certificates and revocations it may bring along.
        while data.peek_context()? {
            data.next()?;
        }
        let mut signers = Der::new(data.expect(Tag::Set)?.value)?;
        let mut signer = signers.sequence()?;
        if !signers.done() {
            return Err("it has more than one signer".into());
        }
        signer.expect(Tag::Integer)?;
        signer.next()?;
        let digest_hash = Hash::of(signer.sequence()?.oid()?)?;
        let attributes = signer.next()?;
        if !attributes.is_context(0) {
            return Err("its signer signed no attributes".into());
        }
        let signature_algorithm = signer.sequence()?.oid()?;
        let signature_hash = if signature_algorithm == EC_PUBLIC_KEY { digest_hash } else { Hash::of_signature(signature_algorithm)? };
        let signature = signer.expect(Tag::OctetString)?.value;

        let one = |id: ObjectIdentifier| -> Said<Tlv<'a>> {
            let mut found = None;
            let mut each = Der::new(attributes.value)?;
            while !each.done() {
                let mut attribute = each.sequence()?;
                if attribute.oid()? == id {
                    let mut values = Der::new(attribute.expect(Tag::Set)?.value)?;
                    let value = values.next()?;
                    if !values.done() || found.replace(value).is_some() {
                        return Err(format!("its attribute {id} is given twice"));
                    }
                }
            }
            found.ok_or_else(|| format!("it has no attribute {id}"))
        };
        if Der::whole(one(CONTENT_TYPE)?.whole)?.oid()? != TST_INFO || one(MESSAGE_DIGEST)?.value != digest_hash.digest(info) {
            return Err("its attributes are of another timestamp".into());
        }

        // TSTInfo: version, policy, what was stamped, serial, when.
        let mut info = Der::whole(info)?.sequence()?;
        info.expect(Tag::Integer)?;
        info.expect(Tag::ObjectIdentifier)?;
        let mut imprint = info.sequence()?;
        let imprint_hash = Hash::of(imprint.sequence()?.oid()?)?;
        let imprint = imprint.expect(Tag::OctetString)?.value;
        info.expect(Tag::Integer)?;
        let at = time(&info.expect(Tag::GeneralizedTime)?)?;
        Ok(Stamp { imprint_hash, imprint, at, signed_attributes: tlv(0x31, attributes.value), signature_hash, signature })
    }
}

// ---------------------------------------------------------------------------
// Certificate transparency
// ---------------------------------------------------------------------------

/// Whether a certificate log `root` names signed for `leaf`, issued by
/// `issuer` (RFC 6962: over the certificate as it was before the log's
/// answer was put in it).
fn transparent(leaf: &Cert<'_>, issuer: &Cert<'_>, root: &TrustedRoot) -> Said<()> {
    let bad = || "the certificate's log timestamps do not read".to_owned();
    let list = leaf.extension(SCT_LIST).ok_or("the certificate is in no certificate log")?;
    let list = AnyRef::from_der(list.value).map_err(|_| bad())?;
    let mut list = Tls(list.value());
    let mut list = Tls(list.vector(2).filter(|_| list.0.is_empty()).ok_or_else(bad)?);
    let before = leaf.without(SCT_LIST)?;
    let issuer = Sha256::digest(issuer.spki);
    while !list.0.is_empty() {
        let mut sct = Tls(list.vector(2).ok_or_else(bad)?);
        let read = (|| {
            let (version, id, at) = (sct.take(1)?, sct.take(32)?, sct.take(8)?);
            let (extensions, algorithm, signature) = (sct.vector(2)?, sct.take(2)?, sct.vector(2)?);
            (version == [0] && sct.0.is_empty()).then_some((id, at, extensions, algorithm, signature))
        })();
        let Some((id, at, extensions, algorithm, signature)) = read else { return Err(bad()) };
        let Some(log) = root.ctlogs.iter().find(|log| log.log_id.key_id.0 == id) else { continue };
        let millis = u64::from_be_bytes(at.try_into().map_err(|_| bad())?);
        // SHA-256 with ECDSA: what every such log signs with.
        if algorithm != [4, 3] || !log.public_key.valid_for.holds(millis / 1000) {
            continue;
        }
        let mut signed = vec![0, 0];
        signed.extend_from_slice(at);
        signed.extend_from_slice(&[0, 1]);
        signed.extend_from_slice(&issuer);
        signed.extend_from_slice(&(before.len() as u32).to_be_bytes()[1..]);
        signed.extend_from_slice(&before);
        signed.extend_from_slice(&(extensions.len() as u16).to_be_bytes());
        signed.extend_from_slice(extensions);
        if Key::from_spki(&log.public_key.raw_bytes.0).is_ok_and(|key| key.verify(Hash::Sha256, &signed, signature).is_ok()) {
            return Ok(());
        }
    }
    Err("the certificate is signed for by no certificate log this root names".into())
}

/// Bytes read as TLS writes them.
struct Tls<'a>(&'a [u8]);

impl<'a> Tls<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(n)?;
        self.0 = rest;
        Some(taken)
    }

    /// A vector, its length in the `width` bytes before it.
    fn vector(&mut self, width: usize) -> Option<&'a [u8]> {
        let length = self.take(width)?.iter().fold(0, |n, b| (n << 8) | usize::from(*b));
        self.take(length)
    }
}

// ---------------------------------------------------------------------------
// Certificates
// ---------------------------------------------------------------------------

struct Extension<'a> {
    id: ObjectIdentifier,
    critical: bool,
    value: &'a [u8],
    whole: &'a [u8],
}

/// An X.509 v3 certificate, read.
struct Cert<'a> {
    /// What its signature is over.
    tbs: &'a [u8],
    /// Everything of `tbs` before its extensions.
    head: &'a [u8],
    hash: Option<Hash>,
    signature: &'a [u8],
    issuer: &'a [u8],
    subject: &'a [u8],
    not_before: u64,
    not_after: u64,
    spki: &'a [u8],
    key: Key,
    extensions: Vec<Extension<'a>>,
}

impl<'a> Cert<'a> {
    fn parse(der: &'a [u8]) -> Said<Cert<'a>> {
        Cert::read(der).map_err(|err| format!("a certificate does not read: {err}"))
    }

    fn read(der: &'a [u8]) -> Said<Cert<'a>> {
        let mut cert = Der::whole(der)?.sequence()?;
        let tbs = cert.expect(Tag::Sequence)?;
        let algorithm = cert.expect(Tag::Sequence)?;
        let signature = cert.bits()?;
        cert.end()?;

        let mut fields = Der::new(tbs.value)?;
        if fields.context(0)?.expect(Tag::Integer)?.value != [2] {
            return Err("it is not a v3 one".into());
        }
        fields.expect(Tag::Integer)?;
        if fields.expect(Tag::Sequence)?.whole != algorithm.whole {
            return Err("it names two signature algorithms".into());
        }
        let issuer = fields.expect(Tag::Sequence)?.whole;
        let mut validity = fields.sequence()?;
        let (not_before, not_after) = (time(&validity.next()?)?, time(&validity.next()?)?);
        let subject = fields.expect(Tag::Sequence)?.whole;
        let spki = fields.expect(Tag::Sequence)?.whole;
        let mut extensions: Vec<Extension<'a>> = Vec::new();
        let mut head = tbs.value;
        while !fields.done() {
            let before = tbs.value.len() - fields.left();
            let field = fields.next()?;
            if !field.is_context(3) {
                continue;
            }
            head = &tbs.value[..before];
            let mut each = Der::whole(field.value)?.sequence()?;
            while !each.done() {
                let whole = each.expect(Tag::Sequence)?;
                let mut extension = Der::new(whole.value)?;
                let id = extension.oid()?;
                let mut value = extension.next()?;
                let critical = value.tag == Tag::Boolean;
                if critical {
                    if value.value != [0xff] {
                        return Err(format!("its extension {id} is not DER"));
                    }
                    value = extension.next()?;
                }
                extension.end()?;
                if value.tag != Tag::OctetString || extensions.iter().any(|ext| ext.id == id) {
                    return Err(format!("its extension {id} is malformed or there twice"));
                }
                extensions.push(Extension { id, critical, value: value.value, whole: whole.whole });
            }
            fields.end()?;
        }
        let algorithm = Der::new(algorithm.value)?.oid()?;
        let hash = if algorithm == ED25519 { None } else { Some(Hash::of_signature(algorithm)?) };
        Ok(Cert { tbs: tbs.whole, head, hash, signature, issuer, subject, not_before, not_after, spki, key: Key::from_spki(spki)?, extensions })
    }

    fn extension(&self, id: ObjectIdentifier) -> Option<&Extension<'a>> {
        self.extensions.iter().find(|ext| ext.id == id)
    }

    fn good_at(&self, at: u64) -> bool {
        self.not_before <= at && at <= self.not_after
    }

    fn issued_by(&self, issuer: &Cert<'_>) -> Said<()> {
        let hash = self.hash.unwrap_or(Hash::Sha512);
        if self.issuer != issuer.subject || !issuer.is_authority()? || matches!(issuer.key, Key::Ed25519(_)) != self.hash.is_none() {
            return Err("a certificate was not issued by the one above it".into());
        }
        issuer.key.verify(hash, self.tbs, self.signature).map_err(|_| "a certificate is not signed by the one above it".to_owned())
    }

    /// Whether its basic constraints say it issues certificates.
    fn is_authority(&self) -> Said<bool> {
        Ok(self.constraints()?.is_some_and(|(authority, _)| authority))
    }

    /// Its basic constraints: whether it issues certificates, and the most
    /// authorities there may be below it.
    fn constraints(&self) -> Said<Option<(bool, Option<u64>)>> {
        let Some(ext) = self.extension(BASIC_CONSTRAINTS) else { return Ok(None) };
        let bad = || "a certificate's basic constraints do not read".to_owned();
        let mut each = Der::whole(ext.value)?.sequence()?;
        let mut next = if each.done() { None } else { Some(each.next()?) };
        let mut authority = false;
        if let Some(said) = next.as_ref().filter(|said| said.tag == Tag::Boolean) {
            if said.value != [0xff] {
                return Err(bad());
            }
            authority = true;
            next = if each.done() { None } else { Some(each.next()?) };
        }
        let most = match next {
            None => None,
            // Not negative, and no longer than any there will be.
            Some(said) if said.tag == Tag::Integer && matches!(said.value, [0..=0x7f, ..]) && said.value.len() <= 8 => Some(said.value.iter().fold(0, |n, b| (n << 8) | u64::from(*b))),
            Some(_) => return Err(bad()),
        };
        each.end()?;
        Ok(Some((authority, most)))
    }

    /// The first eight bits of what its key may be used for, when it says.
    fn usage(&self) -> Said<Option<u8>> {
        let Some(usage) = self.extension(KEY_USAGE) else { return Ok(None) };
        match Der::whole(usage.value)?.expect(Tag::BitString)?.value {
            [_, bits, ..] => Ok(Some(*bits)),
            _ => Ok(Some(0)),
        }
    }

    /// What it says it is for: nothing said, none.
    fn purposes(&self) -> Said<Vec<ObjectIdentifier>> {
        let mut purposes = Vec::new();
        if let Some(ext) = self.extension(EXTENDED_KEY_USAGE) {
            let mut each = Der::whole(ext.value)?.sequence()?;
            while !each.done() {
                purposes.push(each.oid()?);
            }
        }
        Ok(purposes)
    }

    /// Refused unless it is for `purpose`, for signatures, no authority
    /// itself, and says nothing critical that is not read here.
    fn signs_only(&self, purpose: ObjectIdentifier) -> Said<()> {
        const READ: [ObjectIdentifier; 4] = [KEY_USAGE, SUBJECT_ALT_NAME, BASIC_CONSTRAINTS, EXTENDED_KEY_USAGE];
        if let Some(ext) = self.extensions.iter().find(|ext| ext.critical && !READ.contains(&ext.id)) {
            return Err(format!("the certificate has a critical extension this build does not read ({})", ext.id));
        }
        // `digitalSignature` is the first bit.
        let signs = self.usage()?.ok_or("the certificate does not say what its key is for")? & 0x80 != 0;
        if !signs || self.is_authority()? || self.purposes()? != [purpose] {
            return Err("the certificate is not one for signing this".into());
        }
        Ok(())
    }

    /// Its one subject alternative name, a URI.
    fn san(&self) -> Said<String> {
        let other = || "the certificate does not name one signer by a URI".to_owned();
        let mut names = Der::whole(self.extension(SUBJECT_ALT_NAME).ok_or_else(other)?.value)?.sequence()?;
        let name = names.next()?;
        if !names.done() || name.whole[0] != 0x86 {
            return Err(other());
        }
        String::from_utf8(name.value.to_vec()).map_err(|_| other())
    }

    /// What was signed for, without the extension `id`.
    fn without(&self, id: ObjectIdentifier) -> Said<Vec<u8>> {
        let kept: Vec<u8> = self.extensions.iter().filter(|ext| ext.id != id).flat_map(|ext| ext.whole.iter().copied()).collect();
        let mut fields = self.head.to_vec();
        fields.extend(tlv(0xa3, &tlv(0x30, &kept)));
        Ok(tlv(0x30, &fields))
    }
}

// ---------------------------------------------------------------------------
// Keys, digests, DER
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Hash {
    Sha256,
    Sha384,
    Sha512,
}

impl Hash {
    fn of(id: ObjectIdentifier) -> Said<Hash> {
        match id {
            SHA256 => Ok(Hash::Sha256),
            SHA384 => Ok(Hash::Sha384),
            SHA512 => Ok(Hash::Sha512),
            other => Err(format!("the digest {other} is not one this build takes")),
        }
    }

    fn of_signature(id: ObjectIdentifier) -> Said<Hash> {
        match id {
            ECDSA_SHA256 => Ok(Hash::Sha256),
            ECDSA_SHA384 => Ok(Hash::Sha384),
            ECDSA_SHA512 => Ok(Hash::Sha512),
            other => Err(format!("the signature algorithm {other} is not one this build takes")),
        }
    }

    fn digest(self, bytes: &[u8]) -> Vec<u8> {
        match self {
            Hash::Sha256 => Sha256::digest(bytes).to_vec(),
            Hash::Sha384 => Sha384::digest(bytes).to_vec(),
            Hash::Sha512 => Sha512::digest(bytes).to_vec(),
        }
    }
}

enum Key {
    P256(p256::ecdsa::VerifyingKey),
    P384(p384::ecdsa::VerifyingKey),
    Ed25519(ed25519_dalek::VerifyingKey),
}

impl Key {
    /// A public key as a certificate or a trusted root holds it.
    fn from_spki(spki: &[u8]) -> Said<Key> {
        let bad = || "a public key is not one of its kind".to_owned();
        let mut spki = Der::whole(spki)?.sequence()?;
        let mut algorithm = spki.sequence()?;
        let key = spki.bits()?;
        spki.end()?;
        match algorithm.oid()? {
            EC_PUBLIC_KEY => match algorithm.oid()? {
                P256 => p256::ecdsa::VerifyingKey::from_sec1_bytes(key).map(Key::P256).map_err(|_| bad()),
                P384 => p384::ecdsa::VerifyingKey::from_sec1_bytes(key).map(Key::P384).map_err(|_| bad()),
                curve => Err(format!("a public key is on the curve {curve}, which this build does not take")),
            },
            ED25519 => ed25519_dalek::VerifyingKey::try_from(key).map(Key::Ed25519).map_err(|_| bad()),
            other => Err(format!("a public key is a {other}, which this build does not take")),
        }
    }

    /// The digest a signer with this key signs, where nothing says which.
    fn own_hash(&self) -> Hash {
        match self {
            Key::P256(_) => Hash::Sha256,
            Key::P384(_) => Hash::Sha384,
            // Its own, inside.
            Key::Ed25519(_) => Hash::Sha512,
        }
    }

    fn verify(&self, hash: Hash, message: &[u8], signature: &[u8]) -> Result<(), ()> {
        use p256::ecdsa::signature::hazmat::PrehashVerifier;
        match self {
            Key::P256(key) => p256::ecdsa::Signature::from_der(signature).and_then(|sig| key.verify_prehash(&hash.digest(message), &sig)).map_err(drop),
            Key::P384(key) => p384::ecdsa::Signature::from_der(signature).and_then(|sig| key.verify_prehash(&hash.digest(message), &sig)).map_err(drop),
            Key::Ed25519(key) => ed25519_dalek::Signature::from_slice(signature).and_then(|sig| key.verify_strict(message, &sig)).map_err(drop),
        }
    }
}

/// One DER value: its tag, what it holds, and the whole of it.
#[derive(Clone, Copy)]
struct Tlv<'a> {
    tag: Tag,
    value: &'a [u8],
    whole: &'a [u8],
}

impl Tlv<'_> {
    /// Whether it is the constructed `[n]`.
    fn is_context(&self, n: u8) -> bool {
        self.whole[0] == 0xa0 | n
    }
}

/// DER read one value after another.
struct Der<'a>(SliceReader<'a>);

impl<'a> Der<'a> {
    fn new(bytes: &'a [u8]) -> Said<Der<'a>> {
        SliceReader::new(bytes).map(Der).map_err(|err| err.to_string())
    }

    /// `bytes`, which are one value and nothing after it.
    fn whole(bytes: &'a [u8]) -> Said<Der<'a>> {
        AnyRef::from_der(bytes).map_err(|err| err.to_string())?;
        Der::new(bytes)
    }

    fn done(&self) -> bool {
        self.0.is_finished()
    }

    fn end(&self) -> Said<()> {
        if self.done() {
            Ok(())
        } else {
            Err("more is there than there may be".into())
        }
    }

    fn left(&self) -> usize {
        u32::from(self.0.remaining_len()) as usize
    }

    fn next(&mut self) -> Said<Tlv<'a>> {
        let whole = self.0.tlv_bytes().map_err(|err| err.to_string())?;
        let any = AnyRef::from_der(whole).map_err(|err| err.to_string())?;
        Ok(Tlv { tag: any.tag(), value: any.value(), whole })
    }

    fn expect(&mut self, tag: Tag) -> Said<Tlv<'a>> {
        let next = self.next()?;
        if next.tag == tag {
            Ok(next)
        } else {
            Err(format!("a {} where a {tag} belongs", next.tag))
        }
    }

    fn sequence(&mut self) -> Said<Der<'a>> {
        Der::new(self.expect(Tag::Sequence)?.value)
    }

    fn oid(&mut self) -> Said<ObjectIdentifier> {
        ObjectIdentifier::from_der(self.next()?.whole).map_err(|err| err.to_string())
    }

    /// A `BIT STRING` of whole bytes.
    fn bits(&mut self) -> Said<&'a [u8]> {
        match self.expect(Tag::BitString)?.value.split_first() {
            Some((0, bits)) => Ok(bits),
            _ => Err("a bit string is not of whole bytes".into()),
        }
    }

    /// What the constructed `[n]` holds.
    fn context(&mut self, n: u8) -> Said<Der<'a>> {
        let next = self.next()?;
        if next.is_context(n) {
            Der::new(next.value)
        } else {
            Err(format!("a {} where a [{n}] belongs", next.tag))
        }
    }

    fn peek_context(&self) -> Said<bool> {
        Ok(!self.done() && self.0.peek_byte().is_some_and(|byte| byte & 0xc0 == 0x80))
    }
}

/// A DER value of `tag` holding `value`.
pub(crate) fn tlv(tag: u8, value: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    if value.len() < 0x80 {
        out.push(value.len() as u8);
    } else {
        let length = value.len().to_be_bytes();
        let length = &length[length.iter().position(|b| *b != 0).unwrap_or(0)..];
        out.push(0x80 | length.len() as u8);
        out.extend_from_slice(length);
    }
    out.extend_from_slice(value);
    out
}

/// A `UTCTime` or a `GeneralizedTime` in unix seconds, a fraction dropped.
fn time(at: &Tlv<'_>) -> Said<u64> {
    let bad = || "a time does not read".to_owned();
    let text = std::str::from_utf8(at.value).ok().and_then(|text| text.strip_suffix('Z')).ok_or_else(bad)?;
    let text = match at.tag {
        // Two digits of the year: 1950 to 2049.
        Tag::UtcTime => format!("{}{text}", if text < "50" { "20" } else { "19" }),
        Tag::GeneralizedTime => text.split_once('.').map_or(text, |(whole, _)| whole).to_owned(),
        _ => return Err(bad()),
    };
    if text.len() != 14 {
        return Err(bad());
    }
    seconds(&text).ok_or_else(bad)
}

/// `YYYYMMDDHHMMSS`, UTC, in unix seconds.
fn seconds(digits: &str) -> Option<u64> {
    if digits.len() != 14 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let two = |at: usize| digits[at..at + 2].parse::<u8>().ok();
    Some(DateTime::new(digits[..4].parse().ok()?, two(4)?, two(6)?, two(8)?, two(10)?, two(12)?).ok()?.unix_duration().as_secs())
}

// ---------------------------------------------------------------------------
// Sigstore's JSON
// ---------------------------------------------------------------------------

/// Bytes, written in base64.
#[derive(Clone, Debug, PartialEq, Eq)]
struct B64(Vec<u8>);

impl<'de> Deserialize<'de> for B64 {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<B64, D::Error> {
        let text = std::borrow::Cow::<'de, str>::deserialize(from)?;
        STANDARD.decode(text.as_bytes()).map(B64).map_err(serde::de::Error::custom)
    }
}

/// A whole number, as a string (protobuf's 64-bit ones) or as itself.
fn integer<'de, D: Deserializer<'de>>(from: D) -> Result<u64, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Either {
        Number(u64),
        Text(String),
    }
    match Either::deserialize(from)? {
        Either::Number(n) => Ok(n),
        Either::Text(text) => text.parse().map_err(serde::de::Error::custom),
    }
}

/// `2021-03-07T03:20:29Z`, a fraction dropped, in unix seconds.
fn rfc3339<'de, D: Deserializer<'de>>(from: D) -> Result<Option<u64>, D::Error> {
    let Some(text) = Option::<String>::deserialize(from)? else { return Ok(None) };
    let plain = text.strip_suffix('Z').map(|t| t.split_once('.').map_or(t, |(whole, _)| whole)).filter(|t| t.len() == 19);
    let marks = |t: &str| t.bytes().enumerate().all(|(i, b)| match i {
        4 | 7 => b == b'-',
        10 => b == b'T',
        13 | 16 => b == b':',
        _ => b.is_ascii_digit(),
    });
    let read = plain.filter(|t| marks(t)).and_then(|t| seconds(&t.chars().filter(char::is_ascii_digit).collect::<String>()));
    read.map(Some).ok_or_else(|| serde::de::Error::custom(format!("`{text}` is not a UTC time")))
}
