//! `item-lease`: three runs claim, renew and close one task while time
//! passes and, separately, the hub sweeps lapsed leases, against the real
//! record: a claim may land between a lease lapsing and the sweep. What the record
//! promises (`pill/crates/record/src/reduce/item.rs`, `claim` and `fence`):
//!
//! - a claim is held by at most one thread, and a lapsed lease is never
//!   honoured: whoever claims after it lapsed takes the item;
//! - the holder claiming or renewing its live claim keeps it, epoch and
//!   all, and its lease is never shortened;
//! - a new claim has a higher epoch than any before it;
//! - a run that no longer holds the item never closes it: another thread's
//!   claim is newer work, an epoch that is not the claim's is an earlier
//!   run's (a stale close names the run's previous claim: the same thread's
//!   zombie run after it claimed again), and a task nobody holds (its lease
//!   swept) is closed by no run.
//!
//! Every assertion reads what the record says before and after the one
//! command; nothing here re-implements the reducer.
//!
//! Planted bug `close-relayed-unfenced`: the run's close reaches the record
//! as the member's (a relay that speaks for the run with its own authority),
//! so the fence never sees the run. `item-close-fenced` catches it.

use pill_proto::command::*;
use pill_proto::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use crate::world::{Rec, MINUTE, START};

pub const BUG: &str = "close-relayed-unfenced";
const HOST: &str = "record";
const RUNS: usize = 3;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum LeaseAct {
    /// Run `t` claims the task for `lease` ten-minute spans.
    Claim { t: usize, lease: u8 },
    /// Run `t` renews its claim for `lease` ten-minute spans.
    Renew { t: usize, lease: u8 },
    /// Run `t` says the task is done, naming the claim it last held, or with
    /// `stale` the claim before that: an earlier run of the same thread that
    /// outlived its claim (crash-resume) and speaks up late.
    Close {
        t: usize,
        #[serde(default)]
        stale: bool,
    },
    /// Time passes. Leases may lapse; nothing ends them until the hub sweeps.
    Pass { minutes: u32 },
    /// The hub's sweep: lapsed leases end.
    Sweep,
}

/// A claim as the record holds it, in the trial's own names: the holder is
/// `t1`..`t3`, times are minutes and milliseconds since the trial began.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClaimView {
    pub holder: String,
    pub until_ms: i64,
    pub epoch: u64,
    /// Its lease runs past the moment the command was applied.
    pub live: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LeaseReply {
    pub ok: bool,
    /// When the command was applied, in ms since the trial began.
    pub at_ms: i64,
    pub open_before: bool,
    pub open_after: bool,
    pub before: Option<ClaimView>,
    pub after: Option<ClaimView>,
    /// The epoch a close named (the run's last claim), if any.
    pub named: Option<u64>,
}

pub struct LeaseApp {
    rec: Rec,
    item: ItemId,
    runs: Vec<ThreadId>,
    /// What each run knows of its own last claim: its epoch.
    epochs: Vec<Option<u64>>,
    /// The epoch of each run's claim before its last one, if it had one.
    previous: Vec<Option<u64>>,
    bug: bool,
}

impl LeaseApp {
    fn label(&self, thread: &ThreadId) -> String {
        self.runs.iter().position(|t| t == thread).map_or_else(|| "someone else".to_owned(), |at| format!("t{}", at + 1))
    }

    fn view(&self, at: Millis) -> (bool, Option<ClaimView>) {
        let Some(item) = self.rec.item(&self.item) else { return (false, None) };
        let claim = item.claim.as_ref().map(|c| ClaimView { holder: self.label(&c.thread), until_ms: c.lease_until - START, epoch: c.epoch, live: c.lease_until > at });
        (item.state == ItemState::Open, claim)
    }

    fn apply(&mut self, action: LeaseAct) -> Result<LeaseReply, Failure> {
        if let LeaseAct::Pass { .. } | LeaseAct::Sweep = action {
            match action {
                LeaseAct::Pass { minutes } => self.rec.pass(Millis::from(minutes) * MINUTE),
                _ => {
                    self.rec.tick().map_err(|e| Failure::assert("hub-tick", e))?;
                }
            }
            let at = self.rec.now;
            let (open, claim) = self.view(at);
            return Ok(LeaseReply { ok: true, at_ms: at - START, open_before: open, open_after: open, before: claim.clone(), after: claim, named: None });
        }
        let at = self.rec.now;
        let (open_before, before) = self.view(at);
        let mut named = None;
        let result = match action {
            LeaseAct::Claim { t, lease } | LeaseAct::Renew { t, lease } => {
                let claim = ItemClaim { item: self.item.clone(), thread: Some(self.runs[t].clone()), lease: Millis::from(lease) * 10 * MINUTE };
                let command = if matches!(action, LeaseAct::Claim { .. }) { Command::ItemClaim(claim) } else { Command::ItemRenew(claim) };
                self.rec.send(Rec::agent(&self.runs[t]), command)
            }
            LeaseAct::Close { t, stale } => {
                named = if stale { self.previous[t] } else { self.epochs[t] };
                let close = Command::ItemClose(ItemClose {
                    item: self.item.clone(),
                    proof: ProofOf::Manual { note: "Done, as far as this run knows".into() },
                    version: None,
                    epoch: named,
                    result: None,
                    tags: Vec::new(),
                    retention_sources: Vec::new(),
                });
                let actor = if self.bug { self.rec.member() } else { Rec::agent(&self.runs[t]) };
                self.rec.send(actor, close)
            }
            LeaseAct::Pass { .. } | LeaseAct::Sweep => unreachable!("handled above"),
        };
        let (open_after, after) = self.view(at);
        // A run learns the epoch of a claim it now holds.
        if let (Ok(_), LeaseAct::Claim { t, .. } | LeaseAct::Renew { t, .. }) = (&result, action) {
            if let Some(claim) = &after {
                if claim.holder == format!("t{}", t + 1) && self.epochs[t] != Some(claim.epoch) {
                    self.previous[t] = self.epochs[t];
                    self.epochs[t] = Some(claim.epoch);
                }
            }
        }
        Ok(LeaseReply { ok: result.is_ok(), at_ms: at - START, open_before, open_after, before, after, named })
    }
}

pub struct LeaseHost;

impl Host for LeaseHost {
    type App = LeaseApp;
    type Action = LeaseAct;
    type Reply = LeaseReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<LeaseApp, Failure> {
        let scene = || -> Result<LeaseApp, String> {
            let mut rec = Rec::new()?;
            let project = rec.project("Spring launch")?;
            let kit = rec.outcome(&project, "Press kit")?;
            let hive = rec.hive(&project)?;
            let workhorse = rec.project_role(&project, ProjectRole::Workhorse)?;
            let mut runs = Vec::new();
            for n in 1..=RUNS {
                runs.push(rec.thread_in(&project, &hive, &workhorse, &format!("Writer {n}"))?);
            }
            let item = rec.task(&kit, "Write the release text")?;
            Ok(LeaseApp { rec, item, runs, epochs: vec![None; RUNS], previous: vec![None; RUNS], bug: ctx.bug.as_deref() == Some(BUG) })
        };
        scene().map_err(|e| Failure::assert("scene", e))
    }

    fn act(&self, app: &mut LeaseApp, action: LeaseAct, _ctx: &HostCtx) -> Result<LeaseReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &LeaseApp, _ctx: &HostCtx) -> Option<Value> {
        let (open, claim) = app.view(app.rec.now);
        Some(serde_json::json!({ "open": open, "claim": claim, "now_ms": app.rec.now - START, "epochs": app.epochs, "previous": app.previous }))
    }
}

/// Only what the record can't say: whether the task was ever closed, and
/// the highest epoch seen.
#[derive(Clone, Debug, Default, Serialize)]
pub struct LeaseState {
    closed: bool,
    top_epoch: u64,
    /// What the last step reached, for the labels `check` collects.
    reached: Vec<(usize, &'static str)>,
}

/// The paths a run should reach, each at least once over a campaign.
const REACHED: [&str; 6] = ["lapsed-takeover", "live-claim-refused", "stale-close-refused", "stale-epoch-close-refused", "swept-close-refused", "closed-by-holder"];

pub struct LeaseTest;

fn fail(name: &str, message: String) -> Result<(), Failure> {
    Err(Failure::assert(name, message))
}

impl Test for LeaseTest {
    type State = LeaseState;
    type Action = LeaseAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "item-lease".to_owned(),
            description: Some("Three runs claim, renew and close one task as leases lapse: one holder at a time, epochs only rise, stale runs fenced".to_owned()),
            max_steps: Some(14),
            bug: Some(BUG.to_owned()),
            services: None,
            hosts: vec![HOST.to_owned()],
            // One action a step: tear-host's default `round` runs a round's
            // actions one after another anyway, so rounds would add no
            // interleaving here. The race is between claims and the sweep.
            concurrency: None,
            allow_pending: None,
            processes: None,
            cover: Some(REACHED.iter().map(|label| CoverRequirement { label: (*label).to_owned(), min_percent: 0.0 }).collect()),
        }
    }

    fn hosts(&self) -> Hosts {
        Hosts::new().host(HOST, LeaseHost)
    }

    fn state(&self) -> LeaseState {
        LeaseState::default()
    }

    fn choices(&self, w: &World<'_, LeaseState>) -> Vec<Choice<LeaseAct>> {
        let app = w.app::<LeaseApp>(HOST);
        let mut choices = Vec::new();
        for (t, previous) in app.previous.iter().enumerate() {
            if previous.is_some() {
                choices.push(Choice::exact(LeaseAct::Close { t, stale: true }).weight(2));
            }
            choices.push(Choice::exact(LeaseAct::Claim { t, lease: 1 }).weight(2));
            choices.push(Choice::exact(LeaseAct::Claim { t, lease: 3 }));
            choices.push(Choice::exact(LeaseAct::Renew { t, lease: 2 }));
            choices.push(Choice::exact(LeaseAct::Close { t, stale: false }));
        }
        for minutes in [5, 15, 40] {
            choices.push(Choice::exact(LeaseAct::Pass { minutes }).weight(2));
        }
        choices.push(Choice::exact(LeaseAct::Sweep).weight(2));
        choices
    }

    fn act(&self, w: &mut World<'_, LeaseState>, action: LeaseAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, LeaseState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: LeaseAct = sent.decode()?;
        let r: LeaseReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let me = |t: usize| format!("t{}", t + 1);
        // A round's replies all land before its one check: keep this step's.
        let step = w.step;
        w.state.reached.retain(|(at, _)| *at == step);
        match action {
            LeaseAct::Claim { t, .. } => {
                let held_live_by_other = r.before.as_ref().is_some_and(|c| c.live && c.holder != me(t));
                if r.ok && held_live_by_other {
                    return fail("item-claim-exclusive", format!("{} took a live claim from another run: before {:?}, after {:?}", me(t), r.before, r.after));
                }
                if r.ok && r.after.as_ref().map(|c| c.holder.as_str()) != Some(me(t).as_str()) {
                    return fail("item-claim-held", format!("{}'s claim was accepted but the record holds {:?}", me(t), r.after));
                }
                let free = r.before.as_ref().is_none_or(|c| !c.live);
                if r.open_before && free && !r.ok {
                    return fail("item-lapsed-lease-taken", format!("{} was refused a task nobody holds live: {:?}", me(t), r.before));
                }
                if r.ok && r.before.as_ref().is_some_and(|c| !c.live && c.holder != me(t)) {
                    w.state.reached.push((w.step, "lapsed-takeover"));
                }
                if !r.ok && held_live_by_other {
                    w.state.reached.push((w.step, "live-claim-refused"));
                }
                if r.ok {
                    let after = r.after.clone().expect("held, checked above");
                    let own_live = r.before.as_ref().is_some_and(|c| c.live && c.holder == me(t));
                    if own_live {
                        let before = r.before.clone().expect("own live claim");
                        if after.epoch != before.epoch || after.until_ms < before.until_ms {
                            return fail("item-reclaim-keeps-claim", format!("{} claimed its own live claim again: {before:?} became {after:?}", me(t)));
                        }
                    } else if let Some(before) = r.before.as_ref().filter(|b| after.epoch <= b.epoch) {
                        // Compared with the claim just before it, not with
                        // the trial's highest: a round's replies may come in
                        // any order.
                        return fail("item-epoch-rises", format!("a new claim by {} has epoch {}, not above the claim {} it replaced", me(t), after.epoch, before.epoch));
                    }
                }
            }
            LeaseAct::Renew { t, .. } => {
                if r.ok {
                    let own_live = r.before.as_ref().is_some_and(|c| c.live && c.holder == me(t));
                    if !own_live {
                        return fail("item-renew-own-live-only", format!("{} renewed a claim it does not hold live: {:?}", me(t), r.before));
                    }
                    let (before, after) = (r.before.clone().expect("held"), r.after.clone());
                    if after.as_ref().is_none_or(|a| a.epoch != before.epoch || a.until_ms < before.until_ms || a.holder != before.holder) {
                        return fail("item-renew-keeps-claim", format!("{}'s renewal changed its claim: {before:?} became {after:?}", me(t)));
                    }
                }
            }
            LeaseAct::Close { t, stale } => {
                if r.ok {
                    match &r.before {
                        Some(before) if before.holder != me(t) || r.named != Some(before.epoch) => {
                            return fail(
                                "item-close-fenced",
                                format!("{} closed the task naming claim {:?} while {} held claim {}", me(t), r.named, before.holder, before.epoch),
                            );
                        }
                        Some(_) => {}
                        None if r.open_before => {
                            return fail("item-close-fenced", format!("{} closed a task nobody holds (never claimed, or its lease was swept), naming claim {:?}", me(t), r.named));
                        }
                        None => {}
                    }
                    if r.open_after {
                        return fail("item-close-closes", format!("{}'s close was accepted but the task is still open", me(t)));
                    }
                    w.state.closed = true;
                    w.state.reached.push((w.step, "closed-by-holder"));
                } else {
                    match &r.before {
                        // Only the epoch tells this run from the holder: the
                        // same thread, a claim later.
                        Some(c) if stale && c.holder == me(t) && r.named != Some(c.epoch) => w.state.reached.push((w.step, "stale-epoch-close-refused")),
                        Some(c) if c.holder != me(t) => w.state.reached.push((w.step, "stale-close-refused")),
                        None if r.open_before && r.named.is_some() => w.state.reached.push((w.step, "swept-close-refused")),
                        _ => {}
                    }
                }
            }
            LeaseAct::Pass { .. } | LeaseAct::Sweep => {}
        }
        if let Some(after) = &r.after {
            w.state.top_epoch = w.state.top_epoch.max(after.epoch);
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, LeaseState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        let app = w.app::<LeaseApp>(HOST);
        let (open, claim) = app.view(app.rec.now);
        if w.state.closed && open {
            return fail("item-closed-stays-closed", "a closed task is open again".to_owned());
        }
        if let Some(claim) = claim {
            if claim.epoch < w.state.top_epoch {
                return fail("item-epoch-never-falls", format!("the claim's epoch {} is below {} seen before", claim.epoch, w.state.top_epoch));
            }
        }
        Ok(())
    }
}
