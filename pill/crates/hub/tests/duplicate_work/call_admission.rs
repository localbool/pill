//! A busy hub says so at once (`hub_busy`), never by a node's thirty
//! seconds of silence; parked long polls never hold a short call out; a
//! read the hub may stop says where it stalled before the node gives up on
//! it, while a command is never cut short; and a change asked for again
//! under its idempotency key is made once.
//!
//! Run with `cargo test -p pill-hub --test duplicate_work call_admission::`.

use crate::common;

use std::collections::HashMap;
use std::time::{Duration, Instant};

use common::*;
use pill_hub::tools::ToolLimits;
use pill_hub::{Config, Hub, ManualClock, ToolSurfaces};
use pill_proto::wire::{HubFrame, NodeFrame, ToolCallFrame, ToolResult};
use pill_proto::{NodeId, ThreadId};
use pill_record::RecordStore;
use serde_json::{json, Value};

struct World {
    _scratch: Scratch,
    hub: Hub,
    member: Client,
    node: StandIn,
    project: String,
}

async fn start(name: &str) -> World {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = std::sync::Arc::new(ManualClock::at(1_900_000_000_000));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    config.tool_surface = ToolSurfaces::default();
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    member.harness("a-harness");
    let node_id = NodeId::parse("nod_01JD0000000000000000000061").unwrap();
    let key = "the-key-of-the-busy-node";
    member.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    let (project, _) = member.project_with("Work", json!({ "harness": "a-harness" }));
    let node = StandIn::welcomed_asking(&format!("ws://{}", hub.node_address()), node_id.as_str(), key, &["a-harness"]).await;
    World { _scratch: scratch, hub, member, node, project }
}

/// A thread in the project's workhorse role, its turn under way.
async fn worker(w: &mut World, title: &str) -> ThreadId {
    let roles = w.member.get("rows", json!({ "kind": "role" }));
    let role = roles
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["row"]["scope"]["project"] == w.project && row["row"]["project_role"] == "workhorse"))
        .and_then(|row| row["row"]["id"].as_str())
        .expect("the project's workhorse role")
        .to_owned();
    w.member.done("role.update", json!({ "role": role, "harness": "a-harness" }));
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": title, "project": w.project, "role": role })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "a role's work".into(), hidden: false, scope: None });
    let applied = w.hub.record.apply(pill_proto::Envelope::new(format!("make-{title}"), pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.expect("the thread is made");
    let thread = match applied.output {
        pill_proto::Output::Created { row } => row.id,
        other => panic!("{other:?}"),
    };
    let id = thread_id(&thread);
    w.member.done("thread.send", json!({ "thread": thread, "text": "Begin" }));
    let turn = w
        .node
        .until("the thread's turn", |frame| match frame {
            HubFrame::StartTurn(turn) if turn.thread == id => Some(turn.id.clone()),
            _ => None,
        })
        .await;
    w.node.applied(&turn).await;
    id
}

/// A read that waits on the shared readers: a parity read over a whole
/// collection, read with the caller's whole sight (`reads::sight`).
fn shared_read() -> Value {
    json!({ "collection": "projects" })
}

fn frame(call: &str, thread: &ThreadId, tool: &str, arguments: Value) -> NodeFrame {
    NodeFrame::ToolCall(ToolCallFrame { call: call.into(), thread: thread.clone(), tool: tool.into(), arguments, at: now_ms() })
}

/// The answers to `calls`, however they come in.
async fn answers(w: &mut World, calls: &[&str]) -> HashMap<String, ToolResult> {
    let mut got: HashMap<String, ToolResult> = HashMap::new();
    w.node
        .until("the calls' answers", |frame| {
            if let HubFrame::ToolResult(result) = frame {
                if calls.contains(&result.call.as_str()) {
                    got.insert(result.call.clone(), result.clone());
                }
            }
            (got.len() == calls.len()).then_some(())
        })
        .await;
    got
}

async fn call(w: &mut World, id: &str, thread: &ThreadId, tool: &str, arguments: Value) -> Result<Value, String> {
    w.node.send(&frame(id, thread, tool, arguments)).await;
    let result = answers(w, &[id]).await.remove(id).unwrap();
    match result.error {
        Some(why) => Err(why),
        None => Ok(serde_json::from_str(&result.content).unwrap_or_else(|_| json!(result.content))),
    }
}

/// Lets the readers it holds go, once opened (or dropped).
struct Gate {
    open: std::sync::Mutex<bool>,
    turned: std::sync::Condvar,
}

impl Gate {
    /// Waits until the gate is opened, at most thirty seconds.
    fn pass(&self) {
        let mut open = self.open.lock().unwrap();
        let until = Instant::now() + Duration::from_secs(30);
        while !*open {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return;
            }
            open = self.turned.wait_timeout(open, left).unwrap().0;
        }
    }

    fn open(&self) {
        *self.open.lock().unwrap() = true;
        self.turned.notify_all();
    }
}

/// Every reader of the record, held until [`Held::release`].
struct Held {
    gate: std::sync::Arc<Gate>,
    reads: Vec<tokio::task::JoinHandle<()>>,
}

impl Held {
    /// Lets every reader go and waits for their reads to end.
    async fn release(mut self) {
        self.gate.open();
        for read in std::mem::take(&mut self.reads) {
            read.await.unwrap();
        }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        self.gate.open();
    }
}

/// Every shared reader of the record held, each known to be inside its
/// read before this returns: a read on the shared queue (a parity read's
/// caller's whole sight, `reads::sight`, as `record_rows` of the projects
/// reads it; a channel's or a filtered board read) waits behind them until
/// they are let go. A call's own gate (who its thread is), the parity
/// reads' bounded paths (`reply_formats`, `page_read`, `job_output`, ...)
/// and the record's other short reads go on the fast readers
/// (`Record::read_fast`) and never wait here.
async fn hold_readers(w: &World) -> Held {
    let gate = std::sync::Arc::new(Gate { open: std::sync::Mutex::new(false), turned: std::sync::Condvar::new() });
    let (inside, mut entered) = tokio::sync::mpsc::unbounded_channel::<()>();
    let reads = (0..w.hub.record.readers())
        .map(|_| {
            let (record, gate, inside) = (w.hub.record.clone(), gate.clone(), inside.clone());
            tokio::spawn(async move {
                record
                    .read(move |_| {
                        let _ = inside.send(());
                        gate.pass();
                        Ok(())
                    })
                    .await
                    .unwrap();
            })
        })
        .collect();
    for _ in 0..w.hub.record.readers() {
        tokio::time::timeout(Duration::from_secs(10), entered.recv()).await.ok().flatten().expect("every reader held");
    }
    Held { gate, reads }
}

/// The record's one writer held, known to be inside the hold before this
/// returns: every command sent after waits behind it until it is let go.
async fn hold_writer(w: &World) -> Held {
    let gate = std::sync::Arc::new(Gate { open: std::sync::Mutex::new(false), turned: std::sync::Condvar::new() });
    let (inside, mut entered) = tokio::sync::mpsc::unbounded_channel::<()>();
    let (record, held) = (w.hub.record.clone(), gate.clone());
    let hold = tokio::spawn(async move {
        record
            .maintain(move |_| {
                let _ = inside.send(());
                held.pass();
                Ok(())
            })
            .await
            .unwrap();
    });
    tokio::time::timeout(Duration::from_secs(10), entered.recv()).await.ok().flatten().expect("the writer held");
    Held { gate, reads: vec![hold] }
}

/// Whether the job's end still waits on `thread`, and how many of its
/// waiting `job-ended:` messages name the job.
async fn end_waits(w: &World, job: &str, thread: &ThreadId) -> (bool, usize) {
    let (job, thread) = (job.to_owned(), thread.clone());
    w.hub
        .record
        .read(move |store| {
            let row = store.find::<pill_proto::Job>(&job)?.expect("the job");
            let waits = store.job_end_waits(&row, &thread)?;
            let queued = store.find::<pill_proto::Thread>(thread.as_str())?.map(|t| serde_json::to_value(&t).unwrap()["queued"].clone()).unwrap_or_default();
            let naming = queued
                .as_array()
                .map(|queued| {
                    queued
                        .iter()
                        .filter(|m| m["id"].as_str().unwrap_or_default().starts_with(pill_record::JOB_ENDED_MSG))
                        .filter(|m| m["job_ended"].as_array().is_some_and(|ended| ended.iter().any(|e| e["job"] == job.as_str())))
                        .count()
                })
                .unwrap_or(0);
            Ok((waits, naming))
        })
        .await
        .unwrap()
}

fn busy(why: &str) -> Value {
    let busy: Value = serde_json::from_str(why).unwrap_or_else(|_| panic!("not JSON: {why}"));
    assert_eq!(busy["error"], "hub_busy", "{why}");
    assert_eq!(busy["phase"], "queue_wait", "{why}");
    let after = busy["retry_after_ms"].as_u64().unwrap_or_else(|| panic!("{why}"));
    assert!((250..=2_000).contains(&after), "{why}");
    busy
}

/// With every short call's turn taken, another is told the hub is busy
/// within its acquire timeout, far inside the node's thirty seconds; the
/// refusal is not kept, so the same call sent again once a turn is free is
/// done. Nothing is left in flight.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_call_past_the_hubs_turns_is_told_busy_at_once_and_done_when_sent_again() {
    let mut w = start("busy-short").await;
    let thread = worker(&mut w, "Busy").await;
    w.hub.tools.set_limits(ToolLimits { max_short_in_flight: 2, acquire_timeout: Duration::from_millis(100), ..ToolLimits::default() });
    let held = hold_readers(&w).await;
    w.node.send(&frame("s1", &thread, "record_rows", shared_read())).await;
    w.node.send(&frame("s2", &thread, "record_rows", shared_read())).await;
    wait("both turns taken", Duration::from_secs(5), || (w.hub.tools.active_calls() == 2).then_some(()));

    let asked = Instant::now();
    let why = call(&mut w, "s3", &thread, "reply_formats", json!({})).await.unwrap_err();
    assert!(asked.elapsed() < Duration::from_secs(2), "told at once, not after a wait: {:?}", asked.elapsed());
    let busy = busy(&why);
    assert_eq!(busy["tool"], "reply_formats");
    assert!(busy["in_flight"].as_u64() >= Some(2), "{busy}");
    let log = w.hub.tools.call_log_for_tests();
    assert!(log.iter().any(|line| line.starts_with("pill-hub: hub_busy reason=short_pool tool=reply_formats") && line.contains("cap=2")), "{log:?}");

    held.release().await;
    let done = answers(&mut w, &["s1", "s2"]).await;
    assert!(done.values().all(|result| result.error.is_none()), "{done:?}");
    // The same call again: done, not answered from the refusal.
    let again = call(&mut w, "s3", &thread, "reply_formats", json!({})).await;
    assert!(again.is_ok(), "{again:?}");
    wait("nothing in flight", Duration::from_secs(5), || (w.hub.tools.in_flight_for_tests() == 0 && w.hub.tools.active_calls() == 0).then_some(()));
    w.node.close().await;
    w.hub.stop().await;
}

/// Each answer that says nothing of the call (busy, or a read that was late)
/// goes under an id of its own, with the thread as its second part; the real
/// answer to the same call goes under the call's. A node that takes each id
/// once never passes over the real one as the busy one again
/// (itm_01MAG1TKSCJ538VP4VX1DKNATX).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_busy_or_late_answer_never_goes_under_the_id_of_the_real_one() {
    let mut w = start("busy-ids").await;
    let thread = worker(&mut w, "Busy ids").await;
    w.hub.tools.set_limits(ToolLimits { max_short_in_flight: 1, acquire_timeout: Duration::from_millis(100), ..ToolLimits::default() });
    let held = hold_readers(&w).await;
    w.node.send(&frame("s1", &thread, "record_rows", shared_read())).await;
    wait("the one turn taken", Duration::from_secs(5), || (w.hub.tools.active_calls() == 1).then_some(()));

    let own = format!("tool-result:{thread}:s2");
    let mut passing = Vec::new();
    for _ in 0..2 {
        w.node.send(&frame("s2", &thread, "record_rows", shared_read())).await;
        let result = answers(&mut w, &["s2"]).await.remove("s2").unwrap();
        busy(result.error.as_deref().expect("busy"));
        passing.push(result.id);
    }
    held.release().await;
    let first = answers(&mut w, &["s1"]).await.remove("s1").unwrap();
    assert_eq!((first.id, first.error), (format!("tool-result:{thread}:s1"), None));

    // Late on a read: the same.
    w.hub.tools.set_read_deadline(Duration::from_millis(300));
    let held = hold_readers(&w).await;
    w.node.send(&frame("s2", &thread, "record_rows", shared_read())).await;
    let late = answers(&mut w, &["s2"]).await.remove("s2").unwrap();
    assert!(late.error.as_deref().is_some_and(|why| why.starts_with("hub tool timeout after 300ms")), "{late:?}");
    passing.push(late.id);
    held.release().await;

    for id in &passing {
        let ulid = id.strip_prefix(&format!("{own}:transient:")).unwrap_or_else(|| panic!("{id}"));
        assert!(ulid.len() == 26 && ulid.chars().all(|c| c.is_ascii_alphanumeric()), "{id}");
        assert_eq!(id.split(':').nth(1).and_then(|part| ThreadId::parse(part).ok()), Some(thread.clone()), "{id}");
    }
    assert_eq!(passing.iter().collect::<std::collections::HashSet<_>>().len(), 3, "each its own: {passing:?}");

    // The same call once the hub has room, and sent again after it is
    // answered (a reconnect): the call's own id both times.
    w.hub.tools.set_read_deadline(Duration::from_secs(20));
    for _ in 0..2 {
        w.node.send(&frame("s2", &thread, "record_rows", shared_read())).await;
        let result = answers(&mut w, &["s2"]).await.remove("s2").unwrap();
        assert_eq!((result.id.as_str(), &result.error), (own.as_str(), &None));
    }
    w.node.close().await;
    w.hub.stop().await;
}

/// Long polls parked to their cap hold no short call out: a short call is
/// done at once beside them, and only another long poll is told busy.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn parked_long_polls_never_hold_a_short_call_out() {
    let mut w = start("busy-long").await;
    let thread = worker(&mut w, "Parked").await;
    w.member.done("board.create_channel", json!({ "project": w.project, "path": "chores/todo" }));
    w.hub.tools.set_limits(ToolLimits { max_short_in_flight: 1, max_long_poll_in_flight: 2, acquire_timeout: Duration::from_millis(100), ..ToolLimits::default() });
    let poll = || json!({ "channel": "chores/", "after": 1, "wait": 30 });
    w.node.send(&frame("l1", &thread, "board_read", poll())).await;
    w.node.send(&frame("l2", &thread, "board_read", poll())).await;
    wait("both polls parked", Duration::from_secs(5), || (w.hub.tools.active_calls() == 2).then_some(()));

    let asked = Instant::now();
    let short = call(&mut w, "s1", &thread, "reply_formats", json!({})).await;
    assert!(short.is_ok(), "{short:?}");
    assert!(asked.elapsed() < Duration::from_secs(2), "{:?}", asked.elapsed());
    let why = call(&mut w, "l3", &thread, "board_read", poll()).await.unwrap_err();
    assert_eq!(busy(&why)["tool"], "board_read");
    assert!(w.hub.tools.call_log_for_tests().iter().any(|line| line.starts_with("pill-hub: hub_busy reason=long_poll_pool tool=board_read")), "{:?}", w.hub.tools.call_log_for_tests());
    w.node.close().await;
    w.hub.stop().await;
}

/// A full queue of reads turns a call away at once, with the queue's
/// depth; the hub's own reads are never turned away, and are done once
/// the readers are free.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_full_read_queue_turns_calls_away_and_never_the_hubs_own_reads() {
    let mut w = start("busy-queue").await;
    let thread = worker(&mut w, "Queued").await;
    w.hub.tools.set_limits(ToolLimits { max_read_queue: 2, ..ToolLimits::default() });
    let held = hold_readers(&w).await;
    let own: Vec<_> = (0..3)
        .map(|_| {
            let record = w.hub.record.clone();
            tokio::spawn(async move { record.read(|store| Ok(store.revision())).await })
        })
        .collect();
    wait("the hub's reads queued", Duration::from_secs(5), || (w.hub.record.read_queue_depth() >= 3).then_some(()));

    let asked = Instant::now();
    let why = call(&mut w, "q1", &thread, "reply_formats", json!({})).await.unwrap_err();
    assert!(asked.elapsed() < Duration::from_secs(1), "{:?}", asked.elapsed());
    let depth = busy(&why)["queue_depth"].as_u64().unwrap_or_default();
    assert!(depth >= 3, "{why}");
    let log = w.hub.tools.call_log_for_tests();
    assert!(log.iter().any(|line| line.starts_with("pill-hub: hub_busy reason=read_queue tool=reply_formats") && line.contains("cap=2")), "{log:?}");
    held.release().await;
    for read in own {
        assert!(read.await.unwrap().is_ok(), "the hub's own reads are done");
    }
    // Every read waited for is counted out again.
    wait("the readers' queue drained", Duration::from_secs(10), || (w.hub.record.read_queue_depth() == 0).then_some(()));
    // The same call again, as a client retries a busy hub: done.
    let mut again = Err(String::new());
    for _ in 0..5 {
        again = call(&mut w, "q1", &thread, "reply_formats", json!({})).await;
        match &again {
            Err(why) if why.contains("hub_busy") => tokio::time::sleep(Duration::from_millis(busy(why)["retry_after_ms"].as_u64().unwrap_or(250))).await,
            _ => break,
        }
    }
    assert!(again.is_ok(), "{again:?}");
    w.node.close().await;
    w.hub.stop().await;
}

/// A read the hub may stop, stuck behind the record's readers past the
/// hub's deadline, answers where it stalled and where its time went, and
/// is logged as slow; a command stuck the same way is never cut short.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_read_past_the_hubs_deadline_says_where_it_stalled_and_a_command_is_never_cut_short() {
    let mut w = start("busy-deadline").await;
    let thread = worker(&mut w, "Stalled").await;
    w.hub.tools.set_read_deadline(Duration::from_millis(300));
    w.hub.tools.set_slow_call_ms(100);
    let held = hold_readers(&w).await;

    let asked = Instant::now();
    let why = call(&mut w, "r1", &thread, "record_rows", shared_read()).await.unwrap_err();
    assert!(asked.elapsed() < Duration::from_millis(1_500), "{:?}", asked.elapsed());
    assert!(why.starts_with("hub tool timeout after 300ms (phase=store_read_wait, queue_wait_ms="), "{why}");
    for part in ["store_ms=", "handler_ms=", "in_flight=", "tool=record_rows"] {
        assert!(why.contains(part), "{part}: {why}");
    }
    let log = w.hub.tools.call_log_for_tests();
    let slow = log.iter().find(|line| line.contains("call=r1")).unwrap_or_else(|| panic!("{log:?}"));
    for part in ["slow tool call", "tool=record_rows", "phase=store_read_wait", "total_ms=", "queue_wait_ms=", "handler_ms=", "store_ms=", "in_flight=", "response_bytes=", "long_poll=false"] {
        assert!(slow.contains(part), "{part}: {slow}");
    }

    held.release().await;

    // A command behind the record's writer waits it out past the read
    // deadline, never cut short, and is done once it is let go.
    let writer = hold_writer(&w).await;
    w.node.send(&frame("w1", &thread, "board_post", json!({ "channel": "chores/todo", "body": "made after the stall" }))).await;
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(w.hub.tools.in_flight_for_tests(), 1, "the command still waits, three deadlines on");
    assert_eq!(w.hub.tools.started_for_tests(&thread, "w1"), Some(true), "begun: it waits on the writer, not for its turn");
    writer.release().await;
    let posted = answers(&mut w, &["w1"]).await.remove("w1").unwrap();
    assert_eq!(posted.error, None, "{posted:?}");
    // Not kept: the same read again is done.
    assert!(call(&mut w, "r1", &thread, "record_rows", shared_read()).await.is_ok());
    w.node.close().await;
    w.hub.stop().await;
}

/// A thread reading a job that ended never waits for the record's writer:
/// with the writer held, `job_output` answers inside the read deadline and
/// the note that the end was seen waits in the writer's queue. Once the
/// writer is let go the note is made (the end no longer waits on the
/// thread, its `job-ended:` message gone), and a read after that queues
/// nothing more.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn reading_an_ended_job_never_waits_for_the_writer_and_notes_the_read_once() {
    let mut w = start("busy-job-output").await;
    let thread = worker(&mut w, "Reads").await;
    // Started by the member, so no ask stands between; its end wakes the
    // thread all the same.
    let job = w.member.created("job.start", json!({ "thread": thread, "command": "echo built", "notify_on_end": true }));
    let end: pill_proto::Command = serde_json::from_value(json!({ "name": "hub.job_state", "args": { "job": job, "state": "done", "exit_code": 0 } })).unwrap();
    w.hub.record.hub("end-the-job", end).await.expect("the job ends");
    let (waits, naming) = end_waits(&w, &job, &thread).await;
    assert!(waits && naming == 1, "its end waits on the thread, one `job-ended:` message naming it: {waits} {naming}");
    w.hub.tools.set_read_deadline(Duration::from_millis(300));

    // (1) The writer held: the read answers at once, its note queued.
    let held = hold_writer(&w).await;
    let before = w.hub.record.write_queue_depth();
    let asked = Instant::now();
    let read = call(&mut w, "o1", &thread, "job_output", json!({ "job": job })).await.unwrap_or_else(|why| panic!("the read waited for the writer: {why}"));
    assert!(asked.elapsed() < Duration::from_millis(1_500), "{:?}", asked.elapsed());
    assert_eq!(read["job"], job.as_str(), "{read}");
    assert!(["done", "failed", "stopped"].contains(&read["state"].as_str().unwrap_or_default()), "{read}");
    assert!(w.hub.record.write_queue_depth() > before, "the read's note waits in the writer's queue");

    // (2) Let go, the note is made, behind the same queue: the end no
    // longer waits on the thread, and its message is gone.
    held.release().await;
    w.hub.record.maintain(|_| Ok(())).await.expect("every command before it is done");
    assert_eq!(end_waits(&w, &job, &thread).await, (false, 0), "the read took the end's wake back");

    // (3) Read again with the writer held: answered at once, nothing queued.
    let held = hold_writer(&w).await;
    let before = w.hub.record.write_queue_depth();
    let read = call(&mut w, "o2", &thread, "job_output", json!({ "job": job })).await.unwrap_or_else(|why| panic!("the second read waited for the writer: {why}"));
    assert_eq!(read["job"], job.as_str(), "{read}");
    assert_eq!(w.hub.record.write_queue_depth(), before, "a read of an end already seen queues no note");
    held.release().await;
    w.node.close().await;
    w.hub.stop().await;
}

/// One item read by its `id` answers at once while every shared reader is
/// held and more reads wait behind them (a burst's long ones), as
/// `reply_formats` does, with its project named or not; a list of the same
/// items waits its turn.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_item_by_its_id_never_waits_behind_the_shared_readers() {
    let mut w = start("busy-item-by-id").await;
    let thread = worker(&mut w, "Looks up").await;
    let filed = w.member.done("item.file", json!({ "project": w.project, "title": "Reword the sign-in error", "auto_dispatch": false }));
    let item = filed["output"]["item"].as_str().unwrap_or_else(|| panic!("no item in {filed}")).to_owned();
    let waiting = w.member.done("item.file", json!({ "project": w.project, "title": "Ship the sign-in page", "auto_dispatch": false, "waits_on": [{ "on": { "kind": "item", "item": item } }] }));
    assert!(waiting["output"]["item"].is_string(), "{waiting}");
    let one = json!({ "collection": "items", "id": item, "project": w.project });
    let before = call(&mut w, "i0", &thread, "record_rows", one.clone()).await.unwrap();
    assert_eq!((&before["total"], &before["rows"][0]["id"], &before["rows"][0]["behind"]), (&json!(1), &json!(item), &json!(1)), "{before}");

    w.hub.tools.set_read_deadline(Duration::from_millis(2_000));
    let held = hold_readers(&w).await;
    let list = json!({ "collection": "items", "project": w.project });
    w.node.send(&frame("list", &thread, "record_rows", list)).await;
    wait("the list, waiting for a reader", Duration::from_secs(10), || {
        w.hub.tools.in_flight_times_for_tests(&thread, "list").filter(|times| times.phase == pill_hub::record::CallPhase::StoreReadWait).map(|_| ())
    });
    for (id, args) in [("i1", one.clone()), ("i2", json!({ "collection": "items", "id": item }))] {
        let asked = Instant::now();
        let told = call(&mut w, id, &thread, "record_rows", args).await.unwrap_or_else(|why| panic!("{id}: {why}"));
        assert!(asked.elapsed() < Duration::from_millis(1_500), "{id}: {:?}", asked.elapsed());
        assert_eq!(told["rows"], before["rows"], "{id}");
    }
    held.release().await;
    w.node.close().await;
    w.hub.stop().await;
}

/// A change asked for again under its idempotency key, by another call, is
/// made once and says it was given back again; the same key for another
/// change is refused and changes nothing; a key that is not one is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_change_asked_again_under_its_key_is_made_once() {
    let mut w = start("idempotent").await;
    let thread = worker(&mut w, "Retries").await;
    w.member.done("board.create_channel", json!({ "project": w.project, "path": "chores/todo" }));
    let post = |body: &str, key: Value| json!({ "channel": "chores/todo", "body": body, "idempotency_key": key });

    let first = call(&mut w, "p1", &thread, "board_post", post("only once, please", json!("post-1"))).await.unwrap();
    assert!(first.get("replayed").is_none(), "a change made now says nothing more: {first}");
    let again = call(&mut w, "p2", &thread, "board_post", post("only once, please", json!("post-1"))).await.unwrap();
    assert_eq!(again["replayed"], json!(true), "{again}");
    assert_eq!(again["output"], first["output"]);
    assert_eq!(again["revision"], first["revision"]);
    // The same call sent again, as after a reconnect: its first answer.
    let resent = call(&mut w, "p1", &thread, "board_post", post("only once, please", json!("post-1"))).await.unwrap();
    assert_eq!(resent, first);
    let other = call(&mut w, "p3", &thread, "board_post", post("another change", json!("post-1"))).await.unwrap_err();
    assert!(other.contains("already used for a different command"), "{other}");
    let read = call(&mut w, "r1", &thread, "board_read", json!({ "channel": "chores/todo" })).await.unwrap().to_string();
    assert_eq!(read.matches("only once, please").count(), 1, "{read}");
    assert_eq!(read.matches("another change").count(), 0, "{read}");

    for (n, key) in [json!(""), json!(42), json!("k".repeat(129))].into_iter().enumerate() {
        let why = call(&mut w, &format!("bad-{n}"), &thread, "board_post", post("never made", key)).await.unwrap_err();
        assert!(why.contains("`idempotency_key` must be a non-empty string up to 128 characters"), "{why}");
    }
    let read = call(&mut w, "r2", &thread, "board_read", json!({ "channel": "chores/todo" })).await.unwrap().to_string();
    assert_eq!(read.matches("never made").count(), 0, "{read}");

    // An item filed twice under one key is one item.
    let project = w.project.clone();
    let item = |key: &str| json!({ "title": "Sweep the floor", "project": project, "idempotency_key": key });
    let filed = call(&mut w, "i1", &thread, "item_file", item("file-1")).await.unwrap();
    let again = call(&mut w, "i2", &thread, "item_file", item("file-1")).await.unwrap();
    assert_eq!(again["replayed"], json!(true), "{again}");
    assert_eq!(again["output"], filed["output"]);
    w.node.close().await;
    w.hub.stop().await;
}

/// A thread's blind retry of a `board_post` (its first call timed out),
/// sent with no idempotency key under another call id, is the message the
/// record kept: told `replayed: true` with a `note` saying so and the same
/// `seq`, never a second message. So too through `tool_run` (unwrapped to
/// `board_post`, as a tiered node sends it).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_retried_board_post_under_another_call_id_is_the_same_message_said_so() {
    let mut w = start("retry-dedup").await;
    let thread = worker(&mut w, "Retries").await;
    w.member.done("board.create_channel", json!({ "project": w.project, "path": "chores/todo" }));
    let post = || json!({ "channel": "chores/todo", "body": "posted once, retried blind" });
    let seq = |answer: &Value| answer["output"]["board"]["seq"].as_u64().unwrap_or_else(|| panic!("no seq in {answer}"));

    let first = call(&mut w, "b1", &thread, "board_post", post()).await.unwrap();
    assert!(first.get("replayed").is_none() && first.get("note").is_none(), "a message posted now says nothing more: {first}");
    // Its retry, under another call id: the message kept, said so.
    let again = call(&mut w, "b2", &thread, "board_post", post()).await.unwrap();
    assert_eq!(again["replayed"], json!(true), "{again}");
    assert!(again["note"].as_str().is_some_and(|note| note.starts_with("Matched your identical message")), "{again}");
    assert_eq!(seq(&again), seq(&first), "{again}");
    // Through `tool_run`, under a third call id: the same.
    let run = call(&mut w, "b3", &thread, "tool_run", json!({ "name": "board_post", "args": post() })).await.unwrap();
    assert_eq!(run["replayed"], json!(true), "{run}");
    assert!(run["note"].as_str().is_some_and(|note| note.starts_with("Matched your identical message")), "{run}");
    assert_eq!(seq(&run), seq(&first), "{run}");

    let read = call(&mut w, "r1", &thread, "board_read", json!({ "channel": "chores/todo" })).await.unwrap().to_string();
    assert_eq!(read.matches("posted once, retried blind").count(), 1, "{read}");
    w.node.close().await;
    w.hub.stop().await;
}

/// An `ask_raise` like another thread's open ask is told of it
/// (`advisories`); its blind retry under another call id is the ask it
/// raised, said so, and looked up against nothing: no `advisories`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_retried_ask_raise_is_the_same_ask_and_skips_the_collision_lookup() {
    // A debug build under load never drops the advisory waited for here.
    std::env::set_var("PILL_HUB_COLLISION_READ_MS", "10000");
    let mut w = start("retry-dedup-ask").await;
    let other = worker(&mut w, "Asked before").await;
    let thread = worker(&mut w, "Asks and retries").await;
    let ask = |title: &str, question: &str| {
        json!({ "title": title, "context": "Context for the member.", "blocking": false, "parts": [{ "id": "d", "kind": "choice", "question": question, "required": true, "options": [{ "id": "a", "label": "Yes", "consequence": "." }, { "id": "b", "label": "No", "consequence": "." }] }] })
    };
    let id = |answer: &Value| answer["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("no ask in {answer}")).to_owned();
    let theirs = call(&mut w, "a0", &other, "ask_raise", ask("Rotate the gateway signing key", "Rotate the gateway signing key tonight?")).await.unwrap();

    let mine = || ask("Gateway signing key rotation", "Rotate the gateway signing key this week?");
    let first = call(&mut w, "a1", &thread, "ask_raise", mine()).await.unwrap();
    assert!(first.get("replayed").is_none(), "{first}");
    assert!(first["advisories"].as_array().is_some_and(|found| found.iter().any(|one| one["id"] == json!(id(&theirs)))), "the first raise is told of the ask like it: {first}");
    let again = call(&mut w, "a2", &thread, "ask_raise", mine()).await.unwrap();
    assert_eq!((id(&again), &again["replayed"]), (id(&first), &json!(true)), "{again}");
    assert!(again["note"].as_str().is_some_and(|note| note.starts_with("Matched your identical open ask")), "{again}");
    assert!(again.get("advisories").is_none(), "nothing new collides with an ask given back: {again}");
    w.node.close().await;
    w.hub.stop().await;
}

/// A claim that waited in line and claimed on a later try, asked for again
/// under its key, is that claim given back, never a second one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_waiting_claim_asked_again_under_its_key_is_the_same_claim() {
    let mut w = start("idempotent-claim").await;
    let thread = worker(&mut w, "Claims").await;
    w.member.done("board.create_channel", json!({ "project": w.project, "path": "chores/todo" }));
    let claim = || json!({ "ready": "chores/", "wait": 20, "idempotency_key": "claim-1" });
    w.node.send(&frame("c1", &thread, "board_task_claim", claim())).await;
    // Its first try was made, and refused (nothing ready), before any task
    // is: the claim that follows is a later try under the same id.
    wait("the claim's first try, refused", Duration::from_secs(10), || w.hub.tools.in_flight_times_for_tests(&thread, "c1").filter(|times| times.writes >= 1).map(|_| ()));
    w.member.done("board.task_create", json!({ "project": w.project, "channel": "chores/todo", "text": "Sweep" }));
    w.member.done("board.task_create", json!({ "project": w.project, "channel": "chores/todo", "text": "Mop" }));
    let first = answers(&mut w, &["c1"]).await.remove("c1").unwrap();
    assert_eq!(first.error, None, "{first:?}");
    let first: Value = serde_json::from_str(&first.content).unwrap();
    let again = call(&mut w, "c2", &thread, "board_task_claim", claim()).await.unwrap();
    assert_eq!(again["replayed"], json!(true), "{again}");
    let seq = |answer: &Value| claim_seq(answer).unwrap_or_else(|| panic!("no claim in {answer}"));
    assert_eq!(seq(&again), seq(&first), "the same claim, not the other task");
    w.node.close().await;
    w.hub.stop().await;
}

/// The seq of the claim an answer holds, wherever it is in it.
fn claim_seq(value: &Value) -> Option<u64> {
    match value {
        Value::Object(map) => map.get("claim").and_then(|claim| claim.get("seq")).and_then(Value::as_u64).or_else(|| map.values().find_map(claim_seq)),
        Value::Array(items) => items.iter().find_map(claim_seq),
        _ => None,
    }
}

/// A task done under an idempotency key, asked again under the key by
/// another call (its answer lost), is that completion given back, though
/// the claim it was done under was let go: the hub fills in the same claim
/// again. The same key for another completion is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_task_done_under_its_key_and_asked_again_is_the_same_completion() {
    let mut w = start("idempotent-complete").await;
    let thread = worker(&mut w, "Completes").await;
    w.member.done("board.create_channel", json!({ "project": w.project, "path": "chores/todo" }));
    w.member.done("board.task_create", json!({ "project": w.project, "channel": "chores/todo", "text": "Sweep" }));
    let claimed = call(&mut w, "k0", &thread, "board_task_claim", json!({ "ready": "chores/" })).await.unwrap();
    let seq = claim_seq(&claimed).unwrap_or_else(|| panic!("no claim in {claimed}"));
    let complete = |text: &str| json!({ "seq": seq, "text": text, "idempotency_key": "done-1" });

    let first = call(&mut w, "f1", &thread, "board_task_complete", complete("swept")).await.unwrap();
    assert!(first.get("replayed").is_none(), "{first}");
    let again = call(&mut w, "f2", &thread, "board_task_complete", complete("swept")).await.unwrap();
    assert_eq!(again["replayed"], json!(true), "{again}");
    assert_eq!(again["output"], first["output"]);
    assert_eq!(again["revision"], first["revision"]);
    let other = call(&mut w, "f3", &thread, "board_task_complete", complete("mopped")).await.unwrap_err();
    assert!(other.contains("already used for a different command"), "{other}");
    w.node.close().await;
    w.hub.stop().await;
}

/// A long poll that waits by design, woken again and again, is never
/// logged as slow; one whose single read waited past the threshold is,
/// with where.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_long_poll_is_slow_only_when_one_of_its_waits_is() {
    let mut w = start("slow-poll").await;
    let thread = worker(&mut w, "Polls").await;
    w.member.done("board.create_channel", json!({ "project": w.project, "path": "chores/todo" }));
    w.hub.tools.set_slow_call_ms(300);

    // Two seconds on a quiet channel, woken by the tick and by writes.
    w.node.send(&frame("p1", &thread, "board_read", json!({ "channel": "chores/", "after": 1, "wait": 2 }))).await;
    for n in 0..5 {
        w.member.done("board.create_channel", json!({ "project": w.project, "path": format!("other/{n}") }));
    }
    let quiet = answers(&mut w, &["p1"]).await.remove("p1").unwrap();
    assert_eq!(quiet.error, None, "{quiet:?}");
    let log = w.hub.tools.call_log_for_tests();
    assert!(log.iter().all(|line| !line.contains("call=p1")), "a poll waiting by design is not slow: {log:?}");

    // One of its reads stuck behind the readers past the threshold.
    let held = hold_readers(&w).await;
    w.node.send(&frame("p2", &thread, "board_read", json!({ "channel": "chores/", "after": 1, "wait": 1 }))).await;
    wait("the poll's read, waiting for a reader", Duration::from_secs(10), || {
        w.hub.tools.in_flight_times_for_tests(&thread, "p2").filter(|times| times.phase == pill_hub::record::CallPhase::StoreReadWait).map(|_| ())
    });
    tokio::time::sleep(Duration::from_millis(500)).await;
    held.release().await;
    let stuck = answers(&mut w, &["p2"]).await.remove("p2").unwrap();
    assert_eq!(stuck.error, None, "{stuck:?}");
    let log = w.hub.tools.call_log_for_tests();
    let slow = log.iter().find(|line| line.contains("call=p2")).unwrap_or_else(|| panic!("{log:?}"));
    assert!(slow.contains("long_poll=true") && slow.contains("phase=store_read_wait"), "{slow}");
    w.node.close().await;
    w.hub.stop().await;
}

/// Full queues turn the threads' calls away, every command on a full
/// writer's queue and every call on a full readers' queue, while the hub's
/// own reads, writes and ticks are never turned away.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn full_queues_turn_calls_away_and_never_the_hubs_own_work() {
    let mut w = start("busy-write").await;
    let thread = worker(&mut w, "Writes").await;
    w.hub.tools.set_limits(ToolLimits { max_write_queue: 0, ..ToolLimits::default() });
    let why = call(&mut w, "w1", &thread, "board_post", json!({ "channel": "chores/todo", "body": "never made" })).await.unwrap_err();
    assert_eq!(busy(&why)["tool"], "board_post");
    assert!(call(&mut w, "r1", &thread, "reply_formats", json!({})).await.is_ok(), "a read is let in");
    assert!(w.hub.tools.call_log_for_tests().iter().any(|line| line.starts_with("pill-hub: hub_busy reason=write_queue tool=board_post")));

    w.hub.tools.set_limits(ToolLimits { max_write_queue: 0, max_read_queue: 0, ..ToolLimits::default() });
    let why = call(&mut w, "r2", &thread, "reply_formats", json!({})).await.unwrap_err();
    assert_eq!(busy(&why)["tool"], "reply_formats");
    // The hub's own work goes on.
    assert!(w.hub.record.read(|store| Ok(store.revision())).await.is_ok());
    let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "title": "The hub's own", "project": w.project })).unwrap();
    create.origin = Some(pill_proto::ThreadOrigin::Hub { why: "its own work".into(), hidden: true, scope: None });
    let before = w.hub.record.revision();
    w.hub.record.apply(pill_proto::Envelope::new("the-hubs-own-write", pill_proto::Actor::Hub, pill_proto::Command::ThreadCreate(create))).await.expect("the hub's own write");
    assert_ne!(w.hub.record.revision(), before, "the hub's own write is committed");
    w.hub.record.tick();
    w.member.done("board.create_channel", json!({ "project": w.project, "path": "members/own" }));
    w.hub.tools.set_limits(ToolLimits::default());
    assert!(call(&mut w, "w2", &thread, "board_post", json!({ "channel": "chores/todo", "body": "made" })).await.is_ok());
    w.node.close().await;
    w.hub.stop().await;
}

/// A read its node gives up on is stopped and lets go of everything it
/// held: its place in flight, its count and its turn, so the next call is
/// let in. A command given up on before it began its work (still waiting
/// for its turn while a read stuck behind the record's readers holds the
/// only one) is stopped the same way and never done: no
/// answer, nothing on the board. One given up on after it began is let
/// finish and answered. Each is logged with its tool and where it stood.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_call_given_up_by_its_node_lets_go_of_everything_and_says_where_it_stood() {
    let mut w = start("busy-cancel").await;
    let thread = worker(&mut w, "Cancels").await;
    w.member.done("board.create_channel", json!({ "project": w.project, "path": "chores/todo" }));
    // One short turn, and a call waits for it rather than being told busy:
    // set once, as `set_limits` makes new turns (a permit held now would
    // be of the old ones).
    w.hub.tools.set_limits(ToolLimits { max_short_in_flight: 1, acquire_timeout: Duration::from_secs(30), ..ToolLimits::default() });
    let cancel = |call: &str, thread: &ThreadId| NodeFrame::CancelToolCall(pill_proto::wire::CancelToolCall { call: call.into(), thread: thread.clone() });
    let held = hold_readers(&w).await;
    w.node.send(&frame("r1", &thread, "record_rows", shared_read())).await;
    // Begun first, then waiting: its caller's look-up on the fast readers,
    // which may wait for a moment too, is over by the time it begins, so the
    // wait seen after is its read behind the held readers, and stays.
    wait("the read, begun and waiting for a reader", Duration::from_secs(10), || {
        (w.hub.tools.started_for_tests(&thread, "r1") == Some(true)).then_some(())?;
        w.hub.tools.in_flight_times_for_tests(&thread, "r1").filter(|times| times.phase == pill_hub::record::CallPhase::StoreReadWait).map(|_| ())
    });
    assert_eq!((w.hub.tools.in_flight_for_tests(), w.hub.tools.active_calls()), (1, 1), "the read alone, in flight");
    w.node.send(&cancel("r1", &thread)).await;
    wait("the read, stopped and let go", Duration::from_secs(10), || (w.hub.tools.in_flight_for_tests() == 0 && w.hub.tools.active_calls() == 0).then_some(()));
    let log = w.hub.tools.call_log_for_tests();
    assert!(log.iter().any(|line| line.contains("call r1 is no longer waited for by its node: it is stopped (tool=record_rows phase=store_read_wait")), "{log:?}");

    // (a) A command given up on before it began: the one turn held by a
    // read stuck behind the same readers, it waits for that turn, and is
    // stopped where it stands, never sent to the record.
    w.node.send(&frame("r1b", &thread, "record_rows", shared_read())).await;
    wait("the read, begun and holding the one turn", Duration::from_secs(10), || (w.hub.tools.started_for_tests(&thread, "r1b") == Some(true)).then_some(()));
    w.node.send(&frame("w1", &thread, "board_post", json!({ "channel": "chores/todo", "body": "never-posted" }))).await;
    wait("the command, in flight", Duration::from_secs(10), || (w.hub.tools.in_flight_for_tests() == 2 && w.hub.tools.active_calls() == 2).then_some(()));
    assert_eq!(w.hub.tools.started_for_tests(&thread, "w1"), Some(false), "waiting for its turn, it has not begun");
    w.node.send(&cancel("w1", &thread)).await;
    wait("the command, stopped and let go", Duration::from_secs(10), || (w.hub.tools.in_flight_for_tests() == 1 && w.hub.tools.active_calls() == 1).then_some(()));
    let log = w.hub.tools.call_log_for_tests();
    assert!(log.iter().any(|line| line.contains("call w1 is no longer waited for by its node: not started yet, it is stopped and never done (tool=board_post")), "{log:?}");
    w.node.send(&cancel("r1b", &thread)).await;
    wait("the turn's read, stopped and let go", Duration::from_secs(10), || (w.hub.tools.in_flight_for_tests() == 0 && w.hub.tools.active_calls() == 0).then_some(()));
    held.release().await;
    // The one turn is free again: the next call is let in, not told busy;
    // and `w1` is never answered, then or after.
    w.node.send(&frame("r2", &thread, "reply_formats", json!({}))).await;
    let r2 = w
        .node
        .until("the next call's answer", |frame| match frame {
            HubFrame::ToolResult(result) if result.call == "w1" => panic!("a command stopped before it began was answered: {result:?}"),
            HubFrame::ToolResult(result) if result.call == "r2" => Some(result.clone()),
            _ => None,
        })
        .await;
    assert_eq!(r2.error, None, "{r2:?}");
    let quiet_until = Instant::now() + Duration::from_secs(1);
    loop {
        let left = quiet_until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        match w.node.next(left).await {
            Ok(HubFrame::ToolResult(result)) if result.call == "w1" => panic!("a command stopped before it began was answered: {result:?}"),
            Ok(_) => {}
            Err(_) => break,
        }
    }
    // Nothing of it is on the board; a post made now is (the read sees posts).
    assert!(call(&mut w, "w-control", &thread, "board_post", json!({ "channel": "chores/todo", "body": "control-post" })).await.is_ok());
    let board = call(&mut w, "r3", &thread, "board_read", json!({ "channel": "chores/todo", "view": "full" })).await.unwrap().to_string();
    assert!(board.contains("control-post"), "{board}");
    assert!(!board.contains("never-posted"), "a command stopped before it began was done: {board}");

    // (b) A command given up on after it began (a claim sent to the record,
    // waiting there for a task) is let finish, and answered.
    w.node.send(&frame("w2", &thread, "board_task_claim", json!({ "ready": "chores/", "wait": 60 }))).await;
    wait("the claim, begun and waiting", Duration::from_secs(10), || (w.hub.tools.started_for_tests(&thread, "w2") == Some(true)).then_some(()));
    w.node.send(&cancel("w2", &thread)).await;
    wait("the cancel, logged", Duration::from_secs(10), || {
        w.hub.tools.call_log_for_tests().iter().any(|line| line.contains("call w2 is no longer waited for by its node: a command, it is let finish (tool=board_task_claim")).then_some(())
    });
    assert_eq!(w.hub.tools.started_for_tests(&thread, "w2"), Some(true), "still in flight: never stopped midway");
    let seeded = w.member.done("board.task_create", json!({ "project": w.project, "channel": "chores/todo", "text": "Sweep" }));
    let task = seeded["output"]["board"]["seq"].as_u64().unwrap();
    let claimed = answers(&mut w, &["w2"]).await.remove("w2").unwrap();
    assert_eq!(claimed.error, None, "{claimed:?}");
    let claimed: Value = serde_json::from_str(&claimed.content).unwrap();
    assert_eq!(claimed["output"]["board"]["claim"]["seq"], task, "{claimed}");
    wait("nothing in flight", Duration::from_secs(5), || (w.hub.tools.in_flight_for_tests() == 0 && w.hub.tools.active_calls() == 0).then_some(()));
    w.node.close().await;
    w.hub.stop().await;
}
