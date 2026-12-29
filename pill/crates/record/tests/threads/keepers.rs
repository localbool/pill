//! No thread keeps an outcome (HM-1). What happens under an outcome is
//! told to a hidden check-in of its project's Hive, never to the
//! discussion it was accepted in or any other: a member's discussion hears
//! only the member, the answers to its own asks and the replies to its own
//! peer questions. A keeper recorded before is metadata: it is handed over
//! by itself or the member, forgotten when its thread is archived or
//! removed, and routes nothing. A next item that only waited on a closed
//! one starts by rule: claimed, waking nobody; unclaimed, waking Hive to
//! place it. Approvals follow the gates.
//!
//! Run with `cargo test -p pill-record --test threads keepers::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn answer(ask: &AskId, value: AnswerValue) -> Command {
    Command::AskAnswer(AskAnswer {
        retention_sources: Default::default(),
        note_files: Vec::new(),
        note_stored: Vec::new(),
        note_refs: Vec::new(),
        kept_files: Vec::new(),
        ask: ask.clone(),
        part: "p1".into(),
        value,
        through: "the app".into(),
        note: String::new(),
        expect_rev: None,
    })
}

/// An outcome proposed in a discussion and accepted there. Nothing keeps
/// it (HM-1).
fn accepted(w: &mut World, discussion: &ThreadId, title: &str) -> OutcomeId {
    let ask: AskId = made(&w.ok(
        World::agent(discussion),
        Command::OutcomePropose(OutcomePropose {
            id: None,
            title: title.into(),
            statement: String::new(),
        }),
    ));
    let yes = w.ok(w.member(), answer(&ask, AnswerValue::Yes));
    let event = events_of(&yes.events, EventKind::OutcomeAccepted)[0];
    event.detail["outcome"].as_str().unwrap().parse().unwrap()
}

fn outcome(w: &World, id: &OutcomeId) -> Outcome {
    w.store.find::<Outcome>(id.as_str()).unwrap().unwrap()
}

fn told(events: &[Event]) -> Vec<(ThreadId, String)> {
    events_of(events, EventKind::HiveTold)
        .into_iter()
        .map(|e| {
            (
                e.detail["thread"].as_str().unwrap().parse().unwrap(),
                e.detail["why"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

fn hand_over(outcome: &OutcomeId, to: &ThreadId, why: &str) -> Command {
    Command::OutcomeHandOver(OutcomeHandOver {
        outcome: outcome.clone(),
        to: to.clone(),
        why: why.into(),
    })
}

/// The project's current hidden check-in.
fn check_in(w: &World, project: &ProjectId) -> ThreadId {
    let id = w.store.find::<Project>(project.as_str()).unwrap().unwrap().check_in.expect("a check-in");
    assert!(thread(w, &id).origin.is_hidden_hub(), "{id} is hidden");
    id
}

fn thread(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

/// Whether a thread is a hidden check-in.
fn hidden(w: &World, id: &ThreadId) -> bool {
    thread(w, id).origin.is_hidden_hub()
}

/// What the hub told a discussion of the project's work: told lines no
/// answer to its own asks brought, waiting in its queue, and steers.
fn work_told_to(w: &World, discussion: &ThreadId, events: &[Event]) -> Vec<String> {
    let mut lines: Vec<String> = thread(w, discussion)
        .queued
        .into_iter()
        .filter(|m| m.id.starts_with(pill_record::TOLD) && !m.text.contains("answered your ask"))
        .map(|m| m.text)
        .collect();
    lines.extend(
        events_of(events, EventKind::ThreadSteered)
            .into_iter()
            .filter(|e| e.row.id == discussion.as_str())
            .map(|e| e.detail["text"].to_string()),
    );
    lines
}

fn start(by: &ThreadId, project: &ProjectId, title: &str, outcome: &OutcomeId) -> (Actor, Command) {
    let mut thread = new_thread(Some(project), title);
    thread.outcomes = vec![outcome.clone()];
    (World::agent(by), Command::ThreadCreate(thread))
}

/// The press kit is accepted in the discussion about it, which keeps
/// nothing (HM-1). What happens to its items is told to a hidden check-in,
/// never to that discussion or to the one about the budget, even when a
/// thread the budget discussion started holds the work: a lapsed lease,
/// an item stuck, closed, sent back, a wait resolved, a report that joins.
#[test]
fn everything_about_an_outcome_is_told_to_a_hidden_check_in_never_a_discussion() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let budget = w.discussion(&launch, "The budget");
    let press = accepted(&mut w, &talk, "Press kit ready");
    assert_eq!(outcome(&w, &press).keeper, None, "no outcome is kept by a thread");
    let part: OutcomeId = made(&w.ok(
        World::agent(&talk),
        Command::OutcomeCreate(OutcomeCreate {
            id: None,
            project: launch.clone(),
            parent: Some(press.clone()),
            title: "Photos".into(),
            rank: None,
        }),
    ));
    assert_eq!(outcome(&w, &part).keeper, None);
    // Moved top level and back, it is given no keeper either.
    for parent in [None, Some(press.clone())] {
        w.ok(
            w.member(),
            Command::OutcomeMove(OutcomeMove {
                outcome: part.clone(),
                parent: parent.clone(),
                rank: None,
            }),
        );
        assert_eq!(outcome(&w, &part).keeper, None);
    }
    let mut seen = Vec::new();
    let mut heard = |w: &World, events: Vec<Event>| -> Vec<(ThreadId, String)> {
        let said = told(&events);
        for (to, why) in &said {
            assert!(hidden(w, to), "{why} was told to {to}, not a hidden check-in");
            assert!(*to != talk && *to != budget);
        }
        seen.extend(events);
        said
    };

    // A thread the budget discussion started works on it.
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let mut worker = new_thread(Some(&launch), "Print quotes");
    worker.role = Some(workhorse);
    let worker: ThreadId = made(&w.ok(World::agent(&budget), Command::ThreadCreate(worker)));
    let (item, _) = w.file(World::agent(&talk), item_under(&part, "The photos"));
    w.claim(&worker, &item, 60_000).unwrap();
    w.pass(61_000);
    let events = w.tick();
    let said = heard(&w, events);
    assert_eq!(said.iter().map(|(_, why)| why.as_str()).collect::<Vec<_>>(), ["A lease lapsed: The photos"]);
    w.claim(&worker, &item, 60_000).unwrap();
    let stuck = w.ok(
        World::agent(&worker),
        Command::ItemStuck(ItemStuck {
            retention_sources: Default::default(),
            item: item.clone(),
            reason: "No photographer".into(),
            epoch: None,
        }),
    );
    assert_eq!(heard(&w, stuck.events)[0].1, "Stuck: The photos");

    // Closed with nothing waiting on it, then sent back.
    let closed = w.close(&item, "Sent to the printer");
    assert_eq!(heard(&w, closed.events).into_iter().map(|(_, why)| why).collect::<Vec<_>>(), ["Closed: The photos"]);
    let back = w.ok(
        w.member(),
        Command::ItemReopen(ItemNote {
            retention_sources: Default::default(),
            item: item.clone(),
            note: "The wrong crop".into(),
        }),
    );
    assert_eq!(heard(&w, back.events).into_iter().map(|(_, why)| why).collect::<Vec<_>>(), ["Sent back: The photos"]);

    // A wait on a hold resolves: ready with nobody on it, placed in a
    // check-in too.
    let (later, _) = w.file(
        World::agent(&talk),
        item_under(&press, "Book the print run"),
    );
    let hold: HoldId = made(&w.ok(
        World::agent(&talk),
        Command::HoldSet(HoldSet {
            retention_sources: Default::default(),
            id: None,
            reason: "Until the budget is agreed".into(),
            releases: Releases::Go { member: None },
            items: vec![later.clone()],
        }),
    ));
    let released = w.ok(
        w.member(),
        Command::HoldRelease(OnHold { hold: hold.clone() }),
    );
    let said = heard(&w, released.events);
    let line = format!("- Ready, and nobody has it: Book the print run (`{later}`)");
    // In that task's worker (HM-2).
    let hive = said.iter().find(|(_, why)| line.ends_with(why.as_str())).map(|(to, _)| to.clone()).expect("told of the ready task");
    assert_eq!(thread(&w, &hive).origin.hub_scope(), Some(&ReactionScope::Item { item: later.clone() }));
    let waiting: Vec<String> = thread(&w, &hive).queued.into_iter().filter(|m| m.id.starts_with(pill_record::TOLD)).map(|m| m.text).collect();
    assert!(waiting.iter().any(|text| text.lines().any(|l| l == line)), "{line} not in {waiting:?}");

    // A report that joins open work.
    let mut first = item_under(&press, "The printer's reply");
    first.things = vec![about("printer-reply")];
    w.file(World::agent(&talk), first);
    let mut again = item_under(&press, "The printer wrote again");
    again.things = vec![about("printer-reply")];
    let joined = w.ok(World::agent(&worker), Command::ItemFile(again));
    let merged = matches!(joined.output, Output::Filed { how: FiledAs::Merged, .. });
    let said = heard(&w, joined.events);
    if merged {
        assert!(said.iter().any(|(_, why)| why == "A report joined: The printer's reply"), "{said:?}");
    }

    // Neither discussion was told any of it, queued or steered.
    for discussion in [&talk, &budget] {
        let work = work_told_to(&w, discussion, &seen);
        assert!(work.is_empty(), "{discussion} was told {work:?}");
    }
}

/// A keeper is metadata (HM-1): the member, or the thread recorded as the
/// keeper, hands it over, with why, to an open Hive thread of its project,
/// and a line says so; nobody else does. Handed over, it routes nothing:
/// what happens under the outcome is told to a hidden check-in all the
/// same. Archived or removed, a keeper is forgotten: nothing is handed on,
/// and no discussion is opened or woken for it.
#[test]
fn a_keeper_is_handed_over_and_forgotten_and_routes_nothing() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let budget = w.discussion(&launch, "The budget");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let worker = w.thread(Some(&launch), "Print quotes");
    let elsewhere = w.project("The office move");
    let other = w.discussion(&elsewhere, "Boxes");

    // Kept by nobody: only the member (or a check-in) hands it over.
    let refused = w.refused(World::agent(&budget), hand_over(&press, &budget, "Mine now"));
    assert!(refused.to_string().contains("no keeper"), "{refused}");
    w.ok(w.member(), hand_over(&press, &talk, "The kit discussion follows it"));
    assert_eq!(outcome(&w, &press).keeper, Some(talk.clone()));
    let refused = w.refused(World::agent(&budget), hand_over(&press, &budget, "Mine now"));
    assert!(refused.to_string().contains(talk.as_str()), "{refused}");
    let old_notes = w.discussion(&launch, "Old notes");
    w.ok(
        w.member(),
        Command::ThreadArchive(OnThread {
            thread: old_notes.clone(),
        }),
    );
    for to in [&worker, &other, &old_notes] {
        assert!(matches!(
            w.refused(World::agent(&talk), hand_over(&press, to, "Over to you")),
            Rejected::Invalid { .. }
        ));
    }
    assert!(matches!(
        w.refused(World::agent(&talk), hand_over(&press, &budget, " ")),
        Rejected::Invalid { .. }
    ));
    let given = w.ok(
        World::agent(&talk),
        hand_over(&press, &budget, "The budget decides the print run"),
    );
    let line = events_of(&given.events, EventKind::OutcomeHandedOver)[0];
    assert_eq!(line.detail["from"], talk.to_string());
    assert_eq!(line.detail["to"], budget.to_string());
    assert_eq!(line.detail["why"], "The budget decides the print run");
    assert_eq!(outcome(&w, &press).keeper, Some(budget.clone()));
    assert!(told(&given.events).is_empty(), "handing over tells nobody");
    assert!(matches!(
        w.ok(World::agent(&budget), hand_over(&press, &budget, "Again"))
            .output,
        Output::Skipped { .. }
    ));

    // Its keeper is not told of what happens under it.
    let (item, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    let closed = w.close(&item, "Shot");
    let said = told(&closed.events);
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(hidden(&w, &said[0].0) && said[0].0 != budget);
    assert!(work_told_to(&w, &budget, &closed.events).is_empty());

    // Archived: forgotten, handed to nobody, nothing opened or woken.
    let threads = w.store.all::<Thread>().unwrap().len();
    let archived = w.ok(
        w.member(),
        Command::ThreadArchive(OnThread {
            thread: budget.clone(),
        }),
    );
    let line = events_of(&archived.events, EventKind::OutcomeHandedOver)[0];
    assert_eq!(line.detail["from"], budget.to_string());
    assert_eq!(line.detail["to"], serde_json::Value::Null);
    assert_eq!(line.detail["by"], serde_json::json!(Actor::Hub));
    assert_eq!(outcome(&w, &press).keeper, None);
    assert!(events_of(&archived.events, EventKind::ThreadCreated).is_empty());
    assert!(told(&archived.events).is_empty());
    assert!(events_of(&archived.events, EventKind::ThreadMessageQueued).is_empty());
    assert_eq!(w.store.all::<Thread>().unwrap().len(), threads, "no discussion opened for it");
    // Removed, the same.
    w.ok(w.member(), hand_over(&press, &talk, "Back to the kit"));
    let removed = w.ok(
        w.member(),
        Command::ThreadRemove(OnThread { thread: talk.clone() }.into()),
    );
    assert_eq!(outcome(&w, &press).keeper, None);
    assert!(events_of(&removed.events, EventKind::ThreadCreated).is_empty());
    assert!(told(&removed.events).is_empty());
}

/// A project's own hidden Hive check-in steers its outcomes: it hands one
/// over, kept by nobody or by a Hive thread it sees that the member did
/// not start, to an open Hive discussion of the project. A keeper the
/// member chose (their own discussion) is theirs: the check-in is refused,
/// naming it. Never one kept across a sealed wall (refused without naming
/// it), never another project's outcome, and never to a hidden check-in or
/// a thread that is not Hive; a visible Hive discussion that keeps nothing
/// still may not.
#[test]
fn a_hive_check_in_hands_over_its_own_projects_outcomes_within_sight() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let worker = w.thread(Some(&launch), "Print quotes");
    // Two Hive seats the project's Hive started, not the member.
    let hive_role = w.project_role(&launch, ProjectRole::Hive);
    let lead = w.thread_in(&launch, &hive_role, "Lead");
    let deputy = w.thread_in(&launch, &hive_role, "Deputy");
    for seat in [&lead, &deputy] {
        assert!(matches!(thread(&w, seat).origin, ThreadOrigin::Thread { .. }), "the premise: {seat} is not the member's");
    }
    assert!(matches!(thread(&w, &talk).origin, ThreadOrigin::Member { .. }), "the premise: the member's discussion");
    // Open work under it, then the project's periodic check-in comes due:
    // a hidden Hive check-in (an inactive project's beat is passed over).
    w.file(World::agent(&talk), item_under(&press, "The photos"));
    w.pass(10 * MINUTE);
    w.tick();
    let hive = check_in(&w, &launch);

    // Kept by nobody: the check-in hands it over.
    let given = w.ok(World::agent(&hive), hand_over(&press, &lead, "The lead steers it"));
    let line = events_of(&given.events, EventKind::OutcomeHandedOver)[0];
    assert_eq!(line.detail["to"], lead.to_string());
    assert_eq!(outcome(&w, &press).keeper, Some(lead.clone()));
    // Kept by a Hive seat it sees: it hands it over again.
    w.ok(World::agent(&hive), hand_over(&press, &deputy, "The deputy takes the print run"));
    assert_eq!(outcome(&w, &press).keeper, Some(deputy.clone()));
    // A visible Hive discussion that does not keep it still may not.
    let refused = w.refused(World::agent(&talk), hand_over(&press, &talk, "Mine again"));
    assert!(refused.to_string().contains(deputy.as_str()), "{refused}");
    assert_eq!(outcome(&w, &press).keeper, Some(deputy.clone()));

    // Never to a hidden check-in or a thread that is not Hive.
    for to in [&hive, &worker] {
        assert!(matches!(
            w.refused(World::agent(&hive), hand_over(&press, to, "Over to you")),
            Rejected::Invalid { .. }
        ));
    }
    assert_eq!(outcome(&w, &press).keeper, Some(deputy.clone()));

    // Kept by the member's own discussion: the member's choice stands.
    w.ok(w.member(), hand_over(&press, &talk, "I lead the kit"));
    let refused = w.refused(World::agent(&hive), hand_over(&press, &lead, "The lead steers it"));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused}");
    assert_eq!(words(&refused), format!("{talk} keeps this outcome; only it or the member hands it over"));
    assert_eq!(outcome(&w, &press).keeper, Some(talk.clone()));

    // Another project's check-in may not, kept or not.
    let elsewhere = w.project("The office move");
    let boxes = w.discussion(&elsewhere, "Boxes");
    let moving: OutcomeId = made(&w.ok(
        w.member(),
        Command::OutcomeCreate(OutcomeCreate { id: None, project: elsewhere.clone(), parent: None, title: "Moved in".into(), rank: None }),
    ));
    w.file(World::agent(&boxes), item_under(&moving, "Pack the books"));
    w.pass(10 * MINUTE);
    w.tick();
    let theirs = check_in(&w, &elsewhere);
    assert!(theirs != hive);
    for to in [&lead, &deputy] {
        assert!(matches!(
            w.refused(World::agent(&theirs), hand_over(&press, to, "Ours now")),
            Rejected::NotAllowed { .. }
        ));
    }
    let unkept: OutcomeId = made(&w.ok(
        w.member(),
        Command::OutcomeCreate(OutcomeCreate { id: None, project: launch.clone(), parent: None, title: "Website".into(), rank: None }),
    ));
    assert!(matches!(
        w.refused(World::agent(&theirs), hand_over(&unkept, &lead, "Ours now")),
        Rejected::NotAllowed { .. }
    ));
    assert_eq!(outcome(&w, &unkept).keeper, None);

    // A keeper gone behind a sealed wall is never overwritten by the
    // project's check-in (the current one), nor named to it: refused in
    // words that neither name it nor say a check-in hands it over.
    let hive = check_in(&w, &launch);
    w.ok(w.member(), hand_over(&press, &deputy, "The deputy takes it back"));
    let vault = w.project("Vault");
    let sealed: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: vault.clone(), compartment: Some(sealed) }));
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: deputy.clone(), project: Some(vault.clone()) }));
    let refused = w.refused(World::agent(&hive), hand_over(&press, &lead, "Back to the lead"));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused}");
    assert_eq!(words(&refused), "only the member hands this outcome over");
    assert!(!refused.to_string().contains(deputy.as_str()), "{refused}");
    assert_eq!(outcome(&w, &press).keeper, Some(deputy.clone()));
}

/// Handing an outcome to the thread that keeps it already changes nothing,
/// and the words say how to replace that keeper: pass a different open
/// Hive discussion. The same from the member, the keeper itself, or the
/// project's hidden check-in, which may otherwise hand it over.
#[test]
fn handing_an_outcome_to_its_own_keeper_says_to_pass_another_hive_thread() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let hive_role = w.project_role(&launch, ProjectRole::Hive);
    let lead = w.thread_in(&launch, &hive_role, "Lead");
    w.file(World::agent(&talk), item_under(&press, "The photos"));
    w.pass(10 * MINUTE);
    w.tick();
    let hive = check_in(&w, &launch);
    w.ok(World::agent(&hive), hand_over(&press, &lead, "The lead steers it"));
    assert_eq!(outcome(&w, &press).keeper, Some(lead.clone()));

    for by in [w.member(), World::agent(&lead), World::agent(&hive)] {
        let again = w.ok(by.clone(), hand_over(&press, &lead, "The lead keeps it"));
        assert!(
            matches!(&again.output, Output::Skipped { reason } if reason.contains("already keeps this outcome") && reason.contains("pass a different open Hive discussion")),
            "{by:?}: {:?}",
            again.output
        );
        assert!(events_of(&again.events, EventKind::OutcomeHandedOver).is_empty(), "{by:?}");
        assert_eq!(outcome(&w, &press).keeper, Some(lead.clone()), "{by:?}");
    }
}

/// The words of a refusal.
fn words(refused: &Rejected) -> String {
    match refused {
        Rejected::NotAllowed { reason } => reason.clone(),
        other => other.to_string(),
    }
}

/// The `thread.linked` lines that say a discussion works on an outcome.
fn works_on(applied: &Applied) -> Vec<&Event> {
    events_of(&applied.events, EventKind::ThreadLinked)
        .into_iter()
        .filter(|e| e.detail.get("works_on").is_some())
        .collect()
}

/// A second Hive discussion works on what the press kit discussion is
/// recorded as keeping (handed to it by the member): starting a thread on
/// it, filing under it and claiming its items go ahead, and the budget
/// discussion is linked to the outcome, once, so it is listed among the
/// outcome's discussions. The keeper's helpers and the member are not
/// linked: they work for the keeper or for themselves. An outcome nobody
/// keeps, as every outcome accepted since HM-1, links nobody.
#[test]
fn a_second_discussion_works_on_a_kept_outcome_and_is_linked() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let budget = w.discussion(&launch, "The budget");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let (by, create) = start(&budget, &launch, "Early photos", &press);
    assert!(works_on(&w.ok(by, create)).is_empty(), "kept by nobody, it links nobody");
    w.ok(w.member(), hand_over(&press, &talk, "The kit discussion follows it"));
    let (item, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    let (proofs, _) = w.file(World::agent(&talk), item_under(&press, "The proofs"));

    let (by, create) = start(&budget, &launch, "Photos", &press);
    let started = w.ok(by, create);
    let lines = works_on(&started);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].row.id, budget.to_string());
    assert_eq!(lines[0].detail["works_on"], "starting a thread on it");
    assert_eq!(lines[0].detail["keeper"], talk.to_string());
    let row = w.store.find::<Thread>(budget.as_str()).unwrap().unwrap();
    assert!(row.outcomes.contains(&press));
    // Once linked, filing and claiming link it no more.
    let filed = w.ok(
        World::agent(&budget),
        Command::ItemFile(item_under(&press, "Captions")),
    );
    assert!(works_on(&filed).is_empty());
    let claimed = w.claim(&budget, &item, 60_000).unwrap();
    assert!(works_on(&claimed).is_empty());
    assert_eq!(outcome(&w, &press).keeper, Some(talk.clone()));

    // The keeper, a thread it started and the member are not linked.
    let (by, create) = start(&talk, &launch, "Proofs", &press);
    let made_by_keeper = w.ok(by, create);
    assert!(works_on(&made_by_keeper).is_empty());
    let helper: ThreadId = made(&made_by_keeper);
    let claimed = w.claim(&helper, &proofs, 60_000).unwrap();
    assert!(works_on(&claimed).is_empty());
    let by_member = w.ok(w.member(), Command::ItemFile(item_under(&press, "Quotes")));
    assert!(works_on(&by_member).is_empty());
    // An outcome nobody keeps links nobody.
    let open: OutcomeId = made(&w.ok(
        w.member(),
        Command::OutcomeCreate(OutcomeCreate {
            id: None,
            project: launch.clone(),
            parent: None,
            title: "Website".into(),
            rank: None,
        }),
    ));
    let filed = w.ok(
        World::agent(&budget),
        Command::ItemFile(item_under(&open, "Landing page")),
    );
    assert!(works_on(&filed).is_empty());
}

/// A Hive discussion that claims, again, an item it already holds takes up
/// its outcome as a first claim does: an outcome handed to a keeper since
/// the first claim links the discussion now, once.
#[test]
fn claiming_again_after_a_hand_over_links_the_holder() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let budget = w.discussion(&launch, "The budget");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let (item, _) = w.file(World::agent(&budget), item_under(&press, "The photos"));
    let first = w.claim(&budget, &item, 60_000).unwrap();
    assert!(works_on(&first).is_empty(), "kept by nobody, it links nobody");

    w.ok(w.member(), hand_over(&press, &talk, "The kit discussion follows it"));
    let again = w.claim(&budget, &item, 60_000).unwrap();
    let lines = works_on(&again);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].row.id, budget.to_string());
    assert_eq!(lines[0].detail["works_on"], "claiming its items");
    assert_eq!(lines[0].detail["keeper"], talk.to_string());
    assert!(thread(&w, &budget).outcomes.contains(&press));
    assert_eq!(w.item(&item).claim.expect("still claimed").thread, budget);

    let once_more = w.claim(&budget, &item, 60_000).unwrap();
    assert!(works_on(&once_more).is_empty(), "linked once");
}

/// The proofs are approved, so the print run, which waited only on them,
/// starts by rule: the thread that claimed it starts it, and nobody is
/// woken. One nobody has claimed is Hive's to place: Hive is woken to place
/// it, and not told of the close as well. The invite waits on the proofs
/// and on a hold: when the proofs close, Hive hears of both, in a hidden
/// check-in.
#[test]
fn a_next_item_that_only_waited_starts_by_rule_and_wakes_hive_only_when_unclaimed() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    // Three closes here come within a close burst's window: its micro
    // check-in would wake Hive in their place (`claim_liveness_and_revocation`).
    no_micro_check_ins(&mut w, &launch);
    let talk = w.discussion(&launch, "The press kit");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let (proofs, _) = w.file(World::agent(&talk), item_under(&press, "Proofs"));
    let mut print = item_under(&press, "Print run");
    print.waits_on = vec![waits_on_item(&proofs)];
    let (print, _) = w.file(World::agent(&talk), print);
    let printer = w.thread(Some(&launch), "Printer");
    w.claim(&printer, &print, 60_000).unwrap();

    let closed = w.close(&proofs, "Approved");
    assert!(
        told(&closed.events).is_empty(),
        "{:?}",
        told(&closed.events)
    );
    let resolved = events_of(&closed.events, EventKind::ItemWaitResolved);
    assert_eq!(resolved[0].row.id, print.to_string());
    assert_eq!(resolved[0].detail["ready"], true);

    // Nobody has claimed it: Hive is woken to place it, in a fresh
    // check-in rather than behind its keeper.
    let (cover, _) = w.file(World::agent(&talk), item_under(&press, "Cover"));
    let mut bind = item_under(&press, "Binding");
    bind.waits_on = vec![waits_on_item(&cover)];
    let (bind, _) = w.file(World::agent(&talk), bind);
    let closed = w.close(&cover, "Approved");
    let ready = told(&closed.events);
    assert_eq!(ready.len(), 1, "{ready:?}");
    assert_eq!(ready[0].1, format!("Ready, and nobody has it: Binding (`{bind}`)"));
    assert_ne!(ready[0].0, talk);
    assert!(w.store.find::<Thread>(ready[0].0.as_str()).unwrap().unwrap().origin.is_hidden_hub());

    let (second, _) = w.file(World::agent(&talk), item_under(&press, "Second proofs"));
    let mut invite = item_under(&press, "Invite");
    invite.waits_on = vec![waits_on_item(&second)];
    let (invite, _) = w.file(World::agent(&talk), invite);
    w.ok(
        World::agent(&talk),
        Command::HoldSet(HoldSet {
            retention_sources: Default::default(),
            id: None,
            reason: "Until the venue is booked".into(),
            releases: Releases::Go { member: None },
            items: vec![invite],
        }),
    );
    let closed = w.close(&second, "Approved");
    let said = told(&closed.events);
    assert!(said.iter().all(|(to, _)| hidden(&w, to) && *to != talk), "{said:?}");
    let heard: Vec<String> = said.into_iter().map(|(_, why)| why).collect();
    assert_eq!(heard, ["A wait resolved: Invite", "Closed: Second proofs"]);
}

/// Approvals follow the gates: from under Hive, an approval for a gate the
/// member set to `ask` reaches the member, by way of the Hive thread that
/// started the asker, which is never told of it; one for a gate
/// handed to Hive, or for no gate, is Hive's to answer. Hive is a hidden
/// check-in here, never a discussion (HM-1), though any discussion of the
/// project may answer.
#[test]
fn approvals_follow_the_gates() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Post the roster");
    let mut gates = default_gates();
    for gate in &mut gates {
        if gate.name == "spends" {
            gate.decides = Decides::Hive;
        }
    }
    w.ok(
        w.member(),
        Command::ProjectSetGates(ProjectSetGates {
            project: launch.clone(),
            gates,
        }),
    );
    let approve = |gate: Option<&str>| {
        let mut part = PartKind::Approve.example();
        part["id"] = "p1".into();
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: None,
            thread: Some(worker.clone()),
            to: None,
            title: "Post it?".into(),
            attachments: Vec::new(),
            blocking: false,
            gate: gate.map(str::to_owned),
            gates: Vec::new(),
            parts: vec![serde_json::from_value(part).unwrap()],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        })
    };
    let raised = |w: &mut World, gate: Option<&str>| -> Ask {
        match w.ok(World::agent(&worker), approve(gate)).output {
            Output::Raised { ask } => *ask,
            other => panic!("{other:?}"),
        }
    };
    // The member's: by way of the Hive thread that started the worker,
    // which is never told of it.
    let applied = w.ok(World::agent(&worker), approve(Some("outside")));
    assert!(events_of(&applied.events, EventKind::HiveTold).is_empty(), "{:?}", events_of(&applied.events, EventKind::HiveTold));
    let asked = match applied.output {
        Output::Raised { ask } => *ask,
        other => panic!("{other:?}"),
    };
    assert_eq!((asked.for_hive, asked.via), (None, Some(talk.clone())));
    let handed = raised(&mut w, Some("spends"));
    let hive = check_in(&w, &launch);
    assert_eq!((handed.for_hive, handed.via), (Some(hive.clone()), None));
    let plain = raised(&mut w, None);
    assert_eq!(plain.for_hive, Some(hive.clone()));
    assert!(work_told_to(&w, &talk, &[]).is_empty());
    w.ok(World::agent(&talk), answer(&handed.id, AnswerValue::Yes));
}

/// What Hive is told waits as one message in its check-in's queue, a line
/// for each, until a turn takes it. A turn of the check-in's own is never
/// steered into (B67): what comes while it runs waits for its next turn,
/// joining one message. The discussion the outcome was accepted in hears
/// none of it, and Hive is not told of what it did itself. (All of one task
/// here: since HM-2 a task's worker is that task's.)
#[test]
fn what_a_check_in_is_told_comes_in_one_turn() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let worker = w.thread(Some(&launch), "Print quotes");
    let (photos, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    let told_to = |w: &World, id: &ThreadId| -> Vec<QueuedMessage> {
        thread(w, id).queued.into_iter().filter(|m| m.id.starts_with(pill_record::TOLD)).collect()
    };

    w.claim(&worker, &photos, 60_000).unwrap();
    let stuck = w.ok(
        World::agent(&worker),
        Command::ItemStuck(ItemStuck {
            retention_sources: Default::default(),
            item: photos.clone(),
            reason: "No photographer".into(),
            epoch: None,
        }),
    );
    let hive = told(&stuck.events)[0].0.clone();
    assert!(hidden(&w, &hive));
    let closed = w.close(&photos, "Signed off");
    assert_eq!(told(&closed.events)[0].0, hive);
    let one = told_to(&w, &hive);
    assert_eq!(one.len(), 1, "{one:?}");
    assert_eq!(one[0].by, Actor::Hub);
    assert!(one[0].text.contains("- Stuck: The photos") && one[0].text.contains("- Closed: The photos"), "{}", one[0].text);

    // A turn takes it; what comes while it runs is queued for its next turn,
    // never steered into a check-in's turn.
    w.ok(
        Actor::Hub,
        Command::HubTurnWanted(TurnWanted {
            thread: hive.clone(),
            person_waiting: false,
            move_up_only_if_queued: false,
        }),
    );
    assert_eq!(thread(&w, &hive).state, ThreadState::Running);
    w.ok(
        Actor::Hub,
        Command::HubQueuedSent(QueuedOne {
            thread: hive.clone(),
            message: one[0].id.clone(),
        }),
    );
    let reopened = w.ok(
        w.member(),
        Command::ItemReopen(ItemNote {
            retention_sources: Default::default(),
            item: photos.clone(),
            note: "The wrong crop".into(),
        }),
    );
    assert_eq!(told(&reopened.events)[0].0, hive, "the task's worker hears of it");
    assert!(events_of(&reopened.events, EventKind::ThreadSteered).is_empty());
    let next = told_to(&w, &hive);
    assert_eq!(next.len(), 1, "one for its next turn: {next:?}");
    assert!(next[0].text.starts_with("What happened:\n- Sent back: The photos\n- React:"), "{}", next[0].text);
    assert!(work_told_to(&w, &talk, &reopened.events).is_empty());

    // What it does itself it is not told of.
    let dropped = w.ok(
        World::agent(&hive),
        Command::ItemDrop(ItemNote {
            retention_sources: Default::default(),
            item: photos.clone(),
            note: "Not needed after all".into(),
        }),
    );
    assert!(told(&dropped.events).is_empty());
    assert_eq!(told_to(&w, &hive), next);
}

/// An item that waits on two is not ready when one of them closes, only
/// when both have.
#[test]
fn an_item_waiting_on_two_is_ready_only_when_both_close() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let (proofs, _) = w.file(World::agent(&talk), item_under(&press, "Proofs"));
    let (venue, _) = w.file(World::agent(&talk), item_under(&press, "Venue"));
    let mut print = item_under(&press, "Print run");
    print.waits_on = vec![waits_on_item(&proofs), waits_on_item(&venue)];
    w.file(World::agent(&talk), print);

    let closed = w.close(&proofs, "Approved");
    let resolved = events_of(&closed.events, EventKind::ItemWaitResolved);
    assert_eq!(resolved[0].detail["ready"], false);
    let closed = w.close(&venue, "Booked");
    let resolved = events_of(&closed.events, EventKind::ItemWaitResolved);
    assert_eq!(resolved[0].detail["ready"], true);
}

/// The keeper's helpers go ahead however they were started and however
/// deep: a thread it started, one that thread started, a helper its harness
/// started, and a helper of that helper.
#[test]
fn the_keepers_helpers_go_ahead_however_deep() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let mut items = Vec::new();
    for title in ["Photos", "Captions", "Quotes", "Layout"] {
        items.push(w.file(World::agent(&talk), item_under(&press, title)).0);
    }

    let (by, create) = start(&talk, &launch, "Photos", &press);
    let first: ThreadId = made(&w.ok(by, create));
    let (by, create) = start(&first, &launch, "Captions", &press);
    let second: ThreadId = made(&w.ok(by, create));
    w.claim(&second, &items[1], 60_000).unwrap();

    // A helper the keeper's harness starts, and one of that helper's.
    let running = |w: &mut World, thread: &ThreadId| {
        w.ok(
            w.member(),
            Command::ThreadSend(ThreadText {
                thread: thread.clone(),
                text: "Go on".into(),
                mentions: Vec::new(),
                execution_target: None,
                draft: None,
            }),
        );
        w.hub(Command::HubTurnWanted(TurnWanted {
            thread: thread.clone(),
            person_waiting: false,
            move_up_only_if_queued: false,
        }))
        .unwrap();
    };
    let helper = |w: &mut World, parent: &ThreadId, title: &str| -> ThreadId {
        made(
            &w.hub(Command::HubHelperWanted(HelperWanted {
                id: None,
                parent: parent.clone(),
                title: title.into(),
                role: None,
                role_name: None,
                harness: None,
                model: None,
                item: None,
                no_queue: false,
                wait_mode: None,
                caller_in_vm: None,
                caller_node: None,
            }))
            .unwrap(),
        )
    };
    running(&mut w, &talk);
    let third = helper(&mut w, &talk, "Find quotes");
    w.claim(&third, &items[2], 60_000).unwrap();
    let fourth = helper(&mut w, &third, "Lay it out");
    w.claim(&fourth, &items[3], 60_000).unwrap();
}

/// HM-1: a discussion whose turn runs is never steered what happens to the
/// project's work, nor is it queued for later: the questions of the
/// workers it started and an item of its outcome that is stuck go to a
/// hidden check-in. Its turn runs on as it was, its queue empty.
#[test]
fn a_running_discussion_is_never_steered_workers_questions_or_what_happens_to_its_items() {
    let mut w = World::new();
    w.place("The office machine", 8);
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let press = accepted(&mut w, &talk, "Press kit ready");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let mut workers = Vec::new();
    for title in ["Print quotes", "Photo shoot"] {
        let mut worker = new_thread(Some(&launch), title);
        worker.role = Some(workhorse.clone());
        workers.push(made::<ThreadId>(&w.ok(World::agent(&talk), Command::ThreadCreate(worker))));
    }
    let started = w.hub(Command::HubTurnWanted(TurnWanted { thread: talk.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    assert_eq!(started.output, Output::Started);
    let turn = thread(&w, &talk).turn.unwrap();
    // Its node has what the turn started on (the answer to its proposal).
    let took = thread(&w, &talk).queued[0].id.clone();
    w.hub(Command::HubQueuedSent(QueuedOne { thread: talk.clone(), message: took })).unwrap();
    let mut seen = Vec::new();

    for (worker, title) in workers.iter().zip(["Print quotes", "Photo shoot"]) {
        let question = AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: None,
            thread: Some(worker.clone()),
            to: None,
            title: format!("Which quarter for {title}?"),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            parts: vec![serde_json::from_value(PartKind::Text.example()).unwrap()],
            together: false,
            brief: pill_proto::Brief { context: format!("The {title} work needs a quarter set before it can be booked; the answer decides when it runs."), ..Default::default() },
            blocks: Vec::new(),
        };
        let asked = w.ok(World::agent(worker), Command::AskRaise(question));
        let said = told(&asked.events);
        assert_eq!(said.len(), 1, "{said:?}");
        assert!(hidden(&w, &said[0].0) && said[0].0 != talk);
        assert_eq!(said[0].1, format!("A question from {title}"));
        let for_hive = match &asked.output {
            Output::Raised { ask } => ask.for_hive.clone(),
            other => panic!("{other:?}"),
        };
        assert_eq!(for_hive, Some(said[0].0.clone()), "the check-in takes it");
        seen.extend(asked.events);
    }

    let (item, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    w.claim(&workers[1], &item, 60_000).unwrap();
    let stuck = w.ok(World::agent(&workers[1]), Command::ItemStuck(ItemStuck { retention_sources: Default::default(), item: item.clone(), reason: "No photographer".into(), epoch: None }));
    let said = told(&stuck.events);
    assert!(hidden(&w, &said[0].0) && said[0].0 != talk);
    seen.extend(stuck.events);

    assert!(work_told_to(&w, &talk, &seen).is_empty(), "{:?}", work_told_to(&w, &talk, &seen));
    let row = thread(&w, &talk);
    assert_eq!((row.state, row.turn), (ThreadState::Running, Some(turn)));
    assert!(row.queued.is_empty(), "nothing waits for it: {:?}", row.queued);
}

/// A playbook of one step in the project's workhorse role, filed by hand.
fn one_step_book(w: &mut World, project: &ProjectId) -> PlaybookId {
    let workhorse = w.project_role(project, ProjectRole::Workhorse);
    let step = PlaybookStep {
        title: "Implement".into(),
        role: Some(workhorse),
        closes_on: ClosesOn::Manual,
        gate: Vec::new(),
        loops: false,
        waits_on: None,
        max_runs: None,
        side_by_side: Vec::new(),
        auto_dispatch: false,
        wait_rules: Vec::new(),
    };
    made(&w.ok(
        w.member(),
        Command::PlaybookCreate(PlaybookCreate {
            id: None,
            scope: Scope::Project { project: project.clone() },
            name: "Build".into(),
            guidance: String::new(),
            steps: vec![step],
        }),
    ))
}

/// A part under `parent`, as the member makes it.
fn part_of(w: &mut World, project: &ProjectId, parent: &OutcomeId, title: &str) -> OutcomeId {
    made(&w.ok(
        w.member(),
        Command::OutcomeCreate(OutcomeCreate {
            id: None,
            project: project.clone(),
            parent: Some(parent.clone()),
            title: title.into(),
            rank: None,
        }),
    ))
}

/// A wake on `thread` due in an hour, an hour and a half passed and ticked:
/// whether it fired. While its project is held only a kept thread's does.
fn wake_fires(w: &mut World, thread: &ThreadId) -> bool {
    let wake: WakeId = made(&w.ok(
        w.member(),
        Command::WakeSet(WakeSet { id: None, target: WakeTarget::Thread { thread: thread.clone() }, due_at: Some(w.now + HOUR), event: None }),
    ));
    w.pass(HOUR + HOUR / 2);
    w.tick();
    w.store.find::<Wake>(wake.as_str()).unwrap().unwrap().state == WakeState::Fired
}

/// What a second Hive discussion did on an outcome a legacy keeper keeps:
/// filed under it, started a part of it from a playbook and claimed one of
/// its items. Each `works_on` line it brought, by what it did; a refusal
/// brings none.
struct Took {
    lines: Vec<String>,
    /// Whether a wake on it fired after filing and the playbook, before the
    /// claim (a claim of kept work keeps a thread through a pause anyway).
    ran_before_claim: Option<bool>,
}

fn take_up(reads_only: bool, paused: bool) -> (World, ThreadId, OutcomeId, OutcomeId, Took) {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "The press kit");
    let other = w.discussion(&launch, "The budget");
    let press = accepted(&mut w, &talk, "Press kit ready");
    w.ok(w.member(), hand_over(&press, &talk, "The kit discussion follows it"));
    let (photos, _) = w.file(World::agent(&talk), item_under(&press, "The photos"));
    let book = one_step_book(&mut w, &launch);
    let first = part_of(&mut w, &launch, &press, "First round");
    if reads_only {
        let hive_role = w.project_role(&launch, ProjectRole::Hive);
        w.ok(
            w.member(),
            Command::RoleUpdate(serde_json::from_value(serde_json::json!({ "role": hive_role, "reads_only": true })).unwrap()),
        );
    }
    if paused {
        w.ok(
            w.member(),
            Command::ProjectPause(ProjectPause {
                project: launch.clone(),
                reason: "On hold".into(),
                keep: Keep { outcomes: vec![press.clone()], ..Keep::default() },
            }),
        );
    }
    assert!(thread(&w, &other).outcomes.is_empty(), "linked to nothing before");
    let mut lines = Vec::new();
    let mut note = |applied: Result<Applied, Rejected>| {
        if let Ok(applied) = applied {
            lines.extend(works_on(&applied).into_iter().map(|e| {
                assert_eq!(e.row.id, other.to_string());
                e.detail["works_on"].as_str().unwrap().to_owned()
            }));
        }
    };
    note(w.send(World::agent(&other), Command::ItemFile(item_under(&press, "Captions"))));
    note(w.send(
        World::agent(&other),
        Command::PlaybookFile(PlaybookFile { playbook: book, outcome: first.clone(), title: "Round one".into(), repeat: false }),
    ));
    let ran_before_claim = paused.then(|| wake_fires(&mut w, &other));
    let claimed = w.claim(&other, &photos, 60_000);
    assert!(claimed.is_ok(), "a kept item stays open to claim: {claimed:?}");
    note(claimed);
    (w, other, press, first, Took { lines, ran_before_claim })
}

/// A Hive whose role only reads is seated as a worker: taking up an outcome
/// a legacy keeper keeps (filing under it, starting a part of it from a
/// playbook, claiming its items) links it to nothing, paused or active, so
/// it is never kept through a pause by an outcome it was never given. A
/// writing Hive taking up the same outcome is linked as before.
#[test]
fn a_hive_that_only_reads_is_never_linked_to_a_kept_outcome() {
    for paused in [false, true] {
        let (w, reader, press, _, took) = take_up(true, paused);
        assert!(took.lines.is_empty(), "paused {paused}: a read-only Hive is linked: {:?}", took.lines);
        assert!(thread(&w, &reader).outcomes.is_empty(), "paused {paused}: its outcomes are unchanged");
        assert!(outcome(&w, &press).keeper.is_some(), "the legacy keeper still keeps it");
        if paused {
            assert_eq!(took.ran_before_claim, Some(false), "held by the pause, not kept through it by a link");
        }

        // Linked to the kept outcome as it files under it, and to the part
        // it starts from a playbook; the claim adds nothing.
        let (w, writer, press, first, took) = take_up(false, paused);
        assert_eq!(took.lines, ["filing under it", "starting it from a playbook"], "paused {paused}: a writing Hive is linked");
        assert_eq!(thread(&w, &writer).outcomes, vec![press.clone(), first]);
        if paused {
            assert_eq!(took.ran_before_claim, Some(true), "linked to the kept outcome, it runs through the pause");
        }
    }
}

/// The project's micro check-ins turned off by the member.
fn no_micro_check_ins(w: &mut World, project: &ProjectId) {
    let policy = serde_json::json!({ "name": "project.set_check_in_policy", "args": { "project": project, "micro_check_ins": false } });
    w.ok(w.member(), serde_json::from_value(policy).expect("a policy"));
}
