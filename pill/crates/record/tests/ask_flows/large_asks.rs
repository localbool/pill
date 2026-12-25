//! Large asks: an ask brings what the member reads before he answers (why
//! it is asked and what was measured, the plan a yes sets going, what was not
//! measured yet, and its evidence: pages of the record and links), and an
//! answer may carry his words with the option he chose. Pages are written in
//! versions; the record keeps where each version's content is, never the
//! content.
//!
//! Run with `cargo test -p pill-record --test ask_flows large_asks::`.

use crate::common;

use common::*;
use pill_proto::ask::{ATTACHMENT_AT_MOST, BRIEF_LINE_MOST, Brief, Figure, NotMeasured, PlanStep, Unmeasured};
use pill_proto::command::*;
use pill_proto::*;

fn blob(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

fn page(thread: Option<&ThreadId>, project: Option<&ProjectId>, title: &str, n: u8) -> Command {
    Command::PageCreate(PageCreate {
        retention_sources: Default::default(),
        id: None,
        project: project.cloned(),
        thread: thread.cloned(),
        title: title.into(),
        kind: "markdown".into(),
        content: None,
        blob: blob(n),
        inline: false,
    })
}

fn page_id(applied: &Applied) -> PageId {
    match &applied.output {
        Output::Created { row } => row.id.parse().unwrap(),
        other => panic!("{other:?}"),
    }
}

fn choice() -> NewPart {
    NewPart {
        id: Some("scope".into()),
        spec: PartSpec::Choice {
            question: "Which scope should we take?".into(),
            options: vec![
                ChoiceOption {
                    id: "18".into(),
                    label: "Move to 18 shards".into(),
                    consequence: "Fits with 2,936 s to spare.".into(),
                    blocks: Vec::new(),
                },
                ChoiceOption {
                    id: "budget".into(),
                    label: "Raise the budget".into(),
                    consequence: "Every run takes about 6 min longer.".into(),
                    blocks: Vec::new(),
                },
            ],
            several: false,
        },
        required: true,
        recommended: Some("18".into()),
        on: None,
        blocks: Vec::new(),
        when: None,
    }
}

fn brief() -> Brief {
    Brief {
        context: "Over the last 11 runs the 182 jobs used 34,864 s of runner time on average."
            .into(),
        figures: vec![
            Figure {
                label: "Observed".into(),
                value: "34,864 s".into(),
                note: "Average of 11 runs".into(),
            },
            Figure {
                label: "Reserved".into(),
                value: "29,400 s".into(),
                note: String::new(),
            },
        ],
        plan: vec![PlanStep {
            text: "Add 4 runners to the pool.".into(),
            stops_if: "One fails its health check.".into(),
        }],
        not_measured: vec![
            NotMeasured {
                kind: Unmeasured::Projected,
                text: "Fits in 18 is worked out from 11 runs on 14 shards.".into(),
            },
            NotMeasured {
                kind: Unmeasured::Pending,
                text: "2 runs still going aren't counted.".into(),
            },
        ],
    }
}

fn raise(
    thread: &ThreadId,
    brief: Brief,
    attachments: Vec<Attachment>,
    parts: Vec<NewPart>,
) -> Command {
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(thread.clone()),
        to: None,
        title: "14 shards can't fit the runner budget".into(),
        attachments,
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts,
        together: false,
        brief,
        blocks: Vec::new(),
    })
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("{other:?}"),
    }
}

/// An ask carries its context, figures, plan and what was not measured, and
/// its pages and links, as the member reads them; what is out of bounds or
/// names nothing is refused with what to do.
#[test]
fn a_large_ask_brings_what_to_read_before_it_is_answered() {
    let mut w = World::new();
    let launch = w.project("CI capacity");
    let talk = w.discussion(&launch, "The runner budget");
    let report = page_id(&w.ok(
        World::agent(&talk),
        page(None, None, "capacity-report.md", 1),
    ));
    let evidence = vec![
        Attachment::Page {
            page: report.clone(),
            note: "The full report".into(),
        },
        Attachment::Link {
            at: "https://example.test/pr/412".into(),
            title: "PR #412".into(),
            note: "Splits the browser suites".into(),
        },
    ];
    let ask = raised(&w.ok(
        World::agent(&talk),
        raise(&talk, brief(), evidence.clone(), vec![choice()]),
    ));
    assert_eq!(ask.brief, brief());
    assert_eq!(ask.attachments, evidence);
    let row = w.store.find::<Ask>(ask.id.as_str()).unwrap().unwrap();
    assert_eq!(row.brief, brief());
    // As a client is sent it: the fields are there by name.
    let json = serde_json::to_value(&row).unwrap();
    assert_eq!(json["brief"]["not_measured"][0]["kind"], "projected");
    assert_eq!(
        json["brief"]["plan"][0]["stops_if"],
        "One fails its health check."
    );
    // A tool sends the brief's fields beside the others.
    let flat: AskRaise = serde_json::from_value(serde_json::json!({
        "title": "A plan to approve",
        "parts": [{ "kind": "text", "question": "Anything to add?" }],
        "context": "You chose 18 shards at 14:32.",
        "plan": [{ "text": "Run the full suite once on 18 shards." }],
    }))
    .unwrap();
    assert_eq!(flat.brief.plan.len(), 1);
    assert_eq!(flat.brief.context, "You chose 18 shards at 14:32.");
    // A plain ask stays plain: nothing of a brief is written. Only a
    // member's may be plain now; an agent's always says its context.
    let plain = raised(&w.ok(
        w.member(),
        raise(&talk, Brief::default(), Vec::new(), vec![choice()]),
    ));
    assert!(serde_json::to_value(&plain).unwrap().get("brief").is_none());

    let mut empty_step = brief();
    empty_step.plan.push(PlanStep::default());
    let mut too_many = brief();
    too_many.not_measured = (0..30)
        .map(|n| NotMeasured {
            kind: Unmeasured::NotChecked,
            text: format!("line {n}"),
        })
        .collect();
    let mut no_value = brief();
    no_value.figures[0].value = " ".into();
    for bad in [empty_step, too_many, no_value] {
        assert!(matches!(
            w.refused(
                World::agent(&talk),
                raise(&talk, bad, Vec::new(), vec![choice()])
            ),
            Rejected::Invalid { .. }
        ));
    }
    let nowhere = vec![Attachment::Link {
        at: " ".into(),
        title: "A card".into(),
        note: String::new(),
    }];
    assert!(matches!(
        w.refused(
            World::agent(&talk),
            raise(&talk, brief(), nowhere, vec![choice()])
        ),
        Rejected::Invalid { .. }
    ));
    let missing = vec![Attachment::Page {
        page: IdGen::new().id(77),
        note: String::new(),
    }];
    assert!(matches!(
        w.refused(
            World::agent(&talk),
            raise(&talk, brief(), missing, vec![choice()])
        ),
        Rejected::NotFound { .. }
    ));
}

/// An ask brings files to look at in place (B66): a picture, a PDF, a
/// recording, a clip or any file where its thread runs, by its path, with a
/// title, a line and its type when its name does not say it. Each is kept as
/// raised and sent to a client by name; one that says nowhere, names a web
/// address, runs long or gives a type that is none is refused with what to
/// do, and a picture must say where it is too. A link to a file still reads.
#[test]
fn an_ask_brings_files_to_look_at_in_place() {
    let mut w = World::new();
    let launch = w.project("Release notes");
    let talk = w.discussion(&launch, "The launch video");
    let file = |at: &str, title: &str, note: &str, media_type: Option<&str>| Attachment::File {
        at: at.into(),
        title: title.into(),
        note: note.into(),
        media_type: media_type.map(Into::into),
    };
    let evidence = vec![
        file("out/launch.mp4", "Launch cut", "Ninety seconds", None),
        file("/tmp/voiceover", "Voice-over", "", Some("audio/mpeg")),
        file("docs/brief.pdf", "", "", None),
        file("pill-att://att_01M98Y1Y9GG2TKC4C0RK5FWGDM", "", "", Some("image/png")),
        Attachment::Picture { at: "shots/hero.png".into() },
        Attachment::Link { at: "/Users/a/icons/option-a.png".into(), title: "option-a.png".into(), note: "Option A".into() },
    ];
    let ask = raised(&w.ok(World::agent(&talk), raise(&talk, brief(), evidence.clone(), vec![choice()])));
    assert_eq!(ask.attachments, evidence);
    let row = w.store.find::<Ask>(ask.id.as_str()).unwrap().unwrap();
    assert_eq!(row.attachments, evidence);
    // As a client is sent it: its kind and fields by name, an empty note
    // and no type left out.
    let json = serde_json::to_value(&row).unwrap();
    assert_eq!(json["attachments"][0], serde_json::json!({ "kind": "file", "at": "out/launch.mp4", "title": "Launch cut", "note": "Ninety seconds" }));
    assert_eq!(json["attachments"][1], serde_json::json!({ "kind": "file", "at": "/tmp/voiceover", "title": "Voice-over", "media_type": "audio/mpeg" }));
    assert_eq!(json["attachments"][2], serde_json::json!({ "kind": "file", "at": "docs/brief.pdf", "title": "" }));
    // As a tool sends it: `kind: "file"` with only where it is.
    let sent: AskRaise = serde_json::from_value(serde_json::json!({
        "title": "Which cut?",
        "parts": [{ "kind": "text", "question": "Anything to add?" }],
        "attachments": [{ "kind": "file", "at": "out/launch.mp4" }],
    }))
    .unwrap();
    assert_eq!(sent.attachments, vec![file("out/launch.mp4", "", "", None)]);

    let long = "a".repeat(ATTACHMENT_AT_MOST + 1);
    let line = "w".repeat(BRIEF_LINE_MOST + 1);
    for (bad, says) in [
        (file(" ", "", "", None), "says where it is"),
        (file("https://example.test/cut.mp4", "", "", None), "as a link"),
        (file("HTTP://example.test/cut.mp4", "", "", None), "as a link"),
        (file("//host/share/cut.mp4", "", "", None), "as a link"),
        (file(&long, "", "", None), "at most"),
        (file("out/a\u{0}.mp4", "", "", None), "at most"),
        (file("out/cut.mp4", &line, "", None), "`title`"),
        (file("out/cut.mp4", "", "two\nlines", None), "`note`"),
        (file("out/cut.mp4", "", "", Some("video")), "`media_type`"),
        (file("out/cut.mp4", "", "", Some("video/ mp4")), "`media_type`"),
        (file("out/cut.mp4", "", "", Some("")), "`media_type`"),
        (Attachment::Picture { at: "  ".into() }, "picture says where"),
        (Attachment::Picture { at: long.clone() }, "at most"),
    ] {
        match w.refused(World::agent(&talk), raise(&talk, brief(), vec![bad.clone()], vec![choice()])) {
            Rejected::Invalid { reason } => assert!(reason.contains(says), "{bad:?}: {reason}"),
            other => panic!("{bad:?}: {other:?}"),
        }
    }
    // A type with its parameters is one.
    let typed = vec![file("out/notes", "", "", Some("text/plain; charset=utf-8"))];
    assert_eq!(raised(&w.ok(World::agent(&talk), raise(&talk, brief(), typed.clone(), vec![choice()]))).attachments, typed);
}

/// An answer can be an option and his words with it; the words are kept on
/// the answer, never with a private value.
#[test]
fn a_chosen_option_carries_the_members_words() {
    let mut w = World::new();
    let launch = w.project("CI capacity");
    let talk = w.discussion(&launch, "The runner budget");
    let secret = NewPart {
        id: Some("token".into()),
        spec: PartSpec::Private {
            what: "The runner pool's token".into(),
        },
        required: false,
        recommended: None,
        on: None,
        blocks: Vec::new(),
        when: None,
    };
    let ask = raised(&w.ok(
        World::agent(&talk),
        raise(&talk, brief(), Vec::new(), vec![choice(), secret]),
    ));
    let answer = |part: &str, value: AnswerValue, note: &str| {
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask: ask.id.clone(),
            part: part.into(),
            value,
            note: note.into(),
            through: "the app".into(),
            expect_rev: None,
        })
    };
    assert!(matches!(
        w.refused(
            w.member(),
            answer("token", AnswerValue::GIVEN, "it is hunter2")
        ),
        Rejected::Invalid { .. }
    ));
    let words = "Go with 18 shards. Measure 3 runs on 18 before you change the default.";
    let done = w.ok(
        w.member(),
        answer(
            "scope",
            AnswerValue::Chosen {
                options: vec!["18".into()],
            },
            words,
        ),
    );
    let line = events_of(&done.events, EventKind::AskPartAnswered)[0];
    assert_eq!(line.detail["noted"], true);
    let row = w.store.find::<Ask>(ask.id.as_str()).unwrap().unwrap();
    let given = row.part("scope").unwrap().answer.clone().unwrap();
    assert_eq!(given.note, words);
    assert_eq!(
        given.value,
        AnswerValue::Chosen {
            options: vec!["18".into()]
        }
    );
    assert_eq!(row.state, AskState::Answered);
    // Several at once carry theirs too.
    let again = raised(&w.ok(
        World::agent(&talk),
        raise(&talk, Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Brief::default() }, Vec::new(), vec![choice()]),
    ));
    w.ok(
        w.member(),
        Command::AskAnswerMany(AskAnswerMany {
            retention_sources: Default::default(),
            kept_files: Vec::new(),
            answers: vec![OneAnswer {
                note_files: Vec::new(),
                note_stored: Vec::new(),
                note_refs: Vec::new(),
                ask: again.id.clone(),
                part: "scope".into(),
                value: AnswerValue::Chosen {
                    options: vec!["budget".into()],
                },
                note: "Only until the runners come in.".into(),
                expect_rev: None,
            }],
            through: "the app".into(),
        }),
    );
    let row = w.store.find::<Ask>(again.id.as_str()).unwrap().unwrap();
    assert_eq!(
        row.part("scope").unwrap().answer.as_ref().unwrap().note,
        "Only until the runners come in."
    );
}

/// A page is written in its thread's project, in versions, each naming
/// where its content is kept; the member signs off one version. A thread
/// writes only in its own thread or project, and content sent to the
/// record itself is refused.
#[test]
fn a_page_is_written_in_versions_and_signed_off() {
    let mut w = World::new();
    let launch = w.project("CI capacity");
    let other = w.project("The office move");
    let worker = w.thread(Some(&launch), "Measure the runs");
    let made = w.ok(
        World::agent(&worker),
        page(None, None, "capacity-report.md", 1),
    );
    let id = page_id(&made);
    let row = w.store.find::<Page>(id.as_str()).unwrap().unwrap();
    assert_eq!(
        (row.thread.as_ref(), row.project.as_ref()),
        (Some(&worker), Some(&launch))
    );
    assert_eq!(row.versions.len(), 1);
    assert_eq!(row.versions[0].blob, blob(1));
    assert_eq!(events_of(&made.events, EventKind::PageCreated).len(), 1);

    // The content is the hub's to keep.
    let mut with_content = page(None, None, "A report", 2);
    if let Command::PageCreate(create) = &mut with_content {
        create.content = Some("# A report".into());
    }
    let bad_blob = Command::PageCreate(PageCreate {
        blob: "report.md".into(),
        ..match page(None, None, "A report", 2) {
            Command::PageCreate(create) => create,
            _ => unreachable!(),
        }
    });
    for bad in [with_content, bad_blob] {
        assert!(matches!(
            w.refused(World::agent(&worker), bad),
            Rejected::Invalid { .. }
        ));
    }
    // Not in another project's, and a member's page is somewhere.
    assert!(matches!(
        w.refused(
            World::agent(&worker),
            page(None, Some(&other), "Not ours", 3)
        ),
        Rejected::NotAllowed { .. }
    ));
    assert!(matches!(
        w.refused(w.member(), page(None, None, "Nowhere", 3)),
        Rejected::Invalid { .. }
    ));
    w.ok(w.member(), page(None, Some(&other), "Floor plan", 3));

    let version = |n: u8| {
        Command::PageAddVersion(PageAddVersion {
            retention_sources: Default::default(),
            page: id.clone(),
            content: None,
            blob: blob(n),
        })
    };
    let added = w.ok(World::agent(&worker), version(4));
    assert_eq!(
        events_of(&added.events, EventKind::PageVersionAdded)[0].detail["version"],
        2
    );
    assert!(matches!(
        w.ok(World::agent(&worker), version(4)).output,
        Output::Skipped { .. }
    ));
    let elsewhere = w.thread(Some(&other), "Pack the desks");
    assert!(matches!(
        w.refused(World::agent(&elsewhere), version(5)),
        Rejected::NotAllowed { .. }
    ));

    let sign = |n: u32| {
        Command::PageSignOff(PageSignOff {
            page: id.clone(),
            version: n,
        })
    };
    assert!(matches!(
        w.refused(World::agent(&worker), sign(2)),
        Rejected::MembersOnly { .. }
    ));
    assert!(matches!(
        w.refused(w.member(), sign(9)),
        Rejected::Invalid { .. }
    ));
    let signed = w.ok(w.member(), sign(2));
    assert_eq!(events_of(&signed.events, EventKind::PageSignedOff).len(), 1);
    let row = w.store.find::<Page>(id.as_str()).unwrap().unwrap();
    assert_eq!(row.sign_off.as_ref().map(|s| s.version), Some(2));
    assert_eq!(
        row.versions.iter().map(|v| v.number).collect::<Vec<_>>(),
        [1, 2]
    );
    // A later version is not signed off by it.
    w.ok(World::agent(&worker), version(6));
    let row = w.store.find::<Page>(id.as_str()).unwrap().unwrap();
    assert_eq!(row.sign_off.as_ref().map(|s| s.version), Some(2));
    assert_eq!(row.versions.len(), 3);
}

/// Pages and notes at their edges. A thread writes a page for another
/// thread of its project, naming that project or none; a page whose thread
/// is in another project is refused; the member names a page's thread and
/// the page is in its project. A version signed off twice is signed once.
/// A note of exactly the most is kept.
#[test]
fn pages_and_notes_at_their_edges() {
    let mut w = World::new();
    let launch = w.project("CI capacity");
    let other = w.project("The office move");
    let worker = w.thread(Some(&launch), "Measure the runs");
    let peer = w.thread(Some(&launch), "Chart the runs");
    let find = |w: &World, id: &PageId| w.store.find::<Page>(id.as_str()).unwrap().unwrap();

    let for_peer = page_id(&w.ok(World::agent(&worker), page(Some(&peer), None, "runs.md", 1)));
    let row = find(&w, &for_peer);
    assert_eq!(
        (row.thread.as_ref(), row.project.as_ref()),
        (Some(&peer), Some(&launch))
    );
    let named = page_id(&w.ok(
        World::agent(&worker),
        page(Some(&worker), Some(&launch), "shards.md", 2),
    ));
    assert_eq!(find(&w, &named).project.as_ref(), Some(&launch));
    assert!(matches!(
        w.refused(
            w.member(),
            page(Some(&worker), Some(&other), "Elsewhere", 3)
        ),
        Rejected::Invalid { .. }
    ));
    let members = page_id(&w.ok(w.member(), page(Some(&worker), None, "notes.md", 4)));
    let row = find(&w, &members);
    assert_eq!(
        (row.thread.as_ref(), row.project.as_ref()),
        (Some(&worker), Some(&launch))
    );

    let sign = |page: &PageId, n: u32| {
        Command::PageSignOff(PageSignOff {
            page: page.clone(),
            version: n,
        })
    };
    assert!(matches!(
        w.ok(w.member(), sign(&named, 1)).output,
        Output::Done
    ));
    let again = w.ok(w.member(), sign(&named, 1));
    assert!(
        matches!(again.output, Output::Skipped { .. }),
        "{:?}",
        again.output
    );
    assert!(events_of(&again.events, EventKind::PageSignedOff).is_empty());

    let talk = w.discussion(&launch, "The runner budget");
    let ask = raised(&w.ok(
        World::agent(&talk),
        raise(&talk, Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Brief::default() }, Vec::new(), vec![choice()]),
    ));
    // A comment beside a choice is as long as the member makes it: many
    // paragraphs, long unbroken words and all, past 25,000 characters.
    let most = (0..220)
        .map(|n| format!("Paragraph {n}: keep to 18 shards, measure three runs before changing the default, and see https://example.com/{}", "a".repeat(40)))
        .collect::<Vec<_>>()
        .join("\n\n");
    assert!(most.chars().count() > 25_000, "{}", most.chars().count());
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask: ask.id.clone(),
            part: "scope".into(),
            value: AnswerValue::Chosen {
                options: vec!["18".into()],
            },
            note: most.clone(),
            through: "the app".into(),
            expect_rev: None,
        }),
    );
    let row = w.store.find::<Ask>(ask.id.as_str()).unwrap().unwrap();
    assert_eq!(
        row.part("scope").unwrap().answer.as_ref().unwrap().note,
        most
    );
    // Told whole to the thread that asked, never cut short.
    let told = w.store.find::<Thread>(talk.as_str()).unwrap().unwrap().queued.iter().map(|m| m.text.clone()).collect::<Vec<_>>().join("\n");
    assert!(told.contains("Paragraph 0:") && told.contains("Paragraph 219:"), "{}", told.chars().count());
}
