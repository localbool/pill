//! A page is written only where its writer may see: `page.create` naming a
//! thread, and `page.add_version`, `page.sign_off`, `note.add` and
//! `note.address` naming a page or a note, are refused by `setting::guard`
//! (`page_rows_seen`) before any of the command's own checks when the
//! thread or page is not there or is kept from the caller: across a sealed
//! wall either way, from a straddler (which sees no project's work, its own
//! included), of a removed thread, or of a conversation the owner's
//! assistant holds from the caller. The refusal reads word for word as the
//! one for a ghost id (even with an empty title or a bad blob), names the
//! row given, and nothing is made or changed. A thread's `page.sign_off`
//! is refused as the member's alone before any page is read, the same
//! words for every page id, so it tells nothing either.
//!
//! `page::may_write` holds the same line as defense in depth: a project's
//! straddler stamps no page into its own project, and a thread writes only
//! into a thread it sees. A project-less straddler still writes its own
//! project-less pages, and ordinary threads still write their own project's.
//!
//! `itm_01M9N3R66T97Y5F93EAWC7YRGC` (`#8674` L1).
//!
//! Run with `cargo test -p pill-record --test sealed_things sealed_page_write_guard::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const GHOST_THREAD: &str = "thr_01JD0000000000000000000000";
const GHOST_PAGE: &str = "pag_01JD0000000000000000000000";
const GHOST_NOTE: &str = "not_01JD0000000000000000000000";
const BAD_BLOB: &str = "sha256:nothex";
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";
const DANA_PHONE: &str = "+1 555 0123";

fn blob(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

fn create(project: Option<&ProjectId>, thread: Option<&ThreadId>, title: &str, blob: &str) -> Command {
    Command::PageCreate(PageCreate {
        retention_sources: Default::default(),
        id: None,
        project: project.cloned(),
        thread: thread.cloned(),
        title: title.into(),
        kind: "markdown".into(),
        content: None,
        blob: blob.into(),
        inline: false,
    })
}

fn version(page: &PageId, blob: &str) -> Command {
    Command::PageAddVersion(PageAddVersion { retention_sources: Default::default(), page: page.clone(), content: None, blob: blob.into() })
}

fn sign(page: &PageId) -> Command {
    Command::PageSignOff(PageSignOff { page: page.clone(), version: 1 })
}

fn note(page: &PageId, body: &str) -> Command {
    Command::NoteAdd(NoteAdd { retention_sources: Default::default(), id: None, page: page.clone(), version: None, anchor: String::new(), kind: NoteKind::Text, body: body.into() })
}

fn address(note: &NoteId) -> Command {
    Command::NoteAddress(NoteAddress { retention_sources: Default::default(), note: note.clone(), version: None, how: "Done.".into(), outcome: NoteAddressOutcome::Addressed })
}

fn thread_id(id: &str) -> ThreadId {
    id.parse().expect("a well-formed thread id")
}

fn page_id(id: &str) -> PageId {
    id.parse().expect("a well-formed page id")
}

fn note_id(id: &str) -> NoteId {
    id.parse().expect("a well-formed note id")
}

/// The refusal reads as no row of `kind`, naming the id it was given, and
/// word for word as the one for a ghost id.
fn read_alike(kind: RowKind, kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    for (refused, id) in [(kept, kept_id), (missing, missing_id)] {
        match refused {
            Rejected::NotFound { row } => {
                assert_eq!(row.kind, kind, "{what}: {refused:?}");
                assert_eq!(row.id, id, "{what}: the refusal names another row than the one given");
            }
            other => panic!("{what}: refused as {other:?}, not as no {kind:?}"),
        }
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id, "<id>"),
        "{what}: a kept row and a missing one read apart"
    );
}

/// A thread's write to a page reads alike for a kept page and a ghost:
/// as no page, except `page.sign_off`, which the record refuses a thread
/// as the member's alone before it reads any page (`Caller::Member`), word
/// for word the same whatever page it names, its own included.
fn page_write_alike(what: &str, kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, context: &str) {
    if what != "signs off" {
        read_alike(RowKind::Page, kept, kept_id, missing, missing_id, context);
        return;
    }
    for refused in [kept, missing] {
        assert!(matches!(refused, Rejected::MembersOnly { command } if command == "page.sign_off"), "{context}: {refused:?}");
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id, "<id>"),
        "{context}: a kept page and a missing one read apart"
    );
}

fn pages(w: &World) -> usize {
    w.store.all::<Page>().unwrap().len()
}

fn versions(w: &World, page: &PageId) -> usize {
    w.store.find::<Page>(page.as_str()).unwrap().expect("the page").versions.len()
}

fn notes(w: &World) -> Vec<Note> {
    w.store.all::<Note>().unwrap()
}

fn page_by(w: &mut World, actor: Actor, project: Option<&ProjectId>, thread: Option<&ThreadId>, title: &str) -> PageId {
    made(&w.ok(actor, create(project, thread, title, &blob(1))))
}

fn member_page(w: &mut World, project: Option<&ProjectId>, thread: Option<&ThreadId>, title: &str) -> PageId {
    let member = w.member();
    page_by(w, member, project, thread, title)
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

struct Fixture {
    launch: ProjectId,
    client_a: ProjectId,
    marketing: ProjectId,
    /// Open `launch`.
    launch_worker: ThreadId,
    launch_peer: ThreadId,
    /// Sealed `client_a` (vault "Clients").
    a_worker: ThreadId,
    a_peer: ThreadId,
    /// A helper outside projects under `a_worker`: wholly inside Clients.
    a_helper: ThreadId,
    /// Sealed `client_b` (vault "Vault B").
    b_worker: ThreadId,
    /// Outside projects, open.
    home: ThreadId,
    /// `(who, straddler, its own project, a worker of its own project)`.
    straddlers: Vec<(&'static str, ThreadId, ProjectId, ThreadId)>,
    projectless: ThreadId,
}

fn fixture(w: &mut World) -> Fixture {
    let launch = w.project("Spring launch");
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    let marketing = w.project("Marketing");
    seal(w, &[&client_a], "Clients");
    seal(w, &[&client_b], "Vault B");
    let launch_worker = w.thread(Some(&launch), "Print run");
    let launch_peer = w.thread(Some(&launch), "Proofs");
    let a_worker = w.thread(Some(&client_a), "Clause review");
    let a_peer = w.thread(Some(&client_a), "Redlines");
    let a_helper = helper_of(w, &a_worker, None, "Errands for Client A");
    let b_worker = w.thread(Some(&client_b), "Vault B notes");
    let home = w.thread(None, "Setting up");
    let open_under_sealed = helper_of(w, &a_worker, Some(&launch), "Spring launch, from Client A");
    let sealed_under_open = helper_of(w, &launch_worker, Some(&client_a), "Client A, from the print run");
    let two_vault = helper_of(w, &b_worker, Some(&client_a), "Client A, from Vault B");
    let projectless = {
        let sealed_helper = helper_of(w, &launch_peer, Some(&client_a), "Client A, from proofs");
        helper_of(w, &sealed_helper, None, "Errands across the wall")
    };
    let straddlers = vec![
        ("open project's thread under a sealed root", open_under_sealed, launch.clone(), launch_worker.clone()),
        ("sealed project's thread under an open root", sealed_under_open, client_a.clone(), a_worker.clone()),
        ("Client A's thread under a Vault B root", two_vault, client_a.clone(), a_worker.clone()),
    ];
    Fixture { launch, client_a, marketing, launch_worker, launch_peer, a_worker, a_peer, a_helper, b_worker, home, straddlers, projectless }
}

// ----------------------------------------------------------- straddlers

/// A straddler names no thread of its own project (nor any other) for a
/// new page: refused as no thread, word for word as a ghost, with valid
/// args and with an empty title or a bad blob alike, and nothing is made.
/// Before, `page.create { thread: worker }` derived the worker's project
/// and wrote into it.
#[test]
fn a_straddler_creates_no_page_on_another_thread() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let ghost = thread_id(GHOST_THREAD);
    let before = pages(&w);
    for (who, straddler, _, own_worker) in &f.straddlers {
        for target in [own_worker, &f.launch_worker, &f.a_worker, &f.b_worker, &f.home] {
            for (args, title, b) in [("valid", "plan.md", blob(1)), ("empty title", "  ", blob(1)), ("bad blob", "plan.md", BAD_BLOB.to_owned())] {
                let kept = w.refused(World::agent(straddler), create(None, Some(target), title, &b));
                let gone = w.refused(World::agent(straddler), create(None, Some(&ghost), title, &b));
                read_alike(RowKind::Thread, &kept, target.as_str(), &gone, GHOST_THREAD, &format!("{who} names {target} ({args})"));
            }
        }
    }
    assert_eq!(pages(&w), before, "no page was made");
}

/// A project's straddler stamps no page into its own project by naming no
/// thread, or only itself: its own project, inherited from its thread,
/// reads as one that is not there (`page::create`), and nothing is made.
#[test]
fn a_straddler_stamps_no_page_into_its_own_project() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let before = pages(&w);
    for (who, straddler, own, _) in &f.straddlers {
        for (how, cmd) in [("no thread", create(None, None, "plan.md", &blob(1))), ("itself", create(None, Some(straddler), "plan.md", &blob(1)))] {
            match w.refused(World::agent(straddler), cmd) {
                Rejected::NotFound { row } => assert_eq!((row.kind, row.id.as_str()), (RowKind::Project, own.as_str()), "{who}, naming {how}"),
                other => panic!("{who}, naming {how}: refused as {other:?}, not as no project"),
            }
        }
    }
    assert_eq!(pages(&w), before, "no page was made");
}

/// A straddler adds no version to a page of either side: a project's page,
/// a peer's, and its own in its project. Each reads as no page, word for
/// word as a ghost, with a valid blob and a bad one, and no version is
/// added.
#[test]
fn a_straddler_versions_no_page_of_any_project() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let ghost = page_id(GHOST_PAGE);
    let launch_only = member_page(&mut w, Some(&f.launch), None, "launch.md");
    let launch_peer = member_page(&mut w, None, Some(&f.launch_worker), "print.md");
    let a_only = member_page(&mut w, Some(&f.client_a), None, "client-a.md");
    let a_peer = member_page(&mut w, None, Some(&f.a_worker), "clauses.md");
    for (who, straddler, own, _) in &f.straddlers {
        let own_page = member_page(&mut w, Some(own), Some(straddler), "own.md");
        for page in [&launch_only, &launch_peer, &a_only, &a_peer, &own_page] {
            let before = versions(&w, page);
            for (b, what) in [(blob(2), "valid"), (BAD_BLOB.to_owned(), "bad blob")] {
                let kept = w.refused(World::agent(straddler), version(page, &b));
                let gone = w.refused(World::agent(straddler), version(&ghost, &b));
                read_alike(RowKind::Page, &kept, page.as_str(), &gone, GHOST_PAGE, &format!("{who} versions {page} ({what})"));
            }
            assert_eq!(versions(&w, page), before, "{who}: no version was added to {page}");
        }
    }
}

/// A project-less straddler still writes its own project-less page: it
/// creates it, versions it and notes it. No other thread, open or sealed,
/// writes, signs off or notes that page: each reads as no page.
#[test]
fn a_projectless_straddler_writes_its_own_page_and_nobody_else_does() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let mine = page_by(&mut w, World::agent(&f.projectless), None, None, "errands.md");
    let row = w.store.find::<Page>(mine.as_str()).unwrap().unwrap();
    assert_eq!((row.project, row.thread.as_ref()), (None, Some(&f.projectless)));
    w.ok(World::agent(&f.projectless), version(&mine, &blob(2)));
    w.ok(World::agent(&f.projectless), note(&mine, "Check the list."));
    let ghost = page_id(GHOST_PAGE);
    for (who, by) in [("open worker", &f.launch_worker), ("sealed worker", &f.a_worker), ("home", &f.home), ("Vault B worker", &f.b_worker)] {
        for (what, kept, gone) in [
            ("versions", version(&mine, &blob(3)), version(&ghost, &blob(3))),
            ("signs off", sign(&mine), sign(&ghost)),
            ("notes", note(&mine, "Peek"), note(&ghost, "Peek")),
        ] {
            let kept = w.refused(World::agent(by), kept);
            let gone = w.refused(World::agent(by), gone);
            page_write_alike(what, &kept, mine.as_str(), &gone, GHOST_PAGE, &format!("{who} {what} the straddler's page"));
        }
    }
    assert_eq!(versions(&w, &mine), 2);
}

// ------------------------------------------------------------ cross-wall

/// An open worker names no sealed thread, and no straddler, for a new
/// page, with no project or with its own: each reads as no thread, never
/// "the page's thread is in another project".
#[test]
fn an_open_worker_creates_no_page_on_a_sealed_thread_or_a_straddler() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let ghost = thread_id(GHOST_THREAD);
    let before = pages(&w);
    let straddler = f.straddlers[0].1.clone();
    for target in [&f.a_worker, &f.a_helper, &f.b_worker, &straddler] {
        for (with, project) in [("no project", None), ("its own project", Some(&f.launch))] {
            let kept = w.refused(World::agent(&f.launch_worker), create(project, Some(target), "plan.md", &blob(1)));
            let gone = w.refused(World::agent(&f.launch_worker), create(project, Some(&ghost), "plan.md", &blob(1)));
            read_alike(RowKind::Thread, &kept, target.as_str(), &gone, GHOST_THREAD, &format!("open worker names {target} with {with}"));
        }
    }
    assert_eq!(pages(&w), before, "no page was made");
}

/// A sealed worker names no open thread, no other vault's and no Home
/// thread for a new page.
#[test]
fn a_sealed_worker_creates_no_page_on_a_thread_outside_its_vault() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let ghost = thread_id(GHOST_THREAD);
    let before = pages(&w);
    for target in [&f.launch_worker, &f.b_worker, &f.home] {
        for (with, project) in [("no project", None), ("its own project", Some(&f.client_a))] {
            let kept = w.refused(World::agent(&f.a_worker), create(project, Some(target), "plan.md", &blob(1)));
            let gone = w.refused(World::agent(&f.a_worker), create(project, Some(&ghost), "plan.md", &blob(1)));
            read_alike(RowKind::Thread, &kept, target.as_str(), &gone, GHOST_THREAD, &format!("sealed worker names {target} with {with}"));
        }
    }
    assert_eq!(pages(&w), before, "no page was made");
}

/// Pages across the wall either way read as no page to `page.add_version`,
/// `page.sign_off` and `note.add`, even with a bad blob, and are left as
/// they were.
#[test]
fn pages_across_the_wall_read_as_none_to_every_write() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let ghost = page_id(GHOST_PAGE);
    let a_only = member_page(&mut w, Some(&f.client_a), None, "client-a.md");
    let a_worker_page = member_page(&mut w, None, Some(&f.a_worker), "clauses.md");
    let a_helper_page = member_page(&mut w, None, Some(&f.a_helper), "errands.md");
    let launch_only = member_page(&mut w, Some(&f.launch), None, "launch.md");
    let b_page = member_page(&mut w, None, Some(&f.b_worker), "vault-b.md");
    let home_page = member_page(&mut w, None, Some(&f.home), "setup.md");
    let cases = [
        ("open worker", &f.launch_worker, vec![&a_only, &a_worker_page, &a_helper_page, &b_page]),
        ("sealed worker", &f.a_worker, vec![&launch_only, &b_page, &home_page]),
    ];
    let notes_before = notes(&w).len();
    for (who, by, kept_pages) in cases {
        for page in kept_pages {
            let before = versions(&w, page);
            for (what, kept, gone) in [
                ("versions", version(page, &blob(2)), version(&ghost, &blob(2))),
                ("versions with a bad blob", version(page, BAD_BLOB), version(&ghost, BAD_BLOB)),
                ("signs off", sign(page), sign(&ghost)),
                ("notes", note(page, "Peek"), note(&ghost, "Peek")),
            ] {
                let kept = w.refused(World::agent(by), kept);
                let gone = w.refused(World::agent(by), gone);
                page_write_alike(what, &kept, page.as_str(), &gone, GHOST_PAGE, &format!("{who} {what} {page}"));
            }
            assert_eq!(versions(&w, page), before, "{who}: {page} is as it was");
        }
    }
    assert_eq!(notes(&w).len(), notes_before, "no note was added");
}

/// A note on a page across the wall reads as no note to `note.address`.
#[test]
fn a_note_across_the_wall_reads_as_none() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let a_page = member_page(&mut w, Some(&f.client_a), None, "client-a.md");
    let a_note: NoteId = made(&w.ok(w.member(), note(&a_page, "Tighten clause 4.")));
    let launch_page = member_page(&mut w, Some(&f.launch), None, "launch.md");
    let launch_note: NoteId = made(&w.ok(w.member(), note(&launch_page, "Move the date.")));
    let ghost = note_id(GHOST_NOTE);
    for (who, by, kept) in [("open worker", &f.launch_worker, &a_note), ("sealed worker", &f.a_worker, &launch_note)] {
        let refused = w.refused(World::agent(by), address(kept));
        let gone = w.refused(World::agent(by), address(&ghost));
        read_alike(RowKind::Note, &refused, kept.as_str(), &gone, GHOST_NOTE, &format!("{who} addresses {kept}"));
    }
    assert!(notes(&w).iter().all(|n| n.state == NoteState::Open), "every note is still open");
}

/// A removed thread is no thread to name for a new page, and its page is
/// no page to version or sign off. The member still versions and signs it
/// off.
#[test]
fn a_removed_threads_page_reads_as_none() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let gone_thread = w.thread(Some(&f.launch), "Gone soon");
    let gone_page = member_page(&mut w, None, Some(&gone_thread), "gone.md");
    w.ok(w.member(), Command::ThreadRemove(OnThread { thread: gone_thread.clone() }.into()));
    let ghost_thread = thread_id(GHOST_THREAD);
    let ghost_page = page_id(GHOST_PAGE);
    let kept = w.refused(World::agent(&f.launch_worker), create(None, Some(&gone_thread), "plan.md", &blob(1)));
    let gone = w.refused(World::agent(&f.launch_worker), create(None, Some(&ghost_thread), "plan.md", &blob(1)));
    read_alike(RowKind::Thread, &kept, gone_thread.as_str(), &gone, GHOST_THREAD, "names a removed thread");
    for (what, kept, gone) in [
        ("versions", version(&gone_page, &blob(2)), version(&ghost_page, &blob(2))),
        ("signs off", sign(&gone_page), sign(&ghost_page)),
        ("notes", note(&gone_page, "Peek"), note(&ghost_page, "Peek")),
    ] {
        let kept = w.refused(World::agent(&f.launch_worker), kept);
        let gone = w.refused(World::agent(&f.launch_worker), gone);
        page_write_alike(what, &kept, gone_page.as_str(), &gone, GHOST_PAGE, &format!("{what} a removed thread's page"));
    }
    assert_eq!(versions(&w, &gone_page), 1);
    w.ok(w.member(), version(&gone_page, &blob(2)));
    w.ok(w.member(), sign(&gone_page));
}

// ------------------------------------------- held conversations (holds_from)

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

/// The owner's assistant's conversation and a contact's are held from
/// threads of work: naming either for a new page, or writing, signing off,
/// noting or addressing a note on its page, reads as no such row, word for
/// word as a ghost. The assistant still writes its own page.
#[test]
fn a_held_conversations_page_reads_as_none_to_threads_of_work() {
    let mut w = World::new();
    imessage(&mut w);
    let assistant = owners_assistant(&w);
    let conversation = dana(&mut w);
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Print run");
    let home = w.thread(None, "Setting up");
    let ghost_thread = thread_id(GHOST_THREAD);
    let ghost_page = page_id(GHOST_PAGE);
    let ghost_note = note_id(GHOST_NOTE);

    // The assistant writes its own page, and addresses a note on it.
    let own = page_by(&mut w, World::agent(&assistant), None, None, "errands.md");
    w.ok(World::agent(&assistant), version(&own, &blob(2)));
    let own_note: NoteId = made(&w.ok(World::agent(&assistant), note(&own, "Call the dentist.")));
    w.ok(World::agent(&assistant), address(&own_note));

    let dana_page = member_page(&mut w, None, Some(&conversation), "menu.md");
    let held_note: NoteId = made(&w.ok(w.member(), note(&own, "Book a table.")));
    let dana_note: NoteId = made(&w.ok(w.member(), note(&dana_page, "Send the menu.")));
    let before = pages(&w);
    for (who, by) in [("worker", &worker), ("home", &home)] {
        for (whose, held, page, held_note) in [("assistant's", &assistant, &own, &held_note), ("Dana's", &conversation, &dana_page, &dana_note)] {
            let kept = w.refused(World::agent(by), create(None, Some(held), "peek.md", &blob(1)));
            let gone = w.refused(World::agent(by), create(None, Some(&ghost_thread), "peek.md", &blob(1)));
            read_alike(RowKind::Thread, &kept, held.as_str(), &gone, GHOST_THREAD, &format!("{who} names the {whose} conversation"));
            for (what, kept, gone) in [
                ("versions", version(page, &blob(3)), version(&ghost_page, &blob(3))),
                ("signs off", sign(page), sign(&ghost_page)),
                ("notes", note(page, "Peek"), note(&ghost_page, "Peek")),
            ] {
                let kept = w.refused(World::agent(by), kept);
                let gone = w.refused(World::agent(by), gone);
                page_write_alike(what, &kept, page.as_str(), &gone, GHOST_PAGE, &format!("{who} {what} the {whose} page"));
            }
            let kept = w.refused(World::agent(by), address(held_note));
            let gone = w.refused(World::agent(by), address(&ghost_note));
            read_alike(RowKind::Note, &kept, held_note.as_str(), &gone, GHOST_NOTE, &format!("{who} addresses a note on the {whose} page"));
        }
    }
    assert_eq!(pages(&w), before, "no page was made");
    assert_eq!(versions(&w, &own), 2);
    assert_eq!(versions(&w, &dana_page), 1);
    let open = notes(&w).into_iter().filter(|n| n.state == NoteState::Open).count();
    assert_eq!(open, 2, "the held notes are still open");
}

// ------------------------------------------- writes that landed before

/// A worker of an open project names its own project with a held
/// conversation for a new page: before, the guard passed its own project,
/// the conversation (in no project) took it, and `may_write` matched
/// `(launch, launch)`, so a page was made on the owner's assistant's
/// thread (and a contact's). Now each reads as no thread, word for word as
/// a ghost with its own project too, valid or not, and nothing is made.
/// Nor does it add a version to a member's page of its project on either
/// conversation, which before landed in what the assistant reads.
#[test]
fn open_work_writes_nothing_onto_a_held_conversation_in_its_own_project() {
    let mut w = World::new();
    imessage(&mut w);
    let assistant = owners_assistant(&w);
    let conversation = dana(&mut w);
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Print run");
    let ghost_thread = thread_id(GHOST_THREAD);
    let ghost_page = page_id(GHOST_PAGE);
    for (whose, held) in [("assistant's", &assistant), ("Dana's", &conversation)] {
        let before = pages(&w);
        for (args, title, b) in [("valid", "plan.md", blob(1)), ("empty title", "  ", blob(1)), ("bad blob", "plan.md", BAD_BLOB.to_owned())] {
            let kept = w.refused(World::agent(&worker), create(Some(&launch), Some(held), title, &b));
            let gone = w.refused(World::agent(&worker), create(Some(&launch), Some(&ghost_thread), title, &b));
            read_alike(RowKind::Thread, &kept, held.as_str(), &gone, GHOST_THREAD, &format!("worker names its project and the {whose} conversation ({args})"));
        }
        assert_eq!(pages(&w), before, "no page was made on the {whose} conversation");

        let plan = member_page(&mut w, Some(&launch), Some(held), "plan.md");
        for (what, b) in [("valid", blob(2)), ("bad blob", BAD_BLOB.to_owned())] {
            let kept = w.refused(World::agent(&worker), version(&plan, &b));
            let gone = w.refused(World::agent(&worker), version(&ghost_page, &b));
            read_alike(RowKind::Page, &kept, plan.as_str(), &gone, GHOST_PAGE, &format!("worker versions the {whose} page of its project ({what})"));
        }
        assert_eq!(versions(&w, &plan), 1, "the {whose} page of the project is as it was");
    }
}

/// A worker of an open project adds no version to a page of its own
/// project that is on a thread across the wall: a sealed helper outside
/// projects, its project's straddler, or a project-less straddler. Before,
/// `add_version` read no sight of the page and `may_write` matched
/// `(launch, launch)`, so each version landed.
#[test]
fn open_work_versions_no_page_of_its_project_on_a_thread_across_the_wall() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let ghost = page_id(GHOST_PAGE);
    let launch_straddler = f.straddlers.iter().find(|(_, _, own, _)| *own == f.launch).map(|(_, s, _, _)| s.clone()).expect("a straddler of launch");
    for (whose, thread) in [("sealed helper's", &f.a_helper), ("launch straddler's", &launch_straddler), ("project-less straddler's", &f.projectless)] {
        let page = member_page(&mut w, Some(&f.launch), Some(thread), "notes.md");
        for (what, b) in [("valid", blob(2)), ("bad blob", BAD_BLOB.to_owned())] {
            let kept = w.refused(World::agent(&f.launch_worker), version(&page, &b));
            let gone = w.refused(World::agent(&f.launch_worker), version(&ghost, &b));
            read_alike(RowKind::Page, &kept, page.as_str(), &gone, GHOST_PAGE, &format!("open worker versions the {whose} page in launch ({what})"));
        }
        assert_eq!(versions(&w, &page), 1, "the {whose} page is as it was");
    }
}

/// A thread the member moves across the wall (an open project's worker
/// into a sealed project) no longer sees its old project's page, its own
/// included: it adds no version to it and notes it not, each read as no
/// page. Before, its own thread passed `may_write` first, so it wrote into
/// the open project from inside the sealed one.
#[test]
fn a_thread_moved_across_the_wall_writes_not_its_old_page() {
    let mut w = World::new();
    let f = fixture(&mut w);
    let ghost = page_id(GHOST_PAGE);
    // A thread with no role, so the member may move it out of a project
    // (a workhorse's role is its project's): a `launch` worker first.
    let mover = w.thread(None, "Print run, then clauses");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: mover.clone(), project: Some(f.launch.clone()) }));
    let old = page_by(&mut w, World::agent(&mover), None, None, "print-run.md");
    let row = w.store.find::<Page>(old.as_str()).unwrap().unwrap();
    assert_eq!((row.project.as_ref(), row.thread.as_ref()), (Some(&f.launch), Some(&mover)));
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: mover.clone(), project: Some(f.client_a.clone()) }));
    let notes_before = notes(&w).len();
    for (what, kept, gone) in [
        ("versions", version(&old, &blob(2)), version(&ghost, &blob(2))),
        ("versions with a bad blob", version(&old, BAD_BLOB), version(&ghost, BAD_BLOB)),
        ("notes", note(&old, "Peek"), note(&ghost, "Peek")),
    ] {
        let kept = w.refused(World::agent(&mover), kept);
        let gone = w.refused(World::agent(&mover), gone);
        read_alike(RowKind::Page, &kept, old.as_str(), &gone, GHOST_PAGE, &format!("the moved worker {what} its old page"));
    }
    assert_eq!(versions(&w, &old), 1, "its old page is as it was");
    assert_eq!(notes(&w).len(), notes_before, "no note was added");
}

// ------------------------------------------------------ positive controls

/// Nothing is over-blocked: an open worker writes for an open peer and its
/// project's page, and notes and addresses notes on them; a sealed worker
/// writes for a sealed peer and its project's page, and notes a peer's page
/// and addresses that note; a sealed helper outside projects its own page. An open worker on
/// another open project's page is still not allowed, a thread signing off
/// still members-only, and the member writes and signs off any page.
#[test]
fn ordinary_threads_and_the_member_still_write_pages() {
    let mut w = World::new();
    let f = fixture(&mut w);

    let for_peer = page_by(&mut w, World::agent(&f.launch_worker), None, Some(&f.launch_peer), "for-proofs.md");
    let row = w.store.find::<Page>(for_peer.as_str()).unwrap().unwrap();
    assert_eq!(row.project.as_ref(), Some(&f.launch), "the peer's project is the page's");
    let peer_page = member_page(&mut w, None, Some(&f.launch_peer), "proofs.md");
    let launch_only = member_page(&mut w, Some(&f.launch), None, "launch.md");
    w.ok(World::agent(&f.launch_worker), version(&peer_page, &blob(2)));
    w.ok(World::agent(&f.launch_worker), version(&launch_only, &blob(2)));
    let looks: NoteId = made(&w.ok(World::agent(&f.launch_worker), note(&launch_only, "Looks right.")));
    w.ok(World::agent(&f.launch_worker), address(&looks));
    let on_peer: NoteId = made(&w.ok(w.member(), note(&peer_page, "Check the bleed.")));
    w.ok(World::agent(&f.launch_worker), address(&on_peer));

    page_by(&mut w, World::agent(&f.a_worker), None, Some(&f.a_peer), "for-redlines.md");
    let a_peer_page = member_page(&mut w, None, Some(&f.a_peer), "redlines.md");
    let a_only = member_page(&mut w, Some(&f.client_a), None, "client-a.md");
    w.ok(World::agent(&f.a_worker), version(&a_peer_page, &blob(2)));
    w.ok(World::agent(&f.a_worker), version(&a_only, &blob(2)));
    let redline: NoteId = made(&w.ok(World::agent(&f.a_worker), note(&a_peer_page, "Clause 4 reads twice.")));
    w.ok(World::agent(&f.a_worker), address(&redline));

    let helper_page = page_by(&mut w, World::agent(&f.a_helper), None, None, "errands.md");
    w.ok(World::agent(&f.a_helper), version(&helper_page, &blob(2)));

    let marketing_page = member_page(&mut w, Some(&f.marketing), None, "campaign.md");
    let refused = w.refused(World::agent(&f.launch_worker), version(&marketing_page, &blob(2)));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "another open project's page: {refused:?}");

    let own = page_by(&mut w, World::agent(&f.launch_worker), None, None, "own.md");
    let refused = w.refused(World::agent(&f.launch_worker), sign(&own));
    assert!(matches!(refused, Rejected::MembersOnly { .. }), "a thread signs off nothing: {refused:?}");

    for (who, straddler, own, _) in &f.straddlers {
        let page = member_page(&mut w, Some(own), Some(straddler), "for-straddler.md");
        w.ok(w.member(), version(&page, &blob(2)));
        w.ok(w.member(), sign(&page));
        assert_eq!(versions(&w, &page), 2, "{who}");
    }
    w.ok(w.member(), version(&a_only, &blob(3)));
    w.ok(w.member(), sign(&a_only));
}
