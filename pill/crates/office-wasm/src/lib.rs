//! Pill Office's engine for browser and iOS Web Workers.
//!
//! The same `pill-office` code the hub runs natively, compiled for
//! `wasm32-unknown-unknown` as plain single-threaded WebAssembly: no
//! `SharedArrayBuffer`, no atomics or threads, so it needs no cross-origin
//! isolation (`COOP`/`COEP`) headers. Documents cross the boundary as
//! `Uint8Array`s; everything else as JSON-shaped JS values. Editors in the
//! browser and agents in the hub emit the same typed operations
//! (`pill_office::OfficePatch`) against the same target hashes.
//!
//! Every export throws a plain object `{code, op_index, op, message}` (a
//! `pill_office::Refusal`) when it refuses: structured-clone safe, so a
//! Worker can post it back as is.
//!
//! [`api`] holds the same calls as plain Rust over JSON strings, for native
//! tests and non-JS hosts.

pub mod api;

use wasm_bindgen::prelude::*;

fn js(json: Result<String, String>) -> Result<JsValue, JsValue> {
    match json {
        Ok(s) => js_sys::JSON::parse(&s),
        Err(e) => Err(js_sys::JSON::parse(&e).unwrap_or_else(|_| JsValue::from_str(&e))),
    }
}

fn thrown(e: String) -> JsValue {
    js_sys::JSON::parse(&e).unwrap_or_else(|_| JsValue::from_str(&e))
}

/// The engine's version (the crate's).
#[wasm_bindgen]
pub fn engine_version() -> String {
    api::VERSION.to_string()
}

/// Inspect a document for an editor: kind, audit, capability map, semantic
/// summary (`workbook`, `document` or `deck`) and target hashes, with every
/// `.docx` table cell in full (`TableSummary.cells`).
#[wasm_bindgen]
pub fn inspect_document(bytes: &[u8]) -> Result<JsValue, JsValue> {
    js(api::inspect_document_full_json(bytes))
}

/// The capability map alone: what is editable, preview-only or
/// unsupported.
#[wasm_bindgen]
pub fn inspect_capabilities(bytes: &[u8]) -> Result<JsValue, JsValue> {
    js(api::inspect_capabilities_json(bytes))
}

/// Apply operations (a JSON array, or `{"base_hash", "ops"}`) atomically;
/// the patched document.
#[wasm_bindgen]
pub fn apply_operations(bytes: &[u8], ops_json: &str) -> Result<Vec<u8>, JsValue> {
    api::apply_operations_json(bytes, ops_json)
        .map(|(out, _)| out)
        .map_err(thrown)
}

/// Apply operations; `{bytes: Uint8Array, base_hash, result_hash,
/// modified_parts, added_parts, removed_parts, untouched_verified,
/// recalc_on_load, changes}`.
#[wasm_bindgen]
pub fn apply_operations_detailed(bytes: &[u8], ops_json: &str) -> Result<JsValue, JsValue> {
    let (out, outcome) = api::apply_operations_json(bytes, ops_json).map_err(thrown)?;
    let value = js_sys::JSON::parse(&outcome)?;
    let array = js_sys::Uint8Array::from(out.as_slice());
    js_sys::Reflect::set(&value, &JsValue::from_str("bytes"), &array)?;
    Ok(value)
}

/// A presentation copy made only to be drawn, never saved: each slide
/// placeholder whose box a simpler renderer would resolve differently (a
/// partial `a:xfrm` of its own, a centred title on a title-only layout)
/// given that box whole. `undefined` when there is nothing to write or it
/// is not a presentation: draw the bytes as they are.
#[wasm_bindgen]
pub fn render_copy(bytes: &[u8]) -> Result<Option<Vec<u8>>, JsValue> {
    api::render_copy(bytes).map_err(thrown)
}

/// The semantic change set between two revisions.
#[wasm_bindgen]
pub fn diff_documents(before: &[u8], after: &[u8]) -> Result<JsValue, JsValue> {
    js(api::diff_documents_json(before, after))
}

/// A blank `"xlsx"`, `"docx"` or `"pptx"`.
#[wasm_bindgen]
pub fn create_blank(kind: &str) -> Result<Vec<u8>, JsValue> {
    api::create_blank(kind).map_err(thrown)
}

/// The hash of a target (`{"kind": "block", "block_index": 3}`), as
/// `expected_hash` compares it.
#[wasm_bindgen]
pub fn target_hash(bytes: &[u8], target_json: &str) -> Result<String, JsValue> {
    api::target_hash_json(bytes, target_json).map_err(thrown)
}
