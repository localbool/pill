//! The client that calls an account's address.
//!
//! One pooled HTTP/1.1 client for each worker. Every socket it opens is
//! also known to the watch, so that a worker given up on has its provider
//! connections closed along with its callers'.
//!
//! A connection that sat idle may have been dropped by something on the
//! way. The client keeps idle ones only briefly, and a request that finds
//! its connection dead before a byte was sent is sent once more on a fresh
//! one. Nothing else is ever sent twice here.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use hyper::rt::{Read, ReadBufCursor, Write};
use hyper::Uri;
use hyper_rustls::HttpsConnector;
use hyper_util::client::legacy::connect::{Connected, Connection};
use hyper_util::client::legacy::Client as PooledClient;
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use tokio::net::TcpStream;
use tower_service::Service;

use crate::connect::{tcp, Tcp};
use crate::relay::Outgoing;
use crate::waits::Waits;
use crate::watch::{Release, Watch, WorkerId};

pub(crate) type Client = PooledClient<InTime<HttpsConnector<Watched>>, Outgoing>;

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// An idle connection to a provider is kept this long.
const IDLE: Duration = Duration::from_secs(20);
/// The most the client holds of an answer it has read and not passed on.
pub(crate) const READ_BUFFER: usize = 64 * 1024;

/// The TLS settings (`crate::tls`): the system's certificates, and the
/// files of certificates the gateway is told to trust as well. Reading the
/// system's takes long enough to matter, so it is done once, before any
/// worker starts.
pub(crate) type Tls = Arc<rustls::ClientConfig>;

pub(crate) use crate::tls::client_config as tls;
pub(crate) use crate::tls::handshake_failure as tls_failure;

pub(crate) fn client(watch: Arc<Watch>, worker: WorkerId, waits: &Waits, tls: &Tls) -> Client {
    let watched = Watched {
        inner: tcp(waits.connect(), Some(Duration::from_secs(30))),
        watch,
        worker,
    };
    let connector = InTime {
        inner: HttpsConnector::from((watched, tls.clone())),
        within: waits.connect(),
    };
    PooledClient::builder(TokioExecutor::new())
        .pool_idle_timeout(IDLE)
        .pool_timer(TokioTimer::new())
        .http1_max_buf_size(READ_BUFFER)
        .build(connector)
}

/// A connector whose whole work has one time to be done in: reaching the
/// address and, where it is reached over TLS, the handshake too. An address
/// that takes a connection and then says nothing is given up on as one
/// that cannot be reached is.
#[derive(Clone)]
pub(crate) struct InTime<C> {
    inner: C,
    within: Duration,
}

impl<C> Service<Uri> for InTime<C>
where
    C: Service<Uri>,
    C::Future: Send + 'static,
    C::Error: Into<BoxError>,
{
    type Response = C::Response;
    type Error = BoxError;
    type Future = Pin<Box<dyn Future<Output = Result<C::Response, BoxError>> + Send>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx).map_err(Into::into)
    }

    fn call(&mut self, to: Uri) -> Self::Future {
        let connecting = self.inner.call(to);
        let within = self.within;
        Box::pin(async move {
            match tokio::time::timeout(within, connecting).await {
                Ok(made) => made.map_err(Into::into),
                Err(_) => Err("the connection was not made in time".into()),
            }
        })
    }
}

/// The TCP connector, with every socket it opens also known to the watch.
#[derive(Clone)]
pub(crate) struct Watched {
    inner: Tcp,
    watch: Arc<Watch>,
    worker: WorkerId,
}

impl Service<Uri> for Watched {
    type Response = WatchedIo;
    type Error = BoxError;
    type Future = Pin<Box<dyn Future<Output = Result<WatchedIo, BoxError>> + Send>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx).map_err(Into::into)
    }

    fn call(&mut self, to: Uri) -> Self::Future {
        let connecting = self.inner.call(to);
        let watch = self.watch.clone();
        let worker = self.worker;
        Box::pin(async move {
            let io = connecting.await?;
            let held = watch.hold(io.inner(), worker);
            Ok::<_, BoxError>(WatchedIo { _held: held, io })
        })
    }
}

/// A provider's connection. Dropping it lets it go from the watch, and
/// then closes it: in that order, which is the order of the fields.
pub(crate) struct WatchedIo {
    _held: Release,
    io: TokioIo<TcpStream>,
}

impl Read for WatchedIo {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: ReadBufCursor<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_read(cx, buf)
    }
}

impl Write for WatchedIo {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.io).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }

    fn is_write_vectored(&self) -> bool {
        self.io.is_write_vectored()
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[std::io::IoSlice<'_>],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.io).poll_write_vectored(cx, bufs)
    }
}

impl Connection for WatchedIo {
    fn connected(&self) -> Connected {
        self.io.connected()
    }
}
