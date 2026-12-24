//! `probation-sleep`: `pill-watchdog`'s probation clocks, its own
//! (`Said::hear`, [`stalled`], [`through_probation`]) and its gateway's
//! stage ([`GatewayProbe`]), driven through a [`VirtualClock`] on which the
//! machine is awake for a while, then sleeps (a laptop's lid shut, a VM
//! suspended), then wakes.
//!
//! The watchdog judges every wait by [`Instant`]s, which count the time the
//! machine was awake (`CLOCK_MONOTONIC` on Linux, `CLOCK_UPTIME_RAW` on
//! macOS): here each is the trial's first instant plus the clock's awake
//! time. The hub says lines on its pipe (healthy, a beat, booting again,
//! something with no phase), `/healthz` answers in the gateway's stage, and
//! the clock moves awake or asleep. Held, after every step, of the real
//! functions' verdicts:
//!
//! - a hub is stalled exactly when it has said nothing for longer than the
//!   stall in awake time (`probation-stall-awake-only`);
//! - its own stage is through exactly when it has been healthy, without a
//!   break, for the whole probation in awake time
//!   (`probation-through-awake-only`);
//! - the gateway's stage passes only once the gateway has been ready, without
//!   a break, for the whole settle, and fails for a budget only once that
//!   budget is spent in awake time, at the first answer after it is
//!   (`probation-gateway-awake-only`);
//! - a sleep, however long, changes no verdict, nor the watchdog's clock: a
//!   probation is neither passed nor failed by the machine being asleep,
//!   and no wait of the gateway's stage runs down while it is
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

use pill_watchdog::{stalled, through_probation, GatewayBudgets, GatewayProbe, GatewayUpgrade, Said};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::fail;
use crate::sim::VirtualClock;

pub const BUG: &str = "sleep-counts-as-awake";
const HOST: &str = "watchdog";
/// The watchdog's waits (ms), short enough for a trial to spend each: the
/// hub's a hundredth of its defaults, the gateway's stage's shorter still.
const STALL: u64 = 3_000;
const PROBATION: u64 = 6_000;
const DRAIN: u64 = 5_000;
const START: u64 = 2_000;
const SETTLE: u64 = 300;
/// `/healthz` unanswered this many times in a row fails the stage.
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
    /// The hub is through its own stage: the gateway's begins, the gateway
    /// said `said`.
    Gateway { said: Answer },
    /// `/healthz` answers, in the gateway's stage.
    Healthz { answer: Answer },
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Verdicts {
    /// The watchdog's clock: ms since the trial's first instant, as its
    /// `Instant`s say.
    pub clock_ms: u64,
    pub stalled: bool,
    pub through: bool,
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

fn health(answer: Answer) -> Option<Value> {
    let word = match answer {
        Answer::Silent => return None,
        Answer::Ready => "ready",
        Answer::Waiting => "waiting",
        Answer::Draining => "draining",
        Answer::Starting => "starting",
        Answer::Degraded => "degraded",
    };
    Some(json!({ "status": 200, "ok": true, "phase": "healthy", "gateway_upgrade": word }))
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
            ProbAct::Gateway { said } => {
                let word = match said {
                    Answer::Starting => GatewayUpgrade::Starting,
                    Answer::Draining => GatewayUpgrade::Draining,
                    _ => GatewayUpgrade::Waiting,
                };
                self.probe = Some(GatewayProbe::new_at(word, self.now()));
                self.gateway = Some("going".into());
            }
            ProbAct::Healthz { answer } => {
                let now = self.now();
                if let Some(probe) = self.probe.as_mut() {
                    match probe.hear(health(answer), now, budgets()) {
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
                }
            }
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
        Ok(ProbApp { clock: VirtualClock::new(0), base, said, probe: None, gateway: None, bug: ctx.bug.as_deref() == Some(BUG) })
    }

    fn act(&self, app: &mut ProbApp, action: ProbAct, _ctx: &HostCtx) -> Result<ProbReply, Failure> {
        Ok(app.apply(action))
    }

    fn observe(&self, app: &ProbApp, _ctx: &HostCtx) -> Option<Value> {
        Some(json!({ "verdicts": app.verdicts(), "awake_ms": app.clock.active_elapsed(), "slept_ms": app.clock.slept_ms(), "phase": app.said.phase }))
    }
}

/// The test's own count of awake time, as the watchdog should judge it.
#[derive(Clone, Debug, Default, Serialize)]
pub struct ProbState {
    awake: u64,
    last_line: u64,
    healthy_since: Option<u64>,
    /// The gateway's stage: begun at, the gateway first said starting at,
    /// ready since, unanswered in a row; over once a verdict came.
    stage: Option<(u64, Option<u64>, Option<u64>, u32)>,
    stage_over: bool,
    reached: Vec<(usize, &'static str)>,
}

/// Each label, with its `cover:` floor (%): `tear-cover-calibrate.mjs`'s
/// over seeds 1..12, held on 13..24 (TEAR-W7-FU1). The gateway's verdicts,
/// under 5% on some seed, are held to one trial in 200 (`0`).
const REACHED: [(&str, f64); 7] = [
    ("stalled", 83.0),
    ("slept-on-probation", 79.0),
    ("slept-past-every-budget", 67.0),
    ("through-probation", 44.0),
    ("slept-in-gateway-stage", 5.0),
    ("gateway-passed", 0.0),
    ("gateway-failed-for-time", 0.0),
];

pub struct ProbTest;

impl Test for ProbTest {
    type State = ProbState;
    type Action = ProbAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "probation-sleep".to_owned(),
            description: Some("pill-watchdog's probation and gateway-stage clocks across sleeps: verdicts come of awake time alone, and a sleep changes none".to_owned()),
            max_steps: Some(20),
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
        if through && s.stage.is_none() && !s.stage_over {
            for said in [Answer::Waiting, Answer::Draining, Answer::Starting] {
                choices.push(Choice::exact(ProbAct::Gateway { said }).weight(2));
            }
        }
        if s.stage.is_some() {
            for (answer, weight) in [(Answer::Ready, 4), (Answer::Waiting, 2), (Answer::Draining, 1), (Answer::Starting, 2), (Answer::Degraded, 1), (Answer::Silent, 1)] {
                choices.push(Choice::exact(ProbAct::Healthz { answer }).weight(weight));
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
        let mut expected_gateway: Option<Result<bool, String>> = None;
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
                if s.stage.is_some() {
                    s.reached.push((step, "slept-in-gateway-stage"));
                }
            }
            ProbAct::Gateway { said } => {
                s.stage = Some((s.awake, (said == Answer::Starting).then_some(s.awake), None, 0));
            }
            ProbAct::Healthz { answer } => {
                if let Some((since, mut starting, mut ready, mut unanswered)) = s.stage {
                    let t = s.awake;
                    let budget = |starting: Option<u64>| match starting {
                        Some(at) if t - at > START => Some(Err("starting".to_owned())),
                        None if t - since > DRAIN => Some(Err("drain".to_owned())),
                        _ => None,
                    };
                    expected_gateway = match answer {
                        Answer::Silent => {
                            unanswered += 1;
                            if unanswered >= UNANSWERED {
                                Some(Err("unanswered".into()))
                            } else {
                                budget(starting)
                            }
                        }
                        Answer::Ready => {
                            unanswered = 0;
                            let at = *ready.get_or_insert(t);
                            (t - at >= SETTLE).then_some(Ok(true))
                        }
                        Answer::Degraded => Some(Err("degraded".into())),
                        Answer::Starting => {
                            unanswered = 0;
                            ready = None;
                            starting.get_or_insert(t);
                            budget(starting)
                        }
                        Answer::Waiting | Answer::Draining => {
                            unanswered = 0;
                            ready = None;
                            budget(starting)
                        }
                    };
                    s.stage = Some((since, starting, ready, unanswered));
                    if expected_gateway.is_some() {
                        s.stage = None;
                        s.stage_over = true;
                    }
                }
            }
        }
        let stalled = s.awake - s.last_line > STALL;
        if r.after.stalled != stalled {
            return fail("probation-stall-awake-only", format!("stalled {} after {} ms awake with nothing said (the stall is {STALL} ms)", r.after.stalled, s.awake - s.last_line));
        }
        let through = s.healthy_since.is_some_and(|since| s.awake - since >= PROBATION);
        if r.after.through != through {
            return fail("probation-through-awake-only", format!("through {} after {:?} ms awake healthy (the probation is {PROBATION} ms)", r.after.through, s.healthy_since.map(|since| s.awake - since)));
        }
        if let ProbAct::Healthz { answer } = action {
            let got = r.after.gateway.as_deref();
            let ok = match (&expected_gateway, got) {
                (None, Some("going")) => true,
                (Some(Ok(_)), Some("passed")) => true,
                (Some(Err(why)), Some(said)) if said.starts_with("failed:") => {
                    let said = &said["failed:".len()..];
                    match why.as_str() {
                        "starting" => said.contains("starting for longer"),
                        "drain" => said.contains("did not make way"),
                        "unanswered" => said.starts_with("nothing"),
                        _ => said.contains("degraded"),
                    }
                }
                _ => r.before.gateway.as_deref() != Some("going"),
            };
            if !ok {
                return fail("probation-gateway-awake-only", format!("/healthz said {answer:?} at {} ms awake: the stage {got:?}, want {expected_gateway:?}", s.awake));
            }
            match expected_gateway {
                Some(Ok(_)) => s.reached.push((step, "gateway-passed")),
                Some(Err(why)) if why == "starting" || why == "drain" => s.reached.push((step, "gateway-failed-for-time")),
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
