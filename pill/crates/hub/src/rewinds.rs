//! Threads a rewind holds (`thread.rewind`, Track 1A): from before its
//! node is asked to put the files back until the record has the rewind (or
//! refused it), no turn of the thread is started, and no other rewind,
//! edit, archive, removal or fork of it is taken. The hold is a value:
//! whatever carries it (the way in, a settled command) lets go of it by
//! dropping it, and the runner is told to look at the thread again.

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

use pill_proto::ThreadId;
use tokio::sync::mpsc;

use crate::runner::Msg;

/// The threads held now.
static HELD: LazyLock<Mutex<HashSet<ThreadId>>> = LazyLock::new(Default::default);
/// Threads whose turn, admitted already, was not sent to its node because
/// a rewind held them: sent when the hold goes unless the record took the
/// rewind (which stops that turn, ended here then). Each with whether the
/// record had only then started it (`fresh`), as its sending would have said.
static DEFERRED: LazyLock<Mutex<HashMap<ThreadId, bool>>> = LazyLock::new(Default::default);

fn deferred_set() -> std::sync::MutexGuard<'static, HashMap<ThreadId, bool>> {
    DEFERRED.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// A turn's sending put off while a rewind holds the thread; `fresh` as
/// its sending was told (once fresh, fresh until sent).
pub fn defer(thread: &ThreadId, fresh: bool) {
    *deferred_set().entry(thread.clone()).or_default() |= fresh;
}

/// Whether a turn's sending was put off for the thread.
pub fn deferred(thread: &ThreadId) -> bool {
    deferred_set().contains_key(thread)
}

/// A put-off turn's sending, taken: whether it was fresh, if one was.
pub fn take_deferred(thread: &ThreadId) -> Option<bool> {
    deferred_set().remove(thread)
}

/// The thread's turn ended: whatever sending of it was put off is over with
/// it, never made of a later turn. A waiting turn a rewind drops ends so,
/// with no stop asked; one running is asked to stop first
/// (`ThreadInterruptAsked`), which finds its sending put off still and ends
/// it there. A turn begun since is told (and put off again) after this.
pub fn turn_ended(thread: &ThreadId) {
    let _ = take_deferred(thread);
}

fn held() -> std::sync::MutexGuard<'static, HashSet<ThreadId>> {
    HELD.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Whether a rewind holds the thread now.
pub fn holds(thread: &ThreadId) -> bool {
    held().contains(thread)
}

/// A rewind's hold on a thread: let go when dropped, and the runner told
/// (`runner`) to ask for the thread's turn again, should one wait.
#[derive(Debug)]
pub struct RewindHold {
    thread: ThreadId,
    runner: Option<mpsc::UnboundedSender<Msg>>,
    /// The record took the rewind.
    applied: bool,
}

impl RewindHold {
    /// The thread held, unless a rewind holds it already.
    pub fn take(thread: &ThreadId, runner: Option<mpsc::UnboundedSender<Msg>>) -> Option<RewindHold> {
        held().insert(thread.clone()).then(|| RewindHold { thread: thread.clone(), runner, applied: false })
    }

    pub fn thread(&self) -> &ThreadId {
        &self.thread
    }

    /// The record took the rewind: a turn put off meanwhile is not sent.
    pub fn applied(&mut self) {
        self.applied = true;
    }
}

impl Drop for RewindHold {
    fn drop(&mut self) {
        held().remove(&self.thread);
        if let Some(runner) = &self.runner {
            let _ = runner.send(Msg::RewindEnded { thread: self.thread.clone(), applied: self.applied });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_thread_is_held_by_one_rewind_at_a_time_until_it_lets_go() {
        let thread: ThreadId = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let hold = RewindHold::take(&thread, Some(tx)).expect("held");
        assert!(holds(&thread));
        assert!(RewindHold::take(&thread, None).is_none(), "a second rewind waits its turn");
        drop(hold);
        assert!(!holds(&thread));
        assert!(matches!(rx.try_recv(), Ok(Msg::RewindEnded { thread: told, applied: false }) if told == thread), "the runner looks again");
        let mut hold = RewindHold::take(&thread, None).expect("held again");
        hold.applied();
        defer(&thread, true);
        defer(&thread, false);
        assert!(deferred(&thread) && take_deferred(&thread) == Some(true) && !deferred(&thread), "fresh is kept");
        defer(&thread, false);
        assert_eq!(take_deferred(&thread), Some(false));
        assert_eq!(take_deferred(&thread), None);
        drop(hold);
    }
}
