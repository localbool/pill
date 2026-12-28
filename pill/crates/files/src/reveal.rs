//! A file or folder shown in the desktop's own file manager, selected in
//! its folder: Finder on macOS, Explorer on Windows, and on a Linux desktop
//! the file manager that answers `org.freedesktop.FileManager1` (else its
//! folder opened with `xdg-open`).
//!
//! No shell is ever run: each program is started with its arguments one by
//! one, so nothing in a path is read as a command. Each is waited on for at
//! most [`WAIT`]: a file manager that hangs never holds the node's worker.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

/// The longest a reveal waits for the program that shows it.
pub const WAIT: Duration = Duration::from_secs(5);
/// How often a program started is looked at to see whether it ended.
const POLL: Duration = Duration::from_millis(25);

/// What a path that is not there is refused with.
pub const MISSING: &str = "that path does not exist";

/// Whether this machine has a desktop to show a path on: always on macOS
/// and Windows; on Linux only with a display (`DISPLAY` or
/// `WAYLAND_DISPLAY` set, not empty), so a headless server never says it
/// can; on any other system, never.
pub fn can_reveal_on_this_host() -> bool {
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        return true;
    }
    if cfg!(target_os = "linux") {
        return has_display(std::env::var_os("DISPLAY").as_deref(), std::env::var_os("WAYLAND_DISPLAY").as_deref());
    }
    false
}

/// Whether either display variable is set and not empty.
pub fn has_display(x11: Option<&std::ffi::OsStr>, wayland: Option<&std::ffi::OsStr>) -> bool {
    x11.is_some_and(|v| !v.is_empty()) || wayland.is_some_and(|v| !v.is_empty())
}

/// A path as named, checked and resolved: not empty, no NUL or other
/// control character, `~` expanded, absolute, and there (links followed).
/// The path as it is shown ([`crate::canonical`]).
pub fn resolve(raw_path: &str) -> Result<PathBuf, String> {
    if raw_path.trim().is_empty() {
        return Err("name the path to show".into());
    }
    if raw_path.chars().any(char::is_control) {
        return Err("a path may not hold a control character".into());
    }
    let expanded = crate::expand(raw_path);
    if !expanded.is_absolute() {
        return Err("name a full path, or one under ~".into());
    }
    match crate::canonical(&expanded) {
        Ok(path) => Ok(path),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Err(MISSING.into()),
        Err(err) => Err(format!("{}: {err}", expanded.display())),
    }
}

/// Shows `raw_path` (absolute, or under `~`) in the desktop's file
/// manager, selected in its folder. Blocking, for at most a few times
/// [`WAIT`]. The path shown, resolved, on success.
pub fn reveal_path(raw_path: &str) -> Result<String, String> {
    if !can_reveal_on_this_host() {
        return Err("this machine has no desktop to show it on".into());
    }
    let path = resolve(raw_path)?;
    show(&path)?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(target_os = "macos")]
fn show(path: &Path) -> Result<(), String> {
    // `-R`: reveal in Finder, a folder selected in its parent as a file is.
    // By its full path: never another `open` found first on `PATH`.
    let mut open = Command::new("/usr/bin/open");
    open.arg("-R").arg("--").arg(path);
    match run_for(open, WAIT).map_err(|err| format!("Finder could not be asked: {err}"))? {
        Ran::Exited(status) if status.success() => Ok(()),
        Ran::Exited(status) => Err(format!("Finder could not show it ({status})")),
        // Still going: Finder was asked; it shows it once it can.
        Ran::Running(child) => {
            reap(child);
            Ok(())
        }
    }
}

#[cfg(target_os = "windows")]
fn show(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // Explorer reads its own command line, not as C programs do: the
    // switch and the path in quotes, as one, exactly (`/select,"C:\a b"`),
    // never quoted whole. A Windows path holds no `"`, so it cannot end
    // the quotes early; nothing is run through `cmd`.
    let shown = path.to_string_lossy();
    if shown.contains('"') {
        return Err("a path may not hold a quote".into());
    }
    let mut explorer = Command::new("explorer.exe");
    explorer.raw_arg(explorer_select(&shown));
    // Explorer hands the window to the one already running and ends,
    // often with 1 when it worked: once it started, it was asked.
    match run_for(explorer, WAIT).map_err(|err| format!("Explorer could not be asked: {err}"))? {
        Ran::Exited(_) => Ok(()),
        Ran::Running(child) => {
            reap(child);
            Ok(())
        }
    }
}

/// One of the desktop's own programs, looked for in the absolute entries of
/// `search` (a `PATH`) alone and started by its whole path. `xdg-open` is a
/// script that starts others by their bare names: it is given those entries
/// alone too, and stands in `/`, where nobody else puts files, so nothing in
/// the folder this process stands in is ever taken for one of them.
#[cfg(target_os = "linux")]
fn desktop_program(name: &str, search: &std::ffi::OsStr) -> Command {
    let mut command = Command::new(pill_git_confine::resolved_in(Path::new(name), search));
    command.env("PATH", pill_git_confine::absolute_only(search)).current_dir("/");
    command
}

#[cfg(target_os = "linux")]
fn show(path: &Path) -> Result<(), String> {
    show_by(path, &std::env::var_os("PATH").unwrap_or_default())
}

/// [`show`], by the programs `search` (a `PATH`) has.
#[cfg(target_os = "linux")]
fn show_by(path: &Path, search: &std::ffi::OsStr) -> Result<(), String> {
    // The desktop's file manager, selected in its folder: Nautilus,
    // Dolphin, Nemo, Caja and Thunar answer FileManager1.
    let mut gdbus = desktop_program("gdbus", search);
    gdbus.args(show_items_args(path));
    let shown = match run_for(gdbus, WAIT) {
        Ok(Ran::Exited(status)) => status.success(),
        Ok(Ran::Running(mut child)) => {
            let _ = child.kill();
            reap(child);
            false
        }
        Err(_) => false,
    };
    if shown {
        return Ok(());
    }
    // None answers: its folder opened by the desktop's default.
    let folder = folder_of(path);
    let mut xdg = desktop_program("xdg-open", search);
    xdg.arg(folder);
    match run_for(xdg, WAIT).map_err(|err| format!("the folder could not be opened: {err}"))? {
        Ran::Exited(status) if status.success() => Ok(()),
        Ran::Exited(status) => Err(format!("the folder could not be opened ({status})")),
        // Some desktops keep `xdg-open` running with the window: it opened.
        Ran::Running(child) => {
            reap(child);
            Ok(())
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn show(_path: &Path) -> Result<(), String> {
    Err("this machine has no desktop to show it on".into())
}

/// The folder `xdg-open` opens for a path: the path itself when it is a
/// folder, else the folder it is in.
pub fn folder_of(path: &Path) -> &Path {
    if path.is_dir() { path } else { path.parent().unwrap_or(path) }
}

/// `gdbus`'s arguments that ask the session's file manager to show one
/// path selected (`org.freedesktop.FileManager1.ShowItems`). The URI is
/// all percent-encoded but for unreserved characters and `/`, so the
/// GVariant text it sits in (`['file:///…']`) can never be ended early.
pub fn show_items_args(path: &Path) -> Vec<String> {
    vec![
        "call".into(),
        "--session".into(),
        "--timeout".into(),
        WAIT.as_secs().to_string(),
        "--dest".into(),
        "org.freedesktop.FileManager1".into(),
        "--object-path".into(),
        "/org/freedesktop/FileManager1".into(),
        "--method".into(),
        "org.freedesktop.FileManager1.ShowItems".into(),
        format!("['{}']", file_uri(path)),
        // The startup id: none (an empty GVariant string).
        "''".into(),
    ]
}

/// `/select,"<path>"`: Explorer's switch that shows a path selected.
pub fn explorer_select(path: &str) -> String {
    format!("/select,\"{path}\"")
}

/// A `file://` URI of an absolute path: every byte but the unreserved
/// ones (`A-Z a-z 0-9 - . _ ~`) and `/` percent-encoded, as UTF-8 (on
/// Unix, the path's own bytes).
pub fn file_uri(path: &Path) -> String {
    let mut uri = String::from("file://");
    for &byte in path_bytes(path).as_ref() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'/') {
            uri.push(byte as char);
        } else {
            uri.push_str(&format!("%{byte:02X}"));
        }
    }
    uri
}

#[cfg(unix)]
fn path_bytes(path: &Path) -> std::borrow::Cow<'_, [u8]> {
    use std::os::unix::ffi::OsStrExt;
    std::borrow::Cow::Borrowed(path.as_os_str().as_bytes())
}

#[cfg(not(unix))]
fn path_bytes(path: &Path) -> std::borrow::Cow<'_, [u8]> {
    // `C:\a` as `/C:/a`, the way a file URI names a Windows path.
    let text = path.to_string_lossy().replace('\\', "/");
    let text = if text.starts_with('/') { text } else { format!("/{text}") };
    std::borrow::Cow::Owned(text.into_bytes())
}

/// How a program started went within its time.
pub enum Ran {
    Exited(ExitStatus),
    /// It had not ended when its time ran out.
    Running(Child),
}

/// Runs a program (never through a shell), its input and output closed,
/// waiting at most `limit` for it to end.
pub fn run_for(mut command: Command, limit: Duration) -> std::io::Result<Ran> {
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    let until = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(Ran::Exited(status)),
            Ok(None) => {}
            // It can no longer be looked at: stopped and reaped, never
            // left running unwatched.
            Err(err) => {
                let _ = child.kill();
                reap(child);
                return Err(err);
            }
        }
        let now = Instant::now();
        if now >= until {
            return Ok(Ran::Running(child));
        }
        std::thread::sleep(POLL.min(until - now));
    }
}

/// Waits for a program left running on a thread of its own, so it never
/// lingers as a zombie once it ends.
pub fn reap(mut child: Child) {
    let _ = std::thread::Builder::new().name("pill-reveal-reap".into()).spawn(move || {
        let _ = child.wait();
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn a_display_is_one_that_is_set_and_not_empty() {
        assert!(!has_display(None, None));
        assert!(!has_display(Some(OsStr::new("")), Some(OsStr::new(""))));
        assert!(has_display(Some(OsStr::new(":0")), None));
        assert!(has_display(None, Some(OsStr::new("wayland-0"))));
        assert!(has_display(Some(OsStr::new("")), Some(OsStr::new("wayland-1"))));
    }

    #[test]
    fn this_host_can_reveal_as_its_system_says() {
        let can = can_reveal_on_this_host();
        if cfg!(any(target_os = "macos", target_os = "windows")) {
            assert!(can);
        } else if cfg!(target_os = "linux") {
            assert_eq!(can, has_display(std::env::var_os("DISPLAY").as_deref(), std::env::var_os("WAYLAND_DISPLAY").as_deref()));
        } else {
            assert!(!can);
        }
    }

    #[test]
    fn an_empty_path_or_one_with_a_control_character_is_refused_before_the_disk() {
        for bad in ["", "   ", "\t"] {
            assert_eq!(resolve(bad).unwrap_err(), "name the path to show", "{bad:?}");
        }
        for bad in ["/tmp/a\0b", "/tmp/a\nb", "/tmp/a\rb", "/tmp/\u{1b}[31m", "/tmp/a\u{7f}", "~/x\n", "/tmp/a\tb"] {
            assert_eq!(resolve(bad).unwrap_err(), "a path may not hold a control character", "{bad:?}");
            assert!(reveal_path(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_relative_path_is_refused() {
        for bad in ["relative/file.txt", "./x", "..", "-R"] {
            assert_eq!(resolve(bad).unwrap_err(), "name a full path, or one under ~", "{bad:?}");
        }
    }

    #[test]
    fn a_missing_path_says_it_does_not_exist() {
        let dir = std::env::temp_dir().join(format!("pill-reveal-missing-{}", std::process::id()));
        let missing = dir.join("not here.txt");
        assert_eq!(resolve(&missing.to_string_lossy()).unwrap_err(), MISSING);
    }

    #[test]
    fn a_path_there_is_resolved_with_links_followed() {
        let dir = std::env::temp_dir().join(format!("pill-reveal-there-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("in side")).unwrap();
        let file = dir.join("in side").join("a 'b' [c].txt");
        std::fs::write(&file, b"x").unwrap();
        let resolved = resolve(&file.to_string_lossy()).unwrap();
        assert_eq!(resolved, crate::canonical(&file).unwrap());
        // `..` inside the path is resolved away.
        let climbed = dir.join("in side").join("..").join("in side").join("a 'b' [c].txt");
        assert_eq!(resolve(&climbed.to_string_lossy()).unwrap(), resolved);
        assert_eq!(folder_of(&resolved), crate::canonical(&dir.join("in side")).unwrap());
        assert_eq!(folder_of(&crate::canonical(&dir).unwrap()), crate::canonical(&dir).unwrap());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_file_uri_encodes_all_but_unreserved_characters_and_slashes() {
        assert_eq!(file_uri(Path::new("/home/ana/notes.txt")), "file:///home/ana/notes.txt");
        assert_eq!(file_uri(Path::new("/home/ana/My Files/a b.txt")), "file:///home/ana/My%20Files/a%20b.txt");
        assert_eq!(file_uri(Path::new("/tmp/it's \"q\".md")), "file:///tmp/it%27s%20%22q%22.md");
        assert_eq!(file_uri(Path::new("/tmp/a#b?c%d&e;f")), "file:///tmp/a%23b%3Fc%25d%26e%3Bf");
        assert_eq!(file_uri(Path::new("/tmp/back\\slash,[x]{y}")), "file:///tmp/back%5Cslash%2C%5Bx%5D%7By%7D");
        assert_eq!(file_uri(Path::new("/tmp/~keep-._")), "file:///tmp/~keep-._");
        // Unicode as its UTF-8 bytes.
        assert_eq!(file_uri(Path::new("/tmp/café/日本")), "file:///tmp/caf%C3%A9/%E6%97%A5%E6%9C%AC");
        assert_eq!(file_uri(Path::new("/tmp/😀")), "file:///tmp/%F0%9F%98%80");
    }

    #[cfg(unix)]
    #[test]
    fn show_items_never_lets_a_path_out_of_its_gvariant_string() {
        let args = show_items_args(Path::new("/tmp/it's'], 'x\\y.txt"));
        assert_eq!(args[0], "call");
        assert!(args.windows(2).any(|w| w[0] == "--method" && w[1] == "org.freedesktop.FileManager1.ShowItems"));
        assert!(args.windows(2).any(|w| w[0] == "--timeout" && w[1] == "5"));
        let items = &args[args.len() - 2];
        assert_eq!(items, "['file:///tmp/it%27s%27%5D%2C%20%27x%5Cy.txt']");
        // One quote at each end of the one string, no other.
        assert_eq!(items.matches('\'').count(), 2);
        assert_eq!(args.last().unwrap(), "''");
    }

    /// Neither program, nor one `xdg-open` starts by its bare name, is taken
    /// from the folder this process, or the program, stands in.
    #[cfg(target_os = "linux")]
    #[test]
    fn the_desktops_programs_are_never_ones_planted_in_the_current_folder() {
        let dir = std::env::temp_dir().join(format!("pill-reveal-planted-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (host, planted, ran, said) = (dir.join("host"), dir.join("planted"), dir.join("ran"), dir.join("said"));
        // Written by a shell of its own: one this process has open to write
        // (or a child another test starts just then) cannot be run.
        let program = |at: &Path, body: &str| {
            std::fs::create_dir_all(at.parent().unwrap()).unwrap();
            let wrote = Command::new("/bin/sh").args(["-c", "printf '#!/bin/sh\\n%s\\n' \"$2\" >\"$1\" && chmod 755 \"$1\"", "sh"]).arg(at).arg(body).status().unwrap();
            assert!(wrote.success(), "{}", at.display());
        };
        program(&host.join("gdbus"), "exit 1");
        program(&host.join("xdg-open"), &format!("pill-helper; {{ pwd -P; echo \"$PATH\"; printf '%s\\n' \"$@\"; }} >'{}'", said.display()));
        for name in ["gdbus", "xdg-open", "pill-helper"] {
            program(&planted.join(name), &format!(": >'{}'", ran.display()));
        }
        let file = dir.join("a b.txt");
        std::fs::write(&file, b"x").unwrap();
        let h = host.display();
        for search in [format!(":{h}:/usr/bin:/bin"), format!(".:{h}:/usr/bin:/bin:"), format!("../planted:{h}:/usr/bin:/bin:./")] {
            let search = OsStr::new(&search);
            // Stood in the planted folder, with the list as it was: what this is for.
            Command::new(host.join("xdg-open")).env("PATH", search).current_dir(&planted).stderr(Stdio::null()).status().unwrap();
            assert!(ran.exists(), "{search:?}");
            std::fs::remove_file(&ran).unwrap();
            // The same folder, with the list it is given.
            for name in ["gdbus", "xdg-open"] {
                let mut command = desktop_program(name, search);
                assert_eq!(command.get_program(), host.join(name));
                command.current_dir(&planted).stderr(Stdio::null()).status().unwrap();
                assert!(!ran.exists(), "{name} {search:?}");
            }
            std::fs::remove_file(&said).unwrap();
            // The whole of it: no file manager answers, and the folder is opened.
            show_by(&file, search).unwrap();
            assert_eq!(std::fs::read_to_string(&said).unwrap(), format!("/\n{h}:/usr/bin:/bin\n{}\n", dir.display()));
            assert!(!ran.exists(), "{search:?}");
        }
        // In no absolute entry, it is still no bare name.
        for search in ["", ":", ".", "planted"] {
            let command = desktop_program("gdbus", OsStr::new(search));
            assert_eq!(command.get_program(), "/usr/bin/gdbus", "{search:?}");
            assert!(command.get_envs().any(|(name, value)| name == "PATH" && value == Some(OsStr::new("/usr/bin:/bin"))), "{search:?}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn explorer_is_asked_with_the_path_quoted_after_its_switch() {
        assert_eq!(explorer_select(r"C:\Users\ana\My Files\a b.txt"), r#"/select,"C:\Users\ana\My Files\a b.txt""#);
    }

    #[test]
    fn a_program_is_waited_on_no_longer_than_its_time() {
        #[cfg(unix)]
        {
            match run_for(Command::new("true"), Duration::from_secs(5)).unwrap() {
                Ran::Exited(status) => assert!(status.success()),
                Ran::Running(_) => panic!("`true` ended at once"),
            }
            match run_for(Command::new("false"), Duration::from_secs(5)).unwrap() {
                Ran::Exited(status) => assert!(!status.success()),
                Ran::Running(_) => panic!("`false` ended at once"),
            }
            let mut sleep = Command::new("sleep");
            sleep.arg("30");
            let started = Instant::now();
            match run_for(sleep, Duration::from_millis(200)).unwrap() {
                Ran::Running(mut child) => {
                    assert!(started.elapsed() < Duration::from_secs(5));
                    child.kill().unwrap();
                    child.wait().unwrap();
                }
                Ran::Exited(_) => panic!("`sleep 30` was still going"),
            }
        }
        assert!(run_for(Command::new("pill-no-such-program-for-reveal"), Duration::from_secs(1)).is_err());
    }
}
