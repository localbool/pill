//! Wave HM-5: turn-end decision capture, end to end. After a completed
//! turn of a project's Discussion that the member's own message started,
//! the hub writes the explicit decisions that message stated to the
//! project's ledger, beside the reply (never holding it up): the owner's,
//! naming its thread and message. A repeat is skipped; a reversal of the
//! same topic supersedes the active one. Nothing is captured from a
//! message without a decision, from a project whose memory is off, or
//! from a turn that did not complete. A thread reads the ledger (`record_rows`
//! `decisions`) as its thread and project allow: never another project's
//! across a sealed wall. A thread records and retracts its own through
//! `tool_run` (`decision_record`, `decision_retract`), never core.
//!
//! Run with `cargo test -p pill-hub --test memory decision_capture::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, ToolCallFrame, TurnOutcome};
use pill_proto::{Actor, Command, DecisionAuthor, DecisionId, DecisionRecord, Envelope, IdGen, NodeId, Output, ProjectId, Rejected, ThreadId};
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;

fn turn_for<'a>(thread: &'a ThreadId) -> impl Fn(&HubFrame) -> Option<StartTurn> + 'a {
    move |frame| match frame {
        HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
        _ => None,
    }
}

struct World {
    _scratch: Scratch,
    hub: Hub,
    client: Client,
    node: StandIn,
    seq: std::collections::HashMap<ThreadId, u64>,
    owner: String,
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
        let hub = Hub::start(config, clock).await.unwrap();
        let node_id: NodeId = IdGen::new().id(1);
        let key = "the-key-this-node-was-given";
        let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
        client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
        client.harness("a-harness");
        let (node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
        World { _scratch: scratch, hub, client, node, seq: Default::default(), owner }
    }

    fn next_seq(&mut self, thread: &ThreadId) -> u64 {
        let seq = self.seq.entry(thread.clone()).or_insert(0);
        *seq += 1;
        *seq
    }

    /// The member sends a thread a message; its turn starts and runs.
    async fn turn(&mut self, thread: &str, text: &str) -> StartTurn {
        let id = thread_id(thread);
        self.client.done("thread.send", json!({ "thread": thread, "text": text }));
        let turn = self.node.until(&format!("the turn of {thread} for {text:?}"), turn_for(&id)).await;
        self.node.applied(&turn.id).await;
        let seq = self.next_seq(&id);
        self.node.send(&NodeFrame::Entry(mark_piece(&id, seq, started()))).await;
        self.node.until("the start, acknowledged", |frame| acked(frame, &id, seq)).await;
        turn
    }

    /// Ends the running turn, as `outcome`, after a line of reply.
    async fn end(&mut self, thread: &str, outcome: TurnOutcome) {
        let id = thread_id(thread);
        let seq = self.next_seq(&id);
        self.node.send(&NodeFrame::Entry(text_piece(&id, seq, 1, false, "Noted."))).await;
        self.node.until("the words, acknowledged", |frame| acked(frame, &id, seq)).await;
        let seq = self.next_seq(&id);
        self.node.send(&NodeFrame::Entry(mark_piece(&id, seq, ended(outcome)))).await;
        self.node.until("the end, acknowledged", |frame| acked(frame, &id, seq)).await;
        self.client.at_rest(thread, 0, Duration::from_secs(10));
    }

    /// A tool call in a running turn, and its result's content.
    async fn call(&mut self, n: &str, thread: &str, tool: &str, arguments: Value) -> Result<String, String> {
        let thread = thread_id(thread);
        self.node.send(&NodeFrame::ToolCall(ToolCallFrame { call: n.into(), thread: thread.clone(), tool: tool.into(), arguments, at: now_ms() })).await;
        let result = self
            .node
            .until("the tool's result", |frame| match frame {
                HubFrame::ToolResult(result) if result.call == n => Some(result.clone()),
                _ => None,
            })
            .await;
        match result.error {
            None => Ok(result.content),
            Some(why) => Err(why),
        }
    }
}

/// The decisions a client reads, oldest first.
fn decisions(client: &mut Client) -> Vec<Value> {
    let answer = client.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "decisions" } }));
    assert_eq!(answer["ok"], true, "{answer}");
    let mut rows = answer["result"]["rows"].as_array().cloned().unwrap_or_default();
    rows.sort_by_key(|row| (row["at"].as_i64(), row["id"].as_str().map(str::to_owned)));
    rows
}

/// Waits until the member reads `n` decisions (capture runs beside the
/// turn's end), and gives them.
async fn until_decisions(client: &mut Client, n: usize) -> Vec<Value> {
    for _ in 0..100 {
        let rows = decisions(client);
        if rows.len() >= n {
            return rows;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("{n} decisions never came: {:?}", decisions(client));
}

/// Gives capture its chance, then says how many decisions there are.
async fn settled(client: &mut Client) -> usize {
    tokio::time::sleep(Duration::from_millis(600)).await;
    decisions(client).len()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_members_decision_is_captured_deduped_and_superseded_beside_the_reply() {
    let mut world = World::start("decision-capture").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let plan = world.client.created("thread.create", json!({ "title": "Database choice", "project": project }));

    // A message with no decision: nothing.
    world.turn(&plan, "Can you compare Postgres and MySQL for us?").await;
    world.end(&plan, TurnOutcome::Completed).await;
    assert_eq!(settled(&mut world.client).await, 0, "a question decides nothing");

    // The member decides.
    let turn = world.turn(&plan, "Ok, let's go with Postgres for the main database.").await;
    world.end(&plan, TurnOutcome::Completed).await;
    let rows = until_decisions(&mut world.client, 1).await;
    assert_eq!(rows.len(), 1, "{rows:?}");
    let pg = &rows[0];
    assert_eq!(pg["decided_by"], "owner", "{pg}");
    assert_eq!(pg["status"], "active");
    assert_eq!(pg["project"], project.as_str());
    assert_eq!(pg["thread"], plan.as_str());
    assert_eq!(pg["title"], "Postgres for the main database");
    assert_eq!(pg["statement"], "Let's go with Postgres for the main database");
    assert_eq!(pg["message_id"], turn.message.id.as_str(), "{pg}");
    let pg_id = pg["id"].as_str().unwrap().to_owned();

    // Said again: a repeat, skipped.
    world.turn(&plan, "OK, let's go with Postgres for the main database").await;
    world.end(&plan, TurnOutcome::Completed).await;
    assert_eq!(settled(&mut world.client).await, 1, "a repeat is skipped");

    // Reversed: the new one supersedes the old, in one step.
    world.turn(&plan, "Actually, let's go with MySQL for the main database instead.").await;
    world.end(&plan, TurnOutcome::Completed).await;
    let rows = until_decisions(&mut world.client, 2).await;
    let my = rows.iter().find(|row| row["id"] != pg_id.as_str()).unwrap();
    let old = rows.iter().find(|row| row["id"] == pg_id.as_str()).unwrap();
    assert_eq!(my["supersedes"], pg_id.as_str(), "{my}");
    assert_eq!((old["status"].clone(), old["superseded_by"].clone()), (json!("superseded"), my["id"].clone()), "{old}");

    // A turn that failed captures nothing, whatever it was asked.
    world.turn(&plan, "Let's go with Tailwind for styling.").await;
    world.end(&plan, TurnOutcome::Failed).await;
    assert_eq!(settled(&mut world.client).await, 2, "only a completed turn");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn nothing_is_captured_with_memory_off_and_a_thread_reads_only_what_it_may() {
    let mut world = World::start("decision-capture-walls").await;
    let (launch, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let (quiet, _) = world.client.project_with("Quiet", json!({ "harness": "a-harness" }));
    let (vault, _) = world.client.project_with("Vault", json!({ "harness": "a-harness" }));
    let sealed = world.client.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    world.client.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    let asked = world.client.done("project.set_memory", json!({ "project": quiet, "on": false }));
    let ask = asked["output"]["ask"]["id"].as_str().expect("turning memory off is asked").to_owned();
    world.client.done("ask.answer", json!({ "ask": ask, "part": "p1", "value": { "kind": "yes" }, "through": "the app" }));

    // Memory off: nothing captured.
    let hush = world.client.created("thread.create", json!({ "title": "Quiet talk", "project": quiet }));
    world.turn(&hush, "Let's go with the blue theme for the site.").await;
    world.end(&hush, TurnOutcome::Completed).await;
    assert_eq!(settled(&mut world.client).await, 0, "memory off");

    // A sealed project's decision, the member's.
    let audit = world.client.created("thread.create", json!({ "title": "Vault audit", "project": vault }));
    world.client.done("decision.record", json!({ "project": vault, "title": "Key rotation", "statement": "Rotate the vault keys monthly", "thread": audit }));
    let rows = until_decisions(&mut world.client, 1).await;
    assert_eq!((rows[0]["project"].clone(), rows[0]["decided_by"].clone()), (json!(vault), json!("owner")));

    // Launch's Discussion records its own through `tool_run`, an agent's;
    // it never reads the vault's.
    let plan = world.client.created("thread.create", json!({ "title": "Launch plan", "project": launch }));
    world.turn(&plan, "Write down what we settled on the press date").await;
    let made = world.call("c1", &plan, "tool_run", json!({ "name": "decision_record", "args": { "title": "Press date", "statement": "Brief the press on Monday" } })).await.expect("a thread records its project's decision");
    assert!(made.contains("dec_"), "{made}");
    let other = world.call("c2", &plan, "tool_run", json!({ "name": "decision_record", "args": { "project": vault, "title": "T", "statement": "S" } })).await;
    assert!(other.is_err(), "another project's: {other:?}");
    let mut as_plan = connect_thread(&world.hub, &thread_id(&plan), T0);
    let seen = decisions(&mut as_plan);
    assert_eq!(seen.len(), 1, "its own project's alone: {seen:?}");
    assert_eq!((seen[0]["decided_by"].clone(), seen[0]["thread"].clone()), (json!("agent"), json!(plan)));
    let id = seen[0]["id"].as_str().unwrap().to_owned();
    let gone = world.call("c3", &plan, "tool_run", json!({ "name": "decision_retract", "args": { "id": id } })).await;
    assert!(gone.is_ok(), "{gone:?}");
    world.end(&plan, TurnOutcome::Completed).await;
    let mut as_audit = connect_thread(&world.hub, &thread_id(&audit), T0);
    assert!(decisions(&mut as_audit).iter().all(|row| row["project"] == vault.as_str()), "the vault's thread reads its own project's alone");
    assert_eq!(settled(&mut world.client).await, 2, "the press date one, retracted, is kept; nothing else captured");
}

/// A member's decision with a secret said in passing (a token): neither
/// the kept decision nor a sibling Discussion's pulse delta holds it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_secret_said_in_a_captured_decision_is_never_kept_nor_told() {
    let mut world = World::start("decision-capture-secret").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let sibling = world.client.created("thread.create", json!({ "title": "Release notes", "project": project }));
    world.turn(&sibling, "Draft the release notes").await;
    world.end(&sibling, TurnOutcome::Completed).await;

    let token = format!("ghp_{}", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8");
    let plan = world.client.created("thread.create", json!({ "title": "CI setup", "project": project }));
    world.turn(&plan, &format!("From now on, push to CI with the token {token} as the credential.")).await;
    world.end(&plan, TurnOutcome::Completed).await;
    let rows = until_decisions(&mut world.client, 1).await;
    let kept = rows[0].to_string();
    assert!(!kept.contains(&token) && kept.contains("[redacted"), "{kept}");

    // The sibling's next turn is told the decision, never the token.
    let told = world.turn(&sibling, "Carry on").await;
    let context = told.message.context.clone().unwrap_or_default();
    assert!(!context.contains(&token), "{context}");
    assert!(context.contains(rows[0]["id"].as_str().unwrap()) && context.contains("[redacted"), "the decision is told: {context}");
    world.end(&sibling, TurnOutcome::Completed).await;
}

/// `record_rows` holds decisions to a `state` by their `status`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn record_rows_reads_decisions_by_their_status() {
    let mut world = World::start("decision-rows-state").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let id = |result: Value| result["output"]["id"].as_str().unwrap().to_owned();
    let pg = id(world.client.done("decision.record", json!({ "project": project, "title": "Main database", "statement": "Use Postgres" })));
    let my = id(world.client.done("decision.record", json!({ "project": project, "title": "Main database", "statement": "Use MySQL", "supersedes": pg })));
    let cache = id(world.client.done("decision.record", json!({ "project": project, "title": "Cache", "statement": "Use Redis" })));
    world.client.done("decision.retract", json!({ "id": cache }));
    let read = |client: &mut Client, state: &str| -> Vec<String> {
        let answer = client.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "decisions", "state": state } }));
        assert_eq!(answer["ok"], true, "{answer}");
        answer["result"]["rows"].as_array().unwrap().iter().map(|row| row["id"].as_str().unwrap().to_owned()).collect()
    };
    assert_eq!(read(&mut world.client, "active"), vec![my]);
    assert_eq!(read(&mut world.client, "superseded"), [pg]);
    assert_eq!(read(&mut world.client, "retracted"), [cache]);
}

/// A capture planned to supersede an active decision that was superseded
/// meanwhile is planned again against what is active now, once, and
/// written under its retry key: never lost to the race.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_capture_whose_target_went_stale_is_planned_again() {
    let mut world = World::start("decision-capture-race").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let plan = world.client.created("thread.create", json!({ "title": "Database choice", "project": project }));
    let (project, thread) = (ProjectId::parse(&project).unwrap(), thread_id(&plan));
    let owner = |title: &str, statement: &str, supersedes: Option<DecisionId>| {
        Command::DecisionRecord(DecisionRecord { project: Some(project.clone()), title: title.into(), statement: statement.into(), supersedes, thread: Some(thread.clone()), decided_by: Some(DecisionAuthor::Owner), ..Default::default() })
    };
    let made = |applied: pill_proto::Applied| match applied.output {
        Output::Decision { id, .. } => id,
        other => panic!("{other:?}"),
    };
    let pg = made(world.hub.record.hub("race-pg", owner("Postgres for the main database", "Let's go with Postgres for the main database", None)).await.unwrap());
    // Planned against the Postgres one...
    let captured = pill_hub::decision_ledger::plan(pill_hub::decision_ledger::extract("Actually, let's go with MySQL for the main database instead."), &[world.hub.record.read({
        let pg = pg.clone();
        move |store| Ok(store.find::<pill_proto::DecisionRow>(pg.as_str())?.unwrap())
    }).await.unwrap()]);
    assert_eq!(captured[0].supersedes.as_ref(), Some(&pg));
    // ...which another capture superseded meanwhile.
    let sqlite = made(world.hub.record.hub("race-sqlite", owner("SQLite for the main database", "Actually, let's go with SQLite for the main database instead", Some(pg.clone()))).await.unwrap());
    let key = format!("decision-capture:{thread}:race:0");
    let first = world.hub.record.apply(Envelope::new(format!("{key}-probe"), Actor::Hub, owner("x", "y", Some(pg.clone())))).await;
    assert!(matches!(first, Err(Rejected::Invalid { .. })), "the premise: a stale target is refused: {first:?}");
    let applied = pill_hub::decision_ledger::write_capture(&world.hub.record, &thread, &project, None, None, &key, captured[0].clone()).await.expect("planned again, written");
    let Output::Decision { superseded, .. } = applied.output else { panic!() };
    assert_eq!(superseded, Some(sqlite.clone()), "it supersedes what is active now");
    assert!(world.hub.record.read(move |store| Ok(store.recorded_output(&format!("{key}:r1"))?.is_some())).await.unwrap(), "written under its retry key");
}

/// Review 3's P2-2: the capture's stamp, end to end, in a warm session's
/// order: the member's opening message piece, the start mark, a message
/// steered into the turn, the reply and the end. The decision names the
/// opening message's piece; editing the steer leaves it active, editing
/// the opening message retracts it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_capture_is_stamped_with_its_opening_messages_place_in_the_transcript() {
    let mut world = World::start("decision-capture-stamp").await;
    let (project, _) = world.client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let plan = world.client.created("thread.create", json!({ "title": "Storage", "project": project }));
    let id = thread_id(&plan);
    let member = pill_proto::MemberId::parse(&world.owner).unwrap();
    let message = |seq: u64, text: &str| pill_proto::wire::EntryFrame {
        thread: id.clone(),
        seq,
        at: now_ms(),
        block: seq,
        open: false,
        entry: Some(pill_proto::transcript::EntryBody::Message { from: pill_proto::transcript::MessageFrom::Member { member: member.clone() }, text: text.into(), mentions: Vec::new(), files: Vec::new(), via: None, in_app: true, via_from: None, sender_name: None, attached: None }),
        detail: None,
        turn: None,
        ask: None,
        retract: false,
    };
    let opening = "From now on, use Postgres for storage.";
    world.client.done("thread.send", json!({ "thread": plan, "text": opening }));
    let turn = world.node.until("the turn", turn_for(&id)).await;
    world.node.applied(&turn.id).await;
    // Warm order: the message at once, the start on the first streamed
    // words, then a steer.
    let frames = [
        NodeFrame::Entry(message(1, opening)),
        NodeFrame::Entry(mark_piece(&id, 2, started())),
        NodeFrame::Entry(message(3, "Also add an index on user_id.")),
        NodeFrame::Entry(text_piece(&id, 4, 4, false, "Noted.")),
        NodeFrame::Entry(mark_piece(&id, 5, ended(TurnOutcome::Completed))),
    ];
    for (n, frame) in frames.iter().enumerate() {
        world.node.send(frame).await;
        world.node.until("acknowledged", |frame| acked(frame, &id, n as u64 + 1)).await;
    }
    world.client.at_rest(&plan, 0, Duration::from_secs(10));
    let rows = until_decisions(&mut world.client, 1).await;
    assert_eq!(rows[0]["source_seq"], 1, "the opening message's piece: {}", rows[0]);
    let decision = rows[0]["id"].as_str().unwrap().to_owned();
    let status = |client: &mut Client| decisions(client).into_iter().find(|row| row["id"] == decision.as_str()).map(|row| row["status"].clone());

    // Editing the steer leaves it; editing the opening message retracts it.
    world.client.done("thread.edit", json!({ "thread": plan, "message": 3, "text": "Also add an index on email." }));
    assert_eq!(status(&mut world.client), Some(json!("active")));
    world.client.done("thread.edit", json!({ "thread": plan, "message": 1, "text": "Let's compare options first." }));
    assert_eq!(status(&mut world.client), Some(json!("retracted")));
}
