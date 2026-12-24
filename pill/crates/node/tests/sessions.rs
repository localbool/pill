//! Past sessions on the node, against a stand-in hub: a folder indexed where
//! it lies and kept up to date, and a session read in pages. Imported
//! sessions are Memory only: they are never continued.

mod common;

use std::collections::BTreeMap;
use std::path::Path;
use std::time::{Duration, Instant};

use common::*;
use pill_proto::wire::{
    HubFrame, HarnessSettings, ReadSession, SessionPage, SessionRow, SessionShape, Settings, SourceFormat, SourceOrder, SourceState,
};
use serde_json::{Value, json};

const STAND_IN: &str = "mock";
const SOON: Duration = Duration::from_secs(60);

fn write_lines(path: &Path, lines: &[Value]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let body: String = lines.iter().map(|line| format!("{line}\n")).collect();
    std::fs::write(path, body).unwrap();
}

fn open_session(id: &str, title: Option<&str>, first: &str) -> Vec<Value> {
    let mut head = json!({ "pill_session": 1, "id": id, "started_at": "2026-03-04T09:12:00Z", "folder": "/somewhere" });
    if let Some(title) = title {
        head["title"] = json!(title);
    }
    vec![
        head,
        json!({ "from": "person", "text": first }),
        json!({ "from": "agent", "action": "Ran the tests", "tool": "shell", "input": "go test", "output": "FAIL", "failed": true, "kept": { "a": 1 } }),
        json!({ "from": "agent", "text": "The key was [removed]." }),
        json!({ "from": "other", "name": "Reviewer", "text": "Checked." }),
        json!({ "note": "Compacted", "text": "what it went on from" }),
    ]
}

/// The rows the hub holds for a source, by id.
fn rows(hub: &Hub, source: &str) -> BTreeMap<String, SessionRow> {
    hub.seen(|seen| seen.sessions.get(source).map(|rows| rows.iter().map(|(id, row)| (id.clone(), row.clone())).collect()).unwrap_or_default())
}

async fn add_source(hub: &Hub, id: &str, folder: &str, format: SourceFormat) {
    let frame = HubFrame::Source(SourceOrder { id: id.into(), folder: folder.into(), format, remove: false, again: None });
    let applied = hub.order(id, &frame).await;
    assert!(applied.ok, "the source was refused: {:?}", applied.error);
}

async fn ready(hub: &Hub, source: &str, sessions: u64) {
    hub.wait(&format!("{source} ready with {sessions} sessions, and their rows"), SOON, |seen| {
        let held = seen.sessions.get(source).map_or(0, |rows| rows.values().filter(|row| !row.removed).count()) as u64;
        seen.sources
            .iter()
            .rev()
            .find(|state| state.source == source)
            .filter(|state| state.state == SourceState::Ready && state.sessions == sessions && held == sessions)
            .map(|_| ())
    })
    .await;
}

async fn read(hub: &Hub, id: &str, source: &str, session: &str, from: u64, limit: u32) -> SessionPage {
    let frame = HubFrame::ReadSession(ReadSession { id: id.into(), source: source.into(), session: session.into(), from, limit: Some(limit) });
    assert!(hub.send(&frame));
    hub.wait(&format!("page {id}"), SOON, |seen| seen.pages.get(id).cloned()).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_folder_of_open_sessions_is_indexed_kept_up_to_date_and_read_in_pages() {
    let scratch = Scratch::new("open-sessions");
    let folder = scratch.dir.join("history");
    write_lines(&folder.join("a.session.jsonl"), &open_session("a", None, "Why does the gateway log the proxy's address?\nAnd why twice?"));
    write_lines(&folder.join("deep/er/c.session.jsonl"), &open_session("c", Some("A title of its own"), "First."));
    // Two files with one id: the one changed last counts.
    write_lines(&folder.join("old/same.session.jsonl"), &open_session("same", Some("The older one"), "Old."));
    std::thread::sleep(Duration::from_millis(30));
    write_lines(&folder.join("new/same.session.jsonl"), &open_session("same", Some("The newer one"), "New."));
    write_lines(&folder.join("bad.session.jsonl"), &[json!({ "id": "no-version" })]);
    std::fs::write(folder.join("notes.txt"), "not a session").unwrap();
    let source = folder.to_string_lossy().into_owned();

    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("ZERON_MOCK_DELAY_MS", "5")]);
    hub.hellos(1, SOON).await;
    add_source(&hub, "source-1", &source, SourceFormat::Open).await;
    ready(&hub, &source, 3).await;

    let held = rows(&hub, &source);
    assert_eq!(held.keys().cloned().collect::<Vec<_>>(), ["a", "c", "same"]);
    assert_eq!(held["a"].title, "Why does the gateway log the proxy's address?", "no title: the first line of the first message");
    assert!(held["a"].first.ends_with("And why twice?"));
    assert_eq!(held["a"].folder.as_deref(), Some("/somewhere"));
    assert_eq!(held["a"].began, Some(1_772_615_520_000));
    assert_eq!(held["c"].path, "deep/er/c.session.jsonl");
    assert_eq!((held["same"].title.as_str(), held["same"].path.as_str()), ("The newer one", "new/same.session.jsonl"));
    let state = hub.seen(|seen| seen.sources.last().cloned().unwrap());
    assert_eq!((state.found, state.skipped), (5, 1), "{state:?}");
    assert!(state.skipped_why.as_deref().is_some_and(|why| why.contains("bad.session.jsonl")), "{state:?}");

    // A change to one file reaches the hub as that session's row, alone.
    let rows_before = hub.seen(|seen| seen.session_rows.len());
    let changed_at = Instant::now();
    write_lines(&folder.join("a.session.jsonl"), &open_session("a", Some("Named later"), "Why does the gateway log the proxy's address?"));
    let arrived = hub
        .wait("the changed row", SOON, |seen| seen.session_rows.iter().skip(rows_before).find(|(_, _, row)| row.id == "a" && row.title == "Named later").map(|(at, _, _)| *at))
        .await;
    eprintln!("MEASURE a change to one file reached the hub in {} ms", arrived.duration_since(changed_at).as_millis());
    tokio::time::sleep(Duration::from_millis(300)).await;
    let changed: Vec<String> = hub.seen(|seen| seen.session_rows.iter().skip(rows_before).map(|(_, _, row)| row.id.clone()).collect());
    assert!(changed.iter().all(|id| id == "a"), "only the changed session's row is sent: {changed:?}");

    // A session whose file goes is said to be gone; one whose newer copy
    // goes falls back to the older.
    std::fs::remove_file(folder.join("deep/er/c.session.jsonl")).unwrap();
    std::fs::remove_file(folder.join("new/same.session.jsonl")).unwrap();
    hub.wait("c gone and same on its older file", SOON, |seen| {
        let rows = seen.sessions.get(&source)?;
        (rows.get("c")?.removed && rows.get("same")?.title == "The older one").then_some(())
    })
    .await;

    // A session read in pages, in order, with what the format does not name kept.
    let first = read(&hub, "read-1", &source, "a", 0, 2).await;
    assert_eq!((first.error.as_deref(), first.entries.len(), first.next), (None, 2, Some(2)), "{first:?}");
    assert_eq!(first.entries[1].rest["kept"], json!({ "a": 1 }));
    assert!(first.entries[1].failed);
    let second = read(&hub, "read-2", &source, "a", 2, 2).await;
    assert_eq!((second.entries.len(), second.next), (2, Some(4)));
    assert_eq!(second.entries[0].text.as_deref(), Some("The key was [removed]."), "kept as written");
    let last = read(&hub, "read-3", &source, "a", 4, 2).await;
    assert_eq!((last.entries.len(), last.next), (1, None));
    assert_eq!(last.entries[0].note.as_deref(), Some("Compacted"));
    let missing = read(&hub, "read-4", &source, "never-was", 0, 2).await;
    assert!(missing.error.is_some() && missing.entries.is_empty());

    // After a reconnect the hub says what it holds and gets nothing twice.
    let before = hub.seen(|seen| seen.session_rows.len());
    hub.cut();
    hub.hellos(2, SOON).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(hub.seen(|seen| seen.session_rows.len()), before, "rows the hub holds are not sent again");
    // A hub that says it holds nothing gets every row again.
    hub.forget_what_it_holds_at_the_next_hello();
    hub.cut();
    hub.hellos(3, SOON).await;
    hub.wait("every row again", SOON, |seen| (seen.session_rows.len() >= before + 3).then_some(())).await;

    // The index outlives the node: after a restart nothing is read again.
    node.stop();
    let restart = Instant::now();
    let rows_now = hub.seen(|seen| seen.session_rows.len());
    node.start_again(&[("ZERON_MOCK_DELAY_MS", "5")]);
    hub.hellos(4, SOON).await;
    hub.wait("the source ready again", SOON, |seen| {
        seen.sources.iter().rev().find(|state| state.source == source && state.at >= now_ms() - restart.elapsed().as_millis() as i64).filter(|state| state.state == SourceState::Ready).map(|_| ())
    })
    .await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(hub.seen(|seen| seen.session_rows.len()), rows_now, "a restart changes no row");
    assert!(node.log().contains("a source is indexed"));

    // Read again when the hub asks, every file: its rows come again, newer.
    let rows_now = hub.seen(|seen| seen.session_rows.len());
    let again = HubFrame::Source(SourceOrder { id: "source-1:again:1".into(), folder: source.clone(), format: SourceFormat::Open, remove: false, again: Some(true) });
    assert!(hub.order("source-1:again:1", &again).await.ok);
    hub.wait("its rows again", SOON, |seen| (seen.session_rows.len() > rows_now).then_some(())).await;
    assert!(node.log().contains("a source is read again"));

    // A source taken away is read no longer.
    let applied = hub
        .order("source-2", &HubFrame::Source(SourceOrder { id: "source-2".into(), folder: source.clone(), format: SourceFormat::Open, remove: true, again: None }))
        .await;
    assert!(applied.ok);
    let rows_now = hub.seen(|seen| seen.session_rows.len());
    write_lines(&folder.join("z.session.jsonl"), &open_session("z", None, "After."));
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(hub.seen(|seen| seen.session_rows.len()), rows_now);
    hub.seen(|seen| assert!(seen.faults.is_empty(), "{:?}", seen.faults));
    node.stop();
}

/// Every session goes to the hub whole: each row with its session's
/// entries, a long session in parts that follow on, and after a change only
/// the changed session's entries again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_session_goes_to_the_hub_whole_with_its_entries_and_a_long_one_in_parts() {
    let scratch = Scratch::new("whole-sessions");
    let folder = scratch.dir.join("history");
    write_lines(&folder.join("a.session.jsonl"), &open_session("a", None, "Why does the gateway log the proxy's address?"));
    write_lines(&folder.join("b.session.jsonl"), &open_session("b", Some("Tide tables"), "High water at Dover?"));
    // A long one: more than goes in one frame.
    let mut long = vec![json!({ "pill_session": 1, "id": "long", "started_at": "2026-03-04T09:12:00Z" })];
    for n in 0..60 {
        long.push(json!({ "from": if n % 2 == 0 { "person" } else { "agent" }, "text": format!("part {n} {}", "x".repeat(100_000)) }));
    }
    long.push(json!({ "from": "agent", "text": "the lighthouse keeper's last word" }));
    write_lines(&folder.join("long.session.jsonl"), &long);
    // One entry far larger than any frame may be.
    write_lines(
        &folder.join("huge.session.jsonl"),
        &[
            json!({ "pill_session": 1, "id": "huge", "started_at": "2026-03-04T09:12:00Z" }),
            json!({ "from": "person", "text": "attach the dump" }),
            json!({ "from": "agent", "text": "z".repeat(20 << 20), "blob": "y".repeat(20 << 20) }),
            json!({ "from": "agent", "text": "done" }),
        ],
    );
    let source = folder.to_string_lossy().into_owned();

    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("ZERON_MOCK_DELAY_MS", "5")]);
    hub.hellos(1, SOON).await;
    add_source(&hub, "source-1", &source, SourceFormat::Open).await;
    ready(&hub, &source, 4).await;
    let whole = |id: &'static str| {
        let source = source.clone();
        move |seen: &Seen| seen.body(&source, id).filter(|(_, _, done)| *done).map(|(version, entries, _)| (version, entries))
    };
    let (version, entries) = hub.wait("a, whole", SOON, whole("a")).await;
    assert_eq!(version, rows(&hub, &source)["a"].version);
    let texts: Vec<Option<&str>> = entries.iter().map(|entry| entry.text.as_deref()).collect();
    assert_eq!(texts, [Some("Why does the gateway log the proxy's address?"), None, Some("The key was [removed]."), Some("Checked."), Some("what it went on from")]);
    assert_eq!(entries[1].output.as_deref(), Some("FAIL"), "an action goes with what it gave back");
    hub.wait("b, whole", SOON, whole("b")).await;
    let (_, entries) = hub.wait("the long one, whole", SOON, whole("long")).await;
    assert_eq!(entries.len(), 61);
    assert_eq!(entries[60].text.as_deref(), Some("the lighthouse keeper's last word"));
    let parts = hub.seen(|seen| seen.session_bodies.iter().filter(|(_, body)| body.id == "long").count());
    assert!(parts >= 2, "a long session comes in parts: {parts}");
    // Cut to fit: the line stays up, and the rest of the session comes.
    let (_, entries) = hub.wait("the huge one, whole", SOON, whole("huge")).await;
    assert_eq!(entries.len(), 3);
    assert!(entries[1].text.as_deref().unwrap().ends_with("[cut]"));
    assert!(entries[1].rest["pill_cut"].as_str().unwrap().contains("bytes of other fields left out"));
    assert_eq!(entries[2].text.as_deref(), Some("done"));
    assert_eq!(hub.seen(|seen| seen.welcomed.len()), 1, "never cut off");
    hub.seen(|seen| {
        assert_eq!(seen.rows_without_bodies, 0);
        assert!(seen.session_bodies.iter().all(|(_, body)| body.error.is_none()), "{:?}", seen.session_bodies.iter().map(|(_, body)| &body.error).collect::<Vec<_>>());
    });

    // A change: only that session's entries go again.
    let before = hub.seen(|seen| seen.session_bodies.len());
    let mut changed = open_session("b", Some("Tide tables"), "High water at Dover?");
    changed.push(json!({ "from": "agent", "text": "06:14, and low water at 12:30." }));
    write_lines(&folder.join("b.session.jsonl"), &changed);
    hub.wait("b's new entry", SOON, |seen| seen.body(&source, "b").filter(|(_, entries, done)| *done && entries.len() == 6).map(|_| ())).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let again: Vec<pill_proto::wire::SessionBody> = hub.seen(|seen| seen.session_bodies.iter().skip(before).map(|(_, body)| body.clone()).collect());
    assert!(again.iter().all(|body| body.id == "b"), "only the changed session's entries: {again:?}");
    // Only what was added, on from the entries sent before.
    assert_eq!(again.len(), 1, "{again:?}");
    assert!(again[0].base.is_some() && again[0].from == 5 && again[0].entries.len() == 1, "{:?}", again[0]);
    // Written to again and again: sent at most every few seconds.
    let before = hub.seen(|seen| seen.session_bodies.len());
    let started = Instant::now();
    for n in 0..20 {
        changed.push(json!({ "from": "agent", "text": format!("tide {n}") }));
        write_lines(&folder.join("b.session.jsonl"), &changed);
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    hub.wait("b with every tide", SOON, |seen| seen.body(&source, "b").filter(|(_, entries, done)| *done && entries.len() == 26).map(|_| ())).await;
    let sends = hub.seen(|seen| seen.session_bodies.len()) - before;
    assert!(sends <= 2 + started.elapsed().as_secs() as usize / 3, "{sends} sends in {:?}", started.elapsed());

    // A removed session sends a row that says so, with no entries.
    let before = hub.seen(|seen| seen.session_bodies.len());
    std::fs::remove_file(folder.join("a.session.jsonl")).unwrap();
    hub.wait("a, gone", SOON, |seen| seen.sessions.get(&source)?.get("a")?.removed.then_some(())).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(hub.seen(|seen| seen.session_bodies.len()), before);

    // A hub that holds nothing gets every session whole again.
    hub.forget_what_it_holds_at_the_next_hello();
    let before = hub.seen(|seen| seen.session_bodies.len());
    hub.cut();
    hub.hellos(2, SOON).await;
    hub.wait("every session whole again", SOON, |seen| {
        let ids: std::collections::HashSet<&str> = seen.session_bodies.iter().skip(before).filter(|(_, body)| body.done).map(|(_, body)| body.id.as_str()).collect();
        (ids.contains("b") && ids.contains("long")).then_some(())
    })
    .await;

    // A frame lost with the line, and the session written to again before
    // it went: after the reconnect it goes whole, not on from what was lost.
    hub.lose_next_of("b");
    changed.push(json!({ "from": "agent", "text": "lost with the line" }));
    write_lines(&folder.join("b.session.jsonl"), &changed);
    hub.wait("b's entries, lost", SOON, |seen| (seen.lost == 1).then_some(())).await;
    changed.push(json!({ "from": "agent", "text": "written after the loss" }));
    write_lines(&folder.join("b.session.jsonl"), &changed);
    hub.cut();
    hub.hellos(3, SOON).await;
    let (_, entries) = hub
        .wait("b whole after the loss", SOON, |seen| {
            seen.body(&source, "b")
                .filter(|(_, entries, done)| *done && entries.last().and_then(|entry| entry.text.as_deref()) == Some("written after the loss"))
                .map(|(version, entries, _)| (version, entries))
        })
        .await;
    assert_eq!(entries.len(), 28);
    assert_eq!(entries[26].text.as_deref(), Some("lost with the line"));

    // Cut off in the middle of a long session: it is sent again from its
    // start, and comes whole.
    long[1] = json!({ "from": "person", "text": format!("part 0, written again {}", "x".repeat(100_000)) });
    hub.cut_in_parts_of("long");
    write_lines(&folder.join("long.session.jsonl"), &long);
    hub.hellos(4, SOON).await;
    let (_, entries) = hub.wait("the long one again, whole", SOON, |seen| {
        seen.body(&source, "long").filter(|(_, entries, done)| *done && entries[0].text.as_deref().is_some_and(|text| text.starts_with("part 0, written again"))).map(|(version, entries, _)| (version, entries))
    })
    .await;
    assert_eq!(entries.len(), 61);
    let (version, _, _) = hub.seen(|seen| seen.body(&source, "long")).unwrap();
    let starts = hub.seen(|seen| seen.session_bodies.iter().filter(|(_, body)| body.id == "long" && body.version == version && body.from == 0).count());
    assert_eq!(starts, 2, "sent again from its start after the cut");
    hub.seen(|seen| assert!(seen.faults.is_empty(), "{:?}", seen.faults));
    node.stop();
}

fn digest(path: &Path) -> (Vec<u8>, Option<std::time::SystemTime>) {
    (std::fs::read(path).unwrap(), std::fs::metadata(path).unwrap().modified().ok())
}

/// A stand-in for a harness that keeps its sessions to itself: one JSON file
/// a session in its store, which only its own commands read and write.
/// Every run is noted in `runs.log` beside the store.
const KEEPER: &str = r#"
import json, os, sys
store, what = sys.argv[1], sys.argv[2]
with open(os.path.join(os.path.dirname(store), "runs.log"), "a") as log:
    log.write(" ".join(sys.argv[2:]) + "\n")
def path(id): return os.path.join(store, id + ".json")
if what == "list":
    docs = [json.load(open(os.path.join(store, name))) for name in os.listdir(store)]
    docs.sort(key=lambda doc: -doc["info"]["time"]["updated"])
    docs = docs[: int(sys.argv[3])]
    if docs:
        print(json.dumps([{"id": d["info"]["id"], "title": d["info"]["title"], "updated": d["info"]["time"]["updated"],
                           "created": d["info"]["time"]["created"], "directory": d["info"]["directory"]} for d in docs]))
elif what == "export":
    if not os.path.exists(path(sys.argv[3])):
        sys.exit("no session " + sys.argv[3])
    sys.stderr.write("Printing " + sys.argv[3] + "\n")
    sys.stdout.write(open(path(sys.argv[3])).read())
elif what == "import":
    doc = json.load(open(sys.argv[3]))
    if os.path.exists(path(doc["info"]["id"])):
        sys.exit("the session is there already")
    doc["info"]["directory"] = os.getcwd()
    json.dump(doc, open(path(doc["info"]["id"]), "w"))
    print("Taken in: " + doc["info"]["id"])
elif what == "delete":
    os.remove(path(sys.argv[3]))
"#;

fn kept_session(id: &str, folder: &Path, updated: i64, said: &[(&str, &str)]) -> Value {
    let messages: Vec<Value> = said
        .iter()
        .enumerate()
        .map(|(n, (role, text))| {
            let message = format!("msg_{:04}aaaa", n + 1);
            json!({ "info": { "id": message, "sessionID": id, "role": role, "time": { "created": 1_763_500_000_000i64 + n as i64 } },
                    "parts": [{ "id": format!("prt_{:04}bbbb", n + 1), "messageID": message, "sessionID": id, "type": "text", "text": text }] })
        })
        .collect();
    json!({ "info": { "id": id, "title": format!("Notes from {}", updated / 1_000), "directory": folder, "time": { "created": 1_763_500_000_000i64, "updated": updated } },
            "messages": messages })
}

fn keeper_shape(keeper: &Path, store: &Path, home: &Path) -> SessionShape {
    let run = |words: &[&str]| -> Vec<String> {
        let mut all = vec!["python3".to_owned(), "-I".to_owned(), keeper.to_string_lossy().into_owned(), store.to_string_lossy().into_owned()];
        all.extend(words.iter().map(|word| word.to_string()));
        all
    };
    serde_json::from_value(json!({
        "folder": home,
        "at": "/info/time/created",
        "folder_at": [{ "at": "/info/directory" }],
        "title_at": [{ "at": "/info/title" }],
        "lines": [
            { "when": { "/info/role": "user" }, "each": "/parts", "parts": [{ "when": { "/type": "text" }, "entry": { "from": "person", "text": "/text" } }] },
            { "when": { "/info/role": "assistant" }, "each": "/parts", "parts": [{ "when": { "/type": "text" }, "entry": { "from": "agent", "text": "/text" } }] }
        ],
        "commands": {
            "list": run(&["list", "{count}"]),
            "id_at": "/id", "title_at": "/title", "began_at": "/created", "changed_at": "/updated", "folder_at": "/directory",
            "read": run(&["export", "{id}"]),
            "lines_at": "/messages",
            "every_s": 1,
            "import": run(&["import", "{file}"]),
            "fresh_ids": { "prefixes": ["ses_", "msg_", "prt_"], "keep": 4 },
            "delete": run(&["delete", "{id}"])
        }
    }))
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_harness_that_keeps_its_sessions_to_itself_is_read_through_its_own_commands() {
    let scratch = Scratch::new("kept-to-itself");
    let home = scratch.dir.join("listed-home");
    let store = scratch.dir.join("keeper/store");
    let work = scratch.dir.join("work");
    let elsewhere = scratch.dir.join("elsewhere");
    for dir in [&home, &store, &work, &elsewhere] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let keeper = scratch.dir.join("keeper/keeper.py");
    std::fs::write(&keeper, KEEPER).unwrap();
    let runs = || std::fs::read_to_string(scratch.dir.join("keeper/runs.log")).unwrap_or_default();
    let old = "ses_0001aaaa";
    let original = store.join(format!("{old}.json"));
    std::fs::write(&original, kept_session(old, &work, 1_763_500_010_000, &[("user", "Remember the word kestrel."), ("assistant", "Noted.")]).to_string()).unwrap();
    std::fs::write(store.join("ses_0002aaaa.json"), kept_session("ses_0002aaaa", &elsewhere, 1_763_500_020_000, &[("user", "Hello.")]).to_string()).unwrap();
    let before = digest(&original);
    let source = home.to_string_lossy().into_owned();

    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("ZERON_MOCK_DELAY_MS", "5")]);
    hub.hellos(1, SOON).await;
    let settings = Settings {
        id: "settings-1".into(),
        // A copy is taken into the harness's own home in the node's: it names one.
        harnesses: vec![HarnessSettings {
            harness: STAND_IN.into(),
            sessions: Some(keeper_shape(&keeper, &store, &home)),
            home: Some(pill_proto::wire::HarnessHome::default()),
            ..HarnessSettings::default()
        }],
        ..Settings::default()
    };
    assert!(hub.order("settings-1", &HubFrame::Settings(settings)).await.ok);
    add_source(&hub, "source-1", &source, SourceFormat::Harness { harness: STAND_IN.into() }).await;
    ready(&hub, &source, 2).await;
    let row = rows(&hub, &source)[old].clone();
    assert_eq!((row.title.as_str(), row.first.as_str()), ("Notes from 1763500010", "Remember the word kestrel."));
    assert_eq!(row.folder.as_deref(), Some(work.to_string_lossy().as_ref()));
    assert_eq!(row.changed, 1_763_500_010_000);

    // Read in pages, through the harness's own command.
    let page = read(&hub, "read-1", &source, old, 0, 1).await;
    assert_eq!((page.entries.len(), page.next, page.error.as_deref()), (1, Some(1), None));
    assert_eq!(page.entries[0].text.as_deref(), Some("Remember the word kestrel."));
    let page = read(&hub, "read-2", &source, old, 1, 10).await;
    assert_eq!((page.entries[0].text.as_deref(), page.next), (Some("Noted."), None));

    // A look costs one run of the list while nothing changes: each session
    // is read again only when its time of last change moves.
    let exports = |log: &str, id: &str| log.lines().filter(|line| *line == format!("export {id}")).count();
    let had = runs();
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    let now = runs();
    let looked: Vec<&str> = now[had.len()..].lines().collect();
    assert!(!looked.is_empty() && looked.iter().all(|line| line.starts_with("list ")), "{looked:?}");
    std::fs::write(
        store.join("ses_0002aaaa.json"),
        kept_session("ses_0002aaaa", &elsewhere, 1_763_500_030_000, &[("user", "Hello."), ("assistant", "Hi."), ("user", "Again.")]).to_string(),
    )
    .unwrap();
    hub.wait("the changed session's row", SOON, |seen| seen.sessions.get(&source)?.get("ses_0002aaaa").filter(|row| row.changed == 1_763_500_030_000).map(|_| ())).await;
    assert_eq!(exports(&runs(), old), exports(&had, old), "the session that did not change was not read again");
    // A session the harness no longer lists goes from the index.
    std::fs::remove_file(store.join("ses_0002aaaa.json")).unwrap();
    ready(&hub, &source, 1).await;

    // Imported sessions are Memory only: read, never continued. The
    // person's own store is never written.
    assert_eq!(digest(&original), before, "the session read is unchanged");
    hub.seen(|seen| assert!(seen.faults.is_empty(), "{:?}", seen.faults));
    node.stop();
}

/// Index sources made beforehand and say how long it took, how much the
/// node holds, and how soon a change reaches the hub. The sources and the
/// harnesses' shapes are named in a file given by `PILL_SESSIONS_MEASURE`:
/// `{"sources": [{"folder", "format"}], "harnesses": [harness settings], "change": n}`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "reads sources made beforehand: set PILL_SESSIONS_MEASURE and ask for it"]
async fn indexing_measured() {
    let Ok(plan) = std::env::var("PILL_SESSIONS_MEASURE") else {
        return;
    };
    let plan: Value = serde_json::from_str(&std::fs::read_to_string(plan).unwrap()).unwrap();
    let scratch = Scratch::new("sessions-measure");
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    let rss = |pid: u32| -> u64 {
        std::fs::read_to_string(format!("/proc/{pid}/status"))
            .unwrap_or_default()
            .lines()
            .find_map(|line| line.strip_prefix("VmRSS:").and_then(|rest| rest.trim().trim_end_matches(" kB").trim().parse().ok()))
            .unwrap_or(0)
    };
    tokio::time::sleep(Duration::from_secs(2)).await;
    let rss_before = rss(node.pid());
    let harnesses: Vec<HarnessSettings> = serde_json::from_value(plan["harnesses"].clone()).unwrap();
    assert!(hub.order("settings-1", &HubFrame::Settings(Settings { id: "settings-1".into(), harnesses, ..Settings::default() })).await.ok);
    let changes = plan["change"].as_u64().unwrap_or(20);
    for (n, entry) in plan["sources"].as_array().unwrap().iter().enumerate() {
        let folder = entry["folder"].as_str().unwrap().to_owned();
        let format: SourceFormat = serde_json::from_value(entry["format"].clone()).unwrap();
        let expect = entry["sessions"].as_u64().unwrap();
        let started = Instant::now();
        add_source(&hub, &format!("source-{n}"), &folder, format).await;
        hub.wait(&format!("{folder} ready"), Duration::from_secs(600), |seen| {
            seen.sources.iter().rev().find(|state| state.source == folder).filter(|state| state.state == SourceState::Ready && state.sessions >= expect).map(|_| ())
        })
        .await;
        let indexed = started.elapsed();
        hub.wait("every row at the hub", Duration::from_secs(120), |seen| (seen.sessions.get(&folder).map_or(0, |rows| rows.len()) as u64 >= expect).then_some(())).await;
        let all_rows = started.elapsed();
        eprintln!(
            "MEASURE {folder}: {expect} sessions indexed from cold in {} ms; every row at the hub in {} ms; node memory {} MB -> {} MB",
            indexed.as_millis(),
            all_rows.as_millis(),
            rss_before / 1024,
            rss(node.pid()) / 1024
        );
        // A change to one file, again and again: the time to its row.
        let files: Vec<SessionRow> = hub.seen(|seen| seen.sessions[&folder].values().take(changes as usize).cloned().collect());
        let mut delays = Vec::new();
        for row in files {
            let path = Path::new(&folder).join(&row.path);
            let before = hub.seen(|seen| seen.session_rows.len());
            let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
            let at = Instant::now();
            std::io::Write::write_all(&mut file, b"{\"note\":\"touched\"}\n").unwrap();
            drop(file);
            let arrived = hub
                .wait("the touched row", SOON, |seen| seen.session_rows.iter().skip(before).find(|(_, _, seen_row)| seen_row.id == row.id).map(|(when, _, _)| *when))
                .await;
            delays.push(arrived.duration_since(at).as_secs_f64() * 1000.0);
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        delays.sort_by(f64::total_cmp);
        if !delays.is_empty() {
            eprintln!(
                "MEASURE {folder}: a change to one file reached the hub in {:.1} ms at the median, {:.1} ms at most ({} changes)",
                delays[delays.len() / 2],
                delays[delays.len() - 1],
                delays.len()
            );
        }
    }
    // What setup offers: each harness's folder counted, not read.
    let looked = Instant::now();
    assert!(hub.send(&HubFrame::LookAround(pill_proto::wire::LookAround { id: "look-measure".into(), ..Default::default() })));
    let found = hub.wait("found", Duration::from_secs(300), |seen| seen.found.get("look-measure").cloned()).await;
    for harness in found.harnesses.iter().filter(|harness| harness.sessions.is_some()) {
        let folder = harness.sessions.as_ref().unwrap();
        eprintln!("MEASURE look around: {} has {} sessions in {} ({} MB), counted in {} ms", harness.harness, folder.count, folder.folder, folder.bytes / 1_000_000, looked.elapsed().as_millis());
    }
    let index = std::fs::metadata(node.data.join("sessions.sqlite3")).map(|meta| meta.len()).unwrap_or(0);
    eprintln!("MEASURE node memory at the end {} MB; the index file {} MB", rss(node.pid()) / 1024, index / 1_000_000);
    node.stop();
}
