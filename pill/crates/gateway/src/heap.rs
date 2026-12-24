//! The gateway's memory, as its allocator and the system count it.
//!
//! Read when liveness is asked, by the thread that answers it. How much of
//! the process is in memory cannot, alone, tell a leak from an allocator
//! keeping what it was handed back: both are a process that grows. Bytes in
//! use can. In use going up and never coming down is the program holding
//! more. In use level while held or resident go up is the allocator, or the
//! system, not giving back.

use serde::Serialize;

/// Bytes, at the moment liveness was asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct MemoryView {
    /// What the program has asked the allocator for and not handed back.
    pub in_use: u64,
    /// What the allocator has from the system: what is in use, and what
    /// was handed back to it and it has kept.
    pub held: u64,
    /// What of the process is in memory, by the system's count: the
    /// allocator's part that has been touched, and everything else (the
    /// program itself, its threads' stacks).
    pub resident: u64,
}

/// Asks the allocator. Every arena is counted: the allocator takes each
/// arena's lock in turn to count it, as it does for any allocation, and
/// walks its free lists.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub fn memory() -> Option<MemoryView> {
    // SAFETY: `mallinfo2` takes nothing and gives back a plain struct.
    let info = unsafe { libc::mallinfo2() };
    // What was mapped on its own, outside every arena, is in use and held.
    let mapped = info.hblkhd as u64;
    Some(MemoryView {
        in_use: info.uordblks as u64 + mapped,
        held: info.arena as u64 + mapped,
        resident: resident().unwrap_or(0),
    })
}

/// Where the allocator cannot be asked, nothing is said.
#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
pub fn memory() -> Option<MemoryView> {
    None
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn resident() -> Option<u64> {
    let statm = std::fs::read_to_string("/proc/self/statm").ok()?;
    let pages: u64 = statm.split(' ').nth(1)?.parse().ok()?;
    // SAFETY: `sysconf` reads a number the system keeps.
    let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    Some(pages * u64::try_from(page).ok()?)
}

#[cfg(all(test, target_os = "linux", target_env = "gnu"))]
mod tests {
    use super::*;

    #[test]
    fn what_is_allocated_shows_as_in_use_and_goes_when_it_is_freed() {
        const BIG: u64 = 64 << 20;
        // A block this size is mapped on its own, so no other test's
        // allocations can hide it.
        let before = memory().unwrap();
        let block = vec![1u8; BIG as usize];
        let with = memory().unwrap();
        assert!(
            with.in_use >= before.in_use + BIG / 2,
            "{before:?} {with:?}"
        );
        assert!(with.held >= with.in_use, "{with:?}");
        assert!(with.resident >= BIG, "{with:?}");
        assert_eq!(block[block.len() - 1], 1);
        drop(block);
        let after = memory().unwrap();
        assert!(after.in_use + BIG / 2 <= with.in_use, "{with:?} {after:?}");
    }
}
