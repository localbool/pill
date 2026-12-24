use super::*;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

// ---------------------------------------------------------------------------
// Pure parts

#[test]
fn ranges_parse_as_the_contract_says() {
    let size = 1000;
    for (header, want) in [
        ("bytes=0-1", Range::Partial(0, 1)),
        ("bytes=0-", Range::Partial(0, 999)),
        ("bytes=100-", Range::Partial(100, 999)),
        ("bytes=-500", Range::Partial(500, 999)),
        ("bytes=-5000", Range::Partial(0, 999)),
        ("bytes=-0", Range::Unsatisfiable),
        ("bytes=5-2", Range::Unsatisfiable),
        ("bytes=1000-", Range::Unsatisfiable),
        ("bytes=1000-1001", Range::Unsatisfiable),
        ("bytes=999-999", Range::Partial(999, 999)),
        ("bytes=10-99999999999", Range::Partial(10, 999)),
        ("bytes=0-1, 5-9", Range::Partial(0, 1)),
        ("  BYTES=2-3 ", Range::Partial(2, 3)),
        ("items=0-1", Range::Full),
        ("bytes=", Range::Unsatisfiable),
        ("bytes=-", Range::Unsatisfiable),
        ("bytes=a-b", Range::Unsatisfiable),
        ("bytes=+1-2", Range::Unsatisfiable),
        ("bytes=1 -2", Range::Unsatisfiable),
        ("bytes=99999999999999999999-", Range::Unsatisfiable),
    ] {
        assert_eq!(parse_range(header, size), want, "{header}");
    }
    for header in ["bytes=0-1", "bytes=0-", "bytes=-1"] {
        assert_eq!(parse_range(header, 0), Range::Unsatisfiable, "{header} on an empty file");
    }
    assert_eq!(parse_range("items=0-1", 0), Range::Full);
}

#[test]
fn the_accept_key_is_rfc_6455s() {
    assert_eq!(accept_key("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    assert_eq!(hex(&sha1(b"abc")), "a9993e364706816aba3e25717850c26c9cd0d89d");
    assert_eq!(hex(&sha1(b"")), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
    assert_eq!(hex(&sha1(&[b'a'; 1000])), "291e9a6c66994949b57ba5e650361e98fc36b1ba");
    for (raw, b64) in [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foobar", "Zm9vYmFy")] {
        assert_eq!(base64(raw.as_bytes()), b64);
    }
}

#[test]
fn tokens_compare_whole() {
    assert!(constant_time_eq(b"abcd", b"abcd"));
    assert!(!constant_time_eq(b"abce", b"abcd"));
    assert!(!constant_time_eq(b"abc", b"abcd"));
    assert!(!constant_time_eq(b"abcde", b"abcd"));
    assert!(!constant_time_eq(b"", b"abcd"));
}

/// The token with its last hex digit changed: same length, never equal.
fn wrong_token(token: &str) -> String {
    let last = if token.ends_with('0') { '1' } else { '0' };
    format!("{}{last}", &token[..token.len() - 1])
}

#[test]
fn a_wrong_token_always_differs() {
    assert_eq!(wrong_token("ab0"), "ab1");
    assert_eq!(wrong_token("ab7"), "ab0");
}

/// A client frame, masked as a browser sends it.
fn client_frame(fin: bool, opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mask = [0x37, 0xfa, 0x21, 0x3d];
    let mut out = vec![if fin { 0x80 } else { 0 } | opcode];
    match payload.len() {
        len if len < 126 => out.push(0x80 | len as u8),
        len if len <= 0xffff => {
            out.push(0x80 | 126);
            out.extend_from_slice(&(len as u16).to_be_bytes());
        }
        len => {
            out.push(0x80 | 127);
            out.extend_from_slice(&(len as u64).to_be_bytes());
        }
    }
    out.extend_from_slice(&mask);
    out.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
    out
}

#[test]
fn frames_decode_with_every_length_form() {
    for len in [0usize, 5, 125, 126, 300, 65535, 65536, 70000] {
        let payload: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
        let bytes = client_frame(true, 0x2, &payload);
        let (frame, used) = parse_frame(&bytes, MAX_WS_MESSAGE).unwrap().unwrap();
        assert_eq!(used, bytes.len(), "{len}");
        assert_eq!(frame, Frame { fin: true, opcode: 0x2, payload }, "{len}");
        // Every prefix is "not yet".
        for cut in [0, 1, bytes.len() / 2, bytes.len() - 1] {
            assert_eq!(parse_frame(&bytes[..cut], MAX_WS_MESSAGE), Ok(None), "{len} cut at {cut}");
        }
    }
    let (frame, _) = parse_frame(&client_frame(false, 0x1, b"hel"), MAX_WS_MESSAGE).unwrap().unwrap();
    assert!(!frame.fin);
    assert_eq!(frame.payload, b"hel");
}

#[test]
fn bad_frames_close_the_bridge() {
    // Not masked.
    assert_eq!(parse_frame(&[0x81, 0x02, b'h', b'i'], MAX_WS_MESSAGE), Err(1002));
    // A reserved bit.
    let mut rsv = client_frame(true, 0x1, b"hi");
    rsv[0] |= 0x40;
    assert_eq!(parse_frame(&rsv, MAX_WS_MESSAGE), Err(1002));
    // An unknown opcode.
    assert_eq!(parse_frame(&client_frame(true, 0x3, b""), MAX_WS_MESSAGE), Err(1002));
    // A fragmented or long control frame.
    assert_eq!(parse_frame(&client_frame(false, 0x9, b""), MAX_WS_MESSAGE), Err(1002));
    assert_eq!(parse_frame(&client_frame(true, 0x9, &[0; 126]), MAX_WS_MESSAGE), Err(1002));
    // The 64-bit length's top bit.
    let mut huge = vec![0x82, 0x80 | 127];
    huge.extend_from_slice(&(1u64 << 63).to_be_bytes());
    assert_eq!(parse_frame(&huge, MAX_WS_MESSAGE), Err(1002));
    // Over the size cap, said before it arrives.
    let mut big = vec![0x82, 0x80 | 127];
    big.extend_from_slice(&((MAX_WS_MESSAGE as u64) + 1).to_be_bytes());
    assert_eq!(parse_frame(&big, MAX_WS_MESSAGE), Err(1009));
}

#[test]
fn server_frames_are_unmasked_with_the_right_length() {
    assert_eq!(encode_frame(0x1, b"hi"), [0x81, 2, b'h', b'i']);
    let mid = encode_frame(0x2, &[7; 300]);
    assert_eq!(&mid[..4], &[0x82, 126, 1, 44]);
    assert_eq!(mid.len(), 304);
    let big = encode_frame(0x2, &[7; 70000]);
    assert_eq!(&big[..2], &[0x82, 127]);
    assert_eq!(u64::from_be_bytes(big[2..10].try_into().unwrap()), 70000);
    assert_eq!(close_frame(Some(1001)), [0x88, 2, 0x03, 0xe9]);
    assert_eq!(close_frame(None), [0x88, 0]);
}

#[test]
fn heads_and_bodies_are_byte_exact() {
    assert_eq!(
        media_head(206, "video/mp4", 2, Some((0, 1, 1000))),
        "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 2\r\nContent-Range: bytes 0-1/1000\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: sandbox\r\nConnection: close\r\n\r\n"
    );
    // Only media heads carry the sandbox (a page registered as text/html is
    // never a live page on the proxy's origin).
    assert!(!String::from_utf8(simple_response(404, "")).unwrap().contains("Content-Security-Policy"));
    assert_eq!(
        String::from_utf8(simple_response(416, "Content-Range: bytes */1000\r\n")).unwrap(),
        "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */1000\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
    );
    assert_eq!(range_json(7, "ab_1", 0, 524287), r#"{"op":"range","reqId":7,"streamId":"ab_1","start":0,"end":524287}"#);
    assert_eq!(cancel_json(7), r#"{"op":"cancel","reqId":7}"#);
}

#[test]
fn stream_ids_and_types_are_checked() {
    assert!(valid_stream_id("0123abcdEF_-"));
    assert!(!valid_stream_id(""));
    assert!(!valid_stream_id("a/b"));
    assert!(!valid_stream_id("a\"b"));
    assert!(!valid_stream_id(&"a".repeat(129)));
    assert!(valid_mime("video/mp4; codecs=\"avc1\""));
    assert!(!valid_mime("video/mp4\r\nSet-Cookie: x"));
    assert!(!valid_mime(""));
}

// ---------------------------------------------------------------------------
// The command and its grant

#[test]
fn the_capability_names_the_hubs_origin_the_main_window_and_this_command_alone() {
    let text = capability(7420);
    let cap: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(cap["identifier"], "media-proxy-7420");
    assert_eq!(cap["local"], false);
    // The main window and its pop-outs (`windows`, Wave N3): a popped-out audio or video file streams through it too.
    assert_eq!(cap["windows"], serde_json::json!(["main", crate::windows::POPOUT_GLOB]));
    assert_eq!(cap["remote"]["urls"], serde_json::json!(["http://127.0.0.1:7420"]));
    assert_eq!(cap["permissions"], serde_json::json!(["allow-media-proxy-info"]));
    let parsed: tauri::utils::acl::capability::CapabilityFile = text.parse().unwrap();
    assert!(matches!(parsed, tauri::utils::acl::capability::CapabilityFile::Capability(_)));
    let manifests: serde_json::Value = serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/acl-manifests.json"))).unwrap();
    assert_eq!(manifests["__app-acl__"]["permissions"]["allow-media-proxy-info"]["commands"]["allow"], serde_json::json!([COMMAND]));
    let build = include_str!("../../build.rs");
    let main = include_str!("../main.rs");
    assert!(build.contains(&format!("\"{COMMAND}\"")));
    assert!(main.contains(&format!("fn {COMMAND}(")));
    let handler = &main[main.find("generate_handler![").unwrap()..];
    let handler = &handler[..handler.find(']').unwrap()];
    assert!(handler.split([',', '[', '\n', '\r']).any(|name| name.trim() == COMMAND));
    // No static capability grants it.
    let embedded: std::collections::BTreeMap<String, tauri::utils::acl::capability::Capability> = serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/capabilities.json"))).unwrap();
    for (identifier, cap) in &embedded {
        assert!(!serde_json::to_string(&cap.permissions).unwrap().contains("media-proxy"), "{identifier}");
    }
}

#[test]
fn nothing_here_writes_to_a_log() {
    let this = include_str!("../media_proxy.rs");
    let code = &this[..this.find("#[cfg(test)]").unwrap()];
    for logs in ["eprintln!", "println!", "dbg!", "log::", "tracing::"] {
        assert!(!code.contains(logs), "{logs}");
    }
}

// ---------------------------------------------------------------------------
// Over real loopback sockets

fn run<F: Future<Output = ()>>(test: F) {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(async {
        tokio::time::timeout(Duration::from_secs(30), test).await.expect("the test took too long");
    });
}

struct Response {
    status: u16,
    head: String,
    body: Vec<u8>,
}

impl Response {
    fn header(&self, name: &str) -> Option<&str> {
        self.head.split("\r\n").skip(1).filter_map(|l| l.split_once(':')).find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim())
    }
}

async fn read_response(stream: &mut TcpStream) -> Response {
    let mut all = Vec::new();
    stream.read_to_end(&mut all).await.unwrap();
    let at = all.windows(4).position(|w| w == b"\r\n\r\n").expect("a head");
    let head = String::from_utf8(all[..at].to_vec()).unwrap();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    Response { status, head, body: all[at + 4..].to_vec() }
}

async fn send(port: u16, request: &str) -> TcpStream {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    stream
}

async fn get(port: u16, path: &str, extra: &str) -> TcpStream {
    send(port, &format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{extra}\r\n")).await
}

/// The page's end of the bridge.
struct Page {
    stream: TcpStream,
    buf: Vec<u8>,
}

impl Page {
    async fn connect(port: u16, token: &str) -> Page {
        let mut stream = send(port, &format!("GET /bridge?t={token} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: keep-alive, Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n")).await;
        let mut buf = Vec::new();
        let mut chunk = [0u8; 1024];
        let at = loop {
            if let Some(at) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break at;
            }
            let n = stream.read(&mut chunk).await.unwrap();
            assert!(n > 0, "the bridge closed during the handshake");
            buf.extend_from_slice(&chunk[..n]);
        };
        let head = String::from_utf8(buf[..at].to_vec()).unwrap();
        assert!(head.starts_with("HTTP/1.1 101 Switching Protocols\r\n"), "{head}");
        assert!(head.contains("\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="), "{head}");
        Page { stream, buf: buf[at + 4..].to_vec() }
    }

    async fn raw(&mut self, bytes: &[u8]) {
        self.stream.write_all(bytes).await.unwrap();
    }

    async fn text(&mut self, text: &str) {
        self.raw(&client_frame(true, 0x1, text.as_bytes())).await;
    }

    async fn bytes(&mut self, req: u32, bytes: &[u8]) {
        let mut payload = req.to_be_bytes().to_vec();
        payload.extend_from_slice(bytes);
        self.raw(&client_frame(true, 0x2, &payload)).await;
    }

    /// The next server frame: its opcode and payload (`None` at the end).
    async fn frame(&mut self) -> Option<(u8, Vec<u8>)> {
        server_frame(&mut self.stream, &mut self.buf).await
    }

    async fn json(&mut self) -> serde_json::Value {
        let (opcode, payload) = tokio::time::timeout(Duration::from_secs(5), self.frame()).await.expect("a frame in time").expect("a frame");
        assert_eq!(opcode, 0x1, "a text frame");
        serde_json::from_slice(&payload).unwrap()
    }

    /// Waits until the proxy has handled everything sent before.
    async fn sync(&mut self) {
        self.raw(&client_frame(true, 0x9, b"sync")).await;
        assert_eq!(self.frame().await, Some((0xA, b"sync".to_vec())));
    }

    async fn register(&mut self, id: &str, size: u64, mime: &str) {
        self.text(&format!(r#"{{"op":"register","streamId":"{id}","size":{size},"mime":"{mime}"}}"#)).await;
        self.sync().await;
    }
}

/// The next server frame read off `read` (what is left over stays in `buf`).
async fn server_frame<R: tokio::io::AsyncRead + Unpin>(read: &mut R, buf: &mut Vec<u8>) -> Option<(u8, Vec<u8>)> {
    let mut chunk = [0u8; 4096];
    loop {
        if buf.len() >= 2 {
            let (b0, b1) = (buf[0], buf[1]);
            assert_eq!(b1 & 0x80, 0, "server frames are not masked");
            let (len, at) = match b1 & 0x7f {
                126 if buf.len() >= 4 => (u16::from_be_bytes([buf[2], buf[3]]) as usize, 4),
                127 if buf.len() >= 10 => (u64::from_be_bytes(buf[2..10].try_into().unwrap()) as usize, 10),
                126 | 127 => (usize::MAX, 0),
                len => (len as usize, 2),
            };
            if len != usize::MAX && buf.len() >= at + len {
                let payload = buf[at..at + len].to_vec();
                buf.drain(..at + len);
                return Some((b0 & 0x0f, payload));
            }
        }
        let n = read.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

fn file(size: usize) -> Vec<u8> {
    (0..size).map(|i| (i * 7 % 256) as u8).collect()
}

async fn proxy() -> (u16, String) {
    let info = MediaProxy::start().await.unwrap().info();
    assert_eq!(info.token.len(), 64);
    assert!(info.token.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
    (info.port, info.token)
}

#[test]
fn a_wrong_or_missing_token_is_403_everywhere() {
    run(async {
        let (port, token) = proxy().await;
        let mut page = Page::connect(port, &token).await;
        page.register("s1", 10, "video/mp4").await;
        let wrong = wrong_token(&token);
        assert_ne!(wrong, token);
        for path in ["/m/s1".to_owned(), "/m/s1?t=".to_owned(), format!("/m/s1?t={wrong}"), format!("/m/s1?t={token}x"), format!("/m/s1?x={token}"), "/nothing".to_owned()] {
            let mut stream = get(port, &path, "").await;
            assert_eq!(read_response(&mut stream).await.status, 403, "{path}");
        }
        let mut upgrade = send(port, &format!("GET /bridge?t={wrong} HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n")).await;
        let answer = read_response(&mut upgrade).await;
        assert_eq!(answer.status, 403);
        assert_eq!(answer.header("Content-Length"), Some("0"));
        assert_eq!(answer.header("Connection"), Some("close"));
        // The right token elsewhere: not found, and a bridge that is no upgrade.
        let mut stream = get(port, &format!("/m/unknown?t={token}"), "").await;
        assert_eq!(read_response(&mut stream).await.status, 404);
        let mut stream = get(port, &format!("/other?t={token}"), "").await;
        assert_eq!(read_response(&mut stream).await.status, 404);
        let mut stream = get(port, &format!("/bridge?t={token}"), "").await;
        assert_eq!(read_response(&mut stream).await.status, 400);
        let mut stream = send(port, &format!("POST /m/s1?t={token} HTTP/1.1\r\n\r\n")).await;
        let answer = read_response(&mut stream).await;
        assert_eq!(answer.status, 405);
        assert_eq!(answer.header("Allow"), Some("GET, HEAD"));
        let mut stream = send(port, "garbage\r\n\r\n").await;
        assert_eq!(read_response(&mut stream).await.status, 400);
    });
}

#[test]
fn head_answers_at_once_with_every_header() {
    run(async {
        let (port, token) = proxy().await;
        let mut page = Page::connect(port, &token).await;
        page.register("s1", 123456, "video/mp4").await;
        let mut stream = send(port, &format!("HEAD /m/s1?t={token} HTTP/1.1\r\nRange: bytes=0-1\r\n\r\n")).await;
        let answer = read_response(&mut stream).await;
        assert_eq!(answer.status, 200);
        assert!(answer.body.is_empty());
        for (name, value) in [("Content-Length", "123456"), ("Content-Type", "video/mp4"), ("Accept-Ranges", "bytes"), ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"), ("Content-Security-Policy", "sandbox"), ("Connection", "close")] {
            assert_eq!(answer.header(name), Some(value), "{name}");
        }
        // A bad type is replaced, not passed on.
        page.text(r#"{"op":"register","streamId":"s2","size":5,"mime":"text/html\r\nX: y"}"#).await;
        page.sync().await;
        let mut stream = send(port, &format!("HEAD /m/s2?t={token} HTTP/1.1\r\n\r\n")).await;
        assert_eq!(read_response(&mut stream).await.header("Content-Type"), Some("application/octet-stream"));
    });
}

/// A GET the page answers with `content` in `pieces` frames.
async fn served(port: u16, token: &str, page: &mut Page, content: &[u8], range: Option<&str>, pieces: usize) -> (Response, serde_json::Value) {
    let extra = range.map(|r| format!("Range: {r}\r\n")).unwrap_or_default();
    let mut stream = get(port, &format!("/m/s1?t={token}"), &extra).await;
    let ask = page.json().await;
    assert_eq!(ask["op"], "range");
    assert_eq!(ask["streamId"], "s1");
    let (req, start, end) = (ask["reqId"].as_u64().unwrap() as u32, ask["start"].as_u64().unwrap() as usize, ask["end"].as_u64().unwrap() as usize);
    let wanted = &content[start..=end];
    let step = wanted.len().div_ceil(pieces).max(1);
    for piece in wanted.chunks(step) {
        page.bytes(req, piece).await;
    }
    page.text(&format!(r#"{{"op":"end","reqId":{req}}}"#)).await;
    (read_response(&mut stream).await, ask)
}

#[test]
fn ranges_are_asked_of_the_page_and_streamed_back() {
    run(async {
        let (port, token) = proxy().await;
        let content = file(200_000);
        let mut page = Page::connect(port, &token).await;
        page.register("s1", content.len() as u64, "video/mp4").await;

        // The player's first probe.
        let (answer, ask) = served(port, &token, &mut page, &content, Some("bytes=0-1"), 1).await;
        assert_eq!((ask["start"].as_u64(), ask["end"].as_u64()), (Some(0), Some(1)));
        assert_eq!(ask.as_object().unwrap().len(), 5);
        assert_eq!(answer.status, 206);
        assert_eq!(answer.header("Content-Range"), Some("bytes 0-1/200000"));
        assert_eq!(answer.header("Content-Length"), Some("2"));
        for (name, value) in [("Content-Type", "video/mp4"), ("Accept-Ranges", "bytes"), ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"), ("Content-Security-Policy", "sandbox"), ("Connection", "close")] {
            assert_eq!(answer.header(name), Some(value), "{name}");
        }
        assert_eq!(answer.body, &content[..2]);

        // From an offset to the end, in several frames (16- and 64-bit lengths).
        let (answer, ask) = served(port, &token, &mut page, &content, Some("bytes=100000-"), 3).await;
        assert_eq!((ask["start"].as_u64(), ask["end"].as_u64()), (Some(100000), Some(199999)));
        assert_eq!(answer.status, 206);
        assert_eq!(answer.header("Content-Range"), Some("bytes 100000-199999/200000"));
        assert_eq!(answer.body, &content[100000..]);

        // The last bytes (the `moov` at the end).
        let (answer, ask) = served(port, &token, &mut page, &content, Some("bytes=-300"), 2).await;
        assert_eq!((ask["start"].as_u64(), ask["end"].as_u64()), (Some(199700), Some(199999)));
        assert_eq!(answer.header("Content-Range"), Some("bytes 199700-199999/200000"));
        assert_eq!(answer.body, &content[199700..]);

        // An end past the file is clamped.
        let (answer, ask) = served(port, &token, &mut page, &content, Some("bytes=199990-500000"), 1).await;
        assert_eq!(ask["end"].as_u64(), Some(199999));
        assert_eq!(answer.body, &content[199990..]);

        // No range: the whole file, 200.
        let (answer, ask) = served(port, &token, &mut page, &content, None, 5).await;
        assert_eq!((ask["start"].as_u64(), ask["end"].as_u64()), (Some(0), Some(199999)));
        assert_eq!(answer.status, 200);
        assert_eq!(answer.header("Content-Range"), None);
        assert_eq!(answer.header("Content-Length"), Some("200000"));
        assert_eq!(answer.body, content);

        // Request ids grow.
        let (_, next) = served(port, &token, &mut page, &content, Some("bytes=0-0"), 1).await;
        assert!(next["reqId"].as_u64() > ask["reqId"].as_u64());
    });
}

#[test]
fn unsatisfiable_ranges_and_empty_files_never_reach_the_page() {
    run(async {
        let (port, token) = proxy().await;
        let mut page = Page::connect(port, &token).await;
        page.register("s1", 1000, "video/mp4").await;
        page.register("empty", 0, "video/mp4").await;
        for range in ["bytes=1000-", "bytes=5-2", "bytes=-0", "bytes=x"] {
            let mut stream = get(port, &format!("/m/s1?t={token}"), &format!("Range: {range}\r\n")).await;
            let answer = read_response(&mut stream).await;
            assert_eq!(answer.status, 416, "{range}");
            assert_eq!(answer.header("Content-Range"), Some("bytes */1000"), "{range}");
            assert_eq!(answer.header("Content-Length"), Some("0"));
        }
        let mut stream = get(port, &format!("/m/empty?t={token}"), "").await;
        let answer = read_response(&mut stream).await;
        assert_eq!(answer.status, 200);
        assert_eq!(answer.header("Content-Length"), Some("0"));
        assert!(answer.body.is_empty());
        // Nothing was asked of the page.
        page.sync().await;
        assert!(page.buf.is_empty());
    });
}

#[test]
fn the_pages_errors_become_the_answer() {
    run(async {
        let (port, token) = proxy().await;
        let mut page = Page::connect(port, &token).await;
        page.register("s1", 1000, "video/mp4").await;
        for (status, want) in [(404, 404), (503, 503), (42, 502), (700, 502)] {
            let mut stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-9\r\n").await;
            let req = page.json().await["reqId"].clone();
            page.text(&format!(r#"{{"op":"error","reqId":{req},"status":{status},"message":"no"}}"#)).await;
            assert_eq!(read_response(&mut stream).await.status, want, "{status}");
        }
        // An end before any byte.
        let mut stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-9\r\n").await;
        let req = page.json().await["reqId"].as_u64().unwrap() as u32;
        page.text(&format!(r#"{{"op":"end","reqId":{req}}}"#)).await;
        assert_eq!(read_response(&mut stream).await.status, 502);
        // An end too early, after some bytes: the body stops short.
        let mut stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-9\r\n").await;
        let req = page.json().await["reqId"].as_u64().unwrap() as u32;
        page.bytes(req, b"abc").await;
        page.text(&format!(r#"{{"op":"end","reqId":{req}}}"#)).await;
        let answer = read_response(&mut stream).await;
        assert_eq!(answer.status, 206);
        assert_eq!(answer.header("Content-Length"), Some("10"));
        assert_eq!(answer.body, b"abc");
        // Bytes past the range are dropped.
        let mut stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-3\r\n").await;
        let req = page.json().await["reqId"].as_u64().unwrap() as u32;
        page.bytes(req, b"abcdefgh").await;
        assert_eq!(read_response(&mut stream).await.body, b"abcd");
        // Unknown ops and ids are ignored, the bridge stays.
        page.text(r#"{"op":"what"}"#).await;
        page.text("not json").await;
        page.bytes(999_999, b"x").await;
        page.text(r#"{"op":"end","reqId":424242}"#).await;
        page.sync().await;
    });
}

#[test]
fn a_player_that_leaves_cancels_at_once() {
    run(async {
        let (port, token) = proxy().await;
        let mut page = Page::connect(port, &token).await;
        page.register("s1", 1_000_000, "video/mp4").await;
        // Before any byte.
        let stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-\r\n").await;
        let req = page.json().await["reqId"].clone();
        drop(stream);
        let cancel = page.json().await;
        assert_eq!(cancel.to_string(), format!(r#"{{"op":"cancel","reqId":{req}}}"#));
        // Midway through.
        let mut stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-\r\n").await;
        let req = page.json().await["reqId"].as_u64().unwrap() as u32;
        page.bytes(req, &[1; 1000]).await;
        let mut first = [0u8; 64];
        let _ = stream.read(&mut first).await.unwrap();
        drop(stream);
        let cancel = page.json().await;
        assert_eq!(cancel["op"], "cancel");
        assert_eq!(cancel["reqId"].as_u64(), Some(req as u64));
        // Bytes still on their way are dropped quietly.
        page.bytes(req, &[2; 1000]).await;
        page.sync().await;
    });
}

#[test]
fn a_page_without_a_bridge_gets_503_and_a_new_bridge_takes_over() {
    run(async {
        let (port, token) = proxy().await;
        let mut old = Page::connect(port, &token).await;
        old.register("s1", 1000, "video/mp4").await;
        let mut stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-9\r\n").await;
        let _ = old.json().await;
        // A new bridge: the old one is closed (1001) and its reads fail.
        let mut page = Page::connect(port, &token).await;
        assert_eq!(read_response(&mut stream).await.status, 502);
        assert_eq!(old.frame().await, Some((0x8, 1001u16.to_be_bytes().to_vec())));
        // Registrations stay.
        let mut stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-1\r\n").await;
        let req = page.json().await["reqId"].as_u64().unwrap() as u32;
        page.bytes(req, b"ok").await;
        assert_eq!(read_response(&mut stream).await.body, b"ok");
        // The page leaves: its close is echoed, and nothing serves.
        page.raw(&client_frame(true, 0x8, &1000u16.to_be_bytes())).await;
        assert_eq!(page.frame().await, Some((0x8, 1000u16.to_be_bytes().to_vec())));
        let mut status = 0;
        for _ in 0..50 {
            let mut stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-1\r\n").await;
            status = read_response(&mut stream).await.status;
            if status == 503 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(status, 503);
    });
}

#[test]
fn fragments_pings_and_bad_frames_on_the_bridge() {
    run(async {
        let (port, token) = proxy().await;
        let mut page = Page::connect(port, &token).await;
        // A register in three fragments with a ping between.
        let text = br#"{"op":"register","streamId":"frag","size":10,"mime":"audio/mpeg"}"#;
        page.raw(&client_frame(false, 0x1, &text[..10])).await;
        page.raw(&client_frame(true, 0x9, b"p")).await;
        page.raw(&client_frame(false, 0x0, &text[10..30])).await;
        page.raw(&client_frame(true, 0x0, &text[30..])).await;
        assert_eq!(page.frame().await, Some((0xA, b"p".to_vec())));
        page.sync().await;
        let mut stream = send(port, &format!("HEAD /m/frag?t={token} HTTP/1.1\r\n\r\n")).await;
        assert_eq!(read_response(&mut stream).await.header("Content-Type"), Some("audio/mpeg"));
        // A frame that is not masked ends the bridge with 1002.
        page.raw(&[0x81, 0x02, b'h', b'i']).await;
        assert_eq!(page.frame().await, Some((0x8, 1002u16.to_be_bytes().to_vec())));
        assert_eq!(page.frame().await, None);
    });
}

#[test]
fn the_oldest_stream_is_evicted_past_the_cap() {
    run(async {
        let (port, token) = proxy().await;
        let mut page = Page::connect(port, &token).await;
        for i in 0..=MAX_STREAMS {
            page.text(&format!(r#"{{"op":"register","streamId":"s{i}","size":10,"mime":"video/mp4"}}"#)).await;
        }
        page.sync().await;
        let mut stream = send(port, &format!("HEAD /m/s0?t={token} HTTP/1.1\r\n\r\n")).await;
        assert_eq!(read_response(&mut stream).await.status, 404);
        let mut stream = send(port, &format!("HEAD /m/s{MAX_STREAMS}?t={token} HTTP/1.1\r\n\r\n")).await;
        assert_eq!(read_response(&mut stream).await.status, 200);
        // Unregistering fails its reads, telling the page.
        let mut stream = get(port, &format!("/m/s1?t={token}"), "").await;
        let req = page.json().await["reqId"].clone();
        page.text(r#"{"op":"unregister","streamId":"s1"}"#).await;
        assert_eq!(page.json().await.to_string(), format!(r#"{{"op":"cancel","reqId":{req}}}"#));
        assert_eq!(read_response(&mut stream).await.status, 502);
    });
}

#[test]
fn reads_in_flight_are_capped() {
    run(async {
        let (port, token) = proxy().await;
        let mut page = Page::connect(port, &token).await;
        page.register("s1", 1000, "video/mp4").await;
        let mut open = Vec::new();
        for _ in 0..MAX_ACTIVE_REQUESTS {
            open.push(get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-1\r\n").await);
            let _ = page.json().await;
        }
        let mut stream = get(port, &format!("/m/s1?t={token}"), "Range: bytes=0-1\r\n").await;
        assert_eq!(read_response(&mut stream).await.status, 503);
    });
}

#[test]
fn a_stalled_player_is_dropped_not_waited_on_forever() {
    run(async {
        let (port, token) = proxy().await;
        let size = 64 << 20;
        let mut page = Page::connect(port, &token).await;
        page.register("s1", size, "video/mp4").await;
        // A player that asks and then never reads.
        let _stalled = get(port, &format!("/m/s1?t={token}"), "").await;
        let req = page.json().await["reqId"].as_u64().unwrap() as u32;
        let piece = vec![0u8; 1 << 20];
        let started = std::time::Instant::now();
        let (mut read, mut write) = page.stream.into_split();
        let feeding = tokio::spawn(async move {
            for _ in 0..40 {
                let mut payload = req.to_be_bytes().to_vec();
                payload.extend_from_slice(&piece);
                if write.write_all(&client_frame(true, 0x2, &payload)).await.is_err() {
                    break;
                }
            }
            write
        });
        // The proxy gives up on it and tells the page.
        let mut buf = Vec::new();
        let mut chunk = [0u8; 256];
        let cancel = format!(r#"{{"op":"cancel","reqId":{req}}}"#);
        while !String::from_utf8_lossy(&buf).contains(&cancel) {
            let n = read.read(&mut chunk).await.unwrap();
            assert!(n > 0);
            buf.extend_from_slice(&chunk[..n]);
        }
        assert!(started.elapsed() >= STALL_TIMEOUT, "{:?}", started.elapsed());
        let _ = feeding.await;
    });
}

#[test]
fn a_new_range_releases_a_bridge_stalled_on_another() {
    run(async {
        let proxy = MediaProxy::start().await.unwrap();
        let Info { port, token } = proxy.info();
        let mut page = Page::connect(port, &token).await;
        page.register("s1", 64 << 20, "video/mp4").await;
        // A player that asks for everything and then never reads.
        let _stalled = get(port, &format!("/m/s1?t={token}"), "").await;
        let stalled = page.json().await["reqId"].as_u64().unwrap() as u32;
        let Page { stream, mut buf } = page;
        let (mut read, mut write) = stream.into_split();
        let feeding = tokio::spawn(async move {
            let piece = vec![0u8; 1 << 20];
            for _ in 0..40 {
                let mut payload = stalled.to_be_bytes().to_vec();
                payload.extend_from_slice(&piece);
                if write.write_all(&client_frame(true, 0x2, &payload)).await.is_err() {
                    break;
                }
            }
            write
        });
        // Until the bridge waits on it.
        let until = std::time::Instant::now() + Duration::from_secs(10);
        while proxy.shared.lock().paused_on != Some(stalled) {
            assert!(std::time::Instant::now() < until, "the bridge never waited on the stalled read");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        // The `moov` at the end: asked of the page, and the stalled read
        // given up at once, not after STALL_TIMEOUT.
        let asked_at = std::time::Instant::now();
        let mut moov = get(port, &format!("/m/s1?t={token}"), "Range: bytes=-300\r\n").await;
        let (mut moov_req, mut cancelled) = (None, false);
        while moov_req.is_none() || !cancelled {
            let (opcode, payload) = server_frame(&mut read, &mut buf).await.expect("a frame");
            assert_eq!(opcode, 0x1);
            let op: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            match op["op"].as_str() {
                Some("range") => {
                    assert_eq!((op["start"].as_u64(), op["end"].as_u64()), (Some((64 << 20) - 300), Some((64 << 20) - 1)));
                    moov_req = op["reqId"].as_u64();
                }
                Some("cancel") => {
                    assert_eq!(op["reqId"].as_u64(), Some(stalled as u64));
                    cancelled = true;
                }
                other => panic!("{other:?}"),
            }
        }
        assert!(asked_at.elapsed() < Duration::from_secs(1), "{:?}", asked_at.elapsed());
        assert_eq!(proxy.shared.lock().paused_on, None);
        // The bridge reads again: the new range is served.
        let mut write = feeding.await.unwrap();
        let mut payload = (moov_req.unwrap() as u32).to_be_bytes().to_vec();
        payload.extend_from_slice(&[9u8; 300]);
        write.write_all(&client_frame(true, 0x2, &payload)).await.unwrap();
        let answer = read_response(&mut moov).await;
        assert_eq!(answer.status, 206);
        assert_eq!(answer.header("Content-Range"), Some("bytes 67108564-67108863/67108864"));
        assert_eq!(answer.body, vec![9u8; 300]);
    });
}
