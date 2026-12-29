//! A stand-in for Modal's gRPC API: an HTTP/2 gRPC front that hands each
//! call to the SDK's HTTP/1.1 [`MockApi`], so its handlers, its record of
//! what was sent, its faults and its conformance checks all reach this
//! plugin's protocol.
//!
//! Each call `POST /<service>/<method>` reaches the mock as the same path,
//! its metadata as headers (the token's id and secret among them), and its
//! one message, unframed, as the raw body. The mock's answer comes back:
//!
//! - 2xx: its body as the gRPC body, as it is (a handler answers framed
//!   messages, [`ok`] / [`stream`]; anything else is not gRPC), then
//!   `grpc-status: 0`;
//! - an error: `grpc-status` for its HTTP status (401 `UNAUTHENTICATED`,
//!   402 `FAILED_PRECONDITION` naming a payment, 403 `PERMISSION_DENIED`,
//!   404 `NOT_FOUND`, 409 `ALREADY_EXISTS`, 429 `RESOURCE_EXHAUSTED`, 500
//!   `INTERNAL`, 502/503 `UNAVAILABLE`, 504 `DEADLINE_EXCEEDED`) and its
//!   `error.message` as `grpc-message`;
//! - no whole answer (cut short, closed): the stream reset mid-answer.
#![allow(dead_code)]

use http_body::{Body, Frame};
use hyper::body::{Bytes, Incoming};
use hyper::{Request, Response};
use hyper_util::rt::{TokioExecutor, TokioIo};
use pill_sandbox_sdk::testing::{MockApi, Reply, Seen};
use prost::Message;
use serde_json::Value;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::pin::Pin;
use std::task::{Context, Poll};

pub use pill_sandbox_modal::grpc::frame;

/// A 2xx answer of one message.
pub fn ok(message: &impl Message) -> Reply {
    Reply { status: 200, body: frame(&message.encode_to_vec()), fault: None, content_type: None }
}

/// A 2xx answer of a stream of messages.
pub fn stream<M: Message>(messages: &[M]) -> Reply {
    Reply { status: 200, body: messages.iter().flat_map(|m| frame(&m.encode_to_vec())).collect(), fault: None, content_type: None }
}

/// The message a call sent, decoded.
pub fn sent<M: Message + Default>(seen: &Seen) -> M {
    M::decode(&seen.raw_body[..]).expect("a message the stand-in can read")
}

/// The method a call asked (`SandboxCreate`).
pub fn method(seen: &Seen) -> &str {
    seen.path().rsplit('/').next().unwrap_or("")
}

/// The gRPC front: `url` is its address, every call reaches `mock`.
pub struct Bridge {
    pub url: String,
}

impl Bridge {
    pub fn start(mock: &MockApi) -> Bridge {
        let upstream = mock.url.trim_start_matches("http://").to_owned();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("a port for the bridge");
        let url = format!("http://{}", listener.local_addr().expect("its address"));
        listener.set_nonblocking(true).expect("non-blocking");
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("a runtime");
            runtime.block_on(async move {
                let listener = tokio::net::TcpListener::from_std(listener).expect("a tokio listener");
                loop {
                    let Ok((conn, _)) = listener.accept().await else { continue };
                    let upstream = upstream.clone();
                    tokio::spawn(async move {
                        let service = hyper::service::service_fn(move |req| handle(req, upstream.clone()));
                        let _ = hyper::server::conn::http2::Builder::new(TokioExecutor::new()).serve_connection(TokioIo::new(conn), service).await;
                    });
                }
            });
        });
        Bridge { url }
    }
}

/// A gRPC answer's body: its frames, then its trailers or an error.
pub struct Answer {
    frames: VecDeque<Result<Frame<Bytes>, std::io::Error>>,
}

impl Body for Answer {
    type Data = Bytes;
    type Error = std::io::Error;

    fn poll_frame(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        Poll::Ready(self.get_mut().frames.pop_front())
    }
}

fn trailers(code: u32, message: &str) -> Frame<Bytes> {
    let mut map = hyper::HeaderMap::new();
    map.insert("grpc-status", code.to_string().parse().unwrap());
    if !message.is_empty() {
        map.insert("grpc-message", percent_encode(message).parse().unwrap());
    }
    Frame::trailers(map)
}

fn percent_encode(text: &str) -> String {
    text.bytes().map(|b| if (0x20..0x7f).contains(&b) && b != b'%' { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// The gRPC status for a refusal by HTTP status, and its message.
pub fn grpc_status(http: u16, message: &str) -> (u32, String) {
    match http {
        401 => (16, message.into()),
        402 => (9, format!("payment required: {message}")),
        403 => (7, message.into()),
        404 => (5, message.into()),
        409 => (6, message.into()),
        429 => (8, message.into()),
        500 => (13, message.into()),
        502 | 503 => (14, message.into()),
        504 => (4, message.into()),
        _ => (2, message.into()),
    }
}

async fn handle(req: Request<Incoming>, upstream: String) -> Result<Response<Answer>, std::convert::Infallible> {
    use http_body_util::BodyExt;
    let path = req.uri().path().to_owned();
    let headers: Vec<(String, String)> = req
        .headers()
        .iter()
        .filter(|(k, _)| !matches!(k.as_str(), "content-length" | "te" | "host" | "connection"))
        .map(|(k, v)| (k.as_str().to_owned(), v.to_str().unwrap_or("").to_owned()))
        .collect();
    let body = req.into_body().collect().await.map(|c| c.to_bytes()).unwrap_or_default();
    // One request message: its frame taken off.
    let message = if body.len() >= 5 { body[5..].to_vec() } else { Vec::new() };
    let answered = tokio::task::spawn_blocking(move || http1_post(&upstream, &path, &headers, &message)).await.unwrap_or_else(|_| Err("the stand-in failed".into()));
    let mut frames = VecDeque::new();
    match answered {
        Ok((status, body)) if (200..300).contains(&status) => {
            if !body.is_empty() {
                frames.push_back(Ok(Frame::data(Bytes::from(body))));
            }
            frames.push_back(Ok(trailers(0, "")));
        }
        Ok((status, body)) => {
            let parsed: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            let said = parsed["error"]["message"].as_str().unwrap_or("refused").to_owned();
            let (code, message) = grpc_status(status, &said);
            frames.push_back(Ok(trailers(code, &message)));
        }
        Err(why) => frames.push_back(Err(std::io::Error::other(why))),
    }
    let res = Response::builder().status(200).header("content-type", "application/grpc").body(Answer { frames }).unwrap();
    Ok(res)
}

/// One request to the HTTP/1.1 mock: its status and whole body, or why
/// there was no whole answer.
fn http1_post(addr: &str, path: &str, headers: &[(String, String)], body: &[u8]) -> Result<(u16, Vec<u8>), String> {
    let mut conn = TcpStream::connect(addr).map_err(|e| e.to_string())?;
    let mut head = format!("POST {path} HTTP/1.1\r\nHost: {addr}\r\nContent-Length: {}\r\nConnection: close\r\n", body.len());
    for (k, v) in headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    conn.write_all(head.as_bytes()).map_err(|e| e.to_string())?;
    conn.write_all(body).map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(conn);
    let mut line = String::new();
    if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
        return Err("closed with no answer".into());
    }
    let status: u16 = line.split_whitespace().nth(1).and_then(|s| s.parse().ok()).ok_or("no status")?;
    let mut len = 0usize;
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h).map_err(|e| e.to_string())? == 0 {
            return Err("cut short in its headers".into());
        }
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                len = v.trim().parse().unwrap_or(0);
            }
        }
    }
    let mut out = vec![0; len];
    reader.read_exact(&mut out).map_err(|_| "cut short".to_owned())?;
    Ok((status, out))
}
