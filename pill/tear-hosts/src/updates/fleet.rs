//! `fleet-rollout`: the record's rollout (`pill/crates/record/src/reduce/
//! fleet.rs`) moved on by a member and by a hub that reports what it read
//! a moment ago, while the clock steps back as an RTC-less box's or a
//! manual change's does. What the record promises:
//!
//! - only a member makes a rollout roll: a hub's report never takes one
//!   halted (a node or the hub rolled back), paused, cancelled or done back
//!   to rolling, so a rolled-back release is never tried again unasked and
//!   no fleet ping-pongs between `N` and `N+1` (`fleet-rolls-only-by-member`);
//! - the member's word wins over a report the hub made before it read it:
//!   a resumed rollout stays rolling (never halted or paused again by such
//!   a report), a paused one stays stopped, a cancelled one cancelled, and
//!   a report of an earlier start never lands on a new one
//!   (`fleet-member-wins`);
//! - every resume is after every one the hub has read (`resumed_at` rises),
//!   since the hub takes a resume, and tries the nodes that failed or
//!   rolled back again, only once it rises (`fleet-resume-seen`); every
//!   start after every one before it (`fleet-start-seen`);
//! - only a member's start moves the target (`fleet-target-member-only`).
//!
//! The hub here is `pill-hub`'s `fleet::step` as far as the record sees it:
//! it reads the rollout, and later reports from that read the state it read
//! (paused, halted, cancelled, done) or, from a rolling one, a wave on, its
//! breaker tripped (halted), or done; its breaker stays tripped, and done
//! stays done, until it reads a resume (or a new start). The member's
//! commands come between its read and its report.
//!
//! Planted bug `report-rereads-resume`: the hub stamps its report with the
//! `resumed_at` the row has when it sends it, not the one it read, so a
//! halt decided before the member resumed passes for one made after.
//! `fleet-member-wins` catches it.

use pill_proto::command::*;
use pill_proto::fleet::{FailureCode, FleetCounts, FleetProgress, FleetRollout, FleetUpdateStart, RolloutState};
use pill_proto::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::fail;
use crate::world::{Rec, MINUTE, START};

pub const BUG: &str = "report-rereads-resume";
const HOST: &str = "record";
const VERSIONS: [&str; 2] = ["0.2.0", "0.3.0"];

/// What the hub's breaker and waves make of a rolling rollout it read.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// The wave under way finished: the next.
    Wave,
    /// Too many nodes (or the hub) failed or rolled back: halted.
    Breaker,
    /// Every node and the hub are on the target.
    Finish,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum FleetAct {
    /// The member starts a rollout of `VERSIONS[v]`.
    Start { v: usize },
    Pause,
    Resume,
    Cancel,
    /// The hub reads the rollout.
    Read,
    /// The hub reports, from what it last read.
    Report { verdict: Verdict },
    /// Time passes.
    Pass { minutes: u32 },
    /// The clock steps back.
    Back { minutes: u32 },
}

/// The rollout as the record holds it (times the record's own: the clock
/// may step back past the trial's start).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct View {
    pub target: String,
    pub state: String,
    pub wave: u8,
    pub started_at: i64,
    pub resumed_at: i64,
}

fn word(state: RolloutState) -> &'static str {
    match state {
        RolloutState::Rolling => "rolling",
        RolloutState::Paused => "paused",
        RolloutState::Halted => "halted",
        RolloutState::Cancelled => "cancelled",
        RolloutState::Done => "done",
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct FleetReply {
    pub ok: bool,
    pub skipped: bool,
    pub before: Option<View>,
    pub after: Option<View>,
    /// A report: made from a read taken before the member's last command.
    pub stale: bool,
    /// A report: the state it said, and the start it is of.
    pub said: Option<String>,
    pub read_started: Option<i64>,
    /// The member's last accepted command (`start`, `pause`, `resume`,
    /// `cancel`), and the state it left.
    pub member_last: Option<(String, String)>,
    /// The highest `resumed_at` the hub has read of this rollout (its book
    /// takes a resume only once it rises past it, and starts it afresh with
    /// each start), and the highest `started_at` it has read.
    pub read_resumed_max: i64,
    pub read_started_max: i64,
    /// The clock stepped back since the last resume or start.
    pub clock_went_back: bool,
}

pub struct FleetApp {
    rec: Rec,
    /// What the hub read last, and how many member commands had been
    /// taken by then.
    read: Option<(FleetRollout, u32)>,
    /// Per start (`started_at`), the highest `resumed_at` the hub read.
    read_resumed: std::collections::BTreeMap<i64, i64>,
    read_started_max: i64,
    /// The hub's breaker tripped for (started_at, resumed_at); done for
    /// started_at.
    tripped: Option<(i64, i64)>,
    done: Option<i64>,
    member_seq: u32,
    member_last: Option<(String, String)>,
    went_back: bool,
    bug: bool,
}

impl FleetApp {
    fn rollout(&self) -> Option<FleetRollout> {
        self.rec.store.find::<Workspace>(WORKSPACE_KEY).ok().flatten().and_then(|w| w.fleet)
    }

    fn view(&self) -> Option<View> {
        self.rollout().map(|f| View { target: f.target_version, state: word(f.state).into(), wave: f.wave, started_at: f.started_at, resumed_at: f.resumed_at })
    }

    fn report(&self, read: &FleetRollout, verdict: Verdict) -> FleetProgress {
        let tripped = self.tripped == Some((read.started_at, read.resumed_at));
        let done = self.done == Some(read.started_at);
        let state = match read.state {
            RolloutState::Rolling if done => RolloutState::Done,
            RolloutState::Rolling if tripped => RolloutState::Halted,
            RolloutState::Rolling => match verdict {
                Verdict::Wave => RolloutState::Rolling,
                Verdict::Breaker => RolloutState::Halted,
                Verdict::Finish => RolloutState::Done,
            },
            other => other,
        };
        let wave = if state == RolloutState::Rolling && verdict == Verdict::Wave { read.wave.saturating_add(1).min(4) } else { read.wave };
        let halted = state == RolloutState::Halted;
        let resumed_at = if self.bug { self.rollout().map_or(read.resumed_at, |f| f.resumed_at) } else { read.resumed_at };
        FleetProgress {
            target_version: read.target_version.clone(),
            state,
            wave,
            halted: halted.then(|| "1 of 3 nodes tried rolled back, more than 5%".to_owned()),
            halted_code: halted.then_some(FailureCode::TooManyFailed),
            counts: FleetCounts { nodes: 3, done: u32::from(wave.min(3)), rolled_back: u32::from(halted), ..FleetCounts::default() },
            resumed_at,
            started_at: read.started_at,
        }
    }

    fn apply(&mut self, action: FleetAct) -> Result<FleetReply, Failure> {
        let mut reply = FleetReply { before: self.view(), ..FleetReply::default() };
        let member = self.rec.member();
        let result = match action {
            FleetAct::Start { v } => Some((self.rec.send(member, Command::FleetUpdateStart(FleetUpdateStart { version: Some(VERSIONS[v].into()), include_hub: true })), "start")),
            FleetAct::Pause => Some((self.rec.send(member, Command::FleetUpdatePause(NoArgs::default())), "pause")),
            FleetAct::Resume => Some((self.rec.send(member, Command::FleetUpdateResume(NoArgs::default())), "resume")),
            FleetAct::Cancel => Some((self.rec.send(member, Command::FleetUpdateCancel(NoArgs::default())), "cancel")),
            FleetAct::Read => {
                if let Some(read) = self.rollout() {
                    let most = self.read_resumed.entry(read.started_at).or_default();
                    *most = (*most).max(read.resumed_at);
                    self.read_started_max = self.read_started_max.max(read.started_at);
                    self.read = Some((read, self.member_seq));
                }
                reply.ok = true;
                None
            }
            FleetAct::Report { verdict } => {
                if let Some((read, seq)) = self.read.clone() {
                    let report = self.report(&read, verdict);
                    reply.stale = seq < self.member_seq;
                    reply.said = Some(word(report.state).into());
                    reply.read_started = Some(read.started_at);
                    match report.state {
                        RolloutState::Halted => self.tripped = Some((read.started_at, read.resumed_at)),
                        RolloutState::Done => self.done = Some(read.started_at),
                        _ => {}
                    }
                    let sent = self.rec.hub(Command::HubFleetProgress(report));
                    reply.ok = sent.is_ok();
                    reply.skipped = matches!(sent, Ok(Applied { output: Output::Skipped { .. }, .. }));
                } else {
                    reply.ok = true;
                }
                None
            }
            FleetAct::Pass { minutes } => {
                self.rec.pass(Millis::from(minutes) * MINUTE);
                reply.ok = true;
                None
            }
            FleetAct::Back { minutes } => {
                self.rec.now -= Millis::from(minutes) * MINUTE;
                self.went_back = true;
                reply.ok = true;
                None
            }
        };
        if let Some((sent, what)) = result {
            reply.ok = sent.is_ok();
            reply.skipped = matches!(sent, Ok(Applied { output: Output::Skipped { .. }, .. }));
            if reply.ok && !reply.skipped {
                self.member_seq += 1;
                self.member_last = Some((what.to_owned(), self.view().map(|v| v.state).unwrap_or_default()));
            }
        }
        reply.after = self.view();
        reply.member_last = self.member_last.clone();
        reply.read_resumed_max = self.rollout().and_then(|f| self.read_resumed.get(&f.started_at).copied()).unwrap_or(0);
        reply.read_started_max = self.read_started_max;
        reply.clock_went_back = self.went_back;
        if matches!(action, FleetAct::Resume | FleetAct::Start { .. }) && reply.ok && !reply.skipped {
            self.went_back = false;
        }
        Ok(reply)
    }
}

pub struct FleetHost;

impl Host for FleetHost {
    type App = FleetApp;
    type Action = FleetAct;
    type Reply = FleetReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<FleetApp, Failure> {
        let rec = Rec::new().map_err(|e| Failure::assert("scene", e))?;
        Ok(FleetApp { rec, read: None, read_resumed: Default::default(), read_started_max: 0, tripped: None, done: None, member_seq: 0, member_last: None, went_back: false, bug: ctx.bug.as_deref() == Some(BUG) })
    }

    fn act(&self, app: &mut FleetApp, action: FleetAct, _ctx: &HostCtx) -> Result<FleetReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &FleetApp, _ctx: &HostCtx) -> Option<Value> {
        Some(json!({ "rollout": app.view(), "read": app.read.as_ref().map(|(r, seq)| (word(r.state), r.wave, *seq)), "member_seq": app.member_seq, "now_ms": app.rec.now - START }))
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct FleetState {
    reached: Vec<(usize, &'static str)>,
}

/// The paths a campaign should reach, each with its `cover:` floor (%):
/// `tear-cover-calibrate.mjs`'s over seeds 1..12, held on 13..24
/// (TEAR-W7-FU1). Those under 5% on some seed are held to one trial in 200
/// (`0`).
const REACHED: [(&str, f64); 7] = [
    ("hub-halted", 16.0),
    ("member-resumed", 12.0),
    ("earlier-start-report-dropped", 6.0),
    ("stale-halt-dropped", 2.0),
    ("resumed-after-clock-back", 2.0),
    ("restarted-after-clock-back", 0.0),
    ("stale-pause-dropped", 0.0),
];

pub struct FleetTest;

impl Test for FleetTest {
    type State = FleetState;
    type Action = FleetAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "fleet-rollout".to_owned(),
            description: Some("The record's rollout moved by a member and by a hub reporting what it read a moment ago, with the clock stepping back: only the member makes it roll, and its word wins".to_owned()),
            max_steps: Some(16),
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
        Hosts::new().host(HOST, FleetHost)
    }

    fn state(&self) -> FleetState {
        FleetState::default()
    }

    fn choices(&self, w: &World<'_, FleetState>) -> Vec<Choice<FleetAct>> {
        let app = w.app::<FleetApp>(HOST);
        let mut choices = vec![
            Choice::exact(FleetAct::Start { v: 0 }).weight(2),
            Choice::exact(FleetAct::Start { v: 1 }),
            Choice::exact(FleetAct::Pause).weight(2),
            Choice::exact(FleetAct::Resume).weight(3),
            Choice::exact(FleetAct::Cancel),
            Choice::exact(FleetAct::Read).weight(4),
            Choice::exact(FleetAct::Pass { minutes: 1 }),
            Choice::exact(FleetAct::Back { minutes: 5 }),
        ];
        if app.read.is_some() {
            choices.push(Choice::exact(FleetAct::Report { verdict: Verdict::Wave }).weight(2));
            choices.push(Choice::exact(FleetAct::Report { verdict: Verdict::Breaker }).weight(3));
            choices.push(Choice::exact(FleetAct::Report { verdict: Verdict::Finish }));
        }
        choices
    }

    fn act(&self, w: &mut World<'_, FleetState>, action: FleetAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, FleetState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: FleetAct = sent.decode()?;
        let r: FleetReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        let state = |v: &Option<View>| v.as_ref().map(|v| v.state.clone());
        let (before, after) = (state(&r.before), state(&r.after));
        let changed = r.before != r.after;
        match action {
            FleetAct::Report { .. } => {
                // Only the member makes it roll.
                if after.as_deref() == Some("rolling") && before.as_deref() != Some("rolling") {
                    return fail("fleet-rolls-only-by-member", format!("the hub's {:?} report took a {before:?} rollout to rolling", r.said));
                }
                if r.before.as_ref().map(|v| (&v.target, v.started_at)) != r.after.as_ref().map(|v| (&v.target, v.started_at)) {
                    return fail("fleet-target-member-only", format!("the hub's report moved the rollout: {:?} became {:?}", r.before, r.after));
                }
                if r.stale && changed {
                    // The member's word wins over a report made before it.
                    let kept = match r.member_last.as_ref().map(|(what, _)| what.as_str()) {
                        Some("resume") | Some("start") => after.as_deref() == Some("rolling") || (after.as_deref() == Some("done") && before.as_deref() == Some("rolling")),
                        Some("pause") => matches!(after.as_deref(), Some("paused" | "halted" | "done")),
                        Some("cancel") => after.as_deref() == Some("cancelled"),
                        _ => true,
                    };
                    if !kept {
                        return fail("fleet-member-wins", format!("a {:?} report the hub made before the member's {:?} took it from {before:?} to {after:?}", r.said, r.member_last));
                    }
                }
                if r.stale && !changed {
                    match (r.said.as_deref(), before.as_deref()) {
                        (Some("halted"), Some("rolling")) => s.reached.push((step, "stale-halt-dropped")),
                        (Some("paused"), Some("rolling")) => s.reached.push((step, "stale-pause-dropped")),
                        _ => {}
                    }
                }
                if r.skipped && r.before.as_ref().zip(r.read_started).is_some_and(|(v, read)| read < v.started_at) {
                    s.reached.push((step, "earlier-start-report-dropped"));
                }
                if before.as_deref() == Some("rolling") && after.as_deref() == Some("halted") {
                    s.reached.push((step, "hub-halted"));
                }
            }
            FleetAct::Resume if r.ok && !r.skipped => {
                let resumed = r.after.as_ref().map_or(0, |v| v.resumed_at);
                if resumed <= r.read_resumed_max {
                    return fail("fleet-resume-seen", format!("resumed at {resumed}, not after the {} the hub has read: the hub never takes it", r.read_resumed_max));
                }
                if after.as_deref() != Some("rolling") {
                    return fail("fleet-member-wins", format!("resumed, the rollout is {after:?}"));
                }
                s.reached.push((step, if r.clock_went_back { "resumed-after-clock-back" } else { "member-resumed" }));
            }
            FleetAct::Start { .. } if r.ok && !r.skipped => {
                let started = r.after.as_ref().map_or(0, |v| v.started_at);
                if started <= r.read_started_max || r.before.as_ref().is_some_and(|b| started <= b.started_at) {
                    return fail("fleet-start-seen", format!("started at {started}, not after the start before it ({:?}) or the {} the hub has read", r.before, r.read_started_max));
                }
                if r.clock_went_back && r.before.is_some() {
                    s.reached.push((step, "restarted-after-clock-back"));
                }
            }
            FleetAct::Pause | FleetAct::Cancel | FleetAct::Read | FleetAct::Pass { .. } | FleetAct::Back { .. } | FleetAct::Resume | FleetAct::Start { .. } => {
                if !matches!(action, FleetAct::Start { .. }) && r.before.as_ref().map(|v| (&v.target, v.started_at)) != r.after.as_ref().map(|v| (&v.target, v.started_at)) {
                    return fail("fleet-target-member-only", format!("{action:?} moved the rollout: {:?} became {:?}", r.before, r.after));
                }
            }
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, FleetState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}
