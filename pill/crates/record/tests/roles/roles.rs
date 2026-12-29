//! What a role may do, each field told as a short story.
//!
//! A role's fields are enforced by the hub, not left to the agent: a thread
//! claims only what its role picks up, is placed only where its role may
//! be, and raises a draft only if its role drafts outward. A project hands
//! a gate to a role only if the role may decide it. What a role may do is a
//! member's alone to set.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

fn part(kind: PartKind) -> NewPart {
    serde_json::from_value(kind.example()).expect("an example is a part")
}

fn ask_with(title: &str, parts: Vec<NewPart>) -> AskRaise {
    AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: None,
        to: None,
        title: title.into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts,
        together: false,
        brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    }
}

fn update(role: &RoleId) -> RoleUpdate {
    RoleUpdate {
        stuck_if_silent: None,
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
        at_once: None,
        compact: None,
        text: None,
        clear: Vec::new(),
        auto_dispatch: None,
        reads_only: None,
        target: None,
        context_window: None,
        auto_compact_cold_over: None,
        auto_rotate_over: None,
        prompt_cache_ttl: None,
        speed: None,
        source: None,
    }
}

/// The role a refusal names, and that it is the role's refusal.
fn role_may_not(refused: &Rejected) -> Option<RoleId> {
    match refused {
        Rejected::RoleMayNot { role, .. } => role.clone(),
        other => panic!("refused for another reason: {other:?}"),
    }
}

/// A thread claims only what its role picks up.
///
/// The research role works in one outcome, collecting the figures. The
/// checking role takes only items that close on a check. The publishing
/// role does not say, so anything will do, and so it is for a thread with
/// no role. An item filed for the publishing role is that role's alone.
/// Gates do not decide who may claim an item: they decide what stops for a
/// decision. A member cannot hand an item to a thread whose role does not
/// pick it up either: the role is what a member changes. When a member
/// narrows a role, a claim its thread holds runs to its lease and is not
/// renewed.
#[test]
fn a_thread_claims_only_what_its_role_picks_up() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let figures = w.outcome(&launch, "Figures collected");
    let quarter = w.part(&launch, Some(&figures), "Last quarter");
    let published = w.outcome(&launch, "Announcement published");
    let research = w.role("research", |role| {
        role.picks_up.outcomes = vec![figures.clone()]
    });
    let checking = w.role("checking", |role| {
        role.picks_up.closes_on = vec![ClosesOnKind::Check]
    });
    let publishing = w.role("publishing", |_| {});
    let researcher = w.thread_in(&launch, &research, "The figures");
    let checker = w.thread_in(&launch, &checking, "The links");
    let publisher = w.thread_in(&launch, &publishing, "The announcement");
    let plain = w.thread(Some(&launch), "A workhorse");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);

    // The research role works in the figures outcome, and in its parts.
    let (sales, _) = w.file(
        w.member(),
        item_under(&figures, "Collect the sales figures"),
    );
    let (returns, _) = w.file(w.member(), item_under(&quarter, "Collect the returns"));
    w.claim(&researcher, &sales, 10 * MINUTE).unwrap();
    w.claim(&researcher, &returns, 10 * MINUTE).unwrap();
    // It works nowhere else.
    let (proofread, _) = w.file(
        w.member(),
        item_under(&published, "Proofread the announcement"),
    );
    let refused = w.claim(&researcher, &proofread, 10 * MINUTE).unwrap_err();
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    assert!(refused.to_string().contains("outcome"), "{refused}");

    // The checking role takes what closes on a check, and nothing else.
    let mut links = item_under(&published, "Check the links");
    links.closes_on = ClosesOn::Check {
        name: "links".into(),
        version: None,
    };
    let (links, _) = w.file(w.member(), links);
    w.claim(&checker, &links, 10 * MINUTE).unwrap();
    let refused = w.claim(&checker, &proofread, 10 * MINUTE).unwrap_err();
    assert_eq!(role_may_not(&refused), Some(checking.clone()));
    assert!(refused.to_string().contains("`manual`"), "{refused}");

    // A role that does not say picks up anything, as the workhorse's does
    // until the member says otherwise.
    w.claim(&publisher, &proofread, 10 * MINUTE).unwrap();
    let (tidy, _) = w.file(w.member(), item_under(&published, "Tidy the folder"));
    w.claim(&plain, &tidy, 10 * MINUTE).unwrap();

    // An item filed for a role is that role's alone. It takes an action
    // that goes outside, and that does not decide who may claim it.
    let mut publish = item_under(&published, "Publish the announcement");
    publish.holder = Some(Holder::Agent {
        role: Some(publishing.clone()),
    });
    publish.gate = vec!["outside".into()];
    // Placed by hand: once approved, the hub starts no worker of its own.
    publish.auto_dispatch = Some(false);
    let (publish, _) = w.file(w.member(), publish);
    // No thread has it yet: it needs someone.
    assert_eq!(w.status(&publish), Some(Status::Stuck));
    let refused = w.claim(&researcher, &publish, 10 * MINUTE).unwrap_err();
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    assert!(refused.to_string().contains("`publishing`"), "{refused}");
    // Nor is it for the workhorse, whose role names nothing.
    let refused = w.claim(&plain, &publish, 10 * MINUTE).unwrap_err();
    assert_eq!(role_may_not(&refused), Some(workhorse.clone()));
    // A member cannot hand it to that thread either.
    let refused = w.refused(
        w.member(),
        Command::ItemClaim(ItemClaim {
            item: publish.clone(),
            thread: Some(researcher.clone()),
            lease: 10 * MINUTE,
        }),
    );
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    // Filing and claiming in one step is a claim like any other.
    let mut mailing = item_under(&published, "Send the mailing");
    mailing.claim = Some(NewClaim {
        thread: Some(researcher.clone()),
        lease: 10 * MINUTE,
    });
    let refused = w.refused(World::agent(&researcher), Command::ItemFile(mailing));
    assert_eq!(role_may_not(&refused), Some(research.clone()));

    // A thread of the role is told its ask goes first while it is gated.
    let refused = w.claim(&publisher, &publish, 10 * MINUTE).unwrap_err();
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    assert!(refused.to_string().contains("the item takes a gated action: its ask goes first"), "{refused}");
    assert!(w.item(&publish).claim.is_none());
    // Once the member approves the gated action, it takes it. The item
    // stays the role's; the thread is in its claim.
    let ask: AskId = made(&w.ok(
        World::agent(&publisher),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: Some(publish.clone()),
            thread: None,
            to: None,
            title: "Publish the announcement?".into(),
            attachments: Vec::new(),
            blocking: false,
            gate: Some("outside".into()),
            gates: Vec::new(),
            parts: vec![NewPart {
                id: Some("p1".into()),
                spec: PartSpec::Approve {
                    action: "outside".into(),
                    does: "Posts the announcement".into(),
                    place: "The website".into(),
                    undo: "Take the post down".into(),
                },
                required: true,
                recommended: None,
                on: None,
                blocks: Vec::new(),
                when: None,
            }],
            together: false,
            brief: Brief {
                context: "The announcement goes out once approved: a test fixture.".into(),
                ..Default::default()
            },
            blocks: Vec::new(),
        }),
    ));
    w.ok(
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
    assert!(w.item(&publish).gate.is_empty(), "the premise: approved");
    w.claim(&publisher, &publish, 10 * MINUTE).unwrap();
    let for_publishing = Holder::Agent {
        role: Some(publishing.clone()),
    };
    assert_eq!(w.item(&publish).holder, for_publishing);
    assert_eq!(
        w.item(&publish).claim.map(|claim| claim.thread),
        Some(publisher.clone())
    );
    assert_eq!(w.status(&publish), Some(Status::Moving));
    // Let go, it is the role's again, for another of its threads.
    w.ok(
        World::agent(&publisher),
        Command::ItemRelease(ItemRelease {
            item: publish.clone(),
            note: None,
        }),
    );
    assert_eq!(w.item(&publish).holder, for_publishing);
    let second = w.thread_in(&launch, &publishing, "The second announcement");
    w.claim(&second, &publish, 10 * MINUTE).unwrap();
    // A member hands an item to a role with `hold`. The thread that had it
    // has it no longer.
    w.ok(
        w.member(),
        Command::ItemHold(ItemHold {
            retention_sources: Default::default(),
            clear_target: false,
            target: None,
            item: tidy.clone(),
            holder: for_publishing.clone(),
            note: None,
            epoch: None,
            auto_dispatch: None,
            handoff: None,
            handoff_post: None,
        }),
    );
    assert_eq!(w.item(&tidy).claim, None);
    let refused = w.claim(&plain, &tidy, 10 * MINUTE).unwrap_err();
    assert_eq!(role_may_not(&refused), Some(workhorse.clone()));

    // A project's role works in its own project only, and names only its
    // own project's outcomes.
    let fair = w.project("Autumn fair");
    let stalls = w.outcome(&fair, "Stalls booked");
    let (booking, _) = w.file(w.member(), item_under(&stalls, "Book the stalls"));
    let desk_role = w.role("launch desk", |role| {
        role.scope = Scope::Project {
            project: launch.clone(),
        }
    });
    let desk = w.thread_in(&launch, &desk_role, "The desk");
    let refused = w.claim(&desk, &booking, 10 * MINUTE).unwrap_err();
    assert_eq!(role_may_not(&refused), Some(desk_role.clone()));
    let mut elsewhere = update(&desk_role);
    elsewhere.picks_up = Some(PicksUp {
        outcomes: vec![stalls.clone()],
        closes_on: Vec::new(),
    });
    assert!(matches!(
        w.refused(w.member(), Command::RoleUpdate(elsewhere)),
        Rejected::Invalid { .. }
    ));
    // Nor is another project's item held for it.
    let mut signs = item_under(&stalls, "Order the signs");
    signs.holder = Some(Holder::Agent {
        role: Some(desk_role.clone()),
    });
    assert!(matches!(
        w.refused(w.member(), Command::ItemFile(signs)),
        Rejected::Invalid { .. }
    ));

    // A role stays while items are held for it.
    let printing = w.role("printing", |_| {});
    let mut leaflets = item_under(&published, "Print the leaflets");
    leaflets.holder = Some(Holder::Agent {
        role: Some(printing.clone()),
    });
    let (leaflets, _) = w.file(w.member(), leaflets);
    let remove = Command::RoleRemove(OnRole {
        role: printing.clone(),
    });
    let refused = w.refused(w.member(), remove.clone());
    assert!(
        refused.to_string().contains("held for this role"),
        "{refused}"
    );
    w.ok(
        w.member(),
        Command::ItemHold(ItemHold {
            retention_sources: Default::default(),
            clear_target: false,
            target: None,
            item: leaflets,
            holder: Holder::None,
            note: None,
            epoch: None,
            auto_dispatch: None,
            handoff: None,
            handoff_post: None,
        }),
    );
    w.ok(w.member(), remove);

    // An agent cannot widen a role, its own or another: it is asked of
    // the member, and his no leaves it as it was.
    let mut widen = update(&research);
    widen.clear = vec![RoleField::PicksUp];
    w.role_change_asked(&researcher, widen);

    // A member narrows the research role to one part of its outcome. What
    // is still within it is renewed. The other claim is not, and runs out
    // with its lease.
    let mut narrow = update(&research);
    narrow.picks_up = Some(PicksUp {
        outcomes: vec![quarter.clone()],
        closes_on: Vec::new(),
    });
    w.ok(w.member(), Command::RoleUpdate(narrow));
    w.pass(5 * MINUTE);
    w.renew(&researcher, &returns, 10 * MINUTE).unwrap();
    let refused = w.renew(&researcher, &sales, 10 * MINUTE).unwrap_err();
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    assert_eq!(
        w.item(&sales).claim.map(|claim| claim.thread),
        Some(researcher.clone())
    );
    w.pass(6 * MINUTE);
    let events = w.tick();
    let lapsed = events_of(&events, EventKind::ItemLeaseLapsed);
    assert!(lapsed.iter().any(|e| e.row.id == sales.to_string()));
    assert!(!lapsed.iter().any(|e| e.row.id == returns.to_string()));
    assert_eq!(w.item(&sales).claim, None);
}

/// A thread raises a draft only if its role drafts outward.
///
/// A research thread wants to write to a supplier. Its role does not write
/// text that goes outside, so the ask is refused and nothing reaches a
/// member. Naming a press thread as the asker does not help: one it does
/// not answer for is never its to name, and for one it started (which it
/// may name) it is still the caller's role that counts. The press thread
/// may, and a member, who is held by no role, may raise a draft for any
/// thread.
#[test]
fn a_thread_raises_a_draft_only_if_its_role_drafts_outward() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let research = w.role("research", |_| {});
    let press = w.role("press", |role| role.drafts_outward = true);
    let researcher = w.thread_in(&launch, &research, "The figures");
    let writer = w.thread_in(&launch, &press, "The announcement");
    let plain = w.thread(Some(&launch), "A workhorse");
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    let owner = w.owner.clone();

    let draft = || ask_with("Send this to the supplier?", vec![part(PartKind::Draft)]);

    // The research role does not write text that goes outside.
    let refused = w.refused(World::agent(&researcher), Command::AskRaise(draft()));
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    // A draft among other parts is a draft.
    let mixed = ask_with(
        "Two things",
        vec![part(PartKind::Text), part(PartKind::Draft)],
    );
    w.refused(World::agent(&researcher), Command::AskRaise(mixed));
    // Nor does the workhorse, until the member says it may.
    let refused = w.refused(World::agent(&plain), Command::AskRaise(draft()));
    assert_eq!(role_may_not(&refused), Some(workhorse.clone()));
    // Naming a thread whose role may is no way round: a thread never
    // raises an ask for a thread it does not answer for.
    let mut as_other = draft();
    as_other.thread = Some(writer.clone());
    let refused = w.refused(World::agent(&researcher), Command::AskRaise(as_other));
    assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("for itself")), "{refused:?}");
    // Nor naming a press thread it started, which it may name: the
    // caller's role still counts.
    // (Started in a role that drafts nothing yet, as the research thread
    // may start no role that does more than its own; the member then lets
    // it draft.)
    let desk = w.role("press desk", |role| role.scope = Scope::Project { project: launch.clone() });
    let mut started = new_thread(Some(&launch), "The press release");
    started.role = Some(desk.clone());
    let child: ThreadId = made(&w.ok(World::agent(&researcher), Command::ThreadCreate(started)));
    w.ok(
        w.member(),
        Command::RoleUpdate(RoleUpdate {
            role: desk.clone(),
            name: None,
            model: None,
            harness: None,
            effort: None,
            fallbacks: None,
            picks_up: None,
            may_decide: None,
            may_use: None,
            drafts_outward: Some(true),
            reads_only: None,
            asks_first: None,
            auto_dispatch: None,
            at_once: None,
            compact: None,
            text: None,
            stuck_if_silent: None,
            clear: Vec::new(),
            target: None,
            context_window: None,
            auto_compact_cold_over: None,
            auto_rotate_over: None,
            prompt_cache_ttl: None,
            speed: None,
            source: None,
        }),
    );
    let mut as_child = draft();
    as_child.thread = Some(child.clone());
    let refused = w.refused(World::agent(&researcher), Command::AskRaise(as_child));
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    assert!(w.store.needs(&owner).unwrap().is_empty());

    // Anything else the research thread may still ask.
    w.ok(
        World::agent(&researcher),
        Command::AskRaise(ask_with("Which supplier?", vec![part(PartKind::Text)])),
    );
    // The press role drafts outward.
    w.ok(World::agent(&writer), Command::AskRaise(draft()));
    // A member is held by no role.
    // To someone else, or it would join the press draft.
    let mut for_research = draft();
    for_research.thread = Some(researcher.clone());
    if let PartSpec::Draft { recipient, .. } = &mut for_research.parts[0].spec {
        *recipient = "The auditor".into();
    }
    w.ok(w.member(), Command::AskRaise(for_research));
    // The research thread's question is Hive's; the draft reaches the member
    // through Hive.
    assert_eq!(w.store.needs(&owner).unwrap().len(), 2);

    // An agent cannot give a role the right, by change or by a new role.
    let mut allow = update(&research);
    allow.drafts_outward = Some(true);
    w.role_change_asked(&researcher, allow);
    // How much a role's harness asks before it acts is a member's alone
    // too. Unless a member says otherwise it says nothing of its own, and
    // asks as the workspace does: nothing, every harness accepting all.
    let role_row = |w: &World| w.store.find::<Role>(research.as_str()).unwrap().unwrap();
    assert_eq!(role_row(&w).asks_first, None);
    assert_eq!(role_row(&w).effective_asks_first(AsksFirst::default()), AsksFirst::Nothing);
    let mut asks_less = update(&research);
    asks_less.asks_first = Some(AsksFirst::Nothing);
    w.role_change_asked(&researcher, asks_less.clone());
    assert_eq!(role_row(&w).asks_first, None);
    asks_less.asks_first = Some(AsksFirst::Everything);
    w.ok(w.member(), Command::RoleUpdate(asks_less));
    assert_eq!(role_row(&w).asks_first, Some(AsksFirst::Everything));
    // Emptied, it goes back to the workspace's; emptying it is a member's
    // alone, as setting it is.
    let mut inherit = update(&research);
    inherit.clear = vec![RoleField::AsksFirst];
    w.role_change_asked(&researcher, inherit.clone());
    w.ok(w.member(), Command::RoleUpdate(inherit));
    assert_eq!(role_row(&w).asks_first, None);
    let mut both = update(&research);
    both.asks_first = Some(AsksFirst::Commands);
    both.clear = vec![RoleField::AsksFirst];
    w.refused(w.member(), Command::RoleUpdate(both));
    let mut back = update(&research);
    back.asks_first = Some(AsksFirst::Everything);
    w.ok(w.member(), Command::RoleUpdate(back));
    assert_eq!(role_row(&w).asks_first, Some(AsksFirst::Everything));
    let new_role = |drafts_outward: bool| {
        Command::RoleCreate(RoleCreate {
            stuck_if_silent: None,
            id: None,
            scope: Scope::Project { project: launch.clone() },
            name: "letters".into(),
            model: None,
            harness: None,
            effort: None,
            fallbacks: Vec::new(),
            picks_up: PicksUp::default(),
            may_decide: Vec::new(),
            may_use: MayUse::default(),
            drafts_outward,
            asks_first: None,
            at_once: None,
            compact: Compact::default(),
            text: String::new(),
            auto_dispatch: None,
            reads_only: false,
            target: None,
            context_window: None,
            auto_compact_cold_over: None,
            auto_rotate_over: None,
            prompt_cache_ttl: None,
            speed: None,
            source: None,
        })
    };
    assert!(matches!(
        w.refused(World::agent(&researcher), new_role(true)),
        Rejected::MembersOnly { .. }
    ));
    // A role that may do nothing more is still an agent's to make.
    w.ok(World::agent(&researcher), new_role(false));
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted {
        thread: thread.clone(),
        person_waiting: false,
        move_up_only_if_queued: false,
    })
}

fn thread(w: &World, id: &ThreadId) -> Thread {
    w.store.find(id.as_str()).unwrap().unwrap()
}

fn waits(thread: &ThreadId, waits_for: Capacity) -> Output {
    Output::Queued {
        who: Runner::Thread {
            thread: thread.clone(),
        },
        waits_for,
        turn: None,
    }
}

/// A thread is placed only where its role may be.
///
/// The contracts role may use the office machine and nothing else. Its
/// threads run there though the project offers the rented box first, wait
/// for it when it is full instead of going elsewhere, and cannot be put or
/// pinned anywhere else, even by a member. A role that names no places
/// goes where the project offers. When nothing the project offers is a
/// place the role may use, the thread waits, one notice says why, and it is
/// looked at again when the role or what the project offers changes. A
/// place a role names is not removed until the role lets go of it.
#[test]
fn a_thread_is_placed_only_where_its_role_may_be() {
    let mut w = World::new();
    let office = w.place("The office machine", 1);
    let rented = w.place("A rented box", 2);
    let matter = w.project("Supplier agreement");
    let offer = |places: &[&PlaceId]| {
        Command::ProjectSetPlaces(ProjectSetPlaces {
            project: matter.clone(),
            threads: Some(
                places
                    .iter()
                    .map(|place| PlaceSwitch {
                        place: (*place).clone(),
                        on: true,
                    })
                    .collect(),
            ),
            jobs: None,
            job_box: None,
        })
    };
    // The project offers the rented box first.
    w.ok(w.member(), offer(&[&rented, &office]));
    let contracts = w.role("contracts", |role| {
        role.may_use.places = vec![office.clone()]
    });
    let research = w.role("research", |_| {});
    let first = w.thread_in(&matter, &contracts, "Clause 9");
    let second = w.thread_in(&matter, &contracts, "Clause 12");
    let reader = w.thread_in(&matter, &research, "Background reading");

    // A role that names no places goes where the project offers first.
    w.hub(wants(&reader)).unwrap();
    assert_eq!(thread(&w, &reader).place, Some(rented.clone()));
    // The contracts role is kept to the office machine.
    let started = w.hub(wants(&first)).unwrap();
    assert_eq!(started.output, Output::Started);
    assert_eq!(thread(&w, &first).place, Some(office.clone()));
    // The office machine runs one at once. The second contracts thread
    // waits for it and does not go to the rented box.
    let waiting = w.hub(wants(&second)).unwrap();
    assert_eq!(
        turn_aside(waiting.output),
        waits(
            &second,
            Capacity::Place {
                place: office.clone()
            }
        )
    );

    // Nobody puts it elsewhere: not when it is made, not by a pin.
    let mut elsewhere = new_thread(Some(&matter), "Clause 14");
    elsewhere.role = Some(contracts.clone());
    elsewhere.place = Some(rented.clone());
    let hive = w.hive(&matter);
    let refused = w.refused(World::agent(&hive), Command::ThreadCreate(elsewhere));
    assert_eq!(role_may_not(&refused), Some(contracts.clone()));
    let pin = |thread: &ThreadId, place: &PlaceId| {
        Command::ThreadPinPlace(ThreadPinPlace {
            thread: thread.clone(),
            place: Some(place.clone()),
        })
    };
    let refused = w.refused(w.member(), pin(&second, &rented));
    assert_eq!(role_may_not(&refused), Some(contracts.clone()));
    assert!(refused.to_string().contains("A rented box"), "{refused}");
    w.ok(w.member(), pin(&second, &office));
    // A thread whose role names no places is pinned wherever a member likes.
    w.ok(w.member(), pin(&reader, &office));

    // The first turn ends, and the second thread takes the office machine.
    w.hub(Command::HubTurnEnded(OnThread {
        thread: first.clone(),
    }))
    .unwrap();
    assert_eq!(thread(&w, &second).state, ThreadState::Running);
    assert_eq!(thread(&w, &second).place, Some(office.clone()));

    // The project stops offering the office machine. A contracts thread
    // with no place yet has nowhere it may run, and waits for its role.
    w.ok(w.member(), offer(&[&rented]));
    let third = w.thread_in(&matter, &contracts, "Clause 14");
    let waiting = w.hub(wants(&third)).unwrap();
    assert_eq!(
        turn_aside(waiting.output),
        waits(
            &third,
            Capacity::Role {
                role: contracts.clone()
            }
        )
    );
    // One notice says why, however often the thread asks.
    w.hub(wants(&third)).unwrap();
    let notices = w.store.all::<Notice>().unwrap();
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].thread, Some(third.clone()));
    assert!(
        notices[0].text.contains("`contracts`"),
        "{}",
        notices[0].text
    );
    assert!(notices[0].text.contains("Clause 14"), "{}", notices[0].text);
    // The office machine falls free, and the project offers it again: the
    // thread is looked at again and starts there.
    w.hub(Command::HubTurnEnded(OnThread {
        thread: second.clone(),
    }))
    .unwrap();
    assert_eq!(thread(&w, &third).state, ThreadState::Queued);
    w.ok(w.member(), offer(&[&rented, &office]));
    assert_eq!(thread(&w, &third).state, ThreadState::Running);
    assert_eq!(thread(&w, &third).place, Some(office.clone()));

    // Offered the rented box alone again, the next contracts thread waits,
    // with a notice of its own.
    w.ok(w.member(), offer(&[&rented]));
    let fourth = w.thread_in(&matter, &contracts, "Clause 17");
    w.hub(wants(&fourth)).unwrap();
    assert_eq!(w.store.all::<Notice>().unwrap().len(), 2);
    // An agent cannot widen where its role runs.
    let mut widen = update(&contracts);
    widen.may_use = Some(MayUse {
        connections: Vec::new(),
        places: vec![office.clone(), rented.clone()],
    });
    w.role_change_asked(&fourth, widen.clone());
    // A member does, and the waiting thread starts on the rented box.
    w.ok(w.member(), Command::RoleUpdate(widen));
    assert_eq!(thread(&w, &fourth).state, ThreadState::Running);
    assert_eq!(thread(&w, &fourth).place, Some(rented.clone()));

    // A place a role names stays until the role lets go of it, and the
    // refusal names the role.
    let laptop = w.place("The old laptop", 1);
    let filing = w.role("filing", |role| role.may_use.places = vec![laptop.clone()]);
    let remove = Command::PlaceRemove(OnPlace {
        place: laptop.clone(),
    });
    let refused = w.refused(w.member(), remove.clone());
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    assert!(refused.to_string().contains("`filing`"), "{refused}");
    let mut let_go = update(&filing);
    let_go.clear = vec![RoleField::MayUse];
    w.ok(w.member(), Command::RoleUpdate(let_go));
    w.ok(w.member(), remove);

    // A role names only places that exist.
    let mut nowhere = update(&contracts);
    nowhere.may_use = Some(MayUse {
        connections: Vec::new(),
        places: vec![IdGen::new().id(START)],
    });
    assert!(matches!(
        w.refused(w.member(), Command::RoleUpdate(nowhere)),
        Rejected::NotFound { .. }
    ));
}

/// A project hands a gate to a role only if the role may decide it.
///
/// In a legal matter the member wants the legal role, not a member, to
/// decide what goes outside. The legal role may decide that, so the gate
/// is handed over. It may not decide what spends, the research role may
/// decide nothing, and another project's role decides nothing here. While
/// the project relies on the role, the right is not taken away and the
/// role is not removed.
#[test]
fn a_project_hands_a_gate_to_a_role_only_if_the_role_may_decide_it() {
    let mut w = World::new();
    let matter = w.project("Supplier agreement");
    let launch = w.project("Spring launch");
    let legal = w.role("legal", |role| role.may_decide = vec!["outside".into()]);
    let research = w.role("research", |_| {});
    let of_the_launch = w.role("launch checks", |role| {
        role.scope = Scope::Project {
            project: launch.clone(),
        };
        role.may_decide = vec!["outside".into()];
    });
    let agent = w.thread_in(&matter, &research, "Background reading");

    let gates = |gate: &str, role: Option<&RoleId>| {
        let mut gates = default_gates();
        for one in &mut gates {
            if let (true, Some(role)) = (one.name == gate, role) {
                one.decides = Decides::Role { role: role.clone() };
            }
        }
        Command::ProjectSetGates(ProjectSetGates {
            project: matter.clone(),
            gates,
        })
    };

    // The research role may decide nothing alone.
    let refused = w.refused(w.member(), gates("outside", Some(&research)));
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    // The legal role may decide what goes outside, and not what spends.
    let refused = w.refused(w.member(), gates("spends", Some(&legal)));
    assert_eq!(role_may_not(&refused), Some(legal.clone()));
    assert!(refused.to_string().contains("`spends`"), "{refused}");
    // Another project's role decides nothing here.
    assert!(matches!(
        w.refused(w.member(), gates("outside", Some(&of_the_launch))),
        Rejected::Invalid { .. }
    ));
    w.ok(w.member(), gates("outside", Some(&legal)));
    let project: Project = w.store.find(matter.as_str()).unwrap().unwrap();
    let outside = project
        .settings
        .gates
        .iter()
        .find(|gate| gate.name == "outside")
        .unwrap();
    assert_eq!(
        outside.decides,
        Decides::Role {
            role: legal.clone()
        }
    );

    // While the project relies on it, the right stays and so does the role.
    let mut narrow = update(&legal);
    narrow.clear = vec![RoleField::MayDecide];
    let refused = w.refused(w.member(), Command::RoleUpdate(narrow.clone()));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    let remove = Command::RoleRemove(OnRole {
        role: legal.clone(),
    });
    let refused = w.refused(w.member(), remove.clone());
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    // An agent cannot give a role the right.
    let mut widen = update(&research);
    widen.may_decide = Some(vec!["outside".into()]);
    w.role_change_asked(&agent, widen);

    // The project takes the gate back. Then the role can be narrowed, and
    // removed.
    w.ok(w.member(), gates("outside", None));
    w.ok(w.member(), Command::RoleUpdate(narrow));
    w.ok(w.member(), remove);
}

/// A thread starts another thread only in its own role or in a role that
/// may do no more than its own.
///
/// A research thread wants help. It may start another research thread, or
/// one in a role that works in a part of what it works in. It may not start
/// one in the press role, which drafts outward, nor one in the legal role,
/// which may decide a gate: that would be a way round its own role. Nor may
/// it make itself Hive, or start a thread in another project. The project's
/// Hive starts its project's threads in any role; the member picks no role,
/// and a thread he starts in a project is a discussion with its Hive.
#[test]
fn a_thread_starts_another_only_in_a_role_that_may_do_no_more() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let fair = w.project("Autumn fair");
    let figures = w.outcome(&launch, "Figures collected");
    let sources = w.outcome(&launch, "Sources read");
    let office = w.place("The office machine", 1);
    let research = w.role("research", |_| {});
    let counting = w.role("counting", |role| {
        role.picks_up.outcomes = vec![figures.clone()]
    });
    let reading = w.role("reading", |role| {
        role.picks_up.outcomes = vec![sources.clone()]
    });
    let press = w.role("press", |role| role.drafts_outward = true);
    let legal = w.role("legal", |role| role.may_decide = vec!["outside".into()]);
    let contracts = w.role("contracts", |role| {
        role.may_use.places = vec![office.clone()]
    });
    let careful = w.role("careful research", |role| {
        role.asks_first = Some(AsksFirst::Everything)
    });
    let researcher = w.thread_in(&launch, &research, "The figures");
    let checker = w.thread_in(&launch, &careful, "The figures, checked");
    let counter = w.thread_in(&launch, &counting, "The sums");
    let writer = w.thread_in(&launch, &press, "The announcement");
    let clerk = w.thread_in(&launch, &contracts, "Clause 9");

    let start = |project: &ProjectId, role: Option<&RoleId>| {
        let mut thread = new_thread(Some(project), "A helper");
        thread.role = role.cloned();
        Command::ThreadCreate(thread)
    };

    // Its own role, a role that does less, and no role named: its own.
    w.ok(World::agent(&researcher), start(&launch, Some(&research)));
    w.ok(World::agent(&researcher), start(&launch, Some(&counting)));
    w.ok(World::agent(&researcher), start(&launch, None));
    // A role that drafts outward, or decides a gate, does more.
    let refused = w.refused(World::agent(&researcher), start(&launch, Some(&press)));
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    assert!(refused.to_string().contains("drafts outward"), "{refused}");
    let refused = w.refused(World::agent(&researcher), start(&launch, Some(&legal)));
    assert!(refused.to_string().contains("decides more"), "{refused}");
    // A role that works in one outcome starts none that works anywhere.
    let refused = w.refused(World::agent(&counter), start(&launch, Some(&research)));
    assert_eq!(role_may_not(&refused), Some(counting.clone()));
    assert!(refused.to_string().contains("picks up more"), "{refused}");
    // Nor one that works in another outcome than its own.
    let refused = w.refused(World::agent(&counter), start(&launch, Some(&reading)));
    assert_eq!(role_may_not(&refused), Some(counting.clone()));
    assert!(refused.to_string().contains("picks up more"), "{refused}");
    // A role kept to one place starts none that runs anywhere.
    let refused = w.refused(World::agent(&clerk), start(&launch, Some(&research)));
    assert!(refused.to_string().contains("uses more"), "{refused}");
    // The press role does all the research role does, and may start it.
    w.ok(World::agent(&writer), start(&launch, Some(&research)));
    // A role whose harness asks before everything starts none that asks
    // before less: that would be a way round its own asking. The other way
    // is fine.
    let refused = w.refused(World::agent(&checker), start(&launch, Some(&research)));
    assert_eq!(role_may_not(&refused), Some(careful.clone()));
    assert!(
        refused.to_string().contains("asks first before less"),
        "{refused}"
    );
    w.ok(World::agent(&researcher), start(&launch, Some(&careful)));

    // Hive starts its project's threads in any role, though its own role
    // may do none of what theirs may.
    let hive = w.hive(&launch);
    w.ok(World::agent(&hive), start(&launch, Some(&press)));
    w.ok(World::agent(&hive), start(&launch, Some(&legal)));
    // It starts none in another project, and no thread does.
    let refused = w.refused(World::agent(&hive), start(&fair, Some(&press)));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    let refused = w.refused(World::agent(&researcher), start(&fair, None));
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    // A thread the member starts in the fair is a discussion with the
    // fair's Hive; so is every other he starts there.
    let talk: ThreadId = made(&w.ok(w.member(), start(&fair, None)));
    let talk_row = w.store.find::<Thread>(talk.as_str()).unwrap().unwrap();
    assert_eq!(
        talk_row.role,
        Some(w.project_role(&fair, ProjectRole::Hive))
    );
    let other: ThreadId = made(&w.ok(w.member(), start(&fair, None)));
    assert_eq!(
        w.store
            .find::<Thread>(other.as_str())
            .unwrap()
            .unwrap()
            .role,
        talk_row.role
    );
    w.ok(World::agent(&other), start(&fair, Some(&legal)));
    w.ok(World::agent(&talk), start(&fair, Some(&legal)));
}

fn helper(parent: &ThreadId) -> HelperWanted {
    HelperWanted {
        id: None,
        parent: parent.clone(),
        title: "A helper".into(),
        role: None,
        role_name: None,
        harness: None,
        model: None,
        item: None,
        no_queue: false,
        wait_mode: None,
        caller_in_vm: None,
        caller_node: None,
    }
}

/// A helper a harness starts is a thread like any other, so the hub
/// decides whether it may start.
///
/// A research thread's harness wants a helper. With no role named the
/// helper is in its parent's role, runs where its parent runs, and counts
/// toward the role's limit and the place's. A helper in a role that may do
/// more than its parent's is refused, and so is one there is no room for.
/// A refused helper leaves no row.
#[test]
fn a_helper_starts_only_if_the_hub_allows_it() {
    let mut w = World::new();
    let office = w.place("The office machine", 3);
    let launch = w.project("Spring launch");
    let figures = w.outcome(&launch, "Figures collected");
    let research = w.role("research", |role| role.at_once = Some(2));
    let press = w.role("press", |role| role.drafts_outward = true);
    let counting = w.role("counting", |_| {});
    let fair = w.project("Autumn fair");
    let stalls = w.role("stalls", |role| {
        role.scope = Scope::Project {
            project: fair.clone(),
        }
    });
    let mut researcher = new_thread(Some(&launch), "The figures");
    researcher.role = Some(research.clone());
    researcher.outcomes = vec![figures.clone()];
    let hive = w.hive(&launch);
    let researcher: ThreadId = made(&w.ok(World::agent(&hive), Command::ThreadCreate(researcher)));
    w.hub(wants(&researcher)).unwrap();
    let threads = |w: &World| w.store.all::<Thread>().unwrap().len();
    let ask = |w: &mut World, helper: HelperWanted| w.hub(Command::HubHelperWanted(helper));

    // Only the hub asks: the node holds the helper's first run meanwhile.
    assert!(matches!(
        w.refused(
            World::agent(&researcher),
            Command::HubHelperWanted(helper(&researcher))
        ),
        Rejected::HubOnly { .. }
    ));

    // With no role named, the helper is in its parent's role, under its
    // parent, where its parent runs, and its first run has started.
    let started = ask(&mut w, helper(&researcher)).unwrap();
    let first: ThreadId = made(&started);
    let row = thread(&w, &first);
    assert_eq!(row.role, Some(research.clone()));
    assert_eq!(
        row.parent,
        Some(ThreadParent {
            thread: researcher.clone(),
            parent_as: ParentAs::Helper,
        })
    );
    assert_eq!(row.project, Some(launch.clone()));
    assert_eq!(row.place, Some(office.clone()));
    assert_eq!(row.state, ThreadState::Running);
    assert_eq!(events_of(&started.events, EventKind::TurnStarted).len(), 1);

    // A thread that is not running has no harness to start a helper.
    let mut idle = new_thread(Some(&launch), "The sources");
    idle.role = Some(counting.clone());
    let idle: ThreadId = made(&w.ok(World::agent(&hive), Command::ThreadCreate(idle)));
    assert!(matches!(
        ask(&mut w, helper(&idle)).unwrap_err(),
        Rejected::Conflict { .. }
    ));

    // The role runs two at once: the parent and its helper. A second
    // helper has no room: it is written queued, with what it waits for,
    // and starts when there is room.
    let before = threads(&w);
    let queued = ask(&mut w, helper(&researcher)).unwrap();
    let second = match &queued.output {
        Output::Queued {
            who: Runner::Thread { thread },
            waits_for: Capacity::Role { role },
            ..
        } if *role == research => thread.clone(),
        other => panic!("{other:?}"),
    };
    let said = events_of(&queued.events, EventKind::ThreadHelperQueued);
    assert!(said[0].detail["why"]
        .as_str()
        .unwrap()
        .contains("`research`"));
    assert_eq!(threads(&w), before + 1);
    assert_eq!(thread(&w, &second).state, ThreadState::Queued);
    assert_eq!(
        thread(&w, &researcher).waits_on_helpers,
        vec![first.clone(), second.clone()]
    );
    // When the first helper's run ends, the second starts.
    let ended = w
        .hub(Command::HubTurnEnded(OnThread {
            thread: first.clone(),
        }))
        .unwrap();
    assert_eq!(
        events_of(&ended.events, EventKind::ThreadHelperEnded).len(),
        1
    );
    assert_eq!(thread(&w, &second).state, ThreadState::Running);
    assert_eq!(
        thread(&w, &researcher).waits_on_helpers,
        vec![second.clone()]
    );

    // A helper in a role that may do more than its parent's is refused,
    // by the name the tool gave it or by its id, and leaves no row.
    let before = threads(&w);
    let mut in_press = helper(&researcher);
    in_press.role_name = Some("press".into());
    let refused = ask(&mut w, in_press).unwrap_err();
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    assert!(refused.to_string().contains("drafts outward"), "{refused}");
    let mut in_press = helper(&researcher);
    in_press.role = Some(press.clone());
    assert_eq!(
        role_may_not(&ask(&mut w, in_press).unwrap_err()),
        Some(research.clone())
    );
    // A name no role has is refused too, and so is a role that belongs to
    // another project.
    let mut unknown = helper(&researcher);
    unknown.role_name = Some("nobody".into());
    assert!(matches!(
        ask(&mut w, unknown).unwrap_err(),
        Rejected::Invalid { .. }
    ));
    let mut elsewhere = helper(&researcher);
    elsewhere.role = Some(stalls.clone());
    assert!(matches!(
        ask(&mut w, elsewhere).unwrap_err(),
        Rejected::Invalid { .. }
    ));
    assert_eq!(threads(&w), before);

    // A role that does no more is allowed. What the tool started the
    // helper in is what its row says it runs on.
    let mut counted = helper(&researcher);
    counted.role_name = Some("counting".into());
    counted.harness = Some("the second harness".into());
    counted.model = Some("quick".into());
    let third: ThreadId = made(&ask(&mut w, counted).unwrap());
    let row = thread(&w, &third);
    assert_eq!(row.role, Some(counting.clone()));
    assert_eq!(row.model.as_deref(), Some("quick"));
    assert_eq!(row.harness.as_deref(), Some("the second harness"));
    assert!(!row.chosen);

    // The office machine runs three at once: the parent and two helpers.
    // One more has no room there.
    let mut fourth = helper(&researcher);
    fourth.role = Some(counting.clone());
    let queued = ask(&mut w, fourth.clone()).unwrap();
    let waiting = match &queued.output {
        Output::Queued {
            who,
            waits_for: Capacity::Place { place },
            ..
        } if *place == office => who.clone(),
        other => panic!("{other:?}"),
    };
    w.ok(w.member(), Command::QueueCancel(OnQueued { who: waiting }));

    // A paused project starts no helper, unless what the parent works on
    // is kept.
    w.hub(Command::HubTurnEnded(OnThread {
        thread: third.clone(),
    }))
    .unwrap();
    let pause = |keep: Vec<OutcomeId>| {
        Command::ProjectPause(ProjectPause {
            project: launch.clone(),
            reason: "The figures are being audited.".into(),
            keep: Keep {
                outcomes: keep,
                items: Vec::new(),
                routines: Vec::new(),
            },
        })
    };
    w.ok(w.member(), pause(Vec::new()));
    assert!(matches!(
        ask(&mut w, fourth.clone()).unwrap_err(),
        Rejected::ProjectHeld { .. }
    ));
    w.ok(
        w.member(),
        Command::ProjectResume(OnProject {
            project: launch.clone(),
        }),
    );
    w.ok(w.member(), pause(vec![figures.clone()]));
    let kept: ThreadId = made(&ask(&mut w, fourth).unwrap());
    assert_eq!(thread(&w, &kept).outcomes, vec![figures.clone()]);
    w.hub(Command::HubTurnEnded(OnThread {
        thread: kept.clone(),
    }))
    .unwrap();

    // A helper runs in the harness that started it, and its row says so.
    // Two harnesses run the careful model and the checking role names the
    // first. A helper the second harness starts in that role is on the
    // role's model, in the second harness.
    w.account("the main account");
    w.harness("the first harness");
    w.harness("the second harness");
    w.ok(
        w.member(),
        Command::ModelAdd(ModelAdd {
            name: "careful".into(),
            names: ModelNames {
                harnesses: vec![
                    HarnessName {
                        harness: "the first harness".into(),
                        name: "careful-large".into(),
                    },
                    HarnessName {
                        harness: "the second harness".into(),
                        name: "large".into(),
                    },
                ],
                providers: Vec::new(),
            },
            efforts: Vec::new(),
            accounts: vec!["the main account".into()],
        }),
    );
    let checking = w.role("checking", |role| {
        role.model = Some("careful".into());
        role.harness = Some("the first harness".into());
    });
    let mut checked = helper(&researcher);
    checked.role = Some(checking.clone());
    checked.harness = Some("the second harness".into());
    let checked: ThreadId = made(&ask(&mut w, checked).unwrap());
    let row = thread(&w, &checked);
    assert_eq!(row.model.as_deref(), Some("careful"));
    assert_eq!(row.harness.as_deref(), Some("the second harness"));
}

/// Each later task a harness gives a helper is asked for as the
/// first was. A first run with no room is queued, and so is a later task:
/// the helper is there already, so it is queued like any thread.
///
/// A research thread started a helper, whose first task is done. While
/// another research thread runs the role is full, so a second task for the
/// helper waits in the queue, and starts when there is room. Only the
/// thread that started a helper gives it a task, the helper keeps its role,
/// and the rule about roles is checked at every task.
#[test]
fn a_later_task_for_a_helper_waits_when_there_is_no_room() {
    let mut w = World::new();
    let _office = w.place("The office machine", 4);
    let launch = w.project("Spring launch");
    let research = w.role("research", |role| role.at_once = Some(2));
    let counting = w.role("counting", |_| {});
    let in_research = |w: &mut World, title: &str| w.thread_in(&launch, &research, title);
    let researcher = in_research(&mut w, "The figures");
    let other = in_research(&mut w, "The sources");
    w.hub(wants(&researcher)).unwrap();
    let ask = |w: &mut World, helper: HelperWanted| w.hub(Command::HubHelperWanted(helper));
    let ended = |w: &mut World, thread: &ThreadId| {
        w.hub(Command::HubTurnEnded(OnThread {
            thread: thread.clone(),
        }))
        .unwrap()
    };
    let threads = |w: &World| w.store.all::<Thread>().unwrap().len();

    // The helper's first task, and its end.
    let first: ThreadId = made(&ask(&mut w, helper(&researcher)).unwrap());
    ended(&mut w, &first);
    // The other research thread takes the role's second place.
    assert_eq!(w.hub(wants(&other)).unwrap().output, Output::Started);

    // A later task names the helper. Its role has no room, so it waits in
    // the queue: nothing is refused, and there is no second row.
    let before = threads(&w);
    let mut again = helper(&researcher);
    again.id = Some(first.clone());
    let queued = ask(&mut w, again.clone()).unwrap();
    assert_eq!(
        turn_aside(queued.output),
        waits(
            &first,
            Capacity::Role {
                role: research.clone()
            }
        )
    );
    assert_eq!(thread(&w, &first).state, ThreadState::Queued);
    assert_eq!(threads(&w), before);
    // When there is room the queue starts it, as it would any thread.
    let freed = ended(&mut w, &other);
    assert_eq!(events_of(&freed.events, EventKind::TurnStarted).len(), 1);
    assert_eq!(thread(&w, &first).state, ThreadState::Running);
    // Asked for again while it runs, nothing changes.
    assert!(matches!(
        ask(&mut w, again.clone()).unwrap().output,
        Output::Skipped { .. }
    ));
    ended(&mut w, &first);
    // With room, a later task starts at once.
    assert_eq!(ask(&mut w, again.clone()).unwrap().output, Output::Started);
    ended(&mut w, &first);

    // Only the thread that started a helper gives it a task.
    w.hub(wants(&other)).unwrap();
    let mut not_its_own = helper(&other);
    not_its_own.id = Some(first.clone());
    assert!(matches!(
        ask(&mut w, not_its_own).unwrap_err(),
        Rejected::Conflict { .. }
    ));
    ended(&mut w, &other);
    // A helper keeps the role it was started in.
    let mut in_another = again.clone();
    in_another.role = Some(counting.clone());
    assert!(matches!(
        ask(&mut w, in_another).unwrap_err(),
        Rejected::Invalid { .. }
    ));
    let mut in_its_own = again.clone();
    in_its_own.role_name = Some("research".into());
    assert_eq!(ask(&mut w, in_its_own).unwrap().output, Output::Started);
    ended(&mut w, &first);

    // The rule about roles is checked at every task. A helper in the
    // counting role was allowed. Once a member lets that role draft
    // outward it may do more than its parent's, and its next task is
    // refused.
    let mut counted = helper(&researcher);
    counted.role = Some(counting.clone());
    let second: ThreadId = made(&ask(&mut w, counted).unwrap());
    ended(&mut w, &second);
    let mut more = update(&counting);
    more.drafts_outward = Some(true);
    w.ok(w.member(), Command::RoleUpdate(more));
    let mut again = helper(&researcher);
    again.id = Some(second.clone());
    let refused = ask(&mut w, again).unwrap_err();
    assert_eq!(role_may_not(&refused), Some(research.clone()));
    assert_eq!(thread(&w, &second).state, ThreadState::Warm);
}

/// A full place queues its work, or sends it on to the next.
///
/// A project offers the rented box first and the office machine second.
/// The rented box runs one thread at once. While it is full the next
/// thread waits in the queue for it, because that is what the place says
/// to do when it is full. Once a member has it send work on, the thread
/// after that starts on the office machine.
#[test]
fn a_full_place_queues_its_work_or_sends_it_on() {
    let mut w = World::new();
    let rented = w.place("A rented box", 1);
    let office = w.place("The office machine", 2);
    let launch = w.project("Spring launch");
    w.ok(
        w.member(),
        Command::ProjectSetPlaces(ProjectSetPlaces {
            project: launch.clone(),
            threads: Some(
                [&rented, &office]
                    .iter()
                    .map(|place| PlaceSwitch {
                        place: (*place).clone(),
                        on: true,
                    })
                    .collect(),
            ),
            jobs: None,
            job_box: None,
        }),
    );
    let first = w.thread(Some(&launch), "The figures");
    let second = w.thread(Some(&launch), "The sources");
    let third = w.thread(Some(&launch), "The summary");
    w.hub(wants(&first)).unwrap();
    assert_eq!(thread(&w, &first).place, Some(rented.clone()));

    // The rented box is full and queues its work: the second thread waits
    // for it, though the office machine has room.
    let waiting = w.hub(wants(&second)).unwrap();
    assert_eq!(
        turn_aside(waiting.output),
        waits(
            &second,
            Capacity::Place {
                place: rented.clone()
            }
        )
    );
    assert_eq!(thread(&w, &second).state, ThreadState::Queued);

    // A member has the rented box send its work on. The third thread goes
    // to the office machine.
    w.ok(
        w.member(),
        Command::PlaceUpdate(PlaceUpdate { region: None, 
            kind: None,
            place: rented.clone(),
            name: None,
            keeps_idle: None,
            updates: None,
            clear_keeps_idle: false,
            at_once: None,
            when_full: Some(WhenFull::Next),
            state: None,
        }),
    );
    let started = w.hub(wants(&third)).unwrap();
    assert_eq!(started.output, Output::Started);
    assert_eq!(thread(&w, &third).place, Some(office.clone()));
}
