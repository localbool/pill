//! Sealed walls hold both ways for every resource a thread names, and for a
//! role a board names by its id or its name
//! (`itm_01M9SWHR3CEA1J3HPHXCSFW9BK`; `waves/active #12032` Minor 1,
//! `#12034`, `#12196` #1/#2/#4).
//!
//! - A resource (a connection, a place, a Git account, a line, an account)
//!   is told to a thread only when it covers it, or, for work with no side
//!   in a sealed compartment, when it names nothing sealed
//!   (`setting::reach_seen`). So sealed work and a straddler are told of no
//!   open resource they do not cover: each command naming one is refused
//!   word for word as a ghost, before it is asked of the member, refused
//!   as another's or its name is said. Open work naming another open
//!   project's resource is still told so (asked, or refused as not its
//!   own), as before.
//! - A board task's role (`board.task_create`, `board.task_assign`), by
//!   its id or its name, is found only where the thread's sight finds it
//!   (`Viewer::sees_role`): never a workspace role from sealed work, nor any
//!   role from a straddler, nor, by id, another project's role. The member
//!   finds any, as before.
//! - A helper's role named by a straddler names no role, its own project's
//!   included (`run::role_named`); a thread moved under a sealed parent
//!   into an open project keeps no queued role tag it no longer sees
//!   (`thread.move`); and a resource a thread adds that does not reach it
//!   is refused in words that fit the thread (`new_resource_reach`).
//!
//! Run with `cargo test -p pill-record --test sealed_things sealed_reach_symmetry_and_board_role::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;
use serde_json::{json, Value};

const GHOST_CONNECTION: &str = "con_01JD0000000000000000000000";
const GHOST_PLACE: &str = "plc_01JD0000000000000000000000";
const GHOST_GIT_ACCOUNT: &str = "gac_01JD0000000000000000000000";
const GHOST_ROLE: &str = "rol_01JD0000000000000000000000";
const GHOST_PR_LINK: &str = "prl_01JD0000000000000000000000";
const GHOST_ACCOUNT: &str = "No such account";
const GHOST_LINE: &str = "No such line";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

/// What a refusal could have changed: the record's revision and every ask.
fn snapshot(w: &World) -> (Revision, String) {
    (w.store.revision(), serde_json::to_string(&w.store.all::<Ask>().unwrap()).unwrap())
}

/// `kept` and `gone` (the same command but for the id) are refused alike
/// by `by`: both as no row of `kind`, naming the id each was given, and
/// word for word the same once the ids are taken out; nothing is recorded
/// and nothing asked either way.
#[allow(clippy::too_many_arguments)]
fn refused_alike(w: &mut World, by: &ThreadId, kept: Command, gone: Command, kind: RowKind, kept_id: &str, gone_id: &str, what: &str) {
    let before = snapshot(w);
    let refused = w.refused(World::agent(by), kept);
    let missing = w.refused(World::agent(by), gone);
    let (Rejected::NotFound { row: kept_row }, Rejected::NotFound { row: missing_row }) = (&refused, &missing) else {
        panic!("{what}: refused as {refused:?} and {missing:?}, not both as nothing");
    };
    assert_eq!((kept_row.kind, kept_row.id.as_str()), (kind, kept_id), "{what}: {refused:?}");
    assert_eq!((missing_row.kind, missing_row.id.as_str()), (kind, gone_id), "{what}: {missing:?}");
    assert_eq!(
        format!("{refused} | {refused:?} | {}", serde_json::to_string(&refused).unwrap()).replace(kept_id, "<id>"),
        format!("{missing} | {missing:?} | {}", serde_json::to_string(&missing).unwrap()).replace(gone_id, "<id>"),
        "{what}: what the thread may not see and what is not there read apart"
    );
    assert_eq!(snapshot(w), before, "{what}: nothing was recorded or asked");
}

/// Not refused as a row that is not there: told of, whatever else it says.
fn told_of(w: &mut World, by: &ThreadId, sent: Command, what: &str) {
    let out = w.send(World::agent(by), sent);
    assert!(!matches!(&out, Err(Rejected::NotFound { .. })), "{what}: hidden as not there: {out:?}");
}

fn only(projects: &[&ProjectId]) -> Value {
    json!({ "projects": { "kind": "only", "projects": projects }, "threads": { "kind": "none" } })
}

fn seal(w: &mut World, project: &ProjectId, name: &str) -> CompartmentId {
    let compartment: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": name, "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", json!({ "project": project, "compartment": compartment })));
    compartment
}

/// Two open projects, a sealed one, and a thread on every side of the wall,
/// with an open resource of every kind kept for the first open project
/// only, and the sealed project's own.
struct Walls {
    launch: ProjectId,
    office: ProjectId,
    vault: ProjectId,
    /// The open project's thread.
    worker: ThreadId,
    /// The other open project's thread.
    mover: ThreadId,
    /// The sealed project's thread.
    inside: ThreadId,
    /// The open project's thread under a sealed parent.
    straddler: ThreadId,
    /// Kept for `launch` only.
    launch_tool: ConnectionId,
    launch_box: PlaceId,
    launch_bot: GitAccountId,
    /// Kept for `vault` only.
    vault_tool: ConnectionId,
    vault_box: PlaceId,
    vault_bot: GitAccountId,
    /// Kept for `office` only.
    office_box: PlaceId,
}

fn connection(w: &mut World, name: &str, reach: Value) -> ConnectionId {
    made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            id: None,
            name: name.into(),
            reader: String::new(),
            runs_on: RunsOn::Kind { kind: "any".into() },
            declares: Declares::default(),
            credential: None,
            kind: None,
            backend: ConnectionBackend::Cli { program: "tool".into(), health_cmd: Vec::new(), skill: None },
            summary: None,
            use_when: None,
            reach: Some(serde_json::from_value(reach).unwrap()),
            reader_text: None,
        }),
    ))
}

fn place(w: &mut World, name: &str, reach: Value) -> PlaceId {
    let id = w.place(name, 4);
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "place", "place": id }, "reach": reach, "force": true })));
    id
}

fn git_account(w: &mut World, login: &str, reach: Value) -> GitAccountId {
    let id: GitAccountId = made(&w.ok(
        w.member(),
        Command::GitAccountAdd(GitAccountAdd {
            id: None,
            forge: Forge::Github,
            host: "github.com".into(),
            base_url: None,
            login: login.into(),
            sign_in: GitSignIn::App { secret_ref: format!("git:{login}"), how: GitAuth::Token },
            token: None,
        }),
    ));
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "git_account", "git_account": id }, "reach": reach, "force": true })));
    id
}

fn line(w: &mut World, name: &str, reach: Value) {
    w.ok(w.member(), Command::ChannelAdd(ChannelAdd { name: name.into(), kind: "chat".into(), ..ChannelAdd::default() }));
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "channel", "channel": name }, "reach": reach })));
}

fn walls(w: &mut World) -> Walls {
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let vault = w.project("Client books");
    seal(w, &vault, "Client");
    let worker = w.thread(Some(&launch), "Print the posters");
    let mover = w.thread(Some(&office), "Book the van");
    let inside = w.thread(Some(&vault), "Close the books");
    let mut create = new_thread(Some(&launch), "Straddles");
    create.parent = Some(ThreadParent { thread: inside.clone(), parent_as: ParentAs::Helper });
    let straddler: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    let launch_tool = connection(w, "Launch tool", only(&[&launch]));
    let vault_tool = connection(w, "Vault tool", only(&[&vault]));
    let launch_box = place(w, "Launch box", only(&[&launch]));
    let vault_box = place(w, "Vault box", only(&[&vault]));
    let office_box = place(w, "Office box", only(&[&office]));
    let launch_bot = git_account(w, "launch-bot", only(&[&launch]));
    let vault_bot = git_account(w, "vault-bot", only(&[&vault]));
    line(w, "Launch line", only(&[&launch]));
    Walls { launch, office, vault, worker, mover, inside, straddler, launch_tool, launch_box, launch_bot, vault_tool, vault_box, vault_bot, office_box }
}

// ------------------------------------------------------------ R1: resources

/// `connection.test` and `connection.update` on an open connection kept
/// for another project: from sealed work and a straddler, refused as a
/// connection that is not there (never "serves other work"); from open
/// work, refused as another's to test, and asked of the member to update.
#[test]
fn a_connection_of_open_work_reads_as_not_there_to_sealed_work_and_a_straddler() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let test = |c: &str| command("connection.test", json!({ "connection": c }));
    let update = |c: &str| command("connection.update", json!({ "connection": c, "summary": "Mine now" }));
    for (who, by) in [("sealed work", &walls.inside), ("a straddler", &walls.straddler)] {
        for (verb, sent) in [("connection.test", &test as &dyn Fn(&str) -> Command), ("connection.update", &update)] {
            refused_alike(
                &mut w,
                by,
                sent(walls.launch_tool.as_str()),
                sent(GHOST_CONNECTION),
                RowKind::Connection,
                walls.launch_tool.as_str(),
                GHOST_CONNECTION,
                &format!("{who}: {verb} on an open project's connection"),
            );
        }
    }
    // Its own compartment's: told of.
    told_of(&mut w, &walls.inside, test(walls.vault_tool.as_str()), "sealed work: its own connection");

    // Open work: another open project's, said to be another's, and an
    // update asked of the member, as before.
    let refused = w.refused(World::agent(&walls.mover), test(walls.launch_tool.as_str()));
    assert!(matches!(refused, Rejected::NotAllowed { .. }), "open work: {refused:?}");
    let asked = w.ok(World::agent(&walls.mover), update(walls.launch_tool.as_str()));
    assert!(matches!(asked.output, Output::Raised { .. }), "open work: {:?}", asked.output);
}

/// A workspace setting naming an open account another project's work uses
/// (`account.turn_off`): from sealed work and a straddler, refused as an
/// account that is not there, never asked; from open work, asked.
#[test]
fn a_workspace_setting_on_open_work_reads_as_not_there_to_sealed_work_and_a_straddler() {
    let mut w = World::new();
    let walls = walls(&mut w);
    w.account("Launch key");
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "account", "account": "Launch key" }, "reach": only(&[&walls.launch]), "force": true })));
    let off = |a: &str| command("account.turn_off", json!({ "account": a }));
    for (who, by) in [("sealed work", &walls.inside), ("a straddler", &walls.straddler)] {
        refused_alike(&mut w, by, off("Launch key"), off(GHOST_ACCOUNT), RowKind::Account, "Launch key", GHOST_ACCOUNT, &format!("{who}: account.turn_off"));
    }
    let asked = w.ok(World::agent(&walls.mover), off("Launch key"));
    assert!(matches!(asked.output, Output::Raised { .. }), "open work: {:?}", asked.output);
}

/// A reach a thread sends naming an open line it is not on: from sealed
/// work and a straddler, refused as a line that is not there.
#[test]
fn a_reach_naming_an_open_line_reads_as_not_there_to_sealed_work_and_a_straddler() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let on_line = |l: &str| json!({ "projects": { "kind": "none" }, "threads": { "kind": "none" }, "lines": [l] });
    let add = |l: &str| command("resource.add", json!({ "name": "A printer", "at_once": 1, "reach": on_line(l) }));
    let set = |l: &str, place: &PlaceId| command("reach.set", json!({ "target": { "kind": "place", "place": place }, "reach": on_line(l) }));
    for (who, by) in [("sealed work", &walls.inside), ("a straddler", &walls.straddler)] {
        refused_alike(&mut w, by, add("Launch line"), add(GHOST_LINE), RowKind::Channel, "Launch line", GHOST_LINE, &format!("{who}: resource.add"));
    }
    refused_alike(
        &mut w,
        &walls.inside,
        set("Launch line", &walls.vault_box),
        set(GHOST_LINE, &walls.vault_box),
        RowKind::Channel,
        "Launch line",
        GHOST_LINE,
        "sealed work: reach.set on its own place",
    );
    // Open work is told of it.
    told_of(&mut w, &walls.mover, add("Launch line"), "open work: resource.add");
}

/// A Git account kept for open work: `project.set_repos` and `pr.link`
/// naming it from sealed work are refused as an account that is not there,
/// its login never said; a tie made with it is not there to untie
/// (`pr.unlink`, `Viewer::sees_pr_link`).
#[test]
fn a_git_account_of_open_work_reads_as_not_there_to_sealed_work() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let repos = |a: &str| command("project.set_repos", json!({ "project": walls.vault, "repos": [{ "repo": "acme/books", "git_account": a }] }));
    let tie = |a: &str| command("pr.link", json!({ "repo": "acme/books", "number": 7, "git_account": a }));
    for (verb, sent) in [("project.set_repos", &repos as &dyn Fn(&str) -> Command), ("pr.link", &tie)] {
        refused_alike(
            &mut w,
            &walls.inside,
            sent(walls.launch_bot.as_str()),
            sent(GHOST_GIT_ACCOUNT),
            RowKind::GitAccount,
            walls.launch_bot.as_str(),
            GHOST_GIT_ACCOUNT,
            &format!("sealed work: {verb}"),
        );
    }
    told_of(&mut w, &walls.inside, repos(walls.vault_bot.as_str()), "sealed work: its own Git account");
    let office_repos = command("project.set_repos", json!({ "project": walls.office, "repos": [{ "repo": "acme/van", "git_account": walls.launch_bot }] }));
    told_of(&mut w, &walls.mover, office_repos, "open work: another open project's Git account");

    // Ties the member made on the sealed thread: one with an open account
    // it does not cover is not there for it; one with its own is.
    let member_tie = |w: &mut World, a: &GitAccountId, number: u64| -> PrLinkId {
        made(&w.ok(w.member(), command("pr.link", json!({ "repo": "acme/books", "number": number, "git_account": a, "thread": walls.inside }))))
    };
    let open_tie = member_tie(&mut w, &walls.launch_bot, 1);
    let own_tie = member_tie(&mut w, &walls.vault_bot, 2);
    let untie = |t: &str| command("pr.unlink", json!({ "pr_link": t }));
    refused_alike(&mut w, &walls.inside, untie(open_tie.as_str()), untie(GHOST_PR_LINK), RowKind::PrLink, open_tie.as_str(), GHOST_PR_LINK, "sealed work: pr.unlink of a tie through an open account");
    w.ok(World::agent(&walls.inside), untie(own_tie.as_str()));
}

/// A role's places and connections, changed from sealed work: an open one
/// kept for another project is refused as not there, never asked.
#[test]
fn a_roles_open_place_or_connection_reads_as_not_there_to_sealed_work() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let vault_role = w.role("Bookkeeper", |r| r.scope = Scope::Project { project: walls.vault.clone() });
    let may_use = |kind: &str, id: &str| command("role.update", json!({ "role": vault_role, "may_use": { kind: [id] } }));
    refused_alike(&mut w, &walls.inside, may_use("places", walls.launch_box.as_str()), may_use("places", GHOST_PLACE), RowKind::Place, walls.launch_box.as_str(), GHOST_PLACE, "sealed work: a role's place");
    refused_alike(
        &mut w,
        &walls.inside,
        may_use("connections", walls.launch_tool.as_str()),
        may_use("connections", GHOST_CONNECTION),
        RowKind::Connection,
        walls.launch_tool.as_str(),
        GHOST_CONNECTION,
        "sealed work: a role's connection",
    );
    told_of(&mut w, &walls.inside, may_use("places", walls.vault_box.as_str()), "sealed work: its own place");
    // Open work naming another open project's place in its role is asked.
    let launch_role = w.role("Printer", |r| r.scope = Scope::Project { project: walls.launch.clone() });
    told_of(&mut w, &walls.worker, command("role.update", json!({ "role": launch_role, "may_use": { "places": [walls.office_box] } })), "open work: another open project's place");
}

/// A place an open project keeps: a thread started there, or a thread
/// pinned there, from sealed work or a straddler is refused as a place
/// that is not there.
#[test]
fn an_open_place_reads_as_not_there_to_sealed_work_and_a_straddler() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let start = |place: &str| command("thread.create", json!({ "project": walls.vault, "title": "Probe", "place": place }));
    refused_alike(&mut w, &walls.inside, start(walls.launch_box.as_str()), start(GHOST_PLACE), RowKind::Place, walls.launch_box.as_str(), GHOST_PLACE, "sealed work: thread.create");
    for (who, by) in [("sealed work", &walls.inside), ("a straddler", &walls.straddler)] {
        let pin = |place: &str| command("thread.pin_place", json!({ "thread": by, "place": place }));
        refused_alike(&mut w, by, pin(walls.launch_box.as_str()), pin(GHOST_PLACE), RowKind::Place, walls.launch_box.as_str(), GHOST_PLACE, &format!("{who}: thread.pin_place"));
    }
    told_of(&mut w, &walls.inside, start(walls.vault_box.as_str()), "sealed work: its own place");
    let open = command("thread.create", json!({ "project": walls.launch, "title": "Probe", "place": walls.office_box }));
    told_of(&mut w, &walls.worker, open, "open work: another open project's place");
}

// ------------------------------------------------------- R2: a board's role

fn grant(w: &mut World, project: &ProjectId, thread: &ThreadId) {
    w.ok(
        w.member(),
        Command::BoardGrantSet(BoardGrantSet {
            project: project.clone(),
            principal: GrantPrincipal::Thread { thread: thread.clone() },
            pattern: "*".into(),
            perms: vec![BoardPerm::Read, BoardPerm::Post, BoardPerm::Admin],
            remove: false,
        }),
    );
}

fn task_for(project: Option<&ProjectId>, role: &str) -> Command {
    Command::BoardTaskCreate(BoardTaskCreate {
        id: None,
        project: project.cloned(),
        channel: "qa/e2e".into(),
        task: BoardTaskSpec { text: "Check it".into(), for_role: Some(role.into()), ..BoardTaskSpec::default() },
        retention_sources: Vec::new(),
    })
}

fn assign_for(project: Option<&ProjectId>, seq: u64, role: &str) -> Command {
    Command::BoardTaskAssign(BoardTaskAssign { project: project.cloned(), seq, for_role: Some(role.into()), for_thread: None })
}

/// The role a board task was made for.
fn for_role_of(w: &World, project: &ProjectId, applied: &Applied) -> Option<RoleId> {
    let Output::Board { board } = &applied.output else { panic!("not a board result: {:?}", applied.output) };
    let seq = board.seq.expect("a seq");
    let post = w.store.board_post(project, seq).unwrap().expect("the task is there");
    post.task.expect("a task").for_role
}

/// A name refused as one that names no role: word for word as a ghost name.
fn no_role_named(w: &mut World, by: &ThreadId, kept: Command, gone: Command, kept_name: &str, what: &str) {
    let before = snapshot(w);
    let refused = w.refused(World::agent(by), kept);
    let missing = w.refused(World::agent(by), gone);
    assert!(matches!(&refused, Rejected::Board { reason: BoardReason::NotFound, .. }), "{what}: {refused:?}");
    assert_eq!(
        format!("{refused} | {refused:?}").replace(kept_name, "<name>"),
        format!("{missing} | {missing:?}").replace("Nobody here", "<name>"),
        "{what}: a role kept from the thread and none read apart"
    );
    assert_eq!(snapshot(w), before, "{what}: nothing was recorded");
}

/// `board.task_create` and `board.task_assign` find a role only where the
/// thread sees it: sealed work never a workspace role, a straddler not even
/// its own project's, and no thread another project's role by its id; each
/// refused word for word as a role that is not there. Open work and the
/// member find what they did before, and a name finds the project's own
/// role before the workspace's.
#[test]
fn a_boards_role_is_found_only_where_the_thread_sees_it() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let writer = w.role("Writer", |_| {});
    // The workspace's "Review" first, so its id sorts before the
    // project's: only the project-first rule, never id order, finds the
    // project's below.
    let workspace_review = w.role("Review", |_| {});
    let launch_review = w.role("Review", |r| r.scope = Scope::Project { project: walls.launch.clone() });
    let office_role = w.role("Packer", |r| r.scope = Scope::Project { project: walls.office.clone() });
    let vault_role = w.role("Bookkeeper", |r| r.scope = Scope::Project { project: walls.vault.clone() });
    grant(&mut w, &walls.vault, &walls.inside);
    grant(&mut w, &walls.launch, &walls.straddler);
    grant(&mut w, &walls.launch, &walls.worker);

    // Sealed work: no workspace role, by name or by id.
    no_role_named(&mut w, &walls.inside, task_for(None, "Writer"), task_for(None, "Nobody here"), "Writer", "sealed work: a workspace role's name");
    refused_alike(&mut w, &walls.inside, task_for(None, writer.as_str()), task_for(None, GHOST_ROLE), RowKind::Role, writer.as_str(), GHOST_ROLE, "sealed work: a workspace role's id");
    let own = w.ok(World::agent(&walls.inside), task_for(None, "Bookkeeper"));
    assert_eq!(for_role_of(&w, &walls.vault, &own), Some(vault_role.clone()), "sealed work: its own project's role by name");
    let own = w.ok(World::agent(&walls.inside), task_for(None, vault_role.as_str()));
    assert_eq!(for_role_of(&w, &walls.vault, &own), Some(vault_role.clone()), "sealed work: its own project's role by id");
    // And on a task already there.
    let seq = bout_seq(&w.ok(World::agent(&walls.inside), Command::BoardTaskCreate(BoardTaskCreate { id: None, project: None, channel: "qa/e2e".into(), task: BoardTaskSpec { text: "Later".into(), ..BoardTaskSpec::default() }, retention_sources: Vec::new() })));
    no_role_named(&mut w, &walls.inside, assign_for(None, seq, "Writer"), assign_for(None, seq, "Nobody here"), "Writer", "sealed work: board.task_assign by a workspace role's name");
    refused_alike(&mut w, &walls.inside, assign_for(None, seq, writer.as_str()), assign_for(None, seq, GHOST_ROLE), RowKind::Role, writer.as_str(), GHOST_ROLE, "sealed work: board.task_assign by a workspace role's id");

    // A straddler: not even its own project's role, nor the workspace's.
    // It reaches no project's board at all, its own included, granted or
    // not (`board::project_of`): every role it names, by name or id, kept
    // or a ghost, reads word for word alike, as its project not being
    // there, and nothing is recorded.
    let before = snapshot(&w);
    let mut refusals = Vec::new();
    for role in ["Review", "Writer", "Nobody here", launch_review.as_str(), writer.as_str(), GHOST_ROLE] {
        let refused = w.refused(World::agent(&walls.straddler), task_for(None, role));
        match &refused {
            Rejected::NotFound { row } => assert_eq!((row.kind, row.id.as_str()), (RowKind::Project, walls.launch.as_str()), "a straddler: role {role}"),
            other => panic!("a straddler: role {role}: refused as {other:?}, not as no project"),
        }
        refusals.push(format!("{refused} | {refused:?}"));
    }
    assert!(refusals.windows(2).all(|pair| pair[0] == pair[1]), "a straddler: its roles read apart: {refusals:?}");
    assert_eq!(snapshot(&w), before, "a straddler: nothing was recorded");

    // Open work: its project's role before the workspace's of the same
    // name, the workspace's own, and no other project's by its id.
    let made = w.ok(World::agent(&walls.worker), task_for(None, "Review"));
    assert_eq!(for_role_of(&w, &walls.launch, &made), Some(launch_review.clone()), "a name finds the project's role first");
    let made = w.ok(World::agent(&walls.worker), task_for(None, "Writer"));
    assert_eq!(for_role_of(&w, &walls.launch, &made), Some(writer.clone()), "open work: a workspace role by name");
    let made = w.ok(World::agent(&walls.worker), task_for(None, workspace_review.as_str()));
    assert_eq!(for_role_of(&w, &walls.launch, &made), Some(workspace_review.clone()), "open work: a workspace role by id");
    refused_alike(&mut w, &walls.worker, task_for(None, office_role.as_str()), task_for(None, GHOST_ROLE), RowKind::Role, office_role.as_str(), GHOST_ROLE, "open work: another project's role by id");
    no_role_named(&mut w, &walls.worker, task_for(None, "Packer"), task_for(None, "Nobody here"), "Packer", "open work: another project's role by name");

    // The member, as before: any role by its id.
    let made = w.ok(w.member(), task_for(Some(&walls.launch), office_role.as_str()));
    assert_eq!(for_role_of(&w, &walls.launch, &made), Some(office_role.clone()), "the member: any role by its id");
    let made = w.ok(w.member(), task_for(Some(&walls.vault), "Writer"));
    assert_eq!(for_role_of(&w, &walls.vault, &made), Some(writer.clone()), "the member: a workspace role on a sealed board");
}

fn bout_seq(applied: &Applied) -> u64 {
    match &applied.output {
        Output::Board { board } => board.seq.expect("a seq"),
        other => panic!("not a board result: {other:?}"),
    }
}

// ------------------------------------------------------- R3: #12196 residuals

/// #1: a resource a thread adds that does not reach it is refused in words
/// that fit it: an open thread outside projects is told to include work
/// outside projects (before: that no reach covers work under a sealed
/// thread, which it is not), and a project's thread, a sealed helper
/// outside projects included (its work is its root's project's), to name
/// its project.
#[test]
fn a_resource_that_does_not_reach_its_adder_is_refused_in_words_that_fit() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let home = w.thread(None, "Morning things");
    let mut create = new_thread(None, "A sealed helper");
    create.parent = Some(ThreadParent { thread: walls.inside.clone(), parent_as: ParentAs::Helper });
    let sealed_helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    let add = |reach: Value| command("resource.add", json!({ "name": "A printer", "at_once": 1, "reach": reach }));
    let reason = |w: &mut World, by: &ThreadId, reach: Value| match w.refused(World::agent(by), add(reach)) {
        Rejected::Invalid { reason } => reason,
        other => panic!("{by}: refused as {other:?}"),
    };
    let said = reason(&mut w, &home, only(&[&walls.office]));
    assert!(said.contains("include work outside projects"), "an open thread outside projects: {said}");
    assert!(!said.contains("sealed"), "an open thread outside projects is told of no sealed work: {said}");
    let said = reason(&mut w, &walls.worker, only(&[&walls.office]));
    assert!(said.contains("name its project"), "a project's thread: {said}");
    let outside_only = json!({ "projects": { "kind": "none" }, "threads": { "kind": "all_outside" } });
    let said = reason(&mut w, &sealed_helper, outside_only);
    assert!(said.contains("name its project"), "a sealed helper outside projects: {said}");
    assert!(!said.contains("include work outside projects"), "a sealed helper is never told to reach open work: {said}");
}

/// #1, the sealed case: a sealed project's thread whose root is a Home
/// thread (outside projects) does not straddle (`sees_thread` reads no
/// side outside projects), yet no reach a thread may give covers both its
/// sides: refused as such, never told to name its project. A reach that
/// covers both reaches open work (threads outside projects), refused as
/// reaching past its compartment.
#[test]
fn a_sealed_thread_under_a_home_root_is_told_no_reach_of_its_own_will_do() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let home = w.thread(None, "Morning things");
    let mut create = new_thread(Some(&walls.vault), "Books, from home");
    create.parent = Some(ThreadParent { thread: home.clone(), parent_as: ParentAs::Helper });
    let under_home: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    let add = |reach: Option<Value>| match reach {
        Some(reach) => command("resource.add", json!({ "name": "A printer", "at_once": 1, "reach": reach })),
        None => command("resource.add", json!({ "name": "A printer", "at_once": 1 })),
    };
    let reason = |w: &mut World, reach: Option<Value>| {
        let before = snapshot(w);
        let said = match w.refused(World::agent(&under_home), add(reach)) {
            Rejected::Invalid { reason } => reason,
            other => panic!("refused as {other:?}"),
        };
        assert_eq!(snapshot(w), before, "nothing was added: {said}");
        said
    };
    for (what, reach) in [("no reach", None), ("its own project", Some(only(&[&walls.vault]))), ("everywhere", Some(json!({})))] {
        let said = reason(&mut w, reach);
        assert!(said.contains("no reach a thread may give covers work outside projects under a sealed one"), "{what}: {said}");
        assert!(!said.contains("name its project"), "{what}: {said}");
    }
    let both_sides = json!({ "projects": { "kind": "only", "projects": [walls.vault] }, "threads": { "kind": "all_outside" } });
    let said = reason(&mut w, Some(both_sides));
    assert!(said.contains("reaches only that compartment's work"), "a reach covering both sides: {said}");
}

/// A machine every wall may run on.
fn machine(w: &mut World, walls: &Walls) {
    let office = w.place("The office machine", 8);
    let every_wall = json!({ "projects": { "kind": "only", "projects": [walls.launch, walls.office, walls.vault] }, "threads": { "kind": "all_outside" } });
    w.ok(w.member(), command("reach.set", json!({ "target": { "kind": "place", "place": office }, "reach": every_wall, "force": true })));
}

/// `thread` running.
fn running(w: &mut World, thread: &ThreadId) {
    w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: false, move_up_only_if_queued: false })).unwrap();
    let state = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap().state;
    assert_eq!(state, ThreadState::Running, "{thread} runs");
}

fn wanted(parent: &ThreadId, id: Option<&ThreadId>, role: Option<&str>, name: Option<&str>) -> Command {
    Command::HubHelperWanted(HelperWanted {
        id: id.cloned(),
        parent: parent.clone(),
        title: "A look".into(),
        role: role.map(|r| r.parse().unwrap()),
        role_name: name.map(Into::into),
        harness: None,
        model: None,
        item: None,
        no_queue: false,
        wait_mode: None,
        caller_in_vm: None,
        caller_node: None,
    })
}

/// #2: a straddler starting a helper (or giving one a later task) names no
/// role by its name, its own project's included, nor by its id: each read
/// word for word as a name or an id that is not there. Open work still
/// starts one in its project's role by name.
#[test]
fn a_straddler_names_no_role_for_a_helper_not_even_its_own_projects() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let launch_review = w.role("Review", |r| r.scope = Scope::Project { project: walls.launch.clone() });
    let writer = w.role("Writer", |_| {});
    machine(&mut w, &walls);
    running(&mut w, &walls.straddler);
    let mut create = new_thread(Some(&walls.launch), "A look before");
    create.parent = Some(ThreadParent { thread: walls.straddler.clone(), parent_as: ParentAs::Helper });
    let helper: ThreadId = made(&w.ok(w.member(), Command::ThreadCreate(create)));
    for (what, id) in [("helper_wanted", None), ("helper_again", Some(&helper))] {
        for (name, role) in [("Review", &launch_review), ("Writer", &writer)] {
            let before = snapshot(&w);
            let kept = w.hub(wanted(&walls.straddler, id, None, Some(name))).unwrap_err();
            let gone = w.hub(wanted(&walls.straddler, id, None, Some("Nobody here"))).unwrap_err();
            assert!(matches!(kept, Rejected::Invalid { .. }), "{what} {name}: {kept:?}");
            assert_eq!(
                format!("{kept} | {kept:?}").replace(name, "<name>"),
                format!("{gone} | {gone:?}").replace("Nobody here", "<name>"),
                "{what}: role {name} by name reads as one that names none"
            );
            let kept = w.hub(wanted(&walls.straddler, id, Some(role.as_str()), None)).unwrap_err();
            let gone = w.hub(wanted(&walls.straddler, id, Some(GHOST_ROLE), None)).unwrap_err();
            assert_eq!(kept, Rejected::NotFound { row: RowRef::new(RowKind::Role, role.as_str()) }, "{what}: role {name} by id");
            assert_eq!(
                serde_json::to_string(&kept).unwrap().replace(role.as_str(), "<id>"),
                serde_json::to_string(&gone).unwrap().replace(GHOST_ROLE, "<id>"),
                "{what}: role {name} by id"
            );
            assert_eq!(snapshot(&w), before, "{what}: nothing started for {name}");
        }
    }
    // Open work still finds its project's role by name.
    running(&mut w, &walls.worker);
    let started = w.hub(wanted(&walls.worker, None, None, Some("Review")));
    assert!(!matches!(&started, Err(Rejected::Invalid { reason }) if reason.contains("no role here is named")), "{started:?}");
}

fn say(thread: &ThreadId, text: &str, mentions: Vec<TurnMention>) -> Command {
    Command::ThreadSend(ThreadText { thread: thread.clone(), text: text.into(), mentions, execution_target: None, draft: None })
}

fn role_tag(role: &RoleId) -> TurnMention {
    TurnMention::Role { role: role.clone(), name: String::new() }
}

fn tags(w: &World, thread: &ThreadId) -> Vec<RoleId> {
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    row.queued
        .last()
        .expect("a message waits")
        .mentions
        .iter()
        .filter_map(|m| match m {
            TurnMention::Role { role, .. } => Some(role.clone()),
            TurnMention::Model { .. } | TurnMention::Project { .. } => None,
        })
        .collect()
}

/// #4: a thread whose parent's project was sealed after its message was
/// tagged, moved into another open project, straddles the wall: it keeps
/// no queued role tag, the workspace's included. Moved the same way under
/// an open parent, it keeps the workspace's.
#[test]
fn a_thread_moved_across_a_wall_keeps_no_queued_role_tag() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hiring = w.project("Hiring");
    let books = w.project("Client books");
    let press = w.project("Press");
    let writer = w.role("Writer", |_| {});
    let review = w.role("Review", |r| r.scope = Scope::Project { project: launch.clone() });
    let helper_in = |w: &mut World, root: &ThreadId| -> ThreadId {
        let mut create = new_thread(Some(&launch), "Draft it");
        create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
        made(&w.ok(w.member(), Command::ThreadCreate(create)))
    };
    let books_root = w.thread(Some(&books), "Close the books");
    let press_root = w.thread(Some(&press), "The press kit");
    let crossing = helper_in(&mut w, &books_root);
    let staying = helper_in(&mut w, &press_root);
    for thread in [&crossing, &staying] {
        w.ok(w.member(), say(thread, "@Writer and @Review", vec![role_tag(&writer), role_tag(&review)]));
        assert_eq!(tags(&w, thread), vec![writer.clone(), review.clone()], "tagged while open");
    }
    // The root's project is sealed: `crossing` now straddles.
    seal(&mut w, &books, "Client");
    for thread in [&crossing, &staying] {
        w.ok(w.member(), Command::ThreadMove(ThreadMove { thread: thread.clone(), project: Some(hiring.clone()) }));
    }
    assert_eq!(tags(&w, &crossing), Vec::<RoleId>::new(), "a straddler keeps no role tag");
    assert_eq!(tags(&w, &staying), vec![writer.clone()], "open work keeps the workspace's");
}
