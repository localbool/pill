//! OS permissions the node lacks or waits on, said to the hub
//! ([`NodeFrame::PermissionBlocked`]) so a headless machine's owner hears of
//! a macOS privacy prompt nobody sees: the hub puts it in Inbox, and takes
//! it back once the node says it is resolved.
//!
//! Each is kept under its key while it stands, and said again on every
//! welcome; one resolved while the line was down is said resolved on the
//! next. Only a hub that says [`OS_PERMISSION_ALERT_FEATURE`] is told.
//!
//! Those that stand are kept on disk too ([`ALERTS_FILE`]): a node started
//! again looks at their folders once more and says resolved those it can
//! read now, so an ask raised by the process before is taken back. A folder
//! held behind a prompt is watched ([`OsAlerts::watch`]): once the held
//! read returns (the person allowed it), or every [`WATCH_AGAIN`], it is
//! read again, and its alert resolved when it reads.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use pill_proto::wire::{NodeFrame, OsPermissionAlert, OS_PERMISSION_ALERT_FEATURE};

/// The app macOS names in its prompts, where the node runs in no app of its
/// own to read a name from ([`host_app`]).
pub const HOST_APP: &str = "Pill Node";

/// The app macOS names in its prompts and lists in System Settings for a node
/// whose program is `exe`: the app it is in (`Pill` in `Pill.app`, `Pill Node`
/// in `PillNode.app`), else [`HOST_APP`], never the program's own name or a
/// terminal's.
pub fn host_app_for_exe(exe: &Path) -> String {
    crate::cua::discover::host_app_name(exe).filter(|name| !name.trim().is_empty()).unwrap_or_else(|| HOST_APP.to_owned())
}

/// [`host_app_for_exe`] for this process, read once.
pub fn host_app() -> &'static str {
    static HOST: OnceLock<String> = OnceLock::new();
    HOST.get_or_init(|| host_app_started_as(std::env::current_exe().ok()))
}

/// [`host_app_for_exe`] for a node started as `exe`: by its real program, a
/// link to it resolved first, as computer use reads it.
fn host_app_started_as(exe: Option<PathBuf>) -> String {
    exe.map(|exe| exe.canonicalize().unwrap_or(exe)).map_or_else(|| HOST_APP.to_owned(), |exe| host_app_for_exe(&exe))
}

/// The file, in the node's folder, the alerts that stand are kept in.
pub const ALERTS_FILE: &str = "os-alerts.json";

/// How often a watched folder is read again when nothing wakes it sooner.
pub const WATCH_AGAIN: Duration = Duration::from_secs(60);

/// How long a watched folder's read is waited on, each time.
const WATCH_READ_WAIT: Duration = Duration::from_secs(5);

/// How long a file of alerts is waited on as it is read or written.
const FILE_WAIT: Duration = Duration::from_secs(2);

/// What the node has said, or will say, by key.
#[derive(Default)]
pub struct OsAlerts {
    state: Mutex<State>,
    /// Where those that stand are kept ([`ALERTS_FILE`]); unset, nowhere.
    file: OnceLock<PathBuf>,
    /// The keys whose folder is watched now: one watch each.
    watching: Mutex<HashSet<String>>,
    /// Where a folder to watch goes ([`run`]); unset, none is watched.
    watches: OnceLock<tokio::sync::mpsc::UnboundedSender<Watch>>,
}

/// A folder macOS held, watched until it reads ([`OsAlerts::watch`]).
pub struct Watch {
    pub key: String,
    pub folder: PathBuf,
    /// The read still held, if any: the folder is read again as it returns.
    pub pending: Option<crate::fs_probe::Pending>,
}

#[derive(Default)]
struct State {
    /// Each key's last word: active ones stand; inactive ones wait to be
    /// said once to a hub that takes them, then go.
    said: BTreeMap<String, OsPermissionAlert>,
    /// The hub of the present line takes them.
    speaks: bool,
}

impl OsAlerts {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A permission blocked: kept, and given to `send` when the hub takes
    /// it and it is new or changed. Whether it was given.
    pub fn raise(&self, mut alert: OsPermissionAlert, send: impl FnOnce(NodeFrame)) -> bool {
        alert.active = true;
        let mut state = self.state();
        let same = state.said.get(&alert.key).is_some_and(|before| before.active && same_issue(before, &alert));
        state.said.insert(alert.key.clone(), alert.clone());
        let speaks = state.speaks;
        let kept = (!same).then(|| standing(&state));
        drop(state);
        if let Some(kept) = kept {
            self.keep(kept);
        }
        if same || !speaks {
            return false;
        }
        tracing::warn!(key = %alert.key, permissions = ?alert.permissions, paths = ?alert.paths, reason = %alert.reason, "an OS permission is blocked: the owner is asked through the hub");
        send(NodeFrame::PermissionBlocked(alert));
        true
    }

    /// A key resolved: said so when it was said blocked. Whether it was
    /// given to `send` now.
    pub fn resolve(&self, key: &str, at: i64, send: impl FnOnce(NodeFrame)) -> bool {
        let mut state = self.state();
        let Some(before) = state.said.get(key).filter(|before| before.active).cloned() else { return false };
        let resolved = OsPermissionAlert { active: false, waiting: false, at, ..before };
        if !state.speaks {
            // Said on the next welcome.
            state.said.insert(key.to_owned(), resolved);
            let kept = standing(&state);
            drop(state);
            self.keep(kept);
            return false;
        }
        state.said.remove(key);
        let kept = standing(&state);
        drop(state);
        self.keep(kept);
        tracing::info!(key = %key, "an OS permission blocked before is resolved");
        send(NodeFrame::PermissionBlocked(resolved));
        true
    }

    /// Whether `key` stands blocked.
    pub fn active(&self, key: &str) -> bool {
        self.state().said.get(key).is_some_and(|alert| alert.active)
    }

    /// The hub welcomed the node: whether it takes them, by its features;
    /// those that do are told every one that stands, and every one resolved
    /// since the line went down.
    pub fn welcomed(&self, features: &[String], mut send: impl FnMut(NodeFrame)) {
        let speaks = features.iter().any(|feature| feature == OS_PERMISSION_ALERT_FEATURE);
        let mut state = self.state();
        state.speaks = speaks;
        if !speaks {
            return;
        }
        let said: Vec<OsPermissionAlert> = state.said.values().cloned().collect();
        state.said.retain(|_, alert| alert.active);
        drop(state);
        for alert in said {
            send(NodeFrame::PermissionBlocked(alert));
        }
    }

    /// The line went down: nothing is said until the next welcome.
    pub fn lost(&self) {
        self.state().speaks = false;
    }

    /// Watch a folder macOS held until it reads, then resolve `key`: one
    /// watch per key, none before [`run`] (nor in a test). Whether a watch
    /// started.
    pub fn watch(&self, watch: Watch) -> bool {
        let Some(watches) = self.watches.get() else { return false };
        if !self.watching().insert(watch.key.clone()) {
            return false;
        }
        let key = watch.key.clone();
        if watches.send(watch).is_err() {
            self.watching().remove(&key);
            return false;
        }
        true
    }

    /// Whether `key`'s folder is watched now.
    pub fn watched(&self, key: &str) -> bool {
        self.watching().contains(key)
    }

    fn watching(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.watching.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Those that stand, read from `file` (kept by the node's run before),
    /// taken as standing, and kept there from now on. What was read.
    pub fn load(&self, file: &Path) -> Vec<OsPermissionAlert> {
        let _ = self.file.set(file.to_owned());
        let reading = file.to_owned();
        let read = crate::fs_probe::probe_bounded(file, FILE_WAIT, move || std::fs::read(&reading).ok()).ok().flatten();
        let loaded: Vec<OsPermissionAlert> = read.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        let mut state = self.state();
        for alert in &loaded {
            if !alert.key.trim().is_empty() && alert.active {
                state.said.entry(alert.key.clone()).or_insert_with(|| alert.clone());
            }
        }
        loaded.into_iter().filter(|alert| alert.active && !alert.key.trim().is_empty()).collect()
    }

    /// Writes those that stand to the file, best effort, off the caller's
    /// thread and waited on briefly.
    fn keep(&self, standing: Vec<OsPermissionAlert>) {
        let Some(file) = self.file.get().cloned() else { return };
        let Ok(bytes) = serde_json::to_vec(&standing) else { return };
        let writing = file.clone();
        let wrote = crate::fs_probe::probe_bounded(&file, FILE_WAIT, move || {
            let staged = writing.with_extension("json.tmp");
            std::fs::write(&staged, &bytes).and_then(|()| std::fs::rename(&staged, &writing))
        });
        if !matches!(wrote, Ok(Ok(()))) {
            tracing::debug!(file = %file.display(), "the OS permission alerts that stand were not kept on disk");
        }
    }
}

/// Those that stand, as kept on disk: every active one.
fn standing(state: &State) -> Vec<OsPermissionAlert> {
    state.said.values().filter(|alert| alert.active).cloned().collect()
}

/// Reads the alerts the node's run before kept, and starts the watch of
/// held folders: each folder of one kept is watched (read again at once),
/// so one readable now is said resolved and its ask taken back.
pub fn run(node: &Arc<crate::node::Node>) {
    let loaded = node.link.alerts.load(&node.shared.config.data.join(ALERTS_FILE));
    let (send, mut watches) = tokio::sync::mpsc::unbounded_channel::<Watch>();
    let _ = node.link.alerts.watches.set(send);
    let weak = Arc::downgrade(node);
    tokio::spawn(async move {
        while let Some(watch) = watches.recv().await {
            tokio::spawn(watch_folder(weak.clone(), watch));
        }
    });
    for alert in loaded {
        if let Some(folder) = alert.paths.first() {
            node.link.alerts.watch(Watch { key: alert.key.clone(), folder: PathBuf::from(folder), pending: None });
        }
    }
}

/// Watches one folder until it reads (its alert resolved), its alert is
/// resolved some other way, or the node closes.
async fn watch_folder(node: Weak<crate::node::Node>, watch: Watch) {
    let Watch { key, folder, mut pending } = watch;
    loop {
        if let Some(held) = pending.take() {
            let _ = tokio::time::timeout(WATCH_AGAIN * 10, held.finished()).await;
        }
        {
            let Some(node) = node.upgrade() else { return };
            if !node.link.alerts.active(&key) || node.closing.load(std::sync::atomic::Ordering::Acquire) {
                node.link.alerts.watching().remove(&key);
                return;
            }
            let look = folder.clone();
            match crate::fs_probe::probe_bounded_async(&folder, WATCH_READ_WAIT, move || crate::folders::list(&look, &crate::folders::system).map(drop)).await {
                Ok(Ok(())) => {
                    node.link.permission_resolved(&key);
                    node.link.alerts.watching().remove(&key);
                    return;
                }
                Ok(Err(_)) => {}
                Err(held) => pending = held.pending.filter(|held| !held.is_done()),
            }
        }
        if pending.is_none() {
            tokio::time::sleep(WATCH_AGAIN).await;
        }
    }
}

fn same_issue(a: &OsPermissionAlert, b: &OsPermissionAlert) -> bool {
    a.waiting == b.waiting && a.post_update == b.post_update && a.permissions == b.permissions && a.paths == b.paths
}

/// The key, permission and alert for a folder macOS holds or refuses
/// (`waiting`: held behind an unanswered prompt). The key is the folder the
/// grant is for ([`crate::fs_probe::tcc_scope`]): one disk's many folders
/// make one ask.
pub fn folder_alert(path: &Path, waiting: bool, reason: String, at: i64) -> OsPermissionAlert {
    folder_alert_for(host_app(), path, waiting, reason, at)
}

/// [`folder_alert`], macOS naming the node `host`.
pub(crate) fn folder_alert_for(host: &str, path: &Path, waiting: bool, reason: String, at: i64) -> OsPermissionAlert {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let (scope, permission) = crate::fs_probe::tcc_scope(path, home.as_deref()).unwrap_or_else(|| (crate::fs_probe::normalize(path), "folder_access"));
    OsPermissionAlert {
        key: folder_key(&scope),
        active: true,
        waiting,
        post_update: false,
        permissions: vec![permission.to_owned()],
        paths: vec![path.display().to_string()],
        host_app: Some(host.to_owned()),
        reason,
        at,
    }
}

/// The key of a folder's alert ([`folder_alert`]) for `path`.
pub fn folder_key_of(path: &Path) -> String {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let scope = crate::fs_probe::tcc_scope(path, home.as_deref()).map_or_else(|| crate::fs_probe::normalize(path), |(scope, _)| scope);
    folder_key(&scope)
}

fn folder_key(scope: &Path) -> String {
    format!("folder:{}", scope.display())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn alert(key: &str) -> OsPermissionAlert {
        OsPermissionAlert { key: key.into(), permissions: vec!["removable_volumes".into()], paths: vec!["/Volumes/D/x".into()], ..Default::default() }
    }

    fn features() -> Vec<String> {
        vec![OS_PERMISSION_ALERT_FEATURE.to_owned()]
    }

    #[test]
    fn a_hub_that_does_not_take_them_is_told_nothing() {
        let alerts = OsAlerts::default();
        let mut sent = Vec::new();
        alerts.welcomed(&[], |f| sent.push(f));
        assert!(!alerts.raise(alert("folder:/Volumes/D"), |f| sent.push(f)));
        assert!(sent.is_empty());
        assert!(alerts.active("folder:/Volumes/D"));
    }

    #[test]
    fn one_alert_is_said_once_again_on_each_welcome_and_resolved_once() {
        let alerts = OsAlerts::default();
        let mut sent = Vec::new();
        alerts.welcomed(&features(), |f| sent.push(f));
        assert!(alerts.raise(alert("folder:/Volumes/D"), |f| sent.push(f)));
        assert!(!alerts.raise(alert("folder:/Volumes/D"), |f| sent.push(f)), "the same issue again is not said twice");
        assert_eq!(sent.len(), 1);
        alerts.lost();
        alerts.welcomed(&features(), |f| sent.push(f));
        assert_eq!(sent.len(), 2, "said again to a hub welcomed anew");
        assert!(alerts.resolve("folder:/Volumes/D", 5, |f| sent.push(f)));
        let NodeFrame::PermissionBlocked(last) = sent.last().unwrap() else { panic!() };
        assert!(!last.active && last.key == "folder:/Volumes/D" && last.at == 5);
        assert!(!alerts.resolve("folder:/Volumes/D", 6, |f| sent.push(f)), "resolved once");
        alerts.welcomed(&features(), |f| sent.push(f));
        assert_eq!(sent.len(), 3, "nothing resolved is said again");
    }

    #[test]
    fn one_resolved_while_the_line_is_down_is_said_on_the_next_welcome() {
        let alerts = OsAlerts::default();
        let mut sent = Vec::new();
        alerts.welcomed(&features(), |f| sent.push(f));
        alerts.raise(alert("cua:accessibility"), |f| sent.push(f));
        alerts.lost();
        assert!(!alerts.resolve("cua:accessibility", 9, |f| sent.push(f)));
        alerts.welcomed(&features(), |f| sent.push(f));
        let NodeFrame::PermissionBlocked(last) = sent.last().unwrap() else { panic!() };
        assert!(!last.active);
        let before = sent.len();
        alerts.welcomed(&features(), |f| sent.push(f));
        assert_eq!(sent.len(), before);
    }

    /// Those that stand are kept on disk and read back as standing by the
    /// next run; one resolved leaves the file.
    #[test]
    fn standing_alerts_are_kept_on_disk_for_the_next_run() {
        let dir = std::env::temp_dir().join(format!("os-alerts-{}-{}", std::process::id(), uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(ALERTS_FILE);
        let alerts = OsAlerts::default();
        assert!(alerts.load(&file).is_empty());
        let mut sent = Vec::new();
        alerts.welcomed(&features(), |f| sent.push(f));
        alerts.raise(alert("folder:/Volumes/D"), |f| sent.push(f));
        alerts.raise(alert("folder:/Volumes/E"), |f| sent.push(f));
        alerts.resolve("folder:/Volumes/E", 3, |f| sent.push(f));
        let next = OsAlerts::default();
        let loaded = next.load(&file);
        assert_eq!(loaded.iter().map(|a| a.key.as_str()).collect::<Vec<_>>(), ["folder:/Volumes/D"]);
        assert!(next.active("folder:/Volumes/D") && !next.active("folder:/Volumes/E"));
        // Resolved by the next run once it reads: said to its hub, gone from disk.
        let mut said = Vec::new();
        next.welcomed(&features(), |f| said.push(f));
        assert!(next.resolve("folder:/Volumes/D", 4, |f| said.push(f)));
        assert!(OsAlerts::default().load(&file).is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_watch_needs_its_runner_and_is_one_per_key() {
        let alerts = OsAlerts::default();
        assert!(!alerts.watch(Watch { key: "k".into(), folder: "/Volumes/D".into(), pending: None }), "none before run");
        let (send, mut got) = tokio::sync::mpsc::unbounded_channel();
        let _ = alerts.watches.set(send);
        assert!(alerts.watch(Watch { key: "k".into(), folder: "/Volumes/D".into(), pending: None }));
        assert!(!alerts.watch(Watch { key: "k".into(), folder: "/Volumes/D/x".into(), pending: None }), "one per key");
        assert!(alerts.watched("k"));
        assert!(got.try_recv().is_ok() && got.try_recv().is_err());
    }

    #[test]
    fn a_disk_s_folders_share_one_key() {
        assert_eq!(folder_key_of(Path::new("/Volumes/External/pill")), "folder:/Volumes/External");
        assert_eq!(folder_key_of(Path::new("/Volumes/External/other/x")), "folder:/Volumes/External");
        let alert = folder_alert(Path::new("/Volumes/External/pill"), true, "held".into(), 1);
        assert_eq!(alert.permissions, ["removable_volumes"]);
        assert!(alert.active && alert.waiting);
        assert_eq!(alert.host_app.as_deref(), Some(HOST_APP), "a test runs in no app");
        for host in ["Pill", "Pill Node"] {
            let named = folder_alert_for(host, Path::new("/Volumes/External/pill"), true, "held".into(), 1);
            assert_eq!(named, OsPermissionAlert { host_app: Some(host.into()), ..alert.clone() }, "{host}");
        }
    }

    /// The app the node's program is in, by the name macOS lists it under;
    /// in none, or in one that says no name, never the program's own.
    #[test]
    fn the_host_app_is_the_app_the_node_runs_in() {
        let root = std::env::temp_dir().join(format!("os-alerts-host-{}-{}", std::process::id(), uuid::Uuid::new_v4()));
        let program = |app: &str, plist: Option<&str>| {
            let contents = root.join(app).join("Contents");
            std::fs::create_dir_all(contents.join("MacOS")).unwrap();
            if let Some(plist) = plist {
                std::fs::write(contents.join("Info.plist"), plist).unwrap();
            }
            contents.join("MacOS/pill-node")
        };
        let named = |key: &str, name: &str| format!("<dict><key>{key}</key><string>{name}</string></dict>");
        assert_eq!(host_app_for_exe(&program("Pill.app", Some(&named("CFBundleName", "Pill")))), "Pill");
        let node = "<dict><key>CFBundleName</key>\n\t<string>Pill Node</string>\n\t<key>CFBundleDisplayName</key>\n\t<string>PillNode</string></dict>";
        assert_eq!(host_app_for_exe(&program("PillNode.app", Some(node))), "Pill Node", "its bundle name before its display name");
        assert_eq!(host_app_for_exe(&program("Display.app", Some(&named("CFBundleDisplayName", "Pill")))), "Pill");
        let blank = "<dict><key>CFBundleName</key><string> </string><key>CFBundleDisplayName</key><string></string></dict>";
        assert_eq!(host_app_for_exe(&program("Stem.app", Some(blank))), "Stem", "blank names are none");
        assert_eq!(host_app_for_exe(&program("Bare.app", None)), "Bare", "no plist: the app's own name");
        assert_eq!(host_app_for_exe(&program(" .app", None)), HOST_APP, "a blank one is none");
        // Started through a link outside the app: the app it leads into.
        #[cfg(unix)]
        {
            let real = root.join("Pill.app/Contents/MacOS/pill-node");
            std::fs::write(&real, "").unwrap();
            let link = root.join("pill-node");
            std::os::unix::fs::symlink(&real, &link).unwrap();
            assert_eq!(host_app_for_exe(&link), HOST_APP, "the link's own path is in no app");
            assert_eq!(host_app_started_as(Some(link)), "Pill");
        }
        assert_eq!(host_app_started_as(Some(root.join("gone/pill-node"))), HOST_APP, "a path that does not resolve is read as it is");
        assert_eq!(host_app_started_as(None), HOST_APP);
        let _ = std::fs::remove_dir_all(&root);
        for outside in ["/Users/someone/.pill/bin/pill-node", "/w/target/debug/deps/pill_node-0123456789abcdef", "pill-node", ""] {
            assert_eq!(host_app_for_exe(Path::new(outside)), HOST_APP, "{outside:?}");
        }
        assert_eq!(host_app(), HOST_APP, "a test's own program is in no app");
    }
}
