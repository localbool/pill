//! Codex Security's sealed scans, told to the hub.
//!
//! A turn of a Codex Security thread run as a hosted scan
//! (`codexSecurityMode: "hosted_scan"`, [`crate::node::Shared::turn_options`])
//! seals its artifacts in a folder of its run's own: the thread's
//! `<node data>/threads/<thread>/codex-security-out/<run_id>`, or Codex
//! Security's home's `out/<thread>/<run_id>` where the harness had no
//! node folder. Once the turn ends, each run folder made since it began
//! that holds a `report.md` or `scan-manifest.json` is read (its files,
//! relative, with their SHA-256 and size, and its findings' counts) and
//! sent as [`NodeFrame::CodexSecurityScan`], for the hub to register as the
//! thread's Deliverables. Only to a hub that takes it
//! ([`pill_proto::wire::CODEX_SECURITY_SCAN_FEATURE`],
//! [`crate::node::Shared::hub_takes_codex_security_scan`]).
//!
//! A folder inside the one the thread works in (the repository it scans)
//! is never read, as the harness never writes there
//! (`zeron_harness::codex_security::home::ensure_outside`). Every file is
//! opened once, never through a link (`O_NOFOLLOW`), checked as a regular
//! file by what was opened, and read only up to its bound.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use pill_proto::wire::{CodexSecurityCounts, CodexSecurityScanFile, CodexSecurityScanFrame, NodeFrame};
use pill_proto::ThreadId;
use serde_json::Value;
use sha2::Digest;

use crate::node::Node;
use crate::store::ThreadRow;

/// The model option naming how a Codex Security run goes, and the mode of
/// a hosted scan (`zeron_harness::codex_security::hosted`).
pub const MODE_OPTION: &str = "codexSecurityMode";
pub const MODE_HOSTED: &str = "hosted_scan";

/// The folder of a thread's scans under its own, and under Codex
/// Security's home.
const OUT_DIR: &str = "codex-security-out";

/// How much earlier than its turn a run's folder may say it changed (a
/// clock's coarse grain) and still be the turn's.
const SLACK: Duration = Duration::from_secs(2);
/// The most files of a run told, the most folders looked in for them, and
/// how deep.
const FILES_MOST: usize = 512;
const DIRS_MOST: usize = 256;
const DEPTH_MOST: usize = 8;
/// The largest file hashed, and the largest `findings.json` read.
const HASHED_MOST: u64 = 64 * 1024 * 1024;
const FINDINGS_MOST: u64 = 8 * 1024 * 1024;

/// Whether a turn's harness options make it a hosted scan.
pub fn is_hosted_scan(options: &serde_json::Map<String, Value>) -> bool {
    options.get(MODE_OPTION).and_then(Value::as_str).is_some_and(|mode| mode.trim() == MODE_HOSTED)
}

/// A turn of `row` ended: where it was Codex Security's hosted scan, each
/// run it sealed is told to the hub, off the caller's loop.
pub fn turn_ended(node: &Arc<Node>, row: &ThreadRow) {
    if !node.shared.hub_takes_codex_security_scan() || !pill_proto::api::is_codex_security(&row.harness) {
        return;
    }
    let Some(turn) = node.shared.turn_options(row.thread.as_str()).filter(|turn| is_hosted_scan(&turn.options)) else { return };
    let thread = row.thread.clone();
    let mut roots = vec![node.shared.config.data.join("threads").join(thread.as_str()).join(OUT_DIR)];
    if let Ok(home) = node.shared.config.paths().harness_home(pill_proto::api::CODEX_SECURITY) {
        roots.push(home.join("out").join(thread.as_str()));
    }
    let roots = outside(roots, Path::new(&row.folder));
    let node = node.clone();
    tokio::spawn(async move {
        let found = tokio::task::spawn_blocking(move || sealed_runs(&roots, turn.began, &thread)).await.unwrap_or_default();
        for frame in found {
            tracing::info!(thread = %frame.thread, run = %frame.run_id, status = %frame.status, "a Codex Security scan sealed its run: told to the hub");
            node.link.send(NodeFrame::CodexSecurityScan(frame));
        }
    });
}

/// The roots of `roots` outside the folder a thread works in (and the
/// repository holding it): the harness never writes a scan inside it
/// (`ensure_outside`), so a folder there is never one of its runs.
pub fn outside(roots: Vec<PathBuf>, work: &Path) -> Vec<PathBuf> {
    roots.into_iter().filter(|root| zeron_harness::codex_security::home::ensure_outside("scan output", root, work).is_ok()).collect()
}

/// Whether a folder's name is one a scan's run id may be.
fn run_id_fits(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id != "." && id != ".." && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// Every run sealed under `roots` since `since` (less [`SLACK`]) for
/// `thread`: a folder (never a link) named as a run id, holding a
/// `report.md` or `scan-manifest.json`. Oldest first.
pub fn sealed_runs(roots: &[PathBuf], since: SystemTime, thread: &ThreadId) -> Vec<CodexSecurityScanFrame> {
    let since = since.checked_sub(SLACK).unwrap_or(since);
    let mut runs: Vec<(SystemTime, CodexSecurityScanFrame)> = Vec::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(root) else { continue };
        for entry in entries.flatten() {
            let Ok(meta) = std::fs::symlink_metadata(entry.path()) else { continue };
            let changed = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            let name = entry.file_name().to_string_lossy().into_owned();
            if !meta.is_dir() || changed < since || !run_id_fits(&name) {
                continue;
            }
            if let Some(frame) = sealed_run(&entry.path(), &name, thread) {
                runs.push((changed, frame));
            }
        }
    }
    runs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.run_id.cmp(&b.1.run_id)));
    runs.into_iter().map(|(_, frame)| frame).collect()
}

/// A run's folder read as the hub is told it, where it sealed anything.
fn sealed_run(dir: &Path, run_id: &str, thread: &ThreadId) -> Option<CodexSecurityScanFrame> {
    let regular = |name: &str| open_file(&dir.join(name)).is_some();
    let (report, manifest) = (regular("report.md"), regular("scan-manifest.json"));
    if !report && !manifest {
        return None;
    }
    let mut files = Vec::new();
    let mut dirs = 0;
    walk(dir, dir, 0, &mut dirs, &mut files);
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let counts = small_json(&dir.join("findings.json")).map(|findings| CodexSecurityCounts::of_findings(&findings));
    let said = small_json(&dir.join("scan-manifest.json")).and_then(|m| m.get("status").and_then(Value::as_str).map(str::trim).map(str::to_ascii_lowercase));
    let status = match said.as_deref() {
        Some(s @ ("completed" | "failed" | "canceled" | "acceptance_unknown")) => s.to_owned(),
        Some("cancelled") => "canceled".to_owned(),
        _ if report => "completed".to_owned(),
        _ => "failed".to_owned(),
    };
    Some(CodexSecurityScanFrame { thread: thread.clone(), run_id: run_id.to_owned(), dir: dir.to_string_lossy().into_owned(), status, files, counts })
}

/// Each regular file under `at` (never through a link), relative to `root`
/// with `/` between its parts: at most [`FILES_MOST`] files, in at most
/// [`DIRS_MOST`] folders (`dirs` counts them), [`DEPTH_MOST`] deep.
fn walk(root: &Path, at: &Path, depth: usize, dirs: &mut usize, out: &mut Vec<CodexSecurityScanFile>) {
    if depth > DEPTH_MOST || *dirs >= DIRS_MOST {
        return;
    }
    *dirs += 1;
    let Ok(entries) = std::fs::read_dir(at) else { return };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        if out.len() >= FILES_MOST || *dirs >= DIRS_MOST {
            return;
        }
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            walk(root, &path, depth + 1, dirs, out);
        } else if kind.is_file() {
            // Opened once, never through a link put in its place since.
            let Some((file, len)) = open_file(&path) else { continue };
            let Ok(relative) = path.strip_prefix(root) else { continue };
            let relative = relative.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/");
            out.push(CodexSecurityScanFile { path: relative, sha256: (len <= HASHED_MOST).then(|| sha256_of(file, len)).flatten(), bytes: Some(len) });
        }
    }
}

/// `path` opened for reading where it is a regular file, never through a
/// link (`O_NOFOLLOW`; a FIFO or a device is refused by what was opened,
/// and opened without waiting on it), with its size as opened.
fn open_file(path: &Path) -> Option<(std::fs::File, u64)> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(not(unix))]
    if std::fs::symlink_metadata(path).ok()?.file_type().is_symlink() {
        return None;
    }
    let file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    meta.is_file().then_some((file, meta.len()))
}

/// A file's SHA-256, in lowercase hex, read no further than `len` (its size
/// as opened): one that grew meanwhile is not hashed.
fn sha256_of(file: std::fs::File, len: u64) -> Option<String> {
    let mut hasher = sha2::Sha256::new();
    let read = std::io::copy(&mut file.take(len.saturating_add(1)), &mut hasher).ok()?;
    (read == len).then(|| hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// A JSON file no larger than [`FINDINGS_MOST`], read; none where it is
/// missing, a link, not a regular file, too large or not JSON.
fn small_json(path: &Path) -> Option<Value> {
    let (file, len) = open_file(path)?;
    if len > FINDINGS_MOST {
        return None;
    }
    let mut body = Vec::new();
    file.take(FINDINGS_MOST + 1).read_to_end(&mut body).ok()?;
    if body.len() as u64 > FINDINGS_MOST {
        return None;
    }
    serde_json::from_slice(&body).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-node-codex-security-scan-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn put(path: &Path, body: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
    }

    /// Only a hosted scan's turn tells the hub of its runs.
    #[test]
    fn only_a_hosted_scan_is_one() {
        let options = |v: Value| v.as_object().cloned().unwrap();
        assert!(is_hosted_scan(&options(serde_json::json!({ "codexSecurityMode": "hosted_scan" }))));
        assert!(is_hosted_scan(&options(serde_json::json!({ "codexSecurityMode": " hosted_scan " }))));
        for other in [serde_json::json!({}), serde_json::json!({ "codexSecurityMode": "interactive" }), serde_json::json!({ "codexSecurityMode": 1 })] {
            assert!(!is_hosted_scan(&options(other)));
        }
    }

    /// A run sealed since the turn began is read whole (its files relative,
    /// hashed and sized, its findings and how it ended); one from before,
    /// one that sealed nothing, a link and a folder not named as a run are
    /// passed over.
    #[test]
    fn the_runs_a_turn_sealed_are_read_and_no_other() {
        let dir = scratch("runs");
        let thread = ThreadId::parse("thr_01M9TMJKSQ160JH95HKR810MPF").unwrap();
        let (own, home) = (dir.join("threads").join(thread.as_str()).join(OUT_DIR), dir.join("homes/codex-security/out").join(thread.as_str()));
        let older = own.join("run-old");
        put(&older.join("report.md"), "# old\n");
        let began = SystemTime::now() + Duration::from_secs(5);
        // The old run's folder changed before the turn began: passed over.
        let fresh = |path: &Path| {
            let at = began + Duration::from_secs(1);
            crate::test_files::set_dir_modified(path, at);
        };
        let run = own.join("run-7");
        put(&run.join("report.md"), "# Report\n");
        put(&run.join("findings.json"), r#"[{"severity":"high"}]"#);
        put(&run.join("artifacts/01_context/threat_model.md"), "model");
        // A link to a file elsewhere and a FIFO are never read nor told.
        #[cfg(unix)]
        {
            let outside = dir.join("secret.txt");
            put(&outside, "not the scan's");
            std::os::unix::fs::symlink(&outside, run.join("linked.md")).unwrap();
            let fifo = std::ffi::CString::new(run.join("pipe.json").to_string_lossy().into_owned()).unwrap();
            assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        }
        fresh(&run);
        let failed = home.join("run-8");
        put(&failed.join("scan-manifest.json"), r#"{"status":"Cancelled"}"#);
        fresh(&failed);
        let empty = own.join("run-9");
        put(&empty.join("notes.txt"), "nothing sealed");
        fresh(&empty);
        let odd = own.join("not a run");
        put(&odd.join("report.md"), "#");
        fresh(&odd);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&run, own.join("run-link")).unwrap();
        }
        let found = sealed_runs(&[own.clone(), home.clone()], began, &thread);
        let ids: Vec<&str> = found.iter().map(|f| f.run_id.as_str()).collect();
        assert_eq!(ids.len(), 2, "{ids:?}");
        assert!(ids.contains(&"run-7") && ids.contains(&"run-8"), "{ids:?}");
        let seven = found.iter().find(|f| f.run_id == "run-7").unwrap();
        assert_eq!(seven.status, "completed");
        assert_eq!(seven.thread, thread);
        assert_eq!(seven.dir, run.to_string_lossy());
        let paths: Vec<&str> = seven.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["artifacts/01_context/threat_model.md", "findings.json", "report.md"]);
        let report = seven.files.iter().find(|f| f.path == "report.md").unwrap();
        assert_eq!(report.bytes, Some(9));
        assert_eq!(report.sha256.as_deref(), Some(format!("{:x}", sha2::Sha256::digest(b"# Report\n")).as_str()));
        assert_eq!(seven.counts, Some(CodexSecurityCounts { high: 1, ..Default::default() }), "its findings counted, never sent");
        let eight = found.iter().find(|f| f.run_id == "run-8").unwrap();
        assert_eq!(eight.status, "canceled", "as its manifest says");
        assert!(eight.counts.is_none());
        assert!(sealed_runs(&[dir.join("nowhere")], began, &thread).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A root inside the folder the thread works in (or the repository
    /// holding it) is never read: the harness never writes a scan there.
    #[test]
    fn a_root_inside_the_scanned_folder_is_never_read() {
        let dir = scratch("outside");
        let thread = "thr_01M9TMJKSQ160JH95HKR810MPF";
        let data = dir.join("data");
        let own = data.join("threads").join(thread).join(OUT_DIR);
        let home = data.join("homes/codex-security/out").join(thread);
        std::fs::create_dir_all(&own).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let elsewhere = dir.join("repo");
        std::fs::create_dir_all(&elsewhere).unwrap();
        assert_eq!(outside(vec![own.clone(), home.clone()], &elsewhere), [own.clone(), home.clone()], "a repo elsewhere");
        // A thread in its own folder, with no worktree: its own folder is
        // the one it scans, so only the home's is read.
        let work = data.join("threads").join(thread);
        assert_eq!(outside(vec![own.clone(), home.clone()], &work), vec![home.clone()]);
        let sibling = data.join("threads").join(format!("{thread}2"));
        std::fs::create_dir_all(&sibling).unwrap();
        assert_eq!(outside(vec![own.clone()], &sibling), [own], "a sibling folder is not around it");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A file is read once, never through a link, and no further than its
    /// bound; a folder of many folders is looked in no more than its cap.
    #[test]
    fn reads_are_bounded_and_never_through_a_link() {
        let dir = scratch("bounded");
        let big = dir.join("big.json");
        std::fs::write(&big, vec![b' '; (FINDINGS_MOST + 1) as usize]).unwrap();
        assert!(small_json(&big).is_none(), "too large");
        put(&dir.join("ok.json"), r#"{"findings":[]}"#);
        assert_eq!(small_json(&dir.join("ok.json")), Some(serde_json::json!({ "findings": [] })));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("ok.json"), dir.join("link.json")).unwrap();
            assert!(small_json(&dir.join("link.json")).is_none(), "a link");
            assert!(open_file(&dir.join("link.json")).is_none());
            let fifo = std::ffi::CString::new(dir.join("fifo.json").to_string_lossy().into_owned()).unwrap();
            assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
            assert!(small_json(&dir.join("fifo.json")).is_none(), "a FIFO, without waiting on it");
        }
        let (file, len) = open_file(&dir.join("ok.json")).unwrap();
        assert_eq!(sha256_of(file, len), Some(format!("{:x}", sha2::Sha256::digest(br#"{"findings":[]}"#))));
        let many = dir.join("many");
        for i in 0..(DIRS_MOST + 20) {
            put(&many.join(format!("d{i:04}")).join("f.txt"), "x");
        }
        let (mut dirs, mut out) = (0, Vec::new());
        walk(&many, &many, 0, &mut dirs, &mut out);
        assert!(dirs <= DIRS_MOST, "{dirs}");
        assert!(out.len() < DIRS_MOST + 20, "stopped at its cap: {}", out.len());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
