//! macOS's own Search Privacy list (System Settings, Spotlight), through the
//! two CoreServices calls that window makes. They are private, so they are
//! looked up as this runs: a macOS without them has no exclusions here
//! ([`CoreServices::load`]), and nothing else is tried in their place.
//!
//! No password, no `mdutil`, nothing started again. Only `std` is used.

use std::ffi::{CStr, c_char, c_int, c_void};
use std::time::Duration;

use super::ExclusionStore;

type Boolean = u8;
type CFIndex = isize;
type CFTypeId = usize;
type CFTypeRef = *const c_void;

type CopyExclusionList = unsafe extern "C" fn() -> CFTypeRef;
type SetExclusion = unsafe extern "C" fn(path: CFTypeRef, excluded: Boolean) -> i32;

const CORE_SERVICES: &CStr = c"/System/Library/Frameworks/CoreServices.framework/CoreServices";
/// `dlfcn.h`'s `RTLD_NOW`.
const RTLD_NOW: c_int = 0x2;
/// `CFString.h`'s `kCFStringEncodingUTF8`.
const UTF8: u32 = 0x0800_0100;
/// How often a list that comes back empty-handed is asked for, and how long
/// between.
const READS: u32 = 3;
const BETWEEN_READS: Duration = Duration::from_millis(150);

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFGetTypeID(cf: CFTypeRef) -> CFTypeId;
    fn CFArrayGetTypeID() -> CFTypeId;
    fn CFStringGetTypeID() -> CFTypeId;
    fn CFArrayGetCount(array: CFTypeRef) -> CFIndex;
    fn CFArrayGetValueAtIndex(array: CFTypeRef, index: CFIndex) -> CFTypeRef;
    fn CFStringCreateWithBytes(allocator: CFTypeRef, bytes: *const u8, len: CFIndex, encoding: u32, external: Boolean) -> CFTypeRef;
    fn CFStringGetLength(string: CFTypeRef) -> CFIndex;
    fn CFStringGetMaximumSizeForEncoding(length: CFIndex, encoding: u32) -> CFIndex;
    fn CFStringGetCString(string: CFTypeRef, buffer: *mut c_char, size: CFIndex, encoding: u32) -> Boolean;
    fn CFRelease(cf: CFTypeRef);
}

// libSystem, which every program has.
unsafe extern "C" {
    fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

/// An object this owns, let go once dropped.
struct Owned(CFTypeRef);

impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: never null ([`Owned`] is made of checked ones alone), and
        // owned: retained by the call that gave it.
        unsafe { CFRelease(self.0) }
    }
}

/// The two calls, as this macOS has them.
pub struct CoreServices {
    copy: CopyExclusionList,
    set: SetExclusion,
}

impl CoreServices {
    /// None on a macOS that lacks either.
    pub fn load() -> Option<CoreServices> {
        // SAFETY: NUL-ended names. The framework is the system's and is
        // never closed, so what is found in it stands for the process's
        // life. A function pointer is a data pointer's size here, and each
        // is taken for its own C signature.
        unsafe {
            let library = dlopen(CORE_SERVICES.as_ptr(), RTLD_NOW);
            if library.is_null() {
                return None;
            }
            let copy = dlsym(library, c"_MDCopyExclusionList".as_ptr());
            let set = dlsym(library, c"_MDSetExclusion".as_ptr());
            if copy.is_null() || set.is_null() {
                return None;
            }
            Some(CoreServices { copy: std::mem::transmute::<*mut c_void, CopyExclusionList>(copy), set: std::mem::transmute::<*mut c_void, SetExclusion>(set) })
        }
    }
}

/// A `CFString`'s text. None where it is no text UTF-8 can hold, or has a
/// NUL in it, which no path does: cut there, it would name another folder.
///
/// # Safety
/// `string` is a live `CFString`.
unsafe fn text_of(string: CFTypeRef) -> Option<String> {
    // SAFETY: a live string, and a buffer of the size its own encoding needs
    // at most with its NUL, which the call never writes past.
    unsafe {
        let length = CFStringGetLength(string);
        let most = CFStringGetMaximumSizeForEncoding(length, UTF8);
        let mut buffer = vec![0u8; usize::try_from(most).ok()?.checked_add(1)?];
        if CFStringGetCString(string, buffer.as_mut_ptr().cast(), CFIndex::try_from(buffer.len()).ok()?, UTF8) == 0 {
            return None;
        }
        let text = CStr::from_bytes_until_nul(&buffer).ok()?.to_str().ok()?;
        // Its length is in UTF-16's units.
        (CFIndex::try_from(text.encode_utf16().count()) == Ok(length)).then(|| text.to_owned())
    }
}

impl ExclusionStore for CoreServices {
    fn available(&self) -> bool {
        true
    }

    /// The whole list, or an error: one with anything in it this cannot
    /// read is no list to check a change against.
    fn list(&self) -> Result<Vec<String>, String> {
        let mut list = std::ptr::null();
        for read in 0..READS {
            if read > 0 {
                std::thread::sleep(BETWEEN_READS);
            }
            // SAFETY: the call takes nothing and gives an object owned here.
            list = unsafe { (self.copy)() };
            if !list.is_null() {
                break;
            }
        }
        if list.is_null() {
            return Err("macOS did not give its list of excluded folders".into());
        }
        let list = Owned(list);
        // SAFETY: a live object, asked what it is before it is read as an
        // array; its values are its own, live while it is, and each is asked
        // what it is before it is read as a string.
        unsafe {
            if CFGetTypeID(list.0) != CFArrayGetTypeID() {
                return Err("macOS gave its list of excluded folders in a form Pill does not know".into());
            }
            (0..CFArrayGetCount(list.0))
                .map(|at| {
                    let item = CFArrayGetValueAtIndex(list.0, at);
                    let text = if item.is_null() || CFGetTypeID(item) != CFStringGetTypeID() { None } else { text_of(item) };
                    text.ok_or_else(|| "macOS's list of excluded folders holds something Pill cannot read".to_owned())
                })
                .collect()
        }
    }

    fn set(&self, path: &str, excluded: bool) -> Result<(), String> {
        let len = CFIndex::try_from(path.len()).map_err(|_| "the path is too long".to_owned())?;
        // SAFETY: the bytes and their length are one string's; what comes
        // back is checked, and owned here.
        let string = unsafe { CFStringCreateWithBytes(std::ptr::null(), path.as_ptr(), len, UTF8, 0) };
        if string.is_null() {
            return Err("macOS could not read the path".into());
        }
        let string = Owned(string);
        // SAFETY: a live string and a Boolean, as the call takes them.
        match unsafe { (self.set)(string.0, Boolean::from(excluded)) } {
            0 => Ok(()),
            status => Err(super::refused_with(status)),
        }
    }
}
