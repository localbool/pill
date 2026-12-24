//! What the gateway records and reports, written off every request's path.
//!
//! A request never writes to disk and never calls the hub's record. It puts
//! a note on a queue, which costs no more than a pointer, and goes on. One
//! thread takes the notes off: records of requests are handed to the hub's
//! [`Usage`] in batches, reports to its [`Reports`] as they come. If that
//! thread is slow, or the disk behind it is, no request waits for it. The
//! queue has a fixed length; when it is full a note is dropped and counted,
//! and the count is told to the hub so that a sum made from the records
//! says it is short.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::hub::ModelState;

use crate::hub::{Arriving, Reports, RequestRecord, Usage};

pub(crate) enum Note {
    Request(Box<RequestRecord>),
    State(String, ModelState),
    Arriving(Arriving),
    Replaced(usize, u64),
    /// An account answered "try later": its limits are to be read again.
    QuotaStale(String),
    /// Write out everything queued before this, then answer.
    Flush(SyncSender<()>),
    Stop,
}

/// The name of the thread that writes. A test can check that nothing is
/// written from any other.
pub const THREAD_NAME: &str = "pill-gw-ledger";

pub(crate) struct Ledger {
    tx: SyncSender<Note>,
    dropped: Arc<AtomicU64>,
}

impl Ledger {
    pub fn start(
        usage: Arc<dyn Usage>,
        reports: Arc<dyn Reports>,
        queue: usize,
        batch: usize,
        every: Duration,
    ) -> (Self, JoinHandle<()>) {
        let (tx, rx) = sync_channel(queue.max(16));
        let dropped = Arc::new(AtomicU64::new(0));
        let lost = dropped.clone();
        let thread = std::thread::Builder::new()
            .name(THREAD_NAME.into())
            .spawn(move || write_out(rx, usage, reports, lost, batch.max(1), every))
            .expect("the ledger thread starts");
        (Self { tx, dropped }, thread)
    }

    /// Queues a note. Never waits.
    pub fn note(&self, note: Note) {
        if let Err(TrySendError::Full(_)) = self.tx.try_send(note) {
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// How many notes were dropped because the queue was full.
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    /// Waits until everything queued so far is written.
    pub fn flush(&self) {
        let (tx, rx) = sync_channel(1);
        if self.tx.send(Note::Flush(tx)).is_ok() {
            let _ = rx.recv_timeout(Duration::from_secs(10));
        }
    }

    pub fn stop(&self) {
        let _ = self.tx.send(Note::Stop);
    }
}

fn write_out(
    rx: Receiver<Note>,
    usage: Arc<dyn Usage>,
    reports: Arc<dyn Reports>,
    dropped: Arc<AtomicU64>,
    batch_size: usize,
    every: Duration,
) {
    let mut batch: Vec<RequestRecord> = Vec::with_capacity(batch_size);
    let mut told_lost = 0u64;
    let mut due = Instant::now() + every;
    let write = |batch: &mut Vec<RequestRecord>, told_lost: &mut u64| {
        if !batch.is_empty() {
            usage.write(batch);
            batch.clear();
        }
        let lost = dropped.load(Ordering::Relaxed);
        if lost > *told_lost {
            usage.lost(lost - *told_lost);
            *told_lost = lost;
        }
    };
    loop {
        let wait = due.saturating_duration_since(Instant::now());
        match rx.recv_timeout(wait) {
            Ok(Note::Request(record)) => {
                batch.push(*record);
                if batch.len() >= batch_size {
                    write(&mut batch, &mut told_lost);
                    due = Instant::now() + every;
                }
            }
            Ok(Note::State(model, state)) => reports.model_state(&model, &state),
            Ok(Note::Arriving(so_far)) => reports.arriving(&so_far),
            Ok(Note::QuotaStale(account)) => reports.quota_stale(&account),
            Ok(Note::Replaced(worker, stuck_for_ms)) => {
                reports.worker_replaced(worker, stuck_for_ms)
            }
            Ok(Note::Flush(done)) => {
                write(&mut batch, &mut told_lost);
                let _ = done.send(());
            }
            Ok(Note::Stop) | Err(RecvTimeoutError::Disconnected) => {
                write(&mut batch, &mut told_lost);
                return;
            }
            Err(RecvTimeoutError::Timeout) => {
                write(&mut batch, &mut told_lost);
                due = Instant::now() + every;
            }
        }
    }
}
