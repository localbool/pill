//! The clock outside the loops.
//!
//! A deadline kept by the loop that carries the data is not kept when that
//! loop stops running: its timer is one more thing the loop does not get
//! to. So deadlines are kept here, by a plain thread that owns no
//! connection and runs no request. It knows every socket by its number,
//! and when a request's time is up it shuts the socket down itself,
//! whatever the worker is doing.
//!
//! The watch holds no handle of its own to a socket: one socket is one open
//! file. What makes a bare number safe to act on is the order things are
//! done in. A socket's owner lets it go from the watch, under the watch's
//! lock, before closing it ([`Release`] is declared before the socket in
//! everything that owns one, so it is dropped first), and the watch shuts a
//! socket down only under that same lock, and only one it still holds. So
//! a number the watch acts on is always the socket it was given, never a
//! later one that was handed the same number.
//!
//! Letting go takes the watch's lock, so nothing that owns a socket is
//! ever dropped while the lock is held.
//!
//! A caller's socket shut down is also told to its connection's loop
//! ([`Accepted::cut`]), which then drops the connection. On Unix the
//! shutdown alone wakes a loop waiting to write to a caller that takes
//! nothing; on Windows it does not, and the connection, and what was read
//! for it, would be kept until the caller went away.
//!
//! The same thread watches each worker's beat. A worker whose loop has not
//! run for the set time is given up on: its sockets are closed, callers'
//! and providers' both, and a new worker takes its place. The old thread
//! cannot be stopped from outside; if its loop ever runs again it sees that
//! it was retired and ends.

use std::collections::HashMap;
use std::io;
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::fd::{AsRawFd as AsRawSock, BorrowedFd as BorrowedSock, RawFd as RawSock};
#[cfg(windows)]
use std::os::windows::io::{
    AsRawSocket as AsRawSock, BorrowedSocket as BorrowedSock, RawSocket as RawSock,
};

/// A socket's raw handle, the same call on every system: a descriptor on
/// Unix, a `SOCKET` on Windows.
trait RawOf {
    fn raw(&self) -> RawSock;
}

impl<T: AsRawSock + ?Sized> RawOf for T {
    #[cfg(unix)]
    fn raw(&self) -> RawSock {
        self.as_raw_fd()
    }
    #[cfg(windows)]
    fn raw(&self) -> RawSock {
        self.as_raw_socket()
    }
}

use socket2::SockRef;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::Notify;

/// What a worker's loop writes each time round, and reads to learn that it
/// was given up on.
pub(crate) struct Beat {
    /// When the loop last ran, in milliseconds since the watch began.
    pub at: AtomicU64,
    /// Set from outside when the worker is given up on.
    pub retired: AtomicBool,
}

/// One life of one worker. A slot's worker is replaced by a new life.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct WorkerId {
    pub slot: usize,
    pub life: u64,
}

/// A socket the watch knows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct SockId(u64);

/// A connection just accepted, on its way to a worker.
pub(crate) struct Accepted {
    /// Before the stream: whoever drops this, the watch lets the socket go
    /// before it is closed.
    pub release: Release,
    pub stream: TcpStream,
    /// When it was accepted, by the thread that accepted it.
    pub at: Instant,
    pub sock: SockId,
    /// Told when the watch shuts the socket down: the connection's loop
    /// drops the connection then.
    pub cut: Arc<Notify>,
}

struct Held {
    /// The socket's number. Its owner has it open for as long as this is
    /// held.
    fd: RawSock,
    worker: WorkerId,
    /// When the watch closes it. None: a provider's socket, which lives
    /// and dies with its worker.
    deadline: Option<Instant>,
    /// A caller's socket: told when it is shut down ([`Accepted::cut`]).
    cut: Option<Arc<Notify>>,
}

struct Seat {
    id: WorkerId,
    beat: Arc<Beat>,
    door: UnboundedSender<Accepted>,
    replaced: u64,
}

struct Inner {
    socks: HashMap<u64, Held>,
    next_sock: u64,
    seats: Vec<Seat>,
    turn: usize,
    lives: u64,
}

/// What the watch can say about one worker.
#[derive(Clone, Debug)]
pub struct WorkerView {
    pub slot: usize,
    /// How long since its loop last ran.
    pub beat_age_ms: u64,
    /// How many times this slot's worker was replaced.
    pub replaced: u64,
    /// Sockets it holds now.
    pub sockets: usize,
}

pub(crate) struct Watch {
    inner: Mutex<Inner>,
    began: Instant,
    stuck_after: Duration,
    grace: Duration,
    /// Sockets closed because their time was up.
    pub closed_at_deadline: AtomicU64,
    /// Workers given up on.
    pub replaced: AtomicU64,
}

/// What starting a worker gives the watch.
pub(crate) type Started = (Arc<Beat>, UnboundedSender<Accepted>);

impl Watch {
    pub fn new(stuck_after: Duration, grace: Duration) -> Self {
        Self {
            inner: Mutex::new(Inner {
                socks: HashMap::new(),
                next_sock: 1,
                seats: Vec::new(),
                turn: 0,
                lives: 0,
            }),
            began: Instant::now(),
            stuck_after,
            grace,
            closed_at_deadline: AtomicU64::new(0),
            replaced: AtomicU64::new(0),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // The watch must go on whatever happened to a thread that held it.
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Milliseconds since the watch began.
    pub fn now_ms(&self) -> u64 {
        self.began.elapsed().as_millis() as u64
    }

    /// Seats the first workers. `start` is given each one's id and starts it.
    pub fn seat_workers(&self, count: usize, mut start: impl FnMut(WorkerId) -> Started) {
        let mut guard = self.lock();
        let inner = &mut *guard;
        for slot in 0..count {
            let id = WorkerId {
                slot,
                life: inner.lives,
            };
            inner.lives += 1;
            let (beat, door) = start(id);
            inner.seats.push(Seat {
                id,
                beat,
                door,
                replaced: 0,
            });
        }
    }

    /// Takes a connection from the thread that accepted it, starts its
    /// clock, and hands it to a worker.
    pub fn hand(self: &Arc<Self>, stream: TcpStream, at: Instant, within: Duration) {
        let mut guard = self.lock();
        let inner = &mut *guard;
        if inner.seats.is_empty() {
            drop(guard);
            return;
        }
        let turn = inner.turn;
        inner.turn = turn.wrapping_add(1);
        let seat = turn % inner.seats.len();
        let id = inner.next_sock;
        inner.next_sock += 1;
        let cut = Arc::new(Notify::new());
        inner.socks.insert(
            id,
            Held {
                fd: stream.raw(),
                worker: inner.seats[seat].id,
                deadline: Some(at + within),
                cut: Some(cut.clone()),
            },
        );
        let accepted = Accepted {
            release: Release {
                watch: self.clone(),
                id: SockId(id),
            },
            stream,
            at,
            sock: SockId(id),
            cut,
        };
        // A worker that is gone gives the connection back. It is dropped
        // once the lock is let go: dropping it takes the lock.
        let back = inner.seats[seat].door.send(accepted).err();
        drop(guard);
        drop(back);
    }

    /// Makes a socket handed over the worker's own. `adopt` does what can
    /// fail, and closes the socket if it does: the watch is held still
    /// meanwhile, and lets a socket closed that way go before it looks at
    /// any socket again.
    pub fn adopt<T>(&self, id: SockId, adopt: impl FnOnce() -> io::Result<T>) -> Option<T> {
        let mut guard = self.lock();
        match adopt() {
            Ok(adopted) => Some(adopted),
            Err(_) => {
                guard.socks.remove(&id.0);
                None
            }
        }
    }

    /// Takes note of a socket a worker opened to a provider. Whoever owns
    /// the socket keeps what this returns before it, and so lets it go
    /// from the watch before closing it.
    pub fn hold(self: &Arc<Self>, sock: &impl AsRawSock, worker: WorkerId) -> Release {
        let mut guard = self.lock();
        let inner = &mut *guard;
        let id = inner.next_sock;
        inner.next_sock += 1;
        inner.socks.insert(
            id,
            Held {
                fd: sock.raw(),
                worker,
                deadline: None,
                cut: None,
            },
        );
        Release {
            watch: self.clone(),
            id: SockId(id),
        }
    }

    /// Sets when a caller's socket is closed from outside.
    pub fn deadline(&self, id: SockId, at: Instant) {
        if let Some(held) = self.lock().socks.get_mut(&id.0) {
            held.deadline = Some(at);
        }
    }

    /// Lets a socket go: its owner has closed it.
    pub fn release(&self, id: SockId) {
        self.lock().socks.remove(&id.0);
    }

    /// One look at every deadline and every beat. `start` starts a worker
    /// in place of one given up on. Returns each slot replaced, with how
    /// long its loop had not run.
    pub fn look(&self, mut start: impl FnMut(WorkerId) -> Started) -> Vec<(usize, u64)> {
        let now = Instant::now();
        let now_ms = self.now_ms();
        let mut guard = self.lock();
        let inner = &mut *guard;

        // Deadlines: a socket past its time, and past the grace given to
        // the loop to end it properly, is closed here.
        let over: Vec<u64> = inner
            .socks
            .iter()
            .filter(|(_, held)| held.deadline.is_some_and(|at| at + self.grace <= now))
            .map(|(id, _)| *id)
            .collect();
        for id in over {
            if let Some(held) = inner.socks.remove(&id) {
                shut(&held);
                self.closed_at_deadline.fetch_add(1, Ordering::Relaxed);
            }
        }

        // Beats: a worker whose loop has not run is given up on.
        let stuck_ms = self.stuck_after.as_millis() as u64;
        let mut replaced = Vec::new();
        // The doors of workers given up on. A door may still hold
        // connections nobody took; they are dropped once the lock is let go.
        let mut old_doors = Vec::new();
        for slot in 0..inner.seats.len() {
            let age = now_ms.saturating_sub(inner.seats[slot].beat.at.load(Ordering::Relaxed));
            if age < stuck_ms {
                continue;
            }
            let old = inner.seats[slot].id;
            inner.seats[slot]
                .beat
                .retired
                .store(true, Ordering::Relaxed);
            let theirs: Vec<u64> = inner
                .socks
                .iter()
                .filter(|(_, held)| held.worker == old)
                .map(|(id, _)| *id)
                .collect();
            for id in theirs {
                if let Some(held) = inner.socks.remove(&id) {
                    shut(&held);
                }
            }
            let id = WorkerId {
                slot,
                life: inner.lives,
            };
            inner.lives += 1;
            let (beat, door) = start(id);
            let seat = &mut inner.seats[slot];
            seat.id = id;
            seat.beat = beat;
            old_doors.push(std::mem::replace(&mut seat.door, door));
            seat.replaced += 1;
            self.replaced.fetch_add(1, Ordering::Relaxed);
            replaced.push((slot, age));
        }
        drop(guard);
        drop(old_doors);
        replaced
    }

    /// What the watch can say about each worker. Read by the liveness
    /// thread; it touches nothing a request touches.
    pub fn workers(&self) -> Vec<WorkerView> {
        let now_ms = self.now_ms();
        let inner = self.lock();
        inner
            .seats
            .iter()
            .map(|seat| WorkerView {
                slot: seat.id.slot,
                beat_age_ms: now_ms.saturating_sub(seat.beat.at.load(Ordering::Relaxed)),
                replaced: seat.replaced,
                sockets: inner
                    .socks
                    .values()
                    .filter(|held| held.worker == seat.id)
                    .count(),
            })
            .collect()
    }

    /// Whether every worker's loop has run lately.
    pub fn all_beating(&self) -> bool {
        let stuck_ms = self.stuck_after.as_millis() as u64;
        self.workers().iter().all(|w| w.beat_age_ms < stuck_ms)
    }

    /// Closes every socket and lets every worker go. Used when stopping.
    pub fn close_all(&self) {
        let mut guard = self.lock();
        let inner = &mut *guard;
        for (_, held) in inner.socks.drain() {
            shut(&held);
        }
        let seats = std::mem::take(&mut inner.seats);
        for seat in &seats {
            seat.beat.retired.store(true, Ordering::Relaxed);
        }
        drop(guard);
        // Their doors may still hold connections nobody took.
        drop(seats);
    }
}

/// Shuts a socket down from outside the loop that owns it: whatever that
/// loop is doing, the other side sees the connection end, and the loop
/// finds it ended when it next looks. A caller's connection's loop is also
/// told, and drops the connection.
///
/// Called only under the watch's lock, for a socket the watch still holds.
fn shut(held: &Held) {
    // SAFETY: the socket is open. Its owner lets it go from the watch,
    // under the watch's lock, before closing it; the lock is held here and
    // the socket had not been let go.
    let socket = unsafe { BorrowedSock::borrow_raw(held.fd) };
    let _ = SockRef::from(&socket).shutdown(Shutdown::Both);
    // Only wakes the loop: nothing is dropped here, under the lock.
    if let Some(cut) = &held.cut {
        cut.notify_one();
    }
}

/// Lets a socket go from the watch when its owner drops it. Whatever owns a
/// socket declares this before it, so it is let go before it is closed.
pub(crate) struct Release {
    watch: Arc<Watch>,
    id: SockId,
}

impl Drop for Release {
    fn drop(&mut self) {
        self.watch.release(self.id);
    }
}
