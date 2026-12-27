//! Which `git` is run.
//!
//! A program started by its bare name is looked for in each entry of `PATH`,
//! and an empty (`:/usr/bin`) or relative (`.`) one is taken from the folder it
//! is started *in*. git is started in the repository: there, that is a file its
//! writer put there. So it is found here first, in the absolute entries alone,
//! and started by its whole path.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// Where a program that is in no absolute entry of `PATH` is said to be:
/// started from there it is not found, as its bare name must not be tried.
#[cfg(not(windows))]
const NOWHERE_ELSE: &str = "/usr/bin";
#[cfg(windows)]
const NOWHERE_ELSE: &str = r"C:\Windows\System32";

/// The `git` to run, by its whole path: the first in an absolute entry of this
/// process's `PATH`. Looked up each time, as it may be installed or moved while
/// this process runs: one run's is asked for once, and given to all that has to
/// do with it ([`crate::hold`], the command itself).
pub fn program() -> PathBuf {
    resolved(Path::new("git"))
}

/// [`program`] for any `bin`: a bare name is looked up, and never given back
/// as one. A path is left as it is.
pub fn resolved(bin: &Path) -> PathBuf {
    resolved_in(bin, &std::env::var_os("PATH").unwrap_or_default())
}

pub(crate) fn resolved_in(bin: &Path, path: &OsStr) -> PathBuf {
    if bin.components().count() != 1 || bin.has_root() {
        return bin.to_path_buf();
    }
    let mut name = bin.as_os_str().to_owned();
    if cfg!(windows) && bin.extension().is_none() {
        name.push(std::env::consts::EXE_SUFFIX);
    }
    std::env::split_paths(path).filter(|dir| dir.is_absolute()).map(|dir| dir.join(&name)).find(|at| runnable(at)).unwrap_or_else(|| Path::new(NOWHERE_ELSE).join(&name))
}

/// Whether the system would start the file at `path`, or look on.
fn runnable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else { return false };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    meta.is_file()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::testing::with_a_planted_git;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    #[test]
    fn a_bare_name_is_found_in_absolute_entries_alone() {
        let dir = std::env::temp_dir().join(format!("pill-git-program-{}", std::process::id()));
        for (at, mode) in [("real/git", 0o755), ("later/git", 0o755), ("no-program/git", 0o644), ("a-folder/git/x", 0o755)] {
            let at = dir.join(at);
            std::fs::create_dir_all(at.parent().unwrap()).unwrap();
            std::fs::write(&at, "").unwrap();
            std::fs::set_permissions(&at, std::fs::Permissions::from_mode(mode)).unwrap();
        }
        let of = |path: &str| resolved_in(Path::new("git"), OsStr::new(&path.replace('@', dir.to_str().unwrap())));
        let real = dir.join("real/git");
        for path in ["@/real", ":@/real", ".:@/real", "./:real:../real:@/real:@/later", "@/no-program:@/a-folder:@/none:@/real"] {
            assert_eq!(of(path), real, "{path}");
        }
        // Found nowhere, it is still no bare name.
        for path in ["", ":", ".", "real:./real", "@/no-program"] {
            assert_eq!(of(path), Path::new("/usr/bin/git"), "{path}");
        }
        for path in ["/opt/git/bin/git", "./git", "bin/git"] {
            assert_eq!(resolved_in(Path::new(path), OsStr::new(dir.to_str().unwrap())), Path::new(path), "as it is named");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_git_planted_in_the_repository_is_never_run() {
        with_a_planted_git(module_path!(), "a_git_planted_in_the_repository_is_never_run", |planted| {
            let (own, git) = (&planted.root, program());
            assert!(git.is_absolute() && !git.starts_with(own), "{}", git.display());
            for named in [&git, Path::new("git")] {
                for (args, answer) in [(&["status", "--porcelain"][..], "?? git\n"), (&["log", "--format=%s"], "one\n")] {
                    for held in [crate::hold(named, own, args), crate::hold_within(named, own, own, args), crate::hold_reading(named, own, own, args)] {
                        let held = held.unwrap();
                        let mut command = Command::new(&git);
                        held.apply(command.current_dir(own));
                        let out = command.output().unwrap();
                        assert!(out.status.success(), "{args:?}: {out:?}");
                        assert_eq!(String::from_utf8_lossy(&out.stdout), answer);
                    }
                }
            }
        });
    }
}
