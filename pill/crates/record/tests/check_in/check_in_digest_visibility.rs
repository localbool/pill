//! What a check-in's digest makes visible beyond its queues: where a
//! governed claim stands against its nudge timer (a claim idle within it is
//! healthy, never friction), the board channels posted in since the last
//! check-in, the open outcomes coordinated by more than one thread, by one,
//! or by none with no open item, and the lanes the policy does not limit
//! that are busy. Each is 0 B while there is nothing to say, sight-checked
//! against the project's work and the caller, and the whole stays within
//! `DIGEST_MOST_BYTES`.
//!
//! Run with `cargo nextest run -p pill-record --test check_in check_in_digest_visibility::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{CheckInDigest, ReadGate, DIGEST_MOST_BYTES};
use serde_json::json;

const LEASE: Millis = 6 * HOUR;

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

/// The digest as `project.check_in_state` reads it now, for `caller`, and
/// its words: the member's, who reads the whole board.
fn read(w: &World, project: &ProjectId, caller: Option<&dyn Fn(&ThreadId) -> bool>) -> (CheckInDigest, String) {
    read_gated(w, project, caller, Some(&ReadGate::open()))
}

/// [`read`], held to a board read gate (none: the board is not read).
fn read_gated(w: &World, project: &ProjectId, caller: Option<&dyn Fn(&ThreadId) -> bool>, gate: Option<&ReadGate>) -> (CheckInDigest, String) {
    let (digest, text) = w.store.check_in_digest(project, w.now, caller, gate).unwrap();
    assert!(text.len() <= DIGEST_MOST_BYTES, "{} bytes", text.len());
    (digest, text)
}

/// `project.check_in_state`'s read for a thread: held to its board read
/// gate, nothing of the board when it is refused one.
fn read_as(w: &World, project: &ProjectId, reader: &ThreadId) -> (CheckInDigest, String) {
    let gate = w.store.board_read_gate(project, &World::agent(reader)).ok();
    let sees = |_: &ThreadId| true;
    read_gated(w, project, Some(&sees), gate.as_ref())
}

/// A thread of the project's Hive that has been used: the member said
/// something in it.
fn used(w: &mut World, thread: &ThreadId) {
    w.ok(w.member(), Command::ThreadSend(ThreadText { thread: thread.clone(), text: "Take this on".into(), mentions: Vec::new(), execution_target: None, draft: None }));
}

fn grant(w: &mut World, project: &ProjectId, principal: GrantPrincipal, pattern: &str, perms: Vec<BoardPerm>) {
    w.ok(w.member(), Command::BoardGrantSet(BoardGrantSet { project: project.clone(), principal, pattern: pattern.into(), perms, remove: false }));
}

fn post_labeled(w: &mut World, by: &ThreadId, channel: &str, body: &str, labels: &[(&str, &str)]) {
    let labels = labels.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
    w.ok(World::agent(by), Command::BoardPost(BoardPostArgs { channel: Some(channel.into()), body: body.into(), labels, ..BoardPostArgs::default() }));
}

/// The digest's line of one section, its label taken off.
fn section<'a>(digest: &'a str, label: &str) -> Option<&'a str> {
    digest.lines().find_map(|l| l.strip_prefix(&format!("  {label}: ")))
}

/// An item under `outcome` held for `role`, never started by the hub.
fn held(w: &mut World, outcome: &OutcomeId, title: &str, role: &RoleId, lanes: &[&str]) -> ItemId {
    let mut file = item_under(outcome, title);
    file.holder = Some(Holder::Agent { role: Some(role.clone()) });
    file.auto_dispatch = Some(false);
    file.lanes = lanes.iter().map(|l| (*l).to_owned()).collect();
    w.file(w.member(), file).0
}

fn claim(w: &mut World, by: &ThreadId, item: &ItemId) {
    w.ok(World::agent(by), Command::ItemClaim(ItemClaim { item: item.clone(), thread: None, lease: LEASE }));
    assert_eq!(w.item(item).claim.map(|c| c.thread), Some(by.clone()), "the premise: claimed");
}

fn post(w: &mut World, by: &ThreadId, channel: &str, body: &str) -> Revision {
    w.ok(World::agent(by), Command::BoardPost(BoardPostArgs { channel: Some(channel.into()), body: body.into(), ..BoardPostArgs::default() })).revision
}

/// A top-level Hive thread the project's Hive starts (its origin a
/// thread's, never a member's): one that may coordinate an outcome.
fn hive_seat(w: &mut World, project: &ProjectId, title: &str) -> ThreadId {
    let hive = w.project_role(project, ProjectRole::Hive);
    w.thread_in(project, &hive, title)
}

/// A thread's state as a split's coordinator line says it.
fn state_of(w: &World, thread: &ThreadId) -> &'static str {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().state.as_str()
}

fn link(w: &mut World, thread: &ThreadId, outcome: &OutcomeId) {
    w.ok(w.member(), Command::ThreadLink(ThreadLink { thread: thread.clone(), outcome: outcome.clone(), on: true }));
}

fn seal(w: &mut World, project: &ProjectId) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(vault) }));
}

// ------------------------------------------------- healthy claims and timers

/// Three claims idle a while within their nudge timer are healthy: named
/// with where they stand, never friction. Past the timer, the same claims
/// are stalled friction and named past it.
#[test]
fn claims_within_their_nudge_timer_are_healthy_and_past_it_are_friction() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let outcome = w.outcome(&project, "The notes");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let mut claimed = Vec::new();
    for n in 1..=3 {
        let item = held(&mut w, &outcome, &format!("Write part {n}"), &workhorse, &[]);
        let worker = w.thread_in(&project, &workhorse, &format!("Part {n}"));
        claim(&mut w, &worker, &item);
        claimed.push(item);
    }

    // The default nudge timer: four hours.
    w.pass(20 * MINUTE);
    let (digest, text) = read(&w, &project, None);
    assert_eq!(digest.nudge_after_ms, 4 * HOUR);
    assert_eq!(digest.stalled_count, 3, "every warm claim still named: {text}");
    assert!(digest.friction.is_empty(), "healthy claims are no friction: {:?}", digest.friction);
    assert!(section(&text, "Friction").is_none(), "{text}");
    let stalled = section(&text, "Stalled or warm claims, oldest idle first").expect("named");
    assert_eq!(stalled.matches(", within 4h00m timer (healthy))").count(), 3, "{stalled}");
    assert!(!stalled.contains("nudge timer"), "{stalled}");

    // A shorter timer the claims are past: stalled, and friction.
    w.ok(w.member(), command("project.set_check_in_policy", json!({ "project": project, "nudge_idle_mins": 10 })));
    let (digest, text) = read(&w, &project, None);
    assert_eq!(digest.nudge_after_ms, 10 * MINUTE);
    assert_eq!(digest.stalled_count, 3, "{text}");
    assert_eq!(digest.friction, ["3 stalled claims"], "{text}");
    let stalled = section(&text, "Stalled or warm claims, oldest idle first").expect("named");
    assert_eq!(stalled.matches(", past 10m00s nudge timer)").count(), 3, "{stalled}");
    assert!(!stalled.contains("nudge due"), "{stalled}");
    assert!(!stalled.contains("(healthy)"), "{stalled}");
    for item in &claimed {
        assert!(stalled.contains(item.as_str()), "{item}: {stalled}");
    }
}

/// `[hub reclaims next]` is said only of a claim the hub's idle sweep may
/// take back: never of one Hive holds, one whose thread is blocked on an
/// ask, one stuck or one waiting on something open, however long it sat
/// past the reclaim time. A worker's claim past it is still said due.
#[test]
fn a_reclaim_is_said_due_only_where_the_sweep_takes_it_back() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let outcome = w.outcome(&project, "The notes");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    w.ok(w.member(), command("project.set_check_in_policy", json!({ "project": project, "nudge_idle_mins": 10, "reclaim_idle_mins": 60 })));
    let hive = w.project_role(&project, ProjectRole::Hive);
    // Each held for the role of the thread that claims it.
    let by = |w: &mut World, title: &str, seat: Option<ThreadId>| -> (ItemId, ThreadId) {
        let role = if seat.is_some() { &hive } else { &workhorse };
        let item = held(w, &outcome, title, role, &[]);
        let thread = seat.unwrap_or_else(|| w.thread_in(&project, &workhorse, title));
        claim(w, &thread, &item);
        (item, thread)
    };
    let (eligible, _) = by(&mut w, "Write part 1", None);
    let seat = hive_seat(&mut w, &project, "Hive seat");
    let (hives, _) = by(&mut w, "Write part 2", Some(seat));
    let (asking, asker) = by(&mut w, "Write part 3", None);
    let (stuck, stuck_by) = by(&mut w, "Write part 4", None);
    let (waiting, _) = by(&mut w, "Write part 5", None);

    let mut part = PartKind::Approve.example();
    part["id"] = "p1".into();
    w.ok(
        World::agent(&asker),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            id: None,
            item: None,
            thread: Some(asker.clone()),
            to: None,
            title: "Publish it?".into(),
            attachments: Vec::new(),
            blocking: true,
            gate: None,
            gates: Vec::new(),
            parts: vec![serde_json::from_value(part).unwrap()],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
            kept_media: Vec::new(),
            project: None,
        }),
    );
    w.ok(World::agent(&stuck_by), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: stuck.clone(), reason: "No source yet".into(), epoch: None }));
    w.ok(w.member(), command("item.wait", json!({ "item": waiting, "on": [{ "on": { "kind": "time", "at": 9_999_999_999_999i64 } }] })));

    w.pass(2 * HOUR);
    let (_, text) = read(&w, &project, None);
    let stalled = section(&text, "Stalled or warm claims, oldest idle first").expect("named");
    let entry = |item: &ItemId| stalled.split("; ").find(|e| e.contains(item.as_str())).map(str::to_owned);
    let due = entry(&eligible).expect("the worker's claim is named");
    assert!(due.ends_with(" [hub reclaims next]"), "{due}");
    for (item, what) in [(&hives, "Hive's"), (&asking, "blocked on an ask"), (&stuck, "stuck"), (&waiting, "waiting")] {
        if let Some(said) = entry(item) {
            assert!(!said.contains("[hub reclaims next]"), "{what}: {said}");
        }
    }
    assert_eq!(stalled.matches("[hub reclaims next]").count(), 1, "{stalled}");
}

// ------------------------------------------------------ recent board posts

/// The board channels posted in are named, most posts first, with the
/// latest post's words: 0 B with none; only posts by an author the
/// project's work and the caller see, never one across a sealed wall; only
/// those since the last check-in.
#[test]
fn recent_board_posts_are_named_per_channel_and_sight_checked() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let hive = w.hive(&project);
    // Another discussion with Hive: the member may move it behind a wall.
    let worker = w.discussion(&project, "Deploys");

    let (digest, text) = read(&w, &project, None);
    assert!(digest.board_activity.is_empty() && digest.board_activity_count == 0, "{:?}", digest.board_activity);
    assert!(!text.contains("Recent board posts") && !serde_json::to_string(&digest).unwrap().contains("board_activity"), "0 B with none: {text}");

    post(&mut w, &hive, "dev/hub", "First plan for the week");
    w.pass(MINUTE);
    post(&mut w, &hive, "dev/hub", "Second plan:\nthe outline, then the draft");
    w.pass(MINUTE);
    let after_worker = post(&mut w, &worker, "ops/deploys", "Rollout is green");

    let (digest, text) = read(&w, &project, None);
    let line = section(&text, "Recent board posts").expect("named");
    assert_eq!(line, "`dev/hub` 2 posts (latest: \"Second plan: the outline, then the draft\"); `ops/deploys` 1 post (latest: \"Rollout is green\")", "{text}");
    assert_eq!(digest.board_activity_count, 2);

    // A caller that does not see the worker is told nothing of its post.
    let not_worker = |t: &ThreadId| *t != worker;
    let (digest, text) = read(&w, &project, Some(&not_worker));
    assert_eq!(digest.board_activity.iter().map(|b| b.path.as_str()).collect::<Vec<_>>(), ["dev/hub"]);
    assert!(!text.contains("ops/deploys") && !text.contains("Rollout"), "{text}");

    // Its author gone behind a sealed wall: its post is left out of the
    // open project's digest, the same as if it had never posted.
    let vault = w.project("Vault");
    seal(&mut w, &vault);
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: worker.clone(), project: Some(vault.clone()) }));
    let (digest, text) = read(&w, &project, None);
    assert_eq!(digest.board_activity.iter().map(|b| (b.path.as_str(), b.posts)).collect::<Vec<_>>(), [("dev/hub", 2)]);
    assert!(!text.contains("ops/deploys") && !text.contains("Rollout"), "{text}");

    // Only posts since the last check-in.
    let since = w.store.check_in_digest_since(&project, Some(after_worker), w.now).unwrap();
    assert!(since.board_activity.is_empty(), "{:?}", since.board_activity);
    post(&mut w, &hive, "dev/hub", "Third plan");
    let since = w.store.check_in_digest_since(&project, Some(after_worker), w.now).unwrap();
    assert_eq!(since.board_activity.iter().map(|b| (b.path.as_str(), b.posts, b.authors[0].latest.as_str())).collect::<Vec<_>>(), [("dev/hub", 1, "Third plan")]);

    // On a first check-in, only the last day's.
    w.pass(25 * HOUR);
    let (digest, text) = read(&w, &project, None);
    assert!(digest.board_activity.is_empty() && !text.contains("Recent board posts"), "{text}");
}

// ----------------------------------------------------------- active outcomes

/// Open outcomes split between coordinators come first, then untracked ones
/// with no open item, then those one thread coordinates; a worker-only
/// outcome with open items is not named. Only coordinators the caller sees.
#[test]
fn active_outcomes_name_splits_untracked_and_coordinated_outcomes() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let worked = w.outcome(&project, "Worked by workers");
    let item = held(&mut w, &worked, "Draft the outline", &workhorse, &[]);
    let worker = w.thread_in(&project, &workhorse, "Outline");
    claim(&mut w, &worker, &item);
    link(&mut w, &worker, &worked);

    // Worker-only, with open items: 0 B.
    let (digest, text) = read(&w, &project, None);
    assert!(digest.active_outcomes.is_empty() && !text.contains("Active outcomes"), "{text}");
    assert!(!serde_json::to_string(&digest).unwrap().contains("active_outcomes"));

    let split = w.outcome(&project, "Split between two");
    held(&mut w, &split, "Split item", &workhorse, &[]);
    let (one, two) = (hive_seat(&mut w, &project, "Plan A"), hive_seat(&mut w, &project, "Plan B"));
    let untracked = w.outcome(&project, "Nothing filed yet");
    let coordinated = w.outcome(&project, "Coordinated once");
    held(&mut w, &coordinated, "Coordinated item", &workhorse, &[]);
    let lead = hive_seat(&mut w, &project, "Lead");
    for (thread, outcome) in [(&one, &split), (&two, &split), (&lead, &coordinated)] {
        link(&mut w, thread, outcome);
    }

    // Hive seats linked and never used coordinate nothing yet.
    let (_, text) = read(&w, &project, None);
    assert_eq!(section(&text, "Active outcomes"), Some(format!("Nothing filed yet `{untracked}` (0 open items)").as_str()), "{text}");
    for thread in [&one, &two, &lead] {
        used(&mut w, thread);
    }

    let (digest, text) = read(&w, &project, None);
    let line = section(&text, "Active outcomes").expect("named");
    let ((a, a_title), (b, b_title)) = if one < two { ((&one, "Plan A"), (&two, "Plan B")) } else { ((&two, "Plan B"), (&one, "Plan A")) };
    assert_eq!(
        line,
        format!(
            "Split between two `{split}` (2 coordinators [split]: {a_title} `{a}` [{}], {b_title} `{b}` [{}]; 1 open); Nothing filed yet `{untracked}` (0 open items); Coordinated once `{coordinated}` (coordinator: Lead `{lead}`; 1 open)",
            state_of(&w, a),
            state_of(&w, b)
        ),
        "{text}"
    );
    assert_eq!(digest.active_outcomes_count, 3);
    assert!(!line.contains(worked.as_str()), "{line}");

    // A caller that does not see one of the two: one coordinator.
    let not_two = |t: &ThreadId| *t != two;
    let (_, text) = read(&w, &project, Some(&not_two));
    let line = section(&text, "Active outcomes").expect("named");
    assert!(line.starts_with(&format!("Nothing filed yet `{untracked}` (0 open items); ")), "{line}");
    assert!(line.contains(&format!("Split between two `{split}` (coordinator: Plan A `{one}`; 1 open)")) && !line.contains(two.as_str()), "{line}");

    // A coordinator moved behind a sealed wall is not named.
    let vault = w.project("Vault");
    seal(&mut w, &vault);
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: lead.clone(), project: Some(vault.clone()) }));
    let (_, text) = read(&w, &project, None);
    assert!(!text.contains(lead.as_str()), "{text}");
}

/// A coordinator is the outcome's keeper or a top-level Hive thread linked
/// to it that has been used: never a worker (finished or not), a helper,
/// a member's discussion (unless it keeps the outcome), nor an untouched
/// Hive seat. The keeper is marked; at most three are named, then `+N more`;
/// items put off until later are counted beside the open ones.
#[test]
fn only_used_hive_threads_and_the_keeper_coordinate_an_outcome() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let outcome = w.outcome(&project, "The notes");
    let item = held(&mut w, &outcome, "Draft the outline", &workhorse, &[]);

    // A worker that claimed and finished an item, a worker that never
    // claimed, and a helper under a used Hive thread: none coordinates.
    let finished = w.thread_in(&project, &workhorse, "Finished worker");
    claim(&mut w, &finished, &item);
    w.close(&item, "done");
    let idle_worker = w.thread_in(&project, &workhorse, "Idle worker");
    let lead = hive_seat(&mut w, &project, "Lead");
    used(&mut w, &lead);
    let mut helper = new_thread(Some(&project), "Helper");
    helper.parent = Some(ThreadParent { thread: lead.clone(), parent_as: ParentAs::Helper });
    let helper: ThreadId = made(&w.ok(World::agent(&lead), Command::ThreadCreate(helper)));
    used(&mut w, &helper);
    // An untouched Hive seat.
    let seat = hive_seat(&mut w, &project, "Seat");
    for thread in [&finished, &idle_worker, &helper, &seat] {
        link(&mut w, thread, &outcome);
    }
    held(&mut w, &outcome, "Still open", &workhorse, &[]);
    let (digest, text) = read(&w, &project, None);
    assert!(digest.active_outcomes.is_empty() && !text.contains("Active outcomes"), "an outcome with open items and no coordinator is not named: {text}");

    // The used Hive thread linked: it coordinates; the keeper set to it is marked.
    link(&mut w, &lead, &outcome);
    w.ok(w.member(), Command::OutcomeHandOver(OutcomeHandOver { outcome: outcome.clone(), to: lead.clone(), why: "it leads".into() }));
    let (digest, text) = read(&w, &project, None);
    let said = digest.active_outcomes.iter().find(|o| o.id == outcome).expect("named");
    assert_eq!(said.coordinators.iter().map(|c| (&c.thread, c.keeper)).collect::<Vec<_>>(), [(&lead, true)], "{text}");
    assert!(text.contains(&format!("The notes `{outcome}` (coordinator: Lead `{lead}` [keeper]; 1 open)")), "{text}");

    // Four used Hive threads: three named, the keeper first, then +1 more.
    let mut more = Vec::new();
    for n in 1..=3 {
        let thread = hive_seat(&mut w, &project, &format!("Plan {n}"));
        used(&mut w, &thread);
        link(&mut w, &thread, &outcome);
        more.push(thread);
    }
    let (_, text) = read(&w, &project, None);
    let line = section(&text, "Active outcomes").expect("named");
    assert!(line.starts_with(&format!("The notes `{outcome}` (4 coordinators [split]: Lead `{lead}` [keeper, {}], ", state_of(&w, &lead))), "{line}");
    assert!(line.ends_with(", +1 more; 1 open)"), "{line}");
    // Its JSON as bounded as its words: three named, four in all.
    let (digest, _) = read(&w, &project, None);
    let said = digest.active_outcomes.iter().find(|o| o.id == outcome).expect("named");
    assert_eq!((said.coordinators.len(), said.coordinator_count), (3, 4));
    assert_eq!(said.coordinators[0].thread, lead);

    // Nothing open, two put off until later: `0 open, 2 later`.
    let later = w.outcome(&project, "Put off");
    for n in 1..=2 {
        let (item, _) = w.file(w.member(), item_under(&later, &format!("Later {n}")));
        w.ok(w.member(), Command::ItemPark(ItemPark { item: item.clone(), until: Some(w.now + DAY), event: None, epoch: None }));
        assert_eq!(w.item(&item).state, ItemState::Later, "the premise: put off");
    }
    let (digest, text) = read(&w, &project, None);
    let said = digest.active_outcomes.iter().find(|o| o.id == later).expect("named");
    assert_eq!((said.open_items, said.later_items), (0, 2), "{text}");
    assert!(text.contains(&format!("Put off `{later}` (0 open, 2 later)")), "{text}");
}

/// An outcome accepted in the member's discussion, then handed to one
/// coordinator the Hive started, is coordinated by that one alone: the
/// discussion (Hive's too, used and linked) is never counted beside it as
/// a split while it keeps nothing. Handed back to the discussion, it
/// coordinates as the keeper, named first, beside the Hive's coordinator
/// still linked: two coordinators.
#[test]
fn an_outcomes_member_discussion_coordinates_only_while_it_keeps_it() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let outcome = w.outcome(&project, "The notes");
    held(&mut w, &outcome, "Draft the outline", &workhorse, &[]);
    let talk = w.discussion(&project, "Talk it through");
    used(&mut w, &talk);
    link(&mut w, &talk, &outcome);
    let (digest, text) = read(&w, &project, None);
    assert!(digest.active_outcomes.is_empty(), "the discussion coordinates nothing: {text}");

    let lead = hive_seat(&mut w, &project, "Lead");
    used(&mut w, &lead);
    link(&mut w, &lead, &outcome);
    w.ok(w.member(), Command::OutcomeHandOver(OutcomeHandOver { outcome: outcome.clone(), to: lead.clone(), why: "it leads".into() }));
    let (digest, text) = read(&w, &project, None);
    let said = digest.active_outcomes.iter().find(|o| o.id == outcome).expect("named");
    assert_eq!(said.coordinators.iter().map(|c| (&c.thread, c.keeper)).collect::<Vec<_>>(), [(&lead, true)], "{text}");
    assert_eq!(said.coordinator_count, 1);
    assert!(text.contains(&format!("The notes `{outcome}` (coordinator: Lead `{lead}` [keeper]; 1 open)")) && !text.contains("2 coordinators"), "{text}");

    // Handed back to the discussion: it keeps it, so it coordinates, named
    // first as the keeper; the Lead, still used and linked, coordinates
    // beside it, so the outcome has two coordinators.
    w.ok(w.member(), Command::OutcomeHandOver(OutcomeHandOver { outcome: outcome.clone(), to: talk.clone(), why: "the member leads it".into() }));
    let (digest, text) = read(&w, &project, None);
    let said = digest.active_outcomes.iter().find(|o| o.id == outcome).expect("named");
    assert_eq!(said.coordinators.iter().map(|c| (&c.thread, c.keeper)).collect::<Vec<_>>(), [(&talk, true), (&lead, false)], "{text}");
    assert_eq!(said.coordinator_count, 2, "{text}");
    assert!(text.contains(&format!("2 coordinators [split]: Talk it through `{talk}` [keeper, {}], Lead `{lead}` [{}]; ", state_of(&w, &talk), state_of(&w, &lead))), "{text}");
}

// ----------------------------------------------------------------- lanes

/// A lane the policy does not limit is named once two or more of its items
/// are claimed (`used/unlimited`), after the limited ones; one claimed is
/// not.
#[test]
fn busy_lanes_the_policy_does_not_limit_are_named() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let outcome = w.outcome(&project, "The notes");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    w.ok(w.member(), command("project.set_check_in_policy", json!({ "project": project, "lane_limits": { "review": 3 } })));
    let mut workers = Vec::new();
    for (n, lanes) in [(1, &["hot", "review"][..]), (2, &["hot"][..]), (3, &["cold"][..])] {
        let item = held(&mut w, &outcome, &format!("Task {n}"), &workhorse, lanes);
        let worker = w.thread_in(&project, &workhorse, &format!("Worker {n}"));
        claim(&mut w, &worker, &item);
        workers.push(worker);
    }
    let (digest, text) = read(&w, &project, None);
    assert_eq!(section(&text, "Lanes"), Some("review 1/3; hot 2/unlimited"), "{text}");
    assert_eq!(digest.lanes.iter().map(|l| (l.lane.as_str(), l.used, l.limit)).collect::<Vec<_>>(), [("review", 1, 3), ("hot", 2, 0)]);

    // One of the hot claims let go: the lane is no longer busy.
    let released = w.store.all::<Item>().unwrap().into_iter().find(|i| i.title == "Task 2").unwrap().id;
    w.ok(World::agent(&workers[1]), command("item.release", json!({ "item": released })));
    let (_, text) = read(&w, &project, None);
    assert_eq!(section(&text, "Lanes"), Some("review 1/3"), "{text}");
}

// ------------------------------------------------------- the board's gate

/// What the digest says of the board is held to the reader's grants: a
/// channel the reader's role may not read is never counted, in recent
/// posts or in threads marked ready, before anything is capped; a thread
/// of another project is refused the board and told nothing of it.
#[test]
fn board_reads_in_the_digest_keep_the_readers_grants() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let hive = w.hive(&project);
    let hive_role = w.project_role(&project, ProjectRole::Hive);
    let worker = w.thread(Some(&project), "Writer");
    for n in 1..=3 {
        post_labeled(&mut w, &worker, "private/notes", &format!("Private draft {n}"), &[("status", "ready")]);
    }
    post_labeled(&mut w, &worker, "dev/plan", "Next steps", &[("status", "ready")]);

    // The member reads every channel.
    let (digest, text) = read(&w, &project, None);
    assert_eq!(digest.board_activity.iter().map(|b| b.path.as_str()).collect::<Vec<_>>(), ["private/notes", "dev/plan"], "{text}");
    assert_eq!(digest.board.ready_threads, [("private/notes".to_owned(), 3), ("dev/plan".to_owned(), 1)]);

    // The Hive's role may not read `private/`: nothing of it is said.
    grant(&mut w, &project, GrantPrincipal::Role { role: hive_role }, "private/", Vec::new());
    let (digest, text) = read_as(&w, &project, &hive);
    assert_eq!(digest.board_activity.iter().map(|b| b.path.as_str()).collect::<Vec<_>>(), ["dev/plan"], "{text}");
    assert_eq!(digest.board_activity_count, 1);
    assert_eq!(digest.board.ready_threads, [("dev/plan".to_owned(), 1)]);
    assert!(!text.contains("private/") && !text.contains("Private draft"), "{text}");
    // The worker, whose role no grant narrows, still reads it.
    let (digest, _) = read_as(&w, &project, &worker);
    assert_eq!(digest.board_activity.len(), 2);

    // A thread of another project is refused the board: nothing of it.
    let other = w.project("Elsewhere");
    let outsider = w.thread(Some(&other), "Outsider");
    assert!(w.store.board_read_gate(&project, &World::agent(&outsider)).is_err(), "the premise: refused");
    let (digest, text) = read_as(&w, &project, &outsider);
    assert!(digest.board_activity.is_empty() && digest.board.ready_threads.is_empty(), "{text}");
    assert!(!text.contains("Recent board posts") && !text.contains("dev/plan") && !text.contains("private/"), "{text}");
}

/// One author's run of posts is never masked by another's newer one: the
/// busiest is named first with its count, then the newest other.
#[test]
fn a_channels_busiest_author_is_named_beside_its_newest_post() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let (a, b) = (w.thread(Some(&project), "Builder"), w.thread(Some(&project), "Checker"));
    for n in 1..=4 {
        post(&mut w, &a, "work/build", &format!("Attempt {n} failed again"));
        w.pass(MINUTE);
    }
    post(&mut w, &b, "work/build", "All good here");
    let (digest, text) = read(&w, &project, None);
    let line = section(&text, "Recent board posts").expect("named");
    assert_eq!(line, format!("`work/build` 5 posts (4x `{a}`: \"Attempt 4 failed again\"; 1x `{b}`: \"All good here\")"), "{text}");
    let channel = &digest.board_activity[0];
    assert_eq!(channel.authors.iter().map(|x| (x.by.as_str(), x.posts)).collect::<Vec<_>>(), [(a.as_str(), 4), (b.as_str(), 1)]);
}

// --------------------------------------------------------- connections

/// A connection the project's work may use that is signed out, broken or
/// failing is named with its state and last reason; healthy ones and those
/// another project keeps are not, and with none the line is 0 B.
#[test]
fn connections_needing_attention_are_named_for_the_projects_work() {
    let mut w = World::new();
    let project = w.project("Field notes");
    let other = w.project("Elsewhere");
    let (_, text) = read(&w, &project, None);
    assert!(!text.contains("Connections needing attention"), "{text}");

    let ours = Reach { projects: ProjectReach::Only { projects: vec![project.clone()] }, ..Reach::nowhere() };
    let theirs = Reach { projects: ProjectReach::Only { projects: vec![other.clone()] }, ..Reach::nowhere() };
    let healthy = connection(&mut w, "Healthy feed", ours.clone(), ConnectionState::Ok, None);
    let (_, text) = read(&w, &project, None);
    assert!(!text.contains("Connections needing attention") && !text.contains(healthy.as_str()), "{text}");
    assert!(!serde_json::to_string(&read(&w, &project, None).0).unwrap().contains("connections"), "0 B");

    let signed_out = connection(&mut w, "Mail", ours.clone(), ConnectionState::SignIn, Some("its session ended"));
    let broken = connection(&mut w, "Contacts", Reach::everywhere(), ConnectionState::Broken, Some("reader crashed"));
    let since = w.now - 2 * HOUR;
    let failing = connection(&mut w, "Feed", ours, ConnectionState::Failing { since }, Some("no answer in time"));
    let elsewhere = connection(&mut w, "Their feed", theirs, ConnectionState::Broken, Some("their failure"));
    let (digest, text) = read(&w, &project, None);
    let line = section(&text, "Connections needing attention").expect("named");
    assert!(
        line.starts_with(&format!("Mail `{signed_out}` (needs sign-in: its session ended); Contacts `{broken}` (broken: reader crashed); Feed `{failing}` (failing ")),
        "{text}"
    );
    assert!(line.ends_with(": no answer in time)"), "{line}");
    assert_eq!(digest.connections_count, 3);
    assert!(!text.contains(elsewhere.as_str()) && !text.contains("their failure"), "another project's is not said: {text}");
    // The other project is told of its own, never ours.
    let (_, text) = read(&w, &other, None);
    let line = section(&text, "Connections needing attention").expect("named");
    assert!(line.contains(elsewhere.as_str()) && line.contains(broken.as_str()) && !line.contains(signed_out.as_str()), "{line}");
}

/// A connection the member makes for `reach`, then the hub's check of it
/// found in `state`, with `reason`.
fn connection(w: &mut World, name: &str, reach: Reach, state: ConnectionState, reason: Option<&str>) -> ConnectionId {
    let id: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            id: None,
            name: name.into(),
            reader: "blob:reader-1".into(),
            reader_text: None,
            runs_on: RunsOn::Kind { kind: "any".into() },
            declares: Declares { reads: vec![Readable { what: "inbox".into(), options: Vec::new() }], ..Declares::default() },
            credential: None,
            kind: None,
            backend: ConnectionBackend::Reader,
            summary: None,
            use_when: None,
            reach: Some(reach),
        }),
    ));
    let version = w.store.find::<Connection>(id.as_str()).unwrap().unwrap().reader.versions.last().map_or(0, |v| v.number);
    // One in test fails only once it has run well: checked healthy first.
    if matches!(state, ConnectionState::Failing { .. }) {
        w.hub(Command::HubConnectionChecked(ConnectionChecked { connection: id.clone(), version, state: ConnectionState::Ok, reason: None })).unwrap();
    }
    w.hub(Command::HubConnectionChecked(ConnectionChecked { connection: id.clone(), version, state: state.clone(), reason: reason.map(str::to_owned) })).unwrap();
    let row = w.store.find::<Connection>(id.as_str()).unwrap().unwrap();
    assert_eq!(std::mem::discriminant(&row.state), std::mem::discriminant(&state), "the premise: {name} is {state:?}");
    id
}
