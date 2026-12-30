//! Adversarial NTFS tests for Files' sealed walls on Windows (W1c): built
//! on Linux with `cargo xwin test --no-run --target x86_64-pc-windows-msvc
//! -p pill-files`, run on a real Windows machine as an ordinary user. They
//! are what `pill_platform::sealed_root::capability()` being `Available` on
//! Windows rests on (live run #4).
//!
//! What needs a privilege this user may not have (a symbolic link), or a
//! drive feature it may have turned off (8.3 short names), says
//! `SKIPPED (…)` on stderr and checks the rest.

use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::*;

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
    let dir = std::env::temp_dir().join(format!("pill-files-ntfs-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    Scratch(std::fs::canonicalize(dir).unwrap())
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// `path` without its verbatim prefix, as `cmd` and Win32 take it.
fn plain(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
}

fn try_junction(link: &Path, target: &Path) -> bool {
    Command::new("cmd").args(["/C", "mklink", "/J"]).arg(plain(link)).arg(plain(target)).output().is_ok_and(|out| out.status.success())
}

fn junction(link: &Path, target: &Path) {
    assert!(try_junction(link, target), "mklink /J {} {}", link.display(), target.display());
}

fn order(path: &str) -> ReadFile {
    ReadFile { id: "r".into(), path: path.into(), unrestricted: true, ..ReadFile::default() }
}

/// A node's data folder with its record and a key, and the walls of a read
/// that may see no thread.
fn data_with_record(dir: &Path) -> (PathBuf, Walls) {
    let data = dir.join("data");
    std::fs::create_dir_all(data.join("threads").join("thr_01ARZ3NDEKTSV4RRFFQ69G5FAV")).unwrap();
    std::fs::write(data.join("threads").join("thr_01ARZ3NDEKTSV4RRFFQ69G5FAV").join("notes.txt"), b"THREAD").unwrap();
    std::fs::write(data.join("node.sqlite3"), b"RECORD").unwrap();
    std::fs::write(data.join("local.key"), b"KEY").unwrap();
    let walls = Walls::of(&data, &[]);
    (data, walls)
}

fn refused(piece: &FilePiece) -> bool {
    piece.error.is_some() && piece.text.is_none() && piece.base64.is_none()
}

#[test]
fn a_plain_file_is_read_through_the_handle_walk() {
    let dir = scratch("plain");
    std::fs::write(dir.join("a.txt"), b"hello").unwrap();
    let piece = read_unrestricted(&order(&text(&dir.join("a.txt"))));
    assert_eq!(piece.text.as_deref(), Some("hello"), "{:?}", piece.error);
    // The same by its plain (not verbatim) path.
    let piece = read_unrestricted(&order(&plain(&dir.join("a.txt"))));
    assert_eq!(piece.text.as_deref(), Some("hello"), "{:?}", piece.error);
    let file = open_plain_file(&dir.join("a.txt"), "a.txt").unwrap();
    drop(file);
    assert!(open_plain_file(&dir, "dir").unwrap_err().contains("not a file"));
}

#[test]
fn a_junction_on_the_way_is_refused_never_followed() {
    let dir = scratch("junction");
    std::fs::create_dir_all(dir.join("outside")).unwrap();
    std::fs::write(dir.join("outside").join("secret.txt"), b"outside").unwrap();
    std::fs::create_dir_all(dir.join("root")).unwrap();
    junction(&dir.join("root").join("j"), &dir.join("outside"));
    // As if resolved before the junction was put there.
    assert!(open_plain_file(&dir.join("root").join("j").join("secret.txt"), "j/secret.txt").is_err());
    // A read held to a place: what the junction leads to is outside it.
    let within = ReadFile { id: "r".into(), path: text(&dir.join("root").join("j").join("secret.txt")), within: vec![text(&dir.join("root"))], ..ReadFile::default() };
    assert!(refused(&read(&within)));
}

#[test]
fn a_symbolic_link_last_is_refused_never_followed() {
    let dir = scratch("symlink");
    std::fs::write(dir.join("secret.txt"), b"secret").unwrap();
    match std::os::windows::fs::symlink_file(dir.join("secret.txt"), dir.join("l.txt")) {
        Ok(()) => {}
        Err(err) if err.raw_os_error() == Some(1314) => {
            eprintln!("SKIPPED (no symlink privilege): a_symbolic_link_last_is_refused_never_followed");
            return;
        }
        Err(err) => panic!("{err}"),
    }
    let err = open_plain_file(&dir.join("l.txt"), "l.txt").unwrap_err();
    assert!(err.contains("a link, never followed"), "{err}");
}

#[test]
fn streams_dos_devices_trimmed_names_unc_and_device_paths_are_never_read() {
    let dir = scratch("names");
    std::fs::write(dir.join("f.txt"), b"main").unwrap();
    std::fs::write(dir.join("f.txt:hidden"), b"stream").unwrap();
    std::fs::write(dir.join("dot."), b"dot").unwrap();
    let rest = plain(&dir);
    let rest = rest.get(3..).unwrap_or_default().to_owned();
    for bad in [
        dir.join("f.txt:hidden"),
        dir.join("f.txt::$DATA"),
        dir.join("CON"),
        dir.join("nul.txt"),
        dir.join("COM1"),
        dir.join("dot."),
        dir.join("f.txt "),
        PathBuf::from(format!(r"\\localhost\C$\{rest}\f.txt")),
        PathBuf::from(format!(r"\\?\UNC\localhost\C$\{rest}\f.txt")),
        PathBuf::from(format!(r"\\.\C:\{rest}\f.txt")),
        PathBuf::from(r"\\.\PhysicalDrive0"),
        PathBuf::from(r"\\?\GLOBALROOT\Device\HarddiskVolume1\Windows\win.ini"),
    ] {
        let err = open_plain_file(&bad, "bad").expect_err(&bad.display().to_string());
        assert!(!err.is_empty());
        assert!(refused(&read_unrestricted(&order(&text(&bad)))), "{}", bad.display());
    }
    // The stream's bytes are never what a read of the file gives.
    assert_eq!(read_unrestricted(&order(&text(&dir.join("f.txt")))).text.as_deref(), Some("main"));
}

#[test]
fn a_hard_link_to_a_record_or_key_is_walled_by_identity() {
    let dir = scratch("hardlink");
    let (data, walls) = data_with_record(&dir);
    std::fs::create_dir_all(dir.join("elsewhere")).unwrap();
    std::fs::hard_link(data.join("node.sqlite3"), dir.join("elsewhere").join("copy.db")).unwrap();
    std::fs::hard_link(data.join("local.key"), dir.join("elsewhere").join("k")).unwrap();
    for linked in ["copy.db", "k"] {
        let path = dir.join("elsewhere").join(linked);
        let piece = read_unrestricted_walled(&order(&text(&path)), Some(&walls));
        assert!(refused(&piece), "{linked}: {piece:?}");
        assert!(walls.is_walled_identity(&path), "{linked}");
        assert!(walls.hides_open_entry(&path), "{linked}");
    }
    // The key file named apart (`with_secret_files`) too.
    std::fs::write(dir.join("node.key"), b"NODE").unwrap();
    std::fs::hard_link(dir.join("node.key"), dir.join("elsewhere").join("nk")).unwrap();
    let walls = walls.with_secret_files(&[dir.join("node.key")]);
    assert!(refused(&read_unrestricted_walled(&order(&text(&dir.join("elsewhere").join("nk"))), Some(&walls))));
    // Something else elsewhere reads.
    std::fs::write(dir.join("elsewhere").join("plain.txt"), b"ok").unwrap();
    assert_eq!(read_unrestricted_walled(&order(&text(&dir.join("elsewhere").join("plain.txt"))), Some(&walls)).text.as_deref(), Some("ok"));
}

#[test]
fn a_junction_case_change_or_short_name_for_the_data_folder_is_walled() {
    let dir = scratch("aliases");
    let (data, walls) = data_with_record(&dir);
    junction(&dir.join("j"), &data);
    for path in [dir.join("j").join("node.sqlite3"), PathBuf::from(plain(&data).to_uppercase()).join("NODE.SQLITE3"), data.join("threads").join("thr_01ARZ3NDEKTSV4RRFFQ69G5FAV").join("notes.txt"), dir.join("j").join("threads").join("thr_01ARZ3NDEKTSV4RRFFQ69G5FAV").join("notes.txt")] {
        assert!(refused(&read_unrestricted_walled(&order(&text(&path)), Some(&walls))), "{}", path.display());
    }
    // The 8.3 name of the folder it lies in, where the drive keeps them.
    match short_name(&dir) {
        None => eprintln!("SKIPPED (no 8.3 names on this drive): short-name alias"),
        Some(short) => {
            let path = short.join("data").join("node.sqlite3");
            assert!(refused(&read_unrestricted_walled(&order(&text(&path)), Some(&walls))), "{}", path.display());
        }
    }
}

/// `path` with its last part's 8.3 name, where the drive keeps them and the
/// name is not one already.
fn short_name(path: &Path) -> Option<PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetShortPathNameW(long: *const u16, short: *mut u16, room: u32) -> u32;
    }
    let long: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut short = vec![0u16; 1024];
    // SAFETY: a NUL-ended path, and a buffer of the length said.
    let len = unsafe { GetShortPathNameW(long.as_ptr(), short.as_mut_ptr(), short.len() as u32) } as usize;
    assert!(len > 0 && len < short.len(), "{}: {}", path.display(), std::io::Error::last_os_error());
    let short = PathBuf::from(std::ffi::OsString::from_wide(&short[..len]));
    let name = short.file_name().unwrap();
    (!name.eq_ignore_ascii_case(path.file_name().unwrap())).then(|| path.with_file_name(name))
}

/// A thread's harnesses' homes by their 8.3 name (`PILL-O~1`): never read,
/// listed or searched for an agent that sees the thread, and a listing of
/// its folder names them by neither name.
#[test]
fn a_short_name_for_a_threads_harnesses_homes_is_walled_and_never_listed() {
    const THREAD: &str = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    let dir = scratch("overlays-short");
    let (data, _) = data_with_record(&dir);
    let walls = Walls::of(&data, &[THREAD.to_owned()]);
    let own = data.join("threads").join(THREAD);
    let overlays = own.join(".pill-overlays");
    std::fs::create_dir_all(overlays.join("gemini-home")).unwrap();
    std::fs::write(overlays.join("gemini-home").join("acp_token.json"), b"SIGN-IN").unwrap();
    let list = |folder: &Path, depth: Option<u32>, walls: Option<&Walls>| {
        let page = list_unrestricted_walled(&ListFolder { id: "l".into(), path: text(folder), unrestricted: true, depth, include_hidden: Some(true), ..ListFolder::default() }, walls);
        (page.entries.into_iter().map(|entry| entry.name).collect::<Vec<_>>(), page.error)
    };
    for depth in [None, Some(3)] {
        assert_eq!(list(&own, depth, Some(&walls)), (vec!["notes.txt".to_owned()], None), "{depth:?}");
    }
    assert!(list(&own, None, None).0.contains(&".pill-overlays".to_owned()), "the member's own listing");
    let Some(short) = short_name(&overlays) else {
        eprintln!("SKIPPED (no 8.3 names on this drive): a thread's harnesses' homes by their short name");
        return;
    };
    eprintln!("the short name: {}", short.display());
    assert!(walls.hides_open_entry(&short));
    for file in [false, true] {
        assert_eq!(walls.by_identity(&short, file).unwrap(), Verdict::Walled, "file: {file}");
    }
    let token = short.join("gemini-home").join("acp_token.json");
    assert!(refused(&read_unrestricted_walled(&order(&text(&token)), Some(&walls))));
    assert_eq!(read_unrestricted_walled(&order(&text(&token)), None).text.as_deref(), Some("SIGN-IN"), "the member's own read");
    for folder in [short.clone(), short.join("gemini-home")] {
        let (names, error) = list(&folder, None, Some(&walls));
        assert!(names.is_empty() && error.is_some(), "{}: {names:?}", folder.display());
    }
}

/// The data folder's parent given another drive letter (`subst`): its
/// files are the same files, walled by what they are.
#[test]
fn a_subst_drive_for_the_data_folder_is_walled() {
    let dir = scratch("subst");
    let (_data, walls) = data_with_record(&dir);
    let Some(letter) = ('M'..='Y').rev().find(|letter| !Path::new(&format!("{letter}:\\")).exists()) else {
        eprintln!("SKIPPED (no free drive letter): subst");
        return;
    };
    let made = Command::new("subst").arg(format!("{letter}:")).arg(plain(&dir)).output().unwrap();
    assert!(made.status.success(), "subst: {}", String::from_utf8_lossy(&made.stderr));
    let path = PathBuf::from(format!(r"{letter}:\data\node.sqlite3"));
    let piece = read_unrestricted_walled(&order(&text(&path)), Some(&walls));
    let _ = Command::new("subst").arg(format!("{letter}:")).arg("/D").output();
    assert!(refused(&piece), "{piece:?}");
}

/// A folder on the way swapped for a junction to the data folder, again
/// and again, while it is read: never Pill's record.
#[test]
fn a_folder_swapped_for_a_junction_mid_read_never_reaches_the_record() {
    let dir = scratch("race");
    let (data, walls) = data_with_record(&dir);
    let decoy = dir.join("work");
    std::fs::create_dir_all(&decoy).unwrap();
    std::fs::write(decoy.join("node.sqlite3"), b"DECOY").unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let swapper = {
        let (dir, data, stop) = (dir.to_path_buf(), data.clone(), stop.clone());
        std::thread::spawn(move || {
            let mut swaps = 0u32;
            while !stop.load(Ordering::Relaxed) {
                if std::fs::rename(dir.join("work"), dir.join("work-real")).is_ok() {
                    try_junction(&dir.join("work"), &data);
                    std::thread::yield_now();
                    let _ = std::fs::remove_dir(dir.join("work"));
                    let _ = std::fs::rename(dir.join("work-real"), dir.join("work"));
                    swaps += 1;
                }
            }
            swaps
        })
    };
    let target = text(&decoy.join("node.sqlite3"));
    let (mut decoys, mut other) = (0u32, 0u32);
    let started = std::time::Instant::now();
    while started.elapsed() < std::time::Duration::from_secs(4) {
        let walled = read_unrestricted_walled(&order(&target), Some(&walls));
        assert_ne!(walled.text.as_deref(), Some("RECORD"), "the record was read through a swapped junction");
        // Resolved once, then opened: the walk refuses what changed since.
        if let Ok(file) = open_plain_file(&decoy.join("node.sqlite3"), "x") {
            let mut body = String::new();
            std::io::Read::read_to_string(&mut &file, &mut body).unwrap();
            assert_eq!(body, "DECOY", "an open led through a swapped junction");
        }
        if walled.text.as_deref() == Some("DECOY") {
            decoys += 1;
        } else {
            other += 1;
        }
    }
    stop.store(true, Ordering::Relaxed);
    let swaps = swapper.join().unwrap();
    eprintln!("race: {swaps} swaps, {decoys} decoy reads, {other} refused");
    assert!(swaps > 0 && decoys > 0, "the race never ran both ways ({swaps} swaps, {decoys} reads)");
}

#[test]
fn a_search_never_reads_a_hard_link_to_the_record() {
    let dir = scratch("search");
    let (data, walls) = data_with_record(&dir);
    let root = dir.join("root");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("mine.txt"), b"RECORD-like text").unwrap();
    std::fs::hard_link(data.join("node.sqlite3"), root.join("alias.db")).unwrap();
    junction(&root.join("j"), &data);
    let parents = std::sync::Mutex::new(Vec::new());
    let passed = |_: &Path, _: &std::fs::Metadata| false;
    let look = Look { walls: Some(&walls), walk: &Walk::new("").unwrap(), passed: &passed, glob: None, context: 0, parents: &parents };
    let alias = std::fs::File::open(root.join("alias.db")).unwrap();
    assert!(!look.readable_file(&root.join("alias.db"), &alias));
    let mine = std::fs::File::open(root.join("mine.txt")).unwrap();
    assert!(look.readable_file(&root.join("mine.txt"), &mine));
}
