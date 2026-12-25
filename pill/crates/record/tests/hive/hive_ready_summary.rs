//! What the schedule's check-in tells Hive is ready, in its digest (Hive
//! Check-In v2): up to 24 ready, unclaimed items by name in rank order (the
//! rest counted), and the room in each of the project's roles, counted as
//! `at_once` counts it (running and waiting for room). The digest comes
//! before the standing line; with nothing ready its ready section says
//! none. (A check-in an event opened hears the ready summary instead:
//! `tests/check_in/hive_check_in.rs`.)
//!
//! Run with `cargo test -p pill-record --test hive hive_ready_summary::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CHECK_IN, CHECK_IN_LINE, DIGEST_HEAD, TOLD};

/// The digest's section of ready items.
const READY: &str = "Ready, unclaimed, placeable first, roles with room in turn";

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// The newest check-in of a project that is not archived.
fn check_in_thread(w: &World, project: &ProjectId) -> Option<Thread> {
    let mut all: Vec<Thread> = w
        .store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| {
            t.project.as_ref() == Some(project)
                && matches!(&t.origin, ThreadOrigin::Hub { why, .. } if why == CHECK_IN)
                && t.state != ThreadState::Archived
        })
        .collect();
    all.sort_by_key(|t| t.created_rev);
    all.pop()
}

/// The lines the hub told a thread that no turn has taken yet.
fn told_lines(thread: &Thread) -> Vec<String> {
    thread
        .queued
        .iter()
        .filter(|m| m.id.starts_with(TOLD) && matches!(m.by, Actor::Hub))
        .flat_map(|m| {
            // A digest's sections, indented, stay with its first line.
            let mut lines: Vec<String> = Vec::new();
            for line in m.text.lines() {
                match (line.strip_prefix("- "), lines.last_mut()) {
                    (Some(told), _) => lines.push(told.to_owned()),
                    (None, Some(last)) if line.starts_with("  ") => {
                        last.push('\n');
                        last.push_str(line);
                    }
                    _ => {}
                }
            }
            lines
        })
        .collect()
}

/// Every message waiting in the project's threads taken, as a turn would.
fn drain(w: &mut World, project: &ProjectId) {
    let threads: Vec<Thread> = w
        .store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .filter(|t| t.project.as_ref() == Some(project))
        .collect();
    for thread in threads {
        for message in &thread.queued {
            w.ok(
                w.member(),
                Command::ThreadQueuedCancel(QueuedOne { thread: thread.id.clone(), message: message.id.clone() }),
            );
        }
    }
}

fn held_for(outcome: &OutcomeId, title: &str, role: &RoleId) -> ItemFile {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: Some(role.clone()) });
    // Hive places it: these tests are of Hive's dispatch, which hub-direct
    // dispatch (HM-3, `tests/hive/auto_dispatch.rs`) leaves to opted-out items.
    file.auto_dispatch = Some(false);
    file
}

fn any_role(outcome: &OutcomeId, title: &str) -> ItemFile {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: None });
    file
}

fn set_at_once(role: &RoleId, at_once: Option<u32>) -> Command {
    Command::RoleUpdate(RoleUpdate {
        role: role.clone(),
        name: None,
        model: None,
        harness: None,
        effort: None,
        fallbacks: None,
        picks_up: None,
        may_decide: None,
        may_use: None,
        drafts_outward: None,
        asks_first: None,
        at_once,
        compact: None,
        text: None,
        stuck_if_silent: None,
        clear: if at_once.is_none() { vec![RoleField::AtOnce] } else { Vec::new() },
        auto_dispatch: None,
        reads_only: None,
        target: None,
        context_window: None,
        auto_compact_cold_over: None,
        auto_rotate_over: None,
        prompt_cache_ttl: None,
        speed: None,
        source: None,
    })
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })
}

/// A role of the project's own, as the member makes it.
fn project_role(w: &mut World, project: &ProjectId, name: &str, at_once: Option<u32>) -> RoleId {
    let scope = Scope::Project { project: project.clone() };
    w.role(name, |r| {
        r.scope = scope;
        r.at_once = at_once;
    })
}

/// A project's threads run only at this place.
fn only_at(w: &mut World, project: &ProjectId, place: &PlaceId) {
    w.ok(
        w.member(),
        Command::ProjectSetPlaces(ProjectSetPlaces {
            project: project.clone(),
            threads: Some(vec![PlaceSwitch { place: place.clone(), on: true }]),
            jobs: None,
            job_box: None,
        }),
    );
}

/// The schedule's next check-in comes due (nothing waiting in the project
/// first, so none is under way), and what it is told.
fn scheduled_check_in(w: &mut World, project: &ProjectId) -> Vec<String> {
    w.pass(10 * MINUTE);
    let events = w.tick();
    let beat: Vec<&Event> = events_of(&events, EventKind::ProjectHiveCheckedIn)
        .into_iter()
        .filter(|e| e.row.id == project.as_str())
        .collect();
    assert_eq!(beat.len(), 1, "{events:?}");
    assert_eq!(beat[0].detail["opened"], true, "{:?}", beat[0].detail);
    told_lines(&check_in_thread(w, project).expect("a check-in is opened"))
}

/// The digest, the first of the lines, and its standing line after it.
fn digest_of(lines: &[String]) -> String {
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert!(lines[0].starts_with(DIGEST_HEAD), "{lines:?}");
    assert_eq!(lines[1], CHECK_IN_LINE);
    lines[0].clone()
}

/// One section of a digest, its label taken off.
fn section(digest: &str, label: &str) -> String {
    digest.lines().find_map(|l| l.strip_prefix(&format!("  {label}: "))).unwrap_or_else(|| panic!("no {label}: {digest}")).to_owned()
}

/// The ready items a scheduled check-in is told of.
fn summary_of(lines: &[String]) -> String {
    section(&digest_of(lines), READY)
}

/// The room in each role a scheduled check-in is told of.
fn roles_of(lines: &[String]) -> String {
    section(&digest_of(lines), "Roles")
}

/// `title `id` (outcome #1; role; tag)` for each item, as the digest names them.
fn named(w: &World, items: &[ItemId], role: &str) -> String {
    items.iter().map(|id| format!("{} `{id}` (outcome #1; {role}; held_for_hive)", w.item(id).title)).collect::<Vec<_>>().join("; ")
}

/// Items filed by Hive (so nothing is woken for them), each ranked before
/// the one filed before it: rank order is the reverse of filing order.
fn file_reversed(w: &mut World, hive: &ThreadId, outcome: &OutcomeId, role: &RoleId, n: usize) -> Vec<ItemId> {
    let mut rank = Rank::first();
    let mut filed = Vec::new();
    for i in 0..n {
        let mut file = held_for(outcome, &format!("Task {i:02}"), role);
        rank = Rank::before(&rank);
        file.rank = Some(rank.clone());
        filed.push(w.file(World::agent(hive), file).0);
    }
    // In rank order, then id: as the hub sorts them.
    let mut ranked = filed.clone();
    ranked.sort_by(|a, b| w.item(a).rank.cmp(&w.item(b).rank).then_with(|| a.cmp(b)));
    let mut reversed = filed;
    reversed.reverse();
    assert_eq!(ranked, reversed, "ranked before the one filed before");
    ranked
}

/// Ten ready: every one is named, in rank order, none counted.
#[test]
fn ten_ready_items_are_all_named_in_rank_order() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.ok(w.member(), set_at_once(&workhorse, None));
    let hive = w.hive(&launch);
    let items = file_reversed(&mut w, &hive, &outcome, &workhorse, 10);
    drain(&mut w, &launch);

    let lines = scheduled_check_in(&mut w, &launch);
    let summary = summary_of(&lines);
    assert_eq!(summary, named(&w, &items, "workhorse"));
    assert!(!summary.contains("more"), "{summary}");
    assert_eq!(roles_of(&lines), "workhorse 0/unlimited, 10 ready (10 actionable). Free slots: 0");
}

/// More than 24 ready: the first 24 by rank are named, the rest counted.
#[test]
fn past_twenty_four_ready_items_the_rest_are_counted() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.ok(w.member(), set_at_once(&workhorse, None));
    let hive = w.hive(&launch);
    let items = file_reversed(&mut w, &hive, &outcome, &workhorse, 27);
    drain(&mut w, &launch);

    let summary = summary_of(&scheduled_check_in(&mut w, &launch));
    assert_eq!(summary, format!("{}; +3 more", named(&w, &items[..24], "workhorse")));
    for left in &items[24..] {
        assert!(!summary.contains(&left.to_string()), "{left} is counted, not named: {summary}");
    }
}

/// The free room in each role is its `at_once` less its threads running
/// and waiting for room; a role with no `at_once` is unlimited; each role
/// is said once, by name, whatever the number of items held for it.
#[test]
fn free_capacity_counts_running_and_waiting_threads_once_per_role() {
    let mut w = World::new();
    let office = w.place("The office machine", 3);
    let launch = w.project("Spring launch");
    only_at(&mut w, &launch, &office);
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.ok(w.member(), set_at_once(&workhorse, Some(5)));
    let reviewer = project_role(&mut w, &launch, "reviewer", Some(3));
    let scribe = project_role(&mut w, &launch, "scribe", None);
    let hive = w.hive(&launch);

    // Two workhorses and a reviewer run and fill the place; a third
    // workhorse waits for room at it.
    let running = [
        w.thread_in(&launch, &workhorse, "Write the copy"),
        w.thread_in(&launch, &workhorse, "Lay out the pages"),
        w.thread_in(&launch, &reviewer, "Read the copy"),
    ];
    let waiting = w.thread_in(&launch, &workhorse, "Pick the photos");
    for title in ["Draft the release notes", "Shoot the photos", "Book the venue"] {
        w.file(World::agent(&hive), held_for(&outcome, title, &workhorse));
    }
    for title in ["Check the facts", "Check the names"] {
        w.file(World::agent(&hive), held_for(&outcome, title, &reviewer));
    }
    w.file(World::agent(&hive), held_for(&outcome, "Take the minutes", &scribe));
    drain(&mut w, &launch);
    for thread in &running {
        assert_eq!(w.hub(wants(thread)).unwrap().output, Output::Started);
    }
    let queued = w.hub(wants(&waiting)).unwrap();
    assert!(matches!(queued.output, Output::Queued { .. }), "{:?}", queued.output);
    assert_eq!(thread_row(&w, &waiting).state, ThreadState::Queued);

    let room = roles_of(&scheduled_check_in(&mut w, &launch));
    assert_eq!(room, "reviewer 1/3 (2 free), 2 ready (2 actionable); scribe 0/unlimited, 1 ready (1 actionable); workhorse 3/5 (2 free), 3 ready (3 actionable). Free slots: 4");
    for role in ["workhorse", "reviewer", "scribe"] {
        assert_eq!(room.matches(role).count(), 1, "{role} said once: {room}");
    }
    assert!(!room.contains("hive"), "Hive's own room is never said: {room}");
}

/// Items held for any role are named so; every role of the project that
/// takes handovers is said with its room, full or not, Hive aside.
#[test]
fn items_for_any_role_name_the_project_roles_with_room() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.ok(w.member(), set_at_once(&workhorse, Some(1)));
    let hive = w.hive(&launch);
    let busy = w.thread_in(&launch, &workhorse, "Write the copy");
    let (anyone, _) = w.file(World::agent(&hive), any_role(&outcome, "Tidy the notes"));
    drain(&mut w, &launch);
    assert_eq!(w.hub(wants(&busy)).unwrap().output, Output::Started);

    // The workhorse is full and Hive is left out.
    let lines = scheduled_check_in(&mut w, &launch);
    assert_eq!(summary_of(&lines), format!("Tidy the notes `{anyone}` (outcome #1; any role; held_for_hive)"));
    assert_eq!(roles_of(&lines), "workhorse 1/1 (0 free), 0 ready. Free slots: 0");

    // A role with room comes: it is said.
    project_role(&mut w, &launch, "reviewer", None);
    drain(&mut w, &launch);
    let lines = scheduled_check_in(&mut w, &launch);
    assert_eq!(summary_of(&lines), format!("Tidy the notes `{anyone}` (outcome #1; any role; held_for_hive)"));
    assert_eq!(roles_of(&lines), "reviewer 0/unlimited, 0 ready; workhorse 1/1 (0 free), 0 ready. Free slots: 0");
}

/// The schedule's check-in hears what is ready in its digest, before its
/// standing line; with nothing ready (the work claimed and running), the
/// digest's ready section says none.
#[test]
fn a_scheduled_check_in_hears_what_is_ready() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.ok(w.member(), set_at_once(&workhorse, Some(4)));
    let hive = w.hive(&launch);
    let (notes, _) = w.file(World::agent(&hive), held_for(&outcome, "Draft the release notes", &workhorse));
    drain(&mut w, &launch);

    let lines = scheduled_check_in(&mut w, &launch);
    assert_eq!(summary_of(&lines), format!("Draft the release notes `{notes}` (outcome #1; workhorse; held_for_hive)"));
    assert_eq!(roles_of(&lines), "workhorse 0/4 (4 free), 1 ready (1 actionable). Free slots: 4");
    let thread = check_in_thread(&w, &launch).unwrap();
    assert_eq!(thread.queued.len(), 1, "one message, one turn");

    // Claimed and running: still open work, nothing ready.
    let worker = w.thread_in(&launch, &workhorse, "Worker");
    w.claim(&worker, &notes, HOUR).unwrap();
    drain(&mut w, &launch);
    assert_eq!(w.hub(wants(&worker)).unwrap().output, Output::Started);
    let lines = scheduled_check_in(&mut w, &launch);
    assert_eq!(summary_of(&lines), "none");
    assert_eq!(roles_of(&lines), "workhorse 1/4 (3 free), 0 ready. Free slots: 3");
}

/// The digest says the note an item Hive must place was handed on with,
/// `auto_dispatch` on or off: one left to Hive, one gated and one handed on
/// for any role (`role: null`, which leaves `auto_dispatch` on) are each
/// `held_for_hive` and say theirs.
#[test]
fn the_digest_says_the_hold_note_of_what_hive_must_place() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.ok(w.member(), set_at_once(&workhorse, Some(4)));
    let hive = w.hive(&launch);
    let hold = |item: &ItemId, role: Option<&RoleId>, note: &str, auto_dispatch: Option<bool>| {
        Command::ItemHold(ItemHold {
            retention_sources: Default::default(),
            item: item.clone(),
            holder: Holder::Agent { role: role.cloned() },
            note: Some(note.into()),
            epoch: None,
            auto_dispatch,
            target: None,
            clear_target: false,
            handoff: None,
            handoff_post: None,
        })
    };
    let (notes, _) = w.file(World::agent(&hive), held_for(&outcome, "Draft the release notes", &workhorse));
    w.ok(w.member(), hold(&notes, Some(&workhorse), "Copy waits on legal", Some(false)));
    let mut gated = held_for(&outcome, "Book the venue", &workhorse);
    gated.gate = vec!["outside".into()];
    let (venue, _) = w.file(World::agent(&hive), gated);
    w.ok(w.member(), hold(&venue, Some(&workhorse), "Venue wants a deposit first", Some(true)));
    let mut anyone = any_role(&outcome, "Hire the caterer");
    anyone.auto_dispatch = Some(true);
    let (caterer, _) = w.file(World::agent(&hive), anyone);
    w.ok(w.member(), hold(&caterer, None, "reviewer already on Step 5", None));
    for item in [&venue, &caterer] {
        let row = w.item(item);
        assert!(row.auto_dispatch && row.claim.is_none() && row.held_note.is_some(), "{row:?}");
    }
    drain(&mut w, &launch);

    let summary = summary_of(&scheduled_check_in(&mut w, &launch));
    for (title, item, role, note) in [
        ("Draft the release notes", &notes, "workhorse", "Copy waits on legal"),
        ("Book the venue", &venue, "workhorse", "Venue wants a deposit first"),
        ("Hire the caterer", &caterer, "any role", "reviewer already on Step 5"),
    ] {
        let at = summary.find(&format!("{title} `{item}` (outcome #1; {role}; held_for_hive")).unwrap_or_else(|| panic!("{title} named Hive's: {summary}"));
        let rest = &summary[at..];
        let upto = rest.find(" [HOLD NOTE: ").unwrap_or_else(|| panic!("{title} says its note: {summary}"));
        // Its own note: no other item is named before it.
        assert_eq!(rest[..upto].matches(" (outcome #").count(), 1, "{title}: {summary}");
        assert!(rest[upto..].starts_with(&format!(" [HOLD NOTE: {note}]")), "{title}: {summary}");
    }
    assert_eq!(summary.matches("[HOLD NOTE: ").count(), 3, "{summary}");
}

/// One the hub would start but for an overlap nobody decided is
/// `overlap_undecided`, Hive's to decide: the digest says its note too.
#[test]
fn the_digest_says_the_hold_note_of_an_undecided_overlap() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.ok(w.member(), set_at_once(&workhorse, Some(4)));
    w.hive(&launch);
    let mut first = held_for(&outcome, "Fix the sign-in check", &workhorse);
    first.things = vec![about("tracker.example/issue/42")];
    let (first, _) = w.file(w.member(), first);
    let mut second = held_for(&outcome, "Look at the sign-in failure", &workhorse);
    second.things = vec![about("tracker.example/issue/42")];
    second.auto_dispatch = Some(true);
    let (second, _) = w.file(w.member(), second);
    w.ok(
        w.member(),
        Command::ItemHold(ItemHold {
            retention_sources: Default::default(),
            item: second.clone(),
            holder: Holder::Agent { role: Some(workhorse.clone()) },
            note: Some("Ready for Review 1".into()),
            epoch: None,
            auto_dispatch: None,
            target: None,
            clear_target: false,
            handoff: None,
            handoff_post: None,
        }),
    );
    let row = w.store.find::<Item>(second.as_str()).unwrap().unwrap();
    assert!(row.auto_dispatch && row.held_note.is_some() && row.claim.is_none(), "{row:?}");
    assert!(row.overlaps.iter().any(|o| o.other == first && o.decision == Decision::Undecided), "the premise: {row:?}");
    drain(&mut w, &launch);

    let summary = summary_of(&scheduled_check_in(&mut w, &launch));
    let named = format!("Look at the sign-in failure `{second}` (outcome #1; workhorse; overlap_undecided with `{first}`");
    let at = summary.find(&named).unwrap_or_else(|| panic!("named Hive's to decide: {summary}"));
    let rest = &summary[at..];
    let upto = rest.find(" [HOLD NOTE: Ready for Review 1]").unwrap_or_else(|| panic!("says its note: {summary}"));
    assert_eq!(rest[..upto].matches(" (outcome #").count(), 1, "its own note: {summary}");
    assert_eq!(summary.matches("[HOLD NOTE: ").count(), 1, "{summary}");

    // The overlap alone kept it from the hub: decided, the hub starts it.
    w.ok(
        w.member(),
        Command::ItemDecideOverlap(ItemDecideOverlap { item: second.clone(), other: first.clone(), thing: None, decision: OverlapResolution::Parallel, note: None }),
    );
    assert!(w.store.find::<Item>(second.as_str()).unwrap().unwrap().claim.is_some(), "the hub starts it once decided");
}

/// A gated item whose ask is open waits on the owner: it is left out of
/// what is ready, and its role's room is not said for it.
#[test]
fn a_gated_item_with_an_open_ask_is_left_out() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The press kit");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    w.ok(w.member(), set_at_once(&workhorse, None));
    let reviewer = project_role(&mut w, &launch, "reviewer", Some(2));
    let hive = w.hive(&launch);
    let mut gated = held_for(&outcome, "Publish the notes", &reviewer);
    gated.gate = vec!["outside".into()];
    let (publish, _) = w.file(World::agent(&hive), gated);
    let (photos, _) = w.file(World::agent(&hive), held_for(&outcome, "Shoot the photos", &workhorse));
    drain(&mut w, &launch);

    // Before its ask is raised it is Hive's to ask about: said, with its
    // role's room.
    let lines = scheduled_check_in(&mut w, &launch);
    assert!(summary_of(&lines).contains(&publish.to_string()), "{lines:?}");
    assert!(roles_of(&lines).starts_with("reviewer 0/2 (2 free), 1 ready"), "{lines:?}");

    let mut part = PartKind::Approve.example();
    part["id"] = "p1".into();
    w.ok(
        World::agent(&hive),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: Some(publish.clone()),
            thread: None,
            to: None,
            title: "May the notes go out?".into(),
            attachments: Vec::new(),
            blocking: false,
            gate: Some("outside".into()),
            gates: Vec::new(),
            parts: vec![serde_json::from_value(part).unwrap()],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    );
    drain(&mut w, &launch);

    let summary = summary_of(&scheduled_check_in(&mut w, &launch));
    assert_eq!(summary, format!("Shoot the photos `{photos}` (outcome #1; workhorse; held_for_hive)"));
    assert!(!summary.contains(&publish.to_string()), "{summary}");
}
