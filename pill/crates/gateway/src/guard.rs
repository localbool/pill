//! The addresses nothing here is ever sent to, whoever named them: a cloud
//! machine's metadata service, which gives whoever asks from the machine the
//! machine's own credentials, and every other link-local address. An API
//! provider's or a forge's address is typed in or proposed by an agent, and is
//! tried with a request; without this, one that leads there would read the
//! metadata of the hub's own machine.
//!
//! Weighed as the connection is made, on the address it is made to: a name is
//! looked up once and what it gives is what is connected to, so one that
//! resolves elsewhere the next time (DNS rebinding) gains nothing. A name with
//! other addresses too is reached at those. The machine itself, a private
//! network and the tailnet are reached as ever: that is where a router or a
//! forge of the owner's own is.

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::pin::Pin;
use std::task::{Context, Poll};

use hyper::Uri;
use hyper_util::client::legacy::connect::dns::{GaiResolver, Name};
use tower_service::Service;

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Why a connection was not made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OffLimits;

/// What it says.
pub const OFF_LIMITS: &str = "the address leads to this machine's cloud metadata or a link-local address, where nothing is sent";

impl std::fmt::Display for OffLimits {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(OFF_LIMITS)
    }
}

impl std::error::Error for OffLimits {}

/// Metadata services at IPv6 addresses that are not link-local: Amazon's (and
/// its containers' credentials), and Google's.
const METADATA_V6: [Ipv6Addr; 3] = [
    Ipv6Addr::new(0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254),
    Ipv6Addr::new(0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x23),
    Ipv6Addr::new(0xfd20, 0xce, 0, 0, 0, 0, 0, 0x254),
];

/// The same at IPv4 ones: Alibaba Cloud's, which is in the range a tailnet
/// uses too, and Azure's host (WireServer), a public one.
const METADATA_V4: [Ipv4Addr; 2] = [Ipv4Addr::new(100, 100, 100, 200), Ipv4Addr::new(168, 63, 129, 16)];

/// Whether `ip` is one nothing is sent to: `169.254.0.0/16`, `fe80::/10`, or a
/// metadata service's; an IPv4 one written inside an IPv6 one too (mapped,
/// compatible, NAT64's `64:ff9b::/96`, 6to4's `2002::/16`).
pub fn off_limits(ip: IpAddr) -> bool {
    let never = |v4: Ipv4Addr| v4.is_link_local() || METADATA_V4.contains(&v4);
    match ip.to_canonical() {
        IpAddr::V4(v4) => never(v4),
        IpAddr::V6(v6) => {
            let s = v6.segments();
            let v4 = |high: u16, low: u16| Ipv4Addr::from((u32::from(high) << 16) | u32::from(low));
            let inside = match s {
                [0, 0, 0, 0, 0, 0, high, low] | [0x64, 0xff9b, 0, 0, 0, 0, high, low] | [0x2002, high, low, ..] => Some(v4(high, low)),
                _ => None,
            };
            (s[0] & 0xffc0) == 0xfe80 || METADATA_V6.contains(&v6) || inside.is_some_and(never)
        }
    }
}

/// Whether `uri` names such an address itself, not by a name.
pub fn names_off_limits(uri: &Uri) -> bool {
    let host = uri.host().unwrap_or_default();
    // An address with a zone (`fe80::1%en0`) is link-local's alone.
    let host = host.trim_start_matches('[').trim_end_matches(']').split('%').next().unwrap_or_default();
    host.parse::<IpAddr>().is_ok_and(off_limits)
}

/// Whether `error` (a client's, or what is beneath it) is [`OffLimits`].
pub fn is_off_limits(error: &(dyn std::error::Error + 'static)) -> bool {
    let mut at = Some(error);
    while let Some(error) = at {
        if error.is::<OffLimits>() {
            return true;
        }
        // What an `io::Error` was made of is not its source.
        at = match error.downcast_ref::<std::io::Error>().and_then(std::io::Error::get_ref) {
            Some(held) => Some(held as &(dyn std::error::Error + 'static)),
            None => error.source(),
        };
    }
    false
}

/// The system's own lookup of a name, without the addresses nothing is sent
/// to; a name with no other is [`OffLimits`].
#[derive(Clone)]
pub struct Names<R = GaiResolver>(R);

impl Default for Names {
    fn default() -> Names {
        Names(GaiResolver::new())
    }
}

impl<R> Service<Name> for Names<R>
where
    R: Service<Name>,
    R::Response: Iterator<Item = SocketAddr>,
    R::Error: Into<BoxError>,
    R::Future: Send + 'static,
{
    type Response = std::vec::IntoIter<SocketAddr>;
    type Error = BoxError;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, BoxError>> + Send>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
        self.0.poll_ready(cx).map_err(Into::into)
    }

    fn call(&mut self, name: Name) -> Self::Future {
        let looking = self.0.call(name);
        Box::pin(async move {
            let found: Vec<SocketAddr> = looking.await.map_err(Into::into)?.collect();
            let some = !found.is_empty();
            let kept: Vec<SocketAddr> = found.into_iter().filter(|at| !off_limits(at.ip())).collect();
            if some && kept.is_empty() {
                return Err(OffLimits.into());
            }
            Ok(kept.into_iter())
        })
    }
}

/// A connector that makes no connection to an address nothing is sent to. One
/// in the URI itself is refused here; a name's are left out as it is looked up,
/// where the connector within looks names up by [`Names`].
#[derive(Clone)]
pub struct Guarded<C>(C);

impl<C> Guarded<C> {
    pub fn new(within: C) -> Guarded<C> {
        Guarded(within)
    }
}

impl<C> Service<Uri> for Guarded<C>
where
    C: Service<Uri>,
    C::Error: Into<BoxError>,
    C::Future: Send + 'static,
{
    type Response = C::Response;
    type Error = BoxError;
    type Future = Pin<Box<dyn Future<Output = Result<C::Response, BoxError>> + Send>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), BoxError>> {
        self.0.poll_ready(cx).map_err(Into::into)
    }

    fn call(&mut self, to: Uri) -> Self::Future {
        if names_off_limits(&to) {
            return Box::pin(async { Err(OffLimits.into()) });
        }
        let connecting = self.0.call(to);
        Box::pin(async move { connecting.await.map_err(Into::into) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NEVER: [&str; 16] = [
        "169.254.169.254",
        "169.254.170.2",
        "169.254.0.1",
        "fe80::1",
        "febf::1",
        "fd00:ec2::254",
        "fd00:ec2::23",
        "fd20:ce::254",
        "::ffff:169.254.169.254",
        "::a9fe:a9fe",
        "64:ff9b::a9fe:a9fe",
        "2002:a9fe:a9fe::1",
        "100.100.100.200",
        "168.63.129.16",
        "::ffff:100.100.100.200",
        "64:ff9b::a83f:8110",
    ];
    /// The owner's own, and anyone's.
    const EVER: [&str; 15] = [
        "100.100.100.100", "168.63.129.17", "127.0.0.1", "::1", "10.0.0.5", "172.16.3.4", "192.168.1.9", "100.64.0.2", "fd7a:115c:a1e0::1", "fd12::1", "fec0::1", "169.253.0.1", "93.184.216.34", "2606:4700::1111", "64:ff9b::0a00:0005",
    ];

    #[test]
    fn metadata_and_link_local_addresses_are_off_limits_however_written() {
        for ip in NEVER {
            assert!(off_limits(ip.parse().unwrap()), "{ip}");
        }
        for ip in EVER {
            assert!(!off_limits(ip.parse().unwrap()), "{ip}");
        }
        for uri in ["http://169.254.169.254/latest/meta-data", "https://[fe80::1]:8443/", "http://[::ffff:169.254.169.254]/", "http://me:pw@169.254.169.254:80/x"] {
            assert!(names_off_limits(&uri.parse().unwrap()), "{uri}");
        }
        for uri in ["https://api.example.com/169.254.169.254", "http://127.0.0.1:18080/v1", "http://169.254.169.254.example.com/"] {
            assert!(!names_off_limits(&uri.parse().unwrap()), "{uri}");
        }
    }

    /// A lookup that answers these, whatever the name.
    #[derive(Clone)]
    struct Says(Vec<&'static str>);
    impl Service<Name> for Says {
        type Response = std::vec::IntoIter<SocketAddr>;
        type Error = std::io::Error;
        type Future = std::future::Ready<Result<Self::Response, std::io::Error>>;
        fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), std::io::Error>> {
            Poll::Ready(Ok(()))
        }
        fn call(&mut self, _: Name) -> Self::Future {
            let found: Vec<SocketAddr> = self.0.iter().map(|ip| SocketAddr::new(ip.parse().unwrap(), 0)).collect();
            std::future::ready(Ok(found.into_iter()))
        }
    }

    async fn looked_up(says: &[&'static str]) -> Result<Vec<String>, BoxError> {
        let name: Name = "forge.example".parse().unwrap();
        Names(Says(says.to_vec())).call(name).await.map(|found| found.map(|at| at.ip().to_string()).collect())
    }

    #[tokio::test]
    async fn a_name_is_reached_at_its_other_addresses_alone() {
        assert_eq!(looked_up(&["192.168.1.9", "fe80::9"]).await.unwrap(), ["192.168.1.9"], "a forge on the local network that says its link-local address too");
        assert_eq!(looked_up(&["169.254.169.254", "93.184.216.34"]).await.unwrap(), ["93.184.216.34"]);
        let why = looked_up(&["169.254.169.254", "fd00:ec2::254"]).await.unwrap_err();
        assert!(is_off_limits(why.as_ref()));
        assert!(looked_up(&[]).await.unwrap().is_empty(), "a name with none is the connector's to say");
    }
}
