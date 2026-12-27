//! The Windows app's own update, once Pill has ended: a copy of Pill's own
//! program, kept in `shell-update/helper/` ([`HELPER`]), waits for it, runs
//! the staged installer (NSIS, for this user alone, silent: no administrator,
//! no question) and opens Pill again. The files' side of it, with what is
//! undone when, is [`crate::swap_dir`].
//!
//! The copy has a name of its own: the installer ends every `Pill.exe` this
//! user runs before it writes one. What it is to do is in `job.json` beside
//! it, so no path is ever quoted onto a command line, but the installer's own
//! `/D=`, which takes the rest of its line as it is.
//!
//! Windows ends every program when the person signs out or shuts down, this
//! helper among them, and quitting that way is a quit: the update goes in
//! then. So while a swap is under way the helper is also named in the user's
//! `RunOnce`: at the next sign-in it undoes what was cut short.

use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, WAIT_OBJECT_0};
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
use windows_sys::Win32::System::Registry::{RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ};
use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

use crate::swap_dir::{self, MAIN_PROGRAM};
use crate::update::{folder, keep_private, old_of, SWAP_FAILED, SWAP_REFUSED};
use crate::win_os::{CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW};

/// The helper's program. Never `Pill.exe`.
const HELPER: &str = "pill-swap.exe";
const JOB: &str = "job.json";
/// The helper's one argument, by what it is started for.
const DO: &str = "--pill-shell-swap";
/// As [`DO`], from `RunOnce`: whatever it was doing was cut short.
const RECOVER: &str = "--pill-shell-recover";

/// Where the installer says what it installed, and where (Tauri's template).
const INSTALLED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Pill";
const RUN_ONCE_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\RunOnce";
const RUN_ONCE_VALUE: &str = "PillShellUpdate";

/// How long Pill may take to end, as on the other systems.
const ENDS_IN: Duration = Duration::from_secs(60);
/// How long the installer may take.
const INSTALLS_IN: Duration = Duration::from_secs(600);

#[derive(Serialize, Deserialize)]
struct Job {
    /// The Pill to wait for.
    pid: u32,
    /// The app's data folder, for its log.
    data: PathBuf,
    target: PathBuf,
    relaunch: bool,
    /// None: the version before is put back.
    install: Option<Install>,
}

#[derive(Serialize, Deserialize)]
struct Install {
    /// The version there now, and the one that goes in.
    from: String,
    to: String,
    file: PathBuf,
    sha256: String,
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// A text value of this user's registry.
fn read_value(key: &str, value: &str) -> Option<String> {
    let (key, value) = (wide(key), wide(value));
    let mut buffer = vec![0u16; 32_768];
    let mut bytes = (buffer.len() * 2) as u32;
    // SAFETY: two NUL-terminated names, and a buffer as long as `bytes` says; the call ends the text with a NUL.
    let done = unsafe { RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buffer.as_mut_ptr().cast(), &mut bytes) };
    (done == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&buffer[..(bytes as usize / 2).saturating_sub(1)]))
}

fn write_value(key: &str, value: &str, text: &str) -> std::io::Result<()> {
    let (key, value, text) = (wide(key), wide(value), wide(text));
    // SAFETY: NUL-terminated names and text, and the text's own length in bytes.
    let done = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), REG_SZ, text.as_ptr().cast(), (text.len() * 2) as u32) };
    if done == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(std::io::Error::from_raw_os_error(done as i32))
    }
}

fn delete_value(key: &str, value: &str) {
    let (key, value) = (wide(key), wide(value));
    // SAFETY: two NUL-terminated names.
    unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr()) };
}

/// The folder `exe` was installed in by Pill's installer for this user alone:
/// the one its registry entry names, with its uninstaller in it. None for a
/// build run by hand, one unpacked from a tarball, and one another program
/// installed: nothing of theirs is Pill's to replace.
pub fn installed_folder(exe: &Path) -> Option<PathBuf> {
    let dir = exe.parent()?;
    let named = exe.file_name()?.to_str()?.eq_ignore_ascii_case(MAIN_PROGRAM);
    let said = read_value(INSTALLED_KEY, "InstallLocation")?;
    is_installed(dir, &said).then(|| dir.to_path_buf()).filter(|_| named)
}

/// Whether `dir` is the folder `said` names (in quotes, as the installer
/// writes it), and holds an uninstaller.
fn is_installed(dir: &Path, said: &str) -> bool {
    let said = said.trim().trim_matches('"');
    let same = || Some(crate::win_os::folder_id(dir).ok()? == crate::win_os::folder_id(Path::new(said)).ok()?);
    !said.is_empty() && dir.join("uninstall.exe").is_file() && same() == Some(true)
}

/// Starts the helper that puts `file` in at `target` once the process `pid`
/// has ended.
#[allow(clippy::too_many_arguments)]
pub fn install_after(pid: u32, data: &Path, target: &Path, from: &str, to: &str, file: &Path, sha256: &str, relaunch: bool) -> std::io::Result<Child> {
    let install = Install { from: from.into(), to: to.into(), file: file.into(), sha256: sha256.into() };
    start(Job { pid, data: data.into(), target: target.into(), relaunch, install: Some(install) })
}

/// Starts the helper that puts the version before back at `target`, once this
/// process has ended, and opens it.
pub fn put_back_after(data: &Path, target: &Path) -> std::io::Result<Child> {
    start(Job { pid: std::process::id(), data: data.into(), target: target.into(), relaunch: true, install: None })
}

fn start(job: Job) -> std::io::Result<Child> {
    let dir = folder(&job.data).join("helper");
    for dir in [&folder(&job.data), &dir] {
        crate::files_native::ensure_private_dir(dir).map_err(std::io::Error::other)?;
    }
    keep_private(&dir.join(JOB), &serde_json::to_vec(&job)?).map_err(|err| std::io::Error::other(err.to_string()))?;
    let helper = dir.join(HELPER);
    // Afresh each time, from the Pill that runs: never one an update before left there.
    let mut from = std::fs::File::open(std::env::current_exe()?)?;
    let mut to = crate::update::create_private(&helper)?;
    std::io::copy(&mut from, &mut to)?;
    to.sync_all()?;
    drop(to);
    let mut command = Command::new(&helper);
    // Not in the app's folder, nor in the stage, which goes.
    command.arg(DO).current_dir(&dir).creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
}

/// Opens the app at `target`, apart from this process.
pub fn open(target: &Path) -> std::io::Result<Child> {
    let mut command = Command::new(target.join(MAIN_PROGRAM));
    command.current_dir(target.parent().unwrap_or(target)).creation_flags(CREATE_NEW_PROCESS_GROUP);
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
}

/// At the very start of `main`: does the helper's work when this process is
/// the helper, and answers its exit code. None for every other start.
pub fn run_helper() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    let recover = match args.next()?.to_str()? {
        DO => false,
        RECOVER => true,
        _ => return None,
    };
    let job = std::env::current_exe().and_then(|exe| std::fs::read(exe.with_file_name(JOB))).ok().and_then(|bytes| serde_json::from_slice::<Job>(&bytes).ok());
    let Some(job) = job else { return Some(2) };
    Some(match if recover { job.recover() } else { job.run() } {
        Ok(()) => 0,
        Err(why) => {
            job.say(&why);
            1
        }
    })
}

impl Job {
    fn say(&self, line: &str) {
        crate::hub::say(&self.data, &format!("shell update: {line}"));
    }

    fn run(&self) -> Result<(), String> {
        // Nothing is touched of a Pill that still runs.
        if !ended(self.pid, ENDS_IN) {
            self.failed();
            return Err("Pill did not end; nothing was put in".into());
        }
        let done = match &self.install {
            Some(install) => self.put_in(install),
            None => self.put_back().map(|_| ()),
        };
        // Whatever came of it, an app is at `target`: a person who pressed
        // "Restart to update" is never left with none.
        if self.relaunch {
            if let Err(err) = open(&self.target) {
                self.say(&format!("Pill did not open again: {err}"));
            }
        }
        done
    }

    fn put_in(&self, install: &Install) -> Result<(), String> {
        let stage = install.file.parent().ok_or("the staged build is in no folder")?;
        // Held for as long as the installer runs, and nobody may write to it
        // or put another in its place meanwhile: what is checked is what runs.
        let held = std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(&install.file);
        let whole = held.as_ref().is_ok_and(|file| pill_release::trust::sha256_of(file).is_ok_and(|sum| sum == install.sha256));
        if !whole {
            drop(held);
            let _ = std::fs::remove_dir_all(stage);
            let _ = keep_private(&folder(&self.data).join(SWAP_REFUSED), format!("{}\n", install.to).as_bytes());
            return Err(format!("{} is not the build that was checked: not put in", install.to));
        }
        self.guarded(|| swap_dir::swap(&self.target, &old_of(&self.target), &install.from, || run_installer(&install.file, &self.target, stage))).map_err(|why| {
            self.say_version(&install.from);
            self.failed();
            format!("{} was not put in: {why}", install.to)
        })?;
        drop(held);
        // In place: what is left of the staging is no failure of the swap.
        let _ = std::fs::remove_dir_all(stage);
        self.say(&format!("{} is in place of {}", install.to, install.from));
        Ok(())
    }

    fn put_back(&self) -> Result<bool, String> {
        let back = self.guarded(|| swap_dir::restore(&self.target, &old_of(&self.target)))?;
        if let Some(version) = &back {
            self.say_version(version);
            self.say(&format!("{version} is back"));
        }
        Ok(back.is_some())
    }

    /// At a sign-in after one that ended the helper: undoes the swap that was
    /// under way. One that had ended is left to Pill, which then judges its
    /// new version, unless that had asked to be taken out.
    fn recover(&self) -> Result<(), String> {
        let old = old_of(&self.target);
        if (swap_dir::on_probation(&old) && !swap_dir::put_back_asked(&old)) || swap_dir::journal(&old).is_none() {
            return Ok(());
        }
        self.put_back()?;
        self.failed();
        Ok(())
    }

    /// `work`, with this helper named in `RunOnce` while it goes on. Kept
    /// there when it leaves a swap half done: the next sign-in tries again.
    fn guarded<T>(&self, work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        let exe = std::env::current_exe().map_err(|err| err.to_string())?;
        write_value(RUN_ONCE_KEY, RUN_ONCE_VALUE, &format!("\"{}\" {RECOVER}", exe.display())).map_err(|err| format!("RunOnce: {err}"))?;
        let done = work();
        let old = old_of(&self.target);
        if swap_dir::journal(&old).is_none() || swap_dir::on_probation(&old) {
            delete_value(RUN_ONCE_KEY, RUN_ONCE_VALUE);
        }
        done
    }

    /// Beside the staged build, for the next launch to say
    /// (`UpdaterService::take_staged`).
    fn failed(&self) {
        if let Some(stage) = self.install.as_ref().and_then(|install| install.file.parent()).filter(|stage| stage.is_dir()) {
            let _ = keep_private(&stage.join(SWAP_FAILED), b"");
        }
    }

    /// The version Windows' settings show, which the installer had moved on.
    fn say_version(&self, version: &str) {
        if read_value(INSTALLED_KEY, "DisplayVersion").is_some_and(|said| said != version) {
            let _ = write_value(INSTALLED_KEY, "DisplayVersion", version);
        }
    }
}

/// Waits for the process `pid` to end; one that is gone has.
fn ended(pid: u32, within: Duration) -> bool {
    // SAFETY: a plain open; a null handle is no process.
    let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if process.is_null() {
        return true;
    }
    // SAFETY: a live handle opened to be waited on, closed once.
    unsafe {
        let done = WaitForSingleObject(process, within.as_millis() as u32) == WAIT_OBJECT_0;
        CloseHandle(process);
        done
    }
}

/// The installer's arguments: silent, as an update (the shortcuts a person
/// removed stay removed), into `target`. `/D=` is the last, and never quoted:
/// NSIS reads the rest of the line as the folder.
fn installer_args(target: &Path) -> String {
    format!("/S /UPDATE /D={}", target.display())
}

fn run_installer(file: &Path, target: &Path, cwd: &Path) -> Result<(), String> {
    let mut command = Command::new(file);
    command.raw_arg(installer_args(target)).current_dir(cwd).creation_flags(CREATE_NO_WINDOW);
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|err| format!("the installer did not start: {err}"))?;
    let until = Instant::now() + INSTALLS_IN;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(format!("the installer ended with {status}")),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(100)),
            other => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("the installer did not end: {other:?}"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-win-swap-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_the_folder_the_installer_names_is_pills_to_replace() {
        let dir = scratch("installed");
        let (app, other) = (dir.join("Pill"), dir.join("Other"));
        std::fs::create_dir_all(&app).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let said = format!("\"{}\"", app.display());
        assert!(!is_installed(&app, &said), "with no uninstaller");
        std::fs::write(app.join("uninstall.exe"), b"").unwrap();
        std::fs::write(other.join("uninstall.exe"), b"").unwrap();
        assert!(is_installed(&app, &said) && is_installed(&app, &app.display().to_string().to_uppercase()));
        assert!(!is_installed(&other, &said) && !is_installed(&app, "\"\"") && !is_installed(&app, ""));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_process_is_waited_for() {
        let mut child = Command::new("cmd.exe").args(["/c", "ping -n 60 127.0.0.1 >nul"]).spawn().unwrap();
        assert!(!ended(child.id(), Duration::from_millis(50)));
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(ended(child.id(), Duration::from_secs(5)));
    }

    /// A build that is not the one checked never runs: it is dropped, the app left as it is, and the next launch says so.
    #[test]
    fn another_build_than_the_one_checked_is_dropped() {
        let dir = scratch("refused");
        let (data, target) = (dir.join("data"), dir.join("Pill"));
        let stage = folder(&data).join("2.0.0");
        std::fs::create_dir_all(&stage).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join(MAIN_PROGRAM), b"1").unwrap();
        std::fs::write(stage.join("setup.exe"), b"another").unwrap();
        let install = Install { from: "1.0.0".into(), to: "2.0.0".into(), file: stage.join("setup.exe"), sha256: "0".repeat(64) };
        let job = Job { pid: 0, data: data.clone(), target: target.clone(), relaunch: false, install: Some(install) };
        assert!(job.run().unwrap_err().contains("not the build that was checked"));
        assert!(!stage.exists() && !old_of(&target).exists());
        assert_eq!(std::fs::read_to_string(folder(&data).join(SWAP_REFUSED)).unwrap().trim(), "2.0.0");
        assert_eq!(std::fs::read(target.join(MAIN_PROGRAM)).unwrap(), b"1");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_installer_is_told_the_folder_as_it_is() {
        assert_eq!(installer_args(Path::new(r"C:\Users\A B\AppData\Local\Pill")), r"/S /UPDATE /D=C:\Users\A B\AppData\Local\Pill");
    }
}
