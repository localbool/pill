//! The media proxy: a loopback HTTP/1.1 server that lets the hub's page play a
//! file it reads over the relay (`pill.link`) as if it were a plain URL, with
//! `206 Partial Content`, so the WebView's player seeks and probes
//! (`Range: bytes=0-1`, the `moov` at the end) without the page downloading the
//! whole file first.
//!
//! The page is the source of the bytes. It opens one WebSocket to
//! `ws://127.0.0.1:<port>/bridge?t=<token>`, registers each stream
//! (`{"op":"register","streamId","size","mime"}`), and the player is given
//! `http://127.0.0.1:<port>/m/<streamId>?t=<token>`. Each `GET` the player
//! makes is asked of the page as `{"op":"range","reqId","streamId","start",
//! "end"}` (`end` inclusive); the page answers with binary frames
//! `[reqId: u32 BE][bytes]`, then `{"op":"end","reqId"}` or
//! `{"op":"error","reqId","status","message"}`. When the player drops a
//! connection the page is told at once (`{"op":"cancel","reqId"}`), so a seek
//! stops the old read.
//!
//! Bound to `127.0.0.1` alone, on a port the OS picks. Every request, the
//! WebSocket's included, carries the per-launch token (`?t=`), compared in
//! constant time; anything else is `403`. Nothing here is ever logged: not the
//! token, not a URL, not a byte. Registered streams, open connections and
//! reads in flight are capped. This is the shared media-proxy contract,
//! identical across the iOS and Android (`LoopbackMediaProxy`) and desktop shells.

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::Poll;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Notify, OnceCell};

/// Registered streams; one more evicts the oldest.
pub const MAX_STREAMS: usize = 64;
/// Reads asked of the page at once; one more is `503`.
pub const MAX_ACTIVE_REQUESTS: usize = 16;
/// Open connections, the bridge's included; one more is closed at once.
pub const MAX_CONNECTIONS: usize = 64;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const HEADER_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_WS_MESSAGE: usize = 16 << 20;
/// Bytes queued for one response before the bridge waits for it to drain.
const REQ_HIGH_WATER: usize = 4 << 20;
/// How long the bridge waits for one response to drain before failing it, so
/// a player holding a paused connection open never stalls the others.
const STALL_TIMEOUT: Duration = Duration::from_secs(2);
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/// The largest size a page may register: what a JS number holds exactly.
const MAX_SIZE: u64 = (1 << 53) - 1;

/// What the page is told: where the proxy listens and the token it needs.
#[derive(Clone, Debug, serde::Serialize)]
pub struct Info {
    pub port: u16,
    pub token: String,
}

static SHARED: std::sync::OnceLock<OnceCell<Info>> = std::sync::OnceLock::new();

/// The proxy of this process, started on the first ask (on the runtime the ask
/// runs on) and the same one after.
pub async fn shared() -> std::io::Result<Info> {
    SHARED.get_or_init(OnceCell::new).get_or_try_init(|| async { MediaProxy::start().await.map(|proxy| proxy.info()) }).await.cloned()
}

/// The command's permission, as tauri-build names it.
pub const COMMAND: &str = "media_proxy_info";

/// The IPC the `main` window and the pop-outs (`windows`) on the hub's page get
/// for the proxy, and nothing else: `media_proxy_info`, for exactly
/// `http://127.0.0.1:<port>`.
pub fn capability(port: u16) -> String {
    serde_json::json!({
        "identifier": format!("media-proxy-{port}"),
        "description": "The hub's own page may ask where the loopback media proxy listens.",
        "local": false,
        "remote": { "urls": [crate::script::origin(port)] },
        "windows": [crate::notify::MAIN, crate::windows::POPOUT_GLOB],
        "permissions": [format!("allow-{}", COMMAND.replace('_', "-"))],
    })
    .to_string()
}

/// Gives the hub's page the proxy's IPC, once per port.
pub fn allow_ipc<R: tauri::Runtime>(app: &tauri::AppHandle<R>, port: u16) -> Result<(), String> {
    use tauri::Manager;
    static ALLOWED: Mutex<Vec<u16>> = Mutex::new(Vec::new());
    let mut allowed = ALLOWED.lock().unwrap_or_else(|e| e.into_inner());
    if allowed.contains(&port) {
        return Ok(());
    }
    app.add_capability(capability(port)).map_err(|e| format!("the media proxy capability: {e}"))?;
    allowed.push(port);
    Ok(())
}

pub struct MediaProxy {
    port: u16,
    shared: Arc<Shared>,
}

impl MediaProxy {
    /// Binds `127.0.0.1:0` and serves on the current runtime.
    pub async fn start() -> std::io::Result<MediaProxy> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = listener.local_addr()?.port();
        let mut secret = [0u8; 32];
        getrandom::fill(&mut secret).map_err(|e| std::io::Error::other(e.to_string()))?;
        let shared = Arc::new(Shared { token: hex(&secret), state: Mutex::new(State::default()), connections: AtomicUsize::new(0) });
        tokio::spawn(accept_loop(listener, shared.clone()));
        Ok(MediaProxy { port, shared })
    }

    pub fn info(&self) -> Info {
        Info { port: self.port, token: self.shared.token.clone() }
    }
}

async fn accept_loop(listener: TcpListener, shared: Arc<Shared>) {
    loop {
        let socket = match listener.accept().await {
            Ok((socket, _)) => socket,
            Err(_) => {
                // Out of descriptors, or a connection reset before it was
                // taken: wait a little rather than spin.
                tokio::time::sleep(Duration::from_millis(50)).await;
                continue;
            }
        };
        if shared.connections.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            shared.connections.fetch_sub(1, Ordering::SeqCst);
            drop(socket);
            continue;
        }
        let guard = ConnectionSlot(shared.clone());
        tokio::spawn(async move {
            let shared = guard.0.clone();
            connection(shared, socket).await;
            drop(guard);
        });
    }
}

struct ConnectionSlot(Arc<Shared>);

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        self.0.connections.fetch_sub(1, Ordering::SeqCst);
    }
}

// ---------------------------------------------------------------------------
// Shared state

struct Shared {
    token: String,
    state: Mutex<State>,
    connections: AtomicUsize,
}

#[derive(Default)]
struct State {
    streams: HashMap<String, StreamInfo>,
    /// Stream ids, oldest registered first.
    order: VecDeque<String>,
    bridge: Option<BridgeLink>,
    requests: HashMap<u32, Pending>,
    /// The read the bridge is waiting on to drain, if any: a new read
    /// fails it at once rather than wait behind it (`ask`).
    paused_on: Option<u32>,
    next_req: u32,
    next_bridge: u64,
}

#[derive(Clone)]
struct StreamInfo {
    size: u64,
    mime: String,
}

struct BridgeLink {
    id: u64,
    tx: mpsc::UnboundedSender<Vec<u8>>,
}

/// A read asked of the page, its response not finished.
struct Pending {
    stream: String,
    bridge: u64,
    expected: u64,
    delivered: u64,
    tx: mpsc::UnboundedSender<Event>,
    flow: Arc<Flow>,
}

#[derive(Default)]
struct Flow {
    /// Bytes handed to the response but not yet written to its socket.
    queued: AtomicUsize,
    drained: Notify,
    /// Stop writing now (the player left, or it stalls the bridge).
    kill: Notify,
}

enum Event {
    Chunk(Vec<u8>),
    /// Every byte is there.
    Done,
    /// No more bytes: this status when nothing was sent yet, else a close.
    Fail(u16),
}

impl Shared {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn token_ok(&self, given: Option<&str>) -> bool {
        constant_time_eq(given.unwrap_or("").as_bytes(), self.token.as_bytes())
    }

    fn stream(&self, id: &str) -> Option<StreamInfo> {
        self.lock().streams.get(id).cloned()
    }

    /// Ends a pending read from outside its response: `kill` stops its writer
    /// at once (502 if nothing was sent), `cancel` tells the page.
    fn fail_request(state: &mut State, id: u32, cancel: bool) {
        if let Some(pending) = state.requests.remove(&id) {
            let _ = pending.tx.send(Event::Fail(502));
            pending.flow.kill.notify_one();
            pending.flow.drained.notify_waiters();
            if cancel {
                if let Some(bridge) = &state.bridge {
                    let _ = bridge.tx.send(text_frame(&cancel_json(id)));
                }
            }
        }
    }

    /// The player closed its connection (or a write to it failed).
    fn client_gone(&self, id: u32) {
        let mut state = self.lock();
        Self::fail_request(&mut state, id, true);
    }

    fn has_request(&self, id: u32) -> bool {
        self.lock().requests.contains_key(&id)
    }

    fn register(&self, id: String, size: u64, mime: String) {
        let mut state = self.lock();
        let state = &mut *state;
        if state.streams.contains_key(&id) {
            state.order.retain(|s| s != &id);
        }
        state.streams.insert(id.clone(), StreamInfo { size, mime });
        state.order.push_back(id);
        while state.order.len() > MAX_STREAMS {
            if let Some(oldest) = state.order.pop_front() {
                state.streams.remove(&oldest);
                Self::fail_stream(state, &oldest);
            }
        }
    }

    fn unregister(&self, id: &str) {
        let mut state = self.lock();
        let state = &mut *state;
        if state.streams.remove(id).is_some() {
            state.order.retain(|s| s != id);
        }
        Self::fail_stream(state, id);
    }

    fn fail_stream(state: &mut State, stream: &str) {
        let ids: Vec<u32> = state.requests.iter().filter(|(_, p)| p.stream == stream).map(|(id, _)| *id).collect();
        for id in ids {
            Self::fail_request(state, id, true);
        }
    }

    /// A new bridge: the old one is closed and what it was serving fails.
    fn attach_bridge(&self, tx: mpsc::UnboundedSender<Vec<u8>>) -> u64 {
        let mut state = self.lock();
        state.next_bridge += 1;
        let id = state.next_bridge;
        if let Some(old) = state.bridge.replace(BridgeLink { id, tx }) {
            let _ = old.tx.send(close_frame(Some(1001)));
        }
        Self::fail_bridge_requests(&mut state, None);
        id
    }

    fn detach_bridge(&self, id: u64) {
        let mut state = self.lock();
        if state.bridge.as_ref().is_some_and(|b| b.id == id) {
            state.bridge = None;
        }
        Self::fail_bridge_requests(&mut state, Some(id));
    }

    fn is_current_bridge(&self, id: u64) -> bool {
        self.lock().bridge.as_ref().is_some_and(|b| b.id == id)
    }

    /// Fails the reads of one bridge (or every read), telling no page.
    fn fail_bridge_requests(state: &mut State, bridge: Option<u64>) {
        let ids: Vec<u32> = state.requests.iter().filter(|(_, p)| bridge.is_none_or(|b| p.bridge == b)).map(|(id, _)| *id).collect();
        for id in ids {
            Self::fail_request(state, id, false);
        }
    }

    /// Asks the page for `[start, end]` of a stream: the request's id and
    /// what its response is fed from, or the status to answer with.
    fn ask(&self, stream: &str, start: u64, end: u64) -> Result<(u32, mpsc::UnboundedReceiver<Event>, Arc<Flow>), u16> {
        let mut state = self.lock();
        let state = &mut *state;
        let Some(bridge) = &state.bridge else { return Err(503) };
        if state.requests.len() >= MAX_ACTIVE_REQUESTS {
            return Err(503);
        }
        let mut id = state.next_req;
        loop {
            id = if id == u32::MAX { 1 } else { id + 1 };
            if !state.requests.contains_key(&id) {
                break;
            }
        }
        state.next_req = id;
        let (tx, rx) = mpsc::unbounded_channel();
        let flow = Arc::new(Flow::default());
        if bridge.tx.send(text_frame(&range_json(id, stream, start, end))).is_err() {
            return Err(503);
        }
        let bridge = bridge.id;
        state.requests.insert(id, Pending { stream: stream.to_owned(), bridge, expected: end - start + 1, delivered: 0, tx, flow: flow.clone() });
        // The bridge waits on a read the player is not taking: this one (a
        // seek, the `moov` at the end) must not wait behind it, so that one
        // is given up now, as its stall would be.
        if let Some(stalled) = state.paused_on.take() {
            Self::fail_request(state, stalled, true);
        }
        Ok((id, rx, flow))
    }

    /// Bytes from the page for a read; waits while its response is too far
    /// behind (backpressure on the page's socket), failing it after
    /// `STALL_TIMEOUT`.
    async fn chunk(&self, bridge: u64, id: u32, bytes: &[u8]) {
        let flow = {
            let mut state = self.lock();
            let Some(pending) = state.requests.get_mut(&id) else { return };
            if pending.bridge != bridge {
                return;
            }
            let take = (pending.expected - pending.delivered).min(bytes.len() as u64) as usize;
            if take == 0 {
                return;
            }
            pending.delivered += take as u64;
            pending.flow.queued.fetch_add(take, Ordering::SeqCst);
            let _ = pending.tx.send(Event::Chunk(bytes[..take].to_vec()));
            if pending.delivered == pending.expected {
                let _ = pending.tx.send(Event::Done);
                state.requests.remove(&id);
                return;
            }
            let flow = pending.flow.clone();
            if flow.queued.load(Ordering::SeqCst) <= REQ_HIGH_WATER {
                return;
            }
            state.paused_on = Some(id);
            flow
        };
        self.wait_to_drain(id, &flow).await;
        let mut state = self.lock();
        if state.paused_on == Some(id) {
            state.paused_on = None;
        }
    }

    /// Waits until a read is back under `REQ_HIGH_WATER` or is gone, failing
    /// it after `STALL_TIMEOUT`.
    async fn wait_to_drain(&self, id: u32, flow: &Flow) {
        let deadline = tokio::time::Instant::now() + STALL_TIMEOUT;
        loop {
            let drained = flow.drained.notified();
            let mut drained = std::pin::pin!(drained);
            drained.as_mut().enable();
            if flow.queued.load(Ordering::SeqCst) <= REQ_HIGH_WATER || !self.has_request(id) {
                return;
            }
            if tokio::time::timeout_at(deadline, drained).await.is_err() {
                let mut state = self.lock();
                Self::fail_request(&mut state, id, true);
                return;
            }
        }
    }

    /// `end` before every byte came, or `error`: the response ends in order
    /// after what was queued.
    fn finish(&self, bridge: u64, id: u32, status: u16) {
        let mut state = self.lock();
        if state.requests.get(&id).is_some_and(|p| p.bridge == bridge) {
            if let Some(pending) = state.requests.remove(&id) {
                let _ = pending.tx.send(Event::Fail(status));
            }
        }
    }
}

// ---------------------------------------------------------------------------
// One connection

async fn connection(shared: Arc<Shared>, mut socket: TcpStream) {
    let _ = socket.set_nodelay(true);
    let (head, leftover) = match tokio::time::timeout(HEADER_TIMEOUT, read_head(&mut socket)).await {
        Ok(Ok(Some(read))) => read,
        Ok(Err(HeadError::TooLarge)) => return respond(&mut socket, &simple_response(431, "")).await,
        _ => return,
    };
    let Some(head) = parse_head(&head) else { return respond(&mut socket, &simple_response(400, "")).await };
    if !shared.token_ok(query_token(&head.query)) {
        return respond(&mut socket, &simple_response(403, "")).await;
    }
    if head.path == "/bridge" {
        if !is_websocket_upgrade(&head) {
            return respond(&mut socket, &simple_response(400, "")).await;
        }
        let key = head.header("sec-websocket-key").unwrap_or("").trim();
        let answer = format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n", accept_key(key));
        if socket.write_all(answer.as_bytes()).await.is_err() {
            return;
        }
        return bridge(shared, socket, leftover).await;
    }
    let Some(stream_id) = head.path.strip_prefix("/m/").filter(|id| !id.is_empty() && !id.contains('/')) else {
        return respond(&mut socket, &simple_response(404, "")).await;
    };
    if head.method != "GET" && head.method != "HEAD" {
        return respond(&mut socket, &simple_response(405, "Allow: GET, HEAD\r\n")).await;
    }
    let Some(stream) = shared.stream(stream_id) else { return respond(&mut socket, &simple_response(404, "")).await };
    if head.method == "HEAD" {
        return respond(&mut socket, media_head(200, &stream.mime, stream.size, None).as_bytes()).await;
    }
    let (status, start, end) = match head.header("range").map(|r| parse_range(r, stream.size)).unwrap_or(Range::Full) {
        Range::Unsatisfiable => return respond(&mut socket, &simple_response(416, &format!("Content-Range: bytes */{}\r\n", stream.size))).await,
        Range::Partial(start, end) => (206, start, end),
        Range::Full if stream.size == 0 => return respond(&mut socket, media_head(200, &stream.mime, 0, None).as_bytes()).await,
        Range::Full => (200, 0, stream.size - 1),
    };
    let (id, rx, flow) = match shared.ask(stream_id, start, end) {
        Ok(asked) => asked,
        Err(status) => return respond(&mut socket, &simple_response(status, "")).await,
    };
    let content_range = (status == 206).then_some((start, end, stream.size));
    let head = media_head(status, &stream.mime, end - start + 1, content_range);
    let (mut read, mut write) = socket.into_split();
    // The player leaving shows as the end of what it sends: tell the page at
    // once, even while waiting for its bytes.
    let watcher = {
        let shared = shared.clone();
        tokio::spawn(async move {
            let mut sink = [0u8; 1024];
            loop {
                match read.read(&mut sink).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
            }
            shared.client_gone(id);
        })
    };
    let finished = respond_pending(&mut write, rx, &flow, &head).await;
    watcher.abort();
    if !finished {
        shared.client_gone(id);
    }
    let _ = write.shutdown().await;
}

/// Writes one pending read's response as the page sends it. False when the
/// player's socket failed.
async fn respond_pending<W: AsyncWrite + Unpin>(write: &mut W, mut rx: mpsc::UnboundedReceiver<Event>, flow: &Flow, head: &str) -> bool {
    let mut head_sent = false;
    loop {
        let event = match unless_killed(rx.recv(), &flow.kill).await {
            Some(event) => event,
            None => {
                if !head_sent {
                    let _ = tokio::time::timeout(Duration::from_secs(1), write.write_all(&simple_response(502, ""))).await;
                }
                return true;
            }
        };
        match event {
            Some(Event::Chunk(bytes)) => {
                if !head_sent {
                    head_sent = true;
                    match unless_killed(write.write_all(head.as_bytes()), &flow.kill).await {
                        Some(Ok(())) => {}
                        Some(Err(_)) => return false,
                        None => return true,
                    }
                }
                let len = bytes.len();
                match unless_killed(write.write_all(&bytes), &flow.kill).await {
                    Some(Ok(())) => {}
                    Some(Err(_)) => return false,
                    None => return true,
                }
                flow.queued.fetch_sub(len, Ordering::SeqCst);
                flow.drained.notify_waiters();
            }
            Some(Event::Done) => {
                let _ = write.flush().await;
                return true;
            }
            Some(Event::Fail(status)) => {
                if !head_sent {
                    let _ = write.write_all(&simple_response(status, "")).await;
                }
                return true;
            }
            None => {
                if !head_sent {
                    let _ = write.write_all(&simple_response(502, "")).await;
                }
                return true;
            }
        }
    }
}

/// `fut`, unless `kill` is notified first (`None`).
async fn unless_killed<F: Future>(fut: F, kill: &Notify) -> Option<F::Output> {
    let mut fut = std::pin::pin!(fut);
    let mut killed = std::pin::pin!(kill.notified());
    std::future::poll_fn(|cx| {
        if killed.as_mut().poll(cx).is_ready() {
            return Poll::Ready(None);
        }
        fut.as_mut().poll(cx).map(Some)
    })
    .await
}

async fn respond(socket: &mut TcpStream, bytes: &[u8]) {
    let _ = socket.write_all(bytes).await;
    let _ = socket.shutdown().await;
}

enum HeadError {
    TooLarge,
    Io,
}

/// Reads up to the blank line: the head, and what came after it.
async fn read_head<R: AsyncRead + Unpin>(socket: &mut R) -> Result<Option<(Vec<u8>, Vec<u8>)>, HeadError> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];
    loop {
        let n = socket.read(&mut chunk).await.map_err(|_| HeadError::Io)?;
        if n == 0 {
            return Ok(None);
        }
        let from = buf.len().saturating_sub(3);
        buf.extend_from_slice(&chunk[..n]);
        if let Some(at) = buf[from..].windows(4).position(|w| w == b"\r\n\r\n") {
            let end = from + at + 4;
            if end > MAX_HEADER_BYTES {
                return Err(HeadError::TooLarge);
            }
            let rest = buf.split_off(end);
            return Ok(Some((buf, rest)));
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err(HeadError::TooLarge);
        }
    }
}

// ---------------------------------------------------------------------------
// The bridge

async fn bridge(shared: Arc<Shared>, socket: TcpStream, leftover: Vec<u8>) {
    let (mut read, mut write) = socket.into_split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let writer = tokio::spawn(async move {
        while let Some(frame) = rx.recv().await {
            let closing = frame.first() == Some(&0x88);
            if write.write_all(&frame).await.is_err() || closing {
                break;
            }
        }
        let _ = write.shutdown().await;
    });
    let id = shared.attach_bridge(tx.clone());
    let mut buf = leftover;
    let mut message: Option<(u8, Vec<u8>)> = None;
    let mut chunk = vec![0u8; 64 * 1024];
    'read: loop {
        loop {
            let (frame, used) = match parse_frame(&buf, MAX_WS_MESSAGE) {
                Ok(Some(parsed)) => parsed,
                Ok(None) => break,
                Err(code) => {
                    let _ = tx.send(close_frame(Some(code)));
                    break 'read;
                }
            };
            buf.drain(..used);
            if !shared.is_current_bridge(id) {
                break 'read;
            }
            let whole = match frame.opcode {
                0x8 => {
                    let code = (frame.payload.len() >= 2).then(|| u16::from_be_bytes([frame.payload[0], frame.payload[1]]));
                    let _ = tx.send(close_frame(code));
                    break 'read;
                }
                0x9 => {
                    let _ = tx.send(encode_frame(0xA, &frame.payload));
                    continue;
                }
                0xA => continue,
                0x0 => {
                    let Some((_, body)) = message.as_mut() else {
                        let _ = tx.send(close_frame(Some(1002)));
                        break 'read;
                    };
                    if body.len() + frame.payload.len() > MAX_WS_MESSAGE {
                        let _ = tx.send(close_frame(Some(1009)));
                        break 'read;
                    }
                    body.extend_from_slice(&frame.payload);
                    if !frame.fin {
                        continue;
                    }
                    message.take().expect("an open message")
                }
                opcode => {
                    if message.is_some() {
                        let _ = tx.send(close_frame(Some(1002)));
                        break 'read;
                    }
                    if !frame.fin {
                        message = Some((opcode, frame.payload));
                        continue;
                    }
                    (opcode, frame.payload)
                }
            };
            match whole {
                (0x1, text) => {
                    if let Ok(text) = std::str::from_utf8(&text) {
                        on_text(&shared, id, text);
                    }
                }
                (_, bytes) => {
                    if bytes.len() >= 4 {
                        let req = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
                        shared.chunk(id, req, &bytes[4..]).await;
                    }
                }
            }
        }
        match read.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    shared.detach_bridge(id);
    drop(tx);
    let _ = writer.await;
}

fn on_text(shared: &Shared, bridge: u64, text: &str) {
    let Ok(serde_json::Value::Object(op)) = serde_json::from_str::<serde_json::Value>(text) else { return };
    let req = || op.get("reqId").and_then(|v| v.as_u64()).filter(|id| *id <= u32::MAX as u64).map(|id| id as u32);
    match op.get("op").and_then(|v| v.as_str()) {
        Some("register") => {
            let Some(id) = op.get("streamId").and_then(|v| v.as_str()).filter(|id| valid_stream_id(id)) else { return };
            let Some(size) = op.get("size").and_then(|v| v.as_u64()).filter(|size| *size <= MAX_SIZE) else { return };
            let mime = op.get("mime").and_then(|v| v.as_str()).filter(|m| valid_mime(m)).unwrap_or("application/octet-stream");
            shared.register(id.to_owned(), size, mime.to_owned());
        }
        Some("unregister") => {
            if let Some(id) = op.get("streamId").and_then(|v| v.as_str()) {
                shared.unregister(id);
            }
        }
        Some("end") => {
            if let Some(id) = req() {
                shared.finish(bridge, id, 502);
            }
        }
        Some("error") => {
            if let Some(id) = req() {
                let status = op.get("status").and_then(|v| v.as_u64()).filter(|s| (400..=599).contains(s)).unwrap_or(502) as u16;
                shared.finish(bridge, id, status);
            }
        }
        _ => {}
    }
}

fn valid_stream_id(id: &str) -> bool {
    (1..=128).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn valid_mime(mime: &str) -> bool {
    !mime.is_empty() && mime.len() <= 255 && mime.bytes().all(|b| (0x20..=0x7e).contains(&b))
}

fn range_json(id: u32, stream: &str, start: u64, end: u64) -> String {
    // The stream id is `[A-Za-z0-9_-]`: nothing to escape.
    format!("{{\"op\":\"range\",\"reqId\":{id},\"streamId\":\"{stream}\",\"start\":{start},\"end\":{end}}}")
}

fn cancel_json(id: u32) -> String {
    format!("{{\"op\":\"cancel\",\"reqId\":{id}}}")
}

// ---------------------------------------------------------------------------
// HTTP

struct Head {
    method: String,
    path: String,
    query: String,
    headers: Vec<(String, String)>,
}

impl Head {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

fn parse_head(bytes: &[u8]) -> Option<Head> {
    let text = std::str::from_utf8(bytes).ok()?;
    let mut lines = text.split("\r\n");
    let mut request = lines.next()?.split(' ');
    let (method, target, version) = (request.next()?, request.next()?, request.next()?);
    if request.next().is_some() || method.is_empty() || !version.starts_with("HTTP/1.") || !target.starts_with('/') {
        return None;
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut headers = Vec::new();
    for line in lines.filter(|line| !line.is_empty()) {
        let (name, value) = line.split_once(':')?;
        headers.push((name.trim().to_owned(), value.trim().to_owned()));
    }
    Some(Head { method: method.to_owned(), path: path.to_owned(), query: query.to_owned(), headers })
}

fn query_token(query: &str) -> Option<&str> {
    query.split('&').find_map(|pair| pair.strip_prefix("t="))
}

fn has_token(list: Option<&str>, token: &str) -> bool {
    list.is_some_and(|list| list.split(',').any(|t| t.trim().eq_ignore_ascii_case(token)))
}

fn is_websocket_upgrade(head: &Head) -> bool {
    head.method == "GET"
        && has_token(head.header("upgrade"), "websocket")
        && has_token(head.header("connection"), "upgrade")
        && head.header("sec-websocket-version").map(str::trim) == Some("13")
        && head.header("sec-websocket-key").is_some_and(|k| !k.trim().is_empty())
}

/// Equal in time that does not depend on where they differ; `expected` sets
/// how many bytes are looked at.
fn constant_time_eq(given: &[u8], expected: &[u8]) -> bool {
    let mut diff = given.len() ^ expected.len();
    for (i, e) in expected.iter().enumerate() {
        diff |= (given.get(i).copied().unwrap_or(0) ^ e) as usize;
    }
    diff == 0
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Error",
    }
}

fn simple_response(status: u16, extra: &str) -> Vec<u8> {
    format!("HTTP/1.1 {status} {}\r\n{extra}Content-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n", reason(status)).into_bytes()
}

fn media_head(status: u16, mime: &str, len: u64, range: Option<(u64, u64, u64)>) -> String {
    let range = range.map(|(start, end, size)| format!("Content-Range: bytes {start}-{end}/{size}\r\n")).unwrap_or_default();
    format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: {mime}\r\nContent-Length: {len}\r\n{range}Accept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: sandbox\r\nConnection: close\r\n\r\n",
        reason(status)
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Range {
    /// No range (or not in bytes): the whole file, `200`.
    Full,
    /// `[start, end]`, inclusive, within the file: `206`.
    Partial(u64, u64),
    /// `416`.
    Unsatisfiable,
}

/// A `Range` header against a file of `size` bytes. Only the first range of
/// several is served.
pub fn parse_range(header: &str, size: u64) -> Range {
    let header = header.trim();
    if header.len() < 6 || !header.as_bytes()[..6].eq_ignore_ascii_case(b"bytes=") {
        return Range::Full;
    }
    let spec = header[6..].split(',').next().unwrap_or("").trim();
    let number = |s: &str| -> Option<u64> { (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse::<i64>().ok()).flatten().map(|n| n as u64) };
    if size == 0 {
        return Range::Unsatisfiable;
    }
    let Some((first, last)) = spec.split_once('-') else { return Range::Unsatisfiable };
    if first.is_empty() {
        return match number(last) {
            Some(n) if n > 0 => Range::Partial(size.saturating_sub(n), size - 1),
            _ => Range::Unsatisfiable,
        };
    }
    let Some(start) = number(first) else { return Range::Unsatisfiable };
    if start >= size {
        return Range::Unsatisfiable;
    }
    if last.is_empty() {
        return Range::Partial(start, size - 1);
    }
    match number(last) {
        Some(end) if start <= end => Range::Partial(start, end.min(size - 1)),
        _ => Range::Unsatisfiable,
    }
}

// ---------------------------------------------------------------------------
// WebSocket (RFC 6455)

#[derive(Debug, PartialEq, Eq)]
struct Frame {
    fin: bool,
    opcode: u8,
    payload: Vec<u8>,
}

/// One client frame from the start of `buf`: the frame and the bytes it took,
/// `None` until all of it is there, or the close code to fail with.
fn parse_frame(buf: &[u8], max: usize) -> Result<Option<(Frame, usize)>, u16> {
    if buf.len() < 2 {
        return Ok(None);
    }
    let (b0, b1) = (buf[0], buf[1]);
    let fin = b0 & 0x80 != 0;
    let opcode = b0 & 0x0f;
    if b0 & 0x70 != 0 || b1 & 0x80 == 0 || !matches!(opcode, 0x0 | 0x1 | 0x2 | 0x8 | 0x9 | 0xA) {
        return Err(1002);
    }
    let short = (b1 & 0x7f) as u64;
    if opcode >= 0x8 && (!fin || short > 125) {
        return Err(1002);
    }
    let (len, mut at) = match short {
        126 => {
            if buf.len() < 4 {
                return Ok(None);
            }
            (u16::from_be_bytes([buf[2], buf[3]]) as u64, 4)
        }
        127 => {
            if buf.len() < 10 {
                return Ok(None);
            }
            let len = u64::from_be_bytes(buf[2..10].try_into().expect("8 bytes"));
            if len >> 63 != 0 {
                return Err(1002);
            }
            (len, 10)
        }
        len => (len, 2),
    };
    if len > max as u64 {
        return Err(1009);
    }
    let len = len as usize;
    if buf.len() < at + 4 + len {
        return Ok(None);
    }
    let mask = [buf[at], buf[at + 1], buf[at + 2], buf[at + 3]];
    at += 4;
    let payload = buf[at..at + len].iter().enumerate().map(|(i, b)| b ^ mask[i % 4]).collect();
    Ok(Some((Frame { fin, opcode, payload }, at + len)))
}

/// A server frame: whole, unmasked.
fn encode_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 10);
    out.push(0x80 | opcode);
    match payload.len() {
        len if len < 126 => out.push(len as u8),
        len if len <= u16::MAX as usize => {
            out.push(126);
            out.extend_from_slice(&(len as u16).to_be_bytes());
        }
        len => {
            out.push(127);
            out.extend_from_slice(&(len as u64).to_be_bytes());
        }
    }
    out.extend_from_slice(payload);
    out
}

fn text_frame(text: &str) -> Vec<u8> {
    encode_frame(0x1, text.as_bytes())
}

fn close_frame(code: Option<u16>) -> Vec<u8> {
    encode_frame(0x8, &code.map(|c| c.to_be_bytes().to_vec()).unwrap_or_default())
}

fn accept_key(key: &str) -> String {
    base64(&sha1(format!("{key}{WS_GUID}").as_bytes()))
}

fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let mut message = data.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for block in message.chunks(64) {
        let mut w = [0u32; 80];
        for (i, word) in block.chunks(4).enumerate() {
            w[i] = u32::from_be_bytes(word.try_into().expect("4 bytes"));
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A827999),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = t;
        }
        for (h, v) in h.iter_mut().zip([a, b, c, d, e]) {
            *h = h.wrapping_add(v);
        }
    }
    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn base64(data: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests;
