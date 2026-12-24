//! A device's end: open a tunnel to a hub through the relay.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use pill_link_crypto::{DEFAULT_MAX_MESSAGE, Initiator, MAX_SEALED};
use pill_link_protocol::{HubKey, close};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};

use crate::stream::SecureStream;
use crate::transport::{DeviceOut, FrameRx, FrameTx, Incoming};
use crate::{ClientError, tls_init, tunnel_url};

/// How a device opens its tunnel.
#[derive(Debug, Clone)]
pub struct DeviceOptions {
    /// How long the relay and the hub have to answer the hello.
    pub handshake_timeout: Duration,
    /// The largest message taken from the hub.
    pub max_message: usize,
}

impl Default for DeviceOptions {
    fn default() -> Self {
        Self {
            handshake_timeout: Duration::from_secs(15),
            max_message: DEFAULT_MAX_MESSAGE,
        }
    }
}

/// Opens an end-to-end encrypted stream to the hub with `hub_key`
/// through `relay` (such as `https://pill.link`).
pub async fn connect_device(relay: &str, hub_key: &HubKey) -> Result<SecureStream, ClientError> {
    connect_device_with(relay, hub_key, DeviceOptions::default()).await
}

/// [`connect_device`] with options.
pub async fn connect_device_with(
    relay: &str,
    hub_key: &HubKey,
    options: DeviceOptions,
) -> Result<SecureStream, ClientError> {
    connect_device_url(&tunnel_url(relay, &hub_key.hub_id())?, hub_key, options).await
}

/// Opens a stream through the tunnel at `url` (a full
/// `wss://…/v1/tunnel/<hub_id>` address, for relays behind other paths)
/// and checks, end to end, that the hub answering holds `hub_key`.
pub async fn connect_device_url(
    url: &str,
    hub_key: &HubKey,
    options: DeviceOptions,
) -> Result<SecureStream, ClientError> {
    tls_init();
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_SEALED + 1024))
        .max_frame_size(Some(MAX_SEALED + 1024));
    let (ws, _) = tokio::time::timeout(
        options.handshake_timeout,
        tokio_tungstenite::connect_async_with_config(url, Some(config), true),
    )
    .await
    .map_err(|_| ClientError::Timeout("connecting to the relay"))??;
    let (out_tx, mut in_rx) = pump(ws, "the relay");

    let initiator = Initiator::new(*hub_key);
    out_tx
        .send(DeviceOut::Frame(initiator.hello().into()))
        .await
        .map_err(|_| ClientError::Closed {
            code: 1006,
            reason: "connection lost".into(),
        })?;
    let reply = tokio::time::timeout(options.handshake_timeout, in_rx.recv())
        .await
        .map_err(|_| ClientError::Timeout("waiting for the hub's handshake"))?;
    let session = match reply {
        Some(Incoming::Frame(reply)) => match initiator.finish(&reply) {
            Ok(session) => session,
            Err(err) => {
                let _ = out_tx
                    .send(DeviceOut::Close(close::PROTOCOL, "handshake failed".into()))
                    .await;
                return Err(err.into());
            }
        },
        Some(Incoming::Closed { code, reason }) => return Err(ClientError::Closed { code, reason }),
        None => {
            return Err(ClientError::Closed {
                code: 1006,
                reason: "connection lost".into(),
            });
        }
    };
    Ok(SecureStream::new(
        session,
        FrameTx::Device(out_tx),
        FrameRx::Device(in_rx),
        options.max_message,
    ))
}

/// Moves sealed frames over a WebSocket, in two tasks: what is sent to
/// `out`, and what comes in (each binary message one frame, then how the
/// socket closed). `peer` names the other end in a close reason.
pub(crate) fn pump<S>(ws: WebSocketStream<S>, peer: &'static str) -> (mpsc::Sender<DeviceOut>, mpsc::Receiver<Incoming>)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (mut sink, mut source) = ws.split();

    let (out_tx, mut out_rx) = mpsc::channel::<DeviceOut>(32);
    let (in_tx, in_rx) = mpsc::channel::<Incoming>(64);

    tokio::spawn(async move {
        loop {
            match out_rx.recv().await {
                Some(DeviceOut::Frame(bytes)) => {
                    if sink.send(Message::Binary(bytes)).await.is_err() {
                        return;
                    }
                }
                Some(DeviceOut::Close(code, reason)) => {
                    let frame = CloseFrame {
                        code: CloseCode::from(close::sendable(code)),
                        reason: reason.into(),
                    };
                    let _ = sink.send(Message::Close(Some(frame))).await;
                    break;
                }
                None => {
                    let _ = sink.send(Message::Close(None)).await;
                    break;
                }
            }
        }
        let _ = sink.close().await;
    });

    // The reader stops as soon as nothing takes what it reads (the stream
    // dropped, or a handshake given up): else a peer that never sends nor
    // closes would keep its half of the socket, and so the socket, open.
    tokio::spawn(async move {
        let end = loop {
            let next = tokio::select! {
                biased;
                () = in_tx.closed() => return,
                next = source.next() => next,
            };
            match next {
                Some(Ok(Message::Binary(bytes))) => {
                    if in_tx.send(Incoming::Frame(bytes)).await.is_err() {
                        return;
                    }
                }
                Some(Ok(Message::Close(frame))) => {
                    break match frame {
                        Some(f) => Incoming::Closed {
                            code: f.code.into(),
                            reason: f.reason.as_str().to_owned(),
                        },
                        None => Incoming::Closed {
                            code: 1005,
                            reason: String::new(),
                        },
                    };
                }
                Some(Ok(Message::Text(_))) => {
                    break Incoming::Closed {
                        code: close::PROTOCOL,
                        reason: format!("text frame from {peer}"),
                    };
                }
                Some(Ok(_)) => continue,
                Some(Err(err)) => {
                    break Incoming::Closed {
                        code: 1006,
                        reason: err.to_string(),
                    };
                }
                None => {
                    break Incoming::Closed {
                        code: 1006,
                        reason: "connection lost".into(),
                    };
                }
            }
        };
        let _ = in_tx.send(end).await;
    });

    (out_tx, in_rx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;
    use tokio_tungstenite::tungstenite::protocol::Role;

    #[tokio::test]
    async fn the_pump_lets_a_silent_socket_go_once_nothing_reads_it() {
        let (ours, mut theirs) = tokio::io::duplex(64 * 1024);
        let ws = WebSocketStream::from_raw_socket(ours, Role::Server, None).await;
        let (out_tx, in_rx) = pump(ws, "the peer");
        drop(in_rx);
        drop(out_tx);
        // The other end never writes nor closes: it still sees the end of
        // the socket (after the close frame), as both tasks let it go.
        let mut seen = Vec::new();
        let ended = tokio::time::timeout(Duration::from_secs(5), theirs.read_to_end(&mut seen)).await;
        assert!(ended.is_ok(), "the socket was kept open: {} bytes so far", seen.len());
    }
}
