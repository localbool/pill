//! Ending every process of a held browser's where nothing ends them all at
//! once (macOS): by looking, until there is certainly none.
//!
//! One look is not enough. A process that starts another and is gone, over and
//! over, is in every list of processes under a number that is nobody's by the
//! time it is asked about, and what it started came after the list. So a
//! process that is gone, or has ended, before it could be asked whose it is
//! counts as **not known**, never as none ([`end`]). At least one of such a
//! chain is in every list, as a list is of one moment, so none is ever said to
//! be left where one is: at worst it is said that they did not all end, and
//! nothing of the room is used again.

use std::collections::HashMap;
use std::time::{Duration, Instant};

/// When a process started, which with its number is that process and never a
/// later one's.
pub(super) type Since = (u64, u64);

/// What is known of a process a list named, asked after.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Look {
    /// No longer there.
    Gone,
    /// It has ended, or is ending, and is not yet waited for: whose it was is
    /// not said.
    Ended(Since),
    Ours(Since),
    Another(Since),
}

/// The processes of a machine.
pub(super) trait Processes {
    /// Every one there is, at one moment. None where that cannot be said.
    fn list(&self) -> Option<Vec<i32>>;
    fn look(&self, pid: i32) -> Look;
    /// Stops one found to be ours, so it starts no other meanwhile.
    fn stop(&self, pid: i32);
    /// Ends it, where it is still the one that started then and still ours;
    /// lets it go on where it is not.
    fn end(&self, pid: i32, since: Since);
}

/// How many lists in a row must hold none of ours, and nothing not known.
const CLEAN: u32 = 3;

/// Ends every process that is ours, looking again for as long as `most`:
/// whether there certainly is none.
pub(super) fn end(of: &impl Processes, most: Duration) -> bool {
    let started = Instant::now();
    // Whose each was that the list before named, but for ours: of one that has
    // gone since, or ended, it is known what it was, and what it had started
    // before it ended is in this list.
    let mut known: HashMap<i32, Since> = HashMap::new();
    let mut clean = 0;
    loop {
        let Some(mut list) = of.list() else { return false };
        // Those not seen before first: one of them may be gone in a moment.
        list.sort_by_key(|pid| known.contains_key(pid));
        let (mut ours, mut unknown, mut seen) = (Vec::new(), false, HashMap::with_capacity(list.len()));
        for pid in list {
            match of.look(pid) {
                Look::Ours(since) => {
                    of.stop(pid);
                    ours.push((pid, since));
                }
                Look::Another(since) => {
                    seen.insert(pid, since);
                }
                Look::Ended(since) => {
                    unknown |= known.get(&pid) != Some(&since);
                    seen.insert(pid, since);
                }
                Look::Gone => unknown |= !known.contains_key(&pid),
            }
        }
        known = seen;
        clean = if ours.is_empty() && !unknown { clean + 1 } else { 0 };
        let any = !ours.is_empty();
        for (pid, since) in ours {
            of.end(pid, since);
        }
        if clean >= CLEAN {
            return true;
        }
        if started.elapsed() >= most {
            return false;
        }
        if any {
            // For what was ended to go.
            std::thread::sleep(Duration::from_millis(2));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    /// A machine whose processes are these: (number, when, what), and one that
    /// starts another and is gone each time it is about to be asked after.
    #[derive(Default)]
    struct Machine {
        there: RefCell<Vec<(i32, Look)>>,
        chain: RefCell<Option<Chain>>,
        lists: RefCell<i32>,
        /// After how many lists it can no longer be listed, if ever.
        lists_most: Option<i32>,
        ended: RefCell<Vec<i32>>,
    }

    struct Chain {
        now: i32,
        /// How often it was asked after, and at which time it is caught.
        asked: u32,
        caught_at: u32,
        /// Each it leaves behind is seen as ended, not gone.
        unwaited: bool,
    }

    impl Processes for Machine {
        fn list(&self) -> Option<Vec<i32>> {
            if self.lists_most == Some(*self.lists.borrow()) {
                return None;
            }
            *self.lists.borrow_mut() += 1;
            let mut all: Vec<i32> = self.there.borrow().iter().map(|(pid, _)| *pid).collect();
            all.extend(self.chain.borrow().as_ref().map(|chain| chain.now));
            Some(all)
        }
        fn look(&self, pid: i32) -> Look {
            if let Some(chain) = self.chain.borrow_mut().as_mut().filter(|chain| chain.now == pid) {
                chain.asked += 1;
                if chain.asked == chain.caught_at {
                    return Look::Ours((pid as u64, 0));
                }
                chain.now += 1;
                if chain.unwaited {
                    self.there.borrow_mut().push((pid, Look::Ended((pid as u64, 0))));
                    return Look::Ended((pid as u64, 0));
                }
                return Look::Gone;
            }
            self.there.borrow().iter().find(|(there, _)| *there == pid).map_or(Look::Gone, |(_, look)| *look)
        }
        fn stop(&self, _pid: i32) {}
        fn end(&self, pid: i32, _since: Since) {
            self.ended.borrow_mut().push(pid);
            self.there.borrow_mut().retain(|(there, _)| *there != pid);
            self.chain.borrow_mut().take_if(|chain| chain.now == pid);
        }
    }

    fn with(there: &[(i32, Look)], chain: Option<Chain>) -> Machine {
        Machine { there: RefCell::new(there.to_vec()), chain: RefCell::new(chain), ..Machine::default() }
    }

    /// One that starts another and is gone before it is asked after is never
    /// taken for none, whether what it leaves is gone or not yet waited for.
    #[test]
    fn what_is_gone_before_it_is_asked_after_is_not_taken_for_none() {
        for unwaited in [false, true] {
            // However often it is looked for: so many times, not so long, as a
            // machine with much to do may look only once or twice in a moment.
            let fleeing = || with(&[(10, Look::Another((1, 0)))], Some(Chain { now: 100, asked: 0, caught_at: u32::MAX, unwaited }));
            let machine = Machine { lists_most: Some(50), ..fleeing() };
            assert!(!end(&machine, Duration::MAX), "it is still there");
            assert!(machine.chain.borrow().as_ref().unwrap().asked == 50 && machine.ended.borrow().is_empty());
            // And where its time is up first.
            let machine = fleeing();
            assert!(!end(&machine, Duration::ZERO), "it is still there");
            assert!(machine.chain.borrow().as_ref().unwrap().asked == 1 && machine.ended.borrow().is_empty());
            // Caught in the end, it is ended, and then there is none.
            let machine = with(&[(10, Look::Another((1, 0)))], Some(Chain { now: 100, asked: 0, caught_at: 7, unwaited }));
            assert!(end(&machine, Duration::from_secs(10)));
            assert!(machine.chain.borrow().is_none());
            assert_eq!(*machine.ended.borrow(), [106]);
        }
    }

    /// Every one of ours is ended, and no other is touched. One that ended
    /// before and was never waited for, whosever, does not stand in the way.
    #[test]
    fn ours_are_ended_and_no_others() {
        let machine = with(&[(1, Look::Another((1, 0))), (2, Look::Ours((2, 0))), (3, Look::Ended((3, 0))), (4, Look::Ours((4, 0)))], None);
        assert!(end(&machine, Duration::from_secs(10)));
        assert_eq!(*machine.ended.borrow(), [2, 4]);
        assert_eq!(machine.there.borrow().len(), 2);
        assert!(*machine.lists.borrow() > CLEAN as i32, "looked at again after");
    }

    /// Where the processes cannot be listed, none is said to be gone.
    #[test]
    fn what_cannot_be_listed_is_not_known() {
        struct Unlisted;
        impl Processes for Unlisted {
            fn list(&self) -> Option<Vec<i32>> {
                None
            }
            fn look(&self, _pid: i32) -> Look {
                Look::Gone
            }
            fn stop(&self, _pid: i32) {}
            fn end(&self, _pid: i32, _since: Since) {}
        }
        assert!(!end(&Unlisted, Duration::MAX));
    }
}
