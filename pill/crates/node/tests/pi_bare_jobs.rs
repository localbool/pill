//! System jobs (naming, a dictation cleanup) on Pi, through the node itself:
//! the hub's order, the job's read-only run as the node asks for it, the
//! engine, and the `pi` it starts (a fake one, `fake-pi-standby.py`). Pi
//! cannot ask before it does anything, so its chats never run read-only; a
//! system job does, since its `pi` is started with no tool at all.

#![cfg(unix)]

mod common;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use common::*;
use pill_proto::wire::{AskHarness, AskLane, HarnessAnswer, HubFrame, TurnAuth, WarmHarness};

const SOON: Duration = Duration::from_secs(60);

const SYSTEM: &str = "Name the thread in a few words.";

/// The engine's own fake `pi --mode rpc`: it writes its arguments to
/// `FAKE_PI_ARGV`, and any prompt it is sent to `FAKE_PI_PROMPT_MARK`.
fn fake_pi() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../crates/harness/tests/fixtures/fake-pi-standby.py").canonicalize().expect("the fake pi")
}

fn job(id: &str, lane: AskLane, prompt: &str) -> AskHarness {
    AskHarness {
        id: id.into(),
        harness: "pi".into(),
        model: None,
        effort: None,
        system: SYSTEM.into(),
        prompt: prompt.into(),
        auth: TurnAuth::Account { grant: None },
        api_models: Vec::new(),
        token: None,
        read_only_thread: None,
        lane: Some(lane),
        keep_session: false,
        session_id: None,
        session_thread: None,
    }
}

async fn answer(hub: &Hub, node: &NodeProcess, id: &'static str) -> HarnessAnswer {
    let answer = hub.wait("the system job's answer", SOON, move |seen| seen.harness_answers.iter().find(|a| a.id == id).cloned()).await;
    assert!(answer.error.is_none(), "{answer:?}\n{}", node.log_tail());
    answer
}

/// The arguments the last `pi` was started with, once it has said them;
/// taken away, so the next one's are its own.
async fn started_with(argv: &Path, node: &NodeProcess) -> Vec<String> {
    let by = Instant::now() + SOON;
    loop {
        if let Some(args) = std::fs::read_to_string(argv).ok().and_then(|text| serde_json::from_str(&text).ok()) {
            std::fs::remove_file(argv).unwrap();
            return args;
        }
        assert!(Instant::now() < by, "no pi was started\n{}", node.log_tail());
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn has_no_tools(args: &[String]) {
    for flag in ["--no-session", "--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-approve", "--no-mcp"] {
        assert!(args.iter().any(|arg| arg == flag), "no {flag}: {args:?}");
    }
    assert!(!args.iter().any(|arg| arg == "--extension" || arg == "--skill"), "{args:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_system_job_runs_on_pi_with_no_tools_cold_and_on_a_standby() {
    let scratch = Scratch::new("pi-bare-jobs");
    let (pi, argv, prompted) = (fake_pi(), scratch.dir.join("argv.json"), scratch.dir.join("prompted"));
    let hub = Hub::start().await;
    let node = NodeProcess::start(
        &scratch.dir,
        &hub.address(),
        free_port(),
        &[("PI_EXECUTABLE", pi.to_str().unwrap()), ("FAKE_PI_ARGV", argv.to_str().unwrap()), ("FAKE_PI_PROMPT_MARK", prompted.to_str().unwrap())],
    );
    hub.hellos(1, SOON).await;

    // Cold, as a thread's naming runs.
    assert!(hub.send(&HubFrame::AskHarness(job("ask:naming:1", AskLane::Background, "fix the login redirect"))));
    let named = answer(&hub, &node, "ask:naming:1").await;
    assert_eq!(named.text.as_deref(), Some(format!("system:{SYSTEM}|reply:fix the login redirect").as_str()));
    has_no_tools(&started_with(&argv, &node).await);
    std::fs::remove_file(&prompted).expect("it was asked");

    // Warmed: its `pi` is started, and asked nothing yet.
    let cleanup = job("ask:cleanup:1", AskLane::Interactive, "um the words");
    assert!(hub.send(&HubFrame::WarmHarness(WarmHarness { id: "warm:cleanup:1".into(), ..WarmHarness::of_ask(&cleanup) })));
    has_no_tools(&started_with(&argv, &node).await);
    let by = Instant::now() + SOON;
    while !node.log().contains("standby: opened") {
        assert!(Instant::now() < by, "no standby was kept\n{}", node.log_tail());
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!prompted.exists(), "a warm asks nothing");

    // The job it was warmed for runs on it: no other `pi` is started.
    assert!(hub.send(&HubFrame::AskHarness(cleanup)));
    let cleaned = answer(&hub, &node, "ask:cleanup:1").await;
    assert_eq!(cleaned.text.as_deref(), Some(format!("system:{SYSTEM}|reply:um the words").as_str()));
    assert!(!argv.exists(), "run on its standby");
}
