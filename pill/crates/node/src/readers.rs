//! Readers run on this node as the hub asks ([`HubFrame::RunReader`]), and
//! answered with [`NodeFrame::ReaderRunResult`] under the order's id.
//!
//! A reader is a connection's small program, sent whole by the hub with its
//! SHA-256 (the hub sends only a version the member or the hub wrote). What
//! it holds to:
//! - Its text is written to a folder of its own,
//!   `<data>/readers/runs/<connection>_<nonce>/` (0700, the file 0600, no
//!   symbolic link anywhere below `<data>/readers/`), only when it matches
//!   its SHA-256, read back and checked again just before it starts, and
//!   removed with the folder once the run ends, however it ends.
//! - It runs by the interpreter its `#!` line names
//!   ([`pill_proto::wire::reader_interpreter`]), found on the node's `PATH`
//!   or at its absolute path: never through a shell, with no input, its one
//!   argument the call (`health` or `read`), in that folder.
//! - Its environment is bare: none of the node's own variables but `PATH`,
//!   `HOME`, `USER`, `LOGNAME` and `LANG`, with `TMPDIR` its own folder, and
//!   the reader's (`PILL_READER_*`). Its credential, when it has one, is in
//!   `PILL_READER_SECRET`, is never written to disk or logged, and is
//!   scrubbed from everything said back, records included.
//! - The OS keeps Pill's own data from it ([`crate::data_walls`]): the hub's
//!   keys, records and socket, this node's data but its own folder and, on
//!   Linux, the person's home too, but for the Python packages they installed
//!   for themselves. A machine that cannot hold it so does not run it.
//! - It runs in a process group of its own, for at most what the hub gives
//!   it, held to a second up to [`READER_READ_MAX_MS`] (a `health` to
//!   [`READER_HEALTH_MS`]). However it ends, nothing it started runs on.
//! - What it prints is read up to [`READER_OUTPUT_MAX`]; its error output
//!   up to 8 KiB, for the reason said back. A `read` must print the records
//!   it promises: at most [`READER_RECORDS_MAX`], each with an id of its
//!   own, and an ordered position. Anything else is the reader's fault:
//!   `broken`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use pill_proto::wire::{
    reader_interpreter, ConnectionCheckOutcome, NodeFrame, ReaderCall, ReaderRecord, ReaderRunFrame, ReaderRunOrder, READER_HEALTH_MS, READER_ID_MAX,
    READER_OUTPUT_MAX, READER_POSITION_MAX, READER_READ_MAX_MS, READER_RECORDS_MAX, READER_RUN_MIN_MS, READER_TEXT_MAX, READER_TITLE_MAX,
};
use pill_proto::{truncate_utf8, RoutineScript};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::data_walls::DataWalls;
use crate::node::Node;
use crate::process::{AsyncProcessTree, LaunchSpec, StdioSpec};
use crate::routines::{decode_cut, entity_dir, materialize_inline, remove_dir, terminate_process_group, verify_on_disk, Redactor};

/// The folder below the node's data that readers run in.
pub const READERS_DIR: &str = "readers";
/// The folder below it each run has its own folder in.
const RUNS_DIR: &str = "runs";
/// The most of a reader's error output kept, for its reason.
const ERROR_MOST: usize = 8 << 10;
/// What the reader is told it is asked.
pub const ENV_CALL: &str = "PILL_READER_CALL";
pub const ENV_CONNECTION: &str = "PILL_READER_CONNECTION";
pub const ENV_WHAT: &str = "PILL_READER_WHAT";
pub const ENV_POSITION: &str = "PILL_READER_POSITION";
pub const ENV_SECRET: &str = "PILL_READER_SECRET";
/// The node's own variables a reader is given, as they are.
const KEPT_ENV: [&str; 3] = ["USER", "LOGNAME", "LANG"];

/// Run a reader off the line of orders, and send what it found.
pub fn take(node: &Arc<Node>, order: ReaderRunOrder) {
    let node = node.clone();
    tokio::spawn(async move {
        let runner = Runner::of(&node);
        let frame = runner.run(&order).await;
        tracing::info!(
            connection = %order.connection,
            version = order.version,
            call = order.call.as_str(),
            outcome = ?frame.outcome,
            records = frame.records.len(),
            "a reader ran"
        );
        node.link.send(NodeFrame::ReaderRunResult(frame));
    });
}

/// Where readers run and what they are given.
#[derive(Clone, Debug)]
pub struct Runner {
    /// `<data>/readers`.
    pub root: PathBuf,
    /// The `PATH` an interpreter is found on, and the reader is given.
    pub path: OsString,
    pub home: PathBuf,
    /// How long a reader's group has after its SIGTERM before its SIGKILL.
    pub grace: Duration,
    /// Pill's data, kept from every reader.
    pub walls: DataWalls,
}

/// How a run went, before it is said back.
struct Went {
    outcome: ConnectionCheckOutcome,
    reason: Option<String>,
    records: Vec<ReaderRecord>,
    position: Option<String>,
}

impl Went {
    fn ok(records: Vec<ReaderRecord>, position: Option<String>) -> Went {
        Went { outcome: ConnectionCheckOutcome::Ok, reason: None, records, position }
    }

    fn not(outcome: ConnectionCheckOutcome, reason: impl Into<String>) -> Went {
        Went { outcome, reason: Some(reason.into()), records: Vec::new(), position: None }
    }

    fn broken(reason: impl Into<String>) -> Went {
        Went::not(ConnectionCheckOutcome::Broken, reason)
    }

    fn failing(reason: impl Into<String>) -> Went {
        Went::not(ConnectionCheckOutcome::Failing, reason)
    }
}

/// Removes a run's folder however the run ends.
struct Folder<'a> {
    root: &'a Path,
    dir: PathBuf,
}

impl Drop for Folder<'_> {
    fn drop(&mut self) {
        remove_dir(self.root, &self.dir);
    }
}

impl Runner {
    /// The node as it is now.
    pub fn of(node: &Node) -> Runner {
        let home = crate::harness_tools::real_home();
        let config = &node.shared.config;
        let path = crate::connections::path_with_more(std::env::var_os("PATH").unwrap_or_default(), &home);
        Runner {
            root: config.data.join(READERS_DIR),
            walls: DataWalls::of(&config.data, config.key_file.as_deref(), &home, &path),
            path,
            home,
            grace: Duration::from_secs(2),
        }
    }

    /// Run a reader as the order says, and what it found.
    pub async fn run(&self, order: &ReaderRunOrder) -> ReaderRunFrame {
        let redactor = Redactor::new(order.secret.as_deref());
        let went = self.go(order, &redactor).await;
        let reason = match went.outcome {
            ConnectionCheckOutcome::Ok => None,
            _ => went
                .reason
                .map(|reason| crate::connections::clean_scrubbed(&reason, &|text| redactor.redact(text)))
                .filter(|reason| !reason.is_empty()),
        };
        ReaderRunFrame { id: order.id.clone(), outcome: went.outcome, reason, records: went.records, position: went.position }
    }

    /// Where an interpreter is: its absolute path, or on `PATH` in a
    /// folder named absolutely. Only a runnable file.
    pub fn find(&self, interpreter: &str) -> Option<PathBuf> {
        if interpreter.starts_with('/') {
            let path = PathBuf::from(interpreter);
            return crate::setup::runnable(&path).then_some(path);
        }
        std::env::split_paths(&self.path).filter(|dir| dir.is_absolute()).map(|dir| dir.join(interpreter)).find(|candidate| crate::setup::runnable(candidate))
    }

    async fn go(&self, order: &ReaderRunOrder, redactor: &Redactor) -> Went {
        let wait = match order.call {
            ReaderCall::Health => order.timeout_ms.clamp(READER_RUN_MIN_MS, READER_HEALTH_MS),
            ReaderCall::Read => order.timeout_ms.clamp(READER_RUN_MIN_MS, READER_READ_MAX_MS),
            ReaderCall::Unknown => return Went::broken("this machine does not know what the reader was asked to do"),
        };
        let interpreter = match reader_interpreter(&order.content) {
            Ok(interpreter) => interpreter,
            Err(why) => return Went::broken(why),
        };
        if order.secret.as_deref().is_some_and(|secret| secret.contains('\0')) {
            return Went::broken("the reader's credential holds a NUL");
        }
        for (what, value) in [("what it reads", order.what.as_str()), ("its position", order.position.as_deref().unwrap_or_default())] {
            if value.contains('\0') {
                return Went::broken(format!("{what} holds a NUL"));
            }
        }
        let Some(program) = self.find(&interpreter) else {
            return Went::broken(format!("{interpreter} is not installed on this machine"));
        };
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let name: String = order.connection.as_str().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
        let dir = match entity_dir(&self.root, RUNS_DIR, &format!("{name}_{nonce}")) {
            Ok(dir) => dir,
            Err(why) => return Went::broken(format!("the reader's folder could not be made: {why}")),
        };
        let _folder = Folder { root: &self.root, dir: dir.clone() };
        let script = RoutineScript::Inline { interpreter: interpreter.clone(), content: order.content.clone() };
        let path = match materialize_inline(&dir, &script, Some(&order.content_sha256)) {
            Ok((path, _)) => path,
            Err(why) => return Went::broken(why),
        };
        // Read back and checked again just before it starts.
        if let Err(why) = verify_on_disk(&self.root, &path, &order.content_sha256) {
            return Went::broken(why);
        }
        // A tree of its own: whatever way the read ends (or this is
        // dropped), nothing it started is left running.
        let spec = LaunchSpec::new(&program)
            .arg(&path)
            .arg(order.call.as_str())
            .current_dir(&dir)
            .env_clear()
            .envs(self.env(order, &dir))
            .stdin(StdioSpec::Null)
            .stdout(StdioSpec::Piped)
            .stderr(StdioSpec::Piped);
        let spec = match self.walls.hold_reader(spec, &program, &dir, &self.path, &self.home) {
            Ok(spec) => spec,
            Err(why) => return Went::broken(why),
        };
        let mut child = match crate::process::spawn_tree(spec) {
            Ok(child) => child,
            Err(err) => return Went::broken(format!("the reader could not start: {err}")),
        };
        let (Ok(Some(stdout)), Ok(Some(stderr))) = (child.take_async_stdout(), child.take_async_stderr()) else {
            terminate_process_group(&mut child, self.grace).await;
            return Went::broken("the reader's output could not be read".to_owned());
        };
        let out = tokio::spawn(bounded(stdout, READER_OUTPUT_MAX + 1));
        let err = tokio::spawn(bounded(stderr, ERROR_MOST + 1));
        let status = match tokio::time::timeout(Duration::from_millis(wait), child.exited()).await {
            Ok(Ok(status)) => status,
            Ok(Err(why)) => {
                terminate_process_group(&mut child, self.grace).await;
                return Went::failing(format!("the reader could not be waited for: {why}"));
            }
            Err(_) => {
                terminate_process_group(&mut child, self.grace).await;
                out.abort();
                err.abort();
                return Went::failing(format!("the reader's {} timed out after {}s", order.call.as_str(), wait / 1_000));
            }
        };
        // Ended: what it left behind in its group goes too, so its pipes close.
        let _ = child.finish(Duration::ZERO).await;
        let read = |task: tokio::task::JoinHandle<Vec<u8>>| async move {
            let abort = task.abort_handle();
            match tokio::time::timeout(Duration::from_secs(1), task).await {
                Ok(Ok(bytes)) => bytes,
                _ => {
                    abort.abort();
                    Vec::new()
                }
            }
        };
        let (out, err) = (read(out).await, read(err).await);
        if !status.success() {
            let code = status.code().map(|code| format!("exited with {code}")).unwrap_or_else(|| "was stopped by a signal".to_owned());
            // Redacted as it shows, what the end of the reading cut off of the
            // secret too; and once more as it is said ([`Runner::run`]).
            let cut = err.len() > ERROR_MOST;
            let said = decode_cut(&err[..err.len().min(ERROR_MOST)], false, cut);
            let said = if cut { crate::connections::cut_end_scrubbed(&said, redactor.needles(), &|text, _| redactor.redact(text)) } else { said };
            let said = crate::connections::shown_scrubbed(&said, &|text| redactor.redact(text));
            // Past a telemetry notice.
            let reason = match crate::connections::first_line(&said, "") {
                Some(line) => format!("the reader's {} {code}: {line}", order.call.as_str()),
                None => format!("the reader's {} {code}", order.call.as_str()),
            };
            // Only its first meaningful lines, as for a CLI's probe: a long
            // stderr that mentions a sign-in somewhere is not a sign-in.
            let outcome = if crate::connections::signs_in(&crate::connections::said_first(&said, "")) { ConnectionCheckOutcome::SignIn } else { ConnectionCheckOutcome::Failing };
            return Went::not(outcome, reason);
        }
        match order.call {
            ReaderCall::Health => Went::ok(Vec::new(), None),
            _ => match read_of(&out, redactor) {
                Ok((records, position)) => Went::ok(records, position),
                Err(why) => Went::broken(why),
            },
        }
    }

    /// The bare environment a reader is given.
    fn env(&self, order: &ReaderRunOrder, dir: &Path) -> Vec<(OsString, OsString)> {
        let mut env: Vec<(OsString, OsString)> = vec![("PATH".into(), self.path.clone()), ("HOME".into(), self.home.clone().into_os_string()), ("TMPDIR".into(), dir.as_os_str().to_owned())];
        for name in KEPT_ENV {
            if let Some(value) = std::env::var_os(name) {
                env.push((name.into(), value));
            }
        }
        env.push((ENV_CALL.into(), order.call.as_str().into()));
        env.push((ENV_CONNECTION.into(), order.connection.as_str().into()));
        if order.call == ReaderCall::Read {
            env.push((ENV_WHAT.into(), order.what.clone().into()));
            if let Some(position) = &order.position {
                env.push((ENV_POSITION.into(), position.clone().into()));
            }
        }
        if let Some(secret) = &order.secret {
            env.push((ENV_SECRET.into(), secret.clone().into()));
        }
        env
    }
}

/// Reads up to `most` bytes, and the rest to nowhere, so the reader is
/// never stuck writing.
async fn bounded<R: AsyncRead + Unpin>(mut from: R, most: usize) -> Vec<u8> {
    let mut kept = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        match from.read(&mut buf).await {
            Ok(0) | Err(_) => return kept,
            Ok(n) => {
                let room = most.saturating_sub(kept.len());
                kept.extend_from_slice(&buf[..n.min(room)]);
            }
        }
    }
}

/// What a `read` printed, as the records and position it promises: one
/// JSON object, at most [`READER_RECORDS_MAX`] records, each with an id of
/// its own (one line, at most [`READER_ID_MAX`] bytes); a position that is
/// a number or a line of text. Titles and texts are cut to their most, and
/// every secret scrubbed from them; an id or a position that holds a secret
/// is refused (never said).
pub fn read_of(out: &[u8], redactor: &Redactor) -> Result<(Vec<ReaderRecord>, Option<String>), String> {
    if out.len() > READER_OUTPUT_MAX {
        return Err(format!("the reader printed more than {} MiB", READER_OUTPUT_MAX >> 20));
    }
    let said: Value = serde_json::from_slice(out).map_err(|err| format!("the reader's read did not print one JSON object: {err}"))?;
    let Value::Object(said) = said else {
        return Err("the reader's read did not print one JSON object".into());
    };
    let position = match said.get("position") {
        None | Some(Value::Null) => None,
        Some(Value::String(position)) => Some(position.clone()),
        Some(Value::Number(number)) => Some(number.to_string()),
        Some(_) => return Err("the reader's position is a number or a text".into()),
    };
    if let Some(position) = &position {
        if position.is_empty() || position.len() > READER_POSITION_MAX || position.chars().any(char::is_control) {
            return Err(format!("the reader's position is one line of at most {READER_POSITION_MAX} bytes"));
        }
        // A position is kept by the routine and said in reasons: one that
        // holds the credential (a next link with its token) is refused, and
        // never said.
        if redactor.redact(position) != *position {
            return Err("the reader's position holds its credential: a position never carries a secret".into());
        }
    }
    let listed = match said.get("records") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(records)) => records.clone(),
        Some(_) => return Err("the reader's records are a list".into()),
    };
    if listed.len() > READER_RECORDS_MAX {
        return Err(format!("the reader gave {} records: at most {READER_RECORDS_MAX} at a time", listed.len()));
    }
    let mut seen = std::collections::HashSet::new();
    let mut records = Vec::with_capacity(listed.len());
    for record in listed {
        let id = match record.get("id") {
            Some(Value::String(id)) => id.clone(),
            Some(Value::Number(number)) => number.to_string(),
            _ => return Err("each record the reader gives has an id".into()),
        };
        if id.trim().is_empty() || id.len() > READER_ID_MAX || id.chars().any(char::is_control) {
            return Err(format!("a record's id is one line of at most {READER_ID_MAX} bytes"));
        }
        // An id is kept with the item it is filed as and said in reasons:
        // one that holds the credential is refused, and never said.
        if redactor.redact(&id) != id {
            return Err("a record's id holds the reader's credential: an id never carries a secret".into());
        }
        if !seen.insert(id.clone()) {
            return Err(format!("the reader gave the record {} twice in one read", crate::connections::clean_scrubbed(&id, &|text| redactor.redact(text))));
        }
        let text_of = |key: &str, most: usize| -> String {
            match record.get(key) {
                Some(Value::String(text)) => truncate_utf8(&redactor.redact(text), most).0.to_owned(),
                _ => String::new(),
            }
        };
        records.push(ReaderRecord { id, title: text_of("title", READER_TITLE_MAX), text: text_of("text", READER_TEXT_MAX) });
    }
    Ok((records, position))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::ConnectionId;
    use sha2::{Digest, Sha256};

    /// A folder of the test's own, gone when it ends.
    struct Scratch(PathBuf);

    impl Scratch {
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn scratch() -> Scratch {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("pill-reader-{}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    fn runner(root: &Path) -> Runner {
        let path = std::env::var_os("PATH").unwrap_or_else(|| "/usr/bin:/bin".into());
        Runner { root: root.join(READERS_DIR), walls: DataWalls::of(root, None, root, &path), path, home: root.to_path_buf(), grace: Duration::from_millis(200) }
    }

    /// Whether this machine can hold a reader: one that cannot runs none
    /// (`a_machine_that_cannot_hold_a_reader_runs_none`).
    fn holds() -> bool {
        let holds = crate::data_walls::holds_readers();
        if !holds {
            eprintln!("this machine cannot hold a reader: it runs none, so nothing more is tried here");
        }
        holds
    }

    #[tokio::test]
    async fn a_machine_that_cannot_hold_a_reader_runs_none() {
        let (tmp, out) = (scratch(), scratch());
        let marker = out.path().join("ran");
        let frame = runner(tmp.path()).run(&order(ReaderCall::Health, &format!("#!/bin/sh\ntouch '{}'\n", marker.display()))).await;
        if crate::data_walls::holds_readers() {
            assert_eq!(frame.outcome, ConnectionCheckOutcome::Ok, "{:?}", frame.reason);
            assert!(marker.exists(), "it writes in the temporary folder");
        } else {
            assert_eq!(frame.outcome, ConnectionCheckOutcome::Broken);
            assert!(frame.reason.unwrap().contains("never run unconfined"));
            assert!(!marker.exists(), "nothing ran");
        }
    }

    fn sha(text: &str) -> String {
        Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
    }

    fn order(call: ReaderCall, content: &str) -> ReaderRunOrder {
        ReaderRunOrder {
            id: "r1".into(),
            connection: ConnectionId::parse("con_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap(),
            version: 1,
            call,
            content: content.into(),
            content_sha256: sha(content),
            position: None,
            what: String::new(),
            timeout_ms: 10_000,
            secret: None,
        }
    }

    fn runs_left(root: &Path) -> usize {
        std::fs::read_dir(root.join(READERS_DIR).join(RUNS_DIR)).map(|dir| dir.count()).unwrap_or(0)
    }

    #[tokio::test]
    async fn health_runs_by_its_interpreter_in_a_bare_environment_and_leaves_no_folder() {
        if !holds() {
            return;
        }
        let tmp = scratch();
        // The test's own environment has CARGO_MANIFEST_DIR when cargo runs
        // it: a reader is never given the node's variables.
        let script = "#!/bin/sh\n[ \"$1\" = health ] || exit 3\n[ \"$PILL_READER_CALL\" = health ] || exit 4\n[ -z \"$CARGO_MANIFEST_DIR\" ] || exit 5\n[ -d \"$TMPDIR\" ] || exit 6\n[ \"$PILL_READER_CONNECTION\" = con_01ARZ3NDEKTSV4RRFFQ69G5FAV ] || exit 7\n[ \"$PILL_READER_SECRET\" = tok-12345 ] || exit 8\n[ -z \"$PILL_READER_WHAT\" ] || exit 9\nexit 0\n";
        let mut health = order(ReaderCall::Health, script);
        health.secret = Some("tok-12345".into());
        let frame = runner(tmp.path()).run(&health).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Ok, "{:?}", frame.reason);
        assert_eq!(frame.id, "r1");
        assert_eq!(runs_left(tmp.path()), 0, "the run's folder is removed");
    }

    #[tokio::test]
    async fn a_read_gives_records_and_its_position_with_the_secret_scrubbed() {
        if !holds() {
            return;
        }
        let tmp = scratch();
        let script = "#!/bin/sh\n[ \"$PILL_READER_WHAT\" = inbox ] || exit 3\nprintf '{\"records\":[{\"id\":\"a\",\"title\":\"from %s\",\"text\":\"hi\"},{\"id\":7}],\"position\":\"%s-next\"}' \"$PILL_READER_SECRET\" \"$PILL_READER_POSITION\"\n";
        let mut read = order(ReaderCall::Read, script);
        read.what = "inbox".into();
        read.position = Some("0005".into());
        read.secret = Some("tok-12345".into());
        let frame = runner(tmp.path()).run(&read).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Ok, "{:?}", frame.reason);
        assert_eq!(frame.records.len(), 2);
        assert_eq!(frame.records[0].id, "a");
        assert_eq!(frame.records[0].title, "from [REDACTED]");
        assert_eq!(frame.records[1].id, "7", "a number's id is its text");
        assert_eq!(frame.position.as_deref(), Some("0005-next"));
        assert_eq!(runs_left(tmp.path()), 0);
    }

    #[tokio::test]
    async fn a_text_that_does_not_match_its_sha_is_never_run() {
        // The marker lies outside Pill's data, where a reader may write.
        let (tmp, out) = (scratch(), scratch());
        let marker = out.path().join("ran");
        let script = format!("#!/bin/sh\ntouch '{}'\n", marker.display());
        let mut health = order(ReaderCall::Health, &script);
        health.content_sha256 = sha("#!/bin/sh\nexit 0\n");
        let frame = runner(tmp.path()).run(&health).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Broken);
        assert!(frame.reason.unwrap().contains("SHA-256"));
        assert!(!marker.exists(), "nothing ran");
        assert_eq!(runs_left(tmp.path()), 0);
    }

    #[tokio::test]
    async fn no_hashbang_an_unknown_call_or_a_missing_interpreter_is_broken() {
        let tmp = scratch();
        let run = runner(tmp.path());
        let frame = run.run(&order(ReaderCall::Health, "echo hi\n")).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Broken);
        assert!(frame.reason.unwrap().contains("#!"));
        let frame = run.run(&order(ReaderCall::Unknown, "#!/bin/sh\nexit 0\n")).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Broken);
        let frame = run.run(&order(ReaderCall::Health, "#!/nowhere/at/all/sh\nexit 0\n")).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Broken);
        assert!(frame.reason.unwrap().contains("not installed"));
    }

    #[tokio::test]
    async fn a_failed_call_says_its_first_line_without_its_secret_and_sign_in_words_ask_for_one() {
        if !holds() {
            return;
        }
        let tmp = scratch();
        let mut health = order(ReaderCall::Health, "#!/bin/sh\necho \"token $PILL_READER_SECRET expired: please log in again\" >&2\nexit 1\n");
        health.secret = Some("tok-12345".into());
        let frame = runner(tmp.path()).run(&health).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::SignIn);
        let reason = frame.reason.unwrap();
        assert!(!reason.contains("tok-12345"), "{reason}");
        assert!(reason.contains("exited with 1"), "{reason}");
        let frame = runner(tmp.path()).run(&order(ReaderCall::Health, "#!/bin/sh\necho 'disk full' >&2\nexit 2\n")).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Failing);
        assert!(frame.reason.unwrap().contains("disk full"));
    }

    #[tokio::test]
    async fn a_failed_call_says_why_past_a_telemetry_notice_and_no_secret_an_escape_split() {
        if !holds() {
            return;
        }
        let tmp = scratch();
        let script = "#!/bin/sh\nprintf 'Acme collects anonymous telemetry.\\nLearn more: https://acme.example.com/telemetry\\n\\033[31mError:\\033[0m bad key tok-\\033[1m12345\\n' >&2\nexit 1\n";
        let mut health = order(ReaderCall::Health, script);
        health.secret = Some("tok-12345".into());
        let frame = runner(tmp.path()).run(&health).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Failing);
        assert_eq!(frame.reason.as_deref(), Some("the reader's health exited with 1: Error: bad key [REDACTED]"));
        // Nor one with a space in it, split where a screen was cleared.
        let mut health = order(ReaderCall::Health, "#!/bin/sh\nprintf 'bad horse\\033[2J battery given\\n' >&2\nexit 1\n");
        health.secret = Some("horse battery".into());
        let frame = runner(tmp.path()).run(&health).await;
        assert_eq!(frame.reason.as_deref(), Some("the reader's health exited with 1: bad [REDACTED] given"));
        // Nor the start of one the end of the reading cut off, split or not.
        // Nor where what is left ends as the secret starts (`sk-9f3s`).
        let cut = [("tok-12345", "tok-12345", 12), ("tok-12345", "tok-\\033[1m12345", 14), ("tok-12345", "tok-\\033[1m12345", 18), ("tok-12345", "tok\\342\\200\\216-12345", 13), ("sk-9f3s77", "sk-\\033[1m9f3s77", 19)];
        for (secret, said, kept) in cut {
            let script = format!("#!/bin/sh\nhead -c {} /dev/zero | tr '\\000' '\\n' >&2\nprintf 'bad key {said} given' >&2\nexit 1\n", ERROR_MOST - kept);
            let mut health = order(ReaderCall::Health, &script);
            health.secret = Some(secret.into());
            let reason = runner(tmp.path()).run(&health).await.reason.unwrap();
            assert_eq!(reason, "the reader's health exited with 1: bad key", "{said} {kept}");
        }
        // A notice alone is still said.
        let frame = runner(tmp.path()).run(&order(ReaderCall::Health, "#!/bin/sh\necho 'Acme collects anonymous telemetry.' >&2\nexit 1\n")).await;
        assert!(frame.reason.unwrap().ends_with(": Acme collects anonymous telemetry."));
    }

    #[tokio::test]
    async fn a_reader_past_its_time_is_ended_with_all_it_started() {
        if !holds() {
            return;
        }
        let (tmp, out) = (scratch(), scratch());
        let marker = out.path().join("late");
        let script = format!("#!/bin/sh\n(sleep 2; touch '{}') &\nsleep 30\n", marker.display());
        let mut read = order(ReaderCall::Read, &script);
        read.timeout_ms = 1;
        let started = std::time::Instant::now();
        let frame = runner(tmp.path()).run(&read).await;
        assert_eq!(frame.outcome, ConnectionCheckOutcome::Failing);
        assert!(frame.reason.unwrap().contains("timed out after 1s"));
        assert!(started.elapsed() < Duration::from_secs(8), "held to a second at least, and ended then");
        tokio::time::sleep(Duration::from_millis(2_500)).await;
        assert!(!marker.exists(), "what it started in the background was ended too");
        assert_eq!(runs_left(tmp.path()), 0);
    }

    #[test]
    fn a_read_must_print_what_it_promises() {
        let none = Redactor::default();
        assert_eq!(read_of(br#"{"records":[]}"#, &none).unwrap(), (Vec::new(), None));
        assert_eq!(read_of(br#"{"position":12}"#, &none).unwrap().1.as_deref(), Some("12"));
        for bad in [
            &b"not json"[..],
            br#"[1,2]"#,
            br#"{"records":{"id":"a"}}"#,
            br#"{"records":[{"title":"no id"}]}"#,
            br#"{"records":[{"id":""}]}"#,
            br#"{"records":[{"id":"a\nb"}]}"#,
            br#"{"records":[{"id":"a"},{"id":"a"}]}"#,
            br#"{"position":["x"]}"#,
            br#"{"position":""}"#,
        ] {
            assert!(read_of(bad, &none).is_err(), "{}", String::from_utf8_lossy(bad));
        }
        let many: Vec<Value> = (0..=READER_RECORDS_MAX).map(|i| serde_json::json!({ "id": i.to_string() })).collect();
        let many = serde_json::to_vec(&serde_json::json!({ "records": many })).unwrap();
        assert!(read_of(&many, &none).unwrap_err().contains("at most"));
        let long = serde_json::to_vec(&serde_json::json!({ "records": [{ "id": "x", "title": "t".repeat(READER_TITLE_MAX * 2), "text": "y".repeat(READER_TEXT_MAX * 2) }] })).unwrap();
        let (records, _) = read_of(&long, &none).unwrap();
        assert_eq!(records[0].title.len(), READER_TITLE_MAX);
        assert_eq!(records[0].text.len(), READER_TEXT_MAX);
        let flood = vec![b' '; READER_OUTPUT_MAX + 1];
        assert!(read_of(&flood, &none).unwrap_err().contains("MiB"));
    }

    #[test]
    fn an_id_or_a_position_holding_the_credential_is_refused_and_never_said() {
        let secret = "tok-5f1c9a7e2b4d8c03";
        let redactor = Redactor::new([secret]);
        let leaky_position = serde_json::to_vec(&serde_json::json!({ "records": [], "position": format!("https://api.example/next?access_token={secret}") })).unwrap();
        let why = read_of(&leaky_position, &redactor).unwrap_err();
        assert!(why.contains("position holds its credential"), "{why}");
        assert!(!why.contains(secret));
        let leaky_id = serde_json::to_vec(&serde_json::json!({ "records": [{ "id": format!("m-{secret}") }], "position": "1" })).unwrap();
        let why = read_of(&leaky_id, &redactor).unwrap_err();
        assert!(why.contains("id holds the reader's credential"), "{why}");
        assert!(!why.contains(secret));
        // Nor said where a mark hides it from that check.
        let split = secret.replace("9a", "9\u{200e}a");
        let twice = serde_json::to_vec(&serde_json::json!({ "records": [{ "id": split.clone() }, { "id": split }] })).unwrap();
        let why = read_of(&twice, &redactor).unwrap_err();
        assert_eq!(why, "the reader gave the record [REDACTED] twice in one read");
        // The same without the secret reads fine.
        let fine = serde_json::to_vec(&serde_json::json!({ "records": [{ "id": "m-1", "text": format!("said {secret}") }], "position": "1" })).unwrap();
        let (records, position) = read_of(&fine, &redactor).unwrap();
        assert_eq!(position.as_deref(), Some("1"));
        assert!(!records[0].text.contains(secret), "a text is scrubbed, not refused");
    }
}
