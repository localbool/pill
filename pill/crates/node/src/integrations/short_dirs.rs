//! A run's temporary folder, and the one a tool keeps its Unix sockets in,
//! where their paths are short.
//!
//! A Unix socket's path holds 103 bytes on macOS and 107 on Linux. A
//! profile's own `tmp` is already past that under the default data folder
//! once Chrome adds its own (`/.org.chromium.Chromium.XXXXXX/SingletonSocket`):
//! it refuses to start (`Socket path too long`), and Lighthouse waits for it
//! for ever. So on Unix both are in one folder of the profile's own, in this
//! user's one folder of Pill's in the system's temporary one:
//! `/var/tmp/pill-<uid>/<16 hex>/{t,s}`, at most [`SHORT_DIR_MOST`] bytes.
//!
//! - **Pill's own data, wherever it lies.** What is in them (Chrome's
//!   cookies) was behind the walls around Pill's data while it was in the
//!   profile's folder, and still is: every name this user's folder may have
//!   ([`parents`]) is one of Pill's roots on this machine
//!   ([`crate::drive::pill_data_roots`]), made yet or not, so no agent
//!   lists, reads, searches or writes in it, nor makes it first. Not one
//!   somebody else holds, which no run is ever given: a link another user put
//!   there would wall whatever it leads to.
//! - **As private as the profile's folder.** `0700` from the start, never a
//!   link, and this user's own: it is made in a folder others write in, so one
//!   somebody else made at its name is never taken, nor one put there by a
//!   link; the next name is ([`NAMES_TRIED`]).
//! - **Two for each profile.** A run from this machine and a call from
//!   elsewhere never share one ([`For`]): this machine's own runs are not
//!   confined, and a browser one of them left running answers whoever
//!   reaches its socket. Not where no short one can be made either: then both
//!   are in the node's data ([`KEPT`]), beside the profiles and never in one,
//!   as a call from elsewhere may write all of its profile's folder.
//! - **Kept between runs**, as the profile's `tmp` was (Agent Browser's
//!   browser outlives the call that opened it), and removed with the profile
//!   ([`remove`]).
//!
//! Not `/tmp`, where `/var/tmp` cannot be used: a child the node starts on
//! Linux is let write in `/tmp` whole only while nothing in it is walled
//! (`data_walls::clear_of`).

use std::path::PathBuf;

use super::*;

/// The most bytes [`Dirs::tmp`] and [`Dirs::sockets`] may be where they are
/// short: what Chrome adds (46) and more still fits a Unix socket's path on
/// macOS (103).
#[cfg_attr(not(unix), allow(dead_code))]
pub(super) const SHORT_DIR_MOST: usize = 55;

/// The folder of the node's integrations they are in where no short one can
/// be made: too long a path for a socket, and right for everything else.
pub(crate) const KEPT: &str = "temporary";

/// The programs that keep a Unix socket where a variable says, by catalog
/// id: Agent Browser's service, in `~/.agent-browser` without it, which a
/// call from elsewhere may not touch on macOS (`File exists (os error 17)`).
const SOCKET_DIR_ENV: &[(&str, &str)] = &[("agent-browser", "AGENT_BROWSER_SOCKET_DIR")];

/// The variable `integration` is told its sockets' folder in, where it has
/// one.
pub(super) fn socket_dir_env(integration: &str) -> Option<&'static str> {
    SOCKET_DIR_ENV.iter().find(|(id, _)| *id == integration).map(|(_, var)| *var)
}

/// Whose runs a folder is for: never one for both.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum For {
    /// This machine's own runs, and its owner's steps: not confined.
    ThisMachine,
    /// Calls from elsewhere, held in the OS's sandbox.
    Elsewhere,
}

impl For {
    pub(super) fn of(proxied: bool) -> For {
        if proxied { For::Elsewhere } else { For::ThisMachine }
    }
}

/// A profile's folders. A confined run writes in the two alone, never in the
/// one both are in, so it never puts a link where one of them was.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Dirs {
    /// Its `TMPDIR`.
    pub(super) tmp: PathBuf,
    /// Its Unix sockets'.
    pub(super) sockets: PathBuf,
}

/// The system's temporary folder this user's is in: on disk, where `/tmp` is
/// often memory, as a render's temporary files are large.
#[cfg(unix)]
const BASE: &str = "/var/tmp";

/// How many names this user's folder may have: another user who guessed the
/// first is stepped around.
#[cfg(unix)]
const NAMES_TRIED: u32 = 4;

/// Every folder this user's short ones are or may yet be in, the one used
/// first: what the walls around Pill's data hold
/// ([`crate::drive::pill_data_roots`]). By the system's own name for it
/// (`/private/var/tmp` on macOS). None where there are no short ones.
///
/// Only a name where nothing is, or this user's own plain folder: what
/// somebody else put at one (a link, above all) is never used
/// ([`make_in`]), so nothing of Pill's is there. It is left out here, and
/// not by the walls, as each of them follows a root's links.
pub(crate) fn parents() -> Vec<PathBuf> {
    #[cfg(all(test, unix))]
    if let Some(base) = tests::BASE_HERE.with_borrow(Clone::clone) {
        return ours_in(&base);
    }
    #[cfg(unix)]
    {
        ours_in(Path::new(BASE))
    }
    #[cfg(not(unix))]
    {
        Vec::new()
    }
}

/// The names of [`names_in`] that are this user's, or nobody's yet.
#[cfg(unix)]
fn ours_in(base: &Path) -> Vec<PathBuf> {
    let free = |name: &Path| std::fs::symlink_metadata(name).is_err_and(|err| err.kind() == std::io::ErrorKind::NotFound);
    names_in(base).into_iter().filter(|name| free(name) || mine(name)).collect()
}

/// Every name this user's folder may have in `base`, whatever is there.
#[cfg(unix)]
fn names_in(base: &Path) -> Vec<PathBuf> {
    let base = std::fs::canonicalize(base).unwrap_or_else(|_| base.to_path_buf());
    let uid = me();
    (0..NAMES_TRIED).map(|nth| base.join(if nth == 0 { format!("pill-{uid}") } else { format!("pill-{uid}-{nth}") })).collect()
}

/// The name of a profile's folder in this user's. Made of the profile, whose
/// runs it is for and the node's data folder, so two nodes of a user never
/// share one.
#[cfg(unix)]
fn name(data: &Path, integration: &str, profile: &str, whose: For) -> String {
    use sha2::{Digest, Sha256};
    use std::os::unix::ffi::OsStrExt;
    let data = std::fs::canonicalize(data).unwrap_or_else(|_| data.to_path_buf());
    let mut seed = Sha256::new();
    for part in [data.as_os_str().as_bytes(), integration.as_bytes(), profile.as_bytes(), format!("{whose:?}").as_bytes()] {
        // Each with its length: no two profiles are ever one run of bytes.
        seed.update((part.len() as u64).to_le_bytes());
        seed.update(part);
    }
    seed.finalize().iter().take(8).map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(unix)]
fn me() -> u32 {
    // SAFETY: no arguments, and it never fails.
    unsafe { libc::geteuid() }
}

/// Whether a private folder made in `base` stays this user's: it is the
/// system's or this user's own, and, where others write in it, one that lets
/// nobody rename or remove another's (the sticky bit).
#[cfg(unix)]
fn usable_base(base: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(base).is_ok_and(|meta| {
        let held = meta.mode() & 0o022 == 0 || meta.mode() & 0o1000 != 0;
        meta.is_dir() && held && (meta.uid() == 0 || meta.uid() == me())
    })
}

/// Whether `dir` is there as a plain folder of this user's own.
#[cfg(unix)]
fn mine(dir: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    std::fs::symlink_metadata(dir).is_ok_and(|meta| meta.is_dir() && !meta.file_type().is_symlink() && meta.uid() == me())
}

/// The folders of `profile` (its own folder `dir`) of `integration`, made
/// where they are not there: short ones, else ones in the node's data. Off
/// Unix, where a run's sandbox is another and no socket has a path, the
/// profile's own `tmp`, or one beside it for a call from elsewhere.
pub(super) fn make(data: &Path, integration: &str, profile: &str, dir: &Path, whose: For) -> Result<Dirs, String> {
    #[cfg(unix)]
    {
        let _ = dir;
        make_in(Path::new(BASE), data, integration, profile, whose)
    }
    #[cfg(not(unix))]
    {
        let _ = (data, integration, profile);
        let tmp = dir.join(if whose == For::Elsewhere { "tmp-elsewhere" } else { "tmp" });
        private_dir(&tmp)?;
        Ok(Dirs { sockets: tmp.clone(), tmp })
    }
}

#[cfg(unix)]
fn make_in(base: &Path, data: &Path, integration: &str, profile: &str, whose: For) -> Result<Dirs, String> {
    let name = name(data, integration, profile, whose);
    if usable_base(base) {
        for parent in names_in(base) {
            let dirs = Dirs { tmp: parent.join(&name).join("t"), sockets: parent.join(&name).join("s") };
            if dirs.tmp.as_os_str().len() > SHORT_DIR_MOST {
                break;
            }
            // Made, or there already: this user's own either way, looked at
            // after. In a folder that keeps others' hands off it, what is
            // this user's now stays so.
            if private_dir_make(&parent).is_ok() && mine(&parent) && made_in(&parent, &name, &dirs).is_ok() {
                return Ok(dirs);
            }
        }
    }
    tracing::warn!(integration, "no short temporary folder could be made for a run: a tool that opens a Unix socket there may not start");
    let kept = data.join(DIR).join(KEPT);
    private_dir(&data.join(DIR))?;
    let dirs = Dirs { tmp: kept.join(&name).join("t"), sockets: kept.join(&name).join("s") };
    made_in(&kept, &name, &dirs)?;
    Ok(dirs)
}

/// `parent`, the profile's folder `name` in it and `dirs` in that, each
/// `0700` and never a link.
#[cfg(unix)]
fn made_in(parent: &Path, name: &str, dirs: &Dirs) -> Result<(), String> {
    [parent, &parent.join(name), &dirs.tmp, &dirs.sockets].into_iter().try_for_each(private_dir)
}

/// Removes every one of a removed profile's folders, both whose runs they
/// were for, the short ones and those in the node's data: each only where it
/// is this user's own plain folder, never through a link.
pub(super) fn remove(data: &Path, integration: &str, profile: &str) -> Result<(), String> {
    #[cfg(unix)]
    {
        remove_in(Path::new(BASE), data, integration, profile)
    }
    #[cfg(not(unix))]
    {
        let _ = (data, integration, profile);
        Ok(())
    }
}

#[cfg(unix)]
fn remove_in(base: &Path, data: &Path, integration: &str, profile: &str) -> Result<(), String> {
    let mut failed = None;
    for parent in names_in(base).into_iter().chain([data.join(DIR).join(KEPT)]).filter(|parent| mine(parent)) {
        for whose in [For::ThisMachine, For::Elsewhere] {
            let dir = parent.join(name(data, integration, profile, whose));
            if mine(&dir)
                && let Err(err) = std::fs::remove_dir_all(&dir)
                && err.kind() != std::io::ErrorKind::NotFound
            {
                failed = Some(format!("the profile's temporary files could not be removed: {err}"));
            }
        }
    }
    failed.map_or(Ok(()), Err)
}

#[cfg(all(test, unix))]
pub(crate) mod tests {
    use std::os::unix::fs::{PermissionsExt, symlink};

    use super::*;

    thread_local! {
        /// The folder [`parents`] looks in instead of the system's, on this
        /// thread, for a test of what the walls make of another user's link.
        pub(super) static BASE_HERE: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    }

    /// Runs `check` on this thread with the names in a folder of its own, a
    /// link to `target` at the first of them: given the names left, all not
    /// made yet.
    pub(crate) fn with_a_link_planted(target: &Path, check: impl FnOnce(&[PathBuf])) {
        struct Put(PathBuf);
        impl Drop for Put {
            fn drop(&mut self) {
                BASE_HERE.set(None);
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let put = Put(base());
        let names = names_in(&put.0);
        symlink(target, &names[0]).unwrap();
        BASE_HERE.set(Some(put.0.clone()));
        check(&names[1..]);
    }

    const BOTH: [For; 2] = [For::ThisMachine, For::Elsewhere];

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-short-{name}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(dir).unwrap()
    }

    /// A system's temporary folder to make short ones in, short itself.
    fn base() -> PathBuf {
        let base = PathBuf::from(format!("/tmp/{}", &uuid::Uuid::new_v4().simple().to_string()[..8]));
        std::fs::create_dir(&base).unwrap();
        std::fs::canonicalize(base).unwrap()
    }

    fn mode(path: &Path) -> u32 {
        std::fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
    }

    /// The longest a Unix socket's path may be, its closing NUL left out:
    /// macOS's, the shorter.
    const SUN_PATH: usize = 103;

    /// A real socket opens where Chrome puts its own, however long the
    /// node's data folder, integration and profile are.
    #[test]
    fn chromes_socket_fits_whatever_the_profiles_folder_is() {
        let deep = scratch("deep").join("a-long-home-folder-name".repeat(6));
        std::fs::create_dir_all(&deep).unwrap();
        let (integration, profile) = (&"i".repeat(60), &"p".repeat(60));
        let dir = deep.join("integrations/profiles").join(integration).join(profile);
        assert!(dir.join("tmp/.org.chromium.Chromium.AbCdEf/SingletonSocket").as_os_str().len() > SUN_PATH, "the profile's own is too long");
        let mut made = Vec::new();
        for whose in BOTH {
            let dirs = make(&deep, integration, profile, &dir, whose).unwrap();
            for folder in [&dirs.tmp, &dirs.sockets] {
                assert_eq!(mode(folder), 0o700, "{}", folder.display());
                assert!(folder.as_os_str().len() <= SHORT_DIR_MOST, "{}", folder.display());
                assert!(parents().iter().any(|parent| folder.starts_with(parent) && mode(parent) == 0o700), "in this user's one folder: {}", folder.display());
            }
            let chrome = dirs.tmp.join(".org.chromium.Chromium.AbCdEf");
            std::fs::create_dir(&chrome).unwrap();
            let socket = chrome.join("SingletonSocket");
            assert!(socket.as_os_str().len() <= SUN_PATH);
            std::os::unix::net::UnixListener::bind(&socket).unwrap();
            assert_eq!(make(&deep, integration, profile, &dir, whose).unwrap(), dirs, "the same on the next run");
            assert!(socket.exists(), "and what a browser left running keeps there is kept");
            made.push(dirs);
        }
        remove(&deep, integration, profile).unwrap();
        assert!(made.iter().all(|dirs| !dirs.tmp.exists() && !dirs.sockets.exists()));
    }

    /// The longest name any user's folder may have still fits.
    #[test]
    fn the_longest_users_folder_fits_on_a_mac() {
        let longest = format!("/private/var/tmp/pill-{}-{}/{}/t", u32::MAX, NAMES_TRIED - 1, "0".repeat(16));
        assert!(longest.len() <= SHORT_DIR_MOST, "{} bytes: {longest}", longest.len());
    }

    /// No two of: another profile, another integration, another node, a call
    /// from elsewhere, are ever given one folder.
    #[test]
    fn each_profile_and_each_side_has_its_own() {
        let mut names: Vec<String> = [
            ("/data/a", "x", "yz", For::ThisMachine),
            ("/data/a", "x", "yz", For::Elsewhere),
            ("/data/a", "xy", "z", For::ThisMachine),
            ("/data/a", "x", "y", For::ThisMachine),
            ("/data/b", "x", "yz", For::ThisMachine),
        ]
        .map(|(data, integration, profile, whose)| name(Path::new(data), integration, profile, whose))
        .to_vec();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 5);
    }

    /// What stands at a name already, and is not this user's own plain
    /// folder, is never used, followed or changed: the next name is.
    #[test]
    fn a_link_or_a_file_planted_at_its_name_is_stepped_around() {
        let (base, outside, data) = (base(), scratch("planted-outside"), scratch("planted-data"));
        std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o755)).unwrap();
        let names = names_in(&base);
        symlink(&outside, &names[0]).unwrap();
        std::fs::write(&names[1], "theirs").unwrap();
        let dirs = make_in(&base, &data, "x", "y", For::ThisMachine).unwrap();
        assert!(dirs.tmp.starts_with(&names[2]), "{dirs:?}");
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0, "nothing made through the link");
        assert_eq!(mode(&outside), 0o755, "nor its folder's mode changed");
        remove_in(&base, &data, "x", "y").unwrap();
        assert!(!dirs.tmp.exists() && outside.is_dir() && names[0].is_symlink() && names[1].is_file(), "removed alone");
        for dir in [base, outside, data] {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// L7-A Review 2 P2-1: the walls hold a name nobody has yet and this
    /// user's own folder, never what somebody else put at one, nor where it
    /// leads.
    #[test]
    fn the_walls_hold_only_a_name_that_is_ours_or_nobodys() {
        let (base, outside) = (base(), scratch("ours-outside"));
        let names = names_in(&base);
        assert_eq!(ours_in(&base), names, "none made yet");
        symlink(&outside, &names[0]).unwrap();
        symlink(outside.join("absent"), &names[1]).unwrap();
        std::fs::create_dir(&names[2]).unwrap();
        assert_eq!(ours_in(&base), names[2..], "a link is left out, one to nothing too");
        // Only root may give a folder away: nothing to show as anyone else.
        if std::os::unix::fs::chown(&names[2], Some(12345), None).is_ok() {
            assert_eq!(ours_in(&base), names[3..], "another user's folder is left out");
        }
        for dir in [base, outside] {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// Another user's folder at its name is not taken, even by a node that
    /// runs as root and could change its mode.
    #[test]
    fn another_users_folder_is_never_taken() {
        let (base, data) = (base(), scratch("theirs-data"));
        let names = names_in(&base);
        std::fs::create_dir(&names[0]).unwrap();
        // Only root may give a folder away: nothing to show as anyone else.
        if std::os::unix::fs::chown(&names[0], Some(12345), None).is_ok() {
            assert!(!mine(&names[0]));
            let dirs = make_in(&base, &data, "x", "y", For::Elsewhere).unwrap();
            assert!(dirs.tmp.starts_with(&names[1]), "{dirs:?}");
            remove_in(&base, &data, "x", "y").unwrap();
            assert!(names[0].is_dir(), "nor removed");
        }
        for dir in [base, data] {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// Where no short folder can be made (every name taken, no such place, a
    /// place anyone may rename others' things in, one too deep), this
    /// machine's runs and calls from elsewhere still never share one, for
    /// their sockets neither; and neither is in the profile's folder, which a
    /// call from elsewhere may write whole. Removed with the profile.
    #[test]
    fn with_no_short_folder_the_two_sides_still_have_one_each_out_of_the_profile() {
        let outside = scratch("fallback-outside");
        let taken = base();
        for name in names_in(&taken) {
            symlink(&outside, name).unwrap();
        }
        let open = base();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o777)).unwrap();
        let deep = base().join("d".repeat(SHORT_DIR_MOST));
        std::fs::create_dir(&deep).unwrap();
        for (what, base) in [("taken", &taken), ("no such place", &taken.join("absent")), ("open to all", &open), ("too deep", &deep)] {
            let data = scratch("fallback-data");
            let [here, elsewhere] = BOTH.map(|whose| make_in(base, &data, "x", "y", whose).unwrap());
            let all = [&here.tmp, &here.sockets, &elsewhere.tmp, &elsewhere.sockets];
            for (at, one) in all.iter().enumerate() {
                assert!(one.starts_with(data.join(DIR).join(KEPT)) && !one.starts_with(data.join(DIR).join(PROFILES)) && mode(one) == 0o700, "{what}: {}", one.display());
                assert!(all[at + 1..].iter().all(|other| !one.starts_with(other) && !other.starts_with(one)), "{what}: each its own: {all:?}");
            }
            assert_eq!(make_in(base, &data, "x", "y", For::Elsewhere).unwrap(), elsewhere, "{what}: the same on the next run");
            remove_in(base, &data, "x", "y").unwrap();
            assert!(all.iter().all(|one| !one.exists()), "{what}");
            let _ = std::fs::remove_dir_all(data);
        }
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0, "nothing made through a link");
        for dir in [&outside, &taken, &open, deep.parent().unwrap()] {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// A folder anyone may rename others' things in is no place for one.
    #[test]
    fn a_shared_folder_with_no_sticky_bit_is_not_used() {
        let base = scratch("shared");
        for (bits, usable) in [(0o777, false), (0o1777, true), (0o700, true)] {
            std::fs::set_permissions(&base, std::fs::Permissions::from_mode(bits)).unwrap();
            assert_eq!(usable_base(&base), usable, "{bits:o}");
        }
        assert!(!usable_base(&base.join("absent")));
        let _ = std::fs::remove_dir_all(base);
    }
}
