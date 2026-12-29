//! Reaching an account's address over TCP: hyper's connector, and on
//! Windows one that tells at once that a loopback address refuses.
//!
//! Windows answers a refused connect (a RST to its SYN) by sending the SYN
//! again, as often as its SYN retransmissions allow, so a provider on this
//! machine that is down was told to every caller only after about 2 s.
//! A SYN to a loopback address is never lost on the way, so there the
//! retransmissions are turned off (`SIO_TCP_INITIAL_RTO`, no SYN
//! retransmissions) and the first refusal is the answer. An address off
//! the machine keeps Windows' own behaviour: a SYN lost on the way there is
//! worth sending again. Elsewhere a refusal is final already, and the
//! connector is hyper's, unchanged.
//!
//! The setting is a wish, not a condition: where Windows refuses it, the
//! connect goes ahead with Windows' own retransmissions. And as Windows
//! refuses a connect to a listener whose backlog is full the same way, a
//! local provider swamped past its backlog is told unreachable at once
//! too, rather than tried again for those 2 s.

use std::time::Duration;

use crate::guard::{Guarded, Names};

/// hyper's connector, its names looked up by [`Names`].
type HttpConnector = hyper_util::client::legacy::connect::HttpConnector<Names>;

/// The TCP connector every client of the gateway reaches an address with:
/// never a cloud's metadata or a link-local one ([`crate::guard`]).
#[cfg(not(windows))]
pub(crate) type Tcp = Guarded<HttpConnector>;

#[cfg(windows)]
pub(crate) type Tcp = Guarded<windows::Tcp>;

/// A connector that gives up on an address after `connect`, with no delay
/// on what it sends, and TCP keep-alive after `keepalive` idle where one is
/// given.
#[cfg(not(windows))]
pub(crate) fn tcp(connect: Duration, keepalive: Option<Duration>) -> Tcp {
    Guarded::new(hyper(connect, keepalive))
}

/// A connector that gives up on an address after `connect`, with no delay
/// on what it sends, and TCP keep-alive after `keepalive` idle where one is
/// given; a loopback address that refuses is told at once.
#[cfg(windows)]
pub(crate) fn tcp(connect: Duration, keepalive: Option<Duration>) -> Tcp {
    Guarded::new(windows::Tcp::new(hyper(connect, keepalive), connect, keepalive))
}

/// hyper's connector, with those settings.
fn hyper(connect: Duration, keepalive: Option<Duration>) -> HttpConnector {
    let mut http = HttpConnector::new_with_resolver(Names::default());
    http.enforce_http(false);
    http.set_nodelay(true);
    http.set_connect_timeout(Some(connect));
    http.set_keepalive(keepalive);
    http
}

/// The addresses of `to` where it is on this machine: a loopback IP
/// address, or `localhost` (as Windows resolves it, IPv6 first), each with
/// its port. None for anywhere else.
#[cfg(any(windows, test))]
fn loopback(to: &hyper::Uri) -> Option<Vec<std::net::SocketAddr>> {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

    let host = to.host()?;
    let port = to.port_u16().unwrap_or(match to.scheme_str() {
        Some("https") => 443,
        _ => 80,
    });
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host.parse::<IpAddr>() {
        return ip.is_loopback().then(|| vec![SocketAddr::new(ip, port)]);
    }
    let name = host.strip_suffix('.').unwrap_or(host);
    name.eq_ignore_ascii_case("localhost").then(|| {
        vec![
            SocketAddr::new(Ipv6Addr::LOCALHOST.into(), port),
            SocketAddr::new(Ipv4Addr::LOCALHOST.into(), port),
        ]
    })
}

#[cfg(test)]
mod tests {
    use super::loopback;

    #[test]
    fn only_loopback_addresses_are_connected_to_here() {
        let at = |uri: &str| loopback(&uri.parse().unwrap());
        assert_eq!(
            at("http://127.0.0.1:8080/x"),
            Some(vec!["127.0.0.1:8080".parse().unwrap()])
        );
        assert_eq!(
            at("https://127.0.0.2/"),
            Some(vec!["127.0.0.2:443".parse().unwrap()])
        );
        assert_eq!(
            at("http://[::1]:9/"),
            Some(vec!["[::1]:9".parse().unwrap()])
        );
        assert_eq!(
            at("http://LocalHost.:7/"),
            Some(vec![
                "[::1]:7".parse().unwrap(),
                "127.0.0.1:7".parse().unwrap()
            ])
        );
        assert_eq!(at("https://api.example.com/v1"), None);
        assert_eq!(at("http://192.0.2.7:80/"), None);
        assert_eq!(at("http://[2001:db8::1]/"), None);
        assert_eq!(at("http://localhost.example.com/"), None);
    }
}

#[cfg(windows)]
mod windows {
    use std::future::Future;
    use std::io;
    use std::net::SocketAddr;
    use std::os::windows::io::AsRawSocket;
    use std::pin::Pin;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::task::{Context, Poll};
    use std::time::Duration;

    use hyper::Uri;
    use hyper_util::rt::TokioIo;
    use socket2::{Domain, Protocol, SockRef, Socket, TcpKeepalive, Type};
    use tokio::net::{TcpSocket, TcpStream};
    use tower_service::Service;
    use windows_sys::Win32::Networking::WinSock::{
        WSAIoctl, SIO_TCP_INITIAL_RTO, SOCKET, SOCKET_ERROR,
        TCP_INITIAL_RTO_NO_SYN_RETRANSMISSIONS, TCP_INITIAL_RTO_PARAMETERS,
    };

    use super::{loopback, HttpConnector};

    type BoxError = Box<dyn std::error::Error + Send + Sync>;

    /// mstcpip.h declares `TCP_INITIAL_RTO_NO_SYN_RETRANSMISSIONS` as
    /// `(USHORT)-2` and stores it in the `UCHAR` `MaxSynRetransmissions`:
    /// the value that field takes is its low byte.
    const NO_SYN_RETRANSMISSIONS: u8 = TCP_INITIAL_RTO_NO_SYN_RETRANSMISSIONS as u8;
    /// mstcpip.h's `TCP_INITIAL_RTO_UNSPECIFIED_RTT`, `(USHORT)-1`: the
    /// round-trip time is left as Windows has it (windows-sys has no such
    /// constant).
    const UNSPECIFIED_RTT: u16 = u16::MAX;

    /// hyper's connector, and for a loopback address a connect of its own
    /// that is refused at once.
    #[derive(Clone)]
    pub(crate) struct Tcp {
        http: HttpConnector,
        connect: Duration,
        keepalive: Option<Duration>,
    }

    impl Tcp {
        pub(super) fn new(
            http: HttpConnector,
            connect: Duration,
            keepalive: Option<Duration>,
        ) -> Tcp {
            Tcp {
                http,
                connect,
                keepalive,
            }
        }
    }

    impl Service<Uri> for Tcp {
        type Response = TokioIo<TcpStream>;
        type Error = BoxError;
        type Future = Pin<Box<dyn Future<Output = Result<Self::Response, BoxError>> + Send>>;

        fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            self.http.poll_ready(cx).map_err(Into::into)
        }

        fn call(&mut self, to: Uri) -> Self::Future {
            if let Some(addresses) = loopback(&to) {
                let (within, keepalive) = (self.connect, self.keepalive);
                return Box::pin(async move {
                    match tokio::time::timeout(within, first_of(&addresses, keepalive)).await {
                        Ok(made) => Ok(TokioIo::new(made?)),
                        Err(_) => Err("the connection was not made in time".into()),
                    }
                });
            }
            let connecting = self.http.call(to);
            Box::pin(async move { connecting.await.map_err(Into::into) })
        }
    }

    /// Connects to the first of `addresses` that takes it, in order; the
    /// last refusal where none does.
    async fn first_of(
        addresses: &[SocketAddr],
        keepalive: Option<Duration>,
    ) -> io::Result<TcpStream> {
        let mut last = io::Error::new(io::ErrorKind::InvalidInput, "no address to connect to");
        for &address in addresses {
            match connect_refused_at_once(address).await {
                Ok(stream) => {
                    stream.set_nodelay(true)?;
                    if let Some(idle) = keepalive {
                        SockRef::from(&stream)
                            .set_tcp_keepalive(&TcpKeepalive::new().with_time(idle))?;
                    }
                    return Ok(stream);
                }
                Err(error) => last = error,
            }
        }
        Err(last)
    }

    /// Connects to `address` with no SYN sent again where Windows allows
    /// it: a refusal is the answer at once.
    pub(super) async fn connect_refused_at_once(address: SocketAddr) -> io::Result<TcpStream> {
        let socket = Socket::new(
            Domain::for_address(address),
            Type::STREAM,
            Some(Protocol::TCP),
        )?;
        fewer_syn_retransmissions(&socket);
        socket.set_nonblocking(true)?;
        TcpSocket::from_std_stream(socket.into())
            .connect(address)
            .await
    }

    /// Whether a refused `SIO_TCP_INITIAL_RTO` was said already.
    static REFUSED_SAID: AtomicBool = AtomicBool::new(false);

    /// Turns off the SYN retransmissions of a socket not yet connected, or
    /// where Windows refuses that, leaves one. Where it refuses both, the
    /// connect goes ahead as Windows has it, said once: never a reason not
    /// to connect.
    fn fewer_syn_retransmissions(socket: &Socket) {
        let Err(error) = max_syn_retransmissions(socket, NO_SYN_RETRANSMISSIONS)
            .or_else(|_| max_syn_retransmissions(socket, 1))
        else {
            return;
        };
        if !REFUSED_SAID.swap(true, Ordering::Relaxed) {
            eprintln!(
                "pill-gateway: SIO_TCP_INITIAL_RTO was refused ({error}); a refused connect to this machine is told only after Windows' own SYN retransmissions"
            );
        }
    }

    /// Sets how many times the SYN of a socket not yet connected is sent
    /// again ([`NO_SYN_RETRANSMISSIONS`]: never).
    fn max_syn_retransmissions(socket: &Socket, most: u8) -> io::Result<()> {
        let parameters = TCP_INITIAL_RTO_PARAMETERS {
            Rtt: UNSPECIFIED_RTT,
            MaxSynRetransmissions: most,
        };
        let mut returned = 0u32;
        // SAFETY: the socket is open for the length of the call; the input
        // is a whole TCP_INITIAL_RTO_PARAMETERS, its size as given; there is
        // no output, no overlapped operation and no completion routine.
        let result = unsafe {
            WSAIoctl(
                socket.as_raw_socket() as SOCKET,
                SIO_TCP_INITIAL_RTO,
                (&raw const parameters).cast(),
                std::mem::size_of::<TCP_INITIAL_RTO_PARAMETERS>() as u32,
                std::ptr::null_mut(),
                0,
                &mut returned,
                std::ptr::null_mut(),
                None,
            )
        };
        if result == SOCKET_ERROR {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use std::net::{Ipv4Addr, Ipv6Addr};
        use std::time::Instant;

        use super::*;
        use crate::guard::Names;

        /// A loopback port bound and not listening: a connect to it is
        /// refused (a RST), and nothing else can take it meanwhile.
        fn refusing() -> (Socket, SocketAddr) {
            let socket = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP)).unwrap();
            socket
                .bind(&SocketAddr::from((Ipv4Addr::LOCALHOST, 0)).into())
                .unwrap();
            let at = socket.local_addr().unwrap().as_socket().unwrap();
            (socket, at)
        }

        fn runtime() -> tokio::runtime::Runtime {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
        }

        #[test]
        fn a_refused_loopback_connect_is_told_at_once() {
            let (_held, at) = refusing();
            runtime().block_on(async {
                let began = Instant::now();
                let error = connect_refused_at_once(at).await.unwrap_err();
                let took = began.elapsed();
                eprintln!("refused loopback connect: {took:?} ({error})");
                assert_eq!(error.kind(), io::ErrorKind::ConnectionRefused, "{error}");
                assert!(
                    took < Duration::from_millis(250),
                    "told only after {took:?}"
                );
            });
        }

        #[test]
        fn an_ipv6_loopback_address_that_listens_is_reached_by_its_address_and_as_localhost() {
            let listener = std::net::TcpListener::bind((Ipv6Addr::LOCALHOST, 0)).unwrap();
            let at = listener.local_addr().unwrap();
            runtime().block_on(async {
                let mut http = HttpConnector::new_with_resolver(Names::default());
                http.enforce_http(false);
                let mut tcp = Tcp::new(http, Duration::from_secs(2), None);
                for uri in [
                    format!("http://[::1]:{}/v1/messages", at.port()),
                    format!("http://localhost:{}/v1/messages", at.port()),
                ] {
                    let io = tcp.call(uri.parse().unwrap()).await.unwrap();
                    assert_eq!(io.inner().peer_addr().unwrap(), at, "{uri}");
                }
            });
            drop(listener);
        }

        #[test]
        fn a_loopback_address_that_listens_is_reached_through_the_connector() {
            let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let at = listener.local_addr().unwrap();
            runtime().block_on(async {
                let mut http = HttpConnector::new_with_resolver(Names::default());
                http.enforce_http(false);
                let mut tcp = Tcp::new(http, Duration::from_secs(2), Some(Duration::from_secs(30)));
                let uri: Uri = format!("http://localhost:{}/v1/messages", at.port())
                    .parse()
                    .unwrap();
                let io = tcp.call(uri).await.unwrap();
                assert_eq!(io.inner().peer_addr().unwrap(), at);
                assert!(io.inner().nodelay().unwrap());
                let (_held, refusing) = refusing();
                let refused: Uri = format!("http://127.0.0.1:{}/", refusing.port())
                    .parse()
                    .unwrap();
                let began = Instant::now();
                assert!(tcp.call(refused).await.is_err());
                assert!(began.elapsed() < Duration::from_millis(250));
            });
            drop(listener);
        }
    }
}
