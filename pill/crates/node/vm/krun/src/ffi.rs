//! The part of libkrun's C API (`include/libkrun.h`, libkrun 1.19) the
//! helper uses. Every call returns 0 or a negative errno.

#![allow(non_camel_case_types)]

use std::os::raw::c_char;

pub const KRUN_LOG_LEVEL_WARN: u32 = 2;
pub const KRUN_FEATURE_NET: u64 = 0;
pub const KRUN_FEATURE_BLK: u64 = 1;
/// COMPAT_NET_FEATURES: checksum offload and TSO/UFO both ways.
pub const COMPAT_NET_FEATURES: u32 = (1 << 0) | (1 << 1) | (1 << 7) | (1 << 10) | (1 << 11) | (1 << 14);
pub const KRUN_KERNEL_FORMAT_RAW: u32 = 0;
pub const KRUN_KERNEL_FORMAT_ELF: u32 = 1;
pub const KRUN_KERNEL_FORMAT_IMAGE_GZ: u32 = 4;
pub const KRUN_KERNEL_FORMAT_IMAGE_ZSTD: u32 = 5;
pub const KRUN_FREE_PAGE_REPORTING_MODE_REPLACE: u32 = 1;

unsafe extern "C" {
    pub fn krun_set_log_level(level: u32) -> i32;
    pub fn krun_create_ctx() -> i32;
    pub fn krun_set_vm_config(ctx: u32, num_vcpus: u8, ram_mib: u32) -> i32;
    pub fn krun_add_disk(ctx: u32, block_id: *const c_char, disk_path: *const c_char, read_only: bool) -> i32;
    pub fn krun_add_virtiofs3(ctx: u32, tag: *const c_char, path: *const c_char, shm_size: u64, read_only: bool) -> i32;
    pub fn krun_set_kernel(ctx: u32, kernel: *const c_char, format: u32, initramfs: *const c_char, cmdline: *const c_char) -> i32;
    pub fn krun_disable_implicit_vsock(ctx: u32) -> i32;
    pub fn krun_add_vsock(ctx: u32, tsi_features: u32) -> i32;
    pub fn krun_add_net_unixgram(ctx: u32, c_path: *const c_char, fd: i32, c_mac: *const u8, features: u32, flags: u32) -> i32;
    pub fn krun_add_vsock_port2(ctx: u32, port: u32, path: *const c_char, listen: bool) -> i32;
    pub fn krun_set_console_output(ctx: u32, path: *const c_char) -> i32;
    pub fn krun_set_balloon_free_page_reporting_mode(ctx: u32, mode: u32) -> i32;
    pub fn krun_has_feature(feature: u64) -> i32;
    pub fn krun_get_max_vcpus() -> i32;
    pub fn krun_start_enter(ctx: u32) -> i32;
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    // Hypervisor.framework: whether this process may make a VM at all.
    pub fn hv_vm_create(config: *mut std::ffi::c_void) -> i32;
    pub fn hv_vm_destroy() -> i32;
}
