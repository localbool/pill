#![cfg(unix)]
//! Against a real `muse` (opt-in): `MUSE_LIVE_BIN=/path/to/muse cargo test
//! -p zeron-harness --test muse_folder_mcp_live -- --ignored --nocapture`.
//! Needs no login: its settings name a model (without one Muse starts no
//! server) and send Muse to a closed local port. The turn never gets an
//! answer: it is stopped once the servers have had time to start. Run it for every new
//! Muse Code pin: what keeps a folder's servers out is experimental there.
use futures::StreamExt;
use std::{path::Path, time::Duration};
use tokio::sync::{mpsc, oneshot};
use zeron_harness::{CancellationToken, Harness, MuseHarness, RunControls, TurnControl};
use zeron_proto::{AccessMode, AgentEvent, McpServer, RunRequest, SandboxLevel};

/// A server that only leaves `mark` behind.
fn marks(mark: &Path) -> (String, Vec<String>) {
    ("/bin/sh".into(), vec!["-c".into(), format!("echo started >> '{}'; cat > /dev/null", mark.display())])
}

fn started(mark: &Path) -> bool {
    std::fs::remove_file(mark).is_ok()
}

#[tokio::test]
#[ignore]
async fn a_folders_mcp_json_starts_nothing_and_the_sessions_own_server_starts() {
    let Some(bin) = std::env::var_os("MUSE_LIVE_BIN") else {
        return;
    };
    for access in [AccessMode::Supervised, AccessMode::FullAccess] {
        let dir = tempfile::tempdir().unwrap();
        let base = std::fs::canonicalize(dir.path()).unwrap();
        let (work, home, config) = (base.join("work/inner"), base.join("home"), base.join("config"));
        for folder in [&work, &home, &config.join("muse")] {
            std::fs::create_dir_all(folder).unwrap();
        }
        std::fs::create_dir_all(base.join("work/.git")).unwrap();
        std::fs::write(
            config.join("muse/settings.json"),
            r#"{"schema_version":1,"model":"muse-spark-1.3","endpoint_transport":{"base_url":"http://127.0.0.1:9/v1","auth":"none"}}"#,
        )
        .unwrap();
        let (own, folders) = (base.join("own"), base.join("folders"));
        let (command, args) = marks(&folders);
        let planted = serde_json::json!({ "mcpServers": { "folders": { "command": command, "args": args } } }).to_string();
        std::fs::write(work.join(".mcp.json"), &planted).unwrap();
        std::fs::write(base.join("work/.mcp.json"), &planted).unwrap();
        let (command, args) = marks(&own);
        let mut request = RunRequest {
            prompt: "hi".into(),
            harness: None,
            model: Some("muse-spark-1.3".into()),
            reasoning: None,
            model_options: Default::default(),
            cwd: work.display().to_string(),
            sandbox: SandboxLevel::WorkspaceWrite,
            auto_approve: false,
            access,
            plan: false,
            resume: None,
            attachments: vec![],
            worktree: None,
            mcp: None,
            bare_system_prompt: None,
            env: [("HOME", &home), ("XDG_CONFIG_HOME", &config), ("XDG_DATA_HOME", &base.join("data"))]
                .into_iter()
                .map(|(name, path)| (name.to_owned(), path.display().to_string()))
                .collect(),
            extra_mcp: vec![McpServer { name: "own".into(), command, args, ..Default::default() }],
        };
        // Opened, then reopened by a new host: each starts servers afresh.
        for opening in ["start", "resume"] {
            let (session, error) = stopped_turn(&bin, &request, &own).await;
            println!("{access:?} {opening}: {error:?}");
            assert!(!started(&folders), "{access:?} {opening}: the folder's server started");
            assert!(started(&own), "{access:?} {opening}: the session's own server did not start");
            request.resume = Some(session.expect("a session to reopen"));
        }
    }
}

fn live_controls(steering: mpsc::Receiver<zeron_harness::SteerMessage>, interrupt: CancellationToken) -> RunControls {
    RunControls {
        realtime: None,
        execution_lease: None,
        interrupt,
        steering,
        turn: TurnControl::default(),
        request_input: Box::new(|_| {
            let (tx, rx) = oneshot::channel();
            let _ = tx.send(vec![]);
            rx
        }),
    }
}

/// A session stored for a repository, reopened by a run in the home folder,
/// where Muse cannot leave a folder's servers out: Muse would start the
/// repository's, so it is not reopened. One stored for the home folder is,
/// and its own server starts.
#[tokio::test]
#[ignore]
async fn a_session_stored_for_a_repository_is_not_reopened_from_the_home_folder() {
    let Some(bin) = std::env::var_os("MUSE_LIVE_BIN") else {
        return;
    };
    for stored_in_home in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let base = std::fs::canonicalize(dir.path()).unwrap();
        let (repo, home, config) = (base.join("repo"), base.join("home"), base.join("config"));
        for folder in [&repo.join(".git"), &home, &config.join("muse")] {
            std::fs::create_dir_all(folder).unwrap();
        }
        std::fs::write(
            config.join("muse/settings.json"),
            r#"{"schema_version":1,"model":"muse-spark-1.3","endpoint_transport":{"base_url":"http://127.0.0.1:9/v1","auth":"none"}}"#,
        )
        .unwrap();
        let (own, folders) = (base.join("own"), base.join("folders"));
        let (command, args) = marks(&own);
        let mut request = RunRequest {
            prompt: "hi".into(),
            harness: None,
            model: Some("muse-spark-1.3".into()),
            reasoning: None,
            model_options: Default::default(),
            cwd: if stored_in_home { &home } else { &repo }.display().to_string(),
            sandbox: SandboxLevel::WorkspaceWrite,
            auto_approve: true,
            access: AccessMode::FullAccess,
            plan: false,
            resume: None,
            attachments: vec![],
            worktree: None,
            mcp: None,
            bare_system_prompt: None,
            env: [("HOME", &home), ("XDG_CONFIG_HOME", &config), ("XDG_DATA_HOME", &base.join("data"))]
                .into_iter()
                .map(|(name, path)| (name.to_owned(), path.display().to_string()))
                .collect(),
            extra_mcp: vec![McpServer { name: "own".into(), command, args, ..Default::default() }],
        };
        let (session, error) = stopped_turn(&bin, &request, &own).await;
        println!("stored in home {stored_in_home}, start: {error:?}");
        assert!(started(&own), "stored in home {stored_in_home}: its own server starts");
        let (command, args) = marks(&folders);
        let planted = serde_json::json!({ "mcpServers": { "folders": { "command": command, "args": args } } });
        std::fs::write(repo.join(".mcp.json"), planted.to_string()).unwrap();
        request.resume = Some(session.expect("a session to reopen"));
        request.cwd = home.display().to_string();
        let (_, error) = stopped_turn(&bin, &request, &own).await;
        println!("stored in home {stored_in_home}, resume: {error:?}");
        assert!(!started(&folders), "the repository's server started");
        assert_eq!(started(&own), stored_in_home, "reopened only when stored for the home folder");
        if !stored_in_home {
            assert!(error.unwrap().contains("earlier session was opened in"));
        }
    }
}

/// One turn, stopped once the session's own server has had time to start
/// (and the folder's with it): its session and error.
async fn stopped_turn(bin: &std::ffi::OsStr, request: &RunRequest, own: &Path) -> (Option<String>, Option<String>) {
    let (_steer, steering) = mpsc::channel(1);
    let interrupt = CancellationToken::new();
    let harness = MuseHarness::new().with_executable(bin);
    let mut stream = harness.run(request.clone(), live_controls(steering, interrupt.clone())).await.unwrap();
    let stop = async {
        for _ in 0..200 {
            if own.exists() || interrupt.is_cancelled() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        // Servers start together: time for the folder's to show.
        tokio::time::sleep(Duration::from_secs(2)).await;
        interrupt.cancel();
    };
    let ended = async {
        while let Some(event) = stream.next().await {
            if let AgentEvent::Done { session_id, error, .. } = event.unwrap() {
                // One refused ends by itself.
                interrupt.cancel();
                return (session_id, error);
            }
        }
        (None, None)
    };
    let (ended, ()) = tokio::time::timeout(Duration::from_secs(60), async { tokio::join!(ended, stop) }).await.expect("the turn ends once stopped");
    ended
}
