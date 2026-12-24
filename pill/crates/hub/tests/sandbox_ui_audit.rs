//! What the member sees of cloud thread sandboxes (Wave S4): Settings'
//! list shows each thread's sandbox, running or asleep, with its thread,
//! project, state and kind beside the provider's own sandboxes; a member
//! wakes a sleeping one (`sandbox.wake`) and stops or destroys it; a turn
//! waiting on its sandbox says calmly whether it is being started or woken
//! (`Thread.sandbox_status`), and says nothing once the turn reaches it.
//! Through all of it no thread's sandbox is ever a node: no `Node` row, no
//! machine in `fleet.status` or `places.list`.
//!
//! Unix only: its stand-in sandbox providers are `/bin/sh` scripts.
#![cfg(unix)]

mod common;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use futures_util::{SinkExt, StreamExt};
use pill_hub::sandbox_links::{BindingState, EnsureOpts};
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::wire::{Ack, Applied, Carries, Hello, HubFrame, NodeFrame, StartTurn, TurnOutcome, WIRE_VERSION};
use pill_proto::{IdGen, SandboxProvider, ThreadId, Workspace, WORKSPACE_KEY};
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

const WITHIN: Duration = Duration::from_secs(30);

/// The stand-in provider: each sandbox a folder under `boxes/`, its state
/// in `state`. Its `list` names the sandboxes that run, with their size, as
/// a provider that lists only those it bills does: a sleeping one is not in
/// it. `create-wait` and `resume-wait`: the seconds those take.
const PLUGIN: &str = r#"#!/bin/sh
here=$(dirname "$0"); root="$here/boxes"; mkdir -p "$root"
c="$1"; shift
gone() { echo "{\"error\":{\"code\":\"not_found\",\"message\":\"no such sandbox\"}}"; exit 1; }
case "$c" in
describe)
  echo '{"api":1,"name":"Mock Cloud","create":["project","ttl","from","inbound","isolated"],"fields":{"live_sandboxes":true,"stop_action":true,"resources":true,"warm_bases":true},"capabilities":{"endpoint":true,"resume":true,"closed_inbound":"private-only"}}' ;;
create)
  sleep "$(cat "$here/create-wait" 2>/dev/null || echo 0.2)"
  echo "$*" >> "$here/created-args"
  n="sb-$$"; mkdir "$root/$n"; echo running > "$root/$n/state"
  echo "{\"id\":\"$n\",\"state\":\"starting\"}" ;;
status) shift; [ -d "$root/$1" ] || gone; echo "{\"id\":\"$1\",\"state\":\"$(cat "$root/$1/state")\"}" ;;
endpoint) shift; id="$1"; [ -d "$root/$id" ] || gone
  echo "{\"url\":\"http://127.0.0.1:$(cat "$here/port")/?_token=tok-$id\",\"port\":41932,\"public\":false}" ;;
exec) shift; id="$1"; [ -d "$root/$id" ] || exit 1; cat > "$root/$id/secret" ;;
resume) shift; id="$1"; sleep "$(cat "$here/resume-wait" 2>/dev/null || echo 0.2)"; echo "$id" >> "$here/resumes"
  [ -d "$root/$id" ] || gone; echo running > "$root/$id/state"; echo "{\"id\":\"$id\",\"state\":\"running\"}" ;;
stop) shift; id="$1"; [ -d "$root/$id" ] || gone; echo stopped > "$root/$id/state"; echo "$id" >> "$here/stops"; echo "{\"id\":\"$id\",\"state\":\"stopped\"}" ;;
kill) shift; id="$1"; rm -rf "$root/$id"; echo "$id" >> "$here/destroyed"; echo "{\"id\":\"$id\",\"state\":\"destroyed\"}" ;;
destroy) shift; rm -rf "$root/$1"; echo "$1" >> "$here/destroyed"; echo "{\"id\":\"$1\",\"state\":\"destroyed\"}" ;;
list)
  out=""; for d in "$root"/*; do [ -d "$d" ] || continue; [ "$(cat "$d/state")" = running ] || continue
    k=""; case "$(basename "$d")" in job-*) k=",\"kind\":\"job\"" ;; esac
    out="$out{\"id\":\"$(basename "$d")\",\"vcpu\":2,\"mem_gb\":4$k},"; done
  echo "{\"sandboxes\":[${out%,}],\"next\":null}" ;;
warm) echo '{"bases":[{"name":"node-24","state":"ready","gb":3.5,"saved_at":1700000000000}],"next":null}' ;;
count) n=0; for d in "$root"/*; do [ -d "$d" ] && [ "$(cat "$d/state")" = running ] && n=$((n+1)); done; echo "{\"active\":$n}" ;;
*) echo '{"error":{"code":"unsupported","message":"no"}}'; exit 3 ;;
esac
"#;

fn plugin(dir: &Path) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let path = dir.join("pill-sandbox-mock");
    std::fs::write(&path, PLUGIN).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn lines(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path).unwrap_or_default().lines().map(str::to_owned).collect()
}

/// One connection the hub made to the stand-in sandbox server.
struct Conn {
    socket: WebSocketStream<TcpStream>,
    sandbox: String,
    have: Vec<Ack>,
}

/// The stand-in sandbox server: takes `/ws` only with the secret put in
/// the sandbox the endpoint's key names, says hello as a node does, and
/// hands each welcomed connection to the test.
async fn sandboxd(here: &Path) -> mpsc::UnboundedReceiver<Conn> {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    std::fs::write(here.join("port"), listener.local_addr().unwrap().port().to_string()).unwrap();
    let (tx, conns) = mpsc::unbounded_channel();
    let here = here.to_path_buf();
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { return };
            let (here, tx) = (here.clone(), tx.clone());
            tokio::spawn(async move {
                let which = Arc::new(Mutex::new(None::<String>));
                let noted = which.clone();
                #[allow(clippy::result_large_err)]
                let check = move |req: &tokio_tungstenite::tungstenite::handshake::server::Request, resp| {
                    use tokio_tungstenite::tungstenite::http;
                    let sandbox = req.uri().query().and_then(|q| q.strip_prefix("_token=tok-")).unwrap_or_default().to_owned();
                    let kept = std::fs::read_to_string(here.join("boxes").join(&sandbox).join("secret")).unwrap_or_default();
                    let given = req.headers().get("x-pill-sandbox-secret").and_then(|v| v.to_str().ok()).unwrap_or_default();
                    if req.uri().path() == "/ws" && !kept.trim().is_empty() && given == kept.trim() {
                        *noted.lock().unwrap() = Some(sandbox);
                        Ok(resp)
                    } else {
                        Err(http::Response::builder().status(401).body(Some(format!("refused {sandbox}"))).unwrap())
                    }
                };
                let Ok(mut socket) = tokio_tungstenite::accept_hdr_async(stream, check).await else { return };
                let sandbox = which.lock().unwrap().clone().unwrap_or_default();
                let hello = NodeFrame::Hello(Hello {
                    microvm: None,
                    computer_use: None,
                    capacity: None,
                    sandbox: None,
                    jobs: Vec::new(),
                    binary_version: None,
                    protocol_version: None,
                    capabilities: Vec::new(),
                    arch: None,
                    update: None,
                    tool_catalogs: Vec::new(),
                    wire: WIRE_VERSION,
                    min_version: None,
                    max_version: None,
                    features: vec!["gateway_tunnel".into()],
                    node: IdGen::new().id(1),
                    key: "a-sandbox-servers-own-key".into(),
                    engine: "stand-in".into(),
                    version: pill_hub::config::VERSION.into(),
                    carries: Carries::default(),
                    live: None,
                    sends_bodies: true,
                    join: None,
                    machine: None,
                    os: None,
                });
                socket.send(Message::Text(serde_json::to_string(&hello).unwrap())).await.unwrap();
                loop {
                    match tokio::time::timeout(WITHIN, socket.next()).await {
                        Ok(Some(Ok(Message::Text(text)))) => {
                            if let Ok(HubFrame::Welcome(welcome)) = serde_json::from_str::<HubFrame>(&text) {
                                let _ = tx.send(Conn { socket, sandbox, have: welcome.have });
                                return;
                            }
                        }
                        Ok(Some(Ok(_))) => continue,
                        _ => return,
                    }
                }
            });
        }
    });
    conns
}

async fn next_conn(conns: &mut mpsc::UnboundedReceiver<Conn>) -> Conn {
    tokio::time::timeout(WITHIN, conns.recv()).await.expect("the hub dialled the sandbox").expect("the server runs")
}

impl Conn {
    async fn send(&mut self, frame: &NodeFrame) {
        self.socket.send(Message::Text(serde_json::to_string(frame).unwrap())).await.expect("sent");
    }

    async fn next(&mut self) -> Result<HubFrame, String> {
        loop {
            match tokio::time::timeout(WITHIN, self.socket.next()).await.map_err(|_| "no frame in time".to_owned())? {
                Some(Ok(Message::Text(text))) => return serde_json::from_str(&text).map_err(|e| e.to_string()),
                Some(Ok(Message::Close(_))) | None => return Err("closed".into()),
                Some(Ok(_)) => continue,
                Some(Err(err)) => return Err(format!("closed: {err}")),
            }
        }
    }

    /// Reads until the hub sends a turn, answering what asks to be.
    async fn turn(&mut self) -> StartTurn {
        loop {
            let frame = self.next().await.unwrap_or_else(|why| panic!("waiting for a turn: {why}"));
            let id = match &frame {
                HubFrame::StartTurn(turn) => return turn.clone(),
                HubFrame::CreateThread(create) => Some(create.id.clone()),
                HubFrame::Settings(settings) => Some(settings.id.clone()),
                HubFrame::Tools(tools) => Some(tools.id.clone()),
                _ => None,
            };
            if let Some(id) = id {
                self.send(&NodeFrame::Applied(Applied { id, ok: true, error: None, stopped: false, rotated: false })).await;
            }
        }
    }

    /// Runs the turn the hub sends: started, a line, ended. The last
    /// piece's number.
    async fn run_turn(&mut self, thread: &ThreadId, words: &str) -> u64 {
        let turn = self.turn().await;
        assert_eq!(&turn.thread, thread);
        self.send(&NodeFrame::Applied(Applied { id: turn.id.clone(), ok: true, error: None, stopped: false, rotated: false })).await;
        let seq = self.have.iter().find(|a| &a.thread == thread).map(|a| a.seq).unwrap_or(0);
        self.send(&NodeFrame::Entry(mark_piece(thread, seq + 1, started()))).await;
        self.send(&NodeFrame::Entry(text_piece(thread, seq + 2, 1, false, words))).await;
        self.send(&NodeFrame::Entry(mark_piece(thread, seq + 3, ended(TurnOutcome::Completed)))).await;
        self.have = vec![Ack { thread: thread.clone(), seq: seq + 3 }];
        seq + 3
    }

    async fn closed(&mut self) {
        loop {
            match self.next().await {
                Err(why) if why.starts_with("closed") => return,
                Err(why) => panic!("the link was not closed: {why}"),
                Ok(_) => continue,
            }
        }
    }
}

struct Setup {
    _scratch: Scratch,
    here: PathBuf,
    hub: Hub,
    clock: Arc<ManualClock>,
    member: Client,
    conns: mpsc::UnboundedReceiver<Conn>,
    provider: SandboxProvider,
}

async fn setup(name: &str) -> Setup {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let here = scratch.dir.join("plugin");
    let program = plugin(&here);
    let conns = sandboxd(&here).await;
    let clock = Arc::new(ManualClock::at(now_ms()));
    let mut config = Config::at(&data);
    config.tick_ms = 50;
    config.sandbox_loopback_endpoints = true;
    config.sandbox_idle_ms = 60_000;
    config.sandbox_check_ms = 3_600_000;
    // A stand-in that never answers a sleep's barrier holds its sleep up
    // this long, not the hub's own wait.
    config.sandbox_revoke_ms = 1_000;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.harness("a-harness");
    member.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": program.display().to_string(), "name": "Mock Cloud" }));
    let provider = hub.record.read(|s| s.find::<Workspace>(WORKSPACE_KEY)).await.unwrap().unwrap().sandbox_providers.into_iter().find(|p| p.name == "Mock Cloud").unwrap();
    Setup { _scratch: scratch, here, hub, clock, member, conns, provider }
}

impl Setup {
    /// The member's list of the provider's active sandboxes.
    fn listed(&mut self) -> Vec<Value> {
        let page = self.member.get("read", json!({ "name": "sandboxes.list", "args": { "provider": self.provider.id, "list": "live", "per_page": 50 } }));
        page["items"].as_array().cloned().unwrap_or_default()
    }

    fn item(&mut self, id: &str) -> Option<Value> {
        self.listed().into_iter().find(|i| i["id"] == id)
    }

    /// What the thread's row says of its sandbox being made ready.
    fn status_of(&mut self, thread: &ThreadId) -> Value {
        self.member.thread(thread.as_str()).0["sandbox_status"].clone()
    }

    /// No thread's sandbox is ever a node: no row, no machine, no update.
    async fn no_ghost_nodes(&mut self, at: &str, sandboxes: &[&str]) {
        let nodes = self.hub.record.read(|s| s.all::<pill_proto::Node>()).await.unwrap();
        assert!(nodes.is_empty(), "{at}: no Node row: {nodes:?}");
        assert!(self.hub.nodes.outbox().nodes().is_empty() && self.hub.nodes.list().is_empty(), "{at}: no node connected");
        let fleet = self.member.get("read", json!({ "name": "fleet.status", "args": {} }));
        assert_eq!(fleet["nodes"].as_array().map(Vec::len).unwrap_or(0), 0, "{at}: fleet.status: {fleet}");
        let places = self.member.get("read", json!({ "name": "places.list", "args": {} })).to_string();
        let fleet = fleet.to_string();
        for id in sandboxes {
            assert!(!fleet.contains(id), "{at}: {id} in fleet.status");
            assert!(!places.contains(id), "{at}: {id} in places.list");
        }
    }
}

async fn wait_for(what: &str, mut look: impl FnMut() -> bool) {
    let until = tokio::time::Instant::now() + WITHIN;
    while !look() {
        assert!(tokio::time::Instant::now() < until, "waited for {what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// A thread's sandbox through its whole life, as Settings shows it and as
/// its thread says it: made (Starting), run, stopped to sleep, woken from
/// Settings, asleep again and woken by a turn (Waking), destroyed; a job's
/// sandbox beside it; no node anywhere.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn settings_lists_wakes_and_destroys_thread_sandboxes_and_none_is_ever_a_node() {
    // A thread's tool since TP-3: a thread may ask to wake a sandbox, and
    // the member says yes before the hub does it.
    assert!(pill_proto::offered_to_threads("sandbox.wake", pill_proto::Caller::Member));
    assert!(!pill_proto::human_only("sandbox.wake"));

    let mut s = setup("sandbox-ui-audit").await;
    let project = s.member.created("project.create", json!({ "name": "Site" }));
    let thread = s.member.created("thread.create", json!({ "title": "Build the site", "harness": "a-harness", "project": project }));
    s.member.done("thread.set_target", json!({ "thread": thread, "target": format!("sandbox:{}", s.provider.id) }));
    let thread = ThreadId::parse(&thread).unwrap();
    s.no_ghost_nodes("before", &[]).await;

    // Made on demand: while it is, the thread says it is starting.
    std::fs::write(s.here.join("create-wait"), "2").unwrap();
    s.member.done("thread.send", json!({ "thread": thread, "text": "Build it" }));
    let deadline = tokio::time::Instant::now() + WITHIN;
    while s.status_of(&thread) != "starting" {
        assert!(tokio::time::Instant::now() < deadline, "the thread said its sandbox is starting");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let mut conn = next_conn(&mut s.conns).await;
    let sandbox = conn.sandbox.clone();
    let last = conn.run_turn(&thread, "Built.").await;
    s.member.at_rest(thread.as_str(), last - 1, WITHIN);
    assert!(s.status_of(&thread).is_null(), "said no more once the turn reached it");
    s.no_ghost_nodes("running", &[&sandbox]).await;

    // A job's sandbox beside it, the provider's alone.
    let job = s.here.join("boxes").join("job-1");
    std::fs::create_dir_all(&job).unwrap();
    std::fs::write(job.join("state"), "running").unwrap();

    // Listed once, a thread's, running, with its thread, project and size;
    // the job's a job's.
    let listed = s.listed();
    assert_eq!(listed.iter().filter(|i| i["id"] == sandbox.as_str()).count(), 1, "{listed:?}");
    let item = s.item(&sandbox).unwrap();
    assert_eq!((item["kind"].as_str(), item["state"].as_str(), item["can_wake"].as_bool()), (Some("thread"), Some("running"), Some(false)), "{item}");
    assert_eq!(item["thread"], thread.as_str());
    assert_eq!(item["project"], project.as_str());
    assert_eq!((item["vcpu"].as_u64(), item["mem_gb"].as_u64()), (Some(2), Some(4)), "the provider's size, merged: {item}");
    assert!(item["last_active_at"].as_i64().is_some_and(|at| at > 0), "{item}");
    let job_item = s.item("job-1").unwrap();
    assert_eq!((job_item["kind"].as_str(), job_item["state"].as_str()), (Some("job"), Some("running")), "{job_item}");
    assert!(job_item["thread"].is_null() && job_item["project"].is_null());
    // Searched and filtered by project as any list is.
    let page = s.member.get("read", json!({ "name": "sandboxes.list", "args": { "provider": s.provider.id, "list": "live", "project": project } }));
    assert_eq!(page["total"], 1, "{page}");
    assert!(page["projects"].as_array().unwrap().contains(&json!(project)));
    // Warm bases are the provider's alone, as before.
    let warm = s.member.get("read", json!({ "name": "sandboxes.list", "args": { "provider": s.provider.id, "list": "warm" } }));
    assert_eq!(warm["items"][0]["name"], "node-24", "{warm}");

    // Stopped from Settings: it sleeps, and is still listed, though the
    // provider lists only what runs; it can be woken.
    s.member.done("sandbox.stop", json!({ "provider": s.provider.id, "sandbox": sandbox, "kill": false }));
    conn.closed().await;
    assert_eq!(s.hub.sandbox_links.binding(&thread).unwrap().state, BindingState::Sleeping);
    let item = s.item(&sandbox).expect("a sleeping thread's sandbox is listed");
    assert_eq!((item["state"].as_str(), item["can_wake"].as_bool(), item["kind"].as_str()), (Some("sleeping"), Some(true), Some("thread")), "{item}");
    assert!(item["vcpu"].is_null(), "not in the provider's list now: {item}");
    s.no_ghost_nodes("asleep", &[&sandbox]).await;

    // Woken from Settings: reached again, running, and the same one.
    s.member.done("sandbox.wake", json!({ "provider": s.provider.id, "sandbox": sandbox }));
    let conn = next_conn(&mut s.conns).await;
    assert_eq!(conn.sandbox, sandbox);
    assert_eq!(lines(&s.here.join("resumes")), vec![sandbox.clone()]);
    assert_eq!(s.hub.sandbox_links.binding(&thread).unwrap().state, BindingState::Running);
    assert_eq!(s.item(&sandbox).unwrap()["state"], "running");
    // Woken again while it runs: nothing more done.
    s.member.done("sandbox.wake", json!({ "provider": s.provider.id, "sandbox": sandbox }));
    assert_eq!(lines(&s.here.join("resumes")).len(), 1);
    // A sandbox of no provider's, or an empty name: refused.
    assert!(s.member.cmd("sandbox.wake", json!({ "provider": s.provider.id, "sandbox": " " })).is_err());
    s.no_ghost_nodes("woken", &[&sandbox]).await;
    drop(conn);

    // Idle, put to sleep; the next turn wakes it, and the thread says so.
    wait_for("the dropped link to be seen", || s.hub.sandbox_links.live(&thread).is_none()).await;
    // The dropped link is dialled again only while a turn is open: none is.
    s.clock.advance(120_000);
    assert_eq!(s.hub.sandbox_links.reap_now().await, 1);
    assert_eq!(s.item(&sandbox).unwrap()["state"], "sleeping");
    std::fs::write(s.here.join("resume-wait"), "2").unwrap();
    s.member.done("thread.send", json!({ "thread": thread, "text": "One more page" }));
    let deadline = tokio::time::Instant::now() + WITHIN;
    while s.status_of(&thread) != "waking" {
        assert!(tokio::time::Instant::now() < deadline, "the thread said its sandbox is waking");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let mut conn = next_conn(&mut s.conns).await;
    assert_eq!(conn.sandbox, sandbox, "the same sandbox, woken");
    let last = conn.run_turn(&thread, "Added.").await;
    s.member.at_rest(thread.as_str(), last - 1, WITHIN);
    assert!(s.status_of(&thread).is_null());
    s.no_ghost_nodes("woken by a turn", &[&sandbox]).await;

    // Destroyed from Settings: gone from the list, its binding with it.
    s.member.done("sandbox.stop", json!({ "provider": s.provider.id, "sandbox": sandbox, "kill": true }));
    conn.closed().await;
    assert!(s.hub.sandbox_links.binding(&thread).is_none());
    assert!(lines(&s.here.join("destroyed")).contains(&sandbox));
    assert!(s.item(&sandbox).is_none(), "destroyed, no longer listed");
    assert_eq!(s.item("job-1").unwrap()["kind"], "job");
    s.no_ghost_nodes("destroyed", &[&sandbox]).await;
}

/// A provider that runs threads and lists nothing of its own still shows
/// the member its threads' sandboxes (none at first); a thread's list is
/// refused as before; a provider that cannot wake one refuses a wake.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn thread_sandboxes_list_for_a_provider_with_no_list_and_a_wake_needs_resume() {
    let scratch = Scratch::new("sandbox-ui-nolist");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let here = scratch.dir.join("plugin");
    std::fs::create_dir_all(&here).unwrap();
    let write = |name: &str, body: &str| {
        let path = here.join(name);
        std::fs::write(&path, body).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    };
    let threads = write("pill-sandbox-threads", "#!/bin/sh\ncase \"$1\" in describe) echo '{\"api\":1,\"name\":\"Threads Only\",\"fields\":{\"stop_action\":true},\"capabilities\":{\"endpoint\":true,\"resume\":false}}' ;; *) echo '{\"error\":{\"code\":\"unsupported\"}}'; exit 3 ;; esac\n");
    let jobs = write("pill-sandbox-jobs", "#!/bin/sh\ncase \"$1\" in describe) echo '{\"api\":1,\"name\":\"Jobs Only\",\"fields\":{}}' ;; *) echo '{\"error\":{\"code\":\"unsupported\"}}'; exit 3 ;; esac\n");
    let clock = Arc::new(ManualClock::at(now_ms()));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    member.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": threads.display().to_string(), "name": "Threads Only" }));
    member.done("sandbox_provider.add", json!({ "kind": "custom", "plugin": jobs.display().to_string(), "name": "Jobs Only" }));
    let all = hub.record.read(|s| s.find::<Workspace>(WORKSPACE_KEY)).await.unwrap().unwrap().sandbox_providers;
    let (t, j) = (all.iter().find(|p| p.name == "Threads Only").unwrap(), all.iter().find(|p| p.name == "Jobs Only").unwrap());

    let page = member.get("read", json!({ "name": "sandboxes.list", "args": { "provider": t.id, "list": "live" } }));
    assert_eq!((page["total"].as_u64(), page["items"].as_array().map(Vec::len)), (Some(0), Some(0)), "{page}");
    let refused = member.try_get("read", json!({ "name": "sandboxes.list", "args": { "provider": j.id, "list": "live" } })).unwrap_err();
    assert!(refused.to_string().contains("not a list"), "a provider for jobs alone that lists nothing, refused as before: {refused}");
    let wake = member.cmd("sandbox.wake", json!({ "provider": t.id, "sandbox": "sb-1" })).unwrap_err();
    assert!(wake.to_string().contains("cannot wake"), "{wake}");
    assert!(hub.record.read(|s| s.all::<pill_proto::Node>()).await.unwrap().is_empty());
}

/// A sandbox made open for the owner, woken and live, is never handed to a
/// conversation with someone who is not: that one needs it isolated and
/// closed, so it is let go and a closed one is made.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_live_open_sandbox_is_never_handed_to_a_contacts_turn() {
    let mut s = setup("sandbox-ui-contact-live").await;
    let thread = s.member.created("thread.create", json!({ "title": "Open first", "harness": "a-harness" }));
    let thread = ThreadId::parse(&thread).unwrap();
    let links = s.hub.sandbox_links.clone();
    let owner = EnsureOpts::default();
    let contact = EnsureOpts { contact: true, project: None };

    let (l, t, p, o) = (links.clone(), thread.clone(), s.provider.clone(), owner.clone());
    let made = tokio::spawn(async move { l.ensure_ready(&t, std::slice::from_ref(&p), o).await });
    let mut conn = next_conn(&mut s.conns).await;
    made.await.unwrap().unwrap();
    let open_box = conn.sandbox.clone();
    let b = links.binding(&thread).unwrap();
    assert_eq!((b.inbound.as_str(), b.closed), ("default", false), "made open for the owner");
    let providers = std::slice::from_ref(&s.provider);
    assert!(links.use_live(&thread, providers, &owner).is_some(), "the owner's turn takes it");
    assert!(links.use_live(&thread, providers, &contact).is_none(), "a contact's turn never takes an open one");

    // Made ready for a contact: the open one is let go, a closed one made.
    let (l, t, p) = (links.clone(), thread.clone(), s.provider.clone());
    let closed = tokio::spawn(async move { l.ensure_ready(&t, std::slice::from_ref(&p), contact).await });
    conn.closed().await;
    let conn = next_conn(&mut s.conns).await;
    closed.await.unwrap().unwrap();
    assert_ne!(conn.sandbox, open_box);
    assert!(lines(&s.here.join("destroyed")).contains(&open_box), "the open one is destroyed");
    let b = links.binding(&thread).unwrap();
    assert_eq!((b.inbound.as_str(), b.isolated), ("private-only", true), "isolated and closed");
    assert!(lines(&s.here.join("created-args")).last().unwrap().contains("--inbound private-only"));
    assert!(links.use_live(&thread, providers, &EnsureOpts { contact: true, project: None }).is_some());
    assert!(s.hub.record.read(|s| s.all::<pill_proto::Node>()).await.unwrap().is_empty());
}

/// `sandboxes.list` takes its own keys alone: a guessed filter (`thread`,
/// `query`, `id`) is refused with the key and the ones it takes named,
/// never dropped for the whole unfiltered list; `q` still filters. (Read
/// on the warm list: the live one is cached once the provider is counted.)
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sandboxes_list_refuses_an_unknown_key_and_q_still_filters() {
    let mut s = setup("sandbox-ui-unknown-key").await;
    for list in ["live", "warm"] {
        for (key, value) in [("thread", "thr_01JD0000000000000000000000"), ("query", "node-24"), ("id", "node-24")] {
            let mut args = json!({ "provider": s.provider.id, "list": list });
            args[key] = json!(value);
            let refused = s.member.try_get("read", json!({ "name": "sandboxes.list", "args": args })).expect_err(key).to_string();
            assert!(refused.contains(&format!("unknown field `{key}`")), "{list} {key}: {refused}");
            for valid in ["provider", "list", "q", "project", "page", "per_page"] {
                assert!(refused.contains(&format!("`{valid}`")), "{list} {key}: names `{valid}`: {refused}");
            }
        }
    }

    let warm = |s: &mut Setup, q: Option<&str>| {
        let mut args = json!({ "provider": s.provider.id, "list": "warm" });
        if let Some(q) = q {
            args["q"] = json!(q);
        }
        let page = s.member.get("read", json!({ "name": "sandboxes.list", "args": args }));
        page["items"].as_array().unwrap().iter().filter_map(|i| i["name"].as_str().map(str::to_owned)).collect::<Vec<_>>()
    };
    assert_eq!(warm(&mut s, None), vec!["node-24"], "unfiltered");
    assert_eq!(warm(&mut s, Some("node-24")), vec!["node-24"], "q matches");
    assert!(warm(&mut s, Some("nothing-matches")).is_empty(), "q filters out");
}
