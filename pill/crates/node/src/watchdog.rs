//! A watch on the node from outside Tokio: a thread of its own
//! (`node-liveness-watchdog`) that a stalled runtime never holds up.
//!
//! A task bumps a heartbeat every [`BEAT`]. Every [`BEAT`] the thread looks:
//!
//! 1. The runtime stalled: its heartbeat has not moved for
//!    [`Limits::runtime_stall`] (every worker held, a read macOS keeps in
//!    the kernel on each). The node says so and exits with
//!    [`crate::update::SUPERVISOR_ROLLBACK_EXIT`] (75, `EX_TEMPFAIL`), and
//!    its supervisor (launchd, systemd) starts it clean.
//! 2. The link wedged: it has neither heard the hub nor gone round to dial
//!    again for [`Limits::link_stall`]. It is torn down
//!    ([`crate::link::LinkLiveness::force_reconnect`]); still nothing for
//!    [`Limits::link_force_grace`] after that, the node exits as above.
//!
//! Neither while the node is closing: its stop has a watch of its own.

use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

use crate::link::mono_ms;
use crate::node::Node;

/// How often the heartbeat is bumped, and the thread looks.
pub const BEAT: Duration = Duration::from_secs(5);

/// How long each thing may stand still.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub runtime_stall: Duration,
    pub link_stall: Duration,
    pub link_force_grace: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { runtime_stall: Duration::from_secs(60), link_stall: Duration::from_secs(90), link_force_grace: Duration::from_secs(30) }
    }
}

impl Limits {
    /// The defaults, each changed by its variable in seconds where set
    /// (`PILL_NODE_RUNTIME_STALL_S`, `PILL_NODE_LINK_STALL_S`,
    /// `PILL_NODE_LINK_FORCE_GRACE_S`); 0 or unreadable keeps the default.
    pub fn from_env() -> Limits {
        let secs = |name: &str, default: Duration| std::env::var(name).ok().and_then(|v| v.trim().parse::<u64>().ok()).filter(|s| *s > 0).map_or(default, Duration::from_secs);
        let d = Limits::default();
        Limits {
            runtime_stall: secs("PILL_NODE_RUNTIME_STALL_S", d.runtime_stall),
            link_stall: secs("PILL_NODE_LINK_STALL_S", d.link_stall),
            link_force_grace: secs("PILL_NODE_LINK_FORCE_GRACE_S", d.link_force_grace),
        }
    }
}

/// What one look finds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Fine,
    /// Tear the link down.
    ForceReconnect,
    /// Exit, for the supervisor to start the node clean.
    Exit(Stall),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stall {
    Runtime,
    Link,
}

/// The watch's own memory between looks: when it last tore the link down.
#[derive(Debug, Default)]
pub struct Watch {
    limits: Limits,
    forced_at: Option<i64>,
}

/// What a look reads, every time on [`mono_ms`].
#[derive(Clone, Copy, Debug)]
pub struct Seen {
    pub now: i64,
    pub runtime_beat: i64,
    pub link_progress: i64,
    pub closing: bool,
}

impl Watch {
    pub fn new(limits: Limits) -> Watch {
        Watch { limits, forced_at: None }
    }

    /// One look.
    pub fn check(&mut self, seen: Seen) -> Verdict {
        if seen.closing {
            self.forced_at = None;
            return Verdict::Fine;
        }
        let ms = |d: Duration| i64::try_from(d.as_millis()).unwrap_or(i64::MAX);
        if seen.now.saturating_sub(seen.runtime_beat) >= ms(self.limits.runtime_stall) {
            return Verdict::Exit(Stall::Runtime);
        }
        let still = seen.now.saturating_sub(seen.link_progress);
        if still < ms(self.limits.link_stall) {
            self.forced_at = None;
            return Verdict::Fine;
        }
        match self.forced_at {
            // Torn down, and since then nothing moved on.
            Some(at) if seen.link_progress <= at => {
                if seen.now.saturating_sub(at) >= ms(self.limits.link_force_grace) {
                    Verdict::Exit(Stall::Link)
                } else {
                    Verdict::Fine
                }
            }
            _ => {
                self.forced_at = Some(seen.now);
                Verdict::ForceReconnect
            }
        }
    }
}

/// Where the runtime's heartbeat is kept.
#[derive(Debug)]
pub struct Beat(AtomicI64);

impl Default for Beat {
    fn default() -> Self {
        Beat(AtomicI64::new(mono_ms()))
    }
}

impl Beat {
    pub fn bump(&self) {
        self.0.store(mono_ms(), Ordering::Release);
    }
    pub fn at(&self) -> i64 {
        self.0.load(Ordering::Acquire)
    }
}

/// Starts the heartbeat's task and the watch's thread, for as long as the
/// node runs. `link`: the node dials the hub ([`crate::link::run`]) and its
/// line is watched too; a sandbox's server, which the hub dials, has only
/// its runtime watched.
pub fn run(node: &Arc<Node>, link: bool) {
    run_with(node, Limits::from_env(), link, Box::new(exit_for));
}

/// What exits the process ([`run`]): a test gives its own.
pub type ExitHook = Box<dyn Fn(Stall) + Send + 'static>;

///
/// Said straight to stderr's descriptor and ended with `_exit`: a worker
/// held while it holds the log's or stderr's lock (or an exit handler that
/// waits on one) never keeps a stuck node from ending.
fn exit_for(stall: Stall) {
    let what = match stall {
        Stall::Runtime => "pill-node: watchdog: the node's runtime stopped moving on (every worker held); exiting with 75 for the supervisor to start it clean\n",
        Stall::Link => "pill-node: watchdog: the link to the hub stayed wedged after it was torn down; exiting with 75 for the supervisor to start it clean\n",
    };
    #[cfg(unix)]
    {
        // SAFETY: a write of a static buffer to descriptor 2, and `_exit`,
        // which runs no handler and takes no lock.
        unsafe {
            let _ = libc::write(2, what.as_ptr().cast(), what.len());
            libc::_exit(crate::update::SUPERVISOR_ROLLBACK_EXIT);
        }
    }
    #[cfg(not(unix))]
    {
        eprint!("{what}");
        std::process::exit(crate::update::SUPERVISOR_ROLLBACK_EXIT);
    }
}

/// Whether a look comes too late to be read (`slept` past twice its
/// [`BEAT`]: the machine slept, or the process was paused): the runtime's
/// heartbeat is given a beat to catch up first, never taken as stalled.
pub fn overslept(slept: Duration) -> bool {
    slept > BEAT * 2
}

/// [`run`], with its limits and what exits.
pub fn run_with(node: &Arc<Node>, limits: Limits, link: bool, exit: ExitHook) {
    let beat = Arc::new(Beat::default());
    {
        let beat = beat.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(BEAT);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tick.tick().await;
                beat.bump();
            }
        });
    }
    let weak = Arc::downgrade(node);
    let watch = move || {
        let mut watch = Watch::new(limits);
        loop {
            let began = std::time::Instant::now();
            std::thread::sleep(BEAT);
            if overslept(began.elapsed()) {
                continue;
            }
            let Some(node) = weak.upgrade() else { return };
            let now = mono_ms();
            let link_progress = if link { node.link.liveness.progress_ms() } else { now };
            let seen = Seen { now, runtime_beat: beat.at(), link_progress, closing: node.closing.load(Ordering::Acquire) };
            match watch.check(seen) {
                Verdict::Fine => {}
                Verdict::ForceReconnect => {
                    tracing::warn!(still_ms = seen.now - seen.link_progress, "watchdog: the link to the hub has not moved on; it is torn down and dialled again");
                    node.link.liveness.force_reconnect();
                }
                // Said by the exit itself, never through the log, whose
                // lock a held worker may keep.
                Verdict::Exit(stall) => {
                    exit(stall);
                    return;
                }
            }
        }
    };
    if let Err(err) = std::thread::Builder::new().name("node-liveness-watchdog".into()).spawn(watch) {
        tracing::warn!(error = %err, "the node's watchdog did not start");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits() -> Limits {
        Limits { runtime_stall: Duration::from_secs(60), link_stall: Duration::from_secs(90), link_force_grace: Duration::from_secs(30) }
    }

    fn seen(now: i64, runtime_beat: i64, link_progress: i64) -> Seen {
        Seen { now, runtime_beat, link_progress, closing: false }
    }

    #[test]
    fn a_runtime_that_stops_moving_on_exits() {
        let mut watch = Watch::new(limits());
        assert_eq!(watch.check(seen(59_000, 0, 59_000)), Verdict::Fine);
        assert_eq!(watch.check(seen(60_000, 0, 60_000)), Verdict::Exit(Stall::Runtime));
    }

    #[test]
    fn a_wedged_link_is_torn_down_once_then_exits_if_it_stays_wedged() {
        let mut watch = Watch::new(limits());
        assert_eq!(watch.check(seen(89_000, 89_000, 0)), Verdict::Fine);
        assert_eq!(watch.check(seen(90_000, 90_000, 0)), Verdict::ForceReconnect);
        assert_eq!(watch.check(seen(100_000, 100_000, 0)), Verdict::Fine, "torn down once, then given its grace");
        assert_eq!(watch.check(seen(119_000, 119_000, 0)), Verdict::Fine);
        assert_eq!(watch.check(seen(120_000, 120_000, 0)), Verdict::Exit(Stall::Link));
    }

    #[test]
    fn a_link_that_moves_on_after_its_tear_down_is_fine_again() {
        let mut watch = Watch::new(limits());
        assert_eq!(watch.check(seen(90_000, 90_000, 0)), Verdict::ForceReconnect);
        assert_eq!(watch.check(seen(95_000, 95_000, 94_000)), Verdict::Fine);
        // Wedged again much later: torn down again first, never an exit at once.
        assert_eq!(watch.check(seen(184_000, 184_000, 94_000)), Verdict::ForceReconnect);
    }

    #[test]
    fn nothing_is_done_while_the_node_closes() {
        let mut watch = Watch::new(limits());
        let closing = Seen { now: 1_000_000, runtime_beat: 0, link_progress: 0, closing: true };
        assert_eq!(watch.check(closing), Verdict::Fine);
        assert_eq!(watch.check(closing), Verdict::Fine);
    }

    #[test]
    fn a_look_that_comes_late_after_a_sleep_is_passed_over() {
        assert!(!overslept(BEAT));
        assert!(!overslept(BEAT * 2));
        assert!(overslept(BEAT * 2 + Duration::from_millis(1)));
        assert!(overslept(Duration::from_secs(600)), "the machine slept");
    }

    #[test]
    fn limits_default_as_documented() {
        let d = Limits::default();
        assert_eq!((d.runtime_stall, d.link_stall, d.link_force_grace), (Duration::from_secs(60), Duration::from_secs(90), Duration::from_secs(30)));
    }
}
