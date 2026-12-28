//! An update's probation carried through the gateway's replacement, with a
//! stand-in for the hub that says on `/healthz` where replacing its gateway
//! is (`gateway_upgrade`), as `pill-hub` does: `waiting` while
//! `pending.json` is in the hub's stage, then, once the watchdog moves it to
//! the gateway's (or it is gone), `draining`, `starting`, and `ready` (or
//! `degraded`, or `starting` for good).
//!
//! Shown: a gateway that drains long after the hub's own probation is over
//! is waited for, and the update is through once the new one is ready; a new
//! gateway in trouble, or one that never says hello, has the update rolled
//! back, binaries (`pill-hub` and `pill-gateway`) and databases, and is
//! stopped; a hub that fails its own probation never lets the gateway be
//! touched; a hub that says nothing of its gateway, or `none`, is through at
//! once, as before; a reload in the gateway's stage starts the probation
//! again from the hub's, and is no failure, whether the watchdog was sent
//! the SIGHUP or the hub itself was (`/healthz` 503 `draining` first). A
//! hub that exits in the gateway's stage is rolled back, its gateway
//! stopped; a reload or a restart of the watchdog once the new gateway is
//! started, in either stage, keeps checking it rather than pass it unseen. A
//! hub whose `/healthz` fails for a moment, in the gateway's stage or at the
//! end of its own, is not rolled back; one whose goes on failing is, and one
//! that exits while it fails is at once. One that ends or drains while
//! `/healthz` is being asked is judged by that, never by the answer.

// A stand-in hub handed the clients' socket and status pipe as descriptors
// (`PILL_HUB_CLIENTS_FD`, `PILL_HUB_STATUS_FD`) and run as a script: Unix's.
#![cfg(unix)]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const HUB: &str = r#"#!/usr/bin/env python3
import json, os, select, signal, socket, sys, time
VERSION = "@VERSION@"
MODE = "@MODE@"
GW = "@GW@"
DRAIN_S = float("@DRAIN_S@")
if len(sys.argv) > 1 and sys.argv[1] == "self-check":
    # What kept `pending.json` from being written is gone by the time the
    # watchdog reads the version of the hub a reload starts.
    blocked = os.path.join(os.path.dirname(os.environ["INSTALL"]), "data", "upgrade", "pending.json.tmp")
    if os.path.isdir(blocked):
        os.rmdir(blocked)
    print(json.dumps({"ok": True, "version": VERSION})); sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "gateway":
    open(os.path.join(os.environ["PILL_HUB_DATA"], "gateway-stopped"), "a").write(VERSION + "\n"); sys.exit(0)
data = os.environ["PILL_HUB_DATA"]
open(os.path.join(data, "hub.pid"), "w").write(str(os.getpid()))
pipe = os.fdopen(int(os.environ["PILL_HUB_STATUS_FD"]), "w", buffering=1)
def say(**k):
    pipe.write(json.dumps(k) + "\n"); pipe.flush()
reload = [False]
def on_hup(*_):
    reload[0] = True
signal.signal(signal.SIGHUP, on_hup)
# A stop, passed on by the watchdog: only the mode that is asked to stop
# while `/healthz` is being asked drains for it, the others end at once.
stop = [False]
def on_term(*_):
    stop[0] = True
if MODE == "hub_stops":
    signal.signal(signal.SIGTERM, on_term)
listener = socket.socket(fileno=int(os.environ["PILL_HUB_CLIENTS_FD"]))
say(phase="booting", part="record")
if VERSION != "0.1.0":
    open(os.path.join(data, "record.db"), "w").write("migrated by " + VERSION)
say(phase="binding")
say(phase="healthy")
started = time.time()
# The gateway's replacement, as the keeper would go through it.
go = [None]
seen = [None]
# The gateway's stage was entered before a reload or a restart: the keeper
# finds the update's gateway running (or starts one fresh) and watches it
# from `starting` (for longer than the hub's own probation), holding
# nothing.
entered = [None]
try:
    kept = json.load(open(os.path.join(data, "upgrade", "pending.json"))).get("gateway_entered")
    open(os.path.join(data, "entered-seen"), "a").write(str(kept) + "\n")
    if kept is True:
        entered[0] = time.time()
except Exception:
    pass
FINAL = {"slow": "ready", "broken": "degraded", "wedged": "starting"}
# A reload's drain, from a SIGHUP sent to this hub straight: `/healthz`
# says so at once, the pipe a little later, and it exits 75.
drain_at = [None]
def stage():
    try:
        p = json.load(open(os.path.join(data, "upgrade", "pending.json")))
    except FileNotFoundError:
        return None
    except Exception:
        return "hub"
    return "gateway" if p.get("stage") == "gateway" else "hub"
def gateway():
    if GW == "absent":
        return None
    if GW == "none":
        return "none"
    # The old gateway was gone before this hub looked: the new one is started
    # in the hub's own stage, and never says hello.
    if GW == "early":
        return "starting"
    # The same, and the hub that starts after a reload finds that gateway on the
    # program on disk: it watches it only where `gateway_entered` says so, and
    # else takes it as it is, with nothing to replace.
    if GW == "early_found":
        return "none" if again and entered[0] is None else "starting"
    # The same, and it says hello while the hub's own stage still fails.
    if GW == "early_ready":
        return "starting" if failed < 2 else "ready"
    now = stage()
    if now != seen[0]:
        seen[0] = now
        open(os.path.join(data, "stages-seen"), "a").write(str(now) + "\n")
    if entered[0] is not None:
        return "starting" if time.time() - entered[0] < 1.5 else FINAL[GW]
    if go[0] is None:
        if now == "hub":
            return "waiting"
        go[0] = time.time()
        open(os.path.join(data, "gateway-recycled"), "a").write(VERSION + "\n")
    t = time.time() - go[0]
    if t < DRAIN_S:
        return "draining"
    if t < DRAIN_S + 0.5:
        return "starting"
    return FINAL[GW]
last = 0
said_draining = False
# How often `/healthz` failed at the end of the hub's own probation, the
# only time it is asked before the gateway's stage.
failed = 0
# How often `/healthz` said the new gateway is starting.
starts = 0
# A hub of this data folder failed at the end of its own probation before
# this one: the modes that end in a reload fail the first only.
again = os.path.exists(os.path.join(data, "said-503"))
# The first hub of this data folder on `reloads_early`: it reloads long before
# its own probation is over, never asked `/healthz`.
early = MODE == "reloads_early" and not os.path.exists(os.path.join(data, "reloaded-early"))
# How long `/healthz` says it drains before the pipe does.
LAG_S = 1.2 if MODE == "hub_hup" else 0.3
# Past the grace (as long as the probation, 0.6 s) by the time it returns.
def outlast_the_grace():
    time.sleep(1.0)
# Ends at once with `code`, asked but not answered: the connection stays open
# for `hold` seconds more, so the watchdog is still asking when it has ended.
def die_asked(code, hold):
    if os.fork() == 0:
        time.sleep(hold); os._exit(0)
    os._exit(code)
while True:
    g = gateway()
    if reload[0] and drain_at[0] is None:
        drain_at[0] = time.time()
    if drain_at[0] is not None:
        if not said_draining and time.time() - drain_at[0] > LAG_S:
            say(phase="draining"); said_draining = True
        if time.time() - drain_at[0] > LAG_S + 0.7:
            sys.exit(75)
    if MODE == "crash" and time.time() - started > 0.3:
        sys.exit(3)
    if early and time.time() - started > 0.2:
        open(os.path.join(data, "reloaded-early"), "w").close(); sys.exit(75)
    if MODE == "hub_exits" and failed:
        sys.exit(3)
    if MODE == "exit_gateway" and g == "starting":
        sys.exit(3)
    if drain_at[0] is None and time.time() - last > 0.3:
        say(phase="healthy", kind="beat"); last = time.time()
    if os.path.exists(os.path.join(data, "ask-swap")):
        os.remove(os.path.join(data, "ask-swap"))
        os.makedirs(os.path.join(data, "upgrade"), exist_ok=True)
        staged = os.path.join(os.environ["INSTALL"], ".staging-0.2.0")
        json.dump({"version": "0.2.0", "from": VERSION, "staged": staged}, open(os.path.join(data, "upgrade", "request.json"), "w"))
        say(phase="updating", to="0.2.0")
        time.sleep(0.2)
        sys.exit(76)
    ready, _, _ = select.select([listener], [], [], 0.05)
    if not ready:
        continue
    try:
        conn, _ = listener.accept()
    except (BlockingIOError, InterruptedError):
        continue
    conn.setblocking(True); conn.settimeout(2)
    try:
        head = conn.recv(4096).decode(errors="replace")
        path = head.split(" ")[1] if " " in head else "/"
        if path.startswith("/healthz") and drain_at[0] is not None:
            body = json.dumps({"ok": False, "phase": "draining", "version": VERSION}); status = "503 Service Unavailable"
        elif path.startswith("/healthz"):
            said = {"ok": True, "phase": "healthy", "version": VERSION}
            g = gateway()
            if g is not None:
                said["gateway_upgrade"] = g
            status = "200 OK"
            # The runner stalled at the end of the hub's own stage, for two
            # answers or for good, or in the gateway's: for a moment, or for
            # good.
            own = MODE in ("hub_stalled", "hub_exits", "hub_dies", "hub_closes", "hub_stops") or MODE == "hub_grazed" and failed < 2 or MODE in ("hub_hup", "hub_restarts", "hub_restarts_unwritten", "hub_drains") and not again
            if own and failed == 1 and MODE == "hub_restarts_unwritten":
                # `pending.json` cannot be written as this run ends.
                os.mkdir(os.path.join(data, "upgrade", "pending.json.tmp"))
            if own and failed == 1 and MODE in ("hub_dies", "hub_restarts", "hub_restarts_unwritten"):
                die_asked(3 if MODE == "hub_dies" else 75, 1.0)
            if own and failed == 1 and MODE == "hub_closes":
                # Its connection ends a moment before it does.
                outlast_the_grace()
                conn.close(); time.sleep(0.01); os._exit(3)
            if own and failed == 1 and MODE == "hub_drains":
                # The pipe alone says it drains: this is never answered.
                say(phase="draining"); outlast_the_grace()
                conn.close(); time.sleep(0.7); os._exit(75)
            if own and failed == 1 and MODE == "hub_stops":
                # Told to stop while it is asked, which is never answered; the
                # pipe says healthy still. It takes a while to stop.
                open(os.path.join(data, "asked"), "w").close()
                until = time.time() + 20
                while not stop[0] and time.time() < until:
                    time.sleep(0.01)
                outlast_the_grace()
                conn.close(); time.sleep(0.7)
                open(os.path.join(data, "stopped-whole"), "w").close(); os._exit(0)
            if MODE == "gateway_dies" and g == "starting":
                starts += 1
                if starts == 2:
                    die_asked(3, 2.0)
            if own or go[0] is not None and (MODE == "stalled" or MODE == "grazed" and time.time() - go[0] < 1.0):
                failed += 1
                said.update(ok=False, runner="stalled", runner_lag_ms=60186); status = "503 Service Unavailable"
                open(os.path.join(data, "said-503"), "a").write("x")
                if MODE == "hub_hup":
                    os.kill(os.getpid(), signal.SIGHUP)
            body = json.dumps(said)
        else:
            body = "hub " + VERSION; status = "200 OK"
        conn.sendall(("HTTP/1.1 %s\r\ncontent-length: %d\r\nconnection: close\r\n\r\n%s" % (status, len(body), body)).encode())
    except Exception:
        pass
    conn.close()
"#;

fn write_hub(path: &Path, version: &str, mode: &str, gw: &str, drain_s: f64) {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).unwrap();
    }
    let text = HUB.replace("@VERSION@", version).replace("@MODE@", mode).replace("@GW@", gw).replace("@DRAIN_S@", &drain_s.to_string());
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

struct Lane {
    dir: PathBuf,
    install: PathBuf,
    data: PathBuf,
    address: String,
    child: Option<Child>,
    env: Vec<(String, String)>,
}

impl Drop for Lane {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(pid) = std::fs::read_to_string(self.data.join("hub.pid")).ok().and_then(|p| p.trim().parse::<i32>().ok()) {
            // SAFETY: the stand-in hub this test started.
            unsafe {
                libc::kill(pid, libc::SIGKILL);
            }
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Lane {
    /// The old hub (`0.1.0`, saying nothing of its gateway) running, its
    /// gateway beside it, and `0.2.0` staged with a new gateway: the new
    /// hub runs `mode` and its gateway's replacement goes as `gw` says.
    fn start(name: &str, mode: &str, gw: &str, drain_s: f64, env: &[(&str, &str)]) -> Lane {
        let dir = std::env::temp_dir().join(format!("pill-watchdog-gwp-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (install, data) = (dir.join("bin"), dir.join("data"));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("record.db"), "v1 record").unwrap();
        write_hub(&install.join("pill-hub"), "0.1.0", "good", "absent", 0.0);
        std::fs::write(install.join("pill-gateway"), "old gateway").unwrap();
        write_hub(&install.join(".staging-0.2.0/pill-hub"), "0.2.0", mode, gw, drain_s);
        std::fs::write(install.join(".staging-0.2.0/pill-gateway"), "new gateway").unwrap();
        let env = env.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
        let mut lane = Lane { dir, install, data, address: String::new(), child: None, env };
        lane.spawn();
        lane.wait_for("the old hub", Duration::from_secs(20), |body| body == "hub 0.1.0");
        lane
    }

    /// Starts the watchdog (again), and reads the address it bound.
    fn spawn(&mut self) {
        let log = std::fs::OpenOptions::new().create(true).append(true).open(self.dir.join("watchdog.log")).unwrap();
        let child = Command::new(env!("CARGO_BIN_EXE_pill-watchdog"))
            .arg("--data")
            .arg(&self.data)
            .args(["--clients", "127.0.0.1:0"])
            .env("PILL_WATCHDOG_INSTALL", &self.install)
            .env("PILL_WATCHDOG_STALL_MS", "5000")
            .env("PILL_WATCHDOG_PROBATION_MS", "600")
            .env("PILL_WATCHDOG_GATEWAY_DRAIN_MS", "10000")
            .env("PILL_WATCHDOG_GATEWAY_START_MS", "1500")
            .env("PILL_WATCHDOG_GATEWAY_SETTLE_MS", "300")
            .env("INSTALL", &self.install)
            .env_remove("PILL_HUB_APP")
            .env_remove("PILL_HUB_PLUGINS")
            .envs(self.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::null())
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .unwrap();
        let pid = child.id() as i64;
        self.child = Some(child);
        self.address.clear();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let info: Option<serde_json::Value> = std::fs::read(self.data.join("watchdog.json")).ok().and_then(|b| serde_json::from_slice(&b).ok());
            if let Some(clients) = info.filter(|w| w["pid"].as_i64() == Some(pid)).and_then(|w| w["clients"].as_str().map(str::to_owned)) {
                self.address = clients;
                return;
            }
            assert!(Instant::now() < deadline, "no watchdog.json in 5s\n{}", self.log());
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Stops the watchdog (SIGTERM, passed to the hub), and waits for it.
    fn stop(&mut self) {
        let mut child = self.child.take().unwrap();
        // SAFETY: a signal to the watchdog this test started.
        unsafe {
            libc::kill(child.id() as i32, libc::SIGTERM);
        }
        let deadline = Instant::now() + Duration::from_secs(20);
        while child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "the watchdog did not stop\n{}", self.log());
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Sends `signal` to the stand-in hub that runs now.
    fn signal_hub(&self, signal: i32) {
        let pid: i32 = self.read("hub.pid").trim().parse().unwrap();
        // SAFETY: a signal to the stand-in hub this test started.
        unsafe {
            libc::kill(pid, signal);
        }
    }

    /// Waits for the gateway's stage, then `after` more.
    fn in_the_gateways_stage(&self, after: Duration) {
        self.until("the gateway's stage", Duration::from_secs(20), || self.pending_stage().as_deref() == Some("gateway"));
        std::thread::sleep(after);
    }

    fn get(&self, path: &str) -> Option<(u16, String)> {
        let mut stream = TcpStream::connect_timeout(&self.address.parse().unwrap(), Duration::from_secs(2)).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
        stream.write_all(format!("GET {path} HTTP/1.1\r\nhost: hub\r\nconnection: close\r\n\r\n").as_bytes()).ok()?;
        let mut all = Vec::new();
        let _ = stream.read_to_end(&mut all);
        let text = String::from_utf8_lossy(&all).into_owned();
        let (head, body) = text.split_once("\r\n\r\n")?;
        Some((head.split_whitespace().nth(1)?.parse().ok()?, body.to_owned()))
    }

    fn wait_for(&self, what: &str, within: Duration, ok: impl Fn(&str) -> bool) {
        let deadline = Instant::now() + within;
        while Instant::now() < deadline {
            if self.get("/").is_some_and(|(_, body)| ok(&body)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("{what}: not seen in {within:?}\n{}", self.log());
    }

    /// Waits for `what` to hold, at most `within`.
    fn until(&self, what: &str, within: Duration, ok: impl Fn() -> bool) {
        let deadline = Instant::now() + within;
        while !ok() {
            assert!(Instant::now() < deadline, "{what}: not in {within:?}\n{}", self.log());
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn log(&self) -> String {
        std::fs::read_to_string(self.dir.join("watchdog.log")).unwrap_or_default()
    }

    fn ask_swap(&self) {
        std::fs::write(self.data.join("ask-swap"), "").unwrap();
    }

    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.data.join(name)).unwrap_or_default()
    }

    /// The stages of `pending.json` the stand-ins saw, in turn (`None`:
    /// gone).
    fn stages_seen(&self) -> Vec<String> {
        self.read("stages-seen").lines().map(str::to_owned).collect()
    }

    fn pending_stage(&self) -> Option<String> {
        let read: serde_json::Value = serde_json::from_slice(&std::fs::read(self.data.join("upgrade/pending.json")).ok()?).ok()?;
        Some(read["stage"].as_str().unwrap_or("none").to_owned())
    }

    /// `last.json`, once it says `result`.
    fn last(&self, within: Duration) -> serde_json::Value {
        let deadline = Instant::now() + within;
        loop {
            if let Some(value) = std::fs::read(self.data.join("upgrade/last.json")).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()) {
                return value;
            }
            assert!(Instant::now() < deadline, "no last.json in {within:?}\n{}", self.log());
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn rolled_back(&self, reason: &str) {
        let last = self.last(Duration::from_secs(30));
        assert_eq!(last["result"], "rolled_back", "{last}\n{}", self.log());
        assert!(last["reason"].as_str().unwrap_or_default().contains(reason), "{last}\n{}", self.log());
        assert_eq!(last["problems"], serde_json::json!([]), "{last}");
        // The restore is said to the hub beside its databases, under the
        // rollback's name, before the old hub starts.
        let restored: serde_json::Value = serde_json::from_slice(&std::fs::read(self.data.join("upgrade/restored.json")).expect("restored.json")).unwrap();
        assert_eq!(restored["rollback_id"], last["rollback_id"], "{restored}");
        assert!(restored["at"].as_i64().unwrap_or(0) > 0 && restored["copy_at"].as_i64().unwrap_or(0) > 0, "{restored}");
        // The old hub runs again, on the old programs, the gateway's too,
        // and the old databases.
        self.wait_for("the old hub again", Duration::from_secs(20), |body| body == "hub 0.1.0");
        assert_eq!(std::fs::read_to_string(self.install.join("pill-gateway")).unwrap(), "old gateway");
        assert!(!self.install.join("pill-gateway.prev").exists() && !self.install.join("pill-hub.prev").exists());
        assert_eq!(self.read("record.db"), "v1 record");
        assert!(!self.data.join("upgrade/pending.json").exists());
        let kept = PathBuf::from(last["kept"].as_str().unwrap_or_else(|| panic!("{last}")));
        assert_eq!(std::fs::read_to_string(kept.join("record.db")).unwrap(), "migrated by 0.2.0");
    }
}

/// (a) The old gateway drains for well past the hub's own probation (2.5 s
/// against 0.6 s): no rollback; the update is through once the new gateway
/// is ready, and only then is `pending.json` gone.
#[test]
fn a_gateway_that_drains_long_after_the_hubs_probation_is_waited_for() {
    let lane = Lane::start("slow", "good", "slow", 2.5, &[]);
    lane.ask_swap();
    lane.until("the gateway's stage", Duration::from_secs(20), || lane.pending_stage().as_deref() == Some("gateway"));
    let moved = Instant::now();
    let last = lane.last(Duration::from_secs(30));
    assert_eq!(last["result"], "done", "{last}\n{}", lane.log());
    assert!(moved.elapsed() >= Duration::from_secs(2), "through before the drain was over: {:?}\n{}", moved.elapsed(), lane.log());
    assert!(!lane.data.join("upgrade/pending.json").exists());
    assert_eq!((last["from"].as_str(), last["to"].as_str()), (Some("0.1.0"), Some("0.2.0")));
    // The new hub held the gateway through its own probation and replaced
    // it only in the gateway's stage; nothing was stopped by the watchdog.
    lane.until("the stand-in to see the probation over", Duration::from_secs(5), || lane.stages_seen().last().map(String::as_str) == Some("None"));
    assert_eq!(lane.stages_seen(), ["hub", "gateway", "None"], "{}", lane.log());
    assert_eq!(lane.read("gateway-recycled"), "0.2.0\n");
    assert_eq!(lane.read("gateway-stopped"), "");
    assert_eq!(std::fs::read_to_string(lane.install.join("pill-gateway")).unwrap(), "new gateway");
    lane.wait_for("the new hub", Duration::from_secs(5), |body| body == "hub 0.2.0");
    let healthy: serde_json::Value = serde_json::from_str(&lane.read("upgrade/healthy.json")).unwrap();
    assert_eq!(healthy["version"], "0.2.0");
}

/// (b) The new gateway is in trouble (it keeps exiting, or never says
/// hello, and the hub says `degraded`): the update is rolled back, both
/// programs and the databases, and the gateway it started is stopped.
#[test]
fn a_new_gateway_in_trouble_rolls_the_update_back() {
    let lane = Lane::start("broken", "good", "broken", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("degraded");
    assert!(lane.stages_seen().contains(&"gateway".to_owned()), "{:?}", lane.stages_seen());
    // Stopped once the old programs were back, by the old hub's own
    // `gateway stop`.
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}

/// (b) One that is started and never said ready (wedged before its hello)
/// fails the start's budget, and the update is rolled back the same way.
#[test]
fn a_new_gateway_that_never_says_hello_rolls_the_update_back() {
    let lane = Lane::start("wedged", "good", "wedged", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("did not say hello");
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}

/// (b') `/healthz` fails for a second while the old gateway drains (a
/// runner just past its stall limit): no rollback, the update is through.
#[test]
fn a_hub_whose_healthz_fails_for_a_moment_in_the_gateways_stage_is_not_rolled_back() {
    let lane = Lane::start("grazed", "grazed", "slow", 2.5, &[]);
    lane.ask_swap();
    let last = lane.last(Duration::from_secs(30));
    assert_eq!(last["result"], "done", "{last}\n{}", lane.log());
    assert!(!lane.read("said-503").is_empty(), "/healthz never failed\n{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "");
}

/// (b'') One whose `/healthz` goes on failing is rolled back, long before
/// the drain's budget is spent, and `last.json` says what it said.
#[test]
fn a_hub_whose_healthz_keeps_failing_in_the_gateways_stage_is_rolled_back() {
    let lane = Lane::start("stalled", "stalled", "slow", 60.0, &[("PILL_WATCHDOG_GATEWAY_DRAIN_MS", "60000")]);
    lane.ask_swap();
    lane.rolled_back("s while the gateway was draining");
    let detail = pill_watchdog::rollback_detail(&lane.last(Duration::ZERO)).unwrap_or_default();
    assert!(detail.starts_with("/healthz said status 503, phase healthy, gateway_upgrade draining, runner stalled, runner_lag_ms 60186 for "), "{detail}");
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}

/// (b''') `/healthz` fails twice at the end of the hub's own probation, then
/// answers: no rollback. The update goes on to the gateway's stage, or is
/// through with no gateway to replace.
#[test]
fn a_hub_whose_healthz_fails_for_a_moment_at_the_end_of_its_probation_is_not_rolled_back() {
    for (gw, stages) in [("slow", &["hub", "gateway", "None"][..]), ("absent", &[])] {
        // The grace is as long as the probation: ample for two answers.
        let lane = Lane::start(&format!("hub-grazed-{gw}"), "hub_grazed", gw, 0.3, &[("PILL_WATCHDOG_PROBATION_MS", "4000")]);
        lane.ask_swap();
        let last = lane.last(Duration::from_secs(30));
        assert_eq!(last["result"], "done", "{gw}: {last}\n{}", lane.log());
        assert_eq!(lane.read("said-503"), "xx", "{gw}\n{}", lane.log());
        lane.until("the stand-in to see the probation over", Duration::from_secs(5), || lane.stages_seen() == stages);
        assert_eq!(lane.read("gateway-stopped"), "", "{gw}");
        lane.wait_for("the new hub", Duration::from_secs(5), |body| body == "hub 0.2.0");
    }
}

/// (b''') One whose `/healthz` goes on failing there is rolled back, asked
/// more than once, its gateway never touched, and `last.json` says what it
/// said in words an older hub can show.
#[test]
fn a_hub_whose_healthz_keeps_failing_at_the_end_of_its_probation_is_rolled_back() {
    let lane = Lane::start("hub-stalled", "hub_stalled", "slow", 0.3, &[("PILL_WATCHDOG_PROBATION_MS", "1500")]);
    lane.ask_swap();
    lane.rolled_back("/healthz said {");
    let detail = pill_watchdog::rollback_detail(&lane.last(Duration::ZERO));
    assert_eq!(detail.as_deref(), Some("/healthz said status 503, phase healthy, gateway_upgrade waiting, runner stalled, runner_lag_ms 60186"));
    assert!(lane.read("said-503").len() > 1, "asked once only\n{}", lane.log());
    assert_eq!(lane.stages_seen(), ["hub"], "{}", lane.log());
    assert_eq!((lane.read("gateway-recycled"), lane.read("gateway-stopped")), (String::new(), String::new()));
}

/// (b''') One that exits while its `/healthz` fails there is rolled back for
/// that, without the rest of the grace.
#[test]
fn a_hub_that_exits_while_its_healthz_fails_is_rolled_back_at_once() {
    let lane = Lane::start("hub-exits", "hub_exits", "slow", 0.3, &[("PILL_WATCHDOG_PROBATION_MS", "4000")]);
    lane.ask_swap();
    lane.rolled_back("it exited (3) before it was healthy");
    assert_eq!(lane.read("said-503"), "x", "{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "");
}

/// (b''') One that ends while `/healthz` is being asked, past the grace by
/// the time that fails, is rolled back for how it ended, not for
/// `/healthz` saying nothing.
#[test]
fn a_hub_that_exits_while_healthz_is_being_asked_is_said_to_have_exited() {
    let lane = Lane::start("hub-dies", "hub_dies", "slow", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("it exited (3) before it was healthy");
    assert_eq!(lane.read("said-503"), "x", "{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "");
}

/// (b''') So is one whose connection closes a moment before its exit can be
/// seen.
#[test]
fn a_hub_whose_connection_closes_just_before_it_exits_is_said_to_have_exited() {
    let lane = Lane::start("hub-closes", "hub_closes", "slow", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("it exited (3) before it was healthy");
    assert_eq!(lane.read("said-503"), "x", "{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "");
}

/// (b''') One whose new gateway is started already (none ran when it looked),
/// and whose `/healthz` keeps failing, is rolled back with that gateway
/// stopped.
#[test]
fn a_gateway_started_in_the_hubs_own_stage_is_stopped_when_that_stage_fails() {
    let lane = Lane::start("hub-stalled-early", "hub_stalled", "early", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("/healthz said {");
    let detail = pill_watchdog::rollback_detail(&lane.last(Duration::ZERO)).unwrap_or_default();
    assert!(detail.contains("gateway_upgrade starting"), "{detail}");
    assert!(!lane.log().contains("replaced on probation"), "the gateway's stage was entered\n{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}

/// (b''') The watchdog told to stop while `/healthz` is being asked there:
/// the hub is left to stop in its own time, not killed for an answer that
/// never came, and its probation is still to be gone through.
#[test]
fn a_stop_while_healthz_is_being_asked_leaves_the_hub_to_stop() {
    let mut lane = Lane::start("hub-stops", "hub_stops", "slow", 0.3, &[]);
    lane.ask_swap();
    lane.until("/healthz asked again", Duration::from_secs(20), || lane.data.join("asked").exists());
    lane.stop();
    assert!(lane.data.join("stopped-whole").exists(), "the hub was killed as it stopped\n{}", lane.log());
    assert!(!lane.log().contains("probation failed"), "{}", lane.log());
    assert_eq!(lane.pending_stage().as_deref(), Some("hub"));
    assert!(!lane.data.join("upgrade/last.json").exists(), "{}", lane.log());
}

/// (b''') One that exits 75 there has reloaded: no rollback, and the hub that
/// starts for it goes through the probation again.
#[test]
fn a_hub_that_restarts_while_healthz_is_being_asked_is_a_reload() {
    reloaded_at_the_end_of_its_probation("hub-restarts", "hub_restarts");
}

/// (b''') So has one sent a SIGHUP straight there: `/healthz` says 503
/// `draining` for longer than the grace before its pipe does.
#[test]
fn a_sighup_to_the_hub_itself_at_the_end_of_its_probation_is_a_reload() {
    reloaded_at_the_end_of_its_probation("hub-hup", "hub_hup");
}

/// (b''') And one whose pipe alone says it drains while `/healthz` is being
/// asked, which then says nothing.
#[test]
fn a_hub_whose_pipe_says_it_drains_while_healthz_is_being_asked_is_a_reload() {
    reloaded_at_the_end_of_its_probation("hub-drains", "hub_drains");
}

fn reloaded_at_the_end_of_its_probation(name: &str, mode: &str) {
    let lane = Lane::start(name, mode, "slow", 0.3, &[]);
    lane.ask_swap();
    let last = lane.last(Duration::from_secs(30));
    assert_eq!(last["result"], "done", "{last}\n{}", lane.log());
    assert_eq!(lane.read("said-503"), "x", "{}", lane.log());
    assert!(!lane.log().contains("probation failed"), "{}", lane.log());
    lane.until("the stand-in to see the probation over", Duration::from_secs(5), || lane.stages_seen().last().map(String::as_str) == Some("None"));
    // The first hub never got to the gateway's stage.
    assert_eq!(lane.stages_seen(), ["hub", "hub", "gateway", "None"], "{}", lane.log());
    assert_eq!(lane.read("record.db"), "migrated by 0.2.0", "the databases were put back");
    assert_eq!((lane.read("gateway-recycled"), lane.read("gateway-stopped")), ("0.2.0\n".to_owned(), String::new()));
}

/// (b''') One whose new gateway is started already, and that reloads there
/// before it is through: the hub that starts for it is told so in
/// `pending.json`, watches that gateway, which never says hello, and the
/// update is rolled back with it stopped, not passed with nothing to replace.
#[test]
fn a_reload_in_the_hubs_own_stage_still_checks_a_gateway_started_there() {
    let lane = Lane::start("hub-restarts-early", "hub_restarts", "early_found", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("did not say hello");
    assert!(lane.log().contains("reloaded on probation"), "{}", lane.log());
    // The first hub was in its own stage to the end, and the next one read
    // what it had said as it started.
    assert_eq!(lane.read("said-503"), "x", "{}", lane.log());
    assert_eq!(lane.read("entered-seen"), "False\nTrue\n", "{}", lane.log());
    assert_eq!(lane.log().matches("replaced on probation now").count(), 1, "{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}

/// (b''') So it is when the watchdog is stopped there: `pending.json` keeps
/// it for the next start, in the hub's stage still.
#[test]
fn a_stop_in_the_hubs_own_stage_keeps_that_a_gateway_was_started_there() {
    let mut lane = Lane::start("hub-stops-early", "hub_stops", "early", 0.3, &[]);
    lane.ask_swap();
    lane.until("/healthz asked again", Duration::from_secs(20), || lane.data.join("asked").exists());
    lane.stop();
    let left: serde_json::Value = serde_json::from_str(&lane.read("upgrade/pending.json")).unwrap();
    assert_eq!((&left["stage"], &left["gateway_entered"]), (&serde_json::json!("hub"), &serde_json::json!(true)), "{left}\n{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "", "{}", lane.log());
}

/// (b''') So it is when `pending.json` could not be written as that run
/// ended: it is written again before the next hub starts, which reads it.
#[test]
fn a_gateway_started_there_is_written_down_again_when_that_failed_at_first() {
    let lane = Lane::start("hub-restarts-unwritten", "hub_restarts_unwritten", "early_found", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("did not say hello");
    assert_eq!(lane.log().matches("pill-watchdog: pending.json: ").count(), 1, "the first write did not fail, or another did\n{}", lane.log());
    assert_eq!(lane.read("entered-seen"), "False\nTrue\n", "{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}

/// (b''') One that comes up while the hub's own stage still fails: the
/// update is through, and that hub's exit later does not bring its
/// `pending.json` back, by which a later start would put the old databases
/// back.
#[test]
fn a_finished_update_is_not_pending_again_when_its_hub_exits() {
    let lane = Lane::start("hub-grazed-early", "hub_grazed", "early_ready", 0.3, &[("PILL_WATCHDOG_PROBATION_MS", "2000")]);
    lane.ask_swap();
    let last = lane.last(Duration::from_secs(30));
    assert_eq!(last["result"], "done", "{last}\n{}", lane.log());
    assert_eq!(lane.read("said-503"), "xx", "{}", lane.log());
    let pending = lane.data.join("upgrade/pending.json");
    assert!(!pending.exists(), "{}", lane.log());
    let first = lane.read("hub.pid");
    lane.signal_hub(libc::SIGKILL);
    lane.until("the hub started again", Duration::from_secs(20), || !["", first.as_str()].contains(&lane.read("hub.pid").as_str()));
    lane.wait_for("the new hub again", Duration::from_secs(20), |body| body == "hub 0.2.0");
    assert!(!pending.exists(), "{}\n{}", lane.read("upgrade/pending.json"), lane.log());
    // Nor did the hub that started find one.
    assert_eq!(lane.read("entered-seen"), "False\n", "{}", lane.log());
    assert_eq!(lane.read("record.db"), "migrated by 0.2.0");
    assert_eq!(lane.read("gateway-stopped"), "");
}

/// (b''') One that reloads before `/healthz` was ever asked: the watchdog
/// knows of no new gateway, and goes by what the next hub says. `starting`
/// (it found one its record says never said hello) is watched, and rolled
/// back with that gateway stopped; `none` passes, and nothing is stopped.
#[test]
fn a_reload_before_healthz_is_asked_leaves_the_gateway_to_what_the_next_hub_says() {
    for (gw, through) in [("early", false), ("none", true)] {
        let lane = Lane::start(&format!("reloads-early-{gw}"), "reloads_early", gw, 0.3, &[("PILL_WATCHDOG_PROBATION_MS", "2000")]);
        lane.ask_swap();
        if through {
            let last = lane.last(Duration::from_secs(30));
            assert_eq!(last["result"], "done", "{last}\n{}", lane.log());
        } else {
            lane.rolled_back("did not say hello");
        }
        assert!(lane.log().contains("reloaded on probation"), "{gw}\n{}", lane.log());
        assert_eq!(lane.read("entered-seen"), "False\nFalse\n", "{gw}\n{}", lane.log());
        assert_eq!(lane.read("gateway-stopped"), if through { "" } else { "0.1.0\n" }, "{gw}");
    }
}

/// (c) A hub that fails its own probation never moves it on: its gateway is
/// never replaced nor stopped, and the update is rolled back as before.
#[test]
fn a_hub_that_fails_its_own_probation_leaves_the_gateway_untouched() {
    let lane = Lane::start("crash", "crash", "slow", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("exited");
    assert!(!lane.stages_seen().contains(&"gateway".to_owned()), "{:?}", lane.stages_seen());
    assert_eq!(lane.read("gateway-recycled"), "", "the gateway was replaced on the hub's probation");
    assert_eq!(lane.read("gateway-stopped"), "");
}

/// (d) A hub that says nothing of its gateway, or that there is nothing to
/// replace, is through at once, as before the gateway's stage.
#[test]
fn a_hub_with_no_gateway_to_replace_is_through_at_once() {
    for gw in ["absent", "none"] {
        let lane = Lane::start(&format!("settled-{gw}"), "good", gw, 0.0, &[]);
        lane.ask_swap();
        let last = lane.last(Duration::from_secs(30));
        assert_eq!(last["result"], "done", "{gw}: {last}\n{}", lane.log());
        assert!(lane.stages_seen().is_empty(), "{gw}: {:?}", lane.stages_seen());
        assert!(!lane.log().contains("replaced on probation"), "{gw}\n{}", lane.log());
        assert!(!lane.data.join("upgrade/pending.json").exists());
    }
}

/// A reload in the gateway's stage is not a failed probation: the hub that
/// starts for it begins with the hub's stage again (holding the gateway),
/// and the update is through once its gateway is ready.
#[test]
fn a_reload_in_the_gateways_stage_starts_the_probation_again() {
    let lane = Lane::start("reload", "good", "slow", 3.0, &[]);
    lane.ask_swap();
    lane.until("the gateway's stage", Duration::from_secs(20), || lane.pending_stage().as_deref() == Some("gateway"));
    std::thread::sleep(Duration::from_millis(300));
    // SAFETY: a signal to the watchdog this test started.
    unsafe {
        libc::kill(lane.child.as_ref().unwrap().id() as i32, libc::SIGHUP);
    }
    lane.until("the hub's stage again", Duration::from_secs(10), || lane.stages_seen().iter().filter(|s| *s == "hub").count() >= 2);
    let last = lane.last(Duration::from_secs(30));
    assert_eq!(last["result"], "done", "{last}\n{}", lane.log());
    lane.until("the stand-in to see the probation over", Duration::from_secs(5), || lane.stages_seen().last().map(String::as_str) == Some("None"));
    assert_eq!(lane.stages_seen(), ["hub", "gateway", "hub", "gateway", "None"], "{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "");
}

/// A reload's SIGHUP sent to the hub straight in the gateway's stage (as
/// `pill-deploy` sends it, or one to the whole group): `/healthz` says 503
/// `draining` a while before the hub exits 75. Not a failed probation: no
/// rollback, and the hub that starts for it is through once its gateway,
/// watched from `starting` again, is ready.
#[test]
fn a_sighup_to_the_hub_itself_in_the_gateways_stage_is_a_reload() {
    let lane = Lane::start("direct-hup", "good", "slow", 3.0, &[]);
    lane.ask_swap();
    lane.in_the_gateways_stage(Duration::from_millis(300));
    lane.signal_hub(libc::SIGHUP);
    let last = lane.last(Duration::from_secs(30));
    assert_eq!(last["result"], "done", "{last}\n{}", lane.log());
    assert!(!lane.log().contains("probation failed"), "{}", lane.log());
    lane.until("the stand-in to see the probation over", Duration::from_secs(5), || lane.stages_seen().last().map(String::as_str) == Some("None"));
    assert_eq!(lane.stages_seen(), ["hub", "gateway", "hub", "gateway", "None"], "{}", lane.log());
    assert_eq!(lane.read("record.db"), "migrated by 0.2.0", "the databases were put back");
    assert_eq!(lane.read("gateway-stopped"), "");
}

/// In the gateway's stage too, a hub that ends while `/healthz` is being
/// asked, past the start's budget by the time that fails, is rolled back for
/// how it ended.
#[test]
fn a_hub_that_exits_while_healthz_is_being_asked_in_the_gateways_stage_is_said_to_have_exited() {
    let lane = Lane::start("gateway-dies", "gateway_dies", "wedged", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("it exited (3) during the gateway's probation");
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}

/// A hub that exits in the gateway's stage, its new gateway started: the
/// update is rolled back, said as exiting in the gateway's probation (not
/// "before it was healthy"), and the gateway it started is stopped.
#[test]
fn a_hub_that_exits_in_the_gateways_stage_is_rolled_back_and_its_gateway_stopped() {
    let lane = Lane::start("exit-gateway", "exit_gateway", "slow", 0.3, &[]);
    lane.ask_swap();
    lane.rolled_back("it exited (3) during the gateway's probation");
    assert!(lane.stages_seen().contains(&"gateway".to_owned()), "{:?}", lane.stages_seen());
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}

/// The watchdog restarted in the gateway's stage, its new gateway started
/// and never ready: the stage is known to have been entered, the gateway is
/// still checked (never passed for `none`), and the update rolled back with
/// it stopped.
#[test]
fn a_watchdog_restarted_in_the_gateways_stage_still_checks_the_gateway() {
    let mut lane = Lane::start("restart", "good", "wedged", 0.3, &[]);
    lane.ask_swap();
    lane.in_the_gateways_stage(Duration::from_millis(600));
    lane.stop();
    let left: serde_json::Value = serde_json::from_str(&lane.read("upgrade/pending.json")).unwrap();
    assert_eq!((&left["stage"], &left["gateway_entered"]), (&serde_json::json!("gateway"), &serde_json::json!(true)), "{left}");
    lane.spawn();
    lane.rolled_back("did not say hello");
    assert!(lane.log().contains("was on its gateway's probation"), "{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}

/// A reload once the new gateway is started and never ready: the hub that
/// starts for it watches that gateway from `starting`, and the update is
/// rolled back with it stopped, not passed.
#[test]
fn a_reload_after_the_new_gateway_started_still_checks_it() {
    let lane = Lane::start("reload-wedged", "good", "wedged", 0.3, &[]);
    lane.ask_swap();
    lane.in_the_gateways_stage(Duration::from_millis(600));
    // SAFETY: a signal to the watchdog this test started.
    unsafe {
        libc::kill(lane.child.as_ref().unwrap().id() as i32, libc::SIGHUP);
    }
    lane.rolled_back("did not say hello");
    assert!(lane.log().contains("reloaded on probation"), "{}", lane.log());
    assert_eq!(lane.read("gateway-stopped"), "0.1.0\n");
}
