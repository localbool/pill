//! The requests `pill-sandbox-sdk`'s JSON client does not make: a raw body
//! (`application/octet-stream`, Blaxel's process stdin) and an answer
//! streamed as NDJSON. The SDK's TLS (rustls with `ring`, never OpenSSL),
//! its address check and its error answers, so nothing differs but the
//! body. (The same as `pill-sandbox-sprites`' own: the SDK's client takes
//! JSON bodies alone.)

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper::{Request, Uri};
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use pill_sandbox_sdk::http::{answer_hiding, check_base, tls, ApiError, Method, Provider, ANSWER_MOST};
use serde_json::Value;
use std::time::Duration;

type Connector = hyper_rustls::HttpsConnector<hyper_util::client::legacy::connect::HttpConnector>;

/// What a request carries.
pub enum Body<'a> {
    None,
    Json(&'a Value),
    /// `application/octet-stream`.
    Bytes(&'a [u8]),
}

/// One client, with the headers every request sends (its key among them)
/// and the secrets its errors are scrubbed of.
pub struct Raw {
    provider: &'static Provider,
    base: String,
    headers: Vec<(String, String)>,
    secrets: Vec<String>,
    runtime: tokio::runtime::Runtime,
    client: Client<Connector, Full<Bytes>>,
}

impl Raw {
    /// A client of `provider` at `base`, sending `headers` on every request.
    /// `base` is checked as the SDK's client checks its own
    /// ([`check_base`]): `https://`, or `http://` to a loopback address.
    pub fn new(provider: &'static Provider, base: &str, headers: Vec<(String, String)>, secrets: Vec<String>) -> Result<Raw, String> {
        check_base(base)?;
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|err| format!("could not start: {err}"))?;
        let connector = hyper_rustls::HttpsConnectorBuilder::new().with_tls_config(tls()?).https_or_http().enable_http1().build();
        let client = {
            let _inside = runtime.enter();
            Client::builder(TokioExecutor::new()).build(connector)
        };
        Ok(Raw { provider, base: base.trim_end_matches('/').to_owned(), headers, secrets, runtime, client })
    }

    fn network(&self, why: String) -> ApiError {
        ApiError::Network { provider: self.provider, why }
    }

    /// One request: its status and its whole body, read within `within`.
    pub fn send(&self, method: Method, path: &str, body: Body, accept: &str, within: Duration) -> Result<(u16, Bytes), ApiError> {
        let uri: Uri = format!("{}{}", self.base, path).parse().map_err(|err| self.network(format!("not an address: {err}")))?;
        let mut req = Request::builder().method(method).uri(uri).header("Accept", accept);
        for (name, value) in &self.headers {
            req = req.header(name.as_str(), value.as_str());
        }
        let bytes = match body {
            Body::None => Bytes::new(),
            Body::Json(v) => {
                req = req.header("Content-Type", "application/json");
                Bytes::from(v.to_string())
            }
            Body::Bytes(b) => {
                req = req.header("Content-Type", "application/octet-stream");
                Bytes::copy_from_slice(b)
            }
        };
        let req = req.body(Full::new(bytes)).map_err(|err| self.network(format!("the request could not be made: {err}")))?;
        let (client, provider) = (&self.client, self.provider);
        let asked = async move {
            let res = client.request(req).await.map_err(|err| ApiError::Network { provider, why: chain(&err) })?;
            let status = res.status().as_u16();
            let body = Limited::new(res.into_body(), ANSWER_MOST)
                .collect()
                .await
                .map_err(|err| ApiError::Network { provider, why: format!("the answer could not be read: {err}") })?
                .to_bytes();
            Ok::<_, ApiError>((status, body))
        };
        self.runtime.block_on(async { tokio::time::timeout(within, asked).await }).map_err(|_| self.network(format!("no answer within {} s", within.as_secs())))?
    }

    /// A bodyless request: its status and at most `most` bytes of its body,
    /// read as they come and no further, and whether it was cut there.
    fn send_most(&self, method: Method, path: &str, accept: &str, most: usize, within: Duration) -> Result<(u16, Vec<u8>, bool), ApiError> {
        let uri: Uri = format!("{}{}", self.base, path).parse().map_err(|err| self.network(format!("not an address: {err}")))?;
        let mut req = Request::builder().method(method).uri(uri).header("Accept", accept);
        for (name, value) in &self.headers {
            req = req.header(name.as_str(), value.as_str());
        }
        let req = req.body(Full::new(Bytes::new())).map_err(|err| self.network(format!("the request could not be made: {err}")))?;
        let (client, provider) = (&self.client, self.provider);
        let asked = async move {
            let res = client.request(req).await.map_err(|err| ApiError::Network { provider, why: chain(&err) })?;
            let status = res.status().as_u16();
            let mut body = res.into_body();
            let mut got: Vec<u8> = Vec::new();
            while let Some(frame) = body.frame().await {
                let frame = frame.map_err(|err| ApiError::Network { provider, why: format!("the answer could not be read: {err}") })?;
                if let Ok(data) = frame.into_data() {
                    let room = most - got.len();
                    if data.len() > room {
                        got.extend_from_slice(&data[..room]);
                        return Ok::<_, ApiError>((status, got, true));
                    }
                    got.extend_from_slice(&data);
                }
            }
            Ok((status, got, false))
        };
        self.runtime.block_on(async { tokio::time::timeout(within, asked).await }).map_err(|_| self.network(format!("no answer within {} s", within.as_secs())))?
    }

    /// A request answered in JSON (`null` for an empty answer).
    pub fn json(&self, method: Method, path: &str, body: Body, within: Duration) -> Result<Value, ApiError> {
        self.json_hiding(method, path, body, &[], within)
    }

    /// [`Raw::json`], with `extra` hidden in its error too before the error
    /// is cut: a value only this request may see echoed (a token just made).
    pub fn json_hiding(&self, method: Method, path: &str, body: Body, extra: &[&str], within: Duration) -> Result<Value, ApiError> {
        let (status, got) = self.send(method, path, body, "application/json", within)?;
        let held: Vec<&str> = self.secrets.iter().map(String::as_str).chain(extra.iter().copied()).collect();
        answer_hiding(self.provider, status, &got, &held)
    }

    /// A file's bytes exactly as they are (`Accept: application/octet-stream`),
    /// at most `most` of them: reading stops there (the rest is never held),
    /// and whether it was cut. None when it is not there (404). Any other
    /// refusal is the error its JSON says, secrets hidden.
    pub fn download_most(&self, path: &str, most: usize, within: Duration) -> Result<Option<(Vec<u8>, bool)>, ApiError> {
        let (status, got, cut) = self.send_most(Method::GET, path, "application/octet-stream", most, within)?;
        match status {
            200..=299 => Ok(Some((got, cut))),
            404 => Ok(None),
            _ => {
                let held: Vec<&str> = self.secrets.iter().map(String::as_str).collect();
                match answer_hiding(self.provider, status, &got, &held) {
                    Err(err) => Err(err),
                    Ok(_) => Err(ApiError::Status { provider: self.provider, status, code: format!("http_{status}"), message: String::new(), body: Value::Null }),
                }
            }
        }
    }

    /// A request answered in NDJSON: every line's object, oldest first.
    pub fn ndjson(&self, method: Method, path: &str, body: Body, within: Duration) -> Result<Vec<Value>, ApiError> {
        let (status, got) = self.send(method, path, body, "application/x-ndjson", within)?;
        let held: Vec<&str> = self.secrets.iter().map(String::as_str).collect();
        ndjson_answer(self.provider, status, &got, &held)
    }
}

fn chain(err: &hyper_util::client::legacy::Error) -> String {
    use std::error::Error;
    let mut said = err.to_string();
    let mut source = err.source();
    while let Some(inner) = source {
        said = format!("{said}: {inner}");
        source = inner.source();
    }
    said
}

/// An NDJSON answer as its lines' objects. A refusal (not 2xx) is the
/// error its JSON says, as the SDK reads one; a line that is not JSON is
/// an answer that cannot be used (cut short, or not NDJSON at all).
pub fn ndjson_answer(provider: &'static Provider, status: u16, body: &[u8], secrets: &[&str]) -> Result<Vec<Value>, ApiError> {
    if !(200..300).contains(&status) {
        // An error is one JSON object; an NDJSON one is its first line.
        let first = body.split(|b| *b == b'\n').find(|l| !l.iter().all(u8::is_ascii_whitespace)).unwrap_or(body);
        let err = answer_hiding(provider, status, first, secrets);
        return match err {
            Err(e) => Err(e),
            Ok(_) => Err(ApiError::Status { provider, status, code: format!("http_{status}"), message: String::new(), body: Value::Null }),
        };
    }
    let mut lines = Vec::new();
    for line in body.split(|b| *b == b'\n') {
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        match serde_json::from_slice::<Value>(line) {
            Ok(v) if v.is_object() => lines.push(v),
            _ => return Err(ApiError::Network { provider, why: format!("{} answered {status} with a line that is not JSON", provider.name) }),
        }
    }
    Ok(lines)
}

/// The first error event in a stream (`{"type": "error", "error": {...}}`
/// or `{"error": {...}}`): its code and message, secrets hidden, the
/// message cut to 500 characters.
pub fn stream_error(lines: &[Value], secrets: &[&str]) -> Option<(String, String)> {
    lines.iter().find_map(|l| {
        let err = l.get("error").filter(|e| e.is_object())?;
        let text = |key: &str| err.get(key).and_then(Value::as_str).map(|s| pill_sandbox_sdk::redact_secrets(s, secrets).chars().take(500).collect::<String>());
        Some((text("code").unwrap_or_else(|| "stream_error".into()), text("message").unwrap_or_default()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    static P: Provider = Provider { name: "acme", passed_on: &[], v12_codes: true };

    #[test]
    fn ndjson_lines_are_read_and_bad_ones_refused() {
        let body = b"{\"type\":\"exec_status\"}\n\n{\"type\":\"exec\",\"exit_status\":3}\n";
        let lines = ndjson_answer(&P, 200, body, &[]).unwrap();
        assert_eq!(lines, vec![json!({ "type": "exec_status" }), json!({ "type": "exec", "exit_status": 3 })]);
        assert!(ndjson_answer(&P, 200, b"{\"type\":\"a\"}\n{\"cut", &[]).unwrap_err().is_network());
        assert!(ndjson_answer(&P, 200, b"<html>", &[]).unwrap_err().is_network());
        assert_eq!(ndjson_answer(&P, 200, b"", &[]).unwrap(), Vec::<Value>::new());
    }

    #[test]
    fn a_refusal_is_its_json_error_with_secrets_hidden() {
        let err = ndjson_answer(&P, 404, br#"{"error":{"code":"not_found","message":"no sprite"}}"#, &[]).unwrap_err();
        assert_eq!((err.status(), err.code()), (Some(404), "not_found"));
        let err = ndjson_answer(&P, 500, br#"{"error":{"code":"x","message":"echo tok_secret_1"}}"#, &["tok_secret_1"]).unwrap_err();
        assert!(!err.to_string().contains("tok_secret_1"), "{err}");
        let err = ndjson_answer(&P, 502, b"bad gateway", &[]).unwrap_err();
        assert_eq!(err.code(), "http_502");
    }

    #[test]
    fn a_stream_s_error_event_is_found_and_scrubbed() {
        let lines = vec![json!({ "type": "exec_status" }), json!({ "type": "error", "error": { "code": "exec_timeout", "message": "killed tok_secret_1" } })];
        assert_eq!(stream_error(&lines, &["tok_secret_1"]), Some(("exec_timeout".into(), "killed [redacted]".into())));
        assert_eq!(stream_error(&[json!({ "type": "exec", "exit_status": 0 })], &[]), None);
    }
}
