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

use std::ffi::{c_char, c_int, c_void, CStr};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use super::mac_rules::{self, Accessibility, MacVersion};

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

// libSystem, which every program has.
unsafe extern "C" {
    fn sysctlbyname(name: *const c_char, old: *mut c_void, old_len: *mut usize, new: *mut c_void, new_len: usize) -> c_int;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

/// `dlfcn.h`'s `RTLD_DEFAULT`: every image this process has loaded.
const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;

/// This Mac's version, read once (`kern.osproductversion`). None where it
/// cannot be read: the older rules then.
pub fn version() -> Option<MacVersion> {
    static VERSION: OnceLock<Option<MacVersion>> = OnceLock::new();
    *VERSION.get_or_init(|| {
        let mut text = [0u8; 32];
        let mut len = text.len();
        // SAFETY: a NUL-ended name, and a buffer with its own length, which
        // the call never writes past.
        let read = unsafe { sysctlbyname(c"kern.osproductversion".as_ptr(), text.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) };
        if read != 0 {
            return None;
        }
        MacVersion::parse(CStr::from_bytes_until_nul(&text).ok()?.to_str().ok()?)
    })
}

/// A string constant of the system's by its symbol, looked up as it runs:
/// Pill runs from macOS 11, and is built with SDKs that do not have the
/// newest ones. None where this macOS does not either.
fn string_constant(symbol: &CStr) -> Option<CFStringRef> {
    // SAFETY: a NUL-ended name. What comes back is the address of the
    // `CFStringRef` global, not the string: both are checked before use, and
    // a constant of the system's lives as long as the process.
    unsafe {
        let global = dlsym(RTLD_DEFAULT, symbol.as_ptr()).cast::<CFStringRef>();
        if global.is_null() {
            return None;
        }
        let string = *global;
        (!string.is_null()).then_some(string)
    }
}

/// The two constants the question for every app is asked with (macOS 27.3
/// and later): the option's name, and its value. None where either is
/// missing.
fn all_apps_question() -> Option<(CFStringRef, CFStringRef)> {
    Some((string_constant(c"kAXTrustedCheckOptionTargetBundleIdentifier")?, string_constant(c"kAXTrustedCheckTargetAllApplications")?))
}

/// Says in the log, once, that this macOS should have that question and
/// does not. For the node's own process: the fresh one that looks
/// (`pill-node cua-permissions`) has no log.
pub fn warn_without_all_apps_question() {
    static SAID: std::sync::Once = std::sync::Once::new();
    if mac_rules::question_missing(version(), all_apps_question().is_some()) {
        SAID.call_once(|| {
            let macos = version().map(|version| version.to_string()).unwrap_or_default();
            tracing::warn!(macos, "computer use: this macOS does not have the question whether Accessibility holds for every app; one allowed for some apps alone reads as granted");
        });
    }
}

/// Whether Accessibility holds for every app (macOS 27.3 and later). None
/// where macOS has no such question. Never asks the person.
fn accessibility_for_all_apps() -> Option<bool> {
    let (target, all_apps) = all_apps_question()?;
    // SAFETY: a dictionary of two CF string keys, a CF boolean and a CF
    // string, all the system's own constants, released after the call.
    unsafe {
        let keys = [target, kAXTrustedCheckOptionPrompt];
        let values = [all_apps, kCFBooleanFalse];
        let options = CFDictionaryCreate(std::ptr::null(), keys.as_ptr(), values.as_ptr(), 2, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
        if options.is_null() {
            // It could not be asked: not granted, rather than the old
            // question's yes for a single app.
            return Some(false);
        }
        let trusted = AXIsProcessTrustedWithOptions(options) != 0;
        CFRelease(options);
        Some(trusted)
    }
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

/// How Accessibility (clicking, typing, reading windows) stands for this
/// process: for every app, for some alone, or not. Never asks.
pub fn accessibility() -> Accessibility {
    // SAFETY: no arguments; reads this process's grant.
    let trusted = unsafe { AXIsProcessTrusted() != 0 };
    mac_rules::accessibility_of(trusted, accessibility_for_all_apps())
}

/// Raises macOS's own Accessibility question (its dialog points to System
/// Settings) when it is not granted. From 27.3 macOS shows nothing: it puts
/// the app in the list behind the + of its page. How it stands now.
pub fn request_accessibility() -> Accessibility {
    // SAFETY: a dictionary of one CF key and one CF boolean, both the
    // system's own constants, released after the call.
    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt as CFTypeRef];
        let values = [kCFBooleanTrue];
        let options = CFDictionaryCreate(std::ptr::null(), keys.as_ptr(), values.as_ptr(), 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
        if !options.is_null() {
            AXIsProcessTrustedWithOptions(options);
            CFRelease(options);
        }
    }
    accessibility()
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

/// Opens one permission's pane of System Settings.
pub fn open_settings(permission: &str) -> Result<(), String> {
    let url = mac_rules::settings_url(permission, version()).ok_or_else(|| format!("macOS has no settings pane for `{permission}`"))?;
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

/// The app a program is in, and the name System Settings lists it under:
/// plain file reads, shared with every system ([`crate::cua::discover`]).
pub use crate::cua::discover::{app_of, host_app_name, plist_string};

#[cfg(test)]
mod tests {
    use super::*;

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
    fn automations_answers_are_read_as_they_are() {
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

    #[test]
    fn this_mac_says_its_version_and_only_a_new_one_has_the_new_question() {
        let version = version().expect("a Mac says its version");
        assert!(version.major >= 11, "{version}");
        assert_eq!(accessibility_for_all_apps().is_some(), version.overrides(), "{version}");
        assert!(string_constant(c"kPillNoSuchConstant").is_none());
        assert!(string_constant(c"kAXTrustedCheckOptionPrompt").is_some(), "one every macOS has is found the same way");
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
