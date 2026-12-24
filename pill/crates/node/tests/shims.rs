//! A process the node runs under `pill-shim` survives the node going away:
//! every handle dropped, as a binary swap drops them, and the node's next
//! run re-attaches by the same id and reads it all, with nothing lost.

#![cfg(unix)]

mod common;

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use pill_node::shims::{self, RunError, Spec};
use pill_shim::{EventKind, Message};

fn bin() -> &'static Path {
    Path::new(env!("CARGO_BIN_EXE_pill-shim"))
}

struct Dir(PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Short, for the socket's path.
fn data(name: &str) -> Dir {
    let base = std::env::temp_dir();
    let base = if base.as_os_str().len() > 50 { PathBuf::from("/tmp") } else { base };
    let dir = base.join(format!("pn-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    Dir(dir)
}

/// One test at a time that attaches in this process: the node's attached
/// shims are one table, process-wide, and [`shims::detach_all`] (a node
/// going away) lets go of every one in it, another test's too.
fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    ONE.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Messages until `done`, or panic after `limit`.
fn read(running: &mut shims::Running, limit: Duration, mut done: impl FnMut(&[Message]) -> bool) -> Vec<Message> {
    let deadline = Instant::now() + limit;
    let mut got = Vec::new();
    while !done(&got) {
        assert!(Instant::now() < deadline, "waited {limit:?}; got {} messages", got.len());
        match running.events.try_recv() {
            Ok(message) => got.push(message),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(2)),
            Err(err) => panic!("the shim's stream ended: {err}"),
        }
    }
    got
}

fn events(messages: &[Message]) -> Vec<&pill_shim::Event> {
    messages.iter().filter_map(|m| if let Message::Event(e) = m { Some(e) } else { None }).collect()
}

fn out(messages: &[Message]) -> String {
    events(messages).iter().filter(|e| e.kind == EventKind::Out).map(|e| String::from_utf8_lossy(&e.data()).into_owned()).collect()
}

#[test]
fn a_process_under_a_shim_survives_a_node_restart_with_nothing_lost() {
    let _one = one_at_a_time();
    let dir = data("counter");
    let spec = Spec {
        id: "counter".into(),
        cmd: vec!["sh".into(), "-c".into(), "i=0; while [ $i -lt 300 ]; do echo $i; i=$((i+1)); sleep 0.01; done".into()],
        tag: "a test's counter".into(),
        ..Spec::default()
    };
    let mut first = shims::run(bin(), &dir.0, &spec).expect("runs under a shim");
    assert!(!first.reattached);
    let pid = first.pid;
    let before = read(&mut first, Duration::from_secs(10), |got| out(got).lines().any(|l| l == "40"));

    // The node goes: every handle dropped, the shim let go of.
    drop(first);
    shims::detach_all();
    std::thread::sleep(Duration::from_millis(200));

    // Its next run finds the shim, still running the same process.
    let found = shims::reattach_all(&dir.0);
    assert_eq!(found.len(), 1);
    assert_eq!((found[0].id.as_str(), found[0].status.pid, found[0].status.running), ("counter", pid, true));
    let target = found[0].status.last_seq;
    assert!(target > events(&before).last().unwrap().seq, "the process went on while nobody read it");

    let t0 = Instant::now();
    let mut again = shims::run(bin(), &dir.0, &spec).expect("re-attached");
    assert!(again.reattached, "the same id re-attaches, it does not start a second copy");
    assert_eq!(again.pid, pid);
    let replay = read(&mut again, Duration::from_secs(5), |got| events(got).last().is_some_and(|e| e.seq >= target));
    let took = t0.elapsed();
    assert!(took < Duration::from_millis(300), "re-attach and replay took {took:?}");

    let all = read(&mut again, Duration::from_secs(20), |got| events(got).iter().any(|e| e.kind == EventKind::Exit));
    let all: Vec<Message> = replay.into_iter().chain(all).collect();
    assert!(!all.iter().any(|m| matches!(m, Message::Gap { .. })), "nothing was lost");
    let seqs: Vec<u64> = events(&all).iter().map(|e| e.seq).collect();
    assert_eq!(seqs, (1..=seqs.len() as u64).collect::<Vec<_>>(), "the replay is the whole run, in order, from the first event");
    let lines: Vec<String> = out(&all).lines().map(str::to_owned).collect();
    assert_eq!(lines, (0..300).map(|i| i.to_string()).collect::<Vec<_>>());
    assert!(out(&before).lines().all(|l| lines.contains(&l.to_owned())));

    again.release().expect("released once its end was read");
    assert!(shims::reattach_all(&dir.0).is_empty());
}

#[test]
fn a_shim_runs_without_the_nodes_mark() {
    let _one = one_at_a_time();
    // The mark is what the next node's sweep of a crash's leftovers looks
    // for: the node carries it, a shim and its child must not.
    // SAFETY: the other test here reads no variable; nothing else races it.
    unsafe { std::env::set_var(pill_node::process::MARK, "this-test-node") };
    let dir = data("mark");
    let spec = Spec {
        id: "env".into(),
        cmd: vec!["sh".into(), "-c".into(), format!("echo \"mark=${{{}:-none}} own=$OWN\"", pill_node::process::MARK).into()],
        env: vec![("OWN".into(), "kept".into())],
        ..Spec::default()
    };
    let mut running = shims::run(bin(), &dir.0, &spec).unwrap();
    let got = read(&mut running, Duration::from_secs(10), |got| events(got).iter().any(|e| e.kind == EventKind::Exit));
    assert_eq!(out(&got), "mark=none own=kept\n");
    running.release().unwrap();
}

/// A node rolled back to this build while a shim the newer release started
/// still runs: that shim says, between events this build knows, a message
/// it does not and an event of a kind it does not. The node re-attaches and
/// reads it to the exit (the unknown event said as a gap of its seq),
/// never taking the first unknown line for the shim going away.
#[test]
fn a_shim_of_a_later_release_is_read_to_its_exit() {
    let _one = one_at_a_time();
    use std::io::{BufRead, BufReader, Write};
    let dir = data("later");
    let socket = shims::socket(&dir.0, "later").unwrap();
    std::fs::create_dir_all(socket.parent().unwrap()).unwrap();
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let shim = std::thread::spawn(move || {
        // `run` asks how it stands, then attaches on a connection of its own.
        for _ in 0..2 {
            let (stream, _) = listener.accept().unwrap();
            let mut asked = String::new();
            BufReader::new(stream.try_clone().unwrap()).read_line(&mut asked).unwrap();
            let mut out = stream;
            let lines: &[&str] = if asked.contains(r#""op":"status""#) {
                &[r#"{"type":"status","pid":4242,"shim_pid":4243,"running":true,"last_seq":4,"oldest_seq":1,"cmd":["install"],"started_at_ms":1,"tier":"later"}"#]
            } else {
                assert!(asked.contains(r#""op":"attach""#), "{asked}");
                &[
                    r#"{"type":"attached","from_seq":0,"last_seq":4,"oldest_seq":1}"#,
                    r#"{"type":"event","seq":1,"kind":"out","data_b64":"b25lCg==","at_ms":1}"#,
                    r#"{"type":"heartbeat","at_ms":2}"#,
                    r#"{"type":"event","seq":2,"kind":"progress","percent":50,"at_ms":2}"#,
                    r#"{"type":"event","seq":3,"kind":"out","data_b64":"dHdvCg==","at_ms":3}"#,
                    r#"{"type":"event","seq":4,"kind":"exit","at_ms":4,"code":0}"#,
                ]
            };
            for line in lines {
                out.write_all(format!("{line}\n").as_bytes()).unwrap();
            }
        }
    });
    let spec = Spec { id: "later".into(), cmd: vec!["install".into()], ..Spec::default() };
    let mut running = shims::run(bin(), &dir.0, &spec).expect("re-attached to the later shim");
    assert!(running.reattached);
    assert_eq!(running.pid, 4242);
    let got = read(&mut running, Duration::from_secs(10), |got| events(got).iter().any(|e| e.kind == EventKind::Exit));
    shim.join().unwrap();
    assert_eq!(out(&got), "one\ntwo\n");
    assert_eq!(events(&got).iter().map(|e| e.seq).collect::<Vec<_>>(), [1, 3, 4]);
    assert!(got.contains(&Message::Gap { lost_from: 2, lost_to: 2 }), "{got:?}");
}

/// A shim is there (its socket takes the connection), but its answer to
/// `status` is of a shape this build cannot read: a shim of a later
/// release. The node re-attaches to it and reads it to its exit; it never
/// starts a second shim (and so a second installer) beside the live one.
#[test]
fn a_shim_whose_status_does_not_read_is_reattached_never_started_again() {
    let _one = one_at_a_time();
    use std::io::{BufRead, BufReader, Write};
    let dir = data("unread");
    let socket = shims::socket(&dir.0, "unread").unwrap();
    std::fs::create_dir_all(socket.parent().unwrap()).unwrap();
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let shim = std::thread::spawn(move || {
        let mut asked = Vec::new();
        for _ in 0..2 {
            let (stream, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(stream.try_clone().unwrap()).read_line(&mut line).unwrap();
            let mut out = stream;
            let lines: &[&str] = if line.contains(r#""op":"status""#) {
                &[r#"{"type":"state","child":{"pid":4242},"running":true}"#]
            } else {
                &[r#"{"type":"attached","from_seq":0,"last_seq":2,"oldest_seq":1}"#, r#"{"type":"event","seq":1,"kind":"out","data_b64":"b25lCg==","at_ms":1}"#, r#"{"type":"event","seq":2,"kind":"exit","at_ms":2,"code":0}"#]
            };
            for l in lines {
                out.write_all(format!("{l}\n").as_bytes()).unwrap();
            }
            asked.push(line);
        }
        asked
    });
    let spec = Spec { id: "unread".into(), cmd: vec!["install".into()], ..Spec::default() };
    let mut running = shims::run(bin(), &dir.0, &spec).expect("re-attached to the shim that answered");
    assert!(running.reattached, "a second shim was started beside the live one");
    assert_eq!(running.pid, 0, "its pid could not be read");
    let got = read(&mut running, Duration::from_secs(10), |got| events(got).iter().any(|e| e.kind == EventKind::Exit));
    assert_eq!(out(&got), "one\n");
    let asked = shim.join().unwrap();
    assert!(asked[0].contains(r#""op":"status""#) && asked[1].contains(r#""op":"attach""#), "{asked:?}");
}

// --- a shim that is there but cannot be attached to (Review #33658 n1, m2) ---

/// A stand-in shim at `id`'s socket in `data`: each connection it takes is
/// handed to `answer` with the request it read (`None` when it reads
/// nothing in a second), until the test drops the listener's thread.
fn fake_shim(data: &Path, id: &str, answer: impl Fn(Option<String>, UnixStream) + Send + 'static) -> (PathBuf, std::thread::JoinHandle<()>) {
    let socket = shims::socket(data, id).expect("a short enough socket path");
    std::fs::create_dir_all(socket.parent().unwrap()).unwrap();
    let listener = UnixListener::bind(&socket).unwrap();
    let thread = std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { return };
            stream.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
            let mut line = String::new();
            let asked = BufReader::new(stream.try_clone().unwrap()).read_line(&mut line).ok().filter(|n| *n > 0).map(|_| line);
            let stop = asked.as_deref().is_some_and(|a| a.contains("\"op\":\"stop-test\""));
            answer(asked, stream);
            if stop {
                return;
            }
        }
    });
    (socket, thread)
}

/// Ends a [`fake_shim`]'s thread.
fn stop_fake(socket: &Path, thread: std::thread::JoinHandle<()>) {
    if let Ok(mut stream) = UnixStream::connect(socket) {
        let _ = stream.write_all(b"{\"op\":\"stop-test\"}\n");
    }
    thread.join().unwrap();
}

fn say(mut stream: &UnixStream, line: &str) {
    let _ = stream.write_all(format!("{line}\n").as_bytes());
}

const STATUS: &str = r#"{"type":"status","pid":4242,"shim_pid":4243,"running":true,"last_seq":1,"oldest_seq":1,"cmd":["install"],"started_at_ms":1}"#;

/// (a) A shim whose answer to `attach` does not read: `run` says a live
/// shim it cannot attach to, never that no shim is there, so whoever asked
/// never runs the same thing again beside it.
#[test]
fn a_shim_whose_attached_answer_does_not_read_is_live_unattachable() {
    let _one = one_at_a_time();
    let dir = data("unattach");
    let (socket, thread) = fake_shim(&dir.0, "unattach", |asked, stream| match asked {
        Some(a) if a.contains(r#""op":"status""#) => say(&stream, STATUS),
        Some(a) if a.contains(r#""op":"attach""#) => say(&stream, r#"{"type":"attached","from_seq":"the start","window":{"events":64}}"#),
        _ => {}
    });
    let spec = Spec { id: "unattach".into(), cmd: vec!["sh".into(), "-c".into(), "exit 0".into()], ..Spec::default() };
    match shims::run(bin(), &dir.0, &spec) {
        Err(RunError::LiveUnattachable(err)) => assert!(err.to_string().contains("unreadable"), "{err}"),
        Err(other) => panic!("not taken for a live shim: {other:?}"),
        Ok(_) => panic!("attached to an answer that does not read"),
    }
    assert!(socket.exists(), "the live shim's socket is left as it is");
    assert!(!pill_shim::proto::metadata_path(&socket).exists(), "no second shim was started beside it");
    stop_fake(&socket, thread);
}

/// A shim this call started that then cannot be reached (it said it was
/// ready, and its socket takes no connection) is one it started: never
/// taken for no shim, so the installer is never run again beside it as the
/// node's own child (Review #36482 m8).
#[test]
fn a_shim_just_started_that_cannot_be_reached_is_live_unattachable() {
    let _one = one_at_a_time();
    let dir = data("unreach");
    // Says it is ready (as `pill-shim` does once its child runs), and listens on nothing.
    let fake = dir.0.join("fake-shim");
    common::write_executable(&fake, "#!/bin/sh\necho 'ready 4242 4243'\n");
    let spec = Spec { id: "unreach".into(), cmd: vec!["sh".into(), "-c".into(), "exit 0".into()], ..Spec::default() };
    match shims::run(&fake, &dir.0, &spec) {
        Err(RunError::LiveUnattachable(_)) => {}
        Err(other) => panic!("a shim just started was taken for none: {other:?}"),
        Ok(_) => panic!("attached to a shim that takes no connection"),
    }
}

/// (b) A wedged shim takes the connection and never says a word: `run`
/// gives up on it within its probe's bound, as a live shim it cannot attach
/// to, whether it is wedged before `status` or after it, before `attach`.
#[test]
fn a_wedged_shim_is_given_up_on_within_the_probe_bound() {
    let _one = one_at_a_time();
    for wedged_at in ["status", "attach"] {
        let dir = data(&format!("wedged-{wedged_at}"));
        let held = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let keep = held.clone();
        let (socket, thread) = fake_shim(&dir.0, "wedged", move |asked, stream| {
            if wedged_at == "attach" && asked.as_deref().is_some_and(|a| a.contains(r#""op":"status""#)) {
                say(&stream, STATUS);
            }
            // Never answered, never closed: held until the test ends.
            keep.lock().unwrap().push(stream);
        });
        let spec = Spec { id: "wedged".into(), cmd: vec!["sh".into(), "-c".into(), "exit 0".into()], ..Spec::default() };
        let probe = Duration::from_millis(300);
        let t0 = Instant::now();
        let result = shims::run_probing(bin(), &dir.0, &spec, probe);
        let took = t0.elapsed();
        match result {
            Err(RunError::LiveUnattachable(err)) => assert!(matches!(err.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock), "wedged at {wedged_at}: {err}"),
            Err(other) => panic!("wedged at {wedged_at}: not taken for a live shim: {other:?}"),
            Ok(_) => panic!("wedged at {wedged_at}: attached to a shim that said nothing"),
        }
        assert!(took < Duration::from_secs(2), "wedged at {wedged_at}: took {took:?} with a {probe:?} probe");
        assert!(shims::PROBE_TIMEOUT <= Duration::from_secs(5), "the node's own probe is bounded");
        stop_fake(&socket, thread);
        held.lock().unwrap().clear();
    }
}

/// The probe bounds only the shim's answers: once attached, the stream
/// waits for the process for as long as it runs, however long it is quiet.
#[test]
fn once_attached_a_quiet_process_is_waited_for_past_the_probe_bound() {
    let _one = one_at_a_time();
    let dir = data("quiet");
    let (socket, thread) = fake_shim(&dir.0, "quiet", |asked, stream| match asked {
        Some(a) if a.contains(r#""op":"status""#) => say(&stream, STATUS),
        Some(a) if a.contains(r#""op":"attach""#) => {
            say(&stream, r#"{"type":"attached","from_seq":0,"last_seq":0,"oldest_seq":1}"#);
            std::thread::sleep(Duration::from_millis(900));
            say(&stream, r#"{"type":"event","seq":1,"kind":"out","data_b64":"bGF0ZQo=","at_ms":1}"#);
            say(&stream, r#"{"type":"event","seq":2,"kind":"exit","at_ms":2,"code":0}"#);
        }
        _ => {}
    });
    let spec = Spec { id: "quiet".into(), cmd: vec!["install".into()], ..Spec::default() };
    let mut running = shims::run_probing(bin(), &dir.0, &spec, Duration::from_millis(200)).expect("attached");
    assert!(running.reattached);
    let got = read(&mut running, Duration::from_secs(10), |got| events(got).iter().any(|e| e.kind == EventKind::Exit));
    assert_eq!(out(&got), "late\n");
    stop_fake(&socket, thread);
}

/// (c) A node started again while an installer of an order still runs
/// under a shim it cannot attach to (a later release's, its answers
/// unreadable): the node's start keeps that shim's socket, and the order
/// run again is refused, the live installer left as it is; a second
/// installer is never started beside it, under a new shim or as the node's
/// own child.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_install_whose_shim_cannot_be_attached_to_is_refused_never_run_twice() {
    use common::{free_port, Hub, NodeProcess};
    use pill_proto::wire::{HarnessOrder, HarnessSettings, HarnessSetup, HubFrame, InstallCommand, InstallState, Settings};
    let dir = data("dupinst");
    let node_data = dir.0.join("node");
    let ran = dir.0.join("second-installer-ran");
    let asked = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = asked.clone();
    // As a later release's shim answers: neither its status nor its attach
    // in a shape this build reads.
    let (socket, thread) = fake_shim(&node_data, "install-install-dup", move |line, stream| {
        if let Some(line) = &line {
            seen.lock().unwrap().push(line.trim().to_owned());
        }
        match line {
            Some(a) if a.contains(r#""op":"status""#) => say(&stream, r#"{"type":"state","child":{"pid":4242},"running":true}"#),
            Some(a) if a.contains(r#""op":"attach""#) => say(&stream, r#"{"type":"attached","from":{"seq":0}}"#),
            _ => {}
        }
    });
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&dir.0, &hub.address(), free_port(), &[]);
    hub.hellos(1, Duration::from_secs(60)).await;
    assert!(socket.exists(), "the node's start took a live shim's socket away");
    let command = format!("dup-harness-{}", std::process::id());
    let settings = HarnessSettings {
        harness: "dup-harness".into(),
        setup: Some(HarnessSetup {
            command: command.clone(),
            places: vec![],
            version: vec!["--version".into()],
            install: Some(InstallCommand { run: format!("touch '{}'", ran.display()), run_version: None, env: Default::default(), timeout_s: Some(60) }),
            signed_in: None,
            unsupported: None,
        }),
        ..HarnessSettings::default()
    };
    assert!(hub.order("settings-dup", &HubFrame::Settings(Settings { id: "settings-dup".into(), harnesses: vec![settings], ..Settings::default() })).await.ok);
    let order = HarnessOrder { id: "install-dup".into(), harness: "dup-harness".into(), version: None, source: None };
    let refused = hub.order("install-dup", &HubFrame::Harness(order)).await;
    let error = refused.error.clone().unwrap_or_default();
    assert!(!refused.ok && error.contains("already running under its shim"), "{refused:?}");
    let last = hub.seen(|seen| seen.installing.iter().rev().find(|frame| frame.id == "install-dup").cloned()).expect("said how the install went");
    assert_eq!(last.state, InstallState::Failed);
    std::thread::sleep(Duration::from_millis(500));
    assert!(!ran.exists(), "a second installer ran beside the live one");
    assert!(socket.exists(), "the live shim's socket was taken away");
    assert!(!pill_shim::proto::metadata_path(&socket).exists(), "a second shim was started over it");
    let asked = asked.lock().unwrap().clone();
    assert!(asked.iter().any(|a| a.contains(r#""op":"attach""#)), "the node never tried to attach: {asked:?}");
    node.stop();
    stop_fake(&socket, thread);
}
