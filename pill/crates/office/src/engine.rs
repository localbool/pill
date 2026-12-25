//! Pill Office's engine API, shared by `pill-hub` (natively) and browser
//! Web Workers (through `pill-office-wasm`): inspect a document with its
//! capability map and target hashes, apply a batch of typed operations
//! atomically, and describe a refusal in a typed, user-presentable way.

use serde::{Deserialize, Serialize};

use crate::capabilities::{capabilities_of, CapabilityMap};
use crate::diff::{diff_packages_with_limits, OfficeChangeSet};
use crate::docx::{self, BlockKind, DocumentSummary, InspectOptions};
use crate::package::{
    sha256_hex, OfficeKind, OfficePackage, PackageAudit, PackageLimits, RecommendedTier,
};
use crate::patch::{apply_patches_with_limits, util, OfficePatch, PatchError, Target};
use crate::pptx::{self, DeckSummary};
use crate::xlsx::{self, WorkbookSummary};
use crate::OfficeError;

/// Most operations one batch carries.
pub const MAX_BATCH_OPS: usize = 1_000;
/// Most table cells whose hashes an inspection lists per table.
const MAX_TABLE_CELL_HASHES: usize = 2_000;

/// A batch of operations, applied in order and atomically. Unknown fields
/// are refused: a misspelled `base_hash` must never pass as no precondition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OperationBatch {
    /// SHA-256 of the whole package the batch was made against: a stale
    /// base refuses the batch.
    #[serde(default)]
    pub base_hash: Option<String>,
    pub ops: Vec<OfficePatch>,
}

impl OperationBatch {
    /// Read a batch from JSON: `{"base_hash": …, "ops": [...]}` or a bare
    /// array of operations.
    pub fn from_json(json: &str) -> Result<Self, Refusal> {
        let bad = |e: serde_json::Error| Refusal {
            code: RefusalCode::Invalid,
            op_index: None,
            op: None,
            message: format!("unreadable operations: {e}"),
        };
        let v: serde_json::Value = serde_json::from_str(json).map_err(bad)?;
        if v.is_array() {
            Ok(OperationBatch {
                base_hash: None,
                ops: serde_json::from_value(v).map_err(bad)?,
            })
        } else {
            serde_json::from_value(v).map_err(bad)
        }
    }
}

/// What a batch did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OperationOutcome {
    /// The new package.
    #[serde(skip)]
    pub bytes: Vec<u8>,
    pub base_hash: String,
    pub result_hash: String,
    pub modified_parts: Vec<String>,
    pub added_parts: Vec<String>,
    pub removed_parts: Vec<String>,
    /// Entries checked byte-identical (SHA-256) before and after.
    pub untouched_verified: usize,
    /// The workbook recalculates when opened.
    pub recalc_on_load: bool,
    pub changes: OfficeChangeSet,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RefusalCode {
    /// An `expected_hash` or the batch's `base_hash` no longer matches:
    /// re-read and retry.
    StaleHash,
    /// The content no longer reads as the operation expected.
    PreconditionFailed,
    /// The tracked change or comment the operation names is not there.
    TargetNotFound,
    /// The target holds content this engine will not rewrite safely.
    Unsupported,
    /// The operation itself is malformed.
    Invalid,
    /// Encrypted or digitally signed.
    Protected,
    /// An operation for another kind of document.
    KindMismatch,
    /// The result changed more than the operations: nothing was written.
    PreservationFailed,
    /// The package cannot be read.
    Unreadable,
    WriteFailed,
    /// The result would break the package limits (size, entries,
    /// compression ratio) and not re-open: nothing was written.
    LimitExceeded,
}

/// Why a batch was refused. Nothing was changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Refusal {
    pub code: RefusalCode,
    /// The operation that was refused, when one was.
    #[serde(default)]
    pub op_index: Option<usize>,
    /// Its name (`xlsx_delete_rows`).
    #[serde(default)]
    pub op: Option<String>,
    pub message: String,
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Refusal {}

impl Refusal {
    fn from_patch(err: PatchError, ops: &[OfficePatch]) -> Self {
        let op_at = |i: usize| ops.get(i).map(OfficePatch::name);
        let message = err.to_string();
        let (code, op_index) = match &err {
            PatchError::PreconditionFailed {
                patch_index,
                reason,
            } => (
                if reason.starts_with(util::STALE) {
                    RefusalCode::StaleHash
                } else {
                    RefusalCode::PreconditionFailed
                },
                Some(*patch_index),
            ),
            PatchError::TargetNotFound { patch_index, .. } => {
                (RefusalCode::TargetNotFound, Some(*patch_index))
            }
            PatchError::Unsupported { patch_index, .. } => {
                (RefusalCode::Unsupported, Some(*patch_index))
            }
            PatchError::InvalidPatch { patch_index, .. } => {
                (RefusalCode::Invalid, Some(*patch_index))
            }
            PatchError::KindMismatch { patch_index, .. } => {
                (RefusalCode::KindMismatch, Some(*patch_index))
            }
            PatchError::ProtectedPackage(_) => (RefusalCode::Protected, None),
            PatchError::PreservationFailed(_) => (RefusalCode::PreservationFailed, None),
            PatchError::LimitExceeded(_) => (RefusalCode::LimitExceeded, None),
            PatchError::Office(OfficeError::Encrypted) => (RefusalCode::Protected, None),
            PatchError::Office(_) => (RefusalCode::Unreadable, None),
            _ => (RefusalCode::WriteFailed, None),
        };
        Refusal {
            code,
            op_index,
            op: op_index.and_then(op_at),
            message,
        }
    }
}

/// Apply a batch: every operation or none. On success the result has been
/// verified ([`crate::verify_preservation`]): every untouched entry is
/// byte-identical and only the targeted content changed.
pub fn apply_operations(bytes: &[u8], batch: &OperationBatch) -> Result<OperationOutcome, Refusal> {
    apply_operations_with_limits(bytes, batch, &PackageLimits::default())
}

pub fn apply_operations_with_limits(
    bytes: &[u8],
    batch: &OperationBatch,
    limits: &PackageLimits,
) -> Result<OperationOutcome, Refusal> {
    let refuse = |code, message: String| Refusal {
        code,
        op_index: None,
        op: None,
        message,
    };
    if batch.ops.is_empty() {
        return Err(refuse(
            RefusalCode::Invalid,
            "the batch has no operations".into(),
        ));
    }
    if batch.ops.len() > MAX_BATCH_OPS {
        return Err(refuse(
            RefusalCode::Invalid,
            format!("a batch holds at most {MAX_BATCH_OPS} operations"),
        ));
    }
    let base_hash = sha256_hex(bytes);
    if let Some(want) = &batch.base_hash {
        if !want.trim().eq_ignore_ascii_case(&base_hash) {
            return Err(refuse(
                RefusalCode::StaleHash,
                format!(
                    "the document changed since it was read (hash {base_hash}, expected {want})"
                ),
            ));
        }
    }
    let result = apply_patches_with_limits(bytes, &batch.ops, limits)
        .map_err(|e| Refusal::from_patch(e, &batch.ops))?;
    // The result was verified under the same limits (compression ratio
    // included), so it re-opens as any input would.
    let changes = diff_packages_with_limits(
        bytes,
        &result.bytes,
        crate::diff::DEFAULT_MAX_CHANGES,
        limits,
    )
    .map_err(|e| refuse(RefusalCode::WriteFailed, e.to_string()))?;
    Ok(OperationOutcome {
        result_hash: sha256_hex(&result.bytes),
        base_hash,
        modified_parts: result.modified_parts,
        added_parts: result.added_parts,
        removed_parts: result.removed_parts,
        untouched_verified: result.preservation.untouched_verified,
        recalc_on_load: result.recalc_on_load,
        changes,
        bytes: result.bytes,
    })
}

/// The hash an operation's `expected_hash` (or an `expect_hash` operation)
/// compares against.
pub fn target_hash(bytes: &[u8], target: &Target) -> Result<String, OfficeError> {
    util::target_hash_in(&OfficePackage::from_bytes(bytes)?, target)
}

/// A worksheet's identity and hash.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SheetTarget {
    pub sheet_id: u32,
    pub name: String,
    pub index: usize,
    pub part: String,
    pub hash: String,
}

/// A body block's identity and hash.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockTarget {
    pub block_index: usize,
    pub kind: BlockKind,
    #[serde(default)]
    pub para_id: Option<String>,
    pub hash: String,
    /// For a table: each row's cells' hashes.
    #[serde(default)]
    pub cells: Vec<Vec<String>>,
    /// Cell hashes stopped short of the table (the inspection lists at most
    /// 2,000 across the document): use `target_hash` for the rest.
    #[serde(default)]
    pub cells_truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShapeTarget {
    pub shape_index: usize,
    #[serde(default)]
    pub shape_id: Option<u32>,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SlideTarget {
    pub slide_index: usize,
    pub slide_id: u32,
    pub part: String,
    pub hash: String,
    pub shapes: Vec<ShapeTarget>,
}

/// The hashes editors and agents send back as `expected_hash`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TargetIndex {
    #[serde(default)]
    pub sheets: Vec<SheetTarget>,
    #[serde(default)]
    pub blocks: Vec<BlockTarget>,
    #[serde(default)]
    pub slides: Vec<SlideTarget>,
}

/// Everything a UI or agent needs to show and edit a document.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentInspection {
    pub kind: OfficeKind,
    /// SHA-256 of the whole package (a batch's `base_hash`).
    pub base_hash: String,
    pub audit: PackageAudit,
    pub capabilities: CapabilityMap,
    #[serde(default)]
    pub workbook: Option<WorkbookSummary>,
    #[serde(default)]
    pub document: Option<DocumentSummary>,
    #[serde(default)]
    pub deck: Option<DeckSummary>,
    pub targets: TargetIndex,
}

/// Inspect a package: its audit, capability map, semantic summary and
/// target hashes. An encrypted or unrecognized package is described, not
/// refused; an unreadable or hostile one is an error.
pub fn inspect_document(bytes: &[u8]) -> Result<DocumentInspection, OfficeError> {
    inspect_document_with_limits(bytes, &PackageLimits::default())
}

/// [`inspect_document`] within `limits` (for example
/// [`PackageLimits::large_file`] for a read-only look at a large document).
pub fn inspect_document_with_limits(
    bytes: &[u8],
    limits: &PackageLimits,
) -> Result<DocumentInspection, OfficeError> {
    inspect_document_with_options(bytes, limits, InspectOptions::default())
}

/// [`inspect_document_with_limits`], reading what `options` asks beyond the
/// compact summary: an editor's inspection
/// ([`InspectOptions::full_tables`]: every table cell in full) rather than
/// an agent's.
pub fn inspect_document_with_options(
    bytes: &[u8],
    limits: &PackageLimits,
    options: InspectOptions,
) -> Result<DocumentInspection, OfficeError> {
    let base_hash = sha256_hex(bytes);
    let pkg = match OfficePackage::open(bytes, limits) {
        Ok(p) => p,
        Err(OfficeError::Encrypted) => {
            let audit = crate::audit_package_with_limits(bytes, limits)?;
            return Ok(DocumentInspection {
                kind: audit.kind,
                base_hash,
                capabilities: crate::inspect_capabilities(bytes)?,
                audit,
                workbook: None,
                document: None,
                deck: None,
                targets: TargetIndex::default(),
            });
        }
        Err(e) => return Err(e),
    };
    let capabilities = capabilities_of(&pkg)?;
    let mut out = DocumentInspection {
        kind: pkg.audit.kind,
        base_hash,
        audit: pkg.audit.clone(),
        capabilities,
        workbook: None,
        document: None,
        deck: None,
        targets: TargetIndex::default(),
    };
    if pkg.audit.is_encrypted {
        return Ok(out);
    }
    match pkg.audit.kind {
        OfficeKind::Xlsx => {
            out.workbook = Some(xlsx::inspect_workbook(&pkg)?);
            let wb = xlsx::load_workbook(&pkg)?;
            out.targets.sheets = wb
                .sheets
                .iter()
                .enumerate()
                .filter(|(_, s)| s.kind == xlsx::SheetKind::Worksheet)
                .map(|(index, s)| SheetTarget {
                    sheet_id: s.sheet_id,
                    name: s.name.clone(),
                    index,
                    part: s.part.clone(),
                    hash: pkg.part(&s.part).map(sha256_hex).unwrap_or_default(),
                })
                .collect();
        }
        OfficeKind::Docx => {
            out.document = Some(docx::inspect_document_with_options(&pkg, options)?);
            let loaded = docx::load_document(&pkg)?;
            let src = &loaded.doc.src;
            let mut budget = MAX_TABLE_CELL_HASHES;
            out.targets.blocks = docx::body_blocks(docx::body(&loaded.doc)?)
                .into_iter()
                .enumerate()
                .map(|(k, b)| {
                    let table = b.local_name() == "tbl";
                    let mut truncated = false;
                    let cells = if table {
                        b.children_named("tr")
                            .map(|tr| {
                                tr.children_named("tc")
                                    .filter_map(|tc| {
                                        if budget == 0 {
                                            truncated = true;
                                            return None;
                                        }
                                        budget -= 1;
                                        Some(util::sha256_str(tc.outer(src)))
                                    })
                                    .collect()
                            })
                            .collect()
                    } else {
                        Vec::new()
                    };
                    BlockTarget {
                        block_index: k,
                        kind: if table {
                            BlockKind::Table
                        } else {
                            BlockKind::Paragraph
                        },
                        para_id: if table { None } else { docx::para_id(b) },
                        hash: util::sha256_str(b.outer(src)),
                        cells,
                        cells_truncated: truncated,
                    }
                })
                .collect();
        }
        OfficeKind::Pptx => {
            out.deck = Some(pptx::inspect_deck(&pkg)?);
            let deck = pptx::load_deck(&pkg)?;
            for (k, s) in deck.slides.iter().enumerate() {
                let doc = pkg.xml(&s.part)?;
                let shapes = pptx::sp_tree(&doc)
                    .map(|t| {
                        pptx::top_shapes(t)
                            .into_iter()
                            .enumerate()
                            .map(|(n, sh)| ShapeTarget {
                                shape_index: n,
                                shape_id: pptx::shape_id(sh),
                                hash: util::sha256_str(sh.outer(&doc.src)),
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                out.targets.slides.push(SlideTarget {
                    slide_index: k,
                    slide_id: s.slide_id,
                    part: s.part.clone(),
                    hash: pkg.part(&s.part).map(sha256_hex).unwrap_or_default(),
                    shapes,
                });
            }
        }
        _ => {}
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Accelerated read-only inspection

/// Bytes past which an XML part is counted against the default node bound
/// to tell whether the package is a large file: a part this small cannot
/// hold [`PackageLimits::default`]'s 2 million nodes (each takes at least
/// a few bytes of markup).
const NODE_COUNT_FROM: usize = 4 * 1024 * 1024;

/// The functions whose result changes on every recalculation.
const VOLATILE_FUNCTIONS: [&str; 8] = [
    "NOW",
    "TODAY",
    "RAND",
    "RANDBETWEEN",
    "OFFSET",
    "INDIRECT",
    "INFO",
    "CELL",
];

impl PackageLimits {
    /// Bounds for a read-only look at a large document (a hub inspecting
    /// or previewing it, never patching it): four times the entries and
    /// nodes, twice the bytes of [`PackageLimits::default`], with the same
    /// compression-ratio, nesting-depth and attribute guards, so zip bombs,
    /// entity expansion and runaway nesting are refused as before.
    pub fn large_file() -> Self {
        PackageLimits {
            max_entries: 16_384,
            max_total_uncompressed: 512 * 1024 * 1024,
            max_entry_uncompressed: 128 * 1024 * 1024,
            max_xml_nodes: 8_000_000,
            ..PackageLimits::default()
        }
    }
}

/// A worksheet's formulas as a recalculation sees them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SheetRecalcSummary {
    pub sheet_id: u32,
    pub name: String,
    /// Zero-based position in the workbook.
    pub index: usize,
    pub total_formulas: usize,
    /// Formula cells with no cached value: they show nothing until the
    /// workbook is recalculated.
    pub uncached_formulas: usize,
    pub volatile_formulas: usize,
    pub array_formulas: usize,
    pub shared_formula_groups: usize,
    pub shared_formula_cells: usize,
    pub cross_sheet_formulas: usize,
    pub external_ref_formulas: usize,
    pub error_cells: usize,
    /// The sheet's part holds more nodes than the limits read: not counted.
    #[serde(default)]
    pub oversized: bool,
}

/// What a workbook's recalculation would involve, read from its calculation
/// properties and every worksheet's formulas.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RecalcMetadata {
    /// `calcPr/@calcMode` (`auto`, `manual`, `autoNoTable`) as written.
    pub calc_mode: Option<String>,
    /// `calcPr/@calcId`: the calculation engine that last saved it.
    pub calc_id: Option<String>,
    pub full_calc_on_load: bool,
    pub has_calc_chain: bool,
    pub total_formulas: usize,
    pub uncached_formulas: usize,
    /// Formulas calling `NOW`, `TODAY`, `RAND`, `RANDBETWEEN`, `OFFSET`,
    /// `INDIRECT`, `INFO` or `CELL` (cells following a shared formula
    /// counted with it).
    pub volatile_formulas: usize,
    pub array_formulas: usize,
    pub shared_formula_groups: usize,
    pub shared_formula_cells: usize,
    pub cross_sheet_formulas: usize,
    /// Formulas naming another workbook (`[1]Sheet1!A1`).
    pub external_ref_formulas: usize,
    pub error_cells: usize,
    pub needs_recalc: bool,
    /// Why it needs one: `full_calc_on_load`, `uncached_formulas`,
    /// `volatile_formulas`, `missing_calc_chain`.
    pub recalc_reasons: Vec<String>,
    /// Some worksheet was too large to read: the counts leave it out.
    #[serde(default)]
    pub incomplete: bool,
    pub sheets: Vec<SheetRecalcSummary>,
}

/// A read-only inspection made from one opening of the package: its
/// audit, its semantic summary and, for a workbook, its recalculation
/// metadata.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AcceleratedInspection {
    pub kind: OfficeKind,
    /// SHA-256 of the whole package.
    pub base_hash: String,
    pub audit: PackageAudit,
    #[serde(default)]
    pub workbook: Option<WorkbookSummary>,
    #[serde(default)]
    pub document: Option<DocumentSummary>,
    #[serde(default)]
    pub deck: Option<DeckSummary>,
    /// For an unencrypted workbook.
    #[serde(default)]
    pub recalc: Option<RecalcMetadata>,
    /// The package is past what [`PackageLimits::default`] reads (more
    /// entries or bytes, or a part of more nodes): read under larger
    /// limits.
    pub large_file_mode: bool,
    /// Why the summary was left out though the package was read: a part
    /// it needs holds more nodes than the limits allow.
    #[serde(default)]
    pub summary_unavailable: Option<String>,
}

/// Inspect a package read-only, opening it once: its audit, its summary
/// (the same [`WorkbookSummary`], [`DocumentSummary`] or [`DeckSummary`]
/// [`inspect_document`] gives) and a workbook's [`RecalcMetadata`]. An
/// encrypted package is described, not refused; one with a part too large
/// to read under `limits` is described with `summary_unavailable`; an
/// unreadable or hostile one is an error.
pub fn inspect_accelerated(
    bytes: &[u8],
    limits: &PackageLimits,
) -> Result<AcceleratedInspection, OfficeError> {
    let base_hash = sha256_hex(bytes);
    let pkg = match OfficePackage::open(bytes, limits) {
        Ok(p) => p,
        Err(OfficeError::Encrypted) => {
            let audit = crate::audit_package_with_limits(bytes, limits)?;
            return Ok(AcceleratedInspection {
                kind: audit.kind,
                base_hash,
                audit,
                workbook: None,
                document: None,
                deck: None,
                recalc: None,
                large_file_mode: false,
                summary_unavailable: None,
            });
        }
        Err(e) => return Err(e),
    };
    let mut out = AcceleratedInspection {
        kind: pkg.audit.kind,
        base_hash,
        audit: pkg.audit.clone(),
        workbook: None,
        document: None,
        deck: None,
        recalc: None,
        large_file_mode: false,
        summary_unavailable: None,
    };
    if pkg.audit.is_encrypted {
        return Ok(out);
    }
    // Past what the default limits read: said in the audit, as the parts
    // the patcher (under the default limits) cannot read, and never
    // recommended for instant patching.
    let (large_file_mode, oversized_at_default) = beyond_default_limits(&pkg);
    out.large_file_mode = large_file_mode;
    for part in oversized_at_default {
        if !out
            .audit
            .oversized_xml_parts
            .iter()
            .any(|p| p.eq_ignore_ascii_case(&part))
        {
            out.audit.oversized_xml_parts.push(part);
        }
    }
    if large_file_mode && out.audit.recommended_tier == RecommendedTier::InstantSafe {
        out.audit.recommended_tier = RecommendedTier::CollaboraPreferred;
    }
    // A part past the node bound leaves the summary out, never the whole
    // inspection: the audit still says what the package is.
    let unless_too_large = |out: &mut AcceleratedInspection, err: OfficeError| match err {
        OfficeError::XmlTooLarge { .. } => {
            out.summary_unavailable = Some(err.to_string());
            Ok(())
        }
        other => Err(other),
    };
    match pkg.audit.kind {
        OfficeKind::Xlsx => {
            match xlsx::inspect_workbook(&pkg) {
                Ok(summary) => out.workbook = Some(summary),
                Err(err) => unless_too_large(&mut out, err)?,
            }
            match recalc_metadata(&pkg) {
                Ok(recalc) => out.recalc = Some(recalc),
                Err(err) => unless_too_large(&mut out, err)?,
            }
        }
        OfficeKind::Docx => match docx::inspect_document(&pkg) {
            Ok(summary) => out.document = Some(summary),
            Err(err) => unless_too_large(&mut out, err)?,
        },
        OfficeKind::Pptx => match pptx::inspect_deck(&pkg) {
            Ok(summary) => out.deck = Some(summary),
            Err(err) => unless_too_large(&mut out, err)?,
        },
        _ => {}
    }
    Ok(out)
}

/// [`crate::read_range`] within `limits`, so a large workbook's cells read
/// under [`PackageLimits::large_file`].
pub fn read_range_with_limits(
    bytes: &[u8],
    sheet: &xlsx::SheetSelector,
    range: &str,
    max_cells: usize,
    limits: &PackageLimits,
) -> Result<xlsx::RangeSnapshot, OfficeError> {
    xlsx::read_range_in(
        &OfficePackage::open(bytes, limits)?,
        sheet,
        range,
        max_cells,
    )
}

/// Whether the package is past what the default limits read (more entries
/// or bytes, an entry too large, or an XML part of more nodes), and the
/// XML parts of more nodes than the default limits parse.
fn beyond_default_limits(pkg: &OfficePackage) -> (bool, Vec<String>) {
    let d = PackageLimits::default();
    let mut beyond = pkg.audit.entry_count > d.max_entries
        || pkg.audit.total_uncompressed > d.max_total_uncompressed
        || !pkg.audit.oversized_xml_parts.is_empty();
    let mut oversized = Vec::new();
    for e in &pkg.entries {
        if e.is_dir || e.encrypted {
            continue;
        }
        if e.data.len() as u64 > d.max_entry_uncompressed {
            beyond = true;
        }
        let lower = e.name.to_ascii_lowercase();
        if e.data.len() >= NODE_COUNT_FROM
            && (lower.ends_with(".xml") || lower.ends_with(".rels"))
            && crate::xml::check(&e.name, &e.data, d.bounds(), false)
                .is_ok_and(|nodes| nodes > d.max_xml_nodes)
        {
            beyond = true;
            oversized.push(e.name.clone());
        }
    }
    (beyond, oversized)
}

/// A workbook's recalculation metadata, read from the package already open.
fn recalc_metadata(pkg: &OfficePackage) -> Result<RecalcMetadata, OfficeError> {
    let wb = xlsx::load_workbook(pkg)?;
    let calc = wb.doc.root.child("calcPr");
    let mut out = RecalcMetadata {
        calc_mode: calc.and_then(|c| c.attr("calcMode")).map(str::to_string),
        calc_id: calc.and_then(|c| c.attr("calcId")).map(str::to_string),
        full_calc_on_load: calc
            .and_then(|c| c.attr("fullCalcOnLoad"))
            .is_some_and(|v| v == "1" || v == "true"),
        has_calc_chain: wb.rels.iter().any(|r| r.rel_type.ends_with("/calcChain")),
        ..RecalcMetadata::default()
    };
    for (index, s) in wb.sheets.iter().enumerate() {
        if s.kind != xlsx::SheetKind::Worksheet {
            continue;
        }
        let mut sheet = SheetRecalcSummary {
            sheet_id: s.sheet_id,
            name: s.name.clone(),
            index,
            ..SheetRecalcSummary::default()
        };
        let oversized = pkg
            .audit
            .oversized_xml_parts
            .iter()
            .any(|p| p.eq_ignore_ascii_case(&s.part));
        let doc = if oversized {
            None
        } else {
            match pkg.xml_opt(&s.part) {
                Ok(doc) => doc,
                Err(OfficeError::XmlTooLarge { .. }) => {
                    sheet.oversized = true;
                    None
                }
                Err(e) => return Err(e),
            }
        };
        sheet.oversized |= oversized;
        if let Some(doc) = doc {
            let own_lower = s.name.to_lowercase();
            count_sheet_formulas(&doc, &own_lower, &mut sheet);
        }
        out.incomplete |= sheet.oversized;
        out.total_formulas += sheet.total_formulas;
        out.uncached_formulas += sheet.uncached_formulas;
        out.volatile_formulas += sheet.volatile_formulas;
        out.array_formulas += sheet.array_formulas;
        out.shared_formula_groups += sheet.shared_formula_groups;
        out.shared_formula_cells += sheet.shared_formula_cells;
        out.cross_sheet_formulas += sheet.cross_sheet_formulas;
        out.external_ref_formulas += sheet.external_ref_formulas;
        out.error_cells += sheet.error_cells;
        out.sheets.push(sheet);
    }
    let reasons = [
        (out.full_calc_on_load, "full_calc_on_load"),
        (out.uncached_formulas > 0, "uncached_formulas"),
        (out.volatile_formulas > 0, "volatile_formulas"),
        (
            out.total_formulas > 0 && !out.has_calc_chain,
            "missing_calc_chain",
        ),
    ];
    out.recalc_reasons = reasons
        .iter()
        .filter(|(holds, _)| *holds)
        .map(|(_, why)| (*why).to_string())
        .collect();
    out.needs_recalc = !out.recalc_reasons.is_empty();
    Ok(out)
}

/// Whether an element holds text other than white space.
fn has_text(e: &crate::xml::Element) -> bool {
    e.children.iter().any(|n| match n {
        crate::xml::Node::Text { text } => !text.trim().is_empty(),
        crate::xml::Node::Element(_) => true,
    })
}

/// Whether a cell holds a value as written (a formula cell's cached
/// result), read from its markup alone: nothing resolved or copied.
fn has_cached_value(c: &crate::xml::Element, t: &str) -> bool {
    match t {
        "inlineStr" => c.child("is").is_some(),
        "s" | "str" | "d" | "b" | "e" => c.child("v").is_some(),
        _ => c.child("v").is_some_and(has_text),
    }
}

/// One worksheet's formulas counted into `sheet`, walking its cells'
/// markup directly: no shared string, value or reference is built.
/// `own_lower` is the sheet's name, lowercased.
fn count_sheet_formulas(
    doc: &crate::xml::Document,
    own_lower: &str,
    sheet: &mut SheetRecalcSummary,
) {
    use std::collections::HashMap;
    let Some(data) = doc.root.child("sheetData") else {
        return;
    };
    // A shared formula's text is on its master cell alone: the cells that
    // follow it share its traits, counted once the sheet is read (a master
    // need not come first). Per group: the followers, and those of them
    // not already an error by their cached value.
    let mut masters: HashMap<u32, FormulaTraits> = HashMap::new();
    let mut followers: HashMap<u32, (usize, usize)> = HashMap::new();
    for row in data.children_named("row") {
        for c in row.children_named("c") {
            let t = c.attr("t").unwrap_or("n");
            let cached = has_cached_value(c, t);
            let cached_error = t == "e" && cached;
            let Some(f) = c.child("f") else {
                if cached_error {
                    sheet.error_cells += 1;
                }
                continue;
            };
            sheet.total_formulas += 1;
            if !cached {
                sheet.uncached_formulas += 1;
            }
            let kind = f.attr("t");
            match kind {
                Some("array") => sheet.array_formulas += 1,
                Some("shared") => sheet.shared_formula_cells += 1,
                _ => {}
            }
            let si = (kind == Some("shared"))
                .then(|| f.attr("si").and_then(|v| v.parse::<u32>().ok()))
                .flatten();
            let text = f.text();
            let text = text.strip_prefix('=').unwrap_or(&text);
            if text.is_empty() {
                match si {
                    Some(si) => {
                        let group = followers.entry(si).or_default();
                        group.0 += 1;
                        if !cached_error {
                            group.1 += 1;
                        }
                    }
                    None => {
                        if cached_error {
                            sheet.error_cells += 1;
                        }
                    }
                }
                if cached_error && si.is_some() {
                    sheet.error_cells += 1;
                }
                continue;
            }
            let traits = formula_traits(text, own_lower);
            if let Some(si) = si {
                if masters.insert(si, traits).is_none() {
                    sheet.shared_formula_groups += 1;
                }
            }
            traits.count_into(sheet, 1);
            if cached_error || traits.has_ref_error {
                sheet.error_cells += 1;
            }
        }
    }
    for (si, (n, not_error)) in followers {
        if let Some(traits) = masters.get(&si) {
            traits.count_into(sheet, n);
            if traits.has_ref_error {
                sheet.error_cells += not_error;
            }
        }
    }
}

/// What a formula's text calls on.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct FormulaTraits {
    volatile: bool,
    cross_sheet: bool,
    external: bool,
    /// It holds a `#REF!` error literal: a reference to something deleted.
    has_ref_error: bool,
}

impl FormulaTraits {
    fn count_into(self, sheet: &mut SheetRecalcSummary, n: usize) {
        if self.volatile {
            sheet.volatile_formulas += n;
        }
        if self.cross_sheet {
            sheet.cross_sheet_formulas += n;
        }
        if self.external {
            sheet.external_ref_formulas += n;
        }
    }

    /// A sheet-qualified reference to `name` (as written, unquoted), in a
    /// sheet whose lowercased name is `own_lower`.
    fn qualified(&mut self, name: &str, own_lower: &str) {
        let bytes = name.as_bytes();
        match external_index_len(bytes, 0) {
            Some(_) => self.external = true,
            None => {
                // `[0]` is this workbook.
                let name = if bytes.starts_with(b"[0]") {
                    &name[3..]
                } else {
                    name
                };
                if name.to_lowercase() != own_lower {
                    self.cross_sheet = true;
                }
            }
        }
    }
}

fn is_name_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '.'
}

/// `[n]` at `at`, `n` a workbook index of 1 or more: another workbook, as
/// OOXML writes a reference to it (`[0]` is this one). Its length in
/// bytes (all ASCII).
fn external_index_len(bytes: &[u8], at: usize) -> Option<usize> {
    if bytes.get(at) != Some(&b'[') {
        return None;
    }
    let digits = bytes[at + 1..]
        .iter()
        .take_while(|b| b.is_ascii_digit())
        .count();
    let index = &bytes[at + 1..at + 1 + digits];
    (digits > 0 && bytes.get(at + 1 + digits) == Some(&b']') && index.iter().any(|b| *b != b'0'))
        .then_some(digits + 2)
}

/// Read a formula's text (without its `=`): whether it calls a volatile
/// function (its name at an identifier boundary, then `(`), names another
/// sheet (`Other!A1`, `'Other sheet'!A1`) or another workbook
/// (`[1]Sheet1!A1`), or holds a `#REF!`. String literals are never read as
/// any of them; an error literal (`#REF!`, `#N/A`, `#DIV/0!`) is one token,
/// never a sheet's name; a structured reference's brackets
/// (`Table1[Col]`) are skipped. `own_lower` is the formula's sheet's name,
/// lowercased.
fn formula_traits(formula: &str, own_lower: &str) -> FormulaTraits {
    let chars: Vec<char> = formula.chars().collect();
    let mut t = FormulaTraits::default();
    let mut depth = 0usize;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let after_name = i > 0 && is_name_char(chars[i - 1]);
        match c {
            '"' => {
                // A string literal; `""` is a quote inside it.
                i += 1;
                while i < chars.len() {
                    if chars[i] == '"' {
                        if chars.get(i + 1) == Some(&'"') {
                            i += 2;
                            continue;
                        }
                        break;
                    }
                    i += 1;
                }
                i += 1;
            }
            '#' if depth == 0 => {
                // An error literal, whole: `#REF!`, `#NAME?`, `#N/A`.
                let start = i;
                i += 1;
                while i < chars.len()
                    && (chars[i].is_alphanumeric() || matches!(chars[i], '/' | '_'))
                {
                    i += 1;
                }
                if matches!(chars.get(i), Some('!' | '?')) {
                    i += 1;
                }
                let token: String = chars[start..i].iter().collect();
                t.has_ref_error |= token.eq_ignore_ascii_case("#REF!");
            }
            '\'' if depth == 0 => {
                // A quoted sheet name; `''` is a quote inside it.
                let mut name = String::new();
                i += 1;
                while i < chars.len() {
                    if chars[i] == '\'' {
                        if chars.get(i + 1) == Some(&'\'') {
                            name.push('\'');
                            i += 2;
                            continue;
                        }
                        break;
                    }
                    name.push(chars[i]);
                    i += 1;
                }
                i += 1;
                if chars.get(i) == Some(&'!') {
                    t.qualified(&name, own_lower);
                    i += 1;
                }
            }
            '[' if depth == 0 && !after_name => {
                let rest: String = chars[i..chars.len().min(i + 24)].iter().collect();
                match external_index_len(rest.as_bytes(), 0) {
                    Some(len) => {
                        t.external = true;
                        i += len;
                        while i < chars.len() && is_name_char(chars[i]) {
                            i += 1;
                        }
                    }
                    None => {
                        depth += 1;
                        i += 1;
                    }
                }
            }
            '[' => {
                depth += 1;
                i += 1;
            }
            ']' => {
                depth = depth.saturating_sub(1);
                i += 1;
            }
            _ if depth > 0 => i += 1,
            _ if is_name_char(c) && !after_name => {
                let start = i;
                while i < chars.len() && is_name_char(chars[i]) {
                    i += 1;
                }
                let word: String = chars[start..i].iter().collect();
                match chars.get(i) {
                    Some('!') => {
                        t.qualified(&word, own_lower);
                        i += 1;
                    }
                    Some('(') => {
                        let upper = word.to_ascii_uppercase();
                        if VOLATILE_FUNCTIONS.contains(&upper.as_str()) {
                            t.volatile = true;
                        }
                    }
                    _ => {}
                }
            }
            _ => i += 1,
        }
    }
    t
}

#[cfg(test)]
mod tests {
    use super::*;

    fn traits(f: &str) -> (bool, bool, bool) {
        let t = formula_traits(f, "sales");
        (t.volatile, t.cross_sheet, t.external)
    }

    #[test]
    fn volatile_functions_are_named_at_a_boundary_outside_strings() {
        for f in [
            "NOW()",
            "today()+1",
            "A1*RAND()",
            "RANDBETWEEN(1,6)",
            "SUM(OFFSET(A1,0,0,3,1))",
            "INDIRECT(\"B\"&2)",
            "INFO(\"osversion\")",
            "CELL(\"width\",A1)",
            "IF(A1,NOW(),0)",
        ] {
            assert!(traits(f).0, "{f}");
        }
        for f in [
            "\"NOW()\"",
            "SNOW(1)",
            "NOWHERE()",
            "A1&\"TODAY()\"",
            "NOW",
            "Table1[NOW()]",
            "'NOW('!A1",
            "XRAND()",
        ] {
            assert!(!traits(f).0, "{f}");
        }
    }

    #[test]
    fn other_sheets_and_workbooks_are_told_apart() {
        assert_eq!(traits("Other!A1*2"), (false, true, false));
        assert_eq!(traits("'Other sheet'!A1"), (false, true, false));
        assert_eq!(traits("'It''s'!A1"), (false, true, false));
        assert_eq!(
            traits("Sales!B2+sales!B3"),
            (false, false, false),
            "its own sheet"
        );
        assert_eq!(traits("[1]Sheet1!A1"), (false, false, true));
        assert_eq!(traits("'[2]My Sheet'!A1+1"), (false, false, true));
        assert_eq!(traits("SUM([1]!Total)"), (false, false, true));
        assert_eq!(traits("[12]Rates!A1"), (false, false, true));
        assert_eq!(
            traits("\"Other!A1\"&B2"),
            (false, false, false),
            "in a string"
        );
        assert_eq!(
            traits("Table1[[#This Row],[2019]]*2"),
            (false, false, false),
            "a structured reference"
        );
        assert_eq!(
            traits("SUM(Sheet1:Sheet3!A1)"),
            (false, true, false),
            "a 3D reference"
        );
    }

    #[test]
    fn index_zero_is_this_workbook() {
        assert_eq!(
            traits("[0]Sales!A1"),
            (false, false, false),
            "this workbook, its own sheet"
        );
        assert_eq!(
            traits("[0]Other!A1"),
            (false, true, false),
            "this workbook, another sheet"
        );
        assert_eq!(traits("'[0]Sales'!A1"), (false, false, false));
        assert_eq!(traits("'[00]Other'!A1"), (false, true, false));
        assert_eq!(
            traits("[1]Sales!A1"),
            (false, false, true),
            "another workbook"
        );
        assert_eq!(external_index_len(b"[0]", 0), None);
        assert_eq!(external_index_len(b"[10]", 0), Some(4));
        assert_eq!(external_index_len(b"[]", 0), None);
    }

    #[test]
    fn error_literals_are_one_token_and_only_ref_is_a_ref_error() {
        for literal in [
            "#NULL!",
            "#DIV/0!",
            "#VALUE!",
            "#NAME?",
            "#NUM!",
            "#N/A",
            "#GETTING_DATA",
            "#SPILL!",
            "#CALC!",
            "#FIELD!",
            "#BLOCKED!",
            "#CONNECT!",
            "#BUSY!",
            "#UNKNOWN!",
            "#PYTHON!",
        ] {
            let t = formula_traits(&format!("IF(A1={literal},0,{literal})"), "sales");
            assert_eq!(
                t,
                FormulaTraits::default(),
                "{literal}: never a sheet, never a #REF!"
            );
        }
        for f in ["#REF!", "#REF!A1+1", "SUM(#ref!)", "Other!#REF!"] {
            let t = formula_traits(f, "sales");
            assert!(t.has_ref_error, "{f}");
            assert!(!t.external && !t.volatile, "{f}");
        }
        assert!(
            !formula_traits("#REF!A1", "sales").cross_sheet,
            "a deleted reference is no sheet's"
        );
        assert!(
            !formula_traits("\"#REF!\"&A1", "sales").has_ref_error,
            "in a string"
        );
        assert!(
            !formula_traits("'#REF!'!A1", "sales").has_ref_error,
            "a sheet named so"
        );
    }
}
