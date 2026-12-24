//! Whether a Ctrl+Break on a console could reach anything but Pill's own.
//!
//! The watchdog leads a process group of its own (`CREATE_NEW_PROCESS_GROUP`
//! from `boot()`), so Ctrl+Break to its group reaches it alone. One started
//! another way (by hand from a terminal, or by a launcher without that flag)
//! leads no group, and Windows then treats the send as group 0: every
//! process on that console, the terminal's shell included. Windows has no
//! call that reads a process's group, so the shell instead looks at who
//! shares the console before it sends: only Pill's programs, or processes
//! the watchdog started itself (the hub's tools, MCP servers, git), may be
//! there. Anything else (a shell, a terminal's tools) and nothing is sent;
//! the caller goes to its kill, which is checked by name.
//!
//! The decision is plain data, so it is tested on every platform; the
//! Windows calls that gather it are in `win_os`.

use std::collections::HashMap;

/// How many parents up a process is followed to find the watchdog: deeper
/// than any tree the watchdog starts, short of a cycle in stale entries.
const MAX_DEPTH: usize = 64;

/// The prefix of every program Pill ships (`pill-watchdog.exe`,
/// `pill-hub.exe`, `pill-node.exe`, …), in any case.
const OURS: &str = "pill-";

/// One process, as a snapshot of the system's processes gives it.
#[derive(Debug, Clone)]
pub struct Process {
    /// The process that started it, as recorded then: it may since have
    /// exited and its id gone to another process.
    pub parent: u32,
    /// Its program's file name (no folder).
    pub program: String,
}

/// Whether a program is one of Pill's (`pill-*`, any case).
pub fn is_ours(program: &str) -> bool {
    program.get(..OURS.len()).is_some_and(|prefix| prefix.eq_ignore_ascii_case(OURS))
}

/// Whether Ctrl+Break to `target` on the console holding `on_console` can
/// only reach Pill: every process there but `me` (the shell, joined for the
/// moment) and `target` itself is a `pill-*` program or was started by
/// `target`, directly or through others. `processes` is a snapshot of the
/// system's processes taken after `on_console` was read; `created` gives a
/// process's creation time. A parent is believed only if it was created no
/// later than its child, so an id recorded for a parent that exited and was
/// given to another process never makes a stranger look like the
/// watchdog's. A process missing from the snapshot, or whose creation time
/// cannot be read, counts as not Pill's.
pub fn only_ours(on_console: &[u32], me: u32, target: u32, processes: &HashMap<u32, Process>, created: impl Fn(u32) -> Option<u64>) -> bool {
    on_console.iter().filter(|&&pid| pid != me && pid != target).all(|&pid| {
        let Some(process) = processes.get(&pid) else { return false };
        is_ours(&process.program) || started_by(pid, target, processes, &created)
    })
}

/// Whether `pid` descends from `ancestor`, following each recorded parent
/// only while it was created no later than its child.
fn started_by(pid: u32, ancestor: u32, processes: &HashMap<u32, Process>, created: &impl Fn(u32) -> Option<u64>) -> bool {
    let mut child = pid;
    for _ in 0..MAX_DEPTH {
        let Some(parent) = processes.get(&child).map(|process| process.parent) else { return false };
        if parent == 0 || parent == child || !processes.contains_key(&parent) {
            return false;
        }
        match (created(parent), created(child)) {
            (Some(parent_at), Some(child_at)) if parent_at <= child_at => {}
            _ => return false,
        }
        if parent == ancestor {
            return true;
        }
        child = parent;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: u32 = 10;
    const WATCHDOG: u32 = 20;

    fn snapshot(entries: &[(u32, u32, &str)]) -> HashMap<u32, Process> {
        entries.iter().map(|&(pid, parent, program)| (pid, Process { parent, program: program.to_owned() })).collect()
    }

    /// Creation times by id: a lower id was made earlier, unless listed.
    fn by_id(late: &'static [(u32, u64)]) -> impl Fn(u32) -> Option<u64> {
        move |pid| late.iter().find(|(id, _)| *id == pid).map_or(Some(u64::from(pid)), |(_, at)| Some(*at))
    }

    #[test]
    fn pill_programs_are_ours_in_any_case() {
        assert!(is_ours("pill-hub.exe"));
        assert!(is_ours("PILL-Watchdog.EXE"));
        assert!(!is_ours("Pill.exe"));
        assert!(!is_ours("cmd.exe"));
        assert!(!is_ours("pil"));
        assert!(!is_ours(""));
    }

    #[test]
    fn the_watchdogs_own_console_is_sent_to() {
        // boot()'s tree: the watchdog, its hub (own group), the hub's MCP
        // server and git, and a tool one of those started.
        let processes = snapshot(&[
            (ME, 1, "Pill.exe"),
            (WATCHDOG, ME, "pill-watchdog.exe"),
            (30, WATCHDOG, "pill-hub.exe"),
            (40, 30, "node.exe"),
            (50, 30, "git.exe"),
            (60, 50, "git-remote-https.exe"),
        ]);
        assert!(only_ours(&[ME, WATCHDOG, 30, 40, 50, 60], ME, WATCHDOG, &processes, by_id(&[])));
        // Alone on it, or with only the shell joined.
        assert!(only_ours(&[WATCHDOG], ME, WATCHDOG, &processes, by_id(&[])));
        assert!(only_ours(&[ME, WATCHDOG], ME, WATCHDOG, &processes, by_id(&[])));
    }

    #[test]
    fn a_watchdog_started_from_a_terminal_is_never_sent_to() {
        // By hand from cmd: the shell shares the console and is its parent,
        // not its child, so group 0 would reach it.
        let processes = snapshot(&[(5, 1, "cmd.exe"), (ME, 1, "Pill.exe"), (WATCHDOG, 5, "pill-watchdog.exe"), (30, WATCHDOG, "pill-hub.exe")]);
        assert!(!only_ours(&[5, ME, WATCHDOG, 30], ME, WATCHDOG, &processes, by_id(&[])));
        // A stranger the terminal started beside it.
        let processes = snapshot(&[(ME, 1, "Pill.exe"), (WATCHDOG, 1, "pill-watchdog.exe"), (70, 1, "python.exe")]);
        assert!(!only_ours(&[ME, WATCHDOG, 70], ME, WATCHDOG, &processes, by_id(&[])));
    }

    #[test]
    fn pill_programs_not_started_by_the_watchdog_are_still_ours() {
        let processes = snapshot(&[(ME, 1, "Pill.exe"), (WATCHDOG, 1, "pill-watchdog.exe"), (80, 1, "pill-node.exe")]);
        assert!(only_ours(&[ME, WATCHDOG, 80], ME, WATCHDOG, &processes, by_id(&[])));
    }

    #[test]
    fn a_recycled_parent_id_never_makes_a_stranger_the_watchdogs() {
        // 90's recorded parent exited and its id went to the watchdog,
        // made after 90: not the watchdog's child.
        let processes = snapshot(&[(ME, 1, "Pill.exe"), (WATCHDOG, 1, "pill-watchdog.exe"), (90, WATCHDOG, "cmd.exe")]);
        assert!(!only_ours(&[ME, WATCHDOG, 90], ME, WATCHDOG, &processes, by_id(&[(WATCHDOG, 1_000)])));
        // The same through a grandparent.
        let processes = snapshot(&[(ME, 1, "Pill.exe"), (WATCHDOG, 1, "pill-watchdog.exe"), (30, WATCHDOG, "node.exe"), (90, 30, "cmd.exe")]);
        assert!(!only_ours(&[ME, WATCHDOG, 90], ME, WATCHDOG, &processes, by_id(&[(30, 1_000)])));
    }

    #[test]
    fn what_cannot_be_read_is_not_ours() {
        let processes = snapshot(&[(ME, 1, "Pill.exe"), (WATCHDOG, 1, "pill-watchdog.exe"), (40, WATCHDOG, "node.exe"), (41, 77, "node.exe")]);
        // On the console but gone from the snapshot.
        assert!(!only_ours(&[ME, WATCHDOG, 99], ME, WATCHDOG, &processes, by_id(&[])));
        // Its creation time cannot be read.
        assert!(!only_ours(&[ME, WATCHDOG, 40], ME, WATCHDOG, &processes, |pid| (pid != 40).then_some(u64::from(pid))));
        // Its parent is not in the snapshot.
        assert!(!only_ours(&[ME, WATCHDOG, 41], ME, WATCHDOG, &processes, by_id(&[])));
    }

    #[test]
    fn a_cycle_of_stale_parents_ends() {
        let processes = snapshot(&[(ME, 1, "Pill.exe"), (WATCHDOG, 1, "pill-watchdog.exe"), (100, 101, "a.exe"), (101, 100, "b.exe"), (102, 102, "c.exe")]);
        let same_time = |_| Some(0);
        assert!(!only_ours(&[ME, WATCHDOG, 100], ME, WATCHDOG, &processes, same_time));
        assert!(!only_ours(&[ME, WATCHDOG, 102], ME, WATCHDOG, &processes, same_time));
    }
}
