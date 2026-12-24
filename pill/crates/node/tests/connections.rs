//! A connection checked on the node's machine, against a stand-in hub: the
//! node says it takes checks in its hello, and answers each
//! `check_connection` with what its CLI or MCP server said. A reader is
//! never run.
//!
//! Every tool here is a shell script in the test's own folder, named by its
//! absolute path: the node names no tool itself.

// Unix only: its one test checks stand-ins that are shell scripts.
#![cfg(unix)]

mod common;

use std::path::Path;
use std::time::Duration;

use common::*;
use pill_proto::rows::ConnectionBackend;
use pill_proto::wire::{ConnectionCheckFrame, ConnectionCheckOrder, ConnectionCheckOutcome, HubFrame, Settings, CONNECTION_CHECK_FEATURE};
use pill_proto::{ConnectionId, McpServer, ProjectId};

const SOON: Duration = Duration::from_secs(60);

fn script(dir: &Path, name: &str, body: &str) -> String {
    std::fs::create_dir_all(dir).unwrap();
    let path = dir.join(name);
    write_executable(&path, format!("#!/bin/sh\n{body}\n"));
    path.to_string_lossy().into_owned()
}

fn order(id: &str, backend: ConnectionBackend, projects: Option<Vec<ProjectId>>) -> HubFrame {
    HubFrame::CheckConnection(ConnectionCheckOrder {
        id: id.into(),
        connection: ConnectionId::parse("con_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap(),
        version: 1,
        backend,
        projects,
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_node_checks_a_connections_cli_mcp_server_and_reader_when_asked() {
    let scratch = Scratch::new("connection-checks");
    let bin = scratch.dir.join("bin");
    let tool = script(&bin, "sample-tool", r#"case "$1" in status) exit 0 ;; whoami) echo "not logged in" >&2; exit 1 ;; esac; exit 4"#);
    let ran = scratch.dir.join("reader-ran");
    let reader = script(&bin, "sample-reader", &format!("touch {}; exit 0", ran.display()));
    let server = script(
        &bin,
        "sample-mcp",
        r#"while IFS= read -r line; do
  case "$line" in
    *'"initialize"'*) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}}}}' ;;
    *'"tools/list"'*) echo '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"lookup"}]}}' ;;
  esac
done"#,
    );

    let project = ProjectId::parse("prj_01ARZ3NDEKTSV4RRFFQ69G5FA1").unwrap();
    let other = ProjectId::parse("prj_01ARZ3NDEKTSV4RRFFQ69G5FA2").unwrap();
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    let features = hub.wait("the hello", SOON, |seen| seen.hellos.first().map(|hello| hello.features.clone())).await;
    assert!(features.iter().any(|feature| feature == CONNECTION_CHECK_FEATURE), "{features:?}");

    // Its MCP server, as the hub's settings name it.
    let settings = Settings {
        id: "settings-1".into(),
        mcp_servers: vec![
            McpServer { name: "lookups".into(), target: server.clone(), on: true, projects: Vec::new() },
            McpServer { name: "project-lookups".into(), target: server.clone(), on: true, projects: vec![project.clone()] },
        ],
        ..Settings::default()
    };
    let applied = hub.order("settings-1", &HubFrame::Settings(settings)).await;
    assert!(applied.ok, "{applied:?}");

    let answer = |id: &'static str| move |seen: &common::Seen| -> Option<ConnectionCheckFrame> { seen.connections.get(id).cloned() };
    let cli = |program: &str, health: &[&str]| ConnectionBackend::Cli {
        program: program.into(),
        health_cmd: health.iter().map(|arg| (*arg).to_owned()).collect(),
        skill: None,
    };

    assert!(hub.send(&order("check-1", cli(&tool, &[&tool, "status"]), None)));
    let ok = hub.wait("the CLI's check", SOON, answer("check-1")).await;
    assert_eq!((ok.outcome, ok.reason), (ConnectionCheckOutcome::Ok, None));

    assert!(hub.send(&order("check-2", cli(&tool, &[&tool, "whoami"]), None)));
    let signs = hub.wait("a check that asks to sign in", SOON, answer("check-2")).await;
    assert_eq!(signs.outcome, ConnectionCheckOutcome::SignIn, "{signs:?}");

    let absent = bin.join("absent-tool").to_string_lossy().into_owned();
    assert!(hub.send(&order("check-3", cli(&absent, &[]), None)));
    let broken = hub.wait("a missing CLI", SOON, answer("check-3")).await;
    assert_eq!(broken.outcome, ConnectionCheckOutcome::Broken);
    assert_eq!(broken.reason, Some(format!("{absent} is not installed on this machine")));

    let mcp = |tool: &str| ConnectionBackend::Mcp { server: "lookups".into(), health_tool: Some(tool.into()) };
    assert!(hub.send(&order("check-4", mcp("lookup"), None)));
    assert_eq!(hub.wait("the MCP server's check", SOON, answer("check-4")).await.outcome, ConnectionCheckOutcome::Ok);
    assert!(hub.send(&order("check-5", mcp("write"), None)));
    let lacking = hub.wait("a missing tool", SOON, answer("check-5")).await;
    assert_eq!(lacking.outcome, ConnectionCheckOutcome::Broken, "{lacking:?}");

    // A project's own server, for that project's connection alone.
    let scoped = ConnectionBackend::Mcp { server: "project-lookups".into(), health_tool: None };
    assert!(hub.send(&order("check-6", scoped.clone(), Some(vec![project.clone()]))));
    assert_eq!(hub.wait("the project's server", SOON, answer("check-6")).await.outcome, ConnectionCheckOutcome::Ok);
    assert!(hub.send(&order("check-7", scoped, Some(vec![other]))));
    assert_eq!(hub.wait("another project's look", SOON, answer("check-7")).await.outcome, ConnectionCheckOutcome::Broken);

    // A reader is not run here.
    assert!(hub.send(&order("check-8", ConnectionBackend::Reader, None)));
    let refused = hub.wait("the reader's check", SOON, answer("check-8")).await;
    assert_eq!((refused.outcome, refused.reason.as_deref()), (ConnectionCheckOutcome::Broken, Some("reader checks are not supported yet")));
    assert!(!ran.exists() && !reader.is_empty());
    node.stop();
}
