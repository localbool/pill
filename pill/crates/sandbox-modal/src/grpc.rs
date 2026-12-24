//! gRPC over HTTP/2, one call at a time: rustls with `ring` (never the
//! system's OpenSSL) through hyper, on a single-threaded runtime. No
//! `tonic`, no `protoc`: a call is a length-prefixed `prost` message out,
//! and its messages and `grpc-status` back.
//!
//! What this file knows of gRPC (`PROTOCOL-HTTP2.md`): a request is a
//! `POST /<service>/<method>` with `content-type: application/grpc` and
//! `te: trailers`; each message is framed `[0][u32 BE length][bytes]` (`1`
//! for a compressed one, never sent and refused when received); the
//! outcome is `grpc-status` (and `grpc-message`, percent-encoded) in the
//! trailers, or in the headers of an answer with no body.

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper::{Request, Uri};
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use pill_sandbox_sdk::fail::codes;
use pill_sandbox_sdk::{redact_secrets, Fail};
use std::rc::Rc;
use std::time::Duration;

/// The most of an answer read: a sandbox's synced work arrives in one.
pub const ANSWER_MOST: usize = 96 * 1024 * 1024;
/// The most of an error's message kept.
const MESSAGE_MOST: usize = 500;

/// gRPC's status codes, by number.
pub mod code {
    pub const OK: i32 = 0;
    pub const CANCELLED: i32 = 1;
    pub const UNKNOWN: i32 = 2;
    pub const INVALID_ARGUMENT: i32 = 3;
    pub const DEADLINE_EXCEEDED: i32 = 4;
    pub const NOT_FOUND: i32 = 5;
    pub const ALREADY_EXISTS: i32 = 6;
    pub const PERMISSION_DENIED: i32 = 7;
    pub const RESOURCE_EXHAUSTED: i32 = 8;
    pub const FAILED_PRECONDITION: i32 = 9;
    pub const ABORTED: i32 = 10;
    pub const OUT_OF_RANGE: i32 = 11;
    pub const UNIMPLEMENTED: i32 = 12;
    pub const INTERNAL: i32 = 13;
    pub const UNAVAILABLE: i32 = 14;
    pub const DATA_LOSS: i32 = 15;
    pub const UNAUTHENTICATED: i32 = 16;
}

/// A status code's name as gRPC spells it.
pub fn code_name(c: i32) -> &'static str {
    match c {
        code::OK => "OK",
        code::CANCELLED => "CANCELLED",
        code::INVALID_ARGUMENT => "INVALID_ARGUMENT",
        code::DEADLINE_EXCEEDED => "DEADLINE_EXCEEDED",
        code::NOT_FOUND => "NOT_FOUND",
        code::ALREADY_EXISTS => "ALREADY_EXISTS",
        code::PERMISSION_DENIED => "PERMISSION_DENIED",
        code::RESOURCE_EXHAUSTED => "RESOURCE_EXHAUSTED",
        code::FAILED_PRECONDITION => "FAILED_PRECONDITION",
        code::ABORTED => "ABORTED",
        code::OUT_OF_RANGE => "OUT_OF_RANGE",
        code::UNIMPLEMENTED => "UNIMPLEMENTED",
        code::INTERNAL => "INTERNAL",
        code::UNAVAILABLE => "UNAVAILABLE",
        code::DATA_LOSS => "DATA_LOSS",
        code::UNAUTHENTICATED => "UNAUTHENTICATED",
        _ => "UNKNOWN",
    }
}

/// The status an HTTP answer with no `grpc-status` stands for (gRPC's
/// `http-grpc-status-mapping.md`): a proxy's refusal, not the service's.
pub fn code_of_http(status: u16) -> i32 {
    match status {
        400 => code::INTERNAL,
        401 => code::UNAUTHENTICATED,
        403 => code::PERMISSION_DENIED,
        404 => code::UNIMPLEMENTED,
        429 | 502 | 503 | 504 => code::UNAVAILABLE,
        _ => code::UNKNOWN,
    }
}

/// What a call did not get.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GrpcError {
    /// The service answered with a status that is not `OK`. Its message is
    /// hidden of every secret the channel knows, then cut.
    Status { code: i32, message: String },
    /// It could not be asked, did not answer in time, or not in gRPC.
    Network { why: String },
    /// It answered `OK` with messages that are not what was asked.
    Garbled { why: String },
}

impl GrpcError {
    pub fn code(&self) -> Option<i32> {
        match self {
            GrpcError::Status { code, .. } => Some(*code),
            _ => None,
        }
    }

    pub fn is_not_found(&self) -> bool {
        self.code() == Some(code::NOT_FOUND)
    }

    /// One that may be asked again safely if the call is idempotent: no
    /// answer, or the service unavailable for a moment.
    pub fn is_transient(&self) -> bool {
        matches!(self, GrpcError::Network { .. }) || self.code() == Some(code::UNAVAILABLE)
    }
}

impl std::fmt::Display for GrpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GrpcError::Status { code, message } if message.is_empty() => write!(f, "Modal answered {}", code_name(*code)),
            GrpcError::Status { code, message } => write!(f, "Modal answered {}: {message}", code_name(*code)),
            GrpcError::Network { why } => write!(f, "Modal could not be reached: {why}"),
            GrpcError::Garbled { why } => write!(f, "Modal's answer could not be read: {why}"),
        }
    }
}

/// Whether a refusal's words say the account cannot pay: Modal says a
/// spend limit or a billing hold as `FAILED_PRECONDITION` or
/// `RESOURCE_EXHAUSTED` with a message naming it.
///
/// Single words match whole words alone ("card", not "discard" or
/// "cardinality"; "credit", not "credentials"); phrases match as phrases.
fn says_payment(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    let words: Vec<&str> = m.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let word = |w: &str| words.contains(&w);
    ["payment", "payments", "billing", "credit", "credits", "card", "cards"].iter().any(|w| word(w)) || ["spend limit", "insufficient funds"].iter().any(|p| m.contains(p))
}

/// A refusal as the spec says it: a key refused is `unauthorized`, a thing
/// not there `not_found`, too many asks `rate_limited`, an account that
/// cannot pay `payment_required`; every other status by its own name.
impl From<GrpcError> for Fail {
    fn from(err: GrpcError) -> Fail {
        let said = err.to_string();
        let code = match &err {
            GrpcError::Network { .. } => codes::NETWORK.to_owned(),
            GrpcError::Garbled { .. } => codes::BAD_ANSWER.to_owned(),
            GrpcError::Status { code, message } => match *code {
                code::UNAUTHENTICATED | code::PERMISSION_DENIED => codes::UNAUTHORIZED.to_owned(),
                code::NOT_FOUND => codes::NOT_FOUND.to_owned(),
                code::FAILED_PRECONDITION | code::RESOURCE_EXHAUSTED if says_payment(message) => codes::PAYMENT_REQUIRED.to_owned(),
                code::RESOURCE_EXHAUSTED => codes::RATE_LIMITED.to_owned(),
                code::DEADLINE_EXCEEDED => codes::TIMEOUT.to_owned(),
                // Never `internal`: that is the plugin's own failure.
                code::INTERNAL => "provider_internal".to_owned(),
                other => code_name(other).to_ascii_lowercase(),
            },
        };
        Fail::new(1, &code, said)
    }
}

type Connector = hyper_rustls::HttpsConnector<hyper_util::client::legacy::connect::HttpConnector>;

/// The runtime and the HTTP/2 client every channel of one run shares.
pub struct Transport {
    runtime: tokio::runtime::Runtime,
    client: Client<Connector, Full<Bytes>>,
}

impl Transport {
    pub fn new() -> Result<Transport, String> {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|err| format!("could not start: {err}"))?;
        // HTTP/2 alone: over TLS by ALPN `h2`; to a loopback stand-in in
        // the clear (`http://127.0.0.1`), by prior knowledge.
        let connector = hyper_rustls::HttpsConnectorBuilder::new().with_tls_config(pill_sandbox_sdk::http::tls()?).https_or_http().enable_http2().build();
        let client = {
            let _inside = runtime.enter();
            Client::builder(TokioExecutor::new()).http2_only(true).build(connector)
        };
        Ok(Transport { runtime, client })
    }

    pub fn block_on<F: std::future::Future>(&self, f: F) -> F::Output {
        self.runtime.block_on(f)
    }
}

/// One gRPC service's address and the metadata every call to it carries.
/// Its `Debug` shows no metadata value.
#[derive(Clone)]
pub struct Channel {
    transport: Rc<Transport>,
    base: String,
    metadata: Vec<(String, String)>,
    /// Hidden from every error before it is cut: the keys this channel
    /// sends in its metadata.
    secrets: Vec<String>,
}

impl std::fmt::Debug for Channel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<&str> = self.metadata.iter().map(|(k, _)| k.as_str()).collect();
        f.debug_struct("Channel").field("base", &self.base).field("metadata", &names).finish()
    }
}

impl Channel {
    /// A channel to `base` (`https://api.modal.com`); plain `http://` only
    /// to a loopback address ([`pill_sandbox_sdk::http::check_base`]).
    pub fn new(transport: Rc<Transport>, base: &str, metadata: Vec<(String, String)>, secrets: Vec<String>) -> Result<Channel, String> {
        pill_sandbox_sdk::http::check_base(base)?;
        Ok(Channel { transport, base: base.trim_end_matches('/').to_owned(), metadata, secrets })
    }

    pub fn transport(&self) -> &Rc<Transport> {
        &self.transport
    }

    /// One unary call: its one answer, decoded.
    pub fn unary<Req: prost::Message, Res: prost::Message + Default>(&self, service: &str, method: &str, req: &Req, within: Duration) -> Result<Res, GrpcError> {
        self.transport.block_on(self.unary_async(service, method, req, within))
    }

    pub async fn unary_async<Req: prost::Message, Res: prost::Message + Default>(&self, service: &str, method: &str, req: &Req, within: Duration) -> Result<Res, GrpcError> {
        let messages = self.call_async(service, method, req, within).await?;
        match messages.as_slice() {
            [one] => decode(one),
            other => Err(GrpcError::Garbled { why: format!("{method} answered {} messages, not one", other.len()) }),
        }
    }

    /// A call whose answer is a stream, read to its end: every message.
    pub fn streamed<Req: prost::Message, Res: prost::Message + Default>(&self, service: &str, method: &str, req: &Req, within: Duration) -> Result<Vec<Res>, GrpcError> {
        self.transport.block_on(self.streamed_async(service, method, req, within))
    }

    pub async fn streamed_async<Req: prost::Message, Res: prost::Message + Default>(&self, service: &str, method: &str, req: &Req, within: Duration) -> Result<Vec<Res>, GrpcError> {
        self.call_async(service, method, req, within).await?.iter().map(|m| decode(m)).collect()
    }

    /// One call: the messages answered, still encoded.
    async fn call_async<Req: prost::Message>(&self, service: &str, method: &str, req: &Req, within: Duration) -> Result<Vec<Bytes>, GrpcError> {
        let network = |why: String| GrpcError::Network { why };
        let uri: Uri = format!("{}/{service}/{method}", self.base).parse().map_err(|err| network(format!("not an address: {err}")))?;
        let mut builder = Request::builder()
            .method(hyper::Method::POST)
            .uri(uri)
            .header("content-type", "application/grpc")
            .header("te", "trailers")
            .header("grpc-timeout", format!("{}m", within.as_millis().clamp(1, 99_999_999)))
            .header("user-agent", concat!("pill-sandbox-modal/", env!("CARGO_PKG_VERSION")));
        for (name, value) in &self.metadata {
            builder = builder.header(name.as_str(), value.as_str());
        }
        let body = Full::new(Bytes::from(frame(&req.encode_to_vec())));
        let request = builder.body(body).map_err(|err| network(format!("the request could not be made: {}", self.hide(&err.to_string()))))?;
        let client = self.client();
        let asked = async move {
            let res = client.request(request).await.map_err(|err| GrpcError::Network { why: describe_error(&err) })?;
            let http = res.status().as_u16();
            let headers = res.headers().clone();
            let collected = Limited::new(res.into_body(), ANSWER_MOST).collect().await.map_err(|err| GrpcError::Network { why: format!("the answer was cut short: {err}") })?;
            let trailers = collected.trailers().cloned();
            Ok::<_, GrpcError>((http, headers, trailers, collected.to_bytes()))
        };
        let (http, headers, trailers, body) = tokio::time::timeout(within, asked).await.map_err(|_| network(format!("no answer within {} s", within.as_secs())))??;
        let field = |name: &str| trailers.as_ref().and_then(|t| t.get(name)).or_else(|| headers.get(name)).and_then(|v| v.to_str().ok()).map(str::to_owned);
        let status = match field("grpc-status") {
            Some(s) => s.trim().parse::<i32>().map_err(|_| GrpcError::Garbled { why: "its grpc-status is not a number".into() })?,
            None if http != 200 => return Err(GrpcError::Status { code: code_of_http(http), message: format!("HTTP {http}") }),
            None => return Err(network("the answer ended with no grpc-status: it was cut short".into())),
        };
        if status != code::OK {
            let said = field("grpc-message").map(|m| percent_decode(&m)).unwrap_or_default();
            let message: String = self.hide(&said).chars().take(MESSAGE_MOST).collect();
            return Err(GrpcError::Status { code: status, message });
        }
        unframe(&body).map_err(|why| GrpcError::Garbled { why })
    }

    fn client(&self) -> Client<Connector, Full<Bytes>> {
        self.transport.client.clone()
    }

    /// `text` with every secret this channel knows hidden.
    pub fn hide(&self, text: &str) -> String {
        let held: Vec<&str> = self.secrets.iter().map(String::as_str).collect();
        redact_secrets(text, &held)
    }
}

fn decode<Res: prost::Message + Default>(bytes: &Bytes) -> Result<Res, GrpcError> {
    Res::decode(bytes.as_ref()).map_err(|err| GrpcError::Garbled { why: err.to_string() })
}

/// One message as gRPC sends it: uncompressed, its length first.
pub fn frame(message: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(message.len() + 5);
    out.push(0);
    out.extend_from_slice(&(message.len() as u32).to_be_bytes());
    out.extend_from_slice(message);
    out
}

/// The messages in an answer's body, each whole: a frame cut short, or
/// one compressed (never asked for), is an error.
pub fn unframe(body: &[u8]) -> Result<Vec<Bytes>, String> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < body.len() {
        let head = body.get(at..at + 5).ok_or("a message's frame was cut short")?;
        match head[0] {
            0 => {}
            1 => return Err("a message came compressed, which was never asked for".into()),
            _ => return Err("the answer is not gRPC".into()),
        }
        let len = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
        let message = body.get(at + 5..at + 5 + len).ok_or("a message was cut short")?;
        out.push(Bytes::copy_from_slice(message));
        at += 5 + len;
    }
    Ok(out)
}

/// `grpc-message`'s percent-encoding undone; anything that is not valid
/// encoding is kept as it came.
pub fn percent_decode(raw: &str) -> String {
    let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    let b = raw.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(hi), Some(lo)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push(hi << 4 | lo);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn describe_error(err: &hyper_util::client::legacy::Error) -> String {
    use std::error::Error;
    let mut said = err.to_string();
    let mut source = err.source();
    while let Some(inner) = source {
        said = format!("{said}: {inner}");
        source = inner.source();
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip_and_refuse_what_is_not_grpc() {
        let two = [frame(b"ab"), frame(b"")].concat();
        assert_eq!(two, [0, 0, 0, 0, 2, b'a', b'b', 0, 0, 0, 0, 0]);
        assert_eq!(unframe(&two).unwrap(), vec![Bytes::from_static(b"ab"), Bytes::new()]);
        assert!(unframe(&[]).unwrap().is_empty());
        assert!(unframe(&[0, 0, 0, 0, 9, b'x']).unwrap_err().contains("cut short"));
        assert!(unframe(&[0, 0, 0]).unwrap_err().contains("cut short"));
        assert!(unframe(&[1, 0, 0, 0, 0]).unwrap_err().contains("compressed"));
        assert!(unframe(b"<html>").unwrap_err().contains("not gRPC"));
    }

    #[test]
    fn messages_are_percent_decoded() {
        assert_eq!(percent_decode("no%20such%20sandbox%3A%20sb-1"), "no such sandbox: sb-1");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("a%zzb%4"), "a%zzb%4");
        assert_eq!(percent_decode("caf%C3%A9"), "café");
        assert_eq!(percent_decode("%é9 é%"), "%é9 é%");
    }

    #[test]
    fn statuses_are_the_spec_s_errors() {
        let fail = |code, message: &str| Fail::from(GrpcError::Status { code, message: message.into() });
        assert_eq!(fail(code::UNAUTHENTICATED, "bad token").code, "unauthorized");
        assert_eq!(fail(code::PERMISSION_DENIED, "").code, "unauthorized");
        assert_eq!(fail(code::NOT_FOUND, "no sandbox").code, "not_found");
        assert_eq!(fail(code::RESOURCE_EXHAUSTED, "slow down").code, "rate_limited");
        assert_eq!(fail(code::RESOURCE_EXHAUSTED, "workspace spend limit reached").code, "payment_required");
        assert_eq!(fail(code::FAILED_PRECONDITION, "Payment required: add a card").code, "payment_required");
        assert_eq!(fail(code::FAILED_PRECONDITION, "app stopped").code, "failed_precondition");
        // Whole words: a word that holds "card" or "credit" is not one.
        for not_payment in ["discard the old image", "cardinality too high", "bad credentials", "scorecard"] {
            assert_eq!(fail(code::FAILED_PRECONDITION, not_payment).code, "failed_precondition", "{not_payment}");
            assert_eq!(fail(code::RESOURCE_EXHAUSTED, not_payment).code, "rate_limited", "{not_payment}");
        }
        for payment in ["No card on file", "out of credits", "Billing: spend limit reached", "card-declined"] {
            assert_eq!(fail(code::FAILED_PRECONDITION, payment).code, "payment_required", "{payment}");
        }
        assert_eq!(fail(code::ALREADY_EXISTS, "").code, "already_exists");
        assert_eq!(fail(code::UNAVAILABLE, "").code, "unavailable");
        assert_eq!(fail(code::DEADLINE_EXCEEDED, "").code, "timeout");
        assert_eq!(fail(code::INTERNAL, "").code, "provider_internal");
        assert_eq!(fail(42, "").code, "unknown");
        let f = fail(code::NOT_FOUND, "no sandbox sb-1");
        assert_eq!((f.exit, f.message.as_str()), (1, "Modal answered NOT_FOUND: no sandbox sb-1"));
        assert_eq!(Fail::from(GrpcError::Network { why: "down".into() }).code, "network");
        assert_eq!(Fail::from(GrpcError::Garbled { why: "x".into() }).code, "bad_answer");
        assert!(GrpcError::Network { why: String::new() }.is_transient() && GrpcError::Status { code: code::UNAVAILABLE, message: String::new() }.is_transient());
        assert!(!GrpcError::Status { code: code::INTERNAL, message: String::new() }.is_transient());
        assert_eq!((code_of_http(401), code_of_http(404), code_of_http(503), code_of_http(418)), (code::UNAUTHENTICATED, code::UNIMPLEMENTED, code::UNAVAILABLE, code::UNKNOWN));
    }

    #[test]
    fn a_channel_hides_its_metadata_and_never_shows_it() {
        let transport = Rc::new(Transport::new().unwrap());
        let meta = vec![("x-modal-token-id".to_owned(), "ak-1234abcd".to_owned()), ("x-modal-client-version".to_owned(), "1.0.0".to_owned())];
        let ch = Channel::new(transport.clone(), "http://127.0.0.1:9/", meta, vec!["ak-1234abcd".into(), "extra-s3cret".into()]).unwrap();
        assert_eq!(ch.hide("id ak-1234abcd and extra-s3cret, version 1.0.0"), "id [redacted] and [redacted], version 1.0.0");
        let shown = format!("{ch:?}");
        assert!(!shown.contains("ak-1234abcd") && shown.contains("x-modal-token-id"), "{shown}");
        assert!(Channel::new(transport, "http://modal.example", vec![], vec![]).unwrap_err().contains("https://"));
    }
}
