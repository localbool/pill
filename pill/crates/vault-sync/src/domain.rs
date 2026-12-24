//! URLs and domains, normalized: what an item's urls are kept and
//! fingerprinted as, the domains a login is told by, and the one check a
//! login fill rests on ([`origin_allowed`]): the live page is on `https://`,
//! on the port the login names, and on one of the login's own hosts, or
//! shares one's registrable domain (eTLD+1).
//!
//! The registrable domain is read against the whole Public Suffix List
//! (ICANN and PRIVATE sections, `*` and `!` rules, compiled in by the `psl`
//! crate), with a few hosting suffixes whose subdomains are different
//! people's added over it ([`EXTRA_SUFFIXES`]). It fails closed: a host
//! under a suffix the list does not know (an intranet's own TLD), or that is
//! itself a public suffix, has no registrable domain, so only its exact
//! host matches. Non-ASCII hosts are compared in their ASCII (punycode)
//! form, as a browser reports them.

/// Hosting suffixes whose subdomains are different people's, taken as
/// public suffixes over the list (each `*` one label): a host under one has
/// one label more as its registrable domain.
pub const EXTRA_SUFFIXES: &[&str] = &[
    "duckdns.org",
    "cloudapp.azure.com",
    "*.cloudapp.azure.com",
    "execute-api.*.amazonaws.com",
    "zendesk.com",
    "github.io",
    "githubusercontent.com",
    "herokuapp.com",
    "vercel.app",
    "netlify.app",
    "pages.dev",
    "workers.dev",
    "appspot.com",
    "blogspot.com",
    "cloudfront.net",
    "azurewebsites.net",
    "firebaseapp.com",
    "web.app",
    "s3.amazonaws.com",
    "fly.dev",
    "onrender.com",
    "ngrok.io",
    "ngrok-free.app",
    "ngrok.app",
    "trycloudflare.com",
    "myshopify.com",
    "ts.net",
];

/// How many labels of `host` (as its labels, last first) an extra suffix
/// covers, the longest that matches.
fn extra_suffix_labels(labels_rev: &[&str]) -> Option<usize> {
    EXTRA_SUFFIXES
        .iter()
        .filter_map(|suffix| {
            let pattern: Vec<&str> = suffix.split('.').rev().collect();
            let matches = pattern.len() <= labels_rev.len() && pattern.iter().zip(labels_rev).all(|(want, got)| *want == "*" || want == got);
            matches.then_some(pattern.len())
        })
        .max()
}

/// RFC 3492 punycode of one label's code points.
fn punycode(label: &str) -> Option<String> {
    const BASE: u32 = 36;
    const TMIN: u32 = 1;
    const TMAX: u32 = 26;
    const SKEW: u32 = 38;
    const DAMP: u32 = 700;
    fn adapt(mut delta: u32, points: u32, first: bool) -> u32 {
        delta /= if first { DAMP } else { 2 };
        delta += delta / points;
        let mut k = 0;
        while delta > ((BASE - TMIN) * TMAX) / 2 {
            delta /= BASE - TMIN;
            k += BASE;
        }
        k + (BASE - TMIN + 1) * delta / (delta + SKEW)
    }
    fn digit(d: u32) -> char {
        (if d < 26 { b'a' + d as u8 } else { b'0' + (d - 26) as u8 }) as char
    }
    let input: Vec<u32> = label.chars().map(|c| c as u32).collect();
    let mut out: String = label.chars().filter(char::is_ascii).collect();
    let basic = out.len() as u32;
    let mut handled = basic;
    if basic > 0 {
        out.push('-');
    }
    let (mut n, mut delta, mut bias) = (128u32, 0u32, 72u32);
    while (handled as usize) < input.len() {
        let m = *input.iter().filter(|&&c| c >= n).min()?;
        delta = delta.checked_add((m - n).checked_mul(handled + 1)?)?;
        n = m;
        for &c in &input {
            if c < n {
                delta = delta.checked_add(1)?;
            }
            if c == n {
                let mut q = delta;
                let mut k = BASE;
                loop {
                    let t = if k <= bias { TMIN } else if k >= bias + TMAX { TMAX } else { k - bias };
                    if q < t {
                        break;
                    }
                    out.push(digit(t + (q - t) % (BASE - t)));
                    q = (q - t) / (BASE - t);
                    k += BASE;
                }
                out.push(digit(q));
                bias = adapt(delta, handled + 1, handled == basic);
                delta = 0;
                handled += 1;
            }
        }
        delta += 1;
        n += 1;
    }
    Some(out)
}

/// A host in its ASCII form: lower case, each non-ASCII label as `xn--` and
/// its punycode. None when a label cannot be.
pub fn ascii_host(host: &str) -> Option<String> {
    let lower = host.to_lowercase();
    if lower.is_ascii() {
        return Some(lower);
    }
    let labels: Option<Vec<String>> = lower.split('.').map(|label| if label.is_ascii() { Some(label.to_owned()) } else { punycode(label).map(|code| format!("xn--{code}")) }).collect();
    Some(labels?.join("."))
}

/// `scheme://`, a host, maybe a port and a path, split.
struct Parts {
    scheme: String,
    host: String,
    port: Option<u16>,
    path: String,
}

fn parts(url: &str) -> Option<Parts> {
    let url = url.trim();
    if url.is_empty() || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let (scheme, rest) = match url.split_once("://") {
        Some((scheme, rest)) => (scheme.to_ascii_lowercase(), rest),
        // A bare host (`github.com/login`), as managers often keep it.
        None if !url.contains(':') || url.split_once(':').is_some_and(|(_, after)| after.bytes().next().is_some_and(|b| b.is_ascii_digit())) => ("https".to_owned(), url),
        None => return None,
    };
    if scheme != "https" && scheme != "http" {
        return None;
    }
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    let authority = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    let (host, port) = if let Some(bracketed) = authority.strip_prefix('[') {
        let (inside, after) = bracketed.split_once(']')?;
        let port = match after.strip_prefix(':') {
            Some(port) => Some(port.parse::<u16>().ok()?),
            None if after.is_empty() => None,
            None => return None,
        };
        (format!("[{}]", inside.to_ascii_lowercase()), port)
    } else {
        match authority.rsplit_once(':') {
            Some((host, port)) => (host.to_ascii_lowercase(), Some(port.parse::<u16>().ok()?)),
            None => (authority.to_ascii_lowercase(), None),
        }
    };
    let host = host.trim_end_matches('.').to_owned();
    // A non-ASCII host is compared as a browser reports it: punycode.
    let host = if host.starts_with('[') { host } else { ascii_host(&host)? };
    if host.is_empty() || !host.starts_with('[') && !host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_')) {
        return None;
    }
    let default = if scheme == "https" { 443 } else { 80 };
    let port = port.filter(|port| *port != default);
    let path_end = tail.find(['?', '#']).unwrap_or(tail.len());
    let path = match &tail[..path_end] {
        "" => "/".to_owned(),
        path => path.to_owned(),
    };
    Some(Parts { scheme, host, port, path })
}

/// A url as it is kept and fingerprinted: scheme and host lower case, the
/// default port, credentials, query and fragment left out
/// (`https://github.com/login`). A bare host reads as `https://`. None for
/// anything not `http(s)`.
pub fn normalize_url(url: &str) -> Option<String> {
    let p = parts(url)?;
    Some(match p.port {
        Some(port) => format!("{}://{}:{port}{}", p.scheme, p.host, p.path),
        None => format!("{}://{}{}", p.scheme, p.host, p.path),
    })
}

/// A url's host, lower case, no trailing dot.
pub fn host_of(url: &str) -> Option<String> {
    parts(url).map(|p| p.host)
}

/// A url's origin: `scheme://host[:port]`.
pub fn origin_of(url: &str) -> Option<String> {
    let p = parts(url)?;
    Some(match p.port {
        Some(port) => format!("{}://{}:{port}", p.scheme, p.host),
        None => format!("{}://{}", p.scheme, p.host),
    })
}

fn is_ip(host: &str) -> bool {
    host.starts_with('[') || host.parse::<std::net::Ipv4Addr>().is_ok()
}

/// A host's registrable domain (eTLD+1), by the Public Suffix List and
/// [`EXTRA_SUFFIXES`]: `www.github.com` → `github.com`, `a.b.example.co.uk`
/// → `example.co.uk`, `alice.github.io` → `alice.github.io`. An address,
/// or a single label, is its own. None (fail closed: only its exact host
/// matches) for a host that is itself a public suffix, or under a suffix
/// the list does not know.
pub fn extract_etld_plus_one(host: &str) -> Option<String> {
    let host = ascii_host(host.trim().trim_end_matches('.'))?;
    if host.is_empty() {
        return None;
    }
    if is_ip(&host) || !host.contains('.') {
        return Some(host);
    }
    let labels_rev: Vec<&str> = host.split('.').rev().collect();
    let list_suffix = psl::suffix(host.as_bytes()).filter(|suffix| suffix.is_known());
    let list_labels = list_suffix.map(|suffix| suffix.as_bytes().split(|b| *b == b'.').count());
    let labels = match (extra_suffix_labels(&labels_rev), list_labels) {
        (Some(extra), Some(list)) => extra.max(list),
        (Some(extra), None) => extra,
        (None, Some(list)) => list,
        (None, None) => return None,
    };
    if labels_rev.len() <= labels {
        return None;
    }
    Some(labels_rev[..=labels].iter().rev().copied().collect::<Vec<_>>().join("."))
}

/// The domains of a login's urls, registrable and deduplicated, sorted.
pub fn domains_of<'a>(urls: impl IntoIterator<Item = &'a String>) -> Vec<String> {
    let mut domains: Vec<String> = urls.into_iter().filter_map(|url| host_of(url)).filter_map(|host| extract_etld_plus_one(&host)).collect();
    domains.sort();
    domains.dedup();
    domains
}

/// Why a page is no place to fill a login: a fixed code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OriginRefusal {
    /// The page is not on `https://`.
    NotHttps,
    /// Its origin is none of the login's own, nor shares one's
    /// registrable domain.
    OriginMismatch,
}

impl OriginRefusal {
    pub fn code(self) -> &'static str {
        match self {
            OriginRefusal::NotHttps => "not_https",
            OriginRefusal::OriginMismatch => "origin_mismatch",
        }
    }
}

/// The port a url's origin is on: the one it names, else its scheme's.
fn port_of(p: &Parts) -> u16 {
    p.port.unwrap_or(if p.scheme == "https" { 443 } else { 80 })
}

/// Whether a login may be filled on the page at `page_url`: the page is on
/// `https://`, and of one of `allowed` (each an `https://` origin or url;
/// any other scheme counts for nothing) it is on the same port and the same
/// host, or shares that host's registrable domain. Fails closed on anything
/// unread.
pub fn origin_allowed(page_url: &str, allowed: &[String]) -> Result<(), OriginRefusal> {
    let page = parts(page_url).ok_or(OriginRefusal::OriginMismatch)?;
    if page.scheme != "https" {
        return Err(OriginRefusal::NotHttps);
    }
    let page_site = extract_etld_plus_one(&page.host);
    for origin in allowed {
        let Some(allowed) = parts(origin) else { continue };
        if allowed.scheme != "https" || port_of(&allowed) != port_of(&page) {
            continue;
        }
        if allowed.host == page.host {
            return Ok(());
        }
        if is_ip(&page.host) || is_ip(&allowed.host) {
            continue;
        }
        if let (Some(page_site), Some(allowed_site)) = (&page_site, extract_etld_plus_one(&allowed.host)) {
            if *page_site == allowed_site {
                return Ok(());
            }
        }
    }
    Err(OriginRefusal::OriginMismatch)
}

/// Whether a page's host is one of `domains` or under one (exact host or
/// subdomain; never widened to a registrable domain): a login policy's
/// narrowing. None named: any.
pub fn host_within(page_url: &str, domains: &[String]) -> bool {
    if domains.is_empty() {
        return true;
    }
    let Some(page) = parts(page_url) else { return false };
    domains.iter().filter_map(|domain| ascii_host(domain.trim().trim_end_matches('.'))).any(|domain| page.host == domain || page.host.strip_suffix(&domain).is_some_and(|head| head.ends_with('.')))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_normalize_to_scheme_host_and_path() {
        assert_eq!(normalize_url("HTTPS://GitHub.com:443/login?return=1#x").as_deref(), Some("https://github.com/login"));
        assert_eq!(normalize_url("github.com").as_deref(), Some("https://github.com/"));
        assert_eq!(normalize_url("github.com:8443/a").as_deref(), Some("https://github.com:8443/a"));
        assert_eq!(normalize_url("https://user:pw@example.com./x").as_deref(), Some("https://example.com/x"));
        assert_eq!(normalize_url("http://[::1]:8080/").as_deref(), Some("http://[::1]:8080/"));
        assert_eq!(normalize_url("android://com.example.app"), None);
        assert_eq!(normalize_url("javascript:alert(1)"), None);
        assert_eq!(normalize_url("https://exa mple.com"), None);
        assert_eq!(origin_of("https://accounts.google.com/signin").as_deref(), Some("https://accounts.google.com"));
        assert_eq!(host_of("https://WWW.Example.com/").as_deref(), Some("www.example.com"));
    }

    #[test]
    fn registrable_domains_follow_the_public_suffix_list_and_fail_closed() {
        assert_eq!(extract_etld_plus_one("www.github.com").as_deref(), Some("github.com"));
        assert_eq!(extract_etld_plus_one("a.b.example.co.uk").as_deref(), Some("example.co.uk"));
        assert_eq!(extract_etld_plus_one("alice.github.io").as_deref(), Some("alice.github.io"));
        assert_eq!(extract_etld_plus_one("x.alice.github.io").as_deref(), Some("alice.github.io"));
        assert_eq!(extract_etld_plus_one("bank.co.ke").as_deref(), Some("bank.co.ke"));
        assert_eq!(extract_etld_plus_one("www.qnb.com.qa").as_deref(), Some("qnb.com.qa"));
        assert_eq!(extract_etld_plus_one("bank.com.bd").as_deref(), Some("bank.com.bd"));
        assert_eq!(extract_etld_plus_one("www.duckdns.org").as_deref(), Some("www.duckdns.org"));
        assert_eq!(extract_etld_plus_one("evil.eastus.cloudapp.azure.com").as_deref(), Some("evil.eastus.cloudapp.azure.com"));
        assert_eq!(extract_etld_plus_one("portal.azure.com").as_deref(), Some("azure.com"));
        assert_eq!(extract_etld_plus_one("a.execute-api.us-east-1.amazonaws.com").as_deref(), Some("a.execute-api.us-east-1.amazonaws.com"));
        assert_eq!(extract_etld_plus_one("mycorp.zendesk.com").as_deref(), Some("mycorp.zendesk.com"));
        assert_eq!(extract_etld_plus_one("github.io"), None);
        assert_eq!(extract_etld_plus_one("co.uk"), None);
        assert_eq!(extract_etld_plus_one("app.corp-intranet-unknown-tld"), None, "an unknown suffix fails closed");
        assert_eq!(extract_etld_plus_one("localhost").as_deref(), Some("localhost"));
        assert_eq!(extract_etld_plus_one("10.0.0.1").as_deref(), Some("10.0.0.1"));
        assert_eq!(domains_of(&["https://github.com".to_owned(), "https://api.github.com/".to_owned(), "gitlab.com".to_owned()]), vec!["github.com".to_owned(), "gitlab.com".to_owned()]);
    }

    #[test]
    fn non_ascii_hosts_compare_in_punycode() {
        assert_eq!(ascii_host("Bücher.de").as_deref(), Some("xn--bcher-kva.de"));
        assert_eq!(ascii_host("münchen.de").as_deref(), Some("xn--mnchen-3ya.de"));
        assert_eq!(normalize_url("https://bücher.de/login").as_deref(), Some("https://xn--bcher-kva.de/login"));
        assert_eq!(origin_allowed("https://xn--bcher-kva.de/login", &["https://bücher.de".to_owned()]), Ok(()));
    }

    #[test]
    fn sibling_hosts_on_shared_suffixes_never_match() {
        for (login, page) in [
            ("https://bank.co.ke", "https://evil.co.ke/"),
            ("https://qnb.com.qa", "https://evil.com.qa/"),
            ("https://bank.com.bd", "https://evil.com.bd/"),
            ("https://www.duckdns.org", "https://attacker.duckdns.org/"),
            ("https://portal.azure.com", "https://evil.eastus.cloudapp.azure.com/"),
            ("https://a.execute-api.us-east-1.amazonaws.com", "https://b.execute-api.us-east-1.amazonaws.com/"),
            ("https://mycorp.zendesk.com", "https://attacker.zendesk.com/"),
            ("https://alice.github.io", "https://bob.github.io/"),
            ("https://app.corp-intranet-unknown-tld", "https://evil.corp-intranet-unknown-tld/"),
        ] {
            assert_eq!(origin_allowed(page, &[login.to_owned()]), Err(OriginRefusal::OriginMismatch), "{login} must not fill on {page}");
            assert_eq!(origin_allowed(&format!("{login}/login"), &[login.to_owned()]), Ok(()), "{login} fills on itself");
        }
    }

    #[test]
    fn ports_are_honoured_and_narrowing_never_widens() {
        assert_eq!(origin_allowed("https://localhost:8443/", &["https://localhost:8443".to_owned()]), Ok(()));
        assert_eq!(origin_allowed("https://localhost:9000/", &["https://localhost:8443".to_owned()]), Err(OriginRefusal::OriginMismatch));
        assert_eq!(origin_allowed("https://github.com:8443/", &["https://github.com".to_owned()]), Err(OriginRefusal::OriginMismatch));
        assert_eq!(origin_allowed("https://github.com:443/", &["https://github.com".to_owned()]), Ok(()));
        let narrow = vec!["accounts.example.com".to_owned()];
        assert!(host_within("https://accounts.example.com/x", &narrow));
        assert!(host_within("https://eu.accounts.example.com/x", &narrow));
        assert!(!host_within("https://www.example.com/x", &narrow), "never widened to the registrable domain");
        assert!(host_within("https://anything.example/", &[]));
    }

    #[test]
    fn a_fill_is_allowed_only_on_the_logins_own_https_sites() {
        let allowed = vec!["https://github.com".to_owned()];
        assert_eq!(origin_allowed("https://github.com/login", &allowed), Ok(()));
        assert_eq!(origin_allowed("https://gist.github.com/", &allowed), Ok(()), "same registrable domain");
        assert_eq!(origin_allowed("http://github.com/login", &allowed), Err(OriginRefusal::NotHttps));
        assert_eq!(origin_allowed("https://github.com.evil.example/login", &allowed), Err(OriginRefusal::OriginMismatch));
        assert_eq!(origin_allowed("https://evilgithub.com/", &allowed), Err(OriginRefusal::OriginMismatch));
        assert_eq!(origin_allowed("not a url", &allowed), Err(OriginRefusal::OriginMismatch));
        let pages = vec!["https://alice.github.io".to_owned()];
        assert_eq!(origin_allowed("https://alice.github.io/app", &pages), Ok(()));
        assert_eq!(origin_allowed("https://bob.github.io/app", &pages), Err(OriginRefusal::OriginMismatch), "another person's subdomain");
        assert_eq!(origin_allowed("https://github.com/", &["http://github.com".to_owned()]), Err(OriginRefusal::OriginMismatch), "an http origin allows nothing");
        assert_eq!(origin_allowed("https://10.0.0.2/", &["https://10.0.0.1".to_owned()]), Err(OriginRefusal::OriginMismatch));
        assert_eq!(origin_allowed("https://github.com/", &[]), Err(OriginRefusal::OriginMismatch));
    }
}
