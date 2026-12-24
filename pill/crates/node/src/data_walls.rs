//! Pill's own data kept from the small programs the node starts itself: a
//! reader ([`crate::readers`]) and a connection's health probe
//! ([`crate::connections`]). Whoever reads the hub's `local.key`, `keys.db`
//! or `record.db`, a node's key or the desktop app's `device-token` speaks
//! as the member, so the OS refuses them to these children, whatever their
//! text says.
//!
//! - **What is kept** ([`DataWalls::of`]): every folder of Pill's data on
//!   the machine (`files::pill_places`: this node's, a hub's beside or
//!   around it, `PILL_HUB_DATA`, the home's and the system's own places),
//!   and the files Pill keeps where a folder is not its alone (a hub's
//!   records in a shared folder, `PILL_NODE_KEY_FILE`, a desktop app's
//!   `device-token` beside its hub). Exact places, never a name's start:
//!   `~/.local/share/pill-notes` is somebody else's.
//! - **A reader** needs its interpreter, the system's libraries and its own
//!   run's folder. Linux: Landlock lets it read those and nothing else, the
//!   person's home included, and seccomp refuses it every `AF_UNIX` socket
//!   (Landlock mediates no connection to one by its path, so `hub.sock`
//!   would stay within reach). macOS: Seatbelt refuses it Pill's data, the
//!   sockets in it, and asking launchd or another app to act for it. It is
//!   never run unconfined: with no Landlock or no `sandbox-exec` it is
//!   refused, as a call from elsewhere is (`crate::integrations`).
//! - **A probe** is the person's own CLI or MCP server with their own
//!   sign-in, so all but Pill's data stays open to it. macOS: Seatbelt, as
//!   above. Linux: Landlock only allows, so everything beside Pill's data is
//!   allowed, a folder at a time, down to it. What that costs: a probe makes
//!   no new entry directly in a folder above Pill's data (the home folder
//!   itself, when `~/.pill` is in it). A Unix socket stays within reach (`docker`, `ssh-agent`), but
//!   `hub.sock` answers only to a key it cannot read. Where the kernel has no
//!   Landlock a probe still runs, with a warning: it is the program every
//!   thread already runs. So does a snap's, whose launcher is setuid and
//!   cannot start under Landlock.
//! - **A routine's script** ([`crate::routines`]) is not held by the OS, on
//!   purpose: only its environment is cleaned ([`own_env`]). It is the
//!   person's own program and may do anything they do. Under Seatbelt no
//!   setuid program runs (`ps`, `sudo`) and no sandbox nests, so a script
//!   that starts a coding harness breaks; Landlock takes `sudo` and nested
//!   sandboxes away too, and its rules are bound to the files there when it
//!   starts: a watcher that runs for weeks would lose each file replaced or
//!   made since.
//! - **The environment**: neither probe nor routine's script is given any of
//!   the node's own `PILL_*` variables ([`own_env`]); a reader starts from an
//!   empty one.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use crate::process::LaunchSpec;

/// The node's own variables, by name: every `PILL_*` one it was started
/// with (its hub's data, its key's file, its sockets), taken out of what a
/// child inherits. Not `PILL_ROUTER_*`: another program's, the person's to
/// set.
pub(crate) fn own_env() -> Vec<OsString> {
    std::env::vars_os().map(|(name, _)| name).filter(|name| is_own(name)).collect()
}

fn is_own(name: &OsStr) -> bool {
    let name = name.to_string_lossy().to_ascii_uppercase();
    name.starts_with("PILL_") && !name.starts_with("PILL_ROUTER_")
}

/// Pill's data on this machine, and what in it a child may still read.
#[derive(Clone, Debug, Default)]
#[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
pub struct DataWalls {
    /// The folders and files kept, each as named and as it really is.
    kept: Vec<PathBuf>,
    /// The folders in them programs are installed in, read and run from:
    /// never one that holds anything kept.
    programs: Vec<PathBuf>,
}

impl DataWalls {
    /// The walls of a node whose data is `data` and whose key was read from
    /// `key_file`, for the person whose home is `home`; `path` is the `PATH`
    /// programs are found on.
    pub fn of(data: &Path, key_file: Option<&Path>, home: &Path, path: &OsStr) -> DataWalls {
        let kept = named_both_ways(crate::files::pill_places(data, key_file, home));
        // Programs Pill installed, and any `PATH` folder inside its data.
        let own = [
            data.join(crate::integrations::DIR).join(crate::integrations::BIN),
            data.join(crate::integrations::DIR).join(crate::integrations::INSTALLS),
            data.join("engine").join("harnesses"),
            data.join("engine").join("adapters"),
        ];
        let on_path = std::env::split_paths(path).filter(|dir| dir.is_absolute());
        let programs = named_both_ways(own.into_iter().chain(on_path))
            .into_iter()
            .filter(|dir| dir.is_dir() && kept.iter().any(|kept| dir.starts_with(kept)) && !kept.iter().any(|kept| kept.starts_with(dir)))
            .collect();
        DataWalls { kept, programs }
    }

    /// `spec` (a reader's launch of `program`, an absolute path, in its own
    /// folder `dir`) held as a reader is, or why it cannot be: then it is
    /// not run.
    #[cfg(target_os = "macos")]
    pub(crate) fn hold_reader(&self, spec: LaunchSpec, _program: &Path, dir: &Path, _path: &OsString, _home: &Path) -> Result<LaunchSpec, String> {
        if !crate::integrations::can_confine() {
            return Err("this Mac has no sandbox-exec: a reader is never run unconfined".into());
        }
        let profile = seatbelt(&self.kept, &self.programs, Some(dir));
        spec.wrapped(crate::integrations::SANDBOX_EXEC, ["-p".to_owned(), profile]).map_err(|err| format!("the reader could not be confined: {err}"))
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn hold_reader(&self, spec: LaunchSpec, program: &Path, dir: &Path, path: &OsString, home: &Path) -> Result<LaunchSpec, String> {
        use crate::integration_egress::linux::{enter_held, held_reader};
        let held = held_reader(&self.reader_grants(program, dir, path, home))?;
        // SAFETY: the closure runs in the child between fork and exec, and
        // makes only system calls on data made before the fork.
        Ok(unsafe { spec.pre_exec(std::sync::Arc::new(move || enter_held(&held))) })
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    pub(crate) fn hold_reader(&self, _spec: LaunchSpec, _program: &Path, _dir: &Path, _path: &OsString, _home: &Path) -> Result<LaunchSpec, String> {
        Err("this system has no sandbox pill can hold a reader in: it is never run unconfined".into())
    }

    /// The command a probe starts: `program` (an absolute path) with `args`,
    /// Pill's data kept from it and the node's own variables taken out.
    pub(crate) fn probe(&self, program: &Path, args: &[String]) -> Result<tokio::process::Command, String> {
        let mut command = self.probe_command(program, args)?;
        for name in own_env() {
            command.env_remove(name);
        }
        Ok(command)
    }

    #[cfg(target_os = "macos")]
    fn probe_command(&self, program: &Path, args: &[String]) -> Result<tokio::process::Command, String> {
        if !crate::integrations::can_confine() {
            return Err("this Mac has no sandbox-exec: a health probe is never run unconfined".into());
        }
        let mut command = tokio::process::Command::new(crate::integrations::SANDBOX_EXEC);
        command.arg("-p").arg(seatbelt(&self.kept, &self.programs, None)).arg(program).args(args);
        Ok(command)
    }

    #[cfg(target_os = "linux")]
    fn probe_command(&self, program: &Path, args: &[String]) -> Result<tokio::process::Command, String> {
        use crate::integration_egress::linux::{abi, enter_held, held_probe};
        let mut command = tokio::process::Command::new(program);
        command.args(args);
        let snap = std::fs::canonicalize(program).is_ok_and(|real| real.file_name().is_some_and(|name| name == "snap"));
        if snap || abi() < 1 {
            tracing::warn!(program = %program.display(), snap, "a health probe runs with Pill's data not kept from it by the kernel: it is a snap's, or this kernel has no Landlock");
            return Ok(command);
        }
        let held = held_probe(&self.probe_grants())?;
        // SAFETY: as in `hold_reader`.
        unsafe {
            command.pre_exec(move || enter_held(&held));
        }
        Ok(command)
    }

    /// Windows: no OS confinement for a probe yet, its environment alone.
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    fn probe_command(&self, program: &Path, args: &[String]) -> Result<tokio::process::Command, String> {
        let mut command = tokio::process::Command::new(program);
        command.args(args);
        Ok(command)
    }
}

/// `paths`, each as named and as the system names it once links are
/// followed, as far as it is there (a folder not made yet is held where it
/// would be made), each once.
fn named_both_ways(paths: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for path in paths.into_iter().filter(|path| path.is_absolute() && path.parent().is_some()) {
        for one in [real(&path), path] {
            if !out.contains(&one) {
                out.push(one);
            }
        }
    }
    out
}

/// `path` with the links in the part of it that is there followed.
fn real(path: &Path) -> PathBuf {
    for at in path.ancestors() {
        if let Ok(found) = std::fs::canonicalize(at) {
            return match path.strip_prefix(at) {
                Ok(rest) if !rest.as_os_str().is_empty() => found.join(rest),
                _ => found,
            };
        }
    }
    path.to_path_buf()
}

// ------------------------------------------------------------------ Seatbelt

/// The Seatbelt profile that keeps `kept` from a child: not read, listed,
/// written, linked to elsewhere or connected to, and no folder above it
/// moved (Seatbelt goes by path: a folder moved would carry what is kept out
/// of the rules). `programs` are read again. For a reader, `own` is its
/// run's folder, read and written, and it starts nothing outside its sandbox
/// through launchd, another app or LaunchServices. The last rule that
/// matches wins.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn seatbelt(kept: &[PathBuf], programs: &[PathBuf], own: Option<&Path>) -> String {
    let quoted = |path: &Path| format!("\"{}\"", path.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\""));
    let all = |kind: &str, paths: &[PathBuf]| paths.iter().map(|path| format!("({kind} {})", quoted(path))).collect::<Vec<_>>().join(" ");
    let above = |paths: &[PathBuf]| {
        let mut out: Vec<PathBuf> = Vec::new();
        for dir in paths.iter().flat_map(|path| path.ancestors().skip(1)).filter(|dir| dir.parent().is_some()) {
            if !out.iter().any(|known| known == dir) {
                out.push(dir.to_path_buf());
            }
        }
        out
    };
    let own = named_both_ways(own.map(Path::to_path_buf));
    let again: Vec<PathBuf> = programs.iter().chain(&own).cloned().collect();
    let mut rules = String::from("(version 1)\n(allow default)\n");
    // A rule with no path in it would match every one.
    let mut rule = |verb: &str, kind: &str, paths: &[PathBuf]| {
        if !paths.is_empty() {
            rules.push_str(&format!("({verb} {})\n", all(kind, paths)));
        }
    };
    rule("deny file-read* file-write* file-link", "subpath", kept);
    rule("deny file-write-unlink", "literal", &above(kept));
    rule("deny network-outbound", "subpath", kept);
    rule("deny network-bind", "subpath", kept);
    // The folders above what is read again: looked up, never listed.
    rule("allow file-read-metadata", "literal", &above(&again));
    rule("allow file-read*", "subpath", programs);
    rule("allow file-read* file-write* file-link", "subpath", &own);
    if !own.is_empty() {
        rules.push_str("(deny job-creation)\n(deny appleevent-send)\n(deny lsopen)\n");
    }
    rules
}

// --------------------------------------------------------------------- Linux

/// What a reader reads and runs from on Linux, beside its interpreter's own
/// folders: the system's, whole (a package's programs among them). `/proc`
/// tells it nothing of another process that needs a debugger's leave (its
/// environment, its files, its memory): Landlock refuses that outside its
/// own.
#[cfg(target_os = "linux")]
const READER_SYSTEM: &[&str] = &[
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib32",
    "/lib64",
    "/libx32",
    "/etc",
    "/opt",
    "/nix/store",
    "/run/current-system",
    "/snap",
    "/home/linuxbrew/.linuxbrew",
    "/proc",
    "/sys/devices/system/cpu",
    "/sys/fs/cgroup",
    // Files of `/etc` that are often links out of it: read where they lead.
    "/etc/resolv.conf",
    "/etc/hosts",
    "/etc/localtime",
    "/etc/ssl/certs",
    "/etc/ssl/cert.pem",
    "/etc/ssl/ca-bundle.pem",
    "/etc/pki/tls/certs/ca-bundle.crt",
];

/// What a reader also writes on Linux: the temporary folders programs name
/// themselves, whatever its `TMPDIR`.
#[cfg(target_os = "linux")]
const READER_TEMPORARY: &[&str] = &["/tmp", "/dev/shm"];

#[cfg(target_os = "linux")]
impl DataWalls {
    /// What a reader started by `program` in `dir` may reach.
    fn reader_grants(&self, program: &Path, dir: &Path, path: &OsString, home: &Path) -> Vec<crate::integration_egress::linux::Grant> {
        use crate::integration_egress::linux::{Access, Grant};
        let mut grants: Vec<Grant> = Vec::new();
        let mut read: Vec<PathBuf> = READER_SYSTEM.iter().map(PathBuf::from).collect();
        read.extend(crate::integrations::program_roots(program, path, &[home.to_path_buf()]));
        // A version manager's shims (`~/.pyenv/shims/python3`) run what is
        // installed beside them.
        read.extend(program.parent().filter(|dir| dir.file_name().is_some_and(|name| name == "shims")).and_then(Path::parent).map(Path::to_path_buf));
        for path in read {
            grants.extend(self.clear(&path).into_iter().map(|(path, dir)| Grant { path, dir, access: Access::ReadRun }));
        }
        grants.extend(self.programs.iter().map(|path| Grant { path: path.clone(), dir: true, access: Access::ReadRun }));
        for path in READER_TEMPORARY {
            grants.extend(self.clear(Path::new(path)).into_iter().map(|(path, dir)| Grant { path, dir, access: Access::Write }));
        }
        grants.push(Grant { path: dir.to_path_buf(), dir: true, access: Access::Write });
        grants
    }

    /// What a probe may reach: everything but what is kept.
    fn probe_grants(&self) -> Vec<crate::integration_egress::linux::Grant> {
        use crate::integration_egress::linux::{Access, Grant};
        let mut grants: Vec<Grant> = self.clear(Path::new("/")).into_iter().map(|(path, dir)| Grant { path, dir, access: Access::All }).collect();
        grants.extend(self.programs.iter().map(|path| Grant { path: path.clone(), dir: true, access: Access::ReadRun }));
        grants
    }

    /// `path` as it really is, when nothing kept is in it; else its parts
    /// that are clear of what is kept, a folder at a time (Landlock cannot
    /// take a folder back out of one it allows). Each with whether it is a
    /// folder. A link in a folder taken apart is left out: where it leads is
    /// reached, or kept, by its own name. So is a mount that does not answer
    /// ([`MOUNT_WAIT`]): the child opens each before it runs its program,
    /// and would hang there.
    fn clear(&self, path: &Path) -> Vec<(PathBuf, bool)> {
        let Ok(path) = std::fs::canonicalize(path) else { return Vec::new() };
        // A place nothing is kept in yet takes no folder apart: there is
        // nothing there to read, and a child runs a short while.
        let there: Vec<&PathBuf> = self.kept.iter().filter(|kept| std::fs::symlink_metadata(kept).is_ok()).collect();
        let mounts = mount_points(&std::fs::read_to_string("/proc/self/mountinfo").unwrap_or_default());
        let dir = path.is_dir();
        let mut out = Vec::new();
        self.clear_into(path, dir, &there, &mounts, &mut out);
        out
    }

    fn clear_into(&self, path: PathBuf, dir: bool, there: &[&PathBuf], mounts: &[PathBuf], out: &mut Vec<(PathBuf, bool)>) {
        if self.kept.iter().any(|kept| path.starts_with(kept)) {
            return;
        }
        if mounts.contains(&path) {
            let at = path.clone();
            if crate::fs_probe::probe_bounded(&path, MOUNT_WAIT, move || std::fs::metadata(at).is_ok()).is_err() {
                tracing::warn!(mount = %path.display(), "a mount did not answer: it is left out of what a child the node starts may reach");
                return;
            }
        }
        if !there.iter().any(|kept| kept.starts_with(&path)) {
            out.push((path, dir));
            return;
        }
        // One that cannot be listed gives nothing.
        let Ok(entries) = std::fs::read_dir(&path) else { return };
        for entry in entries.flatten() {
            // From the folder's own listing: no entry is touched.
            let Ok(kind) = entry.file_type() else { continue };
            if !kind.is_symlink() {
                self.clear_into(entry.path(), kind.is_dir(), there, mounts, out);
            }
        }
    }
}

/// How long a mount has to answer before it is left out.
#[cfg(target_os = "linux")]
const MOUNT_WAIT: std::time::Duration = std::time::Duration::from_millis(500);

/// Where each mount `mountinfo` (`/proc/self/mountinfo`) lists is: its
/// fifth field, a space, tab, line break or backslash in it written in octal.
/// The root's own is left out.
#[cfg(target_os = "linux")]
fn mount_points(mountinfo: &str) -> Vec<PathBuf> {
    let plain = |field: &str| [("\\040", " "), ("\\011", "\t"), ("\\012", "\n"), ("\\134", "\\")].iter().fold(field.to_owned(), |text, (octal, plain)| text.replace(octal, plain));
    mountinfo.lines().filter_map(|line| line.split(' ').nth(4)).filter(|field| *field != "/").map(|field| PathBuf::from(plain(field))).collect()
}

/// Whether this machine can hold a reader at all.
#[cfg(test)]
pub(crate) fn holds_readers() -> bool {
    #[cfg(target_os = "linux")]
    return crate::integration_egress::linux::abi() >= 1;
    #[cfg(target_os = "macos")]
    return crate::integrations::can_confine();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    return false;
}

#[cfg(all(test, unix))]
mod tests;
