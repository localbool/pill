//! Wave H1: a Discussion's live project pulse. A Discussion with Hive is
//! told, with its harness's first turn, how its project stands: the threads
//! working now, the board's newest threads, the open outcomes and its other
//! recent Discussions, in at most `PULSE_BYTES` (2800 B) of UTF-8. The
//! pulse rides with the turn's message context, never in the opening, so
//! the opening (and the prompt cache it keys) is the same with it or
//! without it. Later turns are told only what changed since (Wave HM-4b,
//! a delta of at most `PROJECT_PULSE_DELTA_BYTES`): nothing when nothing
//! did, a weighty change at once, recency alone after a short cooldown; a
//! harness starting afresh (a compaction) is told the whole pulse again.
//! It is read as the Discussion itself reads: another project, a sealed
//! compartment and a board channel its read grants close never reach it.
//!
//! Run with `cargo nextest run -p pill-hub --test hive project_pulse::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::runner::{PROJECT_PULSE_COOLDOWN_MS, PROJECT_PULSE_DELTA_BYTES, PULSE_BYTES};
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::transcript::{EntryBody, Progress};
use pill_proto::wire::{Applied, EntryFrame, HubFrame, NodeFrame, StartTurn, ToolCallFrame, TurnEnd, TurnMark, TurnOutcome};
use pill_proto::{IdGen, NodeId, ThreadId};
use serde_json::{json, Value};

const HEAD: &str = "[Project pulse]";
const DELTA_HEAD: &str = "[Project pulse delta]";

fn turn_for<'a>(thread: &'a ThreadId) -> impl Fn(&HubFrame) -> Option<StartTurn> + 'a {
    move |frame| match frame {
        HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
        _ => None,
    }
}

/// The pulse a turn was told: its message's context from the pulse's head
/// on (the pulse is last in it).
fn pulse_of(turn: &StartTurn) -> Option<String> {
    let context = told(turn)?;
    context.find(HEAD).map(|at| context[at..].to_owned())
}

/// Who wrote a member's message, told last of all, right above its words.
const FROM_OWNER: &str = "[From Its owner (member)]";

/// What a turn was told before its words besides who wrote them (the
/// sender's tag, always last): None when that is all.
fn told(turn: &StartTurn) -> Option<String> {
    let context = turn.message.context.as_deref()?;
    let tag = ["[From ", "[System message \u{2014} "].iter().filter_map(|head| context.rfind(head)).max();
    let rest = match tag {
        Some(at) if !context[at..].contains('\n') => context[..at].trim_end(),
        _ => context,
    };
    (!rest.is_empty()).then(|| rest.to_owned())
}

/// The delta a turn was told: its message's context from the delta's head
/// on (the pulse's place, last in it).
fn delta_of(turn: &StartTurn) -> Option<String> {
    let context = told(turn)?;
    context.find(DELTA_HEAD).map(|at| context[at..].to_owned())
}

/// The opening never carries the pulse nor a delta: not among its role,
/// its rules, its registry note nor its wiki index.
fn opening_has_no_pulse(turn: &StartTurn) {
    if let Some(opening) = &turn.opening {
        let text = serde_json::to_string(opening).unwrap();
        assert!(!text.contains("[Project pulse"), "the pulse is never part of the opening: {text}");
    }
    assert!(turn.turn_rules.iter().all(|rule| !rule.contains("[Project pulse")), "nor a rule said with every turn: {:?}", turn.turn_rules);
}

/// Calls a tool as a thread whose turn runs, and gives its result's content.
async fn call(node: &mut StandIn, n: &str, thread: &ThreadId, tool: &str, arguments: serde_json::Value) -> String {
    node.send(&NodeFrame::ToolCall(ToolCallFrame { call: n.into(), thread: thread.clone(), tool: tool.into(), arguments, at: now_ms() })).await;
    let result = node
        .until("the tool's result", |frame| match frame {
            HubFrame::ToolResult(result) if result.call == n => Some(result.clone()),
            _ => None,
        })
        .await;
    assert_eq!(result.error, None, "{tool}: {result:?}");
    result.content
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

/// A client the hub takes as the thread, by a token of its own.
fn as_thread(hub: &Hub, thread: &str) -> Client {
    connect_thread(hub, &thread_id(thread), T0)
}

/// One thread's row as `record.rows` gives it to `client`.
fn thread_row(client: &mut Client, thread: &str) -> Value {
    let answer = client.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "threads", "id": thread } }));
    assert_eq!(answer["ok"], true, "{answer}");
    let rows = answer["result"]["rows"].as_array().unwrap_or_else(|| panic!("rows: {answer}"));
    assert_eq!(rows.len(), 1, "{answer}");
    rows[0].clone()
}

/// Turns a project's memory off, through the ask it raises.
fn memory_off(member: &mut Client, project: &str) {
    let asked = member.done("project.set_memory", json!({ "project": project, "on": false }));
    let ask = asked["output"]["ask"]["id"].as_str().expect("turning memory off is asked").to_owned();
    member.done("ask.answer", json!({ "ask": ask, "part": "p1", "value": { "kind": "yes" }, "through": "the app" }));
}

const T0: i64 = 1_900_000_000_000;

struct World {
    _scratch: Scratch,
    _hub: Hub,
    clock: Arc<ManualClock>,
    client: Client,
    node: StandIn,
    seq: std::collections::HashMap<ThreadId, u64>,
}

impl World {
    async fn start(name: &str) -> World {
        World::start_with(name, |_| {}).await
    }

    /// [`World::start`], its hub's config changed by `with` first.
    async fn start_with(name: &str, with: impl FnOnce(&mut Config)) -> World {
        let scratch = Scratch::new(name);
        let data = scratch.dir.join("hub");
        std::fs::create_dir_all(&data).unwrap();
        let clock = Arc::new(ManualClock::at(T0));
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        with(&mut config);
        let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
        let hub = Hub::start(config, clock.clone()).await.unwrap();
        let node_id: NodeId = IdGen::new().id(1);
        let key = "the-key-this-node-was-given";
        let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
        client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
        client.harness("a-harness");
        let (node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
        World { _scratch: scratch, _hub: hub, clock, client, node, seq: Default::default() }
    }

    fn next_seq(&mut self, thread: &ThreadId) -> u64 {
        let seq = self.seq.entry(thread.clone()).or_insert(0);
        *seq += 1;
        *seq
    }

    /// Sends a thread a message and takes the turn it starts: applied, and
    /// its start acknowledged, so it runs.
    async fn turn(&mut self, thread: &str, text: &str) -> StartTurn {
        let id = thread_id(thread);
        self.client.done("thread.send", json!({ "thread": thread, "text": text }));
        let what = format!("the turn of {thread} for {text:?}");
        let turn = self.node.until(&what, turn_for(&id)).await;
        self.node.applied(&turn.id).await;
        assert_eq!(turn.message.text, text);
        let seq = self.next_seq(&id);
        self.node.send(&NodeFrame::Entry(mark_piece(&id, seq, started()))).await;
        self.node.until("the start, acknowledged", |frame| acked(frame, &id, seq)).await;
        turn
    }

    /// Says a line in the running turn and ends it.
    async fn end(&mut self, thread: &str, said: &str) {
        self.say(thread, said).await;
        self.finish(thread).await;
    }

    /// Says a line in the running turn.
    async fn say(&mut self, thread: &str, said: &str) {
        let id = thread_id(thread);
        let seq = self.next_seq(&id);
        self.node.send(&NodeFrame::Entry(text_piece(&id, seq, 1, false, said))).await;
        self.node.until("the words, acknowledged", |frame| acked(frame, &id, seq)).await;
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
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_discussions_first_turn_is_told_its_project_pulse_and_later_turns_nothing_unchanged() {
    let mut world = World::start("project-pulse").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    // Another project, in a sealed compartment: nothing of it is told.
    let (other, _) = world.client.project_with("Client A", json!({ "harness": "a-harness" }));
    let sealed = world.client.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    world.client.done("project.set_compartment", json!({ "project": other, "compartment": sealed }));

    // The project's board (members seed it with tasks): one channel
    // threads may read, one a grant closes to every thread.
    world.client.done("board.create_channel", json!({ "project": project, "path": "waves/active" }));
    world.client.done("board.task_create", json!({ "project": project, "channel": "waves/active", "text": "Gateway handoff ready for review\nDetails below." }));
    world.client.done("board.create_channel", json!({ "project": project, "path": "vault/ops" }));
    world.client.done("board.task_create", json!({ "project": project, "channel": "vault/ops", "text": "Rotate the vault key" }));
    world.client.done("board.grant_set", json!({ "project": project, "principal": { "kind": "threads" }, "pattern": "vault/", "perms": ["post"] }));
    world.client.done("board.create_channel", json!({ "project": other, "path": "plans" }));
    world.client.done("board.task_create", json!({ "project": other, "channel": "plans", "text": "Their quiet launch date" }));

    // Open outcomes, with open items.
    let outcome = world.client.created("outcome.create", json!({ "project": project, "title": "Daily-Driver UX" }));
    world.client.done("item.file", json!({ "outcome": outcome, "title": "Polish the composer" }));
    world.client.done("item.file", json!({ "outcome": outcome, "title": "Polish the sidebar" }));
    let theirs = world.client.created("outcome.create", json!({ "project": other, "title": "Their launch" }));
    world.client.done("item.file", json!({ "outcome": theirs, "title": "Their numbers" }));

    // A sibling Discussion that ran a turn and said how it stands. Its own
    // first turn is opened before anything of the others is there.
    let pricing = world.client.created("thread.create", json!({ "title": "Pricing review", "project": project }));
    let first = world.turn(&pricing, "Price the tiers").await;
    opening_has_no_pulse(&first);
    // A short turn: it ends before the hub writes its progress to the
    // record. Its last line is told all the same, as its row shows it.
    world.end(&pricing, "Tiers priced at three levels.").await;

    // A Discussion working now, and one of the sealed project's.
    let gateway = world.client.created("thread.create", json!({ "title": "Gateway work", "project": project }));
    world.turn(&gateway, "Restrict the gateway's pick").await;
    // The sealed project's Discussion is given work too: it waits, queued,
    // for a node its compartment reaches, and counts as working there.
    let audit = world.client.created("thread.create", json!({ "title": "Client A audit", "project": other }));
    world.client.done("thread.send", json!({ "thread": audit, "text": "Audit their books" }));

    // A new Discussion's first turn: the pulse, with the message.
    let plan = world.client.created("thread.create", json!({ "title": "Launch plan", "project": project }));
    let turn1 = world.turn(&plan, "Plan the launch").await;
    let pulse = pulse_of(&turn1).unwrap_or_else(|| panic!("the first turn is told the pulse: {turn1:?}"));
    assert!(pulse.len() <= PULSE_BYTES, "{} bytes", pulse.len());
    assert_eq!(PULSE_BYTES, 2800);
    assert!(turn1.message.context.as_deref().unwrap().ends_with(&format!("{pulse}\n\n{FROM_OWNER}")), "the pulse is last of what it is told, then who wrote the words: {:?}", turn1.message.context);
    assert_eq!(turn1.message.text, "Plan the launch", "the message's words are as written");
    // What it says.
    assert!(pulse.contains("Working now:\n- Gateway work"), "{pulse}");
    assert!(pulse.contains("waves/active: Gateway handoff ready for review"), "{pulse}");
    assert!(!pulse.contains("Details below"), "a board thread is one line: {pulse}");
    assert!(pulse.contains(&format!("- {outcome} Daily-Driver UX: 2 open")), "{pulse}");
    assert!(pulse.contains("Recent Discussions:\n- "), "{pulse}");
    assert!(pulse.contains("\n- Pricing review ("), "{pulse}");
    assert!(pulse.contains("Tiers priced at three levels."), "{pulse}");
    assert!(!pulse.contains("Launch plan"), "never itself: {pulse}");
    // What it never says: a channel its read grants close, another
    // project's threads, board and outcomes, across a sealed compartment.
    for never in ["vault/ops", "Rotate the vault key", "Client A audit", "Audit their books", "Their quiet launch", "Their launch", theirs.as_str()] {
        assert!(!pulse.contains(never), "{never:?} leaked into the pulse: {pulse}");
    }
    // The opening is as it would be without it: the pulse is in none of it.
    opening_has_no_pulse(&turn1);
    assert!(turn1.opening.is_some(), "the first turn carries the whole opening");
    world.end(&plan, "Launch planned.").await;

    // Its next turn: no pulse, and no opening again, so the cached prompt
    // is never invalidated by it. Nothing changed since: no delta either.
    let turn2 = world.turn(&plan, "Now the details").await;
    assert_eq!(pulse_of(&turn2), None, "the pulse is never told again: {:?}", turn2.message.context);
    assert_eq!(delta_of(&turn2), None, "nothing changed: {:?}", turn2.message.context);
    assert_eq!(turn2.opening, None, "the opening is not sent again");
    opening_has_no_pulse(&turn2);
    world.end(&plan, "Details done.").await;

    // A sibling's later turn is told none either.
    let pricing2 = world.turn(&pricing, "And the annual plan").await;
    assert_eq!(pulse_of(&pricing2), None, "{:?}", pricing2.message.context);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_pulse_holds_to_its_budget_however_busy_the_project_and_only_discussions_are_told_it() {
    // Each item filed is told to Hive in a hidden worker, which gathers for
    // `gather_ms` (real time) before it takes a turn. Nothing here ends those
    // turns, and as many workers open as the node runs at once (8): once
    // they ran, the turns this test sends waited for room for ever. The
    // window outlasts the test, so the project is as busy and the node free.
    let mut world = World::start_with("project-pulse-budget", |config| config.gather_ms = 3_600_000).await;
    let (project, _) = world.client.project_with("Busy", json!({ "harness": "a-harness" }));
    // Far more than 2.8 KB to tell, much of it in multi-byte characters.
    let wide = "Ünïcödé 漢字 🙂 ".repeat(12);
    for n in 0..30 {
        let path = format!("lane/{n}");
        world.client.done("board.create_channel", json!({ "project": project, "path": path }));
        world.client.done("board.task_create", json!({ "project": project, "channel": path, "text": format!("Post {n} {wide}") }));
    }
    for n in 0..12 {
        let outcome = world.client.created("outcome.create", json!({ "project": project, "title": format!("Outcome {n} {wide}") }));
        world.client.done("item.file", json!({ "outcome": outcome, "title": format!("Item {n}") }));
    }

    // A thread outside any project: none.
    let home = world.client.created("thread.create", json!({ "title": "At home", "harness": "a-harness" }));
    let homed = world.turn(&home, "Hello").await;
    assert_eq!(pulse_of(&homed), None, "{:?}", homed.message.context);
    world.end(&home, "Hi.").await;

    let busy = world.client.created("thread.create", json!({ "title": "Busy discussion", "project": project }));
    let turn = world.turn(&busy, "Where are we?").await;
    let pulse = pulse_of(&turn).expect("the pulse");
    assert!(pulse.len() <= PULSE_BYTES, "{} bytes over the budget: {pulse}", pulse.len());
    assert!(std::str::from_utf8(pulse.as_bytes()).is_ok());
    // A long part never crowds out the others: both are told.
    assert!(pulse.contains("Board, newest threads:\n- #"), "{pulse}");
    assert!(pulse.contains("Open outcomes:\n- out_"), "{pulse}");
    // Each line whole: no line is cut short of its end.
    for line in pulse.lines().filter(|line| line.starts_with("- ")) {
        assert!(line.chars().count() <= 200, "{line}");
    }
    // The newest board threads first, at most ten.
    assert!(pulse.contains("lane/29: Post 29"), "{pulse}");
    assert!(pulse.matches("\n- #").count() <= 10, "{pulse}");
    opening_has_no_pulse(&turn);

    // A worker the Discussion starts in another of the project's roles
    // (not a Discussion with Hive): its first turn is told no pulse.
    let role = world.client.created("role.create", json!({ "scope": { "kind": "project", "project": project }, "name": "Worker", "harness": "a-harness" }));
    let made = call(&mut world.node, "w1", &thread_id(&busy), "thread_create", json!({ "project": project, "role": role, "title": "Worker" })).await;
    let worker = other_thread_in(&made, &busy);
    world.end(&busy, "Started a worker.").await;
    let worked = world.turn(&worker, "Do the work").await;
    assert_eq!(pulse_of(&worked), None, "only a Discussion is told the pulse: {:?}", worked.message.context);
}

/// "Turn 1" is the harness's: a Discussion whose first tries never reached
/// a node (none was there, so the hub ended them failed with the message
/// still queued) is told the pulse when its turn first runs on a node, and
/// only then.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_first_turn_no_node_took_is_told_the_pulse_when_one_does_and_only_then() {
    let scratch = Scratch::new("project-pulse-no-node");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    config.no_node_ms = 300;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let key = "the-key-this-node-was-given";
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    client.harness("a-harness");
    let (project, _) = client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let outcome = client.created("outcome.create", json!({ "project": project, "title": "Daily-Driver UX" }));
    client.done("item.file", json!({ "outcome": outcome, "title": "Polish the composer" }));

    // No node is there: the first turn ends failed, its message kept.
    let plan = client.created("thread.create", json!({ "title": "Launch plan", "project": project }));
    let id = thread_id(&plan);
    client.done("thread.send", json!({ "thread": plan, "text": "Plan the launch" }));
    wait("the turn no node took to end failed", Duration::from_secs(20), || {
        let (row, _) = client.thread(&plan);
        (row["last_turn"]["how"] == "failed").then_some(())
    });

    // The node comes; the member says more. Every turn it runs is taken
    // and ended until nothing is queued: only the first is told the pulse.
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    client.done("thread.send", json!({ "thread": plan, "text": "Are you there?" }));
    let mut seq = 0;
    let mut pulses = Vec::new();
    for n in 0..4 {
        let turn = node.until(&format!("turn {n} of the Discussion"), turn_for(&id)).await;
        node.applied(&turn.id).await;
        pulses.push(pulse_of(&turn));
        opening_has_no_pulse(&turn);
        seq += 1;
        node.send(&NodeFrame::Entry(mark_piece(&id, seq, started()))).await;
        node.until("the start, acknowledged", |frame| acked(frame, &id, seq)).await;
        seq += 1;
        node.send(&NodeFrame::Entry(mark_piece(&id, seq, ended(TurnOutcome::Completed)))).await;
        node.until("the end, acknowledged", |frame| acked(frame, &id, seq)).await;
        // Another queued message starts the next turn at once: no rest
        // between them. Done once nothing is left queued.
        let (row, _) = client.thread(&plan);
        if row["queued"].as_array().is_none_or(|queued| queued.is_empty()) {
            break;
        }
    }
    let first = pulses[0].clone().unwrap_or_else(|| panic!("the first turn a node took is told the pulse: {pulses:?}"));
    assert!(first.contains(&format!("- {outcome} Daily-Driver UX: 1 open")), "{first}");
    assert!(pulses[1..].iter().all(Option::is_none), "told once: {pulses:?}");

    // And never again.
    client.at_rest(&plan, 0, Duration::from_secs(10));
    client.done("thread.send", json!({ "thread": plan, "text": "Now the details" }));
    let later = node.until("a later turn", turn_for(&id)).await;
    node.applied(&later.id).await;
    assert_eq!(pulse_of(&later), None, "{:?}", later.message.context);
    assert_eq!(later.opening, None, "the opening is not sent again");
}

/// A thread reading the record's threads (`record.rows`) is told another
/// thread's last line only as Memory would tell it: while the project
/// remembers, the line is there; with its memory off, the row is still
/// given, without the line. The member's read keeps it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn record_rows_tells_a_threads_last_line_only_while_its_project_remembers() {
    let mut world = World::start("project-pulse-last-lines").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let pricing = world.client.created("thread.create", json!({ "title": "Pricing review", "project": project }));
    let plan = world.client.created("thread.create", json!({ "title": "Launch plan", "project": project }));
    let mut reader = as_thread(&world._hub, &plan);

    // A running turn's progress reaches the record as it goes: its line is
    // on the record's row.
    world.turn(&pricing, "Price the tiers").await;
    world.say(&pricing, "Tiers priced at three levels.").await;
    let said = wait("the line on the record's row", Duration::from_secs(20), || {
        let row = thread_row(&mut reader, &pricing);
        (row["last_line"] == "Tiers priced at three levels.").then_some(row)
    });
    assert_eq!(said["id"], pricing.as_str());
    world.finish(&pricing).await;
    assert_eq!(thread_row(&mut reader, &pricing)["last_line"], "Tiers priced at three levels.", "kept while the project remembers");

    memory_off(&mut world.client, &project);
    let row = thread_row(&mut reader, &pricing);
    assert_eq!(row["id"], pricing.as_str(), "the row is still given: {row}");
    assert!(row.get("last_line").is_none(), "no last line with the project's memory off: {row}");
    assert!(!row.to_string().contains("Tiers priced"), "{row}");
    let member = world.client.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "threads", "id": pricing } }));
    let rows = member["result"]["rows"].as_array().unwrap_or_else(|| panic!("{member}"));
    assert_eq!(rows[0]["last_line"], "Tiers priced at three levels.", "the member's read keeps it: {member}");
}

/// A chip's hover card (`entities.resolve`) is told a thread's last line
/// only as `record.rows` tells it: a thread reading another's while the
/// project remembers, never once its memory is off; the member always.
/// A thread running shows as running, and counts among its project's.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn entities_resolve_tells_a_threads_last_line_only_while_its_project_remembers() {
    let mut world = World::start("entity-hover-last-lines").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let pricing = world.client.created("thread.create", json!({ "title": "Pricing review", "project": project }));
    let plan = world.client.created("thread.create", json!({ "title": "Launch plan", "project": project }));
    let mut reader = as_thread(&world._hub, &plan);
    let resolve = |client: &mut Client, id: &str| -> Value {
        let answer = client.ask(json!({ "do": "read", "name": "entities.resolve", "args": { "ids": [id] } }));
        assert_eq!(answer["ok"], true, "{answer}");
        answer["result"]["entities"][id].clone()
    };

    world.turn(&pricing, "Price the tiers").await;
    world.say(&pricing, "Tiers priced at three levels.").await;
    let running = wait("the line on the hover card", Duration::from_secs(20), || {
        let seen = resolve(&mut reader, &pricing);
        (seen["last_line"] == "Tiers priced at three levels.").then_some(seen)
    });
    assert_eq!(running["state"], "running", "{running}");
    assert_eq!(running["thread_kind"], "discussion", "{running}");
    assert!(running["running_since"].as_i64().is_some(), "{running}");
    let counts = resolve(&mut world.client, &project);
    assert_eq!(counts["counts"]["threads_running"], 1, "{counts}");
    world.finish(&pricing).await;
    let quiet = resolve(&mut reader, &pricing);
    assert_eq!(quiet["last_line"], "Tiers priced at three levels.", "kept while the project remembers: {quiet}");
    assert!(quiet["last_at"].as_i64().is_some(), "{quiet}");

    memory_off(&mut world.client, &project);
    let forgotten = resolve(&mut reader, &pricing);
    assert_eq!(forgotten["id"], pricing.as_str(), "the thread is still a chip: {forgotten}");
    assert!(forgotten.get("last_line").is_none(), "no last line with the project's memory off: {forgotten}");
    assert!(!forgotten.to_string().contains("Tiers priced"), "{forgotten}");
    let own = resolve(&mut reader, &plan);
    assert_eq!(own["id"], plan.as_str(), "its own row: {own}");
    assert_eq!(resolve(&mut world.client, &pricing)["last_line"], "Tiers priced at three levels.", "the member's read keeps it");
}

/// Wave HM-4b, turn by turn through the hub: the first turn is told the
/// whole pulse; a later one with nothing new, nothing; recency alone (a
/// board post) nothing within the cooldown and the delta past it; a weighty
/// change (a new outcome) at once; and after a compaction the whole pulse
/// again. Every delta rides in the message's context, never the opening,
/// which is sent only where the harness needs it whole.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn later_turns_are_told_only_what_changed_when_due_and_a_fresh_harness_the_whole_pulse() {
    let mut world = World::start("project-pulse-delta").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    world.client.done("board.create_channel", json!({ "project": project, "path": "waves/active" }));
    world.client.done("board.task_create", json!({ "project": project, "channel": "waves/active", "text": "Gateway handoff ready for review" }));

    let plan = world.client.created("thread.create", json!({ "title": "Launch plan", "project": project }));
    let turn1 = world.turn(&plan, "Plan the launch").await;
    let pulse = pulse_of(&turn1).expect("the whole pulse first");
    assert!(pulse.len() <= PULSE_BYTES && pulse.contains("Gateway handoff ready for review"), "{pulse}");
    assert!(!pulse.contains("It is not updated"), "{pulse}");
    assert!(turn1.opening.is_some());
    opening_has_no_pulse(&turn1);
    world.end(&plan, "Launch planned.").await;

    // Nothing new: nothing at all.
    world.clock.advance(1_000);
    let quiet = world.turn(&plan, "Anything new?").await;
    assert_eq!(quiet.message.context.as_deref(), Some(FROM_OWNER), "nothing changed: no pulse bytes, only who wrote it");
    assert_eq!(quiet.opening, None);
    world.end(&plan, "No.").await;

    // A new board thread within the cooldown: nothing yet.
    world.clock.advance(1_000);
    world.client.done("board.task_create", json!({ "project": project, "channel": "waves/active", "text": "Composer polish merged" }));
    world.clock.advance(1_000);
    let soon = world.turn(&plan, "And now?").await;
    assert_eq!(soon.message.context.as_deref(), Some(FROM_OWNER), "recency alone within the cooldown: no pulse bytes");
    world.end(&plan, "Still nothing.").await;

    // Past the cooldown: the delta, with the board thread alone.
    world.clock.advance(PROJECT_PULSE_COOLDOWN_MS);
    let later = world.turn(&plan, "What moved?").await;
    let delta = delta_of(&later).unwrap_or_else(|| panic!("the delta past the cooldown: {:?}", later.message.context));
    assert!(delta.len() <= PROJECT_PULSE_DELTA_BYTES, "{} bytes", delta.len());
    assert!(delta.contains("Board, new activity:") && delta.contains("Composer polish merged") && !delta.contains("Gateway handoff"), "{delta}");
    assert_eq!(pulse_of(&later), None, "a delta, never the whole pulse again: {delta}");
    assert_eq!(later.opening, None, "the opening is untouched");
    opening_has_no_pulse(&later);
    world.end(&plan, "Noted.").await;

    // A new outcome a second later: told at once. (A project rule is
    // weighty too, but it is also one of the opening's rules, which sends
    // the opening again for itself: an outcome leaves the opening as it is.)
    world.clock.advance(1_000);
    let outcome = world.client.created("outcome.create", json!({ "project": project, "title": "Daily-Driver UX" }));
    let weighty = world.turn(&plan, "Go on").await;
    let delta = delta_of(&weighty).unwrap_or_else(|| panic!("an outcome is told at once: {:?}", weighty.message.context));
    assert!(delta.contains(&format!("Outcomes new or changed:\n- {outcome} Daily-Driver UX (created, open)")), "{delta}");
    assert!(!delta.contains("Composer polish merged"), "what was told is not told again: {delta}");
    assert_eq!(weighty.opening, None, "the opening is untouched by the delta");
    // Its node compacts its context in this turn: the opening is gone.
    world.compact_and_finish(&plan).await;

    // A fresh harness: the whole pulse again, with the opening.
    world.clock.advance(1_000);
    let fresh = world.turn(&plan, "Where are we?").await;
    let again = pulse_of(&fresh).unwrap_or_else(|| panic!("the whole pulse after a compaction: {:?}", fresh.message.context));
    assert!(again.len() <= PULSE_BYTES && again.contains("Composer polish merged"), "{again}");
    assert_eq!(delta_of(&fresh), None);
    assert!(fresh.opening.is_some(), "the opening, sent whole again");
    opening_has_no_pulse(&fresh);
    world.end(&plan, "Here.").await;
    world.clock.advance(1_000);
    let after = world.turn(&plan, "Thanks").await;
    assert_eq!(after.message.context.as_deref(), Some(FROM_OWNER), "then nothing again");
}

/// What a turn was told is noted only once its node takes it: a node that
/// refuses a turn's `StartTurn` leaves it un-noted, so the turn that next
/// runs is told the same delta.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_delta_whose_turn_the_node_refused_is_told_again_when_a_turn_runs() {
    let mut world = World::start("project-pulse-refused").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    world.client.done("board.create_channel", json!({ "project": project, "path": "waves/active" }));
    world.client.done("board.task_create", json!({ "project": project, "channel": "waves/active", "text": "Gateway handoff ready for review" }));
    let plan = world.client.created("thread.create", json!({ "title": "Launch plan", "project": project }));
    let id = thread_id(&plan);
    let first = world.turn(&plan, "Plan the launch").await;
    assert!(pulse_of(&first).is_some(), "{:?}", first.message.context);
    world.end(&plan, "Launch planned.").await;

    // A new outcome: the next turn is told it at once. Its node refuses it.
    world.clock.advance(1_000);
    let outcome = world.client.created("outcome.create", json!({ "project": project, "title": "Daily-Driver UX" }));
    world.client.done("thread.send", json!({ "thread": plan, "text": "Go on" }));
    let refused = world.node.until("the turn the node refuses", turn_for(&id)).await;
    let told = delta_of(&refused).unwrap_or_else(|| panic!("the delta: {:?}", refused.message.context));
    assert!(told.contains(outcome.as_str()), "{told}");
    world.node.send(&NodeFrame::Applied(Applied { id: refused.id.clone(), ok: false, error: Some("the node is busy".into()), stopped: false, rotated: false })).await;
    wait("the refused turn to end failed", Duration::from_secs(20), || {
        let (row, _) = world.client.thread(&plan);
        (row["last_turn"]["how"] == "failed").then_some(())
    });

    // The member says more: the turn that runs is told the delta again.
    world.clock.advance(1_000);
    world.client.done("thread.send", json!({ "thread": plan, "text": "Are you there?" }));
    let again = world.node.until("the turn that runs next", turn_for(&id)).await;
    world.node.applied(&again.id).await;
    let retold = delta_of(&again).unwrap_or_else(|| panic!("the delta, told again: {:?}", again.message.context));
    assert!(retold.contains(&format!("Outcomes new or changed:\n- {outcome} Daily-Driver UX (created, open)")), "{retold}");
    assert_eq!(pulse_of(&again), None, "a delta, not the whole pulse: {retold}");
    opening_has_no_pulse(&again);
}

/// A turn that stops at a rate limit before its harness wrote anything is
/// held and run again with its own message: what it was told of its project
/// is taken back as it is held, so each run again (`again-retry-`) is told
/// the same delta, a second hold too; once one gets through, it is noted,
/// and the next turn is told nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_held_at_a_limit_is_told_its_delta_again_on_each_run_again() {
    let mut world = World::start_with("project-pulse-held", |config| {
        config.retry_ms = 200;
        config.retry_least_ms = 100;
        config.retry_most_ms = 1_000;
    })
    .await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    world.client.done("board.create_channel", json!({ "project": project, "path": "waves/active" }));
    world.client.done("board.task_create", json!({ "project": project, "channel": "waves/active", "text": "Gateway handoff ready for review" }));
    let plan = world.client.created("thread.create", json!({ "title": "Launch plan", "project": project }));
    let id = thread_id(&plan);
    let first = world.turn(&plan, "Plan the launch").await;
    assert!(pulse_of(&first).is_some(), "{:?}", first.message.context);
    world.end(&plan, "Launch planned.").await;

    // A new outcome: the next turn is told it at once, then stops at a
    // rate limit before its harness wrote anything, twice.
    world.clock.advance(1_000);
    let outcome = world.client.created("outcome.create", json!({ "project": project, "title": "Daily-Driver UX" }));
    world.client.done("thread.send", json!({ "thread": plan, "text": "Go on" }));
    let limited = || TurnMark::Ended { outcome: TurnOutcome::Failed, error: Some("429 Too Many Requests".into()), how: Some(TurnEnd::Failed), grant: None, prompt_persisted: false, turn_id: None };
    let told = format!("Outcomes new or changed:\n- {outcome} Daily-Driver UX (created, open)");
    let mut ids = Vec::new();
    for n in 0..3 {
        let turn = world.node.until(&format!("try {n} of the turn"), turn_for(&id)).await;
        world.node.applied(&turn.id).await;
        assert_eq!(turn.message.text, "Go on", "run again with its own message");
        let delta = delta_of(&turn).unwrap_or_else(|| panic!("try {n} is told the delta: {:?}", turn.message.context));
        assert!(delta.contains(&told), "try {n}: {delta}");
        assert_eq!(pulse_of(&turn), None, "a delta, never the whole pulse");
        ids.push(turn.message.id.clone());
        let seq = world.next_seq(&id);
        world.node.send(&NodeFrame::Entry(mark_piece(&id, seq, started()))).await;
        let seq = world.next_seq(&id);
        let end = if n < 2 { limited() } else { ended(TurnOutcome::Completed) };
        world.node.send(&NodeFrame::Entry(mark_piece(&id, seq, end))).await;
        world.node.until("the end, acknowledged", |frame| acked(frame, &id, seq)).await;
    }
    assert!(ids[1..].iter().all(|again| again.starts_with("again-retry-")), "held and run again: {ids:?}");
    world.client.at_rest(&plan, 0, Duration::from_secs(10));

    // Once one got through, it is noted: the next turn is told nothing.
    world.clock.advance(1_000);
    let after = world.turn(&plan, "Thanks").await;
    assert_eq!(after.message.context.as_deref(), Some(FROM_OWNER), "told once it ran: {:?}", after.message.context);
}
