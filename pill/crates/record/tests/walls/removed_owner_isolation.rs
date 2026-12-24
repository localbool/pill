//! Whose a thread is survives the removal of the thread it came from.
//!
//! - A hand-off left standing alone when its parent is removed
//!   (`run::remove_one`) keeps whose it was while the parent was there: the
//!   owner's own (marked his, `follows_assistant`, before he has a contact;
//!   tagged his after), or a contact's (tagged theirs, replying to nobody),
//!   failing closed when that contact is gone. A removed thread's own row
//!   (`gone`) keeps whose it was too, so an assistant thread replaced later
//!   is never taken for work.
//! - A workspace routine proposed in a thread of the owner's or a
//!   contact's stops when that thread is removed (never when it is only
//!   settled, nor when it was work), and what it leaves (its runs, the
//!   removed thread it was proposed in, the removed thread its last run
//!   went to) stays held from threads of work: in the record's rows, the
//!   hub's sight of routines (`held`), the guard's (`setting::Viewer::
//!   sees_routine`) and a routine's own sight (`sight::Viewer::routine`).
//!   A run started after (by hand, or turned on again) runs as whose the
//!   removed thread was, or not at all when that contact is blocked or
//!   gone. The routine is never made the assistant's own.
//!
//! `itm_01M9SWFPKQNE013M0WT3F1KJMT` (`#12030` follow-up, `#12567`).
//!
//! Run with `cargo test -p pill-record --test walls removed_owner_isolation::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::reads::{LifecycleAction, LifecyclePreflight, LifecycleTarget, ThreadsIndexArgs};
use pill_proto::*;

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";
const DANA_PHONE: &str = "+1 555 0123";
const EVE_PHONE: &str = "+1 555 0145";
const FAY_PHONE: &str = "+1 555 0167";
const WORD: &str = "lanternwick";
const CONTEXT: &str = "A thread asks so its work can go on: this ask is a test fixture.";

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

/// The owner's assistant on iMessage, a Telegram line for his contact
/// later, an open project's worker and a Home thread.
struct Desk {
    w: World,
    mine: ThreadId,
    worker: ThreadId,
    home: ThreadId,
}

fn desk() -> Desk {
    desk_in(World::new())
}

fn desk_in(mut w: World) -> Desk {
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
    w.ok(w.member(), Command::ChannelAdd(ChannelAdd { name: "telegram".into(), kind: "chat".into(), ..ChannelAdd::default() }));
    let mine = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant thread");
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Print run");
    let home = w.thread(None, "Setting up");
    for (thread, title) in [(&mine, "His assistant"), (&worker, "Print run"), (&home, "Setting up")] {
        register(&mut w, thread, title);
    }
    assert!(no_owners_contact(&w), "the premise: no owner's contact yet");
    Desk { w, mine, worker, home }
}

/// A desk on a record on disk, so a test can write a row as an older or
/// damaged record holds it. Gives the record's path and its folder.
fn desk_on_disk(name: &str) -> (Desk, std::path::PathBuf, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-removed-owner-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let desk = desk_in(World::with(pill_record::SqliteStore::open(&path).unwrap()));
    (desk, path, dir)
}

fn rewrite_thread(w: &World, path: &std::path::Path, thread: &ThreadId, change: impl FnOnce(&mut Thread)) {
    let mut row = row_of(w, thread);
    change(&mut row);
    let place = row.place.as_ref().map(|p| p.to_string());
    let conn = rusqlite::Connection::open(path).unwrap();
    let changed = conn
        .execute("UPDATE r_thread SET body = ?1, place = ?2 WHERE id = ?3", rusqlite::params![serde_json::to_string(&row).unwrap(), place, thread.as_str()])
        .unwrap();
    assert_eq!(changed, 1, "{thread} rewritten");
}

fn rewrite_routine(w: &World, path: &std::path::Path, routine: &RoutineId, change: impl FnOnce(&mut Routine)) {
    let mut row = routine_of(w, routine);
    change(&mut row);
    let conn = rusqlite::Connection::open(path).unwrap();
    let changed = conn.execute("UPDATE r_routine SET body = ?1 WHERE id = ?2", rusqlite::params![serde_json::to_string(&row).unwrap(), routine.as_str()]).unwrap();
    assert_eq!(changed, 1, "{routine} rewritten");
}

fn no_owners_contact(w: &World) -> bool {
    w.store.all::<Contact>().unwrap().iter().all(|c| c.tier() != Tier::Owner)
}

fn register(w: &mut World, thread: &ThreadId, title: &str) {
    w.ok(
        w.member(),
        Command::ThreadRegister(ThreadRegister {
            thread: Some(thread.clone()),
            title: title.into(),
            short_desc: format!("{title}, by {WORD} light."),
            focus_paths: Some(Vec::new()),
            lineage_note: None,
            reason: None,
            expect_revision: None,
        }),
    );
}

/// A thread the member starts under `parent`, outside any project.
fn under(w: &mut World, parent: &ThreadId, title: &str, parent_as: ParentAs) -> ThreadId {
    let mut create = new_thread(None, title);
    create.parent = Some(ThreadParent { thread: parent.clone(), parent_as });
    create.origin = Some(ThreadOrigin::Thread { thread: parent.clone() });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

fn row_of(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap_or_else(|| panic!("{thread} is there"))
}

/// A removed thread's row, as the record keeps it (`gone`).
fn gone_row(w: &World, thread: &ThreadId) -> Thread {
    assert!(w.store.find::<Thread>(thread.as_str()).unwrap().is_none(), "the premise: {thread} is removed");
    w.store.find_any_thread(thread.as_str()).unwrap().unwrap_or_else(|| panic!("{thread} is kept as removed"))
}

fn routine_of(w: &World, routine: &RoutineId) -> Routine {
    w.store.find::<Routine>(routine.as_str()).unwrap().unwrap_or_else(|| panic!("{routine} is there"))
}

fn remove(w: &mut World, thread: &ThreadId) {
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: thread.clone() }.into()));
}

fn index_of(w: &World, by: &ThreadId) -> Vec<ThreadId> {
    let args = ThreadsIndexArgs { all_projects: true, limit: 200, ..ThreadsIndexArgs::default() };
    let found = w.store.threads_index(&World::agent(by), &args, w.now).unwrap_or_else(|why| panic!("{by}: {why}"));
    found.threads.into_iter().map(|e| e.thread).collect()
}

/// A thread of work is given `theirs` nowhere: not in the record's rows
/// (a scan of every thread, `Owners::scan`), not by the threads index, not
/// by Memory's search, and not by Memory's gate on it by name (a point
/// read, `Owners::of`).
fn kept_from(w: &World, reader: &ThreadId, theirs: &ThreadId, what: &str) {
    assert!(w.store.assistant_held_from(reader).unwrap().contains(theirs), "{what}: {reader} is given {theirs} in the record's rows");
    assert!(!index_of(w, reader).contains(theirs), "{what}: {reader} is given {theirs} by the index");
    let found = w.store.registry_search(&World::agent(reader), WORD, &RecallFilter::default(), 100).unwrap();
    assert!(found.iter().all(|h| &h.thread != theirs), "{what}: {reader} finds {theirs} in Memory");
    assert!(!w.store.recall_passes(&World::agent(reader), theirs, &RecallFilter::default()).unwrap(), "{what}: {reader} may read {theirs} by name");
}

/// A contact on the iMessage line and their own conversation, opened by
/// their first message.
fn contact(w: &mut World, name: &str, phone: &str, seq: Millis) -> (ContactId, ThreadId) {
    let id: ContactId = made(&w.ok(
        w.member(),
        Command::ContactAdd(ContactAdd {
            id: None,
            name: name.into(),
            addresses: vec![Address { channel: "iMessage".into(), address: phone.into(), kind: Some("phone".into()) }],
            place: None,
            projects: Vec::new(),
        }),
    ));
    let landed = w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", phone), format!("Hi, it's {name}"), seq))).unwrap();
    let conversation: ThreadId = events_of(&landed.events, EventKind::ChannelReceived)[0].detail["thread"].as_str().unwrap().parse().unwrap();
    let row = row_of(w, &conversation);
    assert!(row.contact_conversation(), "{name}'s own conversation");
    assert_eq!(row.assistant.as_ref().map(|t| &t.contact_id), Some(&id), "{name}'s own conversation is theirs");
    (id, conversation)
}

/// The owner's own contact, on Telegram.
fn owners_contact(w: &mut World) -> ContactId {
    w.ok(w.member(), Command::AssistantContactAddOwnerLine(OwnerLineAdd { line: "telegram".into(), handle: "@alex_r".into() }));
    w.store.all::<Contact>().unwrap().into_iter().find(|c| c.tier() == Tier::Owner).expect("his contact").id
}

fn raise(title: &str) -> Command {
    Command::AskRaise(AskRaise {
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
        parts: vec![NewPart {
            id: None,
            spec: PartSpec::Text { question: title.into(), multiline: false, initial: String::new(), placeholder: String::new() },
            required: true,
            recommended: None,
            on: None,
            blocks: Vec::new(),
            when: None,
        }],
        together: false,
        brief: pill_proto::ask::Brief { context: CONTEXT.into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

/// A workspace routine proposed in `thread`, its proposal accepted there.
fn proposed_from(w: &mut World, thread: &ThreadId, name: &str) -> RoutineId {
    let proposal = RoutineCreate {
        id: None,
        scope: Scope::Workspace,
        name: name.into(),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Manual,
        does: RoutineDoes::Turn { text: "Check the gate".into(), thread: None, role: None, to: RoutineTarget::NewThread, model: None, harness: None, effort: None, speed: None },
        settings: RoutineSettings::default(),
        gate: None,
    };
    let applied = w.ok(World::agent(thread), Command::RoutinePropose(proposal));
    let Output::Raised { ask } = &applied.output else { panic!("a proposal is asked: {:?}", applied.output) };
    let answerer = match &w.ask(&ask.id).for_hive {
        Some(top) => World::agent(top),
        None => w.member(),
    };
    w.ok(answerer, Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id.clone(), part: "p1".into(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None }));
    let routine = w.store.all::<Routine>().unwrap().into_iter().find(|r| r.name == name).expect("accepted");
    assert_eq!((routine.assistant.as_ref(), routine.proposed_in.as_ref()), (None, Some(thread)), "the premise: no assistant owner, proposed there");
    assert_eq!(routine.state, RoutineState::On, "the premise: on");
    routine.id
}

/// A run of a routine started by hand (`asked`): the hub opens it.
fn run_started(w: &mut World, routine: &RoutineId) {
    w.pass(2 * MINUTE);
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
}

/// A run of a routine, by hand: the thread it opens for itself.
fn routine_run(w: &mut World, routine: &RoutineId, title: &str) -> ThreadId {
    run_started(w, routine);
    made(&w.ok(Actor::Routine { routine: routine.clone() }, Command::ThreadCreate(new_thread(None, title))))
}

/// The routine's open run, ended.
fn end_run(w: &mut World, routine: &RoutineId) {
    let run = routine_of(w, routine).running.expect("a run is open").run;
    w.hub(Command::HubRunEnded(RunEnd { run, result: RunResult::Ok, counts: RunCounts::default(), summary: String::new(), error: None, items: Vec::new(), position: None })).unwrap();
}

fn removal_of(thread: &ThreadId) -> LifecyclePreflight {
    LifecyclePreflight { action: LifecycleAction::Remove, target: LifecycleTarget::Thread { thread: thread.clone() } }
}

/// The routines removing `thread` would stop, as a caller reads them that
/// is held from what the hub's sight holds from `reader`
/// (`hub::Sight::sees_routine`, by `held`); `None`: the member.
fn stops_seen_by(w: &World, thread: &ThreadId, reader: Option<&ThreadId>) -> Vec<String> {
    let held = match reader {
        Some(reader) => w.store.assistant_held_from(reader).unwrap(),
        None => Default::default(),
    };
    let sees = |r: &Routine| ![&r.last_thread, &r.proposed_in].into_iter().flatten().any(|t| held.contains(t));
    let sees_thread = |t: &ThreadId| !held.contains(t);
    w.store.what_stops(&removal_of(thread), &sees, &sees_thread).unwrap().routines.into_iter().map(|s| s.id).collect()
}

// ---------------------------------------------------------------- Gap 1

/// A hand-off of a helper of the owner's assistant, left standing alone
/// before he has a contact, is still his: marked his (`follows_assistant`,
/// following no model) and held from threads of work, and tagged his once
/// he has a contact. The removed helper's own row is marked his too.
#[test]
fn an_owners_handoff_left_alone_before_his_contact_stays_his() {
    let Desk { mut w, mine, worker, home } = desk();
    let errand = under(&mut w, &mine, "His errand", ParentAs::Helper);
    let after = under(&mut w, &errand, "After his errand", ParentAs::Handoff);
    register(&mut w, &after, "After his errand");
    assert!(w.store.assistant_is_owners(&row_of(&w, &after)).unwrap(), "the premise: his while its parent is there");
    remove(&mut w, &errand);

    let row = row_of(&w, &after);
    assert_eq!(row.parent, None, "the premise: the hand-off stands alone");
    assert_eq!((row.assistant.as_ref(), row.follows_assistant), (None, Some(false)), "marked his, following no model: {row:?}");
    assert!(w.store.assistant_is_owners(&row).unwrap(), "his own, standing alone");
    for reader in [&worker, &home] {
        kept_from(&w, reader, &after, "his hand-off, alone");
    }
    assert!(w.store.assistant_held_from(&after).unwrap().is_empty(), "it reads his own still");
    let gone = gone_row(&w, &errand);
    assert_eq!((gone.assistant.as_ref(), gone.follows_assistant), (None, Some(false)), "the removed helper's row is marked his: {gone:?}");

    let you = owners_contact(&mut w);
    let tag = row_of(&w, &after).assistant.expect("tagged his once he has a contact");
    assert_eq!((tag.contact_id, tag.contact_tier), (you, Tier::Owner));
    for reader in [&worker, &home] {
        kept_from(&w, reader, &after, "his hand-off, tagged");
    }
}

/// With his contact there, a hand-off of his helper is tagged his as it is
/// made, and stays tagged his once its parent is removed.
#[test]
fn an_owners_handoff_left_alone_after_his_contact_stays_tagged_his() {
    let Desk { mut w, mine, worker, home } = desk();
    let you = owners_contact(&mut w);
    let errand = under(&mut w, &mine, "His errand", ParentAs::Helper);
    let after = under(&mut w, &errand, "After his errand", ParentAs::Handoff);
    register(&mut w, &after, "After his errand");
    remove(&mut w, &errand);
    let row = row_of(&w, &after);
    assert_eq!(row.parent, None, "the premise: the hand-off stands alone");
    let tag = row.assistant.clone().expect("tagged his");
    assert_eq!((tag.contact_id, tag.contact_tier), (you, Tier::Owner));
    for reader in [&worker, &home] {
        kept_from(&w, reader, &after, "his tagged hand-off, alone");
    }
}

/// A hand-off of a contact's conversation, left alone when the
/// conversation is removed, is still theirs: tagged with them, replying to
/// nobody on any line, held from threads of work and from another
/// contact's conversation, and refused what a contact's conversation is.
#[test]
fn a_contacts_handoff_left_alone_stays_theirs_and_replies_to_nobody() {
    let (Desk { mut w, worker, home, .. }, path, dir) = desk_on_disk("contact-handoff");
    let (dana_id, dana) = contact(&mut w, "Dana", DANA_PHONE, 2);
    let (_, eve) = contact(&mut w, "Eve", EVE_PHONE, 3);
    let after = under(&mut w, &dana, "After Dana's ask", ParentAs::Handoff);
    register(&mut w, &after, "After Dana's ask");
    let reply = ReplyOn { channel: "iMessage".into(), to: at("phone", DANA_PHONE), last_id: None };
    rewrite_thread(&w, &path, &after, |row| {
        row.reply_on = Some(reply.clone());
        row.turn_reply_on = Some(reply.clone());
    });
    assert!(row_of(&w, &after).assistant.is_none(), "the premise: untagged, theirs by its parent");
    remove(&mut w, &dana);

    let row = row_of(&w, &after);
    assert_eq!(row.parent, None, "the premise: the hand-off stands alone");
    let tag = row.assistant.clone().expect("tagged theirs");
    assert_eq!(tag.contact_id, dana_id, "tagged Dana's");
    assert_ne!(tag.contact_tier, Tier::Owner);
    assert!(row.contact_conversation(), "a contact's conversation");
    assert_eq!((row.reply_on.as_ref(), row.turn_reply_on.as_ref()), (None, None), "it replies to nobody");
    assert!(!w.store.assistant_is_owners(&row).unwrap(), "never his");
    for reader in [&worker, &home] {
        kept_from(&w, reader, &after, "Dana's hand-off, alone");
    }
    assert!(w.store.assistant_held_from(&eve).unwrap().contains(&after), "Eve's conversation is given Dana's");
    let refused = w.refused(World::agent(&after), raise("Which one?"));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "a contact's conversation raises no ask: {refused:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Hand-offs of hand-offs keep whose they were as each parent goes in
/// turn: the owner's chain stays his, a contact's chain theirs.
#[test]
fn chains_of_handoffs_keep_whose_they_were() {
    let Desk { mut w, mine, worker, home } = desk();
    let errand = under(&mut w, &mine, "His errand", ParentAs::Helper);
    let first = under(&mut w, &errand, "His first", ParentAs::Handoff);
    let second = under(&mut w, &first, "His second", ParentAs::Handoff);
    let (dana_id, dana) = contact(&mut w, "Dana", DANA_PHONE, 2);
    let hers = under(&mut w, &dana, "Dana's first", ParentAs::Handoff);
    let hers_next = under(&mut w, &hers, "Dana's second", ParentAs::Handoff);
    for (thread, title) in [(&first, "His first"), (&second, "His second"), (&hers, "Dana's first"), (&hers_next, "Dana's second")] {
        register(&mut w, thread, title);
    }

    remove(&mut w, &errand);
    remove(&mut w, &dana);
    for his in [&first, &second] {
        assert!(w.store.assistant_is_owners(&row_of(&w, his)).unwrap(), "{his}: his, its chain's top removed");
        for reader in [&worker, &home] {
            kept_from(&w, reader, his, "his chain");
        }
    }
    assert_eq!(row_of(&w, &hers).assistant.map(|t| t.contact_id), Some(dana_id.clone()), "Dana's first, tagged hers");
    for theirs in [&hers, &hers_next] {
        assert!(!w.store.assistant_is_owners(&row_of(&w, theirs)).unwrap(), "{theirs}: never his");
        for reader in [&worker, &home] {
            kept_from(&w, reader, theirs, "Dana's chain");
        }
    }

    // The middle of each chain removed in turn: the last stands alone.
    remove(&mut w, &first);
    remove(&mut w, &hers);
    let row = row_of(&w, &second);
    assert_eq!((row.parent.as_ref(), row.follows_assistant), (None, Some(false)), "his second, alone and marked his: {row:?}");
    let row = row_of(&w, &hers_next);
    assert_eq!(row.parent, None, "Dana's second, alone");
    assert_eq!(row.assistant.map(|t| t.contact_id), Some(dana_id), "Dana's second, tagged hers");
    for reader in [&worker, &home] {
        kept_from(&w, reader, &second, "his last, alone");
        kept_from(&w, reader, &hers_next, "Dana's last, alone");
    }
}

/// A hand-off of a conversation whose contact was removed fails closed:
/// tagged with the contact it was, storing and reading no memory, as no
/// agent, run nowhere and replying to nobody; and so for a conversation a
/// channel opened with no tag (theirs by its origin alone).
#[test]
fn a_handoff_of_a_removed_contacts_conversation_fails_closed() {
    let (Desk { mut w, worker, home, .. }, path, dir) = desk_on_disk("removed-contact");
    let place = w.place("Guests", 1);
    let (dana_id, dana) = contact(&mut w, "Dana", DANA_PHONE, 2);
    let (fay_id, fay) = contact(&mut w, "Fay", FAY_PHONE, 3);
    let dana_tag = row_of(&w, &dana).assistant.expect("Dana's tag");
    // Fay's conversation as a channel opened it, with no tag.
    rewrite_thread(&w, &path, &fay, |row| row.assistant = None);
    assert!(matches!(row_of(&w, &fay).origin, ThreadOrigin::Channel { .. }), "the premise: a channel opened Fay's");
    let reply = |phone: &str| ReplyOn { channel: "iMessage".into(), to: at("phone", phone), last_id: None };
    let mut afters = Vec::new();
    for (parent, phone, title) in [(&dana, DANA_PHONE, "After Dana's ask"), (&fay, FAY_PHONE, "After Fay's ask")] {
        let after = under(&mut w, parent, title, ParentAs::Handoff);
        register(&mut w, &after, title);
        rewrite_thread(&w, &path, &after, |row| {
            row.place = Some(place.clone());
            row.pinned_place = Some(place.clone());
            row.reply_on = Some(reply(phone));
            row.turn_reply_on = Some(reply(phone));
        });
        afters.push(after);
    }
    for (contact, conversation) in [(&dana_id, &dana), (&fay_id, &fay)] {
        w.ok(w.member(), Command::ContactRemove(OnContact { contact: contact.clone() }));
        remove(&mut w, conversation);
    }

    for (after, contact, tier, line) in [(&afters[0], &dana_id, dana_tag.contact_tier, dana_tag.line.as_str()), (&afters[1], &fay_id, Tier::ReadOnly, "iMessage")] {
        let row = row_of(&w, after);
        assert_eq!(row.parent, None, "the premise: the hand-off stands alone");
        let tag = row.assistant.clone().unwrap_or_else(|| panic!("{after}: tagged with the contact it was"));
        assert_eq!((&tag.contact_id, tag.contact_tier, tag.line.as_str()), (contact, tier, line), "{after}");
        assert_eq!((tag.agent, tag.stored, tag.reads), (false, false, false), "{after}: no agent, no memory");
        assert_eq!((row.runs_at.as_ref(), row.place.as_ref(), row.pinned_place.as_ref()), (None, None, None), "{after}: run nowhere");
        assert!(row.target.is_none(), "{after}: no target of its own");
        assert_eq!((row.reply_on.as_ref(), row.turn_reply_on.as_ref()), (None, None), "{after}: replies to nobody");
        assert!(!w.store.assistant_is_owners(&row).unwrap(), "{after}: never his");
        for reader in [&worker, &home] {
            kept_from(&w, reader, after, "a removed contact's hand-off");
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// An assistant thread of his kept with no mark (as Part 13's personal
/// channel move kept one), removed and then replaced by a new one, is
/// still his by its own removed row, and so is a helper removed with it:
/// neither is taken for work once the workspace names another.
#[test]
fn a_removed_assistant_thread_stays_his_once_another_takes_its_place() {
    let (Desk { mut w, mine, home, .. }, path, dir) = desk_on_disk("replaced-assistant");
    let errand = under(&mut w, &mine, "His errand", ParentAs::Helper);
    rewrite_thread(&w, &path, &mine, |row| row.follows_assistant = None);
    let row = row_of(&w, &mine);
    assert_eq!((row.assistant.as_ref(), row.follows_assistant, row.project.as_ref()), (None, None, None), "the premise: his by the workspace alone");
    remove(&mut w, &mine);
    w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", OWNER_PHONE), "Are you there?", 9))).unwrap();
    let now = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("a new assistant thread");
    assert_ne!(now, mine, "the premise: another takes its place");

    for gone in [&mine, &errand] {
        let row = gone_row(&w, gone);
        assert!(w.store.assistant_is_owners(&row).unwrap(), "{gone}: his by its own removed row: {row:?}");
    }
    let seen = w.store.sees_thread_ids(&World::agent(&home), &[mine.clone(), errand.clone()]).unwrap();
    assert!(seen.is_empty(), "a Home thread is given his removed threads: {seen:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The control: a hand-off of a Home thread left alone is work, as it
/// always was: no tag, no mark, given to threads of work.
#[test]
fn a_handoff_of_work_left_alone_stays_work() {
    let Desk { mut w, worker, home, .. } = desk();
    let tidying = w.thread(None, "Tidying");
    let after = under(&mut w, &tidying, "After tidying", ParentAs::Handoff);
    register(&mut w, &after, "After tidying");
    remove(&mut w, &tidying);
    let row = row_of(&w, &after);
    assert_eq!((row.parent.as_ref(), row.assistant.as_ref(), row.follows_assistant), (None, None, None), "work stays work: {row:?}");
    assert!(!w.store.assistant_is_owners(&row).unwrap());
    for reader in [&worker, &home] {
        assert!(!w.store.assistant_held_from(reader).unwrap().contains(&after), "held from {reader}");
        assert!(w.store.recall_passes(&World::agent(reader), &after, &RecallFilter::default()).unwrap(), "{reader} may not read it");
    }
    let gone = gone_row(&w, &tidying);
    assert_eq!((gone.assistant.as_ref(), gone.follows_assistant), (None, None), "a removed thread of work is never marked his");
}

// ---------------------------------------------------------------- Gap 2

/// A workspace routine proposed in a helper of his assistant stops when
/// that helper is removed, as the preflight says to whom may read it (and
/// not to a thread of work); what it leaves stays his: its run, the
/// removed helper and the removed thread its last run went to are held
/// from threads of work, by the record's rows and the hub's sight, the
/// guard's and its own; a run by hand, or once it is turned on again, is
/// tagged his. It is never made the assistant's own.
#[test]
fn removing_his_proposing_thread_stops_the_routine_and_keeps_what_it_left_his() {
    let (Desk { mut w, mine, worker, home }, path, dir) = desk_on_disk("his-proposing-thread");
    let errand = under(&mut w, &mine, "His errand", ParentAs::Helper);
    let routine = proposed_from(&mut w, &errand, "Gate check");
    let run = routine_run(&mut w, &routine, "Gate check run");
    register(&mut w, &run, "Gate check run");
    end_run(&mut w, &routine);
    assert!(row_of(&w, &run).assistant.is_none(), "the premise: untagged, his by the thread it was proposed in");

    let id = routine.to_string();
    assert!(stops_seen_by(&w, &errand, None).contains(&id), "the preflight names the routine to the member");
    assert!(stops_seen_by(&w, &errand, Some(&mine)).contains(&id), "the preflight names the routine to his assistant");
    assert!(!stops_seen_by(&w, &errand, Some(&worker)).contains(&id), "the preflight names his routine to a thread of work");
    remove(&mut w, &errand);

    let row = routine_of(&w, &routine);
    assert_eq!(row.state, RoutineState::Off, "stopped with the thread it was proposed in");
    assert!(row.assistant.is_none(), "never made the assistant's own");
    assert!(w.store.assistant_is_owners(&row_of(&w, &run)).unwrap(), "its run is his still");
    for reader in [&worker, &home] {
        kept_from(&w, reader, &run, "its run, its proposing thread removed");
        assert!(w.store.assistant_held_from(reader).unwrap().contains(&errand), "{reader}: the hub's sight is given the removed proposing thread");
    }
    assert!(w.store.assistant_held_from_work().unwrap().contains(&errand), "work that is no thread is given the removed proposing thread");
    let refused = w.refused(World::agent(&worker), Command::RoutineRunNow(OnRoutine { routine: routine.clone() }));
    assert!(matches!(refused, Rejected::NotFound { .. }), "a thread of work is told his routine is there: {refused:?}");
    assert!(w.store.routine_may_file_to(&row, &mine, w.now).unwrap(), "his routine reaches his assistant still");
    assert!(w.store.routine_may_file_to(&row, &worker, w.now).unwrap(), "and work");

    // The thread its last run went to, removed too.
    rewrite_routine(&w, &path, &routine, |r| r.last_thread = Some(run.clone()));
    remove(&mut w, &run);
    for reader in [&worker, &home] {
        assert!(w.store.assistant_held_from(reader).unwrap().contains(&run), "{reader}: the hub's sight is given the removed last run");
    }
    assert!(w.store.assistant_held_from_work().unwrap().contains(&run), "work that is no thread is given the removed last run");
    let refused = w.refused(World::agent(&home), Command::RoutineRunNow(OnRoutine { routine: routine.clone() }));
    assert!(matches!(refused, Rejected::NotFound { .. }), "a Home thread is told his routine is there: {refused:?}");

    // Run by hand, and turned on again: his.
    let you = owners_contact(&mut w);
    let by_hand = routine_run(&mut w, &routine, "Gate check by hand");
    let tag = row_of(&w, &by_hand).assistant.expect("a run by hand is tagged his");
    assert_eq!((tag.contact_id, tag.contact_tier), (you.clone(), Tier::Owner));
    end_run(&mut w, &routine);
    w.ok(w.member(), Command::RoutineTurnOn(OnRoutine { routine: routine.clone() }));
    let again = routine_run(&mut w, &routine, "Gate check again");
    let tag = row_of(&w, &again).assistant.expect("a run once on again is tagged his");
    assert_eq!((tag.contact_id, tag.contact_tier), (you, Tier::Owner));
    for reader in [&worker, &home] {
        kept_from(&w, reader, &by_hand, "a run by hand");
        kept_from(&w, reader, &again, "a run once on again");
    }
    end_run(&mut w, &routine);
    assert!(routine_of(&w, &routine).assistant.is_none(), "never made the assistant's own");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A workspace routine proposed in a contact's conversation stops when the
/// conversation is removed; a run of it after (by hand, or once on again)
/// runs as theirs: tagged with them, outside any project, held from work
/// and from another contact; none runs once they are blocked or gone.
#[test]
fn removing_a_contacts_proposing_thread_stops_the_routine_and_its_runs_stay_theirs() {
    let (Desk { mut w, mine, worker, home }, path, dir) = desk_on_disk("contact-proposing-thread");
    let (dana_id, dana) = contact(&mut w, "Dana", DANA_PHONE, 2);
    let (_, eve) = contact(&mut w, "Eve", EVE_PHONE, 3);
    let errands = w.thread(None, "Errands");
    let routine = proposed_from(&mut w, &errands, "Dana's reminder");
    // As a record holds one proposed in her conversation.
    rewrite_routine(&w, &path, &routine, |r| r.proposed_in = Some(dana.clone()));

    let id = routine.to_string();
    assert!(stops_seen_by(&w, &dana, None).contains(&id), "the preflight names the routine to the member");
    assert!(!stops_seen_by(&w, &dana, Some(&worker)).contains(&id), "the preflight names Dana's routine to a thread of work");
    remove(&mut w, &dana);
    let row = routine_of(&w, &routine);
    assert_eq!(row.state, RoutineState::Off, "stopped with the conversation it was proposed in");
    assert!(row.assistant.is_none(), "never made the assistant's own");
    for reader in [&worker, &home] {
        assert!(w.store.assistant_held_from(reader).unwrap().contains(&dana), "{reader}: the hub's sight is given Dana's removed conversation");
    }
    let refused = w.refused(World::agent(&worker), Command::RoutineRunNow(OnRoutine { routine: routine.clone() }));
    assert!(matches!(refused, Rejected::NotFound { .. }), "a thread of work is told Dana's routine is there: {refused:?}");
    assert!(!w.store.routine_may_file_to(&row, &mine, w.now).unwrap(), "Dana's routine reaches his assistant");

    for (title, turn_on) in [("Dana's reminder by hand", false), ("Dana's reminder again", true)] {
        if turn_on {
            w.ok(w.member(), Command::RoutineTurnOn(OnRoutine { routine: routine.clone() }));
        }
        let run = routine_run(&mut w, &routine, title);
        register(&mut w, &run, title);
        let row = row_of(&w, &run);
        let tag = row.assistant.clone().unwrap_or_else(|| panic!("{title}: tagged Dana's"));
        assert_eq!(tag.contact_id, dana_id, "{title}");
        assert!(row.contact_conversation() && row.project.is_none(), "{title}: hers, outside any project");
        assert!(!w.store.assistant_is_owners(&row).unwrap(), "{title}: never his");
        for reader in [&worker, &home] {
            kept_from(&w, reader, &run, title);
        }
        assert!(w.store.assistant_held_from(&eve).unwrap().contains(&run), "{title}: Eve's conversation is given Dana's");
        end_run(&mut w, &routine);
    }

    // Blocked, then gone: no run starts at all.
    w.ok(w.member(), Command::AssistantContactBlock(ContactBlock { contact: Some(dana_id.clone()), request: None }));
    run_started(&mut w, &routine);
    let refused = w.refused(Actor::Routine { routine: routine.clone() }, Command::ThreadCreate(new_thread(None, "Dana's reminder, blocked")));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "a run of a blocked contact's: {refused:?}");
    end_run(&mut w, &routine);
    w.ok(w.member(), Command::ContactRemove(OnContact { contact: dana_id }));
    run_started(&mut w, &routine);
    let refused = w.refused(Actor::Routine { routine: routine.clone() }, Command::ThreadCreate(new_thread(None, "Dana's reminder, gone")));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "a run of a removed contact's: {refused:?}");
    end_run(&mut w, &routine);
    assert!(routine_of(&w, &routine).assistant.is_none(), "never made the assistant's own");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The controls: a workspace routine proposed in a thread of work goes on
/// when that thread is removed, and one proposed in his helper goes on
/// when the helper is only settled.
#[test]
fn removing_work_or_settling_his_proposing_thread_stops_nothing() {
    let Desk { mut w, mine, worker, .. } = desk();
    let tidying = w.thread(None, "Tidying");
    let work = proposed_from(&mut w, &tidying, "Tidy check");
    assert!(!stops_seen_by(&w, &tidying, None).contains(&work.to_string()), "the preflight names work's routine");
    remove(&mut w, &tidying);
    assert_eq!(routine_of(&w, &work).state, RoutineState::On, "work's routine goes on");
    let refused = w.send(World::agent(&worker), Command::RoutineRunNow(OnRoutine { routine: work.clone() }));
    assert!(!matches!(refused, Err(Rejected::NotFound { .. })), "work's routine is hidden from work: {refused:?}");

    let errand = under(&mut w, &mine, "His errand", ParentAs::Helper);
    let his = proposed_from(&mut w, &errand, "His check");
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: errand.clone() }));
    let row = routine_of(&w, &his);
    assert_eq!(row.state, RoutineState::On, "settling the thread it was proposed in stops nothing");
    assert!(row.assistant.is_none());
}

/// Removing a routine leaves its runs whose they were (`#12567` P2-3):
/// read as the record keeps it, removed or not (`Owners::routine`), a run
/// of his assistant routine made before he had a contact (untagged), and
/// one of a workspace routine proposed in his helper, stay his and held
/// from threads of work; neither is taken for work for its routine being
/// gone.
#[test]
fn removing_a_routine_leaves_its_untagged_runs_his() {
    let (Desk { mut w, mine, worker, home }, path, dir) = desk_on_disk("removed-routine");
    let errand = under(&mut w, &mine, "His errand", ParentAs::Helper);
    let proposed = proposed_from(&mut w, &errand, "Gate check");
    // His own assistant routine, as the record holds one.
    let errands = w.thread(None, "Errands");
    let assistants = proposed_from(&mut w, &errands, "His reminder");
    rewrite_routine(&w, &path, &assistants, |r| {
        r.assistant = Some(RoutineOwner { contact: None, line: None });
        r.proposed_in = None;
    });
    let mut runs = Vec::new();
    for (routine, title) in [(&proposed, "Gate check run"), (&assistants, "His reminder run")] {
        let run = routine_run(&mut w, routine, title);
        register(&mut w, &run, title);
        end_run(&mut w, routine);
        let row = row_of(&w, &run);
        assert!(row.assistant.is_none() && row.parent.is_none(), "the premise: {title} is untagged, his by its routine alone: {row:?}");
        assert!(w.store.assistant_is_owners(&row).unwrap(), "the premise: {title} is his");
        runs.push(run);
    }
    assert!(no_owners_contact(&w), "the premise: no owner's contact yet");

    for routine in [&proposed, &assistants] {
        w.ok(w.member(), Command::RoutineRemove(OnRoutine { routine: routine.clone() }));
        assert!(w.store.find::<Routine>(routine.as_str()).unwrap().is_none(), "the premise: {routine} is removed");
    }
    for run in &runs {
        assert!(w.store.assistant_is_owners(&row_of(&w, run)).unwrap(), "{run}: his, its routine removed");
        for reader in [&worker, &home] {
            kept_from(&w, reader, run, "a run of a removed routine of his");
        }
        assert!(w.store.assistant_held_from_work().unwrap().contains(run), "{run}: given to work that is no thread");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// Archiving a project stops no workspace routine proposed in a thread of
/// his or a contact's that was moved into it (`#12567` P2-2): the thread
/// is still there to tell whose the routine is, and the archive's
/// preflight names none of them. Only removing the thread stops them.
#[test]
fn archiving_a_project_stops_no_routine_proposed_in_his_or_a_contacts_thread_moved_into_it() {
    let (Desk { mut w, mine, .. }, path, dir) = desk_on_disk("archived-project");
    let (_, dana) = contact(&mut w, "Dana", DANA_PHONE, 2);
    let errands = w.thread(None, "Errands");
    let mut routines = Vec::new();
    for (thread, name) in [(&mine, "His check"), (&dana, "Dana's reminder")] {
        let routine = proposed_from(&mut w, &errands, name);
        // As a record holds one proposed in his or her conversation.
        rewrite_routine(&w, &path, &routine, |r| r.proposed_in = Some(thread.clone()));
        routines.push(routine);
    }
    let vault = w.project("Vault");
    for thread in [&mine, &dana] {
        w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: Some(vault.clone()) }));
        assert_eq!(row_of(&w, thread).project.as_ref(), Some(&vault), "the premise: {thread} is in the project");
    }
    let archive = LifecyclePreflight { action: LifecycleAction::Archive, target: LifecycleTarget::Project { project: vault.clone() } };
    let named: Vec<String> = w.store.what_stops(&archive, &|_: &Routine| true, &|_: &ThreadId| true).unwrap().routines.into_iter().map(|s| s.id).collect();
    for routine in &routines {
        assert!(!named.contains(&routine.to_string()), "the archive's preflight names {routine}");
    }
    w.ok(w.member(), Command::ProjectArchive(OnProject { project: vault.clone() }));
    for routine in &routines {
        let row = routine_of(&w, routine);
        assert_eq!(row.state, RoutineState::On, "{routine}: archiving the project its proposing thread was moved into stops nothing");
        assert!(row.assistant.is_none(), "never made the assistant's own");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// Settling a contact's conversation a workspace routine was proposed in
/// stops nothing: only removing it does.
#[test]
fn settling_a_contacts_proposing_thread_stops_nothing() {
    let (Desk { mut w, .. }, path, dir) = desk_on_disk("settled-contact");
    let (_, dana) = contact(&mut w, "Dana", DANA_PHONE, 2);
    let errands = w.thread(None, "Errands");
    let routine = proposed_from(&mut w, &errands, "Dana's reminder");
    rewrite_routine(&w, &path, &routine, |r| r.proposed_in = Some(dana.clone()));
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: dana.clone() }));
    let row = routine_of(&w, &routine);
    assert_eq!(row.state, RoutineState::On, "settling the conversation it was proposed in stops nothing");
    assert!(row.assistant.is_none(), "never made the assistant's own");
    let _ = std::fs::remove_dir_all(&dir);
}

/// What is held from work that is no thread (`held_from_page_scope`) keeps
/// a contact's removed threads a routine names: the conversation it was
/// proposed in and the thread its last run went to, both removed, as the
/// hub's sight of a thread of work keeps them (`held_threads`).
#[test]
fn a_contacts_removed_proposing_and_last_threads_stay_held_from_work() {
    let (Desk { mut w, worker, home, .. }, path, dir) = desk_on_disk("contact-held-scope");
    let (dana_id, dana) = contact(&mut w, "Dana", DANA_PHONE, 2);
    let errands = w.thread(None, "Errands");
    let routine = proposed_from(&mut w, &errands, "Dana's reminder");
    rewrite_routine(&w, &path, &routine, |r| r.proposed_in = Some(dana.clone()));
    let run = routine_run(&mut w, &routine, "Dana's reminder run");
    end_run(&mut w, &routine);
    assert_eq!(row_of(&w, &run).assistant.map(|t| t.contact_id), Some(dana_id), "the premise: her run is tagged hers");
    rewrite_routine(&w, &path, &routine, |r| r.last_thread = Some(run.clone()));
    remove(&mut w, &dana);
    remove(&mut w, &run);
    let row = routine_of(&w, &routine);
    assert_eq!((row.proposed_in.as_ref(), row.last_thread.as_ref()), (Some(&dana), Some(&run)), "the premise: the routine names both");
    let scope = w.store.assistant_held_from_work().unwrap();
    for gone in [&dana, &run] {
        gone_row(&w, gone);
        assert!(scope.contains(gone), "work that is no thread is given {gone}, removed");
        for reader in [&worker, &home] {
            assert!(w.store.assistant_held_from(reader).unwrap().contains(gone), "{reader}: the hub's sight is given {gone}, removed");
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A contact's conversation, and the owner's assistant thread, moved into a
/// project archived since run no turn: what each writes next goes to a new
/// one that does, never into a thread nobody will answer from.
#[test]
fn a_message_for_a_conversation_in_an_archived_project_opens_a_new_one() {
    let Desk { mut w, mine, .. } = desk();
    let (_, dana) = contact(&mut w, "Dana", DANA_PHONE, 2);
    let vault = w.project("Vault");
    for thread in [&mine, &dana] {
        w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: Some(vault.clone()) }));
    }
    let lands = |w: &mut World, phone: &str, text: &str, seq: Millis| -> ThreadId {
        let landed = w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", phone), text.to_owned(), seq))).unwrap();
        events_of(&landed.events, EventKind::ChannelReceived)[0].detail["thread"].as_str().unwrap().parse().unwrap()
    };
    assert_eq!(lands(&mut w, DANA_PHONE, "Are you there?", 3), dana, "the premise: her conversation while the project lives");
    assert_eq!(lands(&mut w, OWNER_PHONE, "Morning", 4), mine, "the premise: his assistant while the project lives");
    w.ok(w.member(), Command::ProjectArchive(OnProject { project: vault.clone() }));
    let hers = lands(&mut w, DANA_PHONE, "Still there?", 5);
    let his = lands(&mut w, OWNER_PHONE, "Anything new?", 6);
    for (old, new) in [(&dana, &hers), (&mine, &his)] {
        assert_ne!(old, new);
        let row = row_of(&w, new);
        assert_eq!(row.project, None);
        assert_eq!(row.queued.len(), 1, "it waits for a turn that can start");
    }
    assert_eq!(lands(&mut w, DANA_PHONE, "Hello again", 7), hers, "and the next goes there too");
}
