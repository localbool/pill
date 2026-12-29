//! Which `git` is run, and where it looks for the programs it runs itself.
//!
//! A program started by its bare name is looked for in each entry of `PATH`,
//! and an empty (`:/usr/bin`) or relative (`.`) one is taken from the folder it
//! is started *in*. git is started in the repository: there, that is a file its
//! writer put there. So it is found here first, in the absolute entries alone,
//! and started by its whole path.
//!
//! git then does the same for its own helpers (`ssh`, `git-lfs`), in the
//! folder it is in by then: a clone's own, once it checks files out. An entry
//! after the system's is enough where the helper is not installed. So it is
//! given those absolute entries alone too ([`search_path`]).

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::loader_vars;

/// Where a program that is in no absolute entry of `PATH` is said to be, as
/// its bare name must not be tried. Where `PATH` leaves this folder out and the
/// program is in it all the same, that one is run; else it is not found.
#[cfg(not(windows))]
const NOWHERE_ELSE: &str = "/usr/bin";
#[cfg(windows)]
const NOWHERE_ELSE: &str = r"C:\Windows\System32";

/// The `PATH` given where the process's own has no absolute entry. Never an
/// empty one: git puts the folder of its own programs ahead of what it is
/// given, and `<that>:` ends in an empty entry again.
#[cfg(not(windows))]
const NO_PATH: &str = "/usr/bin:/bin";
#[cfg(windows)]
const NO_PATH: &str = NOWHERE_ELSE;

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

/// The `PATH` to start git with, or any program that may start others by their
/// bare names where someone else may write: this process's own, its absolute
/// entries alone. [`crate::Held`] gives it.
pub fn search_path() -> OsString {
    absolute_only(&std::env::var_os("PATH").unwrap_or_default())
}

/// The absolute entries of `path`, in their order; the system's own folders
/// where it has none.
pub fn absolute_only(path: &OsStr) -> OsString {
    let kept: Vec<PathBuf> = std::env::split_paths(path).filter(|dir| dir.is_absolute()).collect();
    std::env::join_paths(kept).ok().filter(|path| !path.is_empty()).unwrap_or_else(|| NO_PATH.into())
}

/// [`program`], given [`search_path`] and [`loader_vars`]: for a git not held
/// ([`crate::hold`]), in no repository of someone else's yet (a `clone`) or in
/// none at all.
pub fn command() -> Command {
    let mut command = Command::new(program());
    command.env("PATH", search_path());
    crate::give(&mut command, &loader_vars());
    command
}

/// [`resolved`], looked up in `path` (its absolute entries alone): for a
/// program that is given a `PATH` other than this process's.
pub fn resolved_in(bin: &Path, path: &OsStr) -> PathBuf {
    if bin.components().count() != 1 || bin.has_root() {
        return bin.to_path_buf();
    }
    let mut name = bin.as_os_str().to_owned();
    if cfg!(windows) && bin.extension().is_none() {
        name.push(std::env::consts::EXE_SUFFIX);
    }
    std::env::split_paths(path).filter(|dir| dir.is_absolute()).map(|dir| dir.join(&name)).find(|at| runnable(at)).unwrap_or_else(|| Path::new(NOWHERE_ELSE).join(&name))
}

/// One of the system's own programs (`xdg-open`, `gdbus`, `notify-send`):
/// [`resolved_in`] `path`, given its absolute entries alone, as some are
/// scripts that start others by their bare names, and standing in `/`, where
/// nobody else puts files. So nothing in the folder this process stands in is
/// ever taken for one of them.
pub fn system_program(name: &str, path: &OsStr) -> Command {
    let mut command = Command::new(resolved_in(Path::new(name), path));
    command.env("PATH", absolute_only(path)).current_dir("/");
    command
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
    use crate::testing::{with_a_planted_git, with_planted_helpers};
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    use crate::testing::with_a_planted_library;
    use std::os::unix::fs::PermissionsExt;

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
        // Any program, in the `PATH` it is given.
        std::fs::copy(&real, dir.join("later/gh")).unwrap();
        let given = OsString::from(format!(".:{0}/real:{0}/later:", dir.display()));
        assert_eq!(resolved_in(Path::new("gh"), &given), dir.join("later/gh"));
        assert_eq!(resolved_in(Path::new("ssh"), &given), Path::new("/usr/bin/ssh"));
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

    /// Neither the program, nor one it starts by its bare name, is taken from
    /// the folder this process, or the program, stands in.
    #[test]
    fn a_system_program_is_never_one_planted_in_the_current_folder() {
        let dir = std::env::temp_dir().join(format!("pill-system-program-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (host, planted, ran) = (dir.join("host"), dir.join("planted"), dir.join("ran"));
        crate::testing::write_program(&host.join("opener"), "pill-helper 2>/dev/null; pwd -P; echo \"$PATH\"; printf '%s\\n' \"$@\"");
        for name in ["opener", "pill-helper"] {
            crate::testing::write_program(&planted.join(name), &format!(": >'{}'", ran.display()));
        }
        let h = host.display();
        for path in [format!(":{h}:/usr/bin:/bin"), format!(".:{h}:/usr/bin:/bin:"), format!("../planted:{h}:/usr/bin:/bin:./")] {
            let path = OsStr::new(&path);
            // By its bare name, in the planted folder, with the list as it was: what this is for.
            Command::new("opener").env("PATH", path).current_dir(&planted).output().unwrap();
            assert!(ran.exists(), "{path:?}");
            std::fs::remove_file(&ran).unwrap();
            let mut command = system_program("opener", path);
            assert_eq!(command.get_program(), host.join("opener"));
            let out = command.args(["a b", "$(id)"]).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), format!("/\n{h}:/usr/bin:/bin\na b\n$(id)\n"), "{path:?}");
            // In the planted folder all the same: the list it is given is enough.
            assert!(system_program("opener", path).current_dir(&planted).status().unwrap().success());
            assert!(!ran.exists(), "{path:?}");
        }
        // In no absolute entry, it is still no bare name.
        for path in ["", ":", ".", "planted"] {
            let command = system_program("opener", OsStr::new(path));
            assert_eq!(command.get_program(), "/usr/bin/opener", "{path:?}");
            assert!(command.get_envs().any(|(name, value)| name == "PATH" && value == Some(OsStr::new(NO_PATH))), "{path:?}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_path_keeps_its_absolute_entries_alone_and_is_never_empty() {
        for (path, kept) in [
            ("/usr/bin:/bin", "/usr/bin:/bin"),
            ("/b:/a:/b", "/b:/a:/b"),
            (":/usr/bin:/bin", "/usr/bin:/bin"),
            (".:/usr/bin::./:/bin", "/usr/bin:/bin"),
            ("/usr/bin:/bin:", "/usr/bin:/bin"),
            ("/usr/bin:/bin:.", "/usr/bin:/bin"),
            ("../x:/opt/a b/bin:~/bin:x", "/opt/a b/bin"),
            ("", NO_PATH),
            (":", NO_PATH),
            (".:x", NO_PATH),
        ] {
            assert_eq!(absolute_only(OsStr::new(path)), kept, "{path:?}");
        }
    }

    /// What `PATH` has of the folder git is in, whichever way it is said:
    /// nothing in that folder is run.
    #[test]
    fn a_helper_planted_in_the_repository_is_never_run() {
        with_planted_helpers(module_path!(), "a_helper_planted_in_the_repository_is_never_run", |planted| {
            let own = &planted.root;
            for args in [&["status", "--porcelain"][..], &["diff", "--name-only"], &["add", "z.bin"], &["ls-remote", "ssh://127.0.0.1/x"]] {
                // A run that only reads is not one that adds.
                let reading = (args[0] != "add").then(|| crate::hold_reading(Path::new("git"), own, own, args));
                for held in [Some(crate::hold(Path::new("git"), own, args)), Some(crate::hold_within(Path::new("git"), own, own, args)), reading].into_iter().flatten() {
                    planted.change();
                    let held = held.unwrap();
                    let mut command = Command::new(program());
                    // Whatever the caller had set before.
                    held.apply(command.env("PATH", std::env::var_os("PATH").unwrap()).current_dir(own));
                    let out = command.output().unwrap();
                    assert_eq!(out.status.success(), args[0] != "ls-remote", "{args:?}: {out:?}");
                    assert_eq!(planted.ran(), None, "{args:?}");
                }
            }
            // One its own clone brings.
            for held in [true, false] {
                let into = planted.dir.join(format!("clone-{held}"));
                let args = ["clone", "-q", "--", own.to_str().unwrap(), into.to_str().unwrap()];
                let mut git = command();
                if held {
                    crate::hold(Path::new("git"), &planted.dir, &args).unwrap().apply(&mut git);
                } else {
                    git.args(args);
                }
                let out = git.current_dir(&planted.dir).output().unwrap();
                assert!(out.status.success() && into.join("git-lfs").exists(), "{out:?}");
                assert_eq!(planted.ran(), None, "held: {held}");
            }
        });
    }

    /// Nor is a library there loaded by any git run to hold one, the one held,
    /// or one that is not.
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    #[test]
    fn a_library_planted_in_the_repository_is_never_loaded() {
        with_a_planted_library(module_path!(), "a_library_planted_in_the_repository_is_never_loaded", |planted, left| {
            let own = &planted.root;
            let args = ["status", "--porcelain"];
            for held in [crate::hold(Path::new("git"), own, &args), crate::hold_within(Path::new("git"), own, own, &args), crate::hold_reading(Path::new("git"), own, own, &args)] {
                let held = held.unwrap();
                let mut git = Command::new(program());
                held.apply(git.current_dir(own));
                let out = git.output().unwrap();
                assert!(out.status.success(), "{out:?}");
                assert_eq!(String::from_utf8_lossy(&out.stdout), "?? git\n?? libz.so.1\n");
            }
            let mut git = command();
            let out = git.current_dir(own).args(["-c", "alias.x=!echo ${LD_LIBRARY_PATH-none}", "x"]).output().unwrap();
            assert_eq!((String::from_utf8_lossy(&out.stdout).trim(), &*String::from_utf8_lossy(&out.stderr)), (left, ""));
        });
    }

    /// An empty `PATH` is one with the folder git is in, too.
    #[test]
    fn a_path_with_no_absolute_entry_leads_to_no_planted_helper() {
        if !Path::new("/usr/bin/git").exists() {
            return;
        }
        let planted = crate::testing::Helpers::make();
        for path in ["", ":", "."] {
            for sanitized in [false, true] {
                let mut git = Command::new("/usr/bin/git");
                git.env("PATH", if sanitized { absolute_only(OsStr::new(path)) } else { path.into() });
                let _ = git.env_remove("GIT_SSH").args(["-c", "core.sshCommand=ssh", "ls-remote", "ssh://127.0.0.1:1/x"]).current_dir(&planted.root).output().unwrap();
                assert_eq!(planted.ran().is_some(), !sanitized, "{path:?}");
                planted.forget();
            }
        }
    }
}
