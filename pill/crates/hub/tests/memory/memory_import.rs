//! Bringing past work into Memory: `memory.detect` says, machine by
//! machine, which harnesses there are and the past sessions each keeps;
//! `memory.import_sessions` takes session files in the open format, checks
//! them line by line, keeps those right where Memory searches them, and
//! says what is wrong with the rest. Both are a member's.
//!
//! Run with `cargo test -p pill-hub --test memory memory_import::`.

use crate::common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{FolderFound, FoundFrame, HarnessFound};
use serde_json::{json, Value};

/// The most a step is given: a safety net for a machine under load, never
/// a measure of anything. Each wait ends on the event it waits for.
const AT_MOST: Duration = Duration::from_secs(60);

fn read(client: &mut Client, name: &str, args: Value) -> Result<Value, Value> {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    if answer["ok"] == true {
        Ok(answer["result"].clone())
    } else {
        Err(answer)
    }
}

const SESSION: &str = "{\"pill_session\": 1, \"id\": \"proxy-fix\", \"title\": \"Client address in the proxy\", \"started_at\": \"2026-03-04T09:12:00Z\", \"tool\": \"an editor\"}\n{\"from\": \"person\", \"text\": \"Why does the gateway log the proxy's address?\"}\n{\"from\": \"agent\", \"text\": \"It reads the forwarded header too late.\"}\n";

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn past_sessions_are_found_on_the_machines_and_uploaded_files_are_checked_and_kept() {
    let scratch = Scratch::new("memory-import");
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_TICK_MS", "100")]);
    let mut client = hub.client();

    // An upload: one file right, one wrong on its third line, one not a
    // session file at all.
    let told = read(
        &mut client,
        "memory.import_sessions",
        json!({ "files": [
            { "name": "proxy-fix.session.jsonl", "text": SESSION },
            { "name": "broken.session.jsonl", "text": "{\"pill_session\": 1, \"id\": \"broken\"}\n{\"from\": \"person\", \"text\": \"hi\"}\n{\"from\": \"robot\", \"text\": \"beep\"}\n" },
            { "name": "notes.txt", "text": SESSION },
        ] }),
    )
    .expect("the upload is taken");
    assert_eq!((told["accepted"].as_u64(), told["refused"].as_u64()), (Some(1), Some(2)), "{told}");
    let files = told["files"].as_array().unwrap();
    assert_eq!(files[0]["accepted"], true, "{told}");
    assert_eq!(files[0]["entries"], 2, "{told}");
    assert_eq!(files[1]["accepted"], false);
    assert!(files[1]["problems"][0].as_str().unwrap().starts_with("line 3: `from`"), "{told}");
    assert!(files[2]["problems"][0].as_str().unwrap().contains(".session.jsonl"), "{told}");

    // What was kept is searched like any past session: by its title and by
    // what it says.
    let found = client.ask(json!({ "do": "sessions", "words": "forwarded header" }));
    assert_eq!(found["ok"], true, "{found}");
    let found = found["result"].as_array().unwrap().clone();
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0]["id"], "proxy-fix");
    assert_eq!(found[0]["title"], "Client address in the proxy");
    assert_eq!(found[0]["source"], "uploaded");
    assert_eq!(found[0]["ingested"], true);
    // And by Memory's own search.
    let recalled = read(&mut client, "recall.search", json!({ "query": "proxy" })).expect("Memory searches");
    assert!(recalled.to_string().contains("proxy-fix"), "{recalled}");

    // A malformed upload is refused whole, in words.
    let refused = read(&mut client, "memory.import_sessions", json!({ "files": [] })).unwrap_err();
    assert!(refused["error"].as_str().unwrap().contains("at least one"), "{refused}");

    // What the machines hold: a connected node is asked, and says which
    // harnesses it has and the sessions each keeps.
    let (id, key) = hub.pair("the laptop");
    let (node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    // The node answers every look it is asked for, as a real one does: the
    // one the hub asks a machine it has just met, unasked, as well as the
    // one `memory.detect` asks.
    let mut node = node.answering_looks(|_| {
        let claude = HarnessFound {
            harness: "claude-code".into(),
            installed: true,
            signed_in: Some(true),
            sessions: Some(FolderFound { folder: "~/.claude/projects".into(), exists: true, count: 12, bytes: 34_000, newest: Some(1_900_000_000_000), unreadable: None }),
            ..HarnessFound::default()
        };
        let codex = HarnessFound { harness: "codex".into(), installed: false, ..HarnessFound::default() };
        FoundFrame { harnesses: vec![claude, codex], at: 7, ..FoundFrame::default() }
    });
    tokio::task::block_in_place(|| wait("the laptop, connected", AT_MOST, || (client.get("nodes", json!({}))["nodes"][0]["connected"] == true).then_some(())));
    // The hub asks a machine it has just met what it has, unasked: that
    // look is answered before the test asks anything. (`memory.detect` may
    // still join it while the hub has yet to read the answer: either way,
    // what it says is what the node answered.)
    node.at_least(1, AT_MOST).await;
    let mut asker = hub.client();
    let detected = tokio::task::block_in_place(|| read(&mut asker, "memory.detect", json!({ "fresh": true }))).expect("memory.detect answers");
    assert_eq!(detected["sessions"], 12, "{detected}");
    assert_eq!(detected["bytes"], 34_000, "{detected}");
    assert_eq!(detected["uploaded"], 1, "{detected}");
    let machine = &detected["machines"][0];
    assert_eq!((machine["name"].as_str(), machine["connected"].as_bool()), (Some("the laptop"), Some(true)), "{detected}");
    assert_eq!(machine["harnesses"][0]["sessions"]["count"], 12, "{detected}");
    assert_eq!(machine["harnesses"][1]["installed"], false, "{detected}");
    assert_eq!(detected["format"]["version"], 1);
    assert_eq!(detected["format"]["suffix"], ".session.jsonl");
    assert!(detected["format"]["schema"]["$defs"]["entry"].is_object(), "{detected}");
    node.close().await;
}
