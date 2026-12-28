//! An ask raised to Hive (`for_hive`) passed on to the member's Needs you
//! (`ask.escalate`): by the Hive thread it was raised to or any other Hive
//! thread of its project, never another project's Hive, a thread that is
//! not Hive, or the member; across a sealed compartment as no ask at all.
//! And an open ask raised to a Hive thread that is archived or removed is
//! handed to another live Hive thread of its project, or, when none may
//! take it, to the member.
//!
//! Run with `cargo test -p pill-record --test asks ask_escalate::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

fn thread_row(w: &World, id: &ThreadId) -> Thread {
    w.store.find::<Thread>(id.as_str()).unwrap().unwrap()
}

fn text_part(id: &str, required: bool) -> serde_json::Value {
    let mut part = PartKind::Text.example();
    part["id"] = id.into();
    part["required"] = required.into();
    part
}

fn question_with(thread: &ThreadId, title: &str, parts: Vec<serde_json::Value>) -> Command {
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: Some(thread.clone()),
        to: None,
        title: title.into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: parts.into_iter().map(|p| serde_json::from_value(p).unwrap()).collect(),
        together: false,
        brief: Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

fn question(thread: &ThreadId, title: &str) -> Command {
    question_with(thread, title, vec![text_part("p1", true)])
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("raising gave {other:?}"),
    }
}

fn answer(ask: &AskId, part: &str, words: &str) -> Command {
    Command::AskAnswer(AskAnswer {
        retention_sources: Default::default(),
        note_files: Vec::new(),
        note_stored: Vec::new(),
        note_refs: Vec::new(),
        kept_files: Vec::new(),
        ask: ask.clone(),
        part: part.into(),
        value: AnswerValue::Text { text: words.into() },
        through: "the thread".into(),
        note: String::new(),
        expect_rev: None,
    })
}

fn escalate(ask: &AskId, to: Option<&MemberId>, note: &str) -> Command {
    Command::AskEscalate(AskEscalate { retention_sources: Default::default(), ask: ask.clone(), to: to.cloned(), note: note.into() })
}

fn take_back(ask: &AskId, part: &str) -> Command {
    Command::AskTakeBack(AskTakeBack { ask: ask.clone(), part: part.into() })
}

/// The hub about to act on an answer finds the recipient wrote since: the
/// part is asked again (`hub.answer_used`).
fn moved_on(ask: &AskId, part: &str) -> Command {
    Command::HubAnswerUsed(AnswerUse { ask: ask.clone(), part: part.into(), draft: None, spend: None, last_message: Some("written since".into()), unapplied: None })
}

fn archive(thread: &ThreadId) -> Command {
    Command::ThreadArchive(OnThread { thread: thread.clone() })
}

fn needs(w: &World) -> Vec<AskId> {
    w.store.needs(&w.owner).unwrap().into_iter().map(|need| need.ask.id).collect()
}

fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let project = w.project(name);
    let compartment = made::<CompartmentId>(&w.ok(
        w.member(),
        Command::CompartmentCreate(CompartmentCreate { id: None, name: format!("{name}'s"), sealed: true }),
    ));
    w.ok(
        w.member(),
        Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(compartment) }),
    );
    project
}

fn wants(thread: &ThreadId) -> Command {
    Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })
}

/// Starts a thread's turn and hands it what waits in its queue.
fn run(w: &mut World, thread: &ThreadId) {
    let started = w.hub(wants(thread)).unwrap();
    assert_eq!(started.output, Output::Started, "{:?}", started.output);
    for message in thread_row(w, thread).queued {
        w.hub(Command::HubQueuedSent(QueuedOne { thread: thread.clone(), message: message.id })).unwrap();
    }
}

fn end(w: &mut World, thread: &ThreadId) {
    let turn = thread_row(w, thread).turn;
    w.hub(Command::HubTurnEnd(TurnEnd { thread: thread.clone(), turn, how: HowEnded::Completed, reason: None })).unwrap();
}

/// The Hive thread an ask was raised to passes it on: it is the member's
/// then (in Needs you, raised through that thread), the member answers it
/// and Hive no longer does, and why is kept on the ask.
#[test]
fn the_hive_thread_it_was_raised_to_passes_it_on_to_the_member() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Write the kit");
    let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    let hive = asked.for_hive.clone().expect("raised to Hive");
    assert!(!needs(&w).contains(&asked.id), "Hive's, not the member's");

    let applied = w.ok(World::agent(&hive), escalate(&asked.id, None, "The member picks the paper."));
    let ask = w.ask(&asked.id);
    assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref(), ask.to.as_ref()), (None, Some(&hive), None));
    assert_eq!(ask.state, AskState::Open);
    let note = ask.updates.last().expect("why is kept");
    assert_eq!((note.reason.as_str(), note.summary.as_slice()), ("The member picks the paper.", ["Passed on to the member".to_owned()].as_slice()));
    let said = events_of(&applied.events, EventKind::AskEscalated);
    assert_eq!(said.len(), 1, "{:?}", applied.events);
    assert_eq!(said[0].detail["from"].as_str(), Some(hive.as_str()));
    assert_eq!(said[0].detail["via"].as_str(), Some(hive.as_str()));
    assert!(needs(&w).contains(&asked.id), "in the member's Needs you at once");

    // Hive no longer answers it; the member does.
    let refused = w.refused(World::agent(&hive), answer(&asked.id, "p1", "Matte"));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    w.ok(w.member(), answer(&asked.id, "p1", "Gloss"));
    assert_eq!(w.ask(&asked.id).state, AskState::Answered);
}

/// Any other Hive thread of the ask's project passes it on too, naming
/// the member it is for; with no note, a plain line says it was.
#[test]
fn another_hive_thread_of_the_project_passes_it_on_to_a_named_member() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Write the kit");
    let talk = w.discussion(&launch, "The press kit");
    let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    assert_ne!(asked.for_hive.as_ref(), Some(&talk));
    let owner = w.owner.clone();
    w.ok(World::agent(&talk), escalate(&asked.id, Some(&owner), ""));
    let ask = w.ask(&asked.id);
    assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref(), ask.to.as_ref()), (None, Some(&talk), Some(&owner)));
    assert_eq!(ask.updates.last().unwrap().reason, "Passed on to the member by Hive");
    assert!(needs(&w).contains(&asked.id));
}

/// Only a Hive thread of the ask's project passes it on: the asker, a
/// thread that is not Hive, another project's Hive and the member are
/// refused; an ask already the member's, settled, or with a part Hive
/// answered is a conflict; a long note and a member who is not there are
/// refused; and across a sealed compartment the ask is not there at all.
#[test]
fn who_may_pass_it_on_and_when() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let fair = w.project("Autumn fair");
    let worker = w.thread(Some(&launch), "Write the kit");
    let peer = w.thread(Some(&launch), "Check the quotes");
    let elsewhere = w.hive(&fair);
    let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    let hive = asked.for_hive.clone().unwrap();

    for by in [&worker, &peer, &elsewhere] {
        let refused = w.refused(World::agent(by), escalate(&asked.id, None, ""));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    let refused = w.refused(w.member(), escalate(&asked.id, None, ""));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    let nobody = MemberId::from_ulid(ulid::Ulid::new());
    assert!(matches!(w.refused(World::agent(&hive), escalate(&asked.id, Some(&nobody), "")), Rejected::NotFound { .. }));
    assert_eq!(w.ask(&asked.id).for_hive.as_ref(), Some(&hive), "nothing refused changed it");

    // A note of any length goes with it, kept whole.
    let long = (0..200).map(|n| format!("Line {n} of why the member decides this one.")).collect::<Vec<_>>().join("\n\n");
    assert!(long.chars().count() > 9_000);
    w.ok(World::agent(&hive), escalate(&asked.id, None, &long));
    assert_eq!(w.ask(&asked.id).updates.last().map(|u| u.reason.as_str()), Some(long.as_str()));
    let again = w.refused(World::agent(&hive), escalate(&asked.id, None, ""));
    assert!(matches!(&again, Rejected::Conflict { reason } if reason.contains("already the member's")), "{again:?}");

    // Settled.
    let done = raised(&w.ok(World::agent(&worker), question(&worker, "Which printer?")));
    let to = done.for_hive.clone().unwrap();
    w.ok(World::agent(&to), answer(&done.id, "p1", "The local one"));
    assert!(matches!(w.refused(World::agent(&to), escalate(&done.id, None, "")), Rejected::Conflict { .. }));

    // A part Hive answered already: a member's ask holds only his answers.
    let half = raised(&w.ok(World::agent(&worker), question_with(&worker, "Paper and ink?", vec![text_part("p1", true), text_part("p2", false)])));
    let to = half.for_hive.clone().unwrap();
    w.ok(World::agent(&to), answer(&half.id, "p2", "Black"));
    let refused = w.refused(World::agent(&to), escalate(&half.id, None, ""));
    assert!(matches!(&refused, Rejected::Conflict { reason } if reason.contains("answered part")), "{refused:?}");
    assert!(w.ask(&half.id).for_hive.is_some());

    // Across a sealed compartment: no ask there at all.
    let client = sealed_project(&mut w, "Client A");
    let sealed_worker = w.thread(Some(&client), "Audit the contract");
    let sealed = raised(&w.ok(World::agent(&sealed_worker), question(&sealed_worker, "Which clause?")));
    assert!(sealed.for_hive.is_some());
    let launch_hive = w.hive(&launch);
    for outside in [&elsewhere, &launch_hive] {
        let refused = w.refused(World::agent(outside), escalate(&sealed.id, None, ""));
        assert!(matches!(refused, Rejected::NotFound { .. }), "{refused:?}");
    }
    let client_hive = w.discussion(&client, "Client A planning");
    w.ok(World::agent(&client_hive), escalate(&sealed.id, None, ""));
    assert!(needs(&w).contains(&sealed.id));
}

/// A hidden worker the ask alone kept open is archived once another Hive
/// thread passes the ask on, as when it is answered.
#[test]
fn a_worker_held_only_by_the_ask_is_let_go_once_it_is_passed_on() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Write the kit");
    let talk = w.discussion(&launch, "The press kit");
    let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    let hive = asked.for_hive.clone().unwrap();
    assert!(thread_row(&w, &hive).origin.is_hidden_hub());
    run(&mut w, &hive);
    end(&mut w, &hive);
    assert_eq!(thread_row(&w, &hive).state, ThreadState::Warm, "the open ask for it keeps it");
    let applied = w.ok(World::agent(&talk), escalate(&asked.id, None, ""));
    assert_eq!(thread_row(&w, &hive).state, ThreadState::Archived);
    assert!(events_of(&applied.events, EventKind::ThreadArchived).iter().any(|e| e.row.id == hive.to_string()));
}

/// An open ask raised to a Hive thread that is archived or removed goes to
/// another live Hive thread of its project, told of it as a question; it
/// stays Hive's, never the member's.
#[test]
fn an_ask_for_an_archived_or_removed_hive_thread_goes_to_another() {
    for how in ["archived", "removed"] {
        let mut w = World::new();
        let launch = w.project("Spring launch");
        let worker = w.thread(Some(&launch), "Write the kit");
        let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
        let gone = asked.for_hive.clone().unwrap();
        let command = match how {
            "archived" => archive(&gone),
            _ => Command::ThreadRemove(OnThread { thread: gone.clone() }.into()),
        };
        let applied = w.ok(w.member(), command);
        let ask = w.ask(&asked.id);
        let to = ask.for_hive.clone().expect("still Hive's");
        assert_ne!(to, gone, "{how}");
        let row = thread_row(&w, &to);
        assert_ne!(row.state, ThreadState::Archived, "{how}");
        assert!(row.origin.is_hidden_hub(), "{how}: a hidden check-in, never a discussion");
        assert_eq!((ask.state, ask.via.as_ref()), (AskState::Open, None), "{how}");
        let said = events_of(&applied.events, EventKind::AskRerouted);
        assert_eq!(said.len(), 1, "{how}: {:?}", applied.events);
        assert_eq!((said[0].detail["from"].as_str(), said[0].detail["to"].as_str()), (Some(gone.as_str()), Some(to.as_str())));
        assert!(said[0].detail["why"].as_str().unwrap().contains(how), "{how}");
        let told: Vec<String> = row
            .queued
            .iter()
            .filter(|m| m.id.starts_with(pill_record::TOLD))
            .flat_map(|m| m.text.lines().filter_map(|l| l.strip_prefix("- ")).map(str::to_owned).collect::<Vec<_>>())
            .collect();
        assert!(told.iter().any(|l| l == "A question from Write the kit"), "{how}: {told:?}");
        assert!(!needs(&w).contains(&asked.id), "{how}");
        w.ok(World::agent(&to), answer(&asked.id, "p1", "Matte"));
        assert_eq!(w.ask(&asked.id).state, AskState::Answered, "{how}");
    }
}

/// Outside any project the thread at the top takes its helpers' asks:
/// archived, no Hive thread may take them, so each is the member's (no
/// `via`), or withdrawn when Hive answered part of it already.
#[test]
fn with_no_hive_to_take_it_an_ask_is_the_members_or_withdrawn() {
    let mut w = World::new();
    let loose = w.thread(None, "Plan a trip");
    let sub: ThreadId = made(&w.ok(World::agent(&loose), Command::ThreadCreate(new_thread(None, "Find a hotel"))));
    let plain = raised(&w.ok(World::agent(&sub), question(&sub, "Sea view?")));
    assert_eq!(plain.for_hive.as_ref(), Some(&loose));
    let half = raised(&w.ok(World::agent(&sub), question_with(&sub, "Dates and budget?", vec![text_part("p1", true), text_part("p2", false)])));
    w.ok(World::agent(&loose), answer(&half.id, "p2", "Under 900"));
    assert!(!needs(&w).contains(&plain.id));

    let applied = w.ok(w.member(), archive(&loose));
    let ask = w.ask(&plain.id);
    assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref(), ask.state), (None, None, AskState::Open));
    assert!(ask.updates.last().unwrap().reason.contains("archived"));
    let said = events_of(&applied.events, EventKind::AskEscalated);
    assert_eq!(said.len(), 1, "{:?}", applied.events);
    assert_eq!(said[0].row.id, plain.id.to_string());
    assert!(needs(&w).contains(&plain.id));
    w.ok(w.member(), answer(&plain.id, "p1", "Yes"));
    assert_eq!(w.ask(&plain.id).state, AskState::Answered);

    assert_eq!(w.ask(&half.id).state, AskState::Withdrawn);
    assert!(!needs(&w).contains(&half.id));
    // Its asker is told why, so a thread the ask held wakes.
    let told: Vec<String> = thread_row(&w, &sub).queued.iter().filter(|m| m.id.starts_with(pill_record::TOLD)).map(|m| m.text.clone()).collect();
    assert!(
        told.iter().any(|t| t.contains(half.id.as_str()) && t.contains("was withdrawn") && t.contains("archived")),
        "{told:?}"
    );
}

// ------------------------------------------------- Step 4 fix round (B52)

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

/// The member's iMessage line, his assistant's.
fn imessage(w: &mut World) {
    w.hub(Command::HubPluginBuiltIn(PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: format!("sha256:{}", SENDBLUE.len()),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions { network: vec!["api.imessage.example".into()], public_webhook: true, files: Vec::new() },
        offers: PluginOffers { audience: Audience::Contacts, addresses: vec!["phone".into(), "email".into()], voices: false, ..PluginOffers::default() },
    }))
    .unwrap();
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "iMessage".into(),
            plugin: Some(SENDBLUE.into()),
            assistant: true,
            member_address: Some(at("phone", OWNER_PHONE)),
            secrets: vec![
                SecretName { name: "api_key_id".into(), secret_ref: "sendblue/key-id".into(), value: None },
                SecretName { name: "api_secret".into(), secret_ref: "sendblue/secret".into(), value: None },
            ],
            ..ChannelAdd::default()
        }),
    );
}

/// The member writes on his line: to his live assistant thread, opened
/// for it when he has none.
fn owners_assistant(w: &mut World, text: &str) -> ThreadId {
    w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", OWNER_PHONE), text, 1))).unwrap();
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant")
}

/// What the record told a thread, waiting in its queue.
fn told_to(w: &World, thread: &ThreadId) -> String {
    thread_row(w, thread).queued.iter().filter(|m| m.id.starts_with(pill_record::TOLD)).map(|m| m.text.clone()).collect::<Vec<_>>().join("\n")
}

/// The lines telling `thread` an ask is waiting that name `ask`.
fn waiting_told(w: &World, thread: &ThreadId, ask: &AskId) -> Vec<String> {
    told_to(w, thread).split("An ask is waiting").filter(|said| said.contains(ask.as_str())).map(str::to_owned).collect()
}

/// A helper `parent` starts outside any project.
fn helper(w: &mut World, parent: &ThreadId, title: &str) -> ThreadId {
    let mut create = new_thread(None, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(World::agent(parent), Command::ThreadCreate(create)))
}

/// Outside any project, an ask the owner's thread at the top passes on to
/// him, or leaves to him by archiving itself, is told to his live
/// assistant thread as a new ask of its family (Scope 1B), though the
/// thread acting is not the asker. One the member leaves to himself by
/// archiving that thread is not told: he did it.
#[test]
fn outside_projects_the_owners_assistant_hears_of_an_ask_passed_on_to_him() {
    let mut w = World::new();
    imessage(&mut w);
    // An earlier assistant thread of his, settled and brought back: his,
    // outside any project, with nothing above it, and not the live one.
    let earlier = owners_assistant(&mut w, "hi");
    w.ok(w.member(), archive(&earlier));
    let assistant = owners_assistant(&mut w, "hi again");
    assert_ne!(assistant, earlier, "a new assistant thread");
    w.ok(w.member(), Command::ThreadUnarchive(OnThread { thread: earlier.clone() }));
    let errands = helper(&mut w, &earlier, "Find a hotel");

    // Passed on by the thread it was raised to.
    let passed = raised(&w.ok(World::agent(&errands), question(&errands, "Sea view?")));
    assert_eq!(passed.for_hive.as_ref(), Some(&earlier), "raised to the thread at the top");
    assert!(waiting_told(&w, &assistant, &passed.id).is_empty(), "raised to Hive: not his yet");
    w.ok(World::agent(&earlier), escalate(&passed.id, None, "He picks the rooms."));
    let told = waiting_told(&w, &assistant, &passed.id);
    assert_eq!(told.len(), 1, "{}", told_to(&w, &assistant));
    assert!(told[0].contains("in the owner's Inbox"), "{}", told[0]);
    assert!(told[0].contains("passed on to the owner"), "{}", told[0]);
    // Outside projects it went first to the thread at the top, never Hive.
    assert!(told[0].contains("raised first to thread") && told[0].contains(earlier.as_str()), "{}", told[0]);
    assert!(!told[0].contains("Hive"), "{}", told[0]);

    // Left to the member as that thread archives itself.
    let left = raised(&w.ok(World::agent(&errands), question(&errands, "Late checkout?")));
    assert_eq!(left.for_hive.as_ref(), Some(&earlier));
    w.ok(World::agent(&earlier), archive(&earlier));
    assert_eq!((w.ask(&left.id).for_hive, w.ask(&left.id).state), (None, AskState::Open));
    let told = waiting_told(&w, &assistant, &left.id);
    assert_eq!(told.len(), 1, "{}", told_to(&w, &assistant));
    assert!(told[0].contains("in the owner's Inbox"), "{}", told[0]);

    // The member archiving it: he knows, so his assistant is not told.
    w.ok(w.member(), Command::ThreadUnarchive(OnThread { thread: earlier.clone() }));
    let his = raised(&w.ok(World::agent(&errands), question(&errands, "Breakfast?")));
    assert_eq!(his.for_hive.as_ref(), Some(&earlier));
    w.ok(w.member(), archive(&earlier));
    assert_eq!(w.ask(&his.id).for_hive, None);
    assert!(needs(&w).contains(&his.id));
    assert!(waiting_told(&w, &assistant, &his.id).is_empty(), "{}", told_to(&w, &assistant));
}

/// The assistant is told a spend's amount with its currency's own decimals
/// (ISO 4217), as the ask draws it: never a hundredth of a yen amount, nor
/// ten times a dinar one.
#[test]
fn the_assistant_is_told_a_spend_in_its_currencys_own_decimals() {
    let mut w = World::new();
    imessage(&mut w);
    let assistant = owners_assistant(&mut w, "hi");
    let errands = helper(&mut w, &assistant, "Buy supplies");
    for (amount, currency, said) in [(5_000, "JPY", " 5000 JPY"), (1_250, "KWD", " 1.250 KWD"), (1_000, "IQD", " 1.000 IQD"), (490_000, "HUF", " 4900.00 HUF"), (6_480, "eur", " 64.80 eur")] {
        let part = serde_json::json!({ "id": "p1", "kind": "spend", "vendor": "Example Shop", "item": "Order 42", "amount": amount, "currency": currency, "how_often": "once" });
        let asked = raised(&w.ok(World::agent(&errands), question_with(&errands, &format!("Buy it in {currency}?"), vec![part])));
        if asked.for_hive.is_some() {
            w.ok(World::agent(&assistant), escalate(&asked.id, None, "The owner pays."));
        }
        let told = told_to(&w, &assistant);
        let line = told.lines().find(|line| line.contains("Example Shop") && line.contains(currency)).unwrap_or_else(|| panic!("{currency}: {told}"));
        assert!(line.contains(said), "{currency}: {line}");
    }
    // A Stripe Link spend's, as the hub keeps them (`stripe_link.rs` reads
    // the same rows): what its title and its card say.
    let rows: Vec<serde_json::Value> = serde_json::from_str(include_str!("../../../proto/fixtures/link-spend-amounts.json")).unwrap();
    for row in rows {
        let (currency, said) = (row["currency"].as_str().unwrap(), row["said"].as_str().unwrap());
        let vendor = format!("Link shop {currency}");
        let part = serde_json::json!({ "id": "p1", "kind": "spend", "vendor": vendor, "item": "Order 43", "amount": row["minor"], "currency": currency, "how_often": "once" });
        let asked = raised(&w.ok(World::agent(&errands), question_with(&errands, &format!("Pay {vendor}?"), vec![part])));
        if asked.for_hive.is_some() {
            w.ok(World::agent(&assistant), escalate(&asked.id, None, "The owner pays."));
        }
        let told = told_to(&w, &assistant);
        let line = told.lines().find(|line| line.contains("Order 43") && line.contains(&vendor)).unwrap_or_else(|| panic!("{currency}: {told}"));
        assert!(line.contains(&format!(" {said} {currency}")), "{currency}: {line}");
    }
}

/// Outside any project, an archived thread at the top takes no new ask:
/// its helper's asks go straight to the member (none stranded on it), and
/// one naming the member passes through no archived thread either.
#[test]
fn an_archived_thread_at_the_top_takes_no_new_ask() {
    let mut w = World::new();
    let loose = w.thread(None, "Plan a trip");
    let sub = helper(&mut w, &loose, "Find a hotel");
    w.ok(w.member(), archive(&loose));
    let asked = raised(&w.ok(World::agent(&sub), question(&sub, "Sea view?")));
    assert_eq!((asked.for_hive.as_ref(), asked.via.as_ref()), (None, None));
    assert!(needs(&w).contains(&asked.id), "in Needs you, not stranded");
    let mut to_owner = question(&sub, "Which dates?");
    if let Command::AskRaise(raise) = &mut to_owner {
        raise.to = Some(w.owner.clone());
    }
    let named = raised(&w.ok(World::agent(&sub), to_owner));
    assert_eq!((named.for_hive.as_ref(), named.via.as_ref()), (None, None));
    w.ok(w.member(), answer(&asked.id, "p1", "Yes"));
    assert_eq!(w.ask(&asked.id).state, AskState::Answered);
}

/// Outside any project, only the thread an ask was raised to passes it on:
/// the asker and any other thread outside projects are refused.
#[test]
fn outside_projects_only_the_thread_at_the_top_passes_it_on() {
    let mut w = World::new();
    let loose = w.thread(None, "Plan a trip");
    let other = w.thread(None, "Plan a party");
    let sub = helper(&mut w, &loose, "Find a hotel");
    let asked = raised(&w.ok(World::agent(&sub), question(&sub, "Sea view?")));
    assert_eq!(asked.for_hive.as_ref(), Some(&loose));
    for by in [&other, &sub] {
        let refused = w.refused(World::agent(by), escalate(&asked.id, None, ""));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    assert_eq!(w.ask(&asked.id).for_hive.as_ref(), Some(&loose));
    w.ok(World::agent(&loose), escalate(&asked.id, None, ""));
    let ask = w.ask(&asked.id);
    assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref()), (None, Some(&loose)));
    assert!(needs(&w).contains(&asked.id));
}

/// A revoked member is never named as who answers it.
#[test]
fn a_revoked_member_is_not_named() {
    let dir = std::env::temp_dir().join(format!("pill-ask-escalate-{}-{}", std::process::id(), ulid::Ulid::new()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Write the kit");
    let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    let hive = asked.for_hive.clone().unwrap();
    let gone = MemberId::from_ulid(ulid::Ulid::new());
    let raw = rusqlite::Connection::open(&path).unwrap();
    raw.execute(
        "INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) \
         SELECT ?1, rev, created_rev, 0, json_set(body, '$.id', ?1, '$.role', 'member', '$.name', 'Sam', '$.revoked', json('true')), 1 FROM r_member WHERE id = ?2",
        rusqlite::params![gone.as_str(), w.owner.as_str()],
    )
    .unwrap();
    drop(raw);
    assert!(w.store.find::<Member>(gone.as_str()).unwrap().unwrap().revoked, "the premise");
    let refused = w.refused(World::agent(&hive), escalate(&asked.id, Some(&gone), ""));
    assert!(matches!(&refused, Rejected::Invalid { reason } if reason.contains("revoked")), "{refused:?}");
    assert_eq!(w.ask(&asked.id).for_hive.as_ref(), Some(&hive), "unchanged");
    let _ = std::fs::remove_dir_all(&dir);
}

/// An ask whose asker's work moved behind a sealed compartment its
/// project's Hive does not see is the member's at once (`reroute_unseen`,
/// on the move), so the Hive thread it was raised to going later hands
/// nothing on. One already answered is untouched by the move; taken back
/// after its Hive thread went, it is never handed to that Hive either: it
/// is the member's.
#[test]
fn behind_a_sealed_wall_the_ask_is_the_members_when_its_hive_thread_goes() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let client = sealed_project(&mut w, "Client A");
    // A workspace role's thread, which may move between projects.
    let planning = w.role("planning", |_| {});
    let parent = w.thread_in(&launch, &planning, "Plan the launch");
    // Its helper, started by it (one the member starts in a project is a
    // discussion, with Hive).
    let mut create = new_thread(Some(&launch), "Straddling helper");
    create.role = Some(planning.clone());
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    let child: ThreadId = made(&w.ok(World::agent(&parent), Command::ThreadCreate(create)));
    let asked = raised(&w.ok(World::agent(&child), question(&child, "Which venue?")));
    let gone = asked.for_hive.clone().expect("Hive's while all of it is open");
    let settled = raised(&w.ok(World::agent(&child), question(&child, "Which date?")));
    let settled_hive = settled.for_hive.clone().expect("Hive's while all of it is open");
    w.ok(World::agent(&settled_hive), answer(&settled.id, "p1", "The ninth"));
    assert_eq!(w.ask(&settled.id).state, AskState::Answered);

    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: parent.clone(), project: Some(client.clone()) }));
    assert_eq!(w.ask(&asked.id).for_hive, None, "the member's on the move");
    assert_eq!(w.ask(&settled.id).for_hive.as_ref(), Some(&settled_hive), "an answered ask is not rerouted");
    for thread in [&gone, &settled_hive] {
        if thread_row(&w, thread).state != ThreadState::Archived {
            let applied = w.ok(w.member(), archive(thread));
            assert!(events_of(&applied.events, EventKind::AskRerouted).is_empty(), "{:?}", applied.events);
            assert!(events_of(&applied.events, EventKind::AskEscalated).is_empty(), "{:?}", applied.events);
        }
    }
    assert!(needs(&w).contains(&asked.id));
    w.ok(w.member(), answer(&asked.id, "p1", "The hall"));
    assert_eq!(w.ask(&asked.id).state, AskState::Answered);

    // Taken back once its Hive thread is archived: the member's, never
    // told to the launch's Hive across the wall.
    let applied = w.ok(w.member(), take_back(&settled.id, "p1"));
    let ask = w.ask(&settled.id);
    assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref(), ask.state), (None, None, AskState::Open));
    assert!(events_of(&applied.events, EventKind::AskRerouted).is_empty(), "{:?}", applied.events);
    assert!(events_of(&applied.events, EventKind::HiveTold).is_empty(), "{:?}", applied.events);
    assert_eq!(events_of(&applied.events, EventKind::AskEscalated).len(), 1, "{:?}", applied.events);
    assert!(needs(&w).contains(&settled.id));
}

/// The whole ask is weighed before its project's Hive is told of it, not
/// only its asker's work: an answered ask about an item since moved into
/// a sealed project, taken back once its Hive thread is archived, is the
/// member's. No Hive thread of the asker's open project is told or opened
/// for it, though the asker itself is in that project.
#[test]
fn an_ask_whose_item_went_behind_a_wall_is_never_handed_to_hive() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let client = sealed_project(&mut w, "Client A");
    let outcome = w.outcome(&launch, "The launch");
    let (venue, _) = w.file(w.member(), item_under(&outcome, "Venue booked"));
    let planning = w.role("planning", |_| {});
    let asker = w.thread_in(&launch, &planning, "Plan the launch");
    let mut about = question(&asker, "Which hall?");
    if let Command::AskRaise(raise) = &mut about {
        raise.item = Some(venue.clone());
    }
    let asked = raised(&w.ok(World::agent(&asker), about));
    let hive = asked.for_hive.clone().expect("the premise: its Hive's while all is open");
    w.ok(World::agent(&hive), answer(&asked.id, "p1", "The big one"));
    if thread_row(&w, &hive).state != ThreadState::Archived {
        w.ok(w.member(), archive(&hive));
    }
    w.ok(w.member(), Command::ItemMove(ItemMove { item: venue, outcome: None, project: Some(client), rank: None }));
    assert_eq!(w.ask(&asked.id).for_hive.as_ref(), Some(&hive), "the premise: an answered ask is not rerouted on the move");

    let applied = w.ok(w.member(), take_back(&asked.id, "p1"));
    let ask = w.ask(&asked.id);
    assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref(), ask.state), (None, None, AskState::Open));
    assert!(events_of(&applied.events, EventKind::AskRerouted).is_empty(), "{:?}", applied.events);
    assert!(events_of(&applied.events, EventKind::HiveTold).is_empty(), "no Hive thread told: {:?}", applied.events);
    assert!(events_of(&applied.events, EventKind::ThreadCreated).is_empty(), "no check-in opened: {:?}", applied.events);
    assert!(needs(&w).contains(&asked.id));
}

/// Every open ask raised to a Hive thread that goes is handed on, not only
/// the first: in a project to one live Hive thread, outside any to the
/// member.
#[test]
fn every_open_ask_on_a_hive_thread_that_goes_is_handed_on() {
    for how in ["archived", "removed"] {
        let mut w = World::new();
        let launch = w.project("Spring launch");
        let worker = w.thread(Some(&launch), "Write the kit");
        let peer = w.thread(Some(&launch), "Check the quotes");
        let asks = [
            raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?"))),
            raised(&w.ok(World::agent(&worker), question(&worker, "How many copies?"))),
            raised(&w.ok(World::agent(&peer), question(&peer, "Which printer?"))),
        ];
        let gone = asks[0].for_hive.clone().unwrap();
        assert!(asks.iter().all(|a| a.for_hive.as_ref() == Some(&gone)), "{how}: the premise, one check-in hears all three");
        let command = match how {
            "archived" => archive(&gone),
            _ => Command::ThreadRemove(OnThread { thread: gone.clone() }.into()),
        };
        let applied = w.ok(w.member(), command);
        assert_eq!(events_of(&applied.events, EventKind::AskRerouted).len(), 3, "{how}: {:?}", applied.events);
        for asked in &asks {
            let ask = w.ask(&asked.id);
            let to = ask.for_hive.clone().expect("still Hive's");
            assert_ne!(to, gone, "{how}");
            assert_ne!(thread_row(&w, &to).state, ThreadState::Archived, "{how}");
            assert_eq!(ask.state, AskState::Open, "{how}");
        }
    }

    let mut w = World::new();
    let loose = w.thread(None, "Plan a trip");
    let sub = helper(&mut w, &loose, "Find a hotel");
    let asks = [
        raised(&w.ok(World::agent(&sub), question(&sub, "Sea view?"))),
        raised(&w.ok(World::agent(&sub), question(&sub, "Late checkout?"))),
    ];
    w.ok(w.member(), archive(&loose));
    for asked in &asks {
        let ask = w.ask(&asked.id);
        assert_eq!((ask.for_hive.as_ref(), ask.state), (None, AskState::Open));
        assert!(needs(&w).contains(&asked.id));
    }
}

// ------------------------------------------- reopened asks (#6433 R2-P2-1)

/// The ways an answered ask opens again.
const REOPENS: [&str; 2] = ["taken back", "asked again"];

fn reopen(w: &mut World, how: &str, ask: &AskId) -> Applied {
    match how {
        "taken back" => w.ok(w.member(), take_back(ask, "p1")),
        _ => {
            let applied = w.hub(moved_on(ask, "p1")).unwrap();
            assert!(matches!(applied.output, Output::AnswerNotUsed { asked_again: true, .. }), "{:?}", applied.output);
            applied
        }
    }
}

/// An answered ask raised to Hive in a project, opened again (taken back,
/// or asked again as what it was answered on moved on) once the Hive thread
/// it was raised to is archived or removed, is handed to a live Hive thread
/// of its project: it never waits on the one that went.
#[test]
fn a_reopened_ask_whose_hive_thread_went_is_handed_on() {
    for how in REOPENS {
        for gone_by in ["archived", "removed"] {
            let mut w = World::new();
            let launch = w.project("Spring launch");
            let worker = w.thread(Some(&launch), "Write the kit");
            let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
            let gone = asked.for_hive.clone().unwrap();
            w.ok(World::agent(&gone), answer(&asked.id, "p1", "Matte"));
            assert_eq!(w.ask(&asked.id).state, AskState::Answered);
            match gone_by {
                "archived" if thread_row(&w, &gone).state == ThreadState::Archived => {}
                "archived" => {
                    w.ok(w.member(), archive(&gone));
                }
                _ => {
                    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: gone.clone() }.into()));
                }
            }
            assert_eq!(w.ask(&asked.id).for_hive.as_ref(), Some(&gone), "{how}/{gone_by}: the premise, settled asks stay put");

            let applied = reopen(&mut w, how, &asked.id);
            let ask = w.ask(&asked.id);
            assert_eq!(ask.state, AskState::Open, "{how}/{gone_by}");
            let to = ask.for_hive.clone().expect("still Hive's");
            assert_ne!(to, gone, "{how}/{gone_by}: never left on the thread that went");
            assert_ne!(thread_row(&w, &to).state, ThreadState::Archived, "{how}/{gone_by}");
            let said = events_of(&applied.events, EventKind::AskRerouted);
            assert_eq!(said.len(), 1, "{how}/{gone_by}: {:?}", applied.events);
            assert!(said[0].detail["why"].as_str().unwrap().contains(gone_by), "{how}/{gone_by}");
            assert!(!needs(&w).contains(&asked.id), "{how}/{gone_by}: Hive's, not the member's");
            w.ok(World::agent(&to), answer(&asked.id, "p1", "Gloss"));
            assert_eq!(w.ask(&asked.id).state, AskState::Answered, "{how}/{gone_by}");
        }
    }
}

/// Outside any project, an answered ask its top thread answered, opened
/// again once the member archived that thread, is the member's (no `via`),
/// in Needs you; while that thread is live, it is told the ask is open
/// again, and keeps it.
#[test]
fn outside_projects_a_reopened_ask_is_the_members_once_its_top_thread_is_archived() {
    for how in REOPENS {
        let mut w = World::new();
        let loose = w.thread(None, "Plan a trip");
        let sub = helper(&mut w, &loose, "Find a hotel");

        // Live: told, and still its.
        let kept = raised(&w.ok(World::agent(&sub), question(&sub, "Sea view?")));
        assert_eq!(kept.for_hive.as_ref(), Some(&loose));
        w.ok(World::agent(&loose), answer(&kept.id, "p1", "Yes"));
        reopen(&mut w, how, &kept.id);
        let ask = w.ask(&kept.id);
        assert_eq!((ask.for_hive.as_ref(), ask.state), (Some(&loose), AskState::Open), "{how}");
        let told = told_to(&w, &loose);
        assert!(told.contains(kept.id.as_str()) && told.contains("is open again"), "{how}: {told}");
        assert!(!needs(&w).contains(&kept.id), "{how}");

        // Archived: the member's.
        let left = raised(&w.ok(World::agent(&sub), question(&sub, "Late checkout?")));
        w.ok(World::agent(&loose), answer(&left.id, "p1", "No"));
        w.ok(w.member(), archive(&loose));
        assert_eq!(w.ask(&left.id).for_hive.as_ref(), Some(&loose), "{how}: the premise, settled asks stay put");
        let applied = reopen(&mut w, how, &left.id);
        let ask = w.ask(&left.id);
        assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref(), ask.state), (None, None, AskState::Open), "{how}");
        assert_eq!(events_of(&applied.events, EventKind::AskEscalated).len(), 1, "{how}: {:?}", applied.events);
        assert!(needs(&w).contains(&left.id), "{how}: in Needs you, not stranded");
        w.ok(w.member(), answer(&left.id, "p1", "Yes"));
        assert_eq!(w.ask(&left.id).state, AskState::Answered, "{how}");
    }
}

// ------------------------------------- live but unseen (#7324 P1-1, N1, m4)

/// Outside any project, the owner's live assistant thread answered its
/// helper's ask; the helper above the asker then went into a sealed
/// project, so the assistant no longer sees the ask. Opened again (taken
/// back, or asked again), it is never told to the assistant across the
/// wall (neither its id nor its title), no Hive is told, and it is the
/// member's, in Needs you; one Hive answered part of still is withdrawn.
#[test]
fn a_reopened_ask_its_live_top_thread_no_longer_sees_is_never_told_to_it() {
    for how in REOPENS {
        for partial in [false, true] {
            let mut w = World::new();
            imessage(&mut w);
            let assistant = owners_assistant(&mut w, "hi");
            run(&mut w, &assistant);
            end(&mut w, &assistant);
            let client = sealed_project(&mut w, "Client A");
            let middle = helper(&mut w, &assistant, "Look into the client");
            let mut create = new_thread(None, "Find the invoice");
            create.parent = Some(ThreadParent { thread: middle.clone(), parent_as: ParentAs::Helper });
            let below: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
            let title = "Which invoice number?";
            let parts = if partial { vec![text_part("p1", true), text_part("p2", false)] } else { vec![text_part("p1", true)] };
            let asked = raised(&w.ok(World::agent(&below), question_with(&below, title, parts)));
            assert_eq!(asked.for_hive.as_ref(), Some(&assistant), "{how}/{partial}: the premise, the top thread's");
            w.ok(World::agent(&assistant), answer(&asked.id, "p1", "INV-7"));
            if partial {
                w.ok(World::agent(&assistant), answer(&asked.id, "p2", "March"));
            }
            assert_eq!(w.ask(&asked.id).state, AskState::Answered, "{how}/{partial}");

            w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: middle.clone(), project: Some(client.clone()) }));
            assert_ne!(thread_row(&w, &assistant).state, ThreadState::Archived, "{how}/{partial}: the premise, still live");
            assert_eq!(w.ask(&asked.id).for_hive.as_ref(), Some(&assistant), "{how}/{partial}: the premise, an answered ask is not rerouted");
            let before = told_to(&w, &assistant);

            let applied = reopen(&mut w, how, &asked.id);
            let after = told_to(&w, &assistant);
            for named in [asked.id.as_str(), title] {
                assert_eq!(after.matches(named).count(), before.matches(named).count(), "{how}/{partial}: nothing told across the wall: {after}");
            }
            assert!(events_of(&applied.events, EventKind::HiveTold).is_empty(), "{how}/{partial}: {:?}", applied.events);
            assert!(events_of(&applied.events, EventKind::AskRerouted).is_empty(), "{how}/{partial}: {:?}", applied.events);
            let ask = w.ask(&asked.id);
            if partial {
                // Settled, so waiting on no thread: withdrawn as it stands.
                assert_eq!(ask.state, AskState::Withdrawn, "{how}/{partial}: Hive answered part of it");
                assert!(!needs(&w).contains(&asked.id), "{how}/{partial}");
            } else {
                assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref()), (None, None), "{how}/{partial}");
                assert_eq!(ask.state, AskState::Open, "{how}/{partial}");
                assert_eq!(events_of(&applied.events, EventKind::AskEscalated).len(), 1, "{how}/{partial}: {:?}", applied.events);
                assert!(needs(&w).contains(&asked.id), "{how}/{partial}: in Needs you, not stranded");
                w.ok(w.member(), answer(&asked.id, "p1", "INV-8"));
                assert_eq!(w.ask(&asked.id).state, AskState::Answered, "{how}/{partial}");
            }
        }
    }
}

/// In a project, the live check-in answered a helper's ask and stays live,
/// holding another worker's ask; the helper's parent then went into a
/// sealed project. Opened again, the ask is never told to that check-in
/// (which would find no ask there), nor to any Hive thread: it is the
/// member's, in Needs you, rather than stranded on the check-in.
#[test]
fn a_reopened_ask_its_live_check_in_no_longer_sees_is_the_members() {
    for how in REOPENS {
        let mut w = World::new();
        let launch = w.project("Spring launch");
        let client = sealed_project(&mut w, "Client A");
        let planning = w.role("planning", |_| {});
        let parent = w.thread_in(&launch, &planning, "Plan the launch");
        let mut create = new_thread(Some(&launch), "Straddling helper");
        create.role = Some(planning.clone());
        create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
        let child: ThreadId = made(&w.ok(World::agent(&parent), Command::ThreadCreate(create)));
        let worker = w.thread(Some(&launch), "Write the kit");
        let holding = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
        let check_in = holding.for_hive.clone().expect("Hive's");
        let title = "Which venue, finally?";
        let asked = raised(&w.ok(World::agent(&child), question(&child, title)));
        assert_eq!(asked.for_hive.as_ref(), Some(&check_in), "{how}: the premise, one check-in hears both");
        w.ok(World::agent(&check_in), answer(&asked.id, "p1", "The hall"));
        assert_eq!(w.ask(&asked.id).state, AskState::Answered, "{how}");
        assert_ne!(thread_row(&w, &check_in).state, ThreadState::Archived, "{how}: the premise, live, holding work");

        w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: parent.clone(), project: Some(client.clone()) }));
        assert_eq!(w.ask(&asked.id).for_hive.as_ref(), Some(&check_in), "{how}: the premise, an answered ask is not rerouted");
        assert_eq!(w.ask(&holding.id).for_hive.as_ref(), Some(&check_in), "{how}: the premise, the other ask stays");
        let before = told_to(&w, &check_in);

        let applied = reopen(&mut w, how, &asked.id);
        let after = told_to(&w, &check_in);
        for named in [asked.id.as_str(), title] {
            assert_eq!(after.matches(named).count(), before.matches(named).count(), "{how}: the check-in is not told: {after}");
        }
        assert!(events_of(&applied.events, EventKind::HiveTold).is_empty(), "{how}: {:?}", applied.events);
        assert!(events_of(&applied.events, EventKind::AskRerouted).is_empty(), "{how}: {:?}", applied.events);
        assert!(events_of(&applied.events, EventKind::ThreadCreated).is_empty(), "{how}: no check-in opened: {:?}", applied.events);
        let ask = w.ask(&asked.id);
        assert_eq!((ask.for_hive.as_ref(), ask.via.as_ref(), ask.state), (None, None, AskState::Open), "{how}");
        assert_eq!(events_of(&applied.events, EventKind::AskEscalated).len(), 1, "{how}: {:?}", applied.events);
        assert!(needs(&w).contains(&asked.id), "{how}: in Needs you, not stranded");
        let refused = w.refused(World::agent(&check_in), answer(&asked.id, "p1", "The barn"));
        assert!(matches!(&refused, Rejected::NotFound { row } if row.kind == RowKind::Ask), "{how}: {refused:?}");
        w.ok(w.member(), answer(&asked.id, "p1", "The barn"));
        assert_eq!(w.ask(&asked.id).state, AskState::Answered, "{how}");
        // The other ask still waits on the check-in, which still sees it.
        assert_eq!(w.ask(&holding.id).for_hive.as_ref(), Some(&check_in), "{how}");
    }
}

/// A late answer opening a required follow-up, given by another live Hive
/// thread once the check-in the ask was raised to is archived: the ask,
/// open again, is handed to a live Hive thread, never left on the
/// archived one.
#[test]
fn a_late_answer_opening_a_follow_up_hands_on_an_ask_whose_hive_thread_went() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Write the kit");
    let talk = w.discussion(&launch, "The press kit");
    let follow_up = serde_json::json!({ "id": "p3", "kind": "text", "question": "How many?", "when": { "answered": { "part": "p2" } } });
    let asked = raised(&w.ok(World::agent(&worker), question_with(&worker, "Paper?", vec![text_part("p1", true), text_part("p2", false), follow_up])));
    let gone = asked.for_hive.clone().unwrap();
    w.ok(World::agent(&gone), answer(&asked.id, "p1", "Matte"));
    assert_eq!(w.ask(&asked.id).state, AskState::Answered);
    if thread_row(&w, &gone).state != ThreadState::Archived {
        w.ok(w.member(), archive(&gone));
    }
    assert_eq!(w.ask(&asked.id).for_hive.as_ref(), Some(&gone), "the premise: settled asks stay put");

    let applied = w.ok(World::agent(&talk), answer(&asked.id, "p2", "Also a gloss run"));
    let ask = w.ask(&asked.id);
    assert_eq!(ask.state, AskState::Open, "the follow-up is open");
    let to = ask.for_hive.clone().expect("still Hive's");
    assert_ne!(to, gone, "never left on the archived thread");
    assert_ne!(thread_row(&w, &to).state, ThreadState::Archived);
    let said = events_of(&applied.events, EventKind::AskRerouted);
    assert_eq!(said.len(), 1, "{:?}", applied.events);
    assert!(said[0].detail["why"].as_str().unwrap().contains("archived"));
    assert!(!needs(&w).contains(&asked.id), "Hive's, not the member's");
    w.ok(World::agent(&to), answer(&asked.id, "p3", "Two hundred"));
    assert_eq!(w.ask(&asked.id).state, AskState::Answered);
}

/// A live Hive thread that sees the ask hears what is true of it: an
/// answer taken back from an ask still open (partly answered) "changed
/// while still open", never "is open again", which it never closed.
#[test]
fn an_answer_taken_back_from_a_still_open_ask_is_told_as_such() {
    let mut w = World::new();
    let loose = w.thread(None, "Plan a trip");
    let sub = helper(&mut w, &loose, "Find a hotel");
    let asked = raised(&w.ok(World::agent(&sub), question_with(&sub, "Dates and budget?", vec![text_part("p1", true), text_part("p2", false)])));
    assert_eq!(asked.for_hive.as_ref(), Some(&loose));
    w.ok(World::agent(&loose), answer(&asked.id, "p2", "Under 900"));
    assert_eq!(w.ask(&asked.id).state, AskState::Open, "the premise: partly answered");
    let before = told_to(&w, &loose);
    w.ok(w.member(), take_back(&asked.id, "p2"));
    let told = told_to(&w, &loose);
    let new = told.strip_prefix(before.as_str()).unwrap_or(&told);
    assert!(new.contains(asked.id.as_str()) && new.contains("changed while still open"), "{told}");
    assert!(!new.contains("is open again"), "{told}");
    assert_eq!(w.ask(&asked.id).for_hive.as_ref(), Some(&loose));
}

/// A Hive thread answering an ask that is the member's (in Inbox) is told
/// so plainly, naming the member and Inbox and not to retry `ask_answer`,
/// so it does not loop with `expect_rev` or `through`; another project's
/// Hive answering an ask raised to Hive keeps its own cross-project refusal.
#[test]
fn hive_answering_a_members_ask_is_told_it_is_the_members_not_to_retry() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let fair = w.project("Autumn fair");
    let worker = w.thread(Some(&launch), "Write the kit");
    let elsewhere = w.hive(&fair);
    let owner = w.owner.clone();

    // The member's, for no member in particular (`for_hive: None, to: None`).
    let plain = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    let hive = plain.for_hive.clone().expect("raised to Hive");
    w.ok(World::agent(&hive), escalate(&plain.id, None, ""));
    let ask = w.ask(&plain.id);
    assert_eq!((ask.for_hive.as_ref(), ask.to.as_ref()), (None, None));
    for by in [&hive, &elsewhere] {
        let refused = w.refused(World::agent(by), answer(&plain.id, "p1", "Matte"));
        let Rejected::NotAllowed { reason } = &refused else { panic!("{refused:?}") };
        for words in ["member-only ask", "for the member", "(in Inbox)", "not Hive", "a Hive thread cannot answer it", "do not retry `ask_answer`"] {
            assert!(reason.contains(words), "{words:?} in {reason:?}");
        }
        assert!(!reason.contains("raised to Hive by a thread under it"), "{reason:?}");
    }

    // The member's, named (`to: Some(..)`).
    let named = raised(&w.ok(World::agent(&worker), question(&worker, "Which printer?")));
    let hive = named.for_hive.clone().expect("raised to Hive");
    w.ok(World::agent(&hive), escalate(&named.id, Some(&owner), ""));
    let refused = w.refused(World::agent(&hive), answer(&named.id, "p1", "The usual"));
    let Rejected::NotAllowed { reason } = &refused else { panic!("{refused:?}") };
    assert!(reason.contains(&format!("for the member {owner} (in Inbox)")), "{reason:?}");
    assert!(reason.starts_with("member-only ask") && reason.contains("a Hive thread cannot answer it"), "{reason:?}");
    assert!(reason.contains("do not retry `ask_answer`"), "{reason:?}");

    // Still Hive's: another project's Hive is refused as before.
    let hives = raised(&w.ok(World::agent(&worker), question(&worker, "How many copies?")));
    assert!(hives.for_hive.is_some());
    let refused = w.refused(World::agent(&elsewhere), answer(&hives.id, "p1", "Fifty"));
    assert!(
        matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("raised to its project's Hive") && !reason.contains("Inbox")),
        "{refused:?}"
    );

    // The member still answers both of theirs.
    w.ok(w.member(), answer(&plain.id, "p1", "Gloss"));
    w.ok(w.member(), answer(&named.id, "p1", "The usual"));
    assert_eq!(w.ask(&plain.id).state, AskState::Answered);
    assert_eq!(w.ask(&named.id).state, AskState::Answered);
}

// ------------------------------- when it reached the member (`surfaced_at`)

/// Raised straight to the member, an ask reached their Inbox as it was
/// raised; raised to Hive, it reaches nobody's Inbox until Hive passes it
/// on, and then it is at the top, however long ago it was raised.
#[test]
fn an_ask_reaches_the_members_inbox_when_raised_to_them_or_passed_on() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Write the kit");

    let direct = raised(&w.ok(World::agent(&hive), question(&hive, "Which venue?")));
    assert_eq!(direct.for_hive, None, "the premise: Hive asks the member");
    assert_eq!(direct.surfaced_at, Some(direct.raised.at));
    assert_eq!(w.ask(&direct.id).surfaced_at, Some(direct.raised.at), "as stored");
    assert_eq!(direct.surfaced_at_or_raised(), direct.raised.at);
    assert_eq!(direct.surfaced_rev, Some(direct.created_rev), "in the Inbox from the revision it was made");
    assert_eq!(w.ask(&direct.id).surfaced_rev, Some(direct.created_rev), "as stored");

    let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    let to = asked.for_hive.clone().expect("raised to Hive");
    assert_eq!(asked.surfaced_at, None, "Hive's, in nobody's Inbox");
    assert_eq!(asked.surfaced_at_or_raised(), asked.raised.at);
    assert_eq!(asked.surfaced_rev, None, "Hive's: no revision it reached the member");

    w.pass(5 * MINUTE);
    let newer = raised(&w.ok(World::agent(&hive), question(&hive, "Which date?")));
    w.pass(5 * MINUTE);
    let passed = w.ok(World::agent(&to), escalate(&asked.id, None, "The member picks the paper."));
    let ask = w.ask(&asked.id);
    assert_eq!(ask.surfaced_at, Some(w.now), "reached the member as it was passed on");
    assert_eq!(ask.surfaced_rev, Some(passed.revision), "new to the member from the pass on");
    assert!(ask.surfaced_rev > Some(ask.created_rev));
    assert!(ask.surfaced_rev > w.ask(&newer.id).surfaced_rev, "newer to the member than an ask raised to them since");
    assert_eq!(w.ask(&newer.id).surfaced_rev, Some(newer.created_rev), "never moved by another's");
    assert!(ask.surfaced_at.unwrap() > ask.raised.at);
    assert!(ask.surfaced_at > w.ask(&newer.id).surfaced_at, "above an ask raised to them since");
    assert_eq!(w.ask(&newer.id).surfaced_at, Some(newer.raised.at), "never moved by another's");
}

/// An ask whose Hive thread went is handed on: to another Hive thread of
/// its project it still reaches nobody's Inbox; left to the member, it
/// reaches theirs then.
#[test]
fn an_ask_handed_on_reaches_the_member_only_when_it_is_theirs() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Write the kit");
    let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    let gone = asked.for_hive.clone().unwrap();
    w.pass(MINUTE);
    w.ok(w.member(), archive(&gone));
    let ask = w.ask(&asked.id);
    assert!(ask.for_hive.is_some_and(|to| to != gone), "the premise: another Hive thread's");
    assert_eq!(ask.surfaced_at, None, "still Hive's");
    assert_eq!(ask.surfaced_rev, None, "still Hive's");

    let mut w = World::new();
    let loose = w.thread(None, "Plan a trip");
    let sub = helper(&mut w, &loose, "Find a hotel");
    let asked = raised(&w.ok(World::agent(&sub), question(&sub, "Sea view?")));
    assert_eq!((asked.for_hive.as_ref(), asked.surfaced_at), (Some(&loose), None));
    w.pass(7 * MINUTE);
    let left = w.ok(w.member(), archive(&loose));
    let ask = w.ask(&asked.id);
    assert_eq!((ask.for_hive.as_ref(), ask.state), (None, AskState::Open), "the premise: the member's");
    assert_eq!(ask.surfaced_at, Some(w.now));
    assert_eq!(ask.surfaced_rev, Some(left.revision));
    assert!(ask.surfaced_rev > Some(ask.created_rev));
    assert!(needs(&w).contains(&asked.id));
}

/// An ask Hive may no longer see (its asker moved behind a sealed wall) is
/// left to the member (`reroute_unseen`): it reaches their Inbox then.
#[test]
fn an_ask_hive_no_longer_sees_reaches_the_member_on_the_move() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let client = sealed_project(&mut w, "Client A");
    let planning = w.role("planning", |_| {});
    let parent = w.thread_in(&launch, &planning, "Plan the launch");
    let mut create = new_thread(Some(&launch), "Straddling helper");
    create.role = Some(planning.clone());
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
    let child: ThreadId = made(&w.ok(World::agent(&parent), Command::ThreadCreate(create)));
    let asked = raised(&w.ok(World::agent(&child), question(&child, "Which venue?")));
    assert!(asked.for_hive.is_some() && asked.surfaced_at.is_none(), "the premise: Hive's");
    w.pass(3 * MINUTE);
    let moved = w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: parent.clone(), project: Some(client.clone()) }));
    let ask = w.ask(&asked.id);
    assert_eq!(ask.for_hive, None, "the member's on the move");
    assert_eq!(ask.surfaced_at, Some(w.now));
    assert_eq!(ask.surfaced_rev, Some(moved.revision));
    assert!(ask.surfaced_rev > Some(ask.created_rev));
}

fn pause(w: &mut World, project: &ProjectId) -> Applied {
    w.ok(w.member(), Command::ProjectPause(ProjectPause { project: project.clone(), reason: "Waiting on the launch date".into(), keep: Keep::default() }))
}

fn resume(w: &mut World, project: &ProjectId) -> Applied {
    w.ok(w.member(), Command::ProjectResume(OnProject { project: project.clone() }))
}

/// A held ask is asked of nobody; once its project resumes, the member's
/// reach their Inbox again then, held as the project paused or as they
/// were raised, while Hive's still reach nobody's.
#[test]
fn a_held_ask_reaches_the_member_again_when_its_project_resumes() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Write the kit");
    let before = raised(&w.ok(World::agent(&hive), question(&hive, "Which venue?")));
    let hives = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    assert_eq!(before.surfaced_at, Some(before.raised.at));
    w.pass(MINUTE);
    pause(&mut w, &launch);
    assert!(w.ask(&before.id).held.is_some(), "the premise: held as the project paused");
    assert!(w.ask(&hives.id).held.is_some());

    w.pass(MINUTE);
    let during = raised(&w.ok(World::agent(&hive), question(&hive, "Which date?")));
    assert!(during.held.is_some(), "the premise: held on raise");
    assert_eq!(during.surfaced_at, None, "held on raise: in nobody's Inbox");
    assert_eq!(during.surfaced_rev, None, "held on raise: in nobody's Inbox");
    assert_eq!(w.ask(&before.id).surfaced_rev, Some(before.created_rev), "held: kept as it last reached the member");

    w.pass(10 * MINUTE);
    let resumed = resume(&mut w, &launch);
    for id in [&before.id, &during.id] {
        let ask = w.ask(id);
        assert_eq!((ask.held, ask.surfaced_at), (None, Some(w.now)), "{id}");
        assert_eq!(ask.surfaced_rev, Some(resumed.revision), "{id}");
        assert!(ask.surfaced_rev > Some(ask.created_rev), "{id}");
    }
    let ask = w.ask(&hives.id);
    assert_eq!(ask.held, None);
    assert!(ask.for_hive.is_some());
    assert_eq!(ask.surfaced_at, None, "still Hive's");
    assert_eq!(ask.surfaced_rev, None, "still Hive's");
}

/// An answered ask of the member's that opens again (an answer taken back,
/// or a part asked again as what it was answered on moved on) reaches their
/// Inbox again then.
#[test]
fn a_reopened_ask_of_the_members_reaches_their_inbox_again() {
    for how in REOPENS {
        let mut w = World::new();
        let launch = w.project("Spring launch");
        let hive = w.hive(&launch);
        let asked = raised(&w.ok(World::agent(&hive), question(&hive, "Which venue?")));
        w.ok(w.member(), answer(&asked.id, "p1", "The hall"));
        assert_eq!(w.ask(&asked.id).state, AskState::Answered, "{how}");
        w.pass(20 * MINUTE);
        let opened = reopen(&mut w, how, &asked.id);
        let ask = w.ask(&asked.id);
        assert_eq!((ask.state, ask.for_hive.as_ref()), (AskState::Open, None), "{how}");
        assert_eq!(ask.surfaced_at, Some(w.now), "{how}");
        assert_eq!(ask.surfaced_rev, Some(opened.revision), "{how}");
        assert!(ask.surfaced_rev > Some(asked.created_rev), "{how}");
    }
}

/// A row an older hub wrote has no `surfaced_at`: it loads, and orders by
/// when it was raised. None is never written.
#[test]
fn an_ask_an_older_hub_wrote_loads_without_surfaced_at() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Write the kit");
    let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    let body = serde_json::to_value(&asked).unwrap();
    assert!(body.get("surfaced_at").is_none(), "None is not written: {body}");
    assert!(body.get("surfaced_rev").is_none(), "None is not written: {body}");

    let hive = w.hive(&launch);
    let direct = raised(&w.ok(World::agent(&hive), question(&hive, "Which venue?")));
    let mut body = serde_json::to_value(&direct).unwrap();
    assert_eq!(body["surfaced_at"].as_i64(), Some(direct.raised.at));
    assert_eq!(body["surfaced_rev"].as_u64(), Some(direct.created_rev.0));
    body.as_object_mut().unwrap().remove("surfaced_at");
    body.as_object_mut().unwrap().remove("surfaced_rev");
    let old: Ask = serde_json::from_value(body).unwrap();
    assert_eq!(old.surfaced_at, None);
    assert_eq!(old.surfaced_rev, None, "an older hub's row: Inbox falls back to `created_rev`");
    assert_eq!(old.surfaced_at_or_raised(), direct.raised.at);
}

fn draft_part(text: &str) -> serde_json::Value {
    serde_json::json!({ "id": "p1", "kind": "draft", "recipient": "Dana Reyes", "text": text, "required": true })
}

/// A draft merged into an open `To send` ask brings that ask back to the
/// top of the member's Inbox; one split back out is its own ask, in their
/// Inbox as it was raised.
#[test]
fn a_draft_merged_in_or_split_out_reaches_the_member_then() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let press = w.role("press", |role| role.drafts_outward = true);
    let writer = w.thread_in(&launch, &press, "The announcement");
    let billing = w.thread_in(&launch, &press, "The invoice");
    let first = raised(&w.ok(World::agent(&writer), question_with(&writer, "To send", vec![draft_part("The launch is on the 4th.")])));
    assert_eq!(first.for_hive, None, "the premise: a draft is the member's");
    assert_eq!(first.surfaced_at, Some(first.raised.at));

    assert_eq!(first.surfaced_rev, Some(first.created_rev));

    w.pass(MINUTE);
    let merged = w.ok(World::agent(&billing), question_with(&billing, "To send", vec![draft_part("Your invoice is attached.")]));
    let joined = raised(&merged);
    assert_eq!(joined.id, first.id, "the premise: merged into the first");
    assert_eq!(w.ask(&first.id).surfaced_at, Some(w.now), "a new draft in it: at the top again");
    assert_eq!(w.ask(&first.id).surfaced_rev, Some(merged.revision), "a new draft in it: new to the member again");
    assert!(merged.revision > first.created_rev);

    w.pass(MINUTE);
    let split = w.ok(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some("p2".into()) }));
    let Output::Split { asks } = &split.output else { panic!("{:?}", split.output) };
    let own = w.ask(&asks[0]);
    assert_eq!(own.raised.at, w.now);
    assert_eq!(own.surfaced_at, Some(own.raised.at), "split out: in the Inbox as it was raised");
    assert_eq!(own.surfaced_rev, Some(own.created_rev));
    assert_eq!(own.created_rev, split.revision);
    assert!(events_of(&split.events, EventKind::AskHeld).is_empty(), "nothing held: {:?}", split.events);
}

/// Hive passes on an ask while its project is paused: the member's now,
/// but held, so it reaches nobody's Inbox until the project resumes.
#[test]
fn an_ask_passed_on_while_held_reaches_the_member_when_its_project_resumes() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Write the kit");
    let asked = raised(&w.ok(World::agent(&worker), question(&worker, "Matte or gloss?")));
    let hive = asked.for_hive.clone().expect("raised to Hive");
    pause(&mut w, &launch);
    assert!(w.ask(&asked.id).held.is_some(), "the premise: held");

    w.pass(MINUTE);
    w.ok(World::agent(&hive), escalate(&asked.id, None, "The member picks the paper."));
    let ask = w.ask(&asked.id);
    assert_eq!((ask.for_hive.as_ref(), ask.held.is_some()), (None, true), "the premise: the member's, still held");
    assert_eq!(ask.surfaced_at, None, "held: in nobody's Inbox");
    assert_eq!(ask.surfaced_rev, None, "held: in nobody's Inbox");

    w.pass(5 * MINUTE);
    let resumed = resume(&mut w, &launch);
    let ask = w.ask(&asked.id);
    assert_eq!((ask.held, ask.surfaced_at), (None, Some(w.now)));
    assert_eq!(ask.surfaced_rev, Some(resumed.revision));
}

/// A late answer that opens a required follow-up opens the answered ask
/// again: it reaches the member's Inbox again then.
#[test]
fn a_follow_up_a_late_answer_opens_reaches_the_member_again() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let follow_up = serde_json::json!({ "id": "p3", "kind": "text", "question": "How many?", "when": { "answered": { "part": "p2" } } });
    let asked = raised(&w.ok(World::agent(&hive), question_with(&hive, "Paper?", vec![text_part("p1", true), text_part("p2", false), follow_up])));
    assert_eq!(asked.surfaced_at, Some(asked.raised.at));
    w.ok(w.member(), answer(&asked.id, "p1", "Matte"));
    assert_eq!(w.ask(&asked.id).state, AskState::Answered, "the premise: answered");

    assert_eq!(asked.surfaced_rev, Some(asked.created_rev));
    w.pass(20 * MINUTE);
    let late = w.ok(w.member(), answer(&asked.id, "p2", "Also a gloss run"));
    let ask = w.ask(&asked.id);
    assert_eq!((ask.state, ask.for_hive.as_ref()), (AskState::Open, None), "the follow-up is open");
    assert_eq!(ask.surfaced_at, Some(w.now));
    assert_eq!(ask.surfaced_rev, Some(late.revision));
}

// ------------------------------------- drafts, held, merged and split out

/// A project with two drafting threads, `writer` and `billing`, where
/// pausing with `keep_billing` keeps `billing` going (it holds a claim on
/// an item of the kept outcome).
struct Drafting {
    launch: ProjectId,
    press: RoleId,
    kept: OutcomeId,
    writer: ThreadId,
    billing: ThreadId,
}

fn drafting(w: &mut World) -> Drafting {
    let launch = w.project("Spring launch");
    let kept = w.outcome(&launch, "Invoices go out");
    let press = w.role("press", |role| role.drafts_outward = true);
    let writer = w.thread_in(&launch, &press, "The announcement");
    let billing = w.thread_in(&launch, &press, "The invoice");
    let (item, _) = w.file(World::agent(&billing), item_under(&kept, "Send the invoice"));
    w.claim(&billing, &item, 10 * HOUR).unwrap();
    Drafting { launch, press, kept, writer, billing }
}

const HALF_A_MINUTE: Millis = 30_000;

fn pause_keeping(w: &mut World, d: &Drafting) -> Applied {
    w.ok(
        w.member(),
        Command::ProjectPause(ProjectPause {
            project: d.launch.clone(),
            reason: "Only the invoices".into(),
            keep: Keep { outcomes: vec![d.kept.clone()], items: Vec::new(), routines: Vec::new() },
        }),
    )
}

fn draft(w: &mut World, thread: &ThreadId, text: &str) -> Applied {
    w.ok(World::agent(thread), question_with(thread, "To send", vec![draft_part(text)]))
}

/// A draft from a kept thread of a paused project is never folded into a
/// held `To send` ask, where it would ask nobody until the project resumes:
/// it is its own ask, in the member's Inbox now.
#[test]
fn a_kept_threads_draft_never_merges_into_a_held_ask() {
    let mut w = World::new();
    let d = drafting(&mut w);
    let first = raised(&draft(&mut w, &d.writer, "The launch is on the 4th."));
    // Well inside the drafts window: the drafts would merge but for the
    // hold.
    w.pass(HALF_A_MINUTE);
    pause_keeping(&mut w, &d);
    assert!(w.ask(&first.id).held.is_some(), "the premise: the writer's draft is held");

    w.pass(HALF_A_MINUTE);
    let own = raised(&draft(&mut w, &d.billing, "Your invoice is attached."));
    assert!(own.raised.at - first.raised.at < DRAFTS_WINDOW, "the premise: inside the drafts window");
    assert_ne!(own.id, first.id, "never into the held ask");
    assert_eq!(own.held, None, "a kept thread's: asked now");
    assert_eq!((own.surfaced_at, own.surfaced_rev), (Some(own.raised.at), Some(own.created_rev)));
    let held = w.ask(&first.id);
    assert_eq!(held.parts.len(), 1, "the held ask is as it was");
    assert!(held.merged.is_empty());
    assert!(needs(&w).contains(&own.id));
}

/// A draft from a thread a paused project does not keep is held on raise,
/// and never folded into an ask a kept thread raised, which would carry it
/// past the pause into the member's Inbox.
#[test]
fn a_held_draft_never_merges_into_a_kept_threads_ask() {
    let mut w = World::new();
    let d = drafting(&mut w);
    pause_keeping(&mut w, &d);
    let first = raised(&draft(&mut w, &d.billing, "Your invoice is attached."));
    assert_eq!(first.held, None, "the premise: a kept thread's draft asks now");

    w.pass(MINUTE);
    let applied = draft(&mut w, &d.writer, "The launch is on the 4th.");
    let own = raised(&applied);
    assert_ne!(own.id, first.id, "never into the kept thread's ask");
    assert!(own.held.is_some(), "held on raise");
    assert_eq!((own.surfaced_at, own.surfaced_rev), (None, None), "held: in nobody's Inbox");
    assert_eq!(events_of(&applied.events, EventKind::AskHeld).len(), 1, "{:?}", applied.events);
    assert!(events_of(&applied.events, EventKind::AskDraftsMerged).is_empty());
    let kept = w.ask(&first.id);
    assert_eq!(kept.parts.len(), 1, "the kept thread's ask is as it was");
    assert_eq!(kept.surfaced_rev, Some(first.created_rev), "and not brought back to the top");
}

/// A draft of a thread the paused project does not keep, split out of a
/// held merged ask, is held as it would be raised alone (by that project):
/// in nobody's Inbox, told as held (so nobody is notified of it), and both
/// reach the member's Inbox once the project resumes.
#[test]
fn a_draft_split_out_of_a_held_ask_is_held_with_it() {
    let mut w = World::new();
    let d = drafting(&mut w);
    let kit = w.thread_in(&d.launch, &d.press, "The press kit");
    let first = raised(&draft(&mut w, &d.writer, "The launch is on the 4th."));
    w.pass(MINUTE);
    let joined = raised(&draft(&mut w, &kit, "The kit is attached."));
    assert_eq!(joined.id, first.id, "the premise: merged");
    pause_keeping(&mut w, &d);
    let ask = w.ask(&first.id);
    assert!(ask.held.is_some(), "the premise: held");

    w.pass(MINUTE);
    let split = w.ok(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some("p2".into()) }));
    let Output::Split { asks } = &split.output else { panic!("{:?}", split.output) };
    let own = w.ask(&asks[0]);
    assert_eq!(own.thread.as_ref(), Some(&kit), "the premise: the kit's draft");
    assert_eq!(own.held, Some(w.now), "held on the split, as raised alone");
    assert!(ask.held.is_some());
    assert_eq!((own.surfaced_at, own.surfaced_rev), (None, None), "held: in nobody's Inbox");
    let held: Vec<&Event> = events_of(&split.events, EventKind::AskHeld);
    assert_eq!(held.len(), 1, "{:?}", split.events);
    assert_eq!(held[0].row.id, own.id.to_string());
    assert_eq!(held[0].detail["project"].as_str(), Some(d.launch.as_str()));
    let raised_at = split.events.iter().position(|e| e.kind == EventKind::AskRaised).unwrap();
    let held_at = split.events.iter().position(|e| e.kind == EventKind::AskHeld).unwrap();
    assert!(raised_at < held_at, "told as raised, then held");

    w.pass(5 * MINUTE);
    let resumed = resume(&mut w, &d.launch);
    for id in [&first.id, &own.id] {
        let ask = w.ask(id);
        assert_eq!((ask.held, ask.surfaced_at, ask.surfaced_rev), (None, Some(w.now), Some(resumed.revision)), "{id}");
    }
}

/// A draft of a thread the paused project does not keep, split out of an
/// ask a kept thread raised (it was merged in before the pause), is held
/// as it would have been raised alone: the split never carries it past the
/// pause.
#[test]
fn a_draft_split_out_of_a_kept_threads_ask_is_held_as_raised_alone() {
    let mut w = World::new();
    let d = drafting(&mut w);
    let first = raised(&draft(&mut w, &d.billing, "Your invoice is attached."));
    w.pass(MINUTE);
    let joined = raised(&draft(&mut w, &d.writer, "The launch is on the 4th."));
    assert_eq!(joined.id, first.id, "the premise: merged");
    pause_keeping(&mut w, &d);
    assert_eq!(w.ask(&first.id).held, None, "the premise: a kept thread's ask asks on");

    w.pass(MINUTE);
    let split = w.ok(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some("p2".into()) }));
    let Output::Split { asks } = &split.output else { panic!("{:?}", split.output) };
    let own = w.ask(&asks[0]);
    assert_eq!(own.thread.as_ref(), Some(&d.writer), "the premise: the writer's draft");
    assert_eq!(own.held, Some(w.now), "held as raised alone");
    assert_eq!((own.surfaced_at, own.surfaced_rev), (None, None), "held: in nobody's Inbox");
    assert_eq!(events_of(&split.events, EventKind::AskHeld).len(), 1, "{:?}", split.events);
    assert_eq!(w.ask(&first.id).held, None, "what stays asks on");
}

fn draft_about(w: &mut World, thread: &ThreadId, item: &ItemId, text: &str) -> Applied {
    let mut command = question_with(thread, "To send", vec![draft_part(text)]);
    if let Command::AskRaise(raise) = &mut command {
        raise.item = Some(item.clone());
    }
    w.ok(World::agent(thread), command)
}

/// A draft about another project's item is shown in that project, merged
/// with a draft of a thread there; the asking thread's own project pauses
/// and holds the merged ask. Split out, the other thread's draft is held by
/// nothing that pauses it: it asks now (no project's resume would ever find
/// it), and the merged ask is asked again as its asker's project resumes.
#[test]
fn a_draft_split_out_of_an_ask_another_project_holds_asks_now() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let notes = w.outcome(&launch, "Release notes");
    let (item, _) = w.file(w.member(), item_under(&notes, "Send the notes"));
    let press = w.project("Press office");
    let role = w.role("press", |role| role.drafts_outward = true);
    let asker = w.thread_in(&press, &role, "The press release");
    let writer = w.thread_in(&launch, &role, "The announcement");
    let first = raised(&draft_about(&mut w, &asker, &item, "The notes go out on the 4th."));
    assert_eq!(first.project.as_ref(), Some(&launch), "the premise: shown in the item's project");
    w.pass(HALF_A_MINUTE);
    let joined = raised(&draft(&mut w, &writer, "The launch is on the 4th."));
    assert_eq!(joined.id, first.id, "the premise: merged across the two threads");
    pause(&mut w, &press);
    assert!(w.ask(&first.id).held.is_some(), "the premise: held by its asker's project");

    w.pass(MINUTE);
    let split = w.ok(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some("p2".into()) }));
    let Output::Split { asks } = &split.output else { panic!("{:?}", split.output) };
    let own = w.ask(&asks[0]);
    assert_eq!(own.thread.as_ref(), Some(&writer), "the premise: the writer's draft");
    assert_eq!(own.held, None, "nothing holds it: its project goes on");
    assert_eq!((own.surfaced_at, own.surfaced_rev), (Some(own.raised.at), Some(own.created_rev)), "in the Inbox now");
    assert!(events_of(&split.events, EventKind::AskHeld).is_empty(), "{:?}", split.events);
    assert!(w.ask(&first.id).held.is_some(), "what stays is held still");

    w.pass(5 * MINUTE);
    let resumed = resume(&mut w, &press);
    let ask = w.ask(&first.id);
    assert_eq!((ask.held, ask.surfaced_at, ask.surfaced_rev), (None, Some(w.now), Some(resumed.revision)));
}

/// A kept thread's draft, split out of a held merged ask (its first draft
/// is of a thread the pause holds), asks now, as the pause keeps that
/// thread going; the merged ask stays held until the project resumes.
#[test]
fn a_kept_threads_draft_split_out_of_a_held_ask_asks_now() {
    let mut w = World::new();
    let d = drafting(&mut w);
    let first = raised(&draft(&mut w, &d.writer, "The launch is on the 4th."));
    w.pass(HALF_A_MINUTE);
    let joined = raised(&draft(&mut w, &d.billing, "Your invoice is attached."));
    assert_eq!(joined.id, first.id, "the premise: merged");
    pause_keeping(&mut w, &d);
    assert!(w.ask(&first.id).held.is_some(), "the premise: the writer's ask is held");

    w.pass(MINUTE);
    let split = w.ok(w.member(), Command::AskSplit(AskSplit { ask: first.id.clone(), part: Some("p2".into()) }));
    let Output::Split { asks } = &split.output else { panic!("{:?}", split.output) };
    let own = w.ask(&asks[0]);
    assert_eq!(own.thread.as_ref(), Some(&d.billing), "the premise: the kept thread's draft");
    assert_eq!(own.held, None, "a kept thread's: asked now");
    assert_eq!((own.surfaced_at, own.surfaced_rev), (Some(own.raised.at), Some(own.created_rev)));
    assert!(events_of(&split.events, EventKind::AskHeld).is_empty(), "{:?}", split.events);
    assert!(w.ask(&first.id).held.is_some(), "what stays is held still");

    w.pass(5 * MINUTE);
    let resumed = resume(&mut w, &d.launch);
    let ask = w.ask(&first.id);
    assert_eq!((ask.held, ask.surfaced_at, ask.surfaced_rev), (None, Some(w.now), Some(resumed.revision)));
}
