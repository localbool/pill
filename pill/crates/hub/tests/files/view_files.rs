//! What a View may read of the owner's machines and of the hub's kept files
//! (security audit 2026-12-24, C-1), end to end through its bridge.
//!
//! A script an agent wrote runs in a View while the member looks on. It
//! reads as the View, never as him: in its project's folders with nothing
//! asked, in others once a machine's owner said yes, links followed on the
//! machine; and never keys, logins, Pill's own data, a machine or a kept file
//! across a sealed wall, whatever anyone said. Why it is refused names no
//! machine.
//!
//! Run with `cargo test -p pill-hub --test files view_files::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{FileKind, FilePiece, FolderEntry, FolderPage, HubFrame, NodeFrame, VolumesPage, FILES_AGENT_READS_FEATURE, FILES_FOLDER_POLICY_FEATURE, FILES_V2_FEATURE};
use pill_proto::{IdGen, Member, MemberId, MemberRole, NodeId, Revision, SidebarPage};
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
const PAGE: &str = "<!doctype html><html><body><main class=\"u-page\"><h2>Board</h2></main><script>pill.ready();</script></body></html>";

struct World {
    _scratch: Scratch,
    hub: Hub,
    member: Client,
    owner: MemberId,
    /// The film project, which sends `/srv/film`.
    film: String,
    /// A project in a sealed compartment.
    vault: String,
    studio: StandIn,
    studio_id: NodeId,
    old: StandIn,
    /// A View on the film project's sidebar.
    view: String,
}

/// The workspace's other member, who owns none of its machines.
fn bea() -> MemberId {
    "mem_01JD00000000000000000000BE".parse().unwrap()
}

/// A hub with three machines paired: `studio` (this build's), `old box`
/// (one from before folders were held there), and `vault box`, away, which
/// serves the sealed project's work alone.
async fn world(name: &str) -> World {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    {
        let row = Member { id: bea(), name: "Bea".into(), role: MemberRole::Member, revoked: false, whats_new_seen: None, ui_prefs: None, notification_prefs: None, in_app_read_at: None, rev: Revision(1), created_rev: Revision(1) };
        let db = rusqlite::Connection::open(config.record_path()).unwrap();
        db.execute("INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) VALUES (?1, 1, 1, 0, ?2, 0)", rusqlite::params![bea().as_str(), serde_json::to_string(&row).unwrap()]).unwrap();
    }
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    let film = member.created("project.create", json!({ "name": "Film" }));
    member.done("project.set_sent", json!({ "project": film, "sent": { "folders": ["/srv/film"] } }));
    let vault = member.created("project.create", json!({ "name": "Client books" }));
    member.done("project.set_sent", json!({ "project": vault, "sent": { "folders": ["/srv/books"] } }));
    let sealed = member.created("compartment.create", json!({ "name": "Client", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    let ids: Vec<NodeId> = (1..4).map(|n| IdGen::new().id(n)).collect();
    for (id, name) in ids.iter().zip(["studio", "old box", "vault box"]) {
        member.done("node.pair", json!({ "id": id, "name": name, "public_key": pill_hub::keys::digest(&format!("the-key-of-{name}")) }));
    }
    let places: Vec<pill_proto::Place> = hub.record.read(|store| store.all::<pill_proto::Place>()).await.unwrap();
    let books_place = places.iter().find(|place| place.node.as_ref() == Some(&ids[2])).expect("the vault box's place").id.clone();
    let only: pill_proto::Reach = pill_proto::Reach { projects: pill_proto::ProjectReach::Only { projects: vec![vault.parse().unwrap()] }, ..pill_proto::Reach::nowhere() };
    member.done("reach.set", json!({ "target": { "kind": "place", "place": books_place }, "reach": only, "force": true }));
    let address = format!("ws://{}", hub.node_address());
    let now = ["durable_steer", FILES_V2_FEATURE, FILES_AGENT_READS_FEATURE, FILES_FOLDER_POLICY_FEATURE];
    let mut up = Vec::new();
    for (id, name, says) in [(&ids[0], "studio", &now[..]), (&ids[1], "old box", &now[..3])] {
        up.push(match StandIn::hello_full(&address, id.as_str(), &format!("the-key-of-{name}"), None, false, says).await {
            Greeted::Welcomed(node, _) => node,
            Greeted::Refused(why) => panic!("{name} was not welcomed: {why}"),
        });
        said_connected(&hub, id).await;
    }
    let (old, studio) = (up.pop().unwrap(), up.pop().unwrap());
    let view = published(&mut member, json!({ "project": film, "slug": "board", "title": "Board", "html": PAGE }));
    let mut w = World { _scratch: scratch, hub, member, owner, film, vault, studio, studio_id: ids[0].clone(), old, view };
    // Each machine says its home once, as the first read there asks it.
    for name in ["studio", "old box"] {
        let first = through(&w, &w.view.clone(), "files.read_from_node", json!({ "node": name, "path": "/elsewhere" }));
        says_home(if name == "studio" { &mut w.studio } else { &mut w.old }).await;
        first.await.unwrap().expect_err("outside its folders");
    }
    w
}

/// Answers the machine's one look at its volumes, for its home folder.
async fn says_home(node: &mut StandIn) {
    let id = node.until("its volumes", |f| match f { HubFrame::ListVolumes(order) => Some(order.id.clone()), _ => None }).await;
    node.send(&NodeFrame::VolumesPage(VolumesPage { id, os: "macos".into(), home: "/Users/ana".into(), ..VolumesPage::default() })).await;
}

fn published(member: &mut Client, args: Value) -> String {
    let said = member.ask(json!({ "do": "command", "name": "sidebar_page.upsert", "args": args })).to_string();
    said.split("spg_").nth(1).map(|rest| format!("spg_{}", &rest[..26])).unwrap_or_else(|| panic!("not published: {said}"))
}

type Call = tokio::task::JoinHandle<Result<Value, String>>;

/// One call `view`'s script makes through its bridge, the owner viewing it,
/// on a line of its own.
fn through(w: &World, view: &str, tool: &str, args: Value) -> Call {
    through_as(w, &w.owner, view, tool, args)
}

/// [`through`], with `viewer` viewing it.
fn through_as(w: &World, viewer: &MemberId, view: &str, tool: &str, args: Value) -> Call {
    let (socket, owner, key) = (w.hub.config.socket.clone(), viewer.to_string(), w.hub.keys.local_key().to_owned());
    let call = json!({ "do": "read", "name": "sidebar_page.call", "args": { "page": view, "tool": tool, "args": args } });
    tokio::task::spawn_blocking(move || {
        let mut client = Client::connect(&socket, json!({ "kind": "member", "member": owner, "key": key }));
        let answer = client.ask(call);
        if answer["ok"] == true { Ok(answer["result"].clone()) } else { Err(answer.to_string()) }
    })
}

async fn refused(w: &World, view: &str, tool: &str, args: Value) -> String {
    let said = tokio::time::timeout(Duration::from_secs(10), through(w, view, tool, args.clone())).await.expect("answered at once").unwrap();
    match said {
        Err(why) => why,
        Ok(got) => panic!("{tool} {args} was let through: {got}"),
    }
}

/// No file or folder was asked of the machine.
async fn nothing_asked(node: &mut StandIn, what: &str) {
    let asked = tokio::time::timeout(Duration::from_millis(300), node.until("nothing", |f| matches!(f, HubFrame::ListFolder(_) | HubFrame::ReadFile(_) | HubFrame::SearchFiles(_)).then(|| format!("{f:?}")))).await;
    assert!(asked.is_err(), "{what}: the machine was asked {asked:?}");
}

fn entry(name: &str) -> FolderEntry {
    FolderEntry { name: name.into(), kind: FileKind::File, size: 1, modified: None, hidden: false }
}

async fn read_answered(node: &mut StandIn, text: &str) -> pill_proto::wire::ReadFile {
    let order = node.until("a read", |f| match f { HubFrame::ReadFile(order) => Some(order.clone()), _ => None }).await;
    node.send(&NodeFrame::FilePiece(FilePiece { id: order.id.clone(), path: order.path.clone(), size: text.len() as u64, length: text.len() as u64, text: Some(text.into()), ..FilePiece::default() })).await;
    order
}

async fn list_answered(node: &mut StandIn, entries: Vec<FolderEntry>, folders_only: bool) -> pill_proto::wire::ListFolder {
    let order = node.until("a listing", |f| match f { HubFrame::ListFolder(order) => Some(order.clone()), _ => None }).await;
    node.send(&NodeFrame::FolderPage(FolderPage { id: order.id.clone(), path: order.path.clone(), entries, folders_only: Some(folders_only), ..FolderPage::default() })).await;
    order
}

/// A project's View reads its project's folder with nothing asked of
/// anyone, and the machine is told to hold it there, links followed, under
/// an agent's walls: never the member's own unrestricted read it was.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_view_reads_its_projects_folder_unasked_and_the_machine_holds_it_there() {
    let mut w = world("view-files-own").await;
    let before = w.hub.record.read(|store| store.all::<pill_proto::Ask>()).await.unwrap().len();
    let listing = through(&w, &w.view.clone(), "files.list_on_node", json!({ "node": "studio", "path": "/srv/film" }));
    let order = list_answered(&mut w.studio, vec![entry("cut.md"), entry("id_rsa")], false).await;
    assert_eq!((order.within.as_slice(), order.folders_only, &order.thread, &order.allowed_threads), (&["/srv/film".to_owned()][..], true, &None, &Some(Vec::new())), "{order:?}");
    let said = listing.await.unwrap().unwrap();
    let names: Vec<&str> = said["answer"]["page"]["entries"].as_array().unwrap().iter().filter_map(|e| e["name"].as_str()).collect();
    assert_eq!(names, ["cut.md"], "a key in it is left out: {said}");
    assert!(!said.to_string().contains(w.studio_id.as_str()), "it is told no machine's id: {said}");

    let reading = through(&w, &w.view.clone(), "files.read_from_node", json!({ "node": "studio", "path": "/srv/film/cut.md" }));
    let order = read_answered(&mut w.studio, "Cut 3").await;
    assert!(!order.unrestricted, "never as the member's own read: {order:?}");
    assert_eq!((order.within.as_slice(), &order.thread, &order.allowed_threads), (&["/srv/film".to_owned()][..], &None, &Some(Vec::new())), "{order:?}");
    let said = reading.await.unwrap().unwrap();
    assert_eq!(said["answer"]["piece"]["text"], "Cut 3");
    assert!(!said.to_string().contains(w.studio_id.as_str()), "it is told no machine's id: {said}");
    assert_eq!(w.hub.record.read(|store| store.all::<pill_proto::Ask>()).await.unwrap().len(), before, "nobody was asked");

    // A folder in it that is a link out of it: the machine says so, and the
    // View is not even told what folders are there.
    let away = through(&w, &w.view.clone(), "files.list_on_node", json!({ "node": "studio", "path": "/srv/film/link" }));
    list_answered(&mut w.studio, vec![FolderEntry { kind: FileKind::Folder, ..entry("Secret plans") }], true).await;
    let why = away.await.unwrap().unwrap_err();
    assert!(why.contains("sidebar_page.allow_paths") && !why.contains("Secret plans"), "{why}");
}

/// C-1 as it was found: every path the member may read, a View could. Now
/// each is refused before the machine is asked anything.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_view_reads_no_key_nor_pills_data_nor_anything_outside_its_folders() {
    let mut w = world("view-files-walls").await;
    let data = std::fs::canonicalize(&w.hub.config.data).unwrap().to_string_lossy().into_owned();
    let home = published(&mut w.member, json!({ "home": true, "slug": "home", "title": "Home", "html": PAGE }));
    let mut paths: Vec<String> = [
        "~/.ssh/id_ed25519", "/Users/ana/.ssh/id_rsa", "~/.ssh", "~/.aws/credentials", "~/Library/Keychains/login.keychain-db", "/etc/passwd", "/etc/shadow", "~", "/", "~/Documents/tax.pdf",
        "~/.pill/hub/keys.db", "~/.pill/node/node.sqlite3", "~/.pill/node/threads", "/srv/film/../books/ledger.md", "/srv/filmed/x.md", "/srv/film/server.pem", "cut.md", "/srv/books/ledger.md",
    ]
    .iter()
    .map(|path| (*path).to_owned())
    .collect();
    paths.extend(["keys.db", "record.db", "local.key", "master.key"].iter().map(|name| format!("{data}/{name}")));
    for view in [w.view.clone(), home.clone()] {
        for path in &paths {
            for tool in ["files.read_from_node", "files.list_on_node"] {
                refused(&w, &view, tool, json!({ "node": "studio", "path": path })).await;
            }
        }
    }
    // A Home View has no folders of its own.
    refused(&w, &home, "files.read_from_node", json!({ "node": "studio", "path": "/srv/film/cut.md" })).await;
    // A machine that could not hold it to its folders is asked nothing.
    let why = refused(&w, &w.view, "files.read_from_node", json!({ "node": "old box", "path": "/srv/film/cut.md" })).await;
    assert!(why.contains("too old"), "{why}");
    nothing_asked(&mut w.studio, "outside its folders").await;
    nothing_asked(&mut w.old, "from before").await;
}

/// A machine across a sealed wall, one away and one never paired are
/// refused in the same words, which name no machine; nor is one told by its
/// place. The sealed project's own View sees no further out.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_view_is_told_of_no_machine_its_work_does_not_reach() {
    let mut w = world("view-files-machines").await;
    let args = |node: &str| json!({ "node": node, "path": "/srv/film/cut.md" });
    let across = refused(&w, &w.view, "files.read_from_node", args("vault box")).await;
    let never = refused(&w, &w.view, "files.read_from_node", args("no such box")).await;
    assert_eq!(across, never);
    let ids: Vec<NodeId> = w.hub.record.read(|store| store.all::<pill_proto::Node>()).await.unwrap().into_iter().filter(|node| node.name == "vault box").map(|node| node.id).collect();
    assert_eq!(refused(&w, &w.view, "files.read_from_node", args(ids[0].as_str())).await, never);
    for name in ["studio", "old box", "vault box", w.studio_id.as_str()] {
        assert!(!never.contains(name), "{name} is named: {never}");
    }
    let place = w.hub.record.read(|store| store.all::<pill_proto::Place>()).await.unwrap().into_iter().find(|p| p.node.as_ref() == Some(&ids[0])).unwrap().id;
    let why = refused(&w, &w.view, "files.read_from_node", json!({ "place": place, "path": "/srv/film/cut.md" })).await;
    assert!(why.contains("there is no place"), "{why}");
    let vault = published(&mut w.member, json!({ "project": w.vault, "slug": "books", "title": "Books", "html": PAGE }));
    assert_eq!(refused(&w, &vault, "files.read_from_node", args("studio")).await, never, "an open machine is not a sealed project's");
    nothing_asked(&mut w.studio, "across a wall").await;
}

/// The hub's own kept files: a View reads those its project's work may use,
/// and one carried only across a sealed wall, or into no project, is
/// refused in the words of one never there. Never the uploads folder.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_view_reads_only_its_own_projects_kept_files() {
    let w = world("view-files-kept").await;
    let stores = pill_hub::attachments::Stores::under(&w.hub.config.data);
    let keep = |bytes: &[u8], name: &str, project: Option<&str>| {
        let kept = pill_hub::attachments::keep_upload(&stores, bytes, Some(name), Some("text/plain"), T0).unwrap();
        if let Some(project) = project {
            pill_hub::attachments::carry(&stores.uploads, &kept.id, &project.parse().unwrap());
        }
        std::fs::canonicalize(&kept.path).unwrap().to_string_lossy().into_owned()
    };
    let ours = keep(b"The cut list.", "cut.txt", Some(&w.film));
    let theirs = keep(b"The client's books.", "books.txt", Some(&w.vault));
    let loose = keep(b"For nobody's project.", "loose.txt", None);
    let read = |path: &str| json!({ "node": "hub", "path": path });
    let got = through(&w, &w.view, "files.read_from_node", read(&ours)).await.unwrap().unwrap();
    assert_eq!(got["answer"]["piece"]["text"], "The cut list.", "{got}");
    let gone = ours.replace("cut.txt", "gone.txt");
    let missing = refused(&w, &w.view, "files.read_from_node", read(&gone)).await.replace(&gone, "<path>");
    for path in [&theirs, &loose] {
        let why = refused(&w, &w.view, "files.read_from_node", read(path)).await;
        assert_eq!(why.replace(path.as_str(), "<path>"), missing, "{path}");
        assert!(!why.contains("books.\"") && !why.contains("client's"), "{why}");
    }
    let uploads = std::fs::canonicalize(&stores.uploads).unwrap().to_string_lossy().into_owned();
    for listed in [uploads.clone(), format!("{uploads}/.index")] {
        refused(&w, &w.view, "files.list_on_node", read(&listed)).await;
    }
}

/// A View asks for a folder by its machine's name: the owner is asked, and
/// nothing is read before the yes. Then that folder is its to read, there
/// alone; keys in it still are not; and once taken back, it is not.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_view_asks_for_a_folder_and_reads_it_once_the_owner_says_yes() {
    let mut w = world("view-files-ask").await;
    let view = w.view.clone();
    let report = json!({ "node": "studio", "path": "/srv/reports/week.md" });
    let why = refused(&w, &view, "files.read_from_node", report.clone()).await;
    assert!(why.contains("sidebar_page.allow_paths"), "it says how to ask: {why}");
    let asked = through(&w, &view, "sidebar_page.allow_paths", json!({ "node": "studio", "paths": ["/srv/reports"], "why": "The weekly numbers" })).await.unwrap().unwrap();
    assert_eq!(asked["state"], "asked", "{asked}");
    assert!(!asked.to_string().contains(w.studio_id.as_str()), "the View is told no machine's id: {asked}");
    let ask = asked["ask"].as_str().unwrap().to_owned();
    refused(&w, &view, "files.read_from_node", report.clone()).await;
    nothing_asked(&mut w.studio, "before the yes").await;
    // Another View's folders are not its to ask for.
    let other = published(&mut w.member, json!({ "project": w.film, "slug": "other", "title": "Other", "html": PAGE }));
    refused(&w, &view, "sidebar_page.allow_paths", json!({ "page": other, "node": "studio", "paths": ["/srv/reports"] })).await;
    // Nor a machine across a wall, told apart from none.
    let across = refused(&w, &view, "sidebar_page.allow_paths", json!({ "node": "vault box", "paths": ["/srv/reports"] })).await;
    assert_eq!(across, refused(&w, &view, "sidebar_page.allow_paths", json!({ "node": "no such box", "paths": ["/srv/reports"] })).await);

    let row = { let id = ask.clone(); w.hub.record.read(move |store| store.find::<pill_proto::Ask>(&id)).await.unwrap().unwrap() };
    w.member.done("ask.answer", json!({ "ask": ask, "part": row.parts[0].id, "value": { "kind": "yes" }, "through": "the app" }));
    let reading = through(&w, &view, "files.read_from_node", report.clone());
    let order = read_answered(&mut w.studio, "Up 4%").await;
    assert_eq!(order.within, ["/srv/film", "/srv/reports"], "{order:?}");
    assert_eq!(reading.await.unwrap().unwrap()["answer"]["piece"]["text"], "Up 4%");
    refused(&w, &view, "files.read_from_node", json!({ "node": "studio", "path": "/srv/reports/id_ed25519" })).await;
    refused(&w, &other, "files.read_from_node", report.clone()).await;

    w.member.done("sidebar_page.allow_paths", json!({ "page": view, "node": w.studio_id, "paths": ["/srv/reports"], "remove": true }));
    refused(&w, &view, "files.read_from_node", report).await;
    nothing_asked(&mut w.studio, "once taken back").await;
    let kept = { let id = view.clone(); w.hub.record.read(move |store| store.find::<SidebarPage>(&id)).await.unwrap().unwrap() };
    assert!(kept.read_grants.is_empty());
}

/// A project's `.env` in its own folder is asked of the member each time,
/// his own yes alone reads it, once; and a View has only a few such asks
/// open at a time.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_views_read_of_a_env_file_asks_the_member_each_time() {
    let mut w = world("view-files-env").await;
    w.hub.nodes.files().set_host_ask_wait(Duration::from_millis(100));
    let view = w.view.clone();
    let env = |n: u32| json!({ "node": "studio", "path": format!("/srv/film/{n}/.env") });
    let why = refused(&w, &view, "files.read_from_node", env(0)).await;
    assert!(why.contains("has not answered yet") && !why.contains("studio"), "{why}");
    let open = || w.hub.record.read(|store| store.all::<pill_proto::Ask>());
    let asks: Vec<_> = open().await.unwrap().into_iter().filter(|ask| ask.state == pill_proto::AskState::Open).collect();
    assert_eq!(asks.len(), 1);
    assert!(asks[0].title.contains("Board") && asks[0].title.contains("studio") && asks[0].to.as_ref() == Some(&w.owner), "{:?}", asks[0].title);
    // The same read again waits on the same ask.
    refused(&w, &view, "files.read_from_node", env(0)).await;
    for n in 1..6 {
        refused(&w, &view, "files.read_from_node", env(n)).await;
    }
    let now = open().await.unwrap().into_iter().filter(|ask| ask.state == pill_proto::AskState::Open).count();
    assert_eq!(now, pill_proto::SIDEBAR_PAGE_OPEN_ASKS_MOST, "never more than a few");
    nothing_asked(&mut w.studio, "before the yes").await;
    w.member.done("ask.answer", json!({ "ask": asks[0].id, "part": asks[0].parts[0].id, "value": { "kind": "yes" }, "through": "the app" }));
    let reading = through(&w, &view, "files.read_from_node", env(0));
    read_answered(&mut w.studio, "KEY=1").await;
    assert_eq!(reading.await.unwrap().unwrap()["answer"]["piece"]["text"], "KEY=1");
    refused(&w, &view, "files.read_from_node", env(0)).await;
    nothing_asked(&mut w.studio, "the yes was for once").await;
}

/// A View another member has open reads the owner's `.env`, or anything
/// where the workspace asks everything first, only on the owner's yes. The
/// owner is asked, told who has it open; the member viewing it is not, and
/// their answer is no yes; and a yes to one member's View is never spent by
/// another's.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_member_never_says_yes_to_a_read_on_another_members_machine() {
    let mut w = world("view-files-not-hers").await;
    w.hub.nodes.files().set_host_ask_wait(Duration::from_millis(100));
    let (view, bea) = (w.view.clone(), bea());
    let mut hers = Client::connect(&w.hub.config.socket, json!({ "kind": "member", "member": bea.to_string(), "key": w.hub.keys.local_key() }));
    let asks = || w.hub.record.read(|store| Ok(store.all::<pill_proto::Ask>()?.into_iter().filter(|ask| ask.state == pill_proto::AskState::Open).collect::<Vec<_>>()));
    let yes = |ask: &pill_proto::Ask| json!({ "ask": ask.id, "part": ask.parts[0].id, "value": { "kind": "yes" }, "through": "the app" });
    let env = json!({ "node": "studio", "path": "/srv/film/.env" });
    let cut = json!({ "node": "studio", "path": "/srv/film/cut.md" });
    for (what, everything, args, text) in [("a .env", false, env.clone(), "KEY=1"), ("where everything is asked first", true, cut, "Cut 3")] {
        if everything {
            w.member.done("workspace.set_asks_first", json!({ "asks_first": "everything" }));
        }
        let why = through_as(&w, &bea, &view, "files.read_from_node", args.clone()).await.unwrap().unwrap_err();
        assert!(why.contains("has not answered yet") && !why.contains("studio"), "{what}: {why}");
        let open = asks().await.unwrap();
        assert_eq!(open.len(), 1, "{what}: {open:?}");
        assert_eq!(open[0].to.as_ref(), Some(&w.owner), "{what}: asked of who owns the machine");
        assert!(open[0].title.contains("Bea") && open[0].title.contains("studio"), "{what}: {}", open[0].title);
        let refusal = hers.ask(json!({ "do": "command", "name": "ask.answer", "args": yes(&open[0]) }));
        assert_eq!(refusal["ok"], false, "{what}: her yes was taken: {refusal}");
        through_as(&w, &bea, &view, "files.read_from_node", args.clone()).await.unwrap().unwrap_err();
        nothing_asked(&mut w.studio, what).await;
        // The owner's own View makes the same read: asked for itself.
        refused(&w, &view, "files.read_from_node", args.clone()).await;
        let both = asks().await.unwrap();
        assert_eq!(both.len(), 2, "{what}");
        let (for_bea, his) = if both[0].id == open[0].id { (&both[0], &both[1]) } else { (&both[1], &both[0]) };
        assert!(!his.title.contains("Bea"), "{}", his.title);
        // His yes to Bea's is spent by hers alone.
        w.member.done("ask.answer", yes(for_bea));
        refused(&w, &view, "files.read_from_node", args.clone()).await;
        nothing_asked(&mut w.studio, what).await;
        let reading = through_as(&w, &bea, &view, "files.read_from_node", args.clone());
        read_answered(&mut w.studio, text).await;
        assert_eq!(reading.await.unwrap().unwrap()["answer"]["piece"]["text"], text, "{what}");
        w.member.done("ask.answer", json!({ "ask": his.id, "part": his.parts[0].id, "value": { "kind": "no" }, "through": "the app" }));
        refused(&w, &view, "files.read_from_node", args).await;
        assert!(asks().await.unwrap().is_empty(), "{what}");
    }

    // The machine changes hands while its owner is asked: his yes, given
    // once it is no longer his, opens nothing.
    w.member.done("workspace.set_asks_first", json!({ "asks_first": "nothing" }));
    w.hub.nodes.files().set_host_ask_wait(Duration::from_secs(20));
    let waiting = through(&w, &view, "files.read_from_node", env.clone());
    let mut open = asks().await.unwrap();
    for _ in 0..200 {
        if !open.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
        open = asks().await.unwrap();
    }
    assert_eq!(open[0].to.as_ref(), Some(&w.owner));
    {
        let db = rusqlite::Connection::open(w.hub.config.record_path()).unwrap();
        db.busy_timeout(Duration::from_secs(5)).unwrap();
        db.execute("UPDATE r_node SET body = json_set(body, '$.paired_by', ?1) WHERE id = ?2", rusqlite::params![bea.as_str(), w.studio_id.as_str()]).unwrap();
    }
    w.member.done("ask.answer", yes(&open[0]));
    let why = waiting.await.unwrap().unwrap_err();
    assert!(why.contains("not its owner's"), "{why}");
    w.hub.nodes.files().set_host_ask_wait(Duration::from_millis(100));
    refused(&w, &view, "files.read_from_node", env).await;
    let now = asks().await.unwrap();
    assert!(now.iter().all(|ask| ask.to.as_ref() == Some(&bea)), "asked of who owns it now: {now:?}");
    nothing_asked(&mut w.studio, "the machine is Bea's now").await;
}
