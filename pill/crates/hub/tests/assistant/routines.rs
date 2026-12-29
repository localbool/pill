//! Routines' programs on nodes, end to end through a real hub and stand-in
//! nodes: where a watcher, a gate and a script run (apart from where the
//! agent they wake runs), the secrets they are given, what their nodes say
//! back, and the record events that set `on` routines off.
//!
//! Every name, address and secret here is synthetic.
//!
//! Run with `cargo test -p pill-hub --test assistant routines::`.

use crate::common;

use std::sync::Arc;
use std::time::{Duration, Instant};

use common::*;
use pill_hub::{Clock, Config, Hub, ManualClock, ToolSurface, ToolSurfaces};
use pill_proto::sandbox_tunnel::GatewayHttpReq;
use pill_proto::wire::{
    HubFrame, NodeFrame, RoutineScriptCancel, RoutineScriptResultFrame, RoutineScriptRun, RoutineScriptStage, RoutineWatchEventFrame, RoutineWatchStateFrame, RoutineWatchSync,
    StartTurn, CAP_ROUTINE_SCRIPTS,
};
use pill_proto::{RoutineWatchReport, ThreadId};
use serde_json::{json, Value};

const T0: i64 = 1_900_000_000_000;

struct Started {
    _scratch: Scratch,
    hub: Hub,
    member: Client,
    clock: Arc<ManualClock>,
}

async fn start(name: &str) -> Started {
    start_with(name, ToolSurfaces::default()).await
}

/// [`start`], its threads listed as `surfaces` says.
async fn start_with(name: &str, surfaces: ToolSurfaces) -> Started {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    config.tool_surface = surfaces;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    member.harness("a-harness");
    Started { _scratch: scratch, hub, member, clock }
}

fn pair(started: &mut Started, n: u8, name: &str) -> (String, String) {
    let id = format!("nod_01JD00000000000000000000{n:02}");
    let key = format!("the-key-of-node-{n}");
    started.member.done("node.pair", json!({ "id": id, "name": name, "public_key": pill_hub::keys::digest(&key) }));
    (id, key)
}

/// A node that runs routines' scripts, welcomed.
async fn scripts_node(started: &Started, id: &str, key: &str) -> StandIn {
    let address = format!("ws://{}", started.hub.node_address());
    match StandIn::hello_full(&address, id, key, None, false, &["durable_steer", CAP_ROUTINE_SCRIPTS]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

/// A node from before routines' scripts, welcomed.
async fn older_node(started: &Started, id: &str, key: &str) -> StandIn {
    let address = format!("ws://{}", started.hub.node_address());
    match StandIn::hello_full(&address, id, key, None, false, &["durable_steer"]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    }
}

/// A client speaking as a thread.
fn as_thread(hub: &Hub, thread: &str) -> Client {
    let id = ThreadId::parse(thread).unwrap();
    let token = hub.tokens.for_thread(&id, hub.record.now()).unwrap();
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "thread", "token": token }));
    wait("the thread's token to be good", Duration::from_secs(10), || (client.ask(json!({ "do": "reads" }))["ok"] == true).then_some(()));
    client
}

/// The next watcher sync that says (or no longer says) `routine`.
async fn sync_where(node: &mut StandIn, what: &str, mut wanted: impl FnMut(&RoutineWatchSync) -> bool) -> RoutineWatchSync {
    node.until(what, |frame| match frame {
        HubFrame::RoutineWatchSync(sync) if wanted(sync) => Some(sync.clone()),
        _ => None,
    })
    .await
}

fn names(sync: &RoutineWatchSync, routine: &str) -> bool {
    sync.watches.iter().any(|w| w.routine.as_str() == routine)
}

async fn script_run(node: &mut StandIn, routine: &str) -> RoutineScriptRun {
    node.until("a gate or script to run", |frame| match frame {
        HubFrame::RoutineScriptRun(run) if run.routine.as_str() == routine => Some(run.clone()),
        _ => None,
    })
    .await
}

async fn a_turn(node: &mut StandIn) -> StartTurn {
    node.until("a turn", |frame| match frame {
        HubFrame::StartTurn(turn) => Some(turn.clone()),
        _ => None,
    })
    .await
}

async fn turn_of(node: &mut StandIn, thread: &str) -> StartTurn {
    node.until("a turn of the thread", |frame| match frame {
        HubFrame::StartTurn(turn) if turn.thread.as_str() == thread => Some(turn.clone()),
        _ => None,
    })
    .await
}

/// Reads what the node is sent for a moment; any of what `refused` picks is
/// a failure.
async fn nothing_like(node: &mut StandIn, what: &str, quiet: Duration, refused: impl Fn(&HubFrame) -> bool) {
    let until = Instant::now() + quiet;
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        match node.next(left).await {
            Ok(frame) => assert!(!refused(&frame), "{what}: {frame:?}"),
            Err(_) => return,
        }
    }
}

fn result(run: &RoutineScriptRun, exit_code: Option<i32>, stdout: &str, stderr: &str) -> RoutineScriptResultFrame {
    let gate = match run.stage {
        RoutineScriptStage::Gate { mode } => Some(pill_proto::evaluate_gate_result(mode, exit_code, false, stdout, stderr)),
        RoutineScriptStage::Script => None,
    };
    RoutineScriptResultFrame {
        run: run.run.clone(),
        routine: run.routine.clone(),
        stage: run.stage,
        duration_ms: 40,
        exit_code,
        timed_out: false,
        cancelled: false,
        stdout: stdout.into(),
        stderr: stderr.into(),
        gate,
        error: None,
    }
}

fn rows(member: &mut Client, kind: &str) -> Vec<Value> {
    member.get("rows", json!({ "kind": kind })).as_array().cloned().unwrap_or_default().into_iter().map(|row| row["row"].clone()).collect()
}

fn routine(member: &mut Client, id: &str) -> Value {
    rows(member, "routine").into_iter().find(|r| r["id"] == id).unwrap_or_else(|| panic!("routine {id}"))
}

fn runs(member: &mut Client, id: &str) -> Vec<Value> {
    let mut all: Vec<Value> = rows(member, "run").into_iter().filter(|r| r["routine"] == id).collect();
    all.sort_by_key(|r| (r["started"].as_i64().unwrap_or_default(), r["id"].as_str().unwrap_or_default().to_owned()));
    all
}

fn routine_threads(member: &mut Client, id: &str) -> Vec<Value> {
    rows(member, "thread").into_iter().filter(|t| t["origin"]["kind"] == "routine" && t["origin"]["routine"] == id).collect()
}

fn place_of(member: &mut Client, node: &str) -> String {
    rows(member, "place").into_iter().find(|p| p["node"] == node).and_then(|p| p["id"].as_str().map(str::to_owned)).unwrap_or_else(|| panic!("node {node}'s place"))
}

/// Settles until `look` finds what it wants, or fails after a while: for
/// what the record's own tick does.
async fn eventually<T>(hub: &Hub, what: &str, mut look: impl FnMut() -> Option<T>) -> T {
    let by = Instant::now() + Duration::from_secs(20);
    loop {
        hub.settle().await;
        if let Some(found) = look() {
            return found;
        }
        assert!(Instant::now() < by, "{what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Waits until the hub has taken every frame `node` sent before this call,
/// so what it did *not* do with them can be asserted. `StandIn::send` returns
/// once a frame is written to the socket, before the hub has read it, so a
/// bare `settle` can come too soon. The hub reads one node's frames in order
/// and hands routines' frames to routines' one queue as it reads them; a
/// gateway request from a paired node is told no at once, on the same line,
/// by that same reader (`nodes.rs`, its `NodeFrame::GatewayHttpReq` arm
/// refuses it with a `GatewayHttpEnd`; only sandbox links may tunnel).
/// So once that answer is back, every earlier frame is queued, and the
/// `settle` after it (whose own message is queued behind them) sees them
/// taken.
async fn taken(hub: &Hub, node: &mut StandIn, fence: &str) {
    let req_id = format!("fence-{fence}");
    let req = GatewayHttpReq { req_id: req_id.clone(), method: "GET".into(), path_and_query: "/".into(), headers: vec![], body_b64: String::new(), body_chunked: false };
    node.send(&NodeFrame::GatewayHttpReq(req)).await;
    node.until("the fence answered", |frame| matches!(frame, HubFrame::GatewayHttpEnd(end) if end.req_id == req_id).then_some(())).await;
    hub.settle().await;
}

fn inline(content: &str) -> Value {
    json!({ "kind": "inline", "interpreter": "bash", "content": content })
}

fn on_node(node: &str) -> Value {
    json!({ "kind": "node", "node": node })
}

fn watch_line(routine: &str, fingerprint: &str, instance: u64, seq: u64, lines: &[&str]) -> NodeFrame {
    NodeFrame::RoutineWatchEvent(RoutineWatchEventFrame {
        routine: routine.parse().unwrap(),
        fingerprint: fingerprint.into(),
        instance,
        seq,
        at: T0,
        payloads: lines.iter().map(|l| (*l).to_owned()).collect(),
        dropped: 0,
    })
}

fn watch_state(routine: &str, fingerprint: &str, instance: u64, report: RoutineWatchReport, parked: bool) -> NodeFrame {
    NodeFrame::RoutineWatchState(RoutineWatchStateFrame {
        routine: routine.parse().unwrap(),
        fingerprint: fingerprint.into(),
        instance,
        report,
        parked,
        capacity_limit: false,
        pid: None,
        at: T0,
    })
}

/// A watcher refused for want of room on its node, as the node says it.
fn no_room(routine: &str, fingerprint: &str, instance: u64, node: &str) -> NodeFrame {
    let report = RoutineWatchReport::Failed { node: node.parse().unwrap(), error: "this node runs at most 64 watchers at once".into(), parked: false };
    match watch_state(routine, fingerprint, instance, report, false) {
        NodeFrame::RoutineWatchState(frame) => NodeFrame::RoutineWatchState(RoutineWatchStateFrame { capacity_limit: true, ..frame }),
        other => other,
    }
}

// ------------------------------------------------------------ placement

/// A watcher and its gate on one machine wake an agent on another: the
/// program's place and the turn's are apart.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_watcher_and_gate_on_one_node_wake_an_agent_on_another() {
    let mut s = start("routines-decoupled").await;
    let (a, a_key) = pair(&mut s, 1, "log box");
    let (b, b_key) = pair(&mut s, 2, "agent box");
    let mut watcher = scripts_node(&s, &a, &a_key).await;
    let mut agent = scripts_node(&s, &b, &b_key).await;
    let agent_place = place_of(&mut s.member, &b);
    let id = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Log errors",
            "when": { "kind": "watch", "script": inline("tail -F /var/log/app.log | grep --line-buffered ERROR"), "runs_on": on_node(&a), "debounce_ms": 1000 },
            "does": { "kind": "turn", "text": "Look at the error.", "model": "test-model-x", "harness": "a-harness" },
            "gate": { "script": { "kind": "argv", "program": "/usr/local/bin/is-new" }, "runs_on": on_node(&a) },
            "settings": { "ends": { "kind": "never" }, "place": agent_place },
        }),
    );
    // The watcher goes to A alone; B is told it runs none.
    let sync = sync_where(&mut watcher, "the watcher on A", |sync| names(sync, &id)).await;
    let spec = sync.watches.iter().find(|w| w.routine.as_str() == id).unwrap().clone();
    assert_eq!(spec.debounce_ms, 1000);
    assert_eq!(spec.content_sha256, pill_proto::RoutineScript::Inline { interpreter: "bash".into(), content: "tail -F /var/log/app.log | grep --line-buffered ERROR".into() }.content_sha256());
    s.hub.settle().await;
    nothing_like(&mut agent, "B is never sent A's watcher", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(sync) if names(sync, &id))).await;

    // A line: the gate runs on A, given the line.
    watcher.send(&watch_state(&id, &spec.fingerprint, 1, RoutineWatchReport::Running { node: a.parse().unwrap(), started_at: T0 }, false)).await;
    watcher.send(&watch_line(&id, &spec.fingerprint, 1, 1, &["ERROR disk full on /srv"])).await;
    let gate = script_run(&mut watcher, &id).await;
    assert!(matches!(gate.stage, RoutineScriptStage::Gate { .. }));
    assert_eq!(gate.given.as_deref(), Some("ERROR disk full on /srv"));
    watcher.send(&NodeFrame::RoutineScriptResult(result(&gate, Some(0), "disk full on /srv (92%)", ""))).await;

    // The gate says go: the agent's turn starts on B, at its place, given
    // what the gate printed, fenced as data.
    let turn = a_turn(&mut agent).await;
    let said = serde_json::to_string(&turn.message).unwrap();
    assert!(said.contains("Look at the error.") && said.contains("disk full on /srv (92%)") && said.contains("UNTRUSTED DATA"), "{said}");
    let threads = routine_threads(&mut s.member, &id);
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0]["place"], agent_place.as_str());
    assert_eq!(routine(&mut s.member, &id)["watch"]["status"]["state"], "running");
    nothing_like(&mut watcher, "A is never sent the turn", Duration::from_millis(300), |f| matches!(f, HubFrame::StartTurn(_))).await;
}

// ----------------------------------------------------------------- gates

/// A gate that skips wakes nobody, starts no thread and uses no wake.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gate_that_skips_costs_nothing() {
    let mut s = start("routines-skip").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let id = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "New threads",
            "when": { "kind": "on", "event": "thread.created", "debounce_ms": 1000 },
            "does": { "kind": "turn", "text": "Say hello." },
            "gate": { "script": inline("exit 0"), "runs_on": { "kind": "kind", "node_kind": "any" } },
        }),
    );
    s.member.created("thread.create", json!({ "title": "By hand", "harness": "a-harness" }));
    let gate = script_run(&mut node, &id).await;
    let given: Value = serde_json::from_str(gate.given.as_deref().expect("what set it off")).unwrap();
    assert_eq!(given["event"], "thread.created");
    assert_eq!(given["actor"], "member");
    node.send(&NodeFrame::RoutineScriptResult(result(&gate, Some(0), "", ""))).await;
    let run = eventually(&s.hub, "the run skipped", || runs(&mut s.member, &id).into_iter().find(|r| r["result"] == "skipped")).await;
    assert_eq!(run["outcome"]["kind"], "skipped");
    let row = routine(&mut s.member, &id);
    assert_eq!(row["skips_today"], 1);
    assert_eq!(row["runs"].as_u64().unwrap_or_default(), 0, "no wake used");
    assert!(routine_threads(&mut s.member, &id).is_empty(), "no thread touched");
    nothing_like(&mut node, "no turn", Duration::from_millis(300), |f| matches!(f, HubFrame::StartTurn(_))).await;
}

/// A gate that errs fails the run loudly; a script that exits 0 ends ok
/// with its first line and wakes nobody, and one that fails wakes whom its
/// `on_error` names.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gate_error_fails_and_a_script_wakes_only_when_it_fails() {
    let mut s = start("routines-scripts").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let gated = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Gated",
            "when": { "kind": "manual" },
            "does": { "kind": "turn", "text": "Go." },
            "gate": { "script": inline("exit 2") },
        }),
    );
    s.member.done("routine.run_now", json!({ "routine": gated }));
    let gate = script_run(&mut node, &gated).await;
    node.send(&NodeFrame::RoutineScriptResult(RoutineScriptResultFrame { gate: None, ..result(&gate, Some(2), "", "boom: no such host") })).await;
    let failed = eventually(&s.hub, "the gate's failure", || runs(&mut s.member, &gated).into_iter().find(|r| r["result"] == "failed")).await;
    assert_eq!(failed["outcome"]["stage"], "gate", "{failed}");
    assert!(failed["outcome"]["message"].as_str().unwrap().contains("boom: no such host"), "{failed}");
    assert!(routine_threads(&mut s.member, &gated).is_empty());

    let backups = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Backups",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("restic backup /srv"), "on_error": { "prompt": "Fix the backups." } },
        }),
    );
    s.member.done("routine.run_now", json!({ "routine": backups }));
    let script = script_run(&mut node, &backups).await;
    assert_eq!(script.stage, RoutineScriptStage::Script);
    node.send(&NodeFrame::RoutineScriptResult(result(&script, Some(0), "backed up 3 files\nmore detail", ""))).await;
    let ok = eventually(&s.hub, "the script's end", || runs(&mut s.member, &backups).into_iter().find(|r| r["result"] == "ok")).await;
    assert_eq!(ok["outcome"], json!({ "kind": "script_ok", "duration_ms": 40, "summary": "backed up 3 files" }));
    assert!(routine_threads(&mut s.member, &backups).is_empty(), "nobody woken");

    // A minute on, it fails: whom `on_error` names is woken.
    s.clock.advance(61_000);
    s.member.done("routine.run_now", json!({ "routine": backups }));
    let script = script_run(&mut node, &backups).await;
    node.send(&NodeFrame::RoutineScriptResult(result(&script, Some(1), "", "repository is locked"))).await;
    let failed = eventually(&s.hub, "the script's failure", || runs(&mut s.member, &backups).into_iter().find(|r| r["result"] == "failed")).await;
    assert_eq!(failed["outcome"]["stage"], "script");
    assert!(failed["error"].as_str().unwrap().contains("repository is locked"), "{failed}");
    let woken = routine_threads(&mut s.member, &backups);
    assert_eq!(woken.len(), 1, "on_error woke one");
    let told = woken[0]["queued"].to_string();
    assert!(told.contains("Fix the backups.") && told.contains("repository is locked"), "{told}");
}

// ------------------------------------------------------- `on` dispatch

/// Board posts set off an `on` routine when its channel and labels match;
/// a burst within its debounce folds into one run, or is dropped when it
/// does not coalesce; what a routine's own run does never sets one off,
/// even through a thread a person shares with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn record_events_set_off_on_routines_by_their_filter_and_never_by_a_routine() {
    let mut s = start("routines-on").await;
    let (a, a_key) = pair(&mut s, 1, "laptop");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let (project, _) = s.member.project_with("Ops", json!({}));
    let poster = s.member.created("thread.create", json!({ "title": "Poster", "project": project, "harness": "a-harness" }));
    let mut agent = as_thread(&s.hub, &poster);
    let filtered = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "project", "project": project },
            "name": "Bugs",
            "when": { "kind": "on", "event": "board.posted", "filter": { "channel": "dev/ops", "labels": ["kind=bug"], "actor_kind": "thread" }, "debounce_ms": 1000 },
            "does": { "kind": "turn", "text": "Triage the bug." },
        }),
    );
    let folding = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "project", "project": project },
            "name": "Digest",
            "when": { "kind": "on", "event": "board.posted", "debounce_ms": 60000, "coalesce": true },
            "does": { "kind": "turn", "text": "Digest the posts." },
        }),
    );
    let dropping = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "project", "project": project },
            "name": "First only",
            "when": { "kind": "on", "event": "board.posted", "debounce_ms": 60000, "coalesce": false },
            "does": { "kind": "turn", "text": "Look at the first." },
        }),
    );
    agent.done("board.post", json!({ "channel": "dev/ops", "body": "The login page fails", "labels": { "kind": "bug" } }));
    agent.done("board.post", json!({ "channel": "dev/ops", "body": "A new button", "labels": { "kind": "feature" } }));
    agent.done("board.post", json!({ "channel": "dev/other", "body": "Elsewhere", "labels": { "kind": "bug" } }));
    s.hub.settle().await;
    let hit = runs(&mut s.member, &filtered);
    assert_eq!(hit.len(), 1, "only the matching post: {hit:?}");
    assert!(hit[0]["trigger"]["payloads"][0].as_str().unwrap().contains("The login page fails"));
    assert_eq!(runs(&mut s.member, &dropping).len(), 1, "extras dropped");
    assert_eq!(runs(&mut s.member, &folding).len(), 1);
    let pending = &routine(&mut s.member, &folding)["pending"];
    assert_eq!(pending["coalesced"], 1, "two folded: {pending}");
    // Its debounce out, the record's tick runs the folded ones together.
    s.clock.advance(61_000);
    let folded = eventually(&s.hub, "the folded run", || runs(&mut s.member, &folding).get(1).cloned()).await;
    assert_eq!(folded["trigger"]["payloads"].as_array().unwrap().len(), 2, "{folded}");
    assert_eq!(runs(&mut s.member, &dropping).len(), 1, "nothing dropped comes back");

    // A routine that posts into a thread a person works in: what the agent
    // does on that routine's turn never sets a routine off.
    let shared = s.member.created("thread.create", json!({ "title": "Shared", "project": project, "harness": "a-harness" }));
    let relay = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "project", "project": project },
            "name": "Morning post",
            "when": { "kind": "manual" },
            "does": { "kind": "turn", "text": "Post the morning summary.", "to": { "kind": "thread", "thread": shared } },
        }),
    );
    s.clock.advance(61_000);
    s.hub.settle().await;
    let before = runs(&mut s.member, &filtered).len();
    s.member.done("routine.run_now", json!({ "routine": relay }));
    let _ = turn_of(&mut node, &shared).await;
    let mut on_its_turn = as_thread(&s.hub, &shared);
    on_its_turn.done("board.post", json!({ "channel": "dev/ops", "body": "Relayed bug", "labels": { "kind": "bug" } }));
    s.hub.settle().await;
    assert_eq!(runs(&mut s.member, &filtered).len(), before, "a routine's turn never sets a routine off");
    // A person's agent still does.
    s.clock.advance(2_000);
    agent.done("board.post", json!({ "channel": "dev/ops", "body": "Another real bug", "labels": { "kind": "bug" } }));
    s.hub.settle().await;
    assert_eq!(runs(&mut s.member, &filtered).len(), before + 1);
}

/// What a routine's own run makes never sets an `on` routine off; the same
/// made by a person does.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_routines_own_event_never_sets_off_an_on_routine() {
    let mut s = start("routines-inv9").await;
    let (a, a_key) = pair(&mut s, 1, "laptop");
    let _node = scripts_node(&s, &a, &a_key).await;
    let on_new = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "New threads",
            "when": { "kind": "on", "event": "thread.created", "debounce_ms": 1000 },
            "does": { "kind": "turn", "text": "Greet it.", "to": { "kind": "same_thread" } },
        }),
    );
    let maker = s.member.created(
        "routine.create",
        json!({ "scope": { "kind": "workspace" }, "name": "Maker", "when": { "kind": "manual" }, "does": { "kind": "turn", "text": "Start." } }),
    );
    s.member.done("routine.run_now", json!({ "routine": maker }));
    s.hub.settle().await;
    assert_eq!(routine_threads(&mut s.member, &maker).len(), 1);
    assert!(runs(&mut s.member, &on_new).is_empty(), "a routine's thread never sets one off");
    s.member.created("thread.create", json!({ "title": "By hand", "harness": "a-harness" }));
    s.hub.settle().await;
    assert_eq!(runs(&mut s.member, &on_new).len(), 1, "a person's does");
}

// -------------------------------------------------------------- watchers

/// Watchers are said to each node on connect and whenever they change; a
/// watcher by kind moves to another node when its node goes, and one
/// pinned to a node waits for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn watchers_follow_their_routines_and_fail_over_unless_pinned() {
    let mut s = start("routines-failover").await;
    let (a, a_key) = pair(&mut s, 1, "first");
    let (b, b_key) = pair(&mut s, 2, "second");
    let mut one = scripts_node(&s, &a, &a_key).await;
    let mut two = scripts_node(&s, &b, &b_key).await;
    let roaming = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Roaming",
            "when": { "kind": "watch", "script": inline("tail -F /var/log/a.log"), "runs_on": { "kind": "kind", "node_kind": "any" } },
            "does": { "kind": "turn", "text": "Look." },
        }),
    );
    let pinned = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Pinned",
            "when": { "kind": "watch", "script": inline("tail -F /var/log/b.log"), "runs_on": on_node(&a) },
            "does": { "kind": "turn", "text": "Look." },
        }),
    );
    // Both on the lowest id, A.
    sync_where(&mut one, "both on A", |sync| names(sync, &roaming) && names(sync, &pinned)).await;
    s.hub.settle().await;
    nothing_like(&mut two, "B runs none", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(sync) if !sync.watches.is_empty())).await;

    // Turned off: A is told to stop it; on again: told afresh, its nonce up.
    let nonce = |sync: &RoutineWatchSync, routine: &str| sync.watches.iter().find(|w| w.routine.as_str() == routine).map(|w| w.restart_nonce);
    s.member.done("routine.turn_off", json!({ "routine": roaming }));
    sync_where(&mut one, "roaming stopped", |sync| !names(sync, &roaming) && names(sync, &pinned)).await;
    s.member.done("routine.turn_on", json!({ "routine": roaming }));
    let back = sync_where(&mut one, "roaming back", |sync| names(sync, &roaming)).await;
    assert_eq!(nonce(&back, &roaming), Some(1));

    // A goes: the watcher by kind moves to B; the pinned one waits, and
    // says so.
    one.close().await;
    let moved = sync_where(&mut two, "roaming on B", |sync| names(sync, &roaming)).await;
    assert!(!names(&moved, &pinned), "a pinned watcher never moves");
    let waiting = eventually(&s.hub, "the pinned watcher waiting", || {
        let row = routine(&mut s.member, &pinned);
        (row["watch"]["status"]["state"] == "waiting").then_some(row)
    })
    .await;
    assert_eq!(waiting["watch"]["status"]["node"], a.as_str());
    assert!(waiting["watch"]["status"]["reason"].as_str().unwrap().contains("not connected"), "{waiting}");
    // A back: the pinned one goes back to it; the roaming one stays on B.
    let mut one = scripts_node(&s, &a, &a_key).await;
    let fresh = sync_where(&mut one, "A's sync on connect", |_| true).await;
    assert!(names(&fresh, &pinned) && !names(&fresh, &roaming), "{fresh:?}");
    s.hub.settle().await;
    nothing_like(&mut two, "roaming stays on B", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(sync) if !names(sync, &roaming))).await;

    // In test, a routine changes nothing: its watcher never runs.
    let tested = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Tested",
            "when": { "kind": "watch", "script": inline("tail -F /var/log/c.log"), "runs_on": { "kind": "kind", "node_kind": "any" } },
            "does": { "kind": "turn", "text": "Look." },
        }),
    );
    sync_where(&mut one, "tested on A while on", |sync| names(sync, &tested)).await;
    s.member.done("routine.turn_off", json!({ "routine": tested }));
    sync_where(&mut one, "tested stopped", |sync| !names(sync, &tested)).await;
    s.member.done("routine.test", json!({ "routine": tested }));
    s.hub.settle().await;
    assert_eq!(routine(&mut s.member, &tested)["state"], "test");
    nothing_like(&mut two, "no watcher in test", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(sync) if names(sync, &tested))).await;
    nothing_like(&mut one, "no watcher in test", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(sync) if names(sync, &tested))).await;

    // Pinned to a node that never connected: waiting from the start, no
    // failure.
    let (d, _) = pair(&mut s, 4, "away");
    let away = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Away",
            "when": { "kind": "watch", "script": inline("tail -F /var/log/d.log"), "runs_on": on_node(&d) },
            "does": { "kind": "turn", "text": "Look." },
        }),
    );
    let row = eventually(&s.hub, "waiting for its node", || {
        let row = routine(&mut s.member, &away);
        (row["watch"]["status"]["state"] == "waiting").then_some(row)
    })
    .await;
    assert_eq!(row["watch"]["status"]["node"], d.as_str());
    assert_eq!(row["watch"]["consecutive_failures"].as_u64().unwrap_or_default(), 0);
    assert_eq!(row["state"], "on");
    // Off and on again, still waiting for the same node: said again, never
    // left a bare `stopped`.
    s.member.done("routine.turn_off", json!({ "routine": away }));
    s.member.done("routine.turn_on", json!({ "routine": away }));
    let row = eventually(&s.hub, "waiting again after off and on", || {
        let row = routine(&mut s.member, &away);
        (row["watch"]["status"]["state"] == "waiting").then_some(row)
    })
    .await;
    assert_eq!(row["watch"]["status"]["node"], d.as_str());

    // An older node is never sent one.
    let (c, c_key) = pair(&mut s, 3, "older");
    let mut old = older_node(&s, &c, &c_key).await;
    s.hub.settle().await;
    nothing_like(&mut old, "an older node", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(_))).await;
}

/// What a watcher's node says is taken once each, only from that node and
/// only for the watcher the routine has now; a node that parked it crashes
/// it at once, and one refused for room is no crash.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_watchers_lines_are_taken_once_and_parking_crashes_it() {
    let mut s = start("routines-lines").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let (b, b_key) = pair(&mut s, 2, "other");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let mut stranger = scripts_node(&s, &b, &b_key).await;
    let id = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Errors",
            "when": { "kind": "watch", "script": inline("tail -F /var/log/app.log"), "runs_on": on_node(&a), "debounce_ms": 1000 },
            "does": { "kind": "turn", "text": "Look." },
        }),
    );
    let spec = sync_where(&mut node, "the watcher", |sync| names(sync, &id)).await.watches.into_iter().find(|w| w.routine.as_str() == id).unwrap();
    let fp = spec.fingerprint.clone();
    // Lines out of order, again, from another node, or of another
    // fingerprint: one run, for the first.
    node.send(&watch_line(&id, &fp, 5, 2, &["second"])).await;
    node.send(&watch_line(&id, &fp, 5, 1, &["first, late"])).await;
    node.send(&watch_line(&id, &fp, 5, 2, &["second again"])).await;
    node.send(&watch_line(&id, "an-older-fingerprint", 5, 3, &["stale"])).await;
    stranger.send(&watch_line(&id, &fp, 5, 9, &["not its node"])).await;
    eventually(&s.hub, "the first line's run", || runs(&mut s.member, &id).into_iter().next()).await;
    // Every line from both nodes taken before counting what did not run.
    taken(&s.hub, &mut node, "lines").await;
    taken(&s.hub, &mut stranger, "stranger").await;
    let ran = runs(&mut s.member, &id);
    assert_eq!(ran.len(), 1, "{ran:?}");
    assert_eq!(ran[0]["trigger"]["payloads"], json!(["second"]));

    // A failure that only words like a room refusal is a failure: the
    // node says which, never the words.
    node.send(&watch_state(&id, &fp, 6, RoutineWatchReport::Failed { node: a.parse().unwrap(), error: "grep: at most 64 watchers in /etc".into(), parked: false }, false)).await;
    let row = eventually(&s.hub, "backing off", || Some(routine(&mut s.member, &id)).filter(|row| row["watch"]["status"]["state"] == "backoff")).await;
    assert_eq!(row["watch"]["consecutive_failures"], 1, "{row}");
    // Refused for room on its node: waiting, no strike, the crash window
    // as it was.
    node.send(&no_room(&id, &fp, 6, &a)).await;
    let row = eventually(&s.hub, "waiting for room", || Some(routine(&mut s.member, &id)).filter(|row| row["watch"]["status"]["state"] == "waiting")).await;
    assert_eq!(row["watch"]["status"]["node"], a.as_str());
    assert_eq!(row["watch"]["consecutive_failures"], 1, "no strike, and the window stands");
    assert_eq!(row["state"], "on");
    // A report naming another node is taken as its sender's.
    let other = "nod_01JD0000000000000000000099";
    node.send(&watch_state(&id, &fp, 6, RoutineWatchReport::Running { node: other.parse().unwrap(), started_at: T0 }, false)).await;
    let row = eventually(&s.hub, "running", || Some(routine(&mut s.member, &id)).filter(|row| row["watch"]["status"]["state"] == "running")).await;
    assert_eq!(row["watch"]["status"]["node"], a.as_str(), "{row}");

    // Parked by its node: crashed, off, and the member asked.
    node.send(&watch_state(&id, &fp, 6, RoutineWatchReport::Failed { node: a.parse().unwrap(), error: "stopped after repeated crashes".into(), parked: false }, true)).await;
    let row = eventually(&s.hub, "crashed", || Some(routine(&mut s.member, &id)).filter(|row| row["watch"]["status"]["state"] == "crashed")).await;
    assert_eq!(row["state"], "off", "{row}");
    sync_where(&mut node, "stopped once off", |sync| !names(sync, &id)).await;
    // Off, a line is never taken.
    node.send(&watch_line(&id, &fp, 6, 1, &["after it stopped"])).await;
    taken(&s.hub, &mut node, "off").await;
    assert_eq!(runs(&mut s.member, &id).len(), 1);
    // On again: started afresh, its nonce raised.
    s.member.done("routine.turn_on", json!({ "routine": id }));
    let again = sync_where(&mut node, "started afresh", |sync| names(sync, &id)).await;
    assert_eq!(again.watches.iter().find(|w| w.routine.as_str() == id).unwrap().restart_nonce, 1);
}

// --------------------------------------------------- secrets and reach

/// A program is given the secrets it names that its work may reach, and
/// never runs without one it named; it runs only on a node that serves
/// its work.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn secrets_and_placement_keep_to_the_routines_work() {
    let mut s = start("routines-secrets").await;
    let (a, a_key) = pair(&mut s, 1, "open box");
    let (b, b_key) = pair(&mut s, 2, "client box");
    let mut open = scripts_node(&s, &a, &a_key).await;
    let mut client_box = scripts_node(&s, &b, &b_key).await;
    let now = s.clock.now();
    s.hub.keys.put_secret("DEPLOY_TOKEN", "deploy-secret-value-1", now).unwrap();
    s.hub.keys.put_secret("CLIENT_TOKEN", "client-secret-value-2", now).unwrap();

    // A workspace routine is given a secret no row keeps from it.
    let deploy = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Deploy",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("./deploy.sh"), "env_keys": ["DEPLOY_TOKEN"] },
        }),
    );
    s.member.done("routine.run_now", json!({ "routine": deploy }));
    let run = script_run(&mut open, &deploy).await;
    assert_eq!(run.env.get("DEPLOY_TOKEN").map(String::as_str), Some("deploy-secret-value-1"));
    assert!(!format!("{run:?}").contains("deploy-secret-value-1"), "never said");
    open.send(&NodeFrame::RoutineScriptResult(result(&run, Some(0), "ok", ""))).await;
    eventually(&s.hub, "the deploy's end", || runs(&mut s.member, &deploy).into_iter().find(|r| r["result"] == "ok")).await;

    // A sealed client's project: only the node whose place names its
    // compartment runs its programs, and only its routines reach its
    // credential.
    let (client, _) = s.member.project_with("Client A", json!({}));
    let sealed = s.member.created("compartment.create", json!({ "name": "Client A", "sealed": true }));
    s.member.done("project.set_compartment", json!({ "project": client, "compartment": sealed }));
    s.member.done("project.set_sent", json!({ "project": client, "sent": { "credentials": ["CLIENT_TOKEN"] } }));
    let b_place = place_of(&mut s.member, &b);
    s.member.done(
        "reach.set",
        json!({ "target": { "kind": "place", "place": b_place }, "reach": { "projects": { "kind": "compartments", "compartments": [sealed] }, "threads": { "kind": "none" } }, "force": true }),
    );
    let inside = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "project", "project": client },
            "name": "Client deploy",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("./deploy.sh"), "env_keys": ["CLIENT_TOKEN"] },
        }),
    );
    s.member.done("routine.run_now", json!({ "routine": inside }));
    let run = script_run(&mut client_box, &inside).await;
    assert_eq!(run.env.get("CLIENT_TOKEN").map(String::as_str), Some("client-secret-value-2"));
    client_box.send(&NodeFrame::RoutineScriptResult(result(&run, Some(0), "ok", ""))).await;
    eventually(&s.hub, "the client deploy's end", || runs(&mut s.member, &inside).into_iter().find(|r| r["result"] == "ok")).await;
    nothing_like(&mut open, "the open node never runs the sealed project's script", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineScriptRun(r) if r.routine.as_str() == inside)).await;

    // Outside it, the client's credential is out of reach: the run fails
    // by name, and nothing is sent.
    let outside = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Sneaky",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("./x.sh"), "env_keys": ["CLIENT_TOKEN"] },
        }),
    );
    s.member.done("routine.run_now", json!({ "routine": outside }));
    let failed = eventually(&s.hub, "refused", || runs(&mut s.member, &outside).into_iter().find(|r| r["result"] == "failed")).await;
    // Said as one not kept is (Review 1 P2-5): no name a wall keeps is told.
    assert!(failed["error"].as_str().unwrap().contains("no secret `CLIENT_TOKEN` is kept"), "{failed}");
    // A secret not kept: the same.
    let missing = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Missing",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("./x.sh"), "env_keys": ["NOT_KEPT_TOKEN"] },
        }),
    );
    s.member.done("routine.run_now", json!({ "routine": missing }));
    let failed = eventually(&s.hub, "refused", || runs(&mut s.member, &missing).into_iter().find(|r| r["result"] == "failed")).await;
    assert!(failed["error"].as_str().unwrap().contains("no secret `NOT_KEPT_TOKEN` is kept"), "{failed}");
    nothing_like(&mut open, "nothing sent without its secrets", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineScriptRun(r) if r.routine.as_str() == outside || r.routine.as_str() == missing)).await;
}

/// Track 3: a routine's program is given a kept secret under a variable of
/// another name (`env_secrets`) beside those under their own (`env_keys`),
/// by the same rules: a name in both is refused, and one out of the work's
/// reach fails the run by the secret's name.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_routine_is_given_a_kept_secret_under_a_variable_of_another_name() {
    let mut s = start("routines-env-secrets").await;
    let (a, a_key) = pair(&mut s, 1, "open box");
    let mut open = scripts_node(&s, &a, &a_key).await;
    let now = s.clock.now();
    s.hub.keys.put_secret("github-token", "aliased-secret-value-1", now).unwrap();
    s.hub.keys.put_secret("DEPLOY_TOKEN", "deploy-secret-value-1", now).unwrap();
    let deploy = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Deploy",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("./deploy.sh"), "env_keys": ["DEPLOY_TOKEN"], "env_secrets": { "GH_TOKEN": "github-token" } },
        }),
    );
    s.member.done("routine.run_now", json!({ "routine": deploy }));
    let run = script_run(&mut open, &deploy).await;
    assert_eq!(run.env.get("GH_TOKEN").map(String::as_str), Some("aliased-secret-value-1"));
    assert_eq!(run.env.get("DEPLOY_TOKEN").map(String::as_str), Some("deploy-secret-value-1"));
    assert!(!run.env.contains_key("github-token"), "never under the secret's own name");
    assert!(!format!("{run:?}").contains("aliased-secret-value-1"), "never said");
    open.send(&NodeFrame::RoutineScriptResult(result(&run, Some(0), "ok", ""))).await;
    eventually(&s.hub, "the deploy's end", || runs(&mut s.member, &deploy).into_iter().find(|r| r["result"] == "ok")).await;

    // One variable in both: refused when it is made.
    let both = s.member.cmd(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Both",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("./x.sh"), "env_keys": ["GH_TOKEN"], "env_secrets": { "GH_TOKEN": "github-token" } },
        }),
    ).expect_err("refused");
    assert!(both.to_string().contains("both `env_keys` and `env_secrets`"), "{both}");

    // Sent with a sealed project's work alone, it is out of a workspace
    // routine's reach: the run fails by the secret's name.
    let (client, _) = s.member.project_with("Client A", json!({}));
    let sealed = s.member.created("compartment.create", json!({ "name": "Client A", "sealed": true }));
    s.member.done("project.set_compartment", json!({ "project": client, "compartment": sealed }));
    // Review 1 P1-1: never one the hub keeps for itself, whatever the name:
    // a channel's key it chose the name of, or a sign-in it holds.
    s.member.done("channel.add", json!({ "name": "Old Line", "kind": "legacy", "secrets": [{ "name": "token", "value": "chan-token-0123456789" }] }));
    s.hub.keys.put_secret("claude-max", &json!({ "pill_sign_in": 1, "access": "ya29.held-0123456789" }).to_string(), now).unwrap();
    for (n, name) in ["channel:old-line:token", "claude-max"].into_iter().enumerate() {
        let own = s.member.created(
            "routine.create",
            json!({
                "scope": { "kind": "workspace" },
                "name": format!("Hub's own {n}"),
                "when": { "kind": "manual" },
                "does": { "kind": "script", "script": inline("./x.sh"), "env_secrets": { "K": name } },
            }),
        );
        s.member.done("routine.run_now", json!({ "routine": own }));
        let failed = eventually(&s.hub, "refused", || runs(&mut s.member, &own).into_iter().find(|r| r["result"] == "failed")).await;
        // Within reach it is said to be the hub's own; a channel's row may
        // keep its key from the workspace's work, which reads as not kept.
        let error = failed["error"].as_str().unwrap();
        assert!(error.contains(&format!("`{name}` is a secret the hub keeps for itself")) || error.contains(&format!("no secret `{name}` is kept")), "{failed}");
        nothing_like(&mut open, "nothing sent with the hub's own", Duration::from_millis(200), |f| matches!(f, HubFrame::RoutineScriptRun(r) if r.routine.as_str() == own)).await;
    }

    s.member.done("project.set_sent", json!({ "project": client, "sent": { "credentials": ["github-token"] } }));
    let sneaky = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Sneaky",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("./x.sh"), "env_secrets": { "GH_TOKEN": "github-token" } },
        }),
    );
    s.member.done("routine.run_now", json!({ "routine": sneaky }));
    let failed = eventually(&s.hub, "refused", || runs(&mut s.member, &sneaky).into_iter().find(|r| r["result"] == "failed")).await;
    assert!(failed["error"].as_str().unwrap().contains("no secret `github-token` is kept"), "{failed}");
}

// ---------------------------------------------- cancel, deadline, loss

/// A routine turned off mid-gate has its gate cancelled on its node; a run
/// its node never answers, or whose node went away, fails instead of
/// waiting forever.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gate_is_cancelled_when_turned_off_and_a_lost_run_fails() {
    let mut s = start("routines-cancel").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let make = |member: &mut Client, name: &str| {
        member.created(
            "routine.create",
            json!({
                "scope": { "kind": "workspace" },
                "name": name,
                "when": { "kind": "manual" },
                "does": { "kind": "turn", "text": "Go." },
                "gate": { "script": inline("sleep 100"), "timeout_ms": 60000 },
            }),
        )
    };
    // Turned off while its gate runs: cancelled on the node.
    let off = make(&mut s.member, "Turned off");
    s.member.done("routine.run_now", json!({ "routine": off }));
    let gate = script_run(&mut node, &off).await;
    s.member.done("routine.turn_off", json!({ "routine": off }));
    let cancel: RoutineScriptCancel = node
        .until("the cancel", |frame| match frame {
            HubFrame::RoutineScriptCancel(cancel) => Some(cancel.clone()),
            _ => None,
        })
        .await;
    assert_eq!(cancel.run, gate.run);
    node.send(&NodeFrame::RoutineScriptResult(RoutineScriptResultFrame { cancelled: true, gate: None, ..result(&gate, None, "", "") })).await;
    // Cut short because it was turned off: nothing done, no failure.
    let ended = eventually(&s.hub, "the cancelled run ends", || runs(&mut s.member, &off).into_iter().find(|r| !r["ended"].is_null())).await;
    assert_eq!(ended["result"], "missed", "{ended}");
    assert!(ended["summary"].as_str().unwrap_or_default().contains("turned off while its gate ran"), "{ended}");
    let row = routine(&mut s.member, &off);
    assert_eq!((row["runs"].as_u64().unwrap_or_default(), row["failures"].as_u64().unwrap_or_default()), (0, 0), "{row}");
    assert!(routine_threads(&mut s.member, &off).is_empty());

    // Its node never answers: past its timeout and a grace, it fails.
    let silent = make(&mut s.member, "Silent");
    s.member.done("routine.run_now", json!({ "routine": silent }));
    let _ = script_run(&mut node, &silent).await;
    s.clock.advance(60_000 + pill_hub::routines::ANSWER_GRACE_MS + 1);
    s.hub.routines.tick();
    let failed = eventually(&s.hub, "the silent run fails", || runs(&mut s.member, &silent).into_iter().find(|r| r["result"] == "failed")).await;
    assert!(failed["error"].as_str().unwrap().contains("never said how it ended"), "{failed}");

    // Its node goes away and does not come back: it fails, saying so.
    s.clock.advance(61_000);
    let lost = make(&mut s.member, "Lost");
    s.member.done("routine.run_now", json!({ "routine": lost }));
    let _ = script_run(&mut node, &lost).await;
    node.close().await;
    // The hub marks the node away and then, in the same step, tells routines
    // (which stamps the run's `down_since` at the clock's time then); only
    // after that may the clock move past the grace, or the stamp would be
    // taken after the advance and the grace never pass.
    eventually(&s.hub, "the node, away", || {
        let nodes = s.member.get("nodes", json!({}));
        nodes["nodes"].as_array().and_then(|all| all.iter().find(|n| n["id"] == a.as_str())).filter(|n| n["connected"] == false).map(|_| ())
    })
    .await;
    s.hub.settle().await;
    s.clock.advance(pill_hub::routines::DISCONNECT_GRACE_MS + 1);
    let failed = eventually(&s.hub, "the lost run fails", || {
        s.hub.routines.tick();
        runs(&mut s.member, &lost).into_iter().find(|r| r["result"] == "failed")
    })
    .await;
    assert!(failed["error"].as_str().unwrap().contains("disconnected while it was running"), "{failed}");

    // With nowhere to run at all, a due gate fails after a short wait.
    s.clock.advance(61_000);
    let nowhere = make(&mut s.member, "Nowhere");
    s.member.done("routine.run_now", json!({ "routine": nowhere }));
    s.hub.settle().await;
    assert!(runs(&mut s.member, &nowhere).iter().all(|r| r["ended"].is_null()), "it waits a moment first");
    s.clock.advance(pill_hub::routines::DISPATCH_WAIT_MS + 1);
    let failed = eventually(&s.hub, "the run with nowhere to go fails", || {
        s.hub.routines.tick();
        runs(&mut s.member, &nowhere).into_iter().find(|r| r["result"] == "failed")
    })
    .await;
    assert!(failed["error"].as_str().unwrap().contains("had nowhere to run"), "{failed}");
}

// ------------------------------------------------------ approval gate

/// A thread's routine with a program is only ever proposed: the member
/// sees its script word for word, and nothing runs before his yes.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_routine_with_a_program_runs_nothing_before_the_members_yes() {
    // Written for the full tool surface: it reads the routine tools off the list.
    let mut s = start_with("routines-approval", ToolSurfaces::all(ToolSurface::Full)).await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let home = s.member.created("thread.create", json!({ "title": "Ops helper", "harness": "a-harness" }));
    let mut agent = as_thread(&s.hub, &home);
    // Its tools offer what a routine with programs takes, under the same
    // budgets as ever (`tool_budgets`).
    let (_, tools) = s.hub.tools.list_for(&home.parse().unwrap()).await;
    let propose = tools.iter().find(|t| t.name == "routine_propose").expect("routine_propose is offered");
    let schema = propose.input.to_string();
    for field in ["watch", "gate", "env_keys", "runs_on", "debounce_ms", "coalesce", "filter", "script"] {
        assert!(schema.contains(field), "routine_propose takes `{field}`");
    }
    let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).collect();
    for tool in ["routine_update", "routine_turn_off", "routine_run_now"] {
        assert!(names.contains(&tool), "{tool} is offered: {names:?}");
    }
    let script = "tail -F /var/log/app.log | grep --line-buffered 'FATAL: unique-marker-7'";
    let proposed = agent.done(
        "routine.propose",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Fatal errors",
            "when": { "kind": "watch", "script": inline(script) },
            "does": { "kind": "turn", "text": "Look at the fatal error." },
        }),
    );
    let ask = proposed["output"]["ask"].clone();
    let ask_id = ask["id"].as_str().unwrap_or_else(|| panic!("asked of the member: {proposed}")).to_owned();
    let row = s.member.ask_row(&ask_id);
    assert!(row.to_string().contains("unique-marker-7"), "the script word for word: {row}");
    s.hub.settle().await;
    nothing_like(&mut node, "no watcher before his yes", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(sync) if !sync.watches.is_empty())).await;
    assert!(rows(&mut s.member, "routine").iter().all(|r| r["state"] != "on"), "nothing on yet");

    // His yes: it is made, on, and its watcher sent.
    let part = row["parts"][0]["id"].as_str().unwrap().to_owned();
    s.member.done("ask.answer", json!({ "ask": ask_id, "part": part, "value": { "kind": "yes" }, "through": "the app" }));
    let sync = sync_where(&mut node, "the watcher after the yes", |sync| !sync.watches.is_empty()).await;
    assert!(matches!(&sync.watches[0].script, pill_proto::RoutineScript::Inline { content, .. } if content == script));
    let made = sync.watches[0].routine.to_string();

    // The thread changes the script: asked again, word for word, and
    // nothing changes before the member's yes.
    let changed = agent.done("routine.update", json!({ "routine": made, "when": { "kind": "watch", "script": inline("tail -F /var/log/other.log # unique-marker-8") } }));
    let ask = changed["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("asked of the member: {changed}")).to_owned();
    assert!(s.member.ask_row(&ask).to_string().contains("unique-marker-8"));
    s.hub.settle().await;
    nothing_like(&mut node, "the old watcher runs on", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(_))).await;
}

/// A watcher's secret changed or dropped reaches it at once: the new value
/// is said to its node, and one dropped stops it, saying why.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_watchers_secret_changed_or_dropped_reaches_it_at_once() {
    let mut s = start("routines-secret-change").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    s.hub.keys.put_secret("WATCH_TOKEN", "first-value-1", s.clock.now()).unwrap();
    let id = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Feed",
            "when": { "kind": "watch", "script": inline("./follow-feed"), "env_keys": ["WATCH_TOKEN"] },
            "does": { "kind": "turn", "text": "Look." },
        }),
    );
    let env = |sync: &RoutineWatchSync| sync.watches.iter().find(|w| w.routine.as_str() == id).and_then(|w| w.env.get("WATCH_TOKEN").cloned());
    let first = sync_where(&mut node, "the watcher", |sync| names(sync, &id)).await;
    assert_eq!(env(&first).as_deref(), Some("first-value-1"));
    // Rotated: said again with the new value, nothing else needed.
    s.hub.keys.put_secret("WATCH_TOKEN", "second-value-2", s.clock.now()).unwrap();
    let rotated = sync_where(&mut node, "the new value", |sync| env(sync).as_deref() == Some("second-value-2")).await;
    assert!(names(&rotated, &id));
    // A sign-in kept under another name changes nothing.
    s.hub.keys.put_secret("account:Somewhere", "tok", s.clock.now()).unwrap();
    s.hub.settle().await;
    nothing_like(&mut node, "no sync for a name no program has", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(_))).await;
    // Dropped: stopped at once, and the member told why.
    s.hub.keys.drop_secret("WATCH_TOKEN").unwrap();
    sync_where(&mut node, "the watcher stopped", |sync| !names(sync, &id)).await;
    let row = eventually(&s.hub, "the routine off, saying why", || {
        let row = routine(&mut s.member, &id);
        (row["state"] == "off").then_some(row)
    })
    .await;
    assert!(row["watch"]["status"]["last_error"].as_str().unwrap().contains("no secret `WATCH_TOKEN` is kept"), "{row}");
}

/// A node's connection is told its watchers once, however late its
/// welcome's `NodeUp` reaches the routines (a reconcile meanwhile may have
/// told it already): never the same twice on one connection, and afresh on
/// a newer one, whether the node came back after going away or a connection
/// took the place of the one it had without it ever going away.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_watchers_sync_is_said_once_per_connection_and_afresh_on_a_new_one() {
    let mut s = start("routines-sync-once").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let id = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Feed",
            "when": { "kind": "watch", "script": inline("./follow-feed") },
            "does": { "kind": "turn", "text": "Look." },
        }),
    );
    let a_sync = |f: &HubFrame| matches!(f, HubFrame::RoutineWatchSync(_));
    let first = sync_where(&mut node, "the watcher", |sync| names(sync, &id)).await;
    s.hub.settle().await;
    nothing_like(&mut node, "the same watchers said twice on one connection", Duration::from_millis(500), a_sync).await;

    // Gone and back: the new connection is told afresh, the same watchers.
    node.close().await;
    eventually(&s.hub, "the node, away", || {
        let nodes = s.member.get("nodes", json!({}));
        nodes["nodes"].as_array().and_then(|all| all.iter().find(|n| n["id"] == a.as_str())).filter(|n| n["connected"] == false).map(|_| ())
    })
    .await;
    s.hub.settle().await;
    let mut back = scripts_node(&s, &a, &a_key).await;
    let again = sync_where(&mut back, "told afresh once back", |sync| names(sync, &id)).await;
    assert!(again.watches == first.watches, "the same watchers, told afresh");
    s.hub.settle().await;
    nothing_like(&mut back, "the same watchers said twice once back", Duration::from_millis(500), a_sync).await;

    // A connection that takes the place of the one it had, the node never
    // away: told afresh too, and once.
    let mut newer = scripts_node(&s, &a, &a_key).await;
    let replaced = sync_where(&mut newer, "told afresh on the newer connection", |sync| names(sync, &id)).await;
    assert!(replaced.watches == first.watches, "the same watchers, told the newer connection");
    s.hub.settle().await;
    nothing_like(&mut newer, "the same watchers said twice on the newer connection", Duration::from_millis(500), a_sync).await;
    drop(back);
}

/// A gate or script a stopped hub left running is never run again: what
/// its node says of it from before is taken, a cancel or silence fails it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn after_a_hub_restart_a_running_gate_or_script_is_never_run_twice() {
    let scratch = Scratch::new("routines-restart");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let config = || {
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        config
    };
    let owner = pill_hub::record::init(&config().record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config(), clock.clone()).await.unwrap();
    let member_of = |hub: &Hub| Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    let mut member = member_of(&hub);
    member.harness("a-harness");
    let (a, a_key) = ("nod_01JD0000000000000000000001".to_owned(), "the-key-of-node-1".to_owned());
    member.done("node.pair", json!({ "id": a, "name": "studio", "public_key": pill_hub::keys::digest(&a_key) }));
    let address = |hub: &Hub| format!("ws://{}", hub.node_address());
    let welcome = |address: String| {
        let (a, a_key) = (a.clone(), a_key.clone());
        async move {
            match StandIn::hello_full(&address, &a, &a_key, None, false, &["durable_steer", CAP_ROUTINE_SCRIPTS]).await {
                Greeted::Welcomed(node, _) => node,
                Greeted::Refused(why) => panic!("not welcomed: {why}"),
            }
        }
    };
    let mut node = welcome(address(&hub)).await;
    let make = |member: &mut Client, name: &str, body: Value| {
        let mut routine = json!({ "scope": { "kind": "workspace" }, "name": name, "when": { "kind": "manual" } });
        routine.as_object_mut().unwrap().extend(body.as_object().unwrap().clone());
        member.created("routine.create", routine)
    };
    let gated = make(&mut member, "Gated", json!({ "does": { "kind": "turn", "text": "Go." }, "gate": { "script": inline("sleep 5") } }));
    let finished = make(&mut member, "Finished", json!({ "does": { "kind": "script", "script": inline("./backup") } }));
    let silent = make(&mut member, "Silent", json!({ "does": { "kind": "script", "script": inline("./sync") } }));
    let mut sent = Vec::new();
    for id in [&gated, &finished, &silent] {
        member.done("routine.run_now", json!({ "routine": id }));
        sent.push(script_run(&mut node, id).await);
    }

    // The hub stops while all three run.
    drop(member);
    hub.stop().await;
    node.close().await;
    let hub = Hub::start(config(), clock.clone()).await.unwrap();
    let mut member = member_of(&hub);
    let mut node = welcome(address(&hub)).await;
    // The node says what it queued for the hub: the gate cut short by the
    // restart, the script that finished. Nothing is sent to run again.
    node.send(&NodeFrame::RoutineScriptResult(RoutineScriptResultFrame { cancelled: true, gate: None, ..result(&sent[0], None, "", "") })).await;
    node.send(&NodeFrame::RoutineScriptResult(result(&sent[1], Some(0), "backed up 3 files", ""))).await;
    let gate_run = eventually(&hub, "the cut-short gate fails", || runs(&mut member, &gated).pop().filter(|r| !r["result"].is_null())).await;
    assert_eq!(gate_run["result"], "failed", "{gate_run}");
    assert!(gate_run["error"].as_str().unwrap().contains("the hub restarted while its gate was running"), "{gate_run}");
    let script_run_row = eventually(&hub, "the finished script's end", || runs(&mut member, &finished).pop().filter(|r| !r["result"].is_null())).await;
    assert_eq!(script_run_row["result"], "ok", "{script_run_row}");
    assert_eq!(script_run_row["outcome"]["summary"], "backed up 3 files");
    // The one never heard of fails once the grace is out.
    assert!(runs(&mut member, &silent).pop().unwrap()["ended"].is_null(), "it waits a moment first");
    clock.advance(pill_hub::routines::RECOVERY_GRACE_MS + 1);
    let silent_run = eventually(&hub, "the unheard run fails", || {
        hub.routines.tick();
        runs(&mut member, &silent).pop().filter(|r| r["result"] == "failed")
    })
    .await;
    assert!(silent_run["error"].as_str().unwrap().contains("never said how it ended: it is not run again"), "{silent_run}");
    // Neither is held against its routine: the restart was the hub's.
    for id in [&gated, &silent] {
        assert_eq!(held_against(&mut member, id), (0, 0, 0, "on".to_owned()), "{id}: nothing held against it");
    }
    nothing_like(&mut node, "nothing runs twice", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineScriptRun(_))).await;
}

/// An assistant routine changed or turned on through `assistant.routine.upsert`
/// is taken up at once: its events set it off.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_assistant_routine_turned_on_by_upsert_is_set_off_by_its_event() {
    let mut s = start("routines-upsert").await;
    s.member.done("channel.add", json!({ "name": "Line", "kind": "example", "assistant": true }));
    let upsert = |member: &mut Client, routine: Option<&str>, on: bool| {
        let mut args = json!({ "name": "New threads", "line": "Line", "when": { "kind": "on", "event": "thread.created", "debounce_ms": 1000 }, "text": "Say hello.", "on": on });
        if let Some(routine) = routine {
            args["routine"] = json!(routine);
        }
        member.done("assistant.routine.upsert", args)
    };
    let made = upsert(&mut s.member, None, false);
    let id = made["output"]["row"]["id"].as_str().unwrap_or_else(|| panic!("made: {made}")).to_owned();
    s.member.created("thread.create", json!({ "title": "While off", "harness": "a-harness" }));
    s.hub.settle().await;
    assert!(runs(&mut s.member, &id).is_empty(), "off: nothing");
    // Turned on by an upsert: the hub takes it up, and the next event runs it.
    upsert(&mut s.member, Some(&id), true);
    s.hub.settle().await;
    assert_eq!(routine(&mut s.member, &id)["state"], "on");
    s.member.created("thread.create", json!({ "title": "While on", "harness": "a-harness" }));
    let ran = eventually(&s.hub, "a run on the event", || runs(&mut s.member, &id).pop()).await;
    assert_eq!(ran["trigger"]["event"], "thread.created", "{ran}");
}

/// A run the new hub's own first tick stages is sent at once: never taken
/// for one a stopped hub left running.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_staged_by_a_fresh_hubs_first_tick_is_sent_not_held_as_left_over() {
    let scratch = Scratch::new("routines-start-race");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let config = || {
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        config
    };
    let owner = pill_hub::record::init(&config().record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config(), clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    let (a, a_key) = ("nod_01JD0000000000000000000001".to_owned(), "the-key-of-node-1".to_owned());
    member.done("node.pair", json!({ "id": a, "name": "studio", "public_key": pill_hub::keys::digest(&a_key) }));
    // Hourly, with a gate: not due while this hub runs.
    let id = member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Hourly check",
            "when": { "kind": "every", "interval": 3_600_000 },
            "does": { "kind": "turn", "text": "Look." },
            "gate": { "script": inline("./has-news") },
        }),
    );
    drop(member);
    hub.stop().await;
    // Down past its slot: the new hub's first tick stages it.
    clock.advance(3_700_000);
    let hub = Hub::start(config(), clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    let address = format!("ws://{}", hub.node_address());
    let mut node = match StandIn::hello_full(&address, &a, &a_key, None, false, &["durable_steer", CAP_ROUTINE_SCRIPTS]).await {
        Greeted::Welcomed(node, _) => node,
        Greeted::Refused(why) => panic!("not welcomed: {why}"),
    };
    let gate = script_run(&mut node, &id).await;
    node.send(&NodeFrame::RoutineScriptResult(result(&gate, Some(0), "", ""))).await;
    let skipped = eventually(&hub, "its gate's answer taken", || runs(&mut member, &id).pop().filter(|r| r["result"] == "skipped")).await;
    assert_eq!(skipped["outcome"]["kind"], "skipped", "{skipped}");
    // Long past the recovery grace, nothing of it fails as left over.
    clock.advance(pill_hub::routines::RECOVERY_GRACE_MS + 1);
    hub.routines.tick();
    hub.settle().await;
    assert!(runs(&mut member, &id).iter().all(|r| !r["error"].as_str().unwrap_or_default().contains("hub restarted")));
}

// ------------------------------------------------ hardening (B131)

/// A gate pinned to a node that is connected but too old to run routines'
/// programs fails at once, saying so: no wait for a node that is already
/// here (the clock never moves). A watcher pinned to it waits for it to
/// come back updated: never crashed, never turned off.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gate_pinned_to_a_node_too_old_fails_at_once_while_a_watcher_waits() {
    let mut s = start("routines-unsupported").await;
    let (c, c_key) = pair(&mut s, 3, "older");
    let mut old = older_node(&s, &c, &c_key).await;
    eventually(&s.hub, "the older node, connected", || {
        let nodes = s.member.get("nodes", json!({}));
        nodes["nodes"].as_array().and_then(|all| all.iter().find(|n| n["id"] == c.as_str())).filter(|n| n["connected"] == true).map(|_| ())
    })
    .await;
    let gated = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Pinned gate",
            "when": { "kind": "manual" },
            "does": { "kind": "turn", "text": "Go." },
            "gate": { "script": inline("./has-news"), "runs_on": on_node(&c) },
        }),
    );
    s.member.done("routine.run_now", json!({ "routine": gated }));
    let failed = eventually(&s.hub, "the pinned gate fails at once", || runs(&mut s.member, &gated).into_iter().find(|r| r["result"] == "failed")).await;
    assert_eq!(failed["outcome"]["stage"], "gate", "{failed}");
    let message = failed["outcome"]["message"].as_str().unwrap_or_default();
    assert!(message.contains("cannot run on that node") && message.contains("does not run routines' programs"), "{failed}");
    assert!(!message.contains("had nowhere to run"), "never after the dispatch wait: {failed}");
    assert!(routine_threads(&mut s.member, &gated).is_empty());

    let watcher = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Pinned watcher",
            "when": { "kind": "watch", "script": inline("tail -F /var/log/old.log"), "runs_on": on_node(&c) },
            "does": { "kind": "turn", "text": "Look." },
        }),
    );
    let row = eventually(&s.hub, "the pinned watcher waits", || {
        let row = routine(&mut s.member, &watcher);
        (row["watch"]["status"]["state"] == "waiting").then_some(row)
    })
    .await;
    assert_eq!(row["watch"]["status"]["node"], c.as_str(), "{row}");
    assert!(row["watch"]["status"]["reason"].as_str().unwrap_or_default().contains("does not run routines' programs"), "{row}");
    assert_eq!(row["state"], "on", "{row}");
    assert_eq!(row["watch"]["consecutive_failures"].as_u64().unwrap_or_default(), 0, "{row}");
    nothing_like(&mut old, "nothing sent to an older node", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineWatchSync(_) | HubFrame::RoutineScriptRun(_))).await;
}

/// A gate a stopped hub left running, its routine changed after its gate
/// was staged (an event folded into its next run, which moves the routine
/// on but never its run), is still taken as left over after a restart
/// (told by its run, not its routine): it fails once the recovery grace is
/// out, never sent again and never left to be cut.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gate_left_running_is_recovered_though_its_routine_changed_since() {
    let scratch = Scratch::new("routines-restart-changed");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let config = || {
        let mut config = Config::at(&data);
        config.tick_ms = 50;
        config
    };
    let owner = pill_hub::record::init(&config().record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config(), clock.clone()).await.unwrap();
    let member_of = |hub: &Hub| Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    let mut member = member_of(&hub);
    member.harness("a-harness");
    let (a, a_key) = ("nod_01JD0000000000000000000001".to_owned(), "the-key-of-node-1".to_owned());
    member.done("node.pair", json!({ "id": a, "name": "studio", "public_key": pill_hub::keys::digest(&a_key) }));
    let welcome = |address: String| {
        let (a, a_key) = (a.clone(), a_key.clone());
        async move {
            match StandIn::hello_full(&address, &a, &a_key, None, false, &["durable_steer", CAP_ROUTINE_SCRIPTS]).await {
                Greeted::Welcomed(node, _) => node,
                Greeted::Refused(why) => panic!("not welcomed: {why}"),
            }
        }
    };
    let mut node = welcome(format!("ws://{}", hub.node_address())).await;
    let gated = member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Gated",
            "when": { "kind": "on", "event": "thread.created", "debounce_ms": 1000, "coalesce": true },
            "does": { "kind": "turn", "text": "Go." },
            "gate": { "script": inline("sleep 5") },
        }),
    );
    member.created("thread.create", json!({ "title": "Sets it off", "harness": "a-harness" }));
    let sent = script_run(&mut node, &gated).await;
    let left = sent.run.as_str().to_owned();
    let run_of = |member: &mut Client| runs(member, &gated).into_iter().find(|r| r["id"] == left.as_str()).unwrap_or_else(|| panic!("run {left}"));
    // Another event while its gate runs: folded into its next run, the
    // routine's revision moves past its run's.
    member.created("thread.create", json!({ "title": "Folded", "harness": "a-harness" }));
    let row = eventually(&hub, "the event folded", || {
        let row = routine(&mut member, &gated);
        (!row["pending"].is_null()).then_some(row)
    })
    .await;
    assert_eq!(row["running"]["run"], left.as_str(), "{row}");
    let run_rev = run_of(&mut member)["rev"].as_u64().unwrap();
    assert!(row["rev"].as_u64().unwrap() > run_rev, "the routine moved on past its run: {row}");

    drop(member);
    hub.stop().await;
    node.close().await;
    let hub = Hub::start(config(), clock.clone()).await.unwrap();
    let mut member = member_of(&hub);
    let mut node = welcome(format!("ws://{}", hub.node_address())).await;
    // The hub welcomes a node a moment before it tells routines the node is
    // up, which puts the grace off to run from then. It reads the node's
    // frames only after, so once one is taken the clock may move: any sooner
    // and the grace could start from the moved clock, never to run out.
    taken(&hub, &mut node, "node-up").await;
    assert!(run_of(&mut member)["ended"].is_null(), "it waits for its node's word first");
    clock.advance(pill_hub::routines::RECOVERY_GRACE_MS + 1);
    let failed = eventually(&hub, "the left-over gate fails", || {
        hub.routines.tick();
        Some(run_of(&mut member)).filter(|r| r["result"] == "failed")
    })
    .await;
    assert!(failed["error"].as_str().unwrap_or_default().contains("the hub restarted while its gate was running"), "{failed}");
    // Its folded event may start a run of its own; the one left over is
    // never sent again.
    nothing_like(&mut node, "nothing runs twice", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineScriptRun(run) if run.run.as_str() == left)).await;
}

/// A gate's end the record refuses only because it is frozen for a hub
/// move is kept, and lands once it thaws: its node's answer, and the hub's
/// own deadline. Neither run is left to be cut, nor sent again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gates_end_refused_while_the_record_is_frozen_lands_once_it_thaws() {
    let mut s = start("routines-frozen").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let make = |member: &mut Client, name: &str| {
        member.created(
            "routine.create",
            json!({
                "scope": { "kind": "workspace" },
                "name": name,
                "when": { "kind": "manual" },
                "does": { "kind": "turn", "text": "Go." },
                "gate": { "script": inline("./check"), "timeout_ms": 60000 },
            }),
        )
    };

    // Its node answers while the record is frozen.
    let answered = make(&mut s.member, "Answered");
    s.member.done("routine.run_now", json!({ "routine": answered }));
    let gate = script_run(&mut node, &answered).await;
    s.hub.record.freeze(true).await;
    node.send(&NodeFrame::RoutineScriptResult(RoutineScriptResultFrame { gate: None, ..result(&gate, Some(2), "", "boom: frozen out") })).await;
    taken(&s.hub, &mut node, "answered").await;
    s.hub.routines.tick();
    s.hub.settle().await;
    s.hub.record.freeze(false).await;
    s.hub.routines.tick();
    let failed = eventually(&s.hub, "the answer lands after the thaw", || runs(&mut s.member, &answered).into_iter().find(|r| r["result"] == "failed")).await;
    assert_eq!(failed["outcome"]["stage"], "gate", "{failed}");
    assert!(failed["outcome"]["message"].as_str().unwrap_or_default().contains("boom: frozen out"), "{failed}");

    // Its node never answers, and its deadline passes while frozen.
    s.clock.advance(61_000);
    let silent = make(&mut s.member, "Silent");
    s.member.done("routine.run_now", json!({ "routine": silent }));
    let _ = script_run(&mut node, &silent).await;
    s.hub.record.freeze(true).await;
    s.clock.advance(60_000 + pill_hub::routines::ANSWER_GRACE_MS + 1);
    s.hub.routines.tick();
    s.hub.settle().await;
    s.hub.record.freeze(false).await;
    let failed = eventually(&s.hub, "the deadline's failure lands after the thaw", || {
        s.hub.routines.tick();
        runs(&mut s.member, &silent).into_iter().find(|r| r["result"] == "failed")
    })
    .await;
    assert!(failed["error"].as_str().unwrap_or_default().contains("never said how it ended"), "{failed}");
    nothing_like(&mut node, "nothing runs twice", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineScriptRun(_))).await;
}

/// B28 (P2-3), as Track 3 keeps it: a new secret a sealed project's ask
/// kept is that project's own (R1: its owner kept with the secret), so
/// taking the answer back neither widens nor narrows it, and its watcher
/// keeps it; a workspace's secret is never picked into the sealed project's
/// work at all (Review 1 P2-2), so no answer ever lends it one to take back.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sealed_projects_secret_ask_answer_taken_back_keeps_its_watcher() {
    let mut s = start("routines-secret-ask").await;
    let (a, a_key) = pair(&mut s, 1, "client box");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let (client, _) = s.member.project_with("Client S", json!({}));
    let sealed = s.member.created("compartment.create", json!({ "name": "Client S", "sealed": true }));
    s.member.done("project.set_compartment", json!({ "project": client, "compartment": sealed }));
    let place = place_of(&mut s.member, &a);
    s.member.done(
        "reach.set",
        json!({ "target": { "kind": "place", "place": place }, "reach": { "projects": { "kind": "compartments", "compartments": [sealed] }, "threads": { "kind": "none" } }, "force": true }),
    );
    let worker = s.member.created("thread.create", json!({ "project": client, "title": "Client deploy" }));
    s.hub.keys.put_secret("SAVED_TOKEN", "saved-value-1", s.clock.now()).unwrap();
    // `refused`: the answer is refused across the wall (a workspace's
    // secret picked into the sealed project), so no watcher is made.
    for (name, answer, value, refused) in [
        ("NEW_TOKEN", json!({ "kind": "given", "secret": "pasted-value-2" }), "pasted-value-2", false),
        ("SAVED_TOKEN", json!({ "kind": "given", "saved": "SAVED_TOKEN" }), "saved-value-1", true),
    ] {
        let mut agent = as_thread(&s.hub, &worker);
        let raised = agent.done(
            "ask.raise",
            json!({
                "title": "A token for the client's deploy",
                "context": "The client's deploy watcher needs a token and none is kept for it yet.",
                "parts": [{ "id": "token", "kind": "secret", "name": name, "what": "The client's deploy token" }]
            }),
        );
        let ask = raised["output"]["ask"]["id"].as_str().unwrap_or_else(|| panic!("raised: {raised}")).to_owned();
        if refused {
            // Review 1 P2-2: a workspace's secret is never taken into a
            // sealed project's work by an answer (nor written over from it).
            let why = s.member.cmd("ask.answer", json!({ "ask": ask, "part": "token", "value": answer, "through": "the app" })).expect_err("across the wall");
            assert!(why.to_string().contains("never picked or written over from here"), "{why}");
            continue;
        }
        s.member.done("ask.answer", json!({ "ask": ask, "part": "token", "value": answer, "through": "the app" }));
        let id = s.member.created(
            "routine.create",
            json!({
                "scope": { "kind": "project", "project": client },
                "name": format!("Watch with {name}"),
                "when": { "kind": "watch", "script": inline("./follow-deploys"), "env_keys": [name] },
                "does": { "kind": "turn", "text": "Look." },
            }),
        );
        let env = |sync: &RoutineWatchSync| sync.watches.iter().find(|w| w.routine.as_str() == id).and_then(|w| w.env.get(name).cloned());
        sync_where(&mut node, "the watcher with its secret", |sync| env(sync).as_deref() == Some(value)).await;
        s.member.done("ask.take_back", json!({ "ask": ask, "part": "token" }));
        {
            // A new one: still the sealed project's own, and no one else's.
            let project = pill_proto::ProjectId::parse(&client).unwrap();
            let (uses, _) = pill_hub::reads::secret_uses_of_work(&s.hub.record, &s.hub.keys, Some(&project)).await.unwrap();
            assert_eq!(uses.get(name), Some(&true), "its own after the take-back");
            let (uses, unowned) = pill_hub::reads::secret_uses_of_work(&s.hub.record, &s.hub.keys, None).await.unwrap();
            assert!(!uses.get(name).copied().unwrap_or(unowned), "never the workspace's");
            nothing_like(&mut node, "the watcher is never stopped", Duration::from_millis(500), |f| matches!(f, HubFrame::RoutineWatchSync(sync) if !names(sync, &id))).await;
            s.member.done("routine.turn_off", json!({ "routine": id }));
            sync_where(&mut node, "the watcher turned off", |sync| !names(sync, &id)).await;
        }
    }
}

// ------------------------------------------- infrastructure, not the routine

/// A node's word that its update is at `state`.
fn update_at(state: pill_proto::fleet::NodeUpdateState) -> NodeFrame {
    NodeFrame::UpdateState(pill_proto::fleet::UpdateReport { id: "upd_01JD0000000000000000000001".into(), version: "9.9.9".into(), state, error: None, code: None, progress: None })
}

/// Its counts against itself: failures in a row, runs, runs since on.
fn held_against(member: &mut Client, id: &str) -> (u64, u64, u64, String) {
    let row = routine(member, id);
    let n = |key: &str| row[key].as_u64().unwrap_or_default();
    (n("failures"), n("runs"), n("since_on"), row["state"].as_str().unwrap_or_default().to_owned())
}

/// A gate or script is never sent to a node draining for, or swapping in,
/// an update: one that may run anywhere goes to another node that fits once
/// one is there; one pinned to it waits, and fails once it waited too long,
/// held against its routine in no way however often; once the update is
/// over it runs there again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gate_or_script_never_goes_to_an_updating_node_and_its_wait_never_counts() {
    use pill_proto::fleet::NodeUpdateState;
    let mut s = start("routines-updating").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let (b, b_key) = pair(&mut s, 2, "laptop");
    let mut node_a = scripts_node(&s, &a, &a_key).await;
    node_a.send(&update_at(NodeUpdateState::Draining)).await;
    taken(&s.hub, &mut node_a, "draining").await;

    let anywhere = s.member.created(
        "routine.create",
        json!({ "scope": { "kind": "workspace" }, "name": "Anywhere", "when": { "kind": "manual" }, "does": { "kind": "script", "script": inline("./backup") } }),
    );
    s.member.done("routine.run_now", json!({ "routine": anywhere }));
    s.hub.settle().await;
    nothing_like(&mut node_a, "nothing is sent to a draining node", Duration::from_millis(300), |f| matches!(f, HubFrame::RoutineScriptRun(_))).await;
    assert!(runs(&mut s.member, &anywhere).iter().all(|r| r["ended"].is_null()), "it waits");
    let mut node_b = scripts_node(&s, &b, &b_key).await;
    let sent = script_run(&mut node_b, &anywhere).await;
    node_b.send(&NodeFrame::RoutineScriptResult(result(&sent, Some(0), "backed up", ""))).await;
    eventually(&s.hub, "it ran on the other node", || runs(&mut s.member, &anywhere).into_iter().find(|r| r["result"] == "ok")).await;
    node_b.close().await;

    node_a.send(&update_at(NodeUpdateState::Swapping)).await;
    taken(&s.hub, &mut node_a, "swapping").await;
    let pinned = s.member.created(
        "routine.create",
        json!({ "scope": { "kind": "workspace" }, "name": "Pinned", "when": { "kind": "manual" }, "does": { "kind": "script", "script": inline("./sync"), "runs_on": on_node(&a) } }),
    );
    for n in 1..=pill_proto::ROUTINE_FAILURES_ASK as usize + 1 {
        s.clock.advance(61_000);
        s.member.done("routine.run_now", json!({ "routine": pinned }));
        s.hub.settle().await;
        s.clock.advance(pill_hub::routines::DISPATCH_WAIT_MS + 1);
        let failed = eventually(&s.hub, "the pinned run fails once it waited too long", || {
            s.hub.routines.tick();
            let failed: Vec<Value> = runs(&mut s.member, &pinned).into_iter().filter(|r| r["result"] == "failed").collect();
            (failed.len() == n).then(|| failed[n - 1].clone())
        })
        .await;
        assert_eq!(failed["error"], "its script had nowhere to run: studio is updating", "{failed}");
        assert_eq!(held_against(&mut s.member, &pinned), (0, 0, 0, "on".to_owned()), "nothing held against it");
    }
    nothing_like(&mut node_a, "still nothing sent to it", Duration::from_millis(200), |f| matches!(f, HubFrame::RoutineScriptRun(_))).await;
    assert!(routine_threads(&mut s.member, &pinned).is_empty());

    // Its update over, it runs there again.
    s.clock.advance(61_000);
    s.member.done("routine.run_now", json!({ "routine": pinned }));
    s.hub.settle().await;
    node_a.send(&update_at(NodeUpdateState::Current)).await;
    let sent = script_run(&mut node_a, &pinned).await;
    node_a.send(&NodeFrame::RoutineScriptResult(result(&sent, Some(0), "synced", ""))).await;
    eventually(&s.hub, "it ran there", || runs(&mut s.member, &pinned).into_iter().find(|r| r["result"] == "ok")).await;
}

/// The `n`th failed run of a gate its node failed, once it lands: its error,
/// the hub's words said once, and nothing held against its routine.
async fn infra_failure(s: &mut Started, gated: &str, n: usize, what: &str) -> String {
    let failed = eventually(&s.hub, what, || {
        s.hub.routines.tick();
        let failed: Vec<Value> = runs(&mut s.member, gated).into_iter().filter(|r| r["result"] == "failed").collect();
        (failed.len() == n).then(|| failed[n - 1].clone())
    })
    .await;
    let error = failed["error"].as_str().unwrap_or_default().to_owned();
    assert!(error.starts_with("its gate failed: ") && !error.contains("its gate failed: its gate failed"), "{failed}");
    assert_eq!(held_against(&mut s.member, gated), (0, 0, 0, "on".to_owned()), "{what}: nothing held against it");
    error
}

/// A gate its node never answered, whose node went away, or that its node
/// cut short while its routine was on fails each time, with the hub's words
/// said once ("its gate failed: ...", never twice), and never counts
/// against its routine however often: no failure in a row, no wake of its
/// `on_error`, never turned off.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gate_its_node_lost_again_and_again_never_turns_its_routine_off() {
    let mut s = start("routines-infra").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let gated = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Gated",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("./backup"), "on_error": { "prompt": "Fix the backups." } },
            "gate": { "script": inline("sleep 100"), "timeout_ms": 60000 },
        }),
    );
    let mut failures = 0;
    for round in 0..2 {
        // Its node never answers.
        s.clock.advance(61_000);
        s.member.done("routine.run_now", json!({ "routine": gated }));
        let _ = script_run(&mut node, &gated).await;
        s.clock.advance(60_000 + pill_hub::routines::ANSWER_GRACE_MS + 1);
        failures += 1;
        let error = infra_failure(&mut s, &gated, failures, "the silent gate fails").await;
        assert!(error.starts_with("its gate failed: its node never said how it ended within "), "{error}");

        // Its node cuts it short (it stopped, or restarted) though its
        // routine is on.
        s.clock.advance(61_000);
        s.member.done("routine.run_now", json!({ "routine": gated }));
        let gate = script_run(&mut node, &gated).await;
        node.send(&NodeFrame::RoutineScriptResult(RoutineScriptResultFrame { cancelled: true, gate: None, ..result(&gate, None, "", "") })).await;
        failures += 1;
        let error = infra_failure(&mut s, &gated, failures, "the gate cut short on its node fails").await;
        assert_eq!(error, "its gate failed: cancelled on its node: the node went away or stopped while it ran");

        // Its node goes away mid-gate, and comes back after.
        s.clock.advance(61_000);
        s.member.done("routine.run_now", json!({ "routine": gated }));
        let _ = script_run(&mut node, &gated).await;
        node.close().await;
        eventually(&s.hub, "the node, away", || {
            let nodes = s.member.get("nodes", json!({}));
            nodes["nodes"].as_array().and_then(|all| all.iter().find(|n| n["id"] == a.as_str())).filter(|n| n["connected"] == false).map(|_| ())
        })
        .await;
        s.hub.settle().await;
        s.clock.advance(pill_hub::routines::DISCONNECT_GRACE_MS + 1);
        failures += 1;
        let error = infra_failure(&mut s, &gated, failures, "the lost gate fails").await;
        assert_eq!(error, "its gate failed: its node disconnected while it was running", "round {round}");
        node = scripts_node(&s, &a, &a_key).await;
    }
    assert!(failures > pill_proto::ROUTINE_FAILURES_ASK as usize);
    nothing_like(&mut node, "nothing is run again", Duration::from_millis(200), |f| matches!(f, HubFrame::RoutineScriptRun(_))).await;
    assert!(routine_threads(&mut s.member, &gated).is_empty(), "its on_error woke nobody");
}

/// A gate or script its node cut short as it stopped says so in the node's
/// own words, and is held against its routine in no way: no failure in a
/// row, no wake of its `on_error`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_program_its_stopping_node_cut_short_keeps_the_nodes_words_and_never_counts() {
    let mut s = start("routines-node-stopping").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let on_error = json!({ "prompt": "Fix the backups." });
    let gated = s.member.created(
        "routine.create",
        json!({
            "scope": { "kind": "workspace" },
            "name": "Gated",
            "when": { "kind": "manual" },
            "does": { "kind": "script", "script": inline("./backup"), "on_error": on_error.clone() },
            "gate": { "script": inline("sleep 100") },
        }),
    );
    let scripted = s.member.created(
        "routine.create",
        json!({ "scope": { "kind": "workspace" }, "name": "Scripted", "when": { "kind": "manual" }, "does": { "kind": "script", "script": inline("./sync"), "on_error": on_error } }),
    );
    for (id, error) in [
        (&gated, "its gate failed: cancelled on its node: not run: the node is stopping"),
        (&scripted, "its script failed: cancelled on its node: not run: the node is stopping"),
    ] {
        s.member.done("routine.run_now", json!({ "routine": id }));
        let sent = script_run(&mut node, id).await;
        let cut = RoutineScriptResultFrame { cancelled: true, gate: None, error: Some("not run: the node is stopping".into()), ..result(&sent, None, "", "") };
        node.send(&NodeFrame::RoutineScriptResult(cut)).await;
        let failed = eventually(&s.hub, "the cut-short run fails", || runs(&mut s.member, id).pop().filter(|r| r["result"] == "failed")).await;
        assert_eq!(failed["error"], error, "{failed}");
        assert_eq!(held_against(&mut s.member, id), (0, 0, 0, "on".to_owned()), "{id}: nothing held against it");
        assert!(routine_threads(&mut s.member, id).is_empty(), "{id}: its on_error woke nobody");
    }
}

/// R1: a script its node refused or could not start (no exit code, no
/// signal, not cut short) is said as its node's words, never "ended by a
/// signal"; it is the routine's own failure, not its machine's, so it
/// counts and, at three in a row, turns it off.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_script_its_node_could_not_start_is_said_so_and_counts() {
    let mut s = start("routines-node-refused").await;
    let (a, a_key) = pair(&mut s, 1, "studio");
    let mut node = scripts_node(&s, &a, &a_key).await;
    let id = s.member.created(
        "routine.create",
        json!({ "scope": { "kind": "workspace" }, "name": "Backups", "when": { "kind": "manual" }, "does": { "kind": "script", "script": inline("./backup") } }),
    );
    for n in 1..=3u64 {
        s.clock.advance(61_000);
        s.member.done("routine.run_now", json!({ "routine": id }));
        let sent = script_run(&mut node, &id).await;
        let refused = RoutineScriptResultFrame { error: Some("could not start bash: No such file".into()), ..result(&sent, None, "", "") };
        node.send(&NodeFrame::RoutineScriptResult(refused)).await;
        let failed = eventually(&s.hub, "the refused run fails", || {
            let all = runs(&mut s.member, &id);
            (all.iter().filter(|r| r["result"] == "failed").count() as u64 == n).then(|| all.last().cloned()).flatten()
        })
        .await;
        assert_eq!(failed["error"], "its script failed on its machine: could not start bash: No such file", "{failed}");
        assert!(!failed["error"].as_str().unwrap().contains("ended by a signal"), "{failed}");
        assert!(failed.get("infra").is_none_or(|infra| infra == false), "its own failure, not its machine's: {failed}");
        let (failures, _, _, state) = held_against(&mut s.member, &id);
        assert_eq!(failures, n, "it counts");
        assert_eq!(state, if n < 3 { "on" } else { "off" }, "run {n}");
    }
}
