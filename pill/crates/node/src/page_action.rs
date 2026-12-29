//! A Sidebar Page's action, run on this node ([`HubFrame::PageActionRun`],
//! answered by [`NodeFrame::PageActionResult`]).
//!
//! - **Only what was approved.** Everything the run is sent is hashed here
//!   again ([`pill_proto::SidebarPageClosure`]); unless it is the closure
//!   the hub names, and the run is for this node, nothing starts.
//! - **Held as a routine's script is.** The script is written to a folder
//!   of this node's own (0700, the file 0600), read back and checked by its
//!   hash just before it starts, and run in a process group of its own that
//!   is ended whole at its timeout (1 s to 2 min). Its environment is bare:
//!   `PATH`, `HOME`, `TMPDIR` and the locale, the plain values it declares
//!   and the secrets it names, every name held as a routine's are
//!   ([`pill_proto::ROUTINE_ENV_DENIED`]).
//! - **Arguments on stdin alone.** They come as JSON on stdin; nothing of
//!   them reaches its command line or a shell.
//! - **Bounded output.** stdout is one JSON value of at most 1 MiB (more is
//!   refused); stderr keeps its last 4 KiB. Both are scrubbed of every
//!   secret the run was given before they leave this node.
//! - **A member's sign-ins.** The sign-ins the run names (`auth_refs`, part
//!   of its closure) come with it from the hub, the viewing member's alone
//!   (`auth_inputs`). Each is given under its name: a key or token as it
//!   is, an `oauth` one's parts beside it (`<ENV>_TOKEN_TYPE`,
//!   `<ENV>_REFRESH_TOKEN`, `<ENV>_EXPIRES_AT`), a cookie jar as the path
//!   of a file made 0600 in a 0700 folder of the run's (`<ENV>` and
//!   `<ENV>_COOKIE_JAR`), extra headers in a 0600 JSON file
//!   (`<ENV>_HEADERS_FILE`), and always `<ENV>_WRITEBACK_FILE`. Exited 0, a
//!   sign-in written there (of the same kind, checked), or a cookie jar the
//!   run changed, goes back to the hub as a newer version
//!   ([`PageActionResult::auth_updates`]). What the run prints is scrubbed
//!   of every value it was given and every one it sent back, and the files
//!   are written over with zeros before its folder goes.
//! - **Preflight.** With `preflight`, nothing of the script runs: the node
//!   says whether its interpreter and `uv` are on its own `PATH` (as the
//!   daemon sees it) and resolves a Python script's plain PEP 723
//!   dependencies from wheels alone, in a process group ended whole at its
//!   time. The block is read as TOML ([`unbuildable`]): a URL, git or path
//!   dependency is refused, and of `uv`'s own settings in it only
//!   [`UV_SETTINGS_KEPT`] are let be (no source, index or link of its own).
//!   `uv` is run with `--no-build --no-sources --no-config`: no package's
//!   build runs, and no `uv.toml` or `pyproject.toml` found around the
//!   script is read. It never reads a keychain. The hub sends one only for
//!   a closure the node's owner approved.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pill_proto::wire::{NodeFrame, PageActionAuthInput, PageActionAuthUpdate, PageActionCheck, PageActionResult, PageActionRun};
use pill_proto::{NodeId, PageAuthBundle, PageAuthKind, RoutineScript, SidebarPageAction, SidebarPageClosure, SidebarPageInterpreter, SidebarPageSecretRef};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

use crate::node::Node;
use crate::process::{AsyncProcessTree, LaunchSpec, StdioSpec};
use crate::routines::{entity_dir, materialize_inline, remove_dir, terminate_process_group, verify_on_disk, Redactor};

/// Where pages' actions run, below the node's folder.
pub const PAGE_ACTIONS_DIR: &str = "page_actions";
const RUNS_DIR: &str = "runs";
/// The folder of a run's own (0700) its sign-ins' files are made in.
pub const AUTH_DIR: &str = "auth";
/// Environment names a run keeps of the node's own, beside `PATH` and `HOME`.
const KEPT_ENV: [&str; 4] = ["USER", "LOGNAME", "LANG", "LC_ALL"];
/// The names the node sets for every run.
pub const ENV_PAGE: &str = "PILL_PAGE_ID";
pub const ENV_ACTION: &str = "PILL_PAGE_ACTION";
/// How long a preflight's `uv` may resolve dependencies: within the hub's
/// own wait for the answer.
const PREFLIGHT_DEPS_WAIT: Duration = Duration::from_secs(60);
/// What a preflight's `uv` is told, before the script: wheels alone (no
/// package's build runs), no `tool.uv.sources` (refused ahead by
/// [`unbuildable`] too: the flag is the second wall), and no `uv.toml` or
/// `pyproject.toml` found around it. Settings in the block's own `tool.uv`
/// are not skipped by any flag: [`unbuildable`] lets [`UV_SETTINGS_KEPT`]
/// alone through.
pub const PREFLIGHT_UV_SYNC: [&str; 6] = ["sync", "--quiet", "--no-build", "--no-sources", "--no-config", "--script"];

/// The id an order must name to run here: this node's own. A sandbox
/// server is never told the id its hub reaches it by (its link's, not its
/// own node's): the hub dialled it for its one thread, over a line of its
/// own, so what comes down it is for it, by whatever id. The closure is
/// still hashed whole, that id in it.
fn runs_as(shared: &crate::node::Shared, order: &PageActionRun) -> NodeId {
    if shared.is_sandbox_server() {
        order.target_node.clone()
    } else {
        shared.node.clone()
    }
}

/// Run a page's action off the line of orders, and send how it went.
pub fn take(node: &Arc<Node>, order: PageActionRun) {
    let node = node.clone();
    tokio::spawn(async move {
        let runner = Runner::of(&node);
        let frame = runner.run(&order, &runs_as(&node.shared, &order), &OsKeychain).await;
        tracing::info!(page = %order.page, action = %order.action, ok = frame.ok, preflight = order.preflight, ms = frame.ms, "a page's action ran");
        node.link.send(NodeFrame::PageActionResult(frame));
    });
}

/// A keychain of this machine's, read by exact service name alone: never
/// listed, never searched.
pub trait Keychain: Send + Sync {
    /// The secret kept under `service`; None when none is.
    fn get(&self, service: &str) -> Result<Option<String>, String>;
}

/// The machine's own: macOS's login keychain (`security
/// find-generic-password -s <name> -w`), or the Secret Service on Linux
/// (`secret-tool lookup service <name>`).
pub struct OsKeychain;

impl Keychain for OsKeychain {
    fn get(&self, service: &str) -> Result<Option<String>, String> {
        self.get_by(service, &std::env::var_os("PATH").unwrap_or_default())
    }
}

impl OsKeychain {
    /// [`Keychain::get`], by the `secret-tool` of `search` (a `PATH`) on Linux.
    fn get_by(&self, service: &str, search: &std::ffi::OsStr) -> Result<Option<String>, String> {
        let mut command = if cfg!(target_os = "macos") {
            let mut command = std::process::Command::new("/usr/bin/security");
            command.args(["find-generic-password", "-s", service, "-w"]);
            command
        } else {
            // Never one of that name in the folder the node stands in: what it says is taken for the secret.
            let mut command = pill_git_confine::system_program("secret-tool", search);
            command.args(["lookup", "service", service]);
            command
        };
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // Started under the spawn lock, waited on outside it.
        let out = crate::process::spawn_std(&mut command).and_then(std::process::Child::wait_with_output).map_err(|err| format!("the keychain could not be read: {err}"))?;
        if !out.status.success() {
            return Ok(None);
        }
        let value = String::from_utf8_lossy(&out.stdout).trim_end_matches(['\n', '\r']).to_owned();
        Ok((!value.is_empty()).then_some(value))
    }
}

/// Where actions run and what they are given.
#[derive(Clone, Debug)]
pub struct Runner {
    /// `<data>/page_actions`.
    pub root: PathBuf,
    /// The `PATH` the interpreter and `uv` are found on, and the run is given.
    pub path: OsString,
    pub home: PathBuf,
    /// How long a run's group has after its SIGTERM before its SIGKILL.
    pub grace: Duration,
}

/// Removes a run's folder however the run ends, its sign-ins' files
/// written over with zeros first.
struct Folder<'a> {
    root: &'a Path,
    dir: PathBuf,
}

impl Drop for Folder<'_> {
    fn drop(&mut self) {
        wipe_auth(&self.dir.join(AUTH_DIR));
        remove_dir(self.root, &self.dir);
    }
}

/// Opens a file of a run's never through a link (`O_NOFOLLOW`) and never
/// waiting on a pipe put in its place (`O_NONBLOCK`), with what the open
/// file itself is (`fstat`): what is read or written is the file looked
/// at, whatever is swapped in at its path meanwhile.
///
/// On Windows a link or junction is opened as itself
/// (`FILE_FLAG_OPEN_REPARSE_POINT`), never what it points at, and so is not
/// a plain file; a pipe has no path there to be swapped in.
fn open_own(path: &Path, write: bool) -> Option<(std::fs::File, std::fs::Metadata)> {
    let mut options = std::fs::OpenOptions::new();
    options.read(!write).write(write);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW | libc::O_NONBLOCK);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, FILE_FLAG_OPEN_REPARSE_POINT);
    let file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    meta.is_file().then_some((file, meta))
}

/// Win32's `FILE_FLAG_OPEN_REPARSE_POINT`: a reparse point (a link, a
/// junction) is opened as itself.
#[cfg(windows)]
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

/// Writes every plain file in a run's sign-ins' folder over with zeros,
/// best effort: what a cookie jar or a token held is not left in the
/// file system's free blocks as it was. A link is never followed.
fn wipe_auth(dir: &Path) {
    let Ok(meta) = std::fs::symlink_metadata(dir) else { return };
    if !meta.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if let Some((mut file, meta)) = open_own(&path, true) {
            use std::io::Write;
            let zeros = vec![0u8; 64 * 1024];
            let mut left = meta.len();
            while left > 0 {
                let n = left.min(zeros.len() as u64) as usize;
                if file.write_all(&zeros[..n]).is_err() {
                    break;
                }
                left -= n as u64;
            }
            let _ = file.sync_all();
        }
        let _ = std::fs::remove_file(&path);
    }
}

/// A sign-in given to a run, as it was laid out for it: what it was given
/// and where its cookie jar and its write-back file are.
struct Given {
    input: PageActionAuthInput,
    jar: Option<PathBuf>,
    writeback: PathBuf,
}

fn check(check: &str, ok: bool, detail: impl Into<String>) -> PageActionCheck {
    PageActionCheck { check: check.to_owned(), ok, detail: detail.into() }
}

impl Runner {
    /// The node as it is now.
    pub fn of(node: &Node) -> Runner {
        let home = crate::harness_tools::real_home();
        Runner {
            root: node.shared.config.data.join(PAGE_ACTIONS_DIR),
            path: crate::connections::path_with_more(std::env::var_os("PATH").unwrap_or_default(), &home),
            home,
            grace: Duration::from_secs(2),
        }
    }

    /// Where a program is on `PATH` (folders named absolutely alone).
    pub fn find(&self, program: &str) -> Option<PathBuf> {
        std::env::split_paths(&self.path).filter(|dir| dir.is_absolute()).find_map(|dir| crate::setup::runnable_as(dir.join(program)))
    }

    /// Runs (or preflights) one order on node `me`: how it went.
    pub async fn run(&self, order: &PageActionRun, me: &NodeId, keychain: &dyn Keychain) -> PageActionResult {
        let started = Instant::now();
        let mut result = PageActionResult {
            id: order.id.clone(),
            ok: false,
            exit_code: None,
            timed_out: false,
            stdout: String::new(),
            stdout_over: false,
            stderr_tail: String::new(),
            error: None,
            ms: 0,
            checks: Vec::new(),
            auth_updates: Vec::new(),
        };
        match self.go(order, me, keychain, &mut result).await {
            Ok(()) => {}
            Err(why) => {
                result.ok = false;
                result.error = Some(pill_proto::sidebar_page_cut(&why, pill_proto::SIDEBAR_PAGE_ERROR_MOST));
            }
        }
        result.ms = started.elapsed().as_millis() as u64;
        result
    }

    async fn go(&self, order: &PageActionRun, me: &NodeId, keychain: &dyn Keychain, result: &mut PageActionResult) -> Result<(), String> {
        // What it runs as, checked before anything else.
        if &order.target_node != me {
            return Err(format!("this run is for node {}, not this one ({me}): it is not run", order.target_node));
        }
        if !(pill_proto::SIDEBAR_PAGE_TIMEOUT_LEAST..=pill_proto::SIDEBAR_PAGE_TIMEOUT_MOST).contains(&order.timeout_ms) {
            return Err(format!("a page's action runs 1 s to 2 min, not {} ms", order.timeout_ms));
        }
        let closure = SidebarPageClosure {
            interpreter: order.interpreter,
            script: &order.script,
            args_schema: order.args_schema.as_ref(),
            env: &order.env,
            secret_refs: &order.secret_refs,
            auth_refs: &order.auth_refs,
            timeout_ms: order.timeout_ms,
            target_node: &order.target_node,
        };
        if closure.sha256() != order.closure_sha256 {
            return Err("what this run was sent does not hash to the closure its node's owner approved: it is not run".into());
        }
        let declared = SidebarPageAction { name: order.action.clone(), env: order.env.clone(), secret_refs: order.secret_refs.clone(), auth_refs: order.auth_refs.clone(), ..Default::default() };
        pill_proto::sidebar_page_action_env(&declared)?;
        checked_auth(order)?;
        if order.script.len() > pill_proto::SIDEBAR_PAGE_SCRIPT_MOST || order.script.contains('\0') {
            return Err("the script is too large, or holds a NUL".into());
        }
        if order.preflight {
            return self.preflight(order, result).await;
        }
        // Its arguments: one JSON object, on stdin alone.
        if order.stdin.len() > pill_proto::SIDEBAR_PAGE_ARGS_MOST {
            return Err(format!("its arguments hold at most {} KiB", pill_proto::SIDEBAR_PAGE_ARGS_MOST / 1024));
        }
        let args: serde_json::Value = serde_json::from_str(if order.stdin.trim().is_empty() { "{}" } else { &order.stdin }).map_err(|err| format!("its arguments are not JSON: {err}"))?;
        if let Some(schema) = &order.args_schema {
            pill_proto::sidebar_page_args_fit(schema, &args)?;
        }
        let secrets = self.secrets(order, keychain)?;
        // Every value the run is given, its sign-ins' included, is scrubbed
        // from what it prints.
        let given_values: Vec<String> = secrets.values().cloned().chain(order.auth_inputs.iter().flat_map(|input| input.bundle.secret_values())).collect();
        let redactor = Redactor::new(given_values.iter().map(String::as_str));
        let program = self.program(order.interpreter)?;
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let dir = entity_dir(&self.root, RUNS_DIR, &format!("run_{nonce}")).map_err(|why| format!("the run's folder could not be made: {why}"))?;
        let _folder = Folder { root: &self.root, dir: dir.clone() };
        let (auth_given, auth_env) = lay_out_auth(&dir, &order.auth_inputs)?;
        let interpreter = match order.interpreter {
            SidebarPageInterpreter::Sh => "sh",
            SidebarPageInterpreter::Py => "python3",
        };
        let sha = hex_of(&order.script);
        let script = RoutineScript::Inline { interpreter: interpreter.to_owned(), content: order.script.clone() };
        let (path, _) = materialize_inline(&dir, &script, Some(&sha))?;
        verify_on_disk(&self.root, &path, &sha)?;
        // A tree of its own: whatever way the run ends (or this is dropped),
        // nothing it started is left running.
        let spec = LaunchSpec::new(&program.0)
            .args(&program.1)
            .arg(&path)
            .current_dir(&dir)
            .env_clear()
            .envs(self.env(order, &dir, &secrets))
            .envs(auth_env.iter().map(|(name, value)| (OsString::from(name), OsString::from(value))))
            .stdin(StdioSpec::Piped)
            .stdout(StdioSpec::Piped)
            .stderr(StdioSpec::Piped);
        let mut child = crate::process::spawn_tree(spec).map_err(|err| format!("{} could not start: {err}", program.0.display()))?;
        let (Ok(Some(mut stdin)), Ok(Some(stdout)), Ok(Some(stderr))) = (child.take_async_stdin(), child.take_async_stdout(), child.take_async_stderr()) else {
            terminate_process_group(&mut child, self.grace).await;
            return Err("the run's input and output could not be opened".to_owned());
        };
        // Its arguments written, and its stdin closed: it reads to the end.
        let given = args.to_string();
        let writing = tokio::spawn(async move {
            let _ = stdin.write_all(given.as_bytes()).await;
            let _ = stdin.shutdown().await;
        });
        let out = tokio::spawn(head(stdout, pill_proto::SIDEBAR_PAGE_STDOUT_MOST + 1));
        let err = tokio::spawn(tail(stderr, pill_proto::SIDEBAR_PAGE_STDERR_TAIL + redactor.slack()));
        let wait = Duration::from_millis(u64::from(order.timeout_ms));
        let status = match tokio::time::timeout(wait, child.exited()).await {
            Ok(Ok(status)) => {
                // What it left behind in its group goes too, so its pipes
                // close (its end was seen: this waits on nothing).
                let _ = child.finish(Duration::ZERO).await;
                Some(status)
            }
            Ok(Err(why)) => {
                terminate_process_group(&mut child, self.grace).await;
                return Err(format!("the run could not be waited for: {why}"));
            }
            // Ended within its grace and the reap wait; a leader stuck even
            // then is let go to the reaper as the tree is dropped, never
            // waited on here (the run's result and its folder's wipe go on).
            Err(_) => {
                terminate_process_group(&mut child, self.grace).await;
                result.timed_out = true;
                None
            }
        };
        writing.abort();
        let read = |task: tokio::task::JoinHandle<(Vec<u8>, bool)>| async move {
            let abort = task.abort_handle();
            match tokio::time::timeout(Duration::from_secs(1), task).await {
                Ok(Ok(read)) => read,
                _ => {
                    abort.abort();
                    (Vec::new(), false)
                }
            }
        };
        let ((out, over), (err, cut)) = (read(out).await, read(err).await);
        // What it renewed is scrubbed from what it printed however it
        // ended (a run that renewed a token and then failed never prints
        // it), and goes back only when it exited 0.
        let renewed = written_back(&auth_given);
        let redactor = if renewed.is_empty() {
            redactor
        } else {
            let values: Vec<String> = given_values.iter().cloned().chain(renewed.iter().flat_map(|update| update.bundle.secret_values())).collect();
            Redactor::new(values.iter().map(String::as_str))
        };
        let updates = if status.as_ref().is_some_and(|status| status.success()) { renewed } else { Vec::new() };
        let stderr = redactor.redact_cut(&String::from_utf8_lossy(&err), cut, false);
        result.stderr_tail = last_bytes(&stderr, pill_proto::SIDEBAR_PAGE_STDERR_TAIL).to_owned();
        let Some(status) = status else {
            return Err(format!("it ran past its {} ms", order.timeout_ms));
        };
        result.exit_code = status.code();
        if out.len() > pill_proto::SIDEBAR_PAGE_STDOUT_MOST || over {
            result.stdout_over = true;
            return Err(format!("it printed more than {} MiB on stdout", pill_proto::SIDEBAR_PAGE_STDOUT_MOST / (1024 * 1024)));
        }
        if !status.success() {
            return Err(match status.code() {
                Some(code) => format!("it exited {code}"),
                None => "it was stopped by a signal".into(),
            });
        }
        result.stdout = redactor.redact(&String::from_utf8_lossy(&out));
        result.auth_updates = updates;
        result.ok = true;
        Ok(())
    }

    /// The program an interpreter runs as, and its arguments before the
    /// script: `sh <script>`, or `uv run --script <script>` (its PEP 723
    /// dependencies resolved by `uv`).
    fn program(&self, interpreter: SidebarPageInterpreter) -> Result<(PathBuf, Vec<&'static str>), String> {
        match interpreter {
            SidebarPageInterpreter::Sh => {
                let fixed = PathBuf::from("/bin/sh");
                let sh = if is_runnable(&fixed) { Some(fixed) } else { self.find("sh") }.ok_or("`sh` is not on this machine")?;
                Ok((sh, Vec::new()))
            }
            SidebarPageInterpreter::Py => {
                let uv = self.find("uv").ok_or("`uv` is not on this node's PATH (as its daemon sees it): install it, or put it in a folder on that PATH")?;
                Ok((uv, vec!["run", "--quiet", "--no-project", "--script"]))
            }
        }
    }

    /// The secrets a run is given, by environment name: the hub's as it sent
    /// them, and this node's own from its keychain. A name the run names
    /// that is not given refuses it; one given that it does not name is let
    /// go unused.
    fn secrets(&self, order: &PageActionRun, keychain: &dyn Keychain) -> Result<BTreeMap<String, String>, String> {
        let mut out = BTreeMap::new();
        for (env, named) in &order.secret_refs {
            let value = match pill_proto::sidebar_page_secret_ref(named)? {
                SidebarPageSecretRef::Hub(name) => order.secrets.get(env).cloned().ok_or_else(|| format!("the hub sent no value for the secret `{name}` ({env})"))?,
                SidebarPageSecretRef::Node(name) => keychain.get(name)?.ok_or_else(|| format!("this node's keychain keeps nothing under `{name}` ({env})"))?,
            };
            if value.contains('\0') {
                return Err(format!("the secret for {env} holds a NUL"));
            }
            out.insert(env.clone(), value);
        }
        Ok(out)
    }

    /// The bare environment a run is given.
    fn env(&self, order: &PageActionRun, dir: &Path, secrets: &BTreeMap<String, String>) -> Vec<(OsString, OsString)> {
        let mut env: Vec<(OsString, OsString)> = vec![("PATH".into(), self.path.clone()), ("HOME".into(), self.home.clone().into_os_string()), ("TMPDIR".into(), dir.as_os_str().to_owned())];
        for name in KEPT_ENV {
            if let Some(value) = std::env::var_os(name) {
                env.push((name.into(), value));
            }
        }
        for (name, value) in order.env.iter().chain(secrets) {
            env.push((name.into(), value.into()));
        }
        env.push((ENV_PAGE.into(), order.page.to_string().into()));
        env.push((ENV_ACTION.into(), order.action.clone().into()));
        env
    }

    /// What a preflight finds, nothing of the script run: whether its
    /// interpreter and `uv` are on this node's `PATH`, and a Python script's
    /// declared dependencies resolved from wheels alone. A keychain is never
    /// read: a `node:` secret is checked when the action runs.
    async fn preflight(&self, order: &PageActionRun, result: &mut PageActionResult) -> Result<(), String> {
        let mut checks = Vec::new();
        let what = if order.interpreter == SidebarPageInterpreter::Py { "uv" } else { "interpreter" };
        match self.program(order.interpreter) {
            Ok((program, _)) => checks.push(check(what, true, program.display().to_string())),
            Err(why) => checks.push(check(what, false, why)),
        }
        let block = pill_proto::sidebar_page_pep723(&order.script);
        if order.interpreter == SidebarPageInterpreter::Py && !block.is_empty() {
            match unbuildable(&block) {
                Some(why) => checks.push(check("dependencies", false, why)),
                None => {
                    if let Some(uv) = self.find("uv") {
                        checks.push(self.dependencies(&uv, order).await);
                    }
                }
            }
        }
        for (env, named) in &order.secret_refs {
            match pill_proto::sidebar_page_secret_ref(named) {
                Ok(SidebarPageSecretRef::Node(name)) => checks.push(check(&format!("secret:{env}"), true, format!("names `{name}` in this machine's keychain: read only when the action runs"))),
                Ok(SidebarPageSecretRef::Hub(_)) => {}
                Err(why) => checks.push(check(&format!("secret:{env}"), false, why)),
            }
        }
        result.ok = checks.iter().all(|c| c.ok);
        result.checks = checks;
        Ok(())
    }

    /// `uv sync --script --no-build --no-sources --no-config` on the
    /// script ([`PREFLIGHT_UV_SYNC`]), written as a run's would be, in a
    /// process group of its own ended whole at its time: wheels alone, so no
    /// package's build runs code here.
    async fn dependencies(&self, uv: &Path, order: &PageActionRun) -> PageActionCheck {
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let dir = match entity_dir(&self.root, RUNS_DIR, &format!("pre_{nonce}")) {
            Ok(dir) => dir,
            Err(why) => return check("dependencies", false, why),
        };
        let _folder = Folder { root: &self.root, dir: dir.clone() };
        let script = RoutineScript::Inline { interpreter: "python3".into(), content: order.script.clone() };
        let path = match materialize_inline(&dir, &script, Some(&hex_of(&order.script))) {
            Ok((path, _)) => path,
            Err(why) => return check("dependencies", false, why),
        };
        let spec = LaunchSpec::new(uv)
            .args(PREFLIGHT_UV_SYNC)
            .arg(&path)
            .current_dir(&dir)
            .env_clear()
            .envs(self.env(order, &dir, &BTreeMap::new()))
            .stdin(StdioSpec::Null)
            .stdout(StdioSpec::Null)
            .stderr(StdioSpec::Piped);
        let mut child = match crate::process::spawn_tree(spec) {
            Ok(child) => child,
            Err(err) => return check("dependencies", false, format!("uv could not start: {err}")),
        };
        let Ok(Some(stderr)) = child.take_async_stderr() else {
            terminate_process_group(&mut child, self.grace).await;
            return check("dependencies", false, "uv's output could not be read");
        };
        let err = tokio::spawn(tail(stderr, 2 * 1024));
        let status = match tokio::time::timeout(PREFLIGHT_DEPS_WAIT, child.exited()).await {
            Ok(Ok(status)) => status,
            Ok(Err(why)) => {
                terminate_process_group(&mut child, self.grace).await;
                return check("dependencies", false, format!("uv could not be waited for: {why}"));
            }
            Err(_) => {
                terminate_process_group(&mut child, self.grace).await;
                err.abort();
                return check("dependencies", true, format!("not checked yet: uv did not resolve them in {} s", PREFLIGHT_DEPS_WAIT.as_secs()));
            }
        };
        // What it left behind in its group goes too.
        let _ = child.finish(Duration::ZERO).await;
        let said = match tokio::time::timeout(Duration::from_secs(1), err).await {
            Ok(Ok((bytes, _))) => String::from_utf8_lossy(&bytes).into_owned(),
            _ => String::new(),
        };
        if status.success() {
            return check("dependencies", true, "resolved by uv, from wheels");
        }
        // An older `uv` has no `sync --script`, `--no-build`, `--no-sources`
        // or `--no-config`: nothing could be told.
        if said.contains("unexpected argument") || said.contains("unrecognized") {
            return check("dependencies", true, "not checked yet: this uv is too old to resolve them ahead; they resolve on the first run");
        }
        check("dependencies", false, last_bytes(said.trim(), 500).to_owned())
    }
}

/// The sign-ins a run was sent, checked against what it names: each one
/// it names (`auth_refs`) given once, as the provider and scope it names,
/// and nothing it does not name; each one well formed. A preflight is
/// given none.
fn checked_auth(order: &PageActionRun) -> Result<(), String> {
    if order.preflight {
        if !order.auth_inputs.is_empty() {
            return Err("a preflight is given no sign-in".into());
        }
        return Ok(());
    }
    for input in &order.auth_inputs {
        let Some(named) = order.auth_refs.get(&input.env) else {
            return Err(format!("the hub sent a sign-in ({}) the run does not name: it is not run", input.env));
        };
        let found = pill_proto::sidebar_page_auth_ref(named)?;
        if found.provider() != input.provider || found.scope() != input.scope {
            return Err(format!("the sign-in sent for {} is not the one the run names: it is not run", input.env));
        }
        if order.auth_inputs.iter().filter(|other| other.env == input.env).count() > 1 {
            return Err(format!("two sign-ins were sent for {}: it is not run", input.env));
        }
        input.bundle.validate().map_err(|why| format!("the sign-in for {}: {why}", input.env))?;
    }
    if let Some(env) = order.auth_refs.keys().find(|env| !order.auth_inputs.iter().any(|input| &input.env == *env)) {
        return Err(format!("the hub sent no sign-in for {env}: it is not run"));
    }
    Ok(())
}

/// A file made for this user alone (0600) before anything is written to
/// it: never one there already, never through a link.
#[cfg(not(unix))]
fn private_file(path: &Path, _bytes: &[u8]) -> Result<(), String> {
    Err(crate::routines::not_private_here(path))
}

/// A file made for this user alone (see the other OS's form above).
#[cfg(unix)]
fn private_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(path).map_err(|err| format!("{} could not be made: {err}", path.display()))?;
    file.write_all(bytes).map_err(|err| format!("{} could not be written: {err}", path.display()))
}

/// The run's sign-ins' folder, made for this user alone (0700); never
/// where it cannot be made so.
fn private_folder(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(path).map_err(|err| format!("the run's sign-ins' folder could not be made: {err}"))
    }
    #[cfg(not(unix))]
    {
        Err(crate::routines::not_private_here(path))
    }
}

/// A run's sign-ins as laid out, and the environment that names them.
type LaidOut = (Vec<Given>, Vec<(String, String)>);

/// Lays a run's sign-ins out in `<dir>/auth` (0700): each one's cookie jar
/// and extra headers in files of its own (0600), and the environment that
/// names them, its write-back file's path included.
fn lay_out_auth(dir: &Path, inputs: &[PageActionAuthInput]) -> Result<LaidOut, String> {
    if inputs.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let auth = dir.join(AUTH_DIR);
    private_folder(&auth)?;
    let mut given = Vec::with_capacity(inputs.len());
    let mut env: Vec<(String, String)> = Vec::new();
    for input in inputs {
        let name = &input.env;
        let bundle = &input.bundle;
        let path_of = |what: &str| auth.join(format!("{name}.{what}"));
        let mut jar = None;
        match bundle.kind {
            PageAuthKind::ApiKey | PageAuthKind::Bearer => env.push((name.clone(), bundle.secret.clone().unwrap_or_default())),
            PageAuthKind::OAuth => {
                env.push((name.clone(), bundle.access_token.clone().unwrap_or_default()));
                env.push((format!("{name}_TOKEN_TYPE"), bundle.token_type.clone().unwrap_or_else(|| "Bearer".into())));
                if let Some(refresh) = &bundle.refresh_token {
                    env.push((format!("{name}_REFRESH_TOKEN"), refresh.clone()));
                }
            }
            PageAuthKind::Cookies => {
                let path = path_of("cookies");
                private_file(&path, bundle.cookies.as_deref().unwrap_or_default().as_bytes())?;
                let shown = path.to_string_lossy().into_owned();
                env.push((name.clone(), shown.clone()));
                env.push((format!("{name}_COOKIE_JAR"), shown));
                jar = Some(path);
            }
        }
        if let Some(at) = bundle.expires_at {
            env.push((format!("{name}_EXPIRES_AT"), at.to_string()));
        }
        if !bundle.extra_headers.is_empty() {
            let path = path_of("headers.json");
            private_file(&path, serde_json::to_string(&bundle.extra_headers).map_err(|err| err.to_string())?.as_bytes())?;
            env.push((format!("{name}_HEADERS_FILE"), path.to_string_lossy().into_owned()));
        }
        let writeback = path_of("writeback.json");
        env.push((format!("{name}_WRITEBACK_FILE"), writeback.to_string_lossy().into_owned()));
        given.push(Given { input: input.clone(), jar, writeback });
    }
    Ok((given, env))
}

/// Reads at most [`pill_proto::PAGE_AUTH_BUNDLE_MOST`] bytes of a plain
/// file of the run's: none when it is not there, is a link or a pipe, or
/// is larger. Read from the file opened, never past the limit, however it
/// grows meanwhile.
fn read_small(path: &Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let (file, meta) = open_own(path, false)?;
    if meta.len() > pill_proto::PAGE_AUTH_BUNDLE_MOST as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(pill_proto::PAGE_AUTH_BUNDLE_MOST as u64 + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() <= pill_proto::PAGE_AUTH_BUNDLE_MOST).then_some(bytes)
}

/// What a run renewed of the sign-ins it was given: one it wrote to its
/// write-back file (of the same kind; each part it leaves out kept as it
/// was, [`PageAuthBundle::merge_update`]; checked), or else a cookie jar it
/// changed (text, no NUL, not empty, 128 KiB at most). Anything else is let
/// go. Sent back only for a run that exited 0; scrubbed from what any run
/// prints.
fn written_back(given: &[Given]) -> Vec<PageActionAuthUpdate> {
    let mut out = Vec::new();
    for one in given {
        let was = &one.input.bundle;
        let renewed: Option<PageAuthBundle> = match read_small(&one.writeback) {
            Some(bytes) => serde_json::from_slice::<PageAuthBundle>(&bytes).ok().filter(|bundle| bundle.kind == was.kind),
            None => None,
        };
        let renewed = renewed.or_else(|| {
            let jar = one.jar.as_ref()?;
            let bytes = read_small(jar)?;
            let text = String::from_utf8(bytes).ok()?;
            (!text.trim().is_empty() && !text.contains('\0') && Some(text.as_str()) != was.cookies.as_deref()).then(|| PageAuthBundle { cookies: Some(text), ..was.clone() })
        });
        let Some(renewed) = renewed else { continue };
        let bundle = was.merge_update(&renewed);
        if &bundle == was || bundle.validate().is_err() {
            continue;
        }
        out.push(PageActionAuthUpdate { env: one.input.env.clone(), provider: one.input.provider.clone(), scope: one.input.scope, expected_version: one.input.version, bundle });
    }
    out
}

/// The settings of `uv`'s own (`[tool.uv]`) a script's PEP 723 block may
/// carry for a preflight: none that names where packages come from.
pub const UV_SETTINGS_KEPT: [&str; 1] = ["exclude-newer"];

/// Why a PEP 723 block may not be resolved ahead without running a
/// package's own code or reaching past the default index: it is not TOML; a
/// dependency names a URL, a git repository or a path (read as TOML reads
/// it, its escapes undone); or `tool.uv`, however it is written (a table, an
/// array of tables, a quoted or dotted key, inline), sets anything but
/// [`UV_SETTINGS_KEPT`]. None when every dependency is a plain requirement.
/// Another tool's table, and TOML's own comments, are let be.
pub fn unbuildable(block: &str) -> Option<String> {
    // Each line's `#` and the one space after it, as PEP 723 says: never a
    // `#` of TOML's own.
    let body: Vec<&str> = block
        .lines()
        .filter(|line| !matches!(line.trim_end(), "# /// script" | "# ///"))
        .map(|line| line.strip_prefix("# ").or_else(|| line.strip_prefix('#')).unwrap_or(line))
        .collect();
    let doc: toml_edit::DocumentMut = match body.join("\n").parse() {
        Ok(doc) => doc,
        Err(err) => return Some(format!("its PEP 723 block is not TOML: {}", pill_proto::sidebar_page_cut(err.to_string().lines().next().unwrap_or_default(), 160))),
    };
    if let Some(dependencies) = doc.get("dependencies") {
        let Some(listed) = dependencies.as_array() else { return Some("its `dependencies` is not a list of requirements".into()) };
        for dependency in listed.iter() {
            let Some(requirement) = dependency.as_str() else { return Some("a dependency is not a requirement in a string".into()) };
            if direct(requirement) {
                return Some(format!("`{}` names a URL, a git repository or a path: a preflight resolves plain requirements alone", pill_proto::sidebar_page_cut(requirement, 120)));
            }
        }
    }
    let uv = doc.get("tool").and_then(|tool| tool.get("uv"));
    if let Some(uv) = uv {
        let Some(settings) = uv.as_table_like() else { return Some("it tells uv of settings of its own: a preflight resolves plain requirements from the default index alone".into()) };
        if let Some((key, _)) = settings.iter().find(|(key, _)| !UV_SETTINGS_KEPT.contains(key)) {
            return Some(format!("it tells uv of its own `{}`: a preflight resolves plain requirements from the default index alone", pill_proto::sidebar_page_cut(key, 60)));
        }
    }
    None
}

/// A requirement that names where it comes from, not just what: a URL, a
/// direct reference (`name @ …`), git, a file, or a path.
fn direct(requirement: &str) -> bool {
    let lower = requirement.trim().to_lowercase();
    lower.contains("://") || lower.contains('@') || lower.contains("git+") || lower.contains("file:") || lower.contains('/') || lower.contains('\\') || lower.starts_with('.') || lower.starts_with('~')
}

/// A plain file this user may run.
fn is_runnable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        std::fs::metadata(path).is_ok_and(|meta| meta.is_file())
    }
}

fn hex_of(script: &str) -> String {
    pill_proto::sidebar_page_sha256(script.as_bytes())["sha256:".len()..].to_owned()
}

/// Reads a stream to its end, keeping its first `keep` bytes: what was
/// kept, and whether there was more.
async fn head<R: AsyncRead + Unpin>(mut from: R, keep: usize) -> (Vec<u8>, bool) {
    let mut kept = Vec::new();
    let mut more = false;
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        match from.read(&mut buf).await {
            Ok(0) | Err(_) => return (kept, more),
            Ok(n) => {
                let room = keep.saturating_sub(kept.len());
                kept.extend_from_slice(&buf[..n.min(room)]);
                more |= n > room;
            }
        }
    }
}

/// Reads a stream to its end, keeping its last `keep` bytes: what was
/// kept, and whether its start was let go.
async fn tail<R: AsyncRead + Unpin>(mut from: R, keep: usize) -> (Vec<u8>, bool) {
    let mut kept = Vec::new();
    let mut cut = false;
    let mut buf = vec![0u8; 8 * 1024];
    loop {
        match from.read(&mut buf).await {
            Ok(0) | Err(_) => return (kept, cut),
            Ok(n) => {
                kept.extend_from_slice(&buf[..n]);
                if kept.len() > keep * 2 {
                    let drop = kept.len() - keep;
                    kept.drain(..drop);
                    cut = true;
                }
            }
        }
    }
}

/// The last `max` bytes of text, at a character boundary.
fn last_bytes(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut at = text.len() - max;
    while !text.is_char_boundary(at) {
        at += 1;
    }
    &text[at..]
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake(BTreeMap<String, String>);

    impl Keychain for Fake {
        fn get(&self, service: &str) -> Result<Option<String>, String> {
            Ok(self.0.get(service).cloned())
        }
    }

    fn node() -> NodeId {
        "nod_01JD0000000000000000000001".parse().unwrap()
    }

    /// What a `secret-tool` planted in the folder the node stands in says is
    /// never taken for the secret, whichever way `PATH` has that folder.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_secret_is_read_by_no_tool_planted_in_the_current_folder() {
        use pill_git_confine::testing::write_program;
        // A folder of this process's own current one, so a relative entry names it.
        let name = format!("target/pill-secret-tool-planted-{}", std::process::id());
        let planted = std::env::current_dir().unwrap().join(&name);
        let host = planted.join("host");
        write_program(&planted.join("secret-tool"), "echo planted");
        write_program(&host.join("secret-tool"), "echo \"$(pwd -P) $PATH $*\"");
        let h = host.display();
        let read = |search: &str| OsKeychain.get_by("a b", std::ffi::OsStr::new(search));
        for search in [format!("{name}:{h}"), format!("./{name}::{h}:.")] {
            assert_eq!(read(&search), Ok(Some(format!("/ {h} lookup service a b"))), "{search}");
        }
        // With none of the system's: no secret, or an error, and never the planted one's word.
        assert_ne!(read(&name), Ok(Some("planted".into())));
        std::fs::remove_dir_all(&planted).unwrap();
    }

    /// A keychain a test proves is never read.
    struct NeverRead;

    impl Keychain for NeverRead {
        fn get(&self, service: &str) -> Result<Option<String>, String> {
            panic!("a preflight read the keychain for `{service}`");
        }
    }

    fn runner() -> (Runner, PathBuf) {
        let base = std::env::temp_dir().join(format!("pill-page-action-{}-{}", std::process::id(), uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).unwrap();
        let root = base.join(PAGE_ACTIONS_DIR);
        (Runner { root, path: std::env::var_os("PATH").unwrap_or_default(), home: base.clone(), grace: Duration::from_millis(200) }, base)
    }

    /// An order for `script`, its closure hashed as the hub would.
    fn order(script: &str, stdin: &str) -> PageActionRun {
        let mut order = PageActionRun {
            id: "page-action-1".into(),
            page: "spg_01JD0000000000000000000001".parse().unwrap(),
            action: "echo".into(),
            interpreter: SidebarPageInterpreter::Sh,
            script: script.into(),
            args_schema: None,
            env: BTreeMap::new(),
            secret_refs: BTreeMap::new(),
            secrets: BTreeMap::new(),
            timeout_ms: 10_000,
            target_node: node(),
            closure_sha256: String::new(),
            stdin: stdin.into(),
            preflight: false,
            auth_refs: BTreeMap::new(),
            auth_inputs: Vec::new(),
        };
        seal(&mut order);
        order
    }

    fn seal(order: &mut PageActionRun) {
        order.closure_sha256 = SidebarPageClosure {
            interpreter: order.interpreter,
            script: &order.script,
            args_schema: order.args_schema.as_ref(),
            env: &order.env,
            secret_refs: &order.secret_refs,
            auth_refs: &order.auth_refs,
            timeout_ms: order.timeout_ms,
            target_node: &order.target_node,
        }
        .sha256();
    }

    fn none() -> Fake {
        Fake(BTreeMap::new())
    }

    /// A machine runs only what names it; a sandbox server, never told its
    /// link's id, runs what its line brings, and still nothing whose closure
    /// is not the one approved, its id among it.
    #[tokio::test]
    async fn a_machine_runs_only_its_own_orders_and_a_sandbox_server_any_whose_closure_holds() {
        let (runner, base) = runner();
        let config = crate::node::Config {
            data: base.clone(),
            hub: "ws://127.0.0.1:9".into(),
            key: "a-key".into(),
            node: None,
            engine_port: Some(0),
            engine_feed: "http://127.0.0.1:9".into(),
            heartbeat_ms: 15_000,
            key_file: None,
            stop_grace: Duration::from_secs(1),
            run_taken: Duration::from_secs(5),
            join: None,
        };
        let store = crate::store::Store::open(&base.join("node.sqlite3")).unwrap();
        let shared = crate::node::Shared::open(config, store, pill_proto::wire::Settings::default()).unwrap();
        let elsewhere = order("cat\n", r#"{"n":1}"#);
        assert_ne!(elsewhere.target_node, shared.node, "the premise");
        let mut mine = elsewhere.clone();
        mine.target_node = shared.node.clone();
        seal(&mut mine);

        // A machine: its own alone.
        assert_eq!(runs_as(&shared, &elsewhere), shared.node);
        let ran = runner.run(&mine, &runs_as(&shared, &mine), &none()).await;
        assert!(ran.ok && ran.stdout.contains(r#"{"n":1}"#), "{ran:?}");
        let ran = runner.run(&elsewhere, &runs_as(&shared, &elsewhere), &none()).await;
        assert!(!ran.ok && ran.exit_code.is_none() && ran.stdout.is_empty(), "another node's order ran: {ran:?}");

        // A sandbox server: by its link's id.
        shared.mark_sandbox_server();
        assert_eq!(runs_as(&shared, &elsewhere), elsewhere.target_node);
        let ran = runner.run(&elsewhere, &runs_as(&shared, &elsewhere), &none()).await;
        assert!(ran.ok && ran.stdout.contains(r#"{"n":1}"#), "{ran:?}");
        // Sent under another id than it was approved for, or changed.
        for forged in [PageActionRun { target_node: "nod_01JD0000000000000000000009".parse().unwrap(), ..elsewhere.clone() }, PageActionRun { script: "echo 2\n".into(), ..elsewhere }] {
            let ran = runner.run(&forged, &runs_as(&shared, &forged), &none()).await;
            assert!(!ran.ok && ran.exit_code.is_none() && ran.stdout.is_empty(), "{ran:?}");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn arguments_go_on_stdin_alone_and_stdout_comes_back() {
        let (runner, base) = runner();
        // The script echoes its stdin, and says how many arguments it got
        // and whether `$1` holds anything of the arguments.
        let script = "#!/bin/sh\nread -r line\nprintf '{\"argc\":%s,\"stdin\":%s}' \"$#\" \"$line\"\n";
        let ran = runner.run(&order(script, r#"{"repo":"a; rm -rf ~ `id` $(id)"}"#), &node(), &none()).await;
        assert!(ran.ok, "{ran:?}");
        let out: serde_json::Value = serde_json::from_str(&ran.stdout).unwrap();
        assert_eq!(out["argc"], 0, "nothing of the arguments is on its command line");
        assert_eq!(out["stdin"]["repo"], "a; rm -rf ~ `id` $(id)", "taken as data, never run");
        assert_eq!(ran.exit_code, Some(0));
        // Its folder is gone once it ended.
        assert_eq!(std::fs::read_dir(runner.root.join(RUNS_DIR)).map(|d| d.count()).unwrap_or(0), 0);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn a_closure_that_does_not_hash_or_is_for_another_node_never_runs() {
        let (runner, base) = runner();
        let marker = base.join("ran");
        let script = format!("#!/bin/sh\ntouch {}\necho '{{}}'\n", marker.display());
        // Changed on the way: the script, its environment, its timeout.
        let mut swapped = order(&script, "{}");
        swapped.script = script.replace("touch", "touch -a");
        let mut env = order(&script, "{}");
        env.env.insert("EXTRA".into(), "1".into());
        let mut longer = order(&script, "{}");
        longer.timeout_ms = 20_000;
        for changed in [swapped, env, longer] {
            let ran = runner.run(&changed, &node(), &none()).await;
            assert!(!ran.ok && ran.error.as_deref().unwrap().contains("closure"), "{ran:?}");
        }
        // Sent to the wrong node, its closure whole.
        let other: NodeId = "nod_01JD0000000000000000000002".parse().unwrap();
        let ran = runner.run(&order(&script, "{}"), &other, &none()).await;
        assert!(!ran.ok && ran.error.as_deref().unwrap().contains("not this one"), "{ran:?}");
        assert!(!marker.exists(), "nothing ran");
        // Whole and for this node: it runs.
        assert!(runner.run(&order(&script, "{}"), &node(), &none()).await.ok);
        assert!(marker.exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn names_a_shell_or_loader_reads_are_never_given() {
        let (runner, base) = runner();
        for name in ["PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "PILL_PAGE_ID", "UV_INDEX_URL", "PYTHONPATH"] {
            let mut bad = order("#!/bin/sh\necho '{}'\n", "{}");
            bad.env.insert(name.into(), "/tmp/evil".into());
            seal(&mut bad);
            let ran = runner.run(&bad, &node(), &none()).await;
            assert!(!ran.ok, "{name}: {ran:?}");
        }
        // A plain one is given; the node's own environment is not.
        let mut fine = order("#!/bin/sh\nprintf '{\"repo\":\"%s\",\"leak\":\"%s\"}' \"$REPO\" \"$PILL_TEST_LEAK\"\n", "{}");
        fine.env.insert("REPO".into(), "pill".into());
        seal(&mut fine);
        // SAFETY: a test of this process's own environment.
        unsafe { std::env::set_var("PILL_TEST_LEAK", "node-secret") };
        let ran = runner.run(&fine, &node(), &none()).await;
        assert!(ran.ok, "{ran:?}");
        let out: serde_json::Value = serde_json::from_str(&ran.stdout).unwrap();
        assert_eq!((out["repo"].as_str(), out["leak"].as_str()), (Some("pill"), Some("")));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn stdout_is_held_to_a_mebibyte_and_stderr_to_its_tail() {
        let (runner, base) = runner();
        let big = format!("#!/bin/sh\nhead -c {} /dev/zero | tr '\\0' a\n", pill_proto::SIDEBAR_PAGE_STDOUT_MOST + 10);
        let ran = runner.run(&order(&big, "{}"), &node(), &none()).await;
        assert!(!ran.ok && ran.stdout_over && ran.stdout.is_empty(), "{:?}", ran.error);
        assert!(ran.error.as_deref().unwrap().contains("1 MiB"));
        // A long stderr keeps its last 4 KiB, and a failure says its code.
        let noisy = "#!/bin/sh\ni=0\nwhile [ $i -lt 2000 ]; do echo \"line $i\" >&2; i=$((i+1)); done\necho 'the end' >&2\nexit 3\n";
        let ran = runner.run(&order(noisy, "{}"), &node(), &none()).await;
        assert!(!ran.ok);
        assert_eq!(ran.exit_code, Some(3));
        assert!(ran.stderr_tail.len() <= pill_proto::SIDEBAR_PAGE_STDERR_TAIL, "{}", ran.stderr_tail.len());
        assert!(ran.stderr_tail.ends_with("the end\n") && !ran.stderr_tail.contains("line 0\n"));
        // Past its timeout: its whole group ended.
        let mut slow = order("#!/bin/sh\nsleep 30\n", "{}");
        slow.timeout_ms = 1_000;
        seal(&mut slow);
        let started = Instant::now();
        let ran = runner.run(&slow, &node(), &none()).await;
        assert!(!ran.ok && ran.timed_out, "{ran:?}");
        assert!(started.elapsed() < Duration::from_secs(10));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn secrets_are_given_by_name_and_scrubbed_from_what_it_says() {
        let (runner, base) = runner();
        let mut run = order("#!/bin/sh\necho \"token is $GH and $LOCAL\" >&2\nprintf '{\"said\":\"%s %s\"}' \"$GH\" \"$LOCAL\"\n", "{}");
        run.secret_refs = [("GH".to_owned(), "github".to_owned()), ("LOCAL".to_owned(), "node:local-token".to_owned())].into();
        seal(&mut run);
        run.secrets = [("GH".to_owned(), "ghp_hub_value_1234".to_owned())].into();
        let keychain = Fake([("local-token".to_owned(), "node_value_5678".to_owned())].into());
        let ran = runner.run(&run, &node(), &keychain).await;
        assert!(ran.ok, "{ran:?}");
        for value in ["ghp_hub_value_1234", "node_value_5678"] {
            assert!(!ran.stdout.contains(value) && !ran.stderr_tail.contains(value), "{value} leaked: {ran:?}");
        }
        // A secret the run names and nobody gives refuses it, naming it.
        let missing = runner.run(&run, &node(), &none()).await;
        assert!(!missing.ok && missing.error.as_deref().unwrap().contains("local-token"), "{missing:?}");
        // The secrets' values are never part of its closure: the same hash
        // whatever the hub sent.
        let mut other = run.clone();
        other.secrets = [("GH".to_owned(), "another".to_owned())].into();
        assert_eq!(other.closure_sha256, run.closure_sha256);
        let _ = std::fs::remove_dir_all(&base);
    }

    fn input(env: &str, provider: &str, scope: pill_proto::PageAuthScope, version: u64, bundle: PageAuthBundle) -> PageActionAuthInput {
        PageActionAuthInput { env: env.into(), provider: provider.into(), scope, version, bundle }
    }

    /// An order naming these sign-ins (by `auth_refs`), given them.
    fn signed(script: &str, refs: &[(&str, &str)], inputs: Vec<PageActionAuthInput>) -> PageActionRun {
        let mut run = order(script, "{}");
        run.auth_refs = refs.iter().map(|(env, named)| (env.to_string(), named.to_string())).collect();
        seal(&mut run);
        run.auth_inputs = inputs;
        run
    }

    const JAR: &str = "# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tTRUE\t0\tsession\tcookie_val_3456\n";

    fn four_kinds() -> (Vec<(&'static str, &'static str)>, Vec<PageActionAuthInput>) {
        use pill_proto::PageAuthScope::{Page, Workspace};
        let refs = vec![("API", "github"), ("OA", "workspace:gh-oauth"), ("JAR", "site"), ("HB", "page:hdr")];
        let inputs = vec![
            input("API", "github", Page, 1, PageAuthBundle { kind: PageAuthKind::ApiKey, secret: Some("api_value_1234".into()), ..Default::default() }),
            input(
                "OA",
                "gh-oauth",
                Workspace,
                3,
                PageAuthBundle {
                    kind: PageAuthKind::OAuth,
                    access_token: Some("oa_access_5678".into()),
                    refresh_token: Some("oa_refresh_9012".into()),
                    expires_at: Some(1_800_000_000_000),
                    account_label: Some("octo@example.com".into()),
                    ..Default::default()
                },
            ),
            input("JAR", "site", Page, 2, PageAuthBundle { kind: PageAuthKind::Cookies, cookies: Some(JAR.into()), ..Default::default() }),
            input(
                "HB",
                "hdr",
                Page,
                1,
                PageAuthBundle { kind: PageAuthKind::Bearer, secret: Some("bearer_val_2468".into()), extra_headers: [("X-Key".to_owned(), "hdr_val_7890".to_owned())].into(), ..Default::default() },
            ),
        ];
        (refs, inputs)
    }

    const VALUES: [&str; 6] = ["api_value_1234", "oa_access_5678", "oa_refresh_9012", "cookie_val_3456", "bearer_val_2468", "hdr_val_7890"];

    #[tokio::test]
    async fn each_kind_of_sign_in_is_given_its_jar_made_0600_and_every_value_scrubbed() {
        let (runner, base) = runner();
        let script = r#"#!/bin/sh
jar_mode=$(ls -l "$JAR" | cut -c1-10)
dir_mode=$(ls -ld "$(dirname "$JAR")" | cut -c1-10)
cat "$JAR" "$HB_HEADERS_FILE" >&2
echo "$API $OA $OA_REFRESH_TOKEN $HB" >&2
printf '{"jar_mode":"%s","dir_mode":"%s","api":"%s","oa":"%s","type":"%s","refresh":"%s","exp":"%s","jar":"%s","jar2":"%s","hb":"%s","headers":%s,"wb":"%s","cookie":"%s"}' \
  "$jar_mode" "$dir_mode" "$API" "$OA" "$OA_TOKEN_TYPE" "$OA_REFRESH_TOKEN" "$OA_EXPIRES_AT" "$JAR" "$JAR_COOKIE_JAR" "$HB" "$(cat "$HB_HEADERS_FILE")" "$JAR_WRITEBACK_FILE" "$(tail -n 1 "$JAR" | cut -f7)"
"#;
        let (refs, inputs) = four_kinds();
        let run = signed(script, &refs, inputs);
        let ran = runner.run(&run, &node(), &none()).await;
        assert!(ran.ok, "{ran:?} {}", ran.stderr_tail);
        let out: serde_json::Value = serde_json::from_str(&ran.stdout).unwrap();
        assert_eq!(out["jar_mode"], "-rw-------", "the cookie jar is the run's alone");
        assert_eq!(out["dir_mode"], "drwx------");
        assert_eq!(out["type"], "Bearer", "an oauth token's type, Bearer when left out");
        assert_eq!(out["exp"], "1800000000000");
        let jar = out["jar"].as_str().unwrap();
        assert!(jar.ends_with(&format!("/{AUTH_DIR}/JAR.cookies")), "{jar}");
        assert_eq!(out["jar2"], out["jar"]);
        assert!(out["wb"].as_str().unwrap().ends_with("/JAR.writeback.json"));
        // Every value it was given, read from its environment or its files,
        // is scrubbed from what it printed.
        for value in VALUES {
            assert!(!ran.stdout.contains(value) && !ran.stderr_tail.contains(value), "{value} leaked: {} / {}", ran.stdout, ran.stderr_tail);
        }
        for key in ["api", "oa", "refresh", "hb", "cookie"] {
            assert_eq!(out[key], crate::routines::REDACTED, "{key}");
        }
        assert_eq!(out["headers"]["X-Key"], crate::routines::REDACTED);
        // Nothing renewed: nothing goes back. Its folder, files and all, is gone.
        assert!(ran.auth_updates.is_empty());
        assert!(!std::path::Path::new(jar).exists());
        assert_eq!(std::fs::read_dir(runner.root.join(RUNS_DIR)).map(|d| d.count()).unwrap_or(0), 0);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn a_renewed_token_and_a_changed_cookie_jar_go_back_scrubbed_and_only_when_it_exits_0() {
        let (runner, base) = runner();
        let script = r#"#!/bin/sh
printf '{"kind":"oauth","access_token":"new_access_abcd","refresh_token":"new_refresh_efgh","expires_at":1900000000000}' > "$OA_WRITEBACK_FILE"
printf '{"kind":"bearer","secret":"another_kind_0000"}' > "$API_WRITEBACK_FILE"
printf '{"kind":"bearer","secret":"bearer_new_1357"}' > "$HB_WRITEBACK_FILE"
printf '.example.com\tTRUE\t/\tTRUE\t0\tfresh\tfresh_cookie_ijkl\n' >> "$JAR"
echo "new_access_abcd new_refresh_efgh fresh_cookie_ijkl bearer_new_1357" >&2
printf '{"said":"new_access_abcd new_refresh_efgh fresh_cookie_ijkl bearer_new_1357"}'
exit ${FAIL:-0}
"#;
        let (refs, inputs) = four_kinds();
        let run = signed(script, &refs, inputs.clone());
        let ran = runner.run(&run, &node(), &none()).await;
        assert!(ran.ok, "{ran:?} {}", ran.stderr_tail);
        let mut updates = ran.auth_updates.clone();
        updates.sort_by(|a, b| a.env.cmp(&b.env));
        assert_eq!(updates.iter().map(|u| u.env.as_str()).collect::<Vec<_>>(), ["HB", "JAR", "OA"], "a write-back of another kind is let go");
        let (hb, jar, oa) = (&updates[0], &updates[1], &updates[2]);
        // A write-back that leaves a part out keeps it: the new value, its headers as they were.
        assert_eq!(hb.bundle.secret.as_deref(), Some("bearer_new_1357"));
        assert_eq!(hb.bundle.extra_headers.get("X-Key").map(String::as_str), Some("hdr_val_7890"), "its headers kept");
        assert_eq!((oa.provider.as_str(), oa.scope, oa.expected_version), ("gh-oauth", pill_proto::PageAuthScope::Workspace, 3));
        assert_eq!(oa.bundle.access_token.as_deref(), Some("new_access_abcd"));
        assert_eq!(oa.bundle.account_label.as_deref(), Some("octo@example.com"), "its label kept");
        assert_eq!(jar.expected_version, 2);
        assert!(jar.bundle.cookies.as_deref().unwrap().contains("fresh_cookie_ijkl") && jar.bundle.cookies.as_deref().unwrap().contains("cookie_val_3456"));
        for value in ["new_access_abcd", "new_refresh_efgh", "fresh_cookie_ijkl", "bearer_new_1357"] {
            assert!(!ran.stdout.contains(value) && !ran.stderr_tail.contains(value), "{value} leaked");
        }
        assert!(!format!("{ran:?}").contains("new_access_abcd"), "a result's Debug never shows a sign-in");
        // Exiting 1: nothing goes back, and what it renewed is scrubbed
        // from its stderr all the same.
        let mut failing = run.clone();
        failing.env.insert("FAIL".into(), "1".into());
        seal(&mut failing);
        let ran = runner.run(&failing, &node(), &none()).await;
        assert!(!ran.ok && ran.auth_updates.is_empty(), "{ran:?}");
        assert!(ran.stderr_tail.contains(crate::routines::REDACTED), "{}", ran.stderr_tail);
        for value in ["new_access_abcd", "new_refresh_efgh", "fresh_cookie_ijkl", "bearer_new_1357"] {
            assert!(!ran.stderr_tail.contains(value), "{value} leaked from a failed run: {}", ran.stderr_tail);
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn a_short_literal_or_numeric_cookie_or_header_never_breaks_what_it_prints() {
        let (runner, base) = runner();
        let script = r#"#!/bin/sh
sid=$(grep -w sid "$JAR" | cut -f7)
printf '{"ok":true,"n":1234,"v":2,"org":12345678,"sid":"%s"}' "$sid"
"#;
        let jar = ".example.com\tTRUE\t/\tTRUE\t0\tconsent\ttrue\n.example.com\tTRUE\t/\tTRUE\t0\ta\t1234\n.example.com\tTRUE\t/\tTRUE\t0\tsid\tsess_token_5678\n";
        let bundle = PageAuthBundle {
            kind: PageAuthKind::Cookies,
            cookies: Some(jar.into()),
            extra_headers: [("X-Api-Version".to_owned(), "2".to_owned()), ("X-Org".to_owned(), "12345678".to_owned())].into(),
            ..Default::default()
        };
        let run = signed(script, &[("JAR", "site")], vec![input("JAR", "site", pill_proto::PageAuthScope::Page, 1, bundle)]);
        let ran = runner.run(&run, &node(), &none()).await;
        assert!(ran.ok, "{ran:?} {}", ran.stderr_tail);
        let out: serde_json::Value = serde_json::from_str(&ran.stdout).unwrap_or_else(|err| panic!("{err}: {}", ran.stdout));
        assert_eq!((&out["ok"], &out["n"], &out["v"], &out["org"]), (&serde_json::json!(true), &serde_json::json!(1234), &serde_json::json!(2), &serde_json::json!(12345678)));
        // A real session token is scrubbed as before.
        assert_eq!(out["sid"], crate::routines::REDACTED);
        assert!(!ran.stdout.contains("sess_token_5678"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn a_sign_in_not_named_named_and_not_sent_or_sent_as_another_never_runs() {
        let (runner, base) = runner();
        let marker = base.join("ran");
        let script = format!("#!/bin/sh\ntouch {}\necho '{{}}'\n", marker.display());
        let (refs, inputs) = four_kinds();
        // Sent a sign-in it does not name.
        let mut extra = signed(&script, &refs, inputs.clone());
        extra.auth_inputs.push(input("OTHER", "github", pill_proto::PageAuthScope::Page, 1, inputs[0].bundle.clone()));
        // Named, not sent.
        let mut missing = signed(&script, &refs, inputs.clone());
        missing.auth_inputs.pop();
        // Sent as another provider or scope.
        let mut other = signed(&script, &refs, inputs.clone());
        other.auth_inputs[0].provider = "gitlab".into();
        let mut scoped = signed(&script, &refs, inputs.clone());
        scoped.auth_inputs[0].scope = pill_proto::PageAuthScope::Workspace;
        // A preflight sent one.
        let mut pre = signed(&script, &refs, inputs.clone());
        pre.preflight = true;
        // Its names changed on the way: the closure no longer hashes.
        let mut renamed = signed(&script, &refs, inputs.clone());
        renamed.auth_refs.insert("API".into(), "gitlab".into());
        for (what, bad) in [("extra", extra), ("missing", missing), ("other", other), ("scoped", scoped), ("preflight", pre), ("renamed", renamed)] {
            let ran = runner.run(&bad, &node(), &none()).await;
            assert!(!ran.ok && ran.error.is_some(), "{what}: {ran:?}");
        }
        assert!(!marker.exists(), "nothing ran");
        // Whole: it runs. A preflight given none passes its closure check.
        assert!(runner.run(&signed(&script, &refs, inputs), &node(), &none()).await.ok);
        let mut pre = signed("#!/bin/sh\necho '{}'\n", &refs, Vec::new());
        pre.preflight = true;
        assert!(runner.run(&pre, &node(), &none()).await.ok);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn a_runs_sign_in_files_are_written_over_with_zeros_before_they_go() {
        let base = std::env::temp_dir().join(format!("pill-page-auth-wipe-{}-{}", std::process::id(), uuid::Uuid::new_v4().simple()));
        let auth = base.join(AUTH_DIR);
        std::fs::create_dir_all(&auth).unwrap();
        let jar = auth.join("JAR.cookies");
        std::fs::write(&jar, JAR).unwrap();
        // A second name for the same file, outside the folder: what the
        // wipe wrote is what was on disk.
        let kept = base.join("kept");
        std::fs::hard_link(&jar, &kept).unwrap();
        // A link in the folder is never followed.
        let outside = base.join("outside");
        std::fs::write(&outside, "keep me").unwrap();
        std::os::unix::fs::symlink(&outside, auth.join("link")).unwrap();
        wipe_auth(&auth);
        assert!(!jar.exists());
        let after = std::fs::read(&kept).unwrap();
        assert_eq!(after.len(), JAR.len());
        assert!(after.iter().all(|b| *b == 0), "written over with zeros");
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep me");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn arguments_are_checked_on_the_node_too() {
        let (runner, base) = runner();
        let mut typed = order("#!/bin/sh\ncat\n", r#"{"repo":3}"#);
        typed.args_schema = Some(serde_json::json!({ "type": "object", "properties": { "repo": { "type": "string" } } }));
        seal(&mut typed);
        let ran = runner.run(&typed, &node(), &none()).await;
        assert!(!ran.ok && ran.error.as_deref().unwrap().contains("repo"), "{ran:?}");
        let mut not_json = order("#!/bin/sh\ncat\n", "repo=pill");
        seal(&mut not_json);
        assert!(!runner.run(&not_json, &node(), &none()).await.ok);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn a_preflight_says_what_is_missing_and_runs_nothing() {
        let (mut runner, base) = runner();
        let marker = base.join("ran");
        let mut pre = order(&format!("# /// script\n# dependencies = []\n# ///\nopen('{}', 'w')\n", marker.display()), "");
        pre.interpreter = SidebarPageInterpreter::Py;
        pre.secret_refs = [("LOCAL".to_owned(), "node:absent".to_owned())].into();
        pre.preflight = true;
        seal(&mut pre);
        // No `uv` on the daemon's PATH. The keychain is never read: a
        // `node:` secret is checked when the action runs.
        runner.path = OsString::from("/nonexistent-bin");
        let ran = runner.run(&pre, &node(), &NeverRead).await;
        assert!(!ran.ok, "{ran:?}");
        let failed: Vec<&str> = ran.checks.iter().filter(|c| !c.ok).map(|c| c.check.as_str()).collect();
        assert_eq!(failed, ["uv"], "{ran:?}");
        assert!(ran.checks[0].detail.contains("PATH"));
        assert!(ran.checks.iter().any(|c| c.check == "secret:LOCAL" && c.ok && c.detail.contains("when the action runs")), "{ran:?}");
        // A dependency that would build from a URL, git or a path, or a
        // source of its own, is refused before uv is ever started.
        for deps in ["\"x @ https://example.com/x.tar.gz\"", "\"y @ git+https://example.com/y\"", "\"z @ file:///tmp/z\""] {
            let block = format!("# /// script\n# dependencies = [{deps}]\n# ///");
            assert!(unbuildable(&block).is_some(), "{deps}");
        }
        assert!(unbuildable("# /// script\n# dependencies = []\n# [tool.uv]\n# index-url = \"https://example.com\"\n# ///").is_some());
        assert!(unbuildable("# /// script\n# dependencies = [\"httpx>=0.27\", \"rich\"]\n# ///").is_none());
        // `uv`'s own table, however TOML writes it, is refused.
        for told in [
            "# [tool]\n# uv.sources.x = { url = \"https://example.com/x.whl\" }",
            "# [tool]\n# uv = { index-url = \"https://example.com\" }",
            "# tool.uv.sources.x = { git = \"https://example.com/x\" }",
            "# tool = { uv = { sources = { x = { workspace = true } } } }",
            "# [ tool.uv.sources ]",
            "# [[tool.uv.index]]\n# name = \"mine\"\n# url = \"https://example.com/simple\"",
            "# [tool.\"uv\"]\n# index = [{ name = \"mine\", url = \"https://example.com\" }]",
            "# [tool.uv]\n# find-links = [\"https://example.com/wheels\"]",
            "# [tool.uv]\n# no-binary = true",
        ] {
            let block = format!("# /// script\n# dependencies = [\"x\"]\n{told}\n# ///");
            assert!(unbuildable(&block).is_some(), "{told}");
        }
        // A URL hidden behind TOML's escapes is read as TOML reads it.
        for escaped in [
            r#""x\u0020\u0040\u0020https\u003A\u002F\u002Fexample.com\u002Fx.whl""#,
            r#""git\u002Bhttps\u003A\u002F\u002Fexample.com\u002Fx""#,
            r#""\u002E\u002Fvendor\u002Fx""#,
        ] {
            assert!(!escaped.contains("://") && !escaped.contains('@'), "written with escapes alone: {escaped}");
            let block = format!("# /// script\n# dependencies = [{escaped}]\n# ///");
            assert!(unbuildable(&block).is_some(), "{escaped}");
        }
        // Not TOML at all: refused, saying so.
        assert!(unbuildable("# /// script\n# dependencies = [\n# ///").unwrap().contains("not TOML"));
        // Another tool's table, uv's `exclude-newer`, and TOML's own
        // comments (a commented-out `[tool.uv]` too) are let be.
        for benign in [
            "# [tool.ruff]\n# line-length = 100",
            "# [tool]\n# black = { line-length = 100 }",
            "# [tool.uv]\n# exclude-newer = \"2026-01-01T00:00:00Z\"",
            "# # [tool.uv]\n# # index-url = \"https://example.com\"",
            "# # uvloop is fast",
        ] {
            let block = format!("# /// script\n# dependencies = [\"uvloop>=0.19\", \"httpx[http2]>=0.27 ; python_version >= '3.10'\"]\n{benign}\n# ///");
            assert_eq!(unbuildable(&block), None, "{benign}");
        }
        assert!(!marker.exists(), "a preflight runs nothing of the script");
        // A shell script with its interpreter there passes.
        let mut sh = order("#!/bin/sh\necho '{}'\n", "");
        sh.preflight = true;
        runner.path = std::env::var_os("PATH").unwrap_or_default();
        let ran = runner.run(&sh, &node(), &none()).await;
        assert!(ran.ok, "{ran:?}");
        assert_eq!(ran.checks[0].check, "interpreter");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_preflights_uv_is_told_no_sources_and_no_config_of_its_own() {
        let (mut runner, base) = runner();
        // A `uv` that says what it was told, and resolves nothing.
        let bin = base.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let told = base.join("told");
        let uv = bin.join("uv");
        crate::test_files::write_executable(&uv, format!("#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\n", told.display()));
        runner.path = std::env::join_paths([bin.clone(), PathBuf::from("/bin"), PathBuf::from("/usr/bin")]).unwrap();
        let mut pre = order("# /// script\n# dependencies = [\"httpx>=0.27\"]\n# ///\nprint('{}')\n", "");
        pre.interpreter = SidebarPageInterpreter::Py;
        pre.preflight = true;
        seal(&mut pre);
        let ran = runner.run(&pre, &node(), &NeverRead).await;
        assert!(ran.ok, "{ran:?}");
        assert!(ran.checks.iter().any(|c| c.check == "dependencies" && c.ok && c.detail.contains("wheels")), "{ran:?}");
        let args: Vec<String> = std::fs::read_to_string(&told).unwrap().lines().map(str::to_owned).collect();
        assert_eq!(&args[..PREFLIGHT_UV_SYNC.len()], PREFLIGHT_UV_SYNC, "{args:?}");
        for flag in ["--no-build", "--no-sources", "--no-config"] {
            assert!(args.iter().any(|a| a == flag), "{flag}: {args:?}");
        }
        assert!(args.last().unwrap().ends_with(".py"), "the script last: {args:?}");
        let _ = std::fs::remove_dir_all(&base);
    }
}
