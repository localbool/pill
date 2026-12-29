//! The live view of the Browser Use cloud browser an Agent Browser session
//! drives (`-p browser-use`). `agent-browser` makes that browser itself and
//! never says its `liveUrl`, so where the hub asks
//! ([`IntegrationRunSpec::resolve_browser_use_live_view`]) the node asks the
//! session's own daemon for its browser's address (`get cdp-url`, which
//! never launches one) once the run has ended well, and finds the one
//! running browser of the account with that very address.
//!
//! - **Exact, or none.** A live view is a bearer credential to watch and
//!   drive its browser: it is given for the browser whose address the
//!   session's daemon said, never for one that merely could be it
//!   ([`pick`]).
//! - **The key and the addresses stay here.** The key is read from the
//!   run's own prepared environment and sent to Browser Use alone, redirects
//!   never followed. A `cdpUrl` drives its browser too: both sides' are
//!   compared in memory ([`CdpUrl`]) and never logged, kept, sent or said in
//!   an error.
//! - **Never the run's business.** Whatever fails here, the run and its
//!   output are as they would have been; it only waits, at most
//!   [`CDP_WAIT`] and then [`Api::wait`].

use std::sync::OnceLock;
use std::time::{Duration, Instant};

use pill_proto::integrations_exec::{IntegrationRunSpec, LiveViewUrl};
use pill_proto::{AgentBrowserCall, browser_use_whole_viewer_url};
use serde::Deserialize;
use zeroize::Zeroizing;

use super::{Prepared, Runner, bounded};

/// Agent Browser's catalog id, as a run names it: its manifest's
/// `dev.pill.agent-browser` without the built-ins' prefix.
const AGENT_BROWSER: &str = "agent-browser";
/// The variable its profile keeps the Browser Use key in.
const KEY_ENV: &str = "BROWSER_USE_API_KEY";
/// How long the session's daemon may take to say its browser's address.
const CDP_WAIT: Duration = Duration::from_secs(3);
/// The most of what it says that is read.
const CDP_MOST: usize = 4 * 1024;
/// The most browsers a page of the list holds.
const PAGE_MOST: usize = 100;
/// The most of a list's body that is read.
const BODY_MOST: usize = 4 * 1024 * 1024;

/// Where Browser Use's API is, and how long one ask of it may take.
#[derive(Clone, Copy)]
pub(super) struct Api<'a> {
    pub(super) base_url: &'a str,
    pub(super) wait: Duration,
}

pub(super) const BROWSER_USE: Api<'static> = Api { base_url: "https://api.browser-use.com/api/v4", wait: Duration::from_secs(4) };

/// A browser's debugging address, which drives it: it never prints itself,
/// and its memory is wiped as it drops.
#[derive(Deserialize)]
#[serde(from = "String")]
struct CdpUrl(Zeroizing<String>);

impl From<String> for CdpUrl {
    fn from(url: String) -> CdpUrl {
        CdpUrl(Zeroizing::new(url))
    }
}

impl std::fmt::Debug for CdpUrl {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CdpUrl([private])")
    }
}

/// A browser of the account, by what is read of it alone.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Browser {
    status: String,
    /// Set on a browser one of Browser Use's own agents drives.
    #[serde(default)]
    agent_session_id: Option<serde::de::IgnoredAny>,
    #[serde(default)]
    cdp_url: Option<CdpUrl>,
    #[serde(default)]
    live_url: Option<LiveViewUrl>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    items: Vec<Browser>,
    #[serde(default)]
    total_items: Option<u64>,
}

/// The live view of the browser `run`'s session drives, `run` having ended
/// well as `prepared`. None where nothing is to be looked up (another
/// integration, a run the hub did not ask it of, a profile with no Browser
/// Use key), and wherever its browser is not told for certain; and once its
/// profile is removed (`under_way`): never held up for this. The program that
/// asks its daemon is then ended as any run is ([`bounded`]), and waited for,
/// never let go of half way.
pub(super) async fn look_up(runner: &Runner, api: Api<'_>, run: &IntegrationRunSpec, prepared: &Prepared, under_way: &super::owner_step::UnderWay) -> Option<LiveViewUrl> {
    if run.integration_id != AGENT_BROWSER || !run.resolve_browser_use_live_view || under_way.called_off() {
        return None;
    }
    let key = prepared.env.get(KEY_ENV).filter(|key| !key.trim().is_empty())?;
    let daemons = daemon_browser(runner, run).await?;
    let listed = tokio::select! {
        biased;
        () = under_way.until_called_off() => None,
        listed = listed(api, key) => listed,
    };
    let url = pick(&daemons, listed?)?;
    // None of the profile's secrets leaves in it.
    prepared.secret_forms.iter().all(|form| !url.as_str().contains(form.as_str())).then_some(url)
}

/// The address of the browser `run`'s session drives, as its daemon says it:
/// run as `run` was, held as it was.
async fn daemon_browser(runner: &Runner, run: &IntegrationRunSpec) -> Option<CdpUrl> {
    let started = Instant::now();
    let ask = run.with_argv(AgentBrowserCall::read(&run.argv).cdp_url_argv()?);
    let prepared = tokio::time::timeout(CDP_WAIT, runner.prepare_async(&ask, &ask.argv, false, true)).await.ok()?.ok()?;
    let ended = bounded(&prepared, CDP_WAIT.saturating_sub(started.elapsed()), CDP_MOST, false).await.ok()?;
    let said = Zeroizing::new(ended.stdout);
    let whole = !ended.timed_out && !ended.truncated && ended.exit_code == Some(0) && Address::read(said.trim()).is_some();
    whole.then(|| CdpUrl(Zeroizing::new(said.trim().to_owned())))
}

/// The live view of the one browser among `listed` whose address is
/// `daemons`: the very same address; where none is, the same host and port,
/// on a host that is one browser's own ([`Address::same_browser`]). Two that
/// match are none, whoever drives them, and so is one that a Browser Use
/// agent drives, is not running or has no live view: never another in its
/// place.
fn pick(daemons: &CdpUrl, listed: Vec<Browser>) -> Option<LiveViewUrl> {
    let wanted = Address::read(&daemons.0)?;
    let matching = |same: fn(&Address<'_>, &Address<'_>) -> bool| -> Vec<usize> {
        let theirs = |browser: &Browser| browser.cdp_url.as_ref().and_then(|url| Address::read(&url.0)).is_some_and(|theirs| same(&wanted, &theirs));
        listed.iter().enumerate().filter(|(_, browser)| theirs(browser)).map(|(at, _)| at).collect()
    };
    let mut found = matching(|a, b| a == b);
    if found.is_empty() {
        found = matching(|a, b| a.same_browser(b));
    }
    let [at] = found[..] else { return None };
    let browser = listed.into_iter().nth(at)?;
    if browser.status != "active" || browser.agent_session_id.is_some() {
        return None;
    }
    browser_use_whole_viewer_url(browser.live_url?.as_str()).map(LiveViewUrl::new)
}

/// A debugging address, read in place: no copy of it is made. `https://` is
/// read as the `wss://` that `agent-browser` makes of it.
#[derive(Clone, Copy)]
struct Address<'a> {
    secure: bool,
    host: &'a str,
    port: u16,
    /// Without its last `/`: none and `/` are one.
    path: &'a str,
    query: &'a str,
}

impl PartialEq for Address<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.secure == other.secure && self.same_door(other) && self.path == other.path && self.query == other.query
    }
}

impl<'a> Address<'a> {
    /// None for one with a sign-in, a fragment, an address in brackets, or
    /// anything else that is not plainly a host's.
    fn read(url: &'a str) -> Option<Address<'a>> {
        if url.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '\\' | '#')) {
            return None;
        }
        let (scheme, rest) = url.split_once("://")?;
        let secure = match scheme {
            s if s.eq_ignore_ascii_case("wss") || s.eq_ignore_ascii_case("https") => true,
            s if s.eq_ignore_ascii_case("ws") || s.eq_ignore_ascii_case("http") => false,
            _ => return None,
        };
        let (authority, tail) = rest.split_at(rest.find(['/', '?']).unwrap_or(rest.len()));
        let (host, port) = match authority.split_once(':') {
            Some((host, port)) => (host, port.parse().ok()?),
            None => (authority, if secure { 443 } else { 80 }),
        };
        if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')) {
            return None;
        }
        let (path, query) = tail.split_once('?').unwrap_or((tail, ""));
        Some(Address { secure, host, port, path: path.strip_suffix('/').unwrap_or(path), query })
    }

    fn same_door(&self, other: &Address<'_>) -> bool {
        self.host.eq_ignore_ascii_case(other.host) && self.port == other.port
    }

    /// The same host and port, on a host of one browser alone, with nothing
    /// said against it: a path both name, or a query's value, that differs.
    fn same_browser(&self, other: &Address<'_>) -> bool {
        let paths = self.path.is_empty() || other.path.is_empty() || self.path == other.path;
        let queries = pairs(self.query).all(|(name, value)| pairs(other.query).all(|(named, said)| name != named || value == said));
        self.same_door(other) && self.of_one_browser() && paths && queries
    }

    /// Whether its host is one browser's own (`<id>.cdp1.browser-use.com`),
    /// never a door many share (`connect.browser-use.com`).
    fn of_one_browser(&self) -> bool {
        const SHARED: &[&str] = &["api", "cdp", "connect", "live", "www"];
        const DOMAIN: &str = ".browser-use.com";
        let Some((name, domain)) = self.host.len().checked_sub(DOMAIN.len()).and_then(|at| self.host.split_at_checked(at)) else { return false };
        domain.eq_ignore_ascii_case(DOMAIN) && name.split_once('.').is_some_and(|(first, _)| !first.is_empty() && !SHARED.iter().any(|shared| shared.eq_ignore_ascii_case(first)))
    }
}

/// A query's names and values, as written.
fn pairs(query: &str) -> impl Iterator<Item = (&str, &str)> {
    query.split('&').filter(|pair| !pair.is_empty()).map(|pair| pair.split_once('=').unwrap_or((pair, "")))
}

/// One client for every ask of Browser Use: its TLS is set up once.
fn client(secure: bool) -> Option<reqwest::Client> {
    static SHARED: OnceLock<reqwest::Client> = OnceLock::new();
    let build = || reqwest::Client::builder().https_only(secure).no_proxy().redirect(reqwest::redirect::Policy::none()).build().ok();
    // Browser Use's own address is https: a plain one is a test's.
    if !secure {
        return build();
    }
    if let Some(shared) = SHARED.get() {
        return Some(shared.clone());
    }
    let made = build()?;
    Some(SHARED.get_or_init(|| made).clone())
}

/// The account's running browsers. None on any failure, and where the page
/// does not say it holds them all.
async fn listed(api: Api<'_>, key: &str) -> Option<Vec<Browser>> {
    let mut value = reqwest::header::HeaderValue::from_str(key).ok()?;
    value.set_sensitive(true);
    let ask = client(api.base_url.starts_with("https://"))?.get(format!("{}/browsers?filterBy=active&pageSize={PAGE_MOST}", api.base_url));
    let mut response = ask.header("X-Browser-Use-API-Key", value).timeout(api.wait).send().await.ok()?;
    if response.status() != reqwest::StatusCode::OK {
        return None;
    }
    // It holds every browser's credentials. This copy is wiped as it drops;
    // the pieces it is read in, and what it outgrew, are only let go.
    let mut body = Zeroizing::new(Vec::new());
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len().saturating_add(chunk.len()) > BODY_MOST {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    let page: Page = serde_json::from_slice(&body).ok()?;
    let more = page.total_items.map_or(page.items.len() >= PAGE_MOST, |total| total > page.items.len() as u64);
    (!more).then_some(page.items)
}

#[cfg(all(test, unix))]
mod tests;
