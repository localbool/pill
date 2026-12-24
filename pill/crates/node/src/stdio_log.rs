//! The node's own standard output and error, kept bounded when they are
//! files.
//!
//! What starts the node often points its standard output and error at a
//! file and never looks at it again: launchd's `StandardOutPath` /
//! `StandardErrorPath` (`~/.pill/node.log`, `~/.pill/node.err.log`), the
//! hub's own node (`local-node/node.log`), an agent-managed node
//! (`pill-node.log`). The engine's logging writes every line both there and
//! to its own `zeron-node.log`, which it moves to `.old` past 64 MiB; the
//! file the node was started with had nothing doing the same, and grew for
//! as long as the node ran (458 MB seen).
//!
//! So the node moves it aside itself, the same way: past [`LIMIT`] the file
//! goes to `.old`, the one before that to `.old.2`, the oldest goes, and a
//! fresh file is opened at the same path and put in place of the old one
//! under the same descriptors (`dup2`): nothing written is lost, and whoever
//! reads the path reads the newest lines. Only a regular file is touched,
//! and only one still at the path it was first seen at (one someone else
//! moved is theirs). A pipe, a terminal or `/dev/null` is left alone.
//!
//! A process the node started before the move, holding the descriptor it
//! was given, writes on into `.old` until it ends.

use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::time::Duration;

/// The variable that sets [`LIMIT`] in MiB; `0` turns the moving off.
pub const LIMIT_VAR: &str = "PILL_NODE_STDIO_LOG_MAX_MB";
/// How large the file grows before it moves to `.old`: as the engine's own
/// log does.
pub const LIMIT: u64 = 64 * MIB;
/// Earlier files kept: `.old`, then `.old.2`.
pub const KEEP: usize = 2;
/// How often the size is looked at: one `fstat` per stream.
#[cfg(unix)]
const EVERY: Duration = Duration::from_secs(60);
const MIB: u64 = 1024 * 1024;

/// One file moved aside.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rotated {
    /// Where it was, and where the fresh one now is.
    pub path: PathBuf,
    /// Its size when it moved.
    pub bytes: u64,
    /// The descriptors that now write to the fresh one.
    pub fds: Vec<i32>,
}

/// [`LIMIT`], or what `get(LIMIT_VAR)` says; none when that is `0` (off).
pub fn limit_from(get: impl Fn(&str) -> Option<String>) -> Option<u64> {
    match get(LIMIT_VAR).and_then(|value| value.trim().parse::<u64>().ok()) {
        Some(0) => None,
        Some(mib) => Some(mib.saturating_mul(MIB)),
        None => Some(LIMIT),
    }
}

/// Moves the node's standard output and error aside whenever they pass the
/// limit: once now, then every [`EVERY`], on a thread of its own. Nothing
/// when the limit is off.
#[cfg(unix)]
pub fn keep_bounded() {
    let Some(limit) = limit_from(|name| std::env::var(name).ok()) else {
        tracing::info!("the node's standard output and error are never moved aside ({LIMIT_VAR}=0)");
        return;
    };
    let mut watch = Watch::new(&[libc::STDOUT_FILENO, libc::STDERR_FILENO]);
    let say = |rotated: Vec<Rotated>| {
        for moved in rotated {
            tracing::info!(path = %moved.path.display(), bytes = moved.bytes, fds = ?moved.fds, "the node's log file passed its limit: moved to .old, a fresh one opened in its place");
        }
    };
    say(watch.rotate_over(limit, KEEP));
    let spawned = std::thread::Builder::new().name("stdio-log".into()).spawn(move || {
        loop {
            std::thread::sleep(EVERY);
            say(watch.rotate_over(limit, KEEP));
        }
    });
    if let Err(err) = spawned {
        tracing::warn!(error = %err, "the node's log files are not kept bounded: no thread for it");
    }
}

#[cfg(not(unix))]
pub fn keep_bounded() {}

/// Moves this process's standard output and error aside once, now, if
/// they are past the limit: no thread, no logging set up, nothing left
/// running. For a process that must stay single-threaded (a coalition
/// worker forks agents) and whose output nothing else bounds: every one
/// shares one file (`coalition-workers.log`), so each start keeps it
/// bounded. What fails is said on standard error, once.
#[cfg(unix)]
pub fn rotate_once() -> Vec<Rotated> {
    let Some(limit) = limit_from(|name| std::env::var(name).ok()) else {
        return Vec::new();
    };
    let mut watch = Watch::new(&[libc::STDOUT_FILENO, libc::STDERR_FILENO]);
    let rotated = watch.rotate_over(limit, KEEP);
    for (path, error) in watch.take_failures() {
        eprintln!("pill: {} could not be moved aside: {error}", path.display());
    }
    rotated
}

#[cfg(not(unix))]
pub fn rotate_once() -> Vec<Rotated> {
    Vec::new()
}

/// Whether a run of `failures` failed moves of one file says the last one:
/// the 1st, 2nd, 4th, .. 64th, then every 64th (about hourly, at one look
/// a minute); a folder that never lets the file move does not fill it with
/// the same line every minute.
pub fn warn_due(failures: u32) -> bool {
    const EVERY: u32 = 64;
    failures > 0 && if failures <= EVERY { failures.is_power_of_two() } else { failures.is_multiple_of(EVERY) }
}

/// Whether `path` is an earlier file ([`previous`]): `.old`, `.old.N`. A
/// descriptor found writing to one (its file moved aside by another process
/// sharing it, between that process's open and this one's look) is not
/// moved again.
#[cfg(unix)]
fn is_previous(path: &Path) -> bool {
    let name = path.file_name().map(|name| name.to_string_lossy()).unwrap_or_default();
    name.ends_with(".old")
        || name.rsplit_once(".old.").is_some_and(|(_, generation)| !generation.is_empty() && generation.bytes().all(|b| b.is_ascii_digit()))
}

/// Descriptors on one file: its device and inode, its size, its mode, and
/// the descriptors.
#[cfg(unix)]
type Group = ((u64, u64), u64, u32, Vec<i32>);

/// Descriptors kept bounded, and the path each was first seen at.
#[cfg(unix)]
pub struct Watch {
    fds: Vec<i32>,
    paths: std::collections::HashMap<i32, PathBuf>,
    /// Each path whose moves have failed since its last that worked: how
    /// many, and the last error ([`warn_due`]).
    failures: std::collections::HashMap<PathBuf, (u32, String)>,
}

#[cfg(unix)]
impl Watch {
    pub fn new(fds: &[i32]) -> Watch {
        let mut watch = Watch { fds: fds.to_vec(), paths: std::collections::HashMap::new(), failures: std::collections::HashMap::new() };
        watch.note_paths();
        watch
    }

    /// The path of each descriptor on a regular file, the first time it is
    /// seen on one. The system names a descriptor's file where it is now:
    /// one that has since moved names elsewhere, and is not this node's to
    /// move again.
    fn note_paths(&mut self) {
        for &fd in &self.fds {
            if !self.paths.contains_key(&fd)
                && fstat(fd).is_some_and(|stat| stat.st_mode & libc::S_IFMT == libc::S_IFREG)
                && let Some(path) = fd_path(fd)
                && !is_previous(&path)
            {
                self.paths.insert(fd, path);
            }
        }
    }

    /// Each descriptor that writes to a regular file of `limit` bytes or
    /// more, still at the path it was first seen at: the file moved to
    /// `.old` (the earlier ones back one place, at most `keep` of them), a
    /// fresh one at its path put in its place. Descriptors on one file move
    /// together, once.
    pub fn rotate_over(&mut self, limit: u64, keep: usize) -> Vec<Rotated> {
        use std::io::Write as _;
        self.note_paths();
        // What is buffered goes to the file it was written for.
        let _ = std::io::stdout().flush();
        let _ = std::io::stderr().flush();
        let mut groups: Vec<Group> = Vec::new();
        for &fd in &self.fds {
            let Some(stat) = fstat(fd) else { continue };
            if stat.st_mode & libc::S_IFMT != libc::S_IFREG {
                continue;
            }
            // The field types differ by platform (macOS's `st_dev` is an
            // `i32`, its `st_mode` a `u16`): cast on every one.
            #[allow(clippy::unnecessary_cast)]
            let key = (stat.st_dev as u64, stat.st_ino as u64);
            match groups.iter_mut().find(|group| group.0 == key) {
                Some(group) => group.3.push(fd),
                #[allow(clippy::unnecessary_cast)]
                None => groups.push((key, stat.st_size as u64, (stat.st_mode & 0o7777) as u32, vec![fd])),
            }
        }
        let mut rotated = Vec::new();
        for (key, bytes, mode, fds) in groups {
            if bytes < limit {
                continue;
            }
            let Some(path) = self.paths.get(&fds[0]).cloned() else { continue };
            // Still where it was first seen, by the system's word and the
            // path's: one moved by someone else is left to them.
            let at_path = std::fs::metadata(&path).ok().map(|meta| {
                use std::os::unix::fs::MetadataExt;
                (meta.dev(), meta.ino())
            });
            if fd_path(fds[0]).as_deref() != Some(path.as_path()) || at_path != Some(key) {
                continue;
            }
            match rotate(&path, &fds, mode, bytes, keep) {
                Ok(()) => {
                    if let Some((failures, _)) = self.failures.remove(&path) {
                        tracing::info!(path = %path.display(), failures, "the node's log file moves aside again");
                    }
                    rotated.push(Rotated { path, bytes, fds });
                }
                Err(err) => {
                    let (failures, last) = self.failures.entry(path.clone()).or_insert((0, String::new()));
                    *failures = failures.saturating_add(1);
                    *last = err.to_string();
                    if warn_due(*failures) {
                        tracing::warn!(path = %path.display(), error = %err, failures = *failures, "the node's log file could not be moved aside; said again less often while it keeps failing");
                    }
                }
            }
        }
        rotated
    }

    /// How many moves of `path` have failed since its last that worked.
    pub fn failures(&self, path: &Path) -> u32 {
        self.failures.get(path).map_or(0, |(failures, _)| *failures)
    }

    /// The paths whose moves are failing, and the last error of each,
    /// taken: counted from none again.
    pub fn take_failures(&mut self) -> Vec<(PathBuf, String)> {
        self.failures.drain().map(|(path, (_, error))| (path, error)).collect()
    }
}

#[cfg(unix)]
fn rotate(path: &Path, fds: &[i32], mode: u32, bytes: u64, keep: usize) -> std::io::Result<()> {
    use std::io::Write as _;
    use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
    use std::os::unix::io::AsRawFd as _;
    shift(path, keep)?;
    let mut fresh = std::fs::OpenOptions::new().create(true).append(true).mode(mode).open(path)?;
    // Whatever the umask took off: as the file it replaces.
    let _ = fresh.set_permissions(std::fs::Permissions::from_mode(mode));
    let _ = writeln!(fresh, "pill-node: {} moved to {} at {bytes} bytes; this file goes on from there", path.display(), previous(path, 1).display());
    for &fd in fds {
        // SAFETY: both descriptors are open; `dup2` closes `fd` and makes it
        // a copy of `fresh`'s in one step, so no write lands in between.
        if unsafe { libc::dup2(fresh.as_raw_fd(), fd) } < 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(())
}

/// The earlier file `generation` moves back: 1 is `.old`, then `.old.2`.
pub fn previous(path: &Path, generation: usize) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".old");
    if generation > 1 {
        name.push(format!(".{generation}"));
    }
    name.into()
}

/// The earlier files back one place, the oldest gone, then `path` to
/// `.old`. With `keep` 0, `path` itself goes.
#[cfg(unix)]
fn shift(path: &Path, keep: usize) -> std::io::Result<()> {
    if keep == 0 {
        return std::fs::remove_file(path);
    }
    let _ = std::fs::remove_file(previous(path, keep));
    for generation in (1..keep).rev() {
        let _ = std::fs::rename(previous(path, generation), previous(path, generation + 1));
    }
    std::fs::rename(path, previous(path, 1))
}

#[cfg(unix)]
fn fstat(fd: i32) -> Option<libc::stat> {
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: `fstat` writes a whole `stat` on success and nothing else.
    if unsafe { libc::fstat(fd, stat.as_mut_ptr()) } != 0 {
        return None;
    }
    // SAFETY: filled in above.
    Some(unsafe { stat.assume_init() })
}

/// The path a descriptor was opened at, when the system can say and the
/// file is still there.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn fd_path(fd: i32) -> Option<PathBuf> {
    let path = std::fs::read_link(format!("/proc/self/fd/{fd}")).ok()?;
    if !path.is_absolute() || path.to_string_lossy().ends_with(" (deleted)") {
        return None;
    }
    Some(path)
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn fd_path(fd: i32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt as _;
    let mut buf = vec![0u8; libc::PATH_MAX as usize + 1];
    // SAFETY: `F_GETPATH` writes at most `MAXPATHLEN` (`PATH_MAX`) bytes,
    // nul-ended, into the buffer, which is larger.
    if unsafe { libc::fcntl(fd, libc::F_GETPATH, buf.as_mut_ptr()) } < 0 {
        return None;
    }
    let len = buf.iter().position(|&b| b == 0)?;
    let path = PathBuf::from(std::ffi::OsStr::from_bytes(&buf[..len]));
    path.is_absolute().then_some(path)
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "android", target_os = "macos", target_os = "ios"))))]
fn fd_path(_: i32) -> Option<PathBuf> {
    None
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Write as _;
    use std::os::unix::io::AsRawFd as _;

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-stdio-log-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // The path the system gives back for a descriptor is the real one.
        dir.canonicalize().unwrap()
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap_or_default()
    }

    fn append(path: &Path) -> std::fs::File {
        std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap()
    }

    #[test]
    fn the_limit_comes_from_the_environment_and_zero_turns_it_off() {
        assert_eq!(limit_from(|_| None), Some(LIMIT));
        assert_eq!(limit_from(|_| Some("8".into())), Some(8 * MIB));
        assert_eq!(limit_from(|_| Some(" 0 ".into())), None);
        assert_eq!(limit_from(|_| Some("lots".into())), Some(LIMIT), "unreadable: the default");
    }

    #[test]
    fn a_file_past_its_limit_moves_to_old_and_writing_goes_on_in_a_fresh_one() {
        let dir = dir("moves");
        let log = dir.join("node.log");
        let mut out = append(&log);
        let fd = out.as_raw_fd();
        out.write_all(&[b'a'; 100]).unwrap();
        assert!(Watch::new(&[fd]).rotate_over(101, KEEP).is_empty(), "under its limit: left alone");
        assert_eq!(read(&log).len(), 100);

        let mut watch = Watch::new(&[fd]);
        let moved = watch.rotate_over(100, KEEP);
        assert_eq!(moved, [Rotated { path: log.clone(), bytes: 100, fds: vec![fd] }]);
        assert_eq!(read(&previous(&log, 1)), "a".repeat(100));
        out.write_all(b"after\n").unwrap();
        let fresh = read(&log);
        assert!(fresh.starts_with("pill-node: ") && fresh.contains("moved to") && fresh.ends_with("after\n"), "{fresh}");
        assert!(!read(&previous(&log, 1)).contains("after"), "nothing written after the move lands in .old");

        // Twice more: .old to .old.2, and the oldest gone.
        out.write_all(&[b'b'; 200]).unwrap();
        assert_eq!(watch.rotate_over(100, KEEP).len(), 1);
        out.write_all(&[b'c'; 200]).unwrap();
        assert_eq!(watch.rotate_over(100, KEEP).len(), 1);
        assert!(read(&previous(&log, 1)).ends_with(&"c".repeat(200)));
        assert!(read(&previous(&log, 2)).ends_with(&"b".repeat(200)));
        assert!(!previous(&log, 3).exists(), "no more than two kept");
        assert!(!read(&previous(&log, 2)).contains("aaaa"), "the oldest gone");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn output_and_error_on_one_file_move_once_together() {
        let dir = dir("together");
        let log = dir.join("node.log");
        let mut out = append(&log);
        // SAFETY: a copy of an open descriptor.
        let err_fd = unsafe { libc::dup(out.as_raw_fd()) };
        assert!(err_fd >= 0);
        out.write_all(&[b'x'; 64]).unwrap();
        let moved = Watch::new(&[out.as_raw_fd(), err_fd]).rotate_over(10, KEEP);
        assert_eq!(moved.len(), 1, "{moved:?}");
        assert_eq!(moved[0].fds, [out.as_raw_fd(), err_fd]);
        out.write_all(b"out\n").unwrap();
        // SAFETY: `err_fd` is open, and this file owns it from here.
        let mut err = unsafe { <std::fs::File as std::os::unix::io::FromRawFd>::from_raw_fd(err_fd) };
        err.write_all(b"err\n").unwrap();
        let fresh = read(&log);
        assert!(fresh.contains("out\n") && fresh.contains("err\n"), "{fresh}");
        assert!(!previous(&log, 2).exists(), "moved once, not twice");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn separate_files_each_move_on_their_own() {
        let dir = dir("apart");
        let (out_path, err_path) = (dir.join("node.log"), dir.join("node.err.log"));
        let mut out = append(&out_path);
        let mut err = append(&err_path);
        out.write_all(&[b'o'; 50]).unwrap();
        err.write_all(&[b'e'; 5]).unwrap();
        let moved = Watch::new(&[out.as_raw_fd(), err.as_raw_fd()]).rotate_over(10, KEEP);
        assert_eq!(moved.iter().map(|moved| moved.path.clone()).collect::<Vec<_>>(), std::slice::from_ref(&out_path), "only the one past its limit");
        assert_eq!(read(&err_path), "eeeee");
        err.write_all(b"!").unwrap();
        assert_eq!(read(&err_path), "eeeee!");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failing_move_is_said_less_often_the_longer_it_keeps_failing() {
        let said: Vec<u32> = (1..=200).filter(|&failures| warn_due(failures)).collect();
        assert_eq!(said, [1, 2, 4, 8, 16, 32, 64, 128, 192]);
        assert!(!warn_due(0));
        assert!(warn_due(64 * 1000), "never silent for good");
    }

    #[test]
    fn failed_moves_are_counted_until_one_works() {
        let dir = dir("fails");
        let log = dir.join("node.log");
        let mut out = append(&log);
        out.write_all(&[b'f'; 50]).unwrap();
        // `.old` a folder with something in it: the file cannot be renamed
        // onto it, whoever runs this (root included).
        std::fs::create_dir_all(previous(&log, 1).join("in")).unwrap();
        let mut watch = Watch::new(&[out.as_raw_fd()]);
        for n in 1..=5 {
            assert!(watch.rotate_over(10, 1).is_empty());
            assert_eq!(watch.failures(&log), n);
        }
        assert_eq!(read(&log).len(), 50, "nothing lost");
        // The folder gone: it moves, and the count starts over.
        std::fs::remove_dir_all(previous(&log, 1)).unwrap();
        assert_eq!(watch.rotate_over(10, 1).len(), 1);
        assert_eq!(watch.failures(&log), 0);
        assert_eq!(read(&previous(&log, 1)), "f".repeat(50));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_earlier_file_is_never_moved_again() {
        assert!(is_previous(Path::new("/x/coalition.log.old")));
        assert!(is_previous(Path::new("/x/coalition.log.old.2")));
        assert!(!is_previous(Path::new("/x/coalition.log")));
        assert!(!is_previous(Path::new("/x/coalition.log.old.")));
        assert!(!is_previous(Path::new("/x/old.log")));
        // A descriptor still writing to the file another process moved to
        // `.old` (its own open came before that move) leaves it there.
        let dir = dir("earlier");
        let log = dir.join("coalition.log");
        let mut out = append(&log);
        out.write_all(&[b'w'; 50]).unwrap();
        std::fs::rename(&log, previous(&log, 1)).unwrap();
        assert!(Watch::new(&[out.as_raw_fd()]).rotate_over(10, KEEP).is_empty());
        assert!(previous(&log, 1).exists() && !previous(&log, 2).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_pipe_or_a_file_moved_by_someone_else_is_left_alone() {
        let mut fds = [0i32; 2];
        // SAFETY: `pipe` fills both.
        assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
        assert!(Watch::new(&[fds[1]]).rotate_over(0, KEEP).is_empty());
        // SAFETY: both ours.
        unsafe {
            libc::close(fds[0]);
            libc::close(fds[1]);
        }

        let dir = dir("moved");
        let log = dir.join("node.log");
        let mut out = append(&log);
        let mut watch = Watch::new(&[out.as_raw_fd()]);
        out.write_all(&[b'z'; 50]).unwrap();
        // Someone else's rotation: the descriptor's file is no longer at the
        // path it names.
        std::fs::rename(&log, dir.join("node.log.1")).unwrap();
        std::fs::write(&log, b"theirs").unwrap();
        assert!(watch.rotate_over(10, KEEP).is_empty());
        assert_eq!(read(&log), "theirs");
        assert!(!previous(&log, 1).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
