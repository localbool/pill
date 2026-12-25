//! The ask the hub raises about a sealed project's routine held too long
//! (`hub.run_held` → `wait::held_too_long`) is read only inside that
//! project's compartment: `record.rows` (listed and by `id`) and
//! `entities.resolve` hold it from open project threads, threads outside
//! projects and another vault's threads, word for word as no ask; the
//! sealed project's own thread and the member read it.
//!
//! Before, it was raised in no project, on no thread and no item: the
//! workspace's, read by every open thread with the sealed routine's name
//! and the sealed item's title in it.
//!
//! `itm_01M9ZYHYB6PA97FFQYCR53SR1C` (`waves/active #18647` Minor).
//!
//! Run with `cargo test -p pill-hub --test walls sealed_held_routine_ask_reads::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
const HARNESS: &str = "a-harness";
const MINUTE: i64 = 60_000;
const ROUTINE: &str = "Client A merger sweep";
const ITEM: &str = "Settle the Client A merger escrow";

fn read(client: &mut Client, name: &str, args: Value) -> Value {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    assert_eq!(answer["ok"], true, "`{name}`: {answer}");
    answer["result"].clone()
}

fn ids(rows: &Value) -> Vec<String> {
    rows["rows"].as_array().unwrap_or_else(|| panic!("no rows: {rows}")).iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect()
}

/// Where a caller reads an ask: in `record.rows`' list of every ask, by
/// its id there, and as a chip; and whether any ask it lists names the
/// sealed routine or item.
#[derive(Debug, PartialEq)]
struct Reads {
    listed: bool,
    by_id: bool,
    chip: bool,
    named: bool,
}

const SEEN: Reads = Reads { listed: true, by_id: true, chip: true, named: true };
const HELD: Reads = Reads { listed: false, by_id: false, chip: false, named: false };

fn reads(client: &mut Client, ask: &str) -> Reads {
    let all = read(client, "record.rows", json!({ "collection": "asks", "state": "all", "limit": 500 }));
    let listed = ids(&all).contains(&ask.to_owned());
    let named = all.to_string().contains(ROUTINE) || all.to_string().contains(ITEM);
    let one = client.ask(json!({ "do": "read", "name": "record.rows", "args": { "collection": "asks", "id": ask, "state": "all" } }));
    let by_id = one["ok"] == true && ids(&one["result"]).contains(&ask.to_owned());
    let chip = read(client, "entities.resolve", json!({ "ids": [ask] }))["entities"].get(ask).is_some();
    Reads { listed, by_id, chip, named }
}

async fn apply(hub: &Hub, id: &str, actor: Actor, command: Command) {
    hub.record.apply(Envelope::new(id, actor, command)).await.unwrap_or_else(|why| panic!("{id} was refused: {why:?}"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sealed_routines_held_ask_is_read_only_inside_its_compartment() {
    let scratch = Scratch::new("sealed-held-routine-ask");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    member.harness(HARNESS);

    let launch = member.created("project.create", json!({ "name": "Spring launch" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let client_b = member.created("project.create", json!({ "name": "Client B" }));
    for (project, name) in [(&client_a, "Vault A"), (&client_b, "Vault B")] {
        let vault = member.created("compartment.create", json!({ "name": name, "sealed": true }));
        member.done("project.set_compartment", json!({ "project": project, "compartment": vault }));
    }
    let me = Actor::Member { member: owner.clone() };
    let sealed = ProjectId::parse(&client_a).unwrap();
    apply(&hub, "silence", me.clone(), Command::ProjectSetStuckIfSilent(ProjectSetStuckIfSilent { project: sealed.clone(), minutes: Some(30) })).await;
    let print = member.created("thread.create", json!({ "project": launch, "title": "Print run" }));
    let home = member.created("thread.create", json!({ "title": "Home plans", "harness": HARNESS }));
    let clause = member.created("thread.create", json!({ "project": client_a, "title": "Clause review" }));
    let audit = member.created("thread.create", json!({ "project": client_b, "title": "Client B's audit" }));
    let merger = member.created("outcome.create", json!({ "project": client_a, "title": "The merger" }));
    let escrow = member.done("item.file", json!({ "outcome": merger, "title": ITEM }))["output"]["item"].as_str().unwrap().to_owned();

    // Client A's routine, run by hand, waits on its own sealed item.
    let create = RoutineCreate {
        id: None,
        scope: Scope::Project { project: sealed },
        name: ROUTINE.into(),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Manual,
        does: RoutineDoes::turn("Sweep."),
        settings: RoutineSettings::default(),
        gate: None,
    };
    apply(&hub, "routine", me.clone(), Command::RoutineCreate(create)).await;
    let routine = hub.record.read(|store| Ok(store.all::<Routine>()?.into_iter().find(|r| r.name == ROUTINE).expect("the routine").id)).await.unwrap();
    let item = ItemId::parse(&escrow).unwrap();
    apply(&hub, "wait", me, Command::WaitAdd(WaitAdd { retention_sources: Default::default(), waiter: Waiter::Routine { routine: routine.clone() }, on: WaitOn::Item { item }, why: "it settles it".into(), stuck_after: None })).await;

    // Held, then held past Client A's thirty minutes: the hub's ask.
    apply(&hub, "held-1", Actor::Hub, Command::HubRunHeld(RunHeldBack { routine: routine.clone() })).await;
    clock.advance(31 * MINUTE);
    apply(&hub, "held-2", Actor::Hub, Command::HubRunHeld(RunHeldBack { routine: routine.clone() })).await;
    let ask = hub
        .record
        .read(move |store| Ok(store.find::<Routine>(routine.as_str())?.unwrap().held.and_then(|h| h.ask).expect("the hub asks about a routine held too long").to_string()))
        .await
        .unwrap();
    let row = member.ask_row(&ask);
    assert_eq!((row["project"].clone(), row["thread"].clone(), row["item"].clone()), (json!(client_a), Value::Null, Value::Null), "placed in the routine's project: {row}");
    assert!(row.to_string().contains(ITEM), "the premise: it names the sealed item to its own compartment: {row}");

    for (reader, who) in [(&print, "an open project's thread"), (&home, "a thread outside projects"), (&audit, "Vault B's thread")] {
        let mut client = connect_thread(&hub, &ThreadId::parse(reader).unwrap(), T0);
        assert_eq!(reads(&mut client, &ask), HELD, "{who} read the sealed routine's held ask");
    }
    let mut own = connect_thread(&hub, &ThreadId::parse(&clause).unwrap(), T0);
    assert_eq!(reads(&mut own, &ask), SEEN, "Client A's own thread is held from its routine's ask");
    assert_eq!(reads(&mut member, &ask), SEEN, "the member is held from the ask");
    hub.stop().await;
}
