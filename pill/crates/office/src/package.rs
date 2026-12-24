//! The bounded ZIP / OPC package validator and classifier.
//!
//! [`OfficePackage::open`] checks the whole central directory before
//! decompressing anything (entry count, declared sizes, compression ratios,
//! compression methods, entry paths, duplicates), then decompresses each
//! entry with a hard cap (an entry that holds more than it declares is
//! refused), hashes every entry, and checks every XML part for document type
//! declarations, well-formedness, nesting depth and size. Only then are
//! parts handed to the inspectors and the patcher.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{Cursor, Read};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::{CompressionMethod, ZipArchive};

use crate::xml::{self, Document, Dtd, Element};
use crate::OfficeError;

/// Hard bounds on what a package may hold.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PackageLimits {
    pub max_entries: usize,
    pub max_total_uncompressed: u64,
    pub max_entry_uncompressed: u64,
    /// Highest uncompressed/compressed ratio allowed for an entry larger
    /// than `ratio_threshold_bytes`.
    pub max_compression_ratio: f64,
    /// Entries at or below this size are not ratio-checked: small, highly
    /// repetitive XML legitimately compresses very well, and a small entry
    /// cannot be a bomb on its own (the size caps still hold).
    pub ratio_threshold_bytes: u64,
    pub max_xml_depth: usize,
    /// Most elements, text nodes and attributes one parsed XML part may
    /// hold. This is what bounds memory when a part is inspected or
    /// patched: 2 million nodes is a sheet of about 300,000 typical cells.
    /// Larger parts are refused with `XmlTooLarge` by the inspectors and
    /// the patcher; the audit lists them in `oversized_xml_parts` and
    /// recommends the full editor.
    pub max_xml_nodes: usize,
    /// Most attributes on one XML element (namespace declarations
    /// included); more is refused with `XmlTooManyAttributes`.
    pub max_xml_attributes: usize,
}

impl PackageLimits {
    pub(crate) fn bounds(&self) -> xml::Bounds {
        xml::Bounds {
            depth: self.max_xml_depth,
            nodes: self.max_xml_nodes,
            attrs: self.max_xml_attributes,
        }
    }
}

impl Default for PackageLimits {
    fn default() -> Self {
        PackageLimits {
            max_entries: 4_096,
            max_total_uncompressed: 256 * 1024 * 1024,
            max_entry_uncompressed: 64 * 1024 * 1024,
            max_compression_ratio: 100.0,
            ratio_threshold_bytes: 1024 * 1024,
            max_xml_depth: 128,
            max_xml_nodes: 2_000_000,
            max_xml_attributes: 1_024,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OfficeKind {
    Xlsx,
    /// A binary workbook (`.xlsb`): recognized, never inspected or patched.
    Xlsb,
    Docx,
    Pptx,
    Unknown,
}

/// The outer container: a ZIP (OPC) package, or an OLE compound file (an
/// encrypted OOXML package, or a legacy binary document).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Container {
    Zip,
    Cfb,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComplexFeature {
    PivotTable,
    ExternalConnection,
    Chart,
    Drawing,
    ConditionalFormatting,
    TrackedChanges,
    Comments,
    CustomXml,
    EmbeddedOle,
    SmartArt,
    /// Alternative-format content (`w:altChunk`: merged HTML, XHTML, RTF,
    /// text or another document) that Word converts on open. Its content is
    /// opaque to the inspectors and the diff, so it needs the full editor.
    AltChunk,
}

/// Which editing tier is safe for a package.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecommendedTier {
    /// Plain workbook, document or deck: fast semantic patching is safe.
    InstantSafe,
    /// Pivots, charts, tracked changes, macros, SmartArt or embedded
    /// objects: open in the full-fidelity editor.
    CollaboraPreferred,
    /// Encrypted, signed, or not a recognized OOXML package: inspect only.
    ReadOnlyInspect,
}

/// A relationship that points outside the package (a linked image or
/// template, an external workbook, a hyperlink): what fetches content from
/// elsewhere when the document is opened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalRelationship {
    /// The part that holds the relationship (`""` for the package's own).
    pub source_part: String,
    pub rel_id: String,
    pub rel_type: String,
    pub target: String,
}

/// Most external relationships listed in an audit.
pub const MAX_EXTERNAL_RELATIONSHIPS: usize = 1_000;

/// What a package is and how it may be handled.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PackageAudit {
    pub kind: OfficeKind,
    pub container: Container,
    /// Content type of the main part (`…spreadsheetml.sheet.main+xml`).
    pub content_type: Option<String>,
    pub main_part: Option<String>,
    pub is_encrypted: bool,
    pub has_macros: bool,
    pub has_digital_signatures: bool,
    pub complex_features: Vec<ComplexFeature>,
    pub recommended_tier: RecommendedTier,
    /// Relationships with `TargetMode="External"` (at most
    /// [`MAX_EXTERNAL_RELATIONSHIPS`]; `external_relationships_truncated`
    /// says when there were more).
    #[serde(default)]
    pub external_relationships: Vec<ExternalRelationship>,
    #[serde(default)]
    pub external_relationships_truncated: bool,
    /// Parts declared SVG, XHTML or HTML only by content type (an image, an
    /// alternative-format chunk) that name an external DTD
    /// (`SYSTEM`/`PUBLIC`). They are never parsed here (XML parsing
    /// refuses them) and are kept byte for byte by the patcher.
    #[serde(default)]
    pub external_dtd_parts: Vec<String>,
    /// Parts declared SVG or XHTML only by content type whose DTD has an
    /// internal subset of plain literal entities only, as Adobe
    /// Illustrator's "Save As SVG" writes: no external or parameter
    /// entities, no nested references, at most 32 entities of at most 256
    /// characters and at most 64 references to them. The DOCTYPE may still
    /// name an external DTD (`PUBLIC`/`SYSTEM`), which a DTD-loading parser
    /// fetches, so this list is no safer than `external_dtd_parts`: treat
    /// both alike through [`PackageAudit::dtd_parts`]. Never parsed here
    /// and kept byte for byte.
    #[serde(default)]
    pub internal_dtd_parts: Vec<String>,
    /// XML parts with more than `max_xml_nodes` nodes. Those this crate
    /// reads cannot be inspected or patched here, so the tier is at most
    /// `CollaboraPreferred`; parts it never reads (SVG, XHTML or HTML
    /// media and `customXml/` data) are listed without lowering the tier.
    #[serde(default)]
    pub oversized_xml_parts: Vec<String>,
    pub entry_count: usize,
    pub total_uncompressed: u64,
    /// SHA-256 (hex) of every entry's uncompressed bytes, by entry name.
    /// Directory entries hash as empty; ZIP-encrypted entries hash their raw
    /// stored bytes.
    pub entry_hashes: BTreeMap<String, String>,
}

impl PackageAudit {
    /// Encrypted or digitally signed: must never be rewritten.
    pub fn is_protected(&self) -> bool {
        self.is_encrypted || self.has_digital_signatures
    }

    /// Every part that carries a DTD this crate let through unparsed
    /// (`external_dtd_parts` then `internal_dtd_parts`). A caller should
    /// show a non-empty list as a warning, and must never hand these parts
    /// (or the package, to a tool that would parse them) to an XML parser
    /// that loads external DTDs or expands entities.
    pub fn dtd_parts(&self) -> impl Iterator<Item = &str> {
        self.external_dtd_parts
            .iter()
            .chain(&self.internal_dtd_parts)
            .map(String::as_str)
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Entry {
    pub name: String,
    pub data: Vec<u8>,
    pub is_dir: bool,
    pub encrypted: bool,
}

/// A validated package, held in memory.
#[derive(Debug, Clone)]
pub struct OfficePackage {
    pub audit: PackageAudit,
    pub(crate) entries: Vec<Entry>,
    index: HashMap<String, usize>,
    pub(crate) limits: PackageLimits,
    content_types: ContentTypes,
}

const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

fn is_cfb(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && bytes[..8] == CFB_MAGIC
}

/// Whether an OLE compound file holds an `EncryptedPackage` stream (an
/// encrypted OOXML document) rather than a legacy binary document.
fn cfb_has_encrypted_package(bytes: &[u8]) -> bool {
    let needle: Vec<u8> = "EncryptedPackage"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    bytes.windows(needle.len()).any(|w| w == needle.as_slice())
}

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    let mut s = String::with_capacity(64);
    for b in digest {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// Audit a package with the default limits.
pub fn audit_package(bytes: &[u8]) -> Result<PackageAudit, OfficeError> {
    audit_package_with_limits(bytes, &PackageLimits::default())
}

/// Audit a package. An OLE compound file (encrypted OOXML, or a legacy
/// binary document) is reported, not refused; a ZIP that breaks a limit is
/// refused.
pub fn audit_package_with_limits(
    bytes: &[u8],
    limits: &PackageLimits,
) -> Result<PackageAudit, OfficeError> {
    if is_cfb(bytes) {
        return Ok(PackageAudit {
            kind: OfficeKind::Unknown,
            container: Container::Cfb,
            content_type: None,
            main_part: None,
            is_encrypted: cfb_has_encrypted_package(bytes),
            has_macros: false,
            has_digital_signatures: false,
            complex_features: Vec::new(),
            recommended_tier: RecommendedTier::ReadOnlyInspect,
            external_relationships: Vec::new(),
            external_relationships_truncated: false,
            external_dtd_parts: Vec::new(),
            internal_dtd_parts: Vec::new(),
            oversized_xml_parts: Vec::new(),
            entry_count: 0,
            total_uncompressed: 0,
            entry_hashes: BTreeMap::new(),
        });
    }
    OfficePackage::open(bytes, limits).map(|p| p.audit)
}

/// Check an entry name: relative, forward slashes, no `.`/`..`/empty
/// segments, no drive letters, no NULs.
pub(crate) fn check_entry_path(name: &str) -> Result<(), OfficeError> {
    let unsafe_path = || OfficeError::UnsafePath(name.to_string());
    if name.is_empty() || name.contains('\\') || name.contains('\0') || name.starts_with('/') {
        return Err(unsafe_path());
    }
    let b = name.as_bytes();
    if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
        return Err(unsafe_path());
    }
    let trimmed = name.strip_suffix('/').unwrap_or(name);
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(unsafe_path());
        }
    }
    Ok(())
}

impl OfficePackage {
    /// Validate and load a package with the default limits.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, OfficeError> {
        Self::open(bytes, &PackageLimits::default())
    }

    /// Validate and load a package.
    pub fn open(bytes: &[u8], limits: &PackageLimits) -> Result<Self, OfficeError> {
        if is_cfb(bytes) {
            return Err(if cfb_has_encrypted_package(bytes) {
                OfficeError::Encrypted
            } else {
                OfficeError::UnsupportedPackage("legacy binary (OLE) document".into())
            });
        }
        let mut archive = ZipArchive::new(Cursor::new(bytes))?;
        if archive.offset() > 0 {
            return Err(OfficeError::PrependedData {
                offset: archive.offset(),
            });
        }
        if archive.has_duplicate_names() {
            return Err(OfficeError::DuplicateEntry(
                "(same name twice in the central directory)".into(),
            ));
        }
        let count = archive.len();
        if count > limits.max_entries {
            return Err(OfficeError::TooManyEntries {
                count,
                limit: limits.max_entries,
            });
        }
        // Every byte of the archive belongs to at most one entry, and every
        // local header matches its central directory record: no entry can
        // be copied out at a multiple of the archive's size.
        if archive.has_overlapping_entries()? {
            return Err(OfficeError::OverlappingEntries);
        }
        archive
            .validate_header_consistency()
            .map_err(|e| OfficeError::InconsistentHeaders(e.to_string()))?;

        // Pass 1: the central directory alone, nothing decompressed.
        struct Meta {
            name: String,
            size: u64,
            is_dir: bool,
            encrypted: bool,
        }
        let mut metas = Vec::with_capacity(count);
        let mut seen = BTreeSet::new();
        let mut declared_total: u64 = 0;
        let mut compressed_total: u64 = 0;
        for i in 0..count {
            let f = archive.by_index_raw(i)?;
            let name = f.name()?.into_owned();
            check_entry_path(&name)?;
            let key = name.trim_end_matches('/').to_ascii_lowercase();
            if !seen.insert(key) {
                return Err(OfficeError::DuplicateEntry(name));
            }
            let is_dir = f.is_dir();
            let size = f.size();
            let compressed = f.compressed_size();
            compressed_total = compressed_total.saturating_add(compressed);
            if compressed_total > bytes.len() as u64 {
                return Err(OfficeError::OverlappingEntries);
            }
            if size > limits.max_entry_uncompressed {
                return Err(OfficeError::EntryTooLarge {
                    entry: name,
                    size,
                    limit: limits.max_entry_uncompressed,
                });
            }
            declared_total = declared_total.saturating_add(size);
            if declared_total > limits.max_total_uncompressed {
                return Err(OfficeError::TotalTooLarge {
                    limit: limits.max_total_uncompressed,
                });
            }
            if size > 0 && compressed == 0 {
                return Err(OfficeError::CompressionRatio {
                    entry: name,
                    ratio: f64::INFINITY,
                    limit: limits.max_compression_ratio,
                });
            }
            if size > limits.ratio_threshold_bytes {
                let ratio = size as f64 / compressed as f64;
                if ratio > limits.max_compression_ratio {
                    return Err(OfficeError::CompressionRatio {
                        entry: name,
                        ratio,
                        limit: limits.max_compression_ratio,
                    });
                }
            }
            let method = f.compression();
            if !is_dir
                && method != CompressionMethod::Stored
                && method != CompressionMethod::Deflated
            {
                return Err(OfficeError::UnsupportedCompression {
                    entry: name,
                    method: format!("{method:?}"),
                });
            }
            metas.push(Meta {
                name,
                size,
                is_dir,
                encrypted: f.encrypted(),
            });
        }

        // Many small entries each under the per-entry ratio threshold can
        // still add up to a bomb: bound the package as a whole too.
        if declared_total > limits.ratio_threshold_bytes {
            let ratio = declared_total as f64 / bytes.len().max(1) as f64;
            if ratio > limits.max_compression_ratio {
                return Err(OfficeError::CompressionRatio {
                    entry: "(whole package)".into(),
                    ratio,
                    limit: limits.max_compression_ratio,
                });
            }
        }

        // Pass 2: decompress with hard caps, hash.
        let mut entries = Vec::with_capacity(count);
        let mut total: u64 = 0;
        for (i, m) in metas.into_iter().enumerate() {
            let data = if m.is_dir {
                Vec::new()
            } else if m.encrypted {
                let f = archive.by_index_raw(i)?;
                read_capped(f, &m.name, limits.max_entry_uncompressed)?
            } else {
                let f = archive.by_index(i)?;
                let cap = m.size.min(limits.max_entry_uncompressed);
                let data = read_capped(f, &m.name, cap)?;
                if data.len() as u64 != m.size {
                    return Err(OfficeError::SizeMismatch {
                        entry: m.name,
                        declared: m.size,
                    });
                }
                data
            };
            total = total.saturating_add(data.len() as u64);
            if total > limits.max_total_uncompressed {
                return Err(OfficeError::TotalTooLarge {
                    limit: limits.max_total_uncompressed,
                });
            }
            entries.push(Entry {
                name: m.name,
                data,
                is_dir: m.is_dir,
                encrypted: m.encrypted,
            });
        }

        // XML safety. The content types come first; then every part that is
        // XML by name, or by declared content type with bytes that look like
        // markup, must be well-formed, free of DTDs, and bounded (UTF-8 or
        // UTF-16). VML (often not well-formed) may hold no DTD either. Only
        // a part declared SVG, XHTML or HTML may carry a bare
        // `<!DOCTYPE name>`; the package's own relationships and content
        // types never may. Unlabeled or mislabeled markup may hold no DTD
        // but a bare one. The exceptions: a part declared SVG, XHTML or HTML
        // only by its content type (an image, an altChunk) that names an
        // external DTD, as stock SVG 1.1 and HTML 4 files do, is listed in
        // `external_dtd_parts`, and one declared SVG or XHTML whose internal
        // subset holds only plain literal entities (Illustrator) is listed
        // in `internal_dtd_parts`, rather than refused; nothing here ever
        // parses either. Parts declared XML in an encoding other than UTF-8
        // or UTF-16 are refused.
        let ct_entry = entries
            .iter()
            .find(|e| e.name.eq_ignore_ascii_case("[Content_Types].xml") && !e.is_dir);
        let content_types = match ct_entry {
            Some(e) if !e.encrypted => {
                xml::check(&e.name, &e.data, limits.bounds(), false)?;
                ContentTypes::parse(&e.data, limits.bounds())?
            }
            _ => ContentTypes::default(),
        };
        let mut external_dtd_parts = Vec::new();
        let mut internal_dtd_parts = Vec::new();
        let mut oversized_xml_parts = Vec::new();
        for e in &entries {
            if e.is_dir || e.encrypted {
                continue;
            }
            let kind = content_types.xml_kind(&e.name);
            // Declared SVG, XHTML or HTML: may carry a bare DOCTYPE and
            // declare a single-byte ASCII superset encoding.
            let web_media = content_types.declares_web_media(&e.name) && !xml::is_opc_part(&e.name);
            // A part declared XML (by name or content type) in an encoding
            // nothing here reads (UCS-4, EBCDIC) is not "not markup": it is
            // refused. Unlabeled binaries may start with the same bytes.
            if kind != XmlKind::Other && xml::has_foreign_xml_signature(&e.data) {
                return Err(OfficeError::MalformedXml {
                    part: e.name.clone(),
                    reason: "encoded in neither UTF-8 nor UTF-16".into(),
                });
            }
            // A declared encoding other than UTF-8 or UTF-16 (UTF-7 can
            // spell `<` as `+ADw-`) would hide a DTD from the scan below,
            // in parts parsed here or not.
            if xml::looks_like_markup(&e.data) {
                xml::check_leading_declaration(&e.name, &e.data, web_media)?;
            }
            let strict = match kind {
                XmlKind::Xml => true,
                XmlKind::Markup => {
                    let worst_ok = if web_media { Dtd::Bare } else { Dtd::None };
                    if xml::scan_dtd(&e.data) > worst_ok {
                        return Err(OfficeError::XmlDtd(e.name.clone()));
                    }
                    false
                }
                // Bytes that are not markup are not held to markup rules,
                // whatever their content type says (a merged document stored
                // as a raw ZIP altChunk under `…document.main+xml`).
                _ if !xml::looks_like_markup(&e.data) => false,
                // Any other XML content type (OOXML parts on a name without
                // `.xml` included): as strict as XML by name.
                XmlKind::XmlContentType => true,
                XmlKind::XmlMedia | XmlKind::Html => match xml::scan_dtd(&e.data) {
                    Dtd::Unsafe => return Err(OfficeError::XmlDtd(e.name.clone())),
                    // Literal entity subsets are an SVG (Illustrator) and
                    // XHTML thing; HTML has no use for one.
                    Dtd::Internal if kind == XmlKind::XmlMedia => {
                        internal_dtd_parts.push(e.name.clone());
                        false
                    }
                    Dtd::Internal => return Err(OfficeError::XmlDtd(e.name.clone())),
                    Dtd::External => {
                        external_dtd_parts.push(e.name.clone());
                        false
                    }
                    Dtd::None | Dtd::Bare => kind == XmlKind::XmlMedia,
                },
                // Unlabeled or mislabeled markup: nothing but a bare DOCTYPE.
                XmlKind::Other => {
                    if xml::has_dtd(&e.data) {
                        return Err(OfficeError::XmlDtd(e.name.clone()));
                    }
                    false
                }
            };
            if strict {
                let nodes = xml::check(&e.name, &e.data, limits.bounds(), web_media)?;
                if nodes > limits.max_xml_nodes {
                    oversized_xml_parts.push(e.name.clone());
                }
            }
        }

        let index = entries
            .iter()
            .enumerate()
            .map(|(i, e)| (e.name.trim_end_matches('/').to_ascii_lowercase(), i))
            .collect();
        let mut pkg = OfficePackage {
            audit: PackageAudit {
                kind: OfficeKind::Unknown,
                container: Container::Zip,
                content_type: None,
                main_part: None,
                is_encrypted: false,
                has_macros: false,
                has_digital_signatures: false,
                complex_features: Vec::new(),
                recommended_tier: RecommendedTier::ReadOnlyInspect,
                external_relationships: Vec::new(),
                external_relationships_truncated: false,
                external_dtd_parts,
                internal_dtd_parts,
                oversized_xml_parts,
                entry_count: count,
                total_uncompressed: total,
                entry_hashes: BTreeMap::new(),
            },
            entries,
            index,
            limits: limits.clone(),
            content_types,
        };
        pkg.classify()?;
        Ok(pkg)
    }

    fn classify(&mut self) -> Result<(), OfficeError> {
        let mut hashes = BTreeMap::new();
        for e in &self.entries {
            hashes.insert(e.name.clone(), sha256_hex(&e.data));
        }
        self.audit.entry_hashes = hashes;
        self.audit.is_encrypted = self.entries.iter().any(|e| e.encrypted);

        // Streamed, so an oversized package relationships part still names
        // the main part.
        let rels = self.scan_relationships()?;
        let main = rels
            .main_target
            .as_deref()
            .and_then(|m| self.canonical_name(m));
        let content_type = main.as_deref().and_then(|m| self.content_types.for_part(m));
        let kind = match content_type.as_deref() {
            Some(ct) if ct.contains("sheet.binary") => OfficeKind::Xlsb,
            Some(ct)
                if ct.contains("spreadsheetml") || ct.starts_with("application/vnd.ms-excel.") =>
            {
                OfficeKind::Xlsx
            }
            Some(ct)
                if ct.contains("wordprocessingml")
                    || ct.starts_with("application/vnd.ms-word.") =>
            {
                OfficeKind::Docx
            }
            Some(ct)
                if ct.contains("presentationml")
                    || ct.starts_with("application/vnd.ms-powerpoint.") =>
            {
                OfficeKind::Pptx
            }
            _ => OfficeKind::Unknown,
        };

        let names: Vec<String> = self
            .entries
            .iter()
            .map(|e| e.name.to_ascii_lowercase())
            .collect();
        // Every binary workbook's content type says "macroEnabled"; only a
        // VBA project makes one actually carry macros.
        let has_macros = (kind != OfficeKind::Xlsb
            && content_type
                .as_deref()
                .is_some_and(|ct| ct.to_ascii_lowercase().contains("macroenabled")))
            || names.iter().any(|n| {
                n.ends_with("vbaproject.bin")
                    || n.ends_with("vbadata.xml")
                    || n.starts_with("xl/macrosheets/")
                    || n.starts_with("xl/internationalmacrosheets/")
                    || n.starts_with("xl/dialogsheets/")
            })
            || self.entries.iter().any(|e| {
                !e.is_dir
                    && self.content_types.for_part(&e.name).is_some_and(|ct| {
                        ct.eq_ignore_ascii_case("application/vnd.ms-office.vbaProject")
                    })
            });
        let has_signatures = rels.signature
            || names
                .iter()
                .any(|n| n.starts_with("_xmlsignatures/") || n.contains("/_xmlsignatures/"));

        let mut features = BTreeSet::new();
        if rels.alt_chunk {
            features.insert(ComplexFeature::AltChunk);
        }
        for (n, e) in names.iter().zip(&self.entries) {
            let file = n.rsplit('/').next().unwrap_or(n);
            if n.contains("/pivottables/") || n.contains("/pivotcache/") {
                features.insert(ComplexFeature::PivotTable);
            }
            if n == "xl/connections.xml"
                || n.contains("/externallinks/")
                || n.contains("/querytables/")
            {
                features.insert(ComplexFeature::ExternalConnection);
            }
            if n.contains("/charts/") && !e.is_dir {
                features.insert(ComplexFeature::Chart);
            }
            if n.starts_with("xl/drawings/") && !e.is_dir {
                features.insert(ComplexFeature::Drawing);
            }
            if !e.is_dir
                && ((file.starts_with("comments") && file.ends_with(".xml"))
                    || n.contains("/comments/")
                    || n.contains("threadedcomments"))
            {
                features.insert(ComplexFeature::Comments);
            }
            if n.starts_with("customxml/") && !e.is_dir {
                features.insert(ComplexFeature::CustomXml);
            }
            if (n.contains("/embeddings/")
                && (file.contains("oleobject") || file.ends_with(".bin")))
                || n.contains("/activex/")
            {
                features.insert(ComplexFeature::EmbeddedOle);
            }
            if n.contains("/diagrams/") && !e.is_dir {
                features.insert(ComplexFeature::SmartArt);
            }
            if n.starts_with("xl/revisions/") && !e.is_dir {
                features.insert(ComplexFeature::TrackedChanges);
            }
            if e.encrypted || e.is_dir {
                continue;
            }
            if n.starts_with("xl/worksheets/")
                && n.ends_with(".xml")
                && contains_element(&e.data, "conditionalFormatting")
            {
                features.insert(ComplexFeature::ConditionalFormatting);
            }
            if kind == OfficeKind::Docx
                && n.starts_with("word/")
                && n.ends_with(".xml")
                && ["ins", "del", "moveFrom", "moveTo"]
                    .iter()
                    .any(|t| contains_element(&e.data, t))
            {
                features.insert(ComplexFeature::TrackedChanges);
            }
            if kind == OfficeKind::Docx
                && n.starts_with("word/")
                && n.ends_with(".xml")
                && contains_element(&e.data, "altChunk")
            {
                features.insert(ComplexFeature::AltChunk);
            }
        }

        let complex: Vec<ComplexFeature> = features.into_iter().collect();
        let heavy = complex.iter().any(|f| {
            matches!(
                f,
                ComplexFeature::PivotTable
                    | ComplexFeature::ExternalConnection
                    | ComplexFeature::Chart
                    | ComplexFeature::TrackedChanges
                    | ComplexFeature::SmartArt
                    | ComplexFeature::EmbeddedOle
                    | ComplexFeature::AltChunk
            )
        });
        // Only parts this crate reads make the package too large for it.
        let oversized_read = self
            .audit
            .oversized_xml_parts
            .iter()
            .any(|p| self.may_be_read(p));
        let tier = if self.audit.is_encrypted || has_signatures || kind == OfficeKind::Unknown {
            RecommendedTier::ReadOnlyInspect
        } else if has_macros || heavy || kind == OfficeKind::Xlsb || oversized_read {
            RecommendedTier::CollaboraPreferred
        } else {
            RecommendedTier::InstantSafe
        };

        self.audit.kind = kind;
        self.audit.content_type = content_type;
        self.audit.main_part = main;
        self.audit.has_macros = has_macros;
        self.audit.has_digital_signatures = has_signatures;
        self.audit.complex_features = complex;
        self.audit.recommended_tier = tier;
        self.audit.external_relationships = rels.external;
        self.audit.external_relationships_truncated = rels.external_truncated;
        Ok(())
    }

    /// Whether the inspectors or the patcher may parse a part. They never
    /// read SVG, XHTML or HTML media (images, altChunks) or custom XML
    /// data; every other part is assumed read. A part named `.xml` or
    /// `.rels` counts as read whatever its declared content type, so
    /// relabelling a sheet as an image does not hide its size. A part the
    /// inspectors reach through a relationship but stored without `.xml`
    /// and relabelled as media (or put under `customXml/`) can still hide
    /// its size from the tier; that fails closed, as `XmlTooLarge` when it
    /// is inspected or patched.
    fn may_be_read(&self, part: &str) -> bool {
        let media = matches!(
            self.content_types.xml_kind(part),
            XmlKind::XmlMedia | XmlKind::Html
        );
        !(media || part.to_ascii_lowercase().starts_with("customxml/"))
    }

    /// External relationships across every `.rels` part, whether any
    /// relationship is a digital signature origin, whether any points at an
    /// altChunk, and the package's main part (its first internal
    /// `officeDocument` relationship). Each part is streamed rather than parsed, so a
    /// relationships part over the node budget (listed in
    /// `oversized_xml_parts`) is still scanned in full.
    fn scan_relationships(&self) -> Result<RelationshipScan, OfficeError> {
        let mut scan = RelationshipScan::default();
        for e in &self.entries {
            if e.is_dir || e.encrypted || !e.name.to_ascii_lowercase().ends_with(".rels") {
                continue;
            }
            let is_root = e.name.eq_ignore_ascii_case("_rels/.rels");
            let source = if is_root {
                String::new()
            } else {
                source_of_rels(&e.name)
            };
            xml::for_each_root_child(&e.name, &e.data, self.limits.bounds(), |el| {
                if el.local_name() != "Relationship" {
                    return;
                }
                let Some(r) = relationship_of(el, &source) else {
                    return;
                };
                if r.rel_type.ends_with("/digital-signature/origin") {
                    scan.signature = true;
                }
                if is_root
                    && scan.main_target.is_none()
                    && !r.external
                    && r.rel_type.ends_with("/officeDocument")
                {
                    scan.main_target = Some(r.target.clone());
                }
                if !r.external && r.rel_type.to_ascii_lowercase().ends_with("/afchunk") {
                    scan.alt_chunk = true;
                }
                if r.external {
                    if scan.external.len() < MAX_EXTERNAL_RELATIONSHIPS {
                        scan.external.push(ExternalRelationship {
                            source_part: source.clone(),
                            rel_id: r.id,
                            rel_type: r.rel_type,
                            target: r.target,
                        });
                    } else {
                        scan.external_truncated = true;
                    }
                }
            })?;
        }
        Ok(scan)
    }

    /// Entry names, in archive order.
    pub fn part_names(&self) -> impl Iterator<Item = &str> {
        self.entries.iter().map(|e| e.name.as_str())
    }

    /// A part's bytes, looked up case-insensitively (OPC part names are).
    pub fn part(&self, name: &str) -> Option<&[u8]> {
        let name = name.trim_start_matches('/');
        self.index
            .get(&name.to_ascii_lowercase())
            .map(|&i| &self.entries[i])
            .filter(|e| !e.is_dir && !e.encrypted)
            .map(|e| e.data.as_slice())
    }

    /// The name of a part as stored in the archive.
    pub fn canonical_name(&self, name: &str) -> Option<String> {
        let name = name.trim_start_matches('/');
        self.index
            .get(&name.to_ascii_lowercase())
            .map(|&i| self.entries[i].name.clone())
    }

    pub(crate) fn xml(&self, name: &str) -> Result<Document, OfficeError> {
        let bytes = self
            .part(name)
            .ok_or_else(|| OfficeError::MissingPart(name.to_string()))?;
        xml::parse(name, bytes, self.limits.bounds())
    }

    pub(crate) fn xml_opt(&self, name: &str) -> Result<Option<Document>, OfficeError> {
        match self.part(name) {
            Some(bytes) => xml::parse(name, bytes, self.limits.bounds()).map(Some),
            None => Ok(None),
        }
    }

    /// Relationships of a part (`""` for the package's own).
    pub(crate) fn rels_for(&self, part: &str) -> Result<Vec<Relationship>, OfficeError> {
        let rels_name = rels_part_name(part);
        match self.xml_opt(&rels_name)? {
            Some(doc) => Ok(parse_rels(&doc, part)),
            None => Ok(Vec::new()),
        }
    }

    /// A part's content type, from `[Content_Types].xml`.
    pub fn content_type_of(&self, part: &str) -> Option<String> {
        self.content_types.for_part(part)
    }

    /// Replace a part's bytes in this in-memory package (used by the
    /// patcher on its working copy). Returns false when there is no such
    /// part.
    pub(crate) fn set_part_data(&mut self, name: &str, data: Vec<u8>) -> Result<bool, OfficeError> {
        let key = name.trim_start_matches('/').to_ascii_lowercase();
        let Some(&i) = self.index.get(&key) else {
            return Ok(false);
        };
        self.entries[i].data = data;
        if key == "[content_types].xml" {
            self.content_types = ContentTypes::parse(&self.entries[i].data, self.limits.bounds())?;
        }
        Ok(true)
    }

    pub(crate) fn add_part_data(&mut self, name: &str, data: Vec<u8>) {
        let key = name.to_ascii_lowercase();
        self.entries.push(Entry {
            name: name.to_string(),
            data,
            is_dir: false,
            encrypted: false,
        });
        self.index.insert(key, self.entries.len() - 1);
    }

    pub(crate) fn remove_part_data(&mut self, name: &str) {
        let key = name.trim_start_matches('/').to_ascii_lowercase();
        if let Some(i) = self.index.remove(&key) {
            self.entries.remove(i);
            self.index = self
                .entries
                .iter()
                .enumerate()
                .map(|(i, e)| (e.name.trim_end_matches('/').to_ascii_lowercase(), i))
                .collect();
        }
    }

    /// Refuse anything but a readable package of the given kind.
    pub(crate) fn require(&self, kind: OfficeKind) -> Result<String, OfficeError> {
        if self.audit.is_encrypted {
            return Err(OfficeError::Encrypted);
        }
        if self.audit.kind != kind {
            return Err(OfficeError::UnsupportedPackage(format!(
                "expected {kind:?}, found {:?}",
                self.audit.kind
            )));
        }
        self.audit
            .main_part
            .clone()
            .ok_or_else(|| OfficeError::MissingPart("main document part".into()))
    }
}

fn read_capped<R: Read>(f: R, name: &str, cap: u64) -> Result<Vec<u8>, OfficeError> {
    let mut data = Vec::with_capacity(cap.min(8 * 1024 * 1024) as usize);
    f.take(cap.saturating_add(1))
        .read_to_end(&mut data)
        .map_err(|e| OfficeError::InvalidZip(format!("{name}: {e}")))?;
    if data.len() as u64 > cap {
        return Err(OfficeError::SizeMismatch {
            entry: name.to_string(),
            declared: cap,
        });
    }
    Ok(data)
}

/// Whether the XML holds an element with this local name (any prefix),
/// without parsing it.
pub(crate) fn contains_element(xml: &[u8], local_name: &str) -> bool {
    let needle = local_name.as_bytes();
    let mut i = 0;
    while let Some(off) = xml[i..].iter().position(|&b| b == b'<') {
        let start = i + off + 1;
        let mut end = start;
        while end < xml.len() && !matches!(xml[end], b' ' | b'>' | b'/' | b'\t' | b'\n' | b'\r') {
            end += 1;
        }
        let name = &xml[start..end];
        let local = match name.iter().rposition(|&b| b == b':') {
            Some(p) => &name[p + 1..],
            None => name,
        };
        if local == needle {
            return true;
        }
        i = end.max(start);
        if i >= xml.len() {
            break;
        }
    }
    false
}

#[derive(Debug, Default)]
struct RelationshipScan {
    external: Vec<ExternalRelationship>,
    external_truncated: bool,
    signature: bool,
    alt_chunk: bool,
    main_target: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Relationship {
    pub id: String,
    pub rel_type: String,
    /// The resolved part name (no leading slash), or the raw target when
    /// external.
    pub target: String,
    pub external: bool,
}

/// `xl/_rels/workbook.xml.rels` → `xl/workbook.xml`; `_rels/.rels` → `""`.
pub(crate) fn source_of_rels(rels: &str) -> String {
    let (dir, file) = rels.rsplit_once('/').unwrap_or(("", rels));
    let base = dir
        .strip_suffix("_rels")
        .unwrap_or(dir)
        .trim_end_matches('/');
    let file = file.strip_suffix(".rels").unwrap_or(file);
    match (base.is_empty(), file.is_empty()) {
        (_, true) => String::new(),
        (true, false) => file.to_string(),
        (false, false) => format!("{base}/{file}"),
    }
}

/// `xl/workbook.xml` → `xl/_rels/workbook.xml.rels`; `""` → `_rels/.rels`.
pub(crate) fn rels_part_name(part: &str) -> String {
    let part = part.trim_start_matches('/');
    match part.rsplit_once('/') {
        Some((dir, file)) => format!("{dir}/_rels/{file}.rels"),
        None if part.is_empty() => "_rels/.rels".to_string(),
        None => format!("_rels/{part}.rels"),
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

/// Resolve a relationship target against its source part.
pub(crate) fn resolve_target(source_part: &str, target: &str) -> String {
    let target = target.split('#').next().unwrap_or(target);
    let target = percent_decode(target);
    let mut segs: Vec<&str> = Vec::new();
    if let Some(abs) = target.strip_prefix('/') {
        for s in abs.split('/') {
            push_seg(&mut segs, s);
        }
    } else {
        let source = source_part.trim_start_matches('/');
        if let Some((dir, _)) = source.rsplit_once('/') {
            for s in dir.split('/') {
                push_seg(&mut segs, s);
            }
        }
        for s in target.split('/') {
            push_seg(&mut segs, s);
        }
    }
    segs.join("/")
}

fn push_seg<'a>(segs: &mut Vec<&'a str>, s: &'a str) {
    match s {
        "" | "." => {}
        ".." => {
            segs.pop();
        }
        s => segs.push(s),
    }
}

/// A relative target from `source_part` to `target_part` (both part names).
pub(crate) fn relative_target(source_part: &str, target_part: &str) -> String {
    let src_dir: Vec<&str> = match source_part.rsplit_once('/') {
        Some((d, _)) => d.split('/').collect(),
        None => Vec::new(),
    };
    let tgt: Vec<&str> = target_part.split('/').collect();
    let common = src_dir.iter().zip(&tgt).take_while(|(a, b)| a == b).count();
    let mut out: Vec<&str> = vec![".."; src_dir.len() - common];
    out.extend_from_slice(&tgt[common..]);
    out.join("/")
}

pub(crate) fn parse_rels(doc: &Document, source_part: &str) -> Vec<Relationship> {
    doc.root
        .children_named("Relationship")
        .filter_map(|r| relationship_of(r, source_part))
        .collect()
}

fn relationship_of(r: &Element, source_part: &str) -> Option<Relationship> {
    let id = r.attr("Id")?.to_string();
    let rel_type = r.attr("Type").unwrap_or_default().to_string();
    let raw = r.attr("Target")?;
    let external = r
        .attr("TargetMode")
        .is_some_and(|m| m.eq_ignore_ascii_case("External"));
    let target = if external {
        raw.to_string()
    } else {
        resolve_target(source_part, raw)
    };
    Some(Relationship {
        id,
        rel_type,
        target,
        external,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum XmlKind {
    /// XML by name (`.xml`, `.rels`): must be well-formed XML.
    Xml,
    /// Markup that need not be well-formed (VML), but may not declare a DTD.
    Markup,
    /// XML only by declared content type (an altChunk's `…+xml`, an OOXML
    /// part on an odd name): held to XML rules when its bytes look like
    /// markup.
    XmlContentType,
    /// SVG or XHTML by declared content type (an image, an altChunk): held
    /// to XML rules, except that one naming an external DTD (stock SVG 1.1,
    /// XHTML 1.0) is listed and never parsed.
    XmlMedia,
    /// HTML by declared content type (an altChunk): need not be well-formed;
    /// may name an external DTD (HTML 4), never declare entities.
    Html,
    /// Anything else.
    Other,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ContentTypes {
    defaults: HashMap<String, String>,
    overrides: HashMap<String, String>,
}

impl ContentTypes {
    /// Streamed rather than parsed, so a content types part over the node
    /// budget (listed in `oversized_xml_parts`) is still read in full.
    fn parse(bytes: &[u8], bounds: xml::Bounds) -> Result<Self, OfficeError> {
        let mut ct = ContentTypes::default();
        xml::for_each_root_child("[Content_Types].xml", bytes, bounds, |e| {
            match e.local_name() {
                "Default" => {
                    if let (Some(ext), Some(t)) = (e.attr("Extension"), e.attr("ContentType")) {
                        ct.defaults.insert(ext.to_ascii_lowercase(), t.to_string());
                    }
                }
                "Override" => {
                    if let (Some(p), Some(t)) = (e.attr("PartName"), e.attr("ContentType")) {
                        ct.overrides.insert(
                            p.trim_start_matches('/').to_ascii_lowercase(),
                            t.to_string(),
                        );
                    }
                }
                _ => {}
            }
        })?;
        Ok(ct)
    }

    /// A part's declared media type, lowercased and without parameters
    /// (`; charset=…` does not change what a type is); empty when none.
    fn media_type(&self, part: &str) -> String {
        let ct = self.for_part(part).unwrap_or_default().to_ascii_lowercase();
        ct.split(';').next().unwrap_or_default().trim().to_string()
    }

    /// Whether a part is declared SVG, XHTML or HTML: the only parts that
    /// may carry a bare `<!DOCTYPE name>`, and never parsed by this crate.
    fn declares_web_media(&self, part: &str) -> bool {
        matches!(
            self.media_type(part).as_str(),
            "image/svg+xml" | "application/xhtml+xml" | "text/html"
        )
    }

    /// How strictly a part is held to XML rules: by its name, then by its
    /// declared content type.
    fn xml_kind(&self, part: &str) -> XmlKind {
        let lower = part.to_ascii_lowercase();
        let ct = self.media_type(part);
        let ct = ct.as_str();
        if lower.ends_with(".vml") || ct.contains("vmldrawing") {
            XmlKind::Markup
        } else if lower.ends_with(".xml") || lower.ends_with(".rels") {
            XmlKind::Xml
        } else if ct == "image/svg+xml" || ct == "application/xhtml+xml" {
            XmlKind::XmlMedia
        } else if ct.ends_with("+xml") || ct == "application/xml" || ct == "text/xml" {
            XmlKind::XmlContentType
        } else if ct == "text/html" {
            XmlKind::Html
        } else {
            XmlKind::Other
        }
    }

    fn for_part(&self, part: &str) -> Option<String> {
        let p = part.trim_start_matches('/').to_ascii_lowercase();
        if let Some(t) = self.overrides.get(&p) {
            return Some(t.clone());
        }
        let ext = p.rsplit_once('.').map(|(_, e)| e)?;
        self.defaults.get(ext).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entry_paths() {
        for ok in [
            "a.xml",
            "xl/worksheets/sheet1.xml",
            "[Content_Types].xml",
            "_rels/.rels",
            "dir/",
        ] {
            assert!(check_entry_path(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "/etc/passwd",
            "../evil",
            "a/../../evil",
            "a\\b",
            "C:/x",
            "a//b",
            "./a",
            "a/./b",
            "x\0y",
        ] {
            assert!(check_entry_path(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn targets() {
        assert_eq!(
            resolve_target("xl/workbook.xml", "worksheets/sheet1.xml"),
            "xl/worksheets/sheet1.xml"
        );
        assert_eq!(
            resolve_target("xl/workbook.xml", "/xl/styles.xml"),
            "xl/styles.xml"
        );
        assert_eq!(
            resolve_target("ppt/slides/slide1.xml", "../notesSlides/notesSlide1.xml"),
            "ppt/notesSlides/notesSlide1.xml"
        );
        assert_eq!(resolve_target("", "xl/workbook.xml"), "xl/workbook.xml");
        assert_eq!(
            resolve_target("word/document.xml", "media/a%20b.png"),
            "word/media/a b.png"
        );
        assert_eq!(
            rels_part_name("xl/workbook.xml"),
            "xl/_rels/workbook.xml.rels"
        );
        assert_eq!(rels_part_name(""), "_rels/.rels");
        assert_eq!(
            source_of_rels("xl/_rels/workbook.xml.rels"),
            "xl/workbook.xml"
        );
        assert_eq!(source_of_rels("_rels/.rels"), "");
        assert_eq!(
            source_of_rels("ppt/slides/_rels/slide1.xml.rels"),
            "ppt/slides/slide1.xml"
        );
        assert_eq!(
            relative_target("ppt/slides/slide1.xml", "ppt/notesSlides/notesSlide1.xml"),
            "../notesSlides/notesSlide1.xml"
        );
        assert_eq!(
            relative_target("ppt/notesSlides/notesSlide1.xml", "ppt/slides/slide1.xml"),
            "../slides/slide1.xml"
        );
    }

    #[test]
    fn element_scan() {
        assert!(contains_element(
            b"<w:body><w:ins w:id=\"1\"/></w:body>",
            "ins"
        ));
        assert!(!contains_element(b"<w:body><w:insideH/></w:body>", "ins"));
        assert!(contains_element(
            b"<x><conditionalFormatting>",
            "conditionalFormatting"
        ));
    }
}
