//! Screens reaching the hub straight, end to end encrypted (`docs/places.md`,
//! "The local network").
//!
//! On the clients' address, a WebSocket upgrade to exactly [`PATH`] is not
//! the feed's: it is a stream a screen opened straight to the hub, which
//! runs the pill.link end-to-end handshake (`vendor/pill-link/docs/protocol.md`,
//! "End-to-end encryption") with the hub's Ed25519 key, the same key the
//! relay proves, kept sealed in `keys.db`. The screen checks that key
//! against the one it pinned from a welcome over a way it already trusted,
//! before it sends anything of its own. Then the stream is the feed's, as
//! a stream through the relay is ([`crate::relay::bridge`]).
//!
//! So a screen on the local network never sends its token in the clear,
//! and a host on the network posing as the hub cannot answer the hello.
//!
//! As through the relay, a stream that proves nothing is closed: it has
//! [`crate::relay::UNAUTH_TUNNEL_TIMEOUT`] (`PILL_HUB_RELAY_UNAUTH_MS`) in
//! all to upgrade, finish the handshake and send its first frame, and at most
//! [`crate::relay::UNAUTH_TUNNEL_LIMIT`] (`PILL_HUB_RELAY_UNAUTH_LIMIT`)
//! streams may be proving themselves at once; the rest are turned away
//! before the upgrade (503). One refused is waited for a moment as it leaves,
//! so it hears why, with at most [`crate::relay::LEAVING_LIMIT`] others. A hub demoted by a move takes none.

use std::sync::Arc;
use std::time::Duration;

use pill_link_client::{accept_direct, DirectOptions, HubIdentity};
use pill_sync::DirectLine;
use tokio::net::TcpStream;
use tokio::sync::{watch, Semaphore};

use crate::relay::{handshake_then_bridge, Bridging, Counts, Limits, LEAVING_LIMIT};

/// The path a screen opens a direct end-to-end stream on, exactly.
pub const PATH: &str = "/e2e";

/// The hub's end of direct end-to-end streams.
pub struct Direct {
    identity: Arc<HubIdentity>,
    slots: Arc<Semaphore>,
    /// Places for refused screens waited for as they leave.
    leaving: Arc<Semaphore>,
    unauth: Duration,
    limits: Limits,
    counts: Arc<Counts>,
    demoted: watch::Receiver<bool>,
}

impl Direct {
    /// With the hub's Ed25519 key; `unauth` and `unauth_limit` as the
    /// relay's streams have them. `demoted` turning true stops it taking
    /// streams.
    pub fn new(identity: Arc<HubIdentity>, unauth: Duration, unauth_limit: usize, demoted: watch::Receiver<bool>) -> Arc<Direct> {
        Arc::new(Direct { identity, slots: Arc::new(Semaphore::new(unauth_limit.max(1))), leaving: Arc::new(Semaphore::new(LEAVING_LIMIT)), unauth, limits: Limits::default(), counts: Arc::new(Counts::default()), demoted })
    }

    /// The hub's Ed25519 key, as a welcome names it (43 characters of
    /// base64url).
    pub fn key(&self) -> String {
        self.identity.hub_key().to_string()
    }

    /// Takes one connection whose head (still unread) asked to upgrade to
    /// [`PATH`]: the handshake, then the feed, through `serve`.
    pub async fn serve(self: Arc<Self>, mut stream: TcpStream, serve: impl FnOnce(DirectLine)) {
        if *self.demoted.borrow() {
            let _ = crate::front::take_head(&mut stream).await;
            return crate::front::respond(&mut stream, 404, "text/plain", &[], b"", false).await;
        }
        let Ok(slot) = self.slots.clone().try_acquire_owned() else {
            let _ = crate::front::take_head(&mut stream).await;
            return crate::front::respond(&mut stream, 503, "text/plain", &[("retry-after", "1")], b"too many screens connecting: try again shortly", false).await;
        };
        // The upgrade, the handshake and the first frame, all by one
        // deadline from now, as the slot was just taken; nothing larger
        // than one sealed frame is taken.
        // The inner `handshake_timeout` starts later, so this deadline is
        // the one that fires: a device that never says hello gets a bare
        // close rather than `accept_direct`'s 4008.
        let deadline = crate::relay::deadline_after(self.unauth);
        let options = DirectOptions { handshake_timeout: self.unauth, max_message: self.limits.before };
        let bridging = Bridging { deadline, limits: self.limits, slot: Some(slot), counts: self.counts.clone(), leaving: Some(self.leaving.clone()) };
        handshake_then_bridge(accept_direct(stream, &self.identity, options), serve, bridging).await;
    }
}
