//! Every harness accepts everything unless a member says otherwise in
//! System, and no thread is settled but by a member or an agent.
//!
//! Run with `cargo test -p pill-record --test threads approvals_and_settling::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

fn workspace(w: &World) -> Workspace {
    w.store.find(WORKSPACE_KEY).unwrap().unwrap()
}

fn state(w: &World, thread: &ThreadId) -> ThreadState {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().state
}

fn set(asks_first: AsksFirst) -> Command {
    Command::WorkspaceSetAsksFirst(SetAsksFirst { asks_first })
}

#[test]
fn nothing_is_asked_first_unless_system_says_so() {
    assert_eq!(AsksFirst::default(), AsksFirst::Nothing);
    assert_eq!(pill_proto::wire::AskBefore::default(), pill_proto::wire::AskBefore::Nothing);
    let mut w = World::new();
    // A new workspace accepts everything.
    assert_eq!(workspace(&w).asks_first, AsksFirst::Nothing);
    // A record from before the setting reads as nothing asked.
    let mut old = serde_json::to_value(workspace(&w)).unwrap();
    old.as_object_mut().unwrap().remove("asks_first");
    let read: Workspace = serde_json::from_value(old).unwrap();
    assert_eq!(read.asks_first, AsksFirst::Nothing);
    // So does a role from before, whose own setting was always written.
    let role = w.role("research", |_| {});
    let row: Role = w.store.find(role.as_str()).unwrap().unwrap();
    assert_eq!(row.asks_first, None, "a new role says nothing of its own");
    let mut older = serde_json::to_value(&row).unwrap();
    older.as_object_mut().unwrap().remove("asks_first");
    assert_eq!(serde_json::from_value::<Role>(older).unwrap().asks_first, None);

    // The member sets it in System; every role that does not say follows.
    let out = w.ok(w.member(), set(AsksFirst::Commands));
    assert_eq!(events_of(&out.events, EventKind::WorkspaceAsksFirstSet).len(), 1);
    assert_eq!(workspace(&w).asks_first, AsksFirst::Commands);
    let row: Role = w.store.find(role.as_str()).unwrap().unwrap();
    assert_eq!(row.effective_asks_first(workspace(&w).asks_first), AsksFirst::Commands);
    // A role's own setting comes before the workspace's.
    let careful = w.role("careful", |role| role.asks_first = Some(AsksFirst::Everything));
    let careful: Role = w.store.find(careful.as_str()).unwrap().unwrap();
    assert_eq!(careful.effective_asks_first(AsksFirst::Nothing), AsksFirst::Everything);
    w.ok(w.member(), set(AsksFirst::Nothing));
    assert_eq!(workspace(&w).asks_first, AsksFirst::Nothing);
}

#[test]
fn an_agent_changing_the_approvals_asks_the_member_first() {
    let mut w = World::new();
    let alone = w.thread(None, "Tidy up");
    // Even on a turn of his own: what every harness may do unasked is his.
    let out = w.ok(World::agent(&alone), set(AsksFirst::Everything));
    assert!(matches!(out.output, Output::Raised { .. }), "{:?}", out.output);
    assert_eq!(workspace(&w).asks_first, AsksFirst::Nothing);
    // The hub never changes it.
    w.refused(Actor::Hub, set(AsksFirst::Everything));
    assert_eq!(workspace(&w).asks_first, AsksFirst::Nothing);
}

#[test]
fn only_a_member_or_an_agent_settles_a_thread() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.thread(Some(&launch), "Launch plans");
    let helper = w.thread(None, "A helper that never ran");
    let mine = w.thread(None, "Weekend plans");
    let on = |thread: &ThreadId| OnThread { thread: thread.clone() };

    // The hub never settles one, whatever ended: a failed helper included.
    for thread in [&talk, &helper] {
        let refused = w.refused(Actor::Hub, Command::ThreadArchive(on(thread)));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
        assert!(refused.to_string().contains("settled manually"), "{refused}");
        assert_ne!(state(&w, thread), ThreadState::Archived);
    }

    // An agent settles a thread through its tool.
    let by_agent = w.ok(World::agent(&talk), Command::ThreadArchive(on(&talk)));
    assert_eq!(events_of(&by_agent.events, EventKind::ThreadArchived).len(), 1);
    assert_eq!(state(&w, &talk), ThreadState::Archived);
    // A member settles one at once.
    w.ok(w.member(), Command::ThreadArchive(on(&mine)));
    assert_eq!(state(&w, &mine), ThreadState::Archived);
}

/// A role from before a role's approvals were optional, as `record.db` keeps
/// it: `"asks_first": "escalated"` always written, never a member's choice.
/// The hub's start clears it once; one a member sets since stays.
#[test]
fn old_roles_follow_system_once_and_a_members_choice_stays() {
    let dir = std::env::temp_dir().join(format!("pill-legacy-asks-first-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    // A new workspace has nothing to clear.
    assert!(workspace(&w).roles_asks_first_settled);
    let hive = w.role("hive", |_| {});
    let workhorse = w.role("workhorse", |_| {});
    let careful = w.role("careful", |role| role.asks_first = Some(AsksFirst::Commands));

    // As an upgraded record has them: each role's setting written as the
    // old default, and the workspace without the mark.
    let raw = rusqlite::Connection::open(&path).unwrap();
    for role in [&hive, &workhorse] {
        raw.execute("UPDATE r_role SET body = json_set(body, '$.asks_first', 'escalated') WHERE id = ?", [role.as_str()]).unwrap();
    }
    raw.execute("UPDATE r_workspace SET body = json_remove(body, '$.roles_asks_first_settled')", []).unwrap();
    drop(raw);
    let role = |w: &World, id: &RoleId| w.store.find::<Role>(id.as_str()).unwrap().unwrap();
    assert_eq!(role(&w, &hive).asks_first, Some(AsksFirst::Escalated));
    assert!(!workspace(&w).roles_asks_first_settled);
    // Escalated wins over "Accept everything" until cleared.
    assert_eq!(role(&w, &hive).effective_asks_first(workspace(&w).asks_first), AsksFirst::Escalated);

    let migrate = |id: &str| Envelope::new(id, Actor::Hub, Command::HubLegacyAsksFirst(NoArgs {}));
    // Never a member's or an agent's to send.
    let thread = w.thread(None, "Tidy up");
    for actor in [w.member(), World::agent(&thread)] {
        assert!(w.store.apply(&Envelope::new(format!("not-hub-{actor:?}"), actor, Command::HubLegacyAsksFirst(NoArgs {})), w.now).is_err());
    }
    let out = w.store.apply(&migrate("migrate-legacy-asks-first-v1"), w.now).unwrap();
    assert!(matches!(out.output, Output::Done), "{:?}", out.output);
    assert_eq!(events_of(&out.events, EventKind::RoleUpdated).len(), 2);
    for id in [&hive, &workhorse] {
        assert_eq!(role(&w, id).asks_first, None);
        assert_eq!(role(&w, id).effective_asks_first(workspace(&w).asks_first), AsksFirst::Nothing);
    }
    // A role's own other setting is left as it is.
    assert_eq!(role(&w, &careful).asks_first, Some(AsksFirst::Commands));
    assert!(workspace(&w).roles_asks_first_settled);

    // The member sets one to escalated on purpose.
    let update: RoleUpdate = serde_json::from_value(serde_json::json!({ "role": hive, "asks_first": "escalated" })).unwrap();
    w.ok(w.member(), Command::RoleUpdate(update));
    assert_eq!(role(&w, &hive).asks_first, Some(AsksFirst::Escalated));
    // The next starts: the same id replays, and a new one (the command log
    // forgot the first) is skipped by the record's own mark. It stays.
    let again = w.store.apply(&migrate("migrate-legacy-asks-first-v1"), w.now).unwrap();
    assert!(again.replayed);
    let later = w.store.apply(&migrate("migrate-legacy-asks-first-v1-after-retention"), w.now).unwrap();
    assert!(matches!(later.output, Output::Skipped { .. }), "{:?}", later.output);
    assert_eq!(role(&w, &hive).asks_first, Some(AsksFirst::Escalated));
    // And across a reopen of the file.
    let now = w.now;
    drop(w);
    let mut store = pill_record::SqliteStore::open(&path).unwrap();
    let reopened = store.apply(&migrate("migrate-legacy-asks-first-v1-reopened"), now).unwrap();
    assert!(matches!(reopened.output, Output::Skipped { .. }), "{:?}", reopened.output);
    assert_eq!(store.find::<Role>(hive.as_str()).unwrap().unwrap().asks_first, Some(AsksFirst::Escalated));
    let _ = std::fs::remove_dir_all(&dir);
}
