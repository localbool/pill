//! Measurements of the feed, printed. They are not run with the tests:
//!
//! ```text
//! cargo test --release -p pill-sync --test measure -- --ignored --nocapture --test-threads=1
//! ```
//!
//! The feed and the stand-in for the hub run on one runtime whose threads
//! are named `pill-feed`. The clients, the line with a delay and whatever
//! writes to the record run on other threads. So the processor time of the
//! `pill-feed` threads is the feed's, with the reads of the record it asks
//! for, and nothing else's.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use common::world::*;
use common::*;
use futures_util::{SinkExt, StreamExt};
use pill_proto::client::{ClientFrame, CloseThread, FeedFrame, Have, Hello, OpenThread, FLAG_DEFLATE};
use pill_proto::*;
use pill_sync::codec::{decode, encode, unpack, Packing};
use pill_sync::Config;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{TcpListener, TcpStream};
use tokio::runtime::{Builder, Runtime};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

// ---------------------------------------------------------------------------
// The machine
// ---------------------------------------------------------------------------

/// The system's allocator, counting the bytes handed out and not yet
/// given back. What a process holds as the system sees it says little
/// here: memory freed after the workspace was built is used again.
struct Counting;

static HELD: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let at = System.alloc(layout);
        if !at.is_null() {
            HELD.fetch_add(layout.size(), Ordering::Relaxed);
        }
        at
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        System.dealloc(at, layout);
        HELD.fetch_sub(layout.size(), Ordering::Relaxed);
    }

    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        let moved = System.realloc(at, layout, size);
        if !moved.is_null() {
            HELD.fetch_add(size, Ordering::Relaxed);
            HELD.fetch_sub(layout.size(), Ordering::Relaxed);
        }
        moved
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// The bytes this process has allocated and still holds.
fn held() -> u64 {
    HELD.load(Ordering::Relaxed) as u64
}

fn runtimes() -> (Runtime, Runtime) {
    let feed = Builder::new_multi_thread()
        .worker_threads(4)
        .thread_name("pill-feed")
        .thread_keep_alive(Duration::from_secs(900))
        .enable_all()
        .build()
        .expect("a runtime");
    let clients =
        Builder::new_multi_thread().worker_threads(4).thread_name("pill-client").enable_all().build().expect("a runtime");
    (feed, clients)
}

/// The processor time used so far by this process's threads whose name
/// starts with `name`.
fn cpu_of(name: &str) -> Duration {
    let mut nanos = 0u64;
    let mut ticks = 0u64;
    if let Ok(tasks) = std::fs::read_dir("/proc/self/task") {
        for task in tasks.flatten() {
            let comm = std::fs::read_to_string(task.path().join("comm")).unwrap_or_default();
            if !comm.trim().starts_with(name) {
                continue;
            }
            if let Ok(sched) = std::fs::read_to_string(task.path().join("schedstat")) {
                nanos += sched.split_whitespace().next().and_then(|ns| ns.parse::<u64>().ok()).unwrap_or(0);
            }
            if let Ok(stat) = std::fs::read_to_string(task.path().join("stat")) {
                // After the name in brackets: state, then eleven fields,
                // then the time in user and in system mode, in ticks.
                if let Some(rest) = stat.rsplit(')').next() {
                    let fields: Vec<&str> = rest.split_whitespace().collect();
                    let tick = |n: usize| fields.get(n).and_then(|t| t.parse::<u64>().ok()).unwrap_or(0);
                    ticks += tick(11) + tick(12);
                }
            }
        }
    }
    if nanos > 0 {
        Duration::from_nanos(nanos)
    } else {
        Duration::from_millis(ticks * 10)
    }
}

fn machine() -> String {
    let cpuinfo = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let model = cpuinfo
        .lines()
        .find(|line| line.starts_with("model name"))
        .and_then(|line| line.split(':').nth(1))
        .map_or("an unknown processor", str::trim);
    let cores = std::thread::available_parallelism().map_or(0, |n| n.get());
    format!("machine: {model}, {cores} cores to use; the feed has four threads")
}

fn mib(bytes: u64) -> String {
    format!("{:.1} MiB", bytes as f64 / 1_048_576.0)
}

fn kib(bytes: u64) -> String {
    format!("{:.1} KiB", bytes as f64 / 1_024.0)
}

fn median(mut all: Vec<Duration>) -> Duration {
    all.sort();
    all[all.len() / 2]
}

fn spread(all: &[Duration]) -> String {
    let mut sorted = all.to_vec();
    sorted.sort();
    format!("median {:.1?} (least {:.1?}, most {:.1?})", sorted[sorted.len() / 2], sorted[0], sorted[sorted.len() - 1])
}

/// The value below which `part` of them lie.
fn at_part(sorted: &[u64], part: f64) -> u64 {
    if sorted.is_empty() {
        return 0;
    }
    sorted[((sorted.len() as f64 * part) as usize).min(sorted.len() - 1)]
}

/// Calls `each` at an even pace for a while.
fn paced(per_second: f64, time: Duration, mut each: impl FnMut(u64)) {
    let start = Instant::now();
    let gap = Duration::from_secs_f64(1.0 / per_second);
    let mut n = 0u64;
    loop {
        let due = gap.mul_f64(n as f64);
        if due >= time {
            return;
        }
        let now = start.elapsed();
        if due > now {
            std::thread::sleep(due - now);
        }
        each(n);
        n += 1;
    }
}

// ---------------------------------------------------------------------------
// A line with a delay
// ---------------------------------------------------------------------------

/// Passes bytes on after a delay.
async fn pipe(mut from: OwnedReadHalf, mut to: OwnedWriteHalf, delay: Duration) {
    let (tx, mut rx) = mpsc::unbounded_channel::<(Instant, Vec<u8>)>();
    tokio::spawn(async move {
        while let Some((at, bytes)) = rx.recv().await {
            tokio::time::sleep_until((at + delay).into()).await;
            if to.write_all(&bytes).await.is_err() {
                return;
            }
        }
    });
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        match from.read(&mut buffer).await {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                if tx.send((Instant::now(), buffer[..n].to_vec())).is_err() {
                    return;
                }
            }
        }
    }
}

/// An address that leads to `upstream` with `delay` each way. It delays;
/// it does not narrow the line.
async fn delayed(upstream: SocketAddr, delay: Duration) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let addr = listener.local_addr().expect("an address");
    tokio::spawn(async move {
        loop {
            let Ok((near, _)) = listener.accept().await else {
                return;
            };
            tokio::spawn(async move {
                let Ok(far) = TcpStream::connect(upstream).await else {
                    return;
                };
                let _ = near.set_nodelay(true);
                let _ = far.set_nodelay(true);
                let (near_read, near_write) = near.into_split();
                let (far_read, far_write) = far.into_split();
                tokio::spawn(pipe(near_read, far_write, delay));
                tokio::spawn(pipe(far_read, near_write, delay));
            });
        }
    });
    addr
}

// ---------------------------------------------------------------------------
// A client that only measures
// ---------------------------------------------------------------------------

struct Got {
    at: Instant,
    bytes: Vec<u8>,
}

/// Reads frames and notes when each came. It takes nothing in.
struct Probe {
    socket: WebSocketStream<TcpStream>,
    got: Vec<Got>,
    keep: bool,
    frames: u64,
    wire: u64,
}

/// The tag of a frame that is not deflated.
fn plain_tag(message: &[u8]) -> Option<&str> {
    if message.len() < 8 || message[1] & FLAG_DEFLATE != 0 {
        return None;
    }
    let rest = message[2..].strip_prefix(br#"{"t":""#)?;
    let end = rest.iter().position(|byte| *byte == b'"')?;
    std::str::from_utf8(&rest[..end]).ok()
}

impl Probe {
    /// Dials and says hello. With the probe: when the dialling began, and
    /// when the hello had been sent.
    async fn dial(addr: SocketAddr, hello: Hello) -> (Probe, Instant, Instant) {
        let began = Instant::now();
        let stream = TcpStream::connect(addr).await.expect("the hub takes the connection");
        let _ = stream.set_nodelay(true);
        let (mut socket, _) =
            tokio_tungstenite::client_async(format!("ws://{addr}/"), stream).await.expect("the WebSocket opens");
        let message = encode(&ClientFrame::Hello(hello), Packing::default());
        socket.send(Message::Binary(message.to_vec())).await.expect("the hello is sent");
        (Probe { socket, got: Vec::new(), keep: true, frames: 0, wire: 0 }, began, Instant::now())
    }

    async fn send(&mut self, frame: ClientFrame) {
        let message = encode(&frame, Packing::default());
        self.socket.send(Message::Binary(message.to_vec())).await.expect("the frame is sent");
    }

    /// Reads until `found` says so of a frame. When that frame came, or
    /// nothing if none did in time.
    async fn until(&mut self, within: Duration, mut found: impl FnMut(&[u8]) -> bool) -> Option<Instant> {
        let end = Instant::now() + within;
        loop {
            let left = end.saturating_duration_since(Instant::now());
            let message = tokio::time::timeout(left, self.socket.next()).await.ok()??.ok()?;
            let at = Instant::now();
            let Message::Binary(bytes) = message else {
                continue;
            };
            self.frames += 1;
            self.wire += bytes.len() as u64;
            let done = found(&bytes);
            if self.keep {
                self.got.push(Got { at, bytes });
            }
            if done {
                return Some(at);
            }
        }
    }

    async fn read_for(&mut self, time: Duration) {
        self.until(time, |_| false).await;
    }

    fn forget(&mut self) {
        self.got.clear();
        self.frames = 0;
        self.wire = 0;
    }
}

/// One catch-up, measured.
struct Caught {
    /// Dialling and the WebSocket's handshake.
    shaken: Duration,
    /// From the hello being sent to `caught_up` being read.
    caught: Duration,
    frames: u64,
    wire: u64,
    json: u64,
    changes: u64,
    resets: usize,
    rev: Revision,
    /// How long this client took to inflate and read it all.
    read: Duration,
}

async fn catch_up(addr: SocketAddr, have: Have) -> (Probe, Caught) {
    let hello = Hello { token: "owner".into(), have, ..Hello::default() };
    let (mut probe, began, sent) = Probe::dial(addr, hello).await;
    let at = probe
        .until(Duration::from_secs(300), |bytes| plain_tag(bytes) == Some("caught_up"))
        .await
        .expect("the catch-up ends");
    let reading = Instant::now();
    let (mut json, mut changes, mut resets, mut rev) = (0, 0, 0, Revision::ZERO);
    for got in &probe.got {
        let body = unpack(&got.bytes, 1 << 30).expect("the frame inflates");
        json += body.len() as u64;
        match serde_json::from_slice::<FeedFrame>(&body) {
            Ok(FeedFrame::Rows(rows)) => {
                changes += rows.changes.len() as u64;
                resets += rows.reset.len();
            }
            Ok(FeedFrame::CaughtUp(caught)) => rev = caught.rev,
            _ => {}
        }
    }
    let caught = Caught {
        shaken: sent - began,
        caught: at - sent,
        frames: probe.frames,
        wire: probe.wire,
        json,
        changes,
        resets,
        rev,
        read: reading.elapsed(),
    };
    (probe, caught)
}

/// Catches up a few times over and says what it took.
fn report_catch_ups(clients: &Runtime, name: &str, addr: SocketAddr, have: Have, times: usize) -> Revision {
    let mut runs = Vec::new();
    let mut feed = Vec::new();
    for _ in 0..times {
        let before = cpu_of("pill-feed");
        let (probe, caught) = clients.block_on(catch_up(addr, have));
        drop(probe);
        std::thread::sleep(Duration::from_millis(150));
        feed.push(cpu_of("pill-feed").saturating_sub(before));
        runs.push(caught);
    }
    let last = &runs[runs.len() - 1];
    println!(
        "  {name}: {} frames, {} on the line ({} of JSON), {} changes, {} collections whole",
        last.frames,
        kib(last.wire),
        kib(last.json),
        last.changes,
        last.resets
    );
    println!(
        "    hello sent to caught_up read: {}",
        spread(&runs.iter().map(|run| run.caught).collect::<Vec<_>>())
    );
    println!(
        "    before that, dialling and the handshake: {:.1?}; the feed's processor time for one: {:.1?}; this client \
         inflates and reads it in {:.1?}",
        median(runs.iter().map(|run| run.shaken).collect()),
        median(feed),
        median(runs.iter().map(|run| run.read).collect()),
    );
    last.rev
}

fn start(feed: &Runtime, world: &World, store: Store, config: Config) -> Hub {
    let before = held();
    let (cpu, began) = (cpu_of("pill-feed"), Instant::now());
    let hub = feed.block_on(Hub::over(world.record.clone(), store, Tokens::default(), config, None));
    let took = began.elapsed();
    std::thread::sleep(Duration::from_millis(200));
    let stats = hub.feed.stats();
    println!(
        "the feed starts in {took:.1?} ({:.1?} of processor) by reading every row once. It then holds {} rows ({} \
         core, {} open, {} threads), {} of JSON, in {} of memory",
        cpu_of("pill-feed").saturating_sub(cpu),
        stats.rows.iter().sum::<usize>(),
        stats.rows[0],
        stats.rows[1],
        stats.rows[2],
        mib(stats.rows_json as u64),
        mib(held().saturating_sub(before)),
    );
    hub
}

// ---------------------------------------------------------------------------
// The measurements
// ---------------------------------------------------------------------------

#[test]
#[ignore = "a measurement: run it by name with --ignored --nocapture"]
fn first_catch_up() {
    let (feed, clients) = runtimes();
    println!("\n== First catch-up: 10,000 threads, 5,000 open items, 200 outcomes, 500 asks ==");
    println!("{}", machine());
    for patternless in [false, true] {
        match patternless {
            false => println!("-- titles of a few plain words out of thirty-two, which deflate well --"),
            true => println!("-- titles of the same length with no pattern, which hardly deflate --"),
        }
        let began = Instant::now();
        let world = world_of(10_000, 5_000, 200, 500, patternless);
        println!(
            "the record is filled by its own commands in {:.1?}; it is at revision {}",
            began.elapsed(),
            world.record.rev()
        );
        let hub = start(&feed, &world, Store::default(), Config::default());
        let slow = clients.block_on(delayed(hub.addr, Duration::from_millis(50)));
        println!("a client with nothing, seven times each way:");
        report_catch_ups(&clients, "loopback", hub.addr, Have::default(), 7);
        report_catch_ups(&clients, "50 ms each way", slow, Have::default(), 7);
        let before = held();
        let probes: Vec<Probe> = clients.block_on(async {
            let mut probes = Vec::new();
            for _ in 0..50 {
                let (mut probe, _) = catch_up(hub.addr, Have::default()).await;
                probe.keep = false;
                probe.forget();
                probes.push(probe);
            }
            probes
        });
        std::thread::sleep(Duration::from_millis(500));
        println!(
            "  with 50 clients connected and caught up, {} more memory is held, the 50 clients of this test \
             included",
            mib(held().saturating_sub(before))
        );
        drop(probes);
        hub.stop();
    }
}

#[test]
#[ignore = "a measurement: run it by name with --ignored --nocapture"]
fn catch_up_after_an_hour_away() {
    let (feed, clients) = runtimes();
    println!("\n== Catch-up after an hour away, with 300 threads running ==");
    println!("{}", machine());
    let world = world(10_000, 5_000, 200, 500);
    let record = &world.record;
    let hub = start(&feed, &world, Store::default(), Config::default());
    let slow = clients.block_on(delayed(hub.addr, Duration::from_millis(50)));
    feed.block_on(hub.level());
    let (probe, first) = clients.block_on(catch_up(hub.addr, Have::default()));
    drop(probe);
    let had = first.rev;

    // The hour. A running thread's row changes about once a second, so
    // each of the 300 changes some 3,600 times; a client that was away is
    // sent each row once, as it is now, however often it changed. Here
    // each changes twenty times. With that: 120 items filed, 80 closed,
    // 30 asks raised, 20 answered, 10 threads made, 40 looked at.
    let began = Instant::now();
    let before = record.rev();
    for round in 0..20u64 {
        for (n, thread) in world.threads[..300].iter().enumerate() {
            record.rename(thread, &words(round * 1_000 + n as u64, 5));
        }
        for n in 0..6 {
            record.item(&world.outcomes[(round as usize * 6 + n) % world.outcomes.len()], &words(round * 77 + n as u64, 7));
        }
        for n in 0..4 {
            record.close(&world.items[round as usize * 4 + n]);
        }
        record.ok(record.owner(), answer(&world.asks[round as usize], "The second one."));
        if round % 2 == 0 {
            record.thread(None, &words(round, 5));
            for n in 0..3 {
                record.ask(&world.threads[2_000 + round as usize * 3 + n], None, &words(round * 5 + n as u64, 6));
            }
        }
        for n in 0..2 {
            record.seen(&record.owner, &world.threads[3_000 + round as usize * 2 + n]);
        }
    }
    println!(
        "the hour: {} commands in {:.1?}; the record went from revision {before} to {}",
        record.rev().0 - before.0,
        began.elapsed(),
        record.rev()
    );
    feed.block_on(hub.level());
    println!("a client that was caught up at revision {had}, seven times each way:");
    report_catch_ups(&clients, "loopback", hub.addr, Have::all(had), 7);
    report_catch_ups(&clients, "50 ms each way", slow, Have::all(had), 7);

    // The same when the hub was started again in that hour: its feed no
    // longer knows what left, and asks the record.
    let hub = feed.block_on(hub.again(Config::default()));
    feed.block_on(hub.level());
    println!("the same after the hub was started again (the record is asked what changed):");
    report_catch_ups(&clients, "loopback", hub.addr, Have::all(had), 7);
    let stats = hub.feed.stats();
    println!("  read from the record {} times for those; {} collections went whole", stats.record_reads, stats.wholes);
    hub.stop();
}

/// The frames of one kind among what a probe kept: how many, their bytes
/// on the line and as JSON.
fn of_kind(probe: &Probe, kind: &str) -> (u64, u64, u64) {
    let (mut frames, mut wire, mut json) = (0, 0, 0);
    for got in &probe.got {
        let Ok(body) = unpack(&got.bytes, 1 << 30) else {
            continue;
        };
        if body.strip_prefix(br#"{"t":""#).is_some_and(|rest| rest.starts_with(kind.as_bytes()) && rest[kind.len()] == b'"') {
            frames += 1;
            wire += got.bytes.len() as u64;
            json += body.len() as u64;
        }
    }
    (frames, wire, json)
}

#[test]
#[ignore = "a measurement: run it by name with --ignored --nocapture"]
fn three_hundred_threads_running() {
    let (feed, clients) = runtimes();
    println!("\n== 300 threads running: the index to 1 client and to 50 ==");
    println!("{}", machine());
    let world = world(10_000, 5_000, 200, 500);
    let empty = held();
    let hub = start(&feed, &world, Store::default(), Config::default());
    println!(
        "each running thread's row changes once a second (300 changes a second, written by a thread of its own), \
         for 20 s"
    );
    for count in [0usize, 1, 50] {
        let mut probes: Vec<Probe> = clients.block_on(async {
            let mut probes = Vec::new();
            for n in 0..count {
                let (mut probe, _) = catch_up(hub.addr, Have::default()).await;
                probe.keep = n == 0;
                probes.push(probe);
            }
            probes
        });
        feed.block_on(hub.level());
        // Whatever followed the catch-up is read before the count begins.
        clients.block_on(async {
            for probe in &mut probes {
                probe.read_for(Duration::from_millis(300)).await;
                probe.forget();
            }
        });
        let before = hub.feed.stats();
        let (cpu, began) = (cpu_of("pill-feed"), Instant::now());
        let record = world.record.clone();
        let running: Vec<ThreadId> = world.threads[..300].to_vec();
        let writer = std::thread::Builder::new()
            .name("pill-writer".into())
            .spawn(move || {
                paced(300.0, Duration::from_secs(20), |n| record.rename(&running[(n % 300) as usize], &words(n, 5)));
            })
            .expect("a thread");
        let probes: Vec<Probe> = clients.block_on(async {
            let mut reading = Vec::new();
            for mut probe in probes {
                reading.push(tokio::spawn(async move {
                    probe.read_for(Duration::from_millis(20_500)).await;
                    probe
                }));
            }
            let mut probes = Vec::new();
            for task in reading {
                probes.push(task.await.expect("the client reads"));
            }
            probes
        });
        writer.join().expect("the writer ends");
        let wall = began.elapsed().as_secs_f64();
        let used = cpu_of("pill-feed").saturating_sub(cpu);
        let after = hub.feed.stats();
        println!(
            "  {count} clients: the feed read {} batches from the record and used {:.2?} of processor in {wall:.1} s \
             ({:.1}% of one core); {} of memory is held that was not before the feed started, this test's \
             clients included",
            after.batches - before.batches,
            used,
            used.as_secs_f64() / wall * 100.0,
            mib(held().saturating_sub(empty)),
        );
        if let Some(first) = probes.first() {
            let (frames, wire, json) = of_kind(first, "rows");
            let all_frames: u64 = probes.iter().map(|probe| probe.frames).sum();
            let all_wire: u64 = probes.iter().map(|probe| probe.wire).sum();
            println!(
                "    one client: {:.1} frames a second of the index, {} a second on the line ({} a second of JSON); \
                 a frame is {} on the line",
                frames as f64 / wall,
                kib((wire as f64 / wall) as u64),
                kib((json as f64 / wall) as u64),
                kib(wire / frames.max(1)),
            );
            println!(
                "    all {count}: {:.0} frames a second, {} a second on the line; the feed says it fell behind for {} \
                 of them",
                all_frames as f64 / wall,
                kib((all_wire as f64 / wall) as u64),
                after.lagged - before.lagged,
            );
        }
        drop(probes);
        std::thread::sleep(Duration::from_millis(300));
    }
    hub.stop();
}

#[test]
#[ignore = "a measurement: run it by name with --ignored --nocapture"]
fn a_piece_from_the_feed_to_a_clients_socket() {
    let (feed, clients) = runtimes();
    println!("\n== A piece: from reaching the feed to leaving on a client's socket, while 300 threads stream ==");
    println!("{}", machine());
    let world = world(10_000, 5_000, 200, 500);
    let store = Store::default();
    let running: Vec<ThreadId> = world.threads[..300].to_vec();
    for thread in &running {
        transcript(&store, thread, 600);
    }
    let hub = start(&feed, &world, store.clone(), Config { measure: true, ..Config::default() });
    println!(
        "each of 300 threads takes 10 pieces a second (3,000 a second in all) and its row changes once a second, \
         for 20 s. Of the threads kept warm for a client, 48 are among them with one client and all 64 with \
         fifty"
    );
    for (count, on_screen) in [(1usize, 4usize), (50, 1)] {
        let mut probes: Vec<Probe> = clients.block_on(async {
            let mut probes = Vec::new();
            for n in 0..count {
                let (mut probe, _) = catch_up(hub.addr, Have::default()).await;
                // Threads that are not kept warm for it.
                for k in 0..on_screen {
                    let thread = running[100 + n * on_screen + k].clone();
                    probe.send(ClientFrame::Open(OpenThread { thread, have: 0 })).await;
                }
                probes.push(probe);
            }
            for probe in &mut probes {
                probe.read_for(Duration::from_millis(300)).await;
                probe.forget();
            }
            probes
        });
        feed.block_on(hub.level());
        clients.block_on(async {
            for probe in &mut probes {
                probe.read_for(Duration::from_millis(200)).await;
                probe.forget();
            }
        });
        hub.feed.delays();
        let before = hub.feed.stats();
        let (cpu, began) = (cpu_of("pill-feed"), Instant::now());
        let record = world.record.clone();
        let renamed = running.clone();
        let index = std::thread::Builder::new()
            .name("pill-writer".into())
            .spawn(move || {
                paced(300.0, Duration::from_secs(20), |n| record.rename(&renamed[(n % 300) as usize], &words(n, 5)));
            })
            .expect("a thread");
        let (saying, said) = (store.clone(), running.clone());
        let pieces = std::thread::Builder::new()
            .name("pill-writer".into())
            .spawn(move || {
                paced(3_000.0, Duration::from_secs(20), |n| {
                    let block = 10_000 + n / 300 / 25;
                    saying.say(&said[(n % 300) as usize], block, true, &format!("{} ", words(n, 6)));
                });
            })
            .expect("a thread");
        let probes: Vec<Probe> = clients.block_on(async {
            let mut reading = Vec::new();
            for mut probe in probes {
                reading.push(tokio::spawn(async move {
                    probe.read_for(Duration::from_millis(20_500)).await;
                    probe
                }));
            }
            let mut probes = Vec::new();
            for task in reading {
                probes.push(task.await.expect("the client reads"));
            }
            probes
        });
        index.join().expect("the writer ends");
        pieces.join().expect("the writer ends");
        let wall = began.elapsed().as_secs_f64();
        let used = cpu_of("pill-feed").saturating_sub(cpu);
        let after = hub.feed.stats();

        // Inside the feed: from taking the piece off the hub's line to the
        // write to the client's socket returning.
        let mut inside: Vec<u64> = hub.feed.delays().into_iter().map(u64::from).collect();
        inside.sort();
        // End to end: from the hub handing the piece over to this client
        // having read it off its socket.
        let mut through: Vec<u64> = Vec::new();
        let (mut live, mut warm, mut rows) = (0u64, 0u64, 0u64);
        for probe in &probes {
            for got in &probe.got {
                match decode::<FeedFrame>(&got.bytes, 1 << 30) {
                    Ok(FeedFrame::Piece(one)) => {
                        live += 1;
                        if let Some(arrived) = store.arrived_at(&one.thread, one.p.seq) {
                            through.push(got.at.saturating_duration_since(arrived).as_micros() as u64);
                        }
                    }
                    Ok(FeedFrame::Pieces(_)) => warm += 1,
                    Ok(FeedFrame::Rows(_)) => rows += 1,
                    _ => {}
                }
            }
        }
        through.sort();
        let each = count as f64 * wall;
        println!(
            "  {count} clients, each with {on_screen} of the threads on screen: {} live pieces; the feed used {:.2?} \
             of processor in {wall:.1} s ({:.1}% of one core) and took {} pieces in",
            live,
            used,
            used.as_secs_f64() / wall * 100.0,
            after.pieces_in - before.pieces_in,
        );
        println!(
            "    inside the feed (off the hub's line to the socket write returning): median {} µs, 99 in 100 within \
             {} µs, the longest {} µs, of {}",
            at_part(&inside, 0.5),
            at_part(&inside, 0.99),
            inside.last().copied().unwrap_or(0),
            inside.len()
        );
        println!(
            "    end to end over loopback (the hub hands it over to the client has read it): median {} µs, 99 in \
             100 within {} µs, the longest {} µs",
            at_part(&through, 0.5),
            at_part(&through, 0.99),
            through.last().copied().unwrap_or(0)
        );
        println!(
            "    a client is sent {:.0} live pieces, {:.0} frames of warm threads' pieces and {:.1} frames of the \
             index a second; {} on the line a second; the feed says it fell behind for {} clients; {} pieces had \
             to be read, {} holes",
            live as f64 / each,
            warm as f64 / each,
            rows as f64 / each,
            kib((probes.iter().map(|probe| probe.wire).sum::<u64>() as f64 / each) as u64),
            after.lagged - before.lagged,
            after.fills - before.fills,
            after.holes - before.holes,
        );
        drop(probes);
        std::thread::sleep(Duration::from_millis(300));
    }
    let stats = hub.feed.stats();
    println!("  at the end the feed keeps {} threads' last pieces, {} of them", stats.tails, kib(stats.tails_bytes as u64));
    hub.stop();
}

#[test]
#[ignore = "a measurement: run it by name with --ignored --nocapture"]
fn opening_a_thread_not_held() {
    let (feed, clients) = runtimes();
    println!("\n== Opening a thread the client does not hold: to its last screenful ==");
    println!("{}", machine());
    let world = world(10_000, 5_000, 200, 500);
    let store = Store::default();
    let long: Vec<ThreadId> = world.threads[2_000..2_040].to_vec();
    for thread in &long {
        transcript(&store, thread, 3_000);
    }
    let hub = start(&feed, &world, store.clone(), Config::default());
    let slow = clients.block_on(delayed(hub.addr, Duration::from_millis(50)));
    println!(
        "a screenful is a thread's last 400 stored pieces, or as many of them as fit 64 KiB. Here a thread has \
         3,000 pieces: turns of eight blocks of text, twenty-five pieces of six words to a block. The store of \
         pieces is in memory: what the hub's own store takes to read 400 pieces comes on top"
    );
    for (name, addr, threads) in [("loopback", hub.addr, &long[..20]), ("50 ms each way", slow, &long[20..])] {
        let reading = store.clone();
        let (times, last, reads) = clients.block_on(async {
            let (mut probe, _) = catch_up(addr, Have::default()).await;
            probe.read_for(Duration::from_millis(1_500)).await;
            let reads = reading.reads();
            let mut times = Vec::new();
            let mut last = (0u64, 0u64, 0usize, 0u64);
            for thread in threads {
                probe.forget();
                let asked = Instant::now();
                probe.send(ClientFrame::Open(OpenThread { thread: thread.clone(), have: 0 })).await;
                let came = probe
                    .until(Duration::from_secs(30), |bytes| {
                        matches!(decode::<FeedFrame>(bytes, 1 << 30), Ok(FeedFrame::Pieces(run)) if &run.thread == thread && run.live)
                    })
                    .await
                    .expect("the thread opens");
                times.push(came - asked);
                if let Some(got) = probe.got.last() {
                    if let Ok(FeedFrame::Pieces(run)) = decode::<FeedFrame>(&got.bytes, 1 << 30) {
                        let json = unpack(&got.bytes, 1 << 30).map_or(0, |body| body.len() as u64);
                        let stored = run.pieces.last().map_or(0, |piece| piece.seq - run.after);
                        last = (got.bytes.len() as u64, json, run.pieces.len(), stored);
                    }
                }
                probe.send(ClientFrame::Close(CloseThread { thread: thread.clone() })).await;
            }
            (times, last, reading.reads() - reads)
        });
        println!(
            "  {name}: asked to last screenful read, {}, of {} threads; one frame of {} on the line ({} of JSON): \
             {} stored pieces as {} joined",
            spread(&times),
            times.len(),
            kib(last.0),
            kib(last.1),
            last.3,
            last.2
        );
        println!(
            "    the store of pieces was read {reads} times for those; the first five in order: {:.1?}",
            &times[..5]
        );
    }
    hub.stop();
}
