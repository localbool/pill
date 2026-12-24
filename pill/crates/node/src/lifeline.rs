//! A managed node's lifeline to the process that started it.
//!
//! A hub that starts this machine's node (`pill-hub`'s `local`) passes
//! `run --exit-with-parent` and the read end of a pipe as standard input,
//! and keeps the write end for as long as it runs. Nothing is ever written:
//! the pipe only ends. When the hub exits, however it exits (a clean stop, a
//! SIGKILL, a crash of the app around it), the kernel closes its end, the
//! node reads the end of the pipe and stops the way a SIGTERM stops it: at
//! its stop, after it has started in full, never part way through.
//!
//! Where the system has no atomic close-on-exec pipe (macOS: `pipe` then
//! `fcntl`), a child another hub thread starts in that gap could inherit
//! the write end and keep the pipe open after the hub is gone. There the
//! node also looks at its parent once a second: a parent that is not the
//! one it started under is the same end.
//!
//! Without the flag nothing here runs: a node started by hand, by a service
//! manager or by `join` reads nothing of its standard input and lives on its
//! own. With the flag, a standard input that is not a pipe is refused before
//! the node holds its folder: it was not started by a hub.
//!
//! The pipe is moved off standard input to a descriptor of the node's own
//! that no process it starts inherits, and standard input is `/dev/null`
//! again: what the node runs reads the same standard input it always did,
//! and none of it holds the lifeline. A restart on a new binary
//! ([`crate::update::exec`]) hands the pipe back as the new binary's
//! standard input, with the same arguments, so the new binary keeps it.
//!
//! A hub that restarts (a SIGHUP, or a swap to its new release) leaves its
//! node running: it first closes the node's connection saying the hub is
//! restarting, and only then lets go of the pipe. The node, told so, arms a
//! restart grace ([`arm_restart_grace`]): the end of the pipe while it is
//! armed is not the end of the node, which dials the hub again and goes on
//! with every turn it runs. Welcomed by the hub that came back
//! ([`hub_reconnected`]), the node is that hub's, through its connection:
//! the old parent's end no longer stops it. No hub back within the grace,
//! and it stops as it would have at the end of the pipe; nor does one it
//! was welcomed by and lost stay gone for longer than the grace
//! ([`hub_lost`]), so a node never runs on for ever with no hub. The end
//! of the pipe with no grace armed (the hub killed, or crashed) stops it at
//! once, as before.

use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::Instant;

/// The argument after `run` that makes standard input the lifeline.
pub const FLAG: &str = "--exit-with-parent";

struct Lifeline {
    /// The pipe's read end, off standard input and closed on `exec`.
    #[cfg(unix)]
    fd: std::os::fd::OwnedFd,
    /// The parent the node started under, where a parent that changes is
    /// also the end (no atomic close-on-exec pipe).
    #[cfg(all(unix, not(target_os = "linux")))]
    parent: libc::pid_t,
}

static LIFELINE: OnceLock<Lifeline> = OnceLock::new();

/// How long a node told the hub is restarting waits for a hub to welcome
/// it again once its lifeline has ended, when [`GRACE_VAR`] does not say.
pub const DEFAULT_RESTART_GRACE: Duration = Duration::from_millis(120_000);
/// The restart grace in milliseconds, for a test that cannot wait two minutes.
pub const GRACE_VAR: &str = "PILL_NODE_RESTART_GRACE_MS";

/// The restart grace: [`GRACE_VAR`], or [`DEFAULT_RESTART_GRACE`].
pub fn restart_grace() -> Duration {
    std::env::var(GRACE_VAR).ok().and_then(|ms| ms.trim().parse::<u64>().ok()).map(Duration::from_millis).unwrap_or(DEFAULT_RESTART_GRACE)
}

/// Where a managed node stands with the process that started it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Standing {
    /// The pipe has ended (or the parent changed).
    ended: bool,
    /// A hub restart's grace runs until then: the end of the pipe before
    /// it stops nothing.
    grace_until: Option<Instant>,
    /// Welcomed by a hub after it was told the hub restarts: that hub, not
    /// the process that started the node, keeps it now.
    adopted: bool,
    /// A hub's connection is open and welcomed.
    connected: bool,
    /// The last hub said it is stopping (not restarting): a node it, or
    /// one before it, kept after a restart has no hub to wait for.
    hub_stopped: bool,
}

/// What [`Standing`] says of the node now.
#[derive(Debug, PartialEq, Eq)]
enum Verdict {
    /// It runs on.
    Alive,
    /// It runs on until then, unless something changes first.
    Until(Instant),
    /// The process that started it is gone, and no hub keeps it: it stops.
    Parted,
}

impl Standing {
    fn verdict(&self, now: Instant) -> Verdict {
        if self.hub_stopped && (self.ended || self.adopted) {
            return Verdict::Parted;
        }
        if !self.ended {
            return Verdict::Alive;
        }
        if self.adopted && self.connected {
            return Verdict::Alive;
        }
        match self.grace_until {
            Some(until) if now < until => Verdict::Until(until),
            _ => Verdict::Parted,
        }
    }
}

/// The lifeline's end, and a hub restart's grace over it.
struct Grace {
    standing: watch::Sender<Standing>,
    /// The grace a restart arms, and a lost hub's (set apart for tests).
    grace: Mutex<Option<Duration>>,
}

impl Grace {
    fn new() -> Grace {
        Grace { standing: watch::channel(Standing::default()).0, grace: Mutex::new(None) }
    }

    fn grace(&self) -> Duration {
        let mut grace = self.grace.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        *grace.get_or_insert_with(restart_grace)
    }

    fn end(&self) {
        self.standing.send_modify(|standing| standing.ended = true);
    }

    fn arm(&self) {
        let until = Instant::now() + self.grace();
        self.standing.send_modify(|standing| {
            standing.grace_until = Some(until);
            standing.hub_stopped = false;
        });
    }

    fn stopped(&self) {
        self.standing.send_modify(|standing| standing.hub_stopped = true);
    }

    fn reconnected(&self) {
        self.standing.send_modify(|standing| {
            if standing.grace_until.is_some() || standing.adopted {
                standing.adopted = true;
                standing.grace_until = None;
            }
            standing.connected = true;
            standing.hub_stopped = false;
        });
    }

    fn lost(&self) {
        let until = Instant::now() + self.grace();
        self.standing.send_modify(|standing| {
            // A hub that adopted the node and is gone: as long as a restart
            // gets to come back, then the node stops. Counted from the end
            // of the welcomed connection alone: a dial that fails after
            // (each one says the line is lost) never puts it off, or a node
            // whose hub never came back would dial it for ever.
            let was = std::mem::replace(&mut standing.connected, false);
            if standing.adopted && was {
                standing.grace_until = Some(standing.grace_until.map_or(until, |armed| armed.max(until)));
            }
        });
    }

    async fn parted(&self) {
        let mut standing = self.standing.subscribe();
        loop {
            let verdict = standing.borrow_and_update().verdict(Instant::now());
            match verdict {
                Verdict::Parted => return,
                Verdict::Alive => {
                    if standing.changed().await.is_err() {
                        return std::future::pending().await;
                    }
                }
                Verdict::Until(until) => {
                    tokio::select! {
                        _ = tokio::time::sleep_until(until) => {}
                        changed = standing.changed() => if changed.is_err() { return std::future::pending().await },
                    }
                }
            }
        }
    }
}

static GRACE: OnceLock<Grace> = OnceLock::new();

fn grace() -> &'static Grace {
    GRACE.get_or_init(Grace::new)
}

/// Whether the node runs with a lifeline: a hub on its machine started it.
pub fn managed() -> bool {
    LIFELINE.get().is_some()
}

/// The hub said it is restarting: the end of the lifeline from now, within
/// the restart grace, leaves the node running while it dials the hub again.
/// Nothing for a node with no lifeline.
pub fn arm_restart_grace() {
    if LIFELINE.get().is_some() {
        tracing::info!(grace_ms = grace().grace().as_millis() as u64, "hub: restarting; this node runs on and dials it again");
        grace().arm();
    }
}

/// The hub said it is stopping: a node a restart left running (or whose
/// lifeline has ended) stops now, with no hub to wait for. Nothing for a
/// node with no lifeline; one whose hub still holds its lifeline is told
/// to stop by that hub.
pub fn hub_stopping() {
    if LIFELINE.get().is_some() {
        tracing::info!("hub: stopping; a node it no longer started stops with it");
        grace().stopped();
    }
}

/// A hub welcomed the node: one it was told restarts keeps it from now on.
pub fn hub_reconnected() {
    if LIFELINE.get().is_some() {
        grace().reconnected();
    }
}

/// The hub's connection ended, however it ended.
pub fn hub_lost() {
    if LIFELINE.get().is_some() {
        grace().lost();
    }
}

/// Whether `pill-node run` was given [`FLAG`]: `args` are those after `run`.
pub fn asked(mut args: impl Iterator<Item = String>) -> bool {
    args.any(|arg| arg == FLAG)
}

/// Takes standard input as the lifeline. Called first thing in `main`,
/// before any other thread exists. Refuses a standard input that is not a
/// pipe.
pub fn take() -> std::io::Result<()> {
    #[cfg(unix)]
    let fd = {
        use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
        // SAFETY: `stat` is plain data; `fstat` fills it for standard input.
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(0, &mut stat) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        if stat.st_mode & libc::S_IFMT != libc::S_IFIFO {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "standard input is not a pipe"));
        }
        // SAFETY: a copy of standard input at a free descriptor above 2,
        // closed on `exec`; it is owned here alone.
        let raw = unsafe { libc::fcntl(0, libc::F_DUPFD_CLOEXEC, 3) };
        if raw < 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: `raw` was just made and nothing else holds it.
        let fd = unsafe { OwnedFd::from_raw_fd(raw) };
        let null = std::fs::File::open("/dev/null")?;
        // SAFETY: standard input becomes `/dev/null`; the pipe stays at `fd`.
        if unsafe { libc::dup2(null.as_raw_fd(), 0) } < 0 {
            return Err(std::io::Error::last_os_error());
        }
        fd
    };
    let _ = LIFELINE.set(Lifeline {
        #[cfg(unix)]
        fd,
        // SAFETY: always succeeds.
        #[cfg(all(unix, not(target_os = "linux")))]
        parent: unsafe { libc::getppid() },
    });
    Ok(())
}

/// Starts reading the lifeline on a thread of its own, which never holds
/// up an exit. Nothing when there is none.
pub fn watch() -> std::io::Result<()> {
    #[cfg(unix)]
    let fd = {
        let Some(lifeline) = LIFELINE.get() else { return Ok(()) };
        lifeline.fd.try_clone()?
    };
    #[cfg(not(unix))]
    if LIFELINE.get().is_none() {
        return Ok(());
    }
    std::thread::Builder::new().name("lifeline".into()).spawn(move || {
        #[cfg(unix)]
        until_the_end(&fd);
        #[cfg(not(unix))]
        {
            use std::io::Read;
            let mut pipe = std::io::stdin();
            let mut buf = [0u8; 64];
            loop {
                match pipe.read(&mut buf) {
                    Ok(n) if n > 0 => continue,
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    _ => break,
                }
            }
        }
        grace().end();
    })?;
    Ok(())
}

/// Returns when the pipe has ended (or cannot be read), or, where the
/// parent is also watched, when the node's parent is no longer the one it
/// started under. Whatever is written to the pipe is not a message: only
/// the end is.
#[cfg(unix)]
fn until_the_end(fd: &std::os::fd::OwnedFd) {
    use std::os::fd::AsRawFd;
    // How long a wait for the pipe lasts before the parent is looked at.
    #[cfg(target_os = "linux")]
    const TICK_MS: libc::c_int = -1;
    #[cfg(not(target_os = "linux"))]
    const TICK_MS: libc::c_int = 1000;
    let mut buf = [0u8; 64];
    loop {
        let mut ready = libc::pollfd { fd: fd.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        // SAFETY: one `pollfd` of a descriptor this thread holds open.
        let n = unsafe { libc::poll(&mut ready, 1, TICK_MS) };
        if n < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return;
        }
        if n == 0 {
            #[cfg(not(target_os = "linux"))]
            if parent_changed() {
                return;
            }
            continue;
        }
        // SAFETY: reads into `buf`, at most its length.
        let read = unsafe { libc::read(fd.as_raw_fd(), buf.as_mut_ptr().cast(), buf.len()) };
        if read > 0 {
            continue;
        }
        if read < 0 && matches!(std::io::Error::last_os_error().kind(), std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock) {
            continue;
        }
        return;
    }
}

/// The node's parent is not the one it started under, or is `launchd`/init:
/// whoever started it is gone.
#[cfg(all(unix, not(target_os = "linux")))]
fn parent_changed() -> bool {
    let Some(lifeline) = LIFELINE.get() else { return false };
    // SAFETY: always succeeds.
    let now = unsafe { libc::getppid() };
    now != lifeline.parent || now == 1
}

/// Resolves once the process that started the node is gone and no hub
/// keeps it ([`arm_restart_grace`]); never, for a node with no lifeline.
pub async fn parted() {
    match LIFELINE.get() {
        Some(_) => grace().parted().await,
        None => std::future::pending().await,
    }
}

/// The lifeline as the next binary's standard input, for a restart by
/// `exec`. None when there is none.
#[cfg(unix)]
pub fn for_exec() -> Option<std::io::Result<std::process::Stdio>> {
    LIFELINE.get().map(|lifeline| lifeline.fd.try_clone().map(std::process::Stdio::from))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_flag_after_run_asks_for_a_lifeline() {
        let args = |words: &[&str]| words.iter().map(|word| (*word).to_owned()).collect::<Vec<_>>().into_iter();
        assert!(asked(args(&["--exit-with-parent"])));
        assert!(asked(args(&["--other", "--exit-with-parent"])));
        assert!(!asked(args(&[])));
        assert!(!asked(args(&["--exit-with-parent=no"])));
    }

    fn grace_of(ms: u64) -> Grace {
        let grace = Grace::new();
        *grace.grace.lock().unwrap() = Some(Duration::from_millis(ms));
        grace
    }

    /// Whether `parted` has resolved by `within`.
    async fn parts_within(grace: &Grace, within: Duration) -> bool {
        tokio::time::timeout(within, grace.parted()).await.is_ok()
    }

    /// The end of the pipe with no restart said stops the node at once, as
    /// it always did: a hub killed or crashed.
    #[tokio::test(start_paused = true)]
    async fn the_end_with_no_restart_said_parts_at_once() {
        let grace = grace_of(5_000);
        assert!(!parts_within(&grace, Duration::from_secs(60)).await, "nothing ended: it runs on");
        grace.reconnected();
        grace.end();
        assert!(parts_within(&grace, Duration::from_millis(1)).await, "a welcome with no restart said keeps nothing");
    }

    /// Told the hub restarts, the end of the pipe leaves the node running;
    /// welcomed again within the grace, it runs on for good, whatever the
    /// old parent's end.
    #[tokio::test(start_paused = true)]
    async fn the_end_within_a_restarts_grace_and_a_welcome_keeps_the_node() {
        let grace = grace_of(5_000);
        grace.reconnected();
        grace.arm();
        grace.lost();
        grace.end();
        assert!(!parts_within(&grace, Duration::from_millis(4_000)).await, "within the grace it runs on");
        grace.reconnected();
        assert!(!parts_within(&grace, Duration::from_secs(3_600)).await, "welcomed again: the new hub keeps it");
        assert_eq!(grace.standing.borrow().verdict(Instant::now()), Verdict::Alive);
    }

    /// The link says the line is lost after every dial, failed ones too
    /// (every few seconds while no hub answers): an adopted node whose hub
    /// is gone still parts a grace after the welcomed connection ended,
    /// never put off by the failed dials.
    #[tokio::test(start_paused = true)]
    async fn failed_dials_after_an_adopted_hub_is_gone_never_put_the_grace_off() {
        let grace = grace_of(10_000);
        grace.arm();
        grace.lost();
        grace.end();
        grace.reconnected();
        let parted = async { grace.parted().await };
        tokio::pin!(parted);
        assert!(tokio::time::timeout(Duration::from_secs(60), &mut parted).await.is_err(), "adopted and connected: it runs on");
        // The new hub is gone without a word (killed): the line ends, then
        // each dial fails and says so again, 1 to 5 s apart.
        let began = Instant::now();
        grace.lost();
        let mut gap = 1u64;
        loop {
            match tokio::time::timeout(Duration::from_secs(gap), &mut parted).await {
                Ok(()) => break,
                Err(_) => {
                    grace.lost();
                    gap = gap % 5 + 1;
                }
            }
            assert!(began.elapsed() < Duration::from_secs(30), "the failed dials put the grace off");
        }
        let waited = began.elapsed();
        assert!(waited >= Duration::from_millis(9_900) && waited <= Duration::from_millis(10_100), "parted after {waited:?}");
    }

    /// A hub that adopted the node and says it stops: the node parts at
    /// once, never waiting a grace for one to come back. One whose old hub
    /// still holds its lifeline is left for that hub's stop.
    #[tokio::test(start_paused = true)]
    async fn a_hub_that_adopted_the_node_and_stops_parts_it_at_once() {
        let grace = grace_of(60_000);
        grace.stopped();
        assert!(!parts_within(&grace, Duration::from_secs(5)).await, "its own hub's lifeline still holds: that hub stops it");
        grace.arm();
        grace.lost();
        grace.end();
        grace.reconnected();
        assert!(!parts_within(&grace, Duration::from_secs(5)).await);
        grace.stopped();
        grace.lost();
        assert!(parts_within(&grace, Duration::from_millis(1)).await, "no grace for a hub that said it stops");
    }

    /// Told the hub restarts and no hub back within the grace: it stops.
    #[tokio::test(start_paused = true)]
    async fn the_end_within_a_restarts_grace_with_no_hub_back_parts_when_it_runs_out() {
        let grace = grace_of(5_000);
        grace.arm();
        grace.lost();
        let began = Instant::now();
        grace.end();
        assert!(parts_within(&grace, Duration::from_secs(60)).await);
        let waited = began.elapsed();
        assert!(waited >= Duration::from_millis(4_900) && waited <= Duration::from_millis(5_100), "parted after {waited:?}");
    }

    /// The pipe ending before the restart is said (a race the hub's order
    /// makes rare) still parts at once only if nothing is armed by then;
    /// armed while the end is waited on, it waits.
    #[tokio::test(start_paused = true)]
    async fn arming_wakes_a_wait_already_under_way() {
        let grace = grace_of(5_000);
        let parted = async { grace.parted().await };
        tokio::pin!(parted);
        assert!(tokio::time::timeout(Duration::from_millis(10), &mut parted).await.is_err());
        grace.arm();
        grace.end();
        assert!(tokio::time::timeout(Duration::from_millis(4_000), &mut parted).await.is_err(), "armed: it waits");
        assert!(tokio::time::timeout(Duration::from_millis(2_000), &mut parted).await.is_ok(), "the grace ran out");
    }

    /// A hub that adopted the node and then went without a word (no
    /// restart said): the node waits a grace for one to come back, then
    /// stops, never running on with no hub.
    #[tokio::test(start_paused = true)]
    async fn an_adopted_node_whose_hub_is_gone_parts_after_the_grace() {
        let grace = grace_of(5_000);
        grace.arm();
        grace.lost();
        grace.end();
        grace.reconnected();
        assert!(!parts_within(&grace, Duration::from_secs(600)).await);
        grace.lost();
        assert!(!parts_within(&grace, Duration::from_millis(4_000)).await, "a hub restarting gets its grace");
        assert!(parts_within(&grace, Duration::from_millis(2_000)).await, "none came back: it stops");
    }
}
