//! A thread's context compacted by a turn of the hub's own (Token
//! Efficiency Fix 3), through the runner: a thread whose role names
//! `auto_compact_cold_over`, idle past the cold boundary with its context
//! at that mark or over, is sent a compaction turn (`StartTurn::compact`)
//! before the message waiting, which stays in its queue and runs once that
//! turn ends, however it ends. A hot thread, one on a node without
//! `hub_compact`, or one whose role does not compact `auto`, never is; nor
//! is one twice in a turn. `thread.compact` compacts the next turn first,
//! keeping its handoff, hot or cold. The record is told of a compaction
//! (`hub.thread_compacted`) and takes its after as the context in use.
//!
//! A member's stop while a compaction is handed or runs ends the record's
//! turn with its message taken from the queue, never run after; a steer
//! never goes into `/compact`; a compaction that never begins, or that a
//! restarted hub or a node back from away finds still running, never
//! wedges the thread or ends its turn with the message unanswered. A
//! helper's own role compacts it as any thread's.
//!
//! The cold boundary is five minutes, a compaction's deadline fifteen; a
//! debug hub's tests shorten them (`PILL_HUB_COLD_BOUNDARY_MS`,
//! `PILL_HUB_COMPACT_DEADLINE_MS`).
//!
//! Run with `cargo test -p pill-hub --test sessions cold_compaction::`.

use crate::common;

use std::time::{Duration, Instant};

use common::*;
use pill_proto::transcript::{EntryBody, Progress};
use pill_proto::wire::{Applied, ContextFrame, EntryFrame, HubFrame, NodeFrame, StartTurn, ThreadOrder, TurnMark, TurnOutcome, HUB_COMPACT_FEATURE};
use pill_proto::ThreadId;
use serde_json::{json, Value};

const QUICK: Duration = Duration::from_secs(30);
/// The cold boundary these hubs run with.
const COLD_MS: u64 = 2_000;
const MODEL: &str = "test-model-x";
const MARK: u64 = 50_000;

async fn turn_of(node: &mut StandIn, thread: &ThreadId) -> StartTurn {
    tokio::time::timeout(
        QUICK,
        node.until("a turn", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a turn in time")
}

async fn answer(node: &mut StandIn, id: &str, ok: bool) {
    let error = (!ok).then(|| "the harness is not on this node".to_owned());
    node.send(&NodeFrame::Applied(Applied { id: id.to_owned(), ok, error, stopped: false, rotated: false })).await;
}

/// A turn its node did not begin because the thread was stopped meanwhile.
async fn not_begun_stopped(node: &mut StandIn, id: &str) {
    node.send(&NodeFrame::Applied(Applied { id: id.to_owned(), ok: false, error: Some("the thread was stopped".into()), stopped: true, rotated: false })).await;
}

/// The stop the hub sends the thread's node.
async fn stop_of(node: &mut StandIn, thread: &ThreadId) -> ThreadOrder {
    tokio::time::timeout(
        QUICK,
        node.until("a stop", |frame| match frame {
            HubFrame::Interrupt(order) if &order.thread == thread => Some(order.clone()),
            _ => None,
        }),
    )
    .await
    .expect("a stop in time")
}

/// No turn of `thread` is handed within `within`.
async fn no_turn_of(node: &mut StandIn, thread: &ThreadId, within: Duration) {
    let end = tokio::time::Instant::now() + within;
    loop {
        let left = end.saturating_duration_since(tokio::time::Instant::now());
        if left.is_zero() {
            return;
        }
        match node.next(left).await {
            Ok(HubFrame::StartTurn(turn)) if &turn.thread == thread => panic!("a turn was handed: {:?} {}", turn.compact, turn.message.text),
            Ok(_) => {}
            Err(_) => return,
        }
    }
}

async fn begun(node: &mut StandIn, thread: &ThreadId, turn: &StartTurn, seq: u64) {
    answer(node, &turn.id, true).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, thread, seq)).await;
}

async fn ended_at(node: &mut StandIn, thread: &ThreadId, seq: u64, outcome: TurnOutcome) {
    let mark = TurnMark::Ended { outcome, error: (outcome == TurnOutcome::Failed).then(|| "the harness could not compact".into()), how: None, grant: None, prompt_persisted: false, turn_id: None };
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, mark))).await;
    node.until("the end, acknowledged", |frame| acked(frame, thread, seq)).await;
}

fn piece(thread: &ThreadId, seq: u64, entry: EntryBody) -> EntryFrame {
    EntryFrame { thread: thread.clone(), seq, at: now_ms(), block: seq, open: false, entry: Some(entry), detail: None, turn: None, ask: None, retract: false }
}

fn compaction(before: u64, after: u64) -> EntryBody {
    EntryBody::Compaction { before, after, state: Progress::Done, summary: "The export is half done.".into(), trigger: Some("manual".into()) }
}

fn used(row: &Value) -> Option<u64> {
    row["context"]["used"].as_u64()
}

fn queued_texts(row: &Value) -> Vec<String> {
    row["queued"].as_array().cloned().unwrap_or_default().iter().filter_map(|m| m["text"].as_str().map(str::to_owned)).collect()
}

struct World {
    _scratch: Scratch,
    hub: HubProcess,
    client: Client,
    node: StandIn,
    node_id: String,
    node_key: String,
    features: Vec<String>,
    project: String,
    thread: ThreadId,
}

/// A hub with a short cold boundary, a stand-in node saying `features`, and
/// a project thread in a Hive role on Claude Code whose `compact` and
/// `auto_compact_cold_over` are `role`.
async fn world(name: &str, features: &[&str], role: Value) -> World {
    world_with(name, features, role, &[]).await
}

/// [`world`], its hub run with `env` too.
async fn world_with(name: &str, features: &[&str], role: Value, env: &[(&str, &str)]) -> World {
    let scratch = Scratch::new(name);
    let cold = COLD_MS.to_string();
    let mut all = vec![("PILL_HUB_COLD_BOUNDARY_MS", cold.as_str()), ("PILL_HUB_PROGRESS_MS", "20")];
    all.extend_from_slice(env);
    let hub = HubProcess::start(&scratch.dir, &all);
    let mut client = hub.client();
    client.harness("claude-code");
    client.done("account.add", json!({ "name": "Plain", "kind": "key", "provider": "custom", "format": "chat", "address": "https://models.example/v1", "credential": "plain-key", "models": {} }));
    client.done("model.add", json!({ "name": MODEL, "names": { "harnesses": [{ "harness": "claude-code", "name": MODEL }] }, "accounts": ["Plain"] }));
    let mut fields = json!({ "harness": "claude-code", "model": MODEL });
    for (key, value) in role.as_object().cloned().unwrap_or_default() {
        fields[key] = value;
    }
    let (project, _) = client.project_with("Exports", fields);
    let (node_id, node_key) = hub.pair("the laptop");
    let node = match StandIn::hello_full(&hub.address(), &node_id, &node_key, None, false, features).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    let thread: ThreadId = client.created("thread.create", json!({ "title": "The export", "project": project })).parse().unwrap();
    let features = features.iter().map(|feature| (*feature).to_owned()).collect();
    World { _scratch: scratch, hub, client, node, node_id, node_key, features, project, thread }
}

const FEATURES: &[&str] = &["durable_steer", "system_message", HUB_COMPACT_FEATURE];

fn cold_role() -> Value {
    json!({ "auto_compact_cold_over": MARK })
}

impl World {
    /// Its first turn, run to its end, its context at `context` tokens as
    /// the record holds it. Returns the next piece's number.
    async fn ran(&mut self, context: u64) -> u64 {
        let thread = self.thread.clone();
        self.ran_on(&thread, context).await
    }

    /// [`World::ran`] for `thread`.
    async fn ran_on(&mut self, thread: &ThreadId, context: u64) -> u64 {
        let thread = thread.clone();
        self.client.done("thread.send", json!({ "thread": thread, "text": "Start the invoice export" }));
        let first = turn_of(&mut self.node, &thread).await;
        assert!(first.compact.is_none(), "a first turn is never a compaction");
        begun(&mut self.node, &thread, &first, 1).await;
        self.node.send(&NodeFrame::Context(ContextFrame { thread: thread.clone(), used: Some(context), limit: Some(1_000_000), at: now_ms() })).await;
        self.node.send(&NodeFrame::Entry(piece(&thread, 2, EntryBody::Text { text: "The export is half done.".into() }))).await;
        self.node.until("the reply, acknowledged", |frame| acked(frame, &thread, 2)).await;
        let client = &mut self.client;
        wait("its context, in the record", SOON, || (used(&client.thread(thread.as_str()).0) == Some(context)).then_some(()));
        ended_at(&mut self.node, &thread, 3, TurnOutcome::Completed).await;
        self.client.at_rest(thread.as_str(), 2, SOON);
        4
    }

    fn send(&mut self, text: &str) {
        self.client.done("thread.send", json!({ "thread": self.thread, "text": text }));
    }

    fn row(&mut self) -> Value {
        self.client.thread(self.thread.as_str()).0
    }

    /// A client seated as `thread`, as its own agent.
    fn seat(&self, thread: &str) -> Client {
        let key = std::fs::read_to_string(self.hub.data.join("local.key")).expect("the hub's local key");
        Client::connect(&self.hub.socket(), json!({ "kind": "seat", "thread": thread, "key": key.trim() }))
    }

    /// The stand-in node's connection lost, and the hub knowing it: what
    /// stands in its place until [`World::back`] is another machine's.
    async fn lost(&mut self) {
        let (id, key) = self.hub.pair("a spare");
        let features: Vec<&str> = self.features.iter().map(String::as_str).collect();
        let spare = match StandIn::hello_full(&self.hub.address(), &id, &key, None, false, &features).await {
            Greeted::Welcomed(node, _) => node,
            Greeted::Refused(why) => panic!("not welcomed: {why}"),
        };
        std::mem::replace(&mut self.node, spare).close().await;
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    /// The stand-in node back, saying `live` runs there: after its hub
    /// restarted (`restart`), or after only its own connection was lost.
    async fn back(&mut self, restart: bool, live: &[ThreadId]) {
        if restart {
            self.hub.stop();
            self.hub.start_again();
            self.client = self.hub.client();
        }
        let features: Vec<&str> = self.features.iter().map(String::as_str).collect();
        let fresh = match StandIn::hello_full(&self.hub.address(), &self.node_id, &self.node_key, Some(live), false, &features).await {
            Greeted::Welcomed(node, _) => node,
            Greeted::Refused(why) => panic!("not welcomed again: {why}"),
        };
        let gone = std::mem::replace(&mut self.node, fresh);
        if !restart {
            gone.close().await;
        }
    }
}

/// The record's turn of `row` now, if it runs one.
fn running_turn(row: &Value) -> Option<String> {
    (row["state"] == "running").then(|| row["turn"].as_str().map(str::to_owned)).flatten()
}

async fn cold() {
    tokio::time::sleep(Duration::from_millis(COLD_MS + 600)).await;
}

/// Idle past the boundary, over its mark: compacted first by a turn of the
/// hub's own (`/compact` and the checklist, nothing of the message), the
/// message kept in its queue; once that turn ends, the message runs on the
/// compacted session, and the record holds the after as its context.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cold_thread_over_its_mark_is_compacted_first_and_its_message_runs_after() {
    let mut w = world("cold-compaction", FEATURES, cold_role()).await;
    let thread = w.thread.clone();
    let seq = w.ran(900_000).await;
    cold().await;
    w.send("Where were we?");
    let compact = turn_of(&mut w.node, &thread).await;
    let asked = compact.compact.clone().expect("a compaction turn first");
    let instructions = asked.instructions.unwrap_or_default();
    assert!(instructions.contains("checkpoint") && instructions.contains("the next step"), "{instructions}");
    assert!(compact.message.id.starts_with("compact-"), "{}", compact.message.id);
    assert!(!compact.message.text.contains("Where were we?"), "nothing of the message: {}", compact.message.text);
    assert!(compact.opening.is_none() && compact.message.context.is_none(), "no opening and no context");
    assert_eq!(compact.harness.as_deref(), Some("claude-code"));
    assert_eq!(queued_texts(&w.row()), vec!["Where were we?".to_owned()], "the message waits in its queue");

    begun(&mut w.node, &thread, &compact, seq).await;
    w.node.send(&NodeFrame::Entry(piece(&thread, seq + 1, compaction(900_000, 40_000)))).await;
    ended_at(&mut w.node, &thread, seq + 2, TurnOutcome::Completed).await;

    let next = turn_of(&mut w.node, &thread).await;
    assert!(next.compact.is_none(), "the message itself, not another compaction");
    assert!(next.message.text.contains("Where were we?"), "{}", next.message.text);
    let client = &mut w.client;
    wait("the after, as its context", SOON, || (used(&client.thread(thread.as_str()).0) == Some(40_000)).then_some(()));
    let told = w.client.events().into_iter().find(|event| event["kind"] == "thread.compacted" && event["row"]["id"] == thread.as_str()).expect("thread.compacted");
    assert_eq!((told["detail"]["before_tokens"].as_u64(), told["detail"]["after_tokens"].as_u64(), told["detail"]["trigger"].as_str()), (Some(900_000), Some(40_000), Some("manual")), "{told}");
}

/// A compaction that leaves the context over the mark, or fails, never
/// runs again before the message: the message runs next.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_compaction_that_fails_or_leaves_it_over_its_mark_never_loops() {
    let mut w = world("cold-compaction-once", FEATURES, cold_role()).await;
    let thread = w.thread.clone();
    let seq = w.ran(900_000).await;
    cold().await;
    w.send("Where were we?");
    let compact = turn_of(&mut w.node, &thread).await;
    assert!(compact.compact.is_some());
    begun(&mut w.node, &thread, &compact, seq).await;
    ended_at(&mut w.node, &thread, seq + 1, TurnOutcome::Failed).await;
    let next = turn_of(&mut w.node, &thread).await;
    assert!(next.compact.is_none() && next.message.text.contains("Where were we?"), "the message runs as it is: {:?}", next.compact);
}

/// A compaction its node refuses: the message runs as it is.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_refused_compaction_lets_the_message_run() {
    let mut w = world("cold-compaction-refused", FEATURES, cold_role()).await;
    let thread = w.thread.clone();
    w.ran(900_000).await;
    cold().await;
    w.send("Where were we?");
    let compact = turn_of(&mut w.node, &thread).await;
    assert!(compact.compact.is_some());
    answer(&mut w.node, &compact.id, false).await;
    let next = turn_of(&mut w.node, &thread).await;
    assert!(next.compact.is_none() && next.message.text.contains("Where were we?"));
}

/// Hot (within the boundary), never: the message runs at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hot_thread_is_never_compacted() {
    let mut w = world("cold-compaction-hot", FEATURES, cold_role()).await;
    let thread = w.thread.clone();
    w.ran(900_000).await;
    w.send("And the next part?");
    let next = turn_of(&mut w.node, &thread).await;
    assert!(next.compact.is_none() && next.message.text.contains("And the next part?"));
}

/// Under its mark, a role that does not compact `auto`, a role naming no
/// mark, or a node without `hub_compact`: never, however cold.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn under_its_mark_asking_first_or_on_an_older_node_it_is_never_compacted() {
    for (name, features, role, context) in [
        ("cold-compaction-under", FEATURES, cold_role(), MARK - 1),
        ("cold-compaction-ask", FEATURES, json!({ "auto_compact_cold_over": MARK, "compact": "ask" }), 900_000),
        ("cold-compaction-no-mark", FEATURES, json!({}), 900_000),
        ("cold-compaction-old-node", &["durable_steer", "system_message"][..], cold_role(), 900_000),
    ] {
        let mut w = world(name, features, role).await;
        let thread = w.thread.clone();
        w.ran(context).await;
        cold().await;
        w.send("Where were we?");
        let next = turn_of(&mut w.node, &thread).await;
        assert!(next.compact.is_none() && next.message.text.contains("Where were we?"), "{name}: {:?}", next.compact);
    }
}

/// `thread.compact` with a handoff: the next turn, hot as it is, is
/// compacted first, told the handoff; its message runs after.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn thread_compact_compacts_the_next_turn_first_keeping_its_handoff() {
    let mut w = world("cold-compaction-asked", FEATURES, json!({})).await;
    let thread = w.thread.clone();
    let seq = w.ran(120_000).await;
    w.client.done("thread.compact", json!({ "thread": thread, "handoff": "Branch wip/export; base 1a2b..3c4d; job_9 green; next: the CSV." }));
    w.send("Phase two: the CSV");
    let compact = turn_of(&mut w.node, &thread).await;
    let instructions = compact.compact.clone().expect("compacted first").instructions.unwrap_or_default();
    assert!(instructions.contains("Branch wip/export; base 1a2b..3c4d; job_9 green; next: the CSV."), "{instructions}");
    begun(&mut w.node, &thread, &compact, seq).await;
    w.node.send(&NodeFrame::Entry(piece(&thread, seq + 1, compaction(120_000, 9_000)))).await;
    ended_at(&mut w.node, &thread, seq + 2, TurnOutcome::Completed).await;
    let next = turn_of(&mut w.node, &thread).await;
    assert!(next.compact.is_none() && next.message.text.contains("Phase two: the CSV"));
}

/// A role that caps its window at 200k says so on every turn
/// (`modelOptions.contextWindow`); one that does not says nothing of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_role_capped_at_200k_says_so_on_its_turns() {
    for (name, role, said) in [("context-window-200k", json!({ "context_window": "200k" }), Some("200k")), ("context-window-default", json!({ "context_window": "default" }), None), ("context-window-unset", json!({}), None)] {
        let mut w = world(name, FEATURES, role).await;
        let thread = w.thread.clone();
        w.send("Start");
        let first = turn_of(&mut w.node, &thread).await;
        assert_eq!(first.model_options.get("contextWindow").and_then(Value::as_str), said, "{name}");
        assert!(first.model.as_deref().is_none_or(|m| m.contains(MODEL)), "{name}: never another model: {:?}", first.model);
    }
}

/// A Claude Code thread of a project linking a repository that takes no AI
/// attribution, under a role capped at 200k: its turn says both
/// (`contextWindow` and `noAiAttribution`), and so does the compaction turn
/// before its next message, neither in place of the other (the node
/// replaces a thread's options on every turn, so a frame without one would
/// drop it, and flip a live-applied attribution off and on around
/// `/compact`). The same project, its repository taking attribution: the
/// cap alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_strict_projects_claude_turns_and_compactions_carry_no_ai_attribution_beside_the_cap() {
    for (name, strict) in [("no-ai-attribution-strict", true), ("no-ai-attribution-plain", false)] {
        let mut w = world(name, FEATURES, json!({ "auto_compact_cold_over": MARK, "context_window": "200k" })).await;
        let account = w.client.created("git_account.add", json!({ "forge": "github", "host": "github.com", "login": "octo", "sign_in": { "kind": "app", "secret_ref": "git:octo" } }));
        w.client.done("project.set_repos", json!({ "project": w.project, "repos": [{ "repo": "acme/export", "git_account": account, "no_ai_attribution": strict }] }));
        let said = |turn: &StartTurn| (turn.model_options.get("contextWindow").and_then(Value::as_str).map(str::to_owned), turn.model_options.get("noAiAttribution").cloned());
        let want = (Some("200k".to_owned()), strict.then_some(Value::Bool(true)));
        let thread = w.thread.clone();

        w.send("Start the invoice export");
        let first = turn_of(&mut w.node, &thread).await;
        assert!(first.compact.is_none());
        assert_eq!(said(&first), want, "{name}: the turn ({:?})", first.model_options);
        assert_eq!(first.model_options.len(), 1 + usize::from(strict), "{name}: nothing else ({:?})", first.model_options);
        begun(&mut w.node, &thread, &first, 1).await;
        w.node.send(&NodeFrame::Context(ContextFrame { thread: thread.clone(), used: Some(180_000), limit: Some(200_000), at: now_ms() })).await;
        w.node.send(&NodeFrame::Entry(piece(&thread, 2, EntryBody::Text { text: "The export is half done.".into() }))).await;
        w.node.until("the reply, acknowledged", |frame| acked(frame, &thread, 2)).await;
        let client = &mut w.client;
        wait("its context, in the record", SOON, || (used(&client.thread(thread.as_str()).0) == Some(180_000)).then_some(()));
        ended_at(&mut w.node, &thread, 3, TurnOutcome::Completed).await;
        w.client.at_rest(thread.as_str(), 2, SOON);

        cold().await;
        w.send("Where were we?");
        let compact = turn_of(&mut w.node, &thread).await;
        assert!(compact.compact.is_some(), "{name}: a compaction turn first");
        assert_eq!(said(&compact), want, "{name}: the compaction turn ({:?})", compact.model_options);
        assert_eq!(compact.model_options, first.model_options, "{name}: the compaction's options are its turns'");
        begun(&mut w.node, &thread, &compact, 4).await;
        w.node.send(&NodeFrame::Entry(piece(&thread, 5, compaction(180_000, 20_000)))).await;
        ended_at(&mut w.node, &thread, 6, TurnOutcome::Completed).await;
        let next = turn_of(&mut w.node, &thread).await;
        assert!(next.compact.is_none() && next.message.text.contains("Where were we?"));
        assert_eq!(said(&next), want, "{name}: the message's turn after ({:?})", next.model_options);
    }
}

/// A cold thread over its mark, its compaction handed for "Where were we?"
/// (still first in its queue): the world and that compaction turn.
async fn compacting(name: &str, env: &[(&str, &str)]) -> (World, StartTurn, u64) {
    compacting_on(name, FEATURES, env).await
}

/// [`compacting`], on a node that says `features`.
async fn compacting_on(name: &str, features: &[&str], env: &[(&str, &str)]) -> (World, StartTurn, u64) {
    let mut w = world_with(name, features, cold_role(), env).await;
    let seq = w.ran(900_000).await;
    cold().await;
    w.send("Where were we?");
    let thread = w.thread.clone();
    let compact = turn_of(&mut w.node, &thread).await;
    assert!(compact.compact.is_some(), "a compaction turn first");
    assert_eq!(queued_texts(&w.row()), vec!["Where were we?".to_owned()]);
    (w, compact, seq)
}

/// The record's turn ended interrupted, its message gone from the queue
/// unanswered, and never run after.
async fn ended_stopped_and_never_run(w: &mut World) {
    let thread = w.thread.clone();
    let client = &mut w.client;
    let row = wait("the turn, ended", SOON, || {
        let row = client.thread(thread.as_str()).0;
        (row["state"] != "running").then_some(row)
    });
    assert_eq!(row["last_turn"]["how"], "interrupted", "{row}");
    assert!(queued_texts(&row).is_empty(), "the message left the queue: {row}");
    no_turn_of(&mut w.node, &thread, Duration::from_secs(3)).await;
    assert!(queued_texts(&w.row()).is_empty());
}

/// P1-2 (a): stopped before its node began the compaction: its message
/// leaves the queue and the turn ends interrupted; never run after.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stop_before_the_compaction_begins_ends_the_turn_and_lets_its_message_go() {
    let (mut w, compact, _) = compacting("cold-compaction-stop-before", &[]).await;
    let thread = w.thread.clone();
    w.client.done("thread.interrupt", json!({ "thread": thread }));
    let stop = stop_of(&mut w.node, &thread).await;
    // The node's word on the compaction comes first: not begun, stopped.
    not_begun_stopped(&mut w.node, &compact.id).await;
    answer(&mut w.node, &stop.id, true).await;
    ended_stopped_and_never_run(&mut w).await;
}

/// P1-2 (b): stopped while the compaction runs: its end is the record's
/// turn's, interrupted, and its message leaves the queue; never run after.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stop_while_the_compaction_runs_ends_the_turn_and_lets_its_message_go() {
    let (mut w, compact, seq) = compacting("cold-compaction-stop-running", &[]).await;
    let thread = w.thread.clone();
    begun(&mut w.node, &thread, &compact, seq).await;
    w.client.done("thread.interrupt", json!({ "thread": thread }));
    let stop = stop_of(&mut w.node, &thread).await;
    answer(&mut w.node, &stop.id, true).await;
    ended_at(&mut w.node, &thread, seq + 1, TurnOutcome::Interrupted).await;
    ended_stopped_and_never_run(&mut w).await;
}

/// The stopped message is said in its thread, once, and runs in no turn: read
/// for a while past the first word of it.
async fn said_once_and_never_run(w: &mut World, message: &str) {
    let (thread, mut said) = (w.thread.clone(), Vec::new());
    let deadline = Instant::now() + QUICK;
    let mut first: Option<Instant> = None;
    while first.is_none_or(|at| at.elapsed() < Duration::from_secs(2)) {
        assert!(Instant::now() < deadline, "said in time: {said:?}");
        match w.node.next(Duration::from_millis(250)).await {
            Ok(HubFrame::StartTurn(turn)) if turn.thread == thread => panic!("a turn was sent where none may go: {}", turn.message.text),
            Ok(HubFrame::ThreadEntry(order)) if order.thread == thread => {
                first.get_or_insert_with(Instant::now);
                said.push(order);
            }
            Ok(_) => {}
            Err(why) if why.contains("no frame in time") => {}
            Err(why) => panic!("the line: {why}"),
        }
    }
    assert_eq!(said.len(), 1, "said once: {said:?}");
    assert_eq!(said[0].key, format!("stopped:{message}"));
    assert!(matches!(&said[0].entry, EntryBody::Message { text, .. } if text == "Where were we?"), "{:?}", said[0].entry);
    let row = w.row();
    assert_eq!(row["last_turn"]["how"], "interrupted", "{row}");
    assert!(row["state"] != "running" && queued_texts(&row).is_empty(), "{row}");
}

const FEATURES_WITH_ENTRIES: &[&str] = &["durable_steer", "system_message", HUB_COMPACT_FEATURE, pill_proto::wire::THREAD_ENTRY_FEATURE];

/// Review 1 P1-2: stopped once its compaction is over (lost with its node's
/// connection) and before its message is sent, that message is still said in
/// the thread as it leaves the queue: what is kept as handed is the
/// compaction, never the message.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stop_between_a_compaction_and_its_message_leaves_the_message_in_the_thread() {
    let (mut w, compact, _) = compacting_on("cold-compaction-stop-between", FEATURES_WITH_ENTRIES, &[]).await;
    let thread = w.thread.clone();
    let message = w.row()["queued"][0]["id"].as_str().expect("its message").to_owned();
    answer(&mut w.node, &compact.id, true).await;
    w.lost().await;
    w.client.done("thread.interrupt", json!({ "thread": thread }));
    w.back(false, &[]).await;
    said_once_and_never_run(&mut w, &message).await;
}

/// Review 1 P1-2: its node gone for good while the compaction runs, a stop
/// still to reach it. The compaction began there, not the message: it is said
/// in the thread, out of the queue, once a node is back to write it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stop_whose_node_dies_compacting_leaves_the_message_in_the_thread() {
    let (mut w, compact, seq) = compacting_on("cold-compaction-stop-away", FEATURES_WITH_ENTRIES, &[("PILL_HUB_NODE_AWAY_MS", "1500")]).await;
    let thread = w.thread.clone();
    let message = w.row()["queued"][0]["id"].as_str().expect("its message").to_owned();
    begun(&mut w.node, &thread, &compact, seq).await;
    w.lost().await;
    w.client.done("thread.interrupt", json!({ "thread": thread }));
    let client = &mut w.client;
    let row = wait("the turn, ended for its node", SOON, || {
        let row = client.thread(thread.as_str()).0;
        (row["state"] != "running").then_some(row)
    });
    assert!(queued_texts(&row).is_empty(), "{row}");
    w.back(false, &[]).await;
    said_once_and_never_run(&mut w, &message).await;
}

/// P2-1: a steer while the compaction runs never goes into `/compact`: it
/// waits in the queue behind the turn's own message, which runs first.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steer_during_a_compaction_waits_behind_the_turns_message() {
    let (mut w, compact, seq) = compacting("cold-compaction-steer", &[]).await;
    let thread = w.thread.clone();
    begun(&mut w.node, &thread, &compact, seq).await;
    w.client.done("thread.steer", json!({ "thread": thread, "text": "Use March" }));
    let client = &mut w.client;
    wait("the steer, queued behind the message", SOON, || (queued_texts(&client.thread(thread.as_str()).0) == ["Where were we?", "Use March"]).then_some(()));
    w.node.send(&NodeFrame::Entry(piece(&thread, seq + 1, compaction(900_000, 40_000)))).await;
    ended_at(&mut w.node, &thread, seq + 2, TurnOutcome::Completed).await;
    // Nothing was steered into the compaction, and the message runs first.
    let next = tokio::time::timeout(
        QUICK,
        w.node.until("the message's turn", |frame| match frame {
            HubFrame::Steer(steer) if steer.thread == thread => panic!("steered into the compaction: {}", steer.message.text),
            HubFrame::StartTurn(turn) if turn.thread == thread => Some(turn.clone()),
            _ => None,
        }),
    )
    .await
    .expect("the message's turn in time");
    assert!(next.compact.is_none() && next.message.text.contains("Where were we?"), "{}", next.message.text);
    assert!(next.message.text.find("Where were we?") < next.message.text.find("Use March").or(Some(usize::MAX)), "the message first: {}", next.message.text);
}

/// P2-2: a compaction its node took and never began holds the thread no
/// longer than its deadline: let go, its message runs, and the turns after
/// it are never held.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_compaction_taken_and_never_begun_lets_its_message_run_at_its_deadline() {
    let (mut w, compact, seq) = compacting("cold-compaction-never-begun", &[("PILL_HUB_COMPACT_DEADLINE_MS", "1500")]).await;
    let thread = w.thread.clone();
    answer(&mut w.node, &compact.id, true).await;
    let next = turn_of(&mut w.node, &thread).await;
    assert!(next.compact.is_none() && next.message.text.contains("Where were we?"), "{:?} {}", next.compact, next.message.text);
    // The turn after it runs as any, never held behind the old compaction.
    begun(&mut w.node, &thread, &next, seq).await;
    ended_at(&mut w.node, &thread, seq + 1, TurnOutcome::Completed).await;
    w.client.at_rest(thread.as_str(), seq, SOON);
    w.send("And the next part?");
    let after = turn_of(&mut w.node, &thread).await;
    assert!(after.compact.is_none() && after.message.text.contains("And the next part?"));
}

/// P2-3: a compaction still running when its hub restarts, or when its
/// node's connection is lost and back: its end is still the compaction's.
/// Its message runs in the same record turn, never that turn ended with
/// the message unanswered.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_compaction_running_across_a_restart_or_a_reconnect_still_lets_its_message_run() {
    for (name, restart) in [("cold-compaction-restart", true), ("cold-compaction-reconnect", false)] {
        let (mut w, compact, seq) = compacting(name, &[]).await;
        let thread = w.thread.clone();
        begun(&mut w.node, &thread, &compact, seq).await;
        let turn = running_turn(&w.row()).expect("a turn runs");
        w.back(restart, std::slice::from_ref(&thread)).await;
        w.node.send(&NodeFrame::Entry(piece(&thread, seq + 1, compaction(900_000, 40_000)))).await;
        ended_at(&mut w.node, &thread, seq + 2, TurnOutcome::Completed).await;
        let next = turn_of(&mut w.node, &thread).await;
        assert!(next.compact.is_none() && next.message.text.contains("Where were we?"), "{name}: {:?} {}", next.compact, next.message.text);
        let row = w.row();
        assert_eq!(running_turn(&row).as_deref(), Some(turn.as_str()), "{name}: the same record turn runs the message: {row}");
        assert_ne!(row["last_turn"]["turn"].as_str(), Some(turn.as_str()), "{name}: never ended with its message unanswered: {row}");
    }
}

/// P2-5: a helper (`parent: { as: "helper" }`) in a role that compacts at a
/// cold boundary is compacted first as any thread is, and its message runs
/// after.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cold_helper_over_its_roles_mark_is_compacted_first_and_its_message_runs_after() {
    // Seats (`PILL_HUB_DEMO_SEATS=1`) let the lead start its helper.
    let mut w = world_with("cold-compaction-helper", FEATURES, json!({}), &[("PILL_HUB_DEMO_SEATS", "1")]).await;
    let lead = w.thread.clone();
    let role = w.client.created("role.create", json!({ "scope": { "kind": "project", "project": w.project }, "name": "Worker", "harness": "claude-code", "model": MODEL, "auto_compact_cold_over": MARK }));
    let helper: ThreadId = w.seat(lead.as_str()).created("thread.create", json!({ "title": "Helper", "project": w.project, "role": role, "harness": "claude-code", "parent": { "thread": lead, "as": "helper" } })).parse().unwrap();
    let seq = w.ran_on(&helper, 900_000).await;
    cold().await;
    w.client.done("thread.send", json!({ "thread": helper, "text": "Where were we?" }));
    let compact = turn_of(&mut w.node, &helper).await;
    let instructions = compact.compact.clone().expect("a compaction turn first").instructions.unwrap_or_default();
    assert!(instructions.contains("checkpoint"), "{instructions}");
    assert!(!compact.message.text.contains("Where were we?"));
    begun(&mut w.node, &helper, &compact, seq).await;
    w.node.send(&NodeFrame::Entry(piece(&helper, seq + 1, compaction(900_000, 40_000)))).await;
    ended_at(&mut w.node, &helper, seq + 2, TurnOutcome::Completed).await;
    let next = turn_of(&mut w.node, &helper).await;
    assert!(next.compact.is_none() && next.message.text.contains("Where were we?"), "{}", next.message.text);
    let client = &mut w.client;
    wait("the after, as its context", SOON, || (used(&client.thread(helper.as_str()).0) == Some(40_000)).then_some(()));
}
