//! Where an open ask is shown (its project, and how much waits behind its
//! item) is kept by the hub after every change that can move it: an item,
//! a hold or an ask written reads every open ask again; a thread written
//! (its turn ended) reads its own asks again; a thread moved or removed,
//! which moves the line of every thread under it, reads every open ask
//! again (and where `always` would hold on each, `always_scope`); and a
//! running turn's progress, which comes several times a second and moves
//! no thread, reads none.
//!
//! An ask's place is written out of date here, in the record's file, so
//! what reads it again is seen putting it right.
//!
//! Run with `cargo test -p pill-record --test ask_flows keep_asks_scope::`.

use crate::common;

use std::path::PathBuf;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn raise(w: &mut World, by: &ThreadId, title: &str) -> AskId {
    made(&w.ok(
        World::agent(by),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: None,
            thread: Some(by.clone()),
            to: None,
            title: title.into(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            parts: vec![serde_json::from_value(PartKind::Text.example()).expect("an example is a part")],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    ))
}

/// Writes the ask as shown nowhere, as an out-of-date record would hold it.
fn forget_place(path: &PathBuf, ask: &AskId) {
    rusqlite::Connection::open(path)
        .unwrap()
        .execute("UPDATE r_ask SET body = json_remove(body, '$.project') WHERE id = ?1", [ask.as_str()])
        .unwrap();
}

#[test]
fn progress_reads_no_ask_again_and_what_can_move_one_does() {
    let dir = std::env::temp_dir().join(format!("pill-keep-asks-scope-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let fair = w.project("Autumn fair");
    let kit = w.outcome(&launch, "Press kit");
    // The member's discussions: one may be moved to another project.
    let writer = w.discussion(&launch, "The press kit");
    let other = w.discussion(&launch, "The website");
    let ask = raise(&mut w, &writer, "Which photos go in?");
    let others = raise(&mut w, &other, "Which domain?");
    assert_eq!(w.ask(&ask).project.as_ref(), Some(&launch), "shown in its thread's project");

    w.hub(Command::HubTurnWanted(TurnWanted { thread: writer.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    let turn = w.store.find::<Thread>(writer.as_str()).unwrap().unwrap().turn.expect("a turn");

    // Progress moves no thread: no ask is read again.
    forget_place(&path, &ask);
    let progress = w.hub(Command::HubProgress(TurnProgress {
        thread: writer.clone(),
        turn: turn.clone(),
        last_seq: 7,
        last_line: Some("Reading the product sheet".into()),
        last_at: Some(w.now),
        context: None,
    }));
    assert!(events_of(&progress.unwrap().events, EventKind::ThreadProgress).len() == 1, "the progress is recorded");
    assert_eq!(w.ask(&ask).project, None, "progress read no ask again");

    // Its turn ended: its own asks are read again, not another thread's.
    forget_place(&path, &others);
    w.hub(Command::HubTurnEnd(TurnEnd { thread: writer.clone(), turn: Some(turn), how: HowEnded::Completed, reason: None })).unwrap();
    assert_eq!(w.ask(&ask).project.as_ref(), Some(&launch), "a thread written reads its own asks again");
    assert_eq!(w.ask(&others).project, None, "and only its own");

    // An item written: every open ask is read again.
    forget_place(&path, &ask);
    w.file(w.member(), item_under(&kit, "Print fifty copies"));
    assert_eq!(w.ask(&ask).project.as_ref(), Some(&launch));
    assert_eq!(w.ask(&others).project.as_ref(), Some(&launch));

    // Moved to another project: its asks go with it.
    let member = w.member();
    w.ok(member, Command::ThreadMove(ThreadMove { thread: writer.clone(), project: Some(fair.clone()) }));
    assert_eq!(w.ask(&ask).project.as_ref(), Some(&fair), "moved with its thread");
    assert_eq!(w.ask(&others).project.as_ref(), Some(&launch));

    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// An ask about an item is shown where the item is, and says how much
/// waits behind it: moving the item, or one more waiting on it, moves it.
#[test]
fn an_asks_item_moving_moves_it() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let fair = w.project("Autumn fair");
    let kit = w.outcome(&launch, "Press kit");
    let stand = w.outcome(&fair, "The stand");
    let writer = w.thread(Some(&launch), "The press kit");
    let (photos, _) = w.file(w.member(), item_under(&kit, "Pick the photos"));
    let raise = AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: Some(photos.clone()),
        thread: Some(writer.clone()),
        to: None,
        title: "Which photos go in?".into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![serde_json::from_value(PartKind::Text.example()).expect("an example is a part")],
        together: false,
        brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    };
    let ask: AskId = made(&w.ok(World::agent(&writer), Command::AskRaise(raise)));
    assert_eq!((w.ask(&ask).project.as_ref(), w.ask(&ask).behind), (Some(&launch), 0));

    let mut print = item_under(&kit, "Print the chosen photos");
    print.waits_on = vec![waits_on_item(&photos)];
    w.file(w.member(), print);
    assert_eq!(w.ask(&ask).behind, 1, "one more waits behind its item");

    let member = w.member();
    w.ok(member, Command::ItemMove(ItemMove { item: photos.clone(), outcome: Some(stand), project: None, rank: None }));
    assert_eq!(w.ask(&ask).project.as_ref(), Some(&fair), "shown where its item went");
}

/// A helper of `parent`, started by the member.
fn helper_of(w: &mut World, parent: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// An approval on a gate, raised by `by` for itself: `always` may be
/// answered on it, so the hub keeps where it would hold.
fn raise_gated(w: &mut World, by: &ThreadId) -> AskId {
    made(&w.ok(
        World::agent(by),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: None,
            thread: Some(by.clone()),
            to: None,
            title: "Post the roster to the notice board?".into(),
            attachments: Vec::new(),
            blocking: false,
            gate: Some("outside".into()),
            gates: Vec::new(),
            parts: vec![serde_json::from_value(PartKind::Approve.example()).expect("an example is a part")],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    ))
}

/// A thread moved or removed moves the line of every thread under it, not
/// its own asks alone: every open ask is read again. A helper's ask, with
/// no event of its own, follows its parent behind a sealed wall
/// (`always` refused there: it straddles it) and back out; and an ask of
/// another thread written out of date is put right by the move or the
/// removal too.
#[test]
fn a_thread_moved_or_removed_reads_every_open_ask_again() {
    let dir = std::env::temp_dir().join(format!("pill-keep-asks-lines-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let host = w.project("Host projects");
    let client = w.project("Client A");
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Clients".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: client.clone(), compartment: Some(vault) }));
    for project in [&launch, &host, &client] {
        w.hive(project);
    }
    // A discussion with the project's Hive: a thread whose role is the
    // project's own is never moved out of it.
    let root = w.discussion(&host, "Host desk");
    let below = helper_of(&mut w, &root, Some(&launch), "The launch, from the host desk");
    let gated = raise_gated(&mut w, &below);
    let in_launch = Some(AlwaysScope::Project { project: launch.clone() });
    assert_eq!(w.ask(&gated).always_scope, in_launch, "the premise: its own project's");
    let website = w.thread(Some(&launch), "The website");
    let others = raise(&mut w, &website, "Which domain?");

    // Its parent moved behind a sealed wall: the helper straddles it.
    forget_place(&path, &others);
    let member = w.member();
    let moved = w.ok(member.clone(), Command::ThreadMove(ThreadMove { thread: root.clone(), project: Some(client.clone()) }));
    assert!(!events_of(&moved.events, EventKind::ThreadMoved).is_empty(), "the premise: moved");
    assert_eq!(w.store.find::<Thread>(below.as_str()).unwrap().unwrap().project.as_ref(), Some(&launch), "the premise: the helper itself is not moved");
    assert_eq!(w.ask(&gated).always_scope, Some(AlwaysScope::Refused), "a helper's ask is read again as its parent moves");
    assert_eq!(w.ask(&others).project.as_ref(), Some(&launch), "every open ask is read again");

    // Moved back out: its project's again.
    w.ok(member.clone(), Command::ThreadMove(ThreadMove { thread: root.clone(), project: Some(host.clone()) }));
    assert_eq!(w.ask(&gated).always_scope, in_launch, "and back as its parent moves back");

    // A thread removed: every open ask is read again.
    let spare = w.thread(Some(&launch), "Spare desk");
    forget_place(&path, &others);
    forget_place(&path, &gated);
    let removed = w.ok(member, Command::ThreadRemove(OnThread { thread: spare }.into()));
    assert!(!events_of(&removed.events, EventKind::ThreadRemoved).is_empty(), "the premise: removed");
    assert_eq!(w.ask(&others).project.as_ref(), Some(&launch), "a thread removed reads every open ask again");
    assert_eq!(w.ask(&gated).project.as_ref(), Some(&launch));
    assert_eq!(w.ask(&gated).always_scope, in_launch);

    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}

/// An approval on a gate raised for `thread` by the member, a text part
/// (`p1`) and an approval left optional (`p2`), answered but for the
/// approval: `always` may still be answered on it, so the hub keeps where
/// it would hold once it is answered, about `item` if one is named.
fn answered_with_approve_left(w: &mut World, thread: &ThreadId, item: Option<&ItemId>) -> AskId {
    let mut text = PartKind::Text.example();
    text["id"] = "p1".into();
    let mut approve = PartKind::Approve.example();
    approve["id"] = "p2".into();
    approve["required"] = false.into();
    let member = w.member();
    let ask: AskId = made(&w.ok(
        member.clone(),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: item.cloned(),
            thread: Some(thread.clone()),
            to: None,
            title: "Post the roster to the notice board?".into(),
            attachments: Vec::new(),
            blocking: false,
            gate: Some("outside".into()),
            gates: Vec::new(),
            parts: vec![serde_json::from_value(text).expect("a text part"), serde_json::from_value(approve).expect("an approval part")],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    ));
    w.ok(
        member,
        Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), ask: ask.clone(), part: "p1".into(), value: AnswerValue::Text { text: "The west wall.".into() }, through: "the app".into(), note: String::new(), expect_rev: None, kept_files: Default::default() }),
    );
    assert_eq!(w.ask(&ask).state, AskState::Answered, "the premise: answered, its approval left");
    ask
}

/// An answered ask with an approval left optional keeps where `always`
/// would hold as its reach moves (`keep_asks`' `reach_moved` pass): its
/// thread's parent moved behind a sealed wall and back, its parent's
/// project moved into a sealed compartment and out, and the item it is
/// about moved to another project. None of these writes its own thread.
#[test]
fn an_answered_asks_always_scope_follows_its_reach() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let host = w.project("Host projects");
    let fair = w.project("Autumn fair");
    let client = w.project("Client A");
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Clients".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: client.clone(), compartment: Some(vault.clone()) }));
    for project in [&launch, &host, &fair, &client] {
        w.hive(project);
    }
    let in_project = |project: &ProjectId| Some(AlwaysScope::Project { project: project.clone() });
    let root = w.discussion(&host, "Host desk");
    let below = helper_of(&mut w, &root, Some(&launch), "The launch, from the host desk");
    let answered = answered_with_approve_left(&mut w, &below, None);
    assert_eq!(w.ask(&answered).always_scope, in_project(&launch), "the premise: its own project's");
    let member = w.member();

    // Its thread's parent moved behind the wall: it straddles it.
    w.ok(member.clone(), Command::ThreadMove(ThreadMove { thread: root.clone(), project: Some(client.clone()) }));
    assert_eq!(w.ask(&answered).always_scope, Some(AlwaysScope::Refused), "thread.move of its parent");
    w.ok(member.clone(), Command::ThreadMove(ThreadMove { thread: root.clone(), project: Some(host.clone()) }));
    assert_eq!(w.ask(&answered).always_scope, in_project(&launch), "and back");

    // Its parent's project moved into a sealed compartment, and out.
    w.ok(member.clone(), Command::ProjectSetCompartment(ProjectSetCompartment { project: host.clone(), compartment: Some(vault) }));
    assert_eq!(w.ask(&answered).always_scope, Some(AlwaysScope::Refused), "project.set_compartment");
    w.ok(member.clone(), Command::ProjectSetCompartment(ProjectSetCompartment { project: host.clone(), compartment: None }));
    assert_eq!(w.ask(&answered).always_scope, in_project(&launch), "moved back out");

    // The item it is about moved to another project: `always` holds there.
    let kit = w.outcome(&launch, "Press kit");
    let stand = w.outcome(&fair, "The stand");
    let (photos, _) = w.file(member.clone(), item_under(&kit, "Pick the photos"));
    let writer = w.discussion(&launch, "The press kit");
    let about_item = answered_with_approve_left(&mut w, &writer, Some(&photos));
    assert_eq!(w.ask(&about_item).always_scope, in_project(&launch), "the premise: its item's project's");
    w.ok(member, Command::ItemMove(ItemMove { item: photos, outcome: Some(stand), project: None, rank: None }));
    assert_eq!(w.ask(&about_item).always_scope, in_project(&fair), "item.move");
}
