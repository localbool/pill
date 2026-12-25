//! `session-rotation`: a thread's harness session rotated in place, and
//! handed to another harness, against the real record
//! (`pill/crates/record/src/reduce/rotation.rs`, `run.rs`, `ask.rs`), while
//! what the thread owes is in flight.
//!
//! The member writes to the thread (`thread.send`) and asks for a fresh
//! session (`thread.rotate`, with a handoff note or not), as do the thread's
//! own agent and the hub's sweep (`hub.session_rotation` `due`): several
//! triggers at once. Between turns the member hands the thread to another
//! harness (`thread.handoff`). The hub wants turns (`hub.turn_wanted`) and
//! hands each one the record starts to the node as `pill-hub`'s runner
//! does (`runner/dispatch.rs`): a `StartTurn` under `turn:{thread}:…`
//! carrying `fresh_session` while a rotation is pending (its brief made
//! then, or told again for the same frame: `session_rotation::fresh_or_resent`),
//! or a fresh start in another harness in its place
//! (`FreshSent::subsumed`); what it sent is kept in memory (`fresh_sent`),
//! dropped on the first answer, at the turn's end and on a restart. The node
//! does each frame once (its inbox, keyed by the frame's id, answers a
//! frame said again with the same `Applied`; one it was doing when it
//! crashed is left unfinished and done again when sent again: `store.rs`
//! `Inbox::Unfinished`) and rotates on every new fresh frame, ending the old
//! session before it starts the fresh one (`drive.rs`, `rotate_session`);
//! it answers `Applied { ok, rotated }`, never a generation. The hub then
//! notes the rotation started (`rotation_answered`): for the generation it
//! kept, else for the one the record has pending, under
//! `rotation:{thread}:{generation}:started:{frame}`, saying the stamp its brief told
//! (`PendingSessionRotation::rev`; not known after a restart) and the frame
//! it answers (`{turn}:{message}`); and takes the message out of the queue
//! once the node took it (`queued-sent:{thread}:{turn}:{message}`). A fresh
//! start in another harness in place of a pending rotation is told the
//! rotation's handoff note in its context (`session_rotation::subsumed_for`).
//! What a fresh frame told is kept by its frame (`{turn}:{message}`), in
//! memory and on disk (`Meta::RotationSent`). A turn in the other harness
//! waits for its account's lease, held and never handed until it goes; its
//! first send then (`on_leased`, `dispatch` with `fresh: false`) is stamped
//! as any first send (TEAR-W10-FU1 P2-1). The hub's restart loses what it was about to
//! send (`send_after`), and a turn it hands again is looked at again: the
//! same frame, told what was kept for it. The node's harness asks
//! (`ask.raise` by the hub), reports progress, finishes (saying first what
//! it stopped waiting on) and crashes in its turn (`hub.turn_cut`); the hub
//! withdraws what it held at the turn's end (`asks_of_ended_turn`) and puts
//! its asks right when it restarts (`asks_at_start`). The node may crash
//! between ending the old session and starting the fresh one
//! ([`CrashInjector`] at `rotate:ended-old`) and restarts. Frames go each
//! way in order; the hub may hand its last turn again (it never heard the
//! node took it) and the node's link may say its last frame again.
//!
//! What a thread owes, each an obligation in the [`ObligationLedger`]:
//! every message sent it is taken by exactly one turn; every handoff note
//! is told to the fresh session it was asked for, or visibly replaced by a
//! newer one before any brief took it; every request its harness made is
//! answered or withdrawn, and one still open when the record's session
//! rotates is carried to the next.
//!
//! - every obligation resolves once (`obligation-resolved-once`) and none
//!   the record still owes goes missing from it (`obligations-conserved`);
//! - a handoff note the record took is told to a fresh session, or still
//!   waits in the record (`handoff-note-carried`);
//! - one rotation makes one session: every session the record notes
//!   started is paired with the one the node started for that very
//!   generation, and the record's session never runs ahead of the node's,
//!   nor behind it by more than the one it is making (`rotation-once`); the
//!   node stand-in holds one live session once it is up
//!   (`node-one-live-session`, a check of the stand-in only);
//! - one ask, one fresh session: a rotation is told unchanged to one fresh
//!   session only (`one-ask-one-session`), but for the accepted edge of a
//!   frame handed before with nothing kept for it (`stamp-unknown-edge`);
//! - no frame of an older turn moves the record (`epoch-fenced`, the kit's
//!   [`EpochFence`] over the thread's turns);
//! - a turn cut short withdraws the requests asked in it
//!   (`ask-voided-on-cut`), and a request is bound to the turn it was asked
//!   in (`ask-bound-to-turn`).
//!
//! Planted bug `rotation-noted-unrotated`: the hub notes a rotation started
//! on any answer the node took, rotated or not, so a rotation asked while
//! a turn ran on the old session is noted done: `rotation-once`.
//!
//! The races TEAR-W10 found are fixed and held strictly (TEAR-W10-FU1):
//!
//! - RB-1: a handoff note taken after the hub made a fresh session's brief
//!   stays pending when that session is noted started (its brief's stamp
//!   is older), and the next fresh session is told it (`note-kept-past-brief`).
//! - RB-3: an `Applied { rotated }` said again, with nothing kept for it,
//!   names the frame the record already started a session for: absorbed,
//!   it notes no session the node never made.
//! - RB-4: a fresh start in another harness in place of a pending rotation
//!   is told its handoff note (`handoff-note-told`).
//!
//! Any lost note, and any double rotation, fails at once.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use pill_proto::command::*;
use pill_proto::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::{ask_row, failure, harness_ask, kind_of, scene, second_harness, skipped, withdraw, OTHER_HARNESS, THREAD};
use crate::sim::{CrashInjector, EpochFence, ObligationLedger, Resolution, Violation};
use crate::world::{Names, Rec};

pub const BUG: &str = "rotation-noted-unrotated";
const HOST: &str = "record";
/// The most frames the node has in flight before it makes no new ones.
const WIRE_MOST: usize = 6;
/// The node crashes here: the old session ended, the fresh one not begun.
const CRASH_AT: &str = "rotate:ended-old";
/// The most messages, notes, requests and handoffs a trial makes.
const MOST: usize = 4;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum RotAct {
    /// The member writes to the thread.
    Send,
    /// A fresh session is asked for: by the member or the thread's own
    /// agent, with a handoff note or not.
    Rotate { member: bool, note: bool },
    /// The hub's sweep finds the session past its time.
    Due,
    /// The member hands the thread to the other harness.
    Handoff,
    /// The hub wants a turn for the thread.
    Want,
    /// The node says how far its turn got.
    Progress,
    /// The node's harness asks something of the member.
    Ask,
    /// The member answers request `a`.
    Answer { a: usize },
    /// The node finishes its turn.
    Finish,
    /// The node crashes in its turn.
    Crash,
    /// The next fresh session the node starts crashes it first.
    Arm,
    /// The node comes back after a crash.
    Restart,
    /// The hub restarts: what it kept in memory is gone.
    HubRestart,
    /// The hub's next frame reaches the node.
    ToNode,
    /// The node's next frame reaches the hub.
    ToHub,
    /// The hub hands its last turn again: it never heard the node took it.
    Resend,
    /// The node's link says its last frame again.
    Again,
}

/// Hub to node: a turn's start (`HubFrame::StartTurn`).
#[derive(Clone, Debug, PartialEq)]
struct Start {
    id: String,
    turn: TurnId,
    message: Option<String>,
    fresh_session: bool,
    /// The handoff note it tells: its brief's, when it rotates, or its
    /// context's, a fresh start in place of a pending rotation.
    note: Option<String>,
    /// The session it ends, as the hub sent it (the oracle's alone: the
    /// real frame says none).
    generation: u64,
    /// The pending rotation's stamp as its brief (or note) told it, 0 for
    /// none (the oracle's alone): one ask is told to one fresh session.
    told_rev: u64,
    /// The harness it runs in, and whether that is another than the last
    /// turn's (a handoff: started afresh there, never rotated).
    harness: Option<String>,
    handoff: bool,
    /// Held for its lease: made (its brief and stamp) only when it goes,
    /// by a look that is not the record's start (`dispatch(.., false)`).
    held: bool,
}

/// Node to hub.
#[derive(Clone, Debug, PartialEq)]
enum NodeFrame {
    Applied { id: String, turn: TurnId, message: Option<String>, ok: bool, rotated: bool, harness: Option<String> },
    Progress { turn: TurnId, seq: u64 },
    /// Its harness stopped waiting on this request.
    Closed { ask: AskId },
    End { turn: TurnId },
    Cut { turn: TurnId },
}

impl NodeFrame {
    fn word(&self) -> &'static str {
        match self {
            NodeFrame::Applied { rotated: true, .. } => "applied-rotated",
            NodeFrame::Applied { .. } => "applied",
            NodeFrame::Progress { .. } => "progress",
            NodeFrame::Closed { .. } => "closed",
            NodeFrame::End { .. } => "end",
            NodeFrame::Cut { .. } => "cut",
        }
    }
}

/// What the hub keeps in memory of a fresh session it sent
/// (`session_rotation::FreshSent`).
#[derive(Clone, Debug, PartialEq)]
struct FreshSent {
    /// Its frame, `{turn}:{message}` (M1).
    frame: String,
    generation: u64,
    note: Option<String>,
    told_rev: u64,
    subsumed: bool,
    /// The pending rotation's stamp its brief (or note) told, 0 for none;
    /// `None` when not known (looked at again after a restart).
    stamp: Option<u64>,
}

/// What the node holds.
#[derive(Clone, Debug, Default)]
struct NodeSide {
    /// Sessions it holds open, by number.
    live: BTreeSet<u64>,
    /// The newest session it started.
    newest: u64,
    /// The generations it started a fresh session for, as the frames that
    /// asked for them said: what each `started` the record notes pairs with.
    made: BTreeSet<u64>,
    /// The rotation stamps its fresh sessions were told (the oracle's).
    told: BTreeSet<u64>,
    /// The turn it runs and the session it runs it in.
    runs: Option<(TurnId, u64)>,
    /// Down since a crash, with the frame it was doing when it crashed.
    down: Option<Option<Start>>,
    /// Its harness's open requests, in the turn it runs.
    asks: Vec<AskId>,
    seq: u64,
    /// Every frame it did, by id: `(ok, rotated)`, said again for a frame
    /// sent again.
    inbox: BTreeMap<String, (bool, bool)>,
}

/// A handoff note the record took, while no brief has told it.
#[derive(Clone, Debug)]
struct Held {
    text: String,
    key: Key,
}

/// An obligation: its name (`m1`, `n1`, `a1`) and the session that owes it
/// (requests are carried from session to session; messages and notes are
/// the thread's, at 0).
type Key = (String, u64);

/// An oracle's violation: its assertion and what broke.
type Broke = (String, String);

fn broke(name: &str, message: impl Into<String>) -> Broke {
    (name.to_owned(), message.into())
}

fn of<V: Violation>(violation: V) -> Broke {
    (violation.assertion().to_owned(), violation.to_string())
}

/// A step of the ledger, its violation said as the assertion it fails.
fn ok<T>(result: Result<T, crate::sim::LedgerViolation<Key>>) -> Result<T, Broke> {
    result.map_err(of)
}

pub struct RotApp {
    rec: Rec,
    thread: ThreadId,
    node: NodeSide,
    to_node: VecDeque<Start>,
    to_hub: VecDeque<NodeFrame>,
    last_start: Option<Start>,
    last_from_node: Option<NodeFrame>,
    // The hub: in memory, lost on a restart.
    fresh_sent: Option<FreshSent>,
    held_asks: BTreeSet<AskId>,
    // The hub: kept across restarts (its transcripts).
    runs_on: Option<String>,
    /// What the last fresh frame told, by its frame (`Meta::RotationSent`).
    rotation_sent: Option<FreshSent>,
    /// Every frame handed to the node (`Meta::Sent`).
    handed: BTreeSet<String>,
    /// Rotation stamps a frame handed before with nothing kept for it was
    /// told again, stamp unknown (the accepted restart edge, N2): the one
    /// ask a second fresh session may be told.
    edge_revs: BTreeSet<u64>,
    crash: CrashInjector,
    ledger: ObligationLedger<Key>,
    /// The thread's turns, by the order they started: a frame naming one
    /// acts only while it is the newest.
    fence: EpochFence<&'static str>,
    turns: Names<TurnId>,
    started: Vec<TurnId>,
    messages: Names<String>,
    asks: Names<AskId>,
    /// Each request, the session that owes it now.
    owed: Vec<(AskId, u64)>,
    /// Frame ids the hub was answered for, to tell an answer said again.
    answered: BTreeSet<String>,
    notes: usize,
    sent: usize,
    raised: usize,
    handoffs: usize,
    /// Messages sent while a rotation was pending.
    while_pending: BTreeSet<String>,
    note: Option<Held>,
    reached: Vec<&'static str>,
    bug: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct RotReply {
    /// The frame that arrived, if one did.
    pub frame: Option<String>,
    /// What the record answered, by kind.
    pub output: Option<String>,
    pub reached: Vec<String>,
    /// An oracle's violation: its assertion and what broke.
    pub violation: Option<(String, String)>,
}

impl RotApp {
    fn row(&self) -> Option<Thread> {
        self.rec.thread(&self.thread)
    }

    fn ordinal(&self, turn: &TurnId) -> u64 {
        self.started.iter().position(|t| t == turn).map(|at| at as u64 + 1).unwrap_or(0)
    }

    fn turn_name(&self, turn: Option<&TurnId>) -> String {
        turn.and_then(|t| self.turns.known(t)).unwrap_or_else(|| "no turn".to_owned())
    }

    /// Takes in what a command did, event by event, as the runner reads
    /// them: messages taken, requests settled, rotations noted, turns ended
    /// (what was sent for them goes) and turns started (each handed on).
    fn took(&mut self, applied: &Applied) -> Result<(), Broke> {
        let thread = self.thread.to_string();
        for event in &applied.events {
            match event.kind {
                EventKind::ThreadQueuedSent => {
                    let Some(id) = event.detail.get("message").and_then(Value::as_str) else { continue };
                    if let Some(name) = self.messages.known(&id.to_owned()) {
                        ok(self.ledger.resolve((name, 0), Resolution::Completed))?;
                    }
                }
                EventKind::AskAnswered | EventKind::AskWithdrawn => {
                    let Ok(ask) = event.row.id.parse::<AskId>() else { continue };
                    self.held_asks.remove(&ask);
                    self.node.asks.retain(|open| *open != ask);
                    let Some(at) = self.owed.iter().position(|(owed, _)| *owed == ask) else { continue };
                    let (_, session) = self.owed.remove(at);
                    let name = self.asks.name(&ask);
                    let how = if event.kind == EventKind::AskAnswered { Resolution::Completed } else { Resolution::Voided };
                    ok(self.ledger.resolve((name, session), how))?;
                    if how == Resolution::Voided {
                        self.reached.push("ask-voided");
                    }
                }
                EventKind::ThreadSessionRotation if event.row.id == thread && event.detail.get("step").and_then(Value::as_str) == Some("started") => {
                    // A fresh session in the record: what the old one still
                    // owes is the new one's.
                    let generation = event.detail.get("generation").and_then(Value::as_u64).unwrap_or(0);
                    // One rotation, one session: the session it ended is one
                    // the node started a fresh one for (P2-R1: paired, never
                    // masked).
                    let ended = generation.saturating_sub(1);
                    if !self.node.made.contains(&ended) {
                        return Err(broke("rotation-once", format!("the record noted session {ended} ended for a fresh one the node never started for it (it made fresh sessions for {:?})", self.node.made)));
                    }
                    for (ask, session) in self.owed.iter_mut().filter(|(_, session)| *session < generation) {
                        let name = self.asks.known(ask).unwrap_or_default();
                        ok(self.ledger.carry((name.clone(), *session), (name, generation)))?;
                        *session = generation;
                        self.reached.push("ask-carried");
                    }
                    if self.crash.crashes().contains(&CRASH_AT) {
                        self.reached.push("crash-mid-rotation");
                    }
                }
                EventKind::TurnEnded if event.row.id == thread => self.turn_ended()?,
                EventKind::TurnStarted if event.row.id == thread => self.dispatch()?,
                _ => {}
            }
        }
        Ok(())
    }

    /// The runner at a turn's end: a fresh session sent and never answered
    /// stays pending in the record, and what the harness asked is withdrawn.
    fn turn_ended(&mut self) -> Result<(), Broke> {
        self.fresh_sent = None;
        for ask in std::mem::take(&mut self.held_asks) {
            let applied = withdraw(&mut self.rec, &ask, "turn-ended");
            self.answered(applied, &mut RotReply::default())?;
        }
        Ok(())
    }

    /// The runner hands a turn the record started to the node.
    fn dispatch(&mut self) -> Result<(), Broke> {
        let Some(row) = self.row() else { return Ok(()) };
        let Some(turn) = row.turn.clone() else { return Ok(()) };
        if self.started.contains(&turn) {
            return Ok(());
        }
        self.turns.name(&turn);
        self.started.push(turn.clone());
        let n = self.started.len();
        self.fence.promote(THREAD, n as u64).map_err(of)?;
        let message = row.may_take().map(str::to_owned);
        // A turn in the other harness waits for its account's lease: held,
        // nothing handed, and made only once its lease is in, when it goes
        // (`on_leased`, `dispatch(.., false)`): a first send all the same
        // (P2-1).
        let start = if row.harness.as_deref() == Some(OTHER_HARNESS) {
            let key = message.clone().unwrap_or_else(|| format!("wake{n}"));
            Start { id: format!("turn:{}:{n}:{key}", self.thread), turn, message, fresh_session: false, note: None, generation: 0, told_rev: 0, harness: row.harness.clone(), handoff: false, held: true }
        } else {
            self.make_start(&row, turn, n, message)
        };
        self.last_start = Some(start.clone());
        self.to_node.push_back(start);
        Ok(())
    }

    /// A turn held for its lease goes now: made as `dispatch(.., false)`
    /// makes it, while it is still the record's running turn; one that is
    /// over is never handed.
    fn leased(&mut self, start: Start) -> Option<Start> {
        if !start.held {
            return Some(start);
        }
        let row = self.row()?;
        if row.state != ThreadState::Running || row.turn.as_ref() != Some(&start.turn) {
            return None;
        }
        let n = self.ordinal(&start.turn) as usize;
        let made = self.make_start(&row, start.turn, n, start.message);
        if made.fresh_session || made.handoff {
            self.reached.push("first-send-held");
        }
        if self.last_start.as_ref().is_some_and(|last| last.id == made.id) {
            self.last_start = Some(made.clone());
        }
        Some(made)
    }

    /// The runner looks again at the turn it handed last (`dispatch` with
    /// `fresh: false`), still the record's running one: the same frame (its
    /// turn and message, so its node answers it once), what it kept for it
    /// said the same again; with nothing kept (it restarted), a brief made
    /// anew whose stamp it cannot say (R2-M2). A turn that is over is said
    /// again as it was.
    fn redispatch(&mut self) -> Option<Start> {
        let last = self.last_start.clone()?;
        let row = self.row()?;
        if row.state != ThreadState::Running || row.turn.as_ref() != Some(&last.turn) {
            return Some(last);
        }
        let n = self.ordinal(&last.turn) as usize;
        let lost = self.fresh_sent.is_none();
        let start = self.make_start(&row, last.turn.clone(), n, last.message.clone());
        self.reached.push("turn-looked-at-again");
        if lost && start.fresh_session {
            self.reached.push("brief-made-again");
        }
        self.last_start = Some(start.clone());
        Some(start)
    }

    /// The `StartTurn` for the turn numbered `n` and its `message`, as
    /// `dispatch` makes it: `fresh_or_resent` for a rotation pending,
    /// `subsumed_for` for a fresh start in another harness in its place.
    /// What its frame was told is kept by the frame, in memory and on disk;
    /// nothing kept and never handed, it is a first send, stamped; handed
    /// with nothing kept, its stamp is not known.
    fn make_start(&mut self, row: &Thread, turn: TurnId, n: usize, message: Option<String>) -> Start {
        let key = message.clone().unwrap_or_else(|| format!("wake{n}"));
        let frame = format!("{turn}:{key}");
        // Another harness than the last turn ran on: started afresh there,
        // in place of any rotation (`starts_fresh`).
        let handoff = self.runs_on.is_some() && self.runs_on != row.harness;
        let pending = row.rotation.rotation_pending.as_ref();
        let generation = row.rotation.session_generation;
        let recalled = self.fresh_sent.is_none() && self.rotation_sent.as_ref().is_some_and(|sent| sent.frame == frame);
        let kept_any = self.fresh_sent.clone().filter(|sent| sent.frame == frame).or_else(|| self.rotation_sent.clone().filter(|sent| sent.frame == frame));
        let handed = self.handed.contains(&frame);
        let first = kept_any.is_none() && !handed;
        let kept = kept_any.filter(|sent| sent.generation == generation);
        let (fresh, note, told_rev, stamp) = if handoff {
            // `subsumed_for`: what it was told, sent again; else the note
            // pending, stamped when the node has never been sent it.
            match kept.filter(|sent| sent.subsumed) {
                Some(sent) => (false, sent.note, sent.told_rev, sent.stamp),
                None => match pending {
                    Some(pending) => (false, pending.handoff_note.clone(), pending.rev, first.then_some(pending.rev)),
                    None => (false, None, 0, Some(0)),
                },
            }
        } else {
            // `fresh_or_resent`: the same frame for the same session is told
            // the brief it was told; any other, one made now from the record.
            match pending.filter(|_| !row.holds_work) {
                Some(pending) => match kept.filter(|sent| !sent.subsumed) {
                    Some(sent) => (true, sent.note, sent.told_rev, sent.stamp),
                    None => (true, pending.handoff_note.clone(), pending.rev, first.then_some(pending.rev)),
                },
                None => (false, None, 0, None),
            }
        };
        if fresh || handoff {
            if recalled {
                self.reached.push("rotation-sent-recalled");
            }
            // Not known what it told: the frame was handed before, with
            // nothing kept for it (the accepted edge, N2).
            if stamp.is_none() && handed {
                self.edge_revs.insert(told_rev);
                self.reached.push("stamp-unknown-edge");
            }
            let sent = FreshSent { frame: frame.clone(), generation, note: note.clone(), told_rev, subsumed: handoff, stamp };
            self.fresh_sent = Some(sent.clone());
            self.rotation_sent = Some(sent);
        }
        self.handed.insert(frame);
        Start { id: format!("turn:{}:{n}:{key}", self.thread), turn, message, fresh_session: fresh, note, generation, told_rev, harness: row.harness.clone(), handoff, held: false }
    }

    fn answered(&mut self, applied: Result<Applied, Rejected>, reply: &mut RotReply) -> Result<Option<Applied>, Broke> {
        match applied {
            Ok(applied) => {
                reply.output = Some(if applied.replayed { "replayed".to_owned() } else { kind_of(&applied.output) });
                // Answered as the first time: its events were taken then.
                if !applied.replayed {
                    self.took(&applied)?;
                }
                Ok(Some(applied))
            }
            Err(rejected) => {
                reply.output = Some(format!("refused: {}", kind_of(&rejected)));
                Ok(None)
            }
        }
    }

    fn hub(&mut self, command: Command, reply: &mut RotReply) -> Result<Option<Applied>, Broke> {
        let applied = self.rec.hub(command);
        self.answered(applied, reply)
    }

    fn hub_as(&mut self, id: String, command: Command, reply: &mut RotReply) -> Result<Option<Applied>, Broke> {
        let applied = self.rec.hub_as(id, command);
        self.answered(applied, reply)
    }

    /// A frame naming `turn` the hub says to the record (under its own id,
    /// when it has one): its effect is checked against the fence before
    /// the turns the command starts (a cut wants its turn again) are taken.
    fn on_turn(&mut self, id: Option<String>, command: Command, turn: &TurnId, label: &'static str, reply: &mut RotReply) -> Result<Option<Applied>, Broke> {
        let applied = match id {
            Some(id) => self.rec.hub_as(id, command),
            None => self.rec.hub(command),
        };
        match applied {
            Ok(applied) => {
                reply.output = Some(if applied.replayed { "replayed".to_owned() } else { kind_of(&applied.output) });
                if !applied.replayed {
                    self.effect(turn, &applied, label)?;
                    self.took(&applied)?;
                }
                Ok(Some(applied))
            }
            Err(rejected) => {
                reply.output = Some(format!("refused: {}", kind_of(&rejected)));
                Ok(None)
            }
        }
    }

    /// A frame naming `turn` moved the record: only the newest turn may.
    fn effect(&mut self, turn: &TurnId, applied: &Applied, label: &'static str) -> Result<(), Broke> {
        let ordinal = self.ordinal(turn);
        if skipped(applied) {
            if (ordinal as usize) < self.started.len() {
                self.reached.push("stale-frame-fenced");
            }
            return Ok(());
        }
        self.fence.record_effect(THREAD, ordinal, label).map_err(of)
    }

    fn want(&mut self, reply: &mut RotReply) -> Result<(), Broke> {
        let wanted = TurnWanted { thread: self.thread.clone(), person_waiting: false, move_up_only_if_queued: false };
        self.hub(Command::HubTurnWanted(wanted), reply)?;
        Ok(())
    }

    fn perform(&mut self, action: RotAct, reply: &mut RotReply) -> Result<(), Broke> {
        match action {
            RotAct::Send => {
                let before: Vec<String> = self.row().map(|row| row.queued.into_iter().map(|m| m.id).collect()).unwrap_or_default();
                self.sent += 1;
                let say = ThreadText { thread: self.thread.clone(), text: format!("Message {}", self.sent), mentions: Vec::new(), execution_target: None, draft: None };
                let actor = self.rec.member();
                let sent = self.rec.send(actor, Command::ThreadSend(say));
                if self.answered(sent, reply)?.is_some() {
                    let new: Vec<String> = self.row().map(|row| row.queued.into_iter().map(|m| m.id).filter(|id| !before.contains(id)).collect()).unwrap_or_default();
                    for id in new {
                        let name = self.messages.name(&id);
                        ok(self.ledger.open((name.clone(), 0), "message"))?;
                        if self.row().is_some_and(|row| row.rotation.is_pending()) {
                            self.reached.push("message-while-pending");
                            self.while_pending.insert(name);
                        }
                    }
                    self.want(reply)?;
                }
            }
            RotAct::Rotate { member, note } => {
                let text = note.then(|| {
                    self.notes += 1;
                    format!("Handoff note {}", self.notes)
                });
                let was = self.row().and_then(|row| row.rotation.rotation_pending);
                let actor = if member { self.rec.member() } else { Rec::agent(&self.thread) };
                let rotate = ThreadRotate { thread: Some(self.thread.clone()), handoff: text.clone(), include_recent: None };
                let sent = self.rec.send(actor, Command::ThreadRotate(rotate));
                let Some(applied) = self.answered(sent, reply)? else { return Ok(()) };
                if was.is_some() {
                    self.reached.push("rotation-asked-again");
                }
                if skipped(&applied) {
                    return Ok(());
                }
                let kept = self.row().and_then(|row| row.rotation.rotation_pending).and_then(|pending| pending.handoff_note);
                if let Some(text) = text.filter(|text| kept.as_deref() == Some(text.as_str())) {
                    // A newer note replaces one no brief took yet: visibly,
                    // by whoever asked again.
                    if let Some(older) = self.note.take() {
                        ok(self.ledger.resolve(older.key, Resolution::Voided))?;
                    }
                    let key = (format!("n{}", self.notes), 0);
                    ok(self.ledger.open(key.clone(), "handoff-note"))?;
                    self.note = Some(Held { text, key });
                }
            }
            RotAct::Due => {
                let step = SessionRotationStep { thread: self.thread.clone(), step: RotationStep::Due };
                self.hub(Command::HubSessionRotation(step), reply)?;
            }
            RotAct::Handoff => {
                self.handoffs += 1;
                let to = if self.row().and_then(|row| row.harness).as_deref() == Some(OTHER_HARNESS) { "a harness" } else { OTHER_HARNESS };
                let handoff = ThreadHandoff { thread: self.thread.clone(), model: None, harness: Some(to.to_owned()), source: None, effort: None, speed: None, place: None };
                let actor = self.rec.member();
                let sent = self.rec.send(actor, Command::ThreadHandoff(handoff));
                if self.answered(sent, reply)?.is_some_and(|a| !skipped(&a)) {
                    self.reached.push("handed-off");
                }
            }
            RotAct::Want => self.want(reply)?,
            RotAct::Progress => {
                if let Some((turn, _)) = self.node.runs.clone() {
                    self.node.seq += 1;
                    let seq = self.node.seq;
                    self.to_hub.push_back(NodeFrame::Progress { turn, seq });
                }
            }
            RotAct::Ask => {
                if self.node.runs.is_some() && self.node.down.is_none() {
                    self.raised += 1;
                    let ask = harness_ask(&mut self.rec, &self.thread, &format!("Request {}", self.raised), true).map_err(|e| broke("ask-raised", e))?;
                    let name = self.asks.name(&ask);
                    // Owed by the session the record is on: one the node
                    // already left is carried once the record notes it.
                    let session = self.row().map(|row| row.rotation.session_generation).unwrap_or(0);
                    ok(self.ledger.open((name.clone(), session), "pending-reply"))?;
                    self.owed.push((ask.clone(), session));
                    self.node.asks.push(ask.clone());
                    self.held_asks.insert(ask.clone());
                    let bound = ask_row(&self.rec, &ask).and_then(|row| row.turn);
                    let running = self.row().and_then(|row| row.turn);
                    if bound.is_none() || bound != running {
                        return Err(broke("ask-bound-to-turn", format!("{name} was asked in {} and the record bound it to {}", self.turn_name(running.as_ref()), self.turn_name(bound.as_ref()))));
                    }
                    reply.output = Some("raised".to_owned());
                }
            }
            RotAct::Answer { a } => {
                if let Some((ask, _)) = self.owed.get(a).cloned() {
                    let applied = super::answer(&mut self.rec, &ask, json!({ "kind": "yes" }), "app");
                    self.answered(applied, reply)?;
                }
            }
            RotAct::Finish => {
                if self.node.down.is_none() {
                    if let Some((turn, _)) = self.node.runs.take() {
                        // Its harness stops waiting on what it asked, and
                        // says so before the turn's end.
                        for ask in std::mem::take(&mut self.node.asks) {
                            self.to_hub.push_back(NodeFrame::Closed { ask });
                        }
                        self.to_hub.push_back(NodeFrame::End { turn });
                    }
                }
            }
            RotAct::Crash => {
                if self.node.down.is_none() {
                    if let Some((turn, _)) = self.node.runs.take() {
                        self.node.asks.clear();
                        self.to_hub.push_back(NodeFrame::Cut { turn });
                    }
                }
            }
            RotAct::Arm => {
                if self.crash.armed().is_empty() && self.crash.crashes().is_empty() {
                    self.crash.arm(CRASH_AT);
                }
            }
            RotAct::Restart => {
                if let Some(doing) = self.node.down.take() {
                    // Back up, it runs its newest session again. The frame it
                    // crashed in stays unfinished in its inbox (R2-M3,
                    // `Inbox::Unfinished`): never answered, and done again,
                    // whole, when the hub sends it again.
                    self.node.live = BTreeSet::from([self.node.newest]);
                    self.node.asks.clear();
                    if doing.is_some() {
                        self.reached.push("frame-left-unfinished");
                    }
                }
            }
            RotAct::HubRestart => {
                self.hub_restart(reply)?;
                self.reached.push("hub-restarted");
            }
            RotAct::ToNode => {
                if self.node.down.is_none() {
                    if let Some(start) = self.to_node.pop_front().and_then(|start| self.leased(start)) {
                        return self.start(start, reply);
                    }
                }
            }
            RotAct::ToHub => {
                if let Some(frame) = self.to_hub.pop_front() {
                    self.last_from_node = Some(frame.clone());
                    return self.deliver(frame, reply);
                }
            }
            RotAct::Resend => {
                if let Some(start) = self.redispatch() {
                    self.to_node.push_back(start);
                }
            }
            RotAct::Again => {
                if let Some(frame) = self.last_from_node.clone() {
                    self.reached.push(if matches!(frame, NodeFrame::Applied { rotated: true, .. }) { "rotated-said-again" } else { "frame-said-again" });
                    return self.deliver(frame, reply);
                }
            }
        }
        Ok(())
    }

    /// The hub restarts (`asks_at_start`): what it kept in memory is gone;
    /// an open ask of a turn that is over, or one its harness no longer
    /// waits on, is withdrawn.
    fn hub_restart(&mut self, reply: &mut RotReply) -> Result<(), Broke> {
        self.fresh_sent = None;
        // What it was about to send goes with it (R2-M1, `send_after`).
        if !self.to_node.is_empty() {
            self.reached.push("sends-lost-on-restart");
        }
        self.to_node.clear();
        self.held_asks.clear();
        let running = self.row().is_some_and(|row| row.state == ThreadState::Running);
        let open: Vec<AskId> = self.owed.iter().map(|(ask, _)| ask.clone()).filter(|ask| ask_row(&self.rec, ask).is_some_and(|row| row.state == AskState::Open)).collect();
        for ask in open {
            if running && self.node.asks.contains(&ask) {
                self.held_asks.insert(ask);
            } else {
                let applied = withdraw(&mut self.rec, &ask, "turn-ended");
                self.answered(applied, reply)?;
            }
        }
        Ok(())
    }

    /// The node takes a turn's start, once: one said again is answered as
    /// before, from its inbox.
    fn start(&mut self, start: Start, reply: &mut RotReply) -> Result<(), Broke> {
        reply.frame = Some(if start.fresh_session { "start-fresh" } else if start.handoff { "start-handoff" } else { "start" }.to_owned());
        let applied = |ok: bool, rotated: bool| NodeFrame::Applied { id: start.id.clone(), turn: start.turn.clone(), message: start.message.clone(), ok, rotated, harness: start.harness.clone() };
        if let Some((ok, rotated)) = self.node.inbox.get(&start.id).copied() {
            self.reached.push("start-answered-again");
            self.to_hub.push_back(applied(ok, rotated));
            return Ok(());
        }
        if self.node.runs.is_some() {
            self.node.inbox.insert(start.id.clone(), (false, false));
            self.to_hub.push_back(applied(false, false));
            return Ok(());
        }
        let mut rotated = false;
        if start.fresh_session || start.handoff {
            // The old session ends first, then the fresh one starts
            // (`rotate_session`; a handoff starts the other harness afresh).
            self.node.live.clear();
            if self.crash.check(CRASH_AT) {
                self.node.down = Some(Some(start.clone()));
                return Ok(());
            }
            self.node.newest += 1;
            self.node.live.insert(self.node.newest);
            self.node.made.insert(start.generation);
            // One ask, one fresh session: a rotation told unchanged to a
            // second one is a double rotation, but for the accepted edge
            // (a frame handed before with nothing kept for it).
            if start.told_rev > 0 && !self.node.told.insert(start.told_rev) {
                if !self.edge_revs.contains(&start.told_rev) {
                    return Err(broke("one-ask-one-session", format!("a rotation unchanged since it was told (stamp {}) was told to a second fresh session", start.told_rev)));
                }
                self.reached.push("edge-told-again");
            }
            rotated = start.fresh_session && !start.handoff;
            // The fresh session is told its note: in its brief, or in a
            // fresh start's context in place of the rotation (RB-4).
            if let (Some(note), Some(held)) = (&start.note, self.note.clone()) {
                if *note == held.text {
                    ok(self.ledger.resolve(held.key, Resolution::Completed))?;
                    self.note = None;
                    if start.handoff {
                        self.reached.push("handoff-note-told");
                    }
                }
            }
        }
        self.node.runs = Some((start.turn.clone(), self.node.newest));
        self.node.inbox.insert(start.id.clone(), (true, rotated));
        self.to_hub.push_back(applied(true, rotated));
        Ok(())
    }

    fn deliver(&mut self, frame: NodeFrame, reply: &mut RotReply) -> Result<(), Broke> {
        reply.frame = Some(frame.word().to_owned());
        let thread = self.thread.clone();
        match frame {
            NodeFrame::Applied { id, turn, message, ok, rotated, harness } => {
                let again = !self.answered.insert(id.clone());
                let key = message.clone().unwrap_or_else(|| id.rsplit(':').next().unwrap_or_default().to_owned());
                // The frame it answers, as the hub names it: `{turn}:{message}`.
                let frame = format!("{turn}:{key}");
                self.rotation_answered(&frame, &turn, ok, rotated, again, reply)?;
                if ok {
                    self.runs_on = harness;
                    // Its node took it: the message leaves the queue.
                    if let Some(message) = message {
                        let across = self.node.newest > 0 && self.messages.known(&message).is_some_and(|name| self.while_pending.contains(&name));
                        let sent = QueuedOne { thread: thread.clone(), message: message.clone() };
                        let taken = self.hub_as(format!("queued-sent:{thread}:{turn}:{message}"), Command::HubQueuedSent(sent), reply)?;
                        if across && taken.is_some_and(|a| !a.replayed && !skipped(&a)) {
                            self.reached.push("message-in-fresh-session");
                        }
                    }
                }
            }
            NodeFrame::Progress { turn, seq } => {
                let progress = TurnProgress { thread, turn: turn.clone(), last_seq: seq, last_line: Some(format!("Step {seq}")), last_at: None, context: None };
                self.on_turn(None, Command::HubProgress(progress), &turn, "progress", reply)?;
            }
            NodeFrame::Closed { ask } => {
                let applied = withdraw(&mut self.rec, &ask, "closed");
                self.answered(applied, reply)?;
            }
            NodeFrame::End { turn } => {
                let end = TurnEnd { thread, turn: Some(turn.clone()), how: HowEnded::Completed, reason: None };
                if let Some(applied) = self.on_turn(None, Command::HubTurnEnd(end), &turn, "end", reply)? {
                    // A turn ended with messages waiting: the runner wants
                    // the next one.
                    if !skipped(&applied) && self.row().is_some_and(|row| !row.queued.is_empty()) {
                        self.want(reply)?;
                    }
                }
            }
            NodeFrame::Cut { turn } => {
                let id = format!("turn-cut:{thread}:{}", self.ordinal(&turn));
                let cut = TurnCut { thread, turn: turn.clone(), reason: "the node crashed".into() };
                if let Some(applied) = self.on_turn(Some(id), Command::HubTurnCut(cut), &turn, "cut", reply)? {
                    // What was asked in the cut turn is withdrawn with it.
                    if !applied.replayed && !skipped(&applied) {
                        let open: Vec<String> = self
                            .owed
                            .iter()
                            .filter(|(ask, _)| ask_row(&self.rec, ask).is_some_and(|row| row.turn.as_ref() == Some(&turn) && row.state == AskState::Open))
                            .map(|(ask, _)| self.asks.known(ask).unwrap_or_default())
                            .collect();
                        if !open.is_empty() {
                            return Err(broke("ask-voided-on-cut", format!("{} was cut and left {open:?} open", self.turn_name(Some(&turn)))));
                        }
                    }
                }
            }
        }
        Ok(())
    }

    /// `Runner::rotation_answered`: what it kept for the message, if
    /// anything, is let go on the first answer; a rotated answer (or one a
    /// subsumed fresh start took) is noted started for the generation kept,
    /// with the stamp its brief told, else for the one the record has
    /// pending now, stamp unknown; either way naming its frame, so the same
    /// answer said again starts nothing more (RB-3).
    fn rotation_answered(&mut self, frame: &str, turn: &TurnId, ok: bool, rotated: bool, again: bool, reply: &mut RotReply) -> Result<(), Broke> {
        // By its frame (M1): kept in memory, else on disk.
        let in_memory = self.fresh_sent.clone().filter(|sent| sent.frame == frame);
        if in_memory.is_some() {
            self.fresh_sent = None;
        }
        let sent = in_memory.or_else(|| self.rotation_sent.clone().filter(|sent| sent.frame == frame));
        let subsumed = sent.as_ref().is_some_and(|sent| sent.subsumed);
        // The bug: noted on any answer the node took.
        let notes = if self.bug { ok } else { ok && (rotated || subsumed) };
        if !notes {
            return Ok(());
        }
        let (generation, stamp) = match &sent {
            Some(sent) => (Some(sent.generation), sent.stamp),
            // Nothing kept: only the running turn's frame (M2).
            None => (self.row().filter(|row| row.rotation.is_pending() && row.turn.as_ref() == Some(turn)).map(|row| row.rotation.session_generation), None),
        };
        let Some(generation) = generation else { return Ok(()) };
        let note = self.row().and_then(|row| row.rotation.rotation_pending).and_then(|pending| pending.handoff_note);
        let id = format!("rotation:{}:{generation}:started:{frame}", self.thread);
        let step = SessionRotationStep { thread: self.thread.clone(), step: RotationStep::Started { generation, stamp, frame: Some(frame.to_owned()) } };
        let Some(applied) = self.hub_as(id, Command::HubSessionRotation(step), reply)? else { return Ok(()) };
        if applied.replayed || skipped(&applied) {
            if again {
                self.reached.push("answer-again-absorbed");
            }
            return Ok(());
        }
        if subsumed && note.is_some() {
            self.reached.push("handoff-subsumed-rotation");
        }
        if sent.is_none() && rotated {
            self.reached.push("started-by-fallback");
        }
        // A note the record took after the brief was made, kept for the
        // next fresh session (RB-1).
        if self.row().and_then(|row| row.rotation.rotation_pending).and_then(|pending| pending.handoff_note).is_some() {
            self.reached.push("note-kept-past-brief");
        }
        Ok(())
    }

    fn apply(&mut self, action: RotAct) -> RotReply {
        let mut reply = RotReply::default();
        self.reached.clear();
        if let Err(broke) = self.perform(action, &mut reply) {
            reply.violation = Some(broke);
        }
        // A double rotation is named for itself before what it wiped.
        if reply.violation.is_none() {
            if let Err(broke) = self.rotation_kept().and_then(|()| self.note_kept()) {
                reply.violation = Some(broke);
            }
        }
        reply.reached = self.reached.iter().map(|s| (*s).to_owned()).collect();
        reply
    }

    /// One rotation, one session: the record is on the node's newest, or
    /// the one before while the node's word of the newest is in flight.
    fn rotation_kept(&self) -> Result<(), Broke> {
        let Some(row) = self.row() else { return Ok(()) };
        let generation = row.rotation.session_generation;
        if generation > self.node.newest || self.node.newest > generation + 1 {
            return Err(broke("rotation-once", format!("the record is on session {generation} while the node started {} sessions past the first", self.node.newest)));
        }
        Ok(())
    }

    /// A note the record took and no session was told is still the
    /// record's: never lost (RB-1, RB-3, RB-4 held strictly).
    fn note_kept(&mut self) -> Result<(), Broke> {
        let Some(held) = self.note.clone() else { return Ok(()) };
        let kept = self.row().and_then(|row| row.rotation.rotation_pending).and_then(|pending| pending.handoff_note);
        if kept.as_deref() == Some(held.text.as_str()) {
            return Ok(());
        }
        Err(broke("handoff-note-carried", format!("{:?} was taken by the record and told to no fresh session: it now holds {kept:?}", held.key.0)))
    }
}

pub struct RotHost;

impl Host for RotHost {
    type App = RotApp;
    type Action = RotAct;
    type Reply = RotReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<RotApp, Failure> {
        let mut scene = scene().map_err(|e| failure("scene", e))?;
        second_harness(&mut scene.rec).map_err(|e| failure("scene", e))?;
        Ok(RotApp {
            rec: scene.rec,
            thread: scene.thread,
            node: NodeSide { live: BTreeSet::from([0]), ..NodeSide::default() },
            to_node: VecDeque::new(),
            to_hub: VecDeque::new(),
            last_start: None,
            last_from_node: None,
            fresh_sent: None,
            held_asks: BTreeSet::new(),
            runs_on: None,
            rotation_sent: None,
            handed: BTreeSet::new(),
            edge_revs: BTreeSet::new(),
            crash: CrashInjector::new(),
            ledger: ObligationLedger::new(),
            fence: EpochFence::new(),
            turns: Names::new("turn"),
            started: Vec::new(),
            messages: Names::new("m"),
            asks: Names::new("a"),
            owed: Vec::new(),
            answered: BTreeSet::new(),
            notes: 0,
            sent: 0,
            raised: 0,
            handoffs: 0,
            while_pending: BTreeSet::new(),
            note: None,
            reached: Vec::new(),
            bug: ctx.bug.as_deref() == Some(BUG),
        })
    }

    fn act(&self, app: &mut RotApp, action: RotAct, _ctx: &HostCtx) -> Result<RotReply, Failure> {
        Ok(app.apply(action))
    }

    fn observe(&self, app: &RotApp, _ctx: &HostCtx) -> Option<Value> {
        let row = app.row();
        let to_node: Vec<&str> = app.to_node.iter().map(|s| if s.fresh_session { "start-fresh" } else if s.handoff { "start-handoff" } else { "start" }).collect();
        let to_hub: Vec<&str> = app.to_hub.iter().map(NodeFrame::word).collect();
        let open: Vec<String> = app.ledger.open_keys().into_iter().map(|(name, session)| format!("{name}@{session}")).collect();
        Some(json!({
            "state": row.as_ref().map(|r| r.state.as_str()),
            "turn": row.as_ref().and_then(|r| r.turn.as_ref()).map(|t| app.turns.known(t).unwrap_or_else(|| "unseen".to_owned())),
            "harness": row.as_ref().and_then(|r| r.harness.clone()),
            "generation": row.as_ref().map(|r| r.rotation.session_generation),
            "pending": row.as_ref().map(|r| r.rotation.is_pending()),
            "queued": row.as_ref().map(|r| r.queued.len()),
            "node": {
                "live": app.node.live,
                "newest": app.node.newest,
                "down": app.node.down.is_some(),
                "runs": app.node.runs.as_ref().map(|(t, s)| (app.turns.known(t).unwrap_or_default(), *s)),
            },
            "fresh_sent": app.fresh_sent.as_ref().map(|s| (s.generation, s.subsumed)),
            "to_node": to_node,
            "to_hub": to_hub,
            "open": open,
            "crashes": app.crash.crashes(),
        }))
    }
}

pub struct RotTest;

#[derive(Clone, Debug, Default, Serialize)]
pub struct RotState {
    reached: Vec<(usize, String)>,
}

/// The races a run should reach, with each one's `cover:` floor: the share
/// of 200 trials, sized over seeds 1..12 (`tear-cover-calibrate.mjs`, the
/// lowest share less three binomial SDs) and held on seeds 13..24
/// (TEAR-W10-FU1 Step 4, R2-M6 and N1: every floor held on all 12). Labels
/// under 5% on some seed are collected and never floored
/// (`handoff-note-told`, `handoff-subsumed-rotation`, `edge-told-again`,
/// and `started-by-fallback`, left to rows from before frames were kept):
/// the RB-4 pin and the hub's P2-1 pin replay those races whole.
const REACHED: [(&str, f64); 21] = [
    ("rotation-asked-again", 98.0),
    ("message-while-pending", 91.0),
    ("turn-looked-at-again", 72.0),
    ("hub-restarted", 64.0),
    ("brief-made-again", 45.0),
    ("frame-left-unfinished", 29.0),
    ("rotation-sent-recalled", 28.0),
    ("message-in-fresh-session", 27.0),
    ("note-kept-past-brief", 26.0),
    ("start-answered-again", 25.0),
    ("sends-lost-on-restart", 23.0),
    ("frame-said-again", 22.0),
    ("answer-again-absorbed", 21.0),
    ("rotated-said-again", 20.0),
    ("stamp-unknown-edge", 18.0),
    ("handed-off", 12.0),
    ("ask-voided", 8.0),
    ("stale-frame-fenced", 7.0),
    ("crash-mid-rotation", 6.0),
    ("first-send-held", 4.0),
    ("ask-carried", 1.0),
];

impl Test for RotTest {
    type State = RotState;
    type Action = RotAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "session-rotation".to_owned(),
            description: Some(
                "A thread's session rotates in place, or is handed to another harness, while messages, a handoff note and its harness's requests are in flight, answers are said twice and the node crashes mid-rotation: nothing owed is lost or done twice, one rotation makes one session"
                    .to_owned(),
            ),
            max_steps: Some(28),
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
        Hosts::new().host(HOST, RotHost)
    }

    fn state(&self) -> RotState {
        RotState::default()
    }

    fn choices(&self, w: &World<'_, RotState>) -> Vec<Choice<RotAct>> {
        let app = w.app::<RotApp>(HOST);
        let row = app.row();
        let pending = row.as_ref().is_some_and(|r| r.rotation.is_pending());
        let idle = row.as_ref().is_some_and(|r| r.state != ThreadState::Running);
        let room = app.to_hub.len() < WIRE_MOST;
        let up = app.node.down.is_none();
        let mut choices = Vec::new();
        if app.sent < MOST {
            choices.push(Choice::exact(RotAct::Send).weight(if pending { 3 } else { 2 }));
        }
        if app.notes < MOST {
            for member in [true, false] {
                choices.push(Choice::exact(RotAct::Rotate { member, note: true }).weight(2));
                choices.push(Choice::exact(RotAct::Rotate { member, note: false }));
            }
        }
        choices.push(Choice::exact(RotAct::Due));
        if idle && app.handoffs < MOST {
            choices.push(Choice::exact(RotAct::Handoff).weight(if pending { 2 } else { 1 }));
        }
        choices.push(Choice::exact(RotAct::Want).weight(2));
        if up && room && app.node.runs.is_some() {
            choices.push(Choice::exact(RotAct::Finish).weight(3));
            choices.push(Choice::exact(RotAct::Crash));
            choices.push(Choice::exact(RotAct::Progress));
            if app.raised < MOST {
                choices.push(Choice::exact(RotAct::Ask).weight(2));
            }
        }
        for a in 0..app.owed.len() {
            choices.push(Choice::exact(RotAct::Answer { a }));
        }
        if app.crash.armed().is_empty() && app.crash.crashes().is_empty() {
            choices.push(Choice::exact(RotAct::Arm));
        }
        if !up {
            choices.push(Choice::exact(RotAct::Restart).weight(4));
        }
        choices.push(Choice::exact(RotAct::HubRestart));
        if up && !app.to_node.is_empty() {
            choices.push(Choice::exact(RotAct::ToNode).weight(5));
        }
        if !app.to_hub.is_empty() {
            choices.push(Choice::exact(RotAct::ToHub).weight(5));
        }
        if app.last_start.is_some() && app.to_node.len() < 2 {
            choices.push(Choice::exact(RotAct::Resend));
        }
        if let Some(frame) = &app.last_from_node {
            let rotated = matches!(frame, NodeFrame::Applied { rotated: true, .. });
            choices.push(Choice::exact(RotAct::Again).weight(if rotated { 3 } else { 1 }));
        }
        choices
    }

    fn act(&self, w: &mut World<'_, RotState>, action: RotAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, RotState>, _sent: &Sent, reply: Value) -> Result<(), Failure> {
        let r: RotReply = serde_json::from_value(reply).map_err(|e| failure("decode", format!("the reply: {e}")))?;
        let step = w.step;
        w.state.reached.retain(|(at, _)| *at == step);
        for label in r.reached {
            w.state.reached.push((step, label));
        }
        if let Some((name, message)) = r.violation {
            return Err(Failure::assert(&name, message));
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, RotState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(label);
        }
        let app = w.app::<RotApp>(HOST);
        let Some(row) = app.row() else {
            return Err(failure("thread-kept", "the thread is gone"));
        };
        if let Err((name, message)) = app.rotation_kept() {
            return Err(failure(&name, message));
        }
        if app.node.down.is_none() && app.node.live.len() != 1 {
            return Err(failure("node-one-live-session", format!("the node stand-in holds sessions {:?} open", app.node.live)));
        }
        // What the record still owes is still in it.
        let queued: Vec<String> = row.queued.iter().map(|m| m.id.clone()).collect();
        for (name, session) in app.ledger.open_keys() {
            if name.starts_with('m') {
                let there = queued.iter().any(|id| app.messages.known(id).as_deref() == Some(name.as_str()));
                if !there {
                    return Err(failure("obligations-conserved", format!("{name} left the queue but no turn took it")));
                }
            } else if name.starts_with('a') {
                let Some((ask, _)) = app.owed.iter().find(|(ask, s)| app.asks.known(ask).as_deref() == Some(name.as_str()) && *s == session) else {
                    return Err(failure("obligations-conserved", format!("{name}@{session} is owed by no session")));
                };
                let state = ask_row(&app.rec, ask).map(|a| a.state);
                if state != Some(AskState::Open) {
                    return Err(failure("obligations-conserved", format!("{name} is {state:?} in the record, and the thread was never told")));
                }
            }
        }
        for (ask, _) in &app.owed {
            if ask_row(&app.rec, ask).is_none_or(|row| row.state != AskState::Open) {
                return Err(failure("obligations-conserved", format!("{} is settled in the record and still owed", app.asks.known(ask).unwrap_or_default())));
            }
        }
        Ok(())
    }
}
