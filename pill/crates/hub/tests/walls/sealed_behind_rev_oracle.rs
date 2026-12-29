//! What waits behind an item (`Item.behind`, and an ask's `behind`, copied
//! from its item's) is recounted by the record as waits come and go; the
//! row is written again, at a new revision, each time. A thread is told an
//! item's or an ask's revision as of its own last write: the record
//! recounting what waits behind it never moves it. So work behind a sealed
//! compartment's wall, or in one of the assistant's conversations held from
//! the thread, coming to wait on an open item and going again tells the
//! open thread nothing through `record.rows`: not the row's `rev`, not its
//! place in the newest-first list (brief or full), so not the `rev:` cursor
//! read on from it.
//!
//! - a sealed waiter arriving and leaving, a hold across the wall that the
//!   open item releases, and an item the owner's assistant owes waiting on
//!   it, each leave the open thread's reads of the item and of an open ask
//!   on it exactly as they were;
//! - the member reads the record's count and the record's revision;
//! - a real write to the item (its scope) moves its revision for the open
//!   thread, and a hidden waiter after it freezes it there;
//! - a waiter the open thread sees moves the count it is told, never the
//!   revision; one hidden alongside moves neither;
//! - a real write to the ask (withdrawn) moves its revision;
//! - the record's own bookkeeping of this (`own_rev`) is never read out,
//!   nor may it be asked for by `fields`.
//!
//! `itm_01M9SKGAS3TG08VQC3SA0JAWSF` (`#11762` Note 3).
//!
//! Run with `cargo test -p pill-hub --test walls sealed_behind_rev_oracle::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const SENDBLUE: &str = "dev.pill.sendblue";

fn read(client: &mut Client, name: &str, args: Value) -> Value {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    assert_eq!(answer["ok"], true, "`{name}`: {answer}");
    answer["result"].clone()
}

fn filed(member: &mut Client, args: Value) -> String {
    let done = member.done("item.file", args);
    done["output"]["item"].as_str().unwrap_or_else(|| panic!("no item: {done}")).to_owned()
}

fn waits(member: &mut Client, waiter: &str, on: &str) {
    member.done("wait.add", json!({ "waiter": { "kind": "item", "item": waiter }, "on": { "kind": "item", "item": on } }));
}

fn unwaits(member: &mut Client, waiter: &str, on: &str) {
    member.done("wait.remove", json!({ "waiter": { "kind": "item", "item": waiter }, "on": { "kind": "item", "item": on } }));
}

fn raise_on(member: &mut Client, thread: &str, item: &str) -> String {
    let done = member.done(
        "ask.raise",
        json!({
            "thread": thread,
            "item": item,
            "title": "Which paper?",
            "blocking": false,
            "parts": [{ "id": "p1", "kind": "text", "question": "Which paper should it be?", "multiline": false, "required": true }]
        }),
    );
    done["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {done}")).to_owned()
}

fn list_args(collection: &str, view: &str) -> Value {
    let mut args = json!({ "collection": collection, "view": view, "limit": 1000 });
    if collection == "asks" {
        args["state"] = json!("all");
    }
    args
}

/// Every row of `collection` as `reader` lists it, page by page, in order.
fn listed(reader: &mut Client, collection: &str, view: &str) -> Vec<Value> {
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..100 {
        let mut args = list_args(collection, view);
        if let Some(cursor) = &cursor {
            args["cursor"] = json!(cursor);
        }
        let rows = read(reader, "record.rows", args);
        out.extend(rows["rows"].as_array().unwrap().iter().cloned());
        match rows["next_cursor"].as_str() {
            Some(next) => cursor = Some(next.to_owned()),
            None => return out,
        }
    }
    panic!("{collection} is listed within 100 pages")
}

/// `collection` as `reader` pages through it one row at a time, newest
/// first: each page's rows and the `next_cursor` the hub gave with it, as
/// the hub writes them.
fn pages(reader: &mut Client, collection: &str) -> Vec<(Vec<String>, Option<String>)> {
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..200 {
        let mut args = list_args(collection, "full");
        args["limit"] = json!(1);
        if let Some(cursor) = &cursor {
            args["cursor"] = json!(cursor);
        }
        let rows = read(reader, "record.rows", args);
        let ids = rows["rows"].as_array().unwrap().iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect();
        let next = rows["next_cursor"].as_str().map(str::to_owned);
        out.push((ids, next.clone()));
        match next {
            Some(next) => cursor = Some(next),
            None => return out,
        }
    }
    panic!("{collection} is paged within 200 pages")
}

/// The rows of `collection` read on from `cursor` (one the hub gave), in
/// order.
fn read_on(reader: &mut Client, collection: &str, cursor: &str) -> Vec<String> {
    let mut args = list_args(collection, "full");
    args["cursor"] = json!(cursor);
    let rows = read(reader, "record.rows", args);
    rows["rows"].as_array().unwrap().iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect()
}

/// The one row of `collection` with this id, as `reader` reads it by its id.
fn by_id(reader: &mut Client, collection: &str, id: &str) -> Value {
    let mut args = json!({ "collection": collection, "id": id, "view": "full" });
    if collection == "asks" {
        args["state"] = json!("all");
    }
    let rows = read(reader, "record.rows", args);
    let found: Vec<&Value> = rows["rows"].as_array().unwrap().iter().filter(|row| row["id"] == id).collect();
    assert_eq!(found.len(), 1, "{collection} {id} is read once by its id: {rows}");
    found[0].clone()
}

/// Where `ids` stand in the list, as the order they come in.
fn order(rows: &[Value], ids: &[&str]) -> Vec<String> {
    rows.iter().filter_map(|row| row["id"].as_str()).filter(|id| ids.contains(id)).map(str::to_owned).collect()
}

fn rev_of(row: &Value) -> u64 {
    row["rev"].as_u64().unwrap_or_else(|| panic!("a row has its revision: {row}"))
}

fn behind_of(row: &Value) -> u64 {
    row["behind"].as_u64().unwrap_or(0)
}

/// No row read out carries the record's own bookkeeping.
fn no_own_rev(rows: &[Value], who: &str) {
    for row in rows {
        assert!(row.get("own_rev").is_none(), "{who} is told `own_rev`: {row}");
    }
}

/// What a reader is told of the item, the ask on it, and their places.
#[derive(Debug, PartialEq, Eq, Clone)]
struct Told {
    item_rev: u64,
    item_behind: u64,
    ask_rev: u64,
    ask_behind: u64,
    items_full: Vec<String>,
    items_brief: Vec<String>,
    asks_full: Vec<String>,
    asks_brief: Vec<String>,
    /// The `rev:` cursor read on from the item, and from the ask.
    item_cursor: String,
    ask_cursor: String,
    /// A thread's lists paged a row at a time: every page and the
    /// `next_cursor` the hub gave with it, byte for byte.
    item_pages: Vec<(Vec<String>, Option<String>)>,
    ask_pages: Vec<(Vec<String>, Option<String>)>,
}

struct Watched {
    item: String,
    sibling: String,
    ask: String,
    sibling_ask: String,
}

fn told(reader: &mut Client, who: &str, w: &Watched) -> Told {
    let items_full = listed(reader, "items", "full");
    let asks_full = listed(reader, "asks", "full");
    no_own_rev(&items_full, who);
    no_own_rev(&asks_full, who);
    let items_brief = listed(reader, "items", "brief");
    let asks_brief = listed(reader, "asks", "brief");
    no_own_rev(&items_brief, who);
    no_own_rev(&asks_brief, who);
    let item = by_id(reader, "items", &w.item);
    let ask = by_id(reader, "asks", &w.ask);
    no_own_rev(&[item.clone(), ask.clone()], who);
    let listed_item = items_full.iter().find(|row| row["id"] == json!(w.item)).unwrap_or_else(|| panic!("{who} lists the item")).clone();
    let listed_ask = asks_full.iter().find(|row| row["id"] == json!(w.ask)).unwrap_or_else(|| panic!("{who} lists the ask")).clone();
    assert_eq!(rev_of(&item), rev_of(&listed_item), "{who} reads the item alike listed and by its id");
    assert_eq!(rev_of(&ask), rev_of(&listed_ask), "{who} reads the ask alike listed and by its id");
    // A thread's list is read on by the keyset cursors the hub gives (the
    // member's by offset): paged a row at a time, the thread's only.
    let (item_pages, ask_pages) = if who.contains("thread") { (pages(reader, "items"), pages(reader, "asks")) } else { (Vec::new(), Vec::new()) };
    Told {
        item_pages,
        ask_pages,
        item_rev: rev_of(&item),
        item_behind: behind_of(&item),
        ask_rev: rev_of(&ask),
        ask_behind: behind_of(&ask),
        items_full: order(&items_full, &[&w.item, &w.sibling]),
        items_brief: order(&items_brief, &[&w.item, &w.sibling]),
        asks_full: order(&asks_full, &[&w.ask, &w.sibling_ask]),
        asks_brief: order(&asks_brief, &[&w.ask, &w.sibling_ask]),
        item_cursor: format!("rev:{}:{}", rev_of(&item), w.item),
        ask_cursor: format!("rev:{}:{}", rev_of(&ask), w.ask),
    }
}

/// `fields: ["own_rev"]` is refused: it is no key of an item or an ask.
fn own_rev_not_a_field(reader: &mut Client, who: &str) {
    for collection in ["items", "asks"] {
        let mut args = list_args(collection, "full");
        args["fields"] = json!(["own_rev"]);
        let answer = reader.ask(json!({ "do": "read", "name": "record.rows", "args": args }));
        assert_ne!(answer["ok"], true, "{who} may ask {collection} for `own_rev`: {answer}");
    }
}

async fn owners_assistant(hub: &Hub, owner: &MemberId) -> ThreadId {
    let plugin = PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: "sha256:1".into(),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions::default(),
        offers: PluginOffers { audience: Audience::Groups, addresses: vec!["phone".into()], voices: false, ..Default::default() },
    };
    hub.record.apply(Envelope::new("plugin", Actor::Hub, Command::HubPluginBuiltIn(plugin))).await.expect("the plugin");
    let me = Actor::Member { member: owner.clone() };
    let line = ChannelAdd {
        name: "imessage".into(),
        plugin: Some(SENDBLUE.into()),
        assistant: true,
        member_address: Some(ChannelAddress { kind: "phone".into(), address: "+15550100".into() }),
        ..ChannelAdd::default()
    };
    hub.record.apply(Envelope::new("line", me, Command::ChannelAdd(line))).await.expect("the line");
    hub.record.read(|store| Ok(store.find::<Workspace>(WORKSPACE_KEY)?.unwrap().assistant_thread.expect("the owner's assistant thread"))).await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn hidden_waiters_never_move_what_an_open_thread_reads() {
    let scratch = Scratch::new("sealed-behind-rev");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));

    let launch = member.created("project.create", json!({ "name": "Spring launch" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let open_thread = member.created("thread.create", json!({ "project": launch, "title": "Print run" }));
    let assistant = owners_assistant(&hub, &owner).await;

    let open = |member: &mut Client, title: &str| filed(member, json!({ "project": launch, "title": title }));
    let vault = |member: &mut Client, title: &str| filed(member, json!({ "project": client_a, "title": title }));

    // The open item and an ask on it; a sibling item and ask, each written
    // after, so newer in every list.
    let item = open(&mut member, "Order the paper stock");
    let ask = raise_on(&mut member, &open_thread, &item);
    let sibling = open(&mut member, "Book the printing press");
    let sibling_ask = raise_on(&mut member, &open_thread, &sibling);
    let watched = Watched { item: item.clone(), sibling: sibling.clone(), ask: ask.clone(), sibling_ask: sibling_ask.clone() };

    let mut reader = connect_thread(&hub, &ThreadId::parse(&open_thread).unwrap(), t0);
    own_rev_not_a_field(&mut reader, "the open thread");
    own_rev_not_a_field(&mut member, "the member");
    let base = told(&mut reader, "the open thread", &watched);
    assert_eq!((base.item_behind, base.ask_behind), (0, 0), "nothing waits yet");
    assert_eq!(base.items_full, vec![sibling.clone(), item.clone()], "the newer sibling is listed first");
    assert_eq!(base.asks_full, vec![sibling_ask.clone(), ask.clone()], "the newer sibling ask is listed first");
    let member_base = told(&mut member, "the member", &watched);
    // A cursor the hub gave the open thread before anything waits: read on
    // from it later, the same rows come.
    let first_item_cursor = base.item_pages[0].1.clone().expect("more than one item, so a cursor");
    let first_ask_cursor = base.ask_pages[0].1.clone().expect("more than one ask, so a cursor");
    let items_on = read_on(&mut reader, "items", &first_item_cursor);
    let asks_on = read_on(&mut reader, "asks", &first_ask_cursor);

    // 1. A sealed item comes to wait on the open one, and goes.
    let hidden = vault(&mut member, "Audit the client ledger");
    waits(&mut member, &hidden, &item);
    assert_eq!(told(&mut reader, "the open thread", &watched), base, "a sealed waiter arriving");
    let member_now = told(&mut member, "the member", &watched);
    assert_eq!((member_now.item_behind, member_now.ask_behind), (1, 1), "the member reads the record's count");
    assert!(member_now.item_rev > member_base.item_rev, "the member reads the record's revision of the item");
    assert!(member_now.ask_rev > member_base.ask_rev, "the member reads the record's revision of the ask");
    assert_eq!(read_on(&mut reader, "items", &first_item_cursor), items_on, "a cursor given before the sealed waiter came reads on alike");
    assert_eq!(read_on(&mut reader, "asks", &first_ask_cursor), asks_on, "a cursor given before the sealed waiter came reads on alike");
    // Now the stored rows carry the record's own bookkeeping: still no key
    // either may ask for.
    own_rev_not_a_field(&mut reader, "the open thread");
    own_rev_not_a_field(&mut member, "the member");
    unwaits(&mut member, &hidden, &item);
    assert_eq!(told(&mut reader, "the open thread", &watched), base, "a sealed waiter leaving");
    assert_eq!(read_on(&mut reader, "items", &first_item_cursor), items_on, "and the old cursor reads on alike once it left");
    assert_eq!(read_on(&mut reader, "asks", &first_ask_cursor), asks_on, "and the old cursor reads on alike once it left");
    assert_eq!(told(&mut member, "the member", &watched).item_behind, 0, "the member reads it gone");

    // 2. A hold across the wall the open item releases, parking a sealed
    // item, set and released.
    let parked = vault(&mut member, "Sign the retainer letter");
    let held = member.created("hold.set", json!({ "reason": "Waiting on the printer", "releases": { "kind": "item", "item": item }, "items": [parked] }));
    assert_eq!(told(&mut reader, "the open thread", &watched), base, "a hold across the wall set");
    assert_eq!(told(&mut member, "the member", &watched).item_behind, 1, "the member counts what the hold parks");
    member.done("hold.release", json!({ "hold": held }));
    assert_eq!(told(&mut reader, "the open thread", &watched), base, "a hold across the wall released");

    // 3. An item the owner's assistant owes waits on it, and closes.
    let errand = filed(&mut member, json!({ "thread": assistant, "title": "Book the private dinner" }));
    waits(&mut member, &errand, &item);
    assert_eq!(told(&mut reader, "the open thread", &watched), base, "the assistant's waiter arriving");
    assert_eq!(told(&mut member, "the member", &watched).item_behind, 1, "the member counts the assistant's waiter");
    member.done("item.close", json!({ "item": errand, "proof": { "kind": "manual", "note": "Booked." } }));
    assert_eq!(told(&mut reader, "the open thread", &watched), base, "the assistant's waiter leaving");

    // 4. A real write to the item moves it for the open thread, to the
    // member's revision; a hidden waiter after it freezes it there.
    member.done("item.set_scope", json!({ "item": item, "lanes": ["print"] }));
    let written = told(&mut reader, "the open thread", &watched);
    let member_written = told(&mut member, "the member", &watched);
    assert!(written.item_rev > base.item_rev, "the item's own write moves its revision");
    assert_eq!(written.item_rev, member_written.item_rev, "to the revision the record wrote it at");
    assert_eq!(written.items_full, vec![item.clone(), sibling.clone()], "and to the top of the list");
    assert_eq!(written.ask_rev, base.ask_rev, "the ask was not written");
    let late = vault(&mut member, "Review the indemnity clause");
    waits(&mut member, &late, &item);
    assert_eq!(told(&mut reader, "the open thread", &watched), written, "a sealed waiter after the write");

    // 5. A waiter the open thread sees moves the count it is told, not the
    // revision; a hidden one alongside moves neither.
    let seen = open(&mut member, "Proof the poster colours");
    let before_seen = told(&mut reader, "the open thread", &watched);
    waits(&mut member, &seen, &item);
    let with_seen = told(&mut reader, "the open thread", &watched);
    assert_eq!((with_seen.item_behind, with_seen.ask_behind), (1, 1), "the open thread counts the waiter it sees");
    assert_eq!(with_seen.item_rev, before_seen.item_rev, "a count moving is no write of the item's own");
    assert_eq!(with_seen.ask_rev, before_seen.ask_rev, "nor of the ask's");
    assert_eq!(with_seen.items_full, before_seen.items_full, "the list keeps its order");
    let another = vault(&mut member, "Countersign the client deed");
    waits(&mut member, &another, &item);
    assert_eq!(told(&mut reader, "the open thread", &watched), with_seen, "a hidden waiter beside a seen one arriving");
    unwaits(&mut member, &another, &item);
    assert_eq!(told(&mut reader, "the open thread", &watched), with_seen, "a hidden waiter beside a seen one leaving");

    // 6. A real write to the ask moves it.
    member.done("ask.withdraw", json!({ "ask": ask, "note": "Asked again." }));
    let withdrawn = told(&mut reader, "the open thread", &watched);
    let member_withdrawn = told(&mut member, "the member", &watched);
    assert!(withdrawn.ask_rev > with_seen.ask_rev, "the ask's own write moves its revision");
    assert_eq!(withdrawn.ask_rev, member_withdrawn.ask_rev, "to the revision the record wrote it at");
    assert_eq!(withdrawn.item_rev, with_seen.item_rev, "the item was not written");
}

/// A ring of waits across the wall the open thread closed itself (it could
/// not see it): its reads walk the ring and end, and count only what it
/// sees, in `record.rows` (`Seer::behind_of`) as in its project's check-in
/// state (`BehindSight`). The member reads the record's counts. Closing an
/// item of the ring resolves the next one's wait (a write of that item's
/// own) and recounts it in the same change: the thread is told that
/// change's revision, the one the member reads.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_ring_across_the_wall_reads_with_seen_counts_and_its_own_revisions() {
    let scratch = Scratch::new("sealed-behind-rev-ring");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let t0 = 1_900_000_000_000;
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));

    let launch = member.created("project.create", json!({ "name": "Spring launch" }));
    let client_a = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": client_a, "compartment": sealed }));
    let open_thread = member.created("thread.create", json!({ "project": launch, "title": "Print run" }));

    // `last` waits on `first` through a sealed item, and on a ready task.
    // The member holds both, so filing them opens no worker to place them:
    // once `first`'s started its turn (`gather_ms` after the filing), the
    // thread's `wait.add` on it below would be refused (`check_placing`).
    let mine = json!({ "kind": "member", "member": owner.to_string() });
    let first = filed(&mut member, json!({ "project": launch, "title": "Print the brochure proofs", "holder": mine }));
    let last = filed(&mut member, json!({ "project": launch, "title": "Ship the brochure boxes", "holder": mine }));
    assert_eq!(by_id(&mut member, "items", &first)["placing"], Value::Null, "no worker places what the member holds");
    let ready = filed(&mut member, json!({ "project": launch, "title": "Order the shipping boxes" }));
    let hidden = filed(&mut member, json!({ "project": client_a, "title": "Check the client trademark" }));
    waits(&mut member, &hidden, &first);
    waits(&mut member, &last, &hidden);
    waits(&mut member, &last, &ready);

    // The open thread makes `first` wait on `last`: no ring it can see.
    let mut reader = connect_thread(&hub, &ThreadId::parse(&open_thread).unwrap(), t0);
    reader.done("wait.add", json!({ "waiter": { "kind": "item", "item": first }, "on": { "kind": "item", "item": last } }));

    // The member reads the record's counts, the ring whole.
    fn try_by_id(reader: &mut Client, id: &str) -> Option<Value> {
        let rows = read(reader, "record.rows", json!({ "collection": "items", "id": id, "view": "full" }));
        rows["rows"].as_array().unwrap().iter().find(|row| row["id"] == id).cloned()
    }
    let member_counts: Vec<u64> = [&first, &last, &ready]
        .iter()
        .map(|id| behind_of(&try_by_id(&mut member, id).unwrap_or_else(|| panic!("the member reads {id} by its id"))))
        .collect();
    assert_eq!(member_counts, vec![2, 2, 3], "the member reads every waiter on the ring");
    // The thread reads only what it sees: nothing past the sealed item.
    let mut thread_counts = Vec::new();
    for (name, id) in [("first", &first), ("last", &last), ("ready", &ready)] {
        let row = try_by_id(&mut reader, id).unwrap_or_else(|| panic!("the open thread reads {name} ({id}) by its id"));
        thread_counts.push(behind_of(&row));
    }
    assert_eq!(thread_counts, vec![0, 1, 2], "the open thread counts only the waiters it sees");
    let listed_rows = listed(&mut reader, "items", "full");
    for (id, count) in [(&first, 0), (&last, 1), (&ready, 2)] {
        let row = listed_rows.iter().find(|row| row["id"] == json!(id)).unwrap_or_else(|| panic!("{id} is listed"));
        assert_eq!(behind_of(row), count, "{id} reads alike listed: {row}");
    }

    // Its project's check-in state counts the ready task's waiters it sees.
    // Filing `ready` opened a hidden worker to place it, and while that worker
    // is placing it (`Placers::being_placed`) the check-in hides it; archiving
    // that worker hands the item to the check-in at once, with no wait on the
    // runner's timing or a dispatch cooldown.
    let worker = by_id(&mut member, "items", &ready)["placing"].as_str().map(str::to_owned);
    let worker = worker.unwrap_or_else(|| panic!("filing {ready} opened a worker to place it"));
    member.done("thread.archive", json!({ "thread": worker }));
    let state = read(&mut reader, "project.check_in_state", json!({}));
    let ready_row = state["digest"]["ready"]
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["item"] == json!(ready)))
        .unwrap_or_else(|| panic!("the ready task is offered: {state}"));
    assert_eq!(ready_row["behind"], 2, "the check-in counts only the waiters the thread sees: {ready_row}");
    assert!(!state.to_string().contains(&hidden), "the check-in names nothing across the wall: {state}");

    // Closing `last` resolves `first`'s wait on it and recounts `first` in
    // the same change: the open thread is told that change's revision.
    let told_before = rev_of(&by_id(&mut reader, "items", &first));
    member.done("item.close", json!({ "item": last, "proof": { "kind": "manual", "note": "Shipped." } }));
    let told_after = rev_of(&by_id(&mut reader, "items", &first));
    let record_after = rev_of(&by_id(&mut member, "items", &first));
    assert!(told_after > told_before, "a write of the item's own moves what the thread is told: {told_before} -> {told_after}");
    assert_eq!(told_after, record_after, "the thread is told the revision the change wrote it at");
    // `last` is closed now; `first` still has only the sealed item behind it.
    assert_eq!(behind_of(&by_id(&mut reader, "items", &first)), 0, "and still counts nothing past the wall");
    assert_eq!(behind_of(&by_id(&mut member, "items", &first)), 1, "the member still counts the sealed waiter");
}
