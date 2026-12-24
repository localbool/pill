//! The JSON boundary the WebAssembly exports wrap, exercised natively.

use pill_office_wasm::api;
use serde_json::{json, Value};

fn parse(s: &str) -> Value {
    serde_json::from_str(s).unwrap()
}

#[test]
fn blank_inspect_apply_diff_round_trip() {
    for kind in ["xlsx", "docx", "pptx"] {
        let bytes = api::create_blank(kind).unwrap();
        let inspection = parse(&api::inspect_document_json(&bytes).unwrap());
        assert_eq!(inspection["kind"], kind);
        assert_eq!(inspection["capabilities"]["level"], "editable");
        let ops = match kind {
            "xlsx" => {
                json!([{ "op": "xlsx_set_cell_value", "sheet": { "index": 0 }, "cell": "A1", "value": { "type": "text", "value": "مرحبا" } }])
            }
            "docx" => {
                json!({ "base_hash": inspection["base_hash"], "ops": [{ "op": "docx_insert_paragraph_after", "block_index": 0, "text": "مرحبا بالعالم" }] })
            }
            _ => {
                json!([{ "op": "pptx_add_text_box", "slide_index": 0, "x": 0, "y": 0, "cx": 914400, "cy": 914400, "text": "שלום" }])
            }
        };
        let (out, outcome) = api::apply_operations_json(&bytes, &ops.to_string()).unwrap();
        let outcome = parse(&outcome);
        assert_eq!(outcome["base_hash"], inspection["base_hash"]);
        assert_ne!(outcome["result_hash"], outcome["base_hash"]);
        let diff = parse(&api::diff_documents_json(&bytes, &out).unwrap());
        assert!(
            !diff["changes"].as_array().unwrap().is_empty(),
            "{kind}: {diff}"
        );
    }
}

#[test]
fn refusals_are_typed_json() {
    let bytes = api::create_blank("docx").unwrap();
    let stale = json!({ "base_hash": "0".repeat(64), "ops": [{ "op": "docx_insert_paragraph_after", "text": "x" }] });
    let err = parse(&api::apply_operations_json(&bytes, &stale.to_string()).unwrap_err());
    assert_eq!(err["code"], "stale_hash");
    let wrong = json!([{ "op": "xlsx_add_sheet", "name": "X" }]);
    let err = parse(&api::apply_operations_json(&bytes, &wrong.to_string()).unwrap_err());
    assert_eq!(err["code"], "kind_mismatch");
    assert_eq!(err["op_index"], 0);
    assert_eq!(err["op"], "xlsx_add_sheet");
    let err = parse(&api::create_blank("odt").unwrap_err());
    assert_eq!(err["code"], "invalid");
    let err = parse(&api::inspect_document_json(b"not a zip").unwrap_err());
    assert_eq!(err["code"], "unreadable");
}

#[test]
fn target_hashes_match_the_inspection() {
    let bytes = api::create_blank("pptx").unwrap();
    let inspection = parse(&api::inspect_document_json(&bytes).unwrap());
    let shape = &inspection["targets"]["slides"][0]["shapes"][0];
    let hash = api::target_hash_json(
        &bytes,
        &json!({ "kind": "shape", "slide_index": 0, "shape": { "id": shape["shape_id"] } })
            .to_string(),
    )
    .unwrap();
    assert_eq!(Value::String(hash), shape["hash"]);
}

/// A blank document with a 7 × 8 table (block 1): row 6 says `Nile`, its
/// last cell 120 characters.
fn board_letter() -> (Vec<u8>, String) {
    let blank = api::create_blank("docx").unwrap();
    let long: String = (0..120)
        .map(|k| char::from(b'A' + (k % 26) as u8))
        .collect();
    let ops = json!([
        { "op": "docx_insert_table", "after_block": 0, "rows": 7, "cols": 8 },
        { "op": "docx_set_table_cell_text", "block_index": 1, "row": 6, "col": 0, "expect_text": "", "new_text": "Nile" },
        { "op": "docx_set_table_cell_text", "block_index": 1, "row": 6, "col": 7, "expect_text": "", "new_text": long },
    ]);
    let (bytes, _) = api::apply_operations_json(&blank, &ops.to_string()).unwrap();
    (bytes, long)
}

#[test]
fn the_editor_inspection_gives_whole_tables_and_the_agent_one_a_preview() {
    let (bytes, long) = board_letter();
    let compact = parse(&api::inspect_document_json(&bytes).unwrap());
    let table = &compact["document"]["tables"][0];
    assert_eq!(
        (table["rows"].as_u64(), table["cols"].as_u64()),
        (Some(7), Some(8))
    );
    assert_eq!(table["preview"].as_array().unwrap().len(), 5);
    assert!(
        table.get("cells").is_none() && table.get("cells_truncated").is_none(),
        "{table}"
    );

    let full = parse(&api::inspect_document_full_json(&bytes).unwrap());
    let table = &full["document"]["tables"][0];
    assert_eq!(
        table["preview"],
        compact["document"]["tables"][0]["preview"]
    );
    assert!(
        table.get("cells_truncated").is_none() && table.get("cut_cells").is_none(),
        "{table}"
    );
    let cells = table["cells"].as_array().unwrap();
    assert_eq!(cells.len(), 7);
    assert!(cells.iter().all(|r| r.as_array().unwrap().len() == 8));
    assert_eq!(cells[6][0], "Nile");
    assert_eq!(cells[6][7], long.as_str());
    // Everything else is the compact inspection's.
    let mut without = full.clone();
    without["document"]["tables"][0]
        .as_object_mut()
        .unwrap()
        .remove("cells");
    assert_eq!(without, compact);

    // The whole cell is its `expect_text`.
    let ops = json!({ "base_hash": full["base_hash"], "ops": [
        { "op": "docx_set_table_cell_text", "block_index": 1, "row": 6, "col": 7, "expect_text": cells[6][7], "new_text": "short" },
    ] });
    let (out, _) = api::apply_operations_json(&bytes, &ops.to_string()).unwrap();
    let again = parse(&api::inspect_document_full_json(&out).unwrap());
    assert_eq!(again["document"]["tables"][0]["cells"][6][7], "short");
    assert_eq!(again["document"]["tables"][0]["cells"][6][0], "Nile");
}

#[test]
fn a_cell_cut_for_the_editor_is_named_read_only() {
    let blank = api::create_blank("docx").unwrap();
    let ops = json!([
        { "op": "docx_insert_table", "after_block": 0, "rows": 2, "cols": 2 },
        { "op": "docx_set_table_cell_text", "block_index": 1, "row": 1, "col": 0, "expect_text": "", "new_text": "é".repeat(8197) },
        { "op": "docx_set_table_cell_text", "block_index": 1, "row": 1, "col": 1, "expect_text": "", "new_text": "ش".repeat(8192) },
    ]);
    let (bytes, _) = api::apply_operations_json(&blank, &ops.to_string()).unwrap();
    let full = parse(&api::inspect_document_full_json(&bytes).unwrap());
    let table = &full["document"]["tables"][0];
    assert_eq!(table["cells_truncated"], true);
    assert_eq!(table["cut_cells"], json!([[1, 0]]));
    assert_eq!(table["cells"][1][0].as_str().unwrap().chars().count(), 8192);
    assert_eq!(table["cells"][1][1], "ش".repeat(8192).as_str());
    let compact = parse(&api::inspect_document_json(&bytes).unwrap());
    let table = &compact["document"]["tables"][0];
    assert!(
        table.get("cut_cells").is_none() && table.get("cells").is_none(),
        "{table}"
    );
}
