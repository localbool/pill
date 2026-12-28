//! `probation-sleep`: `pill-watchdog`'s probation clocks, its own
//! (`Said::hear`, [`stalled`], [`through_probation`], and [`HubProbe`] at
//! its end) and its gateway's stage ([`GatewayProbe`]), driven through a
//! [`VirtualClock`] on which the machine is awake for a while, then sleeps (a
//! laptop's lid shut, a VM suspended), then wakes.
//!
//! The watchdog judges every wait by [`Instant`]s, which count the time the
//! machine was awake (`CLOCK_MONOTONIC` on Linux, `CLOCK_UPTIME_RAW` on
//! macOS): here each is the trial's first instant plus the clock's awake
//! time. The hub says lines on its pipe (healthy, a beat, booting again,
//! something with no phase), `/healthz` answers at the end of the hub's own
//! stage and in the gateway's, healthy or failing (a 503), and the clock
//! moves awake or asleep. The gateway's stage begins where the watchdog
//! begins it: at the first healthy answer that says a gateway is still to be
//! replaced. Held, after every step, of the real functions' verdicts:
//!
//! - a hub is stalled exactly when it has said nothing for longer than the
//!   stall in awake time (`probation-stall-awake-only`);
//! - its own stage is through exactly when it has been healthy, without a
//!   break, for the whole probation in awake time
//!   (`probation-through-awake-only`);
//! - `/healthz` asked then ends that stage at its first healthy answer, and
//!   fails it at once on a gateway in trouble, else only once it has failed
//!   or not answered for the whole grace ([`GATEWAY_UNHEALTHY_GRACE`], or the
//!   probation if shorter) in awake time, or not answered three times in a
//!   row; a hub no longer healthy on its pipe is asked anew after a whole
//!   probation (`probation-hub-awake-only`);
//! - the gateway's stage passes only once the gateway has been ready, without
//!   a break or a failing answer, for the whole settle, and fails for a budget
//!   only once that budget is spent in awake time, at the first answer after
//!   it is; while the gateway is ready no budget is spent, answered or not
//!   (`probation-gateway-awake-only`);
//! - a failing `/healthz` fails that stage only once it has failed for the
//!   whole grace ([`GATEWAY_UNHEALTHY_GRACE`]) in awake time with no healthy
//!   answer between, or, on and off, once the gateway has been ready for
//!   longer than the start's budget and a settle, counted anew when it falls
//!   over (`probation-gateway-awake-only` too);
//! - a sleep, however long, changes no verdict, nor the watchdog's clock: a
//!   probation is neither passed nor failed by the machine being asleep,
//!   and no wait of either stage runs down while it is
//!   (`probation-sleep-neutral`).
//!
//! That a sleep adds no awake time is the platforms' (their `Instant`), not
//! proved here; what is proved is that the watchdog's rules take no other
//! time than the `Instant`s they are given, and judge those rightly.
//!
//! Planted bug `sleep-counts-as-awake`: the watchdog's instants count the
//! wall clock, as one timed by `SystemTime` would, so a hub on probation
//! across a sleep is stalled, or through, for time it never ran, and its
//! gateway's budgets run down asleep. `probation-sleep-neutral` catches it
//! at the first sleep, whatever came before.

use std::time::{Duration, Instant};

use pill_watchdog::{stalled, through_probation, GatewayBudgets, GatewayProbe, GatewayUpgrade, HubProbe, Said, GATEWAY_UNHEALTHY_GRACE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::fail;
use crate::sim::VirtualClock;

pub const BUG: &str = "sleep-counts-as-awake";
const HOST: &str = "watchdog";
/// The watchdog's waits (ms), short enough for a trial to spend each: the
/// hub's a hundredth of its defaults, the gateway's stage's shorter than
/// theirs too, but its budgets longer than the grace, as they are: else no
/// failing streak could ever outlast it.
const STALL: u64 = 3_000;
const PROBATION: u64 = 6_000;
const DRAIN: u64 = 15_000;
const START: u64 = 12_000;
const SETTLE: u64 = 300;
/// The watchdog's own, which nothing sets.
const GRACE: u64 = GATEWAY_UNHEALTHY_GRACE.as_millis() as u64;
const _: () = assert!(GRACE < START && START < DRAIN);
/// The grace at the end of the hub's own stage: never longer than the
/// probation, which is the shorter here.
const HUB_GRACE: u64 = if GRACE < PROBATION { GRACE } else { PROBATION };
/// `/healthz` unanswered this many times in a row fails either stage.
const UNANSWERED: u32 = 3;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Line {
    Healthy,
    Beat,
    Booting,
    /// A line with no phase: a sign of life alone.
    Note,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Answer {
    Ready,
    Waiting,
    Draining,
    Starting,
    Degraded,
    /// It says nothing of the gateway.
    Unnamed,
    /// `/healthz` did not answer.
    Silent,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ProbAct {
    /// The hub says a line on its pipe.
    Say { line: Line },
    /// The machine is awake for `ms`.
    Awake { ms: u64 },
    /// The machine sleeps for `ms`.
    Sleep { ms: u64 },
    /// `/healthz` answers, at the end of the hub's own stage or in the
    /// gateway's: healthy, or `failing` (a 503, the hub's runner stalled).
    Healthz { answer: Answer, failing: bool },
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Verdicts {
    /// The watchdog's clock: ms since the trial's first instant, as its
    /// `Instant`s say.
    pub clock_ms: u64,
    pub stalled: bool,
    pub through: bool,
    /// The end of the hub's own stage: None while `/healthz` is not asked,
    /// `going`, `passed`, `on:<word>` to the gateway's, or `failed:…`.
    pub hub: Option<String>,
    /// The gateway's stage: None before it, `going`, `passed` or `failed:…`.
    pub gateway: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ProbReply {
    pub before: Verdicts,
    pub after: Verdicts,
    /// The awake ms the trial has run, and slept.
    pub awake_ms: u64,
    pub slept_ms: u64,
}

pub struct ProbApp {
    clock: VirtualClock,
    base: Instant,
    said: Said,
    hub_probe: Option<HubProbe>,
    hub: Option<String>,
    /// The hub's own stage came to a verdict: it is not asked again.
    hub_over: bool,
    probe: Option<GatewayProbe>,
    gateway: Option<String>,
    bug: bool,
}

fn line_value(line: Line) -> Value {
    match line {
        Line::Healthy => json!({ "phase": "healthy" }),
        Line::Beat => json!({ "phase": "healthy", "kind": "beat" }),
        Line::Booting => json!({ "phase": "booting", "part": "record" }),
        Line::Note => json!({ "note": "migrating" }),
    }
}

fn health(answer: Answer, failing: bool) -> Option<Value> {
    let word = match answer {
        Answer::Silent => return None,
        Answer::Ready => Some("ready"),
        Answer::Waiting => Some("waiting"),
        Answer::Draining => Some("draining"),
        Answer::Starting => Some("starting"),
        Answer::Degraded => Some("degraded"),
        Answer::Unnamed => None,
    };
    let mut said = json!({ "status": if failing { 503 } else { 200 }, "ok": !failing, "phase": "healthy", "runner": if failing { "stalled" } else { "healthy" } });
    if let Some(word) = word {
        said["gateway_upgrade"] = json!(word);
    }
    Some(said)
}

fn budgets() -> GatewayBudgets {
    GatewayBudgets { drain: Duration::from_millis(DRAIN), start: Duration::from_millis(START), settle: Duration::from_millis(SETTLE) }
}

impl ProbApp {
    /// The watchdog's `Instant::now()`.
    fn now(&self) -> Instant {
        let ms = if self.bug { self.clock.wall_elapsed() } else { self.clock.active_elapsed() };
        self.base + Duration::from_millis(ms)
    }

    fn verdicts(&self) -> Verdicts {
        let now = self.now();
        Verdicts {
            clock_ms: now.saturating_duration_since(self.base).as_millis() as u64,
            stalled: stalled(&self.said, now, Duration::from_millis(STALL)),
            through: through_probation(&self.said, now, Duration::from_millis(PROBATION)),
            hub: self.hub.clone(),
            gateway: self.gateway.clone(),
        }
    }

    fn apply(&mut self, action: ProbAct) -> ProbReply {
        let before = self.verdicts();
        match action {
            ProbAct::Say { line } => {
                let now = self.now();
                self.said.hear(&line_value(line), now);
            }
            ProbAct::Awake { ms } => self.clock.advance(ms),
            ProbAct::Sleep { ms } => self.clock.sleep(ms),
            ProbAct::Healthz { answer, failing } => {
                let now = self.now();
                if let Some(probe) = self.probe.as_mut() {
                    match probe.hear(health(answer, failing), now, budgets()) {
                        None => {}
                        Some(Ok(())) => {
                            self.gateway = Some("passed".into());
                            self.probe = None;
                        }
                        Some(Err(why)) => {
                            self.gateway = Some(format!("failed:{why}"));
                            self.probe = None;
                        }
                    }
                } else if !self.hub_over && through_probation(&self.said, now, Duration::from_millis(PROBATION)) {
                    let probe = self.hub_probe.get_or_insert_with(|| HubProbe::new_at(Duration::from_millis(PROBATION), now));
                    let verdict = probe.hear(health(answer, failing).as_ref(), now);
                    self.hub_over = verdict.is_some();
                    self.hub = Some(match verdict {
                        None => "going".into(),
                        Some(Ok(GatewayUpgrade::Settled)) => "passed".into(),
                        Some(Ok(GatewayUpgrade::Degraded)) => "failed:degraded".into(),
                        Some(Ok(waiting)) => {
                            self.probe = Some(GatewayProbe::new_at(waiting, now));
                            self.gateway = Some("going".into());
                            format!("on:{}", waiting.word())
                        }
                        Some(Err(why)) => format!("failed:{why}"),
                    });
                }
            }
        }
        // As the watchdog's loop: what `/healthz` said before counts for
        // nothing once the hub is not healthy for the whole probation.
        if !self.hub_over && !through_probation(&self.said, self.now(), Duration::from_millis(PROBATION)) {
            (self.hub_probe, self.hub) = (None, None);
        }
        ProbReply { before, after: self.verdicts(), awake_ms: self.clock.active_elapsed(), slept_ms: self.clock.slept_ms() }
    }
}

pub struct ProbHost;

impl Host for ProbHost {
    type App = ProbApp;
    type Action = ProbAct;
    type Reply = ProbReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<ProbApp, Failure> {
        let base = Instant::now();
        // The hub has just started: it said nothing yet, at the first instant.
        let said = Said { last: base, phase_since: base, ..Said::default() };
        Ok(ProbApp { clock: VirtualClock::new(0), base, said, hub_probe: None, hub: None, hub_over: false, probe: None, gateway: None, bug: ctx.bug.as_deref() == Some(BUG) })
    }

    fn act(&self, app: &mut ProbApp, action: ProbAct, _ctx: &HostCtx) -> Result<ProbReply, Failure> {
        Ok(app.apply(action))
    }

    fn observe(&self, app: &ProbApp, _ctx: &HostCtx) -> Option<Value> {
        Some(json!({ "verdicts": app.verdicts(), "awake_ms": app.clock.active_elapsed(), "slept_ms": app.clock.slept_ms(), "phase": app.said.phase }))
    }
}

/// The end of the hub's own stage as the test counts it, in awake ms.
#[derive(Clone, Debug, Default, Serialize)]
struct HubEnd {
    /// Failing, or not answering, since.
    failing: Option<u64>,
    /// Unanswered in a row.
    unanswered: u32,
}

impl HubEnd {
    /// What that stage should come to at an answer at `t`: None while it is
    /// asked again, `Ok` with where the gateway is, `Err` with what failed it.
    fn answered(&mut self, answer: Answer, failing: bool, t: u64) -> Option<Result<Answer, &'static str>> {
        match answer {
            Answer::Silent => self.unanswered += 1,
            Answer::Degraded => return Some(Err("degraded")),
            healthy if !failing => return Some(Ok(healthy)),
            _ => self.unanswered = 0,
        }
        if self.unanswered >= UNANSWERED {
            return Some(Err("unanswered"));
        }
        (t - *self.failing.get_or_insert(t) >= HUB_GRACE).then_some(Err("grace"))
    }
}

/// The gateway's stage as the test counts it, every time in awake ms.
#[derive(Clone, Debug, Serialize)]
struct Stage {
    since: u64,
    /// The gateway first said starting at.
    starting: Option<u64>,
    /// Ready since, without a break or a failing answer.
    ready: Option<u64>,
    /// First said ready since it was last said anything else.
    first_ready: Option<u64>,
    /// Failing since, with no healthy answer between.
    failing: Option<u64>,
    /// A failing answer was heard, whenever.
    failed: bool,
    /// Unanswered in a row.
    unanswered: u32,
    /// What the gateway was last said to be.
    last: Answer,
}

impl Stage {
    fn begun(said: Answer, t: u64) -> Stage {
        Stage { since: t, starting: (said == Answer::Starting).then_some(t), ready: None, first_ready: None, failing: None, failed: false, unanswered: 0, last: said }
    }

    /// Whether the start's or the drain's budget is spent at `t`: which.
    fn spent(&self, t: u64) -> Option<&'static str> {
        match self.starting {
            Some(at) => (t - at > START).then_some("starting"),
            None => (t - self.since > DRAIN).then_some("drain"),
        }
    }

    /// What the stage should come to at an answer at `t`: None while it goes
    /// on, `Ok` through, `Err` with what failed it.
    fn answered(&mut self, answer: Answer, failing: bool, t: u64) -> Option<Result<(), &'static str>> {
        if answer == Answer::Silent {
            self.unanswered += 1;
            if self.unanswered >= UNANSWERED {
                return Some(Err("unanswered"));
            }
        } else {
            self.unanswered = 0;
            // A healthy hub that says nothing of its gateway has none to
            // wait for; a failing one's silence says nothing new.
            match answer {
                Answer::Unnamed if failing => {}
                Answer::Unnamed => self.last = Answer::Ready,
                said => self.last = said,
            }
            if self.last == Answer::Degraded {
                return Some(Err("degraded"));
            }
            if self.last == Answer::Ready {
                self.first_ready.get_or_insert(t);
            } else {
                (self.ready, self.first_ready) = (None, None);
            }
            if self.last == Answer::Starting {
                self.starting.get_or_insert(t);
            }
            if failing {
                (self.ready, self.failed) = (None, true);
                if t - *self.failing.get_or_insert(t) >= GRACE {
                    return Some(Err("grace"));
                }
            } else {
                self.failing = None;
                if self.last == Answer::Ready && t - *self.ready.get_or_insert(t) >= SETTLE {
                    return Some(Ok(()));
                }
            }
        }
        if self.last != Answer::Ready {
            return self.spent(t).map(Err);
        }
        let on_and_off = self.failing.is_some() && self.first_ready.is_some_and(|at| t - at > START + SETTLE);
        on_and_off.then_some(Err("on-and-off"))
    }
}

/// The test's own count of awake time, as the watchdog should judge it.
#[derive(Clone, Debug, Default, Serialize)]
pub struct ProbState {
    awake: u64,
    last_line: u64,
    healthy_since: Option<u64>,
    /// The end of the hub's own stage, once `/healthz` was asked; over once
    /// a verdict came.
    hub: Option<HubEnd>,
    hub_over: bool,
    /// The gateway's stage, until a verdict came.
    stage: Option<Stage>,
    reached: Vec<(usize, &'static str)>,
}

/// Each label, with its `cover:` floor (%): `tear-cover-calibrate.mjs`'s
/// over seeds 1..12, held on 13..24 (TEAR-W7-FU1). The rarer verdicts of both
/// stages, too few in 200 trials on some seed for a floor of their own, are
/// held to one trial in 200 (`0`); `stalled`, in every trial, may miss a few.
const REACHED: [(&str, f64); 15] = [
    ("stalled", 98.0),
    ("slept-on-probation", 59.0),
    ("slept-past-every-budget", 83.0),
    ("through-probation", 98.0),
    ("slept-while-the-hub-failed", 0.0),
    ("hub-passed-after-a-failure", 6.0),
    ("hub-failed-past-the-grace", 0.0),
    ("hub-failed-unanswered", 0.0),
    ("slept-in-gateway-stage", 19.0),
    ("gateway-passed", 3.0),
    ("gateway-failed-for-time", 3.0),
    ("gateway-failed-past-the-grace", 5.0),
    ("gateway-failed-on-and-off", 0.0),
    ("gateway-passed-after-a-failure", 0.0),
    ("unanswered-while-ready-past-a-budget", 0.0),
];

/// Weights that bring a trial to the gateway's stage with steps left to
/// spend its budgets: how often a healthy hub is awake for its whole
/// probation, `/healthz` then says a gateway is still to be replaced, and the
/// machine is awake for the whole grace while either stage may fail for it.
const PROBATION_WEIGHT: u32 = 3;
const GATEWAY_WEIGHT: u32 = 16;
const GRACE_WEIGHT: u32 = 10;
/// How often it says so once it has failed at the end of the hub's own stage:
/// seldom enough that some trials spend that grace.
const RECOVERED_WEIGHT: u32 = 4;
/// How often it does not answer there, at first and once it has not.
const SILENT_WEIGHTS: (u32, u32) = (10, 24);
/// What else it answers there, as [`ANSWERS`].
const HUB_ANSWERS: [(Answer, u32, u32); 6] = [
    (Answer::Ready, 1, 3),
    (Answer::Waiting, 0, 3),
    (Answer::Draining, 0, 1),
    (Answer::Starting, 0, 3),
    (Answer::Degraded, 1, 1),
    (Answer::Unnamed, 1, 2),
];
/// What `/healthz` answers in the gateway's stage, each with how often it is healthy
/// and how often failing.
const ANSWERS: [(Answer, u32, u32); 7] = [
    (Answer::Ready, 12, 12),
    (Answer::Waiting, 1, 1),
    (Answer::Draining, 1, 1),
    (Answer::Starting, 3, 2),
    (Answer::Degraded, 1, 1),
    (Answer::Unnamed, 2, 2),
    (Answer::Silent, 6, 0),
];

pub struct ProbTest;

impl Test for ProbTest {
    type State = ProbState;
    type Action = ProbAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "probation-sleep".to_owned(),
            description: Some("pill-watchdog's probation and gateway-stage clocks across sleeps, the hub's own end of it among them: verdicts come of awake time alone, and a sleep changes none".to_owned()),
            max_steps: Some(40),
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
        Hosts::new().host(HOST, ProbHost)
    }

    fn state(&self) -> ProbState {
        ProbState::default()
    }

    fn choices(&self, w: &World<'_, ProbState>) -> Vec<Choice<ProbAct>> {
        let s = &w.state;
        let mut choices = vec![
            Choice::exact(ProbAct::Say { line: Line::Healthy }).weight(3),
            Choice::exact(ProbAct::Say { line: Line::Beat }).weight(3),
            Choice::exact(ProbAct::Say { line: Line::Booting }),
            Choice::exact(ProbAct::Say { line: Line::Note }),
            Choice::exact(ProbAct::Awake { ms: 100 }),
            Choice::exact(ProbAct::Awake { ms: 1_000 }).weight(2),
            Choice::exact(ProbAct::Awake { ms: 4_000 }).weight(if s.stage.is_some() { 4 } else { 2 }),
            Choice::exact(ProbAct::Sleep { ms: 2_000 }).weight(2),
            Choice::exact(ProbAct::Sleep { ms: 60_000 }).weight(2),
        ];
        let through = s.healthy_since.is_some_and(|since| s.awake - since >= PROBATION);
        if s.healthy_since.is_some() && !through {
            choices.push(Choice::exact(ProbAct::Awake { ms: PROBATION }).weight(PROBATION_WEIGHT));
        }
        if through && !s.hub_over {
            let failing_since = s.hub.as_ref().and_then(|hub| hub.failing);
            let on = if failing_since.is_some() { RECOVERED_WEIGHT } else { GATEWAY_WEIGHT };
            for answer in [Answer::Waiting, Answer::Draining, Answer::Starting] {
                choices.push(Choice::exact(ProbAct::Healthz { answer, failing: false }).weight(on));
            }
            for (answer, healthy, failing) in HUB_ANSWERS {
                for (failing, weight) in [(false, healthy), (true, failing)] {
                    if weight > 0 {
                        choices.push(Choice::exact(ProbAct::Healthz { answer, failing }).weight(weight));
                    }
                }
            }
            let silent = if s.hub.as_ref().is_some_and(|hub| hub.unanswered > 0) { SILENT_WEIGHTS.1 } else { SILENT_WEIGHTS.0 };
            choices.push(Choice::exact(ProbAct::Healthz { answer: Answer::Silent, failing: false }).weight(silent));
            if failing_since.is_some() {
                choices.push(Choice::exact(ProbAct::Awake { ms: HUB_GRACE }).weight(GRACE_WEIGHT));
            }
        }
        if s.stage.is_some() {
            // Past the grace and either budget in a step or two.
            choices.push(Choice::exact(ProbAct::Awake { ms: GRACE }).weight(GRACE_WEIGHT));
            for (answer, healthy, failing) in ANSWERS {
                for (failing, weight) in [(false, healthy), (true, failing)] {
                    if weight > 0 {
                        choices.push(Choice::exact(ProbAct::Healthz { answer, failing }).weight(weight));
                    }
                }
            }
        }
        choices
    }

    fn act(&self, w: &mut World<'_, ProbState>, action: ProbAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, ProbState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: ProbAct = sent.decode()?;
        let r: ProbReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        // What the watchdog should have made of it, in awake time.
        let mut expected_hub: Option<Option<Result<Answer, &'static str>>> = None;
        let mut expected_gateway: Option<Result<(), &'static str>> = None;
        let mut failed_before = false;
        match action {
            ProbAct::Say { line } => {
                s.last_line = s.awake;
                match line {
                    Line::Healthy | Line::Beat => {
                        s.healthy_since.get_or_insert(s.awake);
                    }
                    Line::Booting => s.healthy_since = None,
                    Line::Note => {}
                }
            }
            ProbAct::Awake { ms } => s.awake += ms,
            ProbAct::Sleep { ms } => {
                if r.before != r.after {
                    return fail("probation-sleep-neutral", format!("a sleep of {ms} ms moved the watchdog's verdicts from {:?} to {:?}", r.before, r.after));
                }
                if s.healthy_since.is_some() && !r.before.through {
                    s.reached.push((step, "slept-on-probation"));
                }
                if ms > DRAIN && s.healthy_since.is_some() {
                    s.reached.push((step, "slept-past-every-budget"));
                }
                if !s.hub_over && s.hub.as_ref().is_some_and(|hub| hub.failing.is_some()) {
                    s.reached.push((step, "slept-while-the-hub-failed"));
                }
                if s.stage.is_some() {
                    s.reached.push((step, "slept-in-gateway-stage"));
                }
            }
            ProbAct::Healthz { answer, failing } => {
                if let Some(stage) = s.stage.as_mut() {
                    failed_before = stage.failed;
                    expected_gateway = stage.answered(answer, failing, s.awake);
                    if answer == Answer::Silent && stage.last == Answer::Ready && stage.unanswered < UNANSWERED && stage.spent(s.awake).is_some() {
                        s.reached.push((step, "unanswered-while-ready-past-a-budget"));
                    }
                    if expected_gateway.is_some() {
                        s.stage = None;
                    }
                } else if !s.hub_over && s.healthy_since.is_some_and(|since| s.awake - since >= PROBATION) {
                    let hub = s.hub.get_or_insert_default();
                    failed_before = hub.failing.is_some();
                    let verdict = hub.answered(answer, failing, s.awake);
                    s.hub_over = verdict.is_some();
                    if let Some(Ok(said @ (Answer::Waiting | Answer::Draining | Answer::Starting))) = verdict {
                        s.stage = Some(Stage::begun(said, s.awake));
                    }
                    expected_hub = Some(verdict);
                }
            }
        }
        if s.healthy_since.is_none() && !s.hub_over {
            s.hub = None;
        }
        let stalled = s.awake - s.last_line > STALL;
        if r.after.stalled != stalled {
            return fail("probation-stall-awake-only", format!("stalled {} after {} ms awake with nothing said (the stall is {STALL} ms)", r.after.stalled, s.awake - s.last_line));
        }
        let through = s.healthy_since.is_some_and(|since| s.awake - since >= PROBATION);
        if r.after.through != through {
            return fail("probation-through-awake-only", format!("through {} after {:?} ms awake healthy (the probation is {PROBATION} ms)", r.after.through, s.healthy_since.map(|since| s.awake - since)));
        }
        if !s.hub_over && s.hub.is_none() && r.after.hub.is_some() {
            return fail("probation-hub-awake-only", format!("the end of the hub's stage is {:?} with nothing asked since it was last healthy", r.after.hub));
        }
        if let (ProbAct::Healthz { answer, failing }, Some(want)) = (action, expected_hub) {
            let got = r.after.hub.as_deref().unwrap_or_default();
            let ok = match want {
                None => got == "going",
                Some(Ok(Answer::Waiting)) => got == "on:waiting",
                Some(Ok(Answer::Draining)) => got == "on:draining",
                Some(Ok(Answer::Starting)) => got == "on:starting",
                Some(Ok(_)) => got == "passed",
                Some(Err("degraded")) => got == "failed:degraded",
                // It says what failed last: the answer, or that none came.
                Some(Err(_)) if answer == Answer::Silent => got == "failed:nothing",
                Some(Err(_)) => got.starts_with("failed:{"),
            };
            if !ok {
                let how = if failing { ", failing," } else { "" };
                return fail("probation-hub-awake-only", format!("/healthz said {answer:?}{how} at {} ms awake, at the end of the hub's stage: {got:?}, want {want:?}", s.awake));
            }
            match want {
                Some(Ok(_)) if failed_before => s.reached.push((step, "hub-passed-after-a-failure")),
                Some(Err("grace")) => s.reached.push((step, "hub-failed-past-the-grace")),
                Some(Err("unanswered")) => s.reached.push((step, "hub-failed-unanswered")),
                _ => {}
            }
        }
        if let ProbAct::Healthz { answer, failing } = action {
            let got = r.after.gateway.as_deref();
            let ok = match (&expected_gateway, got) {
                (None, Some("going")) => true,
                (Some(Ok(())), Some("passed")) => true,
                (Some(Err(why)), Some(said)) if said.starts_with("failed:") => {
                    let said = &said["failed:".len()..];
                    match *why {
                        "starting" => said.starts_with("gateway_upgrade starting for longer"),
                        "drain" => said.contains("did not make way"),
                        "unanswered" => said.starts_with("nothing"),
                        "grace" => said.starts_with('{') && said.contains(" s while the gateway was "),
                        "on-and-off" => said.starts_with("failures on and off"),
                        _ => said.starts_with("gateway_upgrade degraded"),
                    }
                }
                _ => r.before.gateway.as_deref() != Some("going"),
            };
            if !ok {
                let how = if failing { ", failing," } else { "" };
                return fail("probation-gateway-awake-only", format!("/healthz said {answer:?}{how} at {} ms awake: the stage {got:?}, want {expected_gateway:?}", s.awake));
            }
            match expected_gateway {
                Some(Ok(())) => {
                    s.reached.push((step, "gateway-passed"));
                    if failed_before {
                        s.reached.push((step, "gateway-passed-after-a-failure"));
                    }
                }
                Some(Err("starting" | "drain")) => s.reached.push((step, "gateway-failed-for-time")),
                Some(Err("grace")) => s.reached.push((step, "gateway-failed-past-the-grace")),
                Some(Err("on-and-off")) => s.reached.push((step, "gateway-failed-on-and-off")),
                _ => {}
            }
        }
        if r.after.through && !r.before.through {
            s.reached.push((step, "through-probation"));
        }
        if r.after.stalled && !r.before.stalled {
            s.reached.push((step, "stalled"));
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, ProbState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}
