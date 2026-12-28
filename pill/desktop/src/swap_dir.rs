//! The Windows app's files, swapped for a new version's and put back: files
//! and folders alone, no process and no registry (`win_swap` is those), so
//! it is tested on every system.
//!
//! Windows cannot rename a folder with a running program in it, and the
//! installer's folder is not Pill's alone: `%LOCALAPPDATA%\Pill` is also
//! where `install.ps1` keeps the command line's (`%LOCALAPPDATA%\pill`: one
//! folder, case aside), and a person may have had the installer use a folder
//! with programs of theirs in it. So the app is not swapped as one folder:
//! each file the version there says is its own ([`shipped`]) is moved out,
//! and the installer run into the folder it left. Anything else, beside them
//! or in the same folders, is never touched. A program that still runs (the
//! gateway outlives the hub) may be renamed, never removed, so nothing is
//! removed from the app's folder in place either: it is moved to a
//! [`bin_of`] and removed from there, then or at a later start ([`sweep`]).
//!
//! The version before waits in `old` ([`crate::update::old_of`]): its files in
//! `files/`, under the paths they had, and in `journal.json` how far the swap
//! has come ([`Phase`]), written before each step. A swap cut short (Windows
//! ends every program when a person shuts it down, which is also how they
//! quit Pill) is undone by [`restore`] from whatever phase it was in, as often
//! as it is itself cut short. The app's program is the last to leave and the
//! first to come back, so there is nearly always one to open, which has the
//! rest put right ([`standing`]).
//!
//! `old` and the bin are beside the app's folder, which another account may
//! write to: they are this user's alone, and a link or junction in the place
//! of either, or of a folder of the app's, is never followed.
//!
//! All of it is for whoever holds the single-instance lock: the app at its
//! start, or the helper.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::shipped::{self, Shipped};

/// The app's own program, as the installer names it (`mainBinaryName`).
pub const MAIN_PROGRAM: &str = "Pill.exe";

const JOURNAL: &str = "journal.json";
const FILES: &str = "files";
/// In `old`: the new version did not come up, and asks to be taken out.
const PUT_BACK: &str = "put-back";

/// How far a swap has come.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// Files move, one way or the other: each is whole in the app's folder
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
    /// The one that goes in.
    pub to: String,
}

/// The swap's journal, when there is one: none, and nothing in `old` counts.
/// One in a folder another account may write to is none.
pub fn journal(old: &Path) -> Option<Journal> {
    let at = old.join(JOURNAL);
    if !own_dir(old) || !std::fs::symlink_metadata(&at).ok()?.is_file() {
        return None;
    }
    serde_json::from_slice(&std::fs::read(at).ok()?).ok()
}

/// Whether no swap is left in `old` to undo: it has no journal at all. One
/// that cannot be read, or is not this user's alone, may be a swap's still.
pub fn nothing_to_undo(old: &Path) -> bool {
    std::fs::symlink_metadata(old.join(JOURNAL)).is_err_and(|err| err.kind() == std::io::ErrorKind::NotFound)
}

/// Whether the version in the app's folder is new and the one before still kept.
pub fn on_probation(old: &Path) -> bool {
    journal(old).is_some_and(|journal| journal.phase == Phase::Swapped)
}

fn said<T>(at: &Path, done: std::io::Result<T>) -> Result<T, String> {
    done.map_err(|err| format!("{}: {err}", at.display()))
}

/// Whether anything is at `path`, a link to nothing too.
fn there(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

/// Whether a name is a link: on Windows a junction and whatever else takes
/// who opens it elsewhere.
fn is_link(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    if crate::win_os::is_reparse_point(meta) {
        return true;
    }
    meta.file_type().is_symlink()
}

/// Whether `path` is a folder itself, no link to one.
pub fn real_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir() && !is_link(&meta))
}

/// Whether `path` is a folder itself that no other account may write to.
fn own_dir(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use pill_platform::storage::{OsStorage, PrivateStorage};
        if OsStorage.check_private(path).is_err() {
            return false;
        }
    }
    real_dir(path)
}

/// `path` as a folder of this user's alone, made when it is not there: a link
/// in its place, or another account's folder, is refused.
fn make_own_dir(path: &Path) -> Result<(), String> {
    crate::files_native::ensure_private_dir(path).ok().filter(|()| own_dir(path)).ok_or_else(|| format!("{} is not a folder of this user's alone", path.display()))
}

/// On the disk before the step it is about: the next start reads it.
fn write_journal(old: &Path, phase: Phase, version: &str, to: &str) -> Result<(), String> {
    let (at, part) = (old.join(JOURNAL), old.join("journal.part"));
    let bytes = serde_json::to_vec(&Journal { phase, version: version.to_owned(), to: to.to_owned() }).map_err(|err| err.to_string())?;
    // A new file each time, never one that is there, nor through a link.
    let written = crate::update::create_private(&part).and_then(|mut file| {
        std::io::Write::write_all(&mut file, &bytes)?;
        file.sync_all()
    });
    said(&part, written)?;
    said(&at, rename(&part, &at))
}

/// The files under `dir`, by their paths in it, and its folders, those within
/// others first. A link is one of the files: never looked behind.
fn under(dir: &Path) -> Result<(Vec<PathBuf>, Vec<PathBuf>), String> {
    fn walk(top: &Path, at: &Path, files: &mut Vec<PathBuf>, folders: &mut Vec<PathBuf>) -> Result<(), String> {
        let dir = top.join(at);
        for entry in said(&dir, std::fs::read_dir(&dir))? {
            let path = at.join(said(&dir, entry)?.file_name());
            if real_dir(&top.join(&path)) {
                walk(top, &path, files, folders)?;
                folders.push(path);
            } else {
                files.push(path);
            }
        }
        Ok(())
    }
    let (mut files, mut folders) = (Vec::new(), Vec::new());
    walk(dir, Path::new(""), &mut files, &mut folders)?;
    Ok((files, folders))
}

/// `std::fs::rename`, tried again for a few seconds: a virus scanner or the
/// indexer holds a file it has just seen for a moment.
pub(crate) fn rename(from: &Path, to: &Path) -> std::io::Result<()> {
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

/// Removes what is at `path`: a link itself, never what it leads to.
pub(crate) fn remove(path: &Path) -> std::io::Result<()> {
    let meta = std::fs::symlink_metadata(path)?;
    // Windows has links that are folders, which only `remove_dir` takes away.
    #[cfg(windows)]
    if is_link(&meta) {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_DIRECTORY;
        return if meta.file_attributes() & FILE_ATTRIBUTE_DIRECTORY != 0 { std::fs::remove_dir(path) } else { std::fs::remove_file(path) };
    }
    if meta.is_dir() {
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
    make_own_dir(bin)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let gone = (0u32..).map(|n| bin.join(format!("{n}-{name}"))).find(|at| !there(at)).expect("a free name");
    said(path, rename(path, &gone))?;
    let _ = remove(&gone);
    Ok(())
}

/// Removes what earlier swaps let go of, but what still runs; and an `old`
/// with no journal, which a swap that ended left some of. Never what is not
/// this user's alone, which no swap made.
pub fn sweep(target: &Path, old: &Path) {
    let bin = bin_of(target);
    if own_dir(old) && journal(old).is_none() {
        let _ = empty(old, &bin);
    }
    if own_dir(&bin) {
        for entry in std::fs::read_dir(&bin).into_iter().flatten().flatten() {
            let _ = remove(&entry.path());
        }
        let _ = std::fs::remove_dir(&bin);
    }
}

/// Lets go of `old`, its journal first: from then on nothing in it counts.
fn empty(old: &Path, bin: &Path) -> Result<(), String> {
    if !own_dir(old) {
        return Err(format!("{} is not a folder of this user's alone", old.display()));
    }
    match std::fs::remove_file(old.join(JOURNAL)) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => return Err(format!("{}: {err}", old.display())),
        _ => {}
    }
    let (files, folders) = under(old)?;
    for file in files {
        let at = old.join(file);
        if remove(&at).is_err() {
            discard(&at, bin)?;
        }
    }
    for folder in folders {
        let _ = std::fs::remove_dir(old.join(folder));
    }
    let _ = std::fs::remove_dir(old);
    let _ = std::fs::remove_dir(bin);
    Ok(())
}

/// Fails when a folder of the app's (`folders`, by their paths in it) that is
/// there is a link: what is in it is somewhere else, and not the installer's.
fn no_links(target: &Path, folders: impl IntoIterator<Item = PathBuf>) -> Result<(), String> {
    if there(target) && !real_dir(target) {
        return Err(format!("{} is a link", target.display()));
    }
    for folder in folders {
        let at = target.join(folder);
        if there(&at) && !real_dir(&at) {
            return Err(format!("{} is a link, or no folder", at.display()));
        }
    }
    Ok(())
}

/// Removes the folders of the app's that are left empty: one that holds a
/// file of the person's stays.
fn drop_folders(target: &Path, lists: &[&Shipped]) {
    for list in lists {
        for folder in list.folders() {
            let _ = std::fs::remove_dir(target.join(folder));
        }
    }
}

/// Puts the version `to` in the place of `version`, in `target`: the files of
/// the one there moved to `old`, then `install` run, which fills `target`.
/// It is in once every file on its own list is. Where any of it fails the
/// version before is put back, and why is said. Never while one is kept
/// already: it is the one to go back to.
pub fn swap(target: &Path, old: &Path, version: &str, to: &str, install: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    if journal(old).is_some() {
        return Err("an earlier update has not settled".into());
    }
    let mine = shipped::read(target)?;
    no_links(target, mine.folders())?;
    sweep(target, old);
    // Whatever is there still would be put back as this version's.
    if there(old) {
        return Err(format!("{} could not be cleared of what an earlier update left", old.display()));
    }
    // Asked before anything is moved: putting back needs it.
    if there(&bin_of(target)) && !own_dir(&bin_of(target)) {
        return Err(format!("{} is not a folder of this user's alone", bin_of(target).display()));
    }
    make_own_dir(old)?;
    let done = (|| {
        write_journal(old, Phase::Moving, version, to)?;
        let mut files: Vec<&Path> = mine.files.iter().map(|(file, _)| file.as_path()).collect();
        files.sort_by_key(|file| *file == Path::new(MAIN_PROGRAM));
        for file in files {
            let (from, kept) = (target.join(file), old.join(FILES).join(file));
            // One a virus scanner took, say: the new version brings its own.
            if there(&from) {
                let folder = kept.parent().expect("under old");
                said(folder, std::fs::create_dir_all(folder))?;
                said(&from, rename(&from, &kept))?;
            }
        }
        drop_folders(target, &[&mine]);
        // An installer a person stopped may have left its own.
        let part = target.join(shipped::PART);
        if there(&part) {
            discard(&part, &bin_of(target))?;
        }
        write_journal(old, Phase::Installing, version, to)?;
        install()?;
        let new = shipped::read(target).map_err(|why| format!("the installer put no version in place: {why}"))?;
        if new.version != to {
            return Err(format!("the installer put {} in place", new.version));
        }
        new.whole(target).map_err(|why| format!("the installer left some of it out: {why}"))?;
        write_journal(old, Phase::Swapped, version, to)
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
    let Some(Journal { phase, version, to }) = journal(old) else { return Ok(None) };
    let (bin, kept) = (bin_of(target), old.join(FILES));
    said(target, std::fs::create_dir_all(target))?;
    // The installer's own, as far as it came, and the names of the version
    // before: every file of that one is in `files/`, so what has them now is
    // the new one's.
    let lists: Vec<Shipped> = [shipped::read_as(target, shipped::PART), shipped::read(target), shipped::read(&kept)].into_iter().flatten().collect();
    let lists: Vec<&Shipped> = lists.iter().collect();
    // What is kept goes back by the folders it is in, whatever the lists say:
    // there may be none left to read.
    let (mut files, folders) = if there(&kept) { under(&kept)? } else { Default::default() };
    no_links(target, lists.iter().flat_map(|list| list.folders()).chain(folders))?;
    if phase != Phase::Moving {
        write_journal(old, Phase::Clearing, &version, &to)?;
        // The lists last: cut short, this is taken up again by them.
        let is_list = |file: &Path| file == Path::new(shipped::LIST) || file == Path::new(shipped::PART);
        let files = lists.iter().flat_map(|list| &list.files).map(|(file, _)| file.as_path()).filter(|file| !is_list(file));
        for file in files.chain([Path::new(shipped::LIST), Path::new(shipped::PART)]) {
            let at = target.join(file);
            if there(&at) {
                discard(&at, &bin)?;
            }
        }
        drop_folders(target, &lists);
        write_journal(old, Phase::Moving, &version, &to)?;
    }
    files.sort_by_key(|file| file != Path::new(MAIN_PROGRAM));
    for file in files {
        let (from, back) = (kept.join(&file), target.join(&file));
        let folder = back.parent().expect("under target");
        said(folder, std::fs::create_dir_all(folder))?;
        said(&from, rename(&from, &back))?;
    }
    empty(old, &bin)?;
    Ok(Some(version))
}

/// The new version came up: the one before is let go of.
pub fn keep(target: &Path, old: &Path) -> Result<(), String> {
    empty(old, &bin_of(target))
}

/// Where a swap stands, as the app starts or its helper does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Standing {
    /// There is none to finish.
    Settled,
    /// The new version is in, and is to prove itself.
    Probation,
    /// It was cut short, or the new version asked to be taken out: it is to
    /// be undone ([`restore`]).
    Unsettled,
}

/// Where the swap at `target` stands. What a person has installed there since
/// is theirs to keep, whichever version it is: once all of it is in, and it is
/// not the one the swap put there, the version kept is let go of. While files
/// move the swap's installer has not run, or what it put in is gone again: the
/// new version, whole there then, is a person's too. A new version whose
/// helper ended just after its installer goes on probation.
pub fn standing(target: &Path, old: &Path) -> Result<Standing, String> {
    let Some(Journal { phase, version, to }) = journal(old) else { return Ok(Standing::Settled) };
    let whole = shipped::read(target).ok().filter(|list| list.whole(target).is_ok()).map(|list| list.version);
    match whole {
        Some(there) if there != to || phase == Phase::Moving => {
            keep(target, old)?;
            Ok(Standing::Settled)
        }
        Some(_) if phase == Phase::Installing => {
            write_journal(old, Phase::Swapped, &version, &to)?;
            Ok(Standing::Probation)
        }
        _ if phase == Phase::Swapped && !put_back_asked(old) => Ok(Standing::Probation),
        _ => Ok(Standing::Unsettled),
    }
}

/// The new version did not come up: it is to be taken out once it has ended.
pub fn ask_put_back(old: &Path) -> Result<(), String> {
    if !own_dir(old) {
        return Err(format!("{} is not a folder of this user's alone", old.display()));
    }
    let at = old.join(PUT_BACK);
    said(&at, crate::update::create_private(&at).map(drop))
}

pub fn put_back_asked(old: &Path) -> bool {
    on_probation(old) && there(&old.join(PUT_BACK))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    /// What is in the folder and is not the installer's: the command line's,
    /// which shares it, and programs and files a person had there before,
    /// beside Pill's and within its own folders.
    const THEIRS: [(&str, &str); 9] = [
        ("bin/pill.exe", "cli"),
        ("share/pill/app/index.html", "cli"),
        ("manifest_seq", "7"),
        ("ffmpeg.exe", "theirs"),
        ("helper.dll", "theirs"),
        ("plugins/theirs.txt", "theirs"),
        ("app/theirs.txt", "theirs"),
        ("app/assets/theirs/deep.js", "theirs"),
        ("notices/theirs/LICENSE", "theirs"),
    ];

    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Scratch {
            let dir = std::env::temp_dir().join(format!("pill-swap-dir-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let scratch = Scratch(dir);
            lay(&scratch.target(), "1", "old-only.dll");
            for (file, text) in THEIRS {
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
            swap(&self.target(), &self.old(), "1", "2", install)
        }
        /// Swapped for version 2, on probation.
        fn swapped(name: &str) -> Scratch {
            let s = Scratch::new(name);
            s.swap(|| {
                lay(&s.target(), "2", "new-only.dll");
                Ok(())
            })
            .unwrap();
            s
        }
        /// Every one of [`THEIRS`], as it was.
        fn theirs_stay(&self) {
            for (file, text) in THEIRS {
                assert_eq!(std::fs::read_to_string(self.target().join(file)).ok().as_deref(), Some(text), "{file}");
            }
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
            let beside: Vec<_> = std::fs::read_dir(&self.0).unwrap().flatten().map(|entry| entry.file_name()).collect();
            assert_eq!(beside.len(), 1, "{beside:?}");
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
    fn named(version: &str, only: &str) -> Vec<String> {
        let mut all: Vec<String> = ["Pill.exe", "pill-hub.exe", "pill-node.exe", "pill-watchdog.exe", "uninstall.exe", "krun.dll", "app/index.html", "plugins/linq/pill-plugin.json", "notices/LICENSE", only].map(Into::into).into();
        all.push(format!("app/assets/{version}.js"));
        all
    }

    /// Puts them in `target`, the list among them.
    fn lay(target: &Path, version: &str, only: &str) {
        let mut files = serde_json::Map::new();
        for file in named(version, only) {
            put(&target.join(&file), version);
            // As the build does: the uninstaller's size is not known.
            files.insert(file.clone(), if file == "uninstall.exe" { serde_json::Value::Null } else { version.len().into() });
        }
        files.insert(shipped::LIST.into(), serde_json::Value::Null);
        put(&target.join(shipped::LIST), &serde_json::json!({ "version": version, "files": files }).to_string());
    }

    #[test]
    fn a_new_version_goes_in_whole_and_the_one_before_goes_once_it_came_up() {
        let s = Scratch::new("in");
        s.swap(|| {
            for file in named("1", "old-only.dll") {
                assert!(!s.target().join(&file).exists(), "the installer finds none of the version before: {file}");
            }
            assert!(!s.target().join("plugins/linq").exists(), "nor a folder left empty");
            lay(&s.target(), "2", "new-only.dll");
            Ok(())
        })
        .unwrap();
        let now = s.holds();
        assert_eq!((now["Pill.exe"].as_str(), now["app/index.html"].as_str(), now["new-only.dll"].as_str()), ("2", "2", "2"));
        assert!(!now.contains_key("old-only.dll") && !now.contains_key("app/assets/1.js"), "nothing of the version before is mixed in: {now:?}");
        s.theirs_stay();
        assert!(on_probation(&s.old()));
        assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Probation);
        assert_eq!(s.swap(|| panic!("never over the one to go back to")).unwrap_err(), "an earlier update has not settled");
        keep(&s.target(), &s.old()).unwrap();
        assert!(!on_probation(&s.old()));
        assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Settled);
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
        // What the command line, or the person, put there meanwhile stays.
        put(&s.target().join("manifest_seq"), "8");
        put(&s.target().join("app/later.txt"), "theirs");
        assert!(!put_back_asked(&s.old()));
        ask_put_back(&s.old()).unwrap();
        ask_put_back(&s.old()).unwrap();
        assert!(put_back_asked(&s.old()));
        assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Unsettled);
        assert_eq!(restore(&s.target(), &s.old()).unwrap().as_deref(), Some("1"));
        let mut want = before;
        want.insert("manifest_seq".into(), "8".into());
        want.insert("app/later.txt".into(), "theirs".into());
        assert_eq!(s.holds(), want);
        s.nothing_left_beside();
        assert_eq!(restore(&s.target(), &s.old()).unwrap(), None, "nothing to undo");
    }

    /// NSIS, silent, leaves out a file it cannot write and ends with 0: every file on the new version's list is looked for.
    #[test]
    fn an_installer_that_fails_or_leaves_anything_out_changes_nothing() {
        let s = Scratch::new("fails");
        let before = s.holds();
        let tried = |install: &dyn Fn() -> Result<(), String>, why: &str| {
            assert_eq!(s.swap(install).unwrap_err(), why);
            assert_eq!(s.holds(), before, "{why}");
            s.nothing_left_beside();
        };
        let all = || lay(&s.target(), "2", "new-only.dll");
        // Cut off with its first list and a few files written.
        let some = || {
            all();
            std::fs::rename(s.target().join(shipped::LIST), s.target().join(shipped::PART)).unwrap();
            std::fs::remove_file(s.target().join("pill-hub.exe")).unwrap();
        };
        tried(
            &|| {
                some();
                Err("it ended with 2".into())
            },
            "it ended with 2",
        );
        for file in named("2", "new-only.dll") {
            let name = PathBuf::from_iter(file.split('/'));
            tried(
                &|| {
                    all();
                    std::fs::remove_file(s.target().join(&file)).unwrap();
                    Ok(())
                },
                &format!("the installer left some of it out: no {}", name.display()),
            );
        }
        tried(
            &|| {
                all();
                put(&s.target().join("krun.dll"), "half of it");
                Ok(())
            },
            "the installer left some of it out: krun.dll of 10 bytes, not 1",
        );
        tried(
            &|| {
                lay(&s.target(), "3", "new-only.dll");
                Ok(())
            },
            "the installer put 3 in place",
        );
        assert!(s.swap(|| Ok(())).unwrap_err().starts_with("the installer put no version in place"));
        assert_eq!(s.holds(), before);
        s.nothing_left_beside();
    }

    /// Cut short after any number of its steps, by the end of Windows' session, a swap is undone at the next start; and
    /// so is one whose undoing was cut short.
    #[test]
    fn a_swap_cut_short_anywhere_is_undone() {
        let names = |version: &str, only: &str| -> Vec<String> { named(version, only).into_iter().chain([shipped::LIST.to_owned()]).collect() };
        let count = names("1", "old-only.dll").len();
        for moved in 0..=count {
            let s = Scratch::new("cut-moving");
            let before = s.holds();
            make_own_dir(&s.old()).unwrap();
            write_journal(&s.old(), Phase::Moving, "1", "2").unwrap();
            for file in names("1", "old-only.dll").iter().take(moved) {
                let kept = s.old().join(FILES).join(file);
                std::fs::create_dir_all(kept.parent().unwrap()).unwrap();
                std::fs::rename(s.target().join(file), kept).unwrap();
            }
            // None moved: the version before is whole, and there is nothing to undo.
            let want = if moved == 0 { Standing::Settled } else { Standing::Unsettled };
            assert_eq!(standing(&s.target(), &s.old()).unwrap(), want, "{moved} moved");
            restore(&s.target(), &s.old()).unwrap();
            assert_eq!(s.holds(), before, "cut short with {moved} moved");
            s.nothing_left_beside();
        }
        let count = names("2", "new-only.dll").len();
        for (cleared, list) in (0..=count).flat_map(|n| [(n, shipped::LIST), (n, shipped::PART)]) {
            let s = Scratch::new("cut-clearing");
            let before = s.holds();
            s.swap(|| {
                lay(&s.target(), "2", "new-only.dll");
                Ok(())
            })
            .unwrap();
            write_journal(&s.old(), Phase::Clearing, "1", "2").unwrap();
            for file in names("2", "new-only.dll").iter().take(cleared) {
                std::fs::remove_file(s.target().join(file)).unwrap();
            }
            if cleared < count {
                std::fs::rename(s.target().join(shipped::LIST), s.target().join(list)).unwrap();
            }
            assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Unsettled);
            restore(&s.target(), &s.old()).unwrap();
            assert_eq!(s.holds(), before, "cut short with {cleared} taken out");
            s.nothing_left_beside();
        }
    }

    /// The helper ended while the installer ran, or just after: what is in place decides.
    #[test]
    fn an_installation_cut_short_is_judged_by_what_is_in_place() {
        // The new version, whole: on probation, as if the helper had said so.
        let s = Scratch::swapped("cut-installed");
        write_journal(&s.old(), Phase::Installing, "1", "2").unwrap();
        assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Probation);
        assert!(on_probation(&s.old()));
        // Not whole: undone.
        let s = Scratch::swapped("cut-installing");
        write_journal(&s.old(), Phase::Installing, "1", "2").unwrap();
        std::fs::remove_file(s.target().join("krun.dll")).unwrap();
        assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Unsettled);
        // Nothing of either in place: the version before comes back.
        std::fs::remove_dir_all(s.target()).unwrap();
        assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Unsettled);
        assert_eq!(restore(&s.target(), &s.old()).unwrap().as_deref(), Some("1"));
        assert_eq!(std::fs::read_to_string(s.target().join("Pill.exe")).unwrap(), "1");
    }

    /// A person who installs a version by hand over a swap that was cut short keeps it, newer or older than the ones it was
    /// between, and it is never put back to the one before.
    #[test]
    fn a_version_installed_by_hand_since_is_kept() {
        for phase in [Phase::Moving, Phase::Installing, Phase::Swapped, Phase::Clearing] {
            // The version that was going in is the likeliest of all; in any other phase the swap may have put it there.
            let to = (phase == Phase::Moving).then_some(("2", false));
            for (version, asked) in [("3", false), ("3", true), ("0.9", false), ("1", false)].into_iter().chain(to) {
                let s = Scratch::swapped("by-hand");
                if asked {
                    ask_put_back(&s.old()).unwrap();
                }
                write_journal(&s.old(), phase, "1", "2").unwrap();
                lay(&s.target(), version, "by-hand.dll");
                let now = s.holds();
                assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Settled, "{phase:?} {version}");
                assert_eq!(restore(&s.target(), &s.old()).unwrap(), None);
                assert_eq!(s.holds(), now, "{phase:?} {version}");
                s.nothing_left_beside();
            }
        }
    }

    /// The same, with only some of the version before moved out: none of it goes back over the one put in by hand.
    #[test]
    fn the_new_version_installed_by_hand_over_half_a_move_is_never_mixed_with_the_one_before() {
        let names: Vec<String> = named("1", "old-only.dll").into_iter().chain([shipped::LIST.to_owned()]).collect();
        for moved in 0..=names.len() {
            let s = Scratch::new("by-hand-half");
            make_own_dir(&s.old()).unwrap();
            write_journal(&s.old(), Phase::Moving, "1", "2").unwrap();
            for file in names.iter().take(moved) {
                let kept = s.old().join(FILES).join(file);
                std::fs::create_dir_all(kept.parent().unwrap()).unwrap();
                std::fs::rename(s.target().join(file), kept).unwrap();
            }
            lay(&s.target(), "2", "new-only.dll");
            let now = s.holds();
            assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Settled, "{moved} moved");
            assert_eq!(restore(&s.target(), &s.old()).unwrap(), None);
            assert_eq!(s.holds(), now, "{moved} moved");
            s.nothing_left_beside();
        }
    }

    /// What the helper is named in `RunOnce` for (`win_swap`): from a swap's first step until it is settled, and no longer.
    #[test]
    fn there_is_something_to_undo_for_as_long_as_a_swap_has_not_settled() {
        let s = Scratch::new("to-undo");
        assert!(nothing_to_undo(&s.old()), "no swap was made");
        s.swap(|| {
            assert!(!nothing_to_undo(&s.old()), "while the installer runs");
            lay(&s.target(), "2", "new-only.dll");
            Ok(())
        })
        .unwrap();
        for phase in [Phase::Moving, Phase::Installing, Phase::Swapped, Phase::Clearing] {
            write_journal(&s.old(), phase, "1", "2").unwrap();
            assert!(!nothing_to_undo(&s.old()), "{phase:?}");
        }
        assert_eq!(restore(&s.target(), &s.old()).unwrap().as_deref(), Some("1"));
        assert!(nothing_to_undo(&s.old()), "undone");
        // Cut short, then settled by a version a person installs over it: a clean start.
        make_own_dir(&s.old()).unwrap();
        write_journal(&s.old(), Phase::Moving, "1", "2").unwrap();
        assert!(!nothing_to_undo(&s.old()));
        lay(&s.target(), "2", "new-only.dll");
        assert_eq!(standing(&s.target(), &s.old()).unwrap(), Standing::Settled);
        assert!(nothing_to_undo(&s.old()), "settled by hand");
        // One that cannot be read may be a swap's still.
        put(&s.old().join(JOURNAL), "cut sho");
        assert!(journal(&s.old()).is_none() && !nothing_to_undo(&s.old()));
    }

    #[test]
    fn what_a_swap_left_behind_is_swept_and_never_one_that_counts() {
        let s = Scratch::new("sweep");
        for dir in [s.old(), bin_of(&s.target())] {
            make_own_dir(&dir).unwrap();
        }
        put(&s.old().join(FILES).join("pill-gateway.exe"), "it ran still");
        put(&s.old().join(FILES).join("app/assets/1.js"), "and this");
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

    /// Makes `link` lead to the folder `to`.
    fn link_dir(to: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(to, link).unwrap();
        #[cfg(windows)]
        crate::win_os::make_junction(link, to);
    }

    /// A folder elsewhere, that a link planted in the place of one of Pill's leads to: nothing in it is moved or removed.
    #[test]
    fn a_link_in_the_place_of_a_folder_is_never_followed() {
        let elsewhere = |s: &Scratch| {
            let dir = std::env::temp_dir().join(format!("{}-elsewhere", s.0.file_name().unwrap().to_string_lossy()));
            let _ = std::fs::remove_dir_all(&dir);
            for file in ["journal.json", "files/Pill.exe", "index.html", "keep.txt"] {
                put(&dir.join(file), "elsewhere");
            }
            Scratch(dir)
        };
        let whole = |dir: &Scratch| ["journal.json", "files/Pill.exe", "index.html", "keep.txt"].iter().all(|file| std::fs::read_to_string(dir.0.join(file)).ok().as_deref() == Some("elsewhere"));
        type Place = fn(&Scratch) -> PathBuf;
        let places: [(&str, Place); 3] = [("old", |s| s.old()), ("bin", |s| bin_of(&s.target())), ("app", |s| s.target().join("app"))];
        for (what, place) in places {
            let s = Scratch::new(&format!("link-{what}"));
            let other = elsewhere(&s);
            if what == "app" {
                std::fs::remove_dir_all(place(&s)).unwrap();
            }
            link_dir(&other.0, &place(&s));
            let before = s.holds();
            sweep(&s.target(), &s.old());
            assert_eq!(journal(&s.old()), None);
            let swapped = s.swap(|| {
                lay(&s.target(), "2", "new-only.dll");
                Err("stopped".into())
            });
            assert!(swapped.is_err(), "{what}");
            assert!(whole(&other), "{what}: what the link leads to is as it was");
            assert!(std::fs::symlink_metadata(place(&s)).unwrap().file_type().is_symlink(), "{what}: and the link");
            assert_eq!(s.holds(), before, "{what}: refused before anything is moved");
            assert!(standing(&s.target(), &s.old()).is_ok());
            remove(&place(&s)).unwrap();
            assert!(whole(&other), "{what}: a link is removed itself");
        }
        // Nor as the version before goes back, with no list left on either side to name its folders.
        let s = Scratch::swapped("link-restore");
        let other = elsewhere(&s);
        for list in [s.target().join(shipped::LIST), s.old().join(FILES).join(shipped::LIST)] {
            std::fs::remove_file(list).unwrap();
        }
        std::fs::remove_dir_all(s.target().join("app")).unwrap();
        link_dir(&other.0, &s.target().join("app"));
        assert!(restore(&s.target(), &s.old()).unwrap_err().contains("is a link"));
        assert!(whole(&other) && !other.0.join("assets").exists(), "nothing is put where the link leads");
        assert!(s.old().join(FILES).join("app/index.html").exists() && journal(&s.old()).is_some(), "and all of it is kept");
        remove(&s.target().join("app")).unwrap();
        // One within what is let go of goes itself.
        let s = Scratch::swapped("link-within");
        let other = elsewhere(&s);
        link_dir(&other.0, &s.old().join(FILES).join("planted"));
        keep(&s.target(), &s.old()).unwrap();
        assert!(whole(&other));
        s.nothing_left_beside();
    }

    /// Every file the bundle's configuration puts beside the program is one a list may name.
    #[test]
    fn the_program_is_named_as_the_bundle_names_it() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
        assert_eq!(format!("{}.exe", conf["mainBinaryName"].as_str().unwrap()), MAIN_PROGRAM);
    }

    /// A program that still runs can be moved out of the way, not removed: the swap goes on around it, and it goes later.
    #[cfg(windows)]
    #[test]
    fn a_program_that_still_runs_is_moved_out_of_the_way() {
        let s = Scratch::new("runs");
        let gateway = s.target().join("pill-gateway.exe");
        lay(&s.target(), "1", "pill-gateway.exe");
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
