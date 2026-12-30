//! Which pages may open a line to the hub. A browser says in `Origin` where
//! the page that opens a WebSocket is from, and no page can say otherwise; a
//! WebSocket is held to no same-origin rule, so without this any site a
//! person visits could open one to a hub their browser reaches, and hold it
//! or guess at it from there. (It could do no more: a line is a device's by
//! the token in its first frame, which no other site has.)
//!
//! Let in: no `Origin` at all (the command line, a native app's own socket, a
//! stream through the relay, whose sender proves itself end to end); the page
//! of the address it dials, as a proxy in front says it too; the app's own
//! pages (the desktop's and the phones' shells, `app.pill.link`, and the
//! forms and cards of `pill.link`); a page on this machine; and a page of any
//! address the workspace says the hub has.
//!
//! Nodes are never pages: a node's line that says an `Origin` is refused
//! whatever it is (`crate::nodes`).

use crate::front::Head;
use crate::record::Record;

/// The app's own pages, wherever the hub is.
const APPS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "capacitor://localhost",
    "https://app.pill.link",
    "https://pill.link",
    // A secret's form, opened for a hub it reaches straight.
    "https://secrets.pill.link",
];

/// What a page that may not is told, and the log.
pub const REFUSED: &str = "a page from another site may not open a line to this hub";

/// An origin as it is compared: its scheme and its host, lower case, and its
/// port where it is not the scheme's own. None where it is no origin
/// (`null`, a path after it, a name and password in it).
fn plain(origin: &str) -> Option<String> {
    let lower = origin.trim().trim_end_matches('/').to_ascii_lowercase();
    let (scheme, at) = lower.split_once("://")?;
    if at.is_empty() || at.contains(['/', '?', '#', '@', ' ', ',']) {
        return None;
    }
    Some(format!("{scheme}://{}", without_own_port(scheme, at)))
}

/// `at` (a host, and a port where it says one) with its scheme's own port
/// left out.
fn without_own_port<'a>(scheme: &str, at: &'a str) -> &'a str {
    let own = match scheme {
        "http" | "ws" => ":80",
        "https" | "wss" => ":443",
        _ => return at,
    };
    at.strip_suffix(own).filter(|host| !host.is_empty() && (!host.contains(':') || host.ends_with(']'))).unwrap_or(at)
}

/// An origin's (`plain`) host and port, where it is a page a server gives:
/// `http://` or `https://`. None for any other scheme.
fn web(origin: &str) -> Option<(&str, &str)> {
    origin.split_once("://").filter(|(scheme, _)| matches!(*scheme, "http" | "https"))
}

/// The host of `at`, with its port left out: whole, or none. What follows a
/// name, or an IPv6 address's `]`, is a port or nothing.
fn host_of(at: &str) -> Option<&str> {
    let (host, rest) = match at.strip_prefix('[') {
        Some(v6) => v6.split_once(']').filter(|(host, _)| host.parse::<std::net::Ipv6Addr>().is_ok())?,
        None => at.split_at(at.find(':').unwrap_or(at.len())),
    };
    (rest.is_empty() || rest.strip_prefix(':').is_some_and(|port| port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok())).then_some(host)
}

/// Whether an origin (`plain`) is a page on this machine: `http://` or
/// `https://`, on `localhost` or a loopback address, at any port.
fn on_this_machine(origin: &str) -> bool {
    let Some(host) = web(origin).and_then(|(_, at)| host_of(at)) else { return false };
    host == "localhost" || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.to_canonical().is_loopback())
}

/// Whether a page of `origin` may, as far as the request itself says.
fn known(origin: &str, head: &Head) -> bool {
    APPS.contains(&origin) || on_this_machine(origin) || dialled(origin, head)
}

/// Whether an origin (`plain`) is a page of the address a request dialled.
fn dialled(origin: &str, head: &Head) -> bool {
    // The address dialled: what the browser said, and what a proxy that
    // changed it says it was: the first of several, which the proxy nearest
    // the browser said. Neither is a page's to set.
    let Some((scheme, at)) = web(origin) else { return false };
    let dialled = [head.header("host"), head.header("x-forwarded-host").and_then(|hosts| hosts.split(',').next())];
    dialled.into_iter().flatten().any(|host| without_own_port(scheme, &host.trim().to_ascii_lowercase()) == at)
}

/// Whether the page a request is from is one of the very address it asks, port
/// and all, and whether over https: the only pages the hub's cookies are for
/// ([`crate::device_auth`]). None for any other page, and where the browser
/// did not say: narrower than [`Origins::allow`] on purpose, which lets in any
/// page on this machine.
pub(crate) fn own_page(head: &Head) -> Option<bool> {
    let mut said = head.headers.iter().filter(|(name, _)| name.eq_ignore_ascii_case("origin"));
    let (origin, None) = (plain(&said.next()?.1)?, said.next()) else { return None };
    if head.headers.iter().any(|(name, site)| name.eq_ignore_ascii_case("sec-fetch-site") && site != "same-origin") {
        return None;
    }
    let (scheme, _) = web(&origin)?;
    dialled(&origin, head).then_some(scheme == "https")
}

/// The pages let in: those above, and those of the addresses the workspace
/// says the hub has.
#[derive(Clone)]
pub struct Origins {
    record: Option<Record>,
    said: std::sync::Arc<crate::limit::Attempts>,
}

impl Origins {
    pub fn new(record: Option<Record>) -> Origins {
        Origins { record, said: std::sync::Arc::new(crate::limit::Attempts::new(5, std::time::Duration::from_secs(60))) }
    }

    /// Whether the request `head` begins may open a line. One that says
    /// several origins is held to each.
    pub async fn allow(&self, head: &Head) -> bool {
        for (_, said) in head.headers.iter().filter(|(name, _)| name.eq_ignore_ascii_case("origin")) {
            let let_in = match plain(said) {
                Some(origin) => known(&origin, head) || self.workspaces().await.contains(&origin),
                None => false,
            };
            if !let_in {
                if self.said.allow("refused") {
                    let shown: String = said.chars().filter(char::is_ascii_graphic).take(100).collect();
                    eprintln!("pill-hub: a page at {shown} was refused a line: it is none of the hub's addresses (set the hub's own address in Settings if it is one)");
                }
                return false;
            }
        }
        true
    }

    /// The addresses the workspace says the hub has, read as they are now: a
    /// page of one is let in as soon as it is set.
    async fn workspaces(&self) -> Vec<String> {
        let Some(record) = &self.record else { return Vec::new() };
        let row = record.read_fast(|store| store.find::<pill_proto::Workspace>(pill_proto::WORKSPACE_KEY)).await.ok().flatten();
        let Some(connection) = row.map(|row| row.connection) else { return Vec::new() };
        [Some(connection.local), connection.lan.found, connection.tailscale.found, connection.custom].iter().flatten().filter_map(|at| plain(at)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn head(lines: &[(&str, &str)]) -> Head {
        Head { method: "GET".into(), path: "/".into(), version: "HTTP/1.1".into(), headers: lines.iter().map(|(n, v)| ((*n).to_owned(), (*v).to_owned())).collect() }
    }

    async fn allowed(origin: &str, host: &str) -> bool {
        Origins::new(None).allow(&head(&[("Host", host), ("Origin", origin)])).await
    }

    #[tokio::test]
    async fn the_apps_own_pages_and_the_hubs_are_let_in() {
        assert!(Origins::new(None).allow(&head(&[("Host", "hub.example.com")])).await, "no origin: no page");
        for origin in [
            "tauri://localhost",
            "http://tauri.localhost",
            "https://tauri.localhost",
            "capacitor://localhost",
            "http://localhost",
            "https://localhost",
            "http://localhost:5173",
            "http://127.0.0.1:7420",
            "http://[::1]:7420",
            "https://app.pill.link",
            "https://APP.pill.link:443",
            "https://pill.link",
            "https://secrets.pill.link",
        ] {
            assert!(allowed(origin, "hub.example.com").await, "{origin}");
        }
        for (origin, host) in [
            ("https://hub.example.com", "hub.example.com"),
            ("https://hub.example.com", "hub.example.com:443"),
            ("http://192.168.1.4:7420", "192.168.1.4:7420"),
            ("https://studio.tail1234.ts.net", "Studio.tail1234.ts.net"),
            ("http://[fd12::5]:7420", "[fd12::5]:7420"),
        ] {
            assert!(allowed(origin, host).await, "{origin} at {host}");
        }
        let proxied = head(&[("Host", "10.0.0.2:7420"), ("X-Forwarded-Host", "hub.example.com"), ("Origin", "https://hub.example.com")]);
        assert!(Origins::new(None).allow(&proxied).await, "a proxy that says the address dialled");
        for hops in ["hub.example.com, internal.proxy", "Hub.example.com:443 ,10.0.0.9:8080, internal.proxy"] {
            let proxied = head(&[("Host", "10.0.0.2:7420"), ("X-Forwarded-Host", hops), ("Origin", "https://hub.example.com")]);
            assert!(Origins::new(None).allow(&proxied).await, "two proxies, the first said first: {hops}");
        }
    }

    #[tokio::test]
    async fn any_other_page_is_refused() {
        for origin in [
            "https://evil.example",
            "null",
            "",
            "file://",
            "https://app.pill.link.evil.example",
            "https://evil.example/app.pill.link",
            "https://app.pill.link@evil.example",
            "http://app.pill.link",
            "http://localhost.evil.example",
            "http://127.0.0.1.evil.example",
            "https://hub.example.com:8443",
            "https://hub.example.com.evil.example",
            "chrome-extension://abcdefghijklmnop",
            "capacitor://evil",
            // The address dialled, but no page a server gave.
            "ftp://hub.example.com",
            "chrome-extension://hub.example.com",
            // No address of this machine's.
            "http://[::1]evil.example",
            "http://[::1].evil.example:80",
            "http://[localhost]",
            "http://localhost:80:evil",
            "http://localhost:+80",
            "http://[::1]:+80",
        ] {
            assert!(!allowed(origin, "hub.example.com").await, "{origin}");
        }
        let two = head(&[("Host", "hub.example.com"), ("Origin", "https://hub.example.com"), ("Origin", "https://evil.example")]);
        assert!(!Origins::new(None).allow(&two).await, "each of several is weighed");
        // A proxy further in is no address a browser dialled.
        let inner = head(&[("Host", "10.0.0.2:7420"), ("X-Forwarded-Host", "hub.example.com, evil.example"), ("Origin", "https://evil.example")]);
        assert!(!Origins::new(None).allow(&inner).await);
    }
}
