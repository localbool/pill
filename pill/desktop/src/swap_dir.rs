//! The Windows app's files, swapped for a new version's and put back: files
//! and folders alone, no process and no registry (`win_swap` is those), so
//! it is tested on every system.
//!
//! Windows cannot rename a folder with a running program in it, and the
//! installer's folder (`%LOCALAPPDATA%\Pill`) is also where `install.ps1`
//! keeps the command line's (`%LOCALAPPDATA%\pill`: one folder, case aside).
//! So the app is not swapped as one folder: what the installer put there
//! ([`owned`]) is moved out, entry by entry, and the installer run into the
//! folder it left; anything else in it is never touched. A program that still
//! runs (the gateway outlives the hub) may be renamed, never removed, so
//! nothing is removed in place either: it is moved to a [`bin_of`] and removed
//! from there, then or at a later start ([`sweep`]).
//!
//! The version before waits in `old` ([`crate::update::old_of`]): its files in
//! `files/`, and in `journal.json` how far the swap has come ([`Phase`]),
//! written before each step. A swap cut short (Windows ends every program
//! when a person shuts it down, which is also how they quit Pill) is undone
//! by [`restore`] from whatever phase it was in, as often as it is itself cut
//! short.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// The app's own program, as the installer names it (`mainBinaryName`).
pub const MAIN_PROGRAM: &str = "Pill.exe";
/// What a new version must have put in place to be one.
const NEEDED: [&str; 4] = [MAIN_PROGRAM, "pill-hub.exe", "pill-node.exe", "pill-watchdog.exe"];
/// The installer's folders (`tauri.windows.conf.json`'s resources). `bin` and
/// `share` beside them are `install.ps1`'s.
const FOLDERS: [&str; 3] = ["app", "plugins", "notices"];

const JOURNAL: &str = "journal.json";
const FILES: &str = "files";
/// In `old`: the new version did not come up, and asks to be taken out.
const PUT_BACK: &str = "put-back";

/// How far a swap has come.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// Entries move, one way or the other: each is whole in the app's folder
    /// or in `files/`, and all of them are the version before's.
    Moving,
    /// The version before is all in `files/`; the installer may have run.
    Installing,
    /// The new version is in, on probation.
    Swapped,
    /// The version before is all in `files/`; the new one is being taken out.
    Clearing,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Journal {
    pub phase: Phase,
    /// The version in `files/`.
    pub version: String,
}

/// The swap's journal, when there is one: none, and nothing in `old` counts.
pub fn journal(old: &Path) -> Option<Journal> {
    serde_json::from_slice(&std::fs::read(old.join(JOURNAL)).ok()?).ok()
}

/// Whether the version in the app's folder is new and the one before still kept.
pub fn on_probation(old: &Path) -> bool {
    journal(old).is_some_and(|journal| journal.phase == Phase::Swapped)
}

fn said<T>(at: &Path, done: std::io::Result<T>) -> Result<T, String> {
    done.map_err(|err| format!("{}: {err}", at.display()))
}

/// On the disk before the step it is about: the next start reads it.
fn write_journal(old: &Path, phase: Phase, version: &str) -> Result<(), String> {
    let (at, part) = (old.join(JOURNAL), old.join("journal.part"));
    let bytes = serde_json::to_vec(&Journal { phase, version: version.to_owned() }).map_err(|err| err.to_string())?;
    let written = std::fs::File::create(&part).and_then(|mut file| {
        std::io::Write::write_all(&mut file, &bytes)?;
        file.sync_all()
    });
    said(&part, written)?;
    said(&at, rename(&part, &at))
}

/// Whether the installer put the entry `name` in the app's folder: a program
/// or library at its top, or one of [`FOLDERS`].
fn owned(name: &str, is_dir: bool) -> bool {
    let name = name.to_ascii_lowercase();
    if is_dir {
        FOLDERS.contains(&name.as_str())
    } else {
        name.ends_with(".exe") || name.ends_with(".dll")
    }
}

fn entries(dir: &Path) -> Result<Vec<(OsString, PathBuf, bool)>, String> {
    let read = said(dir, std::fs::read_dir(dir))?;
    read.map(|entry| {
        let entry = said(dir, entry)?;
        let is_dir = said(&entry.path(), entry.file_type())?.is_dir();
        Ok((entry.file_name(), entry.path(), is_dir))
    })
    .collect()
}

fn owned_in(target: &Path) -> Result<Vec<(OsString, PathBuf)>, String> {
    Ok(entries(target)?.into_iter().filter(|(name, _, is_dir)| name.to_str().is_some_and(|name| owned(name, *is_dir))).map(|(name, path, _)| (name, path)).collect())
}

/// `std::fs::rename`, tried again for a few seconds: a virus scanner or the
/// indexer holds a file it has just seen for a moment.
fn rename(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut left = if cfg!(windows) { 50 } else { 0 };
    loop {
        match std::fs::rename(from, to) {
            Err(err) if left > 0 && err.kind() != std::io::ErrorKind::NotFound => {
                left -= 1;
                std::thread::sleep(Duration::from_millis(100));
            }
            done => return done,
        }
    }
}

fn remove(path: &Path) -> std::io::Result<()> {
    if std::fs::symlink_metadata(path)?.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}

/// Beside the app's folder, on its volume: what is let go of and could not be
/// removed yet.
pub fn bin_of(target: &Path) -> PathBuf {
    let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    target.with_file_name(format!(".{name}.pill-gone"))
}

/// Takes `path` out of its place, and removes it if it can be.
fn discard(path: &Path, bin: &Path) -> Result<(), String> {
    said(bin, std::fs::create_dir_all(bin))?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let gone = (0u32..).map(|n| bin.join(format!("{n}-{name}"))).find(|at| std::fs::symlink_metadata(at).is_err()).expect("a free name");
    said(path, rename(path, &gone))?;
    let _ = remove(&gone);
    Ok(())
}

/// Removes what earlier swaps let go of, but what still runs; and an `old`
/// with no journal, which a swap that ended left some of.
pub fn sweep(target: &Path, old: &Path) {
    let bin = bin_of(target);
    if journal(old).is_none() && old.is_dir() {
        let _ = empty(old, &bin);
    }
    for (_, path, _) in entries(&bin).unwrap_or_default() {
        let _ = remove(&path);
    }
    let _ = std::fs::remove_dir(&bin);
}

/// Lets go of `old`, its journal first: from then on nothing in it counts.
fn empty(old: &Path, bin: &Path) -> Result<(), String> {
    match std::fs::remove_file(old.join(JOURNAL)) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => return Err(format!("{}: {err}", old.display())),
        _ => {}
    }
    for dir in [old.join(FILES), old.to_path_buf()] {
        for (_, path, _) in entries(&dir).unwrap_or_default() {
            if path != old.join(FILES) {
                discard(&path, bin)?;
            }
        }
        let _ = std::fs::remove_dir(&dir);
    }
    let _ = std::fs::remove_dir(bin);
    Ok(())
}

/// Puts a new version in `target`'s place: the one there (`version`) moved to
/// `old`, then `install` run, which fills `target`. Where any of it fails the
/// version before is put back, and why is said. Never while one is kept
/// already: it is the one to go back to.
pub fn swap(target: &Path, old: &Path, version: &str, install: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    if journal(old).is_some() {
        return Err("an earlier update has not settled".into());
    }
    sweep(target, old);
    let done = (|| {
        said(old, std::fs::create_dir_all(old.join(FILES)))?;
        write_journal(old, Phase::Moving, version)?;
        for (name, path) in owned_in(target)? {
            said(&path, rename(&path, &old.join(FILES).join(name)))?;
        }
        write_journal(old, Phase::Installing, version)?;
        install()?;
        for name in NEEDED {
            if !target.join(name).is_file() {
                return Err(format!("the installer put no {name} in place"));
            }
        }
        write_journal(old, Phase::Swapped, version)
    })();
    done.map_err(|why: String| match restore(target, old) {
        Ok(_) => why,
        Err(err) => format!("{why}; and the version before could not be put back: {err}"),
    })
}

/// Undoes a swap, from whatever phase it is in: the new version's files are
/// taken out and the ones before moved back. The version that is back; none
/// when there was no swap to undo.
pub fn restore(target: &Path, old: &Path) -> Result<Option<String>, String> {
    let Some(Journal { phase, version }) = journal(old) else { return Ok(None) };
    let bin = bin_of(target);
    said(target, std::fs::create_dir_all(target))?;
    if phase != Phase::Moving {
        // Every entry of the version before is in `files/`: what the
        // installer's names are on now is the new one's.
        write_journal(old, Phase::Clearing, &version)?;
        for (_, path) in owned_in(target)? {
            discard(&path, &bin)?;
        }
        write_journal(old, Phase::Moving, &version)?;
    }
    for (name, path, _) in entries(&old.join(FILES))? {
        said(&path, rename(&path, &target.join(name)))?;
    }
    empty(old, &bin)?;
    Ok(Some(version))
}

/// The new version came up: the one before is let go of.
pub fn keep(target: &Path, old: &Path) -> Result<(), String> {
    empty(old, &bin_of(target))
}

/// The new version did not come up: it is to be taken out once it has ended.
pub fn ask_put_back(old: &Path) -> Result<(), String> {
    said(old, std::fs::write(old.join(PUT_BACK), b""))
}

pub fn put_back_asked(old: &Path) -> bool {
    on_probation(old) && old.join(PUT_BACK).exists()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Scratch {
            let dir = std::env::temp_dir().join(format!("pill-swap-dir-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let scratch = Scratch(dir);
            lay(&scratch.target(), "1", "old-only.dll");
            // The command line's, which shares the folder.
            for (file, text) in [("bin/pill.exe", "cli"), ("share/pill/app/index.html", "cli"), ("manifest_seq", "7")] {
                put(&scratch.target().join(file), text);
            }
            scratch
        }
        fn target(&self) -> PathBuf {
            self.0.join("Pill")
        }
        fn old(&self) -> PathBuf {
            crate::update::old_of(&self.target())
        }
        fn swap(&self, install: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
            swap(&self.target(), &self.old(), "1.0.0", install)
        }
        /// Every file under the app's folder, and what it says.
        fn holds(&self) -> BTreeMap<String, String> {
            fn walk(dir: &Path, top: &Path, out: &mut BTreeMap<String, String>) {
                for entry in std::fs::read_dir(dir).unwrap().flatten() {
                    if entry.path().is_dir() {
                        walk(&entry.path(), top, out);
                    } else {
                        let name = entry.path().strip_prefix(top).unwrap().to_string_lossy().replace('\\', "/");
                        out.insert(name, std::fs::read_to_string(entry.path()).unwrap());
                    }
                }
            }
            let mut out = BTreeMap::new();
            walk(&self.target(), &self.target(), &mut out);
            out
        }
        fn nothing_left_beside(&self) {
            assert_eq!(entries(&self.0).unwrap().len(), 1, "{:?}", entries(&self.0));
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn put(at: &Path, text: &str) {
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(at, text).unwrap();
    }

    /// The installer's files of `version`, one of them that version's alone.
    fn lay(target: &Path, version: &str, only: &str) {
        for file in ["Pill.exe", "pill-hub.exe", "pill-node.exe", "pill-watchdog.exe", "uninstall.exe", "krun.dll", "app/index.html", "notices/LICENSE", only] {
            put(&target.join(file), version);
        }
        put(&target.join(format!("app/assets/{version}.js")), version);
    }

    #[test]
    fn a_new_version_goes_in_whole_and_the_one_before_goes_once_it_came_up() {
        let s = Scratch::new("in");
        s.swap(|| {
            assert!(!s.target().join("Pill.exe").exists() && !s.target().join("app").exists(), "the installer finds none of the version before");
            lay(&s.target(), "2", "new-only.dll");
            Ok(())
        })
        .unwrap();
        let now = s.holds();
        assert_eq!((now["Pill.exe"].as_str(), now["app/index.html"].as_str(), now["new-only.dll"].as_str()), ("2", "2", "2"));
        assert!(!now.contains_key("old-only.dll") && !now.contains_key("app/assets/1.js"), "nothing of the version before is mixed in: {now:?}");
        assert_eq!((now["bin/pill.exe"].as_str(), now["share/pill/app/index.html"].as_str(), now["manifest_seq"].as_str()), ("cli", "cli", "7"), "the command line's is not touched");
        assert!(on_probation(&s.old()));
        assert_eq!(s.swap(|| panic!("never over the one to go back to")).unwrap_err(), "an earlier update has not settled");
        keep(&s.target(), &s.old()).unwrap();
        assert!(!on_probation(&s.old()));
        assert_eq!(s.holds(), now);
        s.nothing_left_beside();
    }

    #[test]
    fn a_new_version_that_did_not_come_up_is_taken_out() {
        let s = Scratch::new("back");
        let before = s.holds();
        s.swap(|| {
            lay(&s.target(), "2", "new-only.dll");
            Ok(())
        })
        .unwrap();
        // What the command line put there meanwhile stays.
        put(&s.target().join("manifest_seq"), "8");
        assert!(!put_back_asked(&s.old()));
        ask_put_back(&s.old()).unwrap();
        assert!(put_back_asked(&s.old()));
        assert_eq!(restore(&s.target(), &s.old()).unwrap().as_deref(), Some("1.0.0"));
        let mut want = before;
        want.insert("manifest_seq".into(), "8".into());
        assert_eq!(s.holds(), want);
        s.nothing_left_beside();
        assert_eq!(restore(&s.target(), &s.old()).unwrap(), None, "nothing to undo");
    }

    #[test]
    fn an_installer_that_fails_or_leaves_a_program_out_changes_nothing() {
        let s = Scratch::new("fails");
        let before = s.holds();
        let half = || {
            put(&s.target().join("Pill.exe"), "2");
            put(&s.target().join("app/index.html"), "2");
        };
        let failed = s.swap(|| {
            half();
            Err("it ended with 2".into())
        });
        assert_eq!(failed.unwrap_err(), "it ended with 2");
        assert_eq!(s.holds(), before);
        let short = s.swap(|| {
            half();
            Ok(())
        });
        assert_eq!(short.unwrap_err(), "the installer put no pill-hub.exe in place");
        assert_eq!(s.holds(), before);
        s.nothing_left_beside();
    }

    /// Cut short after any number of its steps, by the end of Windows' session, a swap is undone at the next sign-in; and
    /// so is one whose undoing was cut short.
    #[test]
    fn a_swap_cut_short_anywhere_is_undone() {
        let names = |s: &Scratch| owned_in(&s.target()).unwrap();
        let count = names(&Scratch::new("cut-count")).len();
        for moved in 0..=count {
            let s = Scratch::new("cut-moving");
            let before = s.holds();
            std::fs::create_dir_all(s.old().join(FILES)).unwrap();
            write_journal(&s.old(), Phase::Moving, "1.0.0").unwrap();
            for (name, path) in names(&s).into_iter().take(moved) {
                std::fs::rename(path, s.old().join(FILES).join(name)).unwrap();
            }
            assert!(!on_probation(&s.old()));
            assert_eq!(restore(&s.target(), &s.old()).unwrap().as_deref(), Some("1.0.0"));
            assert_eq!(s.holds(), before, "cut short with {moved} moved");
            s.nothing_left_beside();
        }
        for cleared in 0..=count {
            let s = Scratch::new("cut-clearing");
            let before = s.holds();
            s.swap(|| {
                lay(&s.target(), "2", "new-only.dll");
                Ok(())
            })
            .unwrap();
            write_journal(&s.old(), if cleared == 0 { Phase::Installing } else { Phase::Clearing }, "1.0.0").unwrap();
            for (_, path) in names(&s).into_iter().take(cleared) {
                remove(&path).unwrap();
            }
            restore(&s.target(), &s.old()).unwrap();
            assert_eq!(s.holds(), before, "cut short with {cleared} taken out");
            s.nothing_left_beside();
        }
    }

    #[test]
    fn what_a_swap_left_behind_is_swept_and_never_one_that_counts() {
        let s = Scratch::new("sweep");
        put(&s.old().join(FILES).join("pill-gateway.exe"), "it ran still");
        put(&bin_of(&s.target()).join("0-pill-gateway.exe"), "so did this");
        sweep(&s.target(), &s.old());
        s.nothing_left_beside();
        s.swap(|| {
            lay(&s.target(), "2", "new-only.dll");
            Ok(())
        })
        .unwrap();
        sweep(&s.target(), &s.old());
        assert!(on_probation(&s.old()) && s.old().join(FILES).join("Pill.exe").exists());
    }

    #[test]
    fn the_installers_files_are_told_from_the_command_lines() {
        for (name, is_dir) in [("Pill.exe", false), ("pill-hub.exe", false), ("KRUN.DLL", false), ("uninstall.exe", false), ("app", true), ("Plugins", true), ("notices", true)] {
            assert!(owned(name, is_dir), "{name}");
        }
        for (name, is_dir) in [("bin", true), ("share", true), ("manifest_seq", false), ("app", false), ("tools.exe", true), ("notes.txt", false)] {
            assert!(!owned(name, is_dir), "{name}");
        }
        // Every folder and file the bundle puts beside Pill.exe is one of them.
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
        assert_eq!(format!("{}.exe", conf["mainBinaryName"].as_str().unwrap()), MAIN_PROGRAM);
        for to in conf["bundle"]["resources"].as_object().unwrap().values() {
            let to = to.as_str().unwrap();
            let (top, is_dir) = to.split_once('/').map_or((to, false), |(top, _)| (top, true));
            assert!(owned(top, is_dir), "{to}");
        }
    }

    /// A program that still runs can be moved out of the way, not removed: the swap goes on around it, and it goes later.
    #[cfg(windows)]
    #[test]
    fn a_program_that_still_runs_is_moved_out_of_the_way() {
        let s = Scratch::new("runs");
        let gateway = s.target().join("pill-gateway.exe");
        std::fs::copy(PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32\\ping.exe"), &gateway).unwrap();
        let mut runs = std::process::Command::new(&gateway).args(["-n", "60", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap();
        s.swap(|| {
            lay(&s.target(), "2", "pill-gateway.exe");
            Ok(())
        })
        .unwrap();
        keep(&s.target(), &s.old()).unwrap();
        assert!(!on_probation(&s.old()));
        assert_eq!(std::fs::read_to_string(&gateway).unwrap(), "2");
        assert!(runs.try_wait().unwrap().is_none());
        runs.kill().unwrap();
        runs.wait().unwrap();
        std::thread::sleep(Duration::from_millis(500));
        sweep(&s.target(), &s.old());
        s.nothing_left_beside();
    }
}
