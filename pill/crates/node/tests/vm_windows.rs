//! An isolated thread's harness on Windows, as the engine starts it: the real
//! `pill-node.exe` by a harness's name (`vm-launch\claude.exe`), against a
//! node's exec socket this test serves in the VM's place. What it shows is
//! that the run goes to the VM whole, and that where it cannot, nothing runs
//! on the machine instead.
//!
//! `PILL_NODE_BIN` names the program where the test runs on another machine
//! than it was built on.
#![cfg(windows)]

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use pill_node::vm::{af_unix, exec, paths};
use pill_proto::vm::exec as frames;
use pill_vm_wire::{self as wire, Launch, read_frame, write_frame};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const WITHIN: Duration = Duration::from_secs(60);

/// A node's folder with a launcher in it, a thread's folder and scratch, and
/// a harness on the machine that leaves a mark when it runs.
struct World {
    data: PathBuf,
    launcher: PathBuf,
    ran_here: PathBuf,
}

impl World {
    fn new() -> Self {
        let data = paths::resolved(&std::env::temp_dir()).join(format!("pvw-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]));
        for dir in ["work", "tmp", "skills"] {
            std::fs::create_dir_all(data.join(dir)).unwrap();
        }
        let ran_here = data.join("ran-here");
        let real = data.join("real.cmd");
        std::fs::write(&real, format!("@echo off\r\necho ran>\"{}\"\r\necho here %1 %2\r\nexit /b 7\r\n", ran_here.display())).unwrap();
        let program = std::env::var_os("PILL_NODE_BIN").map_or_else(|| PathBuf::from(env!("CARGO_BIN_EXE_pill-node")), PathBuf::from);
        let launcher = exec::write_launcher_program(&data.join("vm-launch"), &program, "claude", &exec::Launcher { real: Some(real), chosen: false }).unwrap();
        Self { data, launcher, ran_here }
    }

    fn at(&self, name: &str) -> String {
        self.data.join(name).to_string_lossy().into_owned()
    }

    /// The harness as an isolated thread's run starts it.
    fn isolated(&self) -> tokio::process::Command {
        let mut command = self.plain();
        command
            .env("PILL_VM", "vm-1")
            .env("PILL_VM_SOCKET", self.at("exec.sock"))
            .env("PILL_VM_EGRESS", self.at("egress\\proxy.sock"))
            .env("PILL_VM_MODE_FILE", self.at("mode.json"))
            .env("PILL_VM_SKILLS", self.at("skills"))
            .env("PILL_VM_HARNESS_PATH", "/opt/pill/harness/claude-1-x/bin:/opt/pill/harness/codex-1-x/bin")
            .env("TMPDIR", self.at("tmp"))
            .env("ANTHROPIC_API_KEY", "sk-the-machines-own")
            .env("SOME_FOLDER", self.at("elsewhere"))
            .env("PILL_RUN_NOTE", "kept");
        command
    }

    fn plain(&self) -> tokio::process::Command {
        let mut command = tokio::process::Command::new(&self.launcher);
        command.current_dir(self.data.join("work")).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        for var in ["PILL_VM", "PILL_VM_SOCKET", "OPENAI_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "PILL_MODEL_KEY"] {
            command.env_remove(var);
        }
        command
    }

    fn mode(&self) -> Option<exec::ModeRecord> {
        exec::read_mode(Path::new(&self.at("mode.json")))
    }
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.data);
    }
}

async fn soon<T>(what: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(WITHIN, what).await.expect("in time")
}

#[tokio::test(flavor = "multi_thread")]
async fn a_thread_that_is_not_isolated_runs_its_own_harness_as_it_would_have() {
    let w = World::new();
    let out = soon(w.plain().args(["one", "two"]).output()).await.unwrap();
    assert_eq!(out.status.code(), Some(7), "{out:?}");
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "here one two");
    assert!(w.ran_here.exists());
    // Named in half, a VM is not taken for none.
    std::fs::remove_file(&w.ran_here).unwrap();
    for (var, value) in [("PILL_VM", "vm-1".to_owned()), ("PILL_VM_SOCKET", w.at("exec.sock"))] {
        let out = soon(w.plain().env(var, value).output()).await.unwrap();
        assert_eq!(out.status.code(), Some(126), "{var}: {out:?}");
    }
    assert!(!w.ran_here.exists());
}

/// npm's batch file is not what is started, but what it runs: an argument
/// `cmd.exe` cannot be given (a line break) reaches it. Another batch file is
/// started as it is, and says that it cannot take one.
#[tokio::test(flavor = "multi_thread")]
async fn an_npm_batch_file_on_the_machine_is_started_by_what_it_runs() {
    let w = World::new();
    let program = std::env::var_os("PILL_NODE_BIN").map_or_else(|| PathBuf::from(env!("CARGO_BIN_EXE_pill-node")), PathBuf::from);
    let out = soon(w.plain().arg("one\ntwo").output()).await.unwrap();
    assert_eq!(out.status.code(), Some(126), "{out:?}");
    assert!(!w.ran_here.exists());
    let modules = w.data.join("node_modules");
    std::fs::create_dir_all(&modules).unwrap();
    let whoami = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32").join("whoami.exe");
    std::fs::copy(whoami, modules.join("claude.exe")).unwrap();
    let shim = w.data.join("claude.cmd");
    std::fs::write(&shim, "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\"%dp0%\\node_modules\\claude.exe\"   %*\r\n").unwrap();
    exec::write_launcher_program(&w.data.join("vm-launch"), &program, "claude", &exec::Launcher { real: Some(shim), chosen: false }).unwrap();
    let out = soon(w.plain().output()).await.unwrap();
    assert!(out.status.success() && !out.stdout.is_empty(), "{out:?}");
    let out = soon(w.plain().arg("one\ntwo").output()).await.unwrap();
    // It ran, and does not know the argument.
    assert!(out.status.code().is_some_and(|code| code != 0 && code != 126), "{out:?}");
    assert!(!String::from_utf8_lossy(&out.stderr).contains("could not start"), "{out:?}");
}

/// A machine with no such harness of its own: a thread that is not isolated is
/// told so, and gets the one installed since without a new launcher.
#[tokio::test(flavor = "multi_thread")]
async fn a_launcher_with_no_harness_behind_it_says_so_and_finds_one_installed_since() {
    let w = World::new();
    let program = std::env::var_os("PILL_NODE_BIN").map_or_else(|| PathBuf::from(env!("CARGO_BIN_EXE_pill-node")), PathBuf::from);
    exec::write_launcher_program(&w.data.join("vm-launch"), &program, "claude", &exec::Launcher::default()).unwrap();
    let bin = w.data.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let run = || {
        let mut command = w.plain();
        command.env("PATH", &bin).env("USERPROFILE", &w.data).env("APPDATA", &w.data).env("CLAUDE_CODE_EXECUTABLE", &w.launcher);
        command
    };
    let out = soon(run().output()).await.unwrap();
    assert_eq!(out.status.code(), Some(127), "{out:?}");
    assert!(String::from_utf8_lossy(&out.stderr).contains("claude is not installed on this machine"), "{out:?}");
    std::fs::rename(w.data.join("real.cmd"), bin.join("claude.cmd")).unwrap();
    assert_eq!(soon(run().output()).await.unwrap().status.code(), Some(7));
    assert!(w.ran_here.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_isolated_harness_runs_whole_in_the_vm_with_its_input_output_and_exit() {
    let w = World::new();
    let listener = af_unix::bind(&w.data.join("exec.sock")).unwrap();
    let proxy = w.data.join("egress").join("proxy.sock");
    let node = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let (kind, body) = read_frame(&mut stream).await.unwrap().unwrap();
        assert_eq!(kind, frames::REQUEST);
        let launch: Launch = serde_json::from_slice(&body).unwrap();
        write_frame(&mut stream, wire::STARTED, &[]).await.unwrap();
        // Its proxy is up before it, for this user alone.
        let mut through = af_unix::connect(&proxy).await.expect("the egress proxy");
        through.write_all(b"GET /anthropic/v1/models HTTP/1.1\r\nhost: x\r\n\r\n").await.unwrap();
        through.shutdown().await.unwrap();
        let mut refused = String::new();
        through.read_to_string(&mut refused).await.unwrap();
        let mut input = Vec::new();
        while let Some((kind, body)) = read_frame(&mut stream).await.unwrap() {
            match kind {
                frames::STDIN => input.extend(body),
                frames::STDIN_END => break,
                other => panic!("a frame of kind {other}"),
            }
        }
        write_frame(&mut stream, frames::STDOUT, &input).await.unwrap();
        write_frame(&mut stream, frames::STDERR, b"a word").await.unwrap();
        write_frame(&mut stream, frames::EXIT, br#"{"code":42}"#).await.unwrap();
        (launch, refused)
    });
    let settings = r#"{"a":"b \"c\" %PATH% ^&|"}"#;
    let folder = w.at("work");
    let mut child = w.isolated().args(["--print", "--settings", settings, "--add-dir", &folder, "--mcp-config", "C:\\x.json"]).spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"hello, guest").await.unwrap();
    drop(stdin);
    let out = soon(child.wait_with_output()).await.unwrap();
    let (launch, refused) = soon(node).await.unwrap();
    assert_eq!(out.status.code(), Some(42), "{out:?}");
    assert_eq!((out.stdout.as_slice(), out.stderr.as_slice()), (b"hello, guest".as_slice(), b"a word".as_slice()));
    let guest = |name: &str| paths::host_to_guest_path(&w.data.join(name)).unwrap();
    assert!(launch.harness && launch.request.vm == "vm-1");
    let mut argv = launch.request.argv.clone();
    let given: serde_json::Value = serde_json::from_str(&argv.pop().unwrap()).unwrap();
    assert_eq!(argv, ["claude", "--print", "--add-dir", &guest("work"), "--mcp-config", r#"{"mcpServers":{}}"#, "--strict-mcp-config", "--settings"], "its arguments whole, its folder as the guest sees it");
    assert_eq!((given["a"].as_str(), given["disableAllHooks"].as_bool()), (Some(r#"b "c" %PATH% ^&|"#), Some(true)), "and its settings");
    assert_eq!(launch.request.cwd, guest("work"));
    let env = &launch.request.env;
    assert_eq!(env["PATH"], "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/pill/harness/claude-1-x/bin:/opt/pill/harness/codex-1-x/bin");
    assert_eq!(env["DISABLE_AUTOUPDATER"], "1");
    assert!(!env.contains_key("PILL_VM_HARNESS_PATH"));
    assert_eq!((env["TMPDIR"].as_str(), env["PILL_VM_SKILLS"].as_str(), env["PILL_RUN_NOTE"].as_str()), (guest("tmp").as_str(), guest("skills").as_str(), "kept"));
    assert_eq!(env["ANTHROPIC_BASE_URL"], "http://192.168.127.1:7422/anthropic");
    // Nothing of the machine's: no key, no path, not whose it is.
    let all = format!("{env:?}").to_lowercase();
    for of_the_machine in ["sk-the-machines-own", "c:\\", "c:/", "some_folder", "computername", "username"] {
        assert!(!all.contains(of_the_machine), "{of_the_machine}: {all}");
    }
    assert!(refused.starts_with("HTTP/1.1 4"), "a request with no placeholder: {refused}");
    assert_eq!(w.mode().unwrap().mode, exec::IsolationMode::Harness);
    assert!(!w.ran_here.exists(), "it ran on the machine too");
    // Its proxy went with it.
    assert!(std::fs::symlink_metadata(w.data.join("egress").join("proxy.sock")).is_err());
}

/// In each way a harness may not get into its VM, it does not run: not on the
/// machine either, as it would on macOS and Linux.
#[tokio::test(flavor = "multi_thread")]
async fn a_harness_that_cannot_run_in_the_vm_does_not_run_on_the_machine() {
    let w = World::new();
    let nowhere = soon(w.isolated().arg("--print").output()).await.unwrap();
    assert_eq!(nowhere.status.code(), Some(126), "no node answers: {nowhere:?}");
    let listener = af_unix::bind(&w.data.join("exec.sock")).unwrap();
    // A guest without it.
    let node = async {
        let (mut stream, _) = listener.accept().await.unwrap();
        read_frame(&mut stream).await.unwrap().unwrap();
        write_frame(&mut stream, wire::NOT_FOUND, b"claude").await.unwrap();
    };
    let mut asked = w.isolated();
    let (missing, ()) = soon(async { tokio::join!(asked.arg("--print").output(), node) }).await;
    let missing = missing.unwrap();
    assert_eq!(missing.status.code(), Some(127), "{missing:?}");
    let said = String::from_utf8_lossy(&missing.stderr).into_owned();
    assert!(said.contains("not installed in the thread's Isolated VM") && said.contains("never runs on this machine"), "{said}");
    // A run with no key and no sign-in: the VM is not even asked.
    let signed_in = soon(w.isolated().env_remove("ANTHROPIC_API_KEY").env("CLAUDE_CONFIG_DIR", r"C:\nowhere").arg("--print").output()).await.unwrap();
    assert_eq!(signed_in.status.code(), Some(127), "{signed_in:?}");
    assert!(String::from_utf8_lossy(&signed_in.stderr).contains("not signed in on this machine"), "{signed_in:?}");
    assert!(tokio::time::timeout(Duration::from_millis(200), listener.accept()).await.is_err(), "the VM was asked to run it with no credential");
    assert!(!w.ran_here.exists(), "it ran on the machine instead");
    assert!(w.mode().is_none(), "nothing says how a harness ran, for none did");
}

// The console's own calls, for this test alone.
#[link(name = "kernel32")]
unsafe extern "system" {
    fn AllocConsole() -> i32;
    fn GenerateConsoleCtrlEvent(event: u32, group: u32) -> i32;
}

/// Asked to stop (Ctrl+Break), a run asks its harness in the guest to, waits
/// for its end and ends as it did.
#[tokio::test(flavor = "multi_thread")]
async fn ctrl_break_stops_the_harness_in_its_vm_and_the_run_with_it() {
    const CTRL_BREAK: u32 = 1;
    const NEW_PROCESS_GROUP: u32 = 0x200;
    let w = World::new();
    let listener = af_unix::bind(&w.data.join("exec.sock")).unwrap();
    // SAFETY: a console for this process and what it starts, unless it has
    // one (then this fails, and changes nothing).
    unsafe { AllocConsole() };
    let mut child = w.isolated().arg("--print").creation_flags(NEW_PROCESS_GROUP).spawn().unwrap();
    let (mut stream, _) = soon(listener.accept()).await.unwrap();
    soon(read_frame(&mut stream)).await.unwrap().unwrap();
    write_frame(&mut stream, wire::STARTED, &[]).await.unwrap();
    let proxy = w.data.join("egress").join("proxy.sock");
    soon(af_unix::connect(&proxy)).await.expect("its proxy while it runs");
    // SAFETY: sent to the run's own group, which holds it alone.
    let sent = unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK, child.id().unwrap()) };
    assert_ne!(sent, 0, "{}", std::io::Error::last_os_error());
    let asked = soon(async {
        loop {
            match read_frame(&mut stream).await.unwrap().expect("its connection stays until the harness ends") {
                (wire::SIGNAL, name) => return name,
                _ => continue,
            }
        }
    })
    .await;
    assert_eq!(asked, b"TERM");
    // The harness ends in its own time, and says how.
    assert!(child.try_wait().unwrap().is_none(), "the run ended before its harness");
    write_frame(&mut stream, frames::STDOUT, b"stopped").await.unwrap();
    write_frame(&mut stream, frames::EXIT, br#"{"code":143}"#).await.unwrap();
    drop(child.stdin.take());
    let out = soon(child.wait_with_output()).await.unwrap();
    assert_eq!((out.status.code(), out.stdout.as_slice()), (Some(143), b"stopped".as_slice()), "{out:?}");
    assert!(std::fs::symlink_metadata(&proxy).is_err(), "its proxy's socket is left");
    assert!(!w.ran_here.exists());
}

/// Ended outright, as the engine ends a turn (its job is terminated), a run
/// is over for its VM at once, and its proxy's place is free for the next.
#[tokio::test(flavor = "multi_thread")]
async fn a_run_ended_outright_lets_go_of_its_vm_and_its_proxy() {
    let w = World::new();
    let listener = af_unix::bind(&w.data.join("exec.sock")).unwrap();
    for turn in 0..2 {
        let mut child = w.isolated().arg("--print").spawn().unwrap();
        let (mut stream, _) = soon(listener.accept()).await.unwrap();
        soon(read_frame(&mut stream)).await.unwrap().unwrap();
        write_frame(&mut stream, wire::STARTED, &[]).await.unwrap();
        let proxy = w.data.join("egress").join("proxy.sock");
        soon(af_unix::connect(&proxy)).await.unwrap_or_else(|err| panic!("turn {turn}: {err}"));
        child.start_kill().unwrap();
        // What the node passes on to the guest, which then ends the harness.
        let ended = soon(read_frame(&mut stream)).await;
        assert!(!matches!(ended, Ok(Some(_))), "turn {turn}: {ended:?}");
        assert!(!soon(child.wait()).await.unwrap().success());
    }
    assert!(!w.ran_here.exists());
}
