//! One client's line: what waits to be written to it, and what it has.
//!
//! Everything a client is sent goes through a queue with a bound. An
//! answer, a catch-up or a page a client asked for waits for room, which
//! holds up only whoever is answering that client. A batch of live changes
//! or a live piece never waits: when there is no room, or the socket has
//! taken nothing for a while, everything live that was waiting is dropped
//! and the client is marked as behind. Once it reads again it is sent one
//! catch-up from what it has, not the backlog.
//!
//! The queue and what the client has are under one lock, so "this was
//! queued" and "the client has it" can never disagree.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use bytes::Bytes;
use pill_proto::{MemberId, Revision, ThreadId};
use tokio::sync::Notify;

use crate::mirror::Batch;

/// What a queued message is, which decides whether it may be dropped.
#[derive(Clone, Debug)]
pub(crate) enum Kind {
    /// It must arrive: an answer, a catch-up, a page.
    Kept,
    /// A board frame or gap from seq `from` on: bounded, collapsed into
    /// one gap when the client falls behind.
    Board { from: u64 },
    /// What changed among the deliverables watched: bounded, collapsed into
    /// one frame that says anything may have when there is no room.
    Deliverables,
    /// A batch of live changes to rows.
    Rows { from: Revision },
    /// Live pieces of a thread. `after`: the last piece the client had
    /// before these.
    Pieces { thread: ThreadId, after: u64 },
    /// A live picture of the desktop a thread drives: only the last of a
    /// thread's waits, and it is dropped, never waited for, when there is
    /// no room.
    /// `slot`: the picture's source within the thread (empty for computer
    /// use, an integration session's id): only one of the same source is
    /// replaced.
    Pip { thread: ThreadId, slot: String },
    /// The `caught_up` that ends a catch-up: kept as [`Kind::Kept`] is.
    /// Once it is written, the catch-up has left (`State::catch_up_unsent`).
    CaughtUp,
    /// A WebSocket ping, to learn whether the client is still there.
    Ping,
    /// The goodbye: the last frame on the line, then a WebSocket close
    /// with `code` and `reason`.
    Last { code: u16, reason: String },
    /// A standalone terminal's output to a line that watches it: kept as
    /// [`Kind::Kept`] is once queued, but queued only within the line's
    /// terminal budget ([`TERMINAL_FRAMES_MOST`], [`TERMINAL_BYTES_MOST`]),
    /// so a chatty terminal is told it lagged long before it fills the
    /// queue the line's other sync shares.
    Terminal,
}

/// How a push that waits for room went ([`Conn::push_terminal_wait`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Queued {
    Sent,
    /// Its sender no longer wanted it: nothing queued.
    Withdrawn,
    /// The line ended first: nothing queued.
    Ended,
}

/// The most terminal output frames one line holds queued
/// ([`Kind::Terminal`]): well below its whole queue's bound.
pub const TERMINAL_FRAMES_MOST: usize = 256;
/// The most terminal output bytes one line holds queued.
pub const TERMINAL_BYTES_MOST: usize = 2 * 1024 * 1024;

pub(crate) struct Entry {
    pub bytes: Bytes,
    pub kind: Kind,
    /// When the piece in it reached the feed.
    pub born: Option<Instant>,
}

/// Where a client is with rows.
pub(crate) enum RowsState {
    /// No catch-up has begun.
    Idle,
    /// A catch-up to `at` is being sent. Batches after it are held until
    /// it is. `lost`: too many came, and the client is behind again.
    Catching { at: Revision, held: Vec<Arc<Batch>>, lost: bool },
    /// The catch-up is queued and the batches held behind it go into the
    /// queue as it makes room, never past its bound; batches that come
    /// meanwhile join them. `at`: what the client has, or has queued. Live
    /// once none is held.
    Draining { at: Revision, held: VecDeque<Arc<Batch>> },
    /// The client has, or has waiting, everything up to `at`.
    Live { at: Revision },
    /// Batches were dropped. The client has everything up to `from`.
    Behind { from: Revision },
}

/// What a client has of one thread, and why the feed keeps it current.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Cursor {
    /// The last piece the client has, or has waiting.
    pub sent: u64,
    /// The client wants it on screen.
    pub wanted: bool,
    /// Its tail has been sent and live pieces follow.
    pub open: bool,
    /// It is kept warm.
    pub warm: bool,
    /// Counts the times the client put it on screen, so an opening that
    /// was overtaken by a later one does nothing.
    pub opening: u32,
    /// The last piece the client said in its hello it has. Counts once,
    /// when the thread is first sent warm.
    pub claim: u64,
}

/// The bounds of one client's queue.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Limits {
    pub frames: usize,
    pub bytes: usize,
    /// The most batches held while a catch-up is being sent
    /// (`Config::held_most`). Past it the held batches are let go, and the
    /// client is behind from the catch-up's revision once it is queued.
    pub held: usize,
    /// Below this many waiting bytes a client that was behind is caught
    /// up again.
    pub low: usize,
}

pub(crate) struct State {
    queue: VecDeque<Entry>,
    bytes: usize,
    /// The terminal output queued ([`Kind::Terminal`]): frames and bytes.
    terminal_frames: usize,
    terminal_bytes: usize,
    pub closed: bool,
    /// The goodbye is queued: nothing more is.
    pub ending: bool,
    pub rows: RowsState,
    pub threads: HashMap<ThreadId, Cursor>,
    /// The last piece sent of the threads let go most lately, so one put
    /// on screen again at once is not sent what is still on its way.
    left: VecDeque<(ThreadId, u64)>,
    /// How often this client fell behind.
    pub lagged: u64,
    /// How many `caught_up`s ending a catch-up are queued or being
    /// written. A catch-up's frames are queued long before a slow line
    /// takes them, and the client is live from when the last is queued: a
    /// write that takes long until it has left is still the catch-up's
    /// (see `stalled`). Counted, so one catch-up's end leaving does not
    /// clear it for a later one still queued behind it.
    pub catch_up_unsent: u32,
    /// It takes the counts of items in no outcome
    /// ([`pill_proto::client::OTHER_ITEM_COUNTS_FEATURE`]), as its welcome
    /// said: here, under the one lock its batches are queued with.
    pub other_item_counts: bool,
}

/// How many threads let go are remembered.
const LEFT_MOST: usize = 64;

impl State {
    fn push(&mut self, entry: Entry) {
        self.bytes += entry.bytes.len();
        if matches!(entry.kind, Kind::Terminal) {
            self.terminal_frames += 1;
            self.terminal_bytes += entry.bytes.len();
        }
        self.queue.push_back(entry);
    }

    /// An entry left the queue (written, or let go).
    fn left_queue(&mut self, entry: &Entry) {
        self.bytes -= entry.bytes.len();
        if matches!(entry.kind, Kind::Terminal) {
            self.terminal_frames -= 1;
            self.terminal_bytes -= entry.bytes.len();
        }
    }

    /// Everything queued is let go.
    fn empty(&mut self) {
        self.queue.clear();
        self.bytes = 0;
        self.terminal_frames = 0;
        self.terminal_bytes = 0;
    }

    /// Whether terminal output of `len` bytes fits: the line's queue has
    /// room, and its terminal budget too.
    fn terminal_room(&self, limits: &Limits, len: usize) -> bool {
        self.has_room(limits)
            && self.bytes + len <= limits.bytes
            && self.terminal_frames < TERMINAL_FRAMES_MOST
            && (self.terminal_frames == 0 || self.terminal_bytes + len <= TERMINAL_BYTES_MOST)
    }

    fn has_room(&self, limits: &Limits) -> bool {
        self.queue.len() < limits.frames && self.bytes < limits.bytes
    }

    /// Drops everything live that waits and marks the client as behind.
    ///
    /// A client behind already keeps the batches still queued: it is behind
    /// from after them, and the catch-up that follows (planned from that
    /// revision, maybe at this moment) starts there.
    ///
    /// While a catch-up is being sent, or the batches held behind it still
    /// go out, the client is not marked: its rows are the catch-up's
    /// frames, which must arrive, and the batches held behind it, which are
    /// bounded on their own (`Limits::held`). A slow line (a phone over the
    /// relay) then finishes its catch-up in one pass instead of starting it
    /// again every time a write takes long; only its live pieces and
    /// pictures are dropped.
    /// Returns whether batches held behind a catch-up took the room made.
    fn lag(&mut self, member: &MemberId, limits: &Limits) -> bool {
        let soft = matches!(self.rows, RowsState::Catching { .. } | RowsState::Draining { .. } | RowsState::Behind { .. });
        self.drop_live(soft, member, limits)
    }

    /// Moves batches held behind a catch-up into the queue, oldest first,
    /// up to three quarters of its bound in frames and in bytes: the last
    /// quarter is kept for what the client asks meanwhile (answers, pages,
    /// the rows of threads it opens) and its live pieces. One goes into an
    /// empty queue whatever its size. Once none is held the client is
    /// live. Returns whether any was queued.
    fn drain(&mut self, member: &MemberId, limits: &Limits) -> bool {
        let (frames_most, bytes_most) = (limits.frames / 4 * 3 + limits.frames % 4 * 3 / 4, limits.bytes / 4 * 3);
        let mut queued = false;
        loop {
            let RowsState::Draining { at, held } = &mut self.rows else {
                return queued;
            };
            let Some(batch) = held.front() else {
                self.rows = RowsState::Live { at: *at };
                return queued;
            };
            if batch.to <= *at {
                held.pop_front();
                continue;
            }
            let bytes = batch.frame(member, self.other_item_counts);
            if !self.queue.is_empty() && (self.queue.len() + 1 > frames_most || self.bytes + bytes.len() > bytes_most) {
                return queued;
            }
            let from = batch.from;
            *at = batch.to;
            held.pop_front();
            self.push(Entry { bytes, kind: Kind::Rows { from }, born: None });
            queued = true;
        }
    }

    /// Drops the live pieces and pictures that wait; `soft`: nothing more,
    /// else the live rows too, and a live client is marked as behind (one
    /// behind already is behind from the first batch dropped, if earlier).
    /// Returns whether batches held behind a catch-up took the room made.
    fn drop_live(&mut self, soft: bool, member: &MemberId, limits: &Limits) -> bool {
        let mut first_from = None;
        let mut kept = VecDeque::with_capacity(self.queue.len());
        for entry in self.queue.drain(..) {
            match &entry.kind {
                Kind::Kept | Kind::CaughtUp | Kind::Board { .. } | Kind::Deliverables | Kind::Ping | Kind::Last { .. } | Kind::Terminal => {
                    kept.push_back(entry);
                    continue;
                }
                Kind::Rows { .. } if soft => {
                    kept.push_back(entry);
                    continue;
                }
                // A live picture is worth nothing late: dropped.
                Kind::Pip { .. } => {}
                Kind::Rows { from } => {
                    first_from.get_or_insert(*from);
                }
                Kind::Pieces { thread, after } => {
                    if let Some(cursor) = self.threads.get_mut(thread) {
                        cursor.sent = cursor.sent.min(*after);
                    } else if let Some(left) = self.left.iter_mut().find(|left| &left.0 == thread) {
                        left.1 = left.1.min(*after);
                    }
                }
            }
            self.bytes -= entry.bytes.len();
        }
        self.queue = kept;
        if soft {
            return self.drain(member, limits);
        }
        match &mut self.rows {
            RowsState::Live { at } => {
                let from = first_from.unwrap_or(*at);
                self.rows = RowsState::Behind { from };
                self.lagged += 1;
            }
            // Never reached by `lag` or `stalled`, which keep a behind
            // client's batches; should a batch be dropped, from it.
            RowsState::Behind { from } => {
                if let Some(first) = first_from {
                    *from = (*from).min(first);
                }
            }
            RowsState::Catching { .. } | RowsState::Draining { .. } | RowsState::Idle => {}
        }
        false
    }

    /// Lets a thread go and remembers the last piece sent of it.
    pub(crate) fn leave(&mut self, thread: &ThreadId) {
        let Some(cursor) = self.threads.remove(thread) else {
            return;
        };
        self.left.retain(|left| &left.0 != thread);
        if cursor.sent > 0 {
            self.left.push_back((thread.clone(), cursor.sent));
            while self.left.len() > LEFT_MOST {
                self.left.pop_front();
            }
        }
    }

    /// The last piece sent of a thread let go lately. Asking forgets it.
    pub(crate) fn left_at(&mut self, thread: &ThreadId) -> u64 {
        let found = self.left.iter().position(|left| &left.0 == thread);
        found.and_then(|n| self.left.remove(n)).map_or(0, |left| left.1)
    }

    /// The revision a client that is behind has everything up to.
    pub(crate) fn behind_from(&self) -> Option<Revision> {
        match self.rows {
            RowsState::Behind { from } => Some(from),
            _ => None,
        }
    }
}

pub(crate) struct Conn {
    pub id: u64,
    pub member: MemberId,
    /// The device, as the hub names it, if it named one.
    pub device: Option<String>,
    pub limits: Limits,
    /// The device's access was taken away, and why: the line is to end.
    cut: Mutex<Option<String>>,
    state: Mutex<State>,
    /// Something waits to be written.
    readable: Notify,
    /// Room appeared in the queue.
    room: Notify,
    /// The connection's own task has something to do: catch the client up
    /// again, or send what it lacks of its open threads.
    nudge: Notify,
    /// The writer has ended.
    ended: Notify,
    /// A catch-up is being planned or sent.
    pub catching: AtomicBool,
    /// Its first catch-up has been queued: warm threads may follow.
    pub caught: AtomicBool,
    /// How many catch-ups this client was sent.
    pub catch_ups: AtomicU64,
    /// The board the client has on screen: it is told when that board
    /// changes, and pushed the messages that change in its scope.
    pub board: Mutex<Option<BoardSub>>,
    /// The list of deliverables the client has on screen: it is told when
    /// what that lists changes.
    pub deliverables: Mutex<Option<DeliverablesSub>>,
    /// The line asked for a live usage dashboard: it is sent each
    /// `usage_tick`.
    pub usage_live: std::sync::atomic::AtomicBool,
    /// What its welcome said: the features both the client and the hub have (a
    /// frame of a feature it does not have is never sent to it), then the
    /// parts of the app the hub offers (`feat:<id>`), which gate no frame.
    pub features: Mutex<Vec<String>>,
}

/// A list of deliverables on a client's screen
/// ([`pill_proto::client::DeliverablesWatch`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeliverablesSub {
    /// The project whose it is; none for the whole workspace's.
    pub project: Option<pill_proto::ProjectId>,
}

/// A board on a client's screen (`board.sub`).
#[derive(Clone, Debug, PartialEq)]
pub struct BoardSub {
    pub project: pill_proto::ProjectId,
    pub scope: pill_proto::BoardScope,
    /// The revision the client was last brought to: frames carry what
    /// changed after it. None until its resume is read.
    pub rev: Option<pill_proto::Revision>,
    /// The newest seq it was sent.
    pub after: u64,
    /// Which sub this is: a resume read for an older one is dropped.
    pub n: u64,
}

impl Conn {
    pub(crate) fn new(id: u64, member: MemberId, device: Option<String>, limits: Limits) -> Conn {
        Conn {
            id,
            member,
            device,
            limits,
            cut: Mutex::new(None),
            state: Mutex::new(State {
                queue: VecDeque::new(),
                bytes: 0,
                terminal_frames: 0,
                terminal_bytes: 0,
                closed: false,
                ending: false,
                rows: RowsState::Idle,
                threads: HashMap::new(),
                left: VecDeque::new(),
                lagged: 0,
                catch_up_unsent: 0,
                other_item_counts: false,
            }),
            readable: Notify::new(),
            room: Notify::new(),
            nudge: Notify::new(),
            ended: Notify::new(),
            catching: AtomicBool::new(false),
            caught: AtomicBool::new(false),
            catch_ups: AtomicU64::new(0),
            board: Mutex::new(None),
            deliverables: Mutex::new(None),
            usage_live: std::sync::atomic::AtomicBool::new(false),
            features: Mutex::new(Vec::new()),
        }
    }

    /// Whether the client and the hub both have `feature`.
    pub(crate) fn has_feature(&self, feature: &str) -> bool {
        self.features.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter().any(|f| f == feature)
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.lock().closed
    }

    /// Ends the line: nothing more is queued, and everyone waiting on it
    /// is let go.
    pub(crate) fn close(&self) {
        {
            let mut state = self.lock();
            state.closed = true;
            state.empty();
            state.rows = RowsState::Idle;
            state.catch_up_unsent = 0;
        }
        self.readable.notify_one();
        self.room.notify_waiters();
        self.nudge.notify_one();
    }

    /// The device's access was taken away: the connection's own task ends
    /// the line, and no command of it waiting its turn is applied.
    pub(crate) fn cut(&self, reason: &str) {
        *self.cut.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(reason.to_owned());
        self.nudge.notify_one();
    }

    pub(crate) fn is_cut(&self) -> bool {
        self.cut.lock().unwrap_or_else(std::sync::PoisonError::into_inner).is_some()
    }

    /// Why the line is to end, once.
    pub(crate) fn take_cut(&self) -> Option<String> {
        self.cut.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()
    }

    /// Queues the goodbye in place of everything waiting, so it is the
    /// next thing the client reads; the writer then closes the WebSocket
    /// with `code` and `reason` and ends. Nothing is queued after it.
    pub(crate) fn push_last(&self, bytes: Bytes, code: u16, reason: String) -> bool {
        {
            let mut state = self.lock();
            if state.closed || state.ending {
                return false;
            }
            state.empty();
            state.rows = RowsState::Idle;
            state.catch_up_unsent = 0;
            state.ending = true;
            state.push(Entry { bytes, kind: Kind::Last { code, reason }, born: None });
        }
        self.readable.notify_one();
        true
    }

    /// The writer has ended: the goodbye, if any, is on its way.
    pub(crate) fn writer_ended(&self) {
        self.ended.notify_one();
    }

    pub(crate) async fn ended(&self) {
        self.ended.notified().await;
    }

    /// Asks the connection's own task to look at what the client lacks.
    pub(crate) fn nudge(&self) {
        self.nudge.notify_one();
    }

    pub(crate) async fn nudged(&self) {
        self.nudge.notified().await;
    }

    /// Queues an answer that must arrive, while the client's queue has room
    /// for it (its bound in frames and bytes): false, and nothing queued,
    /// when it has none or the line has ended. A client that asks for
    /// pages faster than it reads them is told so, and its queue never
    /// grows past its bound.
    pub(crate) fn try_push_kept(&self, bytes: Bytes) -> bool {
        {
            let mut state = self.lock();
            if state.closed || state.ending || !state.has_room(&self.limits) || state.bytes + bytes.len() > self.limits.bytes {
                return false;
            }
            state.push(Entry { bytes, kind: Kind::Kept, born: None });
        }
        self.readable.notify_one();
        true
    }

    /// Queues a terminal's output while the line's queue and its terminal
    /// budget have room for it: false, and nothing queued, when they have
    /// none or the line has ended ([`Kind::Terminal`]).
    pub(crate) fn try_push_terminal(&self, bytes: Bytes) -> bool {
        {
            let mut state = self.lock();
            if state.closed || state.ending || !state.terminal_room(&self.limits, bytes.len()) {
                return false;
            }
            state.push(Entry { bytes, kind: Kind::Terminal, born: None });
        }
        self.readable.notify_one();
        true
    }

    /// Queues a terminal's output once the line's queue and its terminal
    /// budget have room for it, waiting for that room; `still` is asked
    /// under this line's lock, as it would be queued, and nothing is queued
    /// once it says no ([`Queued::Withdrawn`]) or the line ends.
    pub(crate) async fn push_terminal_wait(&self, bytes: Bytes, still: &(dyn Fn() -> bool + Send + Sync)) -> Queued {
        loop {
            let waiting = self.room.notified();
            tokio::pin!(waiting);
            // Listed before the look, so room made between the look and
            // the wait is not missed.
            waiting.as_mut().enable();
            {
                let mut state = self.lock();
                if state.closed || state.ending {
                    return Queued::Ended;
                }
                if !still() {
                    return Queued::Withdrawn;
                }
                // An empty queue takes one whatever its size.
                if state.terminal_room(&self.limits, bytes.len()) || state.queue.is_empty() {
                    state.push(Entry { bytes, kind: Kind::Terminal, born: None });
                    drop(state);
                    self.readable.notify_one();
                    return Queued::Sent;
                }
            }
            waiting.await;
        }
    }

    /// The terminal output queued, in frames and bytes: for tests.
    #[cfg(test)]
    pub(crate) fn terminal_queued(&self) -> (usize, usize) {
        let state = self.lock();
        (state.terminal_frames, state.terminal_bytes)
    }

    /// Queues something that must arrive, whatever is waiting already.
    /// For what is small and bounded by what the client itself sent.
    pub(crate) fn push_kept(&self, bytes: Bytes) -> bool {
        {
            let mut state = self.lock();
            if state.closed || state.ending {
                return false;
            }
            state.push(Entry { bytes, kind: Kind::Kept, born: None });
        }
        self.readable.notify_one();
        true
    }

    /// Queues a board frame. Past the client's bound (frames or bytes),
    /// every board frame still queued and this one are dropped for one gap
    /// from the oldest seq among them, made by `gap`, so a slow client's
    /// queue never grows without end and it reads the gap when it can.
    pub(crate) fn push_board(&self, bytes: Bytes, from: u64, gap: impl FnOnce(u64) -> Bytes) -> bool {
        {
            let mut state = self.lock();
            if state.closed || state.ending {
                return false;
            }
            if state.has_room(&self.limits) {
                state.push(Entry { bytes, kind: Kind::Board { from }, born: None });
            } else {
                let mut oldest = from;
                let mut kept = VecDeque::with_capacity(state.queue.len());
                let mut freed = 0usize;
                for entry in state.queue.drain(..) {
                    if let Kind::Board { from } = entry.kind {
                        oldest = oldest.min(from);
                        freed += entry.bytes.len();
                        continue;
                    }
                    kept.push_back(entry);
                }
                state.queue = kept;
                state.bytes -= freed;
                state.push(Entry { bytes: gap(oldest), kind: Kind::Board { from: oldest }, born: None });
            }
        }
        self.readable.notify_one();
        true
    }

    /// Queues what changed among the deliverables the client watches. Past
    /// the client's bound (frames or bytes), every such frame still queued
    /// and this one are dropped for `any`, the one that says anything it
    /// watches may have changed, so a slow client's queue never grows
    /// without end and it reads its list again when it can.
    pub(crate) fn push_deliverables(&self, bytes: Bytes, any: impl FnOnce() -> Bytes) -> bool {
        {
            let mut state = self.lock();
            if state.closed || state.ending {
                return false;
            }
            if state.has_room(&self.limits) {
                state.push(Entry { bytes, kind: Kind::Deliverables, born: None });
            } else {
                let mut freed = 0usize;
                state.queue.retain(|entry| {
                    let dropped = matches!(entry.kind, Kind::Deliverables);
                    if dropped {
                        freed += entry.bytes.len();
                    }
                    !dropped
                });
                state.bytes -= freed;
                state.push(Entry { bytes: any(), kind: Kind::Deliverables, born: None });
            }
        }
        self.readable.notify_one();
        true
    }

    /// Queues a live picture of the desktop `thread` drives, in place of
    /// one of the same thread's still waiting. Dropped when the client has
    /// the thread on screen no longer, or it would fill more than half the
    /// queue: a picture is
    /// never waited for, never makes the client fall behind, and the next
    /// one is sent whole. Returns whether it was queued.
    pub(crate) fn push_pip(&self, thread: &ThreadId, bytes: Bytes) -> bool {
        self.push_pip_slot(thread, "", bytes)
    }

    /// [`Conn::push_pip`] for one source of the thread's pictures (an
    /// integration session's id): only a waiting picture of the same
    /// source is replaced, so two live sources of one thread never drop
    /// each other's frames.
    pub(crate) fn push_pip_slot(&self, thread: &ThreadId, slot: &str, bytes: Bytes) -> bool {
        {
            let mut state = self.lock();
            if state.closed || state.ending || !state.threads.get(thread).is_some_and(|cursor| cursor.open) {
                return false;
            }
            let mut freed = 0usize;
            state.queue.retain(|entry| {
                let stale = matches!(&entry.kind, Kind::Pip { thread: of, slot: at } if of == thread && at == slot);
                if stale {
                    freed += entry.bytes.len();
                }
                !stale
            });
            state.bytes -= freed;
            // Half the queue at most, so a picture never takes the room
            // live rows and pieces need.
            if !state.has_room(&self.limits) || state.bytes + bytes.len() > self.limits.bytes / 2 {
                return false;
            }
            state.push(Entry { bytes, kind: Kind::Pip { thread: thread.clone(), slot: slot.to_owned() }, born: None });
        }
        self.readable.notify_one();
        true
    }

    /// The live pictures queued, by thread: for tests.
    #[cfg(test)]
    pub(crate) fn pips_queued(&self) -> Vec<ThreadId> {
        self.lock().queue.iter().filter_map(|e| match &e.kind { Kind::Pip { thread, .. } => Some(thread.clone()), _ => None }).collect()
    }

    /// The board frames queued, and the seq each starts at: for tests.
    #[cfg(test)]
    pub(crate) fn board_queued(&self) -> Vec<u64> {
        self.lock().queue.iter().filter_map(|e| match e.kind { Kind::Board { from } => Some(from), _ => None }).collect()
    }

    pub(crate) fn push_ping(&self) {
        {
            let mut state = self.lock();
            if state.closed || state.ending {
                return;
            }
            state.push(Entry { bytes: Bytes::new(), kind: Kind::Ping, born: None });
        }
        self.readable.notify_one();
    }

    /// Queues something that must arrive, once there is room. Returns
    /// false when the line has ended.
    pub(crate) async fn push_wait(&self, bytes: Bytes) -> bool {
        self.push_wait_as(bytes, Kind::Kept).await
    }

    /// Queues the `caught_up` that ends a catch-up, once there is room.
    pub(crate) async fn push_caught_up(&self, bytes: Bytes) -> bool {
        self.push_wait_as(bytes, Kind::CaughtUp).await
    }

    async fn push_wait_as(&self, bytes: Bytes, kind: Kind) -> bool {
        loop {
            let waiting = self.room.notified();
            tokio::pin!(waiting);
            // Listed before the look, so room that appears between the
            // look and the wait is not missed.
            waiting.as_mut().enable();
            {
                let mut state = self.lock();
                if state.closed || state.ending {
                    return false;
                }
                if state.has_room(&self.limits) || state.queue.is_empty() {
                    if matches!(kind, Kind::CaughtUp) {
                        state.catch_up_unsent += 1;
                    }
                    state.push(Entry { bytes, kind: kind.clone(), born: None });
                    drop(state);
                    self.readable.notify_one();
                    return true;
                }
            }
            waiting.await;
        }
    }

    /// A batch of live changes, from the pump. Never waits.
    pub(crate) fn offer_rows(&self, batch: &Arc<Batch>) {
        enum Do {
            Nothing,
            Send,
            Lag,
            Hold,
            Lose,
        }
        let mut wake = false;
        let mut nudge = false;
        {
            let mut state = self.lock();
            if state.closed || state.ending {
                return;
            }
            let room = state.has_room(&self.limits);
            let what = match &state.rows {
                RowsState::Live { at } if batch.to <= *at => Do::Nothing,
                RowsState::Live { .. } if room => Do::Send,
                RowsState::Live { .. } => Do::Lag,
                RowsState::Catching { at, lost, .. } if batch.to <= *at || *lost => Do::Nothing,
                RowsState::Catching { held, .. } if held.len() >= self.limits.held => Do::Lose,
                RowsState::Catching { .. } => Do::Hold,
                RowsState::Draining { at, held } if batch.to <= held.back().map_or(*at, |last| last.to) => Do::Nothing,
                RowsState::Draining { held, .. } if held.len() >= self.limits.held => Do::Lose,
                RowsState::Draining { .. } => Do::Hold,
                RowsState::Behind { .. } | RowsState::Idle => Do::Nothing,
            };
            match what {
                Do::Nothing => {}
                Do::Send => {
                    state.rows = RowsState::Live { at: batch.to };
                    let bytes = batch.frame(&self.member, state.other_item_counts);
                    state.push(Entry { bytes, kind: Kind::Rows { from: batch.from }, born: None });
                    wake = true;
                }
                Do::Lag => {
                    wake = state.lag(&self.member, &self.limits);
                }
                Do::Hold => match &mut state.rows {
                    RowsState::Catching { held, .. } => held.push(batch.clone()),
                    RowsState::Draining { held, .. } => {
                        held.push_back(batch.clone());
                        wake = state.drain(&self.member, &self.limits);
                    }
                    _ => {}
                },
                Do::Lose => {
                    match &mut state.rows {
                        RowsState::Catching { held, lost, .. } => {
                            held.clear();
                            *lost = true;
                        }
                        // What is queued stays: the client is behind from
                        // the last batch queued, and is caught up from there
                        // once the queue has gone out.
                        RowsState::Draining { at, .. } => {
                            let from = *at;
                            state.rows = RowsState::Behind { from };
                            nudge = true;
                        }
                        _ => {}
                    }
                    state.lagged += 1;
                }
            }
        }
        if wake {
            self.readable.notify_one();
        }
        if nudge {
            self.nudge.notify_one();
        }
    }

    /// From here on the pump's batches are held for this client: a
    /// catch-up to `at` is about to be sent. Called with the copy locked,
    /// so no batch falls between the catch-up and what is held.
    pub(crate) fn begin_catching(&self, at: Revision) {
        let mut state = self.lock();
        if !state.closed && !state.ending {
            state.rows = RowsState::Catching { at, held: Vec::new(), lost: false };
        }
    }

    /// The catch-up has been queued: what was held follows it, as the
    /// queue makes room for it ([`RowsState::Draining`]).
    pub(crate) fn finish_catching(&self) {
        let mut again = false;
        {
            let mut state = self.lock();
            if !matches!(state.rows, RowsState::Catching { .. }) {
                return;
            }
            let RowsState::Catching { at, held, lost } = std::mem::replace(&mut state.rows, RowsState::Idle) else {
                return;
            };
            if lost {
                state.rows = RowsState::Behind { from: at };
                again = true;
            } else {
                state.rows = RowsState::Draining { at, held: held.into() };
                state.drain(&self.member, &self.limits);
            }
        }
        self.readable.notify_one();
        if again {
            self.nudge.notify_one();
        }
    }

    /// The copy was made afresh: whatever this client has must be checked
    /// against the record again.
    pub(crate) fn fall_behind(&self) {
        {
            let mut state = self.lock();
            // Batches still held are of the copy as it was: let go.
            if let RowsState::Draining { at, .. } = state.rows {
                state.rows = RowsState::Live { at };
            }
            if let RowsState::Live { .. } = state.rows {
                state.lag(&self.member, &self.limits);
            }
        }
        self.nudge.notify_one();
    }

    /// The socket has taken nothing for too long. While a catch-up is
    /// being sent, or has been queued and not yet all written, the client
    /// is not marked as behind: a slow line (a phone through the relay)
    /// takes the catch-up in one pass. Only its live pieces and pictures
    /// are dropped. A line that takes nothing at all is still closed after
    /// `dead`.
    pub(crate) fn stalled(&self) {
        let queued = {
            let mut state = self.lock();
            // Behind: the batches still queued are those it was behind
            // after (`Draining` that held too many), and the next catch-up
            // starts after them; kept, never dropped.
            let soft = state.catch_up_unsent > 0 || matches!(state.rows, RowsState::Catching { .. } | RowsState::Draining { .. } | RowsState::Behind { .. });
            state.drop_live(soft, &self.member, &self.limits)
        };
        if queued {
            self.readable.notify_one();
        }
    }

    /// A write that held `count` `caught_up`s ending catch-ups went out.
    pub(crate) fn catch_up_written(&self, count: u32) {
        let mut state = self.lock();
        state.catch_up_unsent = state.catch_up_unsent.saturating_sub(count);
    }

    /// One live piece of an open thread. Called with the thread's tail
    /// locked. Never waits.
    pub(crate) fn offer_piece(&self, thread: &ThreadId, seq: u64, frame: &Bytes, born: Instant) {
        let mut wake = false;
        let mut nudge = false;
        {
            let mut state = self.lock();
            if state.closed || state.ending {
                return;
            }
            let room = state.has_room(&self.limits);
            let Some(cursor) = state.threads.get(thread).copied() else {
                return;
            };
            if !cursor.open || cursor.sent >= seq {
                return;
            }
            if cursor.sent + 1 == seq && room {
                if let Some(cursor) = state.threads.get_mut(thread) {
                    cursor.sent = seq;
                }
                state.push(Entry {
                    bytes: frame.clone(),
                    kind: Kind::Pieces { thread: thread.clone(), after: seq - 1 },
                    born: Some(born),
                });
                wake = true;
            } else if !room {
                wake = state.lag(&self.member, &self.limits);
            } else {
                // It lacks earlier pieces: its own task sends them from
                // the tail, this one among them.
                nudge = true;
            }
        }
        if wake {
            self.readable.notify_one();
        }
        if nudge {
            self.nudge.notify_one();
        }
    }

    /// Sends what the client lacks of a thread's tail, if it lacks any
    /// and there is room. Called with the tail locked. `after` and `last`
    /// say what the tail holds; `make` builds the message from the piece
    /// to start after, and is told whether live pieces follow.
    pub(crate) fn top_up(&self, thread: &ThreadId, after: u64, last: u64, make: impl FnOnce(u64, bool) -> Bytes) {
        {
            let mut state = self.lock();
            if state.closed || state.ending || !state.has_room(&self.limits) {
                return;
            }
            let Some(cursor) = state.threads.get(thread).copied() else {
                return;
            };
            if !(cursor.open || cursor.warm) {
                return;
            }
            // What the client said in its hello it has of the thread
            // counts the first time, if there is that much.
            let had = if cursor.sent == 0 && cursor.claim <= last { cursor.claim } else { cursor.sent };
            if let Some(cursor) = state.threads.get_mut(thread) {
                cursor.claim = 0;
                cursor.sent = had.max(last);
            }
            if last <= had {
                return;
            }
            let bytes = make(had.max(after), cursor.open);
            state.push(Entry { bytes, kind: Kind::Pieces { thread: thread.clone(), after: had }, born: None });
        }
        self.readable.notify_one();
    }

    /// What waits next, for the writer: up to `most` messages and, past
    /// the first, up to `bytes` of them, so one write never holds more
    /// than a slow line takes in a moment. `None` when the line has ended.
    pub(crate) async fn next(&self, most: usize, bytes: usize) -> Option<Vec<Entry>> {
        loop {
            let waiting = self.readable.notified();
            tokio::pin!(waiting);
            waiting.as_mut().enable();
            {
                let mut state = self.lock();
                if state.closed {
                    return None;
                }
                if !state.queue.is_empty() {
                    let mut out = Vec::new();
                    let mut taken = 0usize;
                    while out.len() < most {
                        let Some(next) = state.queue.front() else {
                            break;
                        };
                        if !out.is_empty() && taken + next.bytes.len() > bytes {
                            break;
                        }
                        let Some(entry) = state.queue.pop_front() else {
                            break;
                        };
                        taken += entry.bytes.len();
                        state.left_queue(&entry);
                        out.push(entry);
                    }
                    // Room was made: batches held behind a catch-up take it.
                    let limits = self.limits;
                    state.drain(&self.member, &limits);
                    drop(state);
                    self.room.notify_waiters();
                    return Some(out);
                }
            }
            waiting.await;
        }
    }

    /// After a write went out: whether the client, having been behind, is
    /// reading again and should be caught up.
    pub(crate) fn wants_catch_up(&self) -> bool {
        let state = self.lock();
        matches!(state.rows, RowsState::Behind { .. }) && state.bytes <= self.limits.low
    }
}

/// Counts of what the feed has done since it started.
#[derive(Default)]
pub(crate) struct Counts {
    pub clients: AtomicU64,
    pub connected: AtomicU64,
    pub refused: AtomicU64,
    /// Frames a line that said hello could not read but that named what
    /// they were for: answered or dropped, the line kept open.
    pub unread_frames: AtomicU64,
    pub batches: AtomicU64,
    pub rows_frames: AtomicU64,
    pub rows_bytes: AtomicU64,
    pub piece_frames: AtomicU64,
    pub piece_bytes: AtomicU64,
    pub other_frames: AtomicU64,
    pub other_bytes: AtomicU64,
    pub catch_ups: AtomicU64,
    pub wholes: AtomicU64,
    pub record_reads: AtomicU64,
    pub snapshot_hits: AtomicU64,
    pub snapshot_misses: AtomicU64,
    pub lagged: AtomicU64,
    pub stalls: AtomicU64,
    pub pieces_in: AtomicU64,
    pub fills: AtomicU64,
    pub holes: AtomicU64,
    pub commands: AtomicU64,
    pub repeats: AtomicU64,
    /// From a piece reaching the feed to its write to a client's socket
    /// returning, in microseconds. Kept only when the feed is told to
    /// measure.
    pub delays: Mutex<Vec<u32>>,
}

impl Counts {
    pub(crate) fn add(counter: &AtomicU64, by: u64) {
        counter.fetch_add(by, Ordering::Relaxed);
    }

    pub(crate) fn get(counter: &AtomicU64) -> u64 {
        counter.load(Ordering::Relaxed)
    }
}

#[cfg(test)]
mod deliverables_bound {
    use super::*;

    #[test]
    fn a_slow_clients_deliverables_frames_collapse_into_one_that_says_anything_may_have_changed() {
        let limits = Limits { frames: 4, bytes: 1 << 20, held: 16, low: 2 };
        let conn = Conn::new(1, MemberId::parse("mem_01JD0000000000000000000011").unwrap(), None, limits);
        let queued = |conn: &Conn| conn.lock().queue.iter().filter(|e| matches!(e.kind, Kind::Deliverables)).map(|e| e.bytes.clone()).collect::<Vec<_>>();
        assert!(conn.push_kept(Bytes::from_static(b"answer")));
        for _ in 0..3 {
            assert!(conn.push_deliverables(Bytes::from_static(b"frame"), || panic!("room is left")));
        }
        assert_eq!(queued(&conn).len(), 3);
        // Full: however many more arrive, one frame stands for them all, and
        // what must arrive stays.
        for _ in 0..1_000 {
            assert!(conn.push_deliverables(Bytes::from_static(b"frame"), || Bytes::from_static(b"any")));
            let state = conn.lock();
            assert!(state.queue.len() <= limits.frames, "{}", state.queue.len());
            assert_eq!(state.bytes, state.queue.iter().map(|e| e.bytes.len()).sum::<usize>(), "the bytes counted are those queued");
        }
        assert_eq!(queued(&conn)[0], Bytes::from_static(b"any"));
        assert_eq!(conn.lock().queue.front().map(|e| e.bytes.clone()), Some(Bytes::from_static(b"answer")));
        conn.close();
        assert!(!conn.push_deliverables(Bytes::from_static(b"frame"), || Bytes::from_static(b"any")), "a closed line takes nothing");
    }
}

#[cfg(test)]
mod board_bound {
    use super::*;

    #[test]
    fn a_slow_clients_board_frames_collapse_into_one_gap_at_its_bound() {
        let limits = Limits { frames: 4, bytes: 1 << 20, held: 16, low: 2 };
        let conn = Conn::new(1, MemberId::parse("mem_01JD0000000000000000000011").unwrap(), None, limits);
        for from in [10u64, 20, 30, 40] {
            assert!(conn.push_board(Bytes::from_static(b"frame"), from, |_| panic!("room is left")));
        }
        assert_eq!(conn.board_queued(), [10, 20, 30, 40]);
        // Full: the next collapses every queued board frame into one gap
        // from the oldest of them.
        let mut asked = None;
        conn.push_board(Bytes::from_static(b"frame"), 50, |from| {
            asked = Some(from);
            Bytes::from_static(b"gap")
        });
        assert_eq!(asked, Some(10));
        assert_eq!(conn.board_queued(), [10]);
        // However many more arrive, the queue stays bounded.
        for n in 0..1_000u64 {
            conn.push_board(Bytes::from_static(b"frame"), 60 + n, |from| Bytes::from(format!("gap {from}")));
        }
        assert!(conn.board_queued().len() <= limits.frames, "{:?}", conn.board_queued().len());
        assert_eq!(conn.board_queued()[0], 10, "the gap still starts at the oldest seq not sent");
    }
}

#[cfg(test)]
mod pip_bound {
    use super::*;

    fn thread(n: u8) -> ThreadId {
        ThreadId::parse(&format!("thr_01JD00000000000000000000{n:02}")).unwrap()
    }

    fn opened(conn: &Conn, thread: &ThreadId) {
        conn.lock().threads.insert(thread.clone(), Cursor { open: true, wanted: true, ..Cursor::default() });
    }

    #[test]
    fn a_live_picture_goes_only_to_a_line_with_its_thread_open_and_the_last_one_wins() {
        let limits = Limits { frames: 8, bytes: 1 << 10, held: 16, low: 2 };
        let conn = Conn::new(1, MemberId::parse("mem_01JD0000000000000000000011").unwrap(), None, limits);
        let (a, b) = (thread(1), thread(2));
        // Not open here: passed over.
        assert!(!conn.push_pip(&a, Bytes::from_static(b"a1")));
        opened(&conn, &a);
        assert!(conn.push_pip(&a, Bytes::from_static(b"a1")));
        assert!(conn.push_pip(&a, Bytes::from_static(b"a2")));
        assert_eq!(conn.pips_queued(), std::slice::from_ref(&a), "only the last of a thread's waits");
        assert!(!conn.push_pip(&b, Bytes::from_static(b"b1")), "thread B is not open on this line");
        // Over half the queue: dropped, and the line does not fall behind.
        assert!(!conn.push_pip(&a, Bytes::from(vec![0u8; 600])));
        assert!(conn.pips_queued().is_empty(), "the stale one went with it");
        assert_eq!(conn.lock().lagged, 0);
        // Falling behind drops a waiting picture.
        assert!(conn.push_pip(&a, Bytes::from_static(b"a3")));
        conn.lock().lag(&conn.member, &limits);
        assert!(conn.pips_queued().is_empty());
    }

    #[test]
    fn integration_session_pictures_of_one_thread_keep_one_slot_each() {
        let limits = Limits { frames: 8, bytes: 1 << 10, held: 16, low: 2 };
        let conn = Conn::new(1, MemberId::parse("mem_01JD0000000000000000000011").unwrap(), None, limits);
        let a = thread(1);
        opened(&conn, &a);
        // Computer use and two sessions of one thread: each keeps its last.
        assert!(conn.push_pip(&a, Bytes::from_static(b"cua")));
        assert!(conn.push_pip_slot(&a, "ise_1", Bytes::from_static(b"sim1")));
        assert!(conn.push_pip_slot(&a, "ise_2", Bytes::from_static(b"sim2")));
        assert!(conn.push_pip_slot(&a, "ise_1", Bytes::from_static(b"sim1b")));
        assert_eq!(conn.pips_queued().len(), 3, "one waiting picture per source");
    }
}

#[cfg(test)]
mod slow_lines {
    use super::*;
    use std::time::Duration;

    fn member() -> MemberId {
        MemberId::parse("mem_01JD0000000000000000000011").unwrap()
    }

    fn thread(n: u8) -> ThreadId {
        ThreadId::parse(&format!("thr_01JD00000000000000000000{n:02}")).unwrap()
    }

    fn rows_state(conn: &Conn) -> &'static str {
        match conn.lock().rows {
            RowsState::Idle => "idle",
            RowsState::Catching { lost: false, .. } => "catching",
            RowsState::Catching { lost: true, .. } => "lost",
            RowsState::Draining { .. } => "draining",
            RowsState::Live { .. } => "live",
            RowsState::Behind { .. } => "behind",
        }
    }

    #[tokio::test]
    async fn one_write_takes_a_bounded_number_of_bytes_and_always_one_message() {
        let limits = Limits { frames: 1_024, bytes: 64 << 20, held: 16, low: 2 };
        let conn = Conn::new(1, member(), None, limits);
        for _ in 0..10 {
            assert!(conn.push_kept(Bytes::from(vec![0u8; 100 * 1024])));
        }
        // 100 KiB each: two fit 256 KiB, a third does not.
        let taken = conn.next(16, 256 * 1024).await.unwrap();
        assert_eq!(taken.len(), 2);
        // A message larger than the bound still goes, alone.
        let conn = Conn::new(2, member(), None, limits);
        conn.push_kept(Bytes::from(vec![0u8; 1 << 20]));
        conn.push_kept(Bytes::from_static(b"small"));
        assert_eq!(conn.next(16, 256 * 1024).await.unwrap().len(), 1);
        assert_eq!(conn.next(16, 256 * 1024).await.unwrap().len(), 1);
        // Small ones: the count bounds it.
        for _ in 0..40 {
            conn.push_kept(Bytes::from_static(b"small"));
        }
        assert_eq!(conn.next(16, 256 * 1024).await.unwrap().len(), 16);
    }

    #[test]
    fn a_slow_write_while_a_catch_up_is_sent_keeps_the_catch_up_and_what_is_held_behind_it() {
        let limits = Limits { frames: 64, bytes: 1 << 20, held: 16, low: 2 };
        let conn = Conn::new(1, member(), None, limits);
        let open = thread(1);
        conn.lock().threads.insert(open.clone(), Cursor { open: true, wanted: true, sent: 7, ..Cursor::default() });
        conn.begin_catching(Revision(10));
        assert!(conn.push_kept(Bytes::from_static(b"catch-up rows")));
        conn.offer_rows(&Arc::new(Batch::empty(Revision(10), Revision(11))));
        conn.offer_rows(&Arc::new(Batch::empty(Revision(11), Revision(12))));
        conn.offer_piece(&open, 8, &Bytes::from_static(b"piece 8"), Instant::now());
        assert!(conn.push_pip(&open, Bytes::from_static(b"picture")));

        // The socket took nothing for `stall`.
        conn.stalled();
        assert_eq!(rows_state(&conn), "catching", "a slow line still finishes its catch-up");
        assert_eq!(conn.lock().lagged, 0);
        {
            let state = conn.lock();
            let kinds: Vec<&'static str> = state.queue.iter().map(|e| match e.kind { Kind::Kept => "kept", Kind::Pieces { .. } => "pieces", Kind::Pip { .. } => "pip", _ => "other" }).collect();
            assert_eq!(kinds, ["kept"], "live pieces and pictures go; the catch-up stays");
            assert_eq!(state.threads[&open].sent, 7, "the piece dropped is sent again from the tail");
            let RowsState::Catching { held, .. } = &state.rows else { unreachable!() };
            assert_eq!(held.len(), 2);
        }
        // The catch-up ends: what was held follows it, and the line is live.
        conn.finish_catching();
        assert_eq!(rows_state(&conn), "live");
        let rows = conn.lock().queue.iter().filter(|e| matches!(e.kind, Kind::Rows { .. })).count();
        assert_eq!(rows, 2);
    }

    #[test]
    fn a_slow_write_on_a_live_line_still_marks_it_behind_once_its_catch_up_has_left() {
        let limits = Limits { frames: 64, bytes: 1 << 20, held: 16, low: 2 };
        let conn = Conn::new(1, member(), None, limits);
        conn.begin_catching(Revision(10));
        conn.lock().push(Entry { bytes: Bytes::from_static(b"caught_up"), kind: Kind::CaughtUp, born: None });
        conn.lock().catch_up_unsent += 1;
        conn.finish_catching();
        conn.offer_rows(&Arc::new(Batch::empty(Revision(10), Revision(11))));
        assert_eq!(rows_state(&conn), "live");
        // Live, but the catch-up's last frame is not written yet: a slow
        // write is still the catch-up's, and the batch after it is kept.
        conn.stalled();
        assert_eq!(rows_state(&conn), "live");
        assert_eq!(conn.lock().lagged, 0);
        assert_eq!(conn.lock().queue.len(), 2);
        // Once it has left, a slow write marks the line as behind.
        conn.catch_up_written(1);
        conn.stalled();
        assert_eq!(rows_state(&conn), "behind");
        assert_eq!(conn.lock().behind_from(), Some(Revision(10)));
        assert_eq!(conn.lock().lagged, 1);
        assert!(!conn.lock().queue.iter().any(|e| matches!(e.kind, Kind::Rows { .. })), "the live batch waiting was dropped");
    }

    #[tokio::test]
    async fn a_catch_up_ending_does_not_end_a_later_one_still_queued_behind_it() {
        let limits = Limits { frames: 64, bytes: 1 << 20, held: 16, low: 2 };
        let conn = Conn::new(1, member(), None, limits);
        // Catch-up 1 is queued and its end waits on a slow line; the client
        // goes behind, and catch-up 2 is queued behind it.
        conn.begin_catching(Revision(10));
        assert!(conn.push_caught_up(Bytes::from_static(b"caught_up 1")).await);
        conn.finish_catching();
        conn.fall_behind();
        assert_eq!(rows_state(&conn), "behind");
        conn.begin_catching(Revision(12));
        assert!(conn.push_caught_up(Bytes::from_static(b"caught_up 2")).await);
        conn.finish_catching();
        assert_eq!(rows_state(&conn), "live");
        assert_eq!(conn.lock().catch_up_unsent, 2);
        // Catch-up 1's end is written: catch-up 2's is not, so a slow write is still soft.
        conn.catch_up_written(1);
        conn.stalled();
        assert_eq!(rows_state(&conn), "live");
        assert_eq!(conn.lock().lagged, 1, "only the fall behind counted");
        // Once catch-up 2's end has left too, a slow write sends it behind.
        conn.catch_up_written(1);
        conn.stalled();
        assert_eq!(rows_state(&conn), "behind");
        // Ending the line forgets what was queued.
        conn.close();
        assert_eq!(conn.lock().catch_up_unsent, 0);
    }

    #[tokio::test]
    async fn a_live_piece_with_no_room_while_catching_up_is_sent_again_from_the_tail() {
        let limits = Limits { frames: 2, bytes: 1 << 20, held: 16, low: 0 };
        let conn = Conn::new(1, member(), None, limits);
        let open = thread(1);
        conn.lock().threads.insert(open.clone(), Cursor { open: true, wanted: true, sent: 5, ..Cursor::default() });
        conn.begin_catching(Revision(10));
        // The catch-up fills the queue.
        assert!(conn.push_wait(Bytes::from_static(b"rows 1")).await);
        assert!(conn.push_wait(Bytes::from_static(b"rows 2")).await);
        conn.offer_piece(&open, 6, &Bytes::from_static(b"piece 6"), Instant::now());
        assert_eq!(rows_state(&conn), "catching", "the catch-up goes on: nothing lost");
        assert_eq!(conn.lock().lagged, 0);
        assert_eq!(conn.lock().threads[&open].sent, 5, "the piece is not counted as sent");
        // The writer takes the queue; the tail tops the thread up from what the client has.
        assert_eq!(conn.next(16, 1 << 20).await.unwrap().len(), 2);
        conn.top_up(&open, 0, 6, |after, live| {
            assert_eq!((after, live), (5, true));
            Bytes::from_static(b"pieces 6")
        });
        let queued: Vec<u64> = conn.lock().queue.iter().filter_map(|e| match e.kind { Kind::Pieces { after, .. } => Some(after), _ => None }).collect();
        assert_eq!(queued, [5]);
        assert_eq!(conn.lock().threads[&open].sent, 6);
    }

    /// What the writer takes until the line is live, or `most` writes.
    async fn write_until_live(conn: &Conn, most: usize) -> Vec<Revision> {
        let mut froms = Vec::new();
        for _ in 0..most {
            if rows_state(conn) == "live" && conn.lock().queue.is_empty() {
                break;
            }
            for entry in conn.next(16, 128 * 1024).await.unwrap() {
                if let Kind::Rows { from } = entry.kind {
                    froms.push(from);
                }
            }
        }
        froms
    }

    /// A phone on a slow line takes minutes over its catch-up while a busy
    /// hub batches every 100 ms: the batches held behind it are room for
    /// that (`Config::held_most`), and they go into the queue only as it
    /// makes room (frames here), so batches that come once it is queued
    /// never find the queue full. It goes live once, never behind.
    #[tokio::test]
    async fn a_slow_catch_up_on_a_busy_hub_goes_live_once_and_never_behind() {
        let held = crate::Config::default().held_most;
        assert!(held >= 4_096, "room for minutes of 100 ms batches: {held}");
        let limits = Limits { frames: 1_024, bytes: 8 << 20, held, low: 512 << 10 };
        let conn = Conn::new(1, member(), None, limits);
        conn.begin_catching(Revision(1_000));
        // The catch-up's frames fill most of the queue's frames.
        for _ in 0..1_000 {
            assert!(conn.push_kept(Bytes::from_static(b"catch-up rows")));
        }
        // Five minutes of batches at 100 ms while it is written slowly: the
        // line stalls now and then, softly.
        for n in 0..3_000u64 {
            conn.offer_rows(&Arc::new(Batch::empty(Revision(1_000 + n), Revision(1_001 + n))));
            if n % 100 == 0 {
                conn.stalled();
            }
        }
        assert_eq!(rows_state(&conn), "catching");
        conn.finish_catching();
        assert_eq!(rows_state(&conn), "draining");
        assert_eq!(conn.lock().queue.len(), 1_000, "past three quarters of the bound: none queued yet");
        // Batches keep coming with the queue full, and the line stalls.
        for n in 3_000..3_100u64 {
            conn.offer_rows(&Arc::new(Batch::empty(Revision(1_000 + n), Revision(1_001 + n))));
        }
        conn.stalled();
        assert_eq!(rows_state(&conn), "draining");
        assert_eq!(conn.lock().lagged, 0);
        let froms = write_until_live(&conn, 10_000).await;
        assert_eq!(rows_state(&conn), "live");
        assert_eq!(conn.lock().lagged, 0);
        assert!(!conn.wants_catch_up(), "no second catch-up");
        let expected: Vec<Revision> = (1_000..4_100).map(Revision).collect();
        assert_eq!(froms, expected, "every batch, once, in order");
        // Live: the next batch goes straight out.
        conn.offer_rows(&Arc::new(Batch::empty(Revision(4_100), Revision(4_101))));
        assert_eq!(rows_state(&conn), "live");
        assert_eq!(conn.lock().lagged, 0);
    }

    /// The same at the queue's bound in bytes: the catch-up's last frames
    /// leave it just under, batches wait their turn behind them, and later
    /// ones join them.
    #[tokio::test]
    async fn batches_held_behind_a_catch_up_at_the_bytes_bound_go_out_as_room_comes() {
        let limits = Limits { frames: 1_024, bytes: 1 << 20, held: 64, low: 1 << 16 };
        let conn = Conn::new(1, member(), None, limits);
        conn.begin_catching(Revision(10));
        for _ in 0..4 {
            assert!(conn.push_wait(Bytes::from(vec![0u8; (1 << 18) - 64])).await);
        }
        for n in 0..20u64 {
            conn.offer_rows(&Arc::new(Batch::empty(Revision(10 + n), Revision(11 + n))));
        }
        conn.finish_catching();
        assert_eq!(rows_state(&conn), "draining");
        assert!(conn.lock().bytes < limits.bytes + 64);
        for n in 20..40u64 {
            conn.offer_rows(&Arc::new(Batch::empty(Revision(10 + n), Revision(11 + n))));
        }
        // A live piece meanwhile leaves the rows as they are.
        conn.lock().threads.insert(thread(1), Cursor { open: true, wanted: true, sent: 1, ..Cursor::default() });
        conn.offer_piece(&thread(1), 2, &Bytes::from(vec![0u8; 1 << 10]), Instant::now());
        assert_eq!(rows_state(&conn), "draining");
        let froms = write_until_live(&conn, 100).await;
        assert_eq!(rows_state(&conn), "live");
        assert_eq!(conn.lock().lagged, 0);
        assert_eq!(froms, (10..50).map(Revision).collect::<Vec<_>>());
    }

    /// A line that lost what it held while draining: three catch-up frames
    /// and three batches queued (10..13, to three quarters of 8 frames),
    /// eight more held, then one too many.
    fn lost_while_draining() -> Conn {
        let limits = Limits { frames: 8, bytes: 1 << 20, held: 8, low: 1 << 20 };
        let conn = Conn::new(1, member(), None, limits);
        conn.begin_catching(Revision(10));
        for _ in 0..3 {
            assert!(conn.push_kept(Bytes::from_static(b"catch-up rows")));
        }
        for n in 0..5u64 {
            conn.offer_rows(&Arc::new(Batch::empty(Revision(10 + n), Revision(11 + n))));
        }
        conn.finish_catching();
        assert_eq!(rows_state(&conn), "draining");
        assert_eq!(conn.lock().queue.len(), 6, "to three quarters of the bound");
        for n in 5..11u64 {
            conn.offer_rows(&Arc::new(Batch::empty(Revision(10 + n), Revision(11 + n))));
        }
        assert_eq!(rows_state(&conn), "draining", "eight held: at the bound");
        conn.offer_rows(&Arc::new(Batch::empty(Revision(21), Revision(22))));
        conn
    }

    /// Past the bound of what is held while it drains, the client is behind
    /// from the last batch queued: what is queued still goes, and the next
    /// catch-up starts after it (a delta from the copy).
    #[test]
    fn too_many_batches_while_draining_send_the_client_behind_from_the_last_queued() {
        let conn = lost_while_draining();
        assert_eq!(rows_state(&conn), "behind");
        assert_eq!(conn.lock().behind_from(), Some(Revision(13)));
        assert_eq!(conn.lock().lagged, 1);
        assert_eq!(conn.lock().queue.len(), 6, "what was queued still goes");
        assert!(conn.wants_catch_up());
    }

    /// Behind, then a slow write: the batches still queued are those the
    /// client is behind after, and stay; only live pieces go.
    #[test]
    fn a_slow_write_after_losing_while_draining_keeps_the_batches_it_is_behind_after() {
        let conn = lost_while_draining();
        let open = thread(1);
        conn.lock().threads.insert(open.clone(), Cursor { open: true, wanted: true, sent: 1, ..Cursor::default() });
        conn.lock().push(Entry { bytes: Bytes::from_static(b"piece 2"), kind: Kind::Pieces { thread: open.clone(), after: 1 }, born: None });
        conn.stalled();
        assert_eq!(rows_state(&conn), "behind");
        assert_eq!(conn.lock().behind_from(), Some(Revision(13)));
        assert_eq!(queued_froms(&conn), [Revision(10), Revision(11), Revision(12)], "the batches waiting stay");
        assert!(!conn.lock().queue.iter().any(|e| matches!(e.kind, Kind::Pieces { .. })), "the live piece went");
        assert_eq!(conn.lock().lagged, 1, "behind once");
    }

    /// The same when a live piece finds no room.
    #[test]
    fn a_piece_with_no_room_after_losing_while_draining_keeps_the_batches_it_is_behind_after() {
        let conn = lost_while_draining();
        let open = thread(1);
        conn.lock().threads.insert(open.clone(), Cursor { open: true, wanted: true, sent: 1, ..Cursor::default() });
        for _ in 0..2 {
            assert!(conn.push_kept(Bytes::from_static(b"an answer")));
        }
        assert!(!conn.lock().has_room(&conn.limits));
        conn.offer_piece(&open, 2, &Bytes::from_static(b"piece 2"), Instant::now());
        assert_eq!(rows_state(&conn), "behind");
        assert_eq!(conn.lock().behind_from(), Some(Revision(13)));
        assert_eq!(queued_froms(&conn), [Revision(10), Revision(11), Revision(12)]);
        assert_eq!(conn.lock().threads[&open].sent, 1, "the piece is sent again from the tail");
    }

    /// The window the feed works in: it reads where the client is behind
    /// from, plans a catch-up from there, and only then holds batches for
    /// it. A slow write in between leaves what is queued, so the catch-up
    /// follows exactly after the batches still on their way.
    #[test]
    fn a_slow_write_between_reading_behind_and_catching_up_leaves_no_gap() {
        let conn = lost_while_draining();
        let from = conn.lock().behind_from().unwrap();
        assert_eq!(from, Revision(13));
        conn.stalled();
        conn.begin_catching(from);
        assert!(conn.push_kept(Bytes::from_static(b"the next catch-up")));
        let order: Vec<String> = conn
            .lock()
            .queue
            .iter()
            .map(|e| match e.kind {
                Kind::Rows { from } => format!("rows {}", from.0),
                _ => String::from_utf8_lossy(&e.bytes).into_owned(),
            })
            .collect();
        assert_eq!(order, ["catch-up rows", "catch-up rows", "catch-up rows", "rows 10", "rows 11", "rows 12", "the next catch-up"]);
    }

    /// The `from` of each batch queued, in order.
    fn queued_froms(conn: &Conn) -> Vec<Revision> {
        conn.lock().queue.iter().filter_map(|e| match e.kind { Kind::Rows { from } => Some(from), _ => None }).collect()
    }

    /// While a long backlog of held batches drains, what the client asks
    /// (an answer, a page, the rows of a thread it opens) and its live
    /// pieces still find room at once: held batches take three quarters of
    /// the queue at most, and take it again as the writer makes room.
    #[tokio::test]
    async fn an_answer_is_queued_at_once_while_a_long_backlog_drains() {
        let limits = Limits { frames: 64, bytes: 1 << 20, held: 4_096, low: 1 << 16 };
        let conn = Conn::new(1, member(), None, limits);
        let open = thread(1);
        conn.lock().threads.insert(open.clone(), Cursor { open: true, wanted: true, sent: 1, ..Cursor::default() });
        conn.begin_catching(Revision(10));
        for _ in 0..10 {
            assert!(conn.push_kept(Bytes::from_static(b"catch-up rows")));
        }
        for n in 0..1_000u64 {
            conn.offer_rows(&Arc::new(Batch::empty(Revision(10 + n), Revision(11 + n))));
        }
        conn.finish_catching();
        assert_eq!(rows_state(&conn), "draining");
        assert_eq!(conn.lock().queue.len(), 48, "three quarters of 64");
        let answered = tokio::time::timeout(Duration::from_millis(50), conn.push_wait(Bytes::from_static(b"an answer"))).await;
        assert_eq!(answered.ok(), Some(true), "queued at once, not after the backlog");
        conn.offer_piece(&open, 2, &Bytes::from_static(b"piece 2"), Instant::now());
        assert_eq!(conn.lock().threads[&open].sent, 2, "a live piece is queued too");
        // The writer takes some: held batches take the room again, to three
        // quarters, and an answer still goes in at once.
        conn.next(16, 1 << 20).await.unwrap();
        assert_eq!(conn.lock().queue.len(), 48);
        let answered = tokio::time::timeout(Duration::from_millis(50), conn.push_wait(Bytes::from_static(b"another"))).await;
        assert_eq!(answered.ok(), Some(true));
        // A writer waiting on a full queue is let go when room is made.
        for _ in 0..15 {
            conn.push_kept(Bytes::from_static(b"filler"));
        }
        assert!(!conn.lock().has_room(&conn.limits));
        let waiting = conn.push_wait(Bytes::from_static(b"waits for room"));
        tokio::pin!(waiting);
        assert!(tokio::time::timeout(Duration::from_millis(20), &mut waiting).await.is_err(), "no room yet");
        let (taken, waited) = tokio::join!(conn.next(16, 1 << 20), tokio::time::timeout(Duration::from_secs(1), &mut waiting));
        assert!(taken.is_some());
        assert_eq!(waited.ok(), Some(true), "room made below the bound lets it in");
        assert_eq!(conn.lock().lagged, 0);
        let froms = write_until_live(&conn, 1_000).await;
        assert_eq!(rows_state(&conn), "live");
        // The first batches went out with the writes above; the rest follow
        // each once, in order, to the last.
        assert_eq!(froms.last(), Some(&Revision(1_009)));
        assert!(froms.windows(2).all(|pair| pair[1].0 == pair[0].0 + 1), "every batch once, in order");
        assert_eq!(conn.lock().lagged, 0);
    }

    /// A slow write while draining drops the live pieces waiting, and the
    /// held batches take the room made.
    #[test]
    fn a_slow_write_while_draining_lets_held_batches_take_the_room_it_made() {
        let limits = Limits { frames: 8, bytes: 1 << 20, held: 64, low: 1 << 20 };
        let conn = Conn::new(1, member(), None, limits);
        let open = thread(1);
        conn.lock().threads.insert(open.clone(), Cursor { open: true, wanted: true, sent: 1, ..Cursor::default() });
        conn.begin_catching(Revision(10));
        conn.lock().push(Entry { bytes: Bytes::from_static(b"piece 2"), kind: Kind::Pieces { thread: open.clone(), after: 1 }, born: None });
        for _ in 0..5 {
            assert!(conn.push_kept(Bytes::from_static(b"catch-up rows")));
        }
        for n in 0..5u64 {
            conn.offer_rows(&Arc::new(Batch::empty(Revision(10 + n), Revision(11 + n))));
        }
        conn.finish_catching();
        assert_eq!(conn.lock().queue.len(), 6, "three quarters of 8");
        conn.stalled();
        assert_eq!(rows_state(&conn), "draining");
        let rows = conn.lock().queue.iter().filter(|e| matches!(e.kind, Kind::Rows { .. })).count();
        assert_eq!(rows, 1, "the piece's room went to a held batch");
        assert!(!conn.lock().queue.iter().any(|e| matches!(e.kind, Kind::Pieces { .. })));
    }

    #[test]
    fn too_many_batches_held_behind_a_catch_up_still_send_the_client_behind() {
        let limits = Limits { frames: 64, bytes: 1 << 20, held: 4, low: 2 };
        let conn = Conn::new(1, member(), None, limits);
        conn.begin_catching(Revision(10));
        for n in 0..6u64 {
            conn.offer_rows(&Arc::new(Batch::empty(Revision(10 + n), Revision(11 + n))));
        }
        assert_eq!(rows_state(&conn), "lost");
        conn.finish_catching();
        assert_eq!(rows_state(&conn), "behind");
        // From the catch-up's own revision: what comes next is a delta
        // from the copy, never everything again.
        assert_eq!(conn.lock().behind_from(), Some(Revision(10)));
    }
}

/// Review 1 P2-5: a terminal's output on a line keeps within the line's own
/// terminal budget, far below its whole queue, so a chatty terminal is told
/// it lagged before it starves the line's other sync; what is written frees
/// the budget again; a push that waits for room is let in once room is made.
#[cfg(test)]
mod terminal_budget {
    use super::*;

    fn line(limits: Limits) -> Arc<Conn> {
        Arc::new(Conn::new(1, MemberId::parse("mem_01JD0000000000000000000011").unwrap(), None, limits))
    }

    #[test]
    fn terminal_output_keeps_within_its_frames_and_bytes() {
        let conn = line(Limits { frames: 1_024, bytes: 8 * 1024 * 1024, held: 16, low: 2 });
        let mut pushed = 0;
        while conn.try_push_terminal(Bytes::from_static(b"echo")) {
            pushed += 1;
            assert!(pushed <= TERMINAL_FRAMES_MOST, "past its frames");
        }
        assert_eq!(pushed, TERMINAL_FRAMES_MOST);
        // The line's other sync still has the rest of the queue.
        assert!(conn.try_push_kept(Bytes::from_static(b"an answer")));

        let conn = line(Limits { frames: 1_024, bytes: 8 * 1024 * 1024, held: 16, low: 2 });
        let piece = Bytes::from(vec![b'x'; 64 * 1024]);
        let mut pushed = 0;
        while conn.try_push_terminal(piece.clone()) {
            pushed += 1;
        }
        assert_eq!(pushed, TERMINAL_BYTES_MOST / piece.len());
        assert_eq!(conn.terminal_queued(), (pushed, pushed * piece.len()));
        // What is written frees the budget.
        let written = conn.lock().queue.pop_front().unwrap();
        conn.lock().left_queue(&written);
        assert!(conn.try_push_terminal(piece.clone()));
        // What ends the line frees it all.
        conn.close();
        assert_eq!(conn.terminal_queued(), (0, 0));
    }

    #[tokio::test]
    async fn a_waiting_push_is_let_in_once_room_is_made() {
        let conn = line(Limits { frames: 1_024, bytes: 8 * 1024 * 1024, held: 16, low: 2 });
        while conn.try_push_terminal(Bytes::from_static(b"k")) {}
        let waiting = {
            let conn = conn.clone();
            tokio::spawn(async move { conn.push_terminal_wait(Bytes::from_static(b"replay"), &|| true).await })
        };
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(!waiting.is_finished(), "let in with no room");
        // The writer takes some: room is made.
        let taken = conn.next(16, 1 << 20).await.unwrap();
        assert_eq!(taken.len(), 16);
        assert_eq!(tokio::time::timeout(std::time::Duration::from_secs(5), waiting).await.unwrap().unwrap(), Queued::Sent);
        // Its sender no longer wants it once room is made: nothing queued.
        while conn.try_push_terminal(Bytes::from_static(b"k")) {}
        let wanted = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let waiting = {
            let (conn, wanted) = (conn.clone(), wanted.clone());
            tokio::spawn(async move { conn.push_terminal_wait(Bytes::from_static(b"stale"), &move || wanted.load(std::sync::atomic::Ordering::SeqCst)).await })
        };
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        wanted.store(false, std::sync::atomic::Ordering::SeqCst);
        let queued_before = conn.terminal_queued();
        conn.next(16, 1 << 20).await.unwrap();
        assert_eq!(tokio::time::timeout(std::time::Duration::from_secs(5), waiting).await.unwrap().unwrap(), Queued::Withdrawn);
        assert_eq!(conn.terminal_queued().0, queued_before.0 - 16, "a withdrawn frame was queued");
        // A line that ends lets a waiting push go.
        while conn.try_push_terminal(Bytes::from_static(b"k")) {}
        let waiting = {
            let conn = conn.clone();
            tokio::spawn(async move { conn.push_terminal_wait(Bytes::from_static(b"replay"), &|| true).await })
        };
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        conn.close();
        assert_eq!(tokio::time::timeout(std::time::Duration::from_secs(5), waiting).await.unwrap().unwrap(), Queued::Ended);
    }
}
