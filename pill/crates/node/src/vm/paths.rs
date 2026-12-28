//! The machine's paths as a VM and its helpers are given them.
//!
//! On Unix the guest sees a shared folder at the machine's own path, so there
//! is nothing to map. On Windows a full path `X:\a\b` is `/mnt/x/a/b` in the
//! guest ([`host_to_guest_path`]), and a path the system has resolved comes
//! with the verbatim prefix `\\?\`, which neither a Unix socket nor
//! `pill-vm-krun` takes ([`plain`]).

use std::path::{Component, Path, PathBuf, Prefix};

/// `path` without Windows' verbatim prefix, where it names the same file
/// without it: `\\?\X:\…` with every part a plain name. Any other path (a UNC
/// share, a part Win32 would read otherwise, such as one ending in a dot) is
/// left as it is. The same path on Unix.
pub fn plain(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        plain_windows(path)
    }
    #[cfg(not(windows))]
    {
        path.to_owned()
    }
}

/// `path` with its links and short names resolved and no verbatim prefix; as
/// it is where it cannot be resolved.
pub fn resolved(path: &Path) -> PathBuf {
    plain(&std::fs::canonicalize(path).unwrap_or_else(|_| path.to_owned()))
}

/// What of `path` lies below `root` (empty: `root` itself), spelt as `path`
/// spells it; none when it is not in `root`. On Windows in any letter case, and
/// with the verbatim prefix or without it: a folder not made yet has no spelling
/// of its own for the system to give, so a wall around one is held by this.
/// (Where a folder does tell case apart, this takes two for one: right for what
/// keeps others out, not for what lets them in.)
pub fn below(path: &Path, root: &Path) -> Option<PathBuf> {
    if ignores_case() { below_in_any_case(path, root) } else { path.strip_prefix(root).ok().map(Path::to_path_buf) }
}

/// Windows, and what a test has stand in for it.
fn ignores_case() -> bool {
    #[cfg(test)]
    if super::sockets::testing::stands_in() {
        return true;
    }
    cfg!(windows)
}

fn below_in_any_case(path: &Path, root: &Path) -> Option<PathBuf> {
    let mut parts = path.components();
    for of_root in root.components() {
        if name_told(parts.next()?) != name_told(of_root) {
            return None;
        }
    }
    Some(parts.as_path().to_owned())
}

/// One part of a path as [`below`] compares it: a drive or a share is the same
/// one with the verbatim prefix.
fn name_told(part: Component) -> String {
    let named = match part {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => format!("{}:", char::from(drive)),
            Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => format!(r"\\{}\{}", server.to_string_lossy(), share.to_string_lossy()),
            _ => prefix.as_os_str().to_string_lossy().into_owned(),
        },
        part => part.as_os_str().to_string_lossy().into_owned(),
    };
    capitals(&named)
}

/// `text` as NTFS compares names not in a case-sensitive folder, each character
/// by its one capital (`ß` has none of its own there, and is itself).
pub(super) fn capitals(text: &str) -> String {
    let capital = |c: char| {
        let mut capitals = c.to_uppercase();
        match (capitals.next(), capitals.next()) {
            (Some(one), None) => one,
            _ => c,
        }
    };
    text.chars().map(capital).collect()
}

/// `path` as [`resolved`], or why the system would not say where it leads. A
/// path that is not there is nothing it hides, and is given as it is; any
/// other failure is an error, for a caller that judges a folder by its name:
/// on Windows a junction a standard user made is not followed (error 448,
/// `ERROR_UNTRUSTED_MOUNT_POINT`), and its own name says nothing of where it
/// leads.
pub fn resolved_or_refused(path: &Path) -> std::io::Result<PathBuf> {
    match std::fs::canonicalize(path) {
        Ok(path) => Ok(plain(&path)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(plain(path)),
        Err(err) => Err(err),
    }
}

/// `parts` below the guest's folder `root`, as the guest writes a path:
/// with `/`, whatever system the node is on.
pub fn below_in_guest(root: &Path, parts: &[&str]) -> String {
    let mut path = root.to_string_lossy().trim_end_matches('/').to_owned();
    for part in parts {
        path.push('/');
        path.push_str(part);
    }
    path
}

/// Where the guest finds the machine's `path`: the same path on Unix;
/// `/mnt/<drive>/…` on Windows, for a full path on a lettered drive and
/// nothing else (no UNC share, no device, no `..`), as Windows wrote its
/// names. Two paths never map to one.
pub fn host_to_guest_path(path: &Path) -> Result<String, String> {
    #[cfg(windows)]
    {
        guest_path_of_windows(path)
    }
    #[cfg(not(windows))]
    {
        Ok(path.to_string_lossy().into_owned())
    }
}

/// The guest's working folder for a command run in the machine's `dir`: as
/// the share that holds it was mapped, links and letter case resolved first
/// (the guest tells `Work` from `work`). One that cannot be followed to where
/// it leads is refused, as its share is ([`resolved_or_refused`]).
pub fn guest_cwd(dir: &Path) -> Result<String, String> {
    if cfg!(windows) {
        host_to_guest_path(&resolved_or_refused(dir).map_err(|err| format!("{} could not be followed to where it leads: {err}", dir.display()))?)
    } else {
        host_to_guest_path(dir)
    }
}

#[cfg(any(windows, test))]
fn plain_windows(path: &Path) -> PathBuf {
    match (path.to_str().and_then(|text| text.strip_prefix(r"\\?\")), pill_platform::sealed_root::windows_absolute(path)) {
        (Some(rest), Ok(_)) => PathBuf::from(rest),
        _ => path.to_owned(),
    }
}

#[cfg(any(windows, test))]
fn guest_path_of_windows(path: &Path) -> Result<String, String> {
    let (drive, parts) = pill_platform::sealed_root::windows_absolute(path).map_err(|err| format!("an Isolated VM cannot be given {}: {err}", path.display()))?;
    let mut guest = format!("/mnt/{}", drive.to_ascii_lowercase());
    for part in parts {
        guest.push('/');
        guest.push_str(part);
    }
    Ok(guest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_below_a_folder_is_found_in_any_letter_case_and_only_there() {
        let root = Path::new("/L/Pill/s");
        for (path, rest) in [("/L/Pill/s", ""), ("/L/Pill/S", ""), ("/l/pill/S/New.json", "New.json"), ("/L/PILL/s/g/vm-A/g.s", "g/vm-A/g.s")] {
            assert_eq!(below_in_any_case(Path::new(path), root), Some(PathBuf::from(rest)), "{path}");
        }
        for path in ["/L/Pill", "/L/Pill/ss", "/L/Pill/s.txt", "/L/Pill/app/s", "/M/Pill/s", "L/Pill/s"] {
            assert_eq!(below_in_any_case(Path::new(path), root), None, "{path}");
        }
        // Elsewhere, two cases are two folders.
        #[cfg(not(windows))]
        assert!(below(Path::new("/L/Pill/s/x"), root).is_some() && below(Path::new("/L/Pill/S/x"), root).is_none());
    }

    /// One place has a verbatim name and a plain one, and a name Win32 would
    /// read otherwise (one ending in a dot) only the verbatim.
    #[cfg(windows)]
    #[test]
    fn on_windows_the_verbatim_prefix_makes_no_other_place() {
        for (path, root) in [
            (r"\\?\c:\Users\Ada\pill\S\x.", r"C:\Users\ada\Pill\s"),
            (r"C:\Users\Ada\pill\S\x.", r"\\?\C:\Users\ada\Pill\s"),
            (r"\\?\UNC\nas\Home\Pill\S\x.", r"\\NAS\home\Pill\s"),
        ] {
            assert_eq!(below(Path::new(path), Path::new(root)), Some(PathBuf::from("x.")), "{path}");
        }
        assert_eq!(below(Path::new(r"D:\Pill\s\x"), Path::new(r"C:\Pill\s")), None);
    }

    #[test]
    fn a_windows_path_is_its_drive_under_mnt_in_the_guest() {
        for (host, guest) in [
            (r"C:\Users\ada\work", "/mnt/c/Users/ada/work"),
            (r"\\?\C:\Users\ada\work", "/mnt/c/Users/ada/work"),
            (r"d:/src/a b/日本", "/mnt/d/src/a b/日本"),
            (r"C:\", "/mnt/c"),
        ] {
            assert_eq!(guest_path_of_windows(Path::new(host)).as_deref(), Ok(guest), "{host}");
        }
    }

    #[test]
    fn a_path_that_is_not_plainly_on_a_drive_has_no_place_in_the_guest() {
        for host in [
            r"\\server\share\x", r"\\?\UNC\server\share", r"\\.\C:\x", r"\\?\Volume{0}\x", r"\??\C:\x", r"C:x", r"\x", "x", "/x", "", r"C:\a\..\b", r"C:\a\.\b", r"C:\a.\b", r"C:\a \b", r"C:\a:b", r"C:\nul", r"C:\a\con.txt", r"\\?\C:\a/b",
        ] {
            assert!(guest_path_of_windows(Path::new(host)).is_err(), "{host}: {:?}", guest_path_of_windows(Path::new(host)));
        }
    }

    /// Different folders of the machine never share a place in the guest.
    #[test]
    fn no_two_paths_map_to_one() {
        let paths = [r"C:\", r"D:\", r"C:\d", r"C:\mnt\d", r"C:\a b", r"C:\a\b", r"C:\A\b", r"C:\a\b\c", r"C:\ab\c"];
        let guests: std::collections::BTreeSet<String> = paths.iter().map(|p| guest_path_of_windows(Path::new(p)).unwrap()).collect();
        assert_eq!(guests.len(), paths.len(), "{guests:?}");
    }

    #[test]
    fn the_verbatim_prefix_goes_only_where_the_path_means_the_same_without_it() {
        for (verbatim, without) in [(r"\\?\C:\data\vm", r"C:\data\vm"), (r"C:\data", r"C:\data"), (r"\\?\C:\", r"C:\")] {
            assert_eq!(plain_windows(Path::new(verbatim)), PathBuf::from(without));
        }
        // Without it, Win32 would open `C:\x`, a device, or a share elsewhere.
        for kept in [r"\\?\C:\x.", r"\\?\C:\x \y", r"\\?\C:\nul", r"\\?\UNC\server\share", r"\\?\Volume{0}\x"] {
            assert_eq!(plain_windows(Path::new(kept)), PathBuf::from(kept));
        }
    }

    #[test]
    fn a_path_in_the_guest_is_written_as_the_guest_writes_one() {
        assert_eq!(below_in_guest(Path::new("/vm/tmp"), &["home-1", "config.toml"]), "/vm/tmp/home-1/config.toml");
        assert_eq!(below_in_guest(Path::new("/vm/tmp/"), &["home-1"]), "/vm/tmp/home-1");
        assert_eq!(below_in_guest(Path::new("/"), &["x"]), "/x");
    }

    #[test]
    fn a_path_that_is_not_there_is_itself_and_one_that_cannot_be_looked_at_is_refused() {
        let dir = std::env::temp_dir().join(format!("Pill-Cwd-{}", uuid::Uuid::new_v4().simple()));
        assert_eq!(resolved_or_refused(&dir).unwrap(), plain(&dir));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(resolved_or_refused(&dir).unwrap(), resolved(&dir));
        #[cfg(unix)]
        {
            // A link that leads round to itself.
            std::os::unix::fs::symlink(dir.join("round"), dir.join("round")).unwrap();
            assert!(resolved_or_refused(&dir.join("round")).is_err());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn on_unix_a_path_is_the_guests_own() {
        assert_eq!(host_to_guest_path(Path::new("/home/ada/work")).as_deref(), Ok("/home/ada/work"));
        assert_eq!(plain(Path::new("/home/ada")), PathBuf::from("/home/ada"));
        assert_eq!(guest_cwd(Path::new("/home/ada/../ada")).as_deref(), Ok("/home/ada/../ada"), "as it was given");
    }

    /// As the system itself resolves a folder: the case it was made with.
    #[cfg(windows)]
    #[test]
    fn a_working_folder_is_named_as_it_was_made() {
        let dir = std::env::temp_dir().join(format!("Pill-Cwd-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let asked = PathBuf::from(dir.to_string_lossy().to_uppercase());
        let guest = guest_cwd(&asked).unwrap();
        assert!(guest.starts_with("/mnt/") && guest.ends_with(&*dir.file_name().unwrap().to_string_lossy()), "{guest}");
        assert_eq!(guest, host_to_guest_path(&resolved(&dir)).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
