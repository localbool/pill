//! The SDK's conformance and fault-injection checks every provider passes,
//! run against `pill-sandbox-morph` and a stand-in Morph Cloud.

use pill_sandbox_sdk::testing::{conformance, MockApi, Plugin, Reply};
use serde_json::json;

const KEY: &str = "morph_sdk_test_9a8b7c6d";

/// A Morph Cloud with one running instance, and a size's snapshot ready.
fn morph() -> (MockApi, Plugin) {
    let mock = MockApi::start(|req| match (req.method.as_str(), req.path()) {
        ("GET", "/instance/morphvm_1") => Reply::json(200, json!({ "id": "morphvm_1", "status": "ready" })),
        ("GET", "/snapshot") => Reply::json(200, json!({ "data": [{ "id": "snapshot_1", "status": "ready", "digest": "pill-base-2v-8g-32g" }] })),
        _ => Reply::json(404, json!({ "detail": "Not Found" })),
    });
    let plugin = Plugin::new(env!("CARGO_BIN_EXE_pill-sandbox-morph"))
        .env("MORPH_API_URL", &mock.url)
        .env("PILL_SANDBOX_MORPH_POLL_MS", "10")
        .env("PILL_SANDBOX_MORPH_RESUME_WAIT_MS", "2000")
        .env("PILL_SANDBOX_MORPH_DEADLINE_MS", "3000")
        .secret("MORPH_API_KEY", KEY);
    (mock, plugin)
}

#[test]
fn morph_passes_the_sdk_conformance_checks() {
    let (mock, plugin) = morph();
    assert_eq!(plugin.run(&["status", "--", "morphvm_1"]).json["state"], "running");
    conformance::ids_are_checked_first(&plugin, &mock, &["status", "stop", "kill", "destroy", "resume", "exec", "sync", "endpoint"]);
    // Protocol v1.2: 402 is `payment_required` and 429 `rate_limited`.
    for args in [&["status", "--", "morphvm_1"][..], &["stop", "--", "morphvm_1"], &["resume", "--", "morphvm_1"], &["exec", "--", "morphvm_1", "true"], &["create", "--image", "default", "--thread", "t"], &["count"]] {
        conformance::refusals_are_json(&plugin, &mock, args, true);
        conformance::broken_answers_are_json(&plugin, &mock, args);
        conformance::no_secret_is_echoed(&plugin, &mock, args);
    }
    for args in [&["destroy", "--", "morphvm_1"][..], &["list"], &["endpoint", "--public", "--port", "80", "--", "morphvm_1"]] {
        conformance::broken_answers_are_json(&plugin, &mock, args);
        conformance::no_secret_is_echoed(&plugin, &mock, args);
    }
    conformance::answers_within_its_time(&plugin, &mock, &["resume", "--", "morphvm_1"], 5);
    conformance::answers_within_its_time(&plugin, &mock, &["create", "--image", "default", "--thread", "t"], 5);
}

#[test]
fn a_size_morph_has_not_is_refused_before_anything_is_asked() {
    let (mock, plugin) = morph();
    mock.forget();
    for args in [&["create", "--image", "default", "--thread", "t", "--size", "max"][..], &["create", "--image", "default", "--thread", "t", "--vcpu", "9"], &["create", "--image", "default", "--thread", "t", "--gpu", "T4"]] {
        let out = plugin.run(args);
        assert_eq!(out.code, 2, "{args:?}: {}", out.stdout);
    }
    assert_eq!(plugin.run(&["describe"]).json["capabilities"], json!({ "endpoint": false, "resume": true }));
    assert!(mock.seen().is_empty(), "{:?}", mock.seen());
}
