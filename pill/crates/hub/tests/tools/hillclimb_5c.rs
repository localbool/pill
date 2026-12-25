//! Hill-Climb Wave 5C: the tools it changes keep to their schema gates.
//! `items_closed` is at most 1,050 B of input; `project_check_in_state`
//! and `project_set_check_in_ledger` grow by nothing over what they were
//! (the ledger's bounds are said in its words, never as `maxLength`, which
//! Pi's Ajv would refuse a call over instead of the hub cutting it);
//! `job_start` takes no `thread` as required.
//!
//! Run with `cargo test -p pill-hub --test hillclimb_5c -- --nocapture`.

use pill_hub::tools::{offered, read_tools};
use pill_proto::wire::ToolSpec;
use serde_json::{json, Value};

fn bytes(value: &Value) -> usize {
    serde_json::to_vec(value).unwrap().len()
}

/// What the model is sent of one tool: its name, description and input.
fn sent(tool: &ToolSpec) -> usize {
    bytes(&json!({ "name": tool.name, "description": tool.description, "input": tool.input }))
}

fn tools() -> Vec<ToolSpec> {
    offered(None).into_iter().map(|(tool, _)| tool).chain(read_tools(None).into_iter().map(|(tool, _)| tool)).collect()
}

/// Each tool as sent before Wave 5C, on the `origin/main` it is applied
/// onto (`d2311868`; measured by this test there in
/// `job_01MAP1JE92KN0JX4X8W4Z0ZSYK`, Wave 5C growing neither): the
/// ceilings the two check-in tools keep to.
const BEFORE: &[(&str, usize)] = &[("project_check_in_state", 991), ("project_set_check_in_ledger", 2_036)];

#[test]
fn wave_5c_tools_keep_to_their_schema_gates() {
    let all = tools();
    let find = |name: &str| all.iter().find(|tool| tool.name == name).unwrap_or_else(|| panic!("`{name}` is no tool"));
    for name in ["items_closed", "project_check_in_state", "project_set_check_in_ledger", "job_start"] {
        let tool = find(name);
        eprintln!("WAVE5C {name}: input {} B, sent {} B", bytes(&tool.input), sent(tool));
    }
    let closed = find("items_closed");
    assert!(bytes(&closed.input) <= 1_050, "`items_closed` input is {} B", bytes(&closed.input));
    for (name, before) in BEFORE {
        assert!(sent(find(name)) <= *before, "`{name}` is {} B as sent, over the {before} B it was", sent(find(name)));
    }
    let ledger = find("project_set_check_in_ledger");
    assert!(!ledger.input.to_string().contains("maxLength"), "{}", ledger.input);
    let words = format!("{}{}", ledger.description, ledger.input);
    for bound in ["<=200", "<=240", "<=160"] {
        assert!(words.contains(bound), "the ledger says no {bound}: {words}");
    }

    let job = find("job_start");
    assert!(job.input["properties"].get("thread").is_some(), "{}", job.input);
    assert!(job.input["properties"].get("id").is_none(), "{}", job.input);
    let required: Vec<&str> = job.input["required"].as_array().map(|r| r.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    assert_eq!(required, ["command"], "{}", job.input);
}
