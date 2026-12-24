//! `pill-shim` as the node uses it: started detached, attached, dropped
//! mid-stream, attached again.

#![cfg(unix)]

use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use pill_shim::{Attached, Client, Event, EventKind, Message, SpawnOptions, Spawned};

fn bin() -> &'static Path {
    Path::new(env!("CARGO_BIN_EXE_pill-shim"))
}

/// A folder of its own for each test, short enough for a socket's path.
struct Dir(PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn dir() -> Dir {
    static N: AtomicU32 = AtomicU32::new(0);
    let base = std::env::temp_dir();
    let base = if base.as_os_str().len() > 60 { PathBuf::from("/tmp") } else { base };
    let path = base.join(format!("ps-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&path);
    std::fs::create_dir_all(&path).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    Dir(path)
}

fn start(dir: &Dir, name: &str, cmd: &[&str], tune: impl FnOnce(&mut SpawnOptions)) -> (PathBuf, Spawned) {
    let socket = dir.0.join("shims").join(format!("{name}.sock"));
    let mut opts = SpawnOptions { socket: socket.clone(), cmd: cmd.iter().map(Into::into).collect(), ..SpawnOptions::default() };
    tune(&mut opts);
    let spawned = pill_shim::spawn(bin(), &opts).expect("the shim starts");
    (socket, spawned)
}

fn sh(script: &str) -> Vec<&str> {
    vec!["sh", "-c", script]
}

fn status(socket: &Path) -> pill_shim::Status {
    Client::connect(socket).expect("the shim answers").status().expect("its status")
}

fn wait_exit(socket: &Path) -> pill_shim::Status {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let st = status(socket);
        if !st.running {
            return st;
        }
        assert!(Instant::now() < deadline, "the child did not end: {st:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Read until `done` says so, or panic after `limit`.
fn read_until(att: &mut Attached, limit: Duration, mut done: impl FnMut(&[Message]) -> bool) -> Vec<Message> {
    att.set_timeout(Some(Duration::from_millis(100))).unwrap();
    let deadline = Instant::now() + limit;
    let mut got = Vec::new();
    loop {
        if done(&got) {
            return got;
        }
        assert!(Instant::now() < deadline, "waited {limit:?}; got {got:?}");
        match att.next() {
            Ok(message) => got.push(message),
            Err(err) if matches!(err.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(err) => panic!("the stream ended: {err}; got {got:?}"),
        }
    }
}

fn events(messages: &[Message]) -> Vec<&Event> {
    messages.iter().filter_map(|m| if let Message::Event(e) = m { Some(e) } else { None }).collect()
}

fn text(messages: &[Message], kind: EventKind) -> String {
    events(messages).iter().filter(|e| e.kind == kind).map(|e| String::from_utf8_lossy(&e.data()).into_owned()).collect()
}

fn exited(messages: &[Message]) -> bool {
    events(messages).iter().any(|e| e.kind == EventKind::Exit)
}

fn alive(pid: i32) -> bool {
    // One that ended and waits to be reaped by whoever adopted it is gone.
    if let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        return stat.rsplit_once(") ").is_some_and(|(_, rest)| !rest.starts_with('Z') && !rest.starts_with('X'));
    }
    // SAFETY: signal 0 only asks whether the process exists.
    unsafe { libc::kill(pid, 0) == 0 }
}

#[test]
fn a_dropped_client_reattaches_and_replays_without_loss_in_under_300ms() {
    let d = dir();
    let (socket, spawned) = start(&d, "counter", &sh("i=0; while [ $i -lt 300 ]; do echo $i; i=$((i+1)); sleep 0.01; done"), |_| {});
    // Whoever started it has exited; the shim answers on its own.
    assert!(alive(spawned.shim_pid) && alive(spawned.pid));
    assert_eq!(status(&socket).pid, spawned.pid);

    let mut first = Client::connect(&socket).unwrap().attach(0).unwrap();
    assert_eq!(first.from_seq, 0);
    let before = read_until(&mut first, Duration::from_secs(10), |got| text(got, EventKind::Out).lines().any(|l| l == "40"));
    let had = events(&before).last().unwrap().seq;
    // The node goes away mid-stream, as a binary swap does.
    drop(first);
    std::thread::sleep(Duration::from_millis(200));

    let t0 = Instant::now();
    let mut again = Client::connect(&socket).unwrap().attach(had).unwrap();
    let target = again.last_seq;
    assert!(target > had, "the child wrote while nobody was attached");
    let replay = read_until(&mut again, Duration::from_secs(5), |got| events(got).last().is_some_and(|e| e.seq >= target));
    let took = t0.elapsed();
    assert!(took < Duration::from_millis(300), "re-attach and replay took {took:?}");
    let rest = read_until(&mut again, Duration::from_secs(20), exited);

    let all: Vec<Message> = before.into_iter().chain(replay).chain(rest).collect();
    assert!(!all.iter().any(|m| matches!(m, Message::Gap { .. })), "nothing was lost");
    let seqs: Vec<u64> = events(&all).iter().map(|e| e.seq).collect();
    assert_eq!(seqs, (1..=seqs.len() as u64).collect::<Vec<_>>(), "seqs run on with none missing or repeated");
    let lines: Vec<String> = text(&all, EventKind::Out).lines().map(str::to_owned).collect();
    assert_eq!(lines, (0..300).map(|i| i.to_string()).collect::<Vec<_>>());
    let exit = events(&all).into_iter().last().unwrap().clone();
    assert_eq!((exit.kind, exit.code), (EventKind::Exit, Some(0)));
}

#[test]
fn the_exit_is_kept_and_read_after_reattaching() {
    let d = dir();
    let (socket, _) = start(&d, "bye", &sh("echo bye; echo oops >&2; exit 7"), |_| {});
    let st = wait_exit(&socket);
    assert_eq!((st.running, st.exit_code), (false, Some(7)));
    for _ in 0..2 {
        let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
        let got = read_until(&mut att, Duration::from_secs(5), exited);
        assert_eq!(text(&got, EventKind::Out), "bye\n");
        assert_eq!(text(&got, EventKind::Err), "oops\n");
        let exit = events(&got).into_iter().last().unwrap().clone();
        assert_eq!((exit.kind, exit.code, exit.seq), (EventKind::Exit, Some(7), st.last_seq));
    }
    // Attached after the end: nothing more comes.
    let mut att = Client::connect(&socket).unwrap().attach(st.last_seq).unwrap();
    att.set_timeout(Some(Duration::from_millis(200))).unwrap();
    assert!(att.next().is_err());
}

#[test]
fn an_overflowing_ring_says_exactly_what_it_lost() {
    let d = dir();
    let script = "i=0; while [ $i -lt 200 ]; do echo line-$i-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; i=$((i+1)); sleep 0.001; done";
    let (socket, _) = start(&d, "flood", &sh(script), |o| o.ring_bytes = Some(2048));
    let st = wait_exit(&socket);
    assert!(st.oldest_seq > 1, "the ring dropped the oldest: {st:?}");
    let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
    assert_eq!(att.oldest_seq, st.oldest_seq);
    let got = read_until(&mut att, Duration::from_secs(5), exited);
    assert_eq!(got[0], Message::Gap { lost_from: 1, lost_to: st.oldest_seq - 1 });
    let seqs: Vec<u64> = events(&got).iter().map(|e| e.seq).collect();
    assert_eq!(seqs, (st.oldest_seq..=st.last_seq).collect::<Vec<_>>());
    let kept: usize = events(&got).iter().map(|e| e.data().len()).sum();
    assert!(kept <= 2048, "the ring held {kept} bytes");
    assert!(text(&got, EventKind::Out).contains("line-199-"), "the newest output is kept");
}

#[test]
fn standard_input_goes_through_to_the_child() {
    let d = dir();
    let (socket, _) = start(&d, "cat", &["cat"], |_| {});
    let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
    Client::connect(&socket).unwrap().write(b"ping\n").unwrap();
    read_until(&mut att, Duration::from_secs(5), |got| text(got, EventKind::Out) == "ping\n");
    Client::connect(&socket).unwrap().write(b"pong\n").unwrap();
    read_until(&mut att, Duration::from_secs(5), |got| text(got, EventKind::Out) == "pong\n");
    Client::connect(&socket).unwrap().close_stdin().unwrap();
    let got = read_until(&mut att, Duration::from_secs(5), exited);
    assert_eq!(events(&got).last().unwrap().code, Some(0));
    assert!(Client::connect(&socket).unwrap().write(b"late\n").is_err(), "input is closed");
}

#[test]
fn a_pty_child_has_a_terminal_that_can_be_resized() {
    let d = dir();
    let (socket, _) = start(&d, "tty", &sh("tty; while read x; do stty size; done"), |o| o.pty = Some((80, 24)));
    assert!(status(&socket).pty);
    let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
    let got = read_until(&mut att, Duration::from_secs(5), |got| text(got, EventKind::Out).contains('\n'));
    let first = text(&got, EventKind::Out);
    assert!(first.lines().next().unwrap().trim().starts_with("/dev/"), "tty names a terminal: {first:?}");
    Client::connect(&socket).unwrap().write(b"\n").unwrap();
    read_until(&mut att, Duration::from_secs(5), |got| text(got, EventKind::Out).contains("24 80"));
    Client::connect(&socket).unwrap().resize(132, 50).unwrap();
    Client::connect(&socket).unwrap().write(b"\n").unwrap();
    read_until(&mut att, Duration::from_secs(5), |got| text(got, EventKind::Out).contains("50 132"));
    Client::connect(&socket).unwrap().signal(libc::SIGKILL).unwrap();
    let got = read_until(&mut att, Duration::from_secs(5), exited);
    assert_eq!(events(&got).last().unwrap().signal, Some(libc::SIGKILL));
    // Pipes have no size.
    let (pipes, _) = start(&d, "pipes", &["sleep", "30"], |_| {});
    assert!(Client::connect(&pipes).unwrap().resize(10, 10).is_err());
    Client::connect(&pipes).unwrap().signal(libc::SIGTERM).unwrap();
}

#[test]
fn the_socket_is_its_users_alone() {
    let d = dir();
    let (socket, spawned) = start(&d, "perm", &["sleep", "30"], |o| o.tag = "a test".into());
    let mode = |p: &Path| std::fs::symlink_metadata(p).unwrap().permissions().mode();
    assert!(std::fs::symlink_metadata(&socket).unwrap().file_type().is_socket());
    assert_eq!(mode(&socket) & 0o777, 0o600);
    assert_eq!(mode(socket.parent().unwrap()) & 0o777, 0o700);
    let meta_path = pill_shim::proto::metadata_path(&socket);
    assert_eq!(mode(&meta_path) & 0o777, 0o600);
    let meta: pill_shim::Metadata = serde_json::from_slice(&std::fs::read(&meta_path).unwrap()).unwrap();
    assert_eq!((meta.pid, meta.shim_pid, meta.tag.as_str()), (spawned.pid, spawned.shim_pid, "a test"));
    assert_eq!(meta.cmd, ["sleep", "30"]);

    // A second shim on a live socket is refused.
    let opts = SpawnOptions { socket: socket.clone(), cmd: vec!["true".into()], ..SpawnOptions::default() };
    let err = pill_shim::spawn(bin(), &opts).unwrap_err().to_string();
    assert!(err.contains("already listens"), "{err}");

    // A folder others may read is refused.
    let open = d.0.join("open");
    std::fs::create_dir_all(&open).unwrap();
    std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o755)).unwrap();
    let opts = SpawnOptions { socket: open.join("x.sock"), cmd: vec!["true".into()], ..SpawnOptions::default() };
    let err = pill_shim::spawn(bin(), &opts).unwrap_err().to_string();
    assert!(err.contains("mode 700"), "{err}");

    another_user_is_refused(&socket);
    Client::connect(&socket).unwrap().signal(libc::SIGTERM).unwrap();
}

/// Only testable as root: a process of another uid that reaches the socket
/// (made reachable on purpose) is refused by the shim's own check.
fn another_user_is_refused(socket: &Path) {
    // SAFETY: takes nothing and cannot fail.
    if unsafe { libc::geteuid() } != 0 {
        eprintln!("skipped: another uid can only be tried as root");
        return;
    }
    // Every folder above it opened too, as far as the test's own.
    for dir in socket.ancestors().skip(1).take(2) {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o666)).unwrap();
    let mut addr: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    addr.sun_family = libc::AF_UNIX as _;
    let bytes = socket.as_os_str().as_encoded_bytes();
    for (i, b) in bytes.iter().enumerate() {
        addr.sun_path[i] = *b as libc::c_char;
    }
    let request = b"{\"op\":\"status\"}\n";
    // SAFETY: the child calls only async-signal-safe functions on memory
    // prepared before the fork, and ends with _exit.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        unsafe {
            if libc::setuid(65534) != 0 {
                libc::_exit(3);
            }
            let fd = libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0);
            if libc::connect(fd, &addr as *const _ as *const libc::sockaddr, std::mem::size_of::<libc::sockaddr_un>() as _) != 0 {
                libc::_exit(4);
            }
            libc::write(fd, request.as_ptr() as *const _, request.len());
            let mut buf = [0u8; 512];
            let n = libc::read(fd, buf.as_mut_ptr() as *mut _, buf.len());
            let said = if n > 0 { &buf[..n as usize] } else { &buf[..0] };
            let refused = said.windows(7).any(|w| w == b"refused");
            libc::_exit(if refused { 0 } else { 5 });
        }
    }
    let mut status = 0;
    unsafe { libc::waitpid(pid, &mut status, 0) };
    assert!(libc::WIFEXITED(status) && libc::WEXITSTATUS(status) == 0, "another uid was not refused (status {status})");
}

/// Shims that start at once in a folder not there yet: whichever makes it,
/// none finds it open to others and refuses it.
#[test]
fn shims_starting_at_once_share_a_new_folder() {
    let d = dir();
    for round in 0..20 {
        let folder = d.0.join(format!("new-{round}"));
        let ready = std::sync::Barrier::new(8);
        std::thread::scope(|scope| {
            for n in 0..8 {
                let (folder, ready) = (&folder, &ready);
                scope.spawn(move || {
                    let opts = SpawnOptions { socket: folder.join(format!("{n}.sock")), cmd: vec!["true".into()], linger: Some(Duration::ZERO), ..SpawnOptions::default() };
                    ready.wait();
                    pill_shim::spawn(bin(), &opts).unwrap_or_else(|err| panic!("shim {round}-{n}: {err}"));
                });
            }
        });
        assert_eq!(std::fs::metadata(&folder).unwrap().permissions().mode() & 0o777, 0o700);
    }
}

#[test]
fn release_cleans_up_and_only_after_the_end() {
    let d = dir();
    let (socket, spawned) = start(&d, "rel", &["sleep", "30"], |_| {});
    let err = Client::connect(&socket).unwrap().release().unwrap_err().to_string();
    assert!(err.contains("still runs"), "{err}");
    Client::connect(&socket).unwrap().signal(libc::SIGTERM).unwrap();
    let st = wait_exit(&socket);
    assert_eq!(st.exit_signal, Some(libc::SIGTERM));
    Client::connect(&socket).unwrap().release().unwrap();
    assert!(!socket.exists() && !pill_shim::proto::metadata_path(&socket).exists());
    let deadline = Instant::now() + Duration::from_secs(5);
    while alive(spawned.shim_pid) {
        assert!(Instant::now() < deadline, "the shim exited");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_shim_nobody_reads_goes_after_its_linger() {
    let d = dir();
    let (socket, spawned) = start(&d, "linger", &["true"], |o| o.linger = Some(Duration::from_millis(300)));
    let deadline = Instant::now() + Duration::from_secs(10);
    while alive(spawned.shim_pid) || socket.exists() {
        assert!(Instant::now() < deadline, "the shim lingered on");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Waits for the shim's process to end.
fn gone(shim_pid: i32, limit: Duration) {
    let deadline = Instant::now() + limit;
    while alive(shim_pid) {
        assert!(Instant::now() < deadline, "the shim did not exit in {limit:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The release takes the socket away and then answers: the accept loop,
/// which ends an ended shim whose socket is gone, must not end the process
/// in between (the client then read an end of file, not `ok`). Released the
/// moment the exit is read, on many shims at once.
#[test]
fn a_release_right_after_the_exit_is_answered() {
    let d = dir();
    std::thread::scope(|scope| {
        for worker in 0..8 {
            let d = &d;
            scope.spawn(move || {
                for round in 0..12 {
                    let (socket, spawned) = start(d, &format!("quick-{worker}-{round}"), &["true"], |_| {});
                    let mut att = Client::connect(&socket).unwrap().attach(0).unwrap();
                    read_until(&mut att, Duration::from_secs(20), exited);
                    Client::connect(&socket).unwrap().release().unwrap_or_else(|err| panic!("release {worker}-{round}: {err}"));
                    assert!(!socket.exists() && Client::connect(&socket).is_err(), "nothing connects once it is released");
                    gone(spawned.shim_pid, Duration::from_secs(10));
                }
            });
        }
    });
}

/// Several clients release one shim at once: the first one answered does
/// not end the process under the others.
#[test]
fn every_client_releasing_at_once_is_answered() {
    let d = dir();
    for round in 0..10 {
        let (socket, spawned) = start(&d, &format!("together-{round}"), &["true"], |_| {});
        wait_exit(&socket);
        let clients: Vec<Client> = (0..16).map(|_| Client::connect(&socket).unwrap()).collect();
        // Connections are taken in order: this one answered, so are they.
        status(&socket);
        let ready = std::sync::Barrier::new(clients.len());
        std::thread::scope(|scope| {
            for mut client in clients {
                let ready = &ready;
                scope.spawn(move || {
                    ready.wait();
                    client.release().unwrap_or_else(|err| panic!("round {round}: {err}"));
                });
            }
        });
        assert!(!socket.exists() && !pill_shim::proto::metadata_path(&socket).exists());
        gone(spawned.shim_pid, Duration::from_secs(10));
    }
}

/// A client still connected to a released shim releases it again, once
/// another shim is bound at the same path: it is answered, and the other
/// shim's socket and metadata stay.
#[test]
fn a_second_release_leaves_the_next_shim_at_that_path_alone() {
    let d = dir();
    let (socket, first) = start(&d, "reused", &["true"], |_| {});
    wait_exit(&socket);
    // Owed an answer, so the first shim waits for it once released.
    let mut late = Client::connect(&socket).unwrap();
    // Connections are taken in order: this one answered, so is `late`.
    status(&socket);
    Client::connect(&socket).unwrap().release().unwrap();
    let (again, second) = start(&d, "reused", &["sleep", "30"], |_| {});
    assert_eq!(again, socket);
    late.release().expect("answered by the first shim");
    let next_is_there = || {
        assert!(socket.exists(), "the next shim's socket is still there");
        let meta = std::fs::read(pill_shim::proto::metadata_path(&socket)).expect("the next shim's metadata is still there");
        let meta: pill_shim::Metadata = serde_json::from_slice(&meta).unwrap();
        let st = status(&socket);
        assert_eq!((meta.shim_pid, st.shim_pid, st.running), (second.shim_pid, second.shim_pid, true));
    };
    next_is_there();
    gone(first.shim_pid, Duration::from_secs(10));
    next_is_there();
    Client::connect(&socket).unwrap().signal(libc::SIGKILL).unwrap();
    wait_exit(&socket);
    Client::connect(&socket).unwrap().release().unwrap();
    gone(second.shim_pid, Duration::from_secs(10));
}

/// A client connected before the linger ran out is answered, though it asks
/// after; one that never asks does not keep the shim.
#[test]
fn a_shim_going_by_itself_answers_who_is_connected_first() {
    let d = dir();
    let (socket, spawned) = start(&d, "late", &["sleep", "30"], |o| o.linger = Some(Duration::ZERO));
    let mut late = Client::connect(&socket).unwrap();
    let silent = Client::connect(&socket).unwrap();
    Client::connect(&socket).unwrap().signal(libc::SIGKILL).unwrap();
    std::thread::sleep(Duration::from_millis(700));
    let st = late.status().expect("answered, though the linger is over");
    assert_eq!((st.running, st.exit_signal), (false, Some(libc::SIGKILL)));
    gone(spawned.shim_pid, Duration::from_secs(15));
    assert!(!socket.exists());
    drop(silent);
}

/// A client that reads nothing, its stream full, cannot be told `ok`: its
/// release still ends the shim.
#[test]
fn a_release_nobody_reads_the_answer_of_still_ends_the_shim() {
    use std::io::Write;
    let d = dir();
    let (socket, spawned) = start(&d, "deaf", &sh("head -c 4000000 /dev/zero"), |o| o.ring_bytes = Some(8 << 20));
    wait_exit(&socket);
    let mut deaf = std::os::unix::net::UnixStream::connect(&socket).unwrap();
    deaf.write_all(b"{\"op\":\"attach\",\"from_seq\":0}\n").unwrap();
    std::thread::sleep(Duration::from_millis(300));
    deaf.write_all(b"{\"op\":\"release\"}\n").unwrap();
    gone(spawned.shim_pid, Duration::from_secs(15));
    assert!(!socket.exists());
}

/// A shim of a later release, as a node rolled back to this build finds it
/// still running: between the events it knows, it says a message this
/// build does not know and an event of a kind it does not know. The stream
/// reads on to the exit: the unknown message passed over, the unknown
/// event said as a gap of its seq, never taken for the shim going away.
#[test]
fn a_later_shims_unknown_messages_never_end_the_stream() {
    use std::io::{BufRead, BufReader, Write};
    let dir = dir();
    let socket = dir.0.join("later.sock");
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let shim = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut said = String::new();
        BufReader::new(stream.try_clone().unwrap()).read_line(&mut said).unwrap();
        assert!(said.contains(r#""op":"attach""#), "{said}");
        let mut out = stream;
        for line in [
            r#"{"type":"attached","from_seq":0,"last_seq":4,"oldest_seq":1}"#,
            r#"{"type":"event","seq":1,"kind":"out","data_b64":"b25l","at_ms":1}"#,
            r#"{"type":"resync","from_seq":1,"window":64}"#,
            r#"{"type":"event","seq":2,"kind":"resize","cols":80,"rows":24,"at_ms":2}"#,
            r#"{"type":"event","seq":3,"kind":"out","data_b64":"dHdv","at_ms":3,"lane":"main"}"#,
            r#"{"type":"event","seq":4,"kind":"exit","at_ms":4,"code":0}"#,
        ] {
            out.write_all(format!("{line}\n").as_bytes()).unwrap();
        }
    });
    let mut att = Client::connect(&socket).unwrap().attach(0).expect("attached");
    let got = read_until(&mut att, Duration::from_secs(10), exited);
    shim.join().unwrap();
    assert_eq!(text(&got, EventKind::Out), "onetwo");
    assert_eq!(events(&got).iter().map(|e| e.seq).collect::<Vec<_>>(), [1, 3, 4]);
    assert!(got.contains(&Message::Gap { lost_from: 2, lost_to: 2 }), "{got:?}");
    assert_eq!(att.passed_over, 1);
    // Then the shim is gone, as always.
    let end = att.next().expect_err("the shim closed the connection");
    assert_eq!(end.kind(), std::io::ErrorKind::UnexpectedEof);
}

/// A later shim that changed its two core stream messages (Review #33658
/// m1): a gap with a field this build does not know (serde passes over an
/// extra field, so strict parsing already takes it), and the child's exit
/// with its `at_ms` turned into a string (a non-additive shape strict
/// parsing refuses, which the fallback reads by the fields it cannot do
/// without). The gap is still said as that gap, and the exit read as the
/// exit, while the shim keeps
/// the connection open after it (as the real one does until it is
/// released): whoever waits for the exit hears it at once, never at its
/// deadline.
#[test]
fn a_later_shims_gap_and_exit_of_another_shape_are_still_read() {
    use std::io::{BufRead, BufReader, Write};
    let dir = dir();
    let socket = dir.0.join("reshaped.sock");
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
    let shim = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut said = String::new();
        BufReader::new(stream.try_clone().unwrap()).read_line(&mut said).unwrap();
        let mut out = stream;
        for line in [
            r#"{"type":"attached","from_seq":0,"last_seq":5,"oldest_seq":4}"#,
            r#"{"type":"gap","lost_from":1,"lost_to":3,"reason":{"ring_bytes":65536}}"#,
            r#"{"type":"event","seq":4,"kind":"out","data_b64":"Zm91cg==","at_ms":4}"#,
            r#"{"type":"event","seq":5,"kind":"exit","at_ms":"2026-12-20T11:00:00Z","code":0}"#,
        ] {
            out.write_all(format!("{line}\n").as_bytes()).unwrap();
        }
        // Held open after the exit, as a shim waiting for its release.
        let _ = done_rx.recv_timeout(Duration::from_secs(30));
    });
    let mut att = Client::connect(&socket).unwrap().attach(0).expect("attached");
    let t0 = Instant::now();
    let got = read_until(&mut att, Duration::from_secs(5), exited);
    assert!(t0.elapsed() < Duration::from_secs(2), "the exit was heard late: {:?}", t0.elapsed());
    assert_eq!(got.first(), Some(&Message::Gap { lost_from: 1, lost_to: 3 }), "{got:?}");
    assert_eq!(text(&got, EventKind::Out), "four");
    let exit = events(&got).into_iter().find(|e| e.kind == EventKind::Exit).cloned().expect("the exit");
    assert_eq!((exit.seq, exit.code, exit.signal, exit.at_ms), (5, Some(0), None, 0));
    assert_eq!(att.passed_over, 0, "nothing was passed over unsaid");
    done_tx.send(()).unwrap();
    shim.join().unwrap();
}
