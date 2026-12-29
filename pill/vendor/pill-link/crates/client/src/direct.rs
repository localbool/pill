//! A hub's end of a stream a device opened straight to it, with no relay
//! between them: on the hub's own address, over a WebSocket the hub
//! accepted itself. The handshake and every frame after it are exactly a
//! tunnel's (`docs/protocol.md`, "End-to-end encryption"): the device sends
//! its hello first, the hub answers proving its Ed25519 key, and the device
//! checks that key against the one it already holds. So whatever carries
//! the socket (a local network, anything on the way) sees only ciphertext,
//! and a host that is not the hub cannot answer the hello.

use std::time::Duration;

use pill_link_crypto::{DEFAULT_MAX_MESSAGE, HubIdentity, MAX_FRAGMENT_V2, respond_limited, sealed_len};
use pill_link_protocol::close;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

use crate::ClientError;
use crate::device::pump;
use crate::stream::SecureStream;
use crate::transport::{FrameRx, FrameTx, Incoming};

/// The largest fragment a device agrees straight with the hub: 256 KiB.
/// Larger fragments (to [`MAX_FRAGMENT_V2`], 512 KiB) only pay through a
/// relay that bills per message; straight to the hub they make the
/// pipeline coarser for nothing (a 10 MiB download on the LAN ran ×0.70 at
/// 512 KiB against 256 KiB in an A/B test), so this stays at 256 KiB.
pub const DIRECT_MAX_FRAGMENT: usize = 256 * 1024;
const _: () = assert!(DIRECT_MAX_FRAGMENT <= MAX_FRAGMENT_V2);
/// The largest WebSocket message read on a direct line: one sealed frame of
/// [`DIRECT_MAX_FRAGMENT`], with room to spare.
const DIRECT_MAX_MESSAGE: usize = sealed_len(DIRECT_MAX_FRAGMENT) + 1024;

/// How a hub takes a direct stream.
#[derive(Debug, Clone)]
pub struct DirectOptions {
    /// How long the device has to send its hello.
    pub handshake_timeout: Duration,
    /// The largest message taken from the device (raise it later with
    /// [`SecureStream::set_max_message`]).
    pub max_message: usize,
}

impl Default for DirectOptions {
    fn default() -> Self {
        Self {
            handshake_timeout: Duration::from_secs(15),
            max_message: DEFAULT_MAX_MESSAGE,
        }
    }
}

/// Takes a device's connection straight to the hub: its WebSocket upgrade
/// (the request still unread on `io`), then the end-to-end handshake as the
/// responder with `identity`: waits for its hello, proves the hub's key,
/// and gives the stream. Each step has `handshake_timeout`. A message
/// larger than one sealed frame is refused at the socket, and a hello that
/// is not one closes the socket with 4000.
pub async fn accept_direct<S>(
    io: S,
    identity: &HubIdentity,
    options: DirectOptions,
) -> Result<SecureStream, ClientError>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    // At most one sealed frame of the largest fragment agreed here, before the
    // device has proved anything: nothing larger is ever read whole.
    let config = WebSocketConfig::default()
        .max_message_size(Some(DIRECT_MAX_MESSAGE))
        .max_frame_size(Some(DIRECT_MAX_MESSAGE));
    let ws = tokio::time::timeout(
        options.handshake_timeout,
        tokio_tungstenite::accept_async_with_config(io, Some(config)),
    )
    .await
    .map_err(|_| ClientError::Timeout("waiting for the device's WebSocket"))?
    .map_err(|err| ClientError::Connect(err.to_string()))?;
    let (out_tx, mut in_rx) = pump(ws, "the device");
    let lost = || ClientError::Closed {
        code: 1006,
        reason: "connection lost".into(),
    };
    let hello = match tokio::time::timeout(options.handshake_timeout, in_rx.recv()).await {
        Ok(Some(Incoming::Frame(hello))) => hello,
        Ok(Some(Incoming::Closed { code, reason })) => return Err(ClientError::Closed { code, reason }),
        Ok(None) => return Err(lost()),
        Err(_) => {
            out_tx.close(close::IDLE_TIMEOUT, "no hello came in time").await;
            return Err(ClientError::Timeout("waiting for the device's hello"));
        }
    };
    // Nothing between the device and the hub limits a frame: a version 2
    // hello gets the fragment it offers, up to DIRECT_MAX_FRAGMENT.
    let (session, reply) = match respond_limited(identity, &hello, DIRECT_MAX_FRAGMENT) {
        Ok(done) => done,
        Err(err) => {
            out_tx.close(close::PROTOCOL, "handshake failed").await;
            return Err(err.into());
        }
    };
    out_tx.send(reply.into()).await.map_err(|_| lost())?;
    Ok(SecureStream::new(
        session,
        FrameTx::Device(out_tx),
        FrameRx::Device(in_rx),
        options.max_message,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DeviceOptions, connect_device_url};
    use pill_link_crypto::HubIdentity;

    /// A hub listening on a local port for direct streams, echoing each message.
    async fn hub(identity: HubIdentity) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let identity = std::sync::Arc::new(identity);
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let identity = identity.clone();
                tokio::spawn(async move {
                    let Ok(mut stream) = accept_direct(tcp, &identity, DirectOptions::default()).await else { return };
                    while let Ok(Some(message)) = stream.recv().await {
                        let _ = stream.send(&message).await;
                    }
                });
            }
        });
        format!("ws://{address}/e2e")
    }

    #[tokio::test]
    async fn a_device_reaches_the_hub_straight_and_end_to_end_with_its_key() {
        let identity = HubIdentity::generate();
        let key = identity.hub_key();
        let url = hub(identity).await;
        let mut device = connect_device_url(&url, &key, DeviceOptions::default()).await.unwrap();
        device.send(b"hello").await.unwrap();
        assert_eq!(device.recv().await.unwrap(), Some(b"hello".to_vec()));
        let big = vec![7u8; 100_000];
        device.send(&big).await.unwrap();
        assert_eq!(device.recv().await.unwrap(), Some(big));
    }

    #[test]
    fn straight_to_the_hub_fragments_stay_at_256_kib() {
        assert_eq!(DIRECT_MAX_FRAGMENT, 256 * 1024);
        assert_eq!(MAX_FRAGMENT_V2, 512 * 1024);
        // A device offering the most (512 KiB) is answered 256 KiB.
        let identity = HubIdentity::generate();
        let hello = pill_link_crypto::Initiator::new_v2(identity.hub_key(), MAX_FRAGMENT_V2).hello();
        let (session, _) = respond_limited(&identity, &hello, DIRECT_MAX_FRAGMENT).unwrap();
        assert_eq!(session.max_fragment(), DIRECT_MAX_FRAGMENT);
        // Before it proves anything, a socket is read at most one such sealed frame at a time.
        assert_eq!(DIRECT_MAX_MESSAGE, 1 + 256 * 1024 + 16 + 1024);
    }

    #[tokio::test]
    async fn a_device_expecting_another_key_is_refused_before_it_sends_anything() {
        let url = hub(HubIdentity::generate()).await;
        let other = HubIdentity::generate().hub_key();
        let refused = connect_device_url(&url, &other, DeviceOptions::default()).await;
        assert!(refused.is_err(), "another hub's key never makes a stream");
    }

    #[tokio::test]
    async fn a_socket_that_says_nothing_or_no_hello_is_closed() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let identity = HubIdentity::generate();
        let taken = tokio::spawn(async move {
            let mut results = Vec::new();
            for _ in 0..2 {
                let (tcp, _) = listener.accept().await.unwrap();
                let options = DirectOptions {
                    handshake_timeout: Duration::from_millis(200),
                    ..DirectOptions::default()
                };
                results.push(accept_direct(tcp, &identity, options).await.err().map(|e| e.to_string()));
            }
            results
        });
        let url = format!("ws://{address}/e2e");
        let (_silent, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
        let (mut plain, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
        use futures_util::SinkExt;
        let _ = plain
            .send(tokio_tungstenite::tungstenite::Message::Binary(b"{\"t\":\"hello\",\"token\":\"x\"}".to_vec().into()))
            .await;
        let results = taken.await.unwrap();
        assert!(results[0].as_deref().is_some_and(|e| e.contains("hello")), "{results:?}");
        assert!(results[1].is_some(), "a plain frame is no hello: {results:?}");
    }

    /// A peer that upgrades, then never sends, reads nor closes: once its
    /// hello is given up on, the hub lets the socket go rather than keep a
    /// reader (and the socket) waiting on it until the peer goes away.
    #[tokio::test]
    async fn a_silent_socket_given_up_on_is_let_go() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let identity = HubIdentity::generate();
        let taken = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let options = DirectOptions {
                handshake_timeout: Duration::from_millis(200),
                ..DirectOptions::default()
            };
            accept_direct(tcp, &identity, options).await.err().map(|e| e.to_string())
        });
        let mut peer = tokio::net::TcpStream::connect(address).await.unwrap();
        peer.write_all(
            b"GET /e2e HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
              Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
        )
        .await
        .unwrap();
        let refused = taken.await.unwrap();
        assert!(refused.as_deref().is_some_and(|e| e.contains("hello")), "{refused:?}");
        // The upgrade, the hub's close frame, then the end of the socket.
        let mut seen = Vec::new();
        let ended = tokio::time::timeout(Duration::from_secs(5), peer.read_to_end(&mut seen)).await;
        assert!(ended.is_ok(), "the hub kept the socket open: {} bytes so far", seen.len());
        assert!(seen.starts_with(b"HTTP/1.1 101"), "{:?}", String::from_utf8_lossy(&seen));
    }

    /// A peer that fills the hub's side of the socket with pongs it never
    /// reads, then says something that is no hello: refused, and the socket
    /// let go in time over a real connection, with nothing from the system
    /// (`TCP_USER_TIMEOUT` is on Linux and Android only) to end it.
    #[tokio::test]
    async fn a_refused_peer_that_reads_nothing_is_let_go() {
        use crate::device::CLOSE_DEADLINE;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let identity = HubIdentity::generate();
        let taken = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            socket2::SockRef::from(&tcp).set_send_buffer_size(4096).unwrap();
            accept_direct(tcp, &identity, DirectOptions::default()).await.err()
        });
        let socket = tokio::net::TcpSocket::new_v4().unwrap();
        socket.set_recv_buffer_size(4096).unwrap();
        let mut peer = socket.connect(address).await.unwrap();
        peer.write_all(
            b"GET /e2e HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
              Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
        )
        .await
        .unwrap();
        // The upgrade's answer is read, and nothing after it.
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            head.push(peer.read_u8().await.unwrap());
        }
        assert!(head.starts_with(b"HTTP/1.1 101"), "{:?}", String::from_utf8_lossy(&head));
        // Masked with zeros: 1 MiB of pings, then a frame that is no hello.
        let mut ping = vec![0x89, 0x80 | 125, 0, 0, 0, 0];
        ping.resize(6 + 125, b'p');
        peer.write_all(&ping.repeat(8192)).await.unwrap();
        peer.write_all(&[0x82, 0x80 | 2, 0, 0, 0, 0, b'n', b'o']).await.unwrap();
        let refused = tokio::time::timeout(Duration::from_secs(10), taken).await;
        let refused = refused.expect("the refusal waited on the peer").unwrap();
        assert!(matches!(refused, Some(ClientError::Crypto(_))), "{refused:?}");

        let started = std::time::Instant::now();
        let gone = async {
            while peer.write_all(&ping).await.is_ok() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        let gone = tokio::time::timeout(CLOSE_DEADLINE + Duration::from_secs(5), gone).await;
        assert!(gone.is_ok(), "the hub kept the socket open");
        // Not at once: the hub was stuck, or this tests nothing.
        assert!(
            started.elapsed() > CLOSE_DEADLINE / 2,
            "let go after {:?}",
            started.elapsed()
        );
    }
}
