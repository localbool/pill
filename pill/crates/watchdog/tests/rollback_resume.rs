//! A watchdog stopped in the middle of putting a release back, started
//! again (TEAR-W7, wiki `engineering/tear-testing`).
//!
//! The rollback is two steps: the old binaries back (`unswap`), then the
//! databases back (`restore`: what the failed run left moved aside first,
//! then each copied back from the snapshot). A stop between them, or in the
//! middle of the second, used to leave `pending.json` as it was, so the
//! next start ran the old build on probation as the new one: on the
//! databases the failed release migrated, or on none at all (moved aside,
//! not yet copied back), and, once it came up, wrote the update `done`
//! with the databases never put back.
//!
//! Shown, with a release that waits for the test (`go`) before it boots, so
//! a stop lands where the test puts it:
//!
//! - a stop while `restore` copies the databases back (held there by a
//!   snapshot file that is a FIFO) is finished at the next start: the
//!   databases are the snapshot's, the old hub runs, and `last.json` says
//!   the update was rolled back;
//! - a `pending.json` that says `rolling_back` with the old binaries
//!   already back is rolled back again, never run on probation;
//! - a hub put in place by someone else (`bundled`) is put back and the
//!   watchdog exits 4, as the rollback would have; one a reload put there
//!   holds on its `held.json`, its databases back and no hub started;
//! - a rollback that entered the gateway's stage stops the gateway when it
//!   is finished, and so does one whose hub was failed on its own stage for
//!   a replacement gateway in trouble (`gateway_upgrade: degraded`), cut
//!   short and finished at the next start;
//! - a rollback `last.json` already says is done (a stop before
//!   `pending.json` went) loses its `pending.json` and nothing else: what
//!   the old hub wrote since is never put back over;
//! - a rollback finished over two runs lists, in `last.json`, both folders
//!   it moved the databases to (`kept_folders`), the first holding what the
//!   failed run left.

// A stand-in hub handed the clients' socket and status pipe as descriptors
// (`PILL_HUB_CLIENTS_FD`, `PILL_HUB_STATUS_FD`) and run as a script: Unix's.
#![cfg(unix)]

use std::ffi::CString;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// A stand-in for `pill-hub run`, as in `swap.rs`: `good` serves until
/// told to swap; any other mode boots only once the test writes `go`
/// (saying it is alive meanwhile), then `stall` migrates half way and goes
/// silent, and `degraded` migrates and comes up saying its replacement
/// gateway is in trouble. `gateway stop` writes `gateway-stopped`.
const HUB: &str = r#"#!/usr/bin/env python3
import json, os, select, socket, sys, time
VERSION = "@VERSION@"
MODE = "@MODE@"
if len(sys.argv) > 1 and sys.argv[1] == "self-check":
    print(json.dumps({"ok": True, "version": VERSION})); sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "gateway":
    open(os.path.join(os.environ["PILL_HUB_DATA"], "gateway-stopped"), "w").write(VERSION); sys.exit(0)
data = os.environ["PILL_HUB_DATA"]
open(os.path.join(data, "hub.pid"), "w").write(str(os.getpid()))
pipe = os.fdopen(int(os.environ["PILL_HUB_STATUS_FD"]), "w", buffering=1)
def say(**k):
    pipe.write(json.dumps(k) + "\n"); pipe.flush()
listener = socket.socket(fileno=int(os.environ["PILL_HUB_CLIENTS_FD"]))
say(phase="booting", part="record")
if MODE != "good":
    while not os.path.exists(os.path.join(data, "go")):
        say(phase="booting", kind="beat"); time.sleep(0.1)
    open(os.path.join(data, "record.db"), "w").write("half-migrated by " + VERSION)
if MODE == "stall":
    time.sleep(3600)
say(phase="binding")
say(phase="healthy")
last = 0
while True:
    if time.time() - last > 0.3:
        say(phase="healthy", kind="beat"); last = time.time()
    if os.path.exists(os.path.join(data, "ask-swap")):
        os.remove(os.path.join(data, "ask-swap"))
        os.makedirs(os.path.join(data, "upgrade"), exist_ok=True)
        staged = os.path.join(os.environ["INSTALL"], ".staging-0.2.0")
        json.dump({"version": "0.2.0", "from": VERSION, "staged": staged}, open(os.path.join(data, "upgrade", "request.json"), "w"))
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
        if path.startswith("/healthz"):
            said = {"ok": True, "phase": "healthy", "version": VERSION}
            if MODE == "degraded":
                said["gateway_upgrade"] = "degraded"
            body = json.dumps(said)
        else:
            body = "hub " + VERSION
        conn.sendall(("HTTP/1.1 200 OK\r\ncontent-length: %d\r\nconnection: close\r\n\r\n%s" % (len(body), body)).encode())
    except Exception:
        pass
    conn.close()
"#;

fn write_hub(path: &Path, version: &str, mode: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, HUB.replace("@VERSION@", version).replace("@MODE@", mode)).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

struct Lane {
    dir: PathBuf,
    install: PathBuf,
    data: PathBuf,
    address: String,
    child: Option<Child>,
    /// How the watchdog ended, when it did before it said its address.
    early: Option<ExitStatus>,
}

impl Drop for Lane {
    fn drop(&mut self) {
        self.kill();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Lane {
    /// The old hub (`0.1.0`) in place with its databases, and `0.2.0`
    /// (in `new_mode`, waiting for `go`) staged beside it.
    fn new(name: &str, new_mode: &str) -> Lane {
        let dir = std::env::temp_dir().join(format!("pill-watchdog-resume-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (install, data) = (dir.join("bin"), dir.join("data"));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("record.db"), "v1 record").unwrap();
        std::fs::write(data.join("keys.db"), "v1 keys").unwrap();
        write_hub(&install.join("pill-hub"), "0.1.0", "good");
        std::fs::write(install.join("pill-node"), "old node").unwrap();
        write_hub(&install.join(".staging-0.2.0/pill-hub"), "0.2.0", new_mode);
        std::fs::write(install.join(".staging-0.2.0/pill-node"), "new node").unwrap();
        Lane { dir, install, data, address: String::new(), child: None, early: None }
    }

    /// Starts the watchdog and reads the address it bound; one that ends
    /// first (exit 4) is kept in `early`.
    fn spawn(&mut self) {
        let log = std::fs::OpenOptions::new().create(true).append(true).open(self.dir.join("watchdog.log")).unwrap();
        let _ = std::fs::remove_file(self.data.join("watchdog.json"));
        let child = Command::new(env!("CARGO_BIN_EXE_pill-watchdog"))
            .arg("--data")
            .arg(&self.data)
            .args(["--clients", "127.0.0.1:0"])
            .env("PILL_WATCHDOG_INSTALL", &self.install)
            .env("PILL_WATCHDOG_STALL_MS", "2000")
            .env("PILL_WATCHDOG_PROBATION_MS", "600")
            .env("INSTALL", &self.install)
            .env_remove("PILL_HUB_APP")
            .env_remove("PILL_HUB_PLUGINS")
            .stdin(Stdio::null())
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .unwrap();
        let pid = child.id() as i64;
        self.child = Some(child);
        self.address.clear();
        self.early = None;
        self.until("the watchdog's address", |lane| {
            if let Some(status) = lane.child.as_mut().unwrap().try_wait().unwrap() {
                lane.early = Some(status);
                return true;
            }
            let info: Option<Value> = std::fs::read(lane.data.join("watchdog.json")).ok().and_then(|b| serde_json::from_slice(&b).ok());
            match info.filter(|w| w["pid"].as_i64() == Some(pid)).and_then(|w| w["clients"].as_str().map(str::to_owned)) {
                Some(clients) => {
                    lane.address = clients;
                    true
                }
                None => false,
            }
        });
    }

    /// The watchdog's exit, waited for.
    fn exit(&mut self) -> ExitStatus {
        if let Some(status) = self.early {
            return status;
        }
        let mut status = None;
        self.until("the watchdog's exit", |lane| {
            status = lane.child.as_mut().unwrap().try_wait().unwrap();
            status.is_some()
        });
        status.unwrap()
    }

    /// Stops the watchdog as a power cut would (SIGKILL), and its hub.
    fn kill(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let Some(pid) = std::fs::read_to_string(self.data.join("hub.pid")).ok().and_then(|p| p.trim().parse::<i32>().ok()) else { return };
        // Only while it is still this lane's stand-in: one the watchdog
        // reaped may be another process's pid by now, even another test's
        // stand-in.
        let program = self.install.join("pill-hub").to_string_lossy().into_owned();
        let ours = std::fs::read(format!("/proc/{pid}/cmdline")).map(|c| String::from_utf8_lossy(&c).split('\0').any(|word| word == program)).unwrap_or(!Path::new("/proc/self").exists());
        if ours {
            // SAFETY: the stand-in hub this test started.
            unsafe {
                libc::kill(pid, libc::SIGKILL);
            }
        }
    }

    fn get(&self, path: &str) -> Option<String> {
        let mut stream = TcpStream::connect_timeout(&self.address.parse().ok()?, Duration::from_secs(2)).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
        stream.write_all(format!("GET {path} HTTP/1.1\r\nhost: hub\r\nconnection: close\r\n\r\n").as_bytes()).ok()?;
        let mut all = Vec::new();
        let _ = stream.read_to_end(&mut all);
        let text = String::from_utf8_lossy(&all).into_owned();
        Some(text.split_once("\r\n\r\n")?.1.to_owned())
    }

    fn until(&mut self, what: &str, mut ok: impl FnMut(&mut Lane) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            if ok(self) {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("{what}: not seen in 30s\n{}", self.log());
    }

    fn log(&self) -> String {
        std::fs::read_to_string(self.dir.join("watchdog.log")).unwrap_or_default()
    }

    fn read(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.data.join(name)).ok()
    }

    fn json(&self, name: &str) -> Option<Value> {
        std::fs::read(self.data.join(name)).ok().and_then(|b| serde_json::from_slice(&b).ok())
    }

    fn snapshot(&self) -> PathBuf {
        self.data.join("backups/pre-0.2.0")
    }

    /// The databases are the snapshot's, the update said rolled back and
    /// nothing is on probation.
    fn assert_put_back(&self) {
        let last = self.json("upgrade/last.json").unwrap_or_else(|| panic!("no last.json\n{}", self.log()));
        assert_eq!(last["result"], "rolled_back", "the update was never put back: {last}\n{}", self.log());
        assert_eq!((last["from"].clone(), last["to"].clone()), (json!("0.1.0"), json!("0.2.0")), "{last}");
        assert_eq!(self.read("record.db").as_deref(), Some("v1 record"), "the record is not the snapshot's\n{}", self.log());
        assert_eq!(self.read("keys.db").as_deref(), Some("v1 keys"), "the keys are not the snapshot's");
        assert!(!self.data.join("upgrade/pending.json").exists(), "still on probation\n{}", self.log());
    }

    /// What a finished rollback leaves, whatever stopped it on the way,
    /// with the old hub running again.
    fn assert_rolled_back(&mut self) {
        self.until("the old hub", |lane| lane.get("/").as_deref() == Some("hub 0.1.0"));
        self.until("last.json", |lane| lane.json("upgrade/last.json").is_some());
        self.assert_put_back();
        assert_eq!(std::fs::read_to_string(self.install.join("pill-node")).unwrap(), "old node");
        assert!(!self.install.join("pill-hub.prev").exists() && !self.install.join("pill-node.prev").exists());
        // Written once the watchdog sees the hub healthy, which may be just
        // after the hub first answers.
        self.until("healthy.json naming 0.1.0", |lane| lane.json("upgrade/healthy.json").is_some_and(|h| h["version"] == "0.1.0"));
    }

    /// Asks for the swap to 0.2.0 and stops the watchdog as `restore`
    /// copies the record back: its snapshot copy a FIFO, so the copy waits
    /// there (keys.db, first by name, is back already; record.db moved
    /// aside and not yet back). The snapshot is whole again after.
    fn swap_and_stop_in_restore(&mut self) {
        self.swap_and_hold_in_restore();
        self.kill();
        self.unhold();
    }

    /// The snapshot's record a file again, in place of the FIFO that held
    /// the copy back.
    fn unhold(&self) {
        let snapshot = self.snapshot();
        std::fs::remove_file(snapshot.join("record.db")).unwrap();
        std::fs::write(snapshot.join("record.db"), "v1 record").unwrap();
    }

    /// [`Lane::swap_and_stop_in_restore`] up to the stop: the watchdog is
    /// left held in `restore`, for the test to look at what is on disk.
    fn swap_and_hold_in_restore(&mut self) {
        self.spawn();
        self.until("the old hub", |lane| lane.get("/").as_deref() == Some("hub 0.1.0"));
        std::fs::write(self.data.join("ask-swap"), "").unwrap();
        self.until("the swap on probation", |lane| lane.data.join("upgrade/pending.json").exists());
        let snapshot = self.snapshot();
        assert_eq!(std::fs::read_to_string(snapshot.join("record.db")).unwrap(), "v1 record");
        std::fs::remove_file(snapshot.join("record.db")).unwrap();
        mkfifo(&snapshot.join("record.db"));
        std::fs::write(self.data.join("go"), "").unwrap();
        self.until("the rollback copying the record back", |lane| {
            let moved_aside = std::fs::read_dir(lane.data.join("backups")).into_iter().flatten().flatten().any(|e| e.file_name().to_string_lossy().starts_with("failed-0.2.0-") && e.path().join("record.db").exists());
            moved_aside && lane.read("keys.db").as_deref() == Some("v1 keys") && !lane.data.join("record.db").exists()
        });
        // The old binaries are back, the record is not: a power cut here.
        assert_eq!(std::fs::read_to_string(self.install.join("pill-node")).unwrap(), "old node");
    }

    /// The folders rollbacks moved the databases aside to, oldest first.
    fn failed_folders(&self) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = std::fs::read_dir(self.data.join("backups")).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("failed-0.2.0-"))).collect();
        out.sort();
        out
    }

    /// As a stop right after the old binaries went back leaves it: the
    /// snapshot whole, the record the failed release migrated, and
    /// `pending.json` saying the rollback was under way. A `bundled` one
    /// has no binaries to put back: 0.2.0 stays on disk, put there by
    /// someone else.
    fn marked(&self, bundled: bool, reloaded: bool, gateway_entered: bool) {
        let snapshot = self.snapshot();
        std::fs::create_dir_all(&snapshot).unwrap();
        std::fs::write(snapshot.join("record.db"), "v1 record").unwrap();
        std::fs::write(snapshot.join("keys.db"), "v1 keys").unwrap();
        std::fs::write(snapshot.join("snapshot.json"), json!({ "files": ["keys.db", "record.db"], "at": 1 }).to_string()).unwrap();
        std::fs::write(self.data.join("record.db"), "half-migrated by 0.2.0").unwrap();
        let swapped: Vec<&str> = if bundled { vec![] } else { vec!["pill-hub", "pill-node"] };
        if bundled {
            write_hub(&self.install.join("pill-hub"), "0.2.0", "stall");
        }
        std::fs::create_dir_all(self.data.join("upgrade")).unwrap();
        let pending = json!({
            "from": "0.1.0", "to": "0.2.0", "swapped": swapped, "added": [], "snapshot": snapshot, "at": 1,
            "bundled": bundled, "reloaded": reloaded, "gateway_entered": gateway_entered,
            "rolling_back": "it said nothing for too long while booting:record", "rollback_id": "r1",
        });
        std::fs::write(self.data.join("upgrade/pending.json"), pending.to_string()).unwrap();
    }
}

fn mkfifo(path: &Path) {
    let c = CString::new(path.as_os_str().as_bytes()).unwrap();
    // SAFETY: a NUL-terminated path that outlives the call.
    assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0, "mkfifo {}", path.display());
}

#[test]
fn a_stop_while_the_databases_are_copied_back_is_finished_at_the_next_start() {
    let mut lane = Lane::new("restore", "stall");
    lane.swap_and_stop_in_restore();
    lane.spawn();
    lane.assert_rolled_back();
    assert!(lane.log().contains("finishing that"), "{}", lane.log());
    // Its gateway's stage never began: the gateway is left as it is.
    assert!(!lane.data.join("gateway-stopped").exists(), "{}", lane.log());
    // `last.json` names both folders the databases were moved to: the
    // first holds what the failed run left (its record), the second what
    // the first run had already copied back.
    let last = lane.json("upgrade/last.json").unwrap();
    let folders: Vec<PathBuf> = last["kept_folders"].as_array().unwrap_or_else(|| panic!("no kept_folders: {last}")).iter().map(|f| PathBuf::from(f.as_str().unwrap())).collect();
    assert_eq!(folders.len(), 2, "{last}");
    assert_eq!(last["kept"], last["kept_folders"][0], "{last}");
    assert_eq!(std::fs::read_to_string(folders[0].join("record.db")).unwrap(), "half-migrated by 0.2.0", "{last}");
    assert_eq!(std::fs::read_to_string(folders[1].join("keys.db")).unwrap(), "v1 keys", "{last}");
    assert!(!folders[1].join("record.db").exists(), "{last}");
}

#[test]
fn a_rollback_whose_binaries_were_back_is_rolled_back_again_never_run_on_probation() {
    let mut lane = Lane::new("unswapped", "stall");
    lane.marked(false, false, false);
    lane.spawn();
    lane.assert_rolled_back();
    let last = lane.json("upgrade/last.json").unwrap();
    assert!(last["reason"].as_str().unwrap().contains("said nothing"), "the first rollback's reason is kept: {last}");
}

#[test]
fn a_hub_someone_else_put_in_place_is_put_back_and_the_watchdog_exits_4() {
    let mut lane = Lane::new("bundled", "stall");
    lane.marked(true, false, false);
    lane.spawn();
    assert_eq!(lane.exit().code(), Some(4), "{}", lane.log());
    lane.assert_put_back();
    assert!(!lane.data.join("hub.pid").exists(), "a hub was started\n{}", lane.log());
}

#[test]
fn a_reloads_build_put_back_holds_on_held_json_with_no_hub_started() {
    let mut lane = Lane::new("reloaded", "stall");
    lane.marked(true, true, false);
    // As the reload's probation wrote them before its rollback: 0.1.0 last
    // seen healthy, and the build on disk held.
    let meta = std::fs::metadata(lane.install.join("pill-hub")).unwrap();
    let file = json!({ "size": meta.len(), "ino": meta.ino(), "mtime": meta.mtime(), "mtime_nsec": meta.mtime_nsec() });
    std::fs::write(lane.data.join("upgrade/healthy.json"), json!({ "version": "0.1.0", "at": 1 }).to_string()).unwrap();
    std::fs::write(lane.data.join("upgrade/held.json"), json!({ "version": "0.2.0", "file": file, "at": 1 }).to_string()).unwrap();
    lane.spawn();
    assert!(lane.early.is_none(), "it exited ({:?}) instead of holding\n{}", lane.early, lane.log());
    lane.until("/healthz while holding", |lane| lane.get("/healthz").and_then(|b| serde_json::from_str::<Value>(&b).ok()).is_some_and(|h| h["phase"] == "rolled_back"));
    lane.assert_put_back();
    assert!(!lane.data.join("hub.pid").exists(), "a hub was started\n{}", lane.log());
}

#[test]
fn a_rollback_that_entered_the_gateways_stage_stops_the_gateway_when_finished() {
    let mut lane = Lane::new("gateway", "stall");
    lane.marked(false, false, true);
    lane.spawn();
    lane.assert_rolled_back();
    lane.until("gateway-stopped", |lane| lane.read("gateway-stopped").is_some());
    // By the program put back.
    assert_eq!(lane.read("gateway-stopped").as_deref(), Some("0.1.0"));
}

#[test]
fn a_hub_failed_for_a_degraded_new_gateway_has_it_stopped_when_its_rollback_is_finished() {
    // 0.2.0 comes up saying the gateway it started early is in trouble:
    // failed on the hub's own stage, never the gateway's.
    let mut lane = Lane::new("degraded", "degraded");
    lane.swap_and_stop_in_restore();
    let marker = lane.json("upgrade/pending.json").unwrap();
    assert_eq!(marker["gateway_entered"], true, "the rollback's marker forgot the gateway: {marker}");
    assert!(!lane.data.join("gateway-stopped").exists(), "{}", lane.log());
    lane.spawn();
    lane.assert_rolled_back();
    lane.until("gateway-stopped", |lane| lane.read("gateway-stopped").is_some());
}

#[test]
fn a_rollback_last_json_says_is_done_only_loses_its_pending_json() {
    let mut lane = Lane::new("said", "stall");
    lane.marked(false, false, false);
    // Stopped after `last.json` was written, before `pending.json` went;
    // the old hub has written since.
    std::fs::write(lane.data.join("record.db"), "v1 record and what 0.1.0 wrote since").unwrap();
    std::fs::write(lane.data.join("keys.db"), "v1 keys").unwrap();
    let last = json!({ "result": "rolled_back", "from": "0.1.0", "to": "0.2.0", "reason": "it said nothing for too long while booting:record", "problems": [], "rollback_id": "r1", "at": 5 });
    std::fs::write(lane.data.join("upgrade/last.json"), last.to_string()).unwrap();
    lane.spawn();
    lane.until("the old hub", |lane| lane.get("/").as_deref() == Some("hub 0.1.0"));
    assert_eq!(lane.read("record.db").as_deref(), Some("v1 record and what 0.1.0 wrote since"), "the snapshot was put back again\n{}", lane.log());
    assert!(!lane.data.join("upgrade/pending.json").exists(), "{}", lane.log());
    assert_eq!(lane.json("upgrade/last.json").unwrap(), last);
    assert!(lane.log().contains("was done"), "{}", lane.log());
}

#[test]
fn an_earlier_rollback_of_the_same_versions_never_passes_for_this_one() {
    // A rollback of 0.1.0 -> 0.2.0 said in last.json (later by the clock
    // than this one's marker: the clock went back since), but another one,
    // by its name or with none, or one whose restore failed: this one is
    // still put back.
    let earlier = [
        json!({ "result": "rolled_back", "from": "0.1.0", "to": "0.2.0", "problems": [], "rollback_id": "r0", "at": 5 }),
        json!({ "result": "rolled_back", "from": "0.1.0", "to": "0.2.0", "problems": [], "at": 5 }),
        json!({ "result": "rolled_back", "from": "0.1.0", "to": "0.2.0", "problems": ["the databases: no space left"], "rollback_id": "r1", "at": 5 }),
    ];
    for (n, last) in earlier.into_iter().enumerate() {
        let mut lane = Lane::new(&format!("earlier-{n}"), "stall");
        lane.marked(false, false, false);
        std::fs::write(lane.data.join("upgrade/last.json"), last.to_string()).unwrap();
        lane.spawn();
        lane.assert_rolled_back();
        assert!(lane.log().contains("finishing that"), "{last} was taken for this rollback\n{}", lane.log());
        assert_eq!(lane.json("upgrade/last.json").unwrap()["rollback_id"], "r1", "{last}");
    }
}

/// The real `Watchdog::roll_back`'s order, as the compiled watchdog leaves
/// it on disk when it is stopped in the middle (Review #33658 m3: the tear
/// model `update-swap-rollback` mirrors this composition, so only a run of
/// the real binary sees it reordered). Held in `restore`:
///
/// - the marker is down first: `pending.json` says `rolling_back`, with a
///   name, and lists the folder the databases are being moved aside to,
///   which holds the failed run's record;
/// - the binaries are back before the databases: the old `pill-hub` and
///   `pill-node` in place, no `.prev` left;
/// - `last.json` is not written yet for this rollback: it is the last step.
///
/// Stopped there (SIGKILL) and started again, the rollback is finished under
/// the same name, `last.json` lists the first folder first, and the old hub
/// runs on the snapshot's databases.
#[test]
fn the_real_rollback_marks_first_puts_the_binaries_back_then_the_databases_and_says_it_last() {
    let mut lane = Lane::new("order", "stall");
    lane.swap_and_hold_in_restore();
    let marker = lane.json("upgrade/pending.json").unwrap_or_else(|| panic!("no marker while the databases are put back\n{}", lane.log()));
    assert!(marker["rolling_back"].as_str().is_some_and(|why| !why.is_empty()), "pending.json does not say the rollback: {marker}");
    let id = marker["rollback_id"].as_str().filter(|id| !id.is_empty()).unwrap_or_else(|| panic!("the rollback has no name: {marker}")).to_owned();
    let folders = lane.failed_folders();
    assert_eq!(folders.len(), 1, "{folders:?}");
    assert_eq!(marker["kept"], json!([folders[0]]), "the marker does not list the folder being moved to");
    assert_eq!(std::fs::read_to_string(folders[0].join("record.db")).unwrap(), "half-migrated by 0.2.0");
    // The binaries are back before the databases.
    assert_eq!(std::fs::read_to_string(lane.install.join("pill-node")).unwrap(), "old node");
    assert!(std::fs::read_to_string(lane.install.join("pill-hub")).unwrap().contains(r#"VERSION = "0.1.0""#), "the old hub is not back before the databases");
    assert!(!lane.install.join("pill-hub.prev").exists() && !lane.install.join("pill-node.prev").exists());
    assert!(!lane.data.join("record.db").exists(), "the record is not back yet");
    // `last.json` comes last.
    let last = lane.json("upgrade/last.json");
    assert!(last.as_ref().is_none_or(|last| last["rollback_id"] != id.as_str()), "last.json was written before the databases were back: {last:?}");

    lane.kill();
    lane.unhold();
    lane.spawn();
    lane.assert_rolled_back();
    let last = lane.json("upgrade/last.json").unwrap();
    assert_eq!(last["rollback_id"], id.as_str(), "finished under another name: {last}");
    assert_eq!(last["problems"], json!([]), "{last}");
    assert_eq!(last["kept_folders"][0], json!(folders[0]), "{last}");
}

/// A rollback stopped twice in the middle (SIGKILL each time in `restore`)
/// is finished at the third start: one name throughout, three folders in
/// `last.json`, the first still holding what the failed run left.
#[test]
fn a_rollback_stopped_twice_is_finished_at_the_third_start_under_one_name() {
    let mut lane = Lane::new("twice", "stall");
    lane.swap_and_hold_in_restore();
    let id = lane.json("upgrade/pending.json").unwrap()["rollback_id"].as_str().unwrap().to_owned();
    lane.kill();
    // Started again with the snapshot's record still a FIFO: the rollback
    // made again stops in the same place, having moved aside what the
    // first run had put back (keys.db).
    lane.spawn();
    lane.until("the second run of the rollback held in restore", |lane| {
        let folders = lane.failed_folders();
        folders.len() == 2 && folders[1].join("keys.db").exists() && lane.read("keys.db").is_some() && !lane.data.join("record.db").exists()
    });
    let marker = lane.json("upgrade/pending.json").unwrap();
    assert_eq!(marker["rollback_id"], id.as_str(), "renamed when made again: {marker}");
    assert_eq!(marker["kept"], json!(lane.failed_folders()), "{marker}");
    lane.kill();
    lane.unhold();
    lane.spawn();
    lane.assert_rolled_back();
    let last = lane.json("upgrade/last.json").unwrap();
    assert_eq!(last["rollback_id"], id.as_str(), "{last}");
    let folders: Vec<PathBuf> = last["kept_folders"].as_array().unwrap().iter().map(|f| PathBuf::from(f.as_str().unwrap())).collect();
    assert_eq!(folders.len(), 3, "{last}");
    assert_eq!(std::fs::read_to_string(folders[0].join("record.db")).unwrap(), "half-migrated by 0.2.0", "{last}");
}

/// A rollback whose marker cannot be written (Review #33658 m8: its
/// `pending.json` save failing) still puts everything back, but says so in
/// `last.json`'s `problems`: never taken for a clean rollback, so a
/// `pending.json` of it found at a later start would be rolled back again.
#[test]
fn a_rollback_whose_marker_cannot_be_written_says_so_in_last_json() {
    let mut lane = Lane::new("unmarked", "stall");
    lane.spawn();
    lane.until("the old hub", |lane| lane.get("/").as_deref() == Some("hub 0.1.0"));
    std::fs::write(lane.data.join("ask-swap"), "").unwrap();
    lane.until("the swap on probation", |lane| lane.data.join("upgrade/pending.json").exists());
    // `pending.json` is written whole through `pending.json.tmp`: a folder
    // there makes every save of it fail.
    std::fs::create_dir_all(lane.data.join("upgrade/pending.json.tmp/held")).unwrap();
    std::fs::write(lane.data.join("go"), "").unwrap();
    lane.assert_rolled_back();
    let last = lane.json("upgrade/last.json").unwrap();
    let problems: Vec<String> = last["problems"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_owned()).collect();
    assert!(problems.iter().any(|p| p.contains("marker (pending.json)")), "the marker's failure is not said: {last}");
    assert!(lane.log().contains("the rollback's marker was not written"), "{}", lane.log());
    // Never taken for a clean rollback by the next start's check.
    let pending: pill_watchdog::Pending = serde_json::from_value(json!({
        "from": "0.1.0", "to": "0.2.0", "swapped": ["pill-hub", "pill-node"], "added": [], "snapshot": lane.snapshot(), "at": 1,
        "rolling_back": last["reason"], "rollback_id": last["rollback_id"],
    }))
    .unwrap();
    assert!(!pill_watchdog::rollback_said(&pending, &last), "an unmarked rollback passes for a clean one: {last}");
}

/// A rollback deletes the old failed runs' folders itself, with no swap
/// after it, and leaves its own and the snapshot it put back.
#[test]
fn a_finished_rollback_deletes_old_failed_runs_and_keeps_its_own() {
    let mut lane = Lane::new("prune", "stall");
    lane.marked(false, false, false);
    let backups = lane.data.join("backups");
    let old: Vec<PathBuf> = (1..=5).map(|n| backups.join(format!("failed-0.2.0-{}", 1_700_000_000_000i64 + n))).collect();
    for dir in &old {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("record.db"), "old").unwrap();
    }
    lane.spawn();
    lane.assert_rolled_back();
    let own = PathBuf::from(lane.json("upgrade/last.json").unwrap()["kept"].as_str().unwrap());
    let want = vec![old[3].clone(), old[4].clone(), own.clone()];
    lane.until("the old failed runs' folders deleted", |lane| lane.failed_folders() == want);
    assert_eq!(std::fs::read_to_string(own.join("record.db")).unwrap(), "half-migrated by 0.2.0");
    assert_eq!(std::fs::read_to_string(lane.snapshot().join("record.db")).unwrap(), "v1 record");
}
