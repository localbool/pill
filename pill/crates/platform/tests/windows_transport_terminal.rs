//! Named pipes and pseudo-consoles on a real Windows machine (W1e): built
//! on Linux with `cargo xwin test --no-run --target x86_64-pc-windows-msvc
//! -p pill-platform`, run on Windows 11 as an ordinary user.
#![cfg(windows)]

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use pill_platform::terminal::windows as term;
use pill_platform::transport::windows as pipes;
use pill_platform::transport::Endpoint;
use pill_platform::{PlatformCapability, Seam};

fn unique(purpose: &str) -> Endpoint {
    static N: AtomicU32 = AtomicU32::new(0);
    pipes::endpoint(purpose, &format!("test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed))).unwrap()
}

fn os(words: &[&str]) -> Vec<OsString> {
    words.iter().map(OsString::from).collect()
}

/// Whether a process of this id still runs: opened for a limited query
/// and its exit code still `STILL_ACTIVE` (no `tasklist`, which a network
/// logon may not run).
fn alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: a handle opened here, closed once; a plain out-parameter.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(process, &mut code);
        CloseHandle(process);
        ok != 0 && code == STILL_ACTIVE as u32
    }
}

/// The processes whose parent is `pid`, from a ToolHelp snapshot (no WMI,
/// which a network logon may not reach).
fn children(pid: u32) -> Vec<u32> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let mut found = Vec::new();
    // SAFETY: a snapshot handle opened here, closed once; the entry is
    // sized as the calls require.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return found;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                if entry.th32ParentProcessID == pid {
                    found.push(entry.th32ProcessID);
                }
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
    }
    found
}

#[test]
fn the_built_seams_are_available() {
    for seam in [Seam::SealedRoot, Seam::Transport, Seam::Terminal] {
        assert_eq!(seam.capability(), PlatformCapability::Available, "{seam:?}");
    }
}

#[test]
fn a_pipe_name_is_the_same_for_one_path_however_spelled() {
    let a = pipes::endpoint_for_path("shim", Path::new(r"C:\Users\Ana\AppData\Local\Pill\shims\a.sock")).unwrap();
    let b = pipes::endpoint_for_path("shim", Path::new(r"\\?\c:\users\ana\appdata\local\pill\shims\a.sock")).unwrap();
    assert_eq!(a, b);
    let deep = format!(r"C:\{}\x.sock", "very-deep-folder\\".repeat(40));
    let c = pipes::endpoint_for_path("shim", Path::new(&deep)).unwrap();
    assert_eq!(c.as_os_str().len(), a.as_os_str().len(), "fixed length, any depth");
    assert!(pipes::endpoint_for_path("shim", Path::new("relative.sock")).is_err());
}

#[test]
fn a_client_and_server_talk_and_a_second_bind_is_refused() {
    let endpoint = unique("t-bind");
    let listener = pipes::bind(&endpoint).unwrap();
    let err = pipes::bind(&endpoint).err().expect("the name is held");
    assert_eq!(err.kind(), std::io::ErrorKind::AddrInUse, "{err}");
    let server = std::thread::spawn(move || {
        let stream = listener.accept().unwrap();
        let mut line = String::new();
        BufReader::new(stream.try_clone().unwrap()).read_line(&mut line).unwrap();
        (&stream).write_all(format!("echo {line}").as_bytes()).unwrap();
        // A second client of the same server, after the first.
        let second = listener.accept().unwrap();
        (&second).write_all(b"second\n").unwrap();
    });
    let client = pipes::connect(&endpoint, Duration::from_secs(5)).unwrap();
    (&client).write_all(b"hi\n").unwrap();
    let mut answer = String::new();
    BufReader::new(client.try_clone().unwrap()).read_line(&mut answer).unwrap();
    assert_eq!(answer, "echo hi\n");
    let second = pipes::connect(&endpoint, Duration::from_secs(5)).unwrap();
    let mut said = String::new();
    BufReader::new(second).read_line(&mut said).unwrap();
    assert_eq!(said, "second\n");
    server.join().unwrap();
    assert_eq!(pipes::connect(&unique("t-none"), Duration::from_secs(1)).err().unwrap().kind(), std::io::ErrorKind::NotFound);
}

#[test]
fn one_thread_reads_while_another_writes_on_the_same_pipe() {
    let endpoint = unique("t-duplex");
    let listener = pipes::bind(&endpoint).unwrap();
    const SIZE: usize = 4 << 20;
    let server = std::thread::spawn(move || {
        let stream = listener.accept().unwrap();
        // Echo everything back as it comes.
        let mut reader = stream.try_clone().unwrap();
        let mut buf = vec![0u8; 64 * 1024];
        let mut total = 0;
        while total < SIZE {
            let n = reader.read(&mut buf).unwrap();
            assert!(n > 0);
            (&stream).write_all(&buf[..n]).unwrap();
            total += n;
        }
    });
    let client = pipes::connect(&endpoint, Duration::from_secs(5)).unwrap();
    let writer = client.try_clone().unwrap();
    let sent: Vec<u8> = (0..SIZE).map(|i| (i % 251) as u8).collect();
    let to_send = sent.clone();
    // Both at once: more than the pipe's buffers hold, so neither could
    // finish if a read and a write on one pipe waited on each other.
    let writing = std::thread::spawn(move || (&writer).write_all(&to_send).unwrap());
    let mut got = Vec::with_capacity(SIZE);
    let mut reader = client.try_clone().unwrap();
    let mut buf = vec![0u8; 64 * 1024];
    while got.len() < SIZE {
        let n = reader.read(&mut buf).unwrap();
        assert!(n > 0);
        got.extend_from_slice(&buf[..n]);
    }
    writing.join().unwrap();
    server.join().unwrap();
    assert!(got == sent, "every byte came back in order");
}

#[test]
fn a_read_times_out_and_the_pipe_still_works() {
    let endpoint = unique("t-timeout");
    let listener = pipes::bind(&endpoint).unwrap();
    let server = std::thread::spawn(move || {
        let stream = listener.accept().unwrap();
        std::thread::sleep(Duration::from_millis(700));
        (&stream).write_all(b"late\n").unwrap();
        std::thread::sleep(Duration::from_millis(500));
    });
    let client = pipes::connect(&endpoint, Duration::from_secs(5)).unwrap();
    client.set_read_timeout(Some(Duration::from_millis(150))).unwrap();
    let mut buf = [0u8; 16];
    let t0 = Instant::now();
    let err = (&client).read(&mut buf).expect_err("nothing came in time");
    assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
    assert!(t0.elapsed() < Duration::from_millis(600), "{:?}", t0.elapsed());
    client.set_read_timeout(None).unwrap();
    let n = (&client).read(&mut buf).unwrap();
    assert_eq!(&buf[..n], b"late\n", "the cancelled read lost nothing");
    server.join().unwrap();
}

#[test]
fn a_closer_wakes_a_blocked_read_at_once() {
    let endpoint = unique("t-close");
    let listener = pipes::bind(&endpoint).unwrap();
    let server = std::thread::spawn(move || {
        let _stream = listener.accept().unwrap();
        std::thread::sleep(Duration::from_secs(5));
    });
    let client = pipes::connect(&endpoint, Duration::from_secs(5)).unwrap();
    let closer = client.closer();
    let reading = std::thread::spawn(move || {
        let mut buf = [0u8; 16];
        let t0 = Instant::now();
        let n = (&client).read(&mut buf);
        (n.map_err(|e| e.kind()), t0.elapsed())
    });
    std::thread::sleep(Duration::from_millis(200));
    closer.close();
    let (n, took) = reading.join().unwrap();
    assert_eq!(n, Ok(0), "end of file");
    assert!(took < Duration::from_secs(2), "{took:?}");
    server.join().unwrap();
}

#[test]
fn accept_waits_no_longer_than_asked() {
    let listener = pipes::bind(&unique("t-accept")).unwrap();
    let t0 = Instant::now();
    assert!(listener.accept_timeout(Some(Duration::from_millis(200))).unwrap().is_none());
    assert!(t0.elapsed() < Duration::from_secs(2));
    // The instance waits on: a later call still answers.
    assert!(listener.accept_timeout(Some(Duration::from_millis(50))).unwrap().is_none());
}

/// A pipe another account could reach (made with the default DACL, which
/// lets Everyone read) is refused by a client before a byte goes to it.
#[test]
fn a_pipe_open_to_others_is_refused() {
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX};
    use windows_sys::Win32::System::Pipes::{CreateNamedPipeW, PIPE_TYPE_BYTE};
    let endpoint = unique("t-squat");
    let name: Vec<u16> = endpoint.as_os_str().to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: a NUL-ended name; the default security descriptor.
    let handle = unsafe { CreateNamedPipeW(name.as_ptr(), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED, PIPE_TYPE_BYTE, 1, 4096, 4096, 0, std::ptr::null()) };
    assert!(!handle.is_null() && handle as isize != -1);
    let err = pipes::connect(&endpoint, Duration::from_secs(2)).err().expect("refused");
    assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied, "{err}");
    // SAFETY: the handle made above, closed once.
    unsafe { windows_sys::Win32::Foundation::CloseHandle(handle) };
}

/// The DACL a bound pipe carries, read from the kernel object itself
/// (`GetSecurityInfo` on a handle to it; nothing that would take the
/// waiting instance): owned by this user, protected, one entry allowing
/// this user, none for Users, Everyone or Authenticated Users.
#[test]
fn a_bound_pipe_is_this_users_alone() {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
    use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
    use windows_sys::Win32::Security::{
        EqualSid, GetAce, GetAclInformation, GetSecurityDescriptorControl, GetTokenInformation, AclSizeInformation, TokenUser, ACCESS_ALLOWED_ACE, ACL, ACL_SIZE_INFORMATION,
        DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SE_DACL_PROTECTED, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    let endpoint = unique("t-dacl");
    let _listener = pipes::bind(&endpoint).unwrap();
    // The client's own check passes, and its handle reaches the pipe.
    let client = pipes::connect(&endpoint, Duration::from_secs(2)).expect("checked as this user's");
    // SAFETY: every pointer read below points into buffers alive for the
    // reads (the token buffer, the descriptor freed last); handles closed once.
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        assert_ne!(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token), 0);
        let mut len = 0u32;
        GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        assert_ne!(GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), (buf.len() * 8) as u32, &mut len), 0);
        CloseHandle(token);
        let me: PSID = (*(buf.as_ptr() as *const TOKEN_USER)).User.Sid;

        let mut owner: PSID = std::ptr::null_mut();
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        let error = GetSecurityInfo(client.as_raw_handle() as HANDLE, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &mut owner, std::ptr::null_mut(), &mut dacl, std::ptr::null_mut(), &mut descriptor);
        assert_eq!(error, 0, "GetSecurityInfo");
        assert!(!dacl.is_null(), "a DACL, never none (which lets everyone in)");
        let mut control = 0u16;
        let mut revision = 0u32;
        assert_ne!(GetSecurityDescriptorControl(descriptor, &mut control, &mut revision), 0);
        assert_ne!(control & SE_DACL_PROTECTED, 0, "protected: nothing inherited");
        let mut info: ACL_SIZE_INFORMATION = std::mem::zeroed();
        assert_ne!(GetAclInformation(dacl, (&mut info as *mut ACL_SIZE_INFORMATION).cast(), std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32, AclSizeInformation), 0);
        assert_eq!(info.AceCount, 1, "one entry");
        let mut ace: *mut core::ffi::c_void = std::ptr::null_mut();
        assert_ne!(GetAce(dacl, 0, &mut ace), 0);
        let ace = ace as *const ACCESS_ALLOWED_ACE;
        assert_eq!((*ace).Header.AceType, 0, "ACCESS_ALLOWED_ACE_TYPE");
        let sid: PSID = std::ptr::addr_of!((*ace).SidStart).cast_mut().cast();
        assert_ne!(EqualSid(sid, me), 0, "the one entry is this user");
        assert_ne!(EqualSid(owner, me), 0, "owned by this user (a non-elevated run)");
        LocalFree(descriptor);
    }
}

fn read_all(file: std::fs::File) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let mut file = file;
        let _ = file.read_to_end(&mut out);
        out
    })
}

#[test]
fn a_child_on_pipes_reads_its_input_and_ends_with_its_code() {
    let mut child = term::spawn(&os(&["sort.exe"]), None, None).unwrap();
    let out = read_all(child.stdout.take().unwrap());
    let err = read_all(child.stderr.take().unwrap());
    child.resume().unwrap();
    let mut input = child.stdin.take().unwrap();
    input.write_all(b"pear\r\napple\r\n").unwrap();
    drop(input);
    assert_eq!(child.wait().unwrap(), 0);
    assert_eq!(String::from_utf8_lossy(&out.join().unwrap()).lines().collect::<Vec<_>>(), ["apple", "pear"]);
    assert!(err.join().unwrap().is_empty());
    let child = term::spawn(&os(&["cmd.exe", "/d", "/c", "exit 7"]), None, None).unwrap();
    let mut child = child;
    child.resume().unwrap();
    assert_eq!(child.wait().unwrap(), 7);
}

#[test]
fn a_child_starts_in_a_verbatim_folder_named_plainly() {
    let dir = std::fs::canonicalize(std::env::temp_dir()).unwrap();
    assert!(dir.to_string_lossy().starts_with(r"\\?\"));
    let mut child = term::spawn(&os(&["cmd.exe", "/d", "/c", "cd"]), Some(&dir), None).unwrap();
    let out = read_all(child.stdout.take().unwrap());
    child.resume().unwrap();
    assert_eq!(child.wait().unwrap(), 0);
    let said = String::from_utf8_lossy(&out.join().unwrap()).trim().to_lowercase();
    assert_eq!(said, dir.to_string_lossy().trim_start_matches(r"\\?\").to_lowercase());
}

#[test]
fn a_terminal_shows_output_resizes_and_closes_while_read() {
    let mut child = term::spawn(&os(&["cmd.exe", "/d", "/c", "echo pty-hello& ping -n 2 127.0.0.1 >nul"]), None, Some((80, 24))).unwrap();
    assert!(child.stderr.is_none());
    let console = child.console.clone().unwrap();
    let out = read_all(child.stdout.take().unwrap());
    let _input = child.stdin.take();
    child.resume().unwrap();
    console.resize(120, 40).unwrap();
    assert_eq!(child.wait().unwrap(), 0);
    // Closed while the reader drains it: the reader reaches the end.
    let t0 = Instant::now();
    console.close();
    let out = out.join().unwrap();
    assert!(t0.elapsed() < Duration::from_secs(5), "closing the terminal did not hang");
    assert!(String::from_utf8_lossy(&out).contains("pty-hello"));
    assert!(console.resize(80, 24).is_err(), "a closed terminal is not resized");
}

#[test]
fn the_job_ends_the_child_and_every_process_it_started() {
    let mut child = term::spawn(&os(&["cmd.exe", "/d", "/c", "ping -n 120 127.0.0.1 >nul"]), None, None).unwrap();
    let _out = read_all(child.stdout.take().unwrap());
    let _err = read_all(child.stderr.take().unwrap());
    child.resume().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let grandchildren = loop {
        let found = children(child.pid);
        if !found.is_empty() {
            break found;
        }
        assert!(Instant::now() < deadline, "no ping started");
        std::thread::sleep(Duration::from_millis(100));
    };
    child.job.terminate(1).unwrap();
    assert_eq!(child.wait().unwrap(), 1);
    std::thread::sleep(Duration::from_millis(300));
    for pid in grandchildren {
        assert!(!alive(pid), "a grandchild ({pid}) ended with the Job");
    }
}

#[test]
fn a_dropped_job_takes_its_processes_with_it() {
    let mut child = term::spawn(&os(&["ping.exe", "-n", "120", "127.0.0.1"]), None, None).unwrap();
    let _out = read_all(child.stdout.take().unwrap());
    let _err = read_all(child.stderr.take().unwrap());
    child.resume().unwrap();
    let pid = child.pid;
    assert!(alive(pid));
    drop(child);
    std::thread::sleep(Duration::from_millis(500));
    assert!(!alive(pid), "kill on close");
}

#[test]
fn a_detached_process_inherits_nothing_and_is_waited_on() {
    let (process, pid) = term::spawn_detached(Path::new(r"C:\Windows\System32\cmd.exe"), &os(&["/d", "/c", "exit 4"]), 0x0000_0008 | 0x0000_0200, &[], &[]).unwrap();
    assert!(pid > 0);
    assert_eq!(term::wait_process(&process, Some(Duration::from_secs(10))).unwrap(), Some(4));
    assert!(!process.as_raw_handle().is_null());
}

#[test]
fn a_batch_file_takes_only_plain_arguments() {
    let dir = std::env::temp_dir().join(format!("pill-w1e-bat-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let bat = dir.join("say.cmd");
    std::fs::write(&bat, "@echo said %1\r\n").unwrap();
    let mut child = term::spawn(&[bat.clone().into_os_string(), "plain".into()], None, None).unwrap();
    let out = read_all(child.stdout.take().unwrap());
    child.resume().unwrap();
    assert_eq!(child.wait().unwrap(), 0);
    assert!(String::from_utf8_lossy(&out.join().unwrap()).contains("said plain"));
    let refused = term::spawn(&[bat.into_os_string(), "a&calc".into()], None, None).err().expect("refused");
    assert_eq!(refused.kind(), std::io::ErrorKind::InvalidInput);
    let _ = std::fs::remove_dir_all(&dir);
}
