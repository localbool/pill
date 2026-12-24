//! Why a thread's turns woke: the cause of the message each began with
//! ([`cause_of_message`]), and the causes of recent turns kept in memory
//! ([`TurnWakes`]) for the usage events of those turns that come after (the
//! gateway's records come in batches once a request has ended, and a
//! harness's own transcript is read later still).
//!
//! An event that names its turn (a gateway record, its turn seated with the
//! token) takes that turn's cause. One that names none (a transcript's, or
//! a request made before its turn was the record's) takes the cause of the
//! newest turn of its thread begun at or before it ended.
//!
//! Bounded: [`TURN_WAKES_KEPT`] turns by id, the oldest first out; and for
//! the turnless, the newest [`TURNS_PER_THREAD`] starts of each of
//! [`THREADS_MOST`] threads, the thread begun longest ago let go first. A
//! hub started again knows none: an event of a turn begun before that says
//! no cause.

use std::collections::{HashMap, VecDeque};

use pill_proto::{Actor, Millis, QueuedMessage};

use super::ingest::WakeCause;

/// The most turns whose wake is kept by id for requests still to come:
/// the oldest go first. A turn's requests come while it runs.
pub const TURN_WAKES_KEPT: usize = 4096;
/// The most starts of one thread kept for events that name no turn.
pub const TURNS_PER_THREAD: usize = 16;
/// The most threads whose starts are kept.
pub const THREADS_MOST: usize = 4096;

/// The ids of the queued messages the hub writes, by what they begin
/// with (`pill_record` and the runner write them).
const AGAIN: &str = "again-";
const AGAIN_STEER: &str = "again-steer-";
const FAILED: &str = "failed-";
const FOLDED: &str = "folded-";
const WAKE: &str = "wake:";
const BOARD_SCHEDULE: &str = "board:bsc_";
/// A board watch's match, and a post's `wake=` mention.
const BOARD_WATCH: &str = "board:bwt_";
const BOARD_MENTION: &str = "board:wake:";
/// A deliverable's wake, where its id is the hub's own.
const DELIVERABLE_WAKE: &str = "deliverable-wake:";
/// How a helper's end is told its parent (`pill_record`'s helper line).
const HELPER_TOLD: &str = "Your helper \u{201c}";

/// Why a turn handed `message` woke. `check_in_thread`: the thread is a
/// project's check-in (`runner::is_project_check_in`).
///
/// A job's end (the hub's own `job-ended:`, or a message carrying its
/// entries whatever its id became) is that; a turn run again (`again-`, a
/// message put back after its turn failed before its harness read it, or
/// the hub's own carry-on put back) is a retry; a wake (timed, a board
/// schedule, watch or `wake=` mention, a deliverable's, or an event's: an
/// ask answered, a job ended), a helper's end and a check-in's lines are
/// each their own; else who sent it says: a member (in the app or on their
/// own line, or through a page they view), a routine's run. The rest
/// (another thread's message or answer, a consult's, a contact on a
/// channel, the hub's other lines) is `other`: an ask answered told as a
/// line says nothing that tells it from the others, and is `other` too.
pub fn cause_of_message(message: &QueuedMessage, check_in_thread: bool) -> WakeCause {
    let id = message.id.as_str();
    let hub = matches!(message.by, Actor::Hub);
    // Only the hub's own says a job ended (as the runner always held).
    if hub && (id.starts_with(pill_record::JOB_ENDED_MSG) || !message.job_ended.is_empty()) {
        return WakeCause::JobEnded;
    }
    if (id.starts_with(AGAIN) && !id.starts_with(AGAIN_STEER)) || id.starts_with(FAILED) || (id.starts_with(FOLDED) && hub) {
        return WakeCause::RetryResume;
    }
    if id.starts_with(WAKE) {
        return if message.text.contains("the event `ask.answered") {
            WakeCause::AskAnswered
        } else if message.text.contains("the event `job.ended") {
            WakeCause::JobEnded
        } else {
            WakeCause::ScheduledWake
        };
    }
    if hub && [BOARD_SCHEDULE, BOARD_WATCH, BOARD_MENTION, DELIVERABLE_WAKE].iter().any(|stem| id.starts_with(stem)) {
        return WakeCause::ScheduledWake;
    }
    if id.starts_with(pill_record::TOLD) && hub {
        return if message.text.contains(HELPER_TOLD) {
            WakeCause::HelperDone
        } else if check_in_thread {
            WakeCause::CheckIn
        } else {
            WakeCause::Other
        };
    }
    match &message.by {
        Actor::Member { .. } | Actor::Page { .. } => WakeCause::Member,
        Actor::Routine { .. } => WakeCause::Routine,
        _ if message.from_routine.is_some() => WakeCause::Routine,
        _ if check_in_thread => WakeCause::CheckIn,
        _ => WakeCause::Other,
    }
}

/// Why a turn its node began by itself woke (the record did not start it):
/// a member's message it opened with (`person_waiting`); else, on a helper
/// thread (`helper`), `other` for every turn its node begins there, not
/// only its first (begun by its parent): erring safe, a helper's turn is
/// never counted as Claude Code waking itself; else, on Claude Code
/// (`harness`, as the turn's start says it, else the thread's, else the
/// hub's default), the harness waking itself when its own background
/// work is done. Another harness's, or a cut turn the engine runs again,
/// is `other`.
pub fn cause_of_node_begun(person_waiting: bool, harness: Option<&str>, helper: bool) -> WakeCause {
    if person_waiting {
        WakeCause::Member
    } else if helper {
        WakeCause::Other
    } else if harness.is_some_and(|harness| pill_proto::api::harness_id(harness) == "claude-code") {
        WakeCause::ClaudeBgTask
    } else {
        WakeCause::Other
    }
}

/// Why recent turns woke: by thread and turn, the oldest first out; and by
/// thread and when each began, for events that name no turn.
#[derive(Default)]
pub struct TurnWakes {
    pub(crate) by_turn: HashMap<(String, String), WakeCause>,
    pub(crate) order: VecDeque<(String, String)>,
    /// Each thread's starts, oldest first.
    by_thread: HashMap<String, VecDeque<(Millis, WakeCause)>>,
}

impl TurnWakes {
    /// A turn of `thread` begun at `started_at` (its id where known), and
    /// why. A turn by id noted again takes the new cause, and keeps its
    /// first start.
    pub fn note(&mut self, thread: String, turn: Option<String>, started_at: Millis, cause: WakeCause) {
        if thread.is_empty() {
            return;
        }
        let again = match turn.filter(|turn| !turn.is_empty()) {
            Some(turn) => {
                let key = (thread.clone(), turn);
                let again = self.by_turn.insert(key.clone(), cause).is_some();
                if !again {
                    self.order.push_back(key);
                }
                while self.order.len() > TURN_WAKES_KEPT {
                    if let Some(old) = self.order.pop_front() {
                        self.by_turn.remove(&old);
                    }
                }
                again
            }
            None => false,
        };
        if again {
            return;
        }
        if !self.by_thread.contains_key(&thread) && self.by_thread.len() >= THREADS_MOST {
            self.let_go_oldest();
        }
        let starts = self.by_thread.entry(thread).or_default();
        // Kept in the order they began, however they were told.
        let at = starts.iter().rposition(|(at, _)| *at <= started_at).map_or(0, |i| i + 1);
        starts.insert(at, (started_at, cause));
        while starts.len() > TURNS_PER_THREAD {
            starts.pop_front();
        }
    }

    /// Why the turn of an event of `thread` that ended at `at_ms` woke: the
    /// turn it names, where it names one; else the newest begun at or before
    /// `at_ms`. None for a thread, a turn or a time this knows nothing of.
    pub fn of(&self, thread: Option<&str>, turn: Option<&str>, at_ms: Millis) -> Option<WakeCause> {
        let thread = thread?;
        if let Some(turn) = turn.filter(|turn| !turn.is_empty()) {
            return self.by_turn.get(&(thread.to_owned(), turn.to_owned())).copied();
        }
        self.by_thread.get(thread)?.iter().rev().find(|(at, _)| *at <= at_ms).map(|(_, cause)| *cause)
    }

    /// Lets go the thread whose newest start was longest ago.
    fn let_go_oldest(&mut self) {
        let oldest = self.by_thread.iter().min_by_key(|(_, starts)| starts.back().map_or(Millis::MIN, |(at, _)| *at)).map(|(thread, _)| thread.clone());
        if let Some(thread) = oldest {
            self.by_thread.remove(&thread);
        }
    }

    #[cfg(test)]
    pub(crate) fn threads(&self) -> usize {
        self.by_thread.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(id: &str, by: Actor, text: &str) -> QueuedMessage {
        serde_json::from_value(serde_json::json!({ "id": id, "text": text, "by": by, "at": 1 })).expect("a queued message")
    }

    #[test]
    fn each_kind_of_message_wakes_for_its_cause() {
        let member = Actor::Member { member: "mem_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap() };
        let routine = Actor::Routine { routine: "rtn_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap() };
        let thread = Actor::Thread { thread: "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap() };
        let cases = [
            (message("01ARZ3NDEKTSV4RRFFQ69G5FAV", member.clone(), "hello"), false, WakeCause::Member),
            (message("again-7", Actor::Hub, "go on"), false, WakeCause::RetryResume),
            (message("again-retry-t1-7-2", member.clone(), "hello"), false, WakeCause::RetryResume),
            (message("again-steer-9", member.clone(), "and this"), false, WakeCause::Member),
            (message("failed-01ARZ", member.clone(), "hello"), false, WakeCause::RetryResume),
            (message("folded-01ARZ", Actor::Hub, "carry on"), false, WakeCause::RetryResume),
            (message("folded-01ARZ", member.clone(), "a steer put back"), false, WakeCause::Member),
            (message(&format!("{}01ARZ", pill_record::JOB_ENDED_MSG), Actor::Hub, "Job ended"), false, WakeCause::JobEnded),
            (message("wake:wk_1:01ARZ", Actor::Hub, "Your wake wk_1 fired: it was set for 09:00."), false, WakeCause::ScheduledWake),
            (message("wake:wk_1:01ARZ", Actor::Hub, "Your wake wk_1 fired: the event `ask.answered:ask_1` arrived."), false, WakeCause::AskAnswered),
            (message("wake:wk_1:01ARZ", Actor::Hub, "Your wake wk_1 fired: the event `job.ended` arrived."), false, WakeCause::JobEnded),
            (message("board:bsc_1:3:01ARZ", Actor::Hub, "Scheduled"), false, WakeCause::ScheduledWake),
            (message("board:bwt_1:prj_1:01ARZ", Actor::Hub, "A post matched your watch"), false, WakeCause::ScheduledWake),
            (message("board:wake:42:thr_1:01ARZ", Actor::Hub, "You were woken on the board"), false, WakeCause::ScheduledWake),
            (message("deliverable-wake:dlv_1:rev_1:thr_1", Actor::Hub, "A deliverable changed"), false, WakeCause::ScheduledWake),
            (message(&format!("{}01ARZ", pill_record::JOB_ENDED_MSG), Actor::Outside { name: "Ana".into() }, "Job ended"), false, WakeCause::Other),
            (message(&format!("{}01ARZ", pill_record::TOLD), Actor::Hub, "Your helper \u{201c}Fix it\u{201d} (thr_1) finished."), true, WakeCause::HelperDone),
            (message(&format!("{}01ARZ", pill_record::TOLD), Actor::Hub, "Check-in: move work"), true, WakeCause::CheckIn),
            (message(&format!("{}01ARZ", pill_record::TOLD), Actor::Hub, "Ship it?: yes"), false, WakeCause::Other),
            (message("01ARZ", routine.clone(), "run"), false, WakeCause::Routine),
            (message("01ARZ", thread.clone(), "a peer's note"), false, WakeCause::Other),
            (message("dispatch:01ARZ", Actor::Hub, "Task: do it"), true, WakeCause::CheckIn),
            (message("01ARZ", Actor::Outside { name: "A contact".into() }, "hi"), false, WakeCause::Other),
        ];
        for (message, check_in, want) in cases {
            assert_eq!(cause_of_message(&message, check_in), want, "{} by {:?}", message.id, message.by);
        }
        let mut on_routine = message("01ARZ", thread, "a routine thread's agent");
        on_routine.from_routine = Some("rtn_01ARZ3NDEKTSV4RRFFQ69G5FAV".parse().unwrap());
        assert_eq!(cause_of_message(&on_routine, false), WakeCause::Routine);
        // A job's end folded under another id still says so (the runner's
        // N4 rule), ahead of the retry its id would say.
        let mut folded = message("again-7", Actor::Hub, "go on");
        folded.job_ended.push(pill_proto::JobEndedEntry { job: pill_proto::JobId::parse("job_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap(), state: pill_proto::JobState::Done, exit_code: Some(0), output_bytes: 0, reason: None, command: "ls".into() });
        assert_eq!(cause_of_message(&folded, false), WakeCause::JobEnded);
    }

    #[test]
    fn a_turn_its_node_began_wakes_for_a_member_or_claude_codes_own_work() {
        assert_eq!(cause_of_node_begun(true, Some("claude-code"), true), WakeCause::Member, "a person waits");
        assert_eq!(cause_of_node_begun(false, Some("Claude Code"), false), WakeCause::ClaudeBgTask);
        assert_eq!(cause_of_node_begun(false, Some("claude"), true), WakeCause::Other, "a helper's turn, begun by its parent");
        assert_eq!(cause_of_node_begun(false, Some("codex"), false), WakeCause::Other);
        assert_eq!(cause_of_node_begun(false, None, false), WakeCause::Other);
    }

    #[test]
    fn an_event_without_a_turn_takes_the_newest_turn_begun_before_it_ended() {
        let mut wakes = TurnWakes::default();
        wakes.note("thr_a".into(), Some("t1".into()), 1_000, WakeCause::Member);
        wakes.note("thr_a".into(), None, 5_000, WakeCause::JobEnded);
        assert_eq!(wakes.of(Some("thr_a"), None, 999), None, "before any turn it knows");
        assert_eq!(wakes.of(Some("thr_a"), None, 1_000), Some(WakeCause::Member));
        assert_eq!(wakes.of(Some("thr_a"), None, 4_999), Some(WakeCause::Member));
        assert_eq!(wakes.of(Some("thr_a"), None, 9_000), Some(WakeCause::JobEnded));
        assert_eq!(wakes.of(Some("thr_a"), Some("t1"), 9_000), Some(WakeCause::Member), "a named turn decides, not the time");
        assert_eq!(wakes.of(Some("thr_a"), Some("t9"), 9_000), None, "a turn it does not know says none");
        assert_eq!(wakes.of(Some("thr_b"), None, 9_000), None);
        assert_eq!(wakes.of(None, None, 9_000), None);
    }

    #[test]
    fn a_turn_noted_again_takes_its_new_cause_and_keeps_its_start() {
        let mut wakes = TurnWakes::default();
        wakes.note("thr_a".into(), Some("t1".into()), 1_000, WakeCause::Member);
        wakes.note("thr_a".into(), Some("t1".into()), 3_000, WakeCause::RetryResume);
        assert_eq!(wakes.of(Some("thr_a"), Some("t1"), 0), Some(WakeCause::RetryResume));
        assert_eq!(wakes.of(Some("thr_a"), None, 2_000), Some(WakeCause::Member), "no second start for the same turn");
        assert_eq!(wakes.order.len(), 1);
        // Told out of order: kept in the order they began.
        wakes.note("thr_a".into(), None, 8_000, WakeCause::Routine);
        wakes.note("thr_a".into(), None, 6_000, WakeCause::HelperDone);
        assert_eq!(wakes.of(Some("thr_a"), None, 7_000), Some(WakeCause::HelperDone));
        assert_eq!(wakes.of(Some("thr_a"), None, 8_500), Some(WakeCause::Routine));
        wakes.note(String::new(), Some("t".into()), 1, WakeCause::Other);
        assert_eq!(wakes.threads(), 1, "no thread, nothing kept");
    }

    #[test]
    fn the_starts_kept_for_turnless_events_stay_bounded() {
        let mut wakes = TurnWakes::default();
        for n in 0..(TURNS_PER_THREAD as i64 + 4) {
            wakes.note("thr_a".into(), None, 1_000 + n, WakeCause::Member);
        }
        assert_eq!(wakes.of(Some("thr_a"), None, 1_003), None, "the oldest let go");
        assert_eq!(wakes.of(Some("thr_a"), None, 1_004), Some(WakeCause::Member));
        for n in 0..(THREADS_MOST as i64 + 10) {
            wakes.note(format!("thr_{n}"), None, 10_000 + n, WakeCause::Routine);
        }
        assert_eq!(wakes.threads(), THREADS_MOST);
        assert_eq!(wakes.of(Some("thr_a"), None, i64::MAX), None, "the thread begun longest ago let go first");
        assert_eq!(wakes.of(Some(&format!("thr_{}", THREADS_MOST as i64 + 9)), None, i64::MAX), Some(WakeCause::Routine));
    }
}
