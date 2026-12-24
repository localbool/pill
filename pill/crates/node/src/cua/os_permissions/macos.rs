//! macOS privacy (TCC) checks for computer use, through the system's own
//! frameworks: thin `extern "C"` calls, no crate. Every check here reads
//! and never asks, except the `request_*` calls, which raise the system's
//! own question and are made only when the member presses for it.
//!
//! macOS answers for the responsible process: the app this process runs
//! in (`Pill.app`, `PillNode.app`), or the terminal for a node run by hand.
//!
//! Only `std` is used.

#![allow(non_upper_case_globals, dead_code)]

use std::ffi::c_void;
use std::path::{Path, PathBuf};

type Boolean = u8;
type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type CFDictionaryRef = *const c_void;
type CFIndex = isize;
type OSErr = i16;
type OSStatus = i32;
type DescType = u32;

/// `CFDictionaryKeyCallBacks` / `CFDictionaryValueCallBacks`: only their
/// address is passed.
#[repr(C)]
struct Opaque {
    _private: [u8; 0],
}

/// `AEDataModel.h` lays it out under `#pragma pack(push, 2)`: 12 bytes,
/// the handle at offset 4.
#[repr(C, packed(2))]
struct AEDesc {
    descriptor_type: DescType,
    data_handle: *mut c_void,
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFBooleanTrue: CFTypeRef;
    static kCFBooleanFalse: CFTypeRef;
    static kCFTypeDictionaryKeyCallBacks: Opaque;
    static kCFTypeDictionaryValueCallBacks: Opaque;
    fn CFDictionaryCreate(allocator: CFTypeRef, keys: *const CFTypeRef, values: *const CFTypeRef, count: CFIndex, key_callbacks: *const Opaque, value_callbacks: *const Opaque) -> CFDictionaryRef;
    fn CFRelease(cf: CFTypeRef);
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    static kAXTrustedCheckOptionPrompt: CFStringRef;
    fn AXIsProcessTrusted() -> Boolean;
    fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> Boolean;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

#[link(name = "CoreServices", kind = "framework")]
unsafe extern "C" {
    fn AECreateDesc(type_code: DescType, data: *const c_void, size: isize, result: *mut AEDesc) -> OSErr;
    fn AEDisposeDesc(desc: *mut AEDesc) -> OSErr;
    fn AEDeterminePermissionToAutomateTarget(target: *const AEDesc, event_class: u32, event_id: u32, ask_user_if_needed: Boolean) -> OSStatus;
}

/// `typeApplicationBundleID`: `'bund'`.
const TYPE_BUNDLE_ID: DescType = u32::from_be_bytes(*b"bund");
/// `typeWildCard`: `'****'`, any event of the target.
const TYPE_WILDCARD: u32 = u32::from_be_bytes(*b"****");
const ERR_AE_EVENT_NOT_PERMITTED: OSStatus = -1743;
const ERR_AE_WOULD_REQUIRE_CONSENT: OSStatus = -1744;
const PROC_NOT_FOUND: OSStatus = -600;

/// The app Automation is asked for: System Events, which the driver uses
/// to switch apps and read menus.
pub const AUTOMATION_TARGET: &str = "com.apple.systemevents";

/// Whether this process may use Accessibility (clicking, typing, reading
/// windows). Never asks.
pub fn accessibility() -> bool {
    // SAFETY: no arguments; reads this process's grant.
    unsafe { AXIsProcessTrusted() != 0 }
}

/// Raises macOS's own Accessibility question (its dialog points to System
/// Settings) when it is not granted. Whether it is granted now.
pub fn request_accessibility() -> bool {
    // SAFETY: a dictionary of one CF key and one CF boolean, both the
    // system's own constants, released after the call.
    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt as CFTypeRef];
        let values = [kCFBooleanTrue];
        let options = CFDictionaryCreate(std::ptr::null(), keys.as_ptr(), values.as_ptr(), 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
        if options.is_null() {
            return AXIsProcessTrusted() != 0;
        }
        let trusted = AXIsProcessTrustedWithOptions(options) != 0;
        CFRelease(options);
        trusted
    }
}

/// Whether this process may see the screen. Never asks. macOS reads a
/// process's Screen Recording grant once, as it starts, so a grant given
/// later is seen only by a process started after it: ask a fresh process
/// (`pill-node cua-permissions`) for the answer as it is now.
pub fn screen_recording() -> bool {
    // SAFETY: no arguments.
    unsafe { CGPreflightScreenCaptureAccess() }
}

/// Raises macOS's own Screen Recording question (once: after that it
/// points to System Settings). Whether it is granted now.
pub fn request_screen_recording() -> bool {
    // SAFETY: no arguments.
    unsafe { CGRequestScreenCaptureAccess() }
}

/// How Automation of an app stands for this process.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Automation {
    Granted,
    /// The person said no: macOS does not ask again.
    Denied,
    /// macOS has not asked yet.
    NotAsked,
    /// The app is not running, so macOS cannot say.
    NotRunning,
    /// Anything else macOS answered.
    Unknown(i32),
}

impl Automation {
    fn of(status: OSStatus) -> Automation {
        match status {
            0 => Automation::Granted,
            ERR_AE_EVENT_NOT_PERMITTED => Automation::Denied,
            ERR_AE_WOULD_REQUIRE_CONSENT => Automation::NotAsked,
            PROC_NOT_FOUND => Automation::NotRunning,
            other => Automation::Unknown(other),
        }
    }
}

/// Whether this process may send Apple Events to the app `bundle_id`.
/// `ask`: raise macOS's question when it has not asked yet; that call waits
/// until the person answers, so never make it on a thread that must not
/// block. The app must be running for macOS to say.
pub fn automation(bundle_id: &str, ask: bool) -> Automation {
    let mut target = AEDesc { descriptor_type: 0, data_handle: std::ptr::null_mut() };
    // SAFETY: the bundle id's bytes outlive `AECreateDesc`, which copies
    // them; the descriptor is disposed of after the one call that reads it.
    unsafe {
        if AECreateDesc(TYPE_BUNDLE_ID, bundle_id.as_ptr().cast(), bundle_id.len() as isize, &mut target) != 0 {
            return Automation::Unknown(-1);
        }
        let status = AEDeterminePermissionToAutomateTarget(&target, TYPE_WILDCARD, TYPE_WILDCARD, Boolean::from(ask));
        AEDisposeDesc(&mut target);
        Automation::of(status)
    }
}

/// Starts the app `bundle_id` in the background, hidden, so macOS can say
/// whether it may be automated. System Events is a faceless system app
/// that quits by itself when idle. Through LaunchServices (`open`): it is
/// another app, never a program of pill.dev's.
pub fn launch_hidden(bundle_id: &str) -> bool {
    std::process::Command::new("/usr/bin/open")
        .args(["-g", "-j", "-b", bundle_id])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// Files macOS keeps from apps without Full Disk Access: read (opened, or
/// listed) to see whether this process has it. Nothing is ever made or
/// changed. Never another app's container: reading one can raise macOS's
/// own "access data from other apps" question. With no home (`None`, or
/// empty), only the system-wide file: never a path read against the
/// working folder.
pub fn protected_paths(home: Option<&Path>) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(home) = home.filter(|home| !home.as_os_str().is_empty() && home.is_absolute()) {
        paths.push(home.join("Library/Application Support/com.apple.TCC/TCC.db"));
        paths.push(home.join("Library/Safari"));
    }
    paths.push(PathBuf::from("/Library/Application Support/com.apple.TCC/TCC.db"));
    paths
}

/// Whether this process has Full Disk Access: the first protected file
/// there is opened read-only (a folder: listed). Some(false) when macOS
/// refuses it, None when none of them is there to try.
///
/// Read off the caller's thread and waited on at most [`FDA_WAIT`]
/// ([`crate::fs_probe`]): a read macOS holds is `None` (not known), never
/// waited out.
pub fn full_disk_access(home: Option<&Path>) -> Option<bool> {
    let paths = protected_paths(home);
    let key = paths.first().cloned().unwrap_or_default();
    match crate::fs_probe::probe_bounded(&key, FDA_WAIT, move || full_disk_access_of(&paths)) {
        Ok(found) => found,
        Err(held) => {
            tracing::warn!(error = %held, "whether this process has Full Disk Access did not answer in time");
            None
        }
    }
}

/// How long [`full_disk_access`] waits on its read.
pub const FDA_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// [`full_disk_access`], on the caller's thread.
fn full_disk_access_of(paths: &[PathBuf]) -> Option<bool> {
    for path in paths {
        let tried = if path.is_dir() { std::fs::read_dir(path).map(|_| ()) } else { std::fs::File::open(path).map(|_| ()) };
        match tried {
            Ok(()) => return Some(true),
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied || err.raw_os_error() == Some(1) => return Some(false),
            Err(_) => continue,
        }
    }
    None
}

/// The pane of System Settings for one permission.
pub fn settings_url(permission: &str) -> Option<&'static str> {
    Some(match permission {
        "accessibility" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        "screen_recording" => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        "automation" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
        "full_disk_access" => "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
        _ => return None,
    })
}

/// Opens one permission's pane of System Settings.
pub fn open_settings(permission: &str) -> Result<(), String> {
    let url = settings_url(permission).ok_or_else(|| format!("macOS has no settings pane for `{permission}`"))?;
    let status = std::process::Command::new("/usr/bin/open")
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|err| format!("System Settings did not open: {err}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("System Settings did not open".into())
    }
}

/// A value of an app's `Info.plist` (its XML form): the `<string>` right
/// after `<key>{key}</key>`, nothing between.
pub fn plist_string(text: &str, key: &str) -> Option<String> {
    let tag = format!("<key>{key}</key>");
    let at = text.find(&tag)?;
    let rest = text[at + tag.len()..].trim_start().strip_prefix("<string>")?;
    let value = rest[..rest.find("</string>")?].trim();
    (!value.is_empty()).then(|| value.replace("&amp;", "&"))
}

/// The `.app` a program is inside, if any.
pub fn app_of(exe: &Path) -> Option<PathBuf> {
    exe.ancestors().find(|dir| dir.extension().is_some_and(|ext| ext == "app")).map(Path::to_path_buf)
}

/// The name System Settings lists the app `exe` runs in under: its
/// `CFBundleName` (`Pill`, `Pill Node`), else its `CFBundleDisplayName`,
/// else the app's own name. The display name comes second: `PillNode.app`'s
/// is its file name, which macOS needs to show its localized one. None for a
/// program in no app: the node names it by its terminal or itself
/// (`host_name`).
pub fn host_app_name(exe: &Path) -> Option<String> {
    let app = app_of(exe)?;
    let plist = std::fs::read_to_string(app.join("Contents").join("Info.plist")).unwrap_or_default();
    plist_string(&plist, "CFBundleName")
        .or_else(|| plist_string(&plist, "CFBundleDisplayName"))
        .or_else(|| app.file_stem().map(|stem| stem.to_string_lossy().into_owned()).filter(|stem| !stem.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plist_value_is_its_keys_own_string() {
        let plist = "<dict><key>CFBundleName</key>\n  <string>Pill Node</string><key>CFBundleIdentifier</key><string>dev.pill.node</string></dict>";
        assert_eq!(plist_string(plist, "CFBundleName").as_deref(), Some("Pill Node"));
        assert_eq!(plist_string(plist, "CFBundleIdentifier").as_deref(), Some("dev.pill.node"));
        assert_eq!(plist_string(plist, "CFBundleDisplayName"), None);
        assert_eq!(plist_string("<key>CFBundleName</key><true/><string>x</string>", "CFBundleName"), None, "only the key's own value");
    }

    #[test]
    fn an_app_is_named_as_system_settings_lists_it() {
        let root = std::env::temp_dir().join(format!("pill-host-name-{}", std::process::id()));
        let contents = root.join("PillNode.app/Contents");
        std::fs::create_dir_all(contents.join("MacOS")).unwrap();
        let in_app = contents.join("MacOS/pill-node");
        let shipped = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../packaging/macos-node/Info.plist")).unwrap();
        std::fs::write(contents.join("Info.plist"), shipped).unwrap();
        assert_eq!(host_app_name(&in_app).as_deref(), Some("Pill Node"));
        std::fs::write(contents.join("Info.plist"), "<dict><key>CFBundleDisplayName</key><string>Pill</string></dict>").unwrap();
        assert_eq!(host_app_name(&in_app).as_deref(), Some("Pill"), "no bundle name: the display name");
        std::fs::remove_file(contents.join("Info.plist")).unwrap();
        assert_eq!(host_app_name(&in_app).as_deref(), Some("PillNode"), "an app with no plist: its own name");
        let _ = std::fs::remove_dir_all(&root);
        assert_eq!(host_app_name(Path::new("/Users/someone/.pill/bin/pill-node")), None, "a program in no app is named by the node");
    }

    #[test]
    fn each_pane_is_its_own() {
        assert!(settings_url("screen_recording").unwrap().ends_with("Privacy_ScreenCapture"));
        assert!(settings_url("full_disk_access").unwrap().ends_with("Privacy_AllFiles"));
        assert_eq!(settings_url("desktop_session"), None);
        assert_eq!(Automation::of(-1744), Automation::NotAsked);
        assert_eq!(Automation::of(-600), Automation::NotRunning);
        assert_eq!(std::mem::size_of::<AEDesc>(), 12, "AEDataModel.h's packing");
    }

    #[test]
    fn full_disk_access_reads_no_other_apps_data_and_nothing_without_a_home() {
        let home = Path::new("/Users/someone");
        let paths = protected_paths(Some(home));
        assert!(paths.iter().all(|path| !path.to_string_lossy().contains("Containers")), "{paths:?}");
        assert_eq!(paths.first(), Some(&home.join("Library/Application Support/com.apple.TCC/TCC.db")));
        for none in [None, Some(Path::new("")), Some(Path::new("relative/home"))] {
            assert_eq!(protected_paths(none), [PathBuf::from("/Library/Application Support/com.apple.TCC/TCC.db")], "{none:?}");
        }
    }

    /// Reads, never asks: safe on any Mac, prompted or not.
    #[test]
    fn the_read_only_checks_answer_without_asking() {
        let _ = accessibility();
        let _ = screen_recording();
        let _ = automation(AUTOMATION_TARGET, false);
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let _ = full_disk_access(home.as_deref());
    }
}
