//! The hub's end of a cloud thread sandbox's gateway tunnel.
//!
//! A sandbox server (`pill-node sandbox-server`) holds no API key: its
//! harnesses' model requests reach this hub as frames on the sandbox's
//! WebSocket ([`pill_proto::sandbox_tunnel`]). The forwarder sends each to
//! the hub's own local `pill-gateway`, and nowhere else, and streams the
//! answer back as it comes: the head, then the body in pieces of at most
//! [`RESP_CHUNK`] bytes, each sent the moment it is read, then the end.
//!
//! - **One origin.** The gateway's base is fixed when the forwarder is made
//!   and must be `http://` on a loopback address. A request names only a
//!   path on it, checked by [`check_path`] (no host, scheme, `..` or `@`);
//!   a request that fails the check never leaves the hub.
//! - **Credentials pass, hops do not.** The harness's own headers go on
//!   (the turn's scoped gateway token in `authorization`, `content-type`,
//!   `anthropic-version`, ...) without the hop-by-hop ones.
//! - **Sizes the sandbox picks are checked first.** An inline body over
//!   [`REQ_INLINE_MAX`] or a piece over [`REQ_CHUNK`] is refused before it
//!   is decoded; a chunked body over [`REQ_BODY_MAX`], one whose pieces stop
//!   coming for [`BODY_IDLE_TIMEOUT`], or one the gateway does not read fast
//!   enough ends its request.
//! - **One budget for all bodies.** Every chunked body in flight on one
//!   forwarder counts against [`MAX_FORWARDER_CHUNKED_BYTES`] together, so
//!   a sandbox cannot park many capped bodies in the hub's memory at once;
//!   a piece past it ends its request.
//! - **Never blocks the link.** [`GatewayTunnelForwarder::handle`] never
//!   waits on the gateway: pieces of a body go into a queue that holds a
//!   whole capped body, so the sandbox link's reader can call it inline.
//! - **Cancelled at once.** [`GatewayTunnelForwarder::cancel`] (a
//!   [`GatewayHttpCancel`]) stops the request to the gateway;
//!   [`GatewayTunnelForwarder::cancel_all`] stops every one when the
//!   sandbox's WebSocket drops.
//!
//! Standalone: the sandbox's link (`RunnerLink`) hands it the tunnel's
//! frames ([`GatewayTunnelForwarder::handle`]) and sends what it gives back.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt, Full, StreamBody};
use hyper::body::{Bytes, Frame};
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use pill_proto::sandbox_tunnel::{
    b64_decode, b64_encode, b64_max_len, check_method, check_path, strip_hop_by_hop, GatewayHttpChunk, GatewayHttpEnd, GatewayHttpHead, GatewayHttpReq, MAX_IN_FLIGHT,
    REQ_BODY_MAX, REQ_CHUNK, REQ_INLINE_MAX, RESP_CHUNK,
};
use pill_proto::wire::{HubFrame, NodeFrame};
use tokio::sync::mpsc;

/// The longest request id taken.
const REQ_ID_MAX: usize = 128;
/// How many pieces of a chunked request body wait for the gateway: a whole
/// capped body and its end, so a sandbox that keeps to the caps never finds
/// the queue full, and [`GatewayTunnelForwarder::handle`] never waits.
const BODY_QUEUE: usize = REQ_BODY_MAX / REQ_CHUNK + 2;
/// The most requests in flight for one sandbox: twice the sandbox's own cap,
/// since the sandbox frees a slot before its cancel reaches the hub.
pub const HUB_MAX_IN_FLIGHT: usize = MAX_IN_FLIGHT * 2;
/// How long a chunked request body may wait for its next piece before the
/// request ends: an abandoned body never holds its slot and the gateway's
/// connection for the gateway's own (much longer) limit.
pub const BODY_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// The most bytes of chunked request bodies one forwarder holds for all its
/// requests in flight together (each is held to [`REQ_BODY_MAX`] too).
pub const MAX_FORWARDER_CHUNKED_BYTES: usize = 256 * 1024 * 1024;

type ReqBody = UnsyncBoxBody<Bytes, std::io::Error>;

/// One piece of a chunked request body, or its end.
enum Piece {
    Data(Bytes),
    End,
}

struct InFlight {
    abort: tokio::task::AbortHandle,
    /// Where a chunked body's pieces go, until its end.
    body: Option<mpsc::Sender<Piece>>,
    /// The body's bytes so far, counted in the forwarder's budget too.
    received: usize,
    /// The forwarder's count of chunked bytes in flight: given back when
    /// the request leaves the map, however it leaves (its end, a cancel, a
    /// failure, the link dropping).
    budget: Arc<AtomicUsize>,
}

impl Drop for InFlight {
    fn drop(&mut self) {
        self.budget.fetch_sub(self.received, Ordering::AcqRel);
    }
}

/// The loopback address of `ip`'s family: `127.0.0.1` or `::1`.
pub fn loopback_of(ip: std::net::IpAddr) -> std::net::IpAddr {
    match ip {
        std::net::IpAddr::V4(_) => std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
        std::net::IpAddr::V6(_) => std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST),
    }
}

/// An address as a message shows it: its scheme, host, port and path,
/// never a user (and its password) or a query (a token), since what the
/// hub says of the gateway is shown to every thread.
fn shown(address: &str) -> String {
    match address.parse::<hyper::Uri>() {
        Ok(uri) => {
            let scheme = uri.scheme_str().map(|scheme| format!("{scheme}://")).unwrap_or_default();
            let host = uri.authority().map(|authority| authority.as_str().rsplit_once('@').map_or(authority.as_str(), |(_, host)| host).to_owned()).unwrap_or_default();
            let path = Some(uri.path()).filter(|path| *path != "/").unwrap_or_default();
            let clean = format!("{scheme}{host}{path}");
            format!("{clean:?}")
        }
        Err(_) if address.contains(['@', '?']) => "(not shown: it carries a user or a query)".to_owned(),
        Err(_) => format!("{address:?}"),
    }
}

/// The base a forwarder is made with for a gateway the hub reaches at
/// `address` (`PILL_HUB_MODELS_ADDRESS`, where the hub keeps no gateway of
/// its own): a loopback one as it is; a wildcard one (`http://0.0.0.0:<p>`,
/// `http://[::]:<p>`), which takes loopback connections too, as the same
/// family's loopback address and port. Anything else is refused, with why,
/// as [`GatewayTunnelForwarder::new`] refuses it: not `http://`, a user, a
/// name rather than an IP address (`localhost` too), a host off this
/// machine, or a path.
pub fn tunnel_base(address: &str) -> Result<String, String> {
    let base = address.trim().trim_end_matches('/');
    let named = shown(base);
    let uri: hyper::Uri = base.parse().map_err(|_| format!("the gateway's address {named} is not a URL"))?;
    if uri.scheme_str() != Some("http") {
        return Err(format!("the gateway's address {named} must be http:// on this machine"));
    }
    let authority = uri.authority().ok_or_else(|| format!("the gateway's address {named} names no host"))?;
    if authority.as_str().contains('@') {
        return Err(format!("the gateway's address {named} may not carry a user"));
    }
    if uri.path_and_query().is_some_and(|p| p.as_str() != "/" && !p.as_str().is_empty()) {
        return Err(format!("the gateway's address {named} may not carry a path"));
    }
    let host = authority.host().trim_start_matches('[').trim_end_matches(']');
    let Ok(ip) = host.parse::<std::net::IpAddr>() else {
        return Err(format!("the gateway's address {named} must be a loopback IP address (127.0.0.1 or [::1]), not a name"));
    };
    let ip = if ip.is_unspecified() { loopback_of(ip) } else { ip };
    if !ip.is_loopback() {
        return Err(format!("the gateway's address {named} is not on this machine's loopback (127.0.0.1 or [::1]) and takes no loopback connections"));
    }
    let host = match ip {
        std::net::IpAddr::V4(v4) => v4.to_string(),
        std::net::IpAddr::V6(v6) => format!("[{v6}]"),
    };
    Ok(match authority.port_u16() {
        Some(port) => format!("http://{host}:{port}"),
        None => format!("http://{host}"),
    })
}

/// The gateway's base address, as each request is started.
enum Base {
    /// `http://<loopback>:<port>`, no path, checked once.
    Fixed(String),
    /// What the hub says of its gateway now: `Ok(base)`, checked again at
    /// each request, or why requests are not sent at all.
    Live(Arc<RwLock<Result<String, String>>>),
}

/// Forwards one sandbox's tunnelled requests to the hub's local gateway.
pub struct GatewayTunnelForwarder {
    base: Base,
    client: Client<HttpConnector, ReqBody>,
    in_flight: Arc<Mutex<HashMap<String, InFlight>>>,
    /// [`BODY_IDLE_TIMEOUT`], shorter in tests.
    body_idle: Duration,
    /// [`HUB_MAX_IN_FLIGHT`], smaller in tests.
    max_in_flight: usize,
    /// Chunked body bytes held for every request in flight together.
    buffered: Arc<AtomicUsize>,
    /// [`MAX_FORWARDER_CHUNKED_BYTES`], smaller in tests.
    max_buffered: usize,
    /// Requests sent under an id already in flight; said in the log once.
    duplicates: AtomicU64,
    duplicate_said: AtomicBool,
}

impl std::fmt::Debug for GatewayTunnelForwarder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GatewayTunnelForwarder").field("base", &self.base()).field("in_flight", &self.in_flight()).finish()
    }
}

impl Drop for GatewayTunnelForwarder {
    fn drop(&mut self) {
        self.cancel_all();
    }
}

impl GatewayTunnelForwarder {
    /// A forwarder to the gateway at `gateway_base`: `http://` and a
    /// loopback IP address with its port (`http://127.0.0.1:4100`,
    /// `http://[::1]:4100`), nothing else. Not `localhost`: no name lookup
    /// decides where a sandbox's requests go.
    pub fn new(gateway_base: &str) -> Result<Self, String> {
        Ok(Self::with_base(Base::Fixed(Self::validate_base(gateway_base)?)))
    }

    /// A forwarder to the gateway `tunnel` says, as it says it at each
    /// request: `Ok(base)` is checked as [`GatewayTunnelForwarder::new`]
    /// checks it, and a request is sent there; `Err(why)` refuses the
    /// request with why, and nothing is sent anywhere. So a link made while
    /// the gateway can be reached stops sending the moment it cannot (its
    /// loopback listener lost to another program, which would be sent the
    /// thread's token), and sends again once it can, with no new link.
    pub fn from_live(tunnel: Arc<RwLock<Result<String, String>>>) -> Self {
        Self::with_base(Base::Live(tunnel))
    }

    /// `gateway_base` as a forwarder takes it: `http://` and a loopback IP
    /// address with its port, no user and no path; Err says why not.
    pub fn validate_base(gateway_base: &str) -> Result<String, String> {
        let base = gateway_base.trim().trim_end_matches('/');
        let named = shown(base);
        let uri: hyper::Uri = base.parse().map_err(|_| format!("the gateway's address {named} is not a URL"))?;
        if uri.scheme_str() != Some("http") {
            return Err(format!("the gateway's address {named} must be http:// on this machine"));
        }
        let authority = uri.authority().ok_or_else(|| format!("the gateway's address {named} names no host"))?;
        if authority.as_str().contains('@') {
            return Err(format!("the gateway's address {named} may not carry a user"));
        }
        let host = authority.host().trim_start_matches('[').trim_end_matches(']');
        let loopback = host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback());
        if !loopback {
            return Err(format!("the gateway's address {named} must be a loopback IP address (127.0.0.1 or [::1])"));
        }
        if uri.path_and_query().is_some_and(|p| p.as_str() != "/" && !p.as_str().is_empty()) {
            return Err(format!("the gateway's address {named} may not carry a path"));
        }
        Ok(format!("http://{authority}"))
    }

    fn with_base(base: Base) -> Self {
        let mut http = HttpConnector::new();
        http.set_nodelay(true);
        let client = Client::builder(TokioExecutor::new()).build(http);
        Self {
            base,
            client,
            in_flight: Arc::new(Mutex::new(HashMap::new())),
            body_idle: BODY_IDLE_TIMEOUT,
            max_in_flight: HUB_MAX_IN_FLIGHT,
            buffered: Arc::new(AtomicUsize::new(0)),
            max_buffered: MAX_FORWARDER_CHUNKED_BYTES,
            duplicates: AtomicU64::new(0),
            duplicate_said: AtomicBool::new(false),
        }
    }

    /// The same forwarder holding at most `bytes` of chunked request bodies
    /// for all its requests together.
    pub fn with_chunked_budget(mut self, bytes: usize) -> Self {
        self.max_buffered = bytes;
        self
    }

    /// Chunked request body bytes held for the requests in flight now.
    pub fn buffered_bytes(&self) -> usize {
        self.buffered.load(Ordering::Acquire)
    }

    /// How many requests came under an id already in flight.
    pub fn duplicate_ids(&self) -> u64 {
        self.duplicates.load(Ordering::Relaxed)
    }

    /// Counts a request under an id in flight; `true` only the first time,
    /// when it is said in the log. A sandbox that repeats ids never floods it.
    fn note_duplicate(&self) -> bool {
        self.duplicates.fetch_add(1, Ordering::Relaxed);
        !self.duplicate_said.swap(true, Ordering::AcqRel)
    }

    /// The same forwarder with a shorter body idle limit and a smaller cap,
    /// for tests that reach them quickly.
    #[cfg(test)]
    fn with_limits(mut self, body_idle: Duration, max_in_flight: usize) -> Self {
        self.body_idle = body_idle;
        self.max_in_flight = max_in_flight;
        self
    }

    /// The gateway's base address as a request started now is sent to it,
    /// or why a request started now is refused.
    pub fn base(&self) -> Result<String, String> {
        match &self.base {
            Base::Fixed(base) => Ok(base.clone()),
            Base::Live(tunnel) => {
                let now = tunnel.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
                now.and_then(|base| Self::validate_base(&base))
            }
        }
    }

    /// How many requests are in flight.
    pub fn in_flight(&self) -> usize {
        self.in_flight.lock().unwrap_or_else(std::sync::PoisonError::into_inner).len()
    }

    /// Take one of the tunnel's frames from the sandbox. What it answers
    /// goes out through `out`, in order for each request. A frame that is
    /// not the tunnel's is given back. It never waits on the gateway (only,
    /// briefly, on room in `out`), so the link's reader may call it inline.
    pub async fn handle(&self, frame: NodeFrame, out: &mpsc::Sender<HubFrame>) -> Option<NodeFrame> {
        match frame {
            NodeFrame::GatewayHttpReq(req) => self.start(req, out).await,
            NodeFrame::GatewayHttpReqChunk(chunk) => self.body_piece(&chunk.req_id, Some(&chunk.data_b64), out).await,
            NodeFrame::GatewayHttpReqEnd(end) => self.body_piece(&end.req_id, None, out).await,
            NodeFrame::GatewayHttpCancel(cancel) => self.cancel(&cancel.req_id),
            other => return Some(other),
        }
        None
    }

    /// Stop `req_id`'s request to the gateway now. Nothing more is sent of it.
    pub fn cancel(&self, req_id: &str) {
        if let Some(request) = self.in_flight.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(req_id) {
            request.abort.abort();
        }
    }

    /// Stop every request in flight: the sandbox's WebSocket dropped.
    pub fn cancel_all(&self) {
        let all: Vec<InFlight> = self.in_flight.lock().unwrap_or_else(std::sync::PoisonError::into_inner).drain().map(|(_, request)| request).collect();
        for request in all {
            request.abort.abort();
        }
    }

    async fn start(&self, req: GatewayHttpReq, out: &mpsc::Sender<HubFrame>) {
        let req_id = req.req_id.clone();
        // A second request under an id in flight is passed over: an end said
        // for it would end the first, which goes on untouched.
        if self.is_in_flight(&req_id) {
            if self.note_duplicate() {
                eprintln!("pill-hub: a sandbox sent a gateway request under an id already in flight; it is passed over (said once per sandbox link)");
            }
            return;
        }
        let fail = |why: String| HubFrame::GatewayHttpEnd(GatewayHttpEnd { req_id: req_id.clone(), error: Some(why) });
        if req_id.is_empty() || req_id.len() > REQ_ID_MAX || !req_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            let _ = out.send(fail("the request's id is not one this hub takes".into())).await;
            return;
        }
        // Where the gateway is, now: where it cannot be reached, the request
        // is refused before anything of it is read, and nothing is dialled.
        let base = match self.base() {
            Ok(base) => base,
            Err(why) => {
                let _ = out.send(fail(format!("{}: {why}", crate::sandbox_links::NO_MODEL_ACCESS))).await;
                return;
            }
        };
        if let Err(why) = check_method(&req.method).and_then(|()| check_path(&req.path_and_query)) {
            let _ = out.send(fail(why)).await;
            return;
        }
        let (body, chunks): (ReqBody, Option<mpsc::Sender<Piece>>) = if req.body_chunked {
            let (tx, rx) = mpsc::channel(BODY_QUEUE);
            (chunked_body(rx, self.body_idle), Some(tx))
        } else {
            let too_large = || format!("an inline request body over {} KiB is refused: a larger one comes in pieces", REQ_INLINE_MAX / 1024);
            // Measured before it is decoded: an oversized body is never decoded.
            if req.body_b64.len() > b64_max_len(REQ_INLINE_MAX) {
                let _ = out.send(fail(too_large())).await;
                return;
            }
            match b64_decode(&req.body_b64) {
                Ok(bytes) if bytes.len() <= REQ_INLINE_MAX => (Full::new(Bytes::from(bytes)).map_err(|never| match never {}).boxed_unsync(), None),
                Ok(_) => {
                    let _ = out.send(fail(too_large())).await;
                    return;
                }
                Err(why) => {
                    let _ = out.send(fail(format!("the request's body could not be read: {why}"))).await;
                    return;
                }
            }
        };
        let mut request = hyper::Request::builder().method(req.method.as_str()).uri(format!("{base}{}", req.path_and_query));
        for (name, value) in strip_hop_by_hop(&req.headers) {
            request = request.header(name, value);
        }
        let request = match request.body(body) {
            Ok(request) => request,
            Err(err) => {
                let _ = out.send(fail(format!("the request could not be made: {err}"))).await;
                return;
            }
        };

        enum Taken {
            Started,
            Duplicate,
            Full,
        }
        let taken = {
            let mut in_flight = self.in_flight.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if in_flight.contains_key(&req_id) {
                Taken::Duplicate
            } else if in_flight.len() >= self.max_in_flight {
                Taken::Full
            } else {
                // Spawned with the map held: the task takes itself out when
                // done, never before it is in.
                let task = tokio::spawn(forward(self.client.clone(), request, req_id.clone(), out.clone(), self.in_flight.clone()));
                in_flight.insert(req_id.clone(), InFlight { abort: task.abort_handle(), body: chunks, received: 0, budget: self.buffered.clone() });
                Taken::Started
            }
        };
        match taken {
            Taken::Started | Taken::Duplicate => {}
            Taken::Full => {
                let _ = out.send(fail(format!("more than {} gateway requests in flight", self.max_in_flight))).await;
            }
        }
    }

    fn is_in_flight(&self, req_id: &str) -> bool {
        self.in_flight.lock().unwrap_or_else(std::sync::PoisonError::into_inner).contains_key(req_id)
    }

    /// A piece of a chunked body (`data`), or its end (`None`). Never
    /// waits: a gateway that does not take the body as fast as it comes ends
    /// the request instead.
    async fn body_piece(&self, req_id: &str, data: Option<&str>, out: &mpsc::Sender<HubFrame>) {
        if !self.is_in_flight(req_id) {
            return;
        }
        let piece = match data {
            None => Piece::End,
            // Measured before it is decoded: an oversized piece is never decoded.
            Some(text) if text.len() > b64_max_len(REQ_CHUNK) => return self.fail(req_id, format!("a piece of a request body over {} KiB is refused", REQ_CHUNK / 1024), out).await,
            Some(text) => match b64_decode(text) {
                Ok(bytes) if bytes.len() <= REQ_CHUNK => Piece::Data(Bytes::from(bytes)),
                Ok(_) => return self.fail(req_id, format!("a piece of a request body over {} KiB is refused", REQ_CHUNK / 1024), out).await,
                Err(why) => return self.fail(req_id, format!("a piece of the request's body could not be read: {why}"), out).await,
            },
        };
        enum Over {
            Body,
            Budget,
        }
        let sender = {
            let mut in_flight = self.in_flight.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let Some(request) = in_flight.get_mut(req_id) else { return };
            let len = match &piece {
                Piece::Data(bytes) => bytes.len(),
                Piece::End => 0,
            };
            if request.received + len > REQ_BODY_MAX {
                Err(Over::Body)
            } else if len > 0 && self.buffered.fetch_add(len, Ordering::AcqRel) + len > self.max_buffered {
                self.buffered.fetch_sub(len, Ordering::AcqRel);
                Err(Over::Budget)
            } else {
                // Counted in the budget from here, given back when the
                // request leaves the map.
                request.received += len;
                if matches!(piece, Piece::End) {
                    Ok(request.body.take())
                } else {
                    Ok(request.body.clone())
                }
            }
        };
        let sender = match sender {
            Ok(sender) => sender,
            Err(Over::Body) => return self.fail(req_id, format!("a request body over {} MiB is not passed to the gateway", REQ_BODY_MAX / (1024 * 1024)), out).await,
            Err(Over::Budget) => {
                return self.fail(req_id, format!("the sandbox's request bodies in flight are over {} MiB together: this one is not passed to the gateway", self.max_buffered / (1024 * 1024)), out).await
            }
        };
        let Some(sender) = sender else { return };
        match sender.try_send(piece) {
            Ok(()) => {}
            // The gateway answered without reading the rest: nobody waits for it.
            Err(mpsc::error::TrySendError::Closed(_)) => {}
            Err(mpsc::error::TrySendError::Full(_)) => self.fail(req_id, "the gateway did not take the request's body as it came".to_owned(), out).await,
        }
    }

    async fn fail(&self, req_id: &str, why: String, out: &mpsc::Sender<HubFrame>) {
        self.cancel(req_id);
        let _ = out.send(HubFrame::GatewayHttpEnd(GatewayHttpEnd { req_id: req_id.to_owned(), error: Some(why) })).await;
    }
}

/// A body made of the pieces that come through `rx`. Its end is said
/// ([`Piece::End`]); a body whose sender goes without saying it is cut, so a
/// half-sent body never reaches the gateway as if it were whole. A body
/// whose next piece takes longer than `idle` is cut too, which ends its
/// request and frees its slot.
fn chunked_body(rx: mpsc::Receiver<Piece>, idle: Duration) -> ReqBody {
    let stream = futures_util::stream::unfold(Some(rx), move |rx| async move {
        let mut rx = rx?;
        match tokio::time::timeout(idle, rx.recv()).await {
            Ok(Some(Piece::Data(bytes))) => Some((Ok(Frame::data(bytes)), Some(rx))),
            Ok(Some(Piece::End)) => None,
            Ok(None) => Some((Err(std::io::Error::other("the sandbox's request body was cut off")), None)),
            Err(_) => Some((Err(std::io::Error::other(format!("no more of the sandbox's request body came for {} s", idle.as_secs_f32()))), None)),
        }
    });
    BodyExt::boxed_unsync(StreamBody::new(stream))
}

/// One request to the gateway, and its answer back as frames.
async fn forward(client: Client<HttpConnector, ReqBody>, request: hyper::Request<ReqBody>, req_id: String, out: mpsc::Sender<HubFrame>, in_flight: Arc<Mutex<HashMap<String, InFlight>>>) {
    let end = run(client, request, &req_id, &out).await;
    // Out of the map first: a cancel that comes after the end finds nothing.
    in_flight.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&req_id);
    let _ = out.send(HubFrame::GatewayHttpEnd(GatewayHttpEnd { req_id, error: end.err() })).await;
}

async fn run(client: Client<HttpConnector, ReqBody>, request: hyper::Request<ReqBody>, req_id: &str, out: &mpsc::Sender<HubFrame>) -> Result<(), String> {
    let response = client.request(request).await.map_err(|err| format!("the gateway did not answer: {}", chain(&err)))?;
    let headers: Vec<(String, String)> =
        response.headers().iter().filter_map(|(name, value)| value.to_str().ok().map(|value| (name.as_str().to_owned(), value.to_owned()))).collect();
    let head = GatewayHttpHead { req_id: req_id.to_owned(), status: response.status().as_u16(), headers: strip_hop_by_hop(&headers) };
    out.send(HubFrame::GatewayHttpHead(head)).await.map_err(|_| "the sandbox's link is gone".to_owned())?;
    let mut body = response.into_body();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|err| format!("the gateway's answer was cut: {}", chain(&err)))?;
        let Ok(data) = frame.into_data() else { continue };
        // Each piece leaves as it is read: an event stream is never held.
        for piece in data.chunks(RESP_CHUNK) {
            let chunk = GatewayHttpChunk { req_id: req_id.to_owned(), data_b64: b64_encode(piece) };
            out.send(HubFrame::GatewayHttpChunk(chunk)).await.map_err(|_| "the sandbox's link is gone".to_owned())?;
        }
    }
    Ok(())
}

/// An error and every error under it, as one line: the client's own says
/// little (`error from user's Body stream`) without what caused it.
fn chain(err: &dyn std::error::Error) -> String {
    let mut text = err.to_string();
    let mut under = err.source();
    while let Some(cause) = under {
        let said = cause.to_string();
        if !text.contains(&said) {
            text.push_str(": ");
            text.push_str(&said);
        }
        under = cause.source();
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::sandbox_tunnel::{GatewayHttpCancel, GatewayHttpReqChunk, GatewayHttpReqEnd};
    use std::time::Duration;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::{TcpListener, TcpStream};

    const SOON: Duration = Duration::from_secs(5);

    /// The external gateway address a forwarder is made for: loopback as
    /// it is, a wildcard as the same family's loopback, nothing else.
    #[test]
    fn a_models_address_is_taken_on_loopback_and_a_wildcard_is_made_loopback() {
        assert_eq!(tunnel_base("http://127.0.0.1:4100").unwrap(), "http://127.0.0.1:4100");
        assert_eq!(tunnel_base("http://127.0.0.1:4100/").unwrap(), "http://127.0.0.1:4100");
        assert_eq!(tunnel_base("http://[::1]:4100").unwrap(), "http://[::1]:4100");
        assert_eq!(tunnel_base("http://0.0.0.0:4100").unwrap(), "http://127.0.0.1:4100");
        assert_eq!(tunnel_base("http://[::]:4100/").unwrap(), "http://[::1]:4100");
        for refused in [
            "http://100.64.0.10:7422",
            "http://10.0.0.1:4100",
            "http://[fd7a:115c:a1e0::1]:4100",
            "http://localhost:4100",
            "http://gateway.internal:4100",
            "https://127.0.0.1:4100",
            "http://user@127.0.0.1:4100",
            "http://127.0.0.1:4100/v1",
            "http://127.0.0.1:4100/?_token=x",
            "http://0.0.0.0:4100/v1",
            "127.0.0.1:4100",
            "",
        ] {
            assert!(tunnel_base(refused).is_err(), "{refused:?} was taken");
        }
        // What it gives, a forwarder is made with.
        for taken in ["http://0.0.0.0:4100", "http://[::]:4100", "http://127.0.0.1:4100"] {
            GatewayTunnelForwarder::new(&tunnel_base(taken).unwrap()).unwrap();
        }
    }

    /// What is said of a refused address never carries its user, password
    /// or query: it is shown to every thread (`places.targets`).
    #[test]
    fn a_refused_address_is_said_without_its_secrets() {
        for secret in [
            "http://user:s3cr3t@127.0.0.1:4100",
            "http://127.0.0.1:4100/?_token=s3cr3t",
            "http://u:s3cr3t@100.64.0.10:7422/?k=s3cr3t",
            "https://user:s3cr3t@127.0.0.1:4100",
            "http://127.0.0.1:4100/v1?_token=s3cr3t",
            "not a url @ s3cr3t ?",
        ] {
            let why = tunnel_base(secret).unwrap_err();
            assert!(!why.contains("s3cr3t"), "{secret:?}: {why}");
            let why = GatewayTunnelForwarder::new(secret).unwrap_err();
            assert!(!why.contains("s3cr3t"), "{secret:?}: {why}");
        }
        // The host and port are still said, to find the setting by.
        let why = tunnel_base("http://user:s3cr3t@100.64.0.10:7422").unwrap_err();
        assert!(why.contains("http://100.64.0.10:7422"), "{why}");
    }

    /// The forwarder itself never takes anything but a loopback IP.
    #[test]
    fn a_forwarder_is_made_only_for_a_loopback_ip() {
        for refused in ["http://0.0.0.0:4100", "http://[::]:4100", "http://100.64.0.10:7422", "http://localhost:4100", "https://127.0.0.1:1", "http://127.0.0.1:1/v1"] {
            assert!(GatewayTunnelForwarder::new(refused).is_err(), "{refused:?} was taken");
        }
        GatewayTunnelForwarder::new("http://[::1]:4100").unwrap();
    }

    /// What a stand-in gateway was sent: the head's lines and the body.
    #[derive(Debug)]
    struct Seen {
        line: String,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
    }

    /// Read one request, its body whole (sized or chunked).
    async fn read_request(reader: &mut BufReader<TcpStream>) -> Seen {
        let mut line = String::new();
        reader.read_line(&mut line).await.unwrap();
        let mut headers = Vec::new();
        loop {
            let mut header = String::new();
            reader.read_line(&mut header).await.unwrap();
            let header = header.trim_end().to_owned();
            if header.is_empty() {
                break;
            }
            let (name, value) = header.split_once(':').unwrap();
            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_owned()));
        }
        let get = |name: &str| headers.iter().find(|(n, _)| n == name).map(|(_, v)| v.clone());
        let mut body = Vec::new();
        if let Some(length) = get("content-length") {
            body.resize(length.parse().unwrap(), 0);
            reader.read_exact(&mut body).await.unwrap();
        } else if get("transfer-encoding").is_some_and(|v| v.contains("chunked")) {
            loop {
                let mut size = String::new();
                reader.read_line(&mut size).await.unwrap();
                let size = usize::from_str_radix(size.trim(), 16).unwrap();
                let mut piece = vec![0; size + 2];
                reader.read_exact(&mut piece).await.unwrap();
                if size == 0 {
                    break;
                }
                body.extend_from_slice(&piece[..size]);
            }
        }
        Seen { line: line.trim_end().to_owned(), headers, body }
    }

    async fn next(rx: &mut mpsc::Receiver<HubFrame>) -> HubFrame {
        tokio::time::timeout(SOON, rx.recv()).await.expect("a frame in time").expect("the forwarder is there")
    }

    fn req(id: &str, method: &str, path: &str, body: &[u8]) -> NodeFrame {
        NodeFrame::GatewayHttpReq(GatewayHttpReq {
            req_id: id.into(),
            method: method.into(),
            path_and_query: path.into(),
            headers: vec![
                ("authorization".into(), "Bearer turn-scoped-token".into()),
                ("content-type".into(), "application/json".into()),
                ("anthropic-version".into(), "2023-06-01".into()),
                ("connection".into(), "x-hop".into()),
                ("x-hop".into(), "dropped".into()),
                ("te".into(), "trailers".into()),
            ],
            body_b64: b64_encode(body),
            body_chunked: false,
        })
    }

    #[test]
    fn only_a_loopback_http_gateway_is_taken() {
        for good in ["http://127.0.0.1:4100", "http://127.0.0.1:4100/", "http://127.0.0.2:9", "http://[::1]:80"] {
            assert!(GatewayTunnelForwarder::new(good).is_ok(), "{good}");
        }
        for bad in ["https://127.0.0.1:1", "http://10.0.0.1:1", "http://example.com", "http://localhost:9", "http://user@127.0.0.1:1", "http://127.0.0.1:1/v1", "127.0.0.1:1", ""] {
            assert!(GatewayTunnelForwarder::new(bad).is_err(), "{bad}");
        }
    }

    /// A stand-in gateway answering `ok` to every request, counting the
    /// connections it was dialled on.
    async fn counting_gateway() -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let dialled = Arc::new(AtomicUsize::new(0));
        let count = dialled.clone();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { return };
                count.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut reader = BufReader::new(stream);
                    let _ = read_request(&mut reader).await;
                    let mut stream = reader.into_inner();
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok").await;
                });
            }
        });
        (base, dialled)
    }

    /// The status a request is answered with, or the error it ends with.
    async fn answered(forwarder: &GatewayTunnelForwarder, id: &str, out: &mpsc::Sender<HubFrame>, rx: &mut mpsc::Receiver<HubFrame>) -> Result<u16, String> {
        assert!(forwarder.handle(req(id, "POST", "/v1/messages", b"{}"), out).await.is_none());
        let mut status = None;
        loop {
            match next(rx).await {
                HubFrame::GatewayHttpHead(head) if head.req_id == id => status = Some(head.status),
                HubFrame::GatewayHttpEnd(end) if end.req_id == id => {
                    return match (status, end.error) {
                        (Some(status), None) => Ok(status),
                        (_, Some(why)) => Err(why),
                        (None, None) => Err("ended with no head".into()),
                    }
                }
                _ => {}
            }
        }
    }

    /// A forwarder made from what the hub says of its gateway now sends each
    /// request where it says then: while it says the gateway cannot be
    /// reached, a request is refused with why and nothing is dialled, not
    /// even the loopback port it was reached on before (another program may
    /// hold it, and would be sent the thread's token); once it says the
    /// gateway can be reached again, the same forwarder sends again.
    #[tokio::test]
    async fn a_live_forwarder_stops_sending_while_the_gateway_cannot_be_reached_and_sends_again_once_it_can() {
        let (base, dialled) = counting_gateway().await;
        let live = Arc::new(RwLock::new(Ok(base.clone())));
        let forwarder = GatewayTunnelForwarder::from_live(live.clone());
        let (out, mut rx) = mpsc::channel(16);
        assert_eq!(answered(&forwarder, "a1", &out, &mut rx).await, Ok(200));
        assert_eq!(dialled.load(Ordering::SeqCst), 1);

        // The gateway lost its loopback listener: another program holds the
        // port now, and is never dialled.
        let (squatter, squatted) = counting_gateway().await;
        let why = format!("the gateway could not listen on {} (Address already in use)", squatter.trim_start_matches("http://"));
        *live.write().unwrap() = Err(why.clone());
        let refused = answered(&forwarder, "a2", &out, &mut rx).await.unwrap_err();
        assert!(refused.contains(crate::sandbox_links::NO_MODEL_ACCESS) && refused.contains(&why), "{refused}");
        assert_eq!(forwarder.base(), Err(why));
        // A base off loopback, however it got there, is refused too.
        *live.write().unwrap() = Ok("http://10.0.0.1:1".into());
        let refused = answered(&forwarder, "a3", &out, &mut rx).await.unwrap_err();
        assert!(refused.contains("loopback"), "{refused}");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!((dialled.load(Ordering::SeqCst), squatted.load(Ordering::SeqCst)), (1, 0), "a refused request was dialled");
        assert_eq!(forwarder.in_flight(), 0);

        // A gateway started again that has the listener: the same forwarder
        // sends there again.
        *live.write().unwrap() = Ok(format!("{base}/"));
        assert_eq!(answered(&forwarder, "a4", &out, &mut rx).await, Ok(200));
        assert_eq!((dialled.load(Ordering::SeqCst), squatted.load(Ordering::SeqCst)), (2, 0));
    }

    #[test]
    fn a_base_is_checked_as_a_forwarder_checks_it() {
        assert_eq!(GatewayTunnelForwarder::validate_base("http://127.0.0.1:4100/").unwrap(), "http://127.0.0.1:4100");
        assert_eq!(GatewayTunnelForwarder::validate_base("http://[::1]:4100").unwrap(), "http://[::1]:4100");
        for bad in ["http://0.0.0.0:4100", "http://100.64.0.10:7422", "http://localhost:4100", "http://u@127.0.0.1:1", "http://127.0.0.1:1/v1"] {
            assert!(GatewayTunnelForwarder::validate_base(bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn a_request_off_the_gateways_origin_never_leaves_the_hub() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let forwarder = GatewayTunnelForwarder::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let (out, mut rx) = mpsc::channel(16);
        for (i, path) in ["http://evil.example/x", "//evil.example/x", "/a/../admin", "/a@evil.example", "/%2e%2e/x", "/x\r\nHost: evil", "v1/messages"].iter().enumerate() {
            assert!(forwarder.handle(req(&format!("r{i}"), "POST", path, b"{}"), &out).await.is_none());
            match next(&mut rx).await {
                HubFrame::GatewayHttpEnd(end) => assert!(end.error.is_some_and(|e| e.contains("refused")), "{path}"),
                other => panic!("{other:?}"),
            }
        }
        assert!(forwarder.handle(req("m", "CONNECT", "/", b""), &out).await.is_none());
        assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpEnd(GatewayHttpEnd { error: Some(_), .. })));
        assert!(forwarder.handle(req("bad id!", "POST", "/v1/messages", b""), &out).await.is_none());
        assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpEnd(GatewayHttpEnd { error: Some(_), .. })));
        // Nothing dialled the gateway.
        assert!(tokio::time::timeout(Duration::from_millis(200), listener.accept()).await.is_err());
        assert_eq!(forwarder.in_flight(), 0);
        // A frame that is not the tunnel's is given back.
        assert!(forwarder.handle(NodeFrame::Unknown, &out).await.is_some());
    }

    #[tokio::test]
    async fn an_event_stream_comes_back_piece_by_piece_with_its_credentials_passed_and_hops_dropped() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let forwarder = GatewayTunnelForwarder::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let (out, mut rx) = mpsc::channel(64);
        // The gateway writes each event only once the one before it reached
        // the sandbox's side: nothing is held back anywhere between.
        let (go_tx, mut go_rx) = mpsc::channel::<()>(4);
        let (seen_tx, seen_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(stream);
            let seen = read_request(&mut reader).await;
            let _ = seen_tx.send(seen);
            let mut stream = reader.into_inner();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: keep-alive, x-resp-hop\r\nX-Resp-Hop: 1\r\nX-Request-Id: abc\r\nTransfer-Encoding: chunked\r\n\r\n")
                .await
                .unwrap();
            for event in ["data: one\n\n", "data: two\n\n", "data: three\n\n"] {
                stream.write_all(format!("{:x}\r\n{event}\r\n", event.len()).as_bytes()).await.unwrap();
                stream.flush().await.unwrap();
                if go_rx.recv().await.is_none() {
                    return;
                }
            }
            stream.write_all(b"0\r\n\r\n").await.unwrap();
        });
        assert!(forwarder.handle(req("sse1", "POST", "/v1/messages?beta=true", br#"{"stream":true}"#), &out).await.is_none());
        let head = match next(&mut rx).await {
            HubFrame::GatewayHttpHead(head) => head,
            other => panic!("{other:?}"),
        };
        assert_eq!((head.req_id.as_str(), head.status), ("sse1", 200));
        let names: Vec<String> = head.headers.iter().map(|(n, _)| n.to_ascii_lowercase()).collect();
        assert!(names.contains(&"content-type".to_owned()) && names.contains(&"x-request-id".to_owned()), "{names:?}");
        assert!(!names.iter().any(|n| n == "connection" || n == "x-resp-hop" || n == "transfer-encoding"), "{names:?}");
        for event in ["data: one\n\n", "data: two\n\n", "data: three\n\n"] {
            match next(&mut rx).await {
                HubFrame::GatewayHttpChunk(chunk) => assert_eq!(b64_decode(&chunk.data_b64).unwrap(), event.as_bytes()),
                other => panic!("{other:?}"),
            }
            go_tx.send(()).await.unwrap();
        }
        assert_eq!(next(&mut rx).await, HubFrame::GatewayHttpEnd(GatewayHttpEnd { req_id: "sse1".into(), error: None }));
        let seen = seen_rx.await.unwrap();
        assert_eq!(seen.line, "POST /v1/messages?beta=true HTTP/1.1");
        assert_eq!(seen.body, br#"{"stream":true}"#);
        let get = |name: &str| seen.headers.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str());
        assert_eq!(get("authorization"), Some("Bearer turn-scoped-token"));
        assert_eq!(get("anthropic-version"), Some("2023-06-01"));
        assert!(get("x-hop").is_none() && get("te").is_none(), "{:?}", seen.headers);
        assert!(get("host").is_some_and(|h| h.starts_with("127.0.0.1:")), "the gateway's own host: {:?}", seen.headers);
        assert_eq!(forwarder.in_flight(), 0);
    }

    #[tokio::test]
    async fn a_chunked_body_reaches_the_gateway_whole() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let forwarder = GatewayTunnelForwarder::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let (out, mut rx) = mpsc::channel(16);
        let (seen_tx, seen_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(stream);
            let seen = read_request(&mut reader).await;
            let _ = seen_tx.send(seen);
            reader.into_inner().write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok").await.unwrap();
        });
        let body: Vec<u8> = (0..REQ_CHUNK * 2 + 99).map(|i| (i % 251) as u8).collect();
        let mut frame = req("big", "POST", "/v1/messages", b"");
        if let NodeFrame::GatewayHttpReq(req) = &mut frame {
            req.body_b64.clear();
            req.body_chunked = true;
        }
        forwarder.handle(frame, &out).await;
        for piece in body.chunks(REQ_CHUNK) {
            forwarder.handle(NodeFrame::GatewayHttpReqChunk(GatewayHttpReqChunk { req_id: "big".into(), data_b64: b64_encode(piece) }), &out).await;
        }
        forwarder.handle(NodeFrame::GatewayHttpReqEnd(GatewayHttpReqEnd { req_id: "big".into() }), &out).await;
        assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpHead(GatewayHttpHead { status: 200, .. })));
        assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpChunk(_)));
        assert_eq!(next(&mut rx).await, HubFrame::GatewayHttpEnd(GatewayHttpEnd { req_id: "big".into(), error: None }));
        assert_eq!(seen_rx.await.unwrap().body, body);
    }

    #[tokio::test]
    async fn a_cancel_stops_the_request_to_the_gateway_and_cancel_all_stops_every_one() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let forwarder = GatewayTunnelForwarder::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let (out, mut rx) = mpsc::channel(16);
        // The gateway starts an endless stream, then waits for its client to go.
        let (closed_tx, mut closed_rx) = mpsc::channel::<()>(4);
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { return };
                let closed = closed_tx.clone();
                tokio::spawn(async move {
                    let mut reader = BufReader::new(stream);
                    read_request(&mut reader).await;
                    let mut stream = reader.into_inner();
                    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n6\r\ndata:\n\r\n").await.unwrap();
                    let mut sink = [0u8; 64];
                    // Zero bytes read: the hub let go of the request.
                    while stream.read(&mut sink).await.is_ok_and(|n| n > 0) {}
                    let _ = closed.send(()).await;
                });
            }
        });
        forwarder.handle(req("c1", "POST", "/v1/messages", b"{}"), &out).await;
        assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpHead(_)));
        assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpChunk(_)));
        assert_eq!(forwarder.in_flight(), 1);
        forwarder.handle(NodeFrame::GatewayHttpCancel(GatewayHttpCancel { req_id: "c1".into() }), &out).await;
        assert_eq!(forwarder.in_flight(), 0);
        tokio::time::timeout(SOON, closed_rx.recv()).await.expect("the gateway saw the request go");

        for id in ["d1", "d2"] {
            forwarder.handle(req(id, "POST", "/v1/messages", b"{}"), &out).await;
            assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpHead(_)));
            assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpChunk(_)));
        }
        assert_eq!(forwarder.in_flight(), 2);
        forwarder.cancel_all();
        assert_eq!(forwarder.in_flight(), 0);
        for _ in 0..2 {
            tokio::time::timeout(SOON, closed_rx.recv()).await.expect("the gateway saw every request go");
        }
        // Nothing more is said of a cancelled request.
        assert!(tokio::time::timeout(Duration::from_millis(200), rx.recv()).await.is_err());
    }

    #[tokio::test]
    async fn a_gateway_that_is_not_there_ends_the_request_with_its_error() {
        let port = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
        let forwarder = GatewayTunnelForwarder::new(&format!("http://127.0.0.1:{port}")).unwrap();
        let (out, mut rx) = mpsc::channel(4);
        forwarder.handle(req("gone", "GET", "/v1/models", b""), &out).await;
        match next(&mut rx).await {
            HubFrame::GatewayHttpEnd(end) => assert!(end.error.is_some_and(|e| e.contains("did not answer"))),
            other => panic!("{other:?}"),
        }
        assert_eq!(forwarder.in_flight(), 0);
    }

    /// A stand-in gateway that takes connections, reads all it is sent and
    /// never answers. Says each connection it saw go.
    async fn holding_gateway() -> (String, mpsc::Receiver<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel(16);
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else { return };
                let tx = tx.clone();
                tokio::spawn(async move {
                    let mut sink = [0u8; 16 * 1024];
                    while stream.read(&mut sink).await.is_ok_and(|n| n > 0) {}
                    let _ = tx.send(()).await;
                });
            }
        });
        (base, rx)
    }

    /// A stand-in gateway that answers every request with the start of an
    /// endless event stream, and says each connection it saw go.
    async fn streaming_gateway() -> (String, mpsc::Receiver<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel(16);
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { return };
                let tx = tx.clone();
                tokio::spawn(async move {
                    let mut reader = BufReader::new(stream);
                    read_request(&mut reader).await;
                    let mut stream = reader.into_inner();
                    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n6\r\ndata:\n\r\n").await.unwrap();
                    let mut sink = [0u8; 64];
                    while stream.read(&mut sink).await.is_ok_and(|n| n > 0) {}
                    let _ = tx.send(()).await;
                });
            }
        });
        (base, rx)
    }

    fn chunked(id: &str) -> NodeFrame {
        let mut frame = req(id, "POST", "/v1/messages", b"");
        if let NodeFrame::GatewayHttpReq(req) = &mut frame {
            req.body_b64.clear();
            req.body_chunked = true;
        }
        frame
    }

    fn piece(id: &str, data_b64: String) -> NodeFrame {
        NodeFrame::GatewayHttpReqChunk(GatewayHttpReqChunk { req_id: id.into(), data_b64 })
    }

    async fn ended_with_error(rx: &mut mpsc::Receiver<HubFrame>, id: &str) -> String {
        match next(rx).await {
            HubFrame::GatewayHttpEnd(GatewayHttpEnd { req_id, error: Some(error) }) if req_id == id => error,
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn an_inline_body_over_its_cap_is_refused_before_or_after_it_is_decoded() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let forwarder = GatewayTunnelForwarder::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let (out, mut rx) = mpsc::channel(16);
        // Longer than any body of the cap encodes to: never decoded.
        let mut frame = req("inline1", "POST", "/v1/messages", b"");
        if let NodeFrame::GatewayHttpReq(req) = &mut frame {
            req.body_b64 = "A".repeat(b64_max_len(REQ_INLINE_MAX) + 4);
        }
        forwarder.handle(frame, &out).await;
        assert!(ended_with_error(&mut rx, "inline1").await.contains("inline"));
        // One byte over the cap encodes to the same length: refused once decoded.
        let over = vec![1u8; REQ_INLINE_MAX + 1];
        assert!(b64_encode(&over).len() <= b64_max_len(REQ_INLINE_MAX));
        forwarder.handle(req("inline2", "POST", "/v1/messages", &over), &out).await;
        assert!(ended_with_error(&mut rx, "inline2").await.contains("inline"));
        assert!(tokio::time::timeout(Duration::from_millis(200), listener.accept()).await.is_err(), "nothing reached the gateway");
        assert_eq!(forwarder.in_flight(), 0);
    }

    #[tokio::test]
    async fn a_piece_over_its_cap_ends_its_request() {
        let (base, _closed) = holding_gateway().await;
        let forwarder = GatewayTunnelForwarder::new(&base).unwrap();
        let (out, mut rx) = mpsc::channel(16);
        forwarder.handle(chunked("p1"), &out).await;
        assert_eq!(forwarder.in_flight(), 1);
        forwarder.handle(piece("p1", "A".repeat(b64_max_len(REQ_CHUNK) + 4)), &out).await;
        assert!(ended_with_error(&mut rx, "p1").await.contains("piece"));
        forwarder.handle(chunked("p2"), &out).await;
        forwarder.handle(piece("p2", b64_encode(&vec![2u8; REQ_CHUNK + 1])), &out).await;
        assert!(ended_with_error(&mut rx, "p2").await.contains("piece"));
        assert_eq!(forwarder.in_flight(), 0);
    }

    #[tokio::test]
    async fn a_chunked_body_over_the_total_cap_ends_its_request_and_handle_never_waits() {
        let (base, _closed) = holding_gateway().await;
        let forwarder = GatewayTunnelForwarder::new(&base).unwrap();
        let (out, mut rx) = mpsc::channel(16);
        forwarder.handle(chunked("t1"), &out).await;
        let full = b64_encode(&vec![7u8; REQ_CHUNK]);
        for _ in 0..REQ_BODY_MAX / REQ_CHUNK {
            // Each returns at once, however the gateway reads.
            tokio::time::timeout(Duration::from_secs(5), forwarder.handle(piece("t1", full.clone()), &out)).await.expect("handle never waits on the gateway");
        }
        assert!(rx.try_recv().is_err(), "a body at the cap is still passed on");
        assert_eq!(forwarder.in_flight(), 1);
        forwarder.handle(piece("t1", b64_encode(b"one byte too many")), &out).await;
        assert!(ended_with_error(&mut rx, "t1").await.contains("MiB"));
        assert_eq!(forwarder.in_flight(), 0);
    }

    #[tokio::test]
    async fn a_second_request_under_an_id_in_flight_leaves_the_first_alone() {
        let (base, mut closed) = streaming_gateway().await;
        let forwarder = GatewayTunnelForwarder::new(&base).unwrap();
        let (out, mut rx) = mpsc::channel(16);
        forwarder.handle(req("dup", "POST", "/v1/messages", b"{}"), &out).await;
        assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpHead(_)));
        assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpChunk(_)));
        forwarder.handle(req("dup", "POST", "/v1/other", b"{}"), &out).await;
        forwarder.handle(chunked("dup"), &out).await;
        assert!(tokio::time::timeout(Duration::from_millis(300), rx.recv()).await.is_err(), "no end is said for the id in flight");
        assert_eq!(forwarder.in_flight(), 1);
        assert!(tokio::time::timeout(Duration::from_millis(300), closed.recv()).await.is_err(), "the first request still runs");
        forwarder.cancel("dup");
        tokio::time::timeout(SOON, closed.recv()).await.expect("the first request ended only with its cancel");
    }

    #[tokio::test]
    async fn requests_past_the_cap_are_refused() {
        assert_eq!(HUB_MAX_IN_FLIGHT, 2 * MAX_IN_FLIGHT);
        let (base, _closed) = streaming_gateway().await;
        let forwarder = GatewayTunnelForwarder::new(&base).unwrap().with_limits(BODY_IDLE_TIMEOUT, 2);
        let (out, mut rx) = mpsc::channel(16);
        for id in ["a1", "a2"] {
            forwarder.handle(req(id, "POST", "/v1/messages", b"{}"), &out).await;
            assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpHead(_)));
            assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpChunk(_)));
        }
        forwarder.handle(req("a3", "POST", "/v1/messages", b"{}"), &out).await;
        assert!(ended_with_error(&mut rx, "a3").await.contains("in flight"));
        assert_eq!(forwarder.in_flight(), 2);
        forwarder.cancel_all();
    }

    #[tokio::test]
    async fn a_cut_off_chunked_body_is_an_error_never_a_short_whole_one() {
        let (tx, rx) = mpsc::channel(4);
        let mut body = chunked_body(rx, Duration::from_secs(5));
        tx.send(Piece::Data(Bytes::from_static(b"half"))).await.unwrap();
        drop(tx);
        let first = body.frame().await.unwrap().unwrap();
        assert_eq!(first.into_data().unwrap(), Bytes::from_static(b"half"));
        assert!(body.frame().await.unwrap().is_err(), "a body whose end was never said is cut");
        // One whose end is said ends cleanly.
        let (tx, rx) = mpsc::channel(4);
        let mut body = chunked_body(rx, Duration::from_secs(5));
        tx.send(Piece::Data(Bytes::from_static(b"whole"))).await.unwrap();
        tx.send(Piece::End).await.unwrap();
        assert!(body.frame().await.unwrap().is_ok());
        assert!(body.frame().await.is_none());
    }

    #[tokio::test]
    async fn chunked_bodies_share_one_budget_and_give_it_back_when_they_end() {
        let (base, _closed) = holding_gateway().await;
        // Room for three pieces across every request together.
        let forwarder = GatewayTunnelForwarder::new(&base).unwrap().with_chunked_budget(3 * REQ_CHUNK);
        let (out, mut rx) = mpsc::channel(16);
        let full = b64_encode(&vec![9u8; REQ_CHUNK]);
        forwarder.handle(chunked("b1"), &out).await;
        forwarder.handle(chunked("b2"), &out).await;
        forwarder.handle(piece("b1", full.clone()), &out).await;
        forwarder.handle(piece("b1", full.clone()), &out).await;
        forwarder.handle(piece("b2", full.clone()), &out).await;
        assert_eq!(forwarder.buffered_bytes(), 3 * REQ_CHUNK);
        assert!(rx.try_recv().is_err(), "within the budget every piece is passed on");
        // One more piece on either request is past the shared budget: that
        // request ends, and what it held is given back.
        forwarder.handle(piece("b2", full.clone()), &out).await;
        let error = ended_with_error(&mut rx, "b2").await;
        assert!(error.contains("together"), "{error}");
        assert_eq!(forwarder.buffered_bytes(), 2 * REQ_CHUNK);
        assert_eq!(forwarder.in_flight(), 1);
        // A cancel gives back the rest.
        forwarder.cancel("b1");
        assert_eq!(forwarder.buffered_bytes(), 0);
        // And a fresh request has the whole budget again.
        forwarder.handle(chunked("b3"), &out).await;
        for _ in 0..3 {
            forwarder.handle(piece("b3", full.clone()), &out).await;
        }
        assert_eq!(forwarder.buffered_bytes(), 3 * REQ_CHUNK);
        assert!(rx.try_recv().is_err());
        // The link dropping gives back everything.
        forwarder.cancel_all();
        assert_eq!(forwarder.buffered_bytes(), 0);
        assert_eq!(MAX_FORWARDER_CHUNKED_BYTES, 256 * 1024 * 1024);
    }

    #[tokio::test]
    async fn a_request_under_an_id_in_flight_is_said_in_the_log_once_however_often_it_comes() {
        let (base, _closed) = streaming_gateway().await;
        let forwarder = GatewayTunnelForwarder::new(&base).unwrap();
        let (out, mut rx) = mpsc::channel(16);
        forwarder.handle(req("same", "POST", "/v1/messages", b"{}"), &out).await;
        assert!(matches!(next(&mut rx).await, HubFrame::GatewayHttpHead(_)));
        for _ in 0..1000 {
            forwarder.handle(req("same", "POST", "/v1/messages", b"{}"), &out).await;
        }
        assert_eq!(forwarder.duplicate_ids(), 1000);
        // Said the first time only: every later one is counted, not logged.
        assert!(!forwarder.note_duplicate());
        assert_eq!(forwarder.in_flight(), 1);
        forwarder.cancel_all();
    }

    #[tokio::test]
    async fn an_abandoned_chunked_body_times_out_and_frees_its_slot() {
        let (base, mut closed) = holding_gateway().await;
        let forwarder = GatewayTunnelForwarder::new(&base).unwrap().with_limits(Duration::from_millis(50), HUB_MAX_IN_FLIGHT);
        let (out, mut rx) = mpsc::channel(16);
        forwarder.handle(chunked("idle"), &out).await;
        forwarder.handle(piece("idle", b64_encode(b"{\"partial\":")), &out).await;
        let error = ended_with_error(&mut rx, "idle").await;
        assert!(error.contains("came for"), "{error}");
        assert_eq!(forwarder.in_flight(), 0);
        tokio::time::timeout(SOON, closed.recv()).await.expect("the gateway's connection was let go");
    }
}
