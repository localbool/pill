#![cfg(unix)]
//! The Muse driver against a stand-in `muse serve` replaying MSP sessions
//! (recorded from a real Muse Code 1.4.x host, plus hand-written error
//! shapes): see fixtures/muse/fake-muse.py.
use futures::StreamExt;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};
use zeron_harness::{
    CancellationToken, Harness, MuseHarness, RunControls, SteerMessage, TurnControl,
};
use zeron_proto::{
    AccessMode, AgentEvent, DoneStatus, HarnessId, RunRequest, SandboxLevel, ToolCall,
    UserInputAnswer, UserInputQuestion,
};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/muse")
}

/// The fake as `muse`, run in place beside the catalog it serves (git keeps
/// it executable). Never a per-test copy: exec'ing a just-written file races
/// another test thread's fork() still holding its write fd (Linux ETXTBSY).
fn harness() -> MuseHarness {
    MuseHarness::new()
        .with_executable(fixtures().join("fake-muse.py"))
        .with_graces(Duration::from_millis(500), Duration::from_millis(500))
}

fn request(dir: &Path, scenario: &str, prompt: &str) -> RunRequest {
    let work = dir.join("work");
    std::fs::create_dir_all(&work).unwrap();
    RunRequest {
        prompt: prompt.into(),
        harness: None,
        model: None,
        reasoning: None,
        model_options: Default::default(),
        cwd: work.display().to_string(),
        sandbox: SandboxLevel::WorkspaceWrite,
        auto_approve: false,
        // Supervised unless a test says otherwise: it exercises the most.
        access: AccessMode::Supervised,
        plan: false,
        resume: None,
        attachments: vec![],
        worktree: None,
        mcp: None,
        bare_system_prompt: None,
        env: [
            (
                "MUSE_FAKE_SCENARIO".to_string(),
                fixtures()
                    .join(format!("{scenario}.ndjson"))
                    .display()
                    .to_string(),
            ),
            ("MUSE_FAKE_LOG".to_string(), dir.display().to_string()),
        ]
        .into_iter()
        .collect(),
        extra_mcp: Vec::new(),
    }
}

struct Controls {
    steer: mpsc::Sender<SteerMessage>,
    interrupt: CancellationToken,
    turn: TurnControl,
    asked: mpsc::UnboundedReceiver<Vec<UserInputQuestion>>,
}

fn controls(answers: Vec<UserInputAnswer>) -> (RunControls, Controls) {
    let (steer, steering) = mpsc::channel(8);
    let (asked_tx, asked) = mpsc::unbounded_channel();
    let interrupt = CancellationToken::new();
    let turn = TurnControl::default();
    (
        RunControls {
            realtime: None,
            execution_lease: None,
            steering,
            interrupt: interrupt.clone(),
            request_input: Box::new(move |questions| {
                // An answer for question "*" answers every question asked.
                let answers: Vec<UserInputAnswer> = answers
                    .iter()
                    .flat_map(|a| {
                        let ids: Vec<String> = if a.question_id == "*" {
                            questions.iter().map(|q| q.id.clone()).collect()
                        } else {
                            vec![a.question_id.clone()]
                        };
                        ids.into_iter().map(|id| UserInputAnswer {
                            question_id: id,
                            labels: a.labels.clone(),
                        })
                    })
                    .collect();
                let _ = asked_tx.send(questions);
                let (tx, rx) = oneshot::channel();
                let _ = tx.send(answers);
                rx
            }),
            turn: turn.clone(),
        },
        Controls {
            steer,
            interrupt,
            turn,
            asked,
        },
    )
}

type Events = futures::stream::BoxStream<'static, Result<AgentEvent, zeron_harness::HarnessError>>;

/// Events up to and including the next `Done`.
async fn turn(stream: &mut Events) -> Vec<AgentEvent> {
    let mut events = Vec::new();
    loop {
        let event = tokio::time::timeout(Duration::from_secs(20), stream.next())
            .await
            .expect("turn timed out")
            .expect("stream ended before Done")
            .unwrap();
        let done = matches!(event, AgentEvent::Done { .. });
        events.push(event);
        if done {
            return events;
        }
    }
}

fn done(events: &[AgentEvent]) -> (DoneStatus, Option<String>, Option<String>) {
    match events.last() {
        Some(AgentEvent::Done {
            status,
            error,
            session_id,
            ..
        }) => (*status, error.clone(), session_id.clone()),
        other => panic!("turn did not end with Done: {other:?}"),
    }
}

fn text(events: &[AgentEvent]) -> String {
    events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::TextDelta { text } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn session_started(events: &[AgentEvent]) -> String {
    events
        .iter()
        .find_map(|e| match e {
            AgentEvent::SessionStarted {
                harness: HarnessId::Muse,
                session_id,
                ..
            } => Some(session_id.clone()),
            _ => None,
        })
        .expect("SessionStarted")
}

fn log(dir: &Path, name: &str) -> Vec<Value> {
    std::fs::read_to_string(dir.join(name))
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn sent<'a>(frames: &'a [Value], method: &str) -> Vec<&'a Value> {
    frames.iter().filter(|f| f["method"] == method).collect()
}

/// The stream ends once steering closes and the runtime is idle.
async fn ends(mut stream: Events, controls: Controls) {
    drop(controls.steer);
    let rest = tokio::time::timeout(Duration::from_secs(10), async {
        let mut rest = Vec::new();
        while let Some(event) = stream.next().await {
            rest.push(event.unwrap());
        }
        rest
    })
    .await
    .expect("runtime did not shut down");
    assert!(
        rest.is_empty(),
        "unexpected events after the last turn: {rest:?}"
    );
}

/// A request's usage Muse reports after the turn it was part of ended is
/// still said, not dropped.
#[tokio::test]
async fn a_usage_frame_after_its_turn_ended_is_still_said() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let prompt = "Respond with the following text: fixture simple ok";
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "late-usage", prompt), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    assert!(!events.iter().any(|e| matches!(e, AgentEvent::Usage { .. })));
    let late = tokio::time::timeout(Duration::from_secs(10), stream.next())
        .await
        .expect("the late usage came")
        .expect("the stream went on")
        .unwrap();
    assert_eq!(
        late,
        AgentEvent::Usage {
            input_tokens: 32350,
            output_tokens: 24,
            cache_read_tokens: None,
            cache_write_tokens: None,
            reasoning_tokens: Some(11),
        }
    );
    ends(stream, controls).await;
}

#[tokio::test]
async fn a_turn_streams_text_and_usage_then_ends_on_turn_completed() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let prompt = "Respond with the following text: fixture simple ok";
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "simple", prompt), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    let session = session_started(&events);
    assert_eq!(text(&events), "fixture simple ok");
    assert!(events.iter().any(|e| matches!(
        e,
        AgentEvent::Usage {
            input_tokens: 32350,
            output_tokens: 24,
            ..
        }
    )));
    assert!(events.iter().any(|e| matches!(
        e,
        AgentEvent::ContextUsage {
            tokens: Some(32374),
            window: Some(1007997)
        }
    )));
    // The account's subscription meters, from `usage/changed` (hand-added to
    // the recording: Muse sends it to opted-in connections only).
    let plan = events
        .iter()
        .find_map(|e| match e {
            AgentEvent::PlanUsage {
                windows,
                plan_label,
            } => Some((windows.clone(), plan_label.clone())),
            _ => None,
        })
        .expect("PlanUsage");
    assert_eq!(plan.1.as_deref(), Some("pro"));
    assert_eq!(plan.0[0].label, "Session");
    assert!((plan.0[0].used_fraction - 0.12).abs() < 1e-6);
    assert_eq!(plan.0[1].label, "Week");
    assert_eq!(
        done(&events),
        (DoneStatus::Completed, None, Some(session.clone()))
    );
    ends(stream, controls).await;

    let launch = log(dir.path(), "launch.ndjson");
    assert_eq!(
        launch[0]["args"],
        serde_json::json!(["serve", "--trust-workspace"])
    );
    assert_eq!(launch[0]["env"]["MUSE_NO_AUTO_UPDATE"], "1");
    let frames = log(dir.path(), "inbound.ndjson");
    let start = sent(&frames, "session/start")[0];
    assert_eq!(start["params"]["sessionId"], session.as_str());
    assert_eq!(start["params"]["approvalMode"], "promptUnmatched");
    assert_eq!(start["params"]["permissionProfile"], ":ask-me");
    assert_eq!(start["params"]["providerId"], "meta");
    let root = std::fs::canonicalize(dir.path().join("work")).unwrap();
    assert_eq!(start["params"]["workspaceRoot"], root.to_str().unwrap());
    let turn_start = sent(&frames, "turn/start")[0];
    assert_eq!(turn_start["params"]["input"][0]["text"], prompt);
    assert_eq!(turn_start["params"]["displayText"], prompt);
    assert_eq!(turn_start["params"]["ifBusy"], "queue");
    assert_eq!(
        turn_start["params"]["workspaceRoots"][0],
        root.to_str().unwrap()
    );
    // Every command carries its own idempotency handle; queries none.
    assert!(
        sent(&frames, "initialize")[0]["params"]
            .get("commandId")
            .is_none()
    );
    assert!(start["params"]["commandId"].is_string());
}

#[tokio::test]
async fn auto_approve_unsandboxes_and_a_runs_own_api_key_reaches_muse() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let mut request = request(dir.path(), "simple", "hi");
    request.auto_approve = true;
    request
        .env
        .insert("META_API_KEY".into(), "from-the-run".into());
    let (run, controls) = controls(vec![]);
    let mut stream = harness.run(request, run).await.unwrap();
    turn(&mut stream).await;
    ends(stream, controls).await;
    let launch = log(dir.path(), "launch.ndjson");
    assert_eq!(
        launch[0]["args"],
        serde_json::json!(["serve", "--trust-workspace", "--disable-sandbox"])
    );
    assert_eq!(launch[0]["env"]["META_API_KEY"], "from-the-run");
    let start = &log(dir.path(), "inbound.ndjson")
        .into_iter()
        .find(|f| f["method"] == "session/start")
        .unwrap();
    assert_eq!(start["params"]["approvalMode"], "allowAll");
    assert_eq!(start["params"]["permissionProfile"], ":unrestricted");
}

#[tokio::test]
async fn an_approval_is_allowed_once_and_a_later_prompt_starts_the_next_turn() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, mut controls) = controls(vec![yes()]);
    let mut stream = harness
        .run(request(dir.path(), "permission", "create the marker"), run)
        .await
        .unwrap();
    let first = turn(&mut stream).await;
    assert!(first.iter().any(|e| matches!(e,
        AgentEvent::ToolCall { call: ToolCall::Exec { command, .. }, .. } if command == "touch muse-approved.txt")));
    assert!(first.iter().any(|e| matches!(
        e,
        AgentEvent::ToolResult {
            is_error: false,
            ..
        }
    )));
    assert_eq!(done(&first).0, DoneStatus::Completed);
    let frames = log(dir.path(), "inbound.ndjson");
    let decide = sent(&frames, "approval/decide")[0];
    assert_eq!(decide["params"]["choiceId"], "allow_once");
    // Supervised: the person was asked first.
    let asked = controls.asked.try_recv().expect("the approval was asked");
    assert_eq!(asked[0].header, "Approve command");
    assert_eq!(
        asked[0].question,
        "Muse wants to run `touch muse-approved.txt`. Allow it?"
    );
    assert!(decide["params"]["requirementId"]["approvalId"].is_string());
    // The host's own approval request was answered.
    assert!(
        frames
            .iter()
            .any(|f| f.get("method").is_none() && f["id"] == 1)
    );

    controls
        .steer
        .send(SteerMessage::text("create a second marker"))
        .await
        .unwrap();
    let second = turn(&mut stream).await;
    assert!(
        matches!(second.first(), Some(AgentEvent::Steered { .. })),
        "the prompt is confirmed before its reply: {second:?}"
    );
    assert_eq!(done(&second).0, DoneStatus::Completed);
    let frames = log(dir.path(), "inbound.ndjson");
    let next = sent(&frames, "turn/start")[1];
    assert_eq!(next["params"]["ifBusy"], "steer");
    assert_eq!(next["params"]["input"][0]["text"], "create a second marker");
    assert_eq!(sent(&frames, "approval/decide").len(), 2);
    ends(stream, controls).await;
}

fn yes() -> UserInputAnswer {
    UserInputAnswer {
        question_id: "*".into(),
        labels: vec!["Yes".into()],
    }
}

/// `mkdir -p out && touch out/…` is one approval of two stages; Muse moves
/// to the second with `approval/updated`, and the turn waits on it.
#[tokio::test]
async fn full_access_decides_every_stage_of_an_approval() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, mut controls) = controls(vec![]);
    let mut request = request(dir.path(), "permission-staged", "create the marker");
    request.access = AccessMode::FullAccess;
    let mut stream = harness.run(request, run).await.unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(done(&events).0, DoneStatus::Completed);
    assert!(
        controls.asked.try_recv().is_err(),
        "full access asks nothing"
    );
    ends(stream, controls).await;
    let frames = log(dir.path(), "inbound.ndjson");
    let decides = sent(&frames, "approval/decide");
    assert_eq!(decides.len(), 2, "one decision per stage, none repeated");
    assert_eq!(decides[0]["params"]["requirementId"]["sourceIndex"], 0);
    assert_eq!(decides[1]["params"]["requirementId"]["sourceIndex"], 1);
    assert!(
        decides
            .iter()
            .all(|d| d["params"]["choiceId"] == "allow_once")
    );
    let launch = log(dir.path(), "launch.ndjson");
    assert_eq!(
        launch[0]["args"],
        serde_json::json!(["serve", "--trust-workspace", "--disable-sandbox"])
    );
    let start = sent(&frames, "session/start")[0];
    assert_eq!(start["params"]["approvalMode"], "allowAll");
    assert_eq!(start["params"]["permissionProfile"], ":unrestricted");
}

#[tokio::test]
async fn supervised_asks_for_each_stage_of_an_approval() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, mut controls) = controls(vec![yes()]);
    let mut stream = harness
        .run(
            request(dir.path(), "permission-staged", "create the marker"),
            run,
        )
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(done(&events).0, DoneStatus::Completed);
    let first = controls.asked.try_recv().unwrap();
    let second = controls.asked.try_recv().unwrap();
    assert_eq!(
        first[0].question,
        "Muse wants to run `mkdir -p out` (step 1 of 2 in `mkdir -p out && touch out/muse-approved.txt`). Allow it?"
    );
    assert!(
        second[0]
            .question
            .contains("`touch out/muse-approved.txt` (step 2 of 2")
    );
    ends(stream, controls).await;
    let frames = log(dir.path(), "inbound.ndjson");
    let decides = sent(&frames, "approval/decide");
    assert_eq!(decides.len(), 2);
    assert_eq!(decides[1]["params"]["requirementId"]["sourceIndex"], 1);
}

#[tokio::test]
async fn a_stop_interrupts_the_turn_in_place() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    assert!(harness.stops_turn_in_place());
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "interrupt", "sleep first"), run)
        .await
        .unwrap();
    let started = tokio::time::timeout(Duration::from_secs(10), stream.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(matches!(started, AgentEvent::SessionStarted { .. }));
    controls.turn.stop_turn();
    let events = turn(&mut stream).await;
    assert_eq!(
        done(&events),
        (DoneStatus::Interrupted, None, done(&events).2)
    );
    let frames = log(dir.path(), "inbound.ndjson");
    let turn_id = sent(&frames, "turn/start")[0]["params"]["commandId"].clone();
    assert_eq!(
        sent(&frames, "turn/interrupt")[0]["params"]["turnId"],
        turn_id
    );
    // The runtime is still up: nothing more until steering closes.
    assert!(
        tokio::time::timeout(Duration::from_millis(300), stream.next())
            .await
            .is_err()
    );
    ends(stream, controls).await;
}

#[tokio::test]
async fn a_teardown_interrupt_ends_the_turn_and_the_runtime() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "interrupt", "sleep first"), run)
        .await
        .unwrap();
    stream.next().await.unwrap().unwrap();
    controls.interrupt.cancel();
    let events = turn(&mut stream).await;
    assert_eq!(done(&events).0, DoneStatus::Interrupted);
    assert!(
        tokio::time::timeout(Duration::from_secs(10), stream.next())
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn a_subagent_is_a_spawn_chip_with_its_result() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "subagent", "spawn one"), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    let chip = events
        .iter()
        .find_map(|e| match e {
            AgentEvent::ToolCall {
                id,
                call: ToolCall::Unknown { name, .. },
            } if name.starts_with("Agent: ") => Some((id.clone(), name.clone())),
            _ => None,
        })
        .expect("spawn chip");
    assert_eq!(chip.1, "Agent: Reply with exactly: Hello");
    // Its own spawn tool row is not repeated.
    assert!(!events.iter().any(|e| matches!(e,
        AgentEvent::ToolCall { call: ToolCall::Unknown { name, .. }, .. } if name == "subagent_spawn")));
    assert_eq!(done(&events).0, DoneStatus::Completed);
    ends(stream, controls).await;
}

#[tokio::test]
async fn a_stored_session_is_resumed() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let mut request = request(dir.path(), "resume", "again");
    request.resume = Some("old-session".into());
    let (run, controls) = controls(vec![]);
    let mut stream = harness.run(request, run).await.unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(session_started(&events), "old-session");
    assert_eq!(text(&events), "Back again.");
    assert_eq!(done(&events).2.as_deref(), Some("old-session"));
    ends(stream, controls).await;
    let frames = log(dir.path(), "inbound.ndjson");
    let resume = sent(&frames, "session/resume")[0];
    assert_eq!(resume["params"]["sessionId"], "old-session");
    assert_eq!(resume["params"]["excludeItems"], true);
    assert_eq!(
        sent(&frames, "session/setApprovalMode")[0]["params"]["mode"],
        "promptUnmatched"
    );
    assert!(sent(&frames, "session/start").is_empty());
}

#[tokio::test]
async fn a_session_muse_no_longer_has_starts_fresh_with_a_notice() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let mut request = request(dir.path(), "resume-missing", "again");
    request.resume = Some("gone-session".into());
    let (run, controls) = controls(vec![]);
    let mut stream = harness.run(request, run).await.unwrap();
    let events = turn(&mut stream).await;
    // The note says what happened to the reply in plain words: no session id
    // and none of Muse's own error text (both stay in the log).
    let notices: Vec<&str> = events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::Error { message } => Some(message.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(
        notices,
        [
            "Muse couldn't restore the earlier session, so this reply starts a new one without the conversation so far"
        ],
        "{events:?}"
    );
    // Said before SessionStarted: pill shows only such an error as a note.
    let notice = events
        .iter()
        .position(|e| matches!(e, AgentEvent::Error { .. }))
        .unwrap();
    let started = events
        .iter()
        .position(|e| matches!(e, AgentEvent::SessionStarted { .. }))
        .unwrap();
    assert!(notice < started, "{events:?}");
    assert_ne!(session_started(&events), "gone-session");
    assert_eq!(text(&events), "Fresh start.");
    assert_eq!(done(&events).0, DoneStatus::Completed);
    ends(stream, controls).await;
}

/// Muse refusing to reopen a stored session for any reason but its being
/// gone ends the run in plain words: no method name, error kind or session
/// id, and no fresh session (the next message tries the stored one again).
/// Muse's own reason stays, so a limit still reads as one.
#[tokio::test]
async fn a_session_muse_refuses_to_reopen_ends_the_run_in_plain_words() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let mut request = request(dir.path(), "resume-refused", "again");
    request.resume = Some("kept-session".into());
    let (run, controls) = controls(vec![]);
    let mut stream = harness.run(request, run).await.unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(events.len(), 1, "{events:?}");
    let (status, error, session) = done(&events);
    assert_eq!(status, DoneStatus::Errored);
    assert_eq!(session, None);
    let error = error.unwrap();
    assert_eq!(
        error,
        "Muse couldn't reopen the earlier session (usage limit reached), so this message \
         wasn't answered. The next message tries again"
    );
    assert_eq!(
        zeron_proto::run_errors::provider_problem(&error),
        Some(zeron_proto::run_errors::ProviderProblem::LimitReached)
    );
    // Nothing follows the one Done: no second Done from the teardown.
    ends(stream, controls).await;
    let frames = log(dir.path(), "inbound.ndjson");
    assert!(sent(&frames, "session/start").is_empty());
}

/// A run Muse fails before its first turn (here a refused `session/start`)
/// ends in exactly one `Done` with Muse's reason, not the engine's
/// "harness stream ended without Done", and with no session, so nothing
/// that never started is stored. Muse's words stay, so a sign-in still
/// reads as one.
#[tokio::test]
async fn a_refused_session_start_ends_the_run_with_its_reason() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "start-refused", "go"), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(events.len(), 1, "{events:?}");
    let (status, error, session) = done(&events);
    assert_eq!(status, DoneStatus::Errored);
    assert_eq!(session, None);
    let error = error.unwrap();
    assert!(error.contains("not signed in: run muse login"), "{error}");
    assert!(!error.contains("without Done"), "{error}");
    assert_eq!(
        zeron_proto::run_errors::provider_problem(&error),
        Some(zeron_proto::run_errors::ProviderProblem::SignedOut)
    );
    // Nothing follows the one Done: no second Done from the teardown.
    ends(stream, controls).await;
    let frames = log(dir.path(), "inbound.ndjson");
    assert!(sent(&frames, "turn/start").is_empty());
}

/// A Muse Code build that cannot take session MCP servers (`initialize`
/// grants no `sessionMcp`) refuses a run that needs Zeron's server in one
/// `Done` with why in plain words, and never opens a session that would
/// answer without its tools.
#[tokio::test]
async fn a_build_without_session_mcp_refuses_a_run_that_needs_its_tools() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let mut request = request(dir.path(), "no-session-mcp", "go");
    request.mcp = Some(zeron_proto::McpServer {
        name: "zeron".into(),
        command: "/opt/zeron/zeron".into(),
        args: vec!["mcp".into()],
        env: Default::default(),
        ..Default::default()
    });
    let (run, controls) = controls(vec![]);
    let mut stream = harness.run(request, run).await.unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(events.len(), 1, "{events:?}");
    let (status, error, session) = done(&events);
    assert_eq!(status, DoneStatus::Errored);
    assert_eq!(session, None);
    let error = error.unwrap();
    assert!(error.contains("can't load the tools this thread needs (zeron)"), "{error}");
    assert!(error.contains("Update Muse Code"), "{error}");
    ends(stream, controls).await;
    let frames = log(dir.path(), "inbound.ndjson");
    assert!(sent(&frames, "session/start").is_empty());
    assert!(sent(&frames, "turn/start").is_empty());
}

/// The same on reopening a stored session: refused before `session/resume`,
/// so the stored session is kept for the next message, never reopened
/// without its tools.
#[tokio::test]
async fn a_build_without_session_mcp_refuses_to_reopen_a_session_that_needs_its_tools() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let mut request = request(dir.path(), "no-session-mcp", "again");
    request.resume = Some("kept-session".into());
    request.extra_mcp = vec![zeron_proto::McpServer {
        name: "plugin-focus".into(),
        command: "/bin/server".into(),
        args: vec![],
        env: Default::default(),
        ..Default::default()
    }];
    let (run, controls) = controls(vec![]);
    let mut stream = harness.run(request, run).await.unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(events.len(), 1, "{events:?}");
    let (status, error, session) = done(&events);
    assert_eq!(status, DoneStatus::Errored);
    assert_eq!(session, None);
    let error = error.unwrap();
    assert!(error.contains("can't load the tools this thread needs (plugin-focus)"), "{error}");
    ends(stream, controls).await;
    let frames = log(dir.path(), "inbound.ndjson");
    assert!(sent(&frames, "session/resume").is_empty());
    assert!(sent(&frames, "session/start").is_empty());
    assert!(sent(&frames, "turn/start").is_empty());
}

/// A run interrupted while Muse is still opening its session (here
/// `session/start` never answered) ends in exactly one `Done`:
/// `Interrupted`, no error, and no session, so nothing that never started
/// is stored.
#[tokio::test]
async fn an_interrupt_before_the_first_turn_ends_the_run_once() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "start-slow", "go"), run)
        .await
        .unwrap();
    // Interrupt only once Muse holds the `session/start` it won't answer.
    tokio::time::timeout(Duration::from_secs(10), async {
        // Skip lines that don't parse: one may still be half written.
        while !std::fs::read_to_string(dir.path().join("inbound.ndjson"))
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .any(|frame| frame["method"] == "session/start")
        {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("session/start was never sent");
    controls.interrupt.cancel();
    let events = turn(&mut stream).await;
    assert_eq!(events.len(), 1, "{events:?}");
    assert_eq!(done(&events), (DoneStatus::Interrupted, None, None));
    // Nothing follows the one Done: no second Done from the teardown.
    ends(stream, controls).await;
    let frames = log(dir.path(), "inbound.ndjson");
    assert!(sent(&frames, "turn/start").is_empty());
}

/// Muse dying before its first turn ends the run in one `Done` that names
/// the crash and its last words.
#[tokio::test]
async fn a_crash_before_the_first_turn_reports_muses_last_words() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "crash-opening", "go"), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(events.len(), 1, "{events:?}");
    let (status, error, session) = done(&events);
    assert_eq!(status, DoneStatus::Errored);
    assert_eq!(session, None);
    let error = error.unwrap();
    assert!(error.contains("Muse exited unexpectedly"), "{error}");
    assert!(
        error.contains("could not open its session store"),
        "{error}"
    );
    ends(stream, controls).await;
}

#[tokio::test]
async fn a_crash_mid_turn_reports_muses_last_words() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, _controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "crash", "go"), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    let (status, error, _) = done(&events);
    assert_eq!(status, DoneStatus::Errored);
    let error = error.unwrap();
    assert!(error.contains("Muse exited unexpectedly"), "{error}");
    assert!(error.contains("lost its session store"), "{error}");
}

#[tokio::test]
async fn a_refused_prompt_ends_its_turn_with_the_reason() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "refused", "go"), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    let (status, error, _) = done(&events);
    assert_eq!(status, DoneStatus::Errored);
    assert!(error.unwrap().contains("usage limit reached"));
    ends(stream, controls).await;
}

#[tokio::test]
async fn a_question_goes_to_the_user_and_back() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, mut controls) = controls(vec![UserInputAnswer {
        question_id: "q1".into(),
        labels: vec!["Changed".into()],
    }]);
    let mut stream = harness
        .run(request(dir.path(), "question", "ask me"), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    let asked = controls.asked.recv().await.unwrap();
    assert_eq!(asked[0].question, "Which files?");
    assert_eq!(asked[0].options, ["All", "Changed"]);
    assert!(!asked[0].multi_select);
    assert_eq!(text(&events), "Checked the changed files.");
    let frames = log(dir.path(), "inbound.ndjson");
    let answer = sent(&frames, "userInput/answer")[0];
    assert_eq!(answer["params"]["userInputId"], "ask-1");
    assert_eq!(
        answer["params"]["answers"],
        serde_json::json!([{"questionId":"q1","selectedLabel":"Changed"}])
    );
    ends(stream, controls).await;
}

#[tokio::test]
async fn a_question_closed_unanswered_is_cancelled_not_answered() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    // No answers: the person closed the questions.
    let (run, controls) = controls(vec![]);
    let mut stream = harness
        .run(request(dir.path(), "question-dismissed", "ask me"), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(text(&events), "Went ahead without an answer.");
    let frames = log(dir.path(), "inbound.ndjson");
    assert!(sent(&frames, "userInput/answer").is_empty());
    let cancel = sent(&frames, "userInput/cancel")[0];
    assert_eq!(cancel["params"]["userInputId"], "ask-1");
    ends(stream, controls).await;
}

#[tokio::test]
async fn models_come_from_a_read_only_host() {
    let harness = harness();
    let catalog = harness.model_catalog(true).await.unwrap();
    assert_eq!(
        catalog
            .models
            .iter()
            .map(|m| m.id.as_str())
            .collect::<Vec<_>>(),
        ["muse-spark-1.2", "muse-spark-1.3"]
    );
    assert_eq!(catalog.models[0].label, "Muse Spark");
    assert_eq!(catalog.models[1].label, "Muse Spark 1.3");
    assert_eq!(catalog.models[0].reasoning_levels.len(), 5);
}

#[tokio::test]
async fn a_title_runs_on_a_read_only_host_and_ends_with_its_turn() {
    let dir = tempfile::tempdir().unwrap();
    let harness = harness();
    let (run, _controls) = controls(vec![]);
    let mut stream = harness
        .run_title(request(dir.path(), "simple", "fix the login bug"), run)
        .await
        .unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(done(&events).0, DoneStatus::Completed);
    // A title run takes no steering: the stream ends with its one turn.
    assert!(
        tokio::time::timeout(Duration::from_secs(10), stream.next())
            .await
            .unwrap()
            .is_none()
    );
    let launch = log(dir.path(), "launch.ndjson");
    assert_eq!(
        launch[0]["args"],
        serde_json::json!([
            "serve",
            "--disable-shell",
            "--disable-write",
            "--no-session-log"
        ])
    );
    let frames = log(dir.path(), "inbound.ndjson");
    assert_eq!(
        sent(&frames, "session/start")[0]["params"]["approvalMode"],
        "denyUnmatched"
    );
    let prompt = sent(&frames, "turn/start")[0]["params"]["input"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(prompt.starts_with(zeron_harness::TITLE_INSTRUCTIONS));
    assert!(prompt.contains("fix the login bug"));
}

/// A steer stays at its step boundary until a real Muse host has shown that
/// a stop keeps its background work and doesn't abort a turn that is only
/// writing (Codex's background commands stayed open and did just that).
#[test]
fn a_steer_does_not_stop_the_turn() {
    assert!(!MuseHarness::new().steer_stops_tool());
}

/// A host's own configuration folder for Muse (`$XDG_CONFIG_HOME`) whose
/// `muse/settings.json` names `servers` as its own MCP servers.
fn host_config(dir: &Path, servers: &[&str]) -> PathBuf {
    let xdg = dir.join("xdg-config");
    std::fs::create_dir_all(xdg.join("muse")).unwrap();
    let mcp: serde_json::Map<String, Value> = servers
        .iter()
        .map(|name| ((*name).to_owned(), serde_json::json!({"command": "/bin/host-server"})))
        .collect();
    std::fs::write(
        xdg.join("muse/settings.json"),
        serde_json::json!({"schema_version": 1, "mcpServers": mcp}).to_string(),
    )
    .unwrap();
    xdg
}

/// A run's session MCP server as the node passes it (a hub-proxied one).
fn session_server(name: &str) -> zeron_proto::McpServer {
    zeron_proto::McpServer {
        name: name.into(),
        command: "/opt/pill/pill-node".into(),
        args: vec!["mcp-proxy".into()],
        env: Default::default(),
        ..Default::default()
    }
}

/// Muse Code 1.5.0 refuses a session whose MCP server shares a name with
/// one of its host's (`$XDG_CONFIG_HOME/muse/settings.json`). With the host
/// settings filtered of the clash (the node's per-thread overlay), the
/// session starts with every session server, the hub's `perplexity` too.
#[tokio::test]
async fn a_session_starts_with_its_servers_when_the_host_settings_are_filtered() {
    let dir = tempfile::tempdir().unwrap();
    let xdg = host_config(dir.path(), &["legacy-notes"]);
    let mut request = request(dir.path(), "mcp-conflict-start", "go");
    request.env.insert("XDG_CONFIG_HOME".into(), xdg.display().to_string());
    request.mcp = Some(session_server("zeron"));
    request.extra_mcp = vec![session_server("perplexity")];
    let (run, controls) = controls(vec![]);
    let mut stream = harness().run(request, run).await.unwrap();
    let events = turn(&mut stream).await;
    let (status, error, _) = done(&events);
    assert_eq!(status, DoneStatus::Completed, "{error:?}");
    assert_eq!(text(&events), "fixture simple ok");
    ends(stream, controls).await;
    let checked = log(dir.path(), "mcp_check.ndjson");
    assert_eq!(checked.len(), 1, "{checked:?}");
    assert_eq!(checked[0]["session"], serde_json::json!(["perplexity", "zeron"]));
    assert_eq!(checked[0]["clashes"], serde_json::json!([]));
}

/// A clash left in the host's settings (in any case) or a plugin's: the
/// run ends in one `Done` naming the session servers it passed, never
/// answering with a server silently dropped.
#[tokio::test]
async fn a_residual_host_mcp_clash_fails_the_start_naming_the_session_servers() {
    let dir = tempfile::tempdir().unwrap();
    let xdg = host_config(dir.path(), &["Perplexity", "legacy-notes"]);
    let mut request = request(dir.path(), "mcp-conflict-start", "go");
    request.env.insert("XDG_CONFIG_HOME".into(), xdg.display().to_string());
    request.mcp = Some(session_server("zeron"));
    request.extra_mcp = vec![session_server("perplexity")];
    let (run, controls) = controls(vec![]);
    let mut stream = harness().run(request, run).await.unwrap();
    let events = turn(&mut stream).await;
    assert_eq!(events.len(), 1, "{events:?}");
    let (status, error, session) = done(&events);
    assert_eq!(status, DoneStatus::Errored);
    assert_eq!(session, None);
    let error = error.unwrap();
    assert!(error.contains("session MCP server name conflicts with a host or plugin server"), "{error}");
    assert!(error.contains("session MCP servers passed: perplexity, zeron"), "{error}");
    assert!(!error.contains("without Done"), "{error}");
    ends(stream, controls).await;
    let frames = log(dir.path(), "inbound.ndjson");
    assert!(sent(&frames, "turn/start").is_empty());
    let start = sent(&frames, "session/start")[0];
    let passed = start["params"]["config"]["mcpServers"].as_object().unwrap();
    assert!(passed.contains_key("perplexity"), "the hub's server is passed, never dropped");
}

/// The same on reopening a stored session: filtered host settings let it
/// reopen with its servers; a clash left is said with the servers passed,
/// the stored session kept for the next message, never started afresh.
#[tokio::test]
async fn a_session_resumes_with_filtered_host_settings_and_a_clash_is_said() {
    // Filtered: reopened with its servers.
    {
        let dir = tempfile::tempdir().unwrap();
        let xdg = host_config(dir.path(), &["legacy-notes"]);
        let mut request = request(dir.path(), "mcp-conflict-resume", "again");
        request.env.insert("XDG_CONFIG_HOME".into(), xdg.display().to_string());
        request.resume = Some("old-session".into());
        request.extra_mcp = vec![session_server("perplexity")];
        let (run, controls) = controls(vec![]);
        let mut stream = harness().run(request, run).await.unwrap();
        let events = turn(&mut stream).await;
        assert_eq!(text(&events), "Back again.");
        assert_eq!(done(&events).2.as_deref(), Some("old-session"));
        ends(stream, controls).await;
    }
    // A clash left: said, the stored session kept.
    {
        let dir = tempfile::tempdir().unwrap();
        let xdg = host_config(dir.path(), &["perplexity"]);
        let mut request = request(dir.path(), "mcp-conflict-resume", "again");
        request.env.insert("XDG_CONFIG_HOME".into(), xdg.display().to_string());
        request.resume = Some("old-session".into());
        request.extra_mcp = vec![session_server("perplexity")];
        let (run, controls) = controls(vec![]);
        let mut stream = harness().run(request, run).await.unwrap();
        let events = turn(&mut stream).await;
        assert_eq!(events.len(), 1, "{events:?}");
        let (status, error, session) = done(&events);
        assert_eq!(status, DoneStatus::Errored);
        assert_eq!(session, None);
        let error = error.unwrap();
        assert!(error.contains("session MCP servers passed: perplexity"), "{error}");
        assert!(!error.contains("old-session"), "no session id in the run's words: {error}");
        ends(stream, controls).await;
        let frames = log(dir.path(), "inbound.ndjson");
        assert!(sent(&frames, "session/start").is_empty(), "the stored session is kept");
        assert!(sent(&frames, "turn/start").is_empty());
    }
}
