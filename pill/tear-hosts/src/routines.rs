//! `routine-scheduler`: one routine on a clock runs a script, against the
//! real record (`pill/crates/record/src/reduce/routine.rs`), while the hub's
//! machine sleeps and wakes, the hub crashes between the record's fire and
//! the script reaching its node, the node answers late, and the member
//! edits, turns off and turns on the routine.
//!
//! The record decides every fire: the hub's tick (`store.tick`) runs
//! `fire_due_routines`, which advances the routine's `next_at` in the same
//! change as the run it starts, so a `(routine, scheduled instant)` is
//! claimed durably once. This host plays the hub's routines task
//! (`pill/crates/hub/src/routines.rs`, which tear-hosts cannot link): a run
//! the record says is due (`routine.script_due`) is sent to the node, which
//! runs it at once and says how it ended when asked (`NodeAnswers`); a hub
//! that restarts sends nothing it finds left running again ("a script run
//! twice would do what it does twice"): it waits [`RECOVERY_GRACE`] for the
//! node's word, then fails the run (`RECOVERY_GRACE_MS` there).
//!
//! What must hold, every step:
//!
//! - a scheduled instant fires at most once, across restarts
//!   (`routine-slot-fires-once`), and a script a run sent runs at most once
//!   on its node (`routine-script-runs-once`);
//! - a tick fires at most once, never while a run goes
//!   (`routine-no-overlap`), never for a routine that is off
//!   (`routine-off-never-fires`), and leaves no slot due behind it: after
//!   any sleep, one catch-up and no storm (`routine-no-catch-up-storm`);
//! - a routine that is on, free and due fires on the tick
//!   (`routine-due-fires`), and its next slot is on its grid: the first one
//!   after now, at most an interval away (`routine-next-on-grid`);
//! - an edit lands only between runs (`routine-edit-not-mid-run`);
//! - every fire is an obligation the record resolves exactly once, and the
//!   open one is the routine's running run (`routine-run-accounted`, with
//!   the kit's `ObligationLedger`).
//!
//! The wall clock and the hub's awake time are kept apart
//! ([`VirtualClock`]): the record reads the wall, as the hub's clock does.
//!
//! Planted bug `recovered-script-resent`: the restarted hub sends the
//! scripts it finds left running to their node again, so a script that had
//! run before the crash runs twice. `routine-script-runs-once` catches it.

use std::collections::BTreeMap;

use pill_proto::command::*;
use pill_proto::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use crate::sim::{CrashInjector, ObligationLedger, Resolution, VirtualClock, Violation};
use crate::world::{made, Rec, MINUTE, START};

pub const BUG: &str = "recovered-script-resent";
const HOST: &str = "hub";
/// The routine's interval when the trial starts, in minutes.
const INTERVAL: u32 = 10;
/// How long a restarted hub waits for the node's word on what it left
/// running (the hub's `RECOVERY_GRACE_MS`).
const RECOVERY_GRACE: Millis = 10_000;
/// Where the trial's crash points wait.
const DUE_COMMITTED: &str = "routine:due-committed";
const SCRIPT_SENT: &str = "routine:script-sent";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CrashAt {
    /// After the tick's fire is committed, before the hub sends the script.
    DueCommitted,
    /// After the node took the script and ran it, before the hub kept it as
    /// sent.
    ScriptSent,
}

impl CrashAt {
    fn boundary(self) -> &'static str {
        match self {
            CrashAt::DueCommitted => DUE_COMMITTED,
            CrashAt::ScriptSent => SCRIPT_SENT,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum RoutineAct {
    /// The hub's machine is awake while `minutes` pass (no tick yet).
    Awake { minutes: u32 },
    /// The machine sleeps `minutes` (its lid closed): only the wall clock
    /// moves, and nothing ticks until it wakes.
    Sleep { minutes: u32 },
    /// The hub's tick, then its routines task sends what came due.
    Tick,
    /// The hub will crash at the next hit of a boundary.
    Arm { at: CrashAt },
    /// The node says how the script it holds ended.
    NodeAnswers { ok: bool },
    /// The member sets the routine's interval.
    Edit { minutes: u32 },
    TurnOff,
    TurnOn,
}

/// The routine as the record holds it, in the trial's own names.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RoutineView {
    pub on: bool,
    /// Its interval, in ms.
    pub interval: Millis,
    /// Its next slot, in ms since the trial began.
    pub next_ms: Option<Millis>,
    /// The run that goes now, by its name.
    pub running: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct RoutineReply {
    pub ok: bool,
    /// The record's time when the action was taken, since the trial began.
    pub now_ms: Millis,
    pub before: Option<RoutineView>,
    pub after: Option<RoutineView>,
    /// Runs the tick fired, each with the slot it fired for (ms since the
    /// trial began).
    pub fired: Vec<(String, Millis)>,
    /// Runs the node ran during this action (a script reaching it).
    pub executed: Vec<String>,
    /// Runs the record ended during this action, each `ok` or not.
    pub ended: Vec<(String, bool)>,
    /// The hub crashed during this action (and restarted).
    pub crashed: bool,
    /// The machine slept since the previous tick.
    pub slept: bool,
    /// What the hub failed after its recovery grace, and what the node
    /// answered for a run the hub recovered.
    pub recovered_failed: usize,
    pub recovered_answered: usize,
}

pub struct RoutineApp {
    rec: Rec,
    clock: VirtualClock,
    routine: RoutineId,
    /// Runs by the order the trial first saw them (`r1`, `r2`, …).
    runs: Vec<RunId>,
    /// What the hub's routines task holds in memory (lost in a crash): the
    /// run sent and waited on, and runs a stopped hub left running.
    in_flight: Option<RunId>,
    recovered: Vec<RunId>,
    recovered_until: Millis,
    /// What the node holds: runs it ran, whose end it has not said.
    node_holds: Vec<(RunId, bool)>,
    crash: CrashInjector,
    slept_since_tick: bool,
    /// Runs the record has not ended yet, as last seen.
    open_runs: Vec<RunId>,
    bug: bool,
}

impl RoutineApp {
    fn routine_row(&self) -> Option<Routine> {
        self.rec.store.find::<Routine>(self.routine.as_str()).ok().flatten()
    }

    fn view(&self) -> Option<RoutineView> {
        let row = self.routine_row()?;
        let interval = match row.when {
            RoutineWhen::Every { interval } => interval,
            _ => 0,
        };
        Some(RoutineView {
            on: matches!(row.state, RoutineState::On | RoutineState::Test),
            interval,
            next_ms: row.next_at.map(|at| at - START),
            running: row.running.as_ref().and_then(|open| self.known(&open.run)),
        })
    }

    fn run_row(&self, run: &RunId) -> Option<Run> {
        self.rec.store.find::<Run>(run.as_str()).ok().flatten()
    }

    fn member_send(&mut self, command: Command) -> bool {
        let actor = self.rec.member();
        self.rec.send(actor, command).is_ok()
    }

    /// The hub process dies and starts again: what it held in memory is
    /// gone, and what the record says is left running it waits on, never
    /// sending it again (but under the planted bug).
    fn restart(&mut self, reply: &mut RoutineReply) {
        reply.crashed = true;
        self.in_flight = None;
        self.recovered.clear();
        let left = self.routine_row().and_then(|row| row.running).filter(|open| open.stage == Some(RunStage::Script)).map(|open| open.run);
        if let Some(run) = left.filter(|run| self.run_row(run).is_some_and(|r| r.ended.is_none())) {
            if self.bug {
                // Sent again: the node runs it again.
                self.execute(&run, reply);
                self.in_flight = Some(run);
            } else {
                self.recovered.push(run);
            }
        }
        self.recovered_until = self.rec.now + RECOVERY_GRACE;
    }

    /// The node takes a script and runs it at once; it says how it ended
    /// when asked.
    fn execute(&mut self, run: &RunId, reply: &mut RoutineReply) {
        reply.executed.push(self.name(run));
        self.node_holds.push((run.clone(), true));
    }

    fn finish(&mut self, run: &RunId, ok: bool, error: Option<String>) -> bool {
        let finished = RoutineScriptFinished {
            run: run.clone(),
            exit_code: if ok { Some(0) } else if error.is_some() { None } else { Some(1) },
            timed_out: false,
            duration_ms: 1_000,
            summary: None,
            error,
            node: None,
            infra: false,
        };
        self.rec.hub(Command::HubRoutineScriptFinished(finished)).is_ok()
    }

    fn tick(&mut self, reply: &mut RoutineReply) -> Result<(), Failure> {
        reply.slept = std::mem::take(&mut self.slept_since_tick);
        // What a stopped hub left running, unheard of past the grace: failed,
        // never run again.
        if self.rec.now >= self.recovered_until && !self.recovered.is_empty() {
            for run in std::mem::take(&mut self.recovered) {
                self.finish(&run, false, Some("the hub restarted while its script was running, and its node never said how it ended: it is not run again".into()));
                reply.recovered_failed += 1;
            }
        }
        // The slot the record fires, if it fires: its `next_at` now.
        let slot = self.routine_row().and_then(|row| row.next_at).map(|at| at - START);
        let events = self.rec.tick().map_err(|e| Failure::assert("hub-tick", e))?;
        let due: Vec<RunId> = events
            .iter()
            .filter(|e| e.kind == EventKind::RoutineScriptDue && e.detail["routine"].as_str() == Some(self.routine.as_str()))
            .filter_map(|e| e.detail["run"].as_str().and_then(|run| run.parse().ok()))
            .collect();
        for run in &due {
            let name = self.name(run);
            reply.fired.push((name, slot.unwrap_or(-1)));
            self.open_runs.push(run.clone());
        }
        if self.crash.check(DUE_COMMITTED) {
            self.restart(reply);
            return Ok(());
        }
        for run in due {
            self.execute(&run, reply);
            if self.crash.check(SCRIPT_SENT) {
                self.restart(reply);
                return Ok(());
            }
            self.in_flight = Some(run);
        }
        Ok(())
    }

    fn apply(&mut self, action: RoutineAct) -> Result<RoutineReply, Failure> {
        let mut reply = RoutineReply { ok: true, now_ms: self.rec.now - START, before: self.view(), ..Default::default() };
        match action {
            RoutineAct::Awake { minutes } => {
                let by = Millis::from(minutes) * MINUTE;
                self.clock.advance(by as u64);
                self.rec.pass(by);
            }
            RoutineAct::Sleep { minutes } => {
                let by = Millis::from(minutes) * MINUTE;
                self.clock.sleep(by as u64);
                self.rec.pass(by);
                self.slept_since_tick = true;
            }
            RoutineAct::Tick => self.tick(&mut reply)?,
            RoutineAct::Arm { at } => self.crash.arm(at.boundary()),
            RoutineAct::NodeAnswers { ok } => {
                if self.node_holds.is_empty() {
                    reply.ok = false;
                } else {
                    let (run, _) = self.node_holds.remove(0);
                    let recovered = self.recovered.iter().position(|r| r == &run);
                    reply.ok = self.finish(&run, ok, None);
                    if let Some(at) = recovered {
                        self.recovered.remove(at);
                        reply.recovered_answered += 1;
                    }
                    if self.in_flight.as_ref() == Some(&run) {
                        self.in_flight = None;
                    }
                }
            }
            RoutineAct::Edit { minutes } => {
                let mut update = RoutineUpdate { routine: self.routine.clone(), name: None, note: None, reads: None, when: None, does: None, settings: None, gate: None };
                update.when = Some(RoutineWhen::Every { interval: Millis::from(minutes) * MINUTE });
                reply.ok = self.member_send(Command::RoutineUpdate(update));
            }
            RoutineAct::TurnOff => reply.ok = self.member_send(Command::RoutineTurnOff(OnRoutine { routine: self.routine.clone() })),
            RoutineAct::TurnOn => reply.ok = self.member_send(Command::RoutineTurnOn(OnRoutine { routine: self.routine.clone() })),
        }
        // Runs the record ended since the last look (answered, cut, failed).
        let mut still = Vec::new();
        for run in std::mem::take(&mut self.open_runs) {
            match self.run_row(&run) {
                Some(row) if row.ended.is_some() => {
                    reply.ended.push((self.name(&run), row.result == Some(RunResult::Ok)));
                    if self.in_flight.as_ref() == Some(&run) {
                        self.in_flight = None;
                    }
                }
                _ => still.push(run),
            }
        }
        self.open_runs = still;
        reply.after = self.view();
        Ok(reply)
    }

    /// A run's short name, given the first time it is seen.
    fn name(&mut self, run: &RunId) -> String {
        if !self.runs.contains(run) {
            self.runs.push(run.clone());
        }
        self.known(run).expect("named above")
    }

    fn known(&self, run: &RunId) -> Option<String> {
        self.runs.iter().position(|r| r == run).map(|at| format!("r{}", at + 1))
    }
}

pub struct RoutineHost;

/// A workspace routine that runs a script on the hub every `INTERVAL`
/// minutes, on from the trial's start.
fn scene(bug: bool) -> Result<RoutineApp, String> {
    let mut rec = Rec::new()?;
    let create = RoutineCreate {
        id: None,
        scope: Scope::Workspace,
        name: "Backups".into(),
        note: String::new(),
        reads: None,
        when: RoutineWhen::Every { interval: Millis::from(INTERVAL) * MINUTE },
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
    };
    let applied = rec.ok(rec.member(), Command::RoutineCreate(create))?;
    let routine: RoutineId = made(&applied)?;
    let clock = VirtualClock::from_millis(rec.now);
    Ok(RoutineApp {
        rec,
        clock,
        routine,
        runs: Vec::new(),
        in_flight: None,
        recovered: Vec::new(),
        recovered_until: 0,
        node_holds: Vec::new(),
        crash: CrashInjector::new(),
        slept_since_tick: false,
        open_runs: Vec::new(),
        bug,
    })
}

impl Host for RoutineHost {
    type App = RoutineApp;
    type Action = RoutineAct;
    type Reply = RoutineReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<RoutineApp, Failure> {
        scene(ctx.bug.as_deref() == Some(BUG)).map_err(|e| Failure::assert("scene", e))
    }

    fn act(&self, app: &mut RoutineApp, action: RoutineAct, _ctx: &HostCtx) -> Result<RoutineReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &RoutineApp, _ctx: &HostCtx) -> Option<Value> {
        Some(serde_json::json!({
            "routine": app.view(),
            "now_ms": app.rec.now - START,
            "active_ms": app.clock.active_elapsed(),
            "slept_ms": app.clock.slept_ms(),
            "in_flight": app.in_flight.as_ref().and_then(|r| app.known(r)),
            "recovered": app.recovered.iter().filter_map(|r| app.known(r)).collect::<Vec<_>>(),
            "node_holds": app.node_holds.iter().filter_map(|(r, _)| app.known(r)).collect::<Vec<_>>(),
            "crashes": app.crash.crashes(),
            "armed": app.crash.armed(),
        }))
    }
}

/// What the test keeps across the trial: every slot fired, every script
/// run, and each fire as an obligation the record must resolve.
#[derive(Clone, Debug, Default, Serialize)]
pub struct SchedState {
    /// Slot (ms since the trial began) → the run that fired it.
    slots: BTreeMap<Millis, String>,
    /// Run → how many times its script ran on the node.
    executions: BTreeMap<String, u32>,
    ledger: ObligationLedger<String>,
    reached: Vec<(usize, &'static str)>,
}

/// The paths a campaign should reach, with floors from 12 seeds
/// (`tear-cover-calibrate.mjs`, held on seeds 13..24). `overlap-missed`
/// (5%..8.5%) is collected but holds no floor.
const COVER: [(&str, f64); 7] = [("fired", 60.0), ("crashed", 51.0), ("catch-up-after-sleep", 32.0), ("edit-refused-mid-run", 15.0), ("off-ticked", 21.0), ("recovered-failed", 11.0), ("recovered-answered", 3.0)];

fn fail(name: &str, message: String) -> Result<(), Failure> {
    Err(Failure::assert(name, message))
}

pub struct RoutineTest;

impl Test for RoutineTest {
    type State = SchedState;
    type Action = RoutineAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "routine-scheduler".to_owned(),
            description: Some("A routine on a clock runs a script while the machine sleeps, the hub crashes mid-fire and the member edits it: each slot fires once, scripts never rerun, no catch-up storm".to_owned()),
            max_steps: Some(16),
            bug: Some(BUG.to_owned()),
            services: None,
            hosts: vec![HOST.to_owned()],
            concurrency: None,
            allow_pending: None,
            processes: None,
            cover: Some(COVER.iter().map(|(label, floor)| CoverRequirement { label: (*label).to_owned(), min_percent: *floor }).collect()),
        }
    }

    fn hosts(&self) -> Hosts {
        Hosts::new().host(HOST, RoutineHost)
    }

    fn state(&self) -> SchedState {
        SchedState::default()
    }

    fn choices(&self, w: &World<'_, SchedState>) -> Vec<Choice<RoutineAct>> {
        let app = w.app::<RoutineApp>(HOST);
        let mut choices = vec![
            Choice::exact(RoutineAct::Tick).weight(5),
            Choice::exact(RoutineAct::Awake { minutes: 4 }).weight(2),
            Choice::exact(RoutineAct::Awake { minutes: 11 }).weight(3),
            Choice::exact(RoutineAct::Sleep { minutes: 45 }),
            Choice::exact(RoutineAct::Sleep { minutes: 300 }),
            Choice::exact(RoutineAct::Edit { minutes: 3 }),
            Choice::exact(RoutineAct::Edit { minutes: 10 }),
            Choice::exact(RoutineAct::TurnOff),
            Choice::exact(RoutineAct::TurnOn).weight(2),
        ];
        if app.crash.armed().is_empty() {
            choices.push(Choice::exact(RoutineAct::Arm { at: CrashAt::DueCommitted }));
            choices.push(Choice::exact(RoutineAct::Arm { at: CrashAt::ScriptSent }).weight(2));
        }
        if !app.node_holds.is_empty() {
            choices.push(Choice::exact(RoutineAct::NodeAnswers { ok: true }));
            choices.push(Choice::exact(RoutineAct::NodeAnswers { ok: false }));
        }
        choices
    }

    fn act(&self, w: &mut World<'_, SchedState>, action: RoutineAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, SchedState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: RoutineAct = sent.decode()?;
        let r: RoutineReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        w.state.reached.retain(|(at, _)| *at == step);
        let now = r.now_ms;
        // Every script the node ran, counted per run.
        for run in &r.executed {
            let n = w.state.executions.entry(run.clone()).or_default();
            *n += 1;
            if *n > 1 {
                return fail("routine-script-runs-once", format!("{run}'s script ran {n} times on its node (a restarted hub sent it again)"));
            }
        }
        if r.crashed {
            w.state.reached.push((step, "crashed"));
        }
        if r.recovered_failed > 0 {
            w.state.reached.push((step, "recovered-failed"));
        }
        if r.recovered_answered > 0 {
            w.state.reached.push((step, "recovered-answered"));
        }
        match action {
            RoutineAct::Tick => {
                let before = r.before.clone().ok_or_else(|| Failure::assert("routine-kept", "the routine is gone".to_owned()))?;
                // The run going when the tick began, unless the tick ended it
                // first (cut, or failed after a restart's grace).
                let going = before.running.clone().filter(|run| !r.ended.iter().any(|(ended, _)| ended == run));
                if r.fired.len() > 1 {
                    return fail("routine-no-catch-up-storm", format!("one tick fired {} runs: {:?}", r.fired.len(), r.fired));
                }
                if let Some((run, slot)) = r.fired.first() {
                    if !before.on {
                        return fail("routine-off-never-fires", format!("{run} fired for a routine that is off"));
                    }
                    if let Some(going) = &going {
                        return fail("routine-no-overlap", format!("{run} fired while {going} still goes"));
                    }
                    if *slot < 0 || *slot > now {
                        return fail("routine-slot-fires-once", format!("{run} fired for slot {slot}, not yet due at {now}"));
                    }
                    if let Some(first) = w.state.slots.insert(*slot, run.clone()) {
                        return fail("routine-slot-fires-once", format!("slot {slot} fired twice: {first}, then {run}"));
                    }
                    w.state.ledger.open(run.clone(), "routine-run").map_err(|v| v.failure())?;
                    w.state.reached.push((step, "fired"));
                    if r.slept && now - slot >= before.interval {
                        w.state.reached.push((step, "catch-up-after-sleep"));
                    }
                    // Its next slot: the first on its grid after now.
                    let after = r.after.clone().ok_or_else(|| Failure::assert("routine-kept", "the routine is gone".to_owned()))?;
                    if after.on {
                        match after.next_ms {
                            Some(next) if next > now && next - now <= before.interval && (next - slot) % before.interval == 0 => {}
                            other => return fail("routine-next-on-grid", format!("{run} fired for slot {slot} at {now} every {} ms; its next slot is {other:?}", before.interval)),
                        }
                    }
                } else {
                    let due = before.next_ms.is_some_and(|next| next <= now);
                    // Its third failure in a row (a recovered run failed or
                    // a stalled one cut in this very tick) turns it off and
                    // asks (`ROUTINE_FAILURES_ASK`): only one still on owes
                    // the fire.
                    let still_on = r.after.as_ref().is_some_and(|after| after.on);
                    if before.on && still_on && due && going.is_none() {
                        return fail("routine-due-fires", format!("a free routine due at {:?} did not fire at {now}", before.next_ms));
                    }
                    if due && going.is_some() {
                        w.state.reached.push((step, "overlap-missed"));
                    }
                    if !before.on {
                        w.state.reached.push((step, "off-ticked"));
                    }
                }
                if let Some(after) = &r.after {
                    if after.on && after.next_ms.is_some_and(|next| next <= now) {
                        return fail("routine-no-catch-up-storm", format!("after the tick at {now} the slot {:?} is still due: the next tick fires again", after.next_ms));
                    }
                }
            }
            RoutineAct::Edit { .. } => {
                let mid_run = r.before.as_ref().is_some_and(|b| b.running.is_some());
                if r.ok && mid_run {
                    return fail("routine-edit-not-mid-run", format!("the routine was edited while {:?} goes", r.before.and_then(|b| b.running)));
                }
                if !r.ok && mid_run {
                    w.state.reached.push((step, "edit-refused-mid-run"));
                }
            }
            _ => {}
        }
        // Each run the record ended: its obligation resolved, once.
        for (run, ok) in &r.ended {
            let how = if *ok { Resolution::Completed } else { Resolution::Voided };
            w.state.ledger.resolve(run.clone(), how).map_err(|v| v.failure())?;
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, SchedState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        let app = w.app::<RoutineApp>(HOST);
        let running = app.view().and_then(|v| v.running);
        let open = w.state.ledger.open_keys();
        let expected: Vec<String> = running.into_iter().collect();
        if open != expected {
            return fail("routine-run-accounted", format!("fires still owed {open:?}, but the record's running run is {expected:?}"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tear_pbt::prelude::*;

    /// The real record's next-fire arithmetic, over small intervals and
    /// gaps: a routine every `i` minutes, ticked `gap` minutes after its
    /// slot came due (asleep or not, the record reads only the wall), fires
    /// once for that slot and next runs at `slot + (⌊gap / i⌋ + 1) · i`: the
    /// first slot on its grid after now. Missed slots are not caught up.
    #[test]
    fn next_fire_is_the_first_grid_slot_after_now() {
        property((gens::i64_range(1..=6), gens::i64_range(0..=40)), |cx, (i, gap)| {
            cx.collect(if gap == 0 { "on-time" } else if gap < i { "within-one" } else { "missed-slots" });
            let mut app = scene(false).expect("the scene");
            let mut update = RoutineUpdate { routine: app.routine.clone(), name: None, note: None, reads: None, when: None, does: None, settings: None, gate: None };
            update.when = Some(RoutineWhen::Every { interval: i * MINUTE });
            assert!(app.member_send(Command::RoutineUpdate(update)), "an interval of {i} minutes is taken");
            let due = app.routine_row().and_then(|r| r.next_at).expect("a routine on a clock has a next slot");
            app.rec.now = due + gap * MINUTE;
            let mut reply = RoutineReply::default();
            app.tick(&mut reply).expect("the tick");
            assert_eq!(reply.fired.len(), 1, "one fire for the due slot, whatever was missed");
            assert_eq!(reply.fired[0].1, due - START);
            let next = app.routine_row().and_then(|r| r.next_at).expect("a next slot");
            assert_eq!(next, due + (gap / i + 1) * i * MINUTE, "interval {i}, gap {gap}");
            assert!(next > app.rec.now && next - app.rec.now <= i * MINUTE);
        })
        .cover("missed-slots", 20.0)
        .seed(20261219)
        .runs(100)
        .failure_dir("none")
        .check();
    }

    // ---- `At` schedules across zones and their clock changes (Review 1
    // P2-4). The oracle shares nothing with the record: each zone's offset
    // is its DST rule written out by hand (2027), and the next slot is
    // found by scanning UTC minutes one by one.

    /// Days since 1970-01-01 of a proleptic Gregorian date.
    fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
        let y = if m <= 2 { y - 1 } else { y };
        let era = y.div_euclid(400);
        let yoe = y - era * 400;
        let mp = (m + 9) % 12;
        let doy = (153 * mp + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146_097 + doe - 719_468
    }

    /// 0 for Sunday … 6 for Saturday.
    fn dow(days: i64) -> i64 {
        (days + 4).rem_euclid(7)
    }

    /// The day number of the `n`-th Sunday of a month (1-based).
    fn nth_sunday(y: i64, m: i64, n: i64) -> i64 {
        let first = days_from_civil(y, m, 1);
        first + (7 - dow(first)) % 7 + 7 * (n - 1)
    }

    /// The day number of the last Sunday of a month.
    fn last_sunday(y: i64, m: i64) -> i64 {
        let next = if m == 12 { days_from_civil(y + 1, 1, 1) } else { days_from_civil(y, m + 1, 1) };
        let last = next - 1;
        last - dow(last)
    }

    /// The zones the property runs in, by their database names.
    const ZONES: [&str; 5] = ["UTC", "Asia/Kolkata", "America/New_York", "Europe/London", "Australia/Sydney"];

    /// The year of a UTC minute (good for 1970..2100).
    fn year_of(minute: i64) -> i64 {
        let mut y = 1970 + minute / (1440 * 366);
        while days_from_civil(y + 1, 1, 1) * 1440 <= minute {
            y += 1;
        }
        y
    }

    /// Minutes the zone is ahead of UTC at a UTC minute, by its rule.
    fn offset(zone: usize, minute: i64) -> i64 {
        let y = year_of(minute);
        match zone {
            0 => 0,
            1 => 330,
            // Second Sunday of March 02:00 EST (07:00 UTC) to first Sunday of
            // November 02:00 EDT (06:00 UTC).
            2 => {
                let (on, off) = (nth_sunday(y, 3, 2) * 1440 + 7 * 60, nth_sunday(y, 11, 1) * 1440 + 6 * 60);
                if (on..off).contains(&minute) { -240 } else { -300 }
            }
            // Last Sundays of March and October, 01:00 UTC.
            3 => {
                let (on, off) = (last_sunday(y, 3) * 1440 + 60, last_sunday(y, 10) * 1440 + 60);
                if (on..off).contains(&minute) { 60 } else { 0 }
            }
            // Daylight time ends the first Sunday of April 03:00 AEDT (16:00
            // UTC the day before) and starts the first Sunday of October
            // 02:00 AEST (16:00 UTC the day before).
            _ => {
                let (std_from, dst_from) = (nth_sunday(y, 4, 1) * 1440 - 8 * 60, nth_sunday(y, 10, 1) * 1440 - 8 * 60);
                if (std_from..dst_from).contains(&minute) { 600 } else { 660 }
            }
        }
    }

    /// The offsets a zone ever uses.
    fn offsets(zone: usize) -> &'static [i64] {
        match zone {
            0 => &[0],
            1 => &[330],
            2 => &[-300, -240],
            3 => &[0, 60],
            _ => &[600, 660],
        }
    }

    const WEEK: [Weekday; 7] = [Weekday::Sun, Weekday::Mon, Weekday::Tue, Weekday::Wed, Weekday::Thu, Weekday::Fri, Weekday::Sat];

    /// The first UTC instant after `after` that is a local minute in `times`
    /// on one of `days` (every day when empty), counting a local minute the
    /// clocks go back over once, at its first instant: a brute-force scan.
    fn oracle(zone: usize, after: Millis, times: &[u32], days: &[Weekday]) -> Option<Millis> {
        let from = after.div_euclid(MINUTE) + 1;
        (from..from + 16 * 1440).find(|&u| {
            let o = offset(zone, u);
            let local = u + o;
            let minute_of_day = local.rem_euclid(1440) as u32;
            let day = WEEK[dow(local.div_euclid(1440)) as usize];
            // The same local minute, reached earlier under another offset.
            let repeated = offsets(zone).iter().any(|&other| other != o && local - other < u && offset(zone, local - other) == other);
            times.contains(&minute_of_day) && (days.is_empty() || days.contains(&day)) && !repeated
        })
        .map(|u| u * MINUTE)
    }

    /// Each zone's clock changes in 2027, as UTC minutes (none for UTC and
    /// Kolkata: any time serves them).
    fn changes(zone: usize) -> [i64; 2] {
        let y = 2027;
        match zone {
            2 => [nth_sunday(y, 3, 2) * 1440 + 7 * 60, nth_sunday(y, 11, 1) * 1440 + 6 * 60],
            3 => [last_sunday(y, 3) * 1440 + 60, last_sunday(y, 10) * 1440 + 60],
            4 => [nth_sunday(y, 4, 1) * 1440 - 8 * 60, nth_sunday(y, 10, 1) * 1440 - 8 * 60],
            _ => [days_from_civil(y, 3, 14) * 1440, days_from_civil(y, 11, 7) * 1440],
        }
    }

    /// The oracle's hand-written rules land on the published 2027 change
    /// dates and offsets (the minute before and the minute of each). They
    /// never consult the record's zone database: that is what they check.
    #[test]
    fn the_oracles_zone_rules_hold_at_their_changes() {
        // New York, 14 Mar 2027 07:00 UTC: EST before, EDT after; 7 Nov 2027
        // 06:00 UTC: EDT before, EST after.
        let ny = changes(2);
        assert_eq!((offset(2, ny[0] - 1), offset(2, ny[0])), (-300, -240));
        assert_eq!((offset(2, ny[1] - 1), offset(2, ny[1])), (-240, -300));
        assert_eq!(ny[0], days_from_civil(2027, 3, 14) * 1440 + 420);
        assert_eq!(ny[1], days_from_civil(2027, 11, 7) * 1440 + 360);
        let london = changes(3);
        assert_eq!(london[0], days_from_civil(2027, 3, 28) * 1440 + 60);
        assert_eq!(london[1], days_from_civil(2027, 10, 31) * 1440 + 60);
        let sydney = changes(4);
        assert_eq!(sydney[0], days_from_civil(2027, 4, 3) * 1440 + 16 * 60);
        assert_eq!(sydney[1], days_from_civil(2027, 10, 2) * 1440 + 16 * 60);
        assert_eq!(dow(days_from_civil(2026, 11, 17)), 2, "Tuesday 17 Nov 2026");
    }

    /// Whether the window `(from, to]` crosses a clock change of `zone` at
    /// which one of `times`, on one of `days`, is a local minute the clocks
    /// skip (`.0`, spring forward) or go back over (`.1`, fall back).
    fn dst_edges(zone: usize, from: Millis, to: Millis, times: &[u32], days: &[Weekday]) -> (bool, bool) {
        let (mut skipped, mut repeated) = (false, false);
        for change in changes(zone) {
            let (before, after) = (offset(zone, change - 1), offset(zone, change));
            if before == after {
                continue;
            }
            // A skipped time is crossed at the change; a repeated one is
            // first reached `before - after` minutes before it.
            let first = if after > before { change } else { change - (before - after) };
            if !(from < change * MINUTE && first * MINUTE <= to) {
                continue;
            }
            // Local minutes [change + before, change + after) never happen
            // when the clocks go forward; [change + after, change + before)
            // happen twice when they go back.
            let (lo, hi) = (change + before.min(after), change + before.max(after));
            let hit = (lo..hi).any(|local| times.contains(&(local.rem_euclid(1440) as u32)) && (days.is_empty() || days.contains(&WEEK[dow(local.div_euclid(1440)) as usize])));
            if hit && after > before {
                skipped = true;
            }
            if hit && after < before {
                repeated = true;
            }
        }
        (skipped, repeated)
    }

    /// The seed the `At` property runs with: `PILL_TEAR_PBT_SEED` when set
    /// (as its cover floors are calibrated, over seeds 1..12, and held, over
    /// 13..24), else the pinned one.
    fn at_seed() -> u64 {
        std::env::var("PILL_TEAR_PBT_SEED").ok().and_then(|s| s.parse().ok()).unwrap_or(20261219)
    }

    /// Floors from 12 seeds (`PILL_TEAR_PBT_SEED=1..12`, the lowest share
    /// less three binomial SDs at 200 runs, as `tear-cover-calibrate.mjs`
    /// sizes them), held on seeds 13..24: a slot the clocks skip, and one
    /// they go back over, crossed by the schedule in a run (Review 2 m5).
    const AT_COVER: [(&str, f64); 2] = [("dst-skipped", AT_SKIPPED_FLOOR), ("dst-repeated", AT_REPEATED_FLOOR)];
    /// Seeds 1..12: lowest share 17.5% (skipped) and 23.0% (repeated);
    /// seeds 13..24: lowest 21.0% and 22.0%, each over its floor.
    const AT_SKIPPED_FLOOR: f64 = 9.0;
    const AT_REPEATED_FLOOR: f64 = 14.0;

    /// The real record's next slot for an `At` routine, in five zones over
    /// their 2027 clock changes, is the oracle's: on its creation and after
    /// each fire. The fire is one per due slot, and the next slot is after
    /// now: a time the clocks skip is skipped, one they go back over runs
    /// once. Half the runs are drawn freely; the other half aim at a clock
    /// change (`change` 2: one that skips an hour, 3: one that repeats it)
    /// in a zone that has them: made 2 to 12 hours before it, every day, at
    /// a minute inside the hour the clocks skip or go back over. So the
    /// schedule crosses a skipped or repeated time in enough runs to hold a
    /// floor, while the oracle still checks every slot.
    #[test]
    fn at_schedules_follow_the_zone_across_clock_changes() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static RUNS: AtomicUsize = AtomicUsize::new(0);
        static SKIPPED: AtomicUsize = AtomicUsize::new(0);
        static REPEATED: AtomicUsize = AtomicUsize::new(0);
        const MENU: [u32; 10] = [0, 59, 60, 90, 120, 150, 179, 180, 600, 1439];
        let gens = (
            gens::i64_range(0..=4),
            gens::i64_range(0..=3),
            gens::i64_range(0..=144),
            gens::i64_range(0..=9),
            gens::i64_range(0..=12),
            gens::i64_range(0..=12),
            gens::i64_range(0..=10),
            gens::i64_range(0..=90),
        );
        let property = property(gens, |cx, (zone, change, half_hours, t1, t2, t3, day, gap)| {
            // `Some(true)`: aimed at a change that skips an hour; `Some(false)`:
            // at one that repeats it.
            let aim = match change {
                2 => Some(true),
                3 => Some(false),
                _ => None,
            };
            let zone = if aim.is_some() { 2 + zone as usize % 3 } else { zone as usize };
            cx.collect(ZONES[zone]);
            let change = match aim {
                None => change as usize,
                Some(skips) => (0..2).find(|&i| (offset(zone, changes(zone)[i]) > offset(zone, changes(zone)[i] - 1)) == skips).expect("each zone with clock changes has both"),
            };
            let mut times: Vec<u32> = [t1, t2, t3].iter().filter(|&&t| t < 10).map(|&t| MENU[t as usize]).collect();
            // 0..=6 one weekday, 7..=8 Sunday, 9..=10 every day.
            let mut days: Vec<Weekday> = match day {
                0..=6 => vec![WEEK[day as usize]],
                7 | 8 => vec![Weekday::Sun],
                _ => Vec::new(),
            };
            let at = changes(zone)[change];
            // From a day and a half before the change to a day and a half
            // after; aimed, from 12 to 2 hours before it.
            let anchor = if aim.is_some() { (at - 12 * 60 + (half_hours % 20) * 30) * MINUTE } else { (at - 36 * 60 + half_hours * 30) * MINUTE };
            if aim.is_some() {
                // One minute inside the hour the clocks skip or go back over
                // (local `at + min(before, after)` on), every day.
                let (before, after) = (offset(zone, at - 1), offset(zone, at));
                let edge = ((at + before.min(after)).rem_euclid(1440) + (t1 % 2) * 30) as u32;
                times = vec![edge];
                days = Vec::new();
            }
            let mut rec = Rec::new().expect("a record");
            rec.now = anchor;
            let set = command_of("workspace.set_timezone", serde_json::json!({ "timezone": ZONES[zone] }));
            rec.ok(rec.member(), set).expect("the zone is set");
            let created_at = rec.now;
            let create = RoutineCreate {
                id: None,
                scope: Scope::Workspace,
                name: "Standup".into(),
                note: String::new(),
                reads: None,
                when: RoutineWhen::At { at: AtTimes { times: times.clone(), days: days.clone() } },
                does: RoutineDoes::Script {
                    script: RoutineScript::Inline { interpreter: "bash".into(), content: "true".into() },
                    runs_on: RoutineRunsOn::ProjectDefault,
                    timeout_ms: None,
                    env_keys: Vec::new(),
                    env_secrets: Default::default(),
                    on_error: None,
                },
                settings: RoutineSettings::default(),
                gate: None,
            };
            let applied = rec.ok(rec.member(), Command::RoutineCreate(create)).expect("the routine is made");
            let routine: RoutineId = made(&applied).expect("a routine");
            let row = |rec: &Rec| rec.store.find::<Routine>(routine.as_str()).unwrap().unwrap();
            let first = row(&rec).next_at.expect("an `At` routine has a next slot");
            assert_eq!(Some(first), oracle(zone, created_at, &times, &days), "{} {times:?} {days:?} made at {created_at}", ZONES[zone]);
            assert!(first > created_at);
            // Ticked at its slot or up to an hour and a half late: one fire.
            rec.now = first + gap * MINUTE;
            let events = rec.tick().expect("the tick");
            let fired = events.iter().filter(|e| e.kind == EventKind::RoutineScriptDue).count();
            assert_eq!(fired, 1, "one fire for the slot due at {first}, ticked at {}", rec.now);
            let next = row(&rec).next_at.expect("a next slot");
            assert_eq!(Some(next), oracle(zone, rec.now, &times, &days), "{} {times:?} {days:?} after a fire at {}", ZONES[zone], rec.now);
            assert!(next > rec.now);
            let (skipped, repeated) = dst_edges(zone, created_at, next, &times, &days);
            RUNS.fetch_add(1, Ordering::Relaxed);
            if skipped {
                cx.collect("dst-skipped");
                SKIPPED.fetch_add(1, Ordering::Relaxed);
            }
            if repeated {
                cx.collect("dst-repeated");
                REPEATED.fetch_add(1, Ordering::Relaxed);
            }
        });
        let property = AT_COVER.iter().filter(|(_, floor)| *floor > 0.0).fold(property, |p, (label, floor)| p.cover(*label, *floor));
        let seed = at_seed();
        let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| property.seed(seed).runs(200).failure_dir("none").check()));
        if std::env::var_os("PILL_TEAR_PBT_SHARES").is_some() {
            let runs = RUNS.load(Ordering::Relaxed).max(1) as f64;
            let share = |n: &AtomicUsize| 100.0 * n.load(Ordering::Relaxed) as f64 / runs;
            eprintln!("at-dst-shares seed={seed} runs={runs} dst-skipped={:.1} dst-repeated={:.1}", share(&SKIPPED), share(&REPEATED));
        }
        if let Err(panic) = checked {
            std::panic::resume_unwind(panic);
        }
    }

    fn command_of(name: &str, args: serde_json::Value) -> Command {
        serde_json::from_value(serde_json::json!({ "name": name, "args": args })).expect("a command")
    }

    /// A hub that restarts between the fire and the script reaching its
    /// node sends nothing again, and fails the run once its grace is out:
    /// the slot does not fire again either.
    #[test]
    fn a_restart_between_fire_and_send_never_reruns() {
        let mut app = scene(false).expect("the scene");
        app.rec.pass(Millis::from(INTERVAL) * MINUTE);
        app.crash.arm(DUE_COMMITTED);
        let r = app.apply(RoutineAct::Tick).expect("the tick");
        assert_eq!(r.fired.len(), 1);
        assert!(r.crashed && r.executed.is_empty(), "{r:?}");
        app.rec.pass(MINUTE);
        let r = app.apply(RoutineAct::Tick).expect("the tick");
        assert_eq!(r.recovered_failed, 1);
        assert!(r.fired.is_empty() && r.executed.is_empty(), "{r:?}");
        assert_eq!(r.ended.len(), 1);
        assert!(!r.ended[0].1, "failed, not run");
    }
}
