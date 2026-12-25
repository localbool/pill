//! The composer's prompt snippets (C12) and the member's drafts not sent
//! (C13), through a running hub.
//!
//! - A hub that does not offer `synced_snippets` (every build, until it is
//!   told to) tells no thread of them: neither tool is listed nor found,
//!   `record_rows` names no `snippets`, and a call of either tool, by name
//!   or through `tool_run`, over the node or the socket, is refused, as is
//!   reading them. The member's own commands and reads work all the same.
//! - A hub told to offers a thread both, within its compartment.
//! - A member's draft goes to each of his screens and no further: no tool,
//!   no read and no command of a thread's reaches one; sent from the
//!   composer of one screen, it is gone from the other, and any other
//!   message leaves it.
//!
//! Run with `cargo test -p pill-hub --test threads composer_sync::`.

use std::sync::Arc;

use crate::common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, ToolCallFrame, ToolSpec};
use pill_proto::{ComposerDraftRow, IdGen, NodeId, Revision, RowKind, SyncCollection, ThreadId};
use pill_record::RecordStore as _;
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
const NOT_OFFERED: &str = "does not offer prompt snippets";

struct World {
    _scratch: Scratch,
    hub: Hub,
    owner: String,
    client: Client,
    node: StandIn,
    calls: usize,
}

impl World {
    /// A hub told `features` (`PILL_HUB_FEATURES`), its member and one node.
    async fn start(name: &str, features: Option<&str>) -> World {
        let scratch = Scratch::new(name);
        let data = scratch.dir.join("hub");
        std::fs::create_dir_all(&data).unwrap();
        let clock = Arc::new(ManualClock::at(T0));
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        config.features_override = features.map(str::to_owned);
        let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
        let hub = Hub::start(config, clock).await.unwrap();
        let node_id: NodeId = IdGen::new().id(1);
        let key = "the-key-this-node-was-given";
        let mut client = screen(&hub, &owner);
        client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
        client.harness("a-harness");
        let (node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
        World { _scratch: scratch, hub, owner, client, node, calls: 0 }
    }

    /// The member sends a thread a message; its turn runs, so it may call.
    async fn turn(&mut self, thread: &str) {
        let id = thread_id(thread);
        self.client.done("thread.send", json!({ "thread": thread, "text": "Go on" }));
        let turn: StartTurn = self
            .node
            .until("its turn", |frame| match frame {
                HubFrame::StartTurn(turn) if turn.thread == id => Some(turn.clone()),
                _ => None,
            })
            .await;
        self.node.applied(&turn.id).await;
        self.node.send(&NodeFrame::Entry(mark_piece(&id, 1, started()))).await;
        self.node.until("the start, acknowledged", |frame| acked(frame, &id, 1)).await;
    }

    async fn call(&mut self, thread: &str, tool: &str, arguments: Value) -> Result<Value, String> {
        self.calls += 1;
        let call = format!("c{}", self.calls);
        self.node.send(&NodeFrame::ToolCall(ToolCallFrame { call: call.clone(), thread: thread_id(thread), tool: tool.into(), arguments, at: now_ms() })).await;
        let result = self
            .node
            .until("the tool's result", |frame| match frame {
                HubFrame::ToolResult(result) if result.call == call => Some(result.clone()),
                _ => None,
            })
            .await;
        match result.error {
            None => Ok(serde_json::from_str(&result.content).unwrap_or(Value::String(result.content))),
            Some(why) => Err(why),
        }
    }

    /// The tools a thread is listed.
    async fn held(&self, thread: &str) -> Vec<ToolSpec> {
        let id: ThreadId = thread_id(thread);
        self.hub.tools.list_for(&id).await.1
    }

    /// The drafts the record holds.
    async fn drafts(&self) -> Vec<ComposerDraftRow> {
        self.hub.record.read(|store| store.all::<ComposerDraftRow>()).await.unwrap()
    }
}

/// One of the member's screens.
fn screen(hub: &Hub, owner: &str) -> Client {
    Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }))
}

fn read_snippets(client: &mut Client) -> Value {
    client.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "snippets" } }))
}

fn titles(rows: &Value) -> Vec<String> {
    let mut titles: Vec<String> = rows["rows"].as_array().unwrap_or_else(|| panic!("{rows}")).iter().map(|row| row["title"].as_str().unwrap().to_owned()).collect();
    titles.sort();
    titles
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hub_that_does_not_offer_snippets_tells_no_thread_of_them() {
    let mut w = World::start("composer-dark", None).await;
    assert!(!w.hub.way.offers_feature("synced_snippets") && !w.hub.way.offers_feature("synced_drafts"), "unfinished: off until told");
    let (project, _) = w.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let thread = w.client.created("thread.create", json!({ "title": "Print run", "project": project }));

    // The member's own work all the same.
    let id = w.client.created("snippet.save", json!({ "project": project, "title": "Weekly", "slug": "weekly", "body": "Report" }));
    let read = read_snippets(&mut w.client);
    assert_eq!(titles(&read["result"]), ["Weekly"], "{read}");

    for tool in w.held(&thread).await {
        assert!(!tool.name.starts_with("snippet"), "{}", tool.name);
        assert!(tool.name != "record_rows" || !tool.input.to_string().contains("\"snippets\""), "{}", tool.input);
    }
    w.turn(&thread).await;
    let found = w.call(&thread, "tool_find", json!({ "query": "save a prompt snippet" })).await.unwrap();
    assert!(!found.to_string().contains("snippet_"), "{found}");
    let save = json!({ "title": "Mine", "body": "x" });
    for (tool, args) in [
        ("snippet_save", save.clone()),
        ("snippet_remove", json!({ "id": id })),
        ("record_rows", json!({ "collection": "snippets" })),
        // Its collection told by the id alone.
        ("record_rows", json!({ "id": id })),
    ] {
        for (called, args) in [(tool, args.clone()), ("tool_run", json!({ "name": tool, "args": args }))] {
            let refused = w.call(&thread, called, args).await.unwrap_err();
            assert!(refused.contains(NOT_OFFERED), "{called} {tool}: {refused}");
        }
    }
    // Nor over the socket, where a thread's own token speaks.
    let mut socket = connect_thread(&w.hub, &thread_id(&thread), T0);
    for (command, args) in [("snippet.save", save), ("snippet.remove", json!({ "id": id }))] {
        let refused = socket.cmd(command, args).unwrap_err();
        assert!(refused.to_string().contains(NOT_OFFERED), "{command}: {refused}");
    }
    let refused = read_snippets(&mut socket);
    assert!(refused["ok"] == false && refused.to_string().contains(NOT_OFFERED), "{refused}");
    let read = read_snippets(&mut w.client);
    assert_eq!(titles(&read["result"]), ["Weekly"], "nothing a thread sent was kept");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hub_that_offers_snippets_gives_a_thread_its_compartments_alone() {
    let mut w = World::start("composer-offered", Some("synced_snippets")).await;
    let (launch, _) = w.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let (autumn, _) = w.client.project_with("Autumn launch", json!({ "harness": "a-harness" }));
    let (vault, _) = w.client.project_with("Vault", json!({ "harness": "a-harness" }));
    let sealed = w.client.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    w.client.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    let mut ids = Vec::new();
    for (project, title) in [(None, "Home's"), (Some(&launch), "Launch's"), (Some(&autumn), "Autumn's"), (Some(&vault), "Vault's")] {
        ids.push(w.client.created("snippet.save", json!({ "project": project, "title": title, "slug": "one", "body": "Said" })));
    }
    let thread = w.client.created("thread.create", json!({ "title": "Print run", "project": launch }));
    let audit = w.client.created("thread.create", json!({ "title": "Vault audit", "project": vault }));
    let home = w.client.created("thread.create", json!({ "title": "At home", "harness": "a-harness" }));

    // Never in the list a thread opens with: found with `tool_find`, below.
    assert!(w.held(&thread).await.iter().all(|tool| !tool.name.starts_with("snippet")));
    // Read by each within its place.
    for (reader, sees) in [(&thread, vec!["Launch's"]), (&audit, vec!["Vault's"]), (&home, vec!["Autumn's", "Home's", "Launch's"])] {
        let read = read_snippets(&mut connect_thread(&w.hub, &thread_id(reader), T0));
        assert_eq!(titles(&read["result"]), sees, "{read}");
    }

    // Found by what it is for, saved and removed through `tool_run`.
    w.turn(&thread).await;
    let found = w.call(&thread, "tool_find", json!({ "query": "slash prompt template" })).await.unwrap();
    assert!(found.to_string().contains("snippet_save"), "{found}");
    let made = w.call(&thread, "tool_run", json!({ "name": "snippet_save", "args": { "title": "Press note", "slug": "press", "body": "For the press: {{cursor}}" } })).await.expect("its project's");
    assert!(made.to_string().contains("snp_"), "{made}");
    let read = w.call(&thread, "record_rows", json!({ "collection": "snippets", "view": "full" })).await.unwrap();
    assert_eq!(titles(&read), ["Launch's", "Press note"], "{read}");
    assert!(read["rows"].as_array().unwrap().iter().all(|row| row["project"] == launch.as_str()));
    for (n, id) in ids.iter().enumerate() {
        let one = w.call(&thread, "record_rows", json!({ "id": id })).await.unwrap();
        assert_eq!(one["rows"].as_array().unwrap().len(), usize::from(n == 1), "{one}");
        if n != 1 {
            assert!(w.call(&thread, "snippet_remove", json!({ "id": id })).await.is_err(), "{id}");
        }
    }
    assert!(w.call(&thread, "snippet_save", json!({ "project": autumn, "title": "T", "body": "x" })).await.is_err());
    w.call(&thread, "snippet_remove", json!({ "id": ids[1] })).await.expect("its own project's");
    let read = read_snippets(&mut w.client);
    assert_eq!(titles(&read["result"]), ["Autumn's", "Home's", "Press note", "Vault's"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_draft_is_on_each_of_the_members_screens_and_no_threads() {
    let mut w = World::start("composer-drafts", Some("synced_snippets,synced_drafts")).await;
    let thread = w.client.created("thread.create", json!({ "title": "Print run", "harness": "a-harness" }));
    let mut phone = screen(&w.hub, &w.owner);
    let draft = |words: &str, at: i64, from: &str| json!({ "target": thread, "words": words, "client_updated_at": at, "origin_device": from });
    phone.done("composer_draft.put", draft("Half a tho", 10, "phone"));
    phone.done("composer_draft.put", draft("Half a thought from the phone", 11, "phone"));
    // The laptop, behind, does not put its older words over the phone's.
    let stale = w.client.done("composer_draft.put", draft("Older", 5, "laptop"));
    assert_eq!((stale["output"]["kind"].as_str(), stale["output"]["reason"].as_str()), (Some("skipped"), Some("stale")), "{stale}");
    let kept = w.drafts().await;
    assert_eq!(kept.len(), 1);
    assert_eq!((kept[0].member.as_str(), kept[0].words.as_str(), kept[0].origin_device.as_deref()), (w.owner.as_str(), "Half a thought from the phone", Some("phone")));
    // It is in the feed every screen reads.
    let fed = w.hub.record.read(|store| store.changes_since(SyncCollection::Open, Revision::ZERO)).await.unwrap();
    assert_eq!(fed.iter().filter(|change| change.row_ref().kind == RowKind::ComposerDraft).count(), 1);

    // No thread is offered it, reads it, or writes, clears or moves it.
    for tool in w.held(&thread).await {
        assert!(!tool.name.contains("composer_draft") && !tool.input.to_string().contains("composer_draft"), "{}", tool.name);
    }
    let mut socket = connect_thread(&w.hub, &thread_id(&thread), T0);
    for (command, args) in [("composer_draft.put", draft("Forged", 99, "agent")), ("composer_draft.clear", json!({ "target": thread })), ("composer_draft.transfer", json!({ "from": thread, "to": "new:home", "client_updated_at": 99 }))] {
        socket.cmd(command, args).expect_err(command);
    }
    for collection in ["composer_drafts", "composer_draft", "drafts"] {
        let refused = socket.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": collection } }));
        assert_eq!(refused["ok"], false, "{refused}");
    }
    assert_eq!(w.drafts().await[0].words, "Half a thought from the phone");

    // A message from no composer (a button's words) leaves it, and so does
    // a thread's, which is not shown it may name one and is not heard.
    w.turn(&thread).await;
    assert_eq!(w.drafts().await.len(), 1);
    let named = json!({ "target": thread, "client_updated_at": now_ms() });
    for tool in ["thread_send", "thread_send_attached", "thread_steer"] {
        let found = w.call(&thread, "tool_find", json!({ "query": tool })).await.unwrap().to_string();
        assert!(!found.contains("client_updated_at"), "{tool}: {found}");
    }
    let other = w.client.created("thread.create", json!({ "title": "Another", "harness": "a-harness" }));
    w.call(&thread, "tool_run", json!({ "name": "thread_send", "args": { "thread": other, "text": "Forged", "draft": named } })).await.ok();
    socket.cmd("thread.send", json!({ "thread": other, "text": "Forged", "draft": named })).ok();
    assert_eq!(w.drafts().await.len(), 1);

    // Sent from the laptop's composer: gone from the phone.
    let sent = w.client.done("thread.send", json!({ "thread": thread, "text": "Half a thought from the phone", "draft": { "target": thread, "client_updated_at": 12 } }));
    assert!(sent.to_string().contains("composer_draft.cleared"), "{sent}");
    assert!(w.drafts().await.is_empty());
    let late = phone.done("composer_draft.put", draft("Half a thought from the phone", 11, "phone"));
    assert_eq!(late["output"]["reason"].as_str(), Some("cleared"), "{late}");
    for tool in ["composer_draft_put", "composer_draft_clear"] {
        assert!(w.call(&thread, "tool_run", json!({ "name": tool, "args": { "target": thread, "client_updated_at": 1 } })).await.is_err(), "{tool}");
    }
}
