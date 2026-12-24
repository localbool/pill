//! `board-cas`: a project's board as three workers use it, against the real
//! record (`reduce/board.rs`: `write_post`'s `after`, `delete`,
//! `touch_watches` and `fire_watch`, `task_claim` and `fenced`;
//! `reduce/cascade.rs` when a worker's thread is settled).
//!
//! Workers read the newest post of `dev/hub`, post naming what they read
//! (`after`), tombstone their own posts and watch the channel; the member
//! settles a worker's thread; workers claim two tasks of `dev/tasks` and
//! complete them with the claim they hold, or held, while leases lapse.
//!
//! - **Linearizable against a reference map** (`board-cas-linearizable`):
//!   a post naming the channel's newest seq is taken, one naming any other
//!   is refused `newer_message`, and the record's newest is the reference's
//!   after every step; a seq is never given out twice, deletes or not
//!   (`board-seq-fresh`).
//! - **Watches** (`watch-no-missed-wake`): a post by another wakes every
//!   live worker watching since before it, or joins the wake still waiting
//!   in its queue; a settled worker is never woken (`watch-wake-not-to-dead`).
//! - **Claims**, held to an [`EpochFence`] per task: a live claim is held
//!   by one worker (`board-claim-exclusive`), epochs rise (`epoch-rises`),
//!   only the newest claim's epoch completes a task (`epoch-fenced`), and a
//!   claim whose lease ran out completes nothing, newer claim or not
//!   (`board-claim-fenced`).
//!
//! Planted bug `post-after-dropped`: the hub relays a worker's post without
//! its `after`, so a post naming a seq that is no longer the newest is
//! taken. `board-cas-linearizable` catches it.

use std::collections::BTreeSet;

use pill_proto::board::BoardReason;
use pill_proto::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::{breaks, command, of_kind, output, scene, scrub, tick_failed, Broken};
use crate::sim::{EpochFence, Violation};
use crate::world::{Rec, MINUTE, START};

pub const BUG: &str = "post-after-dropped";
const HOST: &str = "record";
const HUB: &str = "dev/hub";
const TASKS: &str = "dev/tasks";
const WORKERS: usize = 3;
const TASK_COUNT: usize = 2;
/// The shortest lease the board grants, in seconds.
const LEASE_S: u32 = 60;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum BoardAct {
    /// Worker `w` reads `dev/hub`'s newest seq.
    Read { w: usize },
    /// Worker `w` posts in `dev/hub`, naming the newest it last read.
    Post { w: usize },
    /// Worker `w` tombstones its newest post.
    Delete { w: usize },
    /// Worker `w` watches `dev/hub` for posts.
    Watch { w: usize },
    /// The member settles worker `w`'s thread.
    Archive { w: usize },
    /// Worker `w` claims task `t`.
    Claim { w: usize, t: usize },
    /// Worker `w` completes task `t` with the last claim it was granted.
    Complete { w: usize, t: usize },
    /// Time passes: leases may lapse.
    Pass { minutes: u32 },
    /// The hub's tick: the board's sweep lapses due claims.
    Tick,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BoardReply {
    pub ok: bool,
    pub broken: Broken,
    pub reached: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
struct Grant {
    epoch: u32,
    #[serde(skip)]
    token: String,
    /// When its lease runs out, in ms since the trial began.
    until_ms: i64,
}

pub struct BoardApp {
    rec: Rec,
    project: ProjectId,
    workers: Vec<ThreadId>,
    tasks: Vec<u64>,
    /// The reference map: `dev/hub`'s newest root.
    newest: u64,
    /// What each worker last read of it (its own posts too).
    seen: Vec<u64>,
    /// Every seq the board gave out.
    seqs: BTreeSet<u64>,
    /// Each worker's posts not yet deleted.
    own: Vec<Vec<u64>>,
    deleted_any: bool,
    watching: Vec<bool>,
    archived: Vec<bool>,
    /// The last claim each worker was granted on each task.
    held: Vec<Vec<Option<Grant>>>,
    /// Who holds each task's newest claim, and until when.
    live: Vec<Option<(usize, Millis)>>,
    done: Vec<bool>,
    fence: EpochFence<usize>,
    bug: bool,
}

impl BoardApp {
    /// `dev/hub`'s newest seq, as the record says it (0: no channel yet).
    fn newest_in_record(&self) -> Result<u64, Failure> {
        let (channels, _) = self.rec.store.board_channels(&self.project, None, false).map_err(|e| Failure::assert("board-read", scrub(&e.to_string())))?;
        Ok(channels.into_iter().find(|c| c.channel.path == HUB).map_or(0, |c| c.channel.last_seq))
    }

    /// How many matches each worker's watches have folded in.
    fn matched(&self, v: usize) -> u32 {
        self.rec.store.board_watches(&self.project, Some(&self.workers[v])).map(|ws| ws.iter().map(|w| w.matched).sum()).unwrap_or(0)
    }

    fn fresh_seq(&mut self, seq: u64, broken: &mut Broken) {
        if self.seqs.iter().next_back().is_some_and(|top| seq <= *top) || !self.seqs.insert(seq) {
            breaks(broken, "board-seq-fresh", format!("seq {seq} given out, not above every seq before it ({:?})", self.seqs.iter().next_back()));
        }
    }

    fn apply(&mut self, action: BoardAct) -> Result<BoardReply, Failure> {
        let mut broken = None;
        let mut reached = Vec::new();
        let now = self.rec.now;
        let ok = match action {
            BoardAct::Read { w } => {
                self.seen[w] = self.newest_in_record()?;
                true
            }
            BoardAct::Post { w } => {
                let after = self.seen[w];
                let mut args = json!({ "channel": HUB, "body": format!("A note from w{}", w + 1) });
                if !self.bug {
                    args["after"] = json!(after);
                }
                let before: Vec<u32> = (0..WORKERS).map(|v| self.matched(v)).collect();
                match self.rec.send(Rec::agent(&self.workers[w]), scene(command("board.post", args))?) {
                    Ok(applied) => {
                        let seq = output(&applied)["board"]["seq"].as_u64().ok_or_else(|| Failure::assert("scene", scrub(&format!("a post with no seq: {:?}", applied.output))))?;
                        if after != self.newest {
                            breaks(&mut broken, "board-cas-linearizable", format!("w{} posted naming seq {after} while {} was the newest", w + 1, self.newest));
                        }
                        self.fresh_seq(seq, &mut broken);
                        self.newest = seq;
                        self.seen[w] = seq;
                        self.own[w].push(seq);
                        reached.push(if self.deleted_any { "post-after-delete-fresh" } else { "fresh-post-accepted" }.to_owned());
                        for v in (0..WORKERS).filter(|v| *v != w) {
                            let woke = of_kind(&applied.events, EventKind::BoardWoke).any(|e| e.detail["thread"].as_str() == Some(self.workers[v].as_str()));
                            if self.archived[v] {
                                if woke {
                                    breaks(&mut broken, "watch-wake-not-to-dead", format!("w{}'s settled thread was woken by seq {seq}", v + 1));
                                } else if self.watching[v] {
                                    reached.push("dead-watcher-skipped".to_owned());
                                }
                            } else if self.watching[v] {
                                let folded = self.matched(v) > before[v];
                                if woke {
                                    reached.push("watch-woke".to_owned());
                                } else if folded {
                                    reached.push("watch-coalesced".to_owned());
                                } else {
                                    breaks(&mut broken, "watch-no-missed-wake", format!("w{} watches {HUB} and was not woken by w{}'s seq {seq}", v + 1, w + 1));
                                }
                            }
                        }
                        true
                    }
                    Err(Rejected::Board { reason: BoardReason::NewerMessage, .. }) => {
                        if after == self.newest && !self.archived[w] {
                            breaks(&mut broken, "board-cas-linearizable", format!("w{} was refused a post naming seq {after}, the newest", w + 1));
                        }
                        reached.push("stale-post-refused".to_owned());
                        false
                    }
                    Err(_) => false,
                }
            }
            BoardAct::Delete { w } => match self.own[w].last().copied() {
                Some(seq) => match self.rec.send(Rec::agent(&self.workers[w]), scene(command("board.delete", json!({ "seq": seq })))?) {
                    Ok(_) => {
                        self.own[w].pop();
                        self.deleted_any = true;
                        true
                    }
                    Err(_) => false,
                },
                None => false,
            },
            BoardAct::Watch { w } => {
                let watch = scene(command("board.watch", json!({ "scope": HUB, "on": ["post"] })))?;
                match self.rec.send(Rec::agent(&self.workers[w]), watch) {
                    Ok(_) => {
                        self.watching[w] = true;
                        true
                    }
                    Err(_) => false,
                }
            }
            BoardAct::Archive { w } => {
                let archive = scene(command("thread.archive", json!({ "thread": self.workers[w] })))?;
                let member = self.rec.member();
                match self.rec.send(member, archive) {
                    Ok(_) => {
                        self.archived[w] = true;
                        if self.live.iter().flatten().any(|(h, until)| *h == w && *until > now) {
                            reached.push("archived-holder".to_owned());
                        }
                        true
                    }
                    Err(_) => false,
                }
            }
            BoardAct::Claim { w, t } => {
                let claim = scene(command("board.task_claim", json!({ "seq": self.tasks[t], "lease": LEASE_S })))?;
                let before = self.live[t];
                match self.rec.send(Rec::agent(&self.workers[w]), claim) {
                    Ok(applied) => {
                        let grant = &output(&applied)["board"]["claim"];
                        let (Some(epoch), Some(token), Some(until)) = (grant["epoch"].as_u64(), grant["token"].as_str(), grant["until"].as_i64()) else {
                            return Err(Failure::assert("scene", scrub(&format!("a claim with no grant: {:?}", applied.output))));
                        };
                        let epoch = u32::try_from(epoch).unwrap_or(u32::MAX);
                        if let Some((holder, until)) = before {
                            if holder != w && until > now && !self.done[t] {
                                breaks(&mut broken, "board-claim-exclusive", format!("w{} claimed task {t} while w{}'s claim ran until {}", w + 1, holder + 1, until - START));
                            }
                            if holder != w && until <= now {
                                reached.push("lapsed-reclaimed".to_owned());
                            }
                        }
                        if let Err(v) = self.fence.promote(t, u64::from(epoch)) {
                            breaks(&mut broken, v.assertion(), v.to_string());
                        }
                        self.held[w][t] = Some(Grant { epoch, token: token.to_owned(), until_ms: until - START });
                        self.live[t] = Some((w, until));
                        true
                    }
                    Err(Rejected::Board { reason: BoardReason::TaskClaimed, .. }) => {
                        reached.push("claim-refused-live".to_owned());
                        false
                    }
                    Err(_) => false,
                }
            }
            BoardAct::Complete { w, t } => match self.held[w][t].clone() {
                Some(grant) => {
                    let epoch = grant.epoch;
                    let complete = scene(command("board.task_complete", json!({ "seq": self.tasks[t], "epoch": epoch, "claim": grant.token, "text": "Done" })))?;
                    match self.rec.send(Rec::agent(&self.workers[w]), complete) {
                        Ok(_) => {
                            // A lapsed lease is lapsed before it is fenced:
                            // its run completes nothing, newer claim or not.
                            if grant.until_ms <= now - START {
                                breaks(&mut broken, "board-claim-fenced", format!("w{} completed task {t} with a lease that ran out at {} (now {})", w + 1, grant.until_ms, now - START));
                            }
                            if let Err(v) = self.fence.record_effect(t, u64::from(epoch), "complete") {
                                breaks(&mut broken, v.assertion(), v.to_string());
                            }
                            if self.archived[w] {
                                reached.push("archived-holder-completed".to_owned());
                            }
                            self.done[t] = true;
                            self.live[t] = None;
                            true
                        }
                        Err(Rejected::Board { reason: BoardReason::ClaimLost | BoardReason::ClaimNotHeld, .. }) => {
                            if self.fence.authoritative(&t).is_some_and(|a| u64::from(epoch) < a) {
                                reached.push("stale-complete-refused".to_owned());
                            } else if grant.until_ms <= now - START {
                                reached.push("lapsed-complete-refused".to_owned());
                            }
                            false
                        }
                        Err(_) => false,
                    }
                }
                None => false,
            },
            BoardAct::Pass { minutes } => {
                self.rec.pass(Millis::from(minutes) * MINUTE);
                true
            }
            BoardAct::Tick => {
                self.rec.tick().map_err(tick_failed)?;
                true
            }
        };
        let newest = self.newest_in_record()?;
        if newest != self.newest {
            breaks(&mut broken, "board-cas-linearizable", format!("{HUB}'s newest is {newest} in the record, {} in the reference", self.newest));
        }
        reached.sort();
        reached.dedup();
        Ok(BoardReply { ok, broken, reached })
    }
}

pub struct BoardHost;

impl Host for BoardHost {
    type App = BoardApp;
    type Action = BoardAct;
    type Reply = BoardReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<BoardApp, Failure> {
        let scene = || -> Result<BoardApp, String> {
            let mut rec = Rec::new()?;
            let project = rec.project("Spring launch")?;
            let hive = rec.hive(&project)?;
            let workhorse = rec.project_role(&project, ProjectRole::Workhorse)?;
            let mut workers = Vec::new();
            for n in 1..=WORKERS {
                workers.push(rec.thread_in(&project, &hive, &workhorse, &format!("Worker {n}"))?);
            }
            let mut tasks = Vec::new();
            let mut seqs = BTreeSet::new();
            for n in 1..=TASK_COUNT {
                let create = command("board.task_create", json!({ "project": project, "channel": TASKS, "text": format!("Task {n}") }))?;
                let applied = rec.ok(rec.member(), create)?;
                let seq = output(&applied)["board"]["seq"].as_u64().ok_or_else(|| format!("a task with no seq: {:?}", applied.output))?;
                seqs.insert(seq);
                tasks.push(seq);
            }
            Ok(BoardApp {
                rec,
                project,
                workers,
                tasks,
                newest: 0,
                seen: vec![0; WORKERS],
                seqs,
                own: vec![Vec::new(); WORKERS],
                deleted_any: false,
                watching: vec![false; WORKERS],
                archived: vec![false; WORKERS],
                held: (0..WORKERS).map(|_| (0..TASK_COUNT).map(|_| None).collect()).collect(),
                live: vec![None; TASK_COUNT],
                done: vec![false; TASK_COUNT],
                fence: EpochFence::new(),
                bug: ctx.bug.as_deref() == Some(BUG),
            })
        };
        scene().map_err(|e| Failure::assert("scene", scrub(&e)))
    }

    fn act(&self, app: &mut BoardApp, action: BoardAct, _ctx: &HostCtx) -> Result<BoardReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &BoardApp, _ctx: &HostCtx) -> Option<Value> {
        let live: Vec<Value> = app.live.iter().map(|l| l.map(|(h, until)| json!([h, until - START])).unwrap_or(Value::Null)).collect();
        Some(json!({
            "now_ms": app.rec.now - START,
            "newest": app.newest,
            "seen": app.seen,
            "seqs": app.seqs,
            "own": app.own,
            "watching": app.watching,
            "archived": app.archived,
            "held": app.held,
            "live": live,
            "done": app.done,
            "fence": app.fence,
        }))
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct BoardState {
    reached: Vec<(usize, String)>,
}

/// The paths a campaign should reach, each with its `cover:` floor (the
/// share of trials, in percent; 0: at least one), sized by
/// `tear-cover-calibrate.mjs` over seeds 1..12 and held on 13..24.
const REACHED: [(&str, f64); 10] = [
    ("fresh-post-accepted", 93.0),
    ("stale-post-refused", 64.0),
    ("post-after-delete-fresh", 3.0),
    ("watch-woke", 40.0),
    ("watch-coalesced", 13.0),
    ("dead-watcher-skipped", 9.0),
    ("claim-refused-live", 63.0),
    ("lapsed-reclaimed", 23.0),
    ("stale-complete-refused", 0.0),
    ("lapsed-complete-refused", 0.0),
];

pub struct BoardTest;

impl Test for BoardTest {
    type State = BoardState;
    type Action = BoardAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "board-cas".to_owned(),
            description: Some("Three workers post naming the newest they read, delete, watch, settle and claim on one board: linearizable against a reference map, seqs never reused, no missed or dead wake, claims fenced by epoch".to_owned()),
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
        Hosts::new().host(HOST, BoardHost)
    }

    fn state(&self) -> BoardState {
        BoardState::default()
    }

    fn choices(&self, w: &World<'_, BoardState>) -> Vec<Choice<BoardAct>> {
        let app = w.app::<BoardApp>(HOST);
        let mut choices = Vec::new();
        for v in 0..WORKERS {
            choices.push(Choice::exact(BoardAct::Read { w: v }).weight(3));
            choices.push(Choice::exact(BoardAct::Post { w: v }).weight(3));
            if !app.own[v].is_empty() {
                choices.push(Choice::exact(BoardAct::Delete { w: v }));
            }
            if !app.watching[v] {
                choices.push(Choice::exact(BoardAct::Watch { w: v }).weight(2));
            }
            if !app.archived[v] {
                choices.push(Choice::exact(BoardAct::Archive { w: v }));
            }
            for (t, held) in app.held[v].iter().enumerate() {
                choices.push(Choice::exact(BoardAct::Claim { w: v, t }).weight(2));
                if held.is_some() {
                    choices.push(Choice::exact(BoardAct::Complete { w: v, t }).weight(2));
                }
            }
        }
        for minutes in [1, 3] {
            choices.push(Choice::exact(BoardAct::Pass { minutes }).weight(2));
        }
        choices.push(Choice::exact(BoardAct::Tick));
        choices
    }

    fn act(&self, w: &mut World<'_, BoardState>, action: BoardAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, BoardState>, _sent: &Sent, reply: Value) -> Result<(), Failure> {
        let r: BoardReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        w.state.reached.retain(|(at, _)| *at == step);
        w.state.reached.extend(r.reached.into_iter().map(|label| (step, label)));
        match r.broken {
            Some((name, message)) => Err(Failure::assert(name.as_str(), message)),
            None => Ok(()),
        }
    }

    fn check(&self, w: &World<'_, BoardState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            if let Some((label, _)) = REACHED.iter().find(|(known, _)| *known == label.as_str()) {
                w.collect(*label);
            }
        }
        Ok(())
    }
}
