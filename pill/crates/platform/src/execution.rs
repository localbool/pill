//! Finding and launching programs as a person's own shell would: the
//! search path, the home folder, and how a name becomes a program to run.
//!
//! - Unix: `PATH` (with the login shell's additions), `$HOME`.
//! - Windows (not yet built; a later Phase 1 wave): the user's and the machine's
//!   `PATH` from the registry, `PATHEXT`, and npm's `.cmd` shims run as the
//!   `node.exe` they wrap (never through `cmd.exe`'s argument parsing), as
//!   the harness's `process::windows` already does.

use std::ffi::OsStr;
use std::io;
use std::path::PathBuf;

use crate::process::LaunchSpec;
use crate::PlatformCapability;

/// How programs are found and launched.
pub trait ExecutionEnvironment {
    /// This backend's capability (held under [`capability()`]).
    fn capability(&self) -> PlatformCapability;

    /// The person's home folder.
    fn home_dir(&self) -> Option<PathBuf>;

    /// Where programs are looked for, in order.
    fn search_path(&self) -> Vec<PathBuf>;

    /// The program `name` resolves to, if any.
    fn resolve(&self, name: &OsStr) -> Option<PathBuf>;

    /// What launches `name`: resolved, with a shim unwrapped (an npm `.cmd`
    /// becomes `node.exe` and its script as the first argument), and the
    /// caller's arguments still to add ([`LaunchSpec::args`]).
    fn launch(&self, name: &OsStr) -> io::Result<LaunchSpec>;
}

/// This build's ceiling for launching programs on this OS.
pub fn capability() -> PlatformCapability {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        PlatformCapability::Available
    }
    #[cfg(windows)]
    {
        crate::not_yet_on_windows("the node's program launcher", "a later Phase 1 wave")
    }
    #[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
    {
        crate::not_on_this_unix("the program launcher")
    }
    #[cfg(not(any(unix, windows)))]
    {
        PlatformCapability::unavailable("the program launcher is built for Unix and Windows only")
    }
}
