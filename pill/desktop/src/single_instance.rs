//! One copy of the shell at a time. Opening Pill while it already runs
//! (shown, minimized, or hidden to the Menu Bar) brings the running copy's
//! window forward instead of starting a second shell that would race it for
//! the tray, the global shortcut and the hub.
//!
//! - An exclusive lock the OS holds for this process, `<data>/desktop-instance.lock`:
//!   `flock` on macOS and Linux, a file opened with no sharing on Windows. It
//!   goes with the process however it ends (a crash, `SIGKILL`), is never
//!   handed to a child (`O_CLOEXEC`; Windows handles are not inherited), and
//!   the file is never removed (a removed `flock` file lets two copies lock
//!   two inodes). It is owner-only (0600; `pill-platform`'s access list on
//!   Windows).
//! - The copy holding it listens on `127.0.0.1:<any port>` and writes where,
//!   with a 256-bit token minted for this launch, to `<data>/desktop-instance.json`
//!   (0600). A second copy sends `ACTIVATE <token>`: the first brings its
//!   window forward and says `OK`, or says `EXITING` while it stops (the hub
//!   drains for up to 30 s), and the second waits for the lock and starts in
//!   its place. Anything else on the port is closed unanswered.
//! - On Windows the helper that puts an update in holds the lock while it does
//!   (`win_swap`): the copy that ends hands it over without ever letting it go
//!   ([`Guard::lend`]), so no copy opened meanwhile starts on half an app. One
//!   that is opened asks the helper, as it would a running copy, and Pill
//!   opens once the update is in.
//! - A lock that cannot be taken for any reason but another copy holding it
//!   (a read-only or exotic file system) lets the shell start anyway.
//!
//! The token is never logged.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

pub const LOCK_FILE: &str = "desktop-instance.lock";
pub const META_FILE: &str = "desktop-instance.json";
const META_VERSION: u32 = 1;
/// The longest line either side reads.
const MAX_LINE: usize = 256;
/// The largest `desktop-instance.json` read.
const MAX_META: u64 = 4096;
/// Each connect, read and write on the activation port.
const IO_TIMEOUT: Duration = Duration::from_millis(500);
/// Between tries while another copy starts or stops.
const BACKOFF: Duration = Duration::from_millis(25);

/// How long a second copy waits.
#[derive(Debug, Clone, Copy)]
pub struct Options {
    /// For the running copy to answer (it may be starting: the lock taken,
    /// `desktop-instance.json` not written yet).
    pub activate_wait: Duration,
    /// For a copy that said `EXITING` to let the lock go: the hub's drain
    /// (`hub::DRAIN_FOR`, 30 s) and some.
    pub handoff_wait: Duration,
}

impl Default for Options {
    fn default() -> Self {
        Options { activate_wait: Duration::from_secs(2), handoff_wait: Duration::from_secs(35) }
    }
}

/// What starting found.
#[derive(Debug)]
pub enum Outcome {
    /// This is the one copy; keep the guard for as long as it runs.
    Primary(Guard),
    /// Another copy runs. `activated`: it was told to show its window.
    /// This one should end without starting anything.
    Secondary { activated: bool },
    /// No lock could be had (said on stderr): start anyway, unguarded.
    Unavailable,
}

/// The lock and the activation listener of the copy that runs. Dropping it
/// (or [`Guard::release`]) stops the listener, removes `desktop-instance.json`
/// while the lock is still held, then lets the lock go.
pub struct Guard {
    inner: Option<Inner>,
}

struct Inner {
    lock: File,
    meta: PathBuf,
    /// The listener, when it could be started.
    listener: Option<Listener>,
}

struct Listener {
    port: u16,
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

struct Shared {
    token: String,
    exiting: AtomicBool,
    stopped: AtomicBool,
}

impl std::fmt::Debug for Guard {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let port = self.inner.as_ref().and_then(|i| i.listener.as_ref()).map(|l| l.port);
        f.debug_struct("Guard").field("port", &port).finish_non_exhaustive()
    }
}

impl Guard {
    /// From now on a copy started is told `EXITING` and waits for this one
    /// to let the lock go, rather than asking a shell that is stopping to
    /// show its window.
    pub fn begin_shutdown(&self) {
        if let Some(listener) = self.inner.as_ref().and_then(|i| i.listener.as_ref()) {
            listener.shared.exiting.store(true, Ordering::SeqCst);
        }
    }

    /// Lets the lock go (as dropping the guard does).
    pub fn release(mut self) {
        self.release_inner();
    }

    /// The same lock, held by the process `to` as well: it stays taken until
    /// both have let it go. Answers the handle's value there.
    #[cfg(windows)]
    pub fn lend(&self, to: &std::process::Child) -> io::Result<u64> {
        use std::os::windows::io::AsRawHandle;
        let inner = self.inner.as_ref().ok_or(io::ErrorKind::NotFound)?;
        crate::win_os::duplicate_into(inner.lock.as_raw_handle(), to.as_raw_handle())
    }

    fn release_inner(&mut self) {
        let Some(mut inner) = self.inner.take() else { return };
        if let Some(listener) = inner.listener.as_mut() {
            listener.stop();
        }
        // Still holding the lock: no copy after this one can have written its own yet.
        if let Err(err) = std::fs::remove_file(&inner.meta) {
            if err.kind() != io::ErrorKind::NotFound {
                eprintln!("pill-desktop: removing {}: {err}", inner.meta.display());
            }
        }
        drop(inner.lock);
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        self.release_inner();
    }
}

impl Listener {
    fn stop(&mut self) {
        self.shared.exiting.store(true, Ordering::SeqCst);
        self.shared.stopped.store(true, Ordering::SeqCst);
        let Some(thread) = self.thread.take() else { return };
        // `accept` is woken by a connection of our own; without one the
        // thread is left to end with the process rather than waited on.
        let woke = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)), IO_TIMEOUT);
        match woke {
            Ok(stream) => {
                drop(stream);
                let _ = thread.join();
            }
            Err(err) => eprintln!("pill-desktop: stopping the single-instance listener: {err}"),
        }
    }
}

/// Takes the lock for this copy, or tells the copy that holds it to show its
/// window. `on_activate` runs on the listener's thread each time another
/// copy is opened: it must not block (hand the work to the main thread).
pub fn acquire(data: &Path, on_activate: impl Fn() + Send + Sync + 'static) -> Outcome {
    acquire_with(data, Options::default(), on_activate)
}

pub fn acquire_with(data: &Path, options: Options, on_activate: impl Fn() + Send + Sync + 'static) -> Outcome {
    let lock_path = data.join(LOCK_FILE);
    let meta_path = data.join(META_FILE);
    let on_activate: Arc<dyn Fn() + Send + Sync> = Arc::new(on_activate);
    let started = Instant::now();
    let mut deadline = started + options.activate_wait;
    // Another copy was seen holding the lock: from then on, never start unguarded beside it.
    let mut saw_held = false;
    // The token of the copy that said `EXITING`: it is not asked again, but a
    // copy that takes the lock it lets go first (a new token) is.
    let mut exiting_token: Option<String> = None;
    loop {
        match try_lock(&lock_path) {
            TryLock::Acquired(lock) => return Outcome::Primary(become_primary(lock, meta_path, on_activate)),
            TryLock::Failed(err) if saw_held => {
                crate::hub::say(data, &format!("{} cannot be locked ({err}) while another copy of Pill holds it; not starting a second", lock_path.display()));
                return Outcome::Secondary { activated: false };
            }
            TryLock::Failed(err) => {
                eprintln!("pill-desktop: {} cannot be locked ({err}); starting without the single-instance guard", lock_path.display());
                return Outcome::Unavailable;
            }
            TryLock::Held => saw_held = true,
        }
        if let Some(meta) = read_meta(&meta_path).filter(|meta| exiting_token.as_deref() != Some(meta.token.as_str())) {
            match activate(&meta) {
                Reply::Ok => return Outcome::Secondary { activated: true },
                Reply::Exiting => {
                    exiting_token = Some(meta.token);
                    deadline = Instant::now() + options.handoff_wait;
                }
                Reply::None => {}
            }
        }
        if Instant::now() >= deadline {
            // At launch, the copy that gets this says nothing more and ends: opened from Finder, the log alone tells why.
            // `put_back` (`main`) keeps running without the lock, and leaves the reason to this line too.
            let missing = if exiting_token.is_some() { "finish quitting" } else { "answer" };
            crate::hub::say(data, &format!("Pill is already running but did not {missing} within {:?}", started.elapsed()));
            return Outcome::Secondary { activated: false };
        }
        std::thread::sleep(BACKOFF);
    }
}

/// Holds the lock another process [lent](Guard::lend) this one as the one
/// copy does: `on_activate` runs when a copy is opened meanwhile.
#[cfg(windows)]
pub fn take_over(data: &Path, lock: File, on_activate: impl Fn() + Send + Sync + 'static) -> Guard {
    become_primary(lock, data.join(META_FILE), Arc::new(on_activate))
}

/// Takes the lock if no copy holds it `within` that long, asking none to show
/// itself. None when one does; an error when it cannot be locked at all,
/// which is how a copy starts without it ([`Outcome::Unavailable`]).
#[cfg(windows)]
pub fn take_quietly(data: &Path, within: Duration, on_activate: impl Fn() + Send + Sync + 'static) -> io::Result<Option<Guard>> {
    let until = Instant::now() + within;
    loop {
        match try_lock(&data.join(LOCK_FILE)) {
            TryLock::Acquired(lock) => return Ok(Some(take_over(data, lock, on_activate))),
            TryLock::Held if Instant::now() < until => std::thread::sleep(BACKOFF),
            TryLock::Held => return Ok(None),
            TryLock::Failed(err) => return Err(err),
        }
    }
}

fn become_primary(lock: File, meta: PathBuf, on_activate: Arc<dyn Fn() + Send + Sync>) -> Guard {
    let listener = match start_listener(&meta, on_activate) {
        Ok(listener) => Some(listener),
        Err(err) => {
            // Still the one copy; another opened now cannot bring this one forward.
            eprintln!("pill-desktop: the single-instance listener: {err}");
            None
        }
    };
    Guard { inner: Some(Inner { lock, meta, listener }) }
}

fn start_listener(meta_path: &Path, on_activate: Arc<dyn Fn() + Send + Sync>) -> io::Result<Listener> {
    let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let port = socket.local_addr()?.port();
    let shared = Arc::new(Shared { token: mint_token()?, exiting: AtomicBool::new(false), stopped: AtomicBool::new(false) });
    let thread = {
        let shared = shared.clone();
        std::thread::Builder::new().name("pill-single-instance".into()).spawn(move || serve(socket, &shared, &*on_activate))?
    };
    let mut listener = Listener { port, shared, thread: Some(thread) };
    let meta = Meta { version: META_VERSION, pid: std::process::id(), port, token: listener.shared.token.clone() };
    if let Err(err) = write_meta(meta_path, &meta) {
        listener.stop();
        return Err(err);
    }
    Ok(listener)
}

fn serve(socket: TcpListener, shared: &Shared, on_activate: &(dyn Fn() + Send + Sync)) {
    for conn in socket.incoming() {
        if shared.stopped.load(Ordering::SeqCst) {
            break;
        }
        match conn {
            Ok(stream) => answer(stream, shared, on_activate),
            // Out of descriptors and the like: not a loop that spins.
            Err(_) => std::thread::sleep(BACKOFF),
        }
    }
}

/// One connection: a good `ACTIVATE <token>` is answered, anything else is closed unanswered.
fn answer(mut stream: TcpStream, shared: &Shared, on_activate: &(dyn Fn() + Send + Sync)) {
    let Some(line) = read_line(&mut stream, MAX_LINE) else { return };
    let Some(given) = line.strip_prefix("ACTIVATE ") else { return };
    if !constant_time_eq(given.as_bytes(), shared.token.as_bytes()) {
        return;
    }
    let reply: &[u8] = if shared.exiting.load(Ordering::SeqCst) {
        b"EXITING\n"
    } else {
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(on_activate)).is_err() {
            eprintln!("pill-desktop: bringing the window forward failed");
        }
        b"OK\n"
    };
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    let _ = stream.write_all(reply);
}

/// One line of at most `max` bytes ending in `\n`, read within [`IO_TIMEOUT`]
/// all told; `None` for anything longer, slower, cut off or not UTF-8.
fn read_line(stream: &mut TcpStream, max: usize) -> Option<String> {
    let until = Instant::now() + IO_TIMEOUT;
    let mut buf = Vec::with_capacity(64);
    let mut chunk = [0u8; 64];
    loop {
        let left = until.checked_duration_since(Instant::now()).filter(|d| !d.is_zero())?;
        stream.set_read_timeout(Some(left)).ok()?;
        let n = match stream.read(&mut chunk) {
            Ok(0) => return None,
            Ok(n) => n,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return None,
        };
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = buf.iter().position(|&b| b == b'\n') {
            if end > max {
                return None;
            }
            buf.truncate(end);
            return String::from_utf8(buf).ok();
        }
        if buf.len() > max {
            return None;
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reply {
    Ok,
    Exiting,
    /// Nothing usable: no answer, a refused or stale port.
    None,
}

fn activate(meta: &Meta) -> Reply {
    let Ok(mut stream) = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, meta.port)), IO_TIMEOUT) else { return Reply::None };
    if stream.set_write_timeout(Some(IO_TIMEOUT)).is_err() || stream.write_all(format!("ACTIVATE {}\n", meta.token).as_bytes()).is_err() {
        return Reply::None;
    }
    match read_line(&mut stream, 16).as_deref() {
        Some("OK") => Reply::Ok,
        Some("EXITING") => Reply::Exiting,
        _ => Reply::None,
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Meta {
    version: u32,
    pid: u32,
    port: u16,
    token: String,
}

impl std::fmt::Debug for Meta {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Meta").field("version", &self.version).field("pid", &self.pid).field("port", &self.port).field("token", &"<redacted>").finish()
    }
}

fn mint_token() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| io::Error::other(e.to_string()))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn valid_token(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Equal in time that does not depend on where they differ; `expected` sets
/// how many bytes are looked at.
fn constant_time_eq(given: &[u8], expected: &[u8]) -> bool {
    let mut diff = given.len() ^ expected.len();
    for (i, e) in expected.iter().enumerate() {
        diff |= (given.get(i).copied().unwrap_or(0) ^ e) as usize;
    }
    diff == 0
}

/// `desktop-instance.json`, whole or not at all: a temporary file (0600,
/// never through a link) renamed over it. Not synced to disk: it means
/// nothing past this boot (the lock it sits beside does not outlive the
/// process either).
///
/// On Windows: owner-only from its first moment and put in place in one
/// step (`pill-platform`'s access list and `ReplaceFileW`, which waits out
/// another copy reading it).
#[cfg(windows)]
fn write_meta(path: &Path, meta: &Meta) -> io::Result<()> {
    let bytes = serde_json::to_vec(meta).map_err(io::Error::other)?;
    crate::win_os::write_private_atomic(path, &bytes)
}

#[cfg(not(windows))]
fn write_meta(path: &Path, meta: &Meta) -> io::Result<()> {
    let bytes = serde_json::to_vec(meta).map_err(io::Error::other)?;
    let tmp = path.with_file_name(format!("{META_FILE}.{}.tmp", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600).custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    let written = options.open(&tmp).and_then(|mut file| file.write_all(&bytes));
    // Windows refuses a rename over a file another copy has open for the moment it reads it.
    let renamed = written.and_then(|()| {
        let mut tries = 0;
        loop {
            match std::fs::rename(&tmp, path) {
                Err(_) if cfg!(windows) && tries < 3 => {
                    tries += 1;
                    std::thread::sleep(BACKOFF);
                }
                done => return done,
            }
        }
    });
    if renamed.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    renamed
}

/// A plain file of at most [`MAX_META`] bytes naming a loopback port and a well-formed token.
fn read_meta(path: &Path) -> Option<Meta> {
    let md = std::fs::symlink_metadata(path).ok()?;
    if !md.is_file() || md.len() > MAX_META {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    #[cfg(windows)]
    crate::win_os::no_follow(&mut options);
    let file = options.open(path).ok()?;
    // Windows: the name itself opened, a link refused by its handle, and
    // its access list this user's alone (it carries the instance's token).
    #[cfg(windows)]
    {
        use pill_platform::storage::{OsStorage, PrivateStorage};
        if crate::win_os::is_link_or_dir(&file) || OsStorage.check_private(path).is_err() {
            return None;
        }
    }
    let mut buf = Vec::new();
    file.take(MAX_META + 1).read_to_end(&mut buf).ok()?;
    if buf.len() as u64 > MAX_META {
        return None;
    }
    let meta: Meta = serde_json::from_slice(&buf).ok()?;
    (meta.version == META_VERSION && meta.port != 0 && valid_token(&meta.token)).then_some(meta)
}

enum TryLock {
    Acquired(File),
    /// Another copy holds it.
    Held,
    /// Anything else: started unguarded.
    Failed(io::Error),
}

#[cfg(unix)]
fn try_lock(path: &Path) -> TryLock {
    use std::os::unix::io::AsRawFd;
    let file = match OpenOptions::new().read(true).write(true).create(true).truncate(false).mode(0o600).custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC).open(path) {
        Ok(file) => file,
        Err(err) => return TryLock::Failed(err),
    };
    loop {
        // SAFETY: `file` is open for as long as the call lasts.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return TryLock::Acquired(file);
        }
        let err = io::Error::last_os_error();
        match err.raw_os_error() {
            Some(libc::EINTR) => continue,
            Some(code) if code == libc::EWOULDBLOCK || code == libc::EAGAIN => return TryLock::Held,
            _ => return TryLock::Failed(err),
        }
    }
}

/// Made owner-only when it is not there yet, and made so again once it is
/// locked, whoever made it: an older build let it inherit its folder's
/// access list, and one made here can be deleted before it is opened again,
/// which then makes one that inherits. Always, as `check_private` lets the
/// system's and the administrators' inherited entries pass. While it is
/// locked nothing can take its name (shared with nobody, so not renamed or
/// deleted), and the change itself needs no share of it (`WRITE_DAC`
/// alone). A file system that keeps no access lists still locks: said on
/// stderr, never a reason not to start.
#[cfg(windows)]
fn try_lock(path: &Path) -> TryLock {
    use pill_platform::storage::{OsStorage, PrivateStorage};
    use std::os::windows::fs::OpenOptionsExt;
    /// `ERROR_SHARING_VIOLATION`, `ERROR_LOCK_VIOLATION`.
    const HELD: [i32; 2] = [32, 33];
    // Closed again at once: that handle lets others delete the file. A
    // failure (there already, or no access lists here) is the open's to
    // judge, just below.
    drop(OsStorage.create_file_private(path));
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false).share_mode(0);
    // The name itself: a link or junction in the lock's place is refused.
    match crate::win_os::no_follow(&mut options).open(path) {
        Ok(file) if crate::win_os::is_link_or_dir(&file) => TryLock::Failed(io::Error::new(io::ErrorKind::PermissionDenied, "the lock file is a link")),
        Ok(file) => {
            if let Err(err) = OsStorage.make_file_private(path) {
                eprintln!("pill-desktop: the single-instance lock is not made private: {err}");
            }
            TryLock::Acquired(file)
        }
        Err(err) if err.raw_os_error().is_some_and(|code| HELD.contains(&code)) => TryLock::Held,
        Err(err) => TryLock::Failed(err),
    }
}

#[cfg(not(any(unix, windows)))]
fn try_lock(_path: &Path) -> TryLock {
    TryLock::Failed(io::Error::from(io::ErrorKind::Unsupported))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The lock goes over to another process with no moment when it is free, and a copy opened while that one holds it is
    /// heard by whoever took it over.
    #[cfg(windows)]
    #[test]
    fn a_lent_lock_is_held_until_both_let_it_go() {
        let dir = std::env::temp_dir().join(format!("pill-lent-lock-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let held = || matches!(try_lock(&dir.join(LOCK_FILE)), TryLock::Held);
        let guard = take_quietly(&dir, Duration::ZERO, || {}).unwrap().unwrap();
        assert!(held() && take_quietly(&dir, Duration::from_millis(60), || {}).unwrap().is_none());
        let mut other = std::process::Command::new("cmd.exe").args(["/c", "ping -n 60 127.0.0.1 >nul"]).spawn().unwrap();
        assert_ne!(guard.lend(&other).unwrap(), 0);
        guard.release();
        assert!(held(), "the other process holds it");
        other.kill().unwrap();
        other.wait().unwrap();
        let TryLock::Acquired(lock) = try_lock(&dir.join(LOCK_FILE)) else { panic!("free once it ended") };
        let asked = Arc::new(AtomicBool::new(false));
        let guard = {
            let asked = asked.clone();
            take_over(&dir, lock, move || asked.store(true, Ordering::SeqCst))
        };
        assert!(matches!(acquire(&dir, || {}), Outcome::Secondary { activated: true }));
        assert!(asked.load(Ordering::SeqCst));
        drop(guard);
        assert!(!held());
        let _ = std::fs::remove_dir_all(&dir);
    }
    use std::sync::atomic::AtomicUsize;

    /// The same test binary, run again as another copy of the shell (`child`).
    const CHILD_ENV: &str = "PILL_SI_CHILD";
    const CHILD_TEST: &str = "single_instance::tests::child";

    /// How many times two copies are opened at once (`two_copies_opened_at_once_start_one`).
    const RACES: usize = 10;

    const QUICK: Options = Options { activate_wait: Duration::from_secs(2), handoff_wait: Duration::from_secs(5) };

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("pill-si-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn counter() -> (Arc<AtomicUsize>, impl Fn() + Send + Sync + 'static) {
        let count = Arc::new(AtomicUsize::new(0));
        let c = count.clone();
        (count, move || {
            c.fetch_add(1, Ordering::SeqCst);
        })
    }

    fn primary(data: &Path, on_activate: impl Fn() + Send + Sync + 'static) -> Guard {
        match acquire_with(data, QUICK, on_activate) {
            Outcome::Primary(guard) => guard,
            other => panic!("expected the lock, got {other:?}"),
        }
    }

    fn word(outcome: &Outcome) -> &'static str {
        match outcome {
            Outcome::Primary(_) => "primary",
            Outcome::Secondary { activated: true } => "activated",
            Outcome::Secondary { activated: false } => "secondary",
            Outcome::Unavailable => "unavailable",
        }
    }

    fn wait_for(path: &Path, within: Duration) -> bool {
        let until = Instant::now() + within;
        while !path.exists() {
            if Instant::now() >= until {
                return false;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        true
    }

    /// Not a test of its own: with `PILL_SI_CHILD` set it is another copy of
    /// the shell, in a process of its own. `hold:<data>` takes the lock and
    /// waits to be killed; `probe:<data>` starts as a copy would and writes
    /// what it found to `<data>/probe.out`; `race:<dir>` does so in each of
    /// `<dir>/0`, `<dir>/1`, ... as its `go` appears, writing to
    /// `<pid>.out` there and keeping every lock it took until it is killed.
    #[test]
    fn child() {
        let Ok(task) = std::env::var(CHILD_ENV) else { return };
        let (mode, data) = task.split_once(':').expect("mode:data");
        let data = Path::new(data);
        match mode {
            "hold" => {
                let _guard = primary(data, || {});
                std::fs::write(data.join("ready"), b"").unwrap();
                std::thread::sleep(Duration::from_secs(60));
            }
            "probe" => {
                let outcome = acquire_with(data, Options { activate_wait: Duration::from_secs(2), handoff_wait: Duration::from_secs(2) }, || {});
                std::fs::write(data.join("probe.tmp"), word(&outcome)).unwrap();
                std::fs::rename(data.join("probe.tmp"), data.join("probe.out")).unwrap();
            }
            "race" => {
                let me = std::process::id();
                let options = Options { activate_wait: Duration::from_secs(20), handoff_wait: Duration::from_secs(20) };
                let mut kept = Vec::new();
                for round in 0..RACES {
                    let data = data.join(round.to_string());
                    std::fs::write(data.join(format!("{me}.ready")), b"").unwrap();
                    // Not slept on: both copies are to go at the same moment.
                    let until = Instant::now() + Duration::from_secs(60);
                    while !data.join("go").exists() {
                        assert!(Instant::now() < until, "round {round} never started");
                        std::hint::spin_loop();
                    }
                    let outcome = acquire_with(&data, options, || {});
                    std::fs::write(data.join(format!("{me}.tmp")), word(&outcome)).unwrap();
                    std::fs::rename(data.join(format!("{me}.tmp")), data.join(format!("{me}.out"))).unwrap();
                    kept.push(outcome);
                }
                std::thread::sleep(Duration::from_secs(60));
            }
            other => panic!("{other}"),
        }
    }

    /// A process a test started, killed and reaped however the test ends.
    struct KillOnDrop(std::process::Child);

    impl Drop for KillOnDrop {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    /// The lock taken within a moment, as `acquire_with` tries again. Unix: a
    /// child another test is starting in parallel holds a copy of every
    /// descriptor from `fork` until its `exec` (`O_CLOEXEC`) closes them.
    /// Windows: a program that opens every new file for a moment (a virus
    /// scanner, the indexer) makes a free lock read as held. Only a held one
    /// is tried again.
    fn lock_soon(path: &Path) -> Option<File> {
        let until = Instant::now() + if cfg!(windows) { Duration::from_secs(5) } else { Duration::from_millis(200) };
        loop {
            match try_lock(path) {
                TryLock::Acquired(lock) => return Some(lock),
                TryLock::Failed(err) => panic!("{}: {err}", path.display()),
                TryLock::Held if Instant::now() >= until => return None,
                TryLock::Held => std::thread::sleep(Duration::from_millis(5)),
            }
        }
    }

    fn child_command(mode: &str, data: &Path) -> std::process::Command {
        let mut command = std::process::Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", CHILD_TEST, "--nocapture", "--test-threads=1"]).env(CHILD_ENV, format!("{mode}:{}", data.display()));
        command
    }

    #[test]
    fn tokens_are_256_bits_of_lowercase_hex_and_compared_whole() {
        let (a, b) = (mint_token().unwrap(), mint_token().unwrap());
        assert!(valid_token(&a) && valid_token(&b));
        assert_ne!(a, b);
        assert!(!valid_token(&a.to_uppercase()));
        assert!(!valid_token(&a[..63]));
        assert!(!valid_token(&format!("{a}0")));
        assert!(constant_time_eq(a.as_bytes(), a.as_bytes()));
        assert!(!constant_time_eq(b"", a.as_bytes()));
        assert!(!constant_time_eq(&a.as_bytes()[..63], a.as_bytes()));
        assert!(!constant_time_eq(format!("{a}0").as_bytes(), a.as_bytes()));
        let meta = Meta { version: 1, pid: 1, port: 1, token: a.clone() };
        assert!(!format!("{meta:?}").contains(&a), "the token is never shown");
    }

    /// 1. The first copy holds the lock and says (0600) where it listens; letting go removes that and frees the lock.
    #[test]
    fn the_first_copy_holds_the_lock_and_says_where_it_listens() {
        let data = dir("first");
        let guard = primary(&data, || {});
        let meta = read_meta(&data.join(META_FILE)).expect("desktop-instance.json");
        assert_eq!(meta.version, 1);
        assert_eq!(meta.pid, std::process::id());
        assert_ne!(meta.port, 0);
        assert!(valid_token(&meta.token));
        let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(data.join(META_FILE)).unwrap()).unwrap();
        assert_eq!(raw["port"], meta.port);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for file in [META_FILE, LOCK_FILE] {
                assert_eq!(std::fs::metadata(data.join(file)).unwrap().permissions().mode() & 0o777, 0o600, "{file}");
            }
        }
        assert!(matches!(try_lock(&data.join(LOCK_FILE)), TryLock::Held));
        assert!(format!("{guard:?}").contains(&meta.port.to_string()));
        assert!(!format!("{guard:?}").contains(&meta.token), "the token is never shown");
        drop(guard);
        assert!(!data.join(META_FILE).exists());
        assert!(data.join(LOCK_FILE).exists(), "the lock file is never removed");
        assert!(lock_soon(&data.join(LOCK_FILE)).is_some());
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// 2. Each copy opened after it brings the first forward, once each.
    #[test]
    fn a_second_copy_brings_the_first_forward_each_time() {
        let data = dir("second");
        let (count, on_activate) = counter();
        let guard = primary(&data, on_activate);
        for n in 1..=3 {
            let outcome = acquire_with(&data, QUICK, || panic!("a second copy is never activated itself"));
            assert_eq!(word(&outcome), "activated");
            assert_eq!(count.load(Ordering::SeqCst), n);
        }
        drop(guard);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// 3. Anything on the port but a good `ACTIVATE <token>\n` is closed unanswered, and the listener goes on.
    #[test]
    fn bad_probes_are_closed_unanswered_and_the_listener_goes_on() {
        let data = dir("probes");
        let (count, on_activate) = counter();
        let guard = primary(&data, on_activate);
        let meta = read_meta(&data.join(META_FILE)).unwrap();
        let probe = |bytes: &[u8], end_write: bool| -> Vec<u8> {
            let mut s = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, meta.port)), IO_TIMEOUT).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let _ = s.write_all(bytes);
            if end_write {
                let _ = s.shutdown(std::net::Shutdown::Write);
            }
            let mut out = Vec::new();
            let _ = s.read_to_end(&mut out);
            out
        };
        let wrong = "0".repeat(64);
        let cases: Vec<(Vec<u8>, bool)> = vec![
            (format!("ACTIVATE {wrong}\n").into_bytes(), false),
            (b"ACTIVATE nope\n".to_vec(), false),
            (b"ACTIVATE \n".to_vec(), false),
            (format!("ACTIVATE  {}\n", meta.token).into_bytes(), false),
            (format!("activate {}\n", meta.token).into_bytes(), false),
            (format!("ACTIVATE {}0\n", meta.token).into_bytes(), false),
            (b"HELLO\n".to_vec(), false),
            (vec![b'A'; 300], false),
            (format!("ACTIVATE {}{}\n", meta.token, " ".repeat(MAX_LINE)).into_bytes(), false),
            (vec![0xff, 0xfe, b'\n'], false),
            // Cut off before its line ends, with the right token.
            (format!("ACTIVATE {}", meta.token).into_bytes(), true),
            (Vec::new(), true),
            // Says nothing: closed once its time is up.
            (Vec::new(), false),
        ];
        for (bytes, end_write) in &cases {
            assert!(probe(bytes, *end_write).is_empty(), "{:?}", String::from_utf8_lossy(bytes));
        }
        assert_eq!(count.load(Ordering::SeqCst), 0);
        assert_eq!(word(&acquire_with(&data, QUICK, || {})), "activated");
        assert_eq!(count.load(Ordering::SeqCst), 1);
        drop(guard);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// 4a. What a copy that crashed left (its `desktop-instance.json`, naming a dead port) is taken over at once.
    #[test]
    fn stale_metadata_beside_a_free_lock_is_taken_over_at_once() {
        let data = dir("stale");
        let dead = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        let stale = Meta { version: 1, pid: 1, port: dead, token: mint_token().unwrap() };
        write_meta(&data.join(META_FILE), &stale).unwrap();
        std::fs::write(data.join(LOCK_FILE), b"").unwrap();
        let started = Instant::now();
        let guard = primary(&data, || {});
        assert!(started.elapsed() < Duration::from_secs(1), "{:?}", started.elapsed());
        let meta = read_meta(&data.join(META_FILE)).unwrap();
        assert_eq!(meta.pid, std::process::id());
        assert_ne!(meta.token, stale.token);
        drop(guard);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// 4b. A copy killed outright (`SIGKILL`) leaves nothing that holds the next one back.
    #[cfg(unix)]
    #[test]
    fn a_copy_killed_outright_frees_the_lock() {
        let data = dir("killed");
        let mut child = KillOnDrop(child_command("hold", &data).stdout(std::process::Stdio::null()).spawn().unwrap());
        assert!(wait_for(&data.join("ready"), Duration::from_secs(20)), "the other copy took the lock");
        assert!(matches!(try_lock(&data.join(LOCK_FILE)), TryLock::Held));
        // Another process brought forward over the port.
        assert_eq!(word(&acquire_with(&data, QUICK, || {})), "activated");
        child.0.kill().unwrap();
        child.0.wait().unwrap();
        let started = Instant::now();
        let guard = primary(&data, || {});
        assert!(started.elapsed() < Duration::from_secs(1), "{:?}", started.elapsed());
        assert_eq!(read_meta(&data.join(META_FILE)).unwrap().pid, std::process::id());
        drop(guard);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// Two copies opened at the same moment, in processes of their own, with no lock file there yet: one starts, and
    /// the other brings it forward. On Windows the file is made, closed and opened again, and either copy may come
    /// between; its access list is this user's alone whichever does.
    #[test]
    fn two_copies_opened_at_once_start_one() {
        let root = dir("race");
        for round in 0..RACES {
            std::fs::create_dir(root.join(round.to_string())).unwrap();
        }
        let copies: Vec<KillOnDrop> = (0..2).map(|_| KillOnDrop(child_command("race", &root).stdout(std::process::Stdio::null()).spawn().unwrap())).collect();
        for round in 0..RACES {
            let data = root.join(round.to_string());
            for copy in &copies {
                assert!(wait_for(&data.join(format!("{}.ready", copy.0.id())), Duration::from_secs(30)), "round {round}: both are ready");
            }
            std::fs::write(data.join("go"), b"").unwrap();
            let mut found: Vec<String> = copies
                .iter()
                .map(|copy| {
                    let out = data.join(format!("{}.out", copy.0.id()));
                    assert!(wait_for(&out, Duration::from_secs(30)), "round {round}: both answer");
                    std::fs::read_to_string(out).unwrap()
                })
                .collect();
            found.sort();
            assert_eq!(found, ["activated", "primary"], "round {round}");
            #[cfg(windows)]
            assert_owner_only(&data.join(LOCK_FILE));
        }
        drop(copies);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 5. A child started while the lock is held (the watchdog, the hub) does not keep it.
    #[cfg(unix)]
    #[test]
    fn a_child_never_inherits_the_lock() {
        let data = dir("cloexec");
        let guard = primary(&data, || {});
        let child = KillOnDrop(std::process::Command::new("sleep").arg("30").spawn().unwrap());
        drop(guard);
        assert!(lock_soon(&data.join(LOCK_FILE)).is_some(), "the child kept the lock");
        drop(child);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// R2-N1: a copy that runs and has not begun its shutdown (the hub starting again from "Try again", or an exit
    /// that was prevented) keeps bringing itself forward for every copy opened, and says `EXITING` only once its
    /// shutdown has begun.
    #[test]
    fn only_a_shutdown_begun_turns_activation_into_a_handoff() {
        let data = dir("r2n1");
        let (count, on_activate) = counter();
        let guard = primary(&data, on_activate);
        let meta = read_meta(&data.join(META_FILE)).unwrap();
        for n in 1..=3 {
            assert_eq!(word(&acquire_with(&data, QUICK, || panic!("a second copy is never activated itself"))), "activated");
            assert_eq!(count.load(Ordering::SeqCst), n);
        }
        assert_eq!(activate(&meta), Reply::Ok);
        assert_eq!(count.load(Ordering::SeqCst), 4);
        guard.begin_shutdown();
        assert_eq!(activate(&meta), Reply::Exiting);
        assert_eq!(activate(&meta), Reply::Exiting, "it stays a handoff");
        assert_eq!(count.load(Ordering::SeqCst), 4, "a shell that is stopping is never brought forward");
        drop(guard);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// 6. A copy opened while the first stops is told `EXITING`, waits past its own answer time, and starts in its place.
    #[test]
    fn a_copy_opened_while_the_first_stops_waits_and_takes_over() {
        let data = dir("exiting");
        let (count, on_activate) = counter();
        let guard = primary(&data, on_activate);
        guard.begin_shutdown();
        assert_eq!(activate(&read_meta(&data.join(META_FILE)).unwrap()), Reply::Exiting);
        let (tx, rx) = std::sync::mpsc::channel();
        let waiting = {
            let data = data.clone();
            std::thread::spawn(move || {
                let started = Instant::now();
                tx.send(()).unwrap();
                let outcome = acquire_with(&data, Options { activate_wait: Duration::from_millis(300), handoff_wait: Duration::from_secs(10) }, || {});
                (word(&outcome), started.elapsed())
            })
        };
        // The hold is timed from after `started`, however late a loaded machine starts the thread.
        rx.recv().unwrap();
        let held_for = Duration::from_millis(1000);
        std::thread::sleep(held_for);
        assert!(!waiting.is_finished(), "it waits for the lock rather than giving up after 300 ms");
        guard.release();
        let (outcome, took) = waiting.join().unwrap();
        assert_eq!(outcome, "primary");
        assert!(took >= held_for - Duration::from_millis(50), "{took:?}");
        assert_eq!(count.load(Ordering::SeqCst), 0, "a stopping shell is never brought forward");
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// A copy waiting on one that said `EXITING` asks the copy that took the
    /// lock after it (a new token) instead of waiting all of `handoff_wait`.
    #[test]
    fn a_copy_waiting_on_one_quitting_brings_its_successor_forward() {
        let (data, other) = (dir("successor"), dir("successor-next"));
        let (quitting, on_quitting) = counter();
        let first = primary(&data, on_quitting);
        first.begin_shutdown();
        let waiting = {
            let data = data.clone();
            std::thread::spawn(move || {
                let started = Instant::now();
                let outcome = acquire_with(&data, Options { activate_wait: Duration::from_millis(300), handoff_wait: Duration::from_secs(30) }, || {});
                (word(&outcome), started.elapsed())
            })
        };
        std::thread::sleep(Duration::from_millis(600));
        assert!(!waiting.is_finished(), "it was told EXITING and waits past its 300 ms");
        // The next copy, as it would be once it took the lock first: its own
        // listener and token in `desktop-instance.json` (the lock itself is
        // still the first's here, so the waiter cannot take it instead).
        let (next, on_next) = counter();
        let successor = primary(&other, on_next);
        let successor_meta = read_meta(&other.join(META_FILE)).unwrap();
        write_meta(&data.join(META_FILE), &successor_meta).unwrap();
        let (outcome, took) = waiting.join().unwrap();
        assert_eq!(outcome, "activated");
        assert!(took < Duration::from_secs(10), "{took:?}");
        assert_eq!(next.load(Ordering::SeqCst), 1);
        assert_eq!(quitting.load(Ordering::SeqCst), 0);
        drop(successor);
        drop(first);
        std::fs::remove_dir_all(&data).unwrap();
        std::fs::remove_dir_all(&other).unwrap();
    }

    /// (7) Putting the old version back (`update::settle`, then the lock let go, then `update::relaunch`) starts
    /// it with the lock free: the copy it starts is the one copy, never waiting on the one that put it back.
    /// Linux: `update::relaunch` runs the target itself there (on macOS it is `open -n`).
    #[cfg(target_os = "linux")]
    #[test]
    fn the_old_version_put_back_starts_with_the_lock_free() {
        use std::os::unix::fs::PermissionsExt;
        let root = dir("put-back");
        let data = root.join("data");
        std::fs::create_dir_all(&data).unwrap();
        let target = root.join("Pill.AppImage");
        let old = crate::update::old_of(&target);
        let script = |path: &Path, body: &str| {
            std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        script(&target, "exit 1");
        let exe = std::env::current_exe().unwrap();
        script(&old, &format!("{CHILD_ENV}='probe:{}' exec '{}' --exact {CHILD_TEST} --nocapture --test-threads=1", data.display(), exe.display()));
        let (count, on_activate) = counter();
        let guard = primary(&data, on_activate);
        crate::update::settle(&target, false).unwrap();
        assert!(crate::update::on_probation(&target).is_none());
        guard.begin_shutdown();
        guard.release();
        crate::update::relaunch(&target).unwrap();
        assert!(wait_for(&data.join("probe.out"), Duration::from_secs(20)), "the old version started");
        assert_eq!(std::fs::read_to_string(data.join("probe.out")).unwrap(), "primary");
        assert_eq!(count.load(Ordering::SeqCst), 0);
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// A copy that gives up on the one holding the lock says why in `logs/hub.log`, never the token it had.
    #[test]
    fn a_copy_that_gives_up_says_why_in_the_log() {
        let data = dir("gives-up");
        let log = data.join("logs").join("hub.log");
        let brief = Options { activate_wait: Duration::from_millis(200), handoff_wait: Duration::from_millis(200) };

        // Held, but nobody listens where `desktop-instance.json` says.
        let TryLock::Acquired(lock) = try_lock(&data.join(LOCK_FILE)) else { panic!("the lock is free") };
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        let silent = Meta { version: META_VERSION, pid: std::process::id(), port, token: mint_token().unwrap() };
        write_meta(&data.join(META_FILE), &silent).unwrap();
        assert_eq!(word(&acquire_with(&data, brief, || {})), "secondary");
        let said = std::fs::read_to_string(&log).unwrap();
        assert!(said.starts_with("pill-desktop: Pill is already running but did not answer within "), "{said}");
        assert_eq!(said.lines().count(), 1, "{said}");
        assert!(!said.contains(&silent.token));
        drop(lock);

        // Quitting, and still not gone when the wait is over.
        std::fs::remove_file(&log).unwrap();
        let guard = primary(&data, || {});
        guard.begin_shutdown();
        let token = read_meta(&data.join(META_FILE)).unwrap().token;
        assert_eq!(word(&acquire_with(&data, brief, || {})), "secondary");
        let said = std::fs::read_to_string(&log).unwrap();
        assert!(said.starts_with("pill-desktop: Pill is already running but did not finish quitting within "), "{said}");
        assert_eq!(said.lines().count(), 1, "{said}");
        assert!(!said.contains(&token));
        drop(guard);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// Links are never followed: not to a lock file elsewhere, nor to a `desktop-instance.json`.
    #[cfg(unix)]
    #[test]
    fn links_are_never_followed() {
        let data = dir("links");
        let elsewhere = data.join("elsewhere");
        std::os::unix::fs::symlink(&elsewhere, data.join(LOCK_FILE)).unwrap();
        assert_eq!(word(&acquire_with(&data, QUICK, || {})), "unavailable");
        assert!(!elsewhere.exists());
        let real = data.join("real.json");
        write_meta(&real, &Meta { version: 1, pid: 1, port: 1, token: mint_token().unwrap() }).unwrap();
        assert!(read_meta(&real).is_some());
        std::os::unix::fs::symlink(&real, data.join(META_FILE)).unwrap();
        assert!(read_meta(&data.join(META_FILE)).is_none());
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn metadata_that_is_too_big_or_malformed_is_not_read() {
        let data = dir("meta");
        let path = data.join(META_FILE);
        let token = mint_token().unwrap();
        for bad in [
            serde_json::json!({ "version": 2, "pid": 1, "port": 1, "token": token }).to_string(),
            serde_json::json!({ "version": 1, "pid": 1, "port": 0, "token": token }).to_string(),
            serde_json::json!({ "version": 1, "pid": 1, "port": 1, "token": "abc" }).to_string(),
            serde_json::json!({ "version": 1, "pid": 1, "port": 1, "token": token, "pad": "x".repeat(5000) }).to_string(),
            "not json".to_owned(),
        ] {
            std::fs::write(&path, bad.as_bytes()).unwrap();
            assert!(read_meta(&path).is_none(), "{}", &bad[..bad.len().min(80)]);
        }
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// The entries of `path`'s access list, as `icacls` (in every Windows)
    /// writes them: `<who>:(<flags>)`, with `(I)` when inherited.
    /// `check_private` alone does not tell an inherited list from one of
    /// this user's own: it trusts the system and the administrators.
    #[cfg(windows)]
    fn access_entries(path: &Path) -> Vec<String> {
        let out = std::process::Command::new("icacls").arg(path).output().unwrap();
        assert!(out.status.success(), "{out:?}");
        String::from_utf8_lossy(&out.stdout).lines().filter(|line| line.contains(":(")).map(|line| line.trim().to_owned()).collect()
    }

    /// [`dir`], and what is made in it inherits an entry, whatever the
    /// temporary folder's own list hands down (on some machines nothing):
    /// everyone signed in may do anything with it.
    #[cfg(windows)]
    fn shared_dir(name: &str) -> PathBuf {
        let d = dir(name);
        // By its number: the group's name is in Windows' own language.
        let shared = std::process::Command::new("icacls").arg(&d).args(["/grant", "*S-1-5-11:(OI)(CI)F"]).output().unwrap();
        assert!(shared.status.success(), "{shared:?}");
        d
    }

    /// Private, with one entry (this user's) and nothing inherited.
    #[cfg(windows)]
    fn assert_owner_only(path: &Path) {
        use pill_platform::storage::{OsStorage, PrivateStorage};
        OsStorage.check_private(path).unwrap();
        let entries = access_entries(path);
        assert!(entries.len() == 1 && !entries[0].contains("(I)"), "{entries:?}");
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_a_new_lock_is_owner_only_and_held_alone() {
        let d = dir("windows-lock-new");
        let path = d.join(LOCK_FILE);
        let lock = lock_soon(&path).expect("the lock is free");
        assert_owner_only(&path);
        // Shared with nobody: not locked, read or deleted by another.
        assert!(matches!(try_lock(&path), TryLock::Held));
        assert!(File::open(&path).is_err());
        assert!(std::fs::remove_file(&path).is_err());
        drop(lock);
        assert!(lock_soon(&path).is_some());
        assert_owner_only(&path);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_an_older_builds_lock_is_made_owner_only_as_it_is_taken() {
        let d = shared_dir("windows-lock-old");
        let path = d.join(LOCK_FILE);
        // As an older build left it: its folder's list, inherited.
        std::fs::write(&path, b"").unwrap();
        let entries = access_entries(&path);
        assert!(entries.iter().any(|entry| entry.contains("(I)")), "inherited before: {entries:?}");
        let lock = lock_soon(&path).expect("the lock is free");
        assert_owner_only(&path);
        assert!(matches!(try_lock(&path), TryLock::Held), "still held once its list is changed");
        drop(lock);
        // And one everyone may read.
        let opened = std::process::Command::new("icacls").arg(&path).args(["/grant", "*S-1-1-0:R"]).output().unwrap();
        assert!(opened.status.success(), "{opened:?}");
        assert_eq!(access_entries(&path).len(), 2);
        let lock = lock_soon(&path).expect("the lock is free");
        assert_owner_only(&path);
        drop(lock);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Another of this user's programs deletes the lock file whenever it can, between its making and its opening among
    /// others (the opening then makes one that inherits): whichever file is locked is this user's alone.
    #[cfg(windows)]
    #[test]
    fn on_windows_a_lock_deleted_before_it_is_opened_is_still_owner_only() {
        let d = shared_dir("windows-lock-deleted");
        let path = d.join(LOCK_FILE);
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !done.load(Ordering::SeqCst) {
                    let _ = std::fs::remove_file(&path);
                }
            });
            // However it ends, a failed check included: the scope waits for the thread.
            struct Done<'a>(&'a AtomicBool);
            impl Drop for Done<'_> {
                fn drop(&mut self) {
                    self.0.store(true, Ordering::SeqCst);
                }
            }
            let _done = Done(&done);
            let (mut locked, mut failed, until) = (0, None, Instant::now() + Duration::from_secs(30));
            while locked < 60 {
                assert!(Instant::now() < until, "locked {locked} times; the last failure: {failed:?}");
                // Held or refused for a moment, while it is being deleted.
                let _lock = match try_lock(&path) {
                    TryLock::Acquired(lock) => lock,
                    TryLock::Held => continue,
                    TryLock::Failed(err) => {
                        failed = Some(err);
                        continue;
                    }
                };
                assert_owner_only(&path);
                locked += 1;
            }
        });
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_a_junction_in_the_locks_place_is_refused_and_not_followed() {
        let d = dir("windows-lock-link");
        let target = d.join("elsewhere");
        std::fs::create_dir(&target).unwrap();
        let before = access_entries(&target);
        let path = d.join(LOCK_FILE);
        crate::win_os::make_junction(&path, &target);
        assert!(matches!(try_lock(&path), TryLock::Failed(_)));
        assert_eq!(access_entries(&target), before, "what it points to is left as it was");
        assert_eq!(std::fs::read_dir(&target).unwrap().count(), 0);
        assert_eq!(word(&acquire_with(&d, QUICK, || {})), "unavailable", "Pill starts anyway");
        let _ = std::fs::remove_dir(&path);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_the_instance_file_is_private_and_read_back() {
        let d = dir("windows-meta");
        let meta = Meta { version: META_VERSION, pid: std::process::id(), port: 47000, token: "a".repeat(64) };
        let path = d.join(META_FILE);
        write_meta(&path, &meta).unwrap();
        write_meta(&path, &meta).unwrap();
        {
            use pill_platform::storage::{OsStorage, PrivateStorage};
            OsStorage.check_private(&path).unwrap();
        }
        assert_eq!(read_meta(&path).map(|m| m.port), Some(47000));
        let _ = std::fs::remove_dir_all(&d);
    }
}
