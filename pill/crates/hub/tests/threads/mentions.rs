//! What a turn's agent is told of the roles, models or projects its
//! message tags: in a project's discussion, the roles it tags with what each
//! runs on; in a thread outside any project, the models it tags with their
//! harness and effort; anywhere, the projects it tags and how to reach them. The words reach the node as written, the tags go with them for
//! the transcript, and the directive goes only into what the engine is
//! given.
//!
//! Run with `cargo test -p pill-hub --test threads mentions::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{CreateThread, HubFrame, NodeFrame, StartTurn, Steer, TurnOutcome};
use pill_proto::{IdGen, NodeId, ThreadId, TurnMention};
use serde_json::json;

fn create_for(frame: &HubFrame, thread: &ThreadId) -> Option<CreateThread> {
    match frame {
        HubFrame::CreateThread(create) if &create.thread == thread => Some(create.clone()),
        _ => None,
    }
}

/// A client speaking as a thread, with the token the hub gave it.
fn as_thread(hub: &Hub, thread: &str, now: i64) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), now)
}

fn steer_for(frame: &HubFrame, thread: &ThreadId) -> Option<Steer> {
    match frame {
        HubFrame::Steer(steer) if &steer.thread == thread => Some(steer.clone()),
        _ => None,
    }
}

/// A node of this build: it reads a project tag in a message's `mentions`.
async fn welcomed_reading_projects(address: &str, node: &str, key: &str) -> StandIn {
    match StandIn::hello_full(address, node, key, None, false, &["durable_steer", pill_proto::wire::PROJECT_MENTIONS_FEATURE]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

/// Returns once the turn of each of `threads` waits for a node, with none
/// connected yet: each then goes out as the runner takes in the node's
/// `NodeUp`, which says what the node reads. A turn the runner looks at in
/// the moment between the node's line opening and that `NodeUp` goes to it
/// as to a node that reads no project tag.
///
/// The runner is settled twice. First it takes in what was sent, and asks
/// the record for each turn; what the record says of those (each started)
/// is queued for it before the record answers, but behind that settling, so
/// only the second is sure to have it look for a node and find none.
async fn waiting_for_a_node(hub: &Hub, client: &mut Client, threads: &[&str]) {
    hub.settle().await;
    for thread in threads {
        let (row, _) = client.thread(thread);
        assert_eq!(row["state"], "running", "its turn not started: {row}");
    }
    hub.settle().await;
}

/// A hub in this process, its member's client, and a paired node's id and key.
async fn a_hub(name: &str) -> (Scratch, Hub, Client, NodeId, &'static str) {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let key = "the-key-this-node-was-given";
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    client.harness("a-harness");
    (scratch, hub, client, node_id, key)
}

fn turn_for(frame: &HubFrame, thread: &ThreadId) -> Option<StartTurn> {
    match frame {
        HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
        _ => None,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_is_told_the_roles_and_models_its_message_tags() {
    let scratch = Scratch::new("mentions");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let key = "the-key-this-node-was-given";
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    client.harness("a-harness");
    client.harness("b-harness");
    client.done("model.add", json!({ "name": "Opus", "names": { "harnesses": [{ "harness": "a-harness", "name": "opus" }, { "harness": "b-harness", "name": "opus" }] }, "efforts": ["high", "max"] }));
    client.done("model.add", json!({ "name": "Sol", "names": { "harnesses": [{ "harness": "b-harness", "name": "sol" }] } }));

    // A project's discussion tags its Review role.
    let (project, _hive) = client.project_with("A launch", json!({ "harness": "a-harness" }));
    let review = client.created(
        "role.create",
        json!({ "scope": { "kind": "project", "project": project }, "name": "Review", "model": "Opus", "harness": "a-harness", "effort": "max", "text": "Read the whole change before judging." }),
    );
    let talk = client.created("thread.create", json!({ "title": "Press kit", "project": project }));
    let words = "Have @Review check the press kit";
    client.done("thread.send", json!({ "thread": talk, "text": words, "mentions": [{ "kind": "role", "role": review }] }));

    // A thread outside any project tags two models.
    let home = client.created("thread.create", json!({ "title": "Compare drafts", "harness": "a-harness" }));
    let asks = "Have @Opus and @Sol each write one";
    client.done(
        "thread.send",
        json!({ "thread": home, "text": asks, "mentions": [{ "kind": "model", "model": "Opus", "harness": "b-harness", "effort": "high" }, { "kind": "model", "model": "Sol" }] }),
    );
    // A tag the record cannot stand behind is refused, and nothing is sent.
    let refused = client.cmd("thread.send", json!({ "thread": home, "text": "@Nova", "mentions": [{ "kind": "model", "model": "Nova" }] })).unwrap_err();
    assert!(refused.to_string().contains("no model called Nova"), "{refused}");

    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    let (talk_id, home_id) = (thread_id(&talk), thread_id(&home));

    // The two threads wait for a node and reach it in no set order: each is
    // made (`until` answers every making it passes over), then its turn.
    let mut turns = std::collections::HashMap::new();
    node.until("both threads' turns", |f| {
        let turn = turn_for(f, &talk_id).or_else(|| turn_for(f, &home_id))?;
        turns.insert(turn.thread.clone(), turn);
        (turns.len() == 2).then_some(())
    })
    .await;
    let turn = turns.remove(&talk_id).expect("the discussion's turn");
    assert_eq!(turn.message.text, words, "the words reach the node as written");
    assert_eq!(turn.message.mentions, vec![TurnMention::Role { role: review.parse().unwrap(), name: "Review".into() }]);
    let context = turn.message.context.clone().expect("the turn is told what was tagged");
    assert!(context.contains("The member tagged roles in this message. Honor these explicit role assignments"), "{context}");
    assert!(context.contains(&format!("- @Review (role {review}): runs on Opus in a-harness, effort max. Its brief: Read the whole change before judging.")), "{context}");
    assert!(!context.contains("models in this message"), "{context}");

    let turn = turns.remove(&home_id).expect("the thread's turn");
    assert_eq!(turn.message.text, asks);
    assert_eq!(
        turn.message.mentions,
        vec![
            TurnMention::Model { model: "Opus".into(), harness: Some("b-harness".into()), effort: Some("high".into()), label: None },
            TurnMention::Model { model: "Sol".into(), harness: Some("b-harness".into()), effort: None, label: None },
        ]
    );
    let context = turn.message.context.clone().expect("the turn is told what was tagged");
    assert!(context.contains("The member tagged models in this message."), "{context}");
    assert!(context.contains("start it with `thread.create` and that `model`, `harness` and `effort`"), "{context}");
    assert!(context.contains("- @Opus (model `Opus`, harness `b-harness`, effort `high`)."), "{context}");
    assert!(context.contains("- @Sol (model `Sol`, harness `b-harness`)."), "{context}");
    assert!(!context.contains("may not") && !context.contains("takes no effort"), "{context}");

    // The frame as it travels: tags and directive are fields of the message,
    // so a node from before them reads the words alone.
    let wire = serde_json::to_value(&turn.message).unwrap();
    assert_eq!(wire["text"], asks);
    // The tags alone: Memory's standing instruction is the last of the
    // opening's rules, never the message's context nor a rule said with
    // every turn (`StartTurn::turn_rules`).
    assert!(wire["context"].as_str().is_some_and(|c| c.starts_with("[Tagged in this message]") && !c.contains("[Recall]")), "{wire}");
    let rules = &turn.opening.as_ref().expect("the thread's first turn opens it").rules;
    assert!(rules.last().is_some_and(|r| r.starts_with("[Recall]")), "{rules:?}");
    assert!(turn.turn_rules.is_empty(), "{:?}", turn.turn_rules);

    // What the directive says to do, the record takes: a thread on a model
    // the member tagged, in its harness. The record no longer holds a
    // thread to its tags (B24): an untagged choice is checked as a
    // member's is, and taken.
    let now = 1_900_000_000_000;
    let mut agent = as_thread(&hub, &home, now);
    agent.created("thread.create", json!({ "title": "Opus's draft", "model": "Opus", "harness": "b-harness" }));
    agent.created("thread.create", json!({ "title": "Sol's draft", "model": "Sol", "harness": "b-harness" }));
    agent.created("thread.create", json!({ "title": "Untagged", "model": "Opus", "harness": "a-harness" }));

    // A tag another thread sends grants its recipient nothing: the
    // directive reads it as a suggestion, and the record takes the
    // recipient's own choice.
    let told = client.created("thread.create", json!({ "title": "Told by a thread", "harness": "a-harness" }));
    agent.done("thread.send", json!({ "thread": told, "text": "Have @Opus check it", "mentions": [{ "kind": "model", "model": "Opus", "harness": "b-harness" }] }));
    let told_id = thread_id(&told);
    let create = node.until("the told thread's making", |f| create_for(f, &told_id)).await;
    node.applied(&create.id).await;
    let turn = node.until("the told thread's turn", |f| turn_for(f, &told_id)).await;
    let context = turn.message.context.clone().expect("the turn is told what was tagged");
    assert!(context.contains("Another thread, not the member, tagged models") && context.contains("a suggestion, not the member's choice"), "{context}");
    assert!(!context.contains("may not") && !context.contains("cannot start"), "{context}");
    let mut recipient = as_thread(&hub, &told, now);
    recipient.created("thread.create", json!({ "title": "On a thread's word", "model": "Opus", "harness": "b-harness" }));

    // Once the member's turn is over, its grant is too; the choice is
    // still the thread's.
    node.send(&NodeFrame::Entry(mark_piece(&home_id, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &home_id, 1)).await;
    node.send(&NodeFrame::Entry(mark_piece(&home_id, 2, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &home_id, 2)).await;
    wait("the turn to end", Duration::from_secs(10), || {
        let (row, _) = client.thread(&home);
        (row["state"] != "running").then_some(())
    });
    agent.created("thread.create", json!({ "title": "Later", "model": "Opus", "harness": "b-harness" }));
}

/// Steers carry their tags into whatever the thread is told next. A member
/// steers `@Opus` into his turn while its node is away; the node comes back
/// without the turn, which is taken up again with the steer's words and its
/// tag. Away again, a steer the node never takes becomes the thread's next
/// message with its tag, told as given earlier. Either way the directive
/// says to start that part on Opus with `thread.create`, never that the
/// turn may not (B24).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steers_tags_outlive_a_cut_and_a_fold() {
    const QUICK: Duration = Duration::from_secs(10);
    let scratch = Scratch::new("mention-steers");
    let hub = HubProcess::start(&scratch.dir, &[FULL_SURFACE, ("PILL_HUB_NODE_AWAY_MS", "60000")]);
    let mut client = hub.client();
    client.harness("a-harness");
    client.done("model.add", json!({ "name": "Opus", "names": { "harnesses": [{ "harness": "a-harness", "name": "opus" }] } }));
    let (id, key) = hub.pair("the machine");
    let thread = client.created("thread.create", json!({ "title": "Count things", "harness": "a-harness" }));
    let tid = thread_id(&thread);
    client.done("thread.send", json!({ "thread": thread, "text": "Count the files" }));
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    let create = node.until("the thread's making", |f| create_for(f, &tid)).await;
    node.applied(&create.id).await;
    let first = node.until("the first turn", |f| turn_for(f, &tid)).await;
    node.applied(&first.id).await;
    assert_eq!(first.message.context.as_deref(), Some("[From Its owner (member)]"), "a message that tags nothing says nothing of tags, only who wrote it");
    let rules = &first.opening.as_ref().expect("the first turn opens the thread").rules;
    assert_eq!(rules.last().map(String::as_str), Some(pill_hub::runner::RECALL_INSTRUCTION), "Memory's instruction is the opening's last rule");
    assert!(first.turn_rules.is_empty(), "no rule rides every turn: {:?}", first.turn_rules);
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;
    let away = |client: &mut Client| wait("the node, away", QUICK, || (client.get("nodes", json!({}))["nodes"][0]["connected"] == false).then_some(()));
    let opus = TurnMention::Model { model: "Opus".into(), harness: Some("a-harness".into()), effort: None, label: None };
    // The hub has written the steer down for the away node: it is kept, not
    // yet taken up by whatever the node says when it is back.
    let transcripts = hub.data.join("transcripts.db");
    let kept = move |words: &str| {
        wait("the steer, kept for the node", QUICK, || {
            let conn = rusqlite::Connection::open_with_flags(&transcripts, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
            let n: i64 = conn.query_row("SELECT count(*) FROM pending_node_order WHERE kind = 'steer' AND text = ?1", [words], |row| row.get(0)).ok()?;
            (n > 0).then_some(())
        })
    };

    // Cut: the steer's words and its tag are in the turn taken up again.
    node.close().await;
    away(&mut client);
    client.done("thread.steer", json!({ "thread": thread, "text": "Have @Opus count the folders", "mentions": [{ "kind": "model", "model": "Opus" }] }));
    kept("Have @Opus count the folders");
    let (mut node, _) = StandIn::welcomed_live(&hub.address(), &id, &key, &[]).await;
    let again = node.until("the turn taken up again", |f| turn_for(f, &tid)).await;
    node.applied(&again.id).await;
    assert!(again.message.text.contains("Have @Opus count the folders"), "{:?}", again.message.text);
    assert_eq!(again.message.mentions, vec![opus.clone()]);
    let context = again.message.context.clone().expect("the turn is told what was tagged");
    assert!(context.contains("Messages carried into this one tagged models") && context.contains("start it with `thread.create`"), "{context}");
    node.send(&NodeFrame::Entry(mark_piece(&tid, 2, started()))).await;
    node.until("the carry-on turn, acknowledged", |frame| acked(frame, &tid, 2)).await;

    // Folded into a message of its own: told, with no ban.
    node.close().await;
    away(&mut client);
    client.done("thread.steer", json!({ "thread": thread, "text": "Ask @Opus about the links", "mentions": [{ "kind": "model", "model": "Opus" }] }));
    kept("Ask @Opus about the links");
    let (mut node, _) = StandIn::welcomed(&hub.address(), &id, &key).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 3, ended(TurnOutcome::Completed)))).await;
    let next = node.until("the next turn", |f| turn_for(f, &tid)).await;
    node.applied(&next.id).await;
    assert_eq!(next.message.text, "Ask @Opus about the links");
    assert_eq!(next.message.mentions, vec![opus]);
    let context = next.message.context.clone().expect("the turn is told what was tagged");
    assert!(context.contains("Messages carried into this one tagged") && context.contains("start it with `thread.create`"), "{context}");
    assert!(!context.contains("may not"), "{context}");
}

/// A project is tagged from a thread outside projects and from another
/// project's worker. The record writes the project's own name on the tag;
/// the thread outside projects is told it may open a discussion with the
/// tagged project, the worker (refused `discussion.create`) is never told
/// to, and a paused project is said to be paused.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_is_told_the_projects_its_message_tags() {
    let scratch = Scratch::new("project-mentions");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let key = "the-key-this-node-was-given";
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    client.harness("a-harness");

    let (launch, _) = client.project_with("A launch", json!({ "harness": "a-harness" }));
    let (website, _) = client.project_with("Website", json!({ "harness": "a-harness" }));
    client.done("project.pause", json!({ "project": website, "reason": "Waiting on copy" }));
    let (vault, _) = client.project_with("Vault", json!({ "harness": "a-harness" }));
    let sealed = client.created("compartment.create", json!({ "name": "Sealed", "sealed": true }));
    client.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));

    // Outside projects: the record writes the project's own name.
    let home = client.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    let asks = "Ask @website about the launch page";
    client.done("thread.send", json!({ "thread": home, "text": asks, "mentions": [{ "kind": "project", "project": launch, "name": "whatever" }] }));
    // A sealed compartment's project, tagged from open work, reads as no project at all.
    let refused = client.cmd("thread.send", json!({ "thread": home, "text": "@Vault", "mentions": [{ "kind": "project", "project": vault }] })).unwrap_err();
    assert!(!refused.to_string().contains("Vault"), "{refused}");
    // A worker of the launch (not its Hive) tags the (paused) website.
    let writer = client.created("role.create", json!({ "scope": { "kind": "project", "project": launch }, "name": "Writer", "harness": "a-harness" }));
    let hive = client.created("thread.create", json!({ "title": "Plan the launch", "project": launch }));
    let worker = as_thread(&hub, &hive, 1_900_000_000_000).created("thread.create", json!({ "title": "Press kit", "project": launch, "role": writer }));
    client.done("thread.send", json!({ "thread": worker, "text": "Check with @Website", "mentions": [{ "kind": "project", "project": website }] }));
    // A project tagged while open, sealed before the message is delivered:
    // the turn is told nothing of it, and its tag never reaches the node.
    let (deal, _) = client.project_with("Quiet deal", json!({ "harness": "a-harness" }));
    let later = client.created("thread.create", json!({ "title": "Later errands", "harness": "a-harness" }));
    client.done("thread.send", json!({ "thread": later, "text": "Ask @Quiet deal", "mentions": [{ "kind": "project", "project": deal }] }));
    client.done("project.set_compartment", json!({ "project": deal, "compartment": sealed }));

    // A node that reads project tags, once every turn waits for one.
    waiting_for_a_node(&hub, &mut client, &[&home, &worker, &later]).await;
    let mut node = welcomed_reading_projects(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    let (home_id, worker_id, later_id) = (thread_id(&home), thread_id(&worker), thread_id(&later));
    let mut turns = std::collections::HashMap::new();
    node.until("the threads' turns", |f| {
        let turn = turn_for(f, &home_id).or_else(|| turn_for(f, &worker_id)).or_else(|| turn_for(f, &later_id))?;
        turns.insert(turn.thread.clone(), turn);
        (turns.len() == 3).then_some(())
    })
    .await;

    let turn = turns.remove(&later_id).expect("the later thread's turn");
    assert!(turn.message.mentions.is_empty(), "a project sealed since it was tagged goes to no node: {:?}", turn.message.mentions);
    let context = turn.message.context.clone().unwrap_or_default();
    assert!(!context.contains(&deal) && !context.contains("Quiet deal") && !context.contains("projects in this message"), "{context}");

    let turn = turns.remove(&home_id).expect("the home thread's turn");
    assert_eq!(turn.message.text, asks);
    assert_eq!(turn.message.mentions, vec![TurnMention::Project { project: launch.parse().unwrap(), name: "A launch".into() }]);
    let context = turn.message.context.clone().expect("the turn is told what was tagged");
    assert!(context.contains("The member tagged projects in this message. Coordinate directly"), "{context}");
    assert!(context.contains("`discussion_create`") && context.contains("`threads_index` passing `project`"), "{context}");
    assert!(context.contains(&format!("- @A launch (project {launch}).")), "{context}");

    let turn = turns.remove(&worker_id).expect("the worker's turn");
    assert_eq!(turn.message.mentions, vec![TurnMention::Project { project: website.parse().unwrap(), name: "Website".into() }]);
    let context = turn.message.context.clone().expect("the turn is told what was tagged");
    assert!(context.contains("The member tagged projects in this message. Inspect each tagged project"), "{context}");
    assert!(!context.contains("wiki_index"), "another project's wiki is never offered: {context}");
    assert!(!context.contains("discussion_create"), "a worker is never told to open a discussion: {context}");
    assert!(context.contains(&format!("- @Website (project {website}, currently paused).")), "{context}");
}

/// A node from before project tags would refuse a frame that holds one: it
/// is sent none, in a turn's message or a steer, and the turn is still told
/// of the project in the message's context.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_older_node_is_sent_no_project_tag_but_is_told_of_it() {
    let (_scratch, hub, mut client, node_id, key) = a_hub("project-mentions-older").await;
    let (website, _) = client.project_with("Website", json!({ "harness": "a-harness" }));
    let home = client.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    let tag = json!([{ "kind": "project", "project": website }]);
    client.done("thread.send", json!({ "thread": home, "text": "Ask @Website", "mentions": tag.clone() }));

    // A node that does not say `project_mentions`.
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    let tid = thread_id(&home);
    let create = node.until("the thread's making", |f| create_for(f, &tid)).await;
    node.applied(&create.id).await;
    let turn = node.until("its turn", |f| turn_for(f, &tid)).await;
    node.applied(&turn.id).await;
    assert!(turn.message.mentions.is_empty(), "{:?}", turn.message.mentions);
    let context = turn.message.context.clone().expect("the turn is told what was tagged");
    assert!(context.contains(&format!("- @Website (project {website}).")), "{context}");
    // The frame reads as one a node from before reads: no project kind in it.
    assert!(!serde_json::to_string(&turn).unwrap().contains(r#""kind":"project""#));

    // A steer into the running turn: the same.
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;
    client.done("thread.steer", json!({ "thread": home, "text": "And @Website's launch page", "mentions": tag }));
    let steer = node.until("the steer", |f| steer_for(f, &tid)).await;
    assert!(steer.message.mentions.is_empty(), "{:?}", steer.message.mentions);
    let context = steer.message.context.clone().expect("the steer is told what was tagged");
    assert!(context.contains(&format!("- @Website (project {website}).")), "{context}");
    assert!(!serde_json::to_string(&steer).unwrap().contains(r#""kind":"project""#));
}

/// A node of this build is sent a steer's project tag as it is.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_node_that_reads_project_tags_is_sent_a_steers() {
    let (_scratch, hub, mut client, node_id, key) = a_hub("project-mentions-steer").await;
    let (website, _) = client.project_with("Website", json!({ "harness": "a-harness" }));
    let home = client.created("thread.create", json!({ "title": "Errands", "harness": "a-harness" }));
    client.done("thread.send", json!({ "thread": home, "text": "Look around" }));
    waiting_for_a_node(&hub, &mut client, &[&home]).await;
    let mut node = welcomed_reading_projects(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    let tid = thread_id(&home);
    let create = node.until("the thread's making", |f| create_for(f, &tid)).await;
    node.applied(&create.id).await;
    let turn = node.until("its turn", |f| turn_for(f, &tid)).await;
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(&tid, 1, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, &tid, 1)).await;
    client.done("thread.steer", json!({ "thread": home, "text": "Ask @Website", "mentions": [{ "kind": "project", "project": website }] }));
    let steer = node.until("the steer", |f| steer_for(f, &tid)).await;
    assert_eq!(steer.message.mentions, vec![TurnMention::Project { project: website.parse().unwrap(), name: "Website".into() }]);
    assert!(steer.message.context.clone().unwrap_or_default().contains(&format!("- @Website (project {website}).")));
}
