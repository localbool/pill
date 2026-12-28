//! The global quick-capture shortcut (off until the person turns it on in
//! Settings → General → This device). Two halves:
//!
//! - Pure: an accelerator read, put in one canonical form
//!   (`CommandOrControl+Shift+P`, `Alt+Space`, `Ctrl+Alt+K`), checked
//!   (at least one of Command/Control/Alt/Super and one key, or a bare
//!   function key) and held up against what the system keeps for itself
//!   (`⌘Space` is Spotlight, `Alt+Tab` the window switcher).
//! - The system's: a shortcut registered for the whole desktop.
//!   - macOS: Carbon's `RegisterEventHotKey` (no extra crate, no
//!     Accessibility prompt), on the main thread; a shortcut another app
//!     holds is `eventHotKeyExistsErr` and said as a conflict.
//!   - Linux on X11: `XGrabKey` on the root window over a display of its
//!     own (libX11 loaded at run time, so nothing is linked), on a thread of
//!     its own, with the Caps Lock and Num Lock variants; one another client
//!     holds is `BadAccess`, said as a conflict.
//!   - Wayland and Windows: said honestly as unsupported; nothing is faked.

use serde::{Deserialize, Serialize};

use crate::i18n::{DesktopLocale, T};

/// What the shortcut does when pressed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    /// The Menu Bar popover, its composer focused.
    #[default]
    QuickCapture,
    /// The main window, to the front.
    Summon,
}

/// The system the shell runs on, for what a modifier means and what is reserved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    MacOs,
    Linux,
    Windows,
}

impl Platform {
    pub fn current() -> Platform {
        if cfg!(target_os = "macos") {
            Platform::MacOs
        } else if cfg!(windows) {
            Platform::Windows
        } else {
            Platform::Linux
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Platform::MacOs => "macos",
            Platform::Linux => "linux",
            Platform::Windows => "windows",
        }
    }
}

/// The modifiers as written: `CommandOrControl` is Command on macOS and
/// Control elsewhere; `Super` is Command on macOS and the logo key elsewhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Mods {
    pub cmd_or_ctrl: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub sup: bool,
}

/// The one key that is not a modifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Letter(char),
    Digit(char),
    F(u8),
    Space,
    Tab,
    Delete,
    Up,
    Down,
    Left,
    Right,
    Minus,
    Equal,
    Comma,
    Period,
    Slash,
    Semicolon,
    Quote,
    BracketLeft,
    BracketRight,
    Backslash,
    Backquote,
}

const NAMED: [(Key, &str); 17] = [
    (Key::Space, "Space"),
    (Key::Tab, "Tab"),
    (Key::Delete, "Delete"),
    (Key::Up, "Up"),
    (Key::Down, "Down"),
    (Key::Left, "Left"),
    (Key::Right, "Right"),
    (Key::Minus, "Minus"),
    (Key::Equal, "Equal"),
    (Key::Comma, "Comma"),
    (Key::Period, "Period"),
    (Key::Slash, "Slash"),
    (Key::Semicolon, "Semicolon"),
    (Key::Quote, "Quote"),
    (Key::BracketLeft, "BracketLeft"),
    (Key::BracketRight, "BracketRight"),
    (Key::Backslash, "Backslash"),
];

impl Key {
    fn name(self) -> String {
        match self {
            Key::Letter(c) | Key::Digit(c) => c.to_string(),
            Key::F(n) => format!("F{n}"),
            Key::Backquote => "Backquote".into(),
            other => NAMED.iter().find(|(k, _)| *k == other).map(|(_, n)| (*n).to_owned()).unwrap_or_default(),
        }
    }

    fn read(part: &str) -> Option<Key> {
        let lower = part.to_ascii_lowercase();
        let mut chars = part.chars();
        if let (Some(c), None) = (chars.next(), chars.next()) {
            if c.is_ascii_alphabetic() {
                return Some(Key::Letter(c.to_ascii_uppercase()));
            }
            if c.is_ascii_digit() {
                return Some(Key::Digit(c));
            }
            return match c {
                '-' => Some(Key::Minus),
                '=' => Some(Key::Equal),
                ',' => Some(Key::Comma),
                '.' => Some(Key::Period),
                '/' => Some(Key::Slash),
                ';' => Some(Key::Semicolon),
                '\'' => Some(Key::Quote),
                '[' => Some(Key::BracketLeft),
                ']' => Some(Key::BracketRight),
                '\\' => Some(Key::Backslash),
                '`' => Some(Key::Backquote),
                _ => None,
            };
        }
        if let Some(n) = lower.strip_prefix('f').and_then(|n| n.parse::<u8>().ok()) {
            return (1..=12).contains(&n).then_some(Key::F(n));
        }
        match lower.as_str() {
            "spacebar" => return Some(Key::Space),
            "arrowup" => return Some(Key::Up),
            "arrowdown" => return Some(Key::Down),
            "arrowleft" => return Some(Key::Left),
            "arrowright" => return Some(Key::Right),
            "backquote" | "grave" => return Some(Key::Backquote),
            _ => {}
        }
        NAMED.iter().find(|(_, n)| n.eq_ignore_ascii_case(part)).map(|(k, _)| *k)
    }
}

/// A shortcut: its modifiers and its one key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Accelerator {
    pub mods: Mods,
    pub key: Key,
}

impl Accelerator {
    /// The one way it is written: the modifiers in a fixed order, then the key.
    pub fn canonical(&self) -> String {
        let m = self.mods;
        let mut parts: Vec<String> = Vec::new();
        for (on, name) in [(m.cmd_or_ctrl, "CommandOrControl"), (m.ctrl, "Ctrl"), (m.alt, "Alt"), (m.shift, "Shift"), (m.sup, "Super")] {
            if on {
                parts.push(name.to_owned());
            }
        }
        parts.push(self.key.name());
        parts.join("+")
    }

    /// The modifiers as the system has them: Command, Control, Alt/Option,
    /// Shift. On macOS `CommandOrControl` and `Super` are Command; elsewhere
    /// `CommandOrControl` is Control and `Super` the logo key (kept as `cmd`).
    pub fn effective(&self, platform: Platform) -> Effective {
        let m = self.mods;
        match platform {
            Platform::MacOs => Effective { cmd: m.cmd_or_ctrl || m.sup, ctrl: m.ctrl, alt: m.alt, shift: m.shift },
            _ => Effective { cmd: m.sup, ctrl: m.cmd_or_ctrl || m.ctrl, alt: m.alt, shift: m.shift },
        }
    }
}

/// The modifiers as the system has them (`cmd`: Command on macOS, the logo key elsewhere).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Effective {
    pub cmd: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
}

/// Why an accelerator cannot be used, as the Settings row says it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum Problem {
    /// Nothing written.
    Empty,
    /// Not read: a part that names no modifier or key we take, two keys, or longer than any shortcut.
    Invalid { part: String },
    /// Modifiers alone.
    NoKey,
    /// A key with no Command, Control, Alt or Super (only F1–F12 may be bare).
    NeedsModifier,
    /// The system keeps it for itself.
    Reserved { owner: T },
}

/// The most characters an accelerator is read from.
pub const MOST: usize = 64;

/// Reads an accelerator, any modifier names and case, into its parts.
pub fn parse_accelerator(text: &str) -> Result<Accelerator, Problem> {
    let text = text.trim();
    if text.is_empty() {
        return Err(Problem::Empty);
    }
    if text.len() > MOST {
        return Err(Problem::Invalid { part: "too long".into() });
    }
    let mut mods = Mods::default();
    let mut key: Option<Key> = None;
    for raw in text.split('+') {
        let part = raw.trim();
        match part.to_ascii_lowercase().as_str() {
            "" => return Err(Problem::Invalid { part: "+".into() }),
            "commandorcontrol" | "cmdorctrl" | "commandorctrl" | "cmdorcontrol" | "cmd" | "command" => mods.cmd_or_ctrl = true,
            "ctrl" | "control" => mods.ctrl = true,
            "alt" | "option" | "opt" => mods.alt = true,
            "shift" => mods.shift = true,
            "super" | "meta" | "win" | "logo" => mods.sup = true,
            _ => match Key::read(part) {
                Some(k) if key.is_none() => key = Some(k),
                _ => return Err(Problem::Invalid { part: part.chars().take(16).collect() }),
            },
        }
    }
    let key = key.ok_or(Problem::NoKey)?;
    Ok(Accelerator { mods, key })
}

/// Reads and checks an accelerator for this system: a key and a modifier
/// other than Shift (or a bare F1–F12), and nothing the system keeps.
pub fn validate_accelerator(text: &str, platform: Platform) -> Result<Accelerator, Problem> {
    let acc = parse_accelerator(text)?;
    let e = acc.effective(platform);
    if !(e.cmd || e.ctrl || e.alt) && !matches!(acc.key, Key::F(_)) {
        return Err(Problem::NeedsModifier);
    }
    if let Some(owner) = check_os_reserved(&acc, platform) {
        return Err(Problem::Reserved { owner });
    }
    Ok(acc)
}

/// One shortcut the system keeps: Command, Control, Alt, Shift, the key, who has it (in English, as the page's own
/// lists name it: `desktopCompanion.ts`).
type Reserved = (bool, bool, bool, bool, Key, &'static str);

const MAC_RESERVED: [Reserved; 16] = [
    (true, false, false, false, Key::Space, "Spotlight"),
    (false, true, false, false, Key::Space, "Input Sources"),
    (true, true, false, false, Key::Space, "Emoji & Symbols"),
    (true, false, false, false, Key::Tab, "App Switcher"),
    (true, false, false, false, Key::Letter('Q'), "Quit"),
    (true, false, false, false, Key::Letter('H'), "Hide"),
    (true, false, false, false, Key::Letter('M'), "Minimize"),
    (true, false, false, false, Key::Letter('W'), "Close Window"),
    (true, false, false, false, Key::Letter('C'), "Copy"),
    (true, false, false, false, Key::Letter('V'), "Paste"),
    (true, false, false, false, Key::Letter('X'), "Cut"),
    (true, false, false, false, Key::Letter('Z'), "Undo"),
    (true, true, false, false, Key::Letter('Q'), "Lock Screen"),
    (true, false, false, true, Key::Digit('3'), "Screenshot"),
    (true, false, false, true, Key::Digit('4'), "Screenshot"),
    (true, false, false, true, Key::Digit('5'), "Screenshot"),
];

const OTHER_RESERVED: [Reserved; 7] = [
    (false, false, true, false, Key::Tab, "Window Switcher"),
    (false, false, true, false, Key::F(4), "Close Window"),
    (false, true, true, false, Key::Delete, "System"),
    (false, true, false, false, Key::Letter('C'), "Copy"),
    (false, true, false, false, Key::Letter('V'), "Paste"),
    (false, true, false, false, Key::Letter('X'), "Cut"),
    (false, true, false, false, Key::Letter('Z'), "Undo"),
];

/// Everyone the lists name, as each is said in the shell's language.
const OWNERS: [T; 16] = [
    T::Spotlight,
    T::InputSources,
    T::EmojiSymbols,
    T::AppSwitcher,
    T::WindowSwitcher,
    T::Quit,
    T::Hide,
    T::Minimize,
    T::CloseWindow,
    T::Copy,
    T::Paste,
    T::Cut,
    T::Undo,
    T::LockScreen,
    T::Screenshot,
    T::System,
];

/// The words for the one a list names in English: the system itself for a name with none, which the tests let no list have.
fn owner(name: &str) -> T {
    OWNERS.into_iter().find(|words| words.of(DesktopLocale::En) == name).unwrap_or(T::System)
}

/// Who has the shortcut on this system, when the system keeps it.
pub fn check_os_reserved(acc: &Accelerator, platform: Platform) -> Option<T> {
    let e = acc.effective(platform);
    let list: &[Reserved] = if platform == Platform::MacOs { &MAC_RESERVED } else { &OTHER_RESERVED };
    list.iter().find(|(cmd, ctrl, alt, shift, key, _)| e.cmd == *cmd && e.ctrl == *ctrl && e.alt == *alt && e.shift == *shift && acc.key == *key).map(|r| owner(r.5))
}

/// Why the system did not take a shortcut.
#[derive(Debug, Clone, PartialEq, Eq)]
// macOS always has a way (Carbon): `Unsupported` is the other systems'.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub enum RegisterError {
    /// Another app holds it.
    Conflict,
    /// This system has no way here: `wayland`, `windows`, `no_display`, `no_x11`.
    Unsupported(&'static str),
    /// Anything else, said once.
    Failed(String),
}

/// The reason said when macOS 15.0–15.1 refuses a shortcut with neither Command nor Control (Settings: `Requires ⌘ or ⌃`).
pub const MACOS_MODIFIER_REQUIRED: &str = "macos_modifier_required";

/// What a status `RegisterEventHotKey` answers with means (macOS): `eventHotKeyExistsErr` (-9878) is another app's;
/// `eventInternalErr` (-9868), which macOS 15.0–15.1 gives keys with neither Command nor Control (Option alone), is
/// `MACOS_MODIFIER_REQUIRED` only for such keys (`has_cmd_or_ctrl` false): with ⌘ or ⌃ held it is some other fault,
/// said as it is, as is anything else. Kept outside the macOS backend so it is tested everywhere.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub fn classify_macos_register_status(status: i32, has_cmd_or_ctrl: bool) -> RegisterError {
    match status {
        -9878 => RegisterError::Conflict,
        -9868 if !has_cmd_or_ctrl => RegisterError::Failed(MACOS_MODIFIER_REQUIRED.into()),
        _ => RegisterError::Failed(format!("RegisterEventHotKey {status}")),
    }
}

/// Whether this is a Wayland session (Linux): no X grab is global there, and no X11 system tray is shown.
#[cfg(target_os = "linux")]
pub(crate) fn is_wayland() -> bool {
    os::wayland()
}

/// Whether this system can take a global shortcut at all, before one is tried.
pub fn support() -> Result<(), &'static str> {
    os::support()
}

/// A shortcut the system holds for us; let go when dropped.
pub struct Registration {
    #[allow(dead_code)]
    inner: os::Handle,
}

/// What a press does: run on the backend's own thread (Linux) or the main thread (macOS).
pub type Fire = std::sync::Arc<dyn Fn() + Send + Sync>;

/// Asks the system for the shortcut. On macOS, on the main thread alone.
pub fn register(acc: &Accelerator, fire: Fire) -> Result<Registration, RegisterError> {
    os::register(acc, fire).map(|inner| Registration { inner })
}

#[cfg(target_os = "macos")]
mod os {
    //! Carbon's hot keys: one application event handler for
    //! `kEventHotKeyPressed`, installed once, and one hot key at a time.
    use super::{Accelerator, Fire, Key, RegisterError};
    use std::ffi::c_void;
    use std::sync::Mutex;

    type OSStatus = i32;
    type EventTargetRef = *mut c_void;
    type EventHandlerRef = *mut c_void;
    type EventHandlerCallRef = *mut c_void;
    type EventRef = *mut c_void;
    type EventHotKeyRef = *mut c_void;
    type EventHandlerUPP = unsafe extern "C" fn(EventHandlerCallRef, EventRef, *mut c_void) -> OSStatus;

    #[repr(C)]
    struct EventTypeSpec {
        event_class: u32,
        event_kind: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct EventHotKeyID {
        signature: u32,
        id: u32,
    }

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn GetApplicationEventTarget() -> EventTargetRef;
        fn InstallEventHandler(target: EventTargetRef, handler: EventHandlerUPP, num_types: usize, list: *const EventTypeSpec, user_data: *mut c_void, out_ref: *mut EventHandlerRef) -> OSStatus;
        fn RegisterEventHotKey(key_code: u32, modifiers: u32, id: EventHotKeyID, target: EventTargetRef, options: u32, out_ref: *mut EventHotKeyRef) -> OSStatus;
        fn UnregisterEventHotKey(hot_key: EventHotKeyRef) -> OSStatus;
        fn GetEventParameter(event: EventRef, name: u32, desired_type: u32, actual_type: *mut u32, buffer_size: usize, actual_size: *mut usize, data: *mut c_void) -> OSStatus;
    }

    const K_EVENT_CLASS_KEYBOARD: u32 = u32::from_be_bytes(*b"keyb");
    const K_EVENT_HOT_KEY_PRESSED: u32 = 5;
    const K_EVENT_PARAM_DIRECT_OBJECT: u32 = u32::from_be_bytes(*b"----");
    const TYPE_EVENT_HOT_KEY_ID: u32 = u32::from_be_bytes(*b"hkid");
    const SIGNATURE: u32 = u32::from_be_bytes(*b"PilL");
    /// Not ours: Carbon passes the event on to the next handler (another app's or the system's hot keys).
    const EVENT_NOT_HANDLED_ERR: OSStatus = -9874;
    const CMD_KEY: u32 = 1 << 8;
    const SHIFT_KEY: u32 = 1 << 9;
    const OPTION_KEY: u32 = 1 << 11;
    const CONTROL_KEY: u32 = 1 << 12;

    /// What the one registered hot key does, and its id.
    static FIRE: Mutex<Option<(u32, Fire)>> = Mutex::new(None);
    static NEXT: Mutex<u32> = Mutex::new(0);
    static INSTALLED: Mutex<bool> = Mutex::new(false);

    unsafe extern "C" fn pressed(_call: EventHandlerCallRef, event: EventRef, _user: *mut c_void) -> OSStatus {
        let mut id = EventHotKeyID { signature: 0, id: 0 };
        // SAFETY: Carbon hands a live event; the buffer is an EventHotKeyID of the size given.
        let got = unsafe { GetEventParameter(event, K_EVENT_PARAM_DIRECT_OBJECT, TYPE_EVENT_HOT_KEY_ID, std::ptr::null_mut(), std::mem::size_of::<EventHotKeyID>(), std::ptr::null_mut(), (&mut id as *mut EventHotKeyID).cast()) };
        if got != 0 || id.signature != SIGNATURE {
            return EVENT_NOT_HANDLED_ERR;
        }
        let fire = FIRE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|(n, _)| *n == id.id).map(|(_, f)| f.clone());
        match fire {
            Some(fire) => {
                fire();
                0
            }
            None => EVENT_NOT_HANDLED_ERR,
        }
    }

    pub fn support() -> Result<(), &'static str> {
        Ok(())
    }

    /// A registered hot key: only ever made and let go on the main thread.
    pub struct Handle {
        hot_key: EventHotKeyRef,
        id: u32,
    }

    // SAFETY: the handle is created and dropped on the main thread only (every
    // caller runs it through `run_on_main_thread`); it is kept in a Mutex
    // beside the shell's state, never used off it.
    unsafe impl Send for Handle {}

    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: a hot key this module registered and has not let go.
            unsafe { UnregisterEventHotKey(self.hot_key) };
            let mut fire = FIRE.lock().unwrap_or_else(|e| e.into_inner());
            if fire.as_ref().is_some_and(|(n, _)| *n == self.id) {
                *fire = None;
            }
        }
    }

    /// The virtual key code (`kVK_*`, HIToolbox/Events.h).
    fn key_code(key: Key) -> u32 {
        const LETTERS: [u32; 26] = [0x00, 0x0B, 0x08, 0x02, 0x0E, 0x03, 0x05, 0x04, 0x22, 0x26, 0x28, 0x25, 0x2E, 0x2D, 0x1F, 0x23, 0x0C, 0x0F, 0x01, 0x11, 0x20, 0x09, 0x0D, 0x07, 0x10, 0x06];
        const DIGITS: [u32; 10] = [0x1D, 0x12, 0x13, 0x14, 0x15, 0x17, 0x16, 0x1A, 0x1C, 0x19];
        const FS: [u32; 12] = [0x7A, 0x78, 0x63, 0x76, 0x60, 0x61, 0x62, 0x64, 0x65, 0x6D, 0x67, 0x6F];
        match key {
            Key::Letter(c) => LETTERS[(c as u8 - b'A') as usize],
            Key::Digit(c) => DIGITS[(c as u8 - b'0') as usize],
            Key::F(n) => FS[(n - 1) as usize],
            Key::Space => 0x31,
            Key::Tab => 0x30,
            Key::Delete => 0x75,
            Key::Up => 0x7E,
            Key::Down => 0x7D,
            Key::Left => 0x7B,
            Key::Right => 0x7C,
            Key::Minus => 0x1B,
            Key::Equal => 0x18,
            Key::Comma => 0x2B,
            Key::Period => 0x2F,
            Key::Slash => 0x2C,
            Key::Semicolon => 0x29,
            Key::Quote => 0x27,
            Key::BracketLeft => 0x21,
            Key::BracketRight => 0x1E,
            Key::Backslash => 0x2A,
            Key::Backquote => 0x32,
        }
    }

    pub fn register(acc: &Accelerator, fire: Fire) -> Result<Handle, RegisterError> {
        let e = acc.effective(super::Platform::MacOs);
        let modifiers = [(e.cmd, CMD_KEY), (e.shift, SHIFT_KEY), (e.alt, OPTION_KEY), (e.ctrl, CONTROL_KEY)].iter().filter(|(on, _)| *on).fold(0, |m, (_, bit)| m | bit);
        {
            let mut installed = INSTALLED.lock().unwrap_or_else(|e| e.into_inner());
            if !*installed {
                let spec = EventTypeSpec { event_class: K_EVENT_CLASS_KEYBOARD, event_kind: K_EVENT_HOT_KEY_PRESSED };
                let mut handler: EventHandlerRef = std::ptr::null_mut();
                // SAFETY: on the main thread; one spec, a handler of the right signature, kept for the app's life.
                let status = unsafe { InstallEventHandler(GetApplicationEventTarget(), pressed, 1, &spec, std::ptr::null_mut(), &mut handler) };
                if status != 0 {
                    return Err(RegisterError::Failed(format!("InstallEventHandler {status}")));
                }
                *installed = true;
            }
        }
        let id = {
            let mut next = NEXT.lock().unwrap_or_else(|e| e.into_inner());
            *next = next.wrapping_add(1);
            *next
        };
        // Set before the hot key exists, so its first press is never lost.
        *FIRE.lock().unwrap_or_else(|e| e.into_inner()) = Some((id, fire));
        let mut hot_key: EventHotKeyRef = std::ptr::null_mut();
        // SAFETY: on the main thread, with the application target and an out pointer that lives through the call.
        let status = unsafe { RegisterEventHotKey(key_code(acc.key), modifiers, EventHotKeyID { signature: SIGNATURE, id }, GetApplicationEventTarget(), 0, &mut hot_key) };
        if status != 0 || hot_key.is_null() {
            let mut fire = FIRE.lock().unwrap_or_else(|e| e.into_inner());
            if fire.as_ref().is_some_and(|(n, _)| *n == id) {
                *fire = None;
            }
            return Err(super::classify_macos_register_status(status, e.cmd || e.ctrl));
        }
        Ok(Handle { hot_key, id })
    }
}

#[cfg(target_os = "linux")]
mod os {
    //! X11: `XGrabKey` on the root window, over a display connection of our
    //! own on a thread of our own. libX11 is opened at run time, so a
    //! Wayland-only machine still starts.
    use super::{Accelerator, Fire, Key, RegisterError};
    use std::ffi::{c_char, c_int, c_long, c_uchar, c_uint, c_ulong, c_void, CStr};
    use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicUsize, Ordering};
    use std::sync::{mpsc, Arc};
    use std::time::{Duration, Instant};

    type Display = c_void;
    type Window = c_ulong;

    #[repr(C)]
    struct XErrorEvent {
        kind: c_int,
        display: *mut Display,
        resource_id: c_ulong,
        serial: c_ulong,
        error_code: c_uchar,
        request_code: c_uchar,
        minor_code: c_uchar,
    }

    type ErrorHandler = Option<unsafe extern "C" fn(*mut Display, *mut XErrorEvent) -> c_int>;

    struct Xlib {
        open: unsafe extern "C" fn(*const c_char) -> *mut Display,
        close: unsafe extern "C" fn(*mut Display) -> c_int,
        root: unsafe extern "C" fn(*mut Display) -> Window,
        keycode: unsafe extern "C" fn(*mut Display, c_ulong) -> c_uchar,
        grab: unsafe extern "C" fn(*mut Display, c_int, c_uint, Window, c_int, c_int, c_int) -> c_int,
        ungrab: unsafe extern "C" fn(*mut Display, c_int, c_uint, Window) -> c_int,
        sync: unsafe extern "C" fn(*mut Display, c_int) -> c_int,
        on_error: unsafe extern "C" fn(ErrorHandler) -> ErrorHandler,
        pending: unsafe extern "C" fn(*mut Display) -> c_int,
        next_event: unsafe extern "C" fn(*mut Display, *mut c_long) -> c_int,
    }

    const BAD_ACCESS: c_uchar = 10;
    const KEY_PRESS: c_int = 2;
    const GRAB_MODE_ASYNC: c_int = 1;
    const SHIFT_MASK: c_uint = 1;
    const LOCK_MASK: c_uint = 1 << 1;
    const CONTROL_MASK: c_uint = 1 << 2;
    const MOD1_MASK: c_uint = 1 << 3;
    const MOD2_MASK: c_uint = 1 << 4;
    const MOD4_MASK: c_uint = 1 << 6;

    fn lib() -> Option<&'static Xlib> {
        static LIB: std::sync::OnceLock<Option<Xlib>> = std::sync::OnceLock::new();
        LIB.get_or_init(|| {
            // SAFETY: dlopen of the system's libX11, kept open for the app's life; each symbol is cast to the
            // signature Xlib.h gives it.
            unsafe {
                let handle = libc::dlopen(c"libX11.so.6".as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
                if handle.is_null() {
                    return None;
                }
                let sym = |name: &CStr| {
                    let p = libc::dlsym(handle, name.as_ptr());
                    (!p.is_null()).then_some(p)
                };
                Some(Xlib {
                    open: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*const c_char) -> *mut Display>(sym(c"XOpenDisplay")?),
                    close: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut Display) -> c_int>(sym(c"XCloseDisplay")?),
                    root: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut Display) -> Window>(sym(c"XDefaultRootWindow")?),
                    keycode: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut Display, c_ulong) -> c_uchar>(sym(c"XKeysymToKeycode")?),
                    grab: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut Display, c_int, c_uint, Window, c_int, c_int, c_int) -> c_int>(sym(c"XGrabKey")?),
                    ungrab: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut Display, c_int, c_uint, Window) -> c_int>(sym(c"XUngrabKey")?),
                    sync: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut Display, c_int) -> c_int>(sym(c"XSync")?),
                    on_error: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(ErrorHandler) -> ErrorHandler>(sym(c"XSetErrorHandler")?),
                    pending: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut Display) -> c_int>(sym(c"XPending")?),
                    next_event: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(*mut Display, *mut c_long) -> c_int>(sym(c"XNextEvent")?),
                })
            }
        })
        .as_ref()
    }

    /// The display our grab runs on, whether a grab on it was refused, and
    /// the handler that was there before ours (every other display's errors go to it).
    static OURS: AtomicPtr<Display> = AtomicPtr::new(std::ptr::null_mut());
    static REFUSED: AtomicBool = AtomicBool::new(false);
    static BEFORE: AtomicUsize = AtomicUsize::new(0);

    unsafe extern "C" fn on_error(display: *mut Display, event: *mut XErrorEvent) -> c_int {
        if display == OURS.load(Ordering::SeqCst) {
            // SAFETY: Xlib hands a live error event.
            if unsafe { (*event).error_code } == BAD_ACCESS {
                REFUSED.store(true, Ordering::SeqCst);
            }
            return 0;
        }
        let before = BEFORE.load(Ordering::SeqCst);
        if before == 0 {
            return 0;
        }
        // SAFETY: the handler Xlib returned when ours went in, put back as it was.
        let before: unsafe extern "C" fn(*mut Display, *mut XErrorEvent) -> c_int = unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut Display, *mut XErrorEvent) -> c_int>(before) };
        // SAFETY: the same arguments Xlib gave us.
        unsafe { before(display, event) }
    }

    fn keysym(key: Key) -> c_ulong {
        match key {
            Key::Letter(c) => c.to_ascii_lowercase() as c_ulong,
            Key::Digit(c) => c as c_ulong,
            Key::F(n) => 0xFFBE + c_ulong::from(n - 1),
            Key::Space => 0x20,
            Key::Tab => 0xFF09,
            Key::Delete => 0xFFFF,
            Key::Up => 0xFF52,
            Key::Down => 0xFF54,
            Key::Left => 0xFF51,
            Key::Right => 0xFF53,
            Key::Minus => 0x2D,
            Key::Equal => 0x3D,
            Key::Comma => 0x2C,
            Key::Period => 0x2E,
            Key::Slash => 0x2F,
            Key::Semicolon => 0x3B,
            Key::Quote => 0x27,
            Key::BracketLeft => 0x5B,
            Key::BracketRight => 0x5D,
            Key::Backslash => 0x5C,
            Key::Backquote => 0x60,
        }
    }

    pub(super) fn wayland() -> bool {
        std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty()) || std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v.eq_ignore_ascii_case("wayland"))
    }

    pub fn support() -> Result<(), &'static str> {
        // Under Wayland an X grab (XWayland) only hears keys while an X window has the focus: not global.
        if wayland() {
            return Err("wayland");
        }
        if std::env::var_os("DISPLAY").is_none_or(|v| v.is_empty()) {
            return Err("no_display");
        }
        lib().map(|_| ()).ok_or("no_x11")
    }

    /// The grab's thread: asked to stop on drop, and waited for.
    pub struct Handle {
        stop: Arc<AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl Drop for Handle {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }

    pub fn register(acc: &Accelerator, fire: Fire) -> Result<Handle, RegisterError> {
        support().map_err(RegisterError::Unsupported)?;
        let x = lib().ok_or(RegisterError::Unsupported("no_x11"))?;
        let e = acc.effective(super::Platform::Linux);
        let base = [(e.shift, SHIFT_MASK), (e.ctrl, CONTROL_MASK), (e.alt, MOD1_MASK), (e.cmd, MOD4_MASK)].iter().filter(|(on, _)| *on).fold(0, |m, (_, bit)| m | bit);
        let sym = keysym(acc.key);
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel::<Result<(), RegisterError>>();
        let stopping = stop.clone();
        let thread = std::thread::Builder::new()
            .name("pill-hotkey".into())
            .spawn(move || grab_loop(x, base, sym, &stopping, &tx, &fire))
            .map_err(|e| RegisterError::Failed(e.to_string()))?;
        let mut handle = Handle { stop, thread: Some(thread) };
        match rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(())) => Ok(handle),
            Ok(Err(err)) => Err(err),
            Err(_) => {
                drop(handle.thread.take());
                Err(RegisterError::Failed("the display did not answer".into()))
            }
        }
    }

    fn grab_loop(x: &Xlib, base: c_uint, sym: c_ulong, stop: &AtomicBool, said: &mpsc::Sender<Result<(), RegisterError>>, fire: &Fire) {
        // SAFETY: every call below is on this thread's own display, opened here and closed before return.
        unsafe {
            let display = (x.open)(std::ptr::null());
            if display.is_null() {
                let _ = said.send(Err(RegisterError::Unsupported("no_display")));
                return;
            }
            let root = (x.root)(display);
            let code = c_int::from((x.keycode)(display, sym));
            if code == 0 {
                (x.close)(display);
                let _ = said.send(Err(RegisterError::Failed("no key code for that key".into())));
                return;
            }
            let variants = [0, LOCK_MASK, MOD2_MASK, LOCK_MASK | MOD2_MASK].map(|v| base | v);
            OURS.store(display, Ordering::SeqCst);
            REFUSED.store(false, Ordering::SeqCst);
            let before = (x.on_error)(Some(on_error));
            // Never ours: a handler that forwards to itself would recurse on the next foreign error.
            let ours = (on_error as unsafe extern "C" fn(*mut Display, *mut XErrorEvent) -> c_int) as usize;
            let before_at = before.map_or(0, |f| f as usize);
            if before_at != ours {
                BEFORE.store(before_at, Ordering::SeqCst);
            }
            for m in variants {
                (x.grab)(display, code, m, root, 1, GRAB_MODE_ASYNC, GRAB_MODE_ASYNC);
            }
            (x.sync)(display, 0);
            let refused = REFUSED.load(Ordering::SeqCst);
            let let_go = |x: &Xlib| {
                for m in variants {
                    (x.ungrab)(display, code, m, root);
                }
                (x.sync)(display, 0);
                (x.on_error)(before);
                OURS.store(std::ptr::null_mut(), Ordering::SeqCst);
                (x.close)(display);
            };
            if refused {
                let_go(x);
                let _ = said.send(Err(RegisterError::Conflict));
                return;
            }
            // Ours stays in while the grab is held, forwarding every other display's errors.
            let _ = said.send(Ok(()));
            let mut event = [0 as c_long; 24];
            let mut last: Option<Instant> = None;
            while !stop.load(Ordering::SeqCst) {
                while (x.pending)(display) > 0 {
                    (x.next_event)(display, event.as_mut_ptr());
                    let kind = *(event.as_ptr() as *const c_int);
                    // A key held repeats its press: one press counts once a moment.
                    if kind == KEY_PRESS && last.is_none_or(|t| t.elapsed() > Duration::from_millis(350)) {
                        last = Some(Instant::now());
                        fire();
                    }
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            let_go(x);
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod os {
    use super::{Accelerator, Fire, RegisterError};

    pub fn support() -> Result<(), &'static str> {
        Err("windows")
    }

    pub struct Handle;

    pub fn register(_acc: &Accelerator, _fire: Fire) -> Result<Handle, RegisterError> {
        Err(RegisterError::Unsupported("windows"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canon(s: &str) -> String {
        parse_accelerator(s).map(|a| a.canonical()).unwrap_or_else(|e| format!("{e:?}"))
    }

    #[test]
    fn accelerators_are_written_one_way() {
        assert_eq!(canon("CommandOrControl+Shift+P"), "CommandOrControl+Shift+P");
        assert_eq!(canon("shift+cmd+p"), "CommandOrControl+Shift+P");
        assert_eq!(canon("CmdOrCtrl+Shift+p"), "CommandOrControl+Shift+P");
        assert_eq!(canon("Option+Space"), "Alt+Space");
        assert_eq!(canon(" alt + spacebar "), "Alt+Space");
        assert_eq!(canon("Control+Alt+k"), "Ctrl+Alt+K");
        assert_eq!(canon("Alt+Ctrl+K"), "Ctrl+Alt+K");
        assert_eq!(canon("Meta+Shift+ArrowUp"), "Shift+Super+Up");
        assert_eq!(canon("f5"), "F5");
        assert_eq!(canon("Ctrl+Alt+-"), "Ctrl+Alt+Minus");
        assert_eq!(canon("Ctrl+Alt+`"), "Ctrl+Alt+Backquote");
        assert_eq!(canon("Alt+Alt+K"), "Alt+K", "a modifier written twice is one");
        // Written once, read back the same.
        for s in ["CommandOrControl+Shift+P", "Alt+Space", "Ctrl+Alt+K", "Shift+Super+Up", "F12", "Ctrl+Alt+BracketLeft", "Alt+Backquote"] {
            assert_eq!(canon(&canon(s)), canon(s), "{s}");
        }
    }

    #[test]
    fn what_is_not_a_shortcut_is_said_so() {
        assert_eq!(parse_accelerator(""), Err(Problem::Empty));
        assert_eq!(parse_accelerator("   "), Err(Problem::Empty));
        assert_eq!(parse_accelerator("Ctrl+Alt"), Err(Problem::NoKey));
        assert_eq!(parse_accelerator("Shift"), Err(Problem::NoKey));
        assert!(matches!(parse_accelerator("Ctrl+A+B"), Err(Problem::Invalid { .. })), "two keys");
        assert!(matches!(parse_accelerator("Ctrl+Hyper+A"), Err(Problem::Invalid { .. })));
        assert!(matches!(parse_accelerator("Ctrl++A"), Err(Problem::Invalid { .. })));
        assert!(matches!(parse_accelerator("Ctrl+F13"), Err(Problem::Invalid { .. })));
        assert!(matches!(parse_accelerator("Ctrl+F0"), Err(Problem::Invalid { .. })));
        assert!(matches!(parse_accelerator(&"Ctrl+".repeat(20)), Err(Problem::Invalid { .. })), "longer than any shortcut");
        assert!(matches!(parse_accelerator("Ctrl+é"), Err(Problem::Invalid { .. })));
    }

    #[test]
    fn a_key_needs_a_modifier_but_a_function_key() {
        for p in [Platform::MacOs, Platform::Linux, Platform::Windows] {
            assert_eq!(validate_accelerator("K", p), Err(Problem::NeedsModifier));
            assert_eq!(validate_accelerator("Space", p), Err(Problem::NeedsModifier));
            assert_eq!(validate_accelerator("Shift+K", p), Err(Problem::NeedsModifier), "Shift alone types a capital");
            assert!(validate_accelerator("F9", p).is_ok());
            assert!(validate_accelerator("Shift+F9", p).is_ok());
            // The recommended defaults (`desktopCompanion.ts` `recommendedFor`): neither is on a reserved list.
            assert!(validate_accelerator("Alt+Space", p).is_ok());
            assert!(validate_accelerator("Ctrl+Alt+Space", p).is_ok());
            assert!(validate_accelerator("CommandOrControl+Shift+P", p).is_ok());
            assert!(validate_accelerator("Ctrl+Alt+K", p).is_ok());
        }
    }

    #[test]
    fn what_macos_keeps_is_a_conflict() {
        let mac = |s: &str| validate_accelerator(s, Platform::MacOs);
        let owner = |s: &str| match mac(s) {
            Err(Problem::Reserved { owner }) => owner.of(DesktopLocale::En),
            other => panic!("{s}: {other:?}"),
        };
        assert_eq!(owner("CommandOrControl+Space"), "Spotlight");
        assert_eq!(owner("Super+Space"), "Spotlight", "Super is Command on a Mac");
        assert_eq!(owner("Ctrl+Space"), "Input Sources");
        assert_eq!(owner("Cmd+Tab"), "App Switcher");
        for (k, who) in [("Q", "Quit"), ("H", "Hide"), ("M", "Minimize"), ("W", "Close Window"), ("C", "Copy"), ("V", "Paste"), ("X", "Cut"), ("Z", "Undo")] {
            assert_eq!(owner(&format!("Cmd+{k}")), who);
        }
        assert_eq!(owner("Cmd+Shift+4"), "Screenshot");
        // Only the exact chord: one more modifier is free.
        assert!(mac("Cmd+Shift+Space").is_ok());
        assert!(mac("Cmd+Alt+Q").is_ok());
        // Not reserved on a Mac: another system's.
        assert!(mac("Alt+Tab").is_ok());
        assert!(mac("Alt+F4").is_ok());
    }

    #[test]
    fn what_linux_and_windows_keep_is_a_conflict() {
        for p in [Platform::Linux, Platform::Windows] {
            let owner = |s: &str| match validate_accelerator(s, p) {
                Err(Problem::Reserved { owner }) => owner.of(DesktopLocale::En),
                other => panic!("{s}: {other:?}"),
            };
            assert_eq!(owner("Alt+Tab"), "Window Switcher");
            assert_eq!(owner("Alt+F4"), "Close Window");
            assert_eq!(owner("Ctrl+Alt+Delete"), "System");
            assert_eq!(owner("CommandOrControl+C"), "Copy", "CommandOrControl is Control here");
            assert_eq!(owner("Ctrl+V"), "Paste");
            assert!(validate_accelerator("CommandOrControl+Space", p).is_ok(), "no Spotlight here");
            assert!(validate_accelerator("Super+Space", p).is_ok());
        }
    }

    #[test]
    fn everyone_the_lists_name_has_words() {
        for (.., name) in MAC_RESERVED.iter().chain(OTHER_RESERVED.iter()) {
            assert_eq!(owner(name).of(DesktopLocale::En), *name);
        }
        for words in OWNERS {
            assert!(MAC_RESERVED.iter().chain(OTHER_RESERVED.iter()).any(|(.., name)| owner(name) == words), "{words:?}: no list names it");
        }
        // As the page is told it.
        let said = validate_accelerator("Ctrl+Space", Platform::MacOs).unwrap_err();
        assert_eq!(said, Problem::Reserved { owner: T::InputSources });
        assert_eq!((T::InputSources.of(DesktopLocale::ZhCn), T::InputSources.of(DesktopLocale::ZhTw)), ("输入法", "輸入方式"));
    }

    #[test]
    fn problems_are_said_as_structured_codes() {
        assert_eq!(serde_json::to_value(Problem::Reserved { owner: T::Spotlight }).unwrap(), serde_json::json!({ "code": "reserved", "owner": "Spotlight" }));
        assert_eq!(serde_json::to_value(Problem::NeedsModifier).unwrap(), serde_json::json!({ "code": "needs_modifier" }));
        assert_eq!(serde_json::to_value(Action::QuickCapture).unwrap(), serde_json::json!("quick_capture"));
        assert_eq!(serde_json::from_value::<Action>(serde_json::json!("summon")).unwrap(), Action::Summon);
    }

    #[test]
    fn effective_modifiers_follow_the_system() {
        let a = parse_accelerator("CommandOrControl+Super+K").unwrap();
        assert_eq!(a.effective(Platform::MacOs), Effective { cmd: true, ctrl: false, alt: false, shift: false });
        assert_eq!(a.effective(Platform::Linux), Effective { cmd: true, ctrl: true, alt: false, shift: false });
    }

    #[test]
    fn what_macos_answers_a_registration_with_is_said_as_a_reason() {
        assert_eq!(classify_macos_register_status(-9878, false), RegisterError::Conflict, "another app holds it");
        assert_eq!(classify_macos_register_status(-9878, true), RegisterError::Conflict);
        assert_eq!(classify_macos_register_status(-9868, false), RegisterError::Failed(MACOS_MODIFIER_REQUIRED.into()), "macOS 15.0–15.1: neither ⌘ nor ⌃");
        assert_eq!(classify_macos_register_status(-9868, true), RegisterError::Failed("RegisterEventHotKey -9868".into()), "with ⌘ or ⌃ held it is another fault, said as it is");
        assert_eq!(classify_macos_register_status(-50, false), RegisterError::Failed("RegisterEventHotKey -50".into()));
        assert_eq!(classify_macos_register_status(0, true), RegisterError::Failed("RegisterEventHotKey 0".into()), "no error yet no hot key");
        assert_eq!(MACOS_MODIFIER_REQUIRED, "macos_modifier_required", "the page reads this reason (desktopCompanion.ts)");
    }
}
