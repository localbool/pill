use super::*;
use crate::test_programs::{again_in_mount, in_mount, open_to_write, own_libraries, plant_libc, plant_program, write_program};
use std::os::unix::fs::symlink;
use std::sync::atomic::AtomicU32;

/// A person's home in a folder of the test's own, gone with it: Pill's
/// AppImage somewhere in it, and nothing added.
struct Home(PathBuf);

impl Home {
    fn new(name: &str) -> Home {
        // Numbered, so two tests that run at once and chose one name never share a folder.
        static MADE: AtomicU32 = AtomicU32::new(0);
        let n = MADE.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("pill-appimage-{name}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("home/Downloads")).unwrap();
        std::fs::create_dir_all(dir.join("data")).unwrap();
        std::fs::create_dir_all(dir.join("share/applications")).unwrap();
        Home(dir.canonicalize().unwrap())
    }

    fn at(&self, path: &str) -> PathBuf {
        self.0.join(path)
    }

    /// The home's folders as a session has them. `/tmp` holds the home here, so
    /// nothing in it passes through; a folder of the test's own stands in.
    fn places(&self) -> Places {
        let vars = [("HOME", self.at("home")), ("XDG_DATA_DIRS", self.at("share")), ("PATH", self.at("home/.local/bin"))];
        let mut places = Places::of(|name| vars.iter().find(|(n, _)| *n == name).map(|(_, path)| path.clone().into_os_string())).unwrap();
        places.passing.push(self.at("tmp"));
        places
    }

    /// An AppImage at `path` that says, when it runs, which one it was.
    fn image(&self, path: &str, says: &str) -> PathBuf {
        let at = self.at(path);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        write_program(&at, &format!("#!/bin/sh\necho {says} >>'{}'\n", self.at("ran").display()));
        at
    }

    fn service(&self, running: &Path, version: &str) -> Arc<AppImageService> {
        let updater = UpdaterService::for_tests(&self.at("data"), version, running);
        Arc::new(AppImageService::of(&self.at("data"), version, self.places(), running.to_path_buf(), Some(self.at("mount")), &updater))
    }

    /// One that has come up.
    fn up(&self, running: &Path, version: &str) -> Arc<AppImageService> {
        let service = self.service(running, version);
        service.on_boot_healthy();
        service
    }

    fn entry(&self) -> PathBuf {
        self.places().entry()
    }

    /// Everything in the home but the folders, and the desktop's own index of its entries, by its path.
    /// `update-desktop-database` writes the index as `.mimeinfo.cache.XXXXXX` first, there for a moment
    /// after an add.
    fn files(&self) -> Vec<String> {
        fn is_index(name: &str) -> bool {
            name == "mimeinfo.cache" || name.starts_with(".mimeinfo.cache.")
        }
        fn walk(dir: &Path, root: &Path, out: &mut Vec<String>) {
            for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                if entry.file_type().unwrap().is_dir() {
                    walk(&entry.path(), root, out);
                } else if !is_index(&entry.file_name().to_string_lossy()) {
                    out.push(entry.path().strip_prefix(root).unwrap().display().to_string());
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.at("home"), &self.at("home"), &mut out);
        out.sort();
        out
    }

    fn ran(&self) -> String {
        std::fs::read_to_string(self.at("ran")).unwrap_or_default()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = std::fs::set_permissions(self.at("home/.local/bin"), std::fs::Permissions::from_mode(0o755));
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn until(what: &str, mut so: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !so() {
        assert!(Instant::now() < end, "{what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Once an add has ended, and its copy can be run. The service writes it in
/// this process, so a program another test starts meanwhile holds it open too
/// until it is that program, and running it is refused (`ETXTBSY`). Pill itself
/// has quit before its copy opens.
fn settled(service: &Arc<AppImageService>) -> AppImageState {
    until("the add settles", || service.state().state != Standing::Adding);
    let canonical = &service.places.canonical;
    until("nothing writes the copy", || !canonical.is_file() || !open_to_write(canonical));
    service.state()
}

fn added(service: &Arc<AppImageService>) -> AppImageState {
    assert_eq!(service.add().unwrap().state, Standing::Adding);
    settled(service)
}

fn gone_pid() -> u32 {
    let mut child = Command::new("true").spawn().unwrap();
    child.wait().unwrap();
    child.id()
}

fn mode_of(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().mode() & 0o7777
}

/// What [`settled`] waits for is what keeps a program from running.
#[test]
fn a_program_open_to_write_is_known_and_cannot_run() {
    let home = Home::new("open-to-write");
    let program = home.image("home/program", "ran");
    assert!(!open_to_write(&program));
    let writer = std::fs::OpenOptions::new().append(true).open(&program).unwrap();
    assert!(open_to_write(&program));
    assert_eq!(Command::new(&program).status().unwrap_err().raw_os_error(), Some(libc::ETXTBSY));
    drop(writer);
    until("it is let go", || !open_to_write(&program));
    assert!(Command::new(&program).status().unwrap().success());
}

/// Permissions stop nobody who is root.
fn root() -> bool {
    // SAFETY: it only answers this process's user.
    unsafe { libc::geteuid() == 0 }
}

const PATHS: [&str; 3] = [".local/bin/Pill.AppImage", ".local/share/applications/dev.pill.app.desktop", ".local/share/icons/dev.pill.app.png"];

/// The whole way for one in Downloads: copied, in the menu, opened again from
/// there, and the original gone only then.
#[test]
fn a_download_is_moved_and_goes_once_the_copy_has_opened() {
    let home = Home::new("move");
    let original = home.image("home/Downloads/Pill-v1.0.1-linux-x86_64.AppImage", "copy");
    let service = home.service(&original, "1.0.1");
    let heard: Arc<Mutex<Vec<AppImageState>>> = Arc::default();
    let into = heard.clone();
    service.on_state(move |state| lock(&into).push(state.clone()));

    // Before this version has come up nothing is moved, and the page knows.
    assert!(service.state().busy && service.add().unwrap_err() == BUSY);
    service.on_boot_healthy();
    let state = service.state();
    assert_eq!((state.state, state.move_mode, state.prompt, state.busy), (Standing::NotAdded, MoveMode::Move, true, false));
    assert_eq!(state.running_from, original.display().to_string());
    assert_eq!(state.canonical_path, home.at("home/.local/bin/Pill.AppImage").display().to_string());

    let state = added(&service);
    assert_eq!((state.state, state.error_code, state.just_added), (Standing::RestartPending, None, false));
    assert!(lock(&heard).iter().any(|state| state.state == Standing::Adding));
    assert_eq!(home.files(), [PATHS[0], PATHS[1], PATHS[2], "Downloads/Pill-v1.0.1-linux-x86_64.AppImage"]);
    let canonical = home.places().canonical;
    assert_eq!((mode_of(&canonical), mode_of(&home.entry()), mode_of(&home.places().icon())), (0o755, 0o644, 0o644));
    assert_eq!(std::fs::read(&canonical).unwrap(), std::fs::read(&original).unwrap());
    assert_eq!(std::fs::read(home.places().icon()).unwrap(), OWN_ICON);
    let text = std::fs::read_to_string(home.entry()).unwrap();
    for line in ["Type=Application", "Name=Pill", "Terminal=false", "Categories=Development;", "StartupWMClass=pill-desktop", "X-AppImage-Version=1.0.1"] {
        assert!(own_lines(&text).any(|said| said == line), "{line}");
    }
    assert!(text.contains(&format!("Exec=\"{}\" %U\n", canonical.display())), "{text}");
    // From here on the updater swaps the new one.
    assert_eq!(service.updater.swaps(), Some(canonical.clone()));
    // Asked again, nothing is copied again.
    assert_eq!(service.add().unwrap().state, Standing::RestartPending);

    // The one in Downloads opened again before the restart: still pending, and still finished by one.
    assert_eq!(home.up(&original, "1.0.1").state().state, Standing::RestartPending);
    assert!(original.exists());

    // Restart: said once, the updater kept off, and the copy opens.
    let (state, quit) = service.ready_to_restart().unwrap();
    assert_eq!((state.state, quit), (Standing::Restarting, true));
    assert!(!service.ready_to_restart().unwrap().1 && service.updater.hold().is_none());
    assert!(service.reopens(false));
    assert!(service.reopen_command(gone_pid(), None, SWAP_TRIES).status().unwrap().success());
    assert_eq!(home.ran(), "copy\n");

    // Not up yet: the original stays. Up: it goes, and that is said once.
    let next = home.service(&canonical, "1.0.1");
    assert!(original.exists());
    next.on_boot_healthy();
    let state = next.state();
    assert_eq!((state.state, state.move_mode, state.just_added, state.original_kept), (Standing::Added, MoveMode::InPlace, true, None));
    assert_eq!(home.files(), PATHS);
    assert!(!home.at("data/appimage-integration/undo").exists() && !home.at("data/appimage-integration/pending-move.json").exists());
    assert!(!next.ack_notice().just_added);
    assert!(!home.up(&canonical, "1.0.1").state().just_added, "nor at the next launch");
}

#[test]
fn from_anywhere_else_it_is_copied_and_the_original_stays() {
    let home = Home::new("copy");
    for (at, mode) in [("home/Applications/Pill.AppImage", MoveMode::Copy), ("opt/Pill.AppImage", MoveMode::Copy), ("tmp/Pill.AppImage", MoveMode::Move), ("home/Downloads/new/Pill.AppImage", MoveMode::Move), ("home/Downloads-2/Pill.AppImage", MoveMode::Copy)] {
        assert_eq!(home.places().mode(&home.image(at, "x")), mode, "{at}");
    }
    let original = home.at("home/Applications/Pill.AppImage");
    assert_eq!(added(&home.up(&original, "1.0.1")).state, Standing::RestartPending);
    let state = home.up(&home.places().canonical, "1.0.1").state();
    assert_eq!((state.just_added, state.original_kept), (true, None), "it was never to go");
    assert!(original.exists());
}

#[test]
fn downloads_is_the_folder_the_person_says_it_is() {
    let home = Path::new("/home/maya");
    for (said, dir) in [
        ("XDG_DOWNLOAD_DIR=\"$HOME/Descargas\"\n", Some("/home/maya/Descargas")),
        ("# XDG_DOWNLOAD_DIR=\"$HOME/x\"\nXDG_DESKTOP_DIR=\"$HOME/Desktop\"\n XDG_DOWNLOAD_DIR=\"/data/dl\"\n", Some("/data/dl")),
        // None of its own: the home folder is not one, nor what holds it.
        ("XDG_DOWNLOAD_DIR=\"$HOME/\"\n", None),
        ("XDG_DOWNLOAD_DIR=\"$HOME\"\n", None),
        ("XDG_DOWNLOAD_DIR=\"/home\"\n", None),
        ("XDG_DOWNLOAD_DIR=\"/\"\n", None),
        ("XDG_DOWNLOAD_DIR=\"dl\"\n", None),
        // Another variable, and not a folder of the home's by a name of its own.
        ("XDG_DOWNLOAD_DIR=\"$HOME_foo\"\n", None),
        ("XDG_DOWNLOAD_DIR=\"$HOMEdl\"\n", None),
        ("", None),
    ] {
        assert_eq!(downloads_in(said, home), dir.map(PathBuf::from), "{said:?}");
    }
    let at = Home::new("downloads");
    std::fs::create_dir_all(at.at("home/.config")).unwrap();
    std::fs::write(at.at("home/.config/user-dirs.dirs"), "XDG_DOWNLOAD_DIR=\"$HOME/Descargas\"\n").unwrap();
    assert_eq!(at.places().mode(&at.image("home/Descargas/Pill.AppImage", "x")), MoveMode::Move);
    assert_eq!(at.places().mode(&at.image("home/Downloads/Pill.AppImage", "x")), MoveMode::Copy);
}

#[test]
fn places_are_the_sessions_own_and_never_the_mounts() {
    let of = |vars: &[(&str, &str)]| Places::of(|name| vars.iter().find(|(n, _)| *n == name).map(|(_, value)| value.into()));
    let places = of(&[("HOME", "/home/a"), ("APPDIR", "/tmp/.mount_Pill"), ("XDG_DATA_DIRS", "/tmp/.mount_Pill/usr/share:/usr/share:rel"), ("PATH", "/tmp/.mount_Pill/usr/bin:/usr/bin"), ("XDG_DATA_HOME", "/data/a"), ("XDG_RUNTIME_DIR", "/run/user/1")]).unwrap();
    assert_eq!((places.data_dirs, places.path), (vec![PathBuf::from("/usr/share")], vec![PathBuf::from("/usr/bin")]));
    assert_eq!((places.data_home, places.passing), ("/data/a".into(), vec!["/home/a/Downloads".into(), "/tmp".into(), "/run/user/1".into()]));
    // Relative or empty says nothing.
    let places = of(&[("HOME", "/home/a"), ("XDG_DATA_HOME", "share"), ("XDG_DATA_DIRS", ""), ("XDG_RUNTIME_DIR", "/")]).unwrap();
    assert_eq!((places.data_home, places.data_dirs, places.passing.len()), ("/home/a/.local/share".into(), vec!["/usr/local/share".into(), "/usr/share".into()], 2));
    for home in [vec![], vec![("HOME", "")], vec![("HOME", "/")], vec![("HOME", "home")]] {
        assert!(of(&home).is_none(), "{home:?}");
    }
}

#[test]
fn an_appimage_in_its_place_already_only_gets_its_entry() {
    let home = Home::new("in-place");
    let canonical = home.image("home/.local/bin/Pill.AppImage", "x");
    let service = home.up(&canonical, "1.0.1");
    assert_eq!((service.state().state, service.state().move_mode), (Standing::NotAdded, MoveMode::InPlace));
    let inode = canonical.metadata().unwrap().ino();
    let state = added(&service);
    assert_eq!((state.state, state.just_added), (Standing::Added, true), "nothing to restart for");
    assert_eq!(canonical.metadata().unwrap().ino(), inode);
    assert!(!service.ready_to_restart().unwrap().1);
    assert!(!home.at("data/appimage-integration/undo").exists());
}

/// A link is followed to the file it names, and left alone.
#[test]
fn a_link_to_the_appimage_is_never_touched() {
    let home = Home::new("link");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    symlink(&original, home.at("home/pill")).unwrap();
    // As `update::own_appimage` names it.
    let running = home.at("home/pill").canonicalize().unwrap();
    assert_eq!(added(&home.up(&running, "1.0.1")).state, Standing::RestartPending);
    home.up(&home.places().canonical, "1.0.1");
    assert!(!original.exists() && home.at("home/pill").is_symlink());
}

/// What was moved stays unless it is still the very file that was copied.
#[test]
fn an_original_that_changed_stays_and_is_said() {
    type Change = fn(&Home, &Path);
    let changes: [(&str, Change); 4] = [
        ("written to", |_, original| std::fs::write(original, "newer").unwrap()),
        ("another file with the same bytes", |home, original| {
            std::fs::copy(original, home.at("aside")).unwrap();
            std::fs::rename(home.at("aside"), original).unwrap();
        }),
        ("a link now", |home, original| {
            std::fs::rename(original, home.at("home/mine")).unwrap();
            symlink(home.at("home/mine"), original).unwrap();
        }),
        ("its folder is a link now", |home, original| {
            std::fs::rename(original.parent().unwrap(), home.at("home/else")).unwrap();
            symlink(home.at("home/else"), original.parent().unwrap()).unwrap();
        }),
    ];
    for (n, (what, change)) in changes.into_iter().enumerate() {
        let home = Home::new(&format!("changed-{n}"));
        let original = home.image("home/Downloads/Pill.AppImage", "x");
        assert_eq!(added(&home.up(&original, "1.0.1")).state, Standing::RestartPending);
        change(&home, &original);
        let state = home.up(&home.places().canonical, "1.0.1").state();
        assert_eq!((state.just_added, state.original_kept), (true, Some(home.at("home/Downloads").display().to_string())), "{what}");
        assert!(original.exists(), "{what}");
    }
    // Deleted by the person meanwhile: nothing is left to say.
    let home = Home::new("changed-gone");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    added(&home.up(&original, "1.0.1"));
    std::fs::remove_file(&original).unwrap();
    assert_eq!(home.up(&home.places().canonical, "1.0.1").state().original_kept, None);
}

/// The entry taken away before the restart: the add is not what the person
/// wants any more, and their file is not deleted for it.
#[test]
fn an_entry_deleted_before_the_restart_keeps_the_original() {
    let home = Home::new("entry-gone");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    added(&home.up(&original, "1.0.1"));
    std::fs::remove_file(home.entry()).unwrap();
    let state = home.up(&home.places().canonical, "1.0.1").state();
    assert_eq!((state.state, state.just_added), (Standing::NotAdded, false));
    assert!(original.exists());
}

/// Whatever step fails, the original opens still and nothing of the try is left.
#[test]
fn a_try_that_fails_leaves_nothing_and_says_why() {
    let home = Home::new("fails");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    let before = home.files();
    let fails = |service: &Arc<AppImageService>, code: &str| {
        let state = added(service);
        assert_eq!((state.state, state.error_code, state.other_copy), (Standing::Error, Some(code), false));
        assert!(state.prompt, "and it may be tried again");
        assert_eq!(service.updater.swaps(), Some(original.clone()));
        assert!(service.updater.hold().is_some(), "the updater is let go");
        state
    };

    // A file where a folder should be: the folder that refused is named.
    std::fs::create_dir_all(home.at("home/.local")).unwrap();
    std::fs::write(home.at("home/.local/share"), "x").unwrap();
    let service = home.up(&original, "1.0.1");
    let state = fails(&service, "not_writable");
    assert!(state.error_folder.unwrap().starts_with(&home.at("home/.local/share").display().to_string()));
    std::fs::remove_file(home.at("home/.local/share")).unwrap();

    // A folder it may not write in.
    if !root() {
        std::fs::create_dir_all(home.at("home/.local/bin")).unwrap();
        std::fs::set_permissions(home.at("home/.local/bin"), std::fs::Permissions::from_mode(0o555)).unwrap();
        let state = fails(&service, "not_writable");
        assert_eq!(state.error_folder, Some(home.at("home/.local/bin").display().to_string()));
        std::fs::set_permissions(home.at("home/.local/bin"), std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    // The last step fails (the entry's name is a folder's), with the AppImage and the icon in place already.
    std::fs::create_dir_all(home.entry()).unwrap();
    fails(&service, "other");
    std::fs::remove_dir(home.entry()).unwrap();
    assert_eq!(home.files(), before);

    // Tried again, it goes.
    assert_eq!(added(&service).state, Standing::RestartPending);
}

#[test]
fn an_appimage_that_is_gone_or_another_is_not_copied() {
    let home = Home::new("gone");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    let service = home.up(&original, "1.0.1");
    std::fs::rename(&original, home.at("home/kept")).unwrap();
    assert_eq!(added(&service).error_code, Some("source_gone"));
    home.image("home/Downloads/Pill.AppImage", "another version");
    assert_eq!(added(&service).error_code, Some("source_gone"), "not the one that runs");
    assert!(!home.places().canonical.exists());
    std::fs::rename(home.at("home/kept"), &original).unwrap();
    assert_eq!(added(&service).state, Standing::RestartPending);
}

/// The room is asked for before anything is written, and both numbers are said.
#[test]
fn a_full_disk_is_known_before_anything_is_written() {
    let home = Home::new("full");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    // Larger than any disk, and holding nothing.
    std::fs::OpenOptions::new().write(true).open(&original).unwrap().set_len(1 << 42).unwrap();
    let service = home.up(&original, "1.0.1");
    let state = added(&service);
    assert_eq!((state.state, state.error_code, state.bytes_needed), (Standing::Error, Some("no_space"), Some((1 << 42) + SPARE)));
    assert!(state.bytes_free.is_some_and(|free| free > 0 && free < 1 << 42));
    assert!(!home.at("home/.local").exists());
}

#[test]
fn what_the_system_says_is_a_code() {
    let at = Path::new("/home/a/.local/bin/.Pill.AppImage.pill-new");
    for (err, code, folder) in [(libc::ENOSPC, "no_space", None), (libc::EDQUOT, "no_space", None), (libc::EACCES, "not_writable", Some("/home/a/.local/bin")), (libc::EROFS, "not_writable", Some("/home/a/.local/bin")), (libc::EIO, "other", None)] {
        let failure = Failure::write(at, 7, &std::io::Error::from_raw_os_error(err));
        assert_eq!((failure.code.code(), failure.folder), (code, folder.map(PathBuf::from)), "{err}");
        assert_eq!(failure.room.map(|(needed, _)| needed), (code == "no_space").then_some(7));
    }
    let codes: std::collections::BTreeSet<&str> = Code::ALL.iter().map(|code| code.code()).collect();
    assert_eq!(codes.len(), 6);
}

/// The copy does not start: the original opens again, nothing of the add is
/// left, and the next launch says so once.
#[test]
fn a_copy_that_does_not_open_gives_the_original_back() {
    let home = Home::new("start-fails");
    let original = home.image("home/Downloads/Pill.AppImage", "original");
    let service = home.up(&original, "1.0.1");
    let before = home.files();
    assert_eq!(added(&service).state, Standing::RestartPending);
    assert!(service.ready_to_restart().unwrap().1);
    // As on a disk that runs no programs.
    std::fs::set_permissions(home.places().canonical, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!service.reopen_command(gone_pid(), None, SWAP_TRIES).status().unwrap().success());
    until("the original opens", || home.ran() == "original\n");
    assert_eq!(home.files(), before);
    let next = home.up(&original, "1.0.1");
    assert_eq!((next.state().state, next.state().error_code), (Standing::Error, Some("start_failed")));
    assert_eq!(next.updater.swaps(), Some(original.clone()));
    assert_eq!(home.up(&original, "1.0.1").state().state, Standing::NotAdded, "said once");
    // Tried again, and it opens this time.
    assert_eq!(added(&next).state, Standing::RestartPending);
    assert!(next.reopen_command(gone_pid(), None, SWAP_TRIES).status().unwrap().success());
}

/// The helper waits for Pill to end, and for the updater's; one that goes on
/// running is as good as open.
#[test]
fn the_helper_waits_and_leaves_what_runs() {
    let home = Home::new("waits");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    write_program(&original, &format!("#!/bin/sh\necho up >>'{}'\nexec sleep 6\n", home.at("ran").display()));
    let service = home.up(&original, "1.0.1");
    added(&service);
    let mut pill = Command::new("sleep").arg("1").spawn().unwrap();
    let mut swap = Command::new("sleep").arg("2").spawn().unwrap();
    let mut helper = service.reopen_command(pill.id(), Some(swap.id()), SWAP_TRIES).spawn().unwrap();
    pill.wait().unwrap();
    assert_eq!(home.ran(), "", "the swap goes on");
    swap.wait().unwrap();
    assert!(helper.wait().unwrap().success());
    assert_eq!(home.ran(), "up\n");
    assert!(home.entry().exists());
}

/// Added over an older copy: that one waits beside the new one until it opens.
#[test]
fn only_an_older_copy_is_replaced() {
    let home = Home::new("replace");
    let older = home.image("home/Applications/old.AppImage", "older");
    added(&home.up(&older, "1.0.1"));
    let canonical = home.places().canonical;
    home.up(&canonical, "1.0.1");
    let download = home.image("home/Downloads/Pill.AppImage", "newer");

    // The same, or an older one: there is nothing to press, and the shell refuses it all the same.
    for version in ["1.0.1", "1.0.0", "1.0.1-redpill.3"] {
        let service = home.up(&download, version);
        let state = service.state();
        assert_eq!((state.state, state.can_replace, state.other_version.as_deref(), state.prompt), (Standing::OtherCopy, false, Some("1.0.1"), false), "{version}");
        assert_eq!(service.add().unwrap().state, Standing::OtherCopy);
        assert!(std::fs::read_to_string(&canonical).unwrap().contains("older"));
    }

    let service = home.up(&download, "1.0.2");
    assert!(service.state().can_replace);
    // Updated at a quit and not opened since: which version it is, is not known.
    let old = update::old_of(&canonical);
    std::fs::rename(&canonical, &old).unwrap();
    std::fs::copy(&old, &canonical).unwrap();
    assert_eq!((service.state().can_replace, service.state().other_version), (false, None));
    std::fs::rename(&old, &canonical).unwrap();

    // It does not open: the older copy and its entry are back.
    let before = home.files();
    let entry = std::fs::read(home.entry()).unwrap();
    assert_eq!(added(&service).state, Standing::RestartPending);
    assert!(home.places().previous().exists());
    std::fs::set_permissions(&canonical, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!service.reopen_command(gone_pid(), None, SWAP_TRIES).status().unwrap().success());
    assert_eq!((home.files(), std::fs::read(home.entry()).unwrap()), (before, entry));
    let failed = home.up(&download, "1.0.2");
    let state = failed.state();
    assert_eq!((state.state, state.other_copy, state.can_replace, state.prompt), (Standing::Error, true, true, false), "Settings says so, never the prompt");

    // It does: the older one goes.
    assert_eq!(added(&failed).state, Standing::RestartPending);
    let state = home.up(&canonical, "1.0.2").state();
    assert_eq!(state.state, Standing::Added);
    assert!(!home.places().previous().exists() && !download.exists());
    assert!(std::fs::read_to_string(home.entry()).unwrap().contains("X-AppImage-Version=1.0.2"));
}

/// Pill ended in the middle of an add: the next launch takes it back.
#[test]
fn an_add_cut_off_is_taken_back() {
    let home = Home::new("cut-off");
    let original = home.image("home/Downloads/Pill.AppImage", "newer");
    home.image("home/.local/bin/Pill.AppImage", "there before");
    std::fs::create_dir_all(home.places().applications()).unwrap();
    std::fs::write(home.entry(), "[Desktop Entry]\nExec=/nowhere/pill\nX-Mine=1\n").unwrap();
    let before = home.files();
    let service = home.up(&original, "1.0.1");
    assert_eq!(service.state().state, Standing::NotAdded, "its entry opens nothing");
    // As `put` goes, up to each step.
    for steps in 0..4 {
        crate::files_native::ensure_private_dir(&service.dir).unwrap();
        service.copy(&service.source().unwrap(), 0, &mut |_| {}).unwrap();
        let places = home.places();
        service.begin(&Plan { there: places.canonical.symlink_metadata().ok().as_ref().map(Identity::of), ..Plan::default() }, true).unwrap();
        if steps > 0 {
            std::fs::rename(&places.canonical, places.previous()).unwrap();
        }
        if steps > 1 {
            std::fs::rename(places.part(), &places.canonical).unwrap();
        }
        if steps > 2 {
            write_shared(&places.entry(), entry_text(&places, Some("1.0.1")).unwrap().as_bytes()).unwrap();
        }
        let next = home.up(&original, "1.0.1");
        assert_eq!(next.state().state, Standing::NotAdded, "{steps}");
        assert_eq!(home.files(), before, "{steps}");
        assert!(std::fs::read_to_string(&places.canonical).unwrap().contains("there before"), "{steps}");
        assert!(std::fs::read_to_string(home.entry()).unwrap().contains("X-Mine=1"), "{steps}");
        assert!(!service.dir.join(UNDO).exists());
    }
}

/// Gear Lever's, AppImageLauncher's, and one a person wrote: found by what it
/// opens, whatever it is called.
#[test]
fn an_entry_of_another_program_is_left_to_it() {
    let home = Home::new("external");
    let running = home.image("home/AppImages/pill one.AppImage", "x");
    symlink(&running, home.at("home/pill-link")).unwrap();
    std::fs::create_dir_all(home.at("home/.local/bin")).unwrap();
    symlink(&running, home.at("home/.local/bin/pill")).unwrap();
    let service = home.up(&running, "1.0.1");
    let at = running.display();
    let applications = home.places().applications();
    std::fs::create_dir_all(applications.join("wine")).unwrap();
    let opens = [
        (applications.join("gearlever_pill_1a2b.desktop"), format!("Exec=env DESKTOPINTEGRATION=1 \"{at}\" %U")),
        (applications.join("appimagekit_0f-Pill.desktop"), format!("TryExec={at}\nExec=launcher %U")),
        (applications.join("wine/mine.desktop"), format!("Exec=\"{}\"", home.at("home/pill-link").display())),
        (home.at("share/applications/all.desktop"), "Exec=pill --flag".to_owned()),
    ];
    for (entry, exec) in opens {
        std::fs::write(&entry, format!("[Desktop Entry]\nName=Pill\n{exec}\n")).unwrap();
        let state = service.state();
        assert_eq!((state.state, state.external_entry.as_deref(), state.prompt), (Standing::External, entry.file_name().unwrap().to_str(), false), "{exec}");
        assert_eq!(service.add().unwrap().state, Standing::External);
        // In no menu, or an entry that opens it only in one of its actions.
        for not in [format!("[Desktop Entry]\nHidden=true\n{exec}\n"), format!("[Desktop Entry]\nNoDisplay=true\n{exec}\n"), format!("[Desktop Entry]\nExec=other\n[Desktop Action a]\n{exec}\n")] {
            std::fs::write(&entry, not).unwrap();
            assert_eq!(service.state().state, Standing::NotAdded);
        }
        std::fs::remove_file(&entry).unwrap();
    }
    // Another AppImage's entry is nothing to this one; nor is what is no file to read.
    std::fs::write(applications.join("other.desktop"), format!("[Desktop Entry]\nExec={}\n", home.image("home/AppImages/other", "x").display())).unwrap();
    let pipe = std::ffi::CString::new(applications.join("pipe.desktop").to_str().unwrap()).unwrap();
    // SAFETY: a NUL-terminated path that outlives the call.
    assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
    assert_eq!(service.state().state, Standing::NotAdded);
    // Our own name, opening something that is there and not ours.
    std::fs::write(home.entry(), format!("[Desktop Entry]\nExec=\"{at}\"\n")).unwrap();
    assert_eq!(service.state().external_entry.as_deref(), Some(ENTRY));
    if !root() {
        // Ours, and not the person's to change.
        let canonical = home.image("home/.local/bin/Pill.AppImage", "x");
        std::fs::write(home.entry(), entry_text(&home.places(), Some("1.0.1")).unwrap()).unwrap();
        let service = home.up(&canonical, "1.0.1");
        assert_eq!(service.state().state, Standing::Added);
        std::fs::set_permissions(home.entry(), std::fs::Permissions::from_mode(0o444)).unwrap();
        assert_eq!((service.state().state, service.state().external_entry.as_deref()), (Standing::External, Some(ENTRY)));
    }
}

/// Written as the desktop reads it, whatever the home folder is called.
#[test]
fn an_exec_line_is_escaped_and_read_back() {
    assert_eq!(quoted("/home/a/.local/bin/Pill.AppImage"), "\"/home/a/.local/bin/Pill.AppImage\"");
    assert_eq!(quoted(r#"/h/a "b" $c `d` 100% \e"#), r#""/h/a \\"b\\" \\$c \\`d\\` 100%% \\\\e""#);
    for path in ["/home/a/Pill.AppImage", "/home/Ma ya/Pi ll", r#"/h/"q"/$HOME/`x`/50%/%U/a\b\\c"#, "/home/ñandú/日本", "/h/it's; rm -rf ~ #"] {
        assert_eq!(program_of(&format!("{} %U", quoted(path))).as_deref(), Some(path), "{path}");
    }
    for (exec, program) in [
        ("/opt/a.AppImage %U", Some("/opt/a.AppImage")),
        ("env A=1 B=2 /opt/a --x", Some("/opt/a")),
        ("/usr/bin/env -u LD_PRELOAD A=1 pill", Some("pill")),
        (r"/opt/my\\ app/pill %U", Some("/opt/my app/pill")),
        ("'/opt/my app/pill' %U", Some("/opt/my app/pill")),
        (r#""/opt/a\"b" %U"#, Some(r#"/opt/a"b"#)),
        ("env A=1", None),
        ("", None),
        ("\"\"", None),
    ] {
        assert_eq!(program_of(exec).as_deref(), program, "{exec}");
    }
    let home = Home::new("escape");
    let mut places = home.places();
    places.canonical = "/home/a\nExec=evil/Pill.AppImage".into();
    assert_eq!(entry_text(&places, Some("1.0.1")).unwrap_err().code, Code::Other, "a line's end is in no entry");
}

#[test]
fn the_entry_has_the_chinese_only_once_the_app_is_in_it() {
    assert_eq!(comments(DesktopLocale::En), "Comment=Self-hosted AI workspace\n");
    for locale in [DesktopLocale::ZhCn, DesktopLocale::ZhTw] {
        let said = comments(locale);
        // The plain line is what a desktop in any other language shows, and what `value` reads.
        assert_eq!(said.lines().collect::<Vec<_>>(), ["Comment=Self-hosted AI workspace", "Comment[zh_CN]=自托管 AI 工作区", "Comment[zh_TW]=自行架設的 AI 工作區"]);
        assert_eq!(value(&format!("[Desktop Entry]\n{said}"), "Comment"), Some("Self-hosted AI workspace"));
    }
}

/// The desktop's own reading of what is written, where it has the tools.
#[test]
fn the_entry_is_one_the_desktop_takes() {
    let home = Home::new("validate");
    let mut places = home.places();
    places.canonical = home.at("home/a $b `c` 100% \"d\"/Pill.AppImage");
    let entry = home.at("dev.pill.app.desktop");
    std::fs::write(&entry, entry_text(&places, Some("1.0.1")).unwrap()).unwrap();
    match Command::new("desktop-file-validate").arg(&entry).output() {
        Ok(out) => assert!(out.status.success(), "{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)),
        Err(_) => eprintln!("skipped: no desktop-file-validate"),
    }
}

/// Each launch from the menu's file has the entry say its version, and leaves
/// the rest of it to the person.
#[test]
fn a_launch_after_an_update_says_its_version() {
    let home = Home::new("refresh");
    let canonical = home.image("home/.local/bin/Pill.AppImage", "x");
    added(&home.up(&canonical, "1.0.1"));
    let mine = std::fs::read_to_string(home.entry()).unwrap().replace("Name=Pill\n", "Name=My Pill\n") + "\n[Desktop Action new]\nName=New\nX-AppImage-Version=action\n";
    std::fs::write(home.entry(), &mine).unwrap();
    std::fs::remove_file(home.places().icon()).unwrap();
    std::fs::create_dir_all(home.at("mount/usr/share/icons/hicolor/256x256@2/apps")).unwrap();
    let icon = [b"\x89PNG\r\n\x1a\n".as_slice(), b"this version's"].concat();
    std::fs::write(home.at("mount/usr/share/icons/hicolor/256x256@2/apps/pill-desktop.png"), &icon).unwrap();
    assert_eq!(home.service(&canonical, "1.0.2").state().state, Standing::Added);
    assert_eq!(std::fs::read_to_string(home.entry()).unwrap(), mine, "not before it has come up");
    home.up(&canonical, "1.0.2");
    assert_eq!(std::fs::read_to_string(home.entry()).unwrap(), mine.replace("X-AppImage-Version=1.0.1", "X-AppImage-Version=1.0.2"));
    assert_eq!(std::fs::read(home.places().icon()).unwrap(), icon);
    let inode = home.entry().metadata().unwrap().ino();
    home.up(&canonical, "1.0.2");
    assert_eq!(home.entry().metadata().unwrap().ino(), inode, "said already, it is not written again");
    // Opened from another copy, nothing is.
    home.up(&home.image("home/Downloads/Pill.AppImage", "y"), "1.0.3");
    assert!(std::fs::read_to_string(home.entry()).unwrap().contains("X-AppImage-Version=1.0.2"));
    // None in it: said after the group's last line.
    assert_eq!(with_version("[Desktop Entry]\nName=a\n\n[Desktop Action b]\nName=c\n", "2.0.0").unwrap(), "[Desktop Entry]\nName=a\nX-AppImage-Version=2.0.0\n\n[Desktop Action b]\nName=c\n");
    assert_eq!(with_version("no entry", "2.0.0"), None);
}

#[test]
fn removing_takes_the_entry_alone_and_can_be_undone() {
    let home = Home::new("remove");
    let canonical = home.image("home/.local/bin/Pill.AppImage", "x");
    let service = home.up(&canonical, "1.0.1");
    assert_eq!(service.remove().unwrap().state, Standing::NotAdded, "nothing to take");
    assert!(service.state().prompt);
    added(&service);
    let (files, entry) = (home.files(), std::fs::read(home.entry()).unwrap());
    let state = service.remove().unwrap();
    assert_eq!((state.state, state.prompt), (Standing::NotAdded, false));
    assert_eq!(home.files(), [PATHS[0]]);
    assert!(!home.up(&canonical, "1.0.1").state().prompt, "nor at the next launch");
    let state = service.undo_remove().unwrap();
    assert_eq!(state.state, Standing::Added);
    assert_eq!((home.files(), std::fs::read(home.entry()).unwrap()), (files, entry));
    assert_eq!(service.undo_remove().unwrap().state, Standing::Added, "once");
    // The prompt is as it was: an entry deleted by hand brings it back.
    std::fs::remove_file(home.entry()).unwrap();
    assert!(service.state().prompt);
}

#[test]
fn a_closed_prompt_asks_once_more_a_week_later() {
    let home = Home::new("prompt");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    let service = home.up(&original, "1.0.1");
    let now = update::now_secs();
    assert!(!service.dismiss("later").unwrap().prompt);
    assert!(!home.up(&original, "1.0.1").state().prompt, "kept across launches, and across tracks");
    let kept = || read_json::<Prompt>(&service.dir.join(PROMPT_FILE)).unwrap();
    assert!(kept().dismiss_count == 1 && kept().snooze_until.is_some_and(|until| until >= now + SNOOZE) && !kept().suppressed);
    assert_eq!((mode_of(&service.dir.join(PROMPT_FILE)), mode_of(&service.dir)), (0o600, 0o700));
    // Pressed twice, it is one ×.
    service.dismiss("later").unwrap();
    assert_eq!(kept().dismiss_count, 1);
    // A week on, it is there; closed again, it is not any more.
    let until = kept().snooze_until.unwrap();
    assert!(kept().snoozed(until - 1) && !kept().snoozed(until));
    assert!(!kept().snoozed(until - SNOOZE - 1), "a clock set back does not keep it away for good");
    service.dismiss_at("later", until).unwrap();
    assert!(kept().suppressed && !service.state().prompt);
    // `Don't ask again` is at once.
    let home = Home::new("prompt-never");
    let service = home.up(&home.image("home/Downloads/Pill.AppImage", "x"), "1.0.1");
    assert!(!service.dismiss("never").unwrap().prompt && read_json::<Prompt>(&service.dir.join(PROMPT_FILE)).unwrap().suppressed);
    assert!(service.dismiss("maybe").is_err());
    // Settings keeps the way there.
    assert_eq!(added(&service).state, Standing::RestartPending);
}

/// One of the two that move Pill's file at a time.
#[test]
fn an_add_and_an_update_never_run_together() {
    let home = Home::new("hold");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    let service = home.up(&original, "1.0.1");
    let held = service.updater.hold().unwrap();
    assert!(service.updater.hold().is_none());
    assert_eq!(service.add().unwrap_err(), BUSY);
    drop(held);
    assert_eq!(added(&service).state, Standing::RestartPending);
    let held = service.updater.hold().unwrap();
    assert_eq!(service.ready_to_restart().unwrap_err(), BUSY);
    assert_eq!(service.state().state, Standing::RestartPending);
    drop(held);
    // An update's own restart opens Pill from the new place too.
    assert!(service.reopens(true) && !service.reopens(false));
}

/// Read by the page (`desktopAppImage.test.mjs` holds its own to these names).
#[test]
fn the_state_is_said_as_the_page_reads_it() {
    let home = Home::new("shape");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    let said = serde_json::to_value(home.up(&original, "1.0.1").state()).unwrap();
    assert_eq!(
        said,
        serde_json::json!({
            "state": "not_added", "move_mode": "move", "home": home.at("home"), "running_from": original, "canonical_path": home.at("home/.local/bin/Pill.AppImage"),
            "current_version": "1.0.1", "other_copy": false, "copy_there": false, "other_version": null, "can_replace": false, "external_entry": null, "bytes_done": null, "bytes_total": null,
            "bytes_needed": null, "bytes_free": null, "error_code": null, "error_folder": null, "prompt": true, "busy": false, "just_added": false, "original_kept": null
        })
    );
    let named = |standing: Standing| serde_json::to_value(standing).unwrap();
    let all = [Standing::NotAdded, Standing::Adding, Standing::RestartPending, Standing::Restarting, Standing::Added, Standing::OtherCopy, Standing::External, Standing::Error];
    assert_eq!(all.map(named), ["not_added", "adding", "restart_pending", "restarting", "added", "other_copy", "external", "error"]);
}

#[test]
fn the_commands_are_the_main_windows_on_the_hubs_origin_alone() {
    let said: serde_json::Value = serde_json::from_str(&capability(7420)).unwrap();
    assert_eq!((&said["windows"], &said["remote"]["urls"], &said["local"]), (&serde_json::json!(["main"]), &serde_json::json!(["http://127.0.0.1:7420"]), &serde_json::json!(false)));
    let (build, main, own) = (include_str!("../../build.rs"), include_str!("../main.rs"), include_str!("../appimage.rs"));
    for command in COMMANDS {
        assert!(build.contains(&format!("\"{command}\"")), "{command} in build.rs");
        assert!(main.contains(&format!("#[cfg(target_os = \"linux\")]\n            appimage::{command},")), "{command} in main.rs");
        assert!(said["permissions"].as_array().unwrap().contains(&serde_json::json!(format!("allow-{}", command.replace('_', "-")))));
        let body = &own[own.find(&format!("pub async fn {command}(")).unwrap()..];
        assert!(body[..body.find("\n}\n").unwrap()].contains("for_caller(&window, &app)?"), "{command} checks who asks");
    }
    assert_eq!(said["permissions"].as_array().unwrap().len(), COMMANDS.len() + 2, "and hearing events");
    // Granted, and offered, only where there is one.
    let offered = &main[main.find("fn offer_appimage(").unwrap()..];
    let offered = &offered[..offered.find("\n}\n").unwrap()];
    assert!(offered.find("if shell.appimage.is_some()").unwrap() < offered.find("appimage::allow_ipc(app, port)").unwrap());
}

/// A staged update and an add, restarted for once, by either: the update goes in where Pill was added, and Pill opens
/// from there. Quit without a restart, the update goes in there all the same.
#[test]
fn one_restart_does_both() {
    for by in ["the add", "the update", "a quit"] {
        let home = Home::new(&format!("both-{}", by.len()));
        let original = home.image("home/Downloads/Pill.AppImage", "old");
        let built = home.image("built/Pill.AppImage", "new");
        let updater = crate::update::tests::ready_with(&home.at("data"), &original, "0.2.0", &built);
        let service = Arc::new(AppImageService::of(&home.at("data"), "0.1.0", home.places(), original.clone(), None, &updater));
        service.on_boot_healthy();
        assert_eq!(added(&service).state, Standing::RestartPending, "{by}");
        let canonical = home.places().canonical;
        assert_eq!(updater.swaps(), Some(canonical.clone()));
        match by {
            "the add" => assert!(service.ready_to_restart().unwrap().1),
            "the update" => assert!(updater.ready_to_restart().unwrap().1),
            _ => {}
        }
        // As `main.rs` hands over (`hand_over`).
        let reopens = service.reopens(updater.reopens());
        assert_eq!(reopens, by != "a quit");
        let pid = gone_pid();
        let mut swap = updater.quitting_after(pid, !reopens).unwrap();
        if reopens {
            let mut helper = service.reopen_command(pid, Some(swap.id()), SWAP_TRIES).spawn().unwrap();
            assert!(swap.wait().unwrap().success());
            assert!(helper.wait().unwrap().success());
            assert_eq!(home.ran(), "new\n", "{by}: once, and the new one");
        } else {
            assert!(swap.wait().unwrap().success());
            assert_eq!(home.ran(), "", "{by}");
        }
        assert!(std::fs::read_to_string(&canonical).unwrap().contains("echo new"), "{by}");
        assert!(std::fs::read_to_string(&original).unwrap().contains("echo old"), "{by}: the one it came from is as it was");
        // Its first launch: past the update's probation, the add is finished.
        assert!(update::on_probation(&canonical).is_some());
        update::settle(&canonical, true).unwrap();
        let state = home.up(&canonical, "0.2.0").state();
        assert_eq!((state.state, state.just_added), (Standing::Added, true), "{by}");
        assert!(!original.exists() && std::fs::read_to_string(home.entry()).unwrap().contains("X-AppImage-Version=0.2.0"), "{by}");
    }
}

/// The updated copy does not open either: the original does, and nothing of the two is left.
#[test]
fn an_update_that_does_not_open_gives_the_original_back() {
    let home = Home::new("both-fail");
    let original = home.image("home/Downloads/Pill.AppImage", "old");
    let built = home.at("built/Pill.AppImage");
    std::fs::create_dir_all(built.parent().unwrap()).unwrap();
    write_program(&built, "#!/bin/sh\nexit 7\n");
    let before = home.files();
    let updater = crate::update::tests::ready_with(&home.at("data"), &original, "0.2.0", &built);
    let service = Arc::new(AppImageService::of(&home.at("data"), "0.1.0", home.places(), original.clone(), None, &updater));
    service.on_boot_healthy();
    added(&service);
    let pid = gone_pid();
    let mut swap = updater.quitting_after(pid, false).unwrap();
    let mut helper = service.reopen_command(pid, Some(swap.id()), SWAP_TRIES).spawn().unwrap();
    assert!(swap.wait().unwrap().success());
    assert!(!helper.wait().unwrap().success());
    until("the original opens", || home.ran() == "old\n");
    assert_eq!(home.files(), before);
    assert_eq!(home.up(&original, "0.1.0").state().error_code, Some("start_failed"));
}

/// Named one way and found to be another: only the folder itself says whether
/// what is in it passes through.
#[test]
fn a_downloads_folder_that_is_the_home_moves_nothing() {
    let home = Home::new("downloads-home");
    let kept = home.image("home/Applications/Pill.AppImage", "x");
    std::fs::create_dir_all(home.at("home/.config")).unwrap();
    symlink(home.at("home"), home.at("home/dl")).unwrap();
    symlink("/", home.at("home/all")).unwrap();
    symlink(home.at("home/Downloads"), home.at("home/incoming")).unwrap();
    let says = |dir: &str| std::fs::write(home.at("home/.config/user-dirs.dirs"), format!("XDG_DOWNLOAD_DIR=\"{dir}\"\n")).unwrap();
    let absolute = format!("{}/Downloads/..", home.at("home").display());
    for dir in ["$HOME/Downloads/..", "$HOME/Downloads/../../home", "$HOME/dl", "$HOME/all", "$HOME_foo", &absolute] {
        says(dir);
        assert_eq!(home.places().mode(&kept), MoveMode::Copy, "{dir}");
    }
    // Added so, the original stays, whatever an earlier one said of it.
    says("$HOME/Downloads/..");
    added(&home.up(&kept, "1.0.1"));
    home.up(&home.places().canonical, "1.0.1");
    assert!(kept.exists());
    // A link to a folder things do pass through is that folder.
    says("$HOME/incoming");
    assert_eq!(home.places().mode(&home.image("home/Downloads/Pill.AppImage", "x")), MoveMode::Move);
}

/// A share mounted in the session's own folder (`gvfs`) is no temporary folder:
/// what lies on it is copied, and never deleted there.
#[test]
fn what_another_disk_holds_is_copied() {
    let home = Home::new("other-disk");
    let mut places = home.places();
    // Always another disk than its folder's, wherever the tests run.
    places.passing = vec!["/proc".into()];
    let there = Path::new("/proc/self/fdinfo").canonicalize().unwrap();
    assert_eq!(places.mode(&there), MoveMode::Move, "the same one");
    places.passing = vec!["/dev".into()];
    let shm = home.0.file_name().unwrap().to_string_lossy().into_owned();
    let on_shm = Path::new("/dev/shm").join(shm);
    if Path::new("/dev/shm").metadata().is_ok_and(|shm| shm.dev() != Path::new("/dev").metadata().unwrap().dev()) && std::fs::write(&on_shm, "x").is_ok() {
        let mode = places.mode(&on_shm);
        std::fs::remove_file(&on_shm).unwrap();
        assert_eq!(mode, MoveMode::Copy);
    } else {
        eprintln!("skipped: /dev/shm is no disk of its own");
    }
}

/// Pill, and all it runs, has the umask it was started with, not one of the
/// helper's: on the way to the copy, and on the way back.
#[test]
fn what_the_helper_opens_has_the_persons_umask() {
    use std::os::unix::process::CommandExt;
    for (mask, works) in [(0o022, true), (0o027, true), (0o022, false), (0o002, false)] {
        let home = Home::new(&format!("umask-{mask:o}-{works}"));
        let original = home.at("home/Downloads/Pill.AppImage");
        write_program(&original, &format!("#!/bin/sh\numask >>'{}'\n", home.at("ran").display()));
        let service = home.up(&original, "1.0.1");
        added(&service);
        if !works {
            std::fs::set_permissions(home.places().canonical, std::fs::Permissions::from_mode(0o644)).unwrap();
        }
        let mut helper = service.reopen_command(gone_pid(), None, SWAP_TRIES);
        // SAFETY: `umask` is safe to call between fork and exec.
        unsafe {
            helper.pre_exec(move || {
                libc::umask(mask);
                Ok(())
            });
        }
        assert_eq!(helper.status().unwrap().success(), works);
        until("one of the two opens", || !home.ran().is_empty());
        assert_eq!(u32::from_str_radix(home.ran().trim(), 8).unwrap(), mask, "works: {works}");
        // What it writes for all to read is that whatever the mask, and its own stays its own.
        if works {
            assert_eq!(mode_of(&home.entry()), 0o644);
        } else {
            assert_eq!(mode_of(&service.dir), 0o700);
        }
    }
}

/// Taken out of the menu, a newer copy is still there: an older one opened
/// after never takes its place, and only gives it its entry back.
#[test]
fn a_copy_there_is_never_replaced_by_an_older_one() {
    let home = Home::new("downgrade");
    let canonical = home.places().canonical;
    added(&home.up(&home.image("home/Applications/new.AppImage", "new"), "1.0.2"));
    let new = home.up(&canonical, "1.0.2");
    new.remove().unwrap();
    let there = (std::fs::read(&canonical).unwrap(), canonical.metadata().unwrap().ino());
    let unchanged = || (std::fs::read(&canonical).unwrap(), canonical.metadata().unwrap().ino()) == there;
    let old = home.image("home/Downloads/Pill-v1.0.1.AppImage", "old");
    for version in ["1.0.1", "1.0.2"] {
        let service = home.up(&old, version);
        service.keep_prompt(&mut lock(&service.inner), |prompt| *prompt = Prompt::default()).unwrap();
        let state = service.state();
        assert_eq!((state.state, state.copy_there, state.other_copy, state.other_version.as_deref(), state.can_replace), (Standing::NotAdded, true, false, Some("1.0.2"), false), "{version}");
        assert!(!state.prompt, "no card on Home for it");
        let state = added(&service);
        assert_eq!((state.state, state.just_added, state.error_code, state.copy_there), (Standing::OtherCopy, true, None, false), "{version}");
        assert!(unchanged() && old.exists() && !service.ready_to_restart().unwrap().1, "{version}");
        assert!(std::fs::read_to_string(home.entry()).unwrap().contains("X-AppImage-Version=1.0.2\n"));
        assert_eq!(service.updater.swaps(), Some(old.clone()), "this one is still the one that runs");
        assert!(!service.dir.join(PENDING_FILE).exists() && !service.dir.join(UNDO).exists());
        std::fs::remove_file(home.entry()).unwrap();
    }
    // A newer one takes its place, as ever, and its prompt is there.
    let service = home.up(&old, "1.0.3");
    assert_eq!((service.state().copy_there, service.state().prompt), (false, true));
    assert_eq!(added(&service).state, Standing::RestartPending);
    assert!(std::fs::read_to_string(&canonical).unwrap().contains("echo old"));
    // It does not open: the one before is back, and is still known for what it is.
    std::fs::set_permissions(&canonical, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!service.reopen_command(gone_pid(), None, SWAP_TRIES).status().unwrap().success());
    assert!(unchanged());
    assert_eq!(home.up(&old, "1.0.1").state().other_version.as_deref(), Some("1.0.2"));
}

/// A file nobody can tell the version of is the person's: it stays, and its
/// entry says none.
#[test]
fn a_copy_of_no_known_version_is_never_replaced() {
    let home = Home::new("unknown");
    let canonical = home.image("home/.local/bin/Pill.AppImage", "whose");
    let old = home.image("home/Downloads/Pill.AppImage", "x");
    let service = home.up(&old, "9.9.9");
    let state = service.state();
    assert_eq!((state.copy_there, state.other_version, state.prompt), (true, None, false));
    let state = added(&service);
    assert_eq!((state.state, state.other_version, state.can_replace), (Standing::OtherCopy, None, false));
    assert!(std::fs::read_to_string(&canonical).unwrap().contains("whose") && old.exists());
    assert!(!std::fs::read_to_string(home.entry()).unwrap().contains(VERSION_KEY));
    // Opened from there, it says its own; another put in its place since is not known by it.
    home.up(&canonical, "1.0.0");
    assert_eq!(home.up(&old, "1.0.1").state().other_version.as_deref(), Some("1.0.0"));
    std::fs::remove_file(home.entry()).unwrap();
    home.image("home/.local/bin/Pill.AppImage", "another");
    assert_eq!((home.up(&old, "9.9.9").state().copy_there, home.up(&old, "9.9.9").state().other_version), (true, None));
}

/// Another file put there between the press and the copy's end is not what the
/// press was about.
#[test]
fn a_file_that_came_meanwhile_is_not_replaced() {
    let home = Home::new("meanwhile");
    let service = home.up(&home.image("home/Downloads/Pill.AppImage", "x"), "1.0.1");
    let canonical = home.image("home/.local/bin/Pill.AppImage", "came since");
    let failure = service.put(&Plan { version: Some("1.0.1".into()), ..Plan::default() }, &mut |_| {}).unwrap_err();
    assert_eq!(failure.code, Code::Other);
    assert!(std::fs::read_to_string(&canonical).unwrap().contains("came since"));
    assert!(!home.entry().exists() && !home.places().part().exists());
}

/// The entry gone before the restart: Pill is updated, and opens again, where
/// it runs from.
#[test]
fn with_the_entry_gone_the_updater_swaps_what_runs() {
    let home = Home::new("entry-gone-update");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    let service = home.up(&original, "1.0.1");
    added(&service);
    assert_eq!(service.updater.swaps(), Some(home.places().canonical));
    assert!(service.reopens(true));
    std::fs::remove_file(home.entry()).unwrap();
    assert!(!service.reopens(true), "asked as Pill ends, with nothing read since");
    assert_eq!(service.updater.swaps(), Some(original));
}

/// The updater's swap goes on past the helper's patience: the file is in its
/// hands, so nothing is touched or started there.
#[test]
fn a_swap_that_goes_on_is_left_alone() {
    let home = Home::new("slow-swap");
    let original = home.image("home/Downloads/Pill.AppImage", "one of the two");
    let service = home.up(&original, "1.0.1");
    added(&service);
    let canonical = home.places().canonical;
    write_program(&canonical, &format!("#!/bin/sh\necho the copy >>'{}'\n", home.at("ran").display()));
    std::fs::write(update::old_of(&canonical), "the swap's").unwrap();
    let before = home.files();
    let mut swap = Command::new("sleep").arg("30").spawn().unwrap();
    let ended = service.reopen_command(gone_pid(), Some(swap.id()), 3).status().unwrap();
    until("the original opens", || !home.ran().is_empty());
    swap.kill().unwrap();
    swap.wait().unwrap();
    assert!(!ended.success());
    assert_eq!(home.ran(), "one of the two\n");
    assert_eq!(home.files(), before, "nothing taken back, and nothing deleted");
    assert_eq!(home.up(&original, "1.0.1").state().state, Standing::RestartPending, "it can be finished yet");
}

/// Pill ended after the copy was in place and before that was written down, and
/// was opened from the copy: the file it runs from is not taken from under it.
#[test]
fn a_cut_off_add_never_deletes_what_runs() {
    let home = Home::new("cut-off-running");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    added(&home.up(&original, "1.0.1"));
    let canonical = home.places().canonical;
    let dir = home.at("data/appimage-integration");
    std::fs::remove_file(dir.join(PENDING_FILE)).unwrap();
    assert!(dir.join(UNDO).join(JOURNAL_FILE).exists());
    let service = home.service(&canonical, "1.0.1");
    assert!(canonical.exists() && home.entry().exists());
    service.on_boot_healthy();
    assert_eq!(service.state().state, Standing::Added);
    assert!(canonical.exists() && original.exists() && !dir.join(UNDO).exists(), "it stands, and there is no word that the original is to go");
}

/// What an add could be taken back by cannot be let go: the add is not finished
/// half, so the next start never takes a finished one back.
#[test]
fn an_add_is_finished_whole_or_not_yet() {
    if root() {
        eprintln!("skipped: permissions stop nobody who is root");
        return;
    }
    let home = Home::new("unfinished");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    added(&home.up(&original, "1.0.1"));
    let canonical = home.places().canonical;
    let undo = home.at("data/appimage-integration/undo");
    std::fs::set_permissions(&undo, std::fs::Permissions::from_mode(0o500)).unwrap();
    let state = home.up(&canonical, "1.0.1").state();
    let pending = home.at("data/appimage-integration/pending-move.json").exists();
    std::fs::set_permissions(&undo, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(pending && original.exists() && !state.just_added);
    // And once it can be, it is.
    let state = home.up(&canonical, "1.0.1").state();
    assert_eq!((state.state, state.just_added), (Standing::Added, true));
    assert!(!original.exists() && canonical.exists());
}

/// An entry and an icon that are links go back as the links they were; what
/// cannot be kept is never replaced.
#[test]
fn what_was_there_goes_back_as_it_was() {
    let home = Home::new("links");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    let places = home.places();
    std::fs::create_dir_all(places.applications()).unwrap();
    std::fs::create_dir_all(places.icon().parent().unwrap()).unwrap();
    std::fs::write(home.at("home/mine.desktop"), "[Desktop Entry]\nExec=/nowhere\n").unwrap();
    symlink(home.at("home/mine.desktop"), places.entry()).unwrap();
    symlink("/nowhere/icon.png", places.icon()).unwrap();
    let service = home.up(&original, "1.0.1");
    // By the helper, and by the service itself.
    for by_helper in [true, false] {
        assert_eq!(added(&service).state, Standing::RestartPending);
        assert!(!places.entry().is_symlink());
        if by_helper {
            std::fs::set_permissions(&places.canonical, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!service.reopen_command(gone_pid(), None, SWAP_TRIES).status().unwrap().success());
        } else {
            service.take_back();
        }
        assert_eq!(std::fs::read_link(places.entry()).unwrap(), home.at("home/mine.desktop"), "by the helper: {by_helper}");
        assert_eq!(std::fs::read_link(places.icon()).unwrap(), Path::new("/nowhere/icon.png"));
    }
    std::fs::remove_file(places.entry()).unwrap();
    std::fs::write(places.entry(), vec![b'#'; ENTRY_MAX as usize + 1]).unwrap();
    assert_eq!(added(&service).error_code, Some("other"));
    assert_eq!(places.entry().metadata().unwrap().len(), ENTRY_MAX + 1);
    assert!(!places.canonical.exists());
}

/// A file that says it holds nothing and goes on for good (`/proc`, `/dev`) is
/// read no further than an entry goes.
#[test]
fn nothing_is_read_past_its_bound() {
    assert_eq!(read_whole(Path::new("/dev/zero"), 10).unwrap(), None, "no file at all");
    let home = Home::new("bound");
    std::fs::write(home.at("ten"), [b'a'; 10]).unwrap();
    assert_eq!(read_whole(&home.at("ten"), 10).unwrap(), Some(vec![b'a'; 10]));
    assert_eq!(read_whole(&home.at("ten"), 9).unwrap(), None);
    assert_eq!(read_whole(Path::new("/proc/self/environ"), 1).unwrap(), None, "though its size is said to be 0");
}

/// The desktop's `update-desktop-database` is run by its whole path, outside
/// the mount: never one in the AppImage, nor in the folder Pill or the menu's
/// file is in.
#[test]
fn the_menu_is_read_again_by_the_desktops_own_program_alone() {
    let home = Home::new("refresh-menu");
    let service = home.service(&home.image("home/Downloads/Pill.AppImage", "one"), "1.0.0");
    let name = "update-desktop-database";
    let (host, mount, beside, wrong, said) = (home.at("host"), home.at("mount"), home.at("home/.local/bin"), home.at("wrong"), home.at("said"));
    for folder in [&host, &mount.join("usr/bin"), &beside] {
        std::fs::create_dir_all(folder).unwrap();
    }
    for planted in [&mount.join("usr/bin"), &beside] {
        write_program(&planted.join(name), &format!("#!/bin/sh\n: >'{}'\n", wrong.display()));
    }
    write_program(&host.join(name), &format!("#!/bin/sh\n{{ pwd -P; echo \"$PATH\"; echo \"${{LD_LIBRARY_PATH-none}}\"; printf '%s\\n' \"$@\"; }} >'{}'\n", said.display()));
    let (h, m) = (host.display(), mount.display());
    let refresh = |path: String| {
        let vars = [("APPDIR", m.to_string()), ("PATH", path), ("LD_LIBRARY_PATH", format!("{m}/usr/lib/:"))];
        service.refresh_menu_as(&ThisProcess::of(vars.map(|(name, value)| (name.into(), value.into())), Some(&mount.join("usr/bin/pill-desktop"))));
    };
    for path in [format!("{m}/usr/bin:{h}:/usr/bin:/bin"), format!(":{h}:/usr/bin:/bin"), format!(".:{m}/usr/bin/::{h}:/usr/bin:/bin:")] {
        refresh(path.clone());
        assert_eq!(std::fs::read_to_string(&said).unwrap(), format!("/\n{h}:/usr/bin:/bin\nnone\n{}\n", home.places().applications().display()), "{path}");
        std::fs::remove_file(&said).unwrap();
        assert!(!wrong.exists(), "{path}");
    }
    // The desktop has none: nothing is run.
    refresh(format!("{m}/usr/bin:.:{}", home.at("none").display()));
    assert!(!wrong.exists() && !said.exists());
}

/// The helper that opens the copy, and what it opens, have nothing of the
/// mount, and none of the programs and libraries that lie beside the copy, where
/// a person has the folder they are in on their `PATH` and `LD_LIBRARY_PATH`.
#[test]
fn the_helper_runs_nothing_from_beside_the_copy() {
    const PLANTED: &str = "PILL_TEST_PLANTED";
    if let Some((planted, mount)) = std::env::var_os(PLANTED).map(PathBuf::from).zip(in_mount()) {
        let home = Home::new("beside");
        let original = home.image("home/Downloads/Pill.AppImage", "original");
        let ran = home.at("ran").display().to_string();
        write_program(&original, &format!("#!/bin/sh\n{{ pwd; echo \"$PATH\"; echo \"${{APPDIR-none}} ${{APPIMAGE-none}} ${{LD_LIBRARY_PATH-none}}\"; }} >'{ran}.part' && mv '{ran}.part' '{ran}'\n"));
        let service = home.up(&original, "1.0.1");
        assert_eq!(added(&service).state, Standing::RestartPending);
        let canonical = home.places().canonical;
        let beside = canonical.parent().unwrap();
        // Every program the script starts by its bare name.
        for name in ["basename", "chmod", "cp", "dirname", "mv", "rm", "sed", "sleep"] {
            plant_program(&beside.join(name), &planted);
        }
        assert!(Command::new("/bin/sh").args(["-c", "dirname /a/b"]).current_dir(beside).status().unwrap().success());
        std::fs::remove_file(planted.join("dirname")).expect("what this is for");
        plant_libc(beside);
        let opened = |how: &str| {
            until(how, || home.at("ran").is_file());
            assert_eq!(home.ran(), format!("/\n/usr/bin:/bin\nnone none {}\n", own_libraries(&mount)), "{how}");
            std::fs::remove_file(home.at("ran")).unwrap();
        };
        assert!(service.reopen_command(gone_pid(), None, SWAP_TRIES).status().unwrap().success());
        opened("the copy opens");
        // It does not: all the script does to give the original back.
        std::fs::set_permissions(&canonical, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!service.reopen_command(gone_pid(), None, SWAP_TRIES).status().unwrap().success());
        opened("the original opens");
        assert!(!canonical.exists());
        return;
    }
    let home = Home::new("beside-mount");
    let (mount, planted) = (home.at("mount"), home.at("planted"));
    std::fs::create_dir_all(&planted).unwrap();
    let m = mount.display();
    for (path, libraries) in [
        (format!("{m}/usr/bin/:.:/usr/bin:/bin"), format!("{m}/usr/lib/:.")),
        (format!("../bin:{m}/usr/bin/:/usr/bin:/bin:./"), "../bin".to_owned()),
        (":/usr/bin:/bin".to_owned(), ":".to_owned()),
    ] {
        again_in_mount(&mount, module_path!(), "the_helper_runs_nothing_from_beside_the_copy", &[("PATH", path.clone()), ("LD_LIBRARY_PATH", libraries), (PLANTED, planted.display().to_string())]);
        assert_eq!(std::fs::read_dir(&planted).unwrap().flatten().map(|entry| entry.file_name()).collect::<Vec<_>>(), [""; 0], "{path}");
    }
}

/// `$APPDIR` by a link: the mount's own folders are left out by either name.
#[test]
fn a_mount_named_by_a_link_is_left_out_too() {
    let home = Home::new("mount-link");
    std::fs::create_dir_all(home.at("mount/usr/share")).unwrap();
    std::fs::create_dir_all(home.at("mount/usr/bin")).unwrap();
    symlink(home.at("mount"), home.at("mounted")).unwrap();
    for (appdir, inside) in [("mounted", "mount"), ("mount", "mounted")] {
        let list = |last: &str| std::env::join_paths([home.at(inside).join(last), PathBuf::from("/usr")]).unwrap();
        let vars = [("HOME", home.at("home").into_os_string()), ("APPDIR", home.at(appdir).into_os_string()), ("XDG_DATA_DIRS", list("usr/share")), ("PATH", list("usr/bin"))];
        let places = Places::of(|name| vars.iter().find(|(n, _)| *n == name).map(|(_, value)| value.clone())).unwrap();
        assert_eq!((places.data_dirs, places.path), (vec![PathBuf::from("/usr")], vec![PathBuf::from("/usr")]), "{appdir}");
    }
}

/// The updater at work is the updater's to say: said here, it would stay said
/// after it ended.
#[test]
fn the_updater_at_work_is_no_word_of_this_state() {
    let home = Home::new("busy");
    let service = home.up(&home.image("home/Downloads/Pill.AppImage", "x"), "1.0.1");
    let held = service.updater.hold().unwrap();
    assert!(!service.state().busy && !service.dismiss("later").unwrap().busy);
    assert_eq!(service.add().unwrap_err(), BUSY, "and nothing is added beside it all the same");
    drop(held);
}

/// The versions kept of the files that were at the menu's place.
fn versions(home: &Home) -> Vec<String> {
    read_json::<Vec<Known>>(&home.at("data/appimage-integration").join(INSTALLED_FILE)).unwrap_or_default().into_iter().map(|known| known.version).collect()
}

/// However often a newer copy is tried and does not stand, the one there keeps
/// its version, by which a newer one may still take its place.
#[test]
fn tries_taken_back_never_push_out_the_version_there() {
    let home = Home::new("tries");
    let canonical = home.places().canonical;
    added(&home.up(&home.image("home/Applications/old.AppImage", "older"), "1.0.1"));
    // In no menu: only what is kept says its version.
    home.up(&canonical, "1.0.1").remove().unwrap();
    let there = canonical.metadata().unwrap().ino();
    let download = home.image("home/Downloads/Pill.AppImage", "newer");
    let tried = |what: &str| {
        let state = home.up(&download, "1.0.2").state();
        assert_eq!((state.other_version.as_deref(), state.copy_there), (Some("1.0.1"), false), "{what}");
        assert_eq!((versions(&home), canonical.metadata().unwrap().ino()), (vec!["1.0.1".to_owned()], there), "{what}");
    };
    for n in 0..=KNOWN_MOST {
        // It does not open: the helper takes it back.
        let service = home.up(&download, "1.0.2");
        assert_eq!(added(&service).state, Standing::RestartPending, "{n}");
        assert_eq!(versions(&home), ["1.0.2", "1.0.1"], "both, until it has come up");
        std::fs::set_permissions(&canonical, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!service.reopen_command(gone_pid(), None, SWAP_TRIES).status().unwrap().success());
        tried(&format!("not opened, {n}"));
        // Pill ends before it is finished: the next start takes it back.
        assert_eq!(added(&home.up(&download, "1.0.2")).state, Standing::RestartPending, "{n}");
        std::fs::remove_file(home.at("data/appimage-integration").join(PENDING_FILE)).unwrap();
        tried(&format!("cut off, {n}"));
    }
}

/// Where a file cannot be asked about, no version is dropped for it.
#[test]
fn a_file_that_cannot_be_read_keeps_its_version() {
    let home = Home::new("unread");
    let canonical = home.places().canonical;
    added(&home.up(&home.image("home/Applications/old.AppImage", "older"), "1.0.1"));
    let service = home.up(&canonical, "1.0.1");
    std::fs::rename(&canonical, home.at("aside")).unwrap();
    symlink(&canonical, &canonical).unwrap();
    service.forget_gone();
    assert_eq!(versions(&home), ["1.0.1"]);
    std::fs::remove_file(&canonical).unwrap();
    service.forget_gone();
    assert!(versions(&home).is_empty(), "gone, it is");
}

/// A reboot may give the disk another number: the original is the same file
/// all the same. Another file is not, whatever its disk says.
#[test]
fn an_original_is_known_by_more_than_its_disks_number() {
    type Change = fn(&mut Pending);
    let changes: [(&str, Change, bool); 4] = [
        ("the disk's number", |_| {}, true),
        ("and the file's", |pending| pending.ino += 1, false),
        ("and what is in it", |pending| pending.sha256 = "0".repeat(64), false),
        ("and whose it is", |pending| pending.uid += 1, false),
    ];
    for (n, (what, change, goes)) in changes.into_iter().enumerate() {
        let home = Home::new(&format!("reboot-{n}"));
        let original = home.image("home/Downloads/Pill.AppImage", "x");
        assert_eq!(added(&home.up(&original, "1.0.1")).state, Standing::RestartPending);
        let kept = home.at("data/appimage-integration").join(PENDING_FILE);
        let mut pending: Pending = read_json(&kept).unwrap();
        pending.dev += 1;
        change(&mut pending);
        std::fs::write(&kept, serde_json::to_vec(&pending).unwrap()).unwrap();
        let state = home.up(&home.places().canonical, "1.0.1").state();
        assert_eq!((state.just_added, state.original_kept.is_none(), original.exists()), (true, goes, !goes), "{what}");
    }
}

/// The updater is let go only once it knows the new file (Review 1, Minor 7):
/// free before, it could swap the one Pill is about to leave.
#[test]
fn the_updater_is_held_until_it_knows_the_new_file() {
    let home = Home::new("held-until");
    let original = home.image("home/Downloads/Pill.AppImage", "x");
    let service = home.up(&original, "1.0.1");
    let held: Arc<Mutex<Vec<bool>>> = Arc::default();
    let (into, updater) = (held.clone(), Arc::downgrade(&service.updater));
    // Told as its file changes, and of nothing else here.
    service.updater.on_state(move |_| lock(&into).push(updater.upgrade().unwrap().is_held()));
    assert_eq!(added(&service).state, Standing::RestartPending);
    assert_eq!(*lock(&held), [true]);
    assert_eq!(service.updater.swaps(), Some(home.places().canonical));
    until("it is let go", || service.updater.hold().is_some());
}
