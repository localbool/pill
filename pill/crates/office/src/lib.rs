//! Safe, semantic operations on Office Open XML packages (`.xlsx`, `.docx`,
//! `.pptx` and their macro-enabled and template siblings), in pure Rust with
//! no external binaries.
//!
//! - [`package`]: a bounded ZIP/OPC validator and classifier. Every package is
//!   checked before anything is read from it: entry count, sizes and
//!   compression ratios (zip bombs), entry paths (traversal), duplicates, and
//!   XML document type declarations (XXE, entity expansion). The
//!   [`PackageAudit`] says what the package is, whether it is encrypted,
//!   signed or macro-enabled, which complex features it carries, and which
//!   editing tier is safe for it.
//! - [`xlsx`], [`docx`], [`pptx`]: structural inspectors with stable
//!   identities (sheet ids, paragraph ids, slide ids) for UIs and agents.
//! - [`patch`]: typed, precondition-checked edits ([`OfficePatch`]) that copy
//!   every untouched ZIP entry byte for byte and rewrite only the XML spans
//!   they target, then verify the result ([`verify_preservation`]).
//! - [`diff`]: a semantic [`OfficeChangeSet`] between two revisions with a
//!   one-line summary.
//! - [`engine`]: Pill Office's canonical API, shared natively by `pill-hub`
//!   and by browser Web Workers through `pill-office-wasm`:
//!   [`inspect_document`] (summary, [`CapabilityMap`], target hashes),
//!   [`apply_operations`] (an atomic [`OperationBatch`] of typed surgical
//!   operations, or a typed [`Refusal`]) and [`target_hash`]; and for a
//!   read-only look at large documents, [`inspect_accelerated`] (one
//!   opening of the package, a workbook's [`RecalcMetadata`]) under
//!   [`PackageLimits::large_file`].
//! - [`capabilities`]: what is editable, preview-only or unsupported.
//! - [`blank`]: minimal valid `.xlsx`, `.docx` and `.pptx` documents.
//!
//! Indexes in this crate (`block_index`, `slide_index`, `shape_index`, sheet
//! `Index`) are zero-based; spreadsheet rows and columns are one-based, as in
//! A1 notation.

#![forbid(unsafe_code)]

pub mod a1;
pub mod blank;
pub mod capabilities;
pub mod corpus;
pub mod diff;
pub mod docx;
pub mod engine;
mod error;
pub(crate) mod formula;
pub mod package;
pub mod patch;
pub mod pptx;
pub mod shift;
pub mod xlsx;
pub(crate) mod xml;

pub use a1::{CellRef, RangeRef};
pub use blank::{blank_docx, blank_pptx, blank_xlsx, create_blank};
pub use capabilities::{inspect_capabilities, Capability, CapabilityLevel, CapabilityMap};
pub use corpus::{text_corpus, CorpusParagraph};
pub use diff::{
    diff_packages, diff_packages_with_limit, diff_packages_with_limits, OfficeChange,
    OfficeChangeSet,
};
pub use docx::{
    inspect_docx, AltChunk, Comment, CommentAnchor, DocumentSummary, InspectOptions, LinkSpan,
    ParagraphFormat, RevisionKind, RevisionLocation, RunSpan, TableSummary, TrackedChangesSummary,
    TrackedRevision, MAX_TRACKED_REVISIONS,
};
pub use engine::{
    apply_operations, apply_operations_with_limits, inspect_accelerated, inspect_document,
    inspect_document_with_limits, inspect_document_with_options, read_range_with_limits,
    target_hash, AcceleratedInspection, DocumentInspection, OperationBatch, OperationOutcome,
    RecalcMetadata, Refusal, RefusalCode, SheetRecalcSummary, TargetIndex,
};
pub use error::OfficeError;
pub use package::{
    audit_package, audit_package_with_limits, ComplexFeature, Container, ExternalRelationship,
    OfficeKind, OfficePackage, PackageAudit, PackageLimits, RecommendedTier,
};
pub use patch::{
    apply_patches, apply_patches_with_limits, render_copy, verify_preservation, Alignment,
    BorderLineStyle, CellBorderStyle, CellExpectation, CellStyle, FormulaCacheEntry,
    HorizontalAlignment, ListNumbering, OfficePatch, PatchError, PatchResult,
    PreservationExpectations, PreservationReport, RunFormat, ShapePreset, ShapeSelector,
    ShapeStyle, Target, VerticalAlignment, ZOrder, MAX_CACHE_ENTRIES,
};
pub use pptx::{inspect_pptx, DeckSummary};
pub use shift::{Axis, Shift};
pub use xlsx::{
    inspect_xlsx, read_range, BorderEdge, CellBorders, CellFormat, CellSnapshot, CellValue,
    ColumnWidth, FreezePanes, RangeSnapshot, RowHeight, SheetSelector, WorkbookSummary,
};
