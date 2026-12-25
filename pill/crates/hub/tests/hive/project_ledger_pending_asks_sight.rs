//! A project's check-in ledger tracks asks (`check_in_ledger.pending_asks`)
//! the member may have tracked from where the project's work cannot see:
//! one the owner's assistant raised on the project's item, a draft merged
//! from a thread held from the work, moved behind a sealed wall or since
//! removed, one on an item (its own, a merged draft's, a draft's `then`)
//! owed by such a thread. The check-in digest leaves those out
//! (`check_in::AskSight`); so does a thread's `record.rows` of `projects`,
//! listed full, by `id` and through `fields`: it tells only the tracked
//! asks it sees, each with its note and time, the rest of the ledger as it
//! is, and no list at all when none is left (never `[]`). The member reads
//! the ledger as the record keeps it; the owner's assistant reads its own
//! ask. A brief row tells no ledger, as before.
//!
//! `itm_01M9SXG8VWNB1SNARPWT57N6R6` (`#12072` R1). A tracked ask is held
//! by what its setting and sign-in parts name too (`ask_sealed_for`):
//! `itm_01M9P80V6CRC8BRQ97N5JQDV2V` (`#9606` L1).
//!
//! Run with `cargo test -p pill-hub --test hive project_ledger_pending_asks_sight::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+15550100";
const HARNESS: &str = "a-harness";
const COMMITMENT: &str = "Ship the kit by Friday";

struct Desk {
    _scratch: Scratch,
    hub: Hub,
    member: Client,
    /// The owner's assistant thread.
    mine: String,
    launch: String,
    /// A sealed project.
    vault: String,
    /// The launch's Hive, and a worker under it.
    hive: String,
    worker: String,
    outcome: String,
}

async fn apply(hub: &Hub, id: &str, actor: Actor, command: Command) -> Applied {
    hub.record.apply(Envelope::new(id, actor, command)).await.unwrap_or_else(|why| panic!("{id} was refused: {why:?}"))
}

/// The owner's iMessage line with the assistant on it, and a place for
/// threads to run at: the owner's assistant thread.
async fn owners_assistant(hub: &Hub, owner: &MemberId) -> String {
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
    apply(hub, "plugin", Actor::Hub, Command::HubPluginBuiltIn(plugin)).await;
    let me = Actor::Member { member: owner.clone() };
    let at = ChannelAddress { kind: "phone".into(), address: OWNER_PHONE.into() };
    let line = ChannelAdd { name: "imessage".into(), plugin: Some(SENDBLUE.into()), assistant: true, member_address: Some(at), ..ChannelAdd::default() };
    apply(hub, "line", me.clone(), Command::ChannelAdd(line)).await;
    let place = PlaceAdd {
        region: None,
        reach: None,
        kind: PlaceKind::Node,
        id: None,
        keeps_idle: None,
        updates: None,
        provider: String::new(),
        name: "Here".into(),
        location: Where::Here,
        at_once: 4,
        when_full: WhenFull::Queue,
    };
    apply(hub, "place", me, Command::PlaceAdd(place)).await;
    hub.record
        .read(|store| Ok(store.find::<Workspace>(WORKSPACE_KEY)?.unwrap().assistant_thread.expect("the owner's assistant thread").to_string()))
        .await
        .unwrap()
}

/// A workspace with the owner's assistant, an open project with its Hive
/// and a worker under it, and a sealed project.
async fn desk(name: &str) -> Desk {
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
    let mine = owners_assistant(&hub, &owner).await;
    let launch = member.created("project.create", json!({ "name": "Spring launch" }));
    let vault = member.created("project.create", json!({ "name": "Vault" }));
    let sealed = member.created("compartment.create", json!({ "name": "Clients", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    let hive = member.created("thread.create", json!({ "project": launch, "title": "Hive" }));
    let worker = member.created("thread.create", json!({ "project": launch, "title": "Print run", "parent": { "thread": hive, "as": "helper" } }));
    let outcome = member.created("outcome.create", json!({ "project": launch, "title": "The press kit" }));
    Desk { _scratch: scratch, hub, member, mine, launch, vault, hive, worker, outcome }
}

/// A client speaking as a thread.
fn as_thread(hub: &Hub, thread: &str) -> Client {
    connect_thread(hub, &ThreadId::parse(thread).unwrap(), T0)
}

fn read(client: &mut Client, name: &str, args: Value) -> Value {
    let answer = client.ask(json!({ "do": "read", "name": name, "args": args }));
    assert_eq!(answer["ok"], true, "`{name}`: {answer}");
    answer["result"].clone()
}

fn filed(member: &mut Client, args: Value) -> String {
    let done = member.done("item.file", args);
    done["output"]["item"].as_str().unwrap_or_else(|| panic!("no item: {done}")).to_owned()
}

fn text_part() -> Value {
    json!({ "id": "p1", "kind": "text", "question": "Which paper should it be?", "multiline": false, "required": true })
}

/// An ask the member raises, for `thread` and on `item` when named.
fn ask(member: &mut Client, thread: Option<&str>, item: Option<&str>, title: &str) -> String {
    let mut args = json!({ "title": title, "blocking": false, "parts": [text_part()] });
    if let Some(thread) = thread {
        args["thread"] = json!(thread);
    }
    if let Some(item) = item {
        args["item"] = json!(item);
    }
    let done = member.done("ask.raise", args);
    done["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {done}")).to_owned()
}

/// An ask `thread` raises itself on `item`.
async fn ask_by(hub: &Hub, thread: &str, item: Option<&str>, title: &str) -> String {
    let by = ThreadId::parse(thread).unwrap();
    let raise = Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: item.map(|i| ItemId::parse(i).unwrap()),
        thread: Some(by.clone()),
        to: None,
        title: title.into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![serde_json::from_value(text_part()).unwrap()],
        together: false,
        brief: Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    });
    match apply(hub, title, Actor::Thread { thread: by }, raise).await.output {
        Output::Raised { ask } => ask.id.to_string(),
        other => panic!("raising gave {other:?}"),
    }
}

/// A draft to `to`, raised by the member for `thread`, on `item`, closing
/// `then` once sent: its own ask, or the one an earlier draft to the same
/// person is in.
fn draft(member: &mut Client, thread: Option<&str>, item: Option<&str>, to: &str, then: Option<&str>) -> String {
    let mut part = json!({ "kind": "draft", "recipient": to, "text": "The kit is ready.", "required": true });
    if let Some(then) = then {
        part["then"] = json!(then);
    }
    let mut args = json!({ "title": "To send", "blocking": false, "parts": [part] });
    if let Some(thread) = thread {
        args["thread"] = json!(thread);
    }
    if let Some(item) = item {
        args["item"] = json!(item);
    }
    let done = member.done("ask.raise", args);
    done["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {done}")).to_owned()
}

/// Two drafts to `to`, merged into one ask by the record: its id.
fn merged(member: &mut Client, first: (Option<&str>, Option<&str>), second: (Option<&str>, Option<&str>), to: &str) -> String {
    let ask = draft(member, first.0, first.1, to, None);
    let again = draft(member, second.0, second.1, to, None);
    assert_eq!(again, ask, "the premise: the second draft to {to} is merged into the first");
    let row = member.ask_row(&ask);
    assert_eq!(row["merged"].as_array().map(Vec::len), Some(2), "the premise: two drafts merged: {row}");
    ask
}

/// A helper of the owner's assistant started in `project`: the project's
/// work until it moves out, where it is the assistant's (held from work).
fn owners_helper_in(member: &mut Client, mine: &str, project: &str, title: &str) -> String {
    member.created("thread.create", json!({ "project": project, "title": title, "parent": { "thread": mine, "as": "helper" } }))
}

fn move_to(member: &mut Client, thread: &str, project: Option<&str>) {
    member.done("thread.move", json!({ "thread": thread, "project": project }));
}

/// The member tracks `asks` in `project`'s ledger (each with a note), and
/// a commitment beside them.
fn track(member: &mut Client, project: &str, asks: &[&str]) {
    let pending: Vec<Value> = asks.iter().map(|ask| json!({ "ask": ask, "note": format!("waits on {ask}") })).collect();
    member.done("project.set_check_in_ledger", json!({ "project": project, "commitments": [COMMITMENT], "pending_asks": pending }));
}

fn premise_the_projects(member: &mut Client, ask: &str, project: &str) {
    let row = member.ask_row(ask);
    assert_eq!(row["project"], json!(project), "the premise: an ask of the project's: {row}");
}

/// The project's ledger as `client` is told it by each read of
/// `record.rows` that tells it: listed full, by its `id`, and through
/// `fields` (with and without `id`), each with the whole answer it came in.
fn ledgers(client: &mut Client, project: &str) -> Vec<(&'static str, Value, String)> {
    let mut told = Vec::new();
    let row_of = |answer: &Value| -> Value {
        answer["rows"].as_array().unwrap_or_else(|| panic!("no rows: {answer}")).iter().find(|row| row["id"] == json!(project)).cloned().unwrap_or_else(|| panic!("{project} is not seen: {answer}"))
    };
    let full = read(client, "record.rows", json!({ "collection": "projects", "view": "full", "limit": 100 }));
    told.push(("listed full", row_of(&full)["check_in_ledger"].clone(), full.to_string()));
    let one = read(client, "record.rows", json!({ "collection": "projects", "id": project }));
    told.push(("by id", row_of(&one)["check_in_ledger"].clone(), one.to_string()));
    let with_id = read(client, "record.rows", json!({ "collection": "projects", "fields": ["id", "check_in_ledger"], "limit": 100 }));
    told.push(("fields with id", row_of(&with_id)["check_in_ledger"].clone(), with_id.to_string()));
    // Only the one project of these seen holds a ledger at all.
    let bare = read(client, "record.rows", json!({ "collection": "projects", "fields": ["check_in_ledger"], "limit": 100 }));
    let held: Vec<&Value> = bare["rows"].as_array().unwrap_or_else(|| panic!("no rows: {bare}")).iter().filter_map(|row| row.get("check_in_ledger")).collect();
    assert_eq!(held.len(), 1, "one ledger is told: {bare}");
    told.push(("fields alone", held[0].clone(), bare.to_string()));
    told
}

fn tracked_ids(ledger: &Value) -> Vec<String> {
    ledger["pending_asks"].as_array().map(|list| list.iter().filter_map(|entry| entry["ask"].as_str().map(str::to_owned)).collect()).unwrap_or_default()
}

/// The ledger as the member keeps it.
fn stored(member: &mut Client, project: &str) -> Value {
    let answer = read(member, "record.rows", json!({ "collection": "projects", "id": project }));
    answer["rows"][0]["check_in_ledger"].clone()
}

/// `client` is told exactly `seen` of the tracked asks, each entry whole as
/// stored, the ledger's commitment and time as they are, and nothing of
/// `hidden` in any read.
fn assert_told(client: &mut Client, project: &str, kept: &Value, seen: &[&str], hidden: &[&str], who: &str) {
    for (how, ledger, answer) in ledgers(client, project) {
        assert_eq!(tracked_ids(&ledger), seen, "{who}, {how}: {ledger}");
        for ask in seen {
            let want = kept["pending_asks"].as_array().unwrap().iter().find(|entry| entry["ask"] == json!(ask)).unwrap();
            let got = ledger["pending_asks"].as_array().unwrap().iter().find(|entry| entry["ask"] == json!(ask)).unwrap();
            assert_eq!(got, want, "{who}, {how}: the entry is told whole (its note and time)");
        }
        if seen.is_empty() {
            assert!(ledger.get("pending_asks").is_none(), "{who}, {how}: an empty list is told: {ledger}");
        }
        assert_eq!(ledger["commitments"], json!([COMMITMENT]), "{who}, {how}: {ledger}");
        assert_eq!(ledger["updated_at"], kept["updated_at"], "{who}, {how}: {ledger}");
        for ask in hidden {
            assert!(!answer.contains(ask), "{who}, {how}: the held ask {ask} is named: {answer}");
        }
    }
}

/// 1. An ask the owner's assistant raised on the project's item, tracked
/// by the member beside the Hive's own, is told to neither the Hive nor
/// its worker in any read of the project: listed full, by `id`, through
/// `fields`. Tracked alone, no list is told at all. The member reads both,
/// and so does the owner's assistant (its own, and the project's). A brief
/// row tells no ledger.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_ask_held_from_the_work_is_left_out_of_its_projects_tracked_asks() {
    let Desk { _scratch, hub, mut member, mine, launch, hive, worker, outcome, .. } = desk("ledger-held-ask").await;
    let kit = filed(&mut member, json!({ "outcome": outcome, "title": "Print the kit" }));
    let held = ask_by(&hub, &mine, Some(&kit), "Book the private dinner?").await;
    let seen = ask_by(&hub, &hive, None, "May we print?").await;
    premise_the_projects(&mut member, &held, &launch);
    premise_the_projects(&mut member, &seen, &launch);

    track(&mut member, &launch, &[held.as_str(), seen.as_str()]);
    let kept = stored(&mut member, &launch);
    assert_eq!(tracked_ids(&kept), [held.clone(), seen.clone()], "the premise: both tracked: {kept}");
    assert!(kept["pending_asks"][1]["note"].is_string() && kept["pending_asks"][1]["recorded_at"].is_number(), "the premise: {kept}");

    for (reader, who) in [(&hive, "the Hive"), (&worker, "the worker")] {
        let mut client = as_thread(&hub, reader);
        assert_told(&mut client, &launch, &kept, &[seen.as_str()], &[held.as_str()], who);
    }
    // The member and the owner's assistant read both.
    assert_told(&mut member, &launch, &kept, &[held.as_str(), seen.as_str()], &[], "the member");
    let mut assistant = as_thread(&hub, &mine);
    assert_told(&mut assistant, &launch, &kept, &[held.as_str(), seen.as_str()], &[], "the owner's assistant");

    // A brief row tells no ledger, to a thread or the member.
    for (client, who) in [(&mut as_thread(&hub, &hive), "the Hive"), (&mut member, "the member")] {
        let brief = read(client, "record.rows", json!({ "collection": "projects", "view": "brief", "limit": 100 }));
        let row = brief["rows"].as_array().unwrap().iter().find(|row| row["id"] == json!(launch)).cloned().unwrap_or_else(|| panic!("{who}: {brief}"));
        assert!(row.get("check_in_ledger").is_none(), "{who}: a brief row tells the ledger: {row}");
    }

    // Only the held one tracked: no list is told to the work (never `[]`).
    track(&mut member, &launch, &[held.as_str()]);
    let kept = stored(&mut member, &launch);
    for (reader, who) in [(&hive, "the Hive"), (&worker, "the worker")] {
        let mut client = as_thread(&hub, reader);
        assert_told(&mut client, &launch, &kept, &[], &[held.as_str()], who);
    }
    assert_told(&mut member, &launch, &kept, &[held.as_str()], &[], "the member");
    let mut assistant = as_thread(&hub, &mine);
    assert_told(&mut assistant, &launch, &kept, &[held.as_str()], &[], "the owner's assistant");
    hub.stop().await;
}

/// 2. A tracked ask is held from the project's work by every thread and
/// item it names: a merged draft's thread held from the work (a helper of
/// the owner's assistant moved out), moved behind a sealed wall or since
/// removed; an item, raised by no thread, owed by a held thread; a merged
/// draft's item owed by a thread now sealed; the item a draft closes once
/// sent owed by a held thread. An ask on an item whose owing thread was
/// removed is still the project's, and told. The member reads them all.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tracked_asks_are_held_by_every_thread_and_item_they_name() {
    let Desk { _scratch, hub, mut member, mine, launch, vault, hive, worker, .. } = desk("ledger-merged-asks").await;
    let notes = member.created("thread.create", json!({ "project": launch, "title": "Notes" }));
    let invoice = member.created("thread.create", json!({ "project": launch, "title": "The invoice" }));
    let scratch = member.created("thread.create", json!({ "project": launch, "title": "Scratch" }));
    let brief = member.created("thread.create", json!({ "project": launch, "title": "Client brief" }));
    let old = member.created("thread.create", json!({ "project": launch, "title": "Old notes" }));
    let dinner = owners_helper_in(&mut member, &mine, &launch, "Dinner notes");
    let booking = owners_helper_in(&mut member, &mine, &launch, "Booking notes");
    let gift = owners_helper_in(&mut member, &mine, &launch, "Gift notes");
    let booked = filed(&mut member, json!({ "thread": booking, "title": "Book the dinner" }));
    let written = filed(&mut member, json!({ "thread": brief, "title": "Write the brief" }));
    let sent = filed(&mut member, json!({ "thread": gift, "title": "Send the gift" }));
    let tidied = filed(&mut member, json!({ "thread": old, "title": "Tidy the notes" }));

    // Merged from a held thread, a sealed one, a removed one.
    let from_held = merged(&mut member, (Some(&notes), None), (Some(&dinner), None), "Robin");
    let from_sealed = merged(&mut member, (Some(&notes), None), (Some(&invoice), None), "Kai");
    let from_gone = merged(&mut member, (Some(&notes), None), (Some(&scratch), None), "Lee");
    // On an item a held thread owes, raised by no thread.
    let on_held_item = ask(&mut member, None, Some(&booked), "Book it?");
    assert!(member.ask_row(&on_held_item)["thread"].is_null(), "the premise: raised by no thread");
    // A merged draft's item a sealed thread owes.
    let merged_item = merged(&mut member, (Some(&notes), None), (None, Some(&written)), "Sam");
    // A draft closing an item a held thread owes.
    let closes = draft(&mut member, Some(&notes), None, "Pat", Some(&sent));
    // On an item whose owing thread is removed, raised by no thread.
    let on_gone_item = ask(&mut member, None, Some(&tidied), "Tidy them?");
    let seen = ask(&mut member, Some(&hive), None, "May we print?");

    move_to(&mut member, &dinner, None);
    move_to(&mut member, &booking, None);
    move_to(&mut member, &gift, None);
    move_to(&mut member, &invoice, Some(&vault));
    move_to(&mut member, &brief, Some(&vault));
    member.done("thread.remove", json!({ "thread": scratch }));
    member.done("thread.remove", json!({ "thread": old }));

    let hidden = [&from_held, &from_sealed, &from_gone, &on_held_item, &merged_item, &closes];
    for ask in hidden.iter().copied().chain([&on_gone_item, &seen]) {
        premise_the_projects(&mut member, ask, &launch);
    }
    let all: Vec<&str> = hidden.iter().map(|a| a.as_str()).chain([on_gone_item.as_str(), seen.as_str()]).collect();
    track(&mut member, &launch, &all);
    let kept = stored(&mut member, &launch);
    assert_eq!(tracked_ids(&kept), all, "the premise: every one tracked: {kept}");

    let hidden: Vec<&str> = hidden.iter().map(|a| a.as_str()).collect();
    for (reader, who) in [(&hive, "the Hive"), (&worker, "the worker")] {
        let mut client = as_thread(&hub, reader);
        assert_told(&mut client, &launch, &kept, &[on_gone_item.as_str(), seen.as_str()], &hidden, who);
    }
    assert_told(&mut member, &launch, &kept, &all, &[], "the member");
    hub.stop().await;
}

/// A connection kept for `project` alone, made and reached by the member.
async fn kept_for(hub: &Hub, member: &mut Client, owner: &MemberId, name: &str, project: &str) -> String {
    let tool = member.created("connection.make", json!({ "name": name, "runs_on": { "on": "kind", "kind": "any" }, "backend": { "type": "cli", "program": "a-tool" } }));
    let reach = Reach { projects: ProjectReach::Only { projects: vec![ProjectId::parse(project).unwrap()] }, ..Reach::nowhere() };
    let target = ReachTarget::Connection { connection: ConnectionId::parse(&tool).unwrap() };
    apply(hub, &format!("reach {name}"), Actor::Member { member: owner.clone() }, Command::ReachSet(ReachSet { target, reach: Some(reach), force: true, inherit: false })).await;
    tool
}

/// 3. A tracked ask is held by what its setting and sign-in parts name
/// (`ask_sealed_for`, `itm_01M9P80V6CRC8BRQ97N5JQDV2V` `#9606` L1): a
/// sign-in (`PartSpec::Connect`) the member raised for the Hive naming a
/// connection kept for an open project, and the Hive's own setting
/// (`ChangeOf::Setting`, `reach.set`) giving that connection to the launch
/// too, both tracked in the launch's ledger beside a question. Before the
/// project is sealed every reader is told all three; after, the Hive, its
/// worker and the owner's assistant are told only the question, in every
/// read of the project (listed full, by `id`, through `fields`), and no
/// read names the other two. The member reads all three throughout.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tracked_asks_are_held_by_what_their_setting_and_sign_in_parts_name() {
    let Desk { _scratch, hub, mut member, mine, launch, hive, worker, .. } = desk("ledger-part-asks").await;
    let owner: MemberId = hub.record.read(|store| Ok(store.all::<Member>()?.into_iter().find(|m| m.role == MemberRole::Owner).unwrap().id)).await.unwrap();
    let archive = member.created("project.create", json!({ "name": "Archive" }));
    let tool = kept_for(&hub, &mut member, &owner, "Archive tool", &archive).await;

    let done = member.done(
        "ask.raise",
        json!({ "thread": hive, "title": "Sign in to the archive tool", "blocking": false, "context": "The archive tool needs a sign-in.", "parts": [{ "kind": "connect", "connection": tool, "required": true }] }),
    );
    let sign_in = done["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {done}")).to_owned();
    let widen = ReachSet {
        target: ReachTarget::Connection { connection: ConnectionId::parse(&tool).unwrap() },
        reach: Some(Reach { projects: ProjectReach::Only { projects: vec![ProjectId::parse(&archive).unwrap(), ProjectId::parse(&launch).unwrap()] }, ..Reach::nowhere() }),
        force: false,
        inherit: false,
    };
    let setting = match apply(&hub, "widen", Actor::Thread { thread: ThreadId::parse(&hive).unwrap() }, Command::ReachSet(widen)).await.output {
        Output::Raised { ask } => {
            assert!(ask.parts.iter().any(|p| matches!(&p.spec, PartSpec::Change { of: Some(ChangeOf::Setting { .. }), .. })), "the premise: a setting's change: {ask:?}");
            ask.id.to_string()
        }
        other => panic!("the premise: the Hive's setting is asked of the member: {other:?}"),
    };
    let question = ask_by(&hub, &hive, None, "May we print?").await;
    for ask in [&sign_in, &setting, &question] {
        premise_the_projects(&mut member, ask, &launch);
    }
    let all = [sign_in.as_str(), setting.as_str(), question.as_str()];
    track(&mut member, &launch, &all);
    let kept = stored(&mut member, &launch);
    assert_eq!(tracked_ids(&kept), all, "the premise: every one tracked: {kept}");

    // Before the wall: every reader is told all three.
    for (reader, who) in [(&hive, "the Hive"), (&worker, "the worker"), (&mine, "the owner's assistant")] {
        let mut client = as_thread(&hub, reader);
        assert_told(&mut client, &launch, &kept, &all, &[], &format!("{who}, before the wall"));
    }

    let sealed = member.created("compartment.create", json!({ "name": "Archive", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": archive, "compartment": sealed }));
    let kept = stored(&mut member, &launch);

    let hidden = [sign_in.as_str(), setting.as_str()];
    for (reader, who) in [(&hive, "the Hive"), (&worker, "the worker"), (&mine, "the owner's assistant")] {
        let mut client = as_thread(&hub, reader);
        assert_told(&mut client, &launch, &kept, &[question.as_str()], &hidden, who);
    }
    assert_told(&mut member, &launch, &kept, &all, &[], "the member");
    hub.stop().await;
}
