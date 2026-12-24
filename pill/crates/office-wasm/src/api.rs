//! The engine's calls over JSON strings: what the WebAssembly exports wrap.
//! Errors are a `pill_office::Refusal` as JSON.

use pill_office::{OfficeError, OfficeKind, OperationBatch, Refusal, RefusalCode, Target};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

fn refusal(code: RefusalCode, message: impl Into<String>) -> String {
    let r = Refusal {
        code,
        op_index: None,
        op: None,
        message: message.into(),
    };
    serde_json::to_string(&r).unwrap_or_default()
}

fn unreadable(e: OfficeError) -> String {
    let code = match e {
        OfficeError::Encrypted => RefusalCode::Protected,
        _ => RefusalCode::Unreadable,
    };
    refusal(code, e.to_string())
}

fn to_json<T: serde::Serialize>(v: &T) -> Result<String, String> {
    serde_json::to_string(v).map_err(|e| refusal(RefusalCode::WriteFailed, e.to_string()))
}

/// The compact inspection an agent reads (`pill-hub`'s
/// `deliverable_inspect`): tables give only their preview.
pub fn inspect_document_json(bytes: &[u8]) -> Result<String, String> {
    to_json(&pill_office::inspect_document(bytes).map_err(unreadable)?)
}

/// An editor's inspection: [`inspect_document_json`] with every table cell
/// in full (`TableSummary.cells`, bounded; `cells_truncated` when cut), so
/// the browser draws each row and column and compares whole cell text.
pub fn inspect_document_full_json(bytes: &[u8]) -> Result<String, String> {
    let options = pill_office::InspectOptions { full_tables: true };
    to_json(
        &pill_office::inspect_document_with_options(
            bytes,
            &pill_office::PackageLimits::default(),
            options,
        )
        .map_err(unreadable)?,
    )
}

pub fn inspect_capabilities_json(bytes: &[u8]) -> Result<String, String> {
    to_json(&pill_office::inspect_capabilities(bytes).map_err(unreadable)?)
}

/// The patched bytes and the outcome as JSON.
pub fn apply_operations_json(bytes: &[u8], ops_json: &str) -> Result<(Vec<u8>, String), String> {
    let batch = OperationBatch::from_json(ops_json)
        .map_err(|r| serde_json::to_string(&r).unwrap_or_default())?;
    let outcome = pill_office::apply_operations(bytes, &batch)
        .map_err(|r| serde_json::to_string(&r).unwrap_or_default())?;
    let json = to_json(&outcome)?;
    Ok((outcome.bytes, json))
}

/// A copy made only to be drawn (`pill_office::render_copy`); `None` when
/// the bytes are drawn as they are.
pub fn render_copy(bytes: &[u8]) -> Result<Option<Vec<u8>>, String> {
    pill_office::render_copy(bytes).map_err(|e| {
        let code = match e {
            pill_office::PatchError::ProtectedPackage(_) => RefusalCode::Protected,
            _ => RefusalCode::Unreadable,
        };
        refusal(code, e.to_string())
    })
}

pub fn diff_documents_json(before: &[u8], after: &[u8]) -> Result<String, String> {
    to_json(&pill_office::diff_packages(before, after).map_err(unreadable)?)
}

pub fn create_blank(kind: &str) -> Result<Vec<u8>, String> {
    let kind = match kind
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase()
        .as_str()
    {
        "xlsx" => OfficeKind::Xlsx,
        "docx" => OfficeKind::Docx,
        "pptx" => OfficeKind::Pptx,
        other => {
            return Err(refusal(
                RefusalCode::Invalid,
                format!("no blank template for {other:?}: use xlsx, docx or pptx"),
            ))
        }
    };
    pill_office::create_blank(kind).map_err(unreadable)
}

pub fn target_hash_json(bytes: &[u8], target_json: &str) -> Result<String, String> {
    let target: Target = serde_json::from_str(target_json)
        .map_err(|e| refusal(RefusalCode::Invalid, format!("unreadable target: {e}")))?;
    pill_office::target_hash(bytes, &target).map_err(unreadable)
}
