//! `sync-catchup`: the server side of a client's copy, as the hub's feed
//! reads it for `pill-sync` (`hub/src/clients.rs` `RecordRows`): a whole
//! read of every collection (`SqliteStore::rows_in`) with the revision it
//! is of, then the changes after a revision (`RecordStore::changes_since`),
//! sent as feed frames through `pill_sync::codec` and folded into the
//! client's copy.
//!
//! The member files and closes items (an item closed leaves the open
//! collection: a `Gone` with no removal), starts, archives and removes
//! threads (a removal mark), while the record lets go of old history
//! (`prune_commands_before`, `prune_events_before`,
//! `compact_history_before`: never a row or a removal mark), and two
//! clients take a whole copy (a command may land between the read and the
//! cursor the client is subscribed at) or catch up from where they are,
//! however long ago.
//!
//! Held to:
//!
//! - a catch-up names only changes after the client's revision and up to
//!   the record's, in order within each collection, and every frame reads
//!   back as it was sent (`sync-catchup-ordered`);
//! - a client caught up holds exactly what a whole read gives at that
//!   revision, of projects, outcomes, items and threads: nothing missed,
//!   nothing left that left, nothing removed brought back, however long it
//!   was away and whatever history was let go of meanwhile
//!   (`sync-catchup-converges`).
//!
//! Planted bug `snapshot-cursor-late`: a whole copy is subscribed at the
//! revision the record is at once it is sent, not the one it was read at,
//! so a change that landed in between is never sent.

use std::collections::BTreeMap;

use pill_proto::*;
use pill_record::RecordStore;
use pill_sync::codec::{decode, encode, Packing};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use crate::world::{made, new_thread, Rec, MINUTE};

pub const BUG: &str = "snapshot-cursor-late";
const HOST: &str = "hub";
const CLIENTS: usize = 2;
const ITEMS_MOST: usize = 6;
const THREADS_MOST: usize = 4;
/// The kinds a copy is compared on: what the scene's commands make.
const COMPARED: [RowKind; 4] = [RowKind::Project, RowKind::Outcome, RowKind::Item, RowKind::Thread];
/// Frames are deflated from this size: most catch-ups go deflated.
const PACKING: Packing = Packing { deflate_over: 256, level: 1 };
const FRAME_MOST: usize = 16 << 20;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum CatchAct {
    File,
    Close { i: usize },
    Thread,
    Archive { t: usize },
    Remove { t: usize },
    /// The record lets go of history older than now.
    Forget,
    /// Client `c` takes a whole copy; with `race`, an item is filed between
    /// the read and the subscription.
    Snapshot { c: usize, race: bool },
    CatchUp { c: usize },
    /// Time passes (history ages).
    Pass,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct CatchReply {
    pub ok: bool,
    /// Changes a catch-up sent, and how many said a row left.
    pub changes: usize,
    pub gone: usize,
    /// Changes at or before the client's revision, or past the record's.
    pub out_of_range: usize,
    pub unordered: bool,
    pub frame_mismatch: bool,
    pub deflated: bool,
    /// After a catch-up: rows the copy lacks, holds that left, or holds
    /// otherwise, by kind (no ids: they are random).
    pub missing: Vec<String>,
    pub extra: Vec<String>,
    pub differs: Vec<String>,
    /// History let go of.
    pub forgot: usize,
    /// With `race`: the item filed between the read and the subscription.
    pub raced: bool,
}

/// Rows by their key (`kind id`), each with its kind and its JSON.
type Held = BTreeMap<String, (RowKind, Value)>;

#[derive(Default)]
struct Client {
    rev: Option<Revision>,
    copy: Held,
}

pub struct CatchApp {
    rec: Rec,
    outcome: OutcomeId,
    project: ProjectId,
    items: Vec<ItemId>,
    threads: Vec<ThreadId>,
    clients: Vec<Client>,
    bug: bool,
}

fn compared(kind: RowKind) -> bool {
    COMPARED.contains(&kind)
}

fn kind_name(kind: RowKind) -> String {
    kind.as_str().to_owned()
}

impl CatchApp {
    fn open(ctx: &HostCtx) -> Result<CatchApp, Failure> {
        let scene = |e: String| Failure::assert("scene", e);
        let mut rec = Rec::new().map_err(scene)?;
        let project = rec.project("Sync").map_err(scene)?;
        let outcome = rec.outcome(&project, "Catch up").map_err(scene)?;
        Ok(CatchApp { rec, outcome, project, items: Vec::new(), threads: Vec::new(), clients: (0..CLIENTS).map(|_| Client::default()).collect(), bug: ctx.bug.as_deref() == Some(BUG) })
    }

    fn member(&mut self, name: &str, args: Value) -> bool {
        let Ok(command) = serde_json::from_value::<Command>(json!({ "name": name, "args": args })) else { return false };
        let actor = self.rec.member();
        self.rec.send(actor, command).is_ok()
    }

    fn file(&mut self) -> bool {
        let n = self.items.len() + 1;
        match self.rec.task(&self.outcome.clone(), &format!("Task {n}")) {
            Ok(item) => {
                self.items.push(item);
                true
            }
            Err(_) => false,
        }
    }

    /// Every row a whole read gives, of the compared kinds, and the
    /// revision it is of.
    fn whole(&self) -> Result<(Revision, Held), Failure> {
        let mut rows = BTreeMap::new();
        let mut at = None;
        for collection in SyncCollection::ALL {
            let (rev, found) = self.rec.store.rows_in(collection).map_err(|e| Failure::assert("scene", format!("a whole read: {e}")))?;
            if at.is_some_and(|at| at != rev) {
                return Err(Failure::assert("sync-catchup-converges", format!("one whole read gave revisions {at:?} and {rev:?}")));
            }
            at = Some(rev);
            for row in found {
                let kind = row.kind();
                if compared(kind) {
                    let value = serde_json::to_value(&row).map_err(|e| Failure::assert("scene", format!("a row: {e}")))?;
                    rows.insert(row.row_ref().to_string(), (kind, value));
                }
            }
        }
        Ok((at.unwrap_or(Revision(0)), rows))
    }

    fn apply(&mut self, action: CatchAct) -> Result<CatchReply, Failure> {
        let mut reply = CatchReply::default();
        match action {
            CatchAct::File => reply.ok = self.file(),
            CatchAct::Close { i } => {
                let item = self.items[i].clone();
                reply.ok = self.member("item.close", json!({ "item": item, "proof": { "kind": "manual", "note": "Done" } }));
            }
            CatchAct::Thread => {
                let n = self.threads.len() + 1;
                let create = new_thread(Some(&self.project), &format!("Thread {n}"));
                let actor = self.rec.member();
                if let Ok(applied) = self.rec.send(actor, Command::ThreadCreate(create)) {
                    if let Ok(thread) = made::<ThreadId>(&applied) {
                        self.threads.push(thread);
                        reply.ok = true;
                    }
                }
            }
            CatchAct::Archive { t } => {
                let thread = self.threads[t].clone();
                reply.ok = self.member("thread.archive", json!({ "thread": thread }));
            }
            CatchAct::Remove { t } => {
                let thread = self.threads[t].clone();
                reply.ok = self.member("thread.remove", json!({ "thread": thread }));
            }
            CatchAct::Forget => {
                let now = self.rec.now;
                let store = &mut self.rec.store;
                let mut forgot = 0;
                forgot += store.prune_commands_before(now, 10_000).map_err(|e| Failure::assert("scene", format!("prune commands: {e}")))?;
                forgot += store.prune_events_before(now, 10_000).map_err(|e| Failure::assert("scene", format!("prune events: {e}")))?;
                forgot += store.compact_history_before(now, 1, 10_000).map_err(|e| Failure::assert("scene", format!("compact: {e}")))?;
                reply.forgot = forgot as usize;
                reply.ok = true;
            }
            CatchAct::Snapshot { c, race } => {
                let (rev, rows) = self.whole()?;
                if race {
                    // Lands after the read, before the client is
                    // subscribed: its change is after `rev`.
                    reply.raced = self.file();
                }
                let cursor = if self.bug { self.rec.store.revision() } else { rev };
                let client = &mut self.clients[c];
                client.rev = Some(cursor);
                client.copy = rows;
                reply.ok = true;
            }
            CatchAct::CatchUp { c } => {
                let Some(from) = self.clients[c].rev else {
                    return Ok(reply);
                };
                let now = self.rec.store.revision();
                let mut changes = Vec::new();
                for collection in SyncCollection::ALL {
                    let found = self.rec.store.changes_since(collection, from).map_err(|e| Failure::assert("scene", format!("changes since: {e}")))?;
                    if found.windows(2).any(|w| w[0].rev() > w[1].rev()) {
                        reply.unordered = true;
                    }
                    changes.extend(found);
                }
                reply.out_of_range = changes.iter().filter(|ch| ch.rev() <= from || ch.rev() > now).count();
                // As a frame on the line, and read back on the other end.
                let frame = encode(&changes, PACKING);
                reply.deflated = frame.len() < serde_json::to_vec(&changes).map_or(0, |json| json.len());
                let read: Vec<Change> = decode(&frame, FRAME_MOST).map_err(|e| Failure::assert("sync-catchup-ordered", format!("a frame did not read back: {e}")))?;
                reply.frame_mismatch = read != changes;
                reply.changes = read.len();
                let client = &mut self.clients[c];
                for change in read {
                    match change {
                        Change::Put { row } => {
                            let kind = row.kind();
                            if compared(kind) {
                                let value = serde_json::to_value(&row).map_err(|e| Failure::assert("scene", format!("a row: {e}")))?;
                                client.copy.insert(row.row_ref().to_string(), (kind, value));
                            }
                        }
                        Change::Gone { row, .. } => {
                            reply.gone += 1;
                            client.copy.remove(&row.to_string());
                        }
                    }
                }
                client.rev = Some(now);
                let (at, whole) = self.whole()?;
                if at != now {
                    return Err(Failure::assert("scene", format!("the record moved from {now:?} to {at:?} during a read")));
                }
                let copy = &self.clients[c].copy;
                for (key, (kind, value)) in &whole {
                    match copy.get(key) {
                        None => reply.missing.push(kind_name(*kind)),
                        Some((_, held)) if held != value => reply.differs.push(kind_name(*kind)),
                        Some(_) => {}
                    }
                }
                for (key, (kind, _)) in copy {
                    if !whole.contains_key(key) {
                        reply.extra.push(kind_name(*kind));
                    }
                }
                reply.ok = true;
            }
            CatchAct::Pass => {
                self.rec.pass(30 * MINUTE);
                reply.ok = true;
            }
        }
        Ok(reply)
    }
}

pub struct CatchHost;

impl Host for CatchHost {
    type App = CatchApp;
    type Action = CatchAct;
    type Reply = CatchReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<CatchApp, Failure> {
        CatchApp::open(ctx)
    }

    fn act(&self, app: &mut CatchApp, action: CatchAct, _ctx: &HostCtx) -> Result<CatchReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &CatchApp, _ctx: &HostCtx) -> Option<Value> {
        let clients: Vec<Value> = app.clients.iter().map(|c| json!({ "subscribed": c.rev.is_some(), "rows": c.copy.len() })).collect();
        Some(json!({ "items": app.items.len(), "threads": app.threads.len(), "clients": clients }))
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct CatchState {
    items: usize,
    /// Items closed, threads removed.
    closed: Vec<bool>,
    threads: usize,
    removed: Vec<bool>,
    subscribed: Vec<bool>,
    /// Commands since each client last caught up or took a copy.
    behind: Vec<usize>,
    /// A history let go of since each client last caught up.
    forgot_since: Vec<bool>,
    reached: Vec<(usize, &'static str)>,
}

/// Each label a trial collects, and the share of trials (percent) that
/// must reach it: `node pill/scripts/tear-cover-calibrate.mjs` over seeds
/// 1..12, held on seeds 13..24.
const REACHED: [(&str, f64); 5] = [("caught-up-gone", 79.0), ("caught-up-after-forget", 19.0), ("snapshot-raced", 84.0), ("caught-up-long-behind", 34.0), ("frame-deflated", 95.0)];

fn fail(name: &str, message: String) -> Result<(), Failure> {
    Err(Failure::assert(name, message))
}

pub struct CatchTest;

impl Test for CatchTest {
    type State = CatchState;
    type Action = CatchAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "sync-catchup".to_owned(),
            description: Some("Clients' copies taken whole and caught up from any revision as feed frames while items close, threads go and history is let go of: a client caught up holds what a whole read gives".to_owned()),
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
        Hosts::new().host(HOST, CatchHost)
    }

    fn state(&self) -> CatchState {
        CatchState { subscribed: vec![false; CLIENTS], behind: vec![0; CLIENTS], forgot_since: vec![false; CLIENTS], ..CatchState::default() }
    }

    fn choices(&self, w: &World<'_, CatchState>) -> Vec<Choice<CatchAct>> {
        let s = &w.state;
        let mut choices = Vec::new();
        if s.items < ITEMS_MOST {
            choices.push(Choice::exact(CatchAct::File).weight(3));
        }
        for i in (0..s.items).filter(|i| !s.closed[*i]) {
            choices.push(Choice::exact(CatchAct::Close { i }).weight(2));
        }
        if s.threads < THREADS_MOST {
            choices.push(Choice::exact(CatchAct::Thread).weight(2));
        }
        for t in (0..s.threads).filter(|t| !s.removed[*t]) {
            choices.push(Choice::exact(CatchAct::Archive { t }));
            choices.push(Choice::exact(CatchAct::Remove { t }).weight(2));
        }
        choices.push(Choice::exact(CatchAct::Forget));
        choices.push(Choice::exact(CatchAct::Pass));
        for (c, subscribed) in s.subscribed.iter().copied().enumerate() {
            choices.push(Choice::exact(CatchAct::Snapshot { c, race: false }).weight(if subscribed { 1 } else { 3 }));
            choices.push(Choice::exact(CatchAct::Snapshot { c, race: true }).weight(if subscribed { 1 } else { 3 }));
            if subscribed {
                choices.push(Choice::exact(CatchAct::CatchUp { c }).weight(4));
            }
        }
        choices
    }

    fn act(&self, w: &mut World<'_, CatchState>, action: CatchAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, CatchState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: CatchAct = sent.decode()?;
        let r: CatchReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        let moved = match action {
            CatchAct::File if r.ok => {
                s.items += 1;
                s.closed.push(false);
                true
            }
            CatchAct::Close { i } if r.ok => {
                s.closed[i] = true;
                true
            }
            CatchAct::Thread if r.ok => {
                s.threads += 1;
                s.removed.push(false);
                true
            }
            CatchAct::Archive { .. } if r.ok => true,
            CatchAct::Remove { t } if r.ok => {
                s.removed[t] = true;
                true
            }
            CatchAct::Forget => {
                for forgot in &mut s.forgot_since {
                    *forgot |= r.forgot > 0;
                }
                false
            }
            CatchAct::Snapshot { c, race } => {
                s.subscribed[c] = true;
                s.behind[c] = 0;
                s.forgot_since[c] = false;
                if race && r.raced {
                    s.items += 1;
                    s.closed.push(false);
                    s.reached.push((step, "snapshot-raced"));
                    for (other, behind) in s.behind.iter_mut().enumerate() {
                        if other != c {
                            *behind += 1;
                        }
                    }
                }
                false
            }
            CatchAct::CatchUp { c } => {
                if r.out_of_range > 0 || r.unordered || r.frame_mismatch {
                    return fail("sync-catchup-ordered", format!("c{}'s catch-up: {} changes out of range, unordered {}, frame read back differently {}", c + 1, r.out_of_range, r.unordered, r.frame_mismatch));
                }
                if !r.missing.is_empty() || !r.extra.is_empty() || !r.differs.is_empty() {
                    return fail(
                        "sync-catchup-converges",
                        format!("c{} caught up {} commands behind holds what a whole read does not: missing {:?}, left {:?}, differing {:?}", c + 1, s.behind[c], r.missing, r.extra, r.differs),
                    );
                }
                if r.gone > 0 {
                    s.reached.push((step, "caught-up-gone"));
                }
                if s.forgot_since[c] && s.behind[c] > 0 {
                    s.reached.push((step, "caught-up-after-forget"));
                }
                if s.behind[c] >= 4 {
                    s.reached.push((step, "caught-up-long-behind"));
                }
                if r.deflated {
                    s.reached.push((step, "frame-deflated"));
                }
                s.behind[c] = 0;
                s.forgot_since[c] = false;
                false
            }
            _ => false,
        };
        if moved {
            for behind in &mut s.behind {
                *behind += 1;
            }
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, CatchState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}
