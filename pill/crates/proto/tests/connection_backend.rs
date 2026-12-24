//! An integration's backend: a reader script, a CLI or an MCP server. Rows
//! and commands written before it existed still read, as readers.
//!
//! Run with `cargo test -p pill-proto --test connection_backend`.

use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

fn id() -> ConnectionId {
    ConnectionId::parse("con_01M9A5T4XQ0S44Q5BAK8ENDVZC").unwrap()
}

fn row(backend: ConnectionBackend) -> Connection {
    Connection {
        id: id(),
        name: "Team chat".into(),
        reader: Reader {
            versions: vec![ReaderVersion {
                number: 1,
                blob: "blob:reader-1".into(),
                by: Actor::Hub,
                at: 1,
            }],
            runs_on: RunsOn::Kind { kind: "any".into() },
        },
        backend,
        summary: None,
        use_when: None,
        last_checked: None,
        last_reason: None,
        declares: Declares::default(),
        credential: None,
        made_by: None,
        state: ConnectionState::Test,
        reach: Reach::everywhere(),
        kind: None,
        rev: Revision(3),
        created_rev: Revision(3),
    }
}

/// A row kept before backends: none of the new fields are there.
#[test]
fn a_legacy_connection_row_reads_as_a_reader() {
    let mut value = serde_json::to_value(row(ConnectionBackend::Reader)).unwrap();
    let object = value.as_object_mut().unwrap();
    for key in ["backend", "summary", "last_checked", "last_reason"] {
        object.remove(key);
    }
    assert!(!object.contains_key("backend"));
    let read: Connection = serde_json::from_value(value).unwrap();
    assert_eq!(read.backend, ConnectionBackend::Reader);
    assert_eq!(read.summary, None);
    assert_eq!(read.last_checked, None);
    assert_eq!(read.last_reason, None);
    assert_eq!(read, row(ConnectionBackend::Reader));
}

/// Unset optional fields are left out; a reader's backend is tagged.
#[test]
fn a_reader_row_writes_its_backend_and_nothing_unset() {
    let value = serde_json::to_value(row(ConnectionBackend::Reader)).unwrap();
    assert_eq!(value["backend"], json!({ "type": "reader" }));
    for key in ["summary", "last_checked", "last_reason"] {
        assert!(value.get(key).is_none(), "{key} is left out when unset");
    }
}

#[test]
fn cli_and_mcp_backends_round_trip() {
    let cli = ConnectionBackend::Cli {
        program: "tool".into(),
        health_cmd: vec!["tool".into(), "status".into()],
        skill: Some("tool-skill".into()),
    };
    let mcp = ConnectionBackend::Mcp {
        server: "docs".into(),
        health_tool: None,
    };
    let value = serde_json::to_value(&cli).unwrap();
    assert_eq!(
        value,
        json!({ "type": "cli", "program": "tool", "health_cmd": ["tool", "status"], "skill": "tool-skill" })
    );
    assert_eq!(serde_json::from_value::<ConnectionBackend>(value).unwrap(), cli);
    let value = serde_json::to_value(&mcp).unwrap();
    assert_eq!(value, json!({ "type": "mcp", "server": "docs" }));
    assert_eq!(serde_json::from_value::<ConnectionBackend>(value).unwrap(), mcp);
    // A CLI named with no probe and no skill.
    let bare: ConnectionBackend = serde_json::from_value(json!({ "type": "cli", "program": "tool" })).unwrap();
    assert_eq!(
        bare,
        ConnectionBackend::Cli {
            program: "tool".into(),
            health_cmd: Vec::new(),
            skill: None
        }
    );

    let mut with = row(cli.clone());
    with.summary = Some("Reads the team chat".into());
    with.last_checked = Some(42);
    with.last_reason = Some("signed out".into());
    let value = serde_json::to_value(&with).unwrap();
    assert_eq!(serde_json::from_value::<Connection>(value).unwrap(), with);
}

/// `connection.make` and `connection.update` as sent before backends, and
/// a CLI's make that names no reader and no declares.
#[test]
fn connection_commands_read_with_and_without_backends() {
    let legacy: ConnectionMake = serde_json::from_value(json!({
        "name": "Team chat",
        "reader": "blob:reader-1",
        "runs_on": { "on": "kind", "kind": "any" },
        "declares": { "reads": [{ "what": "#launch" }] },
    }))
    .unwrap();
    assert_eq!(legacy.backend, ConnectionBackend::Reader);
    assert_eq!(legacy.summary, None);
    assert_eq!(legacy.reach, None);

    let cli: ConnectionMake = serde_json::from_value(json!({
        "name": "Tool",
        "runs_on": { "on": "kind", "kind": "any" },
        "backend": { "type": "cli", "program": "tool" },
        "summary": "Runs the tool",
    }))
    .unwrap();
    assert_eq!(cli.reader, "");
    assert_eq!(cli.declares, Declares::default());
    assert!(cli.declares.health, "a CLI that leaves out declares still answers health");
    assert!(matches!(cli.backend, ConnectionBackend::Cli { .. }));

    let update: ConnectionUpdate = serde_json::from_value(json!({ "connection": id().to_string() })).unwrap();
    assert_eq!(update.reader, "");
    assert_eq!(update.backend, None);
    assert_eq!(update.summary, None);

    // As a command, by its name.
    let command: Value = json!({
        "name": "connection.make",
        "args": { "name": "Docs", "runs_on": { "on": "kind", "kind": "any" }, "backend": { "type": "mcp", "server": "docs" } },
    });
    let command: Command = serde_json::from_value(command).unwrap();
    assert!(matches!(command, Command::ConnectionMake(ConnectionMake { backend: ConnectionBackend::Mcp { .. }, .. })));
}

/// Integrations Part 2A: plain words on when to use an integration. A row,
/// a make and an update written before them still read, with none; set,
/// they round-trip; unset, they are left out.
#[test]
fn use_when_reads_from_before_and_round_trips() {
    // A row from before: no `use_when` key at all.
    let value = serde_json::to_value(row(ConnectionBackend::Reader)).unwrap();
    assert!(value.get("use_when").is_none(), "unset, it is left out");
    let read: Connection = serde_json::from_value(value).unwrap();
    assert_eq!(read.use_when, None);

    let mut set = row(ConnectionBackend::Cli { program: "tool".into(), health_cmd: Vec::new(), skill: None });
    set.use_when = Some("Use it over the web search for tickets; only when asked for drafts".into());
    let value = serde_json::to_value(&set).unwrap();
    assert_eq!(value["use_when"], json!("Use it over the web search for tickets; only when asked for drafts"));
    assert_eq!(serde_json::from_value::<Connection>(value).unwrap(), set);

    // A make and an update from an older client.
    let make: ConnectionMake = serde_json::from_value(json!({
        "name": "Tool",
        "runs_on": { "on": "kind", "kind": "any" },
        "backend": { "type": "cli", "program": "tool" },
        "summary": "Files tickets"
    }))
    .unwrap();
    assert_eq!(make.use_when, None);
    assert!(serde_json::to_value(&make).unwrap().get("use_when").is_none());
    let update: ConnectionUpdate = serde_json::from_value(json!({ "connection": id(), "summary": "Files tickets" })).unwrap();
    assert_eq!(update.use_when, None, "left out: kept as it is");

    // With it: round-trips, and empty (a clear) stays empty.
    let make = ConnectionMake { use_when: Some("Only when asked".into()), ..make };
    let value = serde_json::to_value(&make).unwrap();
    assert_eq!(value["use_when"], json!("Only when asked"));
    assert_eq!(serde_json::from_value::<ConnectionMake>(value).unwrap(), make);
    for words in ["Prefer it for tickets", ""] {
        let update = ConnectionUpdate { use_when: Some(words.into()), ..update.clone() };
        let value = serde_json::to_value(&update).unwrap();
        assert_eq!(value["use_when"], json!(words));
        assert_eq!(serde_json::from_value::<ConnectionUpdate>(value).unwrap(), update);
    }
    // As a command, too.
    let command: Command = serde_json::from_value(json!({
        "name": "connection.update",
        "args": { "connection": id(), "use_when": "Prefer it for tickets" }
    }))
    .unwrap();
    let Command::ConnectionUpdate(update) = command else { panic!("an update") };
    assert_eq!(update.use_when.as_deref(), Some("Prefer it for tickets"));
}
