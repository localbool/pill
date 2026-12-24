//! A provider's REST API, called one request at a time: rustls with `ring`
//! (never the system's OpenSSL) over hyper, on a single-threaded runtime.

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper::{Request, Uri};
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use serde_json::Value;
use std::time::Duration;

pub use hyper::Method;

/// The most of an answer read: a synced work tree arrives in one.
pub const ANSWER_MOST: usize = 96 * 1024 * 1024;

/// Who a client calls, as its errors say it, and how its refusals map to
/// the spec's codes (`From<ApiError> for Fail`).
#[derive(Debug, PartialEq, Eq)]
pub struct Provider {
    /// Its name in every message: "boat.dev answered 409 (...)".
    pub name: &'static str,
    /// Its own codes passed on as they are, never read as a bad key (a 403
    /// that means something else, as boat.dev's `inbound_closed`).
    pub passed_on: &'static [&'static str],
    /// 402 is `payment_required` and 429 `rate_limited` (Protocol v1.2),
    /// not the provider's own code. Off for boat.dev, which said its own.
    pub v12_codes: bool,
}

/// What a request did not get.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApiError {
    /// It answered with a status that is not a success. `body` is its
    /// whole JSON answer (`null` if not JSON): a command that timed out
    /// carries the output it had in it.
    Status { provider: &'static Provider, status: u16, code: String, message: String, body: Value },
    /// It could not be asked, or did not answer in time, or not in JSON.
    Network { provider: &'static Provider, why: String },
    /// A request this client never sends, refused before anything went out
    /// (a path that does not start with `/`): a plugin's own mistake, never
    /// worth asking again.
    Refused { provider: &'static Provider, why: String },
}

impl ApiError {
    pub fn provider(&self) -> &'static Provider {
        match self {
            ApiError::Status { provider, .. } | ApiError::Network { provider, .. } | ApiError::Refused { provider, .. } => provider,
        }
    }

    pub fn status(&self) -> Option<u16> {
        match self {
            ApiError::Status { status, .. } => Some(*status),
            ApiError::Network { .. } | ApiError::Refused { .. } => None,
        }
    }

    /// The answer's JSON body, for a status error.
    pub fn body(&self) -> Option<&Value> {
        match self {
            ApiError::Status { body, .. } => Some(body),
            ApiError::Network { .. } | ApiError::Refused { .. } => None,
        }
    }

    pub fn code(&self) -> &str {
        match self {
            ApiError::Status { code, .. } => code,
            ApiError::Network { .. } => "network",
            ApiError::Refused { .. } => "refused",
        }
    }

    pub fn is_network(&self) -> bool {
        matches!(self, ApiError::Network { .. })
    }

    /// A request that may be asked again safely if it is idempotent: no
    /// answer, or a gateway's (502, 503, 504).
    pub fn is_transient(&self) -> bool {
        self.is_network() || matches!(self.status(), Some(502..=504))
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApiError::Status { provider, status, code, message, .. } if message.is_empty() => write!(f, "{} answered {status} ({code})", provider.name),
            ApiError::Status { provider, status, code, message, .. } => write!(f, "{} answered {status} ({code}): {message}", provider.name),
            ApiError::Network { provider, why } => write!(f, "{} could not be reached: {why}", provider.name),
            ApiError::Refused { provider, why } => write!(f, "{} was not asked: {why}", provider.name),
        }
    }
}

/// How a request proves who asks.
#[derive(Clone, PartialEq, Eq)]
pub enum Auth {
    /// `Authorization: Bearer <token>`.
    Bearer(String),
    /// One header of the provider's own (`X-API-Key: <key>`).
    Header(String, String),
    /// Nothing: the request carries it some other way.
    None,
}

impl Auth {
    /// The secret it sends, if any.
    pub fn secret(&self) -> Option<&str> {
        match self {
            Auth::Bearer(token) => Some(token.as_str()),
            Auth::Header(_, value) => Some(value.as_str()),
            Auth::None => None,
        }
    }
}

impl std::fmt::Debug for Auth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Auth::Bearer(_) => f.write_str("Bearer([redacted])"),
            Auth::Header(name, _) => write!(f, "Header({name}, [redacted])"),
            Auth::None => f.write_str("None"),
        }
    }
}

type Connector = hyper_rustls::HttpsConnector<hyper_util::client::legacy::connect::HttpConnector>;

/// TLS: rustls with `ring`, never the system's OpenSSL, TLS 1.2 and 1.3
/// only. The system's certificates, else (a minimal container with none)
/// the built-in Mozilla roots.
pub fn tls() -> Result<rustls::ClientConfig, String> {
    let mut roots = rustls::RootCertStore::empty();
    let (added, _ignored) = roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    if added == 0 {
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    }
    let provider = std::sync::Arc::new(rustls::crypto::ring::default_provider());
    Ok(rustls::ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|err| format!("TLS cannot start: {err}"))?
        .with_root_certificates(roots)
        .with_no_client_auth())
}

/// One client, with its key and its address.
pub struct Api {
    provider: &'static Provider,
    base: String,
    auth: Auth,
    /// Secrets besides `auth`'s that its errors never show, hidden before
    /// an error is cut ([`Api::with_extra_secrets`]).
    extra_secrets: Vec<String>,
    user_agent: String,
    runtime: tokio::runtime::Runtime,
    client: Client<Connector, Full<Bytes>>,
}

impl Api {
    /// A client of `provider` at `base` (`https://api.example/v1`), asking
    /// as `user_agent`. Plain `http://` is refused unless it is a loopback
    /// address (a test's stand-in): the key would cross the network in
    /// the clear ([`check_base`]).
    pub fn new(provider: &'static Provider, base: &str, auth: Auth, user_agent: &str) -> Result<Api, String> {
        check_base(base)?;
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|err| format!("could not start: {err}"))?;
        let connector = hyper_rustls::HttpsConnectorBuilder::new().with_tls_config(tls()?).https_or_http().enable_http1().build();
        let client = {
            let _inside = runtime.enter();
            Client::builder(TokioExecutor::new()).build(connector)
        };
        Ok(Api { provider, base: base.trim_end_matches('/').to_owned(), auth, extra_secrets: Vec::new(), user_agent: user_agent.to_owned(), runtime, client })
    }

    /// The same client, hiding `secrets` too in every error it gives, before
    /// the error is cut: a second credential a plugin sends in a request's
    /// own headers (a token's secret beside its id), or one it was handed
    /// by the API. Hiding is by value, so a cut never leaves part of one.
    pub fn with_extra_secrets<I, S>(mut self, secrets: I) -> Api
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.extra_secrets.extend(secrets.into_iter().map(Into::into).filter(|s: &String| !s.is_empty()));
        self
    }

    pub fn provider(&self) -> &'static Provider {
        self.provider
    }

    fn network(&self, why: String) -> ApiError {
        ApiError::Network { provider: self.provider, why }
    }

    /// One request: its JSON answer (`null` for an empty one), or why not.
    /// `path` starts with `/`: anything else is refused before it is sent,
    /// as `@host/x` after the base would name another host than the one
    /// [`check_base`] let through.
    pub fn call(&self, method: Method, path: &str, body: Option<&Value>, headers: &[(&str, &str)], within: Duration) -> Result<Value, ApiError> {
        if !path.starts_with('/') {
            return Err(ApiError::Refused { provider: self.provider, why: format!("a request's path starts with `/`, not `{}`", crate::redact_url_tokens(&path.chars().take(40).collect::<String>())) });
        }
        let uri: Uri = format!("{}{}", self.base, path).parse().map_err(|err| self.network(format!("not an address: {err}")))?;
        // A bodyless POST, PUT or PATCH says its length is 0: hyper sends no
        // `Content-Length` for an empty body, and some APIs (Morph's
        // `/pause`) refuse one without it (411 Length Required).
        let says_empty = body.is_none() && matches!(method, Method::POST | Method::PUT | Method::PATCH) && !headers.iter().any(|(name, _)| name.eq_ignore_ascii_case("content-length"));
        let mut req = Request::builder().method(method).uri(uri);
        match &self.auth {
            Auth::Bearer(token) => req = req.header("Authorization", format!("Bearer {token}")),
            Auth::Header(name, value) => req = req.header(name.as_str(), value.as_str()),
            Auth::None => {}
        }
        req = req.header("Accept", "application/json").header("User-Agent", self.user_agent.as_str());
        if body.is_some() {
            req = req.header("Content-Type", "application/json");
        }
        for (name, value) in headers {
            req = req.header(*name, *value);
        }
        if says_empty {
            req = req.header("Content-Length", "0");
        }
        let bytes = body.map(|b| Bytes::from(b.to_string())).unwrap_or_default();
        let req = req.body(Full::new(bytes)).map_err(|err| self.network(format!("the request could not be made: {err}")))?;
        let client = &self.client;
        let provider = self.provider;
        let asked = async move {
            let res = client.request(req).await.map_err(|err| ApiError::Network { provider, why: describe_error(&err) })?;
            let status = res.status().as_u16();
            let body = Limited::new(res.into_body(), ANSWER_MOST)
                .collect()
                .await
                .map_err(|err| ApiError::Network { provider, why: format!("the answer could not be read: {err}") })?
                .to_bytes();
            Ok::<_, ApiError>((status, body))
        };
        let (status, body) = self
            .runtime
            .block_on(async { tokio::time::timeout(within, asked).await })
            .map_err(|_| self.network(format!("no answer within {} s", within.as_secs())))??;
        let secrets: Vec<&str> = self.auth.secret().into_iter().chain(self.extra_secrets.iter().map(String::as_str)).collect();
        answer_hiding(self.provider, status, &body, &secrets)
    }
}

/// Whether `base` is an address a key may be sent to: `https://` anywhere,
/// `http://` only to a loopback host (`127.0.0.1`, `localhost`, `[::1]`).
pub fn check_base(base: &str) -> Result<(), String> {
    let uri: Uri = base.parse().map_err(|err| format!("`{}` is not an address: {err}", crate::redact_url_tokens(base)))?;
    let host = uri.host().unwrap_or("");
    match uri.scheme_str() {
        Some("https") if !host.is_empty() => Ok(()),
        Some("http") if matches!(host.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "[::1]" | "::1") => Ok(()),
        Some("http") => Err(format!("`http://{host}` would send the key in the clear: use https:// (plain http:// is for a loopback address alone)")),
        _ => Err(format!("`{}` is not an https:// address", crate::redact_url_tokens(base))),
    }
}

/// An answer's status and body as a result: its JSON on success, else its
/// error's code and message, from `{"code", "message"}`, `{"error": {...}}`
/// or `{"error": "<code>"}`, each cut to 500 characters.
pub fn answer(provider: &'static Provider, status: u16, body: &[u8]) -> Result<Value, ApiError> {
    answer_hiding(provider, status, body, &[])
}

/// [`answer`], with every one of `secrets` hidden in the error's code and
/// message before they are cut: a cut never leaves part of a key behind.
pub fn answer_hiding(provider: &'static Provider, status: u16, body: &[u8], secrets: &[&str]) -> Result<Value, ApiError> {
    let blank = body.iter().all(u8::is_ascii_whitespace);
    let parsed: Value = if blank { Value::Null } else { serde_json::from_slice(body).unwrap_or(Value::Null) };
    if (200..300).contains(&status) {
        if parsed.is_null() && !blank {
            return Err(ApiError::Network { provider, why: format!("{} answered {status} not in JSON", provider.name) });
        }
        return Ok(parsed);
    }
    let err = parsed.get("error").filter(|e| e.is_object());
    let field = |key: &str| {
        parsed
            .get(key)
            .and_then(Value::as_str)
            .or_else(|| err.and_then(|e| e.get(key)).and_then(Value::as_str))
            .or_else(|| if key == "code" { parsed.get("error").and_then(Value::as_str) } else { None })
            .map(|s| crate::redact_secrets(s, secrets).chars().take(500).collect::<String>())
    };
    let (code, message) = (field("code").unwrap_or_else(|| format!("http_{status}")), field("message").unwrap_or_default());
    Err(ApiError::Status { provider, status, code, message, body: parsed })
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

/// A path segment, escaped so an id can never reach another path.
pub fn segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    // `.` and `..` alone are path steps, not names.
    if out == "." || out == ".." {
        out = out.replace('.', "%2E");
    }
    out
}

/// A query value, escaped.
pub fn query(raw: &str) -> String {
    segment(raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{Fault, MockApi, Reply};
    use crate::Fail;
    use serde_json::json;

    static ACME: Provider = Provider { name: "acme", passed_on: &[], v12_codes: true };
    const KEY: &str = "acme_key_0123456789";

    fn client(mock: &MockApi) -> Api {
        Api::new(&ACME, &mock.url, Auth::Bearer(KEY.into()), "pill-sandbox-acme/0").unwrap()
    }

    /// The request heads a raw listener got, exactly as on the wire, each
    /// answered `200 {}`.
    fn raw_heads(asks: usize) -> (String, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let served = std::thread::spawn(move || {
            let mut heads = Vec::new();
            for _ in 0..asks {
                let (mut conn, _) = listener.accept().unwrap();
                let mut got = Vec::new();
                let mut buf = [0u8; 4096];
                while !got.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = conn.read(&mut buf).unwrap();
                    if n == 0 {
                        break;
                    }
                    got.extend_from_slice(&buf[..n]);
                }
                let head = String::from_utf8_lossy(&got).split("\r\n\r\n").next().unwrap_or("").to_ascii_lowercase();
                let length: usize = head.lines().find_map(|l| l.strip_prefix("content-length:")).and_then(|v| v.trim().parse().ok()).unwrap_or(0);
                let mut body_seen = got.len() - (head.len() + 4).min(got.len());
                while body_seen < length {
                    body_seen += conn.read(&mut buf).unwrap();
                }
                conn.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}").unwrap();
                heads.push(head);
            }
            heads
        });
        (url, served)
    }

    #[test]
    fn a_bodyless_post_says_its_length_is_0_once() {
        let (url, served) = raw_heads(5);
        let api = Api::new(&ACME, &url, Auth::Bearer(KEY.into()), "pill-sandbox-acme/0").unwrap();
        let within = Duration::from_secs(5);
        api.call(Method::POST, "/instance/i/pause", None, &[], within).unwrap();
        api.call(Method::PUT, "/x", None, &[], within).unwrap();
        api.call(Method::GET, "/x", None, &[], within).unwrap();
        api.call(Method::POST, "/x", None, &[("content-length", "0")], within).unwrap();
        api.call(Method::POST, "/x", Some(&json!({ "a": 1 })), &[], within).unwrap();
        let heads = served.join().unwrap();
        let lengths = |head: &str| head.lines().filter(|l| l.starts_with("content-length:")).map(|l| l["content-length:".len()..].trim().to_owned()).collect::<Vec<_>>();
        assert_eq!(lengths(&heads[0]), ["0"], "{}", heads[0]);
        assert_eq!(lengths(&heads[1]), ["0"], "{}", heads[1]);
        assert!(lengths(&heads[2]).is_empty(), "a GET says no length: {}", heads[2]);
        assert_eq!(lengths(&heads[3]), ["0"], "the caller's own, never a second: {}", heads[3]);
        assert_eq!(lengths(&heads[4]), [r#"{"a":1}"#.len().to_string()], "{}", heads[4]);
    }

    #[test]
    fn a_segment_never_leaves_its_place() {
        assert_eq!(segment("sbx_01ABC-x.y"), "sbx_01ABC-x.y");
        assert_eq!(segment("a/../b?c#d"), "a%2F..%2Fb%3Fc%23d");
        assert_eq!(segment(".."), "%2E%2E");
        assert_eq!(segment("é"), "%C3%A9");
    }

    #[test]
    fn answers_and_their_errors() {
        assert_eq!(answer(&ACME, 200, b"  "), Ok(Value::Null));
        assert_eq!(answer(&ACME, 201, br#"{"id":"x"}"#), Ok(json!({ "id": "x" })));
        assert_eq!(answer(&ACME, 200, b"<html>").unwrap_err().to_string(), "acme could not be reached: acme answered 200 not in JSON");
        let nested = answer(&ACME, 409, br#"{"error":{"code":"busy","message":"later"}}"#).unwrap_err();
        assert_eq!((nested.code(), nested.to_string()), ("busy", "acme answered 409 (busy): later".to_owned()));
        assert_eq!(answer(&ACME, 400, br#"{"error":"bad_thing"}"#).unwrap_err().code(), "bad_thing");
        assert_eq!(answer(&ACME, 500, b"oops").unwrap_err().code(), "http_500");
        assert!(answer(&ACME, 503, b"").unwrap_err().is_transient() && !answer(&ACME, 500, b"").unwrap_err().is_transient());
    }

    #[test]
    fn the_key_and_the_agent_are_sent_and_never_shown() {
        let mock = MockApi::start(|_| Reply::json(200, json!({ "ok": true })));
        let api = client(&mock);
        assert_eq!(api.call(Method::POST, "/things/a%2Fb", Some(&json!({ "x": 1 })), &[("Idempotency-Key", "k1")], Duration::from_secs(5)).unwrap(), json!({ "ok": true }));
        let seen = mock.seen().pop().unwrap();
        assert_eq!((seen.method.as_str(), seen.target.as_str(), &seen.body), ("POST", "/things/a%2Fb", &json!({ "x": 1 })));
        assert_eq!(seen.header("authorization"), Some(format!("Bearer {KEY}").as_str()));
        assert_eq!((seen.header("user-agent"), seen.header("idempotency-key"), seen.header("content-type")), (Some("pill-sandbox-acme/0"), Some("k1"), Some("application/json")));
        assert!(!format!("{:?}", Auth::Bearer(KEY.into())).contains(KEY));
        let header = Api::new(&ACME, &mock.url, Auth::Header("X-API-Key".into(), KEY.into()), "a").unwrap();
        header.call(Method::GET, "/x", None, &[], Duration::from_secs(5)).unwrap();
        let seen = mock.seen().pop().unwrap();
        assert_eq!((seen.header("x-api-key"), seen.header("authorization")), (Some(KEY), None));
    }

    #[test]
    fn plain_http_is_for_a_loopback_address_alone() {
        for ok in ["https://api.example.com/v1", "https://10.0.0.5:8443", "http://127.0.0.1:9", "http://localhost:8080/api", "http://[::1]:3000"] {
            assert!(check_base(ok).is_ok(), "{ok}");
        }
        for bad in ["http://api.example.com", "http://10.0.0.5", "http://127.0.0.2", "http://localhost.evil.com", "http://[::2]", "ftp://a", "api.example.com", "https://", ""] {
            assert!(check_base(bad).is_err(), "{bad:?}");
        }
        let refused = Api::new(&ACME, "http://boxd.example.net/api", Auth::Bearer(KEY.into()), "a").err().unwrap();
        assert!(refused.contains("https://") && !refused.contains(KEY), "{refused}");
    }

    #[test]
    fn a_key_is_hidden_before_an_error_is_cut() {
        // The key starts at character 495: cut at 500, its first five would stay.
        let message = format!("{}{KEY}", "x".repeat(495));
        let mock = MockApi::start(move |_| Reply::error(500, &format!("e{KEY}"), &message));
        let err = client(&mock).call(Method::GET, "/x", None, &[], Duration::from_secs(5)).unwrap_err();
        let ApiError::Status { code, message, .. } = &err else { panic!("{err}") };
        assert!(!message.contains(&KEY[..5]) && !code.contains(&KEY[..5]), "{err}");
        assert!(message.starts_with(&"x".repeat(495)) && message.chars().count() == 500, "{message}");
        assert_eq!(code, "e[redacted]");
        // Without the key to hide, the cut keeps what fits.
        assert_eq!(answer(&ACME, 500, format!(r#"{{"message":"{}"}}"#, "y".repeat(600)).as_bytes()).unwrap_err().to_string().len(), "acme answered 500 (http_500): ".len() + 500);
    }

    #[test]
    fn extra_secrets_are_hidden_before_an_error_is_cut_too() {
        const SECOND: &str = "acme_token_secret_9876";
        // The second credential starts at character 497: cut at 500, its first three would stay.
        let message = format!("{}{SECOND} and {KEY}", "x".repeat(497));
        let mock = MockApi::start(move |_| Reply::error(500, &format!("c{SECOND}"), &message));
        let api = client(&mock).with_extra_secrets([SECOND, ""]);
        let err = api.call(Method::GET, "/x", Some(&json!({ "secret": SECOND })), &[("X-Token-Secret", SECOND)], Duration::from_secs(5)).unwrap_err();
        let ApiError::Status { code, message, .. } = &err else { panic!("{err}") };
        assert!(!message.contains(&SECOND[..3]) && !code.contains(&SECOND[..5]) && !err.to_string().contains(KEY), "{err}");
        assert_eq!(code, "c[redacted]");
        // The header still went out: hiding is in what the client says alone.
        assert_eq!(mock.seen().pop().unwrap().header("x-token-secret"), Some(SECOND));
    }

    #[test]
    fn a_path_that_could_name_another_host_is_never_sent() {
        let mock = MockApi::start(|_| Reply::json(200, json!({})));
        let api = client(&mock);
        for bad in ["@evil.example/x", "evil", "", "?q=1", "x/../y"] {
            let err = api.call(Method::GET, bad, None, &[], Duration::from_secs(5)).unwrap_err();
            assert!(matches!(err, ApiError::Refused { .. }) && !err.is_transient() && err.code() == "refused", "{bad:?}: {err}");
            let fail: Fail = err.into();
            assert_eq!((fail.exit, fail.code.as_str()), (1, "internal"), "{bad:?}");
        }
        assert!(mock.seen().is_empty(), "{:?}", mock.seen());
        assert!(api.call(Method::GET, "/ok", None, &[], Duration::from_secs(5)).is_ok());
    }

    #[test]
    fn faults_are_the_spec_s_errors() {
        for (status, code) in [(401, "unauthorized"), (402, "payment_required"), (403, "unauthorized"), (404, "not_found"), (409, "conflict"), (429, "rate_limited"), (502, "http_502")] {
            let mock = MockApi::start(move |_| if status == 502 { Reply::raw(502, "bad gateway") } else { Reply::error(status, "conflict", "no") });
            let fail: Fail = client(&mock).call(Method::GET, "/x", None, &[], Duration::from_secs(5)).unwrap_err().into();
            assert_eq!((fail.exit, fail.code.as_str()), (1, code), "{status}");
        }
        let truncated = MockApi::start(|_| Reply::fault(Fault::Truncated(r#"{"id": "sbx_"#.into())));
        let err = client(&truncated).call(Method::GET, "/x", None, &[], Duration::from_secs(5)).unwrap_err();
        assert!(err.is_network(), "{err}");
        let not_json = MockApi::start(|_| Reply::raw(200, r#"{"id": "sbx_"#));
        assert!(client(&not_json).call(Method::GET, "/x", None, &[], Duration::from_secs(5)).unwrap_err().to_string().contains("not in JSON"));
        let slow = MockApi::start(|_| Reply::fault(Fault::Stall(Duration::from_secs(5))));
        let started = std::time::Instant::now();
        let err = client(&slow).call(Method::GET, "/x", None, &[], Duration::from_millis(300)).unwrap_err();
        assert!(err.is_network() && started.elapsed() < Duration::from_secs(3), "{err}");
        let closed = MockApi::start(|_| Reply::fault(Fault::Close));
        assert!(client(&closed).call(Method::GET, "/x", None, &[], Duration::from_secs(5)).unwrap_err().is_network());
    }
}
