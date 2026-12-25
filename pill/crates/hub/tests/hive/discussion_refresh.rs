//! Wave HM-8b: a Project Discussion's registry summary is kept current as
//! its owner moves the conversation on. After a turn of a Discussion
//! completes, in the background, the hub rewrites its `short_desc` from the
//! owner's latest words when the owner pivoted to another topic, or every
//! four substantive owner turns: `threads_index` and the sibling
//! Discussions' `Recent Discussions` tell where it stands now, not Turn 1.
//! The thread's title, who named it, the registered title and its focus
//! paths are never touched; an edited-away message never reaches the
//! summary; and only a Discussion the member talks in, in a project that
//! remembers, is ever refreshed: never a helper, a worker, nor one whose
//! project's memory is off. A sealed compartment's summary stays inside it.
//!
//! Run with `cargo test -p pill-hub --test hive discussion_refresh::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::clock::Clock;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{EntryFrame, HubFrame, NodeFrame, StartTurn, TurnOutcome};
use pill_proto::{IdGen, NodeId, ThreadId};
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
const MINUTE: i64 = 60_000;
const WITHIN: Duration = Duration::from_secs(15);
/// A line a turn ends on that tells no summary of its own (a tool call's
/// progress), so a pulse tells the registered one.
const PROGRESS: &str = "Running cargo test";

const MIGRATION: &str = "Plan the Postgres migration for the EU tenants";
const PRICING: &str = "Draft the pricing page copy for the three tiers and the annual discount";

fn turn_for<'a>(thread: &'a ThreadId) -> impl Fn(&HubFrame) -> Option<StartTurn> + 'a {
    move |frame| match frame {
        HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
        _ => None,
    }
}

/// The pulse a turn was told, from its head on.
fn pulse_of(turn: &StartTurn) -> Option<String> {
    let context = turn.message.context.as_deref()?;
    context.find("[Project pulse]").map(|at| context[at..].to_owned())
}

/// Turns a project's memory off, through the ask it raises.
fn memory_off(member: &mut Client, project: &str) {
    let asked = member.done("project.set_memory", json!({ "project": project, "on": false }));
    let ask = asked["output"]["ask"]["id"].as_str().expect("turning memory off is asked").to_owned();
    member.done("ask.answer", json!({ "ask": ask, "part": "p1", "value": { "kind": "yes" }, "through": "the app" }));
}

struct World {
    _scratch: Scratch,
    hub: Hub,
    clock: Arc<ManualClock>,
    client: Client,
    node: StandIn,
    seq: std::collections::HashMap<ThreadId, u64>,
    /// How far the node's clock runs ahead of the hub's (behind, below
    /// zero): every piece it writes is stamped on its own clock.
    skew: i64,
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
        World { _scratch: scratch, hub, clock, client, node, seq: Default::default(), skew: 0 }
    }

    /// The node's clock now.
    fn node_now(&self) -> i64 {
        self.clock.now() + self.skew
    }

    /// A piece as the node writes it: stamped on its own clock.
    async fn piece(&mut self, piece: EntryFrame) {
        let piece = EntryFrame { at: self.node_now(), ..piece };
        self.node.send(&NodeFrame::Entry(piece)).await;
    }

    fn next_seq(&mut self, thread: &ThreadId) -> u64 {
        let seq = self.seq.entry(thread.clone()).or_insert(0);
        *seq += 1;
        *seq
    }

    /// The member's message as the node writes it, a moment after it was
    /// sent: its piece's number.
    async fn said(&mut self, id: &ThreadId, turn: &StartTurn) -> u64 {
        let seq = self.next_seq(id);
        self.clock.advance(1_000);
        let piece = EntryFrame {
            entry: Some(EntryBody::Message { from: turn.message.from.clone(), text: turn.message.text.clone(), mentions: turn.message.mentions.clone(), files: Vec::new(), via: None, in_app: true, via_from: None, sender_name: None, attached: None }),
            ..text_piece(id, seq, seq, false, "")
        };
        self.piece(piece).await;
        seq
    }

    /// Sends a thread a message a minute on, and takes the turn it starts:
    /// the member's words written, its start acknowledged, so it runs.
    /// The piece the member's words are.
    async fn turn(&mut self, thread: &str, text: &str) -> (StartTurn, u64) {
        let id = thread_id(thread);
        self.clock.advance(MINUTE);
        self.client.done("thread.send", json!({ "thread": thread, "text": text }));
        let turn = self.node.until(&format!("the turn of {thread} for {text:?}"), turn_for(&id)).await;
        self.node.applied(&turn.id).await;
        assert_eq!(turn.message.text, text);
        let message = self.said(&id, &turn).await;
        self.begin(&id).await;
        (turn, message)
    }

    async fn begin(&mut self, id: &ThreadId) {
        let seq = self.next_seq(id);
        self.piece(mark_piece(id, seq, started())).await;
        self.node.until("the start, acknowledged", |frame| acked(frame, id, seq)).await;
    }

    /// Says a line of progress in the running turn and ends it, completed.
    async fn end(&mut self, thread: &str) {
        let id = thread_id(thread);
        let seq = self.next_seq(&id);
        self.piece(text_piece(&id, seq, seq, false, PROGRESS)).await;
        self.ended(thread, TurnOutcome::Completed).await;
        self.client.at_rest(thread, 0, Duration::from_secs(10));
    }

    async fn ended(&mut self, thread: &str, outcome: TurnOutcome) {
        let id = thread_id(thread);
        let seq = self.next_seq(&id);
        self.piece(mark_piece(&id, seq, ended(outcome))).await;
        self.node.until("the end, acknowledged", |frame| acked(frame, &id, seq)).await;
    }

    /// Ends the running turn, completed, on an end mark its node stamped
    /// at `at` (its own clock), whenever the hub comes to handle it.
    async fn ended_stamped(&mut self, thread: &str, at: i64) {
        let id = thread_id(thread);
        let seq = self.next_seq(&id);
        let piece = EntryFrame { at, ..mark_piece(&id, seq, ended(TurnOutcome::Completed)) };
        self.node.send(&NodeFrame::Entry(piece)).await;
        self.node.until("the end, acknowledged", |frame| acked(frame, &id, seq)).await;
        self.client.at_rest(thread, 0, Duration::from_secs(10));
    }

    /// A whole turn: sent, run, ended.
    async fn talk(&mut self, thread: &str, text: &str) {
        self.turn(thread, text).await;
        self.end(thread).await;
    }

    /// A thread's registration as it stands, as the member's index tells it.
    fn registration(&mut self, thread: &str) -> Option<Value> {
        let index = self.client.get("read", json!({ "name": "threads.index", "args": { "all_projects": true, "limit": 100 } }));
        index["threads"].as_array().unwrap().iter().find(|entry| entry["thread"] == thread).map(|entry| entry["current"].clone())
    }

    fn desc(&mut self, thread: &str) -> Option<String> {
        self.registration(thread).and_then(|current| current["short_desc"].as_str().map(str::to_owned))
    }

    /// Waits until a thread's summary says `want`.
    fn summary_becomes(&mut self, thread: &str, want: &str) -> Value {
        wait(&format!("the summary of {thread} to become {want:?}"), WITHIN, || {
            let current = self.registration(thread)?;
            (current["short_desc"] == want).then_some(current)
        })
    }

    fn row(&mut self, thread: &str) -> Value {
        self.client.get("row", json!({ "kind": "thread", "id": thread }))["row"].clone()
    }

    /// A client the hub takes as the thread.
    fn as_thread(&self, thread: &str) -> Client {
        connect_thread(&self.hub, &thread_id(thread), self.clock.now())
    }
}

/// Lets a refresh that would wrongly run have run.
async fn settle() {
    tokio::time::sleep(Duration::from_millis(1_500)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pivot_refreshes_the_summary_and_siblings_and_the_index_tell_it() {
    let mut world = World::start("discussion-refresh-pivot").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let talk = world.client.created("thread.create", json!({ "title": "Migration talk", "project": project }));

    // Turn 1 registers the Discussion from its words.
    world.talk(&talk, MIGRATION).await;
    assert_eq!(world.desc(&talk).as_deref(), Some(MIGRATION));
    // The thread names the paths it touches.
    let mut agent = world.as_thread(&talk);
    agent.done("thread.register", json!({ "short_desc": MIGRATION, "focus_paths": ["crates/db/src/migrate.rs"] }));
    let before = world.registration(&talk).unwrap();
    assert_eq!(before["focus_paths"], json!(["crates/db/src/migrate.rs"]));

    // The owner turns to something else entirely.
    world.talk(&talk, PRICING).await;
    let now = world.summary_becomes(&talk, PRICING);
    assert_eq!(now["focus_paths"], before["focus_paths"], "its focus paths stay");
    assert_eq!(now["title"], before["title"], "its registered title stays");
    assert_eq!(now["reason"], "update");
    let row = world.row(&talk);
    assert_eq!((row["title"].as_str(), row["named_by"].as_str()), (Some("Migration talk"), Some("member")), "{row}");

    // Another Discussion's first turn is told it among the recent ones.
    let sibling = world.client.created("thread.create", json!({ "title": "Launch plan", "project": project }));
    let (first, _) = world.turn(&sibling, "Where do we stand?").await;
    let pulse = pulse_of(&first).expect("a first turn is told the pulse");
    assert!(pulse.contains(&format!("- Migration talk ({talk}, ")), "{pulse}");
    assert!(pulse.contains(PRICING), "the new summary: {pulse}");
    assert!(!pulse.contains(MIGRATION), "never Turn 1's: {pulse}");
    // And the sibling's own index.
    let mut peer = world.as_thread(&sibling);
    let index = peer.get("read", json!({ "name": "threads.index", "args": {} }));
    let shown = index["threads"].as_array().unwrap().iter().find(|entry| entry["thread"] == talk.as_str()).cloned().unwrap_or_else(|| panic!("{index}"));
    assert_eq!(shown["current"]["short_desc"], PRICING);
    world.end(&sibling).await;

    // Another turn on the new topic: nothing new to tell, nothing written.
    world.talk(&talk, "Pricing page: keep the annual discount at two months free").await;
    settle().await;
    assert_eq!(world.desc(&talk).as_deref(), Some(PRICING), "a related turn is no pivot");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn four_substantive_turns_refresh_it_and_acknowledgements_do_not_count() {
    let mut world = World::start("discussion-refresh-cadence").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let talk = world.client.created("thread.create", json!({ "title": "Migration talk", "project": project }));
    world.talk(&talk, MIGRATION).await;
    // Turn 1's own message, which the summary was written from, never
    // counts: four substantive turns after it do.
    let turns = ["Postgres migration: start with the EU tenants schema", "ok", "ship it", "Postgres migration: then copy the EU tenants data", "Postgres migration: verify the EU tenants row counts"];
    for (n, text) in turns.iter().enumerate() {
        world.talk(&talk, text).await;
        settle().await;
        assert_eq!(world.desc(&talk).as_deref(), Some(MIGRATION), "after turn {}: three substantive at most", n + 2);
    }
    // The fourth substantive owner turn since it was registered.
    let fourth = "Postgres migration: cut the EU tenants over on Friday";
    world.talk(&talk, fourth).await;
    world.summary_becomes(&talk, fourth);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_name_given_since_stays_whoever_gave_it() {
    let mut world = World::start("discussion-refresh-names").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));

    // Named by the member after it began.
    let named = world.client.created("thread.create", json!({ "title": "", "project": project }));
    world.talk(&named, MIGRATION).await;
    world.client.done("thread.rename", json!({ "thread": named, "title": "The member's name" }));
    world.talk(&named, PRICING).await;
    world.summary_becomes(&named, PRICING);
    let row = world.row(&named);
    assert_eq!((row["title"].as_str(), row["named_by"].as_str()), (Some("The member's name"), Some("member")), "{row}");

    // Named from its words, registered by its agent under another title,
    // then renamed by its agent: the summary moves, the name does not go
    // back to the registered title, nor is it taken as anyone else's.
    let free = world.client.created("thread.create", json!({ "title": "", "project": project }));
    world.talk(&free, MIGRATION).await;
    let mut agent = world.as_thread(&free);
    agent.done("thread.register", json!({ "title": "Agent work title", "short_desc": MIGRATION, "focus_paths": ["crates/db/src/schema.rs"] }));
    agent.done("thread.rename", json!({ "thread": free, "title": "Renamed by its Hive" }));
    let before = world.row(&free);
    assert_eq!(before["named_by"], "hive", "{before}");
    world.talk(&free, PRICING).await;
    let now = world.summary_becomes(&free, PRICING);
    assert_eq!(now["title"], "Agent work title");
    assert_eq!(now["focus_paths"], json!(["crates/db/src/schema.rs"]));
    let after = world.row(&free);
    assert_eq!((&after["title"], &after["named_by"]), (&before["title"], &before["named_by"]), "{after}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_edited_away_message_never_reaches_the_summary() {
    let mut world = World::start("discussion-refresh-edits").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let talk = world.client.created("thread.create", json!({ "title": "Migration talk", "project": project }));
    world.talk(&talk, MIGRATION).await;

    // A pivot the member takes back while it runs.
    let tid = thread_id(&talk);
    let (_, message) = world.turn(&talk, "Rotate the vault keys for the staging cluster tonight").await;
    wait("the turn, running", WITHIN, || (world.row(&talk)["state"] == "running").then_some(()));
    let edited = "Pricing page copy for tiers now";
    world.client.done("thread.edit", json!({ "thread": talk, "message": message, "text": edited }));
    let stop = world
        .node
        .until("the stop", |frame| match frame {
            HubFrame::Interrupt(order) if order.thread == tid => Some(order.clone()),
            _ => None,
        })
        .await;
    world.node.applied(&stop.id).await;
    world.ended(&talk, TurnOutcome::Interrupted).await;

    // The new version's turn: its words, then the end.
    let opening = world.node.until("the new version's turn", turn_for(&tid)).await;
    assert_eq!(opening.message.text, edited);
    world.node.applied(&opening.id).await;
    world.said(&tid, &opening).await;
    world.begin(&tid).await;
    world.end(&talk).await;

    // Short, but never joined to the topic it left (Turn 1's), nor to the
    // message edited away.
    world.summary_becomes(&talk, edited);
    let desc = world.desc(&talk).unwrap();
    assert!(!desc.contains("vault") && !desc.contains("staging"), "{desc}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_edit_after_a_refresh_takes_the_edited_away_words_out() {
    let mut world = World::start("discussion-refresh-edit-after").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let talk = world.client.created("thread.create", json!({ "title": "Migration talk", "project": project }));
    let tid = thread_id(&talk);
    world.talk(&talk, MIGRATION).await;
    let (_, message) = world.turn(&talk, PRICING).await;
    world.end(&talk).await;
    world.summary_becomes(&talk, PRICING);

    // The member corrects that message after its reply: much the same
    // words, so no pivot, but the summary may not keep the old ones.
    let corrected = "Draft the pricing page copy for the three tiers and the monthly discount";
    world.clock.advance(MINUTE);
    world.client.done("thread.edit", json!({ "thread": talk, "message": message, "text": corrected }));
    let opening = world.node.until("the new version's turn", turn_for(&tid)).await;
    assert_eq!(opening.message.text, corrected);
    world.node.applied(&opening.id).await;
    world.said(&tid, &opening).await;
    world.begin(&tid).await;
    world.end(&talk).await;
    world.summary_becomes(&talk, corrected);
    assert!(!world.desc(&talk).unwrap().contains("annual"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_rename_after_a_refresh_still_reaches_the_registration() {
    let mut world = World::start("discussion-refresh-rename-after").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let talk = world.client.created("thread.create", json!({ "title": "Migration talk", "project": project }));
    world.talk(&talk, MIGRATION).await;
    world.talk(&talk, PRICING).await;
    let refreshed = world.summary_becomes(&talk, PRICING);
    assert_eq!(refreshed["seq"], 2, "{refreshed}");

    world.client.done("thread.rename", json!({ "thread": talk, "title": "Pricing, by the member" }));
    let now = wait("the registration to take the new name", WITHIN, || world.registration(&talk).filter(|current| current["title"] == "Pricing, by the member"));
    assert_eq!((&now["seq"], &now["short_desc"]), (&json!(2), &json!(PRICING)), "{now}");
    let found = world.client.get("read", json!({ "name": "threads.index", "args": { "all_projects": true, "query": "Pricing by the member" } }));
    assert!(found["threads"].as_array().unwrap().iter().any(|entry| entry["thread"] == talk.as_str()), "{found}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_clock_ahead_never_writes_over_an_agents_registration_nor_refreshes_every_turn() {
    let mut world = World::start("discussion-refresh-node-ahead").await;
    world.skew = 60_000;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let talk = world.client.created("thread.create", json!({ "title": "Migration talk", "project": project }));
    world.talk(&talk, MIGRATION).await;

    // The owner pivots, and its agent registers what it does while the
    // turn runs, after the owner's message.
    world.turn(&talk, PRICING).await;
    world.clock.advance(1_000);
    let agents = "Wiring the billing webhooks and their retries";
    world.as_thread(&talk).done("thread.register", json!({ "short_desc": agents, "focus_paths": ["crates/billing/src/webhooks.rs"] }));
    world.end(&talk).await;
    settle().await;
    let now = world.registration(&talk).unwrap();
    assert_eq!((&now["short_desc"], &now["focus_paths"]), (&json!(agents), &json!(["crates/billing/src/webhooks.rs"])), "the agent's stands: {now}");

    // Turns on its topic: nothing written, turn after turn.
    for text in ["Billing webhooks: retry with backoff on timeouts", "Billing webhooks: log every failed delivery"] {
        world.talk(&talk, text).await;
        settle().await;
        assert_eq!(world.desc(&talk).as_deref(), Some(agents), "after {text:?}");
    }
}

/// HM-8b follow-up (#9674): a turn's end the hub handles well after its
/// node wrote it (a late reconnect, a reconcile, a hub restarted) reads as
/// no clock skew, never as a node behind: the owner's message is never
/// moved later, past what its agent registered while the turn ran.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_end_handled_late_never_writes_over_an_agents_registration_of_its_turn() {
    let mut world = World::start("discussion-refresh-late-end").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let talk = world.client.created("thread.create", json!({ "title": "Migration talk", "project": project }));
    world.talk(&talk, MIGRATION).await;

    // The owner pivots (its message M written at t = 0)...
    world.turn(&talk, PRICING).await;
    let said_at = world.clock.now();
    // ...its agent registers what it does at t = +20s, in words that share
    // little with M...
    world.clock.advance(20_000);
    let agents = "Wiring the billing webhooks and their retries";
    let (m, a) = (pill_hub::discussion_refresh::tokens(PRICING), pill_hub::discussion_refresh::tokens(agents));
    assert!(pill_hub::discussion_refresh::overlap(&m, &a) < pill_hub::discussion_refresh::PIVOT_OVERLAP);
    world.as_thread(&talk).done("thread.register", json!({ "short_desc": agents, "focus_paths": ["crates/billing/src/webhooks.rs"] }));
    // ...its node stamps the turn's end at t = +40s, and the hub handles it
    // only at t = +75s.
    world.clock.advance(20_000);
    let id = thread_id(&talk);
    let seq = world.next_seq(&id);
    world.piece(text_piece(&id, seq, seq, false, PROGRESS)).await;
    let end_at = world.clock.now();
    assert_eq!(end_at - said_at, 40_000);
    world.clock.advance(35_000);
    world.ended_stamped(&talk, end_at).await;
    settle().await;
    let now = world.registration(&talk).unwrap();
    assert_eq!((&now["short_desc"], &now["focus_paths"]), (&json!(agents), &json!(["crates/billing/src/webhooks.rs"])), "the agent's stands: {now}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_clock_behind_still_refreshes() {
    let mut world = World::start("discussion-refresh-node-behind").await;
    world.skew = -60_000;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let talk = world.client.created("thread.create", json!({ "title": "Migration talk", "project": project }));
    world.talk(&talk, MIGRATION).await;
    world.talk(&talk, PRICING).await;
    world.summary_becomes(&talk, PRICING);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_a_remembering_projects_discussions_are_refreshed_and_a_sealed_one_stays_inside() {
    let mut world = World::start("discussion-refresh-isolation").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let (quiet, _) = world.client.project_with("Off the record", json!({ "harness": "a-harness" }));
    memory_off(&mut world.client, &quiet);
    let (client_a, _) = world.client.project_with("Client A", json!({ "harness": "a-harness" }));

    // A Discussion whose project forgets.
    let forgotten = world.client.created("thread.create", json!({ "title": "Off the record talk", "project": quiet }));
    // A Discussion's helper, and a worker in another role.
    let lead = world.client.created("thread.create", json!({ "title": "Lead", "project": project }));
    let helper = world.client.created("thread.create", json!({ "title": "A helper", "project": project, "parent": { "thread": lead, "as": "helper" } }));
    let worker_role = world.client.created("role.create", json!({ "scope": { "kind": "project", "project": project }, "name": "Worker", "harness": "a-harness" }));
    // A member names no role himself: the lead Discussion starts the worker.
    let worker = world.as_thread(&lead).created("thread.create", json!({ "title": "A worker", "project": project, "role": worker_role }));
    let never = [&forgotten, &helper, &worker];
    for thread in never {
        world.talk(thread, MIGRATION).await;
    }
    let before: Vec<Option<String>> = never.iter().map(|thread| world.desc(thread)).collect();
    for thread in never {
        world.talk(thread, PRICING).await;
    }

    // A client's Discussion pivots too, and is refreshed; then its project
    // is sealed away. Its new summary goes with it.
    let audit = world.client.created("thread.create", json!({ "title": "Client A audit", "project": client_a }));
    world.talk(&audit, "Audit the client invoices for the third quarter").await;
    let secret = "Reconcile the offshore ledger against the payroll export";
    world.talk(&audit, secret).await;
    world.summary_becomes(&audit, secret);
    settle().await;
    for (thread, was) in never.iter().zip(&before) {
        assert_eq!(&world.desc(thread), was, "{thread} is never refreshed");
        assert_ne!(world.desc(thread).as_deref(), Some(PRICING), "{thread}");
    }
    let sealed = world.client.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    world.client.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));

    // An open Discussion is told nothing of it: not in its pulse, nor its
    // index, asking for every project.
    let open = world.client.created("thread.create", json!({ "title": "Open talk", "project": project }));
    let (first, _) = world.turn(&open, "Where do we stand?").await;
    let pulse = pulse_of(&first).unwrap_or_default();
    assert!(!pulse.contains("offshore") && !pulse.contains("Client A audit"), "{pulse}");
    let mut peer = world.as_thread(&open);
    let index = peer.get("read", json!({ "name": "threads.index", "args": { "all_projects": true, "query": "offshore ledger" } }));
    assert_eq!(index["threads"], json!([]), "{index}");
    let every = peer.get("read", json!({ "name": "threads.index", "args": { "all_projects": true, "limit": 100 } }));
    assert!(every["threads"].as_array().unwrap().iter().all(|entry| entry["thread"] != audit.as_str()), "{every}");
    world.end(&open).await;
    // The member still finds it where it is.
    assert_eq!(world.desc(&audit).as_deref(), Some(secret));
}
