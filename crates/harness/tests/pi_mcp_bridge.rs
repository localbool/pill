//! Hill-Climb 5A-Pi: the production Pi MCP bridge (`src/pi/mcp.mjs`) in
//! front of a stdio server that has the hub's own meta-tools (`tool_find`,
//! `tool_run`), as Pill's does. The fixture asserts each behavior; see its
//! header for the list.

/// `pill_call_tool` forwards a tool the server does not list through
/// `tool_run` (its answer verbatim), normalizes names, takes off
/// `pill_call_tool`/`tool_run` envelopes, and recovers a name with the call
/// run into it; `pill_search_tools` searches through `tool_find` (deduped,
/// hints rewritten, one line of eager tools within 300 B); `tool_find` and
/// `tool_run` are never Pi tools at any catalog size (Hill-Climb 6A); a
/// server without them behaves as before.
#[tokio::test]
async fn pi_mcp_bridge_forwards_unlisted_calls_and_searches_through_the_hub() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        tokio::process::Command::new("node")
            .arg(root.join("tests/fixtures/pi-mcp-bridge-test.mjs"))
            .arg(root.join("src/pi/mcp.mjs"))
            .kill_on_drop(true)
            .output(),
    )
    .await
    .expect("Pi MCP bridge must close all subprocesses")
    .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
