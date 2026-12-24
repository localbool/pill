//! Adversarial NTFS tests for the Windows sealed walker (W1c,
//! `sealed_root::at`): built on Linux with `cargo xwin test --no-run
//! --target x86_64-pc-windows-msvc -p pill-platform`, run on a real Windows
//! machine as an ordinary user. `sealed_root::capability()` is `Available`
//! on Windows on the strength of these passing there (live run #4); a
//! change to the walker is held to them again.
//!
//! Junctions are made with `mklink /J` (no privilege needed). Symbolic links
//! need Developer Mode or the "Create symbolic links" right: where they
//! cannot be made, the tests that need one say so on stderr
//! (`SKIPPED (no symlink privilege)`) and check the rest.
#![cfg(windows)]

use std::ffi::OsStr;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use pill_platform::sealed_root::{self, at, FileIdentity, OsSealedRoot, SealedRoot};

/// A test's own folder, taken away whole when the test ends (by its
/// verbatim `\\?\` path, so a `dot.` or `space ` name Win32 cannot delete
/// goes too): nothing is left in `%TEMP%`.
struct Scratch(PathBuf);

impl std::ops::Deref for Scratch {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A folder of its own for each test, as it really is (`\\?\C:\…`).
fn scratch(name: &str) -> Scratch {
    let dir = std::env::temp_dir().join(format!("pill-ntfs-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    Scratch(std::fs::canonicalize(dir).unwrap())
}

/// `path` without its verbatim prefix, for `cmd`.
fn plain(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
}

/// `link` made a directory junction to `target` (`mklink /J`).
fn junction(link: &Path, target: &Path) {
    assert!(try_junction(link, target), "mklink /J {} {}", link.display(), target.display());
}

fn try_junction(link: &Path, target: &Path) -> bool {
    Command::new("cmd").args(["/C", "mklink", "/J"]).arg(plain(link)).arg(plain(target)).output().is_ok_and(|out| out.status.success())
}

/// `link` made a symbolic link to the file `target`; false (and said)
/// where this user may not make one.
fn symlink_file(target: &Path, link: &Path) -> bool {
    match std::os::windows::fs::symlink_file(target, link) {
        Ok(()) => true,
        Err(err) if err.raw_os_error() == Some(1314) => {
            eprintln!("SKIPPED (no symlink privilege): {}", link.display());
            false
        }
        Err(err) => panic!("symlink {}: {err}", link.display()),
    }
}

fn symlink_dir(target: &Path, link: &Path) -> bool {
    match std::os::windows::fs::symlink_dir(target, link) {
        Ok(()) => true,
        Err(err) if err.raw_os_error() == Some(1314) => {
            eprintln!("SKIPPED (no symlink privilege): {}", link.display());
            false
        }
        Err(err) => panic!("symlink {}: {err}", link.display()),
    }
}

fn read_all(mut file: std::fs::File) -> String {
    let mut text = String::new();
    file.read_to_string(&mut text).unwrap();
    text
}

fn os(name: &str) -> &OsStr {
    OsStr::new(name)
}

#[test]
fn the_ceiling_is_open_once_these_passed_live() {
    let cap = sealed_root::capability();
    assert!(cap.is_available(), "{cap:?}");
    assert!(pill_platform::require(pill_platform::Seam::SealedRoot, &cap).is_ok());
}

#[test]
fn a_junction_is_seen_as_a_link_and_never_entered() {
    let dir = scratch("junction");
    let outside = dir.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("secret.txt"), b"outside").unwrap();
    let root = dir.join("root");
    std::fs::create_dir_all(&root).unwrap();
    junction(&root.join("j"), &outside);
    let held = at::open_root(&root).unwrap();
    assert_eq!(at::stat(&held, os("j")).unwrap().kind, at::Kind::Link);
    let err = at::open_dir(&held, os("j")).unwrap_err();
    assert!(sealed_root::is_link_or_not_dir(&err), "{err:?}");
    assert!(at::open_under(&held, Path::new("j"), false).is_err());
    // A full path through it: refused part by part.
    let err = at::open_root(&root.join("j")).unwrap_err();
    assert!(sealed_root::is_link_or_not_dir(&err), "{err:?}");
    let sealed = OsSealedRoot::open(&root).unwrap();
    assert!(sealed.open_read(Path::new(r"j\secret.txt")).is_err());
    // Opened by name, never followed either.
    assert!(sealed_root::open_no_follow(std::fs::OpenOptions::new().read(true), &root.join("j"), false).is_err());
}

#[test]
fn taking_a_junction_away_never_touches_where_it_leads() {
    let dir = scratch("remove-junction");
    let outside = dir.join("outside");
    std::fs::create_dir_all(outside.join("deep")).unwrap();
    std::fs::write(outside.join("deep").join("keep.txt"), b"keep").unwrap();
    let root = dir.join("root");
    std::fs::create_dir_all(root.join("tree")).unwrap();
    std::fs::write(root.join("tree").join("mine.txt"), b"mine").unwrap();
    junction(&root.join("tree").join("j"), &outside);
    let held = at::open_root(&root).unwrap();
    at::remove_all(&held, os("tree"), 8).unwrap();
    assert!(!root.join("tree").exists());
    assert_eq!(std::fs::read_to_string(outside.join("deep").join("keep.txt")).unwrap(), "keep");
    // A junction alone, taken away as a name.
    junction(&root.join("j2"), &outside);
    at::remove_file(&held, os("j2")).unwrap();
    assert!(outside.join("deep").join("keep.txt").exists());
    // remove_dir on a junction fails: it is no folder of its own.
    junction(&root.join("j3"), &outside);
    assert!(at::remove_dir(&held, os("j3")).is_err());
    assert!(outside.join("deep").exists());
}

#[test]
fn a_symbolic_link_file_or_folder_is_seen_as_a_link_and_never_opened() {
    let dir = scratch("symlink");
    let outside = dir.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("secret.txt"), b"outside").unwrap();
    let root = dir.join("root");
    std::fs::create_dir_all(&root).unwrap();
    if !symlink_file(&outside.join("secret.txt"), &root.join("f")) || !symlink_dir(&outside, &root.join("d")) {
        return;
    }
    let held = at::open_root(&root).unwrap();
    assert_eq!(at::stat(&held, os("f")).unwrap().kind, at::Kind::Link);
    assert_eq!(at::stat(&held, os("d")).unwrap().kind, at::Kind::Link);
    assert!(sealed_root::is_link_or_not_dir(&at::open_file(&held, os("f"), at::OpenFile::read()).unwrap_err()));
    assert!(at::open_file(&held, os("f"), at::OpenFile::write()).is_err());
    assert!(at::open_dir(&held, os("d")).is_err());
    assert!(sealed_root::open_no_follow(std::fs::OpenOptions::new().read(true), &root.join("f"), false).is_err());
    assert_eq!(FileIdentity::of_path_unless_link(&root.join("f")).unwrap(), None);
    // Taken away itself, its target kept.
    at::remove_file(&held, os("f")).unwrap();
    assert!(outside.join("secret.txt").exists());
}

#[test]
fn alternate_data_streams_dos_devices_and_trimmed_names_are_never_opened() {
    let dir = scratch("names");
    std::fs::write(dir.join("f.txt"), b"main").unwrap();
    std::fs::write(dir.join("f.txt:hidden"), b"stream").unwrap();
    // A name Windows would trim, made through the verbatim form.
    std::fs::write(dir.join("dot."), b"dot").unwrap();
    assert!(dir.join("dot.").exists(), "the verbatim form makes a name with a trailing dot");
    let held = at::open_root(&dir).unwrap();
    for name in ["f.txt:hidden", "f.txt::$DATA", "f.txt:hidden:$DATA", "CON", "con.txt", "NUL", "aux.log", "COM1", "LPT9.txt", "CONIN$", "dot.", "f.txt ", "a\\b", "..", "."] {
        assert!(at::open_file(&held, os(name), at::OpenFile::read()).is_err(), "{name}");
        assert!(at::stat(&held, os(name)).is_err(), "{name}");
        assert!(at::open_file(&held, os(name), at::OpenFile::create_new(0o600)).is_err(), "{name}");
        assert!(at::make_dir(&held, os(name), 0o755).is_err(), "{name}");
    }
    assert_eq!(read_all(at::open_file(&held, os("f.txt"), at::OpenFile::read()).unwrap()), "main");
    // Full paths with the same in them.
    for bad in [r"f.txt:hidden", r"CON", r"nul.txt", r"f.txt."] {
        assert!(at::open_root(&dir.join(bad)).is_err(), "{bad}");
    }
}

#[test]
fn unc_device_and_namespace_paths_are_refused() {
    let dir = scratch("unc");
    let plain = plain(&dir);
    let rest = plain.get(3..).unwrap_or_default();
    for bad in [
        format!(r"\\localhost\C$\{rest}"),
        format!(r"\\?\UNC\localhost\C$\{rest}"),
        format!(r"\\.\{plain}"),
        format!(r"\??\{plain}"),
        r"\\.\PhysicalDrive0".to_owned(),
        r"\\?\GLOBALROOT\Device\HarddiskVolume1".to_owned(),
        r"\\.\pipe\pill-ntfs".to_owned(),
        format!(r"C:{rest}"),
        format!(r"\{rest}"),
    ] {
        assert!(at::open_root(Path::new(&bad)).is_err(), "{bad}");
        assert!(OsSealedRoot::open(Path::new(&bad)).is_err(), "{bad}");
    }
}

#[test]
fn a_hard_link_has_the_files_identity_and_another_file_does_not() {
    let dir = scratch("identity");
    std::fs::write(dir.join("a"), b"a").unwrap();
    std::fs::write(dir.join("b"), b"b").unwrap();
    std::fs::hard_link(dir.join("a"), dir.join("a-link")).unwrap();
    let a = FileIdentity::of(&std::fs::File::open(dir.join("a")).unwrap()).unwrap();
    let b = FileIdentity::of_path(&dir.join("b")).unwrap();
    assert_ne!(a, b);
    assert_eq!(FileIdentity::of_path(&dir.join("a-link")).unwrap(), a);
    assert_eq!(FileIdentity::of_path_unless_link(&dir.join("a-link")).unwrap(), Some(a));
    let held = at::open_root(&dir).unwrap();
    let now = at::stat(&held, os("a-link")).unwrap();
    assert_eq!(now.identity, a);
    assert_eq!(now.id, a.compact());
    assert_eq!(now.links, 2);
    assert_ne!(a.volume, 0);
    // The same folder by another name (a junction): one identity once
    // followed, none when not.
    junction(&dir.join("again"), &dir);
    match FileIdentity::of_path(&dir.join("again")) {
        Ok(followed) => assert_eq!(followed, FileIdentity::of_path(&dir).unwrap()),
        // Windows 11 26H2's RedirectionGuard: a junction a standard user
        // made is not traversed (ERROR_UNTRUSTED_MOUNT_POINT). Refused,
        // never a wrong identity.
        Err(err) => assert_eq!(err.raw_os_error(), Some(448), "{err}"),
    }
    // Not followed, it is a link either way: no identity, and no error.
    assert_eq!(FileIdentity::of_path_unless_link(&dir.join("again")).unwrap(), None);
}

#[test]
fn the_walker_makes_reads_writes_lists_moves_and_removes_relative_to_its_folder() {
    let dir = scratch("ops");
    let held = at::open_root(&dir).unwrap();
    at::make_dir(&held, os("sub"), 0o755).unwrap();
    assert_eq!(at::make_dir(&held, os("sub"), 0o755).unwrap_err().kind(), std::io::ErrorKind::AlreadyExists);
    let sub = at::open_under(&held, Path::new(r"sub\deeper\deepest"), true).unwrap();
    let mut file = at::open_file(&sub, os("new.txt"), at::OpenFile::create_new(0o600)).unwrap();
    file.write_all(b"body").unwrap();
    drop(file);
    assert_eq!(at::open_file(&sub, os("new.txt"), at::OpenFile::create_new(0o600)).unwrap_err().kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(read_all(at::open_file(&sub, os("new.txt"), at::OpenFile::read()).unwrap()), "body");
    let mut names = at::names(&sub).unwrap();
    names.sort();
    assert_eq!(names, vec![OsStr::new("new.txt").to_owned()]);
    // Listing twice from the same handle starts over each time.
    assert_eq!(at::names(&sub).unwrap().len(), 1);
    let now = at::fstat(&sub).unwrap();
    assert_eq!(now.kind, at::Kind::Dir);
    // Moved between folders, each held, replacing what is there.
    std::fs::write(dir.join("target.txt"), b"old").unwrap();
    at::rename_between(&sub, os("new.txt"), &held, os("target.txt")).unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("target.txt")).unwrap(), "body");
    // A folder with something in it is not taken away whole by remove_dir.
    let err = at::remove_dir(&held, os("sub")).unwrap_err();
    assert!(sealed_root::is_not_empty(&err), "{err:?}");
    assert_eq!(at::remove_file(&held, os("sub")).unwrap_err().kind(), std::io::ErrorKind::IsADirectory);
    // A folder's permissions through its handle (the node's `own_dir_at`):
    // nothing to set on Windows, and no error.
    at::chmod(&sub, 0o700).unwrap();
    at::chmod(&held, 0o755).unwrap();
    // Windows takes no folder away while a handle to it is open.
    drop(sub);
    at::remove_all(&held, os("sub"), 8).unwrap();
    assert!(!dir.join("sub").exists());
    assert!(at::remove_all(&held, os("sub"), 8).is_ok());
    // Read-only by the owner's write bit, and back; taken away either way.
    let file = at::open_file(&held, os("target.txt"), at::OpenFile::write()).unwrap();
    sealed_root::set_mode(&file, 0o444).unwrap();
    assert!(std::fs::metadata(dir.join("target.txt")).unwrap().permissions().readonly());
    assert_eq!(at::stat(&held, os("target.txt")).unwrap().mode, 0o444);
    assert!(!sealed_root::may_write(&dir.join("target.txt")));
    sealed_root::set_mode(&file, 0o644).unwrap();
    assert!(sealed_root::may_write(&dir.join("target.txt")));
    at::chmod(&file, 0o444).unwrap();
    drop(file);
    at::remove_file(&held, os("target.txt")).unwrap();
    assert!(!dir.join("target.txt").exists());
    assert!(sealed_root::may_write(&dir));
    sealed_root::sync_dir(&dir).unwrap();
}

/// P2-1: a one-letter name is renamed onto (the rename structure is never
/// shorter than itself), and LIVE-3: a read-only file and a folder that
/// held one are taken away.
#[test]
fn one_letter_names_and_read_only_files_are_moved_and_taken_away() {
    let dir = scratch("short");
    let held = at::open_root(&dir).unwrap();
    std::fs::write(dir.join("long-name.txt"), b"x").unwrap();
    at::rename(&held, os("long-name.txt"), os("a")).unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("a")).unwrap(), "x");
    at::rename(&held, os("a"), os("bc")).unwrap();
    at::rename(&held, os("bc"), os("R")).unwrap();
    assert!(dir.join("R").exists() && !dir.join("a").exists());
    at::make_dir(&held, os("d"), 0o755).unwrap();
    let inner = at::open_dir(&held, os("d")).unwrap();
    let file = at::open_file(&inner, os("x"), at::OpenFile::create_new(0o444)).unwrap();
    sealed_root::set_mode(&file, 0o444).unwrap();
    drop(file);
    drop(inner);
    assert!(std::fs::metadata(dir.join("d").join("x")).unwrap().permissions().readonly());
    at::remove_all(&held, os("d"), 4).unwrap();
    assert!(!dir.join("d").exists());
    let file = at::open_file(&held, os("R"), at::OpenFile::write()).unwrap();
    sealed_root::set_mode(&file, 0o444).unwrap();
    drop(file);
    at::remove_file(&held, os("R")).unwrap();
    assert!(!dir.join("R").exists());
}

#[test]
fn no_link_is_made_or_read() {
    let dir = scratch("nolinks");
    let held = at::open_root(&dir).unwrap();
    assert_eq!(at::symlink(Path::new(r"C:\Windows"), &held, os("l")).unwrap_err().kind(), std::io::ErrorKind::Unsupported);
    assert!(!dir.join("l").exists());
    assert!(at::read_link(&held, os("l")).is_err());
}

#[test]
fn an_app_execution_alias_is_a_link() {
    let Some(local) = std::env::var_os("LOCALAPPDATA") else { return };
    let apps = Path::new(&local).join("Microsoft").join("WindowsApps");
    let Ok(entries) = std::fs::read_dir(&apps) else {
        eprintln!("SKIPPED (no WindowsApps folder)");
        return;
    };
    let Some(alias) = entries.filter_map(Result::ok).map(|entry| entry.file_name()).find(|name| name.to_string_lossy().to_lowercase().ends_with(".exe")) else {
        eprintln!("SKIPPED (no App Execution alias)");
        return;
    };
    let held = at::open_root(&std::fs::canonicalize(&apps).unwrap()).unwrap();
    assert_eq!(at::stat(&held, &alias).unwrap().kind, at::Kind::Link, "{alias:?}");
    assert!(at::open_file(&held, &alias, at::OpenFile::read()).is_err());
    assert!(sealed_root::open_no_follow(std::fs::OpenOptions::new().read(true), &apps.join(&alias), false).is_err());
}

/// A folder on the way swapped for a junction to elsewhere, again and
/// again, while it is read through the walker: every read is the inside
/// file or fails, never the outside one.
#[test]
fn a_folder_swapped_for_a_junction_mid_walk_never_leads_out() {
    let dir = scratch("race");
    let outside = dir.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("f.txt"), b"outside").unwrap();
    let root = dir.join("root");
    std::fs::create_dir_all(root.join("a")).unwrap();
    std::fs::write(root.join("a").join("f.txt"), b"inside").unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let swapper = {
        let (root, outside, stop) = (root.clone(), outside.clone(), stop.clone());
        std::thread::spawn(move || {
            let mut swaps = 0u32;
            while !stop.load(Ordering::Relaxed) {
                if std::fs::rename(root.join("a"), root.join("a-real")).is_ok() {
                    try_junction(&root.join("a"), &outside);
                    std::thread::yield_now();
                    let _ = std::fs::remove_dir(root.join("a"));
                    let _ = std::fs::rename(root.join("a-real"), root.join("a"));
                    swaps += 1;
                }
            }
            swaps
        })
    };
    let sealed = OsSealedRoot::open(&root).unwrap();
    let (mut inside, mut refused) = (0u32, 0u32);
    let started = std::time::Instant::now();
    while started.elapsed() < std::time::Duration::from_secs(4) {
        match sealed.open_read(Path::new(r"a\f.txt")) {
            Ok(file) => {
                assert_eq!(read_all(file), "inside", "a read led out through a junction");
                inside += 1;
            }
            Err(_) => refused += 1,
        }
        if let Ok(held) = at::open_root(&root.join("a")) {
            if let Ok(file) = at::open_file(&held, os("f.txt"), at::OpenFile::read()) {
                assert_eq!(read_all(file), "inside", "a full path led out through a junction");
            }
        }
    }
    stop.store(true, Ordering::Relaxed);
    let swaps = swapper.join().unwrap();
    eprintln!("race: {swaps} swaps, {inside} reads inside, {refused} refused");
    assert!(swaps > 0 && inside > 0, "the race never ran both ways ({swaps} swaps, {inside} reads)");
}
