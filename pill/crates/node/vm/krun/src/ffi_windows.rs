//! The part of libkrun v2.0.0's C API (`include/libkrun.h`, built with the
//! `ffi` feature) the helper uses on Windows. v2 is a handle and builder API:
//! a call that can fail takes a `KrunError*` it fills (and the caller frees)
//! and returns `KRUN_RESULT_SUCCESS` (0) or a null handle. Ownership is as
//! the header says: a device given to a manager, the manager and the payload
//! given to the builder, and the builder given to `krun_vmm_builder_build`
//! (the VMM to `krun_vmm_run_and_exit`) are consumed.
//!
//! Linux and macOS keep libkrun 1.19 and `ffi.rs`; this is Windows alone.

// The C header's own names (HANDLE, KrunStr, ...).
#![allow(non_camel_case_types, clippy::upper_case_acronyms, dead_code)]

use std::ffi::{c_char, c_void};

pub type KrunResult = u64;
pub const KRUN_RESULT_SUCCESS: KrunResult = 0;

pub type KrunError = *mut c_void;
pub type KrunVmmBuilder = *mut c_void;
pub type KrunVmm = *mut c_void;
pub type KrunPayload = *mut c_void;
pub type KrunPciDeviceManager = *mut c_void;
/// A `KrunPciDeviceManager` or `KrunMmioDeviceManager`.
pub type KrunDeviceManager = *mut c_void;
/// Any device handle: what a device manager takes.
pub type KrunAttachDevice = *mut c_void;
pub type KrunBlockDevice = *mut c_void;
pub type KrunFsDevice = *mut c_void;
pub type KrunNetDevice = *mut c_void;
pub type KrunVsockDevice = *mut c_void;
pub type KrunBalloonDevice = *mut c_void;
pub type KrunPushStr = *mut c_void;
pub type KrunConsoleBuilder = *mut c_void;
pub type KrunConsoleDevice = *mut c_void;
pub type HANDLE = *mut c_void;

/// `KrunStr`: UTF-8 bytes and their length (no NUL).
#[repr(C)]
#[derive(Clone, Copy)]
pub struct KrunStr {
    pub data: *const c_char,
    pub len: usize,
}

/// `KrunTermSize`: a console port's fixed size; with one, the port is a
/// console the guest numbers `/dev/hvcN`.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct KrunTermSize {
    pub cols: u16,
    pub rows: u16,
}

/// `KrunBytes`, and `KrunPath` (WTF-8 on Windows; UTF-8 is valid).
#[repr(C)]
#[derive(Clone, Copy)]
pub struct KrunBytes {
    pub data: *const u8,
    pub len: usize,
}
pub type KrunPath = KrunBytes;

/// A borrowed vtable object (`KRUN_TEMP_OBJ`), passed by address.
#[repr(C)]
pub struct KrunVtableHandle {
    pub type_tag: u32,
    pub metadata: u32,
    pub vtable_ptr: *const c_void,
    pub user_data: *const c_void,
}

pub const KRUN_PUSH_STR_TYPE_TAG: u32 = 16_777_228;

#[repr(C)]
pub struct KrunPushStrVtable {
    pub _num_slots: u16,
    pub _reserved1: u16,
    pub _reserved2: u32,
    pub drop: Option<unsafe extern "C" fn(*mut c_void)>,
    pub push: unsafe extern "C" fn(*mut c_void, KrunStr) -> bool,
}

pub const KRUN_KERNEL_FORMAT_ELF: u32 = 0;
pub const KRUN_KERNEL_FORMAT_RAW: u32 = 1;
pub const KRUN_KERNEL_FORMAT_IMAGE_GZ: u32 = 4;
pub const KRUN_KERNEL_FORMAT_IMAGE_ZSTD: u32 = 5;
pub const KRUN_DISK_FORMAT_RAW: u32 = 0;
pub const KRUN_FREE_PAGE_REPORTING_MODE_REPLACE: u32 = 1;
pub const KRUN_LOG_LEVEL_WARN: u32 = 2;
pub const KRUN_LOG_STYLE_AUTO: u32 = 0;
/// On Windows with pill's patch 0006 alone.
pub const KRUN_PERMISSION_SEMANTICS_LINUX_SIMPLIFIED_FIXED_OWNER: u32 = 2;
/// The virtio-net feature bits libkrun 1.19 called COMPAT_NET_FEATURES:
/// checksum offload and TSO/UFO both ways (the same bits in v2).
pub const COMPAT_NET_FEATURES: u32 = (1 << 0) | (1 << 1) | (1 << 7) | (1 << 10) | (1 << 11) | (1 << 14);

unsafe extern "C" {
    pub fn krun_init_log(target: HANDLE, level: u32, style: u32, options: u32, err_out: *mut KrunError) -> KrunResult;

    pub fn krun_vmm_builder_new() -> KrunVmmBuilder;
    pub fn krun_vmm_builder_vcpus(handle: KrunVmmBuilder, count: u8, err_out: *mut KrunError) -> KrunResult;
    pub fn krun_vmm_builder_ram_mib(handle: KrunVmmBuilder, mib: u32, err_out: *mut KrunError) -> KrunResult;
    pub fn krun_vmm_builder_acpi(handle: KrunVmmBuilder, enabled: bool, err_out: *mut KrunError) -> KrunResult;
    pub fn krun_vmm_builder_reset_exit_code(handle: KrunVmmBuilder, code: u8);
    pub fn krun_vmm_builder_payload(handle: KrunVmmBuilder, payload: KrunPayload);
    pub fn krun_vmm_builder_devices(handle: KrunVmmBuilder, devices: KrunDeviceManager);
    pub fn krun_vmm_builder_build(handle: KrunVmmBuilder, err_out: *mut KrunError) -> KrunVmm;
    pub fn krun_vmm_builder_destroy(handle: KrunVmmBuilder);
    pub fn krun_vmm_run_and_exit(handle: KrunVmm, err_out: *mut KrunError) -> KrunResult;

    pub fn krun_pci_device_manager_new() -> KrunPciDeviceManager;
    pub fn krun_device_manager_add(handle: KrunDeviceManager, device: KrunAttachDevice);

    pub fn krun_console_device_builder() -> KrunConsoleBuilder;
    pub fn krun_console_builder_add_inout_port(handle: KrunConsoleBuilder, name: KrunStr, input_fd: HANDLE, output_fd: HANDLE, term_size: *const KrunTermSize, err_out: *mut KrunError) -> KrunResult;
    pub fn krun_console_builder_build(handle: KrunConsoleBuilder, err_out: *mut KrunError) -> KrunConsoleDevice;
    pub fn krun_console_builder_destroy(handle: KrunConsoleBuilder);

    pub fn krun_block_device_new(id: KrunStr, disk_image_path: KrunPath, format: u32, err_out: *mut KrunError) -> KrunBlockDevice;
    pub fn krun_block_device_set_read_only(handle: KrunBlockDevice, read_only: bool);

    pub fn krun_fs_device_new(tag: KrunStr, host_path: KrunPath, err_out: *mut KrunError) -> KrunFsDevice;
    pub fn krun_fs_device_new_read_only(tag: KrunStr, host_path: KrunPath, err_out: *mut KrunError) -> KrunFsDevice;
    pub fn krun_fs_device_set_permission_semantics(handle: KrunFsDevice, semantics: u32, err_out: *mut KrunError) -> KrunResult;
    pub fn krun_fs_device_set_fixed_owner(handle: KrunFsDevice, uid: u32, gid: u32, err_out: *mut KrunError) -> KrunResult;
    pub fn krun_fs_device_set_cache_timeouts(handle: KrunFsDevice, entry_timeout_ms: u32, attr_timeout_ms: u32, err_out: *mut KrunError) -> KrunResult;

    pub fn krun_net_device_new_unixstream_path(id: KrunStr, path: KrunPath, mac: *const u8, features: u32, flags: u32, err_out: *mut KrunError) -> KrunNetDevice;

    pub fn krun_vsock_device_new(cid: u64, tsi_features: u32, err_out: *mut KrunError) -> KrunVsockDevice;
    pub fn krun_vsock_device_add_unix_port(handle: KrunVsockDevice, port: u32, path: KrunPath, listen: bool);

    pub fn krun_balloon_device_new(err_out: *mut KrunError) -> KrunBalloonDevice;
    pub fn krun_balloon_device_set_free_page_reporting_mode(handle: KrunBalloonDevice, mode: u32);

    pub fn krun_payload_load_krunfw(err_out: *mut KrunError) -> KrunPayload;
    pub fn krun_payload_append_cmdline(handle: KrunPayload, extra: KrunStr);

    pub fn krun_error_message(handle: KrunError, writer: KrunPushStr);
    pub fn krun_error_result(handle: KrunError) -> u64;
    pub fn krun_error_destroy(handle: KrunError);
    pub fn krun_result_message(r: KrunResult) -> KrunStr;
}

/// Every libkrun function declared above: `load_libkrun` checks that the
/// krun.dll it loads exports each one, since a missing export would only
/// show at its first call, as the delay-load's SEH exception (0xC06D007F)
/// with no reply frame. A test keeps this list and the block above in step.
pub const IMPORTS: &[&std::ffi::CStr] = &[
    c"krun_init_log",
    c"krun_vmm_builder_new",
    c"krun_vmm_builder_vcpus",
    c"krun_vmm_builder_ram_mib",
    c"krun_vmm_builder_acpi",
    c"krun_vmm_builder_reset_exit_code",
    c"krun_vmm_builder_payload",
    c"krun_vmm_builder_devices",
    c"krun_vmm_builder_build",
    c"krun_vmm_builder_destroy",
    c"krun_vmm_run_and_exit",
    c"krun_pci_device_manager_new",
    c"krun_device_manager_add",
    c"krun_console_device_builder",
    c"krun_console_builder_add_inout_port",
    c"krun_console_builder_build",
    c"krun_console_builder_destroy",
    c"krun_block_device_new",
    c"krun_block_device_set_read_only",
    c"krun_fs_device_new",
    c"krun_fs_device_new_read_only",
    c"krun_fs_device_set_permission_semantics",
    c"krun_fs_device_set_fixed_owner",
    c"krun_fs_device_set_cache_timeouts",
    c"krun_net_device_new_unixstream_path",
    c"krun_vsock_device_new",
    c"krun_vsock_device_add_unix_port",
    c"krun_balloon_device_new",
    c"krun_balloon_device_set_free_page_reporting_mode",
    c"krun_payload_load_krunfw",
    c"krun_payload_append_cmdline",
    c"krun_error_message",
    c"krun_error_result",
    c"krun_error_destroy",
    c"krun_result_message",
];

/// A `KrunStr` borrowing `s`.
pub fn s(s: &str) -> KrunStr {
    KrunStr { data: s.as_ptr().cast(), len: s.len() }
}

/// A `KrunPath` borrowing `p` (UTF-8, valid WTF-8).
pub fn p(p: &str) -> KrunPath {
    KrunBytes { data: p.as_ptr(), len: p.len() }
}

unsafe extern "C" fn push_into(user_data: *mut c_void, s: KrunStr) -> bool {
    if !user_data.is_null() && !s.data.is_null() {
        // SAFETY: user_data is the String `Error::message` lends; `s` is
        // libkrun's borrowed UTF-8 bytes for the call.
        unsafe {
            let text = std::slice::from_raw_parts(s.data.cast::<u8>(), s.len);
            (*user_data.cast::<String>()).push_str(&String::from_utf8_lossy(text));
        }
    }
    true
}

static PUSH_INTO: KrunPushStrVtable = KrunPushStrVtable { _num_slots: 1, _reserved1: 0, _reserved2: 0, drop: None, push: push_into };

/// A libkrun error, freed with `krun_error_destroy` when dropped.
pub struct Error(KrunError);

impl Error {
    /// Takes `err` (from a call's `err_out`); None for no error.
    pub fn take(err: KrunError) -> Option<Self> {
        (!err.is_null()).then_some(Self(err))
    }

    /// What libkrun says of it, in full.
    pub fn message(&self) -> String {
        let mut text = String::new();
        let writer = KrunVtableHandle { type_tag: KRUN_PUSH_STR_TYPE_TAG, metadata: 0, vtable_ptr: (&raw const PUSH_INTO).cast(), user_data: (&raw mut text).cast() };
        // SAFETY: a live error; the writer is a borrowed object valid for
        // the call, as KRUN_TEMP_OBJ makes one.
        unsafe { krun_error_message(self.0, (&raw const writer).cast_mut().cast()) };
        if text.is_empty() {
            // SAFETY: a live error; the message is static.
            let said = unsafe { krun_result_message(krun_error_result(self.0)) };
            if !said.data.is_null() {
                // SAFETY: static UTF-8 bytes while the library is loaded.
                text = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(said.data.cast::<u8>(), said.len) }).into_owned();
            }
        }
        if text.is_empty() { "libkrun reported an error".into() } else { text }
    }
}

impl Drop for Error {
    fn drop(&mut self) {
        // SAFETY: owned since `take`, destroyed once.
        unsafe { krun_error_destroy(self.0) };
    }
}

/// `what` failed if libkrun filled `err` or `rc` is not success.
pub fn check(what: &str, rc: KrunResult, err: KrunError) -> Result<(), String> {
    match Error::take(err) {
        Some(e) => Err(format!("{what}: {}", e.message())),
        None if rc != KRUN_RESULT_SUCCESS => Err(format!("{what}: libkrun result {rc:#x}")),
        None => Ok(()),
    }
}

/// The handle `what` made, or why it made none.
pub fn made(what: &str, handle: *mut c_void, err: KrunError) -> Result<*mut c_void, String> {
    match Error::take(err) {
        Some(e) => Err(format!("{what}: {}", e.message())),
        None if handle.is_null() => Err(format!("{what}: libkrun made nothing")),
        None => Ok(handle),
    }
}
