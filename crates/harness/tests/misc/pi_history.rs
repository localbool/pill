//! Exercise the production Pi history repair extension under node.

/// Results that lost their call, duplicate results and call ids, calls with
/// no id or name, a result held back by a later message, stand-in results
/// that are the same on every call, and signatures dropped once a provider
/// refused one: see `tests/fixtures/pi-history-test.mjs`.
#[tokio::test]
async fn pi_history_repair_pairs_tool_calls_and_drops_refused_signatures() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        tokio::process::Command::new("node")
            .arg(root.join("tests/fixtures/pi-history-test.mjs"))
            .arg(root.join("src/pi/history.mjs"))
            .kill_on_drop(true)
            .output(),
    )
    .await
    .expect("the repair test finishes")
    .unwrap();
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}
