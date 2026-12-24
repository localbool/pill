//! An interactive card's `action_schema`: the JSON Schema (draft 2020-12)
//! every `POST /action` body is held to, in full ([`jsonschema`]).
//!
//! - **Checked when the card is made** ([`schema_ok`]): at most
//!   [`SCHEMA_BYTES_MOST`] and [`SCHEMA_DEPTH_MOST`] deep, a JSON object,
//!   draft 2020-12 (a `$schema` naming another is refused), valid against
//!   its meta-schema, and every `$ref` found within it.
//! - **Nothing fetched.** References resolve within the schema alone: one
//!   to anywhere else (`https:`, `file:`, a remote `$id`'s base) is refused,
//!   never retrieved, so an agent's schema never makes the hub reach out.
//! - **Linear-time patterns.** `pattern` and `patternProperties` run on
//!   the `regex` engine, size-limited, never a backtracking one: a body a
//!   card's visitor posts cannot make a pattern run away. A pattern only a
//!   backtracking engine reads (look-around, back-references) is refused
//!   when the card is made.
//! - **Bounded bodies.** What is checked is already held to
//!   `ACTION_BODY_MOST`, its depth and its strings (`http.rs`).
//! - **Paid for first, off the runtime.** A public `POST /action` takes its
//!   card's rate limit before anything is checked, and the check (one
//!   compile, one validation) runs on a blocking thread (`Cards::blocking`).

use jsonschema::{PatternOptions, Validator};
use serde_json::Value;

/// The most bytes an `action_schema` takes, as JSON.
pub const SCHEMA_BYTES_MOST: usize = 16 * 1024;
/// The deepest an `action_schema` nests.
pub const SCHEMA_DEPTH_MOST: usize = 32;
/// A compiled pattern's size, and its lazy DFA's cache, at most: room for
/// what an action's field is held to, not for a grammar.
const PATTERN_BYTES_MOST: usize = 32 * 1024;
const PATTERN_DFA_BYTES_MOST: usize = 256 * 1024;
/// The most characters of why an action does not fit, as told.
const WHY_MOST: usize = 300;

/// The meta-schema an `action_schema` may name as its `$schema`.
const DRAFT_2020_12: [&str; 2] = ["https://json-schema.org/draft/2020-12/schema", "https://json-schema.org/draft/2020-12/schema#"];

fn depth_ok(value: &Value, depth: usize) -> bool {
    if depth > SCHEMA_DEPTH_MOST {
        return false;
    }
    match value {
        Value::Array(items) => items.iter().all(|v| depth_ok(v, depth + 1)),
        Value::Object(map) => map.values().all(|v| depth_ok(v, depth + 1)),
        _ => true,
    }
}

fn compile(schema: &Value) -> Result<Validator, String> {
    jsonschema::draft202012::options()
        .offline()
        .with_pattern_options(PatternOptions::regex().size_limit(PATTERN_BYTES_MOST).dfa_size_limit(PATTERN_DFA_BYTES_MOST))
        .build(schema)
        .map_err(|err| clip(&format!("`action_schema` is not a JSON Schema the hub can check: {}", err.masked())))
}

/// Whether `schema` is an `action_schema` a card may carry.
pub fn schema_ok(schema: &Value) -> Result<(), String> {
    checked(schema).map(|_| ())
}

/// `schema` held to its bounds and compiled, once.
fn checked(schema: &Value) -> Result<Validator, String> {
    let Some(object) = schema.as_object() else { return Err("`action_schema` is a JSON Schema object".into()) };
    if serde_json::to_vec(schema).map(|b| b.len()).unwrap_or(usize::MAX) > SCHEMA_BYTES_MOST {
        return Err(format!("`action_schema` is at most {} KiB", SCHEMA_BYTES_MOST / 1024));
    }
    if !depth_ok(schema, 0) {
        return Err(format!("`action_schema` nests at most {SCHEMA_DEPTH_MOST} deep"));
    }
    if let Some(named) = object.get("$schema") {
        if !named.as_str().is_some_and(|n| DRAFT_2020_12.contains(&n)) {
            return Err("`action_schema` is JSON Schema draft 2020-12: leave out `$schema`, or name that draft".into());
        }
    }
    compile(schema)
}

/// Whether an action fits its card's schema: always a JSON object, and
/// with a schema, one it accepts.
pub fn action_fits(payload: &Value, schema: Option<&Value>) -> Result<(), String> {
    if !payload.is_object() {
        return Err("an action is a JSON object".into());
    }
    let Some(schema) = schema else { return Ok(()) };
    // Checked again, not trusted: a card kept before the check was made.
    let validator = checked(schema).map_err(|_| "this card's actions cannot be checked: its owner must make it again".to_owned())?;
    match validator.validate(payload) {
        Ok(()) => Ok(()),
        Err(err) => {
            let at = err.instance_path().to_string();
            let why = err.masked().to_string();
            Err(clip(&if at.is_empty() { format!("the action does not fit: {why}") } else { format!("the action does not fit at `{at}`: {why}") }))
        }
    }
}

fn clip(text: &str) -> String {
    match text.char_indices().nth(WHY_MOST) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn poll() -> Value {
        json!({
            "type": "object",
            "required": ["choice"],
            "properties": {
                "choice": { "enum": ["yes", "no"] },
                "note": { "type": "string", "maxLength": 20, "pattern": "^[a-z ]*$" },
                "name": { "type": "string", "pattern": "^[A-Za-z][A-Za-z .'-]{0,63}$" },
                "votes": { "type": "array", "items": { "$ref": "#/$defs/vote" }, "maxItems": 3 }
            },
            "$defs": { "vote": { "type": "integer", "minimum": 1, "maximum": 5 } },
            "additionalProperties": false
        })
    }

    #[test]
    fn an_action_is_held_to_its_schema_in_full() {
        let schema = poll();
        schema_ok(&schema).unwrap();
        action_fits(&json!({ "choice": "yes", "note": "fine by me", "votes": [1, 5], "name": "Zoe O'Neil" }), Some(&schema)).unwrap();
        // What the old checks (required, additionalProperties, a property's
        // `type`) let through: an enum, a length, a pattern, a `$ref`'d item,
        // a count.
        for bad in [
            json!({ "choice": "maybe" }),
            json!({ "choice": "yes", "note": "x".repeat(21) }),
            json!({ "choice": "yes", "note": "NO SHOUTING" }),
            json!({ "choice": "yes", "votes": [9] }),
            json!({ "choice": "yes", "votes": [1, 2, 3, 4] }),
            json!({ "choice": "yes", "extra": 1 }),
            json!({ "choice": "yes", "name": " leading space" }),
            json!({}),
        ] {
            assert!(action_fits(&bad, Some(&schema)).is_err(), "{bad}");
        }
        assert_eq!(action_fits(&json!(["yes"]), Some(&schema)).unwrap_err(), "an action is a JSON object");
        assert_eq!(action_fits(&json!("yes"), None).unwrap_err(), "an action is a JSON object");
        action_fits(&json!({ "anything": [1] }), None).unwrap();
    }

    #[test]
    fn why_an_action_does_not_fit_says_where_and_is_clipped() {
        let schema = poll();
        let why = action_fits(&json!({ "choice": "yes", "votes": [1, 9] }), Some(&schema)).unwrap_err();
        assert!(why.contains("/votes/1"), "{why}");
        let long = json!({ "type": "object", "properties": { "k": { "enum": (0..400).map(|n| format!("value-{n}")).collect::<Vec<_>>() } } });
        schema_ok(&long).unwrap();
        let why = action_fits(&json!({ "k": "nope" }), Some(&long)).unwrap_err();
        assert!(why.chars().count() <= WHY_MOST + 1, "{}", why.len());
    }

    #[test]
    fn a_schema_is_refused_that_reaches_out_or_runs_away() {
        for (schema, says) in [
            (json!({ "$ref": "https://example.com/schema.json" }), "not a JSON Schema the hub can check"),
            (json!({ "$id": "https://example.com/root.json", "properties": { "a": { "$ref": "other.json" } } }), "not a JSON Schema the hub can check"),
            (json!({ "$ref": "file:///etc/passwd" }), "not a JSON Schema the hub can check"),
            (json!({ "$ref": "#/$defs/missing" }), "not a JSON Schema the hub can check"),
            (json!({ "properties": { "a": { "type": "strnig" } } }), "not a JSON Schema the hub can check"),
            // A back-reference needs a backtracking engine: refused.
            (json!({ "properties": { "a": { "type": "string", "pattern": "^(a+)\\1$" } } }), "not a JSON Schema the hub can check"),
            (json!({ "$schema": "http://json-schema.org/draft-07/schema#" }), "draft 2020-12"),
            (json!(true), "a JSON Schema object"),
            (json!({ "description": "x".repeat(SCHEMA_BYTES_MOST) }), "at most 16 KiB"),
        ] {
            let why = schema_ok(&schema).unwrap_err();
            assert!(why.contains(says), "{schema}: {why}");
        }
        let mut deep = json!({ "type": "object" });
        for _ in 0..SCHEMA_DEPTH_MOST {
            deep = json!({ "properties": { "a": deep } });
        }
        assert!(schema_ok(&deep).unwrap_err().contains("nests at most"));
        // A pattern past the compiled-size limit: refused when made.
        let huge = json!({ "properties": { "a": { "type": "string", "pattern": "^([a-z]{100}){100}$" } } });
        assert!(schema_ok(&huge).unwrap_err().contains("not a JSON Schema the hub can check"));
        schema_ok(&json!({ "$schema": DRAFT_2020_12[0], "type": "object" })).unwrap();
    }

    #[test]
    fn a_pattern_runs_in_linear_time() {
        // Catastrophic for a backtracking engine on a 2 KiB string; the
        // `regex` engine reads it once.
        let schema = json!({ "type": "object", "properties": { "s": { "type": "string", "pattern": "^(a|a)*$" } } });
        schema_ok(&schema).unwrap();
        let start = std::time::Instant::now();
        let s = format!("{}b", "a".repeat(2047));
        assert!(action_fits(&json!({ "s": s }), Some(&schema)).is_err());
        assert!(start.elapsed() < std::time::Duration::from_secs(2), "{:?}", start.elapsed());
    }

    #[test]
    fn a_card_kept_with_a_schema_the_hub_cannot_check_takes_no_actions() {
        let bad = json!({ "$ref": "https://example.com/x.json" });
        assert_eq!(action_fits(&json!({}), Some(&bad)).unwrap_err(), "this card's actions cannot be checked: its owner must make it again");
    }
}
