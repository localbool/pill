//! A helper's shared service, started again after an update.
//!
//! Your Browser's `bsk` keeps one service for the whole machine, started by
//! whichever call came first. It leaves by itself only once no browser is
//! connected, so where the browser stays open an update of the program
//! would leave the old version's service running, and agents may not
//! restart it. [`renew`], after each reading of how the helper stands (the
//! hub's own checks among them), stops it with the manifest's `stop_args`
//! and lets the health check start it from what is installed now:
//!
//! - once for each version installed: the one its service was last started
//!   from is kept in [`KEPT`], so a restart of the node forgets nothing;
//! - only when every browser the helper lists says it has no session open.
//!   Stopping the service closes an agent's window and ends its session, so
//!   a count left unsaid is taken for one open;
//! - only while no call of Pill's runs in it ([`in_use`]). One asked
//!   meanwhile waits until it is back.
//!
//! Pairings are the helper's own, on disk: the browser connects again by
//! itself. Left alone: a program that is not one of Pill's installs, a
//! service each profile has of its own, one this node starts itself
//! (`daemon_args`), and one with no `stop_args`.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use pill_proto::integrations_exec::{browser_list, ExtensionPairSpec, ExtensionPairStatus, IntegrationRunSpec, SHARED_DIR};
use serde_json::Value;
use tokio::sync::{OwnedRwLockReadGuard, RwLock};

use super::{step_said, write_new, Located, Runner, DIR, INSTALLS};

/// The file, beside the integration's shared folder, naming the installed
/// program its service was last started from
/// (`dev.pill.your-browser/0.7.1/bsk`, under [`INSTALLS`]).
const KEPT: &str = ".service-program";

type Uses = Mutex<HashMap<(PathBuf, String), Arc<RwLock<()>>>>;
/// Who uses each integration's shared service: its calls together, a
/// restart alone.
static USES: OnceLock<Uses> = OnceLock::new();

fn uses(runner: &Runner, integration: &str) -> Arc<RwLock<()>> {
    let mut uses = USES.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner);
    uses.retain(|_, held| Arc::strong_count(held) > 1);
    uses.entry((runner.data.clone(), integration.to_owned())).or_default().clone()
}

/// Whether every profile of the run's integration shares one folder on this
/// machine, and so one service.
fn shared(run: &IntegrationRunSpec) -> bool {
    run.profile_env.values().any(|value| value.contains(SHARED_DIR))
}

/// Held while a call runs in the integration's shared service, which is
/// never stopped meanwhile. None for an integration with none.
pub(super) async fn in_use(runner: &Runner, run: &IntegrationRunSpec) -> Option<OwnedRwLockReadGuard<()>> {
    if !shared(run) {
        return None;
    }
    Some(uses(runner, &run.integration_id).read_owned().await)
}

/// The program the run starts, as [`KEPT`] names it: none for one that is
/// not in Pill's own installs.
fn installed(runner: &Runner, run: &IntegrationRunSpec) -> Option<String> {
    let Ok(Located::Found(program)) = runner.locate(run) else { return None };
    let installs = std::fs::canonicalize(runner.data.join(DIR).join(INSTALLS)).ok()?;
    let program = std::fs::canonicalize(program).ok()?;
    Some(program.strip_prefix(installs).ok()?.to_str()?.to_owned())
}

/// Whether the helper says no session is open: each browser it lists
/// (`browsers --json`, read as pairing reads it) counts none.
fn no_session(browsers: &Value) -> bool {
    browser_list(browsers).is_some_and(|list| list.iter().all(|browser| browser.get("session_count").and_then(Value::as_u64) == Some(0)))
}

/// Writes `program` as [`KEPT`], moved into place in one step.
fn keep(file: &std::path::Path, program: &str) -> Result<(), String> {
    let fresh = file.with_file_name(format!("{KEPT}-{}", uuid::Uuid::new_v4().simple()));
    write_new(&fresh, program.as_bytes(), false).and_then(|()| std::fs::rename(&fresh, file).map_err(|err| err.to_string())).inspect_err(|_| {
        let _ = std::fs::remove_file(&fresh);
    })
}

/// Starts the helper's service again where it may still be an earlier
/// version's (see the module). `status` and `browsers`: how the helper was
/// just found to stand, and what it printed of its browsers.
pub(super) async fn renew(runner: &Runner, pair: &ExtensionPairSpec, status: &ExtensionPairStatus, browsers: Option<&Value>) {
    if pair.stop_args.is_empty() || !pair.daemon_args.is_empty() || !shared(&pair.run) {
        return;
    }
    let integration = pair.run.integration_id.as_str();
    let Some(program) = installed(runner, &pair.run) else { return };
    let Some(file) = runner.shared_dir(integration).ok().and_then(|dir| Some(dir.parent()?.join(KEPT))) else { return };
    let kept = std::fs::read_to_string(&file).ok();
    if kept.as_deref() == Some(program.as_str()) {
        return;
    }
    let keep = || {
        if let Err(why) = keep(&file, &program) {
            tracing::warn!(integration, "which version a helper's service runs could not be kept: {why}");
        }
    };
    // Never known, and nothing paired: a setup under way, its service just
    // started from this program. Paired, it may be from before this was
    // kept, and is started again to be sure. A list of pairings that could
    // not be read says neither: the next check looks again.
    if kept.is_none() && !status.paired {
        match &status.paired_ids {
            Some(ids) if ids.is_empty() => return keep(),
            None if pair.devices_args.is_empty() => return keep(),
            None => return,
            Some(_) => {}
        }
    }
    if !browsers.is_some_and(no_session) {
        return;
    }
    // Not while a call runs: the next check looks again.
    let Ok(_alone) = uses(runner, integration).try_write_owned() else { return };
    // Read again now that nothing of Pill's can open one.
    if !runner.step_json(pair, &pair.browsers_args).await.as_ref().is_some_and(no_session) {
        return;
    }
    if let (false, why) = step_said(runner.step(pair, &pair.stop_args, false).await, "the helper's service did not stop") {
        tracing::warn!(integration, "a helper's service from before its update was not stopped: {}", why.unwrap_or_default());
        return;
    }
    keep();
    // Started by the health check, which also waits a moment for the browser
    // to connect again.
    runner.step_json(pair, &pair.verify_args).await;
    tracing::info!(integration, program, "a helper's service was started again from the version installed now");
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::BIN;
    use super::*;
    use crate::integrations::Clipboard;
    use pill_proto::integrations_exec::{browsers_of, IntegrationOp, IntegrationResult};
    use serde_json::json;
    use std::path::Path;

    /// A helper of one version: its service (`service`, the version it was
    /// started from) and its sessions (`sessions`) are in its shared folder.
    const HELPER: &str = r#"#!/bin/sh
cd "$BSK_HOME"
echo "$*" >> calls
[ -f service ] || [ "$1 $2" = "daemon stop" ] || echo VERSION > service
case "$*" in
  "doctor --json") echo '[{"name":"daemon running","ok":true},{"name":"extension connected","ok":true}]';;
  "browsers --json") cat browsers;;
  "daemon devices --json") cat devices;;
  "daemon stop") [ ! -f stuck ] || { echo "still here" >&2; exit 1; }; rm -f service; echo x >> stops;;
  "slow") while [ ! -f go ]; do sleep 0.05; done; cat service;;
  *) cat service;;
esac
"#;

    struct Machine {
        dir: PathBuf,
        runner: Runner,
        home: PathBuf,
    }

    impl Machine {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("pill-helper-service-{name}-{}", uuid::Uuid::new_v4().simple()));
            let runner = Runner { data: dir.join("data"), path: "/usr/bin:/bin".into(), clipboard: Clipboard::Unavailable, mcp: None };
            let home = runner.shared_dir("your-browser").unwrap();
            for folder in [runner.bin(), home.clone()] {
                std::fs::create_dir_all(folder).unwrap();
            }
            let machine = Self { dir, runner, home };
            machine.sessions(Some(0));
            machine.paired(true);
            machine
        }

        /// Puts `version` in Pill's installs and links it, as an install does.
        fn install(&self, version: &str) {
            let folder = self.runner.data.join(DIR).join(INSTALLS).join("dev.pill.your-browser").join(version);
            std::fs::create_dir_all(&folder).unwrap();
            crate::test_files::write_executable(&folder.join("bsk"), HELPER.replace("VERSION", version));
            let link = self.runner.data.join(DIR).join(BIN).join("bsk");
            let _ = std::fs::remove_file(&link);
            std::os::unix::fs::symlink(folder.join("bsk"), link).unwrap();
        }

        fn sessions(&self, open: Option<u64>) {
            let count = open.map(|open| format!(r#","session_count":{open}"#)).unwrap_or_default();
            self.write("browsers", &format!(r#"[{{"instance_id":"b1","browser_name":"chrome"{count}}}]"#));
        }

        fn paired(&self, paired: bool) {
            self.write("devices", if paired { r#"[{"browser_id":"b1","status":"active"}]"# } else { "[]" });
        }

        fn write(&self, name: &str, text: &str) {
            std::fs::write(self.home.join(name), text).unwrap();
        }

        /// The version its service runs, and how often it was stopped.
        fn service(&self) -> (String, usize) {
            let read = |name: &str| std::fs::read_to_string(self.home.join(name)).unwrap_or_default();
            (read("service").trim().to_owned(), read("stops").lines().count())
        }

        async fn poll(&self, pair: &ExtensionPairSpec) -> ExtensionPairStatus {
            match self.runner.answer(IntegrationOp::ExtensionPairPoll { pair: pair.clone() }).await {
                IntegrationResult::PairStatus(status) => status,
                other => panic!("{other:?}"),
            }
        }
    }

    impl Drop for Machine {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn words(words: &str) -> Vec<String> {
        words.split(' ').map(str::to_owned).collect()
    }

    fn pair() -> ExtensionPairSpec {
        ExtensionPairSpec {
            run: IntegrationRunSpec { integration_id: "your-browser".into(), profile: "studio".into(), program: "bsk".into(), profile_env: [("BSK_HOME".to_owned(), SHARED_DIR.to_owned())].into(), ..IntegrationRunSpec::default() },
            verify_args: words("doctor --json"),
            browsers_args: words("browsers --json"),
            devices_args: words("daemon devices --json"),
            stop_args: words("daemon stop"),
            ..ExtensionPairSpec::default()
        }
    }

    fn exec(argv: &str) -> IntegrationOp {
        let run = IntegrationRunSpec { argv: words(argv), ..pair().run };
        IntegrationOp::Exec { run, timeout_ms: 20_000, max_output_bytes: 1_000, stdin: None, raw_stdout: false, ephemeral_secrets: Default::default(), input_files: Vec::new(), input_spool: None }
    }

    fn printed(result: IntegrationResult) -> String {
        match result {
            IntegrationResult::Ran(out) => out.stdout.trim().to_owned(),
            other => panic!("{other:?}"),
        }
    }

    /// The list is read in every shape pairing reads it in, and a count left
    /// unsaid, or an answer that is no list, is never taken for none open.
    #[test]
    fn sessions_are_counted_in_every_shape_browsers_are_listed_in() {
        let second = |browser: serde_json::Value| json!([{ "instance_id": "b1", "browser_name": "chrome", "session_count": 0 }, browser]);
        let none = second(json!({ "instance_id": "b2", "browser_name": "edge", "session_count": 0 }));
        let one = second(json!({ "instance_id": "b2", "browser_name": "edge", "session_count": 1 }));
        let unsaid = second(json!({ "instance_id": "b2", "browser_name": "edge" }));
        assert!(no_session(&none) && !no_session(&one) && !no_session(&unsaid));
        for key in ["browsers", "items", "data", "connected"] {
            assert_eq!(browsers_of(&json!({ key: none })).len(), 2, "{key}: pairing reads it");
            assert!(no_session(&json!({ key: none })), "{key}: none open");
            assert!(!no_session(&json!({ key: one })), "{key}: one open");
            assert!(!no_session(&json!({ key: unsaid })), "{key}: a count left unsaid");
        }
        for no_list in [json!({ "error": "not running" }), json!({ "browsers": 0 }), json!({ "devices": none }), json!(null)] {
            assert!(!no_session(&no_list), "{no_list}");
        }
    }

    /// A helper that wraps its list has its old service started again too.
    #[tokio::test]
    async fn a_helper_that_wraps_its_browsers_is_started_again() {
        let machine = Machine::new("wrapped");
        machine.install("0.7.1");
        machine.write("service", "0.6.0");
        machine.write("browsers", r#"{"browsers":[{"instance_id":"b1","browser_name":"chrome","session_count":1}]}"#);
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.6.0".into(), 0), "an agent's session is never ended");
        machine.write("browsers", r#"{"browsers":[{"instance_id":"b1","browser_name":"chrome","session_count":0}]}"#);
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.7.1".into(), 1));
    }

    /// An update with a browser open: the old service stays while a session
    /// is open, then is started again, once, from the new version.
    #[tokio::test]
    async fn an_updated_helpers_old_service_is_started_again_once_no_session_is_open() {
        let machine = Machine::new("update");
        machine.install("0.6.0");
        // Its setup, then its checks: the service it started is its own.
        machine.paired(false);
        machine.poll(&pair()).await;
        machine.paired(true);
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.6.0".into(), 0), "nothing to renew");

        machine.sessions(Some(1));
        machine.install("0.7.1");
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.6.0".into(), 0), "an agent's session is never ended");

        machine.sessions(Some(0));
        let status = machine.poll(&pair()).await;
        assert!(status.extension_connected && status.paired, "{status:?}");
        assert_eq!(machine.service(), ("0.7.1".into(), 1), "stopped, and started from what is installed now");
        machine.poll(&pair()).await;
        // Another profile's check is of the same service.
        let mut other = pair();
        other.run.profile = "personal".into();
        machine.poll(&other).await;
        assert_eq!(machine.service(), ("0.7.1".into(), 1), "once for each version");
    }

    /// A machine updated before this was kept: its paired service may be an
    /// earlier version's.
    #[tokio::test]
    async fn a_paired_service_never_known_is_started_again_once() {
        let machine = Machine::new("unknown");
        machine.install("0.7.1");
        machine.write("service", "0.6.0");
        machine.poll(&pair()).await;
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.7.1".into(), 1));
    }

    /// Its pairings not read at the first check: nothing is taken for known,
    /// and the next check starts the old service again.
    #[tokio::test]
    async fn pairings_that_could_not_be_read_are_not_taken_for_none() {
        let machine = Machine::new("unread");
        machine.install("0.7.1");
        machine.write("service", "0.6.0");
        std::fs::remove_file(machine.home.join("devices")).unwrap();
        let status = machine.poll(&pair()).await;
        assert!(status.extension_connected && !status.paired && status.paired_ids.is_none(), "{status:?}");
        assert_eq!(machine.service(), ("0.6.0".into(), 0));
        assert!(!machine.home.with_file_name(KEPT).exists(), "nothing was kept");
        machine.paired(true);
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.7.1".into(), 1));
    }

    /// A helper that lists no pairings at all, and says none: its setup is
    /// under way, and its service is known from the first check.
    #[tokio::test]
    async fn a_helper_that_lists_no_pairings_is_known_from_its_first_check() {
        let machine = Machine::new("unlisted");
        machine.install("0.7.1");
        let unlisted = ExtensionPairSpec { devices_args: Vec::new(), ..pair() };
        machine.poll(&unlisted).await;
        assert_eq!(machine.service(), ("0.7.1".into(), 0));
        assert!(machine.home.with_file_name(KEPT).exists(), "kept at once");
    }

    /// Never under a call of Pill's; and a call asked for as it is started
    /// again waits, then runs in the new one.
    #[tokio::test]
    async fn a_service_is_never_stopped_under_a_call() {
        let machine = Machine::new("busy");
        machine.install("0.7.1");
        machine.write("service", "0.6.0");
        let runner = machine.runner.clone();
        let running = tokio::spawn(async move { runner.answer(exec("slow")).await });
        let calls = machine.home.join("calls");
        for _ in 0..400 {
            if std::fs::read_to_string(&calls).unwrap_or_default().contains("slow") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.6.0".into(), 0), "a call runs in it");
        machine.write("go", "");
        assert_eq!(printed(running.await.unwrap()), "0.6.0");

        let alone = uses(&machine.runner, "your-browser").try_write_owned().expect("no call runs");
        let runner = machine.runner.clone();
        let waiting = tokio::spawn(async move { runner.answer(exec("version")).await });
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(!waiting.is_finished() && !std::fs::read_to_string(&calls).unwrap().contains("version"), "it waits its turn");
        machine.write("service", "0.7.1");
        drop(alone);
        assert_eq!(printed(waiting.await.unwrap()), "0.7.1");
    }

    /// One that does not stop is left running, and tried again at the next
    /// check.
    #[tokio::test]
    async fn a_service_that_does_not_stop_is_tried_again() {
        let machine = Machine::new("stuck");
        machine.install("0.7.1");
        machine.write("service", "0.6.0");
        machine.write("stuck", "");
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.6.0".into(), 0));
        std::fs::remove_file(machine.home.join("stuck")).unwrap();
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.7.1".into(), 1));
    }

    /// What it leaves alone.
    #[tokio::test]
    async fn a_service_that_may_not_be_stopped_is_left_running() {
        let machine = Machine::new("left");
        machine.install("0.7.1");
        machine.write("service", "0.6.0");
        // A helper that counts no sessions.
        machine.sessions(None);
        machine.poll(&pair()).await;
        assert_eq!(machine.service(), ("0.6.0".into(), 0), "a count left unsaid is one open");
        machine.sessions(Some(0));
        // No way to stop it, one the node starts itself, one of each profile.
        let no_stop = ExtensionPairSpec { stop_args: Vec::new(), ..pair() };
        let started_here = ExtensionPairSpec { daemon_args: words("daemon start"), ..pair() };
        let mut own = pair();
        own.run.profile_env = [("BSK_HOME".to_owned(), machine.home.display().to_string())].into();
        for spec in [no_stop, started_here, own] {
            machine.poll(&spec).await;
            assert_eq!(machine.service(), ("0.6.0".into(), 0), "{spec:?}");
        }
        // A program that is not one of Pill's installs.
        let elsewhere = machine.dir.join("usr-bin");
        std::fs::create_dir_all(&elsewhere).unwrap();
        crate::test_files::write_executable(&elsewhere.join("bsk"), HELPER.replace("VERSION", "0.7.1"));
        std::fs::remove_file(machine.runner.bin().join("bsk")).unwrap();
        let on_path = Machine { dir: machine.dir.clone(), runner: Runner { path: elsewhere.into(), ..machine.runner.clone() }, home: machine.home.clone() };
        on_path.poll(&pair()).await;
        assert_eq!(on_path.service(), ("0.6.0".into(), 0), "never Pill's to restart");
        assert!(!Path::new(&machine.home.with_file_name(KEPT)).exists(), "nothing was kept");
    }
}
