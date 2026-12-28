//! What macOS says of the processes a held browser's sandbox is around, and
//! the way from Agent Browser to its Chrome.
//!
//! **Whose a process is.** Each node, each profile, each of its rooms and each
//! session in one has a mark: the name of a service there is none of, which the
//! Seatbelt profiles of what is in it alone let be looked up. The kernel says whether a process may ([`held_by`]), of any
//! process at any time. A sandbox is for good and all a process starts is in
//! it, so nothing that runs in there can lose its mark: not by ending its
//! service, removing its socket, changing its arguments or leaving its parent.
//!
//! **Its debugging port.** Agent Browser 0.45.0 drives Chrome over TCP and no
//! other way, and Seatbelt cannot tell one listener on a port from another's.
//! So nothing in the sandbox connects to Chrome's port at all. It connects to
//! one the node itself listens on for as long as the session is there
//! ([`super::relay`]), and the node carries that on, only once the kernel says
//! that the very connection it made is held at its other end by a process in
//! that session's own sandbox ([`to_chrome`]): nothing is sent before.
//!
//! Chrome says its port in its profile's folder only where it chose it itself,
//! and Agent Browser waits for that. So the node says it, naming its own
//! ([`Session::say_port`]).

use std::ffi::{CString, OsStr};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::leftovers::{self, Look, Processes, Since};
use super::relay::{Relay, Told};

/// What every mark starts with. No service has such a name.
pub(super) const MARKS: &str = "dev.pill.browser-room.";

/// The mark no profile lets be looked up: a process that may look it up too is
/// one no profile of this kind is around.
const NO_MARK: &str = "dev.pill.browser-room.none";

// libproc's (sys/proc_info.h).
const PROC_UID_ONLY: u32 = 4;
const PROC_PIDLISTFDS: libc::c_int = 1;
const PROC_PIDFDSOCKETINFO: libc::c_int = 3;
const PROX_FDTYPE_SOCKET: u32 = 2;
/// `struct socket_fdinfo`: its size, and where in it are the socket's family
/// (`psi.soi_family`) and kind (`psi.soi_kind`), and a TCP one's ports, its IP
/// version (`insi_vflag`), addresses (IPv4, in the last four bytes of each
/// sixteen) and state: that of its other end first, then its own.
const SOCKET_INFO: usize = 792;
const SOCKET_FAMILY: usize = 184;
const SOCKET_KIND: usize = 256;
const SOCKET_PEER_PORT: usize = 264;
const SOCKET_PORT: usize = 268;
const SOCKET_VERSION: usize = 288;
const SOCKET_PEER_ADDRESS: usize = 296 + 12;
const SOCKET_ADDRESS: usize = 312 + 12;
const SOCKET_STATE: usize = 344;
const SOCKINFO_TCP: i32 = 2;
const INI_IPV4: u8 = 1;
const TSI_S_LISTEN: i32 = 1;
const TSI_S_ESTABLISHED: i32 = 4;
/// A process that has ended and is not yet waited for (sys/proc.h), and the
/// flag of one that is ending (sys/proc_info.h).
const SZOMB: u32 = 5;
const PROC_FLAG_INEXIT: u32 = 4;

// `sandbox_check` (libSystem's own, as Chrome and Firefox use it).
const SANDBOX_FILTER_GLOBAL_NAME: libc::c_int = 2;
const SANDBOX_CHECK_NO_REPORT: libc::c_int = 0x4000_0000;

unsafe extern "C" {
    fn sandbox_check(pid: libc::pid_t, operation: *const libc::c_char, kind: libc::c_int, ...) -> libc::c_int;
    fn proc_pidfdinfo(pid: libc::c_int, fd: libc::c_int, flavor: libc::c_int, buffer: *mut libc::c_void, size: libc::c_int) -> libc::c_int;
}

/// Whether the sandbox around `pid` is the one with `mark`: 0 may look a name
/// up, 1 may not, anything else is no answer.
fn held_by(pid: libc::pid_t, mark: &str) -> bool {
    let may = |name: &str| {
        let Ok(name) = CString::new(name) else { return -1 };
        // SAFETY: two NUL-terminated strings, the second the one more argument
        // this kind of check reads.
        unsafe { sandbox_check(pid, c"mach-lookup".as_ptr(), SANDBOX_FILTER_GLOBAL_NAME | SANDBOX_CHECK_NO_REPORT, name.as_ptr()) }
    };
    may(mark) == 0 && may(NO_MARK) == 1
}

/// When `pid` started, and whether it has ended since, or is ending; none for
/// one that is not there. (One that is ending starts nothing more, and its
/// sandbox is let go before it is: asked about it then, the kernel lets it look
/// up neither mark, as it does any other sandboxed program.)
fn state(pid: libc::pid_t) -> Option<(Since, bool)> {
    // SAFETY: a zeroed `proc_bsdinfo` is a valid value to fill, and the call
    // fills at most the size said. (Its `1`: one that has ended is told of too.)
    let (info, len) = unsafe {
        let mut info: libc::proc_bsdinfo = std::mem::zeroed();
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        let len = libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 1, (&mut info as *mut libc::proc_bsdinfo).cast(), size);
        (info, len == size)
    };
    len.then_some(((info.pbi_start_tvsec, info.pbi_start_tvusec), info.pbi_status == SZOMB || info.pbi_flags & PROC_FLAG_INEXIT != 0))
}

/// Every process of this user's, those that have ended and are not yet waited
/// for too: the kernel lists them all at one moment. None where they cannot all
/// be read.
fn own_processes() -> Option<Vec<libc::pid_t>> {
    // SAFETY: geteuid takes no arguments and never fails.
    let me = unsafe { libc::geteuid() };
    let mut pids = vec![0 as libc::pid_t; 4096];
    loop {
        let size = std::mem::size_of_val(pids.as_slice());
        // SAFETY: fills at most the bytes said of a buffer that size.
        let bytes = unsafe { libc::proc_listpids(PROC_UID_ONLY, me, pids.as_mut_ptr().cast(), size as libc::c_int) };
        // It answers in bytes, not in how many.
        let bytes = usize::try_from(bytes).ok().filter(|bytes| *bytes > 0)?;
        if bytes < size {
            pids.truncate(bytes / std::mem::size_of::<libc::pid_t>());
            pids.retain(|pid| *pid > 1);
            return Some(pids);
        }
        if pids.len() > 1 << 20 {
            return None;
        }
        pids = vec![0; pids.len() * 2];
    }
}

/// The processes that have a mark.
struct Marked<'a>(&'a str);

impl Processes for Marked<'_> {
    fn list(&self) -> Option<Vec<libc::pid_t>> {
        own_processes()
    }

    /// Asked between two looks at the same process, still running: an answer
    /// about a number that is nobody's, or another's by now, is none.
    fn look(&self, pid: libc::pid_t) -> Look {
        let since = match state(pid) {
            None => return Look::Gone,
            Some((since, true)) => return Look::Ended(since),
            Some((since, false)) => since,
        };
        let ours = held_by(pid, self.0);
        match state(pid) {
            Some((still, false)) if still == since => {
                if ours {
                    Look::Ours(since)
                } else {
                    Look::Another(since)
                }
            }
            Some((still, true)) if still == since => Look::Ended(since),
            _ => Look::Gone,
        }
    }

    // (One that is gone by now is found so when it is next looked at.)
    fn stop(&self, pid: libc::pid_t) {
        // SAFETY: kill(2) of one process just found to be ours, never a group.
        unsafe { libc::kill(pid, libc::SIGSTOP) };
    }

    fn end(&self, pid: libc::pid_t, since: Since) {
        let signal = if self.look(pid) == Look::Ours(since) { libc::SIGKILL } else { libc::SIGCONT };
        // SAFETY: as above, looked at again once it could change no more.
        unsafe { libc::kill(pid, signal) };
    }
}

/// Every process with `mark`.
pub(super) fn marked(mark: &str) -> Vec<libc::pid_t> {
    let marked = Marked(mark);
    marked.list().unwrap_or_default().into_iter().filter(|pid| matches!(marked.look(*pid), Look::Ours(_))).collect()
}

/// Whether any process has `mark`.
#[cfg(test)]
pub(super) fn any_marked(mark: &str) -> bool {
    !marked(mark).is_empty()
}

/// How long the processes with a mark are looked for, to be ended.
const ENDING: Duration = Duration::from_secs(2);

/// Ends every process with `mark`: whether there certainly is none
/// ([`leftovers::end`]).
pub(super) fn end_marked(mark: &str) -> bool {
    leftovers::end(&Marked(mark), ENDING)
}

/// A TCP socket over IPv4 a process has open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Socket {
    state: i32,
    own: SocketAddrV4,
    peer: SocketAddrV4,
}

/// Those `pid` has, by the kernel's own table of what each has open.
fn sockets(pid: libc::pid_t) -> Vec<Socket> {
    // Each a `struct proc_fdinfo`: its number and its kind.
    let mut open = vec![[0u32; 2]; 4096];
    // SAFETY: fills at most the bytes said of a buffer that size.
    let bytes = unsafe { libc::proc_pidinfo(pid, PROC_PIDLISTFDS, 0, open.as_mut_ptr().cast(), std::mem::size_of_val(open.as_slice()) as libc::c_int) };
    open.truncate(usize::try_from(bytes).unwrap_or(0) / std::mem::size_of::<[u32; 2]>());
    open.iter().filter(|[_, kind]| *kind == PROX_FDTYPE_SOCKET).filter_map(|[fd, _]| {
        let mut info = [0u8; SOCKET_INFO];
        // SAFETY: as above.
        let bytes = unsafe { proc_pidfdinfo(pid, *fd as libc::c_int, PROC_PIDFDSOCKETINFO, info.as_mut_ptr().cast(), SOCKET_INFO as libc::c_int) };
        (bytes == SOCKET_INFO as libc::c_int).then(|| socket(&info)).flatten()
    }).collect()
}

/// What a `struct socket_fdinfo` says, of a TCP socket over IPv4.
fn socket(info: &[u8; SOCKET_INFO]) -> Option<Socket> {
    let four = |at: usize| [info[at], info[at + 1], info[at + 2], info[at + 3]];
    let int = |at: usize| i32::from_ne_bytes(four(at));
    // (A port is in the network's order, in the first half of an `int`.)
    let end = |address: usize, port: usize| SocketAddrV4::new(Ipv4Addr::from(four(address)), u16::from_be_bytes([info[port], info[port + 1]]));
    (int(SOCKET_KIND) == SOCKINFO_TCP && int(SOCKET_FAMILY) == libc::AF_INET && info[SOCKET_VERSION] == INI_IPV4)
        .then(|| Socket { state: int(SOCKET_STATE), own: end(SOCKET_ADDRESS, SOCKET_PORT), peer: end(SOCKET_PEER_ADDRESS, SOCKET_PEER_PORT) })
}

/// The process with `mark` that listens on `127.0.0.1:port`.
fn listening(port: u16, mark: &str) -> Option<libc::pid_t> {
    let own = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
    marked(mark).into_iter().find(|pid| sockets(*pid).iter().any(|socket| socket.state == TSI_S_LISTEN && socket.own == own))
}

/// Whether a process with `mark` has the other end of `stream`: not one that
/// listens there, which another may by the time it is asked, but this very
/// connection's. None has it until it takes it, so it is waited for, a moment.
fn taken_by(stream: &TcpStream, mark: &str) -> bool {
    let (Ok(SocketAddr::V4(own)), Ok(SocketAddr::V4(peer))) = (stream.local_addr(), stream.peer_addr()) else { return false };
    let theirs = Socket { state: TSI_S_ESTABLISHED, own: peer, peer: own };
    let since = Instant::now();
    loop {
        if marked(mark).into_iter().any(|pid| sockets(pid).contains(&theirs)) {
            return true;
        }
        // One that is not theirs to take is not waited for.
        if since.elapsed() >= TAKEN_WITHIN || listening(peer.port(), mark).is_none() {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// How long a browser has to take a connection.
const TAKEN_WITHIN: Duration = Duration::from_secs(2);

/// A connection to Chrome's `port`, once it is known that a process with `mark`
/// has its other end. Nothing has been sent on it.
fn to_chrome(port: u16, mark: &str) -> Option<TcpStream> {
    let stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), TAKEN_WITHIN).ok()?;
    taken_by(&stream, mark).then_some(stream)
}

/// The arguments `pid` was started with (`KERN_PROCARGS2`: how many, its
/// program, some NULs, then each with a NUL after it).
fn arguments(pid: libc::pid_t) -> Option<Vec<Vec<u8>>> {
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut said = vec![0u8; 1 << 20];
    let mut len = said.len();
    // SAFETY: fills at most `len` bytes of a buffer that size, and says how many.
    if unsafe { libc::sysctl(mib.as_mut_ptr(), mib.len() as libc::c_uint, said.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) } != 0 {
        return None;
    }
    let said = said.get(..len)?;
    let count = usize::try_from(i32::from_ne_bytes(said.get(..4)?.try_into().ok()?)).ok()?;
    let rest = &said[4..];
    let program = rest.iter().position(|byte| *byte == 0)?;
    let first = program + rest[program..].iter().position(|byte| *byte != 0)?;
    Some(rest[first..].split(|byte| *byte == 0).take(count).map(<[u8]>::to_vec).collect())
}

/// The path Chrome's debugger answers on, asked of the one with `mark` on
/// `port`.
fn debugger_path(port: u16, mark: &str) -> Option<String> {
    let wait = Duration::from_secs(2);
    let mut stream = to_chrome(port, mark)?;
    stream.set_read_timeout(Some(wait)).ok()?;
    stream.set_write_timeout(Some(wait)).ok()?;
    stream.write_all(format!("GET /json/version HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").as_bytes()).ok()?;
    let mut said = Vec::new();
    let mut piece = [0u8; 4096];
    // It may keep the connection: its answer ends with its one object.
    while said.len() < 64 << 10 && !said.contains(&b'}') {
        match stream.read(&mut piece) {
            Ok(read) if read > 0 => said.extend_from_slice(&piece[..read]),
            _ => break,
        }
    }
    let said = String::from_utf8(said).ok()?;
    let id = said.split_once("/devtools/browser/")?.1.split('"').next()?;
    (!id.is_empty() && id.len() <= 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-')).then(|| format!("/devtools/browser/{id}"))
}

/// One session's browser: its mark, its Chrome's port, and the node's own that
/// Agent Browser reaches it by. The node's is let go with this.
#[derive(Debug)]
pub(super) struct Session {
    pub(super) name: String,
    pub(super) mark: String,
    /// The one Chrome is told to listen on, and nothing else in its sandbox
    /// may, nor connect to.
    pub(super) chrome: u16,
    /// The node's own.
    relay: Relay,
}

impl Session {
    /// A new one with `mark`, its Chrome to listen on `chrome`.
    pub(super) fn new(name: &str, mark: String, chrome: u16) -> std::io::Result<Session> {
        let relay = Relay::new({
            let mark = mark.clone();
            move || to_chrome(chrome, &mark)
        })?;
        Ok(Session { name: name.to_owned(), mark, chrome, relay })
    }

    /// The port of the node's own its Chrome is reached by.
    pub(super) fn node(&self) -> u16 {
        self.relay.port
    }

    /// Lets go of that port, and of every connection through it, whoever has
    /// this still.
    pub(super) fn end(&self) {
        self.relay.end();
    }

    /// Tells Agent Browser, in the folder of the browser it is starting in
    /// `tmp`, where to reach it, once it listens; whose process it was. None
    /// while there is none to tell of.
    pub(super) fn say_port(&self, tmp: &Path) -> Option<libc::pid_t> {
        // (Nothing listens yet, most times this is asked: said at once.)
        TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, self.chrome)), Duration::from_millis(200)).ok()?;
        let pid = listening(self.chrome, &self.mark)?;
        let said = arguments(pid)?.into_iter().find_map(|word| Some(PathBuf::from(OsStr::from_bytes(word.strip_prefix(b"--user-data-dir=")?))))?;
        // Held open from here on: that path is not gone through again.
        let folder = Told::folder(tmp, &said)?;
        // Said already, in an earlier call.
        if !folder.already() {
            let path = debugger_path(self.chrome, &self.mark)?;
            folder.say(&format!("{}\n{path}", self.node()))?;
        }
        Some(pid)
    }

    /// Whether `pid`, which [`Session::say_port`] told of, still runs in here.
    pub(super) fn has(&self, pid: libc::pid_t) -> bool {
        matches!(Marked(&self.mark).look(pid), Look::Ours(_))
    }
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;

    use super::*;

    /// Whose a connection is is read of this very process's: the ports,
    /// addresses and states of both its ends, by the kernel's own layout.
    #[test]
    fn a_connections_ends_are_read_as_the_kernel_has_them() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let SocketAddr::V4(at) = listener.local_addr().unwrap() else { panic!() };
        let near = TcpStream::connect(at).unwrap();
        let SocketAddr::V4(from) = near.local_addr().unwrap() else { panic!() };
        let me = std::process::id() as libc::pid_t;
        let far = Socket { state: TSI_S_ESTABLISHED, own: at, peer: from };
        assert!(!sockets(me).contains(&far), "nobody's until it is taken");
        let taken = listener.accept().unwrap();
        let open = sockets(me);
        assert!(open.contains(&far) && open.contains(&Socket { state: TSI_S_ESTABLISHED, own: from, peer: at }), "{open:?}");
        assert!(open.iter().any(|socket| socket.state == TSI_S_LISTEN && socket.own == at), "{open:?}");
        drop(taken);
        // Over IPv6 it is another's, whatever its port.
        let six = TcpListener::bind(("::1", 0)).unwrap();
        let port = six.local_addr().unwrap().port();
        assert!(sockets(me).iter().all(|socket| socket.own.port() != port));
    }

    /// Chrome's port held by a program that is in no sandbox of the session's:
    /// it is connected to, and sent nothing.
    #[test]
    fn a_port_another_program_has_is_sent_nothing() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let session = Session::new("default", format!("{MARKS}test"), listener.local_addr().unwrap().port()).unwrap();
        let mut asked = TcpStream::connect((Ipv4Addr::LOCALHOST, session.node())).unwrap();
        asked.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let _ = asked.write_all(b"GET /json/version HTTP/1.1\r\n\r\n");
        assert!(!matches!(asked.read(&mut [0u8; 8]), Ok(1..)), "it is let go");
        let (mut taken, _) = listener.accept().unwrap();
        taken.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        assert_eq!(taken.read(&mut [0u8; 8]).unwrap(), 0, "and nothing came");
        assert!(debugger_path(session.chrome, &session.mark).is_none() && session.say_port(Path::new("/private/tmp")).is_none());
    }

    /// What has ended and is not waited for is told from what is gone.
    #[test]
    fn a_process_that_ended_is_told_from_one_that_is_gone() {
        let mut child = std::process::Command::new("/usr/bin/true").spawn().unwrap();
        let (pid, marked) = (child.id() as libc::pid_t, Marked("dev.pill.browser-room.test"));
        let since = Instant::now();
        while !matches!(marked.look(pid), Look::Ended(_)) {
            assert!(since.elapsed() < Duration::from_secs(10) && marked.look(pid) != Look::Gone);
        }
        assert!(own_processes().unwrap().contains(&pid), "listed all the same");
        child.wait().unwrap();
        assert_eq!(marked.look(pid), Look::Gone);
        assert!(matches!(marked.look(std::process::id() as libc::pid_t), Look::Another(_)));
    }
}
