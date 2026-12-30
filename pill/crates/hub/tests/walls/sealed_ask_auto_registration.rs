//! A thread's automatic registration never quotes an ask it was told the
//! answer to: a helper that raised the ask may be moved behind a sealed wall
//! later, which keeps the ask from every open thread, while the registration
//! stays for all of them to read. Neither Memory (`recall.ask`,
//! `recall.search`) nor `threads.index` gives any of it then.
//!
//! The ask's own hits in Memory (its curated tier) are weighed by the ask's
//! sight, not by any registration: left out here.
//!
//! Run with `cargo test -p pill-hub --test walls sealed_ask_auto_registration::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::registry::{read as registry_read, ReadWith};
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

/// A word each of the ask's title, question and answer has to itself.
const SECRETS: [&str; 3] = ["Embargoed", "pangolin", "quokka"];

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_answered_ask_sealed_later_is_in_no_registration_other_threads_read() {
    let t0 = 1_900_000_000_000;
    let scratch = Scratch::new("sealed-ask-auto-registration");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(t0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));

    let launch = member.created("project.create", json!({ "name": "Spring launch" }));
    let vault = member.created("project.create", json!({ "name": "Client A" }));
    let sealed = member.created("compartment.create", json!({ "name": "Client A's", "sealed": true }));
    member.done("project.set_compartment", json!({ "project": vault, "compartment": sealed }));
    let watcher = member.created("thread.create", json!({ "title": "Watcher", "project": launch }));
    // No `short_desc`: the record registers it by itself.
    let lead = member.created("thread.create", json!({ "title": "Parcel desk", "project": launch }));
    let helper = member.created("thread.create", json!({ "title": "Side helper", "project": launch, "parent": { "thread": lead, "as": "helper" } }));

    // The helper's ask, on the lead; answered, so the lead is told it.
    let by = Actor::Thread { thread: helper.parse().unwrap() };
    let raise: Command = serde_json::from_value(json!({ "name": "ask.raise", "args": {
        "thread": lead, "to": owner, "title": "Embargoed parcel", "blocking": false,
        "context": "The parcel goes out once this is answered: a test fixture.",
        "parts": [{ "id": "p1", "kind": "text", "question": "Which courier carries the pangolin?", "required": true }],
    } }))
    .unwrap();
    let raised = hub.record.apply(Envelope::new("raise", by, raise)).await.unwrap();
    let Output::Raised { ask } = raised.output else { panic!("{:?}", raised.output) };
    member.done("ask.answer", json!({ "ask": ask.id, "part": "p1", "value": { "kind": "text", "text": "Only the quokka express" }, "through": "web" }));

    let row = |id: &str| {
        let (id, hub) = (id.to_owned(), &hub);
        async move { hub.record.read(move |store| store.find::<Thread>(&id)).await.unwrap().expect("live") }
    };
    let told = row(&lead).await.queued.into_iter().next().expect("told the answer, no turn of it begun").text;
    assert!(told.starts_with("What happened:") && SECRETS.iter().all(|word| told.contains(word)), "the premise: {told}");

    // Room for it: its first turn starts, and it is registered.
    member.done("place.add", json!({ "name": "The office machine", "where": "here", "at_once": 4, "when_full": { "then": "queue" } }));
    let thread: ThreadId = lead.parse().unwrap();
    let _ = hub.record.hub("first-turn", Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: true, move_up_only_if_queued: false })).await;
    let registration = {
        let id = thread.clone();
        hub.record.read(move |store| store.registration(&id)).await.unwrap().expect("registered as its first turn started")
    };

    // The helper that raised it goes behind the wall, and the ask with it.
    member.done("thread.move", json!({ "thread": helper, "project": vault }));
    let reader = row(&watcher).await;
    let (asked, about) = (ask.id.clone(), reader.clone());
    let kept = hub.record.read(move |store| { let ask = store.find::<Ask>(asked.as_str())?.expect("there"); store.asks_kept_from(&about, [&ask]) }).await.unwrap();
    assert!(kept.contains(&ask.id), "the premise: the wall keeps the ask from the watcher");

    let with = ReadWith { now: t0 + 60_000, transcripts: None, past: None, places: None, way: None, stores: None, decider: None, outbox: None, shown: Shown::Unsaid };
    let me = Actor::Thread { thread: reader.id.clone() };
    let read = |name: &'static str, args: Value| {
        let (record, with, me) = (&hub.record, &with, &me);
        async move { registry_read(record, with, me, name, args).await.unwrap_or_else(|why| panic!("{name}: {why}")) }
    };
    let shown = read("threads.index", json!({ "include_history": true, "view": "full" })).await;
    assert!(shown.to_string().contains(&lead), "the premise: the lead is listed: {shown}");
    assert!(read("recall.search", json!({ "query": "parcel desk" })).await["threads"].to_string().contains(&lead), "found by its title");
    // Every reader that quotes it is named, never the first alone.
    let (mut quoting, mut matching): (Vec<String>, Vec<String>) = (Vec::new(), Vec::new());
    let mut weigh = |reader: String, answer: Value| {
        // A search marks the words it matched, `[so]`.
        let said = but_the_asks_own(answer).to_string().replace(['[', ']'], "");
        quoting.extend(["Embargoed parcel", "courier carries", "quokka express"].iter().filter(|quoted| said.contains(**quoted)).map(|quoted| format!("{reader} says {quoted}")));
    };
    weigh("threads.index".into(), shown);
    for word in SECRETS {
        let index = read("threads.index", json!({ "query": word, "include_history": true, "view": "full" })).await;
        let search = read("recall.search", json!({ "query": word })).await;
        for (reader, found) in [("threads.index", index), ("recall.search", search)] {
            assert!(found["threads"].is_array(), "{reader}: {found}");
            if found["threads"] != json!([]) {
                matching.push(format!("{reader} finds a thread by {word}"));
            }
            weigh(format!("{reader} for {word}"), found);
        }
        weigh(format!("recall.ask of {word}"), read("recall.ask", json!({ "question": format!("What of the {word}?"), "include_raw": true })).await);
    }
    weigh("recall.ask of the desk".into(), read("recall.ask", json!({ "question": "What is the parcel desk doing?", "include_raw": true })).await);
    assert!(quoting.is_empty() && matching.is_empty(), "{quoting:#?} {matching:#?}");
    assert_eq!((registration.current_title.as_str(), registration.current_desc.as_str()), ("Parcel desk", "Parcel desk"));
    hub.stop().await;
}

/// What an answer says but for the question said back and the ask's own
/// hits: the `asks`, the evidence of that kind, and the answer and sources
/// drawn from it.
fn but_the_asks_own(mut answer: Value) -> Value {
    if let Some(fields) = answer.as_object_mut() {
        for own in ["question", "asks", "answer", "sources"] {
            fields.remove(own);
        }
        if let Some(evidence) = fields.get_mut("evidence").and_then(Value::as_array_mut) {
            evidence.retain(|one| one["kind"] != "ask");
        }
    }
    answer
}
