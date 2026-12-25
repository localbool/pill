//! What an ask's setting and sign-in parts name holds it from a thread's
//! reads across a sealed wall, as the record's guard holds it
//! (`ask_sealed_for`, `Viewer::sees_ask`): `record.rows` (listed, and by
//! `id`), `entities.resolve` and the hover cards it gives (a thread's
//! `needs_you`, a project's `asks_open`).
//!
//! - A sign-in (`PartSpec::Connect`) naming a connection, or an account by
//!   name, kept for a project later sealed: the open project's ask is held
//!   from that project's own threads, as from every other open thread.
//! - A setting (`ChangeOf::Setting`) about a project later sealed (a Home
//!   thread asking to change its memory filters): held from the Home
//!   thread that raised it and from every other open thread.
//!
//! Before the wall, each is read where its own project, threads and items
//! are; after it, the member still reads them all, and an ask beside them
//! naming nothing sealed is read as before.
//!
//! - Inside a sealed compartment, the wall holds both ways: a sign-in
//!   naming an account kept for one sealed project is held from a sibling
//!   project's thread in the same compartment, one kept for the whole
//!   compartment is read by both, and one naming an account kept for
//!   everywhere is held from sealed work. The record's own sign-in for a
//!   refused key (`account::raise_connect_ask`) of a sealed project's
//!   account is held from open work; its sign-in for an open key is read
//!   there.
//!
//! - A sign-in whose account is gone (removed by the member, its sign-in
//!   withdrawn with it) fails closed: held from every thread, the sealed
//!   compartment's own included, never left the workspace's to read.
//!
//! `itm_01M9P80V6CRC8BRQ97N5JQDV2V` (`#9606` L1), with
//! `itm_01M9S6GGRPGM3FKV9TJT7E19RP` (`#11459` P2-1) and
//! `itm_01MA06NVP5MA52P4FPA9F8XRJT` (`#19782`).
//!
//! Run with `cargo test -p pill-hub --test walls sealed_ask_parts_reads::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
const HARNESS: &str = "a-harness";
const CONTEXT: &str = "A thread asks so its work can go on: this ask is a test fixture.";

struct Started {
    _scratch: Scratch,
    hub: Hub,
    member: Client,
    owner: MemberId,
}

async fn start(name: &str) -> Started {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    member.harness(HARNESS);
    Started { _scratch: scratch, hub, member, owner }
}

async fn apply(hub: &Hub, id: &str, actor: Actor, command: Command) -> Applied {
    hub.record.apply(Envelope::new(id, actor, command)).await.unwrap_or_else(|why| panic!("{id} was refused: {why:?}"))
}

fn named(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|why| panic!("`{name}`: {why}"))
}

fn as_thread(hub: &Hub, thread: &str) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), T0)
}

fn read(client: &mut Client, name: &str, args: Value) -> Value {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    assert_eq!(answer["ok"], true, "`{name}`: {answer}");
    answer["result"].clone()
}

fn ids(rows: &Value) -> Vec<String> {
    rows["rows"].as_array().unwrap_or_else(|| panic!("no rows: {rows}")).iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect()
}

/// An ask the member raises for `thread`, of `parts`: its id.
fn raised(member: &mut Client, thread: &str, title: &str, parts: Value) -> String {
    let done = member.done("ask.raise", json!({ "thread": thread, "title": title, "blocking": false, "context": CONTEXT, "parts": parts }));
    done["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {done}")).to_owned()
}

/// A sealed compartment `project` is moved into.
fn seal(member: &mut Client, project: &str, name: &str) {
    let sealed = member.created("compartment.create", json!({ "name": name, "sealed": true }));
    member.done("project.set_compartment", json!({ "project": project, "compartment": sealed }));
}

/// Where a caller reads an ask: in `record.rows`' list of every ask, by
/// its id there, and as a chip.
#[derive(Debug, PartialEq)]
struct Reads {
    listed: bool,
    by_id: bool,
    chip: bool,
}

impl Reads {
    const SEEN: Reads = Reads { listed: true, by_id: true, chip: true };
    const HELD: Reads = Reads { listed: false, by_id: false, chip: false };
}

fn reads(client: &mut Client, ask: &str) -> Reads {
    let listed = ids(&read(client, "record.rows", json!({ "collection": "asks", "state": "all", "limit": 500 }))).contains(&ask.to_owned());
    let one = client.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "asks", "id": ask, "state": "all" } }));
    let by_id = one["ok"] == true && ids(&one["result"]).contains(&ask.to_owned());
    let chip = read(client, "entities.resolve", json!({ "ids": [ask] }))["entities"].get(ask).is_some();
    Reads { listed, by_id, chip }
}

fn assert_reads(client: &mut Client, ask: &str, want: Reads, who: &str) {
    assert_eq!(reads(client, ask), want, "{who} reading the ask {ask}");
}

/// A thread's chip as `client` reads it: whether it says the thread needs
/// the member.
fn needs_you(client: &mut Client, thread: &str) -> bool {
    let resolved = read(client, "entities.resolve", json!({ "ids": [thread] }));
    let chip = resolved["entities"].get(thread).unwrap_or_else(|| panic!("the thread {thread} is seen: {resolved}"));
    chip["needs_you"] == true
}

/// A project's chip as `client` reads it: how many open asks it says wait.
fn asks_open(client: &mut Client, project: &str) -> u64 {
    let resolved = read(client, "entities.resolve", json!({ "ids": [project] }));
    let chip = resolved["entities"].get(project).unwrap_or_else(|| panic!("the project {project} is seen: {resolved}"));
    chip["counts"]["asks_open"].as_u64().unwrap_or_else(|| panic!("no count: {chip}"))
}

/// 1. A sign-in naming a connection or an account kept for a project the
/// member later seals: an open project's asks (one naming the connection,
/// one the account), raised for its worker, are held from the worker, from
/// another of the project's threads and from a Home thread once the wall
/// stands, chips and hover cards alike; a question beside them is not. The
/// member reads every one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_naming_a_sealed_connection_or_account_is_held_from_open_threads() {
    let Started { _scratch, hub, mut member, owner } = start("sealed-sign-in-parts").await;
    let me = Actor::Member { member: owner.clone() };
    let launch = member.created("project.create", json!({ "name": "Launch" }));
    let vault = member.created("project.create", json!({ "name": "Vault" }));
    let worker = member.created("thread.create", json!({ "project": launch, "title": "Print run" }));
    let audit = member.created("thread.create", json!({ "project": launch, "title": "Audit" }));
    let home = member.created("thread.create", json!({ "title": "Errands", "harness": HARNESS }));

    // A connection and a key account, each kept for the vault alone.
    let made = apply(
        &hub,
        "tool",
        me.clone(),
        named("connection.make", json!({ "name": "Vault tool", "runs_on": { "on": "kind", "kind": "any" }, "backend": { "type": "cli", "program": "a-tool" } })),
    )
    .await;
    let tool = serde_json::to_value(&made.output).unwrap()["row"]["id"].as_str().unwrap_or_else(|| panic!("no connection: {:?}", made.output)).to_owned();
    let account = "Vault key";
    let key = named("account.add", json!({ "name": account, "provider": "a provider", "kind": "key", "plan": "", "format": "messages", "address": "https://models.example", "credential": "the key of the vault" }));
    apply(&hub, "key", me.clone(), key).await;
    let vault_only = Reach { projects: ProjectReach::Only { projects: vec![ProjectId::parse(&vault).unwrap()] }, ..Reach::nowhere() };
    for (n, target) in [ReachTarget::Connection { connection: ConnectionId::parse(&tool).unwrap() }, ReachTarget::Account { account: account.into() }].into_iter().enumerate() {
        apply(&hub, &format!("reach{n}"), me.clone(), Command::ReachSet(ReachSet { target, reach: Some(vault_only.clone()), force: true, inherit: false })).await;
    }

    let by_connection = raised(&mut member, &worker, "Sign in to the vault tool", json!([{ "kind": "connect", "connection": tool, "required": true }]));
    let by_account = raised(&mut member, &worker, "Sign in to the vault key", json!([{ "kind": "connect", "account": account, "required": true }]));
    let question = raised(&mut member, &worker, "Which paper?", json!([{ "kind": "text", "question": "Which paper should it be?", "multiline": false, "required": true }]));
    for ask in [&by_connection, &by_account, &question] {
        let row = member.ask_row(ask);
        assert!(row["state"] == "open" && row["project"] == json!(launch), "the premise: an open ask of the launch's: {row}");
    }

    // Before the wall: open work reads all three.
    for (reader, who) in [(&worker, "the worker"), (&audit, "another launch thread"), (&home, "a Home thread")] {
        let mut client = as_thread(&hub, reader);
        for ask in [&by_connection, &by_account, &question] {
            assert_reads(&mut client, ask, Reads::SEEN, &format!("{who}, before the wall"));
        }
    }
    let mut auditing = as_thread(&hub, &audit);
    assert_eq!(asks_open(&mut auditing, &launch), 3, "the premise: the launch's card counts all three");

    seal(&mut member, &vault, "Vault");

    // After it: the sign-ins are the vault's; the question is the launch's.
    for (reader, who) in [(&worker, "the worker"), (&audit, "another launch thread"), (&home, "a Home thread")] {
        let mut client = as_thread(&hub, reader);
        assert_reads(&mut client, &by_connection, Reads::HELD, &format!("{who}: a sign-in to a sealed connection"));
        assert_reads(&mut client, &by_account, Reads::HELD, &format!("{who}: a sign-in to a sealed account"));
        assert_reads(&mut client, &question, Reads::SEEN, &format!("{who}: a question naming nothing sealed"));
    }
    let mut auditing = as_thread(&hub, &audit);
    assert_eq!(asks_open(&mut auditing, &launch), 1, "the launch's card counts only the question");
    assert!(needs_you(&mut auditing, &worker), "the worker's card still tells of the question");

    // The member reads every one.
    for ask in [&by_connection, &by_account, &question] {
        assert_reads(&mut member, ask, Reads::SEEN, "the member");
    }
    assert_eq!(asks_open(&mut member, &launch), 3, "the member: the launch's card");

    // With the question withdrawn, the worker's card tells of none.
    member.done("ask.withdraw", json!({ "ask": question, "note": "Not needed." }));
    let mut auditing = as_thread(&hub, &audit);
    assert!(!needs_you(&mut auditing, &worker), "the worker's card tells of a sign-in held from the audit");
    assert!(needs_you(&mut member, &worker), "the member: the worker's card");
    hub.stop().await;
}

/// 2. A setting about a project the member later seals: a Home thread asks
/// to change the vault's memory filters (`ChangeOf::Setting`, about the
/// vault). Once the vault is sealed the ask is held from the Home thread
/// that raised it and from another Home thread, chips and hover cards
/// alike; the member reads it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_setting_about_a_sealed_project_is_held_from_open_threads() {
    let Started { _scratch, hub, mut member, .. } = start("sealed-setting-parts").await;
    let vault = member.created("project.create", json!({ "name": "Vault" }));
    let home = member.created("thread.create", json!({ "title": "Setting up", "harness": HARNESS }));
    let other = member.created("thread.create", json!({ "title": "Errands", "harness": HARNESS }));

    let asked = apply(
        &hub,
        "filters",
        Actor::Thread { thread: ThreadId::parse(&home).unwrap() },
        Command::ProjectSetMemoryFilters(ProjectSetMemoryFilters { project: ProjectId::parse(&vault).unwrap(), default_excluded: Some(true), interests: None }),
    )
    .await;
    let Output::Raised { ask } = &asked.output else { panic!("the premise: a Home thread is asked of the member: {:?}", asked.output) };
    assert!(
        ask.parts.iter().any(|p| matches!(&p.spec, PartSpec::Change { of: Some(ChangeOf::Setting { .. }), .. })),
        "the premise: a setting's change: {ask:?}"
    );
    assert!(ask.project.is_none(), "the premise: an ask of no project, the Home thread's: {ask:?}");
    let ask = ask.id.to_string();

    for (reader, who) in [(&home, "the Home thread that asked"), (&other, "another Home thread")] {
        let mut client = as_thread(&hub, reader);
        assert_reads(&mut client, &ask, Reads::SEEN, &format!("{who}, before the wall"));
    }
    let mut errands = as_thread(&hub, &other);
    assert!(needs_you(&mut errands, &home), "the premise: the Home thread's card tells of its ask");

    seal(&mut member, &vault, "Vault");

    for (reader, who) in [(&home, "the Home thread that asked"), (&other, "another Home thread")] {
        let mut client = as_thread(&hub, reader);
        assert_reads(&mut client, &ask, Reads::HELD, &format!("{who}: a setting about a sealed project"));
    }
    let mut errands = as_thread(&hub, &other);
    assert!(!needs_you(&mut errands, &home), "the Home thread's card tells of an ask about a sealed project");
    assert_reads(&mut member, &ask, Reads::SEEN, "the member");
    assert!(needs_you(&mut member, &home), "the member: the Home thread's card");
    hub.stop().await;
}

/// A key account named `name`, kept by `reach`.
async fn key_kept(hub: &Hub, me: &Actor, name: &str, reach: Reach) {
    let key = named("account.add", json!({ "name": name, "provider": "a provider", "kind": "key", "plan": "", "format": "messages", "address": "https://models.example", "credential": format!("the key of {name}") }));
    apply(hub, &format!("add {name}"), me.clone(), key).await;
    apply(hub, &format!("reach {name}"), me.clone(), Command::ReachSet(ReachSet { target: ReachTarget::Account { account: name.into() }, reach: Some(reach), force: true, inherit: false })).await;
}

/// The open sign-in the record raised for `account`, once the hub learns
/// its key was refused (`account::raise_connect_ask`): its id.
async fn records_sign_in(hub: &Hub, account: &str) -> String {
    apply(hub, &format!("learned {account}"), Actor::Hub, Command::HubAccountLearned(AccountLearned { account: account.into(), learned: Learned::SignIn { cause: "token expired".into() } })).await;
    let name = account.to_owned();
    hub.record
        .read(move |store| {
            Ok(store
                .all::<Ask>()?
                .into_iter()
                .find(|ask| ask.state == AskState::Open && ask.parts.iter().any(|p| matches!(&p.spec, PartSpec::Connect { account: Some(a), .. } if *a == name)))
                .map(|ask| ask.id.to_string()))
        })
        .await
        .unwrap()
        .unwrap_or_else(|| panic!("the record raised no sign-in for {account}"))
}

/// 3. Inside a sealed compartment the wall holds both ways, and the
/// record's own sign-ins are weighed as any. In a sealed compartment with
/// two projects (Client A and Client B), sign-ins the member raised for
/// Client A's thread:
/// - naming an account kept for Client A alone: read by that thread, held
///   from Client B's (its sibling in the compartment);
/// - naming one kept for the whole compartment: read by both;
/// - naming one kept for everywhere: held from both (sealed work is never
///   told of a resource whose reach does not cover it).
///
/// The record's sign-in for Client A's refused key (raised by no thread,
/// in no project) is held from an open project's worker and a Home thread;
/// its sign-in for the open key is read by both. The member reads every
/// one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sign_ins_are_held_across_a_compartment_and_from_open_work_by_their_accounts() {
    let Started { _scratch, hub, mut member, owner } = start("sealed-sign-in-accounts").await;
    let me = Actor::Member { member: owner.clone() };
    let launch = member.created("project.create", json!({ "name": "Launch" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let client_b = member.created("project.create", json!({ "name": "Client B" }));
    let clients = member.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    for project in [&client_a, &client_b] {
        member.done("project.set_compartment", json!({ "project": project, "compartment": clients }));
    }
    let clause = member.created("thread.create", json!({ "project": client_a, "title": "Clause review" }));
    let sibling = member.created("thread.create", json!({ "project": client_b, "title": "Client B notes" }));
    let worker = member.created("thread.create", json!({ "project": launch, "title": "Print run" }));
    let home = member.created("thread.create", json!({ "title": "Errands", "harness": HARNESS }));

    let only_a = Reach { projects: ProjectReach::Only { projects: vec![ProjectId::parse(&client_a).unwrap()] }, ..Reach::nowhere() };
    let compartment = Reach { projects: ProjectReach::Compartments { compartments: vec![CompartmentId::parse(&clients).unwrap()] }, ..Reach::nowhere() };
    key_kept(&hub, &me, "Client A key", only_a.clone()).await;
    key_kept(&hub, &me, "Clients key", compartment).await;
    key_kept(&hub, &me, "Shared key", Reach::everywhere()).await;
    // Keys no ask names yet: the record raises its own sign-in for a key
    // only while none is open for it.
    key_kept(&hub, &me, "Client A spare key", only_a).await;
    key_kept(&hub, &me, "Spare key", Reach::everywhere()).await;

    let sign_in = |member: &mut Client, account: &str| raised(member, &clause, &format!("Sign in to {account}"), json!([{ "kind": "connect", "account": account, "required": true }]));
    let a_alone = sign_in(&mut member, "Client A key");
    let whole = sign_in(&mut member, "Clients key");
    let everywhere = sign_in(&mut member, "Shared key");
    for ask in [&a_alone, &whole, &everywhere] {
        assert_eq!(member.ask_row(ask)["project"], json!(client_a), "the premise: Client A's ask");
    }
    let mut reviewing = as_thread(&hub, &clause);
    assert_reads(&mut reviewing, &a_alone, Reads::SEEN, "Client A's thread: its project's own key");
    assert_reads(&mut reviewing, &whole, Reads::SEEN, "Client A's thread: its compartment's key");
    assert_reads(&mut reviewing, &everywhere, Reads::HELD, "Client A's thread: a key kept for everywhere");
    let mut noting = as_thread(&hub, &sibling);
    assert_reads(&mut noting, &a_alone, Reads::HELD, "Client B's thread: its sibling project's key alone");
    assert_reads(&mut noting, &whole, Reads::SEEN, "Client B's thread: its compartment's key");
    assert_reads(&mut noting, &everywhere, Reads::HELD, "Client B's thread: a key kept for everywhere");

    // The record's own sign-ins, for a refused key of each side.
    let sealed_key = records_sign_in(&hub, "Client A spare key").await;
    let open_key = records_sign_in(&hub, "Spare key").await;
    for ask in [&sealed_key, &open_key] {
        let row = member.ask_row(ask);
        assert!(row["thread"].is_null() && row["project"].is_null(), "the premise: the workspace's ask: {row}");
    }
    for (reader, who) in [(&worker, "an open project's worker"), (&home, "a Home thread")] {
        let mut client = as_thread(&hub, reader);
        assert_reads(&mut client, &sealed_key, Reads::HELD, &format!("{who}: the record's sign-in for a sealed project's key"));
        assert_reads(&mut client, &open_key, Reads::SEEN, &format!("{who}: the record's sign-in for the open key"));
    }

    for ask in [&a_alone, &whole, &everywhere, &sealed_key, &open_key] {
        assert_reads(&mut member, ask, Reads::SEEN, "the member");
    }
    hub.stop().await;
}

/// 4. A sign-in whose account is gone fails closed (the read-side twin of
/// `routine::ask_in_reach`'s gone sign-in, `#19782`): the record's sign-in
/// for a sealed compartment's key and for an open key, each key then
/// removed by the member (`account::remove_row` removes the row, then
/// withdraws its sign-in). Before, the open key's sign-in is read by open
/// work and the sealed key's is held from it; after, a gone key no longer
/// says whose it was, so both are held from every thread (an open
/// project's worker, a Home thread, the sealed compartment's own thread),
/// never left the workspace's to read. The member reads both still. The
/// worker's and the Home thread's `Reads::HELD` rows pin the regression:
/// the sealed compartment's thread is held from an ask in no project
/// raised by no thread by sealed work's own sight, gone key or not.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_in_whose_account_is_removed_is_held_from_every_thread() {
    let Started { _scratch, hub, mut member, owner } = start("sealed-sign-in-gone-account").await;
    let me = Actor::Member { member: owner.clone() };
    let launch = member.created("project.create", json!({ "name": "Launch" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let clients = member.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": clients }));
    let clause = member.created("thread.create", json!({ "project": client_a, "title": "Clause review" }));
    let worker = member.created("thread.create", json!({ "project": launch, "title": "Print run" }));
    let home = member.created("thread.create", json!({ "title": "Errands", "harness": HARNESS }));
    let compartment = Reach { projects: ProjectReach::Compartments { compartments: vec![CompartmentId::parse(&clients).unwrap()] }, ..Reach::nowhere() };
    key_kept(&hub, &me, "Clients key", compartment).await;
    key_kept(&hub, &me, "Spare key", Reach::everywhere()).await;

    let sealed_key = records_sign_in(&hub, "Clients key").await;
    let open_key = records_sign_in(&hub, "Spare key").await;
    for (reader, who) in [(&worker, "an open project's worker"), (&home, "a Home thread")] {
        let mut client = as_thread(&hub, reader);
        assert_reads(&mut client, &sealed_key, Reads::HELD, &format!("before: {who}: the sealed key's sign-in"));
        assert_reads(&mut client, &open_key, Reads::SEEN, &format!("before: {who}: the open key's sign-in"));
    }

    for account in ["Clients key", "Spare key"] {
        apply(&hub, &format!("remove {account}"), me.clone(), Command::AccountRemove(OnAccount { account: account.into() })).await;
    }
    for ask in [&sealed_key, &open_key] {
        let row = member.ask_row(ask);
        assert_eq!(row["state"], json!("withdrawn"), "the premise: withdrawn with its key: {row}");
        assert!(row["thread"].is_null() && row["project"].is_null(), "the premise: the workspace's ask: {row}");
    }
    for (reader, who) in [(&worker, "an open project's worker"), (&home, "a Home thread"), (&clause, "the sealed compartment's thread")] {
        let mut client = as_thread(&hub, reader);
        assert_reads(&mut client, &sealed_key, Reads::HELD, &format!("after: {who}: the removed sealed key's sign-in"));
        assert_reads(&mut client, &open_key, Reads::HELD, &format!("after: {who}: the removed open key's sign-in"));
    }
    for ask in [&sealed_key, &open_key] {
        assert_reads(&mut member, ask, Reads::SEEN, "the member");
    }
    hub.stop().await;
}
