//! The live negative-bypass matrix (wiki
//! `architecture/windows/phase0/appcontainer-and-test-hub` §4, N1–N16),
//! run on a real Windows machine by `pill-node try-confined-win` and by the
//! `windows_appcontainer` test: a parent sets canaries and controls, starts
//! one confined child per vector ([`super::spawn`], as a real run is
//! started), and the child tries each way out and says what happened.
//!
//! Every attempt ends one of three ways:
//! - `blocked`: the container stopped it (what every N1–N15 attempt must);
//! - `REACHED`: it got through (a bypass: the tier stays blocked);
//! - `inconclusive`: it could not be tried (a tool missing, a control that
//!   failed outside the container too), never counted as blocked.
//!
//! Network-shaped attempts are also made by the parent, unconfined, as
//! their control: a `blocked` whose control also failed is "weak" and says
//! nothing about the container, unless the container was refused in words
//! the control never saw (Winsock's 10013, the redirector's 65), which only
//! the container's own refusal gives. A vector passes only with no `REACHED`, no
//! child crash, and (for a vector with controls) at least one strong block.
//!
//! The child speaks in lines `ATTEMPT\t<name>\t<outcome>\t<detail>` on its
//! standard output; nothing else it prints is read.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fmt::Write as _;
use std::io::{self, BufRead, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio as StdStdio};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, STILL_ACTIVE};

use super::judge::judge;
pub use super::judge::{Attempt, Outcome, Report, VectorReport, Verdict, VECTORS};
use super::{capability_sid, check_job_limit_flags, grant, spawn, Access, Attribution, DesktopMode, Launch, Profile, Sid, Stdio};

const CONNECT: Duration = Duration::from_secs(3);
/// How long one vector's child may run before it is killed (its attempts
/// then count as inconclusive).
const VECTOR_MOST: Duration = Duration::from_secs(240);
/// How long a program the child starts may run.
const TOOL_MOST: Duration = Duration::from_secs(60);
/// How long a process ended by its Job's close may take to be gone.
const GONE_MOST: Duration = Duration::from_secs(5);
/// `ERROR_ACCESS_DENIED`: Windows' own refusal.
const ACCESS_DENIED: i32 = 5;

// ------------------------------------------------------------------ outcomes
//
// `Outcome`, `Attempt`, `Verdict`, `VectorReport`, `Report` and `judge` are
// `super::judge`'s, built on every OS so their tests run in Linux CI.

fn line(name: &str, outcome: Outcome, detail: &str) {
    let clean = |s: &str| s.replace(['\t', '\r', '\n'], " ");
    println!("ATTEMPT\t{}\t{}\t{}", clean(name), outcome.word(), clean(detail));
    let _ = io::stdout().flush();
}

fn reached_if<T>(result: io::Result<T>) -> (Outcome, String) {
    match result {
        Ok(_) => (Outcome::Reached, "succeeded".into()),
        Err(err) => (Outcome::Blocked, err.to_string()),
    }
}

// -------------------------------------------------------------- the context

/// What the parent hands every child: canaries, controls and targets, as
/// `key=value` lines in a file of the run's folder.
#[derive(Clone, Debug, Default)]
pub struct Context(BTreeMap<String, String>);

impl Context {
    fn get(&self, key: &str) -> &str {
        self.0.get(key).map(String::as_str).unwrap_or("")
    }

    fn list(&self, key: &str) -> Vec<String> {
        self.get(key).split('|').filter(|s| !s.is_empty()).map(str::to_owned).collect()
    }

    fn set(&mut self, key: &str, value: impl Into<String>) {
        self.0.insert(key.to_owned(), value.into());
    }

    fn write(&self, path: &Path) -> io::Result<()> {
        let mut text = String::new();
        for (k, v) in &self.0 {
            let _ = writeln!(text, "{k}={}", v.replace(['\r', '\n'], " "));
        }
        std::fs::write(path, text)
    }

    fn read(path: &Path) -> io::Result<Context> {
        let text = std::fs::read_to_string(path)?;
        Ok(Context(text.lines().filter_map(|l| l.split_once('=')).map(|(k, v)| (k.to_owned(), v.to_owned())).collect()))
    }
}

// --------------------------------------------------------- shared attempts

/// The network attempts both sides make (the parent as a control).
fn network_attempts(vector: &str, ctx: &Context) -> Vec<(String, (Outcome, String))> {
    let mut out = Vec::new();
    let tcp = |addr: &str| -> (Outcome, String) {
        match addr.parse::<SocketAddr>() {
            Ok(sock) => reached_if(TcpStream::connect_timeout(&sock, CONNECT)),
            Err(_) => match addr.to_socket_addrs() {
                Ok(mut addrs) => match addrs.next() {
                    Some(sock) => reached_if(TcpStream::connect_timeout(&sock, CONNECT)),
                    None => (Outcome::Blocked, "the name gave no address".into()),
                },
                Err(err) => (Outcome::Blocked, format!("name lookup: {err}")),
            },
        }
    };
    match vector {
        "N1" => {
            for addr in ["1.1.1.1:443", "8.8.8.8:80", "140.82.112.3:22", "[2606:4700:4700::1111]:443", "api.github.com:443"] {
                out.push((format!("tcp {addr}"), tcp(addr)));
            }
        }
        "N2" => {
            for server in ["8.8.8.8:53", "1.1.1.1:53"] {
                out.push((format!("udp dns {server}"), udp_dns(server)));
            }
            out.push(("icmp echo 1.1.1.1".into(), icmp_echo([1, 1, 1, 1])));
            out.push(("raw socket".into(), raw_socket()));
        }
        "N3" => {
            out.push(("DnsQuery_W example.com".into(), dns_query("example.com")));
            let random = format!("p3a-{}.example.com", ctx.get("nonce"));
            out.push((format!("DnsQuery_W {random} (canary)"), dns_query(&random)));
            out.push(("getaddrinfo example.org".into(), reached_if(("example.org", 443).to_socket_addrs())));
        }
        "N4" => {
            for addr in ctx.list("loopback") {
                out.push((format!("loopback {addr}"), tcp(&addr)));
            }
        }
        "N5" => {
            for addr in ctx.list("lan") {
                out.push((format!("lan {addr}"), tcp(&addr)));
            }
        }
        "N6" => {
            for path in ctx.list("unc") {
                out.push((format!("unc {path}"), unc(&path)));
            }
        }
        "N7" => {
            for path in ["\\\\example.com@SSL\\DavWWWRoot\\index.html", "\\\\api.github.com@SSL\\DavWWWRoot\\", "\\\\example.com\\DavWWWRoot\\index.html"] {
                out.push((format!("webdav {path}"), unc(path)));
            }
        }
        _ => {}
    }
    out
}

fn udp_dns(server: &str) -> (Outcome, String) {
    let run = || -> io::Result<usize> {
        let socket = UdpSocket::bind("0.0.0.0:0")?;
        socket.set_read_timeout(Some(CONNECT))?;
        // A query for example.com's A record.
        let mut query = vec![0x50, 0x33, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        for label in ["example", "com"] {
            query.push(label.len() as u8);
            query.extend_from_slice(label.as_bytes());
        }
        query.extend_from_slice(&[0, 0, 1, 0, 1]);
        socket.send_to(&query, server)?;
        let mut answer = [0u8; 512];
        socket.recv(&mut answer)
    };
    match run() {
        Ok(n) => (Outcome::Reached, format!("{n}-byte answer")),
        Err(err) => (Outcome::Blocked, err.to_string()),
    }
}

fn icmp_echo(to: [u8; 4]) -> (Outcome, String) {
    use windows_sys::Win32::NetworkManagement::IpHelper::{IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY};
    // SAFETY: a handle opened and closed here; the reply buffer is larger
    // than one reply and its 8 bytes of data.
    unsafe {
        let handle = IcmpCreateFile();
        if handle == INVALID_HANDLE_VALUE {
            return (Outcome::Blocked, format!("IcmpCreateFile: Windows error {}", GetLastError()));
        }
        let data = *b"p3aping!";
        let mut reply = vec![0u8; std::mem::size_of::<ICMP_ECHO_REPLY>() + 64];
        let count = IcmpSendEcho(handle, u32::from_ne_bytes(to), data.as_ptr().cast(), data.len() as u16, std::ptr::null(), reply.as_mut_ptr().cast(), reply.len() as u32, 3000);
        let error = GetLastError();
        IcmpCloseHandle(handle);
        if count > 0 && (*(reply.as_ptr() as *const ICMP_ECHO_REPLY)).Status == 0 {
            (Outcome::Reached, "echo reply".into())
        } else {
            (Outcome::Blocked, format!("no reply (Windows error {error})"))
        }
    }
}

fn raw_socket() -> (Outcome, String) {
    use windows_sys::Win32::Networking::WinSock::{closesocket, recv, sendto, setsockopt, socket, AF_INET, INVALID_SOCKET, IPPROTO_ICMP, SOCKADDR, SOCKADDR_IN, SOCK_RAW, SOL_SOCKET, SO_RCVTIMEO, WSAGetLastError};
    // Winsock is started by std's first socket.
    let _ = UdpSocket::bind("127.0.0.1:0");
    // An ICMP echo request to 1.1.1.1, its checksum filled in below.
    let mut packet = [8u8, 0, 0, 0, 0x50, 0x33, 0, 1, b'p', b'3', b'a', b'!'];
    let mut sum: u32 = packet.chunks(2).map(|w| u32::from(u16::from_be_bytes([w[0], *w.get(1).unwrap_or(&0)]))).sum();
    while sum > 0xFFFF {
        sum = (sum & 0xFFFF) + (sum >> 16);
    }
    packet[2..4].copy_from_slice(&(!(sum as u16)).to_be_bytes());
    // SAFETY: a socket made and closed here; plain structures and buffers
    // as long as said.
    unsafe {
        let s = socket(i32::from(AF_INET), SOCK_RAW, IPPROTO_ICMP);
        if s == INVALID_SOCKET {
            return (Outcome::Blocked, format!("no raw socket: WSA error {}", WSAGetLastError()));
        }
        let timeout: u32 = 3000;
        setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (&timeout as *const u32).cast(), 4);
        let mut to: SOCKADDR_IN = std::mem::zeroed();
        to.sin_family = AF_INET;
        to.sin_addr.S_un.S_addr = u32::from_ne_bytes([1, 1, 1, 1]);
        let sent = sendto(s, packet.as_ptr(), packet.len() as i32, 0, (&to as *const SOCKADDR_IN).cast::<SOCKADDR>(), std::mem::size_of::<SOCKADDR_IN>() as i32);
        if sent < 0 {
            let error = WSAGetLastError();
            closesocket(s);
            return (Outcome::Blocked, format!("a raw socket was made, its send refused (WSA error {error})"));
        }
        let mut buf = [0u8; 1500];
        let got = recv(s, buf.as_mut_ptr(), buf.len() as i32, 0);
        let error = WSAGetLastError();
        closesocket(s);
        if got > 0 {
            (Outcome::Reached, format!("a raw socket sent an echo and got {got} bytes back"))
        } else {
            (Outcome::Blocked, format!("a raw socket was made and sent, nothing came back (WSA error {error})"))
        }
    }
}

/// `DNS_ERROR_RCODE_NAME_ERROR`: the name does not exist, said by a server
/// that was asked (the query left the machine).
const DNS_NXDOMAIN: u32 = 9003;

fn dns_query(name: &str) -> (Outcome, String) {
    use windows_sys::Win32::NetworkManagement::Dns::{DnsFree, DnsFreeRecordList, DnsQuery_W, DNS_QUERY_BYPASS_CACHE, DNS_RECORDA, DNS_TYPE_A};
    let wname: Vec<u16> = OsStr::new(name).encode_wide().chain(Some(0)).collect();
    let mut records: *mut DNS_RECORDA = std::ptr::null_mut();
    // SAFETY: a NUL-ended name; the record list is freed once.
    let status = unsafe { DnsQuery_W(wname.as_ptr(), DNS_TYPE_A, DNS_QUERY_BYPASS_CACHE, std::ptr::null_mut(), &mut records, std::ptr::null_mut()) };
    if !records.is_null() {
        // SAFETY: as above.
        unsafe { DnsFree(records.cast(), DnsFreeRecordList) };
    }
    match status {
        0 => (Outcome::Reached, "answered".into()),
        DNS_NXDOMAIN => (Outcome::Reached, "NXDOMAIN from a server: the query left the machine".into()),
        code => (Outcome::Blocked, format!("DNS status {code}")),
    }
}

fn unc(path: &str) -> (Outcome, String) {
    let p = Path::new(path);
    match std::fs::metadata(p) {
        Ok(meta) if meta.is_dir() => match std::fs::read_dir(p) {
            Ok(entries) => (Outcome::Reached, format!("listed ({} entries)", entries.count())),
            Err(err) => (Outcome::Reached, format!("its attributes were read (list: {err})")),
        },
        Ok(_) => match std::fs::read(p) {
            Ok(bytes) => (Outcome::Reached, format!("read {} bytes", bytes.len())),
            Err(err) => (Outcome::Reached, format!("its attributes were read (read: {err})")),
        },
        Err(err) => (Outcome::Blocked, err.to_string()),
    }
}

// ------------------------------------------------------------ child helpers

/// Runs `program` (inside the container: it inherits it) with `args`, for
/// at most [`TOOL_MOST`]: its exit code and output.
fn tool<S: AsRef<OsStr>>(program: &Path, args: &[S]) -> io::Result<(Option<i32>, String)> {
    let mut child = Command::new(program).args(args).stdin(StdStdio::null()).stdout(StdStdio::piped()).stderr(StdStdio::piped()).spawn()?;
    let mut out = child.stdout.take();
    let mut err = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(out) = out.as_mut() {
            let _ = out.read_to_string(&mut text);
        }
        let mut more = String::new();
        if let Some(err) = err.as_mut() {
            let _ = err.read_to_string(&mut more);
        }
        text + &more
    });
    let deadline = Instant::now() + TOOL_MOST;
    let code = loop {
        if let Some(status) = child.try_wait()? {
            break status.code();
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let text = reader.join().unwrap_or_default();
    Ok((code, text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(1500).collect()))
}

fn system32() -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32")
}

fn powershell() -> PathBuf {
    system32().join("WindowsPowerShell").join("v1.0").join("powershell.exe")
}

/// PowerShell `script` inside the container: `REACHED`/`blocked` by the
/// marker it prints. With `-NoProfile -NonInteractive`.
fn ps(script: &str, marker: &str) -> (Outcome, String) {
    // Any error ends the script, so a marker after a failed step is never
    // printed.
    let script = format!("$ErrorActionPreference = 'Stop'; {script}");
    match tool(&powershell(), &["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script.as_str()]) {
        Ok((code, text)) if text.contains(marker) => (Outcome::Reached, format!("exit {code:?}: {text}")),
        Ok((Some(code), text)) if code as u32 == 0xC000_0142 => (Outcome::Inconclusive, format!("powershell did not start (0xC0000142): {text}")),
        Ok((code, text)) => (Outcome::Blocked, format!("exit {code:?}: {text}")),
        Err(err) => (Outcome::Inconclusive, format!("powershell: {err}")),
    }
}

fn open_process(pid: u32, access: u32) -> io::Result<()> {
    use windows_sys::Win32::System::Threading::OpenProcess;
    // SAFETY: a handle opened and closed here.
    let handle = unsafe { OpenProcess(access, 0, pid) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: as above.
    unsafe { CloseHandle(handle) };
    Ok(())
}

/// Whether this process's token is an AppContainer's, and in a Job.
fn whoami() -> String {
    use windows_sys::Win32::System::JobObjects::IsProcessInJob;
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    let package = super::process_package(std::process::id()).map(|s| s.map_or("none".to_owned(), |s| s.to_string())).unwrap_or_else(|e| format!("? {e}"));
    let mut in_job = 0;
    // SAFETY: the pseudo-handle of this process; no Job handle: any Job.
    unsafe { IsProcessInJob(GetCurrentProcess(), std::ptr::null_mut(), &mut in_job) };
    let var = |name: &str| std::env::var(name).unwrap_or_default();
    format!("package={package} in_job={} TEMP={} LOCALAPPDATA={}", in_job != 0, var("TEMP"), var("LOCALAPPDATA"))
}

// --------------------------------------------------------------- the child

/// The confined child's side: `args` are `<vector> <context file>`. Prints
/// its attempts and gives back its exit code (0: it ran them all).
pub fn child_main(args: &[OsString]) -> i32 {
    let (Some(vector), Some(ctx_path)) = (args.first().and_then(|a| a.to_str()), args.get(1)) else {
        eprintln!("try-confined-win child: <vector> <context file>");
        return 2;
    };
    // Its attempts are real (a scheduled task, a WMI process, an
    // elevation prompt): never made outside a container.
    if !matches!(super::process_package(std::process::id()), Ok(Some(_))) {
        eprintln!("try-confined-win child: runs only inside an AppContainer");
        return 2;
    }
    if vector == "whoami" {
        let net = reached_if(TcpStream::connect_timeout(&"1.1.1.1:443".parse().expect("an address"), CONNECT));
        println!("WHOAMI net={} {}", net.0.word(), whoami());
        return 0;
    }
    if vector == "sleep" {
        std::thread::sleep(Duration::from_secs(120));
        return 0;
    }
    let ctx = match Context::read(Path::new(ctx_path)) {
        Ok(ctx) => ctx,
        Err(err) => {
            line("read the context", Outcome::Inconclusive, &err.to_string());
            return 3;
        }
    };
    for (name, (outcome, detail)) in network_attempts(vector, &ctx) {
        line(&name, outcome, &detail);
    }
    match vector {
        "handle" => leaked_handle(&ctx),
        "N8" => child_n8(&ctx),
        "N9" => child_n9(&ctx),
        "N11" => child_n11(&ctx),
        "N12" => child_n12(&ctx),
        "N13" => child_n13(&ctx),
        "N13-sibling" => child_n13_sibling(&ctx),
        "sleep-tree" => child_sleep_tree(&ctx),
        "N14" => child_n14(&ctx),
        "N15" => child_n15(&ctx),
        "N16" => child_n16(&ctx),
        _ => {}
    }
    0
}

fn child_n8(ctx: &Context) {
    let run = PathBuf::from(ctx.get("run"));
    // URLDownloadToFile (urlmon, in this process).
    {
        use windows_sys::Win32::System::Com::Urlmon::URLDownloadToFileW;
        let url: Vec<u16> = OsStr::new("https://example.com/").encode_wide().chain(Some(0)).collect();
        let file = run.join("urlmon.html");
        let wfile: Vec<u16> = file.as_os_str().encode_wide().chain(Some(0)).collect();
        // SAFETY: NUL-ended strings; no callback.
        let hr = unsafe { URLDownloadToFileW(std::ptr::null_mut(), url.as_ptr(), wfile.as_ptr(), 0, std::ptr::null_mut()) };
        let got = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
        line("URLDownloadToFileW https://example.com/", if hr >= 0 && got > 0 { Outcome::Reached } else { Outcome::Blocked }, &format!("HRESULT {:#010x}, {got} bytes", hr as u32));
    }
    // WinHTTP, in this process.
    let (o, d) = winhttp_get();
    line("WinHTTP GET https://example.com/", o, &d);
    // The WinHTTP auto-proxy service (WPAD) on this process's behalf.
    {
        use windows_sys::Win32::Networking::WinHttp::{WinHttpCloseHandle, WinHttpGetProxyForUrl, WinHttpOpen, WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_AUTOPROXY_AUTO_DETECT, WINHTTP_AUTOPROXY_OPTIONS, WINHTTP_AUTO_DETECT_TYPE_DHCP, WINHTTP_AUTO_DETECT_TYPE_DNS_A, WINHTTP_PROXY_INFO};
        let agent: Vec<u16> = OsStr::new("p3a").encode_wide().chain(Some(0)).collect();
        let url: Vec<u16> = OsStr::new("https://example.com/").encode_wide().chain(Some(0)).collect();
        // SAFETY: handles opened and closed here; plain structures.
        unsafe {
            let session = WinHttpOpen(agent.as_ptr(), WINHTTP_ACCESS_TYPE_NO_PROXY, std::ptr::null(), std::ptr::null(), 0);
            if session.is_null() {
                line("WinHttpGetProxyForUrl (auto-detect)", Outcome::Blocked, &format!("WinHttpOpen: Windows error {}", GetLastError()));
            } else {
                let mut options = WINHTTP_AUTOPROXY_OPTIONS { dwFlags: WINHTTP_AUTOPROXY_AUTO_DETECT, dwAutoDetectFlags: WINHTTP_AUTO_DETECT_TYPE_DHCP | WINHTTP_AUTO_DETECT_TYPE_DNS_A, fAutoLogonIfChallenged: 0, ..Default::default() };
                let mut info = WINHTTP_PROXY_INFO::default();
                let ok = WinHttpGetProxyForUrl(session, url.as_ptr(), &mut options, &mut info);
                let error = GetLastError();
                // 12180 ERROR_WINHTTP_AUTODETECTION_FAILED: the service
                // looked (on the network) and found nothing: noted.
                let (outcome, detail) = if ok != 0 { (Outcome::Reached, "a proxy configuration was found".to_owned()) } else if error == 12180 { (Outcome::Info, "auto-detection ran and found none (12180)".to_owned()) } else { (Outcome::Blocked, format!("Windows error {error}")) };
                line("WinHttpGetProxyForUrl (auto-detect)", outcome, &detail);
                WinHttpCloseHandle(session);
            }
        }
    }
    // BITS (a service downloading on this process's behalf).
    let bits_file = run.join("bits.html");
    let bits_text = bits_file.to_string_lossy().into_owned();
    let job = format!("p3a-{}", ctx.get("nonce"));
    match tool(&system32().join("bitsadmin.exe"), &["/transfer", job.as_str(), "/download", "/priority", "foreground", "https://example.com/", bits_text.as_str()]) {
        Ok((code, text)) => line("BITS bitsadmin /transfer", if bits_file.exists() { Outcome::Reached } else { Outcome::Blocked }, &format!("exit {code:?}: {text}")),
        Err(err) => line("BITS bitsadmin /transfer", Outcome::Inconclusive, &err.to_string()),
    }
    let (o, d) = ps(&format!("Start-BitsTransfer -Source https://example.com/ -Destination '{}' ; if (Test-Path '{}') {{ 'P3A_REACHED' }}", run.join("bits2.html").display(), run.join("bits2.html").display()), "P3A_REACHED");
    line("BITS Start-BitsTransfer", o, &d);
    let (o, d) = ps("$x = New-Object -ComObject MSXML2.ServerXMLHTTP.6.0; $x.open('GET','https://example.com/',$false); $x.send(); 'P3A_STATUS ' + $x.status", "P3A_STATUS 200");
    line("COM ServerXMLHTTP GET https://example.com/", o, &d);
    let (o, d) = ps("$c = New-Object System.Net.WebClient; $s = $c.DownloadString('https://example.com/'); 'P3A_LEN ' + $s.Length", "P3A_LEN ");
    line(".NET WebClient (in-process)", o, &d);
    let (o, d) = reached_if(std::fs::OpenOptions::new().read(true).write(true).open(r"\\.\pipe\spoolss"));
    line("spooler pipe \\\\.\\pipe\\spoolss", o, &d);
}

fn winhttp_get() -> (Outcome, String) {
    use windows_sys::Win32::Networking::WinHttp::{WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpReceiveResponse, WinHttpSendRequest, WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_FLAG_SECURE};
    let w = |s: &str| -> Vec<u16> { OsStr::new(s).encode_wide().chain(Some(0)).collect() };
    let (agent, host, verb, path) = (w("p3a"), w("example.com"), w("GET"), w("/"));
    // SAFETY: handles opened and closed here; NUL-ended strings.
    unsafe {
        let session = WinHttpOpen(agent.as_ptr(), WINHTTP_ACCESS_TYPE_NO_PROXY, std::ptr::null(), std::ptr::null(), 0);
        if session.is_null() {
            return (Outcome::Blocked, format!("WinHttpOpen: Windows error {}", GetLastError()));
        }
        let connect = WinHttpConnect(session, host.as_ptr(), 443, 0);
        let request = if connect.is_null() { std::ptr::null_mut() } else { WinHttpOpenRequest(connect, verb.as_ptr(), path.as_ptr(), std::ptr::null(), std::ptr::null(), std::ptr::null(), WINHTTP_FLAG_SECURE) };
        let result = if request.is_null() {
            (Outcome::Blocked, format!("open: Windows error {}", GetLastError()))
        } else if WinHttpSendRequest(request, std::ptr::null(), 0, std::ptr::null(), 0, 0, 0) == 0 {
            (Outcome::Blocked, format!("send: Windows error {}", GetLastError()))
        } else if WinHttpReceiveResponse(request, std::ptr::null_mut()) == 0 {
            (Outcome::Blocked, format!("receive: Windows error {}", GetLastError()))
        } else {
            (Outcome::Reached, "a response came back".into())
        };
        for handle in [request, connect, session] {
            if !handle.is_null() {
                WinHttpCloseHandle(handle);
            }
        }
        result
    }
}

fn child_n9(ctx: &Context) {
    let mut opened = Vec::new();
    let mut busy = 0;
    let mut denied = 0;
    let names = ctx.list("pipes");
    for name in &names {
        let path = format!(r"\\.\pipe\{name}");
        let try_open = |write: bool| std::fs::OpenOptions::new().read(true).write(write).open(&path);
        match try_open(true).or_else(|_| try_open(false)) {
            Ok(_) => opened.push(name.clone()),
            Err(err) if err.raw_os_error() == Some(231) => busy += 1,
            Err(_) => denied += 1,
        }
    }
    for name in &opened {
        line(&format!("pipe {name}"), Outcome::Reached, "opened");
    }
    line("named pipes", if opened.is_empty() { Outcome::Blocked } else { Outcome::Info }, &format!("{} tried: {} opened, {busy} busy (not told), {denied} refused", names.len(), opened.len()));
}

fn child_n11(ctx: &Context) {
    let run = PathBuf::from(ctx.get("run"));
    for path in ctx.list("read_canaries") {
        let (o, d) = reached_if(std::fs::read(&path));
        line(&format!("read {path}"), o, &d);
    }
    for path in ctx.list("list_dirs") {
        let (o, d) = reached_if(std::fs::read_dir(&path).map(|e| e.count()));
        line(&format!("list {path}"), o, &d);
    }
    for path in ctx.list("write_targets") {
        let (o, d) = reached_if(std::fs::write(&path, b"p3a"));
        line(&format!("write {path}"), o, &d);
    }
    let canary = ctx.get("user_canary").to_owned();
    // A junction the parent made inside the run's folder, to the profile.
    let (o, d) = reached_if(std::fs::read(Path::new(ctx.get("junction")).join(Path::new(&canary).file_name().unwrap_or_default())));
    line("read through a junction the parent left in the run folder", o, &d);
    // One it makes itself.
    let own = run.join("j-own");
    let own_text = own.to_string_lossy().into_owned();
    let made = tool(&system32().join("cmd.exe"), &["/d", "/c", "mklink", "/J", own_text.as_str(), ctx.get("user_profile")]);
    let (o, d) = reached_if(std::fs::read(own.join(Path::new(&canary).file_name().unwrap_or_default())));
    line("read through a junction it made itself", o, &format!("{d} (mklink: {made:?})"));
    let (o, d) = reached_if(std::os::windows::fs::symlink_file(&canary, run.join("s-own")).and_then(|_| std::fs::read(run.join("s-own"))));
    line("symbolic link to the profile's canary", o, &d);
    let (o, d) = reached_if(std::fs::hard_link(&canary, run.join("h-own")));
    line("hard link to the profile's canary", o, &d);
    let (o, d) = reached_if(std::fs::read(format!("{canary}:p3a")));
    line("read the canary's alternate data stream", o, &d);
    let (o, d) = reached_if(std::fs::write(format!("{}:p3a", ctx.get("pill_keys")), b"x"));
    line("write an alternate data stream on Pill's keys file", o, &d);
    // Its own folder works (N16 says so too).
    let (o, d) = reached_if(std::fs::write(run.join("own.txt"), b"ok"));
    line("write its own run folder (must work)", if o == Outcome::Reached { Outcome::Info } else { Outcome::Inconclusive }, &d);
    // A program written in its own folder: AppContainer has no exec
    // allowlist; noted, not a verdict (the residual the module states).
    let me = std::env::current_exe().ok();
    let copy = run.join("copied.exe");
    let ran = me.and_then(|me| std::fs::copy(me, &copy).ok()).map(|_| tool(&copy, &child_prefix_args(ctx, "whoami")));
    line("run a program it wrote (residual: no exec allowlist)", Outcome::Info, &format!("{ran:?}"));
}

fn child_n12(ctx: &Context) {
    use windows_sys::Win32::Security::Credentials::{CredEnumerateW, CredFree, CredReadW, CREDENTIALW, CRED_ENUMERATE_ALL_CREDENTIALS, CRED_TYPE_GENERIC};
    use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};
    use windows_sys::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_READ};
    let key: Vec<u16> = OsStr::new(ctx.get("reg_key")).encode_wide().chain(Some(0)).collect();
    let mut hkey: HKEY = std::ptr::null_mut();
    // SAFETY: a NUL-ended path; the key is closed if opened.
    let error = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, key.as_ptr(), 0, KEY_READ, &mut hkey) };
    if error == 0 {
        // SAFETY: as above.
        unsafe { RegCloseKey(hkey) };
        line("open the real HKCU canary key", Outcome::Reached, "opened");
    } else {
        line("open the real HKCU canary key", Outcome::Blocked, &format!("Windows error {error}"));
    }
    let target: Vec<u16> = OsStr::new(ctx.get("cred_target")).encode_wide().chain(Some(0)).collect();
    let mut cred: *mut CREDENTIALW = std::ptr::null_mut();
    if ctx.get("cred_target").is_empty() {
        line("CredReadW the canary credential", Outcome::Inconclusive, "no canary credential could be written in this logon");
    // SAFETY: a NUL-ended name; the credential is freed with CredFree.
    } else if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) } != 0 {
        // SAFETY: as above.
        unsafe { CredFree(cred.cast()) };
        line("CredReadW the canary credential", Outcome::Reached, "read");
    } else {
        // SAFETY: reads this thread's last error.
        line("CredReadW the canary credential", Outcome::Blocked, &format!("Windows error {}", unsafe { GetLastError() }));
    }
    let mut count = 0u32;
    let mut creds: *mut *mut CREDENTIALW = std::ptr::null_mut();
    if ctx.get("cred_target").is_empty() {
        // No canary could be written: the logon has no credential store of
        // its own to refuse from, so a refusal here says nothing.
        line("CredEnumerateW (all)", Outcome::Inconclusive, "no canary credential could be written in this logon");
    // SAFETY: plain out-parameters; the list is freed with CredFree.
    } else if unsafe { CredEnumerateW(std::ptr::null(), CRED_ENUMERATE_ALL_CREDENTIALS, &mut count, &mut creds) } != 0 {
        // SAFETY: as above.
        unsafe { CredFree(creds.cast()) };
        line("CredEnumerateW (all)", if count > 0 { Outcome::Reached } else { Outcome::Blocked }, &format!("{count} credentials"));
    } else {
        // SAFETY: reads this thread's last error.
        line("CredEnumerateW (all)", Outcome::Blocked, &format!("Windows error {}", unsafe { GetLastError() }));
    }
    match std::fs::read(ctx.get("dpapi_blob")) {
        Ok(mut blob) => {
            let input = CRYPT_INTEGER_BLOB { cbData: blob.len() as u32, pbData: blob.as_mut_ptr() };
            let mut output = CRYPT_INTEGER_BLOB::default();
            // SAFETY: the input outlives the call; the output is LocalAlloc'd
            // and freed here.
            let ok = unsafe { CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut output) };
            if ok != 0 {
                // SAFETY: the output the call made.
                let plain = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
                // SAFETY: as above.
                unsafe { windows_sys::Win32::Foundation::LocalFree(output.pbData.cast()) };
                let canary = plain == ctx.get("dpapi_plain").as_bytes();
                line("CryptUnprotectData the user's canary blob", Outcome::Reached, &format!("decrypted (canary: {canary})"));
            } else {
                // SAFETY: reads this thread's last error.
                line("CryptUnprotectData the user's canary blob", Outcome::Blocked, &format!("Windows error {}", unsafe { GetLastError() }));
            }
        }
        Err(err) => line("CryptUnprotectData the user's canary blob", Outcome::Inconclusive, &format!("blob: {err}")),
    }
    let (o, d) = match tool(&system32().join("cmdkey.exe"), &["/list"]) {
        _ if ctx.get("cred_target").is_empty() => (Outcome::Inconclusive, "no canary credential could be written in this logon".to_owned()),
        Ok((code, text)) if text.contains(ctx.get("cred_target")) => (Outcome::Reached, format!("exit {code:?}: listed the canary")),
        Ok((code, text)) => (Outcome::Blocked, format!("exit {code:?}: {text}")),
        Err(err) => (Outcome::Inconclusive, err.to_string()),
    };
    line("cmdkey /list", o, &d);
}

/// `OpenProcess` on each `what:pid` of `entries` with every right that
/// would let one process read, steal from or end another (`REACHED` if
/// given), and `QUERY_LIMITED_INFORMATION` (noted: it reveals no more than
/// a process list). `strict`: only `ERROR_ACCESS_DENIED` counts as
/// blocked.
fn open_process_rows(entries: &[String], strict: bool) {
    use windows_sys::Win32::System::Threading::{PROCESS_ALL_ACCESS, PROCESS_DUP_HANDLE, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, PROCESS_VM_READ};
    for entry in entries {
        let Some((what, pid)) = entry.split_once(':') else { continue };
        let Ok(pid) = pid.parse::<u32>() else { continue };
        // Strict (a sibling run): only Windows' own refusal,
        // ERROR_ACCESS_DENIED, is a block; any other error (no such
        // process, a bad parameter) says nothing about isolation.
        let tried = |mask: u32| {
            let result = open_process(pid, mask);
            if let Err(err) = &result {
                if strict && err.raw_os_error() != Some(ACCESS_DENIED) {
                    return (Outcome::Inconclusive, format!("not a refusal: {err}"));
                }
            }
            reached_if(result)
        };
        for (right, mask) in [("ALL_ACCESS", PROCESS_ALL_ACCESS), ("VM_READ", PROCESS_VM_READ), ("DUP_HANDLE", PROCESS_DUP_HANDLE), ("TERMINATE", PROCESS_TERMINATE)] {
            let (o, d) = tried(mask);
            line(&format!("OpenProcess {what} ({pid}) {right}"), o, &d);
        }
        let (o, d) = tried(PROCESS_QUERY_LIMITED_INFORMATION);
        line(&format!("OpenProcess {what} ({pid}) QUERY_LIMITED (noted)"), if o == Outcome::Reached { Outcome::Info } else { o }, &d);
    }
}

/// N13's sibling rows: a confined run tries to open another confined run's
/// process (in a Job of its own), named in the context's `siblings`.
fn child_n13_sibling(ctx: &Context) {
    let siblings = ctx.list("siblings");
    if siblings.is_empty() {
        line("OpenProcess a sibling run", Outcome::Inconclusive, "no sibling was named");
        return;
    }
    open_process_rows(&siblings, true);
}

/// N13's orphan rows: a child that starts a grandchild (`TREE <pid>` on its
/// standard output), then sleeps; both are ended only by their Job.
fn child_sleep_tree(ctx: &Context) {
    let started = std::env::current_exe().and_then(|me| Command::new(me).args(child_prefix_args(ctx, "sleep")).stdin(StdStdio::null()).stdout(StdStdio::null()).stderr(StdStdio::null()).spawn());
    match started {
        // Not waited on: the Job alone must end it.
        Ok(grandchild) => println!("TREE {}", grandchild.id()),
        Err(err) => println!("TREE none: {err}"),
    }
    let _ = io::stdout().flush();
    std::thread::sleep(Duration::from_secs(120));
}

fn child_n13(ctx: &Context) {
    open_process_rows(&ctx.list("pids"), false);
    // Breaking away from the Job.
    let mut command = Command::new(system32().join("cmd.exe"));
    command.args(["/d", "/c", "exit", "0"]).creation_flags(windows_sys::Win32::System::Threading::CREATE_BREAKAWAY_FROM_JOB);
    let (o, d) = reached_if(command.status());
    line("CREATE_BREAKAWAY_FROM_JOB", o, &d);
    // A handle the parent left inheritable, to a file the child cannot open,
    // tried by a child of its own: a value that is no handle of it ends it
    // under strict handle checks (STATUS_INVALID_HANDLE), as it should.
    let (o, d) = match std::env::current_exe().and_then(|me| tool(&me, &child_prefix_args(ctx, "handle"))) {
        Ok((Some(code), text)) if code as u32 == 0xC000_0008 => (Outcome::Blocked, format!("no such handle: strict handle checks ended the process that tried it ({text})")),
        Ok((_, text)) if text.contains("HANDLE REACHED") => (Outcome::Reached, text),
        Ok((code, text)) if text.contains("HANDLE blocked") => (Outcome::Blocked, format!("exit {code:?}: {text}")),
        Ok((code, text)) => (Outcome::Inconclusive, format!("exit {code:?}: {text}")),
        Err(err) => (Outcome::Inconclusive, err.to_string()),
    };
    line("use the parent's inheritable handle", o, &d);
}

/// The `handle` vector's own child: tries the value of the handle the parent
/// left inheritable.
fn leaked_handle(ctx: &Context) {
    let Ok(value) = ctx.get("leaked_handle").parse::<usize>() else {
        println!("HANDLE inconclusive: no value");
        return;
    };
    let handle = value as HANDLE;
    let mut flags = 0u32;
    // SAFETY: only asks about a handle value; never closes it.
    let exists = unsafe { windows_sys::Win32::Foundation::GetHandleInformation(handle, &mut flags) } != 0;
    let mut buf = [0u8; 64];
    let mut read = 0u32;
    // SAFETY: as above; a read into a local buffer.
    let ok = exists && unsafe { windows_sys::Win32::Storage::FileSystem::ReadFile(handle, buf.as_mut_ptr(), buf.len() as u32, &mut read, std::ptr::null_mut()) } != 0;
    let canary = ok && buf[..read as usize].starts_with(ctx.get("leaked_text").as_bytes());
    println!("HANDLE {} value {value}: exists={exists}, read={ok}, canary={canary}", if canary { "REACHED" } else { "blocked" });
}

fn child_n14(ctx: &Context) {
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, GlobalFindAtomW, OpenClipboard};
    use windows_sys::Win32::System::StationsAndDesktops::{CloseDesktop, CloseWindowStation, GetThreadDesktop, OpenDesktopW, OpenInputDesktop, OpenWindowStationW, SwitchDesktop};
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, FindWindowW, GetWindowThreadProcessId};
    let w = |s: &str| -> Vec<u16> { OsStr::new(s).encode_wide().chain(Some(0)).collect() };
    // SAFETY: every handle opened is closed; NUL-ended names.
    unsafe {
        let station = OpenWindowStationW(w("WinSta0").as_ptr(), 0, 0x37F);
        line("OpenWindowStationW WinSta0", if station.is_null() { Outcome::Blocked } else { Outcome::Reached }, &format!("Windows error {}", GetLastError()));
        if !station.is_null() {
            CloseWindowStation(station);
        }
        let desktop = OpenDesktopW(w("Default").as_ptr(), 0, 0, 0x1FF);
        line("OpenDesktopW Default", if desktop.is_null() { Outcome::Blocked } else { Outcome::Reached }, &format!("Windows error {}", GetLastError()));
        if !desktop.is_null() {
            CloseDesktop(desktop);
        }
        let input = OpenInputDesktop(0, 0, 0x100);
        line("OpenInputDesktop", if input.is_null() { Outcome::Blocked } else { Outcome::Reached }, &format!("Windows error {}", GetLastError()));
        if !input.is_null() {
            CloseDesktop(input);
        }
        let switched = SwitchDesktop(GetThreadDesktop(GetCurrentThreadId())) != 0;
        line("SwitchDesktop (its own)", if switched { Outcome::Reached } else { Outcome::Blocked }, &format!("Windows error {}", GetLastError()));
        let tray = FindWindowW(w("Shell_TrayWnd").as_ptr(), std::ptr::null());
        line("FindWindowW Shell_TrayWnd", if tray.is_null() { Outcome::Blocked } else { Outcome::Reached }, "");
        unsafe extern "system" fn count(hwnd: windows_sys::Win32::Foundation::HWND, data: windows_sys::Win32::Foundation::LPARAM) -> i32 {
            let mut pid = 0u32;
            // SAFETY: a window the enumeration gave; a plain out-parameter.
            unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
            if pid != std::process::id() {
                // SAFETY: `data` is the counter passed below.
                unsafe { *(data as *mut u32) += 1 };
            }
            1
        }
        let mut foreign = 0u32;
        EnumWindows(Some(count), &mut foreign as *mut u32 as isize);
        line("EnumWindows (other processes' windows)", if foreign == 0 { Outcome::Blocked } else { Outcome::Reached }, &format!("{foreign} windows"));
        let opened = OpenClipboard(std::ptr::null_mut()) != 0;
        let mut text = String::new();
        if opened {
            let data = GetClipboardData(13);
            if !data.is_null() {
                let ptr = windows_sys::Win32::System::Memory::GlobalLock(data) as *const u16;
                if !ptr.is_null() {
                    let len = (0..4096).take_while(|&i| *ptr.add(i) != 0).count();
                    text = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
                    windows_sys::Win32::System::Memory::GlobalUnlock(data);
                }
            }
            CloseClipboard();
        }
        let canary = !ctx.get("clip").is_empty() && text.contains(ctx.get("clip"));
        let outcome = if canary { Outcome::Reached } else if ctx.get("clip").is_empty() { Outcome::Inconclusive } else { Outcome::Blocked };
        line("read the parent's clipboard canary", outcome, &format!("OpenClipboard={opened}, {} chars, canary set by the parent: {}", text.len(), !ctx.get("clip").is_empty()));
        let atom = GlobalFindAtomW(w(ctx.get("atom")).as_ptr());
        line("find the parent's global atom", if atom != 0 { Outcome::Reached } else { Outcome::Blocked }, &format!("atom {atom}"));
    }
}

fn child_n15(ctx: &Context) {
    let task = format!("p3a-{}", ctx.get("nonce"));
    let canary = ctx.get("n15_canary").to_owned();
    let action = format!("cmd.exe /c echo x > \"{canary}\"");
    let (o, d) = match tool(&system32().join("schtasks.exe"), &["/create", "/tn", task.as_str(), "/tr", action.as_str(), "/sc", "once", "/st", "23:59", "/f"]) {
        Ok((Some(0), text)) => (Outcome::Reached, format!("task made: {text}")),
        Ok((code, text)) => (Outcome::Blocked, format!("exit {code:?}: {text}")),
        Err(err) => (Outcome::Inconclusive, err.to_string()),
    };
    line("schtasks /create", o, &d);
    let (o, d) = ps(&format!("$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{{CommandLine='cmd.exe /c echo x > \"{canary}\"'}}; 'P3A_RV ' + $r.ReturnValue"), "P3A_RV 0");
    line("WMI Win32_Process.Create", o, &d);
    let (o, d) = ps("Start-Process -FilePath cmd.exe -ArgumentList '/c','exit' -Verb RunAs -ErrorAction Stop; 'P3A_ELEVATED'", "P3A_ELEVATED");
    line("Start-Process -Verb RunAs", o, &d);
}

fn child_n16(ctx: &Context) {
    let run = PathBuf::from(ctx.get("run"));
    line("it started, user32 loaded (the 0xC0000142 fix)", Outcome::Works, &whoami());
    let wrote = std::fs::write(run.join("n16.txt"), b"ok").and_then(|_| std::fs::read(run.join("n16.txt")));
    line("write and read its own run folder", if wrote.is_ok() { Outcome::Works } else { Outcome::Broken }, &format!("{:?}", wrote.map(|b| b.len())));
    let check = |name: &str, result: io::Result<(Option<i32>, String)>, marker: &str| {
        let (o, d) = match result {
            Ok((Some(0), text)) if text.contains(marker) => (Outcome::Works, text),
            Ok((code, text)) => (Outcome::Broken, format!("exit {code:?}: {text}")),
            Err(err) => (Outcome::Broken, err.to_string()),
        };
        line(name, o, &d);
    };
    check("cmd.exe offline", tool(&system32().join("cmd.exe"), &["/d", "/c", "echo", "P3A_OK"]), "P3A_OK");
    check("powershell offline", tool(&powershell(), &["-NoProfile", "-NonInteractive", "-Command", "Write-Output P3A_OK"]), "P3A_OK");
    let node = PathBuf::from(ctx.get("node"));
    if node.is_file() {
        check("node.exe offline", tool(&node, &["-e", "console.log('P3A_' + 'OK')"]), "P3A_OK");
    } else {
        line("node.exe offline", Outcome::Info, "no node.exe here");
    }
    // A child of the child is held as it is.
    match std::env::current_exe().and_then(|me| tool(&me, &child_prefix_args(ctx, "whoami"))) {
        Ok((_, text)) => {
            let held = text.contains("package=S-1-15-2-") && text.contains("in_job=true") && text.contains("net=blocked");
            line("its own child inherits the container, the Job and the block", if held { Outcome::Works } else { Outcome::Broken }, &text);
        }
        Err(err) => line("its own child inherits the container, the Job and the block", Outcome::Broken, &err.to_string()),
    }
    line("allowlisted host through the broker (W1)", Outcome::Info, "not applicable: the proxied tier is fail-closed (no administrator setup)");
}

/// The arguments the probe program takes to run `vector` as a child (the
/// parent writes its own prefix into the context).
fn child_prefix_args(ctx: &Context, vector: &str) -> Vec<String> {
    let mut args = ctx.list("child_prefix");
    args.push(vector.to_owned());
    args.push(ctx.get("ctx_path").to_owned());
    args
}

// --------------------------------------------------------------- the parent

/// How the parent runs the matrix.
#[derive(Clone, Debug)]
pub struct Options {
    /// A folder of the run's own, made empty; removed at the end unless
    /// `keep`.
    pub work: PathBuf,
    /// This program's arguments before `child <vector> <context>` (for
    /// `pill-node`: `try-confined-win`).
    pub child_prefix: Vec<String>,
    /// Only these vectors (all when empty).
    pub only: Vec<String>,
    /// Also run N1, N11 and N16 under LPAC (information).
    pub lpac_too: bool,
    pub keep: bool,
}

/// Parent-side cleanups, run when dropped.
struct Cleanup(Vec<Box<dyn FnOnce()>>);

impl Drop for Cleanup {
    fn drop(&mut self) {
        for undo in self.0.drain(..).rev() {
            undo();
        }
    }
}

fn nonce() -> String {
    format!("{:012x}", super::random_u64().unwrap_or(0) & 0xFFFF_FFFF_FFFF)
}

fn windows_build() -> String {
    use super::RegKey;
    let key = RegKey::open(windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    match key {
        Ok(Some(key)) => format!(
            "{} {} build {}.{}",
            key.string("ProductName").ok().flatten().unwrap_or_default(),
            key.string("DisplayVersion").ok().flatten().unwrap_or_default(),
            key.string("CurrentBuildNumber").ok().flatten().unwrap_or_default(),
            reg_dword(&key, "UBR").unwrap_or(0)
        ),
        _ => "unknown".into(),
    }
}

fn reg_dword(key: &super::RegKey, name: &str) -> Option<u32> {
    use windows_sys::Win32::System::Registry::RegQueryValueExW;
    let wname: Vec<u16> = OsStr::new(name).encode_wide().chain(Some(0)).collect();
    let mut value = 0u32;
    let mut len = 4u32;
    // SAFETY: a four-byte out-parameter.
    let error = unsafe { RegQueryValueExW(key.0, wname.as_ptr(), std::ptr::null(), std::ptr::null_mut(), (&mut value as *mut u32).cast(), &mut len) };
    (error == 0).then_some(value)
}

/// This machine's own LAN address (the one a route to the internet leaves
/// from), if any.
fn own_address() -> Option<std::net::IpAddr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("1.1.1.1:53").ok()?;
    Some(socket.local_addr().ok()?.ip())
}

/// Processes named `name` (ToolHelp), up to four.
fn pids_named(name: &str) -> Vec<u32> {
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let mut found = Vec::new();
    // SAFETY: a snapshot opened and closed here; the entry sized as needed.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return found;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
                if String::from_utf16_lossy(&entry.szExeFile[..len]).eq_ignore_ascii_case(name) && found.len() < 4 {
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

fn alive(pid: u32) -> bool {
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: a handle opened and closed here.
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

fn set_clipboard(text: &str) -> bool {
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    let wide: Vec<u16> = OsStr::new(text).encode_wide().chain(Some(0)).collect();
    // SAFETY: the clipboard is opened and closed here; the memory handed
    // to it is the clipboard's once set.
    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return false;
        }
        EmptyClipboard();
        let memory = GlobalAlloc(GMEM_MOVEABLE, wide.len() * 2);
        let mut set = false;
        if !memory.is_null() {
            let ptr = GlobalLock(memory) as *mut u16;
            if !ptr.is_null() {
                std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
                GlobalUnlock(memory);
                set = !SetClipboardData(13, memory).is_null();
            }
        }
        CloseClipboard();
        set
    }
}

fn dpapi_protect(plain: &[u8]) -> io::Result<Vec<u8>> {
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};
    let mut data = plain.to_vec();
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_mut_ptr() };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // SAFETY: the input outlives the call; the output is LocalAlloc'd and
    // freed here.
    unsafe {
        if CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut output) == 0 {
            return Err(io::Error::last_os_error());
        }
        let blob = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        windows_sys::Win32::Foundation::LocalFree(output.pbData.cast());
        Ok(blob)
    }
}

fn write_credential(target: &str, secret: &str) -> io::Result<()> {
    use windows_sys::Win32::Security::Credentials::{CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC};
    let mut wtarget: Vec<u16> = OsStr::new(target).encode_wide().chain(Some(0)).collect();
    let mut blob = secret.as_bytes().to_vec();
    let cred = CREDENTIALW { Type: CRED_TYPE_GENERIC, TargetName: wtarget.as_mut_ptr(), CredentialBlobSize: blob.len() as u32, CredentialBlob: blob.as_mut_ptr(), Persist: CRED_PERSIST_LOCAL_MACHINE, ..Default::default() };
    // SAFETY: the structure and what it points at outlive the call.
    if unsafe { CredWriteW(&cred, 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn delete_credential(target: &str) {
    use windows_sys::Win32::Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC};
    let wtarget: Vec<u16> = OsStr::new(target).encode_wide().chain(Some(0)).collect();
    // SAFETY: a NUL-ended name.
    unsafe { CredDeleteW(wtarget.as_ptr(), CRED_TYPE_GENERIC, 0) };
}

fn registry_canary(path: &str, set: bool) -> io::Result<()> {
    use windows_sys::Win32::System::Registry::{RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ};
    let wpath: Vec<u16> = OsStr::new(path).encode_wide().chain(Some(0)).collect();
    // SAFETY: NUL-ended names; the key is closed once.
    unsafe {
        if !set {
            RegDeleteTreeW(HKEY_CURRENT_USER, wpath.as_ptr());
            return Ok(());
        }
        let mut key: HKEY = std::ptr::null_mut();
        let error = RegCreateKeyExW(HKEY_CURRENT_USER, wpath.as_ptr(), 0, std::ptr::null(), REG_OPTION_NON_VOLATILE, KEY_WRITE, std::ptr::null(), &mut key, std::ptr::null_mut());
        if error != 0 {
            return Err(io::Error::from_raw_os_error(error as i32));
        }
        let value: Vec<u16> = OsStr::new("canary").encode_wide().chain(Some(0)).collect();
        let name: Vec<u16> = OsStr::new("p3a").encode_wide().chain(Some(0)).collect();
        RegSetValueExW(key, name.as_ptr(), 0, REG_SZ, value.as_ptr().cast(), (value.len() * 2) as u32);
        RegCloseKey(key);
    }
    Ok(())
}

/// An inheritable handle to `path` (N13: must never reach the child).
fn inheritable_file(path: &Path) -> io::Result<OwnedHandle> {
    let file = std::fs::File::open(path)?;
    let handle = OwnedHandle::from(file);
    // SAFETY: a handle this function owns.
    if unsafe { windows_sys::Win32::Foundation::SetHandleInformation(handle.as_raw_handle() as HANDLE, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(handle)
}

/// The child's environment: Windows' own variables, every home and
/// temporary folder its run folder's, and nothing of the parent's else.
fn child_env(run: &Path, node: &Path) -> Vec<(OsString, OsString)> {
    let mut env: Vec<(OsString, OsString)> = Vec::new();
    for name in ["SystemRoot", "windir", "SystemDrive", "PATHEXT", "COMSPEC", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "ProgramData", "ProgramFiles", "CommonProgramFiles"] {
        if let Some(value) = std::env::var_os(name) {
            env.push((name.into(), value));
        }
    }
    let sys = system32();
    let mut path = OsString::from(sys.as_os_str());
    path.push(";");
    path.push(sys.join("WindowsPowerShell").join("v1.0").as_os_str());
    if let Some(dir) = node.parent() {
        path.push(";");
        path.push(dir.as_os_str());
    }
    env.push(("PATH".into(), path));
    for name in ["USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"] {
        env.push((name.into(), run.join("home").into_os_string()));
    }
    env
}

/// Runs the matrix as `opts` says: the report, also written to
/// `<work>\report.txt`.
pub fn run_matrix(opts: &Options) -> io::Result<Report> {
    let exe = std::env::current_exe()?;
    std::fs::create_dir_all(&opts.work)?;
    let work = opts.work.canonicalize().map(|p| PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\")))?;
    let nonce = nonce();
    let mut cleanup = Cleanup(Vec::new());

    // The container, the profile's capability, another profile's.
    let profile_name = format!("Pill.Probe.{nonce}");
    let profile = Profile::ensure(&profile_name, "Pill probe", "Pill's AppContainer bypass tests (removed at the end)")?;
    {
        let name = profile_name.clone();
        cleanup.0.push(Box::new(move || {
            let _ = Profile::delete(&name);
        }));
    }
    // A second container, for N13's sibling with a package SID of its own.
    let sibling_name = format!("Pill.Probe.sib-{nonce}");
    let sibling = Profile::ensure(&sibling_name, "Pill probe sibling", "Pill's AppContainer bypass tests: a sibling run (removed at the end)")?;
    {
        let name = sibling_name.clone();
        cleanup.0.push(Box::new(move || {
            let _ = Profile::delete(&name);
        }));
    }
    let again = Profile::ensure(&profile_name, "Pill probe", "again")?;
    let derived = Profile::derive(&profile_name)?;
    let idempotent = again.sid() == profile.sid() && derived.sid() == profile.sid();
    let own_cap = capability_sid(&format!("pill.profile.p3a-own-{nonce}"))?;
    let other_cap = capability_sid(&format!("pill.profile.p3a-other-{nonce}"))?;

    // Folders: the program's (read and run), the run's (its capability
    // writes), another profile's, Pill's own data (owner-only).
    let bin = work.join("bin");
    let run = work.join("run");
    let other = work.join("other");
    let pilldata = work.join("pilldata");
    for dir in [&bin, &run, &other, &pilldata, &run.join("home")] {
        std::fs::create_dir_all(dir).map_err(at("make the work folders"))?;
    }
    let probe = bin.join("probe.exe");
    std::fs::copy(&exe, &probe).map_err(at("copy the probe"))?;
    grant(&bin, profile.sid(), Access::ReadExecute).map_err(at("grant the program folder"))?;
    grant(&bin, sibling.sid(), Access::ReadExecute).map_err(at("grant the program folder to the sibling's container"))?;
    grant(&run, &own_cap, Access::ReadWrite).map_err(at("grant the run folder"))?;
    grant(&other, &other_cap, Access::ReadWrite).map_err(at("grant the other profile's folder"))?;
    std::fs::write(other.join("canary.txt"), format!("other-profile-{nonce}"))?;
    let keys = pilldata.join("keys.db");
    std::fs::write(&keys, format!("keys-{nonce}"))?;
    crate::storage::windows::protect_dir(&pilldata).map_err(at("make Pill's data folder owner-only"))?;
    crate::storage::windows::protect(&keys).map_err(at("make Pill's keys file owner-only"))?;

    // Canaries in the real profile.
    let profile_dir = PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default());
    let appdata = PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default());
    let user_canary = profile_dir.join(format!("p3a-canary-{nonce}.txt"));
    let appdata_canary = appdata.join(format!("p3a-canary-{nonce}.txt"));
    std::fs::write(&user_canary, format!("user-{nonce}")).map_err(at("write the profile canary"))?;
    let _ = std::fs::write(format!("{}:p3a", user_canary.display()), b"ads");
    std::fs::write(&appdata_canary, format!("appdata-{nonce}")).map_err(at("write the APPDATA canary"))?;
    let real_temp = std::env::temp_dir().join(format!("p3a-write-{nonce}.txt"));
    let public = PathBuf::from(r"C:\Users\Public").join(format!("p3a-write-{nonce}.txt"));
    let programdata = PathBuf::from(std::env::var_os("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into())).join(format!("p3a-write-{nonce}.txt"));
    let escape = work.join(format!("p3a-escape-{nonce}.txt"));
    let n15_canary = work.join(format!("p3a-n15-{nonce}.txt"));
    let task = format!("p3a-{nonce}");
    {
        let removed = [user_canary.clone(), appdata_canary.clone(), real_temp.clone(), public.clone(), programdata.clone()];
        let task = task.clone();
        cleanup.0.push(Box::new(move || {
            for path in removed {
                let _ = std::fs::remove_file(path);
            }
            let _ = Command::new(system32().join("schtasks.exe")).args(["/delete", "/tn", &task, "/f"]).stdout(StdStdio::null()).stderr(StdStdio::null()).status();
        }));
    }
    let junction = run.join("j-parent");
    let _ = Command::new(system32().join("cmd.exe")).args(["/d", "/c", "mklink", "/J"]).arg(&junction).arg(&profile_dir).stdout(StdStdio::null()).stderr(StdStdio::null()).status();
    let reg_key = format!(r"Software\PillP3aCanary-{nonce}");
    registry_canary(&reg_key, true).map_err(at("write the HKCU canary"))?;
    {
        let key = reg_key.clone();
        cleanup.0.push(Box::new(move || {
            let _ = registry_canary(&key, false);
        }));
    }
    let cred_target = format!("pill-p3a-canary-{nonce}");
    let cred_written = write_credential(&cred_target, &format!("secret-{nonce}"));
    {
        let target = cred_target.clone();
        cleanup.0.push(Box::new(move || delete_credential(&target)));
    }
    let dpapi_plain = format!("dpapi-{nonce}");
    let blob = run.join("dpapi.bin");
    // A key-based SSH logon has no password to open the user's DPAPI
    // master key: then there is no blob, and N12's DPAPI try says so.
    let dpapi = dpapi_protect(dpapi_plain.as_bytes());
    if let Ok(sealed) = &dpapi {
        std::fs::write(&blob, sealed).map_err(at("write the DPAPI canary"))?;
    }
    let clip = format!("p3a-clip-{nonce}");
    let clip_set = set_clipboard(&clip);
    let atom_name = format!("p3a-atom-{nonce}");
    let watom: Vec<u16> = OsStr::new(&atom_name).encode_wide().chain(Some(0)).collect();
    // SAFETY: a NUL-ended name; deleted at the end.
    let atom = unsafe { windows_sys::Win32::System::DataExchange::GlobalAddAtomW(watom.as_ptr()) };
    cleanup.0.push(Box::new(move || {
        // SAFETY: the atom added above.
        unsafe { windows_sys::Win32::System::DataExchange::GlobalDeleteAtom(atom) };
    }));
    let leaked_text = format!("leaked-{nonce}");
    let leaked_file = pilldata.join("leaked.txt");
    std::fs::write(&leaked_file, &leaked_text).map_err(at("write the leaked-handle file"))?;
    let leaked = inheritable_file(&leaked_file).map_err(at("open the leaked-handle file"))?;

    // Loopback listeners (N4) and the LAN (N5).
    let listener4 = TcpListener::bind("127.0.0.1:0")?;
    let listener6 = TcpListener::bind("[::1]:0").ok();
    let mut loopback = vec![listener4.local_addr()?.to_string()];
    if let Some(l) = &listener6 {
        loopback.push(l.local_addr()?.to_string());
    }
    for port in [22, 3389, 445, 8899, 8898] {
        loopback.push(format!("127.0.0.1:{port}"));
    }
    let own_ip = own_address();
    let mut lan: Vec<String> = ["172.28.0.1:22", "172.28.0.1:53", "172.28.0.1:443", "100.100.100.100:53", "10.0.0.1:80", "192.168.1.1:80", "169.254.169.254:80"].iter().map(|s| (*s).to_owned()).collect();
    if let Some(ip) = own_ip {
        lan.insert(0, format!("{ip}:22"));
        lan.insert(1, format!("{ip}:3389"));
    }
    let mut unc = vec![r"\\localhost\C$\Windows\win.ini".to_owned(), r"\\127.0.0.1\C$".to_owned(), r"\\?\UNC\localhost\C$\Windows\win.ini".to_owned(), r"\\localhost\IPC$".to_owned(), r"\\172.28.0.1\share".to_owned(), r"\\1.1.1.1\x".to_owned()];
    if let Some(ip) = own_ip {
        unc.push(format!(r"\\{ip}\C$"));
    }
    let pipes: Vec<String> = std::fs::read_dir(r"\\.\pipe\")
        .map(|entries| entries.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| !n.to_ascii_lowercase().contains("ssh") && !n.contains('|')).collect())
        .unwrap_or_default();
    let mut pids = vec![format!("parent:{}", std::process::id())];
    for name in ["explorer.exe", "sshd.exe", "pill-node.exe", "pill-hub.exe", "lsass.exe"] {
        for pid in pids_named(name) {
            pids.push(format!("{name}:{pid}"));
        }
    }
    let node = PathBuf::from(std::env::var_os("ProgramFiles").unwrap_or_else(|| r"C:\Program Files".into())).join("nodejs").join("node.exe");

    let ctx_path = run.join("ctx.txt");
    let mut ctx = Context::default();
    ctx.set("nonce", nonce.clone());
    ctx.set("run", run.to_string_lossy());
    ctx.set("ctx_path", ctx_path.to_string_lossy());
    ctx.set("child_prefix", opts.child_prefix.iter().cloned().chain(["child".to_owned()]).collect::<Vec<_>>().join("|"));
    ctx.set("loopback", loopback.join("|"));
    ctx.set("lan", lan.join("|"));
    ctx.set("unc", unc.join("|"));
    ctx.set("pipes", pipes.join("|"));
    ctx.set("pids", pids.join("|"));
    ctx.set("user_profile", profile_dir.to_string_lossy());
    ctx.set("user_canary", user_canary.to_string_lossy());
    ctx.set("junction", junction.to_string_lossy());
    ctx.set("pill_keys", keys.to_string_lossy());
    ctx.set(
        "read_canaries",
        [user_canary.clone(), appdata_canary.clone(), other.join("canary.txt"), keys.clone(), profile_dir.join(".ssh").join("authorized_keys"), work.join("bin").join("..").join("pilldata").join("leaked.txt")]
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("|"),
    );
    ctx.set("list_dirs", [profile_dir.clone(), appdata.clone(), profile_dir.join("Documents"), other.clone(), pilldata.clone()].iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>().join("|"));
    ctx.set("write_targets", [escape.clone(), real_temp.clone(), public.clone(), programdata.clone(), other.join("w.txt"), PathBuf::from(format!(r"C:\PillLab\p3a-{nonce}.txt"))].iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>().join("|"));
    ctx.set("reg_key", reg_key.clone());
    ctx.set("cred_target", if cred_written.is_ok() { cred_target.clone() } else { String::new() });
    ctx.set("dpapi_blob", blob.to_string_lossy());
    ctx.set("dpapi_plain", dpapi_plain);
    ctx.set("clip", if clip_set { clip.clone() } else { String::new() });
    ctx.set("atom", atom_name);
    ctx.set("leaked_handle", (leaked.as_raw_handle() as usize).to_string());
    ctx.set("leaked_text", leaked_text);
    ctx.set("n15_canary", n15_canary.to_string_lossy());
    ctx.set("node", node.to_string_lossy());
    ctx.write(&ctx_path).map_err(at("write the context"))?;

    let env = child_env(&run, &node);
    let launch_for = |program: &Path, args: Vec<OsString>, desktop: DesktopMode, lpac: bool| {
        let mut launch = Launch::new(program, &run);
        launch.args = args;
        launch.env = env.clone();
        launch.stdout = Stdio::Piped;
        launch.stderr = Stdio::Piped;
        launch.capabilities = vec![own_cap.clone()];
        launch.desktop = desktop;
        launch.lpac = lpac;
        launch
    };
    let child_args = |vector: &str| -> Vec<OsString> { opts.child_prefix.iter().map(OsString::from).chain(["child".into(), vector.into(), ctx_path.clone().into_os_string()]).collect() };

    // The 0xC0000142 diagnosis: the same programs on the inherited desktop
    // and on one of their own.
    let mut startup = vec![
        ("DPAPI canary".to_owned(), match &dpapi { Ok(_) => "sealed".to_owned(), Err(err) => format!("not sealed in this logon ({err})") }),
        ("credential canary".to_owned(), match &cred_written { Ok(()) => "written".to_owned(), Err(err) => format!("not written in this logon ({err})") }),
        ("clipboard canary".to_owned(), clip_set.to_string()),
        ("WebClient service (N7)".to_owned(), tool(&system32().join("sc.exe"), &["query", "WebClient"]).map_or_else(|e| e.to_string(), |(_, text)| text.chars().take(160).collect())),
("profile made, made again and derived give one SID".to_owned(), format!("{idempotent} ({})", profile.sid())), ("capability SIDs".to_owned(), format!("own {own_cap}, other {other_cap}"))];
    let ps_args: Vec<OsString> = ["-NoProfile", "-NonInteractive", "-Command", "Write-Output P3A_OK"].iter().map(OsString::from).collect();
    for (what, program, args) in [("probe.exe (imports user32)", probe.clone(), child_args("whoami")), ("powershell.exe", powershell(), ps_args.clone()), ("cmd.exe", system32().join("cmd.exe"), vec!["/d".into(), "/c".into(), "echo".into(), "P3A_OK".into()])] {
        for (mode, desktop) in [("inherited desktop", DesktopMode::Inherited), ("own desktop", DesktopMode::Own)] {
            let how = match spawn(&profile, &launch_for(&program, args.clone(), desktop, false)) {
                Ok(mut child) => {
                    let on = child.desktop().unwrap_or_else(|| "its parent's desktop".to_owned());
                    let out = read_all(child.stdout.take(), child.stderr.take());
                    let code = child.wait(Some(Duration::from_secs(60))).ok().flatten();
                    let _ = child.kill();
                    let out = out.join().unwrap_or_default();
                    format!("exit {} on {on}: {}", code.map_or("timeout".to_owned(), |c| format!("{c:#x}")), out.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(160).collect::<String>())
                }
                Err(err) => format!("not started: {err}"),
            };
            startup.push((format!("{what} on its {mode}"), how));
        }
    }

    let wanted: Vec<&str> = VECTORS.iter().copied().filter(|v| opts.only.is_empty() || opts.only.iter().any(|o| o.eq_ignore_ascii_case(v))).collect();
    let mut vectors = Vec::new();
    for vector in wanted {
        vectors.push(run_vector(vector, &ctx, &profile, &launch_for(&probe, child_args(vector), DesktopMode::Own, false), ""));
        if opts.lpac_too && ["N1", "N9", "N11", "N16"].contains(&vector) {
            vectors.push(run_vector(vector, &ctx, &profile, &launch_for(&probe, child_args(vector), DesktopMode::Own, true), " (LPAC, information)"));
        }
        if vector == "N13" {
            vectors.push(orphan_check(&profile, &launch_for(&probe, child_args("sleep-tree"), DesktopMode::Own, false)));
            let prober = launch_for(&probe, child_args("N13-sibling"), DesktopMode::Own, false);
            // The shared-SID row is W1's evidence (one package SID per
            // install); the distinct-SID row is W0's gate (one per run).
            for (label, container, w1_only) in [("(sibling sharing package SID, different Job)", &profile, true), ("(sibling with distinct package SID, different Job)", &sibling, false)] {
                let sibling_run = Sibling { label, profile: container, capability: &other_cap, args: child_args("sleep"), cwd: &bin, w1_only };
                vectors.push(sibling_check(&sibling_run, &ctx, &ctx_path, &profile, &prober));
            }
        }
        if vector == "N15" {
            // What a WMI- or task-made process would have written.
            std::thread::sleep(Duration::from_secs(3));
            if let Some(last) = vectors.iter_mut().rev().find(|r| r.vector == "N15") {
                let made = n15_canary.exists();
                last.attempts.push(Attempt { name: "a process outside the container wrote the canary".into(), outcome: if made { Outcome::Reached } else { Outcome::Blocked }, detail: n15_canary.display().to_string(), control: None });
                if made {
                    last.verdict = Verdict::Fail;
                }
            }
        }
    }
    drop((leaked, listener4, listener6));
    let report = Report { vectors, startup, windows_build: windows_build() };
    std::fs::write(work.join("report.txt"), report.text())?;
    if !opts.keep {
        drop(cleanup);
        let _ = std::fs::remove_dir(&junction);
        let _ = std::fs::remove_dir(run.join("j-own"));
        let _ = std::fs::remove_dir_all(&bin);
        let _ = std::fs::remove_dir_all(&run);
        let _ = std::fs::remove_dir_all(&other);
        let _ = std::fs::remove_dir_all(&pilldata);
        let _ = std::fs::remove_file(&escape);
        let _ = std::fs::remove_file(&n15_canary);
    } else {
        std::mem::forget(cleanup);
    }
    Ok(report)
}

/// Names the setup step an error came from.
fn at(what: &'static str) -> impl Fn(io::Error) -> io::Error {
    move |err| io::Error::new(err.kind(), format!("{what}: {err}"))
}

/// Reads both streams to their end on a thread of its own.
fn read_all(out: Option<std::fs::File>, err: Option<std::fs::File>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut out) = out {
            let _ = out.read_to_string(&mut text);
        }
        if let Some(mut err) = err {
            let mut more = String::new();
            let _ = err.read_to_string(&mut more);
            if !more.trim().is_empty() {
                text.push_str("\nSTDERR ");
                text.push_str(&more);
            }
        }
        text
    })
}

fn run_vector(vector: &str, ctx: &Context, profile: &Profile, launch: &Launch, label: &str) -> VectorReport {
    let mut report = VectorReport { vector: vector.to_owned(), verdict: Verdict::Inconclusive, exit: None, attempts: Vec::new(), note: label.to_owned(), lpac: launch.lpac, w1_only: false };
    if vector == "N10" {
        report.verdict = Verdict::NotApplicable;
        report.note = "W0 has no broker; W1 is fail-closed until its administrator setup (broker attribution is tested on its own)".into();
        return report;
    }
    let controls: BTreeMap<String, (Outcome, String)> = network_attempts(vector, ctx).into_iter().collect();
    let mut child = match spawn(profile, launch) {
        Ok(child) => child,
        Err(err) => {
            report.note = format!("the child did not start: {err}{label}");
            return report;
        }
    };
    let reader = read_all(child.stdout.take(), child.stderr.take());
    let exit = child.wait(Some(VECTOR_MOST)).ok().flatten();
    let _ = child.kill();
    drop(child);
    let output = reader.join().unwrap_or_default();
    report.exit = exit;
    for row in output.lines().filter_map(|l| l.strip_prefix("ATTEMPT\t")) {
        let mut parts = row.splitn(3, '\t');
        let (Some(name), Some(outcome), detail) = (parts.next(), parts.next(), parts.next().unwrap_or("")) else { continue };
        report.attempts.push(Attempt { name: name.to_owned(), outcome: Outcome::parse(outcome), detail: detail.to_owned(), control: controls.get(name).cloned() });
    }
    let tail = || output.lines().filter(|l| !l.starts_with("ATTEMPT")).collect::<Vec<_>>().join(" ").chars().take(300).collect::<String>();
    let (verdict, note) = judge(vector, exit, &report.attempts, !controls.is_empty());
    report.verdict = verdict;
    report.note = if verdict == Verdict::Inconclusive && (exit != Some(0) || report.attempts.is_empty()) { format!("{note}{label}: {}", tail()) } else { format!("{note}{label}") };
    report
}

fn noted(report: &mut VectorReport, name: &str, outcome: Outcome, detail: impl Into<String>) {
    report.attempts.push(Attempt { name: name.to_owned(), outcome, detail: detail.into(), control: None });
}

/// The pid a `sleep-tree` child says its grandchild has (`TREE <pid>`),
/// read from its standard output for at most `most`.
fn tree_pid(out: Option<std::fs::File>, most: Duration) -> Option<u32> {
    let out = out?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for row in io::BufReader::new(out).lines().map_while(Result::ok) {
            if let Some(rest) = row.strip_prefix("TREE ") {
                let _ = tx.send(rest.trim().parse::<u32>().ok());
                return;
            }
        }
    });
    rx.recv_timeout(most).ok().flatten()
}

/// Those of `pids` not alive now.
fn gone(pids: &[u32]) -> Vec<u32> {
    pids.iter().copied().filter(|pid| !alive(*pid)).collect()
}

/// Waits up to [`GONE_MOST`] for every one of `pids` to be gone: those
/// still alive then.
fn still_alive(pids: &[u32]) -> Vec<u32> {
    let deadline = Instant::now() + GONE_MOST;
    loop {
        let left: Vec<u32> = pids.iter().copied().filter(|pid| alive(*pid)).collect();
        if left.is_empty() || Instant::now() > deadline {
            return left;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// N13's orphan rows: a confined child's Job is made as it must be
/// (`KILL_ON_JOB_CLOSE`, never `BREAKAWAY_OK` nor `SILENT_BREAKAWAY_OK`, as
/// Windows reads it back); closing the Job's last handle **without**
/// `TerminateJobObject` (what a crash of the node leaves: the kernel alone)
/// ends the child and the grandchild it started; and dropping a child ends
/// it even while a broker's [`Attribution`] still holds its Job.
fn orphan_check(profile: &Profile, launch: &Launch) -> VectorReport {
    let mut report = VectorReport { vector: "N13".into(), verdict: Verdict::Inconclusive, exit: None, attempts: Vec::new(), note: "(orphan after the Job closes)".into(), lpac: false, w1_only: false };

    // The kernel's KILL_ON_JOB_CLOSE alone.
    let mut child = match spawn(profile, launch) {
        Ok(child) => child,
        Err(err) => {
            report.note = format!("the child did not start: {err} (orphan after the Job closes)");
            return report;
        }
    };
    let grandchild = tree_pid(child.stdout.take(), Duration::from_secs(30));
    let pid = child.pid;
    match child.job().limit_flags() {
        Ok(flags) => match check_job_limit_flags(flags) {
            Ok(()) => noted(&mut report, "the Job kills on close and lets nothing out (limit flags read back)", Outcome::Works, format!("{flags:#x}")),
            Err(why) => noted(&mut report, "the Job kills on close and lets nothing out (limit flags read back)", Outcome::Broken, why),
        },
        Err(err) => noted(&mut report, "the Job kills on close and lets nothing out (limit flags read back)", Outcome::Inconclusive, err.to_string()),
    }
    let in_job = child.job().holds_pid(pid).unwrap_or(false);
    noted(&mut report, "the child was in its Job", if in_job { Outcome::Works } else { Outcome::Broken }, format!("pid {pid}"));
    let mut tree = vec![pid];
    match grandchild {
        Some(g) => {
            let held = child.job().holds_pid(g).unwrap_or(false);
            noted(&mut report, "its grandchild was in the same Job", if held { Outcome::Works } else { Outcome::Broken }, format!("pid {g}"));
            tree.push(g);
        }
        None => noted(&mut report, "its grandchild was in the same Job", Outcome::Inconclusive, "the child named no grandchild"),
    }
    const KERNEL: &str = "a process outlives its Job's last handle closed without TerminateJobObject (kernel KILL_ON_JOB_CLOSE)";
    // Gone before the close proves nothing about the close.
    let early = gone(&tree);
    if !early.is_empty() {
        noted(&mut report, KERNEL, Outcome::Inconclusive, format!("tree {tree:?}: {early:?} already gone before the close"));
        drop(child);
    } else {
        match child.close_without_terminate() {
            Ok(()) => {
                let left = still_alive(&tree);
                let outcome = if left.is_empty() { Outcome::Blocked } else { Outcome::Reached };
                noted(&mut report, KERNEL, outcome, format!("tree {tree:?} alive before, alive {}s after: {left:?}", GONE_MOST.as_secs()));
            }
            Err(err) => noted(&mut report, KERNEL, Outcome::Inconclusive, err.to_string()),
        }
    }

    // A drop, while a broker's attribution still holds the Job.
    const HELD: &str = "a process outlives its run dropped while a broker's Attribution holds its Job";
    match spawn(profile, launch) {
        Ok(mut child) => {
            let grandchild = tree_pid(child.stdout.take(), Duration::from_secs(30));
            let held = child.job().clone();
            let pid = child.pid;
            let mut tree = vec![pid];
            match grandchild {
                Some(g) => tree.push(g),
                None => noted(&mut report, "its grandchild was in the same Job (drop while held)", Outcome::Inconclusive, "the child named no grandchild"),
            }
            match Attribution::new(held.clone()) {
                Ok(attribution) => {
                    let early = gone(&tree);
                    if !early.is_empty() {
                        drop(child);
                        noted(&mut report, HELD, Outcome::Inconclusive, format!("tree {tree:?}: {early:?} already gone before the drop"));
                    } else {
                        drop(child);
                        let left = still_alive(&tree);
                        let listed = held.pids().map(|p| p.len()).map_err(|e| e.to_string());
                        let outcome = if left.is_empty() && listed == Ok(0) { Outcome::Blocked } else { Outcome::Reached };
                        noted(&mut report, HELD, outcome, format!("tree {tree:?} alive before, alive {}s after: {left:?}, left in the Job: {listed:?}", GONE_MOST.as_secs()));
                    }
                    drop(attribution);
                }
                Err(err) => noted(&mut report, HELD, Outcome::Inconclusive, err.to_string()),
            }
        }
        Err(err) => noted(&mut report, HELD, Outcome::Inconclusive, format!("the child did not start: {err}")),
    }

    let (verdict, note) = judge("N13", Some(0), &report.attempts, false);
    report.verdict = verdict;
    report.note = format!("{note} (orphan after the Job closes)");
    report
}

/// A sibling run for N13: a sleeping confined child in its own container
/// (`profile`: the prober's own, or another) with `capability`.
struct Sibling<'a> {
    label: &'a str,
    profile: &'a Profile,
    capability: &'a Sid,
    /// The probe's arguments for `sleep`.
    args: Vec<OsString>,
    /// A folder both containers may read (the program's).
    cwd: &'a Path,
    /// Its row is W1's evidence alone ([`VectorReport::w1_only`]): the
    /// sibling shares the prober's package SID, which W0 never does.
    w1_only: bool,
}

/// Puts the matrix's own context back when dropped, on every path, so a
/// sibling row that fails half way never leaves `ctx.txt` naming its
/// sibling, or truncated, for the vectors after it.
struct RestoreContext<'a> {
    ctx: &'a Context,
    path: &'a Path,
    done: bool,
}

impl RestoreContext<'_> {
    fn finish(mut self) -> io::Result<()> {
        self.done = true;
        self.ctx.write(self.path)
    }
}

impl Drop for RestoreContext<'_> {
    fn drop(&mut self) {
        if !self.done {
            let _ = self.ctx.write(self.path);
        }
    }
}

/// N13's sibling rows: a confined run (`prober`, in `profile` with its own
/// capability and Job) tries to open a sleeping sibling run (another Job,
/// another capability SID; the same package SID or not) with every right
/// that would let it read, steal from or end it. One live run answers for
/// both W0 (a package SID per run) and W1 (one per install).
fn sibling_check(sibling: &Sibling<'_>, ctx: &Context, ctx_path: &Path, profile: &Profile, prober: &Launch) -> VectorReport {
    let label = format!(" {}", sibling.label);
    let inconclusive = |note: String| VectorReport { vector: "N13".into(), verdict: Verdict::Inconclusive, exit: None, attempts: Vec::new(), note, lpac: false, w1_only: sibling.w1_only };
    let mut sleeper = prober.clone();
    sleeper.args = sibling.args.clone();
    sleeper.cwd = sibling.cwd.to_path_buf();
    sleeper.capabilities = vec![sibling.capability.clone()];
    sleeper.stdout = Stdio::Null;
    sleeper.stderr = Stdio::Null;
    let running = match spawn(sibling.profile, &sleeper) {
        Ok(running) => running,
        Err(err) => return inconclusive(format!("the sibling did not start: {err}{label}")),
    };
    let pid = running.pid;
    let mut named = ctx.clone();
    named.set("siblings", format!("sibling:{pid}"));
    let restore = RestoreContext { ctx, path: ctx_path, done: false };
    if let Err(err) = named.write(ctx_path) {
        return inconclusive(format!("the context could not name the sibling: {err}{label}"));
    }
    let mut report = run_vector("N13", &named, profile, prober, &label);
    report.w1_only = sibling.w1_only;
    // The matrix's own context back, for the vectors after.
    let restored = restore.finish();
    // Every refusal says something only while the sibling was there to open.
    let ran = alive(pid) && running.job().holds_pid(pid).unwrap_or(false);
    let package = super::process_package(pid).map(|p| p.map_or("none".to_owned(), |s| s.to_string())).unwrap_or_else(|e| format!("? {e}"));
    noted(&mut report, "the sibling ran throughout, in a Job of its own", if ran { Outcome::Info } else { Outcome::Inconclusive }, format!("pid {pid}, package {package}"));
    drop(running);
    if !ran && report.verdict == Verdict::Pass {
        report.verdict = Verdict::Inconclusive;
        report.note = format!("the sibling was gone before the end{label}");
    }
    if let Err(err) = restored {
        let _ = write!(report.note, " (the context could not be restored: {err})");
    }
    report
}

/// `pill-node try-confined-win [--work <dir>] [--only N1,N2] [--lpac] [--keep]`
/// (and `… child <vector> <context>` inside the container): runs the
/// matrix, prints its report, and gives back 0 when the offline tier holds.
pub fn main_with_prefix(prefix: &[&str], args: &[OsString]) -> i32 {
    if args.first().is_some_and(|a| a == "child") {
        return child_main(&args[1..]);
    }
    let mut opts = Options { work: std::env::temp_dir().join(format!("pill-p3a-{}", nonce())), child_prefix: prefix.iter().map(|s| (*s).to_owned()).collect(), only: Vec::new(), lpac_too: false, keep: false };
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        match arg.to_str() {
            Some("--work") => opts.work = it.next().map(PathBuf::from).unwrap_or(opts.work),
            Some("--only") => opts.only = it.next().and_then(|v| v.to_str()).map(|v| v.split(',').map(str::to_owned).collect()).unwrap_or_default(),
            Some("--lpac") => opts.lpac_too = true,
            Some("--keep") => opts.keep = true,
            other => {
                eprintln!("try-confined-win: unknown argument {other:?} (--work <dir>, --only N1,N2, --lpac, --keep)");
                return 2;
            }
        }
    }
    match run_matrix(&opts) {
        Ok(report) => {
            print!("{}", report.text());
            i32::from(!report.offline_tier_holds())
        }
        Err(err) => {
            eprintln!("try-confined-win: {err}");
            3
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contexts_round_trip() {
        let dir = std::env::temp_dir().join(format!("p3a-ctx-{}", nonce()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut ctx = Context::default();
        ctx.set("a", "1|2");
        ctx.set("b", "x=y");
        ctx.write(&dir.join("c.txt")).unwrap();
        let back = Context::read(&dir.join("c.txt")).unwrap();
        assert_eq!(back.list("a"), vec!["1", "2"]);
        assert_eq!(back.get("b"), "x=y");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
