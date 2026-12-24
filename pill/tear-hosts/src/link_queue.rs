//! `node-link`: the queues a node keeps for its line to the hub
//! (`pill_proto::link_queue`, the very ones `pill-node`'s link drains),
//! driven turn by turn on a clock only the test moves.
//!
//! Jobs print (in pieces that overflow [`JOB_HELD`] within a few steps) and
//! end; routines' watchers flood events past [`ROUTINE_EVENTS_HELD`] and
//! their states and results come between; reads answer with small and
//! large bulk frames. A writer's turn takes what each queue gives
//! (`JobLines::take`, `RoutineLines::take`, `BulkLines::take_kept`), and may
//! give the line to something urgent first, putting bulk frames it took
//! back (`BulkLines::put_back`). Time passes in half seconds, seconds, half
//! a bulk frame's time to live and past it.
//!
//! The test keeps its own ledger of what went in and when, and holds what
//! comes out to it:
//!
//! - a job's start comes before what it printed, its end after all of it,
//!   and neither is ever dropped; what overflowed is said skipped, before
//!   the end, to the byte; a job holds at most [`JOB_HELD`] bytes (and one
//!   skip marker) (`job-markers-never-dropped`);
//! - a routine's result is never dropped, however many states come; every
//!   line of a watcher's events is either sent or counted dropped in the
//!   next event sent (`routine-control-and-drops-sound`);
//! - no bulk frame is sent past [`BULK_TTL`] of when it was first put, put
//!   back or not; every one let go is counted; the queue never holds more
//!   than [`BULK_LIMIT`]; a large frame waits at most [`BULK_SMALL_BURST`]
//!   turns of small ones (`bulk-ttl-and-fairness`, `bulk-large-not-starved`).
//!
//! Planted bug `bulk-put-back-resets-age`: frames the writer puts back are
//! stamped with the time they were put back, not when they were first put,
//! so one taken and put back outlives its time to live and is sent stale.

use std::time::{Duration, Instant};

use pill_proto::link_queue::{BulkLines, BulkTaken, JobLines, RoutineLines, BULK_LIMIT, BULK_SMALL_BURST, BULK_TURN_BYTES, JOB_HELD, JOB_TURN, ROUTINE_TURN};
use pill_proto::wire::{FilePiece, JobOut, JobOutKind, JobStream, NodeFrame, RoutineScriptResultFrame, RoutineScriptStage, RoutineWatchEventFrame, RoutineWatchStateFrame, SearchFound, BULK_TTL};
use pill_proto::{JobId, RoutineId, RoutineWatchReport};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

pub const BUG: &str = "bulk-put-back-resets-age";
const HOST: &str = "node";
const JOBS: usize = 3;
const ROUTINES: usize = 2;
/// A job prints in pieces of these sizes: two of the larger overflow
/// [`JOB_HELD`].
const PRINTS: [usize; 2] = [64 * 1024, 200 * 1024];
/// A bulk frame's time to live, in ms.
const TTL_MS: u64 = BULK_TTL.as_millis() as u64;
/// The skip marker a job's line says (`JobLine::skip_said`).
const SKIP_HEAD: &str = "\n... ";
const SKIP_TAIL: &str = " bytes skipped\n";

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Bulk {
    /// A small piece of a file (an interactive read).
    Small,
    /// A batch of a search's matches: always small.
    Found,
    /// A large piece of a sandbox's pull.
    Large,
    /// A listing's worth of small reads at once: four turns of them.
    SmallBurst,
    /// A runaway read: [`BULK_LIMIT`] and more small frames at once.
    Flood,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum LinkAct {
    JobStart { j: usize },
    /// Job `j` prints a piece of [`PRINTS`]`[size]` bytes.
    JobPrint { j: usize, size: usize },
    JobEnd { j: usize },
    /// Routine `r`'s state (a flood of them, past what is held) or a
    /// script's result.
    RoutineControl { r: usize, result: bool, flood: bool },
    /// Routine `r`'s watcher says `burst` events.
    RoutineEvent { r: usize, burst: usize },
    BulkPut { kind: Bulk },
    /// One writer's turn; with `preempt`, it sends only that many of the
    /// bulk frames it took and puts the rest back.
    TakeTurn { preempt: Option<usize> },
    Pass { ms: u64 },
}

/// A job's frame as it went out.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct JobSent {
    pub j: usize,
    /// `started`, `printed`, `skip` (its marker, `bytes` it says), `end`.
    pub kind: String,
    pub bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EventSent {
    pub r: usize,
    pub seq: u64,
    pub lines: u64,
    pub dropped: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct LinkReply {
    pub now_ms: u64,
    pub jobs_sent: Vec<JobSent>,
    /// What each job holds after the action, in bytes.
    pub job_held: Vec<usize>,
    /// Results sent, by number, in order; states sent, counted.
    pub results_sent: Vec<u64>,
    pub states_sent: usize,
    pub events_sent: Vec<EventSent>,
    /// After the action, for each routine: lines its held events carry, and
    /// lines let go not yet said.
    pub routine_held: Vec<u64>,
    pub routine_lost: Vec<u64>,
    /// Bulk frames sent, by number, in order.
    pub bulk_sent: Vec<usize>,
    /// What the turn took: `small`, `large` or `none`.
    pub bulk_took: String,
    /// Whether a large frame waited (past its time or not, after the
    /// queue let go of expired ones) when the turn began.
    pub large_waiting: bool,
    pub put_back: usize,
    /// Frames let go past their time to live on this action.
    pub expired: usize,
    pub bulk_len: usize,
    /// Frames put on this action, by number, and when.
    pub bulk_put: Vec<usize>,
    /// Frames the queue let go to stay within [`BULK_LIMIT`] on this
    /// action's puts: how many fewer wait than were there and were put.
    pub limit_dropped: usize,
}

pub struct LinkApp {
    jobs: JobLines,
    routines: RoutineLines,
    bulk: BulkLines,
    origin: Instant,
    now_ms: u64,
    job_ids: Vec<JobId>,
    routine_ids: Vec<RoutineId>,
    /// Each routine's next event's seq; results said so far.
    seqs: Vec<u64>,
    results: u64,
    /// Bulk frames put so far: each is numbered by its order.
    bulk_count: usize,
    bug: bool,
}

/// An id the trial names by number (`n` from 1), in the shape the record's
/// ids have.
fn fixed<T: std::str::FromStr>(prefix: &str, n: usize) -> T
where
    T::Err: std::fmt::Debug,
{
    format!("{prefix}01JD{n:022}").parse().expect("a fixed id")
}

/// The number a bulk frame's id ends with.
fn bulk_number(frame: &NodeFrame) -> usize {
    let id = match frame {
        NodeFrame::FilePiece(piece) => piece.id.as_str(),
        NodeFrame::SearchFound(found) => found.id.as_str(),
        _ => "",
    };
    id.rsplit('-').next().and_then(|n| n.parse().ok()).unwrap_or(usize::MAX)
}

impl LinkApp {
    fn now(&self) -> Instant {
        self.origin + Duration::from_millis(self.now_ms)
    }

    fn job_of(&self, id: &JobId) -> usize {
        self.job_ids.iter().position(|j| j == id).unwrap_or(usize::MAX)
    }

    fn routine_of(&self, id: &RoutineId) -> usize {
        self.routine_ids.iter().position(|r| r == id).unwrap_or(usize::MAX)
    }

    fn put_bulk(&mut self, kind: Bulk, reply: &mut LinkReply) {
        let now = self.now();
        let before = self.bulk.len();
        let one = |app: &mut LinkApp, kind: Bulk| {
            app.bulk_count += 1;
            let n = app.bulk_count;
            let (frame, size) = match kind {
                Bulk::Small | Bulk::Flood | Bulk::SmallBurst => (NodeFrame::FilePiece(FilePiece { id: format!("files-read-{n}"), base64: Some("A".repeat(1024)), length: 1024, ..Default::default() }), 1024),
                Bulk::Found => (NodeFrame::SearchFound(SearchFound { id: format!("search-{n}"), ..Default::default() }), 64),
                Bulk::Large => {
                    let bytes = 200 * 1024;
                    (NodeFrame::FilePiece(FilePiece { id: format!("sandbox-pull-{n}"), base64: Some("A".repeat(bytes)), length: bytes as u64, ..Default::default() }), bytes)
                }
            };
            app.bulk.put(frame, size, now);
            n
        };
        let many = match kind {
            Bulk::Flood => BULK_LIMIT + 5,
            Bulk::SmallBurst => 4 * pill_proto::link_queue::BULK_SMALL_TURN,
            _ => 0,
        };
        if many > 0 {
            for _ in 0..many {
                reply.bulk_put.push(one(self, kind));
            }
        } else {
            reply.bulk_put.push(one(self, kind));
        }
        reply.limit_dropped = before + reply.bulk_put.len() - self.bulk.len();
    }

    fn turn(&mut self, preempt: Option<usize>, reply: &mut LinkReply) {
        let now = self.now();
        let (frames, _) = self.jobs.take(JOB_TURN, now);
        for frame in frames {
            let NodeFrame::JobOut(JobOut { job, out }) = frame else { continue };
            let j = self.job_of(&job);
            let (kind, bytes) = match out {
                JobOutKind::Started => ("started", 0),
                JobOutKind::Printed { stream: JobStream::Stderr, text } if text.starts_with(SKIP_HEAD) && text.ends_with(SKIP_TAIL) => {
                    let said = text[SKIP_HEAD.len()..text.len() - SKIP_TAIL.len()].parse().unwrap_or(u64::MAX);
                    ("skip", said)
                }
                JobOutKind::Printed { text, .. } => ("printed", text.len() as u64),
                JobOutKind::Ended { .. } | JobOutKind::Failed { .. } => ("end", 0),
            };
            reply.jobs_sent.push(JobSent { j, kind: kind.to_owned(), bytes });
        }
        let (frames, _) = self.routines.take(ROUTINE_TURN, now);
        for frame in frames {
            match frame {
                NodeFrame::RoutineScriptResult(result) => reply.results_sent.push(result.duration_ms),
                NodeFrame::RoutineWatchState(_) => reply.states_sent += 1,
                NodeFrame::RoutineWatchEvent(event) => {
                    reply.events_sent.push(EventSent { r: self.routine_of(&event.routine), seq: event.seq, lines: event.payloads.len() as u64, dropped: u64::from(event.dropped) });
                }
                _ => {}
            }
        }
        // Whether a large frame within its time waits, read without letting
        // anything go: `take_kept` lets go of expired frames itself, as the
        // link relies on.
        reply.large_waiting = self.bulk.large.iter().any(|(_, _, at)| now.saturating_duration_since(*at) <= BULK_TTL);
        let (mut taken, _) = self.bulk.take_kept(BULK_TURN_BYTES, now);
        reply.bulk_took = match taken.first() {
            Some(first) if first.small => "small",
            Some(_) => "large",
            None => "none",
        }
        .to_owned();
        if let Some(keep) = preempt {
            if taken.len() > keep {
                let mut rest: Vec<BulkTaken> = taken.split_off(keep);
                if self.bug {
                    for frame in &mut rest {
                        frame.at = now;
                    }
                }
                reply.put_back = rest.len();
                self.bulk.put_back(rest);
            }
        }
        reply.bulk_sent = taken.iter().map(|t| bulk_number(&t.frame)).collect();
    }

    fn apply(&mut self, action: LinkAct) -> LinkReply {
        let mut reply = LinkReply::default();
        let now_ms = self.now_ms;
        match action {
            LinkAct::JobStart { j } => self.jobs.put(JobOut { job: self.job_ids[j].clone(), out: JobOutKind::Started }),
            LinkAct::JobPrint { j, size } => {
                let text = "x".repeat(PRINTS[size]);
                self.jobs.put(JobOut { job: self.job_ids[j].clone(), out: JobOutKind::Printed { stream: JobStream::Stdout, text } });
            }
            LinkAct::JobEnd { j } => self.jobs.put(JobOut { job: self.job_ids[j].clone(), out: JobOutKind::Ended { exit_code: Some(0), stopped: false } }),
            LinkAct::RoutineControl { r, result, flood } => {
                let routine = self.routine_ids[r].clone();
                if result {
                    self.results += 1;
                    // The result's number rides in its duration: the only
                    // field the trial reads back.
                    self.routines.put(NodeFrame::RoutineScriptResult(RoutineScriptResultFrame {
                        run: fixed("run_", self.results as usize),
                        routine,
                        stage: RoutineScriptStage::Script,
                        duration_ms: self.results,
                        exit_code: Some(0),
                        timed_out: false,
                        cancelled: false,
                        stdout: String::new(),
                        stderr: String::new(),
                        gate: None,
                        error: None,
                    }));
                } else {
                    let count = if flood { pill_proto::link_queue::ROUTINE_CONTROL_HELD + 100 } else { 1 };
                    for _ in 0..count {
                        self.routines.put(NodeFrame::RoutineWatchState(RoutineWatchStateFrame {
                            routine: routine.clone(),
                            fingerprint: "fp".into(),
                            instance: 1,
                            report: RoutineWatchReport::Stopped { reason: None },
                            parked: false,
                            capacity_limit: false,
                            pid: None,
                            at: 0,
                        }));
                    }
                }
            }
            LinkAct::RoutineEvent { r, burst } => {
                for _ in 0..burst {
                    self.seqs[r] += 1;
                    self.routines.put(NodeFrame::RoutineWatchEvent(RoutineWatchEventFrame {
                        routine: self.routine_ids[r].clone(),
                        fingerprint: "fp".into(),
                        instance: 1,
                        seq: self.seqs[r],
                        at: 0,
                        payloads: vec!["y".repeat(6 * 1024), "z".repeat(1024)],
                        dropped: 0,
                    }));
                }
            }
            LinkAct::BulkPut { kind } => self.put_bulk(kind, &mut reply),
            LinkAct::TakeTurn { preempt } => self.turn(preempt, &mut reply),
            LinkAct::Pass { ms } => self.now_ms += ms,
        }
        reply.now_ms = if matches!(action, LinkAct::Pass { .. }) { self.now_ms } else { now_ms };
        reply.job_held = self.job_ids.iter().map(|id| self.jobs.lines.get(id).map_or(0, |line| line.bytes)).collect();
        reply.routine_held = self
            .routine_ids
            .iter()
            .map(|id| self.routines.lines.get(id).map_or(0, |line| line.events.iter().map(|e| e.payloads.len() as u64).sum()))
            .collect();
        reply.routine_lost = self.routine_ids.iter().map(|id| self.routines.lines.get(id).map_or(0, |line| u64::from(line.lost))).collect();
        // Said once, as the link says it in its log, then taken.
        reply.expired = self.bulk.expired.take().map_or(0, |(dropped, _)| dropped);
        reply.bulk_len = self.bulk.len();
        reply
    }
}

pub struct LinkHost;

impl Host for LinkHost {
    type App = LinkApp;
    type Action = LinkAct;
    type Reply = LinkReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<LinkApp, Failure> {
        Ok(LinkApp {
            jobs: JobLines::default(),
            routines: RoutineLines::default(),
            bulk: BulkLines::default(),
            // The one reading of the clock: only time since it is used.
            origin: Instant::now(),
            now_ms: 0,
            job_ids: (1..=JOBS).map(|n| fixed("job_", n)).collect(),
            routine_ids: (1..=ROUTINES).map(|n| fixed("rtn_", n)).collect(),
            seqs: vec![0; ROUTINES],
            results: 0,
            bulk_count: 0,
            bug: ctx.bug.as_deref() == Some(BUG),
        })
    }

    fn act(&self, app: &mut LinkApp, action: LinkAct, _ctx: &HostCtx) -> Result<LinkReply, Failure> {
        Ok(app.apply(action))
    }

    fn observe(&self, app: &LinkApp, _ctx: &HostCtx) -> Option<Value> {
        let held: Vec<usize> = app.job_ids.iter().map(|id| app.jobs.lines.get(id).map_or(0, |line| line.bytes)).collect();
        Some(serde_json::json!({ "now_ms": app.now_ms, "job_held": held, "control": app.routines.control.len(), "small": app.bulk.small.len(), "large": app.bulk.large.len(), "streak": app.bulk.small_streak }))
    }
}

/// A job as the test saw it go in and come out.
#[derive(Clone, Debug, Default, Serialize)]
pub struct JobLedger {
    started: bool,
    ended: bool,
    put_bytes: u64,
    sent_started: bool,
    sent_end: bool,
    sent_bytes: u64,
    skipped_said: u64,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct LinkState {
    now_ms: u64,
    jobs: Vec<JobLedger>,
    results_put: u64,
    results_sent: Vec<u64>,
    lines_put: Vec<u64>,
    lines_sent: Vec<u64>,
    dropped_said: Vec<u64>,
    last_seq: Vec<u64>,
    /// When each bulk frame was first put, by its number (from 1).
    bulk_at: Vec<u64>,
    bulk_sent: u64,
    bulk_expired: u64,
    /// Frames let go to stay within [`BULK_LIMIT`], as the queue's length
    /// says (one for each put while full).
    limit_dropped: u64,
    /// Turns in a row small frames took while a large one waited.
    small_streak: usize,
    reached: Vec<(usize, &'static str)>,
}

const REACHED: [&str; 6] = ["job-overflow-skipped", "job-end-after-skip", "routine-event-dropped", "bulk-preempt-put-back", "bulk-expired", "bulk-large-after-burst"];

fn fail(name: &str, message: String) -> Result<(), Failure> {
    Err(Failure::assert(name, message))
}

pub struct LinkTest;

impl Test for LinkTest {
    type State = LinkState;
    type Action = LinkAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "node-link".to_owned(),
            description: Some("A node's job, routine and bulk queues drained turn by turn on a virtual clock: markers and results never dropped, drops said, no stale bulk, no starved large frame".to_owned()),
            max_steps: Some(24),
            bug: Some(BUG.to_owned()),
            services: None,
            hosts: vec![HOST.to_owned()],
            concurrency: None,
            allow_pending: None,
            processes: None,
            cover: Some(REACHED.iter().map(|label| CoverRequirement { label: (*label).to_owned(), min_percent: 0.0 }).collect()),
        }
    }

    fn hosts(&self) -> Hosts {
        Hosts::new().host(HOST, LinkHost)
    }

    fn state(&self) -> LinkState {
        LinkState {
            jobs: vec![JobLedger::default(); JOBS],
            lines_put: vec![0; ROUTINES],
            lines_sent: vec![0; ROUTINES],
            dropped_said: vec![0; ROUTINES],
            last_seq: vec![0; ROUTINES],
            ..LinkState::default()
        }
    }

    fn choices(&self, w: &World<'_, LinkState>) -> Vec<Choice<LinkAct>> {
        let mut choices = Vec::new();
        for (j, job) in w.state.jobs.iter().enumerate() {
            if !job.started {
                choices.push(Choice::exact(LinkAct::JobStart { j }));
            } else if !job.ended {
                // A job that printed past what is held ends soon, so its
                // end comes after its skip.
                let overflowed = job.put_bytes > JOB_HELD as u64;
                choices.push(Choice::exact(LinkAct::JobPrint { j, size: 0 }));
                choices.push(Choice::exact(LinkAct::JobPrint { j, size: 1 }).weight(if overflowed { 1 } else { 3 }));
                choices.push(Choice::exact(LinkAct::JobEnd { j }).weight(if overflowed { 6 } else { 1 }));
            }
        }
        // An ended job whose end has not gone out: turns drain it.
        let draining = w.state.jobs.iter().any(|job| job.ended && !job.sent_end);
        for r in 0..ROUTINES {
            choices.push(Choice::exact(LinkAct::RoutineControl { r, result: true, flood: false }));
            choices.push(Choice::exact(LinkAct::RoutineControl { r, result: false, flood: false }));
            choices.push(Choice::exact(LinkAct::RoutineEvent { r, burst: 1 }));
            choices.push(Choice::exact(LinkAct::RoutineEvent { r, burst: 20 }));
        }
        choices.push(Choice::exact(LinkAct::RoutineControl { r: 0, result: false, flood: true }));
        for kind in [Bulk::Small, Bulk::Found, Bulk::Large, Bulk::SmallBurst] {
            choices.push(Choice::exact(LinkAct::BulkPut { kind }).weight(2));
        }
        choices.push(Choice::exact(LinkAct::BulkPut { kind: Bulk::Flood }));
        // Turns come often while small and large frames both wait, so a
        // large one's turn after a burst of small ones is reached.
        let app = w.app::<LinkApp>(HOST);
        let both = !app.bulk.small.is_empty() && !app.bulk.large.is_empty();
        for preempt in [None, Some(0), Some(1)] {
            choices.push(Choice::exact(LinkAct::TakeTurn { preempt }).weight(if both || draining { 8 } else { 3 }));
        }
        for (ms, weight) in [(500, 1), (1_000, 1), (TTL_MS / 2 + 1_000, 2), (TTL_MS + 1_000, 1)] {
            choices.push(Choice::exact(LinkAct::Pass { ms }).weight(weight));
        }
        choices
    }

    fn act(&self, w: &mut World<'_, LinkState>, action: LinkAct) -> Result<(), Failure> {
        let s = &mut w.state;
        match action {
            LinkAct::JobStart { j } => s.jobs[j].started = true,
            LinkAct::JobPrint { j, size } => s.jobs[j].put_bytes += PRINTS[size] as u64,
            LinkAct::JobEnd { j } => s.jobs[j].ended = true,
            LinkAct::RoutineControl { result: true, .. } => s.results_put += 1,
            LinkAct::RoutineEvent { r, burst } => s.lines_put[r] += 2 * burst as u64,
            _ => {}
        }
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, LinkState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: LinkAct = sent.decode()?;
        let r: LinkReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        s.now_ms = r.now_ms;
        for n in &r.bulk_put {
            if s.bulk_at.len() + 1 != *n {
                return fail("bulk-ttl-and-fairness", format!("bulk frame {n} was put out of order"));
            }
            s.bulk_at.push(r.now_ms);
        }
        if r.limit_dropped > 0 && r.bulk_len != BULK_LIMIT {
            return fail("bulk-ttl-and-fairness", format!("{} bulk frames were let go for room while only {} wait, under {BULK_LIMIT}", r.limit_dropped, r.bulk_len));
        }
        s.limit_dropped += r.limit_dropped as u64;

        // Jobs: start first, end last, nothing after it, overflow said.
        for out in &r.jobs_sent {
            let name = format!("j{}", out.j + 1);
            let Some(job) = s.jobs.get_mut(out.j) else {
                return fail("job-markers-never-dropped", format!("a frame of a job never started: {out:?}"));
            };
            if job.sent_end {
                return fail("job-markers-never-dropped", format!("{name} sent {} after its end", out.kind));
            }
            match out.kind.as_str() {
                "started" => job.sent_started = true,
                _ if !job.sent_started => return fail("job-markers-never-dropped", format!("{name} sent {} before its start", out.kind)),
                "printed" => job.sent_bytes += out.bytes,
                "skip" => {
                    job.skipped_said += out.bytes;
                    s.reached.push((step, "job-overflow-skipped"));
                }
                _ => {
                    if job.sent_bytes + job.skipped_said != job.put_bytes {
                        return fail(
                            "job-markers-never-dropped",
                            format!("{name} ended having sent {} bytes and said {} skipped of {} printed", job.sent_bytes, job.skipped_said, job.put_bytes),
                        );
                    }
                    if job.skipped_said > 0 {
                        s.reached.push((step, "job-end-after-skip"));
                    }
                    job.sent_end = true;
                }
            }
        }
        for (j, held) in r.job_held.iter().enumerate() {
            // At most JOB_HELD of what it printed, and one skip marker.
            if *held > JOB_HELD + 64 {
                return fail("job-markers-never-dropped", format!("j{} holds {held} bytes, past {JOB_HELD}", j + 1));
            }
        }
        if let LinkAct::TakeTurn { .. } = action {
            for (j, job) in s.jobs.iter().enumerate() {
                // Its queue empty, everything it was given has gone out.
                if r.job_held[j] == 0 && job.ended && !job.sent_end && r.jobs_sent.iter().all(|o| o.j != j) && job.sent_started {
                    // Held nothing and sent no end yet this turn: its end
                    // may still wait on its rate only while it holds bytes.
                    return fail("job-markers-never-dropped", format!("j{} ended, holds nothing, and its end never went out", j + 1));
                }
                if job.started && !job.sent_started {
                    return fail("job-markers-never-dropped", format!("j{}'s start never went out", j + 1));
                }
            }
        }

        // Routines: results never dropped, every line sent or said dropped.
        s.results_sent.extend(r.results_sent.iter().copied());
        if let LinkAct::TakeTurn { .. } = action {
            let all: Vec<u64> = (1..=s.results_put).collect();
            if s.results_sent != all {
                return fail("routine-control-and-drops-sound", format!("results put 1..={} but sent {:?}", s.results_put, s.results_sent));
            }
        }
        for event in &r.events_sent {
            if event.seq <= s.last_seq[event.r] {
                return fail("routine-control-and-drops-sound", format!("r{}'s event {} went out after {}", event.r + 1, event.seq, s.last_seq[event.r]));
            }
            s.last_seq[event.r] = event.seq;
            s.lines_sent[event.r] += event.lines;
            s.dropped_said[event.r] += event.dropped;
            if event.dropped > 0 {
                s.reached.push((step, "routine-event-dropped"));
            }
        }
        for routine in 0..ROUTINES {
            let accounted = s.lines_sent[routine] + s.dropped_said[routine] + r.routine_held[routine] + r.routine_lost[routine];
            if accounted != s.lines_put[routine] {
                return fail(
                    "routine-control-and-drops-sound",
                    format!(
                        "r{}: {} lines put, but {} sent + {} said dropped + {} held + {} let go unsaid",
                        routine + 1,
                        s.lines_put[routine],
                        s.lines_sent[routine],
                        s.dropped_said[routine],
                        r.routine_held[routine],
                        r.routine_lost[routine]
                    ),
                );
            }
        }

        // Bulk: none stale, every one accounted for, none starved.
        for n in &r.bulk_sent {
            let Some(at) = n.checked_sub(1).and_then(|i| s.bulk_at.get(i)) else {
                return fail("bulk-ttl-and-fairness", format!("bulk frame {n} went out but was never put"));
            };
            let age = r.now_ms - at;
            if age > TTL_MS {
                return fail("bulk-ttl-and-fairness", format!("bulk frame {n} went out {age} ms after it was put, past its {TTL_MS} ms"));
            }
        }
        s.bulk_sent += r.bulk_sent.len() as u64;
        s.bulk_expired += r.expired as u64;
        if r.expired > 0 {
            s.reached.push((step, "bulk-expired"));
        }
        if r.put_back > 0 {
            s.reached.push((step, "bulk-preempt-put-back"));
        }
        if r.bulk_len > BULK_LIMIT {
            return fail("bulk-ttl-and-fairness", format!("{} bulk frames wait, past {BULK_LIMIT}", r.bulk_len));
        }
        let put = s.bulk_at.len() as u64;
        let accounted = s.bulk_sent + s.bulk_expired + s.limit_dropped + r.bulk_len as u64;
        if accounted != put {
            return fail(
                "bulk-ttl-and-fairness",
                format!("{put} bulk frames put, but {} sent + {} expired + {} let go for room + {} waiting", s.bulk_sent, s.bulk_expired, s.limit_dropped, r.bulk_len),
            );
        }
        if let LinkAct::TakeTurn { .. } = action {
            match r.bulk_took.as_str() {
                "small" if r.large_waiting => {
                    s.small_streak += 1;
                    if s.small_streak > BULK_SMALL_BURST {
                        return fail("bulk-large-not-starved", format!("small frames took {} turns in a row while a large one waited", s.small_streak));
                    }
                }
                "large" => {
                    if s.small_streak == BULK_SMALL_BURST {
                        s.reached.push((step, "bulk-large-after-burst"));
                    }
                    s.small_streak = 0;
                }
                _ => s.small_streak = 0,
            }
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, LinkState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}
