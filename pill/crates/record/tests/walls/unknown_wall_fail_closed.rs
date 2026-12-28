//! `#14206 R1`: a thread whose parent is not in the record at all (or is
//! past `ROOT_DEPTH`) has a side sealed in no known compartment: `reaching_of`
//! reads its root as sealed outside every project (`Reaching::unknown_wall`).
//! `sealed_in` and `compartment()` say nothing of that side, so a check made
//! on them alone failed open. Each such check now fails closed:
//!
//! - a `secret` part asked with `scope: workspace` from such a thread, or on
//!   an ask whose thread row is gone from the record, is refused
//!   (`ask::ask_is_sealed`);
//! - a thread handed off from such a thread is removed with it, never left
//!   standing alone as open work (`run::detaching_unseals`);
//! - such a thread (and one whose lineage loops) writes down no way of
//!   working for the workspace (`rule::thread_may_write`, `root_of`);
//! - a setting the workspace's own work applies on the member's turn is
//!   asked, never applied as him (`setting::propose`).
//!
//! Parents are taken away with raw SQL, as no command ever does.
//!
//! Run with `cargo test -p pill-record --test walls unknown_wall_fail_closed::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use std::path::PathBuf;

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(serde_json::json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

/// A scratch folder, taken away (with everything in it) when dropped.
struct ScratchDir(PathBuf);

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A record kept in a file, so a test can take a row away with raw SQL.
/// Bind the guard first, so it is dropped after the world.
fn on_disk(name: &str) -> (ScratchDir, World, PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-unknown-wall-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let world = World::with(pill_record::SqliteStore::open(&path).unwrap());
    (ScratchDir(dir), world, path)
}

/// Takes a thread's row out of the record altogether (not `gone = 1`).
fn lose(path: &PathBuf, thread: &ThreadId) {
    let raw = rusqlite::Connection::open(path).unwrap();
    assert_eq!(raw.execute("DELETE FROM r_thread WHERE id = ?", [thread.as_str()]).unwrap(), 1, "{thread} taken away");
}

/// Changes a thread's row as a damaged record may hold it.
fn rewrite(w: &World, path: &PathBuf, thread: &ThreadId, change: impl FnOnce(&mut Thread)) {
    let mut row = row(w, thread).expect("the thread is there");
    change(&mut row);
    let raw = rusqlite::Connection::open(path).unwrap();
    let changed = raw.execute("UPDATE r_thread SET body = ?1 WHERE id = ?2", rusqlite::params![serde_json::to_string(&row).unwrap(), thread.as_str()]).unwrap();
    assert_eq!(changed, 1);
}

fn row(w: &World, thread: &ThreadId) -> Option<Thread> {
    w.store.find::<Thread>(thread.as_str()).unwrap()
}

/// The record's rows, for `reaching_of`.
struct Rows<'a>(&'a World);

impl ReachLookup for Rows<'_> {
    type Error = std::convert::Infallible;
    fn thread(&self, id: &ThreadId) -> Result<Option<Thread>, Self::Error> {
        Ok(self.0.store.find_any_thread(id.as_str()).unwrap())
    }
    fn project(&self, id: &ProjectId) -> Result<Option<Project>, Self::Error> {
        Ok(self.0.store.find(id.as_str()).unwrap())
    }
    fn compartment(&self, id: &CompartmentId) -> Result<Option<Compartment>, Self::Error> {
        Ok(self.0.store.find(id.as_str()).unwrap())
    }
}

fn reaching(w: &World, thread: &ThreadId) -> Reaching {
    let Ok(reaching) = reaching_of(&row(w, thread).expect("the thread is there"), &Rows(w));
    reaching
}

fn under(w: &mut World, by: Actor, parent: &ThreadId, parent_as: ParentAs, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as });
    made(&w.ok(by, Command::ThreadCreate(create)))
}

/// Asserts the premise: a side of its work is behind a wall no one can
/// see, which `sealed_in` and `compartment()` alone never told.
fn behind_an_unknown_wall(w: &World, thread: &ThreadId, who: &str) {
    let reaching = reaching(w, thread);
    assert!(reaching.unknown_wall() && reaching.sealed(), "{who}: {reaching:?}");
    assert!(sealed_in(&reaching).is_empty(), "{who}: the premise is a wall sealed_in misses");
    assert_eq!(reaching.compartment(), None, "{who}");
}

/// A Home thread, and two whose parents are taken away: one outside
/// projects, one in an open project.
struct Lost {
    home: ThreadId,
    lost: ThreadId,
    lost_open: ThreadId,
}

fn lost(w: &mut World, path: &PathBuf) -> Lost {
    let launch = w.project("Spring launch");
    let home = w.thread(None, "Errands");
    let doomed = w.thread(None, "Doomed");
    let lost = under(w, w.member(), &doomed, ParentAs::Helper, None, "Lost");
    let doomed_too = w.thread(Some(&launch), "Doomed too");
    let lost_open = under(w, w.member(), &doomed_too, ParentAs::Helper, Some(&launch), "Lost in the launch");
    lose(path, &doomed);
    lose(path, &doomed_too);
    behind_an_unknown_wall(w, &lost, "lost");
    behind_an_unknown_wall(w, &lost_open, "lost in an open project");
    assert!(!reaching(w, &home).sealed());
    Lost { home, lost, lost_open }
}

fn secret_part(scope: Option<&str>) -> serde_json::Value {
    let mut part = serde_json::json!({ "id": "token", "kind": "secret", "name": "GH_TOKEN", "what": "A GitHub token for the release job" });
    if let Some(scope) = scope {
        part["scope"] = serde_json::json!(scope);
    }
    part
}

fn raise_secret(thread: &ThreadId, scope: Option<&str>) -> Command {
    command(
        "ask.raise",
        serde_json::json!({
            "thread": thread,
            "title": "A GitHub token",
            "parts": [secret_part(scope)],
            "context": "The release job opens pull requests and no token is kept for it yet.",
        }),
    )
}

/// `ask::ask_is_sealed`: a thread behind a wall no one can see asks for no
/// secret kept for the whole workspace; nor may one be added to an ask
/// whose thread is gone from the record, whoever adds it.
#[test]
fn a_secret_is_never_the_workspaces_from_behind_an_unknown_wall() {
    let (_scratch, mut w, path) = on_disk("secret");
    let Lost { home, lost, lost_open } = lost(&mut w, &path);

    for (who, thread) in [("lost", &lost), ("lost in an open project", &lost_open)] {
        let refused = w.refused(World::agent(thread), raise_secret(thread, Some("workspace")));
        assert!(matches!(refused, Rejected::NotAllowed { .. }) && refused.to_string().contains("never `workspace`"), "{who}: {refused:?}");
    }
    // Open Home work still asks for the workspace's.
    w.ok(World::agent(&home), raise_secret(&home, Some("workspace")));

    // An ask whose thread row is gone from the record altogether.
    let asker = w.thread(None, "Release job");
    let ask: AskId = made(&w.ok(World::agent(&asker), raise_secret(&asker, None)));
    lose(&path, &asker);
    let mut added = secret_part(Some("workspace"));
    added["id"] = serde_json::json!("deploy");
    added["name"] = serde_json::json!("DEPLOY_TOKEN");
    let refused = w.refused(w.member(), command("ask.update", serde_json::json!({ "ask": ask, "reason": "One more key", "add_parts": [added] })));
    assert!(matches!(refused, Rejected::NotAllowed { .. }) && refused.to_string().contains("never `workspace`"), "{refused:?}");
}

/// `run::detaching_unseals`: a thread handed off from one behind a wall no
/// one can see goes with it, never left standing alone as open work, and
/// is said to go as work whose wall could not be told, never as sealed
/// work. One handed off from open Home work stays, as before.
///
/// The one lost runs on a machine the hub placed it on, as any thread that
/// calls does: else its missing parent's harness might run it in an Isolated VM
/// (`containment::helps_in_vm`), and it would start none.
#[test]
fn a_handoff_from_behind_an_unknown_wall_is_removed_not_detached() {
    let (_scratch, mut w, path) = on_disk("handoff");
    let Lost { home, lost, .. } = lost(&mut w, &path);
    let mac: NodeId = made(&w.ok(w.member(), Command::NodePair(NodePair { id: None, name: "MacBook Pro".into(), public_key: format!("sha256:{}", "01".repeat(32)) })));
    rewrite(&w, &path, &lost, |t| (t.node, t.turn_node) = (Some(mac.clone()), Some(mac)));
    let carry = under(&mut w, World::agent(&lost), &lost, ParentAs::Handoff, None, "Carry");
    let errand = under(&mut w, World::agent(&home), &home, ParentAs::Handoff, None, "Errand");
    behind_an_unknown_wall(&w, &carry, "carry");

    let removed = w.ok(w.member(), Command::ThreadRemove(OnThread { thread: lost.clone() }.into()));
    assert!(row(&w, &carry).is_none(), "a handoff from behind an unknown wall was left standing alone");
    let said = events_of(&removed.events, EventKind::ThreadRemoved);
    let why = said.iter().find(|e| e.row.id == carry.as_str()).and_then(|e| e.detail["why"].as_str());
    assert_eq!(why, Some("the thread it was handed off from was removed, and its wall could not be told"), "{said:?}");

    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: home }.into()));
    let kept = row(&w, &errand).expect("a handoff of open work stays");
    assert_eq!(kept.parent, None);
    assert!(!reaching(&w, &errand).sealed());
}

fn way_of_working(text: &str) -> Command {
    Command::RuleAdd(RuleAdd {
        id: None,
        scope: Scope::Workspace,
        role: None,
        text: text.into(),
        origin: None,
        kind: RuleKind::Way,
        private: false,
        answers: Vec::new(),
        replaces: Vec::new(),
    })
}

/// `rule::thread_may_write`: a thread whose root cannot be seen writes
/// down no way of working for the workspace: one whose parent is gone
/// (sealed in no compartment), and one whose lineage loops (`root_of` is
/// `None`, where it once took the last thread it walked to as the root).
#[test]
fn a_thread_whose_root_cannot_be_seen_writes_no_workspace_way() {
    let (_scratch, mut w, path) = on_disk("rule");
    let Lost { home, lost, .. } = lost(&mut w, &path);
    let refused = w.refused(World::agent(&lost), way_of_working("Batch the errands"));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");

    // A loop: `first`'s parent is `second`, whose parent is `first`.
    let first = w.thread(None, "First");
    let second = under(&mut w, World::agent(&first), &first, ParentAs::Helper, None, "Second");
    rewrite(&w, &path, &first, |t| t.parent = Some(ThreadParent { thread: second.clone(), parent_as: ParentAs::Helper }));
    assert!(!reaching(&w, &second).sealed(), "the premise: a loop reads as open work");
    let Ok(root) = root_of(&row(&w, &second).unwrap(), &Rows(&w));
    assert!(root.is_none(), "the premise: a loop has no root");
    let refused = w.refused(World::agent(&second), way_of_working("Batch the errands"));
    assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("root cannot be seen")), "{refused:?}");

    // Open Home work still writes one down.
    w.ok(World::agent(&home), way_of_working("Batch the errands"));
}

/// `setting::propose`: on the member's turn, a thread outside projects
/// applies a setting of the workspace's own work as him only when it is
/// wholly open; behind a wall no one can see, it is asked of him instead.
#[test]
fn a_workspace_setting_on_the_members_turn_is_asked_from_behind_an_unknown_wall() {
    let (_scratch, mut w, path) = on_disk("setting");
    let Lost { home, lost, .. } = lost(&mut w, &path);
    let member = w.member();
    let turn: TurnId = "trn_01JD0000000000000000000009".parse().unwrap();
    for thread in [&home, &lost] {
        rewrite(&w, &path, thread, |t| {
            t.state = ThreadState::Running;
            t.turn = Some(turn.clone());
            t.turn_by = Some(member.clone());
            // On his own word, as any turn on his message is: the wall alone
            // keeps it from the workspace's settings.
            t.directed_by = Some(DirectAuth::of(w.owner.clone(), thread));
        });
    }
    let timezone = |w: &World| w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().timezone;
    let set = |zone: &str| Command::WorkspaceSetTimezone(SetTimezone { timezone: zone.into() });

    // Behind the unknown wall: never applied as the member.
    let before = timezone(&w);
    if let Ok(applied) = w.send(World::agent(&lost), set("Asia/Tokyo")) {
        assert!(!matches!(applied.output, Output::Done), "{:?}", applied.output);
    }
    assert_eq!(timezone(&w), before, "a thread behind an unknown wall changed the workspace's time zone as the member");

    // Open Home work, on his turn: applied at once.
    w.ok(World::agent(&home), set("Europe/Paris"));
    assert_eq!(timezone(&w), "Europe/Paris");
}

/// Moves `thread` under `parent` in the rows themselves, as an older record
/// may hold it, past the depth no command starts a thread beyond.
fn relink(path: &PathBuf, thread: &ThreadId, parent: &ThreadId) {
    let raw = rusqlite::Connection::open(path).unwrap();
    let changed = raw.execute("UPDATE r_thread SET body = json_set(body, '$.parent.thread', ?1) WHERE id = ?2", [parent.as_str(), thread.as_str()]).unwrap();
    assert_eq!(changed, 1, "{thread} moved under {parent}");
}

/// `run::detaching_unseals` past `ROOT_DEPTH`: `reaching_of` cannot finish a
/// hand-off's lineage 65 deep, so its whole lineage is walked once on
/// removal. Under a sealed root it is that compartment's work: it goes
/// with the helper it came from, never left standing alone as open work.
/// Under an open root it is open work, and stands alone as before.
#[test]
fn a_handoff_past_root_depth_goes_under_a_sealed_root_and_stands_alone_under_an_open_one() {
    let (_scratch, mut w, path) = on_disk("deep");
    let vault = w.project("Vault");
    let sealed: CompartmentId = made(&w.ok(w.member(), command("compartment.create", serde_json::json!({ "name": "Sealed", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", serde_json::json!({ "project": vault, "compartment": sealed })));
    let member = w.member();
    for (label, project, behind_the_wall) in [("sealed", Some(&vault), true), ("open", None, false)] {
        let root = w.thread(project, &format!("The {label} root"));
        let mut last = root.clone();
        for depth in 1..=ROOT_DEPTH {
            last = under(&mut w, member.clone(), &last, ParentAs::Helper, None, &format!("{label} errand {depth}"));
        }
        // 65 deep, which no command starts: started under the root, then
        // moved under the helper 64 deep in the rows.
        let deep = under(&mut w, member.clone(), &root, ParentAs::Handoff, None, &format!("{label} hand-off"));
        relink(&path, &deep, &last);
        let deep_reach = reaching(&w, &deep);
        assert!(deep_reach.unknown_wall() && sealed_in(&deep_reach).is_empty(), "{label}: the premise: {deep_reach:?}");

        let removed = w.ok(member.clone(), Command::ThreadRemove(OnThread { thread: last.clone() }.into()));
        if behind_the_wall {
            assert!(row(&w, &deep).is_none(), "{label}: a sealed hand-off past ROOT_DEPTH was left standing alone");
            let said = events_of(&removed.events, EventKind::ThreadRemoved);
            let why = said.iter().find(|e| e.row.id == deep.as_str()).and_then(|e| e.detail["why"].as_str());
            assert_eq!(why, Some("the sealed work it was handed off from was removed"), "{label}: {said:?}");
        } else {
            let kept = row(&w, &deep).unwrap_or_else(|| panic!("{label}: an open hand-off past ROOT_DEPTH was removed"));
            assert_eq!(kept.parent, None, "{label}");
            assert!(!reaching(&w, &deep).sealed(), "{label}");
        }
    }
}
