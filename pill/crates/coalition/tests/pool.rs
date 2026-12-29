//! Real workers, started directly (and on macOS through launchd too):
//! stdio, exit statuses, environment, signal state, open-file limits,
//! process groups, auth and protocol versions, load balancing, recovery
//! and backoff, and the worker's own end.

#![cfg(unix)]

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::ffi::OsStringExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use pill_coalition::pool::{decode_status, ping_via, shutdown_via, spawn_via};
use pill_coalition::proto::{self, PingRequest, Request, Response};
use pill_coalition::{
    CoalitionPool, DirectBackend, LaunchdBackend, PoolConfig, PoolError, SpawnSpec, SpawnedChild,
    StdioSpec, WorkerLaunch,
};

fn worker_exe() -> &'static Path {
    Path::new(env!("CARGO_BIN_EXE_pill-coalition-worker"))
}

/// A folder of its own for each test, short enough for sockets, removed
/// after.
struct Dir(PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn dir(name: &str) -> Dir {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let path = PathBuf::from(format!(
        "/tmp/pct-{}-{}-{name}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&path);
    fs::create_dir_all(&path).unwrap();
    Dir(path)
}

fn config(data: &Path, size: usize) -> PoolConfig {
    let mut config = PoolConfig::new(data, worker_exe());
    config.size = size;
    config.startup_timeout = Duration::from_secs(10);
    config.respawn_cooldown = Duration::from_millis(200);
    config
}

fn pool(name: &str, size: usize) -> (CoalitionPool, Arc<DirectBackend>, Dir) {
    let data = dir(name);
    let backend = Arc::new(DirectBackend::new());
    let pool = CoalitionPool::start_with_backend(config(&data.0, size), backend.clone()).unwrap();
    assert_eq!(pool.healthy_slots(), size);
    (pool, backend, data)
}

fn sh(script: &str) -> SpawnSpec {
    let mut spec = SpawnSpec::new("/bin/sh");
    spec.args(["-c", script]);
    spec
}

fn soon() -> Instant {
    Instant::now() + Duration::from_secs(5)
}

fn sleeper() -> SpawnSpec {
    let mut spec = SpawnSpec::new("sleep");
    spec.arg("30");
    spec
}

fn kill(pid: u32, signal: libc::c_int) {
    // SAFETY: a plain signal to a process this test started.
    unsafe { libc::kill(pid as i32, signal) };
}

/// Wait for a child, failing (not hanging) when it takes too long.
fn wait_for(child: &mut SpawnedChild, timeout: Duration) -> ExitStatus {
    let mut status = None;
    assert!(
        wait_until(timeout, || {
            status = child.try_wait().unwrap();
            status.is_some()
        }),
        "no exit status within {timeout:?}"
    );
    status.unwrap()
}

fn read_all(file: Option<File>) -> String {
    let mut out = String::new();
    file.expect("a pipe").read_to_string(&mut out).unwrap();
    out
}

fn wait_until(timeout: Duration, mut done: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if done() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    done()
}

/// Whether a process is running: it exists and is not a zombie (a
/// container's init may never reap orphans). Asked once: one being reaped is
/// a zombie (`Z`), then dead (`X`), then not there.
fn alive(pid: i32) -> bool {
    match fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => stat
            .rsplit_once(')')
            .map(|(_, rest)| !rest.trim_start().starts_with(['Z', 'X']))
            .unwrap_or(true),
        Err(_) if cfg!(target_os = "linux") => false,
        // No /proc (macOS): ask ps for the state; it says nothing of a
        // process that is not there.
        Err(_) => Command::new("ps")
            .args(["-o", "stat=", "-p", &pid.to_string()])
            .output()
            .map(|out| {
                let state = String::from_utf8_lossy(&out.stdout);
                let state = state.trim();
                !state.is_empty() && !state.starts_with('Z')
            })
            .unwrap_or(true),
    }
}

/// Whether a pid is taken at all, a zombie's included (`kill(pid, 0)`).
fn exists(pid: i32) -> bool {
    // SAFETY: signal 0 only checks.
    unsafe { libc::kill(pid, 0) == 0 }
}

/// A worker started by hand, with a token the test knows.
struct RawWorker {
    child: Child,
    socket: PathBuf,
    token: String,
    _dir: Dir,
}

fn raw_worker(name: &str, parent_pid: i32) -> RawWorker {
    raw_worker_with(name, parent_pid, false)
}

/// A worker by hand; `hostile`: started with SIGCHLD, SIGTERM and SIGINT
/// blocked and ignored, and SIGPIPE ignored, as a careless parent might
/// leave it.
fn raw_worker_with(name: &str, parent_pid: i32, hostile: bool) -> RawWorker {
    let data = dir(name);
    let private = data.0.join("s");
    proto::ensure_private_dir(&private).unwrap();
    let socket = private.join("w.sock");
    let token_file = private.join("w.token");
    let token = proto::generate_token().unwrap();
    proto::write_token_file(&token_file, &token).unwrap();
    let mut command = Command::new(worker_exe());
    command
        .args([
            OsStr::new("--socket"),
            socket.as_os_str(),
            OsStr::new("--token-file"),
            token_file.as_os_str(),
        ])
        .args(["--parent-pid", &parent_pid.to_string()])
        .stdin(Stdio::null());
    if hostile {
        // SAFETY: only async-signal-safe calls between fork and exec.
        unsafe {
            command.pre_exec(|| {
                let mut set: libc::sigset_t = std::mem::zeroed();
                libc::sigemptyset(&mut set);
                for sig in [libc::SIGCHLD, libc::SIGTERM, libc::SIGINT] {
                    libc::sigaddset(&mut set, sig);
                    libc::signal(sig, libc::SIG_IGN);
                }
                libc::signal(libc::SIGPIPE, libc::SIG_IGN);
                libc::sigprocmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
                Ok(())
            });
        }
    }
    let child = command.spawn().unwrap();
    assert!(
        wait_until(Duration::from_secs(10), || UnixStream::connect(&socket)
            .is_ok()),
        "the worker never listened"
    );
    assert!(!token_file.exists(), "the worker removes its token file");
    RawWorker {
        child,
        socket,
        token,
        _dir: data,
    }
}

#[test]
fn pipes_carry_stdin_stdout_and_stderr() {
    let (pool, _backend, _dir) = pool("pipes", 1);
    let mut cat = SpawnSpec::new("cat");
    cat.stdin(StdioSpec::Pipe).stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&cat).unwrap();
    let mut stdin = child.take_stdin().unwrap();
    stdin.write_all(b"hello through a coalition\n").unwrap();
    drop(stdin);
    assert_eq!(read_all(child.take_stdout()), "hello through a coalition\n");
    assert!(child.wait().unwrap().success());

    let mut both = sh("echo out; echo err >&2");
    both.stdout(StdioSpec::Pipe).stderr(StdioSpec::Pipe);
    let mut child = pool.spawn(&both).unwrap();
    assert_eq!(read_all(child.take_stdout()), "out\n");
    assert_eq!(read_all(child.take_stderr()), "err\n");
    assert!(child.wait().unwrap().success());

    let mut null = sh("cat; echo done");
    null.stdin(StdioSpec::Null).stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&null).unwrap();
    assert_eq!(read_all(child.take_stdout()), "done\n");
    assert!(child.wait().unwrap().success());
}

#[test]
fn exit_codes_and_signals_come_back_exactly() {
    let (pool, _backend, _dir) = pool("status", 1);
    let mut child = pool.spawn(&sh("exit 42")).unwrap();
    let status = child.wait().unwrap();
    assert_eq!(status.code(), Some(42));
    assert_eq!(child.id(), None);
    assert_eq!(child.try_wait().unwrap(), Some(status));

    let mut child = pool.spawn(&sh("exit 0")).unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(0));

    let mut sleeper = SpawnSpec::new("sleep");
    sleeper.arg("30");
    let mut child = pool.spawn(&sleeper).unwrap();
    assert_eq!(child.try_wait().unwrap(), None);
    assert_eq!(child.id(), Some(child.pid()));
    // SAFETY: a signal to the child just started.
    unsafe { libc::kill(child.pid() as i32, libc::SIGKILL) };
    assert_eq!(child.wait().unwrap().signal(), Some(libc::SIGKILL));

    // The child's signal mask is clean: a SIGTERM it sends itself ends it
    // (the worker blocks SIGTERM on macOS; the child must not inherit that).
    let mut child = pool.spawn(&sh("kill -TERM $$; sleep 5")).unwrap();
    assert_eq!(child.wait().unwrap().signal(), Some(libc::SIGTERM));
}

#[test]
fn folder_and_environment_are_the_specs() {
    let (pool, _backend, data) = pool("env", 1);
    let work = data.0.join("work");
    fs::create_dir_all(&work).unwrap();
    let mut spec = sh(r#"pwd; echo "$FOO"; echo "${BAR-unset}"; echo "${HOME-nohome}""#);
    spec.env_clear()
        .env("FOO", "1")
        .env("BAR", "2")
        .env_remove("BAR")
        .current_dir(&work)
        .stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&spec).unwrap();
    let out = read_all(child.take_stdout());
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(
        Path::new(lines[0]).canonicalize().unwrap(),
        work.canonicalize().unwrap()
    );
    assert_eq!(&lines[1..], ["1", "unset", "nohome"]);
    assert!(child.wait().unwrap().success());

    // Not cleared: this process's environment, not the worker's.
    let mut spec = sh(r#"echo "$PATH"; echo "$PILL_COALITION_IT""#);
    spec.env("PILL_COALITION_IT", "here")
        .stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&spec).unwrap();
    let out = read_all(child.take_stdout());
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(lines[0], std::env::var("PATH").unwrap_or_default());
    assert_eq!(lines[1], "here");
    child.wait().unwrap();

    // No folder given: this process's.
    let mut spec = sh("pwd");
    spec.stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&spec).unwrap();
    let out = read_all(child.take_stdout());
    assert_eq!(
        Path::new(out.trim()).canonicalize().unwrap(),
        std::env::current_dir().unwrap().canonicalize().unwrap()
    );
    child.wait().unwrap();
}

#[test]
fn a_missing_program_fails_like_command_spawn() {
    let (pool, _backend, _dir) = pool("missing", 1);
    let err = pool
        .spawn(&SpawnSpec::new("/nonexistent/pill-coalition-nothing"))
        .unwrap_err();
    match err {
        PoolError::Spawn(err) => assert_eq!(err.kind(), std::io::ErrorKind::NotFound),
        other => panic!("{other:?}"),
    }
    assert_eq!(pool.slot_loads(), vec![0]);
    assert_eq!(pool.healthy_slots(), 1);
    let err = pool.spawn(&SpawnSpec::new("")).unwrap_err();
    assert!(matches!(err, PoolError::Spawn(_)), "{err:?}");
}

#[test]
fn a_group_leader_takes_its_group_down_with_the_pool() {
    let (pool, _backend, _dir) = pool("group", 1);
    let mut spec = sh("echo $$; sleep 60 & echo $!; wait");
    spec.process_group(0).stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&spec).unwrap();
    let mut lines = BufReader::new(child.take_stdout().unwrap());
    let mut line = String::new();
    lines.read_line(&mut line).unwrap();
    let leader: i32 = line.trim().parse().unwrap();
    line.clear();
    lines.read_line(&mut line).unwrap();
    let grandchild: i32 = line.trim().parse().unwrap();
    assert_eq!(leader, child.pid() as i32);
    // SAFETY: reads a process's group.
    assert_eq!(unsafe { libc::getpgid(leader) }, leader);
    // SAFETY: as above.
    assert_eq!(unsafe { libc::getpgid(grandchild) }, leader);

    pool.shutdown();
    let status = child.wait().unwrap();
    assert_eq!(status.signal(), Some(libc::SIGTERM));
    assert!(
        wait_until(Duration::from_secs(3), || !alive(grandchild)),
        "the group's other process outlived the pool"
    );
    assert!(matches!(
        pool.spawn(&sh("true")),
        Err(PoolError::Unavailable(_))
    ));
    assert!(
        !pool.socket_dir().exists(),
        "shutdown removes the workers' folder"
    );
}

#[test]
fn wrong_tokens_and_oversized_frames_are_refused() {
    let worker = raw_worker("auth", std::process::id() as i32);
    let err = spawn_via(&worker.socket, "not-the-token", &sh("true")).unwrap_err();
    assert!(
        matches!(err, PoolError::Unavailable(ref why) if why.contains("token")),
        "{err:?}"
    );
    assert!(shutdown_via(&worker.socket, "not-the-token").is_err());

    // A frame over the limit is answered with an error, not read.
    let stream = UnixStream::connect(&worker.socket).unwrap();
    (&stream)
        .write_all(&((proto::MAX_FRAME_BYTES as u32) + 1).to_be_bytes())
        .unwrap();
    match proto::read_response(&stream, soon()).unwrap() {
        Response::Err { message, .. } => assert!(message.contains("limit"), "{message}"),
        other => panic!("{other:?}"),
    }

    // A spawn without its four descriptors is refused.
    let stream = UnixStream::connect(&worker.socket).unwrap();
    proto::write_request(
        &stream,
        &Request::Spawn(sh("true").to_request(&worker.token)),
        &[],
        soon(),
    )
    .unwrap();
    match proto::read_response(&stream, soon()).unwrap() {
        Response::Err { errno, message, .. } => {
            assert_eq!(errno, libc::EINVAL);
            assert!(message.contains("4 descriptors"), "{message}")
        }
        other => panic!("{other:?}"),
    }

    // A request of another protocol version is refused, a ping answered.
    let stream = UnixStream::connect(&worker.socket).unwrap();
    let mut old = PingRequest::new(&worker.token);
    old.v = 0;
    proto::write_request(&stream, &Request::Ping(old), &[], soon()).unwrap();
    match proto::read_response(&stream, soon()).unwrap() {
        Response::Err { errno, .. } => assert_eq!(errno, libc::EPROTONOSUPPORT),
        other => panic!("{other:?}"),
    }
    let pong = ping_via(&worker.socket, &worker.token).unwrap();
    assert_eq!(pong.pid as u32, worker.child.id());
    assert_eq!(pong.active_children, 0);
    assert!(ping_via(&worker.socket, "not-the-token").is_err());

    // Still serving the right token.
    let mut child = spawn_via(&worker.socket, &worker.token, &sh("exit 3")).unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(3));

    shutdown_via(&worker.socket, &worker.token).unwrap();
    let mut process = worker.child;
    assert!(wait_until(Duration::from_secs(5), || process
        .try_wait()
        .unwrap()
        .is_some()));
    assert!(process.wait().unwrap().success());
    assert!(!worker.socket.exists(), "the worker removes its socket");
}

#[test]
fn the_least_loaded_worker_gets_the_next_child() {
    let (pool, _backend, _dir) = pool("load", 3);
    let mut sleeper = SpawnSpec::new("sleep");
    sleeper.arg("30");
    let mut children: Vec<_> = (0..3).map(|_| pool.spawn(&sleeper).unwrap()).collect();
    assert_eq!(pool.slot_loads(), vec![1, 1, 1]);
    children.extend((0..3).map(|_| pool.spawn(&sleeper).unwrap()));
    assert_eq!(pool.slot_loads(), vec![2, 2, 2]);

    let mut first = children.remove(0);
    // SAFETY: a signal to a child this test started.
    unsafe { libc::kill(first.pid() as i32, libc::SIGKILL) };
    first.wait().unwrap();
    let loads = pool.slot_loads();
    assert_eq!(loads.iter().sum::<usize>(), 5);
    assert_eq!(loads.iter().filter(|&&n| n == 1).count(), 1);
    // The emptier worker takes the next one.
    children.push(pool.spawn(&sleeper).unwrap());
    assert_eq!(pool.slot_loads(), vec![2, 2, 2]);

    for child in &children {
        // SAFETY: as above.
        unsafe { libc::kill(child.pid() as i32, libc::SIGKILL) };
    }
    for child in &mut children {
        child.wait().unwrap();
    }
    assert_eq!(pool.slot_loads(), vec![0, 0, 0]);
    // A handle dropped before its child ends releases its count too.
    let child = pool.spawn(&sleeper).unwrap();
    let pid = child.pid() as i32;
    drop(child);
    assert_eq!(pool.slot_loads().iter().sum::<usize>(), 0);
    // SAFETY: as above.
    unsafe { libc::kill(pid, libc::SIGKILL) };
}

#[test]
fn a_dead_worker_is_passed_over_and_restarted() {
    let (pool, backend, _dir) = pool("failover", 2);
    let labels = pool.labels();
    let dead = backend.worker_pid(&labels[0]).unwrap() as i32;
    // SAFETY: a signal to a worker this test's pool started.
    unsafe { libc::kill(dead, libc::SIGKILL) };
    let socket = pool.socket_dir().join("w0.sock");
    assert!(wait_until(Duration::from_secs(5), || UnixStream::connect(
        &socket
    )
    .is_err()));

    for _ in 0..4 {
        let mut child = pool.spawn(&sh("exit 5")).unwrap();
        assert_eq!(child.wait().unwrap().code(), Some(5));
    }
    // Restarted in the background.
    assert!(
        wait_until(Duration::from_secs(10), || pool.healthy_slots() == 2),
        "the dead worker was never restarted"
    );
    assert_ne!(backend.worker_pid(&labels[0]).unwrap() as i32, dead);
    let mut child = pool.spawn(&sh("exit 6")).unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(6));
}

#[test]
fn with_every_worker_dead_a_spawn_waits_for_a_restart() {
    let (pool, backend, _dir) = pool("alldead", 2);
    for label in pool.labels() {
        let pid = backend.worker_pid(&label).unwrap() as i32;
        // SAFETY: as above.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
    for i in 0..2 {
        let socket = pool.socket_dir().join(format!("w{i}.sock"));
        assert!(wait_until(Duration::from_secs(5), || UnixStream::connect(
            &socket
        )
        .is_err()));
    }
    let mut child = pool.spawn(&sh("exit 9")).unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(9));
}

#[test]
fn a_worker_whose_parent_dies_ends_its_children_and_exits() {
    let mut parent = Command::new("sleep").arg("1000").spawn().unwrap();
    let worker = raw_worker("orphan", parent.id() as i32);
    let mut sleeper = SpawnSpec::new("sleep");
    sleeper.arg("60").process_group(0);
    let mut child = spawn_via(&worker.socket, &worker.token, &sleeper).unwrap();
    let pid = child.pid() as i32;
    assert!(alive(pid));

    parent.kill().unwrap();
    parent.wait().unwrap();
    let started = Instant::now();
    let mut status = None;
    assert!(wait_until(Duration::from_secs(3), || {
        status = child.try_wait().unwrap();
        status.is_some()
    }));
    assert_eq!(status.unwrap().signal(), Some(libc::SIGTERM));
    assert!(started.elapsed() < Duration::from_secs(3));
    assert!(!alive(pid));
    let mut process = worker.child;
    assert!(
        wait_until(Duration::from_secs(3), || process
            .try_wait()
            .unwrap()
            .is_some()),
        "the worker outlived its parent"
    );
    assert!(process.wait().unwrap().success());
}

#[test]
fn a_dropped_exit_pipe_does_not_take_the_worker_down() {
    let (pool, backend, _dir) = pool("sigpipe", 1);
    let worker = backend.worker_pid(&pool.labels()[0]).unwrap() as i32;
    let mut child = pool.spawn(&sh("true")).unwrap();
    drop(child.take_exit_pipe().unwrap());
    assert!(child.try_wait().is_err());
    let pid = child.pid() as i32;
    drop(child);
    // The worker reaps it and writes to a pipe nobody reads.
    assert!(wait_until(Duration::from_secs(3), || !alive(pid)));
    std::thread::sleep(Duration::from_millis(100));
    assert!(alive(worker), "SIGPIPE killed the worker");
    let mut next = pool.spawn(&sh("exit 7")).unwrap();
    assert_eq!(next.wait().unwrap().code(), Some(7));
    assert_eq!(
        backend.worker_pid(&pool.labels()[0]).unwrap() as i32,
        worker
    );
}

#[test]
fn a_crashed_worker_ends_a_wait_with_an_error() {
    let (pool, backend, _dir) = pool("crash", 1);
    let worker = backend.worker_pid(&pool.labels()[0]).unwrap() as i32;
    let mut sleeper = SpawnSpec::new("sleep");
    sleeper.arg("30");
    let mut child = pool.spawn(&sleeper).unwrap();
    let pid = child.pid() as i32;
    // SAFETY: a signal to a worker this test's pool started.
    unsafe { libc::kill(worker, libc::SIGKILL) };
    let err = child.wait().unwrap_err();
    assert_eq!(err.kind(), std::io::ErrorKind::UnexpectedEof);
    assert_eq!(pool.slot_loads(), vec![0]);
    // SAFETY: the orphan this test started.
    unsafe { libc::kill(pid, libc::SIGKILL) };
}

#[test]
fn children_get_a_clean_signal_state_whatever_the_worker_inherited() {
    let worker = raw_worker_with("signals", std::process::id() as i32, true);

    // Statuses still arrive: an inherited SIGCHLD SIG_IGN would have the
    // kernel reap children before the worker could.
    let mut child = spawn_via(&worker.socket, &worker.token, &sh("exit 5")).unwrap();
    assert_eq!(wait_for(&mut child, Duration::from_secs(5)).code(), Some(5));

    // The child's mask is empty and nothing is ignored.
    if Path::new("/proc/self/status").exists() {
        let mut cat = SpawnSpec::new("cat");
        cat.arg("/proc/self/status").stdout(StdioSpec::Pipe);
        let mut child = spawn_via(&worker.socket, &worker.token, &cat).unwrap();
        let status = read_all(child.take_stdout());
        wait_for(&mut child, Duration::from_secs(5));
        let field = |name: &str| {
            let line = status.lines().find(|l| l.starts_with(name)).unwrap();
            u64::from_str_radix(line.split_whitespace().nth(1).unwrap(), 16).unwrap()
        };
        assert_eq!(field("SigBlk:"), 0, "the child inherited a signal mask");
        // The four the worker touches are back at their defaults (the
        // sandbox may ignore others, such as SIGHUP, for everyone).
        let ignored = field("SigIgn:");
        for sig in [libc::SIGPIPE, libc::SIGCHLD, libc::SIGTERM, libc::SIGINT] {
            assert_eq!(ignored & (1 << (sig - 1)), 0, "signal {sig} is ignored");
        }
    }

    // SIGTERM and SIGINT are delivered, and end the child by default.
    for (signal, name) in [(libc::SIGTERM, "TERM"), (libc::SIGINT, "INT")] {
        let mut child = spawn_via(
            &worker.socket,
            &worker.token,
            &sh(&format!("kill -{name} $$; sleep 5")),
        )
        .unwrap();
        assert_eq!(
            wait_for(&mut child, Duration::from_secs(4)).signal(),
            Some(signal)
        );
    }
    // And from outside.
    let mut child = spawn_via(&worker.socket, &worker.token, &sleeper()).unwrap();
    kill(child.pid(), libc::SIGTERM);
    assert_eq!(
        wait_for(&mut child, Duration::from_secs(4)).signal(),
        Some(libc::SIGTERM)
    );

    // The worker itself still stops on request.
    shutdown_via(&worker.socket, &worker.token).unwrap();
    let mut process = worker.child;
    assert!(wait_until(Duration::from_secs(5), || process
        .try_wait()
        .unwrap()
        .is_some()));
}

#[test]
fn children_get_the_configured_open_file_limit() {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: an out-parameter for the call.
    assert_eq!(
        unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) },
        0
    );
    let hard: u64 = limit.rlim_max;
    let soft: u64 = limit.rlim_cur;
    let want = hard.min(777);

    let data = dir("nofile");
    let mut set = config(&data.0, 1);
    set.nofile = Some(want);
    let pool = CoalitionPool::start_with_backend(set, Arc::new(DirectBackend::new())).unwrap();
    assert_eq!(pool.nofile(), Some(want));
    let mut spec = sh("ulimit -n");
    spec.stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&spec).unwrap();
    assert_eq!(read_all(child.take_stdout()).trim(), want.to_string());
    child.wait().unwrap();
    drop(pool);

    // Not set: this process's own.
    let data = dir("nofile-auto");
    let pool =
        CoalitionPool::start_with_backend(config(&data.0, 1), Arc::new(DirectBackend::new()))
            .unwrap();
    let mut child = pool.spawn(&spec).unwrap();
    let shown = read_all(child.take_stdout());
    child.wait().unwrap();
    if soft == libc::RLIM_INFINITY {
        assert_eq!(pool.nofile(), None);
    } else {
        assert_eq!(pool.nofile(), Some(soft));
        assert_eq!(shown.trim(), soft.to_string());
    }
}

#[test]
fn a_live_worker_marked_down_answers_a_ping_and_keeps_its_children() {
    let (pool, backend, _dir) = pool("heal", 1);
    let label = pool.labels()[0].clone();
    let worker = backend.worker_pid(&label).unwrap();
    let mut child = pool.spawn(&sleeper()).unwrap();

    pool.debug_mark_down(0);
    assert!(
        wait_until(Duration::from_secs(5), || pool.healthy_slots() == 1),
        "the worker was never put back"
    );
    assert_eq!(
        backend.worker_pid(&label),
        Some(worker),
        "the live worker was replaced"
    );
    assert_eq!(child.try_wait().unwrap(), None, "its child was ended");
    assert!(alive(child.pid() as i32));
    assert_eq!(pool.slot_failures(), vec![0]);
    let mut next = pool.spawn(&sh("exit 8")).unwrap();
    assert_eq!(next.wait().unwrap().code(), Some(8));

    kill(child.pid(), libc::SIGKILL);
    assert_eq!(child.wait().unwrap().signal(), Some(libc::SIGKILL));
}

#[test]
fn an_exit_pipe_keeps_its_child_counted_until_it_is_dropped() {
    let (pool, _backend, _dir) = pool("exitpipe", 1);
    let mut child = pool.spawn(&sleeper()).unwrap();
    let pid = child.pid();
    let mut pipe = child.take_exit_pipe().unwrap();
    assert!(child.take_exit_pipe().is_none());
    drop(child);
    assert_eq!(
        pool.slot_loads(),
        vec![1],
        "dropping the handle uncounted the child"
    );

    kill(pid, libc::SIGKILL);
    let mut bytes = [0u8; 4];
    pipe.read_exact(&mut bytes).unwrap();
    assert_eq!(decode_status(bytes).signal(), Some(libc::SIGKILL));
    assert_eq!(pool.slot_loads(), vec![1]);
    drop(pipe);
    assert_eq!(pool.slot_loads(), vec![0]);

    // Taken apart, the same.
    let child = pool.spawn(&sh("exit 2")).unwrap();
    let mut parts = child.into_parts();
    assert_eq!(pool.slot_loads(), vec![1]);
    let mut exit = parts.exit.take().unwrap();
    exit.read_exact(&mut bytes).unwrap();
    assert_eq!(decode_status(bytes).code(), Some(2));
    drop(exit);
    assert_eq!(pool.slot_loads(), vec![0]);
}

/// R-b: a child that has ended keeps its pid (a zombie, as under Tokio)
/// while its status is unread: the worker reports it without reaping and
/// reaps only once the exit pipe is closed.
#[test]
fn an_ended_childs_pid_stays_reserved_until_its_exit_pipe_closes() {
    let (pool, _backend, _dir) = pool("reserved", 1);
    let mut child = pool.spawn(&sh("exit 5")).unwrap();
    let pid = child.pid() as i32;
    let mut pipe = child.take_exit_pipe().unwrap();
    let mut bytes = [0u8; 4];
    pipe.read_exact(&mut bytes).unwrap();
    assert_eq!(decode_status(bytes).code(), Some(5));
    // Reported, and still the child's: not running, not reaped.
    std::thread::sleep(Duration::from_millis(200));
    assert!(!alive(pid));
    assert!(exists(pid), "reaped before its exit pipe closed");
    drop(pipe);
    assert!(
        wait_until(Duration::from_secs(3), || !exists(pid)),
        "never reaped once its exit pipe closed"
    );

    // Read through the handle, the same: reaped once the status is read.
    let mut child = pool.spawn(&sh("kill -9 $$")).unwrap();
    let pid = child.pid() as i32;
    assert_eq!(child.wait().unwrap().signal(), Some(libc::SIGKILL));
    assert!(wait_until(Duration::from_secs(3), || !exists(pid)));

    // A handle that holds its exit pipe and never reads it keeps the pid.
    let child = pool.spawn(&sh("exit 0")).unwrap();
    let pid = child.pid() as i32;
    assert!(wait_until(Duration::from_secs(3), || !alive(pid)));
    std::thread::sleep(Duration::from_millis(200));
    assert!(exists(pid), "reaped while its handle still held the pipe");
    assert_eq!(pool.slot_loads(), vec![1]);
    drop(child);
    assert!(wait_until(Duration::from_secs(3), || !exists(pid)));
    assert_eq!(pool.slot_loads(), vec![0]);
}

/// P1-1: a stopped child has not ended. Darwin's `waitid(WEXITED)` reports
/// a stopped child (`CLD_STOPPED`) all the same; the worker must never take
/// that for its end, however often it looks (on the stop's own `SIGCHLD`,
/// another child's end, a ping). Killed, it ends with that signal.
#[test]
fn a_stopped_child_is_not_reported_as_ended() {
    let worker = raw_worker("stopped", std::process::id() as i32);
    let mut stopped = spawn_via(&worker.socket, &worker.token, &sleeper()).unwrap();
    let pid = stopped.pid();
    // Should the test fail first, the stopped child is killed, not left.
    struct KillOnDrop(u32);
    impl Drop for KillOnDrop {
        fn drop(&mut self) {
            kill(self.0, libc::SIGKILL);
        }
    }
    let guard = KillOnDrop(pid);
    kill(pid, libc::SIGSTOP);
    // Let the stop land and the worker look at its `SIGCHLD`.
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(stopped.try_wait().unwrap(), None, "reported on its stop");

    // Another child ending makes the worker look at every child again.
    let mut other = spawn_via(&worker.socket, &worker.token, &sh("exit 4")).unwrap();
    assert_eq!(other.wait().unwrap().code(), Some(4));
    drop(other);
    let pong = ping_via(&worker.socket, &worker.token).unwrap();
    assert_eq!(pong.active_children, 1, "the stopped child is not counted");
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(
        stopped.try_wait().unwrap(),
        None,
        "reported after another child ended"
    );
    assert!(exists(pid as i32));

    kill(pid, libc::SIGKILL);
    // Killed: the guard must not signal the pid once it is reaped.
    std::mem::forget(guard);
    let status = wait_for(&mut stopped, Duration::from_secs(5));
    assert_eq!(status.signal(), Some(libc::SIGKILL));
    drop(stopped);
    assert!(wait_until(Duration::from_secs(3), || !exists(pid as i32)));

    shutdown_via(&worker.socket, &worker.token).unwrap();
    let mut process = worker.child;
    assert!(wait_until(Duration::from_secs(5), || process
        .try_wait()
        .unwrap()
        .is_some()));
}

/// A backend whose starts can be made to fail.
#[derive(Default)]
struct Flaky {
    inner: DirectBackend,
    fail: AtomicBool,
}

impl LaunchdBackend for Flaky {
    fn start(&self, launch: &WorkerLaunch) -> io::Result<()> {
        if self.fail.load(Ordering::Acquire) {
            return Err(io::Error::other("refused by the test"));
        }
        self.inner.start(launch)
    }

    fn stop(&self, label: &str) {
        self.inner.stop(label)
    }
}

#[test]
fn failed_restarts_back_off_and_spawns_fall_back_at_once() {
    let data = dir("backoff");
    let backend = Arc::new(Flaky::default());
    let mut set = config(&data.0, 1);
    // Margins wide enough for a loaded machine (or a throttled launchd
    // coalition): a 500 ms cooldown, doubling to 1 s.
    set.respawn_cooldown = Duration::from_millis(500);
    set.startup_timeout = Duration::from_secs(3);
    let pool = CoalitionPool::start_with_backend(set, backend.clone()).unwrap();
    let label = pool.labels()[0].clone();
    backend.fail.store(true, Ordering::Release);
    kill(backend.inner.worker_pid(&label).unwrap(), libc::SIGKILL);
    let socket = pool.socket_dir().join("w0.sock");
    assert!(wait_until(Duration::from_secs(5), || UnixStream::connect(
        &socket
    )
    .is_err()));

    // Down, and its first restart fails.
    let err = pool.spawn(&sh("true")).unwrap_err();
    assert!(matches!(err, PoolError::Unavailable(_)), "{err:?}");
    assert_eq!(pool.slot_failures(), vec![1]);

    // Within the cooldown: no restart, no wait.
    let started = Instant::now();
    assert!(matches!(
        pool.spawn(&sh("true")),
        Err(PoolError::Unavailable(_))
    ));
    assert!(
        started.elapsed() < Duration::from_millis(250),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(pool.slot_failures(), vec![1]);

    // Past it: another try, another failure, and twice the cooldown. A
    // restart behind a failure is not waited for: it fails in the
    // background.
    std::thread::sleep(Duration::from_millis(600));
    assert!(matches!(
        pool.spawn(&sh("true")),
        Err(PoolError::Unavailable(_))
    ));
    assert!(
        wait_until(Duration::from_secs(2), || pool.slot_failures() == vec![2]),
        "{:?}",
        pool.slot_failures()
    );
    std::thread::sleep(Duration::from_millis(350));
    let started = Instant::now();
    assert!(matches!(
        pool.spawn(&sh("true")),
        Err(PoolError::Unavailable(_))
    ));
    assert!(
        started.elapsed() < Duration::from_millis(250),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(
        pool.slot_failures(),
        vec![2],
        "restarted inside the doubled cooldown"
    );

    // Starts work again: the next restart after the cooldown comes up, in
    // the background (the spawn that set it off falls back at once).
    backend.fail.store(false, Ordering::Release);
    std::thread::sleep(Duration::from_millis(750));
    let _ = pool.spawn(&sh("true"));
    assert!(
        wait_until(Duration::from_secs(5), || pool.healthy_slots() == 1),
        "the worker never came back"
    );
    let mut child = pool.spawn(&sh("exit 4")).unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(4));
    assert_eq!(pool.slot_failures(), vec![0]);
}

/// A backend whose starts take a while and then fail, when told to.
#[derive(Default)]
struct Slow {
    inner: DirectBackend,
    fail_after_ms: std::sync::atomic::AtomicU64,
}

impl LaunchdBackend for Slow {
    fn start(&self, launch: &WorkerLaunch) -> io::Result<()> {
        let delay = self.fail_after_ms.load(Ordering::Acquire);
        if delay > 0 {
            std::thread::sleep(Duration::from_millis(delay));
            return Err(io::Error::other("slowly refused by the test"));
        }
        self.inner.start(launch)
    }

    fn stop(&self, label: &str) {
        self.inner.stop(label)
    }
}

/// A backend that counts its starts, each taking `stall` first, and
/// refuses them all as `Unsupported` when told to.
#[derive(Default)]
struct Counted {
    inner: DirectBackend,
    starts: AtomicU32,
    stall_ms: std::sync::atomic::AtomicU64,
    unsupported: AtomicBool,
}

impl LaunchdBackend for Counted {
    fn start(&self, launch: &WorkerLaunch) -> io::Result<()> {
        self.starts.fetch_add(1, Ordering::SeqCst);
        if self.unsupported.load(Ordering::Acquire) {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "no launchd domain (test)",
            ));
        }
        std::thread::sleep(Duration::from_millis(self.stall_ms.load(Ordering::Acquire)));
        self.inner.start(launch)
    }

    fn stop(&self, label: &str) {
        self.inner.stop(label)
    }
}

/// A launchd that cannot take workers at all is asked once, not once per
/// slot, and the pool is unavailable at once.
#[test]
fn a_launchd_that_cannot_take_workers_is_asked_once() {
    let data = dir("unsupported");
    let backend = Arc::new(Counted::default());
    backend.unsupported.store(true, Ordering::Release);
    let started = Instant::now();
    let err = CoalitionPool::start_with_backend(config(&data.0, 8), backend.clone()).unwrap_err();
    assert!(matches!(err, PoolError::Unavailable(_)), "{err:?}");
    assert_eq!(backend.starts.load(Ordering::SeqCst), 1);
    assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
}

/// Launches that stall stop at one overall deadline (twice the startup
/// time, at least 10 s): the slots not reached wait for the background
/// restarts, counted as failed, and the pool works with those that came up.
#[test]
fn stalled_launches_stop_at_one_deadline() {
    let data = dir("stalled");
    let backend = Arc::new(Counted::default());
    backend.stall_ms.store(3500, Ordering::Release);
    let mut set = config(&data.0, 6);
    set.startup_timeout = Duration::from_secs(3);
    set.respawn_cooldown = Duration::from_secs(60);
    let started = Instant::now();
    let pool = CoalitionPool::start_with_backend(set, backend.clone()).unwrap();
    let took = started.elapsed();
    // Starts at 0, 3.5 and 7 s; the fourth would begin past 10 s.
    assert_eq!(backend.starts.load(Ordering::SeqCst), 3);
    assert!(took < Duration::from_secs(16), "{took:?}");
    assert_eq!(pool.healthy_slots(), 3);
    assert_eq!(pool.slot_failures(), vec![0, 0, 0, 1, 1, 1]);
    // Their cooldown began: a spawn now does not restart them.
    backend.stall_ms.store(0, Ordering::Release);
    let mut child = pool.spawn(&sh("exit 8")).unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(8));
    assert_eq!(backend.starts.load(Ordering::SeqCst), 3);
}

/// R2: a spawn waits for a first restart, but not for one of a worker
/// already failing: that one is in backoff and unlikely to come up.
#[test]
fn spawns_do_not_wait_for_a_worker_that_keeps_failing_to_restart() {
    let data = dir("noawait");
    let backend = Arc::new(Slow::default());
    let mut set = config(&data.0, 1);
    set.respawn_cooldown = Duration::from_millis(100);
    set.startup_timeout = Duration::from_secs(5);
    let pool = CoalitionPool::start_with_backend(set, backend.clone()).unwrap();
    let label = pool.labels()[0].clone();
    backend.fail_after_ms.store(1500, Ordering::Release);
    kill(backend.inner.worker_pid(&label).unwrap(), libc::SIGKILL);
    let socket = pool.socket_dir().join("w0.sock");
    assert!(wait_until(Duration::from_secs(5), || UnixStream::connect(
        &socket
    )
    .is_err()));

    // The first restart (no failures yet) is waited for, and fails.
    let started = Instant::now();
    assert!(matches!(
        pool.spawn(&sh("true")),
        Err(PoolError::Unavailable(_))
    ));
    assert!(started.elapsed() >= Duration::from_millis(1000), "{:?}", started.elapsed());
    assert!(wait_until(Duration::from_secs(2), || pool.slot_failures() == vec![1]));

    // Past the cooldown another slow restart starts, behind a failure:
    // the spawn falls back without waiting the restart out.
    std::thread::sleep(Duration::from_millis(250));
    let started = Instant::now();
    assert!(matches!(
        pool.spawn(&sh("true")),
        Err(PoolError::Unavailable(_))
    ));
    assert!(
        started.elapsed() < Duration::from_millis(500),
        "waited {:?} for a restart in backoff",
        started.elapsed()
    );
    assert!(wait_until(Duration::from_secs(4), || pool.slot_failures() == vec![2]));
}

/// R1: a group's other members get the whole stop grace, even when the
/// leader leaves at once on `SIGTERM`.
#[test]
fn group_members_get_the_full_grace_after_their_leader_goes() {
    let (pool, _backend, data) = pool("grace", 1);
    let flushed = data.0.join("flushed");
    let script = format!(
        r#"trap 'exit 0' TERM; (trap 'sleep 0.3; echo done > "{}"; exit 0' TERM; while :; do sleep 0.05; done) & echo $!; wait"#,
        flushed.display()
    );
    let mut spec = sh(&script);
    spec.process_group(0).stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&spec).unwrap();
    let mut line = String::new();
    BufReader::new(child.take_stdout().unwrap())
        .read_line(&mut line)
        .unwrap();
    let member: i32 = line.trim().parse().unwrap();
    // Let the member set its trap before the stop.
    std::thread::sleep(Duration::from_millis(300));
    assert!(alive(member));

    pool.shutdown();
    assert_eq!(child.wait().unwrap().code(), Some(0));
    assert!(
        wait_until(Duration::from_secs(3), || !alive(member)),
        "the member outlived the pool"
    );
    assert_eq!(
        fs::read_to_string(&flushed).unwrap_or_default().trim(),
        "done",
        "the member was killed before its grace ran out"
    );
}

/// A worker by hand that answers every request with `response`.
fn answering(name: &str, response: Response) -> (Dir, PathBuf, std::thread::JoinHandle<()>) {
    let data = dir(name);
    let private = data.0.join("s");
    proto::ensure_private_dir(&private).unwrap();
    let socket = private.join("w.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        proto::prepare_stream(&stream).unwrap();
        let _got = proto::read_request(&stream, soon()).unwrap();
        proto::write_response(&stream, &response, soon()).unwrap();
    });
    (data, socket, server)
}

/// R3: a success in another protocol may have started the child: never
/// safe to try another worker. An error in another protocol is.
#[test]
fn cross_version_answers_to_a_spawn_are_uncertain_unless_errors() {
    for response in [
        Response::Ok { v: 0, pid: 4242 },
        Response::Pong {
            v: 9,
            pid: 4242,
            active_children: 0,
        },
    ] {
        let (_dir, socket, server) = answering("xver", response.clone());
        let err = spawn_via(&socket, "any", &sh("true")).unwrap_err();
        assert!(matches!(err, PoolError::Uncertain(_)), "{response:?}: {err:?}");
        assert!(!err.should_fall_back());
        server.join().unwrap();
    }
    let (_dir, socket, server) = answering(
        "xvererr",
        Response::Err {
            v: 0,
            errno: libc::EIO,
            message: "old".into(),
        },
    );
    let err = spawn_via(&socket, "any", &sh("true")).unwrap_err();
    assert!(matches!(err, PoolError::Unavailable(_)), "{err:?}");
    assert!(err.should_fall_back());
    server.join().unwrap();
}

/// R-a: a worker that answers pid 0 or 1 is never believed: as a group,
/// either would reach far beyond the child.
#[test]
fn a_spawn_answered_with_pid_0_or_1_is_refused() {
    for pid in [0, 1] {
        let (_dir, socket, server) = answering("pid01", Response::ok(pid));
        let err = spawn_via(&socket, "any", &sh("true")).unwrap_err();
        assert!(matches!(err, PoolError::Uncertain(_)), "pid {pid}: {err:?}");
        assert!(err.to_string().contains(&format!("pid {pid}")), "{err}");
        server.join().unwrap();
    }
}

/// M4: a request the worker could not read, however it failed, is
/// answered `EPROTO` (so the node falls back), never as a spawn's failure.
#[test]
fn every_unreadable_request_is_answered_eproto() {
    let worker = raw_worker("eproto-real", std::process::id() as i32);
    // Oversized.
    let stream = UnixStream::connect(&worker.socket).unwrap();
    (&stream)
        .write_all(&((proto::MAX_FRAME_BYTES as u32) + 1).to_be_bytes())
        .unwrap();
    match proto::read_response(&stream, soon()).unwrap() {
        Response::Err { errno, .. } => assert_eq!(errno, libc::EPROTO),
        other => panic!("{other:?}"),
    }
    // Not JSON.
    let stream = UnixStream::connect(&worker.socket).unwrap();
    let junk = b"not a request";
    (&stream).write_all(&(junk.len() as u32).to_be_bytes()).unwrap();
    (&stream).write_all(junk).unwrap();
    match proto::read_response(&stream, soon()).unwrap() {
        Response::Err { errno, .. } => assert_eq!(errno, libc::EPROTO),
        other => panic!("{other:?}"),
    }
    // Still serving.
    let mut child = spawn_via(&worker.socket, &worker.token, &sh("exit 1")).unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(1));
    shutdown_via(&worker.socket, &worker.token).unwrap();
    let mut process = worker.child;
    assert!(wait_until(Duration::from_secs(5), || process
        .try_wait()
        .unwrap()
        .is_some()));
}

/// R4: a worker that could not read the request (`EPROTO`) started
/// nothing: safe to fall back.
#[test]
fn an_unreadable_request_is_refused_outright() {
    let (_dir, socket, server) =
        answering("eproto", Response::err(libc::EPROTO, "a frame read short"));
    let err = spawn_via(&socket, "any", &sh("true")).unwrap_err();
    assert!(matches!(err, PoolError::Unavailable(_)), "{err:?}");
    assert!(err.should_fall_back());
    server.join().unwrap();
}

#[test]
fn group_members_that_ignore_sigterm_are_killed_after_their_leader_goes() {
    let (pool, _backend, _dir) = pool("killgroup", 1);
    let mut spec = sh(r#"trap 'exit 0' TERM; (trap '' TERM; exec sleep 60) & echo $!; wait"#);
    spec.process_group(0).stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&spec).unwrap();
    let mut line = String::new();
    BufReader::new(child.take_stdout().unwrap())
        .read_line(&mut line)
        .unwrap();
    let stubborn: i32 = line.trim().parse().unwrap();
    // Let the member set its trap before the stop.
    std::thread::sleep(Duration::from_millis(300));
    assert!(alive(stubborn));

    pool.shutdown();
    // The leader took its trap and left on SIGTERM...
    assert_eq!(child.wait().unwrap().code(), Some(0));
    // ...and the member that ignored it was killed all the same.
    assert!(
        wait_until(Duration::from_secs(3), || !alive(stubborn)),
        "a TERM-proof group member outlived the pool"
    );
}

#[test]
fn many_threads_spawn_at_once() {
    let (pool, _backend, _dir) = pool("concurrent", 3);
    std::thread::scope(|scope| {
        for t in 0..8 {
            let pool = &pool;
            scope.spawn(move || {
                for i in 0..5 {
                    let code = (t * 10 + i) % 120;
                    let mut child = pool.spawn(&sh(&format!("exit {code}"))).unwrap();
                    assert_eq!(child.wait().unwrap().code(), Some(code));
                }
            });
        }
    });
    assert_eq!(pool.slot_loads(), vec![0, 0, 0]);
    assert_eq!(pool.healthy_slots(), 3);
}

#[test]
fn a_worker_that_takes_a_request_and_never_answers_is_uncertain() {
    let data = dir("uncertain");
    let private = data.0.join("s");
    proto::ensure_private_dir(&private).unwrap();
    let socket = private.join("w.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        proto::prepare_stream(&stream).unwrap();
        // Takes the request (and its descriptors), then goes.
        let got = proto::read_request(&stream, soon()).unwrap();
        assert!(matches!(got, Some((Request::Spawn(_), ref fds)) if fds.len() == 4));
    });
    let err = spawn_via(&socket, "any", &sh("true")).unwrap_err();
    assert!(matches!(err, PoolError::Uncertain(_)), "{err:?}");
    assert!(!err.should_fall_back());
    server.join().unwrap();
}

#[test]
fn bytes_that_are_not_utf8_reach_the_child_whole() {
    let (pool, _backend, _dir) = pool("bytes", 1);
    let arg = OsString::from_vec(vec![b'a', 0xff, b'b']);
    let value = OsString::from_vec(vec![0xfe, b'z']);
    let mut spec = sh(r#"printf '%s|%s' "$1" "$X""#);
    spec.arg("sh")
        .arg(&arg)
        .env("X", &value)
        .stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&spec).unwrap();
    let mut out = Vec::new();
    child.take_stdout().unwrap().read_to_end(&mut out).unwrap();
    assert!(child.wait().unwrap().success());
    assert_eq!(out, b"a\xffb|\xfez");
}

/// Boots out every label it holds when dropped, even when an assertion
/// failed first.
#[cfg(target_os = "macos")]
struct BootOut(Vec<String>);

#[cfg(target_os = "macos")]
impl Drop for BootOut {
    fn drop(&mut self) {
        let launchd = pill_coalition::RealLaunchd::new();
        for label in &self.0 {
            launchd.stop(label);
        }
    }
}

/// The real thing: workers as LaunchAgents of their own. Skipped where
/// there is no `gui/<uid>` domain (SSH without a login session, CI).
#[cfg(target_os = "macos")]
#[test]
fn launchd_workers_spawn_children() {
    use pill_coalition::RealLaunchd;
    if !RealLaunchd::available() {
        eprintln!("skipped: no gui/<uid> launchd domain");
        return;
    }
    let data = dir("launchd");
    let mut set = config(&data.0, 2);
    set.log = Some(data.0.join("coalition.log"));
    set.nofile = Some(4096);
    let labels = (0..2)
        .map(|slot| pill_coalition::label_for(&data.0, slot))
        .collect();
    let _bootout = BootOut(labels);
    let pool = CoalitionPool::start_with_backend(set, Arc::new(RealLaunchd::new())).unwrap();
    assert_eq!(pool.healthy_slots(), 2);

    // Away from the worktree's volume: the child runs under the worker's
    // own privacy grants.
    let mut spec = sh(r#"echo from-launchd; ulimit -n; exit 4"#);
    spec.current_dir("/tmp").stdout(StdioSpec::Pipe);
    let mut child = pool.spawn(&spec).unwrap();
    let out = read_all(child.take_stdout());
    let mut lines = out.lines();
    assert_eq!(lines.next(), Some("from-launchd"));
    let nofile: u64 = lines.next().unwrap().trim().parse().unwrap();
    assert!(nofile >= 4096, "ulimit -n is {nofile}");
    assert_eq!(child.wait().unwrap().code(), Some(4));

    // Signals reach launchd-spawned children too.
    let mut term = sh("kill -TERM $$; sleep 5");
    term.current_dir("/tmp");
    let mut child = pool.spawn(&term).unwrap();
    assert_eq!(
        wait_for(&mut child, Duration::from_secs(4)).signal(),
        Some(libc::SIGTERM)
    );

    let labels = pool.labels();
    pool.shutdown();
    for label in labels {
        let loaded = Command::new("/bin/launchctl")
            .args(["print", &format!("{}/{label}", RealLaunchd::domain())])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(!loaded.success(), "{label} is still loaded after shutdown");
    }
}
