//! `Host::probe`: a channel's plugin run on its own to try what was pasted
//! (`channel.check`). It is configured `check_only` with the secrets in
//! memory and no webhook address, in a throwaway folder that is gone after,
//! whatever the answer; its process is ended; and nothing of the running
//! channels, or of the book, is touched.
//!
//! Run with `cargo test -p pill-plugin --test probe`.

mod common;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use common::*;
use pill_plugin::host::{Host, Options, ProbeError};
use pill_plugin::protocol::HealthState;
use serde_json::{json, Value};

/// A plugin that says, in its health, what it was configured with; with
/// the setting `mute`, it never answers `health`. Each process writes its
/// pid to the setting `pids`'s folder.
fn prober(dir: &Path) -> PathBuf {
    let to = dir.join("prober");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::copy(fixture("texter").join("icon.svg"), to.join("icon.svg")).unwrap();
    let manifest = json!({
        "spec": 2,
        "id": "dev.test.prober",
        "name": "A prober",
        "version": "0.1.0",
        "kind": "channel",
        "publisher": "tests",
        "icon": "icon.svg",
        "run": { "command": "node", "args": ["main.mjs"] },
        "capabilities": { "addresses": [{ "kind": "username", "pattern": "@[a-z0-9_]{2,20}", "example": "@someone" }], "audience": "contacts", "send": ["text"], "check_only": true },
        "auth": [{ "name": "token", "kind": "secret", "label": "Token" }],
        "permissions": {}
    });
    std::fs::write(to.join("pill-plugin.json"), manifest.to_string()).unwrap();
    let main = r#"
import { createInterface } from "node:readline";
import { writeFileSync, existsSync } from "node:fs";
let config = null;
const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const handlers = {
  configure: async (params) => {
    config = params;
    if (params.settings?.slow) await new Promise((done) => setTimeout(done, params.settings.slow));
    if (params.settings?.pids) writeFileSync(`${params.settings.pids}/${process.pid}`, "");
    writeFileSync(`${params.data_dir}/touched`, "x");
    return {};
  },
  health: async () => {
    if (config.settings?.mute) return new Promise(() => {});
    if (config.settings?.slow) await new Promise((done) => setTimeout(done, config.settings.slow));
    const said = { check_only: config.check_only === true, token: config.secrets?.token ?? null, webhook_url: config.webhook_url ?? null, home: process.env.HOME === config.data_dir, folder: existsSync(`${config.data_dir}/touched`) };
    return { state: config.secrets?.token ? "ok" : "needs_setup", reason: JSON.stringify(said), account_label: "@prober", lines: [{ address: "+15550000001", kind: "phone", shared: true, status: "active" }] };
  },
  stop: async () => (setImmediate(() => process.exit(0)), {}),
};
createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const handler = handlers[message.method];
  if (!handler) return write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } });
  try { write({ jsonrpc: "2.0", id: message.id, result: await handler(message.params ?? {}) }); }
  catch (err) { write({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: String(err.message ?? err) } }); }
}).on("close", () => process.exit(0));
"#;
    std::fs::write(to.join("main.mjs"), main).unwrap();
    to
}

/// The throwaway folders of this process's probes still on disk.
fn probe_folders() -> Vec<PathBuf> {
    let mine = format!("pill-probe-{}-", std::process::id());
    std::fs::read_dir(std::env::temp_dir()).unwrap().flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with(&mine)).map(|entry| entry.path()).collect()
}

/// Whether a process is still there.
fn alive(pid: &str) -> bool {
    std::process::Command::new("kill").args(["-0", pid]).stderr(std::process::Stdio::null()).status().is_ok_and(|status| status.success())
}

fn pids(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_probe_runs_the_plugin_on_its_own_check_only_and_leaves_nothing_behind() {
    let data = scratch("probe");
    let package = prober(&data);
    let pid_dir = data.join("pids");
    std::fs::create_dir_all(&pid_dir).unwrap();
    let book = Arc::new(StandInBook::default());
    let host = Host::new(book.clone(), Options { built_in_programs: vec![programs()], ..Options::default() });
    let mut channel = spec("check", &package, &data);
    channel.settings = json!({ "pids": pid_dir.display().to_string() });

    // Pasted: given in memory, check-only, no webhook address, its own
    // folder (and HOME); answered with what it found.
    let mut secrets = serde_json::Map::new();
    secrets.insert("token".into(), Value::String("probe-token-123".into()));
    let health = host.probe(channel.clone(), secrets).await.expect("probed");
    assert_eq!(health.state, HealthState::Ok);
    let said: Value = serde_json::from_str(health.reason.as_deref().unwrap()).unwrap();
    assert_eq!(said, json!({ "check_only": true, "token": "probe-token-123", "webhook_url": null, "home": true, "folder": true }));
    assert_eq!(health.account_label.as_deref(), Some("@prober"));
    assert_eq!((health.lines.len(), health.lines[0].shared, health.lines[0].status.as_deref()), (1, true, Some("active")));
    // Gone after: its folder, its process; nothing running, nothing in
    // the book, and the channel's own folder never made.
    assert!(probe_folders().is_empty(), "{:?}", probe_folders());
    let started = pids(&pid_dir);
    assert_eq!(started.len(), 1);
    until("the probed process ended", || (!alive(&started[0])).then_some(())).await;
    assert!(host.running().is_empty());
    assert!(book.health().is_empty() && book.received().is_empty(), "the book is never told");
    assert!(!channel.data_dir.exists(), "the channel's own folder is never made");

    // Without the key: what it says, and nothing left either.
    let health = host.probe(channel.clone(), serde_json::Map::new()).await.expect("probed");
    assert_eq!(health.state, HealthState::NeedsSetup);
    assert!(probe_folders().is_empty());

    // One that does not say it honours `check_only`: never started.
    let uncheckable = data.join("uncheckable");
    std::fs::create_dir_all(&uncheckable).unwrap();
    for file in ["icon.svg", "main.mjs"] {
        std::fs::copy(package.join(file), uncheckable.join(file)).unwrap();
    }
    let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(package.join("pill-plugin.json")).unwrap()).unwrap();
    manifest["capabilities"].as_object_mut().unwrap().remove("check_only");
    std::fs::write(uncheckable.join("pill-plugin.json"), manifest.to_string()).unwrap();
    let before = pids(&pid_dir).len();
    let mut plain = spec("check", &uncheckable, &data);
    plain.settings = json!({ "pids": pid_dir.display().to_string() });
    let refused = host.probe(plain, serde_json::Map::new()).await;
    assert!(matches!(refused, Err(ProbeError::NotCheckable)), "{refused:?}");
    assert_eq!(pids(&pid_dir).len(), before, "never started");
    assert!(probe_folders().is_empty());

    // One that never answers: timed out, its process ended and its folder
    // gone all the same.
    let mut mute = channel.clone();
    mute.settings = json!({ "pids": pid_dir.display().to_string(), "mute": true });
    let started = tokio::time::Instant::now();
    let refused = host.probe(mute, serde_json::Map::new()).await;
    assert!(matches!(refused, Err(ProbeError::TimedOut)), "{refused:?}");
    // One deadline for configure and health together, and no graceful stop
    // after it: about 15 s, never 15 s twice.
    assert!(started.elapsed() < Duration::from_secs(18), "one bound: {:?}", started.elapsed());
    assert!(probe_folders().is_empty(), "{:?}", probe_folders());
    for pid in pids(&pid_dir) {
        until("every probed process ended", || (!alive(&pid)).then_some(())).await;
    }

    // Slow at each step, each well within 15 s: one deadline for both, so
    // it times out at about 15 s, where a deadline each would answer.
    let mut slow = channel.clone();
    slow.settings = json!({ "pids": pid_dir.display().to_string(), "slow": 10_000 });
    let started = tokio::time::Instant::now();
    let refused = host.probe(slow, serde_json::Map::new()).await;
    assert!(matches!(refused, Err(ProbeError::TimedOut)), "{refused:?}");
    assert!(started.elapsed() >= Duration::from_secs(14) && started.elapsed() < Duration::from_secs(18), "one shared deadline: {:?}", started.elapsed());
    assert!(probe_folders().is_empty());

    // A program that is not there: said, and nothing left.
    let missing = data.join("missing");
    std::fs::create_dir_all(&missing).unwrap();
    std::fs::copy(package.join("icon.svg"), missing.join("icon.svg")).unwrap();
    let mut manifest: Value = serde_json::from_str(&std::fs::read_to_string(package.join("pill-plugin.json")).unwrap()).unwrap();
    manifest["run"] = json!({ "command": "pill-no-such-program" });
    std::fs::write(missing.join("pill-plugin.json"), manifest.to_string()).unwrap();
    let refused = host.probe(spec("check", &missing, &data), serde_json::Map::new()).await;
    assert!(matches!(refused, Err(ProbeError::Spawn(_))), "{refused:?}");
    assert!(probe_folders().is_empty());

    // The template as shipped (and so any channel made from it) says it
    // honours a check: started, answered, and nothing left behind.
    let template = pill_dir().join("plugins/template-channel");
    let mut secrets = serde_json::Map::new();
    secrets.insert("token".into(), Value::String("template-token-123".into()));
    let checked = spec("template-check", &template, &data);
    let health = host.probe(checked.clone(), secrets).await.expect("the template is checkable");
    assert_eq!(health.state, HealthState::Ok, "{health:?}");
    let health = host.probe(checked.clone(), serde_json::Map::new()).await.expect("the template is checkable");
    assert_eq!(health.state, HealthState::NeedsSetup, "{health:?}");
    assert!(probe_folders().is_empty(), "{:?}", probe_folders());
    assert!(!checked.data_dir.exists(), "the channel's own folder is never made");
    assert!(host.running().is_empty() && book.health().is_empty() && book.received().is_empty(), "nothing running, the book never told");
}
