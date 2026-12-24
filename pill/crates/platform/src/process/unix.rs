//! The Unix process tree: a process group the leader leads, its leader
//! peeked at (`waitid` with `WNOWAIT`) and reaped only at teardown, after
//! `killpg` has reached whatever is left. See the [module](super) for the
//! order.

use std::io;
use std::time::Duration;

#[cfg(feature = "async")]
use super::AsyncProcessTree;
use super::{ExitStatus, LaunchSpec, ProcessSupervisor, ProcessTree};
use crate::PlatformCapability;

/// Starts [`UnixTree`]s: `spec` with its child setup, in a process group of
/// its own. Needs no runtime to start or to wait on synchronously; the
/// async forms ([`AsyncProcessTree`]) need a tokio runtime.
#[derive(Clone, Copy, Debug, Default)]
pub struct UnixSupervisor;

impl ProcessSupervisor for UnixSupervisor {
    type Tree = UnixTree;

    fn capability(&self) -> PlatformCapability {
        super::capability()
    }

    fn spawn(&self, spec: LaunchSpec) -> io::Result<UnixTree> {
        use std::os::unix::process::CommandExt;
        // `to_std` carries the spec's child setup (std runs it after the
        // group is set, just before exec), so none is ever left out.
        let mut command = spec.to_std();
        command.process_group(0);
        let child = command.spawn()?;
        let pgid = libc::pid_t::try_from(child.id()).map_err(|_| io::Error::other("the child's pid does not fit a pid_t"))?;
        Ok(UnixTree {
            child,
            pgid,
            ended: None,
            finished: None,
            #[cfg(feature = "async")]
            sigchld: None,
        })
    }
}

/// A started process group. Dropped before teardown, it kills the group and
/// has the leader reaped off the dropping thread.
pub struct UnixTree {
    child: std::process::Child,
    /// The group's id: the leader's pid.
    pgid: libc::pid_t,
    /// How the leader ended, as a peek saw it: it is not reaped yet, so its
    /// pid (and the group's id) is still reserved.
    ended: Option<ExitStatus>,
    /// Torn down: the leader is reaped, and nothing is signalled again.
    finished: Option<ExitStatus>,
    /// `SIGCHLD`s, for the async waits; made at the first that waits.
    #[cfg(feature = "async")]
    sigchld: Option<tokio::signal::unix::Signal>,
}

impl std::fmt::Debug for UnixTree {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UnixTree").field("pgid", &self.pgid).field("ended", &self.ended).field("finished", &self.finished).finish()
    }
}

/// How often a teardown looks whether what the leader left has gone.
const LEFTOVER_POLL: Duration = Duration::from_millis(20);

impl UnixTree {
    /// The group's id (the leader's pid).
    pub fn pgid(&self) -> u32 {
        self.pgid as u32
    }

    /// Signals the whole group, while the leader is unreaped; after
    /// teardown, nothing. A group already gone is `Ok`.
    fn signal_group(&self, signal: libc::c_int) -> io::Result<()> {
        if self.finished.is_some() {
            return Ok(());
        }
        // SAFETY: a plain signal to the group this tree leads, whose id the
        // unreaped leader keeps from being anyone else's.
        if unsafe { libc::killpg(self.pgid, signal) } != 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() != Some(libc::ESRCH) {
                return Err(err);
            }
        }
        Ok(())
    }

    /// The leader's end, without reaping it: `WNOHANG` asks without
    /// waiting, else this blocks until it ends.
    fn peek(&mut self, block: bool) -> io::Result<Option<ExitStatus>> {
        if let Some(status) = self.finished.or(self.ended) {
            return Ok(Some(status));
        }
        let flags = libc::WEXITED | libc::WNOWAIT | if block { 0 } else { libc::WNOHANG };
        loop {
            // SAFETY: waitid fills `info`, made zeroed here (so an answer
            // of "not yet" leaves si_pid 0), and reaps nothing (WNOWAIT).
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            if unsafe { libc::waitid(libc::P_PID, self.pgid as libc::id_t, &mut info, flags) } != 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(err);
            }
            let status = status_of(&info);
            if status.is_some() {
                self.ended = status;
            }
            return Ok(status);
        }
    }

    /// Reaps the leader, which a peek saw end (so this does not wait), and
    /// marks the tree torn down.
    fn reap(&mut self) -> io::Result<ExitStatus> {
        if let Some(status) = self.finished {
            return Ok(status);
        }
        let status = self.child.wait()?.into();
        self.finished = Some(status);
        Ok(status)
    }

    /// Kills what is left of the group (the leader has ended, unreaped),
    /// then reaps the leader.
    fn kill_rest_and_reap(&mut self) -> io::Result<ExitStatus> {
        self.signal_group(libc::SIGKILL)?;
        self.reap()
    }

    /// Whether anything but the leader is left in the group, running.
    fn others_left(&self) -> bool {
        others_in_group(self.pgid, self.pgid)
    }

    /// Waits for the leader to end, by `SIGCHLD`: the stream is made before
    /// the first peek, so a child that ends after a peek always wakes the
    /// next wait (tokio keeps a signal that came since the stream was made),
    /// and a wait idles with no timer at all. Only where no stream can be
    /// made does it look again on a growing pause (5 ms up to 250 ms).
    #[cfg(feature = "async")]
    async fn exited_async(&mut self) -> io::Result<ExitStatus> {
        if let Some(status) = self.finished.or(self.ended) {
            return Ok(status);
        }
        if self.sigchld.is_none() {
            self.sigchld = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::child()).ok();
        }
        let mut backoff = Duration::from_millis(5);
        loop {
            if let Some(status) = self.peek(false)? {
                return Ok(status);
            }
            match &mut self.sigchld {
                Some(sigchld) => {
                    // None: the runtime is going away; poll from here on.
                    if sigchld.recv().await.is_none() {
                        self.sigchld = None;
                    }
                }
                None => {
                    tokio::time::sleep(backoff).await;
                    backoff = (backoff * 2).min(Duration::from_millis(250));
                }
            }
        }
    }

    /// Up to `until` for what the leader left to go by itself.
    #[cfg(feature = "async")]
    async fn leftovers_go_by(&self, until: tokio::time::Instant) {
        while tokio::time::Instant::now() < until && self.others_left() {
            tokio::time::sleep(LEFTOVER_POLL).await;
        }
    }
}

/// A child's end as `waitid` told it; `None` when it has not ended.
fn status_of(info: &libc::siginfo_t) -> Option<ExitStatus> {
    #[cfg(target_os = "linux")]
    // SAFETY: waitid filled these for a child's state change (CLD_*).
    let (pid, status) = unsafe { (info.si_pid(), info.si_status()) };
    #[cfg(not(target_os = "linux"))]
    let (pid, status) = (info.si_pid, info.si_status);
    if pid == 0 {
        return None;
    }
    Some(match info.si_code {
        libc::CLD_EXITED => ExitStatus::Code(status),
        // Older XNU puts the wait status's exit byte (0) here for a child a
        // signal ended, not the signal: never a `Signal(0)`. The reap at
        // teardown says the true status.
        libc::CLD_KILLED | libc::CLD_DUMPED if status > 0 => ExitStatus::Signal(status),
        _ => ExitStatus::Unknown,
    })
}

/// Whether any process but `leader` is in group `pgid` and not yet ended.
/// Where that cannot be told, `true`: a teardown then waits out its grace
/// rather than kill early.
fn others_in_group(pgid: libc::pid_t, leader: libc::pid_t) -> bool {
    #[cfg(target_os = "linux")]
    {
        let Ok(entries) = std::fs::read_dir("/proc") else { return true };
        for entry in entries.flatten() {
            let Some(pid) = entry.file_name().to_str().and_then(|name| name.parse::<libc::pid_t>().ok()) else { continue };
            if pid == leader {
                continue;
            }
            let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else { continue };
            // `pid (comm) state ppid pgrp …`: the name may hold anything, so
            // read after its last `)`.
            let Some((_, rest)) = stat.rsplit_once(')') else { continue };
            let mut fields = rest.split_ascii_whitespace();
            let state = fields.next().unwrap_or("");
            let group = fields.nth(1).and_then(|group| group.parse::<libc::pid_t>().ok());
            if group == Some(pgid) && !state.starts_with(['Z', 'X']) {
                return true;
            }
        }
        false
    }
    #[cfg(target_os = "macos")]
    {
        /// `<sys/proc_info.h>`'s `PROC_PGRP_ONLY` (not in the libc crate).
        const PROC_PGRP_ONLY: u32 = 2;
        // SAFETY: a null buffer asks only how many bytes the list needs.
        let needed = unsafe { libc::proc_listpids(PROC_PGRP_ONLY, pgid as u32, std::ptr::null_mut(), 0) };
        if needed <= 0 {
            return needed < 0;
        }
        // Room for a few more that start meanwhile.
        let mut pids: Vec<libc::pid_t> = vec![0; needed as usize / std::mem::size_of::<libc::pid_t>() + 16];
        let bytes = (pids.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int;
        // SAFETY: the buffer holds `bytes` bytes, which the call fills at most.
        let got = unsafe { libc::proc_listpids(PROC_PGRP_ONLY, pgid as u32, pids.as_mut_ptr().cast(), bytes) };
        if got < 0 {
            return true;
        }
        pids.truncate(got as usize / std::mem::size_of::<libc::pid_t>());
        pids.iter().any(|pid| *pid > 0 && *pid != leader)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = (pgid, leader);
        true
    }
}

/// Reaps `pid` once it ends, on a reaper thread of this process's own (one
/// for every tree dropped before its leader was gone), so a drop never
/// waits on a leader stuck in the kernel.
fn reap_later(pid: libc::pid_t) {
    use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
    use std::sync::{Mutex, OnceLock};
    static REAPER: OnceLock<Mutex<Sender<libc::pid_t>>> = OnceLock::new();
    let sender = REAPER.get_or_init(|| {
        let (send, receive) = channel::<libc::pid_t>();
        let started = std::thread::Builder::new().name("pill-reaper".into()).spawn(move || {
            let mut waiting: Vec<libc::pid_t> = Vec::new();
            loop {
                let next = if waiting.is_empty() { receive.recv().map_err(|_| RecvTimeoutError::Disconnected) } else { receive.recv_timeout(Duration::from_millis(50)) };
                match next {
                    Ok(pid) => waiting.push(pid),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) if waiting.is_empty() => return,
                    Err(RecvTimeoutError::Disconnected) => std::thread::sleep(Duration::from_millis(50)),
                }
                waiting.retain(|pid| {
                    let mut status = 0;
                    // SAFETY: reaps only this pid, our own child, unreaped.
                    let got = unsafe { libc::waitpid(*pid, &mut status, libc::WNOHANG) };
                    got == 0 || (got < 0 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted)
                });
            }
        });
        if started.is_err() {
            warn_on_stderr("the process reaper thread could not start; a dropped tree's leader is reaped by nothing");
        }
        Mutex::new(send)
    });
    let _ = sender.lock().unwrap_or_else(std::sync::PoisonError::into_inner).send(pid);
}

/// This crate has no logger of its own: what must be said goes to stderr.
fn warn_on_stderr(what: &str) {
    eprintln!("pill-platform: {what}");
}

impl Drop for UnixTree {
    fn drop(&mut self) {
        if self.finished.is_some() {
            return;
        }
        let _ = self.signal_group(libc::SIGKILL);
        // Not gone yet (SIGKILL lands soon, or it is stuck): reaped later,
        // by the reaper, never by this thread waiting.
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            reap_later(self.pgid);
        }
    }
}

impl ProcessTree for UnixTree {
    type Stdin = std::process::ChildStdin;
    type Stdout = std::process::ChildStdout;
    type Stderr = std::process::ChildStderr;

    fn id(&self) -> u32 {
        self.child.id()
    }

    fn take_stdin(&mut self) -> Option<Self::Stdin> {
        self.child.stdin.take()
    }

    fn take_stdout(&mut self) -> Option<Self::Stdout> {
        self.child.stdout.take()
    }

    fn take_stderr(&mut self) -> Option<Self::Stderr> {
        self.child.stderr.take()
    }

    fn cancel(&mut self) -> io::Result<()> {
        self.signal_group(libc::SIGTERM)
    }

    fn terminate_after(&mut self, grace: Duration) -> io::Result<ExitStatus> {
        if let Some(status) = self.finished {
            return Ok(status);
        }
        self.cancel()?;
        let until = std::time::Instant::now() + grace;
        while self.peek(false)?.is_none() && std::time::Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        if self.ended.is_some() {
            while std::time::Instant::now() < until && self.others_left() {
                std::thread::sleep(LEFTOVER_POLL);
            }
        }
        self.signal_group(libc::SIGKILL)?;
        self.peek(true)?;
        self.reap()
    }

    fn wait(&mut self) -> io::Result<ExitStatus> {
        if let Some(status) = self.finished {
            return Ok(status);
        }
        self.peek(true)?;
        self.kill_rest_and_reap()
    }

    fn try_exit_status(&mut self) -> io::Result<Option<ExitStatus>> {
        self.peek(false)
    }
}

#[cfg(feature = "async")]
impl AsyncProcessTree for UnixTree {
    type AsyncStdin = tokio::process::ChildStdin;
    type AsyncStdout = tokio::process::ChildStdout;
    type AsyncStderr = tokio::process::ChildStderr;

    fn take_async_stdin(&mut self) -> io::Result<Option<Self::AsyncStdin>> {
        self.child.stdin.take().map(tokio::process::ChildStdin::from_std).transpose()
    }

    fn take_async_stdout(&mut self) -> io::Result<Option<Self::AsyncStdout>> {
        self.child.stdout.take().map(tokio::process::ChildStdout::from_std).transpose()
    }

    fn take_async_stderr(&mut self) -> io::Result<Option<Self::AsyncStderr>> {
        self.child.stderr.take().map(tokio::process::ChildStderr::from_std).transpose()
    }

    async fn exited(&mut self) -> io::Result<ExitStatus> {
        self.exited_async().await
    }

    async fn finish(&mut self, grace: Duration) -> io::Result<ExitStatus> {
        if let Some(status) = self.finished {
            return Ok(status);
        }
        self.exited_async().await?;
        if !grace.is_zero() && self.others_left() {
            self.signal_group(libc::SIGTERM)?;
            self.leftovers_go_by(tokio::time::Instant::now() + grace).await;
        }
        self.kill_rest_and_reap()
    }

    async fn terminate_within(&mut self, grace: Duration, reap: Duration) -> io::Result<ExitStatus> {
        if let Some(status) = self.finished {
            return Ok(status);
        }
        self.cancel()?;
        let until = tokio::time::Instant::now() + grace;
        if tokio::time::timeout_at(until, self.exited_async()).await.is_ok() {
            self.leftovers_go_by(until).await;
        }
        self.signal_group(libc::SIGKILL)?;
        match tokio::time::timeout(reap, self.exited_async()).await {
            Ok(ended) => {
                ended?;
                self.reap()
            }
            Err(_) => Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("process {} did not end within {} ms of SIGKILL; it is reaped once it does, after this tree is dropped", self.pgid, reap.as_millis()),
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::StdioSpec;

    fn sh(script: &str) -> LaunchSpec {
        LaunchSpec::new("/bin/sh").args(["-c", script])
    }

    /// Whether `pid` is gone: no such process, or ended and unreaped.
    fn gone(pid: u32) -> bool {
        let zombie = std::fs::read_to_string(format!("/proc/{pid}/stat"))
            .is_ok_and(|stat| stat.rsplit_once(')').is_some_and(|(_, rest)| rest.trim_start().starts_with(['Z', 'X'])));
        // SAFETY: signal 0 only asks whether the process is there.
        zombie || unsafe { libc::kill(pid as libc::pid_t, 0) } != 0
    }

    fn eventually(what: &str, mut test: impl FnMut() -> bool) {
        let until = std::time::Instant::now() + Duration::from_secs(10);
        while !test() {
            assert!(std::time::Instant::now() < until, "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// A shell that starts a grandchild in its group and says its pid,
    /// then does `then`.
    fn with_grandchild(then: &str) -> (UnixTree, u32) {
        spawn_with_grandchild(&format!("sleep 60 & echo $!; {then}"))
    }

    /// As [`with_grandchild`], the leader (and so the grandchild) ignoring
    /// SIGTERM from before it says the pid: once said, no SIGTERM can land
    /// before the trap is set.
    fn ignoring_term_with_grandchild() -> (UnixTree, u32) {
        spawn_with_grandchild("trap '' TERM; sleep 60 & echo $!; while :; do sleep 1; done")
    }

    fn spawn_with_grandchild(script: &str) -> (UnixTree, u32) {
        let mut tree = UnixSupervisor.spawn(sh(script).stdout(StdioSpec::Piped)).unwrap();
        let mut out = std::io::BufReader::new(tree.take_stdout().unwrap());
        let mut line = String::new();
        std::io::BufRead::read_line(&mut out, &mut line).unwrap();
        (tree, line.trim().parse().unwrap())
    }

    #[test]
    fn the_leader_leads_its_own_group() {
        let tree = UnixSupervisor.spawn(sh("sleep 60")).unwrap();
        assert_eq!(tree.pgid(), tree.id());
        assert_eq!(crate::process::os::group_of(tree.id()), Some(tree.id()));
    }

    /// Dropping a tree ends what its leader started, the grandchild too.
    #[test]
    fn dropping_a_tree_kills_its_grandchildren() {
        let (tree, grandchild) = with_grandchild("sleep 60");
        assert!(!gone(grandchild));
        let leader = tree.id();
        drop(tree);
        eventually("the grandchild outlived its dropped tree", || gone(grandchild));
        // And the leader is reaped, by the reaper, not left a zombie.
        eventually("the leader was left unreaped", || unsafe { libc::kill(leader as libc::pid_t, 0) } != 0);
    }

    /// A peek never reaps: the ended leader keeps its pid (a zombie) until
    /// teardown, so its group id can be no one else's meanwhile.
    #[test]
    fn a_peek_leaves_the_leader_unreaped() {
        let (mut tree, grandchild) = with_grandchild("exit 7");
        eventually("the leader did not end", || tree.try_exit_status().unwrap().is_some());
        assert_eq!(tree.try_exit_status().unwrap(), Some(ExitStatus::Code(7)));
        // SAFETY: signal 0 only asks whether the pid is still held.
        assert_eq!(unsafe { libc::kill(tree.id() as libc::pid_t, 0) }, 0, "the leader's pid is still held");
        #[cfg(target_os = "linux")]
        {
            let stat = std::fs::read_to_string(format!("/proc/{}/stat", tree.id())).unwrap();
            assert!(stat.rsplit_once(')').unwrap().1.trim_start().starts_with('Z'), "a zombie, unreaped: {stat}");
        }
        // What it left still runs, in the group, until teardown.
        assert!(!gone(grandchild));
        assert!(crate::process::os::group_exists(tree.pgid()));
        assert_eq!(tree.wait().unwrap(), ExitStatus::Code(7));
        eventually("the grandchild outlived the teardown", || gone(grandchild));
        assert!(gone(tree.id()));
    }

    /// After teardown nothing is signalled again, and cancel is an `Ok`
    /// no-op; the status stays.
    #[test]
    fn cancel_after_teardown_is_a_no_op() {
        let mut tree = UnixSupervisor.spawn(sh("exit 3")).unwrap();
        assert_eq!(tree.wait().unwrap(), ExitStatus::Code(3));
        tree.cancel().unwrap();
        assert_eq!(tree.terminate_after(Duration::ZERO).unwrap(), ExitStatus::Code(3));
        assert_eq!(tree.wait().unwrap(), ExitStatus::Code(3));
        assert_eq!(tree.try_exit_status().unwrap(), Some(ExitStatus::Code(3)));
    }

    #[test]
    fn terminate_after_asks_then_kills_the_whole_group() {
        let (mut tree, grandchild) = ignoring_term_with_grandchild();
        let status = tree.terminate_after(Duration::from_millis(200)).unwrap();
        assert_eq!(status, ExitStatus::Signal(libc::SIGKILL), "it ignored SIGTERM, so SIGKILL ended it");
        eventually("the grandchild outlived the teardown", || gone(grandchild));
        let (mut tree, grandchild) = with_grandchild("sleep 60");
        assert_eq!(tree.terminate_after(Duration::from_secs(5)).unwrap(), ExitStatus::Signal(libc::SIGTERM));
        eventually("the grandchild outlived the teardown", || gone(grandchild));
    }

    /// The child setup runs (and a failing one stops the start): the spec's
    /// setup is never left out.
    #[test]
    fn child_setup_is_honoured() {
        let setup: crate::process::ChildSetup = std::sync::Arc::new(|| Err(io::Error::other("refused")));
        // SAFETY: the setup only returns an error.
        let spec = unsafe { sh("exit 0").pre_exec(setup) };
        assert!(UnixSupervisor.spawn(spec).is_err());
    }

    #[cfg(feature = "async")]
    #[tokio::test]
    async fn async_exited_peeks_and_finish_ends_what_is_left() {
        let (mut tree, grandchild) = with_grandchild("exit 5");
        assert_eq!(tree.exited().await.unwrap(), ExitStatus::Code(5));
        assert!(!gone(grandchild), "exited is no teardown");
        assert_eq!(tree.finish(Duration::from_secs(5)).await.unwrap(), ExitStatus::Code(5));
        eventually("the grandchild outlived finish", || gone(grandchild));
        // A second finish only says how it ended.
        assert_eq!(tree.finish(Duration::ZERO).await.unwrap(), ExitStatus::Code(5));
        tree.cancel().unwrap();
    }

    /// `finish` gives what is left its grace on SIGTERM, but no more than
    /// it needs: one that goes at once is not waited out.
    #[cfg(feature = "async")]
    #[tokio::test]
    async fn finish_does_not_wait_out_a_grace_for_nothing() {
        let (mut tree, grandchild) = with_grandchild("exit 0");
        let started = std::time::Instant::now();
        assert!(tree.finish(Duration::from_secs(20)).await.unwrap().success());
        assert!(started.elapsed() < Duration::from_secs(10), "{:?}", started.elapsed());
        eventually("the grandchild outlived finish", || gone(grandchild));
    }

    #[cfg(feature = "async")]
    #[tokio::test]
    async fn terminate_within_cancels_kills_and_reaps() {
        let (mut tree, grandchild) = ignoring_term_with_grandchild();
        let status = tree.terminate_within(Duration::from_millis(200), Duration::from_secs(5)).await.unwrap();
        assert_eq!(status, ExitStatus::Signal(libc::SIGKILL));
        eventually("the grandchild outlived the teardown", || gone(grandchild));
        assert_eq!(tree.terminate_within(Duration::ZERO, Duration::ZERO).await.unwrap(), status);
    }

    /// A dropped wait (a timeout around it) loses nothing: the tree is torn
    /// down after all.
    #[cfg(feature = "async")]
    #[tokio::test]
    async fn an_async_wait_cut_short_loses_nothing() {
        let (mut tree, grandchild) = with_grandchild("sleep 60");
        assert!(tokio::time::timeout(Duration::from_millis(100), tree.exited()).await.is_err());
        assert!(!gone(grandchild));
        tree.cancel().unwrap();
        assert_eq!(tree.finish(Duration::ZERO).await.unwrap(), ExitStatus::Signal(libc::SIGTERM));
        eventually("the grandchild outlived the teardown", || gone(grandchild));
    }

    #[cfg(feature = "async")]
    #[tokio::test]
    async fn async_pipes_carry_the_childs_streams() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut tree = UnixSupervisor.spawn(sh("cat; echo err >&2").stdin(StdioSpec::Piped).stdout(StdioSpec::Piped).stderr(StdioSpec::Piped)).unwrap();
        let mut stdin = tree.take_async_stdin().unwrap().unwrap();
        let mut stdout = tree.take_async_stdout().unwrap().unwrap();
        let mut stderr = tree.take_async_stderr().unwrap().unwrap();
        assert!(tree.take_async_stdin().unwrap().is_none(), "taken once");
        stdin.write_all(b"hello").await.unwrap();
        drop(stdin);
        let (mut out, mut err) = (String::new(), String::new());
        stdout.read_to_string(&mut out).await.unwrap();
        stderr.read_to_string(&mut err).await.unwrap();
        assert_eq!((out.as_str(), err.as_str()), ("hello", "err\n"));
        assert!(tree.finish(Duration::ZERO).await.unwrap().success());
    }
}
