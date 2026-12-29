//! The guest agent: one exec request per connection (`pill_proto::vm::exec`).
//!
//! A connection carries a request (argv, cwd, env), then standard input; the
//! agent answers with standard output and error as they come, and the exit
//! last. A command that cannot start is answered with an error frame. A
//! connection whose first frame is `PING` is a readiness probe: it is
//! answered `PONG` at once and closed, with nothing forked or run, so the
//! node knows the agent is up in one round trip.
//!
//! Each command runs in a process group of its own. The node never closes
//! its side while a command runs (its input ends with a frame), so the
//! connection ending is the command's caller gone: killed, or timed out.
//! Then the whole group is ended, `SIGTERM` and, a moment later, `SIGKILL`,
//! and nothing it started keeps the VM awake.
//!
//! A command that does not read its input leaves the connection full, and its
//! end behind what is not read: the agent never comes to it, and a VMM may not
//! even take it from the machine. So the node also says it on a connection of
//! its own ([`wire::END`]), by the name it gave the command ([`Runs`]).
//!
//! In a VM (`Runner::as_owner`) no command runs as root: all run as the VM's
//! one user (`Runner::default_owner`), the machine's user who owns the
//! folders it shares, or `pill` (1000) where that owner is root. Who that is
//! is settled at boot, and `/home/pill` made theirs ([`prepare_vm_home`]).
//! That can take longer than the node waits for a VM to answer, so probes are
//! answered meanwhile and commands held until it is done ([`Settling`]).
//! There is no way back to root from a command: the image has no sudo or su.
//!
//! A whole harness runs the same way ([`wire::Launch`] with `harness`): the
//! node's `pill-node vm-exec --harness` sends it, with the signals its own
//! caller gets ([`wire::SIGNAL`]) passed on to the harness's group, a
//! terminal of its own when asked ([`wire::Launch::pty`]), and everything
//! it started ended with it when it exits. A harness not installed in the
//! guest is answered with [`wire::NOT_FOUND`], and its run fails: it never runs
//! on the machine.
//!
//! A command that asks for it ([`wire::LaunchVia::loopback_egress`]) has a
//! port of its own on `127.0.0.1` that leads to the machine's egress proxy,
//! for as long as it runs; and a connection whose first frame is
//! [`wire::TCP_CONNECT`] becomes one to a server on the guest's `127.0.0.1`
//! ([`loopback`]).

#![cfg(unix)]

pub mod loopback;

use std::collections::HashMap;
use std::ffi::{CStr, CString, OsStr, OsString};
use std::fs::OpenOptions;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd, OwnedFd, RawFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use pill_proto::vm::exec::{self, Exit};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::{Notify, mpsc, watch};

/// What the guest agent takes beyond `pill_proto::vm::exec`'s frames, and
/// the frames themselves: `pill-vm-wire`, which every node links (Windows
/// too) while only Unix builds this agent.
pub use pill_vm_wire as wire;
pub use pill_vm_wire::{read_frame, write_frame};

/// Folders a harness is looked for in besides `PATH`: the user's own, where
/// a harness installed without root lands.
pub const HARNESS_DIRS: &[&str] = &["/home/pill/.local/bin", "/opt/pill/harness/bin"];

/// Where `program` is: itself when it names a path, else the first runnable
/// file of that name in `path` (a `PATH` value) and `extra`.
pub fn find_program(program: &str, path: &str, extra: &[&str]) -> Option<std::path::PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let runnable = |p: &std::path::Path| std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0);
    if program.contains('/') {
        let p = std::path::PathBuf::from(program);
        return runnable(&p).then_some(p);
    }
    path.split(':').filter(|d| !d.is_empty()).chain(extra.iter().copied()).map(|dir| std::path::Path::new(dir).join(program)).find(|p| runnable(p))
}

/// How long a command's group has, after `SIGTERM`, before `SIGKILL`.
pub const TERM_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// Sends `signal` to every process of group `pgid`.
#[cfg(unix)]
fn signal_group(pgid: u32, signal: libc::c_int) {
    if pgid > 1 {
        // SAFETY: a plain kill(2) of a process group this agent made.
        unsafe {
            libc::kill(-(pgid as libc::pid_t), signal);
        }
    }
}

/// Ends a command whose caller is gone: its whole group, politely first.
async fn end_group(child: &mut tokio::process::Child, pgid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pgid) = pgid {
        signal_group(pgid, libc::SIGTERM);
        if tokio::time::timeout(TERM_GRACE, child.wait()).await.is_ok() {
            // The leader went; what it left in its group goes too.
            signal_group(pgid, libc::SIGKILL);
            return;
        }
        signal_group(pgid, libc::SIGKILL);
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
}

/// What the agent runs a command with.
#[derive(Clone, Debug, Default)]
pub struct Runner {
    /// Variables every command gets before the request's own (the guest's
    /// `PATH` and `HOME`).
    pub base_env: Vec<(String, String)>,
    /// Starts each command with an empty environment and `base_env`, as in
    /// the VM; otherwise the agent's own environment is the base.
    pub clear_env: bool,
    /// Runs each command as `default_owner`, never as root (the VM's agent,
    /// which runs as root itself).
    pub as_owner: bool,
    /// Who runs every command under `as_owner`, whatever its folder. None:
    /// the owner of each command's own folder ([`owner_of`]).
    pub default_owner: Option<(u32, u32)>,
    /// A folder on the disk [`HOME`] must be on to be given to who runs a
    /// command: the VM's own `/`. A home on any other is a folder of the
    /// machine's, as are the owners in it. None: any disk.
    pub home_disk: Option<PathBuf>,
    /// What every command waits for before it starts.
    pub settling: Settling,
    /// Where a command's loopback egress leads: the machine.
    pub gateway: loopback::Gateway,
    /// The places for TCP connections into the guest, shared by the clones.
    pub tunnels: loopback::Tunnels,
    /// The commands that run and can be ended by name, shared by the clones.
    pub runs: Runs,
}

impl Runner {
    /// Who runs a command in `cwd` (None: a folder the guest does not have).
    pub fn resolve_owner(&self, cwd: Option<&Path>) -> (u32, u32) {
        self.default_owner.unwrap_or_else(|| owner_of(cwd.unwrap_or(Path::new("/"))))
    }
}

/// The commands the node gave a name ([`wire::LaunchVia::run`]), each with what
/// says its caller is gone. Shared by every connection to one agent.
#[derive(Clone, Debug, Default)]
pub struct Runs(Arc<Mutex<HashMap<String, Arc<Notify>>>>);

impl Runs {
    fn named(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Notify>>> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// `run` can be ended, by `gone`, until what this answers is dropped.
    fn begin(&self, run: String, gone: Arc<Notify>) -> Named {
        self.named().insert(run.clone(), gone.clone());
        Named { runs: self.clone(), run, gone }
    }

    /// The caller of `run` is gone. Kept for it if it has yet to look.
    fn end(&self, run: &str) {
        if let Some(gone) = self.named().get(run) {
            gone.notify_one();
        }
    }
}

/// A command's place in [`Runs`].
struct Named {
    runs: Runs,
    run: String,
    gone: Arc<Notify>,
}

impl Drop for Named {
    fn drop(&mut self) {
        let mut named = self.runs.named();
        // (Never the place of another that was given the same name since.)
        if named.get(&self.run).is_some_and(|gone| Arc::ptr_eq(gone, &self.gone)) {
            named.remove(&self.run);
        }
    }
}

/// Work done once, on a thread of its own, that commands wait for and probes
/// do not. The default is none: nothing waits.
#[derive(Clone, Debug, Default)]
pub struct Settling(Option<watch::Receiver<()>>);

impl Settling {
    /// The most kept of what a caller sends while its command waits.
    const EARLY: usize = 1 << 20;

    /// Starts `work`. Commands wait until it ends, however it ends.
    pub fn start(work: impl FnOnce() + Send + 'static) -> Self {
        let (done, settled) = watch::channel(());
        // Not one of the runtime's threads: it would wait for the work to end
        // before the agent could.
        let started = std::thread::Builder::new().name("settling".into()).spawn(move || {
            let _done = done;
            work();
        });
        if let Err(err) = started {
            eprintln!("pill-vm-guest: nothing is settled before commands run: {err}");
        }
        Self(Some(settled))
    }

    /// Waits for the work to end, and answers what `from` sent meanwhile.
    /// None: the caller went away first, and nothing is to run.
    async fn hold(&self, from: &mut (impl AsyncRead + Unpin)) -> Option<Vec<u8>> {
        let mut early = Vec::new();
        let Some(mut settled) = self.0.clone() else {
            return Some(early);
        };
        loop {
            tokio::select! {
                biased;
                // Nothing is ever sent: this ends once the work lets go.
                _ = settled.changed() => return Some(early),
                read = from.read_buf(&mut early), if early.len() < Self::EARLY => {
                    if !read.is_ok_and(|n| n > 0) {
                        return None;
                    }
                }
            }
        }
    }
}

/// The user a command runs as when its folder's owner is root.
pub const PILL_UID: u32 = 1000;
/// Every command's home in the VM, its owner's.
pub const HOME: &str = "/home/pill";
/// Says whose [`HOME`] was made, all of it. Outside it, in a folder only
/// root writes to.
pub const HOME_OWNER_MARKER: &str = "/var/lib/pill/home-owner";

/// The user and group that own a file, unless that is root.
fn user_owning(meta: &std::fs::Metadata) -> Option<(u32, u32)> {
    (meta.uid() != 0).then(|| (meta.uid(), if meta.gid() != 0 { meta.gid() } else { meta.uid() }))
}

/// Who runs a command in `cwd`: its owner, unless that is root.
pub fn owner_of(cwd: &Path) -> (u32, u32) {
    std::fs::metadata(cwd).ok().as_ref().and_then(user_owning).unwrap_or((PILL_UID, PILL_UID))
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    let digit = |b: u8| char::from(b).to_digit(16).map(|d| d as u8);
    let (pairs, odd) = text.as_bytes().as_chunks::<2>();
    if !odd.is_empty() {
        return None;
    }
    pairs.iter().map(|[high, low]| Some((digit(*high)? << 4) | digit(*low)?)).collect()
}

/// Where the guest mounts the machine's folders, from the kernel's command
/// line (`pill.shares=<tag>:<path in hex>,...`): `work0`, `work1` and on, in
/// that order. The harnesses' share is no folder of the machine's user, and
/// what does not read as a share is left out.
pub fn share_paths_from_cmdline(cmdline: &str) -> Vec<PathBuf> {
    let mut shares: Vec<(u32, PathBuf)> = cmdline
        .split_whitespace()
        .filter_map(|arg| arg.strip_prefix("pill.shares="))
        .flat_map(|shares| shares.split(','))
        .filter_map(|share| {
            let (tag, path) = share.split_once(':')?;
            let at = tag.strip_prefix("work")?.parse().ok()?;
            let path = PathBuf::from(OsString::from_vec(unhex(path)?));
            path.is_absolute().then_some((at, path))
        })
        .collect();
    shares.sort_by_key(|(at, _)| *at);
    shares.into_iter().map(|(_, path)| path).collect()
}

/// The machine's user, as the first of its shares not owned by root says
/// (one that did not mount is an empty folder of root's).
pub fn share_owner_from_cmdline(cmdline: &str) -> Option<(u32, u32)> {
    share_paths_from_cmdline(cmdline).iter().find_map(|path| user_owning(&std::fs::metadata(path).ok()?))
}

/// Held while the user and group files are read and added to: commands start
/// at the same time, and each user is to be there once.
static ACCOUNTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Gives `uid` a name (`pill`, or `pill<uid>` when `pill` is taken) unless it
/// has one, so tools that look a user up find one. Answers the name.
fn name_user(uid: u32, gid: u32, passwd: &Path, group: &Path, home: &Path) -> io::Result<String> {
    let _held = ACCOUNTS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    // The name on the first line whose field `at` is `value`.
    let name_with = |file: &Path, at: usize, value: &str| {
        let text = std::fs::read_to_string(file).unwrap_or_default();
        text.lines().find(|line| line.split(':').nth(at) == Some(value)).and_then(|line| line.split(':').next()).map(str::to_owned)
    };
    let known = name_with(passwd, 2, &uid.to_string());
    let name = known.clone().unwrap_or_else(|| if name_with(passwd, 0, "pill").is_some() { format!("pill{uid}") } else { "pill".to_owned() });
    if name_with(group, 2, &gid.to_string()).is_none() {
        let group_name = if name_with(group, 0, &name).is_some() { format!("pill{gid}") } else { name.clone() };
        writeln!(OpenOptions::new().append(true).create(true).open(group)?, "{group_name}:x:{gid}:")?;
    }
    if known.is_none() {
        writeln!(OpenOptions::new().append(true).create(true).open(passwd)?, "{name}:x:{uid}:{gid}:pill:{}:/bin/bash", home.display())?;
    }
    Ok(name)
}

/// Gives `uid` a name, which it answers, and `home`, owned by it unless it is
/// not on the disk of `disk`. A home that cannot be theirs is said on the
/// console: they have their name all the same.
pub fn make_user(uid: u32, gid: u32, passwd: &Path, group: &Path, home: &Path, disk: Option<&Path>) -> io::Result<String> {
    let name = name_user(uid, gid, passwd, group, home);
    if let Err(err) = open_home(uid, gid, home, disk) {
        eprintln!("pill-vm-guest: the home {}: {err}", home.display());
    }
    name
}

/// Makes the VM's user and gives them their whole home, once at boot and
/// before any command runs: see [`migrate_home_owner`].
pub fn prepare_vm_home(uid: u32, gid: u32, passwd: &Path, group: &Path, home: &Path, disk: Option<&Path>, marker: Option<&Path>) -> io::Result<()> {
    let named = name_user(uid, gid, passwd, group, home);
    // Without a name the files are still theirs.
    let migrated = migrate_home_owner(uid, gid, home, disk, marker);
    named.and(migrated)
}

/// `home` itself (never what a link in its place leads to), made if it is not
/// there and given to `uid` and `gid`; and what it was before that. None, and
/// nothing given, where it is not on the disk of `disk`.
fn open_home(uid: u32, gid: u32, home: &Path, disk: Option<&Path>) -> io::Result<Option<(OwnedFd, libc::stat)>> {
    std::fs::create_dir_all(home)?;
    let dir = OwnedFd::from(OpenOptions::new().read(true).custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_NONBLOCK).open(home)?);
    let before = stat_open(&dir)?;
    if let Some(disk) = disk
        && stat_at(libc::AT_FDCWD, &CString::new(disk.as_os_str().as_bytes())?)?.st_dev != before.st_dev
    {
        return Ok(None);
    }
    if (before.st_uid, before.st_gid) != (uid, gid) {
        std::os::unix::fs::fchown(&dir, Some(uid), Some(gid))?;
    }
    Ok(Some((dir, before)))
}

/// How many folders deep a home is walked, and so how many are open at once.
const HOME_DEPTH: usize = 128;

/// Gives `home` and all in it to `uid` and `gid`: a VM's disk outlives the
/// image and the user it was made with, and a private file (0600) of a user
/// before is one its commands cannot read.
///
/// Links are given, never followed; modes stay. What root owns stays root's,
/// with all below it, and so does what is mounted in `home`. An entry that
/// cannot be given is said and the rest still are, but then this fails.
///
/// A `home` that is not on the disk of `disk` is left as it is: in a VM, where
/// that is `/`, it is a folder of the machine's.
///
/// `marker` is written once everything was given, and lets the next boot
/// skip the walk while the owner is the same.
///
/// Nothing else may write in `home` meanwhile: entries are given by name.
pub fn migrate_home_owner(uid: u32, gid: u32, home: &Path, disk: Option<&Path>, marker: Option<&Path>) -> io::Result<()> {
    let Some((dir, before)) = open_home(uid, gid, home, disk)? else {
        eprintln!("pill-vm-guest: {} is not on the VM's own disk: all in it keeps its owner", home.display());
        return Ok(());
    };
    let owner = format!("{uid}:{gid}");
    if (before.st_uid, before.st_gid) == (uid, gid) && marker.is_some_and(|marker| is_marked(marker, &owner)) {
        return Ok(());
    }
    let mut missed = Missed::default();
    // The folders from `home` down to the one being read: one open for each
    // level, however many a folder holds.
    let mut open = vec![(Listing::new(dir)?, home.to_owned())];
    while let Some((listing, at)) = open.last_mut() {
        let name = match listing.next() {
            Some(Ok(name)) => name,
            Some(Err(err)) => {
                missed.add(at, &err);
                open.pop();
                continue;
            }
            None => {
                open.pop();
                continue;
            }
        };
        let path = at.join(OsStr::from_bytes(name.to_bytes()));
        let dir = listing.fd();
        let kept = stat_at(dir, &name).and_then(|stat| Ok((stat, stat.st_uid == 0 || is_mounted(dir, &name, &stat, before.st_dev)?)));
        let stat = match kept {
            Ok((stat, false)) => stat,
            Ok((_, true)) => continue,
            Err(err) => {
                missed.add(&path, &err);
                continue;
            }
        };
        if (stat.st_uid, stat.st_gid) != (uid, gid) {
            // SAFETY: fchownat(2) of a name in a folder open here; both
            // outlive the call.
            if unsafe { libc::fchownat(dir, name.as_ptr(), uid, gid, libc::AT_SYMLINK_NOFOLLOW) } != 0 {
                missed.add(&path, &io::Error::last_os_error());
            }
        }
        if !is_dir(&stat) {
            continue;
        }
        if open.len() >= HOME_DEPTH {
            missed.add(&path, &io::Error::other(format!("more than {HOME_DEPTH} folders deep")));
            continue;
        }
        // Looked at again once open: the name may lead elsewhere by now.
        let inside = open_dir_at(dir, &name).and_then(|inside| {
            let now = stat_open(&inside)?;
            if now.st_dev != before.st_dev || now.st_uid == 0 { Ok(None) } else { Listing::new(inside).map(Some) }
        });
        match inside {
            Ok(Some(inside)) => open.push((inside, path)),
            Ok(None) => {}
            Err(err) => missed.add(&path, &err),
        }
    }
    if let Some(first) = missed.first {
        return Err(io::Error::other(format!("{} in {} not given to {owner}, the first {first}", missed.count, home.display())));
    }
    marker.map_or(Ok(()), |marker| mark(marker, &owner))
}

/// What a walk could not do.
#[derive(Default)]
struct Missed {
    count: usize,
    first: Option<String>,
}

impl Missed {
    /// The most said one by one: the console is no place for a whole disk.
    const SAID: usize = 20;

    fn add(&mut self, path: &Path, err: &io::Error) {
        // Gone since it was listed: nothing is left to give.
        if err.kind() == io::ErrorKind::NotFound {
            return;
        }
        let what = format!("{}: {err}", path.display());
        if self.count < Self::SAID {
            eprintln!("pill-vm-guest: {what}");
        }
        self.count += 1;
        self.first.get_or_insert(what);
    }
}

/// Whether `marker` says `owner`, in a file of this process's own user.
fn is_marked(marker: &Path, owner: &str) -> bool {
    // Not blocking: a pipe in its place would never open.
    let Ok(file) = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(marker) else {
        return false;
    };
    // SAFETY: geteuid(2) only answers.
    let me = unsafe { libc::geteuid() };
    let mut said = String::new();
    file.metadata().is_ok_and(|meta| meta.is_file() && meta.uid() == me) && file.take(64).read_to_string(&mut said).is_ok() && said.trim() == owner
}

/// Writes `marker`, whole or not at all.
fn mark(marker: &Path, owner: &str) -> io::Result<()> {
    if let Some(folder) = marker.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let fresh = marker.with_extension("new");
    let _ = std::fs::remove_file(&fresh);
    writeln!(OpenOptions::new().write(true).create_new(true).open(&fresh)?, "{owner}")?;
    std::fs::rename(&fresh, marker)
}

fn is_dir(stat: &libc::stat) -> bool {
    stat.st_mode & libc::S_IFMT == libc::S_IFDIR
}

fn stat_open(file: &OwnedFd) -> io::Result<libc::stat> {
    // SAFETY: a stat of zeros is a valid one, and fstat(2) fills it.
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(file.as_raw_fd(), &mut stat) } != 0 { Err(io::Error::last_os_error()) } else { Ok(stat) }
}

/// What `name` in `dir` is: a link itself, not where it leads.
fn stat_at(dir: RawFd, name: &CStr) -> io::Result<libc::stat> {
    // SAFETY: a stat of zeros is a valid one, and fstatat(2) fills it; the
    // name ends with a NUL.
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstatat(dir, name.as_ptr(), &mut stat, libc::AT_SYMLINK_NOFOLLOW) } != 0 { Err(io::Error::last_os_error()) } else { Ok(stat) }
}

/// Opens the folder `name` in `dir`, never through a link.
fn open_dir_at(dir: RawFd, name: &CStr) -> io::Result<OwnedFd> {
    // SAFETY: openat(2) with a name that ends with a NUL.
    let fd = unsafe { libc::openat(dir, name.as_ptr(), libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: just opened, and this value's alone.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

/// Whether `name` in `dir` is another file system's, mounted in a home on
/// device `home_dev`.
///
/// Its device alone does not say so. The VM's root is an overlay of two
/// disks, where only folders have the overlay's own device: every file and
/// link has one of the disk it is on. Those are asked about by mount.
fn is_mounted(dir: RawFd, name: &CStr, stat: &libc::stat, home_dev: libc::dev_t) -> io::Result<bool> {
    if stat.st_dev == home_dev {
        return Ok(false);
    }
    if is_dir(stat) {
        return Ok(true);
    }
    is_mount_root(dir, name)
}

/// Whether something is mounted at `name` in `dir` itself.
#[cfg(target_os = "linux")]
fn is_mount_root(dir: RawFd, name: &CStr) -> io::Result<bool> {
    // statx(2) by its number, into the 256 bytes of its struct: the libc
    // crate has neither for musl, which the guest is built with.
    const ATTRIBUTES: usize = 1;
    const ATTRIBUTES_MASK: usize = 7;
    let mut answer = [0u64; 32];
    // SAFETY: the name ends with a NUL, and the kernel writes one `struct
    // statx`, 256 bytes, into as many.
    let asked = unsafe { libc::syscall(libc::SYS_statx, dir, name.as_ptr(), libc::AT_SYMLINK_NOFOLLOW, 0 as libc::c_uint, answer.as_mut_ptr()) };
    if asked != 0 {
        return Err(io::Error::last_os_error());
    }
    says_mount_root(answer[ATTRIBUTES], answer[ATTRIBUTES_MASK])
}

/// What statx(2) says of a mount, from the attributes it answers and those it
/// knows. A kernel that does not know (before 5.8) is an error: the entry is
/// left alone, and the home not taken for given whole.
#[cfg(target_os = "linux")]
fn says_mount_root(attributes: u64, known: u64) -> io::Result<bool> {
    const MOUNT_ROOT: u64 = 0x2000;
    if known & MOUNT_ROOT == 0 {
        return Err(unknown_mount());
    }
    Ok(attributes & MOUNT_ROOT != 0)
}

#[cfg(not(target_os = "linux"))]
fn is_mount_root(_dir: RawFd, _name: &CStr) -> io::Result<bool> {
    Err(unknown_mount())
}

fn unknown_mount() -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, "the system does not say whether it is mounted there")
}

/// An open folder and how far it was read.
struct Listing(std::ptr::NonNull<libc::DIR>);

impl Listing {
    fn new(dir: OwnedFd) -> io::Result<Self> {
        // SAFETY: fdopendir(3) of a folder open here. It takes the
        // descriptor only when it answers one, and then it is let go of.
        let opened = std::ptr::NonNull::new(unsafe { libc::fdopendir(dir.as_raw_fd()) }).ok_or_else(io::Error::last_os_error)?;
        let _ = dir.into_raw_fd();
        Ok(Self(opened))
    }

    /// Its descriptor, for as long as it is open.
    fn fd(&self) -> RawFd {
        // SAFETY: open until this value is dropped.
        unsafe { libc::dirfd(self.0.as_ptr()) }
    }

    /// The next name in it, but for itself and its parent.
    fn next(&mut self) -> Option<io::Result<CString>> {
        loop {
            // The end and an error both answer null: errno tells them apart.
            // SAFETY: this thread's own errno.
            unsafe {
                #[cfg(target_os = "linux")]
                let errno = libc::__errno_location();
                #[cfg(not(target_os = "linux"))]
                let errno = libc::__error();
                *errno = 0;
            }
            // SAFETY: open, and read by this value alone.
            let entry = unsafe { libc::readdir(self.0.as_ptr()) };
            if entry.is_null() {
                let err = io::Error::last_os_error();
                return (err.raw_os_error() != Some(0)).then_some(Err(err));
            }
            // SAFETY: the name ends with a NUL and is there until the next
            // read; it is copied before that.
            let name = unsafe { CStr::from_ptr((&raw const (*entry).d_name).cast()) };
            if name != c"." && name != c".." {
                return Some(Ok(name.to_owned()));
            }
        }
    }
}

impl Drop for Listing {
    fn drop(&mut self) {
        // SAFETY: opened by `new`, and closed once, here.
        unsafe { libc::closedir(self.0.as_ptr()) };
    }
}

/// Serves one connection: a request, its command, its exit; a TCP connection
/// into the guest; or the end of another connection's command.
pub async fn serve<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(mut stream: S, runner: Runner) -> anyhow::Result<()> {
    let first = read_frame(&mut stream).await?;
    if let Some((wire::TCP_CONNECT, body)) = &first {
        return Ok(loopback::tunnel(stream, body, &runner.tunnels).await?);
    }
    if let Some((wire::END, run)) = &first {
        runner.runs.end(&String::from_utf8_lossy(run));
        write_frame(&mut stream, wire::END, &[]).await?;
        return Ok(stream.shutdown().await?);
    }
    let (mut rx, tx) = tokio::io::split(stream);
    let (out_tx, mut out_rx) = mpsc::channel::<(u8, Vec<u8>)>(64);
    // The caller went away: the connection ended or could not be written, or
    // the node said so on another.
    let gone = Arc::new(Notify::new());
    // Every frame back goes through one writer.
    let writer = {
        let gone = gone.clone();
        tokio::spawn(async move {
            let mut tx = tx;
            while let Some((kind, body)) = out_rx.recv().await {
                let last = kind == exec::EXIT || kind == exec::ERROR || kind == wire::NOT_FOUND || kind == exec::PONG;
                if write_frame(&mut tx, kind, &body).await.is_err() {
                    gone.notify_one();
                    break;
                }
                if last {
                    break;
                }
            }
            let _ = tx.shutdown().await;
        })
    };
    // Says one last frame and lets the writer finish.
    let last = |kind: u8, body: Vec<u8>, out_tx: mpsc::Sender<(u8, Vec<u8>)>, writer: tokio::task::JoinHandle<()>| async move {
        let _ = out_tx.send((kind, body)).await;
        drop(out_tx);
        let _ = writer.await;
    };
    let launch = match first {
        // A readiness probe: answered at once, nothing run.
        Some((exec::PING, _)) => {
            last(exec::PONG, Vec::new(), out_tx, writer).await;
            return Ok(());
        }
        Some((exec::REQUEST, body)) => serde_json::from_slice::<wire::LaunchVia>(&body)
            .map_err(|err| anyhow::anyhow!("the request: {err}"))
            .and_then(|l| if l.launch.request.argv.is_empty() { Err(anyhow::anyhow!("the request names no command")) } else { Ok(l) }),
        Some((kind, _)) => Err(anyhow::anyhow!("a frame of kind {kind} came before the request")),
        None => return Ok(()),
    };
    let wire::LaunchVia { launch: wire::Launch { request, pty, harness }, loopback_egress, run } = match launch {
        Ok(l) => l,
        Err(err) => {
            last(exec::ERROR, err.to_string().into_bytes(), out_tx, writer).await;
            return Ok(());
        }
    };
    // From here on, though it waits, or its input does.
    let _named = run.map(|run| runner.runs.begin(run, gone.clone()));
    // Held until the home is settled. What the caller sent meanwhile is read
    // first, below; one that went away has nothing run.
    let early = tokio::select! {
        early = runner.settling.hold(&mut rx) => early,
        () = gone.notified() => None,
    };
    let Some(early) = early else {
        drop(out_tx);
        let _ = writer.await;
        return Ok(());
    };
    let mut rx = AsyncReadExt::chain(io::Cursor::new(early), rx);
    // Its own port to the machine's egress proxy, open before it starts.
    // Every way out of here closes it.
    let bridge = match loopback_egress {
        None => None,
        Some(ask) => match loopback::Bridge::open(ask, runner.gateway).await {
            Ok(bridge) => Some(bridge),
            Err(why) => {
                last(exec::ERROR, format!("the loopback egress of {}: {why}", request.argv[0]).into_bytes(), out_tx, writer).await;
                return Ok(());
            }
        },
    };
    let mut env: Vec<(String, String)> = runner.base_env.clone();
    match &bridge {
        None => env.extend(request.env.iter().map(|(k, v)| (k.clone(), v.clone()))),
        Some(bridge) => {
            let port = bridge.port.to_string();
            env.extend(request.env.iter().map(|(k, v)| (k.clone(), v.replace(wire::LOOPBACK_PORT_TOKEN, &port))));
            env.push((wire::LOOPBACK_PORT_VAR.to_owned(), port));
        }
    }
    let path_now = env.iter().rev().find(|(k, _)| k == "PATH").map(|(_, v)| v.clone()).or_else(|| (!runner.clear_env).then(|| std::env::var("PATH").unwrap_or_default())).unwrap_or_default();
    // A whole harness is looked for first: one the guest does not have is
    // said so, and its run fails.
    let program = if harness {
        match find_program(&request.argv[0], &path_now, HARNESS_DIRS) {
            Some(found) => found,
            None => {
                last(wire::NOT_FOUND, request.argv[0].clone().into_bytes(), out_tx, writer).await;
                return Ok(());
            }
        }
    } else {
        std::path::PathBuf::from(&request.argv[0])
    };
    if harness {
        // What it runs finds its siblings in the user's own folders too.
        let extended = std::iter::once(path_now.as_str()).chain(HARNESS_DIRS.iter().copied()).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(":");
        env.push(("PATH".to_owned(), extended));
    }
    let mut command = Command::new(&program);
    command.args(&request.argv[1..]).kill_on_drop(true);
    // Each command starts with the default for every signal the caller may
    // pass on, whatever the agent inherited: a signal ignored at exec
    // cannot even be trapped, and an interrupt would then do nothing.
    #[cfg(unix)]
    // SAFETY: signal(2) is async-signal-safe, between fork and exec.
    unsafe {
        command.pre_exec(|| {
            for signal in [libc::SIGINT, libc::SIGQUIT, libc::SIGTERM, libc::SIGHUP, libc::SIGUSR1, libc::SIGUSR2, libc::SIGWINCH] {
                libc::signal(signal, libc::SIG_DFL);
            }
            Ok(())
        });
    }
    if runner.clear_env {
        command.env_clear();
    }
    command.envs(env);
    let cwd = (!request.cwd.is_empty() && std::path::Path::new(&request.cwd).is_dir()).then(|| std::path::PathBuf::from(&request.cwd));
    if let Some(cwd) = &cwd {
        command.current_dir(cwd);
    }
    #[cfg(unix)]
    if runner.as_owner {
        let (uid, gid) = runner.resolve_owner(cwd.as_deref());
        match make_user(uid, gid, Path::new("/etc/passwd"), Path::new("/etc/group"), Path::new(HOME), runner.home_disk.as_deref()) {
            Ok(name) => {
                if !request.env.contains_key("USER") {
                    command.env("USER", name);
                }
            }
            Err(err) => eprintln!("pill-vm-guest: the user {uid}: {err}"),
        }
        // std drops every supplementary group too (setgroups(0)) when it
        // changes the user of a child of root.
        command.uid(uid).gid(gid);
    }
    // A terminal of its own, when asked: the command leads a session on it.
    // Otherwise pipes, and a group of its own, so that all it starts ends
    // with it.
    let terminal = match pty.map(Terminal::open).transpose() {
        Ok(t) => t,
        Err(err) => {
            last(exec::ERROR, format!("a terminal for {}: {err}", request.argv[0]).into_bytes(), out_tx, writer).await;
            return Ok(());
        }
    };
    match &terminal {
        Some(t) => t.attach(&mut command)?,
        None => {
            command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
            #[cfg(unix)]
            command.process_group(0);
        }
    }
    let spawned = command.spawn();
    // The terminal's other end is the command's alone now: its output ends
    // once the command and all it left on it are gone.
    drop(command);
    let mut child = match spawned {
        Ok(child) => child,
        Err(err) => {
            last(exec::ERROR, format!("{} could not start: {err}", request.argv[0]).into_bytes(), out_tx, writer).await;
            return Ok(());
        }
    };
    // The group's id is the leader's pid, known only until it is reaped.
    let pgid = child.id();
    if let Some(bridge) = &bridge {
        let _ = out_tx.send((wire::EGRESS_READY, serde_json::to_vec(&wire::EgressReady { port: bridge.port })?)).await;
    }
    if harness {
        let _ = out_tx.send((wire::STARTED, Vec::new())).await;
    }
    let pump = |kind: u8, mut from: Box<dyn AsyncRead + Unpin + Send>, out: mpsc::Sender<(u8, Vec<u8>)>| {
        tokio::spawn(async move {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match from.read(&mut buf).await {
                    // A terminal whose last holder closed it reads EIO.
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if out.send((kind, buf[..n].to_vec())).await.is_err() {
                            break;
                        }
                    }
                }
            }
        })
    };
    let (mut stdin, out, err): (Option<Box<dyn AsyncWrite + Unpin + Send>>, _, _) = match &terminal {
        Some(t) => (Some(Box::new(t.writer()?)), pump(exec::STDOUT, Box::new(t.reader()?), out_tx.clone()), tokio::spawn(async {})),
        None => (
            child.stdin.take().map(|s| Box::new(s) as Box<dyn AsyncWrite + Unpin + Send>),
            pump(exec::STDOUT, Box::new(child.stdout.take().expect("piped")), out_tx.clone()),
            pump(exec::STDERR, Box::new(child.stderr.take().expect("piped")), out_tx.clone()),
        ),
    };
    let resize = terminal.as_ref().map(Terminal::resizer);
    let with_terminal = terminal.is_some();
    drop(terminal);
    // Standard input, until its end; signals and the terminal's size; then
    // the connection's end, which is the caller gone.
    let input = {
        let gone = gone.clone();
        tokio::spawn(async move {
            while let Ok(Some((kind, body))) = read_frame(&mut rx).await {
                match kind {
                    exec::STDIN => {
                        if let Some(pipe) = stdin.as_mut()
                            && (pipe.write_all(&body).await.is_err() || pipe.flush().await.is_err())
                        {
                            stdin = None;
                        }
                    }
                    // A terminal stays open: its end would hang the
                    // command up.
                    exec::STDIN_END if !with_terminal => stdin = None,
                    wire::SIGNAL => {
                        #[cfg(unix)]
                        if let (Some(pgid), Some(signal)) = (pgid, wire::signal_number(&String::from_utf8_lossy(&body))) {
                            signal_group(pgid, signal);
                        }
                    }
                    wire::RESIZE => {
                        if let (Some(resize), Ok(size)) = (resize.as_ref(), serde_json::from_slice::<wire::Pty>(&body)) {
                            resize(size);
                        }
                    }
                    _ => {}
                }
            }
            drop(stdin);
            gone.notify_one();
        })
    };
    let ran = async {
        let status = child.wait().await;
        // A harness takes what it started with it (its tool servers, a
        // command it left running): nothing of a turn outlives it.
        #[cfg(unix)]
        if harness && let Some(pgid) = pgid {
            end_leftovers(pgid).await;
        }
        // What it printed, to the end, unless the caller goes first.
        let _ = out.await;
        let _ = err.await;
        status
    };
    let status = tokio::select! {
        status = ran => Some(status?),
        () = gone.notified() => None,
    };
    let Some(status) = status else {
        end_group(&mut child, pgid).await;
        if let Some(bridge) = bridge {
            bridge.close().await;
        }
        input.abort();
        drop(out_tx);
        writer.abort();
        return Ok(());
    };
    // Ended by itself, what a command (not a harness) started on purpose to
    // outlive it (a server left running) is left alone: it does not hold
    // the VM awake. The way to the machine it was given ends with it.
    input.abort();
    if let Some(bridge) = bridge {
        bridge.close().await;
    }
    #[cfg(unix)]
    let signal = std::os::unix::process::ExitStatusExt::signal(&status);
    #[cfg(not(unix))]
    let signal = None;
    let exit = Exit { code: status.code().unwrap_or(-1), signal };
    last(exec::EXIT, serde_json::to_vec(&exit)?, out_tx, writer).await;
    Ok(())
}

/// Ends what is left of a group whose leader exited: `SIGTERM`, and
/// `SIGKILL` for what is still there after [`TERM_GRACE`].
#[cfg(unix)]
async fn end_leftovers(pgid: u32) {
    // SAFETY: kill(2) with signal 0 only asks whether the group has anyone.
    let anyone = || unsafe { libc::kill(-(pgid as libc::pid_t), 0) } == 0;
    if pgid <= 1 || !anyone() {
        return;
    }
    signal_group(pgid, libc::SIGTERM);
    let until = tokio::time::Instant::now() + TERM_GRACE;
    while anyone() && tokio::time::Instant::now() < until {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    signal_group(pgid, libc::SIGKILL);
}

/// A command's terminal: the agent keeps the controlling end.
struct Terminal {
    master: std::os::fd::OwnedFd,
    slave: std::os::fd::OwnedFd,
}

impl Terminal {
    fn open(size: wire::Pty) -> std::io::Result<Self> {
        let (mut master, mut slave) = (-1, -1);
        let winsize = libc::winsize { ws_row: size.rows, ws_col: size.cols, ws_xpixel: 0, ws_ypixel: 0 };
        // SAFETY: openpty fills both descriptors; the name buffer and the
        // termios are not asked for.
        let opened = unsafe { libc::openpty(&mut master, &mut slave, std::ptr::null_mut(), std::ptr::null_mut(), &winsize as *const libc::winsize as *mut libc::winsize) };
        if opened != 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: both were just opened and are this value's alone.
        let (master, slave) = unsafe { (std::os::fd::OwnedFd::from_raw_fd(master), std::os::fd::OwnedFd::from_raw_fd(slave)) };
        for fd in [&master, &slave] {
            // SAFETY: setting FD_CLOEXEC on a descriptor this value owns.
            unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) };
        }
        Ok(Self { master, slave })
    }

    /// The command's standard input, output and error are the terminal; it
    /// starts a session and takes the terminal as its own.
    fn attach(&self, command: &mut Command) -> std::io::Result<()> {
        command.stdin(Stdio::from(self.slave.try_clone()?)).stdout(Stdio::from(self.slave.try_clone()?)).stderr(Stdio::from(self.slave.try_clone()?));
        // SAFETY: only async-signal-safe calls between fork and exec.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                #[allow(clippy::useless_conversion)]
                if libc::ioctl(0, libc::TIOCSCTTY.into(), 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        Ok(())
    }

    fn reader(&self) -> std::io::Result<tokio::fs::File> {
        Ok(tokio::fs::File::from_std(std::fs::File::from(self.master.try_clone()?)))
    }

    fn writer(&self) -> std::io::Result<tokio::fs::File> {
        Ok(tokio::fs::File::from_std(std::fs::File::from(self.master.try_clone()?)))
    }

    /// Sets the terminal's size (and the command gets `SIGWINCH`).
    fn resizer(&self) -> impl Fn(wire::Pty) + Send + Sync + 'static {
        let master = self.master.try_clone().ok();
        move |size: wire::Pty| {
            if let Some(master) = &master {
                let winsize = libc::winsize { ws_row: size.rows, ws_col: size.cols, ws_xpixel: 0, ws_ypixel: 0 };
                // SAFETY: TIOCSWINSZ reads the winsize given.
                #[allow(clippy::useless_conversion)]
                unsafe {
                    libc::ioctl(master.as_raw_fd(), libc::TIOCSWINSZ.into(), &winsize);
                }
            }
        }
    }
}

/// Listens on vsock `port` (Linux), serving each connection.
#[cfg(target_os = "linux")]
pub async fn listen_vsock(port: u32, runner: Runner) -> anyhow::Result<()> {
    // SAFETY: plain socket calls on a descriptor this function owns.
    let fd = unsafe { libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0) };
    if fd < 0 {
        anyhow::bail!("vsock: {}", std::io::Error::last_os_error());
    }
    let mut addr: libc::sockaddr_vm = unsafe { std::mem::zeroed() };
    addr.svm_family = libc::AF_VSOCK as libc::sa_family_t;
    addr.svm_cid = libc::VMADDR_CID_ANY;
    addr.svm_port = port;
    // SAFETY: `addr` is a valid sockaddr_vm for the call's length.
    let bound = unsafe { libc::bind(fd, (&addr as *const libc::sockaddr_vm).cast(), std::mem::size_of::<libc::sockaddr_vm>() as libc::socklen_t) };
    if bound < 0 || unsafe { libc::listen(fd, 64) } < 0 {
        let err = std::io::Error::last_os_error();
        unsafe { libc::close(fd) };
        anyhow::bail!("vsock port {port}: {err}");
    }
    loop {
        // Accepted on a blocking thread: the listening socket stays blocking.
        let (conn, peer) = tokio::task::spawn_blocking(move || {
            let mut peer: libc::sockaddr_vm = unsafe { std::mem::zeroed() };
            let mut len = std::mem::size_of::<libc::sockaddr_vm>() as libc::socklen_t;
            // SAFETY: accept4 fills `peer` up to `len`.
            let conn = unsafe { libc::accept4(fd, (&mut peer as *mut libc::sockaddr_vm).cast(), &mut len, libc::SOCK_CLOEXEC) };
            (conn, peer.svm_cid)
        })
        .await?;
        if conn < 0 {
            continue;
        }
        // Only the machine (the host, CID 2) sends commands: not the guest
        // itself, nor another VM.
        if peer != libc::VMADDR_CID_HOST {
            eprintln!("pill-vm-guest: a connection from CID {peer} is refused");
            // SAFETY: closing the connection just accepted.
            unsafe { libc::close(conn) };
            continue;
        }
        // SAFETY: `conn` is a connected stream socket this process owns; read
        // and write behave as on any stream socket.
        let std_stream = unsafe { std::os::unix::net::UnixStream::from_raw_fd(conn) };
        std_stream.set_nonblocking(true)?;
        let stream = tokio::net::UnixStream::from_std(std_stream)?;
        let runner = runner.clone();
        tokio::spawn(async move {
            if let Err(err) = serve(stream, runner).await {
                eprintln!("pill-vm-guest: {err:#}");
            }
        });
    }
}

/// Listens on a unix socket, serving each connection (tests, and a guest
/// reached through a socket).
#[cfg(unix)]
pub async fn listen_unix(path: &std::path::Path, runner: Runner) -> anyhow::Result<()> {
    let _ = std::fs::remove_file(path);
    let listener = tokio::net::UnixListener::bind(path)?;
    loop {
        let (stream, _) = listener.accept().await?;
        let runner = runner.clone();
        tokio::spawn(async move {
            if let Err(err) = serve(stream, runner).await {
                eprintln!("pill-vm-guest: {err:#}");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::vm::exec::Request;

    async fn run(argv: &[&str], input: &[u8]) -> (Vec<u8>, Vec<u8>, Option<Exit>, Option<String>) {
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        tokio::spawn(serve(theirs, Runner::default()));
        let (mut rx, mut tx) = tokio::io::split(ours);
        let request = Request { vm: "vm-t".into(), argv: argv.iter().map(|a| (*a).to_owned()).collect(), cwd: String::new(), env: [("GREETING".to_owned(), "hello".to_owned())].into() };
        write_frame(&mut tx, exec::REQUEST, &serde_json::to_vec(&request).unwrap()).await.unwrap();
        if !input.is_empty() {
            write_frame(&mut tx, exec::STDIN, input).await.unwrap();
        }
        write_frame(&mut tx, exec::STDIN_END, &[]).await.unwrap();
        let (mut out, mut err, mut exit, mut error) = (Vec::new(), Vec::new(), None, None);
        while let Some((kind, body)) = read_frame(&mut rx).await.unwrap() {
            match kind {
                exec::STDOUT => out.extend(body),
                exec::STDERR => err.extend(body),
                exec::EXIT => exit = Some(serde_json::from_slice(&body).unwrap()),
                exec::ERROR => error = Some(String::from_utf8(body).unwrap()),
                _ => {}
            }
        }
        (out, err, exit, error)
    }

    /// Whether the process is there, and not only waiting to be reaped. Where there
    /// is a /proc, it alone says: a process reaped between two questions would be
    /// there for the first and unreadable for the second. One being reaped is a
    /// zombie (`Z`), then dead (`X`), then not there.
    fn alive(pid: i32) -> bool {
        match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
            Ok(stat) => !stat.contains(") Z ") && !stat.contains(") X "),
            Err(_) if cfg!(target_os = "linux") => false,
            // SAFETY: kill(2) with signal 0 only asks whether the process is there.
            Err(_) => unsafe { libc::kill(pid, 0) == 0 },
        }
    }

    #[tokio::test]
    async fn a_command_runs_with_its_input_env_and_exit() {
        let (out, err, exit, _) = run(&["/bin/sh", "-c", "cat; echo \"$GREETING\"; echo oops >&2; exit 3"], b"piped in\n").await;
        assert_eq!(String::from_utf8(out).unwrap(), "piped in\nhello\n");
        assert_eq!(String::from_utf8(err).unwrap(), "oops\n");
        assert_eq!(exit.unwrap().code, 3);
    }

    #[tokio::test]
    async fn a_caller_that_goes_away_ends_the_command_and_all_it_started() {
        let dir = Scratch::new("gone");
        let pids = dir.join("pids");
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        let served = tokio::spawn(serve(theirs, Runner::default()));
        let (rx, mut tx) = tokio::io::split(ours);
        // A command and a child of its own, both waiting a long time.
        let script = format!("sleep 120 & echo $! > {p}.child; echo $$ > {p}; wait", p = pids.display());
        let request = Request { vm: "vm-t".into(), argv: vec!["/bin/sh".into(), "-c".into(), script], cwd: String::new(), env: Default::default() };
        write_frame(&mut tx, exec::REQUEST, &serde_json::to_vec(&request).unwrap()).await.unwrap();
        write_frame(&mut tx, exec::STDIN_END, &[]).await.unwrap();
        let child_file = dir.join("pids.child");
        // A file is there, empty, before the shell has written its line.
        let read = |p: &std::path::Path| std::fs::read_to_string(p).ok()?.strip_suffix('\n')?.parse::<i32>().ok();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let (leader, child) = loop {
            if let (Some(leader), Some(child)) = (read(&pids), read(&child_file)) {
                break (leader, child);
            }
            assert!(std::time::Instant::now() < until, "the command never said its pids");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        };
        // The caller is killed: the connection ends.
        drop(tx);
        drop(rx);
        tokio::time::timeout(std::time::Duration::from_secs(10), served).await.expect("the agent lets go of the command").unwrap().unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while (alive(leader) || alive(child)) && std::time::Instant::now() < until {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(!alive(leader), "the command outlived its caller");
        assert!(!alive(child), "what the command started outlived its caller");
    }

    /// Says on a connection of its own that the caller of `run` is gone.
    async fn end(runner: &Runner, run: &str) {
        let (mut ours, theirs) = tokio::io::duplex(1 << 10);
        tokio::spawn(serve(theirs, runner.clone()));
        tokio::time::timeout(std::time::Duration::from_secs(5), wire::end_run(&mut ours, run)).await.expect("answered at once").unwrap();
        assert_eq!(read_frame(&mut ours).await.unwrap(), None);
    }

    /// The connection ending is not enough where the command reads no input: the
    /// agent waits on it, and the end is behind it. Said on another, by the
    /// command's name, it ends that command and no other.
    #[tokio::test]
    async fn a_command_that_never_reads_its_input_ends_by_its_name() {
        let runner = Runner::default();
        let start = async |run: &str, pty: Option<wire::Pty>| {
            let (mut ours, theirs) = tokio::net::UnixStream::pair().unwrap();
            let served = tokio::spawn(serve(theirs, runner.clone()));
            let via = wire::LaunchVia { launch: launch(&["/bin/sh", "-c", "echo $$; exec sleep 120"], false, pty), run: Some(run.into()), ..Default::default() };
            write_frame(&mut ours, exec::REQUEST, &serde_json::to_vec(&via).unwrap()).await.unwrap();
            let (_, body) = read_frame(&mut ours).await.unwrap().unwrap();
            (ours, served, String::from_utf8(body).unwrap().trim().parse::<i32>().unwrap())
        };
        let (_other, _served, other) = start("other", None).await;
        for pty in [None, Some(wire::Pty { rows: 24, cols: 80 })] {
            let (mut ours, served, pid) = start("one", pty).await;
            // (On a terminal it is ended as one that has nothing unread.)
            let input = exec::frame(exec::STDIN, &[b'x'; 32 * 1024]);
            let mut sent = 0;
            while pty.is_none() && tokio::time::timeout(std::time::Duration::from_millis(500), ours.write_all(&input)).await.is_ok() {
                sent += 1;
                assert!(sent < 1000, "the input went somewhere");
            }
            end(&runner, "none").await;
            assert!(alive(pid) && !served.is_finished(), "its caller is there");
            end(&runner, "one").await;
            tokio::time::timeout(std::time::Duration::from_secs(10), served).await.expect("the agent lets go of the command").unwrap().unwrap();
            assert!(!alive(pid), "the command outlived its caller");
            assert!(alive(other), "another command went with it");
            let named: Vec<String> = runner.runs.named().keys().cloned().collect();
            assert_eq!(named, ["other"], "its name goes with it");
        }
    }

    #[test]
    fn a_command_runs_as_its_folders_owner_never_root_and_that_owner_gets_a_name_and_home() {
        use std::os::unix::fs::MetadataExt;
        let dir = std::env::temp_dir().join(format!("pill-guest-user-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let me = std::fs::metadata(&dir).unwrap().uid();
        if me != 0 {
            assert_eq!(owner_of(&dir).0, me);
        }
        // A folder root owns: pill's own user.
        assert_eq!(owner_of(std::path::Path::new("/")), (PILL_UID, PILL_UID));
        assert_eq!(owner_of(&dir.join("gone")), (PILL_UID, PILL_UID));
        let (passwd, group, home) = (dir.join("passwd"), dir.join("group"), dir.join("home"));
        std::fs::write(&passwd, "root:x:0:0:root:/root:/bin/sh\npill:x:1000:1000:pill:/home/pill:/bin/bash\n").unwrap();
        std::fs::write(&group, "root:x:0:\npill:x:1000:\n").unwrap();
        let gid = std::fs::metadata(&dir).unwrap().gid();
        for _ in 0..2 {
            make_user(me, gid, &passwd, &group, &home, None).unwrap();
        }
        let users = std::fs::read_to_string(&passwd).unwrap();
        assert_eq!(users.lines().filter(|l| l.split(':').nth(2) == Some(&me.to_string())).count(), 1, "{users}");
        // Root and pill have a name in it already.
        if me != 1000 && me != 0 {
            assert!(users.contains(&format!("pill{me}:x:{me}:{gid}:pill:{}:/bin/bash", home.display())), "{users}");
        }
        assert_eq!(std::fs::metadata(&home).unwrap().uid(), me);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_command_that_cannot_start_says_why() {
        let (_, _, exit, error) = run(&["/no/such/program"], b"").await;
        assert!(exit.is_none());
        assert!(error.unwrap().contains("could not start"));
    }

    #[tokio::test]
    async fn a_ping_is_answered_pong_at_once_with_nothing_run() {
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        let served = tokio::spawn(serve(theirs, Runner::default()));
        let (mut rx, mut tx) = tokio::io::split(ours);
        let started = std::time::Instant::now();
        write_frame(&mut tx, exec::PING, &[]).await.unwrap();
        assert_eq!(read_frame(&mut rx).await.unwrap(), Some((exec::PONG, Vec::new())));
        // The last frame: the agent closes its side, and its task ends without
        // waiting for anything more from the caller.
        assert_eq!(read_frame(&mut rx).await.unwrap(), None);
        tokio::time::timeout(std::time::Duration::from_secs(5), served).await.expect("the probe's task ended").unwrap().unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "a probe took {:?}", started.elapsed());
    }

    #[tokio::test]
    async fn a_frame_this_agent_does_not_know_before_the_request_is_an_error() {
        // What an agent from before `PING` says to one (as this one says to
        // any frame it does not know): the node falls back to `/bin/true`.
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        tokio::spawn(serve(theirs, Runner::default()));
        let (mut rx, mut tx) = tokio::io::split(ours);
        write_frame(&mut tx, 200, &[]).await.unwrap();
        let (kind, body) = read_frame(&mut rx).await.unwrap().unwrap();
        assert_eq!(kind, exec::ERROR);
        assert!(String::from_utf8_lossy(&body).contains("before the request"));
        assert_eq!(read_frame(&mut rx).await.unwrap(), None);
    }

    /// A session with the agent: frames sent as the test goes, frames back
    /// collected until the last.
    struct Session {
        tx: tokio::io::WriteHalf<tokio::io::DuplexStream>,
        rx: tokio::io::ReadHalf<tokio::io::DuplexStream>,
        out: Vec<u8>,
    }

    impl Session {
        async fn start(launch: wire::Launch) -> Self {
            Self::with(launch, Runner::default()).await
        }

        async fn with(launch: wire::Launch, runner: Runner) -> Self {
            let (ours, theirs) = tokio::io::duplex(1 << 16);
            tokio::spawn(serve(theirs, runner));
            let (rx, mut tx) = tokio::io::split(ours);
            write_frame(&mut tx, exec::REQUEST, &serde_json::to_vec(&launch).unwrap()).await.unwrap();
            Self { tx, rx, out: Vec::new() }
        }

        /// Reads output until it holds `text`.
        async fn until(&mut self, text: &str) {
            let read = async {
                while !String::from_utf8_lossy(&self.out).contains(text) {
                    match read_frame(&mut self.rx).await.unwrap() {
                        Some((exec::STDOUT | exec::STDERR, body)) => self.out.extend(body),
                        Some((wire::STARTED, _)) => {}
                        Some((kind, body)) => panic!("frame {kind} before {text:?}: {}", String::from_utf8_lossy(&body)),
                        None => panic!("the end before {text:?}: {}", String::from_utf8_lossy(&self.out)),
                    }
                }
            };
            tokio::time::timeout(std::time::Duration::from_secs(10), read).await.unwrap_or_else(|_| panic!("no {text:?} in {:?}", String::from_utf8_lossy(&self.out)));
        }

        async fn send(&mut self, kind: u8, body: &[u8]) {
            write_frame(&mut self.tx, kind, body).await.unwrap();
        }

        /// The rest of the output, and the last frame.
        async fn end(mut self) -> (String, u8, Vec<u8>) {
            let read = async {
                loop {
                    match read_frame(&mut self.rx).await.unwrap() {
                        Some((exec::STDOUT | exec::STDERR, body)) => self.out.extend(body),
                        Some((kind, body)) if kind == exec::EXIT || kind == exec::ERROR || kind == wire::NOT_FOUND => return (kind, body),
                        Some(_) => {}
                        None => panic!("the end with no last frame"),
                    }
                }
            };
            let (kind, body) = tokio::time::timeout(std::time::Duration::from_secs(15), read).await.expect("a last frame");
            (String::from_utf8_lossy(&self.out).into_owned(), kind, body)
        }
    }

    fn launch(argv: &[&str], harness: bool, pty: Option<wire::Pty>) -> wire::Launch {
        wire::Launch { request: Request { vm: "vm-t".into(), argv: argv.iter().map(|a| (*a).to_owned()).collect(), cwd: String::new(), env: Default::default() }, pty, harness }
    }

    fn exit_of(kind: u8, body: &[u8]) -> Exit {
        assert_eq!(kind, exec::EXIT, "{}", String::from_utf8_lossy(body));
        serde_json::from_slice(body).unwrap()
    }

    #[tokio::test]
    async fn a_harness_the_guest_does_not_have_is_said_not_found() {
        let mut s = Session::start(launch(&["no-such-harness-pill"], true, None)).await;
        let first = read_frame(&mut s.rx).await.unwrap().unwrap();
        assert_eq!(first.0, wire::NOT_FOUND, "nothing comes before it");
        let (kind, body) = first;
        assert_eq!(kind, wire::NOT_FOUND);
        assert_eq!(body, b"no-such-harness-pill");
        // A command (not a harness) that cannot start says why, as before.
        let (_, kind, body) = Session::start(launch(&["/no/such/program"], false, None)).await.end().await;
        assert_eq!(kind, exec::ERROR);
        assert!(String::from_utf8_lossy(&body).contains("could not start"));
    }

    #[tokio::test]
    async fn a_harness_streams_its_output_and_input_and_exits_with_its_code() {
        let mut s = Session::start(launch(&["sh", "-c", "echo ready; read line; echo \"got $line\"; echo err >&2; exit 4"], true, None)).await;
        // It started, said so first.
        assert_eq!(read_frame(&mut s.rx).await.unwrap().unwrap().0, wire::STARTED);
        s.until("ready").await;
        s.send(exec::STDIN, b"hello\n").await;
        let (out, kind, body) = s.end().await;
        assert!(out.contains("got hello") && out.contains("err"), "{out}");
        assert_eq!(exit_of(kind, &body).code, 4);
    }

    #[tokio::test]
    async fn a_signal_from_the_caller_reaches_the_harness_and_it_ends_cleanly() {
        let mut s = Session::start(launch(&["sh", "-c", "trap 'echo got-int; exit 7' INT; echo ready; while :; do sleep 0.1; done"], true, None)).await;
        s.until("ready").await;
        s.send(wire::SIGNAL, b"INT").await;
        let (out, kind, body) = s.end().await;
        assert!(out.contains("got-int"), "{out}");
        assert_eq!(exit_of(kind, &body).code, 7);
        // TERM with no trap: ended by the signal, and said so.
        let mut s = Session::start(launch(&["sh", "-c", "echo ready; while :; do sleep 0.1; done"], true, None)).await;
        s.until("ready").await;
        s.send(wire::SIGNAL, b"TERM").await;
        let (_, kind, body) = s.end().await;
        let exit = exit_of(kind, &body);
        assert_eq!(exit.signal, Some(libc::SIGTERM), "{exit:?}");
        assert_eq!(exit.shell_code(), 128 + libc::SIGTERM);
        // KILL is never taken from the caller.
        assert_eq!(wire::signal_number("KILL"), None);
        assert_eq!(wire::signal_number("SIGINT"), Some(libc::SIGINT));
    }

    #[tokio::test]
    async fn what_a_harness_leaves_running_ends_with_it() {
        let dir = std::env::temp_dir().join(format!("pill-guest-left-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pid_file = dir.join("left");
        let script = format!("sleep 120 >/dev/null 2>&1 & echo $! > {}; exit 0", pid_file.display());
        let (_, kind, body) = Session::start(launch(&["sh", "-c", &script], true, None)).await.end().await;
        assert_eq!(exit_of(kind, &body).code, 0);
        let left: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while alive(left) && std::time::Instant::now() < until {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(!alive(left), "what the harness left outlived it");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_harness_on_a_terminal_has_one_of_its_size_and_follows_a_resize() {
        let pty = Some(wire::Pty { rows: 30, cols: 100 });
        let script = "test -t 0 && test -t 1 && echo on-a-tty; stty size; trap 'stty size; exit 0' WINCH; echo ready; while :; do sleep 0.1; done";
        let mut s = Session::start(launch(&["sh", "-c", script], true, pty)).await;
        s.until("ready").await;
        assert!(String::from_utf8_lossy(&s.out).contains("on-a-tty"), "{}", String::from_utf8_lossy(&s.out));
        assert!(String::from_utf8_lossy(&s.out).contains("30 100"), "{}", String::from_utf8_lossy(&s.out));
        s.send(wire::RESIZE, &serde_json::to_vec(&wire::Pty { rows: 40, cols: 120 }).unwrap()).await;
        let (out, kind, body) = s.end().await;
        assert!(out.contains("40 120"), "{out}");
        assert_eq!(exit_of(kind, &body).code, 0);
    }

    #[test]
    fn a_harness_is_found_on_path_or_in_the_users_own_folders() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pill-guest-find-{}", std::process::id()));
        let (on_path, own) = (dir.join("bin"), dir.join("own"));
        std::fs::create_dir_all(&on_path).unwrap();
        std::fs::create_dir_all(&own).unwrap();
        for (folder, mode) in [(&on_path, 0o755), (&own, 0o755)] {
            let p = folder.join("harness");
            std::fs::write(&p, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
        }
        std::fs::write(on_path.join("not-runnable"), "x").unwrap();
        let path = format!("/nowhere:{}", on_path.display());
        assert_eq!(find_program("harness", &path, &[]), Some(on_path.join("harness")));
        assert_eq!(find_program("harness", "/nowhere", &[own.to_str().unwrap()]), Some(own.join("harness")));
        assert_eq!(find_program("not-runnable", &path, &[]), None);
        assert_eq!(find_program("missing", &path, &[]), None);
        assert_eq!(find_program(own.join("harness").to_str().unwrap(), "", &[]), Some(own.join("harness")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A user no machine the tests run on has: the first of a Mac.
    const MAC: (u32, u32) = (501, 20);
    const PILL: (u32, u32) = (PILL_UID, PILL_UID);

    /// A folder of a test's own, gone when it ends.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("pill-guest-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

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

    fn owner(path: &Path) -> (u32, u32) {
        let meta = std::fs::symlink_metadata(path).unwrap();
        (meta.uid(), meta.gid())
    }

    fn mode(path: &Path) -> u32 {
        std::fs::symlink_metadata(path).unwrap().mode() & 0o7777
    }

    fn give(path: &Path, (uid, gid): (u32, u32)) {
        std::os::unix::fs::lchown(path, Some(uid), Some(gid)).unwrap();
    }

    fn folder(path: &Path, mode: u32, owner: (u32, u32)) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir(path).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        give(path, owner);
    }

    fn file(path: &Path, mode: u32, owner: (u32, u32)) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(path, "s3cret\n").unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        give(path, owner);
    }

    /// Whether files can be given away here, which only root may.
    fn as_root(test: &str) -> bool {
        // SAFETY: geteuid(2) only answers.
        let root = unsafe { libc::geteuid() } == 0;
        if !root {
            eprintln!("SKIPPED {test}: it needs root");
        }
        root
    }

    fn hexed(path: &Path) -> String {
        path.as_os_str().as_bytes().iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn the_machines_folders_are_read_from_the_kernels_command_line() {
        let odd = Path::new(OsStr::from_bytes(b"/Users/me/caf\xc3\xa9 \xff,x"));
        let line = format!(
            "console=hvc0 root=/dev/vda pill.vm=vm-1 pill.shares=harnesses:{},work1:{},work0:{},work10:{},work2:{} pill.net=1\n",
            hexed(Path::new("/opt/pill/harness")),
            hexed(Path::new("/vm/tmp")),
            hexed(odd),
            hexed(Path::new("/ten")),
            hexed(Path::new("/skills")),
        );
        assert_eq!(share_paths_from_cmdline(&line), [odd, Path::new("/vm/tmp"), Path::new("/skills"), Path::new("/ten")]);
        // Half a digit pair, no hex, nothing, a relative path, no path, no
        // number: each left out, and the one that reads is still there.
        let line = format!("pill.shares=work0:2f6,work1:zz,work2:,work3:{},work4,workx:2f61,work5:{}", hexed(Path::new("a/b")), hexed(Path::new("/ok")));
        assert_eq!(share_paths_from_cmdline(&line), [Path::new("/ok")]);
        for none in ["", "console=hvc0", "pill.shares=", "xpill.shares=work0:2f61"] {
            assert!(share_paths_from_cmdline(none).is_empty(), "{none:?}");
        }
    }

    #[test]
    fn the_vms_user_owns_the_first_share_that_is_not_roots() {
        let dir = Scratch::new("shares");
        let (first, second) = (dir.join("first"), dir.join("second"));
        std::fs::create_dir(&first).unwrap();
        std::fs::create_dir(&second).unwrap();
        // One that is not there, one of root's, the harnesses: none says.
        let line = |last: &Path| format!("pill.shares=harnesses:{},work0:{},work1:{},work2:{}", hexed(&second), hexed(&dir.join("gone")), hexed(Path::new("/")), hexed(last));
        assert_eq!(share_owner_from_cmdline(&line(Path::new("/"))), None);
        assert_eq!(share_owner_from_cmdline("console=hvc0"), None);
        if owner(&first).0 != 0 {
            assert_eq!(share_owner_from_cmdline(&line(&first)), Some(owner_of(&first)));
        }
        if as_root("whose the shares are") {
            give(&first, MAC);
            give(&second, (777, 777));
            assert_eq!(share_owner_from_cmdline(&line(&first)), Some(MAC));
            // The group is never root's either.
            give(&first, (501, 0));
            assert_eq!(share_owner_from_cmdline(&line(&first)), Some((501, 501)));
        }
    }

    #[test]
    fn the_vms_user_runs_every_command_whatever_its_folder() {
        let dir = Scratch::new("resolve");
        let vm = Runner { default_owner: Some(MAC), ..Runner::default() };
        for cwd in [None, Some(Path::new("/")), Some(&*dir)] {
            assert_eq!(vm.resolve_owner(cwd), MAC);
        }
        // None settled: each command's own folder says, as before.
        let any = Runner::default();
        assert_eq!(any.resolve_owner(None), PILL);
        assert_eq!(any.resolve_owner(Some(&dir)), owner_of(&dir));
    }

    #[test]
    fn a_user_made_by_many_commands_at_once_is_there_once() {
        let dir = Scratch::new("at-once");
        let (passwd, group, home) = (dir.join("passwd"), dir.join("group"), dir.join("home"));
        std::fs::write(&passwd, "root:x:0:0:root:/root:/bin/sh\npill:x:1000:1000:pill:/home/pill:/bin/bash\n").unwrap();
        std::fs::write(&group, "root:x:0:\npill:x:1000:\n").unwrap();
        // Its own user, for the home; others only named, which needs no root.
        let me = owner(&dir);
        let start = std::sync::Barrier::new(24);
        std::thread::scope(|threads| {
            for n in 0..24 {
                let (start, passwd, group, home) = (&start, &passwd, &group, &home);
                threads.spawn(move || {
                    start.wait();
                    if n % 2 == 0 {
                        assert_eq!(name_user(4242, 4343, passwd, group, home).unwrap(), "pill4242");
                    } else {
                        make_user(me.0, me.1, passwd, group, home, None).unwrap();
                    }
                });
            }
        });
        let count = |file: &Path, id: u32| std::fs::read_to_string(file).unwrap().lines().filter(|l| l.split(':').nth(2) == Some(&id.to_string())).count();
        assert_eq!((count(&passwd, 4242), count(&group, 4343)), (1, 1));
        assert_eq!((count(&passwd, me.0), count(&group, me.1)), (1, 1));
        assert_eq!(name_user(1000, 1000, &passwd, &group, &home).unwrap(), "pill", "one with a name keeps it");
    }

    #[test]
    fn a_home_of_another_user_is_given_whole_whoever_its_top_is_now() {
        if !as_root("a home given whole") {
            return;
        }
        // As the image made it; and as an agent before this one left it, with
        // only the top given.
        for top in [PILL, MAC] {
            let dir = Scratch::new(&format!("whole-{}", top.0));
            let (home, marker) = (dir.join("home"), dir.join("var/lib/pill/home-owner"));
            folder(&home, 0o755, top);
            folder(&home.join(".config"), 0o700, PILL);
            file(&home.join(".config/auth.json"), 0o600, PILL);
            folder(&home.join(".local"), 0o700, PILL);
            folder(&home.join(".local/bin"), 0o755, PILL);
            file(&home.join(".local/bin/tool"), 0o755, PILL);
            file(&home.join("only-the-group"), 0o640, (MAC.0, PILL.1));
            let (passwd, group) = (dir.join("passwd"), dir.join("group"));
            std::fs::write(&passwd, "pill:x:1000:1000:pill:/home/pill:/bin/bash\n").unwrap();
            prepare_vm_home(MAC.0, MAC.1, &passwd, &group, &home, None, Some(&marker)).unwrap();
            for (path, kept) in [("", 0o755), (".config", 0o700), (".config/auth.json", 0o600), (".local", 0o700), (".local/bin", 0o755), (".local/bin/tool", 0o755), ("only-the-group", 0o640)] {
                assert_eq!((owner(&home.join(path)), mode(&home.join(path))), (MAC, kept), "{path:?} of a home of {top:?}");
            }
            assert!(std::fs::read_to_string(&passwd).unwrap().contains("pill501:x:501:20:"));
            assert_eq!(std::fs::read_to_string(&marker).unwrap(), "501:20\n");
            assert_eq!(owner(&marker), (0, 0));
        }
    }

    #[test]
    fn a_home_already_given_is_not_walked_again_until_its_owner_changes() {
        if !as_root("a home walked once") {
            return;
        }
        let dir = Scratch::new("once");
        let (home, marker) = (dir.join("home"), dir.join("home-owner"));
        folder(&home, 0o755, PILL);
        let late = home.join("late");
        migrate_home_owner(MAC.0, MAC.1, &home, None, Some(&marker)).unwrap();
        file(&late, 0o600, PILL);
        migrate_home_owner(MAC.0, MAC.1, &home, None, Some(&marker)).unwrap();
        assert_eq!(owner(&late), PILL, "marked: not walked");
        // The top another's: walked, though the marker says it need not be.
        give(&home, PILL);
        migrate_home_owner(MAC.0, MAC.1, &home, None, Some(&marker)).unwrap();
        assert_eq!((owner(&home), owner(&late)), (MAC, MAC));
        // Another owner, and back.
        for (uid, gid) in [PILL, MAC] {
            migrate_home_owner(uid, gid, &home, None, Some(&marker)).unwrap();
            assert_eq!((owner(&home), owner(&late)), ((uid, gid), (uid, gid)));
            assert_eq!(std::fs::read_to_string(&marker).unwrap(), format!("{uid}:{gid}\n"));
        }
        // A marker that is not root's own file says nothing.
        let elsewhere = dir.join("elsewhere");
        let forge: [(&str, &dyn Fn()); 3] = [
            ("another user's", &|| give(&marker, MAC)),
            ("a link", &|| {
                std::fs::rename(&marker, &elsewhere).unwrap();
                std::os::unix::fs::symlink(&elsewhere, &marker).unwrap();
            }),
            ("not whole", &|| std::fs::write(&marker, "501").unwrap()),
        ];
        for (what, forge) in forge {
            forge();
            give(&late, PILL);
            migrate_home_owner(MAC.0, MAC.1, &home, None, Some(&marker)).unwrap();
            assert_eq!(owner(&late), MAC, "a marker that is {what} was believed");
            assert!(is_marked(&marker, "501:20"), "a marker that is {what} was not replaced");
        }
        // And with none to go by, it is always walked.
        give(&late, PILL);
        migrate_home_owner(MAC.0, MAC.1, &home, None, None).unwrap();
        assert_eq!(owner(&late), MAC);
    }

    #[test]
    fn a_link_in_the_home_is_given_and_what_it_leads_to_is_not() {
        if !as_root("links in a home") {
            return;
        }
        let dir = Scratch::new("links");
        let (home, outside) = (dir.join("home"), dir.join("outside"));
        folder(&home, 0o755, PILL);
        folder(&outside, 0o755, (777, 777));
        file(&outside.join("inside"), 0o600, (777, 777));
        file(&dir.join("shadow"), 0o600, (777, 777));
        for (link, to) in [("to-file", dir.join("shadow")), ("to-folder", outside.clone()), ("to-nothing", dir.join("gone"))] {
            std::os::unix::fs::symlink(to, home.join(link)).unwrap();
            give(&home.join(link), PILL);
        }
        migrate_home_owner(MAC.0, MAC.1, &home, None, None).unwrap();
        for link in ["to-file", "to-folder", "to-nothing"] {
            assert_eq!(owner(&home.join(link)), MAC, "{link}");
        }
        for kept in [outside.join("inside"), outside, dir.join("shadow")] {
            assert_eq!(owner(&kept), (777, 777), "{}", kept.display());
        }
    }

    #[test]
    fn what_root_owns_in_the_home_stays_roots_with_all_below_it() {
        if !as_root("root's own in a home") {
            return;
        }
        let dir = Scratch::new("roots");
        let home = dir.join("home");
        folder(&home, 0o755, PILL);
        file(&home.join("roots-file"), 0o600, (0, 0));
        folder(&home.join("roots"), 0o755, (0, 0));
        file(&home.join("roots/below"), 0o600, PILL);
        file(&home.join("theirs"), 0o600, PILL);
        migrate_home_owner(MAC.0, MAC.1, &home, None, None).unwrap();
        assert_eq!((owner(&home.join("roots-file")), owner(&home.join("roots"))), ((0, 0), (0, 0)));
        assert_eq!(owner(&home.join("roots/below")), PILL);
        assert_eq!(owner(&home.join("theirs")), MAC);
    }

    #[test]
    fn a_link_in_the_homes_place_is_refused() {
        let dir = Scratch::new("top-link");
        let (home, real, marker) = (dir.join("home"), dir.join("real"), dir.join("home-owner"));
        std::fs::create_dir(&real).unwrap();
        std::fs::write(real.join("file"), "").unwrap();
        std::os::unix::fs::symlink(&real, &home).unwrap();
        let before = (owner(&real), owner(&real.join("file")));
        let (uid, gid) = if as_root("another owner's link") { MAC } else { before.0 };
        migrate_home_owner(uid, gid, &home, None, Some(&marker)).unwrap_err();
        open_home(uid, gid, &home, None).unwrap_err();
        // The user has their name all the same.
        assert_eq!(make_user(4242, 4343, &dir.join("passwd"), &dir.join("group"), &home, None).unwrap(), "pill");
        assert_eq!((owner(&real), owner(&real.join("file"))), before);
        assert!(!marker.exists());
    }

    #[test]
    fn a_wide_home_is_walked_whole_and_one_too_deep_is_said_and_not_marked() {
        let dir = Scratch::new("wide-deep");
        let (home, marker) = (dir.join("home"), dir.join("home-owner"));
        let root = as_root("another owner's wide home");
        let me = owner(&dir);
        let (from, to) = if root { (PILL, MAC) } else { (me, me) };
        folder(&home, 0o755, from);
        // More folders side by side than a process may have files open.
        for n in 0..3000 {
            folder(&home.join(format!("d{n}")), 0o755, from);
        }
        migrate_home_owner(to.0, to.1, &home, None, Some(&marker)).unwrap();
        assert!((0..3000).all(|n| owner(&home.join(format!("d{n}"))) == to));
        assert!(is_marked(&marker, &format!("{}:{}", to.0, to.1)));
        std::fs::remove_file(&marker).unwrap();
        let mut deep = home.clone();
        for _ in 0..HOME_DEPTH + 2 {
            deep.push("deep");
            folder(&deep, 0o755, from);
        }
        file(&home.join("zz-beside"), 0o600, from);
        let err = migrate_home_owner(to.0, to.1, &home, None, Some(&marker)).unwrap_err().to_string();
        assert!(err.contains("folders deep") && err.starts_with("1 in "), "{err}");
        assert_eq!(owner(&home.join("zz-beside")), to, "the rest is given all the same");
        assert!(!marker.exists(), "not whole, so not marked: the next boot tries again");
    }

    /// Runs `test`, with a folder of its own, on a thread whose mounts are its
    /// own: what it mounts is seen by nothing else, and gone with it.
    #[cfg(target_os = "linux")]
    fn in_own_mounts(name: &'static str, test: impl FnOnce(&Path) + Send + 'static) {
        if !as_root(name) {
            return;
        }
        // Removed from out here, where nothing is mounted in it.
        let dir = Scratch::new(&name.replace([' ', '\''], "-"));
        let within = dir.to_owned();
        let ran = std::thread::spawn(move || {
            // SAFETY: unshare(2) of this thread's mounts and root alone.
            if unsafe { libc::unshare(libc::CLONE_NEWNS) } != 0 {
                eprintln!("SKIPPED {name}: no mounts of its own: {}", io::Error::last_os_error());
                return;
            }
            mount("none", Path::new("/"), "", libc::MS_REC | libc::MS_PRIVATE, "");
            test(&within);
            eprintln!("RAN {name}");
        });
        if let Err(panic) = ran.join() {
            std::panic::resume_unwind(panic);
        }
    }

    #[cfg(target_os = "linux")]
    fn mount(from: &str, at: &Path, kind: &str, flags: libc::c_ulong, options: &str) {
        let c = |text: &str| CString::new(text).unwrap();
        let (from, to, kind, options) = (c(from), CString::new(at.as_os_str().as_bytes()).unwrap(), c(kind), c(options));
        // SAFETY: mount(2) with strings that end with a NUL.
        let done = unsafe { libc::mount(from.as_ptr(), to.as_ptr(), kind.as_ptr(), flags, options.as_ptr().cast()) };
        assert_eq!(done, 0, "mounting {}: {}", at.display(), io::Error::last_os_error());
    }

    /// The VM's root is an overlay of two disks, where a file's device is not
    /// its folder's: told from one mounted there, and given.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_home_on_the_vms_overlay_is_given_whole_and_what_is_mounted_in_it_is_not() {
        in_own_mounts("a home on an overlay", |dir| {
            let at = |name: &str| dir.join(name);
            for disk in ["lower", "upper", "root"] {
                std::fs::create_dir(at(disk)).unwrap();
            }
            mount("tmpfs", &at("lower"), "tmpfs", 0, "");
            mount("tmpfs", &at("upper"), "tmpfs", 0, "");
            for folder in ["upper/upper", "upper/work"] {
                std::fs::create_dir(at(folder)).unwrap();
            }
            // One file is the image's, below; the rest the VM wrote.
            folder(&at("lower/home"), 0o755, PILL);
            file(&at("lower/home/.profile"), 0o644, PILL);
            let options = format!("xino=off,lowerdir={0}/lower,upperdir={0}/upper/upper,workdir={0}/upper/work", dir.display());
            mount("overlay", &at("root"), "overlay", 0, &options);
            let home = at("root/home");
            folder(&home.join(".config"), 0o700, PILL);
            file(&home.join(".config/auth.json"), 0o600, PILL);
            std::os::unix::fs::symlink("/gone", home.join("link")).unwrap();
            give(&home.join("link"), PILL);
            let device = |path: &Path| std::fs::symlink_metadata(path).unwrap().dev();
            assert_ne!(device(&home), device(&home.join(".config/auth.json")), "the case this is about");
            // A folder and a file mounted in it.
            folder(&home.join("share"), 0o755, PILL);
            mount("tmpfs", &home.join("share"), "tmpfs", 0, "");
            give(&home.join("share"), PILL);
            file(&home.join("share/theirs"), 0o600, PILL);
            file(&at("lent"), 0o600, PILL);
            file(&home.join("lent"), 0o600, PILL);
            mount(at("lent").to_str().unwrap(), &home.join("lent"), "", libc::MS_BIND, "");

            migrate_home_owner(MAC.0, MAC.1, &home, Some(&at("root")), Some(&at("home-owner"))).unwrap();
            for given in ["", ".profile", ".config", ".config/auth.json", "link"] {
                assert_eq!(owner(&home.join(given)), MAC, "{given:?}");
            }
            assert_eq!(mode(&home.join(".config/auth.json")), 0o600);
            for kept in ["share", "share/theirs", "lent"] {
                assert_eq!(owner(&home.join(kept)), PILL, "{kept:?} is another file system's");
            }
            assert_eq!(owner(&at("lent")), PILL);
        });
    }

    /// A folder of the machine's mounted as the home: its owners are the
    /// machine's, and giving them away there could not be undone.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_home_mounted_from_the_machine_keeps_every_owner() {
        in_own_mounts("a home of the machine's", |dir| {
            let (home, marker) = (dir.join("home"), dir.join("home-owner"));
            std::fs::create_dir(&home).unwrap();
            mount("tmpfs", &home, "tmpfs", 0, "");
            let (them, container) = ((777, 777), (100_999, 100_999));
            give(&home, them);
            folder(&home.join("theirs"), 0o700, them);
            file(&home.join("theirs/layer"), 0o600, container);
            let (passwd, group) = (dir.join("passwd"), dir.join("group"));
            prepare_vm_home(MAC.0, MAC.1, &passwd, &group, &home, Some(dir), Some(&marker)).unwrap();
            assert_eq!(make_user(MAC.0, MAC.1, &passwd, &group, &home, Some(dir)).unwrap(), "pill");
            assert_eq!([owner(&home), owner(&home.join("theirs")), owner(&home.join("theirs/layer"))], [them, them, container]);
            assert!(!marker.exists(), "nothing was given, so nothing is marked");
            // It is the disk that decides: on its own, all of it is given.
            migrate_home_owner(MAC.0, MAC.1, &home, Some(&home), Some(&marker)).unwrap();
            assert_eq!([owner(&home), owner(&home.join("theirs/layer"))], [MAC, MAC]);
            assert!(marker.exists());
        });
    }

    #[test]
    fn a_home_on_another_disk_is_not_opened_as_the_users() {
        let dir = Scratch::new("disk");
        let (home, marker, me) = (dir.join("home"), dir.join("home-owner"), owner(&dir));
        assert!(open_home(me.0, me.1, &home, Some(&dir)).unwrap().is_some());
        assert!(open_home(me.0, me.1, &home, Some(Path::new("/dev"))).unwrap().is_none());
        migrate_home_owner(me.0, me.1, &home, Some(Path::new("/dev")), Some(&marker)).unwrap();
        assert!(!marker.exists());
        // Not known which disk that is: nothing is given either.
        assert!(open_home(me.0, me.1, &home, Some(&dir.join("gone"))).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_kernel_that_does_not_know_of_mounts_is_an_error() {
        assert!(!says_mount_root(0, 0x2000).unwrap());
        assert!(says_mount_root(0x2000, 0x2000).unwrap());
        for attributes in [0, 0x2000] {
            assert_eq!(says_mount_root(attributes, !0x2000).unwrap_err().kind(), io::ErrorKind::Unsupported);
        }
    }

    /// A home whose walk starts when the test says, and a runner that waits
    /// for it. The walk leaves `home-owner` in `dir`.
    fn unsettled(dir: &Path) -> (std::sync::mpsc::Sender<()>, Runner) {
        let (go, wait) = std::sync::mpsc::channel();
        let (home, marker, me) = (dir.join("home"), dir.join("home-owner"), owner(dir));
        let settling = Settling::start(move || {
            wait.recv().unwrap();
            migrate_home_owner(me.0, me.1, &home, None, Some(&marker)).unwrap();
        });
        (go, Runner { settling, ..Runner::default() })
    }

    #[tokio::test]
    async fn a_ping_is_answered_and_every_command_waits_while_the_home_is_walked() {
        let dir = Scratch::new("held");
        let (go, runner) = unsettled(&dir);
        let me = owner(&dir);
        let script = format!("echo > {0}/ran; cat {0}/home-owner; cat", dir.display());
        let mut held = Vec::new();
        for harness in [false, true] {
            let mut s = Session::with(launch(&["sh", "-c", &script], harness, None), runner.clone()).await;
            s.send(exec::STDIN, b"early\n").await;
            s.send(exec::STDIN_END, &[]).await;
            held.push(s);
        }
        // Asked after the commands, and answered before them.
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        tokio::spawn(serve(theirs, runner.clone()));
        let (mut rx, mut tx) = tokio::io::split(ours);
        write_frame(&mut tx, exec::PING, &[]).await.unwrap();
        let answer = tokio::time::timeout(std::time::Duration::from_secs(2), read_frame(&mut rx)).await.expect("a probe does not wait");
        assert_eq!(answer.unwrap(), Some((exec::PONG, Vec::new())));
        for s in &mut held {
            let early = tokio::time::timeout(std::time::Duration::from_millis(300), read_frame(&mut s.rx)).await;
            assert!(early.is_err(), "a command did not wait: {early:?}");
        }
        assert!(!dir.join("ran").exists() && !dir.join("home-owner").exists());
        go.send(()).unwrap();
        // Each finds the walk done, and reads what it was sent meanwhile.
        for s in held {
            let (out, kind, body) = s.end().await;
            assert_eq!(out, format!("{}:{}\nearly\n", me.0, me.1));
            assert_eq!(exit_of(kind, &body).code, 0);
        }
        // Settled for good.
        let (out, ..) = Session::with(launch(&["echo", "later"], false, None), runner).await.end().await;
        assert_eq!(out, "later\n");
    }

    #[tokio::test]
    async fn a_command_whose_caller_went_away_while_it_waited_is_not_run() {
        let dir = Scratch::new("held-gone");
        let (go, runner) = unsettled(&dir);
        let (mut ours, theirs) = tokio::io::duplex(1 << 16);
        let served = tokio::spawn(serve(theirs, runner));
        let request = launch(&["sh", "-c", &format!("echo > {}/ran", dir.display())], false, None);
        write_frame(&mut ours, exec::REQUEST, &serde_json::to_vec(&request).unwrap()).await.unwrap();
        write_frame(&mut ours, exec::STDIN_END, &[]).await.unwrap();
        drop(ours);
        // Let go of before the walk even starts.
        tokio::time::timeout(std::time::Duration::from_secs(5), served).await.expect("let go of").unwrap().unwrap();
        go.send(()).unwrap();
        assert!(!dir.join("ran").exists());
    }

    /// Nor is one whose caller's end is behind more input than is kept meanwhile,
    /// once it is said by its name.
    #[tokio::test]
    async fn a_command_ended_by_its_name_while_it_waited_is_not_run() {
        let dir = Scratch::new("held-ended");
        let (go, runner) = unsettled(&dir);
        let (mut ours, theirs) = tokio::io::duplex(1 << 16);
        let served = tokio::spawn(serve(theirs, runner.clone()));
        let via = wire::LaunchVia { launch: launch(&["sh", "-c", &format!("echo > {}/ran", dir.display())], false, None), run: Some("one".into()), ..Default::default() };
        write_frame(&mut ours, exec::REQUEST, &serde_json::to_vec(&via).unwrap()).await.unwrap();
        let input = exec::frame(exec::STDIN, &[b'x'; 32 * 1024]);
        while tokio::time::timeout(std::time::Duration::from_millis(300), ours.write_all(&input)).await.is_ok() {}
        end(&runner, "one").await;
        tokio::time::timeout(std::time::Duration::from_secs(5), served).await.expect("nothing waits for it").unwrap().unwrap();
        go.send(()).unwrap();
        // The next command finds the walk done, and nothing of that one.
        let (out, ..) = Session::with(launch(&["echo", "later"], false, None), runner).await.end().await;
        assert!(out == "later\n" && !dir.join("ran").exists());
    }

    #[tokio::test]
    async fn more_input_than_is_kept_while_a_command_waits_reaches_it_whole() {
        let dir = Scratch::new("held-input");
        let (go, runner) = unsettled(&dir);
        let Session { mut tx, rx, out } = Session::with(launch(&["cksum"], false, None), runner).await;
        let input: Vec<u8> = (0..3 * Settling::EARLY).map(|n| (n % 251) as u8).collect();
        let sent = input.clone();
        let sending = tokio::spawn(async move {
            for part in sent.chunks(50_000) {
                write_frame(&mut tx, exec::STDIN, part).await.unwrap();
            }
            write_frame(&mut tx, exec::STDIN_END, &[]).await.unwrap();
            tx
        });
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!sending.is_finished(), "the rest waits with the caller");
        go.send(()).unwrap();
        let tx = sending.await.unwrap();
        let (held, ..) = Session { tx, rx, out }.end().await;
        // The same bytes to a command that did not wait.
        let whole = dir.join("whole");
        std::fs::write(&whole, &input).unwrap();
        let (straight, ..) = Session::start(launch(&["sh", "-c", &format!("cksum < {}", whole.display())], false, None)).await.end().await;
        assert_eq!(held, straight);
        assert!(held.contains(&input.len().to_string()), "{held}");
    }

    #[tokio::test]
    async fn settling_that_fails_holds_nothing_back() {
        let runner = Runner { settling: Settling::start(|| panic!("a walk that fails, as this test wants")), ..Runner::default() };
        let (out, ..) = Session::with(launch(&["echo", "ran"], false, None), runner).await.end().await;
        assert_eq!(out, "ran\n");
    }

    /// The whole of it, as the VM's agent runs: a VM a Mac's user made under
    /// an older image, whose home still holds `pill`'s private files.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_command_with_no_folder_and_a_harness_in_a_share_run_as_the_same_user() {
        in_own_mounts("commands of a VM's one user", |dir| {
            // The machine's own users and homes are not touched.
            for (name, text) in [("passwd", "root:x:0:0:root:/root:/bin/sh\npill:x:1000:1000:pill:/home/pill:/bin/bash\n"), ("group", "root:x:0:\npill:x:1000:\n")] {
                std::fs::write(dir.join(name), text).unwrap();
                mount(dir.join(name).to_str().unwrap(), &Path::new("/etc").join(name), "", libc::MS_BIND, "");
            }
            mount("tmpfs", Path::new("/home"), "tmpfs", 0, "mode=755");
            let home = Path::new(HOME);
            folder(home, 0o755, MAC);
            folder(&home.join(".config"), 0o700, PILL);
            file(&home.join(".config/auth.json"), 0o600, PILL);
            let share = dir.join("work");
            folder(&share, 0o755, MAC);

            let vm = share_owner_from_cmdline(&format!("pill.shares=work0:{}", hexed(&share))).unwrap();
            assert_eq!(vm, MAC);
            prepare_vm_home(vm.0, vm.1, Path::new("/etc/passwd"), Path::new("/etc/group"), home, Some(Path::new("/home")), Some(&dir.join("home-owner"))).unwrap();
            let runner = Runner {
                base_env: vec![("PATH".into(), "/usr/bin:/bin".into()), ("HOME".into(), HOME.into()), ("USER".into(), "pill".into())],
                clear_env: true,
                as_owner: true,
                default_owner: Some(vm),
                home_disk: Some("/home".into()),
                ..Runner::default()
            };
            let who = "echo \"$(id -u):$(id -g) $(id -un) $USER\"; cat ~/.config/auth.json || exit 1; umask 077; ";
            let run_by = |runner: &Runner, cwd: &Path, harness: bool, env: &[(&str, &str)], script: &str| {
                let mut launch = launch(&["sh", "-c", &format!("{who}{script}")], harness, None);
                launch.request.cwd = cwd.to_str().unwrap().to_owned();
                launch.request.env = env.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
                let runner = runner.clone();
                // This thread alone has these mounts: everything runs on it.
                let (out, kind, body) = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async { Session::with(launch, runner).await.end().await });
                assert_eq!(exit_of(kind, &body).code, 0, "{out}");
                out
            };
            let run = |cwd: &Path, harness: bool, env: &[(&str, &str)], script: &str| run_by(&runner, cwd, harness, env, script);
            // One after the other, each reads what the other wrote for
            // itself alone.
            let nowhere = Path::new("/Users/me/not-shared");
            assert_eq!(run(nowhere, false, &[], "echo plain > ~/plain"), "501:20 pill501 pill501\ns3cret\n");
            assert_eq!(run(&share, true, &[], "cat ~/plain; echo harness > ~/harness"), "501:20 pill501 pill501\ns3cret\nplain\n");
            assert_eq!(run(nowhere, false, &[], "cat ~/harness"), "501:20 pill501 pill501\ns3cret\nharness\n");
            // A name the caller gives is the caller's to give.
            assert_eq!(run(nowhere, false, &[("USER", "me")], ":"), "501:20 pill501 me\ns3cret\n");
            assert_eq!((owner(home), owner(&home.join("plain")), owner(&home.join("harness"))), (MAC, MAC, MAC));
            // A home that is not on the VM's own disk is the machine's: a
            // command runs as ever, and gives nothing away.
            give(home, (777, 777));
            let elsewhere = Runner { home_disk: Some("/".into()), ..runner.clone() };
            assert_eq!(run_by(&elsewhere, nowhere, false, &[], ":"), "501:20 pill501 pill501\ns3cret\n");
            assert_eq!(owner(home), (777, 777));
            // One that cannot be opened as a home: the user keeps their name.
            std::fs::rename(home, "/home/moved").unwrap();
            std::os::unix::fs::symlink("/home/moved", home).unwrap();
            assert_eq!(run(nowhere, false, &[], ":"), "501:20 pill501 pill501\ns3cret\n");
            assert_eq!(owner(Path::new("/home/moved")), (777, 777));
        });
    }
}
