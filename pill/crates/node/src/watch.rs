//! Noticing that files in a folder changed, without reading the folder again.
//!
//! On Linux the system says which file changed (inotify), for the folder and
//! every folder under it, new ones included. On macOS (FSEvents) and Windows
//! the `notify` crate's native watcher says the same for the whole tree;
//! Windows ends it on a fatal error and when the folder is removed, and it is
//! then put back. Only when no native watch can be had is the folder looked at
//! again, once a minute: its names, sizes and times; no file is read for that.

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
    /// The native watcher, where one runs (`native::Native`); dropped (and so
    /// stopped) with the watch.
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
    match native::start(root, send.clone(), cfg!(windows)) {
        Ok(native) => return Watch { stop, _native: Some(Box::new(native)) },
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
/// ReadDirectoryChangesW on Windows. Built for the tests on Linux too, over
/// `notify`'s inotify, which also ends the watch of a folder that is removed.
#[cfg(any(not(target_os = "linux"), test))]
mod native {
    use super::*;
    use notify::Watcher;
    use std::sync::{Mutex, MutexGuard, PoisonError, Weak};
    use std::time::Instant;

    /// How long after a failed try an ended watch is tried again: this, then
    /// twice as long each time, up to [`FALLBACK_POLL`].
    const REWATCH_FIRST: Duration = Duration::from_secs(1);

    /// A native watcher on one folder, put back when it ends.
    pub struct Native {
        root: PathBuf,
        send: tokio::sync::mpsc::UnboundedSender<Change>,
        /// `None` until it watches. Never held by the watcher's own callback:
        /// on Windows a watcher call waits for the thread that runs it.
        pub(super) watcher: Mutex<Option<notify::RecommendedWatcher>>,
        pub(super) repair: Mutex<Repair>,
    }

    /// How an ended watch is put back.
    #[derive(Debug, Default, PartialEq)]
    pub(super) struct Repair {
        /// It ended, and the thread that puts it back has not seen so yet.
        pub(super) ended: bool,
        /// A thread is putting it back.
        pub(super) running: bool,
        /// Tries since the watch last held.
        pub(super) tries: u32,
        /// When it was last put back.
        pub(super) back_at: Option<Instant>,
    }

    impl Repair {
        /// How long to wait before the next try: none at first, then ever
        /// longer, until a watch put back has held for [`FALLBACK_POLL`]. So
        /// neither a folder gone for good nor a watch that ends as soon as it
        /// starts is tried in a tight loop.
        pub(super) fn wait(&mut self, now: Instant) -> Duration {
            if self.back_at.take().is_some_and(|at| now.saturating_duration_since(at) >= FALLBACK_POLL) {
                self.tries = 0;
            }
            let wait = match self.tries {
                0 => Duration::ZERO,
                tries => REWATCH_FIRST.saturating_mul(1 << (tries - 1).min(16)).min(FALLBACK_POLL),
            };
            self.tries = self.tries.saturating_add(1);
            wait
        }
    }

    fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Watch `root`. `ends`: whether the system ends a watch it reports an
    /// error for, and one whose folder is removed, even if the folder comes
    /// back (Windows): such a watch is put back. FSEvents watches a path,
    /// whatever is there, and needs none of it.
    pub fn start(root: &Path, send: tokio::sync::mpsc::UnboundedSender<Change>, ends: bool) -> notify::Result<Arc<Native>> {
        let native = Arc::new(Native { root: root.to_owned(), send: send.clone(), watcher: Mutex::default(), repair: Mutex::default() });
        let mapper = Mapper::new(root);
        let (folder, me) = (root.to_owned(), Arc::downgrade(&native));
        let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let ended = ends && ended(&folder, &event);
            match event {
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
            }
            if ended {
                Native::put_back(&me);
            }
        })?;
        watcher.watch(root, notify::RecursiveMode::Recursive)?;
        *lock(&native.watcher) = Some(watcher);
        Ok(native)
    }

    /// Whether `event` says the watch on `root` ended: Windows names the folder
    /// as it was watched, for an error and a removal both.
    pub(super) fn ended(root: &Path, event: &notify::Result<notify::Event>) -> bool {
        match event {
            Ok(event) => matches!(event.kind, notify::EventKind::Remove(_)) && event.paths.iter().any(|path| path == root),
            Err(err) => err.paths.is_empty() || err.paths.iter().any(|path| path == root),
        }
    }

    impl Native {
        /// The watch ended: a thread puts it back, and ends once it has.
        pub(super) fn put_back(me: &Weak<Native>) {
            let Some(native) = me.upgrade() else { return };
            {
                let mut repair = lock(&native.repair);
                repair.ended = true;
                if std::mem::replace(&mut repair.running, true) {
                    return;
                }
            }
            // It holds the watch only while it tries, so a dropped one goes.
            let me = me.clone();
            if let Err(err) = std::thread::Builder::new().name("pill-node-rewatch".into()).spawn(move || Self::keep_trying(&me)) {
                lock(&native.repair).running = false;
                tracing::warn!(folder = %native.root.display(), error = %err, "a folder's watch ended and could not be put back");
            }
        }

        fn keep_trying(me: &Weak<Native>) {
            let mut looked = Instant::now();
            let mut watching = false;
            loop {
                let wait = {
                    let Some(native) = me.upgrade() else { return };
                    let mut repair = lock(&native.repair);
                    // It may have ended again since it was put back.
                    if !std::mem::take(&mut repair.ended) && watching {
                        repair.running = false;
                        return;
                    }
                    repair.wait(Instant::now())
                };
                let due = Instant::now() + wait;
                loop {
                    let left = due.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    std::thread::sleep(left.min(STOP_CHECK));
                    if me.strong_count() == 0 {
                        return;
                    }
                }
                let Some(native) = me.upgrade() else { return };
                watching = native.watch_again();
                if watching {
                    lock(&native.repair).back_at = Some(Instant::now());
                } else if looked.elapsed() < FALLBACK_POLL || !native.root.exists() {
                    continue;
                }
                // Back: what changed meanwhile was not seen. Not back, though
                // the folder is there: looked at as one never watched is.
                looked = Instant::now();
                if native.send.send(Change::All).is_err() {
                    return;
                }
            }
        }

        fn watch_again(&self) -> bool {
            let mut slot = lock(&self.watcher);
            // Still being started: tried again in a moment.
            let Some(watcher) = slot.as_mut() else { return false };
            // An error: the watcher let go of it already.
            let _ = watcher.unwatch(&self.root);
            match watcher.watch(&self.root, notify::RecursiveMode::Recursive) {
                Ok(()) => true,
                Err(err) => {
                    tracing::debug!(folder = %self.root.display(), error = %err, "a folder's watch could not be put back yet");
                    false
                }
            }
        }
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

    /// Everything told until nothing more is for a moment.
    async fn quiet(changes: &mut tokio::sync::mpsc::UnboundedReceiver<Change>) {
        while tokio::time::timeout(Duration::from_millis(400), changes.recv()).await.is_ok_and(|change| change.is_some()) {}
    }

    async fn told(changes: &mut tokio::sync::mpsc::UnboundedReceiver<Change>, want: &Change) {
        tokio::time::timeout(Duration::from_secs(30), async { while changes.recv().await.expect("the watch holds the channel") != *want {} })
            .await
            .unwrap_or_else(|_| panic!("{want:?} is told in time"));
    }

    #[test]
    fn a_native_watch_ends_with_its_own_folder_or_an_error_only() {
        let root = Path::new("/r/a");
        let removed = |path: &str| Ok(event(EventKind::Remove(RemoveKind::Folder), Path::new(path)));
        let error = || notify::Error::generic("the read failed");
        assert!(native::ended(root, &removed("/r/a")));
        assert!(native::ended(root, &Err(error())), "any folder");
        assert!(native::ended(root, &Err(error().add_path("/r/a".into()))));
        assert!(!native::ended(root, &Err(error().add_path("/r/b".into()))));
        assert!(!native::ended(root, &removed("/r/a/deep")));
        assert!(!native::ended(root, &removed("/r")));
        assert!(!native::ended(root, &Ok(event(EventKind::Modify(ModifyKind::Any), root))));
        assert!(!native::ended(root, &Ok(Event::new(EventKind::Other).set_flag(Flag::Rescan))));
    }

    /// At once, then ever less often, until a watch put back has held a while.
    #[test]
    fn an_ended_watch_is_not_put_back_in_a_loop() {
        let start = std::time::Instant::now();
        let mut repair = native::Repair::default();
        let waits: Vec<u64> = (0..40).map(|_| repair.wait(start).as_secs()).collect();
        assert_eq!(waits[..9], [0, 1, 2, 4, 8, 16, 32, 60, 60]);
        assert!(waits[9..].iter().all(|wait| *wait == 60));
        // Put back, and ended again as soon: still the long wait.
        repair.back_at = Some(start);
        assert_eq!(repair.wait(start + Duration::from_secs(1)), FALLBACK_POLL);
        // Put back, and held.
        repair.back_at = Some(start);
        assert_eq!(repair.wait(start + FALLBACK_POLL), Duration::ZERO);
    }

    #[tokio::test]
    async fn a_native_watch_comes_back_with_its_folder() {
        let root = scratch("native-gone");
        let (send, mut changes) = tokio::sync::mpsc::unbounded_channel();
        let native = native::start(&root, send, true).unwrap();
        std::fs::remove_dir(&root).unwrap();
        // It went.
        told(&mut changes, &Change::All).await;
        quiet(&mut changes).await;
        std::fs::create_dir(&root).unwrap();
        // It is watched again.
        told(&mut changes, &Change::All).await;
        let file = root.join("s.jsonl");
        std::fs::write(&file, "{}").unwrap();
        told(&mut changes, &Change::File(file)).await;
        // The thread that put it back is done.
        let done = tokio::time::timeout(Duration::from_secs(5), async {
            while native.repair.lock().unwrap().running {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        });
        assert!(done.await.is_ok(), "{:?}", native.repair.lock().unwrap());
    }

    #[tokio::test]
    async fn a_native_watch_that_ended_with_an_error_is_put_back() {
        use notify::Watcher;
        let root = scratch("native-error");
        let (send, mut changes) = tokio::sync::mpsc::unbounded_channel();
        let native = native::start(&root, send, true).unwrap();
        quiet(&mut changes).await;
        // As Windows does: the system lets go of the watch, then says so.
        native.watcher.lock().unwrap().as_mut().unwrap().unwatch(&root).unwrap();
        native::Native::put_back(&Arc::downgrade(&native));
        told(&mut changes, &Change::All).await;
        let file = root.join("s.jsonl");
        std::fs::write(&file, "{}").unwrap();
        told(&mut changes, &Change::File(file)).await;
    }

    /// Dropped while its folder is gone, the watch ends with the thread that
    /// would put it back.
    #[tokio::test]
    async fn a_native_watch_dropped_while_gone_lets_go_of_the_channel() {
        let root = scratch("native-dropped");
        let (send, mut changes) = tokio::sync::mpsc::unbounded_channel();
        let native = native::start(&root, send, true).unwrap();
        std::fs::remove_dir(&root).unwrap();
        told(&mut changes, &Change::All).await;
        quiet(&mut changes).await;
        assert!(native.repair.lock().unwrap().running);
        drop(native);
        let ended = tokio::time::timeout(Duration::from_secs(5), async { while changes.recv().await.is_some() {} }).await;
        assert!(ended.is_ok(), "the watch still holds the channel after it was dropped");
    }

    /// macOS watches the path, whatever is there: nothing is put back.
    #[tokio::test]
    async fn a_native_watch_that_does_not_end_is_left_alone() {
        let root = scratch("native-left");
        let (send, mut changes) = tokio::sync::mpsc::unbounded_channel();
        let native = native::start(&root, send, false).unwrap();
        std::fs::remove_dir(&root).unwrap();
        told(&mut changes, &Change::All).await;
        quiet(&mut changes).await;
        assert_eq!(*native.repair.lock().unwrap(), native::Repair::default());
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
