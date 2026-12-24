//! What an item waits on and what reports it never tell a row kept from
//! the caller (across a sealed compartment's wall) from one that is not
//! there (`#6553 M6`, `itm_01M9J20H0E1AJJ5MYDQJX051A7`). A caller's chosen
//! id for a row it makes (`#6553 P2-6`) is held by `chosen_id_oracle.rs`.
//!
//! - A hold, a role's room, a place's room and what an item needs (a
//!   place, a connection, a Git account, a channel) that are kept from the
//!   caller read as not there, word for word, on `item.file`, `item.wait`
//!   and `wait.add`. `wait.remove` reads no hold, room or need it names,
//!   so it answers alike for one kept and one not there, and a thread
//!   still clears its own wait on a role or a resource removed since. A
//!   resource is seen by its reach (`#7648` P2-3): one kept for a sealed
//!   compartment reads as not there to open work, and an open one to
//!   sealed work.
//! - What reports an item (`source`: a thread, a held conversation, an
//!   item, a routine's run, a note, a channel's message) kept from the
//!   caller reads as not there.
//!
//! Run with `cargo test -p pill-record --test sealed_commands sealed_chosen_ids_and_waits::`.


use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;
use serde_json::{json, Value};

const GHOST_ITEM: &str = "itm_01JD0000000000000000000000";
const GHOST_THREAD: &str = "thr_01JD0000000000000000000000";
const GHOST_ROLE: &str = "rol_01JD0000000000000000000000";
const GHOST_HOLD: &str = "hld_01JD0000000000000000000000";
const GHOST_PLACE: &str = "plc_01JD0000000000000000000000";
const GHOST_RUN: &str = "run_01JD0000000000000000000000";
const GHOST_NOTE: &str = "not_01JD0000000000000000000000";
const GHOST_CHANNEL: &str = "No such line";
const GHOST_CONNECTION: &str = "con_01JD0000000000000000000000";
const GHOST_GIT_ACCOUNT: &str = "gac_01JD0000000000000000000000";
const GHOST_RESOURCE: &str = "res_01JD0000000000000000000000";
/// A page's content, kept by the hub: the record holds its digest.
const BLOB: &str = "sha256:cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

/// Two refusals read the same, word for word, once each names the id it
/// was given.
fn alike(kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    assert_eq!(
        format!("{kept} | {kept:?} | {}", serde_json::to_string(kept).unwrap()).replace(kept_id, "<id>"),
        format!("{missing} | {missing:?} | {}", serde_json::to_string(missing).unwrap()).replace(missing_id, "<id>"),
        "{what}: what the caller may not see and what is not there read apart"
    );
}

/// Refused as a row of `kind` that is not there, word for word as `missing`.
fn hidden_as(kind: RowKind, kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
    let (Rejected::NotFound { row: kept_row }, Rejected::NotFound { row: missing_row }) = (kept, missing) else {
        panic!("{what}: refused as {kept:?} and {missing:?}, not both as nothing");
    };
    assert_eq!((kept_row.kind, kept_row.id.as_str()), (kind, kept_id), "{what}: {kept:?}");
    assert_eq!((missing_row.kind, missing_row.id.as_str()), (kind, missing_id), "{what}: {missing:?}");
    alike(kept, kept_id, missing, missing_id, what);
}

/// An open project with a worker, and a sealed one with a thread of its
/// own and rows of every kind the tests name.
struct Walls {
    launch: ProjectId,
    vault: ProjectId,
    vault_compartment: CompartmentId,
    worker: ThreadId,
    inside: ThreadId,
    launch_item: ItemId,
    vault_item: ItemId,
}

fn walls(w: &mut World) -> Walls {
    let launch = w.project("Spring launch");
    let vault = w.project("Client books");
    let vault_compartment: CompartmentId = made(&w.ok(w.member(), command("compartment.create", json!({ "name": "Client", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", json!({ "project": vault, "compartment": vault_compartment })));
    let worker = w.thread(Some(&launch), "Print the posters");
    let inside = w.thread(Some(&vault), "Close the books");
    let (launch_item, _) = w.file(w.member(), filing(&launch, "Order the paper"));
    let (vault_item, _) = w.file(w.member(), filing(&vault, "Close the quarter"));
    Walls { launch, vault, vault_compartment, worker, inside, launch_item, vault_item }
}

fn filing(project: &ProjectId, title: &str) -> ItemFile {
    serde_json::from_value(json!({ "project": project, "title": title })).unwrap()
}

/// A hold the member sets on `item`, released by his go.
fn hold_on(w: &mut World, item: &ItemId) -> HoldId {
    made(&w.ok(w.member(), command("hold.set", json!({ "reason": "Waiting on the auditor", "releases": { "kind": "go" }, "items": [item] }))))
}

/// A place that reaches only a compartment's projects.
fn place_for(w: &mut World, name: &str, compartment: &CompartmentId) -> PlaceId {
    let place = w.place(name, 2);
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Place { place: place.clone() },
            reach: Some(Reach { projects: ProjectReach::Compartments { compartments: vec![compartment.clone()] }, ..Reach::nowhere() }),
            force: true,
        }),
    );
    place
}

/// A routine of `scope` that runs now.
fn running_routine(w: &mut World, scope: Value, name: &str) -> RoutineId {
    let create = json!({
        "scope": scope,
        "name": name,
        "when": { "kind": "manual" },
        "does": { "kind": "check", "name": "ci" },
    });
    let routine: RoutineId = made(&w.ok(w.member(), command("routine.create", create)));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: true, cause: None })).unwrap();
    routine
}

fn routine_row(w: &World, routine: &RoutineId) -> Routine {
    w.store.find::<Routine>(routine.as_str()).unwrap().expect("the routine is there")
}

/// Every way a thread puts a wait on an item, naming `on`.
fn wait_commands(launch: &ProjectId, item: &ItemId, on: &Value) -> Vec<(&'static str, Command)> {
    vec![
        ("item.file", command("item.file", json!({ "project": launch, "title": "Waits", "waits_on": [{ "on": on }] }))),
        ("item.wait", command("item.wait", json!({ "item": item, "on": [{ "on": on }] }))),
        ("wait.add", command("wait.add", json!({ "waiter": { "kind": "item", "item": item }, "on": on }))),
    ]
}

/// Taking a wait on `on` off `item`.
fn wait_remove(item: &ItemId, on: &Value) -> Command {
    command("wait.remove", json!({ "waiter": { "kind": "item", "item": item }, "on": on }))
}

/// A connection, a Git account and a channel that reach only a
/// compartment's projects.
fn integrations_for(w: &mut World, compartment: &CompartmentId) -> (ConnectionId, GitAccountId, String) {
    let connection: ConnectionId = made(&w.ok(
        w.member(),
        command("connection.make", json!({ "name": "Client tool", "runs_on": { "on": "kind", "kind": "any" }, "backend": { "type": "cli", "program": "client-tool" } })),
    ));
    let git_account: GitAccountId = made(&w.ok(
        w.member(),
        command("git_account.add", json!({ "forge": "github", "login": "client", "sign_in": { "kind": "app", "secret_ref": "git:client", "how": "token" } })),
    ));
    let channel = "Client desk".to_owned();
    w.ok(w.member(), command("channel.add", json!({ "name": channel, "kind": "example" })));
    let only = Reach { projects: ProjectReach::Compartments { compartments: vec![compartment.clone()] }, ..Reach::nowhere() };
    for target in [
        ReachTarget::Connection { connection: connection.clone() },
        ReachTarget::GitAccount { git_account: git_account.clone() },
        ReachTarget::Channel { channel: channel.clone() },
    ] {
        w.ok(w.member(), Command::ReachSet(ReachSet { inherit: false, target, reach: Some(only.clone()), force: true }));
    }
    (connection, git_account, channel)
}

/// Security (#6553 M6): a hold, a role's or a place's room, and a place, a
/// connection, a Git account or a channel an item needs, kept for a sealed
/// compartment, read as not there to an open project's thread, word for
/// word, on every command that puts a wait on an item; and to a routine's
/// filing. Taking one off answers alike for one kept and one not there.
/// One it sees, it waits on (its own compartment's place, connection, Git
/// account, channel and resource too); a resource is seen by its reach
/// (`#7648` P2-3), held or not.
#[test]
fn what_an_item_waits_on_reads_as_missing_across_a_wall() {
    let mut w = World::new();
    let Walls { launch, vault, vault_compartment, worker, inside, launch_item, vault_item } = walls(&mut w);
    let vault_hold = hold_on(&mut w, &vault_item);
    let launch_hold = hold_on(&mut w, &launch_item);
    let vault_role = w.role("Vault Keeper", |role| role.scope = Scope::Project { project: vault.clone() });
    let vault_place = place_for(&mut w, "Client machine", &vault_compartment);
    let (vault_connection, vault_git, vault_channel) = integrations_for(&mut w, &vault_compartment);
    let vault_only = Reach { projects: ProjectReach::Compartments { compartments: vec![vault_compartment.clone()] }, ..Reach::nowhere() };
    let held = w.resource_reaching("The vault printer", 1, Some(vault_only));
    w.ok(World::agent(&inside), command("resource.take", json!({ "resource": held })));

    let cases: Vec<(RowKind, Value, String, Value, &str)> = vec![
        (RowKind::Hold, json!({ "kind": "hold", "hold": vault_hold }), vault_hold.to_string(), json!({ "kind": "hold", "hold": GHOST_HOLD }), GHOST_HOLD),
        (RowKind::Role, json!({ "kind": "capacity", "of": { "kind": "role", "role": vault_role } }), vault_role.to_string(), json!({ "kind": "capacity", "of": { "kind": "role", "role": GHOST_ROLE } }), GHOST_ROLE),
        (RowKind::Place, json!({ "kind": "capacity", "of": { "kind": "place", "place": vault_place } }), vault_place.to_string(), json!({ "kind": "capacity", "of": { "kind": "place", "place": GHOST_PLACE } }), GHOST_PLACE),
        (RowKind::Place, json!({ "kind": "needs", "of": { "kind": "place", "place": vault_place } }), vault_place.to_string(), json!({ "kind": "needs", "of": { "kind": "place", "place": GHOST_PLACE } }), GHOST_PLACE),
        (RowKind::Connection, json!({ "kind": "needs", "of": { "kind": "connection", "connection": vault_connection } }), vault_connection.to_string(), json!({ "kind": "needs", "of": { "kind": "connection", "connection": GHOST_CONNECTION } }), GHOST_CONNECTION),
        (RowKind::GitAccount, json!({ "kind": "needs", "of": { "kind": "git_account", "git_account": vault_git } }), vault_git.to_string(), json!({ "kind": "needs", "of": { "kind": "git_account", "git_account": GHOST_GIT_ACCOUNT } }), GHOST_GIT_ACCOUNT),
        (RowKind::Channel, json!({ "kind": "needs", "of": { "kind": "channel", "channel": vault_channel } }), vault_channel.clone(), json!({ "kind": "needs", "of": { "kind": "channel", "channel": GHOST_CHANNEL } }), GHOST_CHANNEL),
        (RowKind::Resource, json!({ "kind": "capacity", "of": { "kind": "resource", "resource": held } }), held.to_string(), json!({ "kind": "capacity", "of": { "kind": "resource", "resource": GHOST_RESOURCE } }), GHOST_RESOURCE),
    ];
    let before = w.item(&launch_item);
    for (kind, kept, kept_id, gone, gone_id) in &cases {
        let kept_cmds = wait_commands(&launch, &launch_item, kept);
        let gone_cmds = wait_commands(&launch, &launch_item, gone);
        for ((name, kept_cmd), (_, gone_cmd)) in kept_cmds.into_iter().zip(gone_cmds) {
            let refused = w.refused(World::agent(&worker), kept_cmd);
            let missing = w.refused(World::agent(&worker), gone_cmd);
            hidden_as(*kind, &refused, kept_id, &missing, gone_id, &format!("{name} on {kept_id}"));
        }
        // Taking one off reads no row it names: the same answer for both.
        let kept_off = w.ok(World::agent(&worker), wait_remove(&launch_item, kept));
        let gone_off = w.ok(World::agent(&worker), wait_remove(&launch_item, gone));
        assert!(matches!(&kept_off.output, Output::Skipped { .. }), "wait.remove on {kept_id}: {:?}", kept_off.output);
        assert_eq!(
            serde_json::to_string(&kept_off.output).unwrap().replace(kept_id.as_str(), "<id>"),
            serde_json::to_string(&gone_off.output).unwrap().replace(gone_id, "<id>"),
            "wait.remove on {kept_id}"
        );
    }
    assert_eq!(w.item(&launch_item).waits_on, before.waits_on, "no wait was put on or taken off");

    // A routine's filing alike.
    let routine = Actor::Routine { routine: running_routine(&mut w, json!({ "kind": "project", "project": launch }), "Launch nightly") };
    let filing_on = |on: &Value| command("item.file", json!({ "project": launch, "title": "Waits", "waits_on": [{ "on": on }] }));
    for (kind, kept, kept_id, gone, gone_id) in &cases {
        let refused = w.refused(routine.clone(), filing_on(kept));
        let missing = w.refused(routine.clone(), filing_on(gone));
        hidden_as(*kind, &refused, kept_id, &missing, gone_id, &format!("a routine's filing on {kept_id}"));
    }

    // A resource is seen by its reach (`#7648` P2-3): a sealed thread
    // waits on its own compartment's, held or not, and an open thread on
    // one reaching everywhere; an open resource reads as not there to
    // sealed work, word for word as a ghost.
    let free = w.resource("The shared printer", 1);
    let on_free = json!({ "kind": "capacity", "of": { "kind": "resource", "resource": free } });
    let on_held = json!({ "kind": "capacity", "of": { "kind": "resource", "resource": held } });
    let on_ghost = json!({ "kind": "capacity", "of": { "kind": "resource", "resource": GHOST_RESOURCE } });
    for ((name, kept_cmd), (_, gone_cmd)) in wait_commands(&vault, &vault_item, &on_free).into_iter().zip(wait_commands(&vault, &vault_item, &on_ghost)) {
        let refused = w.refused(World::agent(&inside), kept_cmd);
        let missing = w.refused(World::agent(&inside), gone_cmd);
        hidden_as(RowKind::Resource, &refused, free.as_str(), &missing, GHOST_RESOURCE, &format!("a sealed thread, {name} on an open resource"));
    }
    for (who, by, project, item, on) in [
        ("a sealed thread on its compartment's resource", &inside, &vault, &vault_item, &on_held),
        ("an open thread on an open resource", &worker, &launch, &launch_item, &on_free),
    ] {
        let mut cmds = wait_commands(project, item, on).into_iter();
        let (_, file) = cmds.next().unwrap();
        let filed = w.ok(World::agent(by), file);
        assert!(matches!(filed.output, Output::Filed { .. }), "{who}: {:?}", filed.output);
        for (name, cmd) in cmds {
            let applied = w.send(World::agent(by), cmd);
            assert!(applied.is_ok(), "{who}, {name}: {applied:?}");
        }
        assert!(w.item(item).waits_on.iter().any(|wait| &serde_json::to_value(&wait.on).unwrap() == on), "{who}: the wait is on");
    }

    // What its own compartment's reach covers, a thread inside it waits
    // on: a place, a connection, a Git account and a channel kept for it,
    // on every command that puts a wait on an item.
    for on in [
        json!({ "kind": "needs", "of": { "kind": "place", "place": vault_place } }),
        json!({ "kind": "needs", "of": { "kind": "connection", "connection": vault_connection } }),
        json!({ "kind": "needs", "of": { "kind": "git_account", "git_account": vault_git } }),
        json!({ "kind": "needs", "of": { "kind": "channel", "channel": vault_channel } }),
    ] {
        for (name, cmd) in wait_commands(&vault, &vault_item, &on) {
            let applied = w.send(World::agent(&inside), cmd);
            assert!(applied.is_ok(), "a sealed thread, {name} on {on}: {applied:?}");
        }
        assert!(w.item(&vault_item).waits_on.iter().any(|wait| serde_json::to_value(&wait.on).unwrap() == on), "{on}: the wait is on");
    }

    // What it sees, it waits on: its project's hold, the workspace's
    // resource, its project's role.
    let launch_role = w.project_role(&launch, ProjectRole::Workhorse);
    for on in [
        json!({ "kind": "hold", "hold": launch_hold }),
        on_free,
        json!({ "kind": "capacity", "of": { "kind": "role", "role": launch_role } }),
    ] {
        let (_, file) = wait_commands(&launch, &launch_item, &on).remove(0);
        let filed = w.ok(World::agent(&worker), file);
        assert!(matches!(filed.output, Output::Filed { .. }), "{on}: {:?}", filed.output);
    }
    w.ok(World::agent(&worker), command("wait.add", json!({ "waiter": { "kind": "item", "item": launch_item }, "on": { "kind": "hold", "hold": launch_hold } })));
}

/// A thread clears its own wait on a role or a resource removed since it
/// put it on (PR-A P2-2): `wait.remove` reads no row it names, so the role
/// or resource being gone refuses nothing, and the wait is cleared.
#[test]
fn a_thread_clears_its_own_wait_on_a_removed_role_or_resource() {
    let mut w = World::new();
    let Walls { launch, worker, launch_item, .. } = walls(&mut w);
    let role = w.role("Typesetter", |role| role.scope = Scope::Project { project: launch.clone() });
    let resource = w.resource("The old press", 1);
    let ons = [
        json!({ "kind": "capacity", "of": { "kind": "role", "role": role } }),
        json!({ "kind": "capacity", "of": { "kind": "resource", "resource": resource } }),
    ];
    for on in &ons {
        w.ok(World::agent(&worker), command("wait.add", json!({ "waiter": { "kind": "item", "item": launch_item }, "on": on })));
    }
    let open = |w: &World, on: &Value| w.item(&launch_item).waits_on.iter().any(|wait| wait.open() && &serde_json::to_value(&wait.on).unwrap() == on);
    assert!(ons.iter().all(|on| open(&w, on)), "both waits are on");
    w.ok(w.member(), command("role.remove", json!({ "role": role })));
    w.ok(w.member(), command("resource.remove", json!({ "resource": resource })));
    assert!(w.store.find::<Role>(role.as_str()).unwrap().is_none(), "the role is gone");
    assert!(w.store.find::<Resource>(resource.as_str()).unwrap().is_none(), "the resource is gone");
    for on in &ons {
        let cleared = w.ok(World::agent(&worker), wait_remove(&launch_item, on));
        assert!(matches!(cleared.output, Output::Done), "{on}: {:?}", cleared.output);
        assert!(!open(&w, on), "{on}: the wait is cleared");
    }
}

/// Security (#6553 M6): what reports an item (a thread, an item, a
/// routine's run, a note, a channel's message) kept for a sealed
/// compartment reads as not there, word for word, to an open project's
/// thread and to a routine's filing. Its own thread, the member, and what
/// it sees still report one.
#[test]
fn what_reports_an_item_reads_as_missing_across_a_wall() {
    let mut w = World::new();
    let Walls { launch, vault, worker, inside, launch_item, vault_item, .. } = walls(&mut w);
    let vault_routine = running_routine(&mut w, json!({ "kind": "project", "project": vault }), "Vault nightly");
    let vault_run = routine_row(&w, &vault_routine).running.expect("a run goes").run;
    let vault_page: PageId = made(&w.ok(w.member(), command("page.create", json!({ "project": vault, "title": "Ledger", "kind": "markdown", "blob": BLOB }))));
    let vault_note: NoteId = made(&w.ok(w.member(), command("note.add", json!({ "page": vault_page, "kind": "text", "body": "Check this" }))));
    w.ok(w.member(), command("channel.add", json!({ "name": "Client line", "kind": "example" })));
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Channel { channel: "Client line".into() },
            reach: Some(Reach { projects: ProjectReach::Only { projects: vec![vault.clone()] }, ..Reach::nowhere() }),
            force: true,
        }),
    );

    let cases: Vec<(RowKind, Value, String, Value, String)> = vec![
        (RowKind::Thread, json!({ "kind": "thread", "thread": inside }), inside.to_string(), json!({ "kind": "thread", "thread": GHOST_THREAD }), GHOST_THREAD.into()),
        (RowKind::Item, json!({ "kind": "item", "item": vault_item }), vault_item.to_string(), json!({ "kind": "item", "item": GHOST_ITEM }), GHOST_ITEM.into()),
        (RowKind::Run, json!({ "kind": "run", "run": vault_run }), vault_run.to_string(), json!({ "kind": "run", "run": GHOST_RUN }), GHOST_RUN.into()),
        (RowKind::Note, json!({ "kind": "note", "note": vault_note }), vault_note.to_string(), json!({ "kind": "note", "note": GHOST_NOTE }), GHOST_NOTE.into()),
        (RowKind::Channel, json!({ "kind": "message", "channel": "Client line", "message": "m-1" }), "Client line".into(), json!({ "kind": "message", "channel": GHOST_CHANNEL, "message": "m-1" }), GHOST_CHANNEL.into()),
    ];
    let reported = |source: &Value| command("item.file", json!({ "project": launch, "title": "Reported", "source": source }));
    let routine = Actor::Routine { routine: running_routine(&mut w, json!({ "kind": "project", "project": launch }), "Launch nightly") };
    let rev = w.store.revision();
    for (kind, kept, kept_id, gone, gone_id) in &cases {
        for (who, by) in [("worker", World::agent(&worker)), ("routine", routine.clone())] {
            let refused = w.refused(by.clone(), reported(kept));
            let missing = w.refused(by, reported(gone));
            hidden_as(*kind, &refused, kept_id, &missing, gone_id, &format!("{who}: a source of {kept_id}"));
        }
    }
    assert_eq!(w.store.revision(), rev, "nothing was filed");

    // What it sees, it names: itself, the member, an open item, its own
    // project's routine's run.
    let launch_run = match &routine {
        Actor::Routine { routine } => routine_row(&w, routine).running.expect("a run goes").run,
        _ => unreachable!(),
    };
    for source in [
        json!({ "kind": "thread", "thread": worker }),
        json!({ "kind": "member", "member": w.owner }),
        json!({ "kind": "item", "item": launch_item }),
        json!({ "kind": "run", "run": launch_run }),
    ] {
        let filed = w.ok(World::agent(&worker), reported(&source));
        assert!(matches!(filed.output, Output::Filed { .. }), "{source}: {:?}", filed.output);
    }
    // A thread inside the vault names its own compartment's.
    let inside_filed = w.ok(World::agent(&inside), command("item.file", json!({ "project": vault, "title": "Reported inside", "source": { "kind": "note", "note": vault_note } })));
    assert!(matches!(inside_filed.output, Output::Filed { .. }), "{:?}", inside_filed.output);
}

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

/// An iMessage line for the owner's assistant, and his first message, so
/// his assistant thread is there.
fn owners_assistant(w: &mut World) -> ThreadId {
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
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant")
}

/// Security (#6553 M6, PR-A m5): the owner's assistant thread, a
/// conversation held from threads of work, reads as not there when a
/// thread of work names it as what reports an item, word for word as a
/// thread that is not there. The assistant names itself.
#[test]
fn a_held_conversation_reads_as_missing_as_a_source() {
    let mut w = World::new();
    let assistant = owners_assistant(&mut w);
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Print the posters");
    let home = w.thread(None, "Morning things");
    // Filed in its project, or, outside one, owed by the thread filing it.
    let reported = |by: &ThreadId, project: Option<&ProjectId>, source: &str| match project {
        Some(project) => command("item.file", json!({ "project": project, "title": "Reported", "source": { "kind": "thread", "thread": source } })),
        None => command("item.file", json!({ "thread": by, "title": "Reported", "source": { "kind": "thread", "thread": source } })),
    };
    let rev = w.store.revision();
    for (who, by, project) in [("worker", &worker, Some(&launch)), ("home", &home, None)] {
        let refused = w.refused(World::agent(by), reported(by, project, assistant.as_str()));
        let missing = w.refused(World::agent(by), reported(by, project, GHOST_THREAD));
        hidden_as(RowKind::Thread, &refused, assistant.as_str(), &missing, GHOST_THREAD, &format!("{who}: the owner's assistant as a source"));
    }
    assert_eq!(w.store.revision(), rev, "nothing was filed");
    let filed = w.ok(World::agent(&assistant), reported(&assistant, None, assistant.as_str()));
    assert!(matches!(filed.output, Output::Filed { .. }), "{:?}", filed.output);
}
