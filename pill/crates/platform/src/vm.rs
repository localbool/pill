//! Isolated VMs: the microVMs a node boots for isolated threads.
//!
//! - macOS: libkrun (Apple silicon) or Virtualization.framework; Linux:
//!   libkrun or cloud-hypervisor on KVM (the node's `vm/` drivers, which
//!   probe the machine and say what is missing in its `VmReport`).
//! - Windows (internal pre-release): libkrun on the Windows Hypervisor
//!   Platform (`pill-vm-krun`), x86_64 only, its monitor confined in an
//!   AppContainer or not run at all (its probe says so). The ceiling is that a
//!   VM can be run here; whether threads get one is the node's to say, and on
//!   Windows it does not give them any yet (its `vm` module).

use crate::PlatformCapability;

/// A microVM driver.
pub trait VmBackend {
    /// This backend's capability on this machine (held under
    /// [`capability()`]): a missing hypervisor, helper or guest image says
    /// so here, with the reason.
    fn capability(&self) -> PlatformCapability;

    /// The driver's short name (`krun`, `vz`, `ch`).
    fn name(&self) -> &'static str;
}

/// This build's ceiling for Isolated VMs on this OS. A driver's probe
/// narrows it on a machine without a hypervisor.
pub fn capability() -> PlatformCapability {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        PlatformCapability::Available
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        PlatformCapability::Available
    }
    #[cfg(all(windows, not(target_arch = "x86_64")))]
    {
        PlatformCapability::UnsupportedOnThisArchitecture {
            arch: Some(std::env::consts::ARCH.into()),
            reason: Some("Isolated VMs on Windows are built for x86_64 only".into()),
        }
    }
    #[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
    {
        crate::not_on_this_unix("Isolated VMs")
    }
    #[cfg(not(any(unix, windows)))]
    {
        PlatformCapability::unavailable("Isolated VMs are built for Unix and Windows only")
    }
}
