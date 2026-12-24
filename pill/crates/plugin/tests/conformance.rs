//! The conformance test run against the built-in Sendblue plugin (with a
//! stand-in Sendblue, never the real one), the template, the legacy
//! webhook fixture, the stand-in speaker, and a plugin that gets everything
//! wrong, each failure named.

mod common;

use common::*;
use pill_plugin::conformance::{run, Options};
use serde_json::json;

fn show(report: &pill_plugin::conformance::Report) {
    eprint!("{}", report.text());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_sendblue_plugin_passes_against_a_stand_in_sendblue() {
    let sendblue = StandInSendblue::start();
    let mut options = Options { built_in: true, built_in_programs: vec![programs()], allow: vec!["127.0.0.1".into()], ..Options::default() };
    options.settings.insert("base_url".into(), json!(sendblue.url()));
    options.settings.insert("from_number".into(), json!("+15550000002"));
    options.secrets.insert("api_key_id".into(), KEY_ID.into());
    options.secrets.insert("api_secret".into(), SECRET.into());
    let report = run(&pill_dir().join("plugins/sendblue"), options).await;
    show(&report);
    assert!(report.passed(), "{:?}", report.failed());
    // Every send went to the stand-in, from the line set, with the key.
    let sent = sendblue.sent();
    assert_eq!(sent.len(), 4, "{sent:?}");
    assert!(sent.iter().all(|body| body["number"] == "+15550000001" && body["from_number"] == "+15550000002"), "{sent:?}");
    assert_eq!(sent[0]["content"], "A conformance test message.");
    // Spec 2: each file went up as bytes first, and its message by what
    // the upload answered, never by an address the test made up.
    assert_eq!(sent[1]["media_url"], "https://cdn.sendblue.co/uploads/conformance");
    assert!(sent.iter().all(|body| !body.to_string().contains("files.invalid")), "{sent:?}");
    let uploads = sendblue.uploads();
    assert_eq!(uploads.len(), 3, "a voice note, an image and a file");
    let names: Vec<String> = uploads.iter().map(|seen| String::from_utf8_lossy(&seen.body).into_owned()).collect();
    for (name, mime) in [("conformance.ogg", "audio/ogg"), ("conformance.png", "image/png"), ("conformance.pdf", "application/pdf")] {
        assert!(names.iter().any(|body| body.contains(&format!("filename=\"{name}\"")) && body.contains(&format!("Content-Type: {mime}"))), "{name} was not uploaded as {mime}");
    }
    // The PDF went by `path` (as the hub sends a file) and the others by
    // `data`: each came up whole.
    let bodies: Vec<&[u8]> = uploads.iter().map(|seen| seen.body.as_slice()).collect();
    let holds = |needle: &[u8]| bodies.iter().any(|body| body.windows(needle.len()).any(|window| window == needle));
    assert!(holds(b"%PDF-1.4\n%%EOF\n"), "the PDF by path came up whole");
    assert!(holds(b"\x89PNG\r\n\x1a\n"), "the PNG by data came up whole");
    assert!(holds(b"OpusHead"), "the voice note by data came up whole");
    let names: Vec<&str> = report.checks.iter().map(|check| check.name.as_str()).collect();
    for wanted in ["says how it is (health)", "sends text", "sends voice_note", "inbound by socket", "reached only the hosts it declared", "stops when asked"] {
        assert!(names.contains(&wanted), "{wanted} was not checked: {names:?}");
    }
    // It takes no webhooks, so none is tried on it.
    assert!(!names.iter().any(|name| name.contains("webhook")), "{names:?}");
    // A stream the stand-in will not open never makes it fail.
    assert!(!names.contains(&"stays up"), "{names:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_sendblue_plugin_with_a_wrong_key_needs_setup_and_its_sends_fail_in_sendblues_words() {
    let sendblue = StandInSendblue::start();
    let mut options = Options { built_in: true, built_in_programs: vec![programs()], allow: vec!["127.0.0.1".into()], ..Options::default() };
    options.settings.insert("base_url".into(), json!(sendblue.url()));
    options.secrets.insert("api_key_id".into(), KEY_ID.into());
    options.secrets.insert("api_secret".into(), "not-the-secret".into());
    let report = run(&pill_dir().join("plugins/sendblue"), options).await;
    show(&report);
    let health = report.checks.iter().find(|check| check.name == "says how it is (health)").unwrap();
    assert!(health.detail.starts_with("needs_setup") && health.detail.contains("refused the key"), "{health:?}");
    let text = report.checks.iter().find(|check| check.name == "sends text").unwrap();
    assert!(!text.ok && text.detail.contains("refused the key") && !text.detail.contains("not-the-secret"), "{text:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_its_stand_in_allowed_the_sendblue_plugin_is_refused_the_host() {
    let sendblue = StandInSendblue::start();
    let mut options = Options { built_in: true, built_in_programs: vec![programs()], ..Options::default() };
    options.settings.insert("base_url".into(), json!(sendblue.url()));
    let report = run(&pill_dir().join("plugins/sendblue"), options).await;
    show(&report);
    let reached = report.checks.iter().find(|check| check.name == "reached only the hosts it declared").unwrap();
    assert!(!reached.ok && reached.detail.contains("127.0.0.1"), "{reached:?}");
    assert!(sendblue.sent().is_empty(), "nothing got past the proxy");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_package_that_says_it_is_built_in_and_was_not_shipped_does_not_start() {
    let sendblue = StandInSendblue::start();
    let mut options = Options { built_in: false, built_in_programs: vec![programs()], allow: vec!["127.0.0.1".into()], ..Options::default() };
    options.settings.insert("base_url".into(), json!(sendblue.url()));
    let report = run(&pill_dir().join("plugins/sendblue"), options).await;
    show(&report);
    let started = report.checks.iter().find(|check| check.name == "starts and takes configure").unwrap();
    assert!(!started.ok && started.detail.contains("built in"), "{started:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_template_passes() {
    let report = run(&pill_dir().join("plugins/template-channel"), Options::default()).await;
    show(&report);
    assert!(report.passed(), "{:?}", report.failed());
    let names: Vec<&str> = report.checks.iter().map(|check| check.name.as_str()).collect();
    assert!(names.contains(&"inbound by poll"), "{names:?}");
    // It takes no webhooks, so none is tried on it.
    assert!(!names.iter().any(|name| name.contains("webhook")), "{names:?}");
}

/// The template's `backfill`: a channel it runs answers with nothing missed
/// (its provider calls are stubs) and keeps no cursor for it; the same
/// program configured only to check the keys refuses one (1005).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_template_backfills_nothing_and_refuses_a_backfill_in_a_check() {
    use pill_plugin::book::{ChannelSpec, Source};
    use pill_plugin::host::{Host, Options as HostOptions};
    use pill_plugin::manifest::Package;
    use pill_plugin::protocol::{code, method, HealthState};
    use std::sync::Arc;
    use std::time::Duration;

    let dir = scratch("template-backfill");
    let data = dir.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let template = pill_dir().join("plugins/template-channel");
    let package = Package::open(&template).unwrap();
    assert!(package.manifest.capabilities.backfill, "the template says it backfills");
    let book = Arc::new(StandInBook::default());
    book.secret_is("template/token", "template-token-123");
    let host = Host::new(book.clone(), HostOptions { restart: false, restarts_most: 0, ..HostOptions::default() });
    let settings = json!({ "base_url": "https://api.example.com" });
    let spec = ChannelSpec {
        id: "template".into(),
        package: template.clone(),
        source: Source::File,
        approved: package.manifest.permissions.clone(),
        settings: settings.clone(),
        secrets: vec![("token".into(), "template/token".into())],
        own_address: None,
        data_dir: data.clone(),
    };
    let health = host.start(spec).await.expect("the template starts");
    assert_eq!(health.state, HealthState::Ok, "{health:?}");

    // Running: nothing was missed, so nothing is passed on and no cursor kept.
    assert_eq!(host.backfill("template", 0).await.expect("a running template backfills"), 0);
    assert!(book.received().is_empty(), "{:?}", book.received());
    assert!(!data.join("cursor.json").exists(), "a backfill keeps no cursor");

    // The same program configured again, only to check the keys: refused.
    let process = host.process("template").expect("the template runs");
    let check = json!({ "channel": "template", "settings": settings, "secrets": { "token": "template-token-123" }, "data_dir": data, "check_only": true });
    process.call(method::CONFIGURE, check, Duration::from_secs(10)).await.expect("it takes a check");
    let refused = process.call(method::BACKFILL, json!({ "since": 0 }), Duration::from_secs(10)).await.expect_err("a check backfills nothing");
    assert_eq!(refused.code, code::REFUSED, "{refused:?}");
    assert!(refused.message.contains("nothing is backfilled"), "{refused:?}");

    assert_eq!(host.stop("template").await, Some(true), "it stops when asked");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The legacy webhook path, kept by a fixture for the tests only: verified
/// samples become messages and a wrong proof never reaches it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_legacy_webhook_fixture_passes() {
    let report = run(&fixture("webhook-channel"), Options::default()).await;
    show(&report);
    assert!(report.passed(), "{:?}", report.failed());
    let names: Vec<&str> = report.checks.iter().map(|check| check.name.as_str()).collect();
    for wanted in ["webhook sample 4 is taken and becomes no message", "a webhook with a wrong proof never reaches it"] {
        assert!(names.contains(&wanted), "{wanted}: {names:?}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_stand_in_speaker_passes_speaking_to_the_member_alone_in_two_voices() {
    let report = run(&fixture("speaker"), Options::default()).await;
    show(&report);
    assert!(report.passed(), "{:?}", report.failed());
    let names: Vec<&str> = report.checks.iter().map(|check| check.name.as_str()).collect();
    for wanted in ["lists its voices", "speaks in the voice Bright", "refuses a voice it does not have", "sends speech", "resolves a device address"] {
        assert!(names.contains(&wanted), "{wanted}: {names:?}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_broken_plugin_fails_and_each_failure_is_named() {
    let report = run(&fixture("broken"), Options::default()).await;
    show(&report);
    assert!(!report.passed());
    let failed = report.failed();
    for wanted in [
        "says how it is (health)",
        "sends text",
        "webhook sample 1 becomes a message",
        "answers a call it does not know as not supported (-32601)",
        "reached only the hosts it declared",
        "stays up",
        "stops when asked",
    ] {
        assert!(failed.contains(&wanted), "{wanted} should have failed: {failed:?}");
    }
    let reached = report.checks.iter().find(|check| check.name == "reached only the hosts it declared").unwrap();
    assert!(reached.detail.contains("undeclared.example.net"), "{reached:?}");
    // What it got right is not called wrong.
    for passed in ["manifest is sound", "starts and takes configure", "resolves a phone address", "a webhook with a wrong proof never reaches it"] {
        assert!(!failed.contains(&passed), "{passed} should have passed: {failed:?}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unsound_manifest_is_named_and_nothing_is_run() {
    let dir = scratch("unsound");
    std::fs::write(dir.join("icon.svg"), "not an svg").unwrap();
    let manifest = json!({
        "spec": 1, "id": "Not DNS", "name": "x", "version": "1", "kind": "channel", "publisher": "p", "icon": "icon.svg",
        "run": { "command": "./missing" },
        "capabilities": { "addresses": [{ "kind": "phone", "pattern": "[0-9]+", "example": "abc" }], "audience": "groups", "send": ["text"], "receive": ["text"], "inbound": "webhook" },
        "permissions": { "network": ["Bad Host"] }
    });
    std::fs::write(dir.join("pill-plugin.json"), manifest.to_string()).unwrap();
    let report = run(&dir, Options::default()).await;
    show(&report);
    assert_eq!(report.failed(), vec!["manifest is sound"]);
    let detail = &report.checks[0].detail;
    for wanted in ["not reverse-DNS", "MAJOR.MINOR.PATCH", "is not an SVG", "does not match its pattern", "group_id", "public_webhook", "webhook_secret", "not a host name"] {
        assert!(detail.contains(wanted), "{wanted}: {detail}");
    }
}
