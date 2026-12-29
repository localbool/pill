//! What is done inside a service user's own folder, done by that user.
//!
//! Root's `pill` for a hub that runs as a user of its own opens nothing in
//! that hub's folder. The user owns it, and the hub's agents run as them: a
//! link there could lead root to any file of the machine's, to read it or to
//! write over it. So root runs `pill` again as that user, by one of the
//! words below, and hears what comes of it over a pipe.

use std::io::{BufRead, BufReader, Read, Seek, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::Duration;

use serde_json::{json, Value};

use crate::host::User;
use crate::tailscale::run_command;

/// `<data>`: a line to the hub, who asks put on each request here.
const LINE: &str = "hub-line";
/// `<data> [logs]`: the folder made ready to write in.
const FOLDER: &str = "hub-folder";
/// `<data> <program> <argument>...`: a program in this window, its words in
/// the folder's log.
const WINDOW: &str = "hub-window";
/// `<file>`: its end.
const LOG: &str = "hub-log";
/// `<data> [<text>]`: how a hub ran whose service is gone, kept there, or
/// forgotten.
const KEEP: &str = "hub-keep";

pub const WINDOW_LOG: &str = "pill-hub.window.log";
const KEPT: &str = "service.disabled.json";
pub const PATH: &str = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
/// The end of a log that is read: far more than is shown.
const TAIL: u64 = 256 * 1024;

pub fn takes(word: &str) -> bool {
    [LINE, FOLDER, WINDOW, LOG, KEEP].contains(&word)
}

/// `pill <word> ...`, for [`takes`]' words.
pub fn run(args: &[String]) -> ExitCode {
    let path = |at: usize| args.get(at).map(PathBuf::from).unwrap_or_default();
    let done = match args[0].as_str() {
        LINE => line(&path(1)),
        FOLDER => ready(&path(1), args.get(2).is_some(), true),
        LOG => tail(&path(1)).and_then(|end| std::io::stdout().write_all(&end)),
        KEEP => keep(&path(1), args.get(2).map(String::as_str)),
        _ => Err(window(&path(1), &path(2), args.get(3..).unwrap_or_default())),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            let _ = writeln!(std::io::stderr(), "{why}");
            ExitCode::FAILURE
        }
    }
}

impl User {
    /// `program`, run as this user with an environment of its own. Root's
    /// is not theirs to see (a secret in it) or to be run under (an
    /// `LD_PRELOAD`): only how text is written is kept of it. Root's other
    /// groups go as well: std drops them where the user is changed. And
    /// root's terminal: in a session of its own it cannot open it, to read
    /// root's keys or to type for them.
    pub fn command(&self, program: impl AsRef<std::ffi::OsStr>) -> Command {
        let mut command = Command::new(program);
        command.uid(self.uid).gid(self.gid).current_dir("/").env_clear();
        command.envs(std::env::vars_os().filter(|(name, _)| name.to_str().is_some_and(|name| ["LANG", "LANGUAGE", "TZ"].contains(&name) || name.starts_with("LC_"))));
        command.env("PATH", PATH).env("HOME", &self.home).env("USER", &self.name).env("LOGNAME", &self.name);
        // SAFETY: one call that may be made between fork and exec, and that
        // touches no memory.
        unsafe {
            command.pre_exec(|| if libc::setsid() == -1 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
        }
        command
    }

    /// This `pill` as that user, by one of the words above.
    fn pill(&self, word: &str) -> std::io::Result<Command> {
        let mut command = self.command(std::env::current_exe()?);
        command.arg(word);
        Ok(command)
    }
}

/// `program` as `user`, or as whoever this is.
pub fn command(user: Option<&User>, program: &Path) -> Command {
    user.map_or_else(|| Command::new(program), |user| user.command(program))
}

fn other(why: impl Into<String>) -> std::io::Error {
    std::io::Error::other(why.into())
}

/// A file read whole, and never through a link.
fn read(path: &Path) -> std::io::Result<String> {
    let mut text = String::new();
    std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(path)?.take(4096).read_to_string(&mut text)?;
    Ok(text.trim().to_owned())
}

/// Who asks the hub in `data`, as its socket is shown it.
pub fn caller(data: &Path) -> std::io::Result<Value> {
    Ok(json!({ "kind": "member", "member": read(&data.join("owner"))?, "key": read(&data.join("local.key"))? }))
}

/// A line to the hub in `data` held by `user`. Its first answer says whom
/// it speaks as, or why there is none; the key stays on that side.
pub fn line_as(user: &User, data: &Path) -> std::io::Result<UnixStream> {
    let (ours, theirs) = UnixStream::pair()?;
    let stdin = std::os::fd::OwnedFd::from(theirs.try_clone()?);
    let mut child = user.pill(LINE)?.arg(data).stdin(stdin).stdout(std::os::fd::OwnedFd::from(theirs)).stderr(Stdio::null()).spawn()?;
    // It ends with the line; someone has to hear that it did.
    std::thread::spawn(move || child.wait());
    Ok(ours)
}

fn line(data: &Path) -> std::io::Result<()> {
    let say = |said: Value| {
        let mut out = std::io::stdout().lock();
        writeln!(out, "{said}").and_then(|()| out.flush())
    };
    let (caller, hub) = match caller(data).and_then(|caller| Ok((caller, UnixStream::connect(data.join("hub.sock"))?))) {
        Ok(both) => both,
        Err(why) => return say(json!({ "down": why.to_string() })),
    };
    say(json!({ "member": caller["member"] }))?;
    let mut to_hub = hub.try_clone()?;
    std::thread::spawn(move || {
        for asked in BufReader::new(std::io::stdin()).lines().map_while(Result::ok) {
            let Ok(Value::Object(mut asked)) = serde_json::from_str(&asked) else { break };
            asked.insert("as".into(), caller.clone());
            if writeln!(to_hub, "{}", Value::Object(asked)).is_err() {
                break;
            }
        }
        let _ = to_hub.shutdown(std::net::Shutdown::Write);
    });
    let mut from_hub = hub;
    let mut out = std::io::stdout().lock();
    let mut piece = [0u8; 16 * 1024];
    loop {
        let n = from_hub.read(&mut piece)?;
        if n == 0 {
            return Ok(());
        }
        out.write_all(&piece[..n])?;
        out.flush()?;
    }
}

/// Has `user` (or whoever this is) see that `data` can be written in, and
/// make `logs/` there when that is asked for.
pub fn folder_ready(user: Option<&User>, data: &Path, logs: bool) -> bool {
    let Some(user) = user else { return ready(data, logs, false).is_ok() };
    let Ok(mut command) = user.pill(FOLDER) else { return false };
    command.arg(data);
    if logs {
        command.arg("logs");
    }
    run_command(&mut command, Duration::from_secs(10), |_| false).is_some_and(|ran| ran.ok)
}

/// `strict`: for a service of root's, whose manager writes the logs there:
/// no link is taken for the folder or for anything it writes.
fn ready(data: &Path, logs: bool, strict: bool) -> std::io::Result<()> {
    let writable = |path: &Path| {
        let name = std::ffi::CString::new(path.as_os_str().as_encoded_bytes())?;
        // SAFETY: the name outlives the call, which only asks.
        if unsafe { libc::access(name.as_ptr(), libc::W_OK) } == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
    };
    let real = |path: &Path| match std::fs::symlink_metadata(path) {
        Ok(meta) if strict && meta.is_symlink() => Err(other(format!("{} is a link", path.display()))),
        Ok(_) => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    };
    real(data)?;
    writable(data)?;
    if !logs {
        return Ok(());
    }
    let folder = data.join("logs");
    if !real(&folder)? {
        std::fs::DirBuilder::new().mode(0o700).create(&folder)?;
    }
    writable(&folder)?;
    for service in ["hub", "node"] {
        for end in ["out", "err"] {
            let log = folder.join(format!("pill-{service}.{end}.log"));
            if real(&log)? {
                writable(&log)?;
            }
        }
    }
    Ok(())
}

/// `program` run in this window as `user`, its words in the folder's log,
/// which that user opens.
pub fn in_window(user: Option<&User>, data: &Path, program: &Path) -> std::io::Result<Command> {
    let mut command = match user {
        Some(user) => user.pill(WINDOW)?,
        None => {
            let mut command = Command::new(std::env::current_exe()?);
            command.arg(WINDOW);
            command
        }
    };
    command.arg(data).arg(program).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    Ok(command)
}

/// Becomes the program: the same process, so what watches for the window's
/// end still has it for its parent. Comes back only with why it could not.
fn window(data: &Path, program: &Path, args: &[String]) -> std::io::Error {
    let open = || {
        let folder = data.join("logs");
        match std::fs::symlink_metadata(&folder) {
            Ok(meta) if !meta.is_dir() => return Err(other(format!("{} is no folder", folder.display()))),
            Ok(_) => {}
            Err(_) => std::fs::DirBuilder::new().mode(0o700).create(&folder)?,
        }
        std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(folder.join(WINDOW_LOG))
    };
    match open().and_then(|log| Ok((log.try_clone()?, log))) {
        Ok((out, err)) => Command::new(program).args(args).stdout(out).stderr(err).exec(),
        Err(why) => why,
    }
}

/// The end of a log in a folder of `user`'s, read by them.
pub fn log_of(user: Option<&User>, path: &Path) -> String {
    let end = match user {
        None => tail(path).unwrap_or_default(),
        Some(user) => {
            let ran = user.pill(LOG).ok().and_then(|mut command| run_command(command.arg(path), Duration::from_secs(10), |_| false));
            return ran.filter(|ran| ran.ok).map(|ran| ran.out).unwrap_or_default();
        }
    };
    String::from_utf8_lossy(&end).into_owned()
}

fn tail(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut file = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(path)?;
    let long = file.metadata()?.len();
    file.seek(std::io::SeekFrom::Start(long.saturating_sub(TAIL)))?;
    let mut end = Vec::new();
    file.take(TAIL).read_to_end(&mut end)?;
    Ok(end)
}

/// Has `user` (or whoever this is) keep `text` in `data`, for its owner
/// alone to read, or take away what was kept: whether it is so.
pub fn keeps(user: Option<&User>, data: &Path, text: Option<&str>) -> bool {
    let Some(user) = user else { return keep(data, text).is_ok() };
    let Ok(mut command) = user.pill(KEEP) else { return false };
    command.arg(data).args(text);
    run_command(&mut command, Duration::from_secs(10), |_| false).is_some_and(|ran| ran.ok)
}

/// What [`keeps`] kept in `data`, read by the same; nothing if there is none.
pub fn kept(user: Option<&User>, data: &Path) -> String {
    log_of(user, &data.join(KEPT))
}

/// Put in place whole: a link there is replaced, and never written through.
fn keep(data: &Path, text: Option<&str>) -> std::io::Result<()> {
    let path = data.join(KEPT);
    let gone = |path: &Path| match std::fs::remove_file(path) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    };
    let Some(text) = text else { return gone(&path) };
    let new = data.join(format!(".{KEPT}.new"));
    gone(&new)?;
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&new)?;
    file.write_all(text.as_bytes()).and_then(|()| file.sync_all()).and_then(|()| std::fs::rename(&new, &path)).inspect_err(|_| drop(gone(&new)))
}

/// `data` with no `/` at its end: with one there, a link is looked through
/// and not seen.
pub fn itself(data: &Path) -> PathBuf {
    data.components().collect()
}

/// Whose folder `data` is, for root: they are who opens what is in it. None
/// when it is root's own, or this is not root.
pub fn keeper(root: bool, data: &Path, configured: Option<&str>) -> Result<Option<User>, String> {
    if !root {
        return Ok(None);
    }
    let data = &itself(data);
    let meta = std::fs::symlink_metadata(data).ok();
    if meta.as_ref().is_some_and(std::fs::Metadata::is_symlink) {
        return Err(format!("{} is a link. Name the folder itself with --data", data.display()));
    }
    // Whether or not the folder is there now: it may be back by the time it
    // is opened.
    if let Some(name) = configured.filter(|name| *name != "root") {
        return crate::host::user_named(name).map(Some).ok_or_else(|| format!("There's no user {name} here"));
    }
    let Some(meta) = meta else { return Ok(None) };
    match meta.uid() {
        0 => Ok(None),
        uid => crate::host::user_of(uid).map(Some).ok_or_else(|| format!("{} belongs to no user here", data.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn me() -> User {
        // SAFETY: takes nothing and cannot fail.
        crate::host::user_of(unsafe { libc::geteuid() }).unwrap()
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-tui-aside-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_program_run_as_another_is_given_none_of_this_ones_environment() {
        // Cargo gives every test this one: here it stands for a secret.
        assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
        let out = me().command("/usr/bin/env").output().unwrap();
        let said = String::from_utf8(out.stdout).unwrap();
        for line in said.lines() {
            let name = line.split('=').next().unwrap();
            assert!(["PATH", "HOME", "USER", "LOGNAME", "LANG", "LANGUAGE", "TZ", "PWD", "SHLVL", "_"].contains(&name) || name.starts_with("LC_"), "{line}");
        }
        assert!(said.contains(&format!("PATH={PATH}\n")), "nor its PATH: {said}");
    }

    #[test]
    fn no_link_in_the_folder_is_ever_followed() {
        let dir = scratch("links");
        let secret = dir.join("secret");
        std::fs::write(&secret, "root's own").unwrap();
        let data = dir.join("hub");
        std::fs::create_dir_all(data.join("logs")).unwrap();
        for name in ["owner", "local.key"] {
            std::fs::write(data.join("owner"), "mem_1").unwrap();
            std::fs::write(data.join("local.key"), "key").unwrap();
            assert_eq!(caller(&data).unwrap(), json!({ "kind": "member", "member": "mem_1", "key": "key" }));
            std::fs::remove_file(data.join(name)).unwrap();
            std::os::unix::fs::symlink(&secret, data.join(name)).unwrap();
            assert!(caller(&data).is_err(), "{name}");
            std::fs::remove_file(data.join(name)).unwrap();
        }
        // The window's log, and those a service manager writes.
        std::os::unix::fs::symlink(&secret, data.join("logs").join(WINDOW_LOG)).unwrap();
        let why = window(&data, Path::new("/bin/true"), &[]);
        assert_eq!(why.raw_os_error(), Some(libc::ELOOP), "{why}");
        assert!(tail(&data.join("logs").join(WINDOW_LOG)).is_err());
        assert!(ready(&data, true, true).is_ok());
        std::os::unix::fs::symlink(&secret, data.join("logs/pill-hub.err.log")).unwrap();
        assert!(ready(&data, true, true).is_err());
        // Nor the folders themselves.
        std::fs::remove_dir_all(data.join("logs")).unwrap();
        std::os::unix::fs::symlink(&dir, data.join("logs")).unwrap();
        assert!(ready(&data, true, true).is_err());
        assert!(window(&data, Path::new("/bin/true"), &[]).to_string().contains("no folder"));
        std::os::unix::fs::symlink(&data, dir.join("link")).unwrap();
        assert!(ready(&dir.join("link"), false, true).is_err());
        assert!(keeper(true, &dir.join("link"), None).is_err());
        assert!(keeper(true, &dir.join("link/"), None).is_err(), "nor by a / at its end");
        // What is kept in it takes a link's place.
        std::os::unix::fs::symlink(&secret, data.join(KEPT)).unwrap();
        assert_eq!(kept(None, &data), "");
        assert!(keeps(None, &data, Some("{}")) && kept(None, &data) == "{}");
        let meta = std::fs::symlink_metadata(data.join(KEPT)).unwrap();
        assert!(meta.is_file() && meta.mode() & 0o777 == 0o600);
        assert!(keeps(None, &data, None) && keeps(None, &data, None) && !data.join(KEPT).exists());
        assert_eq!(std::fs::read_to_string(&secret).unwrap(), "root's own");
    }

    #[test]
    fn root_opens_a_folder_as_whoever_it_belongs_to() {
        let dir = scratch("keeper");
        let mine = me();
        // Named in the service, or else its owner; never root by default.
        assert_eq!(keeper(true, &dir, Some(&mine.name)).unwrap().map(|user| user.uid), Some(mine.uid).filter(|uid| *uid != 0));
        assert_eq!(keeper(true, &dir, None).unwrap().map(|user| user.uid), Some(mine.uid).filter(|uid| *uid != 0));
        assert!(keeper(true, &dir, Some("no-such-user-here")).is_err());
        // With no folder there, it is still the service's user who opens it.
        let gone = dir.join("gone");
        if mine.uid != 0 {
            assert_eq!(keeper(true, &gone, Some(&mine.name)).unwrap().map(|user| user.uid), Some(mine.uid));
        }
        assert_eq!(keeper(true, &gone, None), Ok(None));
        assert_eq!(keeper(false, &dir, Some("no-such-user-here")), Ok(None), "anyone else is themselves");
    }
}
