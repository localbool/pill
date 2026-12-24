//! The planner for saved resets: when each is best spent, if at all.
//!
//! Each provider's accounts are one pool. Their windows are run forward
//! hour by hour for 14 days, with the use each window has shown, and the
//! hours the pool cannot meet are its shortfall. Within the first week,
//! at the first short hour, every reset that could be spent then is tried
//! in a copy of the run, and the one that removes the most shortfall, and
//! returns enough of itself, is kept; then the next short hour, and so on.
//!
//! - Units: a window's room is its share times what the account's plan is
//!   worth (`worth`), so a Max and a Pro account weigh as they should. A
//!   limit on some models within the week's (Fable's) holds its `allowance`
//!   of the week; a 5-hour window about an eighth of a week.
//! - Use: for each window, what is used over the part of its cycle gone,
//!   blended with what the last readings moved by ([`Burns`]). The models
//!   an account serves fall into lanes by the windows that limit them (all
//!   models, Fable, Gemini, Claude & GPT…); a lane's use is that of its
//!   narrowest weekly window, less what narrower lanes already take of it.
//!   The pool's use of a lane goes to the account whose week resets soonest
//!   first.
//! - A reset that keeps the week's clock (Claude, Antigravity) is worth the
//!   shortfall it removes. One that starts the week again (Codex) only the
//!   shortfall of the week after it, times the share of the old week still
//!   ahead: it is not spent hours before the window would reset by itself.
//! - It is spent only where it returns enough of itself for the weekly
//!   cycles left before it lapses: half with 3 or more, 35% with 2, 20% with
//!   1, anything in its last, or 8 hours of the pool's use.
//! - Among those within a tenth of the best: one the member armed; then, of
//!   a scope whose resets will all be needed before they lapse, the one that
//!   wastes least of itself (so an all-model reset is not spent where only
//!   Fable is short); then the one that lapses first.
//! - A reset that clears a week is never spent for a 5-hour limit alone
//!   while another account has room for that lane, or the 5 hours end within
//!   2, unless the whole lane is dry and the week is half used or the reset
//!   lapses within 72 hours. A week that clears also clears a 5-hour window
//!   on the same models that was held shut by it (Antigravity's `disabled`).
//! - A reset that lapses within the week and is not in the plan is advised
//!   for its best hour; one below its claim threshold is listed to unlock.
//! - Accounts that serve the same work are one pool. An account kept to
//!   some work lends no room to one that serves everywhere; one that serves
//!   everywhere lends its room to one kept to work it reaches too, that is
//!   anything not in a sealed compartment.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

use pill_proto::resets::{ExpiringReset, HeldAt, PlanStep, ResetPlan, ScopeOutlook, UnlockReset, Verdict};
use pill_proto::{Millis, ResetAdvice, ResetIneligibleReason, SavedReset, Window, WindowKind, EXPIRING_SOON_MS, HOUR_MS, WEEK_MS};

/// Simulated hours.
pub const HORIZON_H: usize = 14 * 24;
/// Shortfalls inside this many hours get a reset planned.
pub const DECIDE_H: usize = 7 * 24;
/// An hour is short when more than this share of its use is unmet.
const SHORT_FRAC: f64 = 0.05;
/// The most resets one plan spends.
const MAX_PLAN: usize = 16;
/// A 5-hour window's room beside its week's, where nothing better is known.
const SESSION_SHARE: f64 = 0.12;
/// A day's window beside its week's.
const DAY_SHARE: f64 = 0.2;

/// One account as the planner sees it.
#[derive(Clone, Debug, PartialEq)]
pub struct PlanAccount {
    pub name: String,
    pub provider: String,
    /// What its plan's window is worth beside the others'.
    pub worth: f64,
    /// Whether it serves now (on, signed in).
    pub live: bool,
    pub models: Vec<String>,
    pub windows: Vec<Window>,
    pub caps: BTreeMap<String, f64>,
    pub resets: Vec<SavedReset>,
    /// Who it serves (its reach, as a key): only accounts that serve the
    /// same work are one pool, so one kept to a compartment neither lends
    /// room to, nor takes use from, an account that serves elsewhere.
    pub reach: String,
    /// Whether its reach names a sealed compartment, or a project in one:
    /// work an account that serves everywhere cannot take.
    pub sealed: bool,
}

impl PlanAccount {
    /// An account whose reach is not known to name sealed work.
    pub fn of(row: &pill_proto::Account, worth: f64) -> PlanAccount {
        PlanAccount {
            name: row.name.clone(),
            provider: row.provider.trim().to_ascii_lowercase(),
            worth: if worth > 0.0 { worth } else { 1.0 },
            live: matches!(row.state, pill_proto::AccountState::Ok | pill_proto::AccountState::Limited),
            models: row.models.keys().cloned().collect(),
            windows: row.windows.clone(),
            caps: BTreeMap::new(),
            resets: row.saved_resets.clone(),
            reach: reach_key(&row.reach),
            sealed: false,
        }
    }

    /// An account, with the record's sealed compartments and the projects
    /// in them to tell whether its reach names sealed work.
    pub fn of_in(row: &pill_proto::Account, worth: f64, sealed: &Sealed) -> PlanAccount {
        PlanAccount { sealed: sealed.reached_by(&row.reach), ..PlanAccount::of(row, worth) }
    }
}

/// A reach as a key: everywhere is the empty one. Tidied first, so the
/// order its lists were set in never splits a pool.
pub fn reach_key(reach: &pill_proto::Reach) -> String {
    if reach.is_everywhere() {
        String::new()
    } else {
        serde_json::to_string(&reach.clone().tidy()).unwrap_or_default()
    }
}

/// The record's sealed compartments, and the projects in them.
#[derive(Clone, Debug, Default)]
pub struct Sealed {
    pub compartments: HashSet<pill_proto::CompartmentId>,
    pub projects: HashSet<pill_proto::ProjectId>,
}

impl Sealed {
    pub fn of(compartments: &[pill_proto::Compartment], projects: &[pill_proto::Project]) -> Sealed {
        let compartments: HashSet<pill_proto::CompartmentId> = compartments.iter().filter(|c| c.sealed).map(|c| c.id.clone()).collect();
        let projects = projects.iter().filter(|p| p.compartment.as_ref().is_some_and(|c| compartments.contains(c))).map(|p| p.id.clone()).collect();
        Sealed { compartments, projects }
    }

    /// Whether the reach names sealed work.
    pub fn reached_by(&self, reach: &pill_proto::Reach) -> bool {
        reaches_sealed(reach, &self.compartments, &self.projects)
    }
}

/// Whether a reach names a sealed compartment, or a project in one: the
/// only work a reach that serves everywhere does not also reach.
pub fn reaches_sealed(reach: &pill_proto::Reach, sealed_compartments: &HashSet<pill_proto::CompartmentId>, sealed_projects: &HashSet<pill_proto::ProjectId>) -> bool {
    match &reach.projects {
        pill_proto::ProjectReach::Compartments { compartments } => compartments.iter().any(|c| sealed_compartments.contains(c)),
        pill_proto::ProjectReach::Only { projects } => projects.iter().any(|p| sealed_projects.contains(p)),
        _ => false,
    }
}

// ------------------------------------------------------------------ burns

/// What the last readings of each window showed, so its recent pace is
/// known beside its pace over the cycle. Kept by the hub while it runs.
#[derive(Default)]
pub struct Burns {
    seen: Mutex<HashMap<(String, String), Seen>>,
}

#[derive(Clone, Copy, Debug)]
struct Seen {
    used: f64,
    at: Millis,
    resets_at: Option<Millis>,
    /// Share per hour, smoothed. None until two readings in one cycle.
    pace: Option<f64>,
}

impl Burns {
    /// The hub's own.
    pub fn global() -> &'static Burns {
        static BURNS: std::sync::OnceLock<Burns> = std::sync::OnceLock::new();
        BURNS.get_or_init(Burns::default)
    }

    /// A new reading of an account's windows.
    pub fn saw(&self, account: &str, windows: &[Window], now: Millis) {
        let mut seen = self.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        for w in windows.iter().filter(|w| w.error.is_none() && w.read_at.is_some()) {
            let key = (account.to_owned(), w.name.clone());
            let next = match seen.get(&key) {
                Some(before) if now - before.at >= 20 * 60_000 => {
                    let same_cycle = match (before.resets_at, w.resets_at) {
                        (Some(a), Some(b)) => (a - b).abs() <= HOUR_MS,
                        (None, None) => true,
                        _ => false,
                    };
                    let pace = if same_cycle && w.used >= before.used {
                        let rate = (w.used - before.used) / ((now - before.at) as f64 / HOUR_MS as f64);
                        Some(before.pace.map_or(rate, |p| 0.6 * rate + 0.4 * p))
                    } else {
                        before.pace
                    };
                    Seen { used: w.used, at: now, resets_at: w.resets_at, pace }
                }
                Some(before) => *before,
                None => Seen { used: w.used, at: now, resets_at: w.resets_at, pace: None },
            };
            seen.insert(key, next);
        }
    }

    /// A window's recent share used per hour, where two readings told it.
    pub fn pace(&self, account: &str, window: &str) -> Option<f64> {
        self.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&(account.to_owned(), window.to_owned())).and_then(|s| s.pace)
    }
}

// ------------------------------------------------------------- the model

#[derive(Clone, Debug)]
struct Win {
    name: String,
    span: Millis,
    cap: f64,
    used: f64,
    resets_at: Option<Millis>,
    /// None: every model.
    models: Option<Vec<String>>,
}

impl Win {
    fn weekly(&self) -> bool {
        self.span >= 24 * HOUR_MS
    }
    fn short(&self) -> bool {
        self.span < 24 * HOUR_MS
    }
    fn room(&self) -> f64 {
        (self.cap - self.used).max(0.0)
    }
}

#[derive(Clone, Debug)]
struct Acct {
    live: bool,
    windows: Vec<Win>,
    /// Lane key → the windows that limit it.
    lanes: BTreeMap<String, Vec<usize>>,
}

/// One pool, ready to run.
#[derive(Clone, Debug)]
struct Pool {
    accounts: Vec<Acct>,
    /// Lane key → use per hour.
    demand: BTreeMap<String, f64>,
}

/// A reset spent at a step: (step, account index, reset index).
type Chosen = (usize, usize, usize);

fn cap_of(account: &PlanAccount, w: &Window) -> f64 {
    let base = match w.span_ms() {
        s if s < 24 * HOUR_MS => SESSION_SHARE,
        s if s < WEEK_MS => DAY_SHARE,
        _ => 1.0,
    };
    let share = w.allowance.filter(|a| *a > 0.0).unwrap_or(1.0);
    let capped = account.caps.get(&w.name).copied().filter(|c| *c > 0.0).unwrap_or(1.0).min(1.0);
    account.worth * base * share * capped
}

fn build(accounts: &[PlanAccount], burns: &Burns, now: Millis) -> Pool {
    let mut out = Vec::new();
    let mut demand: BTreeMap<String, f64> = BTreeMap::new();
    for account in accounts {
        let windows: Vec<Win> = account
            .windows
            .iter()
            .filter(|w| w.read_at.is_some())
            .map(|w| {
                let cap = cap_of(account, w);
                let capped_share = account.caps.get(&w.name).copied().filter(|c| *c > 0.0).unwrap_or(1.0).min(1.0);
                Win {
                    name: w.name.clone(),
                    span: w.span_ms(),
                    cap,
                    used: (w.used / capped_share).min(1.0) * cap,
                    resets_at: w.resets_at.filter(|at| *at > now),
                    models: match &w.kind {
                        WindowKind::Scoped { models } => Some(models.clone()),
                        _ => None,
                    },
                }
            })
            .collect();
        // Lanes: the account's models, by the windows that limit each.
        let mut lanes: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        let models: Vec<String> = if account.models.is_empty() { vec!["*".into()] } else { account.models.clone() };
        for model in &models {
            let limits: Vec<usize> = windows.iter().enumerate().filter(|(_, w)| w.models.as_ref().is_none_or(|m| m.contains(model))).map(|(i, _)| i).collect();
            if limits.is_empty() {
                continue;
            }
            let mut key: Vec<&str> = limits.iter().map(|i| windows[*i].name.as_str()).collect();
            key.sort();
            lanes.entry(key.join("+")).or_insert(limits);
        }
        // Each lane's use: its narrowest weekly window's, less what the
        // narrower lanes inside that window take.
        let weekly_of = |lane: &Vec<usize>| lane.iter().copied().filter(|i| windows[*i].weekly()).collect::<Vec<usize>>();
        let lanes_in = |w: usize| lanes.values().filter(|l| l.contains(&w)).count();
        let mut order: Vec<(&String, &Vec<usize>)> = lanes.iter().collect();
        order.sort_by_key(|(_, l)| std::cmp::Reverse(weekly_of(l).len()));
        let mut assigned: BTreeMap<String, f64> = BTreeMap::new();
        for (key, lane) in order {
            let Some(own) = weekly_of(lane).into_iter().min_by_key(|w| lanes_in(*w)) else { continue };
            let w = &windows[own];
            let window = account.windows.iter().find(|x| x.name == w.name);
            let elapsed_h = match w.resets_at {
                Some(at) => ((w.span - (at - now)).clamp(HOUR_MS, w.span)) as f64 / HOUR_MS as f64,
                None => w.span as f64 / HOUR_MS as f64,
            };
            let cycle = w.used / elapsed_h;
            let recent = window.and_then(|_| burns.pace(&account.name, &w.name)).map(|p| p * w.cap);
            let pace = match recent {
                Some(r) => 0.6 * r + 0.4 * cycle,
                None => cycle,
            };
            let inside: f64 = assigned.iter().filter(|(k, _)| lanes.get(*k).is_some_and(|l| l.contains(&own))).map(|(_, d)| d).sum();
            let d = (pace - inside).max(0.0);
            assigned.insert(key.clone(), d);
            if account.live {
                *demand.entry(key.clone()).or_default() += d;
            }
        }
        out.push(Acct { live: account.live, windows, lanes });
    }
    Pool { accounts: out, demand }
}

/// What spending `reset` at `t` does to an account.
fn apply(x: &mut Acct, reset: &SavedReset, t: Millis) {
    let cleared = reset.cleared();
    let mut week_scopes: Vec<Option<Vec<String>>> = Vec::new();
    for w in x.windows.iter_mut().filter(|w| cleared.contains(&w.name.as_str())) {
        let was_full = w.used >= 0.999 * w.cap;
        w.used = 0.0;
        if w.short() {
            w.resets_at = None;
        } else {
            if reset.restarts_week {
                w.resets_at = Some(t + w.span);
            }
            if was_full {
                week_scopes.push(w.models.clone());
            }
        }
    }
    // A short window on the same models that the full week held shut.
    for w in x.windows.iter_mut().filter(|w| w.short() && w.used >= 0.999 * w.cap) {
        if week_scopes.contains(&w.models) {
            w.used = 0.0;
            w.resets_at = None;
        }
    }
}

struct Run {
    short: Vec<f64>,
    total: f64,
    first: Option<usize>,
    /// Per step, the state of each account's windows: (used, resets_at).
    #[allow(clippy::type_complexity)]
    snaps: Option<Vec<Vec<Vec<(f64, Option<Millis>)>>>>,
}

fn simulate(pool: &Pool, resets: &[&SavedReset], chosen: &[Chosen], now: Millis, steps: usize, trace: bool) -> Run {
    let mut accts = pool.accounts.clone();
    let mut short = vec![0.0; steps];
    let mut snaps = trace.then(Vec::new);
    let (mut total, mut first) = (0.0, None);
    for (k, slot) in short.iter_mut().enumerate() {
        let t = now + k as Millis * HOUR_MS;
        for a in &mut accts {
            for w in &mut a.windows {
                if let Some(at) = w.resets_at {
                    if at <= t {
                        w.used = 0.0;
                        w.resets_at = if w.short() {
                            None
                        } else {
                            let mut next = at;
                            while next <= t {
                                next += w.span;
                            }
                            Some(next)
                        };
                    }
                }
            }
        }
        for (step, a, r) in chosen {
            if *step == k {
                if let (Some(x), Some(reset)) = (accts.get_mut(*a), resets.get(*r)) {
                    apply(x, reset, t);
                }
            }
        }
        if let Some(snaps) = snaps.as_mut() {
            snaps.push(accts.iter().map(|a| a.windows.iter().map(|w| (w.used, w.resets_at)).collect()).collect());
        }
        let mut unmet = 0.0;
        let mut d_all = 0.0;
        for (lane, need) in &pool.demand {
            let mut need = *need;
            d_all += need;
            let mut serving: Vec<usize> = (0..accts.len()).filter(|i| accts[*i].live && accts[*i].lanes.contains_key(lane)).collect();
            serving.sort_by_key(|i| {
                let a = &accts[*i];
                a.lanes[lane].iter().filter_map(|w| a.windows[*w].resets_at.filter(|_| a.windows[*w].weekly())).min().unwrap_or(Millis::MAX)
            });
            for i in serving {
                if need <= 1e-12 {
                    break;
                }
                let a = &mut accts[i];
                let limits = a.lanes[lane].clone();
                let room = limits.iter().map(|w| a.windows[*w].room()).fold(f64::INFINITY, f64::min);
                if room <= 1e-12 {
                    continue;
                }
                let take = need.min(room);
                for w in limits {
                    let win = &mut a.windows[w];
                    win.used += take;
                    if win.short() && win.resets_at.is_none() {
                        win.resets_at = Some(t + win.span);
                    }
                }
                need -= take;
            }
            unmet += need.max(0.0);
        }
        *slot = unmet;
        total += unmet;
        if first.is_none() && d_all > 0.0 && unmet > SHORT_FRAC * d_all {
            first = Some(k);
        }
    }
    Run { short, total, first, snaps }
}

// ------------------------------------------------------------- the plan

fn cycles_left(expires_at: Option<Millis>, t: Millis) -> u32 {
    match expires_at {
        None => 99,
        Some(at) => ((at - t).max(0) / WEEK_MS) as u32,
    }
}

/// The share of what a reset could give back that it must return to be
/// spent: a later, better moment is likelier with more cycles left.
pub fn efficiency_bar(cycles: u32) -> f64 {
    match cycles {
        0 => 0.0,
        1 => 0.2,
        2 => 0.35,
        _ => 0.5,
    }
}

/// Whether, by the simulated state, a reset can be claimed at `t`.
fn claimable_at(r: &SavedReset, state: &[(f64, Option<Millis>)], x: &Acct, t: Millis) -> bool {
    if r.left == 0 || r.expired(t) || r.starts_at.is_some_and(|at| at > t) || r.cooldown_until.is_some_and(|at| at > t) {
        return false;
    }
    let cleared = r.cleared();
    let used_share = x.windows.iter().zip(state).filter(|(w, _)| cleared.contains(&w.name.as_str())).map(|(w, (u, _))| if w.cap > 0.0 { u / w.cap } else { 0.0 }).fold(0.0, f64::max);
    let weekly_share = x.windows.iter().zip(state).filter(|(w, _)| w.weekly() && cleared.contains(&w.name.as_str())).map(|(w, (u, _))| if w.cap > 0.0 { u / w.cap } else { 0.0 }).fold(0.0, f64::max);
    match &r.ineligible_reason {
        None => r.usable,
        Some(ResetIneligibleReason::RequiresLimit) => weekly_share >= 0.99 || r.usable,
        Some(ResetIneligibleReason::UsageBelowThreshold) => r.min_usage_to_claim.is_some_and(|m| used_share >= m),
        Some(ResetIneligibleReason::Cooldown) | Some(ResetIneligibleReason::NotStarted) => true,
        _ => false,
    }
}

struct Tried {
    a: usize,
    r: usize,
    trial: Run,
    value: f64,
    eff: f64,
    cycles: u32,
    restorable: f64,
    potential: f64,
    natural: Option<Millis>,
}

/// One provider's plan.
struct PoolPlan {
    steps: Vec<PlanStep>,
    held: Vec<HeldAt>,
    expiring: Vec<ExpiringReset>,
    outlook: Vec<ScopeOutlook>,
    short_within_week: bool,
}

fn plan_pool(provider: &str, accounts: &[PlanAccount], burns: &Burns, now: Millis) -> PoolPlan {
    let pool = build(accounts, burns, now);
    let resets: Vec<&SavedReset> = accounts.iter().flat_map(|a| a.resets.iter()).collect();
    let owner: Vec<usize> = accounts.iter().enumerate().flat_map(|(i, a)| a.resets.iter().map(move |_| i)).collect();
    let demand_h: f64 = pool.demand.values().sum();
    let outlook = outlook(provider, accounts, &pool, &resets, &owner, demand_h, now);
    let scarce = |scope: &str| outlook.iter().any(|o| o.scope == scope && o.scarce);
    let baseline = simulate(&pool, &resets, &[], now, HORIZON_H, false);
    let short_within_week = baseline.first.is_some_and(|k| k < DECIDE_H);
    let mut cur = baseline;
    let mut chosen: Vec<Chosen> = Vec::new();
    let mut steps: Vec<PlanStep> = Vec::new();
    let mut held: Vec<HeldAt> = Vec::new();
    let mut blocked: Vec<usize> = Vec::new();
    while steps.len() < MAX_PLAN {
        let mut k = cur.first;
        while let Some(at) = k {
            if !blocked.contains(&at) {
                break;
            }
            k = (at + 1..DECIDE_H).find(|j| !blocked.contains(j) && cur.short[*j] > SHORT_FRAC * demand_h);
        }
        let Some(k) = k.filter(|k| *k < DECIDE_H) else { break };
        let t = now + k as Millis * HOUR_MS;
        let state = simulate(&pool, &resets, &chosen, now, k + 1, true).snaps.and_then(|mut s| s.pop()).unwrap_or_default();
        let mut tried: Vec<(bool, Tried)> = Vec::new();
        for (r, reset) in resets.iter().enumerate() {
            let a = owner[r];
            let x = &pool.accounts[a];
            if !x.live || chosen.iter().any(|(_, _, c)| *c == r) {
                continue;
            }
            let st = &state[a];
            if !claimable_at(reset, st, x, t) {
                continue;
            }
            let cleared = reset.cleared();
            let mine = |w: &Win| cleared.contains(&w.name.as_str());
            let weekly: Vec<usize> = x.windows.iter().enumerate().filter(|(_, w)| w.weekly() && mine(w)).map(|(i, _)| i).collect();
            let potential = weekly.iter().map(|i| x.windows[*i].cap).fold(0.0, f64::max);
            let restorable = weekly.iter().map(|i| st[*i].0).fold(0.0, f64::max);
            let session_blocked = x.windows.iter().zip(st).any(|(w, (u, _))| w.short() && mine(w) && w.cap - u < 0.02 * w.cap);
            if potential <= 0.0 || (restorable < 0.03 * potential && !session_blocked) {
                continue;
            }
            // A week's reset for a 5-hour limit alone.
            let week_room = weekly.iter().map(|i| x.windows[*i].cap - st[*i].0).fold(f64::INFINITY, f64::min);
            if session_blocked && week_room > 0.05 * potential {
                let lanes: Vec<&String> = x.lanes.iter().filter(|(_, l)| l.iter().any(|i| mine(&x.windows[*i]))).map(|(k, _)| k).collect();
                let sibling_room = pool.accounts.iter().enumerate().any(|(i, s)| {
                    i != a && s.live && lanes.iter().any(|lane| s.lanes.get(*lane).is_some_and(|l| l.iter().map(|w| s.windows[*w].cap - state[i][*w].0).fold(f64::INFINITY, f64::min) > 0.02 * s.windows[l[0]].cap.max(1e-9)))
                });
                let soon = x.windows.iter().zip(st).any(|(w, (_, at))| w.short() && mine(w) && at.is_some_and(|at| at - t < 2 * HOUR_MS));
                let substantial = restorable >= 0.5 * potential || reset.expires_at.is_some_and(|at| at - t <= EXPIRING_SOON_MS);
                let dry = !sibling_room;
                if (sibling_room || soon) && !(dry && substantial) {
                    continue;
                }
            }
            let mut with = chosen.clone();
            with.push((k, a, r));
            let trial = simulate(&pool, &resets, &with, now, HORIZON_H, false);
            let natural = weekly.iter().filter_map(|i| st[*i].1).min();
            let value = if reset.restarts_week {
                let absorbed = potential.min(cur.short[k..(k + DECIDE_H).min(HORIZON_H)].iter().sum());
                let ahead = natural.map_or(1.0, |at| ((at - t) as f64 / WEEK_MS as f64).clamp(0.0, 1.0));
                absorbed * ahead
            } else {
                cur.total - trial.total
            };
            if value <= 1e-9 {
                continue;
            }
            let eff = (value / potential).min(1.0);
            let cycles = cycles_left(reset.expires_at, t);
            let ok = eff >= efficiency_bar(cycles) || value >= 8.0 * demand_h;
            tried.push((ok, Tried { a, r, trial, value, eff, cycles, restorable, potential, natural }));
        }
        let best_eff = tried.iter().map(|(_, c)| c.eff).fold(0.0, f64::max);
        let mut worth: Vec<Tried> = tried.into_iter().filter(|(ok, _)| *ok).map(|(_, c)| c).collect();
        if worth.is_empty() {
            blocked.push(k);
            if best_eff > 0.0 {
                held.push(HeldAt { provider: provider.to_owned(), at: t, best_efficiency: round2(best_eff) });
            }
            if blocked.len() > 24 {
                break;
            }
            continue;
        }
        let top = worth.iter().map(|c| c.value).fold(0.0, f64::max);
        worth.retain(|c| c.value >= 0.9 * top);
        worth.sort_by(|x, y| {
            let (rx, ry) = (resets[x.r], resets[y.r]);
            (!rx.when_best)
                .cmp(&!ry.when_best)
                .then_with(|| {
                    let ex = if scarce(&rx.scope) { x.eff } else { 1.0 };
                    let ey = if scarce(&ry.scope) { y.eff } else { 1.0 };
                    ey.partial_cmp(&ex).unwrap_or(std::cmp::Ordering::Equal)
                })
                .then(rx.expires_at.unwrap_or(Millis::MAX).cmp(&ry.expires_at.unwrap_or(Millis::MAX)))
                .then(y.value.partial_cmp(&x.value).unwrap_or(std::cmp::Ordering::Equal))
        });
        let pick = worth.swap_remove(0);
        let reset = resets[pick.r];
        let account = &accounts[pick.a];
        let x = &pool.accounts[pick.a];
        // A narrower reset of the same account, at the same moment.
        let narrower = (reset.scope == "all")
            .then(|| {
                account.resets.iter().filter(|o| o.scope != "all" && o.left > 0 && !o.expired(t)).map(|o| {
                    let c = o.cleared();
                    x.windows.iter().zip(&state[pick.a]).filter(|(w, _)| w.weekly() && c.contains(&w.name.as_str())).map(|(_, (u, _))| *u).fold(0.0, f64::max) / pick.potential
                })
                .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))))
            })
            .flatten();
        chosen.push((k, pick.a, pick.r));
        steps.push(PlanStep {
            account: account.name.clone(),
            provider: provider.to_owned(),
            reset_id: reset.id.clone(),
            label: reset.label.clone(),
            scope: reset.scope.clone(),
            at: t,
            // Now only where the provider says it can be spent now: one the
            // run says will be claimable later is not due yet.
            now: k == 0 && reset.usable && reset.ineligible_reason.is_none() && reset.cooldown_until.is_none_or(|at| at <= now),
            restores: round2(pick.restorable / pick.potential),
            hours: round_half(if demand_h > 0.0 { pick.value / demand_h } else { 0.0 }),
            efficiency: round2(pick.eff),
            expires_at: reset.expires_at,
            cycles_left: pick.cycles,
            natural_reset_at: pick.natural,
            restarts_week: reset.restarts_week,
            next_reset_at: if reset.restarts_week { Some(t + WEEK_MS) } else { pick.natural },
            armed: reset.when_best,
            scarce: scarce(&reset.scope),
            narrower: narrower.map(round2),
        });
        cur = pick.trial;
    }
    steps.sort_by_key(|s| s.at);
    let expiring = expiring(provider, accounts, &pool, &resets, &owner, &chosen, now);
    PoolPlan { steps, held, expiring, outlook, short_within_week }
}

/// Will each scope's resets all be needed before they lapse, at the pool's pace?
fn outlook(provider: &str, accounts: &[PlanAccount], pool: &Pool, resets: &[&SavedReset], owner: &[usize], demand_h: f64, now: Millis) -> Vec<ScopeOutlook> {
    // Each account's week: its all-model week where it has one, else its
    // families' weeks side by side (Antigravity's).
    let capacity: f64 = pool
        .accounts
        .iter()
        .filter(|a| a.live)
        .map(|a| {
            let all = a.windows.iter().filter(|w| w.weekly() && w.models.is_none()).map(|w| w.cap).fold(0.0, f64::max);
            if all > 0.0 { all } else { a.windows.iter().filter(|w| w.weekly()).map(|w| w.cap).sum() }
        })
        .sum();
    let deficit = (demand_h * 168.0 - capacity).max(0.0);
    let mut kinds: BTreeMap<String, (u32, f64, Option<Millis>)> = BTreeMap::new();
    for (r, reset) in resets.iter().enumerate() {
        if reset.left == 0 || reset.expired(now) {
            continue;
        }
        let x = &pool.accounts[owner[r]];
        let cleared = reset.cleared();
        let gives = x.windows.iter().filter(|w| w.weekly() && cleared.contains(&w.name.as_str())).map(|w| w.cap).fold(0.0, f64::max);
        let k = kinds.entry(reset.scope.clone()).or_insert((0, 0.0, None));
        k.0 += reset.left;
        k.1 += reset.left as f64 * gives;
        if let Some(at) = reset.expires_at {
            k.2 = Some(k.2.map_or(at, |b| b.min(at)));
        }
    }
    let _ = accounts;
    #[allow(clippy::type_complexity)]
    let mut order: Vec<(String, (u32, f64, Option<Millis>))> = kinds.into_iter().collect();
    order.sort_by_key(|(_, k)| k.2.unwrap_or(Millis::MAX));
    let mut used_before = 0.0;
    order
        .into_iter()
        .map(|(scope, (banked, gives, expires_at))| {
            let weeks = ((expires_at.unwrap_or(now + 8 * WEEK_MS) - now) as f64 / WEEK_MS as f64).max(0.0);
            let need = (deficit * weeks - used_before).max(0.0);
            let each = if banked > 0 { gives / banked as f64 } else { 0.0 };
            used_before += need.min(gives);
            ScopeOutlook {
                provider: provider.to_owned(),
                scope,
                banked,
                expires_at,
                needed: round2(if each > 0.0 { (need / each).min(banked as f64) } else { 0.0 }),
                scarce: gives > 0.0 && need >= gives * 0.95,
            }
        })
        .collect()
}

/// Resets that lapse within the week, are not in the plan and can be
/// claimed: the hour before each lapses that gives back most.
fn expiring(provider: &str, accounts: &[PlanAccount], pool: &Pool, resets: &[&SavedReset], owner: &[usize], chosen: &[Chosen], now: Millis) -> Vec<ExpiringReset> {
    let trace = simulate(pool, resets, chosen, now, DECIDE_H, true).snaps.unwrap_or_default();
    let mut out = Vec::new();
    for (r, reset) in resets.iter().enumerate() {
        let Some(exp) = reset.expires_at else { continue };
        if chosen.iter().any(|(_, _, c)| *c == r) || reset.left == 0 || exp <= now || exp > now + WEEK_MS {
            continue;
        }
        let a = owner[r];
        let x = &pool.accounts[a];
        let cleared = reset.cleared();
        let last = (((exp - now) / HOUR_MS) as usize).saturating_sub(1).min(trace.len().saturating_sub(1));
        let mut best: Option<(usize, f64, f64)> = None;
        for (k, snap) in trace.iter().enumerate().take(last + 1) {
            let t = now + k as Millis * HOUR_MS;
            let st = &snap[a];
            if !claimable_at(reset, st, x, t) {
                continue;
            }
            let (restorable, cap, natural) = x
                .windows
                .iter()
                .zip(st)
                .filter(|(w, _)| w.weekly() && cleared.contains(&w.name.as_str()))
                .fold((0.0, 0.0, None::<Millis>), |(u, c, n), (w, (used, at))| (f64::max(u, *used), f64::max(c, w.cap), match (n, *at) { (Some(n), Some(at)) => Some(n.min(at)), (n, at) => n.or(at) }));
            let hours_to_natural = natural.map_or(168.0, |at| ((at - t) as f64 / HOUR_MS as f64).max(0.0));
            let share = (hours_to_natural / if reset.restarts_week { 168.0 } else { 24.0 }).min(1.0);
            let score = restorable * share;
            if best.is_none_or(|(_, s, _)| score > s) {
                best = Some((k, score, if cap > 0.0 { restorable / cap } else { 0.0 }));
            }
        }
        let Some((k, _, restores)) = best else { continue };
        out.push(ExpiringReset {
            account: accounts[a].name.clone(),
            provider: provider.to_owned(),
            reset_id: reset.id.clone(),
            label: reset.label.clone(),
            scope: reset.scope.clone(),
            expires_at: Some(exp),
            at: now + k as Millis * HOUR_MS,
            restores: round2(restores),
        });
    }
    out.sort_by_key(|e| e.expires_at);
    out
}

fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

fn round_half(x: f64) -> f64 {
    (x * 2.0).round() / 2.0
}

/// The whole plan, over every provider's accounts.
pub fn plan(accounts: &[PlanAccount], burns: &Burns, now: Millis) -> ResetPlan {
    let banked: u32 = accounts.iter().flat_map(|a| a.resets.iter()).filter(|r| !r.expired(now)).map(|r| r.left).sum();
    // One pool for each provider and reach.
    let mut by: BTreeMap<(String, String), Vec<PlanAccount>> = BTreeMap::new();
    for a in accounts {
        by.entry((a.provider.clone(), a.reach.clone())).or_default().push(a.clone());
    }
    let mut out = ResetPlan { at: now, banked, ..ResetPlan::default() };
    let mut short = false;
    for ((provider, reach), pool) in &by {
        if !pool.iter().any(|a| !a.resets.is_empty()) {
            continue;
        }
        // Kept to work an account that serves everywhere reaches too: those
        // lend their room and bring their use, with no resets of their own
        // here (they are planned in their own pool).
        let lenders: Vec<PlanAccount> = if reach.is_empty() || pool.iter().any(|a| a.sealed) {
            Vec::new()
        } else {
            accounts.iter().filter(|a| a.provider == *provider && a.reach.is_empty()).map(|a| PlanAccount { resets: Vec::new(), ..a.clone() }).collect()
        };
        let p = if lenders.is_empty() {
            plan_pool(provider, pool, burns, now)
        } else {
            plan_pool(provider, &[pool.as_slice(), lenders.as_slice()].concat(), burns, now)
        };
        short |= p.short_within_week;
        out.steps.extend(p.steps);
        out.held.extend(p.held);
        out.expiring.extend(p.expiring);
        out.outlook.extend(p.outlook);
    }
    out.steps.sort_by_key(|s| s.at);
    for a in accounts {
        for r in a.resets.iter().filter(|r| r.wants_use(now)) {
            let soon = r.expires_at.is_some_and(|at| at - now <= EXPIRING_SOON_MS);
            let mut models = r.models.clone();
            if models.is_empty() {
                for w in a.windows.iter().filter(|w| r.cleared().contains(&w.name.as_str())) {
                    if let WindowKind::Scoped { models: m } = &w.kind {
                        models.extend(m.iter().cloned());
                    }
                }
                models.sort();
                models.dedup();
            }
            out.unlock.push(UnlockReset {
                account: a.name.clone(),
                provider: a.provider.clone(),
                reset_id: r.id.clone(),
                label: r.label.clone(),
                scope: r.scope.clone(),
                expires_at: r.expires_at,
                models,
                min_usage: r.min_usage_to_claim,
                expiring_soon: soon,
            });
        }
    }
    out.unlock.sort_by_key(|u| u.expires_at.unwrap_or(Millis::MAX));
    out.verdict = if banked == 0 {
        Verdict::None
    } else if let Some(s) = out.steps.iter().find(|s| s.now) {
        Verdict::Spend { account: s.account.clone(), reset_id: s.reset_id.clone(), scope: s.scope.clone(), restores: s.restores, hours: s.hours }
    } else if let Some(u) = out.unlock.iter().find(|u| u.expiring_soon) {
        Verdict::Unlock { account: u.account.clone(), reset_id: u.reset_id.clone(), scope: u.scope.clone(), expires_at: u.expires_at }
    } else if let Some(s) = out.steps.first() {
        Verdict::Later { account: s.account.clone(), reset_id: s.reset_id.clone(), at: s.at }
    } else if short {
        Verdict::Hold
    } else {
        Verdict::Covered { days: 7 }
    };
    out.line = line(&out, now);
    out
}

fn hours(ms: Millis) -> String {
    let h = (ms.max(0) as f64 / HOUR_MS as f64).round() as i64;
    if h >= 48 {
        format!("{}d", h / 24)
    } else {
        format!("{h}h")
    }
}

/// A reset's scope in words, as Settings says it: every model, a family,
/// or one model's own limit.
pub fn scope_words(scope: &str) -> String {
    match scope {
        "" | "all" => "all models".into(),
        "gemini" => "Gemini".into(),
        "gemini-argon" => "Gemini Argon".into(),
        "3p" => "Claude & GPT".into(),
        "unknown" => "some models".into(),
        other => {
            let words = other.replace(['-', '_'], " ");
            let mut chars = words.chars();
            match chars.next() {
                Some(c) => format!("{}{} only", c.to_uppercase(), chars.as_str()),
                None => "all models".into(),
            }
        }
    }
}

fn line(plan: &ResetPlan, now: Millis) -> String {
    let pct = |x: f64| (x * 100.0).round() as i64;
    match &plan.verdict {
        Verdict::None => "No saved resets.".into(),
        Verdict::Covered { days } => format!("Hold all {} resets: your limits cover the next {days} days.", plan.banked),
        Verdict::Spend { account, scope, restores, hours: h, .. } => format!("Spend {account} ({}) now: it gives back {}% (about {h}h of use).", scope_words(scope), pct(*restores)),
        Verdict::Unlock { account, scope, expires_at, .. } => {
            let when = expires_at.map(|at| format!(" lapses in {}", hours(at - now))).unwrap_or_default();
            format!("{account} ({}){when}, below its claim threshold: more use on it unlocks it.", scope_words(scope))
        }
        Verdict::Later { account, at, .. } => format!("Next spend: {account}, in {}.", hours(at - now)),
        Verdict::Hold => "Hold every reset: none gives back enough of itself yet.".into(),
    }
}

/// What the plan advises for each of an account's saved resets.
pub fn advise(plan: &ResetPlan, account: &str, resets: &mut [SavedReset]) {
    for r in resets.iter_mut() {
        let is = |a: &str, id: &str| a == account && id == r.id;
        r.advice = if let Some(s) = plan.steps.iter().find(|s| is(&s.account, &s.reset_id)) {
            Some(ResetAdvice::Spend { at: s.at, restores: s.restores, hours: s.hours, natural_reset_at: s.natural_reset_at, restarts_week: s.restarts_week, narrower: s.narrower })
        } else if let Some(e) = plan.expiring.iter().find(|e| is(&e.account, &e.reset_id)) {
            Some(ResetAdvice::Expiring { at: e.at, restores: e.restores })
        } else if plan.unlock.iter().any(|u| is(&u.account, &u.reset_id) && u.expiring_soon) {
            Some(ResetAdvice::Unlock {})
        } else if r.left > 0 {
            Some(ResetAdvice::Hold {})
        } else {
            None
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: Millis = 1_800_000_000_000 / HOUR_MS * HOUR_MS;
    const DAY: Millis = 24 * HOUR_MS;

    fn week(name: &str, used: f64, resets_in: Millis) -> Window {
        Window { name: name.into(), kind: WindowKind::Week, used, resets_at: Some(NOW + resets_in), read_at: Some(NOW), error: None, allowance: None }
    }

    fn scoped(name: &str, models: &[&str], used: f64, resets_in: Millis, allowance: Option<f64>) -> Window {
        Window {
            name: name.into(),
            kind: WindowKind::Scoped { models: models.iter().map(|m| m.to_string()).collect() },
            used,
            resets_at: Some(NOW + resets_in),
            read_at: Some(NOW),
            error: None,
            allowance,
        }
    }

    fn reset(id: &str, clears: &[&str], scope: &str) -> SavedReset {
        SavedReset {
            id: id.into(),
            label: id.into(),
            clears: clears[0].into(),
            clears_windows: clears.iter().map(|c| c.to_string()).collect(),
            scope: scope.into(),
            left: 1,
            usable: true,
            expires_at: Some(NOW + 30 * DAY),
            ..SavedReset::default()
        }
    }

    fn account(name: &str, provider: &str, windows: Vec<Window>, resets: Vec<SavedReset>) -> PlanAccount {
        PlanAccount { name: name.into(), provider: provider.into(), worth: 1.0, live: true, models: vec!["m".into()], windows, caps: BTreeMap::new(), resets, reach: String::new(), sealed: false }
    }

    #[test]
    fn a_pool_with_room_holds_its_resets() {
        // A week a tenth used, three days in: the pace never runs it out.
        let a = account("a", "claude", vec![week("seven_day", 0.1, 4 * DAY)], vec![reset("r", &["seven_day"], "all")]);
        let p = plan(&[a], &Burns::default(), NOW);
        assert_eq!(p.verdict, Verdict::Covered { days: 7 });
        assert!(p.steps.is_empty());
        assert_eq!(p.banked, 1);
        assert!(p.line.starts_with("Hold all 1 resets"), "{}", p.line);
    }

    #[test]
    fn a_reset_that_keeps_the_clock_is_spent_as_the_pool_runs_dry() {
        // Used up two days into its week, five days before it resets: the
        // pool is dry now, and the reset gives back the whole week.
        let a = account("a", "claude", vec![week("seven_day", 1.0, 5 * DAY)], vec![reset("r", &["seven_day"], "all")]);
        let p = plan(&[a], &Burns::default(), NOW);
        let s = &p.steps[0];
        assert!(s.now && s.reset_id == "r" && !s.restarts_week, "{s:?}");
        assert!(s.restores > 0.95, "{s:?}");
        assert_eq!(s.natural_reset_at, Some(NOW + 5 * DAY));
        assert!(matches!(p.verdict, Verdict::Spend { .. }), "{:?}", p.verdict);
    }

    #[test]
    fn a_reset_that_restarts_the_week_waits_out_a_natural_reset_close_by() {
        // Codex: used up, its week ends in 3 hours by itself. Spending a
        // credit now would give up the refill due then: little value.
        let soon = account("a", "codex", vec![week("seven_day", 1.0, 3 * HOUR_MS)], vec![{ let mut r = reset("c", &["seven_day"], "all"); r.restarts_week = true; r }]);
        let p = plan(&[soon], &Burns::default(), NOW);
        assert!(p.steps.iter().all(|s| !s.now), "{:?}", p.steps);
        // The same account five days from its reset: spent now.
        let far = account("a", "codex", vec![week("seven_day", 1.0, 5 * DAY)], vec![{ let mut r = reset("c", &["seven_day"], "all"); r.restarts_week = true; r }]);
        let p = plan(&[far], &Burns::default(), NOW);
        let s = &p.steps[0];
        assert!(s.now && s.restarts_week, "{s:?}");
        assert_eq!(s.next_reset_at, Some(NOW + 7 * DAY));
    }

    #[test]
    fn with_all_model_resets_scarce_a_fable_shortfall_takes_the_fable_reset() {
        // Fable's own limit (half the week) is used up, the week half used.
        // Either reset clears Fable and gives back as much; the all-model
        // kind will all be needed before it lapses, so the Fable reset,
        // which wastes none of itself, goes first.
        let windows = vec![week("seven_day", 0.5, 5 * DAY), scoped("fable-week", &["fable"], 1.0, 5 * DAY, Some(0.5))];
        let fable = |id: &str| {
            let mut r = reset(id, &["fable-week"], "fable");
            r.models = vec!["fable".into()];
            r.expires_at = Some(NOW + 40 * DAY);
            r
        };
        let mut a = account("a", "claude", windows, vec![reset("all-a", &["seven_day", "fable-week"], "all"), fable("fab-a")]);
        a.models = vec!["fable".into()];
        let mut b = a.clone();
        b.name = "b".into();
        b.resets = vec![reset("all-b", &["seven_day", "fable-week"], "all"), fable("fab-b")];
        let p = plan(&[a.clone(), b.clone()], &Burns::default(), NOW);
        assert!(p.outlook.iter().any(|o| o.scope == "all" && o.scarce), "{:?}", p.outlook);
        let first = p.steps.first().expect("a step");
        assert!(first.now && first.scope == "fable", "{:?}", p.steps);
        // Not scarce (they lapse within days): the first to lapse wins.
        for x in [&mut a, &mut b] {
            x.resets[0].expires_at = Some(NOW + 2 * DAY);
            x.resets[1].expires_at = Some(NOW + 3 * DAY);
        }
        let p = plan(&[a, b], &Burns::default(), NOW);
        assert!(!p.outlook.iter().any(|o| o.scope == "all" && o.scarce), "{:?}", p.outlook);
        assert_eq!(p.steps.first().map(|s| s.scope.as_str()), Some("all"), "{:?}", p.steps);
    }

    #[test]
    fn the_scope_tie_break_prefers_the_armed_then_the_first_to_lapse() {
        let r1 = { let mut r = reset("late", &["seven_day"], "all"); r.expires_at = Some(NOW + 20 * DAY); r };
        let r2 = { let mut r = reset("early", &["seven_day"], "all"); r.expires_at = Some(NOW + 10 * DAY); r };
        let a = account("a", "claude", vec![week("seven_day", 1.0, 5 * DAY)], vec![r1.clone(), r2.clone()]);
        let p = plan(&[a], &Burns::default(), NOW);
        assert_eq!(p.steps[0].reset_id, "early");
        let armed = { let mut r = r1; r.when_best = true; r };
        let a = account("a", "claude", vec![week("seven_day", 1.0, 5 * DAY)], vec![armed, r2]);
        let p = plan(&[a], &Burns::default(), NOW);
        assert_eq!(p.steps[0].reset_id, "late");
        assert!(p.steps[0].armed);
    }

    fn ag(name: &str, five: f64, five_in: Millis, wk: f64, resets: Vec<SavedReset>) -> PlanAccount {
        account(
            name,
            "google-antigravity",
            vec![scoped("gemini-5h", &["m"], five, five_in, None), scoped("gemini-week", &["m"], wk, 5 * DAY, None)],
            resets,
        )
    }

    #[test]
    fn a_weekly_reset_is_not_spent_for_a_five_hour_limit_alone() {
        let r = || reset("w", &["gemini-week", "gemini-5h"], "gemini");
        // 5 hours used up, a week a third used, the 5 hours end within 2:
        // held, though the pool is short now.
        let p = plan(&[ag("a", 1.0, HOUR_MS, 0.3, vec![r()])], &Burns::default(), NOW);
        assert!(p.steps.iter().all(|s| !(s.now && s.reset_id == "w")), "{:?}", p.steps);
        // A sibling with room: held.
        let p = plan(&[ag("a", 1.0, 4 * HOUR_MS, 0.3, vec![r()]), ag("b", 0.0, 4 * HOUR_MS, 0.0, vec![])], &Burns::default(), NOW);
        assert!(p.steps.iter().all(|s| !(s.now && s.reset_id == "w")), "{:?}", p.steps);
        // The whole lane dry, the week mostly used: spent.
        let p = plan(&[ag("a", 1.0, 4 * HOUR_MS, 0.8, vec![r()])], &Burns::default(), NOW);
        assert!(p.steps.iter().any(|s| s.now && s.reset_id == "w"), "{:?}", p.steps);
    }

    #[test]
    fn a_full_week_reset_also_opens_the_five_hours_it_held_shut() {
        let mut x = Acct {
            live: true,
            windows: vec![
                Win { name: "gemini-5h".into(), span: 5 * HOUR_MS, cap: 0.12, used: 0.12, resets_at: None, models: Some(vec!["m".into()]) },
                Win { name: "gemini-week".into(), span: WEEK_MS, cap: 1.0, used: 1.0, resets_at: Some(NOW + DAY), models: Some(vec!["m".into()]) },
            ],
            lanes: BTreeMap::new(),
        };
        apply(&mut x, &reset("w", &["gemini-week"], "gemini"), NOW);
        assert_eq!((x.windows[0].used, x.windows[1].used), (0.0, 0.0));
        assert_eq!(x.windows[1].resets_at, Some(NOW + DAY), "the clock is kept");
    }

    #[test]
    fn expiring_and_below_threshold_resets_are_said() {
        // Below threshold, lapsing in 16 hours: listed to unlock.
        let mut low = reset("u", &["gemini-week"], "gemini");
        low.usable = false;
        low.ineligible_reason = Some(ResetIneligibleReason::UsageBelowThreshold);
        low.expires_at = Some(NOW + 16 * HOUR_MS);
        let p = plan(&[ag("a", 0.1, 4 * HOUR_MS, 0.05, vec![low.clone()])], &Burns::default(), NOW);
        let u = &p.unlock[0];
        assert!(u.expiring_soon && u.models == ["m"], "{u:?}");
        assert!(matches!(p.verdict, Verdict::Unlock { .. }), "{:?}", p.verdict);
        assert!(p.line.contains("below its claim threshold") && p.line.contains("(Gemini)") && p.line.contains("more use on it unlocks it"), "{}", p.line);
        assert_eq!((scope_words("all").as_str(), scope_words("3p").as_str(), scope_words("fable").as_str()), ("all models", "Claude & GPT", "Fable only"));
        // Usable, lapsing in two days, not needed by the plan: its best hour is said.
        let mut soon = reset("e", &["seven_day"], "all");
        soon.expires_at = Some(NOW + 2 * DAY);
        let a = account("a", "claude", vec![week("seven_day", 0.4, 5 * DAY)], vec![soon]);
        let p = plan(&[a], &Burns::default(), NOW);
        let e = p.expiring.iter().find(|e| e.reset_id == "e").expect("expiring");
        assert!(e.at < NOW + 2 * DAY && e.restores > 0.0, "{e:?}");
        let mut rs = vec![reset("e", &["seven_day"], "all")];
        advise(&p, "a", &mut rs);
        assert!(matches!(rs[0].advice, Some(ResetAdvice::Expiring { .. })), "{:?}", rs[0].advice);
    }

    #[test]
    fn the_efficiency_bar_rises_with_the_cycles_left() {
        assert_eq!(efficiency_bar(0), 0.0);
        assert_eq!(efficiency_bar(1), 0.2);
        assert_eq!(efficiency_bar(2), 0.35);
        assert_eq!(efficiency_bar(5), 0.5);
        assert_eq!(cycles_left(Some(NOW + 15 * DAY), NOW), 2);
        assert_eq!(cycles_left(None, NOW), 99);
    }

    #[test]
    fn recent_readings_set_the_pace_within_a_cycle() {
        let burns = Burns::default();
        burns.saw("a", &[week("seven_day", 0.10, 5 * DAY)], NOW);
        assert_eq!(burns.pace("a", "seven_day"), None);
        burns.saw("a", &[week("seven_day", 0.20, 5 * DAY)], NOW + HOUR_MS);
        assert!((burns.pace("a", "seven_day").unwrap() - 0.1).abs() < 1e-9);
        // A new cycle starts over, keeping the last pace.
        burns.saw("a", &[week("seven_day", 0.0, 12 * DAY)], NOW + 2 * HOUR_MS);
        assert!((burns.pace("a", "seven_day").unwrap() - 0.1).abs() < 1e-9);
    }

    #[test]
    fn a_sibling_that_serves_other_work_lends_no_room() {
        let r = || reset("w", &["gemini-week", "gemini-5h"], "gemini");
        // 5 hours used up, the week mostly used, a sibling with room: held
        // while both serve the same work.
        let a = ag("a", 1.0, 4 * HOUR_MS, 0.8, vec![r()]);
        let b = ag("b", 0.0, 4 * HOUR_MS, 0.0, vec![]);
        let p = plan(&[a.clone(), b.clone()], &Burns::default(), NOW);
        assert!(p.steps.iter().all(|s| !(s.now && s.reset_id == "w")), "{:?}", p.steps);
        // The sibling kept to another compartment: its room is not this
        // account's work's, and the reset is spent.
        let kept = { let mut b = b; b.reach = r#"{"projects":{"kind":"compartments","compartments":["x"]}}"#.into(); b };
        let p = plan(&[a, kept], &Burns::default(), NOW);
        assert!(p.steps.iter().any(|s| s.now && s.reset_id == "w"), "{:?}", p.steps);
    }

    #[test]
    fn an_everywhere_sibling_lends_room_to_an_unsealed_restricted_account() {
        let r = || reset("w", &["gemini-week", "gemini-5h"], "gemini");
        // Kept to a compartment that is not sealed: 5 hours used up, the
        // week mostly used. A sibling that serves everywhere serves that
        // work too, and has room: the reset is held.
        let mut a = ag("a", 1.0, 4 * HOUR_MS, 0.8, vec![r()]);
        a.reach = r#"{"projects":{"kind":"compartments","compartments":["x"]}}"#.into();
        let b = ag("b", 0.0, 4 * HOUR_MS, 0.0, vec![]);
        let p = plan(&[a.clone(), b.clone()], &Burns::default(), NOW);
        assert!(p.steps.iter().all(|s| !(s.now && s.reset_id == "w")), "{:?}", p.steps);
        assert!(!matches!(p.verdict, Verdict::Spend { .. }), "{:?}", p.verdict);
        // The lender's resets are planned once, in its own pool.
        let b2 = { let mut b = b; b.resets = vec![reset("v", &["gemini-week", "gemini-5h"], "gemini")]; b };
        let p = plan(&[a, b2], &Burns::default(), NOW);
        assert_eq!(p.banked, 2);
        assert!(p.steps.iter().filter(|s| s.reset_id == "v").count() <= 1, "{:?}", p.steps);
        assert!(p.expiring.iter().filter(|e| e.reset_id == "v").count() <= 1, "{:?}", p.expiring);
    }

    #[test]
    fn an_everywhere_sibling_lends_no_room_to_a_sealed_compartment_account() {
        let r = || reset("w", &["gemini-week", "gemini-5h"], "gemini");
        // The same, kept to a sealed compartment: what serves everywhere
        // never reaches into it, so the account's own reset is spent.
        let mut a = ag("a", 1.0, 4 * HOUR_MS, 0.8, vec![r()]);
        a.reach = r#"{"projects":{"kind":"compartments","compartments":["x"]}}"#.into();
        a.sealed = true;
        let b = ag("b", 0.0, 4 * HOUR_MS, 0.0, vec![]);
        let p = plan(&[a, b], &Burns::default(), NOW);
        assert!(p.steps.iter().any(|s| s.now && s.reset_id == "w"), "{:?}", p.steps);
    }

    #[test]
    fn a_reach_is_one_key_whatever_order_its_lists_were_set_in() {
        use pill_proto::{CompartmentId, ProjectReach, Reach};
        let x: CompartmentId = "cmp_01ARZ3NDEKTSV4RRFFQ69G5F01".parse().unwrap();
        let y: CompartmentId = "cmp_01ARZ3NDEKTSV4RRFFQ69G5F02".parse().unwrap();
        let of = |c: Vec<CompartmentId>| Reach { projects: ProjectReach::Compartments { compartments: c }, ..Reach::everywhere() };
        assert_eq!(reach_key(&of(vec![y.clone(), x.clone()])), reach_key(&of(vec![x.clone(), y.clone()])));
        assert_eq!(reach_key(&Reach::everywhere()), "");
        let sealed = Sealed { compartments: [y.clone()].into_iter().collect(), projects: HashSet::new() };
        assert!(sealed.reached_by(&of(vec![x.clone(), y])));
        assert!(!sealed.reached_by(&of(vec![x])));
        assert!(!sealed.reached_by(&Reach::everywhere()));
    }

    #[test]
    fn a_reset_the_provider_says_cannot_be_spent_yet_is_never_planned_for_now() {
        // Cooling down with no end said, or below its threshold with the run
        // saying the threshold is crossed: never `now`.
        let mut cool = reset("c", &["seven_day"], "all");
        cool.usable = false;
        cool.ineligible_reason = Some(ResetIneligibleReason::Cooldown);
        let a = account("a", "claude", vec![week("seven_day", 1.0, 5 * DAY)], vec![cool]);
        let p = plan(&[a], &Burns::default(), NOW);
        assert!(p.steps.iter().all(|s| !s.now), "{:?}", p.steps);
        assert!(!matches!(p.verdict, Verdict::Spend { .. }), "{:?}", p.verdict);
        let mut low = reset("u", &["seven_day"], "all");
        low.usable = false;
        low.ineligible_reason = Some(ResetIneligibleReason::UsageBelowThreshold);
        low.min_usage_to_claim = Some(0.2);
        let a = account("a", "codex", vec![week("seven_day", 1.0, 5 * DAY)], vec![low]);
        let p = plan(&[a], &Burns::default(), NOW);
        assert!(p.steps.iter().all(|s| !s.now), "{:?}", p.steps);
    }
}
