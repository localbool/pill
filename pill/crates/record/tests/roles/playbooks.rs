//! Playbooks: how this workspace handles one kind of work. The member makes
//! and changes them; an outcome's keeper starts the outcome from one, its
//! steps filed as items, each waiting on the steps it names; then Hive
//! adapts the plan, and each change is a line in the outcome's history.
//!
//! Run with `cargo test -p pill-record --test roles playbooks::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn step(title: &str, waits_on: Option<Vec<usize>>) -> PlaybookStep {
    PlaybookStep {
        title: title.into(),
        role: None,
        closes_on: ClosesOn::Manual,
        gate: Vec::new(),
        loops: false,
        waits_on,
        max_runs: None,
        side_by_side: Vec::new(),
        auto_dispatch: true,
        wait_rules: Vec::new(),
    }
}

fn bug_report(scope: Scope, steps: Vec<PlaybookStep>) -> Command {
    Command::PlaybookCreate(PlaybookCreate {
        id: None,
        scope,
        name: "A bug report".into(),
        guidance: "Reproduce it first; tell whoever reported it once the fix is on dev.".into(),
        steps,
    })
}

fn accepted(w: &mut World, discussion: &ThreadId, title: &str) -> OutcomeId {
    let ask: AskId = made(&w.ok(
        World::agent(discussion),
        Command::OutcomePropose(OutcomePropose {
            id: None,
            title: title.into(),
            statement: String::new(),
        }),
    ));
    let yes = w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask,
            part: "p1".into(),
            value: AnswerValue::Yes,
            through: "the app".into(),
            note: String::new(),
            expect_rev: None,
        }),
    );
    let event = events_of(&yes.events, EventKind::OutcomeAccepted)[0];
    event.detail["outcome"].as_str().unwrap().parse().unwrap()
}

fn file(playbook: &PlaybookId, outcome: &OutcomeId) -> Command {
    Command::PlaybookFile(PlaybookFile {
        playbook: playbook.clone(),
        outcome: outcome.clone(),
        title: "Login fails".into(),
        repeat: false,
    })
}

fn under(w: &World, outcome: &OutcomeId) -> Vec<Item> {
    let mut items: Vec<Item> = w
        .store
        .all::<Item>()
        .unwrap()
        .into_iter()
        .filter(|i| i.outcome.as_ref() == Some(outcome))
        .collect();
    items.sort_by_key(|i| i.created_rev);
    items
}

/// The member writes how bugs are handled: reproduce, fix (a loop with a
/// reviewer), tell the reporter once both are done. Its project's threads
/// may too (another project's only propose it, asked of the member), and a
/// playbook holds together: steps with titles, waits only on earlier
/// steps, roles it can use, one name in its scope.
#[test]
fn the_member_writes_a_playbook() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let other = w.project("The office move");
    let hive = w.hive(&launch);
    let elsewhere = w.project_role(&other, ProjectRole::Workhorse);
    let mut fix = step("Fix it", None);
    fix.loops = true;
    let steps = vec![
        step("Reproduce it", None),
        fix,
        step("Tell the reporter", Some(vec![0, 1])),
    ];
    let workspace = Scope::Project {
        project: launch.clone(),
    };

    // Section 10: its project's threads write one themselves, at once;
    // another project's is not theirs to write, but to propose: asked of
    // the member, never made on their word.
    let hives = Command::PlaybookCreate(PlaybookCreate {
        id: None,
        scope: workspace.clone(),
        name: "Hive's own".into(),
        guidance: String::new(),
        steps: steps.clone(),
    });
    assert!(matches!(w.ok(World::agent(&hive), hives).output, Output::Created { .. }));
    let proposed = w.ok(World::agent(&hive), bug_report(Scope::Project { project: other.clone() }, vec![step("Pack", None)]));
    assert!(matches!(proposed.output, Output::Raised { .. }), "{:?}", proposed.output);
    assert!(
        !w.store.all::<Playbook>().unwrap().iter().any(|p| p.scope == Scope::Project { project: other.clone() }),
        "another project's playbook made on a thread's word"
    );
    for bad in [
        Vec::new(),
        vec![step(" ", None)],
        vec![step("First", Some(vec![0]))],
        vec![step("First", None), step("Second", Some(vec![2]))],
    ] {
        assert!(matches!(
            w.refused(w.member(), bug_report(workspace.clone(), bad)),
            Rejected::Invalid { .. }
        ));
    }
    let mut foreign = step("Pack", None);
    foreign.role = Some(elsewhere);
    assert!(matches!(
        w.refused(
            w.member(),
            bug_report(
                Scope::Project {
                    project: launch.clone()
                },
                vec![foreign]
            )
        ),
        Rejected::Invalid { .. }
    ));
    let book: PlaybookId = made(&w.ok(w.member(), bug_report(workspace.clone(), steps.clone())));
    assert!(matches!(
        w.refused(w.member(), bug_report(workspace.clone(), steps)),
        Rejected::Conflict { .. }
    ));
    w.ok(
        w.member(),
        Command::PlaybookUpdate(PlaybookUpdate {
            playbook: book.clone(),
            name: None,
            guidance: Some("Reproduce it first.".into()),
            steps: None,
        }),
    );
    let row = w.store.find::<Playbook>(book.as_str()).unwrap().unwrap();
    assert_eq!(
        (row.guidance.as_str(), row.steps.len()),
        ("Reproduce it first.", 3)
    );
    w.ok(
        w.member(),
        Command::PlaybookRemove(OnPlaybook {
            playbook: book.clone(),
        }),
    );
    assert!(w.store.find::<Playbook>(book.as_str()).unwrap().is_none());
}

/// A bug comes in. A discussion starts it from the playbook (another than
/// the one that keeps it, which then works on it too): three items, the fix
/// waiting on the reproduction and looping, the message waiting on both.
/// Not twice, nor by a workhorse. Then Hive adapts the plan: the reproduction is dropped
/// with a reason, a step is added, the message goes to a person. Each is a
/// line in the outcome's history. An outcome that started from no playbook
/// keeps no such lines.
#[test]
fn an_outcome_starts_from_a_playbook_and_its_changes_are_kept() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "Login bug");
    let budget = w.discussion(&launch, "The budget");
    let worker = w.thread(Some(&launch), "A workhorse");
    let mut fix = step("Fix it", None);
    fix.loops = true;
    let book: PlaybookId = made(&w.ok(
        w.member(),
        bug_report(
            Scope::Project {
                project: launch.clone(),
            },
            vec![
                step("Reproduce it", None),
                fix,
                step("Tell the reporter", Some(vec![0, 1])),
            ],
        ),
    ));
    let bug = accepted(&mut w, &talk, "Login fails for some users");

    assert!(matches!(
        w.refused(World::agent(&worker), file(&book, &bug)),
        Rejected::NotAllowed { .. }
    ));
    // Another discussion may start it: no thread keeps it (HM-1), so the
    // discussion it was accepted in holds nothing back, and nothing is
    // linked for a keeper.
    let filed = w.ok(World::agent(&budget), file(&book, &bug));
    assert_eq!(events_of(&filed.events, EventKind::PlaybookFiled).len(), 1);
    assert!(events_of(&filed.events, EventKind::ThreadLinked).is_empty());
    assert!(events_of(&filed.events, EventKind::OutcomePlanChanged).is_empty());
    let row = w.store.find::<Outcome>(bug.as_str()).unwrap().unwrap();
    assert_eq!(row.playbook, Some(book.clone()));
    let items = under(&w, &bug);
    let titles: Vec<&str> = items.iter().map(|i| i.title.as_str()).collect();
    assert_eq!(
        titles,
        [
            "Login fails: Reproduce it",
            "Login fails: Fix it",
            "Login fails: Tell the reporter"
        ]
    );
    let waits = |item: &Item| -> Vec<ItemId> {
        item.waits_on
            .iter()
            .filter_map(|w| match &w.on {
                WaitOn::Item { item } => Some(item.clone()),
                _ => None,
            })
            .collect()
    };
    assert!(waits(&items[0]).is_empty());
    assert_eq!(waits(&items[1]), [items[0].id.clone()]);
    assert_eq!(waits(&items[2]), [items[0].id.clone(), items[1].id.clone()]);
    assert_eq!(
        items.iter().map(|i| i.loops).collect::<Vec<_>>(),
        [false, true, false]
    );
    assert!(matches!(
        w.refused(World::agent(&talk), file(&book, &bug)),
        Rejected::Conflict { .. }
    ));

    // Adapting the plan.
    let dropped = w.ok(
        World::agent(&talk),
        Command::ItemDrop(ItemNote {
            retention_sources: Default::default(),
            item: items[0].id.clone(),
            note: "The reporter sent a recording".into(),
        }),
    );
    let line = events_of(&dropped.events, EventKind::OutcomePlanChanged)[0];
    assert_eq!(line.row.id, bug.to_string());
    assert_eq!(line.detail["what"], "dropped");
    assert_eq!(line.detail["why"], "The reporter sent a recording");
    let added = w.ok(
        World::agent(&talk),
        Command::ItemFile(item_under(&bug, "Add a test for it")),
    );
    assert_eq!(
        events_of(&added.events, EventKind::OutcomePlanChanged)[0].detail["what"],
        "added"
    );
    let member = w.member().member().cloned().unwrap();
    let held = w.ok(
        World::agent(&talk),
        Command::ItemHold(ItemHold {
            retention_sources: Default::default(),
            clear_target: false,
            target: None,
            item: items[2].id.clone(),
            holder: Holder::Member { member },
            note: Some("The member knows the reporter".into()),
            epoch: None,
            auto_dispatch: None,
            handoff: None,
            handoff_post: None,
        }),
    );
    assert_eq!(
        events_of(&held.events, EventKind::OutcomePlanChanged)[0].detail["what"],
        "held"
    );

    // No playbook, no lines.
    let other = accepted(&mut w, &talk, "Faster pages");
    let plain = w.ok(
        World::agent(&talk),
        Command::ItemFile(item_under(&other, "Measure")),
    );
    assert!(events_of(&plain.events, EventKind::OutcomePlanChanged).is_empty());
}

/// Parts are optional. An outcome with none works: started from a
/// playbook, its items sit directly under it, its plan's changes are lines
/// on the outcome itself, and once each item is done it is offered as
/// done. Where an outcome does have a part, an item filed under the part
/// writes its line on the outcome that started from the playbook.
#[test]
fn parts_are_optional_and_the_plan_lives_on_the_outcome() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "Login bug");
    let book: PlaybookId = made(&w.ok(
        w.member(),
        bug_report(
            Scope::Project {
                project: launch.clone(),
            },
            vec![step("Reproduce it", None), step("Fix it", None)],
        ),
    ));
    let bug = accepted(&mut w, &talk, "Login fails for some users");
    w.ok(World::agent(&talk), file(&book, &bug));
    let items = under(&w, &bug);
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|i| i.outcome.as_ref() == Some(&bug)));
    assert!(w
        .store
        .all::<Outcome>()
        .unwrap()
        .iter()
        .all(|o| o.parent.is_none()));
    let dropped = w.ok(
        World::agent(&talk),
        Command::ItemDrop(ItemNote {
            retention_sources: Default::default(),
            item: items[0].id.clone(),
            note: "It no longer happens".into(),
        }),
    );
    let line = events_of(&dropped.events, EventKind::OutcomePlanChanged)[0];
    assert_eq!(line.row, RowRef::new(RowKind::Outcome, bug.as_str()));
    w.close(&items[1].id, "Fixed in the login form");
    let row = w.store.find::<Outcome>(bug.as_str()).unwrap().unwrap();
    assert!(row.offered, "done, with no parts");
    assert_eq!(row.playbook, Some(book.clone()));

    // With a part: the line is on the outcome the playbook started.
    let site = accepted(&mut w, &talk, "The new site");
    w.ok(World::agent(&talk), file(&book, &site));
    let pages = w.part(&launch, Some(&site), "The pages");
    let added = w.ok(
        World::agent(&talk),
        Command::ItemFile(item_under(&pages, "The pricing page")),
    );
    let line = events_of(&added.events, EventKind::OutcomePlanChanged)[0];
    assert_eq!(line.row, RowRef::new(RowKind::Outcome, site.as_str()));
    assert_eq!(line.detail["what"], "added");
}

/// A playbook is a project's: one for the whole workspace is refused, and
/// one name is taken once in a project. A project's playbook starts only
/// that project's outcomes; copied into another project it is that one's,
/// a copy and not a link.
#[test]
fn a_playbook_is_a_projects_and_is_copied_to_another() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let other = w.project("The office move");
    let steps = vec![step("Reproduce it", None)];
    let in_launch = Scope::Project {
        project: launch.clone(),
    };
    assert!(matches!(
        w.refused(w.member(), bug_report(Scope::Workspace, steps.clone())),
        Rejected::Invalid { .. }
    ));
    let ours: PlaybookId = made(&w.ok(w.member(), bug_report(in_launch.clone(), steps.clone())));
    assert!(matches!(
        w.refused(w.member(), bug_report(in_launch, steps.clone())),
        Rejected::Conflict { .. }
    ));
    let copy = |to: &ProjectId| {
        Command::PlaybookCopy(PlaybookCopy {
            id: None,
            playbook: ours.clone(),
            to_project: to.clone(),
        })
    };
    let theirs: PlaybookId = made(&w.ok(w.member(), copy(&other)));
    let copied = w.store.find::<Playbook>(theirs.as_str()).unwrap().unwrap();
    assert_eq!(
        copied.scope,
        Scope::Project {
            project: other.clone()
        }
    );
    assert_eq!(copied.steps, steps);
    // Copied twice, the name is taken there; to its own project, refused.
    assert!(matches!(
        w.refused(w.member(), copy(&other)),
        Rejected::Conflict { .. }
    ));
    assert!(matches!(
        w.refused(w.member(), copy(&launch)),
        Rejected::Invalid { .. }
    ));
    // A change to one leaves the other.
    w.ok(
        w.member(),
        Command::PlaybookUpdate(PlaybookUpdate {
            playbook: ours.clone(),
            name: None,
            guidance: Some("Reproduce it twice.".into()),
            steps: None,
        }),
    );
    assert_ne!(
        w.store
            .find::<Playbook>(theirs.as_str())
            .unwrap()
            .unwrap()
            .guidance,
        "Reproduce it twice."
    );

    let outcome = |w: &mut World, project: &ProjectId, title: &str| -> OutcomeId {
        made(&w.ok(
            w.member(),
            Command::OutcomeCreate(OutcomeCreate {
                id: None,
                project: project.clone(),
                parent: None,
                title: title.into(),
                rank: None,
            }),
        ))
    };
    let moving = outcome(&mut w, &other, "Moved in");
    assert!(matches!(
        w.refused(w.member(), file(&ours, &moving)),
        Rejected::Invalid { .. }
    ));
    let login = outcome(&mut w, &launch, "Login works");
    w.ok(w.member(), file(&ours, &login));
    assert_eq!(under(&w, &login).len(), 1);
}

/// Implementer A, B and C at once: a step that runs side by side files one
/// item per role, each waiting on what the step waits on, then a Keep step
/// that waits on all of them and closes on the member's answer; the steps
/// after it wait on the Keep step.
#[test]
fn a_step_runs_side_by_side_in_several_roles_and_is_kept_by_an_ask() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let talk = w.discussion(&launch, "A faster login");
    let a = w.role("Implementer A", |_| {});
    let b = w.role("Implementer B", |_| {});
    let c = w.role("Implementer C", |_| {});
    let mut build = step("Build it", None);
    build.side_by_side = vec![a.clone(), b.clone(), c.clone()];
    let scope = Scope::Project { project: launch.clone() };

    let mut twice = build.clone();
    twice.side_by_side = vec![a.clone(), a.clone()];
    let mut both = build.clone();
    both.role = Some(a.clone());
    let mut one = build.clone();
    one.side_by_side = vec![a.clone()];
    for bad in [twice, both, one] {
        assert!(matches!(w.refused(w.member(), bug_report(scope.clone(), vec![bad])), Rejected::Invalid { .. }));
    }

    let book: PlaybookId = made(&w.ok(w.member(), bug_report(scope, vec![step("Plan it", None), build, step("Ship it", None)])));
    let bug = accepted(&mut w, &talk, "A faster login");
    w.ok(World::agent(&talk), file(&book, &bug));
    let items = under(&w, &bug);
    let titles: Vec<&str> = items.iter().map(|i| i.title.as_str()).collect();
    assert_eq!(
        titles,
        [
            "Login fails: Plan it",
            "Login fails: Build it (Implementer A)",
            "Login fails: Build it (Implementer B)",
            "Login fails: Build it (Implementer C)",
            "Login fails: Keep one: Build it",
            "Login fails: Ship it",
        ]
    );
    let waits = |i: &Item| -> Vec<ItemId> {
        i.waits_on.iter().filter_map(|w| match &w.on { WaitOn::Item { item } => Some(item.clone()), _ => None }).collect()
    };
    for (side, role) in items[1..4].iter().zip([&a, &b, &c]) {
        assert_eq!(side.holder, Holder::Agent { role: Some(role.clone()) });
        assert_eq!(waits(side), [items[0].id.clone()], "each side waits on the plan");
    }
    let keep = &items[4];
    assert_eq!(keep.closes_on, ClosesOn::Answer { ask: None });
    assert_eq!(waits(keep), items[1..4].iter().map(|i| i.id.clone()).collect::<Vec<_>>());
    assert!(keep.body.contains("Implementer B"), "{}", keep.body);
    for side in &items[1..4] {
        assert!(!keep.body.contains(side.id.as_str()), "the Keep step names each side in words, no id: {}", keep.body);
    }
    assert!(keep.body.starts_with("Compare what each made: Implementer A, Implementer B, Implementer C."), "{}", keep.body);
    assert_eq!(waits(&items[5]), std::slice::from_ref(&keep.id), "what comes after waits on the Keep step");
}
