//! What the record recounts behind an item (`behind`) is no write of the
//! item's own, for the project's check-in as for a thread's reads
//! (`sealed_behind_rev_oracle`): an item is untouched as of its own last
//! write (`Item::own_revision`), never as of the record's recount. So a
//! waiter behind a sealed compartment's wall coming to wait on an open
//! item, or leaving it, tells the project's Hive nothing:
//!
//! - an open item untouched past the stale age stays named Stale, and
//!   counted, while the hidden waiter comes and goes;
//! - an item an agent left on the owner, quieted by an answered ask to
//!   them, stays quiet (never named On you again);
//! - `item.batch close_stale` still closes it: never `not_stale`, "touched
//!   within" the stale age.
//!
//! `itm_01M9SKGAS3TG08VQC3SA0JAWSF` (Review 1 `#13034` P1-1).
//!
//! Run with `cargo test -p pill-record --test check_in_sight sealed_check_in_rev_oracle::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn waits(w: &mut World, waiter: &ItemId, on: &ItemId) {
    w.ok(w.member(), command("wait.add", json!({ "waiter": { "kind": "item", "item": waiter }, "on": { "kind": "item", "item": on } })));
}

fn unwaits(w: &mut World, waiter: &ItemId, on: &ItemId) {
    w.ok(w.member(), command("wait.remove", json!({ "waiter": { "kind": "item", "item": waiter }, "on": { "kind": "item", "item": on } })));
}

/// What the project's Hive is told of stale work and of work left on the
/// owner, as its check-in digest says it.
#[derive(Debug, PartialEq, Eq, Clone)]
struct Told {
    stale: Vec<ItemId>,
    stale_count: usize,
    unasked_on_member: Vec<ItemId>,
    unasked_on_member_count: usize,
}

fn told(w: &World, project: &ProjectId) -> Told {
    let (digest, _) = w.store.check_in_digest(project, w.now, None, Some(&pill_record::ReadGate::open())).unwrap();
    Told {
        stale: digest.stale.iter().map(|s| s.item.clone()).collect(),
        stale_count: digest.stale_count,
        unasked_on_member: digest.unasked_on_member.iter().map(|u| u.item.clone()).collect(),
        unasked_on_member_count: digest.unasked_on_member_count,
    }
}

/// `item.batch close_stale` as the project's Hive: each item's refusal
/// code, none where it closed.
fn close_stale(w: &mut World, hive: &ThreadId, items: &[&ItemId]) -> Vec<(ItemId, Option<String>)> {
    match w.ok(World::agent(hive), command("item.batch", json!({ "action": "close_stale", "items": items }))).output {
        Output::Batched { results, .. } => results.into_iter().map(|r| (r.item, r.code)).collect(),
        other => panic!("a batch answered {other:?}"),
    }
}

/// An ask to the owner about `item`, raised by the project's Hive.
fn ask_owner(w: &mut World, hive: &ThreadId, item: &ItemId, title: &str) -> AskId {
    let mut part = PartKind::Approve.example();
    part["id"] = "p1".into();
    made(&w.ok(
        World::agent(hive),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: Some(item.clone()),
            thread: Some(hive.clone()),
            to: None,
            title: title.into(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            parts: vec![serde_json::from_value(part).unwrap()],
            together: false,
            brief: pill_proto::Brief { context: "The work waits on the owner's word: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    ))
}

/// An open ask about `item`, raised by the project's Hive: a required text
/// part still unanswered, and a `secret` part (`token`) the member answers
/// as an answer kept before `kept_for` was written (`secret_asks`): kept,
/// with no pin, so the ask stays open with it.
fn ask_secret_kept_unpinned(w: &mut World, hive: &ThreadId, item: &ItemId) -> AskId {
    let text: NewPart = serde_json::from_value(json!({ "id": "go", "kind": "text", "question": "Which branch goes out?" })).unwrap();
    let secret: NewPart = serde_json::from_value(json!({
        "id": "token",
        "kind": "secret",
        "name": "print-key",
        "what": "A key the print shop's order form takes",
        "service": "Print shop",
        "setup_url": "https://example.com/keys",
        "env": "PRINT_KEY"
    }))
    .unwrap();
    let asked: AskId = made(&w.ok(
        World::agent(hive),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: Some(item.clone()),
            thread: Some(hive.clone()),
            to: None,
            title: "The print shop's key".into(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            parts: vec![text, secret],
            together: false,
            brief: pill_proto::Brief { context: "The print order needs the shop's key: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    ));
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), ask: asked.clone(), part: "token".into(), value: AnswerValue::kept_as("print-key"), through: "web".into(), note: String::new(), expect_rev: None, kept_files: Vec::new() }),
    );
    asked
}

/// The `token` answer's pin.
fn token_pin(w: &World, ask: &AskId) -> Option<KeptFor> {
    w.ask(ask).part("token").and_then(|part| part.answer.as_ref()).expect("answered").value.kept_for().cloned()
}

/// An ask as stored, but for what a recount moves (`rev`, `own_rev`,
/// `behind`).
fn stored_but_recount(w: &World, ask: &AskId) -> Value {
    let mut row = serde_json::to_value(w.ask(ask)).unwrap();
    let fields = row.as_object_mut().unwrap();
    for key in ["rev", "own_rev", "behind"] {
        fields.remove(key);
    }
    row
}

#[test]
fn a_hidden_waiter_never_moves_what_the_check_in_says_is_stale_or_on_the_owner() {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let outcome = w.outcome(&project, "The press kit");
    let workhorse = w.project_role(&project, ProjectRole::Workhorse);
    let hive = w.hive(&project);
    let vault = w.project("Client books");
    let compartment: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "Client", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", json!({ "project": vault, "compartment": compartment })));

    // Two loose tasks an agent holds, nobody claims: stale once 30 days go
    // by untouched.
    let loose = |title: &str| -> ItemFile {
        serde_json::from_value(json!({ "project": project, "title": title, "holder": { "kind": "agent", "role": workhorse }, "auto_dispatch": false })).unwrap()
    };
    let (kept, _) = w.file(w.member(), loose("Reprint last year's kit"));
    let (left, _) = w.file(w.member(), loose("Recycle last year's posters"));

    // An item Hive left on the owner, quieted by an ask to them they
    // answered since.
    let mut file = item_under(&outcome, "Sign the print order");
    file.holder = Some(Holder::Member { member: w.owner.clone() });
    let (sign, _) = w.file(World::agent(&hive), file);
    let asked = ask_owner(&mut w, &hive, &sign, "Will you sign the print order?");
    w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), ask: asked, part: "p1".into(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None, kept_files: Vec::new() }),
    );
    w.pass(31 * DAY);

    let base = told(&w, &project);
    assert!(base.stale.contains(&kept) && base.stale.contains(&left), "the premise: both are stale: {base:?}");
    assert!(!base.unasked_on_member.contains(&sign), "the premise: the answered ask quiets the owner's item: {base:?}");

    // Sealed items come to wait on all three.
    let hidden: Vec<ItemId> = ["Audit the client ledger", "Close the client quarter", "Countersign the client deed"]
        .into_iter()
        .map(|title| w.file(w.member(), serde_json::from_value(json!({ "project": vault, "title": title })).unwrap()).0)
        .collect();
    waits(&mut w, &hidden[0], &kept);
    waits(&mut w, &hidden[1], &left);
    waits(&mut w, &hidden[2], &sign);
    assert!(w.item(&kept).behind == 1 && w.item(&left).behind == 1 && w.item(&sign).behind == 1, "the premise: the record counts them");
    let arrived = told(&w, &project);

    // Two of them leave again.
    unwaits(&mut w, &hidden[1], &left);
    unwaits(&mut w, &hidden[2], &sign);
    let gone = told(&w, &project);

    // Hive closes both stale tasks: one a sealed item still waits on, one
    // it waited on and left.
    let closed = close_stale(&mut w, &hive, &[&kept, &left]);

    assert_eq!(
        (&arrived, &gone, &closed),
        (&base, &base, &vec![(kept.clone(), None), (left.clone(), None)]),
        "a hidden waiter arriving (left), leaving (middle), and close_stale (right) told the project's Hive it was there"
    );
    assert_eq!(w.item(&kept).state, ItemState::Closed);
    assert_eq!(w.item(&left).state, ItemState::Closed);
}

/// The record keeps an ask's own revision apart only while its count
/// behind (`behind`) alone moved: the hub's own pass over open asks
/// (`keep_asks`) writing a change of the ask's own (where it is, its
/// `project`) writes it whole, its own revision that change's. A secret
/// answer kept before `kept_for` was written is pinned only as the ask is
/// re-filed: a recount alone, as a sealed waiter comes or goes, writes
/// nothing else of the ask.
#[test]
fn an_asks_own_change_clears_what_the_recount_kept() {
    let mut w = World::new();
    let project = w.project("Spring launch");
    let autumn = w.project("Autumn launch");
    let hive = w.hive(&project);
    let vault = w.project("Client books");
    let compartment: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "Client", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", json!({ "project": vault, "compartment": compartment })));
    let (item, _) = w.file(w.member(), serde_json::from_value(json!({ "project": project, "title": "Order the paper stock" })).unwrap());
    let asked = ask_owner(&mut w, &hive, &item, "Which paper stock?");
    let secret = ask_secret_kept_unpinned(&mut w, &hive, &item);
    let raised = w.ask(&asked);
    assert_eq!((raised.own_rev, raised.project.as_ref()), (None, Some(&project)), "the premise: {raised:?}");
    let unpinned = w.ask(&secret);
    assert_eq!((unpinned.state, unpinned.own_rev, token_pin(&w, &secret)), (AskState::Open, None, None), "the premise: open, its secret kept with no pin");
    let secret_base = stored_but_recount(&w, &secret);

    // A sealed waiter arriving moves only its count: its own revision kept.
    let (hidden, _) = w.file(w.member(), serde_json::from_value(json!({ "project": vault, "title": "Audit the client ledger" })).unwrap());
    waits(&mut w, &hidden, &item);
    let recounted = w.ask(&asked);
    assert_eq!(recounted.behind, 1, "the record counts the sealed waiter");
    assert!(recounted.rev > raised.rev, "the recount is written");
    assert_eq!((recounted.own_rev, recounted.own_revision()), (Some(raised.rev), raised.rev), "its own revision is kept apart");
    let secret_recounted = w.ask(&secret);
    assert_eq!((secret_recounted.behind, secret_recounted.own_rev), (1, Some(unpinned.rev)), "the secret ask is recounted alone");
    assert_eq!(stored_but_recount(&w, &secret), secret_base, "a sealed waiter arriving writes nothing else of the ask");
    assert_eq!(token_pin(&w, &secret), None, "nor pins its secret");

    // The sealed waiter leaves, and comes again: still only counts.
    unwaits(&mut w, &hidden, &item);
    assert_eq!(w.ask(&secret).behind, 0, "the record counts it gone");
    assert_eq!(stored_but_recount(&w, &secret), secret_base, "a sealed waiter leaving writes nothing else of the ask");
    assert_eq!(token_pin(&w, &secret), None, "nor pins its secret");
    assert_eq!(w.ask(&asked).own_rev, Some(raised.rev), "the first ask keeps its own revision");
    waits(&mut w, &hidden, &item);
    let recounted = w.ask(&asked);
    assert_eq!((recounted.behind, recounted.own_rev), (1, Some(raised.rev)), "counted again, its own revision still kept");

    // Its item moved to another project: the ask's place is its own change.
    w.ok(w.member(), command("item.move", json!({ "item": item, "project": autumn })));
    let moved = w.ask(&asked);
    assert_eq!(moved.project.as_ref(), Some(&autumn), "the ask follows its item");
    assert_eq!(moved.behind, 1, "still counted");
    assert!(moved.rev > recounted.rev, "written again");
    assert_eq!((moved.own_rev, moved.own_revision()), (None, moved.rev), "a change of its own: none kept apart");
    let refiled = w.ask(&secret);
    assert_eq!(refiled.project.as_ref(), Some(&autumn), "the secret ask follows its item");
    assert_eq!((refiled.own_rev, refiled.own_revision()), (None, refiled.rev), "re-filed: a change of its own");
    assert_eq!(token_pin(&w, &secret), Some(KeptFor::Project { project: project.clone() }), "its secret pinned to where it was filed as it was re-filed");
}
