//! The open session format, as the hub takes it in a batch: what a client
//! uploads to bring past work into Memory (`memory.import_sessions`), and
//! what it is told is on the connected machines to import from
//! (`memory.detect`).
//!
//! The format itself is `docs/sessions-format.md`: one file per session,
//! named `<id>.session.jsonl`, UTF-8, one JSON object on each line. The
//! first line is the session; every later line is one entry. These are its
//! canonical version, its schema and an example, in one place, and the
//! bounds an upload is held to.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The version of the format a file's first line names (`pill_session`).
pub const OPEN_SESSION_VERSION: u64 = 1;
/// What every session file's name ends in.
pub const OPEN_SESSION_SUFFIX: &str = ".session.jsonl";

/// The most files one upload carries.
pub const IMPORT_FILES_MOST: usize = 100;
/// The most bytes one file may be.
pub const IMPORT_FILE_BYTES_MOST: usize = 8 << 20;
/// The most bytes one upload carries, every file together: under what one
/// message to the hub may be.
pub const IMPORT_BATCH_BYTES_MOST: usize = 12 << 20;
/// The most bytes one line may be.
pub const IMPORT_LINE_BYTES_MOST: usize = 1 << 20;
/// The most problems told for one file; past them, how many more.
pub const IMPORT_PROBLEMS_MOST: usize = 20;
/// The longest a session's `id` may be.
pub const OPEN_SESSION_ID_MOST: usize = 200;

/// An example session, as a file holds it.
pub const OPEN_SESSION_EXAMPLE: &str = r#"{"pill_session": 1, "id": "2026-03-04-gateway-fix", "title": "Client address in the proxy", "started_at": "2026-03-04T09:12:00Z", "ended_at": "2026-03-04T10:40:00Z", "tool": "the program it was done in", "model": "the model it ran on", "folder": "/where/it/worked"}
{"from": "person", "text": "Why does the gateway log the proxy's address?", "at": "2026-03-04T09:12:00Z"}
{"from": "agent", "thinking": "The header is read after the proxy rewrites it."}
{"from": "agent", "action": "Ran the tests", "tool": "shell", "input": "go test ./gateway", "output": "FAIL ...", "failed": true}
{"from": "agent", "text": "It reads the wrong header. The fix is two lines."}
{"from": "other", "name": "Reviewer", "text": "Checked."}
{"note": "Compacted", "text": "What it went on from."}
"#;

/// The schema of one line, as JSON Schema: the first line is a `session`,
/// every later one an `entry`.
pub const OPEN_SESSION_SCHEMA: &str = r##"{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "pill.dev open session format, version 1",
  "$defs": {
    "time": { "type": "string", "description": "RFC 3339, with a zone" },
    "session": {
      "type": "object",
      "required": ["pill_session", "id"],
      "properties": {
        "pill_session": { "const": 1 },
        "id": { "type": "string", "minLength": 1, "maxLength": 200 },
        "title": { "type": "string" },
        "started_at": { "$ref": "#/$defs/time" },
        "ended_at": { "$ref": "#/$defs/time" },
        "tool": { "type": "string" },
        "model": { "type": "string" },
        "folder": { "type": "string" },
        "group": { "type": "string" },
        "parent": { "type": "string" }
      }
    },
    "entry": {
      "type": "object",
      "oneOf": [
        { "required": ["note"], "properties": { "note": { "type": "string" }, "text": { "type": "string" } } },
        {
          "required": ["from"],
          "anyOf": [{ "required": ["text"] }, { "required": ["thinking"] }, { "required": ["action"] }],
          "properties": {
            "from": { "enum": ["person", "agent", "other"] },
            "name": { "type": "string", "description": "who it was, needed for `other`" },
            "text": { "type": "string" },
            "thinking": { "type": "string" },
            "action": { "type": "string" },
            "tool": { "type": "string" },
            "input": { "type": "string" },
            "output": { "type": "string" },
            "failed": { "type": "boolean" },
            "files": { "type": "array", "items": { "type": "string" } }
          }
        }
      ],
      "properties": { "at": { "$ref": "#/$defs/time" } }
    }
  }
}"##;

/// One file of an upload.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ImportFile {
    /// Its name, ending in `.session.jsonl`.
    pub name: String,
    /// All it holds, as UTF-8 text.
    pub text: String,
}

/// `memory.import_sessions`: session files in the open format, checked
/// line by line; each is taken whole or not at all.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct MemoryImportArgs {
    pub files: Vec<ImportFile>,
}

/// `memory.detect`: the harnesses on the connected machines and the past
/// sessions each keeps.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct MemoryDetectArgs {
    /// Look again on every connected machine, rather than give the last
    /// look kept.
    #[serde(default)]
    pub fresh: bool,
}

/// How one file of an upload went.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ImportedFile {
    pub name: String,
    /// Taken into Memory.
    pub accepted: bool,
    /// The session's id, when its first line gave one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// How many entries it holds.
    #[serde(default)]
    pub entries: u64,
    /// What is wrong with it, line by line (`line 3: ...`), when refused.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub problems: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_schema_and_the_example_are_json_and_agree_on_the_version() {
        let schema: serde_json::Value = serde_json::from_str(OPEN_SESSION_SCHEMA).expect("the schema is JSON");
        assert_eq!(schema["$defs"]["session"]["properties"]["pill_session"]["const"], OPEN_SESSION_VERSION);
        let mut lines = OPEN_SESSION_EXAMPLE.lines();
        let head: serde_json::Value = serde_json::from_str(lines.next().unwrap()).unwrap();
        assert_eq!(head["pill_session"], OPEN_SESSION_VERSION);
        for line in lines {
            let entry: serde_json::Value = serde_json::from_str(line).expect("each line is JSON");
            assert!(entry.get("from").is_some() || entry.get("note").is_some(), "{line}");
        }
        const { assert!(IMPORT_FILE_BYTES_MOST <= IMPORT_BATCH_BYTES_MOST) };
    }
}
