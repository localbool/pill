//! A folder of one call's own, for the files a manager's CLI keeps while it
//! runs (a vault copy, a session, a config with a token in it): made fresh,
//! read by this user alone, and deleted when the call ends or is dropped.
//! Bitwarden, Proton Pass and Dashlane each run in one.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

/// How often, and how many times, a folder that could not be deleted is
/// tried again: for 10 seconds.
const WIPE_AGAIN_EVERY: Duration = Duration::from_millis(100);
const WIPE_TRIES: u32 = 100;

/// The folder, `0700` on Unix, deleted with all in it when it goes.
pub(crate) struct PrivateHome {
    /// Whole: a CLI starts in another folder than this process's, so a
    /// relative one (`TMPDIR=tmp`) would be another place to it.
    pub(crate) path: PathBuf,
}

impl PrivateHome {
    /// A new folder in `root`, its name starting with `prefix`.
    pub(crate) fn new(root: &Path, prefix: &str) -> io::Result<PrivateHome> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = std::path::absolute(root)?;
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        let mut tries = 8;
        loop {
            let path = root.join(format!("{prefix}-{}-{nanos:x}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            tries -= 1;
            match builder.create(&path) {
                Ok(()) => return Ok(PrivateHome { path }),
                // Never one already there.
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists && tries > 0 => {}
                Err(err) => return Err(err),
            }
        }
    }
}

impl Drop for PrivateHome {
    /// Windows deletes no file still open, and a CLI ended with a call that
    /// was dropped may hold one for a moment yet: tried again beside the
    /// caller, never holding it up.
    fn drop(&mut self) {
        if !wiped(&self.path) {
            wipe_later(self.path.clone(), wiped, |wiping| std::thread::Builder::new().name("pill-home-wipe".into()).spawn(wiping).map(drop));
        }
    }
}

/// Deletes `path` and all in it: whether it is gone.
fn wiped(path: &Path) -> bool {
    std::fs::remove_dir_all(path).is_ok() || !path.exists()
}

fn not_wiped(path: &Path) {
    eprintln!("pill: a password manager CLI's private folder could not be deleted: {}", path.display());
}

/// Tries `wipe` on `path` again until it is gone, on the thread `start`
/// starts. With no thread to be had, a task of the caller's runtime does it:
/// a drop runs on one of its workers, which must never sleep.
fn wipe_later(path: PathBuf, wipe: fn(&Path) -> bool, start: impl FnOnce(Box<dyn FnOnce() + Send>) -> io::Result<()>) {
    let on_thread = path.clone();
    let started = start(Box::new(move || {
        for _ in 0..WIPE_TRIES {
            std::thread::sleep(WIPE_AGAIN_EVERY);
            if wipe(&on_thread) {
                return;
            }
        }
        not_wiped(&on_thread);
    }));
    if started.is_ok() {
        return;
    }
    let Ok(runtime) = tokio::runtime::Handle::try_current() else { return not_wiped(&path) };
    runtime.spawn(async move {
        for _ in 0..WIPE_TRIES {
            tokio::time::sleep(WIPE_AGAIN_EVERY).await;
            if wipe(&path) {
                return;
            }
        }
        not_wiped(&path);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn home() -> PrivateHome {
        PrivateHome::new(&std::env::temp_dir(), "pill-home-test").unwrap()
    }

    /// [`wiped`], refused while the folder holds a file named `held`: a file
    /// still open on Windows, on every OS.
    fn wiped_once_let_go(path: &Path) -> bool {
        !path.join("held").exists() && wiped(path)
    }

    /// A folder for [`wiped_once_let_go`], which nothing else deletes.
    fn held() -> PathBuf {
        let home = home();
        std::fs::write(home.path.join("held"), b"x").unwrap();
        let path = home.path.clone();
        std::mem::forget(home);
        path
    }

    fn no_thread(_: Box<dyn FnOnce() + Send>) -> io::Result<()> {
        Err(io::ErrorKind::WouldBlock.into())
    }

    #[test]
    fn a_home_is_private_its_own_and_goes_with_all_in_it() {
        let (one, other) = (home(), home());
        assert_ne!(one.path, other.path);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&one.path).unwrap().permissions().mode() & 0o777, 0o700);
        }
        std::fs::create_dir(one.path.join("state")).unwrap();
        std::fs::write(one.path.join("state").join("vault.db"), b"x").unwrap();
        let path = one.path.clone();
        drop(one);
        assert!(!path.exists() && other.path.is_dir());
        assert!(PrivateHome::new(&other.path.join("missing"), "pill-home-test").is_err());
    }

    #[test]
    fn a_home_in_a_relative_folder_is_named_whole() {
        let _alone = crate::cli::WORKING_FOLDER.blocking_lock();
        let home = PrivateHome::new(Path::new("."), "pill-home-test-relative").unwrap();
        assert!(home.path.is_absolute() && home.path.is_dir(), "{:?}", home.path);
    }

    /// One whose vault copy is still open as its call ends (a CLI on its way
    /// out) is deleted once it is let go, its caller not held up.
    #[cfg(windows)]
    #[test]
    fn a_home_still_open_is_deleted_once_let_go() {
        use std::os::windows::fs::OpenOptionsExt;
        let home = home();
        let path = home.path.clone();
        std::fs::create_dir(path.join("dashlane-cli")).unwrap();
        // Shared with nobody, as a database being written is.
        let open = std::fs::OpenOptions::new().write(true).create(true).truncate(true).share_mode(0).open(path.join("dashlane-cli").join("userdata.db")).unwrap();
        let began = Instant::now();
        drop(home);
        assert!(began.elapsed() < Duration::from_secs(1), "{:?}", began.elapsed());
        assert!(path.exists(), "still open: not deleted yet");
        drop(open);
        while path.exists() {
            assert!(began.elapsed() < Duration::from_secs(8), "never deleted");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn a_thread_tries_again_until_it_is_let_go() {
        let path = held();
        wipe_later(path.clone(), wiped_once_let_go, |wiping| std::thread::Builder::new().spawn(wiping).map(drop));
        std::thread::sleep(WIPE_AGAIN_EVERY * 3);
        assert!(path.exists(), "still held");
        std::fs::remove_file(path.join("held")).unwrap();
        let began = Instant::now();
        while path.exists() {
            assert!(began.elapsed() < Duration::from_secs(8), "never deleted");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// With no thread to be had, the runtime's one worker is not slept on:
    /// this test runs on it, and goes on at once.
    #[tokio::test]
    async fn with_no_thread_the_runtime_tries_again_and_its_worker_never_sleeps() {
        let path = held();
        let began = Instant::now();
        wipe_later(path.clone(), wiped_once_let_go, no_thread);
        assert!(began.elapsed() < WIPE_AGAIN_EVERY, "{:?}", began.elapsed());
        tokio::time::sleep(WIPE_AGAIN_EVERY * 3).await;
        assert!(path.exists(), "still held");
        std::fs::remove_file(path.join("held")).unwrap();
        while path.exists() {
            assert!(began.elapsed() < Duration::from_secs(8), "never deleted");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    #[test]
    fn with_no_thread_and_no_runtime_the_caller_is_still_not_held_up() {
        let path = held();
        let began = Instant::now();
        wipe_later(path.clone(), wiped_once_let_go, no_thread);
        assert!(began.elapsed() < WIPE_AGAIN_EVERY, "{:?}", began.elapsed());
        std::fs::remove_dir_all(&path).unwrap();
    }
}
