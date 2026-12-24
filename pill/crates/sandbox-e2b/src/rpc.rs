//! ConnectRPC's streaming envelope as envd speaks it (JSON codec):
//! `[u8 flags][u32 big-endian length][payload]`. A message frame has
//! `flags == 0`; the last frame of a stream has [`END_STREAM`] set and holds
//! `{}` or `{"error": {"code", "message"}}`. Nothing here asks for
//! compression, so a compressed frame is refused, as is one longer than
//! the reader's limit, before its bytes are kept.

use base64::Engine;
use pill_sandbox_sdk::http::{ApiError, Provider};
use serde_json::{json, Value};

/// A frame whose payload is compressed (never asked for here).
pub const COMPRESSED: u8 = 0x01;
/// The stream's last frame: its end, or its error.
pub const END_STREAM: u8 = 0x02;
/// The envelope's head: flags and length.
pub const HEAD: usize = 5;

/// `payload` in one envelope.
pub fn envelope(flags: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEAD + payload.len());
    out.push(flags);
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(payload);
    out
}

/// One frame read off a stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub flags: u8,
    pub payload: Vec<u8>,
}

impl Frame {
    pub fn is_end(&self) -> bool {
        self.flags & END_STREAM != 0
    }
}

/// Why a stream's bytes are not frames.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameError {
    /// A frame says it is longer than the reader takes.
    Oversized { said: usize, most: usize },
    /// A frame is compressed.
    Compressed,
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FrameError::Oversized { said, most } => write!(f, "a frame of {said} bytes is past the {most} this plugin reads"),
            FrameError::Compressed => f.write_str("a frame came compressed, which was never asked for"),
        }
    }
}

/// Frames taken off the front of a stream's bytes as they arrive: whole
/// ones given, a part kept until the rest arrives.
#[derive(Debug, Clone)]
pub struct Deframer {
    buf: Vec<u8>,
    most: usize,
}

impl Deframer {
    /// A reader of frames of at most `most` bytes each.
    pub fn with_limit(most: usize) -> Deframer {
        Deframer { buf: Vec::new(), most }
    }

    pub fn push(&mut self, bytes: &[u8]) {
        self.buf.extend_from_slice(bytes);
    }

    /// The next whole frame, if one has arrived. A head that says too much
    /// is refused at once, before its payload is waited for or kept.
    pub fn next_frame(&mut self) -> Result<Option<Frame>, FrameError> {
        if self.buf.len() < HEAD {
            return Ok(None);
        }
        let flags = self.buf[0];
        let len = u32::from_be_bytes([self.buf[1], self.buf[2], self.buf[3], self.buf[4]]) as usize;
        if len > self.most {
            return Err(FrameError::Oversized { said: len, most: self.most });
        }
        if flags & COMPRESSED != 0 {
            return Err(FrameError::Compressed);
        }
        if self.buf.len() < HEAD + len {
            return Ok(None);
        }
        let payload = self.buf[HEAD..HEAD + len].to_vec();
        self.buf.drain(..HEAD + len);
        Ok(Some(Frame { flags, payload }))
    }

    /// Bytes of a frame not whole yet: at the stream's end, it was cut.
    pub fn pending(&self) -> usize {
        self.buf.len()
    }
}

/// How a process in the sandbox ended (`ProcessEvent.EndEvent`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct End {
    pub exit_code: i64,
    pub exited: bool,
    /// Go's `ProcessState`: `exit status 1`, `signal: killed`.
    pub status: String,
    pub error: Option<String>,
}

/// One `process.Process/Start` event (`StartResponse.event`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Start { pid: u32 },
    Stdout(Vec<u8>),
    Stderr(Vec<u8>),
    End(End),
    /// Keep-alives, a terminal's output, and events this plugin does not know.
    Other,
}

/// A message frame's event. Proto3 JSON leaves out what is zero: an `end`
/// with no `exitCode` exited 0.
pub fn event(payload: &[u8]) -> Result<Event, String> {
    let v: Value = serde_json::from_slice(payload).map_err(|_| "an event that is not JSON".to_owned())?;
    let Some(event) = v.get("event").filter(|e| e.is_object()) else {
        return Err("a message with no event".into());
    };
    if let Some(start) = event.get("start") {
        let pid = start.get("pid").and_then(Value::as_u64).unwrap_or(0);
        return Ok(Event::Start { pid: u32::try_from(pid).map_err(|_| "a pid past 32 bits".to_owned())? });
    }
    if let Some(data) = event.get("data") {
        let bytes = |key: &str| -> Result<Option<Vec<u8>>, String> {
            match data.get(key).and_then(Value::as_str) {
                Some(b64) => base64::engine::general_purpose::STANDARD.decode(b64).map(Some).map_err(|_| format!("{key} that is not base64")),
                None => Ok(None),
            }
        };
        if let Some(out) = bytes("stdout")? {
            return Ok(Event::Stdout(out));
        }
        if let Some(err) = bytes("stderr")? {
            return Ok(Event::Stderr(err));
        }
        return Ok(Event::Other);
    }
    if let Some(end) = event.get("end") {
        let exit_code = match end.get("exitCode") {
            None | Some(Value::Null) => 0,
            Some(n) => n.as_i64().or_else(|| n.as_str().and_then(|s| s.parse().ok())).ok_or_else(|| "an exit code that is not a number".to_owned())?,
        };
        let text = |key: &str| end.get(key).and_then(Value::as_str).map(str::to_owned);
        return Ok(Event::End(End { exit_code, exited: end.get("exited").and_then(Value::as_bool).unwrap_or(false), status: text("status").unwrap_or_default(), error: text("error") }));
    }
    Ok(Event::Other)
}

/// A Connect error: its code (`not_found`, `unauthenticated`) and message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcError {
    pub code: String,
    pub message: String,
}

/// The last frame's word: `Ok` for a stream that ended well.
pub fn end_of_stream(payload: &[u8]) -> Result<(), RpcError> {
    let v: Value = serde_json::from_slice(payload).unwrap_or(Value::Null);
    match v.get("error").filter(|e| e.is_object()) {
        None => Ok(()),
        Some(err) => Err(RpcError {
            code: err.get("code").and_then(Value::as_str).unwrap_or("unknown").to_owned(),
            // Whole: it is cut only once its secrets are hidden (`into_api`).
            message: err.get("message").and_then(Value::as_str).unwrap_or("").to_owned(),
        }),
    }
}

/// The HTTP status a Connect (or gRPC) code stands for, as the Connect
/// protocol maps them, so the SDK tells it as the spec's code.
pub fn rpc_status(code: &str) -> u16 {
    match code {
        "canceled" | "cancelled" => 408,
        "invalid_argument" | "failed_precondition" | "out_of_range" => 400,
        "deadline_exceeded" => 504,
        "not_found" => 404,
        "already_exists" | "aborted" => 409,
        "permission_denied" => 403,
        "resource_exhausted" => 429,
        "unimplemented" => 501,
        "unavailable" => 503,
        "unauthenticated" => 401,
        _ => 500,
    }
}

impl RpcError {
    /// The SDK's error, `secrets` hidden in its code and message before
    /// either is cut to 500 characters.
    pub fn into_api(self, provider: &'static Provider, secrets: &[&str]) -> ApiError {
        let shown = |text: &str| pill_sandbox_sdk::redact_secrets(text, secrets).chars().take(500).collect::<String>();
        ApiError::Status { provider, status: rpc_status(&self.code), code: shown(&self.code), message: shown(&self.message), body: Value::Null }
    }
}

/// `process.Process/Start`'s request: `cmd` with `args`, and whether its
/// stdin stays open for `SendInput`.
pub fn start_request(cmd: &str, args: &[&str], stdin: bool) -> Value {
    json!({ "process": { "cmd": cmd, "args": args }, "stdin": stdin })
}

/// A signal's number for Go's `signal: <name>` (`ProcessState.String`).
pub fn signal_number(status: &str) -> Option<i64> {
    let name = status.trim().strip_prefix("signal: ")?.trim_end_matches(" (core dumped)");
    let n = match name {
        "hangup" => 1,
        "interrupt" => 2,
        "quit" => 3,
        "illegal instruction" => 4,
        "trace/breakpoint trap" => 5,
        "aborted" => 6,
        "bus error" => 7,
        "floating point exception" => 8,
        "killed" => 9,
        "user defined signal 1" => 10,
        "segmentation fault" => 11,
        "user defined signal 2" => 12,
        "broken pipe" => 13,
        "alarm clock" => 14,
        "terminated" => 15,
        _ => return None,
    };
    Some(n)
}

/// The exit code a process's end passes on as: its own when it exited, a
/// signal as 128 + its number. One that says it did not exit and gives a
/// reason (`error`, `status`) is never 0; an end with nothing in it is 0,
/// since proto3 JSON leaves out a zero exit code and a false `exited` alike.
pub fn exit_of(end: &End) -> i32 {
    if let Some(signal) = signal_number(&end.status) {
        return pill_sandbox_sdk::exit_code(-signal);
    }
    match pill_sandbox_sdk::exit_code(end.exit_code) {
        0 if !end.exited && (end.error.is_some() || !end.status.is_empty()) => 1,
        code => code,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b64(s: &str) -> String {
        base64::engine::general_purpose::STANDARD.encode(s)
    }

    #[test]
    fn an_envelope_is_flags_then_a_big_endian_length() {
        assert_eq!(envelope(0, b"{}"), vec![0, 0, 0, 0, 2, b'{', b'}']);
        assert_eq!(envelope(END_STREAM, b""), vec![2, 0, 0, 0, 0]);
        let long = vec![b'x'; 0x01_02_03];
        let framed = envelope(0, &long);
        assert_eq!(&framed[..HEAD], &[0, 0, 0x01, 0x02, 0x03]);
        assert_eq!(framed.len(), HEAD + long.len());
    }

    #[test]
    fn frames_are_taken_whole_as_their_bytes_arrive() {
        let mut stream = envelope(0, br#"{"event":{"start":{"pid":7}}}"#);
        stream.extend(envelope(END_STREAM, b"{}"));
        // One byte at a time: nothing until a frame is whole.
        let mut d = Deframer::with_limit(1024);
        let mut got = Vec::new();
        for b in &stream {
            d.push(&[*b]);
            while let Some(frame) = d.next_frame().unwrap() {
                got.push(frame);
            }
        }
        assert_eq!(got.len(), 2);
        assert_eq!(event(&got[0].payload).unwrap(), Event::Start { pid: 7 });
        assert!(!got[0].is_end() && got[1].is_end());
        assert_eq!(d.pending(), 0);
        // Cut short: a part stays pending, never a frame.
        let mut cut = Deframer::with_limit(1024);
        cut.push(&stream[..stream.len() - 1]);
        assert!(cut.next_frame().unwrap().is_some());
        assert_eq!(cut.next_frame().unwrap(), None);
        // The last frame (`{}` in its envelope, 7 bytes) less its last byte.
        assert_eq!(cut.pending(), envelope(END_STREAM, b"{}").len() - 1);
    }

    #[test]
    fn an_oversized_or_compressed_frame_is_refused_before_it_is_kept() {
        let mut d = Deframer::with_limit(16);
        // Its head alone says 4 GiB: refused without waiting for a byte of it.
        d.push(&[0, 0xFF, 0xFF, 0xFF, 0xFF]);
        assert_eq!(d.next_frame(), Err(FrameError::Oversized { said: u32::MAX as usize, most: 16 }));
        let mut d = Deframer::with_limit(16);
        d.push(&envelope(COMPRESSED, b"zz"));
        assert_eq!(d.next_frame(), Err(FrameError::Compressed));
        // Exactly the limit is taken.
        let mut d = Deframer::with_limit(3);
        d.push(&envelope(0, b"abc"));
        assert_eq!(d.next_frame().unwrap().unwrap().payload, b"abc");
    }

    #[test]
    fn events_are_read_as_proto3_json() {
        let data = format!(r#"{{"event":{{"data":{{"stdout":"{}"}}}}}}"#, b64("out\n"));
        assert_eq!(event(data.as_bytes()).unwrap(), Event::Stdout(b"out\n".to_vec()));
        let data = format!(r#"{{"event":{{"data":{{"stderr":"{}"}}}}}}"#, b64("err"));
        assert_eq!(event(data.as_bytes()).unwrap(), Event::Stderr(b"err".to_vec()));
        // Zero left out: exited 0.
        assert_eq!(event(br#"{"event":{"end":{"exited":true,"status":"exit status 0"}}}"#).unwrap(), Event::End(End { exit_code: 0, exited: true, status: "exit status 0".into(), error: None }));
        let killed = event(br#"{"event":{"end":{"exitCode":-1,"status":"signal: killed"}}}"#).unwrap();
        let Event::End(end) = killed else { panic!() };
        assert_eq!(exit_of(&end), 137);
        assert_eq!(event(br#"{"event":{"keepalive":{}}}"#).unwrap(), Event::Other);
        assert_eq!(event(br#"{"event":{"data":{"pty":"AA=="}}}"#).unwrap(), Event::Other);
        for bad in [&b"nope"[..], br#"{"x":1}"#, br#"{"event":{"data":{"stdout":"***"}}}"#, br#"{"event":{"start":{"pid":99999999999}}}"#, br#"{"event":{"end":{"exitCode":"x"}}}"#] {
            assert!(event(bad).is_err(), "{}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn exits_and_signals_pass_on_as_a_shell_says_them() {
        let end = |code: i64, exited: bool, status: &str| End { exit_code: code, exited, status: status.into(), error: None };
        assert_eq!(exit_of(&end(0, true, "exit status 0")), 0);
        assert_eq!(exit_of(&end(3, true, "exit status 3")), 3);
        assert_eq!(exit_of(&end(-1, false, "signal: terminated")), 143);
        assert_eq!(exit_of(&end(-1, false, "signal: segmentation fault (core dumped)")), 139);
        assert_eq!(exit_of(&end(-1, false, "signal: mystery")), 129);
        // Never a success for a process that did not exit.
        assert_eq!(exit_of(&End { exit_code: 0, exited: false, status: String::new(), error: Some("lost".into()) }), 1);
        // An empty `end {}`: proto3 JSON's zero exit.
        assert_eq!(exit_of(&End::default()), 0);
        assert_eq!(signal_number("exit status 9"), None);
    }

    #[test]
    fn end_of_stream_errors_map_to_the_spec_s_codes() {
        assert_eq!(end_of_stream(b"{}"), Ok(()));
        assert_eq!(end_of_stream(b""), Ok(()));
        let err = end_of_stream(br#"{"error":{"code":"unauthenticated","message":"bad token"}}"#).unwrap_err();
        assert_eq!(err, RpcError { code: "unauthenticated".into(), message: "bad token".into() });
        static P: Provider = Provider { name: "envd", passed_on: &[], v12_codes: true };
        let fail: pill_sandbox_sdk::Fail = err.into_api(&P, &[]).into();
        assert_eq!(fail.code, "unauthorized");
        // A secret straddling the 500th character is hidden whole, then cut.
        let long = format!(r#"{{"error":{{"code":"internal","message":"{}tok_s3cr3t_value"}}}}"#, "x".repeat(495));
        let ApiError::Status { message, .. } = end_of_stream(long.as_bytes()).unwrap_err().into_api(&P, &["tok_s3cr3t_value"]) else { panic!() };
        assert!(!message.contains("tok_s") && message.starts_with(&"x".repeat(495)), "{message}");
        assert_eq!(message.chars().count(), 500);
        for (code, status) in [("not_found", 404), ("resource_exhausted", 429), ("permission_denied", 403), ("deadline_exceeded", 504), ("unavailable", 503), ("internal", 500), ("weird", 500)] {
            assert_eq!(rpc_status(code), status, "{code}");
        }
    }

    #[test]
    fn a_start_request_says_whether_stdin_stays_open() {
        assert_eq!(start_request("/bin/sh", &["-c", "echo hi"], false), json!({ "process": { "cmd": "/bin/sh", "args": ["-c", "echo hi"] }, "stdin": false }));
        assert_eq!(start_request("/bin/sh", &["-c", "cat"], true)["stdin"], true);
    }
}
