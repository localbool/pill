//! Wave HM-6: hub-side per-turn relevance injection. With every turn of a
//! project's thread (a Discussion's and an active worker's alike) the hub
//! looks the incoming words up in the project's curated memory
//! (`curated_fts`, read as the thread reads it, no model, no network) and
//! tells the turn the one to three documents that bear on it, as
//! `[Relevant project context]` in the message's context, never the
//! opening: so a decision settled in one of twenty Discussions reaches
//! every sibling and a worker on their next relevant turn with the cached
//! prompt untouched. Nothing is told for an unrelated turn, a thread's own
//! decision, what its pulse delta already says, across a sealed
//! compartment, where memory is off, nor to an archived or hidden
//! check-in thread; and never more than 700 B of UTF-8.
//!
//! Run with `cargo test -p pill-hub --test hive hive_sibling_propagation::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::recall::{build_turn_relevance_block, RelevanceTold, RELEVANCE_BYTES, RELEVANCE_HEAD, RELEVANCE_HITS_MOST};
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::transcript::{EntryBody, Progress};
use pill_proto::wire::{Applied, EntryFrame, HubFrame, NodeFrame, StartTurn, ToolCallFrame, TurnOutcome};
use pill_proto::{AssistantSession, IdGen, NodeId, SessionContext, Thread, ThreadId, ThreadOrigin, ThreadState, Tier};
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;

/// The decision settled in D1.
const DECIDED: &str = "Use Postgres 16 as the primary database engine for billing";

/// A worker's delegation brief: long, about the decision among much else.
const BRIEF: &str = "Step 1 implement: migrate the billing service's primary database engine. The owner settled Postgres for billing; \
wire the new connection pool, update the schema migration scripts, add retry logic to the ledger writer, move the nightly export job \
to the replica, document the rollback plan in the runbook, and open a draft pull request with screenshots of the admin dashboard once \
the integration tests pass on the cloud sandbox.";

fn turn_for<'a>(thread: &'a ThreadId) -> impl Fn(&HubFrame) -> Option<StartTurn> + 'a {
    move |frame| match frame {
        HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
        _ => None,
    }
}

/// The relevance block a turn was told, if any: from its head to the next
/// part of the context.
fn relevance_of(turn: &StartTurn) -> Option<String> {
    let context = turn.message.context.as_deref()?;
    let at = context.find(RELEVANCE_HEAD)?;
    let rest = &context[at..];
    Some(rest.split("\n\n").next().unwrap_or(rest).to_owned())
}

/// Everything a turn was told before its words.
fn context_of(turn: &StartTurn) -> String {
    turn.message.context.clone().unwrap_or_default()
}

/// The opening never carries the relevance block, nor a rule said with
/// every turn.
fn opening_has_no_relevance(turn: &StartTurn) {
    if let Some(opening) = &turn.opening {
        let text = serde_json::to_string(opening).unwrap();
        assert!(!text.contains(RELEVANCE_HEAD), "the relevance block is never part of the opening: {text}");
    }
    assert!(turn.turn_rules.iter().all(|rule| !rule.contains(RELEVANCE_HEAD)), "{:?}", turn.turn_rules);
}

/// The first thread id a text names other than `not`.
fn other_thread_in(text: &str, not: &str) -> String {
    let mut at = 0;
    while let Some(found) = text[at..].find("thr_") {
        let start = at + found;
        let id: String = text[start..].chars().take(30).collect();
        if id.len() == 30 && id != not && ThreadId::parse(&id).is_ok() {
            return id;
        }
        at = start + 4;
    }
    panic!("no other thread named in {text}");
}

struct World {
    _scratch: Scratch,
    hub: Hub,
    clock: Arc<ManualClock>,
    client: Client,
    node: StandIn,
    seq: std::collections::HashMap<ThreadId, u64>,
}

impl World {
    async fn start(name: &str) -> World {
        let scratch = Scratch::new(name);
        let data = scratch.dir.join("hub");
        std::fs::create_dir_all(&data).unwrap();
        let clock = Arc::new(ManualClock::at(T0));
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
        let hub = Hub::start(config, clock.clone()).await.unwrap();
        let node_id: NodeId = IdGen::new().id(1);
        let key = "the-key-this-node-was-given";
        let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
        client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
        client.harness("a-harness");
        let (node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
        World { _scratch: scratch, hub, clock, client, node, seq: Default::default() }
    }

    fn next_seq(&mut self, thread: &ThreadId) -> u64 {
        let seq = self.seq.entry(thread.clone()).or_insert(0);
        *seq += 1;
        *seq
    }

    /// Sends a thread a message and takes the turn it starts.
    async fn turn(&mut self, thread: &str, text: &str) -> StartTurn {
        let id = thread_id(thread);
        self.client.done("thread.send", json!({ "thread": thread, "text": text }));
        let turn = self.node.until(&format!("the turn of {thread} for {text:?}"), turn_for(&id)).await;
        self.node.applied(&turn.id).await;
        assert_eq!(turn.message.text, text, "the message's words are as written");
        let seq = self.next_seq(&id);
        self.node.send(&NodeFrame::Entry(mark_piece(&id, seq, started()))).await;
        self.node.until("the start, acknowledged", |frame| acked(frame, &id, seq)).await;
        opening_has_no_relevance(&turn);
        turn
    }

    /// Ends the running turn after its node compacted its context: the
    /// opening it held is forgotten, so its next turn starts afresh.
    async fn compact_and_finish(&mut self, thread: &str) {
        let id = thread_id(thread);
        let seq = self.next_seq(&id);
        let compaction = EntryFrame {
            thread: id.clone(),
            seq,
            at: now_ms(),
            block: seq,
            open: false,
            entry: Some(EntryBody::Compaction { before: 180_000, after: 20_000, state: Progress::Done, summary: "Where the work stands".into(), trigger: None }),
            detail: None,
            turn: None,
            ask: None,
            retract: false,
        };
        self.node.send(&NodeFrame::Entry(compaction)).await;
        self.node.until("the compaction, acknowledged", |frame| acked(frame, &id, seq)).await;
        self.finish(thread).await;
    }

    /// Ends the running turn.
    async fn finish(&mut self, thread: &str) {
        let id = thread_id(thread);
        let seq = self.next_seq(&id);
        self.node.send(&NodeFrame::Entry(mark_piece(&id, seq, ended(TurnOutcome::Completed)))).await;
        self.node.until("the end, acknowledged", |frame| acked(frame, &id, seq)).await;
        self.client.at_rest(thread, 0, Duration::from_secs(10));
    }

    /// A turn, ended at once: what it was told.
    async fn exchange(&mut self, thread: &str, text: &str) -> StartTurn {
        let turn = self.turn(thread, text).await;
        self.finish(thread).await;
        turn
    }

    /// Calls a tool as a thread whose turn runs, and gives its result.
    async fn call(&mut self, n: &str, thread: &str, tool: &str, arguments: serde_json::Value) -> String {
        self.node.send(&NodeFrame::ToolCall(ToolCallFrame { call: n.into(), thread: thread_id(thread), tool: tool.into(), arguments, at: now_ms() })).await;
        let result = self
            .node
            .until("the tool's result", |frame| match frame {
                HubFrame::ToolResult(result) if result.call == n => Some(result.clone()),
                _ => None,
            })
            .await;
        assert_eq!(result.error, None, "{tool}: {result:?}");
        result.content
    }

    /// A thread's row as the record keeps it.
    async fn row(&self, thread: &str) -> Thread {
        let id = thread.to_owned();
        self.hub.record.read(move |store| Ok(store.find::<Thread>(&id)?.expect("the thread"))).await.unwrap()
    }

    /// The relevance block `row` would be told for `query` now, read
    /// directly from the record as a turn's start reads it.
    async fn relevance_for(&self, row: Thread, query: &str) -> pill_hub::recall::TurnRelevance {
        let (query, now) = (query.to_owned(), self.clock_now());
        self.hub.record.read(move |store| Ok(build_turn_relevance_block(store, &row, &query, None, &RelevanceTold::default(), now))).await.unwrap()
    }

    /// As [`World::relevance_for`], after what `before` says the thread was
    /// told lately.
    async fn relevance_after(&self, row: Thread, query: &str, before: RelevanceTold) -> pill_hub::recall::TurnRelevance {
        let (query, now) = (query.to_owned(), self.clock_now());
        self.hub.record.read(move |store| Ok(build_turn_relevance_block(store, &row, &query, None, &before.next_turn(now), now))).await.unwrap()
    }

    fn clock_now(&self) -> i64 {
        use pill_hub::Clock;
        self.clock.now()
    }
}

/// Turns a project's memory off, through the ask it raises.
fn memory_off(member: &mut Client, project: &str) {
    let asked = member.done("project.set_memory", json!({ "project": project, "on": false }));
    let ask = asked["output"]["ask"]["id"].as_str().expect("turning memory off is asked").to_owned();
    member.done("ask.answer", json!({ "ask": ask, "part": "p1", "value": { "kind": "yes" }, "through": "the app" }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_decision_in_one_of_twenty_discussions_reaches_every_sibling_and_a_worker_within_one_turn() {
    let mut world = World::start("hive-sibling-propagation").await;
    let (project, _) = world.client.project_with("Billing platform", json!({ "harness": "a-harness" }));
    // Another project behind a sealed wall, deciding the same topic
    // otherwise: nothing of it ever crosses.
    let (vault, _) = world.client.project_with("Client vault", json!({ "harness": "a-harness" }));
    let sealed = world.client.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    world.client.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    // And a project whose memory is off, with the same decision made
    // before it was turned off.
    let (quiet, _) = world.client.project_with("Quiet billing", json!({ "harness": "a-harness" }));

    // Twenty open Discussions, each with a first turn behind it.
    let mut ds: Vec<String> = Vec::new();
    for n in 1..=20 {
        let d = world.client.created("thread.create", json!({ "title": format!("D{n} billing thread"), "project": project }));
        ds.push(d);
    }
    // D1 starts a worker in one of the project's roles (not a Discussion).
    let role = world.client.created("role.create", json!({ "scope": { "kind": "project", "project": project }, "name": "Worker", "harness": "a-harness" }));
    world.turn(&ds[0], "Set up the team for the quarter").await;
    let made = world.call("w1", &ds[0], "thread_create", json!({ "project": project, "role": role, "title": "Billing worker" })).await;
    let worker = other_thread_in(&made, &ds[0]);
    world.finish(&ds[0]).await;
    for d in ds.clone().iter().skip(1) {
        world.exchange(d, "Say hello to the team").await;
    }
    // The sealed project's Discussion waits, queued, for a node its
    // compartment reaches: it runs no turn here, and is read directly.
    let audit = world.client.created("thread.create", json!({ "title": "Vault audit", "project": vault }));
    let hush = world.client.created("thread.create", json!({ "title": "Quiet talk", "project": quiet }));
    world.exchange(&hush, "Say hello to the quiet team").await;

    // The decisions: the owner settles the database in D1; the sealed
    // project and the quiet one settle theirs.
    let first = id_of(world.client.done("decision.record", json!({ "project": project, "title": "Primary database engine", "statement": DECIDED, "thread": ds[0] })));
    world.client.done("decision.record", json!({ "project": vault, "title": "Primary database engine", "statement": "Use Oracle 23 as the primary database engine for billing", "thread": audit }));
    world.client.done("decision.record", json!({ "project": quiet, "title": "Primary database engine", "statement": "Use SQLite 3 as the primary database engine for billing", "thread": hush }));
    memory_off(&mut world.client, &quiet);

    // 1. Within one turn, unprompted: the worker (no pulse of its own) is
    // told it by its relevance block, with its provenance, on the long
    // brief it is handed; the opening never changes.
    let asked = "Configure the primary database engine for the billing service";
    let worked = world.exchange(&worker, BRIEF).await;
    let told = relevance_of(&worked).unwrap_or_else(|| panic!("the worker is told the decision: {:?}", worked.message.context));
    assert!(told.contains(&format!("- Owner decision: Primary database engine: {DECIDED} (from 'D1 billing thread', ")), "{told}");
    assert!(told.len() <= RELEVANCE_BYTES, "{} bytes", told.len());
    assert!(!told.contains("dec_") && !told.contains("thr_"), "no raw ids in its words: {told}");
    assert!(!context_of(&worked).contains("[Project pulse"), "a worker is told no pulse");
    for never in ["Oracle", "SQLite"] {
        assert!(!context_of(&worked).contains(never), "{never} crossed a wall: {told}");
    }
    // Its next turn on the same topic is not told it again, unchanged.
    let again = world.exchange(&worker, asked).await;
    assert_eq!(relevance_of(&again), None, "told lately, unchanged: {:?}", again.message.context);
    // Its harness compacts its context: the next turn holds nothing it was
    // told, and is told it again.
    world.turn(&worker, "Note where things stand").await;
    world.compact_and_finish(&worker).await;
    let afresh = world.exchange(&worker, asked).await;
    let retold = relevance_of(&afresh).unwrap_or_else(|| panic!("told again after a compaction: {:?}", afresh.message.context));
    assert!(retold.contains(DECIDED), "{retold}");

    // Every sibling Discussion is told it on its next turn, by its pulse
    // delta (which the relevance block never repeats), with no opening
    // sent again.
    for (n, d) in ds.clone().iter().enumerate().skip(1) {
        let turn = world.exchange(d, "Which primary database engine does the billing service run on?").await;
        let context = context_of(&turn);
        assert!(context.contains(DECIDED), "D{} is told the decision: {context}", n + 1);
        assert_eq!(turn.opening, None, "D{}: no opening churn", n + 1);
        if let Some(block) = relevance_of(&turn) {
            assert!(!block.contains("Postgres"), "D{}: what the delta told is never told twice: {context}", n + 1);
        }
        for never in ["Oracle", "SQLite"] {
            assert!(!context.contains(never), "D{}: {never} crossed a wall: {context}", n + 1);
        }
    }

    // 2. D7 contradicts D1: told D1's decision, with where it came from.
    let d7 = world.exchange(&ds[6], "Two things: move the billing primary database engine to MySQL 8, and also ask design for the new settings icons by Friday").await;
    let told = relevance_of(&d7).unwrap_or_else(|| panic!("the contradiction surfaces D1's decision: {:?}", d7.message.context));
    assert!(told.contains(DECIDED) && told.contains("(from 'D1 billing thread', "), "{told}");
    assert!(told.starts_with(&format!("{RELEVANCE_HEAD}\n- Owner decision: ")), "the owner's decision first: {told}");
    assert_eq!(d7.opening, None);

    // 3. Nothing at all: an unrelated turn, D1's own decision, a turn of
    // no meaningful words, across the sealed wall, where memory is off.
    let unrelated = world.exchange(&ds[2], "Draft the onboarding email copy for new customers").await;
    assert_eq!(relevance_of(&unrelated), None, "{:?}", unrelated.message.context);
    let own = world.exchange(&ds[0], "Double-check the primary database engine for billing").await;
    assert_eq!(relevance_of(&own), None, "never a thread's own decision: {:?}", own.message.context);
    let filler = world.exchange(&ds[3], "ok thanks, can you check?").await;
    assert_eq!(relevance_of(&filler), None, "{:?}", filler.message.context);
    let walled = world.relevance_for(world.row(&audit).await, "Which primary database engine does billing use?").await;
    let walled = walled.text.unwrap_or_default();
    assert!(!walled.contains("Postgres") && !walled.contains("D1 billing"), "never across the sealed wall: {walled}");
    // Turning memory off forgets the project's threads: a Discussion made
    // after it is read directly, as its turn's start would read it.
    let after = world.client.created("thread.create", json!({ "title": "Quiet follow-up", "project": quiet }));
    let hushed = world.relevance_for(world.row(&after).await, "Which primary database engine does billing use?").await;
    assert_eq!(hushed.text, None, "memory off: {hushed:?}");

    // An archived thread and a hidden check-in are told nothing either,
    // where the same words find the decision for a live thread.
    let live = world.row(&ds[8]).await;
    let found = world.relevance_for(live.clone(), asked).await;
    assert!(found.text.as_deref().is_some_and(|t| t.contains(DECIDED)), "{found:?}");
    assert_eq!(found.injected.len(), 1, "{found:?}");
    assert!(found.injected.iter().all(|id| id.starts_with("decision:dec_")), "{found:?}");
    let mut archived = live.clone();
    archived.state = ThreadState::Archived;
    assert_eq!(world.relevance_for(archived, asked).await.text, None, "archived");
    let mut hidden = live.clone();
    hidden.origin = ThreadOrigin::Hub { why: pill_proto::HIVE_CHECK_IN.into(), hidden: true, scope: None };
    assert_eq!(world.relevance_for(hidden, asked).await.text, None, "a hidden check-in");
    let mut projectless = live.clone();
    projectless.project = None;
    assert_eq!(world.relevance_for(projectless, asked).await.text, None, "outside projects");
    let mut routine = live.clone();
    routine.origin = ThreadOrigin::Routine { routine: IdGen::new().id(1), listed: false };
    assert_eq!(world.relevance_for(routine, asked).await.text, None, "a routine's run");
    let mut contact = live;
    contact.assistant = Some(AssistantSession {
        session_context: SessionContext::MessageAssistant,
        contact_id: IdGen::new().id(1),
        contact_name: "A contact".into(),
        contact_tier: Tier::Trusted,
        line: "imessage".into(),
        agent: false,
        stored: false,
        reads: true,
    });
    assert_eq!(world.relevance_for(contact, asked).await.text, None, "a contact's conversation");

    // The owner changes the decision: the worker is told the new one at
    // once (never the one it replaced). Its node refuses that turn, so the
    // next turn that runs is told it again.
    world.client.done("decision.record", json!({ "project": project, "title": "Primary database engine", "statement": "Use Postgres 17 as the primary database engine for billing", "thread": ds[1], "supersedes": first }));
    let id = thread_id(&worker);
    world.client.done("thread.send", json!({ "thread": worker, "text": asked }));
    let refused = world.node.until("the turn the node refuses", turn_for(&id)).await;
    let told = relevance_of(&refused).unwrap_or_else(|| panic!("the changed decision: {:?}", refused.message.context));
    assert!(told.contains("Use Postgres 17") && told.contains("(from 'D2 billing thread', ") && !told.contains("Postgres 16"), "{told}");
    world.node.send(&NodeFrame::Applied(Applied { id: refused.id.clone(), ok: false, error: Some("the node is busy".into()), stopped: false, rotated: false })).await;
    wait("the refused turn to end failed", Duration::from_secs(20), || {
        let (row, _) = world.client.thread(&worker);
        (row["last_turn"]["how"] == "failed").then_some(())
    });
    world.client.done("thread.send", json!({ "thread": worker, "text": asked }));
    let ran = world.node.until("the turn that runs next", turn_for(&id)).await;
    world.node.applied(&ran.id).await;
    let retold = relevance_of(&ran).unwrap_or_else(|| panic!("told again after the refusal: {:?}", ran.message.context));
    assert!(retold.contains("Use Postgres 17"), "{retold}");
    opening_has_no_relevance(&ran);
}

/// A decision's id from `decision.record`'s answer.
fn id_of(answer: Value) -> String {
    answer["output"]["id"].as_str().unwrap_or_else(|| panic!("a decision's id: {answer}")).to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_relevance_block_holds_to_700_bytes_whatever_its_documents_say() {
    let mut world = World::start("hive-sibling-budget").await;
    let (project, _) = world.client.project_with("宽字符 billing", json!({ "harness": "a-harness" }));
    let wide = "数据库 🙂 Ünïcödé ".repeat(20);
    let mut sources = Vec::new();
    for n in 0..5 {
        let d = world.client.created("thread.create", json!({ "title": format!("讨论 {n} 🙂 {wide}"), "project": project }));
        world.exchange(&d, "Say hello").await;
        sources.push(d);
    }
    for (n, d) in sources.iter().enumerate() {
        let statement: String = format!("Ledger engine sharding {n} {wide}").chars().take(590).collect();
        world.client.done("decision.record", json!({ "project": project, "title": format!("Ledger engine sharding {n} 🙂 数据库"), "statement": statement, "thread": d }));
    }
    let asker = world.client.created("thread.create", json!({ "title": "Asker", "project": project }));
    world.exchange(&asker, "Say hello").await;
    // Read directly, as a turn's start reads it: no delta to defer to.
    let row = world.row(&asker).await;
    let found = world.relevance_for(row, "How is ledger engine sharding set up?").await;
    let text = found.text.clone().expect("the decisions bear on it");
    assert!(text.len() <= RELEVANCE_BYTES, "{} bytes: {text}", text.len());
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines[0], RELEVANCE_HEAD);
    assert!((2..=RELEVANCE_HITS_MOST + 1).contains(&lines.len()), "one to three documents: {text}");
    assert_eq!(found.injected.len(), lines.len() - 1, "{found:?}");
    for line in &lines[1..] {
        assert!(line.starts_with("- Owner decision: Ledger engine sharding") && (line.ends_with(" ago)") || line.ends_with("just now)")), "{line}");
    }
    // And as a turn is told it.
    let turn = world.exchange(&asker, "How is ledger engine sharding set up?").await;
    let context = context_of(&turn);
    if let Some(block) = relevance_of(&turn) {
        assert!(block.len() <= RELEVANCE_BYTES, "{} bytes: {block}", block.len());
    }
    assert!(context.contains("Ledger engine sharding"), "{context}");
}

/// A project's standing rules page, as a real project keeps one: long,
/// saying most ordinary engineering words somewhere.
const RULES_PAGE: &str = "# Standing Rules

## Gate
Every change goes through the gate: implement, review, audit, fix, review again. Tier 0 changes (docs, tests-only, small copy) take a single review before they merge.

## Heavy jobs
Full builds, test suites beyond one narrow test, dependency installs and container work run on the cloud sandbox, never on the laptop.

## Branches
Workers push feature branches to wip/<slug>; only the merge train pushes to main.

## Hot lane
The runner module, the harness crate and the jobs module are a hot lane: one change in flight at a time.

## Asks
Any owner decision, sign-off or approval is raised as an Inbox ask with plain context, never a loose question in a thread.

## Releases
Redpill releases ship with usable-only notes; partial work waits in the staging ledger until the whole feature ships.";

/// A runbook, its one relevant section deep in the page.
const RUNBOOK_PAGE: &str = "# Deploy runbook

## Before you start
Read the latest deploy summary and make sure nobody else is mid-deploy. Announce the window on the board.

## Building
Build the signed bundle on the cloud sandbox from the merged head. Keep the job id with the summary.

## Publishing
Upload the bundle, update the manifest, and watch the health checks for ten minutes.

## Rolling back
To roll back a bad redpill release, re-sign the previous manifest with the redpill key and bump manifest_seq so every client takes it.

## After
Write what happened in the deploy summary.";

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_realistic_project_memory_tells_only_what_bears_on_a_turn() {
    let mut world = World::start("hive-sibling-corpus").await;
    let (project, _) = world.client.project_with("Platform", json!({ "harness": "a-harness" }));
    let id = |answer: Value| id_of(answer);

    // A realistic corpus: long wiki pages, a project rule (every opening
    // carries it), an outcome, owner and agent decisions, a superseded one,
    // a retracted one.
    world.client.done("wiki.write", json!({ "project": project, "slug": "rules", "title": "Standing Rules", "summary": "Binding rules for the project", "body": RULES_PAGE, "expected_version": 1, "change_summary": "Standing rules" }));
    world.client.done("wiki.write", json!({ "project": project, "slug": "ops/deploy-runbook", "title": "Deploy runbook", "summary": "How a release is built, published and checked", "body": RUNBOOK_PAGE, "change_summary": "Runbook" }));
    world.client.done("rule.add", json!({ "scope": { "kind": "project", "project": project }, "text": "Always run the redpill release checklist before you roll back or publish a release." }));
    world.client.done("outcome.create", json!({ "project": project, "title": "Checkout latency under 200 ms" }));
    let ops = world.client.created("thread.create", json!({ "title": "Ops thread", "project": project }));
    world.turn(&ops, "Settle how idle sessions are evicted").await;
    world.call("c1", &ops, "tool_run", json!({ "name": "decision_record", "args": { "title": "Session cache eviction", "statement": "Evict idle sessions from the session cache after 30 minutes" } })).await;
    world.finish(&ops).await;
    let redis = id(world.client.done("decision.record", json!({ "project": project, "title": "Session cache store", "statement": "Use Redis 7 for the session cache" })));
    world.client.done("decision.record", json!({ "project": project, "title": "Session cache store", "statement": "Use Memcached for the session cache", "supersedes": redis }));
    let frankfurt = id(world.client.done("decision.record", json!({ "project": project, "title": "Deploy region", "statement": "Run the API in the Frankfurt datacenter" })));
    world.client.done("decision.record", json!({ "project": project, "title": "Hosting location", "statement": "Move all hosting to Singapore", "supersedes": frankfurt }));
    let flag = id(world.client.done("decision.record", json!({ "project": project, "title": "Beta rollout", "statement": "Ship the beta behind a feature flag" })));
    world.client.done("decision.retract", json!({ "id": flag }));
    // A decision of a thread the record no longer has: never told, and
    // never crowding out a weaker one the asker sees.
    let gone = world.client.created("thread.create", json!({ "title": "Gone thread", "project": project }));
    world.client.done("decision.record", json!({ "project": project, "title": "Billing currency", "statement": "Charge customers in euros", "thread": gone }));
    world.client.done("decision.record", json!({ "project": project, "title": "Invoice currency", "statement": "Invoices show prices in dirhams" }));
    world.client.done("thread.remove", json!({ "thread": gone }));

    // Enough of the project's board in the curated tier that BM25 tells
    // rare words from common ones, and the absolute floor holds live.
    world.client.done("board.create_channel", json!({ "project": project, "path": "standup" }));
    for n in 0..40 {
        world.client.done("board.task_create", json!({ "project": project, "channel": "standup", "text": format!("Standup note {n}: nothing blocking, carrying on with the sprint board") }));
    }
    let docs = world.hub.record.read(|store| store.curated_doc_count()).await.unwrap();
    assert!(docs >= pill_hub::recall::relevance::BM25_FLOOR_FROM_DOCS, "the floor holds live: {docs} documents");

    let asker = world.client.created("thread.create", json!({ "title": "Asker", "project": project }));
    let row = world.row(&asker).await;
    let world = &world;
    let read = move |query: &'static str| {
        let row = row.clone();
        async move { world.relevance_for(row, query).await }
    };

    // Unrelated turns, a turn of stock words and the hub's own carry-on:
    // nothing, however many ordinary words the long pages say somewhere.
    for nothing in [
        "Fix the failing test in the hub crate and push the branch",
        "Per the owner's decision, keep the active outcome on track",
        "Draft the onboarding email copy for new customers",
        "Your last turn failed before it finished: its model's provider hit a passing error, and it now runs on a fresh process. Carry on from where it stopped. If you were waiting on background work, check how it ended; what you had already done is in your history, so do not do it again.",
        "Should the beta ship behind a feature flag?",
    ] {
        let found = read(nothing).await;
        assert_eq!(found.text, None, "{nothing:?} is told nothing: {found:?}");
        assert!(found.injected.is_empty());
    }

    // The owner's decision first, then the agent's; the one it replaced is
    // never told beside it.
    let cache = read("How should the session cache evict and store idle sessions?").await.text.expect("the session cache decisions");
    let lines: Vec<&str> = cache.lines().collect();
    assert!(lines[1].starts_with("- Owner decision: Session cache store: Use Memcached for the session cache ("), "{cache}");
    assert!(lines[2].starts_with("- Agent decision: Session cache eviction: Evict idle sessions") && lines[2].contains("(from 'Ops thread', "), "{cache}");
    assert!(!cache.contains("Redis"), "the decision it replaced: {cache}");

    // A superseded decision found alone says what replaced it.
    let region = read("Is the API still in the Frankfurt datacenter?").await.text.expect("the earlier decision");
    assert!(region.contains("- Earlier decision, since replaced by 'Hosting location': Deploy region: Run the API in the Frankfurt datacenter"), "{region}");

    // An outcome.
    let latency = read("What is the checkout latency target?").await.text.expect("the outcome");
    assert!(latency.contains("- Outcome: Checkout latency under 200 ms (from 'the project’s outcomes', "), "{latency}");

    // A wiki page by the section its words were found in, never its top;
    // the project rule every opening carries is never told again.
    let found = read("How do we roll back a bad redpill release?").await;
    let rollback = found.text.clone().expect("the runbook's section");
    assert!(rollback.contains("- Wiki: Deploy runbook: ") && rollback.contains("re-sign the previous manifest"), "{rollback}");
    assert!(!rollback.contains("Before you start") && !rollback.contains("# Deploy runbook"), "the matching section, not the top: {rollback}");
    assert!(!rollback.contains("Project rule") && !rollback.contains("checklist"), "a rule in every opening: {rollback}");
    assert!(found.injected.contains("wiki:ops/deploy-runbook"), "its slug too, for HM-9b: {found:?}");

    // A thread the record no longer has: its decision is never told, and
    // never pushes out the weaker one the asker sees.
    let currency = read("Which currency do we charge customers and invoices in?").await.text.expect("the visible decision");
    assert!(currency.contains("Invoices show prices in dirhams") && !currency.contains("euros"), "{currency}");
}

/// A project's security policy, as a repository's `SECURITY.md` reads:
/// its one long section says `hub`, `turn`, `local` and `file` beside
/// `installs`, `offline`, `offer` and `srcset`.
const SECURITY_PAGE: &str = "# Security policy

## Reporting
Report a vulnerability privately to the maintainers; never open a public issue for it.

## What stays on your machine
The hub keeps every turn local: a file you send never leaves the machine, offline installs included. Install the node from the signed bundle; the offer of telemetry stays declined by default, and image srcset attributes are stripped from previews.

## Supported versions
Only the latest release gets security fixes.";

/// A repository's README, as a real one opens.
const README_PAGE: &str = "# Pill
Pill runs many agent threads per project from one hub.

## Install
Install the hub and a node. Offline mode keeps every turn and file local.

## Layout
The src folder holds the crates; the hub crate serves the app.";

/// A worker's long brief, unrelated to any page: 32 words worth looking
/// up, among them the fragments `ins` (`check-ins`), `off` (`memory-off`)
/// and `src`, beside ordinary `hub`, `turn` and `local`.
const UNRELATED_BRIEF: &str = "Step 1: wire the weekly check-ins digest into the hub so each turn shows local memory-off projects; read the src tree, \
add a toggle to the settings pane, cover it with snapshot tests, write the changelog entry, ping the reviewer, add screenshots for desktop and \
phone, and open a draft pull request on the feature branch.";

/// HM-6 M2: a word of three letters is said only whole, so a long brief's
/// `check-ins`, `memory-off` and `src` never find `installs`, `offline`,
/// `offer` or `srcset` in a page that also says its ordinary words: the
/// brief is told nothing (0 B), read directly or as its turn is told.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_long_unrelated_brief_is_told_nothing_for_three_letter_fragments() {
    let mut world = World::start("hive-sibling-fragments").await;
    let (project, _) = world.client.project_with("Platform", json!({ "harness": "a-harness" }));
    world.client.done("wiki.write", json!({ "project": project, "slug": "rules", "title": "Standing Rules", "summary": "Binding rules for the project", "body": RULES_PAGE, "expected_version": 1, "change_summary": "Standing rules" }));
    world.client.done("wiki.write", json!({ "project": project, "slug": "ops/deploy-runbook", "title": "Deploy runbook", "summary": "How a release is built, published and checked", "body": RUNBOOK_PAGE, "change_summary": "Runbook" }));
    world.client.done("wiki.write", json!({ "project": project, "slug": "security", "title": "Security policy", "summary": "How to report a vulnerability", "body": SECURITY_PAGE, "change_summary": "Security policy" }));
    world.client.done("wiki.write", json!({ "project": project, "slug": "readme", "title": "Pill overview", "summary": "What Pill is and how it is laid out", "body": README_PAGE, "change_summary": "Overview" }));
    let terms = pill_hub::recall::relevance::meaningful_terms(UNRELATED_BRIEF);
    assert!((25..=32).contains(&terms.len()), "a long brief: {terms:?}");
    for fragment in ["ins", "off", "src"] {
        assert!(terms.iter().any(|t| t == fragment), "{fragment}: {terms:?}");
    }

    let worker = world.client.created("thread.create", json!({ "title": "Worker", "project": project }));
    world.exchange(&worker, "Say hello").await;
    let row = world.row(&worker).await;
    let found = world.relevance_for(row, UNRELATED_BRIEF).await;
    assert_eq!(found.text, None, "0 B for an unrelated brief: {found:?}");
    assert!(found.injected.is_empty(), "{found:?}");
    let turn = world.exchange(&worker, UNRELATED_BRIEF).await;
    assert_eq!(relevance_of(&turn), None, "0 B as its turn is told: {}", context_of(&turn));
}

/// A page whose words share nothing with the work below: only a path it
/// watches ties it to that work.
const ACCOUNTS_PAGE: &str = "# Accounts model

## Ledger
Ledger balances settle nightly; each customer holds one wallet and every transfer is double-entry.";

/// Wave HM-12: the end-to-end drift. A page watches `schema/`; a change
/// to `schema/user.json` flags it for review; a worker the hub then
/// starts on an item naming that file is told on its very first turn
/// (handed by the hub, no words of a person's) that the page needs review
/// and which file changed, in the turn's context and never the opening.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_dispatched_worker_is_told_on_its_first_turn_that_the_page_its_item_touches_needs_review() {
    let mut world = World::start("hive-dispatched-drift").await;
    let (project, _) = world.client.project_with("Accounts", json!({ "harness": "a-harness" }));
    let role = world.client.created("role.create", json!({ "scope": { "kind": "project", "project": project }, "name": "Builder", "harness": "a-harness" }));
    world.client.done("wiki.write", json!({ "project": project, "slug": "architecture/accounts", "title": "Accounts model", "summary": "How balances are kept", "body": ACCOUNTS_PAGE, "watch_paths": ["schema"], "change_summary": "Written" }));
    world.client.done("wiki.check_watch_paths", json!({ "project": project, "paths": ["schema/user.json"] }));
    world.client.done("item.file", json!({ "project": project, "title": "Add a locale field", "body": "Add a locale field for i18n.", "paths": ["/srv/app/schema/user.json"], "holder": { "kind": "agent", "role": role }, "auto_dispatch": true }));
    let turn = world
        .node
        .until("the dispatched worker's first turn", |frame| match frame {
            HubFrame::StartTurn(turn) if turn.message.id.starts_with("dispatch:") => Some(turn.clone()),
            _ => None,
        })
        .await;
    world.node.applied(&turn.id).await;
    opening_has_no_relevance(&turn);
    let told = relevance_of(&turn).unwrap_or_else(|| panic!("the worker's first turn is told the drifted page: {:?}", turn.message.context));
    assert!(told.contains("- Wiki: Accounts model (needs review; changed: schema/user.json): "), "{told}");
    assert!(told.len() <= RELEVANCE_BYTES, "{} bytes", told.len());
    assert!(!told.contains("The hub started you as") && !told.contains("wk_") && !told.contains("itm_"), "{told}");
    let row = world.row(turn.thread.as_str()).await;
    assert!(row.origin.is_dispatched_worker(), "{:?}", row.origin);
}

/// Wave HM-12: a page a thread was told while in order is told again at
/// once, with its badge, when it is flagged for review: what the line
/// says changed.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_page_told_in_order_is_told_again_once_it_needs_review() {
    let mut world = World::start("hive-drift-retold").await;
    let (project, _) = world.client.project_with("Platform", json!({ "harness": "a-harness" }));
    world.client.done("wiki.write", json!({ "project": project, "slug": "ops/deploy-runbook", "title": "Deploy runbook", "summary": "How a release is built, published and checked", "body": RUNBOOK_PAGE, "watch_paths": ["deploy"], "change_summary": "Runbook" }));
    let asker = world.client.created("thread.create", json!({ "title": "Asker", "project": project }));
    world.exchange(&asker, "Say hello").await;
    let asked = "How do we roll back a bad redpill release?";
    let first = world.exchange(&asker, asked).await;
    let told = relevance_of(&first).unwrap_or_else(|| panic!("the runbook: {:?}", first.message.context));
    assert!(told.contains("- Wiki: Deploy runbook: ") && !told.contains("needs review"), "{told}");
    let again = world.exchange(&asker, asked).await;
    assert_eq!(relevance_of(&again), None, "told lately, unchanged: {:?}", again.message.context);
    world.client.done("wiki.check_watch_paths", json!({ "project": project, "paths": ["deploy/manifest.json"] }));
    let flipped = world.exchange(&asker, asked).await;
    let retold = relevance_of(&flipped).unwrap_or_else(|| panic!("told again once flagged: {:?}", flipped.message.context));
    assert!(retold.contains("- Wiki: Deploy runbook (needs review; changed: deploy/manifest.json): "), "{retold}");
    // The opening may be sent again (its wiki index names the flag), never
    // with the relevance block in it.
    opening_has_no_relevance(&flipped);
}

/// Wave HM-12: a turn naming a path that flagged a page is told that page
/// whatever its words, as its own project's memory reads it: never for
/// prose without a path, another path, another project (a sealed one
/// among them), or where memory is off.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_named_path_finds_the_page_it_flagged_and_nothing_else() {
    let mut world = World::start("hive-drift-path").await;
    let (project, _) = world.client.project_with("Accounts", json!({ "harness": "a-harness" }));
    let (vault, _) = world.client.project_with("Client vault", json!({ "harness": "a-harness" }));
    let sealed = world.client.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    world.client.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    let (quiet, _) = world.client.project_with("Quiet accounts", json!({ "harness": "a-harness" }));
    for p in [&project, &quiet] {
        world.client.done("wiki.write", json!({ "project": p, "slug": "architecture/accounts", "title": "Accounts model", "summary": "How balances are kept", "body": ACCOUNTS_PAGE, "watch_paths": ["schema"], "change_summary": "Written" }));
        world.client.done("wiki.check_watch_paths", json!({ "project": p, "paths": ["schema/user.json"] }));
    }
    memory_off(&mut world.client, &quiet);

    let asker = world.client.created("thread.create", json!({ "title": "Asker", "project": project }));
    let row = world.row(&asker).await;
    let found = world.relevance_for(row.clone(), "Bump the version field in `/srv/app/schema/user.json`.").await;
    let text = found.text.clone().unwrap_or_else(|| panic!("the drifted page: {found:?}"));
    assert!(text.contains("- Wiki: Accounts model (needs review; changed: schema/user.json): "), "{text}");
    assert!(found.injected.is_empty(), "a flagged page never stands for its advisory: {found:?}");
    assert!(!found.told.is_empty(), "noted as told: {found:?}");
    for nothing in ["Bump the version field in the user schema", "Bump the version field in other/user.json", "Bump the version field in schema/user.json5"] {
        assert_eq!(world.relevance_for(row.clone(), nothing).await.text, None, "{nothing:?}");
    }
    let walled = world.client.created("thread.create", json!({ "title": "Vault audit", "project": vault }));
    let walled = world.relevance_for(world.row(&walled).await, "Bump the version field in schema/user.json").await;
    assert_eq!(walled.text, None, "another project's page never crosses: {walled:?}");
    let hush = world.client.created("thread.create", json!({ "title": "Quiet follow-up", "project": quiet }));
    let hushed = world.relevance_for(world.row(&hush).await, "Bump the version field in schema/user.json").await;
    assert_eq!(hushed.text, None, "memory off: {hushed:?}");
}

/// HM-12 Step 4: drift is held to the block and the told-set. Four files
/// named that flagged four pages tell three; a folder named tells the
/// newest page under it alone; a page told stays untold on the next turn,
/// unchanged; the thread's own paths find a page only by its very file,
/// never by a folder it may read, and never on a turn of no words.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn drift_is_held_to_three_one_per_folder_and_the_told_set() {
    let mut world = World::start("hive-drift-held").await;
    let (project, _) = world.client.project_with("Accounts", json!({ "harness": "a-harness" }));
    for n in 1..=4 {
        world.client.done("wiki.write", json!({ "project": project, "slug": format!("schema/table-{n}"), "title": format!("Ledger table {n}"), "summary": "How balances are kept", "body": ACCOUNTS_PAGE, "watch_paths": [format!("schema/t{n}")], "change_summary": "Written" }));
        world.clock.advance(1_000);
    }
    world.client.done("wiki.check_watch_paths", json!({ "project": project, "paths": ["schema/t1/a.json", "schema/t2/a.json", "schema/t3/a.json", "schema/t4/a.json"] }));
    let asker = world.client.created("thread.create", json!({ "title": "Asker", "project": project }));
    let row = world.row(&asker).await;

    // Four files named: three told, never more.
    let four = world.relevance_for(row.clone(), "Bump schema/t1/a.json schema/t2/a.json schema/t3/a.json and schema/t4/a.json").await;
    let text = four.text.clone().unwrap_or_else(|| panic!("the drifted pages: {four:?}"));
    assert_eq!(text.lines().filter(|l| l.starts_with("- Wiki: Ledger table ")).count(), RELEVANCE_HITS_MOST, "{text}");
    assert!(text.len() <= RELEVANCE_BYTES, "{} bytes", text.len());
    // Told lately, unchanged: the next turn naming them tells only the
    // one left, then nothing.
    let next = world.relevance_after(row.clone(), "Bump schema/t1/a.json schema/t2/a.json schema/t3/a.json and schema/t4/a.json", four.told.clone()).await;
    let rest = next.text.clone().unwrap_or_else(|| panic!("the fourth: {next:?}"));
    assert_eq!(rest.lines().filter(|l| l.starts_with("- Wiki: Ledger table ")).count(), 1, "{rest}");
    let then = world.relevance_after(row.clone(), "Bump schema/t1/a.json schema/t2/a.json schema/t3/a.json and schema/t4/a.json", next.told.clone()).await;
    assert_eq!(then.text, None, "all told lately: {then:?}");

    // A folder named: the newest page under it alone.
    let folder = world.relevance_for(row.clone(), "Tidy everything under /srv/app/schema/ and schema/").await;
    let text = folder.text.clone().unwrap_or_else(|| panic!("one page: {folder:?}"));
    let told: Vec<&str> = text.lines().filter(|l| l.starts_with("- Wiki: Ledger table ")).collect();
    assert_eq!(told.len(), 1, "{text}");
    assert!(told[0].starts_with("- Wiki: Ledger table 4 "), "the newest: {text}");

    // The thread's own paths: a folder it may read finds nothing; its
    // very file does, on a turn with words; a turn of none reads nothing.
    let mut reads_folder = row.clone();
    reads_folder.paths = vec!["/srv/app/schema".into()];
    assert_eq!(world.relevance_for(reads_folder, "Bump the ledger version").await.text, None, "never by a folder it may read");
    let mut reads_file = row.clone();
    reads_file.paths = vec!["/srv/app/schema/t2/a.json".into()];
    let own = world.relevance_for(reads_file.clone(), "Bump the version field").await;
    let text = own.text.clone().unwrap_or_else(|| panic!("its own file: {own:?}"));
    assert!(text.contains("- Wiki: Ledger table 2 (needs review; changed: schema/t2/a.json): "), "{text}");
    assert_eq!(world.relevance_for(reads_file, "ok thanks").await.text, None, "a turn of no words");
}

/// HM-13: a concise decision whose whole two-word title a long turn says
/// in another form (`rendered`, `Mobile rendering`), with one more of its
/// words, reaches a sibling's turn of nine words and more; a turn that
/// says only part of its title, or nothing of it, is told nothing (0 B).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_concise_decision_reaches_a_long_turn_that_says_its_whole_title_inflected() {
    let mut world = World::start("hive-concise-title").await;
    let (project, _) = world.client.project_with("Phones", json!({ "harness": "a-harness" }));
    let d1 = world.client.created("thread.create", json!({ "title": "D1 phones thread", "project": project }));
    world.exchange(&d1, "Say hello to the team").await;
    world.client.done("decision.record", json!({ "project": project, "title": "Mobile rendering", "statement": "Render the dashboard on the server for phones.", "thread": d1 }));
    let asker = world.client.created("thread.create", json!({ "title": "D2 sibling", "project": project }));
    world.exchange(&asker, "Say hello").await;
    let row = world.row(&asker).await;

    let long = "We rendered the mobile dashboard yesterday; refactor the routing, caching and auth middleware before the billing export release";
    let terms = pill_hub::recall::relevance::meaningful_terms(long);
    assert!(terms.len() >= 9, "a long turn: {terms:?}");
    let found = world.relevance_for(row.clone(), long).await;
    let text = found.text.clone().unwrap_or_else(|| panic!("the concise decision: {found:?}"));
    assert!(text.contains("- Owner decision: Mobile rendering: Render the dashboard on the server for phones."), "{text}");
    assert!(text.len() <= RELEVANCE_BYTES, "{} bytes", text.len());
    assert_eq!(found.injected.len(), 1, "{found:?}");
    assert!(found.injected.iter().all(|id| id.starts_with("decision:dec_")), "{found:?}");

    // Part of its title (`mobile`, never `rendering`) with three of its
    // words (`mobile`, `dashboard`, `server`), or none of it: 0 B.
    for unrelated in [
        "We updated the mobile dashboard yesterday; refactor the server routing, caching and auth middleware before the ledger release",
        "Rotate the nightly backup keys for the vault service, prune the ledger export cron, and refresh the billing audit report",
    ] {
        let told = world.relevance_for(row.clone(), unrelated).await;
        assert_eq!(told.text, None, "0 B for {unrelated:?}: {told:?}");
        assert!(told.injected.is_empty(), "{told:?}");
    }
}

/// HM-13 (HM-12 P3-2): a flagged page told on a turn naming one touched
/// path is not told again on the next turn naming another of its touched
/// paths while it is unchanged, though its badge would name that one
/// first; once another path touches it, it is told again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_flagged_page_is_told_once_whichever_of_its_touched_paths_turns_name() {
    let mut world = World::start("hive-drift-canonical").await;
    let (project, _) = world.client.project_with("Accounts", json!({ "harness": "a-harness" }));
    world.client.done("wiki.write", json!({ "project": project, "slug": "architecture/accounts", "title": "Accounts model", "summary": "How balances are kept", "body": ACCOUNTS_PAGE, "watch_paths": ["schema"], "change_summary": "Written" }));
    world.client.done("wiki.check_watch_paths", json!({ "project": project, "paths": ["schema/user.json", "schema/account.json"] }));
    let asker = world.client.created("thread.create", json!({ "title": "Asker", "project": project }));
    let row = world.row(&asker).await;

    let first = world.relevance_for(row.clone(), "Bump the version field in schema/user.json").await;
    let text = first.text.clone().unwrap_or_else(|| panic!("the drifted page: {first:?}"));
    assert!(text.contains("- Wiki: Accounts model (needs review; changed: schema/user.json, schema/account.json): "), "{text}");
    let second = world.relevance_after(row.clone(), "Bump the version field in /srv/app/schema/account.json", first.told.clone()).await;
    assert_eq!(second.text, None, "unchanged, whichever touched path is named: {second:?}");
    // Read afresh, the other path is named first.
    let fresh = world.relevance_for(row.clone(), "Bump the version field in /srv/app/schema/account.json").await;
    let text = fresh.text.clone().unwrap_or_else(|| panic!("the drifted page: {fresh:?}"));
    assert!(text.contains("- Wiki: Accounts model (needs review; changed: schema/account.json, schema/user.json): "), "{text}");

    world.client.done("wiki.check_watch_paths", json!({ "project": project, "paths": ["schema/locale.json"] }));
    let third = world.relevance_after(row.clone(), "Bump the version field in schema/user.json", second.told.clone()).await;
    let text = third.text.clone().unwrap_or_else(|| panic!("told again once newly touched: {third:?}"));
    assert!(text.contains("- Wiki: Accounts model (needs review; changed: schema/user.json, schema/locale.json, +1 more): "), "{text}");
}
