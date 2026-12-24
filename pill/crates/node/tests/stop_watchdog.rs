//! DUR-1: a node whose stop hangs (an engine that never ends its sessions,
//! a checkpoint of gigabytes, a VM that never sleeps) still ends within the
//! stop's deadline, so its supervisor starts it again, on the binary an
//! update swapped in. Exactly one of `main` and the watchdog ends it.
//!
//! The stuck node is played by this test binary run again as a process of
//! its own ([`stuck_stop`]): it turns the watchdog on as `main` does, is
//! told to stop, and then hangs (in its stop, or past it) with every thread
//! of its async runtime held. The tests wait for that process to end by
//! itself, and read its code.

use std::io::Write;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use pill_node::stop_watchdog::{self, HARD_EXIT, LAST_RESORT, Owner};

/// Set on the copy of this binary that plays the stuck node: its data folder.
const ROLE: &str = "PILL_TEST_STUCK_STOP";
/// How the stuck node goes on ([`Mode`]).
const MODE: &str = "PILL_TEST_STUCK_MODE";

/// The deadline the stuck node's watchdog is given.
const DEADLINE: Duration = Duration::from_millis(500);

/// What the stuck node's `main` says once it found the watchdog had the
/// exit and parked (mode `main-late`).
const MAIN_PARKED: &str = "stuck node: main came after the watchdog and parks";

/// Not a test of its own: the stuck node, which the tests below start.
/// Does nothing unless [`ROLE`] is set.
#[test]
fn stuck_stop() {
    let Some(data) = std::env::var_os(ROLE) else { return };
    let mode = std::env::var(MODE).unwrap_or_default();
    // `main-late`: standard error held from before the watchdog is armed,
    // so the watchdog, once it has claimed the exit, waits at the first
    // thing it says (its summary) and the process cannot end before
    // `main` gets to its own end, however loaded the machine.
    let stderr_held = (mode == "main-late").then(|| std::io::stderr().lock());
    stop_watchdog::enable(data.into(), DEADLINE);
    stop_watchdog::arm("the node is restarting on version 9.9.9");
    assert!(stop_watchdog::armed());
    match mode.as_str() {
        // `main`'s stop over in time, its own way out then hanging (an
        // `atexit` handler, a runtime that never lets go).
        "main-clean" => {
            assert!(stop_watchdog::claim_exit_for_main());
            hang();
        }
        "main-restart" => {
            assert!(stop_watchdog::claim_exit_for_main());
            stop_watchdog::mark_restart_taken();
            hang();
        }
        // `main` gets to its end after the watchdog claimed it: it parks,
        // and never ends the process itself (no clean `0` under a restart).
        // It waits for the watchdog's claim itself, never a guess of when.
        "main-late" => {
            let mut stderr = stderr_held.expect("standard error held");
            let waited = Instant::now();
            while stop_watchdog::exit_owner() != Owner::Watchdog {
                assert!(waited.elapsed() < Duration::from_secs(20), "the watchdog never claimed the exit");
                std::thread::sleep(Duration::from_millis(5));
            }
            if stop_watchdog::claim_exit_for_main() {
                std::process::exit(0);
            }
            let _ = writeln!(stderr, "{MAIN_PARKED}");
            let _ = stderr.flush();
            // Let go: the watchdog says why and ends the process its way.
            drop(stderr);
            loop {
                std::thread::park();
            }
        }
        // Stuck in the stop itself, on the runtime's one thread.
        _ => {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            rt.block_on(async {
                // A stage bounded on the runtime: its bound never fires,
                // since the runtime's one thread is held below.
                stop_watchdog::bounded("engine", Duration::from_millis(50), async {
                    hang();
                })
                .await;
            });
        }
    }
    unreachable!("a stuck stop never gets here");
}

fn hang() -> ! {
    loop {
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// Run the stuck node in `mode`: its exit code, how long it took, and what
/// it said on standard error.
fn run_stuck(mode: &str) -> (Option<i32>, Duration, String) {
    let data = std::env::temp_dir().join(format!("pill-stuck-stop-{}-{mode}", std::process::id()));
    std::fs::create_dir_all(&data).unwrap();
    let began = Instant::now();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "stuck_stop", "--nocapture", "--test-threads=1"])
        .env(ROLE, &data)
        .env(MODE, mode)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if began.elapsed() > Duration::from_secs(30) {
            let _ = child.kill();
            panic!("the stuck node ({mode}) was never ended");
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let took = began.elapsed();
    let mut said = String::new();
    std::io::Read::read_to_string(child.stderr.as_mut().unwrap(), &mut said).unwrap();
    let _ = std::fs::remove_dir_all(&data);
    (status.code(), took, said)
}

#[test]
fn a_stuck_stop_ends_the_process_within_its_deadline() {
    let (code, took, said) = run_stuck("stuck");
    assert_eq!(code, Some(HARD_EXIT), "no restart was asked: a failure's code, for its supervisor to start it ({said})");
    assert!(took >= DEADLINE, "ended at {took:?}, before its deadline");
    assert!(took < DEADLINE + Duration::from_secs(4), "ended {took:?} after it began: never long past its deadline");
    assert!(said.contains("the stop did not end in time"), "it says why it was ended: {said}");
    assert!(said.contains("stage: engine"), "it names the stage it hung in: {said}");
}

/// DUR-1 (Review 1 P2-1): `main` owns the exit of a clean stop whose own
/// end hangs: the watchdog never ends it as a failure, only cuts it, clean,
/// after its last resort.
#[test]
fn main_owning_a_clean_stops_exit_is_ended_clean_at_the_last_resort() {
    let (code, took, said) = run_stuck("main-clean");
    assert_eq!(code, Some(0), "{said}");
    assert!(took >= DEADLINE + LAST_RESORT, "ended at {took:?}: only after the last resort");
    assert!(took < DEADLINE + LAST_RESORT + Duration::from_secs(4), "ended at {took:?}");
    assert!(said.contains("ending the process itself"), "{said}");
    assert!(!said.contains("the stop did not end in time"), "the watchdog did not take the exit: {said}");
}

/// `main` owns the exit and took a restart: a last resort ends it with a
/// failure's code, so its supervisor starts the new binary.
#[test]
fn main_owning_a_restarts_exit_is_ended_as_a_failure_at_the_last_resort() {
    let (code, took, said) = run_stuck("main-restart");
    assert_eq!(code, Some(HARD_EXIT), "{said}");
    assert!(took >= DEADLINE + LAST_RESORT, "ended at {took:?}");
}

/// The watchdog claimed the exit first: `main`, reaching its own end
/// after, parks, and the process ends the watchdog's way, never clean.
/// DUR-1 (Review 2 Minor 1): `main` waits until the watchdog owns the exit
/// before it claims (no guessed sleep), and the watchdog cannot end the
/// process before `main` has parked: its parking is always what is tested.
#[test]
fn main_coming_after_the_watchdog_never_exits_clean_under_it() {
    let (code, took, said) = run_stuck("main-late");
    assert_eq!(code, Some(HARD_EXIT), "{said}");
    assert!(took >= DEADLINE, "ended at {took:?}, before its deadline");
    assert!(took < DEADLINE + LAST_RESORT, "the watchdog's way, never its last resort: {took:?}");
    let parked = said.find(MAIN_PARKED).unwrap_or_else(|| panic!("main never parked: {said}"));
    let ended = said.find("the stop did not end in time").unwrap_or_else(|| panic!("the watchdog never said why: {said}"));
    assert!(parked < ended, "main parked before the watchdog ended the process: {said}");
}
