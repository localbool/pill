//! `sync-feed`: the hub's feed to clients, run for real. `pill_sync::Feed`
//! is started over the real record (`pill_record::SqliteStore`, filled by
//! its own commands) behind the four traits the hub implements (`Rows`,
//! `Pieces`, `Devices`, `Commands`), and each client is served by
//! `Feed::serve` over an in-memory WebSocket (`tokio::io::duplex`: no
//! socket, no port), all on one current-thread Tokio runtime per trial
//! whose clock moves only when every task waits (`start_paused`).
//!
//! Three clients (two devices of the owner, one of another member) dial
//! in with a hello, take a catch-up, open and close threads, stop reading
//! for a while (a slow consumer whose line fills: its live batches and
//! pieces are dropped, it is marked behind, and it is caught up once it
//! reads again), drop the line and dial again with what they hold (or with
//! revisions the record never reached), and lose their device (revoked:
//! `Feed::revoke`). Meanwhile the member files and closes items, starts,
//! renames, archives and removes threads, transcript pieces arrive (one at
//! a time, in bursts past what a listener's line holds, so the feed's tail
//! of a thread fills the gap from the store, and blocks taken back), and
//! the hub sends frames for one member alone (`Feed::to_member`).
//!
//! After each step every client that reads is read until the feed has
//! answered all it sent (a ping and its pong) and its copy is at the
//! record's revision, then held to:
//!
//! - its rows are exactly the record's at that revision, every frame kept
//!   the protocol's rules (no batch inside a catch-up, each batch from the
//!   revision the last ended at), and the tail of each thread it has open
//!   runs with no gap from its first piece to the store's last, with the
//!   store's text, a block taken back drawn by neither
//!   (`sync-feed-converges`);
//! - a client that reads gets there while another does not read at all,
//!   and a client that stopped reading gets there once it reads again
//!   (`sync-feed-slow-consumer-recovers`);
//! - a frame for one member reaches that member's devices alone, never a
//!   revoked device, and every line of that member open and read reads
//!   it; revoking a device cuts exactly its open line, which is sent its
//!   goodbye and ends within the settle and gets nothing more, nor does
//!   its next dial ([`TaintOracle`]: `sync-feed-sight-noninterference`).
//!   A line ends only that way or by the client hanging up: a feed that
//!   refuses a good hello, or drops a live line, fails
//!   `sync-feed-converges`.
//!
//! Sight here is the feed's, not the record's compartments: `pill_sync`
//! applies no compartment walls (every paired device mirrors the whole
//! record; `Feed::to_member` filters frames by member, `Feed::revoke`
//! cuts a device). Sealed compartments' walls are held elsewhere:
//! `compartment-sight`, `files-walls` and the hub's
//! `crates/hub/tests/files_walls_revocation.rs`. A "sealed" frame here is
//! one sent to one member alone.
//!
//! The slow-consumer path proper (a line's queue overflows, its backlog is
//! dropped, it reads `behind` and one catch-up) is shown by this file's
//! unit test; the trials' `slow-resumed-behind` label counts what the
//! model knows (a client resumed after missing three changes or more),
//! not whether the feed had to drop anything.
//!
//! Every check runs host side, on what the clients read; replies carry
//! only what the trial decided (so `--replay --twice` compares what does
//! not depend on how the runtime interleaved its tasks). The feed reads
//! `std::time::Instant` and, for warm threads, the wall clock
//! (`warm.rs`): the warm set is off here (`Warmth::most` 0), and the
//! times that would end a line on the wall clock (`silent_most`,
//! `ping_every`) are past any trial. The pump paces its batches by
//! `std::time::Instant` too (`sync/src/feed.rs`, the batch deadline):
//! while the paused clock trails real time, a paced batch moves it to a
//! deadline taken from real time, so which lines hit `stall` and read
//! `behind` can differ between two runs of one seed. What the checks hold
//! does not depend on that, but a failing token may replay through
//! another interleaving to the same failure, or (rarely) past it.
//!
//! Planted bug `since-skips-first`: the hub's `Rows::since` leaves out the
//! first change after the revision it is asked from, so the feed's copy,
//! and every client's, misses it.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use pill_proto::client::{ClientFrame, CloseThread, FeedFrame, Have, Hello, OpenThread, Piece, Ping};
use pill_proto::notifications::NotifyDismiss;
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{ActionDetail, EntryFrame};
use pill_proto::*;
use pill_record::RecordStore;
use pill_sync::codec::{decode, encode, Packing};
use pill_sync::{Commands, Config, Devices, Feed, Fut, Listening, Needs, Pieces, Rows, Since, Warmth, Who, Whole};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};
use tokio::io::DuplexStream;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::sim::TaintOracle;
use crate::world::{made, new_thread, Rec, START};

pub const BUG: &str = "since-skips-first";
const HOST: &str = "hub";
/// The clients: the owner's two devices, then another member's.
const CLIENTS: usize = 3;
const TOKENS: [&str; CLIENTS] = ["owner-a", "owner-b", "other-a"];
/// The threads that carry transcripts, made with the scene.
const TALKING: usize = 3;
const ITEMS_MOST: usize = 5;
const EXTRA_THREADS_MOST: usize = 3;
/// What one end of an in-memory line holds before a writer waits: small,
/// so a client that stops reading fills it at once.
const LINE_BYTES: usize = 2048;
/// How many pieces a listener's line holds before the store lets it go.
const LISTENER_ROOM: usize = 4;
/// A burst of pieces: past a listener's room.
const BURST: u64 = 7;
/// How long (the trial's clock) a client is read before it is taken to be
/// stuck, and how long time passes on `Pass`.
const SETTLE: Duration = Duration::from_secs(20);
const PASS: Duration = Duration::from_secs(30);
const FRAME_MOST: usize = 64 << 20;
/// The other member: paired by token, never in the record (the feed names
/// a line's member by what `Devices::who` says).
const OTHER: &str = "mem_01JD0000000000000000000002";

fn scene<E: std::fmt::Display>(what: &'static str) -> impl Fn(E) -> Failure {
    move |e| Failure::assert("scene", format!("{what}: {e}"))
}

// ---------------------------------------------------------------------------
// The hub's side: the record, its pieces and its devices

struct Shared {
    rec: Mutex<Rec>,
    rev: watch::Sender<Revision>,
    bug: bool,
}

/// The real record behind `Rows` and `Commands`, as `hub/src/clients.rs`
/// puts it: whole reads and changes since a revision, and a watch the
/// record's revision moves on.
#[derive(Clone)]
struct Record(Arc<Shared>);

impl Record {
    fn new(rec: Rec, bug: bool) -> Record {
        let rev = rec.store.revision();
        Record(Arc::new(Shared { rec: Mutex::new(rec), rev: watch::channel(rev).0, bug }))
    }

    fn rec(&self) -> std::sync::MutexGuard<'_, Rec> {
        self.0.rec.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn moved(&self) {
        let rev = self.rec().store.revision();
        self.0.rev.send_if_modified(|at| std::mem::replace(at, rev) != rev);
    }

    /// A command of the member's, applied and told.
    fn send(&self, command: Command) -> Result<Applied, Rejected> {
        let applied = {
            let mut rec = self.rec();
            let actor = rec.member();
            rec.send(actor, command)
        };
        self.moved();
        applied
    }

    fn revision(&self) -> Revision {
        self.rec().store.revision()
    }

    /// Every row a client holds, by its key, and the revision it is of.
    fn copy(&self) -> Result<(Revision, BTreeMap<String, AnyRow>), Failure> {
        let rec = self.rec();
        let mut rows = BTreeMap::new();
        for collection in SyncCollection::ALL {
            for change in rec.store.changes_since(collection, Revision::ZERO).map_err(scene("the record's rows"))? {
                if let Change::Put { row } = change {
                    rows.insert(row.row_ref().to_string(), row);
                }
            }
        }
        Ok((rec.store.revision(), rows))
    }
}

impl Rows for Record {
    fn whole(&self, collections: Vec<SyncCollection>) -> Fut<'_, Result<Whole, String>> {
        Box::pin(async move {
            let rec = self.rec();
            let mut rows = Vec::new();
            for collection in collections {
                for change in rec.store.changes_since(collection, Revision::ZERO).map_err(|e| e.to_string())? {
                    if let Change::Put { row } = change {
                        rows.push(row);
                    }
                }
            }
            Ok(Whole { rev: rec.store.revision(), rows })
        })
    }

    fn since(&self, collections: Vec<SyncCollection>, rev: Revision) -> Fut<'_, Result<Since, String>> {
        Box::pin(async move {
            let rec = self.rec();
            // The planted bug: one revision too far.
            let from = if self.0.bug { Revision(rev.0 + 1) } else { rev };
            let mut changes = Vec::new();
            for collection in collections {
                changes.extend(rec.store.changes_since(collection, from).map_err(|e| e.to_string())?);
            }
            Ok(Since::Changes { rev: rec.store.revision(), changes })
        })
    }

    fn follow(&self) -> watch::Receiver<Revision> {
        self.0.rev.subscribe()
    }

    fn closed_items(&self, project: ProjectId, since: Revision) -> Fut<'_, Result<Whole, String>> {
        Box::pin(async move {
            let rec = self.rec();
            let items = rec.store.closed_items(&project, since).map_err(|e| e.to_string())?;
            Ok(Whole { rev: rec.store.revision(), rows: items.into_iter().map(AnyRow::Item).collect() })
        })
    }
}

impl Commands for Record {
    fn apply(&self, command: Envelope) -> Fut<'_, Result<Applied, Rejected>> {
        Box::pin(async move {
            let applied = {
                let mut rec = self.rec();
                let now = rec.now;
                rec.now += 1;
                rec.store.apply(&command, now)
            };
            self.moved();
            applied
        })
    }
}

#[derive(Default)]
struct Talk {
    all: Vec<Arc<EntryFrame>>,
    listeners: Vec<mpsc::Sender<Arc<EntryFrame>>>,
}

/// The transcripts behind `Pieces`, kept as the hub's store keeps them: a
/// piece that takes a block back rewrites that block's text as taken back.
#[derive(Clone, Default)]
struct Store(Arc<Mutex<BTreeMap<ThreadId, Talk>>>);

impl Store {
    fn talk(&self) -> std::sync::MutexGuard<'_, BTreeMap<ThreadId, Talk>> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn last(&self, thread: &ThreadId) -> u64 {
        self.talk().get(thread).map_or(0, |t| t.all.len() as u64)
    }

    /// The next piece of `thread`: text of `block`, or (`retract`) the
    /// piece that takes `block` back.
    fn arrive(&self, thread: &ThreadId, block: u64, text: Option<String>) {
        let mut talk = self.talk();
        let t = talk.entry(thread.clone()).or_default();
        let seq = t.all.len() as u64 + 1;
        let retract = text.is_none();
        if retract {
            for held in t.all.iter_mut() {
                if held.block == block && held.turn.is_none() && matches!(held.entry, Some(EntryBody::Text { .. })) {
                    *held = Arc::new(EntryFrame { entry: None, open: false, retract: true, ..(**held).clone() });
                }
            }
        }
        let piece = Arc::new(EntryFrame {
            thread: thread.clone(),
            seq,
            at: START + seq as Millis,
            block,
            open: !retract,
            entry: text.map(|text| EntryBody::Text { text }),
            detail: None,
            turn: None,
            ask: None,
            retract,
        });
        t.all.push(piece.clone());
        // A listener with no room is let go, as the trait says.
        t.listeners.retain(|l| l.try_send(piece.clone()).is_ok());
    }

    /// The text of the pieces numbered above `after` up to `upto`.
    fn text(&self, thread: &ThreadId, after: u64, upto: u64) -> String {
        let talk = self.talk();
        talk.get(thread)
            .map(|t| {
                t.all.iter().filter(|p| p.seq > after && p.seq <= upto).filter_map(|p| match &p.entry {
                    Some(EntryBody::Text { text }) => Some(text.as_str()),
                    _ => None,
                })
                .collect()
            })
            .unwrap_or_default()
    }
}

impl Pieces for Store {
    fn after(&self, thread: ThreadId, after: u64, limit: usize) -> Fut<'_, Result<Vec<EntryFrame>, String>> {
        Box::pin(async move {
            if i64::try_from(after).is_err() {
                return Err(format!("piece number {after} is past what a store holds"));
            }
            let talk = self.talk();
            Ok(talk.get(&thread).map(|t| t.all.iter().filter(|p| p.seq > after).take(limit).map(|p| (**p).clone()).collect()).unwrap_or_default())
        })
    }

    fn before(&self, thread: ThreadId, before: u64, limit: usize) -> Fut<'_, Result<Vec<EntryFrame>, String>> {
        Box::pin(async move {
            let talk = self.talk();
            let below: Vec<EntryFrame> = talk.get(&thread).map(|t| t.all.iter().filter(|p| p.seq < before).map(|p| (**p).clone()).collect()).unwrap_or_default();
            let skip = below.len().saturating_sub(limit);
            Ok(below[skip..].to_vec())
        })
    }

    fn detail(&self, _thread: ThreadId, _seq: u64) -> Fut<'_, Result<Option<ActionDetail>, String>> {
        Box::pin(async { Ok(None) })
    }

    fn live(&self, thread: &ThreadId) -> Listening {
        let (tx, rx) = mpsc::channel(LISTENER_ROOM);
        let mut talk = self.talk();
        let t = talk.entry(thread.clone()).or_default();
        t.listeners.push(tx);
        Listening { last: t.all.len() as u64, pieces: rx, rewrites: Default::default() }
    }
}

/// Paired tokens, as the hub's devices are.
#[derive(Clone, Default)]
struct Tokens(Arc<Mutex<BTreeMap<String, MemberId>>>);

fn device(token: &str) -> String {
    format!("dev_{token}")
}

impl Devices for Tokens {
    fn who(&self, token: String) -> Fut<'_, Result<Option<Who>, String>> {
        Box::pin(async move {
            let known = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            Ok(known.get(&token).map(|member| Who { member: member.clone(), device: Some(device(&token)) }))
        })
    }
}

// ---------------------------------------------------------------------------
// A client

#[derive(Clone, Debug, Default)]
struct Tail {
    after: u64,
    last: u64,
    pieces: Vec<Piece>,
    live: bool,
}

impl Tail {
    fn whole(&self) -> bool {
        let mut at = self.after;
        for piece in &self.pieces {
            if piece.first() != at + 1 || piece.seq < piece.first() {
                return false;
            }
            at = piece.seq;
        }
        at == self.last
    }

    fn text(&self) -> String {
        self.pieces
            .iter()
            .filter_map(|p| match &p.entry {
                Some(EntryBody::Text { text }) => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    /// A piece that takes `block` back: what is held of it is drawn no more.
    fn take_back(&mut self, block: u64) {
        for p in self.pieces.iter_mut().filter(|p| p.block == block && p.turn.is_none()) {
            if matches!(p.entry, Some(EntryBody::Text { .. })) {
                p.entry = None;
                p.retract = true;
            }
        }
    }
}

/// A client as an app is one: it keeps its own copy and notes every rule
/// of the frames it sees broken. Never put in a snapshot (its rows carry
/// the record's random ids).
struct Client {
    token: &'static str,
    member: MemberId,
    socket: Option<WebSocketStream<DuplexStream>>,
    welcomed: bool,
    rows: BTreeMap<String, AnyRow>,
    have: Have,
    rev: Revision,
    catching: bool,
    tails: BTreeMap<ThreadId, Tail>,
    open: BTreeSet<ThreadId>,
    pongs: BTreeSet<u64>,
    pings: u64,
    bye: bool,
    closed: bool,
    /// Rows or pieces read after its line said goodbye, or before it was
    /// welcomed.
    unwelcome: usize,
    /// The frames for one member it read, by their id.
    sealed: Vec<u32>,
    broken: Vec<String>,
    /// It is not read (a slow consumer).
    slow: bool,
    /// Its device was revoked: its lines end, its dials are refused.
    revoked: bool,
    /// Its line was dropped on its side (`Hang`): the only way a line of
    /// a device not revoked may end.
    hung: bool,
    /// Its device was revoked while its line was open: that line is owed
    /// a goodbye and its end within the settle.
    cut: bool,
    /// The `behind` frames it read (how many depends on how the runtime
    /// interleaved, so only the unit test reads it).
    #[cfg_attr(not(test), allow(dead_code))]
    behinds: usize,
    /// The frames for its member it must read this settle: sent while its
    /// line was open, welcomed and read.
    owed: Vec<u32>,
}

impl Client {
    fn new(token: &'static str, member: MemberId) -> Client {
        Client {
            token,
            member,
            socket: None,
            welcomed: false,
            rows: BTreeMap::new(),
            have: Have::default(),
            rev: Revision::ZERO,
            catching: true,
            tails: BTreeMap::new(),
            open: BTreeSet::new(),
            pongs: BTreeSet::new(),
            pings: 0,
            bye: false,
            closed: false,
            unwelcome: 0,
            sealed: Vec::new(),
            broken: Vec::new(),
            slow: false,
            revoked: false,
            hung: false,
            cut: false,
            behinds: 0,
            owed: Vec::new(),
        }
    }

    fn connected(&self) -> bool {
        self.socket.is_some() && !self.closed
    }

    async fn send(&mut self, frame: ClientFrame) {
        if let Some(socket) = self.socket.as_mut() {
            let message = encode(&frame, Packing::default());
            let _ = socket.send(Message::Binary(message.to_vec())).await;
        }
    }

    /// Reads one message and takes it in. False when none came within
    /// `within` or the line ended.
    async fn next(&mut self, within: Duration) -> bool {
        let Some(socket) = self.socket.as_mut() else { return false };
        let message = match tokio::time::timeout(within, socket.next()).await {
            Ok(Some(Ok(message))) => message,
            Ok(Some(Err(_))) | Ok(None) => {
                self.closed = true;
                return false;
            }
            Err(_) => return false,
        };
        let bytes = match message {
            Message::Binary(bytes) => bytes,
            Message::Close(_) => {
                self.closed = true;
                return false;
            }
            _ => return true,
        };
        match decode::<FeedFrame>(&bytes, FRAME_MOST) {
            Ok(frame) => self.take(frame),
            Err(why) => self.broken.push(format!("a message did not read: {why}")),
        }
        true
    }

    fn take(&mut self, frame: FeedFrame) {
        let gated = matches!(frame, FeedFrame::Rows(_) | FeedFrame::Pieces(_) | FeedFrame::Piece(_) | FeedFrame::CaughtUp(_) | FeedFrame::NotifyDismiss(_));
        if gated && (self.bye || !self.welcomed) {
            self.unwelcome += 1;
        }
        match frame {
            FeedFrame::Welcome(welcome) => {
                if welcome.member != self.member {
                    self.broken.push("welcomed as another member".to_owned());
                }
                self.welcomed = true;
            }
            FeedFrame::Rows(rows) => match (rows.from, rows.to) {
                (Some(from), Some(to)) => {
                    if self.catching {
                        self.broken.push("a batch came in the middle of a catch-up".to_owned());
                    }
                    if from != self.rev {
                        self.broken.push("a batch did not start where the copy was".to_owned());
                    }
                    if to < from || !rows.reset.is_empty() {
                        self.broken.push("a batch ran backwards or emptied a collection".to_owned());
                    }
                    self.apply(&rows.reset, &rows.changes);
                    self.rev = to;
                    self.have = Have::all(to);
                }
                (None, None) => {
                    if !self.catching {
                        self.broken.push("part of a catch-up came outside one".to_owned());
                    }
                    for collection in &rows.reset {
                        self.have.set(*collection, Revision::ZERO);
                    }
                    self.apply(&rows.reset, &rows.changes);
                }
                _ => self.broken.push("a rows frame with one end".to_owned()),
            },
            FeedFrame::CaughtUp(caught) => {
                if caught.part.is_none() {
                    self.rev = caught.rev;
                    self.have = Have::all(caught.rev);
                    self.catching = false;
                }
            }
            FeedFrame::Behind(_) => {
                self.catching = true;
                self.behinds += 1;
            }
            FeedFrame::Pieces(run) if run.req.is_none() => {
                // A run for a thread the client no longer has open (it
                // was on its way when the client closed it) is let go.
                if !self.open.contains(&run.thread) {
                    return;
                }
                let mut last = run.after;
                for piece in &run.pieces {
                    if piece.first() != last + 1 || piece.seq < piece.first() {
                        self.broken.push("a run of pieces has a gap".to_owned());
                    }
                    last = piece.seq;
                }
                let tail = self.tails.entry(run.thread.clone()).or_default();
                if run.after != tail.last {
                    tail.after = run.after;
                    tail.pieces.clear();
                }
                for piece in run.pieces {
                    if piece.retract && piece.block != 0 {
                        tail.take_back(piece.block);
                    }
                    tail.pieces.push(piece);
                }
                tail.last = last;
                tail.live = run.live;
            }
            FeedFrame::Piece(one) => {
                if !self.open.contains(&one.thread) {
                    return;
                }
                let tail = self.tails.entry(one.thread.clone()).or_default();
                // Until its run came, a piece of a thread just opened is
                // one from before (in flight), and let go.
                if !tail.live {
                    return;
                }
                if one.p.first() != tail.last + 1 || one.p.seq != tail.last + 1 {
                    self.broken.push("a live piece did not follow the last".to_owned());
                }
                if one.p.retract && one.p.block != 0 {
                    tail.take_back(one.p.block);
                }
                tail.last = one.p.seq;
                tail.pieces.push(one.p);
            }
            FeedFrame::Pong(Ping { n }) => {
                self.pongs.insert(n);
            }
            FeedFrame::Bye(_) => self.bye = true,
            FeedFrame::NotifyDismiss(NotifyDismiss { collapse_id, .. }) => {
                if let Some(n) = collapse_id.strip_prefix("sealed:").and_then(|n| n.parse().ok()) {
                    self.sealed.push(n);
                }
            }
            _ => {}
        }
    }

    fn apply(&mut self, reset: &[SyncCollection], changes: &[Change]) {
        for collection in reset {
            self.rows.retain(|_, row| !collection.kinds().contains(&row.kind()));
        }
        for change in changes {
            match change {
                Change::Put { row } => {
                    self.rows.insert(row.row_ref().to_string(), row.clone());
                }
                Change::Gone { row, .. } => {
                    self.rows.remove(&row.to_string());
                }
            }
        }
    }

    /// Whether the client is where the record and the store are.
    fn arrived(&self, rev: Revision, store: &Store, ping: u64) -> bool {
        self.closed
            || (self.welcomed && self.pongs.contains(&ping) && !self.catching && self.rev >= rev && self.open.iter().all(|t| self.tails.get(t).is_some_and(|tail| tail.live && tail.last >= store.last(t))))
    }
}

fn row_kind(key: &str) -> String {
    key.split(' ').next().unwrap_or("row").to_owned()
}

// ---------------------------------------------------------------------------
// The host

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum FeedAct {
    File,
    CloseItem { i: usize },
    Thread,
    Rename { t: usize },
    Archive { t: usize },
    Remove { t: usize },
    /// A piece of text arrives for talking thread `t`.
    Say { t: usize },
    /// Many at once, past a listener's room.
    Burst { t: usize },
    /// The block being written is taken back; the next starts.
    Retract { t: usize },
    Open { c: usize, t: usize },
    Close { c: usize, t: usize },
    /// Client `c` stops reading; and reads again.
    Slow { c: usize },
    Resume { c: usize },
    /// Its line drops.
    Hang { c: usize },
    /// It dials again with what it holds; with `future`, saying it has
    /// revisions the record never reached (another record's copy).
    Dial { c: usize, future: bool },
    /// Its device is revoked.
    Revoke { c: usize },
    /// A frame for member `m` alone (0 the owner, 1 the other).
    Notice { m: usize },
    /// Time passes.
    Pass,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct FeedReply {
    pub ok: bool,
}

pub struct FeedApp {
    rt: tokio::runtime::Runtime,
    feed: Feed,
    record: Record,
    store: Store,
    tokens: Tokens,
    outcome: OutcomeId,
    project: ProjectId,
    items: Vec<ItemId>,
    talking: Vec<ThreadId>,
    blocks: Vec<u64>,
    extra: Vec<ThreadId>,
    clients: Vec<Client>,
    oracle: TaintOracle<String, u32>,
    notices: u32,
    said: u64,
}

fn config() -> Config {
    let never = Duration::from_secs(1 << 30);
    Config {
        batch: Duration::from_millis(10),
        queue_frames: 8,
        queue_bytes: 8 * 1024,
        held_most: 8,
        stall: Duration::from_millis(50),
        dead: never,
        hello_within: never,
        ping_every: never,
        silent_most: never,
        screen_pieces: 12,
        screen_bytes: 4 * 1024,
        fill_wait: Duration::from_millis(5),
        warmth: Warmth { most: 0, asks: 0, hives: 0, opened: 0, busiest: 0, lately: Duration::from_secs(24 * 60 * 60) },
        warm_every: Duration::from_millis(100),
        choose_every: Duration::from_secs(1),
        ..Config::default()
    }
}

impl FeedApp {
    fn open(ctx: &HostCtx) -> Result<FeedApp, Failure> {
        let bug = ctx.bug.as_deref() == Some(BUG);
        let rt = tokio::runtime::Builder::new_current_thread().enable_time().start_paused(true).build().map_err(scene("a runtime"))?;
        let mut rec = Rec::new().map_err(|e| Failure::assert("scene", e))?;
        let project = rec.project("Feed").map_err(|e| Failure::assert("scene", e))?;
        let outcome = rec.outcome(&project, "Serve").map_err(|e| Failure::assert("scene", e))?;
        let mut talking = Vec::new();
        for n in 1..=TALKING {
            let actor = rec.member();
            let applied = rec.ok(actor, Command::ThreadCreate(new_thread(Some(&project), &format!("Talk {n}")))).map_err(|e| Failure::assert("scene", e))?;
            talking.push(made::<ThreadId>(&applied).map_err(|e| Failure::assert("scene", e))?);
        }
        let owner = rec.owner.clone();
        let other: MemberId = OTHER.parse().map_err(scene("the other member's id"))?;
        let record = Record::new(rec, bug);
        let store = Store::default();
        let tokens = Tokens::default();
        {
            let mut known = tokens.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            for (c, token) in TOKENS.iter().enumerate() {
                known.insert((*token).to_owned(), if c < 2 { owner.clone() } else { other.clone() });
            }
        }
        let needs = Needs { rows: Arc::new(record.clone()), pieces: Arc::new(store.clone()), devices: Arc::new(tokens.clone()), commands: Arc::new(record.clone()) };
        let feed = rt.block_on(Feed::start(config(), needs)).map_err(|e| Failure::assert("scene", format!("the feed did not start: {e}")))?;
        let clients = TOKENS.iter().enumerate().map(|(c, token)| Client::new(token, if c < 2 { owner.clone() } else { other.clone() })).collect();
        let mut app = FeedApp {
            rt,
            feed,
            record,
            store,
            tokens,
            outcome,
            project,
            items: Vec::new(),
            talking,
            blocks: vec![1; TALKING],
            extra: Vec::new(),
            clients,
            oracle: TaintOracle::new(),
            notices: 0,
            said: 0,
        };
        for c in 0..CLIENTS {
            app.dial(c, false);
        }
        app.settle(&BTreeSet::new())?;
        Ok(app)
    }

    /// Client `c` dials in: a hello with what it holds, then its open
    /// threads again.
    fn dial(&mut self, c: usize, future: bool) {
        let (near, far) = tokio::io::duplex(LINE_BYTES);
        let feed = self.feed.clone();
        let client = &mut self.clients[c];
        client.socket = None;
        client.closed = false;
        client.bye = false;
        client.welcomed = false;
        client.slow = false;
        client.hung = false;
        client.cut = false;
        client.owed.clear();
        client.catching = true;
        let mut have = client.have;
        if future {
            have = Have::all(Revision(client.rev.0 + 1_000));
        }
        // Every thread it has open, with the last piece it holds of it
        // (none yet for one opened while it was not reading).
        let tails: BTreeMap<ThreadId, u64> = client.open.iter().map(|t| (t.clone(), client.tails.get(t).map_or(0, |tail| tail.last))).collect();
        for tail in client.tails.values_mut() {
            tail.live = false;
        }
        let token = client.token;
        let open: Vec<(ThreadId, u64)> = tails.iter().map(|(t, last)| (t.clone(), *last)).collect();
        let socket = self.rt.block_on(async move {
            tokio::spawn(async move { feed.serve(far).await });
            tokio_tungstenite::client_async("ws://hub.test/", near).await.ok().map(|(socket, _)| socket)
        });
        let client = &mut self.clients[c];
        client.socket = socket;
        if client.socket.is_none() {
            client.closed = true;
            return;
        }
        let hello = Hello { token: token.to_owned(), have, tails, ..Hello::default() };
        self.rt.block_on(async {
            client.send(ClientFrame::Hello(hello)).await;
            for (thread, last) in open {
                client.send(ClientFrame::Open(OpenThread { thread, have: last })).await;
            }
        });
    }

    /// Reads every client that reads until it has arrived (or is stuck),
    /// then holds each to what it must hold. `resumed`: the clients that
    /// read again this step.
    fn settle(&mut self, resumed: &BTreeSet<usize>) -> Result<(), Failure> {
        let rev = self.record.revision();
        let store = self.store.clone();
        let reading: Vec<usize> = (0..CLIENTS).filter(|c| self.clients[*c].connected() && !self.clients[*c].slow).collect();
        let anyone_slow = (0..CLIENTS).any(|c| self.clients[c].connected() && self.clients[c].slow);
        let mut stuck = BTreeSet::new();
        let clients = &mut self.clients;
        self.rt.block_on(async {
            for c in &reading {
                let client = &mut clients[*c];
                client.pings += 1;
                let ping = client.pings;
                client.send(ClientFrame::Ping(Ping { n: ping })).await;
                let end = tokio::time::Instant::now() + SETTLE;
                while !client.arrived(rev, &store, ping) {
                    let left = end.saturating_duration_since(tokio::time::Instant::now());
                    if (left.is_zero() || !client.next(left).await) && (client.closed || tokio::time::Instant::now() >= end) {
                        break;
                    }
                }
                // A revoked device's dial is refused and its line ends; it
                // is never caught up.
                if !client.arrived(rev, &store, ping) && !client.revoked {
                    stuck.insert(*c);
                }
            }
            // Lines that ended are let go of by the feed.
            tokio::time::sleep(Duration::from_millis(20)).await;
        });
        for c in 0..CLIENTS {
            // Sight: what one member was sent reached only the devices
            // paired to that member when it was sent (a frame read before
            // a revoked line's goodbye was sent before the revocation).
            let sealed = std::mem::take(&mut self.clients[c].sealed);
            let owed = std::mem::take(&mut self.clients[c].owed);
            if let Some(n) = owed.iter().find(|n| !sealed.contains(n)) {
                return Err(Failure::assert("sync-feed-sight-noninterference", format!("c{} ({}): frame {n} for its member, sent while its line was open and read, never reached it", c + 1, self.clients[c].token)));
            }
            for n in &sealed {
                self.oracle
                    .check_delivery(n, &device(self.clients[c].token))
                    .map_err(|v| Failure::assert("sync-feed-sight-noninterference", format!("c{} ({}): {v}", c + 1, self.clients[c].token)))?;
            }
            self.hold(c, rev, stuck.contains(&c), resumed.contains(&c), anyone_slow)?;
        }
        Ok(())
    }

    fn hold(&self, c: usize, rev: Revision, stuck: bool, resumed: bool, anyone_slow: bool) -> Result<(), Failure> {
        let client = &self.clients[c];
        let who = format!("c{} ({})", c + 1, client.token);
        if client.unwelcome > 0 {
            return Err(Failure::assert("sync-feed-sight-noninterference", format!("{who} read {} rows, pieces or frames for its member after its line said goodbye or before it was welcomed", client.unwelcome)));
        }
        if client.revoked && client.welcomed && !client.bye && client.closed {
            return Err(Failure::assert("sync-feed-sight-noninterference", format!("{who}'s line ended without the goodbye its revoked device is owed")));
        }
        if client.cut && !(client.bye && client.closed) {
            return Err(Failure::assert("sync-feed-sight-noninterference", format!("{who}'s device was revoked while its line was open, and the line was not sent its goodbye and ended within the settle (goodbye {}, ended {})", client.bye, client.closed)));
        }
        // Only a revocation, or the client itself, ends a line: a feed
        // that refuses a good hello or drops a live line fails here.
        if client.closed && !client.revoked && !client.hung {
            return Err(Failure::assert("sync-feed-converges", format!("{who}'s line ended though its device was not revoked and it did not hang up (welcomed {}, goodbye {})", client.welcomed, client.bye)));
        }
        if client.revoked || client.closed || client.slow || client.socket.is_none() {
            return Ok(());
        }
        if !client.broken.is_empty() {
            return Err(Failure::assert("sync-feed-converges", format!("{who} saw the frames' rules broken: {:?}", client.broken)));
        }
        if stuck {
            let why = if resumed {
                "it stopped reading, then read again, and was never caught up".to_owned()
            } else if anyone_slow {
                "another client stopped reading, and this one was held up".to_owned()
            } else {
                String::new()
            };
            if !why.is_empty() {
                return Err(Failure::assert("sync-feed-slow-consumer-recovers", format!("{who}: {why} (copy at {:?}, record at {rev:?}, catching {})", client.rev, client.catching)));
            }
            return Err(Failure::assert("sync-feed-converges", format!("{who} never reached the record (copy at {:?}, record at {rev:?}, catching {}, welcomed {})", client.rev, client.catching, client.welcomed)));
        }
        let (at, rows) = self.record.copy()?;
        if client.rev != at {
            return Err(Failure::assert("sync-feed-converges", format!("{who}'s copy is at {:?}, the record at {at:?}", client.rev)));
        }
        let missing: Vec<String> = rows.keys().filter(|k| !client.rows.contains_key(*k)).map(|k| row_kind(k)).collect();
        let extra: Vec<String> = client.rows.keys().filter(|k| !rows.contains_key(*k)).map(|k| row_kind(k)).collect();
        let differs: Vec<String> = rows.iter().filter(|(k, row)| client.rows.get(*k).is_some_and(|mine| mine != *row)).map(|(k, _)| row_kind(k)).collect();
        if !missing.is_empty() || !extra.is_empty() || !differs.is_empty() {
            return Err(Failure::assert("sync-feed-converges", format!("{who} holds what the record does not: missing {missing:?}, left {extra:?}, differing {differs:?}")));
        }
        for thread in &client.open {
            let t = self.talking.iter().position(|x| x == thread).map_or(0, |t| t + 1);
            let tail = client.tails.get(thread).cloned().unwrap_or_default();
            let last = self.store.last(thread);
            if !tail.whole() || tail.last != last {
                return Err(Failure::assert("sync-feed-converges", format!("{who}'s tail of talk {t} runs {}..{} ({} pieces, whole {}), the store's to {last}", tail.after, tail.last, tail.pieces.len(), tail.whole())));
            }
            if tail.text() != self.store.text(thread, tail.after, tail.last) {
                return Err(Failure::assert("sync-feed-converges", format!("{who}'s tail of talk {t} draws other text than the store's from piece {}", tail.after + 1)));
            }
        }
        Ok(())
    }

    fn mutate(&mut self, command: Command) -> bool {
        self.record.send(command).is_ok()
    }

    fn apply(&mut self, action: FeedAct) -> Result<FeedReply, Failure> {
        let mut reply = FeedReply { ok: true };
        let mut resumed = BTreeSet::new();
        match action {
            FeedAct::File => {
                let n = self.items.len() + 1;
                let outcome = self.outcome.clone();
                let filed = { self.record.rec().task(&outcome, &format!("Task {n}")) };
                self.record.moved();
                match filed {
                    Ok(item) => self.items.push(item),
                    Err(_) => reply.ok = false,
                }
            }
            FeedAct::CloseItem { i } => {
                let item = self.items[i].clone();
                reply.ok = self.member("item.close", json!({ "item": item, "proof": { "kind": "manual", "note": "Done" } }));
            }
            FeedAct::Thread => {
                let n = self.extra.len() + 1;
                match self.record.send(Command::ThreadCreate(new_thread(Some(&self.project), &format!("Side {n}")))) {
                    Ok(applied) => match made::<ThreadId>(&applied) {
                        Ok(thread) => self.extra.push(thread),
                        Err(_) => reply.ok = false,
                    },
                    Err(_) => reply.ok = false,
                }
            }
            FeedAct::Rename { t } => {
                let thread = self.thread(t);
                self.said += 1;
                reply.ok = self.member("thread.rename", json!({ "thread": thread, "title": format!("Renamed {}", self.said) }));
            }
            FeedAct::Archive { t } => {
                let thread = self.extra[t].clone();
                reply.ok = self.member("thread.archive", json!({ "thread": thread }));
            }
            FeedAct::Remove { t } => {
                let thread = self.extra[t].clone();
                reply.ok = self.member("thread.remove", json!({ "thread": thread }));
            }
            FeedAct::Say { t } => {
                self.said += 1;
                self.store.arrive(&self.talking[t], self.blocks[t], Some(format!("w{} ", self.said)));
            }
            FeedAct::Burst { t } => {
                for _ in 0..BURST {
                    self.said += 1;
                    self.store.arrive(&self.talking[t], self.blocks[t], Some(format!("b{} ", self.said)));
                }
            }
            FeedAct::Retract { t } => {
                self.store.arrive(&self.talking[t], self.blocks[t], None);
                self.blocks[t] += 1;
            }
            FeedAct::Open { c, t } => {
                let thread = self.talking[t].clone();
                let client = &mut self.clients[c];
                client.open.insert(thread.clone());
                let have = client.tails.get(&thread).map_or(0, |tail| tail.last);
                if let Some(tail) = client.tails.get_mut(&thread) {
                    tail.live = false;
                }
                self.rt.block_on(client.send(ClientFrame::Open(OpenThread { thread, have })));
            }
            FeedAct::Close { c, t } => {
                let thread = self.talking[t].clone();
                let client = &mut self.clients[c];
                client.open.remove(&thread);
                client.tails.remove(&thread);
                self.rt.block_on(client.send(ClientFrame::Close(CloseThread { thread })));
            }
            FeedAct::Slow { c } => self.clients[c].slow = true,
            FeedAct::Resume { c } => {
                self.clients[c].slow = false;
                resumed.insert(c);
            }
            FeedAct::Hang { c } => {
                let client = &mut self.clients[c];
                client.socket = None;
                client.slow = false;
                client.hung = true;
                client.owed.clear();
            }
            FeedAct::Dial { c, future } => {
                self.dial(c, future);
                resumed.insert(c);
            }
            FeedAct::Revoke { c } => {
                let token = self.clients[c].token;
                let open = self.clients[c].connected() && self.clients[c].welcomed;
                self.tokens.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(token);
                let cut = {
                    let _in = self.rt.enter();
                    self.feed.revoke(&device(token), "the device was revoked")
                };
                // Its one line if it had one open (a line it hung up on,
                // or a dial refused, is gone already), never another's.
                let want = usize::from(open);
                if cut != want {
                    return Err(Failure::assert("sync-feed-sight-noninterference", format!("c{} ({token}): revoking its device cut {cut} lines, it had {want} open", c + 1)));
                }
                self.clients[c].cut = open;
                self.clients[c].owed.clear();
                // A revoked client that is not read still learns of it
                // when it next reads: read now.
                self.clients[c].slow = false;
                self.clients[c].revoked = true;
            }
            FeedAct::Notice { m } => {
                self.notices += 1;
                let n = self.notices;
                let member = self.clients[if m == 0 { 0 } else { 2 }].member.clone();
                let granted: Vec<String> = {
                    let known = self.tokens.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                    known.iter().filter(|(_, who)| **who == member).map(|(token, _)| device(token)).collect()
                };
                self.oracle.seal(n, granted);
                // Every line of the member open, welcomed and read must
                // read it (a slow one's may be dropped with its backlog).
                for client in self.clients.iter_mut().filter(|client| client.member == member && client.connected() && client.welcomed && !client.slow && !client.revoked) {
                    client.owed.push(n);
                }
                let frame = FeedFrame::NotifyDismiss(NotifyDismiss { collapse_id: format!("sealed:{n}"), badge: n });
                let _in = self.rt.enter();
                self.feed.to_member(&member, &frame);
            }
            FeedAct::Pass => {
                self.rt.block_on(async { tokio::time::sleep(PASS).await });
            }
        }
        self.settle(&resumed)?;
        Ok(reply)
    }

    fn thread(&self, t: usize) -> ThreadId {
        if t < self.talking.len() {
            self.talking[t].clone()
        } else {
            self.extra[t - self.talking.len()].clone()
        }
    }

    fn member(&mut self, name: &str, args: Value) -> bool {
        match serde_json::from_value::<Command>(json!({ "name": name, "args": args })) {
            Ok(command) => self.mutate(command),
            Err(_) => false,
        }
    }
}

impl Drop for FeedApp {
    fn drop(&mut self) {
        let _in = self.rt.enter();
        self.feed.stop();
        for client in &mut self.clients {
            client.socket = None;
        }
    }
}

pub struct FeedHost;

impl Host for FeedHost {
    type App = FeedApp;
    type Action = FeedAct;
    type Reply = FeedReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<FeedApp, Failure> {
        FeedApp::open(ctx)
    }

    fn act(&self, app: &mut FeedApp, action: FeedAct, _ctx: &HostCtx) -> Result<FeedReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &FeedApp, _ctx: &HostCtx) -> Option<Value> {
        // What the trial decided, never what the runtime interleaved.
        let clients: Vec<Value> = app.clients.iter().map(|c| json!({ "line": c.socket.is_some(), "slow": c.slow, "open": c.open.len() })).collect();
        let talk: Vec<u64> = app.talking.iter().map(|t| app.store.last(t)).collect();
        Some(json!({ "items": app.items.len(), "extra": app.extra.len(), "talk": talk, "notices": app.notices, "clients": clients }))
    }
}

// ---------------------------------------------------------------------------
// The test

#[derive(Clone, Debug, Default, Serialize)]
struct Seen {
    line: bool,
    slow: bool,
    revoked: bool,
    open: BTreeSet<usize>,
    /// Commands and pieces since it stopped reading, or dropped its line.
    missed: usize,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct FeedState {
    items: usize,
    closed: Vec<bool>,
    extra: usize,
    removed: Vec<bool>,
    clients: Vec<Seen>,
    reached: Vec<(usize, &'static str)>,
}

/// Each label a trial collects, and the share of trials (percent) that
/// must reach it: `node pill/scripts/tear-cover-calibrate.mjs` over seeds
/// 1..12, held on seeds 13..24.
const REACHED: [(&str, f64); 8] = [
    ("slow-resumed-behind", 2.0),
    ("redial-behind", 4.0),
    ("redial-future-have", 1.0),
    ("revoked-then-changed", 41.0),
    ("sealed-other-member", 14.0),
    ("burst-while-open", 40.0),
    ("retract-while-open", 20.0),
    ("item-closed-live", 9.0),
];

pub struct FeedTest;

impl Test for FeedTest {
    type State = FeedState;
    type Action = FeedAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "sync-feed".to_owned(),
            description: Some("The real pill-sync feed over the real record, serving three clients over in-memory WebSockets on a paused clock while rows change, pieces stream and are taken back, clients stop reading, drop, dial again and lose their device: every client that reads converges to the record and the store, a slow one recovers, and one member's frames reach that member's live devices alone".to_owned()),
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
        Hosts::new().host(HOST, FeedHost)
    }

    fn state(&self) -> FeedState {
        FeedState { clients: (0..CLIENTS).map(|_| Seen { line: true, ..Seen::default() }).collect(), ..FeedState::default() }
    }

    fn choices(&self, w: &World<'_, FeedState>) -> Vec<Choice<FeedAct>> {
        let s = &w.state;
        let mut choices = Vec::new();
        if s.items < ITEMS_MOST {
            choices.push(Choice::exact(FeedAct::File).weight(3));
        }
        for i in (0..s.items).filter(|i| !s.closed[*i]) {
            choices.push(Choice::exact(FeedAct::CloseItem { i }).weight(2));
        }
        if s.extra < EXTRA_THREADS_MOST {
            choices.push(Choice::exact(FeedAct::Thread).weight(2));
        }
        for t in 0..TALKING {
            choices.push(Choice::exact(FeedAct::Rename { t }));
            choices.push(Choice::exact(FeedAct::Say { t }).weight(3));
            choices.push(Choice::exact(FeedAct::Burst { t }).weight(2));
            choices.push(Choice::exact(FeedAct::Retract { t }));
        }
        for t in (0..s.extra).filter(|t| !s.removed[*t]) {
            choices.push(Choice::exact(FeedAct::Archive { t }));
            choices.push(Choice::exact(FeedAct::Remove { t }));
        }
        for (c, seen) in s.clients.iter().enumerate() {
            if seen.revoked {
                if !seen.line {
                    choices.push(Choice::exact(FeedAct::Dial { c, future: false }));
                }
                continue;
            }
            if seen.line {
                for t in 0..TALKING {
                    if seen.open.contains(&t) {
                        choices.push(Choice::exact(FeedAct::Close { c, t }));
                    } else {
                        choices.push(Choice::exact(FeedAct::Open { c, t }).weight(3));
                    }
                }
                if seen.slow {
                    choices.push(Choice::exact(FeedAct::Resume { c }).weight(2));
                } else {
                    choices.push(Choice::exact(FeedAct::Slow { c }).weight(2));
                }
                choices.push(Choice::exact(FeedAct::Hang { c }));
                choices.push(Choice::exact(FeedAct::Revoke { c }));
            } else {
                choices.push(Choice::exact(FeedAct::Dial { c, future: false }).weight(3));
                choices.push(Choice::exact(FeedAct::Dial { c, future: true }));
            }
        }
        choices.push(Choice::exact(FeedAct::Notice { m: 0 }));
        choices.push(Choice::exact(FeedAct::Notice { m: 1 }));
        choices.push(Choice::exact(FeedAct::Pass));
        choices
    }

    fn act(&self, w: &mut World<'_, FeedState>, action: FeedAct) -> Result<(), Failure> {
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, FeedState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: FeedAct = sent.decode()?;
        let r: FeedReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        let open_anywhere = |s: &FeedState, t: usize| s.clients.iter().any(|seen| seen.line && !seen.revoked && !seen.slow && seen.open.contains(&t));
        let reading = |s: &FeedState| s.clients.iter().any(|seen| seen.line && !seen.revoked && !seen.slow);
        let mut moved = false;
        match action {
            FeedAct::File if r.ok => {
                s.items += 1;
                s.closed.push(false);
                moved = true;
            }
            FeedAct::CloseItem { i } if r.ok => {
                s.closed[i] = true;
                moved = true;
                if reading(s) {
                    s.reached.push((step, "item-closed-live"));
                }
            }
            FeedAct::Thread if r.ok => {
                s.extra += 1;
                s.removed.push(false);
                moved = true;
            }
            FeedAct::Rename { .. } | FeedAct::Archive { .. } if r.ok => moved = true,
            FeedAct::Remove { t } if r.ok => {
                s.removed[t] = true;
                moved = true;
            }
            FeedAct::Say { .. } => moved = true,
            FeedAct::Burst { t } => {
                moved = true;
                if open_anywhere(s, t) {
                    s.reached.push((step, "burst-while-open"));
                }
            }
            FeedAct::Retract { t } => {
                moved = true;
                if open_anywhere(s, t) {
                    s.reached.push((step, "retract-while-open"));
                }
            }
            FeedAct::Open { c, t } => {
                s.clients[c].open.insert(t);
            }
            FeedAct::Close { c, t } => {
                s.clients[c].open.remove(&t);
            }
            FeedAct::Slow { c } => {
                s.clients[c].slow = true;
                s.clients[c].missed = 0;
            }
            FeedAct::Resume { c } => {
                if s.clients[c].missed >= 3 {
                    s.reached.push((step, "slow-resumed-behind"));
                }
                s.clients[c].slow = false;
            }
            FeedAct::Hang { c } => {
                let seen = &mut s.clients[c];
                seen.line = false;
                seen.slow = false;
                seen.missed = 0;
            }
            FeedAct::Dial { c, future } => {
                let seen = &mut s.clients[c];
                if !seen.revoked {
                    if future {
                        s.reached.push((step, "redial-future-have"));
                    } else if seen.missed >= 2 {
                        s.reached.push((step, "redial-behind"));
                    }
                }
                let seen = &mut s.clients[c];
                seen.line = !seen.revoked;
                seen.slow = false;
                seen.missed = 0;
            }
            FeedAct::Revoke { c } => {
                let seen = &mut s.clients[c];
                seen.revoked = true;
                seen.line = false;
                seen.slow = false;
                seen.open.clear();
            }
            FeedAct::Notice { m: 1 } => s.reached.push((step, "sealed-other-member")),
            _ => {}
        }
        if moved {
            if s.clients.iter().any(|seen| seen.revoked) {
                s.reached.push((step, "revoked-then-changed"));
            }
            for seen in &mut s.clients {
                if seen.slow || !seen.line {
                    seen.missed += 1;
                }
            }
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, FeedState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The slow-consumer path, scripted: a client that stops reading while
    /// its open thread and the record keep moving falls behind (its queue
    /// is dropped, `lagged` counts it), the client that reads is never held
    /// up, and once the slow one reads again it reads `behind` and is
    /// caught up whole (every `apply` holds each client to the record and
    /// the store, as a trial does).
    #[test]
    fn a_slow_client_falls_behind_and_is_caught_up_while_another_keeps_reading() {
        let mut app = FeedApp::open(&HostCtx::default()).expect("the feed starts");
        for c in [0, 1] {
            app.apply(FeedAct::Open { c, t: 0 }).expect("a thread opens");
        }
        app.apply(FeedAct::Slow { c: 1 }).expect("a client stops reading");
        let mut rounds = 0;
        while app.feed.stats().lagged == 0 && rounds < 64 {
            rounds += 1;
            app.apply(FeedAct::Burst { t: 0 }).expect("the reading client keeps up while the other does not read");
            app.apply(FeedAct::Rename { t: 0 }).expect("the reading client keeps up while the other does not read");
        }
        assert!(app.feed.stats().lagged >= 1, "a client that read nothing for {rounds} rounds never fell behind");
        assert_eq!(app.clients[0].behinds, 0, "the client that kept reading was marked behind");
        app.apply(FeedAct::Resume { c: 1 }).expect("the slow client is caught up once it reads again");
        let slow = &app.clients[1];
        assert!(slow.behinds >= 1, "the slow client never read that it was behind");
        assert!(!slow.catching && slow.rev == app.record.revision(), "the slow client is at {:?}, the record at {:?}", slow.rev, app.record.revision());
        let thread = app.talking[0].clone();
        let tail = slow.tails.get(&thread).cloned().unwrap_or_default();
        assert!(tail.whole() && tail.last == app.store.last(&thread), "the slow client's tail runs to {}, the store's to {}", tail.last, app.store.last(&thread));
        assert_eq!(app.clients[0].behinds, 0, "the client that kept reading was marked behind");
    }
}
