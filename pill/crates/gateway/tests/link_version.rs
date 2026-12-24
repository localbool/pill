//! The version of the link a gateway and the hub agree on: the highest both
//! speak, the features both have. A gateway from before ranges is welcomed
//! at its one version; one whose range the hub's does not meet is refused,
//! naming both, and its line is closed.

// These speak to the hub's Unix socket by hand: Unix only. The Windows
// pipe is tested in link_windows.rs.
#![cfg(unix)]

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::time::Duration;

use std::sync::Arc;

use pill_gateway::hub::{Fut, Threads, Whose};
use pill_gateway::link::{HubLink, MIN_VERSION, VERSION};
use pill_gateway::memory::MemoryHub;
use pill_proto::ThreadId;
use serde_json::{json, Value};

fn socket(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pgv-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("hub.sock")
}

/// Says hello as a gateway would and gives the hub's first answer, and the
/// line to go on with.
fn hello(path: &PathBuf, said: Value) -> (Value, BufReader<UnixStream>) {
    let mut stream = UnixStream::connect(path).expect("the hub's socket");
    stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    writeln!(stream, "{said}").unwrap();
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).expect("an answer to the hello");
    (serde_json::from_str(&line).expect("a frame"), reader)
}

#[test]
fn a_gateway_and_the_hub_agree_on_the_highest_version_both_speak() {
    let path = socket("agree");
    let served = HubLink::serve(&path, MemoryHub::default().hub()).unwrap();

    // From before ranges: its one version.
    let (welcome, _) = hello(&path, json!({"t": "hello", "v": VERSION, "instance": "old"}));
    assert_eq!(welcome["t"], "welcome", "{welcome}");
    assert_eq!(welcome["v"], VERSION);
    assert!(welcome.get("features").is_none(), "{welcome}");

    // A newer gateway that still speaks this one: the highest both speak,
    // and the features both have.
    let said = json!({"t": "hello", "v": VERSION + 2, "min_version": MIN_VERSION, "max_version": VERSION + 2,
        "features": ["arriving", "a_later_feature"], "instance": "newer"});
    let (welcome, _) = hello(&path, said);
    assert_eq!(welcome["t"], "welcome", "{welcome}");
    assert_eq!(welcome["v"], VERSION);
    assert_eq!(welcome["features"], json!(["arriving"]));

    served.stop();
}

#[test]
fn a_gateway_whose_range_the_hub_does_not_meet_is_refused_naming_both() {
    let path = socket("refuse");
    let served = HubLink::serve(&path, MemoryHub::default().hub()).unwrap();
    for (said, word) in [
        (json!({"t": "hello", "v": VERSION + 5, "min_version": VERSION + 1, "max_version": VERSION + 5, "instance": "new"}), "too new"),
        (json!({"t": "hello", "v": 0, "instance": "old"}), "too old"),
    ] {
        let (refused, mut line) = hello(&path, said);
        assert_eq!(refused["t"], "refused", "{refused}");
        let reason = refused["reason"].as_str().unwrap();
        assert!(reason.contains("no version of the link in common") && reason.contains(word), "{reason}");
        // Nothing more it says is answered, and the hub closes the line.
        let _ = writeln!(line.get_mut(), "{}", json!({"t": "ping", "id": 1}));
        line.get_mut().set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut more = String::new();
        match line.read_line(&mut more) {
            Ok(0) => {}
            Ok(_) => panic!("a refused gateway was answered: {more}"),
            Err(err) if matches!(err.kind(), std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::BrokenPipe) => {}
            Err(err) => panic!("the hub did not close a refused gateway's line: {err}"),
        }
    }
    served.stop();
}

/// A hub whose one thread is between turns.
struct Between(ThreadId);

impl Threads for Between {
    fn whose<'a>(&'a self, _token: &'a str) -> Fut<'a, Whose> {
        Box::pin(std::future::ready(Whose::Closed(self.0.clone())))
    }
}

/// A hub whose one thread is between turns, and never heard to wake.
struct NeverWakes(ThreadId);

impl Threads for NeverWakes {
    fn whose<'a>(&'a self, _token: &'a str) -> Fut<'a, Whose> {
        Box::pin(std::future::ready(Whose::Closed(self.0.clone())))
    }

    fn woken<'a>(&'a self, _token: &'a str, _said: Whose) -> Fut<'a, Whose> {
        Box::pin(std::future::pending())
    }
}

/// The hub waits for a thread to wake only where the gateway asks it to: a
/// welcome naming many held tokens never does, nor does a plain question
/// (all an older gateway sends).
#[test]
fn only_a_question_that_asks_for_it_waits_for_a_wake() {
    let path = socket("wake");
    let thread = ThreadId::parse(&format!("thr_{:0>26}", 9)).unwrap();
    let mut hub = MemoryHub::default().hub();
    hub.threads = Arc::new(NeverWakes(thread.clone()));
    let served = HubLink::serve(&path, hub).unwrap();
    let said = json!({"t": "hello", "v": VERSION, "features": ["closed", "wake"], "instance": "g", "tokens": ["one", "two", "three"]});
    let (welcome, mut line) = hello(&path, said);
    assert_eq!(welcome["t"], "welcome", "{welcome}");
    assert_eq!(welcome["features"], json!(["closed", "wake"]));
    assert_eq!(welcome["tokens"].as_array().map(Vec::len), Some(3), "{welcome}");
    writeln!(line.get_mut(), "{}", json!({"t": "whose", "id": 1, "token": "one", "wake": true})).unwrap();
    writeln!(line.get_mut(), "{}", json!({"t": "whose", "id": 2, "token": "one"})).unwrap();
    let told = next_of(&mut line, "told");
    assert_eq!((&told["id"], &told["told"]["whose"]["is"]), (&json!(2), &json!("closed")), "{told}");
    served.stop();
}

/// The next frame of a kind, skipping any other the hub sends meanwhile.
fn next_of(line: &mut BufReader<UnixStream>, kind: &str) -> Value {
    loop {
        let mut text = String::new();
        line.read_line(&mut text).expect("a frame");
        let frame: Value = serde_json::from_str(&text).expect("a frame");
        if frame["t"] == kind {
            return frame;
        }
    }
}

/// A thread between turns is said to be closed only to a gateway that
/// reads it; one from before is told, as it always was, that the hub knows
/// no such token, so nothing it cannot read ever reaches it.
#[test]
fn a_thread_between_turns_is_said_closed_only_to_a_gateway_that_reads_it() {
    let path = socket("closed");
    let thread = ThreadId::parse(&format!("thr_{:0>26}", 7)).unwrap();
    let mut hub = MemoryHub::default().hub();
    hub.threads = Arc::new(Between(thread.clone()));
    let served = HubLink::serve(&path, hub).unwrap();
    for (features, said) in [(json!(["arriving", "closed"]), json!({"is": "closed", "thread": thread})), (json!(["arriving"]), json!({"is": "unknown"}))] {
        let hello_said = json!({"t": "hello", "v": VERSION, "min_version": MIN_VERSION, "max_version": VERSION, "features": features, "instance": "g"});
        let (welcome, mut line) = hello(&path, hello_said);
        assert_eq!(welcome["t"], "welcome", "{welcome}");
        writeln!(line.get_mut(), "{}", json!({"t": "whose", "id": 1, "token": "a-token"})).unwrap();
        let told = next_of(&mut line, "told");
        assert_eq!(told["told"]["whose"], said, "{told}");
    }
    served.stop();
}

/// The same holds for the tokens a gateway names in its hello, which the
/// hub tells it of afresh in its welcome: `closed` only to a gateway that
/// reads it.
#[test]
fn a_welcome_says_closed_of_a_held_token_only_to_a_gateway_that_reads_it() {
    let path = socket("closed-welcome");
    let thread = ThreadId::parse(&format!("thr_{:0>26}", 8)).unwrap();
    let mut hub = MemoryHub::default().hub();
    hub.threads = Arc::new(Between(thread.clone()));
    let served = HubLink::serve(&path, hub).unwrap();
    for (features, said) in [(json!(["arriving", "closed"]), json!({"is": "closed", "thread": thread})), (json!(["arriving"]), json!({"is": "unknown"}))] {
        let hello_said = json!({"t": "hello", "v": VERSION, "min_version": MIN_VERSION, "max_version": VERSION, "features": features,
            "instance": "g", "tokens": ["a-held-token"]});
        let (welcome, _line) = hello(&path, hello_said);
        assert_eq!(welcome["t"], "welcome", "{welcome}");
        assert_eq!(welcome["tokens"][0]["whose"], said, "{welcome}");
    }
    served.stop();
}
