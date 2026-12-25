//! A thread attaches to a board message (`board.post`, `board.reply`,
//! `board.post_many`) only a page it sees (`board::write_post`, through
//! `page::sees_page_as`). A page across a sealed compartment either way, a
//! page of a conversation the assistant holds from the thread (the owner's
//! assistant, a contact's), a removed thread's page, and to a straddler any
//! project's page, its own project's included, read word for word as a
//! ghost `pag_…` id, ahead of the message's later checks (`after`), and
//! nothing is posted: no existence oracle, and no page id carried across
//! the wall onto a board. A page the poster sees still attaches. A page
//! named in an attachment's `file` is judged as one named in its `page`.
//!
//! `itm_01M9NF2DX76N1BWH4PNZ574JE5` (`#9009` L1).
//!
//! Run with `cargo test -p pill-record --test board sealed_board_attachment_guard::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const GHOST_PAGE: &str = "pag_01JD0000000000000000000000";
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";
const DANA_PHONE: &str = "+1 555 0123";

fn ghost_page() -> PageId {
    GHOST_PAGE.parse().unwrap()
}

fn blob(n: u8) -> String {
    format!("sha256:{}", format!("{n:02x}").repeat(32))
}

fn seal(w: &mut World, projects: &[&ProjectId], name: &str) -> CompartmentId {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(vault.clone()) }));
    }
    vault
}

/// A helper of `root`, started by the member, in `project` or outside any.
fn helper_of(w: &mut World, root: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// A straddler: a sealed root's helper outside projects, then moved by the
/// member into an open project.
fn straddler_of(w: &mut World, root: &ThreadId, project: &ProjectId) -> ThreadId {
    let thread = helper_of(w, root, None, "Autumn notes");
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: Some(project.clone()) }));
    thread
}

/// A page the member writes, in `project` and/or on `thread`.
fn page(w: &mut World, project: Option<&ProjectId>, thread: Option<&ThreadId>, title: &str) -> PageId {
    made(&w.ok(
        w.member(),
        Command::PageCreate(PageCreate {
            retention_sources: Default::default(),
            id: None,
            project: project.cloned(),
            thread: thread.cloned(),
            title: title.into(),
            kind: "markdown".into(),
            content: None,
            blob: blob(7),
            inline: false,
        }),
    ))
}

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

/// The iMessage line, the owner's assistant (opened by his first message)
/// and Dana's own conversation (opened by hers).
fn conversations(w: &mut World) -> (ThreadId, ThreadId) {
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
    let assistant = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant");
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
    let dana: ThreadId = events_of(&landed.events, EventKind::ChannelReceived)[0].detail["thread"].as_str().unwrap().parse().unwrap();
    assert!(w.store.find::<Thread>(dana.as_str()).unwrap().unwrap().contact_conversation(), "Dana's own conversation");
    (assistant, dana)
}

/// Which field of an attachment names the page.
#[derive(Clone, Copy, Debug)]
enum Named {
    Page,
    File,
}

const NAMED: [Named; 2] = [Named::Page, Named::File];

fn attached(named: Named, page: &PageId) -> Vec<BoardAttachment> {
    let (page, file) = match named {
        Named::Page => (Some(page.clone()), None),
        Named::File => (None, Some(page.to_string())),
    };
    vec![BoardAttachment { page, file, name: "plan.md".into(), size: 0 }]
}

/// How a message carrying a page goes onto a board.
#[derive(Clone, Copy, Debug)]
enum Via {
    /// `board.post`, a new thread in `dev/hub`.
    Post,
    /// `board.reply`, in the thread rooted at the seq given.
    Reply(u64),
    /// `board.post_many`: a plain message, then the one carrying the page.
    Many,
    /// `board.post` naming a stale `after` too: the page is judged first.
    StaleAfter,
}

fn carrying(via: Via, named: Named, page: &PageId) -> Command {
    let one = BoardPostArgs { channel: Some("dev/hub".into()), body: "The plan, attached.".into(), attachments: attached(named, page), ..BoardPostArgs::default() };
    match via {
        Via::Post => Command::BoardPost(one),
        Via::Reply(root) => Command::BoardReply(BoardPostArgs { channel: None, thread: Some(root), ..one }),
        Via::Many => Command::BoardPostMany(BoardPostMany {
            project: None,
            posts: vec![BoardPostArgs { channel: Some("dev/hub".into()), body: "First, a plain note.".into(), ..BoardPostArgs::default() }, one],
        }),
        Via::StaleAfter => Command::BoardPost(BoardPostArgs { after: Some(0), ..one }),
    }
}

fn head(w: &World, project: &ProjectId) -> u64 {
    w.store.board_head(project).unwrap()
}

fn root_post(w: &mut World, by: &ThreadId) -> u64 {
    match &w.ok(World::agent(by), Command::BoardPost(BoardPostArgs { channel: Some("dev/hub".into()), body: "Plans go here.".into(), ..BoardPostArgs::default() })).output {
        Output::Board { board } => board.seq.expect("a seq"),
        other => panic!("not a board result: {other:?}"),
    }
}

/// `by` attaching `kept` and attaching a ghost page, on every way onto its
/// own project's board, read word for word alike as no such page, and the
/// board is left as it was.
fn reads_as_ghost(w: &mut World, by: &ThreadId, board: &ProjectId, root: u64, kept: &PageId, what: &str) {
    assert!(w.store.find::<Page>(kept.as_str()).unwrap().is_some(), "{what}: the page is kept");
    let before = head(w, board);
    for (via, named) in [Via::Post, Via::Reply(root), Via::Many, Via::StaleAfter].into_iter().flat_map(|via| NAMED.map(|named| (via, named))) {
        let refused = w.refused(World::agent(by), carrying(via, named, kept));
        let missing = w.refused(World::agent(by), carrying(via, named, &ghost_page()));
        let what = format!("{what} via {via:?}, in {named:?}");
        for (no, id) in [(&refused, kept.as_str()), (&missing, GHOST_PAGE)] {
            match no {
                Rejected::NotFound { row } => {
                    assert_eq!(row.kind, RowKind::Page, "{what}: {no:?}");
                    assert_eq!(row.id, id, "{what}: the refusal names another row than the one given");
                }
                other => panic!("{what}: refused as {other:?}, not as no page"),
            }
        }
        assert_eq!(
            format!("{refused} | {refused:?} | {}", serde_json::to_string(&refused).unwrap()).replace(kept.as_str(), "<id>"),
            format!("{missing} | {missing:?} | {}", serde_json::to_string(&missing).unwrap()).replace(GHOST_PAGE, "<id>"),
            "{what}: a kept page and a missing one read apart"
        );
        assert_eq!(head(w, board), before, "{what}: nothing was posted");
    }
}

/// `by` attaches `page` on every way onto its board, and the page id lands.
fn attaches(w: &mut World, by: &ThreadId, board: &ProjectId, root: u64, page: &PageId, what: &str) {
    for (via, named) in [Via::Post, Via::Reply(root), Via::Many].into_iter().flat_map(|via| NAMED.map(|named| (via, named))) {
        let landed = w.send(World::agent(by), carrying(via, named, page)).unwrap_or_else(|no| panic!("{what} via {via:?}, in {named:?}: refused as {no:?}"));
        let seq = match &landed.output {
            Output::Board { board } => board.seq.expect("a seq"),
            other => panic!("not a board result: {other:?}"),
        };
        let post = w.store.board_post(board, seq).unwrap().expect("the message is there");
        assert_eq!(post.attachments, attached(named, page), "{what} via {via:?}, in {named:?}: the page is attached");
    }
}

struct Walls {
    client_a: ProjectId,
    rival: ProjectId,
    launch: ProjectId,
    autumn: ProjectId,
    assistant: ThreadId,
    dana: ThreadId,
    home: ThreadId,
    worker: ThreadId,
    peer: ThreadId,
    sealed: ThreadId,
    sealed_peer: ThreadId,
    sealed_helper: ThreadId,
    other_vault: ThreadId,
    autumn_worker: ThreadId,
    straddler: ThreadId,
}

/// Client A and Client B share one sealed compartment (Clients); Rival sits
/// in another; Spring launch and Autumn are open. A straddler of Autumn
/// hangs under Client A's thread.
fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    seal(w, &[&client_a, &client_b], "Clients");
    let rival = w.project("Rival");
    seal(w, &[&rival], "Rival");
    let launch = w.project("Spring launch");
    let autumn = w.project("Autumn");
    let (assistant, dana) = conversations(w);
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print run");
    let peer = w.thread(Some(&launch), "Posters");
    let sealed = w.thread(Some(&client_a), "Clause review");
    let sealed_peer = w.thread(Some(&client_a), "Redlines");
    let sealed_helper = helper_of(w, &sealed, None, "Clause notes");
    let other_vault = w.thread(Some(&rival), "Rival notes");
    w.hive(&autumn);
    let autumn_worker = w.thread(Some(&autumn), "Harvest");
    let straddler = straddler_of(w, &sealed, &autumn);
    Walls { client_a, rival, launch, autumn, assistant, dana, home, worker, peer, sealed, sealed_peer, sealed_helper, other_vault, autumn_worker, straddler }
}

/// An open worker never attaches a sealed page (a sealed project's, a
/// sealed thread's, a sealed root's helper's outside projects, another
/// vault's), a sealed worker never an open one (an open project's, an open
/// thread's, Home's) nor another vault's: each reads as a ghost page on
/// `board.post`, `board.reply` and `board.post_many`, even with a stale
/// `after`, and nothing lands on either board.
#[test]
fn a_board_message_never_carries_a_page_across_a_sealed_wall() {
    let mut w = World::new();
    let Walls { client_a, rival, launch, worker, peer, sealed, sealed_helper, home, other_vault, .. } = walls(&mut w);
    let sealed_project_page = page(&mut w, Some(&client_a), None, "terms.md");
    let sealed_thread_page = page(&mut w, Some(&client_a), Some(&sealed), "clauses.md");
    let sealed_helper_page = page(&mut w, None, Some(&sealed_helper), "notes.md");
    let rival_page = page(&mut w, Some(&rival), None, "rival.md");
    let rival_thread_page = page(&mut w, Some(&rival), Some(&other_vault), "rival-notes.md");
    let open_project_page = page(&mut w, Some(&launch), None, "launch.md");
    let open_thread_page = page(&mut w, Some(&launch), Some(&peer), "posters.md");
    let home_page = page(&mut w, None, Some(&home), "setup.md");

    let open_root = root_post(&mut w, &worker);
    let sealed_root = root_post(&mut w, &sealed);
    let rival_root = root_post(&mut w, &other_vault);
    let cases: Vec<(&str, &ThreadId, &ProjectId, u64, &PageId)> = vec![
        ("open → sealed project's page", &worker, &launch, open_root, &sealed_project_page),
        ("open → sealed thread's page", &worker, &launch, open_root, &sealed_thread_page),
        ("open → sealed helper's page outside projects", &worker, &launch, open_root, &sealed_helper_page),
        ("open → another vault's page", &worker, &launch, open_root, &rival_page),
        ("sealed → open project's page", &sealed, &client_a, sealed_root, &open_project_page),
        ("sealed → open thread's page", &sealed, &client_a, sealed_root, &open_thread_page),
        ("sealed → Home's page", &sealed, &client_a, sealed_root, &home_page),
        ("Clients → Rival's page", &sealed, &client_a, sealed_root, &rival_page),
        ("Clients → Rival thread's page", &sealed, &client_a, sealed_root, &rival_thread_page),
        ("Rival → Clients' page", &other_vault, &rival, rival_root, &sealed_project_page),
        ("Rival → Clients' helper page", &other_vault, &rival, rival_root, &sealed_helper_page),
    ];
    for (what, by, board, root, kept) in cases {
        reads_as_ghost(&mut w, by, board, root, kept, what);
    }
}

/// A thread of work never attaches a page of a conversation the assistant
/// holds from it: the owner's assistant's page, outside projects or stamped
/// with the worker's own project, and Dana's conversation's page each read
/// as a ghost page, and nothing lands.
#[test]
fn a_board_message_never_carries_a_held_conversations_page() {
    let mut w = World::new();
    let Walls { launch, client_a, assistant, dana, worker, sealed, .. } = walls(&mut w);
    let assistant_page = page(&mut w, None, Some(&assistant), "errands.md");
    let assistant_in_launch = page(&mut w, Some(&launch), Some(&assistant), "plan.md");
    let dana_page = page(&mut w, None, Some(&dana), "dana.md");
    let dana_in_launch = page(&mut w, Some(&launch), Some(&dana), "dana-launch.md");
    let open_root = root_post(&mut w, &worker);
    let sealed_root = root_post(&mut w, &sealed);
    let cases: Vec<(&str, &ThreadId, &ProjectId, u64, &PageId)> = vec![
        ("work → the owner's assistant's page", &worker, &launch, open_root, &assistant_page),
        ("work → the owner's assistant's page in its own project", &worker, &launch, open_root, &assistant_in_launch),
        ("work → Dana's page", &worker, &launch, open_root, &dana_page),
        ("work → Dana's page in its own project", &worker, &launch, open_root, &dana_in_launch),
        ("sealed → the owner's assistant's page", &sealed, &client_a, sealed_root, &assistant_page),
        ("sealed → Dana's page", &sealed, &client_a, sealed_root, &dana_page),
    ];
    for (what, by, board, root, kept) in cases {
        reads_as_ghost(&mut w, by, board, root, kept, what);
    }
}

/// A removed thread's page is read by the member alone: attaching one, in
/// the poster's own project or outside projects, reads as a ghost page.
#[test]
fn a_board_message_never_carries_a_removed_threads_page() {
    let mut w = World::new();
    let Walls { launch, worker, .. } = walls(&mut w);
    let scratch = w.thread(Some(&launch), "Scratch");
    let loose = w.thread(None, "Loose ends");
    let in_launch = page(&mut w, Some(&launch), Some(&scratch), "scratch.md");
    let outside = page(&mut w, None, Some(&loose), "loose.md");
    for gone in [&scratch, &loose] {
        w.ok(w.member(), Command::ThreadRemove(OnThread { thread: gone.clone() }.into()));
        assert!(w.store.find::<Thread>(gone.as_str()).unwrap().is_none(), "the thread is gone");
    }
    let root = root_post(&mut w, &worker);
    reads_as_ghost(&mut w, &worker, &launch, root, &in_launch, "work → a removed peer's page in its project");
    reads_as_ghost(&mut w, &worker, &launch, root, &outside, "work → a removed thread's page outside projects");
}

/// A straddler sees no project's work, its own included: it reaches not
/// even its own project's board (`board::project_of`), so every page it
/// would attach there (its own project's, its sealed root's, another open
/// project's, its own) and a ghost page read word for word alike, as its
/// project not being there, and nothing is posted. An open worker never
/// attaches the straddler's page.
#[test]
fn a_straddler_carries_no_page_and_none_of_its_own_is_carried() {
    let mut w = World::new();
    let Walls { client_a, launch, autumn, worker, sealed, autumn_worker, straddler, .. } = walls(&mut w);
    let autumn_page = page(&mut w, Some(&autumn), None, "harvest.md");
    let autumn_worker_page = page(&mut w, Some(&autumn), Some(&autumn_worker), "rows.md");
    let root_page = page(&mut w, Some(&client_a), Some(&sealed), "clauses.md");
    let launch_page = page(&mut w, Some(&launch), None, "launch.md");
    let straddler_page = page(&mut w, Some(&autumn), Some(&straddler), "autumn-notes.md");

    // It posts no thread of its own there to reply in: a peer's root.
    let autumn_root = root_post(&mut w, &autumn_worker);
    for (what, kept) in [
        ("straddler → its own project's page", &autumn_page),
        ("straddler → its own project's worker's page", &autumn_worker_page),
        ("straddler → its sealed root's page", &root_page),
        ("straddler → another open project's page", &launch_page),
        ("straddler → its own page in its project", &straddler_page),
    ] {
        let before = head(&w, &autumn);
        for (via, named) in [Via::Post, Via::Reply(autumn_root), Via::Many, Via::StaleAfter].into_iter().flat_map(|via| NAMED.map(|named| (via, named))) {
            let refused = w.refused(World::agent(&straddler), carrying(via, named, kept));
            let missing = w.refused(World::agent(&straddler), carrying(via, named, &ghost_page()));
            let what = format!("{what} via {via:?}, in {named:?}");
            for no in [&refused, &missing] {
                match no {
                    Rejected::NotFound { row } => assert_eq!((row.kind, row.id.as_str()), (RowKind::Project, autumn.as_str()), "{what}: {no:?}"),
                    other => panic!("{what}: refused as {other:?}, not as no project"),
                }
            }
            assert_eq!(
                format!("{refused} | {refused:?} | {}", serde_json::to_string(&refused).unwrap()),
                format!("{missing} | {missing:?} | {}", serde_json::to_string(&missing).unwrap()),
                "{what}: a kept page and a missing one read apart"
            );
            assert_eq!(head(&w, &autumn), before, "{what}: nothing was posted");
        }
    }
    reads_as_ghost(&mut w, &autumn_worker, &autumn, autumn_root, &straddler_page, "open → a straddler's page in its project");
    let open_root = root_post(&mut w, &worker);
    reads_as_ghost(&mut w, &worker, &launch, open_root, &straddler_page, "open → another project's straddler's page");
}

/// No over-blocking: a page the poster sees still attaches on every way
/// onto its board. An open worker attaches its own project's page, its
/// own, a peer's, Home's and another open project's; a sealed worker its
/// own project's page, a peer's in its compartment and its root's helper's
/// outside projects. A file attachment that names no page is untouched.
#[test]
fn a_page_the_poster_sees_still_attaches() {
    let mut w = World::new();
    let Walls { client_a, launch, autumn, home, worker, peer, sealed, sealed_peer, sealed_helper, .. } = walls(&mut w);
    let open_root = root_post(&mut w, &worker);
    let sealed_root = root_post(&mut w, &sealed);
    let open = [
        ("open → its project's page", page(&mut w, Some(&launch), None, "launch.md")),
        ("open → its own page", page(&mut w, Some(&launch), Some(&worker), "print.md")),
        ("open → a peer's page", page(&mut w, Some(&launch), Some(&peer), "posters.md")),
        ("open → Home's page", page(&mut w, None, Some(&home), "setup.md")),
        ("open → another open project's page", page(&mut w, Some(&autumn), None, "harvest.md")),
    ];
    for (what, p) in &open {
        attaches(&mut w, &worker, &launch, open_root, p, what);
    }
    let sealed_pages = [
        ("sealed → its project's page", page(&mut w, Some(&client_a), None, "terms.md")),
        ("sealed → its own page", page(&mut w, Some(&client_a), Some(&sealed), "clauses.md")),
        ("sealed → a peer's page", page(&mut w, Some(&client_a), Some(&sealed_peer), "redlines.md")),
        ("sealed → its helper's page outside projects", page(&mut w, None, Some(&sealed_helper), "notes.md")),
    ];
    for (what, p) in &sealed_pages {
        attaches(&mut w, &sealed, &client_a, sealed_root, p, what);
    }
    let file = Command::BoardPost(BoardPostArgs {
        channel: Some("dev/hub".into()),
        body: "The run log.".into(),
        attachments: vec![BoardAttachment { page: None, file: Some("/tmp/run.log".into()), name: "run.log".into(), size: 3 }],
        ..BoardPostArgs::default()
    });
    w.ok(World::agent(&sealed), file);
}
