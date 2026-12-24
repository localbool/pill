//! `update-swap-rollback`: `pill-watchdog`'s swap, probation and rollback
//! on a real folder, stopped at every step it makes durable and started
//! again.
//!
//! Each update runs the watchdog's own functions, in the order
//! `Watchdog::swap_to`, its probation and `Watchdog::roll_back` call them:
//! [`plan_with_overrides`], [`snapshot`], the intent (`swap.json`) written
//! in [`swap_planned`]'s `before`, the programs moved, `pending.json` (a
//! real [`Pending`]), the new hub's migration, then either the probation
//! passed or the rollback, by the watchdog's own public steps: its marker
//! ([`rollback_marker`], naming the folder [`failed_folder`] gives this run
//! of it), [`unswap`], [`restore_into`] that folder, its `last.json`
//! ([`rollback_last`]). A [`CrashInjector`] stops it as a power cut would at
//! any of those steps, and inside the three that move many files: `k` of
//! the release's programs in place (the real `swap_planned` given the first
//! `k`), `k` of the databases moved aside (the real `restore_into` with the
//! rest out of its sight and nothing to copy back), and the databases moved
//! aside with `k` copied back (the real `restore_into` given a listing of
//! the first `k`). A restore may also fail part way (a snapshot file gone
//! for a moment): its `problems` are said in `last.json`, and the watchdog
//! stopped before `pending.json` went. Starting again is what the watchdog
//! does at its start (`finish_interrupted_swap`,
//! `finish_interrupted_rollback`: a rollback `last.json` already says is
//! done whole ([`rollback_said`]) only loses its `pending.json`, one whose
//! restore failed is made again; then the probation `pending.json` leaves,
//! or the build on disk); a start that finishes a rollback may itself be
//! stopped at any of the rollback's steps.
//!
//! Left out: a restore that fails with no stop after it. The watchdog then
//! lets `pending.json` go and starts the old build on what was put back, a
//! known residual (TEAR-W7 Review 1, "pre-existing"), not held here.
//!
//! What a hub build does to the record at boot is the test's (no hub runs
//! here): no record, it makes a new empty one, as a first start does
//! (numbered by the start that made it); one
//! migrated by a later release it opens only if that release kept it
//! readable by older builds (`compatible`), and refuses otherwise; else it
//! migrates it to its own schema. A release is healthy or not on
//! probation, as the trial picks.
//!
//! Held after every update and every start, once the watchdog is up:
//!
//! - one build runs, whole: every program of its release, of that release,
//!   and a program only later releases ship gone again after a rollback
//!   (`update-one-bootable-build`);
//! - `last.json` says what runs: `done` names it as `to`, `rolled_back` as
//!   `from` (`update-last-says-what-runs`), checked first;
//! - the databases are the running build's: the record the first start
//!   made, at its schema, with every row the member wrote, and the keys it
//!   started with (`update-databases-match-build`);
//! - while `pending.json` waits, the snapshot it names is whole
//!   (`update-snapshot-kept`);
//! - a rollback's `last.json` lists every folder the failed run's databases
//!   were moved to (`kept_folders`), together holding each of them as the
//!   failed run left it, however many runs the move took
//!   (`update-failed-run-kept`).
//!
//! Planted bug `rollback-unmarked`: the rollback does not write down that
//! it began (`pending.json`'s `rolling_back`), as the watchdog before
//! TEAR-W7 did not: a stop after the old binaries went back is started
//! again as the new release still on probation, so the old build runs, on
//! probation, on what the failed release left (or on a record it makes
//! anew), and the update is written `done` while the build before it runs.
//! Every stop that goes wrong this way says so in `last.json` (the first
//! check), so the planted bug fails on `update-last-says-what-runs` on every
//! seed, whatever its databases hold.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use pill_watchdog::{database_files, failed_folder, plan_with_overrides, restore_into, rollback_last, rollback_marker, rollback_said, snapshot, swap_planned, unswap, Pending, Stage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::{fail, setup};
use crate::sim::CrashInjector;

pub const BUG: &str = "rollback-unmarked";
const HOST: &str = "watchdog";
/// Every release's programs; `pill-shim` from the second on (new in it).
const PROGRAMS: [&str; 3] = ["pill-hub", "pill-node", "pill-shim"];
const KEYS: &str = "keys made at the first start";

/// Where the watchdog stops.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "at", rename_all = "snake_case")]
pub enum Stop {
    /// Before the snapshot.
    Planned,
    /// The snapshot made, nothing moved.
    Snapshot,
    /// The intent written and `moved` of the release's programs in place.
    Swapping { moved: usize },
    /// `pending.json` written, the intent not yet removed.
    Pending,
    /// The new hub, on probation, has migrated the record.
    Migrated,
    /// The rollback begun, nothing put back.
    RollbackBegun,
    /// The old programs back, the databases not.
    Unswapped,
    /// The old programs back, `moved` of the databases moved aside.
    Moving { moved: usize },
    /// The databases moved aside, `copied` of them copied back.
    Restoring { copied: usize },
    /// All of it back, `last.json` not yet written.
    Restored,
    /// `last.json` says it was rolled back, `pending.json` not yet removed.
    Said,
    /// The restore failed part way (a snapshot file gone for a moment), and
    /// `last.json` says so; then as [`Stop::Said`].
    FailedRestoreSaid,
}

impl Stop {
    fn boundary(self) -> (&'static str, usize) {
        match self {
            Stop::Planned => ("planned", 0),
            Stop::Snapshot => ("snapshot", 0),
            Stop::Swapping { moved } => ("swapping", moved),
            Stop::Pending => ("pending", 0),
            Stop::Migrated => ("migrated", 0),
            Stop::RollbackBegun => ("rollback-begun", 0),
            Stop::Unswapped => ("unswapped", 0),
            Stop::Moving { moved } => ("moving", moved),
            Stop::Restoring { copied } => ("restoring", copied),
            Stop::Restored => ("restored", 0),
            Stop::Said | Stop::FailedRestoreSaid => ("said", 0),
        }
    }

    fn rolls_back(self) -> bool {
        matches!(self, Stop::RollbackBegun | Stop::Unswapped | Stop::Moving { .. } | Stop::Restoring { .. } | Stop::Restored | Stop::Said | Stop::FailedRestoreSaid)
    }

    /// Every stop a rollback can make.
    const ROLLBACK: [Stop; 9] = [
        Stop::RollbackBegun,
        Stop::Unswapped,
        Stop::Moving { moved: 0 },
        Stop::Moving { moved: 1 },
        Stop::Restoring { copied: 0 },
        Stop::Restoring { copied: 1 },
        Stop::Restored,
        Stop::Said,
        Stop::FailedRestoreSaid,
    ];
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum UpdAct {
    /// The running hub writes a row to its record.
    Write,
    /// The running hub asks for the next release: `healthy`, whether it
    /// comes up on probation; `compatible`, whether the build before it can
    /// still open the record it migrates; `stop`, where the watchdog stops.
    Update { healthy: bool, compatible: bool, stop: Option<Stop> },
    /// The watchdog starts again after a stop, and may stop again where a
    /// rollback it finishes can (`stop`).
    Start { stop: Option<Stop> },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdReply {
    /// The boundary the watchdog stopped at, if it did.
    pub stopped: Option<String>,
    /// The release the update asked for.
    pub to: Option<u32>,
    /// How the update or the start ended: `written`, `done`, `rolled_back`,
    /// `stopped`, `started`.
    pub outcome: String,
    /// A start finished a rollback a stop cut short.
    pub resumed_rollback: bool,
    /// That rollback's release kept its record readable by the build
    /// before it, and the stop came after the old build was back but
    /// before the record was: where an unmarked rollback goes wrong.
    pub resumed_compatible: bool,
    /// The update asked again for a release `last.json` says was rolled
    /// back.
    pub retried: bool,
    /// `pending.json` says a rollback is under way.
    pub rolling_back: bool,
    /// A rollback said `problems` (its restore failed), stopped before
    /// `pending.json` went.
    pub failed_restore: bool,
    /// A start made again a rollback whose restore had failed.
    pub retried_failed_restore: bool,
    /// The rollback's databases were moved aside over more than one run.
    pub kept_split: bool,
    /// What the failed run left is split: no one folder of `kept_folders`
    /// holds all of it (a stop inside the move aside, then a resume).
    pub failed_run_split: bool,
    /// What of the failed run's databases its `last.json` lists no folder
    /// holding, if anything.
    pub kept_lost: Option<String>,
    /// The build that runs, as `pill-hub` on disk says; None when none can
    /// (none whole, or it refuses the record).
    pub build: Option<u32>,
    pub refused: Option<String>,
    /// Each program on disk, as its file says (`pill-hub 2`).
    pub programs: BTreeMap<String, String>,
    pub record: Option<Record>,
    pub keys: Option<String>,
    /// `last.json`: result, from, to.
    pub last: Option<(String, u32, u32)>,
    pub pending: bool,
    pub intent: bool,
    /// While `pending.json` waits: whether its snapshot is whole.
    pub pending_snapshot_whole: Option<bool>,
}

/// The record as the test's hub keeps it in `record.db`: `made` numbers
/// the start that made it (1, the first; a record made again, as a build
/// that finds none does, is another).
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Record {
    pub schema: u32,
    pub rows: u32,
    pub made: u32,
}

#[derive(Clone, Copy, Debug)]
struct Release {
    healthy: bool,
    compatible: bool,
}

pub struct SwapApp {
    root: PathBuf,
    install: PathBuf,
    data: PathBuf,
    /// Each release the trial made, by number (from 1).
    releases: BTreeMap<u32, Release>,
    crash: CrashInjector,
    /// Records made so far; the clock `pending.json` and `last.json` are
    /// stamped with.
    records_made: u32,
    clock: i64,
    /// The boundary the last stop came at.
    last_stop: Option<&'static str>,
    /// The databases (name, content) as the failed run left them, read as
    /// its rollback began: what `last.json`'s `kept_folders` must hold.
    failed_left: Option<BTreeMap<String, String>>,
    /// The restore the next rollback step makes fails part way.
    restore_fails: bool,
    bug: bool,
}

fn version(n: u32) -> String {
    format!("0.{n}.0")
}

fn number(version: &str) -> Option<u32> {
    version.strip_prefix("0.")?.strip_suffix(".0")?.parse().ok()
}

/// Whole or not at all, as the watchdog writes its files.
fn write_json(path: &Path, value: &Value) -> Result<(), Failure> {
    let dir = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(dir).map_err(setup("a folder"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, format!("{value}\n")).map_err(setup("a json file"))?;
    fs::rename(&tmp, path).map_err(setup("a json file"))
}

fn read_json(path: &Path) -> Option<Value> {
    fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok())
}

/// A stop: the step's reply says where, and nothing else runs.
struct Stopped(&'static str);

impl SwapApp {
    fn upgrade(&self, name: &str) -> PathBuf {
        self.data.join("upgrade").join(name)
    }

    fn pending(&self) -> Option<Pending> {
        fs::read(self.upgrade("pending.json")).ok().and_then(|b| serde_json::from_slice(&b).ok())
    }

    fn keep_pending(&self, pending: &Pending) -> Result<(), Failure> {
        write_json(&self.upgrade("pending.json"), &serde_json::to_value(pending).map_err(setup("pending.json"))?)
    }

    /// A `last.json` of no rollback's own: an update done, or a swap cut
    /// short put back.
    fn last(&mut self, result: &str, from: &str, to: &str) -> Result<(), Failure> {
        self.clock += 1;
        write_json(&self.upgrade("last.json"), &json!({ "result": result, "from": from, "to": to, "problems": [], "at": self.clock }))
    }

    /// The watchdog's own [`rollback_said`] of the `last.json` on disk.
    fn rollback_said(&self, pending: &Pending) -> bool {
        read_json(&self.upgrade("last.json")).is_some_and(|last| rollback_said(pending, &last))
    }

    /// The databases in the data folder, by name, as they are now.
    fn databases(&self) -> BTreeMap<String, String> {
        database_files(&self.data).into_iter().filter_map(|f| Some((f.file_name()?.to_str()?.to_owned(), fs::read_to_string(&f).ok()?))).collect()
    }

    /// What of `failed_left` no folder `last.json`'s `kept_folders` lists
    /// holds as it was.
    fn kept_lost(&self, last: &Value) -> Option<String> {
        let left = self.failed_left.as_ref()?;
        let folders: Vec<PathBuf> = last["kept_folders"].as_array().into_iter().flatten().filter_map(|f| f.as_str().map(PathBuf::from)).collect();
        let lost: Vec<&str> = left.iter().filter(|(name, content)| !folders.iter().any(|f| fs::read_to_string(f.join(name)).ok().as_deref() == Some(content.as_str()))).map(|(name, _)| name.as_str()).collect();
        (!lost.is_empty()).then(|| format!("{lost:?} in none of {} folder(s) listed", folders.len()))
    }

    /// Whether what the failed run left is held whole by none of the
    /// folders `last.json` lists, but only across several.
    fn failed_run_split(&self, last: &Value) -> bool {
        let Some(left) = self.failed_left.as_ref() else { return false };
        let folders: Vec<PathBuf> = last["kept_folders"].as_array().into_iter().flatten().filter_map(|f| f.as_str().map(PathBuf::from)).collect();
        let holds = |f: &PathBuf, name: &String, content: &String| fs::read_to_string(f.join(name)).ok().as_deref() == Some(content.as_str());
        !left.is_empty() && folders.len() > 1 && !folders.iter().any(|f| left.iter().all(|(name, content)| holds(f, name, content)))
    }

    fn stop_at(&mut self, boundary: &'static str) -> Result<(), Stopped> {
        if self.crash.check(boundary) {
            Err(Stopped(boundary))
        } else {
            Ok(())
        }
    }

    fn record(&self) -> Option<Record> {
        read_json(&self.data.join("record.db")).and_then(|v| serde_json::from_value(v).ok())
    }

    fn keep_record(&self, record: Record) -> Result<(), Failure> {
        fs::write(self.data.join("record.db"), json!(record).to_string()).map_err(setup("record.db"))
    }

    /// The build `pill-hub` on disk is.
    fn on_disk(&self) -> Option<u32> {
        fs::read_to_string(self.install.join("pill-hub")).ok()?.strip_prefix("pill-hub ")?.parse().ok()
    }

    /// Release `n` staged as the old hub unpacks one, beside the programs.
    fn stage(&self, n: u32) -> Result<PathBuf, Failure> {
        let staged = self.install.join(format!(".staging-{}", version(n)));
        let _ = fs::remove_dir_all(&staged);
        fs::create_dir_all(&staged).map_err(setup("the staging folder"))?;
        for name in PROGRAMS {
            fs::write(staged.join(name), format!("{name} {n}")).map_err(setup("a staged program"))?;
        }
        fs::write(staged.join("LICENSE"), "license").map_err(setup("a staged file"))?;
        Ok(staged)
    }

    /// What build `n` does to the record when it starts; Err when it
    /// refuses it.
    fn boot(&mut self, n: u32) -> Result<Result<(), String>, Failure> {
        match self.record() {
            None => {
                self.records_made += 1;
                self.keep_record(Record { schema: n, rows: 0, made: self.records_made }).map(Ok)
            }
            Some(r) if r.schema > n => Ok(match self.releases.get(&r.schema) {
                Some(later) if later.compatible => Ok(()),
                _ => Err(format!("build {n} cannot open a record of schema {}", r.schema)),
            }),
            Some(r) => self.keep_record(Record { schema: n, ..r }).map(Ok),
        }
    }

    fn update(&mut self, healthy: bool, compatible: bool, stop: Option<Stop>, reply: &mut UpdReply) -> Result<Result<(), Stopped>, Failure> {
        let from = self.on_disk().ok_or_else(|| Failure::assert("host-setup", "no pill-hub on disk to update from"))?;
        let to = from + 1;
        reply.to = Some(to);
        reply.retried = read_json(&self.upgrade("last.json")).is_some_and(|l| l["result"] == "rolled_back" && l["to"] == version(to).as_str());
        self.releases.insert(to, Release { healthy, compatible });
        if let Some(stop) = stop {
            let (boundary, hits) = stop.boundary();
            self.crash.arm_after(boundary, hits);
        }
        let staged = self.stage(to)?;
        let planned = plan_with_overrides(&self.install, &staged, Some(&self.data), None, None).map_err(setup("the plan"))?;
        if let Err(stopped) = self.stop_at("planned") {
            return Ok(Err(stopped));
        }
        let snap = snapshot(&self.data, &version(to)).map_err(setup("the snapshot"))?;
        if let Err(stopped) = self.stop_at("snapshot") {
            return Ok(Err(stopped));
        }
        // The programs a stop leaves in the staging folder: the real
        // `swap_planned` is given those it moves, and its first step (the
        // last swap's `.prev` let go) is done for the rest, as it does it
        // for every program it is given.
        let mut moved = planned.len();
        for i in 0..planned.len() {
            if self.crash.check("swapping") {
                moved = i;
                break;
            }
        }
        for (_, to_name) in &planned[moved..] {
            let _ = fs::remove_file(self.install.join(format!("{to_name}.prev")));
        }
        let (swapped, added): (Vec<String>, Vec<String>) = {
            let (mut s, mut a) = (Vec::new(), Vec::new());
            for (_, name) in &planned {
                if fs::symlink_metadata(self.install.join(name)).is_ok() {
                    s.push(name.clone());
                } else {
                    a.push(name.clone());
                }
            }
            (s, a)
        };
        let intent = json!({ "from": version(from), "to": version(to), "swapped": swapped, "added": added, "snapshot": snap });
        let intent_path = self.upgrade("swap.json");
        let mut wrote = Ok(());
        swap_planned(&self.install, &staged, planned[..moved].to_vec(), |_, _| {
            wrote = write_json(&intent_path, &intent);
            Ok(())
        })
        .map_err(setup("the swap"))?;
        wrote?;
        if moved < planned.len() {
            return Ok(Err(Stopped("swapping")));
        }
        self.clock += 1;
        let pending = Pending { from: version(from), to: version(to), swapped, added, snapshot: snap, at: self.clock, bundled: false, reloaded: false, stage: Stage::Hub, gateway_entered: false, rolling_back: None, rollback_id: None, kept: Vec::new() };
        self.keep_pending(&pending)?;
        if let Err(stopped) = self.stop_at("pending") {
            return Ok(Err(stopped));
        }
        let _ = fs::remove_file(&intent_path);
        let _ = fs::remove_dir_all(&staged);
        self.probation(&pending, reply)
    }

    /// The build on disk runs on probation for `pending`: it passes, or the
    /// update is rolled back.
    fn probation(&mut self, pending: &Pending, reply: &mut UpdReply) -> Result<Result<(), Stopped>, Failure> {
        let running = self.on_disk().ok_or_else(|| Failure::assert("host-setup", "no pill-hub on disk on probation"))?;
        let booted = self.boot(running)?;
        if let Err(stopped) = self.stop_at("migrated") {
            return Ok(Err(stopped));
        }
        let healthy = booted.is_ok() && self.releases.get(&running).is_some_and(|r| r.healthy);
        if healthy {
            let _ = fs::remove_file(self.upgrade("pending.json"));
            write_json(&self.upgrade("healthy.json"), &json!({ "version": version(running) }))?;
            self.last("done", &pending.from, &pending.to)?;
            reply.outcome = "done".into();
            return Ok(Ok(()));
        }
        self.roll_back(pending, "it did not come up on probation", reply)
    }

    /// `Watchdog::roll_back`'s steps, by the watchdog's own functions.
    fn roll_back(&mut self, pending: &Pending, why: &str, reply: &mut UpdReply) -> Result<Result<(), Stopped>, Failure> {
        if pending.rolling_back.is_none() || self.failed_left.is_none() {
            self.failed_left = Some(self.databases());
        }
        // The folder this run moves the databases aside to, and the name
        // of the rollback, kept by a resume (the watchdog's is random and
        // its folder stamped by the wall clock; the test's count, so a
        // trial replays byte for byte).
        self.clock += 1;
        let folder = failed_folder(&self.data, &pending.to, self.clock);
        let clock = self.clock;
        let marked = rollback_marker(pending, why, &folder, || format!("r{clock}"));
        if !self.bug {
            self.keep_pending(&marked)?;
        }
        if let Err(stopped) = self.stop_at("rollback-begun") {
            return Ok(Err(stopped));
        }
        unswap(&self.install, &pending.swapped, &pending.added).map_err(setup("unswap"))?;
        let mut problems = Vec::new();
        if let Err(stopped) = self.stop_at("unswapped") {
            return Ok(Err(stopped));
        }
        let listing = pending.snapshot.join("snapshot.json");
        let whole = read_json(&listing).ok_or_else(|| Failure::assert("update-snapshot-kept", "the snapshot pending.json names has no listing"))?;
        let files: Vec<Value> = whole["files"].as_array().cloned().unwrap_or_default();
        // A stop after `moved` of the databases are moved aside: the real
        // `restore_into`, with the rest out of its sight and nothing listed
        // to copy back, moves those; the rest come back as they were.
        let databases = database_files(&self.data);
        let mut moved = databases.len();
        for i in 0..databases.len() {
            if self.crash.check("moving") {
                moved = i;
                break;
            }
        }
        if moved < databases.len() {
            let aside = self.root.join("out-of-sight");
            fs::create_dir_all(&aside).map_err(setup("a folder"))?;
            for f in &databases[moved..] {
                fs::rename(f, aside.join(f.file_name().unwrap_or_default())).map_err(setup("a database out of sight"))?;
            }
            write_json(&listing, &json!({ "files": [], "at": whole["at"] }))?;
            let restored = restore_into(&self.data, &pending.snapshot, &folder);
            write_json(&listing, &whole)?;
            for f in &databases[moved..] {
                fs::rename(aside.join(f.file_name().unwrap_or_default()), f).map_err(setup("a database back in sight"))?;
            }
            restored.map_err(setup("restore"))?;
            return Ok(Err(Stopped("moving")));
        }
        // A stop after `copied` of the snapshot's files are back: the real
        // `restore_into`, given a listing of those alone, moves every
        // database aside and copies those back; the listing is then put
        // back whole.
        let mut copied = files.len();
        for i in 0..files.len() {
            if self.crash.check("restoring") {
                copied = i;
                break;
            }
        }
        if copied < files.len() {
            write_json(&listing, &json!({ "files": files[..copied], "at": whole["at"] }))?;
            let restored = restore_into(&self.data, &pending.snapshot, &folder);
            write_json(&listing, &whole)?;
            restored.map_err(setup("restore"))?;
            return Ok(Err(Stopped("restoring")));
        }
        // A restore that fails part way: the snapshot's last file gone for
        // the moment it is copied, back right after (a disk that was full,
        // then was not). Its error is a problem of the rollback's, as the
        // watchdog says it.
        let hidden = self.restore_fails.then(|| files.last().and_then(Value::as_str).map(|name| pending.snapshot.join(name))).flatten();
        if let Some(file) = &hidden {
            fs::rename(file, file.with_extension("hidden")).map_err(setup("a snapshot file out of sight"))?;
        }
        let restored = restore_into(&self.data, &pending.snapshot, &folder);
        if let Some(file) = &hidden {
            fs::rename(file.with_extension("hidden"), file).map_err(setup("a snapshot file back"))?;
        }
        match restored {
            Ok(()) => {}
            Err(err) if hidden.is_some() => problems.push(format!("the databases: {err}")),
            Err(err) => return Err(setup("restore")(err)),
        }
        if let Err(stopped) = self.stop_at("restored") {
            return Ok(Err(stopped));
        }
        // `last.json` before `pending.json` goes, as the watchdog does it.
        self.clock += 1;
        let last = rollback_last(&marked, why, &problems, self.clock);
        write_json(&self.upgrade("last.json"), &last)?;
        if problems.is_empty() {
            reply.kept_lost = self.kept_lost(&last);
            reply.kept_split = last["kept_folders"].as_array().is_some_and(|f| f.len() > 1);
            reply.failed_run_split = self.failed_run_split(&last);
            self.failed_left = None;
        }
        if let Err(stopped) = self.stop_at("said") {
            reply.failed_restore = !problems.is_empty();
            return Ok(Err(stopped));
        }
        let _ = fs::remove_file(self.upgrade("pending.json"));
        reply.outcome = "rolled_back".into();
        // The old build starts again on the record put back.
        if let Some(n) = self.on_disk() {
            reply.refused = self.boot(n)?.err();
        }
        Ok(Ok(()))
    }

    /// The watchdog's start: a swap and a rollback cut short are finished,
    /// then the probation `pending.json` leaves goes on, or the build on
    /// disk starts.
    fn start(&mut self, reply: &mut UpdReply) -> Result<Result<(), Stopped>, Failure> {
        reply.outcome = "started".into();
        if let Some(intent) = read_json(&self.upgrade("swap.json")) {
            let names = |key: &str| -> Vec<String> { intent[key].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_owned)).collect() };
            let to = intent["to"].as_str().unwrap_or_default().to_owned();
            if self.pending().is_none_or(|p| p.to != to) {
                unswap(&self.install, &names("swapped"), &names("added")).map_err(setup("unswap"))?;
                self.last("rolled_back", intent["from"].as_str().unwrap_or_default(), &to)?;
            }
            let _ = fs::remove_file(self.upgrade("swap.json"));
        }
        if let Some(p) = self.pending() {
            if let Some(why) = p.rolling_back.clone() {
                reply.resumed_rollback = true;
                let later = number(&p.to).and_then(|to| self.releases.get(&to)).is_some_and(|r| r.compatible);
                reply.resumed_compatible = later && matches!(self.last_stop, Some("unswapped" | "restoring"));
                reply.retried_failed_restore = read_json(&self.upgrade("last.json")).is_some_and(|l| {
                    l["result"] == "rolled_back" && l["rollback_id"].as_str() == p.rollback_id.as_deref() && l["problems"].as_array().is_some_and(|problems| !problems.is_empty())
                });
                if self.rollback_said(&p) {
                    // Done but for `pending.json` itself.
                    let _ = fs::remove_file(self.upgrade("pending.json"));
                    reply.outcome = "rolled_back".into();
                    if let Some(n) = self.on_disk() {
                        reply.refused = self.boot(n)?.err();
                    }
                    return Ok(Ok(()));
                }
                return self.roll_back(&p, &why, reply);
            }
            return self.probation(&p, reply);
        }
        if let Some(n) = self.on_disk() {
            reply.refused = self.boot(n)?.err();
        }
        Ok(Ok(()))
    }

    fn look(&self, reply: &mut UpdReply) {
        reply.programs = PROGRAMS.iter().filter_map(|name| Some(((*name).to_owned(), fs::read_to_string(self.install.join(name)).ok()?))).collect();
        reply.build = self.on_disk();
        reply.record = self.record();
        reply.keys = fs::read_to_string(self.data.join("keys.db")).ok();
        reply.last = read_json(&self.upgrade("last.json")).and_then(|l| Some((l["result"].as_str()?.to_owned(), number(l["from"].as_str()?)?, number(l["to"].as_str()?)?)));
        reply.intent = self.upgrade("swap.json").exists();
        let pending = self.pending();
        reply.pending = pending.is_some();
        reply.rolling_back = pending.as_ref().is_some_and(|p| p.rolling_back.is_some());
        reply.pending_snapshot_whole = pending.map(|p| {
            read_json(&p.snapshot.join("snapshot.json")).is_some_and(|l| l["files"].as_array().is_some_and(|files| files.iter().all(|f| f.as_str().is_some_and(|f| p.snapshot.join(f).is_file()))))
        });
    }

    fn apply(&mut self, action: UpdAct) -> Result<UpdReply, Failure> {
        let mut reply = UpdReply::default();
        let ran = match action {
            UpdAct::Write => {
                let mut record = self.record().ok_or_else(|| Failure::assert("update-databases-match-build", "the running hub has no record to write to"))?;
                record.rows += 1;
                self.keep_record(record)?;
                reply.outcome = "written".into();
                Ok(())
            }
            UpdAct::Update { healthy, compatible, stop } => {
                self.restore_fails = stop == Some(Stop::FailedRestoreSaid);
                self.update(healthy, compatible, stop, &mut reply)?
            }
            UpdAct::Start { stop } => {
                if let Some(stop) = stop {
                    let (boundary, hits) = stop.boundary();
                    self.crash.arm_after(boundary, hits);
                }
                self.restore_fails = stop == Some(Stop::FailedRestoreSaid);
                self.start(&mut reply)?
            }
        };
        self.restore_fails = false;
        if let Err(Stopped(boundary)) = ran {
            reply.stopped = Some(boundary.to_owned());
            reply.outcome = "stopped".into();
            self.last_stop = Some(boundary);
        }
        // A stop armed past the last step it could reach never fires.
        self.crash.disarm_all();
        self.look(&mut reply);
        Ok(reply)
    }
}

pub struct SwapHost;

impl Host for SwapHost {
    type App = SwapApp;
    type Action = UpdAct;
    type Reply = UpdReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<SwapApp, Failure> {
        let base = if ctx.data_dir.is_empty() { std::env::temp_dir() } else { PathBuf::from(&ctx.data_dir) };
        let root = base.join("tear-w7-update-swap");
        let _ = fs::remove_dir_all(&root);
        let (install, data) = (root.join("bin"), root.join("data"));
        fs::create_dir_all(&install).map_err(setup("the install folder"))?;
        fs::create_dir_all(&data).map_err(setup("the data folder"))?;
        // `swap_to` swaps in the canonical install folder.
        let install = install.canonicalize().map_err(setup("the install folder"))?;
        for name in &PROGRAMS[..2] {
            fs::write(install.join(name), format!("{name} 1")).map_err(setup("a program"))?;
        }
        fs::write(data.join("keys.db"), KEYS).map_err(setup("keys.db"))?;
        let app = SwapApp { root, install, data, releases: BTreeMap::from([(1, Release { healthy: true, compatible: true })]), crash: CrashInjector::new(), records_made: 1, clock: 0, last_stop: None, failed_left: None, restore_fails: false, bug: ctx.bug.as_deref() == Some(BUG) };
        app.keep_record(Record { schema: 1, rows: 0, made: 1 })?;
        Ok(app)
    }

    fn act(&self, app: &mut SwapApp, action: UpdAct, _ctx: &HostCtx) -> Result<UpdReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &SwapApp, _ctx: &HostCtx) -> Option<Value> {
        let mut reply = UpdReply::default();
        app.look(&mut reply);
        Some(json!({ "build": reply.build, "programs": reply.programs, "record": reply.record, "pending": reply.pending, "intent": reply.intent, "last": reply.last }))
    }

    fn close(&self, app: SwapApp, _ctx: &HostCtx) {
        let _ = fs::remove_dir_all(&app.root);
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct SwapState {
    /// Rows the member wrote: every one stays.
    rows: u32,
    /// The watchdog stopped and has not started again; with a rollback
    /// under way (`pending.json`'s `rolling_back`).
    down: bool,
    rolling_back: bool,
    /// The release each update asked for, in order: one asked again after
    /// its rollback is the `N <-> N+1` retry.
    asked: Vec<u32>,
    reached: Vec<(usize, String)>,
}

/// Each label, with its `cover:` floor (%): `tear-cover-calibrate.mjs`'s
/// over seeds 1..12, held on 13..24 (TEAR-W7-FU1, recalibrated with the
/// stops inside the move aside and the failed restore); a floor it put
/// above 95 is kept at 95, so one trial in 200 that misses it is no failure.
const REACHED: [(&str, f64); 13] = [
    ("updated", 29.0),
    ("rolled-back", 95.0),
    ("stopped-swapping", 29.0),
    ("stopped-rolling-back", 93.0),
    ("stopped-restoring", 34.0),
    ("resumed-rollback", 95.0),
    ("stopped-resuming", 88.0),
    ("retried-after-rollback", 95.0),
    ("resumed-compatible", 40.0),
    ("stopped-moving-aside", 29.0),
    ("kept-split", 88.0),
    ("retried-failed-restore", 34.0),
    ("failed-run-split", 18.0),
];

pub struct SwapTest;

impl Test for SwapTest {
    type State = SwapState;
    type Action = UpdAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "update-swap-rollback".to_owned(),
            description: Some("pill-watchdog's swap, probation and rollback stopped at every durable step and started again: one whole build runs, on its own databases, and last.json says which".to_owned()),
            max_steps: Some(14),
            bug: Some(BUG.to_owned()),
            services: None,
            hosts: vec![HOST.to_owned()],
            concurrency: None,
            allow_pending: None,
            processes: None,
            cover: Some(REACHED.iter().map(|(label, floor)| CoverRequirement { label: (*label).to_owned(), min_percent: *floor }).collect()),
        }
    }

    fn hosts(&self) -> Hosts {
        Hosts::new().host(HOST, SwapHost)
    }

    fn state(&self) -> SwapState {
        SwapState::default()
    }

    fn choices(&self, w: &World<'_, SwapState>) -> Vec<Choice<UpdAct>> {
        if w.state.down {
            let mut starts = vec![Choice::exact(UpdAct::Start { stop: None }).weight(3)];
            // A rollback a stop cut short may be cut short again.
            if w.state.rolling_back {
                starts.extend(Stop::ROLLBACK.iter().map(|stop| Choice::exact(UpdAct::Start { stop: Some(*stop) })));
            }
            return starts;
        }
        let mut choices = vec![Choice::exact(UpdAct::Write).weight(3)];
        let mut stops = vec![None, Some(Stop::Planned), Some(Stop::Snapshot), Some(Stop::Pending), Some(Stop::Migrated)];
        // Every release stages three programs: a stop before each.
        stops.extend((0..3).map(|moved| Some(Stop::Swapping { moved })));
        for healthy in [true, false] {
            for compatible in [true, false] {
                for stop in &stops {
                    let weight = if stop.is_none() { 3 } else { 1 };
                    choices.push(Choice::exact(UpdAct::Update { healthy, compatible, stop: *stop }).weight(weight));
                }
                if !healthy {
                    for stop in Stop::ROLLBACK {
                        choices.push(Choice::exact(UpdAct::Update { healthy, compatible, stop: Some(stop) }).weight(3));
                    }
                }
            }
        }
        choices
    }

    fn act(&self, w: &mut World<'_, SwapState>, action: UpdAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, SwapState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: UpdAct = sent.decode()?;
        let r: UpdReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        let mut reached: Vec<&str> = Vec::new();
        if r.retried {
            reached.push("retried-after-rollback");
        }
        if r.resumed_compatible {
            reached.push("resumed-compatible");
        }
        if let UpdAct::Start { stop: Some(_) } = action {
            if r.stopped.is_some() {
                reached.push("stopped-resuming");
            }
        }
        if let UpdAct::Update { stop, .. } = action {
            s.asked.push(r.to.unwrap_or_default());
            match stop {
                Some(Stop::Swapping { .. }) if r.stopped.is_some() => reached.push("stopped-swapping"),
                Some(Stop::Restoring { .. }) if r.stopped.is_some() => reached.push("stopped-restoring"),
                Some(stop) if stop.rolls_back() && r.stopped.is_some() => reached.push("stopped-rolling-back"),
                _ => {}
            }
        }
        if r.resumed_rollback {
            reached.push("resumed-rollback");
        }
        // A stop inside the move aside that moved something (`Moving {
        // moved: 0 }` moves nothing).
        let moved_some = matches!(action, UpdAct::Update { stop: Some(Stop::Moving { moved }), .. } | UpdAct::Start { stop: Some(Stop::Moving { moved }) } if moved > 0);
        if r.stopped.as_deref() == Some("moving") && moved_some {
            reached.push("stopped-moving-aside");
        }
        if r.kept_split {
            reached.push("kept-split");
        }
        if r.failed_run_split {
            reached.push("failed-run-split");
        }
        if r.retried_failed_restore {
            reached.push("retried-failed-restore");
        }
        if let Some(lost) = &r.kept_lost {
            return fail("update-failed-run-kept", format!("the rollback's last.json lists no folder holding the failed run's {lost}"));
        }
        match r.outcome.as_str() {
            "done" => reached.push("updated"),
            "rolled_back" => reached.push("rolled-back"),
            "written" => s.rows += 1,
            _ => {}
        }
        s.reached.extend(reached.into_iter().map(|label| (step, label.to_owned())));
        if r.stopped.is_some() {
            s.down = true;
            s.rolling_back = r.rolling_back;
            if r.pending_snapshot_whole == Some(false) {
                return fail("update-snapshot-kept", format!("stopped at {:?} with pending.json naming a snapshot that is not whole", r.stopped));
            }
            return Ok(());
        }
        s.down = false;

        // Up: one build, whole, on its own databases, and said so.
        let Some(build) = r.build else {
            return fail("update-one-bootable-build", format!("no pill-hub on disk says a build: {:?}", r.programs));
        };
        if let Some(refused) = &r.refused {
            return fail("update-one-bootable-build", format!("build {build} cannot start: {refused}"));
        }
        for name in PROGRAMS {
            let shipped = name != "pill-shim" || build >= 2;
            let want = shipped.then(|| format!("{name} {build}"));
            if r.programs.get(name) != want.as_ref() {
                return fail("update-one-bootable-build", format!("build {build} runs with {name} {:?} (want {want:?}): {:?}", r.programs.get(name), r.programs));
            }
        }
        if r.intent || r.pending {
            return fail("update-one-bootable-build", format!("up on build {build} with swap.json {} and pending.json {}", r.intent, r.pending));
        }
        // What last.json says first: every way an update is taken for done
        // while the build before it runs says it there, whatever the
        // databases then hold.
        match &r.last {
            Some((result, _, to)) if result == "done" && *to != build => return fail("update-last-says-what-runs", format!("last.json says the update to {to} is done; {build} runs on record {:?}", r.record)),
            Some((result, from, _)) if result == "rolled_back" && *from != build => return fail("update-last-says-what-runs", format!("last.json says it rolled back to {from}; {build} runs")),
            _ => {}
        }
        match r.record {
            Some(Record { schema, rows, made: 1 }) if schema == build && rows == s.rows => {}
            other => {
                return fail("update-databases-match-build", format!("build {build} runs on record {other:?}; want the record of the first start (made 1), at schema {build}, with the {} rows the member wrote", s.rows));
            }
        }
        if r.keys.as_deref() != Some(KEYS) {
            return fail("update-databases-match-build", format!("build {build} runs with keys {:?}, not the ones it started with", r.keys));
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, SwapState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(label.clone());
        }
        Ok(())
    }
}
