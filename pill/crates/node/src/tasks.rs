//! Tasks and processes ended with whatever waits on them, in bounded time.
//!
//! [`AbortOnDrop`]: a spawned task ended once what holds it is dropped (an
//! early return, a caller that stops waiting). [`kill_within`] and
//! [`kill_within_sync`]: a child killed and waited on for a bounded time,
//! never longer: one stuck in the kernel (`D` state, on a volume or mount
//! that hangs) holds up no caller past `reap`, and is still reaped once it
//! ends.

use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use tokio::task::{JoinError, JoinHandle};

/// How long a killed child is waited on before it is let go to be reaped
/// later: a child that can die does within it.
pub(crate) const REAP: Duration = Duration::from_secs(2);

/// A task ended with whatever holds it. Awaited, it is its task's own
/// answer; dropped before that (or after), its task is aborted (one already
/// ended is left as it is).
pub(crate) struct AbortOnDrop<T>(Option<JoinHandle<T>>);

impl<T> AbortOnDrop<T> {
    pub(crate) fn new(task: JoinHandle<T>) -> Self {
        Self(Some(task))
    }

    /// What the task comes to, if it ends within `within`; else (or if it
    /// failed) it is ended and there is nothing.
    pub(crate) async fn finish(mut self, within: Duration) -> Option<T> {
        let done = tokio::time::timeout(within, self.0.as_mut()?).await;
        match done {
            Ok(Ok(value)) => {
                self.0 = None;
                Some(value)
            }
            // Dropped here: aborted.
            _ => None,
        }
    }
}

impl<T> Future for AbortOnDrop<T> {
    type Output = Result<T, JoinError>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let task = self.0.as_mut().expect("polled after it was finished");
        Pin::new(task).poll(cx)
    }
}

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        if let Some(task) = self.0.take() {
            task.abort();
        }
    }
}

/// Kills `child` and waits `reap` at most for it to end: whether it was
/// seen to end. One that is not (stuck in the kernel) is left to the
/// runtime, which reaps a dropped child once it ends.
pub(crate) async fn kill_within(child: &mut tokio::process::Child, reap: Duration) -> bool {
    let _ = child.start_kill();
    tokio::time::timeout(reap, child.wait()).await.is_ok()
}

/// [`kill_within`] off the async workers: `child` killed and asked whether
/// it ended until `reap` is up. One that has not is waited on by a thread
/// of its own, never left a zombie, and its caller goes on at once.
pub(crate) fn kill_within_sync(mut child: std::process::Child, reap: Duration) -> bool {
    let _ = child.kill();
    let by = std::time::Instant::now() + reap;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) if std::time::Instant::now() < by => std::thread::sleep(Duration::from_millis(5)),
            Ok(None) => break,
            Err(_) => return false,
        }
    }
    let _ = std::thread::Builder::new().name("pill-reap".into()).spawn(move || {
        let _ = child.wait();
    });
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// Set once the future holding it is dropped (by an abort, say).
    struct Flag(Arc<AtomicBool>);

    impl Drop for Flag {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    async fn until_set(flag: &AtomicBool) -> bool {
        for _ in 0..250 {
            if flag.load(Ordering::SeqCst) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }

    #[tokio::test]
    async fn a_held_task_answers_when_awaited() {
        let task = AbortOnDrop::new(tokio::spawn(async { 7 }));
        assert_eq!(task.await.unwrap(), 7);
        let task = AbortOnDrop::new(tokio::spawn(async { 8 }));
        assert_eq!(task.finish(Duration::from_secs(5)).await, Some(8));
    }

    #[tokio::test]
    async fn a_held_task_is_aborted_when_dropped() {
        let ended = Arc::new(AtomicBool::new(false));
        let flag = Flag(ended.clone());
        let task = AbortOnDrop::new(tokio::spawn(async move {
            let _flag = flag;
            std::future::pending::<()>().await;
        }));
        drop(task);
        assert!(until_set(&ended).await, "a dropped guard aborts its task");
    }

    #[tokio::test]
    async fn a_task_that_does_not_finish_in_time_is_aborted() {
        let ended = Arc::new(AtomicBool::new(false));
        let flag = Flag(ended.clone());
        let task = AbortOnDrop::new(tokio::spawn(async move {
            let _flag = flag;
            std::future::pending::<()>().await;
        }));
        assert_eq!(task.finish(Duration::from_millis(20)).await, None);
        assert!(until_set(&ended).await, "a task past its time is aborted");
    }

    #[tokio::test]
    async fn a_caller_that_stops_awaiting_aborts_the_task() {
        let ended = Arc::new(AtomicBool::new(false));
        let flag = Flag(ended.clone());
        let task = AbortOnDrop::new(tokio::spawn(async move {
            let _flag = flag;
            std::future::pending::<()>().await;
        }));
        assert!(tokio::time::timeout(Duration::from_millis(20), task).await.is_err());
        assert!(until_set(&ended).await, "the awaiting future, dropped, aborts its task");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_killed_child_is_reaped_within_the_bound() {
        let mut child = tokio::process::Command::new("/bin/sh").args(["-c", "sleep 60"]).spawn().unwrap();
        let started = std::time::Instant::now();
        assert!(kill_within(&mut child, REAP).await, "a child that can die is seen to");
        assert!(started.elapsed() < REAP);
        assert!(child.try_wait().unwrap().is_some(), "reaped");
    }

    #[cfg(unix)]
    #[test]
    fn a_killed_child_is_reaped_within_the_bound_off_the_runtime() {
        let child = std::process::Command::new("/bin/sh").args(["-c", "sleep 60"]).spawn().unwrap();
        let pid = child.id();
        let started = std::time::Instant::now();
        assert!(kill_within_sync(child, REAP), "a child that can die is seen to");
        assert!(started.elapsed() < REAP);
        // Reaped: no zombie of it is left (its pid answers no signal).
        // SAFETY: kill with signal 0 only asks whether the pid exists.
        let there = unsafe { libc::kill(i32::try_from(pid).unwrap(), 0) } == 0;
        assert!(!there, "the child {pid} is reaped");
    }
}
