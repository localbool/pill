//! A project's memory, on by default. Off, nothing done in it is
//! remembered across its threads, and turning it off goes through a change
//! ask that says how much would be forgotten.
//!
//! Run with `cargo test -p pill-record --test wiki memory::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn set(project: &ProjectId, on: bool, from_start: bool) -> Command {
    Command::ProjectSetMemory(ProjectSetMemory {
        project: project.clone(),
        on,
        from_start,
    })
}

fn memory(w: &World, project: &ProjectId) -> Memory {
    w.store
        .find::<Project>(project.as_str())
        .unwrap()
        .unwrap()
        .settings
        .memory
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("{other:?}"),
    }
}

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

fn recall(by: Actor, from: Vec<RecalledFrom>) -> Command {
    Command::HubRecalled(Recalled {
        id: None,
        question: "What did we decide about the printer?".into(),
        by,
        answer: "To wait for the second quote.".into(),
        from,
    })
}

fn of(thread: &ThreadId) -> RecalledFrom {
    RecalledFrom::Thread {
        thread: thread.clone(),
        from_seq: None,
        to_seq: None,
    }
}

/// The member turns memory off for a project of two threads: he is asked
/// first, the ask says what would be forgotten, and only his yes switches
/// it. Then the project's threads have no memory and a question from
/// anywhere does not find them; another project is untouched. He turns it
/// back on at once, from now or from the start.
#[test]
fn the_member_turns_memory_off_after_saying_yes_to_what_is_forgotten() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let other = w.project("The office move");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Print quotes");
    let elsewhere = w.discussion(&other, "Boxes");
    assert!(memory(&w, &launch).on, "on by default");
    assert!(matches!(
        w.ok(w.member(), set(&launch, true, false)).output,
        Output::Skipped { .. }
    ));

    // An open ask about something else does not hold the switch up.
    w.ok(
        World::agent(&elsewhere),
        Command::OutcomePropose(OutcomePropose {
            id: None,
            title: "Boxes packed".into(),
            statement: String::new(),
        }),
    );
    let asked = w.ok(w.member(), set(&launch, false, false));
    let ask = raised(&asked);
    assert_eq!(
        ask.thread,
        Some(talk.clone()),
        "in the project's discussion"
    );
    let line = events_of(&asked.events, EventKind::ProjectMemoryAsked)[0];
    assert_eq!(line.detail["forgets"], 2);
    match &ask.parts[0].spec {
        PartSpec::Change { after, .. } => assert!(after.contains("its 2 threads"), "{after}"),
        other => panic!("{other:?}"),
    }
    assert!(memory(&w, &launch).on, "not before the yes");
    assert!(matches!(
        w.refused(w.member(), set(&launch, false, false)),
        Rejected::Conflict { .. }
    ));
    let yes = w.ok(w.member(), answer(&ask.id, AnswerValue::Yes));
    let switched = events_of(&yes.events, EventKind::ProjectMemorySet)[0];
    assert_eq!(
        (
            switched.detail["on"].clone(),
            switched.detail["forgot"].clone()
        ),
        (false.into(), 2.into())
    );
    assert_eq!(
        memory(&w, &launch),
        Memory {
            on: false,
            since: None,
            ..Default::default()
        }
    );
    assert_eq!(w.store.memory_off().unwrap(), std::slice::from_ref(&launch));

    // Its threads have no memory, and nothing finds them.
    for thread in [&talk, &worker] {
        assert!(matches!(
            w.hub(recall(World::agent(thread), Vec::new())).unwrap_err(),
            Rejected::Invalid { .. }
        ));
    }
    assert!(matches!(
        w.hub(recall(w.member(), vec![of(&worker)])).unwrap_err(),
        Rejected::Invalid { .. }
    ));
    w.hub(recall(World::agent(&elsewhere), vec![of(&elsewhere)]))
        .unwrap();

    // Back on: from now, or from the start.
    w.pass(5_000);
    w.ok(w.member(), set(&launch, true, false));
    assert_eq!(
        memory(&w, &launch),
        Memory {
            on: true,
            since: Some(w.now),
            ..Default::default()
        }
    );
    w.hub(recall(World::agent(&talk), vec![of(&worker)]))
        .unwrap();
    // A switch is asked for only through its command.
    let mut part = PartKind::Change.example();
    part["id"] = "p1".into();
    part["of"] = serde_json::json!({ "kind": "memory", "project": launch, "on": false });
    let plain = Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(talk.clone()),
        to: None,
        title: "Memory off?".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![serde_json::from_value(part).unwrap()],
        together: false,
        brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    });
    assert!(matches!(
        w.refused(World::agent(&talk), plain),
        Rejected::Invalid { .. }
    ));
}

/// Hive asks the member to turn memory off, or on from the start, and his
/// no leaves it as it was. A workhorse may not ask at all; another
/// project's thread proposes it as any other project's setting, asked of
/// the member and never applied on its word. With no discussion open, the
/// member's switch opens one to ask in.
#[test]
fn hive_asks_for_a_switch_and_nobody_else_does() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let other = w.project("The office move");
    let talk = w.discussion(&launch, "The press kit");
    let worker = w.thread(Some(&launch), "Print quotes");
    let boxes = w.discussion(&other, "Boxes");

    assert!(matches!(
        w.refused(World::agent(&worker), set(&launch, false, false)),
        Rejected::NotAllowed { .. }
    ));
    let theirs = raised(&w.ok(World::agent(&boxes), set(&launch, false, false)));
    assert_eq!(theirs.thread, Some(boxes.clone()));
    assert!(memory(&w, &launch).on, "switched on another project's word");
    w.ok(w.member(), answer(&theirs.id, AnswerValue::No));
    let ask = raised(&w.ok(World::agent(&talk), set(&launch, false, false)));
    assert_eq!(ask.thread, Some(talk.clone()));
    w.ok(w.member(), answer(&ask.id, AnswerValue::No));
    assert!(memory(&w, &launch).on, "a no leaves it on");

    let ask = raised(&w.ok(World::agent(&talk), set(&launch, false, false)));
    w.ok(w.member(), answer(&ask.id, AnswerValue::Yes));
    let ask = raised(&w.ok(World::agent(&talk), set(&launch, true, true)));
    w.ok(w.member(), answer(&ask.id, AnswerValue::Yes));
    assert_eq!(
        memory(&w, &launch),
        Memory {
            on: true,
            since: None,
            ..Default::default()
        },
        "from the start"
    );

    // No discussion open in the project: one is opened to ask in.
    let quiet = w.project("A quiet one");
    let ask = raised(&w.ok(w.member(), set(&quiet, false, false)));
    let opened = w
        .store
        .find::<Thread>(ask.thread.as_ref().unwrap().as_str())
        .unwrap()
        .unwrap();
    assert_eq!(
        (opened.project, opened.title),
        (Some(quiet), "Memory for A quiet one".to_owned())
    );

    // An archived discussion is not asked in, and a thread at work is not a
    // discussion: one is opened all the same.
    let busy = w.project("A busy one");
    let at_work = w.thread(Some(&busy), "Pack the boxes");
    let old_talk = w.hive(&busy);
    w.ok(
        w.member(),
        Command::ThreadArchive(OnThread {
            thread: old_talk.clone(),
        }),
    );
    let ask = raised(&w.ok(w.member(), set(&busy, false, false)));
    let opened = w
        .store
        .find::<Thread>(ask.thread.as_ref().unwrap().as_str())
        .unwrap()
        .unwrap();
    assert!(opened.id != old_talk && opened.id != at_work);
    assert_eq!(opened.title, "Memory for A busy one");
}
