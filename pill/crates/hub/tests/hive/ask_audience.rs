//! Hill-Climb 13B: an ask's row, as a thread reads it, says `audience:
//! member` exactly when `ask.answer` refuses it to a Hive thread as the
//! member's own, brief and whole. The two are worked out apart (the row by
//! `projection::members_ask`, the refusal by the record's `answer_part`):
//! this holds them together, over every way an ask reaches the member.
//! The label rules out Hive, not the owner's own assistant thread: it reads
//! the same label and its answer is taken as the owner's.
//!
//! Run with `cargo test -p pill-hub --test hive ask_audience::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const CONTEXT: &str = "The page is ready to go out, and which of the two goes first changes what is built next.";

fn choice() -> Value {
    json!({ "id": "p1", "kind": "choice", "question": "Which one?", "options": [
        { "id": "a", "label": "First", "consequence": "The first goes out." },
        { "id": "b", "label": "Second", "consequence": "The second goes out." }
    ] })
}

/// Every open ask `client` reads in `view`, page after page: a thread's page
/// is held under a cap, which a few whole asks fill.
fn asks(client: &mut Client, view: &str) -> Vec<Value> {
    let mut rows = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..20 {
        let mut args = json!({ "collection": "asks", "view": view, "limit": 100 });
        if let Some(cursor) = &cursor {
            args["cursor"] = json!(cursor);
        }
        let read = client.get("read", json!({ "name": "record.rows", "args": args }));
        rows.extend(read["rows"].as_array().unwrap_or_else(|| panic!("no rows: {read}")).iter().cloned());
        if read["truncated"] == false {
            return rows;
        }
        cursor = Some(read["next_cursor"].as_str().unwrap_or_else(|| panic!("no cursor to read on: {read}")).to_owned());
    }
    panic!("asks never end: {rows:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_row_says_the_member_exactly_where_hive_is_refused_the_answer() {
    let scratch = Scratch::new("ask-audience");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.harness("a-harness");
    let project = member.created("project.create", json!({ "name": "Web" }));
    let hive = member.created("thread.create", json!({ "project": project, "title": "Hive", "harness": "a-harness" }));
    let mut as_hive = connect_thread(&hub, &ThreadId::parse(&hive).unwrap(), t0);
    let worker = as_hive.created("thread.create", json!({ "project": project, "title": "Worker", "harness": "a-harness" }));
    let mut as_worker = connect_thread(&hub, &ThreadId::parse(&worker).unwrap(), t0);
    // Only a role that writes outside raises a draft to send.
    let outward = member.created("role.create", json!({ "scope": { "kind": "project", "project": project }, "name": "Writes outward", "harness": "a-harness", "drafts_outward": true }));
    let writer = as_hive.created("thread.create", json!({ "project": project, "title": "Writer", "role": outward, "harness": "a-harness" }));
    let mut as_writer = connect_thread(&hub, &ThreadId::parse(&writer).unwrap(), t0);

    let raise = |by: &mut Client, title: &str, more: Value| -> String {
        let mut args = json!({ "title": title, "context": CONTEXT, "parts": [choice()] });
        for (key, value) in more.as_object().unwrap() {
            args[key] = value.clone();
        }
        let raised = by.done("ask.raise", args);
        raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask raised: {raised}")).to_owned()
    };
    let hives = raise(&mut as_worker, "Which page first?", json!({}));
    let members = [
        ("Hive's own", raise(&mut as_hive, "Which launch day?", json!({}))),
        ("one named to the member", raise(&mut as_worker, "Which headline?", json!({ "to": owner }))),
        ("a worker's draft", raise(&mut as_writer, "A note to Dana", json!({ "parts": [{ "id": "p1", "kind": "draft", "recipient": "Dana Reyes", "text": "The page is up.", "required": true }] }))),
        ("the member's, in the worker's thread", raise(&mut member, "Which color?", json!({ "thread": worker }))),
    ];
    let every: Vec<&String> = members.iter().map(|(_, ask)| ask).chain([&hives]).collect();

    // Read before any is answered: by Hive, and by the worker that asked.
    let mut said = Vec::new();
    for reader in [&mut as_hive, &mut as_worker] {
        for view in ["brief", "full"] {
            let rows = asks(reader, view);
            for ask in &every {
                let row = rows.iter().find(|row| row["id"] == ask.as_str()).unwrap_or_else(|| panic!("{view}: {ask} is not read: {rows:?}"));
                said.push(((*ask).clone(), row.get("audience").cloned(), row.get("for_hive").cloned()));
            }
        }
    }
    // The member's own rows are the record's, with no key of the hub's.
    let theirs = asks(&mut member, "full");
    assert!(theirs.len() >= every.len() && theirs.iter().all(|row| row.get("audience").is_none()), "{theirs:?}");
    assert!(member.ask_row(&members[0].1).get("audience").is_none(), "never kept in the record");

    // What Hive's answer to each comes to, and what its row said.
    let answers = |ask: &str| json!({ "ask": ask, "part": "p1", "value": { "kind": "chosen", "options": ["a"] } });
    for (what, ask) in &members {
        let refused = as_hive.cmd("ask.answer", answers(ask)).expect_err(what).to_string();
        assert!(refused.contains("member-only ask"), "{what}: {refused}");
        let rows: Vec<_> = said.iter().filter(|(id, ..)| id == ask).collect();
        assert!(rows.len() == 4 && rows.iter().all(|(_, audience, for_hive)| *audience == Some(json!("member")) && for_hive.is_none()), "{what}: {rows:?}");
    }

    // The owner's assistant (an assistant line makes its thread) reads the
    // same label, and answers those very asks for the owner; what was raised
    // to Hive is not its to answer.
    member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let workspace = member.get("row", json!({ "kind": "workspace", "id": pill_proto::WORKSPACE_KEY }));
    let assistant = workspace["row"]["assistant_thread"].as_str().unwrap_or_else(|| panic!("no assistant thread: {workspace}")).to_owned();
    let mut as_assistant = connect_thread(&hub, &ThreadId::parse(&assistant).unwrap(), t0);
    for view in ["brief", "full"] {
        let rows = asks(&mut as_assistant, view);
        let row = |ask: &str| rows.iter().find(|row| row["id"] == ask).unwrap_or_else(|| panic!("{view}: {ask} is not read: {rows:?}"));
        for (what, ask) in &members {
            assert_eq!(row(ask)["audience"], "member", "{view}, {what}: {}", row(ask));
        }
        assert!(row(&hives).get("audience").is_none(), "{view}: {}", row(&hives));
    }
    // The draft aside: it is sent or not, never chosen from.
    for (what, ask) in members.iter().filter(|(what, _)| *what != "a worker's draft") {
        as_assistant.cmd("ask.answer", answers(ask)).unwrap_or_else(|refused| panic!("{what}: the assistant answers it for the owner: {refused}"));
        let answer = member.ask_row(ask)["parts"][0]["answer"].clone();
        assert!(answer["by"] == json!(owner) && answer["through"] == "assistant", "{what}: {answer}");
    }
    let refused = as_assistant.cmd("ask.answer", answers(&hives)).expect_err("Hive's to answer").to_string();
    assert!(refused.contains("this ask is for Hive"), "{refused}");

    let rows: Vec<_> = said.iter().filter(|(id, ..)| *id == hives).collect();
    // Raised to a Hive thread of the project's, maybe one opened for it; any
    // of them may answer.
    assert!(rows.len() == 4 && rows.iter().all(|(_, audience, for_hive)| audience.is_none() && for_hive.as_ref().is_some_and(Value::is_string)), "{rows:?}");
    as_hive.cmd("ask.answer", answers(&hives)).unwrap_or_else(|refused| panic!("Hive answers what was raised to it: {refused}"));

    // Passed on, it is the member's: its row says so, and Hive is refused.
    let passed = raise(&mut as_worker, "Which footer?", json!({}));
    as_hive.done("ask.escalate", json!({ "ask": passed, "note": "The member picks the footer." }));
    let row = asks(&mut as_hive, "brief").into_iter().find(|row| row["id"] == passed.as_str()).expect("still read");
    assert_eq!(row["audience"], "member", "{row}");
    let refused = as_hive.cmd("ask.answer", answers(&passed)).expect_err("the member's now").to_string();
    assert!(refused.contains("member-only ask"), "{refused}");
    hub.stop().await;
}
