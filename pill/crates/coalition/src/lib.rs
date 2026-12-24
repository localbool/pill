//! `pill-coalition`: spawn a node's child processes from workers that live
//! in launchd coalitions of their own.
//!
//! On macOS every process a LaunchAgent starts, and everything those start,
//! share the agent's launchd coalition, and the scheduler caps a coalition
//! as a whole. A node that runs many agent processes at once starves them:
//! measured, a second of CPU took 25 seconds of wall time inside the node's
//! coalition and 2.3 seconds in a coalition of its own. So the node starts a
//! small pool of workers, each its own `ProcessType=Interactive` launchd job
//! (so its own coalition), and asks one of them to spawn each child.
//!
//! The worker owns nothing of the child but its pid: the node makes the
//! child's stdin, stdout and stderr (pipes, `/dev/null`, or its own) and
//! hands them to the worker with `SCM_RIGHTS`, along with the write end of
//! a fourth pipe, the exit pipe. When the child ends the worker writes its
//! raw wait status there (four bytes) without reaping it: the child stays
//! a zombie, its pid reserved as under Tokio, until the node closes its end
//! of the exit pipe, and only then is it reaped. So the node reads the four
//! bytes and drops the pipe; it never reads on to EOF, which would not come
//! while the worker holds the pid. The node keeps the other ends, so to the
//! node the child looks like any child it started itself.
//!
//! - [`proto`]: the frames on the worker's socket, descriptor passing, and
//!   peer checks.
//! - [`worker`]: the worker, single-threaded and without a runtime.
//! - [`launchd`]: the workers' launchd jobs (and a direct backend for tests
//!   and for platforms without launchd).
//! - [`pool`]: the node's side: the pool and the handle of a spawned child.
//!
//! Pool size comes from `PILL_MACOS_COALITION_POOL` ([`default_pool_size`]):
//! `0` turns the pool off; callers fall back to spawning directly whenever
//! [`PoolError::should_fall_back`] says nothing was started.
//!
//! # What a pooled child inherits
//!
//! A pooled child should not be able to tell it was not started by the node:
//!
//! - environment and working folder: the node's, sent whole with each
//!   request;
//! - open-file limit: the node's soft limit ([`PoolConfig::nofile`]), set
//!   on each worker's job and by the worker itself;
//! - signals: an empty mask and default dispositions, whatever the worker
//!   has;
//! - privacy (TCC) grants: those of [`PoolConfig::worker_exe`]. A launchd
//!   job is its own responsible process, so on macOS production callers
//!   must set `worker_exe` to the node's own signed binary
//!   (`std::env::current_exe()`, `PillNode.app/Contents/MacOS/pill-node`)
//!   and [`PoolConfig::worker_args`] to a subcommand whose handler calls
//!   [`run_worker_from_args`] first thing in `main`, before a Tokio runtime
//!   or any other thread starts. Pointed at the bare `pill-coalition-worker`
//!   (for tests), pooled agents lose the node's Full Disk Access and
//!   removable-volume grants.

pub mod launchd;

#[cfg(unix)]
pub mod pool;
#[cfg(unix)]
pub mod proto;
#[cfg(unix)]
pub mod worker;

#[cfg(unix)]
pub use launchd::DirectBackend;
#[cfg(target_os = "macos")]
pub use launchd::RealLaunchd;
pub use launchd::{
    label_for, label_prefix_for, labels_in_domain, render_worker_plist, LaunchdBackend,
    WorkerLaunch, WorkerPlist,
};
#[cfg(unix)]
pub use pool::{
    ChildParts, CoalitionPool, ExitPipe, PoolConfig, PoolError, SpawnSpec, SpawnedChild, StdioSpec,
};
#[cfg(unix)]
pub use worker::{run_worker, run_worker_from_args, WorkerArgs};

/// The most workers a pool runs, whatever `PILL_MACOS_COALITION_POOL` says.
pub const MAX_POOL_SIZE: usize = 32;

/// The environment variable that sizes the pool.
pub const POOL_SIZE_ENV: &str = "PILL_MACOS_COALITION_POOL";

/// How many workers a pool runs: `"0"` is none (the pool is off), a number
/// from 1 up is that many (at most [`MAX_POOL_SIZE`]), and anything else,
/// or nothing, is one per CPU, from 4 to 16.
pub fn parse_pool_size(raw: Option<&str>, cpu_count: usize) -> usize {
    let fallback = cpu_count.clamp(4, 16);
    match raw.map(str::trim) {
        Some(text) => match text.parse::<usize>() {
            Ok(0) => 0,
            Ok(n) => n.clamp(1, MAX_POOL_SIZE),
            Err(_) => fallback,
        },
        None => fallback,
    }
}

/// [`parse_pool_size`] of `PILL_MACOS_COALITION_POOL` and this machine's
/// CPUs.
pub fn default_pool_size() -> usize {
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let raw = std::env::var(POOL_SIZE_ENV).ok();
    parse_pool_size(raw.as_deref(), cpus)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pool_size_zero_turns_it_off() {
        assert_eq!(parse_pool_size(Some("0"), 8), 0);
        assert_eq!(parse_pool_size(Some(" 0 "), 8), 0);
    }

    #[test]
    fn pool_size_is_clamped() {
        assert_eq!(parse_pool_size(Some("1"), 8), 1);
        assert_eq!(parse_pool_size(Some("7"), 8), 7);
        assert_eq!(parse_pool_size(Some("32"), 8), 32);
        assert_eq!(parse_pool_size(Some("33"), 8), MAX_POOL_SIZE);
        assert_eq!(parse_pool_size(Some("100000"), 8), MAX_POOL_SIZE);
    }

    #[test]
    fn pool_size_defaults_to_cpus_between_4_and_16() {
        assert_eq!(parse_pool_size(None, 1), 4);
        assert_eq!(parse_pool_size(None, 8), 8);
        assert_eq!(parse_pool_size(None, 64), 16);
        for bad in ["", "-1", "abc", "1.5", "  "] {
            assert_eq!(parse_pool_size(Some(bad), 2), 4, "{bad:?}");
            assert_eq!(parse_pool_size(Some(bad), 12), 12, "{bad:?}");
        }
    }
}
