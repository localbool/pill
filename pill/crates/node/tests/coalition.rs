//! The coalition pool end to end: `pill-node coalition-worker` workers
//! (started directly, as there is no launchd here), the node's spawn hook,
//! and the engine's harness `Command` spawning through them.

#![cfg(unix)]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use pill_coalition::DirectBackend;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use zeron_harness::process::{Command, Stdio};

/// A short folder of its own (worker sockets have a short path limit).
struct Dir(PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn parent_of(pid: u32) -> u32 {
    let out = std::process::Command::new("ps").args(["-o", "ppid=", "-p", &pid.to_string()]).output().unwrap();
    String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
}

/// What this test binary is started again as, for a thread's processes: a
/// harness that runs a command, or that command. (Not `sh` and `sleep`:
/// macOS shows no environment of its own programs, so no mark.)
const STAND_IN: &str = "PILL_COALITION_TEST_STAND_IN";

fn stand_in(role: &str) -> std::process::Command {
    let mut command = std::process::Command::new(std::env::current_exe().unwrap());
    command.args(["--exact", "runs_as_a_stand_in"]).env(STAND_IN, role);
    command
}

/// No test of its own: what [`stand_in`] runs.
#[test]
fn runs_as_a_stand_in() {
    match std::env::var(STAND_IN).as_deref() {
        Ok("harness") => {
            let _ = stand_in("command").status();
        }
        Ok("command") => std::thread::sleep(Duration::from_secs(60)),
        _ => {}
    }
}

/// A harness a worker started is the node's own, as one started directly
/// is: a Stop and a crash's clearing up find the command it runs, not it.
async fn a_pooled_harness_is_told_from_what_its_turn_started(workers: &[u32]) {
    use pill_node::process::{self, THREAD};
    let thread = format!("a-thread-{}", std::process::id());
    let started = stand_in("harness");
    let mut command = Command::new(started.get_program());
    command.args(started.get_args()).env(STAND_IN, "harness").env(THREAD, &thread).process_group(0).kill_on_drop(true);
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut harness = command.spawn().unwrap();
    let pid = harness.id().unwrap();
    assert!(workers.contains(&parent_of(pid)), "the harness was not started by a worker");
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    let mut found = Vec::new();
    while found.len() < 2 && std::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
        found = process::of_thread(&thread);
    }
    let (pid, node) = (pid as i32, std::process::id() as i32);
    assert_eq!(found.len(), 2, "{found:?}");
    let ran = found.iter().find(|process| process.pid != pid).unwrap();
    assert_eq!(ran.parent, Some(pid));
    assert_eq!(found.iter().find(|process| process.pid == pid).unwrap().parent, Some(node), "{found:?}");
    // Both as new as the turn, as when the thread starts cold.
    let left: Vec<i32> = process::left_by_turn(&found, node, 0, None, &[]).iter().map(|process| process.pid).collect();
    assert_eq!(left, [ran.pid], "a Stop ends the command and leaves the harness");
    let chain = process::lineage();
    let orphans = process::crash_orphans(&found, chain[0], &chain[1..], 0, u64::MAX, process::alive);
    assert!(orphans.is_empty(), "a live harness of the node's is no orphan: {orphans:?}");
    process::end(&[ran.pid], Duration::from_secs(2));
    let status = tokio::time::timeout(Duration::from_secs(10), harness.wait()).await.unwrap().unwrap();
    assert!(status.success(), "the harness outlives the command it ran: {status:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn harness_commands_spawn_through_pill_node_coalition_workers() {
    let data = Dir(PathBuf::from(format!("/tmp/pnc-{}", std::process::id())));
    let _ = std::fs::remove_dir_all(&data.0);
    std::fs::create_dir_all(&data.0).unwrap();
    let exe = PathBuf::from(env!("CARGO_BIN_EXE_pill-node"));
    let mut config = pill_node::coalition::config(&data.0, exe, 2, 0);
    config.startup_timeout = Duration::from_secs(20);
    let backend = Arc::new(DirectBackend::new());
    let handle = pill_node::coalition::start_with_backend(config, backend.clone());
    assert!(handle.is_active(), "the pool did not start");
    let pool = handle.pool().unwrap();
    assert_eq!(pool.healthy_slots(), 2);
    let workers: Vec<u32> = pool.labels().iter().map(|label| backend.worker_pid(label).unwrap()).collect();
    for worker in &workers {
        // The workers are this binary's `coalition-worker`, one thread each.
        let out = std::process::Command::new("ps").args(["-o", "args=", "-p", &worker.to_string()]).output().unwrap();
        let args = String::from_utf8_lossy(&out.stdout);
        assert!(args.contains("pill-node") && args.contains(pill_node::coalition::WORKER_ARG), "{args}");
        if let Ok(status) = std::fs::read_to_string(format!("/proc/{worker}/status")) {
            assert!(status.lines().any(|line| line == "Threads:\t1"), "a worker runs more than one thread");
        }
    }

    // An agent as a harness starts one: its own group, piped, with its
    // environment changes.
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", r#"echo "$PPID"; read line; echo "got:$line:$ZERON_COALITION_TEST"; exit 3"#])
        .env("ZERON_COALITION_TEST", "carried")
        .process_group(0)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command.spawn().unwrap();
    let pid = child.id().unwrap();
    assert_eq!(pool.slot_loads().iter().sum::<usize>(), 1);
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    stdout.read_line(&mut line).await.unwrap();
    let parent: u32 = line.trim().parse().unwrap();
    assert!(workers.contains(&parent), "the agent's parent is {parent}, not a worker of {workers:?}");
    assert_ne!(parent, std::process::id());
    // SAFETY: reads a process's group.
    assert_eq!(unsafe { libc::getpgid(pid as i32) }, pid as i32);
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"hello\n").await.unwrap();
    drop(stdin);
    line.clear();
    stdout.read_line(&mut line).await.unwrap();
    assert_eq!(line.trim(), "got:hello:carried");
    let status = tokio::time::timeout(Duration::from_secs(10), child.wait()).await.unwrap().unwrap();
    assert_eq!(status.code(), Some(3));
    assert_eq!(child.id(), None);
    assert_eq!(pool.slot_loads().iter().sum::<usize>(), 0, "the worker still counts a reaped agent");

    // Output and kill through the pool.
    let output = Command::new("/bin/sh").args(["-c", "echo out; echo err >&2"]).output().await.unwrap();
    assert!(output.status.success());
    assert_eq!(String::from_utf8_lossy(&output.stdout), "out\n");
    assert_eq!(String::from_utf8_lossy(&output.stderr), "err\n");
    let mut sleeper = Command::new("sleep");
    sleeper.arg("30");
    let mut child = sleeper.spawn().unwrap();
    assert!(workers.contains(&parent_of(child.id().unwrap())));
    child.kill().await.unwrap();
    assert_eq!(std::os::unix::process::ExitStatusExt::signal(&child.try_wait().unwrap().unwrap()), Some(libc::SIGKILL));

    a_pooled_harness_is_told_from_what_its_turn_started(&workers).await;

    // A program that cannot start fails as a direct spawn would, and is
    // never tried again directly.
    let err = Command::new("/nonexistent/zeron-coalition-test").spawn().unwrap_err();
    assert_eq!(err.kind(), std::io::ErrorKind::NotFound, "{err}");

    // Shut down: spawns go direct again.
    handle.shutdown();
    let mut child = Command::new("sleep").arg("30").kill_on_drop(true).spawn().unwrap();
    assert_eq!(parent_of(child.id().unwrap()), std::process::id());
    child.kill().await.unwrap();
}
