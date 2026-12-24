//! What a thread's mark says: Needs you, Queued, Running, Stuck, Failed,
//! Done or nothing. Read from structured state only:
//!
//! - the thread row's lifecycle, which the hub keeps from the harness's own
//!   events (a turn started, a turn ended and how, a quiet turn judged
//!   stuck);
//! - open asks: what a harness asked through its own approval or input
//!   request ([`AskFrom::Harness`]), or what a thread raised with pill's
//!   blocking ask tool ([`AskFrom::Pill`]).
//!
//! Nothing here reads words. Text in an agent's output, an email, a page, a
//! file or someone else's message never ends a turn, never marks a thread
//! Done or Needs you, and never answers an ask: those take a structured
//! event or a member's own answer.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ask::{Ask, AskFrom, AskState};
use crate::rows::{HowEnded, Thread, ThreadState};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ThreadStatus {
    /// An open ask on the thread waits for a member.
    NeedsYou,
    /// Its turn waits in the queue for room, or for its project or the hub
    /// to let it run.
    Queued,
    /// A turn runs.
    Running,
    /// A quiet turn was judged stuck, with a reason.
    Stuck,
    /// The last turn failed.
    Failed,
    /// The last turn completed.
    Done,
    /// Nothing to say: never run, or the last turn was stopped.
    Idle,
}

impl ThreadStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            ThreadStatus::NeedsYou => "needs_you",
            ThreadStatus::Queued => "queued",
            ThreadStatus::Running => "running",
            ThreadStatus::Stuck => "stuck",
            ThreadStatus::Failed => "failed",
            ThreadStatus::Done => "done",
            ThreadStatus::Idle => "idle",
        }
    }
}

/// Whether an open ask waits for a member on this thread: raised by the
/// harness or by pill's ask tool, and not one a Hive thread answers.
pub fn asks_member(ask: &Ask, thread: &str) -> bool {
    ask.state == AskState::Open
        && ask.held.is_none()
        && ask.for_hive.is_none()
        && ask.thread.as_ref().is_some_and(|t| t.as_str() == thread)
        && matches!(ask.from, AskFrom::Harness | AskFrom::Pill)
}

/// A thread's status, from its row and the asks open on it.
pub fn thread_status<'a>(thread: &Thread, asks: impl IntoIterator<Item = &'a Ask>) -> ThreadStatus {
    if asks.into_iter().any(|a| asks_member(a, thread.id.as_str())) {
        return ThreadStatus::NeedsYou;
    }
    if thread.quiet.as_ref().is_some_and(|q| q.stuck_at.is_some()) {
        return ThreadStatus::Stuck;
    }
    // A queued thread has the turn it waits with, but nothing runs yet.
    if thread.state == ThreadState::Queued {
        return ThreadStatus::Queued;
    }
    if thread.turn.is_some() || thread.state == ThreadState::Running {
        return ThreadStatus::Running;
    }
    match thread.last_turn.as_ref().map(|t| t.how) {
        Some(HowEnded::Failed) => ThreadStatus::Failed,
        Some(HowEnded::Completed) => ThreadStatus::Done,
        Some(HowEnded::Interrupted) | None => ThreadStatus::Idle,
    }
}
