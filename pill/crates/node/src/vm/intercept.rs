//! The one address the egress proxy answers for itself, and the only runs it
//! takes a `CONNECT` from: Antigravity on a Google account
//! (`pill/docs/microvm.md`, "The egress proxy").
//!
//! Antigravity's server takes the address of every model call from a variable
//! (`AGY_ACP_CCPA_BASE_URL`), and so asks this proxy, but not of its first: it
//! asks `https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist` who it
//! is signed in as, with the token of its sign-in, and starts no session
//! without the answer. The guest has no such token, only the run's placeholder.
//! So for such a run alone:
//!
//! - the harness is told an HTTPS proxy, this one, and an authority made for the
//!   run ([`Intercept::certificate`]), which it trusts beside the system's own.
//!   Its key is in this process's memory alone and goes with it. It is given one
//!   certificate, for [`HOST`];
//! - a `CONNECT` to [`HOST`], port 443, ends its TLS here. In it, [`PATH`] alone
//!   is answered, a `POST` that shows the placeholder, and passed on with the
//!   account's token as it is then. Everything else there is refused;
//! - a `CONNECT` to port 443 anywhere else is passed on byte for byte, to a
//!   public address alone and never one of this machine's own, its TLS the
//!   guest's own: what a harness's commands ask through the variable they
//!   inherit. Nothing is read of it, or added. To any other port it is refused.
//!
//! For every other run a `CONNECT` is refused, as before.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use tokio_rustls::rustls;

/// The host this proxy answers for.
pub const HOST: &str = "cloudcode-pa.googleapis.com";
/// The one thing it is asked there.
pub const PATH: &str = "/v1internal:loadCodeAssist";

/// The one port a `CONNECT` leads to: it is an HTTPS proxy.
pub const PORT: u16 = 443;

/// Tunnels open at once, fewer than the connections the proxy serves.
pub const TUNNELS_MOST: usize = 16;
const _: () = assert!(TUNNELS_MOST < super::egress::CONNECTIONS_MOST);
/// How long one may take to be made, its host's look-up with it.
const CONNECT_WITHIN: std::time::Duration = std::time::Duration::from_secs(30);
/// How long a connection passed on may carry nothing, either way, before it ends:
/// as the guest agent's own (`pill-vm-guest`, its loopback bridge).
pub const IDLE_MOST: std::time::Duration = std::time::Duration::from_secs(15 * 60);
/// How long one may be passed on in all, whatever it carries.
pub const PASSED_MOST: std::time::Duration = std::time::Duration::from_secs(4 * 60 * 60);
/// How long a connection to [`HOST`] has in all, its one request answered.
pub const ANSWERED_WITHIN: std::time::Duration = std::time::Duration::from_secs(2 * 60);
/// How long the guest has for its handshake.
const HANDSHAKE_WITHIN: std::time::Duration = std::time::Duration::from_secs(15);

/// A run's own authority, and what [`HOST`] is answered with.
pub struct Intercept {
    certificate: String,
    acceptor: tokio_rustls::TlsAcceptor,
    tunnels: Arc<AtomicUsize>,
}

impl std::fmt::Debug for Intercept {
    // Never a key.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Intercept")
    }
}

impl Intercept {
    /// One of a run's own, made now.
    pub fn new() -> anyhow::Result<Self> {
        let mut authority = rcgen::CertificateParams::new(Vec::<String>::new())?;
        authority.distinguished_name = rcgen::DistinguishedName::new();
        authority.distinguished_name.push(rcgen::DnType::CommonName, "Pill Isolated VM (this run alone)");
        // It signs no other authority, and no name but the one.
        authority.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Constrained(0));
        authority.key_usages = vec![rcgen::KeyUsagePurpose::KeyCertSign];
        authority.name_constraints = Some(rcgen::NameConstraints { permitted_subtrees: vec![rcgen::GeneralSubtree::DnsName(HOST.to_owned())], excluded_subtrees: Vec::new() });
        let authority_key = rcgen::KeyPair::generate()?;
        let certificate = authority.self_signed(&authority_key)?.pem();
        let issuer = rcgen::Issuer::new(authority, authority_key);

        let mut leaf = rcgen::CertificateParams::new(vec![HOST.to_owned()])?;
        leaf.distinguished_name = rcgen::DistinguishedName::new();
        leaf.distinguished_name.push(rcgen::DnType::CommonName, HOST);
        leaf.extended_key_usages = vec![rcgen::ExtendedKeyUsagePurpose::ServerAuth];
        leaf.use_authority_key_identifier_extension = true;
        let leaf_key = rcgen::KeyPair::generate()?;
        let signed = leaf.signed_by(&leaf_key, &issuer)?;
        let key = rustls::pki_types::PrivateKeyDer::try_from(leaf_key.serialize_der()).map_err(|why| anyhow::anyhow!("{why}"))?;
        let mut config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(vec![signed.der().clone()], key)?;
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(Self { certificate, acceptor: tokio_rustls::TlsAcceptor::from(Arc::new(config)), tunnels: Arc::default() })
    }

    /// The authority's certificate (PEM), which the guest is given.
    pub fn certificate(&self) -> &str {
        &self.certificate
    }

    /// Ends the TLS of a connection to [`HOST`].
    pub async fn accept<S>(&self, stream: S) -> std::io::Result<tokio_rustls::server::TlsStream<S>>
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    {
        tokio::time::timeout(HANDSHAKE_WITHIN, self.acceptor.accept(stream)).await.map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))?
    }

    /// The tunnels open now.
    #[cfg(test)]
    pub fn open(&self) -> usize {
        self.tunnels.load(Ordering::SeqCst)
    }

    /// Room for one more tunnel, held until it is dropped.
    pub fn tunnel(&self) -> Option<Tunnel> {
        let taken = Tunnel(self.tunnels.clone());
        (self.tunnels.fetch_add(1, Ordering::SeqCst) < TUNNELS_MOST).then_some(taken)
    }
}

/// See [`Intercept::tunnel`].
pub struct Tunnel(Arc<AtomicUsize>);

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Passes what `from` says on to `to` until it ends, and its end too. `last`:
/// when something was carried, in milliseconds after `since`.
async fn one_way<R, W>(from: &mut R, to: &mut W, since: std::time::Instant, last: &std::sync::atomic::AtomicU64) -> std::io::Result<()>
where
    R: tokio::io::AsyncRead + Unpin,
    W: tokio::io::AsyncWrite + Unpin,
{
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        let read = from.read(&mut buf).await?;
        last.store(since.elapsed().as_millis() as u64, Ordering::Relaxed);
        if read == 0 {
            return to.shutdown().await;
        }
        to.write_all(&buf[..read]).await?;
        to.flush().await?;
        last.store(since.elapsed().as_millis() as u64, Ordering::Relaxed);
    }
}

/// Passes bytes both ways until both sides ended, one failed, nothing was
/// carried for `idle`, or it was for `most` in all.
pub async fn pass<A, B>(guest: A, there: B, idle: std::time::Duration, most: std::time::Duration)
where
    A: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    B: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let since = std::time::Instant::now();
    let last = std::sync::atomic::AtomicU64::new(0);
    let (mut guest_reads, mut guest_writes) = tokio::io::split(guest);
    let (mut there_reads, mut there_writes) = tokio::io::split(there);
    let quiet = async {
        loop {
            let carried = std::time::Duration::from_millis(last.load(Ordering::Relaxed));
            let left = (carried + idle).saturating_sub(since.elapsed());
            if left.is_zero() {
                return;
            }
            tokio::time::sleep(left).await;
        }
    };
    tokio::select! {
        _ = async { tokio::try_join!(one_way(&mut guest_reads, &mut there_writes, since, &last), one_way(&mut there_reads, &mut guest_writes, since, &last)) } => {}
        () = quiet => {}
        () = tokio::time::sleep(most) => {}
    }
}

/// Where a `CONNECT` leads: its host, in lowercase and without the dot that may
/// end it, and its port. None for one that names none, or a user.
pub fn target(authority: &hyper::http::uri::Authority) -> Option<(String, u16)> {
    if authority.as_str().contains('@') {
        return None;
    }
    let port = authority.port_u16().filter(|port| *port != 0)?;
    let host = authority.host().trim_start_matches('[').trim_end_matches(']').trim_end_matches('.').to_ascii_lowercase();
    (!host.is_empty()).then_some((host, port))
}

/// This machine's own addresses, on every interface it has.
#[cfg(unix)]
fn own_addresses() -> std::io::Result<Vec<IpAddr>> {
    let mut first: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: it writes one pointer, to a list that is freed below.
    if unsafe { libc::getifaddrs(&mut first) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let mut own = Vec::new();
    let mut at = first;
    while !at.is_null() {
        // SAFETY: an entry of the list, which is freed only after the last of
        // them; its address, where it has one, is as long as its family says.
        unsafe {
            let address = (*at).ifa_addr;
            if !address.is_null() {
                match i32::from((*address).sa_family) {
                    libc::AF_INET => own.push(IpAddr::from(std::ptr::read_unaligned(address.cast::<libc::sockaddr_in>()).sin_addr.s_addr.to_ne_bytes())),
                    libc::AF_INET6 => own.push(IpAddr::from(std::ptr::read_unaligned(address.cast::<libc::sockaddr_in6>()).sin6_addr.s6_addr)),
                    _ => {}
                }
            }
            at = (*at).ifa_next;
        }
    }
    // SAFETY: what `getifaddrs` gave, once.
    unsafe { libc::freeifaddrs(first) };
    Ok(own)
}

/// No run on Windows is passed anywhere: none there is Antigravity's.
#[cfg(not(unix))]
fn own_addresses() -> std::io::Result<Vec<IpAddr>> {
    Err(std::io::ErrorKind::Unsupported.into())
}

/// Those of `found` a guest may be passed on to: public, and none of this
/// machine's `own`, as itself or inside an IPv6 one. A machine may have a public
/// address, and what listens there is still its own (`pill-vm-net` keeps a guest
/// from them too: `internal/policy`, `HostAddrs`).
fn elsewhere(found: Vec<SocketAddr>, own: &[IpAddr]) -> Vec<SocketAddr> {
    let is_own = |ip: IpAddr| own.iter().any(|own| own.to_canonical() == ip);
    let inside = |ip: IpAddr| match ip {
        // NAT64 (64:ff9b::/96): the IPv4 address it carries.
        IpAddr::V6(v6) if v6.segments()[..6] == [0x64, 0xff9b, 0, 0, 0, 0] => {
            let o = v6.octets();
            Some(IpAddr::V4(Ipv4Addr::new(o[12], o[13], o[14], o[15])))
        }
        _ => None,
    };
    found.into_iter().filter(|at| super::egress::public(at.ip()) && !is_own(at.ip().to_canonical()) && !inside(at.ip()).is_some_and(is_own)).collect()
}

/// A connection to [`PORT`] of `host`, at an address that is public and not this
/// machine's: looked up once, and the address found so is the one connected to.
pub async fn connect_public(host: &str) -> std::io::Result<tokio::net::TcpStream> {
    let made = async {
        let found: Vec<SocketAddr> = match host.parse::<IpAddr>() {
            Ok(ip) => vec![SocketAddr::new(ip, PORT)],
            Err(_) => tokio::net::lookup_host((host, PORT)).await?.collect(),
        };
        let there = elsewhere(found, &own_addresses()?);
        if there.is_empty() {
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "it is at no public address, or at this machine's own"));
        }
        tokio::net::TcpStream::connect(there.as_slice()).await
    };
    tokio::time::timeout(CONNECT_WITHIN, made).await.map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A client that trusts `pem` alone, asking for `name`.
    async fn shake(intercept: &Intercept, pem: &str, name: &'static str) -> Result<(), String> {
        use rustls::pki_types::pem::PemObject;
        let mut roots = rustls::RootCertStore::empty();
        roots.add(rustls::pki_types::CertificateDer::from_pem_slice(pem.as_bytes()).unwrap()).unwrap();
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider())).with_safe_default_protocol_versions().unwrap().with_root_certificates(roots).with_no_client_auth();
        let (ours, theirs) = tokio::io::duplex(1 << 14);
        let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
        let (server, client) = tokio::join!(intercept.accept(theirs), connector.connect(name.try_into().unwrap(), ours));
        client.map_err(|err| err.to_string())?;
        server.map(|_| ()).map_err(|err| err.to_string())
    }

    #[tokio::test]
    async fn a_runs_authority_signs_for_the_one_host_and_another_runs_is_not_it() {
        let (mine, another) = (Intercept::new().unwrap(), Intercept::new().unwrap());
        shake(&mine, mine.certificate(), HOST).await.unwrap();
        assert!(shake(&mine, mine.certificate(), "oauth2.googleapis.com").await.is_err(), "it answers for no other name");
        assert!(shake(&mine, another.certificate(), HOST).await.is_err(), "each run has its own");
        assert!(mine.certificate().starts_with("-----BEGIN CERTIFICATE-----") && !mine.certificate().contains("PRIVATE"), "never its key");
        assert_eq!(format!("{mine:?}"), "Intercept");
    }

    #[test]
    fn a_tunnel_names_a_host_and_a_port() {
        let of = |text: &str| target(&text.parse().unwrap());
        assert_eq!(of("CloudCode-PA.googleapis.com.:443"), Some((HOST.to_owned(), 443)));
        assert_eq!(of("[2606:4700::1111]:443"), Some(("2606:4700::1111".to_owned(), 443)));
        for bad in ["registry.npmjs.org", "u@registry.npmjs.org:443", "registry.npmjs.org:0"] {
            assert_eq!(of(bad), None, "{bad}");
        }
    }

    #[tokio::test]
    async fn nothing_is_passed_on_to_this_machine_or_its_network() {
        for host in ["127.0.0.1", "localhost", "::1", "169.254.169.254", "10.0.0.1", "192.168.127.1", "100.100.100.100", "::ffff:127.0.0.1"] {
            let refused = connect_public(host).await.unwrap_err();
            assert_eq!(refused.kind(), std::io::ErrorKind::PermissionDenied, "{host}: {refused}");
        }
    }

    /// A machine with a public address of its own is not reached there either.
    #[cfg(unix)]
    #[test]
    fn this_machines_own_public_addresses_are_not_passed_on_to() {
        let own: Vec<IpAddr> = ["127.0.0.1", "8.8.4.4", "2606:4700::1111"].iter().map(|ip| ip.parse().unwrap()).collect();
        let kept = |ip: &str| !elsewhere(vec![SocketAddr::new(ip.parse().unwrap(), PORT)], &own).is_empty();
        for itself in ["8.8.4.4", "::ffff:8.8.4.4", "64:ff9b::808:404", "2606:4700::1111"] {
            assert!(!kept(itself), "{itself}");
        }
        for another in ["8.8.8.8", "64:ff9b::808:808", "2606:4700::1001"] {
            assert!(kept(another), "{another}");
        }
        // Of a name's addresses, the others are still good.
        let both = ["8.8.4.4", "8.8.8.8"].map(|ip| SocketAddr::new(ip.parse().unwrap(), PORT));
        assert_eq!(elsewhere(both.to_vec(), &own), both[1..]);
        // And they are read as this machine has them.
        assert!(own_addresses().unwrap().contains(&IpAddr::V4(Ipv4Addr::LOCALHOST)));
    }

    #[tokio::test]
    async fn a_connection_passed_on_ends_with_its_sides_or_when_nothing_is_carried() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (mut guest, near) = tokio::io::duplex(64);
        let (far, mut there) = tokio::io::duplex(64);
        let passing = tokio::spawn(pass(near, far, std::time::Duration::from_secs(60), PASSED_MOST));
        guest.write_all(b"asked").await.unwrap();
        guest.shutdown().await.unwrap();
        let mut said = String::new();
        there.read_to_string(&mut said).await.unwrap();
        there.write_all(b"answered").await.unwrap();
        there.shutdown().await.unwrap();
        let mut answer = String::new();
        guest.read_to_string(&mut answer).await.unwrap();
        assert_eq!((said.as_str(), answer.as_str()), ("asked", "answered"), "a side that ended still hears the other");
        passing.await.unwrap();
        // Held open by both, with nothing said.
        let (_guest, near) = tokio::io::duplex(64);
        let (far, _there) = tokio::io::duplex(64);
        tokio::time::timeout(std::time::Duration::from_secs(10), pass(near, far, std::time::Duration::from_millis(50), PASSED_MOST)).await.expect("it ends by itself");
        // Never quiet, and ended all the same.
        let (mut guest, near) = tokio::io::duplex(64);
        let (far, mut there) = tokio::io::duplex(64);
        let passing = tokio::spawn(pass(near, far, std::time::Duration::from_secs(60), std::time::Duration::from_millis(200)));
        let talk = async {
            let mut heard = [0u8; 8];
            while guest.write_all(b"more").await.is_ok() && there.read(&mut heard).await.is_ok_and(|read| read > 0) {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(10), talk).await.expect("it ends whatever it carries");
        passing.await.unwrap();
    }

    #[test]
    fn tunnels_past_the_most_are_refused_until_one_ends() {
        let intercept = Intercept::new().unwrap();
        let mut held: Vec<Tunnel> = (0..TUNNELS_MOST).map(|_| intercept.tunnel().unwrap()).collect();
        assert!(intercept.tunnel().is_none() && intercept.tunnel().is_none());
        held.pop();
        held.push(intercept.tunnel().expect("one ended"));
        assert!(intercept.tunnel().is_none());
    }
}
