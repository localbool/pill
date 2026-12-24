//! `pill-shim.exe` as the node uses it on Windows (W1e): started detached,
//! attached, dropped mid-stream, attached again; written to, its input
//! closed; in a pseudo-console, resized; signalled (its whole Job, a
//! grandchild too); released. Built on Linux with `cargo xwin test
//! --no-run --target x86_64-pc-windows-msvc -p pill-shim`, run on a real
//! Windows 11 machine as an ordinary user.
#![cfg(windows)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use pill_shim::{Attached, Client, Event, EventKind, Message, SpawnOptions, Spawned};

/// The `pill-shim.exe` under test, found as it runs (the build machine's
/// path is not this one's): `PILL_SHIM_BIN`, else one beside this test's
/// own program, else the path the build gave.
fn bin() -> &'static Path {
    static BIN: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    BIN.get_or_init(|| {
        if let Some(path) = std::env::var_os("PILL_SHIM_BIN").filter(|p| !p.is_empty()) {
            return PathBuf::from(path);
        }
        let beside = std::env::current_exe().ok().and_then(|exe| Some(exe.parent()?.join("pill-shim.exe")));
        if let Some(beside) = beside.filter(|p| p.is_file()) {
            return beside;
        }
        PathBuf::from(option_env!("CARGO_BIN_EXE_pill-shim").unwrap_or("pill-shim.exe"))
    })
}

/// A folder of its own for each test, taken away when it ends, with the
/// shims the test started in it: one still running when the test ends (a
/// failed assertion, `--linger-ms 600000`) is ended, its Job and the child
/// tree with it, so a failure never leaves a shim behind.
struct Dir(PathBuf, std::sync::Mutex<Vec<u32>>);

impl Drop for Dir {
    fn drop(&mut self) {
        for pid in self.1.lock().unwrap_or_else(std::sync::PoisonError::into_inner).drain(..) {
            end_shim(pid);
        }
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Ends the shim `pid` if it still runs and is a `pill-shim*.exe` (read on
/// the handle that ends it), and waits for it.
fn end_shim(pid: u32) {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE};
    const SYNCHRONIZE: u32 = 0x0010_0000;
    // SAFETY: a handle opened here and closed once; a buffer of the size said.
    unsafe {
        let process = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid);
        if process.is_null() {
            return;
        }
        let mut name = vec![0u16; 32_768];
        let mut len = name.len() as u32;
        let named = QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut len) != 0;
        let program = String::from_utf16_lossy(&name[..len as usize]).to_ascii_lowercase();
        let file = program.rsplit('\\').next().unwrap_or_default();
        if named && WaitForSingleObject(process, 0) == WAIT_TIMEOUT && file.starts_with("pill-shim") && file.ends_with(".exe") {
            eprintln!("ending the shim {pid} the test left running");
            TerminateProcess(process, 1);
            WaitForSingleObject(process, 5_000);
        }
        CloseHandle(process);
    }
}

fn dir() -> Dir {
    static N: AtomicU32 = AtomicU32::new(0);
    let path = std::env::temp_dir().join(format!("pill-shim-win-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&path);
    std::fs::create_dir_all(&path).unwrap();
    Dir(path, std::sync::Mutex::new(Vec::new()))
}

fn start(dir: &Dir, name: &str, cmd: &[&str], tune: impl FnOnce(&mut SpawnOptions)) -> (PathBuf, Spawned) {
    let socket = dir.0.join("shims").join(format!("{name}.sock"));
    let mut opts = SpawnOptions { socket: socket.clone(), cmd: cmd.iter().map(Into::into).collect(), ..SpawnOptions::default() };
    tune(&mut opts);
    let spawned = pill_shim::spawn(bin(), &opts).expect("the shim starts");
    dir.1.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push(spawned.shim_pid as u32);
    (socket, spawned)
}

fn cmd(script: &str) -> Vec<&str> {
    vec!["cmd.exe", "/d", "/c", script]
}

fn status(socket: &Path) -> pill_shim::Status {
    Client::connect(socket).expect("the shim answers").status().expect("its status")
}

fn wait_exit(socket: &Path) -> pill_shim::Status {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let st = status(socket);
        if !st.running {
            return st;
        }
        assert!(Instant::now() < deadline, "the child did not end: {st:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Read until `done` says so, or panic after `limit`.
fn read_until(att: &mut Attached, limit: Duration, mut done: impl FnMut(&[Message]) -> bool) -> Vec<Message> {
    att.set_timeout(Some(Duration::from_millis(100))).unwrap();
    let deadline = Instant::now() + limit;
    let mut got = Vec::new();
    loop {
        if done(&got) {
            return got;
        }
        assert!(Instant::now() < deadline, "waited {limit:?}; got {got:?}");
        match att.next() {
            Ok(message) => got.push(message),
            Err(err) if matches!(err.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(err) => panic!("the stream ended: {err}; got {got:?}"),
        }
    }
}

fn events(messages: &[Message]) -> Vec<&Event> {
    messages.iter().filter_map(|m| if let Message::Event(e) = m { Some(e) } else { None }).collect()
}

fn text(messages: &[Message], kind: EventKind) -> String {
    events(messages).iter().filter(|e| e.kind == kind).map(|e| String::from_utf8_lossy(&e.data()).into_owned()).collect()
}

fn exited(messages: &[Message]) -> bool {
    events(messages).iter().any(|e| e.kind == EventKind::Exit)
}

fn exit(messages: &[Message]) -> Event {
    events(messages).into_iter().find(|e| e.kind == EventKind::Exit).cloned().expect("an exit")
}

/// Whether a process of this id still runs: opened for a limited query
/// and its exit code still `STILL_ACTIVE` (no `tasklist`, which a network
/// logon may not run).
fn alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION};
    /// `SYNCHRONIZE`: enough to wait on the process.
    const SYNCHRONIZE: u32 = 0x0010_0000;
    // A process runs until its object is signalled: only then are its
    // handles (a pipe's waiting instance among them) closed. Its exit code
    // stops being STILL_ACTIVE as soon as it starts to end, before that.
    // SAFETY: a handle opened here, closed once.
    unsafe {
        let process = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return false;
        }
        let running = WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
        CloseHandle(process);
        running
    }
}

/// The processes whose parent is `pid`, from a ToolHelp snapshot (no WMI,
/// which a network logon may not reach).
fn children(pid: u32) -> Vec<u32> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let mut found = Vec::new();
    // SAFETY: a snapshot handle opened here, closed once; the entry is
    // sized as the calls require.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return found;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                if entry.th32ParentProcessID == pid {
                    found.push(entry.th32ProcessID);
                }
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
    }
    found
}

#[test]
fn a_detached_shim_runs_its_child_and_replays_its_output_and_exit() {
    let d = dir();
    let (socket, spawned) = start(&d, "echo", &cmd("echo hello& echo oops 1>&2& exit /b 3"), |_| {});
    assert!(spawned.pid > 0 && spawned.shim_pid > 0 && spawned.pid != spawned.shim_pid);
    assert!(socket.exists(), "the marker stands for the socket");
    assert!(pill_shim::proto::metadata_path(&socket).exists(), "the metadata is written");
    let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
    let got = read_until(&mut att, Duration::from_secs(20), exited);
    assert!(text(&got, EventKind::Out).contains("hello"), "{got:?}");
    assert!(text(&got, EventKind::Err).contains("oops"), "{got:?}");
    assert_eq!(exit(&got).code, Some(3));
    let st = wait_exit(&socket);
    assert_eq!((st.pid, st.exit_code), (spawned.pid, Some(3)));
}

#[test]
fn a_dropped_client_reattaches_and_replays_without_loss() {
    let d = dir();
    let (socket, _) = start(&d, "counter", &cmd("for /l %i in (1,1,60) do @(echo %i& ping -n 1 -w 30 127.0.0.1 >nul)"), |_| {});
    let mut first = Client::connect(&socket).unwrap().attach(0).unwrap();
    let before = read_until(&mut first, Duration::from_secs(30), |got| text(got, EventKind::Out).lines().any(|l| l.trim() == "10"));
    let had = events(&before).last().unwrap().seq;
    // The node goes away mid-stream, as a binary swap does.
    drop(first);
    std::thread::sleep(Duration::from_millis(300));
    let mut again = Client::connect(&socket).unwrap().attach(had).unwrap();
    assert!(again.last_seq >= had);
    let rest = read_until(&mut again, Duration::from_secs(60), exited);
    let all: Vec<Message> = before.into_iter().chain(rest).collect();
    assert!(!all.iter().any(|m| matches!(m, Message::Gap { .. })), "nothing was lost");
    let seqs: Vec<u64> = events(&all).iter().map(|e| e.seq).collect();
    assert_eq!(seqs, (1..=seqs.len() as u64).collect::<Vec<_>>(), "seqs run on with none missing or repeated");
    let lines: Vec<String> = text(&all, EventKind::Out).lines().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()).collect();
    assert_eq!(lines, (1..=60).map(|i| i.to_string()).collect::<Vec<_>>());
    assert_eq!(exit(&all).code, Some(0));
}

#[test]
fn input_is_written_and_closed() {
    let d = dir();
    let (socket, _) = start(&d, "sort", &["sort.exe"], |_| {});
    let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
    let mut client = Client::connect(&socket).unwrap();
    client.write(b"pear\r\napple\r\n").unwrap();
    client.close_stdin().unwrap();
    assert!(client.write(b"late\r\n").is_err(), "the input is closed");
    let got = read_until(&mut att, Duration::from_secs(20), exited);
    let lines: Vec<String> = text(&got, EventKind::Out).lines().map(str::to_owned).collect();
    assert_eq!(lines, ["apple", "pear"]);
    assert_eq!(exit(&got).code, Some(0));
}

#[test]
fn a_terminal_shows_output_resizes_and_closes_without_hanging() {
    let d = dir();
    let (socket, _) = start(&d, "pty", &["cmd.exe", "/d", "/q"], |o| o.pty = Some((80, 24)));
    let st = status(&socket);
    assert!(st.pty && st.running);
    let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
    let mut client = Client::connect(&socket).unwrap();
    client.write(b"echo pty-ok-%COMSPEC:~0,1%\r\n").unwrap();
    read_until(&mut att, Duration::from_secs(20), |got| text(got, EventKind::Out).contains("pty-ok-"));
    client.resize(120, 40).unwrap();
    assert!(client.close_stdin().is_err(), "a terminal has no end of input");
    client.write(b"exit 5\r\n").unwrap();
    // ConPTY closed while its output is read: the stream reaches the exit.
    let got = read_until(&mut att, Duration::from_secs(20), exited);
    assert_eq!(exit(&got).code, Some(5));
    assert!(Client::connect(&socket).unwrap().resize(80, 24).is_err() || !status(&socket).running);
}

#[test]
fn a_signal_ends_the_child_and_every_process_it_started() {
    let d = dir();
    let (socket, spawned) = start(&d, "tree", &cmd("ping -n 120 127.0.0.1 >nul"), |_| {});
    let child = spawned.pid as u32;
    let deadline = Instant::now() + Duration::from_secs(10);
    let grandchildren = loop {
        let found = children(child);
        if !found.is_empty() {
            break found;
        }
        assert!(Instant::now() < deadline, "cmd.exe started no ping");
        std::thread::sleep(Duration::from_millis(100));
    };
    let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
    Client::connect(&socket).unwrap().signal(9).unwrap();
    let got = read_until(&mut att, Duration::from_secs(20), exited);
    let end = exit(&got);
    assert_eq!((end.code, end.signal), (None, Some(9)), "said as the signal that ended it");
    std::thread::sleep(Duration::from_millis(300));
    assert!(!alive(child), "the child ended");
    for pid in grandchildren {
        assert!(!alive(pid), "a grandchild ({pid}) ended with the Job");
    }
}

#[test]
fn an_interrupt_reaches_a_terminal_as_ctrl_c() {
    let d = dir();
    let (socket, _) = start(&d, "ctrlc", &["cmd.exe", "/d", "/q"], |o| o.pty = Some((80, 24)));
    let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
    let mut client = Client::connect(&socket).unwrap();
    client.write(b"ping -n 120 127.0.0.1\r\n").unwrap();
    // A reply, not the `127.0.0.1` of cmd's echo or of ping's first line:
    // a ^C written while ping is still starting can be lost (2 runs in 3 on
    // Windows 11 26H2), and ping then runs on.
    read_until(&mut att, Duration::from_secs(20), |got| text(got, EventKind::Out).contains("Reply from 127.0.0.1"));
    client.signal(2).unwrap();
    client.write(b"echo after-ctrl-c\r\n").unwrap();
    read_until(&mut att, Duration::from_secs(20), |got| text(got, EventKind::Out).contains("after-ctrl-c"));
    client.write(b"exit 0\r\n").unwrap();
    read_until(&mut att, Duration::from_secs(20), exited);
}

#[test]
fn a_release_cleans_up_and_a_second_shim_is_refused() {
    let d = dir();
    let (socket, spawned) = start(&d, "once", &cmd("ping -n 3 127.0.0.1 >nul"), |_| {});
    let again = SpawnOptions { socket: socket.clone(), cmd: cmd("echo second").iter().map(Into::into).collect(), ..SpawnOptions::default() };
    let err = pill_shim::spawn(bin(), &again).expect_err("one shim per socket");
    assert!(err.to_string().contains("already listens"), "{err}");
    let mut client = Client::connect(&socket).unwrap();
    assert!(client.release().is_err(), "not while the child runs");
    wait_exit(&socket);
    Client::connect(&socket).unwrap().release().expect("released once the child ended");
    // The shim itself goes, and with it the marker, the metadata and the pipe.
    let deadline = Instant::now() + Duration::from_secs(5);
    while alive(spawned.shim_pid as u32) {
        assert!(Instant::now() < deadline, "the shim process exits on release");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(!socket.exists() && !pill_shim::proto::metadata_path(&socket).exists(), "the marker and the metadata are taken away");
    assert!(Client::connect(&socket).is_err(), "nothing answers there now");
}

#[test]
fn nothing_connects_once_a_release_is_answered() {
    // A process's exit code is set as soon as it starts to end, and its
    // handles (the pipe's waiting instance) close only when it has: a
    // client trying in between must not reach a shim that said `ok` to a
    // release. Tried until the process object is signalled.
    let d = dir();
    let (socket, spawned) = start(&d, "released", &cmd("exit /b 0"), |_| {});
    wait_exit(&socket);
    Client::connect(&socket).unwrap().release().expect("released once the child ended");
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut reached = Vec::new();
    while alive(spawned.shim_pid as u32) {
        assert!(Instant::now() < deadline, "the shim process exits on release");
        if Client::connect(&socket).is_ok() {
            reached.push(if exit_code_set(spawned.shim_pid as u32) { "exit code set" } else { "still active" });
        }
    }
    assert!(reached.is_empty(), "a client reached a shim after its release was answered: {reached:?}");
    assert!(Client::connect(&socket).is_err(), "nothing answers there once it has ended");
}

/// Whether `pid`'s exit code is no longer `STILL_ACTIVE` (it has begun to
/// end), whether or not its object is signalled yet.
fn exit_code_set(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: a handle opened here, closed once; a plain out-parameter.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return true;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(process, &mut code);
        CloseHandle(process);
        ok != 0 && code != STILL_ACTIVE as u32
    }
}

#[test]
fn a_removed_marker_ends_an_ended_shim() {
    let d = dir();
    let (socket, spawned) = start(&d, "orphan", &cmd("exit /b 0"), |o| o.linger = Some(Duration::from_secs(600)));
    wait_exit(&socket);
    std::fs::remove_file(&socket).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while alive(spawned.shim_pid as u32) {
        assert!(Instant::now() < deadline, "the shim goes once nothing can reach it");
        std::thread::sleep(Duration::from_millis(100));
    }
}
