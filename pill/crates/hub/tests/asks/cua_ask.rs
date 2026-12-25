//! CUA Slice 6A, the tool surface: `ask_raise` offers a `computer_use` part
//! with no new tool, flat and within its 4 KB, its `permissions` typed as a
//! list; `reply_formats`' `ask_parts` gives its whole shape (`node`,
//! `what`, `permissions`) and says it is answered by itself once the
//! machine is ready; and a call as a model sends it reads as the part.
//!
//! Run with `cargo test -p pill-hub --test asks cua_ask::`.

use pill_hub::tools::offered;
use pill_proto::command::Command;
use pill_proto::{PartKind, PartSpec};
use serde_json::{json, Value};

fn ask_raise() -> (String, Value) {
    let (tool, _) = offered(None).into_iter().find(|(tool, _)| tool.name == "ask_raise").expect("ask_raise is offered");
    let bytes = serde_json::to_vec(&json!({ "name": tool.name, "description": tool.description, "input": tool.input })).unwrap().len();
    eprintln!("ask_raise as sent: {bytes} B");
    assert!(bytes <= 4_096, "ask_raise is {bytes} B as sent");
    (tool.description, tool.input)
}

/// No tool is added for it: `ask_raise` names the kind, says what it
/// needs, and types `permissions` as a list.
#[test]
fn ask_raise_offers_computer_use_flat_with_no_new_tool() {
    let tools: Vec<String> = offered(None).into_iter().map(|(tool, _)| tool.name).collect();
    assert!(!tools.iter().any(|name| name.contains("computer_use") && name != "ask_raise"), "no tool of its own: {tools:?}");
    let (_, input) = ask_raise();
    let items = &input["properties"]["parts"]["items"];
    let kinds = items["properties"]["kind"]["enum"].as_array().expect("kinds");
    assert!(kinds.iter().any(|kind| kind == "computer_use"), "{kinds:?}");
    assert_eq!(items["properties"]["permissions"]["type"], "array");
    assert_eq!(items["properties"]["permissions"]["items"]["type"], "string");
    assert!(items["properties"]["what"].is_object());
    let said = input.to_string();
    assert!(said.contains("computer_use(what)"), "what it needs is said: {said}");
    for never in ["\"oneOf\"", "\"$ref\"", "\"$defs\"", "\"additionalProperties\""] {
        assert!(!said.contains(never), "ask_raise says {never}");
    }
}

/// `reply_formats`' `ask_parts` gives its whole shape, with `what`
/// required, and how it is answered.
#[test]
fn reply_formats_gives_the_whole_computer_use_part() {
    let format = pill_proto::attach::reply_formats();
    let parts = &format["ask_parts"];
    assert_eq!(parts["needs"]["computer_use"], json!(["what"]));
    assert!(parts["examples"].as_array().unwrap().iter().any(|example| example["kind"] == "computer_use"));
    let how = parts["how"].as_str().unwrap();
    assert!(how.contains("`computer_use`") && how.contains("answered yes by itself"), "{how}");
    let whole = parts["part"].to_string();
    for field in ["\"node\"", "\"permissions\"", "\"computer_use\""] {
        assert!(whole.contains(field), "ask_parts lacks {field}");
    }
}

/// A call as a model makes it (flat, or with `permissions` as a list)
/// reads as the part, the machine left to the record.
#[test]
fn a_computer_use_part_reads_from_an_ask_raise_call() {
    let call = json!({
        "name": "ask.raise",
        "args": {
            "title": "Turn on computer use on the MacBook",
            "context": "The supplier's order form only works in a browser, so the agent needs the desktop on the MacBook.",
            "parts": [{ "kind": "computer_use", "what": "Fill in the order form in Safari", "permissions": ["automation"] }]
        }
    });
    let Command::AskRaise(raise) = serde_json::from_value::<Command>(call).expect("reads") else { panic!("not an ask") };
    assert_eq!(raise.parts.len(), 1);
    assert_eq!(raise.parts[0].spec.kind(), PartKind::ComputerUse);
    assert_eq!(
        raise.parts[0].spec,
        PartSpec::ComputerUse { node: None, what: "Fill in the order form in Safari".into(), permissions: vec!["automation".into()] }
    );
    assert!(pill_proto::check_parts(&raise.parts).is_empty());
}
