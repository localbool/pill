//! Routines' scripts on a node: one-shot gates and script actions, and
//! supervised watchers, run by the node's `RoutineSupervisor` directly
//! (short timings), and once end to end against the stand-in hub.

mod common;

use std::collections::BTreeMap;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::{Scratch, alive};
use pill_node::routines::{self, Emit, RoutineConfig, RoutineSupervisor, REDACTED};
use pill_proto::wire::{
    HubFrame, NodeFrame, RoutineScriptCancel, RoutineScriptResultFrame, RoutineScriptRun, RoutineScriptStage, RoutineWatchEventFrame, RoutineWatchSpec,
    RoutineWatchStateFrame, RoutineWatchSync, CAP_ROUTINE_SCRIPTS,
};
use pill_proto::{GateEvaluation, GateMode, IdGen, NodeId, RoutineId, RoutineScript, RoutineWatchReport, RunId, TypedId, ROUTINE_PAYLOAD_MAX};

const SOON: Duration = Duration::from_secs(20);

// --- helpers -----------------------------------------------------------------

fn id<T: TypedId>() -> T {
    IdGen::new().id(common::now_ms())
}

/// Every frame the supervisor said, with when it came.
#[derive(Clone, Default)]
struct Frames(Arc<Mutex<Vec<(Instant, NodeFrame)>>>);

impl Frames {
    fn emit(&self) -> Emit {
        let me = self.clone();
        Arc::new(move |frame| me.0.lock().unwrap().push((Instant::now(), frame)))
    }

    fn all(&self) -> Vec<NodeFrame> {
        self.0.lock().unwrap().iter().map(|(_, f)| f.clone()).collect()
    }

    fn timed(&self) -> Vec<(Instant, NodeFrame)> {
        self.0.lock().unwrap().clone()
    }

    async fn wait<T>(&self, what: &str, limit: Duration, mut read: impl FnMut(&[NodeFrame]) -> Option<T>) -> T {
        let by = Instant::now() + limit;
        loop {
            if let Some(found) = read(&self.all()) {
                return found;
            }
            assert!(Instant::now() < by, "waited {limit:?} for {what}; frames: {:#?}", self.all());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    async fn result(&self, run: &RunId) -> RoutineScriptResultFrame {
        self.wait("a script's result", SOON, |frames| {
            frames.iter().find_map(|f| match f {
                NodeFrame::RoutineScriptResult(r) if &r.run == run => Some(r.clone()),
                _ => None,
            })
        })
        .await
    }

    fn results(&self, run: &RunId) -> usize {
        self.all().iter().filter(|f| matches!(f, NodeFrame::RoutineScriptResult(r) if &r.run == run)).count()
    }

    fn states(&self, routine: &RoutineId) -> Vec<RoutineWatchStateFrame> {
        self.all()
            .into_iter()
            .filter_map(|f| match f {
                NodeFrame::RoutineWatchState(s) if &s.routine == routine => Some(s),
                _ => None,
            })
            .collect()
    }

    fn events(&self, routine: &RoutineId) -> Vec<RoutineWatchEventFrame> {
        self.all()
            .into_iter()
            .filter_map(|f| match f {
                NodeFrame::RoutineWatchEvent(e) if &e.routine == routine => Some(e),
                _ => None,
            })
            .collect()
    }

    /// The pid of the routine's watcher's `n`th run (from 1).
    async fn running_pid(&self, routine: &RoutineId, n: usize) -> u32 {
        self.wait("a watcher running", SOON, |_| {
            let running: Vec<u32> = self.states(routine).iter().filter(|s| matches!(s.report, RoutineWatchReport::Running { .. })).filter_map(|s| s.pid).collect();
            running.get(n - 1).copied()
        })
        .await
    }

    fn failures(&self, routine: &RoutineId) -> Vec<String> {
        self.states(routine)
            .into_iter()
            .filter_map(|s| match s.report {
                RoutineWatchReport::Failed { error, .. } => Some(error),
                _ => None,
            })
            .collect()
    }

    fn json(&self) -> String {
        self.all().iter().map(|f| serde_json::to_string(f).unwrap()).collect::<Vec<_>>().join("\n")
    }
}

fn fast() -> RoutineConfig {
    RoutineConfig {
        grace: Duration::from_millis(300),
        stable_after: Duration::from_secs(60),
        crash_failures: 5,
        crash_window: Duration::from_secs(300),
        backoff: Arc::new(|attempt| Duration::from_millis(50 * attempt as u64)),
        debounce_min: Duration::from_millis(100),
        timeout_min: Duration::from_millis(200),
        pipe_grace: Duration::from_millis(300),
        ..RoutineConfig::default()
    }
}

fn supervisor(scratch: &Scratch, config: RoutineConfig) -> RoutineSupervisor {
    RoutineSupervisor::with_config(&scratch.dir, id::<NodeId>(), config)
}

fn bash(content: &str) -> RoutineScript {
    RoutineScript::Inline { interpreter: "bash".into(), content: content.into() }
}

fn order(stage: RoutineScriptStage, script: RoutineScript) -> RoutineScriptRun {
    RoutineScriptRun {
        run: id(),
        routine: id(),
        stage,
        content_sha256: script.content_sha256(),
        script,
        timeout_ms: 10_000,
        given: None,
        env: BTreeMap::new(),
        integration: None,
    }
}

fn gate(mode: GateMode, script: RoutineScript) -> RoutineScriptRun {
    order(RoutineScriptStage::Gate { mode }, script)
}

fn watch_spec(script: RoutineScript) -> RoutineWatchSpec {
    RoutineWatchSpec {
        routine: id(),
        content_sha256: script.content_sha256(),
        script,
        fingerprint: "fp-1".into(),
        debounce_ms: 1_000,
        coalesce: true,
        env: BTreeMap::new(),
        restart_nonce: 0,
        integration: None,
    }
}

async fn run(sup: &RoutineSupervisor, frames: &Frames, order: RoutineScriptRun) -> RoutineScriptResultFrame {
    let run = order.run.clone();
    sup.run(order, frames.emit());
    frames.result(&run).await
}

/// Waits for a process to be gone.
async fn dies(pid: u32, what: &str) {
    let by = Instant::now() + Duration::from_secs(10);
    while alive(pid) {
        assert!(Instant::now() < by, "{what} ({pid}) is still alive");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

fn pids_in(text: &str) -> Vec<u32> {
    text.split_whitespace().filter_map(|w| w.parse().ok()).collect()
}

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    std::fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
}

/// Reads pids a script wrote to a file, once there are `n`.
async fn pids_from(file: &Path, n: usize) -> Vec<u32> {
    let by = Instant::now() + SOON;
    loop {
        let pids = pids_in(&std::fs::read_to_string(file).unwrap_or_default());
        if pids.len() >= n {
            return pids;
        }
        assert!(Instant::now() < by, "{} never held {n} pids", file.display());
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

// --- the folders ---------------------------------------------------------------

#[cfg(unix)]
#[test]
fn an_inline_script_is_written_private_checked_and_refused_when_changed() {
    let scratch = Scratch::new("routine-files");
    let root = scratch.dir.join("routines");
    let script = bash("echo hi\n");
    let sha = script.content_sha256().unwrap();
    let dir = routines::entity_dir(&root, "runs", "run_01ABC").unwrap();
    for folder in [&root, &root.join("runs"), &dir] {
        assert_eq!(mode_of(folder), 0o700, "{}", folder.display());
    }
    let (path, written) = routines::materialize_inline(&dir, &script, Some(&sha)).unwrap();
    assert_eq!(written, sha);
    assert_eq!(path.file_name().unwrap(), "script.sh");
    assert_eq!(mode_of(&path), 0o600);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "echo hi\n");
    routines::verify_on_disk(&root, &path, &sha).unwrap();
    // Not what the hub hashed: never written.
    let wrong = routines::materialize_inline(&dir, &bash("echo other\n"), Some(&sha)).unwrap_err();
    assert!(wrong.contains("SHA-256"), "{wrong}");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "echo hi\n");
    // Changed on disk after it was written: refused before it runs.
    std::fs::write(&path, "echo pwned\n").unwrap();
    let changed = routines::verify_on_disk(&root, &path, &sha).unwrap_err();
    assert!(changed.contains("no longer matches"), "{changed}");
    // Opened up to others: refused too.
    std::fs::write(&path, "echo hi\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(routines::verify_on_disk(&root, &path, &sha).is_err());
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    routines::verify_on_disk(&root, &path, &sha).unwrap();
    // A link where the script goes, or where a folder goes: refused.
    let target = scratch.dir.join("elsewhere.sh");
    std::fs::write(&target, "echo hi\n").unwrap();
    std::fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink(&target, &path).unwrap();
    assert!(routines::materialize_inline(&dir, &script, Some(&sha)).unwrap_err().contains("symbolic link"));
    assert!(routines::verify_on_disk(&root, &path, &sha).is_err());
    let outside = scratch.dir.join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, root.join("watch")).unwrap();
    assert!(routines::entity_dir(&root, "watch", "rtn_01ABC").unwrap_err().contains("symbolic link"));
    assert!(std::fs::read_dir(&outside).unwrap().next().is_none(), "nothing was written through the link");
    // An id that is not one plain name never names a folder.
    assert!(routines::entity_dir(&root, "runs", "../x").is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_an_earlier_run_left_is_swept_at_start() {
    let scratch = Scratch::new("routine-sweep");
    let stale = scratch.dir.join("routines/runs/run_OLD");
    std::fs::create_dir_all(&stale).unwrap();
    std::fs::write(stale.join("script.sh"), "x").unwrap();
    std::fs::create_dir_all(scratch.dir.join("routines/watch/rtn_OLD")).unwrap();
    let sup = supervisor(&scratch, fast());
    assert!(!stale.exists());
    assert!(!scratch.dir.join("routines/watch/rtn_OLD").exists());
    assert_eq!(sup.root(), std::path::absolute(scratch.dir.join("routines")).unwrap());
}

// --- one-shot runs -------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_output_gate_triggers_skips_and_errors_and_its_folder_goes() {
    let scratch = Scratch::new("routine-gate-output");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();

    let go = gate(GateMode::Output, bash("echo 'two new mails'\n"));
    let dir = sup.root().join("runs").join(go.run.as_str());
    let result = run(&sup, &frames, go).await;
    assert_eq!(result.exit_code, Some(0));
    assert_eq!(result.gate, Some(GateEvaluation::Triggered { payload: "two new mails".into(), truncated: false }));
    assert_eq!(result.error, None);
    assert!(!dir.exists(), "a run's folder goes when it ends");

    let quiet = run(&sup, &frames, gate(GateMode::Output, bash("true\n"))).await;
    assert_eq!(quiet.gate, Some(GateEvaluation::Skipped { reason: None }));
    let json = run(&sup, &frames, gate(GateMode::Output, bash("echo '{\"trigger\": false, \"reason\": \"nothing new\"}'\n"))).await;
    assert_eq!(json.gate, Some(GateEvaluation::Skipped { reason: Some("nothing new".into()) }));
    let failed = run(&sup, &frames, gate(GateMode::Output, bash("echo oops >&2; exit 1\n"))).await;
    assert_eq!(failed.exit_code, Some(1));
    assert!(matches!(&failed.gate, Some(GateEvaluation::Error { message }) if message.contains("code 1") && message.contains("oops")), "{failed:?}");
    assert_eq!(failed.stderr.trim(), "oops");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_exit_code_gate_reads_zero_one_and_the_rest() {
    let scratch = Scratch::new("routine-gate-exit");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let go = run(&sup, &frames, gate(GateMode::ExitCode, bash("echo ready\n"))).await;
    assert_eq!(go.gate, Some(GateEvaluation::Triggered { payload: "ready".into(), truncated: false }));
    let skip = run(&sup, &frames, gate(GateMode::ExitCode, bash("echo 'not yet'; exit 1\n"))).await;
    assert_eq!(skip.gate, Some(GateEvaluation::Skipped { reason: Some("not yet".into()) }));
    let error = run(&sup, &frames, gate(GateMode::ExitCode, bash("exit 7\n"))).await;
    assert!(matches!(&error.gate, Some(GateEvaluation::Error { message }) if message.contains("code 7")), "{error:?}");
    // A script action has no gate reading.
    let script = run(&sup, &frames, order(RoutineScriptStage::Script, bash("echo done\n"))).await;
    assert_eq!((script.exit_code, script.gate.clone(), script.stdout.trim()), (Some(0), None, "done"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_program_is_run_with_its_arguments_as_given_never_by_a_shell() {
    let scratch = Scratch::new("routine-argv");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let work = scratch.dir.join("work");
    std::fs::create_dir(&work).unwrap();
    let args = vec!["%s|".to_owned(), "$(touch PWNED)".to_owned(), "; echo pwn".to_owned(), "`touch PWNED2`".to_owned(), "a b".to_owned(), "$HOME".to_owned()];
    let script = RoutineScript::Argv { program: "printf".into(), args, cwd: Some(work.to_string_lossy().into_owned()) };
    let result = run(&sup, &frames, order(RoutineScriptStage::Script, script)).await;
    assert_eq!(result.exit_code, Some(0), "{result:?}");
    assert_eq!(result.stdout, "$(touch PWNED)|; echo pwn|`touch PWNED2`|a b|$HOME|");
    assert!(!work.join("PWNED").exists() && !work.join("PWNED2").exists(), "nothing in the arguments ran");

    // No folder named: its own, gone after.
    let pwd = order(RoutineScriptStage::Script, RoutineScript::Argv { program: "pwd".into(), args: vec![], cwd: None });
    let dir = sup.root().join("runs").join(pwd.run.as_str());
    let result = run(&sup, &frames, pwd).await;
    assert_eq!(Path::new(result.stdout.trim()), dir);
    assert!(!dir.exists());

    // A folder that is not there, a program that is not there: said, not run.
    let missing = RoutineScript::Argv { program: "printf".into(), args: vec!["x".into()], cwd: Some("/no/such/folder".into()) };
    let result = run(&sup, &frames, gate(GateMode::Output, missing)).await;
    assert!(result.error.as_deref().is_some_and(|e| e.contains("not there")), "{result:?}");
    assert!(matches!(result.gate, Some(GateEvaluation::Error { .. })));
    let absent = RoutineScript::Argv { program: "no-such-program-pill".into(), args: vec![], cwd: None };
    let result = run(&sup, &frames, order(RoutineScriptStage::Script, absent)).await;
    assert!(result.error.as_deref().is_some_and(|e| e.contains("could not start")), "{result:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_environment_name_a_loader_or_shell_reads_is_refused() {
    let scratch = Scratch::new("routine-env");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let marker = scratch.dir.join("ran");
    for key in ["LD_PRELOAD", "PATH", "BASH_ENV", "DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "PYTHONPATH", "PILL_ROUTINE_ID", "1BAD"] {
        let mut o = gate(GateMode::Output, bash(&format!("touch '{}'\n", marker.display())));
        o.env.insert(key.into(), "/tmp/evil.so".into());
        let result = run(&sup, &frames, o).await;
        assert!(result.error.is_some(), "{key} was taken: {result:?}");
        assert!(matches!(result.gate, Some(GateEvaluation::Error { .. })), "{key}");
        assert!(!marker.exists(), "{key}: the script ran");
    }
    // A watcher is refused the same way, and says so.
    let mut spec = watch_spec(bash(&format!("touch '{}'; sleep 60\n", marker.display())));
    spec.env.insert("LD_PRELOAD".into(), "/tmp/evil.so".into());
    let routine = spec.routine.clone();
    sup.sync(vec![spec], frames.emit()).await;
    let failures = frames.failures(&routine);
    assert_eq!(failures.len(), 1, "{failures:?}");
    assert!(failures[0].contains("LD_PRELOAD"), "{failures:?}");
    assert!(sup.watching().await.is_empty());
    assert!(!marker.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_script_is_given_its_routine_its_payload_and_its_secrets() {
    let scratch = Scratch::new("routine-given");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let mut o = order(
        RoutineScriptStage::Script,
        bash("echo \"$PILL_ROUTINE_ID $PILL_ROUTINE_STAGE $PILL_RUN_ID\"\necho \"env=$PILL_TRIGGER_PAYLOAD only=${PILL_TRIGGER_PAYLOAD_STDIN_ONLY:-0}\"\necho \"in=$(cat)\"\n"),
    );
    o.given = Some("{\"mail\":3}".into());
    let (routine, run_id) = (o.routine.clone(), o.run.clone());
    let result = run(&sup, &frames, o).await;
    let lines: Vec<&str> = result.stdout.lines().collect();
    assert_eq!(lines, [format!("{routine} script {run_id}").as_str(), "env={\"mail\":3} only=0", "in={\"mail\":3}"], "{result:?}");

    // Past 16 KiB: on its input alone, all of it, and said so.
    let big = "x".repeat(20_000);
    let mut o = gate(GateMode::Output, bash("echo \"env=${#PILL_TRIGGER_PAYLOAD} only=$PILL_TRIGGER_PAYLOAD_STDIN_ONLY\"\nwc -c | tr -d ' '\n"));
    o.given = Some(big);
    let result = run(&sup, &frames, o).await;
    assert_eq!(result.stdout.lines().collect::<Vec<_>>(), ["env=0 only=1", "20000"], "{result:?}");

    // Nothing given: its input is empty and closed, so reading it never waits.
    let result = run(&sup, &frames, order(RoutineScriptStage::Script, bash("cat; echo end\n"))).await;
    assert_eq!(result.stdout.trim(), "end");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secrets_are_scrubbed_from_everything_a_run_says() {
    let scratch = Scratch::new("routine-redact");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let secret = "ghp_s3cretVALUE-0123456789";
    let env = BTreeMap::from([("GH_TOKEN".to_owned(), secret.to_owned()), ("SHORT".to_owned(), "ab".to_owned())]);

    let mut o = gate(GateMode::Output, bash("echo \"token=$GH_TOKEN\"\necho \"saw $GH_TOKEN\" >&2\necho '{\"a\":\"ab\"}'\n"));
    o.env = env.clone();
    let result = run(&sup, &frames, o).await;
    assert_eq!(result.stdout, format!("token={REDACTED}\n{{\"a\":\"ab\"}}\n"), "short values are left alone");
    assert_eq!(result.stderr.trim(), format!("saw {REDACTED}"));
    assert!(matches!(&result.gate, Some(GateEvaluation::Triggered { payload, .. }) if payload.contains(REDACTED) && !payload.contains(secret)));

    let mut skip = gate(GateMode::ExitCode, bash("echo \"skip $GH_TOKEN\"; exit 1\n"));
    skip.env = env.clone();
    assert_eq!(run(&sup, &frames, skip).await.gate, Some(GateEvaluation::Skipped { reason: Some(format!("skip {REDACTED}")) }));

    let mut error = gate(GateMode::Output, bash("echo \"failed with $GH_TOKEN\" >&2; exit 2\n"));
    error.env = env.clone();
    let result = run(&sup, &frames, error).await;
    assert!(matches!(&result.gate, Some(GateEvaluation::Error { message }) if message.contains(REDACTED)), "{result:?}");

    // Spread over a long output, and right at its 64 KiB cut.
    let mut long = order(RoutineScriptStage::Script, bash(&format!("head -c {} /dev/zero | tr '\\0' a; echo \"$GH_TOKEN$GH_TOKEN\"\n", ROUTINE_PAYLOAD_MAX - 10)));
    long.env = env.clone();
    let result = run(&sup, &frames, long).await;
    assert_eq!(result.stdout.len(), ROUTINE_PAYLOAD_MAX);
    assert!(!result.stdout.contains("ghp_"), "no piece of a secret at the cut");

    // A refusal's own words too.
    let mut refused = gate(GateMode::Output, RoutineScript::Argv { program: "printf".into(), args: vec![], cwd: Some(format!("/nowhere/{secret}")) });
    refused.env = env;
    let result = run(&sup, &frames, refused).await;
    assert!(result.error.as_deref().is_some_and(|e| e.contains(REDACTED)), "{result:?}");
    assert!(!frames.json().contains(secret), "a secret reached a frame: {}", frames.json());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tampered_or_mismatched_script_never_runs() {
    let scratch = Scratch::new("routine-sha");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let marker = scratch.dir.join("ran");
    let mut o = gate(GateMode::Output, bash(&format!("touch '{}'\n", marker.display())));
    o.content_sha256 = Some("00".repeat(32));
    let dir = sup.root().join("runs").join(o.run.as_str());
    let result = run(&sup, &frames, o).await;
    assert!(result.error.as_deref().is_some_and(|e| e.contains("SHA-256")), "{result:?}");
    assert!(matches!(result.gate, Some(GateEvaluation::Error { .. })));
    assert!(!marker.exists() && !dir.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_timeout_ends_the_script_and_everything_it_started() {
    let scratch = Scratch::new("routine-timeout");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let mut o = gate(GateMode::Output, bash("echo $$\nsleep 60 &\necho $!\nwait\n"));
    o.timeout_ms = 1_000;
    let started = Instant::now();
    let dir = sup.root().join("runs").join(o.run.as_str());
    let result = run(&sup, &frames, o).await;
    assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    assert!(result.timed_out && !result.cancelled);
    assert!(matches!(&result.gate, Some(GateEvaluation::Error { message }) if message.contains("timed out")), "{result:?}");
    let pids = pids_in(&result.stdout);
    assert_eq!(pids.len(), 2, "{result:?}");
    dies(pids[0], "the script").await;
    dies(pids[1], "what it started").await;
    assert!(!dir.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_script_leaves_running_ends_with_it() {
    let scratch = Scratch::new("routine-leftover");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let result = run(&sup, &frames, order(RoutineScriptStage::Script, bash("sleep 60 >/dev/null 2>&1 &\necho $!\n"))).await;
    assert_eq!(result.exit_code, Some(0));
    let pids = pids_in(&result.stdout);
    assert_eq!(pids.len(), 1);
    dies(pids[0], "a background process the script left").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancel_ends_a_run_at_once_and_says_so() {
    let scratch = Scratch::new("routine-cancel");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let pidfile = scratch.dir.join("pids");
    let mut o = gate(GateMode::Output, bash("echo $$ >> \"$PIDS_AT\"\nsleep 60 &\necho $! >> \"$PIDS_AT\"\nwait\n"));
    o.env.insert("PIDS_AT".into(), pidfile.to_string_lossy().into_owned());
    o.timeout_ms = 60_000;
    let run_id = o.run.clone();
    let dir = sup.root().join("runs").join(run_id.as_str());
    sup.run(o.clone(), frames.emit());
    let pids = pids_from(&pidfile, 2).await;
    // The same run asked again while in flight is not run twice.
    sup.run(o, frames.emit());
    let cancelled = Instant::now();
    sup.cancel(&run_id);
    let result = frames.result(&run_id).await;
    assert!(cancelled.elapsed() < Duration::from_secs(3));
    assert!(result.cancelled && !result.timed_out && result.gate.is_none(), "{result:?}");
    dies(pids[0], "the script").await;
    dies(pids[1], "what it started").await;
    assert!(!dir.exists());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(frames.results(&run_id), 1);
    assert_eq!(sup.runs_in_flight(), 0);
    // A cancel of a run not here is let be.
    sup.cancel(&id());
}

// --- watchers ------------------------------------------------------------------

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_watchers_lines_go_at_once_then_gather_within_the_debounce() {
    let scratch = Scratch::new("routine-watch-batch");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let spec = watch_spec(bash("echo '{\"n\":1}'\necho ''\necho '   '\nsleep 0.3\nfor i in $(seq 2 80); do echo \"{\\\"n\\\":$i}\"; done\nsleep 60\n"));
    let routine = spec.routine.clone();
    let dir = sup.root().join("watch").join(routine.as_str());
    sup.sync(vec![spec], frames.emit()).await;
    let first = frames.running_pid(&routine, 1).await;
    assert!(dir.join("script.sh").exists());
    assert_eq!(mode_of(&dir), 0o700);
    let events = frames.wait("two events", SOON, |_| Some(frames.events(&routine)).filter(|e| e.len() >= 2)).await;
    assert_eq!(events[0].payloads, ["{\"n\":1}"], "the first line goes alone, blank ones skipped");
    assert_eq!((events[0].seq, events[1].seq), (1, 2));
    assert_eq!(events[1].payloads.len(), 64);
    assert_eq!(events[1].payloads[0], "{\"n\":2}");
    assert_eq!(events[1].dropped, 79 - 64);
    assert_eq!(events[1].fingerprint, "fp-1");
    let timed = frames.timed();
    let at = |seq: u64| timed.iter().find(|(_, f)| matches!(f, NodeFrame::RoutineWatchEvent(e) if e.seq == seq && e.routine == routine)).unwrap().0;
    assert!(at(2).duration_since(at(1)) >= Duration::from_millis(900), "gathered for the debounce");
    let states: Vec<_> = frames.states(&routine).into_iter().map(|s| s.report).collect();
    assert!(matches!(states[..], [RoutineWatchReport::Starting { .. }, RoutineWatchReport::Running { .. }]), "{states:?}");
    sup.stop_all().await;
    dies(first, "the watcher").await;
    assert!(!dir.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_watchers_long_line_is_cut_and_the_next_still_read() {
    let scratch = Scratch::new("routine-watch-long");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let spec = watch_spec(bash("head -c 200000 /dev/zero | tr '\\0' a\necho\necho after\nsleep 60\n"));
    let routine = spec.routine.clone();
    sup.sync(vec![spec], frames.emit()).await;
    let events = frames.wait("two events", SOON, |_| Some(frames.events(&routine)).filter(|e| e.len() >= 2)).await;
    assert_eq!(events[0].payloads[0].len(), ROUTINE_PAYLOAD_MAX);
    assert!(events[0].payloads[0].bytes().all(|b| b == b'a'));
    assert_eq!(events[1].payloads, ["after"]);
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_watcher_that_keeps_failing_backs_off_then_stops_being_restarted() {
    let scratch = Scratch::new("routine-watch-crash");
    let attempts = Arc::new(Mutex::new(Vec::new()));
    let seen = attempts.clone();
    let config = RoutineConfig {
        backoff: Arc::new(move |attempt| {
            seen.lock().unwrap().push(attempt);
            Duration::from_millis(100 * attempt as u64)
        }),
        ..fast()
    };
    let sup = supervisor(&scratch, config);
    let frames = Frames::default();
    let spec = watch_spec(bash("echo 'went wrong' >&2\nexit 3\n"));
    let routine = spec.routine.clone();
    let dir = sup.root().join("watch").join(routine.as_str());
    sup.sync(vec![spec.clone()], frames.emit()).await;
    let failures = frames.wait("five failures", SOON, |_| Some(frames.failures(&routine)).filter(|f| f.len() >= 5)).await;
    assert!(failures[0].contains("code 3") && failures[0].contains("went wrong"), "{failures:?}");
    assert!(failures[..4].iter().all(|f| !f.contains("not started again")), "{failures:?}");
    assert!(failures[4].starts_with(routines::PARKED_NOTICE), "{failures:?}");
    let parked: Vec<bool> = frames.states(&routine).iter().filter(|s| matches!(s.report, RoutineWatchReport::Failed { .. })).map(|s| s.parked).collect();
    assert_eq!(parked, [false, false, false, false, true]);
    assert_eq!(*attempts.lock().unwrap(), [1, 2, 3, 4], "backoff doubles with each failure");
    // The waits between its starts grew with each failure.
    let starts: Vec<Instant> = frames
        .timed()
        .into_iter()
        .filter(|(_, f)| matches!(f, NodeFrame::RoutineWatchState(s) if s.routine == routine && matches!(s.report, RoutineWatchReport::Starting { .. })))
        .map(|(at, _)| at)
        .collect();
    assert_eq!(starts.len(), 5);
    for (i, pair) in starts.windows(2).enumerate() {
        assert!(pair[1].duration_since(pair[0]) >= Duration::from_millis(100 * (i as u64 + 1)), "start {} came too soon", i + 2);
    }
    // Parked: not started again, until its routine changes.
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    assert_eq!(frames.failures(&routine).len(), 5);
    sup.sync(vec![spec.clone()], frames.emit()).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(frames.failures(&routine).len(), 5, "the same sync again leaves it parked");
    let changed = RoutineWatchSpec { fingerprint: "fp-2".into(), ..spec };
    sup.sync(vec![changed], frames.emit()).await;
    frames.wait("a new start", SOON, |_| (frames.failures(&routine).len() > 5).then_some(())).await;
    sup.stop_all().await;
    assert!(!dir.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_watcher_that_ran_long_enough_starts_its_count_again() {
    let scratch = Scratch::new("routine-watch-stable");
    let attempts = Arc::new(Mutex::new(Vec::new()));
    let seen = attempts.clone();
    let config = RoutineConfig {
        stable_after: Duration::from_millis(300),
        crash_failures: 3,
        backoff: Arc::new(move |attempt| {
            seen.lock().unwrap().push(attempt);
            Duration::from_millis(50)
        }),
        ..fast()
    };
    let sup = supervisor(&scratch, config);
    let frames = Frames::default();
    let spec = watch_spec(bash("sleep 0.5\nexit 1\n"));
    let routine = spec.routine.clone();
    sup.sync(vec![spec], frames.emit()).await;
    let failures = frames.wait("five failures", SOON, |_| Some(frames.failures(&routine)).filter(|f| f.len() >= 5)).await;
    assert!(failures.iter().all(|f| !f.contains("not started again")), "{failures:?}");
    assert!(attempts.lock().unwrap().iter().all(|a| *a == 1), "{:?}", attempts.lock().unwrap());
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_watcher_whose_script_was_changed_on_disk_is_not_restarted() {
    let scratch = Scratch::new("routine-watch-tamper");
    let config = RoutineConfig { backoff: Arc::new(|_| Duration::from_millis(700)), ..fast() };
    let sup = supervisor(&scratch, config);
    let frames = Frames::default();
    let marker = scratch.dir.join("pwned");
    let spec = watch_spec(bash("exit 1\n"));
    let routine = spec.routine.clone();
    sup.sync(vec![spec], frames.emit()).await;
    frames.wait("a failure", SOON, |_| (!frames.failures(&routine).is_empty()).then_some(())).await;
    let script = sup.root().join("watch").join(routine.as_str()).join("script.sh");
    std::fs::write(&script, format!("touch '{}'\n", marker.display())).unwrap();
    let failures = frames.wait("a second failure", SOON, |_| Some(frames.failures(&routine)).filter(|f| f.len() >= 2)).await;
    assert!(failures[1].contains("no longer matches"), "{failures:?}");
    assert!(!marker.exists());
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_watchers_secrets_are_scrubbed_from_its_lines_and_its_errors() {
    let scratch = Scratch::new("routine-watch-redact");
    let sup = supervisor(&scratch, RoutineConfig { backoff: Arc::new(|_| Duration::from_secs(60)), ..fast() });
    let frames = Frames::default();
    let secret = "xoxb-very-secret-token";
    let mut spec = watch_spec(bash("echo \"line $SLACK_TOKEN\"\necho \"bad $SLACK_TOKEN\" >&2\nsleep 0.2\nexit 1\n"));
    spec.env.insert("SLACK_TOKEN".into(), secret.into());
    let routine = spec.routine.clone();
    sup.sync(vec![spec], frames.emit()).await;
    let failures = frames.wait("a failure", SOON, |_| Some(frames.failures(&routine)).filter(|f| !f.is_empty())).await;
    assert!(failures[0].contains(&format!("bad {REDACTED}")), "{failures:?}");
    assert_eq!(frames.events(&routine)[0].payloads, [format!("line {REDACTED}")]);
    assert!(!frames.json().contains(secret), "{}", frames.json());
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sync_leaves_what_is_unchanged_and_restarts_or_stops_the_rest() {
    let scratch = Scratch::new("routine-watch-sync");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let pidfile = scratch.dir.join("grandchildren");
    let mut a = watch_spec(bash("sleep 60 &\necho $! >> \"$PIDS_AT\"\nwait\n"));
    a.env.insert("PIDS_AT".into(), pidfile.to_string_lossy().into_owned());
    let b = watch_spec(bash("exec sleep 60\n"));
    let (ra, rb) = (a.routine.clone(), b.routine.clone());
    let dir_b = sup.root().join("watch").join(rb.as_str());
    sup.sync(vec![a.clone(), b.clone()], frames.emit()).await;
    let pid_a = frames.running_pid(&ra, 1).await;
    let pid_b = frames.running_pid(&rb, 1).await;
    let grandchild = pids_from(&pidfile, 1).await[0];
    assert_eq!(sup.watcher_pid(&ra).await, Some(pid_a));

    // The same again: nothing restarts.
    sup.sync(vec![b.clone(), a.clone()], frames.emit()).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(sup.watcher_pid(&ra).await, Some(pid_a));
    assert_eq!(sup.watcher_pid(&rb).await, Some(pid_b));
    assert_eq!(frames.states(&ra).len(), 2, "{:?}", frames.states(&ra));

    // A changed, B gone: A restarts once its old group has ended, B stops,
    // says so, and its folder goes.
    let a2 = RoutineWatchSpec { fingerprint: "fp-2".into(), ..a.clone() };
    sup.sync(vec![a2], frames.emit()).await;
    assert!(!alive(pid_a) && !alive(grandchild), "the old watcher and what it started ended before the new one");
    dies(pid_b, "the removed watcher").await;
    assert!(!dir_b.exists());
    assert!(frames.states(&rb).iter().any(|s| matches!(s.report, RoutineWatchReport::Stopped { .. })));
    assert!(frames.states(&ra).iter().any(|s| matches!(s.report, RoutineWatchReport::Stopped { .. }) && s.fingerprint == "fp-1"));
    let pid_a2 = frames.running_pid(&ra, 2).await;
    // Running is said at spawn: the script writes its pid only later, and never
    // if it is stopped first.
    pids_from(&pidfile, 2).await;
    assert_ne!(pid_a2, pid_a);
    assert_eq!(sup.watching().await, std::slice::from_ref(&ra));
    // A changed environment restarts it too.
    let mut a3 = RoutineWatchSpec { fingerprint: "fp-2".into(), ..a };
    a3.env.insert("EXTRA".into(), "value-1".into());
    sup.sync(vec![a3], frames.emit()).await;
    let pid_a3 = frames.running_pid(&ra, 3).await;
    let grandchildren = pids_from(&pidfile, 3).await;
    assert!(!alive(pid_a2));

    // Everything stops, and nothing is said of it.
    let said = frames.all().len();
    sup.stop_all().await;
    assert!(!alive(pid_a3));
    for pid in grandchildren {
        dies(pid, "a watcher's background process").await;
    }
    assert!(sup.watching().await.is_empty());
    assert!(std::fs::read_dir(sup.root().join("watch")).unwrap().next().is_none());
    assert_eq!(frames.all().len(), said);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dropped_link_stops_every_watcher_and_run() {
    let scratch = Scratch::new("routine-disconnect");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let spec = watch_spec(bash("exec sleep 60\n"));
    let routine = spec.routine.clone();
    sup.sync(vec![spec], frames.emit()).await;
    let pid = frames.running_pid(&routine, 1).await;
    let pidfile = scratch.dir.join("pids");
    let mut o = order(RoutineScriptStage::Script, bash("echo $$ >> \"$PIDS_AT\"\nexec sleep 60\n"));
    o.env.insert("PIDS_AT".into(), pidfile.to_string_lossy().into_owned());
    o.timeout_ms = 60_000;
    let run_id = o.run.clone();
    sup.run(o, frames.emit());
    let run_pid = pids_from(&pidfile, 1).await[0];
    sup.disconnected(0);
    dies(pid, "the watcher").await;
    dies(run_pid, "the run").await;
    assert!(frames.result(&run_id).await.cancelled);
    let by = Instant::now() + SOON;
    while !sup.watching().await.is_empty() {
        assert!(Instant::now() < by, "the watchers were not let go");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_node_runs_at_most_its_number_of_watchers() {
    let scratch = Scratch::new("routine-watch-limit");
    let sup = supervisor(&scratch, RoutineConfig { max_watchers: 1, ..fast() });
    let frames = Frames::default();
    let a = watch_spec(bash("exec sleep 60\n"));
    let b = watch_spec(bash("exec sleep 60\n"));
    sup.sync(vec![a.clone(), b.clone()], frames.emit()).await;
    assert_eq!(sup.watching().await.len(), 1);
    let refused = if sup.watching().await[0] == a.routine { b.routine.clone() } else { a.routine.clone() };
    assert!(frames.failures(&refused)[0].contains("at most 1"));
    // Said as a want of room, never a failure of the watcher's own.
    let said = frames.states(&refused);
    assert!(said.iter().all(|s| s.capacity_limit && !s.parked), "{said:?}");
    assert!(frames.states(&sup.watching().await[0]).iter().all(|s| !s.capacity_limit));
    sup.stop_all().await;
}

// --- end to end ----------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_node_runs_routines_for_its_hub_and_ends_them_when_the_link_drops_or_it_stops() {
    let scratch = Scratch::new("routine-node");
    let hub = common::Hub::start().await;
    let mut node = common::NodeProcess::start(&scratch.dir, &hub.address(), common::free_port(), &[]);
    hub.hellos(1, Duration::from_secs(60)).await;
    hub.seen(|seen| assert!(seen.hellos[0].can(CAP_ROUTINE_SCRIPTS), "the hello says it runs routines' scripts"));

    let mut o = gate(GateMode::Output, bash("echo \"go $PILL_ROUTINE_STAGE\"\n"));
    o.env.insert("API_KEY".into(), "key-value-123".into());
    let run_id = o.run.clone();
    assert!(hub.send(&HubFrame::RoutineScriptRun(o)));
    let result = hub
        .wait("a gate's result", SOON, |seen| {
            seen.routines.iter().find_map(|f| match f {
                NodeFrame::RoutineScriptResult(r) if r.run == run_id => Some(r.clone()),
                _ => None,
            })
        })
        .await;
    assert_eq!(result.gate, Some(GateEvaluation::Triggered { payload: "go gate".into(), truncated: false }));

    // A cancel over the line.
    let mut slow = order(RoutineScriptStage::Script, bash("exec sleep 60\n"));
    slow.timeout_ms = 60_000;
    let slow_id = slow.run.clone();
    hub.send(&HubFrame::RoutineScriptRun(slow));
    tokio::time::sleep(Duration::from_millis(500)).await;
    hub.send(&HubFrame::RoutineScriptCancel(RoutineScriptCancel { run: slow_id.clone() }));
    hub.wait("a cancelled run", SOON, |seen| seen.routines.iter().any(|f| matches!(f, NodeFrame::RoutineScriptResult(r) if r.run == slow_id && r.cancelled)).then_some(())).await;

    let watcher_pid = |seen: &common::Seen, n: usize| {
        seen.routines
            .iter()
            .filter_map(|f| match f {
                NodeFrame::RoutineWatchState(s) if matches!(s.report, RoutineWatchReport::Running { .. }) => s.pid,
                _ => None,
            })
            .nth(n - 1)
    };
    let spec = watch_spec(bash("echo hello\nexec sleep 60\n"));
    let routine = spec.routine.clone();
    hub.send(&HubFrame::RoutineWatchSync(RoutineWatchSync { watches: vec![spec.clone()] }));
    hub.wait("a watch event", SOON, |seen| seen.routines.iter().any(|f| matches!(f, NodeFrame::RoutineWatchEvent(e) if e.routine == routine && e.payloads == ["hello"])).then_some(())).await;
    let first = hub.wait("a watcher running", SOON, |seen| watcher_pid(seen, 1)).await;

    // The link drops: the watcher ends with it.
    hub.cut();
    dies(first, "the watcher after the link dropped").await;
    hub.hellos(2, Duration::from_secs(60)).await;
    // Said again on the new link, it runs again; the node stopping ends it.

    hub.send(&HubFrame::RoutineWatchSync(RoutineWatchSync { watches: vec![spec] }));
    let second = hub.wait("the watcher running again", SOON, |seen| watcher_pid(seen, 2)).await;
    assert_ne!(first, second);
    node.stop();
    dies(second, "the watcher after the node stopped").await;
    assert!(!scratch.dir.join("node/routines/watch").join(routine.as_str()).exists());
}

// --- Review 1 fixes --------------------------------------------------------------

/// Pids a script wrote, ended at the end of a test whatever happened.
#[cfg(target_os = "linux")]
struct KillAtEnd(std::path::PathBuf);

#[cfg(target_os = "linux")]
impl Drop for KillAtEnd {
    fn drop(&mut self) {
        for pid in pids_in(&std::fs::read_to_string(&self.0).unwrap_or_default()) {
            // SAFETY: a plain signal to a process this test started.
            unsafe { libc::kill(pid as i32, libc::SIGKILL) };
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_watcher_that_never_stops_printing_sends_about_one_event_per_debounce() {
    let scratch = Scratch::new("routine-flood");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let mut each = watch_spec(bash("exec yes\n"));
    each.coalesce = false;
    each.debounce_ms = 200;
    let mut gathered = watch_spec(bash("exec yes\n"));
    gathered.debounce_ms = 200;
    let (re, rg) = (each.routine.clone(), gathered.routine.clone());
    sup.sync(vec![each, gathered], frames.emit()).await;
    let started = Instant::now();
    // A gate's result comes at once beside them.
    let result = run(&sup, &frames, gate(GateMode::Output, bash("echo go\n"))).await;
    assert_eq!(result.gate, Some(GateEvaluation::Triggered { payload: "go".into(), truncated: false }));
    assert!(started.elapsed() < Duration::from_secs(3), "{:?}", started.elapsed());
    tokio::time::sleep(Duration::from_secs(2)).await;
    let elapsed = started.elapsed();
    let most = (elapsed.as_millis() / 200) as usize + 3;
    for routine in [&re, &rg] {
        let events = frames.events(routine);
        assert!(events.len() >= 3 && events.len() <= most, "{} events in {elapsed:?}", events.len());
        assert!(events.iter().skip(1).any(|e| e.dropped > 0), "the rest was counted as dropped");
    }
    // Without coalescing every event is one line; with, at most 64.
    assert!(frames.events(&re).iter().all(|e| e.payloads.len() == 1));
    assert!(frames.events(&rg).iter().all(|e| e.payloads.len() <= 64));
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_waiting_for_its_turn_is_cancelled_at_once_and_never_run_twice() {
    let scratch = Scratch::new("routine-queued");
    let sup = supervisor(&scratch, RoutineConfig { max_runs: 1, ..fast() });
    let frames = Frames::default();
    let mut busy = order(RoutineScriptStage::Script, bash("exec sleep 60\n"));
    busy.timeout_ms = 60_000;
    let busy_id = busy.run.clone();
    sup.run(busy, frames.emit());
    tokio::time::sleep(Duration::from_millis(300)).await;
    let marker = scratch.dir.join("queued-ran");
    let mut queued = order(RoutineScriptStage::Script, bash(&format!("touch '{}'\n", marker.display())));
    queued.timeout_ms = 60_000;
    let queued_id = queued.run.clone();
    sup.run(queued.clone(), frames.emit());
    sup.run(queued, frames.emit());
    assert_eq!(sup.runs_in_flight(), 2, "the repeat is not taken");
    let cancelled = Instant::now();
    sup.cancel(&queued_id);
    let result = frames.result(&queued_id).await;
    assert!(cancelled.elapsed() < Duration::from_millis(500));
    assert!(result.cancelled && result.exit_code.is_none() && result.duration_ms == 0, "{result:?}");
    sup.cancel(&busy_id);
    frames.result(&busy_id).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(frames.results(&queued_id), 1);
    assert!(!marker.exists(), "a cancelled run never runs");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_parked_watcher_says_so_and_starts_again_on_a_restart_nonce_or_off_and_on() {
    let scratch = Scratch::new("routine-park");
    let sup = supervisor(&scratch, RoutineConfig { crash_failures: 2, ..fast() });
    let frames = Frames::default();
    // A traceback longer than an error may be.
    let spec = watch_spec(bash("head -c 3000 /dev/zero | tr '\\0' x >&2\nexit 1\n"));
    let routine = spec.routine.clone();
    let parked = |frames: &Frames| frames.states(&routine).into_iter().filter(|s| s.parked).collect::<Vec<_>>();
    let starts = |frames: &Frames| frames.states(&routine).into_iter().filter(|s| matches!(s.report, RoutineWatchReport::Starting { .. })).collect::<Vec<_>>();
    sup.sync(vec![spec.clone()], frames.emit()).await;
    let first = frames.wait("parked", SOON, |_| parked(&frames).first().cloned()).await;
    let RoutineWatchReport::Failed { error, .. } = &first.report else { panic!("{first:?}") };
    assert!(error.starts_with(routines::PARKED_NOTICE), "{error}");
    assert!(error.len() <= pill_proto::ROUTINE_ERROR_MAX && error.contains("xxx"));
    assert_eq!(starts(&frames).len(), 2);
    // A new nonce: a new instance, started again.
    let nonce = RoutineWatchSpec { restart_nonce: 1, ..spec.clone() };
    sup.sync(vec![nonce.clone()], frames.emit()).await;
    frames.wait("parked again", SOON, |_| (parked(&frames).len() == 2).then_some(())).await;
    let all = starts(&frames);
    assert_eq!(all.len(), 4);
    assert!(all[2].instance > all[1].instance && all[0].instance == all[1].instance, "{all:?}");
    // Off, then on, with nothing changed: started again too.
    sup.sync(vec![], frames.emit()).await;
    sup.sync(vec![nonce], frames.emit()).await;
    frames.wait("parked a third time", SOON, |_| (parked(&frames).len() == 3).then_some(())).await;
    assert_eq!(starts(&frames).len(), 6);
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sync_from_a_session_that_ended_never_brings_watchers_back() {
    let scratch = Scratch::new("routine-sessions");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let a = watch_spec(bash("exec sleep 60\n"));
    let b = watch_spec(bash("exec sleep 60\n"));
    let (ra, rb) = (a.routine.clone(), b.routine.clone());
    let s1 = sup.begin_session();
    sup.sync_in(s1, vec![a.clone()], frames.emit()).await;
    let pid = frames.running_pid(&ra, 1).await;
    sup.disconnected(s1);
    // The session's last order, taken after its end: passed over.
    sup.sync_in(s1, vec![a.clone(), b.clone()], frames.emit()).await;
    dies(pid, "the watcher after its session ended").await;
    let by = Instant::now() + SOON;
    while !sup.watching().await.is_empty() {
        assert!(Instant::now() < by);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(sup.watching().await.is_empty());
    assert!(frames.states(&rb).is_empty(), "the stale sync started nothing");

    // A newer session that says what to run before the older one's end is
    // heard keeps its watchers.
    let s2 = sup.begin_session();
    sup.sync_in(s2, vec![a.clone()], frames.emit()).await;
    let s3 = sup.begin_session();
    sup.spawn_sync_in(s3, vec![a.clone()], frames.emit());
    sup.disconnected(s2);
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert_eq!(sup.watching().await, std::slice::from_ref(&ra));
    let pid = sup.watcher_pid(&ra).await.expect("running");
    assert!(alive(pid));
    assert_eq!(sup.current_session(), s3);
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_sixty_fifth_watcher_starts_once_another_is_removed() {
    let scratch = Scratch::new("routine-65");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let specs: Vec<RoutineWatchSpec> = (0..65).map(|_| watch_spec(bash("exec sleep 60\n"))).collect();
    sup.sync(specs.clone(), frames.emit()).await;
    let watching = sup.watching().await;
    assert_eq!(watching.len(), routines::MAX_WATCHERS);
    let refused = specs.iter().find(|s| !watching.contains(&s.routine)).unwrap().routine.clone();
    assert!(frames.failures(&refused)[0].contains("at most 64"));
    let gone = watching[0].clone();
    let rest: Vec<RoutineWatchSpec> = specs.into_iter().filter(|s| s.routine != gone).collect();
    sup.sync(rest, frames.emit()).await;
    let now = sup.watching().await;
    assert_eq!(now.len(), 64);
    assert!(now.contains(&refused) && !now.contains(&gone));
    frames.running_pid(&refused, 1).await;
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secrets_are_scrubbed_at_a_watchers_line_cut_and_its_stderr_tails_front_cut() {
    let scratch = Scratch::new("routine-watch-cuts");
    let sup = supervisor(&scratch, RoutineConfig { backoff: Arc::new(|_| Duration::from_secs(60)), ..fast() });
    let frames = Frames::default();
    let secret = "zq7wv9xk3mp2ty8b";
    let mut line = watch_spec(bash("for i in $(seq 5000); do printf %s \"$TOK\"; done\necho\nsleep 60\n"));
    line.env.insert("TOK".into(), secret.into());
    let mut tail = watch_spec(bash("for i in $(seq 5003); do printf %s \"$TOK\" >&2; done\nexit 1\n"));
    tail.env.insert("TOK".into(), secret.into());
    let (rl, rt) = (line.routine.clone(), tail.routine.clone());
    sup.sync(vec![line, tail], frames.emit()).await;
    let event = frames.wait("the long line", SOON, |_| frames.events(&rl).first().cloned()).await;
    let payload = &event.payloads[0];
    assert!(!payload.is_empty() && payload.replace(REDACTED, "").is_empty(), "only markers: {}", &payload[payload.len() - 40..]);
    let failure = frames.wait("the failure", SOON, |_| frames.failures(&rt).first().cloned()).await;
    let said = failure.split_once("code 1: ").expect("its stderr").1;
    assert!(!said.chars().any(|c| c.is_ascii_lowercase() || c.is_ascii_digit()), "a piece of the secret: {said}");
    assert!(!frames.json().contains("zq7w"));
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_all_sweeps_what_no_run_holds_even_when_a_run_outlives_its_wait() {
    let scratch = Scratch::new("routine-sweep-live");
    let sup = supervisor(&scratch, RoutineConfig { stop_wait: Some(Duration::ZERO), grace: Duration::from_millis(800), ..fast() });
    let frames = Frames::default();
    let pidfile = scratch.dir.join("pids");
    let mut slow = order(RoutineScriptStage::Script, bash("trap '' TERM\necho $$ >> \"$PIDS_AT\"\nwhile :; do sleep 0.1; done\n"));
    slow.env.insert("PIDS_AT".into(), pidfile.to_string_lossy().into_owned());
    slow.timeout_ms = 60_000;
    let slow_id = slow.run.clone();
    let live = sup.root().join("runs").join(slow_id.as_str());
    sup.run(slow, frames.emit());
    let pid = pids_from(&pidfile, 1).await[0];
    let stale = sup.root().join("runs").join("run_LEFTOVER");
    std::fs::create_dir_all(&stale).unwrap();
    sup.stop_all().await;
    assert!(!stale.exists(), "what no run holds is swept");
    assert!(live.exists(), "the run still ending keeps its folder");
    assert!(frames.result(&slow_id).await.cancelled);
    dies(pid, "the run that ignored SIGTERM").await;
    let by = Instant::now() + SOON;
    while live.exists() {
        assert!(Instant::now() < by, "the run's own folder went with it");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_run_printed_is_kept_when_an_escaped_process_holds_its_output() {
    let scratch = Scratch::new("routine-escaped");
    let sup = supervisor(&scratch, fast());
    let frames = Frames::default();
    let pidfile = scratch.dir.join("pids");
    let _kill = KillAtEnd(pidfile.clone());
    let mut o = gate(GateMode::Output, bash("echo before\nsetsid sleep 30 &\necho $! >> \"$PIDS_AT\"\n"));
    o.env.insert("PIDS_AT".into(), pidfile.to_string_lossy().into_owned());
    let started = Instant::now();
    let result = run(&sup, &frames, o).await;
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(result.exit_code, Some(0));
    assert_eq!(result.stdout, "before\n");
    assert_eq!(result.gate, Some(GateEvaluation::Triggered { payload: "before".into(), truncated: false }), "never read as a skip");
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_watchers_end_is_seen_even_when_an_escaped_process_holds_its_output() {
    let scratch = Scratch::new("routine-watch-escaped");
    let sup = supervisor(&scratch, RoutineConfig { backoff: Arc::new(|_| Duration::from_secs(60)), ..fast() });
    let frames = Frames::default();
    let pidfile = scratch.dir.join("pids");
    let _kill = KillAtEnd(pidfile.clone());
    let mut spec = watch_spec(bash("echo hi\nsetsid sleep 30 &\necho $! >> \"$PIDS_AT\"\nexit 3\n"));
    spec.env.insert("PIDS_AT".into(), pidfile.to_string_lossy().into_owned());
    let routine = spec.routine.clone();
    sup.sync(vec![spec], frames.emit()).await;
    let failure = frames.wait("the watcher's end", Duration::from_secs(5), |_| frames.failures(&routine).first().cloned()).await;
    assert!(failure.contains("code 3"), "{failure}");
    assert_eq!(frames.events(&routine)[0].payloads, ["hi"]);
    sup.stop_all().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_node_flooded_by_watchers_still_answers_and_beats() {
    let scratch = Scratch::new("routine-node-flood");
    let hub = common::Hub::start().await;
    let mut node = common::NodeProcess::start(&scratch.dir, &hub.address(), common::free_port(), &[("PILL_HEARTBEAT_MS", "300")]);
    hub.hellos(1, Duration::from_secs(60)).await;
    let mut each = watch_spec(bash("exec yes\n"));
    each.coalesce = false;
    let gathered = watch_spec(bash("exec yes\n"));
    let (re, rg) = (each.routine.clone(), gathered.routine.clone());
    hub.send(&HubFrame::RoutineWatchSync(RoutineWatchSync { watches: vec![each, gathered] }));
    let events_of = |seen: &common::Seen, routine: &RoutineId| seen.routines.iter().filter(|f| matches!(f, NodeFrame::RoutineWatchEvent(e) if &e.routine == routine)).count();
    hub.wait("both watchers' events", SOON, |seen| (events_of(seen, &re) > 0 && events_of(seen, &rg) > 0).then_some(())).await;
    let beats = hub.seen(|seen| seen.heartbeats.len());
    let flooded = Instant::now();
    // An order is answered at once.
    hub.create("Still answered", "mock").await;
    assert!(flooded.elapsed() < Duration::from_secs(5), "{:?}", flooded.elapsed());
    // A gate's result too.
    let o = gate(GateMode::Output, bash("echo go\n"));
    let run_id = o.run.clone();
    hub.send(&HubFrame::RoutineScriptRun(o));
    hub.wait("a gate's result", Duration::from_secs(5), |seen| seen.routines.iter().any(|f| matches!(f, NodeFrame::RoutineScriptResult(r) if r.run == run_id)).then_some(())).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let elapsed = flooded.elapsed();
    let beaten = hub.seen(|seen| seen.heartbeats.len()) - beats;
    assert!(beaten as u128 >= elapsed.as_millis() / 300 / 2, "{beaten} heartbeats in {elapsed:?}");
    let most = hub.seen(|seen| events_of(seen, &re).max(events_of(seen, &rg)));
    assert!(most as u64 <= elapsed.as_secs() + 6, "{most} events in {elapsed:?}");
    node.stop();
}
