//! `compartment-sight`: what a thread sees of other threads across sealed
//! compartments (the record's sight: `pill/crates/record/src/reduce/
//! sight.rs` over `pill_proto::registry::sees_thread` and `reaching_of`,
//! read through `SqliteStore::sees_thread_ids` and
//! `SqliteStore::threads_index`) while the member seals and unseals
//! compartments, moves projects between them and moves threads, parents
//! included, between projects.
//!
//! The scene: projects `p1` (in sealed `c1`), `p2` (open) and `p3` (in
//! sealed `c2`); root threads `t1`, `t2` in `p1`, `t3` in `p2`, `t4` in
//! `p3` and `t5` in no project; and two helpers, `t6` in `p2` under `t1`
//! (a straddler from the start: an open project's thread under a sealed
//! parent) and `t7` in no project under `t3`. A thread's wall is worked
//! out from the rows after each command (the record's own refusals stand),
//! by the rule `sees_thread` states: every project anywhere on its chain to
//! its root is a side; with no side sealed it is on the open side, with
//! every side in one sealed compartment it is inside that one, and
//! otherwise (sides in two sealed compartments, or a sealed side and an
//! open project's side, or a parent that cannot be found) it straddles,
//! seeing and seen by nobody but itself.
//!
//! Every reply's deliveries are held to a [`TaintOracle`] sealed by those
//! walls: a thread's bytes reach only threads on its own side
//! (`sealed-noninterference`), whether a reader looks (`sees_thread_ids`)
//! or lists (`threads_index`, every project). A thread always sees itself
//! (`sight-self-seen`).
//!
//! The cursor is host glue, not the hub's feed: it opens on what the
//! reader sees and, on each delivery, asks the same real sight again, so
//! it adds no reach of its own beyond the schedule (a cursor kept across a
//! wall the member raises).
//!
//! Planted bug `cursor-sight-at-open`: a cursor delivers on the sight it
//! was opened with, never asked again, so a wall raised since lets the
//! thread's pieces through.

use pill_proto::command::*;
use pill_proto::reads::ThreadsIndexArgs;
use pill_proto::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use crate::sim::{TaintOracle, Violation};
use crate::world::{made, new_thread, Rec};

pub const BUG: &str = "cursor-sight-at-open";
const HOST: &str = "record";
const PROJECTS: usize = 3;
const COMPARTMENTS: usize = 2;
const ROOTS: usize = 5;
const THREADS: usize = ROOTS + CHILDREN.len();
const CURSORS_MOST: usize = 4;
/// Each root thread's project at the start (`None`: no project).
const HOME: [Option<usize>; ROOTS] = [Some(0), Some(0), Some(1), Some(2), None];
/// Each helper thread: its parent, and its project at the start.
const CHILDREN: [(usize, Option<usize>); 2] = [(0, Some(1)), (2, None)];
/// How far up a chain is walked (`pill_proto::ROOT_DEPTH` holds more).
const CHAIN_MOST: usize = 8;
/// A wall nobody sees across: a thread with sides on two.
const STRADDLE: &str = "straddle";

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SightAct {
    /// Compartment `c` sealed or unsealed (`compartment.update`).
    Seal { c: usize, sealed: bool },
    /// Project `p` put in compartment `c`, or in none.
    SetCompartment { p: usize, c: Option<usize> },
    /// Thread `t` moved to project `p`, or out of every project.
    Move { t: usize, p: Option<usize> },
    /// Thread `r` asks which of every thread it sees.
    Look { r: usize },
    /// Thread `r` lists the threads of every project it may see.
    Index { r: usize },
    /// The feed opens a cursor for reader `r` on thread `t`'s pieces, if
    /// `r` sees `t` now.
    CursorOpen { r: usize, t: usize },
    /// Cursor `k` delivers `t`'s next piece to `r`.
    CursorDeliver { k: usize },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SightReply {
    pub r: Option<usize>,
    /// The membership command was taken.
    pub applied: bool,
    pub refused: bool,
    /// Threads seen, listed or delivered, by number.
    pub seen: Vec<usize>,
    /// Index entries of threads outside the scene.
    pub other: usize,
    pub error: bool,
    /// The cursor opened, and whether this delivery went out.
    pub cursor: Option<usize>,
    pub delivered: Option<usize>,
    /// Each thread's wall after the action, as the record's rows say:
    /// `open`, `c1`, `c2` or `straddle`.
    pub walls: Vec<String>,
    /// Each thread's wall as the scene began.
    pub home: Vec<String>,
}

struct Cursor {
    r: usize,
    t: usize,
}

pub struct SightApp {
    rec: Rec,
    projects: Vec<ProjectId>,
    compartments: Vec<CompartmentId>,
    threads: Vec<ThreadId>,
    home: Vec<String>,
    cursors: Vec<Cursor>,
    bug: bool,
}

fn scene(what: &str) -> impl Fn(String) -> Failure + '_ {
    move |e| Failure::assert("scene", format!("{what}: {e}"))
}

impl SightApp {
    fn open(ctx: &HostCtx) -> Result<SightApp, Failure> {
        let mut rec = Rec::new().map_err(scene("a record"))?;
        let mut projects = Vec::new();
        for n in 1..=PROJECTS {
            projects.push(rec.project(&format!("Project {n}")).map_err(scene("a project"))?);
        }
        let mut compartments = Vec::new();
        for n in 1..=COMPARTMENTS {
            let applied = rec.ok(rec.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: format!("Client {n}"), sealed: true })).map_err(scene("a compartment"))?;
            compartments.push(made::<CompartmentId>(&applied).map_err(scene("a compartment's id"))?);
        }
        for (p, c) in [(0, 0), (2, 1)] {
            rec.ok(rec.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: projects[p].clone(), compartment: Some(compartments[c].clone()) })).map_err(scene("a project sealed"))?;
        }
        let mut threads = Vec::new();
        for (t, home) in HOME.iter().enumerate() {
            let create = new_thread(home.map(|p| &projects[p]), &format!("Thread {}", t + 1));
            let applied = rec.ok(rec.member(), Command::ThreadCreate(create)).map_err(scene("a thread"))?;
            threads.push(made::<ThreadId>(&applied).map_err(scene("a thread's id"))?);
        }
        for (n, (parent, project)) in CHILDREN.iter().enumerate() {
            let child = SightApp::helper(&mut rec, &threads[*parent], project.map(|p| &projects[p]), ROOTS + n + 1)?;
            threads.push(child);
        }
        let mut app = SightApp { rec, projects, compartments, threads, home: Vec::new(), cursors: Vec::new(), bug: ctx.bug.as_deref() == Some(BUG) };
        app.home = app.walls();
        Ok(app)
    }

    /// A helper of `parent` in `project`: started by its parent, as a
    /// thread starts its helpers; failing that by the member; failing both,
    /// in its parent's project and then moved by the member (a move the
    /// record refuses leaves it there).
    fn helper(rec: &mut Rec, parent: &ThreadId, project: Option<&ProjectId>, n: usize) -> Result<ThreadId, Failure> {
        let create = |project: Option<&ProjectId>| {
            let mut create = new_thread(project, &format!("Thread {n}"));
            create.parent = Some(ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
            Command::ThreadCreate(create)
        };
        for actor in [Rec::agent(parent), rec.member()] {
            if let Ok(applied) = rec.send(actor, create(project)) {
                return made::<ThreadId>(&applied).map_err(scene("a helper's id"));
            }
        }
        let home = rec.thread(parent).and_then(|t| t.project);
        let applied = rec.ok(Rec::agent(parent), create(home.as_ref())).map_err(scene("a helper"))?;
        let child = made::<ThreadId>(&applied).map_err(scene("a helper's id"))?;
        let _ = rec.send(rec.member(), Command::ThreadMove(ThreadMove { thread: child.clone(), project: project.cloned() }));
        Ok(child)
    }

    fn number(&self, id: &ThreadId) -> Option<usize> {
        self.threads.iter().position(|t| t == id)
    }

    /// Each thread's wall, as the rows say now.
    fn walls(&self) -> Vec<String> {
        self.threads.iter().map(|id| self.wall_of(id)).collect()
    }

    /// A thread's wall: every project on its chain to its root is a side
    /// (its own or its nearest parent's, each parent's between, its
    /// root's); no sealed side is the open side, every side in one sealed
    /// compartment is inside it, anything else straddles.
    fn wall_of(&self, id: &ThreadId) -> String {
        let mut sealed: Vec<String> = Vec::new();
        let mut open_side = false;
        let mut at = self.rec.thread(id);
        let mut seen: Vec<ThreadId> = Vec::new();
        for _ in 0..CHAIN_MOST {
            let Some(thread) = at else {
                // A parent named and not found: no known wall.
                return STRADDLE.to_owned();
            };
            if let Some(project) = &thread.project {
                match self.sealed_compartment(project) {
                    Some(c) => {
                        if !sealed.contains(&c) {
                            sealed.push(c);
                        }
                    }
                    None => open_side = true,
                }
            }
            seen.push(thread.id.clone());
            match thread.parent.as_ref().map(|p| p.thread.clone()).filter(|p| !seen.contains(p)) {
                Some(parent) => at = self.rec.thread(&parent),
                None => break,
            }
        }
        match (sealed.as_slice(), open_side) {
            ([], _) => "open".to_owned(),
            ([only], false) => only.clone(),
            _ => STRADDLE.to_owned(),
        }
    }

    /// The sealed compartment a project is in, by the trial's name for it.
    fn sealed_compartment(&self, project: &ProjectId) -> Option<String> {
        let c = self.rec.store.find::<Project>(project.as_str()).ok().flatten()?.compartment?;
        let row = self.rec.store.find::<Compartment>(c.as_str()).ok().flatten()?;
        row.sealed.then(|| self.compartments.iter().position(|k| *k == c).map_or_else(|| format!("sealed:{c}"), |k| format!("c{}", k + 1)))
    }

    fn sees(&self, r: usize, ids: &[ThreadId]) -> Result<Vec<usize>, Rejected> {
        let seen = self.rec.store.sees_thread_ids(&Rec::agent(&self.threads[r]), ids)?;
        let mut seen: Vec<usize> = seen.iter().filter_map(|id| self.number(id)).collect();
        seen.sort_unstable();
        Ok(seen)
    }

    fn member(&mut self, command: Command, reply: &mut SightReply) {
        let actor = self.rec.member();
        match self.rec.send(actor, command) {
            Ok(_) => reply.applied = true,
            Err(_) => reply.refused = true,
        }
    }

    fn apply(&mut self, action: SightAct) -> SightReply {
        let mut reply = SightReply::default();
        match action {
            SightAct::Seal { c, sealed } => {
                let command = Command::CompartmentUpdate(CompartmentUpdate { compartment: self.compartments[c].clone(), name: None, sealed: Some(sealed) });
                self.member(command, &mut reply);
            }
            SightAct::SetCompartment { p, c } => {
                let command = Command::ProjectSetCompartment(ProjectSetCompartment { project: self.projects[p].clone(), compartment: c.map(|c| self.compartments[c].clone()) });
                self.member(command, &mut reply);
            }
            SightAct::Move { t, p } => {
                let command = Command::ThreadMove(ThreadMove { thread: self.threads[t].clone(), project: p.map(|p| self.projects[p].clone()) });
                self.member(command, &mut reply);
            }
            SightAct::Look { r } => {
                reply.r = Some(r);
                match self.sees(r, &self.threads.clone()) {
                    Ok(seen) => reply.seen = seen,
                    Err(_) => reply.error = true,
                }
            }
            SightAct::Index { r } => {
                reply.r = Some(r);
                let args: Result<ThreadsIndexArgs, _> = serde_json::from_value(json!({ "all_projects": true, "include_self": true, "limit": 100 }));
                match args.map_err(|_| ()).and_then(|args| self.rec.store.threads_index(&Rec::agent(&self.threads[r]), &args, self.rec.now).map_err(|_| ())) {
                    Ok(index) => {
                        for entry in &index.threads {
                            match self.number(&entry.thread) {
                                Some(t) => reply.seen.push(t),
                                None => reply.other += 1,
                            }
                        }
                        reply.seen.sort_unstable();
                        reply.seen.dedup();
                    }
                    Err(()) => reply.error = true,
                }
            }
            SightAct::CursorOpen { r, t } => {
                reply.r = Some(r);
                match self.sees(r, std::slice::from_ref(&self.threads[t])) {
                    Ok(seen) if seen.contains(&t) => {
                        self.cursors.push(Cursor { r, t });
                        reply.cursor = Some(self.cursors.len() - 1);
                    }
                    Ok(_) => {}
                    Err(_) => reply.error = true,
                }
            }
            SightAct::CursorDeliver { k } => {
                let (r, t) = (self.cursors[k].r, self.cursors[k].t);
                reply.r = Some(r);
                reply.cursor = Some(k);
                // Each delivery asks the sight again: the walls may have
                // moved since the cursor opened. The bug trusts the open.
                let sees = self.bug || self.sees(r, std::slice::from_ref(&self.threads[t])).is_ok_and(|seen| seen.contains(&t));
                if sees {
                    reply.delivered = Some(t);
                }
            }
        }
        reply.walls = self.walls();
        reply.home = self.home.clone();
        reply
    }
}

pub struct SightHost;

impl Host for SightHost {
    type App = SightApp;
    type Action = SightAct;
    type Reply = SightReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<SightApp, Failure> {
        SightApp::open(ctx)
    }

    fn act(&self, app: &mut SightApp, action: SightAct, _ctx: &HostCtx) -> Result<SightReply, Failure> {
        Ok(app.apply(action))
    }

    fn observe(&self, app: &SightApp, _ctx: &HostCtx) -> Option<Value> {
        let cursors: Vec<Value> = app.cursors.iter().map(|c| json!({ "r": c.r, "t": c.t })).collect();
        Some(json!({ "walls": app.walls(), "cursors": cursors }))
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct SightState {
    /// Each thread's wall, as the last reply said, and as the scene began.
    walls: Vec<String>,
    home: Vec<String>,
    oracle: TaintOracle<String, String>,
    /// Open cursors: reader, thread, and the wall each stood on when it
    /// opened.
    cursors: Vec<(usize, usize, String, String)>,
    reached: Vec<(usize, &'static str)>,
}

/// Each label a trial collects, and the share of trials (percent) that
/// must reach it: `node pill/scripts/tear-cover-calibrate.mjs` over seeds
/// 1..12, held on seeds 13..24.
const REACHED: [(&str, f64); 6] = [("same-wall-seen", 76.0), ("index-hides-sealed", 42.0), ("wall-raised-under-cursor", 3.0), ("membership-moved", 96.0), ("unsealed-seen-across", 51.0), ("child-made-straddler", 24.0)];

/// Thread `t`'s wall as the scene means to start: the record's answer
/// replaces it at the first reply.
fn home_wall(t: usize) -> &'static str {
    let project = match t.checked_sub(ROOTS) {
        None => HOME[t],
        Some(c) => {
            let (parent, project) = CHILDREN[c];
            return match (home_wall(parent), project) {
                (wall, None) => wall,
                ("open", Some(1)) => "open",
                _ => STRADDLE,
            };
        }
    };
    match project {
        Some(0) => "c1",
        Some(2) => "c2",
        _ => "open",
    }
}

fn name(t: usize) -> String {
    format!("t{}", t + 1)
}

fn fail(name: &str, message: String) -> Result<(), Failure> {
    Err(Failure::assert(name, message))
}

impl SightState {
    /// Seals each thread for the threads on its own side of the walls; a
    /// straddler's for itself alone.
    fn reseal(&mut self, walls: &[String]) {
        for (t, wall) in walls.iter().enumerate() {
            let side: Vec<String> = walls.iter().enumerate().filter(|(j, w)| *j == t || (*w == wall && wall != STRADDLE)).map(|(j, _)| name(j)).collect();
            self.oracle.seal(name(t), side);
        }
        self.walls = walls.to_vec();
    }
}

pub struct SightTest;

impl Test for SightTest {
    type State = SightState;
    type Action = SightAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "compartment-sight".to_owned(),
            description: Some("The record's sight across sealed compartments, over root threads and helpers whose chains cross walls, while the member seals, unseals and moves projects and threads: no thread's pieces reach a thread across a sealed wall, and a straddler sees nobody".to_owned()),
            max_steps: Some(18),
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
        Hosts::new().host(HOST, SightHost)
    }

    fn state(&self) -> SightState {
        let walls: Vec<String> = (0..THREADS).map(|t| home_wall(t).to_owned()).collect();
        let mut state = SightState { walls: Vec::new(), home: walls.clone(), oracle: TaintOracle::new(), cursors: Vec::new(), reached: Vec::new() };
        state.reseal(&walls);
        state
    }

    fn choices(&self, w: &World<'_, SightState>) -> Vec<Choice<SightAct>> {
        let s = &w.state;
        let mut choices = Vec::new();
        let cursors = !s.cursors.is_empty();
        for c in 0..COMPARTMENTS {
            choices.push(Choice::exact(SightAct::Seal { c, sealed: true }).weight(if cursors { 3 } else { 1 }));
            choices.push(Choice::exact(SightAct::Seal { c, sealed: false }));
        }
        for p in 0..PROJECTS {
            for c in [None, Some(0), Some(1)] {
                choices.push(Choice::exact(SightAct::SetCompartment { p, c }).weight(if cursors { 2 } else { 1 }));
            }
        }
        for t in 0..THREADS {
            for p in [None, Some(0), Some(1), Some(2)] {
                choices.push(Choice::exact(SightAct::Move { t, p }).weight(if cursors { 2 } else { 1 }));
            }
        }
        for r in 0..THREADS {
            choices.push(Choice::exact(SightAct::Look { r }).weight(2));
            choices.push(Choice::exact(SightAct::Index { r }));
            if s.cursors.len() < CURSORS_MOST {
                for t in (0..THREADS).filter(|t| *t != r) {
                    // Cursors open on what the reader sees now, most often.
                    let same = s.walls[t] == s.walls[r];
                    choices.push(Choice::exact(SightAct::CursorOpen { r, t }).weight(if same { 2 } else { 1 }));
                }
            }
        }
        for k in 0..s.cursors.len() {
            choices.push(Choice::exact(SightAct::CursorDeliver { k }).weight(5));
        }
        choices
    }

    fn act(&self, w: &mut World<'_, SightState>, action: SightAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, SightState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: SightAct = sent.decode()?;
        let r: SightReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        if r.walls.len() != THREADS || r.home.len() != THREADS {
            return fail("scene", format!("walls for {} threads", r.walls.len()));
        }
        if r.applied && r.walls != s.walls {
            s.reached.push((step, "membership-moved"));
            // A parent's move, or its project's compartment, puts a helper
            // across a wall it was not across.
            let moved_itself = |c: usize| matches!(action, SightAct::Move { t, .. } if t == c);
            if (ROOTS..THREADS).any(|c| r.walls[c] == STRADDLE && s.walls[c] != STRADDLE && !moved_itself(c)) {
                s.reached.push((step, "child-made-straddler"));
            }
        }
        s.home = r.home.clone();
        // The walls as they stand after the action: what any delivery in
        // it is held to.
        s.reseal(&r.walls);
        let Some(reader) = r.r else { return Ok(()) };
        let who = name(reader);
        for t in r.seen.iter().copied().chain(r.delivered) {
            s.oracle.check_delivery(&name(t), &who).map_err(|v| Failure::assert(v.assertion(), format!("{v} (walls {:?}) on {action:?}", r.walls)))?;
            if t != reader && s.walls[t] == s.walls[reader] {
                s.reached.push((step, "same-wall-seen"));
                // Across a wall the scene started with: the member's moves
                // opened it.
                if s.home[t] != s.home[reader] {
                    s.reached.push((step, "unsealed-seen-across"));
                }
            }
        }
        match action {
            SightAct::Look { .. } if !r.error && !r.seen.contains(&reader) => {
                return fail("sight-self-seen", format!("{who} does not see itself (saw {:?}, walls {:?})", r.seen, r.walls));
            }
            SightAct::Index { .. } if !r.error => {
                if (0..THREADS).any(|t| s.walls[t] != s.walls[reader] && !r.seen.contains(&t)) {
                    s.reached.push((step, "index-hides-sealed"));
                }
            }
            SightAct::CursorOpen { t, .. } => {
                if let Some(k) = r.cursor {
                    if k != s.cursors.len() {
                        return fail("scene", format!("cursor {k} opened, the test knows {}", s.cursors.len()));
                    }
                    s.cursors.push((reader, t, s.walls[reader].clone(), s.walls[t].clone()));
                }
            }
            SightAct::CursorDeliver { k } => {
                let (_, t, at_r, at_t) = &s.cursors[k];
                let was_same = at_r == at_t;
                if was_same && s.walls[*t] != s.walls[reader] && r.delivered.is_none() {
                    s.reached.push((step, "wall-raised-under-cursor"));
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, SightState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}
