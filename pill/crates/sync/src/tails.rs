//! The last screenful of every thread some client holds.
//!
//! For a thread a client has on screen, or that is kept warm for one, the
//! feed keeps the thread's last pieces in memory: read once from the hub
//! when the first client takes an interest, then kept current from the
//! pieces as they arrive. Every client is served from that tail, so a
//! thread that is warm opens with no read at all.
//!
//! The tail has no gap. A piece that arrives ahead of the next one makes
//! the feed read what is missing before it takes it. So what a client is
//! sent from the tail and what it is sent live can neither overlap nor
//! leave a hole: both are the same list, and each client has a mark in it.
//!
//! A tail is bounded by pieces and by bytes. What falls off its start is
//! still in the hub and is asked for by range.
//!
//! A tail the last client let go of is idle: kept, and kept current, for
//! whoever comes back to the thread, so that opens with no read either. The
//! idle ones are bounded by number and by bytes; past either, the one idle
//! longest goes first. Kept only while it is what the hub's store says: one
//! that was never read, or whose listener the hub let go, is not.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

use bytes::Bytes;
use pill_proto::client::{join, FeedFrame, OnePiece, Piece, Pieces as PiecesFrame};
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{EntryFrame, TurnMark};
use pill_proto::ThreadId;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::codec::{encode, json_len, Packing};
use crate::conn::{Conn, Counts};
use crate::needs::{Listening, Pieces};

/// How a tail is kept.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Keeping {
    /// The most stored pieces in a tail: a screenful.
    pub pieces: usize,
    /// The most bytes of them, the last piece always kept.
    pub bytes: usize,
    /// How often a missing piece is asked for again before the tail starts
    /// anew after it, and how long between.
    pub fill_tries: u32,
    pub fill_wait: Duration,
    pub packing: Packing,
    /// The most tails kept that no client holds, and the most bytes of
    /// them. None: a tail goes with its last client.
    pub idle_tails: usize,
    pub idle_bytes: usize,
}

/// Whether a tail has been read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Ready {
    Reading,
    Yes,
    Failed(String),
}

struct Held {
    piece: Piece,
    size: usize,
}

pub(crate) struct Inner {
    /// The number of the piece before the first one held.
    after: u64,
    held: VecDeque<Held>,
    bytes: usize,
    /// The tail has been read from the hub once.
    read: bool,
    /// The clients that have the thread on screen.
    open: HashMap<u64, Arc<Conn>>,
    /// The whole tail as the message a client is sent, warm and live, once
    /// one was. Let go of with any change to what is held.
    whole: [Option<Bytes>; 2],
}

impl Inner {
    fn new() -> Inner {
        Inner { after: 0, held: VecDeque::new(), bytes: 0, read: false, open: HashMap::new(), whole: [None, None] }
    }

    fn last(&self) -> u64 {
        self.held.back().map_or(self.after, |held| held.piece.seq)
    }

    fn push(&mut self, piece: Piece, keeping: &Keeping) {
        self.whole = [None, None];
        if piece.retract && piece.block != 0 {
            self.retract(piece.block);
        }
        let size = json_len(&piece);
        self.bytes += size;
        self.held.push_back(Held { piece, size });
        while self.held.len() > 1 && (self.held.len() > keeping.pieces || self.bytes > keeping.bytes) {
            if let Some(dropped) = self.held.pop_front() {
                self.bytes -= dropped.size;
                self.after = dropped.piece.seq;
            }
        }
    }

    /// The text and thinking of `block` are taken back: each such piece
    /// held is held in its place as one that takes the block back, as the
    /// hub's store now keeps it, so a client sent the tail later draws
    /// nothing of them and its numbers still run on with no gap.
    fn retract(&mut self, block: u64) {
        for held in self.held.iter_mut() {
            let piece = &mut held.piece;
            if piece.block != block || piece.turn.is_some() || !matches!(piece.entry, Some(EntryBody::Text { .. } | EntryBody::Thinking { .. })) {
                continue;
            }
            piece.entry = None;
            piece.open = false;
            piece.retract = true;
            let size = json_len(piece);
            self.bytes = self.bytes - held.size + size;
            held.size = size;
        }
    }

    /// Starts the tail anew after `after`.
    fn restart(&mut self, after: u64) {
        self.whole = [None, None];
        self.held.clear();
        self.bytes = 0;
        self.after = after;
    }

    /// The pieces above `from`, text joined with text within a block.
    fn joined(&self, from: u64) -> Vec<Piece> {
        join(self.held.iter().filter(|held| held.piece.seq > from).map(|held| held.piece.clone()))
    }
}

pub(crate) struct Tail {
    pub thread: ThreadId,
    inner: Mutex<Inner>,
    ready: watch::Sender<Ready>,
    keeping: Keeping,
}

impl Tail {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Waits until the tail has been read, `within` at most. An error
    /// says why it could not be.
    pub(crate) async fn ready(&self, within: Duration) -> Result<(), String> {
        let mut ready = self.ready.subscribe();
        let read = async {
            loop {
                match &*ready.borrow_and_update() {
                    Ready::Yes => return Ok(()),
                    Ready::Failed(why) => return Err(why.clone()),
                    Ready::Reading => {}
                }
                if ready.changed().await.is_err() {
                    return Err("the thread is no longer held".into());
                }
            }
        };
        match tokio::time::timeout(within, read).await {
            Ok(read) => read,
            Err(_) => Err("the thread's pieces could not be read in time".into()),
        }
    }

    /// What the tail holds above `from`, as a message. The whole tail is
    /// made once for as long as it stays the same.
    fn frame(&self, inner: &mut Inner, from: u64, live: bool) -> Bytes {
        let whole = from == inner.after;
        if let Some(made) = inner.whole[usize::from(live)].as_ref().filter(|_| whole) {
            return made.clone();
        }
        let frame = FeedFrame::Pieces(PiecesFrame {
            thread: self.thread.clone(),
            after: from,
            pieces: inner.joined(from),
            req: None,
            live,
            has_older: false,
            has_newer: false,
            window: false,
        });
        let bytes = encode(&frame, self.keeping.packing);
        if whole {
            inner.whole[usize::from(live)] = Some(bytes.clone());
        }
        bytes
    }

    /// Puts the thread on a client's screen: sends what the client lacks
    /// of the tail, and from then on each piece as it arrives. `have` is
    /// the last piece the client says it has, `opening` which of its
    /// openings this is. Does nothing if the client no longer wants the
    /// thread, or has opened it again since.
    pub(crate) fn attach(&self, conn: &Arc<Conn>, have: u64, opening: u32) {
        let mut inner = self.lock();
        let last = inner.last();
        let from;
        {
            let mut guard = conn.lock();
            let state = &mut *guard;
            if state.closed {
                return;
            }
            let Some(cursor) = state.threads.get_mut(&self.thread) else {
                return;
            };
            if !cursor.wanted || cursor.opening != opening {
                return;
            }
            // A client that says it has nothing is sent the tail whole.
            // One that has no more than this line has sent it is sent
            // what follows that: what was on its way when it asked is not
            // sent again. One that has more than there is holds pieces of
            // a list that is gone, and is sent the tail whole. Any other
            // is sent what follows the last piece it has.
            from = match have {
                0 => 0,
                have if have <= cursor.sent => cursor.sent,
                have if have > last => 0,
                have => have,
            };
            cursor.open = true;
            cursor.claim = 0;
            cursor.sent = last.max(from);
        }
        let from = from.max(inner.after);
        let bytes = self.frame(&mut inner, from, true);
        inner.open.insert(conn.id, conn.clone());
        // Queued with the tail still locked, so no live piece can be
        // queued ahead of it.
        conn.push_kept(bytes);
    }

    /// The clients that have the thread on screen now.
    pub(crate) fn open_conns(&self) -> Vec<Arc<Conn>> {
        self.lock().open.values().cloned().collect()
    }

    /// Takes the thread off a client's screen.
    pub(crate) fn detach(&self, conn: &Conn) {
        self.lock().open.remove(&conn.id);
    }

    /// Sends a client what it lacks of the tail, if anything.
    pub(crate) fn top_up(&self, conn: &Conn) {
        let mut inner = self.lock();
        conn.top_up(&self.thread, inner.after, inner.last(), |from, live| self.frame(&mut inner, from, live));
    }

    /// What the tail holds: the piece before its first, its last, how
    /// many, and their bytes.
    pub(crate) fn holds(&self) -> (u64, u64, usize, usize) {
        let inner = self.lock();
        (inner.after, inner.last(), inner.held.len(), inner.bytes)
    }

    /// The bytes it takes: its pieces, and the messages made of them.
    fn weight(&self) -> usize {
        let inner = self.lock();
        inner.bytes + inner.whole.iter().flatten().map(Bytes::len).sum::<usize>()
    }
}

struct Kept {
    tail: Arc<Tail>,
    /// How many clients hold it, on screen or warm.
    held_by: usize,
    /// Set while none does.
    idle: Option<Idle>,
    /// The hub let its listener go: what it holds may since have been
    /// written over in the store, so it goes with its last client.
    stale: bool,
    task: JoinHandle<()>,
}

/// An idle tail's place in the order they became idle, and the bytes counted
/// for it.
#[derive(Clone, Copy)]
struct Idle {
    since: u64,
    bytes: usize,
}

#[derive(Default)]
struct All {
    by_thread: HashMap<ThreadId, Kept>,
    /// The idle ones, the one idle longest first, and their bytes.
    idle: BTreeMap<u64, ThreadId>,
    idle_bytes: usize,
    /// The last place given out in that order.
    since: u64,
    /// The feed stopped: nothing is kept idle any more.
    stopped: bool,
}

impl All {
    /// Ends a tail, held or not.
    fn end(&mut self, thread: &ThreadId) {
        if let Some(gone) = self.by_thread.remove(thread) {
            gone.task.abort();
            if let Some(idle) = gone.idle {
                self.no_longer_idle(idle);
            }
        }
    }

    fn no_longer_idle(&mut self, idle: Idle) {
        self.idle.remove(&idle.since);
        self.idle_bytes -= idle.bytes;
    }

    /// Ends idle tails, the one idle longest first, until the rest fit.
    fn fit(&mut self, keeping: &Keeping) {
        while self.idle.len() > keeping.idle_tails || self.idle_bytes > keeping.idle_bytes {
            let Some(oldest) = self.idle.values().next().cloned() else {
                return;
            };
            self.end(&oldest);
        }
    }
}

fn all_of(all: &Mutex<All>) -> MutexGuard<'_, All> {
    all.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Every tail the feed keeps.
pub(crate) struct Tails {
    /// Locked before a tail, never while one is.
    all: Arc<Mutex<All>>,
    pieces: Arc<dyn Pieces>,
    keeping: Keeping,
    counts: Arc<Counts>,
}

impl Tails {
    pub(crate) fn new(pieces: Arc<dyn Pieces>, keeping: Keeping, counts: Arc<Counts>) -> Tails {
        Tails { all: Arc::default(), pieces, keeping, counts }
    }

    fn lock(&self) -> MutexGuard<'_, All> {
        all_of(&self.all)
    }

    /// A client takes an interest in a thread. The tail is read if none is
    /// kept, held or idle.
    pub(crate) fn hold(&self, thread: &ThreadId) -> Arc<Tail> {
        let mut all = self.lock();
        if let Some(found) = all.by_thread.get_mut(thread) {
            found.held_by += 1;
            let tail = found.tail.clone();
            if let Some(idle) = found.idle.take() {
                all.no_longer_idle(idle);
            }
            return tail;
        }
        let tail = Arc::new(Tail {
            thread: thread.clone(),
            inner: Mutex::new(Inner::new()),
            ready: watch::channel(Ready::Reading).0,
            keeping: self.keeping,
        });
        let task = tokio::spawn(keep(tail.clone(), self.pieces.clone(), self.counts.clone(), Arc::downgrade(&self.all)));
        all.by_thread.insert(thread.clone(), Kept { tail: tail.clone(), held_by: 1, idle: None, stale: false, task });
        tail
    }

    /// A client's interest in a thread ended. With the last, the tail
    /// becomes idle; one that is not whole, or may not be what the store
    /// says, ends.
    pub(crate) fn release(&self, thread: &ThreadId) {
        let mut guard = self.lock();
        let all = &mut *guard;
        let Some(found) = all.by_thread.get_mut(thread) else {
            return;
        };
        found.held_by = found.held_by.saturating_sub(1);
        if found.held_by > 0 || found.idle.is_some() {
            return;
        }
        if all.stopped || found.stale || *found.tail.ready.borrow() != Ready::Yes {
            all.end(thread);
            return;
        }
        all.since += 1;
        let idle = Idle { since: all.since, bytes: found.tail.weight() };
        found.idle = Some(idle);
        all.idle.insert(idle.since, thread.clone());
        all.idle_bytes += idle.bytes;
        all.fit(&self.keeping);
    }

    /// Ends a thread's tail if no client holds it: nobody is likely to come
    /// back to the thread.
    pub(crate) fn evict_idle(&self, thread: &ThreadId) {
        let mut all = self.lock();
        if all.by_thread.get(thread).is_some_and(|kept| kept.idle.is_some()) {
            all.end(thread);
        }
    }

    /// The threads whose tails are idle, the one idle longest first.
    pub(crate) fn idle(&self) -> Vec<ThreadId> {
        self.lock().idle.values().cloned().collect()
    }

    pub(crate) fn get(&self, thread: &ThreadId) -> Option<Arc<Tail>> {
        self.lock().by_thread.get(thread).map(|kept| kept.tail.clone())
    }

    /// How many tails are kept, how many of them are idle, and the bytes of
    /// the pieces of all.
    pub(crate) fn size(&self) -> (usize, usize, usize) {
        let all = self.lock();
        (all.by_thread.len(), all.idle.len(), all.by_thread.values().map(|kept| kept.tail.holds().3).sum())
    }

    pub(crate) fn stop(&self) {
        let mut all = self.lock();
        for kept in all.by_thread.values() {
            kept.task.abort();
        }
        *all = All { stopped: true, ..All::default() };
    }
}

/// Counts an idle tail's bytes again after it took a piece, and ends idle
/// tails if they no longer fit.
fn recount(all: &Weak<Mutex<All>>, tail: &Arc<Tail>) {
    let Some(all) = all.upgrade() else {
        return;
    };
    let mut guard = all_of(&all);
    let all = &mut *guard;
    let Some(idle) = all.by_thread.get_mut(&tail.thread).filter(|kept| Arc::ptr_eq(&kept.tail, tail)).and_then(|kept| kept.idle.as_mut()) else {
        return;
    };
    let bytes = tail.weight();
    all.idle_bytes = all.idle_bytes - idle.bytes + bytes;
    idle.bytes = bytes;
    all.fit(&tail.keeping);
}

/// The hub let a tail's listener go. An idle tail ends; one that is held is
/// kept for those who hold it and no longer. Returns whether it is held.
fn unheard(all: &Weak<Mutex<All>>, tail: &Arc<Tail>) -> bool {
    let Some(all) = all.upgrade() else {
        return true;
    };
    let mut all = all_of(&all);
    let Some(kept) = all.by_thread.get_mut(&tail.thread).filter(|kept| Arc::ptr_eq(&kept.tail, tail)) else {
        return false;
    };
    if kept.idle.is_some() {
        all.end(&tail.thread);
        return false;
    }
    kept.stale = true;
    true
}

/// Reads a thread's tail and keeps it current until the task is ended.
async fn keep(tail: Arc<Tail>, pieces: Arc<dyn Pieces>, counts: Arc<Counts>, all: Weak<Mutex<All>>) {
    let mut wait = LISTEN_AGAIN;
    loop {
        // Listening before reading, so nothing arrives between the two
        // unseen. The hub says which piece was its last when the listening
        // began: the tail is read until it has that one.
        let Listening { last, pieces: mut live } = pieces.live(&tail.thread);
        if let Err(why) = read_end(&tail, &pieces, &counts, last).await {
            // Those waiting are told. It is tried again for whoever asks
            // next.
            tail.ready.send_replace(Ready::Failed(why));
            tokio::time::sleep(Duration::from_secs(2)).await;
            tail.ready.send_replace(Ready::Reading);
            continue;
        }
        tail.ready.send_if_modified(|ready| {
            let changed = *ready != Ready::Yes;
            *ready = Ready::Yes;
            changed
        });
        while let Some(piece) = live.recv().await {
            wait = LISTEN_AGAIN;
            let born = Instant::now();
            Counts::add(&counts.pieces_in, 1);
            take(&tail, &pieces, &counts, &piece, born).await;
            recount(&all, &tail);
        }
        if !unheard(&all, &tail) {
            return;
        }
        // The hub let the listener go: it had no room for a piece, pieces
        // it had passed on were written over, or its own side started
        // again. Listen again, which reads what passed in
        // between. A listener let go again and again is taken up more
        // slowly.
        tokio::time::sleep(wait).await;
        wait = (wait * 2).min(Duration::from_secs(5));
        Counts::add(&counts.fills, 1);
    }
}

/// How long after the hub let a listener go the feed listens again.
const LISTEN_AGAIN: Duration = Duration::from_millis(100);

/// Reads the end of the thread until the tail has the piece numbered
/// `upto`. A hub whose reads return only what is written is asked again
/// for a short while. A tail that was read before takes what it lacks;
/// when more is missing than a tail holds, it starts anew at what was
/// read. An error only when the tail has never been read and cannot be.
async fn read_end(tail: &Arc<Tail>, pieces: &Arc<dyn Pieces>, counts: &Arc<Counts>, upto: u64) -> Result<(), String> {
    let keeping = tail.keeping;
    let mut failed = None;
    for attempt in 0..keeping.fill_tries.max(1) {
        if attempt > 0 {
            tokio::time::sleep(keeping.fill_wait).await;
        }
        match pieces.before(tail.thread.clone(), u64::MAX, keeping.pieces).await {
            Ok(read) => {
                failed = None;
                // A thread whose last piece ends a turn: that end mark says
                // the thread's newest channel send, read before the tail is
                // locked. An earlier turn's end says nothing: the newest
                // send now may be a later turn's.
                let end = match read.last() {
                    Some(last) if ends_turn(last) => Some((last.seq, pieces.sent_seq(&tail.thread).await)),
                    _ => None,
                };
                let born = Instant::now();
                let mut inner = tail.lock();
                if !inner.read {
                    seed(&mut inner, &read, &keeping, end);
                    inner.read = true;
                } else if read.first().is_some_and(|first| first.seq > inner.last() + 1) {
                    seed(&mut inner, &read, &keeping, end);
                    Counts::add(&counts.holes, 1);
                    nudge_open(&inner);
                } else {
                    for found in &read {
                        if found.seq == inner.last() + 1 {
                            append(tail, &mut inner, found, sent_seq_of(found, end), born, &keeping);
                        }
                    }
                }
                if inner.last() >= upto {
                    return Ok(());
                }
            }
            Err(why) => failed = Some(why),
        }
    }
    match failed {
        Some(why) if !tail.lock().read => Err(why),
        // Read, but short of the hub's last piece: the next piece to
        // arrive shows what is missing.
        _ => Ok(()),
    }
}

/// Starts the tail anew at what was read. `end`, when said, is the number of
/// the piece that ends a turn and the thread's newest channel send to stamp
/// on it.
fn seed(inner: &mut Inner, read: &[EntryFrame], keeping: &Keeping, end: Option<(u64, Option<u64>)>) {
    let first = read.first().map_or(1, |piece| piece.seq);
    inner.restart(first.saturating_sub(1));
    for piece in read {
        if piece.seq == inner.last() + 1 {
            inner.push(stamped(piece, sent_seq_of(piece, end)), keeping);
        }
    }
}

/// The piece ends a turn.
fn ends_turn(piece: &EntryFrame) -> bool {
    matches!(piece.turn, Some(TurnMark::Ended { .. }))
}

/// What `end` says of `piece`: the newest send, for the end mark it names
/// alone.
fn sent_seq_of(piece: &EntryFrame, end: Option<(u64, Option<u64>)>) -> Option<u64> {
    end.filter(|(seq, _)| *seq == piece.seq).and_then(|(_, sent_seq)| sent_seq)
}

/// A stored piece as a client is sent it, with the newest send its end mark
/// says.
fn stamped(stored: &EntryFrame, sent_seq: Option<u64>) -> Piece {
    let mut piece = Piece::of(stored);
    piece.sent_seq = sent_seq;
    piece
}

/// Takes one piece that arrived: reads what is missing before it, adds it
/// to the tail and passes it on to every client that has the thread on
/// screen.
async fn take(tail: &Arc<Tail>, pieces: &Arc<dyn Pieces>, counts: &Arc<Counts>, piece: &EntryFrame, born: Instant) {
    let keeping = tail.keeping;
    let mut last = tail.lock().last();
    if piece.seq <= last {
        return;
    }
    if piece.seq > last + 1 {
        Counts::add(&counts.fills, 1);
        let missing = piece.seq - last - 1;
        if missing as usize > keeping.pieces {
            // More is missing than a tail holds: read the end afresh.
            if let Ok(read) = pieces.before(tail.thread.clone(), piece.seq, keeping.pieces).await {
                let mut inner = tail.lock();
                if read.first().is_some_and(|first| first.seq > inner.last() + 1) {
                    seed(&mut inner, &read, &keeping, None);
                    Counts::add(&counts.holes, 1);
                    nudge_open(&inner);
                }
            }
        }
        for attempt in 0..keeping.fill_tries.max(1) {
            last = tail.lock().last();
            if last + 1 >= piece.seq {
                break;
            }
            if attempt > 0 {
                tokio::time::sleep(keeping.fill_wait).await;
            }
            let want = (piece.seq - last - 1) as usize;
            if let Ok(read) = pieces.after(tail.thread.clone(), last, want).await {
                let mut inner = tail.lock();
                for found in &read {
                    if found.seq == inner.last() + 1 && found.seq < piece.seq {
                        append(tail, &mut inner, found, None, born, &keeping);
                    }
                }
            }
        }
    }
    // A turn's end says the thread's newest channel send. Every send of
    // the turn was kept before the turn could end, so this holds them all.
    // Read before the tail is locked; `keep` takes one piece at a time, so
    // the pieces stay in order.
    let sent_seq = if ends_turn(piece) { pieces.sent_seq(&tail.thread).await } else { None };
    let mut inner = tail.lock();
    let last = inner.last();
    if piece.seq <= last {
        return;
    }
    if piece.seq > last + 1 {
        // The pieces before it did not come. The tail starts anew at this
        // one, and a client that had the earlier ones is shown where the
        // hole is by the number its next pieces start after.
        Counts::add(&counts.holes, 1);
        inner.restart(piece.seq - 1);
        inner.push(stamped(piece, sent_seq), &keeping);
        nudge_open(&inner);
        return;
    }
    append(tail, &mut inner, piece, sent_seq, born, &keeping);
}

fn nudge_open(inner: &Inner) {
    for conn in inner.open.values() {
        conn.nudge();
    }
}

/// Adds the next piece to the tail and offers it to every client that has
/// the thread on screen, as one message made once.
fn append(tail: &Tail, inner: &mut Inner, stored: &EntryFrame, sent_seq: Option<u64>, born: Instant, keeping: &Keeping) {
    let piece = stamped(stored, sent_seq);
    if !inner.open.is_empty() {
        let frame = FeedFrame::Piece(OnePiece { thread: tail.thread.clone(), p: piece.clone() });
        let bytes = encode(&frame, keeping.packing);
        for conn in inner.open.values() {
            conn.offer_piece(&tail.thread, piece.seq, &bytes, born);
        }
    }
    inner.push(piece, keeping);
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::transcript::EntryBody;
    use pill_proto::TypedId;

    fn keeping(pieces: usize, bytes: usize) -> Keeping {
        Keeping {
            pieces,
            bytes,
            fill_tries: 1,
            fill_wait: Duration::from_millis(1),
            packing: Packing::default(),
            idle_tails: 128,
            idle_bytes: 16 << 20,
        }
    }

    fn text(seq: u64, block: u64, words: &str) -> Piece {
        Piece {
            seq,
            first: 0,
            at: 0,
            block,
            open: true,
            entry: Some(EntryBody::Text { text: words.into() }),
            turn: None,
            ask: None,
            retract: false,
            sent_seq: None,
        }
    }

    #[test]
    fn a_tail_keeps_the_last_pieces_and_says_where_it_starts() {
        let keeping = keeping(3, 1 << 20);
        let mut inner = Inner::new();
        for seq in 1..=5 {
            inner.push(text(seq, 1, "w "), &keeping);
        }
        assert_eq!((inner.after, inner.last(), inner.held.len()), (2, 5, 3));
        // Joined, it is one piece that says which stored pieces it holds.
        let joined = inner.joined(inner.after);
        assert_eq!(joined.len(), 1);
        assert_eq!((joined[0].first(), joined[0].seq), (3, 5));
        assert_eq!(inner.joined(4).len(), 1);
        assert_eq!(inner.joined(4)[0].first(), 5);
        assert!(inner.joined(5).is_empty());
    }

    /// A piece that takes a block back: the tail holds each text and
    /// thinking piece of it as taken back, in its place, and only those;
    /// what it sends after reads as one piece that takes the block back.
    #[test]
    fn a_retract_leaves_the_tail_whole_with_nothing_of_its_block_drawn() {
        let keeping = keeping(100, 1 << 20);
        let mut inner = Inner::new();
        let mut thinking = text(1, 1, "hmm");
        thinking.entry = Some(EntryBody::Thinking { text: "hmm".into() });
        inner.push(thinking, &keeping);
        inner.push(text(2, 2, "PARTIAL-"), &keeping);
        let mut action = text(3, 2, "");
        action.entry = Some(EntryBody::Note { text: "kept".into(), divider: None });
        inner.push(action.clone(), &keeping);
        inner.push(text(4, 2, "TRUNC"), &keeping);
        let before = inner.bytes;
        let retract = |seq: u64, block: u64| Piece { entry: None, open: false, retract: true, ..text(seq, block, "") };
        inner.push(retract(5, 1), &keeping);
        inner.push(retract(6, 2), &keeping);
        inner.push(retract(7, 2), &keeping);
        inner.push(text(8, 3, "1241"), &keeping);
        assert_eq!((inner.after, inner.last(), inner.held.len()), (0, 8, 8), "every number is still held");
        assert!(inner.bytes < before + 400, "what was taken back no longer counts");
        let joined = inner.joined(0);
        let words: Vec<&Piece> = joined.iter().filter(|p| p.entry.is_some()).collect();
        assert_eq!(words.len(), 2);
        assert_eq!(words[0].entry, action.entry, "a piece of another kind in the block stays");
        assert_eq!(words[1].entry, Some(EntryBody::Text { text: "1241".into() }));
        assert!(joined.iter().filter(|p| p.entry.is_none()).all(|p| p.retract));
        // Said again of a block it already took back: nothing changes.
        let held = inner.joined(0);
        inner.push(retract(9, 2), &keeping);
        assert_eq!(inner.joined(0)[..held.len()], held[..]);
    }

    #[test]
    fn a_tail_is_bounded_by_bytes_and_always_keeps_its_last_piece() {
        let keeping = keeping(100, 200);
        let mut inner = Inner::new();
        inner.push(text(1, 1, &"a".repeat(1_000)), &keeping);
        assert_eq!((inner.after, inner.held.len()), (0, 1));
        inner.push(text(2, 1, "b"), &keeping);
        assert_eq!((inner.after, inner.last(), inner.held.len()), (1, 2, 1));
        assert!(inner.bytes <= 200);
    }

    #[test]
    fn a_tail_read_from_the_hub_takes_only_a_run_with_no_gap() {
        let thread = ThreadId::from_ulid(ulid::Ulid::from_parts(1, 2));
        let stored = |seq: u64| EntryFrame {
            thread: thread.clone(),
            seq,
            at: 0,
            block: seq,
            open: false,
            entry: Some(EntryBody::Text { text: "t".into() }),
            detail: None,
            turn: None,
            ask: None,
            retract: false,
        };
        let mut inner = Inner::new();
        seed(&mut inner, &[stored(7), stored(8), stored(10)], &keeping(10, 1 << 20), None);
        assert_eq!((inner.after, inner.last()), (6, 8));
        seed(&mut inner, &[], &keeping(10, 1 << 20), None);
        assert_eq!((inner.after, inner.last()), (0, 0));
    }

    /// A hub's pieces, written in full, and the newest channel send it says.
    struct Stub {
        written: Mutex<Vec<EntryFrame>>,
        sent: Mutex<Option<u64>>,
        asked: std::sync::atomic::AtomicUsize,
    }

    impl Stub {
        fn new(written: Vec<EntryFrame>, sent: Option<u64>) -> Arc<Stub> {
            Arc::new(Stub { written: Mutex::new(written), sent: Mutex::new(sent), asked: Default::default() })
        }

        fn asked(&self) -> usize {
            self.asked.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    impl Pieces for Stub {
        fn after(&self, _thread: ThreadId, after: u64, limit: usize) -> crate::needs::Fut<'_, Result<Vec<EntryFrame>, String>> {
            let found = self.written.lock().unwrap().iter().filter(|p| p.seq > after).take(limit).cloned().collect();
            Box::pin(async move { Ok(found) })
        }

        fn before(&self, _thread: ThreadId, before: u64, limit: usize) -> crate::needs::Fut<'_, Result<Vec<EntryFrame>, String>> {
            let below: Vec<EntryFrame> = self.written.lock().unwrap().iter().filter(|p| p.seq < before).cloned().collect();
            let skip = below.len().saturating_sub(limit);
            Box::pin(async move { Ok(below[skip..].to_vec()) })
        }

        fn detail(&self, _thread: ThreadId, _seq: u64) -> crate::needs::Fut<'_, Result<Option<pill_proto::wire::ActionDetail>, String>> {
            Box::pin(async { Ok(None) })
        }

        fn live(&self, _thread: &ThreadId) -> Listening {
            let (_tx, pieces) = tokio::sync::mpsc::channel(1);
            Listening { last: 0, pieces }
        }

        fn sent_seq(&self, _thread: &ThreadId) -> crate::needs::Fut<'_, Option<u64>> {
            self.asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let sent = *self.sent.lock().unwrap();
            Box::pin(async move { sent })
        }
    }

    fn the_thread() -> ThreadId {
        ThreadId::from_ulid(ulid::Ulid::from_parts(1, 2))
    }

    fn said(seq: u64) -> EntryFrame {
        EntryFrame {
            thread: the_thread(),
            seq,
            at: 0,
            block: seq,
            open: false,
            entry: Some(EntryBody::Text { text: "t".into() }),
            detail: None,
            turn: None,
            ask: None,
            retract: false,
        }
    }

    fn ended(seq: u64) -> EntryFrame {
        use pill_proto::wire::TurnOutcome;
        EntryFrame { entry: None, turn: Some(TurnMark::Ended { outcome: TurnOutcome::Completed, error: None, how: None, grant: None, prompt_persisted: false }), ..said(seq) }
    }

    fn a_tail(read: bool) -> Arc<Tail> {
        Arc::new(Tail {
            thread: the_thread(),
            inner: Mutex::new(Inner { read, ..Inner::new() }),
            ready: watch::channel(Ready::Reading).0,
            keeping: keeping(100, 1 << 20),
        })
    }

    /// Each piece the tail holds, with the newest send it says.
    fn stamps(tail: &Tail) -> Vec<(u64, Option<u64>)> {
        tail.lock().held.iter().map(|held| (held.piece.seq, held.piece.sent_seq)).collect()
    }

    /// A turn's end taken live says the thread's newest channel send, read
    /// for it alone: next in line, after a hole, and `0` for none. A turn's
    /// end read to fill the gap before it says nothing.
    #[tokio::test]
    async fn a_live_end_mark_says_the_newest_send_and_nothing_else_does() {
        let stub = Stub::new(vec![said(1), ended(2)], Some(102));
        let pieces: Arc<dyn Pieces> = stub.clone();
        let counts = Arc::new(Counts::default());
        let tail = a_tail(true);
        let born = Instant::now();
        take(&tail, &pieces, &counts, &said(1), born).await;
        assert_eq!(stub.asked(), 0, "a piece that ends no turn reads nothing");
        take(&tail, &pieces, &counts, &ended(2), born).await;
        assert_eq!(stamps(&tail), vec![(1, None), (2, Some(102))]);
        assert_eq!(stub.asked(), 1);
        // Pieces that never came: the tail starts anew at the end mark,
        // which still says the newest send, `0` when there is none.
        *stub.sent.lock().unwrap() = Some(0);
        take(&tail, &pieces, &counts, &ended(10), born).await;
        assert_eq!(stamps(&tail), vec![(10, Some(0))], "after a hole");
        // An earlier turn's end read to fill a gap says nothing; the one
        // that arrived does.
        stub.written.lock().unwrap().extend([said(11), ended(12)]);
        *stub.sent.lock().unwrap() = Some(105);
        take(&tail, &pieces, &counts, &ended(13), born).await;
        assert_eq!(stamps(&tail), vec![(10, Some(0)), (11, None), (12, None), (13, Some(105))]);
        // A hub that cannot say leaves it unsaid.
        *stub.sent.lock().unwrap() = None;
        take(&tail, &pieces, &counts, &ended(14), born).await;
        assert_eq!(stamps(&tail).last(), Some(&(14, None)));
        // A client is sent it as held.
        let joined = tail.lock().joined(12);
        assert_eq!(joined.iter().map(|p| p.sent_seq).collect::<Vec<_>>(), vec![Some(105), None]);
    }

    /// The end of a thread read from the hub: only its last piece, when it
    /// ends a turn, says the newest send; an earlier turn's end never does,
    /// on the first read and on one that tops the tail up.
    #[tokio::test]
    async fn a_read_end_says_the_newest_send_only_on_its_last_end_mark() {
        let stub = Stub::new(vec![said(1), ended(2), said(3), ended(4)], Some(102));
        let pieces: Arc<dyn Pieces> = stub.clone();
        let counts = Arc::new(Counts::default());
        let tail = a_tail(false);
        read_end(&tail, &pieces, &counts, 4).await.unwrap();
        assert_eq!(stamps(&tail), vec![(1, None), (2, None), (3, None), (4, Some(102))]);
        assert_eq!(stub.asked(), 1);
        // Read again, ending mid-turn: nothing is asked, nothing said.
        stub.written.lock().unwrap().push(said(5));
        read_end(&tail, &pieces, &counts, 5).await.unwrap();
        assert_eq!(stamps(&tail).last(), Some(&(5, None)));
        assert_eq!(stub.asked(), 1, "a read that ends mid-turn asks nothing");
        // Topped up to a later turn's end: that end says it, the one held
        // before keeps what it said.
        stub.written.lock().unwrap().push(ended(6));
        *stub.sent.lock().unwrap() = Some(110);
        read_end(&tail, &pieces, &counts, 6).await.unwrap();
        assert_eq!(stamps(&tail), vec![(1, None), (2, None), (3, None), (4, Some(102)), (5, None), (6, Some(110))]);
        // More missing than the tail held: it starts anew at what was read,
        // and only its last end mark says the newest send.
        let fresh = a_tail(true);
        fresh.lock().push(text(1, 1, "old"), &keeping(100, 1 << 20));
        let stub = Stub::new(vec![said(40), ended(41), said(42), ended(43)], Some(0));
        let pieces: Arc<dyn Pieces> = stub.clone();
        read_end(&fresh, &pieces, &counts, 43).await.unwrap();
        assert_eq!(stamps(&fresh), vec![(40, None), (41, None), (42, None), (43, Some(0))]);
    }

    /// A hub that counts the times the end of a thread is read and passes
    /// pieces on to whoever listens. Each thread begins with two pieces.
    #[derive(Default)]
    struct Passing {
        written: Mutex<HashMap<ThreadId, Vec<EntryFrame>>>,
        listeners: Mutex<HashMap<ThreadId, tokio::sync::mpsc::Sender<Arc<EntryFrame>>>>,
        reads: std::sync::atomic::AtomicUsize,
        fails: std::sync::atomic::AtomicBool,
    }

    impl Passing {
        fn reads(&self) -> usize {
            self.reads.load(std::sync::atomic::Ordering::SeqCst)
        }

        fn written(&self, thread: &ThreadId) -> Vec<EntryFrame> {
            let first = || (1..=2).map(|seq| EntryFrame { thread: thread.clone(), ..said(seq) }).collect();
            self.written.lock().unwrap().entry(thread.clone()).or_insert_with(first).clone()
        }

        /// The thread's next piece, `words` long, written and passed on.
        fn say(&self, thread: &ThreadId, words: usize) -> u64 {
            let seq = self.written(thread).len() as u64 + 1;
            let piece = EntryFrame { thread: thread.clone(), entry: Some(EntryBody::Text { text: "w".repeat(words) }), ..said(seq) };
            self.written.lock().unwrap().get_mut(thread).unwrap().push(piece.clone());
            if let Some(listener) = self.listeners.lock().unwrap().get(thread) {
                let _ = listener.try_send(Arc::new(piece));
            }
            seq
        }

        /// Lets the thread's listener go, as when its pieces are written over.
        fn let_go(&self, thread: &ThreadId) {
            self.listeners.lock().unwrap().remove(thread);
        }

        /// Whether the thread's tail still listens.
        fn heard(&self, thread: &ThreadId) -> bool {
            self.listeners.lock().unwrap().get(thread).is_some_and(|listener| !listener.is_closed())
        }
    }

    impl Pieces for Passing {
        fn after(&self, thread: ThreadId, after: u64, limit: usize) -> crate::needs::Fut<'_, Result<Vec<EntryFrame>, String>> {
            let found = self.written(&thread).into_iter().filter(|p| p.seq > after).take(limit).collect();
            Box::pin(async move { Ok(found) })
        }

        fn before(&self, thread: ThreadId, before: u64, limit: usize) -> crate::needs::Fut<'_, Result<Vec<EntryFrame>, String>> {
            self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let below: Vec<EntryFrame> = self.written(&thread).into_iter().filter(|p| p.seq < before).collect();
            let skip = below.len().saturating_sub(limit);
            let fails = self.fails.load(std::sync::atomic::Ordering::SeqCst);
            Box::pin(async move { if fails { Err("out of reach".into()) } else { Ok(below[skip..].to_vec()) } })
        }

        fn detail(&self, _thread: ThreadId, _seq: u64) -> crate::needs::Fut<'_, Result<Option<pill_proto::wire::ActionDetail>, String>> {
            Box::pin(async { Ok(None) })
        }

        fn live(&self, thread: &ThreadId) -> Listening {
            let (listener, pieces) = tokio::sync::mpsc::channel(1_024);
            let last = self.written(thread).len() as u64;
            self.listeners.lock().unwrap().insert(thread.clone(), listener);
            Listening { last, pieces }
        }

        fn sent_seq(&self, _thread: &ThreadId) -> crate::needs::Fut<'_, Option<u64>> {
            Box::pin(async { None })
        }
    }

    fn nth(n: u64) -> ThreadId {
        ThreadId::from_ulid(ulid::Ulid::from_parts(n, 1))
    }

    fn tails_of(idle_tails: usize, idle_bytes: usize) -> (Arc<Passing>, Tails) {
        let hub = Arc::new(Passing::default());
        let keeping = Keeping { idle_tails, idle_bytes, ..keeping(100, 1 << 20) };
        (hub.clone(), Tails::new(hub, keeping, Arc::new(Counts::default())))
    }

    /// Holds a thread until its tail is read.
    async fn held(tails: &Tails, thread: &ThreadId) -> Arc<Tail> {
        let tail = tails.hold(thread);
        tail.ready(Duration::from_secs(5)).await.unwrap();
        tail
    }

    /// Waits for what other tasks bring about.
    async fn soon(what: &str, done: impl Fn() -> bool) {
        for _ in 0..1_000 {
            if done() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        panic!("never came: {what}");
    }

    /// The idle tails' bytes as counted one by one are those they take.
    fn assert_counted(tails: &Tails) {
        let all = tails.lock();
        let kept: Vec<&Kept> = all.by_thread.values().filter(|kept| kept.idle.is_some()).collect();
        assert_eq!(kept.len(), all.idle.len());
        assert!(kept.iter().all(|kept| kept.held_by == 0));
        assert_eq!(all.idle_bytes, kept.iter().map(|kept| kept.tail.weight()).sum::<usize>());
    }

    #[tokio::test]
    async fn a_tail_let_go_of_stays_current_and_is_taken_up_again_with_no_read() {
        let (hub, tails) = tails_of(4, 1 << 20);
        let thread = nth(1);
        let tail = held(&tails, &thread).await;
        assert!(Arc::ptr_eq(&tail, &tails.hold(&thread)));
        tails.release(&thread);
        assert_eq!(tails.size().1, 0, "one client holds it still");
        tails.release(&thread);
        assert_eq!((tails.size().0, tails.size().1), (1, 1));
        assert_counted(&tails);
        // Released once more than it was held: nothing changes.
        tails.release(&thread);
        assert_counted(&tails);
        assert_eq!(hub.reads(), 1);

        // Its pieces come to it still, and count.
        let last = hub.say(&thread, 500);
        soon("the piece", || tail.holds().1 == last).await;
        soon("its count", || tails.lock().idle_bytes == tail.weight()).await;

        let again = tails.hold(&thread);
        assert!(Arc::ptr_eq(&tail, &again) && *again.ready.borrow() == Ready::Yes);
        assert_eq!(again.holds().1, last);
        assert_eq!(hub.reads(), 1, "taking it up again read the hub");
        assert_eq!((tails.size().1, tails.lock().idle_bytes), (0, 0));
    }

    #[tokio::test]
    async fn past_their_number_the_tail_idle_longest_goes_and_none_that_is_held() {
        let (hub, tails) = tails_of(2, 1 << 20);
        for n in 1..=4 {
            held(&tails, &nth(n)).await;
        }
        // The first stays held. The second is gone back to, so the third is
        // idle longest.
        for n in [2, 3] {
            tails.release(&nth(n));
        }
        tails.hold(&nth(2));
        tails.release(&nth(2));
        assert_eq!(tails.idle(), vec![nth(3), nth(2)]);
        tails.release(&nth(4));
        assert_eq!(tails.idle(), vec![nth(2), nth(4)]);
        assert!(tails.get(&nth(1)).is_some() && tails.get(&nth(3)).is_none());
        assert_counted(&tails);
        soon("the end of its task", || !hub.heard(&nth(3))).await;
        // None are kept where none may be.
        let (_, tails) = tails_of(0, 1 << 20);
        held(&tails, &nth(1)).await;
        tails.release(&nth(1));
        assert_eq!(tails.size().0, 0);
    }

    #[tokio::test]
    async fn past_their_bytes_the_tail_idle_longest_goes_also_as_one_grows() {
        let (hub, tails) = tails_of(100, 4_000);
        for n in 1..=4 {
            let tail = held(&tails, &nth(n)).await;
            let last = hub.say(&nth(n), 1_000);
            soon("the piece", || tail.holds().1 == last).await;
        }
        for n in 1..=3 {
            tails.release(&nth(n));
        }
        assert_eq!(tails.idle(), vec![nth(1), nth(2), nth(3)]);
        tails.release(&nth(4));
        assert_eq!(tails.idle(), vec![nth(2), nth(3), nth(4)]);
        assert_counted(&tails);
        // A tail that grows while idle makes room for itself.
        hub.say(&nth(4), 1_000);
        soon("room", || tails.idle() == vec![nth(3), nth(4)]).await;
        assert_counted(&tails);
        // One too large for the bound by itself is not kept; one held is,
        // whatever its size.
        let tail = held(&tails, &nth(5)).await;
        let last = hub.say(&nth(5), 9_000);
        soon("the piece", || tail.holds().1 == last).await;
        assert_eq!(tails.size().0, 3);
        tails.release(&nth(5));
        assert!(tails.get(&nth(5)).is_none());
        assert_counted(&tails);
    }

    #[tokio::test]
    async fn an_idle_tail_ends_when_told_to_and_all_do_when_the_feed_stops() {
        let (hub, tails) = tails_of(4, 1 << 20);
        for n in 1..=3 {
            held(&tails, &nth(n)).await;
        }
        tails.release(&nth(1));
        tails.release(&nth(2));
        tails.evict_idle(&nth(1));
        tails.evict_idle(&nth(3));
        assert_eq!(tails.idle(), vec![nth(2)]);
        assert!(tails.get(&nth(3)).is_some(), "one that is held was ended");
        assert_counted(&tails);
        tails.stop();
        assert_eq!(tails.size(), (0, 0, 0));
        soon("the end of every task", || (1..=3).all(|n| !hub.heard(&nth(n)))).await;
        // A client on its way out as the feed stops leaves nothing behind.
        held(&tails, &nth(4)).await;
        tails.release(&nth(4));
        assert_eq!(tails.size().0, 0);
    }

    /// What was written over in the store is never served from an idle tail:
    /// the hub lets the listener go, and the thread is read again.
    #[tokio::test]
    async fn a_tail_whose_listener_was_let_go_is_read_again_for_whoever_comes_back() {
        let (hub, tails) = tails_of(4, 1 << 20);
        let write_over = |thread: &ThreadId| {
            for piece in hub.written.lock().unwrap().get_mut(thread).unwrap() {
                piece.entry = Some(EntryBody::Text { text: "redacted".into() });
            }
            hub.let_go(thread);
        };
        let says_only = |tail: &Tail, words: &str| tail.lock().held.iter().all(|held| matches!(&held.piece.entry, Some(EntryBody::Text { text }) if text == words));
        // While idle: it ends.
        let (idle, open) = (nth(1), nth(2));
        held(&tails, &idle).await;
        tails.release(&idle);
        write_over(&idle);
        soon("its end", || tails.get(&idle).is_none()).await;
        assert_counted(&tails);
        assert!(says_only(&*held(&tails, &idle).await, "redacted"));
        // While held: it goes on for those who hold it, and ends with the
        // last.
        let tail = held(&tails, &open).await;
        write_over(&open);
        soon("a new listener", || hub.heard(&open)).await;
        let last = hub.say(&open, 3);
        soon("the piece", || tail.holds().1 == last).await;
        tails.release(&open);
        assert!(tails.get(&open).is_none(), "a tail written over was kept");
    }

    #[tokio::test]
    async fn a_tail_that_was_never_read_is_not_kept() {
        let (hub, tails) = tails_of(4, 1 << 20);
        hub.fails.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(tails.hold(&nth(1)).ready(Duration::from_secs(5)).await.is_err());
        tails.release(&nth(1));
        assert_eq!(tails.size().0, 0);
        // Nor one let go of before its read ended.
        hub.fails.store(false, std::sync::atomic::Ordering::SeqCst);
        tails.hold(&nth(2));
        tails.release(&nth(2));
        assert_eq!(tails.size().0, 0);
    }

    #[test]
    fn the_whole_tail_is_made_into_a_message_once_until_it_changes() {
        let tail = a_tail(true);
        let keeping = tail.keeping;
        let mut inner = tail.lock();
        let read = |bytes: &Bytes| match crate::codec::decode(bytes, 1 << 20).unwrap() {
            FeedFrame::Pieces(pieces) => pieces,
            other => panic!("{other:?}"),
        };
        for seq in 1..=3 {
            inner.push(text(seq, seq, "words"), &keeping);
        }
        let live = tail.frame(&mut inner, 0, true);
        assert_eq!(live.as_ptr(), tail.frame(&mut inner, 0, true).as_ptr(), "made again");
        // A warm client's says it is not live: another message.
        let warm = tail.frame(&mut inner, 0, false);
        assert_eq!(warm.as_ptr(), tail.frame(&mut inner, 0, false).as_ptr(), "made again");
        assert_eq!(live.as_ptr(), tail.frame(&mut inner, 0, true).as_ptr(), "one took the other's place");
        assert!(read(&live).live && !read(&warm).live);
        // A part of the tail is made for who asks, and is never the whole.
        assert_eq!(read(&tail.frame(&mut inner, 2, true)).pieces.len(), 1);
        assert_eq!(live.as_ptr(), tail.frame(&mut inner, 0, true).as_ptr());
        // Each way the tail changes: a piece, a block taken back, a new start.
        inner.push(text(4, 4, "more"), &keeping);
        let more = read(&tail.frame(&mut inner, 0, true));
        assert_eq!(more.pieces.last().map(|piece| piece.seq), Some(4));
        assert_eq!(read(&tail.frame(&mut inner, 0, false)).pieces.len(), 4);
        inner.push(Piece { entry: None, open: false, retract: true, ..text(5, 4, "") }, &keeping);
        let back = read(&tail.frame(&mut inner, 0, true));
        assert!(back.pieces.iter().filter(|piece| piece.block == 4).all(|piece| piece.entry.is_none()));
        inner.restart(9);
        let anew = read(&tail.frame(&mut inner, 9, true));
        assert_eq!((anew.after, anew.pieces.len()), (9, 0));
    }

    /// A piece's size is what its JSON takes, whatever it says.
    #[test]
    fn a_piece_is_counted_as_its_json() {
        let mut inner = Inner::new();
        let keeping = keeping(100, 1 << 20);
        let action = serde_json::json!({ "seq": 2, "at": 1, "block": 2, "entry": { "kind": "note", "text": "a \"note\"\n\u{1F48A}" } });
        let pieces = [text(1, 1, "\u{0}\\ \"quoted\"\n caf\u{e9}"), serde_json::from_value(action).unwrap(), Piece::of(&ended(3))];
        let mut bytes = 0;
        for piece in pieces {
            bytes += serde_json::to_vec(&piece).unwrap().len();
            inner.push(piece, &keeping);
            assert_eq!(inner.bytes, bytes);
        }
    }
}
