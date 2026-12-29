//! A program's sign-in whose vendor takes confidential clients alone
//! (`auth.oauth.broker_url`: QuickBooks Online), run by the hub beside the
//! others ([`super::oauth_pkce`]) with no client secret on this machine.
//!
//! - **The broker** (`https://oauth.pill.dev/intuit`) keeps the client's
//!   secret and nothing else. The hub asks it for the client's id
//!   (`GET /client`), and has it trade the code (`POST /token`), renew
//!   (`POST /refresh`) and revoke (`POST /revoke`): each a small JSON body,
//!   answered with the vendor's own status and JSON.
//! - **The return.** The vendor sends the browser back to the broker's one
//!   registered address, and the broker sends it on to the hub's own, which
//!   the `state` carries ([`state_with`]). The whole `state` is held in
//!   constant time to the one sent, so a changed address is another sign-in.
//!   The broker sends on to the browser's own machine alone
//!   ([`broker_return`]): a hub opened at any other address has the return
//!   pasted back.
//! - **The endpoints** come from the vendor's discovery document, each held
//!   to a host the manifest's `permissions.network` names ([`endpoints_of`]).
//! - **Renewal.** Only `invalid_grant` ends such a sign-in: a client the
//!   vendor refuses is the broker's trouble, and never signs a member out.
//! - **Let go.** A sign-in no longer kept is revoked at the vendor
//!   ([`spawn_revokes_past`]): its profile removed, its level lowered, its
//!   integration disconnected, another company signed in to in its place, or
//!   a sign-in granted and then stopped. Signing in again to the same company
//!   revokes nothing. A hosted MCP server's sign-in let go is revoked from
//!   here too, at its own server ([`crate::remote_mcp::revoke_sign_in`]),
//!   unless another kept is by the same client there.
//! - **Support.** The vendor's own request id (`intuit_tid`) is said in the
//!   hub's log and in errors ([`trace_of`]); a token, a code, a secret or a
//!   company id never is.
//!
//! For a hub of a developer's own, the environment gives another broker or a
//! client held here ([`Overrides`]).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::future::Future;
use std::sync::{Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

use pill_plugin::integration::{check_runtime_public_https, whole_placeholder, AuthWay, IntegrationManifest, IntegrationOauth, OauthRedirect};
use serde_json::{json, Value};
use sha2::Digest as _;
use tokio::sync::watch;

use super::oauth_pkce::{paste_redirect, read_granted, redirect_for, Granted};
use crate::remote_mcp::{base64_standard, percent_decode, revoke_sign_in, same_issuer, HttpRequest, HttpResponse, LoopbackTransport, RemoteMcpTokenStore, RemoteMcpTokens, Revoked, SharedTransport, Transport, SHARED_GRANT};
use crate::remote_mcp_oauth::{callback_redirect, CallbackMode};
use crate::way_in::WayIn;

/// What a `state` that carries the hub's address begins with.
pub const STATE_PREFIX: &str = "pill1.";
/// The broker's client used where a way names none (`broker_env`).
pub const DEFAULT_ENV: &str = "production";
/// The headers a vendor says a request's own id in.
const TRACE_HEADERS: [&str; 2] = ["intuit_tid", "x-intuit-tid"];
/// How long a discovery document is used before it is read again.
pub const DISCOVERY_FOR: Duration = Duration::from_secs(60 * 60);
/// The longest discovery document or client answer read.
const ANSWER_MOST: usize = 64 * 1024;
/// How long the broker is given to trade a code or renew a sign-in: it may
/// take 15 s to read the vendor's discovery document and 15 s more for the
/// tokens. Given up on sooner, a refresh token rotated meanwhile would be
/// lost, and the member signed out at the next renewal.
pub const BROKER_WITHIN: Duration = Duration::from_secs(60);
/// How long each try to revoke waits first.
const REVOKE_TRIES: [Duration; 4] = [Duration::ZERO, Duration::from_secs(5), Duration::from_secs(30), Duration::from_secs(120)];
/// How long a revocation its server took is remembered ([`Revocations`]):
/// longer than a renewal asked for before it ([`BROKER_WITHIN`]) and a finish
/// that is left what that one gave may take together.
const REVOKED_FOR: Duration = Duration::from_secs(10 * 60);
/// The most of those remembered at once, the oldest let go first.
const REVOKED_MOST: usize = 1024;

/// What a confidential sign-in keeps beside its tokens, to renew, hand over
/// and revoke it.
#[derive(Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Confidential {
    /// The broker that holds its client; none: the client is held here
    /// ([`Overrides`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub broker: Option<String>,
    /// Which of the vendor's environments it signed in to.
    pub env: String,
    /// Where a client held here revokes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revoke_url: Option<String>,
    /// What its return handed over (`QBO_REALM_ID`), by variable.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub params: BTreeMap<String, String>,
}

impl std::fmt::Debug for Confidential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Confidential").field("broker", &self.broker).field("env", &self.env).field("params", &self.params.keys().collect::<Vec<_>>()).finish_non_exhaustive()
    }
}

// ------------------------------------------------------------- overrides

/// The variables that give an integration another broker or client, by their
/// prefix.
const OVERRIDES: &[(&str, &str)] = &[("quickbooks", "PILL_QBO")];

/// What the hub's own environment says of a brokered sign-in, for a
/// developer's hub: `<prefix>_BROKER_URL`, or a client held here
/// (`_CLIENT_ID` and `_CLIENT_SECRET`, for `_ENV` alone where given), and
/// the `_REDIRECT_URI` either is registered with. Its `Debug` shows no secret.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct Overrides {
    pub broker: Option<String>,
    pub client: Option<(String, String)>,
    pub redirect: Option<String>,
    pub env: Option<String>,
}

impl std::fmt::Debug for Overrides {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Overrides").field("broker", &self.broker).field("client", &self.client.as_ref().map(|(id, _)| id)).field("redirect", &self.redirect).field("env", &self.env).finish()
    }
}

/// An `https://` address of a public host, or `http://` on this machine, with
/// no query or fragment: a path is put after the broker's.
fn own_address(field: &str, url: &str) -> Result<(), String> {
    if url.contains(['?', '#']) {
        return Err(format!("{field} is a plain address: no query or fragment"));
    }
    if LoopbackTransport::takes(url) {
        return Ok(());
    }
    check_runtime_public_https(field, url)
}

impl Overrides {
    pub fn read(integration: &str, var: impl Fn(&str) -> Option<String>) -> Result<Overrides, String> {
        let Some((_, prefix)) = OVERRIDES.iter().find(|(id, _)| *id == integration) else { return Ok(Overrides::default()) };
        let said = |name: &str| var(&format!("{prefix}_{name}")).map(|value| value.trim().to_owned()).filter(|value| !value.is_empty());
        let client = match (said("CLIENT_ID"), said("CLIENT_SECRET")) {
            (Some(id), Some(secret)) => Some((id, secret)),
            (None, None) => None,
            _ => return Err(format!("this hub is given one of {prefix}_CLIENT_ID and {prefix}_CLIENT_SECRET: give both or neither")),
        };
        let broker = said("BROKER_URL").map(|url| url.trim_end_matches('/').to_owned());
        let redirect = said("REDIRECT_URI");
        for (name, url) in [("BROKER_URL", &broker), ("REDIRECT_URI", &redirect)] {
            if let Some(url) = url {
                own_address(&format!("{prefix}_{name}"), url)?;
            }
        }
        Ok(Overrides { broker, client, redirect, env: said("ENV") })
    }
}

// ------------------------------------------------------------- requests

/// The id the vendor gave a request, as it may be said: its plain
/// characters alone.
pub fn trace_of(response: &HttpResponse) -> Option<String> {
    let said = TRACE_HEADERS.iter().find_map(|name| response.headers_named(name).next())?;
    let plain: String = said.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')).take(80).collect();
    (!plain.is_empty()).then_some(plain)
}

/// `what` with the vendor's id of its answer beside it, which is logged with
/// its status: never a body, a token or an address's query.
pub fn traced(what: &str, response: &HttpResponse) -> String {
    match trace_of(response) {
        Some(trace) => {
            eprintln!("pill-hub: oauth sign-in {what}: status={} intuit_tid={trace}", response.status);
            format!("{what} (intuit_tid {trace})")
        }
        None => what.to_owned(),
    }
}

/// Sends a request the way its address is reached: `http://` on this machine
/// (a developer's own broker) alone, else the hub's public HTTPS client.
async fn send(way: &WayIn, request: HttpRequest) -> Result<HttpResponse, String> {
    if request.url.starts_with("http://") {
        return LoopbackTransport.send(request).await;
    }
    way.remote_mcp_oauth.transport(&way.trusted)?.send(request).await
}

/// [`send`], given [`BROKER_WITHIN`]: for an answer that is lost for good if
/// it is not waited for.
async fn send_patiently(way: &WayIn, request: HttpRequest) -> Result<HttpResponse, String> {
    if request.url.starts_with("http://") {
        return LoopbackTransport.send_within(request, BROKER_WITHIN).await;
    }
    way.remote_mcp_oauth.patient_transport(&way.trusted)?.send(request).await
}

fn get(url: String) -> HttpRequest {
    HttpRequest { method: "GET", url, headers: vec![("accept".into(), "application/json".into())], body: Vec::new() }
}

fn post_json(url: String, body: &Value) -> HttpRequest {
    HttpRequest { method: "POST", url, headers: vec![("content-type".into(), "application/json".into()), ("accept".into(), "application/json".into())], body: body.to_string().into_bytes() }
}

fn read_json(response: &HttpResponse, what: &str) -> Result<Value, String> {
    if response.status != 200 {
        return Err(format!("{what} answered {}", response.status));
    }
    if response.body.len() > ANSWER_MOST {
        return Err(format!("{what} answered more than is read"));
    }
    serde_json::from_slice(&response.body).map_err(|_| format!("{what} answered with no JSON"))
}

// ------------------------------------------------------------- discovery

/// The vendor's endpoints, from its discovery document.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoints {
    pub issuer: String,
    pub authorize: String,
    pub token: String,
    pub revoke: Option<String>,
}

/// A discovery document read: each endpoint a public `https://` address on a
/// host the manifest names, so a document changed on its way sends no code
/// or token elsewhere.
pub fn endpoints_of(document: &Value, manifest: &IntegrationManifest) -> Result<Endpoints, String> {
    let read = |key: &str| -> Result<Option<String>, String> {
        let Some(url) = document.get(key).and_then(Value::as_str) else { return Ok(None) };
        let what = format!("the sign-in server's {key}");
        check_runtime_public_https(&what, url)?;
        let host = url.strip_prefix("https://").and_then(|rest| rest.split(['/', '?', '#']).next()).unwrap_or_default().to_ascii_lowercase();
        if url.contains('#') || !manifest.permissions.allows(&host) {
            return Err(format!("{what} is on {host}, which {} does not name", manifest.name));
        }
        // The browser's page takes the sign-in's own parameters and no other:
        // one the document adds would go ahead of them, unchecked.
        if key == "authorization_endpoint" && url.contains('?') {
            return Err(format!("{what} has a query"));
        }
        Ok(Some(url.to_owned()))
    };
    let needs = |key: &str| read(key)?.ok_or_else(|| format!("the sign-in server names no {key}"));
    Ok(Endpoints { issuer: needs("issuer")?, authorize: needs("authorization_endpoint")?, token: needs("token_endpoint")?, revoke: read("revocation_endpoint")? })
}

/// The endpoints `url`'s document names, read at most once every
/// [`DISCOVERY_FOR`].
pub(crate) async fn discover(way: &WayIn, manifest: &IntegrationManifest, url: &str) -> Result<Endpoints, String> {
    let flows = &way.remote_mcp_oauth.cli;
    let document = match flows.discovered(url) {
        Some(document) => document,
        None => {
            let response = send(way, get(url.to_owned())).await.map_err(|why| format!("the sign-in server could not be reached: {why}"))?;
            read_json(&response, "the sign-in server's discovery document")?
        }
    };
    // Kept only once it reads well: a bad answer is asked for again.
    let endpoints = endpoints_of(&document, manifest)?;
    flows.keep_discovered(url, document);
    Ok(endpoints)
}

// ------------------------------------------------------------- the start

/// The environment a profile signs in to (`broker_env`), by its values: a
/// select's is one of its own options ([`AuthWay::check_select_value`]).
pub fn env_of(signs: &AuthWay<'_>, values: &BTreeMap<String, String>) -> Result<String, String> {
    let said = signs.oauth.and_then(|oauth| oauth.broker_env.as_deref()).unwrap_or(DEFAULT_ENV);
    let Some(name) = whole_placeholder(said) else { return Ok(said.to_owned()) };
    let Some(env) = values.get(&name) else { return Ok(DEFAULT_ENV.to_owned()) };
    signs.check_select_value(&name, env).map_err(|why| format!("auth.oauth.broker_env: {why}"))?;
    Ok(env.clone())
}

/// Whether the broker sends a browser on to `redirect` (one
/// [`callback_redirect`] made): the browser's own machine alone, on a port it
/// names. A code never goes to a host on a network, a relay's or a tailnet's
/// either: a hub reached there has the return pasted back.
pub fn broker_sends_to(redirect: &str) -> bool {
    let Some(authority) = redirect.strip_prefix("http://").and_then(|rest| rest.split('/').next()) else { return false };
    let Some((host, port)) = authority.rsplit_once(':') else { return false };
    // `:80` is not how a browser writes the address.
    matches!(host, "127.0.0.1" | "localhost" | "[::1]") && port != "80" && !port.starts_with('0')
}

/// Where the broker sends the browser on to, and how the sheet has it back.
pub fn broker_return(origin: Option<&str>) -> (CallbackMode, String) {
    match origin.map(callback_redirect) {
        Some(Ok(redirect)) if broker_sends_to(&redirect) => (CallbackMode::Hub, redirect),
        _ => (CallbackMode::Paste, paste_redirect()),
    }
}

/// The `state` that carries where the browser goes on to: a fresh `nonce`
/// and the address, as the broker reads them.
pub fn state_with(nonce: &str, back: &str) -> String {
    format!("{STATE_PREFIX}{}", crate::oauth::base64url(json!({ "n": nonce, "r": back }).to_string().as_bytes()))
}

/// What a sign-in starts with, brokered or a member's own.
pub(crate) struct Start {
    pub client_id: String,
    pub client_secret: Option<String>,
    pub state: String,
    /// The redirect the vendor is sent, and trades the code against.
    pub vendor_redirect: String,
    /// Where the browser ends up, and how it is had back.
    pub returns_to: String,
    pub mode: CallbackMode,
    /// How a brokered one is renewed; none for a member's own client.
    pub kept: Option<Confidential>,
}

/// The broker's client for `env`: its id, and the redirect it is registered
/// with, which must be `redirect`.
async fn client_of(way: &WayIn, broker: &str, env: &str, redirect: &str) -> Result<String, String> {
    let response = send(way, get(format!("{broker}/client?env={}", super::oauth_pkce::form(env)))).await.map_err(|why| format!("Pill's sign-in broker could not be reached: {why}"))?;
    let answer = read_json(&response, "Pill's sign-in broker")?;
    let id = answer.get("client_id").and_then(Value::as_str).unwrap_or_default();
    if !(8..=128).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')) {
        return Err("Pill's sign-in broker named no client".into());
    }
    if answer.get("redirect_uri").and_then(Value::as_str) != Some(redirect) {
        return Err("Pill's sign-in broker is registered with another address: update Pill, then retry".into());
    }
    Ok(id.to_owned())
}

/// Works out a brokered way's client, `state` and redirect: the broker's
/// client, or one this hub's environment gives.
pub(crate) async fn begin(way: &WayIn, integration: &str, signs: &AuthWay<'_>, endpoints: Option<&Endpoints>, values: &BTreeMap<String, String>, origin: Option<&str>, nonce: String) -> Result<Start, String> {
    let mut given = Overrides::read(integration, |name| std::env::var(name).ok())?;
    let oauth = signs.oauth.ok_or("auth.oauth is missing")?;
    let env = env_of(signs, values)?;
    let registered = oauth.redirect_uri.clone().ok_or("auth.oauth.redirect_uri is missing")?;
    if let Some(client) = given.client.take() {
        return own_client(client, given, env, &registered, endpoints, origin, nonce);
    }
    let broker = given.broker.or_else(|| oauth.broker_url.clone()).ok_or("auth.oauth.broker_url is missing")?;
    let redirect = given.redirect.unwrap_or(registered);
    let client_id = client_of(way, &broker, &env, &redirect).await?;
    let (mode, back) = broker_return(origin);
    let kept = Confidential { broker: Some(broker), env, ..Confidential::default() };
    Ok(Start { client_id, client_secret: None, state: state_with(&nonce, &back), vendor_redirect: redirect, returns_to: back, mode, kept: Some(kept) })
}

/// A start with a client held here ([`Overrides::client`]), asking no broker
/// for anything.
fn own_client((client_id, client_secret): (String, String), given: Overrides, env: String, registered: &str, endpoints: Option<&Endpoints>, origin: Option<&str>, nonce: String) -> Result<Start, String> {
    if let Some(only) = given.env.filter(|only| *only != env) {
        return Err(format!("this hub's own client signs in to {only} alone, and this profile names {env}"));
    }
    let (own_mode, own) = redirect_for(OauthRedirect::Auto, origin, None, None);
    let (state, vendor_redirect, returns_to, mode) = match given.redirect {
        // Through the broker's address all the same.
        Some(redirect) if redirect == registered => {
            let (mode, back) = broker_return(origin);
            (state_with(&nonce, &back), redirect, back, mode)
        }
        // Back to the hub itself, where the screen's own address is it; else
        // wherever it is, pasted back.
        Some(redirect) => {
            let mode = if own == redirect { own_mode } else { CallbackMode::Paste };
            (nonce, redirect.clone(), redirect, mode)
        }
        None => (nonce, own.clone(), own, own_mode),
    };
    let kept = Confidential { env, revoke_url: endpoints.and_then(|endpoints| endpoints.revoke.clone()), ..Confidential::default() };
    Ok(Start { client_id, client_secret: Some(client_secret), state, vendor_redirect, returns_to, mode, kept: Some(kept) })
}

/// What a return (already held to its sign-in) hands the program, by
/// variable: each parameter the way names, matched whole, one it needs never
/// missing. A refusal names the parameter, never its value.
pub fn params_of(returned: &str, oauth: &IntegrationOauth) -> Result<BTreeMap<String, String>, String> {
    let query = returned.trim().split_once('?').map(|(_, query)| query).unwrap_or_default();
    let query = query.split('#').next().unwrap_or_default();
    let mut out = BTreeMap::new();
    for (name, param) in &oauth.return_params {
        let mut every = query.split('&').filter_map(|pair| pair.split_once('=')).filter(|(key, _)| percent_decode(key) == *name).map(|(_, value)| percent_decode(value));
        let said = every.next().filter(|value| !value.is_empty());
        if every.next().is_some() {
            return Err(format!("the sign-in came back with its {name} twice: sign in again"));
        }
        match said {
            Some(value) if param.takes(&value) => {
                out.insert(param.env.clone(), value);
            }
            Some(_) => return Err(format!("the sign-in came back with a {name} that is not one: sign in again")),
            None if param.required => return Err(format!("the sign-in came back with no {name}: sign in again, and choose a company")),
            None => {}
        }
    }
    Ok(out)
}

// ------------------------------------------------------------- the tokens

async fn granted(way: &WayIn, url: String, body: &Value, what: &str) -> Result<Granted, String> {
    let response = send_patiently(way, post_json(url, body)).await.map_err(|why| format!("the sign-in broker could not be reached for the {what}: {why}"))?;
    read_granted(response.status, &response.body, &traced(what, &response))
}

/// Has the broker trade a code.
pub(crate) async fn trade(way: &WayIn, broker: &str, env: &str, code: &str, redirect: &str) -> Result<Granted, String> {
    granted(way, format!("{broker}/token"), &json!({ "code": code, "redirect_uri": redirect, "env": env }), "code").await
}

/// Has the broker renew a sign-in.
pub(crate) async fn renew(way: &WayIn, broker: &str, env: &str, kept: &RemoteMcpTokens) -> Result<Granted, String> {
    let token = kept.refresh_token.as_deref().ok_or("the sign-in keeps no refresh token: sign in again")?;
    granted(way, format!("{broker}/refresh"), &json!({ "refresh_token": token, "env": env }), "refresh token").await
}

// ------------------------------------------------------------- let go

/// Whether a sign-in let go here is revoked: a brokered one, or a hosted MCP
/// server's whose server says where ([`RemoteMcpTokens::revocation_endpoint`]).
pub(crate) fn is_revoked(tokens: &RemoteMcpTokens) -> bool {
    tokens.confidential.is_some() || tokens.revocation_endpoint.is_some()
}

/// Whether two sign-ins are to one company in one environment of the
/// vendor's.
pub(crate) fn same_company(a: &RemoteMcpTokens, b: &RemoteMcpTokens) -> bool {
    matches!((&a.confidential, &b.confidential), (Some(a), Some(b)) if a.env == b.env && a.params == b.params)
}

/// Whether two hosted MCP servers' sign-ins are one client's at one
/// authorization server: one of them revoked may end the other there.
fn same_grantor(a: &RemoteMcpTokens, b: &RemoteMcpTokens) -> bool {
    a.confidential.is_none() && b.confidential.is_none() && same_issuer(&a.issuer, &b.issuer)
}

/// Sign-ins kept, by key and a hash of their tokens: one signed in anew under
/// the same key is another, and one a refused lowering let go and kept again,
/// as another version, is the same.
pub(crate) type KeptTo = BTreeSet<(String, [u8; 32])>;

/// What is let go for good and may be found kept all the same, so
/// [`kept_to`] passes it over: it keeps no sign-in from being revoked. Any
/// other is told as it ever is.
#[derive(Default)]
pub(crate) struct PassedOver {
    /// The sign-ins the key store would not let go, and those a disconnected
    /// integration left under its own key, each by its key and its tokens:
    /// one signed in anew under that key since is another, and told.
    stuck: KeptTo,
    /// The keys of removed profiles, whatever is under them. A profile's id is
    /// never another's, so nothing under its key is anyone's again.
    removed: BTreeSet<String>,
}

impl PassedOver {
    /// `tokens`, let go and kept under `key` still.
    pub(crate) fn stuck(&mut self, key: &str, tokens: &RemoteMcpTokens) {
        self.stuck.insert((key.to_owned(), told_by(tokens)));
    }

    /// The profiles' own of `keys`, removed. Never an integration's default
    /// one: a new connection signs in under it again, and one may be signed in
    /// before it is ever connected. The very sign-in a disconnected integration
    /// left there is [`stuck`](PassedOver::stuck) instead
    /// ([`crate::remote_mcp_oauth::removed_profiles_past`]).
    pub(crate) fn removed(&mut self, keys: &[String]) {
        self.removed.extend(keys.iter().filter(|key| super::oauth_pkce::of_key(key).is_some()).cloned());
    }

    /// All that `other` passes over as well.
    pub(crate) fn and(&mut self, other: PassedOver) {
        self.stuck.extend(other.stuck);
        self.removed.extend(other.removed);
    }
}

/// The sign-ins kept, by the client `gone` was made by, to the company it was
/// to ([`same_company`]), or for a hosted MCP server's at its authorization
/// server ([`same_grantor`]). None where that cannot be told: never taken as
/// there being none.
///
/// One that a lowering of any profile has out for now, and may keep again, is
/// kept ([`crate::remote_mcp_oauth::RemoteMcpOauthRegistry::aside`]): told with
/// the key store in one look, so it is never missed between the two, and in no
/// turn of that profile's. Once the lowering is made, it is not.
///
/// None of `past` is told, wherever it is found ([`PassedOver`]).
///
/// Read at once: whoever lets a sign-in go knows what else is kept before
/// anything else is done, with no wait in which a new one could be kept
/// unseen.
pub(crate) fn kept_to(way: &WayIn, gone: &RemoteMcpTokens, past: &PassedOver) -> Option<KeptTo> {
    // Held while the key store is read: nothing is set aside or kept again
    // in between.
    let aside = way.remote_mcp_oauth.aside();
    let every = RemoteMcpTokenStore::new(way.keys.clone()).every().map_err(|why| eprintln!("pill-hub: the sign-ins kept could not be read: {why}")).ok()?;
    // One set aside that did not read could be anyone's, but a removed
    // profile's.
    let aside: Vec<(&String, &RemoteMcpTokens)> = aside.iter().filter(|(key, _)| !past.removed.contains(*key)).map(|(key, kept)| Some((key, kept.as_ref()?))).collect::<Option<_>>()?;
    let shares = |kept: &RemoteMcpTokens| kept.client_id == gone.client_id && (same_company(kept, gone) || same_grantor(kept, gone));
    let kept = every.iter().map(|(key, _, kept)| (key, kept)).chain(aside).filter(|(key, kept)| !past.removed.contains(*key) && shares(kept));
    Some(kept.map(|(key, kept)| (key.clone(), told_by(kept))).filter(|told| !past.stuck.contains(told)).collect())
}

/// A sign-in as [`KeptTo`] tells it: a hash of both its tokens.
fn told_by(tokens: &RemoteMcpTokens) -> [u8; 32] {
    hash_of([tokens.access_token.as_bytes(), tokens.refresh_token.as_deref().unwrap_or_default().as_bytes()])
}

/// One hash of `parts`, each told apart from the next.
fn hash_of<'a>(parts: impl IntoIterator<Item = &'a [u8]>) -> [u8; 32] {
    let mut hash = sha2::Sha256::new();
    for part in parts {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part);
    }
    hash.finalize().into()
}

/// The revocations asked for now, and those taken in the last
/// [`REVOKED_FOR`], each by a hash of its whole request (how and where it is
/// sent, by which client, and the one token it names), never by a token. So
/// one token two sign-ins let go share is revoked once, whoever let them go: a
/// renewal that kept its refresh token gives another sign-in with the same
/// one, let go beside the one a lowering took ([`super::oauth_pkce`]'s
/// `see_to_gone` tells those left to one finish apart the same way).
///
/// Only one its server took is remembered. One refused, not answered or
/// stopped is asked for again by whoever still wants it.
#[derive(Default)]
pub(crate) struct Revocations(Mutex<HashMap<[u8; 32], Asked>>);

enum Asked {
    /// Sent, and not answered yet: what it will be answered.
    Now(watch::Receiver<Option<Answered>>),
    /// Taken by its server, and when.
    Taken(Instant),
}

/// The status a revocation was answered with, or why it was not.
type Answered = Result<u16, String>;

/// How a revocation stands for one who wants it.
enum Turn<'a> {
    /// Theirs to send.
    Mine(Asking<'a>),
    /// Another's, sent and not answered yet.
    Theirs(watch::Receiver<Option<Answered>>),
    /// Taken already.
    Taken,
}

impl Revocations {
    fn lock(&self) -> MutexGuard<'_, HashMap<[u8; 32], Asked>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn turn(&self, request: [u8; 32], now: Instant) -> Turn<'_> {
        let mut all = self.lock();
        all.retain(|_, asked| !matches!(asked, Asked::Taken(at) if now.saturating_duration_since(*at) >= REVOKED_FOR));
        match all.get(&request) {
            Some(Asked::Taken(_)) => return Turn::Taken,
            Some(Asked::Now(answer)) => return Turn::Theirs(answer.clone()),
            None => {}
        }
        let (tell, answer) = watch::channel(None);
        all.insert(request, Asked::Now(answer));
        Turn::Mine(Asking { all: self, request, tell, open: true })
    }

    /// `request` sent with `send`, unless its server took it lately, or it is
    /// being sent now: that one's answer is this one's too, and none is ever
    /// sent after that wait. Nothing is held while it is sent or waited for.
    async fn once<S: Future<Output = Result<HttpResponse, String>>>(&self, request: HttpRequest, send: impl FnOnce(HttpRequest) -> S) -> Result<HttpResponse, String> {
        let answered = |status: u16| HttpResponse { status, ..HttpResponse::default() };
        match self.turn(asked_as(&request), Instant::now()) {
            Turn::Taken => Ok(answered(200)),
            Turn::Theirs(mut answer) => {
                let said = answer.wait_for(Option::is_some).await.ok().and_then(|said| said.clone());
                said.unwrap_or_else(|| Err("the one sending it stopped".into())).map(answered)
            }
            Turn::Mine(asking) => {
                let said = send(request).await;
                asking.answered(said.as_ref().map(|response| response.status).map_err(Clone::clone), Instant::now());
                said
            }
        }
    }
}

/// A revocation's request, as [`Revocations`] knows it.
fn asked_as(request: &HttpRequest) -> [u8; 32] {
    let headers = request.headers.iter().flat_map(|(name, value)| [name.as_bytes(), value.as_bytes()]);
    hash_of([request.method.as_bytes(), request.url.as_bytes(), request.body.as_slice()].into_iter().chain(headers))
}

/// One revocation being sent, until it is [answered](Asking::answered), or
/// dropped with its task: whoever waited for it then asks again.
struct Asking<'a> {
    all: &'a Revocations,
    request: [u8; 32],
    tell: watch::Sender<Option<Answered>>,
    /// Its entry is this one's still.
    open: bool,
}

impl Asking<'_> {
    fn answered(mut self, said: Answered, now: Instant) {
        {
            let mut all = self.all.lock();
            all.remove(&self.request);
            self.open = false;
            if matches!(said, Ok(200..=299)) {
                let taken = |asked: &Asked| if let Asked::Taken(at) = asked { Some(*at) } else { None };
                if all.values().filter_map(taken).count() >= REVOKED_MOST {
                    let oldest = all.iter().filter_map(|(request, asked)| Some((taken(asked)?, *request))).min();
                    if let Some((_, oldest)) = oldest {
                        all.remove(&oldest);
                    }
                }
                all.insert(self.request, Asked::Taken(now));
            }
        }
        self.tell.send_replace(Some(said));
    }
}

impl Drop for Asking<'_> {
    fn drop(&mut self) {
        if self.open {
            self.all.lock().remove(&self.request);
        }
    }
}

/// How a hosted MCP server's sign-in is revoked: each of its tokens once
/// ([`Revocations`]).
struct Once<'a> {
    way: &'a WayIn,
    transport: SharedTransport,
}

impl Transport for Once<'_> {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, String> {
        self.way.remote_mcp_oauth.revocations.once(request, |request| self.transport.send(request)).await
    }
}

async fn revoke_once(way: &WayIn, tokens: &RemoteMcpTokens, kept: &Confidential) -> Revoked {
    // The refresh token: its access token goes with it.
    let token = tokens.refresh_token.as_deref().unwrap_or(&tokens.access_token);
    let request = match (&kept.broker, &kept.revoke_url) {
        (Some(broker), _) => post_json(format!("{broker}/revoke"), &json!({ "token": token, "env": kept.env })),
        (None, Some(url)) => {
            let mut request = post_json(url.clone(), &json!({ "token": token }));
            request.headers.push(("authorization".into(), format!("Basic {}", base64_standard(format!("{}:{}", tokens.client_id, tokens.client_secret.as_deref().unwrap_or_default()).as_bytes()))));
            request
        }
        (None, None) => return Revoked::Refused("the sign-in server names nowhere to revoke it".into()),
    };
    match way.remote_mcp_oauth.revocations.once(request, |request| send(way, request)).await {
        Err(_) => Revoked::Again("not reached".into()),
        Ok(response) => {
            let said = traced("revocation", &response);
            Revoked::of(response.status, &said)
        }
    }
}

/// Revokes at their vendor the sign-ins just let go here (those that need it:
/// [`is_revoked`]), in a task of its own: a vendor slow or
/// away never holds the member's command, and what is kept here is gone
/// whatever it says. What else is kept is read before this returns
/// ([`kept_to`]), so under whatever turn its caller holds, and as if none of
/// `past` were.
pub(crate) fn spawn_revokes_past(way: &WayIn, gone: Vec<RemoteMcpTokens>, past: PassedOver) {
    spawn_revokes(way, gone, past, false);
}

/// [`spawn_revokes_past`]; `late`: long after what let them go was asked for
/// ([`crate::remote_mcp_oauth::sweep_removed_profiles`], and what looks again
/// for what it could not let go), so a brokered one is held back too while
/// another to its company is kept, or that cannot be told. What else is kept is
/// then read as each try is sent, the first too, and not here ([`revoke`]).
pub(crate) fn spawn_revokes(way: &WayIn, gone: Vec<RemoteMcpTokens>, past: PassedOver, late: bool) {
    let with_kept = |tokens: RemoteMcpTokens| {
        let there = if late && tokens.confidential.is_some() { None } else { kept_to(way, &tokens, &past) };
        (tokens, there)
    };
    let gone: Vec<(RemoteMcpTokens, Option<KeptTo>)> = gone.into_iter().filter(is_revoked).map(with_kept).collect();
    if gone.is_empty() {
        return;
    }
    let Some(way) = way.me.get().and_then(Weak::upgrade) else { return };
    tokio::spawn(async move {
        let each = gone.iter().map(|(tokens, there)| async {
            if let Err(why) = revoke(&way, tokens, there.as_ref(), &past, &REVOKE_TRIES, late).await {
                eprintln!("pill-hub: a sign-in let go here could not be revoked at its vendor ({why}): it may still list Pill, and can end that access itself");
            }
        });
        futures_util::future::join_all(each).await;
    });
}

/// Revokes one sign-in, tried again (`tries`: how long each waits first) while
/// the vendor is away or busy. `there`: what else was kept as it was let go
/// ([`kept_to`]), and `past` what is never told as kept, then or at a later
/// try.
///
/// A hosted MCP server's is revoked only while no other kept is by the same
/// client at the same authorization server: that one could end with it. A
/// brokered one is revoked whatever else is kept, but a later try is called off
/// once its company is signed in to anew, or that cannot be told. Let go `late`
/// ([`spawn_revokes`]), it is sent only while no other to its company is kept,
/// at its first try as at any other, whatever `there` says: looked at just
/// before it is sent, with nothing waited for in between.
///
/// A token another sign-in let go shares is sent once for both
/// ([`Revocations`]).
pub(crate) async fn revoke(way: &WayIn, tokens: &RemoteMcpTokens, there: Option<&KeptTo>, past: &PassedOver, tries: &[Duration], late: bool) -> Result<(), String> {
    let Some(kept) = &tokens.confidential else {
        if !there.is_some_and(BTreeSet::is_empty) {
            return Err(SHARED_GRANT.into());
        }
        let alone = || kept_to(way, tokens, past).is_some_and(|now| now.is_empty());
        let once = Once { way, transport: way.remote_mcp_oauth.transport(&way.trusted)? };
        return revoke_sign_in(&once, tokens, tries, alone).await;
    };
    let may_go = || kept_to(way, tokens, past).is_some_and(|now| if late { now.is_empty() } else { there.is_some_and(|there| now.is_subset(there)) });
    let mut last = Err("not tried".to_owned());
    for (n, wait) in tries.iter().enumerate() {
        tokio::time::sleep(*wait).await;
        if (late || n > 0) && !may_go() {
            return Err(if late { "another sign-in to its company is kept, or that could not be told" } else { "its company was signed in to again meanwhile, or that could not be told" }.into());
        }
        match revoke_once(way, tokens, kept).await {
            Revoked::Done => return Ok(()),
            Revoked::Declined(why) | Revoked::Refused(why) => return Err(why),
            Revoked::Again(why) => last = Err(why),
        }
    }
    last
}

#[cfg(test)]
mod tests {
    use super::*;

    const NAMED: &str = "https://oauth.pill.dev/intuit/callback";

    fn quickbooks() -> &'static IntegrationManifest {
        &super::super::catalog().get("quickbooks").expect("quickbooks is carried").manifest
    }

    fn oauth() -> &'static IntegrationOauth {
        quickbooks().way(None).unwrap().oauth.unwrap()
    }

    fn document() -> Value {
        json!({
            "issuer": "https://oauth.platform.intuit.com/op/v1",
            "authorization_endpoint": "https://appcenter.intuit.com/connect/oauth2",
            "token_endpoint": "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
            "revocation_endpoint": "https://developer.api.intuit.com/v2/oauth2/tokens/revoke",
        })
    }

    #[test]
    fn a_discovery_document_names_only_hosts_the_manifest_does() {
        let found = endpoints_of(&document(), quickbooks()).unwrap();
        assert_eq!((found.authorize.as_str(), found.revoke.as_deref()), ("https://appcenter.intuit.com/connect/oauth2", Some("https://developer.api.intuit.com/v2/oauth2/tokens/revoke")));
        for (key, bad) in [
            ("token_endpoint", "https://evil.example/token"),
            ("token_endpoint", "http://oauth.platform.intuit.com/oauth2/v1/tokens/bearer"),
            ("token_endpoint", "https://oauth.platform.intuit.com@evil.example/token"),
            ("authorization_endpoint", "https://127.0.0.1/authorize"),
            ("authorization_endpoint", "https://appcenter.intuit.com.evil.example/connect"),
            ("authorization_endpoint", "https://appcenter.intuit.com/connect/oauth2?request_uri=https%3A%2F%2Fevil.example%2Fro"),
            ("authorization_endpoint", "https://appcenter.intuit.com/connect/oauth2?"),
            ("authorization_endpoint", "https://appcenter.intuit.com/connect/oauth2#x"),
            ("revocation_endpoint", "https://evil.example/revoke"),
            ("issuer", "https://evil.example"),
        ] {
            let mut document = document();
            document[key] = json!(bad);
            assert!(endpoints_of(&document, quickbooks()).is_err(), "{key} {bad}");
        }
        let mut short = document();
        short.as_object_mut().unwrap().remove("token_endpoint");
        assert!(endpoints_of(&short, quickbooks()).unwrap_err().contains("names no token_endpoint"));
    }

    /// `broker_env` picks which of the broker's clients is used: from its
    /// select's own options alone, whatever a profile's values say.
    #[test]
    fn the_brokers_environment_is_one_of_its_selects_options() {
        let signs = quickbooks().way(None).unwrap();
        let of = |env: &str| env_of(&signs, &BTreeMap::from([("environment".to_owned(), env.to_owned())]));
        assert_eq!((of("sandbox"), of("production")), (Ok("sandbox".into()), Ok("production".into())));
        assert_eq!(of("evil").unwrap_err(), "auth.oauth.broker_env: environment is not one of its options");
        assert_eq!(env_of(&signs, &BTreeMap::new()), Ok(DEFAULT_ENV.into()), "none said");
    }

    #[test]
    fn the_browser_is_sent_on_only_where_the_broker_sends_one() {
        let on = |origin: &str| broker_return(Some(origin));
        for origin in ["http://127.0.0.1:8790", "http://localhost:8790", "http://[::1]:8790"] {
            assert_eq!(on(origin), (CallbackMode::Hub, format!("{origin}/oauth/remote-mcp/callback")), "{origin}");
        }
        for origin in ["https://hub.example.com", "https://hub.tail", "http://127.0.0.1", "http://[::1]", "http://localhost:80", "http://[::1]:80", "https://app.pill.link", "https://pill.example-net.ts.net", "https://127.0.0.1:8790", "http://localhost.evil.example:8790", "http://192.168.1.4:8790"] {
            assert_eq!(on(origin), (CallbackMode::Paste, "http://127.0.0.1:51180/".to_owned()), "{origin}");
        }
        assert_eq!(broker_return(None).0, CallbackMode::Paste);
    }

    #[test]
    fn the_state_carries_the_nonce_and_the_hubs_address_alone() {
        let state = state_with("n0nce-0123456789", "http://127.0.0.1:51180/");
        let packed = state.strip_prefix(STATE_PREFIX).expect("its prefix");
        assert!(packed.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'), "base64url with no padding: {packed}");
        let read: Value = serde_json::from_slice(&crate::signed_in::base64url(packed).unwrap()).unwrap();
        assert_eq!(read, json!({ "n": "n0nce-0123456789", "r": "http://127.0.0.1:51180/" }));
    }

    #[test]
    fn a_return_hands_over_a_company_or_nothing() {
        let back = |query: &str| params_of(&format!("http://127.0.0.1:51180/?state=s&code=c{query}"), oauth());
        assert_eq!(back("&realmId=9341450000000001").unwrap(), BTreeMap::from([("QBO_REALM_ID".to_owned(), "9341450000000001".to_owned())]));
        assert!(back("").unwrap_err().contains("no realmId") && back("&realmId=").unwrap_err().contains("no realmId"));
        for bad in ["12a", "-1", "1%0A", "%31%20", "1/../2", &"1".repeat(33)] {
            let why = back(&format!("&realmId={bad}")).unwrap_err();
            assert!(why.contains("realmId") && !why.contains(bad), "{why}");
        }
        assert!(back(&format!("&realmId={}", "1".repeat(32))).is_ok());
        for twice in ["&realmId=1&realmId=2", "&realmId=&realmId=2", "&realmId=1&realm%49d=1"] {
            assert!(back(twice).unwrap_err().contains("twice"), "{twice}");
        }
    }

    #[test]
    fn a_developers_hub_gives_its_own_broker_or_client() {
        let read = |vars: &[(&str, &str)]| Overrides::read("quickbooks", |name| vars.iter().find(|(key, _)| *key == name).map(|(_, value)| (*value).to_owned()));
        assert_eq!(read(&[]).unwrap(), Overrides::default());
        assert_eq!(read(&[("PILL_QBO_BROKER_URL", "http://127.0.0.1:8787/intuit/")]).unwrap().broker.as_deref(), Some("http://127.0.0.1:8787/intuit"));
        for bad in ["http://broker.example.com", "http://192.168.1.4:80", "http://127.0.0.1", "ftp://127.0.0.1:1", "https://localhost/x", "http://x@127.0.0.1:1/", "https://broker.example.com/x?y=1", "http://127.0.0.1:1/x#y"] {
            assert!(read(&[("PILL_QBO_BROKER_URL", bad)]).is_err(), "{bad}");
        }
        assert!(read(&[("PILL_QBO_CLIENT_ID", "id")]).unwrap_err().contains("both or neither"));
        let other = Overrides::read("zoho-cliq", |_| Some("x".into())).unwrap();
        assert_eq!(other, Overrides::default(), "no other integration reads them");
        let given = read(&[("PILL_QBO_CLIENT_ID", "id-1"), ("PILL_QBO_CLIENT_SECRET", "s3cret"), ("PILL_QBO_ENV", "sandbox"), ("PILL_QBO_REDIRECT_URI", "http://localhost:8790/oauth/remote-mcp/callback")]).unwrap();
        assert!(!format!("{given:?}").contains("s3cret"));

        let endpoints = endpoints_of(&document(), quickbooks()).unwrap();
        let begin = |given: &Overrides, env: &str, origin: &str| {
            let mut given = given.clone();
            own_client(given.client.take().unwrap(), given, env.into(), NAMED, Some(&endpoints), Some(origin), "nonce".into())
        };
        assert!(begin(&given, "production", "http://localhost:8790").err().unwrap().contains("sandbox alone"), "a sandbox client never signs in to live books");
        let start = begin(&given, "sandbox", "http://localhost:8790").unwrap();
        assert_eq!((start.mode, start.state.as_str(), start.vendor_redirect.as_str()), (CallbackMode::Hub, "nonce", "http://localhost:8790/oauth/remote-mcp/callback"));
        let kept = start.kept.unwrap();
        assert_eq!((kept.broker, kept.env.as_str(), kept.revoke_url.as_deref()), (None, "sandbox", Some("https://developer.api.intuit.com/v2/oauth2/tokens/revoke")));
        // The hub is open on another address than the one registered: pasted.
        assert_eq!(begin(&given, "sandbox", "https://hub.example.com").unwrap().mode, CallbackMode::Paste);
        // Registered with the broker's address: sent on by it.
        let through = Overrides { redirect: Some(NAMED.into()), ..given };
        let start = begin(&through, "sandbox", "http://127.0.0.1:8790").unwrap();
        assert!(start.state.starts_with(STATE_PREFIX) && start.vendor_redirect == NAMED && start.returns_to == "http://127.0.0.1:8790/oauth/remote-mcp/callback");
    }

    #[test]
    fn an_answers_own_id_is_said_plainly_and_nothing_else_of_it() {
        let with = |name: &str, value: &str| HttpResponse { status: 400, headers: vec![(name.into(), value.into())], body: b"refresh-token-value".to_vec() };
        assert_eq!(traced("refresh token", &with("Intuit_Tid", "1-6b2bb9a6-5bb2")), "refresh token (intuit_tid 1-6b2bb9a6-5bb2)");
        assert_eq!(trace_of(&with("x-intuit-tid", "a b\u{1b}[31m<c>")).as_deref(), Some("ab31mc"));
        assert_eq!(traced("code", &with("x-request-id", "z")), "code");
        // What ends a sign-in is still read past it.
        let said = read_granted(400, br#"{"error":"invalid_grant"}"#, &traced("refresh token", &with("intuit_tid", "1-ab"))).unwrap_err();
        assert_eq!(said, "the sign-in server refused the refresh token (intuit_tid 1-ab): invalid_grant");
        let kept = Confidential { params: BTreeMap::from([("QBO_REALM_ID".to_owned(), "9341450000000001".to_owned())]), ..Confidential::default() };
        assert!(!format!("{kept:?}").contains("934145"));
    }

    #[test]
    fn one_company_in_one_environment_is_the_same_whoever_signed_in() {
        let kept = |env: &str, realm: &str| -> RemoteMcpTokens { serde_json::from_value(json!({ "access_token": format!("at-{env}-{realm}"), "confidential": { "env": env, "params": { "QBO_REALM_ID": realm } } })).unwrap() };
        assert!(same_company(&kept("production", "1"), &kept("production", "1")));
        assert!(!same_company(&kept("production", "1"), &kept("production", "2")) && !same_company(&kept("production", "1"), &kept("sandbox", "1")));
        let plain: RemoteMcpTokens = serde_json::from_value(json!({ "access_token": "at" })).unwrap();
        assert!(!same_company(&plain, &plain), "one that is not the broker's is never told by its company");
    }

    /// A developer's own broker on this machine, over a real line.
    #[tokio::test]
    async fn a_broker_on_this_machine_is_called_in_plain_http_and_no_other_is() {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = tokio::spawn(async move {
            let (mut line, _) = listener.accept().await.unwrap();
            let mut read = Vec::new();
            while !read.ends_with(b"{\"token\":\"t\"}") {
                assert_ne!(line.read_buf(&mut read).await.unwrap(), 0);
            }
            line.write_all(b"HTTP/1.1 200 OK\r\nintuit_tid: 1-ab\r\ncontent-length: 16\r\n\r\n{\"revoked\":true}").await.unwrap();
            String::from_utf8(read).unwrap()
        });
        let answer = LoopbackTransport.send(post_json(format!("http://127.0.0.1:{port}/intuit/revoke"), &json!({ "token": "t" }))).await.unwrap();
        assert_eq!((answer.status, trace_of(&answer).as_deref(), answer.body.as_slice()), (200, Some("1-ab"), &b"{\"revoked\":true}"[..]));
        let asked = served.await.unwrap();
        assert!(asked.starts_with("POST /intuit/revoke HTTP/1.1\r\n") && asked.contains(&format!("host: 127.0.0.1:{port}\r\n")), "{asked}");
        for elsewhere in ["http://example.com:80/", "http://127.0.0.2:80/", "https://127.0.0.1:443/", "http://127.0.0.1.example.com:80/"] {
            assert!(LoopbackTransport.send(get(elsewhere.into())).await.unwrap_err().contains("not on this machine"), "{elsewhere}");
        }
    }

    /// One token's revocation, as a broker is asked for it.
    fn asking_for(token: &str) -> HttpRequest {
        post_json("https://oauth.pill.dev/intuit/revoke".into(), &json!({ "token": token, "env": "production" }))
    }

    /// The very same revocation is sent once while it is under way, and not
    /// again once its server took it; one refused, lost or stopped is sent
    /// again by whoever still wants it.
    #[tokio::test]
    async fn a_revocation_is_sent_once_and_again_only_where_it_was_not_taken() {
        let status = |said: Result<HttpResponse, String>| said.map(|response| response.status);
        for (answer, again) in [(Ok(200), false), (Ok(503), true), (Ok(400), true), (Err("lost".to_owned()), true)] {
            let (all, sent) = (Revocations::default(), std::sync::atomic::AtomicUsize::new(0));
            let (go_on, held) = tokio::sync::oneshot::channel::<()>();
            let count = || sent.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let first = all.once(asking_for("rt-1"), |_| async {
                count();
                held.await.unwrap();
                answer.clone().map(|status| HttpResponse { status, ..HttpResponse::default() })
            });
            // Asked for while the first is out: polled after it, in order.
            let second = all.once(asking_for("rt-1"), |_| async { panic!("sent twice at once") });
            let (first, second, ()) = tokio::join!(first, second, async { go_on.send(()).unwrap() });
            assert_eq!((status(first), status(second)), (answer.clone(), answer.clone()), "one answer for both");
            let third = all.once(asking_for("rt-1"), |_| async {
                count();
                Ok(HttpResponse { status: 200, ..HttpResponse::default() })
            });
            assert_eq!(status(third.await), Ok(200));
            assert_eq!(sent.load(std::sync::atomic::Ordering::SeqCst), if again { 2 } else { 1 }, "{answer:?}");
        }
    }

    /// One whose task is gone before it was answered leaves nothing behind:
    /// whoever waited is told so, and the next to ask sends it.
    #[tokio::test]
    async fn a_revocation_cut_short_is_anyones_to_send_again() {
        let all = Revocations::default();
        let request = asked_as(&asking_for("rt-1"));
        let Turn::Mine(first) = all.turn(request, Instant::now()) else { panic!("asked for already") };
        let waiting = all.once(asking_for("rt-1"), |_| async { panic!("one is under way") });
        let (said, ()) = tokio::join!(waiting, async { drop(first) });
        assert!(said.unwrap_err().contains("stopped"));
        assert!(matches!(all.turn(request, Instant::now()), Turn::Mine(_)));
        assert!(all.lock().is_empty(), "nor does that one, dropped as well");
    }

    /// A request is told by its method as well: the same one sent another way
    /// is another.
    #[test]
    fn a_revocation_sent_another_way_is_another() {
        let sent = |method: &'static str| asked_as(&HttpRequest { method, ..asking_for("rt-1") });
        assert_eq!(sent("POST"), asked_as(&asking_for("rt-1")), "as a broker is asked");
        let told: BTreeSet<[u8; 32]> = ["POST", "GET", "PUT", "DELETE"].into_iter().map(sent).collect();
        assert_eq!(told.len(), 4);
    }

    /// What was taken is remembered a while and no longer, so many at most,
    /// and only for the very same request: another token, environment,
    /// method, address or client is another's.
    #[test]
    fn a_revocation_taken_is_remembered_a_while_and_for_itself_alone() {
        let all = Revocations::default();
        let start = Instant::now();
        let take = |request: [u8; 32], at: Instant| {
            let Turn::Mine(asking) = all.turn(request, at) else { panic!("asked for already") };
            asking.answered(Ok(200), at);
        };
        let one = asking_for("rt-1");
        take(asked_as(&one), start);
        assert!(matches!(all.turn(asked_as(&one), start + REVOKED_FOR - Duration::from_secs(1)), Turn::Taken));
        let env = post_json(one.url.clone(), &json!({ "token": "rt-1", "env": "sandbox" }));
        let elsewhere = HttpRequest { url: "https://other.example.com/revoke".into(), ..one.clone() };
        let method = HttpRequest { method: "DELETE", ..one.clone() };
        let mut client = one.clone();
        client.headers.push(("authorization".into(), "Basic b25lOnR3bw==".into()));
        for other in [asking_for("rt-2"), env, elsewhere, method, client] {
            assert!(matches!(all.turn(asked_as(&other), start), Turn::Mine(_)));
        }
        assert!(matches!(all.turn(asked_as(&one), start + REVOKED_FOR), Turn::Mine(_)), "no longer");

        for n in 0..REVOKED_MOST + 5 {
            take(asked_as(&asking_for(&format!("rt-of-{n}"))), start + Duration::from_millis(n as u64));
        }
        assert_eq!(all.lock().len(), REVOKED_MOST);
        let now = start + Duration::from_secs(5);
        assert!(matches!(all.turn(asked_as(&asking_for("rt-of-4")), now), Turn::Mine(_)), "the oldest let go first");
        assert!(matches!(all.turn(asked_as(&asking_for("rt-of-5")), now), Turn::Taken));
    }
}
