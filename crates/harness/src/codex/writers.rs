//! Which of this harness's app-servers holds a thread's writer.
//!
//! Codex lets one process at a time write a thread: a `thread/resume` in a
//! second app-server while the first still has the thread open is refused
//! with "thread already has an active writer" (live, codex 0.178.0). A
//! run's stream ends at its Done, but its app-server is torn down after
//! (stdin closed, SIGTERM to its group, the child reaped, its descendants
//! ended: up to about three kill graces), so a person resuming at once
//! raced that teardown.
//!
//! Each session holds its thread's [`WriterLease`] until its process is
//! reaped; a resume of the thread waits for the lease, for a bounded time,
//! before Codex opens the thread. A holder outside this harness (another
//! host process, the CLI) is not seen here: [`is_active_writer`] lets the
//! resume retry for that one, as boundedly.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::OwnedMutexGuard;

/// One thread's writer lock.
type ThreadLock = Arc<tokio::sync::Mutex<()>>;

/// Per-thread writer locks, shared by every session of one harness.
#[derive(Clone, Default)]
pub(crate) struct Writers(Arc<Mutex<HashMap<String, ThreadLock>>>);

/// A thread's writer, held by the session whose app-server has it open.
/// Dropped once that process is reaped.
pub(crate) struct WriterLease {
    thread: String,
    writers: Writers,
    guard: Option<OwnedMutexGuard<()>>,
}

impl Writers {
    fn lock_for(&self, thread: &str) -> ThreadLock {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .entry(thread.to_owned())
            .or_default()
            .clone()
    }

    fn lease(&self, thread: &str, guard: OwnedMutexGuard<()>) -> WriterLease {
        WriterLease {
            thread: thread.to_owned(),
            writers: self.clone(),
            guard: Some(guard),
        }
    }

    /// The writer of `thread`, once the session holding it (if any) has
    /// reaped its process: `None` when that takes longer than `within`.
    /// The caller goes on without it then, and Codex itself says whether
    /// the thread is still open.
    pub(crate) async fn acquire(&self, thread: &str, within: Duration) -> Option<WriterLease> {
        let lock = self.lock_for(thread);
        match tokio::time::timeout(within, lock.lock_owned()).await {
            Ok(guard) => Some(self.lease(thread, guard)),
            Err(_) => {
                tracing::warn!(
                    target: "zeron_harness::codex",
                    thread = %thread,
                    "an earlier Codex runtime still had this thread open after {} ms; resuming anyway",
                    within.as_millis()
                );
                None
            }
        }
    }

    /// The writer of a thread this session has just opened (a new one, or
    /// a standby's): free unless something else holds it, never waited on.
    pub(crate) fn take(&self, thread: &str) -> Option<WriterLease> {
        if thread.is_empty() {
            return None;
        }
        self.lock_for(thread)
            .try_lock_owned()
            .ok()
            .map(|guard| self.lease(thread, guard))
    }

    #[cfg(test)]
    fn tracked(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

impl WriterLease {
    pub(crate) fn thread(&self) -> &str {
        &self.thread
    }
}

impl Drop for WriterLease {
    fn drop(&mut self) {
        let mut map = self
            .writers
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        drop(self.guard.take());
        // Forget the thread unless a resume is waiting on it (the map and
        // that waiter would hold its lock then).
        if map
            .get(&self.thread)
            .is_some_and(|lock| Arc::strong_count(lock) == 1)
        {
            map.remove(&self.thread);
        }
    }
}

/// Codex's refusal to open a thread another process still writes (live,
/// 0.178.0: "thread already has an active writer").
pub(crate) fn is_active_writer(message: &str) -> bool {
    message.to_ascii_lowercase().contains("active writer")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_resume_waits_for_the_earlier_session_to_reap_its_process() {
        let writers = Writers::default();
        let earlier = writers.take("th-1").expect("a new thread's writer is free");
        assert!(writers.take("th-1").is_none(), "one writer at a time");
        let waiting = tokio::spawn({
            let writers = writers.clone();
            async move { writers.acquire("th-1", Duration::from_secs(10)).await }
        });
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert!(
            !waiting.is_finished(),
            "the resume waits while the earlier process is still being reaped"
        );
        drop(earlier);
        let lease = waiting.await.unwrap().expect("released once reaped");
        assert_eq!(lease.thread(), "th-1");
        drop(lease);
        assert_eq!(writers.tracked(), 0, "a released thread is forgotten");
    }

    #[tokio::test(start_paused = true)]
    async fn the_wait_is_bounded() {
        let writers = Writers::default();
        let _held = writers.take("th-1").unwrap();
        let started = tokio::time::Instant::now();
        assert!(
            writers
                .acquire("th-1", Duration::from_secs(10))
                .await
                .is_none()
        );
        assert!(started.elapsed() >= Duration::from_secs(10));
    }

    #[tokio::test]
    async fn other_threads_never_wait() {
        let writers = Writers::default();
        let _held = writers.take("th-1").unwrap();
        assert!(writers.acquire("th-2", Duration::ZERO).await.is_some());
        assert!(writers.take("").is_none(), "no thread id, no lease");
    }

    #[test]
    fn active_writer_is_only_codex_s_busy_thread() {
        assert!(is_active_writer("thread already has an active writer"));
        assert!(is_active_writer("Thread th-1 already has an Active Writer"));
        assert!(!is_active_writer("no rollout found for thread id th-1"));
        assert!(!is_active_writer("failed to load configuration"));
    }
}
