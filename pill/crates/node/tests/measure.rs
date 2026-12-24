//! Measurements of the node, with the engine's stand-in agent. Not run unless
//! asked for, because one of them waits as long as it is told to:
//!
//! ```text
//! cargo test --test measure -- --ignored --nocapture --test-threads=1
//! ```
//!
//! - `PILL_ENGINE_ALONE`: a binary that runs the engine with nothing over it
//!   (and `PILL_ENGINE_ALONE_ARGS`, its arguments). When set, the same threads
//!   are run through it, so the node's own share can be read off.
//! - `PILL_OFFLINE_SECS`: how long the hub stays away in the resume
//!   measurement, as a list (`10,600`). Default `10`.
//! - `PILL_THREADS`: how many threads the footprint is taken with. Default 20.
//! - `PILL_LANES`: how many threads the hub's orders are timed with. Default 50.

mod common;

use std::path::Path;
#[cfg(unix)]
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use common::*;
use pill_proto::transcript::EntryBody;
#[cfg(unix)]
use serde_json::json;

const STAND_IN: &str = "mock";
const SOON: Duration = Duration::from_secs(120);

#[cfg(unix)]
fn threads_wanted() -> usize {
    std::env::var("PILL_THREADS").ok().and_then(|text| text.parse().ok()).unwrap_or(20)
}

fn percentile(sorted: &[i64], part: f64) -> i64 {
    if sorted.is_empty() {
        return 0;
    }
    sorted[((sorted.len() - 1) as f64 * part).round() as usize]
}

/// The node's memory and open files: just started, and with a number of
/// threads that have each run a turn. Beside it, when a binary is given, the
/// engine alone under the same threads. The stand-in agent keeps no process
/// between turns, so this is the node and the engine and nothing else.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "a measurement: ask for it"]
async fn footprint_of_the_node_beside_the_engine_alone() {
    let count = threads_wanted();
    let scratch = Scratch::new("footprint");
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let idle = footprint(node.pid());

    let mut threads = Vec::new();
    for at in 0..count {
        threads.push(hub.create(&format!("Thread {at}"), STAND_IN).await);
    }
    for thread in &threads {
        hub.start_turn(thread, "Say something").await;
    }
    for thread in &threads {
        hub.turns_ended(thread, 1, SOON).await;
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    let warm = footprint(node.pid());
    let pieces: usize = hub.seen(|seen| seen.lists.values().map(Vec::len).sum());
    println!("MEASURE node          just started: {} kB resident, {} open files", idle.0, idle.1);
    println!("MEASURE node          {count} threads that have each run a turn ({pieces} pieces sent): {} kB resident, {} open files", warm.0, warm.1);
    let store = std::fs::metadata(node.data.join("node.sqlite3")).map(|meta| meta.len()).unwrap_or(0);
    println!("MEASURE node          its store on disk after that: {store} bytes");
    node.stop();

    let Some(binary) = std::env::var_os("PILL_ENGINE_ALONE") else {
        println!("MEASURE engine alone: PILL_ENGINE_ALONE is not set, not measured");
        return;
    };
    let data = scratch.dir.join("engine-alone");
    let home = scratch.dir.join("engine-alone-home");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    let port = free_port();
    let log = std::fs::File::create(scratch.dir.join("engine-alone.log")).unwrap();
    let mut command = Command::new(&binary);
    if let Ok(args) = std::env::var("PILL_ENGINE_ALONE_ARGS") {
        command.args(args.split_whitespace());
    }
    for (name, _) in std::env::vars() {
        if name.starts_with("ZERON_") {
            command.env_remove(name);
        }
    }
    let mut engine = command
        .env("ZERON_DATA_DIR", &data)
        .env("ZERON_IPC_PORT", port.to_string())
        .env("ZERON_EDGE_URL", "http://127.0.0.1:9")
        .env("ZERON_DISABLE_NOTIFICATIONS", "1")
        .env("HOME", &home)
        .stdin(Stdio::null())
        .stdout(log.try_clone().unwrap())
        .stderr(log)
        .spawn()
        .expect("the engine alone starts");
    let mut socket = EngineSocket::connect_to(port, &data.join("ipc-token"), None).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let idle = footprint(engine.id());
    let device = socket.call("LocalDevice", json!({})).await.unwrap()["deviceId"].as_str().unwrap().to_owned();
    let folder = scratch.dir.join("engine-alone-folder");
    std::fs::create_dir_all(&folder).unwrap();
    for at in 0..count {
        let chat = format!("00000000-0000-4000-8000-{at:012x}");
        let config = json!({ "harness": STAND_IN, "model": null, "reasoning": null, "sandbox": "workspace-write" });
        socket
            .call("Mutate", json!({ "op": "createChat", "chatId": chat, "deviceId": device, "cwd": folder, "config": config }))
            .await
            .unwrap();
        socket.call("Mutate", json!({ "op": "renameChat", "chatId": chat, "title": format!("Thread {at}") })).await.unwrap();
        let run = json!({ "chatId": chat, "command": { "kind": "run", "messageId": format!("10000000-0000-4000-8000-{at:012x}"),
            "request": { "prompt": "Say something", "harness": STAND_IN, "model": null, "reasoning": null, "cwd": folder,
                         "sandbox": "workspace-write", "autoApprove": true, "resume": null } } });
        socket.call("QueueCommand", run).await.unwrap();
    }
    tokio::time::sleep(Duration::from_secs(8)).await;
    let warm = footprint(engine.id());
    println!("MEASURE engine alone  just started: {} kB resident, {} open files", idle.0, idle.1);
    println!("MEASURE engine alone  {count} threads that have each run a turn: {} kB resident, {} open files", warm.0, warm.1);
    // SAFETY: a plain signal to a child of this test.
    unsafe { libc::kill(engine.id() as i32, libc::SIGTERM) };
    let _ = engine.wait();
}

/// The delay the node adds: from the node first having a piece (the time
/// written in it) to the piece reaching a hub on the same machine.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "a measurement: ask for it"]
async fn delay_the_node_adds() {
    let scratch = Scratch::new("delay");
    let hub = Hub::start().await;
    // One event every 20 ms for about half a minute.
    let mut node = NodeProcess::start(
        &scratch.dir,
        &hub.address(),
        free_port(),
        &[("ZERON_MOCK_DELAY_MS", "20"), ("ZERON_MOCK_REPEAT", "200")],
    );
    hub.hellos(1, SOON).await;
    let thread = hub.create("Timed", STAND_IN).await;
    hub.start_turn(&thread, "Say something").await;
    hub.turns_ended(&thread, 1, SOON).await;

    let (mut text, mut other) = (Vec::new(), Vec::new());
    hub.seen(|seen| {
        for (piece, arrived) in seen.list(&thread).iter().zip(&seen.arrived[&thread]) {
            let delay = arrived - piece.at;
            match piece.entry {
                Some(EntryBody::Text { .. }) | Some(EntryBody::Thinking { .. }) => text.push(delay),
                _ => other.push(delay),
            }
        }
    });
    text.sort_unstable();
    other.sort_unstable();
    for (name, delays) in [("streamed text", &text), ("everything else", &other)] {
        println!(
            "MEASURE delay         {name}: {} pieces, median {} ms, 95th {} ms, most {} ms",
            delays.len(),
            percentile(delays, 0.5),
            percentile(delays, 0.95),
            delays.last().copied().unwrap_or(0)
        );
    }
    hub.seen(|seen| {
        let medians: Vec<u32> = seen.heartbeats.iter().filter_map(|beat| beat.delay_ms_median).collect();
        let most = seen.heartbeats.iter().filter_map(|beat| beat.delay_ms_max).max();
        println!("MEASURE delay         as the node's own heartbeats said: medians {medians:?} ms, most {most:?} ms");
    });
    node.stop();
}

/// How long a resume takes: the hub goes away while a turn runs, and comes
/// back. From the moment it accepts again to the hello, and to the last piece
/// made while it was away.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "a measurement: ask for it; it waits as long as PILL_OFFLINE_SECS says"]
async fn resume_after_the_hub_was_away() {
    let aways: Vec<u64> = std::env::var("PILL_OFFLINE_SECS")
        .unwrap_or_else(|_| "10".into())
        .split(',')
        .filter_map(|text| text.trim().parse().ok())
        .collect();
    for away in aways {
        let scratch = Scratch::new("resume");
        let hub = Hub::start().await;
        // One event every 50 ms, for longer than the hub is away.
        let repeat = ((away + 60) * 1000 / 50 / 7).to_string();
        let mut node = NodeProcess::start(
            &scratch.dir,
            &hub.address(),
            free_port(),
            &[("ZERON_MOCK_DELAY_MS", "50"), ("ZERON_MOCK_REPEAT", repeat.as_str())],
        );
        hub.hellos(1, SOON).await;
        let thread = hub.create("Goes on while the hub is away", STAND_IN).await;
        hub.start_turn(&thread, "Say something").await;
        hub.wait("the first pieces", SOON, |seen| (seen.list(&thread).len() >= 10).then_some(())).await;

        hub.go_offline();
        let held = hub.seen(|seen| seen.list(&thread).len());
        tokio::time::sleep(Duration::from_secs(away)).await;
        let memory_away = footprint(node.pid());
        let kept = kept_pieces(&node.data.join("node.sqlite3"));
        let back_ms = now_ms();
        let back = Instant::now();
        hub.come_back().await;
        hub.hellos(2, SOON).await;
        let hello = back.elapsed();
        // Caught up when a piece made after the hub came back has arrived:
        // everything made while it was away is before it in the list.
        hub.wait("a piece made after the hub came back", SOON, |seen| {
            seen.list(&thread).iter().any(|piece| piece.at >= back_ms).then_some(())
        })
        .await;
        let (backlog, caught_up_ms) = hub.seen(|seen| {
            let list = seen.list(&thread);
            let made_away = list.iter().filter(|piece| piece.at < back_ms).count();
            let last_of_backlog = seen.arrived[&thread][made_away - 1];
            (made_away - held, last_of_backlog - back_ms)
        });
        println!(
            "MEASURE resume        hub away {away} s: hello {} ms after it accepted again; the {backlog} pieces made meanwhile \
             (the node's store said {kept:?} kept) all arrived by {caught_up_ms} ms; node {} kB resident while away",
            hello.as_millis(),
            memory_away.0
        );
        hub.seen(|seen| {
            assert!(seen.faults.is_empty(), "{:?}", seen.faults);
            assert_whole(seen.list(&thread));
        });
        hub.interrupt(&thread).await;
        hub.turns_ended(&thread, 1, SOON).await;
        hub.seen(|seen| assert_whole(seen.list(&thread)));
        node.stop();
    }
}

/// How many pieces the node's store holds unacknowledged, read through a second connection
/// that cannot write.
fn kept_pieces(store: &Path) -> Option<i64> {
    let db = rusqlite::Connection::open_with_flags(store, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    db.query_row("SELECT COUNT(*) FROM spool WHERE acked_at IS NULL", [], |row| row.get(0)).ok()
}

/// When the node said what an order came to, after the order was sent.
fn applied_after(hub: &Hub, id: &str, sent: Instant) -> Option<Duration> {
    let wanted = format!("applied {id} ");
    hub.seen(|seen| seen.log.iter().find(|(_, line)| line.starts_with(&wanted)).map(|(at, _)| at.saturating_duration_since(sent)))
}

fn micros(mut times: Vec<Duration>) -> (u128, u128, u128) {
    times.sort_unstable();
    let at = |part: f64| times[((times.len() - 1) as f64 * part).round() as usize].as_micros();
    (at(0.5), at(0.95), times.last().map(Duration::as_micros).unwrap_or(0))
}

/// What one thread's slow order costs the others. A turn is stopped and a
/// new one asked for at once: that order waits until the stopped turn has
/// been cleared up, which takes about 4 s here: the stand-in lists a
/// background process and never stops it when asked, so the node waits the
/// 4 s it gives listed work, then ends the thread's processes. (Nothing the
/// turn started carries the thread's mark, so no grace is waited for.) While it waits, every
/// other thread is sent an order of its own, and each is timed from the
/// moment the hub sends it to the node's word that it is done. The same
/// orders are timed first with nothing waiting, to compare.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "a measurement: ask for it"]
async fn orders_of_other_threads_while_one_thread_clears_a_stop() {
    let count: usize = std::env::var("PILL_LANES").ok().and_then(|text| text.parse().ok()).unwrap_or(50);
    let scratch = Scratch::new("lanes");
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(
        &scratch.dir,
        &hub.address(),
        free_port(),
        &[("ZERON_MOCK_LONG_TOOL", "1"), ("ZERON_MOCK_TOOL_SECS", "600")],
    );
    hub.hellos(1, SOON).await;
    let mut threads = Vec::new();
    for at in 0..count {
        threads.push(hub.create(&format!("Thread {at}"), STAND_IN).await);
    }
    let (slow, others) = threads.split_first().unwrap();
    hub.start_turn(slow, "Start the long work").await;
    hub.wait("the agent's command, running", SOON, |seen| (kinds(seen.list(slow)).last().map(String::as_str) == Some("action:Running")).then_some(())).await;

    // One light order for each of the other threads, sent one after another.
    let round = |name: &'static str| {
        let (hub, others) = (&hub, others);
        async move {
            let mut times = Vec::new();
            for (at, thread) in others.iter().enumerate() {
                let id = format!("{name}-{at}");
                let frame = pill_proto::wire::HubFrame::Tools(pill_proto::wire::ToolsOrder { id: id.clone(), thread: thread.clone(), tools: vec![tool("look_up", name)] });
                let sent = Instant::now();
                let applied = hub.order(&id, &frame).await;
                assert!(applied.ok, "{:?}", applied.error);
                times.push(applied_after(hub, &id, sent).expect("the node said what the order came to"));
            }
            times
        }
    };
    let before = micros(round("before").await);

    // The stop, and at once a new turn for the same thread.
    hub.interrupt(slow).await;
    let (waiting, frame) = hub.turn_frame(slow, "And now this", None);
    let asked = Instant::now();
    assert!(hub.send(&frame));
    let during = round("during").await;
    let others_done = asked.elapsed();
    assert!(hub.seen(|seen| !seen.applied.contains_key(&waiting)), "the slow order was still waiting when every other thread's was done");
    // All at once as well: every other thread's order sent in one go.
    let mut burst = Vec::new();
    for (at, thread) in others.iter().enumerate() {
        let id = format!("burst-{at}");
        let frame = pill_proto::wire::HubFrame::Tools(pill_proto::wire::ToolsOrder { id: id.clone(), thread: thread.clone(), tools: vec![tool("look_up", "burst")] });
        burst.push((id, Instant::now()));
        assert!(hub.send(&frame));
    }
    let last = burst.last().unwrap().0.clone();
    hub.wait("the last of the orders sent in one go", SOON, |seen| seen.applied.contains_key(&last).then_some(())).await;
    let burst: Vec<Duration> = burst.iter().map(|(id, sent)| applied_after(&hub, id, *sent).expect("done")).collect();
    assert!(hub.seen(|seen| !seen.applied.contains_key(&waiting)), "the slow order was still waiting");
    let burst = micros(burst);

    let applied = hub.wait("the slow order, done", SOON, |seen| seen.applied.get(&waiting).cloned()).await;
    assert!(applied.ok, "{:?}", applied.error);
    let held = applied_after(&hub, &waiting, asked).expect("done");
    let during = micros(during);
    println!("MEASURE lanes         {count} threads; one thread's order waited {} ms for a stopped turn to be cleared up", held.as_millis());
    println!("MEASURE lanes         an order for each of the other {} threads, hub to done, with nothing waiting: median {} us, 95th {} us, most {} us", others.len(), before.0, before.1, before.2);
    println!("MEASURE lanes         the same while that order waited (all {} done {} ms after it was sent): median {} us, 95th {} us, most {} us", others.len(), others_done.as_millis(), during.0, during.1, during.2);
    println!("MEASURE lanes         the same, all {} sent in one go: median {} us, 95th {} us, most {} us", others.len(), burst.0, burst.1, burst.2);
    assert!(held >= Duration::from_secs(3), "the slow order waited for the clearing: {held:?}");
    assert!(during.2 < 5_000, "no other thread's order waited on it: most {} us", during.2);

    for thread in &threads {
        hub.end_thread(thread).await;
    }
    node.stop();
}
