//! TP-4 (`architecture/mcp-tool-parity`, Wave 4, `hive_full_lazy`): a
//! project's Hive is offered every workspace, integration, skill, node,
//! harness and settings tool lazily, so the record's own member gates are
//! what hold it. Under the direct-instruction authority (Option B,
//! `ask_01MA4QX3W55PDZ4B34M7AQCB4F`): a use of a rule marked wrong and the
//! workspace's settings are always asked of the member on a turn that
//! carries no word of his (idle, another agent's message, an outside
//! reply), and applied at once as him on his own direct word from open
//! work; the hard floor (`hard_floor_always_asked`) is asked even then,
//! and a sealed project's Hive never applies a workspace setting itself.
//!
//! Run with `cargo test -p pill-record --test hive tp4_hive_parity::`.


use super::common::*;
use pill_proto::command::*;
use pill_proto::*;

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(serde_json::json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

fn asked(applied: &Applied) -> bool {
    matches!(applied.output, Output::Raised { .. })
}

/// A place the work of a sealed `project` may run at, inside its wall.
fn vault_place(w: &mut World, project: &ProjectId) {
    let member = w.member();
    w.ok(
        member,
        Command::PlaceAdd(PlaceAdd {
            region: None,
            reach: Some(Reach { projects: ProjectReach::Only { projects: vec![project.clone()] }, ..Reach::nowhere() }),
            kind: PlaceKind::Node,
            id: None,
            keeps_idle: None,
            updates: None,
            provider: String::new(),
            name: "Vault machine".into(),
            location: Where::Here,
            at_once: 4,
            when_full: WhenFull::Queue,
        }),
    );
}

/// The member's own message, taken by a turn of `thread`: his direct word.
fn his_turn(w: &mut World, thread: &ThreadId, text: &str) {
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None }));
    if row(w, thread).state != ThreadState::Running {
        w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: true, move_up_only_if_queued: false })).unwrap();
    }
    let now = row(w, thread);
    assert_eq!(now.state, ThreadState::Running);
    assert!(matches!(now.turn_by, Some(Actor::Member { .. })), "the member's turn: {:?}", now.turn_by);
    assert!(now.directed_by.is_some(), "his word: {now:?}");
}

/// A turn of `thread` another agent's message started: no word of his.
fn agents_turn(w: &mut World, thread: &ThreadId, by: &ThreadId) {
    w.ok(World::agent(by), Command::ThreadSend(ThreadText { thread: thread.clone(), text: "Can you change that?".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    let now = row(w, thread);
    assert_eq!(now.state, ThreadState::Running);
    assert_eq!(now.directed_by, None, "no word of the member's");
}

/// A rule of `project`'s with one use logged (its use 1), as the judge logs
/// one when it lets a thread's action go ahead on it.
fn project_rule(w: &mut World, project: &ProjectId) -> RuleId {
    let origin = Origin { member: w.owner.clone(), words: "Ask first".into(), at: w.now, said_in: None, thread: None };
    let rule: RuleId = made(&w.ok(
        w.member(),
        Command::RuleAdd(RuleAdd { id: None, scope: Scope::Project { project: project.clone() }, role: None, text: "Ask first".into(), origin: Some(origin), kind: RuleKind::Way, private: false, answers: Vec::new(), replaces: Vec::new() }),
    ));
    w.hub(Command::RuleUsed(RuleUsed { rule: rule.clone(), thread: None, item: None, thing: None, reason: None })).unwrap();
    assert_eq!(w.store.all::<RuleUse>().unwrap().len(), 1, "one use logged");
    rule
}

fn marked_wrong(w: &World) -> bool {
    w.store.all::<RuleUse>().unwrap().iter().any(|entry| entry.wrong)
}

fn paired(w: &mut World, key: &str) -> NodeId {
    made(&w.ok(w.member(), command("node.pair", serde_json::json!({ "name": "Office", "public_key": format!("sha256:{}", key.repeat(32)) }))))
}

fn plugin() -> Command {
    command(
        "plugin.install",
        serde_json::json!({ "id": "dev.example.chat", "name": "Chat", "version": "1.0.0", "manifest_hash": "sha256:ab", "source": { "kind": "git", "url": "https://example.com/chat.git" }, "package": "/plugins/chat" }),
    )
}

fn paused(w: &World) -> bool {
    w.store.all::<Workspace>().unwrap()[0].hub_state == HubState::Paused
}

/// The workspace settings a Hive's lazy tools reach, each named for its
/// row: the hub paused, a node's access removed, a plugin installed, and
/// a use of its own project's rule marked wrong.
fn workspace_settings(rule: &RuleId, node: &NodeId) -> Vec<Command> {
    vec![
        command("rule.mark", serde_json::json!({ "rule": rule, "use": 1, "wrong": true })),
        command("workspace.pause_hub", serde_json::json!({})),
        command("node.revoke", serde_json::json!({ "node": node })),
        plugin(),
    ]
}

struct Open {
    w: World,
    hive: ThreadId,
    worker: ThreadId,
    rule: RuleId,
    node: NodeId,
}

fn open_project() -> Open {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let hive = w.hive(&project);
    let worker = w.thread(Some(&project), "Print run");
    let rule = project_rule(&mut w, &project);
    let node = paired(&mut w, "7c");
    Open { w, hive, worker, rule, node }
}

/// Each workspace setting the Hive sends now is asked of the member, never
/// applied; nothing changes.
fn every_one_asked(open: &mut Open, when: &str) {
    let uses = open.w.store.all::<RuleUse>().unwrap();
    for setting in workspace_settings(&open.rule, &open.node) {
        let sent = open.w.ok(World::agent(&open.hive), setting.clone());
        assert!(asked(&sent), "{when} `{}`: {:?}", setting.name(), sent.output);
        assert!(events_of(&sent.events, EventKind::SettingChanged).is_empty(), "{when} {}", setting.name());
    }
    assert_eq!(open.w.store.all::<RuleUse>().unwrap(), uses, "nothing marked");
    assert!(!marked_wrong(&open.w));
    assert!(!open.w.store.find::<Node>(open.node.as_str()).unwrap().unwrap().revoked, "not revoked");
    assert!(!paused(&open.w), "not paused");
    assert!(open.w.store.all::<Plugin>().unwrap().is_empty(), "nothing installed");
}

/// Idle (no turn runs), or on a turn another agent's message started: a
/// use of its own project's rule marked wrong, the hub paused, a node's
/// access removed and a plugin installed are each asked of the member.
#[test]
fn an_uninstructed_hive_only_asks_to_mark_a_rule_or_change_the_workspace() {
    let mut idle = open_project();
    assert_ne!(row(&idle.w, &idle.hive).state, ThreadState::Running);
    every_one_asked(&mut idle, "idle");
    let mut told = open_project();
    let (hive, worker) = (told.hive.clone(), told.worker.clone());
    agents_turn(&mut told.w, &hive, &worker);
    every_one_asked(&mut told, "on another agent's turn");
}

/// On the member's own direct word, an open project's Hive applies its
/// own project's rule marked wrong and the workspace's settings that are
/// not of the hard floor at once as him, each with its line; the hard
/// floor is asked even then.
#[test]
fn an_open_hive_on_the_members_direct_word_applies_them_but_the_hard_floor() {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let hive = w.hive(&project);
    let rule = project_rule(&mut w, &project);
    let node = paired(&mut w, "7c");
    his_turn(&mut w, &hive, "That rule was wrong there; pause the hub and revoke the office machine, no need to ask");
    for setting in [
        command("rule.mark", serde_json::json!({ "rule": rule, "use": 1, "wrong": true })),
        command("workspace.pause_hub", serde_json::json!({})),
        command("node.revoke", serde_json::json!({ "node": node })),
    ] {
        assert!(!hard_floor_always_asked(&setting), "{}", setting.name());
        let sent = w.ok(World::agent(&hive), setting.clone());
        assert!(!asked(&sent), "`{}` on his word: {:?}", setting.name(), sent.output);
        let lines = events_of(&sent.events, EventKind::SettingChanged);
        assert_eq!(lines.len(), 1, "{}", setting.name());
        assert_eq!(lines[0].detail["directed"], true, "{}", setting.name());
        assert_eq!(lines[0].detail["thread"], hive.to_string());
    }
    assert!(marked_wrong(&w), "marked wrong as him");
    assert!(w.store.find::<Node>(node.as_str()).unwrap().unwrap().revoked, "revoked");
    assert!(paused(&w), "paused");
    // The hard floor: a join token, a pairing link, a node's raw key.
    for floor in [
        command("node.join_token", serde_json::json!({ "name": "Office" })),
        command("device.pair_link", serde_json::json!({ "name": "A tablet" })),
        command("node.pair", serde_json::json!({ "name": "Another", "public_key": format!("sha256:{}", "8e".repeat(32)) })),
    ] {
        assert!(hard_floor_always_asked(&floor), "{}", floor.name());
        let sent = w.ok(World::agent(&hive), floor.clone());
        assert!(asked(&sent), "`{}` on his word was not asked: {:?}", floor.name(), sent.output);
    }
    assert_eq!(w.store.all::<Node>().unwrap().len(), 1, "no node paired");
}

/// A sealed project's Hive, on the member's own direct word, never
/// applies a workspace setting itself: asked (fail closed), nothing done.
#[test]
fn a_sealed_hive_never_applies_a_workspace_setting_even_on_his_word() {
    let mut w = World::new();
    let client = w.project("Client A");
    let sealed: CompartmentId = made(&w.ok(w.member(), command("compartment.create", serde_json::json!({ "name": "A", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", serde_json::json!({ "project": client, "compartment": sealed })));
    vault_place(&mut w, &client);
    let hive = w.hive(&client);
    let node = paired(&mut w, "7c");
    his_turn(&mut w, &hive, "Pause the hub and revoke the office machine, no need to ask");
    for setting in [command("workspace.pause_hub", serde_json::json!({})), command("node.revoke", serde_json::json!({ "node": node })), plugin()] {
        // Asked, or refused as nothing across its wall: never applied.
        if let Ok(applied) = w.send(World::agent(&hive), setting.clone()) {
            assert!(asked(&applied), "a sealed Hive applied `{}`: {:?}", setting.name(), applied.output);
            assert!(events_of(&applied.events, EventKind::SettingChanged).is_empty(), "{}", setting.name());
        }
    }
    assert!(!w.store.find::<Node>(node.as_str()).unwrap().unwrap().revoked, "not revoked");
    assert!(!paused(&w), "not paused");
}

/// A Home thread and a project's worker on a turn another agent started
/// ask too: the rule marked wrong is never applied without his word.
#[test]
fn no_other_thread_marks_a_rule_wrong_without_his_word_either() {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let rule = project_rule(&mut w, &project);
    let worker = w.thread(Some(&project), "Print run");
    let home = w.thread(None, "Setting up");
    let other = w.thread(Some(&project), "Someone else");
    for thread in [&worker, &home] {
        agents_turn(&mut w, thread, &other);
        let sent = w.ok(World::agent(thread), command("rule.mark", serde_json::json!({ "rule": rule, "use": 1, "wrong": true })));
        assert!(asked(&sent), "{thread}: {:?}", sent.output);
    }
}
