//! Seven stories, each told in the order it would happen.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

/// An agent claims an item and stops renewing.
///
/// A product launch has an item, "Write the press release". An agent claims
/// it for ten minutes and renews once. Then it goes quiet. Once the lease
/// has run out nobody honours it: the item shows as stuck, the agent cannot
/// renew, the hub reopens the item and tells the project's Hive, and
/// another agent can take it. The item has not "come back", so its round
/// stays where it was.
#[test]
fn an_agent_claims_an_item_and_stops_renewing() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let press = w.outcome(&launch, "Press kit ready");
    let hive = w.hive(&launch);
    let writer = w.thread(Some(&launch), "Writer");
    let second = w.thread(Some(&launch), "Second writer");
    let (item, _) = w.file(
        World::agent(&hive),
        item_under(&press, "Write the press release"),
    );

    // Nobody holds it yet, so it is stuck: it needs someone.
    assert_eq!(w.status(&item), Some(Status::Stuck));

    w.claim(&writer, &item, 10 * MINUTE).unwrap();
    assert_eq!(w.status(&item), Some(Status::Moving));
    // It is held for agents, and the thread that took it is in its claim.
    assert_eq!(w.item(&item).holder, Holder::Agent { role: None });
    assert_eq!(
        w.item(&item).claim.map(|claim| claim.thread),
        Some(writer.clone())
    );

    // While the lease runs, nobody else can take it: a claim conflict,
    // naming the holder, not to be retried.
    assert!(matches!(
        w.claim(&second, &item, 10 * MINUTE),
        Err(Rejected::ClaimConflict { ref holder, retry: false, .. }) if *holder == writer
    ));

    // Five minutes in, the agent renews: the lease now runs to minute 15.
    w.pass(5 * MINUTE);
    w.renew(&writer, &item, 10 * MINUTE).unwrap();
    w.pass(9 * MINUTE);
    assert_eq!(w.status(&item), Some(Status::Moving));

    // Then it stops. At minute 16 the lease has lapsed.
    w.pass(2 * MINUTE);
    assert_eq!(w.status(&item), Some(Status::Stuck));
    let late = w.renew(&writer, &item, 10 * MINUTE).unwrap_err();
    assert!(
        late.to_string()
            .contains("a lapsed lease is never honoured"),
        "{late}"
    );

    // The hub reopens it and tells Hive.
    let events = w.tick();
    assert_eq!(events_of(&events, EventKind::ItemLeaseLapsed).len(), 1);
    // In a hidden check-in, never a discussion (HM-1).
    let told = events_of(&events, EventKind::HiveTold);
    assert_eq!(told.len(), 1);
    assert_ne!(told[0].detail["thread"], hive.to_string());
    let check_in: ThreadId = told[0].detail["thread"].as_str().unwrap().parse().unwrap();
    assert!(w.store.find::<Thread>(check_in.as_str()).unwrap().unwrap().origin.is_hidden_hub());
    let reopened = w.item(&item);
    assert_eq!(reopened.state, ItemState::Open);
    assert_eq!(reopened.holder, Holder::Agent { role: None });
    assert_eq!(reopened.claim, None);
    assert_eq!(w.status(&item), Some(Status::Stuck));
    assert_eq!(reopened.round, 0, "a lapsed lease is not a new round");

    // Another agent takes it.
    w.claim(&second, &item, 10 * MINUTE).unwrap();
    assert_eq!(w.status(&item), Some(Status::Moving));
    assert_eq!(w.item(&item).claim.unwrap().thread, second);
}

/// Five threads file an item about the same thing.
///
/// During a software release, five agents each notice the same failing
/// check and report it. The first report becomes the item. The next four
/// join it as sources; no second investigation starts. When the item
/// closes, all five are listed to be told. A sixth report about the same
/// thing that asks for something else is not merged: both items record that
/// nobody has decided yet.
#[test]
fn five_threads_file_an_item_about_the_same_thing() {
    let mut w = World::new();
    let release = w.project("Release 4.2");
    let ready = w.outcome(&release, "Ready to ship");
    let threads: Vec<ThreadId> = (1..=5)
        .map(|n| w.thread(Some(&release), &format!("Checker {n}")))
        .collect();

    // The same thing, written five ways.
    let spellings = [
        "https://tracker.example/issue/42",
        "tracker.example/issue/42/",
        "HTTPS://Tracker.Example/Issue/42",
        "  tracker.example/issue/42  ",
        "http://tracker.example/issue/42",
    ];
    let mut filed = Vec::new();
    for (thread, key) in threads.iter().zip(spellings) {
        let mut report = item_under(&ready, "Fix the failing sign-in check");
        report.things = vec![about(key)];
        filed.push(w.file(World::agent(thread), report));
    }

    let (first, how) = &filed[0];
    assert_eq!(*how, FiledAs::New);
    for (item, how) in &filed[1..] {
        assert_eq!(item, first, "a later report joined the first item");
        assert_eq!(*how, FiledAs::Merged);
    }
    assert_eq!(w.store.all::<Item>().unwrap().len(), 1);
    assert_eq!(w.store.all::<Thing>().unwrap().len(), 1);
    let item = w.item(first);
    assert_eq!(item.sources.len(), 5);
    for (source, thread) in item.sources.iter().zip(&threads) {
        assert_eq!(
            source.from,
            SourceOf::Thread {
                thread: thread.clone()
            }
        );
    }

    // A different ask about the same thing is a second item, and both
    // record that it is undecided.
    let other_thread = w.thread(Some(&release), "Writer");
    let mut other = item_under(&ready, "Tell customers the sign-in page was down");
    other.things = vec![about("tracker.example/issue/42")];
    let applied = w.ok(World::agent(&other_thread), Command::ItemFile(other));
    let Output::Filed {
        item: second,
        how,
        undecided,
        ..
    } = applied.output
    else {
        panic!("the report was not filed");
    };
    assert_eq!(how, FiledAs::New);
    assert_eq!(undecided, vec![first.clone()]);
    assert_eq!(w.item(first).overlaps[0].other, second);
    assert_eq!(w.item(first).overlaps[0].decision, Decision::Undecided);
    assert_eq!(w.item(&second).overlaps[0].other, *first);

    // The first item closes: each of its five sources is to be told.
    let closed = w.close(first, "The check passes again.");
    let told = events_of(&closed.events, EventKind::SourceTold);
    assert_eq!(told.len(), 5);
    for (event, thread) in told.iter().zip(&threads) {
        assert_eq!(event.detail["source"]["thread"], thread.to_string());
    }
    // The second item is still open, so the outcome is not yet offered.
    assert!(events_of(&closed.events, EventKind::OutcomeOffered).is_empty());
    let last = w.close(&second, "Customers were told.");
    assert_eq!(events_of(&last.events, EventKind::OutcomeOffered).len(), 1);
}

/// An answer is given, the thing changes, and the answer is not used.
///
/// In a legal matter an agent drafts a reply to the other side's counsel
/// about "draft 3" of an agreement and asks a member to approve sending it.
/// The member says yes. Before the reply goes out, draft 4 arrives. The
/// hub does not send: the answer was given on draft 3. The part goes back
/// to the member with what changed. Once the member answers again the
/// reply is sent, exactly once, and only with the text that was approved.
#[test]
fn an_answer_is_given_the_thing_changes_and_the_answer_is_not_used() {
    let mut w = World::new();
    let matter = w.project("Supplier agreement");
    let signed = w.outcome(&matter, "Agreement signed");
    // Its role may write text that goes outside.
    let drafting = w.role("drafting", |role| role.drafts_outward = true);
    let counsel = w.thread_in(&matter, &drafting, "Drafting");
    let agreement: ThingId = made(&w.ok(
        World::agent(&counsel),
        Command::ThingUpsert(ThingUpsert {
            id: None,
            key: "Supplier agreement".into(),
            kind: "document".into(),
            source: "shared drive".into(),
            title: Some("Supplier agreement".into()),
            url: None,
            state: None,
            version: Some("draft 3".into()),
            project: None,
        }),
    ));
    let mut reply = item_under(&signed, "Reply to their counsel on clause 9");
    reply.things = vec![about("supplier agreement")];
    let (item, _) = w.file(World::agent(&counsel), reply);

    let text = "We accept clause 9 as revised in draft 3.";
    let draft = NewPart {
        id: Some("reply".into()),
        spec: PartSpec::Draft {
            recipient: "their counsel".into(),
            text: text.into(),
            quoted: "Please confirm clause 9.".into(),
            then: None,
            messages: Vec::new(),
        },
        required: true,
        recommended: None,
        on: Some(PartOn {
            thing: Some(agreement.clone()),
            last_message: Some("Please confirm clause 9.".into()),
        }),
        blocks: Vec::new(),
        when: None,
    };
    let ask: AskId = made(&w.ok(
        World::agent(&counsel),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: Some(item.clone()),
            thread: None,
            to: None,
            title: "Send this reply on clause 9?".into(),
            attachments: Vec::new(),
            blocking: true,
            gate: Some("outside".into()),
            gates: Vec::new(),
            parts: vec![draft],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    ));
    assert_eq!(w.store.needs(&w.owner).unwrap().len(), 1);

    let yes = |ask: &AskId| {
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask: ask.clone(),
            part: "reply".into(),
            value: AnswerValue::Yes,
            through: "the desktop client".into(),
            note: String::new(),
            expect_rev: None,
        })
    };
    let send = |text: &str| {
        Command::HubAnswerUsed(AnswerUse {
            ask: ask.clone(),
            part: "reply".into(),
            draft: Some(DraftSent {
                recipient: "their counsel".into(),
                text: text.into(),
            }),
            spend: None,
            last_message: None,
            unapplied: None,
        })
    };

    // The member approves the reply as written, on draft 3.
    w.ok(w.member(), yes(&ask));
    assert_eq!(w.ask(&ask).state, AskState::Answered);
    assert_eq!(
        w.ask(&ask).parts[0]
            .answer
            .as_ref()
            .unwrap()
            .on
            .version
            .as_deref(),
        Some("draft 3")
    );
    assert!(w.store.needs(&w.owner).unwrap().is_empty());

    // Draft 4 arrives before the reply is sent.
    w.pass(HOUR);
    w.ok(
        World::agent(&counsel),
        Command::ThingReport(ThingReport {
            thing: agreement.clone(),
            state: None,
            version: Some("draft 4".into()),
            event: None,
            check: None,
        }),
    );

    // The hub goes to send. The answer is not used, and the part is asked
    // again with what changed.
    let attempt = w.hub(send(text)).unwrap();
    let Output::AnswerNotUsed {
        reason,
        asked_again,
    } = attempt.output
    else {
        panic!("the reply was sent on an answer given for an earlier draft");
    };
    assert!(asked_again);
    assert!(
        reason.contains("draft 4") && reason.contains("draft 3"),
        "{reason}"
    );
    let again = w.ask(&ask);
    assert_eq!(again.state, AskState::Open);
    assert!(again.parts[0].answer.is_none());
    assert!(again.parts[0]
        .asked_again
        .as_ref()
        .unwrap()
        .changed
        .contains("draft 4"));
    assert_eq!(w.store.needs(&w.owner).unwrap().len(), 1);

    // The member reads draft 4 and approves again.
    w.ok(w.member(), yes(&ask));

    // A reply with other words than the ones approved is not sent.
    let altered = w.hub(send("We accept clause 9 and clause 10.")).unwrap();
    assert!(matches!(
        altered.output,
        Output::AnswerNotUsed {
            asked_again: false,
            ..
        }
    ));

    // The approved text is sent, once.
    assert_eq!(w.hub(send(text)).unwrap().output, Output::AnswerUsed);
    let twice = w.hub(send(text)).unwrap();
    assert!(matches!(twice.output, Output::AnswerNotUsed { .. }));

    // An answer that has been used cannot be taken back.
    let taken = w.refused(
        w.member(),
        Command::AskTakeBack(AskTakeBack {
            ask: ask.clone(),
            part: "reply".into(),
        }),
    );
    assert!(matches!(taken, Rejected::Conflict { .. }));
}

/// A standing approval is used twice inside its gap.
///
/// A member says: "You may send the weekly status note to the client
/// without asking me, at most once a week." An agent cannot record that
/// for them; the member does. The agent uses the approval on Tuesday. On
/// Thursday it wants to use it again. Without a written reason that is
/// refused and nothing is logged. With a reason it goes through, and the
/// log shows both uses and which one fell inside the gap. The member marks
/// that second use as wrong, then removes the approval in one step, and it
/// cannot be used at all.
#[test]
fn a_standing_approval_is_used_twice_inside_its_gap() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let agent = w.thread(Some(&launch), "Client updates");
    let words =
        "You may send the weekly status note to the client without asking me, at most once a week.";
    let add = Command::RuleAdd(RuleAdd {
        id: None,
        scope: Scope::Project {
            project: launch.clone(),
        },
        role: None,
        text: "The weekly status note may go to the client without an ask.".into(),
        origin: Some(Origin {
            member: w.owner.clone(),
            words: words.into(),
            at: w.now,
            said_in: None,
            thread: None,
        }),
        kind: RuleKind::Standing {
            standing: Standing {
                gate: "outside".into(),
                limits: Limits {
                    min_gap: Some(7 * DAY),
                    at_most: None,
                    days: Vec::new(),
                    ends_at: None,
                },
                per_thing: false,
                never: Vec::new(),
                notice_after_use: true,
            },
        },
        private: false,
        answers: Vec::new(),
        replaces: Vec::new(),
    });
    // An agent cannot record a standing approval; a member does.
    assert!(matches!(
        w.refused(World::agent(&agent), add.clone()),
        Rejected::MembersOnly { .. }
    ));
    let approval: RuleId = made(&w.ok(w.member(), add));
    let rule = w.store.find::<Rule>(approval.as_str()).unwrap().unwrap();
    assert_eq!(rule.state, RuleState::Active);
    assert_eq!(rule.origin.words, words);

    let use_it = |reason: Option<&str>| {
        Command::RuleUsed(RuleUsed {
            rule: approval.clone(),
            thread: Some(agent.clone()),
            item: None,
            thing: None,
            reason: reason.map(str::to_owned),
        })
    };

    // Tuesday: the first use. The judge lets the action go ahead on the
    // approval and the hub logs it; a thread cannot log a use itself.
    assert!(matches!(
        w.refused(World::agent(&agent), use_it(None)),
        Rejected::HubOnly { .. }
    ));
    w.ok(Actor::Hub, use_it(None));

    // Thursday: inside the week. Without a reason it is refused.
    w.pass(2 * DAY);
    let refused = w.refused(Actor::Hub, use_it(None));
    assert!(refused.to_string().contains("minimum gap"), "{refused}");
    assert_eq!(w.store.rule_uses(&approval).unwrap().len(), 1);

    // With a written reason it goes through, and the log says so.
    w.ok(
        Actor::Hub,
        use_it(Some(
            "The client asked for an extra update before their board meets.",
        )),
    );
    let log = w.store.rule_uses(&approval).unwrap();
    assert_eq!(log.len(), 2);
    assert!(!log[0].inside_gap);
    assert!(log[1].inside_gap);
    assert!(log[1].reason.as_ref().unwrap().contains("board meets"));
    assert_eq!(log[1].at - log[0].at, 2 * DAY);
    // Each use posted a notice, because the approval asks for one.
    assert_eq!(w.store.all::<Notice>().unwrap().len(), 2);

    // The member marks the second use as wrong. The idle project thread
    // (no turn of the member's) asks him first (TP-3), and marks nothing
    // until he says yes. `rule.mark` is not always asked: on the member's
    // own turn a thread of this project would apply it to its project's
    // rule.
    let mark = Command::RuleMark(RuleMark {
        rule: approval.clone(),
        seq: 2,
        wrong: true,
    });
    assert!(matches!(
        w.ok(World::agent(&agent), mark.clone()).output,
        Output::Raised { .. }
    ));
    assert!(!w.store.rule_uses(&approval).unwrap()[1].wrong, "marked before the member's yes");
    w.ok(w.member(), mark);
    let log = w.store.rule_uses(&approval).unwrap();
    assert!(!log[0].wrong);
    assert!(log[1].wrong);

    // The member removes it in one step. An agent cannot.
    let remove = Command::RuleRemove(OnRule {
        rule: approval.clone(),
    });
    // A thread's is asked of the member first.
    assert!(matches!(
        w.ok(World::agent(&agent), remove.clone()).output,
        Output::Raised { .. }
    ));
    w.ok(w.member(), remove);
    w.pass(30 * DAY);
    assert!(matches!(
        w.refused(Actor::Hub, use_it(None)),
        Rejected::Conflict { .. }
    ));
    assert_eq!(w.store.rule_uses(&approval).unwrap().len(), 2);
}

/// A project is paused with two things kept.
///
/// A member pauses a project but keeps two things going: one whole outcome
/// ("Venue booked") and one single item elsewhere ("Pay the caterer's
/// deposit"). While it is paused nothing else starts: other items cannot
/// be claimed, other threads wait in the queue though there is room, and
/// wakes that come due are held. The two kept things carry on. On resume
/// the held wake fires and the waiting thread starts.
#[test]
fn a_project_is_paused_with_two_things_kept() {
    let mut w = World::new();
    let event = w.project("Annual conference");
    let venue = w.outcome(&event, "Venue booked");
    let catering = w.outcome(&event, "Catering arranged");
    let room = w.place("The office machine", 4);
    w.ok(
        w.member(),
        Command::ProjectSetPlaces(ProjectSetPlaces {
            project: event.clone(),
            threads: Some(vec![PlaceSwitch {
                place: room.clone(),
                on: true,
            }]),
            jobs: None,
            job_box: None,
        }),
    );

    let venue_thread = {
        let mut thread = new_thread(Some(&event), "Venue");
        thread.outcomes = vec![venue.clone()];
        thread.role = Some(w.project_role(&event, ProjectRole::Workhorse));
        let hive = w.hive(&event);
        made::<ThreadId>(&w.ok(World::agent(&hive), Command::ThreadCreate(thread)))
    };
    let menu_thread = w.thread(Some(&event), "Menus");
    let deposit_thread = w.thread(Some(&event), "Payments");

    let (contract, _) = w.file(w.member(), item_under(&venue, "Sign the venue contract"));
    let (menus, _) = w.file(w.member(), item_under(&catering, "Choose the menus"));
    let (deposit, _) = w.file(
        w.member(),
        item_under(&catering, "Pay the caterer's deposit"),
    );

    // Each item is to be looked at again in an hour.
    for item in [&menus, &deposit] {
        w.ok(
            w.member(),
            Command::WakeSet(WakeSet {
                id: None,
                target: WakeTarget::Item { item: item.clone() },
                due_at: Some(w.now + HOUR),
                event: None,
            }),
        );
    }

    w.ok(
        w.member(),
        Command::ProjectPause(ProjectPause {
            project: event.clone(),
            reason: "The budget is under review.".into(),
            keep: Keep {
                outcomes: vec![venue.clone()],
                items: vec![deposit.clone()],
                routines: Vec::new(),
            },
        }),
    );

    // What is not kept does not start.
    let held = w.claim(&menu_thread, &menus, 10 * MINUTE).unwrap_err();
    assert!(matches!(held, Rejected::ProjectHeld { .. }), "{held:?}");
    let wanted = |thread: &ThreadId| {
        Command::HubTurnWanted(TurnWanted {
            thread: thread.clone(),
            person_waiting: false,
            move_up_only_if_queued: false,
        })
    };
    let queued = w.hub(wanted(&menu_thread)).unwrap();
    assert!(
        matches!(queued.output, Output::Queued { .. }),
        "{:?}",
        queued.output
    );
    assert_eq!(
        w.store
            .find::<Thread>(menu_thread.as_str())
            .unwrap()
            .unwrap()
            .state,
        ThreadState::Queued
    );

    // The two kept things carry on: the item under the kept outcome and
    // the kept item can be claimed, and the thread working the kept outcome
    // gets its turn.
    w.claim(&venue_thread, &contract, 10 * MINUTE).unwrap();
    w.claim(&deposit_thread, &deposit, 10 * MINUTE).unwrap();
    assert_eq!(
        w.hub(wanted(&venue_thread)).unwrap().output,
        Output::Started
    );
    // The thread that holds the kept item is kept by it.
    assert_eq!(
        w.hub(wanted(&deposit_thread)).unwrap().output,
        Output::Started
    );

    // An hour later both wakes are due. Only the kept item's fires.
    w.pass(HOUR + MINUTE);
    let fired = w.tick();
    let fired = events_of(&fired, EventKind::WakeFired);
    assert_eq!(fired.len(), 1);
    assert_eq!(fired[0].detail["item"], deposit.to_string());

    // On resume the held wake fires and the waiting thread starts.
    let resumed = w.ok(
        w.member(),
        Command::ProjectResume(OnProject {
            project: event.clone(),
        }),
    );
    let fired = events_of(&resumed.events, EventKind::WakeFired);
    assert_eq!(fired.len(), 1);
    assert_eq!(fired[0].detail["item"], menus.to_string());
    assert_eq!(
        events_of(&resumed.events, EventKind::QueueAdmitted).len(),
        1
    );
    assert_eq!(
        w.store
            .find::<Thread>(menu_thread.as_str())
            .unwrap()
            .unwrap()
            .state,
        ThreadState::Running
    );
    assert!(w.store.queue_order().unwrap().is_empty());
    w.claim(&menu_thread, &menus, 10 * MINUTE).unwrap();
}

/// A new item goes to the end of its outcome.
///
/// Three tasks are filed under one outcome, and one under another in
/// between. Each is placed after the last one under its own outcome, so an
/// outcome lists its items in the order they were filed.
#[test]
fn a_new_item_goes_to_the_end_of_its_outcome() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let figures = w.outcome(&launch, "Figures collected");
    let sources = w.outcome(&launch, "Sources read");
    let member = w.member();
    let file = |w: &mut World, outcome: &OutcomeId, title: &str| {
        let (id, _) = w.file(member.clone(), item_under(outcome, title));
        w.item(&id).rank
    };
    let first = file(&mut w, &figures, "Count the replies");
    file(&mut w, &sources, "Read the survey");
    let second = file(&mut w, &figures, "Check the totals");
    let third = file(&mut w, &figures, "Write them up");
    assert!(
        first < second && second < third,
        "{first:?} {second:?} {third:?}"
    );
}

/// What a discussion still owes, under no outcome, is an item on the
/// discussion.
///
/// A thread in the launch project is asked for a short report. What it
/// still owes is filed on the thread itself: the item is in the project,
/// under no outcome, and is not among what waits there to be placed. A
/// thread outside any project owes its items the same way. Moved under an
/// outcome, an item is no longer the thread's.
#[test]
fn what_a_discussion_owes_is_an_item_on_the_discussion() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let fair = w.project("Autumn fair");
    let figures = w.outcome(&launch, "Figures collected");
    let talk = w.thread(Some(&launch), "A short report");
    let loose = w.thread(None, "A question");
    let on = |thread: &ThreadId, title: &str| {
        let mut file = item_under(&figures, title);
        file.outcome = None;
        file.thread = Some(thread.clone());
        file
    };

    let (owed, _) = w.file(World::agent(&talk), on(&talk, "Write the report"));
    let item = w.item(&owed);
    assert_eq!(item.thread, Some(talk.clone()));
    assert_eq!(item.project, Some(launch.clone()));
    assert_eq!(item.outcome, None);
    // The next is placed after it, among the thread's own.
    let (next, _) = w.file(World::agent(&talk), on(&talk, "Check its figures"));
    assert!(w.item(&owed).rank < w.item(&next).rank);
    // An item with neither an outcome nor a thread is unfiled in the
    // project. That is another list, with its own order.
    let mut unfiled = item_under(&figures, "Something for later");
    unfiled.outcome = None;
    unfiled.project = Some(launch.clone());
    let (unfiled, _) = w.file(w.member(), unfiled);
    assert_eq!(w.item(&unfiled).thread, None);
    assert_eq!(w.item(&unfiled).rank, w.item(&owed).rank);
    // A thread outside any project owes its items the same way.
    let (alone, _) = w.file(World::agent(&loose), on(&loose, "Look it up"));
    assert_eq!(w.item(&alone).thread, Some(loose.clone()));
    assert_eq!(w.item(&alone).project, None);
    // The thread and the project that are named must agree.
    let mut elsewhere = on(&talk, "Write the report again");
    elsewhere.project = Some(fair.clone());
    assert!(matches!(
        w.refused(w.member(), Command::ItemFile(elsewhere)),
        Rejected::Invalid { .. }
    ));
    // Moved under an outcome, it is no longer the thread's.
    w.ok(
        w.member(),
        Command::ItemMove(ItemMove {
            item: owed.clone(),
            outcome: Some(figures.clone()),
            project: None,
            rank: None,
        }),
    );
    assert_eq!(w.item(&owed).thread, None);
    assert_eq!(w.item(&owed).outcome, Some(figures.clone()));
}

/// A thread working on the release notes cannot go on: the tool that lists
/// the changes will not start. It says the item is stuck, in its own words,
/// and that is what a screen shows as the cause. A thread that does not
/// hold the item cannot say so; the project's Hive can, of any item in its
/// project. The reason goes as soon as the item moves again. An item that
/// came back many times is not stuck for that: there is no limit on rounds.
#[test]
fn an_item_is_stuck_when_its_holder_says_so_and_why() {
    let mut w = World::new();
    let release = w.project("Version 4 release");
    let notes = w.outcome(&release, "Release notes");
    let writer = w.thread(Some(&release), "The notes");
    let other = w.thread(Some(&release), "The website");
    let hive = w.hive(&release);
    let mut for_agents = item_under(&notes, "List what changed");
    for_agents.holder = Some(Holder::Agent { role: None });
    let (item, _) = w.file(w.member(), for_agents);
    w.claim(&writer, &item, HOUR).unwrap();
    assert_eq!(w.status(&item), Some(Status::Moving));
    let stuck = |item: &ItemId, reason: &str| {
        Command::ItemStuck(ItemStuck {
            retention_sources: Default::default(),
            item: item.clone(),
            reason: reason.into(),
            epoch: None,
        })
    };
    let cause = |w: &World, item: &ItemId| {
        w.store
            .item_status(item, w.now)
            .unwrap()
            .and_then(|s| s.stuck_for)
    };

    // Said with no reason, it is refused: the reason is the point.
    assert!(matches!(
        w.refused(World::agent(&writer), stuck(&item, "  ")),
        Rejected::Invalid { .. }
    ));
    // A thread that does not hold it cannot say so.
    assert!(matches!(
        w.refused(World::agent(&other), stuck(&item, "It looks stuck to me")),
        Rejected::NotAllowed { .. }
    ));
    w.ok(
        World::agent(&writer),
        stuck(&item, "The tool that lists the changes will not start"),
    );
    assert_eq!(w.status(&item), Some(Status::Stuck));
    assert_eq!(cause(&w, &item), Some(StuckFor::Said));
    let said = w.item(&item).stuck.expect("the reason is on the item");
    assert_eq!(
        said.reason,
        "The tool that lists the changes will not start"
    );
    assert_eq!(said.by, World::agent(&writer));
    assert_eq!(w.store.outcome_counts(&notes, w.now).unwrap().stuck, 1);
    // Renewing the claim is not moving: the reason stays.
    w.renew(&writer, &item, HOUR).unwrap();
    assert_eq!(cause(&w, &item), Some(StuckFor::Said));

    // The writer gives it up. The item moved, so the reason goes, and it is
    // stuck now only because nobody has it.
    w.ok(
        World::agent(&writer),
        Command::ItemRelease(ItemRelease {
            item: item.clone(),
            note: None,
        }),
    );
    assert_eq!(w.item(&item).stuck, None);
    assert_eq!(cause(&w, &item), Some(StuckFor::Unclaimed));

    // Hive may say so of any item in its project, and the member of any.
    w.ok(
        World::agent(&hive),
        stuck(&item, "Waiting on a decision about scope"),
    );
    assert_eq!(cause(&w, &item), Some(StuckFor::Said));
    w.claim(&other, &item, HOUR).unwrap();
    assert_eq!(w.item(&item).stuck, None);
    assert_eq!(w.status(&item), Some(Status::Moving));
    w.ok(w.member(), stuck(&item, "The printer is out of paper"));
    assert_eq!(cause(&w, &item), Some(StuckFor::Said));

    // A closed item is not stuck, and cannot be said to be.
    w.close(&item, "Listed");
    assert!(matches!(
        w.refused(World::agent(&hive), stuck(&item, "Too late")),
        Rejected::Conflict { .. }
    ));

    // Back five times, it is a fifth round and nothing more.
    let mut by_hand = item_under(&notes, "Proofread the notes");
    by_hand.holder = Some(Holder::Member {
        member: w.owner.clone(),
    });
    let (proofread, _) = w.file(w.member(), by_hand);
    for _ in 0..5 {
        w.close(&proofread, "Read");
        w.ok(
            w.member(),
            Command::ItemReopen(ItemNote {
                retention_sources: Default::default(),
                item: proofread.clone(),
                note: "Another change came in".into(),
            }),
        );
    }
    assert_eq!(w.item(&proofread).round, 5);
    assert_eq!(w.status(&proofread), Some(Status::You));
}
