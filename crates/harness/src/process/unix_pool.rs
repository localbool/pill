//! Unix agent launcher with an optional spawn hook.
//!
//! [`Command`], [`Child`] and [`Stdio`] read like Tokio's (and keep Tokio's
//! pipe types), so drivers are unchanged. With no hook installed, or for a
//! command the hook cannot carry, `spawn` is Tokio's own. With one installed
//! (`pill-node` on macOS installs its coalition pool), the hook starts the
//! child somewhere else (a launchd worker in a coalition of its own) and
//! hands back the child's pid, the parent's ends of its pipes, and a pipe its
//! wait status arrives on. This crate knows nothing of what the hook is.
//!
//! What a hook never carries, so is always spawned directly:
//! - a `pre_exec` closure, or stdio given as a raw descriptor or file;
//! - a process group other than none or its own (`process_group(0)`);
//! - piped stdio outside a Tokio runtime (the pipes need its reactor).

use std::ffi::{OsStr, OsString};
use std::fmt;
use std::io;
use std::os::fd::{AsRawFd, OwnedFd, RawFd};
use std::os::unix::process::ExitStatusExt;
use std::path::Path;
use std::process::{ExitStatus, Output};
use std::sync::{Arc, RwLock};

use tokio::io::AsyncReadExt as _;
use tokio::io::unix::AsyncFd;
pub use tokio::process::{ChildStderr, ChildStdin, ChildStdout};

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

/// The read end of the pipe a hooked child's wait status arrives on: four
/// bytes, native order, a raw `waitpid` status; EOF before them means the
/// status is lost (whoever reaped the child is gone). Dropping it is how its
/// owner learns the parent no longer waits: a pool's slot is released, and
/// an exited child (held unreaped until then, so its pid cannot be another
/// process's) is reaped, freeing its pid.
pub trait ExitWatch: AsRawFd + Send + Sync + 'static {}

impl<T: AsRawFd + Send + Sync + 'static> ExitWatch for T {}

/// One of a hooked child's stdin, stdout or stderr.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookStdio {
    /// This process's own.
    Inherit,
    /// `/dev/null`.
    Null,
    /// A new pipe; the hook returns this process's end.
    Piped,
}

/// What a hook is asked to start, resolved as `std::process::Command`
/// would resolve it here.
#[derive(Clone)]
pub struct SpawnHookRequest<'a> {
    pub program: &'a OsStr,
    pub args: Vec<&'a OsStr>,
    /// `None`: this process's working folder.
    pub cwd: Option<&'a Path>,
    /// The child's whole environment: this process's (unless
    /// [`Self::env_clear`]) with the command's changes applied.
    pub env: Vec<(OsString, OsString)>,
    /// The command started from an empty environment ([`Self::env`] is
    /// complete either way).
    pub env_clear: bool,
    /// `None` or `Some(0)` (the child leads a group of its own).
    pub process_group: Option<i32>,
    pub stdin: HookStdio,
    pub stdout: HookStdio,
    pub stderr: HookStdio,
}

/// Environment values may be secrets: only their keys are shown.
impl fmt::Debug for SpawnHookRequest<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let keys: Vec<_> = self.env.iter().map(|(key, _)| key).collect();
        f.debug_struct("SpawnHookRequest")
            .field("program", &self.program)
            .field("args", &self.args)
            .field("cwd", &self.cwd)
            .field("env_keys", &keys)
            .field("env_clear", &self.env_clear)
            .field("process_group", &self.process_group)
            .field("stdin", &self.stdin)
            .field("stdout", &self.stdout)
            .field("stderr", &self.stderr)
            .finish()
    }
}

/// A child a hook started.
pub struct PooledSpawn {
    pub pid: u32,
    /// This process's end of each [`HookStdio::Piped`] stream.
    pub stdin: Option<OwnedFd>,
    pub stdout: Option<OwnedFd>,
    pub stderr: Option<OwnedFd>,
    pub exit_watch: Box<dyn ExitWatch>,
}

impl fmt::Debug for PooledSpawn {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PooledSpawn")
            .field("pid", &self.pid)
            .field("stdin", &self.stdin)
            .field("stdout", &self.stdout)
            .field("stderr", &self.stderr)
            .field("exit_watch", &self.exit_watch.as_raw_fd())
            .finish()
    }
}

/// What a hook did with a request.
#[derive(Debug)]
pub enum SpawnHookOutcome {
    Spawned(PooledSpawn),
    /// Nothing was started: spawn directly.
    Fallback,
    /// The program failed to start (as `Command::spawn` would have said),
    /// or the child may be running already: never spawned again.
    Error(io::Error),
}

/// Starts children for [`Command::spawn`]. Called synchronously, off the
/// async runtime's workers.
pub trait SpawnHook: Send + Sync + 'static {
    fn spawn(&self, request: &SpawnHookRequest<'_>) -> SpawnHookOutcome;

    /// Whether every child it starts runs on this machine as this process
    /// would start it: the same files, programs and users, whatever group,
    /// scope or pool it is put in. Not so unless a hook says it: what is
    /// looked at here would say nothing of a child in a VM or a container.
    fn is_on_this_machine(&self) -> bool {
        false
    }
}

static SPAWN_HOOK: RwLock<Option<Arc<dyn SpawnHook>>> = RwLock::new(None);

/// Route every eligible [`Command::spawn`] in this process through `hook`,
/// in place of any hook before it.
pub fn install_spawn_hook(hook: Arc<dyn SpawnHook>) {
    *SPAWN_HOOK
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(hook);
}

/// Spawn directly again. Children already started keep their watches.
pub fn clear_spawn_hook() {
    *SPAWN_HOOK
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
}

#[cfg(test)]
thread_local! {
    /// A hook for this thread's spawns only, ahead of the global one, so
    /// tests running side by side never see each other's.
    static TEST_HOOK: std::cell::RefCell<Option<Arc<dyn SpawnHook>>> =
        const { std::cell::RefCell::new(None) };
}

fn current_hook() -> Option<Arc<dyn SpawnHook>> {
    #[cfg(test)]
    if let Some(hook) = TEST_HOOK.with(|hook| hook.borrow().clone()) {
        return Some(hook);
    }
    SPAWN_HOOK
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

/// Whether [`Command::spawn`] starts its children on this machine, as they
/// would be with no hook ([`SpawnHook::is_on_this_machine`]).
pub(crate) fn spawns_on_this_machine() -> bool {
    current_hook().is_none_or(|hook| hook.is_on_this_machine())
}

// ---------------------------------------------------------------------------
// Stdio
// ---------------------------------------------------------------------------

/// A child's stdin, stdout or stderr, as `std::process::Stdio`.
pub struct Stdio(Kind);

enum Kind {
    Inherit,
    Null,
    Piped,
    /// A descriptor or file of the caller's: only a direct spawn takes it.
    Raw(std::process::Stdio),
}

impl fmt::Debug for Stdio {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let kind = match self.0 {
            Kind::Inherit => "Inherit",
            Kind::Null => "Null",
            Kind::Piped => "Piped",
            Kind::Raw(_) => "Raw",
        };
        f.debug_tuple("Stdio").field(&kind).finish()
    }
}

impl Stdio {
    pub fn inherit() -> Self {
        Self(Kind::Inherit)
    }

    pub fn null() -> Self {
        Self(Kind::Null)
    }

    pub fn piped() -> Self {
        Self(Kind::Piped)
    }

    fn mode(&self) -> Option<HookStdio> {
        match self.0 {
            Kind::Inherit => Some(HookStdio::Inherit),
            Kind::Null => Some(HookStdio::Null),
            Kind::Piped => Some(HookStdio::Piped),
            Kind::Raw(_) => None,
        }
    }
}

impl From<Stdio> for std::process::Stdio {
    fn from(stdio: Stdio) -> Self {
        match stdio.0 {
            Kind::Inherit => std::process::Stdio::inherit(),
            Kind::Null => std::process::Stdio::null(),
            Kind::Piped => std::process::Stdio::piped(),
            Kind::Raw(raw) => raw,
        }
    }
}

impl From<std::process::Stdio> for Stdio {
    fn from(raw: std::process::Stdio) -> Self {
        Self(Kind::Raw(raw))
    }
}

impl From<std::fs::File> for Stdio {
    fn from(file: std::fs::File) -> Self {
        Self(Kind::Raw(file.into()))
    }
}

impl From<OwnedFd> for Stdio {
    fn from(fd: OwnedFd) -> Self {
        Self(Kind::Raw(fd.into()))
    }
}

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

/// `tokio::process::Command`, spawned through the installed hook when it
/// can carry the command.
pub struct Command {
    inner: tokio::process::Command,
    env_clear: bool,
    stdin: Option<HookStdio>,
    stdout: Option<HookStdio>,
    stderr: Option<HookStdio>,
    process_group: Option<i32>,
    kill_on_drop: bool,
    /// A `pre_exec` closure or a raw stdio: never through the hook.
    force_direct: bool,
    /// A raw descriptor or file was given as stdio (said when a hook is
    /// passed over for it).
    raw_stdio: bool,
}

impl fmt::Debug for Command {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(&self.inner, f)
    }
}

impl From<std::process::Command> for Command {
    /// What the std command was given is kept; a direct spawn honours it
    /// whole, so an `env_clear` (which std does not report) is never lost.
    fn from(command: std::process::Command) -> Self {
        Self {
            inner: command.into(),
            env_clear: false,
            stdin: None,
            stdout: None,
            stderr: None,
            process_group: None,
            kill_on_drop: false,
            force_direct: true,
            raw_stdio: false,
        }
    }
}

/// How unset stdio streams default for each way of running a command.
#[derive(Clone, Copy)]
struct Defaults {
    stdin: HookStdio,
    stdout: HookStdio,
    stderr: HookStdio,
}

const SPAWN_DEFAULTS: Defaults = Defaults {
    stdin: HookStdio::Inherit,
    stdout: HookStdio::Inherit,
    stderr: HookStdio::Inherit,
};

impl Command {
    pub fn new(program: impl AsRef<OsStr>) -> Self {
        Self {
            inner: tokio::process::Command::new(program),
            env_clear: false,
            stdin: None,
            stdout: None,
            stderr: None,
            process_group: None,
            kill_on_drop: false,
            force_direct: false,
            raw_stdio: false,
        }
    }

    pub fn arg(&mut self, arg: impl AsRef<OsStr>) -> &mut Self {
        self.inner.arg(arg);
        self
    }

    pub fn args<I, S>(&mut self, args: I) -> &mut Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.inner.args(args);
        self
    }

    pub fn env(&mut self, key: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> &mut Self {
        self.inner.env(key, value);
        self
    }

    pub fn envs<I, K, V>(&mut self, vars: I) -> &mut Self
    where
        I: IntoIterator<Item = (K, V)>,
        K: AsRef<OsStr>,
        V: AsRef<OsStr>,
    {
        self.inner.envs(vars);
        self
    }

    pub fn env_remove(&mut self, key: impl AsRef<OsStr>) -> &mut Self {
        self.inner.env_remove(key);
        self
    }

    pub fn env_clear(&mut self) -> &mut Self {
        self.inner.env_clear();
        self.env_clear = true;
        self
    }

    pub fn current_dir(&mut self, dir: impl AsRef<Path>) -> &mut Self {
        self.inner.current_dir(dir);
        self
    }

    pub fn stdin(&mut self, cfg: impl Into<Stdio>) -> &mut Self {
        let cfg = cfg.into();
        self.stdin = self.track(&cfg);
        self.inner.stdin(std::process::Stdio::from(cfg));
        self
    }

    pub fn stdout(&mut self, cfg: impl Into<Stdio>) -> &mut Self {
        let cfg = cfg.into();
        self.stdout = self.track(&cfg);
        self.inner.stdout(std::process::Stdio::from(cfg));
        self
    }

    pub fn stderr(&mut self, cfg: impl Into<Stdio>) -> &mut Self {
        let cfg = cfg.into();
        self.stderr = self.track(&cfg);
        self.inner.stderr(std::process::Stdio::from(cfg));
        self
    }

    fn track(&mut self, cfg: &Stdio) -> Option<HookStdio> {
        let mode = cfg.mode();
        if mode.is_none() {
            self.force_direct = true;
            self.raw_stdio = true;
        }
        mode
    }

    pub fn kill_on_drop(&mut self, kill_on_drop: bool) -> &mut Self {
        self.inner.kill_on_drop(kill_on_drop);
        self.kill_on_drop = kill_on_drop;
        self
    }

    pub fn process_group(&mut self, pgroup: i32) -> &mut Self {
        self.inner.process_group(pgroup);
        self.process_group = Some(pgroup);
        self
    }

    /// # Safety
    ///
    /// As `std::os::unix::process::CommandExt::pre_exec`. A command with one
    /// is always spawned directly.
    pub unsafe fn pre_exec<F>(&mut self, f: F) -> &mut Self
    where
        F: FnMut() -> io::Result<()> + Send + Sync + 'static,
    {
        // SAFETY: the caller's contract, passed on.
        unsafe { self.inner.pre_exec(f) };
        self.force_direct = true;
        self
    }

    /// The command as std sees it: program, arguments, folder and the
    /// environment changes (an `env_clear` must go through [`Self::env_clear`]).
    pub fn as_std(&self) -> &std::process::Command {
        self.inner.as_std()
    }

    /// For environment and path changes; configure stdio, groups and
    /// `pre_exec` through this type, so a hooked spawn sees them.
    pub fn as_std_mut(&mut self) -> &mut std::process::Command {
        self.inner.as_std_mut()
    }

    pub fn spawn(&mut self) -> io::Result<Child> {
        self.spawn_with(SPAWN_DEFAULTS)
    }

    /// Run to completion and collect its output: stdout and stderr piped,
    /// stdin `/dev/null` unless set.
    pub async fn output(&mut self) -> io::Result<Output> {
        self.stdout(Stdio::piped()).stderr(Stdio::piped());
        if self.stdin.is_none() && !self.force_direct {
            self.stdin(Stdio::null());
        }
        self.spawn()?.wait_with_output().await
    }

    pub async fn status(&mut self) -> io::Result<ExitStatus> {
        let mut child = self.spawn()?;
        drop(child.stdin.take());
        drop(child.stdout.take());
        drop(child.stderr.take());
        child.wait().await
    }

    /// Whether [`Self::spawn`] would offer this command to an installed
    /// spawn hook (on this thread) rather than spawn it directly. A caller
    /// that would add a `pre_exec` (which forces a direct spawn) asks first,
    /// so it never takes a command away from the hook (`process::registry`).
    #[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
    pub(crate) fn would_hook(&self) -> bool {
        current_hook().is_some() && self.hookable(SPAWN_DEFAULTS)
    }

    fn hookable(&self, defaults: Defaults) -> bool {
        if self.force_direct || !matches!(self.process_group, None | Some(0)) {
            return false;
        }
        let piped = [
            self.stdin.unwrap_or(defaults.stdin),
            self.stdout.unwrap_or(defaults.stdout),
            self.stderr.unwrap_or(defaults.stderr),
        ]
        .contains(&HookStdio::Piped);
        !piped || tokio::runtime::Handle::try_current().is_ok()
    }

    /// The child's whole environment, resolved as std resolves it.
    fn resolved_env(&self) -> Vec<(OsString, OsString)> {
        let mut env: std::collections::BTreeMap<OsString, OsString> = if self.env_clear {
            Default::default()
        } else {
            std::env::vars_os().collect()
        };
        for (key, value) in self.inner.as_std().get_envs() {
            match value {
                Some(value) => {
                    env.insert(key.to_owned(), value.to_owned());
                }
                None => {
                    env.remove(key);
                }
            }
        }
        env.into_iter().collect()
    }

    fn spawn_with(&mut self, defaults: Defaults) -> io::Result<Child> {
        let hook = current_hook();
        if hook.is_some() && self.raw_stdio {
            tracing::debug!(
                program = ?self.inner.as_std().get_program(),
                "stdio given as a raw descriptor or file: spawned directly, not through the spawn hook"
            );
        }
        if let Some(hook) = hook.filter(|_| self.hookable(defaults)) {
            let command = self.inner.as_std();
            let request = SpawnHookRequest {
                program: command.get_program(),
                args: command.get_args().collect(),
                cwd: command.get_current_dir(),
                env: self.resolved_env(),
                env_clear: self.env_clear,
                process_group: self.process_group,
                stdin: self.stdin.unwrap_or(defaults.stdin),
                stdout: self.stdout.unwrap_or(defaults.stdout),
                stderr: self.stderr.unwrap_or(defaults.stderr),
            };
            match off_runtime(|| hook.spawn(&request)) {
                SpawnHookOutcome::Spawned(spawned) => {
                    return Child::pooled(spawned, &request, self.kill_on_drop);
                }
                SpawnHookOutcome::Error(error) => return Err(error),
                SpawnHookOutcome::Fallback => {}
            }
        }
        Ok(Child::direct(self.inner.spawn()?))
    }
}

/// Run a synchronous call without stalling the async runtime it may run
/// on: a multi-thread runtime's worker hands its other tasks off first.
pub(super) fn off_runtime<T>(call: impl FnOnce() -> T) -> T {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(call)
        }
        _ => call(),
    }
}

// ---------------------------------------------------------------------------
// Child
// ---------------------------------------------------------------------------

/// A running child, started directly or through the hook.
pub struct Child {
    pub stdin: Option<ChildStdin>,
    pub stdout: Option<ChildStdout>,
    pub stderr: Option<ChildStderr>,
    inner: Inner,
}

enum Inner {
    Direct(tokio::process::Child),
    Pooled(PooledChild),
}

impl fmt::Debug for Child {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut out = f.debug_struct("Child");
        match &self.inner {
            Inner::Direct(child) => out.field("direct", child),
            Inner::Pooled(child) => out.field("pooled", &child.pid),
        };
        out.field("stdin", &self.stdin)
            .field("stdout", &self.stdout)
            .field("stderr", &self.stderr)
            .finish()
    }
}

impl Child {
    fn direct(mut child: tokio::process::Child) -> Self {
        Self {
            stdin: child.stdin.take(),
            stdout: child.stdout.take(),
            stderr: child.stderr.take(),
            inner: Inner::Direct(child),
        }
    }

    fn pooled(
        spawned: PooledSpawn,
        request: &SpawnHookRequest<'_>,
        kill_on_drop: bool,
    ) -> io::Result<Self> {
        let PooledSpawn {
            pid,
            stdin,
            stdout,
            stderr,
            exit_watch,
        } = spawned;
        let process_group_zero = request.process_group == Some(0);
        // What the hook returned must be a child this process can signal
        // and talk to as asked: never pid 0 (this process's own group), pid
        // 1 (init: as a group, `kill(-1, ..)` reaches every process this
        // user may signal) or one that is no pid at all, and a pipe for each
        // piped stream only.
        let pid_valid = pid > 1 && pid <= i32::MAX as u32;
        let ends_valid = [
            (stdin.is_some(), request.stdin),
            (stdout.is_some(), request.stdout),
            (stderr.is_some(), request.stderr),
        ]
        .iter()
        .all(|&(given, mode)| given == (mode == HookStdio::Piped));
        if !pid_valid || !ends_valid {
            if pid_valid {
                signal(pid, process_group_zero, libc::SIGKILL);
            }
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "the spawn hook returned {}",
                    if pid_valid {
                        "pipes that do not match the stdio asked for".to_owned()
                    } else {
                        format!("pid {pid}, which is no child's")
                    }
                ),
            ));
        }
        let converted = (|| -> io::Result<_> {
            set_nonblocking(exit_watch.as_raw_fd())?;
            let stdin = stdin
                .map(|fd| ChildStdin::from_std(std::process::ChildStdin::from(fd)))
                .transpose()?;
            let stdout = stdout
                .map(|fd| ChildStdout::from_std(std::process::ChildStdout::from(fd)))
                .transpose()?;
            let stderr = stderr
                .map(|fd| ChildStderr::from_std(std::process::ChildStderr::from(fd)))
                .transpose()?;
            Ok((stdin, stdout, stderr))
        })();
        let (stdin, stdout, stderr) = match converted {
            Ok(ends) => ends,
            Err(error) => {
                // A child nobody can talk to or wait for: end it.
                signal(pid, process_group_zero, libc::SIGKILL);
                return Err(error);
            }
        };
        Ok(Self {
            stdin,
            stdout,
            stderr,
            inner: Inner::Pooled(PooledChild {
                pid,
                watch: Watch::Raw(ExitFd(exit_watch)),
                buf: [0; 4],
                filled: 0,
                status: None,
                lost: false,
                kill_on_drop,
                process_group_zero,
            }),
        })
    }

    /// Whether the hook started this child as the leader of its own group
    /// (`process_group(0)`). A direct child's group is the OS's to say.
    pub(crate) fn leads_own_group(&self) -> bool {
        matches!(&self.inner, Inner::Pooled(child) if child.process_group_zero)
    }

    /// The pid until the child is known to have been reaped.
    pub fn id(&self) -> Option<u32> {
        match &self.inner {
            Inner::Direct(child) => child.id(),
            Inner::Pooled(child) => (child.status.is_none() && !child.lost).then_some(child.pid),
        }
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        match &mut self.inner {
            Inner::Direct(child) => child.try_wait(),
            Inner::Pooled(child) => child.try_wait(),
        }
    }

    /// Wait for the child to exit, closing its stdin first.
    pub async fn wait(&mut self) -> io::Result<ExitStatus> {
        drop(self.stdin.take());
        match &mut self.inner {
            Inner::Direct(child) => child.wait().await,
            Inner::Pooled(child) => child.wait().await,
        }
    }

    pub async fn wait_with_output(mut self) -> io::Result<Output> {
        drop(self.stdin.take());
        let (mut stdout, mut stderr) = (self.stdout.take(), self.stderr.take());
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let (status, _, _) = tokio::try_join!(
            self.wait(),
            async {
                if let Some(pipe) = &mut stdout {
                    pipe.read_to_end(&mut out).await?;
                }
                Ok::<_, io::Error>(())
            },
            async {
                if let Some(pipe) = &mut stderr {
                    pipe.read_to_end(&mut err).await?;
                }
                Ok::<_, io::Error>(())
            }
        )?;
        Ok(Output {
            status,
            stdout: out,
            stderr: err,
        })
    }

    /// Send `SIGKILL` without waiting. A hooked child that leads its own
    /// group is killed with its group.
    pub fn start_kill(&mut self) -> io::Result<()> {
        match &mut self.inner {
            Inner::Direct(child) => child.start_kill(),
            Inner::Pooled(child) => child.start_kill(),
        }
    }

    /// [`Self::start_kill`], then [`Self::wait`].
    pub async fn kill(&mut self) -> io::Result<()> {
        self.start_kill()?;
        self.wait().await?;
        Ok(())
    }
}

/// The exit watch of a hooked child, as a descriptor `AsyncFd` can take.
struct ExitFd(Box<dyn ExitWatch>);

impl AsRawFd for ExitFd {
    fn as_raw_fd(&self) -> RawFd {
        self.0.as_raw_fd()
    }
}

enum Watch {
    /// Not yet registered with a runtime: `try_wait` needs none.
    Raw(ExitFd),
    Async(AsyncFd<ExitFd>),
    /// Status read or lost: the watch is dropped, its owner told.
    Done,
}

struct PooledChild {
    pid: u32,
    watch: Watch,
    buf: [u8; 4],
    filled: usize,
    status: Option<ExitStatus>,
    lost: bool,
    kill_on_drop: bool,
    process_group_zero: bool,
}

fn lost() -> io::Error {
    io::Error::new(
        io::ErrorKind::UnexpectedEof,
        "the child's exit status was lost (whatever reaped it is gone)",
    )
}

/// One non-blocking read; `EINTR` retried.
fn read_some(fd: RawFd, buf: &mut [u8]) -> io::Result<usize> {
    loop {
        // SAFETY: `buf` is valid for `buf.len()` bytes of writes.
        let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
        if n >= 0 {
            return Ok(n as usize);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

fn set_nonblocking(fd: RawFd) -> io::Result<()> {
    // SAFETY: flag reads and writes on a descriptor the caller owns.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        if flags < 0 || libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

/// Signal a hooked child: its group when it leads one (its pid alone once
/// the group is gone), else its pid. A process already gone is no error.
fn signal(pid: u32, group: bool, signal: libc::c_int) {
    let pid = pid as i32;
    // SAFETY: plain signals to a child this process started and has not
    // seen exit, so its pid (and group) are still its own.
    unsafe {
        if group && libc::kill(-pid, signal) == 0 {
            return;
        }
        libc::kill(pid, signal);
    }
}

impl PooledChild {
    fn fd(&self) -> Option<RawFd> {
        match &self.watch {
            Watch::Raw(fd) => Some(fd.as_raw_fd()),
            Watch::Async(fd) => Some(fd.get_ref().as_raw_fd()),
            Watch::Done => None,
        }
    }

    /// Take `n` bytes read into the buffer: the status once all four are
    /// in, the watch dropped (and its owner told) as soon as it is done.
    fn take(&mut self, n: usize) -> io::Result<Option<ExitStatus>> {
        if n == 0 {
            self.watch = Watch::Done;
            self.lost = true;
            return Err(lost());
        }
        self.filled += n;
        if self.filled < self.buf.len() {
            return Ok(None);
        }
        let status = ExitStatus::from_raw(i32::from_ne_bytes(self.buf));
        self.watch = Watch::Done;
        self.status = Some(status);
        Ok(Some(status))
    }

    fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        if let Some(status) = self.status {
            return Ok(Some(status));
        }
        if self.lost {
            return Err(lost());
        }
        let Some(fd) = self.fd() else {
            return Err(lost());
        };
        loop {
            match read_some(fd, &mut self.buf[self.filled..]) {
                Ok(n) => {
                    if let Some(status) = self.take(n)? {
                        return Ok(Some(status));
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => return Ok(None),
                Err(error) => return Err(error),
            }
        }
    }

    async fn wait(&mut self) -> io::Result<ExitStatus> {
        loop {
            if let Some(status) = self.try_wait()? {
                return Ok(status);
            }
            if let Watch::Raw(_) = self.watch {
                let Watch::Raw(fd) = std::mem::replace(&mut self.watch, Watch::Done) else {
                    unreachable!("matched just above");
                };
                // (This panics outside a Tokio runtime, as every async wait
                // here would; `Err` is a failed registration only, and the
                // watch stays as it was, for try_wait.)
                match AsyncFd::try_with_interest(fd, tokio::io::Interest::READABLE) {
                    Ok(fd) => self.watch = Watch::Async(fd),
                    Err(error) => {
                        let (fd, error) = error.into_parts();
                        self.watch = Watch::Raw(fd);
                        return Err(error);
                    }
                }
            }
            let Watch::Async(fd) = &self.watch else {
                return Err(lost());
            };
            let read = {
                let mut ready = fd.readable().await?;
                ready.try_io(|fd| read_some(fd.get_ref().as_raw_fd(), &mut self.buf[self.filled..]))
            };
            match read {
                Ok(Ok(n)) => {
                    if let Some(status) = self.take(n)? {
                        return Ok(status);
                    }
                }
                Ok(Err(error)) => return Err(error),
                // Readiness was stale; it is cleared, wait again.
                Err(_would_block) => {}
            }
        }
    }

    /// As Tokio's: once the caller has seen the status the child is reaped
    /// and cannot be killed (`InvalidInput`). A status that came but was not
    /// yet seen is a zombie's, which Tokio kills without error: `Ok`, with
    /// no signal (the status is read now, so the pid may no longer be the
    /// child's). A lost status is its own error (`UnexpectedEof`).
    fn start_kill(&mut self) -> io::Result<()> {
        if self.status.is_some() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid argument: can't kill an exited process",
            ));
        }
        if self.try_wait()?.is_some() {
            return Ok(());
        }
        signal(self.pid, self.process_group_zero, libc::SIGKILL);
        Ok(())
    }
}

impl Drop for PooledChild {
    fn drop(&mut self) {
        if !self.kill_on_drop {
            return;
        }
        match self.try_wait() {
            Ok(None) => signal(self.pid, self.process_group_zero, libc::SIGKILL),
            // The status was lost (whatever reaped the child is gone): the
            // child may still run. Its own group still reaches it and what
            // it started; a bare pid could be anyone's by now.
            _ if self.lost && self.process_group_zero => {
                // SAFETY: a plain signal to the group the child led; a group
                // id stays its own while any member lives.
                unsafe { libc::kill(-(self.pid as i32), libc::SIGKILL) };
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    // The Unix launcher with and without a spawn hook. The hooks here start
    // children with std and report their status on a socket the way a pool's
    // worker does; each is installed for its test's thread only.

    use super::*;
    use std::io::Write as _;
    use std::os::unix::net::UnixStream;
    use std::os::unix::process::CommandExt as _;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::{Duration, Instant};
    use tokio::io::AsyncWriteExt as _;

    /// Takes this thread's hook away again when dropped.
    struct Restore;

    impl Drop for Restore {
        fn drop(&mut self) {
            TEST_HOOK.with(|slot| *slot.borrow_mut() = None);
        }
    }

    /// Install `hook` for this thread's spawns until the guard is dropped.
    fn hooked(hook: Arc<dyn SpawnHook>) -> Restore {
        TEST_HOOK.with(|slot| *slot.borrow_mut() = Some(hook));
        Restore
    }

    /// Install `hook` for this thread's spawns while `run` runs.
    fn with_hook<T>(hook: Arc<dyn SpawnHook>, run: impl FnOnce() -> T) -> T {
        let _restore = hooked(hook);
        run()
    }

    #[derive(Clone, Debug)]
    struct Seen {
        program: OsString,
        args: Vec<OsString>,
        cwd: Option<PathBuf>,
        env: Vec<(OsString, OsString)>,
        env_clear: bool,
        process_group: Option<i32>,
        stdio: [HookStdio; 3],
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Mode {
        Spawn,
        Fallback,
        Fail,
    }

    /// An exit watch that says when it is dropped.
    struct Watched(UnixStream, Arc<AtomicBool>);

    impl AsRawFd for Watched {
        fn as_raw_fd(&self) -> RawFd {
            self.0.as_raw_fd()
        }
    }

    impl Drop for Watched {
        fn drop(&mut self) {
            self.1.store(true, Ordering::SeqCst);
        }
    }

    /// A pool in miniature: spawns with std, reaps on a thread and writes the
    /// raw status to the exit watch.
    struct Fake {
        mode: Mode,
        seen: Mutex<Vec<Seen>>,
        dropped: Arc<AtomicBool>,
        delay: Duration,
    }

    impl Fake {
        fn new(mode: Mode) -> Arc<Self> {
            Arc::new(Self {
                mode,
                seen: Mutex::new(Vec::new()),
                dropped: Arc::new(AtomicBool::new(false)),
                delay: Duration::ZERO,
            })
        }

        fn seen(&self) -> Vec<Seen> {
            self.seen.lock().unwrap().clone()
        }
    }

    fn to_std(mode: HookStdio) -> std::process::Stdio {
        match mode {
            HookStdio::Inherit => std::process::Stdio::inherit(),
            HookStdio::Null => std::process::Stdio::null(),
            HookStdio::Piped => std::process::Stdio::piped(),
        }
    }

    impl SpawnHook for Fake {
        fn spawn(&self, request: &SpawnHookRequest<'_>) -> SpawnHookOutcome {
            self.seen.lock().unwrap().push(Seen {
                program: request.program.to_owned(),
                args: request.args.iter().map(|arg| arg.to_os_string()).collect(),
                cwd: request.cwd.map(Path::to_path_buf),
                env: request.env.clone(),
                env_clear: request.env_clear,
                process_group: request.process_group,
                stdio: [request.stdin, request.stdout, request.stderr],
            });
            std::thread::sleep(self.delay);
            match self.mode {
                Mode::Fallback => return SpawnHookOutcome::Fallback,
                Mode::Fail => {
                    return SpawnHookOutcome::Error(io::Error::from_raw_os_error(libc::ENOENT));
                }
                Mode::Spawn => {}
            }
            let mut command = std::process::Command::new(request.program);
            command
                .args(&request.args)
                .env_clear()
                .envs(request.env.iter().map(|(key, value)| (key, value)))
                .stdin(to_std(request.stdin))
                .stdout(to_std(request.stdout))
                .stderr(to_std(request.stderr));
            if let Some(cwd) = request.cwd {
                command.current_dir(cwd);
            }
            if let Some(group) = request.process_group {
                command.process_group(group);
            }
            let mut child = match command.spawn() {
                Ok(child) => child,
                Err(error) => return SpawnHookOutcome::Error(error),
            };
            let (read, mut write) = UnixStream::pair().unwrap();
            let spawned = PooledSpawn {
                pid: child.id(),
                stdin: child.stdin.take().map(OwnedFd::from),
                stdout: child.stdout.take().map(OwnedFd::from),
                stderr: child.stderr.take().map(OwnedFd::from),
                exit_watch: Box::new(Watched(read, self.dropped.clone())),
            };
            std::thread::spawn(move || {
                let status = child.wait().unwrap();
                let _ = write.write_all(&status.into_raw().to_ne_bytes());
            });
            SpawnHookOutcome::Spawned(spawned)
        }
    }

    fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only checks.
        if unsafe { libc::kill(pid, 0) } != 0 {
            return false;
        }
        // A zombie (an orphan a container's init never reaps) is not running.
        match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
            Ok(stat) => stat
                .rsplit_once(')')
                .is_none_or(|(_, rest)| !rest.trim_start().starts_with('Z')),
            Err(_) => std::process::Command::new("ps")
                .args(["-o", "stat=", "-p", &pid.to_string()])
                .output()
                .map(|out| {
                    let state = String::from_utf8_lossy(&out.stdout);
                    !state.trim().is_empty() && !state.trim().starts_with('Z')
                })
                .unwrap_or(true),
        }
    }

    async fn gone_within(pid: i32, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if !alive(pid) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        !alive(pid)
    }

    /// `process::spawn_agent` never takes a command away from the spawn
    /// hook (`pill-node`'s coalition pool on macOS): it adds no `pre_exec`
    /// (which would force a direct spawn) to a command the hook carries,
    /// and the hooked agent is still recorded in an attached agent ledger.
    #[tokio::test]
    async fn spawn_agent_keeps_the_spawn_hook() {
        let fake = Fake::new(Mode::Spawn);
        let data = tempfile::tempdir().unwrap();
        let ledger = crate::process::registry::attach(data.path());
        let mut command = Command::new("sleep");
        command
            .arg("30")
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        assert!(with_hook(fake.clone(), || command.would_hook()));
        let mut child =
            with_hook(fake.clone(), || crate::process::spawn_agent(&mut command)).unwrap();
        assert_eq!(fake.seen().len(), 1, "the hook started the agent");
        assert!(matches!(child.inner, Inner::Pooled(_)), "spawned directly");
        assert!(!command.force_direct, "a pre_exec was added");
        let pid = child.id().unwrap();
        let folder = data.path().join(crate::process::registry::LEDGER_DIR);
        let recorded = std::fs::read_dir(&folder)
            .unwrap()
            .flatten()
            .filter_map(|entry| std::fs::read_to_string(entry.path()).ok())
            .any(|ledger| ledger.contains(&format!("{{\"pid\":{pid},")));
        assert!(recorded, "the hooked agent is not in the ledger");
        child.start_kill().unwrap();
        child.wait().await.unwrap();
        drop(ledger);
    }

    #[tokio::test]
    async fn without_a_hook_it_is_tokios_spawn() {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .arg("--list")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .kill_on_drop(true);
        let child = command.spawn().unwrap();
        let stdout: &Option<tokio::process::ChildStdout> = &child.stdout;
        assert!(stdout.is_some());
        let result = child.wait_with_output().await.unwrap();
        assert!(result.status.success());
        assert!(String::from_utf8_lossy(&result.stdout).contains("without_a_hook_it_is_tokios_spawn"));
        let result = command.output().await.unwrap();
        assert!(result.status.success());
        assert!(!result.stdout.is_empty());
    }

    #[tokio::test]
    async fn a_hooked_spawn_carries_the_command_and_its_pipes() {
        let fake = Fake::new(Mode::Spawn);
        let dir = tempfile::tempdir().unwrap();
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", r#"read line; echo "out:$line:$KEEP:${GONE-unset}:$(pwd)"; echo err >&2; exit 7"#])
            .current_dir(dir.path())
            .env("KEEP", "kept")
            .env("GONE", "x")
            .env_remove("GONE")
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = with_hook(fake.clone(), || command.spawn()).unwrap();
        let pid = child.id().unwrap();
        // SAFETY: reads a process's group.
        assert_eq!(unsafe { libc::getpgid(pid as i32) }, pid as i32);
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(b"hello\n").await.unwrap();
        drop(stdin);
        let output = child.wait_with_output().await.unwrap();
        assert_eq!(output.status.code(), Some(7));
        let cwd = std::fs::canonicalize(dir.path()).unwrap();
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            format!("out:hello:kept:unset:{}", cwd.display())
        );
        assert_eq!(String::from_utf8_lossy(&output.stderr).trim(), "err");

        let seen = fake.seen();
        assert_eq!(seen.len(), 1);
        let seen = &seen[0];
        assert_eq!(seen.program, "/bin/sh");
        assert_eq!(seen.args.len(), 2);
        assert_eq!(seen.cwd.as_deref(), Some(dir.path()));
        assert_eq!(seen.process_group, Some(0));
        assert!(!seen.env_clear);
        assert_eq!(seen.stdio, [HookStdio::Piped; 3]);
        assert!(seen.env.iter().any(|(k, v)| k == "KEEP" && v == "kept"));
        assert!(!seen.env.iter().any(|(k, _)| k == "GONE"));
        // This process's environment is the base.
        if let Some(path) = std::env::var_os("PATH") {
            assert!(seen.env.iter().any(|(k, v)| k == "PATH" && *v == path));
        }
    }

    #[test]
    fn a_cleared_environment_resolves_to_exactly_what_was_set() {
        let mut command = Command::new("prog");
        command
            .env("BEFORE", "dropped by the clear")
            .env_clear()
            .env("A", "1")
            .env("B", "2")
            .env_remove("A")
            .as_std_mut()
            .env("C", "3");
        assert_eq!(
            command.resolved_env(),
            vec![("B".into(), "2".into()), ("C".into(), "3".into())]
        );
        let mut inherit = Command::new("prog");
        inherit.env("ZERON_UNIX_POOL_TEST", "yes");
        let env = inherit.resolved_env();
        assert!(env.iter().any(|(k, v)| k == "ZERON_UNIX_POOL_TEST" && v == "yes"));
        assert!(env.len() > 1);
    }

    #[tokio::test]
    async fn a_hook_that_declines_falls_back_to_a_direct_spawn() {
        let fake = Fake::new(Mode::Fallback);
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "exit 3"]);
        let mut child = with_hook(fake.clone(), || command.spawn()).unwrap();
        assert_eq!(child.wait().await.unwrap().code(), Some(3));
        assert_eq!(fake.seen().len(), 1);
        assert_eq!(fake.seen()[0].stdio, [HookStdio::Inherit; 3]);
    }

    #[tokio::test]
    async fn a_hook_error_is_final_and_never_falls_back() {
        let fake = Fake::new(Mode::Fail);
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("ran");
        let mut command = Command::new("/bin/sh");
        command.args(["-c", &format!("touch '{}'", marker.display())]);
        let error = with_hook(fake.clone(), || command.spawn()).unwrap_err();
        assert_eq!(error.raw_os_error(), Some(libc::ENOENT));
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!marker.exists(), "the command ran after the hook's error");
        // Output and status take the same road.
        let error = {
            let _hook = hooked(fake.clone());
            command.output().await.unwrap_err()
        };
        assert_eq!(error.raw_os_error(), Some(libc::ENOENT));
        assert_eq!(fake.seen().len(), 2);
        assert_eq!(
            fake.seen()[1].stdio,
            [HookStdio::Null, HookStdio::Piped, HookStdio::Piped]
        );
    }

    #[tokio::test]
    async fn commands_a_hook_cannot_carry_are_spawned_directly() {
        let fake = Fake::new(Mode::Fail);
        // Another process group.
        let mut grouped = Command::new("/bin/sh");
        grouped.args(["-c", "exit 0"]).process_group(1);
        // A pre_exec closure.
        let mut hooked = Command::new("/bin/sh");
        hooked.args(["-c", "exit 0"]);
        // SAFETY: an empty closure.
        unsafe { hooked.pre_exec(|| Ok(())) };
        // A raw descriptor.
        let file = tempfile::tempfile().unwrap();
        let mut raw = Command::new("/bin/sh");
        raw.args(["-c", "echo raw"]).stdout(file);
        for mut command in [hooked, raw] {
            let mut child = with_hook(fake.clone(), || command.spawn()).unwrap();
            assert!(child.wait().await.unwrap().success());
        }
        // Group 1 is init's: a direct spawn tries it (and the OS refuses).
        assert!(with_hook(fake.clone(), || grouped.spawn()).is_err());
        assert!(fake.seen().is_empty(), "{:?}", fake.seen());
    }

    /// A hook whose children's exit watches the test writes by hand.
    struct Manual {
        write: Mutex<Option<UnixStream>>,
        sleeper: Mutex<Option<std::process::Child>>,
    }

    impl SpawnHook for Manual {
        fn spawn(&self, _request: &SpawnHookRequest<'_>) -> SpawnHookOutcome {
            let child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
            let (read, write) = UnixStream::pair().unwrap();
            *self.write.lock().unwrap() = Some(write);
            let pid = child.id();
            *self.sleeper.lock().unwrap() = Some(child);
            SpawnHookOutcome::Spawned(PooledSpawn {
                pid,
                stdin: None,
                stdout: None,
                stderr: None,
                exit_watch: Box::new(read),
            })
        }
    }

    impl Drop for Manual {
        fn drop(&mut self) {
            if let Some(mut child) = self.sleeper.lock().unwrap().take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    /// Retry `op` until it fails, for at most 5 s. A closed end is seen
    /// only once every copy of it is closed, and a test forking on another
    /// thread at that moment holds one until its child execs.
    fn first_error<T: std::fmt::Debug>(mut op: impl FnMut() -> io::Result<T>) -> io::Error {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match op() {
                Err(error) => return error,
                Ok(_) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                Ok(value) => panic!("still no error after 5 s: {value:?}"),
            }
        }
    }

    fn manual() -> Arc<Manual> {
        Arc::new(Manual {
            write: Mutex::new(None),
            sleeper: Mutex::new(None),
        })
    }

    #[tokio::test]
    async fn a_status_that_arrives_in_pieces_is_put_together() {
        let hook = manual();
        let mut command = Command::new("anything");
        let mut child = with_hook(hook.clone(), || command.spawn()).unwrap();
        let bytes = (5i32 << 8).to_ne_bytes();
        let mut write = hook.write.lock().unwrap().take().unwrap();
        // Outside any wait: try_wait reads what there is.
        write.write_all(&bytes[..1]).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        assert!(child.id().is_some());
        write.write_all(&bytes[1..2]).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        // The rest arrive while wait() waits, one at a time.
        let feeder = std::thread::spawn(move || {
            for byte in &bytes[2..] {
                std::thread::sleep(Duration::from_millis(50));
                write.write_all(std::slice::from_ref(byte)).unwrap();
            }
            write
        });
        let status = tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .expect("the status came")
            .unwrap();
        assert_eq!(status.code(), Some(5));
        assert_eq!(child.try_wait().unwrap(), Some(status));
        assert_eq!(child.id(), None);
        drop(feeder.join().unwrap());
        // Exited: no kill.
        assert_eq!(
            child.start_kill().unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
    }

    /// `start_kill` as Tokio's: a status not yet seen is a zombie's, killed
    /// without error (and without a signal); once seen, an error; a lost
    /// status, an error of its own.
    #[tokio::test]
    async fn start_kill_on_an_ended_child_is_as_tokios() {
        let hook = manual();
        let mut command = Command::new("anything");
        let mut child = with_hook(hook.clone(), || command.spawn()).unwrap();
        let mut write = hook.write.lock().unwrap().take().unwrap();
        write.write_all(&(6i32 << 8).to_ne_bytes()).unwrap();
        child.start_kill().unwrap();
        // The sleeper the pid names was not signalled: the status said it
        // had already ended. Given a moment, so a `SIGKILL` sent in error
        // (delivered asynchronously) would have landed before the look.
        std::thread::sleep(Duration::from_millis(100));
        {
            let mut sleeper = hook.sleeper.lock().unwrap();
            assert_eq!(sleeper.as_mut().unwrap().try_wait().unwrap(), None);
        }
        assert_eq!(child.try_wait().unwrap().and_then(|s| s.code()), Some(6));
        assert_eq!(
            child.start_kill().unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
        drop(write);

        let hook = manual();
        let mut child = with_hook(hook.clone(), || command.spawn()).unwrap();
        drop(hook.write.lock().unwrap().take());
        // Until the close is seen the child is, as far as anyone knows,
        // running: killed without error.
        assert_eq!(
            first_error(|| child.start_kill()).kind(),
            io::ErrorKind::UnexpectedEof
        );
        assert_eq!(
            child.start_kill().unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
    }

    #[tokio::test]
    async fn a_watch_that_closes_early_is_a_lost_status() {
        let hook = manual();
        let mut command = Command::new("anything");
        let mut child = with_hook(hook.clone(), || command.spawn()).unwrap();
        let mut write = hook.write.lock().unwrap().take().unwrap();
        write.write_all(&[1, 2]).unwrap();
        drop(write);
        let error = child.wait().await.unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::UnexpectedEof);
        assert_eq!(child.id(), None);
        assert_eq!(
            child.try_wait().unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
    }

    #[tokio::test]
    async fn the_watch_is_dropped_the_moment_the_status_is_read() {
        let fake = Fake::new(Mode::Spawn);
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "exit 0"]);
        let mut child = with_hook(fake.clone(), || command.spawn()).unwrap();
        assert!(!fake.dropped.load(Ordering::SeqCst));
        assert!(child.wait().await.unwrap().success());
        // Still holding the child: its slot is released all the same.
        assert!(fake.dropped.load(Ordering::SeqCst));
        drop(child);

        // try_wait alone, outside any runtime's reactor, too.
        let fake = Fake::new(Mode::Spawn);
        let mut child = with_hook(fake.clone(), || command.spawn()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(fake.dropped.load(Ordering::SeqCst));
    }

    #[test]
    fn try_wait_needs_no_runtime() {
        let fake = Fake::new(Mode::Spawn);
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "exit 4"]);
        let mut child = with_hook(fake.clone(), || command.spawn()).unwrap();
        assert_eq!(fake.seen().len(), 1);
        let deadline = Instant::now() + Duration::from_secs(5);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        };
        assert_eq!(status.code(), Some(4));
        // Piped stdio needs a runtime: outside one, the hook is passed over
        // (and Tokio's own spawn reports what it reports).
        let mut piped = Command::new("/bin/sh");
        piped.args(["-c", "exit 0"]).stdout(Stdio::piped());
        assert!(!piped.hookable(SPAWN_DEFAULTS));
    }

    #[tokio::test]
    async fn kill_on_drop_ends_a_hooked_child_and_its_group() {
        let fake = Fake::new(Mode::Spawn);
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", "sleep 60 & echo $!; wait"])
            .process_group(0)
            .stdout(Stdio::piped())
            .kill_on_drop(true);
        let mut child = with_hook(fake.clone(), || command.spawn()).unwrap();
        let leader = child.id().unwrap() as i32;
        let mut line = String::new();
        {
            use tokio::io::AsyncBufReadExt as _;
            let mut lines = tokio::io::BufReader::new(child.stdout.take().unwrap());
            lines.read_line(&mut line).await.unwrap();
        }
        let member: i32 = line.trim().parse().unwrap();
        assert!(alive(member));
        drop(child);
        assert!(gone_within(leader, Duration::from_secs(5)).await, "leader lived");
        assert!(gone_within(member, Duration::from_secs(5)).await, "member lived");

        // Without kill_on_drop, a dropped handle leaves the child be.
        let mut command = Command::new("sleep");
        command.arg("30");
        let child = with_hook(fake.clone(), || command.spawn()).unwrap();
        let pid = child.id().unwrap() as i32;
        drop(child);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(alive(pid));
        // SAFETY: a signal to this test's own child.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }

    #[tokio::test]
    async fn start_kill_and_kill_reach_a_hooked_child() {
        let fake = Fake::new(Mode::Spawn);
        let mut command = Command::new("sleep");
        command.arg("30");
        let mut child = with_hook(fake.clone(), || command.spawn()).unwrap();
        child.kill().await.unwrap();
        assert_eq!(
            child.try_wait().unwrap().and_then(|status| status.signal()),
            Some(libc::SIGKILL)
        );
        assert!(child.kill().await.is_err(), "killed twice");
    }

    #[tokio::test]
    async fn owned_shutdown_ends_a_hooked_childs_whole_group() {
        let fake = Fake::new(Mode::Spawn);
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", "trap '' TERM; sleep 60 & echo $!; wait"])
            .stdout(Stdio::piped());
        crate::process::owned::configure(&mut command);
        let spawned = with_hook(fake.clone(), || command.spawn()).unwrap();
        assert_eq!(fake.seen()[0].process_group, Some(0));
        let mut child = crate::process::owned::Child::new(spawned);
        let leader = child.id().unwrap() as i32;
        let mut line = String::new();
        {
            use tokio::io::AsyncBufReadExt as _;
            let mut lines = tokio::io::BufReader::new(child.stdout.take().unwrap());
            lines.read_line(&mut line).await.unwrap();
        }
        let member: i32 = line.trim().parse().unwrap();
        assert_eq!(crate::process::signal_target(&child), Some(-leader));
        child.shutdown(Duration::from_millis(500)).await;
        assert!(gone_within(leader, Duration::from_secs(5)).await, "leader lived");
        assert!(gone_within(member, Duration::from_secs(5)).await, "member lived");
        assert!(child.try_wait().unwrap().is_some());
    }

    /// A hook that takes its time never stalls the runtime's other tasks.
    #[test]
    fn a_slow_hook_does_not_stall_a_multi_thread_runtime() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let ticker = tokio::spawn(async {
                let mut ticks = 0;
                for _ in 0..5 {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    ticks += 1;
                }
                ticks
            });
            let spawner = tokio::spawn(async {
                let fake = Arc::new(Fake {
                    mode: Mode::Spawn,
                    seen: Mutex::new(Vec::new()),
                    dropped: Arc::new(AtomicBool::new(false)),
                    delay: Duration::from_millis(400),
                });
                let mut command = Command::new("/bin/sh");
                command.args(["-c", "exit 0"]).stdout(Stdio::piped());
                let mut child = with_hook(fake.clone(), || command.spawn()).unwrap();
                assert_eq!(fake.seen().len(), 1);
                child.wait().await.unwrap()
            });
            let ticks = tokio::time::timeout(Duration::from_millis(300), ticker).await;
            assert_eq!(ticks.ok().and_then(Result::ok), Some(5));
            assert!(spawner.await.unwrap().success());
        });
    }

    /// The process-wide hook: installed, it carries spawns; cleared, it does
    /// not. It passes on every command but this test's own, so tests running
    /// alongside spawn as before.
    #[tokio::test]
    async fn the_global_hook_is_installed_and_cleared() {
        const MARK: &str = "zeron-global-hook-test-mark";
        struct OnlyMine(Arc<Fake>, AtomicUsize);
        impl SpawnHook for OnlyMine {
            fn spawn(&self, request: &SpawnHookRequest<'_>) -> SpawnHookOutcome {
                if !request.args.iter().any(|arg| *arg == MARK) {
                    return SpawnHookOutcome::Fallback;
                }
                self.1.fetch_add(1, Ordering::SeqCst);
                self.0.spawn(request)
            }
        }
        let mine = Arc::new(OnlyMine(Fake::new(Mode::Spawn), AtomicUsize::new(0)));
        install_spawn_hook(mine.clone());
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "exit 2", MARK]);
        let status = command.status().await;
        clear_spawn_hook();
        assert_eq!(status.unwrap().code(), Some(2));
        assert_eq!(mine.1.load(Ordering::SeqCst), 1);
        assert_eq!(command.status().await.unwrap().code(), Some(2));
        assert_eq!(mine.1.load(Ordering::SeqCst), 1, "cleared, yet still hooked");
    }

    /// A hook whose answer the test writes: a real `sleep` (its pid, unless
    /// the test names another) and whatever ends it hands back.
    struct Scripted {
        pid: Option<u32>,
        stdin: bool,
        stdout: bool,
        sleeper: Mutex<Option<std::process::Child>>,
        write: Mutex<Option<UnixStream>>,
        group: bool,
    }

    impl Scripted {
        fn new(pid: Option<u32>, stdin: bool, stdout: bool) -> Arc<Self> {
            Arc::new(Self {
                pid,
                stdin,
                stdout,
                sleeper: Mutex::new(None),
                write: Mutex::new(None),
                group: false,
            })
        }

        /// The sleeper, reaped: its status once it has ended.
        fn sleeper_status(&self, timeout: Duration) -> Option<ExitStatus> {
            let mut sleeper = self.sleeper.lock().unwrap();
            let child = sleeper.as_mut()?;
            let deadline = Instant::now() + timeout;
            loop {
                if let Some(status) = child.try_wait().unwrap() {
                    return Some(status);
                }
                if Instant::now() >= deadline {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }

    impl SpawnHook for Scripted {
        fn spawn(&self, _request: &SpawnHookRequest<'_>) -> SpawnHookOutcome {
            let mut command = std::process::Command::new("/bin/sh");
            if self.group {
                command.args(["-c", "sleep 60 & wait"]).process_group(0);
            } else {
                command.args(["-c", "exec sleep 60"]);
            }
            let sleeper = command.spawn().unwrap();
            let pid = self.pid.unwrap_or(sleeper.id());
            *self.sleeper.lock().unwrap() = Some(sleeper);
            let (read, write) = UnixStream::pair().unwrap();
            *self.write.lock().unwrap() = Some(write);
            let end = |given: bool| given.then(|| OwnedFd::from(UnixStream::pair().unwrap().0));
            SpawnHookOutcome::Spawned(PooledSpawn {
                pid,
                stdin: end(self.stdin),
                stdout: end(self.stdout),
                stderr: None,
                exit_watch: Box::new(read),
            })
        }
    }

    impl Drop for Scripted {
        fn drop(&mut self) {
            if let Some(mut child) = self.sleeper.lock().unwrap().take() {
                if self.group && matches!(child.try_wait(), Ok(None)) {
                    // SAFETY: a signal to the group this test's live child leads.
                    unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) };
                }
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    /// A hook's answer is checked: a pid that is no child's is refused
    /// without a signal; ends that do not match the stdio asked for are
    /// refused and the child ended.
    #[tokio::test]
    async fn a_hooks_answer_that_does_not_fit_is_refused() {
        // Pid 1 too: with `process_group(0)` its group would be -1, every
        // process this user may signal.
        for pid in [0, 1, i32::MAX as u32 + 1, u32::MAX] {
            let hook = Scripted::new(Some(pid), false, false);
            let error = with_hook(hook.clone(), || Command::new("x").spawn()).unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::InvalidData, "pid {pid}");
            assert!(error.to_string().contains(&pid.to_string()), "{error}");
            // Nobody was signalled: the real child still runs.
            assert!(hook.sleeper_status(Duration::from_millis(100)).is_none(), "pid {pid}");
        }
        // A piped stdout with no pipe for it.
        let missing = Scripted::new(None, false, false);
        let error = with_hook(missing.clone(), || {
            Command::new("x").stdout(Stdio::piped()).spawn()
        })
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert_eq!(
            missing
                .sleeper_status(Duration::from_secs(5))
                .and_then(|status| status.signal()),
            Some(libc::SIGKILL),
            "the unusable child was ended"
        );
        // A pipe for a stdin asked to be /dev/null.
        let unexpected = Scripted::new(None, true, false);
        let error = with_hook(unexpected.clone(), || {
            Command::new("x").stdin(Stdio::null()).spawn()
        })
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert_eq!(
            unexpected
                .sleeper_status(Duration::from_secs(5))
                .and_then(|status| status.signal()),
            Some(libc::SIGKILL)
        );
        // Ends that match are taken.
        let fits = Scripted::new(None, true, true);
        let mut child = with_hook(fits.clone(), || {
            Command::new("x")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
        })
        .unwrap();
        assert!(child.stdin.is_some() && child.stdout.is_some() && child.stderr.is_none());
        child.start_kill().unwrap();
    }

    /// A group leader whose status was lost (its worker killed) is still
    /// ended on drop with `kill_on_drop`, through its group.
    #[tokio::test]
    async fn kill_on_drop_reaches_a_group_whose_status_was_lost() {
        let hook = Arc::new(Scripted {
            pid: None,
            stdin: false,
            stdout: false,
            sleeper: Mutex::new(None),
            write: Mutex::new(None),
            group: true,
        });
        let mut command = Command::new("x");
        command.process_group(0).kill_on_drop(true);
        let mut child = with_hook(hook.clone(), || command.spawn()).unwrap();
        // The worker goes before it reports anything.
        drop(hook.write.lock().unwrap().take());
        assert_eq!(
            first_error(|| child.try_wait()).kind(),
            io::ErrorKind::UnexpectedEof
        );
        assert_eq!(child.id(), None);
        assert!(hook.sleeper_status(Duration::from_millis(100)).is_none(), "ended too soon");
        drop(child);
        assert_eq!(
            hook.sleeper_status(Duration::from_secs(5))
                .and_then(|status| status.signal()),
            Some(libc::SIGKILL),
            "the lost child outlived its handle"
        );
    }
}
