//! Work across projects. Projects are walls for settings and memory, not
//! for work: a thread asks a thread of another project, starts a Hive
//! discussion there, or makes its item wait on an item there, and each
//! shows in both projects with who did it and from where.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn discuss(project: &ProjectId, title: &str, first: &str, from: Option<&ThreadId>) -> Command {
    Command::DiscussionCreate(DiscussionCreate {
        project: project.clone(),
        title: title.into(),
        first_message: first.into(),
        from_thread: from.cloned(),
        mentions: Vec::new(),
    })
}

#[test]
fn a_thread_asks_a_thread_of_another_project_and_both_projects_see_it() {
    let mut w = World::new();
    let marketing = w.project("Marketing");
    let engineering = w.project("Engineering");
    let post = w.thread(Some(&marketing), "Write the launch post");
    let page = w.thread(Some(&engineering), "Build the launch page");

    let asked = w.ok(
        World::agent(&page),
        Command::ThreadAskPeer(ThreadAskPeer {
            thread: post.clone(),
            text: "Which headline did you pick?".into(),
            blocking: false,
            wait: None,
        }),
    );
    assert!(
        matches!(asked.output, Output::PeerAsked { .. }),
        "{:?}",
        asked.output
    );
    let event = events_of(&asked.events, EventKind::ThreadPeerAsked)[0];
    assert_eq!(event.detail["project"], serde_json::json!(marketing));
    assert_eq!(event.detail["from_project"], serde_json::json!(engineering));

    // A message says where it came from too; one within a project does not.
    let sent = w.ok(
        World::agent(&page),
        Command::ThreadSend(ThreadText {
            thread: post.clone(),
            text: "The page is ready for the post.".into(),
            mentions: Vec::new(),
            execution_target: None,
            draft: None,
        }),
    );
    let event = events_of(&sent.events, EventKind::ThreadMessageQueued)[0];
    assert_eq!(event.detail["from_project"], serde_json::json!(engineering));
    let other = w.thread(Some(&engineering), "Check the page");
    let within = w.ok(
        World::agent(&page),
        Command::ThreadSend(ThreadText {
            thread: other,
            text: "Have a look.".into(),
            mentions: Vec::new(),
            execution_target: None,
            draft: None,
        }),
    );
    let event = events_of(&within.events, EventKind::ThreadMessageQueued)[0];
    assert!(event.detail.get("from_project").is_none());

    // Hive of the other project is asked directly by a worker too
    // (HM-10); only its own project's threads ask it with an ask.
    let hive = w.hive(&marketing);
    let asked = w.ok(
        World::agent(&page),
        Command::ThreadAskPeer(ThreadAskPeer {
            thread: hive,
            text: "Who approves?".into(),
            blocking: false,
            wait: None,
        }),
    );
    assert!(matches!(asked.output, Output::PeerAsked { .. }), "{:?}", asked.output);
}

#[test]
fn a_thread_starts_a_hive_discussion_in_another_project_linked_back() {
    let mut w = World::new();
    let marketing = w.project("Marketing");
    let engineering = w.project("Engineering");
    let eng_hive = w.hive(&engineering);

    let started = w.ok(
        World::agent(&eng_hive),
        discuss(
            &marketing,
            "Launch date",
            "Can the launch post go out on Monday? The page ships Friday.",
            None,
        ),
    );
    let id: ThreadId = made(&started);
    let row = thread_row(&w, &id);
    assert_eq!(row.project.as_ref(), Some(&marketing));
    assert_eq!(
        row.role,
        Some(w.project_role(&marketing, ProjectRole::Hive)),
        "it is a discussion with Marketing's Hive"
    );
    assert_eq!(
        row.origin,
        ThreadOrigin::Thread {
            thread: eng_hive.clone()
        }
    );
    assert_eq!(row.queued.len(), 1);
    assert_eq!(
        row.queued[0].text,
        "Can the launch post go out on Monday? The page ships Friday."
    );
    assert_eq!(row.queued[0].by, World::agent(&eng_hive));
    let event = events_of(&started.events, EventKind::ThreadCreated)[0];
    assert_eq!(event.detail["started_by"], "Started by Hive in Engineering");
    assert_eq!(event.detail["from_project"], serde_json::json!(engineering));
    assert_eq!(event.detail["hive"], true);

    // The member starts one too, from a thread he names, or from nowhere.
    let page = w.thread(Some(&engineering), "Build the launch page");
    let from_page: ThreadId = made(&w.ok(
        w.member(),
        discuss(&marketing, "Screenshots", "Which screenshots?", Some(&page)),
    ));
    assert_eq!(
        thread_row(&w, &from_page).origin,
        ThreadOrigin::Thread {
            thread: page.clone()
        }
    );
    let plain: ThreadId = made(&w.ok(w.member(), discuss(&marketing, "Budget", "How much?", None)));
    assert!(matches!(
        thread_row(&w, &plain).origin,
        ThreadOrigin::Member { .. }
    ));

    // A thread starts one only from itself, with a title and a first line.
    assert!(matches!(
        w.refused(
            World::agent(&page),
            discuss(&marketing, "Fonts", "Which fonts?", Some(&eng_hive))
        ),
        Rejected::Invalid { .. }
    ));
    let named_itself: ThreadId = made(&w.ok(
        World::agent(&page),
        discuss(&marketing, "Fonts", "Which fonts?", Some(&page)),
    ));
    assert_eq!(
        thread_row(&w, &named_itself).origin,
        ThreadOrigin::Thread {
            thread: page.clone()
        }
    );
    for (title, first) in [(" ", "Which fonts?"), ("Fonts", " ")] {
        assert!(matches!(
            w.refused(World::agent(&page), discuss(&marketing, title, first, None)),
            Rejected::Invalid { .. }
        ));
    }
}

#[test]
fn an_item_waits_on_an_item_of_another_project_and_moves_on_when_it_closes() {
    let mut w = World::new();
    let marketing = w.project("Marketing");
    let engineering = w.project("Engineering");
    let me = Holder::Member {
        member: w.owner.clone(),
    };
    let launch = w.outcome(&marketing, "The launch");
    let site = w.outcome(&engineering, "The site");
    let (approved, _) = w.file(w.member(), item_under(&launch, "Launch post approved"));
    let mut ship = item_under(&site, "Ship the launch page");
    ship.waits_on = vec![waits_on_item(&approved)];
    ship.holder = Some(me.clone());
    let (page, _) = w.file(w.member(), ship);

    // Counted like a wait within a project.
    assert_eq!(w.status(&page), Some(Status::Waiting));
    assert_eq!(w.item(&approved).behind, 1);

    // A second Engineering item waits on it later, through item.wait.
    let mut notes = item_under(&site, "Write the release notes");
    notes.holder = Some(me);
    let (notes, _) = w.file(w.member(), notes);
    w.ok(
        w.member(),
        Command::ItemWait(ItemWait {
            item: notes.clone(),
            on: vec![waits_on_item(&approved)],
            replace: false,
        }),
    );
    assert_eq!(w.item(&approved).behind, 2);
    assert_eq!(w.status(&notes), Some(Status::Waiting));

    // Marketing closes it: both Engineering items move on by themselves.
    w.close(&approved, "Approved by the member");
    assert_ne!(w.status(&page), Some(Status::Waiting));
    assert_ne!(w.status(&notes), Some(Status::Waiting));
}

fn ask_about(item: &ItemId, gate: &str) -> Command {
    let mut part = PartKind::Text.example();
    part["id"] = "p1".into();
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: Some(item.clone()),
        thread: None,
        to: None,
        title: "May the launch post name the partner?".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: Some(gate.into()),
        gates: Vec::new(),
        parts: vec![serde_json::from_value(part).unwrap()],
        together: false,
        brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("raising gave {other:?}"),
    }
}

#[test]
fn an_ask_about_another_projects_item_goes_through_that_projects_asks_you_first() {
    let mut w = World::new();
    let marketing = w.project("Marketing");
    let engineering = w.project("Engineering");
    let launch = w.outcome(&marketing, "The launch");
    let (post, _) = w.file(w.member(), item_under(&launch, "Launch post approved"));
    let page = w.thread(Some(&engineering), "Build the launch page");
    w.hive(&engineering);

    // Marketing asks its member about what goes outside (the default): the
    // ask is raised to him and shows in Marketing. It is the member's, so
    // neither project's Hive is told of it or woken for it, and no Hive
    // thread of another project is looked up for its `via` (HM-1).
    let marketing_check_ins = |w: &World| w.store.all::<Thread>().unwrap().iter().filter(|t| t.project.as_ref() == Some(&marketing) && t.origin.is_hidden_hub()).count();
    let before = marketing_check_ins(&w);
    let applied = w.ok(World::agent(&page), ask_about(&post, "outside"));
    assert!(events_of(&applied.events, EventKind::HiveTold).is_empty(), "{:?}", events_of(&applied.events, EventKind::HiveTold));
    let ask = raised(&applied);
    assert_eq!(ask.project.as_ref(), Some(&marketing));
    assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref()), (None, None));
    assert_eq!(marketing_check_ins(&w), before, "no Marketing check-in opened");

    // Marketing hands what goes outside to its Hive: the same ask is now
    // Marketing Hive's to decide, still not Engineering's.
    let mut gates = default_gates();
    for one in &mut gates {
        if one.name == "outside" {
            one.decides = Decides::Hive;
        }
    }
    w.ok(
        w.member(),
        Command::ProjectSetGates(ProjectSetGates {
            project: marketing.clone(),
            gates,
        }),
    );
    let ask = raised(&w.ok(World::agent(&page), ask_about(&post, "outside")));
    assert_eq!(ask.project.as_ref(), Some(&marketing));
    let hive = ask.for_hive.clone().expect("for a Hive thread to decide");
    assert_eq!(thread_row(&w, &hive).project.as_ref(), Some(&marketing));
    assert_eq!(ask.via, None);

    // Within its own project a thread's ask goes up to its own Hive as before.
    let site = w.outcome(&engineering, "The site");
    let (ship, _) = w.file(w.member(), item_under(&site, "Ship the launch page"));
    let own = raised(&w.ok(World::agent(&page), ask_about(&ship, "outside")));
    assert_eq!(own.project.as_ref(), Some(&engineering));
    assert_eq!(thread_row(&w, own.via.as_ref().expect("through its Hive")).project.as_ref(), Some(&engineering));
}
