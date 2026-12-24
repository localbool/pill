//! `item.park` and `wake.set` tell a model, in their descriptions, that at
//! least one of their time and `event` is required and that with both,
//! whichever comes first wins: a park or a wake with neither is refused,
//! and the schema alone (neither field required) never said so. Each time
//! field gives its unit, and `item.park`'s fields repeat the rule (the
//! Hive's tool list has no room for `wake.set`'s to).
//!
//! Run with `cargo test -p pill-proto --test item_park_schema`.

use pill_proto::command::{registry, CommandSpec};
use serde_json::Value;

/// A command whose time field (`time`) or `event` must be given.
struct TimeOrEvent {
    name: &'static str,
    target: &'static str,
    time: &'static str,
}

const PARK: TimeOrEvent = TimeOrEvent { name: "item.park", target: "item", time: "until" };
const WAKE: TimeOrEvent = TimeOrEvent { name: "wake.set", target: "target", time: "due_at" };

fn spec(command: &TimeOrEvent) -> CommandSpec {
    registry()
        .into_iter()
        .find(|spec| spec.name == command.name)
        .unwrap_or_else(|| panic!("{} is in the registry", command.name))
}

/// The text as a model reads it: one line, case aside (schemars may keep
/// a doc comment's line breaks).
fn read(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Names the other field, and says at least one is required. A field's own
/// doc says "this" for itself.
fn says_at_least_one_is_required(text: &str, names: &[&str]) -> bool {
    let text = read(text);
    names.iter().all(|name| text.contains(&format!("`{name}`"))) && text.contains("at least") && text.contains("required")
}

fn description_says_time_or_event_is_required(command: &TimeOrEvent) {
    let spec = spec(command);
    let text = spec.description;
    assert!(says_at_least_one_is_required(text, &[command.time, "event"]), "{}: {text}", command.name);
    assert!(read(text).contains("whichever comes first"), "{}: {text}", command.name);
    assert!(!text.contains('\n'), "{}: {text}", command.name);
}

fn time_and_event_each_say_one_of_them_is_required(command: &TimeOrEvent) {
    let spec = spec(command);
    let properties = spec.args["properties"].as_object().expect("an object's properties");
    for (field, other) in [(command.time, "event"), ("event", command.time)] {
        let description = properties[field]["description"].as_str().unwrap_or_default();
        assert!(says_at_least_one_is_required(description, &[other]), "{} {field}: {description:?}", command.name);
    }
    let time = properties[command.time]["description"].as_str().unwrap_or_default();
    assert!(read(time).contains("epoch milliseconds"), "{} {}: {time:?}", command.name, command.time);
}

fn schema_keeps_its_fields_and_only_the_target_is_required(command: &TimeOrEvent, fields: &[&str]) {
    let spec = spec(command);
    let properties = spec.args["properties"].as_object().expect("an object's properties");
    for field in fields {
        assert!(properties.contains_key(*field), "{} {field} missing: {}", command.name, spec.args);
    }
    // Kept in words, not a top-level `anyOf`: tool inputs with one are
    // refused by some model APIs.
    assert_eq!(spec.args["required"], Value::from(vec![command.target]), "{}", command.name);
    for keyword in ["anyOf", "oneOf", "allOf"] {
        assert!(spec.args.get(keyword).is_none(), "{} {keyword}: {}", command.name, spec.args);
    }
}

#[test]
fn description_says_until_or_event_is_required() {
    description_says_time_or_event_is_required(&PARK);
    assert!(spec(&PARK).description.contains("epoch ms"), "{}", spec(&PARK).description);
}

#[test]
fn until_and_event_each_say_one_of_them_is_required() {
    time_and_event_each_say_one_of_them_is_required(&PARK);
}

#[test]
fn schema_keeps_its_fields_and_only_item_is_required() {
    schema_keeps_its_fields_and_only_the_target_is_required(&PARK, &["item", "until", "event", "epoch"]);
}

#[test]
fn wake_set_description_says_due_at_or_event_is_required() {
    description_says_time_or_event_is_required(&WAKE);
}

#[test]
fn wake_set_due_at_says_its_unit() {
    let spec = spec(&WAKE);
    let due_at = spec.args["properties"]["due_at"]["description"].as_str().unwrap_or_default();
    assert!(read(due_at).contains("epoch milliseconds"), "due_at: {due_at:?}");
}

#[test]
fn wake_set_schema_keeps_its_fields_and_only_target_is_required() {
    schema_keeps_its_fields_and_only_the_target_is_required(&WAKE, &["id", "target", "due_at", "event"]);
}
