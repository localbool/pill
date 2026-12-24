//! The feed at a live hub's scale, for the startup measures: every message
//! of a first catch-up and of one after hours away, taken whole, in parts
//! and as a working set, timed and (with `SCALE_DUMP`) written down for the
//! client's replay bench (`client/sync/bench/replay.ts`).
//!
//! ```text
//! SCALE_DUMP=/tmp/dump SCALE_TAG=new cargo test --release -p pill-sync --test working_set_scale -- --nocapture
//! ```

mod common;
mod synth;

use std::net::SocketAddr;
use std::time::Instant;

use common::*;
use futures_util::{SinkExt, StreamExt};
use pill_proto::client::{ClientFrame, FeedFrame, Have, Hello};
use pill_proto::*;
use pill_sync::codec::{decode, encode, Packing};
use pill_sync::Config;
use serde_json::json;
use synth::*;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;

/// The feature a client says for a working set: a hub from before it
/// ignores it.
const WORKING_SET: &str = "working_set";

/// What a raw line read in one catch-up: every message as it came.
struct Caught {
    messages: Vec<Vec<u8>>,
    bytes: usize,
    rows: usize,
    ms: f64,
    rev: Revision,
    /// The hub said it holds a working set.
    working_set: bool,
    /// The first time this catch-up was taken (nothing made for it yet).
    first_ms: f64,
}

/// Dials, says hello and reads until the catch-up is over, keeping every
/// message as it came.
async fn raw_catch_up(addr: SocketAddr, hello: Hello) -> Caught {
    let stream = TcpStream::connect(addr).await.unwrap();
    let _ = stream.set_nodelay(true);
    let started = Instant::now();
    let (mut socket, _) = tokio_tungstenite::client_async(format!("ws://{addr}/"), stream).await.unwrap();
    socket.send(Message::Binary(encode(&ClientFrame::Hello(hello), Packing::default()).to_vec())).await.unwrap();
    let mut caught = Caught { messages: Vec::new(), bytes: 0, rows: 0, ms: 0.0, rev: Revision::ZERO, working_set: false, first_ms: 0.0 };
    while let Some(Ok(message)) = socket.next().await {
        let Message::Binary(bytes) = message else { continue };
        caught.bytes += bytes.len();
        let frame: FeedFrame = decode(&bytes, 256 << 20).unwrap();
        caught.messages.push(bytes.to_vec());
        match frame {
            FeedFrame::Rows(rows) => caught.rows += rows.changes.len(),
            FeedFrame::Welcome(welcome) => caught.working_set = welcome.features.iter().any(|f| f == WORKING_SET),
            FeedFrame::CaughtUp(up) if up.part.is_none() => {
                caught.rev = up.rev;
                break;
            }
            _ => {}
        }
    }
    caught.ms = started.elapsed().as_secs_f64() * 1000.0;
    caught
}

/// Writes the messages of a catch-up for the client's replay bench
/// (`client/sync/bench/replay.ts`): each as its length (u32,
/// little-endian) and its bytes.
fn dump(dir: &std::path::Path, name: &str, caught: &Caught) {
    let mut out = Vec::new();
    for message in &caught.messages {
        out.extend_from_slice(&(message.len() as u32).to_le_bytes());
        out.extend_from_slice(message);
    }
    std::fs::write(dir.join(format!("{name}.bin")), out).unwrap();
}

/// 16,710 threads (15,000 hidden check-ins at rest, 1,500 archived
/// discussions, 210 live: listed, pinned, running, warm), 1,421 notices,
/// 932 open items (60 claimed), 100 asks, the member's `seen` rows: a first
/// catch-up and one after four hours away (200,000 revisions, 400 workers
/// made and put to rest, 80 live threads changed), each taken whole (no
/// parts, thread rows whole: a client from before parts), in parts, and as
/// a working set. With `SCALE_DUMP`, every message is written there (named
/// by `SCALE_TAG`) for the client's replay bench. Plain hellos and the
/// traits every version of the feed has: it runs on older trees as it is,
/// for a baseline (a working set is asked for there too, and not held).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn working_set_scale() {
    let t = templates();
    let synth = Synth::new();
    let member = MemberId::from_ulid(ulid(4_000_000));
    let projects: Vec<ProjectId> = (0..40).map(project_id).collect();
    synth.put_all((0..40).map(|p| project_row(p, "active")).collect());
    let place = |n: u64| if n.is_multiple_of(25) { None } else { Some(projects[(n % 40) as usize].clone()) };
    let mut rows = Vec::new();
    let mut live = Vec::new();
    for n in 0..16_710u64 {
        let at = START + n as i64 * 1_000;
        let row = match n {
            0..15_000 => thread(n, place(n).as_ref(), "asleep", Opener::CheckIn, false, at, &member),
            15_000..16_500 => thread(n, place(n).as_ref(), "archived", Opener::Member, false, at, &member),
            _ => {
                live.push(thread_id(n));
                let (state, pinned) = match n % 7 {
                    0 => ("running", false),
                    1 => ("warm", false),
                    2 => ("asleep", true),
                    _ => ("asleep", false),
                };
                thread(n, place(n).as_ref(), state, Opener::Member, pinned, at, &member)
            }
        };
        rows.push(row);
    }
    synth.put_all(rows);
    synth.put_all((0..932u64).map(|n| t.item(n, &projects[(n % 40) as usize], (n < 60).then(|| thread_id(n * 13)).as_ref())).collect());
    synth.put_all((0..100u64).map(|n| t.ask(n, &thread_id(15_000 + n * 7))).collect());
    synth.put_all((0..1_421u64).map(|n| notice(n, place(n).as_ref(), &thread_id(n * 10), START + n as i64 * 60_000)).collect());
    // The member looked at 8,000 threads; at what needs them a while ago,
    // and at what changed long ago (no screen marks it any more).
    synth.put_all((0..8_000u64).map(|n| seen_thread(&member, &thread_id(n * 2), 100)).collect());
    let watermark = synth.rev().0 - 1_000;
    synth.put_all(vec![seen_list(&member, "what_changed", 1), seen_list(&member, "needs_you", watermark)]);
    let hub = SynthHub::start(synth.clone(), &member, Config { whole_over: 20_000, ..quick() }, None).await;
    hub.level().await;
    let on_screen = projects[1].clone();

    let hello = |have: Have, mode: &str| match mode {
        "legacy" => Hello { token: "owner".into(), have, project: Some(on_screen.clone()), ..Hello::default() },
        "full" => Hello { token: "owner".into(), have, project: Some(on_screen.clone()), parts: true, features: vec!["catch_up_parts".into()], ..Hello::default() },
        _ => Hello { token: "owner".into(), have, project: Some(on_screen.clone()), parts: true, features: vec!["catch_up_parts".into(), WORKING_SET.into()], ..Hello::default() },
    };
    // Each taken once with nothing made for it (its time kept as the first),
    // then three times more: the median of those.
    async fn measure(addr: SocketAddr, hello: Hello) -> Caught {
        let first = raw_catch_up(addr, hello.clone()).await;
        let mut runs = Vec::new();
        for _ in 0..3 {
            runs.push(raw_catch_up(addr, hello.clone()).await);
        }
        runs.sort_by(|a, b| a.ms.total_cmp(&b.ms));
        let mut median = runs.swap_remove(1);
        median.first_ms = first.ms;
        median
    }
    const MODES: [&str; 3] = ["legacy", "full", "ws"];
    let mut cold = Vec::new();
    for mode in MODES {
        cold.push(measure(hub.addr, hello(Have::default(), mode)).await);
    }
    let at = cold[1].rev;
    assert!(cold.iter().all(|c| c.rev == at));

    // Four hours away.
    for k in 0..400u64 {
        let n = 100_000 + k;
        synth.put(thread(n, place(n).as_ref(), "running", Opener::CheckIn, false, START + 50_000_000, &member));
        let mut rest = thread(n, place(n).as_ref(), "archived", Opener::CheckIn, false, START + 50_000_001, &member);
        rest["created_rev"] = json!(synth.rev().0);
        synth.put(rest);
    }
    for k in 0..80u64 {
        let mut changed = thread(16_500 + k, place(16_500 + k).as_ref(), "asleep", Opener::Member, false, START + 60_000_000, &member);
        changed["title"] = json!(format!("Changed while away {k}"));
        changed["created_rev"] = json!(20);
        synth.put(changed);
    }
    synth.idle(200_000);
    hub.level().await;
    let wholes = hub.feed.stats().wholes;
    let mut warm = Vec::new();
    for mode in MODES {
        warm.push(measure(hub.addr, hello(Have::all(at), mode)).await);
    }
    let warm_wholes = hub.feed.stats().wholes - wholes;

    let tag = std::env::var("SCALE_TAG").unwrap_or_else(|_| "new".into());
    println!("\n{tag}: | catch-up | rows | messages | wire | hub+loopback ms (first) | hub+loopback ms (median of 3 after) |\n|---|---:|---:|---:|---:|---:|");
    for (phase, all) in [("cold", &cold), ("warm", &warm)] {
        for (mode, c) in MODES.iter().zip(all.iter()) {
            println!("| {phase} {mode} | {} | {} | {:.1} KiB | {:.1} | {:.1} |", c.rows, c.messages.len(), c.bytes as f64 / 1024.0, c.first_ms, c.ms);
        }
    }
    println!("{tag}: collections sent whole on the warm catch-ups: {warm_wholes}");

    // A hub that holds working sets: a fraction of every row, and nothing
    // sent whole after hours away.
    if cold[2].working_set {
        assert!(cold[2].rows * 10 < cold[1].rows, "a working set is a fraction of every row: {} of {}", cold[2].rows, cold[1].rows);
        assert!(cold[2].bytes * 8 < cold[1].bytes, "{} of {} bytes", cold[2].bytes, cold[1].bytes);
        assert!(warm[2].rows * 4 < warm[1].rows, "the workers that came and went are left out: {} of {}", warm[2].rows, warm[1].rows);
        assert_eq!(warm_wholes, 0, "a warm catch-up sent a collection whole");
    }

    if let Ok(dir) = std::env::var("SCALE_DUMP") {
        let dir = std::path::PathBuf::from(dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut hub_ms = serde_json::Map::new();
        let mut hub_first_ms = serde_json::Map::new();
        for (phase, all) in [("cold", &cold), ("warm", &warm)] {
            for (mode, c) in MODES.iter().zip(all.iter()) {
                dump(&dir, &format!("{tag}-{phase}-{mode}"), c);
                hub_ms.insert(format!("{phase}-{mode}"), json!(c.ms));
                hub_first_ms.insert(format!("{phase}-{mode}"), json!(c.first_ms));
            }
        }
        let meta = json!({
            "tag": tag, "project": on_screen, "member": member, "hub_ms": hub_ms, "hub_first_ms": hub_first_ms, "warm_wholes": warm_wholes,
            "working_set": cold[2].working_set,
            "threads": 16_710 + 400, "live": live.len(), "notices": 1_421, "items": 932, "asks": 100, "seen": 8_000, "gap": 200_000,
        });
        std::fs::write(dir.join(format!("{tag}-meta.json")), meta.to_string()).unwrap();
    }
    hub.stop();
}

/// Rows and their JSON's bytes, by kind, of every change a catch-up sent.
fn by_kind(caught: &Caught) -> std::collections::BTreeMap<String, (usize, usize)> {
    let mut out = std::collections::BTreeMap::new();
    for message in &caught.messages {
        let FeedFrame::Rows(rows) = decode(message, 256 << 20).unwrap() else { continue };
        for change in rows.changes {
            let Change::Put { row } = change else { continue };
            let row = serde_json::to_value(&row).unwrap();
            let of: &mut (usize, usize) = out.entry(row["kind"].as_str().unwrap().to_owned()).or_default();
            of.0 += 1;
            of.1 += row["row"].to_string().len();
        }
    }
    out
}

/// A hub as a live one was measured when a phone could no longer sync with
/// it: 30,388 threads (25,982 warm, most of them workers and check-ins, 97
/// running, 111 asleep, the rest archived) and 53,164 jobs of 10,437 of
/// them (222 under way), about 2.5 KB each. A first catch-up of a working
/// set is under a twentieth of every row, by rows and by bytes. Runs on
/// older trees for a baseline, as the measure above.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn working_set_scale_of_warm_threads_and_jobs() {
    const THREADS: u64 = 30_388;
    const WITH_JOBS: u64 = 10_437;
    const JOBS: u64 = 53_164;
    let synth = Synth::new();
    let member = MemberId::from_ulid(ulid(4_000_000));
    let projects: Vec<ProjectId> = (0..40).map(project_id).collect();
    synth.put_all((0..40).map(|p| project_row(p, "active")).collect());
    let place = |n: u64| if n.is_multiple_of(25) { None } else { Some(projects[(n % 40) as usize].clone()) };
    synth.put_all(
        (0..THREADS)
            .map(|n| {
                let state = match n {
                    0..25_982 => "warm",
                    25_982..26_079 => "running",
                    26_079..26_190 => "asleep",
                    _ => "archived",
                };
                let opener = if n % 20 == 0 || n >= 26_079 { Opener::Member } else { Opener::CheckIn };
                thread(n, place(n).as_ref(), state, opener, false, START + n as i64 * 1_000, &member)
            })
            .collect(),
    );
    let words = "test result: ok. 412 passed; 0 failed; 3 ignored; finished in 41.02s ".repeat(30);
    synth.put_all(
        (0..JOBS)
            .map(|n| {
                // 11 shares no factor with `WITH_JOBS`: every one of them has about five, as measured.
                let of = thread_id((n * 11) % WITH_JOBS);
                let live = n % 239 == 0 && n / 239 < 222;
                json!({"__kind": "job", "id": JobId::from_ulid(ulid(1_000_000 + n)), "thread": of, "command": format!("bash -lc 'cargo test --locked -p crate-{n} -- --include-ignored'"),
                    "state": if live { "running" } else { "done" }, "exit_code": if live { None } else { Some(0) }, "at": START + n as i64, "log": words,
                    "notify_on_end": true, "notify_thread": of, "output_bytes": 40_000, "rev": 0, "created_rev": 0})
            })
            .collect(),
    );
    let hub = SynthHub::start(synth.clone(), &member, Config { whole_over: 20_000, ..quick() }, None).await;
    hub.level().await;
    let hello = |features: Vec<String>| Hello { token: "owner".into(), project: Some(projects[1].clone()), parts: true, features, ..Hello::default() };
    let full = raw_catch_up(hub.addr, hello(vec!["catch_up_parts".into()])).await;
    let ws = raw_catch_up(hub.addr, hello(vec!["catch_up_parts".into(), WORKING_SET.into(), "working_set_jobs".into()])).await;
    let bounded = ws.messages.iter().any(|m| matches!(decode::<FeedFrame>(m, 256 << 20).unwrap(), FeedFrame::Welcome(w) if w.features.iter().any(|f| f == "working_set_jobs")));
    let tag = std::env::var("SCALE_TAG").unwrap_or_else(|_| "new".into());
    println!("\n{tag}: | catch-up | kind | rows | JSON bytes |\n|---|---|---:|---:|");
    let mut sums = Vec::new();
    for (mode, caught) in [("every row", &full), ("working set", &ws)] {
        let kinds = by_kind(caught);
        for (kind, (rows, bytes)) in &kinds {
            println!("| {mode} | {kind} | {rows} | {bytes} |");
        }
        let sum = kinds.values().fold((0, 0), |sum, of| (sum.0 + of.0, sum.1 + of.1));
        println!("| {mode} | all | {} | {} | (wire {} bytes, {:.1} ms)", sum.0, sum.1, caught.bytes, caught.ms);
        sums.push(sum);
    }
    if bounded {
        assert!(sums[1].0 * 20 < sums[0].0, "rows: {} of {}", sums[1].0, sums[0].0);
        assert!(sums[1].1 * 20 < sums[0].1, "bytes: {} of {}", sums[1].1, sums[0].1);
        assert_eq!(by_kind(&full)["job"].0, JOBS as usize, "every job, for a client without a working set");
    }
    hub.stop();
}
