//! The coalition pool: on macOS, agent processes start from launchd workers
//! in coalitions of their own, not inside the node's (`pill-coalition`).
//!
//! A LaunchAgent and everything it starts share one launchd coalition, and
//! the scheduler caps a coalition as a whole: a node running many agents at
//! once starves them. So the node starts a small pool of workers, each its
//! own launchd job, and installs a spawn hook in the engine's harnesses
//! (`zeron_harness::process`) that asks a worker to start each agent. The
//! agent's pipes and exit status come back to the node as if it had started
//! the agent itself.
//!
//! The workers run this same signed binary (`pill-node coalition-worker`),
//! so agents keep the node's privacy (TCC) grants. The pool fails open:
//! when it cannot start, or a worker cannot take a spawn before anything
//! started, the agent is spawned directly as before.
//!
//! - [`start`] at node start, after the open-file limit is raised and the
//!   orphans of an earlier run are stopped (so none of the new workers is
//!   taken for one, and each gets the raised limit).
//! - [`PoolHandle::shutdown`] once the engine has stopped, before the node
//!   exits or restarts on a new binary.

use std::path::Path;
#[cfg(unix)]
use std::sync::Arc;

/// The subcommand a worker runs as: `pill-node coalition-worker --socket
/// … --token-file … [--parent-pid …] [--nofile …]`.
pub const WORKER_ARG: &str = "coalition-worker";

/// The pool while the node runs. Shutting it down (or dropping it) stops
/// spawning through it first, then ends every worker (each ends the
/// children it still has).
#[derive(Debug, Default)]
pub struct PoolHandle {
    #[cfg(unix)]
    pool: Option<Arc<pill_coalition::CoalitionPool>>,
}

impl PoolHandle {
    /// No pool: every spawn is direct.
    pub fn inert() -> Self {
        Self::default()
    }

    /// Whether spawns go through a pool.
    pub fn is_active(&self) -> bool {
        #[cfg(unix)]
        {
            self.pool.is_some()
        }
        #[cfg(not(unix))]
        {
            false
        }
    }

    /// The pool, for checks and tests.
    #[cfg(unix)]
    pub fn pool(&self) -> Option<&pill_coalition::CoalitionPool> {
        self.pool.as_deref()
    }

    /// Spawn directly again, then end the workers.
    pub fn shutdown(self) {
        drop(self);
    }
}

impl Drop for PoolHandle {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pool) = self.pool.take() {
            zeron_harness::process::clear_spawn_hook();
            pool.shutdown();
            tracing::info!("coalition pool stopped");
        }
    }
}

/// Start the pool for the node whose folder is `data_dir`, its workers at
/// `open_files` open files. Only on macOS, and never in a cloud sandbox
/// (`sandbox`); off with `PILL_MACOS_COALITION_POOL=0`, and where there is
/// no `gui/<uid>` launchd domain (an SSH session without a login). Off too
/// for a throwaway node (its folder or its binary in a temp folder: a test
/// or bench run) unless `PILL_MACOS_COALITION_POOL` names a size
/// ([`skip_for_temp_run`]). Never fails: a pool that does not start leaves
/// every spawn direct.
pub fn start(data_dir: &Path, open_files: u64, sandbox: bool) -> PoolHandle {
    #[cfg(target_os = "macos")]
    {
        use pill_coalition::RealLaunchd;
        if sandbox {
            return PoolHandle::inert();
        }
        let size = pill_coalition::default_pool_size();
        if size == 0 {
            tracing::info!(env = pill_coalition::POOL_SIZE_ENV, "coalition pool turned off: agents start in the node's own coalition");
            return PoolHandle::inert();
        }
        let exe = match std::env::current_exe() {
            Ok(exe) => exe,
            Err(err) => {
                tracing::warn!(error = %err, "coalition pool not started: this binary's path is unknown");
                return PoolHandle::inert();
            }
        };
        let asked = std::env::var(pill_coalition::POOL_SIZE_ENV).ok();
        if skip_for_temp_run(asked.as_deref(), in_temp_dir(data_dir), in_temp_dir(&exe)) {
            tracing::info!(
                data = %data_dir.display(),
                exe = %exe.display(),
                env = pill_coalition::POOL_SIZE_ENV,
                "coalition pool not started for a throwaway node in a temp folder (no launchd jobs in the person's gui domain): agents start in the node's own coalition"
            );
            return PoolHandle::inert();
        }
        // Probed once: the backend's own starts go by the same answer.
        let backend = Arc::new(RealLaunchd::new());
        if !backend.is_available() {
            tracing::info!("no gui launchd domain for this user: agents start in the node's own coalition");
            return PoolHandle::inert();
        }
        start_with_backend(config(data_dir, exe, size, open_files), backend)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (data_dir, open_files, sandbox);
        PoolHandle::inert()
    }
}

/// Whether a node whose folder or binary is in a temp folder
/// (`data_in_temp`, `exe_in_temp`: an E2E, bench or test run, not an
/// installed `PillNode.app` or `Pill.app`) starts no pool: each pool
/// registers launchd jobs in the person's own `gui/<uid>` domain, and many
/// throwaway nodes at once leak them and load `sandboxd`. `asked`: the
/// `PILL_MACOS_COALITION_POOL` value; only a size (a whole number above
/// `0`) asks for a pool anyway. `0` turned it off before this, and any
/// other word (`on`, `-1`) asks for nothing.
pub fn skip_for_temp_run(asked: Option<&str>, data_in_temp: bool, exe_in_temp: bool) -> bool {
    let asked = asked.is_some_and(|value| value.trim().parse::<usize>().is_ok_and(|size| size > 0));
    !asked && (data_in_temp || exe_in_temp)
}

/// Whether `path` is in a temp folder: `/tmp`, `/private/tmp`,
/// `/var/folders`, `/private/var/folders` or this process's temp folder
/// (`TMPDIR`). The path is read with its links resolved when it can be
/// (else with its `..` taken back, never read from the disk), so a link or
/// `..` out of a temp folder is not in one;
/// the roots both as written and resolved (on macOS `/tmp` is
/// `/private/tmp`). An app macOS runs from a translocated copy (a
/// quarantined `Pill.app` under `…/T/AppTranslocation/`) is an installed
/// app, never a throwaway node ([`is_under_any`]).
pub fn in_temp_dir(path: &Path) -> bool {
    let mut roots = vec![std::env::temp_dir()];
    #[cfg(unix)]
    roots.extend(["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"].map(std::path::PathBuf::from));
    let resolved: Vec<_> = roots.iter().filter_map(|root| std::fs::canonicalize(root).ok()).collect();
    roots.extend(resolved);
    let path = std::fs::canonicalize(path).unwrap_or_else(|_| crate::fs_probe::normalize(path));
    is_under_any(&path, &roots)
}

/// The folder macOS runs a quarantined app from (Gatekeeper's App
/// Translocation), under the temp folder.
pub const APP_TRANSLOCATION: &str = "AppTranslocation";

/// Whether `path` is one of `roots` or inside one, whole parts compared
/// (`/tmpfiles` is not in `/tmp`). Relative paths, the filesystem's root
/// and a translocated app ([`APP_TRANSLOCATION`]) count for nothing.
pub fn is_under_any(path: &Path, roots: &[std::path::PathBuf]) -> bool {
    let translocated = path.components().any(|part| matches!(part, std::path::Component::Normal(name) if name == APP_TRANSLOCATION));
    path.is_absolute() && !translocated && roots.iter().any(|root| root.is_absolute() && root.parent().is_some() && path.starts_with(root))
}

/// The pool's settings: `size` workers running `worker_exe
/// coalition-worker`, at `open_files` open files (`0`: this process's
/// limit), carrying the node's run mark so a later start stops workers a
/// crash left.
#[cfg(unix)]
pub fn config(data_dir: &Path, worker_exe: std::path::PathBuf, size: usize, open_files: u64) -> pill_coalition::PoolConfig {
    let mut config = pill_coalition::PoolConfig::new(data_dir, worker_exe);
    config.size = size;
    config.worker_args = vec![WORKER_ARG.to_owned()];
    config.nofile = (open_files > 0).then_some(open_files);
    config.log = Some(data_dir.join("coalition-workers.log"));
    if let Ok(mark) = std::env::var(crate::process::MARK) {
        config.env_passthrough.push((crate::process::MARK.to_owned(), mark));
    }
    config
}

/// [`start`] with any launchd backend (`DirectBackend` where there is no
/// launchd, for tests): the pool, and the spawn hook installed over it.
#[cfg(unix)]
pub fn start_with_backend(config: pill_coalition::PoolConfig, backend: Arc<dyn pill_coalition::LaunchdBackend>) -> PoolHandle {
    let size = config.size;
    match pill_coalition::CoalitionPool::start_with_backend(config, backend) {
        Ok(pool) => {
            let pool = Arc::new(pool);
            tracing::info!(size, healthy = pool.healthy_slots(), nofile = ?pool.nofile(), dir = %pool.socket_dir().display(), "coalition pool started: agents start in coalitions of their own");
            zeron_harness::process::install_spawn_hook(Arc::new(CoalitionSpawnHook { pool: pool.clone() }));
            PoolHandle { pool: Some(pool) }
        }
        Err(err) => {
            tracing::warn!(error = %err, "coalition pool not started: agents start in the node's own coalition");
            PoolHandle::inert()
        }
    }
}

/// The engine's spawn hook over the pool.
#[cfg(unix)]
struct CoalitionSpawnHook {
    pool: Arc<pill_coalition::CoalitionPool>,
}

#[cfg(unix)]
impl zeron_harness::process::SpawnHook for CoalitionSpawnHook {
    fn spawn(&self, request: &zeron_harness::process::SpawnHookRequest<'_>) -> zeron_harness::process::SpawnHookOutcome {
        outcome_of(self.pool.spawn(&spec_for(request)))
    }

    /// A pool's workers are this machine's own processes.
    fn is_on_this_machine(&self) -> bool {
        true
    }
}

#[cfg(unix)]
fn stdio_spec(stdio: zeron_harness::process::HookStdio) -> pill_coalition::StdioSpec {
    use pill_coalition::StdioSpec;
    use zeron_harness::process::HookStdio;
    match stdio {
        HookStdio::Inherit => StdioSpec::Inherit,
        HookStdio::Null => StdioSpec::Null,
        HookStdio::Piped => StdioSpec::Pipe,
    }
}

/// The spec a worker gets: the request's environment is already whole, so
/// it is passed as it is (cleared, then set), never read again here.
#[cfg(unix)]
fn spec_for(request: &zeron_harness::process::SpawnHookRequest<'_>) -> pill_coalition::SpawnSpec {
    let mut spec = pill_coalition::SpawnSpec::new(request.program);
    spec.args(&request.args);
    if let Some(cwd) = request.cwd {
        spec.current_dir(absolute_cwd(cwd, std::env::current_dir().ok().as_deref()));
    }
    spec.env_clear();
    spec.envs(request.env.iter().map(|(key, value)| (key, value)));
    if let Some(group) = request.process_group {
        spec.process_group(group);
    }
    spec.stdin(stdio_spec(request.stdin)).stdout(stdio_spec(request.stdout)).stderr(stdio_spec(request.stderr));
    spec
}

/// A working folder as this process means it: a relative one is resolved
/// against `own` (this process's), since a worker runs in its own (launchd
/// starts it in `/`). Left as it is when `own` is unknown.
#[cfg(unix)]
fn absolute_cwd(cwd: &Path, own: Option<&Path>) -> std::path::PathBuf {
    match own {
        Some(own) if cwd.is_relative() => own.join(cwd),
        _ => cwd.to_path_buf(),
    }
}

/// What a pool's answer means to the spawner: a child; nothing started, so
/// spawn directly; or an error to report as it is, never retried (the
/// program could not start, or the child may be running already).
#[cfg(unix)]
fn outcome_of(result: Result<pill_coalition::SpawnedChild, pill_coalition::PoolError>) -> zeron_harness::process::SpawnHookOutcome {
    use pill_coalition::PoolError;
    use std::os::fd::OwnedFd;
    use zeron_harness::process::{PooledSpawn, SpawnHookOutcome};
    match result {
        Ok(child) => {
            let parts = child.into_parts();
            let Some(exit) = parts.exit else {
                // Never so for a child just spawned; without its exit pipe
                // nobody could wait for it.
                // SAFETY: a signal to the child the pool just started.
                unsafe { libc::kill(parts.pid as i32, libc::SIGKILL) };
                return SpawnHookOutcome::Error(std::io::Error::other("the coalition pool returned a child without its exit pipe"));
            };
            SpawnHookOutcome::Spawned(PooledSpawn {
                pid: parts.pid,
                stdin: parts.stdin.map(OwnedFd::from),
                stdout: parts.stdout.map(OwnedFd::from),
                stderr: parts.stderr.map(OwnedFd::from),
                exit_watch: Box::new(exit),
            })
        }
        Err(err) if err.should_fall_back() => {
            tracing::warn!(error = %err, "coalition pool could not take a spawn: starting it directly");
            SpawnHookOutcome::Fallback
        }
        Err(PoolError::Spawn(err)) => SpawnHookOutcome::Error(err),
        Err(PoolError::Uncertain(err)) => {
            tracing::error!(error = %err, "a coalition worker took a spawn and never answered: the agent may be running, so it is not started again");
            SpawnHookOutcome::Error(err)
        }
        Err(other) => SpawnHookOutcome::Error(std::io::Error::other(other.to_string())),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use pill_coalition::proto::WireOs;
    use pill_coalition::PoolError;
    use std::ffi::{OsStr, OsString};
    use std::path::PathBuf;
    use zeron_harness::process::{HookStdio, SpawnHookOutcome, SpawnHookRequest};

    #[test]
    fn a_request_becomes_a_spec_with_its_whole_environment() {
        let args = [OsStr::new("-c"), OsStr::new("exit 0")];
        let request = SpawnHookRequest {
            program: OsStr::new("/bin/sh"),
            args: args.to_vec(),
            cwd: Some(Path::new("/tmp")),
            env: vec![("A".into(), "1".into()), ("B".into(), "2".into())],
            env_clear: false,
            process_group: Some(0),
            stdin: HookStdio::Null,
            stdout: HookStdio::Piped,
            stderr: HookStdio::Inherit,
        };
        let spec = spec_for(&request);
        let wire = spec.to_request("token");
        assert_eq!(spec.program(), OsStr::new("/bin/sh"));
        assert_eq!(wire.args, vec![WireOs::Text("-c".into()), WireOs::Text("exit 0".into())]);
        assert_eq!(wire.cwd, Some(WireOs::Text("/tmp".into())));
        assert_eq!(wire.process_group, Some(0));
        // Exactly the request's environment: this process's is not read
        // again (it was, once, by the request).
        let env: Vec<(OsString, OsString)> = wire.env.iter().map(|(k, v)| (k.to_os(), v.to_os())).collect();
        assert_eq!(env, vec![("A".into(), "1".into()), ("B".into(), "2".into())]);
        let shown = format!("{spec:?}");
        assert!(shown.contains("stdin: Null") && shown.contains("stdout: Pipe") && shown.contains("stderr: Inherit"), "{shown}");
        assert_eq!(stdio_spec(HookStdio::Piped), pill_coalition::StdioSpec::Pipe);
    }

    #[test]
    fn a_relative_folder_is_the_nodes_not_the_workers() {
        let own = Some(Path::new("/srv/node"));
        assert_eq!(absolute_cwd(Path::new("work/repo"), own), Path::new("/srv/node/work/repo"));
        assert_eq!(absolute_cwd(Path::new("."), own), Path::new("/srv/node/."));
        assert_eq!(absolute_cwd(Path::new("/abs"), own), Path::new("/abs"));
        assert_eq!(absolute_cwd(Path::new("rel"), None), Path::new("rel"));
        // Through a whole request.
        let request = SpawnHookRequest {
            program: OsStr::new("/bin/true"),
            args: Vec::new(),
            cwd: Some(Path::new("sub")),
            env: Vec::new(),
            env_clear: false,
            process_group: None,
            stdin: HookStdio::Null,
            stdout: HookStdio::Null,
            stderr: HookStdio::Null,
        };
        let here = std::env::current_dir().unwrap().join("sub");
        assert_eq!(spec_for(&request).to_request("t").cwd.map(|cwd| cwd.to_os()), Some(here.into_os_string()));
    }

    #[test]
    fn pool_errors_fall_back_only_when_nothing_started() {
        let fallback = |err: PoolError| matches!(outcome_of(Err(err)), SpawnHookOutcome::Fallback);
        assert!(fallback(PoolError::Disabled));
        assert!(fallback(PoolError::Unavailable("down".into())));
        assert!(fallback(PoolError::Io(std::io::Error::other("pipe"))));
        match outcome_of(Err(PoolError::Spawn(std::io::Error::from_raw_os_error(libc::ENOENT)))) {
            SpawnHookOutcome::Error(err) => assert_eq!(err.raw_os_error(), Some(libc::ENOENT)),
            other => panic!("{other:?}"),
        }
        match outcome_of(Err(PoolError::Uncertain(std::io::Error::other("silent")))) {
            SpawnHookOutcome::Error(err) => assert!(err.to_string().contains("silent")),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn an_inert_handle_spawns_directly_and_shuts_down_quietly() {
        let handle = PoolHandle::inert();
        assert!(!handle.is_active());
        assert!(handle.pool().is_none());
        handle.shutdown();
        // Off where there is no launchd (and in a sandbox everywhere).
        let dir = std::env::temp_dir();
        assert!(!start(&dir, 1024, true).is_active());
        #[cfg(not(target_os = "macos"))]
        assert!(!start(&dir, 1024, false).is_active());
    }

    #[test]
    fn a_throwaway_node_starts_no_pool_unless_asked() {
        // A temp folder or a temp binary: no pool, unless the size is named.
        assert!(skip_for_temp_run(None, true, false));
        assert!(skip_for_temp_run(None, false, true));
        assert!(skip_for_temp_run(None, true, true));
        assert!(skip_for_temp_run(Some(""), true, false), "an empty value is no value");
        assert!(skip_for_temp_run(Some("  "), false, true));
        assert!(!skip_for_temp_run(Some("2"), true, true), "a named size overrides");
        assert!(!skip_for_temp_run(Some(" 3 "), true, false));
        for word in ["on", "abc", "-1", "1.5", "0"] {
            assert!(skip_for_temp_run(Some(word), true, false), "{word:?} asks for no size: the temp guard stands");
        }
        // An installed node (PillNode.app, Pill.app under ~/.pill): its pool as before.
        assert!(!skip_for_temp_run(None, false, false));
        assert!(!skip_for_temp_run(Some("4"), false, false));
    }

    #[test]
    fn temp_folders_are_known_by_their_whole_parts() {
        let roots = [PathBuf::from("/tmp"), PathBuf::from("/private/tmp"), PathBuf::from("/private/var/folders/xy/abc/T")];
        assert!(is_under_any(Path::new("/tmp"), &roots));
        assert!(is_under_any(Path::new("/tmp/hivebench-x1/hub"), &roots));
        assert!(is_under_any(Path::new("/private/tmp/hivebench-x1/bin/pill-node"), &roots));
        assert!(is_under_any(Path::new("/private/var/folders/xy/abc/T/pill-e2e/node"), &roots));
        assert!(!is_under_any(Path::new("/tmpfiles/node"), &roots), "not a prefix of a name");
        assert!(!is_under_any(Path::new("/Users/someone/.pill/node"), &roots));
        assert!(!is_under_any(Path::new("/Applications/PillNode.app/Contents/MacOS/pill-node"), &roots));
        assert!(!is_under_any(Path::new("/Applications/Pill.app/Contents/MacOS/pill-node"), &roots));
        assert!(!is_under_any(Path::new("tmp/relative"), &roots), "a relative path is in no temp folder");
        // A quarantined app macOS runs from a translocated copy is installed, not a throwaway node.
        let roots = [PathBuf::from("/private/var/folders"), PathBuf::from("/var/folders"), PathBuf::from("/private/tmp")];
        assert!(!is_under_any(Path::new("/private/var/folders/xy/abc123/T/AppTranslocation/0A1B2C3D-4E5F-6789-ABCD-EF0123456789/d/Pill.app/Contents/MacOS/pill-node"), &roots));
        assert!(!is_under_any(Path::new("/private/var/folders/xy/abc123/T/AppTranslocation/0A1B2C3D/d/PillNode.app/Contents/MacOS/pill-node"), &roots));
        assert!(is_under_any(Path::new("/private/var/folders/xy/abc/T/pill-e2e-123/hub"), &roots));
        assert!(is_under_any(Path::new("/private/var/folders/xy/abc/T/AppTranslocationX/hub"), &roots), "only the whole name");
        // A temp folder at the root (TMPDIR=/) would hold everything: never so.
        assert!(!is_under_any(Path::new("/Users/someone/.pill/node"), &[PathBuf::from("/")]));
        assert!(!is_under_any(Path::new("/x"), &[PathBuf::from("rel")]));
    }

    #[test]
    fn this_machines_temp_folders_are_temp_and_homes_are_not() {
        let tmp = std::env::temp_dir();
        assert!(in_temp_dir(&tmp));
        assert!(in_temp_dir(&tmp.join("pill-coalition-guard-missing/node")), "a folder not made yet");
        assert!(in_temp_dir(Path::new("/tmp/hivebench-abc/node")));
        assert!(in_temp_dir(Path::new("/private/tmp/hivebench-abc/node")));
        // Resolved through a link: a folder whose real place is a temp one.
        let real = tmp.join(format!("pill-coalition-guard-{}", std::process::id()));
        std::fs::create_dir_all(&real).unwrap();
        assert!(in_temp_dir(&std::fs::canonicalize(&real).unwrap()));
        let _ = std::fs::remove_dir_all(&real);
        assert!(!in_temp_dir(Path::new("/Users/someone/.pill/node")));
        assert!(!in_temp_dir(Path::new("/Applications/PillNode.app/Contents/MacOS/pill-node")));
        // macOS's per-user temp folders, written either way.
        assert!(in_temp_dir(Path::new("/private/var/folders/xy/abc/T/pill-e2e-123/hub")));
        assert!(in_temp_dir(Path::new("/var/folders/xy/abc/T/pill-e2e-123/hub")));
        // A translocated Pill.app keeps its pool and its probe.
        assert!(!in_temp_dir(Path::new("/private/var/folders/xy/abc/T/AppTranslocation/0A1B/d/Pill.app/Contents/MacOS/pill-node")));
        assert!(!in_temp_dir(&tmp.join("AppTranslocation/0A1B/d/Pill.app/Contents/MacOS/pill-node")));
    }

    #[test]
    fn a_way_out_of_a_temp_folder_is_not_in_one() {
        // `..` that resolves outside: where it leads, not how it is written.
        assert!(!in_temp_dir(Path::new("/tmp/../usr")));
        assert!(!in_temp_dir(Path::new("/tmp/../etc")), "resolved on the disk");
        assert!(!in_temp_dir(Path::new("/tmp/../nonexistent-outside-temp")), "not there to resolve: its `..` taken back as written");
        // A link in a temp folder to an installed node's folder: the folder it leads to.
        let link = std::env::temp_dir().join(format!("pill-coalition-link-{}", std::process::id()));
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink("/usr", &link).unwrap();
        assert!(!in_temp_dir(&link), "a link out of the temp folder");
        assert!(!in_temp_dir(&link.join("bin")));
        let _ = std::fs::remove_file(&link);
        // Not made yet: as written.
        assert!(in_temp_dir(&std::env::temp_dir().join("pill-not-made-yet/node")));
    }

    #[test]
    fn the_config_runs_this_binary_as_a_worker() {
        let config = config(Path::new("/var/pill"), "/Applications/PillNode.app/Contents/MacOS/pill-node".into(), 6, 10240);
        assert_eq!(config.size, 6);
        assert_eq!(config.worker_args, vec![WORKER_ARG.to_owned()]);
        assert_eq!(config.nofile, Some(10240));
        assert_eq!(config.data_dir, Path::new("/var/pill"));
        assert_eq!(config.worker_exe, Path::new("/Applications/PillNode.app/Contents/MacOS/pill-node"));
        assert_eq!(super::config(Path::new("/x"), "/y".into(), 1, 0).nofile, None, "0: this process's limit");
    }
}
