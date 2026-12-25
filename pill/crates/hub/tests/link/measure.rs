//! Measurements, not tests: they print what they find and fail only when
//! something is lost.
//!
//! The hub runs as a process, on a store filled to the size the product is
//! meant for. Stand-in nodes dial it the way a node does and stream the
//! pieces of running turns: at the pace a node sends streamed text, and as
//! fast as the line takes them.
//!
//! Skipped unless asked for, and meant for a release build.
//!
//! Unix only: it measures the hub's process from `/proc`.
#![cfg(unix)]

use crate::common;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{EntryFrame, HubFrame, NodeFrame, TurnOutcome};
use pill_proto::{IdGen, NodeId, ThreadId};
use serde_json::{json, Value};

const THREADS_ON_DISK: usize = 5_000;
const PIECES_EACH: u64 = 400;
const RUNNING: usize = 300;
const NODES: usize = 10;

/// What the stand-in nodes saw, together.
#[derive(Default)]
struct Seen {
    /// From a piece being sent to its acknowledgement being read, in
    /// microseconds.
    waits: Vec<u64>,
    sent: u64,
    acknowledged: u64,
    turns_begun: u64,
    turns_ended: u64,
    /// Turns the hub sent a second time.
    repeated: u64,
    /// When the first and the last piece of streamed text were sent.
    first: Option<Instant>,
    last: Option<Instant>,
}

struct Stream {
    next: u64,
    left: u64,
    /// Sent and not yet acknowledged: the piece's number and when it left.
    out: VecDeque<(u64, Instant)>,
    block: u64,
}

/// A node that streams. Each turn it is given is `pieces` pieces of text,
/// one every `every` for each running thread, or as fast as the line takes
/// them when `every` is nothing.
async fn stream(mut node: StandIn, pieces: u64, every: Duration, seen: Arc<Mutex<Seen>>, stop: tokio::sync::watch::Receiver<bool>) {
    let mut threads: HashMap<ThreadId, Stream> = HashMap::new();
    // A node does a frame once, however often it is sent.
    let mut done: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut tick = tokio::time::interval(every.max(Duration::from_millis(1)));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Burst);
    let flood = every.is_zero();
    loop {
        if *stop.borrow() {
            break;
        }
        tokio::select! {
            biased;
            frame = node.next(Duration::from_millis(if flood { 1 } else { 500 })) => match frame {
                Ok(HubFrame::CreateThread(create)) => node.applied(&create.id).await,
                Ok(HubFrame::Settings(settings)) => node.applied(&settings.id).await,
                Ok(HubFrame::StartTurn(turn)) => {
                    node.applied(&turn.id).await;
                    if !done.insert(turn.id.clone()) {
                        seen.lock().unwrap().repeated += 1;
                        continue;
                    }
                    let stream = threads.entry(turn.thread.clone()).or_insert(Stream { next: 1, left: 0, out: VecDeque::new(), block: 0 });
                    let said = EntryFrame {
                        entry: Some(EntryBody::Message { from: turn.message.from.clone(), text: turn.message.text.clone(), mentions: Vec::new(), files: Vec::new(), via: None, in_app: false, via_from: None, sender_name: None, attached: None }),
                        ..text_piece(&turn.thread, stream.next, stream.block + 1, false, "")
                    };
                    node.feed(&NodeFrame::Entry(said)).await;
                    node.feed(&NodeFrame::Entry(mark_piece(&turn.thread, stream.next + 1, started()))).await;
                    node.flush().await;
                    stream.next += 2;
                    stream.block += 2;
                    stream.left = pieces;
                    seen.lock().unwrap().turns_begun += 1;
                }
                Ok(HubFrame::Ack(ack)) => {
                    let now = Instant::now();
                    if let Some(stream) = threads.get_mut(&ack.thread) {
                        let mut seen = seen.lock().unwrap();
                        while stream.out.front().is_some_and(|(seq, _)| *seq <= ack.seq) {
                            let (_, left_at) = stream.out.pop_front().unwrap();
                            seen.waits.push(now.duration_since(left_at).as_micros() as u64);
                            seen.acknowledged += 1;
                        }
                    }
                }
                Ok(_) => {}
                Err(why) if why.starts_with("closed") => break,
                Err(_) => {}
            },
            _ = tick.tick(), if !flood => send_round(&mut node, &mut threads, &seen).await,
        }
        if flood {
            send_round(&mut node, &mut threads, &seen).await;
        }
    }
    node.close().await;
}

/// One piece for every thread with a turn running.
async fn send_round(node: &mut StandIn, threads: &mut HashMap<ThreadId, Stream>, seen: &Arc<Mutex<Seen>>) {
    let mut sent = 0;
    let mut ended = 0;
    for (thread, stream) in threads.iter_mut() {
        if stream.left == 0 {
            continue;
        }
        stream.left -= 1;
        let last = stream.left == 0;
        let piece = text_piece(thread, stream.next, stream.block, !last, "a few words of an answer, ");
        stream.out.push_back((stream.next, Instant::now()));
        node.feed(&NodeFrame::Entry(piece)).await;
        stream.next += 1;
        sent += 1;
        if last {
            node.feed(&NodeFrame::Entry(mark_piece(thread, stream.next, ended_mark()))).await;
            stream.next += 1;
            ended += 1;
        }
    }
    if sent > 0 {
        node.flush().await;
        let mut seen = seen.lock().unwrap();
        let now = Instant::now();
        seen.first.get_or_insert(now);
        seen.last = Some(now);
        seen.sent += sent;
        seen.turns_ended += ended;
    }
}

fn ended_mark() -> pill_proto::wire::TurnMark {
    ended(TurnOutcome::Completed)
}

fn at(sorted: &[u64], part: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    sorted[((sorted.len() - 1) as f64 * part).round() as usize] as f64 / 1000.0
}

/// Streams one turn in each of `RUNNING` threads over `NODES` nodes and
/// prints what it cost.
async fn streaming(hub: &HubProcess, nodes: &[(String, String)], name: &str, pieces: u64, every: Duration) {
    let mut client = hub.client();
    let (project, _) = client.project_with(&format!("Streams, {name}"), json!({ "harness": "a-harness" }));
    let threads: Vec<String> = (0..RUNNING)
        .map(|n| client.created("thread.create", json!({ "title": format!("{name} {n}"), "project": project, "harness": "a-harness" })))
        .collect();
    let seen = Arc::new(Mutex::new(Seen::default()));
    let (stop, stopped) = tokio::sync::watch::channel(false);
    let mut tasks = Vec::new();
    for (id, key) in nodes {
        let (node, _) = StandIn::welcomed(&hub.address(), id, key).await;
        tasks.push(tokio::spawn(stream(node, pieces, every, seen.clone(), stopped.clone())));
    }
    let before = client.get("status", json!({}))["transcripts"].clone();
    let (_, _, cpu_before) = footprint(hub.pid());
    let began = Instant::now();
    for thread in &threads {
        client.done("thread.send", json!({ "thread": thread, "text": "Say a great deal" }));
    }
    let sent_in = began.elapsed();

    // While it streams: the hub's memory, open files and processor time.
    let total = RUNNING as u64 * pieces;
    let mut most_rss = 0;
    let mut most_files = 0;
    let mut most_running = 0;
    let deadline = Instant::now() + Duration::from_secs(600);
    loop {
        let (rss, files, _) = footprint(hub.pid());
        most_rss = most_rss.max(rss);
        most_files = most_files.max(files);
        let done = seen.lock().unwrap().acknowledged;
        if done >= total {
            break;
        }
        assert!(Instant::now() < deadline, "{name}: {done} of {total} pieces acknowledged after ten minutes");
        tokio::time::sleep(Duration::from_millis(200)).await;
        if most_running < RUNNING {
            let rows = tokio::task::block_in_place(|| client.get("rows", json!({ "kind": "thread" })));
            most_running = most_running.max(rows.as_array().unwrap().iter().filter(|row| row["row"]["state"] == "running").count());
        }
    }
    let streamed = {
        let seen = seen.lock().unwrap();
        seen.last.unwrap().duration_since(seen.first.unwrap())
    };
    let took = began.elapsed();
    let (_, _, cpu_after) = footprint(hub.pid());
    // Every turn's end reaches the record.
    tokio::task::block_in_place(|| {
        wait("every turn's end in the record", Duration::from_secs(120), || {
            let rows = client.get("rows", json!({ "kind": "thread" }));
            (rows.as_array().unwrap().iter().filter(|row| row["row"]["state"] == "running").count() == 0).then_some(())
        })
    });
    let after = client.get("status", json!({}))["transcripts"].clone();
    let _ = stop.send(true);
    for task in tasks {
        let _ = task.await;
    }

    let seen = seen.lock().unwrap();
    let mut waits = seen.waits.clone();
    waits.sort_unstable();
    let count = |name: &str| after[name].as_u64().unwrap() - before[name].as_u64().unwrap();
    let written = count("written");
    let writes = count("writes");
    assert_eq!(seen.turns_begun, RUNNING as u64, "{name}: every thread was given its turn");
    assert_eq!(seen.repeated, 0, "{name}: no turn was sent twice on one connection");
    assert_eq!(written, total + 3 * RUNNING as u64, "{name}: every piece was written once");
    assert_eq!((count("gaps"), count("repeats"), count("failed_writes")), (0, 0, 0), "{name}");
    // Nothing lost: one thread's list, read back whole.
    let list = tokio::task::block_in_place(|| client.list(&threads[RUNNING / 2]));
    assert_whole(&list);
    assert_eq!(list.len() as u64, pieces + 3);

    let secs = streamed.as_secs_f64().max(0.001);
    println!("--- {name}: {RUNNING} threads over {} nodes, {pieces} pieces each ---", nodes.len());
    println!("  the {RUNNING} messages were sent through the command socket in {sent_in:?}; at most {most_running} rows running at once");
    println!("  pieces taken in and safely written: {written} in {writes} writes, {:.1} writes a second, {:.0} pieces a write", writes as f64 / took.as_secs_f64(), written as f64 / writes.max(1) as f64);
    println!("  pieces a second while streaming: {:.0} (streamed for {streamed:.2?})", total as f64 / secs);
    println!(
        "  from a piece leaving a node to its acknowledgement: median {:.1} ms, 90th {:.1} ms, 99th {:.1} ms, most {:.1} ms ({} pieces)",
        at(&waits, 0.5),
        at(&waits, 0.9),
        at(&waits, 0.99),
        at(&waits, 1.0),
        waits.len()
    );
    println!("  the longest write took {:.1} ms; the largest held {} pieces", after["longest_write_us"].as_f64().unwrap() / 1000.0, after["largest_write"]);
    println!(
        "  the hub: {:.0} MB resident at most, {most_files} open files at most, {:.0}% of one processor ({} ms of processor time in {took:.1?})",
        most_rss as f64 / 1024.0,
        (cpu_after - cpu_before) as f64 / took.as_millis() as f64 * 100.0,
        cpu_after - cpu_before
    );
}

fn folder_size(dir: &std::path::Path) -> u64 {
    std::fs::read_dir(dir).map(|entries| entries.filter_map(Result::ok).filter_map(|entry| entry.metadata().ok()).map(|meta| meta.len()).sum()).unwrap_or(0)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "a measurement: run it by name, in a release build"]
async fn the_hub_at_the_size_it_is_meant_for() {
    let scratch = Scratch::new("measure");
    let group_ms = std::env::var("MEASURE_GROUP_MS").unwrap_or_else(|_| "50".into());
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_GROUP_MS", group_ms.as_str())]);
    println!("=== the hub, with writes at least {group_ms} ms apart ===");
    let (holder, holder_key) = hub.pair("holds five thousand");
    let nodes: Vec<(String, String)> = (0..NODES).map(|n| hub.pair(&format!("machine {n}"))).collect();

    // Five thousand threads in the record, through the command socket.
    let mut client = hub.client();
    client.harness("a-harness");
    let began = Instant::now();
    let threads: Vec<ThreadId> = (0..THREADS_ON_DISK)
        .map(|n| thread_id(&client.created("thread.create", json!({ "title": format!("Thread {n}"), "harness": "a-harness" }))))
        .collect();
    let made_in = began.elapsed();
    println!(
        "{THREADS_ON_DISK} threads made through the command socket, one command at a time, in {made_in:.2?}: {:.0} commands a second",
        THREADS_ON_DISK as f64 / made_in.as_secs_f64()
    );
    drop(client);

    // Two million pieces on disk: each thread one long turn, all on one node.
    hub.stop();
    let began = Instant::now();
    let holder_id = NodeId::parse(&holder).unwrap();
    let path = hub.data.join("transcripts.db");
    let filled = tokio::task::spawn_blocking(move || pill_hub::transcripts::seed(&path, &holder_id, &threads, PIECES_EACH, now_ms())).await.unwrap().unwrap();
    println!(
        "{filled} pieces put on disk in {:.1?}; the hub's folder is {:.0} MB",
        began.elapsed(),
        folder_size(&hub.data) as f64 / 1_048_576.0
    );
    assert_eq!(filled, THREADS_ON_DISK as u64 * PIECES_EACH);

    // Start time, and the time until a node that dials from the first
    // moment is welcomed. Three times: the first reads a cold file.
    for round in 1..=3 {
        let address = hub.address();
        let (id, key) = (holder.clone(), holder_key.clone());
        let began = Instant::now();
        let dialling = tokio::spawn(async move {
            loop {
                if tokio::net::TcpStream::connect(address.trim_start_matches("ws://")).await.is_ok() {
                    let (node, have) = StandIn::welcomed(&address, &id, &key).await;
                    return (node, have.len(), Instant::now());
                }
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        });
        tokio::task::block_in_place(|| hub.start_again());
        let up = began.elapsed();
        let (node, told, welcomed) = dialling.await.unwrap();
        let mut client = hub.client();
        let answered = began.elapsed();
        let listed = client.get("nodes", json!({}));
        let row = listed["nodes"].as_array().unwrap().iter().find(|row| row["id"] == holder.as_str()).unwrap().clone();
        let (rss, files, cpu) = footprint(hub.pid());
        println!("--- start {round}, with {THREADS_ON_DISK} threads and {filled} pieces on disk ---");
        println!("  the command socket answered {up:.1?} after the hub was started (looked for every 25 ms)");
        println!("  the first node was welcomed {:.1?} after the hub was started", welcomed.duration_since(began));
        println!(
            "  its welcome named {told} threads: {} bytes, {:.1} ms from its hello being read to the welcome being written",
            row["welcome_bytes"],
            row["welcome_us"].as_f64().unwrap() / 1000.0
        );
        println!("  the hub just started: {:.0} MB resident, {files} open files, {cpu} ms of processor time; first query answered by {answered:.1?}", rss as f64 / 1024.0);
        assert_eq!(told, THREADS_ON_DISK, "the welcome names every thread the node holds");
        // Reading back: the thread index and one thread's list.
        let began = Instant::now();
        let rows = client.get("rows", json!({ "kind": "thread" }));
        let index = began.elapsed();
        let began = Instant::now();
        let some = rows[THREADS_ON_DISK / 2]["row"]["id"].as_str().unwrap().to_owned();
        let list = client.list(&some);
        println!("  every thread's row read in {index:.1?} ({} rows); one thread's {} pieces read in {:.1?}", rows.as_array().unwrap().len(), list.len(), began.elapsed());
        assert_whole(&list);
        assert_eq!(list.len() as u64, PIECES_EACH);
        node.close().await;
        if round < 3 {
            drop(client);
            hub.stop();
        }
    }

    // Three hundred threads streaming, on top of all that.
    // At the pace a node sends streamed text: a piece every 50 ms a thread.
    streaming(&hub, &nodes, "paced", 300, Duration::from_millis(50)).await;
    // As fast as the lines take them.
    streaming(&hub, &nodes, "flood", 2_000, Duration::ZERO).await;

    let (rss, files, _) = footprint(hub.pid());
    println!("--- afterwards ---");
    println!("  the hub: {:.0} MB resident, {files} open files; its folder is {:.0} MB", rss as f64 / 1024.0, folder_size(&hub.data) as f64 / 1_048_576.0);
    let _: Value = hub.cli(&["get", "status"]);
    let _ = IdGen::new();
}

/// A field of a process's `/proc/<pid>/status` said in kilobytes.
fn status_kb(pid: u32, name: &str) -> Option<u64> {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
    status.lines().find_map(|line| line.strip_prefix(name))?.split_whitespace().next()?.parse().ok()
}

/// The hub's memory as the system counts it: resident in all, what of it
/// is the hub's own (anonymous), and the most it ever held.
fn memory(pid: u32) -> String {
    let field = |name: &str| status_kb(pid, name).map_or_else(|| "?".into(), |kb| format!("{:.0} MB", kb as f64 / 1024.0));
    format!(
        "resident {}, of it anonymous {} and files {}; at most {}; {} threads",
        field("VmRSS:"),
        field("RssAnon:"),
        field("RssFile:"),
        field("VmHWM:"),
        status_kb(pid, "Threads:").map_or_else(|| "?".into(), |n| n.to_string())
    )
}

/// The most a process held while it was looked at, every 5 ms: of its own
/// (anonymous), and resident in all, in kilobytes.
struct Most {
    seen: Arc<[AtomicU64; 2]>,
    done: Arc<AtomicBool>,
    looking: std::thread::JoinHandle<()>,
}

impl Most {
    /// Looks at `pid` until told to end, or it is gone.
    fn of(pid: u32) -> Most {
        let (seen, done) = (Arc::new([AtomicU64::new(0), AtomicU64::new(0)]), Arc::new(AtomicBool::new(false)));
        let looking = std::thread::spawn({
            let (seen, done) = (seen.clone(), done.clone());
            move || {
                while let (false, Some(anon), Some(rss)) = (done.load(Ordering::Relaxed), status_kb(pid, "RssAnon:"), status_kb(pid, "VmRSS:")) {
                    seen[0].fetch_max(anon, Ordering::Relaxed);
                    seen[1].fetch_max(rss, Ordering::Relaxed);
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
        });
        Most { seen, done, looking }
    }

    fn end(self) -> [u64; 2] {
        self.done.store(true, Ordering::Relaxed);
        self.looking.join().unwrap();
        [self.seen[0].load(Ordering::Relaxed), self.seen[1].load(Ordering::Relaxed)]
    }
}

/// What the hub keeps after a flood, and for how long. The hub can be
/// given more settings for it in `MEASURE_HUB_ENV`, as `NAME=value,...`,
/// and `MEASURE_EVERY_MS` streams at that pace instead of a flood.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "a measurement: run it by name, in a release build"]
async fn what_the_hub_keeps_after_a_flood() {
    let scratch = Scratch::new("flood");
    let given = std::env::var("MEASURE_HUB_ENV").unwrap_or_default();
    let mut env: Vec<(String, String)> = vec![("PILL_HUB_GROUP_MS".into(), "50".into())];
    env.extend(given.split(',').filter_map(|pair| pair.split_once('=')).map(|(name, value)| (name.to_owned(), value.to_owned())));
    let env_refs: Vec<(&str, &str)> = env.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
    let hub = HubProcess::start(&scratch.dir, &env_refs);
    let every = std::env::var("MEASURE_EVERY_MS").ok().and_then(|ms| ms.parse().ok()).unwrap_or(0);
    let kind = if every == 0 { "flood" } else { "paced" };
    println!("=== {kind}, the hub given {given:?} ===");
    let nodes: Vec<(String, String)> = (0..NODES).map(|n| hub.pair(&format!("machine {n}"))).collect();
    hub.client().harness("a-harness");
    println!("  started: {}", memory(hub.pid()));
    // Or at the pace a node sends streamed text, when asked.
    let pieces = if every == 0 { 2_000 } else { 300 };
    streaming(&hub, &nodes, kind, pieces, Duration::from_millis(every)).await;
    for after in [0u64, 5, 20] {
        tokio::time::sleep(Duration::from_secs(after.saturating_sub(if after == 20 { 5 } else { 0 }))).await;
        println!("  {after} s after the {kind}: {}", memory(hub.pid()));
    }
}

const PROVIDERS: usize = 4;
const STARTS: usize = 64;
const PROGRAM_MIB: usize = 122;

/// A stand-in provider whose sandboxes have no `pill-node`: the hub sends
/// each its own. Of what is sent, only how much came is kept, and a push
/// whose parts are not the size said is noted in `lost`. One given its
/// `pill-node` never comes up while this is measured.
const BARE: &str = r##"#!/bin/sh
here=${0%/*}; c="$1"; shift
case "$c" in
describe) echo '{"api":1,"name":"Bare","create":["project","ttl","inbound","isolated"],"fields":{"live_sandboxes":true,"stop_action":true},"capabilities":{"endpoint":true,"resume":true}}' ;;
create) id="sb-$$"; mkdir "$here/$id"; echo "{\"id\":\"$id\",\"state\":\"running\"}" ;;
status) echo "{\"id\":\"$2\",\"state\":\"running\"}" ;;
exec) box="$here/$2"; shift 2
  case "$3" in
  *sandbox-secret*) cat > /dev/null
    if [ -f "$box/pushed" ]; then exec sleep 50; fi
    echo "pill-node is not installed in this sandbox" >&2; exit 127 ;;
  *"uname -s"*) printf 'os=Linux\narch=x86_64\ngzip=1\nbase64=1\n' ;;
  *sha256sum*) size=0; n=0
    while [ "$n" -lt "$8" ]; do size=$((size + $(cat "$box/$n"))); n=$((n + 1)); done
    if [ "$size" -ne "$7" ]; then echo "$box: $size of $7" >> "$here/lost"; exit 3; fi
    : > "$box/pushed"; echo "$7" >> "$here/pushes" ;;
  *"base64 -d"*) base64 -d | wc -c > "$box/$5"; sleep 0.05 ;;
  *) cat > /dev/null ;;
  esac ;;
list) echo '{"sandboxes":[],"next":null}' ;;
stop|destroy) echo "{\"id\":\"$2\",\"state\":\"stopped\"}" ;;
*) echo '{"error":{"code":"unsupported","message":"no"}}'; exit 3 ;;
esac
"##;

/// A stand-in `pill-node` of [`PROGRAM_MIB`], compressing to about two
/// fifths of that, as the real one does.
fn program() -> Vec<u8> {
    let mut bytes = b"#!/bin/sh\nexit 0\n".to_vec();
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    while bytes.len() < PROGRAM_MIB << 20 {
        for word in 0..1024 {
            if word < 410 {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
            }
            bytes.extend_from_slice(&seed.to_le_bytes());
        }
    }
    bytes
}

/// What the hub holds while many sandboxes with no `pill-node` start at
/// once, each sent one: [`STARTS`] over [`PROVIDERS`] providers, as many
/// pushes at once as the hub allows. `MEASURE_PUSH_GROWTH_MOST_MB` fails it
/// when the hub's own memory grew by more.
#[test]
#[ignore = "a measurement: run it by name, in a release build"]
fn what_the_hub_holds_while_it_sends_pill_node_to_many_sandboxes() {
    use std::os::unix::fs::PermissionsExt;
    let scratch = Scratch::new("pushes");
    let bin = scratch.dir.join("pill-node-to-send");
    std::fs::write(&bin, program()).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_SANDBOX_NODE_BIN", bin.to_str().unwrap()), ("PILL_HUB_SANDBOX_WARM_BASES", "0")]);
    let mut client = hub.client();
    client.harness("a-harness");
    let heres: Vec<std::path::PathBuf> = (0..PROVIDERS).map(|n| scratch.dir.join(format!("provider-{n}"))).collect();
    for (n, here) in heres.iter().enumerate() {
        std::fs::create_dir_all(here).unwrap();
        let plugin = here.join("pill-sandbox-bare");
        std::fs::write(&plugin, BARE).unwrap();
        std::fs::set_permissions(&plugin, std::fs::Permissions::from_mode(0o755)).unwrap();
        client.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": plugin.display().to_string(), "name": format!("Bare {n}") }));
    }
    let workspace = client.get("rows", json!({ "kind": "workspace" }));
    let providers: Vec<String> = workspace[0]["row"]["sandbox_providers"].as_array().expect("its providers").iter().map(|p| p["id"].as_str().unwrap().to_owned()).collect();
    assert_eq!(providers.len(), PROVIDERS);
    let threads: Vec<String> = (0..STARTS)
        .map(|n| {
            let thread = client.created("thread.create", json!({ "title": format!("Start {n}"), "harness": "a-harness" }));
            client.done("thread.set_target", json!({ "thread": thread, "target": format!("sandbox:{}", providers[n % PROVIDERS]) }));
            thread
        })
        .collect();
    std::thread::sleep(Duration::from_secs(12));

    let pid = hub.pid();
    let before = status_kb(pid, "RssAnon:").unwrap();
    println!("=== {STARTS} sandboxes started at once over {PROVIDERS} providers, each sent {PROGRAM_MIB} MiB ===");
    println!("  before: {}", memory(pid));
    let most = Most::of(pid);
    let began = Instant::now();
    for thread in &threads {
        client.done("thread.send", json!({ "thread": thread, "text": "Start" }));
    }
    let noted = |name: &str| -> Vec<String> { heres.iter().flat_map(|here| std::fs::read_to_string(here.join(name)).unwrap_or_default().lines().map(str::to_owned).collect::<Vec<_>>()).collect() };
    let pushes = wait("every sandbox to have its pill-node", Duration::from_secs(600), || Some(noted("pushes")).filter(|pushes| pushes.len() >= STARTS));
    let took = began.elapsed();
    let [anon, rss] = most.end();
    assert_eq!(noted("lost"), Vec::<String>::new(), "every push came whole");
    println!("  {} pushes of {:.1} MB in {took:.1?}", pushes.len(), pushes[0].parse::<f64>().unwrap() / 1_048_576.0);
    println!(
        "  at most, while it sent them: anonymous {:.0} MB ({:.0} MB more than before), resident {:.0} MB",
        anon as f64 / 1024.0,
        anon.saturating_sub(before) as f64 / 1024.0,
        rss as f64 / 1024.0
    );
    for after in [0u64, 15] {
        std::thread::sleep(Duration::from_secs(after));
        println!("  {after} s after: {}", memory(pid));
    }
    if let Some(limit) = std::env::var("MEASURE_PUSH_GROWTH_MOST_MB").ok().and_then(|mb| mb.parse::<u64>().ok()) {
        assert!(anon.saturating_sub(before) <= limit * 1024, "it grew by more than {limit} MB");
    }
}

const READING: usize = 128;
const READ_FROM: usize = 1_000;

/// What the hub keeps after [`READING`] clients read threads' transcripts
/// and rows at once for half a minute: many threads of the hub's each
/// making large answers of many small pieces.
#[test]
#[ignore = "a measurement: run it by name, in a release build"]
fn what_the_hub_keeps_after_many_reads_at_once() {
    let scratch = Scratch::new("reads");
    let mut hub = HubProcess::start(&scratch.dir, &[]);
    let (holder, _) = hub.pair("holds them");
    let mut client = hub.client();
    client.harness("a-harness");
    let threads: Vec<String> = (0..READ_FROM).map(|n| client.created("thread.create", json!({ "title": format!("Thread {n}"), "harness": "a-harness" }))).collect();
    drop(client);
    hub.stop();
    let ids: Vec<ThreadId> = threads.iter().map(|id| thread_id(id)).collect();
    let filled = pill_hub::transcripts::seed(&hub.data.join("transcripts.db"), &NodeId::parse(&holder).unwrap(), &ids, PIECES_EACH, now_ms()).unwrap();
    hub.start_again();
    std::thread::sleep(Duration::from_secs(12));

    let pid = hub.pid();
    println!("=== {READING} clients reading {READ_FROM} threads of {filled} pieces at once ===");
    println!("  before: {}", memory(pid));
    let most = Most::of(pid);
    let (read, until) = (AtomicU64::new(0), Instant::now() + Duration::from_secs(30));
    std::thread::scope(|scope| {
        for at in 0..READING {
            let (hub, threads, read) = (&hub, &threads, &read);
            scope.spawn(move || {
                let mut client = hub.client();
                let mut n = at * 7;
                while Instant::now() < until {
                    if n % 8 == 0 {
                        assert!(client.get("rows", json!({ "kind": "thread" })).as_array().is_some_and(|rows| rows.len() >= READ_FROM));
                    } else {
                        assert_eq!(client.list(&threads[n % READ_FROM]).len() as u64, PIECES_EACH);
                    }
                    n += 1;
                    read.fetch_add(1, Ordering::Relaxed);
                }
            });
        }
    });
    let [anon, rss] = most.end();
    println!("  {} reads; at most, during them: anonymous {:.0} MB, resident {:.0} MB", read.load(Ordering::Relaxed), anon as f64 / 1024.0, rss as f64 / 1024.0);
    for after in [0u64, 15, 30] {
        std::thread::sleep(Duration::from_secs(after));
        println!("  {after} s on: {}", memory(pid));
    }
}
