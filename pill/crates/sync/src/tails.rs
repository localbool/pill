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

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use bytes::Bytes;
use pill_proto::client::{join, FeedFrame, OnePiece, Piece, Pieces as PiecesFrame};
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{EntryFrame, TurnMark};
use pill_proto::ThreadId;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::codec::{encode, Packing};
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
}

impl Inner {
    fn last(&self) -> u64 {
        self.held.back().map_or(self.after, |held| held.piece.seq)
    }

    fn push(&mut self, piece: Piece, keeping: &Keeping) {
        let size = size_of(&piece);
        self.push_sized(piece, size, keeping);
    }

    /// The last piece let go of when one of `size` bytes is pushed; the one
    /// before the first held when none is.
    fn lets_go(&self, size: usize, keeping: &Keeping) -> u64 {
        let (mut pieces, mut bytes, mut after) = (self.held.len() + 1, self.bytes + size, self.after);
        for held in &self.held {
            if pieces <= keeping.pieces && bytes <= keeping.bytes {
                break;
            }
            pieces -= 1;
            bytes -= held.size;
            after = held.piece.seq;
        }
        after
    }

    fn push_sized(&mut self, piece: Piece, size: usize, keeping: &Keeping) {
        if piece.retract && piece.block != 0 {
            self.retract(piece.block);
        }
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
            let size = size_of(piece);
            self.bytes = self.bytes - held.size + size;
            held.size = size;
        }
    }

    /// Starts the tail anew after `after`.
    fn restart(&mut self, after: u64) {
        self.held.clear();
        self.bytes = 0;
        self.after = after;
    }

    /// The pieces above `from`, text joined with text within a block.
    fn joined(&self, from: u64) -> Vec<Piece> {
        join(self.held.iter().filter(|held| held.piece.seq > from).map(|held| held.piece.clone()))
    }
}

/// A piece's bytes as a tail counts them: its JSON.
fn size_of(piece: &Piece) -> usize {
    serde_json::to_vec(piece).map_or(64, |json| json.len())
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

    fn frame(&self, inner: &Inner, from: u64, live: bool) -> Bytes {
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
        encode(&frame, self.keeping.packing)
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
            cursor.waits = false;
            cursor.claim = 0;
            cursor.sent = last.max(from);
        }
        let bytes = self.frame(&inner, from.max(inner.after), true);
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
        let inner = self.lock();
        conn.top_up(&self.thread, inner.after, inner.last(), |from, live| self.frame(&inner, from, live));
    }

    /// What the tail holds: the piece before its first, its last, how
    /// many, and their bytes.
    pub(crate) fn holds(&self) -> (u64, u64, usize, usize) {
        let inner = self.lock();
        (inner.after, inner.last(), inner.held.len(), inner.bytes)
    }
}

struct Kept {
    tail: Arc<Tail>,
    /// How many clients hold it, on screen or warm.
    held_by: usize,
    task: JoinHandle<()>,
}

/// Every tail the feed keeps.
pub(crate) struct Tails {
    kept: Mutex<HashMap<ThreadId, Kept>>,
    pieces: Arc<dyn Pieces>,
    keeping: Keeping,
    counts: Arc<Counts>,
}

impl Tails {
    pub(crate) fn new(pieces: Arc<dyn Pieces>, keeping: Keeping, counts: Arc<Counts>) -> Tails {
        Tails { kept: Mutex::new(HashMap::new()), pieces, keeping, counts }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<ThreadId, Kept>> {
        self.kept.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A client takes an interest in a thread. The tail is read if this is
    /// the first.
    pub(crate) fn hold(&self, thread: &ThreadId) -> Arc<Tail> {
        let mut kept = self.lock();
        if let Some(found) = kept.get_mut(thread) {
            found.held_by += 1;
            return found.tail.clone();
        }
        let tail = Arc::new(Tail {
            thread: thread.clone(),
            inner: Mutex::new(Inner { after: 0, held: VecDeque::new(), bytes: 0, read: false, open: HashMap::new() }),
            ready: watch::channel(Ready::Reading).0,
            keeping: self.keeping,
        });
        let task = tokio::spawn(keep(tail.clone(), self.pieces.clone(), self.counts.clone()));
        kept.insert(thread.clone(), Kept { tail: tail.clone(), held_by: 1, task });
        tail
    }

    /// A client's interest in a thread ended. The tail is let go with the
    /// last.
    pub(crate) fn release(&self, thread: &ThreadId) {
        let mut kept = self.lock();
        let Some(found) = kept.get_mut(thread) else {
            return;
        };
        found.held_by = found.held_by.saturating_sub(1);
        if found.held_by == 0 {
            if let Some(gone) = kept.remove(thread) {
                gone.task.abort();
            }
        }
    }

    pub(crate) fn get(&self, thread: &ThreadId) -> Option<Arc<Tail>> {
        self.lock().get(thread).map(|kept| kept.tail.clone())
    }

    /// How many tails are kept, and the bytes of their pieces.
    pub(crate) fn size(&self) -> (usize, usize) {
        let kept = self.lock();
        (kept.len(), kept.values().map(|kept| kept.tail.holds().3).sum())
    }

    pub(crate) fn stop(&self) {
        for (_, gone) in self.lock().drain() {
            gone.task.abort();
        }
    }
}

/// Reads a thread's tail and keeps it current until the task is ended.
async fn keep(tail: Arc<Tail>, pieces: Arc<dyn Pieces>, counts: Arc<Counts>) {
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
        }
        // The hub let the listener go: it had no room for a piece, or its
        // own side started again. Listen again, which reads what passed in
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
                    send_gathered(tail, &inner, inner.last());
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
        send_gathered(tail, &inner, last);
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

/// Sends each slow line what it gathers of the thread's pieces, when any up
/// to `upto` is among it: those are about to leave the tail, which it is sent
/// them from.
fn send_gathered(tail: &Tail, inner: &Inner, upto: u64) {
    for conn in inner.open.values() {
        if conn.waits_for(&tail.thread, upto) {
            conn.top_up(&tail.thread, inner.after, inner.last(), |from, live| tail.frame(inner, from, live));
        }
    }
}

/// Adds the next piece to the tail and offers it to every client that has
/// the thread on screen, as one message made once.
fn append(tail: &Tail, inner: &mut Inner, stored: &EntryFrame, sent_seq: Option<u64>, born: Instant, keeping: &Keeping) {
    let piece = stamped(stored, sent_seq);
    let size = size_of(&piece);
    if !inner.open.is_empty() {
        send_gathered(tail, inner, inner.lets_go(size, keeping));
        let frame = FeedFrame::Piece(OnePiece { thread: tail.thread.clone(), p: piece.clone() });
        let bytes = encode(&frame, keeping.packing);
        for conn in inner.open.values() {
            conn.offer_piece(&tail.thread, piece.seq, &bytes, size, born);
        }
    }
    inner.push_sized(piece, size, keeping);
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
        let mut inner = Inner { after: 0, held: VecDeque::new(), bytes: 0, read: false, open: HashMap::new() };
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
        let mut inner = Inner { after: 0, held: VecDeque::new(), bytes: 0, read: false, open: HashMap::new() };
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
        let mut inner = Inner { after: 0, held: VecDeque::new(), bytes: 0, read: false, open: HashMap::new() };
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
        let mut inner = Inner { after: 0, held: VecDeque::new(), bytes: 0, read: false, open: HashMap::new() };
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
        EntryFrame { entry: None, turn: Some(TurnMark::Ended { outcome: TurnOutcome::Completed, error: None, how: None, grant: None, prompt_persisted: false, turn_id: None }), ..said(seq) }
    }

    fn a_tail(read: bool) -> Arc<Tail> {
        Arc::new(Tail {
            thread: the_thread(),
            inner: Mutex::new(Inner { after: 0, held: VecDeque::new(), bytes: 0, read, open: HashMap::new() }),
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
}
