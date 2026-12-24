//! Process trees: a program and everything it starts, cancelled and reaped
//! as one, so no grandchild outlives a cancelled job or a closed thread.
//!
//! What to start is a [`LaunchSpec`]: owned and portable (program,
//! arguments, environment, folder, standard streams, and on Unix the setup a
//! child runs before `exec`). A backend builds its own command from it:
//! `zeron_harness::process::Command` (its own type on both OSes), a std or
//! tokio `Command` ([`LaunchSpec::to_std`]), or a wrapper such as
//! `sandbox-exec` ([`LaunchSpec::wrapped`]), with nothing lost on the way.
//!
//! # A tree's life (both OSes)
//!
//! 1. [`ProcessSupervisor::spawn`] starts the leader in a tree of its own:
//!    on Unix its own process group (`process_group(0)`), whose id is the
//!    leader's pid; on Windows a Job Object with kill-on-close, joined at
//!    create (`PROC_THREAD_ATTRIBUTE_JOB_LIST`; the harness's
//!    `windows_process::Job` and `process::windows`, reused, never copied).
//! 2. [`ProcessTree::try_exit_status`] only *peeks*: on Unix
//!    `waitid(P_PID, leader, WEXITED | WNOHANG | WNOWAIT)`, which leaves the
//!    leader unreaped. An unreaped leader keeps its pid, and so the group's
//!    id, out of reuse, so a later `killpg` reaches this tree and nothing
//!    else.
//! 3. **Teardown** ends the tree: [`ProcessTree::terminate_after`],
//!    [`ProcessTree::wait`], or dropping it (and their async forms,
//!    [`AsyncProcessTree`]). Whatever of the tree is still running is
//!    killed (`killpg(SIGKILL)` while the leader is unreaped;
//!    `TerminateJobObject`), and only then is the leader reaped. Children a
//!    leader leaves behind when it exits on its own are killed at teardown,
//!    never left running.
//! 4. After teardown, [`ProcessTree::cancel`] is a no-op that returns `Ok`,
//!    and [`ProcessTree::terminate_after`] / [`ProcessTree::wait`] return the
//!    status the leader ended with; nothing is signalled again.
//!
//! Every implementation tears its tree down when dropped (Unix: `SIGKILL` to
//! the group, then reap, off the caller's thread when the leader is slow to
//! go; Windows: closing the Job kills it).
//!
//! # Backends
//!
//! - Unix: [`UnixSupervisor`] / [`UnixTree`], here.
//! - Windows: the node's `WindowsSupervisor` (`pill-node`'s `process`
//!   module), over `zeron_harness::process::{Command, Child}` and its
//!   `windows_process::Job`. It lives in the node because the harness (and
//!   the engine tree behind it) is the node's own workspace's, never this
//!   one's lockfile's.
//! - Windows, a plain tokio `Command`: [`windows::spawn_in_job`], a child in
//!   a kill-on-close Job (what `pill-vault-sync` runs a manager's CLI by,
//!   on the hub and the node alike).
//!
//! [`os`] holds what is done to a process this node did not start as a tree
//! (one an earlier run left): ask or make it end, whether it is there.

use std::ffi::{OsStr, OsString};
use std::fmt;
#[cfg(feature = "async")]
use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::sync::Arc;
use std::time::Duration;

use crate::PlatformCapability;

pub mod os;
#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub use unix::{UnixSupervisor, UnixTree};
#[cfg(windows)]
pub mod windows;

/// Where one of a child's standard streams goes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum StdioSpec {
    /// Nowhere (`/dev/null`, `NUL`). The default: a child never gets the
    /// node's own streams by accident.
    #[default]
    Null,
    /// The parent's own stream.
    Inherit,
    /// A pipe the parent holds the other end of.
    Piped,
}

impl StdioSpec {
    /// The std form.
    pub fn to_std(self) -> std::process::Stdio {
        match self {
            StdioSpec::Null => std::process::Stdio::null(),
            StdioSpec::Inherit => std::process::Stdio::inherit(),
            StdioSpec::Piped => std::process::Stdio::piped(),
        }
    }
}

/// Setup a child runs between `fork` and `exec` (Unix): a confinement
/// entered, a signal mask reset. See [`LaunchSpec::pre_exec`].
#[cfg(unix)]
pub type ChildSetup = Arc<dyn Fn() -> io::Result<()> + Send + Sync>;

/// What to start, owned and portable. Built like a std `Command`; read back
/// field by field, so any backend can build its own command from it.
#[derive(Clone)]
pub struct LaunchSpec {
    /// The program: a path, or a name the backend resolves.
    pub program: OsString,
    /// Its arguments, in order.
    pub args: Vec<OsString>,
    /// Start from an empty environment rather than the parent's.
    pub clear_env: bool,
    /// Changes to the environment, in order (the last for a name wins):
    /// `Some` sets it, `None` removes it. Names compare as the OS does
    /// (case-insensitively on Windows).
    pub env: Vec<(OsString, Option<OsString>)>,
    /// The folder it starts in; `None`: the parent's.
    pub cwd: Option<PathBuf>,
    pub stdin: StdioSpec,
    pub stdout: StdioSpec,
    pub stderr: StdioSpec,
    /// Run in the child before `exec`, in order (Unix).
    #[cfg(unix)]
    child_setup: Vec<ChildSetup>,
}

impl LaunchSpec {
    /// `program` with no arguments, the parent's environment, the parent's
    /// folder, and every stream [`StdioSpec::Null`].
    pub fn new(program: impl Into<OsString>) -> Self {
        LaunchSpec {
            program: program.into(),
            args: Vec::new(),
            clear_env: false,
            env: Vec::new(),
            cwd: None,
            stdin: StdioSpec::Null,
            stdout: StdioSpec::Null,
            stderr: StdioSpec::Null,
            #[cfg(unix)]
            child_setup: Vec::new(),
        }
    }

    pub fn arg(mut self, arg: impl Into<OsString>) -> Self {
        self.args.push(arg.into());
        self
    }

    pub fn args<I, S>(mut self, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        self.args.extend(args.into_iter().map(Into::into));
        self
    }

    pub fn env(mut self, name: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.push((name.into(), Some(value.into())));
        self
    }

    /// Sets each of `vars`, in order.
    pub fn envs<I, K, V>(mut self, vars: I) -> Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<OsString>,
        V: Into<OsString>,
    {
        self.env.extend(vars.into_iter().map(|(name, value)| (name.into(), Some(value.into()))));
        self
    }

    pub fn env_remove(mut self, name: impl Into<OsString>) -> Self {
        self.env.push((name.into(), None));
        self
    }

    /// Starts from an empty environment; the changes made before this are
    /// dropped, as std's `env_clear` drops them.
    pub fn env_clear(mut self) -> Self {
        self.clear_env = true;
        self.env.clear();
        self
    }

    pub fn current_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.cwd = Some(dir.into());
        self
    }

    pub fn stdin(mut self, stdio: StdioSpec) -> Self {
        self.stdin = stdio;
        self
    }

    pub fn stdout(mut self, stdio: StdioSpec) -> Self {
        self.stdout = stdio;
        self
    }

    pub fn stderr(mut self, stdio: StdioSpec) -> Self {
        self.stderr = stdio;
        self
    }

    /// Adds setup the child runs between `fork` and `exec`, after any added
    /// before it (Unix).
    ///
    /// # Safety
    ///
    /// As std's `CommandExt::pre_exec`: `setup` runs in a forked child of a
    /// possibly multi-threaded parent, so it may only make async-signal-safe
    /// calls on data made before the fork (no allocation, no lock).
    #[cfg(unix)]
    pub unsafe fn pre_exec(mut self, setup: ChildSetup) -> Self {
        self.child_setup.push(setup);
        self
    }

    /// The setup the child runs before `exec`, in order (Unix).
    #[cfg(unix)]
    pub fn child_setup(&self) -> &[ChildSetup] {
        &self.child_setup
    }

    /// `Ok` when this spec asks for no child setup; else an
    /// [`io::ErrorKind::Unsupported`] error naming `spawner`. What a spawner
    /// that cannot run [`LaunchSpec::child_setup`] (one that starts the
    /// program elsewhere, or by a path with no `fork`) calls before it
    /// starts anything: a confinement or a signal reset the spec asked for
    /// is never silently left out (fail closed). Always `Ok` off Unix,
    /// where a spec holds no child setup.
    pub fn refuse_child_setup(&self, spawner: &str) -> io::Result<()> {
        #[cfg(unix)]
        if !self.child_setup.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                format!("{spawner} cannot run the {} child setup step(s) this launch asks for, so it is not started", self.child_setup.len()),
            ));
        }
        let _ = spawner;
        Ok(())
    }

    /// The same launch run through `wrapper`: `wrapper wrapper_args… program
    /// args…`, with the environment, folder, streams and child setup kept.
    /// What a confinement that wraps (`sandbox-exec -p <profile>`) returns.
    ///
    /// The program must already be resolved to an absolute path
    /// ([`crate::execution::ExecutionEnvironment::launch`]): once wrapped it
    /// is only an argument, which the wrapper would look up through the
    /// child's own (perhaps cleared) `PATH`, and a confinement's allow-list
    /// goes by path. A bare name or a relative path is refused
    /// ([`io::ErrorKind::InvalidInput`]), and so is a wrapper that is not an
    /// absolute path itself.
    pub fn wrapped<I, S>(mut self, wrapper: impl Into<OsString>, wrapper_args: I) -> io::Result<Self>
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        let wrapper = wrapper.into();
        for (what, path) in [("program", &self.program), ("wrapper", &wrapper)] {
            if !Path::new(path).is_absolute() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!("a wrapped launch needs its {what} resolved to an absolute path first, not {}", Path::new(path).display()),
                ));
            }
        }
        let mut args: Vec<OsString> = wrapper_args.into_iter().map(Into::into).collect();
        args.push(std::mem::replace(&mut self.program, wrapper));
        args.append(&mut self.args);
        self.args = args;
        Ok(self)
    }

    /// The value `name` will have in the child, as far as this spec says:
    /// `Some(Some(v))` set, `Some(None)` removed (or cleared), `None` left as
    /// the parent's. Names compare as the OS does ([`env_names_match`]):
    /// exactly on Unix, case aside on Windows (`Path` is `PATH`).
    pub fn env_value(&self, name: &OsStr) -> Option<Option<&OsStr>> {
        match self.env.iter().rev().find(|(n, _)| env_names_match(n, name)) {
            Some((_, value)) => Some(value.as_deref()),
            None if self.clear_env => Some(None),
            None => None,
        }
    }

    /// A std `Command` that launches exactly this: program, arguments,
    /// environment (cleared first when asked), folder, streams, and on Unix
    /// the child setup.
    pub fn to_std(&self) -> std::process::Command {
        let mut command = std::process::Command::new(&self.program);
        command.args(&self.args);
        if self.clear_env {
            command.env_clear();
        }
        for (name, value) in &self.env {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
        if let Some(cwd) = &self.cwd {
            command.current_dir(cwd);
        }
        command.stdin(self.stdin.to_std()).stdout(self.stdout.to_std()).stderr(self.stderr.to_std());
        #[cfg(unix)]
        for setup in &self.child_setup {
            use std::os::unix::process::CommandExt;
            let setup = Arc::clone(setup);
            // SAFETY: whoever added `setup` (`LaunchSpec::pre_exec`, an
            // unsafe fn) promised it is fit to run between fork and exec.
            unsafe {
                command.pre_exec(move || setup());
            }
        }
        command
    }
}

impl fmt::Debug for LaunchSpec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut out = f.debug_struct("LaunchSpec");
        out.field("program", &self.program)
            .field("args", &self.args)
            .field("clear_env", &self.clear_env)
            .field("env", &self.env)
            .field("cwd", &self.cwd)
            .field("stdin", &self.stdin)
            .field("stdout", &self.stdout)
            .field("stderr", &self.stderr);
        #[cfg(unix)]
        out.field("child_setup", &self.child_setup.len());
        out.finish()
    }
}

/// Whether two environment variable names are the same variable, as the OS
/// says: byte for byte on Unix; on Windows case aside, by the system's own
/// ordinal comparison (`CompareStringOrdinal` ignoring case, as the
/// harness's Windows `Command` compares them), so `Path` and `PATH` are one.
pub fn env_names_match(a: &OsStr, b: &OsStr) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Globalization::{CompareStringOrdinal, CSTR_EQUAL};
        let a: Vec<u16> = a.encode_wide().collect();
        let b: Vec<u16> = b.encode_wide().collect();
        let (Ok(a_len), Ok(b_len)) = (i32::try_from(a.len()), i32::try_from(b.len())) else {
            return false;
        };
        // SAFETY: both buffers live through the call, their lengths given.
        unsafe { CompareStringOrdinal(a.as_ptr(), a_len, b.as_ptr(), b_len, 1) == CSTR_EQUAL }
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

// ------------------------------------------------- the Windows spawn lock

/// Held, process-wide, across every Windows spawn that makes a handle
/// inheritable: from the child's first inheritable handle (a stream's pipe
/// end, `NUL`) through `CreateProcessW` to that handle's close. Windows
/// gives a child **every** inheritable handle of its parent unless the
/// spawn lists its own (`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`), so without
/// one lock a spawn on another thread (std's `Command`, the harness's, a
/// terminal's) could hand a confined child's stream to an unrelated child,
/// which would then hold it open (a pipe that never ends) or read it.
///
/// What takes it: `appcontainer::spawn`, the terminal's pipe spawn,
/// `windows::spawn_in_job`, and `pill-node`'s `WindowsSupervisor::spawn` ([`with_spawn_lock`]); a
/// std `Command` goes through [`spawn_std`]. std's own `Command::spawn`
/// takes std's private lock inside this one, never the other way round.
///
/// Not reentrant: never take it while holding it (a [`spawn_std`] inside
/// [`with_spawn_lock`] waits for ever). Lock order: taken after
/// `appcontainer`'s desktop lock (`SWITCH`) has been let go, never before
/// it. A no-op off Windows, where `fork`/`exec` children only inherit what
/// is not close-on-exec, which std and this crate set on every descriptor.
#[must_use = "the lock is held only while the guard lives"]
pub struct SpawnLockGuard {
    #[cfg(windows)]
    _held: std::sync::MutexGuard<'static, ()>,
    #[cfg(not(windows))]
    _held: (),
}

impl fmt::Debug for SpawnLockGuard {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SpawnLockGuard")
    }
}

#[cfg(windows)]
static SPAWN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Takes the process-wide Windows spawn lock (see [`SpawnLockGuard`]) until
/// the guard drops. A panic while it was held never wedges it (the poison
/// is ignored: the lock guards no data). Off Windows: free, holds nothing.
pub fn spawn_lock() -> SpawnLockGuard {
    #[cfg(windows)]
    {
        SpawnLockGuard { _held: SPAWN_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner) }
    }
    #[cfg(not(windows))]
    {
        SpawnLockGuard { _held: () }
    }
}

/// Runs `spawn` under [`spawn_lock`]: for a command type of another crate
/// (the harness's `Command::spawn`).
pub fn with_spawn_lock<T>(spawn: impl FnOnce() -> T) -> T {
    let _held = spawn_lock();
    spawn()
}

/// `command.spawn()` under [`spawn_lock`]: how a std `Command` is started
/// on Windows wherever a confined child may be spawned in the same process.
pub fn spawn_std(command: &mut std::process::Command) -> io::Result<std::process::Child> {
    with_spawn_lock(|| command.spawn())
}

/// How a process ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExitStatus {
    /// It exited with this code (on Windows, the `u32` exit code's bits).
    Code(i32),
    /// A signal ended it (Unix only).
    Signal(i32),
    /// Neither a code nor a signal was reported.
    Unknown,
}

impl ExitStatus {
    /// Exited with code 0.
    pub fn success(self) -> bool {
        self == ExitStatus::Code(0)
    }

    /// The code it exited with, if it exited.
    pub fn code(self) -> Option<i32> {
        match self {
            ExitStatus::Code(code) => Some(code),
            _ => None,
        }
    }

    /// The signal that ended it, if one did (Unix).
    pub fn signal(self) -> Option<i32> {
        match self {
            ExitStatus::Signal(signal) => Some(signal),
            _ => None,
        }
    }
}

impl fmt::Display for ExitStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ExitStatus::Code(code) => write!(f, "exit code {code}"),
            ExitStatus::Signal(signal) => write!(f, "signal {signal}"),
            ExitStatus::Unknown => f.write_str("an unknown status"),
        }
    }
}

impl From<std::process::ExitStatus> for ExitStatus {
    fn from(status: std::process::ExitStatus) -> Self {
        if let Some(code) = status.code() {
            return ExitStatus::Code(code);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            if let Some(signal) = status.signal() {
                return ExitStatus::Signal(signal);
            }
        }
        ExitStatus::Unknown
    }
}

/// A started process and everything it starts. See the [module](self) for
/// the order of peeking, teardown and reaping; dropping one tears it down.
pub trait ProcessTree: Send {
    /// The child's stdin, when [`LaunchSpec::stdin`] was
    /// [`StdioSpec::Piped`] (sync or async, as the backend chooses).
    type Stdin;
    /// The child's stdout, when piped.
    type Stdout;
    /// The child's stderr, when piped.
    type Stderr;

    /// The leader's process id.
    fn id(&self) -> u32;

    /// Takes the child's stdin, once.
    fn take_stdin(&mut self) -> Option<Self::Stdin>;
    /// Takes the child's stdout, once.
    fn take_stdout(&mut self) -> Option<Self::Stdout>;
    /// Takes the child's stderr, once.
    fn take_stderr(&mut self) -> Option<Self::Stderr>;

    /// Asks the whole tree to stop (`SIGTERM` to the group while the leader
    /// is unreaped; on Windows a console's `CTRL_BREAK`, else termination).
    /// A no-op returning `Ok` after teardown.
    fn cancel(&mut self) -> io::Result<()>;

    /// Teardown: cancels, waits up to `grace` for the leader, kills whatever
    /// of the tree is left, then reaps the leader. After teardown, returns
    /// the status it ended with and signals nothing.
    fn terminate_after(&mut self, grace: Duration) -> io::Result<ExitStatus>;

    /// Teardown on the leader's own time: waits for the leader to end, then
    /// kills whatever of the tree it left and reaps it. After teardown,
    /// returns the status it ended with.
    fn wait(&mut self) -> io::Result<ExitStatus>;

    /// How the leader ended, if it has: a peek that never reaps it (Unix
    /// `waitid` with `WNOWAIT`), so its group id stays reserved until
    /// teardown. After teardown, the status it ended with.
    fn try_exit_status(&mut self) -> io::Result<Option<ExitStatus>>;
}

/// The async forms of a [`ProcessTree`]'s waits and teardown, for callers
/// on a tokio runtime (the node), so no runtime thread blocks on a child.
/// The same order as the module says: the waits only peek; teardown kills
/// what is left, then reaps. Every future here may be dropped at any await
/// (a `select!`, a `timeout`) and loses nothing: what it did not get to is
/// done by a later call, or by dropping the tree.
///
/// Built with the `async` feature (on by default); a crate that links this
/// without tokio (`default-features = false`, the shim) has only the
/// blocking [`ProcessTree`].
#[cfg(feature = "async")]
pub trait AsyncProcessTree: ProcessTree {
    /// The child's stdin, written without blocking.
    type AsyncStdin: tokio::io::AsyncWrite + Unpin + Send + 'static;
    /// The child's stdout, read without blocking.
    type AsyncStdout: tokio::io::AsyncRead + Unpin + Send + 'static;
    /// The child's stderr, read without blocking.
    type AsyncStderr: tokio::io::AsyncRead + Unpin + Send + 'static;

    /// Takes the child's stdin, once, in its async form (on a tokio
    /// runtime).
    fn take_async_stdin(&mut self) -> io::Result<Option<Self::AsyncStdin>>;
    /// Takes the child's stdout, once, in its async form.
    fn take_async_stdout(&mut self) -> io::Result<Option<Self::AsyncStdout>>;
    /// Takes the child's stderr, once, in its async form.
    fn take_async_stderr(&mut self) -> io::Result<Option<Self::AsyncStderr>>;

    /// How the leader ended, once it has: waits without reaping it (Unix),
    /// so its group stays reserved for the teardown after. On Unix not a
    /// teardown: what the leader left running still runs.
    ///
    /// On Windows it is one: the harness ends the whole Job the moment its
    /// leader ends, so what the leader left is already gone (no grace is
    /// ever given), and a stdin not yet taken is closed by the wait, as the
    /// harness's `Child::wait` closes it.
    fn exited(&mut self) -> impl Future<Output = io::Result<ExitStatus>> + Send + '_;

    /// Teardown on the leader's own time: [`AsyncProcessTree::exited`], then
    /// what it left running is asked to end (`SIGTERM` to the group), given
    /// up to `grace` to go, and killed; then the leader is reaped. A `grace`
    /// of zero kills what is left at once. After teardown, the status it
    /// ended with.
    fn finish(&mut self, grace: Duration) -> impl Future<Output = io::Result<ExitStatus>> + Send + '_;

    /// Teardown now: [`ProcessTree::cancel`], up to `grace` for the leader
    /// and all it started to end, then whatever is left is killed and the
    /// leader is waited on for up to `reap`. A leader that does not end
    /// even then (stuck in the kernel) is an [`io::ErrorKind::TimedOut`]
    /// error, and dropping the tree lets it go to a reaper; nothing hangs on
    /// it. After teardown, the status it ended with.
    fn terminate_within(&mut self, grace: Duration, reap: Duration) -> impl Future<Output = io::Result<ExitStatus>> + Send + '_;
}

/// Starts process trees.
pub trait ProcessSupervisor {
    type Tree: ProcessTree;

    /// This backend's capability (held under [`capability()`]).
    fn capability(&self) -> PlatformCapability;

    /// Starts `spec` as the leader of a new tree.
    ///
    /// Fail closed: a backend that cannot run the spec's child setup
    /// ([`LaunchSpec::child_setup`], Unix) refuses the spec
    /// ([`LaunchSpec::refuse_child_setup`]), never starts it without the
    /// setup. The program is resolved as the backend's command resolves it
    /// (the parent's `PATH`); a spec that clears or sets `PATH` and names a
    /// bare program should be resolved first
    /// ([`crate::execution::ExecutionEnvironment::launch`]).
    fn spawn(&self, spec: LaunchSpec) -> io::Result<Self::Tree>;
}

/// This build's ceiling for process trees on this OS.
///
/// On Windows, `Available` is the node's to make good: this crate has no
/// Windows supervisor of its own. The backend is `pill-node`'s
/// `process::windows_tree::WindowsSupervisor` (the harness's Job Objects,
/// kill-on-close, joined at creation). A crate that links this alone on
/// Windows (a hub, a shim) must not read this as a supervisor it has.
/// Its proof so far is compile-only (the Windows ratchet); the runtime
/// tests (a grandchild ended on drop and on cancel, the exit code, stdin
/// EOF) run on a Windows machine at Phase 1's exit.
pub fn capability() -> PlatformCapability {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        PlatformCapability::Available
    }
    // Windows: pill-node's WindowsSupervisor over the harness's Job Objects
    // (W1d), not a backend of this crate's.
    #[cfg(windows)]
    {
        PlatformCapability::Available
    }
    #[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
    {
        crate::not_on_this_unix("the process supervisor")
    }
    #[cfg(not(any(unix, windows)))]
    {
        PlatformCapability::unavailable("process trees are built for Unix and Windows only")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_spawn_lock_is_taken_again_once_let_go() {
        drop(spawn_lock());
        assert_eq!(with_spawn_lock(|| 7), 7);
        // Held on one thread, it is taken on another once let go.
        let held = spawn_lock();
        let other = std::thread::spawn(|| with_spawn_lock(|| 1));
        std::thread::sleep(Duration::from_millis(20));
        drop(held);
        assert_eq!(other.join().unwrap(), 1);
        // A panic while it is held never wedges it.
        let _ = std::thread::spawn(|| {
            let _held = spawn_lock();
            panic!("a spawn panicked");
        })
        .join();
        drop(spawn_lock());
        assert_eq!(format!("{:?}", spawn_lock()), "SpawnLockGuard");
    }

    #[cfg(unix)]
    #[test]
    fn spawn_std_starts_a_std_command() {
        let status = spawn_std(std::process::Command::new("true").stdin(std::process::Stdio::null())).unwrap().wait().unwrap();
        assert!(status.success());
    }

    fn spec() -> LaunchSpec {
        LaunchSpec::new("prog")
            .args(["a", "b"])
            .env("KEEP", "1")
            .env_remove("DROP")
            .current_dir("/tmp")
            .stdin(StdioSpec::Piped)
            .stderr(StdioSpec::Inherit)
    }

    #[test]
    fn defaults_send_nothing_of_the_parents() {
        let spec = LaunchSpec::new("x");
        assert_eq!((spec.stdin, spec.stdout, spec.stderr), (StdioSpec::Null, StdioSpec::Null, StdioSpec::Null));
        assert!(!spec.clear_env && spec.env.is_empty() && spec.cwd.is_none());
    }

    /// An absolute path to `name` on this OS.
    fn absolute(name: &str) -> OsString {
        let root = if cfg!(windows) { r"C:\bin\" } else { "/usr/bin/" };
        OsString::from(format!("{root}{name}"))
    }

    #[test]
    fn wrapped_keeps_everything_but_the_program_line() {
        let mut resolved = spec().env_clear().env("ONLY", "this");
        resolved.program = absolute("prog");
        let wrapped = resolved.wrapped(absolute("sandbox-exec"), ["-p", "(version 1)"]).unwrap();
        assert_eq!(wrapped.program, absolute("sandbox-exec"));
        assert_eq!(wrapped.args, [OsString::from("-p"), OsString::from("(version 1)"), absolute("prog"), OsString::from("a"), OsString::from("b")]);
        assert!(wrapped.clear_env);
        assert_eq!(wrapped.env, vec![(OsString::from("ONLY"), Some(OsString::from("this")))]);
        assert_eq!(wrapped.cwd, Some(PathBuf::from("/tmp")));
        assert_eq!((wrapped.stdin, wrapped.stdout, wrapped.stderr), (StdioSpec::Piped, StdioSpec::Null, StdioSpec::Inherit));
    }

    /// R2: a wrapped program is only an argument, looked up through the
    /// child's own `PATH`; so it is resolved first, or refused.
    #[test]
    fn wrapped_refuses_an_unresolved_program_or_wrapper() {
        let err = spec().wrapped(absolute("sandbox-exec"), ["-p", "x"]).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        assert!(err.to_string().contains("program"), "{err}");
        let mut resolved = spec();
        resolved.program = absolute("prog");
        let err = resolved.clone().wrapped("sandbox-exec", ["-p", "x"]).unwrap_err();
        assert!(err.to_string().contains("wrapper"), "{err}");
        let err = LaunchSpec::new("./prog").wrapped(absolute("sandbox-exec"), Vec::<OsString>::new()).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
    }

    /// R1: a spawner that cannot run child setup refuses a spec that has
    /// some, and takes one that has none.
    #[test]
    fn a_spawner_without_child_setup_fails_closed() {
        assert!(spec().refuse_child_setup("a pooled spawner").is_ok());
        #[cfg(unix)]
        {
            let setup: ChildSetup = Arc::new(|| Ok(()));
            // SAFETY: the setup does nothing.
            let with = unsafe { spec().pre_exec(setup) };
            let err = with.refuse_child_setup("a pooled spawner").unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::Unsupported);
            assert!(err.to_string().contains("a pooled spawner"), "{err}");
            // Kept through wrapping and cloning: nothing safe drops it.
            let mut resolved = with.clone();
            resolved.program = absolute("prog");
            assert!(resolved.wrapped(absolute("sandbox-exec"), ["-p", "x"]).unwrap().refuse_child_setup("x").is_err());
        }
    }

    /// R3: names compare as the OS does.
    #[test]
    fn env_names_compare_as_the_os_does() {
        let spec = spec().env("Path", "a");
        assert_eq!(spec.env_value(OsStr::new("Path")), Some(Some(OsStr::new("a"))));
        if cfg!(windows) {
            assert!(env_names_match(OsStr::new("PATH"), OsStr::new("Path")));
            assert_eq!(spec.env_value(OsStr::new("PATH")), Some(Some(OsStr::new("a"))));
            assert_eq!(spec.clone().env_remove("path").env_value(OsStr::new("PATH")), Some(None));
            assert!(!env_names_match(OsStr::new("PATH"), OsStr::new("PATHEXT")));
        } else {
            assert!(!env_names_match(OsStr::new("PATH"), OsStr::new("Path")));
            assert_eq!(spec.env_value(OsStr::new("PATH")), None);
        }
    }

    #[test]
    fn exit_status_reads_back() {
        assert_eq!(ExitStatus::Code(3).code(), Some(3));
        assert_eq!(ExitStatus::Signal(9).signal(), Some(9));
        assert_eq!(ExitStatus::Signal(9).code(), None);
        assert_eq!(ExitStatus::Code(0).to_string(), "exit code 0");
        assert_eq!(ExitStatus::Signal(15).to_string(), "signal 15");
    }

    #[test]
    fn envs_sets_each_in_order() {
        let spec = LaunchSpec::new("x").envs([("A", "1"), ("B", "2"), ("A", "3")]);
        assert_eq!(spec.env_value(OsStr::new("A")), Some(Some(OsStr::new("3"))));
        assert_eq!(spec.env_value(OsStr::new("B")), Some(Some(OsStr::new("2"))));
    }

    #[test]
    fn env_value_reads_the_last_word() {
        let spec = spec().env("KEEP", "2");
        assert_eq!(spec.env_value(OsStr::new("KEEP")), Some(Some(OsStr::new("2"))));
        assert_eq!(spec.env_value(OsStr::new("DROP")), Some(None));
        assert_eq!(spec.env_value(OsStr::new("OTHER")), None);
        let cleared = spec.env_clear();
        assert_eq!(cleared.env_value(OsStr::new("OTHER")), Some(None));
        assert_eq!(cleared.env_value(OsStr::new("KEEP")), Some(None));
    }

    #[test]
    fn to_std_carries_program_args_env_and_folder() {
        let spec = spec();
        let command = spec.to_std();
        assert_eq!(command.get_program(), OsStr::new("prog"));
        assert_eq!(command.get_args().collect::<Vec<_>>(), [OsStr::new("a"), OsStr::new("b")]);
        let envs: Vec<_> = command.get_envs().collect();
        assert!(envs.contains(&(OsStr::new("KEEP"), Some(OsStr::new("1")))));
        assert!(envs.contains(&(OsStr::new("DROP"), None)));
        assert_eq!(command.get_current_dir(), Some(std::path::Path::new("/tmp")));
    }

    #[cfg(unix)]
    fn run(script: &str) -> ExitStatus {
        std::process::Command::new("/bin/sh").arg("-c").arg(script).status().unwrap().into()
    }

    #[cfg(unix)]
    #[test]
    fn exit_status_from_std() {
        assert_eq!(run("exit 0"), ExitStatus::Code(0));
        assert!(run("exit 0").success());
        assert_eq!(run("exit 3"), ExitStatus::Code(3));
        assert!(!run("exit 3").success());
        assert_eq!(run("kill -9 $$"), ExitStatus::Signal(9));
    }

    /// The child sees the cleared environment and the set values only, and
    /// its setup runs before exec.
    #[cfg(unix)]
    #[test]
    fn to_std_launches_exactly_the_spec() {
        let marker = std::env::temp_dir().join(format!("pill-platform-setup-{}", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        let path = std::ffi::CString::new(marker.as_os_str().as_encoded_bytes()).unwrap();
        let setup: ChildSetup = Arc::new(move || {
            // SAFETY: open/close on a path made before the fork.
            let fd = unsafe { libc::open(path.as_ptr(), libc::O_CREAT | libc::O_WRONLY | libc::O_CLOEXEC, 0o600) };
            if fd < 0 {
                return Err(io::Error::last_os_error());
            }
            unsafe { libc::close(fd) };
            Ok(())
        });
        // SAFETY: the setup above makes only async-signal-safe calls.
        let spec = unsafe {
            LaunchSpec::new("/bin/sh")
                .args(["-c", "printf '%s|%s' \"$FOO\" \"${HOME:-unset}\"; pwd"])
                .env_clear()
                .env("FOO", "bar")
                .current_dir("/")
                .stdout(StdioSpec::Piped)
                .pre_exec(setup)
        };
        let out = spec.to_std().output().unwrap();
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout), "bar|unset/\n");
        assert!(marker.exists(), "the child setup ran");
        let _ = std::fs::remove_file(&marker);
    }
}
