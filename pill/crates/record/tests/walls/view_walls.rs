//! What a View may have run, and what it may read, on the owner's machines
//! (security audit 2026-12-24, C-1 and C-2).
//!
//! - A thread's publish approves an action by itself only where the thread
//!   runs, and only a plain one. On another machine, on a schedule, or given
//!   a secret or a sign-in, it waits for the owner's one yes, unless the turn
//!   carries his own word. Past a wall (a reader, a machine its work does not
//!   reach, any machine to a thread in an Isolated VM or a cloud sandbox) his
//!   word changes nothing.
//! - A script waiting for that yes waits still, whoever publishes the View
//!   again with it.
//! - A yes is to what it was given for: the script run by hand, or on a
//!   schedule no shorter than the one approved. One kept from before that
//!   was said lets nothing run.
//! - Where a thread runs is the hub's word, never what its row still names.
//! - A thread that only reads makes and changes no View.
//! - A View reads more folders only once a machine's owner said yes himself,
//!   to an ask a thread or the View raised, never at once on his word: that
//!   machine's owner is asked, and the yes gives what the ask showed, for the
//!   View where it was.
//! - A View on Home's sidebar is not there to a thread with a sealed side.
//!
//! Run with `cargo test -p pill-record --test walls view_walls::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::targets::ExecTarget;
use pill_proto::*;
use serde_json::json;

struct Rig {
    w: World,
    mac: NodeId,
    studio: NodeId,
    web: ProjectId,
    talk: ThreadId,
    /// What the hub says of where the turn runs
    /// (`SidebarPageUpsert::from_sandbox`): in a cloud sandbox or not,
    /// whatever its row names.
    boxed: bool,
    closures: u64,
}

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn blob(n: u64) -> String {
    format!("sha256:{n:064x}")
}

fn pair(w: &mut World, name: &str, key: u64) -> NodeId {
    made(&w.ok(w.member(), Command::NodePair(NodePair { id: None, name: name.into(), public_key: format!("sha256:{key:064x}") })))
}

fn row(w: &World, thread: &ThreadId) -> Thread {
    w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
}

/// Two machines of the owner's, a sandbox provider, a project, and a thread
/// of it whose turn another agent started: nobody told it to do anything.
fn rig() -> Rig {
    rig_on(World::new())
}

fn rig_on(mut w: World) -> Rig {
    let mac = pair(&mut w, "MacBook Pro", 1);
    let studio = pair(&mut w, "Studio", 2);
    w.ok(
        w.member(),
        command("sandbox_provider.add", json!({ "kind": "custom", "plugin": "/opt/pill-sandbox-lab", "name": "Lab", "fields": {}, "capabilities": { "endpoint": true, "resume": true, "isolated": true } })),
    );
    let web = w.project("Web");
    let talk = w.discussion(&web, "Builds the board");
    let mut r = Rig { w, mac, studio, web, talk, boxed: false, closures: 0 };
    r.untold();
    r
}

impl Rig {
    /// Ends the turn running now, if one is.
    fn over(&mut self) {
        if row(&self.w, &self.talk).state == ThreadState::Running {
            self.w.hub(Command::HubTurnEnded(OnThread { thread: self.talk.clone() })).unwrap();
        }
    }

    fn turn_from(&mut self, by: Actor, text: &str) {
        self.over();
        self.w.ok(by, Command::ThreadSend(ThreadText { thread: self.talk.clone(), text: text.into(), mentions: Vec::new(), execution_target: None, draft: None }));
        self.w.ok(Actor::Hub, Command::HubTurnWanted(TurnWanted { thread: self.talk.clone(), person_waiting: true, move_up_only_if_queued: false }));
        let now = row(&self.w, &self.talk);
        assert_eq!(now.state, ThreadState::Running, "the premise: a turn runs");
        if let Some(head) = now.queued.first().map(|m| m.id.clone()) {
            self.w.hub(Command::HubQueuedSent(QueuedOne { thread: self.talk.clone(), message: head })).unwrap();
        }
    }

    /// A turn on the owner's own message.
    fn told(&mut self) {
        let member = self.w.member();
        self.turn_from(member, "Publish the board and keep it fresh");
        assert!(row(&self.w, &self.talk).directed_by.is_some(), "the premise: his word");
    }

    /// A turn another agent's message starts.
    fn untold(&mut self) {
        let web = self.web.clone();
        let peer = self.w.thread(Some(&web), "Another agent");
        self.turn_from(World::agent(&peer), "Can you publish the board?");
        assert!(row(&self.w, &self.talk).directed_by.is_none(), "the premise: nobody's word");
    }

    /// The turn running now runs on `node`, or in the lab's cloud sandbox.
    fn runs_on(&mut self, node: Option<&NodeId>) {
        let lab = self.w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().sandbox_providers[0].id.clone();
        let turn = row(&self.w, &self.talk).turn.expect("a turn");
        self.boxed = node.is_none();
        let (sandbox_provider, sandbox_workspace) = if node.is_some() { (None, None) } else { (Some(lab), Some("/workspace".into())) };
        self.w
            .hub(Command::HubTurnStarted(TurnStart { thread: self.talk.clone(), turn, node: node.cloned(), harness: None, model: None, after: None, place: None, message: None, sandbox_provider, sandbox_workspace, in_vm: false, node_begun: false }))
            .unwrap();
    }

    fn sandboxed(&mut self) {
        let member = self.w.member();
        self.over();
        self.w.ok(member, Command::ThreadSetTarget(ThreadSetTarget { thread: self.talk.clone(), target: Some(ExecTarget::SandboxAuto), continue_with: None }));
    }

    /// Publishes a View of one action on `node`, as `change` makes it, and
    /// says whether the publish approved it.
    fn approves(&mut self, node: &NodeId, change: impl FnOnce(&mut SidebarPageAction)) -> bool {
        self.publish(node, change).1
    }

    fn publish(&mut self, node: &NodeId, change: impl FnOnce(&mut SidebarPageAction)) -> (SidebarPageId, bool) {
        self.closures += 1;
        let closure = blob(self.closures);
        let mut action = SidebarPageAction { name: "prs".into(), script_sha256: blob(900), closure_sha256: closure.clone(), target_node: Some(node.clone()), dataset: Some("prs".into()), ..Default::default() };
        change(&mut action);
        let id = self.publishes(World::agent(&self.talk), vec![action.clone()]);
        let approved = self.page(&id).approves(&action);
        (id, approved)
    }

    /// `by` publishes the board with `actions`, as they are.
    fn publishes(&mut self, by: Actor, actions: Vec<SidebarPageAction>) -> SidebarPageId {
        let from_sandbox = self.boxed && matches!(by, Actor::Thread { .. });
        let up = SidebarPageUpsert { project: Some(self.web.clone()), slug: Some("board".into()), title: Some("Board".into()), bundle_sha256: blob(1), actions: Some(actions), from_sandbox, ..Default::default() };
        let done = self.w.ok(by, Command::SidebarPageUpsert(up));
        let Output::SidebarPage { id, .. } = done.output else { panic!("{:?}", done.output) };
        id
    }

    /// Whether the live version's action `name` may run.
    fn runs(&self, id: &SidebarPageId, name: &str) -> bool {
        let page = self.page(id);
        page.approves(page.action(name).expect("a live action"))
    }

    /// The owner's yes in the View.
    fn owner_approves(&mut self, id: &SidebarPageId, name: &str) {
        let member = self.w.member();
        let yes = SidebarPageActionApprove::of(id.clone(), self.page(id).action(name).expect("a live action"));
        self.w.ok(member, Command::SidebarPageActionApprove(yes));
    }

    fn page(&self, id: &SidebarPageId) -> SidebarPage {
        self.w.store.find::<SidebarPage>(id.as_str()).unwrap().unwrap()
    }
}

fn plain(_: &mut SidebarPageAction) {}

fn scheduled(a: &mut SidebarPageAction) {
    a.schedule_ms = Some(600_000);
}

fn given_a_secret(a: &mut SidebarPageAction) {
    a.secret_refs = [("GITHUB_TOKEN".to_owned(), "github".to_owned())].into();
}

/// C-2 as it was found: a thread in a cloud sandbox had a program approved
/// on the owner's own machine by publishing it. Now nothing it publishes
/// there is until the owner says so in the View: on his own word too, and
/// whether or not the machine takes commands from elsewhere.
#[test]
fn a_sandboxed_thread_approves_nothing_on_the_owners_machine_though_he_told_it_to() {
    let mut r = rig();
    r.sandboxed();
    r.untold();
    r.runs_on(None);
    let mac = r.mac.clone();
    for (what, change) in [("a plain action", plain as fn(&mut SidebarPageAction)), ("one on a schedule", scheduled), ("one given a secret", given_a_secret)] {
        let (id, approved) = r.publish(&mac, change);
        assert!(!approved, "{what} was approved on the owner's machine by a sandboxed thread nobody told");
        // One yes of the owner's in the View is enough.
        r.owner_approves(&id, "prs");
        let live = r.page(&id);
        assert!(live.approves(&live.actions[0]), "{what}: his yes stands");
    }

    r.told();
    r.runs_on(None);
    let member = r.w.member();
    for enabled in [true, false] {
        r.w.ok(member.clone(), Command::NodeRemoteCommandsConfigure(NodeRemoteCommandsConfigure { node: mac.clone(), enabled }));
        for change in [plain as fn(&mut SidebarPageAction), scheduled, given_a_secret] {
            assert!(!r.approves(&mac, change), "on his own word, remote commands {enabled}");
        }
    }
    // The record's own word is enough, the hub saying nothing of a sandbox.
    r.boxed = false;
    assert!(!r.approves(&mac, plain), "as its row has it");
}

/// In its own cloud sandbox (an id the hub gives it, with no row in the
/// record) a plain action is approved with nothing asked; what outlives the
/// turn or is given a secret is still the owner's to say. The same id from
/// a thread that runs in no sandbox approves nothing.
#[test]
fn a_sandboxed_threads_plain_action_in_its_own_sandbox_is_approved_unasked() {
    let mut r = rig();
    let link: NodeId = IdGen::new().id(77);
    r.sandboxed();
    r.untold();
    r.runs_on(None);
    assert!(r.approves(&link, plain), "its own sandbox, nothing asked");
    let (id, approved) = r.publish(&link, scheduled);
    assert!(!approved, "a schedule goes on after the thread");
    assert!(!r.approves(&link, given_a_secret), "a secret is the owner's to give");
    let live = r.publish(&link, scheduled).0;
    assert_eq!(live, id);
    r.owner_approves(&id, "prs");
    let now = r.page(&id);
    assert!(now.approves(&now.actions[0]), "the owner may say yes to one there");
    r.told();
    r.runs_on(None);
    assert!(r.approves(&link, scheduled) && r.approves(&link, given_a_secret), "on his own word");

    // As the hub sends it, kept off every machine from when it came in: that
    // sandbox is no machine, and every machine is held by it still, though
    // the thread is on it by the time the record is told.
    let agent = World::agent(&r.talk);
    let mac = r.mac.clone();
    let kept_off = Shown::KeptOff { on: None };
    let asks = |r: &Rig, node: &NodeId, from_sandbox: bool, shown: &Shown| r.w.store.sidebar_page_publish_approves(&agent, &real("prs", node, None), from_sandbox, shown).unwrap();
    assert!(asks(&r, &link, true, &kept_off) && !asks(&r, &mac, true, &kept_off));
    let member = r.w.member();
    r.over();
    r.w.ok(member, Command::ThreadSetTarget(ThreadSetTarget { thread: r.talk.clone(), target: Some(ExecTarget::Node { node: mac.clone() }), continue_with: None }));
    r.told();
    r.runs_on(Some(&mac));
    assert!(asks(&r, &mac, false, &Shown::Unsaid), "the premise: on the machine now");
    assert!(!asks(&r, &mac, false, &kept_off), "sent from its sandbox, approved on the machine");

    let mut bare = rig();
    let mac = bare.mac.clone();
    bare.runs_on(Some(&mac));
    assert!(!bare.approves(&link, plain), "an id that is no node's approves nothing for a thread on a machine");
}

/// A thread on a machine of the owner's runs a plain action there as it
/// could by hand; another machine, a schedule or a secret needs his word.
#[test]
fn a_thread_on_a_machine_approves_a_plain_action_there_and_nothing_further() {
    let mut r = rig();
    let (mac, studio) = (r.mac.clone(), r.studio.clone());
    r.runs_on(Some(&mac));
    assert!(r.approves(&mac, plain), "where it runs");
    assert!(!r.approves(&mac, scheduled), "a schedule goes on after the thread");
    assert!(!r.approves(&mac, given_a_secret), "a secret is the owner's to give");
    assert!(!r.approves(&mac, |a| {
        a.dataset = None;
        a.auth_refs = [("GITHUB".to_owned(), "github".to_owned())].into();
    }), "so is a member's sign-in");
    assert!(!r.approves(&studio, plain), "another machine");
    r.told();
    r.runs_on(Some(&mac));
    assert!(r.approves(&mac, scheduled) && r.approves(&mac, given_a_secret) && r.approves(&studio, plain), "on his own word");
    // Where approvals ask first, his word is asked about too.
    let member = r.w.member();
    r.w.ok(member, Command::WorkspaceSetAsksFirst(SetAsksFirst { asks_first: AsksFirst::Commands }));
    assert!(!r.approves(&mac, plain) && !r.approves(&mac, scheduled));
}

/// The owner's word opens no wall: not out of an Isolated VM, nor onto a
/// machine the thread's work does not reach.
#[test]
fn the_owners_word_approves_nothing_from_a_vm_or_across_a_wall() {
    let mut r = rig();
    let (mac, studio) = (r.mac.clone(), r.studio.clone());
    // The Studio now serves another project's work alone.
    let books = r.w.project("Books");
    let place = r.w.store.all::<Place>().unwrap().into_iter().find(|p| p.node.as_ref() == Some(&studio)).expect("its place").id;
    let only = Reach { projects: ProjectReach::Only { projects: vec![books] }, threads: ThreadReach::None, ..Reach::nowhere() };
    let member = r.w.member();
    r.w.ok(member.clone(), Command::ReachSet(ReachSet { target: ReachTarget::Place { place }, reach: Some(only), force: true, inherit: false }));
    r.told();
    r.runs_on(Some(&mac));
    assert!(r.approves(&mac, scheduled), "the premise: his word counts here");
    assert!(!r.approves(&studio, plain) && !r.approves(&studio, scheduled), "a machine across the wall");

    let report = pill_proto::vm::VmReport { available: true, reason: None, driver: pill_proto::vm::VmDriverKind::VirtualizationFramework, settings: Default::default(), active: Vec::new() };
    r.w.hub(Command::HubNodeVmReported(NodeVmReported { node: mac.clone(), report })).unwrap();
    r.over();
    r.w.ok(member, Command::ThreadSetTarget(ThreadSetTarget { thread: r.talk.clone(), target: Some(format!("vm:{mac}").parse().unwrap()), continue_with: None }));
    r.told();
    for change in [plain as fn(&mut SidebarPageAction), scheduled, given_a_secret] {
        assert!(!r.approves(&mac, change), "from inside an Isolated VM");
    }
}

/// The word is the turn's, never a routine's: a turn a routine steered
/// carries none, whatever the row says beside it.
#[test]
fn a_routines_turn_approves_nothing_that_needs_the_owners_word() {
    let dir = std::env::temp_dir().join(format!("pill-view-walls-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut r = {
        let w = World::with(pill_record::SqliteStore::open(&path).unwrap());
        let mut r = Rig { w, mac: IdGen::new().id(1), studio: IdGen::new().id(2), web: IdGen::new().id(3), talk: IdGen::new().id(4), boxed: false, closures: 0 };
        r.mac = pair(&mut r.w, "MacBook Pro", 1);
        r.studio = pair(&mut r.w, "Studio", 2);
        r.w.ok(r.w.member(), command("sandbox_provider.add", json!({ "kind": "custom", "plugin": "/opt/pill-sandbox-lab", "name": "Lab", "fields": {}, "capabilities": { "endpoint": true, "resume": true, "isolated": true } })));
        r.web = r.w.project("Web");
        let web = r.web.clone();
        r.talk = r.w.discussion(&web, "Builds the board");
        r
    };
    r.told();
    let mac = r.mac.clone();
    r.runs_on(Some(&mac));
    assert!(r.approves(&mac, scheduled), "the premise: his word counts");
    let mut steered = row(&r.w, &r.talk);
    steered.turn_routine = Some(IdGen::new().id(9));
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute("UPDATE r_thread SET body = ?1 WHERE id = ?2", rusqlite::params![serde_json::to_string(&steered).unwrap(), r.talk.as_str()]).unwrap();
    assert!(!r.approves(&mac, scheduled), "a routine's run took the turn over");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A thread that only reads makes, changes, fills and hides no View, nor
/// asks for one to be deleted or to read more, though the owner told it to:
/// refused by the record itself, whatever its tools were.
#[test]
fn a_thread_that_only_reads_changes_no_view() {
    let mut r = rig();
    let mac = r.mac.clone();
    r.runs_on(Some(&mac));
    let (id, _) = r.publish(&mac, plain);
    let web = r.web.clone();
    let reviewer = r.w.role("Reviewer", |role| {
        role.scope = Scope::Project { project: web.clone() };
        role.reads_only = true;
    });
    r.talk = r.w.thread_in(&web, &reviewer, "Reviews the board");
    r.told();
    r.runs_on(Some(&mac));
    let before = r.page(&id);
    for (name, args) in [
        ("sidebar_page.upsert", json!({ "project": web, "slug": "mine", "title": "Mine", "bundle_sha256": blob(5) })),
        ("sidebar_page.upsert", json!({ "page": id, "bundle_sha256": blob(5) })),
        ("sidebar_page.update_meta", json!({ "page": id, "title": "Theirs" })),
        ("sidebar_page.archive", json!({ "page": id })),
        ("sidebar_page.unarchive", json!({ "page": id })),
        ("sidebar_page.revert", json!({ "page": id, "version": 1 })),
        ("sidebar_page.store_set", json!({ "page": id, "key": "k", "value": 1 })),
        ("sidebar_page.dataset_put", json!({ "page": id, "name": "prs", "error": "no" })),
        ("sidebar_page.delete", json!({ "page": id })),
        ("sidebar_page.allow_paths", json!({ "page": id, "node": mac, "paths": ["/srv/reports"] })),
    ] {
        let why = r.w.refused(World::agent(&r.talk), command(name, args));
        assert!(matches!(&why, Rejected::NotAllowed { reason } if reason.contains("only reads")), "{name}: {why:?}");
    }
    assert_eq!(r.page(&id), before);
}

fn allow(page: &SidebarPageId, node: &NodeId, paths: &[&str]) -> Command {
    command("sidebar_page.allow_paths", json!({ "page": page, "node": node, "paths": paths, "why": "The weekly numbers live there" }))
}

fn raised(applied: &Applied) -> Ask {
    match &applied.output {
        Output::Raised { ask } => (**ask).clone(),
        other => panic!("not asked: {other:?}"),
    }
}

fn says(ask: &Ask, value: AnswerValue) -> Command {
    Command::AskAnswer(AskAnswer { retention_sources: Default::default(), note_files: Vec::new(), note_stored: Vec::new(), note_refs: Vec::new(), kept_files: Vec::new(), ask: ask.id.clone(), part: ask.parts[0].id.clone(), value, through: "the app".into(), note: String::new(), expect_rev: None })
}

/// A thread asks for more folders for a View it published: always asked,
/// on the owner's own word too; his yes alone gives them, kept with the
/// View; the member takes them back; and moving the View lets them go.
#[test]
fn a_thread_asks_for_a_views_folders_and_only_the_owners_yes_gives_them() {
    let mut r = rig();
    let (mac, member) = (r.mac.clone(), r.w.member());
    r.told();
    r.runs_on(Some(&mac));
    let (id, _) = r.publish(&mac, plain);
    let agent = World::agent(&r.talk);
    let ask = raised(&r.w.ok(agent.clone(), allow(&id, &mac, &["/srv/reports"])));
    assert!(r.page(&id).read_grants.is_empty(), "nothing is given before the yes");
    let shown = serde_json::to_string(&ask.parts).unwrap();
    assert!(ask.title.contains("Board") && ask.title.contains("MacBook Pro") && shown.contains("/srv/reports") && shown.contains("The weekly numbers live there"), "{} {shown}", ask.title);
    assert!(member_answers_alone(&allow(&id, &mac, &["/srv/reports"])), "neither Hive nor the assistant answers for him");
    // No other thread answers it, and a no gives nothing.
    let peer = r.w.thread(Some(&r.web.clone()), "Peer");
    r.w.refused(World::agent(&peer), says(&ask, AnswerValue::Yes));
    r.w.ok(member.clone(), says(&ask, AnswerValue::No));
    assert!(r.page(&id).read_grants.is_empty());

    let ask = raised(&r.w.ok(agent.clone(), allow(&id, &mac, &["/srv/reports", "/srv/reports/"])));
    r.w.ok(member.clone(), says(&ask, AnswerValue::Yes));
    let given = r.page(&id).read_grants;
    assert_eq!(given.iter().map(|g| (g.node.clone(), g.path.as_str(), g.by.clone())).collect::<Vec<_>>(), vec![(mac.clone(), "/srv/reports", r.w.owner.clone())]);
    // Inside one it has already: nothing to ask.
    assert!(matches!(r.w.ok(agent, allow(&id, &mac, &["/srv/reports/2026"])).output, Output::Skipped { .. }));

    r.w.ok(member.clone(), command("sidebar_page.allow_paths", json!({ "page": id, "node": mac, "paths": ["/srv/reports"], "remove": true })));
    assert!(r.page(&id).read_grants.is_empty(), "taken back");
    r.w.ok(member.clone(), allow(&id, &mac, &["/srv/reports"]));
    assert_eq!(r.page(&id).read_grants.len(), 1, "the owner's own call asks nobody");
    let other = r.w.project("Books");
    r.w.ok(member, command("sidebar_page.update_meta", json!({ "page": id, "project": other })));
    assert!(r.page(&id).read_grants.is_empty(), "let go as it moved to another project");
}

/// What the owner is asked is what he reads: a control character, a
/// direction override or a zero-width mark in the reason, a path, one the
/// View has already or the machine's name is said by its code, whoever asks,
/// and to take back as to give. His yes gives the path as it was sent.
#[test]
fn an_ask_for_a_views_folders_hides_and_reorders_nothing() {
    let mut r = rig();
    let (mac, member) = (r.mac.clone(), r.w.member());
    r.told();
    r.runs_on(Some(&mac));
    let (id, _) = r.publish(&mac, plain);
    r.w.ok(member.clone(), command("node.rename", json!({ "node": mac, "name": "Mac\u{202E}Book" })));
    let (had, asked) = ("/srv/had\u{2067}gpj", "/srv/re\u{202E}stropers\u{200B}");
    r.w.ok(member.clone(), allow(&id, &mac, &[had]));
    let why = "Weekly\u{1b}[8m numbers\n\n\u{2066}and\u{2069}\u{200D} more \u{FEFF}";
    let call = |paths: &[&str], remove: bool| command("sidebar_page.allow_paths", json!({ "page": id, "node": mac, "paths": paths, "why": why, "remove": remove }));
    let words = |ask: &Ask| match &ask.parts[0].spec {
        PartSpec::Change { before, after, .. } => (ask.title.clone(), before.clone(), after.clone()),
        other => panic!("not a change: {other:?}"),
    };
    let said_why = "Why, as it was asked: Weekly\u{27E8}U+001B\u{27E9}[8m numbers \u{27E8}U+2066\u{27E9}and\u{27E8}U+2069\u{27E9}\u{27E8}U+200D\u{27E9} more \u{27E8}U+FEFF\u{27E9}";
    let view = Actor::Page { page: id.clone(), member: r.w.owner.clone() };
    for by in [World::agent(&r.talk), view] {
        let ask = raised(&r.w.ok(by.clone(), call(&[asked], false)));
        let (title, before, after) = words(&ask);
        assert_eq!(title, "Let the View \"Board\" read more folders on Mac\u{27E8}U+202E\u{27E9}Book", "{by:?}");
        assert_eq!(before, "/srv/had\u{27E8}U+2067\u{27E9}gpj", "{by:?}");
        assert_eq!(after, format!("/srv/re\u{27E8}U+202E\u{27E9}stropers\u{27E8}U+200B\u{27E9}\n{said_why}"), "{by:?}");
        assert!(![title, before, after].iter().any(|text| text.chars().any(|c| c != '\n' && pill_record::odd_char(c))), "{by:?}: every one of them");
        r.w.ok(member.clone(), says(&ask, AnswerValue::No));
    }

    let ask = raised(&r.w.ok(World::agent(&r.talk), call(&[asked], false)));
    r.w.ok(member.clone(), says(&ask, AnswerValue::Yes));
    assert_eq!(r.page(&id).read_grants.iter().map(|g| g.path.as_str()).collect::<Vec<_>>(), [had, asked], "the folders themselves");
    let (title, _, after) = words(&raised(&r.w.ok(World::agent(&r.talk), call(&[asked], true))));
    assert!(title.starts_with("Stop the View") && !format!("{title}{after}").chars().any(|c| c != '\n' && pill_record::odd_char(c)), "{title}: {after}");
}

/// What nobody may give a View, the owner included: keys, logins, Pill's
/// own data, a whole machine or home, a machine its work does not reach.
#[test]
fn no_yes_opens_keys_pills_own_data_or_a_machine_across_a_wall() {
    let mut r = rig();
    let (mac, studio, member) = (r.mac.clone(), r.studio.clone(), r.w.member());
    r.runs_on(Some(&mac));
    let (id, _) = r.publish(&mac, plain);
    let books = r.w.project("Books");
    let place = r.w.store.all::<Place>().unwrap().into_iter().find(|p| p.node.as_ref() == Some(&studio)).unwrap().id;
    let only = Reach { projects: ProjectReach::Only { projects: vec![books] }, threads: ThreadReach::None, ..Reach::nowhere() };
    r.w.ok(member.clone(), Command::ReachSet(ReachSet { target: ReachTarget::Place { place }, reach: Some(only), force: true, inherit: false }));
    let view = Actor::Page { page: id.clone(), member: r.w.owner.clone() };
    for by in [World::agent(&r.talk), member, view] {
        for never in ["/", "~", "/Users", "/Users/ana", "~/.ssh", "~/.ssh/id_ed25519", "~/.aws", "~/.pill", "~/.pill/node/threads", "~/Library/Keychains", "/srv/app/server.pem", "relative/path"] {
            let why = r.w.refused(by.clone(), allow(&id, &mac, &[never]));
            assert!(matches!(why, Rejected::Invalid { .. }), "{never} by {by:?}: {why:?}");
        }
        let across = r.w.refused(by.clone(), allow(&id, &studio, &["/srv/reports"]));
        let gone: NodeId = IdGen::new().id(5);
        let missing = r.w.refused(by.clone(), allow(&id, &gone, &["/srv/reports"]));
        assert_eq!(across.to_string().replace(studio.as_str(), "X"), missing.to_string().replace(gone.as_str(), "X"), "{by:?}: across a wall as not there");
    }
    assert!(r.page(&id).read_grants.is_empty());
}

/// A View asks for itself: the owner viewing it is asked, once for the same
/// folders and never more than a few at a time; nothing changes before his
/// yes. It asks for no other View, and takes nothing back.
#[test]
fn a_view_asks_for_its_own_folders_and_never_floods_the_owner() {
    let mut r = rig();
    let (mac, member) = (r.mac.clone(), r.w.member());
    r.runs_on(Some(&mac));
    let (id, _) = r.publish(&mac, plain);
    let view = Actor::Page { page: id.clone(), member: r.w.owner.clone() };
    let first = raised(&r.w.ok(view.clone(), allow(&id, &mac, &["/srv/a"])));
    assert_eq!(first.to.as_ref(), Some(&r.w.owner));
    assert!(matches!(&first.raised.by, Actor::Page { page, .. } if page == &id), "{:?}", first.raised.by);
    assert!(first.title.contains("Board"), "it says which View: {}", first.title);
    assert!(r.page(&id).read_grants.is_empty());
    assert!(matches!(r.w.refused(view.clone(), allow(&id, &mac, &["/srv/a"])), Rejected::Conflict { .. }), "the same ask again");
    for n in 1..SIDEBAR_PAGE_OPEN_ASKS_MOST {
        r.w.ok(view.clone(), allow(&id, &mac, &[&format!("/srv/b{n}")]));
    }
    assert!(matches!(r.w.refused(view.clone(), allow(&id, &mac, &["/srv/z"])), Rejected::Conflict { .. }), "no more at once");
    r.w.ok(member.clone(), says(&first, AnswerValue::Yes));
    assert_eq!(r.page(&id).granted_on(&mac), vec!["/srv/a".to_owned()]);

    r.w.refused(view.clone(), command("sidebar_page.allow_paths", json!({ "page": id, "node": mac, "paths": ["/srv/a"], "remove": true })));
    let up = SidebarPageUpsert { project: Some(r.web.clone()), slug: Some("other".into()), title: Some("Other".into()), bundle_sha256: blob(1), ..Default::default() };
    let Output::SidebarPage { id: other, .. } = r.w.ok(member, Command::SidebarPageUpsert(up)).output else { panic!() };
    assert!(matches!(r.w.refused(view, allow(&other, &mac, &["/srv/c"])), Rejected::NotFound { .. }), "another View's");
}

const SCRIPT: &str = "#!/bin/sh\ncat\n";

/// An action of `SCRIPT` on `node`, its closure the real one, as the hub
/// hashes it.
fn real(name: &str, node: &NodeId, schedule_ms: Option<u64>) -> SidebarPageAction {
    let mut action = SidebarPageAction { name: name.into(), script_sha256: sidebar_page_sha256(SCRIPT.as_bytes()), target_node: Some(node.clone()), dataset: Some(name.into()), schedule_ms, ..Default::default() };
    action.closure_sha256 = sidebar_page_closure(&action, SCRIPT, node);
    action
}

/// A script approved to run by hand runs on no schedule: not a twin in the
/// same publish, not once a schedule is put on it, not a shorter one than
/// was approved, nor by bringing a version back.
#[test]
fn a_yes_to_a_script_is_none_to_running_it_on_a_schedule() {
    let mut r = rig();
    let mac = r.mac.clone();
    r.runs_on(Some(&mac));
    let agent = World::agent(&r.talk);
    // Twins in one publish, in either order: one closure, one yes between
    // them, and only the plain one runs.
    for twins in [vec![real("a", &mac, None), real("b", &mac, Some(60_000))], vec![real("b", &mac, Some(60_000)), real("a", &mac, None)]] {
        assert_eq!(twins[0].closure_sha256, twins[1].closure_sha256, "the premise");
        let id = r.publishes(agent.clone(), twins);
        assert!(r.runs(&id, "a") && !r.runs(&id, "b"));
    }
    // Plain first (version 3), its schedule put on later (4).
    let id = r.publishes(agent.clone(), vec![real("prs", &mac, None)]);
    assert!(r.runs(&id, "prs"));
    r.publishes(agent.clone(), vec![real("prs", &mac, Some(600_000))]);
    assert!(!r.runs(&id, "prs"), "the plain yes let a schedule run");
    r.owner_approves(&id, "prs");
    assert!(r.runs(&id, "prs"));
    // Less often than he said: his yes holds. More often (6): asked again,
    // his yes to the slower one kept beside it.
    r.publishes(agent.clone(), vec![real("prs", &mac, Some(1_200_000))]);
    assert!(r.runs(&id, "prs"));
    r.publishes(agent.clone(), vec![real("prs", &mac, Some(60_000))]);
    assert!(!r.runs(&id, "prs"), "a shorter schedule than he approved");
    let fast = r.page(&id).version;
    r.publishes(agent.clone(), vec![real("prs", &mac, Some(600_000))]);
    assert!(r.runs(&id, "prs"));
    // Brought back, a version runs as far as he approved, no further, by
    // whoever brings it back.
    for by in [agent.clone(), r.w.member()] {
        r.w.ok(by.clone(), Command::SidebarPageRevert(SidebarPageRevert { page: id.clone(), version: Some(fast) }));
        assert!(!r.runs(&id, "prs"), "{by:?} brought back a schedule he never approved");
        r.publishes(agent.clone(), vec![real("prs", &mac, None)]);
        assert!(r.runs(&id, "prs"));
    }
    // On his own word a thread's publish approves the schedule with it.
    r.told();
    r.runs_on(Some(&mac));
    r.publishes(agent, vec![real("prs", &mac, Some(60_000))]);
    assert!(r.runs(&id, "prs"));
    assert_eq!(r.page(&id).approved.len(), 1, "one entry for the closure there");
}

/// A script waiting for the owner's yes waits still when the View is
/// published again with it as it is, or on another schedule, by a thread on
/// the machine and on his own word: whoever sends it again did not write it.
#[test]
fn a_waiting_script_sent_again_waits_still_on_any_schedule() {
    let mut r = rig();
    let mac = r.mac.clone();
    r.runs_on(Some(&mac));
    let agent = World::agent(&r.talk);
    let id = r.publishes(agent.clone(), vec![real("prs", &mac, Some(60_000))]);
    assert!(!r.runs(&id, "prs"), "the premise: nobody's word for a schedule");
    r.told();
    r.runs_on(Some(&mac));
    let member = r.w.member();
    for by in [agent.clone(), member] {
        for every in [Some(60_000), Some(600_000), None] {
            r.publishes(by.clone(), vec![real("prs", &mac, every)]);
            assert!(!r.runs(&id, "prs"), "{by:?}, every {every:?}");
        }
    }
    r.owner_approves(&id, "prs");
    assert!(r.runs(&id, "prs"));
    // Approved by hand, it is waiting no more: a schedule put on it on his
    // own word is approved with it.
    r.publishes(agent, vec![real("prs", &mac, Some(60_000))]);
    assert!(r.runs(&id, "prs"));
}

fn on_disk(name: &str) -> (Rig, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-view-walls-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let r = rig_on(World::with(pill_record::SqliteStore::open(&path).unwrap()));
    (r, path)
}

fn edit_row(path: &std::path::Path, table: &str, id: &str, change: impl FnOnce(&mut serde_json::Value)) {
    let conn = rusqlite::Connection::open(path).unwrap();
    let body: String = conn.query_row(&format!("SELECT body FROM {table} WHERE id = ?1"), [id], |row| row.get(0)).unwrap();
    let mut body: serde_json::Value = serde_json::from_str(&body).unwrap();
    change(&mut body);
    conn.execute(&format!("UPDATE {table} SET body = ?1 WHERE id = ?2"), rusqlite::params![body.to_string(), id]).unwrap();
}

/// An approval kept from before its rules were (whoever gave it cannot be
/// told) lets nothing run after an upgrade: not in the live version, nor in
/// one brought back. The owner approves again; and a plain action published
/// again, as it is, by a thread where it runs is approved as a new one is.
#[test]
fn approvals_from_before_the_rules_run_nothing_until_they_are_given_again() {
    let (mut r, path) = on_disk("legacy");
    let mac = r.mac.clone();
    r.told();
    r.runs_on(Some(&mac));
    let agent = World::agent(&r.talk);
    let slow = |mac: &NodeId| { let mut a = real("prs", mac, Some(600_000)); a.timeout_ms = Some(31_000); a.closure_sha256 = sidebar_page_closure(&a, SCRIPT, mac); a };
    let id = r.publishes(agent.clone(), vec![slow(&mac)]);
    r.publishes(agent.clone(), vec![real("prs", &mac, None)]);
    assert!(r.runs(&id, "prs") && r.page(&id).approved.len() == 2, "the premise");
    // As a build before wrote them.
    edit_row(&path, "r_sidebar_page", id.as_str(), |body| {
        for approval in body["approved"].as_array_mut().unwrap() {
            let approval = approval.as_object_mut().unwrap();
            approval.remove("policy_version");
            approval.remove("approved_schedule_ms");
        }
    });
    let kept = r.page(&id).approved;
    assert!(kept.iter().all(|a| a.policy_version == 0), "{kept:?}");
    assert!(!r.runs(&id, "prs"), "an old approval let the live version run");
    let owner = r.w.member();
    r.w.ok(owner, Command::SidebarPageRevert(SidebarPageRevert { page: id.clone(), version: Some(1) }));
    assert!(!r.runs(&id, "prs"), "an old approval let a version brought back run");
    r.owner_approves(&id, "prs");
    assert!(r.runs(&id, "prs"), "given again");
    // Nobody's word now: the plain one again, waiting by an old approval.
    r.untold();
    r.runs_on(Some(&mac));
    let member = r.w.member();
    r.w.ok(member, Command::SidebarPageRevert(SidebarPageRevert { page: id.clone(), version: Some(2) }));
    assert!(!r.runs(&id, "prs"));
    r.publishes(agent, vec![real("prs", &mac, None)]);
    assert!(r.runs(&id, "prs"), "published again as it is, where the thread runs");
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

/// Where a thread runs is what the hub says, not what its row names. A
/// helper run in its parent's cloud sandbox, whose row, role or place names
/// the owner's machine, runs on no machine: a plain action there is the
/// owner's to approve, one in the sandbox is not. A thread moved from its
/// sandbox to a machine runs on the machine, and in that sandbox no more.
#[test]
fn a_thread_run_in_a_sandbox_has_no_machine_of_its_own_whatever_its_row_names() {
    let mut r = rig();
    let (mac, link) = (r.mac.clone(), IdGen::new().id(77));
    r.runs_on(Some(&mac));
    assert!(r.approves(&mac, plain) && !r.approves(&link, plain), "on the machine its row names");
    r.boxed = true;
    assert_eq!(row(&r.w, &r.talk).node.as_ref(), Some(&mac), "the premise: its row names the machine");
    assert!(!r.approves(&mac, plain), "from its parent's sandbox, approved on the owner's machine");
    assert!(r.approves(&link, plain), "in the sandbox it runs in");
    let member = r.w.member();
    r.w.ok(member.clone(), Command::NodeRemoteCommandsConfigure(NodeRemoteCommandsConfigure { node: mac.clone(), enabled: false }));
    r.told();
    assert!(!r.approves(&mac, plain), "nor on his word where commands from elsewhere are off");
    r.w.ok(member, Command::NodeRemoteCommandsConfigure(NodeRemoteCommandsConfigure { node: mac.clone(), enabled: true }));
    assert!(!r.approves(&mac, plain) && !r.approves(&mac, scheduled), "nor where they are on");
    assert!(r.approves(&link, scheduled), "in its sandbox, on his word");
    r.boxed = false;

    // In a sandbox of its own, then moved to the machine.
    let mut moved = rig();
    let mac = moved.mac.clone();
    moved.sandboxed();
    moved.untold();
    moved.runs_on(None);
    assert!(moved.approves(&link, plain) && !moved.approves(&mac, plain));
    let member = moved.w.member();
    moved.over();
    moved.w.ok(member, Command::ThreadSetTarget(ThreadSetTarget { thread: moved.talk.clone(), target: Some(ExecTarget::Node { node: mac.clone() }), continue_with: None }));
    moved.untold();
    moved.runs_on(Some(&mac));
    assert!(moved.approves(&mac, plain) && !moved.approves(&link, plain), "on the machine it was moved to");
}

fn asked_paths(ask: &Ask) -> SidebarPageAllowPaths {
    let PartSpec::Change { of: Some(ChangeOf::Setting { command }), .. } = &ask.parts[0].spec else { panic!("{ask:?}") };
    let Command::SidebarPageAllowPaths(asked) = &**command else { panic!("{command:?}") };
    asked.clone()
}

/// The board, published by the rig's thread, and who may ask for its
/// folders: the thread, and the View itself.
fn board(r: &mut Rig) -> (SidebarPageId, [Actor; 2]) {
    let mac = r.mac.clone();
    r.runs_on(Some(&mac));
    let (id, _) = r.publish(&mac, plain);
    let by = [World::agent(&r.talk), Actor::Page { page: id.clone(), member: r.w.owner.clone() }];
    (id, by)
}

/// A yes gives what the ask showed: a folder the View had by its project as
/// it was asked, and so left out of what the owner read, is not given by
/// that yes once the project no longer sends it.
#[test]
fn a_yes_gives_a_view_no_more_than_the_ask_showed() {
    let mut r = rig();
    let (mac, member, web) = (r.mac.clone(), r.w.member(), r.web.clone());
    let (id, by) = board(&mut r);
    for asker in by {
        r.w.ok(member.clone(), command("project.set_sent", json!({ "project": web, "sent": { "folders": ["/srv/film"] } })));
        let ask = raised(&r.w.ok(asker.clone(), allow(&id, &mac, &["/srv/film/cuts/", "/srv/reports/"])));
        let PartSpec::Change { after, .. } = &ask.parts[0].spec else { panic!() };
        assert!(after.contains("/srv/reports") && !after.contains("/srv/film"), "{after}");
        let kept = asked_paths(&ask);
        assert_eq!((kept.paths, kept.asked_on), (vec!["/srv/reports".to_owned()], Some(web.to_string())), "kept as it was shown");
        r.w.ok(member.clone(), command("project.set_sent", json!({ "project": web, "sent": { "folders": [] } })));
        r.w.ok(member.clone(), says(&ask, AnswerValue::Yes));
        assert_eq!(r.page(&id).granted_on(&mac), vec!["/srv/reports".to_owned()], "{asker:?}");
        r.w.ok(member.clone(), command("sidebar_page.allow_paths", json!({ "page": id, "node": mac, "paths": ["/srv/reports"], "remove": true })));
    }
}

/// A View moved to another sidebar, or deleted, takes the open asks for its
/// folders with it, whoever raised them; and one whose machine is walled
/// off from it meanwhile gives nothing on a yes, the ask closed.
#[test]
fn an_ask_for_a_views_folders_ends_when_the_view_moves_or_loses_the_machine() {
    for from_view in [false, true] {
        let mut r = rig();
        let (mac, member) = (r.mac.clone(), r.w.member());
        let (id, by) = board(&mut r);
        let asker = by[usize::from(from_view)].clone();
        let books = r.w.project("Books");
        let open = raised(&r.w.ok(asker.clone(), allow(&id, &mac, &["/srv/reports"])));
        r.w.ok(member.clone(), command("sidebar_page.update_meta", json!({ "page": id, "title": "Boards" })));
        assert_eq!(r.w.ask(&open.id).state, AskState::Open, "renamed, it is asked still");
        r.w.ok(member.clone(), command("sidebar_page.update_meta", json!({ "page": id, "project": books })));
        assert_eq!(r.w.ask(&open.id).state, AskState::Withdrawn, "{asker:?}: moved");
        r.w.refused(member.clone(), says(&open, AnswerValue::Yes));
        assert!(r.page(&id).read_grants.is_empty());
        // Back where it was, the old ask stays closed.
        r.w.ok(member.clone(), command("sidebar_page.update_meta", json!({ "page": id, "project": r.web })));
        r.w.refused(member.clone(), says(&open, AnswerValue::Yes));
        assert!(r.page(&id).read_grants.is_empty());

        let walled = raised(&r.w.ok(asker.clone(), allow(&id, &mac, &["/srv/reports"])));
        let place = r.w.store.all::<Place>().unwrap().into_iter().find(|p| p.node.as_ref() == Some(&mac)).unwrap().id;
        let reach = |only: Option<Reach>| Command::ReachSet(ReachSet { target: ReachTarget::Place { place: place.clone() }, reach: only, force: true, inherit: false });
        // A machine a turn runs on is not walled off from it.
        r.over();
        r.w.ok(member.clone(), reach(Some(Reach { projects: ProjectReach::Only { projects: vec![books] }, threads: ThreadReach::None, ..Reach::nowhere() })));
        r.w.ok(member.clone(), says(&walled, AnswerValue::Yes));
        assert_eq!(r.w.ask(&walled.id).state, AskState::Withdrawn, "{asker:?}: out of reach");
        assert!(r.page(&id).read_grants.is_empty());

        r.w.ok(member.clone(), reach(Some(Reach::everywhere())));
        let gone = raised(&r.w.ok(asker.clone(), allow(&id, &mac, &["/srv/reports"])));
        r.w.ok(member, command("sidebar_page.delete", json!({ "page": id })));
        assert_eq!(r.w.ask(&gone.id).state, AskState::Withdrawn, "{asker:?}: deleted");
    }
}

/// The same folders written another way are the same ask.
#[test]
fn a_view_asks_once_for_the_same_folders_however_it_writes_them() {
    let mut r = rig();
    let mac = r.mac.clone();
    let (id, [_, view]) = board(&mut r);
    raised(&r.w.ok(view.clone(), allow(&id, &mac, &["/srv/a", "/srv/b"])));
    for again in [vec!["/srv/a/", "/srv/b"], vec!["/srv/b", "/srv/a"], vec!["/srv/b//", "/srv/a", "/srv/a/"]] {
        assert!(matches!(r.w.refused(view.clone(), allow(&id, &mac, &again)), Rejected::Conflict { .. }), "{again:?}");
    }
    raised(&r.w.ok(view, allow(&id, &mac, &["/srv/a"])));
}

fn another_member(path: &std::path::Path) -> MemberId {
    let id: MemberId = "mem_01JD00000000000000000000BE".parse().unwrap();
    let row = Member { id: id.clone(), name: "Bea".into(), role: MemberRole::Member, revoked: false, whats_new_seen: None, ui_prefs: None, notification_prefs: None, in_app_read_at: None, rev: Revision(1), created_rev: Revision(1) };
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.execute("INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) VALUES (?1, 1, 1, 0, ?2, 0)", rusqlite::params![id.as_str(), serde_json::to_string(&row).unwrap()]).unwrap();
    id
}

/// Folders on another member's machine are asked of that member, whoever
/// asks: the workspace's owner, viewing the View or told by its thread,
/// neither is asked nor answers for them. A machine whose owner left has
/// nobody to ask; and what was given on one revoked since is the workspace
/// owner's to take back.
#[test]
fn folders_on_another_members_machine_are_asked_of_that_member() {
    let (mut r, path) = on_disk("beas");
    let bea = another_member(&path);
    let theirs = Actor::Member { member: bea.clone() };
    let laptop: NodeId = made(&r.w.ok(theirs.clone(), Command::NodePair(NodePair { id: None, name: "Bea's laptop".into(), public_key: format!("sha256:{:064x}", 3) })));
    let owner = r.w.member();
    let (id, by) = board(&mut r);
    for (n, asker) in by.iter().enumerate() {
        let folder = format!("/srv/r{n}");
        let ask = raised(&r.w.ok(asker.clone(), allow(&id, &laptop, &[&folder])));
        assert_eq!(ask.to.as_ref(), Some(&bea), "{asker:?}");
        r.w.refused(owner.clone(), says(&ask, AnswerValue::Yes));
        assert_eq!(r.page(&id).granted_on(&laptop).len(), n, "nothing given on another's word");
        r.w.ok(theirs.clone(), says(&ask, AnswerValue::Yes));
        assert!(r.page(&id).granted_on(&laptop).contains(&folder));
    }
    // One of the owner's own is asked of him.
    let mac = r.mac.clone();
    assert_eq!(raised(&r.w.ok(by[0].clone(), allow(&id, &mac, &["/srv/mine"]))).to.as_ref(), Some(&r.w.owner.clone()));

    // While Bea has it, the workspace's owner takes nothing back there.
    let back = |paths: &[&str]| command("sidebar_page.allow_paths", json!({ "page": id, "node": laptop, "paths": paths, "remove": true }));
    assert!(matches!(r.w.refused(owner.clone(), back(&["/srv/r0"])), Rejected::NotAllowed { .. }));
    // Bea is gone: nobody to ask, and nothing given.
    edit_row(&path, "r_member", bea.as_str(), |body| body["revoked"] = json!(true));
    for asker in &by {
        assert!(matches!(r.w.refused(asker.clone(), allow(&id, &laptop, &["/srv/more"])), Rejected::NotAllowed { .. }), "{asker:?}");
    }
    assert!(matches!(r.w.refused(owner.clone(), allow(&id, &laptop, &["/srv/more"])), Rejected::NotAllowed { .. }), "nor may the workspace's owner give more there");
    r.w.ok(owner.clone(), back(&["/srv/r0"]));
    // The machine revoked too: what is left is still his to clear.
    r.w.ok(owner.clone(), command("node.revoke", json!({ "node": laptop })));
    r.w.ok(owner, back(&["/srv/r1"]));
    assert!(r.page(&id).granted_on(&laptop).is_empty());
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

/// A View on Home's sidebar is no more there to a sealed project's thread
/// than one never made: it neither asks for its folders nor for it to go.
#[test]
fn a_home_view_is_not_there_to_a_thread_behind_a_wall() {
    let mut r = rig();
    let (mac, member) = (r.mac.clone(), r.w.member());
    let up = SidebarPageUpsert { home: true, slug: Some("everything".into()), title: Some("Everything".into()), bundle_sha256: blob(1), ..Default::default() };
    let Output::SidebarPage { id: home, .. } = r.w.ok(member.clone(), Command::SidebarPageUpsert(up)).output else { panic!() };
    let open = World::agent(&r.talk);
    raised(&r.w.ok(open.clone(), allow(&home, &mac, &["/srv/reports"])));

    let vault = r.w.project("Client books");
    let wall = made::<CompartmentId>(&r.w.ok(member.clone(), command("compartment.create", json!({ "name": "Client", "sealed": true }))));
    r.w.ok(member.clone(), command("project.set_compartment", json!({ "project": vault, "compartment": wall })));
    let inside = World::agent(&r.w.discussion(&vault, "Keeps the books"));
    let missing: SidebarPageId = IdGen::new().id(9);
    let before = r.w.store.all::<Ask>().unwrap().len();
    let ask_for = |page: &SidebarPageId| allow(page, &mac, &["/srv/reports"]);
    let ask_gone = |page: &SidebarPageId| command("sidebar_page.delete", json!({ "page": page }));
    for (what, sent) in [("its folders", &ask_for as &dyn Fn(&SidebarPageId) -> Command), ("its end", &ask_gone)] {
        let there = r.w.refused(inside.clone(), sent(&home));
        let never = r.w.refused(inside.clone(), sent(&missing));
        assert!(matches!(there, Rejected::NotFound { .. }), "{what}: {there:?}");
        assert_eq!(there.to_string().replace(home.as_str(), "X"), never.to_string().replace(missing.as_str(), "X"), "{what}");
    }
    assert_eq!(r.w.store.all::<Ask>().unwrap().len(), before, "nobody was asked");
    raised(&r.w.ok(open, ask_gone(&home)));
}

/// A View in a sealed project is no more there to a thread outside it than
/// one never made, whatever it was let read already: "it may read those
/// already" would say it is there, and what it reads.
#[test]
fn a_sealed_projects_view_says_nothing_of_its_folders_to_a_thread_outside() {
    let mut r = rig();
    let (mac, member) = (r.mac.clone(), r.w.member());
    let vault = r.w.project("Client books");
    let up = SidebarPageUpsert { project: Some(vault.clone()), slug: Some("books".into()), title: Some("Books".into()), bundle_sha256: blob(1), ..Default::default() };
    let Output::SidebarPage { id: books, .. } = r.w.ok(member.clone(), Command::SidebarPageUpsert(up)).output else { panic!() };
    r.w.ok(member.clone(), allow(&books, &mac, &["/srv/reports"]));
    let wall = made::<CompartmentId>(&r.w.ok(member.clone(), command("compartment.create", json!({ "name": "Client", "sealed": true }))));
    r.w.ok(member, command("project.set_compartment", json!({ "project": vault, "compartment": wall })));
    let outside = World::agent(&r.talk);
    let missing: SidebarPageId = IdGen::new().id(9);
    let never = r.w.refused(outside.clone(), allow(&missing, &mac, &["/srv/reports"]));
    for paths in [["/srv/reports"], ["/srv/books"]] {
        let there = r.w.refused(outside.clone(), allow(&books, &mac, &paths));
        assert!(matches!(there, Rejected::NotFound { .. }), "{paths:?}: {there:?}");
        assert_eq!(there.to_string().replace(books.as_str(), "X"), never.to_string().replace(missing.as_str(), "X"), "{paths:?}");
    }
}

/// An open ask for a View's folders holds a command a build before cannot
/// read. The record says so by its version: such a build refuses the file
/// whole, untouched, rather than fail on every read of its open asks.
#[test]
fn a_build_from_before_refuses_a_record_with_a_views_folders_asked() {
    use pill_record::{migrate_to, user_version, MigrateError, CURRENT_SCHEMA_VERSION, MIGRATIONS};
    let (mut r, path) = on_disk("rollback");
    let mac = r.mac.clone();
    let (id, by) = board(&mut r);
    let asked: Vec<AskId> = by.iter().enumerate().map(|(n, asker)| raised(&r.w.ok(asker.clone(), allow(&id, &mac, &[&format!("/srv/r{n}")]))).id).collect();
    drop(r);
    let body = |ask: &AskId| -> String { rusqlite::Connection::open(&path).unwrap().query_row("SELECT body FROM r_ask WHERE id = ?1", [ask.as_str()], |row| row.get(0)).unwrap() };
    let before: Vec<String> = asked.iter().map(body).collect();
    assert!(before.iter().all(|body| body.contains("sidebar_page.allow_paths")), "the premise: {before:?}");
    // As the release before opens it: a schema earlier, and the steps it
    // knows.
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    let before_it = CURRENT_SCHEMA_VERSION - 1;
    let refused = migrate_to(&mut conn, before_it, &MIGRATIONS[..before_it as usize]).unwrap_err();
    assert!(matches!(refused, MigrateError::Newer { found, supported } if (found, supported) == (CURRENT_SCHEMA_VERSION, before_it)), "{refused}");
    assert_eq!(user_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);
    drop(conn);
    assert_eq!(asked.iter().map(body).collect::<Vec<_>>(), before, "left as it was");
    // This build reads them.
    let store = pill_record::SqliteStore::open(&path).unwrap();
    assert!(asked.iter().all(|ask| store.find::<Ask>(ask.as_str()).unwrap().is_some_and(|ask| ask.state == AskState::Open)));
    drop(store);
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
