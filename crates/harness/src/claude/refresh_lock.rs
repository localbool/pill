//! Claude Code's OAuth refresh lock — honoured by everything zeron does to a
//! Claude login or a Claude process.
//!
//! A Claude.ai refresh token is single-use: every refresh rotates the pair,
//! and the CLI saves the new pair with a compare-and-swap that keeps the
//! store only while it still holds the refresh token that was posted
//! (2.1.x). The CLI answers an `invalid_grant` by wiping the stored login
//! ("Not logged in · Please run /login"). So a rotated pair that never
//! reaches the store logs the user out on the next refresh, and zeron used to
//! lose one in two ways:
//!
//! - **Killing a child mid-refresh.** SIGKILL saves nothing; on SIGTERM the
//!   CLI waits only 2s for an in-flight refresh before exiting without it.
//!   Short-lived probe children (`initialize`) start right when an expired
//!   token gets refreshed, and are torn down as soon as they answer.
//! - **Swapping the stored login mid-refresh.** The CLI's CAS then drops the
//!   rotated pair, so the saved slot of the old account keeps a spent refresh
//!   token — and switching back to it installs a dead login.
//!
//! The CLI serialises refreshes across processes with a proper-lockfile
//! directory lock: `<config>/.oauth_refresh.lock` (2.1.x; stale after 60s,
//! its mtime bumped every 5s while held), taken together with the legacy
//! `<realpath(config)>.lock` (older CLIs take only that one). [`settle`] waits
//! out a live holder before a Claude child is signalled; [`RefreshLock`] takes
//! both locks the way the CLI does, so a login swap never interleaves with a
//! refresh. The legacy one is beside the dir: where its parent can't be
//! written, the CLI renews with the current one alone, and so do we; in a dir
//! that can't be written itself it takes no lock and renews nothing
//! (live-probed on 2.1.358).

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// The current lock, inside the config dir.
const LOCK_NAME: &str = ".oauth_refresh.lock";
/// A holder bumps its lock's mtime every 5s; one untouched for longer than
/// this lost its holder (killed mid-refresh) and holds nothing up.
const LIVE_WINDOW: Duration = Duration::from_secs(20);
/// How often a held [`RefreshLock`] bumps its mtime (the CLI's is 5s).
const TOUCH_EVERY: Duration = Duration::from_secs(2);
const POLL: Duration = Duration::from_millis(150);
/// Longest [`settle`] wait before a Claude child is signalled anyway: the
/// CLI's refresh POST times out at 30s, then the profile fetch and the save.
pub const SETTLE_MAX: Duration = Duration::from_secs(40);

/// Claude Code's credential config dir: `CLAUDE_SECURESTORAGE_CONFIG_DIR`
/// (an empty value meaning `~/.claude`), else `CLAUDE_CONFIG_DIR`, else
/// `~/.claude` — the dir the CLI locks. An administrator's settings go over
/// both ([`config_dir_over`]).
///
/// Of this process's environment alone: a launch goes by its home's settings
/// too, and says itself which dir its CLI locks ([`super::sign_in_dir`],
/// [`super::LookSettings::lock_dir`]).
pub fn config_dir() -> PathBuf {
    config_dir_over(&administrators_env(), |name| std::env::var_os(name))
}

/// What an administrator's settings say on this machine. One that cannot be
/// read is said in the log by the launch, not here.
pub fn administrators_env() -> BTreeMap<String, String> {
    super::managed_settings_env_or(super::managed_folder(), |_, _| {})
}

/// The dir a CLI started with the variables `var` has locks, where an
/// administrator's settings say `managed`: the sign-in folder those name goes
/// over anyone's, and the config folder they name over anyone's but a sign-in
/// folder that is named; a blank one of theirs is none (live-probed on
/// 2.1.358).
pub(crate) fn config_dir_over(
    managed: &BTreeMap<String, String>,
    var: impl Fn(&str) -> Option<OsString>,
) -> PathBuf {
    let theirs = |name: &str| {
        managed
            .get(name)
            .filter(|dir| !dir.trim().is_empty())
            .map(OsString::from)
    };
    let own = var(super::SIGN_IN_FOLDER_ENV);
    let (secure_storage, config) = match theirs("CLAUDE_CONFIG_DIR") {
        // Said empty, a sign-in folder is no word against theirs: a launch
        // then says theirs for it (`claude::own_config`).
        Some(config) => (own.filter(|dir| !dir.is_empty()), Some(config)),
        None => (own, var("CLAUDE_CONFIG_DIR")),
    };
    config_dir_in(
        theirs(super::SIGN_IN_FOLDER_ENV).or(secure_storage),
        config,
        // On Windows the CLI's home is not `HOME`'s to say, but the system's.
        || {
            default_dir(
                var("HOME")
                    .filter(|home| cfg!(unix) && !home.is_empty())
                    .map(PathBuf::from),
            )
        },
    )
}

/// Where Claude Code keeps its login on this machine: what a switch of
/// accounts reads and replaces.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginStore {
    /// Holds `.credentials.json`, and the lock of its renewals
    /// ([`super::sign_in_dir`]).
    pub dir: PathBuf,
    /// `dir` by the very words that name it, whose digest ends the name of
    /// its entry in the macOS Keychain; `None` where no one names one, whose
    /// entry has no digest: the path of the default would lead to another.
    pub named: Option<String>,
    /// Says which account the login is of (`oauthAccount`, `userID`).
    pub state_file: PathBuf,
}

/// The [`LoginStore`] of the chats this process starts.
pub fn login_store() -> LoginStore {
    // Said outright, though empty: the login shell, which is never asked for
    // these, is not waited for.
    let env = [super::SIGN_IN_FOLDER_ENV, "CLAUDE_CONFIG_DIR"]
        .map(|name| (name.to_owned(), std::env::var(name).unwrap_or_default()));
    login_store_over(&administrators_env(), &env.into())
}

/// [`login_store`] of chats with `env`, where an administrator's settings say
/// `managed`: none of their files on this machine is read.
///
/// The sign-in goes by an administrator's settings, then the home's, then the
/// process. The account does not: it is in the folder the process names, or
/// beside the default one, whatever folder any settings name, and in the older
/// `.config.json` where that is there. Seen of the login and the account a
/// request is sent with, and of what a sign-out takes away (all live-probed on
/// 2.1.358).
pub fn login_store_over(
    managed: &BTreeMap<String, String>,
    env: &BTreeMap<String, String>,
) -> LoginStore {
    let default = default_dir(crate::executable::home_dir_in(env));
    let home = super::home_settings_env(managed, env);
    let named = Some(super::own_config(managed, &home, env).1).filter(|dir| !dir.is_empty());
    let told = Some(super::process_env(env, "CLAUDE_CONFIG_DIR"))
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from);
    let older = told.as_ref().unwrap_or(&default).join(".config.json");
    let state_file = if older.exists() {
        older
    } else {
        told.map_or_else(
            || default.with_file_name(".claude.json"),
            |dir| dir.join(".claude.json"),
        )
    };
    LoginStore {
        dir: named.as_ref().map_or(default, PathBuf::from),
        named,
        state_file,
    }
}

/// The dir of a CLI whose config no one names: `.claude` in its `home`, else
/// in this process's.
pub(crate) fn default_dir(home: Option<PathBuf>) -> PathBuf {
    home.unwrap_or_else(crate::executable::home_or_current_dir)
        .join(".claude")
}

/// The dir a run in an Isolated VM with `env` locks: by its own environment
/// over this process's, and no word of this machine's administrator, whose
/// files are not in the guest.
pub(crate) fn config_dir_for(env: &BTreeMap<String, String>) -> PathBuf {
    config_dir_from(env, |name| std::env::var_os(name))
}

/// [`config_dir_for`], where this process has `own`: nothing of it that the
/// run must not see ([`crate::SCRUB_ENV`]), as it is not given to its child
/// ([`crate::apply_run_env`]). With no dir named, the one in the home its
/// child has, which on Windows is not `HOME`'s to say.
fn config_dir_from(
    env: &BTreeMap<String, String>,
    own: impl Fn(&str) -> Option<OsString>,
) -> PathBuf {
    let scrubbed = crate::scrubbed_env(env);
    let var = |name: &str| match env.get(name) {
        Some(value) => Some(OsString::from(value)),
        None if scrubbed.iter().any(|gone| gone == name) => None,
        None => own(name),
    };
    config_dir_in(
        var(super::SIGN_IN_FOLDER_ENV),
        var("CLAUDE_CONFIG_DIR"),
        || default_dir(crate::executable::home_dir_in(env)),
    )
}

#[cfg(test)]
fn config_dir_with(secure_storage: Option<OsString>, config: Option<OsString>) -> PathBuf {
    config_dir_in(secure_storage, config, || default_dir(None))
}

fn config_dir_in(
    secure_storage: Option<OsString>,
    config: Option<OsString>,
    default: impl Fn() -> PathBuf,
) -> PathBuf {
    match secure_storage {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        Some(_) => default(),
        None => config
            .filter(|dir| !dir.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(&default),
    }
}

/// Both lock paths for `config_dir`: the current one, then the legacy one.
pub fn lock_paths(config_dir: &Path) -> [PathBuf; 2] {
    let real = std::fs::canonicalize(config_dir).unwrap_or_else(|_| config_dir.to_path_buf());
    [config_dir.join(LOCK_NAME), legacy_lock(real)]
}

/// The legacy lock of the dir whose real path is `real`: beside it.
fn legacy_lock(real: PathBuf) -> PathBuf {
    let mut legacy = real.into_os_string();
    legacy.push(".lock");
    PathBuf::from(legacy)
}

/// Whether `err` says that a lock can't be made where it goes, whoever holds
/// it: its folder is not this user's to write, or is on a read-only disk.
pub fn is_unwritable(err: &std::io::Error) -> bool {
    use std::io::ErrorKind::{PermissionDenied, ReadOnlyFilesystem};
    matches!(err.kind(), PermissionDenied | ReadOnlyFilesystem)
}

/// Whether two paths lead to one dir, by a link or as a bind mount gives it a
/// second real path. One that is not there is only itself.
pub fn same_dir(one: &Path, other: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let id = |dir: &Path| {
            let found = std::fs::metadata(dir).ok()?;
            Some((found.dev(), found.ino()))
        };
        one == other || id(one).is_some_and(|one| id(other) == Some(one))
    }
    #[cfg(not(unix))]
    {
        one == other
    }
}

/// Whether two locks are one: of one name, in one dir.
fn same_lock(one: &Path, other: &Path) -> bool {
    one.file_name() == other.file_name()
        && match (one.parent(), other.parent()) {
            (Some(one), Some(other)) => same_dir(one, other),
            (one, other) => one == other,
        }
}

/// The locks of the dirs whose real paths are `reals`, each once, and whether
/// it is a legacy one. A dir with two real paths ([`same_dir`]) has one
/// current lock, inside it, but a legacy one beside each. The current ones go
/// first: one that is another dir's legacy lock too (`<dir>/.oauth_refresh`'s,
/// beside `<dir>`'s own) may not be left out.
fn locks_of(reals: impl IntoIterator<Item = PathBuf>) -> Vec<(PathBuf, bool)> {
    let reals: Vec<PathBuf> = reals.into_iter().collect();
    let current = reals.iter().map(|real| (real.join(LOCK_NAME), false));
    let legacy = reals.iter().map(|real| (legacy_lock(real.clone()), true));
    let mut locks: Vec<(PathBuf, bool)> = Vec::new();
    for lock in current.chain(legacy) {
        if !locks.iter().any(|(held, _)| same_lock(held, &lock.0)) {
            locks.push(lock);
        }
    }
    locks
}

/// Lock age, `None` when there is no lock at `path`.
fn lock_age(path: &Path) -> Option<Duration> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(
        SystemTime::now()
            .duration_since(modified)
            .unwrap_or_default(),
    )
}

/// Whether a live Claude process is refreshing the login in `config_dir`.
pub fn refresh_in_flight(config_dir: &Path) -> bool {
    lock_paths(config_dir)
        .iter()
        .any(|path| lock_age(path).is_some_and(|age| age < LIVE_WINDOW))
}

/// Wait (at most `max`) until no live process holds the refresh lock.
/// `true` = idle; `false` = still held when `max` ran out.
pub async fn settle(config_dir: &Path, max: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + max;
    let mut waited = false;
    while refresh_in_flight(config_dir) {
        if tokio::time::Instant::now() >= deadline {
            tracing::warn!(
                target: "zeron_harness::claude",
                dir = %config_dir.display(),
                "Claude login refresh still in flight; proceeding"
            );
            return false;
        }
        if !waited {
            waited = true;
            tracing::info!(
                target: "zeron_harness::claude",
                dir = %config_dir.display(),
                "waiting for an in-flight Claude login refresh to be saved"
            );
        }
        tokio::time::sleep(POLL).await;
    }
    true
}

/// Both of Claude Code's refresh locks (of each dir asked for), held; the
/// current one alone where the legacy one can't be made. While held no CLI
/// refreshes (each retries until it can take the lock, then re-reads the
/// store), so the stored login can be read and replaced as one step. Released
/// on drop.
pub struct RefreshLock {
    held: Vec<PathBuf>,
    touch: Option<tokio::task::JoinHandle<()>>,
}

impl RefreshLock {
    /// Take both of `config_dir`'s locks, waiting (at most `timeout`) for a live holder to
    /// finish. A lock whose holder died is taken over, as the CLI does.
    pub async fn acquire(config_dir: &Path, timeout: Duration) -> std::io::Result<Self> {
        Self::acquire_all(&[config_dir], timeout).await
    }

    /// [`Self::acquire`] for each of `config_dirs`, as one: all of their
    /// locks or none, within one `timeout`. A dir named twice is locked once,
    /// but for the legacy lock beside each of its real paths, where a bind
    /// mount gives it more than one. One whose current lock can't be made
    /// fails them all ([`is_unwritable`]); a legacy one that can't is left
    /// out, as the CLI does.
    pub async fn acquire_all(config_dirs: &[&Path], timeout: Duration) -> std::io::Result<Self> {
        let mut reals: Vec<PathBuf> = Vec::new();
        for dir in config_dirs {
            std::fs::create_dir_all(dir)?;
            // By the real path, which a link changed meanwhile leaves as it is.
            reals.push(std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf()));
        }
        let locks = locks_of(reals);
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let mut lock = Self {
                held: Vec::new(),
                touch: None,
            };
            let mut busy = false;
            for (path, legacy) in &locks {
                match try_take(path) {
                    Ok(true) => lock.held.push(path.clone()),
                    Ok(false) => {
                        busy = true;
                        break;
                    }
                    Err(err) if *legacy && is_unwritable(&err) => {}
                    Err(err) => return Err(err),
                }
            }
            if !busy {
                let held = lock.held.clone();
                if !held.is_empty() {
                    lock.touch = Some(tokio::spawn(async move {
                        loop {
                            tokio::time::sleep(TOUCH_EVERY).await;
                            let now = filetime::FileTime::now();
                            for path in &held {
                                let _ = filetime::set_file_mtime(path, now);
                            }
                        }
                    }));
                }
                return Ok(lock);
            }
            // Release a partial hold before waiting: never sit on one lock
            // while the CLI holds the other.
            drop(lock);
            if tokio::time::Instant::now() >= deadline {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::WouldBlock,
                    "Claude Code is refreshing its login",
                ));
            }
            tokio::time::sleep(POLL).await;
        }
    }
}

/// `mkdir` the lock (proper-lockfile's primitive). `false` = a live holder
/// has it; a dead holder's lock is removed and taken, and is an error where
/// it can't be removed ([`is_unwritable`]), not a holder to wait for.
fn try_take(path: &Path) -> std::io::Result<bool> {
    match std::fs::create_dir(path) {
        Ok(()) => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            match lock_age(path) {
                Some(age) if age < LIVE_WINDOW => Ok(false),
                // Gone in between, or abandoned: take it.
                _ => {
                    if let Err(err) = std::fs::remove_dir_all(path)
                        && is_unwritable(&err)
                    {
                        return Err(err);
                    }
                    match std::fs::create_dir(path) {
                        Ok(()) => Ok(true),
                        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
                        Err(err) => Err(err),
                    }
                }
            }
        }
        Err(err) => Err(err),
    }
}

impl Drop for RefreshLock {
    fn drop(&mut self) {
        if let Some(touch) = self.touch.take() {
            touch.abort();
        }
        for path in self.held.drain(..).rev() {
            let _ = std::fs::remove_dir(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn age_lock(path: &Path, by: Duration) {
        let then = filetime::FileTime::from_system_time(SystemTime::now() - by);
        filetime::set_file_mtime(path, then).unwrap();
    }

    /// Several dirs are locked as one: none is held while another's holder
    /// is waited for, and one named twice, by a link too, is no holder of
    /// its own.
    #[tokio::test]
    async fn several_dirs_are_locked_all_or_none_and_each_once() {
        let tmp = tempfile::tempdir().unwrap();
        let (one, other) = (tmp.path().join("one"), tmp.path().join("other"));
        let held = |dir: &Path| lock_paths(dir).iter().filter(|lock| lock.exists()).count();
        let lock = RefreshLock::acquire_all(&[&one, &other, &one], Duration::ZERO)
            .await
            .unwrap();
        assert_eq!((held(&one), held(&other)), (2, 2));
        let busy = RefreshLock::acquire(&other, Duration::ZERO).await;
        assert_eq!(
            busy.err().map(|err| err.kind()),
            Some(std::io::ErrorKind::WouldBlock)
        );
        drop(lock);
        assert_eq!((held(&one), held(&other)), (0, 0));

        let theirs = RefreshLock::acquire(&other, Duration::ZERO).await.unwrap();
        let busy = RefreshLock::acquire_all(&[&one, &other], Duration::ZERO).await;
        assert!(busy.is_err());
        assert_eq!(
            (held(&one), held(&other)),
            (0, 2),
            "a partial hold is let go"
        );
        drop(theirs);
        #[cfg(unix)]
        {
            let link = tmp.path().join("link");
            std::os::unix::fs::symlink(&one, &link).unwrap();
            RefreshLock::acquire_all(&[&link, &one], Duration::ZERO)
                .await
                .unwrap();
            // As a bind mount's, two paths of one dir are told by the dir.
            assert!(same_dir(&link, &one) && !same_dir(&one, &other));
        }
        let none = RefreshLock::acquire_all(&[], Duration::ZERO).await.unwrap();
        assert!(none.touch.is_none(), "nothing to keep fresh");
    }

    /// A dir with two real paths, as a bind mount gives it, has one current
    /// lock and a legacy one beside each path: an older CLI told of either
    /// path takes that one alone. Where what holds the dir is what is mounted
    /// twice, the legacy ones are one too. Links stand in for the mounts here,
    /// as a dir is told by its device and inode.
    #[cfg(unix)]
    #[test]
    fn a_dir_with_two_real_paths_keeps_the_legacy_lock_of_each() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let at = |path: &str| tmp.path().join(path);
        std::fs::create_dir_all(at("home/claude")).unwrap();
        std::fs::create_dir_all(at("other")).unwrap();
        symlink(at("home/claude"), at("mounted")).unwrap();
        symlink(at("home"), at("again")).unwrap();
        let locks = |dirs: &[&str]| locks_of(dirs.iter().map(|dir| at(dir)));
        let one = [
            (at("home/claude").join(LOCK_NAME), false),
            (at("home/claude.lock"), true),
        ];
        assert_eq!(locks(&["home/claude", "home/claude"]), one);
        assert_eq!(locks(&["home/claude", "again/claude"]), one);
        let beside = [one.to_vec(), vec![(at("mounted.lock"), true)]].concat();
        assert_eq!(locks(&["home/claude", "mounted"]), beside);
        assert_eq!(locks(&["home/claude", "other"]).len(), 4);
    }

    /// A lock that is one dir's current one and another's legacy one is never
    /// taken for the legacy, which may be left out, whichever is named first.
    #[test]
    fn a_current_lock_is_not_hidden_by_a_legacy_one_of_its_path() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("claude");
        let inside = dir.join(".oauth_refresh");
        std::fs::create_dir_all(&inside).unwrap();
        for dirs in [[&inside, &dir], [&dir, &inside]] {
            let locks: BTreeMap<_, _> = locks_of(dirs.map(PathBuf::clone)).into_iter().collect();
            let want = [
                (dir.join(LOCK_NAME), false),
                (inside.join(LOCK_NAME), false),
                (tmp.path().join("claude.lock"), true),
            ];
            assert_eq!(locks, want.into(), "{dirs:?}");
        }
    }

    /// Where the legacy lock can't be made, the current one is held alone, as
    /// the CLI does; a live legacy one is waited for all the same, and a dead
    /// one no one can remove is not. A dir that can't be written is an error.
    /// Root writes anywhere: it can't run this.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_lock_that_cannot_be_made_is_left_out_only_if_legacy() {
        use std::os::unix::fs::PermissionsExt;
        // SAFETY: geteuid has no preconditions and cannot fail.
        if unsafe { libc::geteuid() } == 0 {
            eprintln!("skipped: root writes anywhere");
            return;
        }
        let writable = |dir: &Path, yes: bool| {
            let mode = if yes { 0o755 } else { 0o555 };
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        let kind = |taken: std::io::Result<RefreshLock>| taken.err().map(|err| err.kind());
        let tmp = tempfile::tempdir().unwrap();
        let parent = tmp.path().join("parent");
        let dir = parent.join("claude");
        std::fs::create_dir_all(&dir).unwrap();
        let [current, legacy] = lock_paths(&dir);

        writable(&parent, false);
        let denied = std::fs::create_dir(&legacy).unwrap_err();
        assert!(is_unwritable(&denied), "{denied}");
        let lock = RefreshLock::acquire(&dir, Duration::ZERO).await.unwrap();
        assert!(current.is_dir() && !legacy.exists());
        let second = RefreshLock::acquire(&dir, Duration::ZERO).await;
        assert_eq!(kind(second), Some(std::io::ErrorKind::WouldBlock));
        drop(lock);
        assert!(!current.exists());

        writable(&parent, true);
        std::fs::create_dir(&legacy).unwrap();
        writable(&parent, false);
        let busy = RefreshLock::acquire(&dir, Duration::ZERO).await;
        assert_eq!(kind(busy), Some(std::io::ErrorKind::WouldBlock));
        assert!(!current.exists());
        age_lock(&legacy, Duration::from_secs(120));
        let lock = RefreshLock::acquire(&dir, Duration::ZERO).await.unwrap();
        assert!(current.is_dir() && legacy.is_dir());
        drop(lock);

        writable(&parent, true);
        std::fs::remove_dir(&legacy).unwrap();
        writable(&dir, false);
        let other = tmp.path().join("other");
        let denied = RefreshLock::acquire_all(&[&other, &dir], Duration::ZERO).await;
        assert_eq!(kind(denied), Some(std::io::ErrorKind::PermissionDenied));
        for lock in lock_paths(&other).iter().chain([&current, &legacy]) {
            assert!(!lock.exists(), "{}", lock.display());
        }
        writable(&dir, true);
    }

    #[test]
    fn config_dir_follows_the_clis_precedence() {
        let home = crate::executable::home_or_current_dir().join(".claude");
        assert_eq!(config_dir_with(None, None), home);
        assert_eq!(config_dir_with(None, Some("".into())), home);
        assert_eq!(
            config_dir_with(None, Some("/c".into())),
            PathBuf::from("/c")
        );
        assert_eq!(
            config_dir_with(Some("/s".into()), Some("/c".into())),
            PathBuf::from("/s")
        );
        assert_eq!(config_dir_with(Some("".into()), Some("/c".into())), home);
    }

    /// An administrator's folders go over the environment's, as the CLI has
    /// them; a blank one of theirs is none.
    #[cfg(unix)]
    #[test]
    fn config_dir_goes_by_an_administrators_folders_first() {
        const SIGN_IN: &str = "CLAUDE_SECURESTORAGE_CONFIG_DIR";
        const CONFIG: &str = "CLAUDE_CONFIG_DIR";
        let own = [("HOME", "/home/ada"), (SIGN_IN, "/own"), (CONFIG, "/c")];
        let blank = [("HOME", "/home/ada"), (SIGN_IN, ""), (CONFIG, "/c")];
        for (managed, vars, want) in [
            (
                &[(SIGN_IN, "/admins"), (CONFIG, "/theirs")][..],
                &own[..],
                "/admins",
            ),
            (&[(SIGN_IN, "/admins")], &[], "/admins"),
            (&[(SIGN_IN, " ")], &own, "/own"),
            (&[(SIGN_IN, "")], &own[..1], "/home/ada/.claude"),
            (&[(CONFIG, "/theirs")], &own, "/own"),
            (&[(CONFIG, "/theirs")], &own[2..], "/theirs"),
            (&[(CONFIG, "/theirs")], &blank, "/theirs"),
            (&[(CONFIG, " ")], &own[2..], "/c"),
            (&[], &blank, "/home/ada/.claude"),
            (&[], &own[..1], "/home/ada/.claude"),
        ] {
            let managed = managed
                .iter()
                .map(|(name, dir)| ((*name).to_owned(), (*dir).to_owned()))
                .collect();
            let var = |name: &str| {
                vars.iter()
                    .find(|(set, _)| *set == name)
                    .map(|(_, value)| OsString::from(value))
            };
            assert_eq!(
                config_dir_over(&managed, var),
                PathBuf::from(want),
                "{managed:?}, {vars:?}"
            );
        }
    }

    /// The sign-in is where [`super::super::sign_in_dir_over`] says, with the
    /// words that name it, if any do; the account is where the process says,
    /// whatever the settings do.
    #[cfg(unix)]
    #[test]
    fn a_login_is_kept_by_the_settings_and_its_account_by_the_process() {
        const SIGN_IN: &str = "CLAUDE_SECURESTORAGE_CONFIG_DIR";
        const CONFIG: &str = "CLAUDE_CONFIG_DIR";
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let own = tmp.path().join("own");
        for dir in [&home.join(".claude"), &own] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let (at_home, at) = (home.to_str().unwrap(), own.to_str().unwrap());
        let vars = |vars: &[(&str, &str)]| -> BTreeMap<String, String> {
            vars.iter()
                .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect()
        };
        let store = |managed: &[(&str, &str)], settings: &[(&str, &str)], said: &[(&str, &str)]| {
            let settings = serde_json::json!({ "env": vars(settings) }).to_string();
            for dir in [&home.join(".claude"), &own] {
                std::fs::write(dir.join("settings.json"), &settings).unwrap();
            }
            let none = [("HOME", at_home), (SIGN_IN, ""), (CONFIG, "")];
            let env = vars(&[&none[..], said].concat());
            let store = login_store_over(&vars(managed), &env);
            assert_eq!(
                store.dir,
                super::super::sign_in_dir_over(&vars(managed), &env)
            );
            store
        };
        let default = home.join(".claude");
        let (state, own_state) = (home.join(".claude.json"), own.join(".claude.json"));
        for (managed, settings, said, named, state) in [
            (&[][..], &[][..], &[][..], None, &state),
            (&[], &[], &[(CONFIG, at)], Some(at), &own_state),
            (&[], &[], &[(SIGN_IN, "/s")], Some("/s"), &state),
            (
                &[],
                &[],
                &[(SIGN_IN, "/s"), (CONFIG, at)],
                Some("/s"),
                &own_state,
            ),
            // By its very words, though they are the default's path.
            (
                &[],
                &[],
                &[(SIGN_IN, default.to_str().unwrap())],
                default.to_str(),
                &state,
            ),
            (&[], &[], &[(SIGN_IN, "/s/")], Some("/s/"), &state),
            (
                &[],
                &[(SIGN_IN, "/homes")],
                &[(SIGN_IN, "/s")],
                Some("/homes"),
                &state,
            ),
            (&[], &[(CONFIG, "/homes")], &[], Some("/homes"), &state),
            (
                &[],
                &[(CONFIG, "/homes")],
                &[(CONFIG, at)],
                Some("/homes"),
                &own_state,
            ),
            (&[(CONFIG, "/theirs")], &[], &[], Some("/theirs"), &state),
            (
                &[(CONFIG, "/theirs")],
                &[],
                &[(CONFIG, at)],
                Some("/theirs"),
                &own_state,
            ),
            (
                &[(SIGN_IN, "/admins"), (CONFIG, "/theirs")],
                &[(SIGN_IN, "/homes")],
                &[(SIGN_IN, "/s"), (CONFIG, at)],
                Some("/admins"),
                &own_state,
            ),
            (&[(SIGN_IN, " "), (CONFIG, "")], &[], &[], None, &state),
        ] {
            let want = LoginStore {
                dir: named.map_or(default.clone(), PathBuf::from),
                named: named.map(str::to_owned),
                state_file: state.clone(),
            };
            let got = store(managed, settings, said);
            assert_eq!(got, want, "{managed:?}, {settings:?}, {said:?}");
        }

        for (dir, said) in [(&default, &[][..]), (&own, &[(CONFIG, at)])] {
            let older = dir.join(".config.json");
            std::fs::write(&older, "{}").unwrap();
            assert_eq!(store(&[], &[], said).state_file, older);
        }
    }

    /// A run in a guest goes by its own word, then this process's, but for
    /// what it must not see of that; and by the home its child has.
    #[test]
    fn config_dir_in_a_guest_is_by_what_its_child_is_given() {
        const SIGN_IN: &str = "CLAUDE_SECURESTORAGE_CONFIG_DIR";
        const CONFIG: &str = "CLAUDE_CONFIG_DIR";
        const BOTH: &str = "CLAUDE_SECURESTORAGE_CONFIG_DIR\nCLAUDE_CONFIG_DIR";
        let home = if cfg!(windows) {
            "/profile"
        } else {
            "/home/ada"
        };
        let home = PathBuf::from(home).join(".claude");
        let dir = |scrub: &str, vars: &[(&str, &str)], own: &[(&str, &str)]| {
            let ours = [
                ("HOME", "/home/ada"),
                ("USERPROFILE", "/profile"),
                (crate::SCRUB_ENV, scrub),
            ];
            let env = [&ours[..], vars]
                .concat()
                .iter()
                .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect();
            config_dir_from(&env, |name| {
                own.iter()
                    .find(|(set, _)| *set == name)
                    .map(|(_, value)| OsString::from(value))
            })
        };
        let hosts = [(SIGN_IN, "/host"), (CONFIG, "/hosts")];
        for (scrub, vars, own, want) in [
            ("", &[][..], &hosts[..], "/host"),
            (SIGN_IN, &[], &hosts, "/hosts"),
            (CONFIG, &[], &hosts, "/host"),
            (CONFIG, &[], &hosts[1..], ""),
            (BOTH, &[], &hosts, ""),
            // What the run says itself is given all the same.
            (BOTH, &[(SIGN_IN, "/own")], &hosts, "/own"),
            (BOTH, &[(CONFIG, "/own")], &hosts, "/own"),
            ("", &[(SIGN_IN, ""), (CONFIG, "/own")], &hosts, ""),
            ("", &[], &[], ""),
        ] {
            let want = if want.is_empty() {
                home.clone()
            } else {
                want.into()
            };
            assert_eq!(dir(scrub, vars, own), want, "{scrub:?}, {vars:?}, {own:?}");
        }
        // Where the run says no home, this process's, though it may not see it.
        let ours = crate::executable::home_or_current_dir().join(".claude");
        let env = [(crate::SCRUB_ENV.to_owned(), "HOME".to_owned())].into();
        assert_eq!(config_dir_from(&env, |_| None), ours);
    }

    #[test]
    fn lock_paths_name_the_current_and_legacy_locks() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("claude");
        std::fs::create_dir_all(&config).unwrap();
        let [current, legacy] = lock_paths(&config);
        assert_eq!(current, config.join(".oauth_refresh.lock"));
        let real = std::fs::canonicalize(&config).unwrap();
        assert_eq!(legacy, PathBuf::from(format!("{}.lock", real.display())));
    }

    #[tokio::test]
    async fn a_live_holder_is_waited_out_and_a_dead_one_is_not() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("claude");
        std::fs::create_dir_all(&config).unwrap();
        assert!(!refresh_in_flight(&config));

        let [current, legacy] = lock_paths(&config);
        std::fs::create_dir(&current).unwrap();
        assert!(refresh_in_flight(&config));
        assert!(!settle(&config, Duration::from_millis(300)).await);

        // The holder was killed: its lock stops being touched.
        age_lock(&current, Duration::from_secs(30));
        assert!(!refresh_in_flight(&config));
        assert!(settle(&config, Duration::from_millis(300)).await);

        // Older CLIs lock only the legacy path.
        std::fs::create_dir(&legacy).unwrap();
        assert!(refresh_in_flight(&config));
    }

    #[tokio::test]
    async fn settle_returns_once_the_holder_releases() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("claude");
        std::fs::create_dir_all(&config).unwrap();
        let [current, _] = lock_paths(&config);
        std::fs::create_dir(&current).unwrap();
        let release = current.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            std::fs::remove_dir(release).unwrap();
        });
        assert!(settle(&config, Duration::from_secs(5)).await);
    }

    #[tokio::test]
    async fn acquire_takes_both_locks_and_releases_them_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("claude");
        let lock = RefreshLock::acquire(&config, Duration::from_secs(1))
            .await
            .unwrap();
        let [current, legacy] = lock_paths(&config);
        assert!(current.is_dir() && legacy.is_dir());
        assert!(refresh_in_flight(&config));
        // A second taker (another CLI) waits.
        assert!(
            RefreshLock::acquire(&config, Duration::from_millis(300))
                .await
                .is_err()
        );
        drop(lock);
        assert!(!current.exists() && !legacy.exists());
    }

    #[tokio::test]
    async fn acquire_waits_for_a_live_holder_and_takes_over_a_dead_one() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("claude");
        std::fs::create_dir_all(&config).unwrap();
        let [current, legacy] = lock_paths(&config);

        // Live holder of the legacy lock only: nothing is left half-held.
        std::fs::create_dir(&legacy).unwrap();
        assert!(
            RefreshLock::acquire(&config, Duration::from_millis(300))
                .await
                .is_err()
        );
        assert!(!current.exists());

        // The holder died long ago.
        age_lock(&legacy, Duration::from_secs(120));
        let lock = RefreshLock::acquire(&config, Duration::from_secs(1))
            .await
            .unwrap();
        assert!(current.is_dir() && legacy.is_dir());
        drop(lock);
        assert!(!legacy.exists());
    }

    #[tokio::test]
    async fn a_held_lock_stays_fresh() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("claude");
        let lock = RefreshLock::acquire(&config, Duration::from_secs(1))
            .await
            .unwrap();
        let [current, legacy] = lock_paths(&config);
        age_lock(&current, Duration::from_secs(15));
        age_lock(&legacy, Duration::from_secs(15));
        tokio::time::sleep(TOUCH_EVERY + Duration::from_millis(300)).await;
        assert!(lock_age(&current).unwrap() < Duration::from_secs(5));
        assert!(lock_age(&legacy).unwrap() < Duration::from_secs(5));
        drop(lock);
    }
}
