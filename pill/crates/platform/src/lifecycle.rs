//! The node's own lifecycle: one instance per user, and a self-update that
//! relaunches into the new version.
//!
//! - Unix: an exclusive lock on a private file, and the update's
//!   `fork`/`setsid` relaunch.
//! - Windows (Phase 6, not yet): the same std file lock, and a versioned
//!   folder relaunched through the watchdog (no in-place overwrite of a
//!   running binary, no `fork`).

use std::ffi::OsString;
use std::fs::File;
use std::io;
use std::path::Path;

use crate::PlatformCapability;

/// The node's single instance and relaunch.
pub trait LifecycleControl {
    /// This backend's capability (held under [`capability()`]).
    fn capability(&self) -> PlatformCapability;

    /// Takes the instance lock at `path` (a private file): `Ok(None)` when
    /// another instance holds it. The lock lasts while the file is open.
    fn acquire_instance(&self, path: &Path) -> io::Result<Option<File>>;

    /// Starts `program` with `args`, detached from this process, so it
    /// outlives this one's exit.
    fn relaunch(&self, program: &Path, args: &[OsString]) -> io::Result<()>;
}

/// This build's ceiling for the node's lifecycle on this OS.
pub fn capability() -> PlatformCapability {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        PlatformCapability::Available
    }
    #[cfg(windows)]
    {
        crate::not_yet_on_windows("self-update relaunch", "Phase 6")
    }
    #[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
    {
        crate::not_on_this_unix("self-update relaunch")
    }
    #[cfg(not(any(unix, windows)))]
    {
        PlatformCapability::unavailable("self-update is built for Unix and Windows only")
    }
}
