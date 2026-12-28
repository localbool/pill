//! Remote computer use, both ways round, with a stand-in `cua-driver` and a
//! stand-in hub between two runtimes: a calling place with no desktop of
//! its own (a cloud sandbox's) and the machine it drives.
//!
//! The calling thread's harness lists the machine's tools (each able to
//! name the machine), calls them through the hub, and cancels them there;
//! the machine runs each call as one of its own threads' (one FIFO lease
//! with its local threads, the member's stop for the turn, the end of the
//! turn) and says what it did to the hub, never into a list of its own.
//!
//! Skipped where there is no `python3`. Run with
//! `cargo test -p pill-node --test remote_cua`.

#[path = "common/files.rs"]
mod files;
use files::write_executable;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pill_node::cua::supervisor::DriverConfig;
use pill_node::cua::{CuaHost, CuaRuntime};
use pill_proto::cua::{ComputerUseSettings, ComputerUseStatus, CuaActionStatus, CuaControl, CuaLeaseState, CuaPipFrameEvent};
use pill_proto::remote_cua::{CuaEntryFrame, CuaRpcReply, CuaTargetInfo, CuaTargets};
use pill_proto::transcript::EntryBody;
use pill_proto::wire::NodeFrame;
use pill_proto::ThreadId;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

const MOCK: &str = r#"#!/usr/bin/env python3
import sys, os, json, socket, signal, threading, time
args = sys.argv[1:]
log = os.path.join(os.path.dirname(os.path.abspath(__file__)), "log")
os.makedirs(log, exist_ok=True)
def sock():
    return args[args.index("--socket") + 1]
if args and args[0] == "serve":
    s = socket.socket(socket.AF_UNIX)
    s.bind(sock())
    s.listen(8)
    signal.signal(signal.SIGTERM, lambda *a: os._exit(0))
    while True:
        c, _ = s.accept()
elif args and args[0] == "mcp":
    lock = threading.Lock()
    def send(o):
        with lock:
            sys.stdout.write(json.dumps(o) + "\n")
            sys.stdout.flush()
    tools = [{"name": n, "description": n, "inputSchema": {"type": "object", "properties": {}}} for n in ["click", "slow", "get_desktop_state", "install_extension"]]
    def handle(m):
        method, i, p = m.get("method"), m.get("id"), m.get("params") or {}
        if method == "initialize":
            return send({"jsonrpc": "2.0", "id": i, "result": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "cua-driver", "version": "0.73.7"}}})
        if method == "tools/list":
            return send({"jsonrpc": "2.0", "id": i, "result": {"tools": tools}})
        if method == "tools/call":
            name = p.get("name")
            with open(os.path.join(log, "calls.log"), "a") as f:
                f.write(name + "\n")
            # As the driver does: a packed tool refuses an argument it does
            # not know.
            known = {"apps": {"select", "launch", "focus"}, "computer": {"view", "window", "actions", "stop"}, "browser": {"profile", "steps"}}
            for key in p.get("arguments") or {}:
                if name in known and key not in known[name]:
                    return send({"jsonrpc": "2.0", "id": i, "error": {"code": -32602, "message": "Invalid %s request, nothing sent: unknown field `%s`" % (name, key)}})
            if name == "slow":
                time.sleep(4)
            if name == "check_permissions":
                return send({"jsonrpc": "2.0", "id": i, "result": {"structuredContent": {"accessibility": True, "screen_recording": True}}})
            return send({"jsonrpc": "2.0", "id": i, "result": {"content": [{"type": "text", "text": name + " done"}]}})
        send({"jsonrpc": "2.0", "id": i, "error": {"code": -32601, "message": "no"}})
    for line in sys.stdin:
        m = json.loads(line)
        if m.get("id") is None:
            continue
        threading.Thread(target=handle, args=(m,), daemon=True).start()
"#;

const QUICK: Duration = Duration::from_secs(20);

fn python() -> bool {
    std::process::Command::new("python3").arg("--version").output().is_ok_and(|out| out.status.success())
}

struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Folder {
        let dir = std::env::temp_dir().join(format!("pill-rcua-{name}-{}-{}", std::process::id(), uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(dir.join("log")).unwrap();
        Folder(dir)
    }

    fn config(&self, driver: bool) -> DriverConfig {
        let binary = self.0.join("cua-driver");
        if driver {
            write_executable(&binary, MOCK);
        }
        DriverConfig { binary: driver.then_some(binary), socket: self.0.join("run/d.sock"), run_dir: self.0.join("run"), host_bundle_id: None, home: self.0.join("cua-home") }
    }

    /// The agents' calls, in order: not what the node asks for itself (how
    /// the driver stands, a session's cursor, its end as a hold ends).
    fn calls(&self) -> Vec<String> {
        const OWN: [&str; 4] = ["check_permissions", "health_report", "set_agent_cursor", "end_session"];
        std::fs::read_to_string(self.0.join("log/calls.log")).unwrap_or_default().lines().map(str::to_owned).filter(|c| !OWN.contains(&c.as_str())).collect()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn thread(n: u8) -> ThreadId {
    ThreadId::parse(&format!("thr_01M9ECNYV31QHP2887N7N1083{n}")).unwrap()
}

/// What a place's runtime said: entries of its own threads, and the frames
/// it sent the hub.
#[derive(Default)]
struct Said {
    entries: Mutex<Vec<(ThreadId, EntryBody)>>,
    running: Mutex<HashSet<ThreadId>>,
    refused: Mutex<Option<String>>,
}

struct Host {
    said: Arc<Said>,
    from: &'static str,
    hub: mpsc::UnboundedSender<(&'static str, NodeFrame)>,
}

impl CuaHost for Host {
    fn entry(&self, thread: &ThreadId, _: &str, _: bool, entry: EntryBody) {
        self.said.entries.lock().unwrap().push((thread.clone(), entry));
    }
    fn pip(&self, _: CuaPipFrameEvent) {}
    fn status(&self, _: ComputerUseStatus) {}
    fn turn_running(&self, thread: &ThreadId) -> bool {
        self.said.running.lock().unwrap().contains(thread)
    }
    fn stopping(&self, _: &ThreadId) -> bool {
        false
    }
    fn turn_mark(&self, thread: &ThreadId) -> Option<i64> {
        self.turn_running(thread).then_some(1)
    }
    fn desktop_refused(&self, _: &ThreadId) -> Option<String> {
        self.said.refused.lock().unwrap().clone()
    }
    /// None is: a cloud sandbox's thread, refused its own desktop
    /// (`refused`), still drives another machine's.
    fn remote_desktop_refused(&self, _: &ThreadId) -> Option<String> {
        None
    }
    fn send_frame(&self, frame: NodeFrame) -> bool {
        self.hub.send((self.from, frame)).is_ok()
    }
}

/// The stand-in hub: a call of the caller's goes to the machine with the
/// hub's turn on it (none: refused, as an ended turn is), its answer back,
/// a cancel on; the machine's entries are kept as the hub would pass them.
struct Hub {
    mark: Mutex<Option<i64>>,
    entries: Mutex<Vec<CuaEntryFrame>>,
    cancels: Mutex<usize>,
}

fn route(hub: Arc<Hub>, caller: Arc<CuaRuntime>, target: Arc<CuaRuntime>, mut frames: mpsc::UnboundedReceiver<(&'static str, NodeFrame)>) {
    tokio::spawn(async move {
        while let Some((from, frame)) = frames.recv().await {
            match (from, frame) {
                ("caller", NodeFrame::CuaRpcReq(mut req)) => {
                    let mark = *hub.mark.lock().unwrap();
                    match mark {
                        Some(mark) => {
                            req.turn_mark = Some(mark);
                            target.take_remote(req);
                        }
                        None => caller.remote_answered(CuaRpcReply::failed(req.req_id, "this thread's turn has ended")),
                    }
                }
                ("caller", NodeFrame::CuaRpcCancel(cancel)) => {
                    *hub.cancels.lock().unwrap() += 1;
                    target.remote_cancelled(&cancel.req_id);
                }
                ("target", NodeFrame::CuaRpcReply(reply)) => caller.remote_answered(reply),
                ("target", NodeFrame::CuaEntry(entry)) => hub.entries.lock().unwrap().push(entry),
                _ => {}
            }
        }
    });
}

/// One harness's `pill_cua` server on the calling place.
struct Harness {
    write: tokio::io::WriteHalf<tokio::io::DuplexStream>,
    lines: tokio::io::Lines<BufReader<tokio::io::ReadHalf<tokio::io::DuplexStream>>>,
}

impl Harness {
    fn start(runtime: &Arc<CuaRuntime>, thread: ThreadId) -> Harness {
        let (ours, theirs) = tokio::io::duplex(1 << 20);
        let (read, write) = tokio::io::split(theirs);
        tokio::spawn(runtime.clone().session(thread, BufReader::new(read), write));
        let (read, write) = tokio::io::split(ours);
        Harness { write, lines: BufReader::new(read).lines() }
    }

    async fn say(&mut self, message: Value) {
        self.write.write_all(format!("{message}\n").as_bytes()).await.unwrap();
        self.write.flush().await.unwrap();
    }

    async fn ask(&mut self, id: u64, method: &str, params: Value) -> Value {
        self.say(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })).await;
        self.answer(id).await
    }

    async fn answer(&mut self, id: u64) -> Value {
        loop {
            let line = tokio::time::timeout(QUICK, self.lines.next_line()).await.expect("an answer in time").unwrap().expect("the server is there");
            let message: Value = serde_json::from_str(&line).unwrap();
            if message["id"] == json!(id) {
                return message["result"].clone();
            }
        }
    }
}

fn text(result: &Value) -> String {
    result["content"][0]["text"].as_str().unwrap_or_default().to_owned()
}

async fn until<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
    let deadline = tokio::time::Instant::now() + QUICK;
    loop {
        if let Some(found) = look() {
            return found;
        }
        assert!(tokio::time::Instant::now() < deadline, "{what} in time");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn leases(entries: &[(ThreadId, EntryBody)], of: &ThreadId) -> Vec<CuaLeaseState> {
    entries
        .iter()
        .filter(|(thread, _)| thread == of)
        .filter_map(|(_, entry)| match entry {
            EntryBody::CuaLease { lease } => Some(lease.state.clone()),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sandboxs_thread_drives_a_machine_as_one_of_its_own_through_the_hub() {
    if !cfg!(unix) || !python() {
        eprintln!("skipped: no python3 for the stand-in cua-driver");
        return;
    }
    let (machine_dir, sandbox_dir) = (Folder::new("machine"), Folder::new("sandbox"));
    let (frames, from_places) = mpsc::unbounded_channel();

    // The machine: its driver, a thread of its own.
    let target = CuaRuntime::new(machine_dir.config(true));
    let on_machine = Arc::new(Said::default());
    target.set_host(Arc::new(Host { said: on_machine.clone(), from: "target", hub: frames.clone() }));
    target.set_hub_speaks(true).await;
    let local = thread(1);
    on_machine.running.lock().unwrap().insert(local.clone());

    // The sandbox: no driver, no desktop of its own.
    let caller = CuaRuntime::new(sandbox_dir.config(false));
    let in_sandbox = Arc::new(Said::default());
    *in_sandbox.refused.lock().unwrap() = Some("a cloud sandbox has no desktop of the person's".into());
    caller.set_host(Arc::new(Host { said: in_sandbox.clone(), from: "caller", hub: frames.clone() }));
    caller.set_hub_speaks(true).await;
    let remote = thread(2);
    in_sandbox.running.lock().unwrap().insert(remote.clone());
    assert!(!caller.offered(), "nothing to offer before the hub says a machine");

    let hub = Arc::new(Hub { mark: Mutex::new(Some(7)), entries: Mutex::default(), cancels: Mutex::default() });
    route(hub.clone(), caller.clone(), target.clone(), from_places);

    // The hub says the machine: computer use is offered in the sandbox.
    let mac: CuaTargetInfo = serde_json::from_value(json!({ "node": "nod_01JD0000000000000000000001", "name": "MacBook Pro", "os": "macos" })).unwrap();
    caller.set_remote_targets(CuaTargets { targets: vec![mac], this: None });
    assert!(caller.offered() && !caller.local_offered());

    let mut harness = Harness::start(&caller, remote.clone());
    let init = harness.ask(1, "initialize", json!({ "protocolVersion": "2025-06-18" })).await;
    assert!(init["instructions"].as_str().unwrap().contains("MacBook Pro (nod_01JD0000000000000000000001)"), "{init}");

    // Its tools are the machine's, withheld ones left out, each able to
    // name the machine.
    let listed = harness.ask(2, "tools/list", json!({})).await;
    let tools = listed["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["click", "slow", "get_desktop_state"]);
    assert_eq!(tools[0]["inputSchema"]["properties"]["machine"]["type"], "string");

    // A call runs on the machine's driver, the machine named left out.
    let clicked = harness.ask(3, "tools/call", json!({ "name": "click", "arguments": { "x": 1, "machine": "MacBook Pro" } })).await;
    assert_eq!(text(&clicked), "click done", "{clicked}");
    assert_eq!(machine_dir.calls(), ["click"]);
    // A packed tool, which refuses any argument it does not know, is given
    // neither the machine nor a session.
    for (id, name, arguments) in [(31, "apps", json!({ "select": 42, "machine": "MacBook Pro" })), (32, "computer", json!({ "machine": "MacBook Pro" })), (33, "browser", json!({ "steps": [{ "eval": "1" }], "machine": "MacBook Pro" }))] {
        let done = harness.ask(id, "tools/call", json!({ "name": name, "arguments": arguments })).await;
        assert_eq!(text(&done), format!("{name} done"), "{done}");
    }
    // What it did is said to the hub for the sandbox's thread, never in a
    // list of the machine's own.
    let said = until("the call's entries at the hub", || {
        let entries = hub.entries.lock().unwrap();
        entries.iter().any(|e| matches!(&e.entry, EntryBody::CuaAction { action } if action.status == CuaActionStatus::Completed)).then(|| entries.clone())
    })
    .await;
    assert!(said.iter().all(|e| e.thread == remote && e.is_cua()));
    assert!(said.iter().any(|e| matches!(&e.entry, EntryBody::CuaLease { lease } if lease.state == CuaLeaseState::Active)));
    assert!(on_machine.entries.lock().unwrap().is_empty(), "nothing in the machine's own lists");

    // One lease for both: the sandbox's thread holds the desktop with a
    // slow call; the machine's own thread waits its turn behind it.
    let slow = {
        let caller = caller.clone();
        let remote = remote.clone();
        tokio::spawn(async move {
            let mut harness = Harness::start(&caller, remote);
            harness.ask(4, "tools/call", json!({ "name": "slow", "arguments": {} })).await
        })
    };
    until("the slow call under way", || machine_dir.calls().contains(&"slow".to_owned()).then_some(())).await;
    let local_call = {
        let (target, local) = (target.clone(), local.clone());
        tokio::spawn(async move { target.call(&local, json!({ "name": "click", "arguments": {} })).await })
    };
    let waited = until("the machine's own thread queued", || leases(&on_machine.entries.lock().unwrap(), &local).first().cloned()).await;
    assert!(matches!(&waited, CuaLeaseState::Queued { holder_thread_id, .. } if holder_thread_id == &remote), "it waits behind the sandbox's thread: {waited:?}");
    assert_eq!(text(&slow.await.unwrap()), "slow done");
    // The sandbox's turn ends (the hub says so): the machine's own thread
    // is next.
    target.remote_turn_ended(&remote);
    assert_eq!(text(&local_call.await.unwrap()), "click done");
    let order = machine_dir.calls();
    assert_eq!(&order[order.len() - 2..], ["slow", "click"], "first come, first served");
    // Its own turn ends too.
    on_machine.running.lock().unwrap().remove(&local);
    target.turn_ended(&local);
    *hub.mark.lock().unwrap() = Some(8);

    // A call the harness gives up on is cancelled at the hub, and stops on
    // the machine.
    harness.say(json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "slow", "arguments": {} } })).await;
    until("the second slow call under way", || (machine_dir.calls().iter().filter(|c| *c == "slow").count() == 2).then_some(())).await;
    harness.say(json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": 5 } })).await;
    until("the cancel at the hub", || (*hub.cancels.lock().unwrap() == 1).then_some(())).await;
    until("the stopped step said", || {
        hub.entries.lock().unwrap().iter().any(|e| matches!(&e.entry, EntryBody::CuaAction { action } if action.status == CuaActionStatus::Stopped)).then_some(())
    })
    .await;

    // The member stops the sandbox's thread on the machine: refused for
    // the rest of its turn, its hold let go.
    target.control(CuaControl::StopThread { thread: remote.clone() }).await.unwrap();
    let refused = harness.ask(6, "tools/call", json!({ "name": "click", "arguments": {} })).await;
    assert!(text(&refused).contains("stopped this thread's computer use"), "{refused}");
    // Its next turn may again.
    *hub.mark.lock().unwrap() = Some(9);
    let again = harness.ask(7, "tools/call", json!({ "name": "click", "arguments": {} })).await;
    assert_eq!(text(&again), "click done", "{again}");

    // The same thread with a turn of its own on the machine: what it does
    // there is said in the machine's own list, never sent to the hub.
    let at_hub = hub.entries.lock().unwrap().len();
    on_machine.running.lock().unwrap().insert(remote.clone());
    assert_eq!(text(&target.call(&remote, json!({ "name": "click", "arguments": {} })).await), "click done");
    on_machine.running.lock().unwrap().remove(&remote);
    assert!(on_machine.entries.lock().unwrap().iter().any(|(thread, entry)| thread == &remote && matches!(entry, EntryBody::CuaAction { .. })), "said where its turn runs");
    assert_eq!(hub.entries.lock().unwrap().len(), at_hub, "nothing of it went to the hub");

    // A machine named that is not text is refused, never dropped quietly.
    let odd = harness.ask(70, "tools/call", json!({ "name": "click", "arguments": { "machine": 7 } })).await;
    assert!(text(&odd).contains("as text"), "{odd}");

    // Its turn ends: it lets go of the desktop, said to the hub.
    target.remote_turn_ended(&remote);
    until("the release at the hub", || {
        hub.entries.lock().unwrap().iter().rev().find_map(|e| match &e.entry {
            EntryBody::CuaLease { lease } => Some(lease.state == CuaLeaseState::Released),
            _ => None,
        })
        .filter(|released| *released)
    })
    .await;
    assert!(target.status().lease.holder.is_none());
    // An ended turn calls nothing.
    *hub.mark.lock().unwrap() = None;
    let ended = harness.ask(8, "tools/call", json!({ "name": "click", "arguments": {} })).await;
    assert!(text(&ended).contains("turn has ended"), "{ended}");

    // The machine stops taking calls from other places: refused there, and
    // its own threads still use it.
    *hub.mark.lock().unwrap() = Some(10);
    on_machine.running.lock().unwrap().insert(local.clone());
    target.apply_settings(ComputerUseSettings { remote_enabled: false, ..ComputerUseSettings::default() }).await;
    let off = harness.ask(9, "tools/call", json!({ "name": "click", "arguments": {} })).await;
    assert!(text(&off).contains("doesn't take computer use from other places"), "{off}");
    assert_eq!(text(&target.call(&local, json!({ "name": "click", "arguments": {} })).await), "click done");

    // A new connection to the hub forgets the machines: nothing offered, and
    // a machine named is never run here instead.
    caller.set_hub_speaks(true).await;
    assert!(!caller.offered());
    let calls_before = machine_dir.calls().len();
    let named = harness.ask(11, "tools/call", json!({ "name": "click", "arguments": { "machine": "MacBook Pro" } })).await;
    assert!(text(&named).contains("No other machine can be reached"), "{named}");
    assert_eq!(machine_dir.calls().len(), calls_before);
    target.shutdown().await;
}
