//! The newest picture of each live screen that some line has held back
//! ([`pill_proto::client::CUA_FRAME_DEFERRAL_FEATURE`]).
//!
//! What a line holds back is its own and ends with it. A line on a slow
//! link drops often, though, and a screen at rest makes no other picture:
//! the client that dials again could be told of none, and asking for one
//! would get it nothing. So the newest is kept here too, shared with the
//! lines that hold it, for the lines that open its thread next.
//!
//! In memory alone, bounded, and only while it can matter: from when a line
//! that holds pictures back has the thread open, until none has for
//! [`KEPT_FOR`]. It goes at once as its screen ends or the last line closes
//! the thread.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use pill_proto::{MemberId, ThreadId};

use crate::conn::{ScreenPicture, ScreenWords};

/// How long a picture outlives the last line that held it back: long enough
/// for a client whose link dropped to be back.
pub(crate) const KEPT_FOR: Duration = Duration::from_secs(120);
/// The most kept, and the most bytes of them: the oldest go first.
const KEPT_MOST: usize = 64;
const KEPT_BYTES_MOST: usize = 32 * 1024 * 1024;

/// One screen's newest picture.
pub(crate) struct KeptScreen {
    thread: ThreadId,
    pub slot: String,
    pub words: Arc<ScreenWords>,
    pub picture: ScreenPicture,
    /// The devices it was written to: a client that asks for the thread's
    /// pictures and is back on a new line is not sent it twice.
    had: Vec<(MemberId, Option<String>)>,
    /// When a line that holds pictures back last had the thread open.
    wanted: Instant,
}

impl KeptScreen {
    pub(crate) fn had_by(&self, member: &MemberId, device: Option<&str>) -> bool {
        self.had.iter().any(|(of, on)| of == member && on.as_deref() == device)
    }
}

#[derive(Default)]
pub(crate) struct KeptScreens(Mutex<VecDeque<KeptScreen>>);

impl KeptScreens {
    fn lock(&self) -> MutexGuard<'_, VecDeque<KeptScreen>> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn has(&self, thread: &ThreadId, slot: &str) -> bool {
        self.lock().iter().any(|kept| &kept.thread == thread && kept.slot == slot)
    }

    /// Keeps a screen's newest picture in place of its last. `wanted`: a line
    /// that holds pictures back has the thread open now; else only one kept
    /// already is replaced, and its time runs on. Called before the picture
    /// goes to any line, so none that opens the thread meanwhile is given an
    /// older one after it ([`KeptScreens::each`]).
    pub(crate) fn put(&self, thread: &ThreadId, slot: &str, words: &Arc<ScreenWords>, picture: &ScreenPicture, wanted: bool, now: Instant) {
        let mut kept = self.lock();
        let was = kept.iter().position(|kept| &kept.thread == thread && kept.slot == slot).and_then(|at| kept.remove(at));
        let Some(wanted) = (if wanted { Some(now) } else { was.map(|was| was.wanted) }) else { return };
        kept.push_back(KeptScreen { thread: thread.clone(), slot: slot.to_owned(), words: words.clone(), picture: picture.clone(), had: Vec::new(), wanted });
        let mut bytes: usize = kept.iter().map(|kept| kept.picture.size).sum();
        while kept.len() > KEPT_MOST || bytes > KEPT_BYTES_MOST {
            let Some(gone) = kept.pop_front() else { break };
            bytes -= gone.picture.size;
        }
    }

    /// Looks at each kept of `thread`, the oldest first, with none put
    /// meanwhile. Only a line's own state is locked in it.
    pub(crate) fn each(&self, thread: &ThreadId, look: impl FnMut(&KeptScreen)) {
        self.lock().iter().filter(|kept| &kept.thread == thread).for_each(look);
    }

    /// Picture `seq` of a screen was written to a device.
    pub(crate) fn written(&self, thread: &ThreadId, slot: &str, seq: u64, member: &MemberId, device: Option<&str>) {
        if let Some(kept) = self.lock().iter_mut().find(|kept| &kept.thread == thread && kept.slot == slot && kept.picture.seq == seq) {
            if !kept.had_by(member, device) {
                kept.had.push((member.clone(), device.map(str::to_owned)));
            }
        }
    }

    /// The screen `slot` (of `thread`, or of whichever it is) is no more.
    pub(crate) fn ended(&self, thread: Option<&ThreadId>, slot: &str) {
        self.lock().retain(|kept| !(kept.slot == slot && thread.is_none_or(|thread| &kept.thread == thread)));
    }

    /// No line has the thread open: it was closed.
    pub(crate) fn forget(&self, thread: &ThreadId) {
        self.lock().retain(|kept| &kept.thread != thread);
    }

    /// The threads any is kept of.
    pub(crate) fn threads(&self) -> Vec<ThreadId> {
        let mut threads: Vec<ThreadId> = Vec::new();
        for kept in self.lock().iter() {
            if !threads.contains(&kept.thread) {
                threads.push(kept.thread.clone());
            }
        }
        threads
    }

    /// Lets go of those no line that holds pictures back had open for
    /// [`KEPT_FOR`]. `wanted`: the threads one has open now.
    pub(crate) fn lapse(&self, wanted: &[ThreadId], now: Instant) {
        self.lock().retain_mut(|kept| {
            if wanted.contains(&kept.thread) {
                kept.wanted = now;
            }
            now.saturating_duration_since(kept.wanted) < KEPT_FOR
        });
    }

    pub(crate) fn clear(&self) {
        self.lock().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use pill_proto::client::{FeedFrame, LiveScreenHeld};

    fn thread(n: u8) -> ThreadId {
        ThreadId::parse(&format!("thr_01JD00000000000000000000{n:02}")).unwrap()
    }

    fn put(kept: &KeptScreens, thread: &ThreadId, slot: &str, seq: u64, size: usize, wanted: bool, now: Instant) {
        let words = Arc::new(ScreenWords { words: LiveScreenHeld::ended(thread.clone(), None), bytes: Bytes::new() });
        kept.put(thread, slot, &words, &ScreenPicture { frame: Arc::new(FeedFrame::Unknown), size, seq }, wanted, now);
    }

    fn all(kept: &KeptScreens, thread: &ThreadId) -> Vec<(String, u64)> {
        let mut all = Vec::new();
        kept.each(thread, |kept| all.push((kept.slot.clone(), kept.picture.seq)));
        all
    }

    #[test]
    fn the_newest_is_kept_only_while_a_line_wants_it_and_a_while_after() {
        let kept = KeptScreens::default();
        let (a, b, start) = (thread(1), thread(2), Instant::now());
        put(&kept, &a, "", 1, 10, false, start);
        assert!(all(&kept, &a).is_empty(), "no line holds pictures back");
        put(&kept, &a, "", 1, 10, true, start);
        put(&kept, &b, "ise_1", 1, 10, true, start);
        // The line dropped: a newer one replaces it all the same, its time running.
        put(&kept, &a, "", 2, 10, false, start + KEPT_FOR / 2);
        assert_eq!(all(&kept, &a), [(String::new(), 2)]);
        kept.lapse(std::slice::from_ref(&b), start + KEPT_FOR - Duration::from_secs(1));
        assert_eq!(kept.threads().len(), 2);
        kept.lapse(&[], start + KEPT_FOR);
        assert_eq!(kept.threads(), std::slice::from_ref(&b), "one was open with a line of it a second ago");
        kept.ended(Some(&a), "ise_1");
        assert!(kept.has(&b, "ise_1"), "another thread's");
        kept.ended(None, "ise_1");
        assert!(kept.threads().is_empty());
    }

    #[test]
    fn what_is_kept_is_bounded_and_known_by_who_had_it() {
        let kept = KeptScreens::default();
        let (a, now) = (thread(1), Instant::now());
        for n in 0..200 {
            put(&kept, &a, &format!("ise_{n}"), 1, 10, true, now);
        }
        assert_eq!(all(&kept, &a).len(), KEPT_MOST);
        for n in 0..3 {
            put(&kept, &a, &format!("large {n}"), 1, KEPT_BYTES_MOST / 2, true, now);
        }
        assert_eq!(all(&kept, &a).iter().map(|(slot, _)| slot.as_str()).collect::<Vec<_>>(), ["large 1", "large 2"]);

        let me = MemberId::parse("mem_01JD0000000000000000000011").unwrap();
        let had = |device: Option<&str>| {
            let mut had = false;
            kept.each(&a, |kept| had |= kept.slot == "large 1" && kept.had_by(&me, device));
            had
        };
        kept.written(&a, "large 1", 9, &me, Some("phone"));
        assert!(!had(Some("phone")), "another picture's number");
        kept.written(&a, "large 1", 1, &me, Some("phone"));
        assert!(had(Some("phone")) && !had(Some("laptop")) && !had(None));
        put(&kept, &a, "large 1", 2, 10, true, now);
        assert!(!had(Some("phone")), "a newer one nobody had");
        kept.forget(&a);
        assert!(kept.threads().is_empty());
    }
}
