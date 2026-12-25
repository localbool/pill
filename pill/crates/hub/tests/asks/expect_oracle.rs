//! The hub's socket refuses `expect` from anyone but a member: a thread by
//! its token or by a seat, and an outside caller. A failed `expect` hands
//! back the rows it names, so from a thread it read any row in the record
//! (#3263 residual B). The refusal names nothing and reads the same for a
//! sealed row and one that is not there. A member's `expect` still answers
//! with the current rows.
//!
//! Run with `cargo test -p pill-hub --test asks expect_oracle::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const GHOST: &str = "01JD0000000000000000000000";
const REFUSED: &str = "`expect` is a member's: send the command without it";

fn as_thread(hub: &Hub, thread: &str, now: i64) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), now)
}

/// A command any thread may send (`thread.register`, one of every thread's
/// tools), with `expect` naming `kind` `id` at `rev`.
fn with_expect(client: &mut Client, kind: &str, id: &str, rev: u64) -> Value {
    client.ask(json!({
        "do": "command",
        "name": "thread.register",
        "args": { "title": "Gateway work", "short_desc": "Wiring the gateway" },
        "expect": [{ "row": { "kind": kind, "id": id }, "rev": rev }],
    }))
}

/// A refusal for sending `expect`, naming nothing of what it was told.
fn blind(answer: &Value, told_nothing_of: &[&str], what: &str) -> String {
    assert_eq!(answer["ok"], false, "{what}: {answer}");
    assert_eq!(answer["rejected"]["why"], "not_allowed", "{what}: {answer}");
    assert_eq!(answer["rejected"]["reason"], REFUSED, "{what}: {answer}");
    let read = answer.to_string();
    for secret in told_nothing_of {
        assert!(!read.contains(secret), "{what}: the refusal told {secret:?}: {read}");
    }
    for field in ["current", "\"now\"", "\"rev\""] {
        assert!(!read.contains(field), "{what}: the refusal carries {field}: {read}");
    }
    read
}

fn row_rev(member: &mut Client, kind: &str, id: &str) -> u64 {
    let row = member.get("row", json!({ "kind": kind, "id": id }));
    row["row"]["rev"].as_u64().or_else(|| row["rev"].as_u64()).unwrap_or_else(|| panic!("no rev on {kind} {id}: {row}"))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_socket_refuses_expect_from_all_but_a_member_and_tells_nothing() {
    // A seat is taken only while this is set: a demo's or a test's way to
    // speak as a thread.
    std::env::set_var("PILL_HUB_DEMO_SEATS", "1");
    let scratch = Scratch::new("expect-oracle");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let key = hub.keys.local_key();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": key }));

    let engineering = member.created("project.create", json!({ "name": "Engineering" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "A", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let eng = member.created("thread.create", json!({ "project": engineering, "title": "Gateway work" }));
    let audit = member.created("thread.create", json!({ "project": client_a, "title": "Client A merger diligence" }));
    let secrets = ["Client A", "merger diligence", client_a.as_str(), audit.as_str()];

    let mut by_token = as_thread(&hub, &eng, t0);
    let mut by_seat = Client::connect(&hub.config.socket, json!({ "kind": "seat", "thread": eng, "key": key }));
    let mut outside = Client::connect(&hub.config.socket, json!({ "kind": "outside", "name": "a caller from outside", "key": key }));

    let project_rev = row_rev(&mut member, "project", &client_a);
    let thread_rev = row_rev(&mut member, "thread", &audit);
    let targets = [
        ("project", client_a.clone(), format!("prj_{GHOST}"), project_rev),
        ("thread", audit.clone(), format!("thr_{GHOST}"), thread_rev),
    ];
    for (who, client) in [("token", &mut by_token), ("seat", &mut by_seat), ("outside", &mut outside)] {
        for (kind, kept, missing, at) in &targets {
            for rev in [0, *at, at + 1_000] {
                let what = format!("{who}: {kind} at {rev}");
                let on_kept = blind(&with_expect(client, kind, kept, rev), &secrets, &format!("{what}, sealed"));
                let on_missing = blind(&with_expect(client, kind, missing, rev), &secrets, &format!("{what}, missing"));
                assert_eq!(on_kept, on_missing, "{what}: a sealed row and a missing one read apart");
            }
        }
        // Its own thread's row is no different.
        let own_rev = row_rev(&mut member, "thread", &eng);
        blind(&with_expect(client, "thread", &eng, own_rev), &[], &format!("{who}: own row"));
    }
    // An empty `expect` is no `expect`, and without one the thread's
    // command is done as before. (A command within its tools: a thread's
    // socket calls are its tool calls.)
    let answer = by_token.ask(json!({
        "do": "command",
        "name": "thread.register",
        "args": { "title": "Gateway work", "short_desc": "Wiring the gateway" },
        "expect": [],
    }));
    assert_eq!(answer["ok"], true, "{answer}");
    by_token.done("thread.register", json!({ "title": "Gateway work", "short_desc": "Wiring the gateway, still" }));

    // A member's compare-and-set is as it was.
    let stale = member.ask(json!({
        "do": "command",
        "name": "project.rename",
        "args": { "project": client_a, "name": "Client A (renamed)" },
        "expect": [{ "row": { "kind": "project", "id": client_a }, "rev": 0 }],
    }));
    assert_eq!(stale["ok"], false, "{stale}");
    assert_eq!(stale["rejected"]["why"], "expect", "{stale}");
    assert_eq!(stale["rejected"]["current"][0]["rev"].as_u64(), Some(project_rev), "{stale}");
    assert_eq!(stale["rejected"]["current"][0]["now"]["row"]["name"], "Client A", "{stale}");
    let fresh = member.ask(json!({
        "do": "command",
        "name": "project.rename",
        "args": { "project": client_a, "name": "Client A (renamed)" },
        "expect": [{ "row": { "kind": "project", "id": client_a }, "rev": project_rev }],
    }));
    assert_eq!(fresh["ok"], true, "{fresh}");
}
