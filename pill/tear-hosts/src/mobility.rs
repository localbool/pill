//! Moving the hub, and pairing machines with it, against the real record:
//! two tests.
//!
//! `hub-move`: the hub moves to a new machine (spec 18, `pill-hub snapshot
//! export` then `move-in`) while a member keeps writing, a routine on a
//! clock keeps falling due, and a worker's lease on a task lapses (setting
//! off a routine `on: item.lease_lapsed`). Two records, each a real `pill-record` store in its own
//! file: the hub that is left (epoch 1) and the copy that moved (epoch 2),
//! made the way `pill/crates/hub/src/mobility.rs` makes it: the move started
//! (`workspace.move_hub`, a token for the new machine), the hub paused, the
//! record frozen, its file copied whole beside the folder it goes to (with a
//! marker naming it), the hub left demoted (`hub.demoted`), only then the
//! copy put in place, the record thawed, and only then does its tick stop
//! (the demotion is watched for after the export returns). A hub left that
//! starts again finishes what a stop cut short by whether it was demoted
//! (`finish_pending_export`): the staged copy put in place, or let go. The
//! new machine takes the copy and finishes the move with the token
//! (`hub.moved`); started again after that, with `move.json` still there, it
//! finds the move done (`hub_move_already_done`). Either side may crash at
//! any of these steps and start again from what it made durable
//! ([`CrashInjector`]).
//!
//! What the move promises:
//!
//! - the hub that is left takes no external effect once the move's epoch is
//!   the hub's, even from a tick, or an event its routines task still hears,
//!   that lands after its demotion (`epoch-fenced`, the kit's
//!   [`EpochFence`]). Each side's routines task is played here: it sends a
//!   node every `routine.gate_due` and `routine.script_due` its record
//!   emits, and sets off `on` routines from the record events it hears
//!   (`dispatch_on`, committing `hub.routine_trigger_event`). A clock slot,
//!   and the lease's one lapse, fire once across both hubs
//!   (`move-slot-fires-once`);
//! - no revision the hub left hands a client after its copy was made (an
//!   acked write, a tick's commit), while it is still the hub, is past the
//!   copy's (`move-cursor-not-ahead`): a cursor from the old incarnation is
//!   never ahead of the new one, so never silently taken by it; and every
//!   write it acked is in the copy that moved (`move-acked-write-kept`). A
//!   demoted copy's later commits are not counted: its clients are told the
//!   hub moved (`hub.demoted`);
//! - never two hubs that both take writes and act (`move-one-authoritative`).
//!
//! Every crash point is armed in the campaign, the two TEAR-W8 found
//! breaking these (F2, F3) too, fixed in TEAR-W8-FU1 and pinned as unit
//! tests at the end: a crash before the demotion and one between it and the
//! copy being put in place (one hub either way), and one on the new machine
//! after `hub.moved` and before its `move.json` goes (it starts again).
//!
//! Effects not modelled (residuals): a channel's send, a sandbox job's
//! start, a push to a device, and a turn handed to a node. Each goes out
//! through the hub's own tasks, which the demotion stops; only routines'
//! gates and scripts are played here.
//!
//! Planted bug `export-unfrozen`: the freeze lets members' commands through
//! while the copy is made, so a write the hub acks after the copy is a
//! revision the hub that moved never had. `move-cursor-not-ahead` catches
//! it at the ack (and `move-acked-write-kept` at the move-in, which the unit
//! test `an_unfrozen_export_loses_the_write_it_acked` shows).
//!
//! `node-pairing`: machines join with join tokens, single-use and multi,
//! the same token redeemed by several at once, as tokens lapse and are
//! revoked, while the member revokes nodes, the machines re-pair with new
//! keys, connect and reconnect, and the hub's move is pointed at a node's
//! machine as it is revoked. What the record and the hub promise:
//!
//! - one join per use: a single-use token has exactly one winner however
//!   many redeem it at once, a multi token at most its uses
//!   (`pairing-one-winner`); a lapsed or revoked token lets nobody in
//!   (`pairing-token-live`); no key is ever paired twice
//!   (`pairing-key-unique`);
//! - re-pairing drops live connections, not just credentials: once a node
//!   is revoked its line is gone (`revoked-node-disconnected`); the machine
//!   joins again only with a new key and a token;
//! - a move's preflight refuses a revoked node's machine and takes a live
//!   one (`move-to-revoked-refused`).
//!
//! Planted bug `revoke-keeps-line`: the hub takes the revocation into the
//! record but leaves the node's open line alone. `revoked-node-disconnected`
//! catches it.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use pill_proto::command::*;
use pill_proto::*;
use pill_record::{hub_move_already_done, hub_move_refused, RecordStore, SqliteStore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use crate::sim::{CrashInjector, EpochFence, Violation};
use crate::world::{made, new_thread, Names, Rec, MINUTE, START};

fn fail(name: &str, message: String) -> Result<(), Failure> {
    Err(Failure::assert(name, message))
}

/// A command by its name and arguments, as a client sends it.
fn command(name: &str, args: Value) -> Result<Command, String> {
    serde_json::from_value(json!({ "name": name, "args": args })).map_err(|e| format!("`{name}`: {e}"))
}

/// `sha256:` and 64 hex digits, from a number.
fn digest_of(n: u64) -> String {
    format!("sha256:{n:064x}")
}

// ===========================================================================
// hub-move

pub const MOVE_BUG: &str = "export-unfrozen";
const MOVE_HOST: &str = "hubs";
/// The move's key in the fence: one hub at a time.
const HUB: &str = "hub";
const OLD_EPOCH: u64 = 1;
const NEW_EPOCH: u64 = 2;
/// The routine both hubs hold: a script every ten minutes.
const ROUTINE_EVERY: Millis = 10 * MINUTE;
const EXPORT_PAUSED: &str = "export:paused";
const EXPORT_COPIED: &str = "export:copied";
const EXPORT_PLACED: &str = "export:placed";
const EXPORT_DEMOTED: &str = "export:demoted";
const MOVEIN_VERIFIED: &str = "movein:verified";
const MOVEIN_MOVED: &str = "movein:moved";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    /// The hub that is left.
    Old,
    /// The copy that moved, on the new machine.
    New,
}

/// Where the export on the hub that is left stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// No move under way.
    Idle,
    /// `workspace.move_hub` made the move and its token.
    Moving,
    /// The hub was paused for the copy.
    Paused,
    /// The record is frozen and copied, beside the folder it goes to, with
    /// a marker naming it.
    Copied,
    /// `hub.demoted` is in the record left; nothing usable is in place yet.
    Demoted,
    /// The copy is in place, for the new machine to take.
    Placed,
    /// The record is thawed; the hub's tick still runs until the demotion
    /// is watched for.
    Thawed,
    /// The tick stopped: nothing runs on the hub left.
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MoveCrash {
    Paused,
    /// Copied, before `hub.demoted`.
    Copied,
    /// Demoted, before the copy is put in place (F2).
    Demoted,
    /// In place, before the thaw.
    Placed,
    Verified,
    /// `hub.moved` taken on the new machine, before `move.json` goes (F3).
    Moved,
}

impl MoveCrash {
    const ALL: [MoveCrash; 6] = [MoveCrash::Paused, MoveCrash::Copied, MoveCrash::Demoted, MoveCrash::Placed, MoveCrash::Verified, MoveCrash::Moved];

    fn boundary(self) -> &'static str {
        match self {
            MoveCrash::Paused => EXPORT_PAUSED,
            MoveCrash::Copied => EXPORT_COPIED,
            MoveCrash::Demoted => EXPORT_DEMOTED,
            MoveCrash::Placed => EXPORT_PLACED,
            MoveCrash::Verified => MOVEIN_VERIFIED,
            MoveCrash::Moved => MOVEIN_MOVED,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum MoveAct {
    /// The member starts the move to a new machine.
    Start,
    /// The export takes its next step on the hub that is left.
    Export,
    /// The new machine takes the copy and starts with the move's token.
    MoveIn,
    /// A side that crashed starts again from its folder.
    Restart { side: Side },
    /// A side's tick (with its routines task, which sends what came due).
    Tick { side: Side },
    /// A member writes through a side (a thread made).
    Write { side: Side },
    /// Time passes on both machines.
    Pass { minutes: u32 },
    /// A side will crash at the next hit of a boundary.
    Arm { at: MoveCrash },
}

/// One hub's process: its record while it runs, and what it holds only in
/// memory.
struct Proc {
    store: Option<SqliteStore>,
    path: PathBuf,
    /// The record is frozen for the move's copy (in memory: a crash thaws it).
    frozen: bool,
    /// Its tick runs: a hub started on a demoted record never ticks, and a
    /// running one stops once its demotion is watched for.
    ticking: bool,
}

impl Proc {
    fn down(path: PathBuf) -> Proc {
        Proc { store: None, path, frozen: false, ticking: false }
    }

    fn workspace(&self) -> Option<Workspace> {
        self.store.as_ref()?.find::<Workspace>(WORKSPACE_KEY).ok().flatten()
    }

    fn demoted(&self) -> bool {
        self.workspace().is_some_and(|w| w.moved_to.is_some())
    }
}

/// A folder of the trial's own, gone with it.
struct TrialDir(PathBuf);

impl TrialDir {
    fn new() -> Result<TrialDir, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("pill-tear-hub-move-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        Ok(TrialDir(dir))
    }
}

impl Drop for TrialDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A closed record's file, with its log if one is left, copied whole.
fn copy_record(from: &Path, to: &Path) -> Result<(), String> {
    for suffix in ["", "-wal"] {
        let (src, dst) = (PathBuf::from(format!("{}{suffix}", from.display())), PathBuf::from(format!("{}{suffix}", to.display())));
        if src.exists() {
            std::fs::copy(&src, &dst).map_err(|e| format!("{} was not copied: {e}", src.display()))?;
        }
    }
    Ok(())
}

/// A write a member was told was taken.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Acked {
    pub name: String,
    pub side: Side,
    pub rev: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct MoveReply {
    pub ok: bool,
    pub now_ms: Millis,
    pub phase: Option<Phase>,
    /// Slots (ms since the trial began) fired, by side.
    pub fired: Vec<(Side, Millis)>,
    pub crashed: Option<Side>,
    pub acked: Option<Acked>,
    /// At the new hub's start: writes the old one acked that the copy lacks.
    pub missing: Vec<String>,
    /// A revision the old side handed a client after its copy was made
    /// (before its demotion), with the copy's revision.
    pub cursor_leak: Option<(u64, u64)>,
    /// The old side's tick found a slot or a lease due.
    pub due_on_old: bool,
    pub moved_in: bool,
    /// The side whose `on` routine the lease's lapse set off.
    pub on_fired: Option<Side>,
    /// Both hubs take writes and act.
    pub two_live: bool,
    /// The hub left, started again demoted, put the staged copy in place.
    pub placed_at_start: bool,
    /// The new hub, started again, found the move done before its stop.
    pub found_done: bool,
}

pub struct MoveApp {
    _dir: TrialDir,
    old: Proc,
    new: Proc,
    staging: PathBuf,
    now: Millis,
    sent: u64,
    owner: MemberId,
    phase: Phase,
    placed: bool,
    /// The new hub finished the move (`hub.moved` taken).
    moved: bool,
    crash: CrashInjector,
    fence: EpochFence<&'static str>,
    /// Slot (ms since the trial began) → the side that fired it.
    slots: BTreeMap<Millis, Side>,
    /// The side whose `on: item.lease_lapsed` routine ran for the lapse.
    lapse_fired: Option<Side>,
    /// The old record's revision when its copy was made.
    copy_rev: Option<u64>,
    /// The two routines, the same ids on both sides (the copy is the file).
    clock_routine: RoutineId,
    on_routine: RoutineId,
    /// The claimed task whose lease lapses.
    task: ItemId,
    acked: Vec<Acked>,
    writes: u32,
    bug: bool,
}

impl MoveApp {
    fn proc(&mut self, side: Side) -> &mut Proc {
        match side {
            Side::Old => &mut self.old,
            Side::New => &mut self.new,
        }
    }

    fn send(&mut self, side: Side, actor: Actor, command: Command) -> Result<Applied, String> {
        self.sent += 1;
        let envelope = Envelope::new(format!("c{}", self.sent), actor, command);
        let now = self.now;
        self.now += 1;
        let store = self.proc(side).store.as_mut().ok_or("the hub is down")?;
        store.apply(&envelope, now).map_err(|r| r.to_string())
    }

    fn member(&self) -> Actor {
        Actor::Member { member: self.owner.clone() }
    }

    fn live(&self, side: Side) -> bool {
        let p = match side {
            Side::Old => &self.old,
            Side::New => &self.new,
        };
        let taking = p.store.is_some() && !p.demoted() && !p.frozen;
        match side {
            Side::Old => taking && p.ticking,
            Side::New => taking && self.moved,
        }
    }

    /// The move's epoch is the hub's: at the old hub's demotion, or the new
    /// one's start, whichever comes first.
    fn cut_over(&mut self) -> Result<(), Failure> {
        if self.fence.authoritative(&HUB) == Some(OLD_EPOCH) {
            self.fence.promote(HUB, NEW_EPOCH).map_err(|v| v.failure())?;
        }
        Ok(())
    }

    /// A side's process dies (`kill -9`): what it held in memory is gone.
    fn crash(&mut self, side: Side, reply: &mut MoveReply) {
        reply.crashed = Some(side);
        let demoted = side == Side::Old && self.old.demoted();
        let p = self.proc(side);
        p.store = None;
        p.frozen = false;
        p.ticking = false;
        // A copy staged before the demotion is let go when the hub left
        // starts again (`finish_pending_export`): nothing usable was put in
        // place, and that hub is still the hub. Staged after it, it is
        // kept, for that start to put in place.
        if side == Side::Old && !self.placed && !demoted {
            let _ = std::fs::remove_file(&self.staging);
            self.copy_rev = None;
        }
    }

    fn start_old(&mut self, reply: &mut MoveReply) -> Result<(), String> {
        let store = SqliteStore::open(&self.old.path).map_err(|e| format!("the old hub's record: {e}"))?;
        self.old.store = Some(store);
        // Demoted before a stop cut the export short: its start puts the
        // staged copy in place (`finish_pending_export`).
        if self.old.demoted() && !self.placed && self.staging.exists() {
            self.placed = true;
            reply.placed_at_start = true;
        }
        // A hub started on a demoted record runs nothing.
        self.old.ticking = !self.old.demoted();
        self.phase = match self.old.workspace() {
            Some(w) if w.moved_to.is_some() => Phase::Done,
            Some(w) if w.hub_move.is_some() => Phase::Moving,
            _ => Phase::Idle,
        };
        Ok(())
    }

    /// The new machine's hub starts on the copy, with the move's token: it
    /// finishes the move, or does not start.
    fn start_new(&mut self, reply: &mut MoveReply) -> Result<(), Failure> {
        let store = SqliteStore::open(&self.new.path).map_err(|e| Failure::assert("scene", format!("the new hub's record: {e}")))?;
        self.new.store = Some(store);
        if self.crash.check(MOVEIN_VERIFIED) {
            self.crash(Side::New, reply);
            return Ok(());
        }
        let token = digest_of(MOVE_TOKEN);
        if hub_move_already_done(self.new.workspace().as_ref(), Some(&token)) {
            // Finished before a stop left `move.json` behind: removed now,
            // and nothing spent again (`pill-hub` start, TEAR-W8-FU1 F3).
            reply.found_done = true;
        } else {
            if hub_move_refused(self.new.workspace().as_ref(), "", Some(&token), self.now).is_some() {
                self.new.store = None;
                return Ok(());
            }
            let moved = Command::HubMoved(HubMoved { at: String::new(), digest: Some(token) });
            self.sent += 1;
            let envelope = Envelope::new(format!("hub-moved:{}", self.sent), Actor::Hub, moved);
            let now = self.now;
            let done = self.new.store.as_mut().expect("opened above").apply(&envelope, now);
            if !matches!(done.map(|a| a.output), Ok(Output::Done)) {
                self.new.store = None;
                return Ok(());
            }
            if self.crash.check(MOVEIN_MOVED) {
                self.crash(Side::New, reply);
                return Ok(());
            }
        }
        self.moved = true;
        self.new.ticking = true;
        self.cut_over()?;
        reply.moved_in = true;
        // Every write the hub left acked is in the copy.
        let titles: BTreeSet<String> = self.new.store.as_ref().and_then(|s| s.all::<Thread>().ok()).unwrap_or_default().into_iter().map(|t| t.title).collect();
        reply.missing = self.acked.iter().filter(|a| a.side == Side::Old && !titles.contains(&a.name)).map(|a| a.name.clone()).collect();
        Ok(())
    }

    fn export(&mut self, reply: &mut MoveReply) -> Result<(), Failure> {
        let scene = |e: String| Failure::assert("scene", e);
        match self.phase {
            Phase::Moving => {
                let pause = command("workspace.pause_hub", json!({})).map_err(scene)?;
                let actor = self.member();
                reply.ok = self.send(Side::Old, actor, pause).is_ok();
                self.phase = Phase::Paused;
                if self.crash.check(EXPORT_PAUSED) {
                    self.crash(Side::Old, reply);
                }
            }
            Phase::Paused => {
                // Frozen, then copied whole (`VACUUM INTO` there; the file
                // closed and copied here).
                self.old.frozen = true;
                self.copy_rev = self.old.store.as_ref().map(|s| s.revision().0);
                drop(self.old.store.take());
                copy_record(&self.old.path, &self.staging).map_err(scene)?;
                self.old.store = Some(SqliteStore::open(&self.old.path).map_err(|e| scene(format!("the old hub's record: {e}")))?);
                self.phase = Phase::Copied;
                if self.crash.check(EXPORT_COPIED) {
                    self.crash(Side::Old, reply);
                }
            }
            Phase::Copied => {
                // Demoted while nothing usable is in place: a stop before
                // this leaves one hub, this one.
                let demoted = Command::HubDemoted(HubDemoted { to: "a new machine".into(), export_id: "e1".into() });
                self.sent += 1;
                let envelope = Envelope::new("demoted:e1".to_owned(), Actor::Hub, demoted);
                let now = self.now;
                let done = self.old.store.as_mut().expect("up while exporting").apply(&envelope, now);
                reply.ok = done.is_ok();
                if reply.ok {
                    self.cut_over()?;
                    self.phase = Phase::Demoted;
                    if self.crash.check(EXPORT_DEMOTED) {
                        self.crash(Side::Old, reply);
                    }
                }
            }
            Phase::Demoted => {
                self.placed = true;
                self.phase = Phase::Placed;
                if self.crash.check(EXPORT_PLACED) {
                    self.crash(Side::Old, reply);
                }
            }
            Phase::Placed => {
                self.old.frozen = false;
                self.phase = Phase::Thawed;
            }
            Phase::Thawed => {
                self.old.ticking = false;
                self.phase = Phase::Done;
            }
            Phase::Idle | Phase::Done => reply.ok = false,
        }
        Ok(())
    }

    fn tick(&mut self, side: Side, reply: &mut MoveReply) -> Result<(), Failure> {
        let p = match side {
            Side::Old => &self.old,
            Side::New => &self.new,
        };
        // A frozen record's tick waits; a stopped tick is no tick.
        if p.store.is_none() || p.frozen || !p.ticking {
            reply.ok = false;
            return Ok(());
        }
        let demoted = p.demoted();
        let now = self.now;
        let slot = self.routine_on(side, &self.clock_routine).and_then(|r| r.next_at);
        let lease_due = self.item_on(side).and_then(|i| i.claim).is_some_and(|c| c.lease_until < now);
        if side == Side::Old {
            reply.due_on_old = slot.is_some_and(|at| at <= now) || lease_due;
        }
        let rev_before = self.proc(side).store.as_ref().map_or(0, |s| s.revision().0);
        let events = self.proc(side).store.as_mut().expect("up").tick(now).map_err(|e| Failure::assert("hub-tick", e.to_string()))?;
        let rev_after = self.proc(side).store.as_ref().map_or(0, |s| s.revision().0);
        // A commit the hub left hands clients after its copy, while it is
        // still the hub (a demoted copy's clients are told the hub moved).
        if side == Side::Old && !demoted && rev_after > rev_before {
            if let Some(copy) = self.copy_rev.filter(|copy| rev_after > *copy) {
                reply.cursor_leak = Some((rev_after, copy));
            }
        }
        self.effects(side, &events, slot.map_or(-1, |at| at - START), reply)?;
        // The hub's routines task hears every record event and sets off the
        // `on` routines it names (`dispatch_on`): here, a lease that lapsed.
        let lapsed: Vec<u64> = events.iter().filter(|e| e.kind == EventKind::ItemLeaseLapsed).map(|e| e.seq).collect();
        for seq in lapsed {
            let trigger = RoutineTriggerEvent {
                routine: self.on_routine.clone(),
                event: "item.lease_lapsed".into(),
                payload: None,
                cause: Some(seq),
                origin_is_routine: false,
                channel: None,
                labels: Vec::new(),
                state: None,
                actor_kind: None,
            };
            if let Ok(applied) = self.send(side, Actor::Hub, Command::HubRoutineTriggerEvent(trigger)) {
                self.effects(side, &applied.events, -1, reply)?;
            }
        }
        Ok(())
    }

    /// What a side's routines task sends a node for these events: a gate or
    /// a script due is an external effect, by that side's epoch. The clock
    /// routine's runs are keyed by their slot, the `on` routine's by the one
    /// lapse; each fires once across both hubs. The node runs it and says so
    /// at once.
    fn effects(&mut self, side: Side, events: &[Event], slot: Millis, reply: &mut MoveReply) -> Result<(), Failure> {
        let due: Vec<(RunId, String, &'static str)> = events
            .iter()
            .filter_map(|e| {
                let label = match e.kind {
                    EventKind::RoutineScriptDue => "routine-script",
                    EventKind::RoutineGateDue => "routine-gate",
                    _ => return None,
                };
                let run = e.detail["run"].as_str()?.parse().ok()?;
                Some((run, e.detail["routine"].as_str().unwrap_or_default().to_owned(), label))
            })
            .collect();
        for (run, routine, label) in due {
            let epoch = if side == Side::Old { OLD_EPOCH } else { NEW_EPOCH };
            self.fence.record_effect(HUB, epoch, label).map_err(|v| v.failure())?;
            if routine == self.on_routine.as_str() {
                if let Some(first) = self.lapse_fired.replace(side) {
                    return Err(Failure::assert("move-slot-fires-once", format!("the lease's lapse set its routine off on {first:?}, then again on {side:?}")));
                }
                reply.on_fired = Some(side);
            } else {
                reply.fired.push((side, slot));
                if let Some(first) = self.slots.insert(slot, side) {
                    return Err(Failure::assert("move-slot-fires-once", format!("slot {slot} fired on {first:?}, then again on {side:?}")));
                }
            }
            let finished = RoutineScriptFinished { run, exit_code: Some(0), timed_out: false, duration_ms: 1_000, summary: None, error: None, node: None, infra: false };
            let _ = self.send(side, Actor::Hub, Command::HubRoutineScriptFinished(finished));
        }
        Ok(())
    }

    fn routine_on(&self, side: Side, id: &RoutineId) -> Option<Routine> {
        let p = match side {
            Side::Old => &self.old,
            Side::New => &self.new,
        };
        p.store.as_ref()?.find::<Routine>(id.as_str()).ok().flatten()
    }

    fn item_on(&self, side: Side) -> Option<Item> {
        let p = match side {
            Side::Old => &self.old,
            Side::New => &self.new,
        };
        p.store.as_ref()?.find::<Item>(self.task.as_str()).ok().flatten()
    }

    fn write(&mut self, side: Side, reply: &mut MoveReply) {
        let p = match side {
            Side::Old => &self.old,
            Side::New => &self.new,
        };
        // A frozen record refuses members' commands until it thaws (but
        // under the planted bug).
        if p.store.is_none() || (p.frozen && !self.bug) || (side == Side::New && !self.moved) {
            reply.ok = false;
            return;
        }
        self.writes += 1;
        let name = format!("w{}", self.writes);
        let actor = self.member();
        match self.send(side, actor, Command::ThreadCreate(new_thread(None, &name))) {
            Ok(applied) => {
                if side == Side::Old && !self.old.demoted() {
                    if let Some(copy) = self.copy_rev.filter(|copy| applied.revision.0 > *copy) {
                        reply.cursor_leak = Some((applied.revision.0, copy));
                    }
                }
                let acked = Acked { name, side, rev: applied.revision.0 };
                self.acked.push(acked.clone());
                reply.acked = Some(acked);
            }
            Err(_) => reply.ok = false,
        }
    }

    fn apply(&mut self, action: MoveAct) -> Result<MoveReply, Failure> {
        let mut reply = MoveReply { ok: true, now_ms: self.now - START, ..Default::default() };
        match action {
            MoveAct::Start => {
                if self.phase != Phase::Idle || self.old.store.is_none() {
                    reply.ok = false;
                } else {
                    let start = command("workspace.move_hub", json!({ "dest": { "kind": "new", "mode": "standalone" }, "digest": digest_of(MOVE_TOKEN) }))
                        .map_err(|e| Failure::assert("scene", e))?;
                    let actor = self.member();
                    reply.ok = self.send(Side::Old, actor, start).is_ok();
                    if reply.ok {
                        self.phase = Phase::Moving;
                    }
                }
            }
            MoveAct::Export => {
                if self.old.store.is_none() {
                    reply.ok = false;
                } else {
                    self.export(&mut reply)?;
                }
            }
            MoveAct::MoveIn => {
                if !self.placed || self.new.store.is_some() || self.moved || self.new.path.exists() {
                    reply.ok = false;
                } else {
                    copy_record(&self.staging, &self.new.path).map_err(|e| Failure::assert("scene", e))?;
                    self.start_new(&mut reply)?;
                }
            }
            MoveAct::Restart { side } => {
                if self.proc(side).store.is_some() || (side == Side::New && !self.new.path.exists()) {
                    reply.ok = false;
                } else if side == Side::Old {
                    self.start_old(&mut reply).map_err(|e| Failure::assert("scene", e))?;
                } else {
                    self.start_new(&mut reply)?;
                }
            }
            MoveAct::Tick { side } => self.tick(side, &mut reply)?,
            MoveAct::Write { side } => self.write(side, &mut reply),
            MoveAct::Pass { minutes } => self.now += Millis::from(minutes) * MINUTE,
            MoveAct::Arm { at } => self.crash.arm(at.boundary()),
        }
        reply.phase = Some(self.phase);
        reply.two_live = self.live(Side::Old) && self.live(Side::New);
        Ok(reply)
    }
}

/// The move's token, as a number for [`digest_of`].
const MOVE_TOKEN: u64 = 0x4d0e;

/// A command applied while the scene is set, under an id of its own.
fn scene_cmd(store: &mut SqliteStore, n: &mut u64, now: &mut Millis, actor: Actor, command: Command) -> Result<Applied, String> {
    *n += 1;
    let name = command.name();
    let applied = store.apply(&Envelope::new(format!("s{n}"), actor, command), *now).map_err(|r| format!("`{name}` was refused while setting the scene: {r}"));
    *now += 1;
    applied
}

/// A workspace routine that runs a script on the hub when `when` says.
fn script_routine(name: &str, when: RoutineWhen) -> RoutineCreate {
    RoutineCreate {
        id: None,
        scope: Scope::Workspace,
        name: name.into(),
        note: String::new(),
        reads: None,
        when,
        does: RoutineDoes::Script {
            script: RoutineScript::Inline { interpreter: "bash".into(), content: "restic backup /srv".into() },
            runs_on: RoutineRunsOn::ProjectDefault,
            timeout_ms: None,
            env_keys: Vec::new(),
            env_secrets: Default::default(),
            on_error: None,
        },
        settings: RoutineSettings::default(),
        gate: None,
    }
}

/// The hub left, before any move: a routine on a clock, a task a worker
/// holds on a lease as long as the clock's interval, and a routine that
/// runs when a lease lapses (`on: item.lease_lapsed`).
fn move_scene(bug: bool) -> Result<MoveApp, String> {
    let dir = TrialDir::new()?;
    let old_path = dir.0.join("old-record.db");
    let mut store = SqliteStore::open(&old_path).map_err(|e| format!("the old hub's record: {e}"))?;
    let owner = store.init("A workspace", "The owner", START).map_err(|e| format!("a workspace: {e}"))?;
    let member = Actor::Member { member: owner.clone() };
    let (mut n, mut now) = (0, START);
    let mut cmd = |store: &mut SqliteStore, actor: &Actor, command: Command| scene_cmd(store, &mut n, &mut now, actor.clone(), command);
    let clock_routine: RoutineId = made(&cmd(&mut store, &member, Command::RoutineCreate(script_routine("Backups", RoutineWhen::Every { interval: ROUTINE_EVERY })))?)?;
    let on = RoutineWhen::On { event: "item.lease_lapsed".into(), filter: None, debounce_ms: Some(2_000), coalesce: true };
    let on_routine: RoutineId = made(&cmd(&mut store, &member, Command::RoutineCreate(script_routine("Lapse watch", on)))?)?;
    let project: ProjectId = made(&cmd(&mut store, &member, command("project.create", json!({ "name": "Ops" }))?)?)?;
    let outcome: OutcomeId = made(&cmd(&mut store, &member, command("outcome.create", json!({ "project": project, "title": "Keys" }))?)?)?;
    let hive: ThreadId = made(&cmd(&mut store, &member, command("thread.create", json!({ "project": project, "title": "Hive" }))?)?)?;
    let workhorse = store
        .all::<Role>()
        .map_err(|e| format!("roles: {e}"))?
        .into_iter()
        .find(|r| r.project_role == Some(ProjectRole::Workhorse) && r.scope == Scope::Project { project: project.clone() })
        .map(|r| r.id)
        .ok_or("a project starts with its workhorse")?;
    let worker: ThreadId = made(&cmd(&mut store, &Actor::Thread { thread: hive }, command("thread.create", json!({ "project": project, "title": "Worker", "role": workhorse }))?)?)?;
    let filed = cmd(&mut store, &member, command("item.file", json!({ "outcome": outcome, "title": "Rotate the keys", "holder": { "kind": "agent" } }))?)?;
    let task = match filed.output {
        Output::Filed { item, .. } => item,
        other => return Err(format!("filing gave {other:?}")),
    };
    cmd(&mut store, &Actor::Thread { thread: worker.clone() }, command("item.claim", json!({ "item": task, "thread": worker, "lease": ROUTINE_EVERY }))?)?;
    let mut app = MoveApp {
        old: Proc { store: Some(store), path: old_path, frozen: false, ticking: true },
        new: Proc::down(dir.0.join("new-record.db")),
        staging: dir.0.join(".snapshot.partial"),
        _dir: dir,
        now,
        sent: 0,
        owner,
        phase: Phase::Idle,
        placed: false,
        moved: false,
        crash: CrashInjector::new(),
        fence: EpochFence::new(),
        slots: BTreeMap::new(),
        lapse_fired: None,
        copy_rev: None,
        clock_routine,
        on_routine,
        task,
        acked: Vec::new(),
        writes: 0,
        bug,
    };
    app.fence.promote(HUB, OLD_EPOCH).map_err(|v| v.to_string())?;
    Ok(app)
}

pub struct MoveHost;

impl Host for MoveHost {
    type App = MoveApp;
    type Action = MoveAct;
    type Reply = MoveReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<MoveApp, Failure> {
        move_scene(ctx.bug.as_deref() == Some(MOVE_BUG)).map_err(|e| Failure::assert("scene", e))
    }

    fn act(&self, app: &mut MoveApp, action: MoveAct, _ctx: &HostCtx) -> Result<MoveReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &MoveApp, _ctx: &HostCtx) -> Option<Value> {
        Some(json!({
            "now_ms": app.now - START,
            "phase": app.phase,
            "old": { "up": app.old.store.is_some(), "frozen": app.old.frozen, "ticking": app.old.ticking, "demoted": app.old.demoted() },
            "new": { "up": app.new.store.is_some(), "moved": app.moved },
            "placed": app.placed,
            "fence": app.fence,
            "slots": app.slots,
            "acked": app.acked,
            "crashes": app.crash.crashes(),
            "armed": app.crash.armed(),
        }))
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct MoveState {
    reached: Vec<(usize, &'static str)>,
}

/// Floors from 12 seeds (`tear-cover-calibrate.mjs`, held on seeds 13..24),
/// recalibrated in TEAR-W8-FU1 with every crash point armed.
/// `straggler-tick` is the F1 window with a slot or a lease due in it;
/// `placed-at-start` a hub left, demoted before a stop cut its export short,
/// putting its staged copy in place as it starts again (F2).
/// `move-found-done` (F3's start after a crash, 2.5–9.5%) is collected, not
/// floored: pinned by `a_crash_after_hub_moved_starts_again_as_the_hub`.
const MOVE_COVER: [(&str, f64); 9] = [
    ("lapse-fired", 33.0),
    ("crash-old", 31.0),
    ("write-refused-frozen", 30.0),
    ("moved-in", 24.0),
    ("old-fired", 20.0),
    ("crash-new", 9.0),
    ("new-fired", 3.0),
    ("straggler-tick", 2.0),
    ("placed-at-start", 1.0),
];

pub struct MoveTest;

impl Test for MoveTest {
    type State = MoveState;
    type Action = MoveAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "hub-move".to_owned(),
            description: Some("The hub moves to a new machine while members write and a routine falls due, either side crashing at any step: one hub at a time, acked writes kept, no slot fired twice".to_owned()),
            max_steps: Some(18),
            bug: Some(MOVE_BUG.to_owned()),
            services: None,
            hosts: vec![MOVE_HOST.to_owned()],
            concurrency: None,
            allow_pending: None,
            processes: None,
            cover: Some(MOVE_COVER.iter().map(|(label, floor)| CoverRequirement { label: (*label).to_owned(), min_percent: *floor }).collect()),
        }
    }

    fn hosts(&self) -> Hosts {
        Hosts::new().host(MOVE_HOST, MoveHost)
    }

    fn state(&self) -> MoveState {
        MoveState::default()
    }

    fn choices(&self, w: &World<'_, MoveState>) -> Vec<Choice<MoveAct>> {
        let app = w.app::<MoveApp>(MOVE_HOST);
        // While the copy is made, time passes more often (slots and the
        // lease fall due in the freeze); once thawed, the old hub's tick
        // that may still land is likelier (the F1 window).
        let frozen = matches!(app.phase, Phase::Copied | Phase::Demoted | Phase::Placed);
        let thawed = app.phase == Phase::Thawed;
        let mut choices = vec![
            Choice::exact(MoveAct::Tick { side: Side::Old }).weight(if thawed { 8 } else { 2 }),
            Choice::exact(MoveAct::Write { side: Side::Old }).weight(2),
            Choice::exact(MoveAct::Pass { minutes: 4 }),
            Choice::exact(MoveAct::Pass { minutes: 11 }).weight(if frozen { 5 } else { 2 }),
        ];
        match app.phase {
            Phase::Idle => choices.push(Choice::exact(MoveAct::Start).weight(4)),
            Phase::Done => {}
            _ => choices.push(Choice::exact(MoveAct::Export).weight(6)),
        }
        if app.placed && !app.moved && !app.new.path.exists() {
            choices.push(Choice::exact(MoveAct::MoveIn).weight(4));
        }
        if app.moved {
            choices.push(Choice::exact(MoveAct::Tick { side: Side::New }).weight(2));
            choices.push(Choice::exact(MoveAct::Write { side: Side::New }));
        }
        for side in [Side::Old, Side::New] {
            let p = if side == Side::Old { &app.old } else { &app.new };
            if p.store.is_none() && (side == Side::Old || p.path.exists()) {
                choices.push(Choice::exact(MoveAct::Restart { side }).weight(4));
            }
        }
        if app.crash.armed().is_empty() && app.crash.crashes().is_empty() {
            for at in MoveCrash::ALL {
                choices.push(Choice::exact(MoveAct::Arm { at }));
            }
        }
        choices
    }

    fn act(&self, w: &mut World<'_, MoveState>, action: MoveAct) -> Result<(), Failure> {
        w.send(MOVE_HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, MoveState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: MoveAct = sent.decode()?;
        let r: MoveReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        w.state.reached.retain(|(at, _)| *at == step);
        if let Some((rev, copy)) = r.cursor_leak {
            return fail("move-cursor-not-ahead", format!("the hub left handed a client revision {rev} after its copy was made at {copy}: the hub that moved never had it"));
        }
        if r.moved_in {
            if !r.missing.is_empty() {
                return fail("move-acked-write-kept", format!("the hub that moved lacks writes the hub left acked: {:?}", r.missing));
            }
            w.state.reached.push((step, "moved-in"));
        }
        if r.two_live {
            return fail("move-one-authoritative", format!("both hubs take writes and act (phase {:?})", r.phase));
        }
        match r.crashed {
            Some(Side::Old) => w.state.reached.push((step, "crash-old")),
            Some(Side::New) => w.state.reached.push((step, "crash-new")),
            None => {}
        }
        if r.placed_at_start {
            w.state.reached.push((step, "placed-at-start"));
        }
        if r.found_done {
            w.state.reached.push((step, "move-found-done"));
        }
        for (side, _) in &r.fired {
            w.state.reached.push((step, if *side == Side::Old { "old-fired" } else { "new-fired" }));
        }
        if r.on_fired.is_some() {
            w.state.reached.push((step, "lapse-fired"));
        }
        match action {
            MoveAct::Write { side: Side::Old } if !r.ok && matches!(r.phase, Some(Phase::Copied | Phase::Demoted | Phase::Placed)) => w.state.reached.push((step, "write-refused-frozen")),
            // The F1 window with something in it: a slot or a lease fell due
            // while the copy was made.
            MoveAct::Tick { side: Side::Old } if r.ok && r.phase == Some(Phase::Thawed) && r.due_on_old => w.state.reached.push((step, "straggler-tick")),
            _ => {}
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, MoveState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}

// ===========================================================================
// node-pairing

pub const PAIR_BUG: &str = "revoke-keeps-line";
const PAIR_HOST: &str = "hub";
const MACHINES: usize = 3;
/// Uses a multi token allows.
const MULTI_USES: u32 = 2;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum PairAct {
    /// The member makes a join token: for one machine, or for several.
    Token { multi: bool },
    /// Machine `m` joins with token `k` (the hub checked its digest).
    Join { m: usize, k: usize },
    /// Machine `m` opens its line to the hub.
    Connect { m: usize },
    /// The member revokes machine `m`'s node.
    Revoke { m: usize },
    /// Machine `m` makes a new key, to pair again.
    NewKey { m: usize },
    /// The member revokes token `k`.
    RevokeToken { k: usize },
    /// The member points the hub's move at machine `m`'s node, then calls
    /// it off (a move's preflight).
    MoveTo { m: usize },
    Pass { minutes: u32 },
}

/// A token as the member was told of it.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TokenSeen {
    pub multi: bool,
    pub made_ms: Millis,
    pub lasts: Millis,
    pub revoked: bool,
    #[serde(skip)]
    pub enrollment: Option<EnrollmentId>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PairReply {
    pub ok: bool,
    pub now_ms: Millis,
    /// The node it made or acted on, by its name.
    pub node: Option<String>,
    pub key: Option<u64>,
    /// Lines open after the action, by node name, and the revoked nodes.
    pub lines: Vec<String>,
    pub revoked: Vec<String>,
    /// Lines the action dropped.
    pub dropped: usize,
    /// A join by a machine that had a node before.
    pub repaired: bool,
}

pub struct PairApp {
    rec: Rec,
    nodes: Names<NodeId>,
    /// Each machine's key now (a number for [`digest_of`]) and its node.
    keys: Vec<u64>,
    /// The key each machine's node was paired with.
    joined_key: Vec<u64>,
    node_of: Vec<Option<NodeId>>,
    tokens: Vec<TokenSeen>,
    /// Open lines: node → the machine on it.
    lines: BTreeMap<String, usize>,
    /// Moves pointed so far: each makes a token of its own.
    moves: u64,
    bug: bool,
}

impl PairApp {
    fn node_row(&self, id: &NodeId) -> Option<Node> {
        self.rec.store.find::<Node>(id.as_str()).ok().flatten()
    }

    fn revoked_names(&self) -> Vec<String> {
        self.rec.store.all::<Node>().unwrap_or_default().into_iter().filter(|n| n.revoked).filter_map(|n| self.nodes.known(&n.id)).collect()
    }

    /// The hub drops the lines of nodes the record revoked (`node.revoked`):
    /// a re-pair cuts what is open, not just the key.
    fn on_events(&mut self, events: &[Event], reply: &mut PairReply) {
        for e in events.iter().filter(|e| e.kind == EventKind::NodeRevoked) {
            let Ok(id) = e.row.id.parse::<NodeId>() else { continue };
            if self.bug {
                continue;
            }
            if let Some(name) = self.nodes.known(&id) {
                if self.lines.remove(&name).is_some() {
                    reply.dropped += 1;
                }
            }
        }
    }

    fn apply(&mut self, action: PairAct) -> Result<PairReply, Failure> {
        let mut reply = PairReply { ok: true, now_ms: self.rec.now - START, ..Default::default() };
        let member = self.rec.member();
        match action {
            PairAct::Token { multi } => {
                let n = self.tokens.len() as u64;
                let args = if multi { json!({ "multi": true, "max_uses": MULTI_USES, "digest": digest_of(0x70_00 + n) }) } else { json!({ "digest": digest_of(0x70_00 + n) }) };
                let cmd = command("node.join_token", args).map_err(|e| Failure::assert("scene", e))?;
                let made_ms = self.rec.now - START;
                match self.rec.send(member, cmd) {
                    Ok(applied) => {
                        let enrollment = match applied.output {
                            Output::Enrollment { enrollment, .. } => Some(enrollment),
                            _ => None,
                        };
                        let lasts = if multi { Expiry::Hour1.ms() } else { Expiry::Minutes15.ms() };
                        self.tokens.push(TokenSeen { multi, made_ms, lasts, revoked: false, enrollment });
                    }
                    Err(_) => reply.ok = false,
                }
            }
            PairAct::Join { m, k } => {
                let joined = NodeJoined { digest: digest_of(0x70_00 + k as u64), id: None, name: format!("Machine {}", m + 1), os: "linux".into(), public_key: digest_of(self.keys[m]) };
                reply.key = Some(self.keys[m]);
                match self.rec.hub(Command::HubNodeJoined(joined)) {
                    Ok(applied) => {
                        let node: NodeId = made(&applied).map_err(|e| Failure::assert("scene", e))?;
                        reply.node = Some(self.nodes.name(&node));
                        // This machine had a node before: it paired again.
                        reply.repaired = self.node_of[m].is_some();
                        self.node_of[m] = Some(node);
                        self.joined_key[m] = self.keys[m];
                    }
                    Err(_) => reply.ok = false,
                }
            }
            PairAct::Connect { m } => {
                // The hub lets in a key the record paired and did not revoke.
                let key = digest_of(self.keys[m]);
                let node = self.rec.store.all::<Node>().unwrap_or_default().into_iter().find(|n| n.public_key == key && !n.revoked);
                match node {
                    Some(n) => {
                        let name = self.nodes.name(&n.id);
                        self.lines.insert(name.clone(), m);
                        reply.node = Some(name);
                    }
                    None => reply.ok = false,
                }
            }
            PairAct::Revoke { m } => match self.node_of[m].clone() {
                Some(node) => {
                    reply.node = self.nodes.known(&node);
                    match self.rec.send(member, Command::NodeRevoke(OnNode { node })) {
                        Ok(applied) => {
                            let events = applied.events.clone();
                            self.on_events(&events, &mut reply);
                        }
                        Err(_) => reply.ok = false,
                    }
                }
                None => reply.ok = false,
            },
            PairAct::NewKey { m } => self.keys[m] += 0x100,
            PairAct::RevokeToken { k } => match self.tokens.get(k).and_then(|t| t.enrollment.clone()) {
                Some(enrollment) => {
                    reply.ok = self.rec.send(member, Command::TokenRevoke(OnEnrollment { enrollment })).is_ok();
                    if reply.ok {
                        self.tokens[k].revoked = true;
                    }
                }
                None => reply.ok = false,
            },
            PairAct::MoveTo { m } => match self.node_of[m].clone() {
                Some(node) => {
                    reply.node = self.nodes.known(&node);
                    self.moves += 1;
                    let cmd = command("workspace.move_hub", json!({ "dest": { "kind": "node", "node": node }, "digest": digest_of(0x4d_0000 + self.moves) }))
                        .map_err(|e| Failure::assert("scene", e))?;
                    reply.ok = self.rec.send(member.clone(), cmd).is_ok();
                    // Called off at once: the next preflight starts afresh.
                    let off = command("workspace.move_hub", json!({})).map_err(|e| Failure::assert("scene", e))?;
                    let _ = self.rec.send(member, off);
                }
                None => reply.ok = false,
            },
            PairAct::Pass { minutes } => self.rec.pass(Millis::from(minutes) * MINUTE),
        }
        reply.lines = self.lines.keys().cloned().collect();
        reply.revoked = self.revoked_names();
        Ok(reply)
    }
}

pub struct PairHost;

impl Host for PairHost {
    type App = PairApp;
    type Action = PairAct;
    type Reply = PairReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<PairApp, Failure> {
        let rec = Rec::new().map_err(|e| Failure::assert("scene", e))?;
        Ok(PairApp {
            rec,
            nodes: Names::new("n"),
            keys: (0..MACHINES as u64).map(|m| 0x60_00 + m).collect(),
            joined_key: vec![0; MACHINES],
            node_of: vec![None; MACHINES],
            tokens: Vec::new(),
            lines: BTreeMap::new(),
            moves: 0,
            bug: ctx.bug.as_deref() == Some(PAIR_BUG),
        })
    }

    fn act(&self, app: &mut PairApp, action: PairAct, _ctx: &HostCtx) -> Result<PairReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &PairApp, _ctx: &HostCtx) -> Option<Value> {
        let node_of: Vec<Option<String>> = app.node_of.iter().map(|n| n.as_ref().and_then(|n| app.nodes.known(n))).collect();
        let still: Vec<Option<bool>> = app.node_of.iter().map(|n| n.as_ref().and_then(|n| app.node_row(n)).map(|row| row.revoked)).collect();
        Some(json!({ "now_ms": app.rec.now - START, "keys": app.keys, "node_of": node_of, "revoked": still, "tokens": app.tokens, "lines": app.lines }))
    }
}

/// Per token: who joined with it. Per key: whether it was ever paired.
#[derive(Clone, Debug, Default, Serialize)]
pub struct PairState {
    joins: BTreeMap<usize, u32>,
    keys: BTreeSet<u64>,
    reached: Vec<(usize, &'static str)>,
}

/// Floors from 12 seeds (`tear-cover-calibrate.mjs`, held on seeds
/// 13..24). `re-paired` (5.5%..13% a seed) is set by hand at 1%: the
/// calibrator's three-SD rule rounds it to 0; every seed 1..24 runs it with
/// this floor enforced.
const PAIR_COVER: [(&str, f64); 7] = [
    ("second-redeemer-refused", 49.0),
    ("revoked-token-refused", 20.0),
    ("move-to-node-taken", 9.0),
    ("line-dropped", 7.0),
    ("move-to-revoked-refused", 2.0),
    ("lapsed-refused", 1.0),
    ("re-paired", 1.0),
];

pub struct PairTest;

impl Test for PairTest {
    type State = PairState;
    type Action = PairAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "node-pairing".to_owned(),
            description: Some("Machines redeem join tokens at once, re-pair after revocation and reconnect: one winner per use, lapsed and revoked tokens refused, revoked nodes' lines dropped".to_owned()),
            max_steps: Some(16),
            bug: Some(PAIR_BUG.to_owned()),
            services: None,
            hosts: vec![PAIR_HOST.to_owned()],
            concurrency: None,
            allow_pending: None,
            processes: None,
            cover: Some(PAIR_COVER.iter().map(|(label, floor)| CoverRequirement { label: (*label).to_owned(), min_percent: *floor }).collect()),
        }
    }

    fn hosts(&self) -> Hosts {
        Hosts::new().host(PAIR_HOST, PairHost)
    }

    fn state(&self) -> PairState {
        PairState::default()
    }

    fn choices(&self, w: &World<'_, PairState>) -> Vec<Choice<PairAct>> {
        let app = w.app::<PairApp>(PAIR_HOST);
        // A machine with a new key, its node revoked, waits to pair again:
        // a fresh token is likelier then.
        let waiting = (0..MACHINES).any(|m| app.node_of[m].is_some() && app.keys[m] != app.joined_key[m]);
        let mut choices = vec![
            Choice::exact(PairAct::Token { multi: false }).weight(if waiting { 5 } else { 2 }),
            Choice::exact(PairAct::Token { multi: true }),
            Choice::exact(PairAct::Pass { minutes: 16 }),
        ];
        // The three newest tokens: an older one is spent or lapsed by now.
        let recent = app.tokens.len().saturating_sub(3)..app.tokens.len();
        for m in 0..MACHINES {
            // A machine with a new key, its node revoked, joins again sooner.
            let fresh = app.node_of[m].is_some() && app.keys[m] != app.joined_key[m];
            for k in recent.clone() {
                choices.push(Choice::exact(PairAct::Join { m, k }).weight(if fresh { 5 } else { 2 }));
            }
            choices.push(Choice::exact(PairAct::Connect { m }).weight(2));
            if app.node_of[m].is_some() {
                choices.push(Choice::exact(PairAct::Revoke { m }).weight(3));
                choices.push(Choice::exact(PairAct::MoveTo { m }));
            }
            // A machine whose node was revoked makes a new key to pair again.
            if app.node_of[m].as_ref().and_then(|n| app.node_row(n)).is_some_and(|row| row.revoked) && app.keys[m] == app.joined_key[m] {
                choices.push(Choice::exact(PairAct::NewKey { m }).weight(4));
            }
        }
        for k in recent {
            choices.push(Choice::exact(PairAct::RevokeToken { k }));
        }
        choices
    }

    fn act(&self, w: &mut World<'_, PairState>, action: PairAct) -> Result<(), Failure> {
        w.send(PAIR_HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, PairState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: PairAct = sent.decode()?;
        let r: PairReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        w.state.reached.retain(|(at, _)| *at == step);
        let tokens = w.app::<PairApp>(PAIR_HOST).tokens.clone();
        for line in &r.lines {
            if r.revoked.contains(line) {
                return fail("revoked-node-disconnected", format!("{line} was revoked, but its line is still open"));
            }
        }
        match action {
            PairAct::Join { k, .. } => {
                let token = tokens[k].clone();
                let key = r.key.expect("a join names its key");
                let uses = w.state.joins.get(&k).copied().unwrap_or(0);
                let most = if token.multi { MULTI_USES } else { 1 };
                if r.ok {
                    if uses + 1 > most {
                        return fail("pairing-one-winner", format!("token {k} let in {} machines; it allows {most}", uses + 1));
                    }
                    if token.revoked || r.now_ms > token.made_ms + token.lasts {
                        return fail("pairing-token-live", format!("token {k} (revoked {}, made at {}, lasting {}) let a machine in at {}", token.revoked, token.made_ms, token.lasts, r.now_ms));
                    }
                    if !w.state.keys.insert(key) {
                        return fail("pairing-key-unique", format!("key {key:x} was paired twice"));
                    }
                    if r.repaired {
                        w.state.reached.push((step, "re-paired"));
                    }
                    *w.state.joins.entry(k).or_default() += 1;
                } else if uses >= most && !token.revoked {
                    w.state.reached.push((step, "second-redeemer-refused"));
                } else if token.revoked {
                    w.state.reached.push((step, "revoked-token-refused"));
                } else if r.now_ms > token.made_ms + token.lasts {
                    w.state.reached.push((step, "lapsed-refused"));
                }
            }
            PairAct::Revoke { .. } if r.dropped > 0 => w.state.reached.push((step, "line-dropped")),
            PairAct::MoveTo { .. } => {
                let revoked = r.node.as_ref().is_some_and(|n| r.revoked.contains(n));
                if revoked && r.ok {
                    return fail("move-to-revoked-refused", format!("the hub's move was pointed at {:?}, which is revoked", r.node));
                }
                if !revoked && !r.ok {
                    return fail("move-to-revoked-refused", format!("the hub's move to {:?}, a live node, was refused", r.node));
                }
                w.state.reached.push((step, if revoked { "move-to-revoked-refused" } else { "move-to-node-taken" }));
            }
            _ => {}
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, PairState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(app: &mut MoveApp, actions: &[MoveAct]) -> Vec<Result<MoveReply, Failure>> {
        actions.iter().map(|a| app.apply(*a)).collect()
    }

    /// The whole move with nothing crashing: the copy that moved holds
    /// every acked write, and the slot falls due once, there.
    #[test]
    fn a_move_with_no_crash_keeps_writes_and_fires_each_slot_once() {
        let mut app = move_scene(false).expect("the scene");
        use MoveAct::*;
        let out = run(&mut app, &[Write { side: Side::Old }, Start, Export, Export, Write { side: Side::Old }, Export, Export, MoveIn]);
        let replies: Vec<MoveReply> = out.into_iter().map(|r| r.expect("no failure")).collect();
        assert!(!replies[4].ok, "frozen: the write is refused");
        assert!(replies[7].moved_in && replies[7].missing.is_empty(), "{:?}", replies[7]);
        let out = run(&mut app, &[Export, Pass { minutes: 11 }, Tick { side: Side::Old }, Export, Tick { side: Side::New }]);
        let replies: Vec<MoveReply> = out.into_iter().map(|r| r.expect("no failure")).collect();
        assert_eq!(app.phase, Phase::Done);
        assert!(replies[2].ok && replies[2].fired.is_empty(), "a straggler tick on the demoted copy fires nothing: {:?}", replies[2]);
        assert_eq!(replies[4].fired.len(), 1, "the hub that moved fires the slot");
    }

    /// The planted bug's two signals: a write the unfrozen hub acks after
    /// its copy is a revision past the copy's (at the ack), and missing
    /// from the hub that moved (at the move-in).
    #[test]
    fn an_unfrozen_export_loses_the_write_it_acked() {
        let mut app = move_scene(true).expect("the scene");
        use MoveAct::*;
        for a in [Start, Export, Export] {
            app.apply(a).expect("no failure");
        }
        let r = app.apply(Write { side: Side::Old }).expect("no failure");
        let (rev, copy) = r.cursor_leak.expect("a revision past the copy's");
        assert!(rev > copy, "{rev} > {copy}");
        app.apply(Export).expect("no failure");
        app.apply(Export).expect("no failure");
        let r = app.apply(MoveIn).expect("no failure");
        assert!(r.moved_in && r.missing == vec!["w1".to_owned()], "{r:?}");
    }

    /// Review 1 P2-1/P2-2: the worker's lease lapses while the copy is
    /// made; the tick that still lands on the demoted copy lapses it there
    /// too, and the routines task still hears it. The `on` routine runs once,
    /// on the hub that moved (on `28b2b0e` the demoted copy ran it too and
    /// `epoch-fenced` failed).
    #[test]
    fn a_lease_lapsing_in_the_move_sets_its_routine_off_once() {
        let mut app = move_scene(false).expect("the scene");
        use MoveAct::*;
        for a in [Start, Export, Export, Pass { minutes: 11 }, Export, Export, MoveIn, Export] {
            let r = app.apply(a).expect("no failure");
            assert!(r.ok, "{a:?}: {r:?}");
        }
        assert_eq!(app.phase, Phase::Thawed);
        let straggler = app.apply(Tick { side: Side::Old }).expect("the demoted copy acts on nothing");
        assert!(straggler.due_on_old && straggler.on_fired.is_none() && straggler.fired.is_empty(), "{straggler:?}");
        let lapsed = app.item_on(Side::Old).expect("the task").claim.is_none();
        assert!(lapsed, "the straggler tick still lapsed the lease on the demoted copy");
        let moved = app.apply(Tick { side: Side::New }).expect("no failure");
        assert_eq!(moved.on_fired, Some(Side::New), "{moved:?}");
        assert_eq!(moved.fired.len(), 1, "the clock's slot fires there too");
    }

    /// TEAR-W8 finding F2, fixed in TEAR-W8-FU1 (it was
    /// `gap_f2_a_crash_between_placing_the_copy_and_demotion_leaves_two_hubs`):
    /// the hub left is demoted before its copy is put in place, so a crash at
    /// either point leaves one hub. Before the demotion: nothing is in place
    /// for the new machine, and the hub left starts again as the hub (its
    /// staged copy let go). Between the demotion and the copy being put in
    /// place: the hub left starts again demoted, runs nothing, and puts the
    /// copy in place; the new machine takes it and is the only hub.
    #[test]
    fn a_crash_on_either_side_of_the_demotion_leaves_one_hub() {
        use MoveAct::*;
        // Before `hub.demoted`.
        let mut app = move_scene(false).expect("the scene");
        for a in [Start, Export] {
            app.apply(a).expect("no failure");
        }
        app.crash.arm(EXPORT_COPIED);
        let r = app.apply(Export).expect("no failure");
        assert_eq!(r.crashed, Some(Side::Old));
        assert!(!app.placed && !app.staging.exists(), "nothing the new machine could take");
        assert!(!app.apply(MoveIn).expect("no failure").ok, "no move-in without a copy in place");
        app.apply(Restart { side: Side::Old }).expect("no failure");
        assert!(!app.old.demoted() && app.old.ticking && app.phase == Phase::Moving, "the hub left is still the hub");
        app.apply(Pass { minutes: 11 }).expect("no failure");
        // Its tick still runs (paused for the copy, it is still the hub) and
        // what it fires is by the old epoch, the hub's: no fence is broken.
        let ticked = app.apply(Tick { side: Side::Old }).expect("the one hub acts");
        assert!(ticked.ok && !ticked.two_live, "{ticked:?}");

        // Between `hub.demoted` and the copy being put in place.
        let mut app = move_scene(false).expect("the scene");
        for a in [Start, Export, Export] {
            app.apply(a).expect("no failure");
        }
        app.crash.arm(EXPORT_DEMOTED);
        let r = app.apply(Export).expect("no failure");
        assert_eq!(r.crashed, Some(Side::Old));
        assert!(!app.placed && app.staging.exists(), "the staged copy is kept, named by its marker");
        assert!(!app.apply(MoveIn).expect("no failure").ok, "nothing in place yet");
        let r = app.apply(Restart { side: Side::Old }).expect("no failure");
        assert!(r.placed_at_start && app.placed, "its start puts the copy in place: {r:?}");
        assert!(app.old.demoted() && !app.old.ticking, "the hub left runs nothing");
        let r = app.apply(MoveIn).expect("no failure");
        assert!(r.moved_in && r.missing.is_empty(), "{r:?}");
        app.apply(Pass { minutes: 11 }).expect("no failure");
        let old = app.apply(Tick { side: Side::Old }).expect("no failure");
        assert!(!old.ok && old.fired.is_empty(), "the hub left never ticks: {old:?}");
        let new = app.apply(Tick { side: Side::New }).expect("no failure");
        assert_eq!(new.fired.len(), 1, "the one hub fires the slot: {new:?}");
        assert!(!new.two_live);

        // After the copy is in place, before the thaw.
        let mut app = move_scene(false).expect("the scene");
        for a in [Start, Export, Export, Export] {
            app.apply(a).expect("no failure");
        }
        app.crash.arm(EXPORT_PLACED);
        let r = app.apply(Export).expect("no failure");
        assert_eq!(r.crashed, Some(Side::Old));
        assert!(app.placed);
        app.apply(Restart { side: Side::Old }).expect("no failure");
        assert!(app.old.demoted() && !app.old.ticking && app.phase == Phase::Done);
        assert!(app.apply(MoveIn).expect("no failure").moved_in);
    }

    /// TEAR-W8 finding F3, fixed in TEAR-W8-FU1 (it was
    /// `gap_f3_a_crash_after_hub_moved_refuses_every_later_start`): a crash
    /// on the new machine after `hub.moved` is in its record and before its
    /// `move.json` is removed. Its next start shows the token again, finds
    /// the move done, spends nothing, and runs: the hub that moved is the
    /// hub, with every write the hub left acked.
    #[test]
    fn a_crash_after_hub_moved_starts_again_as_the_hub() {
        let mut app = move_scene(false).expect("the scene");
        use MoveAct::*;
        for a in [Write { side: Side::Old }, Start, Export, Export, Export, Export, Export, Export] {
            app.apply(a).expect("no failure");
        }
        assert!(app.old.demoted() && app.phase == Phase::Done);
        app.crash.arm(MOVEIN_MOVED);
        let r = app.apply(MoveIn).expect("no failure");
        assert_eq!(r.crashed, Some(Side::New));
        let ws = SqliteStore::open(&app.new.path).expect("the copy").find::<Workspace>(WORKSPACE_KEY).unwrap();
        assert!(hub_move_already_done(ws.as_ref(), Some(&digest_of(MOVE_TOKEN))), "the move is done in its record");
        assert_eq!(hub_move_refused(ws.as_ref(), "", Some(&digest_of(MOVE_TOKEN)), app.now), None, "the token shown again is let through");
        let r = app.apply(Restart { side: Side::New }).expect("no failure");
        assert!(r.found_done && r.moved_in && r.missing.is_empty(), "{r:?}");
        assert!(app.moved && app.new.ticking);
        let uses = app.new.workspace().unwrap().enrollments.iter().find(|e| e.kind == EnrollKind::HubMove).unwrap().uses;
        assert_eq!(uses, 1, "the token is spent once");
        app.apply(Pass { minutes: 11 }).expect("no failure");
        let new = app.apply(Tick { side: Side::New }).expect("the hub that moved runs");
        assert_eq!(new.fired.len(), 1, "{new:?}");
        assert!(app.apply(Write { side: Side::New }).expect("no failure").acked.is_some());
    }
}
