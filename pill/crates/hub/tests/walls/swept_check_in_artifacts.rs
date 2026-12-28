//! What a hidden Hive check-in left (an answered ask, a page, notices, a
//! decision) once the hub's own sweep has removed it (`check_ins::sweep`,
//! run by the hub's tick), on the wire: read by its project's threads and
//! open work every way they read such rows, and `recall.read` of it says
//! what became of it. Across a sealed wall, either way, nothing of it is
//! told, and its id reads word for word as one that names no thread; so does
//! what a member's removed thread left, and its id. No list tells it as a
//! thread.
//!
//! Run with `cargo test -p pill-hub --test walls swept_check_in_artifacts::`.

use crate::common;

use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;
const GHOST: &str = "thr_01M9A5T4XQ0S44Q5BAK8ENDVZC";
const AGED_OUT: &str = "was an archived hidden check-in worker whose transcript was removed after aging out; its asks, pages, notices, and decisions can still be read directly";

/// A hidden hub worker in `project`, made as the hub makes a check-in.
async fn check_in(hub: &Hub, project: &str, title: &str) -> ThreadId {
    let mut create: ThreadCreate = serde_json::from_value(json!({ "title": title, "project": project, "harness": "a-harness" })).unwrap();
    create.origin = Some(ThreadOrigin::Hub { why: HIVE_CHECK_IN.into(), hidden: true, scope: None });
    let applied = hub.record.apply(Envelope::new(format!("make-{title}"), Actor::Hub, Command::ThreadCreate(create))).await.expect("the worker is made");
    match applied.output {
        Output::Created { row } => row.id.parse().unwrap(),
        other => panic!("{other:?}"),
    }
}

/// What a thread left behind, by id.
struct Left {
    ask: String,
    page: String,
    notice: String,
    about: String,
    decision: String,
}

impl Left {
    fn rows(&self) -> [(&'static str, &str); 5] {
        [("asks", &self.ask), ("pages", &self.page), ("notices", &self.notice), ("notices", &self.about), ("decisions", &self.decision)]
    }
}

/// `thread` asks, writes a page, posts two notices (one about itself) and
/// records a decision, each through its own connection; the member answers.
fn leaves(hub: &Hub, member: &mut Client, thread: &ThreadId) -> Left {
    let mut client = connect_thread(hub, thread, T0);
    let raised = client.done(
        "ask.raise",
        json!({
            "title": "Book the bigger venue?",
            "blocking": false,
            "context": "A thread asks so its work can go on: this ask is a test fixture.",
            "parts": [{ "id": "p1", "kind": "text", "question": "Which one should it be?", "multiline": false, "required": true }],
        }),
    );
    let ask = raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask: {raised}")).to_owned();
    let page = client.created("page.create", json!({ "title": "What it found", "kind": "markdown", "content": "Forty chairs." }));
    let notice = client.created("notice.post", json!({ "text": "The venue is booked" }));
    let about = client.created("notice.post", json!({ "text": "Look at this one", "thread": thread }));
    let decided = client.done("decision.record", json!({ "title": "The venue", "statement": "The launch is at the bigger venue" }));
    let decision = decided["output"]["id"].as_str().unwrap_or_else(|| panic!("no decision: {decided}")).to_owned();
    member.done("ask.answer", json!({ "ask": ask, "part": "p1", "value": { "kind": "text", "text": "The hall" }, "through": "the app" }));
    Left { ask, page, notice, about, decision }
}

fn read(client: &mut Client, name: &str, args: Value) -> Value {
    client.ask(json!({ "do": "read", "name": name, "args": args }))
}

/// The ids `record.rows` answers `args` with.
fn rows(client: &mut Client, args: Value) -> Vec<String> {
    let answer = read(client, "record.rows", args.clone());
    assert_eq!(answer["ok"], true, "{args}: {answer}");
    answer["result"]["rows"].as_array().unwrap().iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect()
}

/// Every read tells `client` what was `left`, or none does.
fn told(client: &mut Client, who: &str, left: &Left, project: Option<&str>, seen: bool) {
    for (collection, id) in left.rows() {
        let listed = rows(client, json!({ "collection": collection, "state": "all", "limit": 1000 }));
        assert_eq!(listed.iter().any(|row| row == id), seen, "{who}, every one of {collection}");
        let one = rows(client, json!({ "collection": collection, "id": id }));
        assert_eq!(one, if seen { vec![id.to_owned()] } else { Vec::new() }, "{who}, one of {collection} by its id");
        if let Some(project) = project {
            let of = rows(client, json!({ "collection": collection, "project": project, "state": "all", "limit": 1000 }));
            assert_eq!(of.iter().any(|row| row == id), seen, "{who}, the project's {collection}");
        }
    }
    let resolved = read(client, "entities.resolve", json!({ "ids": [left.ask, left.page, left.notice, left.about] }));
    assert_eq!(resolved["ok"], true, "{who}: {resolved}");
    assert_eq!(resolved["result"]["entities"].as_object().unwrap().len(), if seen { 4 } else { 0 }, "{who}: {resolved}");
    let page = read(client, "page.read", json!({ "page": left.page }));
    if seen {
        assert_eq!(page["result"]["content"], "Forty chairs.", "{who}: {page}");
    } else {
        assert!(page["ok"] != true && page.to_string().contains("there is no such page"), "{who}: {page}");
    }
}

fn recall_read(client: &mut Client, thread: &str) -> String {
    let answer = read(client, "recall.read", json!({ "thread": thread }));
    assert_ne!(answer["ok"], true, "{answer}");
    answer.to_string().replace(thread, "<id>")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn what_a_check_in_left_outlives_the_hubs_sweep_of_it_on_its_side_of_the_wall() {
    let scratch = Scratch::new("swept-check-in-artifacts");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    member.harness("a-harness");
    let mut project = |name: &str, sealed: bool| {
        let project = member.created("project.create", json!({ "name": name }));
        // No check-in of the hub's own: only the ones made here.
        member.done("project.set_hive_heartbeat", json!({ "project": project, "minutes": 0 }));
        if sealed {
            let wall = member.created("compartment.create", json!({ "name": name, "sealed": true }));
            member.done("project.set_compartment", json!({ "project": project, "compartment": wall }));
        }
        project
    };
    let (launch, vault, cellar) = (project("Spring launch", false), project("Vault", true), project("Cellar", true));
    let mut thread = |project: Option<&str>, title: &str| -> ThreadId {
        let mut args = json!({ "title": title, "harness": "a-harness" });
        if let Some(project) = project {
            args["project"] = json!(project);
        }
        member.created("thread.create", args).parse().unwrap()
    };
    let (hive, plain, home) = (thread(Some(&launch), "Hive"), thread(Some(&launch), "Old notes"), thread(None, "Errands"));
    let (inside, other) = (thread(Some(&vault), "Audit"), thread(Some(&cellar), "Wine list"));
    let (worker, walled) = (check_in(&hub, &launch, "check-in").await, check_in(&hub, &vault, "sealed-check-in").await);
    let left = leaves(&hub, &mut member, &worker);
    let behind = leaves(&hub, &mut member, &walled);
    let removed = leaves(&hub, &mut member, &plain);
    // The premise: read while each is there.
    let mut hives = connect_thread(&hub, &hive, T0);
    told(&mut hives, "the Hive, while it is there", &left, Some(&launch), true);
    told(&mut hives, "the Hive, of a thread still there", &removed, Some(&launch), true);
    drop(hives);
    // The notice about itself names no project, as one from before notices
    // took their poster's.
    let raw = rusqlite::Connection::open(hub.config.record_path()).unwrap();
    raw.busy_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(raw.execute("UPDATE r_notice SET body = json_remove(body, '$.project') WHERE id = ?", [left.about.as_str()]).unwrap(), 1);
    drop(raw);

    // Archived, and swept by the hub once past its retention.
    for id in [&worker, &walled] {
        member.done("thread.archive", json!({ "thread": id }));
    }
    member.done("thread.remove", json!({ "thread": plain }));
    let later = clock.advance(pill_record::CHECK_INS_KEPT_FOR + 60 * 60 * 1000);
    for id in [&worker, &walled] {
        let mut gone = false;
        for _ in 0..500 {
            let of = id.clone();
            let (live, kept) = hub.record.read(move |store| Ok((store.find::<Thread>(of.as_str())?, store.find_any_thread(of.as_str())?))).await.unwrap();
            assert!(kept.is_some_and(|row| row.origin.is_hidden_hub()), "its row is kept");
            gone = live.is_none();
            if gone {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(gone, "the hub's tick swept {id}");
    }

    // The member too is told it as the project's, not Home's.
    let of = |member: &mut Client, args: Value| rows(member, args).contains(&left.about);
    assert!(of(&mut member, json!({ "collection": "notices", "project": launch, "state": "all", "limit": 1000 })));
    assert!(!of(&mut member, json!({ "collection": "notices", "project": vault, "state": "all", "limit": 1000 })));
    let past = |member: &mut Client, args: Value| {
        let answer = read(member, "inbox.history", args);
        assert_eq!(answer["ok"], true, "{answer}");
        answer["result"]["entries"].as_array().unwrap().iter().any(|entry| entry["id"] == left.about.as_str())
    };
    assert!(past(&mut member, json!({ "project": launch, "limit": 100 })));
    assert!(!past(&mut member, json!({ "home_only": true, "limit": 100 })));

    let ghost = |client: &mut Client| recall_read(client, GHOST);
    for (who, by, sees_open, sees_walled) in [("the Hive", &hive, true, false), ("a Home thread", &home, true, false), ("a sealed thread", &inside, false, true), ("another compartment's thread", &other, false, false)] {
        let mut client = connect_thread(&hub, by, later);
        told(&mut client, who, &left, sees_open.then_some(launch.as_str()), sees_open);
        told(&mut client, who, &behind, sees_walled.then_some(vault.as_str()), sees_walled);
        told(&mut client, who, &removed, sees_open.then_some(launch.as_str()), false);
        let missing = ghost(&mut client);
        assert!(missing.contains("does not exist"), "{who}: {missing}");
        for (thread, seen) in [(&worker, sees_open), (&walled, sees_walled), (&plain, false)] {
            let said = recall_read(&mut client, thread.as_str());
            if seen {
                assert!(said.contains(AGED_OUT) && !said.contains("does not exist"), "{who}: {said}");
            } else {
                assert_eq!(said, missing, "{who} told {thread} from an id that names nothing");
            }
        }
        // It is a thread to no one.
        let threads = rows(&mut client, json!({ "collection": "threads", "limit": 1000 }));
        assert!([&worker, &walled, &plain].iter().all(|gone| !threads.contains(&gone.to_string())), "{who}: {threads:?}");
        let chips = read(&mut client, "entities.resolve", json!({ "ids": [worker, walled, plain] }));
        assert_eq!(chips["result"]["entities"], json!({}), "{who}: {chips}");
    }

    // Its page is worked on still, by its project alone; and the project's
    // tracked ask is told where the ask is seen.
    let mut hives = connect_thread(&hub, &hive, later);
    let note = hives.created("note.add", json!({ "page": left.page, "kind": "text", "body": "Count the tables too." }));
    hives.done("page.add_version", json!({ "page": left.page, "content": "Forty chairs, ten tables." }));
    hives.done("note.address", json!({ "note": note, "how": "Counted." }));
    let page = read(&mut hives, "page.read", json!({ "page": left.page }));
    assert_eq!((&page["result"]["content"], &page["result"]["open_notes"]), (&json!("Forty chairs, ten tables."), &json!(0)), "{page}");
    hives.done("project.set_check_in_ledger", json!({ "pending_asks": [{ "ask": left.ask, "note": "the venue" }] }));
    for (name, args) in [("record.rows", json!({ "collection": "projects", "id": launch, "view": "full" })), ("project.check_in_state", json!({ "project": launch }))] {
        let answer = read(&mut hives, name, args);
        assert_eq!(answer["ok"], true, "{answer}");
        assert!(answer.to_string().contains(&left.ask), "{name}: {answer}");
    }
    let mut homes = connect_thread(&hub, &home, later);
    assert!(homes.cmd("note.add", json!({ "page": left.page, "kind": "text", "body": "From Home" })).is_err(), "read by open work, written by its project alone");
    hub.stop().await;
}
