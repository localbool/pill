//! The tool calls of each project check-in turn under way, counted as
//! they are made, for the scorecard the hub keeps of it as it ends
//! (`hub.check_in_scored`). In memory only: only the turns the runner
//! began counting are counted, so nothing grows for any other thread.

use std::collections::HashMap;
use std::sync::Mutex;

use pill_proto::ThreadId;

/// A check-in turn's calls so far: all of them, and those that only read.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Calls {
    pub tool_calls: u32,
    pub read_calls: u32,
}

#[derive(Debug, Default)]
pub struct CheckInTurns {
    counting: Mutex<HashMap<ThreadId, Calls>>,
}

impl CheckInTurns {
    fn counting(&self) -> std::sync::MutexGuard<'_, HashMap<ThreadId, Calls>> {
        self.counting.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A check-in turn of `thread` began: its calls are counted from none.
    pub fn begin(&self, thread: &ThreadId) {
        self.counting().insert(thread.clone(), Calls::default());
    }

    /// `thread` made a call (`read`: one that changes nothing). Counted
    /// only for a turn being counted.
    pub fn called(&self, thread: &ThreadId, read: bool) {
        if let Some(calls) = self.counting().get_mut(thread) {
            calls.tool_calls = calls.tool_calls.saturating_add(1);
            if read {
                calls.read_calls = calls.read_calls.saturating_add(1);
            }
        }
    }

    /// The turn ended: what it called, and it is counted no more.
    pub fn end(&self, thread: &ThreadId) -> Option<Calls> {
        self.counting().remove(thread)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_turn_begun_is_counted_and_its_count_ends_with_it() {
        let turns = CheckInTurns::default();
        let check_in = ThreadId::parse("thr_01JD0000000000000000000001").unwrap();
        let other = ThreadId::parse("thr_01JD0000000000000000000002").unwrap();
        turns.called(&check_in, true);
        turns.begin(&check_in);
        turns.called(&check_in, true);
        turns.called(&check_in, false);
        turns.called(&other, true);
        assert_eq!(turns.end(&check_in), Some(Calls { tool_calls: 2, read_calls: 1 }));
        assert_eq!(turns.end(&check_in), None);
        assert_eq!(turns.end(&other), None);
    }
}
