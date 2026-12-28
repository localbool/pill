//! Programs the tests write and then run, themselves among them.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

/// Writes a program at `path`, through a process of its own: this one never
/// has it open to write, so no program another test starts meanwhile holds
/// it open too and keeps it "busy" to run (`ETXTBSY`).
pub fn write_program(path: &Path, text: &str) {
    let mut writer = Command::new("/bin/sh").args(["-c", "cat >\"$1\" && chmod 755 \"$1\"", "sh"]).arg(path).stdin(Stdio::piped()).spawn().unwrap();
    writer.stdin.take().unwrap().write_all(text.as_bytes()).unwrap();
    assert!(writer.wait().unwrap().success(), "{}", path.display());
}

/// A program planted at `path`: it notes that it was run, by its name in
/// `ran`, and is then the system's own of that name, so what started it goes on.
#[cfg(target_os = "linux")]
pub fn plant_program(path: &Path, ran: &Path) {
    let name = path.file_name().unwrap().to_str().unwrap();
    write_program(path, &format!("#!/bin/sh\n: >'{}/{name}'\nPATH=/usr/bin:/bin\nexec {name} \"$@\"\n", ran.display()));
}

/// In a test [`again_in_mount`] runs: the mount.
#[cfg(target_os = "linux")]
pub fn in_mount() -> Option<std::path::PathBuf> {
    std::env::var_os(MOUNT).map(Into::into)
}

#[cfg(target_os = "linux")]
const MOUNT: &str = "PILL_TEST_MOUNT";

/// Runs the test `name` of `module` (its `module_path!`) again, in a process of
/// its own that is as Pill in an AppImage mounted at `mount`: started from in
/// there, with what `AppRun` leaves and `vars` over it. So what it starts goes
/// by its real variables and its real `current_exe`.
#[cfg(target_os = "linux")]
pub fn again_in_mount(mount: &Path, module: &str, name: &str, vars: &[(&str, String)]) {
    let exe = mount.join("usr/bin/pill-desktop");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    // Put there by a program of its own, as in `write_program`.
    let put = "[ -e \"$2\" ] || ln \"$1\" \"$2\" 2>/dev/null || cp \"$1\" \"$2\"";
    assert!(Command::new("/bin/sh").args(["-c", put, "sh"]).args([&std::env::current_exe().unwrap(), &exe]).status().unwrap().success());
    let (_, module) = module.split_once("::").unwrap();
    let m = mount.display();
    let out = Command::new(&exe)
        .args(["--exact", &format!("{module}::{name}"), "--nocapture"])
        .env(MOUNT, mount)
        .env("APPDIR", mount)
        .env("APPIMAGE", "/home/a/Pill.AppImage")
        .env("ARGV0", "Pill.AppImage")
        .env("OWD", "/home/a")
        .env("PATH", format!("{m}/usr/bin/:{m}/usr/sbin/:/usr/local/bin:/usr/bin:/bin"))
        .env("LD_LIBRARY_PATH", format!("{m}/usr/lib/:{m}/usr/lib/x86_64-linux-gnu/:"))
        .envs(vars.iter().map(|(name, value)| (name, value)))
        .output()
        .unwrap();
    assert!(out.status.success() && String::from_utf8_lossy(&out.stdout).contains("1 passed"), "{out:?}");
}
