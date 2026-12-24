//! A pull request's tie sets off a routine only where `Viewer::sees_pr_link`
//! would show it: its Git account, its pin and its reach count, not only
//! the project, thread and item it names.
//!
//! - A tie whose Git account is gone (removed once its pull requests
//!   closed) sets off no routine: what it was kept for cannot be told.
//! - A tie on an account kept for a sealed compartment (it names a sealed
//!   project, compartment, thread or line, or leaves one out by `except`)
//!   sets off a routine only when the account's reach covers both the work
//!   the tie is placed on and the routine's own work. A Client A account
//!   tied onto open work, Home, another project in Client A's vault or
//!   another vault sets off nothing; one kept for Client A and Home sets
//!   off only the workspace's and Client A's routines on a Home tie.
//! - An account that names nothing sealed is never a wall for routines,
//!   as it is not for sight (`#9451` N2): one kept for an open project
//!   still sets off the routines of the work it is tied on.
//! - A tie in no project is pinned to the wall it was made on
//!   (`PrLink.wall`): once its work is on another wall (moved, or sealed
//!   after), or the pin's compartment is gone, or it was made across a
//!   wall, it sets off no routine. A tie from before pins (no project, no
//!   pin) whose thread, item or item's thread is in a project now sets off
//!   none either; one whose work never moved still sets off as before.
//!
//! `itm_01M9P2NWAR8YVVWPM618WGF13R` (`#9394` / `#9451` N2/N6, `#11346` N5).
//!
//! Run with `cargo test -p pill-record --test sealed_routines sealed_routine_pr_link_reach::`.

use crate::common;

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use common::*;
use pill_proto::command::*;
use pill_proto::*;

// Every routine scope a tie is checked against, by name: the workspace,
// the open `launch` and `marketing`, and the sealed `client_a`,
// `client_a2` (Vault A) and `client_b` (Vault B).

/// The open routines: the workspace's and each open project's. Home work
/// (outside projects) sets off these alone, never a sealed compartment's
/// (`itm_01M9ZYHZ8NNRKSF1R73Y8ETNDE`, `#20129`).
const OPEN: &[&str] = &["workspace", "launch", "marketing"];
const NOBODY: &[&str] = &[];

struct Projects {
    /// Open.
    launch: ProjectId,
    /// Open.
    marketing: ProjectId,
    /// Sealed in Vault A.
    client_a: ProjectId,
    /// Sealed in Vault A beside `client_a`.
    client_a2: ProjectId,
    /// Sealed in Vault B.
    client_b: ProjectId,
}

struct Vaults {
    vault_a: CompartmentId,
    vault_b: CompartmentId,
}

/// The five projects, all open until [`seal`] runs.
fn projects(w: &mut World) -> Projects {
    Projects {
        launch: w.project("Spring launch"),
        marketing: w.project("Marketing"),
        client_a: w.project("Client A"),
        client_a2: w.project("Client A, second matter"),
        client_b: w.project("Client B"),
    }
}

fn vault(w: &mut World, projects: &[&ProjectId], name: &str) -> CompartmentId {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(vault.clone()) }));
    }
    vault
}

/// Client A and its second matter in Vault A, Client B in Vault B.
fn seal(w: &mut World, p: &Projects) -> Vaults {
    Vaults { vault_a: vault(w, &[&p.client_a, &p.client_a2], "Vault A"), vault_b: vault(w, &[&p.client_b], "Vault B") }
}

/// A world with every wall up.
fn sealed_world() -> (World, Projects, Vaults) {
    let mut w = World::new();
    let p = projects(&mut w);
    let v = seal(&mut w, &p);
    (w, p, v)
}

fn scopes(p: &Projects) -> [(&'static str, Scope); 6] {
    let of = |project: &ProjectId| Scope::Project { project: project.clone() };
    [
        ("workspace", Scope::Workspace),
        ("launch", of(&p.launch)),
        ("client_a", of(&p.client_a)),
        ("client_b", of(&p.client_b)),
        ("client_a2", of(&p.client_a2)),
        ("marketing", of(&p.marketing)),
    ]
}

// ------------------------------------------------------------- reaches

fn only(projects: &[&ProjectId]) -> Reach {
    Reach { projects: ProjectReach::Only { projects: projects.iter().map(|p| (*p).clone()).collect() }, ..Reach::nowhere() }
}

fn only_and_home(projects: &[&ProjectId]) -> Reach {
    Reach { threads: ThreadReach::AllOutside, ..only(projects) }
}

fn in_compartment(compartment: &CompartmentId) -> Reach {
    Reach { projects: ProjectReach::Compartments { compartments: vec![compartment.clone()] }, ..Reach::nowhere() }
}

fn everywhere_but(projects: &[&ProjectId]) -> Reach {
    Reach { except: projects.iter().map(|p| (*p).clone()).collect(), ..Reach::everywhere() }
}

// ------------------------------------------------------------- commands

/// A Git account, signed in through pill.dev, reaching `reach` (none:
/// everywhere).
fn account(w: &mut World, login: &str, reach: Option<Reach>) -> GitAccountId {
    let id: GitAccountId = made(&w.ok(
        w.member(),
        Command::GitAccountAdd(GitAccountAdd {
            id: None,
            forge: Forge::Github,
            host: String::new(),
            base_url: None,
            login: login.into(),
            sign_in: GitSignIn::App { secret_ref: format!("git/{login}"), how: GitAuth::Token },
            token: None,
        }),
    ));
    if let Some(reach) = reach {
        w.ok(w.member(), Command::ReachSet(ReachSet { inherit: false, target: ReachTarget::GitAccount { git_account: id.clone() }, reach: Some(reach), force: false }));
    }
    id
}

/// The seq of the one event of `kind` a command made.
fn seq_of(applied: &Applied, kind: EventKind) -> u64 {
    let found = events_of(&applied.events, kind);
    assert_eq!(found.len(), 1, "one {kind:?}: {:?}", applied.events);
    found[0].seq
}

/// The member ties pull request `number` with `git_account`: the tie and
/// the seq of its `pr.linked`.
fn tie(w: &mut World, number: u64, git_account: &GitAccountId, item: Option<&ItemId>, thread: Option<&ThreadId>) -> (PrLinkId, u64) {
    let applied = w.ok(
        w.member(),
        Command::PrLink(PrLinkAdd { id: None, repo: "studio/site".into(), number, url: String::new(), git_account: Some(git_account.clone()), item: item.cloned(), thread: thread.cloned() }),
    );
    (made(&applied), seq_of(&applied, EventKind::PrLinked))
}

/// The forge says what the pull request is now: the seq of its
/// `pr.checked`.
fn checked_as(w: &mut World, link: &PrLinkId, state: PrState) -> u64 {
    let applied = w
        .hub(Command::HubPrChecked(PrChecked { pr_link: link.clone(), state, title: None, url: None, branch: None, fork: None, checks: Vec::new(), reviews: Vec::new() }))
        .unwrap();
    seq_of(&applied, EventKind::PrChecked)
}

fn recheck(w: &mut World, link: &PrLinkId) -> u64 {
    checked_as(w, link, PrState::Open)
}

/// A tie and both its events: `pr.linked` and a `pr.checked`.
fn tied(w: &mut World, number: u64, git_account: &GitAccountId, item: Option<&ItemId>, thread: Option<&ThreadId>) -> (PrLinkId, u64, u64) {
    let (link, linked) = tie(w, number, git_account, item, thread);
    let checked = recheck(w, &link);
    (link, linked, checked)
}

fn link_of(w: &World, link: &PrLinkId) -> PrLink {
    w.store.find::<PrLink>(link.as_str()).unwrap().expect("the tie is kept")
}

/// An item in `project`, under a fresh outcome.
fn project_item(w: &mut World, project: &ProjectId, title: &str) -> ItemId {
    let outcome = w.outcome(project, &format!("Outcome for {title}"));
    w.file(w.member(), item_under(&outcome, title)).0
}

/// An item owed by `owner`, in no project, under no outcome.
fn owed_item(w: &mut World, owner: &ThreadId, title: &str) -> ItemId {
    let mut file = item_under(&"out_01JD0000000000000000000000".parse().unwrap(), title);
    file.outcome = None;
    file.thread = Some(owner.clone());
    w.file(w.member(), file).0
}

/// A helper of `root` outside projects, started by the member.
fn helper_of(w: &mut World, root: &ThreadId, title: &str) -> ThreadId {
    let mut create = new_thread(None, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

fn move_item(w: &mut World, item: &ItemId, to: &ProjectId) {
    w.ok(w.member(), Command::ItemMove(ItemMove { item: item.clone(), outcome: None, project: Some(to.clone()), rank: None }));
}

fn move_thread(w: &mut World, thread: &ThreadId, to: Option<&ProjectId>) {
    w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: to.cloned() }));
}

/// A chat line kept for `reach`.
fn line(w: &mut World, name: &str, reach: Reach) {
    w.ok(w.member(), Command::ChannelAdd(ChannelAdd { name: name.into(), kind: "chat".into(), ..ChannelAdd::default() }));
    w.ok(w.member(), Command::ReachSet(ReachSet { inherit: false, target: ReachTarget::Channel { channel: name.into() }, reach: Some(reach), force: false }));
}

fn on_disk(name: &str) -> (World, PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-sealed-routine-pr-link-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (World::with(pill_record::SqliteStore::open(&path).unwrap()), path)
}

/// As a record from before walls were pinned keeps them: no project, no
/// pin.
fn unpin(path: &PathBuf, links: &[&PrLinkId]) {
    let raw = rusqlite::Connection::open(path).unwrap();
    for link in links {
        let changed = raw.execute("UPDATE r_pr_link SET body = json_remove(body, '$.wall') WHERE id = ?", [link.as_str()]).unwrap();
        assert_eq!(changed, 1, "{link} is kept");
    }
}

// ------------------------------------------------------------- checking

fn on_event(w: &mut World, scope: Scope, event: &str) -> RoutineId {
    static MADE: AtomicUsize = AtomicUsize::new(0);
    let n = MADE.fetch_add(1, Ordering::Relaxed);
    let when = RoutineWhen::On { event: event.into(), filter: None, debounce_ms: Some(1_000), coalesce: true };
    let create = RoutineCreate { id: None, scope, name: format!("Watch {n}"), note: String::new(), reads: None, when, does: RoutineDoes::turn("Look."), settings: RoutineSettings::default(), gate: None };
    made(&w.ok(w.member(), Command::RoutineCreate(create)))
}

fn set_off(w: &mut World, routine: &RoutineId, event: &str, seq: u64) -> Result<Applied, Rejected> {
    w.hub(Command::HubRoutineTriggerEvent(RoutineTriggerEvent {
        routine: routine.clone(),
        event: event.into(),
        payload: None,
        cause: Some(seq),
        origin_is_routine: false,
        channel: None,
        labels: Vec::new(),
        state: None,
        actor_kind: None,
    }))
}

/// Every mismatch, kept so one run tells all of them.
#[derive(Default)]
struct Misses(Vec<String>);

impl Misses {
    /// Sets off a fresh routine of each scope on event `seq`: those named
    /// in `sees` run, every other refuses it as out of its reach.
    fn check(&mut self, w: &mut World, p: &Projects, what: &str, event: &str, seq: u64, sees: &[&str]) {
        for (name, scope) in scopes(p) {
            let routine = on_event(w, scope, event);
            let got = set_off(w, &routine, event, seq);
            let want = sees.contains(&name);
            let expected = format!("no event {seq} is in the record");
            let ok = match (&got, want) {
                (Ok(applied), true) => matches!(applied.output, Output::Created { .. }),
                (Err(Rejected::Invalid { reason }), false) => *reason == expected,
                _ => false,
            };
            if !ok {
                let got = match &got {
                    Ok(applied) => format!("{:?}", applied.output),
                    Err(rejected) => format!("{rejected:?}"),
                };
                self.0.push(format!("{what} ({event} {seq}): the {name} routine should {}; got {got}", if want { "run" } else { "find it out of reach" }));
            }
        }
    }

    /// Both a tie's `pr.linked` and its `pr.checked`.
    fn tie(&mut self, w: &mut World, p: &Projects, what: &str, linked: u64, checked: u64, sees: &[&str]) {
        self.check(w, p, what, "pr.linked", linked, sees);
        self.check(w, p, what, "pr.checked", checked, sees);
    }

    fn none(self) {
        assert!(self.0.is_empty(), "{} mismatches:\n{}", self.0.len(), self.0.join("\n"));
    }
}

// ------------------------------------------------- 1. sealed account, open work

/// An account kept for Client A (by name or by its vault), tied onto an
/// open project's thread or item, sets off no routine: not the project's,
/// not the workspace's, not Client A's.
#[test]
fn a_sealed_account_tied_onto_open_work_sets_off_no_routine() {
    let (mut w, p, v) = sealed_world();
    let by_name = account(&mut w, "client-a-team", Some(only(&[&p.client_a])));
    let by_vault = account(&mut w, "vault-a-team", Some(in_compartment(&v.vault_a)));
    let thread = w.thread(Some(&p.launch), "Print run");
    let item = project_item(&mut w, &p.launch, "Proof the launch copy");
    let mut misses = Misses::default();
    let mut n = 100;
    for (who, account) in [("Only([client_a])", &by_name), ("Compartments([vault_a])", &by_vault)] {
        for (on, item, thread) in [("launch thread", None, Some(&thread)), ("launch item", Some(&item), None)] {
            n += 1;
            let (_, linked, checked) = tied(&mut w, n, account, item, thread);
            misses.tie(&mut w, &p, &format!("{who} on a {on}"), linked, checked, NOBODY);
        }
    }
    misses.none();
}

// ------------------------------------------------- 2. sealed account, Home

/// An account kept for Client A alone (no threads outside projects), tied
/// onto a Home thread, sets off no routine: Client A's least of all, though
/// work outside projects is everyone's.
#[test]
fn a_sealed_account_tied_onto_a_home_thread_sets_off_no_routine() {
    let (mut w, p, v) = sealed_world();
    let by_name = account(&mut w, "client-a-team", Some(only(&[&p.client_a])));
    let by_vault = account(&mut w, "vault-a-team", Some(in_compartment(&v.vault_a)));
    let home = w.thread(None, "Errands");
    let mut misses = Misses::default();
    for (n, (who, account)) in [("Only([client_a])", &by_name), ("Compartments([vault_a])", &by_vault)].into_iter().enumerate() {
        let (_, linked, checked) = tied(&mut w, 200 + n as u64, account, None, Some(&home));
        misses.tie(&mut w, &p, &format!("{who} on a Home thread"), linked, checked, NOBODY);
    }
    misses.none();
}

// ------------------------------------------------- 3. sealed + open account

/// An account kept for Client A and Spring launch, tied onto Spring
/// launch, sets off Spring launch's routine alone: the workspace's work is
/// not covered by the account.
#[test]
fn a_sealed_and_open_account_sets_off_only_the_covered_projects_routine() {
    let (mut w, p, _) = sealed_world();
    let both = account(&mut w, "client-a-and-launch", Some(only(&[&p.client_a, &p.launch])));
    let thread = w.thread(Some(&p.launch), "Print run");
    let item = project_item(&mut w, &p.launch, "Proof the launch copy");
    let mut misses = Misses::default();
    let (_, linked, checked) = tied(&mut w, 301, &both, None, Some(&thread));
    misses.tie(&mut w, &p, "Only([client_a, launch]) on a launch thread", linked, checked, &["launch"]);
    let (_, linked, checked) = tied(&mut w, 302, &both, Some(&item), None);
    misses.tie(&mut w, &p, "Only([client_a, launch]) on a launch item", linked, checked, &["launch"]);
    misses.none();
}

// ------------------------------------------------- 4. sealed + Home account

/// An account kept for Client A and Home: a Home tie sets off the
/// workspace's routine alone (Home work is open work, never a sealed
/// compartment's, `#20129`; Marketing and Spring launch are not covered);
/// a Spring launch tie, none;
/// a tie across two open projects, none (Marketing is not covered).
#[test]
fn a_sealed_and_home_account_sets_off_only_covered_routines() {
    let (mut w, p, _) = sealed_world();
    let a_and_home = account(&mut w, "client-a-and-home", Some(only_and_home(&[&p.client_a])));
    let a_launch_home = account(&mut w, "client-a-launch-and-home", Some(only_and_home(&[&p.client_a, &p.launch])));
    let home = w.thread(None, "Errands");
    let launch = w.thread(Some(&p.launch), "Print run");
    let campaign = project_item(&mut w, &p.marketing, "Proof the campaign copy");
    let mut misses = Misses::default();
    let (_, linked, checked) = tied(&mut w, 401, &a_and_home, None, Some(&home));
    misses.tie(&mut w, &p, "{Only([client_a]), AllOutside} on a Home thread", linked, checked, &["workspace"]);
    let (_, linked, checked) = tied(&mut w, 402, &a_and_home, None, Some(&launch));
    misses.tie(&mut w, &p, "{Only([client_a]), AllOutside} on a launch thread", linked, checked, NOBODY);
    let (across, linked, checked) = tied(&mut w, 403, &a_launch_home, Some(&campaign), Some(&launch));
    let row = link_of(&w, &across);
    assert_eq!((row.project.as_ref(), row.thread.as_ref()), (Some(&p.marketing), Some(&launch)), "across launch and marketing");
    misses.tie(&mut w, &p, "{Only([client_a, launch]), AllOutside} across launch and marketing", linked, checked, NOBODY);
    // The same tie with an account that names nothing sealed is the
    // workspace's, as any work across two open projects is.
    let open = account(&mut w, "open-team", None);
    let (_, linked, checked) = tied(&mut w, 404, &open, Some(&campaign), Some(&launch));
    misses.tie(&mut w, &p, "an open account across launch and marketing", linked, checked, &["workspace"]);
    misses.none();
}

// ------------------------------------------------- 5. wrong project, other vault

/// An account kept for Client A's second matter, or for Client B, tied
/// onto Client A sets off no routine.
#[test]
fn a_sealed_account_for_another_project_or_vault_sets_off_no_routine() {
    let (mut w, p, _) = sealed_world();
    let second = account(&mut w, "client-a2-team", Some(only(&[&p.client_a2])));
    let other = account(&mut w, "client-b-team", Some(only(&[&p.client_b])));
    let thread = w.thread(Some(&p.client_a), "Clause review");
    let mut misses = Misses::default();
    let (_, linked, checked) = tied(&mut w, 501, &second, None, Some(&thread));
    misses.tie(&mut w, &p, "Only([client_a2]) on a client_a thread", linked, checked, NOBODY);
    let (_, linked, checked) = tied(&mut w, 502, &other, None, Some(&thread));
    misses.tie(&mut w, &p, "Only([client_b]) on a client_a thread", linked, checked, NOBODY);
    misses.none();
}

// ------------------------------------------------- 6. except naming sealed

/// An account for everything but Client A names Client A, so it is Vault
/// A's: a Spring launch tie sets off the workspace's and Spring launch's
/// routines; a Client A tie, none; a Home tie, every open routine's alone.
#[test]
fn an_account_leaving_out_a_sealed_project_sets_off_only_covered_routines() {
    let (mut w, p, _) = sealed_world();
    let but_a = account(&mut w, "all-but-client-a", Some(everywhere_but(&[&p.client_a])));
    let launch = w.thread(Some(&p.launch), "Print run");
    let clause = w.thread(Some(&p.client_a), "Clause review");
    let home = w.thread(None, "Errands");
    let mut misses = Misses::default();
    let (_, linked, checked) = tied(&mut w, 601, &but_a, None, Some(&launch));
    misses.tie(&mut w, &p, "except [client_a] on a launch thread", linked, checked, &["workspace", "launch"]);
    let (_, linked, checked) = tied(&mut w, 602, &but_a, None, Some(&clause));
    misses.tie(&mut w, &p, "except [client_a] on a client_a thread", linked, checked, NOBODY);
    let (_, linked, checked) = tied(&mut w, 603, &but_a, None, Some(&home));
    misses.tie(&mut w, &p, "except [client_a] on a Home thread", linked, checked, &["workspace", "launch", "marketing"]);
    misses.none();
}

// ------------------------------------------------- 7. sealed thread / line

/// An account kept only for a sealed thread, or only for a line kept for
/// Client A, is Vault A's and covers no project's work, nor Home's: its
/// ties set off no routine.
#[test]
fn an_account_kept_for_a_sealed_thread_or_line_sets_off_no_routine() {
    let (mut w, p, _) = sealed_world();
    let sealed_thread = w.thread(Some(&p.client_a), "Vault work");
    line(&mut w, "Vault line", only(&[&p.client_a]));
    let by_thread = account(&mut w, "vault-thread-team", Some(Reach { threads: ThreadReach::Only { threads: vec![sealed_thread.clone()] }, ..Reach::nowhere() }));
    let by_line = account(&mut w, "vault-line-team", Some(Reach { lines: vec!["Vault line".into()], ..Reach::nowhere() }));
    let launch = w.thread(Some(&p.launch), "Print run");
    let clause = w.thread(Some(&p.client_a), "Clause review");
    let home = w.thread(None, "Errands");
    let mut misses = Misses::default();
    let mut n = 700;
    for (who, account) in [("threads: Only([sealed])", &by_thread), ("lines: [Vault line]", &by_line)] {
        for (on, thread) in [("launch thread", &launch), ("client_a thread", &clause), ("Home thread", &home)] {
            n += 1;
            let (_, linked, checked) = tied(&mut w, n, account, None, Some(thread));
            misses.tie(&mut w, &p, &format!("{who} on a {on}"), linked, checked, NOBODY);
        }
    }
    misses.none();
}

// ------------------------------------------------- 8. removed account

/// A tie whose Git account was removed (once its pull requests closed)
/// sets off no routine, by its `pr.linked` or its `pr.checked`.
#[test]
fn a_tie_whose_account_is_gone_sets_off_no_routine() {
    let (mut w, p, _) = sealed_world();
    let gone = account(&mut w, "gone-team", None);
    let launch = w.thread(Some(&p.launch), "Print run");
    let clause = w.thread(Some(&p.client_a), "Clause review");
    let (on_launch, launch_linked) = tie(&mut w, 801, &gone, None, Some(&launch));
    let (on_clause, clause_linked) = tie(&mut w, 802, &gone, None, Some(&clause));
    let launch_checked = checked_as(&mut w, &on_launch, PrState::Merged);
    let clause_checked = checked_as(&mut w, &on_clause, PrState::Closed);
    // Before it goes, each sets off its own work's routines.
    let mut misses = Misses::default();
    misses.tie(&mut w, &p, "the launch tie, its account there", launch_linked, launch_checked, &["workspace", "launch"]);
    misses.tie(&mut w, &p, "the client_a tie, its account there", clause_linked, clause_checked, &["client_a"]);
    w.ok(w.member(), Command::GitAccountRemove(OnGitAccount { git_account: gone.clone() }));
    assert!(w.store.find::<GitAccount>(gone.as_str()).unwrap().is_none(), "the account is gone");
    misses.tie(&mut w, &p, "the launch tie, its account gone", launch_linked, launch_checked, NOBODY);
    misses.tie(&mut w, &p, "the client_a tie, its account gone", clause_linked, clause_checked, NOBODY);
    misses.none();
}

// ------------------------------------------------- 9. positive controls

/// An account kept for Client A (by name or vault) still sets off Client
/// A's routine on a Client A tie. An account that names nothing sealed,
/// though kept for one open project (or for all but one), still sets off
/// the routines of the open work it is tied on, wherever that work moved.
#[test]
fn covered_and_open_accounts_still_set_off_their_routines() {
    let (mut w, p, v) = sealed_world();
    let by_name = account(&mut w, "client-a-team", Some(only(&[&p.client_a])));
    let by_vault = account(&mut w, "vault-a-team", Some(in_compartment(&v.vault_a)));
    let launch_only = account(&mut w, "launch-team", Some(only(&[&p.launch])));
    let but_marketing = account(&mut w, "all-but-marketing", Some(everywhere_but(&[&p.marketing])));
    let clause = w.thread(Some(&p.client_a), "Clause review");
    let clause_item = project_item(&mut w, &p.client_a, "Sign clause 9");
    let launch = w.thread(Some(&p.launch), "Print run");
    let campaign = w.thread(Some(&p.marketing), "The campaign");
    let mut misses = Misses::default();
    let (_, linked, checked) = tied(&mut w, 901, &by_name, None, Some(&clause));
    misses.tie(&mut w, &p, "Only([client_a]) on a client_a thread", linked, checked, &["client_a"]);
    let (_, linked, checked) = tied(&mut w, 902, &by_vault, Some(&clause_item), None);
    misses.tie(&mut w, &p, "Compartments([vault_a]) on a client_a item", linked, checked, &["client_a"]);
    let (_, linked, checked) = tied(&mut w, 903, &launch_only, None, Some(&launch));
    misses.tie(&mut w, &p, "open Only([launch]) on a launch thread", linked, checked, &["workspace", "launch"]);
    let (_, linked, checked) = tied(&mut w, 904, &launch_only, None, Some(&campaign));
    misses.tie(&mut w, &p, "open Only([launch]) on a marketing thread", linked, checked, &["workspace", "marketing"]);
    let (_, linked, checked) = tied(&mut w, 905, &but_marketing, None, Some(&campaign));
    misses.tie(&mut w, &p, "open except [marketing] on a marketing thread", linked, checked, &["workspace", "marketing"]);
    // An account reaching nowhere names nothing sealed: it is open, as it
    // is for sight (`Viewer::sees_pr_link`), and no wall for routines.
    let nowhere = account(&mut w, "nowhere-team", Some(Reach::nowhere()));
    let home = w.thread(None, "Errands");
    let (_, linked, checked) = tied(&mut w, 907, &nowhere, None, Some(&launch));
    misses.tie(&mut w, &p, "open Reach::nowhere() on a launch thread", linked, checked, &["workspace", "launch"]);
    let (_, linked, checked) = tied(&mut w, 908, &nowhere, None, Some(&home));
    misses.tie(&mut w, &p, "open Reach::nowhere() on a Home thread", linked, checked, OPEN);
    // An open Only([launch]) tie on a launch item that moves to Marketing
    // follows it there.
    let moving = project_item(&mut w, &p.launch, "Proof the banner");
    let (link, linked) = tie(&mut w, 906, &launch_only, Some(&moving), None);
    move_item(&mut w, &moving, &p.marketing);
    assert_eq!(link_of(&w, &link).project.as_ref(), Some(&p.marketing), "the tie follows its item");
    let checked = recheck(&mut w, &link);
    misses.tie(&mut w, &p, "open Only([launch]) on an item moved launch -> marketing", linked, checked, &["workspace", "marketing"]);
    misses.none();
}

// ------------------------------------------------- 10. pins and old ties

/// A helper's tie made before Client A was sealed is pinned to the open
/// wall: once Client A is sealed, the helper is behind its wall and the
/// tie sets off no routine.
#[test]
fn a_tie_pinned_open_before_its_work_was_sealed_sets_off_no_routine() {
    let mut w = World::new();
    let p = projects(&mut w);
    let open = account(&mut w, "open-team", None);
    let worker = w.thread(Some(&p.client_a), "Clause 9");
    let helper = helper_of(&mut w, &worker, "Errands for Clause 9");
    let (link, linked) = tie(&mut w, 1001, &open, None, Some(&helper));
    assert_eq!((link_of(&w, &link).project, link_of(&w, &link).wall), (None, Some(WallPin::Open)), "pinned open");
    seal(&mut w, &p);
    let checked = recheck(&mut w, &link);
    let mut misses = Misses::default();
    misses.tie(&mut w, &p, "a helper's tie pinned open, Client A sealed after", linked, checked, NOBODY);
    misses.none();
}

/// A Home item's or Home thread's tie, its work moved into sealed Client
/// A, stays pinned open and sets off no routine.
#[test]
fn a_home_tie_whose_work_moved_behind_a_wall_sets_off_no_routine() {
    let (mut w, p, _) = sealed_world();
    let open = account(&mut w, "open-team", None);
    let home = w.thread(None, "Errands");
    let item = owed_item(&mut w, &home, "Errand 1");
    let moved = w.thread(None, "Errand notes");
    let (on_item, item_linked) = tie(&mut w, 1011, &open, Some(&item), None);
    let (on_thread, thread_linked) = tie(&mut w, 1012, &open, None, Some(&moved));
    move_item(&mut w, &item, &p.client_a);
    move_thread(&mut w, &moved, Some(&p.client_a));
    for link in [&on_item, &on_thread] {
        assert_eq!((link_of(&w, link).project, link_of(&w, link).wall), (None, Some(WallPin::Open)), "stays pinned open");
    }
    let item_checked = recheck(&mut w, &on_item);
    let thread_checked = recheck(&mut w, &on_thread);
    let mut misses = Misses::default();
    misses.tie(&mut w, &p, "a Home item's tie, the item moved into client_a", item_linked, item_checked, NOBODY);
    misses.tie(&mut w, &p, "a Home thread's tie, the thread moved into client_a", thread_linked, thread_checked, NOBODY);
    misses.none();
}

/// A sealed helper's tie, made while sealed, is pinned to Vault A: it sets
/// off Client A's routine. Once the helper's parent leaves for Home, an
/// open project or another vault, the helper is on another wall and the
/// tie sets off none.
#[test]
fn a_sealed_helpers_tie_sets_off_only_while_its_work_is_on_its_pin() {
    let (mut w, p, v) = sealed_world();
    let open = account(&mut w, "open-team", None);
    let mut misses = Misses::default();
    let staying = w.thread(Some(&p.client_a), "Clause 1");
    let staying_helper = helper_of(&mut w, &staying, "Errands for Clause 1");
    let (link, linked, checked) = tied(&mut w, 1021, &open, None, Some(&staying_helper));
    assert_eq!(link_of(&w, &link).wall, Some(WallPin::Sealed { compartment: v.vault_a.clone() }), "pinned to Vault A");
    misses.tie(&mut w, &p, "a sealed helper's tie, made while sealed", linked, checked, &["client_a"]);
    for (n, (to, name)) in [(None, "Home"), (Some(&p.launch), "launch"), (Some(&p.client_b), "client_b")].into_iter().enumerate() {
        let parent = w.discussion(&p.client_a, &format!("Clause {}", n + 2));
        let helper = helper_of(&mut w, &parent, &format!("Errands for clause {}", n + 2));
        let (link, linked) = tie(&mut w, 1022 + n as u64, &open, None, Some(&helper));
        move_thread(&mut w, &parent, to);
        assert_eq!(link_of(&w, &link).wall, Some(WallPin::Sealed { compartment: v.vault_a.clone() }), "stays pinned to Vault A");
        let checked = recheck(&mut w, &link);
        misses.tie(&mut w, &p, &format!("a sealed helper's tie, its parent moved to {name}"), linked, checked, NOBODY);
    }
    misses.none();
}

/// A tie made across a wall (pinned `Straddle`) sets off no routine, even
/// once its sides are all on one wall again; nor does one pinned to a
/// compartment that is gone.
#[test]
fn a_straddling_or_orphaned_pin_sets_off_no_routine() {
    let (mut w, p, v) = sealed_world();
    let open = account(&mut w, "open-team", None);
    let mut misses = Misses::default();
    let home = w.thread(None, "Errands");
    let item = owed_item(&mut w, &home, "Errand 1");
    let parent = w.discussion(&p.client_a, "Clause review");
    let helper = helper_of(&mut w, &parent, "Clause notes");
    let (link, linked, checked) = tied(&mut w, 1031, &open, Some(&item), Some(&helper));
    assert_eq!(link_of(&w, &link).wall, Some(WallPin::Straddle), "made across a wall");
    misses.tie(&mut w, &p, "a tie made across a wall", linked, checked, NOBODY);
    // The helper's parent comes Home: the Home item and the helper are both
    // on the open wall now (outside projects), so only the pin keeps the
    // tie from every routine.
    move_thread(&mut w, &parent, None);
    assert_eq!(link_of(&w, &link).wall, Some(WallPin::Straddle), "stays pinned across a wall");
    let rechecked = recheck(&mut w, &link);
    misses.tie(&mut w, &p, "a tie made across a wall, its sides since all Home", linked, rechecked, NOBODY);
    // Client B's vault goes: a tie pinned to it is no one's.
    let b_parent = w.thread(Some(&p.client_b), "Client B's audit");
    let b_helper = helper_of(&mut w, &b_parent, "Audit notes");
    let (link, linked) = tie(&mut w, 1032, &open, None, Some(&b_helper));
    assert_eq!(link_of(&w, &link).wall, Some(WallPin::Sealed { compartment: v.vault_b.clone() }), "pinned to Vault B");
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: p.client_b.clone(), compartment: None }));
    w.ok(w.member(), Command::CompartmentRemove(OnCompartment { compartment: v.vault_b.clone() }));
    let checked = recheck(&mut w, &link);
    misses.tie(&mut w, &p, "a tie pinned to a compartment that is gone", linked, checked, NOBODY);
    misses.none();
}

/// A tie pinned to Vault A, Vault A since unsealed, is on the open wall
/// with its work: it sets off the workspace's and Client A's routines.
#[test]
fn a_pin_to_an_unsealed_compartment_sets_off_as_open_work() {
    let (mut w, p, v) = sealed_world();
    let open = account(&mut w, "open-team", None);
    let parent = w.thread(Some(&p.client_a), "Clause review");
    let helper = helper_of(&mut w, &parent, "Clause notes");
    let (link, linked) = tie(&mut w, 1041, &open, None, Some(&helper));
    assert_eq!(link_of(&w, &link).wall, Some(WallPin::Sealed { compartment: v.vault_a.clone() }), "pinned to Vault A");
    w.ok(w.member(), Command::CompartmentUpdate(CompartmentUpdate { compartment: v.vault_a.clone(), name: None, sealed: Some(false) }));
    let checked = recheck(&mut w, &link);
    let mut misses = Misses::default();
    misses.tie(&mut w, &p, "a tie pinned to Vault A, unsealed", linked, checked, &["workspace", "client_a"]);
    misses.none();
}

/// Ties from before pins (no project, no pin) whose thread, item, or
/// item's owing thread was carried into a project set off no routine: the
/// wall they were made on cannot be told. One whose work never moved still
/// sets off the open routines, as Home work does: a Home thread's own tie, and
/// a Home item's tie whose owing thread is still Home (so an owner check
/// that reached past a carried owner would be caught here).
#[test]
fn an_old_unpinned_tie_carried_into_a_project_sets_off_no_routine() {
    let (mut w, path) = on_disk("legacy");
    let p = projects(&mut w);
    seal(&mut w, &p);
    let open = account(&mut w, "open-team", None);

    let carried = w.thread(None, "Errand notes");
    let (on_thread, thread_linked) = tie(&mut w, 1051, &open, None, Some(&carried));
    move_thread(&mut w, &carried, Some(&p.client_a));

    let home = w.thread(None, "Errands");
    let item = owed_item(&mut w, &home, "Errand 1");
    let (on_item, item_linked) = tie(&mut w, 1052, &open, Some(&item), None);
    move_item(&mut w, &item, &p.client_a);

    let owner = w.thread(None, "Errand run");
    let owed = owed_item(&mut w, &owner, "Errand 2");
    let (on_owed, owed_linked) = tie(&mut w, 1053, &open, Some(&owed), None);
    move_thread(&mut w, &owner, Some(&p.client_a));

    let still = w.thread(None, "Errands at home");
    let (unmoved, unmoved_linked) = tie(&mut w, 1054, &open, None, Some(&still));
    let kept_home = owed_item(&mut w, &still, "Errand 3");
    let (unmoved_item, unmoved_item_linked) = tie(&mut w, 1055, &open, Some(&kept_home), None);

    unpin(&path, &[&on_thread, &on_item, &on_owed, &unmoved, &unmoved_item]);
    for link in [&on_thread, &on_item, &on_owed, &unmoved, &unmoved_item] {
        assert_eq!((link_of(&w, link).project, link_of(&w, link).wall), (None, None), "as an old record keeps it");
    }
    let owed_row = w.item(&owed);
    assert_eq!(owed_row.project, None, "the owed item is in no project");
    assert_eq!(w.store.find::<Thread>(owner.as_str()).unwrap().unwrap().project.as_ref(), Some(&p.client_a), "its thread is in client_a");

    let thread_checked = recheck(&mut w, &on_thread);
    let item_checked = recheck(&mut w, &on_item);
    let owed_checked = recheck(&mut w, &on_owed);
    let unmoved_checked = recheck(&mut w, &unmoved);
    let unmoved_item_checked = recheck(&mut w, &unmoved_item);
    let mut misses = Misses::default();
    misses.tie(&mut w, &p, "an old tie, its thread carried into client_a", thread_linked, thread_checked, NOBODY);
    misses.tie(&mut w, &p, "an old tie, its item carried into client_a", item_linked, item_checked, NOBODY);
    misses.tie(&mut w, &p, "an old tie, its item's thread carried into client_a", owed_linked, owed_checked, NOBODY);
    misses.tie(&mut w, &p, "an old Home tie, never moved", unmoved_linked, unmoved_checked, OPEN);
    misses.tie(&mut w, &p, "an old Home item's tie, it and its thread never moved", unmoved_item_linked, unmoved_item_checked, OPEN);
    misses.none();
}
