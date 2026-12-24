//! The SDK's conformance and fault-injection checks every provider passes,
//! run against `pill-sandbox-modal` through a gRPC stand-in (tests/support)
//! whose every fault is the SDK's `MockApi`'s.

mod support;

use pill_sandbox_modal::proto;
use pill_sandbox_sdk::testing::{conformance, MockApi, Plugin, Reply};
use support::{method, ok, Bridge};

const TOKEN_ID: &str = "ak-conform0id0987";
const TOKEN_SECRET: &str = "as-conform0secret0zyx";

/// A Modal with one running sandbox, `sb-1`.
fn modal() -> (MockApi, Bridge, Plugin) {
    let mock = MockApi::start(|req| match method(req) {
        "SandboxWait" => ok(&proto::SandboxWaitResponse { result: None }),
        "SandboxGetTaskId" => ok(&proto::SandboxGetTaskIdResponse { task_id: Some("ta-1".into()), task_result: None }),
        "AppGetOrCreate" => ok(&proto::AppGetOrCreateResponse { app_id: "ap-1".into() }),
        _ => Reply::error(404, "not_found", "no such sandbox"),
    });
    let bridge = Bridge::start(&mock);
    let plugin = Plugin::new(env!("CARGO_BIN_EXE_pill-sandbox-modal"))
        .env("MODAL_SERVER_URL", &bridge.url)
        .env("PILL_SANDBOX_MODAL_POLL_MS", "10")
        .env("PILL_SANDBOX_MODAL_EXEC_WAIT_MS", "2000")
        .secret("MODAL_TOKEN_ID", TOKEN_ID)
        .secret("MODAL_TOKEN_SECRET", TOKEN_SECRET);
    (mock, bridge, plugin)
}

#[test]
fn modal_passes_the_sdk_conformance_checks() {
    let (mock, _bridge, plugin) = modal();
    assert_eq!(plugin.run(&["status", "--", "sb-1"]).json["state"], "running");
    conformance::ids_are_checked_first(&plugin, &mock, &["status", "stop", "kill", "destroy", "exec", "sync", "endpoint"]);
    // Protocol v1.2: 402 is `payment_required` and 429 `rate_limited`.
    // (`destroy`, `kill`, `count` and `list` take a sandbox or an app not
    // there as done: they are checked for the faults alone, below.)
    for args in [&["status", "--", "sb-1"][..], &["stop", "--", "sb-1"], &["endpoint", "--port", "41932", "--", "sb-1"], &["create", "--image", "default", "--thread", "t"]] {
        conformance::refusals_are_json(&plugin, &mock, args, true);
        conformance::broken_answers_are_json(&plugin, &mock, args);
        conformance::no_secret_is_echoed(&plugin, &mock, args);
    }
    for args in [&["destroy", "--", "sb-1"][..], &["count"], &["list"], &["exec", "--", "sb-1", "true"]] {
        conformance::broken_answers_are_json(&plugin, &mock, args);
        conformance::no_secret_is_echoed(&plugin, &mock, args);
    }
    conformance::answers_within_its_time(&plugin, &mock, &["create", "--image", "default", "--thread", "t"], 5);
}

#[test]
fn a_bad_id_or_a_gpu_modal_has_not_never_reaches_modal() {
    let (mock, _bridge, plugin) = modal();
    mock.forget();
    for args in [&["create", "--image", "default", "--thread", "t", "--gpu", "A10G"][..], &["create", "--image", "default", "--thread", "t", "--size", "huge"], &["endpoint", "--", "-rf", "--port", "1"], &["exec", "--", "a\nb", "true"]] {
        let out = plugin.run(args);
        assert_eq!(out.code, 2, "{args:?}: {}", out.stdout);
    }
    assert!(mock.seen().is_empty(), "{:?}", mock.seen());
}
