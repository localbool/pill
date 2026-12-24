//! Windows: whether the node runs in a signed-in, interactive desktop (not
//! session 0, where services run with no screen; a session a person is
//! connected to, not a disconnected remote one; and the input desktop is
//! the person's own, not the lock screen's or a UAC prompt's), and whether
//! it runs at high integrity, so it may send input to apps that run as
//! administrator. Thin `extern "system"` calls to the system's own
//! libraries: no crate. Windows has no switch to grant either: no pane, no
//! question.

use super::{Asked, Facts, OsPermissionProbe, WindowsFacts};

type Bool = i32;
type Handle = *mut core::ffi::c_void;
type Psid = *mut core::ffi::c_void;

#[repr(C)]
#[derive(Default)]
struct UserObjectFlags {
    inherit: Bool,
    reserved: Bool,
    flags: u32,
}

/// `SID_AND_ATTRIBUTES`, the whole of a `TOKEN_MANDATORY_LABEL`.
#[repr(C)]
struct SidAndAttributes {
    sid: Psid,
    attributes: u32,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetCurrentProcess() -> Handle;
    fn GetCurrentProcessId() -> u32;
    fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> Bool;
    fn CloseHandle(handle: Handle) -> Bool;
    fn GetLastError() -> u32;
}

#[link(name = "user32")]
unsafe extern "system" {
    fn GetProcessWindowStation() -> Handle;
    fn GetUserObjectInformationW(object: Handle, index: i32, info: *mut core::ffi::c_void, length: u32, needed: *mut u32) -> Bool;
    fn OpenInputDesktop(flags: u32, inherit: Bool, access: u32) -> Handle;
    fn CloseDesktop(desktop: Handle) -> Bool;
}

#[link(name = "advapi32")]
unsafe extern "system" {
    fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> Bool;
    fn GetTokenInformation(token: Handle, class: i32, info: *mut core::ffi::c_void, length: u32, returned: *mut u32) -> Bool;
    fn IsValidSid(sid: Psid) -> Bool;
    fn GetSidSubAuthorityCount(sid: Psid) -> *mut u8;
    fn GetSidSubAuthority(sid: Psid, index: u32) -> *mut u32;
}

#[link(name = "wtsapi32")]
unsafe extern "system" {
    fn WTSQuerySessionInformationW(server: Handle, session: u32, class: i32, buffer: *mut *mut u16, returned: *mut u32) -> Bool;
    fn WTSFreeMemory(memory: *mut core::ffi::c_void);
}

const UOI_FLAGS: i32 = 1;
const UOI_NAME: i32 = 2;
const WSF_VISIBLE: u32 = 1;
const TOKEN_QUERY: u32 = 0x0008;
const TOKEN_ELEVATION: i32 = 20;
const TOKEN_INTEGRITY_LEVEL: i32 = 25;
/// `SECURITY_MANDATORY_HIGH_RID`: an elevated administrator's (and SYSTEM's,
/// `0x4000`, above it).
const HIGH_RID: u32 = 0x3000;
/// `WTS_CURRENT_SERVER_HANDLE`: this machine.
const THIS_SERVER: Handle = std::ptr::null_mut();
/// `WTSConnectState`, and its `WTSActive`.
const WTS_CONNECT_STATE: i32 = 8;
const WTS_ACTIVE: i32 = 0;
const DESKTOP_READOBJECTS: u32 = 0x0001;
const ERROR_ACCESS_DENIED: u32 = 5;

/// Whether a session, its window station, its connection and the input
/// desktop make one a person sees and uses now. Any one that says no is
/// no: session 0 (services'), a hidden station, a remote session left
/// disconnected, or an input desktop that is not the person's own (the
/// lock screen, a UAC prompt, a screen saver). Yes only when every one
/// says yes; else not known.
pub fn interactive_of(session: Option<u32>, visible_station: Option<bool>, wts_active: Option<bool>, default_desktop: Option<bool>) -> Option<bool> {
    if session == Some(0) || [visible_station, wts_active, default_desktop].contains(&Some(false)) {
        return Some(false);
    }
    (session.is_some() && [visible_station, wts_active, default_desktop].iter().all(|signal| *signal == Some(true))).then_some(true)
}

/// Whether a mandatory label's last sub-authority (its RID) is high
/// integrity or above: what an elevated administrator's process runs at.
pub fn is_high_integrity(rid: u32) -> bool {
    rid >= HIGH_RID
}

/// Whether a desktop's name is the person's own (`Default`), not the
/// lock screen's or a secure prompt's (`Winlogon`), nor a screen saver's.
pub fn is_default_desktop(name: &str) -> bool {
    name.eq_ignore_ascii_case("Default")
}

fn session() -> Option<u32> {
    let mut session = 0u32;
    // SAFETY: this process's own id, and a u32 to write.
    (unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session) } != 0).then_some(session)
}

fn visible_station() -> Option<bool> {
    let mut flags = UserObjectFlags::default();
    let mut needed = 0u32;
    // SAFETY: this process's window station (not to be closed), and a
    // USEROBJECTFLAGS of the size said.
    unsafe {
        let station = GetProcessWindowStation();
        if station.is_null() {
            return None;
        }
        let ok = GetUserObjectInformationW(station, UOI_FLAGS, (&mut flags as *mut UserObjectFlags).cast(), std::mem::size_of::<UserObjectFlags>() as u32, &mut needed);
        (ok != 0).then_some(flags.flags & WSF_VISIBLE != 0)
    }
}

/// Whether `session` is one a person is connected to now (`WTSActive`):
/// a remote session left disconnected is not.
fn session_active(session: Option<u32>) -> Option<bool> {
    let session = session?;
    let mut buffer: *mut u16 = std::ptr::null_mut();
    let mut returned = 0u32;
    // SAFETY: this machine's own server, a session id, and a buffer the
    // call allocates; it holds a WTS_CONNECTSTATE_CLASS (an i32) when
    // `returned` says it is that big, and is freed once with WTSFreeMemory.
    unsafe {
        if WTSQuerySessionInformationW(THIS_SERVER, session, WTS_CONNECT_STATE, &mut buffer, &mut returned) == 0 || buffer.is_null() {
            return None;
        }
        let state = (returned as usize >= std::mem::size_of::<i32>()).then(|| std::ptr::read_unaligned(buffer.cast::<i32>()));
        WTSFreeMemory(buffer.cast());
        state.map(|state| state == WTS_ACTIVE)
    }
}

/// Whether the desktop that takes input now is the person's own
/// (`Default`). One this process may not open is the secure desktop (the
/// lock screen, a UAC prompt), which a medium-integrity process is refused:
/// not the person's.
fn default_input_desktop() -> Option<bool> {
    // SAFETY: a desktop handle opened to read its name, closed once; a
    // UTF-16 buffer of the size said, read up to the length returned.
    unsafe {
        let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desktop.is_null() {
            return (GetLastError() == ERROR_ACCESS_DENIED).then_some(false);
        }
        let mut name = [0u16; 64];
        let mut needed = 0u32;
        let ok = GetUserObjectInformationW(desktop, UOI_NAME, name.as_mut_ptr().cast(), std::mem::size_of_val(&name) as u32, &mut needed);
        CloseDesktop(desktop);
        if ok == 0 {
            return None;
        }
        let len = name.iter().position(|unit| *unit == 0).unwrap_or(name.len());
        Some(is_default_desktop(&String::from_utf16_lossy(&name[..len])))
    }
}

/// One class of this process's token, into a buffer of u64s (so what it
/// holds is aligned for its pointers).
fn token_info(class: i32) -> Option<Vec<u64>> {
    let mut token: Handle = std::ptr::null_mut();
    let mut returned = 0u32;
    // SAFETY: this process's token, opened to query, read into a buffer of
    // the size it asks for, and closed on every path after it opens.
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return None;
        }
        GetTokenInformation(token, class, std::ptr::null_mut(), 0, &mut returned);
        let mut buffer = vec![0u64; (returned as usize).div_ceil(8).max(1)];
        let ok = GetTokenInformation(token, class, buffer.as_mut_ptr().cast(), (buffer.len() * 8) as u32, &mut returned);
        CloseHandle(token);
        (ok != 0).then_some(buffer)
    }
}

/// This process's integrity: the RID of its token's mandatory label.
fn integrity_rid() -> Option<u32> {
    let label = token_info(TOKEN_INTEGRITY_LEVEL)?;
    // SAFETY: the buffer holds the TOKEN_MANDATORY_LABEL the call wrote;
    // its SID points inside the same buffer, alive here, and is checked
    // valid before its count is read (undefined for an invalid SID); the
    // last sub-authority is at count - 1, within the SID.
    unsafe {
        let sid = (*label.as_ptr().cast::<SidAndAttributes>()).sid;
        if sid.is_null() || IsValidSid(sid) == 0 {
            return None;
        }
        let count = *GetSidSubAuthorityCount(sid);
        if count == 0 {
            return None;
        }
        Some(*GetSidSubAuthority(sid, u32::from(count) - 1))
    }
}

/// Runs at high integrity (an elevated administrator, or SYSTEM): what it
/// takes to send input to an app that runs as administrator. The token's
/// elevation is asked only when its integrity cannot be read.
fn elevated() -> Option<bool> {
    if let Some(rid) = integrity_rid() {
        return Some(is_high_integrity(rid));
    }
    let elevation = token_info(TOKEN_ELEVATION)?;
    Some(elevation.first().is_some_and(|value| *value as u32 != 0))
}

pub struct WindowsProbe;

impl OsPermissionProbe for WindowsProbe {
    fn probe(&self, _: bool) -> Facts {
        let session = session();
        let interactive = interactive_of(session, visible_station(), session_active(session), default_input_desktop());
        Facts::Windows(WindowsFacts { interactive, elevated: elevated() })
    }

    fn open_settings(&self, permission: &str) -> Result<(), String> {
        Err(format!("Windows has no settings pane for `{permission}`"))
    }

    fn request(&self, permission: &str) -> Result<Asked, String> {
        Err(format!("Windows has no question to ask for `{permission}`"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_desktop_is_interactive_only_when_every_signal_says_so() {
        let yes = Some(true);
        assert_eq!(interactive_of(Some(1), yes, yes, yes), Some(true), "an active, unlocked desktop");
        assert_eq!(interactive_of(Some(0), yes, yes, yes), Some(false), "services' session");
        assert_eq!(interactive_of(Some(2), Some(false), yes, yes), Some(false), "a service's hidden station");
        assert_eq!(interactive_of(Some(3), yes, Some(false), yes), Some(false), "a remote session left disconnected");
        assert_eq!(interactive_of(Some(1), yes, yes, Some(false)), Some(false), "the lock screen or a UAC prompt");
        assert_eq!(interactive_of(Some(0), None, None, None), Some(false), "session 0 is enough to say no");
        assert_eq!(interactive_of(None, None, None, None), None);
        assert_eq!(interactive_of(Some(1), yes, None, yes), None, "a connection state not read");
        assert_eq!(interactive_of(None, yes, yes, yes), None, "a session not read");
        assert_eq!(interactive_of(Some(1), yes, yes, None), None, "an input desktop not read");
    }

    #[test]
    fn high_integrity_is_high_or_system() {
        assert!(!is_high_integrity(0x1000), "low");
        assert!(!is_high_integrity(0x2000), "medium: an administrator not elevated");
        assert!(!is_high_integrity(0x2100), "medium plus");
        assert!(is_high_integrity(0x3000), "high: elevated");
        assert!(is_high_integrity(0x4000), "system");
    }

    #[test]
    fn only_the_default_desktop_is_the_persons() {
        assert!(is_default_desktop("Default"));
        assert!(is_default_desktop("default"));
        assert!(!is_default_desktop("Winlogon"));
        assert!(!is_default_desktop("Screen-saver"));
        assert!(!is_default_desktop(""));
    }

    #[test]
    fn the_probe_runs() {
        let _ = WindowsProbe.probe(false);
    }

    /// Live, where no person's desktop is (an ssh session, a service) and
    /// the node is not an administrator (`PILL_CUA_LIVE_EXPECT=no-desktop`):
    /// medium integrity (UIPI keeps it from elevated apps), and the desktop
    /// row is NotFound, fail-closed.
    #[test]
    #[ignore = "live: on Windows, PILL_CUA_LIVE_EXPECT=no-desktop"]
    fn live_a_non_admin_with_no_desktop_is_refused() {
        if std::env::var("PILL_CUA_LIVE_EXPECT").as_deref() != Ok("no-desktop") {
            return;
        }
        let session = session();
        println!(
            "live: integrity {:#x?} · session {session:?} · visible station {:?} · WTS active {:?} · default input desktop {:?}",
            integrity_rid(),
            visible_station(),
            session_active(session),
            default_input_desktop()
        );
        assert_eq!(integrity_rid(), Some(0x2000), "medium integrity: not elevated");
        assert_eq!(elevated(), Some(false));
        let facts = WindowsProbe.probe(false);
        let Facts::Windows(win) = &facts else { panic!("{facts:?}") };
        assert_eq!(win.interactive, Some(false), "no desktop a person uses");
        let rows = super::super::shape(&facts, &super::super::ShapeContext::default());
        let state = |name: &str| rows.iter().find(|row| row.name == name).map(|row| row.state);
        use pill_proto::cua::{CuaPermissionState, permission};
        assert_eq!(state(permission::DESKTOP_SESSION), Some(CuaPermissionState::NotFound), "fail-closed");
        assert_eq!(state(permission::ADMIN_APPS), Some(CuaPermissionState::Denied));
        println!("live: rows {:?}", rows.iter().map(|row| (row.name.clone(), row.state)).collect::<Vec<_>>());
    }
}
