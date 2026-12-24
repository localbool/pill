//! A note an item names as what reports it (`item.file { source: note }`)
//! is seen as `page.read` sees its page (`page::sees_page_on`), by a thread
//! and by a routine's run alike (`setting::Viewer::note_seen`), and as
//! `note.address` sees it: never by where its page was when the note was
//! added. A note on a removed thread's page (the member's alone), one whose
//! page row is gone, one whose page's project is gone, and one on a page
//! kept from the caller (across a sealed wall either way, a straddler's, or
//! a conversation the owner's assistant holds) are refused alike, as no
//! note, word for word (`Display`, `Debug` and JSON) as a ghost note, with a
//! valid title and an empty one (so the guard runs before `item.file`'s own
//! checks), and nothing is filed. What the caller sees, it still names.
//!
//! `itm_01M9NF2NPHR7QRC5QAEGF07SF0` (`#9009` L3).
//!
//! Run with `cargo test -p pill-record --test board sealed_note_source_guard::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST_NOTE: &str = "not_01JD0000000000000000000000";
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";
const DANA_PHONE: &str = "+1 555 0123";
/// A title, and one `item.file` refuses as empty: the guard answers first.
const TITLES: [&str; 2] = ["Reported from a note", "  "];

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn blob() -> String {
    format!("sha256:{}", "01".repeat(32))
}

fn seal(w: &mut World, projects: &[&ProjectId], name: &str) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(vault.clone()) }));
    }
}

/// A helper of `root`, started by the member, in `project` or outside any.
fn helper_of(w: &mut World, root: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

fn page_by(w: &mut World, by: Actor, project: Option<&ProjectId>, thread: Option<&ThreadId>, title: &str) -> PageId {
    made(&w.ok(
        by,
        Command::PageCreate(PageCreate {
            retention_sources: Default::default(),
            id: None,
            project: project.cloned(),
            thread: thread.cloned(),
            title: title.into(),
            kind: "markdown".into(),
            content: None,
            blob: blob(),
            inline: false,
        }),
    ))
}

/// The member's page in `project`, on `thread`, or both.
fn page(w: &mut World, project: Option<&ProjectId>, thread: Option<&ThreadId>, title: &str) -> PageId {
    let member = w.member();
    page_by(w, member, project, thread, title)
}

/// The member's note on a page.
fn note_on(w: &mut World, page: &PageId, body: &str) -> NoteId {
    made(&w.ok(
        w.member(),
        Command::NoteAdd(NoteAdd { retention_sources: Default::default(), id: None, page: page.clone(), version: None, anchor: String::new(), kind: NoteKind::Text, body: body.into() }),
    ))
}

fn address(note: &str) -> Command {
    command("note.address", json!({ "note": note, "how": "Done.", "outcome": "addressed" }))
}

/// `item.file` with `extra` laid over a title and a note as its source.
fn filing(extra: &Value, title: &str, note: &str) -> Command {
    let mut args = json!({ "title": title, "source": { "kind": "note", "note": note } });
    for (k, v) in extra.as_object().expect("extra is an object") {
        args[k] = v.clone();
    }
    command("item.file", args)
}

fn items(w: &World) -> usize {
    w.store.all::<Item>().unwrap().len()
}

fn remove(w: &mut World, thread: &ThreadId) {
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: thread.clone() }.into()));
    assert!(w.store.find::<Thread>(thread.as_str()).unwrap().is_none(), "the premise: {thread} is removed");
}

/// The refusal reads as no note, naming the id it was given, and word for
/// word as the one for a ghost note: its words, its debug form and its JSON.
fn read_alike(kept: &Rejected, kept_id: &str, missing: &Rejected, what: &str) {
    for (refused, id) in [(kept, kept_id), (missing, GHOST_NOTE)] {
        match refused {
            Rejected::NotFound { row } => {
                assert_eq!(row.kind, RowKind::Note, "{what}: {refused:?}");
                assert_eq!(row.id, id, "{what}: the refusal names another row than the one given");
            }
            other => panic!("{what}: refused as {other:?}, not as no note"),
        }
    }
    let said = |r: &Rejected, id: &str| format!("{r} | {r:?}").replace(id, "<id>");
    assert_eq!(said(kept, kept_id), said(missing, GHOST_NOTE), "{what}: a kept note and a missing one read apart");
    let json = |r: &Rejected, id: &str| serde_json::to_string(&serde_json::to_value(r).unwrap()).unwrap().replace(id, "<id>");
    assert_eq!(json(kept, kept_id), json(missing, GHOST_NOTE), "{what}: a kept note and a missing one read apart as JSON");
}

/// `by` filing an item reported by `note` (with `extra`), with a valid
/// title and an empty one, is refused word for word as for a ghost note,
/// and nothing is filed.
fn files_none(w: &mut World, by: &Actor, extra: Value, note: &NoteId, what: &str) {
    let before = items(w);
    for title in TITLES {
        let kept = w.refused(by.clone(), filing(&extra, title, note.as_str()));
        let missing = w.refused(by.clone(), filing(&extra, title, GHOST_NOTE));
        read_alike(&kept, note.as_str(), &missing, &format!("{what} (title {title:?})"));
    }
    assert_eq!(items(w), before, "{what}: nothing was filed");
}

/// A thread addressing `note` is refused word for word as for a ghost.
fn addresses_none(w: &mut World, by: &ThreadId, note: &NoteId, what: &str) {
    let kept = w.refused(World::agent(by), address(note.as_str()));
    let missing = w.refused(World::agent(by), address(GHOST_NOTE));
    read_alike(&kept, note.as_str(), &missing, what);
}

/// `by` files a new item reported by `note`: titled `what`, so no two
/// filings read as one, and kept with the note as its source.
fn files(w: &mut World, by: &Actor, extra: Value, note: &NoteId, what: &str) {
    let before = items(w);
    let filed = w.send(by.clone(), filing(&extra, what, note.as_str())).unwrap_or_else(|r| panic!("{what}: refused: {r} ({r:?})"));
    let Output::Filed { item, .. } = &filed.output else { panic!("{what}: {:?}", filed.output) };
    assert_eq!(items(w), before + 1, "{what}: one new item");
    let row = w.item(item);
    assert!(
        row.sources.iter().any(|s| s.from == SourceOf::Note { note: note.clone() }),
        "{what}: the item is reported by the note: {:?}",
        row.sources
    );
}

/// A routine in `scope`, its run going, as the actor its filings come from.
fn running(w: &mut World, scope: Value, name: &str) -> Actor {
    let create = json!({ "scope": scope, "name": name, "when": { "kind": "manual" }, "does": { "kind": "turn", "text": "Sum up" } });
    let routine: RoutineId = made(&w.ok(w.member(), command("routine.create", create)));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    Actor::Routine { routine }
}

// ------------------------------------------ the owner's assistant, a contact

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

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
    w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", OWNER_PHONE), "hi", 1))).unwrap();
}

fn owners_assistant(w: &World) -> ThreadId {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant")
}

/// Dana, a contact, and her own conversation.
fn dana(w: &mut World) -> ThreadId {
    w.ok(
        w.member(),
        Command::ContactAdd(ContactAdd {
            id: None,
            name: "Dana".into(),
            addresses: vec![Address { channel: "iMessage".into(), address: DANA_PHONE.into(), kind: Some("phone".into()) }],
            place: None,
            projects: Vec::new(),
        }),
    );
    let landed = w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", DANA_PHONE), "Hi, it's Dana", 2))).unwrap();
    let conversation: ThreadId = events_of(&landed.events, EventKind::ChannelReceived)[0].detail["thread"].as_str().unwrap().parse().unwrap();
    assert!(w.store.find::<Thread>(conversation.as_str()).unwrap().unwrap().contact_conversation(), "Dana's own conversation");
    conversation
}

/// A workspace routine the owner's assistant proposed and the member
/// accepted: his own (`Viewer::routine` reads it as the owner's), its run
/// going.
fn owners_routine(w: &mut World, assistant: &ThreadId, name: &str) -> Actor {
    let proposal = RoutineCreate {
        id: None,
        scope: Scope::Workspace,
        name: name.into(),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Manual,
        does: RoutineDoes::Turn { text: "Sum up the day".into(), thread: None, role: None, to: RoutineTarget::NewThread, model: None, harness: None, effort: None, speed: None },
        settings: RoutineSettings::default(),
        gate: None,
    };
    let applied = w.ok(World::agent(assistant), Command::RoutinePropose(proposal));
    let Output::Raised { ask } = &applied.output else { panic!("a proposal is asked: {:?}", applied.output) };
    w.ok(w.member(), Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id.clone(), part: "p1".into(), value: AnswerValue::Yes, through: "the app".into(), note: String::new(), expect_rev: None }));
    let routine = w.store.all::<Routine>().unwrap().into_iter().find(|r| r.name == name).expect("accepted");
    assert_eq!(routine.proposed_in.as_ref(), Some(assistant), "the premise: proposed in his assistant");
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.id.clone(), asked: true, cause: None })).unwrap();
    Actor::Routine { routine: routine.id }
}

// ----------------------------------------------------- a store on a file

fn temp_db(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("pill-sealed-note-source-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("record.db")
}

/// Takes a row out straight in the database, as nothing in the record
/// would: a note's page, or a page's project, gone from under it.
fn delete_behind_the_records_back(path: &std::path::Path, kind: &str, id: &str) {
    let conn = rusqlite::Connection::open(path).unwrap();
    let changed = conn.execute(&format!("DELETE FROM r_{kind} WHERE id = ?1"), [id]).unwrap();
    assert_eq!(changed, 1, "the {kind} row {id} is there to delete");
}

// ------------------------------------------------------ removed threads

/// A note on a removed thread's page, in an open project: the page is the
/// member's alone (`page.read`), so a peer of the same project names it as
/// what reports an item no more than it addresses it. Before, `sees_note`
/// read the note's project, found the thread gone and let it through, so
/// the item was filed (and an empty title answered `Invalid`, not no note).
#[test]
fn a_removed_threads_note_in_an_open_project_reports_nothing() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker_a = w.thread(Some(&launch), "Print run");
    let peer = w.thread(Some(&launch), "Proofs");
    let pg = page(&mut w, Some(&launch), Some(&worker_a), "print-run.md");
    let note = note_on(&mut w, &pg, "Check the bleed.");
    remove(&mut w, &worker_a);
    assert!(w.store.find::<Note>(note.as_str()).unwrap().is_some(), "the premise: the note is still there");

    files_none(&mut w, &World::agent(&peer), json!({ "project": launch }), &note, "an open peer names a removed thread's note");
    addresses_none(&mut w, &peer, &note, "an open peer addresses a removed thread's note");
}

/// The same inside a sealed compartment: a peer in the same vault names a
/// removed sealed thread's note as no note.
#[test]
fn a_removed_threads_note_in_a_sealed_project_reports_nothing() {
    let mut w = World::new();
    let client_a = w.project("Client A");
    seal(&mut w, &[&client_a], "Clients");
    let sealed_a = w.thread(Some(&client_a), "Clause review");
    let sealed_b = w.thread(Some(&client_a), "Redlines");
    let pg = page(&mut w, Some(&client_a), Some(&sealed_a), "clauses.md");
    let note = note_on(&mut w, &pg, "Tighten clause 4.");
    remove(&mut w, &sealed_a);

    files_none(&mut w, &World::agent(&sealed_b), json!({ "project": client_a }), &note, "a same-vault peer names a removed thread's note");
    addresses_none(&mut w, &sealed_b, &note, "a same-vault peer addresses a removed thread's note");
}

/// A routine's run (`Viewer::routine`) reads a removed thread's note as no
/// note too: an open project's routine, the owner's assistant's routine,
/// and a sealed project's routine.
#[test]
fn a_routine_names_no_removed_threads_note() {
    let mut w = World::new();
    imessage(&mut w);
    let assistant = owners_assistant(&w);
    let launch = w.project("Spring launch");
    let client_a = w.project("Client A");
    seal(&mut w, &[&client_a], "Clients");
    let worker_a = w.thread(Some(&launch), "Print run");
    let sealed_a = w.thread(Some(&client_a), "Clause review");
    let open_page = page(&mut w, Some(&launch), Some(&worker_a), "print-run.md");
    let open_note = note_on(&mut w, &open_page, "Check the bleed.");
    let sealed_page = page(&mut w, Some(&client_a), Some(&sealed_a), "clauses.md");
    let sealed_note = note_on(&mut w, &sealed_page, "Tighten clause 4.");
    let launch_routine = running(&mut w, json!({ "kind": "project", "project": launch }), "Launch sweep");
    let vault_routine = running(&mut w, json!({ "kind": "project", "project": client_a }), "Vault sweep");
    let his_routine = owners_routine(&mut w, &assistant, "Evening sum-up");
    remove(&mut w, &worker_a);
    remove(&mut w, &sealed_a);

    files_none(&mut w, &launch_routine, json!({ "project": launch }), &open_note, "an open project's routine names a removed thread's note");
    files_none(&mut w, &his_routine, json!({ "project": launch }), &open_note, "the owner's assistant's routine names a removed thread's note");
    files_none(&mut w, &vault_routine, json!({ "project": client_a }), &sealed_note, "a sealed project's routine names a removed thread's note");
}

// ------------------------------------------------ rows gone from under it

/// A note whose page row is gone (an orphaned note) is no note: to a
/// thread and a routine filing an item, and to `note.address`. Before,
/// `sees_note` never looked the page up and trusted the note's own
/// project.
#[test]
fn a_note_whose_page_is_gone_reports_nothing() {
    let path = temp_db("page-gone");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Print run");
    let launch_routine = running(&mut w, json!({ "kind": "project", "project": launch }), "Launch sweep");
    let pg = page(&mut w, Some(&launch), None, "launch.md");
    let note = note_on(&mut w, &pg, "Move the date.");
    delete_behind_the_records_back(&path, "page", pg.as_str());
    assert!(w.store.find::<Page>(pg.as_str()).unwrap().is_none(), "the premise: the page is gone");
    assert!(w.store.find::<Note>(note.as_str()).unwrap().is_some(), "the premise: its note is still there");

    files_none(&mut w, &World::agent(&worker), json!({ "project": launch }), &note, "an open worker names a note whose page is gone");
    files_none(&mut w, &launch_routine, json!({ "project": launch }), &note, "an open routine names a note whose page is gone");
    addresses_none(&mut w, &worker, &note, "an open worker addresses a note whose page is gone");
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

/// A note on a page whose project row is gone is no note, as `page.read`
/// has it, though `reach::of_work` reads a missing project as open work.
#[test]
fn a_note_whose_project_is_gone_reports_nothing() {
    let path = temp_db("project-gone");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let marketing = w.project("Marketing");
    let worker = w.thread(Some(&marketing), "Campaign");
    let marketing_routine = running(&mut w, json!({ "kind": "project", "project": marketing }), "Campaign sweep");
    let pg = page(&mut w, Some(&launch), None, "launch.md");
    let note = note_on(&mut w, &pg, "Move the date.");
    delete_behind_the_records_back(&path, "project", launch.as_str());
    assert!(w.store.find::<Project>(launch.as_str()).unwrap().is_none(), "the premise: the project is gone");
    assert!(w.store.find::<Page>(pg.as_str()).unwrap().is_some(), "the premise: its page is still there");

    files_none(&mut w, &World::agent(&worker), json!({ "project": marketing }), &note, "an open worker names a note whose project is gone");
    files_none(&mut w, &marketing_routine, json!({ "project": marketing }), &note, "an open routine names a note whose project is gone");
    addresses_none(&mut w, &worker, &note, "an open worker addresses a note whose project is gone");
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

// ------------------------------------------- across walls, held, straddlers

/// Notes on pages kept from the caller read as no note: an open worker's
/// on a sealed project's page, a straddler's page (a project's, and a
/// project-less one's), the owner's assistant's page and a contact's
/// conversation's page; a sealed worker's on another vault's page, either
/// way; a project's straddler's on its own page in its project (it sees no
/// project's work); an open routine's and a workspace routine not his
/// assistant's on the assistant's page (and the open routine's on the
/// contact's); and the owner's assistant's routine's on the contact's page.
#[test]
fn notes_on_kept_pages_report_nothing() {
    let mut w = World::new();
    imessage(&mut w);
    let assistant = owners_assistant(&w);
    let conversation = dana(&mut w);
    let launch = w.project("Spring launch");
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    seal(&mut w, &[&client_a], "Clients");
    seal(&mut w, &[&client_b], "Vault B");
    let launch_worker = w.thread(Some(&launch), "Print run");
    let launch_peer = w.thread(Some(&launch), "Proofs");
    let a_worker = w.thread(Some(&client_a), "Clause review");
    let b_worker = w.thread(Some(&client_b), "Vault B notes");
    let straddler = helper_of(&mut w, &a_worker, Some(&launch), "Spring launch, from Client A");
    let projectless = {
        let sealed_helper = helper_of(&mut w, &launch_peer, Some(&client_a), "Client A, from proofs");
        helper_of(&mut w, &sealed_helper, None, "Errands across the wall")
    };

    let a_page = page(&mut w, Some(&client_a), None, "client-a.md");
    let a_note = note_on(&mut w, &a_page, "Tighten clause 4.");
    let straddler_page = page(&mut w, Some(&launch), Some(&straddler), "straddler.md");
    let straddler_note = note_on(&mut w, &straddler_page, "Across the wall.");
    let b_page = page(&mut w, Some(&client_b), None, "vault-b.md");
    let b_note = note_on(&mut w, &b_page, "Vault B only.");
    let projectless_page = page_by(&mut w, World::agent(&projectless), None, None, "errands.md");
    let projectless_note = note_on(&mut w, &projectless_page, "Check the list.");
    let assistant_page = page_by(&mut w, World::agent(&assistant), None, None, "errands.md");
    let assistant_note = note_on(&mut w, &assistant_page, "Book a table.");
    let dana_page = page(&mut w, None, Some(&conversation), "menu.md");
    let dana_note = note_on(&mut w, &dana_page, "Send the menu.");
    let launch_routine = running(&mut w, json!({ "kind": "project", "project": launch }), "Launch sweep");
    let his_routine = owners_routine(&mut w, &assistant, "Evening sum-up");
    let workspace_routine = running(&mut w, json!({ "kind": "workspace" }), "Sweep");

    let worker = World::agent(&launch_worker);
    for (whose, note) in [
        ("a sealed project's", &a_note),
        ("a straddler's", &straddler_note),
        ("a project-less straddler's", &projectless_note),
        ("the owner's assistant's", &assistant_note),
        ("Dana's", &dana_note),
    ] {
        files_none(&mut w, &worker, json!({ "project": launch }), note, &format!("an open worker names a note on {whose} page"));
    }
    files_none(&mut w, &World::agent(&a_worker), json!({ "project": client_a }), &b_note, "a Client A worker names a note on Vault B's page");
    files_none(&mut w, &World::agent(&b_worker), json!({ "project": client_b }), &a_note, "a Vault B worker names a note on Client A's page");
    files_none(&mut w, &workspace_routine, json!({ "project": launch }), &assistant_note, "a workspace routine not his assistant's names a note on the owner's assistant's page");
    files_none(&mut w, &World::agent(&straddler), json!({ "project": launch }), &straddler_note, "a project's straddler names a note on its own page");
    for (whose, note) in [("the owner's assistant's", &assistant_note), ("Dana's", &dana_note)] {
        files_none(&mut w, &launch_routine, json!({ "project": launch }), note, &format!("an open routine names a note on {whose} page"));
    }
    files_none(&mut w, &his_routine, json!({ "project": launch }), &dana_note, "the owner's assistant's routine names a note on Dana's page");
}

// ------------------------------------------------------ positive controls

/// Nothing is over-blocked: a note on a page the caller sees still reports
/// an item, from a thread, a routine and the member.
#[test]
fn notes_on_seen_pages_still_report() {
    let mut w = World::new();
    imessage(&mut w);
    let assistant = owners_assistant(&w);
    let launch = w.project("Spring launch");
    let client_a = w.project("Client A");
    seal(&mut w, &[&client_a], "Clients");
    let launch_worker = w.thread(Some(&launch), "Print run");
    let launch_peer = w.thread(Some(&launch), "Proofs");
    let a_worker = w.thread(Some(&client_a), "Clause review");
    let a_peer = w.thread(Some(&client_a), "Redlines");
    let projectless = {
        let sealed_helper = helper_of(&mut w, &launch_peer, Some(&client_a), "Client A, from proofs");
        helper_of(&mut w, &sealed_helper, None, "Errands across the wall")
    };
    let gone_soon = w.thread(Some(&launch), "Gone soon");

    let peer_page = page(&mut w, Some(&launch), Some(&launch_peer), "proofs.md");
    let peer_note = note_on(&mut w, &peer_page, "Check the bleed.");
    let launch_page = page(&mut w, Some(&launch), None, "launch.md");
    let launch_note = note_on(&mut w, &launch_page, "Move the date.");
    let a_peer_page = page(&mut w, Some(&client_a), Some(&a_peer), "redlines.md");
    let a_peer_note = note_on(&mut w, &a_peer_page, "Clause 4 reads twice.");
    let own_page = page_by(&mut w, World::agent(&projectless), None, None, "errands.md");
    let row = w.store.find::<Page>(own_page.as_str()).unwrap().unwrap();
    assert_eq!((row.project.as_ref(), row.thread.as_ref()), (None, Some(&projectless)), "the premise: its own project-less page");
    let own_note = note_on(&mut w, &own_page, "Check the list.");
    let assistant_page = page_by(&mut w, World::agent(&assistant), None, None, "errands.md");
    let assistant_note = note_on(&mut w, &assistant_page, "Call the dentist.");
    let gone_page = page(&mut w, Some(&launch), Some(&gone_soon), "gone.md");
    let gone_note = note_on(&mut w, &gone_page, "Before it goes.");
    let launch_routine = running(&mut w, json!({ "kind": "project", "project": launch }), "Launch sweep");
    let vault_routine = running(&mut w, json!({ "kind": "project", "project": client_a }), "Vault sweep");
    let his_routine = owners_routine(&mut w, &assistant, "Evening sum-up");
    remove(&mut w, &gone_soon);

    let worker = World::agent(&launch_worker);
    files(&mut w, &worker, json!({ "project": launch }), &peer_note, "an open worker names a live peer's note");
    files(&mut w, &worker, json!({ "project": launch }), &launch_note, "an open worker names its project's note");
    files(&mut w, &World::agent(&a_worker), json!({ "project": client_a }), &a_peer_note, "a sealed worker names a live sealed peer's note");
    files(&mut w, &World::agent(&projectless), json!({ "thread": projectless }), &own_note, "a project-less straddler names its own page's note");
    files(&mut w, &launch_routine, json!({ "project": launch }), &peer_note, "an open routine names a live thread's note");
    files(&mut w, &launch_routine, json!({ "project": launch }), &launch_note, "an open routine names its project's note");
    files(&mut w, &his_routine, json!({ "project": launch }), &assistant_note, "the owner's assistant's routine names his assistant's note");
    files(&mut w, &vault_routine, json!({ "project": client_a }), &a_peer_note, "a sealed routine names a live sealed thread's note");
    let member = w.member();
    files(&mut w, &member, json!({ "project": launch }), &gone_note, "the member names a removed thread's note");
}
