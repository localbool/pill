//! A routine a thread proposes, makes or changes names rows by their ids:
//! the connection it reads, where its watcher, gate and script run, the
//! outcome it files under, the thread it turns in, the role it runs as,
//! where its runs go, the thread and role a failed script wakes, and the
//! place its threads run. Each is checked by `setting::guard`
//! (`Viewer::routine_refs_seen`) before `routine::check` says anything of
//! it: one kept from the thread (across a sealed wall either way, or a
//! conversation the assistant holds from it) reads word for word as one
//! that is not there, and nothing is made, asked or changed. Before, the
//! routine's own checks told them apart ("in another project", "archived",
//! "not a discussion with the project's Hive", a sealed connection's name
//! and what it reads), and took some outright (a held conversation, or a
//! sealed root's helper, in a workspace routine).
//!
//! Each oracle test collects every case that reads apart and fails once
//! with the whole list, so a run against the unpatched guard shows each
//! one.
//!
//! `itm_01M9JTAMHHHBN0K01J8WZXMTYD` (`#7504` L1, `#7619` L6).
//!
//! Run with `cargo test -p pill-record --test sealed_routines sealed_routine_check_oracles::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST_THREAD: &str = "thr_01JD0000000000000000000000";
const GHOST_OUTCOME: &str = "out_01JD0000000000000000000000";
const GHOST_ROLE: &str = "rol_01JD0000000000000000000000";
const GHOST_PLACE: &str = "plc_01JD0000000000000000000000";
const GHOST_CONNECTION: &str = "con_01JD0000000000000000000000";
const GHOST_ITEM: &str = "itm_01JD0000000000000000000000";
const GHOST_NODE: &str = "nod_01JD0000000000000000000000";
const GHOST_PROJECT: &str = "prj_01JD0000000000000000000000";

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";
const DANA_PHONE: &str = "+1 555 0123";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn seal(w: &mut World, projects: &[&ProjectId], name: &str) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(vault.clone()) }));
    }
}

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

/// The built-in iMessage line, the member's own, with his assistant on it.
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

/// Dana, a contact on the iMessage line, and her own conversation.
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

/// A helper of `root` outside any project, started by the member.
fn helper_of(w: &mut World, root: &ThreadId, title: &str) -> ThreadId {
    let mut create = new_thread(None, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

fn only(project: &ProjectId) -> Reach {
    Reach { projects: ProjectReach::Only { projects: vec![project.clone()] }, threads: ThreadReach::None, lines: Vec::new(), except: Vec::new() }
}

/// A place kept for one project alone (`None`: the member's default reach).
fn place(w: &mut World, project: Option<&ProjectId>, name: &str) -> PlaceId {
    made(&w.ok(
        w.member(),
        Command::PlaceAdd(PlaceAdd {
            region: None,
            reach: project.map(only),
            kind: PlaceKind::Node,
            id: None,
            keeps_idle: None,
            updates: None,
            provider: String::new(),
            name: name.into(),
            location: Where::Here,
            at_once: 1,
            when_full: WhenFull::Queue,
        }),
    ))
}

/// A connection that reads `inbox` (or a CLI that reads nothing), kept for
/// one project alone (`None`: everywhere).
fn connection(w: &mut World, project: Option<&ProjectId>, name: &str, reader: bool) -> ConnectionId {
    made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            id: None,
            name: name.into(),
            reader: if reader { "blob:reader-1".into() } else { String::new() },
            reader_text: None,
            runs_on: RunsOn::Kind { kind: "any".into() },
            declares: Declares { reads: vec![Readable { what: "inbox".into(), options: Vec::new() }], ..Declares::default() },
            credential: None,
            kind: None,
            backend: if reader { ConnectionBackend::Reader } else { ConnectionBackend::Cli { program: "vaulttool".into(), health_cmd: Vec::new(), skill: None } },
            summary: None,
            use_when: None,
            reach: project.map(only),
        }),
    ))
}

/// A routine the member makes in `scope`: a turn on a fresh thread, by
/// hand.
fn routine_in(w: &mut World, scope: Value, name: &str) -> RoutineId {
    made(&w.ok(w.member(), command("routine.create", json!({ "scope": scope, "name": name, "when": { "kind": "manual" }, "does": { "kind": "turn", "text": "Sum up" } }))))
}

fn project_scope(project: &ProjectId) -> Value {
    json!({ "kind": "project", "project": project })
}

fn workspace() -> Value {
    json!({ "kind": "workspace" })
}

/// How a routine is sent: proposed or made in a scope, a change to one, or
/// the owner's assistant's own routine made or changed
/// (`assistant.routine.upsert`, on his iMessage line).
#[derive(Clone)]
enum Verb {
    Propose(Value),
    Create(Value),
    Update(RoutineId),
    Upsert(Option<RoutineId>),
}

impl Verb {
    fn label(&self) -> &'static str {
        match self {
            Verb::Propose(_) => "routine.propose",
            Verb::Create(_) => "routine.create",
            Verb::Update(_) => "routine.update",
            Verb::Upsert(None) => "assistant.routine.upsert (new)",
            Verb::Upsert(Some(_)) => "assistant.routine.upsert (change)",
        }
    }

    /// The command, with `fields` laid over a manual turn (a change names
    /// only `fields`).
    fn send(&self, name: &str, fields: &Value) -> Command {
        let mut args = match self {
            Verb::Propose(scope) | Verb::Create(scope) => {
                json!({ "scope": scope, "name": name, "when": { "kind": "manual" }, "does": { "kind": "turn", "text": "Sum up" } })
            }
            Verb::Update(routine) => json!({ "routine": routine }),
            Verb::Upsert(routine) => {
                let mut args = json!({ "name": name, "line": "iMessage", "when": { "kind": "manual" }, "text": "Sum up" });
                if let Some(routine) = routine {
                    args["routine"] = json!(routine);
                }
                args
            }
        };
        for (k, v) in fields.as_object().expect("fields are an object") {
            args[k] = v.clone();
        }
        let name = match self {
            Verb::Upsert(_) => "assistant.routine.upsert",
            verb => verb.label(),
        };
        command(name, args)
    }
}

/// One kept row named in a routine's field, beside a ghost of its kind.
struct Case {
    what: String,
    kept: String,
    ghost: &'static str,
    kind: RowKind,
    fields: Box<dyn Fn(&str) -> Value>,
    /// Words of the kept row that must never be said back.
    secrets: Vec<String>,
}

fn case(what: impl Into<String>, kept: impl ToString, ghost: &'static str, kind: RowKind, fields: impl Fn(&str) -> Value + 'static) -> Case {
    Case { what: what.into(), kept: kept.to_string(), ghost, kind, fields: Box::new(fields), secrets: Vec::new() }
}

impl Case {
    fn hiding(mut self, words: &[&str]) -> Case {
        self.secrets = words.iter().map(|w| (*w).to_owned()).collect();
        self
    }
}

fn argv() -> Value {
    json!({ "kind": "argv", "program": "true" })
}

fn bad_argv() -> Value {
    json!({ "kind": "argv", "program": "" })
}

fn at_place(place: &str) -> Value {
    json!({ "kind": "place", "place": place })
}

/// Every row a routine's turn may name as a thread: `turn.thread`,
/// `turn.to = thread` and a failed script's `on_error.thread`.
fn thread_cases(label: &str, thread: &ThreadId) -> Vec<Case> {
    vec![
        case(format!("does.turn.thread names {label}"), thread, GHOST_THREAD, RowKind::Thread, |id| json!({ "does": { "kind": "turn", "text": "Sum up", "thread": id } })),
        case(format!("does.turn.to = thread names {label}"), thread, GHOST_THREAD, RowKind::Thread, |id| {
            json!({ "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "thread", "thread": id } } })
        }),
        case(format!("does.script.on_error.thread names {label}"), thread, GHOST_THREAD, RowKind::Thread, |id| {
            json!({ "does": { "kind": "script", "script": argv(), "on_error": { "prompt": "Look into it", "thread": id } } })
        }),
    ]
}

fn role_cases(label: &str, role: &RoleId) -> Vec<Case> {
    vec![
        case(format!("does.turn.role names {label}"), role, GHOST_ROLE, RowKind::Role, |id| json!({ "does": { "kind": "turn", "text": "Sum up", "role": id } })),
        case(format!("does.script.on_error.role names {label}"), role, GHOST_ROLE, RowKind::Role, |id| {
            json!({ "does": { "kind": "script", "script": argv(), "on_error": { "prompt": "Look into it", "role": id } } })
        }),
    ]
}

fn outcome_cases(label: &str, outcome: &OutcomeId, reader: &ConnectionId) -> Vec<Case> {
    let reader = reader.to_string();
    vec![
        case(format!("does.file.outcome names {label}"), outcome, GHOST_OUTCOME, RowKind::Outcome, move |id| {
            json!({ "reads": { "connection": reader, "what": "inbox" }, "does": { "kind": "file", "outcome": id } })
        }),
        // Without `reads`, `routine::check` refuses the shape first: the
        // guard comes before it.
        case(format!("does.file.outcome names {label}, reads nothing"), outcome, GHOST_OUTCOME, RowKind::Outcome, |id| json!({ "does": { "kind": "file", "outcome": id } })),
        case(format!("does.turn.to = new_task names {label}"), outcome, GHOST_OUTCOME, RowKind::Outcome, |id| {
            json!({ "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "new_task", "outcome": id } } })
        }),
        case(format!("does.turn.to = same_task names {label}"), outcome, GHOST_OUTCOME, RowKind::Outcome, |id| {
            json!({ "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "same_task", "outcome": id } } })
        }),
    ]
}

fn connection_cases(label: &str, reader: &ConnectionId, reader_name: &str, cli: &ConnectionId, cli_name: &str) -> Vec<Case> {
    vec![
        case(format!("reads.connection names {label} reader, asking what it does not read"), reader, GHOST_CONNECTION, RowKind::Connection, |id| {
            json!({ "reads": { "connection": id, "what": "calendar" }, "does": { "kind": "file" } })
        })
        .hiding(&[reader_name, "reads inbox"]),
        case(format!("reads.connection names {label} non-reader"), cli, GHOST_CONNECTION, RowKind::Connection, |id| {
            json!({ "reads": { "connection": id, "what": "inbox" }, "does": { "kind": "file" } })
        })
        .hiding(&[cli_name, "reader connection"]),
    ]
}

fn place_cases(label: &str, place: &PlaceId, name: &str) -> Vec<Case> {
    vec![
        case(format!("settings.place names {label}"), place, GHOST_PLACE, RowKind::Place, |id| json!({ "settings": { "ends": { "kind": "never" }, "place": id } })).hiding(&[name]),
        case(format!("when.watch.runs_on names {label}"), place, GHOST_PLACE, RowKind::Place, |id| json!({ "when": { "kind": "watch", "script": argv(), "runs_on": at_place(id) } })).hiding(&[name]),
        case(format!("when.watch.runs_on names {label}, ill-formed watcher"), place, GHOST_PLACE, RowKind::Place, |id| {
            json!({ "when": { "kind": "watch", "script": bad_argv(), "runs_on": at_place(id) } })
        })
        .hiding(&[name]),
        case(format!("does.script.runs_on names {label}"), place, GHOST_PLACE, RowKind::Place, |id| json!({ "does": { "kind": "script", "script": argv(), "runs_on": at_place(id) } })).hiding(&[name]),
        case(format!("does.script.runs_on names {label}, timeout out of range"), place, GHOST_PLACE, RowKind::Place, |id| {
            json!({ "does": { "kind": "script", "script": argv(), "runs_on": at_place(id), "timeout_ms": 1 } })
        })
        .hiding(&[name]),
        case(format!("gate.runs_on names {label}"), place, GHOST_PLACE, RowKind::Place, |id| json!({ "gate": { "script": argv(), "runs_on": at_place(id) } })).hiding(&[name]),
        case(format!("gate.runs_on names {label}, timeout out of range"), place, GHOST_PLACE, RowKind::Place, |id| json!({ "gate": { "script": argv(), "runs_on": at_place(id), "timeout_ms": 1 } }))
            .hiding(&[name]),
    ]
}

/// What a sent routine leaves behind: every routine, and how many asks.
fn trace(w: &World) -> (Value, usize) {
    (serde_json::to_value(w.store.all::<Routine>().unwrap()).unwrap(), w.store.all::<Ask>().unwrap().len())
}

/// Sends each case as each verb, kept and ghost, from `by`; every pair that
/// reads apart, is not refused as no row of its kind naming the id given,
/// says a kept row's words back, or leaves anything behind is written down.
fn read_alike(w: &mut World, failures: &mut Vec<String>, who: &str, by: &ThreadId, verbs: &[Verb], cases: &[Case]) {
    let mut n = 0;
    for verb in verbs {
        for case in cases {
            n += 1;
            let label = format!("{who}: {} — {}", verb.label(), case.what);
            let name = format!("Oracle {who} {n}");
            let before = trace(w);
            let kept = w.send(World::agent(by), verb.send(&name, &(case.fields)(&case.kept)));
            let ghost = w.send(World::agent(by), verb.send(&name, &(case.fields)(case.ghost)));
            if trace(w) != before {
                failures.push(format!("{label}: a routine was made, changed or asked for"));
            }
            let (kept, ghost) = match (kept, ghost) {
                (Err(kept), Err(ghost)) => (kept, ghost),
                (kept, ghost) => {
                    failures.push(format!("{label}: accepted (kept: {:?} | ghost: {:?})", kept.map(|a| a.output), ghost.map(|a| a.output)));
                    continue;
                }
            };
            let mut wrong = Vec::new();
            for (refused, id) in [(&kept, case.kept.as_str()), (&ghost, case.ghost)] {
                match refused {
                    Rejected::NotFound { row } if row.kind == case.kind && row.id == id => {}
                    other => wrong.push(format!("{other} ({other:?})")),
                }
            }
            if !wrong.is_empty() {
                failures.push(format!("{label}: not refused as no {:?} naming the id given: {}", case.kind, wrong.join(" | ")));
                continue;
            }
            let kept_words = format!("{kept} | {kept:?}").replace(&case.kept, "<id>");
            let ghost_words = format!("{ghost} | {ghost:?}").replace(case.ghost, "<id>");
            if kept_words != ghost_words {
                failures.push(format!("{label}: reads apart: `{kept_words}` vs `{ghost_words}`"));
            }
            for secret in &case.secrets {
                if format!("{kept} {kept:?}").contains(secret.as_str()) {
                    failures.push(format!("{label}: says `{secret}` back: {kept}"));
                }
            }
        }
    }
}

fn assert_none(failures: Vec<String>) {
    assert!(failures.is_empty(), "{} case(s) tell a kept row from a missing one:\n  {}", failures.len(), failures.join("\n  "));
}

/// The sealed side: Client A and Client B in one sealed compartment, Rival
/// in another; Spring launch and Autumn open.
struct World2 {
    w: World,
    client_a: ProjectId,
    rival: ProjectId,
    launch: ProjectId,
    assistant: ThreadId,
    conversation: ThreadId,
    // Client A's rows.
    sealed: ThreadId,
    archived: ThreadId,
    sealed_hive_thread: ThreadId,
    sealed_hive_role: RoleId,
    sealed_worker_role: RoleId,
    sealed_outcome: OutcomeId,
    sealed_item: ItemId,
    sealed_reader: ConnectionId,
    sealed_cli: ConnectionId,
    sealed_place: PlaceId,
    sealed_root_helper: ThreadId,
    // Rival's rows.
    rival_reader: ConnectionId,
    rival_cli: ConnectionId,
    rival_place: PlaceId,
    // Spring launch's rows.
    hive: ThreadId,
    worker: ThreadId,
    hive_role: RoleId,
    open_outcome: OutcomeId,
    open_item: ItemId,
    open_reader: ConnectionId,
    open_place: PlaceId,
    launch_routine: RoutineId,
    vault_routine: RoutineId,
}

fn world() -> World2 {
    let mut w = World::new();
    imessage(&mut w);
    let assistant = owners_assistant(&w);
    let conversation = dana(&mut w);
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    seal(&mut w, &[&client_a, &client_b], "Clients");
    let rival = w.project("Rival");
    seal(&mut w, &[&rival], "Rival");
    let launch = w.project("Spring launch");
    w.project("Autumn");

    let sealed = w.thread(Some(&client_a), "Clause review");
    let archived = w.thread(Some(&client_a), "Old clause review");
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: archived.clone() }));
    let sealed_hive_thread = w.hive(&client_a);
    let sealed_hive_role = w.project_role(&client_a, ProjectRole::Hive);
    let sealed_worker_role = w.project_role(&client_a, ProjectRole::Workhorse);
    let sealed_outcome = w.outcome(&client_a, "Contracts");
    let sealed_item = w.file(w.member(), item_under(&sealed_outcome, "Clause 9")).0;
    let sealed_reader = connection(&mut w, Some(&client_a), "Vault inbox", true);
    let sealed_cli = connection(&mut w, Some(&client_a), "Vault tool", false);
    let sealed_place = place(&mut w, Some(&client_a), "Vault box");
    let sealed_root_helper = helper_of(&mut w, &sealed, "Clause notes");

    let rival_reader = connection(&mut w, Some(&rival), "Rival inbox", true);
    let rival_cli = connection(&mut w, Some(&rival), "Rival tool", false);
    let rival_place = place(&mut w, Some(&rival), "Rival box");

    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Print run");
    let hive_role = w.project_role(&launch, ProjectRole::Hive);
    let open_outcome = w.outcome(&launch, "Print");
    let open_item = w.file(w.member(), item_under(&open_outcome, "Print quotes")).0;
    let open_reader = connection(&mut w, None, "Shared inbox", true);
    let open_place = place(&mut w, None, "Studio box");
    let launch_routine = routine_in(&mut w, project_scope(&launch), "Launch sweep");
    let vault_routine = routine_in(&mut w, project_scope(&client_a), "Vault sweep");

    World2 {
        w,
        client_a,
        rival,
        launch,
        assistant,
        conversation,
        sealed,
        archived,
        sealed_hive_thread,
        sealed_hive_role,
        sealed_worker_role,
        sealed_outcome,
        sealed_item,
        sealed_reader,
        sealed_cli,
        sealed_place,
        sealed_root_helper,
        rival_reader,
        rival_cli,
        rival_place,
        hive,
        worker,
        hive_role,
        open_outcome,
        open_item,
        open_reader,
        open_place,
        launch_routine,
        vault_routine,
    }
}

/// An open project's Hive proposing, making or changing its own routine
/// gets the same answer for every sealed row a routine names (Client A's
/// threads, active and archived, roles, outcome, task, connections and
/// place), and for the owner's assistant and a contact's conversation it
/// holds from it, as for a ghost id: the routine's own checks never speak
/// first.
#[test]
fn an_open_hive_reads_every_kept_row_a_routine_names_as_a_missing_one() {
    let mut s = world();
    let verbs = [Verb::Propose(project_scope(&s.launch)), Verb::Create(project_scope(&s.launch)), Verb::Update(s.launch_routine.clone())];
    let mut cases = Vec::new();
    cases.extend(thread_cases("a sealed thread", &s.sealed));
    cases.extend(thread_cases("an archived sealed thread", &s.archived));
    cases.extend(thread_cases("a sealed project's Hive", &s.sealed_hive_thread));
    cases.extend(thread_cases("the owner's assistant", &s.assistant));
    cases.extend(thread_cases("a contact's conversation", &s.conversation));
    cases.extend(role_cases("a sealed project's Hive role", &s.sealed_hive_role));
    cases.extend(role_cases("a sealed project's workhorse role", &s.sealed_worker_role));
    cases.extend(outcome_cases("a sealed outcome", &s.sealed_outcome, &s.open_reader));
    cases.push(case("does.turn.to = task names a sealed task", &s.sealed_item, GHOST_ITEM, RowKind::Item, |id| {
        json!({ "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "task", "item": id } } })
    }));
    cases.extend(connection_cases("a sealed", &s.sealed_reader, "Vault inbox", &s.sealed_cli, "Vault tool"));
    cases.extend(place_cases("a sealed place", &s.sealed_place, "Vault box"));
    let (hive, routine) = (s.hive.clone(), s.launch_routine.clone());
    let before = s.w.store.find::<Routine>(routine.as_str()).unwrap();
    let mut failures = Vec::new();
    read_alike(&mut s.w, &mut failures, "open hive", &hive, &verbs, &cases);
    assert_eq!(s.w.store.find::<Routine>(routine.as_str()).unwrap(), before, "its own routine is as it was");
    assert_none(failures);
}

/// A change to a routine that turns into one of another kind (a file, a
/// script) carrying a kept id is refused as that row not being there, as
/// for a ghost id, before the change is weighed against what the routine
/// is.
#[test]
fn a_change_of_kind_carrying_a_kept_id_reads_as_a_missing_row() {
    let mut s = world();
    let verbs = [Verb::Update(s.launch_routine.clone())];
    let reader = s.open_reader.to_string();
    let cases = vec![
        case("turn → file under a sealed outcome", &s.sealed_outcome, GHOST_OUTCOME, RowKind::Outcome, move |id| {
            json!({ "reads": { "connection": reader, "what": "inbox" }, "does": { "kind": "file", "outcome": id } })
        }),
        case("turn → script waking a sealed thread", &s.sealed, GHOST_THREAD, RowKind::Thread, |id| {
            json!({ "does": { "kind": "script", "script": argv(), "on_error": { "prompt": "Look into it", "thread": id } } })
        }),
        case("turn → script waking as a sealed role", &s.sealed_hive_role, GHOST_ROLE, RowKind::Role, |id| {
            json!({ "does": { "kind": "script", "script": argv(), "on_error": { "prompt": "Look into it", "role": id } } })
        }),
        case("turn → script on a sealed place", &s.sealed_place, GHOST_PLACE, RowKind::Place, |id| json!({ "does": { "kind": "script", "script": argv(), "runs_on": at_place(id) } })),
        case("turn → check, reading a sealed connection", &s.sealed_reader, GHOST_CONNECTION, RowKind::Connection, |id| {
            json!({ "reads": { "connection": id, "what": "calendar" }, "does": { "kind": "check", "name": "Fresh" } })
        })
        .hiding(&["Vault inbox"]),
    ];
    let hive = s.hive.clone();
    let mut failures = Vec::new();
    read_alike(&mut s.w, &mut failures, "open hive", &hive, &verbs, &cases);
    assert_none(failures);
}

/// A thread outside projects proposing or making a workspace routine: the
/// owner's assistant, a contact's conversation, a sealed root's helper
/// outside projects and a sealed thread are each refused as a missing
/// thread wherever a routine names a thread. Before, all but the sealed
/// thread under `to` were taken (`#7619` L6).
#[test]
fn a_workspace_routine_never_turns_in_a_held_conversation_or_a_sealed_helper() {
    let mut s = world();
    let home = s.w.thread(None, "Setting up");
    let verbs = [Verb::Propose(workspace()), Verb::Create(workspace())];
    let mut cases = Vec::new();
    cases.extend(thread_cases("the owner's assistant", &s.assistant));
    cases.extend(thread_cases("a contact's conversation", &s.conversation));
    cases.extend(thread_cases("a sealed root's helper outside projects", &s.sealed_root_helper));
    cases.extend(thread_cases("a sealed thread", &s.sealed));
    cases.extend(role_cases("a sealed project's Hive role", &s.sealed_hive_role));
    cases.extend(connection_cases("a sealed", &s.sealed_reader, "Vault inbox", &s.sealed_cli, "Vault tool"));
    cases.extend(place_cases("a sealed place", &s.sealed_place, "Vault box"));
    cases.extend(outcome_cases("a sealed outcome", &s.sealed_outcome, &s.open_reader));
    let mut failures = Vec::new();
    read_alike(&mut s.w, &mut failures, "home", &home, &verbs, &cases);
    assert_none(failures);
}

/// The other way: a wholly sealed project's Hive reads an open project's
/// thread, Hive, role, outcome and task as missing ones; and across two
/// sealed compartments, Client A's Hive reads Rival's connections and
/// place as missing ones, never their names.
#[test]
fn a_sealed_hive_reads_open_work_and_another_vaults_rows_as_missing_ones() {
    let mut s = world();
    let verbs = [Verb::Propose(project_scope(&s.client_a)), Verb::Create(project_scope(&s.client_a)), Verb::Update(s.vault_routine.clone())];
    let mut cases = Vec::new();
    cases.extend(thread_cases("an open project's thread", &s.worker));
    cases.extend(thread_cases("an open project's Hive", &s.hive));
    cases.extend(role_cases("an open project's Hive role", &s.hive_role));
    let own_reader = s.sealed_reader.clone();
    cases.extend(outcome_cases("an open outcome", &s.open_outcome, &own_reader));
    cases.push(case("does.turn.to = task names an open task", &s.open_item, GHOST_ITEM, RowKind::Item, |id| {
        json!({ "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "task", "item": id } } })
    }));
    cases.extend(connection_cases("Rival's", &s.rival_reader, "Rival inbox", &s.rival_cli, "Rival tool"));
    cases.extend(place_cases("Rival's place", &s.rival_place, "Rival box"));
    let (hive, routine) = (s.sealed_hive_thread.clone(), s.vault_routine.clone());
    let before = s.w.store.find::<Routine>(routine.as_str()).unwrap();
    let mut failures = Vec::new();
    read_alike(&mut s.w, &mut failures, "sealed hive", &hive, &verbs, &cases);
    assert_eq!(s.w.store.find::<Routine>(routine.as_str()).unwrap(), before, "its own routine is as it was");
    // Rival's Hive the same way, on Client A's rows.
    let rival_hive = s.w.hive(&s.rival);
    let mut cases = Vec::new();
    cases.extend(connection_cases("Client A's", &s.sealed_reader, "Vault inbox", &s.sealed_cli, "Vault tool"));
    cases.extend(place_cases("Client A's place", &s.sealed_place, "Vault box"));
    cases.extend(thread_cases("Client A's thread", &s.sealed));
    let verbs = [Verb::Propose(project_scope(&s.rival)), Verb::Create(project_scope(&s.rival))];
    read_alike(&mut s.w, &mut failures, "rival hive", &rival_hive, &verbs, &cases);
    assert_none(failures);
}

/// A routine that names only what its thread sees goes through as before:
/// an open Hive's own discussion, Hive role, outcome, task, a reader
/// connection for everywhere and a place for everywhere; a sealed Hive's
/// own compartment's thread, role, outcome, task, connection and place;
/// the owner's assistant turning in itself. A change is sent to a routine
/// of the same kind (a turn, a filing, a script), as a routine keeps what
/// it does. The member is never held to the guard: he makes and changes a
/// sealed project's routine naming its rows, and an open project's routine
/// naming a sealed outcome still gets the routine's own answer.
#[test]
fn a_routine_naming_only_what_its_thread_sees_goes_through() {
    let mut s = world();
    let mut n = 0;
    let mut refused = Vec::new();
    let mut accepted = |w: &mut World, by: &ThreadId, verb: &Verb, fields: Value, what: &str| {
        n += 1;
        let sent = w.send(World::agent(by), verb.send(&format!("Fine {n}"), &fields));
        match sent {
            // Asked of the member, made or changed: never skipped.
            Ok(applied) => {
                if !matches!(applied.output, Output::Raised { .. } | Output::Done | Output::Created { .. } | Output::Audited { .. }) {
                    refused.push(format!("{what} ({}): not raised, made or changed: {:?}", verb.label(), applied.output));
                }
            }
            Err(e) => refused.push(format!("{what} ({}): {e} ({e:?})", verb.label())),
        }
    };
    for (who, by, scope, routine, own_thread, role, outcome, item, reader, place) in [
        ("open hive", s.hive.clone(), project_scope(&s.launch), s.launch_routine.clone(), s.hive.clone(), s.hive_role.clone(), s.open_outcome.clone(), s.open_item.clone(), s.open_reader.clone(), s.open_place.clone()),
        (
            "sealed hive",
            s.sealed_hive_thread.clone(),
            project_scope(&s.client_a),
            s.vault_routine.clone(),
            s.sealed_hive_thread.clone(),
            s.sealed_hive_role.clone(),
            s.sealed_outcome.clone(),
            s.sealed_item.clone(),
            s.sealed_reader.clone(),
            s.sealed_place.clone(),
        ),
    ] {
        // Its own routines of each kind, made by the member, for a change
        // to send to.
        let member = s.w.member();
        let filing: RoutineId = made(&s.w.ok(
            member.clone(),
            command("routine.create", json!({ "scope": scope, "name": format!("{who} filing"), "when": { "kind": "manual" }, "reads": { "connection": reader, "what": "inbox" }, "does": { "kind": "file" } })),
        ));
        let script: RoutineId =
            made(&s.w.ok(member, command("routine.create", json!({ "scope": scope, "name": format!("{who} script"), "when": { "kind": "manual" }, "does": { "kind": "script", "script": argv() } }))));
        let fields = [
            ("its own thread, as its Hive", json!({ "does": { "kind": "turn", "text": "Sum up", "role": role, "to": { "kind": "thread", "thread": own_thread } } })),
            ("a new task under its outcome", json!({ "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "new_task", "outcome": outcome } } })),
            ("its own task", json!({ "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "task", "item": item } } })),
            ("filing what it reads under its outcome", json!({ "reads": { "connection": reader, "what": "inbox" }, "does": { "kind": "file", "outcome": outcome } })),
            ("its threads at its place", json!({ "settings": { "ends": { "kind": "never" }, "place": place } })),
            (
                "a script at its place, waking it",
                json!({ "does": { "kind": "script", "script": argv(), "runs_on": at_place(place.as_str()), "on_error": { "prompt": "Look into it", "thread": own_thread, "role": role } } }),
            ),
        ];
        for (what, fields) in &fields {
            let kind = fields["does"]["kind"].as_str().unwrap_or("turn");
            let own = match kind {
                "file" => filing.clone(),
                "script" => script.clone(),
                _ => routine.clone(),
            };
            for verb in [Verb::Propose(scope.clone()), Verb::Create(scope.clone()), Verb::Update(own)] {
                accepted(&mut s.w, &by, &verb, fields.clone(), &format!("{who}: {what}"));
            }
        }
    }
    let assistant = s.assistant.clone();
    accepted(
        &mut s.w,
        &assistant,
        &Verb::Propose(workspace()),
        json!({ "does": { "kind": "turn", "text": "Check the calendar", "to": { "kind": "thread", "thread": assistant } } }),
        "the owner's assistant turning in itself",
    );
    // His own routine (`assistant.routine.upsert`), made and changed,
    // turning in himself and in a contact's conversation he holds nothing
    // from.
    let conversation = s.conversation.clone();
    let mine: RoutineId = made(&s.w.ok(World::agent(&assistant), Verb::Upsert(None).send("His own", &json!({}))));
    for target in [&assistant, &conversation] {
        let to = json!({ "to": { "kind": "thread", "thread": target } });
        accepted(&mut s.w, &assistant, &Verb::Upsert(None), to.clone(), &format!("the owner's assistant's routine turning in {target}"));
        accepted(&mut s.w, &assistant, &Verb::Upsert(Some(mine.clone())), to, &format!("a change to the owner's assistant's routine turning in {target}"));
    }
    // A plain thread outside projects, turning a workspace routine in
    // itself.
    let home = s.w.thread(None, "Errands");
    accepted(&mut s.w, &home, &Verb::Propose(workspace()), json!({ "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "thread", "thread": home } } }), "a home thread turning in itself");
    assert!(refused.is_empty(), "{} routine(s) naming only what their thread sees were refused:\n  {}", refused.len(), refused.join("\n  "));

    // The member: never guarded.
    let member = s.w.member();
    let sealed_fields = json!({ "does": { "kind": "turn", "text": "Sum up", "role": s.sealed_hive_role, "to": { "kind": "new_task", "outcome": s.sealed_outcome } }, "settings": { "ends": { "kind": "never" }, "place": s.sealed_place } });
    s.w.ok(member.clone(), Verb::Create(project_scope(&s.client_a)).send("Member's vault routine", &sealed_fields));
    s.w.ok(member.clone(), Verb::Update(s.vault_routine.clone()).send("", &sealed_fields));
    let refused = s.w.refused(member, Verb::Create(project_scope(&s.launch)).send("Member's mix-up", &json!({ "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "new_task", "outcome": s.sealed_outcome } } })));
    assert!(matches!(refused, Rejected::Invalid { .. }), "the member gets the routine's own answer: {refused:?}");
    assert!(refused.to_string().contains("is in another project"), "{refused}");
}

/// The owner's assistant making or changing his own routine
/// (`assistant.routine.upsert`) names where its turns go: a sealed
/// project's thread, an archived one, a sealed project's Hive and a sealed
/// root's helper outside projects each read word for word as a missing
/// thread, and nothing is made or changed. Before, the routine's own check
/// told them apart ("is in a project", "is archived"), and took the helper
/// outright (#9874 P2-1).
#[test]
fn the_owners_assistant_routine_reads_every_kept_thread_as_a_missing_one() {
    let mut s = world();
    let assistant = s.assistant.clone();
    let mine: RoutineId = made(&s.w.ok(World::agent(&assistant), Verb::Upsert(None).send("His own", &json!({}))));
    let before = s.w.store.find::<Routine>(mine.as_str()).unwrap();
    let to = |label: &str, thread: &ThreadId| {
        case(format!("to = thread names {label}"), thread, GHOST_THREAD, RowKind::Thread, |id| json!({ "to": { "kind": "thread", "thread": id } }))
    };
    let cases = vec![
        to("a sealed project's thread", &s.sealed),
        to("an archived sealed thread", &s.archived),
        to("a sealed project's Hive", &s.sealed_hive_thread),
        to("a sealed root's helper outside projects", &s.sealed_root_helper),
    ];
    let verbs = [Verb::Upsert(None), Verb::Upsert(Some(mine.clone()))];
    let mut failures = Vec::new();
    read_alike(&mut s.w, &mut failures, "owner's assistant", &assistant, &verbs, &cases);
    if s.w.store.find::<Routine>(mine.as_str()).unwrap() != before {
        failures.push("his own routine was changed".into());
    }
    assert_none(failures);
}

/// A sealed or missing project as a routine's scope, beside a thread its
/// turns go to that the proposer sees, one kept from it, or one not there:
/// a sealed scope and a missing one read alike whatever the thread, and a
/// kept thread and a missing one read alike whatever the scope, so no
/// order of the checks tells anything apart.
#[test]
fn a_kept_scope_and_a_kept_thread_read_alike_in_any_order() {
    let mut s = world();
    let hive = s.hive.clone();
    let scopes = [("a sealed project", s.client_a.to_string()), ("a missing project", GHOST_PROJECT.to_string())];
    let inners = [("its own thread", s.hive.to_string()), ("a sealed thread", s.sealed.to_string()), ("a missing thread", GHOST_THREAD.to_string())];
    let mut failures = Vec::new();
    let mut n = 0;
    // (verb, inner) → scope → the answer, with both ids written out.
    for verb in ["routine.propose", "routine.create"] {
        let mut answers: Vec<Vec<String>> = Vec::new();
        for (inner_label, inner) in &inners {
            let mut row = Vec::new();
            for (scope_label, scope) in &scopes {
                n += 1;
                let before = trace(&s.w);
                let sent = s.w.send(
                    World::agent(&hive),
                    command(verb, json!({ "scope": { "kind": "project", "project": scope }, "name": format!("Order {n}"), "when": { "kind": "manual" }, "does": { "kind": "turn", "text": "Sum up", "to": { "kind": "thread", "thread": inner } } })),
                );
                if trace(&s.w) != before {
                    failures.push(format!("{verb} in {scope_label}, to {inner_label}: a routine was made, changed or asked for"));
                }
                match sent {
                    Err(Rejected::NotFound { row: found }) if (found.kind == RowKind::Project && found.id == *scope) || (found.kind == RowKind::Thread && found.id == *inner) => {
                        let refused = Rejected::NotFound { row: found };
                        row.push(format!("{refused} | {refused:?}").replace(scope.as_str(), "<project>").replace(inner.as_str(), "<thread>"));
                    }
                    other => {
                        failures.push(format!("{verb} in {scope_label}, to {inner_label}: not refused as no project or no thread naming the id given: {:?}", other.map(|a| a.output)));
                        row.push(String::new());
                    }
                }
            }
            if row[0] != row[1] {
                failures.push(format!("{verb}, to {inner_label}: a sealed scope reads apart from a missing one: `{}` vs `{}`", row[0], row[1]));
            }
            answers.push(row);
        }
        for (i, (scope_label, _)) in scopes.iter().enumerate() {
            if answers[1][i] != answers[2][i] {
                failures.push(format!("{verb} in {scope_label}: a sealed thread reads apart from a missing one: `{}` vs `{}`", answers[1][i], answers[2][i]));
            }
        }
    }
    assert_none(failures);
}

/// A node kept for a sealed compartment alone, named where a routine's
/// watcher, gate or script runs, reads as no node, word for word as a
/// missing one, to a thread outside the compartment.
#[test]
fn a_node_kept_for_a_sealed_compartment_reads_as_a_missing_one() {
    let mut s = world();
    let vault: NodeId = made(&s.w.ok(s.w.member(), Command::NodePair(NodePair { id: None, name: "Client vault".into(), public_key: format!("sha256:{}", "3c".repeat(32)) })));
    let vault_place = s.w.store.all::<Place>().unwrap().into_iter().find(|p| p.node.as_ref() == Some(&vault)).expect("its place").id;
    s.w.ok(s.w.member(), Command::ReachSet(ReachSet { inherit: false, target: ReachTarget::Place { place: vault_place }, reach: Some(only(&s.client_a)), force: true }));
    let at_node = |id: &str| json!({ "kind": "node", "node": id });
    let gate = case("gate.runs_on names a sealed compartment's node", &vault, GHOST_NODE, RowKind::Node, move |id| json!({ "gate": { "script": argv(), "runs_on": at_node(id) } })).hiding(&["Client vault"]);
    let watch = case("when.watch.runs_on names a sealed compartment's node", &vault, GHOST_NODE, RowKind::Node, move |id| json!({ "when": { "kind": "watch", "script": argv(), "runs_on": at_node(id) } })).hiding(&["Client vault"]);
    let script = case("does.script.runs_on names a sealed compartment's node", &vault, GHOST_NODE, RowKind::Node, move |id| json!({ "does": { "kind": "script", "script": argv(), "runs_on": at_node(id) } })).hiding(&["Client vault"]);
    let hive = s.hive.clone();
    let mut failures = Vec::new();
    read_alike(&mut s.w, &mut failures, "open hive", &hive, &[Verb::Propose(project_scope(&s.launch)), Verb::Create(project_scope(&s.launch))], &[gate, watch, script]);
    // A change keeps what the routine does (a turn): its gate.
    let gate = case("gate.runs_on names a sealed compartment's node", &vault, GHOST_NODE, RowKind::Node, move |id| json!({ "gate": { "script": argv(), "runs_on": at_node(id) } })).hiding(&["Client vault"]);
    read_alike(&mut s.w, &mut failures, "open hive", &hive, &[Verb::Update(s.launch_routine.clone())], &[gate]);
    assert_none(failures);
}
