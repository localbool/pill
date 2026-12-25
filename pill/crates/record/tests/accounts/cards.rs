//! Blanket approval for public `pill.link` card shares, as the record keeps
//! it (`card.set_public_links`): a project's on its settings, the
//! Assistant's on the workspace's assistant settings; the member's alone,
//! a thread's call asked of him, a View's refused, the same again a
//! skip.
//!
//! Run with `cargo test -p pill-record --test accounts cards::`.

use crate::common;

use common::*;
use pill_proto::*;
use pill_record::RecordStore;
use serde_json::json;

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn workspace(w: &World) -> Workspace {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().expect("the workspace row")
}

#[test]
fn the_member_turns_a_projects_and_the_assistants_blanket_approval_on_and_off() {
    let mut w = World::new();
    let project = w.project("Atlas");
    let row = |w: &World| w.store.find::<Project>(project.as_str()).unwrap().unwrap();
    assert!(!row(&w).settings.allow_public_pill_links, "off by default");
    assert!(!workspace(&w).assistant.allow_public_pill_links, "off by default");
    let done = w.ok(w.member(), command("card.set_public_links", json!({ "project": project, "allow": true })));
    assert_eq!(events_of(&done.events, EventKind::CardPublicLinksSet).len(), 1);
    assert!(row(&w).settings.allow_public_pill_links);
    assert!(!workspace(&w).assistant.allow_public_pill_links, "a project's is its own");
    // The same again: skipped, nothing written.
    let same = w.ok(w.member(), command("card.set_public_links", json!({ "project": project, "allow": true })));
    assert!(matches!(same.output, Output::Skipped { .. }), "{:?}", same.output);
    assert!(events_of(&same.events, EventKind::CardPublicLinksSet).is_empty());
    // No project: the member's own Assistant.
    w.ok(w.member(), command("card.set_public_links", json!({ "allow": true })));
    assert!(workspace(&w).assistant.allow_public_pill_links);
    w.ok(w.member(), command("card.set_public_links", json!({ "project": project, "allow": false })));
    assert!(!row(&w).settings.allow_public_pill_links);
    assert!(workspace(&w).assistant.allow_public_pill_links, "the Assistant's stays");
}

/// #62783 Minor 1: when the member set it is what tells an old *Always* from
/// one that still counts, so a scope's changes are never let go of, however
/// old and however much has happened to its row since; the rest is.
#[test]
fn what_the_member_set_is_never_let_go_of() {
    let mut w = World::new();
    let project = w.project("Atlas");
    for allow in [true, false] {
        w.ok(w.member(), command("card.set_public_links", json!({ "project": project, "allow": allow })));
        w.ok(w.member(), command("card.set_public_links", json!({ "allow": allow })));
    }
    for n in 0..100 {
        w.ok(w.member(), command("project.rename", json!({ "project": project, "name": format!("Atlas {n}") })));
    }
    w.pass(60 * DAY);
    let of = |w: &World, row: RowRef, kind: EventKind| w.store.events_of(&row, kind).unwrap();
    let atlas = || RowRef::new(RowKind::Project, project.as_str());
    let renamed = of(&w, atlas(), EventKind::ProjectRenamed).len();
    // The commands' results first, then the events they kept.
    for _ in 0..5 {
        w.store.prune(&pill_record::Retention::default(), w.now).unwrap();
    }
    assert!(of(&w, atlas(), EventKind::ProjectRenamed).len() < renamed, "the premise: its history is compacted");
    for row in [atlas(), RowRef::new(RowKind::Workspace, WORKSPACE_KEY)] {
        let set: Vec<_> = of(&w, row.clone(), EventKind::CardPublicLinksSet).into_iter().map(|set| set.detail["allow"].clone()).collect();
        assert_eq!(set, [json!(true), json!(false)], "{row:?}");
    }
}

#[test]
fn a_threads_call_is_asked_of_the_member_and_changes_nothing_till_he_says_yes() {
    let mut w = World::new();
    let project = w.project("Atlas");
    let thread = w.thread(Some(&project), "Worker");
    let applied = w.ok(World::agent(&thread), command("card.set_public_links", json!({ "project": project, "allow": true })));
    assert!(matches!(applied.output, Output::Raised { .. }), "{:?}", applied.output);
    assert!(!w.store.find::<Project>(project.as_str()).unwrap().unwrap().settings.allow_public_pill_links);
    let home = w.thread(None, "Home worker");
    let applied = w.ok(World::agent(&home), command("card.set_public_links", json!({ "allow": true })));
    assert!(matches!(applied.output, Output::Raised { .. }), "{:?}", applied.output);
    assert!(!workspace(&w).assistant.allow_public_pill_links);
}

#[test]
fn a_view_never_sets_it_and_a_missing_project_is_refused() {
    let mut w = World::new();
    let project = w.project("Atlas");
    let page = SidebarPageId::parse("spg_01JD0000000000000000000001").unwrap();
    let view = Actor::Page { page, member: w.owner.clone() };
    let _ = w.refused(view, command("card.set_public_links", json!({ "project": project, "allow": true })));
    assert!(!w.store.find::<Project>(project.as_str()).unwrap().unwrap().settings.allow_public_pill_links);
    let gone = ProjectId::parse("prj_01JD0000000000000000000099").unwrap();
    let _ = w.refused(w.member(), command("card.set_public_links", json!({ "project": gone, "allow": true })));
}
