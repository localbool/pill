//! `shim-drain`: a `pill-shim`'s event ring ([`Ring`], the very one its
//! server streams from) read by node generations that stop and start again
//! around a self-update, as `pill-node` reads it, and the shim protocol
//! read by a node a version ahead.
//!
//! Every turn is sent as the shim sends it (`Message`s, one JSON line each)
//! and read back as the node reads it ([`read_stream_line`]).
//!
//! The child writes small and large outputs (some past the ring's size, so
//! the ring drops what is oldest) and at last exits. Each node generation
//! does what `pill-node`'s `shims::run` does: it attaches from 0
//! (`Client::attach(0)`, a full replay; a node keeps no place on disk) and
//! reads what the shim streams to that connection (`stream_to`: its place
//! no later than the newest seq, then [`Ring::after`] a turn at a time, a
//! gap first when the ring dropped some). A generation may stop between two
//! turns or part way through one (the messages after it never read); the
//! next attaches from 0 again. The node's installer (`setup::Installer`)
//! takes events and gaps in order and ends at the exit.
//!
//! The test keeps, with an [`ObligationLedger`], every event each
//! generation owes: all the ring has made when it attaches (what the last
//! generation still owed is carried to it), and each one made while it
//! reads. Held:
//!
//! - a generation's stream covers every seq from 1 in order, each once, as
//!   an event or inside a gap: none skipped unsaid (`shim-no-silent-loss`),
//!   none twice (`obligation-resolved-once`);
//! - the exit comes last and once in a generation (`shim-exit-last-once`),
//!   and is delivered, never lost to a gap (`shim-exit-delivered`); once a
//!   generation has it, nothing is still owed (`obligations-conserved`);
//! - a node a version ahead is understood where the protocol can (an
//!   `attach` with a field it adds) and refused cleanly where it cannot
//!   (an op it does not know), never misread as another; a shim a version
//!   ahead (a node rolled back while the shim the newer release started
//!   still runs) is read on (`read_stream_line`, as `Attached::next` reads
//!   it): a field it adds is taken, a message it does not know passed
//!   over, an event of a kind it does not know said as a gap of its seq,
//!   and only a line that is not the protocol refused
//!   (`shim-skew-refused-cleanly`);
//! - a later shim's stream (each turn's messages, with the messages it
//!   adds between them and some of its events of a kind this build does
//!   not know) never ends a generation: every line goes through the real
//!   reader, and the generation reads on to the exit
//!   (`shim-later-frame-passed-over`), with the ledger's rules above.
//!
//! Planted bug `reattach-skips-replay`: a generation attaches from the last
//! seq the generation before it read, not from 0, so what that one read and
//! the new node never saw (its installer's output so far) is never
//! replayed.

use pill_shim::proto::{read_stream_line, Message, Request};
use pill_shim::ring::Ring;
use pill_shim::EventKind;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::fail;
use crate::sim::{ObligationLedger, Resolution, Violation};

pub const BUG: &str = "reattach-skips-replay";
const HOST: &str = "shim";
/// The ring's size: four small events, or one large one.
const RING_BYTES: usize = 4 * (64 + 64);
/// What the child writes at once: none, small, about the ring, past it.
const SIZES: [usize; 4] = [0, 48, 200, 700];
/// What `stream_to` asks the ring for in a turn.
const TURN: usize = 512;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Skew {
    /// `attach` with a field a later node adds.
    AttachWithMore,
    /// An op this shim does not know.
    UnknownOp,
    /// An event with a field a later shim adds, read by this node.
    EventWithMore,
    /// A message this node does not know, from a later shim.
    UnknownMessage,
    /// An event of a kind this node does not know, from a later shim.
    UnknownEventKind,
    /// A line that is not the protocol at all.
    NotProtocol,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum DrainAct {
    /// The child writes `SIZES[size]` bytes (to stderr when `err`).
    Out { size: usize, err: bool },
    /// The child exits: always the last event.
    Exit { code: i32 },
    /// A node generation attaches.
    Attach,
    /// One of the shim's turns for the attached node; the node reads all
    /// of it, or only the first `read` messages and stops. `later`: the
    /// shim is of a later release than the node.
    Stream {
        read: Option<usize>,
        #[serde(default)]
        later: bool,
    },
    /// The node stops between turns.
    Stop,
    Skew { skew: Skew },
}

/// A message the node read, as its installer takes it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Read {
    /// Lost: `unread`, an event of a later shim's this node cannot read
    /// (said as a gap of its seq), else dropped by the ring.
    Gap {
        from: u64,
        to: u64,
        #[serde(default)]
        unread: bool,
    },
    Event { seq: u64, exit: bool },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct DrainReply {
    /// The seq the ring gave a new event.
    pub pushed: Option<u64>,
    /// The generation now attached, if any; on `attach`, where its replay
    /// starts after.
    pub generation: Option<u32>,
    pub attached_from: Option<u64>,
    pub read: Vec<Read>,
    /// The node stopped part way through the turn.
    pub stopped_in_turn: bool,
    /// After the action: the ring's last and oldest seq.
    pub last_seq: u64,
    pub oldest_seq: u64,
    /// How a skewed frame read: `attach:<from_seq>`, `event:<seq>`,
    /// `gap:<seq>`, `passed-over`, `refused`, or another reading.
    pub skew: Option<String>,
    /// A later shim's lines the node passed over this turn, events it said
    /// as a gap of their seq, and why its stream ended, if a line did.
    pub passed_over: u32,
    pub unknown_events: u32,
    pub stream_broke: Option<String>,
}

pub struct DrainApp {
    ring: Ring,
    exited: bool,
    generation: u32,
    /// The attached connection's place, as `stream_to` keeps it.
    cursor: Option<u64>,
    /// The last seq any generation read (what the planted bug resumes
    /// from).
    last_read: u64,
    bug: bool,
}

impl DrainApp {
    fn apply(&mut self, action: DrainAct) -> DrainReply {
        let mut reply = DrainReply::default();
        match action {
            DrainAct::Out { size, err } => {
                if !self.exited {
                    let kind = if err { EventKind::Err } else { EventKind::Out };
                    reply.pushed = Some(self.ring.push(kind, vec![b'x'; SIZES[size]], 0, None, None));
                }
            }
            DrainAct::Exit { code } => {
                if !self.exited {
                    self.exited = true;
                    reply.pushed = Some(self.ring.push(EventKind::Exit, Vec::new(), 0, Some(code), None));
                }
            }
            DrainAct::Attach => {
                if self.cursor.is_none() {
                    self.generation += 1;
                    let from_seq = if self.bug { self.last_read } else { 0 };
                    // `stream_to`: the place no later than the newest seq.
                    let cursor = from_seq.min(self.ring.last_seq());
                    self.cursor = Some(cursor);
                    reply.attached_from = Some(cursor);
                }
            }
            DrainAct::Stream { read, later } => {
                if let Some(cursor) = self.cursor {
                    // One turn of `stream_to`: what came after the place, a
                    // gap first, the place moved past all of it; each
                    // message a JSON line, as the shim writes it. A later
                    // shim says one of its own after each, and some of its
                    // events are of a kind of its own.
                    let (gap, events) = self.ring.after(cursor, TURN);
                    let mut lines = Vec::new();
                    let mut next = cursor;
                    if let Some((from, to)) = gap {
                        lines.push(json!(Message::Gap { lost_from: from, lost_to: to }));
                        next = to;
                    }
                    for e in &events {
                        let mut line = json!(Message::Event(e.event()));
                        if later && e.kind != EventKind::Exit && e.seq % 3 == 0 {
                            line["kind"] = json!("progress");
                            line["percent"] = json!(50);
                        }
                        lines.push(line);
                        if later {
                            lines.push(json!({ "type": "resync", "from_seq": e.seq, "window": 64 }));
                        }
                        next = e.seq;
                    }
                    self.cursor = Some(next);
                    // The node reads them, as `Attached::next` does.
                    let mut turn = Vec::new();
                    for line in &lines {
                        match read_stream_line(&line.to_string()) {
                            Ok(Some(Message::Gap { lost_from, lost_to })) => {
                                let unread = line["type"] == "event";
                                if unread {
                                    reply.unknown_events += 1;
                                }
                                turn.push(Read::Gap { from: lost_from, to: lost_to, unread });
                            }
                            Ok(Some(Message::Event(e))) => turn.push(Read::Event { seq: e.seq, exit: e.kind == EventKind::Exit }),
                            Ok(Some(other)) => {
                                reply.stream_broke = Some(format!("{other:?} in the middle of the stream"));
                                break;
                            }
                            Ok(None) => reply.passed_over += 1,
                            Err(err) => {
                                reply.stream_broke = Some(err);
                                break;
                            }
                        }
                    }
                    if reply.stream_broke.is_some() {
                        self.cursor = None;
                    }
                    if let Some(n) = read {
                        if n < turn.len() {
                            turn.truncate(n);
                            reply.stopped_in_turn = true;
                            self.cursor = None;
                        }
                    }
                    for r in &turn {
                        match r {
                            Read::Gap { to, .. } => self.last_read = self.last_read.max(*to),
                            Read::Event { seq, .. } => self.last_read = self.last_read.max(*seq),
                        }
                    }
                    reply.read = turn;
                }
            }
            DrainAct::Stop => self.cursor = None,
            DrainAct::Skew { skew } => {
                let read = match skew {
                    Skew::AttachWithMore => serde_json::from_str::<Request>(r#"{"op":"attach","from_seq":7,"window":64}"#).map(|r| match r {
                        Request::Attach { from_seq } => format!("attach:{from_seq}"),
                        other => format!("misread:{other:?}"),
                    }),
                    Skew::UnknownOp => serde_json::from_str::<Request>(r#"{"op":"attach_resumable","from_seq":7,"token":"t"}"#).map(|r| format!("misread:{r:?}")),
                    Skew::EventWithMore => Ok(stream_reading(r#"{"type":"event","seq":9,"kind":"out","data_b64":"aGk=","at_ms":1,"lane":"x"}"#)),
                    Skew::UnknownMessage => Ok(stream_reading(r#"{"type":"resync","from_seq":3}"#)),
                    Skew::UnknownEventKind => Ok(stream_reading(r#"{"type":"event","seq":12,"kind":"progress","percent":50,"at_ms":1}"#)),
                    Skew::NotProtocol => Ok(stream_reading("hello from another program")),
                };
                reply.skew = Some(read.unwrap_or_else(|_: serde_json::Error| "refused".into()));
            }
        }
        reply.generation = self.cursor.map(|_| self.generation);
        reply.last_seq = self.ring.last_seq();
        reply.oldest_seq = self.ring.oldest_seq();
        reply
    }
}

/// How the node's stream reader takes one line of a shim's.
fn stream_reading(line: &str) -> String {
    match read_stream_line(line) {
        Ok(Some(Message::Event(e))) => format!("event:{}", e.seq),
        Ok(Some(Message::Gap { lost_from, lost_to })) if lost_from == lost_to => format!("gap:{lost_from}"),
        Ok(Some(other)) => format!("misread:{other:?}"),
        Ok(None) => "passed-over".into(),
        Err(_) => "refused".into(),
    }
}

pub struct DrainHost;

impl Host for DrainHost {
    type App = DrainApp;
    type Action = DrainAct;
    type Reply = DrainReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<DrainApp, Failure> {
        Ok(DrainApp { ring: Ring::new(RING_BYTES), exited: false, generation: 0, cursor: None, last_read: 0, bug: ctx.bug.as_deref() == Some(BUG) })
    }

    fn act(&self, app: &mut DrainApp, action: DrainAct, _ctx: &HostCtx) -> Result<DrainReply, Failure> {
        Ok(app.apply(action))
    }

    fn observe(&self, app: &DrainApp, _ctx: &HostCtx) -> Option<Value> {
        Some(json!({ "last": app.ring.last_seq(), "oldest": app.ring.oldest_seq(), "bytes": app.ring.bytes(), "generation": app.generation, "cursor": app.cursor, "exited": app.exited }))
    }
}

/// The node's side, as the test keeps it.
#[derive(Clone, Debug, Serialize)]
pub struct NodeLedger {
    /// What each generation owes: `(generation, seq)`.
    owed: ObligationLedger<(u32, u64)>,
    /// The generation attached, and the last seq its stream covered.
    attached: Option<u32>,
    covered: u64,
    /// Seqs the ring has made.
    made: u64,
    exit_seq: Option<u64>,
    exited: bool,
    /// The attached generation has read the exit.
    exit_read: bool,
    /// Seqs some generation before the attached one read.
    read_before: u64,
    /// A generation read the exit: nothing more comes.
    done: bool,
    reached: Vec<(usize, &'static str)>,
}

impl Default for NodeLedger {
    fn default() -> Self {
        NodeLedger { owed: ObligationLedger::new(), attached: None, covered: 0, made: 0, exit_seq: None, exited: false, exit_read: false, read_before: 0, done: false, reached: Vec::new() }
    }
}

/// Each label, with its `cover:` floor (%): `tear-cover-calibrate.mjs`'s
/// over seeds 1..12, held on 13..24 (TEAR-W7 Step 4; again in FU1, with a
/// later shim's turns). `replayed-after-stop` (3.5-12% a seed) is too rare
/// to hold a share: it is held to one trial in 200 (`0`), which every seed
/// passes many times over.
const REACHED: [(&str, f64); 7] = [
    ("gap-said", 59.0),
    ("replayed-after-stop", 0.0),
    ("stopped-in-turn", 23.0),
    ("gap-after-events", 4.0),
    ("exit-read", 46.0),
    ("later-frames-passed-over", 30.0),
    ("unknown-event-said-as-gap", 9.0),
];

pub struct DrainTest;

impl Test for DrainTest {
    type State = NodeLedger;
    type Action = DrainAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "shim-drain".to_owned(),
            description: Some("A pill-shim's event ring read by node generations that each attach from 0, as pill-node does, around a self-update: every event replayed in order or said lost, the exit last and once; a node a version ahead refused cleanly".to_owned()),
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
        Hosts::new().host(HOST, DrainHost)
    }

    fn state(&self) -> NodeLedger {
        NodeLedger::default()
    }

    fn choices(&self, w: &World<'_, NodeLedger>) -> Vec<Choice<DrainAct>> {
        let s = &w.state;
        if s.done {
            return Vec::new();
        }
        let mut choices = Vec::new();
        if !s.exited {
            for size in 0..SIZES.len() {
                choices.push(Choice::exact(DrainAct::Out { size, err: size == 1 }).weight(3));
            }
            choices.push(Choice::exact(DrainAct::Exit { code: 0 }).weight(if s.made > 4 { 3 } else { 1 }));
        }
        if s.attached.is_none() {
            choices.push(Choice::exact(DrainAct::Attach).weight(4));
        } else {
            choices.push(Choice::exact(DrainAct::Stream { read: None, later: false }).weight(if s.exited { 8 } else { 4 }));
            choices.push(Choice::exact(DrainAct::Stream { read: None, later: true }).weight(if s.exited { 4 } else { 2 }));
            for read in [0, 1, 2] {
                choices.push(Choice::exact(DrainAct::Stream { read: Some(read), later: false }));
            }
            choices.push(Choice::exact(DrainAct::Stream { read: Some(1), later: true }));
            choices.push(Choice::exact(DrainAct::Stop));
        }
        for skew in [Skew::AttachWithMore, Skew::UnknownOp, Skew::EventWithMore, Skew::UnknownMessage, Skew::UnknownEventKind, Skew::NotProtocol] {
            choices.push(Choice::exact(DrainAct::Skew { skew }));
        }
        choices
    }

    fn act(&self, w: &mut World<'_, NodeLedger>, action: DrainAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, NodeLedger>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: DrainAct = sent.decode()?;
        let r: DrainReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        if let Some(seq) = r.pushed {
            s.made = seq;
            if let DrainAct::Exit { .. } = action {
                s.exit_seq = Some(seq);
                s.exited = true;
            }
            if let Some(g) = s.attached {
                s.owed.open((g, seq), "event").map_err(|v| v.failure())?;
            }
        }
        if let (Some(_), Some(g)) = (r.attached_from, r.generation) {
            // A new generation owes everything made so far: what the one
            // before still owed is carried to it, the rest opened anew.
            for seq in 1..=s.made {
                let before = (g - 1, seq);
                if g > 1 && s.owed.resolution(&before).is_none() && s.owed.open_keys().contains(&before) {
                    s.owed.carry(before, (g, seq)).map_err(|v| v.failure())?;
                } else {
                    s.owed.open((g, seq), "event").map_err(|v| v.failure())?;
                }
            }
            s.attached = Some(g);
            s.covered = 0;
            s.exit_read = false;
        }
        if let DrainAct::Stream { .. } = action {
            let Some(g) = s.attached else {
                return Ok(());
            };
            if let Some(why) = &r.stream_broke {
                return fail("shim-later-frame-passed-over", format!("generation {g}'s stream ended on a later shim's line: {why}"));
            }
            if r.passed_over > 0 {
                s.reached.push((step, "later-frames-passed-over"));
            }
            if r.unknown_events > 0 {
                s.reached.push((step, "unknown-event-said-as-gap"));
            }
            let mut events_this_turn = false;
            for read in &r.read {
                if s.exit_read {
                    return fail("shim-exit-last-once", format!("generation {g} read {read:?} after the exit"));
                }
                match *read {
                    Read::Gap { from, to, unread } => {
                        if from != s.covered + 1 || to < from {
                            return fail("shim-no-silent-loss", format!("generation {g} has up to {} and is told {from}..={to} were lost", s.covered));
                        }
                        if s.exit_seq.is_some_and(|exit| (from..=to).contains(&exit)) {
                            return fail("shim-exit-delivered", format!("generation {g} was told the exit was lost ({from}..={to})"));
                        }
                        for seq in from..=to {
                            s.owed.resolve((g, seq), Resolution::Voided).map_err(|v| v.failure())?;
                        }
                        // Dropped by the ring while this generation was
                        // reading, not before it attached (an event it could
                        // not read is no drop).
                        if !unread && (events_this_turn || s.covered > 0) {
                            s.reached.push((step, "gap-after-events"));
                        }
                        s.covered = to;
                        s.reached.push((step, "gap-said"));
                    }
                    Read::Event { seq, exit } => {
                        if seq != s.covered + 1 {
                            return fail("shim-no-silent-loss", format!("generation {g} has up to {} and is given {seq}: {}..{seq} went unsaid", s.covered, s.covered + 1));
                        }
                        s.owed.resolve((g, seq), Resolution::Completed).map_err(|v| v.failure())?;
                        s.covered = seq;
                        events_this_turn = true;
                        if seq <= s.read_before {
                            s.reached.push((step, "replayed-after-stop"));
                        }
                        if exit {
                            if Some(seq) != s.exit_seq {
                                return fail("shim-exit-last-once", format!("generation {g} read an exit at {seq}; the child's was {:?}", s.exit_seq));
                            }
                            s.exit_read = true;
                        }
                    }
                }
            }
            if r.stopped_in_turn {
                s.reached.push((step, "stopped-in-turn"));
            }
            if s.exit_read {
                s.done = true;
                s.reached.push((step, "exit-read"));
                s.owed.assert_quiescent().map_err(|v| v.failure())?;
            }
        }
        // A generation that stopped: what it read was read before the next.
        if r.generation.is_none() {
            if s.attached.is_some() {
                s.read_before = s.read_before.max(s.covered);
            }
            s.attached = None;
        }
        if let Some(skew) = &r.skew {
            let want = match action {
                DrainAct::Skew { skew: Skew::AttachWithMore } => "attach:7",
                DrainAct::Skew { skew: Skew::EventWithMore } => "event:9",
                DrainAct::Skew { skew: Skew::UnknownMessage } => "passed-over",
                DrainAct::Skew { skew: Skew::UnknownEventKind } => "gap:12",
                _ => "refused",
            };
            if skew != want {
                return fail("shim-skew-refused-cleanly", format!("{action:?} read as {skew}, want {want}"));
            }
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, NodeLedger>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}
