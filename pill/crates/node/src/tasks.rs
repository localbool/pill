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

    /// Lets the task run on, no longer ended with this (or with anything).
    pub(crate) fn detach(mut self) {
        // A dropped join handle leaves its task running.
        drop(self.0.take());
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
/// it ended until `reap` is up. One that has not is handed to a small
/// thread of its own that reaps it once it ends, and its caller goes on at
/// once. Only if no thread can be started (the process is out of them) is
/// it let go unreaped, said in the log: a zombie until the node ends.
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
    let pid = child.id();
    // It only waits: a small stack is all it needs.
    let reaper = std::thread::Builder::new().name("pill-reap".into()).stack_size(REAPER_STACK).spawn(move || {
        let _ = child.wait();
    });
    if let Err(err) = reaper {
        tracing::warn!(pid, "a killed child that has not ended could not be handed to a thread to reap it: {err}");
    }
    false
}

/// The stack of a thread that only waits on a child ([`kill_within_sync`]).
const REAPER_STACK: usize = 64 * 1024;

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

    #[tokio::test]
    async fn a_detached_task_runs_on() {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let (go, wait) = tokio::sync::oneshot::channel::<()>();
        let task = AbortOnDrop::new(tokio::spawn(async move {
            let _ = wait.await;
            let _ = tx.send(9);
        }));
        task.detach();
        let _ = go.send(());
        let ran = tokio::time::timeout(Duration::from_secs(5), rx).await;
        assert_eq!(ran.ok().and_then(Result::ok), Some(9), "a detached task is not aborted");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_killed_child_is_reaped_within_the_bound() {
        let mut child = tokio::process::Command::new("sleep").arg("60").spawn().unwrap();
        let started = std::time::Instant::now();
        assert!(kill_within(&mut child, REAP).await, "a child that can die is seen to");
        assert!(started.elapsed() < REAP);
        assert!(child.try_wait().unwrap().is_some(), "reaped");
    }

    #[cfg(unix)]
    #[test]
    fn a_killed_child_is_reaped_within_the_bound_off_the_runtime() {
        let child = std::process::Command::new("sleep").arg("60").spawn().unwrap();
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
