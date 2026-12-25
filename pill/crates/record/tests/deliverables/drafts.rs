//! Drafts to one person, and what "Take all" leaves.
//!
//! Drafts several threads write to the same person close together become
//! one `To send` ask listing each draft's thread and item; the member
//! edits it as one message or splits a draft back out. A batch answer never
//! takes a draft that goes outside or a deletion: it answers the rest and
//! says how many it left.
//!
//! Run with `cargo test -p pill-record --test deliverables drafts::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use proptest::prelude::*;

const MINUTE: Millis = 60_000;

fn draft(recipient: &str, text: &str, then: Option<&ItemId>) -> NewPart {
    NewPart {
        id: None,
        spec: PartSpec::Draft {
            recipient: recipient.into(),
            text: text.into(),
            quoted: String::new(),
            then: then.cloned(),
            messages: Vec::new(),
        },
        required: true,
        recommended: None,
        on: None,
        blocks: Vec::new(),
        when: None,
    }
}

fn approve(action: &str) -> NewPart {
    NewPart {
        id: None,
        spec: PartSpec::Approve {
            action: action.into(),
            does: "What it does".into(),
            place: "Where".into(),
            undo: "Undo it".into(),
        },
        required: true,
        recommended: None,
        on: None,
        blocks: Vec::new(),
        when: None,
    }
}

fn raise(thread: &ThreadId, item: Option<&ItemId>, parts: Vec<NewPart>) -> Command {
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: item.cloned(),
        thread: Some(thread.clone()),
        to: None,
        title: "To send".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts,
        together: false,
        brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

/// An ask for a gate: the member's to answer, as the project leaves it.
fn gated(mut command: Command, gate: &str) -> Command {
    if let Command::AskRaise(a) = &mut command {
        a.gate = Some(gate.into());
    }
    command
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("{other:?}"),
    }
}

fn open_asks(w: &World) -> Vec<Ask> {
    w.store
        .all::<Ask>()
        .unwrap()
        .into_iter()
        .filter(|a| a.state == AskState::Open)
        .collect()
}

struct Desk {
    w: World,
    launch: ProjectId,
    press: RoleId,
    writer: ThreadId,
    billing: ThreadId,
    item: ItemId,
    invoice: ItemId,
}

fn desk() -> Desk {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let press = w.role("press", |role| role.drafts_outward = true);
    let writer = w.thread_in(&launch, &press, "The announcement");
    let billing = w.thread_in(&launch, &press, "The invoice");
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Tell Dana the date"));
    let (invoice, _) = w.file(w.member(), item_under(&outcome, "Send Dana the invoice"));
    Desk {
        w,
        launch,
        press,
        writer,
        billing,
        item,
        invoice,
    }
}

/// Two threads draft to Dana a minute apart: one `To send` ask with both
/// drafts, each listing its thread and item, sent together. A third two
/// hours later, or to someone else, is its own.
#[test]
fn drafts_to_one_person_close_together_are_one_ask() {
    let Desk {
        mut w,
        writer,
        billing,
        item,
        invoice,
        ..
    } = desk();
    let first = raised(&w.ok(
        World::agent(&writer),
        raise(
            &writer,
            Some(&item),
            vec![draft(
                "Dana Reyes",
                "The launch is on the 4th.",
                Some(&item),
            )],
        ),
    ));
    assert!(first.merged.is_empty());
    w.pass(MINUTE);
    let joined = w.ok(
        World::agent(&billing),
        raise(
            &billing,
            Some(&invoice),
            vec![draft(
                " dana  reyes",
                "Your invoice is attached.",
                Some(&invoice),
            )],
        ),
    );
    let merged = raised(&joined);
    assert_eq!(merged.id, first.id, "it joined the open ask");
    assert_eq!(
        events_of(&joined.events, EventKind::AskDraftsMerged).len(),
        1
    );
    assert!(events_of(&joined.events, EventKind::AskRaised).is_empty());
    assert_eq!(merged.parts.len(), 2);
    assert!(merged.together);
    let lines: Vec<_> = merged
        .merged
        .iter()
        .map(|m| (m.part.as_str(), m.thread.clone(), m.item.clone()))
        .collect();
    assert_eq!(
        lines,
        [
            ("p1", Some(writer.clone()), Some(item.clone())),
            ("p2", Some(billing.clone()), Some(invoice.clone())),
        ]
    );
    assert_eq!(open_asks(&w).len(), 1);

    // Someone else, or long after: their own ask.
    let other = raised(&w.ok(
        World::agent(&writer),
        raise(
            &writer,
            None,
            vec![draft("Sam Okafor", "See you Friday.", None)],
        ),
    ));
    assert_ne!(other.id, first.id);
    w.pass(2 * 60 * MINUTE);
    let later = raised(&w.ok(
        World::agent(&writer),
        raise(
            &writer,
            None,
            vec![draft("Dana Reyes", "One more thing.", None)],
        ),
    ));
    assert_ne!(later.id, first.id);
    assert!(later.merged.is_empty());
}

/// The contact's address is the contact: a draft to her number joins one
/// to her name. Never merged: a blocking ask, an ask with its own id, or
/// one partly answered; and none at all with the window at zero.
#[test]
fn the_same_person_by_contact_and_what_is_never_merged() {
    let Desk {
        mut w,
        writer,
        billing,
        ..
    } = desk();
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "texts".into(),
            kind: "sms".into(),
            settings: ChannelSettings::default(),
            ..ChannelAdd::default()
        }),
    );
    w.ok(
        w.member(),
        Command::ContactAdd(ContactAdd {
            id: None,
            name: "Dana Reyes".into(),
            addresses: vec![Address {
                channel: "texts".into(),
                address: "+1 (555) 010-0100".into(),
                kind: None,
            }],
            place: None,
            projects: Vec::new(),
        }),
    );
    let first = raised(&w.ok(
        World::agent(&writer),
        raise(&writer, None, vec![draft("Dana Reyes", "The 4th.", None)]),
    ));
    let joined = raised(&w.ok(
        World::agent(&billing),
        raise(
            &billing,
            None,
            vec![draft("+15550100100", "The invoice.", None)],
        ),
    ));
    assert_eq!(joined.id, first.id);

    // A blocking ask is its own, and nothing joins it.
    let mut blocking = raise(
        &writer,
        None,
        vec![draft("Dana Reyes", "Wait for me.", None)],
    );
    if let Command::AskRaise(a) = &mut blocking {
        a.blocking = true;
    }
    let held = raised(&w.ok(World::agent(&writer), blocking));
    assert_ne!(held.id, first.id);
    // A thread names no ask's id (#7197): one it gives is refused, and
    // nothing is raised or joined.
    let mut named = raise(&writer, None, vec![draft("Dana Reyes", "Mine.", None)]);
    if let Command::AskRaise(a) = &mut named {
        a.id = Some("ask_01JD0000000000000000000000".parse().unwrap());
    }
    let asks = w.store.all::<Ask>().unwrap();
    assert_eq!(w.refused(World::agent(&writer), named), Rejected::invalid(pill_record::CHOSEN_ID_REFUSED));
    assert_eq!(w.store.all::<Ask>().unwrap(), asks);
    // Answered in part: nothing more joins it.
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask: first.id.clone(),
            part: "p1".into(),
            value: AnswerValue::Yes,
            through: "the app".into(),
            note: String::new(),
            expect_rev: None,
        }),
    );
    let after = raised(&w.ok(
        World::agent(&writer),
        raise(&writer, None, vec![draft("Dana Reyes", "After.", None)]),
    ));
    assert_ne!(after.id, first.id);

    // Zero never merges.
    w.ok(
        w.member(),
        Command::WorkspaceSetDraftsWindow(SetDraftsWindow { window: 0 }),
    );
    let alone = raised(&w.ok(
        World::agent(&billing),
        raise(&billing, None, vec![draft("Dana Reyes", "Alone.", None)]),
    ));
    assert_ne!(alone.id, after.id);
    assert!(matches!(
        w.refused(
            w.member(),
            Command::WorkspaceSetDraftsWindow(SetDraftsWindow { window: -1 })
        ),
        Rejected::Invalid { .. }
    ));
}

/// Hive folds the drafts into one message, or the member edits it; a
/// worker cannot. The member splits a draft back out into its own ask, and
/// with one draft left the ask is no longer merged.
#[test]
fn a_merged_ask_is_edited_as_one_message_or_split_back_out() {
    let Desk {
        mut w,
        launch,
        writer,
        billing,
        item,
        invoice,
        ..
    } = desk();
    let first = raised(&w.ok(
        World::agent(&writer),
        raise(
            &writer,
            Some(&item),
            vec![draft("Dana Reyes", "The 4th.", Some(&item))],
        ),
    ));
    raised(&w.ok(
        World::agent(&billing),
        raise(
            &billing,
            Some(&invoice),
            vec![draft("Dana Reyes", "The invoice.", Some(&invoice))],
        ),
    ));
    let third = w.thread_in(
        &launch,
        &w.store
            .find::<Thread>(writer.as_str())
            .unwrap()
            .unwrap()
            .role
            .unwrap(),
        "The venue",
    );
    raised(&w.ok(
        World::agent(&third),
        raise(
            &third,
            None,
            vec![draft("Dana Reyes", "The venue moved.", None)],
        ),
    ));
    let combine = |text: &str| {
        Command::AskCombine(AskCombine {
            retention_sources: Default::default(),
            ask: first.id.clone(),
            text: text.into(),
        })
    };
    let hive = w.ask(&first.id).via.clone().expect("it came through Hive");
    w.ok(
        World::agent(&hive),
        combine("Dana: the 4th, the invoice attached, and the venue moved."),
    );
    assert!(w.ask(&first.id).combined.is_some());
    assert!(matches!(
        w.refused(World::agent(&writer), combine("Mine")),
        Rejected::NotAllowed { .. }
    ));
    w.ok(
        w.member(),
        combine("Hi Dana: the 4th; invoice attached; new venue."),
    );
    assert_eq!(
        w.ask(&first.id).combined.as_deref(),
        Some("Hi Dana: the 4th; invoice attached; new venue.")
    );

    // Split one draft out: its own ask, as it was raised.
    let split = w.ok(
        w.member(),
        Command::AskSplit(AskSplit {
            ask: first.id.clone(),
            part: Some("p2".into()),
        }),
    );
    let Output::Split { asks } = &split.output else {
        panic!("{:?}", split.output)
    };
    let own = w.ask(&asks[0]);
    assert_eq!(own.thread, Some(billing.clone()));
    assert_eq!(own.item, Some(invoice.clone()));
    assert!(matches!(&own.parts[0].spec, PartSpec::Draft { text, .. } if text == "The invoice."));
    let left = w.ask(&first.id);
    assert_eq!(left.parts.len(), 2);
    assert_eq!(left.merged.len(), 2);
    assert!(left.combined.is_none(), "the edited message said more");
    // The rest: every draft but the first, whose ask it is.
    w.ok(
        w.member(),
        Command::AskSplit(AskSplit {
            ask: first.id.clone(),
            part: None,
        }),
    );
    let left = w.ask(&first.id);
    assert_eq!(left.parts.len(), 1);
    assert!(left.merged.is_empty() && !left.together);
    assert_eq!(open_asks(&w).len(), 3);
    // Nothing merged: nothing to split; only the member splits.
    assert!(matches!(
        w.refused(
            w.member(),
            Command::AskSplit(AskSplit {
                ask: first.id.clone(),
                part: None
            })
        ),
        Rejected::Invalid { .. }
    ));
    assert!(matches!(
        w.refused(
            World::agent(&hive),
            Command::AskSplit(AskSplit {
                ask: first.id.clone(),
                part: None
            })
        ),
        // Only the member, or his own assistant thread: Hive is refused
        // before the ask is read.
        Rejected::NotAllowed { .. }
    ));
}

fn unthreaded(parts: Vec<NewPart>) -> Command {
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: None,
        to: None,
        title: "To send".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts,
        together: false,
        brief: pill_proto::Brief { context: "A draft raised by no thread: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

/// A draft of no thread and no item, merged into a project's ask and split
/// back out, stays in that project: nothing of its own says another, so
/// it is never Home, and its project's pause holds it as it holds the ask
/// it came from, until its resume lets it go. A draft of a thread is still
/// placed by its thread.
#[test]
fn a_draft_of_no_thread_or_item_split_out_stays_in_its_asks_project() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    // A Home thread's draft and two of no thread, merged at Home: a thread
    // in a role that drafts, moved out of the project.
    let press = w.role("press", |role| role.drafts_outward = true);
    let writer = w.thread_in(&launch, &press, "The announcement");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: writer.clone(), project: None }));
    let first = raised(&w.ok(World::agent(&writer), raise(&writer, None, vec![draft("Dana Reyes", "The 4th.", None)])));
    w.pass(MINUTE);
    w.ok(w.member(), unthreaded(vec![draft("Dana Reyes", "The invoice.", None)]));
    w.ok(w.member(), unthreaded(vec![draft("Dana Reyes", "The venue moved.", None)]));
    let merged = w.ask(&first.id);
    assert_eq!(merged.merged.len(), 3, "the premise: merged");
    assert_eq!(merged.merged[0].thread.as_ref(), Some(&writer));
    assert!(merged.merged[1..].iter().all(|m| m.thread.is_none() && m.item.is_none()));
    assert_eq!(merged.project, None, "the premise: at Home");
    // Its thread moved into the project, the merged ask goes with it
    // (`hub::keep_asks`): the drafts of no thread are in the project too.
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: writer.clone(), project: Some(launch.clone()) }));
    assert_eq!(w.ask(&first.id).project.as_ref(), Some(&launch));

    let split = |w: &mut World, part: &str| -> Ask {
        let applied = w.ok(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some(part.into()) }));
        let Output::Split { asks } = &applied.output else { panic!("{:?}", applied.output) };
        w.ask(&asks[0])
    };
    let own = split(&mut w, "p2");
    assert_eq!(own.thread, None);
    assert_eq!(own.project.as_ref(), Some(&launch), "kept in its ask's project, never Home");
    assert_eq!(own.held, None);
    assert_eq!(w.ask(&first.id).project.as_ref(), Some(&launch), "what stays stays");

    // Paused, the project holds the one split out as it holds its ask.
    w.ok(
        w.member(),
        Command::ProjectPause(ProjectPause { project: launch.clone(), reason: "Not now".into(), keep: Keep { outcomes: Vec::new(), items: Vec::new(), routines: Vec::new() } }),
    );
    let own = split(&mut w, "p3");
    assert_eq!(own.project.as_ref(), Some(&launch));
    assert!(own.held.is_some(), "held by its project's pause, never asked at Home");
    assert_eq!(own.surfaced_rev, None, "held: in nobody's Inbox");

    // Resumed, the project lets it go: in the Inbox from the resume on.
    let resume = w.ok(w.member(), Command::ProjectResume(OnProject { project: launch.clone() }));
    let own = w.ask(&own.id);
    assert_eq!(own.held, None, "let go by its project's resume");
    assert_eq!(own.surfaced_rev, Some(resume.revision));
    assert_eq!(own.project.as_ref(), Some(&launch));
}

/// A merged draft whose thread was removed is never split back out: whose
/// it was is not known (`merge_target` never merges one), and alone it
/// would be placed by nothing, Home and out of its project's pause. Named,
/// it is refused; "the rest" leaves it in the ask and takes the others.
#[test]
fn a_draft_whose_thread_is_gone_stays_in_its_ask() {
    let Desk { mut w, launch, press, writer, billing, .. } = desk();
    let venue = w.thread_in(&launch, &press, "The venue");
    let first = raised(&w.ok(World::agent(&writer), raise(&writer, None, vec![draft("Dana Reyes", "The 4th.", None)])));
    w.pass(MINUTE);
    w.ok(World::agent(&billing), raise(&billing, None, vec![draft("Dana Reyes", "The invoice.", None)]));
    w.ok(World::agent(&venue), raise(&venue, None, vec![draft("Dana Reyes", "The venue moved.", None)]));
    let merged = w.ask(&first.id);
    assert_eq!(merged.merged.iter().map(|m| m.thread.clone()).collect::<Vec<_>>(), vec![Some(writer.clone()), Some(billing.clone()), Some(venue.clone())], "the premise: merged");
    assert_eq!(merged.project.as_ref(), Some(&launch));

    // The second draft's thread goes; the ask, the first's, stays open.
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: billing.clone() }.into()));
    assert_eq!(w.ask(&first.id).state, AskState::Open);
    let gone = merged.merged[1].part.clone();
    assert!(matches!(
        w.refused(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some(gone.clone()) })),
        Rejected::Conflict { .. }
    ));
    assert_eq!(w.ask(&first.id).merged.len(), 3, "refused: nothing moved");

    // The rest: the venue's draft alone, placed by its thread.
    let applied = w.ok(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: None }));
    let Output::Split { asks } = &applied.output else { panic!("{:?}", applied.output) };
    assert_eq!(asks.len(), 1);
    let own = w.ask(&asks[0]);
    assert_eq!(own.thread.as_ref(), Some(&venue));
    assert_eq!(own.project.as_ref(), Some(&launch));
    let left = w.ask(&first.id);
    assert_eq!(left.merged.iter().map(|m| m.part.clone()).collect::<Vec<_>>(), vec![merged.merged[0].part.clone(), gone]);
    assert_eq!(left.project.as_ref(), Some(&launch));
    // Nothing left to take: refused, the ask as it was.
    assert!(matches!(
        w.refused(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: None })),
        Rejected::Conflict { .. }
    ));
    assert_eq!(w.ask(&first.id).merged.len(), 2);
}

/// The first draft is never split out by name: the ask is its own, so what
/// was left would be answered to its thread and withdrawn with it. Refused,
/// the ask is as it was; the others taken out instead, each ask is its own
/// draft's, and removing one's thread withdraws that one alone.
#[test]
fn the_first_draft_stays_in_the_ask_it_was_raised_in() {
    let Desk { mut w, writer, billing, item, invoice, .. } = desk();
    let first = raised(&w.ok(World::agent(&writer), raise(&writer, Some(&item), vec![draft("Dana Reyes", "The 4th.", Some(&item))])));
    w.pass(MINUTE);
    w.ok(World::agent(&billing), raise(&billing, Some(&invoice), vec![draft("Dana Reyes", "The invoice.", Some(&invoice))]));
    let merged = w.ask(&first.id);
    assert_eq!(merged.merged.iter().map(|m| m.thread.clone()).collect::<Vec<_>>(), vec![Some(writer.clone()), Some(billing.clone())], "the premise: merged");

    let named = Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some(merged.merged[0].part.clone()) });
    assert!(matches!(w.refused(w.member(), named), Rejected::Invalid { .. }));
    assert_eq!(w.ask(&first.id), merged, "refused: nothing moved");

    let applied = w.ok(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some(merged.merged[1].part.clone()) }));
    let Output::Split { asks } = &applied.output else { panic!("{:?}", applied.output) };
    let left = w.ask(&first.id);
    assert_eq!((left.thread.as_ref(), left.item.as_ref()), (Some(&writer), Some(&item)));
    assert!(matches!(&left.parts[..], [part] if matches!(&part.spec, PartSpec::Draft { text, .. } if text == "The 4th.")));
    let own = w.ask(&asks[0]);
    assert_eq!((own.thread.as_ref(), own.item.as_ref()), (Some(&billing), Some(&invoice)));

    // The first's thread removed withdraws the first's ask, never the other's.
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: writer.clone() }.into()));
    assert_eq!(w.ask(&first.id).state, AskState::Withdrawn);
    assert_eq!(w.ask(&own.id).state, AskState::Open);
}

/// With the only other draft's thread gone, the first is still refused by
/// name: never an open ask left to a removed thread's draft alone.
#[test]
fn the_first_draft_is_not_split_from_one_whose_thread_is_gone() {
    let Desk { mut w, writer, billing, .. } = desk();
    let first = raised(&w.ok(World::agent(&writer), raise(&writer, None, vec![draft("Dana Reyes", "The 4th.", None)])));
    w.pass(MINUTE);
    w.ok(World::agent(&billing), raise(&billing, None, vec![draft("Dana Reyes", "The invoice.", None)]));
    assert_eq!(w.ask(&first.id).merged.len(), 2, "the premise: merged");
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: billing.clone() }.into()));
    let before = w.ask(&first.id);
    assert_eq!(before.state, AskState::Open);

    let named = Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some(before.merged[0].part.clone()) });
    assert!(matches!(w.refused(w.member(), named), Rejected::Invalid { .. }));
    assert_eq!(w.ask(&first.id), before, "refused: nothing moved");
}

/// Take all: the approvals go; a draft, an ask for the outside or
/// irreversible gate, and a deletion stay for the member, and the answer
/// says how many.
#[test]
fn take_all_leaves_outside_sends_and_deletions() {
    let Desk {
        mut w,
        writer,
        item,
        ..
    } = desk();
    let plain = raised(&w.ok(
        World::agent(&writer),
        gated(
            raise(&writer, Some(&item), vec![approve("Book the room")]),
            "spends",
        ),
    ));
    let to_send = raised(&w.ok(
        World::agent(&writer),
        raise(&writer, None, vec![draft("Dana Reyes", "The 4th.", None)]),
    ));
    let deleting = raised(&w.ok(
        World::agent(&writer),
        gated(
            raise(&writer, Some(&item), vec![approve("Delete the old branch")]),
            "spends",
        ),
    ));
    let gated = raised(&w.ok(
        World::agent(&writer),
        gated(
            raise(&writer, Some(&item), vec![approve("Publish the page")]),
            "irreversible",
        ),
    ));
    let all: Vec<OneAnswer> = [&plain, &to_send, &deleting, &gated]
        .iter()
        .map(|ask| OneAnswer {
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            ask: ask.id.clone(),
            part: "p1".into(),
            value: AnswerValue::Yes,
            note: String::new(),
            expect_rev: None,
        })
        .collect();
    let took = w.ok(
        w.member(),
        Command::AskAnswerMany(AskAnswerMany {
            retention_sources: Default::default(),
            kept_files: Vec::new(),
            answers: all,
            through: "the app".into(),
        }),
    );
    let Output::Batch {
        answered,
        left,
        left_asks,
    } = took.output
    else {
        panic!("{:?}", took.output)
    };
    assert_eq!((answered, left), (1, 3));
    assert_eq!(
        left_asks,
        [to_send.id.clone(), deleting.id.clone(), gated.id.clone()]
    );
    assert_eq!(w.ask(&plain.id).state, AskState::Answered);
    for id in &left_asks {
        let ask = w.ask(id);
        assert_eq!(ask.state, AskState::Open);
        assert!(ask.parts.iter().all(|p| p.answer.is_none()));
    }
}

/// What keeps two drafts to the same name apart: one ask to two people,
/// an ask for a named member, another project, or the window passed. A
/// draft joining one its member split keeps a part name of its own.
#[test]
fn what_keeps_drafts_apart_and_how_parts_are_named() {
    // An ask to two people takes no more, and is never merged.
    let Desk {
        mut w,
        writer,
        billing,
        ..
    } = desk();
    let both = raised(&w.ok(
        World::agent(&writer),
        raise(
            &writer,
            None,
            vec![
                draft("Dana Reyes", "The 4th.", None),
                draft("Sam Okafor", "The 4th.", None),
            ],
        ),
    ));
    let dana = raised(&w.ok(
        World::agent(&billing),
        raise(
            &billing,
            None,
            vec![draft("Dana Reyes", "The invoice.", None)],
        ),
    ));
    assert_ne!(dana.id, both.id);
    let again = raised(&w.ok(
        World::agent(&billing),
        raise(
            &billing,
            None,
            vec![
                draft("Dana Reyes", "Also.", None),
                draft("Sam Okafor", "Also.", None),
            ],
        ),
    ));
    assert_ne!(again.id, both.id);
    assert_ne!(again.id, dana.id);

    // One for a named member is apart from one for anyone.
    let owner = w.member().member().cloned().unwrap();
    let mut named = raise(&writer, None, vec![draft("Lee Park", "Hello.", None)]);
    if let Command::AskRaise(a) = &mut named {
        a.to = Some(owner);
    }
    let to_him = raised(&w.ok(World::agent(&writer), named));
    let anyone = raised(&w.ok(
        World::agent(&billing),
        raise(&billing, None, vec![draft("Lee Park", "Hi.", None)]),
    ));
    assert_ne!(anyone.id, to_him.id);

    // Another project's draft to the same name is its own.
    let legal = w.project("Legal");
    let lawyer_role = w.role("legal press", |role| {
        role.drafts_outward = true;
        role.scope = Scope::Project {
            project: legal.clone(),
        };
    });
    let counsel = w.thread_in(&legal, &lawyer_role, "Counsel");
    let elsewhere = raised(&w.ok(
        World::agent(&counsel),
        raise(
            &counsel,
            None,
            vec![draft("Dana Reyes", "From legal.", None)],
        ),
    ));
    assert_ne!(elsewhere.id, dana.id);

    // Past the window, alone.
    let Desk {
        mut w,
        writer,
        billing,
        ..
    } = desk();
    let first = raised(&w.ok(
        World::agent(&writer),
        raise(&writer, None, vec![draft("Dana Reyes", "One.", None)]),
    ));
    w.pass(DRAFTS_WINDOW + 1);
    let late = raised(&w.ok(
        World::agent(&billing),
        raise(&billing, None, vec![draft("Dana Reyes", "Two.", None)]),
    ));
    assert_ne!(late.id, first.id);

    // A blocking draft raised first takes in no later one.
    let Desk {
        mut w,
        writer,
        billing,
        ..
    } = desk();
    let mut blocking = raise(&writer, None, vec![draft("Dana Reyes", "Wait.", None)]);
    if let Command::AskRaise(a) = &mut blocking {
        a.blocking = true;
    }
    let held = raised(&w.ok(World::agent(&writer), blocking));
    let after = raised(&w.ok(
        World::agent(&billing),
        raise(&billing, None, vec![draft("Dana Reyes", "Then.", None)]),
    ));
    assert_ne!(after.id, held.id);
    assert_eq!(w.ask(&held.id).parts.len(), 1);

    // Three drafts are p1, p2, p3; with p2 split out, the next is p4.
    let Desk {
        mut w,
        writer,
        billing,
        launch,
        ..
    } = desk();
    let role = w
        .store
        .find::<Thread>(writer.as_str())
        .unwrap()
        .unwrap()
        .role
        .unwrap();
    let third = w.thread_in(&launch, &role, "The venue");
    let fourth = w.thread_in(&launch, &role, "The caterer");
    let first = raised(&w.ok(
        World::agent(&writer),
        raise(&writer, None, vec![draft("Dana Reyes", "One.", None)]),
    ));
    for (thread, text) in [(&billing, "Two."), (&third, "Three.")] {
        w.ok(
            World::agent(thread),
            raise(thread, None, vec![draft("Dana Reyes", text, None)]),
        );
    }
    let ids = |w: &World| -> Vec<String> {
        w.ask(&first.id)
            .parts
            .iter()
            .map(|p| p.id.clone())
            .collect()
    };
    assert_eq!(ids(&w), ["p1", "p2", "p3"]);
    w.ok(
        w.member(),
        Command::AskSplit(AskSplit {
            ask: first.id.clone(),
            part: Some("p2".into()),
        }),
    );
    w.ok(
        World::agent(&fourth),
        raise(&fourth, None, vec![draft("Dana Reyes", "Four.", None)]),
    );
    assert_eq!(ids(&w), ["p1", "p3", "p4"]);
}

/// An open item of the launch with `gate` on it.
fn gated_item(w: &mut World, outcome: &OutcomeId, title: &str, gate: &str) -> ItemId {
    let mut file = item_under(outcome, title);
    file.gate = vec![gate.into()];
    let (item, _) = w.file(w.member(), file);
    assert_eq!(w.item(&item).gate, [gate], "the premise: gated");
    item
}

fn answered(w: &mut World, ask: &Ask, value: AnswerValue) {
    let member = w.member();
    w.ok(
        member,
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask: ask.id.clone(),
            part: "p1".into(),
            value,
            through: "the app".into(),
            note: String::new(),
            expect_rev: None,
        }),
    );
    assert_eq!(w.ask(&ask.id).state, AskState::Answered);
}

/// The ask stands alone, for the gate and item it was raised for.
fn stands_alone(w: &World, ask: &Ask, gate: Option<&str>, item: Option<&ItemId>, what: &str) {
    let now = w.ask(&ask.id);
    assert_eq!((now.gate.as_deref(), now.item.as_ref()), (gate, item), "{what}");
    assert_eq!((now.parts.len(), now.merged.len(), now.state), (1, 0, AskState::Open), "{what}");
}

/// A draft for its item's gate never joins an open ask: folded into one for
/// no gate, its yes would lift nothing. Its own ask keeps the gate and the
/// item, and the yes on it lifts the gate.
#[test]
fn a_draft_for_a_gate_never_joins_an_open_ask() {
    let Desk { mut w, launch, writer, billing, .. } = desk();
    let outcome = w.outcome(&launch, "The announcement");
    let announced = gated_item(&mut w, &outcome, "Tell Dana it is on", "outside");
    let plain = raised(&w.ok(World::agent(&writer), raise(&writer, None, vec![draft("Dana Reyes", "The 4th.", None)])));
    w.pass(MINUTE);
    let applied = w.ok(World::agent(&billing), gated(raise(&billing, Some(&announced), vec![draft("Dana Reyes", "It is on.", None)]), "outside"));
    let own = raised(&applied);
    assert_ne!(own.id, plain.id);
    assert!(events_of(&applied.events, EventKind::AskDraftsMerged).is_empty());
    stands_alone(&w, &plain, None, None, "the one for no gate");
    stands_alone(&w, &own, Some("outside"), Some(&announced), "the one for the gate");

    answered(&mut w, &own, AnswerValue::Yes);
    assert!(w.item(&announced).gate.is_empty(), "its yes lifts the gate");
    assert_eq!(w.ask(&plain.id).state, AskState::Open, "the other is still to answer");
}

/// A draft raised for no gate, merged into another's ask, then raised again
/// for its item's gate is no retry of the first: the merged ask is for no
/// gate, so its yes would lift nothing. The second is an ask of its own,
/// whose yes lifts the gate, and the merged one is as it was. Raised again
/// for no gate, it is still taken for a retry.
#[test]
fn a_merged_draft_raised_again_for_a_gate_is_an_ask_of_its_own() {
    let Desk { mut w, launch, writer, billing, .. } = desk();
    let outcome = w.outcome(&launch, "The announcement");
    let announced = gated_item(&mut w, &outcome, "Tell Dana it is on", "outside");
    let first = raised(&w.ok(World::agent(&writer), raise(&writer, None, vec![draft("Dana Reyes", "The 4th.", None)])));
    w.pass(MINUTE / 2);
    let again = || raise(&billing, Some(&announced), vec![draft("Dana Reyes", "It is on.", None)]);
    let joined = w.ok(World::agent(&billing), again());
    assert_eq!(events_of(&joined.events, EventKind::AskDraftsMerged).len(), 1, "the premise: merged");
    let merged = w.ask(&first.id);
    assert_eq!((merged.parts.len(), merged.gate.as_deref()), (2, None), "the premise: merged, for no gate");

    // Within the two minutes a retry is looked for in.
    w.pass(MINUTE / 2);
    assert_eq!(raised(&w.ok(World::agent(&billing), again())).id, first.id, "the same for no gate: a retry");
    let applied = w.ok(World::agent(&billing), gated(again(), "outside"));
    let own = raised(&applied);
    assert_ne!(own.id, first.id, "for the gate: no retry");
    assert_eq!(events_of(&applied.events, EventKind::AskRaised).len(), 1);
    assert!(events_of(&applied.events, EventKind::AskDraftsMerged).is_empty());
    stands_alone(&w, &own, Some("outside"), Some(&announced), "the one for the gate");
    assert_eq!(w.ask(&first.id), merged, "the merged one is as it was");
    // Its own retry is itself.
    assert_eq!(raised(&w.ok(World::agent(&billing), gated(again(), "outside"))).id, own.id);
    assert_eq!(open_asks(&w).len(), 2);

    answered(&mut w, &own, AnswerValue::Yes);
    assert!(w.item(&announced).gate.is_empty(), "its yes lifts the gate");
    assert_eq!(w.ask(&first.id), merged, "the merged one is still to answer");
}

/// Nothing joins an open ask for a gate: not a draft for no gate, for
/// another gate, for the same gate on another item, nor for the very same
/// gate and item. Each is answered on its own: a no to the one for no gate
/// keeps no gate on, and each yes lifts its own item's gate alone.
#[test]
fn nothing_joins_an_open_ask_for_a_gate() {
    let Desk { mut w, launch, press, writer, billing, .. } = desk();
    let outcome = w.outcome(&launch, "The announcement");
    let first_item = gated_item(&mut w, &outcome, "Tell Dana it is on", "outside");
    let second_item = gated_item(&mut w, &outcome, "Tell Dana the price", "outside");
    let paid_item = gated_item(&mut w, &outcome, "Offer Dana a deposit", "spends");
    let venue = w.thread_in(&launch, &press, "The venue");

    let first = raised(&w.ok(World::agent(&writer), gated(raise(&writer, Some(&first_item), vec![draft("Dana Reyes", "It is on.", None)]), "outside")));
    w.pass(MINUTE / 4);
    let mut own = Vec::new();
    for (what, thread, gate, item, text) in [
        ("for no gate", &billing, None, None, "Your invoice."),
        ("for another gate", &billing, Some("spends"), Some(&paid_item), "A deposit of 200."),
        ("for the gate on another item", &venue, Some("outside"), Some(&second_item), "It costs 900."),
        ("for the same gate and item", &venue, Some("outside"), Some(&first_item), "It is on, at noon."),
    ] {
        let command = raise(thread, item, vec![draft("Dana Reyes", text, None)]);
        let applied = w.ok(World::agent(thread), match gate {
            Some(gate) => gated(command, gate),
            None => command,
        });
        assert!(events_of(&applied.events, EventKind::AskDraftsMerged).is_empty(), "{what}");
        let ask = raised(&applied);
        stands_alone(&w, &ask, gate, item, what);
        stands_alone(&w, &first, Some("outside"), Some(&first_item), what);
        own.push(ask);
    }
    assert_eq!(open_asks(&w).len(), 5);

    let [plain, paid, second, again] = &own[..] else { panic!("{own:?}") };
    answered(&mut w, plain, AnswerValue::No);
    answered(&mut w, &first, AnswerValue::Yes);
    assert!(w.item(&first_item).gate.is_empty(), "a no to an unrelated draft keeps no gate on");
    assert_eq!(w.item(&second_item).gate, ["outside"], "its own yes alone lifts it");
    answered(&mut w, second, AnswerValue::Yes);
    assert!(w.item(&second_item).gate.is_empty());
    assert_eq!(w.item(&paid_item).gate, ["spends"], "still to answer");
    assert_eq!((w.ask(&paid.id).state, w.ask(&again.id).state), (AskState::Open, AskState::Open));
}

/// The drafts window is a day at most.
#[test]
fn the_drafts_window_is_a_day_at_most() {
    let mut w = World::new();
    let day = 24 * 60 * 60_000;
    w.ok(
        w.member(),
        Command::WorkspaceSetDraftsWindow(SetDraftsWindow { window: day }),
    );
    assert!(matches!(
        w.refused(
            w.member(),
            Command::WorkspaceSetDraftsWindow(SetDraftsWindow { window: day + 1 })
        ),
        Rejected::Invalid { .. }
    ));
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 24, ..ProptestConfig::default() })]

    /// However drafts arrive, none is lost, each open `To send` ask goes to
    /// one person, and two to the same person never stay apart when the
    /// later came within the window of the earlier.
    #[test]
    fn drafts_merge_by_person_and_window(
        drafts in prop::collection::vec((0usize..3, 0i64..4), 1..10),
    ) {
        let Desk { mut w, writer, .. } = desk();
        let people = ["Dana Reyes", "Sam Okafor", "Lee Park"];
        // Each its own words: the very same draft again within two minutes
        // is a retry of the first, not another.
        for (n, (person, gap)) in drafts.iter().enumerate() {
            w.pass(gap * MINUTE);
            w.ok(World::agent(&writer), raise(&writer, None, vec![draft(people[*person], &format!("Text {n}"), None)]));
        }
        let asks = open_asks(&w);
        let parts: usize = asks.iter().map(|a| a.parts.len()).sum();
        prop_assert_eq!(parts, drafts.len());
        let mut firsts: Vec<(String, Millis)> = Vec::new();
        for ask in &asks {
            let mut to: Vec<String> = ask.parts.iter().map(|p| match &p.spec {
                PartSpec::Draft { recipient, .. } => recipient.clone(),
                _ => String::new(),
            }).collect();
            to.dedup();
            prop_assert_eq!(to.len(), 1);
            prop_assert_eq!(ask.merged.len() > 1, ask.parts.len() > 1);
            firsts.push((to[0].clone(), ask.raised.at));
        }
        firsts.sort_by_key(|(to, at)| (to.clone(), *at));
        for pair in firsts.windows(2) {
            if pair[0].0 == pair[1].0 {
                prop_assert!(pair[1].1 - pair[0].1 > DRAFTS_WINDOW, "{:?}", pair);
            }
        }
    }

    /// Take all never answers what goes outside or deletes, and answers
    /// every other ask it was given.
    #[test]
    fn take_all_never_takes_an_outside_send(kinds in prop::collection::vec(0usize..4, 1..8)) {
        let Desk { mut w, writer, item, .. } = desk();
        let mut asks = Vec::new();
        for (n, kind) in kinds.iter().enumerate() {
            let command = match kind {
                0 => gated(raise(&writer, Some(&item), vec![approve(&format!("Book room {n}"))]), "spends"),
                1 => raise(&writer, Some(&item), vec![draft(&format!("Person {n}"), "Text", None)]),
                2 => gated(raise(&writer, Some(&item), vec![approve(&format!("Remove the file {n}"))]), "spends"),
                _ => gated(raise(&writer, Some(&item), vec![approve(&format!("Archive page {n}"))]), "outside"),
            };
            asks.push(raised(&w.ok(World::agent(&writer), command)));
        }
        let all = asks.iter().map(|ask| OneAnswer {
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            ask: ask.id.clone(), part: "p1".into(), value: AnswerValue::Yes, note: String::new(),
            expect_rev: None,
        }).collect();
        let took = w.ok(w.member(), Command::AskAnswerMany(AskAnswerMany { retention_sources: Default::default(), kept_files: Vec::new(), answers: all, through: "the app".into() }));
        let Output::Batch { answered, left, .. } = took.output else { panic!() };
        let mut want_left = 0;
        for ask in &asks {
            let now = w.ask(&ask.id);
            if ask.outside_or_deleting() {
                want_left += 1;
                prop_assert_eq!(now.state, AskState::Open);
            } else {
                prop_assert_eq!(now.state, AskState::Answered);
            }
        }
        prop_assert_eq!(left, want_left);
        prop_assert_eq!(answered as usize, asks.len() - want_left as usize);
    }
}

fn edit(ask: &AskId, part: &str, messages: &[&str]) -> Command {
    Command::AskEdit(AskEdit {
        retention_sources: Default::default(),
        ask: ask.clone(),
        part: part.into(),
        messages: messages.iter().map(|m| (*m).to_owned()).collect(),
        patch: None,
        expect_rev: None,
    })
}

fn sent(ask: &AskId, recipient: &str, text: &str) -> Command {
    Command::HubAnswerUsed(AnswerUse {
        ask: ask.clone(),
        part: "p1".into(),
        draft: Some(DraftSent {
            recipient: recipient.into(),
            text: text.into(),
        }),
        spend: None,
        last_message: None,
        unapplied: None,
    })
}

/// The member writes a draft in his own words, as one message or several,
/// before he answers it: the yes holds for exactly what he wrote, and the
/// draft as the agent wrote it is no longer sent.
#[test]
fn an_edited_draft_is_what_the_yes_sends() {
    let Desk {
        mut w,
        writer,
        item,
        ..
    } = desk();
    let ask = raised(&w.ok(
        World::agent(&writer),
        raise(
            &writer,
            Some(&item),
            vec![draft("Dana Reyes", "The launch is on the 4th.", Some(&item))],
        ),
    ));
    // His words alone: no agent rewrites a draft, and every message says something.
    assert!(matches!(
        w.refused(World::agent(&writer), edit(&ask.id, "p1", &["Mine"])),
        Rejected::NotAllowed { .. }
    ));
    for empty in [&[][..], &["Hi Dana", "  "][..]] {
        assert!(matches!(
            w.refused(w.member(), edit(&ask.id, "p1", empty)),
            Rejected::Invalid { .. }
        ));
    }
    assert!(matches!(
        w.refused(w.member(), edit(&ask.id, "p9", &["Hi"])),
        Rejected::Invalid { .. }
    ));
    let many: Vec<String> = (0..=DRAFT_MESSAGES_MOST).map(|n| format!("Line {n}")).collect();
    let many: Vec<&str> = many.iter().map(String::as_str).collect();
    assert!(matches!(
        w.refused(w.member(), edit(&ask.id, "p1", &many)),
        Rejected::Invalid { .. }
    ));

    // Two messages: the text is their join, and they are kept in order.
    let edited = w.ok(
        w.member(),
        edit(&ask.id, "p1", &[" Hi Dana, ", "The launch moved to the 5th."]),
    );
    assert_eq!(events_of(&edited.events, EventKind::AskEdited).len(), 1);
    let PartSpec::Draft { text, messages, .. } = w.ask(&ask.id).parts[0].spec.clone() else {
        panic!("a draft")
    };
    assert_eq!(text, "Hi Dana,\n\nThe launch moved to the 5th.");
    assert_eq!(messages, ["Hi Dana,", "The launch moved to the 5th."]);
    // The same again changes nothing.
    assert!(matches!(
        w.ok(w.member(), edit(&ask.id, "p1", &["Hi Dana,", "The launch moved to the 5th."])).output,
        Output::Skipped { .. }
    ));

    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask: ask.id.clone(),
            part: "p1".into(),
            value: AnswerValue::Yes,
            note: String::new(),
            through: "web".into(),
            expect_rev: None,
        }),
    );
    // Answered: it is not rewritten under the yes.
    assert!(matches!(
        w.refused(w.member(), edit(&ask.id, "p1", &["Something else"])),
        Rejected::Conflict { .. }
    ));
    // The agent's own words are not what was answered.
    let old = w.hub(sent(&ask.id, "Dana Reyes", "The launch is on the 4th.")).unwrap();
    assert!(matches!(old.output, Output::AnswerNotUsed { asked_again: false, .. }));
    let new = w
        .hub(sent(&ask.id, "Dana Reyes", "Hi Dana,\n\nThe launch moved to the 5th."))
        .unwrap();
    assert!(matches!(new.output, Output::AnswerUsed), "{:?}", new.output);
}

/// Back to one message: the list is empty again, and a folded message of a
/// merged ask is dropped, since it no longer says what the drafts say.
#[test]
fn an_edit_to_one_message_and_a_merged_ask() {
    let Desk {
        mut w,
        writer,
        billing,
        item,
        invoice,
        ..
    } = desk();
    let first = raised(&w.ok(
        World::agent(&writer),
        raise(&writer, Some(&item), vec![draft("Dana Reyes", "The 4th.", Some(&item))]),
    ));
    w.pass(MINUTE);
    raised(&w.ok(
        World::agent(&billing),
        raise(&billing, Some(&invoice), vec![draft("Dana Reyes", "The invoice.", Some(&invoice))]),
    ));
    w.ok(
        w.member(),
        Command::AskCombine(AskCombine {
            retention_sources: Default::default(),
            ask: first.id.clone(),
            text: "Dana: the 4th, and the invoice.".into(),
        }),
    );
    w.ok(w.member(), edit(&first.id, "p2", &["The invoice,", "attached."]));
    w.ok(w.member(), edit(&first.id, "p2", &["The invoice, attached."]));
    let ask = w.ask(&first.id);
    assert!(ask.combined.is_none());
    assert!(matches!(
        &ask.parts[1].spec,
        PartSpec::Draft { text, messages, .. } if text == "The invoice, attached." && messages.is_empty()
    ));
    // Only a draft is edited.
    let other = raised(&w.ok(
        World::agent(&writer),
        raise(&writer, None, vec![approve("Publish the page")]),
    ));
    assert!(matches!(
        w.refused(w.member(), edit(&other.id, "p1", &["Hi"])),
        Rejected::Invalid { .. }
    ));
}

/// A draft raised as several messages says the same in its text.
#[test]
fn a_draft_raised_as_messages_is_their_join() {
    let Desk { mut w, writer, .. } = desk();
    let part = |text: &str, messages: &[&str]| NewPart {
        id: None,
        spec: PartSpec::Draft {
            recipient: "Dana Reyes".into(),
            text: text.into(),
            quoted: String::new(),
            then: None,
            messages: messages.iter().map(|m| (*m).to_owned()).collect(),
        },
        required: true,
        recommended: None,
        on: None,
        blocks: Vec::new(),
        when: None,
    };
    assert!(matches!(
        w.refused(World::agent(&writer), raise(&writer, None, vec![part("Hi", &["Hi", "there"])])),
        Rejected::AskRefused { .. }
    ));
    let ask = raised(&w.ok(
        World::agent(&writer),
        raise(&writer, None, vec![part("Hi\n\nthere", &["Hi", "there"])]),
    ));
    assert!(matches!(&ask.parts[0].spec, PartSpec::Draft { messages, .. } if messages.len() == 2));
}
