//! The gateway as its own process: the program `pill-gateway`, started,
//! killed, started again and told to stop, as a hub would run it.

mod common;

use std::io::{BufRead, BufReader, Read};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use common::*;

#[cfg(windows)]
use windows_sys::Win32::System::Threading::CREATE_NEW_PROCESS_GROUP;

/// A directory of this test's own, empty.
fn room(name: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("process-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// What the program is given besides its file: the secrets, by name.
fn secrets(threads: u32, accounts: &[&str]) -> Vec<(String, String)> {
    let mut all = vec![("LIVE".to_string(), LIVE_TOKEN.to_string())];
    for n in 1..=threads {
        all.push((format!("TOKEN_{n}"), format!("token-of-thread-{n}")));
    }
    for name in accounts {
        all.push((format!("KEY_{name}"), key_of(name)));
    }
    all
}

/// The file the program is started with. It names secrets and holds none.
fn setup(dir: &Path, threads: u32, accounts: &[(&str, SocketAddr)]) -> PathBuf {
    let accounts: Vec<_> = accounts
        .iter()
        .map(|(name, at)| {
            let mut account = account(name, "messages", *at);
            account.credential = format!("KEY_{name}");
            account
        })
        .collect();
    let threads: Vec<_> = (1..=threads)
        .map(|n| serde_json::json!({ "token": format!("TOKEN_{n}"), "thread": thread_id(n) }))
        .collect();
    let file = serde_json::json!({
        "gateway": {
            "listen": ["127.0.0.1:0"],
            "live": "127.0.0.1:0",
            "live_token": "LIVE",
            "workers": 1,
            "batch_every_ms": 20,
        },
        "accounts": accounts,
        "threads": threads,
        "state": dir.join("state.json"),
        "usage": dir.join("usage.ndjson"),
    });
    let path = dir.join("setup.json");
    std::fs::write(&path, serde_json::to_vec_pretty(&file).unwrap()).unwrap();
    path
}

struct Running {
    child: Child,
    addr: SocketAddr,
    live: SocketAddr,
}

impl Running {
    /// Starts the program and waits for the line that says where it listens.
    fn start(setup: &Path, secrets: &[(String, String)]) -> Running {
        let mut command = Command::new(gateway_program());
        // On Windows in a process group of its own, so that a stop
        // ([`Running::stop`]) is passed to it alone, as the watchdog does.
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(
            &mut command,
            CREATE_NEW_PROCESS_GROUP,
        );
        let mut child = command
            .arg(setup)
            .envs(secrets.iter().cloned())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let said: serde_json::Value =
            serde_json::from_str(&line).expect("the program says where it listens");
        Running {
            child,
            addr: said["listen"][0].as_str().unwrap().parse().unwrap(),
            live: said["live"].as_str().unwrap().parse().unwrap(),
        }
    }

    /// Tells it to stop, as the watchdog does: SIGTERM, and on Windows
    /// Ctrl+Break to its process group.
    fn stop(&self) {
        #[cfg(unix)]
        {
            let done = Command::new("kill")
                .arg("-TERM")
                .arg(self.child.id().to_string())
                .status()
                .unwrap();
            assert!(done.success());
        }
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Console::{GenerateConsoleCtrlEvent, CTRL_BREAK_EVENT};
            // SAFETY: an event to one process group, the program's own.
            let sent = unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, self.child.id()) };
            assert!(sent != 0, "Ctrl+Break: {}", std::io::Error::last_os_error());
        }
    }

    /// Kills it outright (SIGKILL; on Windows, TerminateProcess).
    fn kill(&mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
    }

    /// Waits for the program to end, and says how.
    fn ended(&mut self, within_ms: u64) -> Option<std::process::ExitStatus> {
        let until = Instant::now() + Duration::from_millis(within_ms);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return Some(status);
            }
            if Instant::now() > until {
                return None;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Runs the program to its end and gives its exit code and what it said.
fn run_to_end(args: &[&str], secrets: &[(String, String)]) -> (i32, String, String) {
    let mut child = Command::new(gateway_program())
        .args(args)
        .envs(secrets.iter().cloned())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let (mut out, mut err) = (String::new(), String::new());
    child
        .stdout
        .take()
        .unwrap()
        .read_to_string(&mut out)
        .unwrap();
    child
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut err)
        .unwrap();
    (child.wait().unwrap().code().unwrap_or(-1), out, err)
}

/// Which stand-in a request reached, by how many each has seen.
fn reached(before: &[usize], standins: &[&Standin]) -> usize {
    let now: Vec<usize> = standins.iter().map(|s| s.seen().len()).collect();
    let grew: Vec<usize> = (0..now.len()).filter(|i| now[*i] > before[*i]).collect();
    assert_eq!(grew.len(), 1, "one request reaches one account");
    grew[0]
}

#[test]
fn r10_a_killed_gateway_started_again_gives_each_thread_the_account_it_had() {
    run(async {
        let a = Standin::start(|_, _| messages_whole());
        let b = Standin::start(|_, _| messages_whole());
        let standins = [&a, &b];
        let dir = room("restart");
        let file = setup(&dir, 4, &[("a", a.addr), ("b", b.addr)]);
        let secrets = secrets(4, &["a", "b"]);

        let mut first = Running::start(&file, &secrets);
        let mut had = Vec::new();
        for n in 1..=4 {
            let before: Vec<usize> = standins.iter().map(|s| s.seen().len()).collect();
            let reply = ask_messages(first.addr, &format!("token-of-thread-{n}"), false).await;
            assert_eq!(reply.status, 200, "{}", reply.text());
            had.push(reached(&before, &standins));
        }
        assert!(
            had.contains(&0) && had.contains(&1),
            "the threads were shared out: {had:?}"
        );

        // The bindings reach the file a moment after they are made, off
        // the request path.
        let state = dir.join("state.json");
        let kept = within(2_000, || {
            std::fs::read_to_string(&state)
                .ok()
                .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
                .is_some_and(|kept| {
                    kept["bound"]
                        .as_object()
                        .is_some_and(|bound| bound.len() == 4)
                })
        })
        .await;
        assert!(kept, "the bindings are kept in the state file");

        // Killed outright: nothing is written on the way out.
        first.kill();
        drop(first);

        let second = Running::start(&file, &secrets);
        // In the other order, so that a fresh pick would fall differently.
        for n in (1..=4).rev() {
            let before: Vec<usize> = standins.iter().map(|s| s.seen().len()).collect();
            let reply = ask_messages(second.addr, &format!("token-of-thread-{n}"), false).await;
            assert_eq!(reply.status, 200, "{}", reply.text());
            assert_eq!(
                reached(&before, &standins),
                had[n as usize - 1],
                "thread {n} is on the account it had"
            );
        }
    });
}

/// How many files the program has open.
#[cfg(target_os = "linux")]
fn open_files(pid: u32) -> usize {
    std::fs::read_dir(format!("/proc/{pid}/fd"))
        .unwrap()
        .count()
}

#[test]
#[cfg(target_os = "linux")]
fn a_stream_costs_two_open_files() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    // Answers that go on for as long as they are listened to.
    let provider = Standin::start(|_, _| {
        let piece = event(
            "content_block_delta",
            r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"more"}}"#,
        );
        vec![Step::Head(200, event_stream()), Step::Forever(piece, 20)]
    });
    let dir = room("files");
    let setup = setup(&dir, 1, &[("a", provider.addr)]);
    let running = Running::start(&setup, &secrets(1, &["a"]));
    let pid = running.child.id();

    run(async {
        let mut streams = Vec::new();
        let mut counted = Vec::new();
        for upto in [10usize, 30] {
            while streams.len() < upto {
                let mut stream = tokio::net::TcpStream::connect(running.addr).await.unwrap();
                let body = messages_body(MODEL, true);
                let request = raw_post("/v1/messages", "token-of-thread-1", &body);
                stream.write_all(&request).await.unwrap();
                // The answer has begun to arrive.
                let mut buf = [0u8; 4096];
                let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf));
                assert!(read.await.unwrap().unwrap() > 0);
                streams.push(stream);
            }
            assert_eq!(provider.seen().len(), upto);
            // Whatever the first request made the program write is written.
            tokio::time::sleep(Duration::from_millis(300)).await;
            counted.push(open_files(pid));
        }
        // Twenty more streams: a socket to each caller and one to its
        // provider, and nothing else.
        assert_eq!(counted[1] - counted[0], 2 * 20, "{counted:?}");
    });
}

#[test]
fn told_to_stop_it_ends_cleanly_and_its_records_hold_no_text_and_no_secret() {
    run(async {
        let a = Standin::start(|_, _| messages_stream());
        let dir = room("stop");
        let file = setup(&dir, 1, &[("a", a.addr)]);
        let secrets = secrets(1, &["a"]);

        let mut running = Running::start(&file, &secrets);
        let reply = ask_messages(running.addr, "token-of-thread-1", true).await;
        assert_eq!(reply.status, 200, "{}", reply.text());

        let live = ask(
            running.live,
            "GET",
            "/live",
            &[("authorization", &format!("Bearer {LIVE_TOKEN}"))],
            b"",
        )
        .await;
        assert_eq!(live.status, 200);
        assert_eq!(live.json()["requests"], 1);

        running.stop();
        let status = running.ended(5_000).expect("it ends when told to");
        assert!(status.success(), "it ends cleanly: {status:?}");

        let usage = std::fs::read_to_string(dir.join("usage.ndjson")).unwrap();
        let lines: Vec<serde_json::Value> = usage
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 1, "one request, one record: {usage}");
        let record = &lines[0];
        let id = record["id"].as_str().unwrap_or_default();
        assert!(id.starts_with("req_") && id.len() == 30, "{record}");
        assert_eq!(record["thread"], serde_json::json!(thread_id(1)));
        assert_eq!(record["account"], "a");
        assert_eq!(record["model"], MODEL);
        assert_eq!(record["ended"], "done");
        assert!(record["sizes"]["output"].as_u64().is_some(), "{record}");

        // Nothing of the request, of the answer or of a secret is in any
        // file the program wrote, or in the file it was started with.
        let asked = String::from_utf8(a.seen()[0].body.clone()).unwrap();
        let said: serde_json::Value = serde_json::from_str(&asked).unwrap();
        let words = said["messages"][0]["content"].as_str().unwrap().to_string();
        assert!(words.len() > 8);
        for name in ["usage.ndjson", "state.json", "setup.json"] {
            let text = std::fs::read_to_string(dir.join(name)).unwrap();
            assert!(!text.contains(&words), "{name} holds the text of a request");
            for (_, secret) in &secrets {
                assert!(!text.contains(secret.as_str()), "{name} holds a secret");
            }
        }
    });
}

#[test]
fn it_does_not_start_without_a_secret_it_was_told_to_expect_and_says_which() {
    let a = Standin::start(|_, _| messages_whole());
    let dir = room("no-secret");
    let file = setup(&dir, 2, &[("a", a.addr)]);
    let mut secrets = secrets(2, &["a"]);
    secrets.retain(|(name, _)| name != "TOKEN_2");
    let (code, out, err) = run_to_end(&[file.to_str().unwrap()], &secrets);
    assert_eq!(code, 1);
    assert!(out.is_empty(), "{out}");
    assert!(err.contains("TOKEN_2"), "{err}");
    for (_, secret) in &secrets {
        assert!(!err.contains(secret.as_str()), "a secret is printed");
    }
}

#[test]
fn r07_it_says_what_a_programs_waits_must_be_and_does_not_start_with_waits_out_of_order() {
    let a = Standin::start(|_, _| messages_whole());
    let dir = room("check");
    let file = setup(&dir, 1, &[("a", a.addr)]);
    let secrets = secrets(1, &["a"]);

    let (code, out, _) = run_to_end(&["--check", file.to_str().unwrap()], &secrets);
    assert_eq!(code, 0);
    let said: serde_json::Value = serde_json::from_str(&out).unwrap();
    let waits = pill_gateway::waits::Waits::default();
    assert!(said["caller_waits"]["total_ms"].as_u64().unwrap() > waits.total_ms);
    assert!(said["caller_waits"]["first_byte_ms"].as_u64().unwrap() > waits.first_byte_plain_ms);
    assert!(said["caller_waits"]["silence_ms"].as_u64().unwrap() > waits.keep_alive_ms);

    // A provider allowed longer than the whole request: refused at the start.
    let mut changed: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    changed["gateway"]["waits"] = serde_json::json!({ "first_byte_ms": 2_000_000 });
    std::fs::write(&file, serde_json::to_vec(&changed).unwrap()).unwrap();
    let (code, out, err) = run_to_end(&[file.to_str().unwrap()], &secrets);
    assert_eq!(code, 1);
    assert!(out.is_empty());
    assert!(
        err.contains("first_byte_ms") && err.contains("total_ms"),
        "{err}"
    );
}
