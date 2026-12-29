//! `orch-waits`: waits and cascades, and wakes that race a timeout, against
//! the real record (`reduce/wait.rs`, `hub::item_done` and
//! `hub::resolve_waits`; `run::wake_set`, `hub::fire_due_wakes`,
//! `hub::fire_answered_already` and `hub::fire_wake_as`; `reduce/ask.rs`
//! `withdraw`; `reduce/auto_settle.rs` `sweep`).
//!
//! Two scenes share one record:
//!
//! - **Items** `P`, `C1`..`C3` and `G`: `P` may wait on `C1`..`C3` and `C1`
//!   on `G` (a cascade two deep); any of them is closed or dropped, a
//!   waiter too, while what it waits on goes on. The hub's waker reads the
//!   record's `item.wait_resolved` events and wakes an item when one says
//!   it is `ready`. [`WaitGraphOracle`] holds it to: `N` children settling
//!   wake their parent exactly once, never before the last
//!   (`wait-wake-once`), and nothing owed a wake is left without one
//!   (`wait-quiescent`, after every step and, once everything is drained,
//!   `assert_quiescent`). A wait set on an item that already closed would
//!   never resolve: the record refuses it. A waiter closed or dropped while
//!   it waits stops waiting (`cancel`): it owes no wake, and what it waited
//!   on still settles.
//! - **Wakes**: a worker (a discussion in the project, which the hub settles
//!   by itself once quiet: `workspace.set_auto_settle`) raises asks and sets
//!   wakes on their answers (`ask.answered:<ask>`), some with a timeout;
//!   they are answered (by whoever the record lets answer) or withdrawn,
//!   time passes, the hub ticks, and the member may archive the worker.
//!   [`ObligationLedger`] holds each wake to firing or being cancelled
//!   exactly once (`obligation-resolved-once`), never left pending once its
//!   ask is answered or its timeout passed at a tick (`wake-not-lost`), even
//!   when set after the answer; the very same wake set again while it is
//!   pending is that one wake, and any other is a new one (`wake-set-once`,
//!   `run::pending_same_wake`); an archived thread is never woken
//!   (`wake-not-to-dead`: a wake into one is cancelled only when it would
//!   fire, `fire_wake_as`); a thread with a pending wake or an open ask is
//!   never settled by the sweep (`auto-settle-held`, judged on what was
//!   pending when the tick began); a wake on an ask that is withdrawn
//!   (`ask.withdraw`, or `thread.archive` withdrawing the thread's open
//!   asks) is cancelled with it, never left pending for good to keep its
//!   thread from being settled (`wake-cancelled-with-ask`); and once
//!   drained every wake is resolved (`obligations-conserved`).
//!
//! Not modelled: a thread waiting on its helper threads
//! (`run.rs` `waits_on_helpers`), with helpers settled with their parent.
//!
//! Planted bug `wake-on-any-resolve`: the waker wakes an item on every
//! `item.wait_resolved`, ready or not, so a parent waiting on three wakes
//! when its first child closes. `wait-wake-once` catches it.

use pill_proto::command::Command;
use pill_proto::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::{breaks, command, of_kind, output, scene, scrub, tick_failed, Broken};
use crate::sim::{ObligationLedger, Resolution, Settle, Violation, WaitGraphOracle};
use crate::world::{made, new_thread, Rec, MINUTE, START};

pub const BUG: &str = "wake-on-any-resolve";
const HOST: &str = "record";
/// The items, by index: the parent, its three children and a grandchild.
const NODES: [&str; 5] = ["P", "C1", "C2", "C3", "G"];
/// Who may wait on whom: `P` on `C1`..`C3`, `C1` on `G`.
const EDGES: [(usize, usize); 4] = [(0, 1), (0, 2), (0, 3), (1, 4)];
/// The longest chain of waits: `P` → `C1` → `G`.
const DEPTH: usize = 2;
const ASKS: usize = 2;
/// How long the worker is quiet before the hub settles it.
const SETTLE_AFTER: Millis = 45 * MINUTE;
const DAY: Millis = 24 * 60 * MINUTE;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum WaitAct {
    /// Item `parent` waits on item `child` (an edge of [`EDGES`]).
    Wait { parent: usize, child: usize },
    /// The member closes item `x`, done.
    Close { x: usize },
    /// The member drops item `x`: not needed after all.
    Drop { x: usize },
    /// The worker raises another ask.
    Raise,
    /// Ask `a` is answered, by whoever the record lets answer it (the
    /// project's Hive, else the member).
    Answer { a: usize },
    /// Ask `a` is withdrawn, quietly: by the worker that raised it, or by
    /// the member once the worker is archived.
    Withdraw { a: usize },
    /// The worker sets a wake on ask `a`'s answer, timing out after
    /// `minutes` (0: no timeout).
    WakeOn { a: usize, minutes: u32 },
    /// Time passes; nothing fires until the hub ticks.
    Pass { minutes: u32 },
    /// The hub's tick: due wakes fire, quiet threads are settled.
    Tick,
    /// The member archives the worker's thread.
    Archive,
    /// No more input: every open ask is answered, every owed item closed,
    /// a day passes and the hub ticks; then all is quiescent.
    Drain,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct WaitReply {
    pub ok: bool,
    /// The first invariant this step broke: its name, and what broke.
    pub broken: Broken,
    /// The paths this step reached, for coverage.
    pub reached: Vec<String>,
}

/// A wake the worker set: on which ask, due when, and what fired it.
#[derive(Clone, Debug, Serialize)]
struct SetWake {
    #[serde(skip)]
    id: WakeId,
    ask: usize,
    due_ms: Option<i64>,
    fired_by: Option<&'static str>,
}

pub struct WaitApp {
    rec: Rec,
    items: Vec<ItemId>,
    worker: ThreadId,
    /// The project's Hive: it answers the asks raised to it.
    hive: ThreadId,
    asks: Vec<AskId>,
    wakes: Vec<SetWake>,
    archived: bool,
    /// The last time the hub ticked: every wake due by then has fired.
    ticked_at: Option<Millis>,
    graph: WaitGraphOracle<String>,
    ledger: ObligationLedger<String>,
    /// Children each item waits on since its last wake (the N of N→1).
    batch: Vec<usize>,
    /// Wakes each item had, for the cascade's coverage.
    woken: Vec<usize>,
    bug: bool,
}

impl WaitApp {
    fn new(bug: bool) -> Result<WaitApp, String> {
        let mut rec = Rec::new()?;
        let project = rec.project("Spring launch")?;
        let kit = rec.outcome(&project, "Press kit")?;
        let hive = rec.hive(&project)?;
        // A discussion in the project: a thread the sweep may settle.
        let applied = rec.ok(rec.member(), Command::ThreadCreate(new_thread(Some(&project), "Writer")))?;
        let worker: ThreadId = made(&applied)?;
        rec.ok(rec.member(), command("workspace.set_auto_settle", json!({ "after_ms": SETTLE_AFTER }))?)?;
        let mut items = Vec::new();
        for name in NODES {
            items.push(rec.task(&kit, &format!("Part {name}"))?);
        }
        Ok(WaitApp {
            rec,
            items,
            worker,
            hive,
            asks: Vec::new(),
            wakes: Vec::new(),
            archived: false,
            ticked_at: None,
            graph: WaitGraphOracle::new(DEPTH),
            ledger: ObligationLedger::new(),
            batch: vec![0; NODES.len()],
            woken: vec![0; NODES.len()],
            bug,
        })
    }

    fn item(&self, i: usize) -> Option<Item> {
        self.rec.item(&self.items[i])
    }

    fn owed(&self, i: usize) -> bool {
        self.item(i).is_some_and(|it| it.state.owed())
    }

    /// The item waits still open on item `i`: what it waits on, by index.
    fn open_on(&self, i: usize) -> Vec<usize> {
        let Some(item) = self.item(i) else { return Vec::new() };
        item.waits_on
            .iter()
            .filter(|w| w.open())
            .filter_map(|w| match &w.on {
                WaitOn::Item { item } => self.items.iter().position(|it| it == item),
                _ => None,
            })
            .collect()
    }

    fn node(&self, row: &RowRef) -> Option<usize> {
        self.items.iter().position(|it| it.as_str() == row.id)
    }

    fn ask_state(&self, a: usize) -> Option<AskState> {
        self.rec.store.find::<Ask>(self.asks[a].as_str()).ok().flatten().map(|ask| ask.state)
    }

    fn wake_state(&self, w: usize) -> Option<WakeState> {
        self.rec.store.find::<Wake>(self.wakes[w].id.as_str()).ok().flatten().map(|row| row.state)
    }

    /// What the record's events say happened to the waits and wakes: the
    /// hub's waker reads them as it does.
    fn heard(&mut self, events: &[Event], broken: &mut Broken, reached: &mut Vec<String>, by: &'static str) {
        for e in of_kind(events, EventKind::ItemWaitResolved) {
            let Some(i) = self.node(&e.row) else { continue };
            let ready = e.detail["ready"].as_bool().unwrap_or(false);
            if !(ready || self.bug) {
                continue;
            }
            if let Err(v) = self.graph.wake(&NODES[i].to_owned()) {
                breaks(broken, v.assertion(), format!("{v} ({} heard a wait resolved, ready: {ready})", NODES[i]));
                continue;
            }
            self.woken[i] += 1;
            if i == 0 {
                reached.push("parent-woke".to_owned());
                if self.woken[1] > 0 {
                    reached.push("cascade-up".to_owned());
                }
            }
            if self.batch[i] >= 2 {
                reached.push("fan-in-woke".to_owned());
            }
            self.batch[i] = 0;
        }
        for e in of_kind(events, EventKind::WakeFired) {
            let Some(w) = self.wakes.iter().position(|w| w.id.as_str() == e.row.id) else { continue };
            if self.archived {
                breaks(broken, "wake-not-to-dead", format!("w{} fired into the worker's thread after it was archived", w + 1));
            }
            if let Err(v) = self.ledger.resolve(format!("w{}", w + 1), Resolution::Completed) {
                breaks(broken, v.assertion(), format!("{v}: a second wake for one wait"));
            }
            if let Some(first) = self.wakes[w].fired_by {
                breaks(broken, "obligation-resolved-once", format!("w{} fired by {by} after it fired by {first}", w + 1));
            }
            self.wakes[w].fired_by = Some(by);
            reached.push(format!("{by}-fired"));
        }
        for e in of_kind(events, EventKind::WakeCancelled) {
            let Some(w) = self.wakes.iter().position(|w| w.id.as_str() == e.row.id) else { continue };
            if let Err(v) = self.ledger.resolve(format!("w{}", w + 1), Resolution::Voided) {
                breaks(broken, v.assertion(), v.to_string());
            }
            if self.archived {
                reached.push("dead-thread-wake-cancelled".to_owned());
            }
        }
    }

    /// What must hold after every step, with no input from outside: no
    /// item owed a wake lacks one, no record wait is left open on an item
    /// that is done, and no wake is left pending past its answer or its
    /// timeout (at the last tick), or on a withdrawn ask.
    fn settled(&self, broken: &mut Broken) {
        for parent in self.graph.due_wakes() {
            let Some(i) = NODES.iter().position(|n| *n == parent) else { continue };
            if self.owed(i) {
                breaks(broken, "wait-quiescent", format!("every item {parent} waits on settled, and it never woke"));
            }
        }
        for (i, name) in NODES.iter().enumerate() {
            if !self.owed(i) {
                continue;
            }
            for on in self.open_on(i) {
                if !self.owed(on) {
                    breaks(broken, "wait-quiescent", format!("{name} still waits on {}, which is done: nothing will resolve it", NODES[on]));
                }
            }
        }
        for (w, set) in self.wakes.iter().enumerate() {
            let key = format!("w{}", w + 1);
            let open = self.ledger.resolution(&key).is_none();
            match self.wake_state(w) {
                Some(WakeState::Pending) => {
                    match self.ask_state(set.ask) {
                        Some(AskState::Answered) => breaks(broken, "wake-not-lost", format!("{key} still waits on a{}, which was answered", set.ask + 1)),
                        Some(AskState::Withdrawn) => breaks(broken, "wake-cancelled-with-ask", format!("{key} still waits on a{}, which was withdrawn: it will never fire, and its thread is never settled", set.ask + 1)),
                        _ => {}
                    }
                    if let (Some(due), Some(ticked)) = (set.due_ms, self.ticked_at) {
                        if due <= ticked - START {
                            breaks(broken, "wake-not-lost", format!("{key} was due at {due} and the hub ticked at {}", ticked - START));
                        }
                    }
                }
                Some(state) if open => breaks(broken, "wake-said", format!("{key} is {state:?} with no event to say so")),
                _ => {}
            }
        }
    }

    /// What may hold the sweep, read before the tick: the wakes pending on
    /// the worker and the asks it has open.
    fn holding(&self) -> (Vec<usize>, Vec<usize>) {
        let wakes = (0..self.wakes.len()).filter(|w| self.wake_state(*w) == Some(WakeState::Pending)).collect();
        let asks = (0..self.asks.len()).filter(|a| self.ask_state(*a) == Some(AskState::Open)).collect();
        (wakes, asks)
    }

    /// The worker settled by the hub's sweep in this tick: never while a
    /// wake on it is pending or an ask it raised is open. Judged on what
    /// held it when the tick began (`before`, [`Self::holding`]), so it
    /// never leans on the tick firing due wakes before it sweeps: a wake
    /// pending then counts as let go before the sweep only if the tick
    /// fired it (a wake fires only into a live thread, `fire_wake_as`;
    /// one cancelled in the tick may be one the settle cut off), and an
    /// ask open then only if it is answered now (settling withdraws, never
    /// answers). And whatever is pending or open after the tick holds it
    /// too.
    fn settled_by_sweep(&mut self, before: &(Vec<usize>, Vec<usize>), fired: &[usize], broken: &mut Broken, reached: &mut Vec<String>) {
        if self.archived || self.rec.thread(&self.worker).is_none_or(|t| t.state != ThreadState::Archived) {
            return;
        }
        let (wakes, asks) = before;
        for w in 0..self.wakes.len() {
            let held = (wakes.contains(&w) && !fired.contains(&w)) || self.wake_state(w) == Some(WakeState::Pending);
            if held {
                breaks(broken, "auto-settle-held", format!("the worker was settled while w{} on it was pending", w + 1));
            }
        }
        for a in 0..self.asks.len() {
            let held = (asks.contains(&a) && self.ask_state(a) != Some(AskState::Answered)) || self.ask_state(a) == Some(AskState::Open);
            if held {
                breaks(broken, "auto-settle-held", format!("the worker was settled while its a{} was open", a + 1));
            }
        }
        self.archived = true;
        reached.push("auto-settled".to_owned());
    }

    fn close(&mut self, x: usize, close: bool, broken: &mut Broken, reached: &mut Vec<String>) -> Result<bool, Failure> {
        let was_owed = self.owed(x);
        let waited = !self.open_on(x).is_empty();
        let cmd = if close {
            scene(command("item.close", json!({ "item": self.items[x], "proof": { "kind": "manual", "note": "Done" } })))?
        } else {
            scene(command("item.drop", json!({ "item": self.items[x], "note": "Not needed after all" })))?
        };
        let member = self.rec.member();
        let Ok(applied) = self.rec.send(member, cmd) else { return Ok(false) };
        if was_owed {
            let name = NODES[x].to_owned();
            if waited {
                // It stops waiting while what it waited on goes on.
                self.graph.cancel(name.clone());
                reached.push("waiter-stopped-early".to_owned());
            }
            if self.graph.depth(&name) > 0 {
                let how = if close { Settle::Completed } else { Settle::Cancelled };
                if let Err(v) = self.graph.settle(&name, how) {
                    breaks(broken, v.assertion(), v.to_string());
                }
            }
        }
        self.heard(&applied.events, broken, reached, "close");
        Ok(true)
    }

    /// Ask `a` answered: by the project's Hive, or the member when the
    /// record says the ask is not Hive's.
    fn answer(&mut self, a: usize, broken: &mut Broken, reached: &mut Vec<String>) -> Result<bool, Failure> {
        let answer = || command("ask.answer", json!({ "ask": self.asks[a], "part": "p1", "value": { "kind": "chosen", "options": ["left"] } }));
        let (by_hive, by_member) = (scene(answer())?, scene(answer())?);
        let member = self.rec.member();
        let applied = match self.rec.send(Rec::agent(&self.hive), by_hive) {
            Ok(applied) => Ok(applied),
            Err(Rejected::NotAllowed { .. }) => self.rec.send(member, by_member),
            Err(other) => Err(other),
        };
        let Ok(applied) = applied else { return Ok(false) };
        self.heard(&applied.events, broken, reached, "answer");
        Ok(true)
    }

    fn tick(&mut self, broken: &mut Broken, reached: &mut Vec<String>) -> Result<(), Failure> {
        let before = self.holding();
        let events = self.rec.tick().map_err(tick_failed)?;
        self.ticked_at = Some(self.rec.now);
        let fired: Vec<usize> = of_kind(&events, EventKind::WakeFired).filter_map(|e| self.wakes.iter().position(|w| w.id.as_str() == e.row.id)).collect();
        self.heard(&events, broken, reached, "timeout");
        self.settled_by_sweep(&before, &fired, broken, reached);
        Ok(())
    }

    fn apply(&mut self, action: WaitAct) -> Result<WaitReply, Failure> {
        let mut broken = None;
        let mut reached = Vec::new();
        let member = self.rec.member();
        let worker = Rec::agent(&self.worker);
        let ok = match action {
            WaitAct::Wait { parent, child } => {
                let (p_owed, c_owed) = (self.owed(parent), self.owed(child));
                let wait = scene(command(
                    "wait.add",
                    json!({ "waiter": { "kind": "item", "item": self.items[parent] }, "on": { "kind": "item", "item": self.items[child] }, "why": "It needs this first" }),
                ))?;
                match self.rec.send(member, wait) {
                    Ok(applied) => {
                        if !matches!(applied.output, Output::Skipped { .. }) {
                            if !c_owed {
                                breaks(&mut broken, "wait-quiescent", format!("{} was let wait on {}, which is done: nothing would resolve it", NODES[parent], NODES[child]));
                            }
                            if let Err(v) = self.graph.wait(NODES[parent].to_owned(), [NODES[child].to_owned()]) {
                                breaks(&mut broken, v.assertion(), v.to_string());
                            }
                            self.batch[parent] += 1;
                            if !self.open_on(parent).contains(&child) {
                                breaks(&mut broken, "wait-opened", format!("{} was let wait on {}, but no wait is open", NODES[parent], NODES[child]));
                            }
                        }
                        self.heard(&applied.events, &mut broken, &mut reached, "wait");
                        true
                    }
                    Err(rejected) => {
                        if p_owed && c_owed {
                            breaks(&mut broken, "wait-taken", format!("{} was refused a wait on {}, both owed: {rejected}", NODES[parent], NODES[child]));
                        } else if p_owed {
                            reached.push("late-wait-refused".to_owned());
                        }
                        false
                    }
                }
            }
            WaitAct::Close { x } => self.close(x, true, &mut broken, &mut reached)?,
            WaitAct::Drop { x } => self.close(x, false, &mut broken, &mut reached)?,
            WaitAct::Raise => {
                let raise = scene(command(
                    "ask.raise",
                    json!({
                        "title": format!("Which way, a{}?", self.asks.len() + 1),
                        "context": "The writer is choosing which way the release text goes; either answer lets it go on, and left is recommended as the shorter path.",
                        "attachments": [],
                        "blocks": [],
                        "parts": [{ "kind": "choice", "question": "Which way?", "options": [
                            { "id": "left", "label": "Left", "consequence": "It goes left." },
                            { "id": "right", "label": "Right", "consequence": "It goes right." }
                        ] }]
                    }),
                ))?;
                match self.rec.send(worker, raise) {
                    Ok(applied) => {
                        let id = output(&applied)["ask"]["id"].as_str().and_then(|id| id.parse::<AskId>().ok());
                        let Some(id) = id else {
                            return Err(Failure::assert("scene", scrub(&format!("an ask raised with no id: {:?}", applied.output))));
                        };
                        self.asks.push(id);
                        self.heard(&applied.events, &mut broken, &mut reached, "raise");
                        true
                    }
                    Err(_) => false,
                }
            }
            WaitAct::Answer { a } => self.answer(a, &mut broken, &mut reached)?,
            WaitAct::Withdraw { a } => {
                let withdraw = scene(command("ask.withdraw", json!({ "ask": self.asks[a] })))?;
                let by = if self.archived { member } else { worker };
                match self.rec.send(by, withdraw) {
                    Ok(applied) => {
                        reached.push("ask-withdrawn".to_owned());
                        self.heard(&applied.events, &mut broken, &mut reached, "withdraw");
                        true
                    }
                    Err(_) => false,
                }
            }
            WaitAct::WakeOn { a, minutes } => {
                let answered = self.ask_state(a) == Some(AskState::Answered);
                let due = (minutes > 0).then(|| self.rec.now + Millis::from(minutes) * MINUTE);
                let due_ms = due.map(|d| d - START);
                // The same wake, still pending: said again, it is that one.
                let same = (0..self.wakes.len()).find(|&w| self.wakes[w].ask == a && self.wakes[w].due_ms == due_ms && self.wake_state(w) == Some(WakeState::Pending));
                let mut args = json!({ "target": { "kind": "thread", "thread": self.worker }, "event": format!("ask.answered:{}", self.asks[a]) });
                if let Some(due) = due {
                    args["due_at"] = json!(due);
                }
                match self.rec.send(worker, scene(command("wake.set", args))?) {
                    Ok(applied) => {
                        let id: WakeId = made(&applied).map_err(|e| Failure::assert("scene", scrub(&e)))?;
                        let known = self.wakes.iter().position(|set| set.id == id);
                        if known != same {
                            let name = |w: Option<usize>| w.map_or_else(|| "a new wake".to_owned(), |w| format!("w{}", w + 1));
                            breaks(&mut broken, "wake-set-once", format!("a wake set on a{} came back as {}, not {}", a + 1, name(known), name(same)));
                        }
                        let w = known.unwrap_or(self.wakes.len());
                        if known.is_none() {
                            self.wakes.push(SetWake { id, ask: a, due_ms, fired_by: None });
                            if let Err(v) = self.ledger.open(format!("w{}", w + 1), "wake") {
                                breaks(&mut broken, v.assertion(), v.to_string());
                            }
                        }
                        self.heard(&applied.events, &mut broken, &mut reached, "set");
                        if answered && self.wakes[w].fired_by.is_some() {
                            reached.push("late-wake-fired-at-once".to_owned());
                        }
                        true
                    }
                    Err(_) => false,
                }
            }
            WaitAct::Pass { minutes } => {
                self.rec.pass(Millis::from(minutes) * MINUTE);
                true
            }
            WaitAct::Tick => {
                self.tick(&mut broken, &mut reached)?;
                true
            }
            WaitAct::Archive => {
                let archive = scene(command("thread.archive", json!({ "thread": self.worker })))?;
                match self.rec.send(member, archive) {
                    Ok(applied) => {
                        self.archived = true;
                        self.heard(&applied.events, &mut broken, &mut reached, "archive");
                        true
                    }
                    Err(_) => false,
                }
            }
            WaitAct::Drain => {
                for a in 0..self.asks.len() {
                    if self.ask_state(a) == Some(AskState::Open) {
                        self.answer(a, &mut broken, &mut reached)?;
                    }
                }
                // Children first, so each parent wakes as its last child
                // closes.
                for x in [4, 1, 2, 3, 0] {
                    if self.owed(x) {
                        self.close(x, true, &mut broken, &mut reached)?;
                    }
                }
                self.rec.pass(DAY);
                self.tick(&mut broken, &mut reached)?;
                if let Err(v) = self.graph.assert_quiescent() {
                    breaks(&mut broken, v.assertion(), v.to_string());
                }
                if let Err(v) = self.ledger.assert_quiescent() {
                    breaks(&mut broken, v.assertion(), v.to_string());
                }
                if broken.is_none() {
                    reached.push("drained-quiescent".to_owned());
                }
                true
            }
        };
        // A wake that fired one way, whose other way came after: the race
        // ran, and the second never fired it again.
        for set in &self.wakes {
            let timed_out = set.due_ms.is_some_and(|due| self.ticked_at.is_some_and(|t| t - START >= due));
            if (set.fired_by == Some("answer") && timed_out) || (set.fired_by == Some("timeout") && self.ask_state(set.ask) == Some(AskState::Answered)) {
                reached.push("timeout-answer-race".to_owned());
            }
        }
        self.settled(&mut broken);
        reached.sort();
        reached.dedup();
        Ok(WaitReply { ok, broken, reached })
    }
}

pub struct WaitHost;

impl Host for WaitHost {
    type App = WaitApp;
    type Action = WaitAct;
    type Reply = WaitReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<WaitApp, Failure> {
        WaitApp::new(ctx.bug.as_deref() == Some(BUG)).map_err(|e| Failure::assert("scene", scrub(&e)))
    }

    fn act(&self, app: &mut WaitApp, action: WaitAct, _ctx: &HostCtx) -> Result<WaitReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &WaitApp, _ctx: &HostCtx) -> Option<Value> {
        let items: Vec<Value> = (0..NODES.len())
            .map(|i| {
                let state = app.item(i).map(|it| it.state.as_str().to_owned());
                let on: Vec<&str> = app.open_on(i).into_iter().map(|j| NODES[j]).collect();
                json!({ "item": NODES[i], "state": state, "waits_on": on })
            })
            .collect();
        let wakes: Vec<Value> = (0..app.wakes.len())
            .map(|w| {
                let set = &app.wakes[w];
                json!({ "ask": set.ask, "due_ms": set.due_ms, "fired_by": set.fired_by, "state": app.wake_state(w) })
            })
            .collect();
        let asks: Vec<Option<AskState>> = (0..app.asks.len()).map(|a| app.ask_state(a)).collect();
        Some(json!({
            "now_ms": app.rec.now - START,
            "items": items,
            "asks": asks,
            "wakes": wakes,
            "archived": app.archived,
            "graph": app.graph,
            "ledger": app.ledger,
            "batch": app.batch,
        }))
    }
}

/// Only what the steps reached, for the labels `check` collects.
#[derive(Clone, Debug, Default, Serialize)]
pub struct WaitState {
    reached: Vec<(usize, String)>,
}

/// The paths a campaign should reach, each with its `cover:` floor (the
/// share of trials, in percent; 0: at least one), sized by
/// `tear-cover-calibrate.mjs` over seeds 1..12 and held on 13..24.
const REACHED: [(&str, f64); 13] = [
    ("parent-woke", 23.0),
    ("fan-in-woke", 0.0),
    ("cascade-up", 0.0),
    ("late-wait-refused", 38.0),
    ("waiter-stopped-early", 11.0),
    ("answer-fired", 2.0),
    ("timeout-fired", 0.0),
    ("late-wake-fired-at-once", 4.0),
    ("timeout-answer-race", 0.0),
    ("dead-thread-wake-cancelled", 0.0),
    ("ask-withdrawn", 1.0),
    ("auto-settled", 10.0),
    ("drained-quiescent", 32.0),
];

pub struct WaitTest;

impl Test for WaitTest {
    type State = WaitState;
    type Action = WaitAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "orch-waits".to_owned(),
            description: Some("Items wait on items two deep and a quiet worker's wakes race their timeouts, answers and withdrawals: every parent wakes once, after its last child; no wake is lost, doubled or sent to an archived thread; the sweep never settles a held thread; all drains to quiescence".to_owned()),
            max_steps: Some(24),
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
        Hosts::new().host(HOST, WaitHost)
    }

    fn state(&self) -> WaitState {
        WaitState::default()
    }

    fn choices(&self, w: &World<'_, WaitState>) -> Vec<Choice<WaitAct>> {
        let app = w.app::<WaitApp>(HOST);
        let mut choices = Vec::new();
        for (parent, child) in EDGES {
            choices.push(Choice::exact(WaitAct::Wait { parent, child }).weight(2));
        }
        for x in 1..NODES.len() {
            choices.push(Choice::exact(WaitAct::Close { x }).weight(2));
        }
        choices.push(Choice::exact(WaitAct::Close { x: 0 }));
        for x in [1, 3, 4] {
            choices.push(Choice::exact(WaitAct::Drop { x }));
        }
        if !app.archived {
            if app.asks.len() < ASKS {
                choices.push(Choice::exact(WaitAct::Raise).weight(4));
            }
            for a in 0..app.asks.len() {
                choices.push(Choice::exact(WaitAct::WakeOn { a, minutes: 10 }).weight(4));
                choices.push(Choice::exact(WaitAct::WakeOn { a, minutes: 0 }));
            }
            choices.push(Choice::exact(WaitAct::Archive).weight(2));
        }
        for a in 0..app.asks.len() {
            choices.push(Choice::exact(WaitAct::Answer { a }).weight(2));
            choices.push(Choice::exact(WaitAct::Withdraw { a }));
        }
        for minutes in [5, 15, 50] {
            choices.push(Choice::exact(WaitAct::Pass { minutes }).weight(3));
        }
        choices.push(Choice::exact(WaitAct::Tick).weight(4));
        choices.push(Choice::exact(WaitAct::Drain));
        choices
    }

    fn act(&self, w: &mut World<'_, WaitState>, action: WaitAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, WaitState>, _sent: &Sent, reply: Value) -> Result<(), Failure> {
        let r: WaitReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        w.state.reached.retain(|(at, _)| *at == step);
        w.state.reached.extend(r.reached.into_iter().map(|label| (step, label)));
        match r.broken {
            Some((name, message)) => Err(Failure::assert(name.as_str(), message)),
            None => Ok(()),
        }
    }

    fn check(&self, w: &World<'_, WaitState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            if let Some((label, _)) = REACHED.iter().find(|(known, _)| *known == label.as_str()) {
                w.collect(*label);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn worker_scene() -> (Rec, ThreadId, ThreadId) {
        let mut rec = Rec::new().unwrap();
        let project = rec.project("Spring launch").unwrap();
        let hive = rec.hive(&project).unwrap();
        let workhorse = rec.project_role(&project, ProjectRole::Workhorse).unwrap();
        let worker = rec.thread_in(&project, &hive, &workhorse, "Writer").unwrap();
        (rec, worker, hive)
    }

    fn raise(rec: &mut Rec, worker: &ThreadId) -> AskId {
        let raise = command(
            "ask.raise",
            json!({ "title": "Which way?", "context": "The writer is choosing which way the release text goes; either answer lets it go on, and left is recommended as the shorter path.", "attachments": [], "blocks": [], "parts": [{ "kind": "choice", "question": "Which way?", "options": [
                { "id": "left", "label": "Left", "consequence": "It goes left." },
                { "id": "right", "label": "Right", "consequence": "It goes right." }
            ] }] }),
        )
        .unwrap();
        let applied = rec.send(Rec::agent(worker), raise).unwrap_or_else(|r| panic!("the worker's ask was refused: {r}"));
        let out = output(&applied);
        out["ask"]["id"].as_str().and_then(|id| id.parse().ok()).unwrap_or_else(|| panic!("an ask raised with no id: {out}"))
    }

    /// The record facts `orch-waits` relies on: a worker raises an ask,
    /// sets a wake on its answer once it is answered, and the wake fires in
    /// that same command (never lost for being set after its event).
    #[test]
    fn a_wake_set_after_its_answer_fires_at_once() {
        let (mut rec, worker, hive) = worker_scene();
        let ask = raise(&mut rec, &worker);
        let answer = command("ask.answer", json!({ "ask": ask, "part": "p1", "value": { "kind": "chosen", "options": ["left"] } })).unwrap();
        rec.send(Rec::agent(&hive), answer).unwrap_or_else(|r| panic!("Hive's answer was refused: {r}"));
        let wake = command("wake.set", json!({ "target": { "kind": "thread", "thread": worker }, "event": format!("ask.answered:{ask}"), "due_at": rec.now + 10 * MINUTE })).unwrap();
        let applied = rec.send(Rec::agent(&worker), wake).unwrap_or_else(|r| panic!("the worker's wake was refused: {r}"));
        assert_eq!(of_kind(&applied.events, EventKind::WakeFired).count(), 1, "fired at once: {:?}", applied.events.iter().map(|e| e.kind).collect::<Vec<_>>());
    }

    /// A wake set before the answer fires on it once, and its timeout,
    /// passing at a tick after, fires nothing more.
    #[test]
    fn a_wake_fires_once_on_answer_or_timeout() {
        let (mut rec, worker, hive) = worker_scene();
        let ask = raise(&mut rec, &worker);
        let wake = command("wake.set", json!({ "target": { "kind": "thread", "thread": worker }, "event": format!("ask.answered:{ask}"), "due_at": rec.now + 10 * MINUTE })).unwrap();
        let applied = rec.send(Rec::agent(&worker), wake).unwrap_or_else(|r| panic!("the worker's wake was refused: {r}"));
        assert_eq!(of_kind(&applied.events, EventKind::WakeFired).count(), 0);
        let answer = command("ask.answer", json!({ "ask": ask, "part": "p1", "value": { "kind": "chosen", "options": ["left"] } })).unwrap();
        let answered = rec.send(Rec::agent(&hive), answer).unwrap();
        assert_eq!(of_kind(&answered.events, EventKind::WakeFired).count(), 1);
        rec.pass(20 * MINUTE);
        let ticked = rec.tick().unwrap();
        assert_eq!(of_kind(&ticked, EventKind::WakeFired).count(), 0, "a fired wake never fires again at its timeout");
    }

    /// The very same wake set twice is one wake, which fires once; with
    /// another timeout it is a wake of its own.
    #[test]
    fn the_same_wake_set_again_is_one_wake() {
        let (mut rec, worker, hive) = worker_scene();
        let ask = raise(&mut rec, &worker);
        let set = |rec: &mut Rec, due: Option<Millis>| -> WakeId {
            let mut args = json!({ "target": { "kind": "thread", "thread": worker }, "event": format!("ask.answered:{ask}") });
            if let Some(due) = due {
                args["due_at"] = json!(due);
            }
            let applied = rec.send(Rec::agent(&worker), command("wake.set", args).unwrap()).unwrap_or_else(|r| panic!("the worker's wake was refused: {r}"));
            made(&applied).unwrap()
        };
        let due = rec.now + 10 * MINUTE;
        let first = set(&mut rec, None);
        assert_eq!(set(&mut rec, None), first);
        assert_ne!(set(&mut rec, Some(due)), first);
        let answer = command("ask.answer", json!({ "ask": ask, "part": "p1", "value": { "kind": "chosen", "options": ["left"] } })).unwrap();
        let answered = rec.send(Rec::agent(&hive), answer).unwrap();
        assert_eq!(of_kind(&answered.events, EventKind::WakeFired).count(), 2);
    }

    /// A wake on an ask's answer, with no timeout, goes with the ask: it is
    /// cancelled, once, when the worker withdraws the ask quietly and when
    /// the member archives the worker (withdrawing its open ask), so it is
    /// never left pending for good (`wake-cancelled-with-ask`).
    #[test]
    fn a_wake_on_a_withdrawn_ask_is_cancelled_with_it() {
        for archive in [false, true] {
            let (mut rec, worker, _) = worker_scene();
            let ask = raise(&mut rec, &worker);
            let wake = command("wake.set", json!({ "target": { "kind": "thread", "thread": worker }, "event": format!("ask.answered:{ask}") })).unwrap();
            let set = rec.send(Rec::agent(&worker), wake).unwrap_or_else(|r| panic!("the worker's wake was refused: {r}"));
            let id: WakeId = made(&set).unwrap();
            let (by, cmd) = if archive {
                (rec.member(), command("thread.archive", json!({ "thread": worker })).unwrap())
            } else {
                (Rec::agent(&worker), command("ask.withdraw", json!({ "ask": ask })).unwrap())
            };
            let done = rec.send(by, cmd).unwrap_or_else(|r| panic!("archive {archive}: refused: {r}"));
            assert_eq!(of_kind(&done.events, EventKind::WakeCancelled).count(), 1, "archive {archive}");
            let row = rec.store.find::<Wake>(id.as_str()).unwrap().unwrap();
            assert_eq!(row.state, WakeState::Cancelled, "archive {archive}");
        }
    }
}
