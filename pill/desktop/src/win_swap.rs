//! The Windows app's own update, once Pill has ended: a copy of Pill's own
//! program, kept in `shell-update/helper/` ([`HELPER`]), waits for it, runs
//! the staged installer (NSIS, for this user alone, silent: no administrator,
//! no question) and opens Pill again. The files' side of it, with what is
//! undone when, is [`crate::swap_dir`].
//!
//! The copy has a name of its own and runs from a folder of its own: nothing
//! it is to move or write over is what it runs from. What it is to do is in
//! `job.json` beside it, so no path is ever quoted onto a command line, but
//! the installer's own `/D=`, which takes the rest of its line as it is.
//!
//! It holds the single-instance lock all the while, handed over by the Pill
//! that ends ([`lend`]) and let go just before it opens Pill again: no other
//! copy starts on an app half moved. One a person opens meanwhile leaves word
//! with the helper instead, and Pill opens when it is done.
//!
//! Windows ends every program when the person signs out or shuts down, this
//! helper among them, and quitting that way is a quit: the update goes in
//! then. So while a swap is under way the helper is also named in the user's
//! `RunOnce`: at the next sign-in it undoes what was cut short. A Pill opened
//! before then has it done first ([`at_start`]).

use std::fs::File;
use std::io::{BufRead, Read, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{FromRawHandle, RawHandle};
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use pill_platform::process::windows::{spawn_std_in_job, Job as Processes};
use serde::{Deserialize, Serialize};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, ERROR_SUCCESS, WAIT_OBJECT_0};
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
use windows_sys::Win32::System::Registry::{RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ};
use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

use crate::files_native::ensure_private_dir;
use crate::single_instance::{self, Guard};
use crate::swap_dir::{self, Standing, MAIN_PROGRAM};
use crate::update::{folder, keep_private, old_of, SWAP_FAILED, SWAP_REFUSED};
use crate::win_os::{self, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW};

/// The helper's program. Never `Pill.exe`.
const HELPER: &str = "pill-swap.exe";
const JOB: &str = "job.json";
/// The helper's one argument, by what it is started for.
const DO: &str = "--pill-shell-swap";
/// As [`DO`], from `RunOnce` or a Pill that found it so ([`at_start`]):
/// whatever it was doing was cut short.
const RECOVER: &str = "--pill-shell-recover";
/// Pill's own, from the helper that could not undo a swap: this start is not
/// to ask it again.
const GAVE_UP: &str = "--pill-shell-unsettled";

/// Where the installer says what it installed, and where (Tauri's template).
const INSTALLED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Pill";
const RUN_ONCE_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\RunOnce";
const RUN_ONCE_VALUE: &str = "PillShellUpdate";

/// How long Pill may take to end, as on the other systems.
const ENDS_IN: Duration = Duration::from_secs(60);
/// How long the installer may take.
const INSTALLS_IN: Duration = Duration::from_secs(600);
/// How long what the installer started may take to end once told to.
const STOPS_IN: Duration = Duration::from_secs(20);
/// How long the helper waits for the single-instance lock when it was not
/// handed it.
const LOCKS_IN: Duration = Duration::from_secs(10);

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

/// The folder `exe`, Pill's program, is in: itself and no link to one, by a
/// path other programs take.
fn folder_of(exe: &Path) -> Option<PathBuf> {
    let exe = win_os::plain_path(exe);
    let dir = exe.parent()?;
    let named = exe.file_name()?.to_str()?.eq_ignore_ascii_case(MAIN_PROGRAM);
    let plain = matches!(dir.components().next(), Some(Component::Prefix(prefix)) if !prefix.kind().is_verbatim());
    (named && plain && swap_dir::real_dir(dir)).then(|| dir.to_path_buf())
}

/// The folder `exe` was installed in by Pill's installer for this user alone:
/// the one its registry entry names, with its uninstaller and the list of its
/// files in it. None for a build run by hand, one unpacked from a tarball, and
/// one another program installed: nothing of theirs is Pill's to replace.
pub fn installed_folder(exe: &Path) -> Option<PathBuf> {
    let dir = folder_of(exe)?;
    let said = read_value(INSTALLED_KEY, "InstallLocation")?;
    (is_installed(&dir, &said) && crate::shipped::read(&dir).is_ok()).then_some(dir)
}

/// Whether `dir` is the folder `said` names (in quotes, as the installer
/// writes it), and holds an uninstaller.
fn is_installed(dir: &Path, said: &str) -> bool {
    let said = said.trim().trim_matches('"');
    let same = || Some(crate::win_os::folder_id(dir).ok()? == crate::win_os::folder_id(Path::new(said)).ok()?);
    !said.is_empty() && dir.join("uninstall.exe").is_file() && same() == Some(true)
}

/// Starts the helper that puts `file` in at `target` once the process `pid`
/// has ended, and it is told so ([`lend`]).
#[allow(clippy::too_many_arguments)]
pub fn install_after(pid: u32, data: &Path, target: &Path, from: &str, to: &str, file: &Path, sha256: &str, relaunch: bool) -> std::io::Result<Child> {
    let install = Install { from: from.into(), to: to.into(), file: file.into(), sha256: sha256.into() };
    start(&Job { pid, data: data.into(), target: target.into(), relaunch, install: Some(install) }, DO)
}

/// Starts the helper that puts the version before back at `target`, once this
/// process has ended, and opens it. `guard`, this one's, goes over to it.
pub fn put_back_after(data: &Path, target: &Path, guard: Option<Guard>) -> std::io::Result<()> {
    let helper = start(&Job { pid: std::process::id(), data: data.into(), target: target.into(), relaunch: true, install: None }, DO)?;
    lend(helper, guard.as_ref())
}

fn helper_folder(data: &Path) -> PathBuf {
    folder(data).join("helper")
}

/// The job in a helper's folder `dir`, which is this user's alone, and is the
/// one of the data folder the job is about.
fn job_in(dir: &Path) -> Result<Job, String> {
    ensure_private_dir(dir)?;
    let at = dir.join(JOB);
    let job: Job = serde_json::from_slice(&std::fs::read(&at).map_err(|err| format!("{}: {err}", at.display()))?).map_err(|err| format!("{}: {err}", at.display()))?;
    ensure_private_dir(&folder(&job.data))?;
    if !same_folder(dir, &helper_folder(&job.data)) {
        return Err(format!("{} is about another Pill", at.display()));
    }
    Ok(job)
}

fn same_folder(a: &Path, b: &Path) -> bool {
    matches!((win_os::folder_id(a), win_os::folder_id(b)), (Ok(a), Ok(b)) if a == b)
}

/// Starts the helper on `job`. It waits to be told of the lock ([`lend`]).
fn start(job: &Job, what: &str) -> std::io::Result<Child> {
    let dir = helper_folder(&job.data);
    for dir in [&folder(&job.data), &dir] {
        ensure_private_dir(dir).map_err(std::io::Error::other)?;
    }
    // Afresh each time, from the Pill that runs: never one an update before
    // left there. Whole before it takes the name, and its job after it: one
    // that is there still, named in `RunOnce`, keeps its own until then.
    let (helper, part) = (dir.join(HELPER), dir.join(format!("{HELPER}.part")));
    let mut from = File::open(std::env::current_exe()?)?;
    let mut to = crate::update::create_private(&part)?;
    std::io::copy(&mut from, &mut to)?;
    to.sync_all()?;
    drop(to);
    swap_dir::rename(&part, &helper)?;
    keep_private(&dir.join(JOB), &serde_json::to_vec(job)?).map_err(|err| std::io::Error::other(err.to_string()))?;
    let mut command = Command::new(&helper);
    // Not in the app's folder, nor in the stage, which goes.
    command.arg(what).current_dir(&dir).creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    command.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
}

/// Hands the started `helper` the single-instance lock `guard` holds: from
/// then on it is held by both, and never free between this process and that.
/// With none (it could not be had as Pill started) the helper tries for it,
/// and does nothing without. A helper that cannot be told is ended.
pub fn lend(mut helper: Child, guard: Option<&Guard>) -> std::io::Result<()> {
    let told = (|| {
        let lock = guard.map(|guard| guard.lend(&helper)).transpose()?.unwrap_or(0);
        let mut to = helper.stdin.take().ok_or(std::io::ErrorKind::BrokenPipe)?;
        writeln!(to, "{lock}")
    })();
    if told.is_err() {
        let _ = helper.kill();
        let _ = helper.wait();
    }
    told
}

/// What the Pill that started this helper told it ([`lend`]): the lock, when
/// it had one. None when no Pill did (`RunOnce`), or it ended before it could.
fn lent() -> Option<Option<File>> {
    let mut line = String::new();
    std::io::stdin().lock().take(64).read_line(&mut line).ok()?;
    let lock = line.strip_suffix('\n')?.trim().parse::<u64>().ok()?;
    // SAFETY: the value of a handle made for this process alone (`Guard::lend`), and owned from here on.
    Some((lock != 0).then(|| unsafe { File::from_raw_handle(lock as usize as RawHandle) }))
}

/// Opens the app at `target`, apart from this process.
pub fn open(target: &Path) -> std::io::Result<Child> {
    open_with(target, &[])
}

fn open_with(target: &Path, args: &[&str]) -> std::io::Result<Child> {
    let mut command = Command::new(target.join(MAIN_PROGRAM));
    command.args(args).current_dir(target).creation_flags(CREATE_NEW_PROCESS_GROUP);
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
}

/// Whether the helper opened this Pill after it could not undo a swap.
pub fn gave_up() -> bool {
    std::env::args_os().skip(1).any(|arg| arg == GAVE_UP)
}

/// As Pill starts, the one copy, before its hub: a swap that was cut short is
/// undone first, by the helper, which gets the lock and opens Pill again; then
/// this one is to end, and answers none. Else what earlier swaps left behind
/// is swept, the helper's name in `RunOnce` too, and `guard` is given back.
pub fn at_start(data: &Path, guard: Guard) -> Option<Guard> {
    let Some(target) = std::env::current_exe().ok().and_then(|exe| folder_of(&exe)) else { return Some(guard) };
    let old = old_of(&target);
    let say = |line: String| crate::hub::say(data, &format!("shell update: {line}"));
    match swap_dir::standing(&target, &old) {
        Ok(Standing::Settled) => {
            swap_dir::sweep(&target, &old);
            forget_recovery(data, RUN_ONCE_KEY);
        }
        Ok(Standing::Probation) => {}
        Ok(Standing::Unsettled) if gave_up() => say("an update that was cut short could not be undone; no other goes in until it is".into()),
        Ok(Standing::Unsettled) => {
            // What it was putting in, for the next launch to say that it was not.
            let install = job_in(&helper_folder(data)).ok().filter(|job| job.target == target).and_then(|job| job.install);
            let job = Job { pid: std::process::id(), data: data.into(), target, relaunch: true, install };
            match start(&job, RECOVER).and_then(|helper| lend(helper, Some(&guard))) {
                Ok(()) => {
                    say("an update was cut short: undone before Pill opens".into());
                    return None;
                }
                Err(err) => say(format!("an update that was cut short is not undone: {err}")),
            }
        }
        Err(why) => say(why),
    }
    Some(guard)
}

/// The line in `RunOnce` that has the helper `exe` undo what was cut short.
fn recover_line(exe: &Path) -> String {
    format!("\"{}\" {RECOVER}", exe.display())
}

/// Whether `line` is [`recover_line`]'s for the helper in the folder `dir`.
fn names_helper(line: &str, dir: &Path) -> bool {
    let exe = line.strip_prefix('"').and_then(|line| line.strip_suffix(RECOVER)).and_then(|line| line.strip_suffix("\" ")).map(Path::new);
    exe.is_some_and(|exe| exe.file_name().is_some_and(|name| name.eq_ignore_ascii_case(HELPER)) && exe.parent().is_some_and(|at| same_folder(at, dir)))
}

/// Takes the helper of `data` out of `RunOnce` (`key`) once nothing is left
/// for it to undo: a swap that was cut short, then settled by what a person
/// installed over it, leaves it named there. For whoever holds the
/// single-instance lock, so no helper is at work. Kept whenever it may be
/// needed: the app its job is about need not be the one that starts.
fn forget_recovery(data: &Path, key: &str) {
    let dir = helper_folder(data);
    if !read_value(key, RUN_ONCE_VALUE).is_some_and(|line| names_helper(&line, &dir)) {
        return;
    }
    if job_in(&dir).is_ok_and(|job| swap_dir::nothing_to_undo(&old_of(&job.target))) {
        delete_value(key, RUN_ONCE_VALUE);
    }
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
    let job = std::env::current_exe().map_err(|err| err.to_string()).and_then(|exe| job_in(exe.parent().ok_or("the helper is in no folder")?));
    let Ok(job) = job else { return Some(2) };
    // Only now: what is told is a handle's value, taken at its word.
    Some(match job.run(recover, lent()) {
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

    fn run(&self, recover: bool, lent: Option<Option<File>>) -> Result<(), String> {
        // At a sign-in there is no Pill to wait for: the id is an old one's.
        let from_pill = !recover || lent.is_some();
        // Nothing is touched of a Pill that still runs.
        if from_pill && !ended(self.pid, ENDS_IN) {
            self.failed();
            return Err("Pill did not end; nothing was changed".into());
        }
        // Opened again when that is what the quit was for, or when a person
        // opened Pill while this went on.
        let reopen = Arc::new(AtomicBool::new(from_pill && self.relaunch));
        let asked = {
            let reopen = reopen.clone();
            move || reopen.store(true, Ordering::SeqCst)
        };
        let guard = match lent.flatten() {
            Some(lock) => Ok(Some(single_instance::take_over(&self.data, lock, asked))),
            None => single_instance::take_quietly(&self.data, LOCKS_IN, asked),
        };
        let guard = match guard {
            Ok(Some(guard)) => guard,
            // It settles what is to be as it starts.
            Ok(None) => return Err("another Pill runs; nothing was changed".into()),
            // Nothing says that none runs, so nothing is moved. Pill opens
            // without the lock too, and may have ended for this alone.
            Err(err) => {
                self.failed();
                if reopen.load(Ordering::SeqCst) {
                    self.reopen(true);
                }
                return Err(format!("Pill's lock cannot be had ({err}); nothing was changed"));
            }
        };
        let done = match &self.install {
            Some(install) if !recover => self.put_in(install),
            _ => self.settle(),
        };
        guard.release();
        // Whatever came of it, an app is at `target`: a person who pressed
        // "Restart to update" is never left with none.
        if reopen.load(Ordering::SeqCst) {
            self.reopen(done.is_err());
        }
        done
    }

    /// Opens Pill again. Where this helper `gave_up` on a swap that is still
    /// to be undone it is told so, or it would ask for that again at once.
    fn reopen(&self, gave_up: bool) {
        let unsettled = gave_up && swap_dir::journal(&old_of(&self.target)).is_some();
        if let Err(err) = open_with(&self.target, if unsettled { &[GAVE_UP] } else { &[] }) {
            self.say(&format!("Pill did not open again: {err}"));
        }
    }

    /// The folder the staged build is in: this user's alone, and one of
    /// [`folder`]'s own, so nobody else can put another build in its place.
    fn stage<'a>(&self, install: &'a Install) -> Result<&'a Path, String> {
        let stage = install.file.parent().ok_or("the staged build is in no folder")?;
        let all = folder(&self.data);
        ensure_private_dir(&all)?;
        if !swap_dir::real_dir(stage) || !stage.parent().is_some_and(|parent| same_folder(parent, &all)) {
            return Err(format!("{} is no folder of the updater's", stage.display()));
        }
        ensure_private_dir(stage)?;
        Ok(stage)
    }

    /// The staged build, checked, and where it is. Held open, nobody may
    /// write to it, put another in its place or move a folder it is in: what
    /// was checked is what runs. The file itself, never a link: the hold
    /// would be on what it led to then, and it could lead elsewhere since.
    /// In `stage` still, by the path it is run by.
    fn hold(install: &Install, stage: &Path) -> Result<(File, PathBuf), String> {
        let said = |err: std::io::Error| format!("{}: {err}", install.file.display());
        let mut options = std::fs::OpenOptions::new();
        let file = win_os::no_follow(options.read(true).share_mode(FILE_SHARE_READ)).open(&install.file).map_err(said)?;
        if win_os::is_link_or_dir(&file) {
            return Err(format!("{} is a link", install.file.display()));
        }
        if pill_release::trust::sha256_of(&file).ok().as_ref() != Some(&install.sha256) {
            return Err(format!("{} is not the build that was checked", install.file.display()));
        }
        let at = win_os::path_of(&file).map_err(said)?;
        if !at.parent().is_some_and(|parent| same_folder(parent, stage)) {
            return Err(format!("{} is not in the folder it was staged in", at.display()));
        }
        Ok((file, at))
    }

    fn put_in(&self, install: &Install) -> Result<(), String> {
        let refused = |why: String| {
            let _ = keep_private(&folder(&self.data).join(SWAP_REFUSED), format!("{}\n", install.to).as_bytes());
            format!("{} is not put in: {why}", install.to)
        };
        let stage = self.stage(install).map_err(refused)?;
        let (held, file) = Job::hold(install, stage).map_err(|why| {
            let _ = swap_dir::remove(stage);
            refused(why)
        })?;
        let old = old_of(&self.target);
        self.guarded(|| swap_dir::swap(&self.target, &old, &install.from, &install.to, || run_installer(&file, &self.target, stage))).map_err(|why| {
            self.say_version(&install.from);
            self.failed();
            format!("{} was not put in: {why}", install.to)
        })?;
        drop(held);
        // In place: what is left of the staging is no failure of the swap.
        let _ = swap_dir::remove(stage);
        self.say(&format!("{} is in place of {}", install.to, install.from));
        Ok(())
    }

    /// Undoes the swap that was cut short, or whose new version asked to be
    /// taken out. One that ended well is left to Pill, which then judges its
    /// new version; and so is what a person installed since.
    fn settle(&self) -> Result<(), String> {
        let old = old_of(&self.target);
        if swap_dir::standing(&self.target, &old)? != Standing::Unsettled {
            return Ok(());
        }
        if let Some(version) = self.guarded(|| swap_dir::restore(&self.target, &old))? {
            self.say_version(&version);
            self.say(&format!("{version} is back"));
        }
        self.failed();
        Ok(())
    }

    /// `work`, with this helper named in `RunOnce` while it goes on. Kept
    /// there when it leaves a swap half done: the next sign-in tries again.
    fn guarded<T>(&self, work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        let exe = std::env::current_exe().map_err(|err| err.to_string())?;
        write_value(RUN_ONCE_KEY, RUN_ONCE_VALUE, &recover_line(&exe)).map_err(|err| format!("RunOnce: {err}"))?;
        let done = work();
        let old = old_of(&self.target);
        if swap_dir::journal(&old).is_none() || (swap_dir::on_probation(&old) && !swap_dir::put_back_asked(&old)) {
            delete_value(RUN_ONCE_KEY, RUN_ONCE_VALUE);
        }
        done
    }

    /// Beside the staged build, for the next launch to say
    /// (`UpdaterService::take_staged`).
    fn failed(&self) {
        if let Some(stage) = self.install.as_ref().and_then(|install| self.stage(install).ok()) {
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

/// Waits for the process `pid` to end; one that is gone has. One that cannot
/// be opened for any other reason may run still.
fn ended(pid: u32, within: Duration) -> bool {
    // SAFETY: a plain open; a null handle is no process, and why is asked at once.
    let (process, why) = unsafe {
        let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        (process, if process.is_null() { GetLastError() } else { ERROR_SUCCESS })
    };
    if process.is_null() {
        return why == ERROR_INVALID_PARAMETER;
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

/// Runs the installer and all it starts, as one: when this helper ends, or
/// the installer has not within [`INSTALLS_IN`], none of it goes on writing.
fn run_installer(file: &Path, target: &Path, cwd: &Path) -> Result<(), String> {
    let mut command = Command::new(file);
    command.raw_arg(installer_args(target)).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let (child, all) = spawn_std_in_job(&mut command, CREATE_NO_WINDOW).map_err(|err| format!("the installer did not start: {err}"))?;
    installed(child, &all, INSTALLS_IN)
}

fn installed(mut child: Child, all: &Processes, within: Duration) -> Result<(), String> {
    let until = Instant::now() + within;
    let done = loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break Ok(()),
            Ok(Some(status)) => break Err(format!("the installer ended with {status}")),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(100)),
            Ok(None) => break Err(format!("the installer did not end within {within:?}")),
            Err(err) => break Err(format!("the installer cannot be waited for: {err}")),
        }
    };
    // What it left running too, and gone before the files are looked at or
    // moved: Windows ends them in its own time.
    let until = Instant::now() + STOPS_IN;
    loop {
        let _ = all.terminate(1);
        if all.active().is_ok_and(|left| left == 0) {
            return done;
        }
        if Instant::now() >= until {
            return Err("what the installer started did not end".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::Registry::RegDeleteTreeW;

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
        assert!(job.run(false, None).unwrap_err().contains("not the build that was checked"));
        assert!(!stage.exists() && !old_of(&target).exists());
        assert_eq!(std::fs::read_to_string(folder(&data).join(SWAP_REFUSED)).unwrap().trim(), "2.0.0");
        assert_eq!(std::fs::read(target.join(MAIN_PROGRAM)).unwrap(), b"1");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// With a lock that nobody holds and nobody can take, nothing is moved, and a person who asked for the update still gets
    /// Pill back, which says that it did not go in.
    #[test]
    fn pill_opens_again_when_its_lock_cannot_be_had() {
        let dir = scratch("no-lock");
        let (data, target) = (dir.join("data"), dir.join("Pill"));
        // No program: that it was to be opened is said, and nothing is left running.
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join(MAIN_PROGRAM), b"no program").unwrap();
        let stage = folder(&data).join("2.0.0");
        std::fs::create_dir_all(&stage).unwrap();
        std::fs::write(stage.join("setup.exe"), b"staged").unwrap();
        // A folder in its place can be opened by nobody as a file.
        std::fs::create_dir_all(data.join(single_instance::LOCK_FILE)).unwrap();
        let job = |relaunch: bool| Job { pid: 0, data: data.clone(), target: target.clone(), relaunch, install: Some(Install { from: "1.0.0".into(), to: "2.0.0".into(), file: stage.join("setup.exe"), sha256: "0".repeat(64) }) };
        let opened = || std::fs::read_to_string(data.join("logs").join("hub.log")).unwrap_or_default().contains("Pill did not open again");
        assert!(job(false).run(false, None).unwrap_err().contains("lock cannot be had"));
        assert!(!opened(), "a quit is a quit");
        assert!(job(true).run(false, None).unwrap_err().contains("lock cannot be had"));
        assert!(opened(), "opened, were it one");
        assert!(stage.join("setup.exe").is_file() && stage.join(SWAP_FAILED).is_file() && !old_of(&target).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Where the build is staged, a link of any kind is refused, and what it leads to never runs, though it is the build
    /// that was checked: the hold would be on that, and the link could be turned elsewhere.
    #[test]
    fn a_link_to_the_checked_build_is_never_run() {
        let dir = scratch("linked");
        let (data, target, other) = (dir.join("data"), dir.join("Pill"), dir.join("other"));
        for dir in [&folder(&data), &target, &other] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(other.join("setup.exe"), b"checked").unwrap();
        let sha256 = pill_release::trust::sha256_of(File::open(other.join("setup.exe")).unwrap()).unwrap();
        let stage = folder(&data).join("2.0.0");
        let job = |file: PathBuf| Job { pid: 0, data: data.clone(), target: target.clone(), relaunch: false, install: Some(Install { from: "1.0.0".into(), to: "2.0.0".into(), file, sha256: sha256.clone() }) };
        // The folder a junction, and one outside the updater's.
        win_os::make_junction(&stage, &other);
        for file in [stage.join("setup.exe"), other.join("setup.exe")] {
            assert!(job(file).run(false, None).unwrap_err().contains("no folder of the updater's"));
        }
        assert!(other.join("setup.exe").is_file() && !old_of(&target).exists());
        // The file itself, held: nobody writes to it, or moves it or its folder.
        std::fs::remove_dir(&stage).unwrap();
        std::fs::create_dir(&stage).unwrap();
        std::fs::copy(other.join("setup.exe"), stage.join("setup.exe")).unwrap();
        let whole = job(stage.join("setup.exe"));
        let install = whole.install.as_ref().unwrap();
        assert_eq!(whole.stage(install).unwrap(), stage);
        assert!(Job::hold(install, &other).err().unwrap().contains("not in the folder it was staged in"));
        let (held, at) = Job::hold(install, &stage).unwrap();
        assert!(!at.to_string_lossy().starts_with(r"\\?") && same_folder(at.parent().unwrap(), &stage), "{}", at.display());
        assert!(std::fs::write(stage.join("setup.exe"), b"x").is_err() && std::fs::remove_file(stage.join("setup.exe")).is_err());
        assert!(std::fs::rename(&stage, dir.join("moved")).is_err());
        drop(held);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// What an installer started ends with it, in time or not.
    #[test]
    fn an_installer_out_of_time_ends_with_all_it_started() {
        let started = |line: &str| {
            let mut command = Command::new("cmd.exe");
            command.raw_arg(line).stdout(Stdio::null());
            spawn_std_in_job(&mut command, CREATE_NO_WINDOW).unwrap()
        };
        let (child, all) = started("/c ping -n 60 127.0.0.1");
        assert!(installed(child, &all, Duration::from_millis(500)).unwrap_err().contains("did not end within"));
        assert_eq!(all.active().unwrap(), 0);
        let (child, all) = started("/c start /b ping -n 60 127.0.0.1");
        installed(child, &all, Duration::from_secs(30)).unwrap();
        assert_eq!(all.active().unwrap(), 0);
        let (child, all) = started("/c exit 2");
        assert!(installed(child, &all, Duration::from_secs(30)).unwrap_err().contains("ended with"));
    }

    #[test]
    fn a_job_is_read_from_its_own_folder_alone() {
        let dir = scratch("job");
        let data = dir.join("data");
        let job = Job { pid: 7, data: data.clone(), target: dir.join("Pill"), relaunch: true, install: None };
        for at in [helper_folder(&data), dir.join("elsewhere")] {
            std::fs::create_dir_all(&at).unwrap();
            std::fs::write(at.join(JOB), serde_json::to_vec(&job).unwrap()).unwrap();
        }
        assert_eq!(job_in(&helper_folder(&data)).unwrap().pid, 7);
        assert!(job_in(&dir.join("elsewhere")).err().unwrap().contains("another Pill"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Named in `RunOnce` still, though what it was to undo is settled: taken out, and never while there is anything to undo.
    /// In a key of the test's own, never the person's `RunOnce`.
    #[test]
    fn the_helper_is_named_in_run_once_only_while_it_may_be_needed() {
        struct Key(String);
        impl Drop for Key {
            fn drop(&mut self) {
                // SAFETY: a NUL-terminated name, of the test's own key.
                unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(&self.0).as_ptr()) };
            }
        }
        let dir = scratch("run-once");
        let key = Key(format!(r"Software\pill-win-swap-test-{}", std::process::id()));
        let (data, target, elsewhere) = (dir.join("data"), dir.join("Pill"), dir.join("elsewhere"));
        let (helper, old) = (helper_folder(&data), old_of(&target));
        for dir in [&helper, &old, &elsewhere] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let job = Job { pid: 7, data: data.clone(), target: target.clone(), relaunch: true, install: None };
        std::fs::write(helper.join(JOB), serde_json::to_vec(&job).unwrap()).unwrap();
        let ours = recover_line(&helper.join(HELPER));
        // What `RunOnce` says after a start that found nothing to finish, having said `line` before.
        let after = |line: &str| {
            write_value(&key.0, RUN_ONCE_VALUE, line).unwrap();
            forget_recovery(&data, &key.0);
            read_value(&key.0, RUN_ONCE_VALUE)
        };
        for phase in ["moving", "installing", "swapped", "clearing", "no phase of ours"] {
            std::fs::write(old.join("journal.json"), format!(r#"{{"phase":"{phase}","version":"1","to":"2"}}"#)).unwrap();
            assert_eq!(after(&ours).as_deref(), Some(ours.as_str()), "{phase}");
        }
        std::fs::remove_file(old.join("journal.json")).unwrap();
        // Another's, and one that says something else, are not this one's to take out.
        for line in [recover_line(&elsewhere.join(HELPER)), recover_line(&helper.join("other.exe")), format!("{ours} --more"), helper.join(HELPER).display().to_string()] {
            assert_eq!(after(&line).as_deref(), Some(line.as_str()));
        }
        assert_eq!(after(&ours), None);
        assert_eq!(after(&ours.to_uppercase().replace(&RECOVER.to_uppercase(), RECOVER)), None, "however its path is written");
        forget_recovery(&data, &key.0);
        // With no job to read, nothing says that there is nothing to undo.
        std::fs::remove_file(helper.join(JOB)).unwrap();
        assert_eq!(after(&ours).as_deref(), Some(ours.as_str()));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_programs_folder_is_a_plain_path_and_no_link() {
        let dir = scratch("folder-of");
        let app = dir.join("Pill");
        std::fs::create_dir_all(&app).unwrap();
        win_os::make_junction(&dir.join("Link"), &app);
        assert_eq!(folder_of(&app.join("Pill.exe")).as_deref(), Some(app.as_path()));
        assert_eq!(folder_of(&app.join("pill-swap.exe")), None);
        assert_eq!(folder_of(&dir.join("Link").join("Pill.exe")), None);
        let verbatim = std::fs::canonicalize(&app).unwrap();
        assert!(verbatim.to_string_lossy().starts_with(r"\\?\"));
        assert!(!folder_of(&verbatim.join("Pill.exe")).unwrap().to_string_lossy().starts_with(r"\\?\"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_installer_is_told_the_folder_as_it_is() {
        assert_eq!(installer_args(Path::new(r"C:\Users\A B\AppData\Local\Pill")), r"/S /UPDATE /D=C:\Users\A B\AppData\Local\Pill");
    }
}
