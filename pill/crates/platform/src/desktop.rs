//! The signed-in desktop computer use drives: whether there is one this
//! process can see and act on, and what the OS must grant first.
//!
//! - macOS: the console user's session, with Accessibility and Screen
//!   Recording granted; Linux: X11, or Wayland through the desktop portal.
//! - Windows (Phase 2, not yet behind this contract): the process's
//!   session id, a visible interactive window station (never session 0 or
//!   a service), and the same integrity level as the windows it drives (the
//!   node's `cua/os_permissions/windows.rs`).

use crate::PlatformCapability;

/// A desktop this process may drive.
pub trait DesktopSession {
    /// This backend's capability (held under [`capability()`]);
    /// [`PlatformCapability::RequiresInteractiveSession`] with no desktop.
    fn capability(&self) -> PlatformCapability;

    /// The OS's id of the session this process runs in, where it has one.
    fn session_id(&self) -> Option<u32>;

    /// A person's desktop is shown in it (not a service's, not headless).
    fn is_interactive(&self) -> bool;
}

/// This build's ceiling for driving the desktop on this OS.
pub fn capability() -> PlatformCapability {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        PlatformCapability::Available
    }
    #[cfg(windows)]
    {
        crate::not_yet_on_windows("computer use's desktop session", "Phase 2")
    }
    #[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
    {
        crate::not_on_this_unix("computer use")
    }
    #[cfg(not(any(unix, windows)))]
    {
        PlatformCapability::unavailable("computer use is built for Unix and Windows only")
    }
}
