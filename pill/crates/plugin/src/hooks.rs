//! The hub's one public address for webhooks, `/hooks/<channel id>`: each
//! is checked with the channel's webhook secret, the way its plugin's
//! manifest says, before the plugin sees it. A webhook that fails the
//! check never reaches a plugin.

use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::header::{HeaderValue, RETRY_AFTER};
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;

use crate::host::Host;
use crate::manifest::{Verify, VerifyScheme};

/// The largest webhook body taken.
pub const BODY_MOST: usize = 8 << 20;

/// How much the webhook address takes on at once, and how long it waits on
/// a caller: anyone may reach it, and nothing is known of them until their
/// whole request is in.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Connections answered at once. The next waits, unaccepted, for one to
    /// end.
    pub connections: usize,
    /// For a request's head to come in whole.
    pub head: Duration,
    /// For its body to, from its head.
    pub body: Duration,
    /// For the answer, from the body: the plugin's own wait
    /// (`Options::call_wait`, 30 s) and the time to write it back.
    pub answer: Duration,
}

impl Default for Limits {
    fn default() -> Limits {
        Limits { connections: 64, head: Duration::from_secs(10), body: Duration::from_secs(30), answer: Duration::from_secs(45) }
    }
}

/// How long accepting pauses once it fails (no descriptors left, or a
/// caller gone before it was taken), before it is tried again.
const ACCEPT_AGAIN: Duration = Duration::from_millis(100);

/// How long a provider is asked to wait before it posts again to a channel
/// that is not running, in seconds.
const RETRY_AFTER_SECS: &str = "5";

/// HMAC-SHA256.
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut block = [0u8; BLOCK];
    if key.len() > BLOCK {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(block.iter().map(|byte| byte ^ 0x36).collect::<Vec<u8>>());
    inner.update(message);
    let inner = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(block.iter().map(|byte| byte ^ 0x5c).collect::<Vec<u8>>());
    outer.update(inner);
    outer.finalize().into()
}

/// Whether a webhook carries the proof its secret makes.
pub fn verified(verify: &Verify, secret: &str, headers: &[(String, String)], body: &[u8]) -> bool {
    let Some(given) = headers.iter().find(|(name, _)| name.eq_ignore_ascii_case(&verify.header)).map(|(_, value)| value.trim()) else {
        return false;
    };
    let Some(given) = given.strip_prefix(verify.prefix.as_str()) else { return false };
    match verify.scheme {
        VerifyScheme::Equals => crate::same(given.as_bytes(), secret.as_bytes()),
        VerifyScheme::HmacSha256 => crate::same(given.to_ascii_lowercase().as_bytes(), crate::hex(&hmac_sha256(secret.as_bytes(), body)).as_bytes()),
    }
}

/// Serves `/hooks/<channel id>` on the listener until the task is dropped.
pub async fn serve(listener: TcpListener, host: Arc<Host>) {
    serve_within(listener, host, Limits::default()).await;
}

/// [`serve`], within `limits`. One request a connection, and the connection
/// closed once its time is up, so none holds its place for longer.
pub async fn serve_within(listener: TcpListener, host: Arc<Host>, limits: Limits) {
    let places = Arc::new(Semaphore::new(limits.connections));
    let mut failing = false;
    loop {
        let Ok(place) = places.clone().acquire_owned().await else { return };
        let stream = match listener.accept().await {
            Ok((stream, _)) => {
                failing = false;
                stream
            }
            // One caller's failure never ends the address for the rest.
            // Said once, until one is taken again.
            Err(err) => {
                if !std::mem::replace(&mut failing, true) {
                    eprintln!("pill-hub: the webhook address took no connection, trying again: {err}");
                }
                tokio::time::sleep(ACCEPT_AGAIN).await;
                continue;
            }
        };
        let host = host.clone();
        tokio::spawn(async move {
            let _place = place;
            let service = hyper::service::service_fn(move |request| {
                let host = host.clone();
                async move { Ok::<_, Infallible>(answer(&host, request, limits.body).await) }
            });
            let connection = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(limits.head)
                .keep_alive(false)
                .serve_connection(TokioIo::new(stream), service);
            let _ = tokio::time::timeout(limits.head + limits.body + limits.answer, connection).await;
        });
    }
}

/// Binds the listener for webhooks.
pub async fn listen(address: &str) -> Result<(TcpListener, SocketAddr), String> {
    let listener = TcpListener::bind(address).await.map_err(|err| format!("{address}: {err}"))?;
    let addr = listener.local_addr().map_err(|err| err.to_string())?;
    Ok((listener, addr))
}

fn reply(status: StatusCode, body: impl Into<Bytes>) -> Response<Full<Bytes>> {
    let mut response = Response::new(Full::new(body.into()));
    *response.status_mut() = status;
    response
}

/// A channel id as a path carries it: `%XX` for each byte that is not
/// plain. None when it is not whole.
pub fn unescape(part: &str) -> Option<String> {
    let bytes = part.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

async fn answer(host: &Host, request: Request<Incoming>, body_wait: Duration) -> Response<Full<Bytes>> {
    let path = request.uri().path().to_owned();
    let Some(channel) = path.strip_prefix("/hooks/").filter(|id| !id.is_empty() && !id.contains('/')).and_then(unescape) else {
        return reply(StatusCode::NOT_FOUND, "not a webhook address");
    };
    let channel = channel.as_str();
    if request.method() != hyper::Method::POST {
        return reply(StatusCode::METHOD_NOT_ALLOWED, "webhooks are posted");
    }
    let headers: Vec<(String, String)> =
        request.headers().iter().filter_map(|(name, value)| value.to_str().ok().map(|value| (name.as_str().to_owned(), value.to_owned()))).collect();
    let body = match tokio::time::timeout(body_wait, Limited::new(request.into_body(), BODY_MOST).collect()).await {
        Ok(Ok(body)) => body.to_bytes(),
        Ok(Err(_)) => return reply(StatusCode::PAYLOAD_TOO_LARGE, "too large"),
        Err(_) => return reply(StatusCode::REQUEST_TIMEOUT, "the body took too long"),
    };
    match host.webhook(channel, headers, &body).await {
        Ok(answer) => {
            let status = answer.status.and_then(|status| StatusCode::from_u16(status).ok()).unwrap_or(StatusCode::OK);
            reply(status, answer.body.unwrap_or_default())
        }
        Err(crate::host::HookRefused::NoChannel) => reply(StatusCode::NOT_FOUND, "no such channel"),
        Err(crate::host::HookRefused::NotRunning) => {
            // Providers post again on a 503; many take a 404 as final.
            let mut response = reply(StatusCode::SERVICE_UNAVAILABLE, "the channel is not running yet: post it again");
            response.headers_mut().insert(RETRY_AFTER, HeaderValue::from_static(RETRY_AFTER_SECS));
            response
        }
        Err(crate::host::HookRefused::Unverified) => reply(StatusCode::UNAUTHORIZED, "not verified"),
        Err(crate::host::HookRefused::Failed(why)) => reply(StatusCode::BAD_GATEWAY, why),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_matches_the_standards_examples() {
        // RFC 4231, test case 2.
        assert_eq!(crate::hex(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
        let verify = Verify { header: "x-signature".into(), scheme: VerifyScheme::HmacSha256, prefix: "sha256=".into() };
        let signed = format!("sha256={}", crate::hex(&hmac_sha256(b"s3cret", b"{}")));
        assert!(verified(&verify, "s3cret", &[("X-Signature".into(), signed.clone())], b"{}"));
        assert!(!verified(&verify, "s3cret", &[("X-Signature".into(), signed)], b"{ }"));
        assert!(!verified(&verify, "s3cret", &[], b"{}"));
        let equals = Verify { header: "x-token".into(), scheme: VerifyScheme::Equals, prefix: String::new() };
        assert!(verified(&equals, "tok", &[("x-token".into(), "tok".into())], b""));
        assert!(!verified(&equals, "tok", &[("x-token".into(), "to".into())], b""));
    }
}
