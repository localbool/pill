//! A thread's token on the hub's socket is no way around its tools.
//!
//! A thread's `command` and `read` on the socket are its tool calls, made
//! as its harness makes them (`Tools::run`): held to its tier, and to the
//! integrations it is offered, a sealed compartment's connection read as
//! an id that is not there, word for word. It names no rows to expect,
//! which would read a row whole before anything checks what it may see.
//! The member's way in is as it was.
//!
//! Run with `cargo test -p pill-hub --test walls socket_thread_parity::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::ThreadId;
use serde_json::{json, Value};

/// An id of the shape of a connection's that the record does not have.
const MISSING: &str = "con_01M9A5T4XQ0S44Q5BAK8ENDVZC";

/// A client speaking as a thread, with the token the hub gave it, once
/// the token is good: a read every thread's tools have.
fn as_thread(hub: &Hub, thread: &str, now: i64) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), now)
}

/// A CLI already on a node, made by the member, for everywhere.
fn tool(member: &mut Client, name: &str) -> String {
    member.created(
        "connection.make",
        json!({ "name": name, "runs_on": { "on": "kind", "kind": "any" }, "backend": { "type": "cli", "program": "tool-cli" } }),
    )
}

fn scope_to(member: &mut Client, connection: &str, project: &str) {
    member.done(
        "reach.set",
        json!({ "target": { "kind": "connection", "connection": connection }, "reach": { "projects": { "kind": "only", "projects": [project] }, "threads": { "kind": "none" } } }),
    );
}

fn connection(member: &mut Client, id: &str) -> Value {
    member.get("row", json!({ "kind": "connection", "id": id }))["row"].clone()
}

/// A refusal's words with the id it names put aside.
fn words(answer: &Value, id: &str) -> String {
    answer.to_string().replace(id, "ID")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_socket_calls_are_held_to_its_tools() {
    // A demo's seat is taken only while this is set.
    std::env::set_var("PILL_HUB_DEMO_SEATS", "1");
    let scratch = Scratch::new("socket-thread-parity");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));

    let launch = member.created("project.create", json!({ "name": "Spring launch" }));
    let vault = member.created("project.create", json!({ "name": "Client books" }));
    let sealed = member.created("compartment.create", json!({ "name": "Client", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    let ledger = tool(&mut member, "Private ledger");
    scope_to(&mut member, &ledger, &vault);
    let tracker = tool(&mut member, "Launch tracker");
    scope_to(&mut member, &tracker, &launch);
    let shared = tool(&mut member, "Shared tool");

    // A project's thread in its workhorse role (a worker, with no Hive
    // seat), and a thread of work outside projects (offered the connection
    // tools).
    member.harness("a-harness");
    let roles = member.get("rows", json!({ "kind": "role" }));
    let workhorse = roles
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["row"]["scope"]["project"] == launch.as_str() && row["row"]["project_role"] == "workhorse"))
        .and_then(|row| row["row"]["id"].as_str())
        .expect("the launch's workhorse role")
        .to_owned();
    // The member starts the launch's Hive; the Hive starts the worker.
    let hive_id = member.created("thread.create", json!({ "project": launch, "title": "Launch", "harness": "a-harness" }));
    let mut hive = as_thread(&hub, &hive_id, t0);
    member.done("role.update", json!({ "role": workhorse, "harness": "a-harness" }));
    let worker_id = hive.created("thread.create", json!({ "project": launch, "title": "Launch work", "role": workhorse }));
    let home_id = member.created("thread.create", json!({ "title": "Morning things", "harness": "a-harness" }));
    let mut worker = as_thread(&hub, &worker_id, t0);
    let mut home = as_thread(&hub, &home_id, t0);
    // The Hive, unlike its worker, has the hub's status among its tools.
    assert_eq!(hive.ask(json!({ "do": "read", "name": "hub.status", "args": {} }))["ok"], true);

    // --- the tier ----------------------------------------------------------

    // Testing a connection is not a worker's tool: refused before the
    // record is asked, its own project's connection or not, and nothing
    // moves.
    let before = connection(&mut member, &tracker);
    for id in [&tracker, &ledger] {
        let refused = worker.ask(json!({ "do": "command", "name": "connection.test", "args": { "connection": id } }));
        assert_eq!(refused["ok"], false, "{refused}");
        assert!(refused["error"].as_str().unwrap().contains("`connection_test` is a Hive-only tool: finish your task"), "{refused}");
        assert!(!refused.to_string().contains("Private ledger"), "{refused}");
    }
    assert_eq!(connection(&mut member, &tracker), before, "a worker put the tracker in test");
    // Nor a member's setting a worker has no tool for, nor a read it is not
    // offered.
    let refused = worker.ask(json!({ "do": "command", "name": "project.rename", "args": { "project": launch, "name": "Renamed" } }));
    assert_eq!(refused["ok"], false, "{refused}");
    assert!(refused["error"].as_str().unwrap().contains("`project_rename` is a Hive-only tool: finish your task"), "{refused}");
    let refused = worker.ask(json!({ "do": "read", "name": "hub.status", "args": {} }));
    assert_eq!(refused["ok"], false, "{refused}");
    assert!(refused["error"].as_str().unwrap().contains("`hub_status` is a Hive-only tool: finish your task"), "{refused}");
    // A read's name sent as a command, or a command's as a read, is not a tool.
    assert_eq!(worker.ask(json!({ "do": "command", "name": "record.rows", "args": { "collection": "projects" } }))["ok"], false);
    assert_eq!(worker.ask(json!({ "do": "read", "name": "board.post", "args": {} }))["ok"], false);
    // A hub's own command is no thread's tool either.
    let refused = home.ask(json!({ "do": "command", "name": "hub.connection_checked", "args": { "connection": tracker, "version": 1, "state": { "state": "ok" } } }));
    assert_eq!(refused["ok"], false, "{refused}");
    assert_eq!(connection(&mut member, &tracker), before);
    // What its tools have, it still does.
    let rows = worker.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "projects" } }));
    assert_eq!(rows["ok"], true, "{rows}");
    assert!(!rows.to_string().contains(&vault), "{rows}");

    // --- a demo's seat -------------------------------------------------------

    // A seat shows the hub's local key (which speaks as the member anyway):
    // it seeds a demo as the thread on the record's rules alone, not its
    // tier, so it reads what the worker's token is refused. It still names
    // no rows to expect.
    let mut seat = Client::connect(&hub.config.socket, json!({ "kind": "seat", "thread": worker_id, "key": hub.keys.local_key() }));
    let status = seat.ask(json!({ "do": "read", "name": "hub.status", "args": {} }));
    assert_eq!(status["ok"], true, "{status}");
    let refused = seat.ask(json!({
        "do": "command",
        "name": "board.post",
        "args": { "channel": "dev/hub", "body": "Seeded" },
        "expect": [{ "row": { "kind": "connection", "id": ledger }, "rev": 0 }]
    }));
    assert_eq!(refused["rejected"]["why"], "not_allowed", "{refused}");
    assert!(!refused.to_string().contains("Private ledger"), "{refused}");

    // The hub's seat (the same key) stages one thing of the hub's own: the
    // ask it raises for a payment provider's request on a thread, straight
    // to the record. Never a read, never the feed, never another command.
    let mut hub_seat = Client::connect(&hub.config.socket, json!({ "kind": "hub_seat", "key": hub.keys.local_key() }));
    let refused = hub_seat.ask(json!({ "do": "read", "name": "hub.status", "args": {} }));
    assert_eq!(refused["ok"], false, "{refused}");
    let refused = hub_seat.ask(json!({ "do": "command", "name": "board.post", "args": { "channel": "dev/hub", "body": "As the hub" } }));
    assert_eq!(refused["ok"], false, "{refused}");
    let spend = json!({
        "kind": "spend", "vendor": "Example Shop", "item": "Order 42", "amount": 2500, "currency": "USD", "how_often": "once",
        "spend_request_id": "lsrq_seat", "integration_id": "stripe-link", "approval_status": "pending_approval", "approval_url": "https://app.link.com/approve/lsrq_seat"
    });
    let plain = json!({ "kind": "spend", "vendor": "Example Shop", "item": "Order 42", "amount": 2500, "currency": "USD", "how_often": "once" });
    let refused = hub_seat.ask(json!({ "do": "command", "name": "ask.raise", "args": { "thread": worker_id, "title": "Pay", "parts": [plain] } }));
    assert_eq!(refused["ok"], false, "a plain ask is never the hub seat's: {refused}");
    let refused = hub_seat.ask(json!({ "do": "command", "name": "ask.raise", "args": { "title": "Pay", "parts": [spend.clone()] } }));
    assert_eq!(refused["ok"], false, "on a thread alone: {refused}");
    let raised = hub_seat.ask(json!({ "do": "command", "name": "ask.raise", "args": { "thread": worker_id, "title": "Pay Example Shop", "parts": [spend.clone()], "blocking": false } }));
    assert_eq!(raised["ok"], true, "{raised}");
    // Nor beside it an item to unlock, of a kind it says or none: that is
    // checked and stamped on the way in, which this seat goes past.
    // Nor a card to save on file, checked there too.
    let unlock = json!({ "id": "u", "kind": "vault_unlock", "secret": "GH_LOGIN", "action": "secret_env", "reason": "Sign in" });
    let mut stamped = unlock.clone();
    stamped["secret_kind"] = json!("api_key");
    let save = json!({ "id": "c", "kind": "card_save", "card": "TRAVEL_CARD", "vendor": "Example Shop", "purpose": "Keep the plan running" });
    for (kind, beside) in [("vault_unlock", stamped), ("vault_unlock", unlock), ("card_save", save)] {
        let refused = hub_seat.ask(json!({ "do": "command", "name": "ask.raise", "args": { "thread": worker_id, "title": "Pay Example Shop", "parts": [spend.clone(), beside], "blocking": false } }));
        assert_eq!(refused["rejected"]["why"], "not_allowed", "{refused}");
        assert!(refused.to_string().contains(&format!("never raises a `{kind}` part")), "{refused}");
    }
    // The same ask from the thread's own seat names a request it may not.
    let refused = seat.ask(json!({ "do": "command", "name": "ask.raise", "args": { "title": "Pay", "context": "A payment for the shop's order; yes pays it, no stops it.", "parts": [spend] } }));
    assert_eq!(refused["ok"], false, "{refused}");

    // --- the integrations ----------------------------------------------------

    // The ledger is a sealed compartment's: from outside it, testing or
    // updating it reads exactly as naming an id that is not there, the
    // refusal whole, and it is left as it was.
    let kept = connection(&mut member, &ledger);
    for (n, name) in ["connection.test", "connection.update"].into_iter().enumerate() {
        let sealed = home.ask(json!({ "do": "command", "id": format!("sealed-{n}"), "name": name, "args": { "connection": ledger } }));
        let gone = home.ask(json!({ "do": "command", "id": format!("gone-{n}"), "name": name, "args": { "connection": MISSING } }));
        assert_eq!(sealed["ok"], false, "{sealed}");
        assert_eq!(sealed["rejected"]["why"], "not_found", "{sealed}");
        assert_eq!(gone["rejected"]["why"], "not_found", "{gone}");
        assert_eq!(words(&sealed, &ledger), words(&gone, MISSING), "{name}");
        assert!(!sealed.to_string().contains("Private ledger") && !sealed.to_string().contains("not offered"), "{sealed}");
    }
    assert_eq!(connection(&mut member, &ledger), kept, "the ledger moved");
    // One kept for other work, not sealed, says only that it is not offered.
    let refused = home.ask(json!({ "do": "command", "name": "connection.test", "args": { "connection": tracker } }));
    assert_eq!(refused["ok"], false, "{refused}");
    assert!(refused["error"].as_str().unwrap().contains("is not offered to this thread"), "{refused}");
    assert_eq!(connection(&mut member, &tracker), before);
    // One that serves it is tested, and the same call sent again is done once.
    let tested = home.ask(json!({ "do": "command", "id": "test-shared", "name": "connection.test", "args": { "connection": shared } }));
    assert_eq!(tested["ok"], true, "{tested}");
    assert_eq!(tested["result"]["output"]["kind"], "done", "{tested}");
    let again = home.ask(json!({ "do": "command", "id": "test-shared", "name": "connection.test", "args": { "connection": shared } }));
    assert_eq!(again["ok"], true, "{again}");
    assert_eq!(again["result"]["revision"], tested["result"]["revision"], "done once: {again}");

    // --- rows expected --------------------------------------------------------

    // A thread names no rows to expect: the record would answer one that
    // moved with the row whole, the ledger's too.
    let refused = home.ask(json!({
        "do": "command",
        "name": "connection.test",
        "args": { "connection": shared },
        "expect": [{ "row": { "kind": "connection", "id": ledger }, "rev": 0 }]
    }));
    assert_eq!(refused["ok"], false, "{refused}");
    assert_eq!(refused["rejected"]["why"], "not_allowed", "{refused}");
    assert_eq!(refused["rejected"]["reason"], "`expect` is a member's: send the command without it", "{refused}");
    assert!(!refused.to_string().contains("Private ledger") && refused["rejected"].get("current").is_none(), "{refused}");

    // --- the member ------------------------------------------------------------

    // The member's way in is as it was: any command, rows expected.
    let done = member.done("connection.test", json!({ "connection": ledger }));
    assert_eq!(done["output"]["kind"], "done", "{done}");
    let moved = member.ask(json!({
        "do": "command",
        "name": "connection.test",
        "args": { "connection": ledger },
        "expect": [{ "row": { "kind": "connection", "id": ledger }, "rev": 0 }]
    }));
    assert_eq!(moved["rejected"]["why"], "expect", "{moved}");
    hub.stop().await;
}
