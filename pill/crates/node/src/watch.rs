//! Noticing that files in a folder changed, without reading the folder again.
//!
//! On Linux the system says which file changed (inotify), for the folder and
//! every folder under it, new ones included. On macOS (FSEvents) and Windows
//! the `notify` crate's native watcher says the same for the whole tree. Only
//! when no native watch can be had is the folder looked at again, once a
//! minute: its names, sizes and times; no file is read for that.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// What a folder's watch reports.
#[derive(Debug, PartialEq)]
pub enum Change {
    /// This file was written, made, moved in or out, or removed.
    File(PathBuf),
    /// Look at the whole folder again: the system dropped events, or the
    /// folder itself went or came.
    All,
}

/// A watch on one folder. Dropping it ends the watch: the polling or inotify
/// thread stops within [`STOP_CHECK`], and a native watcher (an FSEvents
/// stream on macOS) is stopped and released with it.
pub struct Watch {
    stop: Arc<AtomicBool>,
    /// The native watcher, where one runs; dropped (and so stopped) with the
    /// watch.
    _native: Option<Box<dyn Send>>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

/// How often a folder is looked at again where the system cannot say what
/// changed: only when no native watch could be started. Every look is a walk
/// of the whole folder (tens of thousands of files for a harness's history),
/// so it is rare.
pub const FALLBACK_POLL: Duration = Duration::from_secs(60);

/// How soon a polling thread notices its watch was dropped.
const STOP_CHECK: Duration = Duration::from_millis(500);

/// The longest a watched folder goes without a look at the whole of it: a
/// safety net in case a native watch goes silent (an FSEvents stream after
/// `fseventsd` restarts), or for a session file that is a symlink to one
/// outside the folder, whose writes no watch of the folder reports. The
/// whole look enters no symlinked subfolder either, so it does not cover
/// those. Any look at the whole folder (a rescan, the fallback poll) puts
/// it off again, so a polled folder never gets an extra one.
pub const SAFETY_LOOK: Duration = Duration::from_secs(60 * 60);

/// The shortest safety look `PILL_NODE_SAFETY_LOOK_MS` may set: every look
/// walks the whole folder.
pub const MIN_SAFETY_LOOK: Duration = Duration::from_secs(60);

/// [`SAFETY_LOOK`], or `PILL_NODE_SAFETY_LOOK_MS`.
pub fn safety_look_every() -> Duration {
    parse_safety_look(std::env::var("PILL_NODE_SAFETY_LOOK_MS").ok().as_deref())
}

/// The safety look a `PILL_NODE_SAFETY_LOOK_MS` value sets: junk falls back
/// to [`SAFETY_LOOK`], and anything below [`MIN_SAFETY_LOOK`] (0 included)
/// is raised to it.
fn parse_safety_look(value: Option<&str>) -> Duration {
    value
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(Duration::from_millis)
        .map_or(SAFETY_LOOK, |every| every.max(MIN_SAFETY_LOOK))
}

/// Watch `root` and everything under it. Changes go to `send` until the watch
/// is dropped or the channel is closed.
pub fn watch(root: &Path, send: tokio::sync::mpsc::UnboundedSender<Change>) -> Watch {
    let stop = Arc::new(AtomicBool::new(false));
    #[cfg(not(target_os = "linux"))]
    match native::start(root, send.clone()) {
        Ok(watcher) => return Watch { stop, _native: Some(Box::new(watcher)) },
        Err(err) => {
            tracing::warn!(folder = %root.display(), error = %err, "the system will not say what changes in this folder: it is looked at every 60 s instead");
        }
    }
    let (root, stopped) = (root.to_owned(), stop.clone());
    std::thread::Builder::new()
        .name("pill-node-watch".into())
        .spawn(move || {
            #[cfg(target_os = "linux")]
            if let Err(err) = inotify::run(&root, &send, &stopped) {
                tracing::warn!(folder = %root.display(), error = %err, "the system will not say what changes in this folder: it is looked at every 60 s instead");
            } else {
                return;
            }
            let _ = &root;
            poll(&send, &stopped, FALLBACK_POLL);
        })
        .expect("a thread for a folder's watch");
    Watch { stop, _native: None }
}

/// Where the system says nothing: ask for the whole folder to be looked at
/// again every `every`. Only names, sizes and times are compared. Ends soon
/// after the watch is dropped or the channel closes, not a whole `every` on.
fn poll(send: &tokio::sync::mpsc::UnboundedSender<Change>, stop: &AtomicBool, every: Duration) {
    loop {
        let due = std::time::Instant::now() + every;
        loop {
            if stop.load(Ordering::Acquire) || send.is_closed() {
                return;
            }
            let left = due.saturating_duration_since(std::time::Instant::now());
            if left.is_zero() {
                break;
            }
            std::thread::sleep(left.min(STOP_CHECK));
        }
        if send.send(Change::All).is_err() {
            return;
        }
    }
}

/// What a native watcher's events mean for a watch. Built on every platform,
/// so it is tested where the tests run (Linux), though only macOS and Windows
/// wire it to a live watcher.
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub(crate) struct Mapper {
    /// The folder as it was named.
    root: PathBuf,
    /// The folder's real path, where that differs (a home moved to another
    /// disk, `/tmp` on macOS). notify 9 names a change under the folder as it
    /// was given to it, but a real path may still come (a rescan above the
    /// folder, a watcher that resolves links): it is renamed back under
    /// `root`, else it would not be found under it.
    real: Option<PathBuf>,
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
impl Mapper {
    pub(crate) fn new(root: &Path) -> Self {
        let real = std::fs::canonicalize(root).ok().filter(|real| real != root);
        Self { root: root.to_owned(), real }
    }

    /// `path` under the folder as it was named.
    fn named(&self, path: &Path) -> PathBuf {
        if let Some(real) = &self.real
            && let Ok(rest) = path.strip_prefix(real)
        {
            return if rest.as_os_str().is_empty() { self.root.clone() } else { self.root.join(rest) };
        }
        path.to_owned()
    }

    /// The changes one native event stands for. Reads (`Access`) are none:
    /// the indexer's own reads must never wake it again.
    pub(crate) fn changes(&self, event: &notify::Event) -> Vec<Change> {
        use notify::EventKind;
        use notify::event::{ModifyKind, RemoveKind};
        if event.need_rescan() {
            return vec![Change::All];
        }
        if matches!(event.kind, EventKind::Access(_)) {
            return Vec::new();
        }
        let mut out = Vec::new();
        for path in &event.paths {
            let path = self.named(path);
            let renamed = matches!(event.kind, EventKind::Modify(ModifyKind::Name(_)));
            if path == self.root {
                // The folder itself went or was moved: whoever reads it looks
                // again (and finds it gone). Anything else of its own (its
                // time, its attributes) says nothing of the files in it.
                if renamed || matches!(event.kind, EventKind::Remove(_)) {
                    return vec![Change::All];
                }
                continue;
            }
            if !path.starts_with(&self.root) {
                continue;
            }
            // A folder removed takes the files in it: they are not named one
            // by one, so the whole folder is looked at again.
            if matches!(event.kind, EventKind::Remove(RemoveKind::Folder)) {
                return vec![Change::All];
            }
            // A folder made or moved in brings what is in it, which the
            // system may not name file by file.
            if (renamed || matches!(event.kind, EventKind::Create(_) | EventKind::Any)) && path.is_dir() {
                files_under(&path, &mut out);
                continue;
            }
            out.push(Change::File(path));
        }
        out
    }
}

/// Every file under `dir`, as changes.
#[cfg_attr(target_os = "linux", allow(dead_code))]
fn files_under(dir: &Path, out: &mut Vec<Change>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            files_under(&entry.path(), out);
        } else {
            out.push(Change::File(entry.path()));
        }
    }
}

/// The native watcher where inotify is not used: FSEvents on macOS,
/// ReadDirectoryChangesW on Windows.
#[cfg(not(target_os = "linux"))]
mod native {
    use super::*;
    use notify::Watcher;

    pub fn start(root: &Path, send: tokio::sync::mpsc::UnboundedSender<Change>) -> notify::Result<notify::RecommendedWatcher> {
        let mapper = Mapper::new(root);
        let folder = root.to_owned();
        let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| match event {
            Ok(event) => {
                for change in mapper.changes(&event) {
                    if send.send(change).is_err() {
                        return;
                    }
                }
            }
            Err(err) => {
                // Events may have been lost with it.
                tracing::warn!(folder = %folder.display(), error = %err, "a folder's watch reported an error: the folder is looked at again");
                let _ = send.send(Change::All);
            }
        })?;
        watcher.watch(root, notify::RecursiveMode::Recursive)?;
        Ok(watcher)
    }
}

#[cfg(target_os = "linux")]
mod inotify {
    use super::*;
    use std::collections::HashMap;
    use std::ffi::{CString, OsStr};
    use std::os::unix::ffi::OsStrExt;

    const FILE_EVENTS: u32 = libc::IN_CLOSE_WRITE | libc::IN_MODIFY | libc::IN_CREATE | libc::IN_DELETE | libc::IN_MOVED_FROM | libc::IN_MOVED_TO;
    const SELF_EVENTS: u32 = libc::IN_DELETE_SELF | libc::IN_MOVE_SELF;

    struct Fd(i32);

    impl Drop for Fd {
        fn drop(&mut self) {
            // SAFETY: the descriptor is ours and closed once.
            unsafe { libc::close(self.0) };
        }
    }

    fn add(fd: &Fd, dir: &Path, folders: &mut HashMap<i32, PathBuf>) {
        let Ok(name) = CString::new(dir.as_os_str().as_bytes()) else {
            return;
        };
        // SAFETY: a valid descriptor and a NUL-ended path.
        let wd = unsafe { libc::inotify_add_watch(fd.0, name.as_ptr(), FILE_EVENTS | SELF_EVENTS | libc::IN_ONLYDIR) };
        if wd < 0 {
            tracing::warn!(folder = %dir.display(), error = %std::io::Error::last_os_error(), "a folder could not be watched");
            return;
        }
        folders.insert(wd, dir.to_owned());
    }

    /// Watch `dir` and every folder under it. With `found`, the files in
    /// them are reported too: they came with a folder that was moved in.
    fn add_tree(fd: &Fd, dir: &Path, folders: &mut HashMap<i32, PathBuf>, found: Option<&tokio::sync::mpsc::UnboundedSender<Change>>) {
        add(fd, dir, folders);
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                add_tree(fd, &entry.path(), folders, found);
            } else if let Some(found) = found {
                let _ = found.send(Change::File(entry.path()));
            }
        }
    }

    pub fn run(root: &Path, send: &tokio::sync::mpsc::UnboundedSender<Change>, stop: &AtomicBool) -> std::io::Result<()> {
        // SAFETY: plain system call.
        let raw = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
        if raw < 0 {
            return Err(std::io::Error::last_os_error());
        }
        let fd = Fd(raw);
        let mut folders = HashMap::new();
        add_tree(&fd, root, &mut folders, None);
        if folders.is_empty() {
            return Err(std::io::Error::other("the folder itself could not be watched"));
        }
        let mut buffer = vec![0u8; 64 * 1024];
        let header = std::mem::size_of::<libc::inotify_event>();
        while !stop.load(Ordering::Acquire) {
            let mut wait = libc::pollfd { fd: fd.0, events: libc::POLLIN, revents: 0 };
            // SAFETY: one valid pollfd.
            let ready = unsafe { libc::poll(&mut wait, 1, 500) };
            if ready <= 0 {
                if send.is_closed() {
                    return Ok(());
                }
                continue;
            }
            // SAFETY: the buffer is ours and as long as we say.
            let read = unsafe { libc::read(fd.0, buffer.as_mut_ptr().cast(), buffer.len()) };
            if read <= 0 {
                continue;
            }
            let mut at = 0usize;
            while at + header <= read as usize {
                // SAFETY: the kernel writes whole events; the header is read
                // unaligned from the buffer.
                let event: libc::inotify_event = unsafe { std::ptr::read_unaligned(buffer.as_ptr().add(at).cast()) };
                let name_bytes = &buffer[at + header..at + header + event.len as usize];
                at += header + event.len as usize;
                if event.mask & libc::IN_Q_OVERFLOW != 0 {
                    if send.send(Change::All).is_err() {
                        return Ok(());
                    }
                    continue;
                }
                let Some(dir) = folders.get(&event.wd).cloned() else {
                    continue;
                };
                if event.mask & (SELF_EVENTS | libc::IN_IGNORED) != 0 {
                    folders.remove(&event.wd);
                    if dir == root {
                        // The folder itself went: whoever reads it looks again.
                        let _ = send.send(Change::All);
                        return Ok(());
                    }
                    continue;
                }
                let end = name_bytes.iter().position(|b| *b == 0).unwrap_or(name_bytes.len());
                if end == 0 {
                    continue;
                }
                let path = dir.join(OsStr::from_bytes(&name_bytes[..end]));
                if event.mask & libc::IN_ISDIR != 0 {
                    if event.mask & (libc::IN_CREATE | libc::IN_MOVED_TO) != 0 {
                        add_tree(&fd, &path, &mut folders, Some(send));
                    } else if event.mask & libc::IN_MOVED_FROM != 0 && send.send(Change::All).is_err() {
                        return Ok(());
                    }
                    continue;
                }
                if send.send(Change::File(path)).is_err() {
                    return Ok(());
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, CreateKind, DataChange, Flag, ModifyKind, RemoveKind, RenameMode};
    use notify::{Event, EventKind};

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-watch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn event(kind: EventKind, path: &Path) -> Event {
        Event::new(kind).add_path(path.to_owned())
    }

    #[test]
    fn a_written_made_moved_or_removed_file_is_named() {
        let root = scratch("files");
        let mapper = Mapper::new(&root);
        let file = root.join("a/b.jsonl");
        for kind in [
            EventKind::Create(CreateKind::File),
            EventKind::Modify(ModifyKind::Data(DataChange::Content)),
            EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
            EventKind::Remove(RemoveKind::File),
            EventKind::Any,
        ] {
            assert_eq!(mapper.changes(&event(kind, &file)), vec![Change::File(file.clone())], "{kind:?}");
        }
    }

    /// The indexer reads every file it is told of: a read must not tell it
    /// again, or it reads forever.
    #[test]
    fn a_read_is_no_change() {
        let root = scratch("reads");
        let mapper = Mapper::new(&root);
        for kind in [EventKind::Access(AccessKind::Read), EventKind::Access(AccessKind::Any)] {
            assert!(mapper.changes(&event(kind, &root.join("a.jsonl"))).is_empty(), "{kind:?}");
        }
    }

    #[test]
    fn dropped_events_or_the_folder_going_mean_look_at_it_all() {
        let root = scratch("rescan");
        let mapper = Mapper::new(&root);
        assert_eq!(mapper.changes(&Event::new(EventKind::Other).set_flag(Flag::Rescan)), vec![Change::All]);
        assert_eq!(mapper.changes(&event(EventKind::Remove(RemoveKind::Folder), &root)), vec![Change::All]);
        assert_eq!(mapper.changes(&event(EventKind::Modify(ModifyKind::Name(RenameMode::From)), &root)), vec![Change::All]);
        assert_eq!(mapper.changes(&event(EventKind::Remove(RemoveKind::Folder), &root.join("project"))), vec![Change::All]);
        // The folder's own time or attributes: nothing under it changed.
        assert!(mapper.changes(&event(EventKind::Modify(ModifyKind::Any), &root)).is_empty());
    }

    #[test]
    fn a_folder_moved_in_names_the_files_in_it() {
        let root = scratch("moved-in");
        let mapper = Mapper::new(&root);
        let folder = root.join("project");
        std::fs::create_dir_all(folder.join("deeper")).unwrap();
        std::fs::write(folder.join("one.jsonl"), "{}").unwrap();
        std::fs::write(folder.join("deeper/two.jsonl"), "{}").unwrap();
        let mut changes = mapper.changes(&event(EventKind::Modify(ModifyKind::Name(RenameMode::To)), &folder));
        changes.sort_by_key(|change| format!("{change:?}"));
        assert_eq!(changes, vec![Change::File(folder.join("deeper/two.jsonl")), Change::File(folder.join("one.jsonl"))]);
    }

    #[test]
    fn paths_outside_the_folder_are_not_its_changes() {
        let root = scratch("outside");
        let mapper = Mapper::new(&root);
        assert!(mapper.changes(&event(EventKind::Create(CreateKind::File), Path::new("/elsewhere/x.jsonl"))).is_empty());
    }

    /// FSEvents names files by their real path: a folder reached through a
    /// symlink still gets its changes, under the name it was watched by.
    #[cfg(unix)]
    #[test]
    fn a_folder_reached_through_a_symlink_gets_its_changes_under_its_own_name() {
        let base = scratch("symlinked");
        let real = base.join("disk/projects");
        std::fs::create_dir_all(&real).unwrap();
        let link = base.join("projects");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let mapper = Mapper::new(&link);
        let real_file = std::fs::canonicalize(&real).unwrap().join("p/s.jsonl");
        assert_eq!(mapper.changes(&event(EventKind::Create(CreateKind::File), &real_file)), vec![Change::File(link.join("p/s.jsonl"))]);
        let real_root = std::fs::canonicalize(&real).unwrap();
        assert_eq!(mapper.changes(&event(EventKind::Remove(RemoveKind::Folder), &real_root)), vec![Change::All]);
    }

    #[test]
    fn the_fallback_looks_again_at_most_once_a_minute() {
        assert!(FALLBACK_POLL >= Duration::from_secs(60));
    }

    /// The safety look is hourly unless told otherwise, and no setting makes
    /// it walk the folder more than once a minute.
    #[test]
    fn the_safety_look_is_hourly_and_floored_at_a_minute() {
        assert_eq!(SAFETY_LOOK, Duration::from_secs(3600));
        assert_eq!(parse_safety_look(None), SAFETY_LOOK);
        assert_eq!(parse_safety_look(Some("soon")), SAFETY_LOOK);
        assert_eq!(parse_safety_look(Some("-1")), SAFETY_LOOK);
        assert_eq!(parse_safety_look(Some("0")), MIN_SAFETY_LOOK);
        assert_eq!(parse_safety_look(Some("10")), MIN_SAFETY_LOOK);
        assert_eq!(parse_safety_look(Some("59999")), MIN_SAFETY_LOOK);
        assert_eq!(MIN_SAFETY_LOOK, Duration::from_secs(60));
        assert_eq!(parse_safety_look(Some(" 120000 ")), Duration::from_secs(120));
    }

    #[test]
    fn the_fallback_asks_for_the_whole_folder_and_stops_when_dropped() {
        let (send, mut changes) = tokio::sync::mpsc::unbounded_channel();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let thread = std::thread::spawn(move || poll(&send, &stopped, Duration::from_millis(20)));
        assert_eq!(changes.blocking_recv(), Some(Change::All));
        stop.store(true, Ordering::Release);
        let asked = std::time::Instant::now();
        thread.join().unwrap();
        assert!(asked.elapsed() < STOP_CHECK * 3, "{:?}", asked.elapsed());
    }

    /// A long interval does not keep the thread alive past its watch.
    #[test]
    fn the_fallback_does_not_outlive_its_watch_by_its_interval() {
        let (send, _changes) = tokio::sync::mpsc::unbounded_channel();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let thread = std::thread::spawn(move || poll(&send, &stopped, FALLBACK_POLL));
        std::thread::sleep(Duration::from_millis(50));
        stop.store(true, Ordering::Release);
        let asked = std::time::Instant::now();
        thread.join().unwrap();
        assert!(asked.elapsed() < STOP_CHECK * 3, "{:?}", asked.elapsed());
    }

    /// The live watch (inotify on Linux, FSEvents on macOS): a file made
    /// and written is named, and dropping the watch lets go of the channel.
    #[tokio::test]
    async fn a_live_watch_names_a_new_file_and_ends_when_dropped() {
        let root = scratch("live");
        let (send, mut changes) = tokio::sync::mpsc::unbounded_channel();
        let watch = watch(&root, send);
        // FSEvents starts its stream a moment after it is asked.
        tokio::time::sleep(Duration::from_millis(300)).await;
        let file = root.join("s.jsonl");
        std::fs::write(&file, "{}\n").unwrap();
        let named = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                match changes.recv().await {
                    Some(Change::File(path)) if path == file => return true,
                    Some(_) => continue,
                    None => return false,
                }
            }
        })
        .await
        .expect("the new file is named in time");
        assert!(named);
        drop(watch);
        let ended = tokio::time::timeout(Duration::from_secs(5), async {
            while changes.recv().await.is_some() {}
        })
        .await;
        assert!(ended.is_ok(), "the watch still holds the channel after it was dropped");
    }
}
