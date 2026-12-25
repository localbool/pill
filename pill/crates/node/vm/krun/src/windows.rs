//! pill-vm-krun on Windows: libkrun v2.0.0 on the Windows Hypervisor Platform
//! (WHP), x86_64 only. Internal pre-release.
//!
//! - `hypervisor()` probes WHP for real: one partition with one vCPU runs a
//!   `HLT` at guest physical 0x1000 and must stop on it (`X64Halt`).
//!   `WinHvPlatform.dll` is loaded at run time, and `krun.dll` (which
//!   imports it) is delay-loaded (`build.rs`): `probe` calls no libkrun
//!   function, so a machine without the optional feature says so instead
//!   of failing to start.
//! - The kernel: libkrun v2.0.0 boots no external kernel file on Windows; it
//!   loads `libkrunfw.dll` (pill-krunfw, `../krunfw`, beside the helper),
//!   which gives it the image's vmlinux that `PILL_KRUNFW_KERNEL` names.
//! - The network: `pill-vm-net.exe --unix-stream`, an AF_UNIX stream socket
//!   beside the network log (libkrun's `krun_net_device_new_unixstream_path`
//!   connects to it), in a kill-on-close job object so it ends with the
//!   helper.
//! - Confinement (`confine.rs`): `serve` is a supervisor. On `boot` it
//!   starts pill-vm-net (outside the confinement), then the VMM in a worker
//!   process (`pill-vm-krun vmm`) made confined: an AppContainer (not
//!   less-privileged: `confine::WORKER_LPAC`) whose one capability is
//!   `hypervisorPlatform`, granted only the VM's paths, in a one-process job,
//!   child processes refused, with no console. It relays the frames both
//!   ways, and when the worker ends takes the grants away and ends with its
//!   status. `probe` says `no_confinement` where this Windows does not grant
//!   that capability the hypervisor (`confine::available`). No VM runs in
//!   the `serve` process itself.
//! - DLLs: the process searches only its own folder and System32
//!   (`dll_search_order`), and `krun.dll` and `libkrunfw.dll` are loaded by
//!   full path before libkrun asks for either by name.

use std::ffi::{CString, c_void};
use std::fs::File;
use std::io::{Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, IntoRawHandle};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};

use serde_json::{Value, json};
use windows_sys::Win32::Foundation::{CloseHandle, DUPLICATE_SAME_ACCESS, DuplicateHandle, ERROR_ACCESS_DENIED, ERROR_BROKEN_PIPE, ERROR_LOCK_VIOLATION, ERROR_PIPE_NOT_CONNECTED, FreeLibrary, GetLastError, HANDLE, HMODULE};
use windows_sys::Win32::Storage::FileSystem::{LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY, LockFileEx};
use windows_sys::Win32::System::IO::OVERLAPPED;
use windows_sys::Win32::System::Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, SetStdHandle};
use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject};
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LOAD_LIBRARY_SEARCH_APPLICATION_DIR, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW, SetDefaultDllDirectories};
use windows_sys::Win32::System::Memory::{MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_READWRITE, VirtualAlloc, VirtualFree};
use windows_sys::Win32::System::Pipes::PeekNamedPipe;
use windows_sys::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};

use super::{BOOT_ID, MOST, OUT, STOPPING, Unavailable, confine, control, fail, ffi, kernel_format, log, mac, no, number, read_frame, reach, text, valid_tag, with_ro_shares_cmdline};

/// The longest path an AF_UNIX socket takes on Windows (Winsock's sun_path
/// is 108 bytes with its NUL).
pub const SOCKET_PATH_MOST: usize = 107;

/// Ends the process now: no exit handlers, no destructors (like `_exit`).
pub fn exit_now(code: i32) -> ! {
    // SAFETY: ending this process.
    unsafe { TerminateProcess(GetCurrentProcess(), code as u32) };
    // TerminateProcess on the current process does not return.
    std::process::abort()
}

// MARK: probe

type Hresult = i32;
const E_ACCESSDENIED: Hresult = 0x8007_0005_u32 as i32;
type Partition = *mut c_void;

/// WHV_X64_SEGMENT_REGISTER and the 128-bit WHV_REGISTER_VALUE it is held in.
#[repr(C, align(16))]
#[derive(Clone, Copy)]
struct RegisterValue([u64; 2]);

fn segment(base: u64, limit: u32, selector: u16, attributes: u16) -> RegisterValue {
    let low = base;
    let high = u64::from(limit) | (u64::from(selector) << 32) | (u64::from(attributes) << 48);
    RegisterValue([low, high])
}

const WHV_CAPABILITY_CODE_HYPERVISOR_PRESENT: u32 = 0x0000_0000;
const WHV_PARTITION_PROPERTY_CODE_PROCESSOR_COUNT: u32 = 0x0000_1fff;
const WHV_MAP_GPA_RANGE_FLAG_RWX: u32 = 0x1 | 0x2 | 0x4;
const WHV_X64_REGISTER_RIP: u32 = 0x0000_0010;
const WHV_X64_REGISTER_RFLAGS: u32 = 0x0000_0011;
const WHV_X64_REGISTER_CS: u32 = 0x0000_0013;
const WHV_RUN_VP_EXIT_REASON_X64_HALT: u32 = 0x0000_0008;
const PROBE_GPA: u64 = 0x1000;
const PAGE: usize = 0x1000;

/// WinHvPlatform.dll's entry points the probe uses.
struct Whp {
    module: HMODULE,
    get_capability: unsafe extern "system" fn(u32, *mut c_void, u32, *mut u32) -> Hresult,
    create_partition: unsafe extern "system" fn(*mut Partition) -> Hresult,
    setup_partition: unsafe extern "system" fn(Partition) -> Hresult,
    delete_partition: unsafe extern "system" fn(Partition) -> Hresult,
    set_partition_property: unsafe extern "system" fn(Partition, u32, *const c_void, u32) -> Hresult,
    map_gpa_range: unsafe extern "system" fn(Partition, *const c_void, u64, u64, u32) -> Hresult,
    unmap_gpa_range: unsafe extern "system" fn(Partition, u64, u64) -> Hresult,
    create_virtual_processor: unsafe extern "system" fn(Partition, u32, u32) -> Hresult,
    delete_virtual_processor: unsafe extern "system" fn(Partition, u32) -> Hresult,
    set_virtual_processor_registers: unsafe extern "system" fn(Partition, u32, *const u32, u32, *const RegisterValue) -> Hresult,
    run_virtual_processor: unsafe extern "system" fn(Partition, u32, *mut c_void, u32) -> Hresult,
}

impl Whp {
    fn load() -> Result<Self, Unavailable> {
        let name: Vec<u16> = "WinHvPlatform.dll\0".encode_utf16().collect();
        // System32 alone: a WinHvPlatform.dll anywhere else (the working
        // folder, PATH) is never loaded in its place.
        // SAFETY: LoadLibraryExW of a NUL-terminated wide name.
        let module = unsafe { LoadLibraryExW(name.as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
        if module.is_null() {
            return Err(no("no_whp", "the Windows Hypervisor Platform is not turned on (WinHvPlatform.dll is missing): an administrator turns on the optional feature HypervisorPlatform, then Windows restarts"));
        }
        let find = |symbol: &[u8]| -> Result<unsafe extern "system" fn() -> isize, Unavailable> {
            // SAFETY: GetProcAddress of a NUL-terminated name in the module just loaded.
            unsafe { GetProcAddress(module, symbol.as_ptr()) }.ok_or_else(|| no("no_hardware", format!("WinHvPlatform.dll has no {}", String::from_utf8_lossy(&symbol[..symbol.len() - 1]))))
        };
        macro_rules! entry {
            ($name:literal) => {
                // SAFETY: the documented WinHvPlatform signature for this export.
                unsafe { as_fn(find($name)?) }
            };
        }
        let whp = Whp {
            module,
            get_capability: entry!(b"WHvGetCapability\0"),
            create_partition: entry!(b"WHvCreatePartition\0"),
            setup_partition: entry!(b"WHvSetupPartition\0"),
            delete_partition: entry!(b"WHvDeletePartition\0"),
            set_partition_property: entry!(b"WHvSetPartitionProperty\0"),
            map_gpa_range: entry!(b"WHvMapGpaRange\0"),
            unmap_gpa_range: entry!(b"WHvUnmapGpaRange\0"),
            create_virtual_processor: entry!(b"WHvCreateVirtualProcessor\0"),
            delete_virtual_processor: entry!(b"WHvDeleteVirtualProcessor\0"),
            set_virtual_processor_registers: entry!(b"WHvSetVirtualProcessorRegisters\0"),
            run_virtual_processor: entry!(b"WHvRunVirtualProcessor\0"),
        };
        Ok(whp)
    }
}

/// An export, called as the signature `F` its documentation gives.
///
/// # Safety
/// `F` is a function pointer type matching the export.
unsafe fn as_fn<F: Copy>(f: unsafe extern "system" fn() -> isize) -> F {
    assert_eq!(std::mem::size_of::<F>(), std::mem::size_of_val(&f), "a function pointer");
    // SAFETY: both are function pointers of one size; the caller vouches
    // for the signature.
    unsafe { std::mem::transmute_copy(&f) }
}

impl Drop for Whp {
    fn drop(&mut self) {
        // SAFETY: the module loaded in `load`.
        unsafe { FreeLibrary(self.module) };
    }
}

/// What the probe made, undone in reverse order however it ends.
struct Probe<'a> {
    whp: &'a Whp,
    partition: Partition,
    memory: *mut c_void,
    mapped: bool,
    vcpu: bool,
}

impl Drop for Probe<'_> {
    fn drop(&mut self) {
        // SAFETY: each undoes what was made, once.
        unsafe {
            if self.vcpu {
                (self.whp.delete_virtual_processor)(self.partition, 0);
            }
            if self.mapped {
                (self.whp.unmap_gpa_range)(self.partition, PROBE_GPA, PAGE as u64);
            }
            if !self.partition.is_null() {
                (self.whp.delete_partition)(self.partition);
            }
            if !self.memory.is_null() {
                VirtualFree(self.memory, 0, MEM_RELEASE);
            }
        }
    }
}

fn failed(step: &str, hr: Hresult) -> Unavailable {
    if hr == E_ACCESSDENIED {
        no("not_allowed", format!("{step} was denied (E_ACCESSDENIED): this user may not make a Windows Hypervisor Platform partition"))
    } else {
        no("no_hardware", format!("{step} failed ({:#010x})", hr as u32))
    }
}

/// The Windows Hypervisor Platform runs a guest here: one vCPU stops on a
/// HLT at guest physical 0x1000 in real mode.
pub fn hypervisor() -> Result<(), Unavailable> {
    let whp = Whp::load()?;
    let mut present = [0u8; 8];
    let mut written = 0u32;
    // SAFETY: a capability query into an 8-byte buffer.
    let hr = unsafe { (whp.get_capability)(WHV_CAPABILITY_CODE_HYPERVISOR_PRESENT, present.as_mut_ptr().cast(), present.len() as u32, &mut written) };
    if hr < 0 {
        return Err(failed("WHvGetCapability(HypervisorPresent)", hr));
    }
    if present[..4] == [0; 4] {
        return Err(no("no_whp", "no hypervisor is running: turn on the Windows Hypervisor Platform (administrator, then restart); in a VM, the host must expose nested virtualization"));
    }
    let mut probe = Probe { whp: &whp, partition: std::ptr::null_mut(), memory: std::ptr::null_mut(), mapped: false, vcpu: false };
    // SAFETY: WHP calls on the partition this function makes, with buffers
    // that outlive each call; Probe's drop tears everything down.
    unsafe {
        let hr = (whp.create_partition)(&mut probe.partition);
        if hr < 0 {
            return Err(failed("WHvCreatePartition", hr));
        }
        let one = 1u32;
        let hr = (whp.set_partition_property)(probe.partition, WHV_PARTITION_PROPERTY_CODE_PROCESSOR_COUNT, (&raw const one).cast(), 4);
        if hr < 0 {
            return Err(failed("WHvSetPartitionProperty(ProcessorCount)", hr));
        }
        let hr = (whp.setup_partition)(probe.partition);
        if hr < 0 {
            return Err(failed("WHvSetupPartition", hr));
        }
        probe.memory = VirtualAlloc(std::ptr::null(), PAGE, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        if probe.memory.is_null() {
            return Err(no("no_hardware", format!("VirtualAlloc: {}", std::io::Error::last_os_error())));
        }
        // HLT, then more HLTs.
        std::ptr::write_bytes(probe.memory.cast::<u8>(), 0xf4, PAGE);
        let hr = (whp.map_gpa_range)(probe.partition, probe.memory, PROBE_GPA, PAGE as u64, WHV_MAP_GPA_RANGE_FLAG_RWX);
        if hr < 0 {
            return Err(failed("WHvMapGpaRange", hr));
        }
        probe.mapped = true;
        let hr = (whp.create_virtual_processor)(probe.partition, 0, 0);
        if hr < 0 {
            return Err(failed("WHvCreateVirtualProcessor", hr));
        }
        probe.vcpu = true;
        let names = [WHV_X64_REGISTER_CS, WHV_X64_REGISTER_RIP, WHV_X64_REGISTER_RFLAGS];
        let values = [segment(0, 0xffff, 0, 0x9b), RegisterValue([PROBE_GPA, 0]), RegisterValue([2, 0])];
        let hr = (whp.set_virtual_processor_registers)(probe.partition, 0, names.as_ptr(), names.len() as u32, values.as_ptr());
        if hr < 0 {
            return Err(failed("WHvSetVirtualProcessorRegisters", hr));
        }
        // WHV_RUN_VP_EXIT_CONTEXT: its exit reason first; room to spare.
        #[repr(C, align(16))]
        struct Exit([u8; 1024]);
        let mut exit = Exit([0; 1024]);
        let hr = (whp.run_virtual_processor)(probe.partition, 0, exit.0.as_mut_ptr().cast(), exit.0.len() as u32);
        if hr < 0 {
            return Err(failed("WHvRunVirtualProcessor", hr));
        }
        let reason = u32::from_le_bytes([exit.0[0], exit.0[1], exit.0[2], exit.0[3]]);
        if reason != WHV_RUN_VP_EXIT_REASON_X64_HALT {
            return Err(no("no_hardware", format!("the probe's vCPU stopped for exit reason {reason:#x}, not X64Halt (8)")));
        }
    }
    drop(probe);
    Ok(())
}

/// `pill-vm-krun probe --whp-only`: the Windows Hypervisor Platform alone,
/// without the confinement `probe` also asks for. A diagnostic.
pub fn probe_whp_only() -> ! {
    let started = std::time::Instant::now();
    let found = hypervisor();
    let ms = started.elapsed().as_millis() as u64;
    let said = match found {
        Ok(()) => json!({ "available": true, "reason": null, "code": null, "ms": ms }),
        Err(why) => json!({ "available": false, "reason": why.reason, "code": why.code, "ms": ms }),
    };
    println!("{said}");
    std::process::exit(0)
}

// MARK: boot

/// The overlays this process holds, locked until it ends.
static OVERLAYS: OnceLock<Mutex<Vec<File>>> = OnceLock::new();

/// Where the overlay's lock is: one byte far past the end of any disk.
/// Windows byte-range locks are mandatory: a lock over the disk's own bytes
/// (what `File::try_lock` takes, the whole file) would refuse libkrun's I/O
/// through its own handle on the overlay (ERROR_LOCK_VIOLATION). A byte
/// past the end of the file can be locked, and no read or write reaches it.
pub const OVERLAY_LOCK_AT: u64 = 0x7fff_ffff_ffff_fffe;

/// How long a held overlay lock is waited for: Windows lets go of a dead
/// process's byte-range locks a moment after it ends, so a VM booted again
/// at once (its helper just stopped) may find the last one's lock still
/// there. Tried again every OVERLAY_LOCK_STEP until then.
pub const OVERLAY_LOCK_WAIT: std::time::Duration = std::time::Duration::from_millis(500);
const OVERLAY_LOCK_STEP: std::time::Duration = std::time::Duration::from_millis(25);

/// Takes the overlay for this VM alone: a second helper given the same
/// overlay is refused instead of two guests writing one disk. Held until the
/// process ends (Windows lets go of a dead process's locks a moment after;
/// a lock still held is tried again for OVERLAY_LOCK_WAIT).
pub fn lock_overlay(overlay: &CString) -> Result<(), String> {
    let path = overlay.to_str().map_err(|_| "the overlay's path is not UTF-8".to_owned())?;
    let file = lock_overlay_file(Path::new(path), OVERLAY_LOCK_WAIT)?;
    OVERLAYS.get_or_init(|| Mutex::new(Vec::new())).lock().unwrap_or_else(std::sync::PoisonError::into_inner).push(file);
    Ok(())
}

/// The overlay at `path`, opened and locked, waiting up to `wait` for a
/// lock another handle holds.
pub fn lock_overlay_file(path: &Path, wait: std::time::Duration) -> Result<File, String> {
    let file = std::fs::OpenOptions::new().read(true).open(path).map_err(|e| format!("the overlay: {e}"))?;
    let until = std::time::Instant::now() + wait;
    loop {
        // SAFETY: a zeroed OVERLAPPED is valid; only its offset is set.
        let mut at: OVERLAPPED = unsafe { std::mem::zeroed() };
        at.Anonymous.Anonymous.Offset = OVERLAY_LOCK_AT as u32;
        at.Anonymous.Anonymous.OffsetHigh = (OVERLAY_LOCK_AT >> 32) as u32;
        // SAFETY: an exclusive, non-waiting lock of one byte on the handle
        // just opened, with an OVERLAPPED that outlives the call.
        if unsafe { LockFileEx(file.as_raw_handle() as HANDLE, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &mut at) } != 0 {
            return Ok(file);
        }
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() != Some(ERROR_LOCK_VIOLATION as i32) {
            return Err(format!("locking the overlay: {err}"));
        }
        if std::time::Instant::now() >= until {
            return Err("the VM's overlay is in use by another VM".into());
        }
        std::thread::sleep(OVERLAY_LOCK_STEP);
    }
}

/// Whether pill-node closed its end of the frames (it ended): the pipe is
/// broken with nothing left to read. A request waiting there is left for
/// later; input that is no pipe is never taken for closed.
pub fn input_closed(input: &File) -> bool {
    let mut waiting = 0u32;
    // SAFETY: a peek at a handle this process owns, reading nothing.
    let peeked = unsafe { PeekNamedPipe(input.as_raw_handle() as HANDLE, std::ptr::null_mut(), 0, std::ptr::null_mut(), &mut waiting, std::ptr::null_mut()) };
    if peeked != 0 {
        return false;
    }
    // SAFETY: the calling thread's last error, read at once.
    let err = unsafe { GetLastError() };
    (err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED) && waiting == 0
}

/// An AF_UNIX socket path Windows takes: absolute, no longer than
/// SOCKET_PATH_MOST bytes.
pub fn socket_path_fits(what: &str, path: &str) -> Result<(), String> {
    if !Path::new(path).is_absolute() {
        return Err(format!("{what} is not a full path: {path}"));
    }
    if path.len() > SOCKET_PATH_MOST {
        return Err(format!("{what} is {} bytes, over the {SOCKET_PATH_MOST} an AF_UNIX socket path may have on Windows: {path}", path.len()));
    }
    Ok(())
}

/// Whether a socket is at `path`: AF_UNIX sockets are reparse points that a
/// followed stat cannot open, so the link itself is looked at.
pub fn socket_exists(path: &str) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

/// The job object the network process runs in: closed (with this process,
/// however it ends), it ends the network process too.
static JOB: OnceLock<usize> = OnceLock::new();

fn kill_on_close_job() -> Result<HANDLE, String> {
    if let Some(job) = JOB.get() {
        return Ok(*job as HANDLE);
    }
    // SAFETY: an unnamed job object with default security.
    let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if job.is_null() {
        return Err(format!("CreateJobObject: {}", std::io::Error::last_os_error()));
    }
    // SAFETY: a zeroed limit structure is valid; only the flag is set.
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: the job just made and a structure of the size given.
    if unsafe { SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const limits).cast(), std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32) } == 0 {
        let err = std::io::Error::last_os_error();
        // SAFETY: the job made above.
        unsafe { CloseHandle(job) };
        return Err(format!("SetInformationJobObject: {err}"));
    }
    let _ = JOB.set(job as usize);
    Ok(job)
}

/// The arguments pill-vm-net.exe is started with (`--unix-stream`: Windows
/// has no datagram socketpair). It watches its parent itself.
pub fn net_args(socket: &str, mac: &str, lan: bool, tailnet: bool, log: &str) -> Vec<String> {
    vec!["--unix-stream".to_owned(), socket.to_owned(), "--mac".to_owned(), mac.to_owned(), format!("--lan={lan}"), format!("--tailnet={tailnet}"), "--log".to_owned(), log.to_owned()]
}

/// The only variables pill-vm-net.exe keeps: Winsock and the resolver need
/// SystemRoot (and WINDIR) to start. Both name Windows' own folder.
pub const NET_ENV: &[&str] = &["SystemRoot", "WINDIR"];

/// Starts pill-vm-net.exe for the VM's network device: it listens on an
/// AF_UNIX stream socket beside its log, which libkrun connects to. Returns
/// the socket's path, once it is there. Run by the supervisor: the confined
/// VMM starts no program.
fn start_network(net: &Value) -> Result<String, String> {
    let program = text(net, "program")?;
    if !Path::new(program).is_absolute() || !Path::new(program).is_file() {
        return Err(format!("the network program was not found: {program}"));
    }
    let log = text(net, "log")?;
    let mac = text(net, "mac")?;
    let socket = Path::new(log).parent().ok_or("the network log has no folder")?.join("net.sock");
    let socket = socket.to_str().ok_or("the network socket's path is not UTF-8")?.to_owned();
    socket_path_fits("the network socket", &socket)?;
    if socket_exists(&socket) {
        std::fs::remove_file(&socket).map_err(|e| format!("a stale network socket {socket}: {e}"))?;
    }
    let job = kill_on_close_job()?;
    let mut command = std::process::Command::new(program);
    command.args(net_args(&socket, mac, net["lan"].as_bool().unwrap_or(true), net["tailnet"].as_bool().unwrap_or(false), log)).env_clear().stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null());
    // From Windows, not this process's environment: pill-node leaves it empty.
    let windows = confine::windows_folder()?;
    for name in NET_ENV {
        command.env(name, &windows);
    }
    let mut child = command.spawn().map_err(|e| format!("the network process did not start: {e}"))?;
    // SAFETY: the job above and the child's own process handle.
    if unsafe { AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) } == 0 {
        let err = std::io::Error::last_os_error();
        let _ = child.kill();
        return Err(format!("the network process could not be tied to the helper: {err}"));
    }
    let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while !socket_exists(&socket) {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("the network process ended before it listened ({status}; see {log})"));
        }
        if std::time::Instant::now() >= until {
            let _ = child.kill();
            return Err(format!("the network process did not listen on {socket} in 5 seconds (see {log})"));
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    Ok(socket)
}

/// Ends pill-vm-net, if it was started.
fn end_network() {
    if let Some(job) = JOB.get() {
        // SAFETY: the job this process made and never closes.
        unsafe { TerminateJobObject(*job as HANDLE, 0) };
    }
}

/// Pill's kernel command line as appended to libkrun's own (on Windows:
/// `reboot=k panic=-1 panic_print=0 nomodule console=hvc0
/// rootfstype=virtiofs rw quiet no_timer_check`), which v2.0.0's krunfw
/// payload always starts from. The kernel takes the last of `root=`,
/// `rootfstype=` and `ro`/`rw`, so Pill's own win. Pill's `console=` is
/// dropped: libkrun's `console=hvc0` already names the virtio console port
/// `configure` adds (libkrun rewrites `console=` only when told to, with
/// `krun_vmm_builder_kernel_console`, which pill-vm-krun does not call).
pub fn appended_cmdline(cmdline: &str) -> String {
    cmdline.split_whitespace().filter(|word| !word.starts_with("console=")).collect::<Vec<_>>().join(" ")
}

/// A file opened for the VM for as long as the process lives (libkrun
/// borrows the handle until the VMM exits).
fn kept_handle(file: File) -> ffi::HANDLE {
    file.into_raw_handle().cast()
}

/// Loads libkrun (`krun.dll`, beside this helper) before its first call.
/// It is delay-loaded (`build.rs`), and a delay-load that fails raises an
/// SEH exception (0xC06D007E, or 0xC06D007F for a missing export) that
/// ends the helper with no reply frame. Loaded here first, a missing
/// krun.dll, one whose own imports do not load (WinHvPlatform.dll and
/// WinHvEmulation.dll, without the optional feature), or one without every
/// function pill-vm-krun calls (`ffi::IMPORTS`) is a clean error instead;
/// the delay-load then finds the module already loaded (a module name
/// already loaded is used wherever it came from). Never freed: the helper
/// is libkrun's until it ends.
pub fn load_libkrun() -> Result<(), String> {
    let here = std::env::current_exe().map_err(|e| format!("where pill-vm-krun.exe is: {e}"))?;
    load_libkrun_from(&here.with_file_name("krun.dll"))
}

/// Has this process look for DLLs it loads by name in its own folder and
/// System32 only: never the working folder or PATH. libkrun loads
/// `libkrunfw.dll` by name (libloading), after `load_libkrun_from` has
/// loaded it by full path; this keeps any other by-name load as narrow.
pub fn dll_search_order() {
    // SAFETY: a process-wide setting, made before any thread or DLL load.
    if unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32) } == 0 {
        log(&format!("SetDefaultDllDirectories: {}", std::io::Error::last_os_error()));
    }
}

/// `load_libkrun` for the krun.dll at `dll` (a full path), and the
/// libkrunfw.dll beside it.
pub fn load_libkrun_from(dll: &Path) -> Result<(), String> {
    let wide: Vec<u16> = dll.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: LoadLibraryExW of a NUL-terminated full path. krun.dll's own
    // imports resolve from its folder and System32 only: never the working
    // folder or PATH, where a planted WinHvPlatform.dll could wait while
    // the optional feature is off.
    let module = unsafe { LoadLibraryExW(wide.as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32) };
    if module.is_null() {
        let err = std::io::Error::last_os_error();
        return Err(format!(
            "libkrun did not load ({}): krun.dll, or a DLL it needs (WinHvPlatform.dll or WinHvEmulation.dll, from the optional feature HypervisorPlatform), is missing or did not load: {err}",
            dll.display()
        ));
    }
    let missing: Vec<_> = ffi::IMPORTS
        .iter()
        // SAFETY: GetProcAddress of a NUL-terminated name in the module just loaded.
        .filter(|name| unsafe { GetProcAddress(module, name.as_ptr().cast()) }.is_none())
        .map(|name| name.to_string_lossy())
        .collect();
    if !missing.is_empty() {
        return Err(format!("{} is not the libkrun v2.0.0 pill-vm-krun was built for: it has no {}", dll.display(), missing.join(", ")));
    }
    // libkrun loads its kernel provider by name (`libloading`'s
    // `Library::new("libkrunfw.dll")`, the default search order, which has
    // the working folder and PATH). Loaded here first by full path, the name
    // is found already loaded: never another libkrunfw.dll.
    let krunfw = dll.with_file_name("libkrunfw.dll");
    let wide: Vec<u16> = krunfw.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: LoadLibraryExW of a NUL-terminated full path, never freed.
    if unsafe { LoadLibraryExW(wide.as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32) }.is_null() {
        return Err(format!("the kernel provider did not load ({}): {}", krunfw.display(), std::io::Error::last_os_error()));
    }
    Ok(())
}

/// Builds the VM for `params` with libkrun v2.0.0: the VMM, and the exec
/// socket's path. Run by the confined worker, which starts no program (its
/// network socket comes from the supervisor, `network.socket`).
fn configure(params: &Value) -> Result<(ffi::KrunVmm, String), String> {
    load_libkrun()?;
    let path = |key: &str| -> Result<String, String> {
        let path = text(params, key)?;
        if !Path::new(path).is_absolute() || !Path::new(path).is_file() {
            return Err(format!("{key} not found: {path}"));
        }
        Ok(path.to_owned())
    };
    let kernel = path("kernel")?;
    if kernel_format(params)? != ffi::KRUN_KERNEL_FORMAT_ELF {
        return Err("on Windows the kernel is an x86_64 ELF vmlinux (pill-krunfw lays it out)".into());
    }
    if params["initrd"].as_str().is_some_and(|s| !s.is_empty()) {
        return Err("an initrd is not supported on Windows: libkrun boots the kernel pill-krunfw gives, without one".into());
    }
    let rootfs = path("rootfs")?;
    let overlay = path("overlay")?;
    lock_overlay(&CString::new(overlay.as_str()).map_err(|_| "the overlay's path has a NUL in it")?)?;
    let exec_socket = text(params, "exec_socket")?.to_owned();
    socket_path_fits("the exec socket", &exec_socket)?;
    let port = number(params, "guest_port")?;
    let port = u32::try_from(port).ok().filter(|p| *p > 0).ok_or("guest_port is out of range")?;
    let most = std::thread::available_parallelism().map_or(1, std::num::NonZero::get).clamp(1, 255) as u64;
    let cpus = number(params, "cpus")?.clamp(1, most) as u8;
    let memory = number(params, "memory_mb")?.clamp(256, u64::from(u32::MAX)) as u32;
    let mut shares = Vec::new();
    for (n, share) in params["shares"].as_array().map(Vec::as_slice).unwrap_or_default().iter().enumerate() {
        let tag = share["tag"].as_str().unwrap_or_default();
        if !valid_tag(tag) {
            return Err(format!("share {n}'s tag {tag:?} is not valid"));
        }
        let dir = share["path"].as_str().unwrap_or_default();
        if !Path::new(dir).is_absolute() || !Path::new(dir).is_dir() {
            return Err(format!("shared folder not found: {dir}"));
        }
        shares.push((tag.to_owned(), dir.to_owned(), share["read_only"].as_bool().unwrap_or(false)));
    }
    let ro_tags: Vec<&str> = shares.iter().filter(|(_, _, read_only)| *read_only).map(|(tag, _, _)| tag.as_str()).collect();
    let cmdline = with_ro_shares_cmdline(&appended_cmdline(params["cmdline"].as_str().unwrap_or_default()), &ro_tags);
    // pill-krunfw (libkrunfw.dll) reads the kernel from here when libkrun
    // asks it, in `krun_payload_load_krunfw`.
    // SAFETY: one thread runs yet; nothing reads the environment meanwhile.
    unsafe { std::env::set_var("PILL_KRUNFW_KERNEL", &kernel) };
    let mut err: ffi::KrunError = std::ptr::null_mut();
    macro_rules! call {
        ($what:expr, $e:expr) => {{
            err = std::ptr::null_mut();
            let rc = $e;
            ffi::check($what, rc, err)?
        }};
    }
    macro_rules! make {
        ($what:expr, $e:expr) => {{
            err = std::ptr::null_mut();
            let handle = $e;
            ffi::made($what, handle, err)?
        }};
    }
    // SAFETY: libkrun's C API as the header gives it. Every string and path
    // borrowed below outlives its call; handles are given away only to the
    // calls that consume them.
    unsafe {
        // The log to stderr, warnings and up: a null target is None, libkrun's
        // default (stderr, which `serve` keeps clear of the frames). Not
        // INVALID_HANDLE_VALUE: that crosses as a real handle, the process's
        // own pseudo-handle, and every line written to it is lost.
        let _ = ffi::check("krun_init_log", ffi::krun_init_log(std::ptr::null_mut(), ffi::KRUN_LOG_LEVEL_WARN, ffi::KRUN_LOG_STYLE_AUTO, 0, &mut err), err);
        let builder = ffi::krun_vmm_builder_new();
        if builder.is_null() {
            return Err("krun_vmm_builder_new: libkrun made nothing".into());
        }
        call!("the vCPUs", ffi::krun_vmm_builder_vcpus(builder, cpus, &mut err));
        call!("the memory", ffi::krun_vmm_builder_ram_mib(builder, memory, &mut err));
        // A guest that resets (a panic: panic=-1 with reboot=k) ends the
        // helper with 1, a guest that powers off with 0.
        ffi::krun_vmm_builder_reset_exit_code(builder, 1);
        // Devices go on the PCI bus (virtio-pci with MSI-X on WHP), which
        // needs ACPI.
        call!("ACPI", ffi::krun_vmm_builder_acpi(builder, true, &mut err));
        let devices = ffi::krun_pci_device_manager_new();
        if devices.is_null() {
            return Err("krun_pci_device_manager_new: libkrun made nothing".into());
        }
        // The root (vda) read only and shared by every VM, the VM's own
        // overlay (vdb) read-write: the image's init expects them so.
        let root = make!("the root disk", ffi::krun_block_device_new(ffi::s("root"), ffi::p(&rootfs), ffi::KRUN_DISK_FORMAT_RAW, &mut err));
        ffi::krun_block_device_set_read_only(root, true);
        ffi::krun_device_manager_add(devices, root);
        let disk = make!("the overlay disk", ffi::krun_block_device_new(ffi::s("overlay"), ffi::p(&overlay), ffi::KRUN_DISK_FORMAT_RAW, &mut err));
        ffi::krun_device_manager_add(devices, disk);
        for (tag, dir, read_only) in &shares {
            let what = format!("share {tag}");
            let fs = if *read_only { make!(&what, ffi::krun_fs_device_new_read_only(ffi::s(tag), ffi::p(dir), &mut err)) } else { make!(&what, ffi::krun_fs_device_new(ffi::s(tag), ffi::p(dir), &mut err)) };
            // No DAX window: the guest's page cache stays the guest's. In
            // libkrun 2.0 that is the default; setting one, even of 0
            // bytes, asks for a shared-memory region, which the PCI bus
            // refuses ("PCI shared-memory regions are not supported yet").
            // NTFS has no POSIX owner: libkrun's default reports every file
            // as root's (0:0, 0755/0644), so the guest's own user could read
            // a share but never write it. Every file is that user's instead,
            // whoever asks, writable unless Windows marks it read-only: the
            // same answer for all, which the guest may keep.
            call!(&what, ffi::krun_fs_device_set_permission_semantics(fs, ffi::KRUN_PERMISSION_SEMANTICS_LINUX_SIMPLIFIED_FIXED_OWNER, &mut err));
            call!(&what, ffi::krun_fs_device_set_fixed_owner(fs, GUEST_USER, GUEST_USER, &mut err));
            call!(&what, ffi::krun_fs_device_set_cache_timeouts(fs, GUEST_KEEPS_MS, GUEST_KEEPS_MS, &mut err));
            ffi::krun_device_manager_add(devices, fs);
        }
        // The network device, through pill-vm-net; none without `network`.
        // The supervisor started it and names its socket.
        if let Some(net) = params.get("network").filter(|n| n.is_object()) {
            let address = mac(text(net, "mac")?)?;
            let socket = match net["socket"].as_str().filter(|s| !s.is_empty()) {
                Some(socket) => {
                    socket_path_fits("the network socket", socket)?;
                    if !socket_exists(socket) {
                        return Err(format!("the network socket is not there: {socket}"));
                    }
                    socket.to_owned()
                }
                None => return Err("the confined VMM starts no program: its network socket comes from the supervisor".into()),
            };
            let dev = make!("the network device", ffi::krun_net_device_new_unixstream_path(ffi::s("net0"), ffi::p(&socket), address.as_ptr(), ffi::COMPAT_NET_FEATURES, 0, &mut err));
            ffi::krun_device_manager_add(devices, dev);
        }
        // One vsock device, with no TSI: the guest's sockets reach nothing
        // outside it. Connections to the exec socket go to the guest's port.
        let vsock = make!("the vsock device", ffi::krun_vsock_device_new(3, 0, &mut err));
        // libkrun makes the socket and refuses one that is there already.
        if socket_exists(&exec_socket) {
            std::fs::remove_file(&exec_socket).map_err(|e| format!("a stale exec socket {exec_socket}: {e}"))?;
        }
        ffi::krun_vsock_device_add_unix_port(vsock, port, ffi::p(&exec_socket), true);
        ffi::krun_device_manager_add(devices, vsock);
        // Free memory the guest reports goes back to the machine.
        err = std::ptr::null_mut();
        let balloon = ffi::krun_balloon_device_new(&mut err);
        match ffi::made("the balloon", balloon, err) {
            Ok(balloon) => {
                ffi::krun_balloon_device_set_free_page_reporting_mode(balloon, ffi::KRUN_FREE_PAGE_REPORTING_MODE_REPLACE);
                ffi::krun_device_manager_add(devices, balloon);
            }
            Err(why) => log(&format!("no free page reporting: {why}")),
        }
        // The console: one virtio console port, the guest's hvc0 (what
        // libkrun's own command line names, `console=hvc0`, and what Pill's
        // kernel drives: it has no 8250 UART driver, so a legacy serial
        // console would stay silent), writing into the console log. It
        // takes no input (a null handle is no input direction).
        if let Some(console) = params["console_log"].as_str().filter(|s| !s.is_empty()) {
            let output = std::fs::OpenOptions::new().create(true).append(true).open(console).map_err(|e| format!("the console log: {e}"))?;
            let ports = ffi::krun_console_device_builder();
            if ports.is_null() {
                return Err("krun_console_device_builder: libkrun made nothing".into());
            }
            let size = ffi::KrunTermSize { cols: 80, rows: 24 };
            err = std::ptr::null_mut();
            let rc = ffi::krun_console_builder_add_inout_port(ports, ffi::s("console"), std::ptr::null_mut(), kept_handle(output), &size, &mut err);
            if let Err(why) = ffi::check("the console log", rc, err) {
                ffi::krun_console_builder_destroy(ports);
                return Err(why);
            }
            let port = make!("the console", ffi::krun_console_builder_build(ports, &mut err));
            ffi::krun_device_manager_add(devices, port);
        }
        ffi::krun_vmm_builder_devices(builder, devices);
        let payload = make!("the kernel (libkrunfw.dll, pill-krunfw)", ffi::krun_payload_load_krunfw(&mut err));
        if !cmdline.is_empty() {
            ffi::krun_payload_append_cmdline(payload, ffi::s(&cmdline));
        }
        ffi::krun_vmm_builder_payload(builder, payload);
        let vmm = make!("the VM", ffi::krun_vmm_builder_build(builder, &mut err));
        Ok((vmm, exec_socket))
    }
}

/// Takes the frames over: they stay on what stdin and stdout were, stdin
/// itself becomes NUL and stdout stderr, so nothing libkrun prints lands in a
/// frame. Returns the frames' input.
fn take_frames() -> File {
    // SAFETY: plain handle calls on this process's own standard streams; the
    // duplicates are owned by the Files made from them.
    let (input, output) = unsafe {
        let process = GetCurrentProcess();
        let mut input: HANDLE = std::ptr::null_mut();
        let mut output: HANDLE = std::ptr::null_mut();
        let ok_in = DuplicateHandle(process, GetStdHandle(STD_INPUT_HANDLE), process, &mut input, 0, 0, DUPLICATE_SAME_ACCESS);
        let ok_out = DuplicateHandle(process, GetStdHandle(STD_OUTPUT_HANDLE), process, &mut output, 0, 0, DUPLICATE_SAME_ACCESS);
        if ok_in == 0 || ok_out == 0 {
            log("could not take over stdin and stdout");
            exit_now(1);
        }
        if let Ok(null) = File::open("NUL") {
            SetStdHandle(STD_INPUT_HANDLE, null.into_raw_handle() as HANDLE);
        }
        SetStdHandle(STD_OUTPUT_HANDLE, GetStdHandle(STD_ERROR_HANDLE));
        (File::from_raw_handle(input.cast()), File::from_raw_handle(output.cast()))
    };
    let _ = OUT.set(Mutex::new(output));
    input
}

/// What this process is to the VM.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    /// `serve`: starts the network and the confined worker, relays.
    Supervisor,
    /// `vmm`: the confined worker, which runs the VM.
    Worker,
}

/// `pill-vm-krun serve` on Windows: the supervisor (see the module). Its
/// `boot` always confines the VMM (and fails
/// closed where that cannot run a VM); `probe` alone asks
/// `confine::available()` (see `supervise`).
pub fn serve() -> ! {
    // What supervisors that died left is not swept here, where the VM would
    // wait for it: pill-node runs `sweep` for that.
    run(take_frames(), Role::Supervisor)
}

/// `pill-vm-krun sweep`: takes back what supervisors that died left (their
/// grants, profiles and ledgers), and says what it did as one line of JSON.
/// `left`: how many are to be tried again; `skipped`: how many were left alone,
/// as their supervisor runs or may.
pub fn sweep() -> ! {
    let done = confine::sweep_orphans();
    println!("{}", json!({ "swept": done.swept, "left": done.left, "skipped": done.skipped, "notes": done.notes }));
    std::process::exit(0)
}

/// `pill-vm-krun vmm`: the confined worker `serve` makes. It refuses to run
/// unless it was made confined.
pub fn vmm() -> ! {
    if let Err(why) = confine::check_confined() {
        log(&why);
        std::process::exit(2);
    }
    let input = take_frames();
    run(input, Role::Worker)
}

// No exit hook here, unlike on Unix: libkrun 2.0 ends the process with
// `_exit` when the guest stops, which runs none. On Windows pill-node learns
// that the VM ended from the helper itself: its frames end (EOF) and its exit
// status says how (0 a power-off, 1 a reset or panic,
// `krun_vmm_builder_reset_exit_code`); the supervisor ends with the worker's.
fn run(mut input: File, role: Role) -> ! {
    loop {
        let Some(request) = read_frame(&mut input) else { exit_now(0) };
        let id = request["id"].clone();
        match request["method"].as_str().unwrap_or_default() {
            "boot" => {
                let params = request["params"].clone();
                if params["restore_from"].as_str().is_some_and(|s| !s.is_empty()) {
                    log("restore_from is ignored: libkrun boots cold");
                }
                match role {
                    Role::Supervisor => supervise(input, id, params),
                    Role::Worker => boot(input, id, &params),
                }
            }
            "stop" => {
                super::reply(&id, json!({}));
                exit_now(0);
            }
            "balloon" | "save" => fail(&id, "the VM is not running"),
            other => fail(&id, &format!("unknown method \"{other}\"")),
        }
    }
}

/// Boots the VM in this process, the confined worker: asked again here, just
/// before a guest could run in it.
fn boot(input: File, id: Value, params: &Value) -> ! {
    if let Err(why) = confine::check_confined() {
        fail(&id, &format!("the VM was not started: its process is not confined ({why})"));
        STOPPING.store(true, Ordering::SeqCst);
        exit_now(1);
    }
    let (vmm, socket) = match configure(params) {
        Ok(done) => done,
        Err(why) => {
            fail(&id, &why);
            STOPPING.store(true, Ordering::SeqCst);
            exit_now(1);
        }
    };
    BOOT_ID.store(id.as_u64().unwrap_or(u64::MAX).max(1), Ordering::SeqCst);
    let boot = id.clone();
    std::thread::Builder::new().name("control".into()).spawn(move || control(input, boot, socket)).expect("a thread");
    let mut err: ffi::KrunError = std::ptr::null_mut();
    // SAFETY: the VMM built above, consumed here. Returns only on an error.
    let rc = unsafe { ffi::krun_vmm_run_and_exit(vmm, &mut err) };
    let why = ffi::check("the VM did not start", rc, err).err().unwrap_or_else(|| "the VM ended".into());
    if BOOT_ID.swap(0, Ordering::SeqCst) != 0 {
        fail(&id, &why);
    } else {
        // `boot` was answered already: this is the only word of why it ended.
        log(&format!("libkrun ended the VM: {why}"));
    }
    STOPPING.store(true, Ordering::SeqCst);
    exit_now(1);
}

/// One frame as it came, and what it says: `Ok(None)` at the end of input
/// between frames; an error for a frame over MOST bytes, one cut short or a
/// read that failed (the worker broke the protocol, or its pipe did).
pub fn read_raw_frame(from: &mut impl Read) -> Result<Option<(Vec<u8>, Value)>, String> {
    let mut head = [0u8; 4];
    let mut got = 0;
    while got < head.len() {
        match from.read(&mut head[got..]) {
            Ok(0) if got == 0 => return Ok(None),
            Ok(0) => return Err("a frame cut short".into()),
            Ok(n) => got += n,
            Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe && got == 0 => return Ok(None),
            Err(e) => return Err(format!("reading a frame: {e}")),
        }
    }
    let len = u32::from_be_bytes(head) as usize;
    if len > MOST {
        return Err(format!("a frame of {len} bytes is too large"));
    }
    let mut frame = vec![0u8; 4 + len];
    frame[..4].copy_from_slice(&head);
    from.read_exact(&mut frame[4..]).map_err(|e| format!("a frame cut short: {e}"))?;
    let value = serde_json::from_slice(&frame[4..]).unwrap_or(Value::Null);
    Ok(Some((frame, value)))
}

/// How long a worker whose frames ended is given to end itself before its
/// job is ended for it.
const WORKER_ENDS_WITHIN_MS: u32 = 10_000;

/// The guest's own user and group, `pill` (`../image/build.sh`), whom every
/// shared file belongs to.
const GUEST_USER: u32 = 1000;

/// How long the guest may keep a name and a file's attributes before it asks
/// again: a change the machine makes to a shared file is seen within this,
/// and what the guest itself changes at once (its kernel forgets what it kept
/// of it). It is asked a file's name and attributes many times over in one
/// `git status`, each a request to the VMM. What it keeps is only what it was
/// already told: every operation is checked again on the machine's own
/// handles, a name that is not there is never kept, and an open of a file the
/// machine has resized since has its size asked for again (libkrun's patch
/// 0009), so that no read of it is cut short, and an open of one it has renamed
/// since has its name asked for again (patch 0010), so that no other file is
/// written. What the guest tells of a file's
/// size (`stat`), and a descriptor it had open already, may be that second old.
const GUEST_KEEPS_MS: u32 = 1000;

/// `object` as one frame.
pub fn frame_of(object: &Value) -> Vec<u8> {
    let body = object.to_string().into_bytes();
    let mut frame = Vec::with_capacity(4 + body.len());
    frame.extend_from_slice(&(body.len() as u32).to_be_bytes());
    frame.extend_from_slice(&body);
    frame
}

/// Phase 3A's N13 from inside a confinement: which of query, read memory,
/// terminate and duplicate-handle rights `OpenProcess` gives on `pid`, or
/// `denied` and the Windows error (ERROR_ACCESS_DENIED when every right was
/// refused with it; else the first other one).
pub fn open_process_rights(pid: u32) -> String {
    use windows_sys::Win32::System::Threading::OpenProcess;
    let rights = [(0x1000u32, "query"), (0x10, "vm_read"), (0x1, "terminate"), (0x40, "dup_handle")];
    let mut opened = Vec::new();
    let mut refused = ERROR_ACCESS_DENIED;
    for (right, name) in rights {
        // SAFETY: a plain open, closed at once.
        let process = unsafe { OpenProcess(right, 0, pid) };
        if process.is_null() {
            // SAFETY: the calling thread's last error, read at once.
            let code = unsafe { GetLastError() };
            if refused == ERROR_ACCESS_DENIED {
                refused = code;
            }
            continue;
        }
        // SAFETY: the handle just opened.
        unsafe { CloseHandle(process) };
        opened.push(name);
    }
    if opened.is_empty() { format!("denied: {}", std::io::Error::from_raw_os_error(refused as i32)) } else { format!("opened: {}", opened.join(",")) }
}

/// Phase 3A's N14 from inside a confinement: whether the interactive window
/// station (`WinSta0`) and the input desktop open. user32 is loaded (from
/// System32) only here: a worker that never asks never loads it. Where it
/// does not load (or lacks an export) nothing was tried: `not measured`.
pub fn desktop_reach() -> serde_json::Value {
    type OpenStation = unsafe extern "system" fn(*const u16, i32, u32) -> *mut c_void;
    type OpenInput = unsafe extern "system" fn(u32, i32, u32) -> *mut c_void;
    type Close = unsafe extern "system" fn(*mut c_void) -> i32;
    let name: Vec<u16> = "user32.dll\0".encode_utf16().collect();
    // SAFETY: a NUL-terminated name, searched for in System32 alone.
    let user32 = unsafe { LoadLibraryExW(name.as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
    if user32.is_null() {
        let why = format!("not measured: user32 did not load: {}", std::io::Error::last_os_error());
        return serde_json::json!({ "winsta0": why, "input_desktop": why });
    }
    // SAFETY: names of user32 exports, cast to their documented signatures.
    let (station, input, close_station, close_desktop) = unsafe {
        (
            GetProcAddress(user32, c"OpenWindowStationW".as_ptr().cast()).map(|f| std::mem::transmute::<unsafe extern "system" fn() -> isize, OpenStation>(f)),
            GetProcAddress(user32, c"OpenInputDesktop".as_ptr().cast()).map(|f| std::mem::transmute::<unsafe extern "system" fn() -> isize, OpenInput>(f)),
            GetProcAddress(user32, c"CloseWindowStation".as_ptr().cast()).map(|f| std::mem::transmute::<unsafe extern "system" fn() -> isize, Close>(f)),
            GetProcAddress(user32, c"CloseDesktop".as_ptr().cast()).map(|f| std::mem::transmute::<unsafe extern "system" fn() -> isize, Close>(f)),
        )
    };
    let tried = |opened: Option<*mut c_void>, close: Option<Close>| match opened {
        None => "not measured: no such export".to_owned(),
        Some(handle) if handle.is_null() => format!("denied: {}", std::io::Error::last_os_error()),
        Some(handle) => {
            if let Some(close) = close {
                // SAFETY: the handle just opened.
                unsafe { close(handle) };
            }
            "ok".to_owned()
        }
    };
    let winsta0: Vec<u16> = "WinSta0\0".encode_utf16().collect();
    // WINSTA_ENUMDESKTOPS | WINSTA_READATTRIBUTES; DESKTOP_READOBJECTS.
    // SAFETY: the exports above, a NUL-terminated name.
    let winsta = tried(station.map(|f| unsafe { f(winsta0.as_ptr(), 0, 0x1 | 0x2) }), close_station);
    // SAFETY: the export above.
    let desktop = tried(input.map(|f| unsafe { f(0, 0, 0x1) }), close_desktop);
    serde_json::json!({ "winsta0": winsta, "input_desktop": desktop })
}

/// Whether Windows ends this process at its first use of a closed handle
/// (strict handle checks). This helper never asks for them: the bypass test
/// records whether its confined worker has them all the same.
pub fn strict_handle_checks() -> Result<bool, String> {
    use windows_sys::Win32::System::Threading::{GetProcessMitigationPolicy, ProcessStrictHandleCheckPolicy};
    let mut flags = 0u32;
    // SAFETY: a policy of one 32-bit word, for this process.
    if unsafe { GetProcessMitigationPolicy(GetCurrentProcess(), ProcessStrictHandleCheckPolicy, (&raw mut flags).cast(), std::mem::size_of_val(&flags)) } == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    // RaiseExceptionOnInvalidHandleReference.
    Ok(flags & 1 != 0)
}

/// What a worker's exit status means, for pill-node's error.
pub fn exit_meaning(code: u32) -> &'static str {
    match code {
        0xC000_0008 => " (STATUS_INVALID_HANDLE: a closed handle was used)",
        0xC000_0142 => " (STATUS_DLL_INIT_FAILED: a DLL could not start in the confinement)",
        0xC000_0135 => " (STATUS_DLL_NOT_FOUND)",
        0xC000_0005 => " (STATUS_ACCESS_VIOLATION)",
        0xC000_0409 => " (STATUS_STACK_BUFFER_OVERRUN: a fail-fast)",
        0xC000_0022 => " (STATUS_ACCESS_DENIED)",
        // libkrun ends with this when the guest resets or panics
        // (`krun_vmm_builder_reset_exit_code`), and so does the worker when
        // libkrun itself cannot go on, which it says before.
        1 => " (the guest reset or panicked, or libkrun could not go on)",
        2 => " (it was not made confined)",
        _ => "",
    }
}

/// How the worker's frames ended.
#[derive(Debug, PartialEq)]
pub struct Relayed {
    /// `boot` was answered.
    pub answered: bool,
    /// Why, where it broke the protocol.
    pub broke: Option<String>,
    /// Whether pill-node still listens.
    pub heard: bool,
}

/// Passes the confined worker's frames on with `to` (false: no one listens),
/// to their end. Its answers alone, by what pill-node takes for one (a
/// number for an `id`): what is said without being asked is this process's to
/// say. pill-node lets a helper that says it is cleaning up run on past its
/// time, which a guest that took the worker over would say to outlive a stop.
pub fn relay(from: &mut impl Read, boot: &Value, mut to: impl FnMut(&[u8]) -> bool) -> Relayed {
    let mut answered = false;
    let mut told = false;
    loop {
        let (frame, said) = match read_raw_frame(from) {
            Ok(Some(frame)) => frame,
            Ok(None) => return Relayed { answered, broke: None, heard: true },
            Err(why) => return Relayed { answered, broke: Some(why), heard: true },
        };
        if said["id"].as_u64().is_none() {
            if !std::mem::replace(&mut told, true) {
                log("the confined VMM said something it was not asked: not passed on");
            }
            continue;
        }
        if said["id"] == *boot && (said.get("result").is_some() || said.get("error").is_some()) {
            answered = true;
        }
        if !to(&frame) {
            return Relayed { answered, broke: None, heard: false };
        }
    }
}

/// The supervisor's `boot`: pill-vm-net here (it is the VM's way out, under
/// its own policy, outside the confinement), the VMM in the confined worker,
/// the boot request and every frame after it relayed to it, its frames
/// relayed back. When it ends, its grants go, and the supervisor ends with
/// its status; a worker that ended before `boot` was answered is reported
/// as `boot`'s error.
///
/// `boot` does not ask `confine::available()`: it always confines, and
/// `spawn` fails closed (before anything is made) where this Windows does not
/// grant the worker's `hypervisorPlatform` capability the hypervisor's device.
/// `available()` is that same check, which `probe` reports.
///
/// Every way out goes through `finish`, which ends the worker (its job) and
/// takes its grants and profile away first: `exit_now` runs no destructor.
fn supervise(input: File, id: Value, mut params: Value) -> ! {
    fn give_up(id: &Value, why: String) -> ! {
        fail(id, &why);
        STOPPING.store(true, Ordering::SeqCst);
        exit_now(1)
    }
    /// Says `event` to pill-node, if it still listens: one that is gone does
    /// not end the clean-up (as `write_frame` would).
    fn say(event: &Value) {
        if let Some(out) = OUT.get() {
            let mut out = out.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let _ = out.write_all(&frame_of(event)).and_then(|()| out.flush());
        }
    }
    /// Ends the worker if it still runs, cleans up after it, then ends
    /// this process with `code`. The VM and its network are over before
    /// `cleaning` is said: from then on pill-node may boot it again.
    fn finish(worker: &mut confine::Confined, code: i32) -> ! {
        STOPPING.store(true, Ordering::SeqCst);
        let over = worker.end_process();
        end_network();
        if over {
            say(&json!({ "event": "cleaning" }));
        } else {
            // Not said to be over: pill-node ends this process on time, and
            // the worker's job with it.
            log("the confined VMM did not end when told to");
        }
        let started = std::time::Instant::now();
        let left = worker.end();
        for why in &left {
            log(&format!("confinement cleanup: {why}"));
        }
        log(&format!("confinement cleanup took {} ms", started.elapsed().as_millis()));
        say(&json!({ "event": "cleaned", "left": left.len() }));
        exit_now(code)
    }
    let mut reach = reach(&params);
    if let Some(net) = params.get("network").filter(|n| n.is_object()).cloned() {
        let socket = start_network(&net).unwrap_or_else(|why| give_up(&id, why));
        reach.sockets.push(socket.clone().into());
        params["network"] = json!({ "socket": socket, "mac": net["mac"] });
    }
    // A spawn that fails cleans up after itself (its Confined is dropped).
    let mut worker = confine::spawn(&reach, &["vmm"], confine::Mode::AppContainer, confine::WORKER_LPAC).unwrap_or_else(|why| give_up(&id, format!("the VM was not started: its VMM could not be confined ({why})")));
    let (Some(mut to_worker), Some(mut from_worker)) = (worker.take_stdin(), worker.take_stdout()) else {
        fail(&id, "the confined VMM has no pipes");
        finish(&mut worker, 1)
    };
    if to_worker.write_all(&frame_of(&json!({ "id": id, "method": "boot", "params": params }))).is_err() {
        let code = worker.wait_for(WORKER_ENDS_WITHIN_MS).unwrap_or(1);
        fail(&id, &format!("the VM's confined process ended before it booted (exit {code:#x}{})", exit_meaning(code)));
        finish(&mut worker, 1)
    }
    // pill-node's frames from here on, as they come; at their end the
    // worker's input ends too, and it stops as pill-vm-krun does.
    std::thread::Builder::new()
        .name("relay".into())
        .spawn(move || {
            let mut input = input;
            let _ = std::io::copy(&mut input, &mut to_worker);
        })
        .expect("a thread");
    let Relayed { answered, broke, heard } = relay(&mut from_worker, &id, |frame| {
        let Some(out) = OUT.get() else { return false };
        let mut out = out.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        out.write_all(frame).and_then(|()| out.flush()).is_ok()
    });
    if !heard {
        // pill-node is gone: so is the VM.
        finish(&mut worker, 1);
    }
    // A worker that broke the protocol is ended at once; one whose frames
    // ended is given a moment to end itself, then ended.
    let code = match &broke {
        Some(why) => {
            log(&format!("the confined VMM broke the frames ({why}): ending it"));
            None
        }
        None => worker.wait_for(WORKER_ENDS_WITHIN_MS),
    };
    let how = code.map_or_else(|| "it was ended".to_owned(), |code| format!("exit {code:#x}{}", exit_meaning(code)));
    if !answered {
        fail(&id, &format!("the VM's confined process ended before it booted ({how})"));
    } else if code != Some(0) {
        // `boot` was answered: this process ends with 1 whatever the worker's
        // status, so the status is told here.
        log(&format!("the VM ended: its confined process ended ({how})"));
    }
    finish(&mut worker, if code == Some(0) { 0 } else { 1 })
}

// MARK: AF_UNIX, for `try-confined`

/// A listening AF_UNIX stream socket at `path` (made by the
/// `try-confined` supervisor, as pill-vm-net makes its own), kept open
/// until the returned socket is closed (`af_unix_close`).
pub fn af_unix_listen(path: &str) -> Result<usize, String> {
    use windows_sys::Win32::Networking::WinSock::{SOCKET_ERROR, bind, listen};
    let (socket, address) = af_unix_socket(path)?;
    // SAFETY: a socket just made and an address of its size.
    unsafe {
        if bind(socket, (&raw const address).cast(), std::mem::size_of_val(&address) as i32) == SOCKET_ERROR || listen(socket, 1) == SOCKET_ERROR {
            let why = wsa_error("bind/listen");
            af_unix_close(socket);
            return Err(why);
        }
    }
    Ok(socket)
}

/// Connects to the AF_UNIX socket at `path` and lets go.
pub fn af_unix_connect(path: &str) -> Result<(), String> {
    use windows_sys::Win32::Networking::WinSock::{SOCKET_ERROR, connect};
    let (socket, address) = af_unix_socket(path)?;
    // SAFETY: as in af_unix_listen.
    let rc = unsafe { connect(socket, (&raw const address).cast(), std::mem::size_of_val(&address) as i32) };
    let why = (rc == SOCKET_ERROR).then(|| wsa_error("connect"));
    af_unix_close(socket);
    why.map_or(Ok(()), Err)
}

/// Binds an AF_UNIX socket at `path` (as libkrun binds the exec socket) and
/// lets go, removing the file.
pub fn af_unix_bind(path: &str) -> Result<(), String> {
    let socket = af_unix_listen(path)?;
    af_unix_close(socket);
    let _ = std::fs::remove_file(path);
    Ok(())
}

pub fn af_unix_close(socket: usize) {
    // SAFETY: a socket this process made.
    unsafe { windows_sys::Win32::Networking::WinSock::closesocket(socket) };
}

fn wsa_error(what: &str) -> String {
    // SAFETY: the calling thread's last Winsock error.
    let code = unsafe { windows_sys::Win32::Networking::WinSock::WSAGetLastError() };
    format!("{what}: {}", std::io::Error::from_raw_os_error(code))
}

fn af_unix_socket(path: &str) -> Result<(usize, windows_sys::Win32::Networking::WinSock::SOCKADDR_UN), String> {
    use windows_sys::Win32::Networking::WinSock::{AF_UNIX, INVALID_SOCKET, SOCK_STREAM, SOCKADDR_UN, WSADATA, WSAStartup, socket};
    socket_path_fits("the socket", path)?;
    // SAFETY: WSAStartup into a zeroed WSADATA; one more reference is harmless.
    let mut data: WSADATA = unsafe { std::mem::zeroed() };
    if unsafe { WSAStartup(0x0202, &mut data) } != 0 {
        return Err(wsa_error("WSAStartup"));
    }
    // SAFETY: a plain socket call.
    let made = unsafe { socket(i32::from(AF_UNIX), SOCK_STREAM, 0) };
    if made == INVALID_SOCKET {
        return Err(wsa_error("socket(AF_UNIX)"));
    }
    let mut address = SOCKADDR_UN { sun_family: AF_UNIX, sun_path: [0; 108] };
    for (to, from) in address.sun_path.iter_mut().zip(path.bytes()) {
        *to = from as i8;
    }
    Ok((made, address))
}
