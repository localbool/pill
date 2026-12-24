//! What a shim and its clients say to each other: one JSON object a line,
//! over the shim's Unix socket.
//!
//! A client sends [`Request`]s (`{"op":"attach","from_seq":12}`); the shim
//! answers each with one [`Message`], and after an `attach` streams
//! [`Message::Event`]s (and a [`Message::Gap`] first when the ring dropped
//! some) for as long as the client stays.

use base64::Engine as _;
use serde::{Deserialize, Serialize};

/// What a client asks.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    /// Every retained event after `from_seq` (0: from the first), then
    /// every new one as it comes.
    Attach {
        #[serde(default)]
        from_seq: u64,
    },
    /// Bytes for the child's standard input (or its terminal).
    Write { data_b64: String },
    /// End the child's standard input (pipes only).
    CloseStdin,
    /// The terminal's size (PTY only).
    Resize { cols: u16, rows: u16 },
    /// A signal, to the child's process group.
    Signal { sig: i32 },
    Status,
    /// Stop streaming to this connection. The shim and its child go on.
    Detach,
    /// The child has exited and its end was read: the shim removes its
    /// socket and metadata and exits. Refused while the child runs.
    Release,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    /// Standard output, or everything a PTY child writes.
    Out,
    Err,
    /// The child ended: `code`, or the `signal` that ended it. Always the
    /// last event a shim makes.
    Exit,
}

/// One numbered event of the child's.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Event {
    /// From 1, one more for each event, never reused.
    pub seq: u64,
    pub kind: EventKind,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub data_b64: String,
    /// Unix milliseconds.
    pub at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signal: Option<i32>,
}

impl Event {
    pub fn data(&self) -> Vec<u8> {
        base64::engine::general_purpose::STANDARD.decode(&self.data_b64).unwrap_or_default()
    }
}

/// How the shim and its child stand.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Status {
    /// The child's process id.
    pub pid: i32,
    /// The shim's own.
    pub shim_pid: i32,
    pub running: bool,
    #[serde(default)]
    pub exit_code: Option<i32>,
    #[serde(default)]
    pub exit_signal: Option<i32>,
    /// The newest event's seq, 0 before the first.
    pub last_seq: u64,
    /// The oldest the ring still holds (`last_seq + 1` when it holds none).
    pub oldest_seq: u64,
    pub cmd: Vec<String>,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub pty: bool,
    pub started_at_ms: u64,
    /// Clients streaming now.
    #[serde(default)]
    pub attached: usize,
}

/// What the shim says.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Message {
    /// The answer to `attach`: replay starts after `from_seq`, and the ring
    /// held `oldest_seq..=last_seq` at that moment, so a client knows when
    /// its replay is complete.
    Attached { from_seq: u64, last_seq: u64, oldest_seq: u64 },
    Event(Event),
    /// Events `lost_from..=lost_to` were dropped by the ring before this
    /// client read them. Read from a later shim's stream
    /// ([`read_stream_line`]), it may also be one event (`lost_from ==
    /// lost_to`) this build cannot read: of a new kind, or of a known one
    /// in a shape it cannot take.
    Gap { lost_from: u64, lost_to: u64 },
    Status(Status),
    Ok,
    Error { error: String },
}

/// One line of an attached stream, as this build reads it. A shim of a
/// later release may say what this one does not know: a message of a new
/// `type`, or one of a known type in a shape it cannot take (an event of a
/// new `kind`, or a field this build needs changed). Such a line is never
/// taken for the end of the stream, so a node rolled back to an older
/// build while a newer shim it left still runs reads on to the child's
/// exit:
///
/// - the stream's own two core messages are taken by the fields they cannot
///   do without, whatever else changed: a `gap` with readable `lost_from`
///   and `lost_to` is that gap, and an `event` of kind `exit` with a
///   readable `seq` and `code` or `signal` is the child's exit (`at_ms` 0
///   when it does not read), so whoever waits for the exit is never left
///   waiting for a deadline;
/// - any other event is said as a gap of its one seq
///   (`Ok(Some(Message::Gap))`), so what the reader missed is never lost
///   unsaid;
/// - anything else (a message of a new `type`, a `gap` whose bounds do not
///   read) is passed over: `Ok(None)`.
///
/// Only a line that is no JSON object with a `type` at all is `Err`:
/// whatever wrote it does not speak this protocol.
pub fn read_stream_line(line: &str) -> Result<Option<Message>, String> {
    let err = match serde_json::from_str::<Message>(line) {
        Ok(message) => return Ok(Some(message)),
        Err(err) => err,
    };
    let value: serde_json::Value = serde_json::from_str(line).map_err(|_| format!("the shim said something unreadable: {err}"))?;
    let Some(kind) = value.get("type").and_then(serde_json::Value::as_str) else {
        return Err(format!("the shim said something unreadable: {err}"));
    };
    let u64_of = |name: &str| value.get(name).and_then(serde_json::Value::as_u64);
    let i32_of = |name: &str| value.get(name).and_then(serde_json::Value::as_i64).and_then(|n| i32::try_from(n).ok());
    match kind {
        "gap" => Ok(match (u64_of("lost_from"), u64_of("lost_to")) {
            (Some(lost_from), Some(lost_to)) if lost_from <= lost_to => Some(Message::Gap { lost_from, lost_to }),
            _ => None,
        }),
        "event" => {
            let Some(seq) = u64_of("seq") else { return Ok(None) };
            let (code, signal) = (i32_of("code"), i32_of("signal"));
            if value.get("kind").and_then(serde_json::Value::as_str) == Some("exit") && (code.is_some() || signal.is_some()) {
                let at_ms = u64_of("at_ms").unwrap_or(0);
                return Ok(Some(Message::Event(Event { seq, kind: EventKind::Exit, data_b64: String::new(), at_ms, code, signal })));
            }
            Ok(Some(Message::Gap { lost_from: seq, lost_to: seq }))
        }
        _ => Ok(None),
    }
}

/// The metadata a shim writes beside its socket (`<socket>.json`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Metadata {
    pub cmd: Vec<String>,
    pub started_at_ms: u64,
    /// The child's.
    pub pid: i32,
    pub shim_pid: i32,
    /// Whoever started it, in its own words (the node puts what the
    /// process is for).
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub pty: bool,
}

pub fn b64(data: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(data)
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// `<socket>.json`.
pub fn metadata_path(socket: &std::path::Path) -> std::path::PathBuf {
    let mut name = socket.as_os_str().to_owned();
    name.push(".json");
    std::path::PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_read_back() {
        let r: Request = serde_json::from_str(r#"{"op":"attach","from_seq":4}"#).unwrap();
        assert_eq!(r, Request::Attach { from_seq: 4 });
        let r: Request = serde_json::from_str(r#"{"op":"attach"}"#).unwrap();
        assert_eq!(r, Request::Attach { from_seq: 0 });
        let m = Message::Event(Event { seq: 3, kind: EventKind::Out, data_b64: b64(b"hi"), at_ms: 9, code: None, signal: None });
        let text = serde_json::to_string(&m).unwrap();
        assert_eq!(text, r#"{"type":"event","seq":3,"kind":"out","data_b64":"aGk=","at_ms":9}"#);
        assert_eq!(serde_json::from_str::<Message>(&text).unwrap(), m);
        let gap = serde_json::to_string(&Message::Gap { lost_from: 1, lost_to: 5 }).unwrap();
        assert_eq!(gap, r#"{"type":"gap","lost_from":1,"lost_to":5}"#);
    }

    #[test]
    fn a_later_shims_stream_lines_are_read_or_passed_over() {
        // What this build knows, with a field a later one adds.
        let read = read_stream_line(r#"{"type":"event","seq":9,"kind":"out","data_b64":"aGk=","at_ms":1,"lane":"x"}"#).unwrap();
        assert!(matches!(read, Some(Message::Event(Event { seq: 9, .. }))), "{read:?}");
        // A message of a type it does not know: passed over.
        assert_eq!(read_stream_line(r#"{"type":"resync","from_seq":3}"#), Ok(None));
        // A known type in a shape it cannot take: passed over too.
        assert_eq!(read_stream_line(r#"{"type":"gap","lost_from":"one"}"#), Ok(None));
        // An event of a kind it does not know: said as a gap of its seq.
        assert_eq!(read_stream_line(r#"{"type":"event","seq":12,"kind":"resize","at_ms":1}"#), Ok(Some(Message::Gap { lost_from: 12, lost_to: 12 })));
        // Not the protocol at all.
        assert!(read_stream_line("hello").is_err());
        assert!(read_stream_line("[1,2]").is_err());
        assert!(read_stream_line(r#"{"op":"attach"}"#).is_err());
    }

    /// A later shim changes the shape of a core message (Review #33658 m1):
    /// its gap and its child's exit are still taken by the fields they
    /// cannot do without, never passed over unsaid nor turned into a gap
    /// that leaves an installer's wait hanging to its deadline.
    #[test]
    fn a_later_shims_gap_and_exit_of_another_shape_are_still_taken() {
        // A gap with its bounds readable and a field this build does not know: serde passes over the extra
        // field, so this reads as before (strict parsing takes it); the fallback is for a shape strict parsing
        // refuses, such as a bound that changed type, which is passed over below.
        assert_eq!(read_stream_line(r#"{"type":"gap","lost_from":3,"lost_to":7,"reason":{"ring":1}}"#), Ok(Some(Message::Gap { lost_from: 3, lost_to: 7 })));
        assert_eq!(read_stream_line(r#"{"type":"gap","lost_from":3,"lost_to":"7"}"#), Ok(None), "a bound that does not read: passed over");
        // An exit whose `at_ms` became a string, and one with no `at_ms`.
        let exit = |seq: u64, code: Option<i32>, signal: Option<i32>, at_ms: u64| -> Result<Option<Message>, String> { Ok(Some(Message::Event(Event { seq, kind: EventKind::Exit, data_b64: String::new(), at_ms, code, signal }))) };
        assert_eq!(read_stream_line(r#"{"type":"event","seq":9,"kind":"exit","code":0,"at_ms":"2026-12-20T11:00:00Z"}"#), exit(9, Some(0), None, 0));
        assert_eq!(read_stream_line(r#"{"type":"event","seq":10,"kind":"exit","signal":9,"data_b64":7}"#), exit(10, None, Some(9), 0));
        assert_eq!(read_stream_line(r#"{"type":"event","seq":11,"kind":"exit","code":3,"at_ms":12,"usage":{"cpu_ms":4}}"#), exit(11, Some(3), None, 12), "an additive field reads as before");
        // An exit that says neither how it ended: a gap of its seq.
        assert_eq!(read_stream_line(r#"{"type":"event","seq":12,"kind":"exit","at_ms":"x"}"#), Ok(Some(Message::Gap { lost_from: 12, lost_to: 12 })));
        // Any other event this build cannot read: a gap of its seq, as before.
        assert_eq!(read_stream_line(r#"{"type":"event","seq":13,"kind":"out","data_b64":1,"at_ms":1}"#), Ok(Some(Message::Gap { lost_from: 13, lost_to: 13 })));
        // An unknown type stays passed over.
        assert_eq!(read_stream_line(r#"{"type":"exit","seq":14,"code":0}"#), Ok(None));
    }
}
