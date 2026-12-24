//! A program's own OAuth sign-in, run by the hub itself (`oauth_pkce` with
//! `auth.oauth.token_env`, [`AuthWay::hub_pkce`]): Email's Google and
//! Microsoft ways (XOAUTH2), Zoho Cliq's REST helper, and any CLI that reads
//! a short-lived access token from its environment.
//!
//! - **The sign-in** goes through the very commands, callback and sheet a
//!   hosted MCP server's does ([`crate::remote_mcp_oauth`]): the owner's
//!   `integration.remote_mcp_oauth_start` on a CLI integration's profile
//!   lands here ([`start`]); its flow ids start [`FLOW_PREFIX`], so
//!   `_poll`, `_finish` and `_cancel` find it ([`owns`]); the hub's
//!   callback (`/oauth/remote-mcp/callback`) stages the browser's return
//!   here too ([`CliFlows::stage_callback`]). PKCE `S256`, a fresh
//!   `state`, the manifest's per-level scopes and its `extra_params`
//!   (`access_type=offline`), the member's own client (`{client_id}`, and a
//!   `{client_secret}` sealed in the start alone). No `resource`
//!   (RFC 8707) is ever sent: Microsoft's v2 endpoint refuses it. The scopes
//!   go in each token request too (the code's and a renewal's) only where
//!   the manifest says the server needs them there
//!   (`scope_in_token_request`: Zendesk), and what is granted, which the
//!   answer must then say, is held to them at every level ([`breach`]).
//! - **Kept sealed.** The tokens, the client and its secret are kept in the
//!   hub's encrypted key store under the profile's sign-in key
//!   ([`crate::remote_mcp::token_key`]): never in the record, a log, an
//!   error, or on a machine. A profile removed or disconnected lets them go
//!   with it ([`crate::remote_mcp_oauth::sign_in_keys`]); a level lowered
//!   signs it out ([`crate::remote_mcp_oauth::narrowing`]).
//! - **Handed over short-lived.** The machine that keeps the profile is
//!   given the access token alone, in `token_env`, over its own line, as a
//!   profile's secret ([`deliver`]); renewed by the hub before it runs out
//!   ([`ensure_fresh`]): before every owner's test and agent's call, and
//!   every [`REFRESH_EVERY`] for the triggers a machine polls by itself
//!   ([`spawn_refresher`]). A refresh refused (`invalid_grant`) signs the
//!   profile out and takes the token back from the machine; one refused for
//!   its scopes alone (`invalid_scope`) asks for a new sign-in and keeps
//!   this one, which renews again once the scopes are allowed again.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::{Duration, Instant};

use pill_plugin::integration::{check_oauth_authorize_url, check_oauth_extra_params, whole_placeholder, AuthWay, IntegrationOauth, SecretKind, TokenEndpointAuthMethod, OAUTH_OWN_PARAMS};
use pill_proto::integrations_exec::{IntegrationOp, IntegrationResult, SecretMap};
use pill_proto::{Actor, CapabilityTier, Command, IntegrationProfileRow, MemberId, NodeId, Output, ProfileAuthState, Rejected};
use serde_json::{json, Value};
use sha2::Digest as _;

use super::oauth_broker::{self, Confidential};
use super::Entry;
use crate::remote_mcp::{percent_decode, scrub_text, GrantedScope, HttpRequest, KeptGrant, RemoteMcpTokenStore, RemoteMcpTokens, Transport};
use crate::remote_mcp_oauth::{callback_redirect, CallbackMode, FINISH_WITHIN, FLOW_TTL, MAX_FLOWS, PASTE_PORT};
use crate::way_in::WayIn;

/// Every CLI sign-in's flow id starts so: `_poll`, `_finish` and `_cancel`
/// send it here ([`owns`]).
pub const FLOW_PREFIX: &str = "opk_";
/// How long before an access token runs out the hub renews it.
pub const REFRESH_AHEAD_MS: i64 = 5 * 60 * 1000;
/// How often the hub looks over its CLI sign-ins for one to renew or hand
/// over again.
pub const REFRESH_EVERY: Duration = Duration::from_secs(60);
/// How long the machine is given to keep a new token.
const DELIVER_WITHIN: Duration = Duration::from_secs(20);
/// The longest an access token is taken to live, whatever a server says.
pub const EXPIRES_MOST_SECS: i64 = 24 * 60 * 60;
/// The longest the refresher waits after a sign-in's refresh failed, doubling
/// from [`REFRESH_EVERY`].
pub const BACKOFF_MOST: Duration = Duration::from_secs(60 * 60);
/// What a profile whose refresh was refused is told.
pub const SIGNED_OUT_REASON: &str = "Sign-in ended, sign in again";
/// The longest answer of a token endpoint read.
const TOKEN_ANSWER_MOST: usize = 64 * 1024;
/// Every unknown, another member's or finished flow, said one way.
const NO_FLOW: &str = "that sign-in is not waiting any more: start it again";

/// Whether a flow id is a CLI sign-in's.
pub fn owns(flow_id: &str) -> bool {
    flow_id.starts_with(FLOW_PREFIX)
}

/// Whether `entry`'s way for `provider` is signed in by the hub itself.
pub fn signs_in(entry: &Entry, provider: Option<&str>) -> bool {
    entry.manifest.way(provider).is_ok_and(|way| way.hub_pkce())
}

// ------------------------------------------------------------------ flows

/// One CLI sign-in waiting for the browser's return. Its `Debug` shows no
/// verifier, secret or code.
#[derive(Clone)]
struct CliFlow {
    member: MemberId,
    integration_id: String,
    profile_id: String,
    slug: String,
    node: NodeId,
    tier: CapabilityTier,
    state: String,
    /// None: a confidential client whose server takes no PKCE.
    verifier: Option<String>,
    /// Where the browser ends up: what its return is held to.
    redirect_uri: String,
    /// The redirect the vendor was sent, and trades the code against: the
    /// same, unless a broker sends the browser on ([`oauth_broker`]).
    vendor_redirect: String,
    /// How a brokered sign-in is renewed and revoked.
    confidential: Option<Confidential>,
    /// The authorization address's origin: an `iss` the return names must
    /// be it (RFC 9207).
    authorize_origin: String,
    token_url: String,
    client_id: String,
    client_secret: Option<String>,
    scopes: Vec<String>,
    /// Its way's own words, as they were when it started: what its return
    /// must hand over ([`oauth_broker::params_of`]).
    oauth: IntegrationOauth,
    /// The scopes as the token request names them, for a way whose server
    /// needs them there (`scope_in_token_request`): the grant is then held
    /// to them at every level.
    token_scope: Option<String>,
    token_env: String,
    lapses_at: Instant,
    staged: Option<String>,
    called_back: bool,
    /// Being finished until then at most ([`FINISH_WITHIN`] and a little):
    /// past it the flow is let go, whatever its task did.
    finishing_until: Option<Instant>,
    outcome: Option<(Result<(), String>, Instant)>,
}

impl std::fmt::Debug for CliFlow {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CliFlow")
            .field("integration_id", &self.integration_id)
            .field("profile_id", &self.profile_id)
            .field("tier", &self.tier)
            .field("redirect_uri", &self.redirect_uri)
            .field("client_id", &self.client_id)
            .field("client_secret", &self.client_secret.as_ref().map(|_| "<sealed>"))
            .field("scopes", &self.scopes)
            .field("staged", &self.staged.is_some())
            .finish_non_exhaustive()
    }
}

/// How a flow stands for its poll or finish.
enum Next {
    Pending,
    Expired,
    Finish(Box<CliFlow>, String),
    Ended(Result<(), String>),
}

/// The CLI sign-ins waiting, by flow id, beside the hosted servers' own
/// ([`crate::remote_mcp_oauth::RemoteMcpOauthRegistry`]): in memory alone,
/// bounded, never written. Also what the hub last handed each machine, by
/// sign-in key (a hash, never the token), and one lock per sign-in so two
/// refreshes never race a rotating refresh token.
#[derive(Default)]
pub struct CliFlows {
    flows: Mutex<HashMap<String, CliFlow>>,
    /// What each machine was last handed, by sign-in key and machine.
    delivered: Mutex<HashMap<(String, String), [u8; 32]>>,
    turns: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Sign-ins whose refresh failed: how often in a row, and when the
    /// refresher tries again ([`BACKOFF_MOST`]).
    backoff: Mutex<HashMap<String, (u32, Instant)>>,
    /// The discovery documents read ([`oauth_broker::discover`]), and when.
    discovered: Mutex<HashMap<String, (Instant, Value)>>,
}

impl std::fmt::Debug for CliFlows {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CliFlows").field("flows", &self.lock().len()).finish()
    }
}

impl CliFlows {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, CliFlow>> {
        self.flows.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn sweep(flows: &mut HashMap<String, CliFlow>, now: Instant) {
        flows.retain(|_, flow| match (&flow.outcome, flow.finishing_until) {
            (Some((_, until)), _) => now < *until,
            (None, Some(until)) => now < until + Duration::from_secs(60),
            (None, None) => now < flow.lapses_at + Duration::from_secs(60),
        });
    }

    fn add(&self, id: &str, flow: CliFlow) -> Result<(), Rejected> {
        let mut flows = self.lock();
        Self::sweep(&mut flows, Instant::now());
        if flows.len() >= MAX_FLOWS {
            return Err(Rejected::Failed { error: format!("{MAX_FLOWS} sign-ins are waiting already: finish or stop one, then retry") });
        }
        flows.insert(id.to_owned(), flow);
        Ok(())
    }

    /// Puts a browser's return beside the flow whose `state` it carries,
    /// once: compared in constant time with every flow's.
    pub fn stage_callback(&self, state: &str, query: &str) -> bool {
        if state.is_empty() || query.len() > crate::remote_mcp_oauth::CALLBACK_QUERY_MOST {
            return false;
        }
        let now = Instant::now();
        let mut flows = self.lock();
        Self::sweep(&mut flows, now);
        let mut found = None;
        for (id, flow) in flows.iter() {
            if same(flow.state.as_bytes(), state.as_bytes()) {
                found = Some(id.clone());
            }
        }
        let Some(flow) = found.and_then(|id| flows.get_mut(&id)) else { return false };
        if flow.called_back || flow.finishing_until.is_some() || flow.outcome.is_some() || now >= flow.lapses_at {
            return false;
        }
        flow.called_back = true;
        flow.staged = Some(query.to_owned());
        true
    }

    fn begin(&self, id: &str, member: &MemberId, returned: Option<String>) -> Result<Next, Rejected> {
        let now = Instant::now();
        let mut flows = self.lock();
        Self::sweep(&mut flows, now);
        let Some(flow) = flows.get_mut(id).filter(|flow| &flow.member == member) else { return Err(Rejected::invalid(NO_FLOW)) };
        if let Some((outcome, _)) = &flow.outcome {
            return Ok(Next::Ended(outcome.clone()));
        }
        if let Some(until) = flow.finishing_until {
            if now < until {
                return Ok(Next::Pending);
            }
            // A finish that never concluded (its task gone): let go.
            flows.remove(id);
            return Ok(Next::Expired);
        }
        if now >= flow.lapses_at {
            flows.remove(id);
            return Ok(Next::Expired);
        }
        let returned = match returned {
            Some(pasted) => checked_return(&pasted, &flow.redirect_uri, &flow.state).map_err(Rejected::invalid)?,
            None => match flow.staged.take() {
                Some(query) => format!("{}?{query}", flow.redirect_uri),
                None => return Ok(Next::Pending),
            },
        };
        flow.finishing_until = Some(now + FINISH_WITHIN + Duration::from_secs(5));
        Ok(Next::Finish(Box::new(flow.clone()), returned))
    }

    fn conclude(&self, id: &str, outcome: Result<(), String>) {
        if let Some(flow) = self.lock().get_mut(id) {
            flow.outcome = Some((outcome, Instant::now() + Duration::from_secs(60)));
            flow.finishing_until = None;
            flow.staged = None;
            flow.verifier = None;
            flow.client_secret = None;
        }
    }

    fn holds(&self, id: &str) -> bool {
        self.lock().get(id).is_some_and(|flow| flow.outcome.is_none())
    }

    /// Whether a sign-in of `profile` is being finished now: it says itself
    /// what becomes of the one before it.
    pub(crate) fn finishing(&self, profile: &str) -> bool {
        self.lock().values().any(|flow| flow.profile_id == profile && flow.finishing_until.is_some() && flow.outcome.is_none())
    }

    fn cancel(&self, id: &str, member: &MemberId) -> bool {
        let mut flows = self.lock();
        if flows.get(id).is_some_and(|flow| &flow.member == member) {
            flows.remove(id);
            return true;
        }
        false
    }

    fn turn(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut turns = self.turns.lock().unwrap_or_else(PoisonError::into_inner);
        if turns.len() > 1024 {
            turns.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        turns.entry(key.to_owned()).or_default().clone()
    }

    fn was_delivered(&self, key: &str, node: &NodeId, token: &str) -> bool {
        self.delivered.lock().unwrap_or_else(PoisonError::into_inner).get(&(key.to_owned(), node.as_str().to_owned())) == Some(&digest(token))
    }

    /// What `node` was handed under `key`, kept; or, with no node and no
    /// token, every machine's forgotten (a sign-in let go).
    fn mark_delivered(&self, key: &str, node: Option<&NodeId>, token: Option<&str>) {
        let mut delivered = self.delivered.lock().unwrap_or_else(PoisonError::into_inner);
        match (node, token) {
            (Some(node), Some(token)) => {
                delivered.insert((key.to_owned(), node.as_str().to_owned()), digest(token));
            }
            (Some(node), None) => {
                delivered.remove(&(key.to_owned(), node.as_str().to_owned()));
            }
            (None, _) => delivered.retain(|(kept, _), _| kept != key),
        }
    }

    /// The discovery document at `url`, where one was read within
    /// [`oauth_broker::DISCOVERY_FOR`].
    pub(super) fn discovered(&self, url: &str) -> Option<Value> {
        self.discovered.lock().unwrap_or_else(PoisonError::into_inner).get(url).filter(|(at, _)| at.elapsed() < oauth_broker::DISCOVERY_FOR).map(|(_, document)| document.clone())
    }

    /// Keeps a document read now; one still fresh keeps its own time.
    pub(super) fn keep_discovered(&self, url: &str, document: Value) {
        let mut kept = self.discovered.lock().unwrap_or_else(PoisonError::into_inner);
        if kept.get(url).is_none_or(|(at, _)| at.elapsed() >= oauth_broker::DISCOVERY_FOR) {
            kept.insert(url.to_owned(), (Instant::now(), document));
        }
    }

    /// Whether the refresher waits on `key` still (a refresh that failed).
    fn backing_off(&self, key: &str, now: Instant) -> bool {
        self.backoff.lock().unwrap_or_else(PoisonError::into_inner).get(key).is_some_and(|(_, next)| now < *next)
    }

    /// A refresh of `key` failed (`ok: false`) or worked: the next try put
    /// off, doubling from [`REFRESH_EVERY`] to [`BACKOFF_MOST`], or now.
    fn refreshed(&self, key: &str, ok: bool, now: Instant) {
        let mut backoff = self.backoff.lock().unwrap_or_else(PoisonError::into_inner);
        if ok {
            backoff.remove(key);
            return;
        }
        let failures = backoff.get(key).map_or(0, |(failures, _)| *failures).saturating_add(1);
        let wait = REFRESH_EVERY.saturating_mul(1u32 << failures.min(6)).min(BACKOFF_MOST);
        backoff.insert(key.to_owned(), (failures, now + wait));
    }

    /// How many flows wait: for tests.
    #[doc(hidden)]
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    /// Whether none waits: for tests.
    #[doc(hidden)]
    pub fn is_empty(&self) -> bool {
        self.lock().is_empty()
    }
}

fn digest(token: &str) -> [u8; 32] {
    sha2::Sha256::digest(token.as_bytes()).into()
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

fn random(bytes: usize) -> Result<String, Rejected> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|err| Rejected::Failed { error: format!("no random bytes: {err}") })?;
    Ok(crate::oauth::base64url(&buf))
}

/// `application/x-www-form-urlencoded`, every byte but the unreserved ones.
pub fn form(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// An address's origin (`https://host[:port]`), lower case; none for one
/// that is not `https://`.
fn origin_of(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://")?;
    let host = rest.split(['/', '?', '#']).next().filter(|host| !host.is_empty() && !host.contains('@'))?;
    Some(format!("https://{}", host.to_ascii_lowercase()))
}

// ------------------------------------------------------------ the address

/// The authorization address for one CLI sign-in: the `code` response type,
/// the member's client, the redirect, the scopes, the `state`, PKCE `S256`
/// (where there is a verifier: a confidential client's server may take none),
/// and the manifest's own `extra_params`. No `resource`.
///
/// Both were checked when the manifest was read (an address a discovery
/// document names never was), and are held to the same rules again here: an address with a query or a fragment
/// ([`check_oauth_authorize_url`]), or a parameter that is not plain or is
/// reserved for the sign-in itself ([`check_oauth_extra_params`]), stops
/// the sign-in, never dropped and never sent.
#[allow(clippy::too_many_arguments)]
pub fn authorize_url(authorize: &str, client_id: &str, redirect_uri: &str, scopes: &[String], joiner: &str, state: &str, verifier: Option<&str>, extra: &BTreeMap<String, String>) -> Result<String, String> {
    check_oauth_authorize_url("auth.oauth.authorize_url", authorize)?;
    if let Some(why) = check_oauth_extra_params("auth.oauth.extra_params", extra, OAUTH_OWN_PARAMS).into_iter().next() {
        return Err(why);
    }
    let mut pairs: Vec<(&str, String)> = vec![
        ("response_type", "code".into()),
        ("client_id", client_id.into()),
        ("redirect_uri", redirect_uri.into()),
        ("state", state.into()),
    ];
    if let Some(verifier) = verifier {
        pairs.push(("code_challenge", crate::oauth::base64url(&sha2::Sha256::digest(verifier.as_bytes()))));
        pairs.push(("code_challenge_method", "S256".into()));
    }
    if !scopes.is_empty() {
        pairs.push(("scope", scopes.join(joiner)));
    }
    pairs.extend(extra.iter().map(|(key, value)| (key.as_str(), value.clone())));
    let query = pairs.iter().map(|(key, value)| format!("{key}={}", form(value))).collect::<Vec<_>>().join("&");
    Ok(format!("{authorize}?{query}"))
}

/// A pasted (or staged) address as this flow's return
/// ([`crate::remote_mcp::canonicalize_pasted_return`]): its own redirect
/// address, its `state` (constant time), and a `code` or `error`.
pub fn checked_return(returned: &str, redirect_uri: &str, state: &str) -> Result<String, String> {
    const NO_CODE: &str = "that address carries no sign-in code: paste the whole address from the address bar";
    let returned = crate::remote_mcp::canonicalize_pasted_return(returned, redirect_uri, "that is not the address this sign-in sends you back to", NO_CODE)?;
    let query = returned.split_once('?').map(|(_, query)| query).unwrap_or_default();
    let said = crate::remote_mcp_oauth::state_of(query).unwrap_or_default();
    if !same(said.as_bytes(), state.as_bytes()) {
        return Err("that address is from another sign-in: paste the one this sign-in sent you to".into());
    }
    let has = |key: &str| query.split('&').any(|pair| pair.split_once('=').is_some_and(|(k, v)| percent_decode(k) == key && !v.is_empty()));
    if !has("code") && !has("error") {
        return Err(NO_CODE.into());
    }
    Ok(returned)
}

/// The code a return carries: its `state` again, no `error`, no parameter
/// twice, and an `iss` (RFC 9207) only of the authorization address's own
/// origin.
pub fn code_of(returned: &str, redirect_uri: &str, state: &str, authorize_origin: &str) -> Result<String, String> {
    let returned = checked_return(returned, redirect_uri, state)?;
    let query = returned.split_once('?').map(|(_, query)| query).unwrap_or_default();
    let mut params = BTreeMap::new();
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if params.insert(percent_decode(key), percent_decode(value)).is_some() {
            return Err("that address names a parameter twice".into());
        }
    }
    if let Some(iss) = params.get("iss") {
        if origin_of(iss).as_deref() != Some(authorize_origin) {
            return Err("that address is from another sign-in server (its iss differs)".into());
        }
    }
    if let Some(error) = params.get("error") {
        let code: String = error.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(64).collect();
        return Err(if code == "access_denied" { "you did not approve the sign-in".into() } else { format!("the sign-in server refused the sign-in: {code}") });
    }
    params.remove("code").filter(|code| !code.is_empty()).ok_or_else(|| "that address carries no sign-in code".into())
}

// ------------------------------------------------------------- the tokens

/// What a token endpoint gave. Its `Debug` shows no token.
#[derive(Clone, PartialEq, Eq)]
pub struct Granted {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: Option<i64>,
    /// The answer's `scope` alone, as it was written ([`scope_said`]).
    pub scope: GrantedScope,
}

impl std::fmt::Debug for Granted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Granted").field("refresh_token", &self.refresh_token.is_some()).field("expires_in", &self.expires_in).field("scope", &self.scope).finish_non_exhaustive()
    }
}

/// A token request to `token_url`: `fields`, the client's id, and its
/// secret in the form where it has one (`client_secret_post`). No
/// `resource`.
pub fn token_request(token_url: &str, client_id: &str, client_secret: Option<&str>, mut fields: Vec<(&'static str, String)>) -> Result<HttpRequest, String> {
    pill_plugin::integration::check_runtime_public_https("token_url", token_url)?;
    fields.push(("client_id", client_id.to_owned()));
    if let Some(secret) = client_secret.filter(|secret| !secret.is_empty()) {
        fields.push(("client_secret", secret.to_owned()));
    }
    let body = fields.iter().map(|(key, value)| format!("{key}={}", form(value))).collect::<Vec<_>>().join("&");
    Ok(HttpRequest { method: "POST", url: token_url.to_owned(), headers: vec![("content-type", "application/x-www-form-urlencoded".to_owned()), ("accept", "application/json".to_owned())], body: body.into_bytes() })
}

/// A token endpoint's answer read: an `error` (Zoho's comes with `200`)
/// refused by its code alone, never the text a server echoed back.
pub fn read_granted(status: u16, body: &[u8], what: &str) -> Result<Granted, String> {
    if body.len() > TOKEN_ANSWER_MOST {
        return Err(format!("the sign-in server's answer to the {what} is too long"));
    }
    let value: Value = serde_json::from_slice(body).map_err(|_| format!("the sign-in server answered the {what} with {status} and no JSON"))?;
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        let code: String = error.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(64).collect();
        return Err(format!("the sign-in server refused the {what}: {code}"));
    }
    if !(200..300).contains(&status) {
        return Err(format!("the sign-in server answered the {what} with {status}"));
    }
    let access_token = value.get("access_token").and_then(Value::as_str).filter(|token| !token.is_empty()).ok_or_else(|| format!("the sign-in server answered the {what} with no access token"))?;
    if let Some(kind) = value.get("token_type").and_then(Value::as_str) {
        if !kind.eq_ignore_ascii_case("bearer") {
            return Err("the sign-in server gave a token that is not a bearer token".into());
        }
    }
    // Seconds; Zoho's older answers give `expires_in` in milliseconds and
    // `expires_in_sec` beside it, which is preferred. Never past a day, so a
    // server answering in other units still renews.
    let secs = |key: &str| match value.get(key) {
        Some(Value::Number(n)) => n.as_i64(),
        Some(Value::String(text)) => text.parse().ok(),
        _ => None,
    };
    let expires_in = secs("expires_in_sec").or_else(|| secs("expires_in")).map(|secs| secs.min(EXPIRES_MOST_SECS));
    Ok(Granted {
        access_token: access_token.to_owned(),
        refresh_token: value.get("refresh_token").and_then(Value::as_str).filter(|token| !token.is_empty()).map(str::to_owned),
        expires_in: expires_in.filter(|secs| *secs > 0),
        scope: scope_said(value.get("scope")),
    })
}

/// A token answer's `scope`: left out (or `null`, which says no more, as
/// [`GrantedScope::of`] reads it), text, or something else, which says
/// nothing readable and is never taken as left out.
fn scope_said(answered: Option<&Value>) -> GrantedScope {
    match answered {
        None | Some(Value::Null) => GrantedScope::Unsaid,
        Some(Value::String(text)) => GrantedScope::Said(text.clone()),
        Some(_) => GrantedScope::Unreadable,
    }
}

/// Why a grant is not kept ([`breach`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Breach {
    /// The answer does not say, readably, what it granted.
    Unclear,
    /// More than reading, at Read-only.
    PastReading,
    /// More than was asked for, at another level.
    PastAsked,
}

/// Whether a grant is one to keep, for a sign-in at `tier` that asked for
/// `asked`. A `scope` that is there and is not text is refused always. One
/// left out (or `null`) grants what was asked for (RFC 6749 5.1), and a level past
/// Read-only is not held to its scopes, unless `strict`
/// (`scope_in_token_request`): then the answer must name a scope, and no
/// more than `asked`, at every level.
pub fn breach(granted: &GrantedScope, asked: &[String], tier: CapabilityTier, strict: bool) -> Option<Breach> {
    let said = match granted {
        GrantedScope::Unreadable => return Some(Breach::Unclear),
        GrantedScope::Unsaid => None,
        GrantedScope::Said(said) => Some(said.as_str()),
    };
    if strict && said.is_none_or(|said| said.split([' ', ',']).all(|scope| scope.trim().is_empty())) {
        return Some(Breach::Unclear);
    }
    let read_only = tier == CapabilityTier::ReadOnly;
    if (read_only || strict) && !granted_within(said, asked) {
        return Some(if read_only { Breach::PastReading } else { Breach::PastAsked });
    }
    None
}

/// Whether a granted scope (space or comma separated, where a server says
/// one) holds no more than was asked for: each granted scope one asked for,
/// whole, without case. A granted scope with no `/` of its own may name an
/// asked resource scope by its own last segment (`IMAP.AccessAsUser.All`
/// for `https://outlook.office.com/IMAP.AccessAsUser.All`), never an empty
/// one. `offline_access`, `openid`, `profile` and `email` grant no reach of
/// their own.
pub fn granted_within(granted: Option<&str>, asked: &[String]) -> bool {
    let Some(granted) = granted else { return true };
    let asked: Vec<String> = asked.iter().map(|scope| scope.to_ascii_lowercase()).collect();
    granted.split([' ', ',']).filter(|scope| !scope.is_empty()).all(|scope| {
        let lower = scope.to_ascii_lowercase();
        if matches!(lower.as_str(), "offline_access" | "openid" | "profile" | "email") || asked.contains(&lower) {
            return true;
        }
        !lower.contains('/') && asked.iter().any(|whole| whole.rsplit_once('/').is_some_and(|(_, last)| !last.is_empty() && last == lower))
    })
}

async fn post<T: Transport>(transport: &T, request: HttpRequest, what: &str, hidden: &[String]) -> Result<Granted, String> {
    let response = transport.send(request).await.map_err(|why| scrub_text(&format!("the sign-in server could not be reached for the {what}: {why}"), hidden))?;
    read_granted(response.status, &response.body, &oauth_broker::traced(what, &response)).map_err(|why| scrub_text(&why, hidden))
}

/// Trades a code for tokens, with its verifier (where it was sent a
/// challenge) and redirect, and the scopes where the server needs them named
/// again (`scope`).
#[allow(clippy::too_many_arguments)]
pub async fn exchange<T: Transport>(transport: &T, token_url: &str, client_id: &str, client_secret: Option<&str>, code: &str, verifier: Option<&str>, redirect_uri: &str, scope: Option<&str>) -> Result<Granted, String> {
    let mut fields = vec![("grant_type", "authorization_code".to_owned()), ("code", code.to_owned()), ("redirect_uri", redirect_uri.to_owned())];
    fields.extend(verifier.map(|verifier| ("code_verifier", verifier.to_owned())));
    fields.extend(scope.filter(|scope| !scope.is_empty()).map(|scope| ("scope", scope.to_owned())));
    let hidden: Vec<String> = [Some(code.to_owned()), client_secret.map(str::to_owned)].into_iter().flatten().collect();
    post(transport, token_request(token_url, client_id, client_secret, fields)?, "code", &hidden).await
}

/// Renews a sign-in with its refresh token, naming the scopes it was signed
/// in with where the server needs them named again (`scope`).
pub async fn refresh<T: Transport>(transport: &T, kept: &RemoteMcpTokens, scope: Option<&str>) -> Result<Granted, String> {
    let token = kept.refresh_token.clone().ok_or("the sign-in keeps no refresh token: sign in again")?;
    let mut fields = vec![("grant_type", "refresh_token".to_owned()), ("refresh_token", token)];
    fields.extend(scope.filter(|scope| !scope.is_empty()).map(|scope| ("scope", scope.to_owned())));
    post(transport, token_request(&kept.token_endpoint, &kept.client_id, kept.client_secret.as_deref(), fields)?, "refresh token", &kept.secrets()).await
}

// ------------------------------------------------------------ the redirect

/// The top-level names a vendor never takes a web redirect to: a tailnet's
/// or a LAN's own, reserved or test names (none is on the Public Suffix
/// List, which Google holds a Web client's redirect to).
pub const PRIVATE_TLDS: &[&str] = &["tail", "local", "internal", "lan", "home", "corp", "intranet", "private", "localdomain", "localhost", "test", "invalid", "example", "arpa"];

/// The loopback address a sign-in's browser comes back to when it is pasted
/// back: nothing answers there, and the address bar holds the code.
pub fn paste_redirect() -> String {
    format!("http://127.0.0.1:{PASTE_PORT}/")
}

/// Whether the hub's callback at `redirect` (an address [`callback_redirect`]
/// made) is one a vendor takes: on this machine (`http://` loopback), or
/// `https://` on a name whose top-level label is a public one, never a
/// single label nor one of [`PRIVATE_TLDS`].
pub fn public_callback(redirect: &str) -> bool {
    if redirect.starts_with("http://") {
        return true;
    }
    let Some(rest) = redirect.strip_prefix("https://") else { return false };
    let host = rest.split(['/', ':']).next().unwrap_or_default().to_ascii_lowercase();
    let labels: Vec<&str> = host.split('.').filter(|label| !label.is_empty()).collect();
    labels.len() >= 2 && labels.last().is_some_and(|tld| !PRIVATE_TLDS.contains(tld))
}

/// Where a CLI sign-in's browser comes back, and how ([`CallbackMode`]): the
/// way's pin (`auth.oauth.redirect`), and the origin the screen is open on
/// where it gave one. The very address sent to the vendor, which the sheet
/// shows alone ([`paste_redirect`] or the hub's own callback).
pub fn redirect_for(pin: pill_plugin::integration::OauthRedirect, origin: Option<&str>) -> Result<(CallbackMode, String), String> {
    if pin == pill_plugin::integration::OauthRedirect::Loopback {
        return Ok((CallbackMode::Paste, paste_redirect()));
    }
    // An origin the hub's callback cannot sit on, or one no vendor takes,
    // falls back to the loopback address pasted back: never a refusal.
    match origin.map(callback_redirect) {
        Some(Ok(redirect)) if public_callback(&redirect) => Ok((CallbackMode::Hub, redirect)),
        _ => Ok((CallbackMode::Paste, paste_redirect())),
    }
}

// ------------------------------------------------------------- commands

fn texts(args: &Value, key: &str) -> Result<BTreeMap<String, String>, Rejected> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(BTreeMap::new()),
        Some(Value::Object(map)) => map
            .iter()
            .map(|(name, value)| match value {
                Value::String(text) if text.len() <= 8 * 1024 => Ok((name.clone(), text.clone())),
                _ => Err(Rejected::invalid(format!("each of `{key}` is text"))),
            })
            .collect(),
        Some(_) => Err(Rejected::invalid(format!("`{key}` is an object of text values"))),
    }
}

/// The member's own value for a `{name}` the manifest names whole, else
/// the text as written.
fn filled(text: &str, values: &BTreeMap<String, String>) -> Option<String> {
    match whole_placeholder(text) {
        Some(name) => values.get(&name).map(|value| value.trim().to_owned()).filter(|value| !value.is_empty()),
        None => Some(text.to_owned()),
    }
}

/// The client's id for a profile's `values`: written out, or its field's. A
/// select's is one of its own options ([`AuthWay::check_select_value`]).
fn client_id_of(way: &AuthWay<'_>, values: &BTreeMap<String, String>) -> Result<String, String> {
    let written = way.oauth.and_then(|oauth| oauth.client_id.as_deref()).unwrap_or_default();
    let id = filled(written, values).filter(|id| !id.is_empty()).ok_or("enter the OAuth client ID first")?;
    if let Some(input) = whole_placeholder(written) {
        way.check_select_value(&input, &id)?;
    }
    Ok(id)
}

/// `integration.remote_mcp_oauth_start` on a profile of a CLI integration
/// whose way the hub signs in ([`signs_in`]).
pub(crate) async fn start(way: &WayIn, member: &MemberId, args: &Value) -> Result<Output, Rejected> {
    let target = super::target_of(way, args, true).await?;
    let (entry, row) = (target.entry, target.row.ok_or_else(|| Rejected::invalid("name the `profile_id` to sign in"))?);
    let provider = row.provider.clone().or(super::opt_text(args, "provider")?);
    let auth_way: AuthWay<'_> = entry.manifest.way(provider.as_deref()).map_err(Rejected::invalid)?;
    if !auth_way.hub_pkce() {
        return Err(Rejected::invalid(format!("{} does not sign in through Pill here", entry.name())));
    }
    let oauth = auth_way.oauth.ok_or_else(|| Rejected::invalid("auth.oauth is missing"))?;
    let token_env = oauth.token_env.clone().ok_or_else(|| Rejected::invalid("auth.oauth.token_env is missing"))?;
    // As a hosted server's: a profile's own level is held down to what is
    // offered now; one asked outright, or below them all, is refused here.
    let offered = entry.offered_tiers();
    let tier = crate::remote_mcp_oauth::sign_in_tier(args.get("tier"), Some(row.capability_tier), &offered)?;
    if !offered.contains(&tier) {
        return Err(Rejected::invalid(format!("{} offers no {} level", entry.name(), tier.as_str())));
    }
    let given = texts(args, "fields")?;
    let fields = if given.is_empty() { row.fields.clone() } else { given };
    let values = entry.manifest.profile_values(provider.as_deref(), &fields).map_err(Rejected::invalid)?;
    let secrets = texts(args, "secrets")?;
    for name in secrets.keys() {
        if !auth_way.secrets.iter().any(|secret| &secret.name == name && secret.kind == SecretKind::Text) {
            return Err(Rejected::invalid(format!("{name:?} is not a secret {} signs in with", entry.name())));
        }
    }
    let hidden: Vec<String> = secrets.values().filter(|value| !value.is_empty()).cloned().collect();
    let failed = |why: String| Rejected::invalid(scrub_text(&why, &hidden));
    let own_client = match &oauth.broker_url {
        Some(_) => None,
        None => Some(client_id_of(&auth_way, &values).map_err(Rejected::invalid)?),
    };
    let urls = entry.manifest.oauth_urls(provider.as_deref(), &fields).map_err(failed)?;
    // The vendor's own discovery document, where the way names one, over the
    // addresses its manifest writes out.
    let endpoints = match urls.get("discovery_url") {
        Some(url) => Some(oauth_broker::discover(way, &entry.manifest, url).await.map_err(|error| Rejected::Failed { error })?),
        None => None,
    };
    let authorize = endpoints.as_ref().map(|found| found.authorize.clone()).or_else(|| urls.get("authorize_url").cloned()).ok_or_else(|| Rejected::invalid("auth.oauth.authorize_url is missing"))?;
    let token_url = endpoints.as_ref().map(|found| found.token.clone()).or_else(|| urls.get("token_url").cloned()).ok_or_else(|| Rejected::invalid("auth.oauth.token_url is missing"))?;
    // An `iss` the return names (RFC 9207) is the server's issuer: said in
    // its discovery document, else its authorization address's own.
    let authorize_origin = origin_of(endpoints.as_ref().map_or(&authorize, |found| &found.issuer)).ok_or_else(|| Rejected::invalid("auth.oauth.authorize_url is not https://"))?;
    let origin = super::opt_text(args, "callback_origin")?;
    let begun = match own_client {
        None => oauth_broker::begin(way, &entry.id, &auth_way, endpoints.as_ref(), &values, origin.as_deref(), random(32)?).await.map_err(|error| Rejected::Failed { error })?,
        Some(client_id) => {
            // The client's secret: as sent now, else the one kept with this
            // very client's sign-in at this very token endpoint (signing in
            // again).
            let key = crate::remote_mcp::token_key(&entry.id, Some(row.id.as_str()));
            let mut client_secret = oauth.client_secret.as_deref().and_then(whole_placeholder).and_then(|name| secrets.get(&name).cloned()).filter(|secret| !secret.is_empty());
            if client_secret.is_none() && oauth.client_secret.is_some() {
                if let Some((kept, _)) = RemoteMcpTokenStore::new(way.keys.clone()).load(&key) {
                    if kept.client_id == client_id && kept.token_endpoint == token_url {
                        client_secret = kept.client_secret.clone();
                    }
                }
            }
            let secret_required = oauth.client_secret.as_deref().and_then(whole_placeholder).and_then(|name| auth_way.secrets.iter().find(|secret| secret.name == name)).is_some_and(|secret| secret.required);
            if secret_required && client_secret.is_none() {
                return Err(Rejected::invalid("enter the OAuth client secret"));
            }
            let (mode, redirect) = redirect_for(oauth.redirect.unwrap_or_default(), origin.as_deref()).map_err(Rejected::invalid)?;
            oauth_broker::Start { client_id, client_secret, state: random(32)?, vendor_redirect: redirect.clone(), returns_to: redirect, mode, kept: None }
        }
    };
    let oauth_broker::Start { client_id, client_secret, state, vendor_redirect, returns_to: redirect_uri, mode, kept: confidential } = begun;
    let scopes = oauth.scopes.for_tier(super::plugin_tier(tier));
    if oauth.scope_in_token_request && scopes.iter().all(|scope| scope.trim().is_empty()) {
        return Err(Rejected::invalid(format!("auth.oauth.scopes names none at {}", tier.as_str())));
    }
    let token_scope = oauth.scope_in_token_request.then(|| scopes.join(oauth.scope_joiner()));
    let verifier = if oauth.pkce() { Some(random(32)?) } else { None };
    let url = authorize_url(&authorize, &client_id, &vendor_redirect, &scopes, oauth.scope_joiner(), &state, verifier.as_deref(), &oauth.extra_params).map_err(Rejected::invalid)?;
    let flow_id = format!("{FLOW_PREFIX}{}", random(18)?);
    let flow = CliFlow {
        member: member.clone(),
        integration_id: entry.id.clone(),
        profile_id: row.id.as_str().to_owned(),
        slug: row.slug.clone(),
        node: target.node,
        tier,
        state,
        verifier,
        redirect_uri: redirect_uri.clone(),
        vendor_redirect,
        confidential,
        authorize_origin,
        token_url,
        client_id,
        client_secret,
        scopes,
        oauth: oauth.clone(),
        token_scope,
        token_env,
        lapses_at: Instant::now() + FLOW_TTL,
        staged: None,
        called_back: false,
        finishing_until: None,
        outcome: None,
    };
    way.remote_mcp_oauth.cli.add(&flow_id, flow)?;
    Ok(Output::IntegrationRemoteMcpOauthStarted { flow_id, authorize_url: url, redirect_uri, callback_mode: mode.as_str().to_owned(), expires_in_secs: FLOW_TTL.as_secs() })
}

/// `_poll` and `_finish` of a CLI sign-in.
pub(crate) async fn settle(way: &WayIn, member: &MemberId, id: &str, returned: Option<String>) -> Result<Output, Rejected> {
    let said = |state: &str, flow: Option<&CliFlow>| Output::IntegrationRemoteMcpOauth { flow_id: id.to_owned(), state: state.to_owned(), tool_count: None, profile: flow.map(|f| f.profile_id.clone()), integration: flow.map(|f| f.integration_id.clone()) };
    let flows = &way.remote_mcp_oauth.cli;
    let (flow, returned) = match flows.begin(id, member, returned)? {
        Next::Pending => return Ok(said("pending", None)),
        Next::Expired => return Ok(said("expired", None)),
        Next::Ended(Ok(())) => return Ok(said("done", None)),
        Next::Ended(Err(why)) => return Err(Rejected::invalid(why)),
        Next::Finish(flow, returned) => (flow, returned),
    };
    // Its own task: a line that drops never cuts it between the trade, the
    // sign-in kept and the machine handed its token.
    let outcome = match way.me.get().and_then(Weak::upgrade) {
        Some(me) => {
            let (key, flow2) = (id.to_owned(), flow.clone());
            match tokio::spawn(async move {
                let outcome = finish(&me, &key, &flow2, &returned).await;
                me.remote_mcp_oauth.cli.conclude(&key, outcome.clone());
                outcome
            })
            .await
            {
                Ok(outcome) => outcome,
                Err(_) => Err("the sign-in's finish stopped: start it again".into()),
            }
        }
        None => {
            let outcome = finish(way, id, &flow, &returned).await;
            flows.conclude(id, outcome.clone());
            outcome
        }
    };
    match outcome {
        Ok(()) => Ok(said("done", Some(flow.as_ref()))),
        Err(why) => Err(Rejected::invalid(why)),
    }
}

/// `_cancel` of a CLI sign-in.
pub(crate) fn cancel(way: &WayIn, member: &MemberId, id: &str) -> Output {
    Output::IntegrationRemoteMcpOauthCancelled { cancelled: way.remote_mcp_oauth.cli.cancel(id, member), flow_id: id.to_owned() }
}

async fn finish(way: &WayIn, id: &str, flow: &CliFlow, returned: &str) -> Result<(), String> {
    let mut hidden: Vec<String> = flow.client_secret.iter().cloned().collect();
    let code = code_of(returned, &flow.redirect_uri, &flow.state, &flow.authorize_origin)?;
    hidden.push(code.clone());
    // Before the code is traded: a return that names no company keeps
    // nothing.
    let params = oauth_broker::params_of(returned, &flow.oauth)?;
    let confidential = flow.confidential.clone().or_else(|| (!params.is_empty()).then(Confidential::default)).map(|kept| Confidential { params, ..kept });
    let trade = async {
        match confidential.as_ref().and_then(|kept| kept.broker.as_deref().map(|broker| (broker, &kept.env))) {
            Some((broker, env)) => oauth_broker::trade(way, broker, env, &code, &flow.vendor_redirect).await.map_err(|why| scrub_text(&why, &hidden)),
            None => {
                let transport = way.remote_mcp_oauth.transport(&way.trusted)?;
                exchange(&transport, &flow.token_url, &flow.client_id, flow.client_secret.as_deref(), &code, flow.verifier.as_deref(), &flow.vendor_redirect, flow.token_scope.as_deref()).await
            }
        }
    };
    let granted = tokio::time::timeout(FINISH_WITHIN, trade)
        .await
        .map_err(|_| format!("the sign-in did not finish within {} s: start it again", FINISH_WITHIN.as_secs()))?
        .map_err(|why| wrong_region(returned, &flow.token_url, why))?;
    hidden.extend([Some(granted.access_token.clone()), granted.refresh_token.clone()].into_iter().flatten());
    let kept = RemoteMcpTokens {
        access_token: granted.access_token.clone(),
        refresh_token: granted.refresh_token.clone(),
        expires_at_ms: granted.expires_in.map(|secs| way.clock.now().saturating_add(secs.saturating_mul(1000))),
        token_type: "Bearer".into(),
        granted_scope: KeptGrant::default(),
        signed_in_scopes: flow.scopes.clone(),
        issuer: flow.authorize_origin.clone(),
        token_endpoint: flow.token_url.clone(),
        client_id: flow.client_id.clone(),
        client_secret: flow.client_secret.clone(),
        auth_method: if flow.client_secret.is_some() { TokenEndpointAuthMethod::ClientSecretPost } else { TokenEndpointAuthMethod::None },
        resource: String::new(),
        token_audiences: Vec::new(),
        registered_redirect: None,
        registered_scopes: Vec::new(),
        bundle_resources: Vec::new(),
        confidential,
    };
    // From here the vendor has granted something: whatever of it, or of the
    // sign-in before it, is not kept in the end is revoked there.
    let key = crate::remote_mcp::token_key(&flow.integration_id, Some(&flow.profile_id));
    let store = RemoteMcpTokenStore::new(way.keys.clone());
    let mut before = store.load(&key).map(|(tokens, _)| tokens);
    let ended = keep(way, id, flow, &key, &kept, &granted.scope, &mut before).await;
    let mut gone = Vec::new();
    let outcome = match ended {
        Ended::Kept(outcome) => {
            // Never one to the company just signed in to: the vendor does
            // not say that revoking it leaves the new one be.
            gone.extend(before.filter(|before| !oauth_broker::same_company(before, &kept)));
            outcome
        }
        Ended::Not { why, granted, earlier } => {
            gone.extend(before.filter(|_| earlier && !store.holds(&key)));
            gone.extend(granted.then_some(kept));
            Err(why)
        }
    };
    oauth_broker::spawn_revokes(way, gone);
    outcome.map_err(|why| scrub_text(&why, &hidden))
}

/// How a grant just traded for ended ([`keep`]).
enum Ended {
    /// Kept, and what became of handing it to its machine (tried again at
    /// the next use).
    Kept(Result<(), String>),
    /// Not kept, or let go again: why, and which of the two sign-ins are
    /// this one's to revoke, the one `granted` and the `earlier` one. A
    /// profile's removal revokes what it found kept itself.
    Not { why: String, granted: bool, earlier: bool },
}

impl Ended {
    /// Not kept, with nobody else to revoke either.
    fn not(why: impl Into<String>) -> Ended {
        Ended::Not { why: why.into(), granted: true, earlier: true }
    }
}

/// Keeps a grant as its profile's sign-in and hands its machine the token:
/// the profile's level first, then the sign-in kept, then the machine given
/// its token. `before`: the sign-in it takes the place of, as last kept.
async fn keep(way: &WayIn, id: &str, flow: &CliFlow, key: &str, kept: &RemoteMcpTokens, scope: &GrantedScope, before: &mut Option<RemoteMcpTokens>) -> Ended {
    if kept.refresh_token.is_none() {
        return Ended::not("the sign-in server gave no refresh token, so Pill could not keep you signed in: sign in again and approve offline access");
    }
    if let Some(breach) = breach(scope, &flow.scopes, flow.tier, flow.token_scope.is_some()) {
        return Ended::not(match breach {
            Breach::Unclear => "the sign-in server did not say what it granted: that sign-in is not kept. Sign in again",
            Breach::PastReading => "the sign-in server granted more than reading: a Read-only sign-in is not kept. Remove the access granted to the app at your account's provider, then sign in again",
            Breach::PastAsked => "the sign-in server granted more than was asked for: that sign-in is not kept. Remove the access granted to the app at your account's provider, then sign in again",
        });
    }
    let flows = &way.remote_mcp_oauth.cli;
    if !flows.holds(id) {
        return Ended::not(STOPPED);
    }
    let wanted = flow.profile_id.clone();
    let row = match way.record.read(move |store| store.find::<IntegrationProfileRow>(wanted.as_str())).await {
        Ok(Some(row)) => row,
        Ok(None) => return Ended::Not { why: REMOVED.into(), granted: true, earlier: false },
        Err(err) => return Ended::not(err.to_string()),
    };
    if row.capability_tier != flow.tier {
        let update = json!({ "profile": row.id.as_str(), "capability_tier": flow.tier.as_str() });
        let sent: crate::remote_mcp_oauth::Step<'_> = Box::pin(way.send_now(Actor::Member { member: flow.member.clone() }, None, "integration.profile_update", update, Vec::new()));
        if let Err(why) = sent.await {
            return Ended::not(format!("the profile's level could not be changed: {why}"));
        }
    }
    // One at a time with a refresh or a sign-out of the same sign-in: a
    // refresh refused meanwhile never lets this new one go.
    let turn = flows.turn(key);
    let _held = turn.lock().await;
    let store = RemoteMcpTokenStore::new(way.keys.clone());
    // Renewed since it was read: the one kept now is the one replaced.
    let replaced = match store.load(key) {
        Some((now, _)) => {
            *before = Some(now);
            true
        }
        None => false,
    };
    let version = match store.save(key, kept, way.clock.now()) {
        Ok(version) => version,
        Err(why) => return Ended::not(why),
    };
    // Stopped, its profile removed or its level lowered while it was kept:
    // let go again, before its machine is given anything.
    if let Some(undone) = undone(way, id, flow).await {
        return let_go(way, flow, key, version, undone, replaced, before.is_some()).await;
    }
    flows.refreshed(key, true, Instant::now());
    if let Err(why) = deliver(way, &flow.integration_id, &flow.slug, &flow.node, &flow.token_env, kept).await {
        return Ended::Kept(Err(why));
    }
    flows.mark_delivered(key, Some(&flow.node), Some(&kept.access_token));
    // Or while the machine was given it.
    if let Some(undone) = undone(way, id, flow).await {
        return let_go(way, flow, key, version, undone, replaced, true).await;
    }
    // A new profile (unchecked) whose way in has a test of its own is said
    // to be signed in only once that test passes on its machine (the
    // sheet's `profileTest` right after this), never on the token alone.
    if signed_in_on_token(&way.custom_plugins.for_owner(), &flow.integration_id, row.provider.as_deref(), row.health_last_ok_at.is_none()) {
        let checked = Command::HubIntegrationProfileChecked(pill_proto::IntegrationProfileChecked::found(row.id.clone(), ProfileAuthState::Ok, None));
        if let Err(err) = way.record.hub(way.command_id("oauth-pkce-signed-in", row.id.as_str()), checked).await {
            eprintln!("pill-hub: profile {}'s sign-in could not be marked: {err}", row.id);
        }
    }
    Ended::Kept(Ok(()))
}

/// What a sign-in stopped, or whose profile was removed, while it finished
/// is told.
const STOPPED: &str = "that sign-in was stopped";
const REMOVED: &str = "that profile was removed while it signed in";

/// Why a sign-in just kept must be let go again: what is said of it, and
/// what its profile is told (none: it has no profile left).
struct Undone {
    said: &'static str,
    told: Option<&'static str>,
}

/// Whether a flow was called off, or its profile removed or its level
/// lowered, since it was last looked at. A record that does not read lets
/// it go too, as a hosted server's sign-in is.
async fn undone(way: &WayIn, id: &str, flow: &CliFlow) -> Option<Undone> {
    let wanted = flow.profile_id.clone();
    match way.record.read(move |store| store.find::<IntegrationProfileRow>(wanted.as_str())).await.ok().flatten() {
        None => Some(Undone { said: REMOVED, told: None }),
        Some(row) if row.capability_tier < flow.tier => Some(Undone { said: "the profile's level was lowered while it signed in: sign in again", told: Some(crate::remote_mcp_oauth::NARROWED_REASON) }),
        Some(_) if !way.remote_mcp_oauth.cli.holds(id) => Some(Undone { said: STOPPED, told: Some("Signed out") }),
        Some(_) => None,
    }
}

/// Lets a sign-in just kept go again (under its `turn`): only that very one
/// (`version`), what its machine holds of it or the one before it
/// (`handed`) taken back, its profile told. `replaced`: it was kept over an
/// earlier one.
async fn let_go(way: &WayIn, flow: &CliFlow, key: &str, version: u64, undone: Undone, replaced: bool, handed: bool) -> Ended {
    let dropped = RemoteMcpTokenStore::new(way.keys.clone()).remove_if(key, version);
    if let Err(err) = &dropped {
        eprintln!("pill-hub: profile {}'s sign-in could not be let go: {err}", flow.profile_id);
    }
    way.remote_mcp_oauth.cli.mark_delivered(key, None, None);
    if handed {
        take_back(way, &flow.integration_id, &flow.slug, &flow.node, &flow.oauth.handed_envs()).await;
    }
    if let (Some(reason), Ok(profile)) = (undone.told, flow.profile_id.parse()) {
        crate::remote_mcp_oauth::mark_signed_out(way, &profile, reason).await;
    }
    // Removed: the removal revoked what it found, this sign-in where it was
    // kept by then (gone before it could be let go here), else the earlier.
    let removed = undone.told.is_none();
    Ended::Not { why: undone.said.into(), granted: !removed || dropped != Ok(false), earlier: !removed || replaced }
}

/// Whether a CLI sign-in the hub finished marks its profile signed in on
/// the token alone: yes for a profile a check has found good before (it
/// was signed in, and its own checks go on), and for a way in with no test
/// of its own; one no check ever found good (`never_good`: a new profile,
/// or one that went from unchecked to signed out without ever passing)
/// whose way in has a test waits for it to pass
/// (`itm_01MA7KBN3MNKNZXSTJW38FBPSA`, Review 2 minor 2).
pub(crate) fn signed_in_on_token(catalog: &super::Catalog, integration: &str, provider: Option<&str>, never_good: bool) -> bool {
    if !never_good {
        return true;
    }
    let Some(entry) = catalog.get(integration) else { return true };
    !entry.manifest.way(provider).is_ok_and(|way| !way.test_args.is_empty() || way.test_mcp_tool.is_some())
}

/// A code refused by a Zoho data center the account is not in: the return
/// names the account's own (`location=eu`), and the token address another.
/// Said plainly; the return's `accounts-server` is never taken as a host.
pub fn wrong_region(returned: &str, token_url: &str, why: String) -> String {
    let query = returned.split_once('?').map(|(_, query)| query).unwrap_or_default();
    let location = query.split('&').find_map(|pair| pair.split_once('=').filter(|(key, _)| *key == "location").map(|(_, value)| percent_decode(value).to_ascii_lowercase()));
    let Some(location) = location.filter(|location| !location.is_empty() && location.bytes().all(|b| b.is_ascii_alphanumeric())) else { return why };
    let token_host = token_url.strip_prefix("https://").and_then(|rest| rest.split('/').next()).unwrap_or_default().to_ascii_lowercase();
    // Zoho's data centers by the `location` its return names.
    let domain = match location.as_str() {
        "us" | "com" => "zoho.com",
        "eu" => "zoho.eu",
        "in" => "zoho.in",
        "au" => "zoho.com.au",
        "ca" => "zohocloud.ca",
        "sa" => "zoho.sa",
        "jp" => "zoho.jp",
        "ae" => "zoho.ae",
        "uk" => "zoho.uk",
        _ => return why,
    };
    if token_host.ends_with(domain) {
        return why;
    }
    format!("your account is in Zoho's {} data center ({domain}), not the one this profile names: pick that data center, then sign in again", location.to_ascii_uppercase())
}

/// Hands the machine that keeps a profile its access token, in `token_env`,
/// as one of the profile's secrets, and what its return handed over (a
/// company's id) beside it, so the two are always of one sign-in: never
/// logged, never in an error.
async fn deliver(way: &WayIn, integration: &str, slug: &str, node: &NodeId, token_env: &str, kept: &RemoteMcpTokens) -> Result<(), String> {
    let files = way.files().ok_or("the hub is still starting: retry")?;
    let mut handed: BTreeMap<String, String> = kept.confidential.as_ref().map(|kept| kept.params.clone()).unwrap_or_default();
    handed.insert(token_env.to_owned(), kept.access_token.clone());
    let op = IntegrationOp::ProfileSecretSet { integration_id: integration.to_owned(), profile: slug.to_owned(), secrets: SecretMap(handed) };
    match files.integration(node, op, DELIVER_WITHIN).await {
        Ok(IntegrationResult::SecretsSaved { .. }) => Ok(()),
        Ok(IntegrationResult::Refused { reason }) => Err(format!("the machine did not keep the sign-in: {reason}")),
        Ok(_) => Err("the machine answered something else".into()),
        Err(why) => Err(format!("the machine could not be given the sign-in: {why}")),
    }
}

/// Takes what a sign-in let go handed the machine back from it (`envs`: its
/// access token's variable, and its return's): whether the machine said it is
/// gone.
async fn take_back(way: &WayIn, integration: &str, slug: &str, node: &NodeId, envs: &[String]) -> bool {
    let Some(files) = way.files() else { return false };
    let op = IntegrationOp::ProfileSecretClear { integration_id: integration.to_owned(), profile: slug.to_owned(), keys: envs.to_vec() };
    matches!(files.integration(node, op, DELIVER_WITHIN).await, Ok(IntegrationResult::SecretsCleared { .. }))
}

/// A refresh refusal that means the sign-in is gone for good: a revoked or
/// spent refresh token (`invalid_grant`; Zoho's `invalid_code`), or a client
/// the server no longer takes.
///
/// A `brokered` one ends on `invalid_grant` alone: a client refused is the
/// broker's own trouble, which passes, and never a member's sign-in ended.
fn signed_out_by(why: &str, brokered: bool) -> bool {
    if brokered {
        return why.ends_with(": invalid_grant");
    }
    ["invalid_grant", "invalid_code", "invalid_client", "unauthorized_client"].iter().any(|code| why.ends_with(code))
}

/// A refresh refused for the scopes it was signed in with
/// (`invalid_scope`): an admin took one from the client's allowed list after
/// the sign-in. Renewing fails until they are allowed again or the member
/// signs in again, but the refresh token itself was not refused, so the
/// sign-in is kept ([`needs_sign_in`]).
///
/// Never a `brokered` one's: its client, and what that may ask for, is the
/// broker's own trouble ([`signed_out_by`]).
fn scope_refused(why: &str, brokered: bool) -> bool {
    !brokered && why.ends_with(": invalid_scope")
}

/// The profile's access token, renewed where it runs out within
/// [`REFRESH_AHEAD_MS`] and handed to `node` where it has not been yet: for
/// a profile of a way the hub signs in alone ([`signs_in`]), else nothing.
/// A profile with no sign-in kept is refused, and its machine's token taken
/// back again (one it held when it was let go while the machine was away);
/// a refresh refused signs it out, or, refused for its scopes alone, says it
/// needs a new sign-in and keeps this one.
pub(crate) async fn ensure_fresh(way: &WayIn, entry: &Entry, row: &IntegrationProfileRow, node: &NodeId) -> Result<(), String> {
    let Ok(auth_way) = entry.manifest.way(row.provider.as_deref()) else { return Ok(()) };
    if !auth_way.hub_pkce() {
        return Ok(());
    }
    let Some((oauth, token_env)) = auth_way.oauth.and_then(|oauth| Some((oauth, oauth.token_env.clone()?))) else { return Ok(()) };
    let envs = oauth.handed_envs();
    let named_again = oauth.scope_in_token_request.then(|| oauth.scope_joiner().to_owned());
    let key = crate::remote_mcp::token_key(&entry.id, Some(row.id.as_str()));
    let flows = &way.remote_mcp_oauth.cli;
    let turn = flows.turn(&key);
    let _held = turn.lock().await;
    let store = RemoteMcpTokenStore::new(way.keys.clone());
    // A hosted MCP server's sign-in kept under this key (its `resource` is
    // the server's), whether kept before the integration ran as a program
    // or landed meanwhile: never handed to the program, which needs a
    // sign-in of its own; refused, and left kept as it is.
    let program_only = |tokens: RemoteMcpTokens| {
        if tokens.resource.is_empty() {
            Ok(tokens)
        } else {
            Err(format!("{} needs you to sign in again in Settings, Integrations", entry.name()))
        }
    };
    let Some((kept, version)) = store.load(&key) else {
        take_back(way, &entry.id, &row.slug, node, &envs).await;
        return Err(format!("{} is not signed in: sign in in Settings, Integrations", entry.name()));
    };
    let mut kept = program_only(kept)?;
    // Signed in to one of the vendor's environments, and the profile names
    // another now: its token is never sent there.
    if oauth.broker_url.is_some() {
        let values = entry.manifest.profile_values(row.provider.as_deref(), &row.fields)?;
        let env = oauth_broker::env_of(&auth_way, &values)?;
        if kept.confidential.as_ref().is_none_or(|kept| kept.env != env) {
            return Err(format!("{} needs you to sign in again in Settings, Integrations", entry.name()));
        }
    }
    let now = way.clock.now();
    if kept.expires_at_ms.is_some_and(|at| at <= now.saturating_add(REFRESH_AHEAD_MS)) {
        let broker = kept.confidential.as_ref().and_then(|with| with.broker.as_deref().map(|broker| (broker, &with.env)));
        // What it was signed in with, never the profile's level now: a
        // renewal asks for no more than was approved.
        let scope = named_again.as_deref().map(|joiner| kept.signed_in_scopes.join(joiner));
        let renewed = match broker {
            Some((broker, env)) => oauth_broker::renew(way, broker, env, &kept).await.map_err(|why| scrub_text(&why, &kept.secrets())),
            None => refresh(&way.remote_mcp_oauth.transport(&way.trusted)?, &kept, scope.as_deref()).await,
        };
        // Only the provider's own answer counts toward waiting longer: a
        // machine away below never holds the next renewal back.
        flows.refreshed(&key, renewed.is_ok(), Instant::now());
        match renewed {
            Ok(granted) => {
                if let Some(breach) = breach(&granted.scope, &kept.signed_in_scopes, row.capability_tier, named_again.is_some()) {
                    let why = match breach {
                        Breach::Unclear => "the renewed sign-in does not say what it reaches",
                        Breach::PastReading => "the renewed sign-in reaches past reading",
                        Breach::PastAsked => "the renewed sign-in reaches past what was asked for",
                    };
                    return Err(sign_out(way, entry, row, node, (&store, &key, version), &envs, why).await);
                }
                kept.access_token = granted.access_token;
                kept.refresh_token = granted.refresh_token.or(kept.refresh_token.take());
                kept.expires_at_ms = granted.expires_in.map(|secs| now.saturating_add(secs.saturating_mul(1000)));
                if store.save_if(&key, &kept, version, now)?.is_none() {
                    // A program's sign-in kept meanwhile is the one handed
                    // over; a hosted MCP server's kept meanwhile is refused
                    // as above (never handed over, never let go), and one
                    // let go meanwhile (a lowered level, a removal) never is.
                    match store.load(&key) {
                        Some((newer, _)) => kept = program_only(newer)?,
                        None => {
                            // Renewed as it was let go: what was let go is
                            // the token before this one.
                            if kept.confidential.is_some() {
                                oauth_broker::spawn_revokes(way, vec![kept]);
                            }
                            return Err(format!("{} was signed out meanwhile: sign in again in Settings, Integrations", entry.name()));
                        }
                    }
                }
            }
            Err(why) if signed_out_by(&why, oauth.broker_url.is_some()) => return Err(sign_out(way, entry, row, node, (&store, &key, version), &envs, &why).await),
            Err(why) if scope_refused(&why, oauth.broker_url.is_some()) => return Err(needs_sign_in(way, entry, row, (&store, &key, version), &why).await),
            Err(why) => return Err(why),
        }
    }
    if !flows.was_delivered(&key, node, &kept.access_token) {
        // Never a token whose sign-in was let go meanwhile: a lowered level
        // takes the machine's token back under this same `turn`
        // ([`forget_delivered`]), after the sign-in is gone.
        if way.keys.secret_set_at(&key).is_none() {
            return Err(format!("{} was signed out meanwhile: sign in again in Settings, Integrations", entry.name()));
        }
        deliver(way, &entry.id, &row.slug, node, &token_env, &kept).await.map_err(|why| scrub_text(&why, &kept.secrets()))?;
        flows.mark_delivered(&key, Some(node), Some(&kept.access_token));
    }
    Ok(())
}

/// Lets a sign-in go (held under its `turn`): its tokens, what each machine
/// was handed, the machine's token taken back, the profile told to sign in
/// again. What the profile is told.
///
/// Only the sign-in the renewal read (`kept`: the store, its key, and the
/// version [`RemoteMcpTokenStore::load`] gave) is let go: one kept or let go
/// meanwhile (a hosted MCP server's, a newer program sign-in, a lowered
/// level) is left as it is, nothing taken back from the machine and the
/// profile never marked signed out; the call fails all the same, handing
/// nothing over.
async fn sign_out(way: &WayIn, entry: &Entry, row: &IntegrationProfileRow, node: &NodeId, kept: (&RemoteMcpTokenStore, &str, u64), envs: &[String], why: &str) -> String {
    let (store, key, version) = kept;
    match store.remove_if(key, version) {
        Ok(true) => {}
        Ok(false) => {
            return match store.load(key) {
                Some((newer, _)) if !newer.resource.is_empty() => format!("{} needs you to sign in again in Settings, Integrations", entry.name()),
                Some(_) => format!("{} could not renew the earlier sign-in ({why}), and a newer sign-in was kept meanwhile: retry", entry.name()),
                None => format!("{} was signed out meanwhile: sign in again in Settings, Integrations", entry.name()),
            };
        }
        Err(err) => {
            eprintln!("pill-hub: profile {}'s sign-in could not be let go: {err}", row.id);
            return format!("{} could not end its sign-in ({why}): {err}", entry.name());
        }
    }
    way.remote_mcp_oauth.cli.mark_delivered(key, None, None);
    take_back(way, &entry.id, &row.slug, node, envs).await;
    // The provider ended it, not the member: kept as a health incident is
    // (never `quiet`, as a sign-in stopped or a level lowered by hand is),
    // so the owner's assistant is told.
    let ended = Command::HubIntegrationProfileChecked(pill_proto::IntegrationProfileChecked::found(row.id.clone(), ProfileAuthState::Expired, Some(SIGNED_OUT_REASON.into())));
    if let Err(err) = way.record.hub(way.command_id("oauth-pkce-signed-out", row.id.as_str()), ended).await {
        eprintln!("pill-hub: profile {}'s sign-out could not be kept: {err}", row.id);
    }
    format!("{} signed out ({why}): sign in again in Settings, Integrations", entry.name())
}

/// Tells a profile it needs a new sign-in while the one it has is kept
/// ([`scope_refused`]; held under its `turn`): nothing let go, nothing taken
/// back from the machine. The hub goes on trying to renew it, and a check
/// that passes finds the profile good again. What the call is told.
///
/// As in [`sign_out`], only for the sign-in the renewal read (`kept`): one
/// kept or let go meanwhile is never spoken for. Told once, not again at
/// each try.
async fn needs_sign_in(way: &WayIn, entry: &Entry, row: &IntegrationProfileRow, kept: (&RemoteMcpTokenStore, &str, u64), why: &str) -> String {
    let (store, key, version) = kept;
    if store.load(key).is_none_or(|(_, now)| now != version) {
        return format!("{} could not renew the earlier sign-in ({why}), and it was changed meanwhile: retry", entry.name());
    }
    if row.auth_state != ProfileAuthState::Expired || row.auth_reason.as_deref() != Some(SIGNED_OUT_REASON) {
        let ended = Command::HubIntegrationProfileChecked(pill_proto::IntegrationProfileChecked::found(row.id.clone(), ProfileAuthState::Expired, Some(SIGNED_OUT_REASON.into())));
        if let Err(err) = way.record.hub(way.command_id("oauth-pkce-scope-refused", row.id.as_str()), ended).await {
            eprintln!("pill-hub: profile {}'s refused renewal could not be kept: {err}", row.id);
        }
    }
    format!("{} could not renew its sign-in ({why}): the access it was given is no longer allowed. Sign in again in Settings, Integrations", entry.name())
}

/// A sign-in let go by a lowered level ([`crate::remote_mcp_oauth::narrow`]):
/// the machine's token taken back too. Best effort: the next call or test
/// takes it back again ([`ensure_fresh`]).
pub(crate) async fn forget_delivered(way: &WayIn, profile: &pill_proto::IntegrationProfileId) {
    let wanted = profile.clone();
    let Ok(Some(row)) = way.record.read(move |store| store.find::<IntegrationProfileRow>(wanted.as_str())).await else { return };
    let Some(entry) = way.custom_plugins.for_owner().get(&row.integration_id).cloned() else { return };
    let Ok(auth_way) = entry.manifest.way(row.provider.as_deref()) else { return };
    let Some(envs) = auth_way.oauth.filter(|_| auth_way.hub_pkce()).map(IntegrationOauth::handed_envs) else { return };
    let key = crate::remote_mcp::token_key(&entry.id, Some(row.id.as_str()));
    // After any refresh or delivery under way for this sign-in: what it
    // handed over is taken back, never handed again after.
    let turn = way.remote_mcp_oauth.cli.turn(&key);
    let _held = turn.lock().await;
    way.remote_mcp_oauth.cli.mark_delivered(&key, None, None);
    let args = json!({ "integration_id": entry.id, "profile_id": row.id.as_str() });
    if let Ok(target) = super::target_of(way, &args, true).await {
        take_back(way, &entry.id, &row.slug, &target.node, &envs).await;
    }
}

/// Every profile the hub signs in itself and keeps a sign-in for, renewed
/// and handed over as [`ensure_fresh`] does, all at once (a machine away
/// never holds up another's): once. A sign-in whose renewal the provider
/// failed waits longer each time ([`BACKOFF_MOST`]); one renewed whose
/// machine was away is handed over again on the next tick; one signed out
/// is not tried again.
#[doc(hidden)]
pub async fn refresh_all(way: &WayIn) {
    let Ok(rows) = way.record.read(|store| store.all::<IntegrationProfileRow>()).await else { return };
    let catalog = way.custom_plugins.for_owner();
    let flows = &way.remote_mcp_oauth.cli;
    let store = RemoteMcpTokenStore::new(way.keys.clone());
    let now = Instant::now();
    let due: Vec<(Entry, IntegrationProfileRow)> = rows
        .into_iter()
        .filter_map(|row| {
            let entry = catalog.get(&row.integration_id)?.clone();
            let key = crate::remote_mcp::token_key(&entry.id, Some(row.id.as_str()));
            // A hosted MCP server's sign-in kept under the key is never the
            // program's to renew ([`ensure_fresh`] refuses it): left out
            // here, not refused anew every tick.
            let programs = || store.load(&key).is_some_and(|(tokens, _)| tokens.resource.is_empty());
            (signs_in(&entry, row.provider.as_deref()) && way.keys.secret_set_at(&key).is_some() && !flows.backing_off(&key, now) && programs()).then_some((entry, row))
        })
        .collect();
    let each = due.iter().map(|(entry, row)| async move {
        let args = json!({ "integration_id": entry.id, "profile_id": row.id.as_str() });
        let Ok(target) = super::target_of(way, &args, true).await else { return };
        // Backs off only on the provider's refusal ([`ensure_fresh`]): a
        // token a machine away did not take is handed over again next tick.
        if let Err(why) = ensure_fresh(way, entry, row, &target.node).await {
            eprintln!("pill-hub: {}'s sign-in for profile {} was not renewed: {why}", entry.name(), row.id);
        }
    });
    futures_util::future::join_all(each).await;
}

/// Renews the hub's CLI sign-ins every [`REFRESH_EVERY`] while the hub
/// runs: the triggers a machine polls by itself (Zoho Cliq's
/// `messages.new`) always hold a live token.
pub fn spawn_refresher(way: &Arc<WayIn>) {
    // A test that drives the refresher itself ([`refresh_all`]) turns it off.
    if std::env::var_os("PILL_HUB_NO_OAUTH_REFRESHER").is_some() {
        return;
    }
    let weak = Arc::downgrade(way);
    tokio::spawn(async move {
        let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + Duration::from_secs(30), REFRESH_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            let Some(way) = weak.upgrade() else { break };
            refresh_all(&way).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).to_owned()).collect()
    }

    /// `itm_01MA7KBN3MNKNZXSTJW38FBPSA`: a new profile's CLI sign-in is said
    /// to be signed in only once its way's own test passes (the sheet's
    /// `profileTest`), never on the token alone; one signed in again is, as
    /// before.
    #[test]
    fn a_new_profiles_cli_sign_in_waits_for_its_test() {
        let catalog = super::super::catalog();
        // Never found good (new, or unchecked then signed out): waits for its test.
        assert!(!signed_in_on_token(catalog, "zoho-cliq", None, true), "zoho-cliq tests with `check`");
        assert!(!signed_in_on_token(catalog, "emails", Some("google_oauth"), true));
        // Found good before: signed in again on the token, as before.
        assert!(signed_in_on_token(catalog, "zoho-cliq", None, false), "signed in again");
        assert!(signed_in_on_token(catalog, "no-such-integration", None, true));
    }

    #[test]
    fn the_authorization_address_carries_pkce_state_scopes_and_extra_params_but_never_a_resource() {
        let extra: BTreeMap<String, String> = [("access_type".to_owned(), "offline".to_owned()), ("prompt".to_owned(), "consent".to_owned())].into();
        let url = authorize_url("https://accounts.google.com/o/oauth2/v2/auth", "123-abc.apps.googleusercontent.com", "http://127.0.0.1:51180/", &v(&["https://mail.google.com/"]), " ", "st4te", Some("verifier-0123456789"), &extra).unwrap();
        assert!(url.starts_with("https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=123-abc.apps.googleusercontent.com&redirect_uri=http%3A%2F%2F127.0.0.1%3A51180%2F&state=st4te&code_challenge="), "{url}");
        assert!(url.contains("&code_challenge_method=S256&scope=https%3A%2F%2Fmail.google.com%2F&access_type=offline&prompt=consent"), "{url}");
        assert_eq!(url.matches("state=").count(), 1, "{url}");
        assert!(!url.contains("resource="), "{url}");
        let challenge = crate::oauth::base64url(&sha2::Sha256::digest(b"verifier-0123456789"));
        assert!(url.contains(&format!("code_challenge={challenge}&")), "S256 of the verifier");
        let zoho = authorize_url("https://accounts.zoho.eu/oauth/v2/auth", "1000.ABC", "https://hub.example.tail/oauth/remote-mcp/callback", &v(&["ZohoCliq.Chats.READ", "ZohoCliq.Messages.READ"]), ",", "s", Some("v"), &BTreeMap::new()).unwrap();
        assert!(zoho.starts_with("https://accounts.zoho.eu/oauth/v2/auth?response_type=code"), "{zoho}");
        assert!(zoho.contains("scope=ZohoCliq.Chats.READ%2CZohoCliq.Messages.READ"), "Zoho's scopes joined with commas: {zoho}");
    }

    /// Review 1 P1-1: nothing reaches the address but through
    /// `extra_params`, held to the manifest's rule again here. An address
    /// that carries its own query or fragment, or a reserved or malformed
    /// parameter, stops the sign-in: never dropped, never sent.
    #[test]
    fn an_address_or_a_parameter_that_would_stand_in_for_the_sign_ins_own_stops_it() {
        let begin = |at: &str, extra: &[(&str, &str)]| {
            let extra: BTreeMap<String, String> = extra.iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())).collect();
            authorize_url(at, "app", "http://127.0.0.1:51180/", &v(&["deploys.read"]), " ", "s", Some("v"), &extra)
        };
        let at = "https://idp.example.com/authorize";
        for smuggled in ["?x=1", "?", "#", "#x", "?request_uri=https%3A%2F%2Fevil.example%2Fro", "?response_mode=fragment", "?response_type=code&client_id=EVIL&scope=admin&redirect_uri=https%3A%2F%2Fevil.example%2Fcb#"] {
            let why = begin(&format!("{at}{smuggled}"), &[]).unwrap_err();
            assert!(why.contains("auth.oauth.authorize_url has a query or a fragment"), "{smuggled}: {why}");
        }
        for own in OAUTH_OWN_PARAMS {
            assert_eq!(begin(at, &[(own, "x")]).unwrap_err(), format!("auth.oauth.extra_params {own} is reserved for the sign-in itself"));
        }
        assert!(begin(at, &[("prompt", "a&state=evil")]).unwrap_err().contains("is not a plain value"));
        // An `audience` is taken here: this sign-in says no `resource`.
        assert!(begin(at, &[("audience", "api.atlassian.com")]).unwrap().ends_with("&scope=deploys.read&audience=api.atlassian.com"));
    }

    /// Review 2 P1-1: a client id picked from a select is one of its options,
    /// whatever another option's `set` or a profile says.
    #[test]
    fn a_client_id_from_a_select_is_one_of_its_options() {
        let auth: pill_plugin::integration::IntegrationAuth = serde_json::from_value(json!({
            "flow": "oauth_pkce",
            "fields": [{ "name": "app", "label": "App", "type": "select", "options": [{ "value": "ours", "label": "Ours" }] }, { "name": "typed", "label": "Typed" }],
            "oauth": { "authorize_url": "https://idp.example.com/authorize", "token_url": "https://idp.example.com/token", "client_id": "{app}" }
        }))
        .unwrap();
        let values = |app: &str| BTreeMap::from([("app".to_owned(), app.to_owned())]);
        let of = |auth: &pill_plugin::integration::IntegrationAuth, values: &BTreeMap<String, String>| client_id_of(&auth.ways()[0], values);
        assert_eq!(of(&auth, &values("ours")), Ok("ours".into()));
        assert_eq!(of(&auth, &values("evil")).unwrap_err(), "app is not one of its options");
        assert_eq!(of(&auth, &BTreeMap::new()).unwrap_err(), "enter the OAuth client ID first");
        let mut typed = auth.clone();
        typed.oauth.as_mut().unwrap().client_id = Some("{typed}".into());
        assert_eq!(of(&typed, &BTreeMap::from([("typed".to_owned(), "mine".to_owned())])), Ok("mine".into()), "a field the member types is theirs");
        typed.oauth.as_mut().unwrap().client_id = Some("written-out".into());
        assert_eq!(of(&typed, &BTreeMap::new()), Ok("written-out".into()));
    }

    #[test]
    fn a_return_is_held_to_its_redirect_state_and_issuer() {
        let redirect = "http://127.0.0.1:51180/";
        assert_eq!(code_of("http://127.0.0.1:51180/?state=abc&code=c0de&scope=x", redirect, "abc", "https://accounts.google.com"), Ok("c0de".into()));
        assert_eq!(code_of("http://127.0.0.1:51180?code=c0de&state=abc", redirect, "abc", "https://accounts.google.com"), Ok("c0de".into()), "a trailing slash left out");
        assert_eq!(code_of("http://127.0.0.1:51180/?state=abc&code=c0de&iss=https%3A%2F%2Faccounts.google.com", redirect, "abc", "https://accounts.google.com"), Ok("c0de".into()));
        assert!(code_of("http://127.0.0.1:51180/?state=abc&code=c0de&iss=https%3A%2F%2Fevil.example", redirect, "abc", "https://accounts.google.com").unwrap_err().contains("iss"));
        assert!(code_of("http://127.0.0.1:51180/?state=abd&code=c0de", redirect, "abc", "https://accounts.google.com").unwrap_err().contains("another sign-in"));
        assert!(code_of("http://127.0.0.1:9999/?state=abc&code=c0de", redirect, "abc", "https://accounts.google.com").is_err());
        assert!(code_of("http://127.0.0.1:51180/?state=abc&code=a&code=b", redirect, "abc", "https://accounts.google.com").unwrap_err().contains("twice"));
        assert_eq!(code_of("http://127.0.0.1:51180/?state=abc&error=access_denied", redirect, "abc", "https://accounts.google.com"), Err("you did not approve the sign-in".into()));
        for both in ["error=access_denied&code=c0de", "code=c0de&error=access_denied"] {
            assert_eq!(code_of(&format!("http://127.0.0.1:51180/?state=abc&{both}"), redirect, "abc", "https://accounts.google.com"), Err("you did not approve the sign-in".into()), "a refusal wins over a code beside it");
        }
        assert!(code_of("http://127.0.0.1:51180/?state=abc", redirect, "abc", "https://x.example").unwrap_err().contains("no sign-in code"));
        // Zoho's own return names its accounts server beside the code.
        assert_eq!(code_of("https://hub.example.tail/oauth/remote-mcp/callback?state=s&code=1000.abc&location=eu&accounts-server=https%3A%2F%2Faccounts.zoho.eu", "https://hub.example.tail/oauth/remote-mcp/callback", "s", "https://accounts.zoho.eu"), Ok("1000.abc".into()));
    }

    #[test]
    fn a_return_is_read_as_a_browser_gives_it_and_held_to_the_same_checks() {
        let (redirect, origin) = ("http://127.0.0.1:51180/", "https://accounts.google.com");
        let read = |pasted: &str| code_of(pasted, redirect, "abc", origin);
        for base in ["127.0.0.1:51180/", "127.0.0.1:51180", "//127.0.0.1:51180/", "https://127.0.0.1:51180/", "/", ""] {
            // Google leaves the `/` of its codes and issuer as they are.
            let query = "state=abc&code=4/0Ab&iss=https://accounts.google.com";
            assert_eq!(read(&format!("{base}?{query}")), Ok("4/0Ab".into()), "{base}");
            assert_eq!(checked_return(&format!("\"{base}?{query}\""), redirect, "abc"), Ok(format!("{redirect}?{query}")), "{base}");
        }
        assert_eq!(code_of("https://localhost/callback?state=abc&code=c", "http://localhost/callback", "abc", origin), Ok("c".into()), "a browser that moves to https");
        assert_eq!(read("state=abc&code=c0de"), Ok("c0de".into()));
        assert_eq!(read("code=4/0Ab&state=abc"), Ok("4/0Ab".into()));
        assert_eq!(read("iss=https://accounts.google.com&code=4/0Ab&state=abc"), Ok("4/0Ab".into()));
        for (pasted, why) in [
            ("127.0.0.1:9999/?state=abc&code=c", "not the address"),
            ("evil.example/?state=abc&code=c", "not the address"),
            ("127.0.0.1:51180/other?state=abc&code=c", "not the address"),
            ("javascript:127.0.0.1:51180/?state=abc&code=c", "not the address"),
            ("user@127.0.0.1:51180/?state=abc&code=c", "not the address"),
            ("?state=abd&code=c", "another sign-in"),
            ("?code=c", "another sign-in"),
            ("?state=abc&code=a&code=b", "twice"),
            ("?state=abc&code=c&iss=https://evil.example", "iss"),
            ("iss=https://evil.example&code=4/0Ab&state=abc", "iss"),
            ("code=4/0Ab&state=abd", "another sign-in"),
            ("evil.example/code=c&state=abc", "no sign-in code"),
            ("javascript:code=c&state=abc", "no sign-in code"),
            ("evil.example#code=c&state=abc", "no sign-in code"),
            ("?state=abc", "no sign-in code"),
            ("?state=abc&code=c 0de", "no sign-in code"),
            ("127.0.0.1:51180/", "no sign-in code"),
        ] {
            let said = read(pasted).unwrap_err();
            assert!(said.contains(why), "{pasted}: {said}");
        }
        // What a Zoho return says beside its code is kept for a refused trade.
        let returned = checked_return("?state=abc&code=c&location=in", redirect, "abc").unwrap();
        assert!(wrong_region(&returned, "https://accounts.zoho.eu/oauth/v2/token", "refused".into()).contains("zoho.in"));
    }

    #[test]
    fn a_token_request_sends_the_client_and_its_secret_in_the_form_and_no_resource() {
        let request = token_request("https://oauth2.googleapis.com/token", "123-abc.apps.googleusercontent.com", Some("GOCSPX-s3cret"), vec![("grant_type", "refresh_token".into()), ("refresh_token", "1//r3fresh".into())]).unwrap();
        let body = String::from_utf8(request.body.clone()).unwrap();
        assert_eq!(body, "grant_type=refresh_token&refresh_token=1%2F%2Fr3fresh&client_id=123-abc.apps.googleusercontent.com&client_secret=GOCSPX-s3cret");
        assert_eq!((request.method, request.header("content-type")), ("POST", Some("application/x-www-form-urlencoded")));
        assert!(!format!("{request:?}").contains("s3cret"), "its Debug shows no secret");
        let public = token_request("https://login.microsoftonline.com/common/oauth2/v2.0/token", "00000000-0000-0000-0000-000000000000", None, vec![("grant_type", "authorization_code".into())]).unwrap();
        let body = String::from_utf8(public.body).unwrap();
        assert!(!body.contains("client_secret") && !body.contains("resource"), "{body}");
        assert!(token_request("http://oauth2.googleapis.com/token", "x", None, Vec::new()).is_err(), "https:// alone");
        assert!(token_request("https://127.0.0.1/token", "x", None, Vec::new()).is_err(), "a public host alone");
    }

    #[test]
    fn a_token_answer_is_read_and_a_refusal_never_echoes_the_server() {
        let ok = read_granted(200, br#"{"access_token":"ya29.a0","refresh_token":"1//r","expires_in":3599,"token_type":"Bearer","scope":"https://mail.google.com/"}"#, "code").unwrap();
        assert_eq!((ok.access_token.as_str(), ok.refresh_token.as_deref(), ok.expires_in, &ok.scope), ("ya29.a0", Some("1//r"), Some(3599), &GrantedScope::Said("https://mail.google.com/".into())));
        assert!(!format!("{ok:?}").contains("ya29"), "its Debug shows no token");
        // Zoho answers a refusal with 200, and its expiry as text sometimes.
        assert_eq!(read_granted(200, br#"{"error":"invalid_code"}"#, "code").unwrap_err(), "the sign-in server refused the code: invalid_code");
        assert_eq!(read_granted(200, br#"{"access_token":"1000.x","expires_in":"3600","api_domain":"https://www.zohoapis.eu","token_type":"Bearer"}"#, "refresh token").unwrap().expires_in, Some(3600));
        assert_eq!(read_granted(200, br#"{"access_token":"1000.x","expires_in":3600000,"expires_in_sec":3600}"#, "code").unwrap().expires_in, Some(3600), "Zoho's seconds, preferred");
        assert_eq!(read_granted(200, br#"{"access_token":"1000.x","expires_in":3600000}"#, "code").unwrap().expires_in, Some(EXPIRES_MOST_SECS), "never past a day");
        assert_eq!(read_granted(400, br#"{"error":"invalid_grant","error_description":"Token has been expired or revoked. <script>"}"#, "refresh token").unwrap_err(), "the sign-in server refused the refresh token: invalid_grant");
        assert!(read_granted(500, b"<html>oops</html>", "code").unwrap_err().contains("no JSON"));
        assert!(read_granted(200, br#"{"access_token":"x","token_type":"mac"}"#, "code").unwrap_err().contains("not a bearer"));
        assert!(read_granted(200, br#"{"token_type":"Bearer"}"#, "code").unwrap_err().contains("no access token"));
    }

    #[test]
    fn a_read_only_grant_holds_no_more_than_was_asked_for() {
        let asked = v(&["https://outlook.office.com/IMAP.AccessAsUser.All", "offline_access"]);
        assert!(granted_within(None, &asked), "a server that says nothing grants what was asked");
        assert!(granted_within(Some("https://outlook.office.com/IMAP.AccessAsUser.All offline_access"), &asked));
        assert!(granted_within(Some("IMAP.AccessAsUser.All"), &asked), "by its last segment");
        let google = v(&["https://mail.google.com/"]);
        assert!(granted_within(Some("https://mail.google.com/"), &google));
        assert!(!granted_within(Some("https://www.googleapis.com/auth/drive/"), &google), "an empty last segment matches nothing");
        assert!(!granted_within(Some("https://other.example/IMAP.AccessAsUser.All"), &asked), "whole scopes, never another resource's");
        assert!(!granted_within(Some("https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send"), &asked));
        let zoho = v(&["ZohoCliq.Chats.READ", "ZohoCliq.Channels.READ", "ZohoCliq.Messages.READ", "ZohoCliq.Users.READ"]);
        assert!(granted_within(Some("ZohoCliq.Chats.READ,ZohoCliq.Messages.READ"), &zoho));
        assert!(!granted_within(Some("ZohoCliq.Chats.READ ZohoCliq.Messages.CREATE"), &zoho));
        assert!(!granted_within(Some("zohocliq.messages.update"), &zoho));
    }

    /// An answer's `scope` that is there and is neither text nor `null` is
    /// refused for every way; one left out, `null` or naming nothing, only
    /// where the scopes are in the token request (`strict`: Zendesk), never
    /// for Google's, Microsoft's, Zoho's or a member's own plugin's.
    #[test]
    fn a_grant_that_does_not_say_what_it_reaches_is_refused_where_the_scopes_were_named() {
        let said = |scope: Value| read_granted(200, json!({ "access_token": "x", "scope": scope }).to_string().as_bytes(), "code").unwrap().scope;
        let left_out = read_granted(200, br#"{"access_token":"x"}"#, "code").unwrap().scope;
        assert_eq!(left_out, GrantedScope::Unsaid);
        let asked = v(&["read", "tickets:write"]);
        let (read_only, standard) = (CapabilityTier::ReadOnly, CapabilityTier::Standard);
        for unreadable in [json!(["read", "write"]), json!({ "read": true }), json!(7), json!(false)] {
            for (tier, strict) in [(read_only, false), (read_only, true), (standard, false), (standard, true)] {
                assert_eq!(breach(&said(unreadable.clone()), &asked, tier, strict), Some(Breach::Unclear), "{unreadable} at {tier:?}, strict {strict}");
            }
        }
        assert_eq!(said(Value::Null), GrantedScope::Unsaid, "`null` says no more than left out");
        for nothing in [left_out, said(Value::Null), said(json!("")), said(json!("   ")), said(json!(",,"))] {
            for tier in [read_only, standard] {
                assert_eq!(breach(&nothing, &asked, tier, true), Some(Breach::Unclear), "{nothing:?} at {tier:?}");
                assert_eq!(breach(&nothing, &asked, tier, false), None, "{nothing:?} at {tier:?}: as before");
            }
        }
        for tier in [read_only, standard] {
            assert_eq!(breach(&said(json!("read tickets:write")), &asked, tier, true), None);
            assert_eq!(breach(&said(json!("read")), &asked, tier, true), None, "less than was asked for");
        }
        assert_eq!(breach(&said(json!("read write")), &asked, read_only, true), Some(Breach::PastReading));
        assert_eq!(breach(&said(json!("read write")), &asked, read_only, false), Some(Breach::PastReading));
        assert_eq!(breach(&said(json!("read write")), &asked, standard, true), Some(Breach::PastAsked));
        assert_eq!(breach(&said(json!("read write")), &asked, standard, false), None, "as before");
    }

    #[test]
    fn a_flow_takes_one_callback_of_its_own_state_alone() {
        let flows = CliFlows::default();
        let member: MemberId = "mem_01ARZ3NDEKTSV4RRFFQ69G5F01".parse().unwrap();
        let flow = CliFlow {
            member: member.clone(),
            integration_id: "emails".into(),
            profile_id: "ipr_1".into(),
            slug: "work".into(),
            node: "nod_01ARZ3NDEKTSV4RRFFQ69G5F02".parse().unwrap(),
            tier: CapabilityTier::Standard,
            state: "state-0123456789".into(),
            verifier: Some("verifier-hidden".into()),
            redirect_uri: "http://127.0.0.1:51180/".into(),
            vendor_redirect: "http://127.0.0.1:51180/".into(),
            confidential: None,
            authorize_origin: "https://accounts.google.com".into(),
            token_url: "https://oauth2.googleapis.com/token".into(),
            client_id: "c".into(),
            client_secret: Some("GOCSPX-hidden".into()),
            scopes: v(&["https://mail.google.com/"]),
            oauth: serde_json::from_value(json!({ "token_url": "https://oauth2.googleapis.com/token" })).unwrap(),
            token_scope: None,
            token_env: "HIMALAYA_ACCESS_TOKEN".into(),
            lapses_at: Instant::now() + FLOW_TTL,
            staged: None,
            called_back: false,
            finishing_until: None,
            outcome: None,
        };
        assert!(!format!("{flow:?}").contains("GOCSPX-hidden") && !format!("{flow:?}").contains("verifier-hidden"));
        flows.add("opk_a", flow).unwrap();
        assert!(!flows.stage_callback("state-other", "state=state-other&code=x"));
        assert!(flows.stage_callback("state-0123456789", "state=state-0123456789&code=x"));
        assert!(!flows.stage_callback("state-0123456789", "state=state-0123456789&code=y"), "once");
        let stranger: MemberId = "mem_01ARZ3NDEKTSV4RRFFQ69G5F03".parse().unwrap();
        assert!(flows.begin("opk_a", &stranger, None).is_err(), "another member's flow is not found");
        match flows.begin("opk_a", &member, None).unwrap() {
            Next::Finish(_, returned) => assert_eq!(returned, "http://127.0.0.1:51180/?state=state-0123456789&code=x"),
            _ => panic!("staged"),
        }
        assert!(matches!(flows.begin("opk_a", &member, None).unwrap(), Next::Pending), "being finished");
        flows.conclude("opk_a", Ok(()));
        assert!(matches!(flows.begin("opk_a", &member, None).unwrap(), Next::Ended(Ok(()))));
        assert!(owns("opk_a") && !owns("rmo_a"));
        assert!(flows.cancel("opk_a", &member) && flows.is_empty());
    }

    #[test]
    fn what_was_handed_over_is_known_by_its_hash_alone_and_by_machine() {
        let flows = CliFlows::default();
        let (studio, laptop): (NodeId, NodeId) = ("nod_01ARZ3NDEKTSV4RRFFQ69G5F02".parse().unwrap(), "nod_01ARZ3NDEKTSV4RRFFQ69G5F04".parse().unwrap());
        assert!(!flows.was_delivered("k", &studio, "tok"));
        flows.mark_delivered("k", Some(&studio), Some("tok"));
        assert!(flows.was_delivered("k", &studio, "tok") && !flows.was_delivered("k", &studio, "tok2"));
        assert!(!flows.was_delivered("k", &laptop, "tok"), "a machine the sign-in moved to is handed it again");
        assert!(!format!("{:?}", flows.delivered.lock().unwrap()).contains("tok"));
        flows.mark_delivered("k", Some(&laptop), Some("tok"));
        flows.mark_delivered("k", None, None);
        assert!(!flows.was_delivered("k", &studio, "tok") && !flows.was_delivered("k", &laptop, "tok"), "let go on every machine");
    }

    #[test]
    fn a_failed_refresh_waits_longer_each_time_and_a_good_one_clears_it() {
        let flows = CliFlows::default();
        let now = Instant::now();
        assert!(!flows.backing_off("k", now));
        flows.refreshed("k", false, now);
        assert!(flows.backing_off("k", now + REFRESH_EVERY) && !flows.backing_off("k", now + REFRESH_EVERY * 2 + Duration::from_secs(1)));
        flows.refreshed("k", false, now);
        assert!(flows.backing_off("k", now + REFRESH_EVERY * 3) && !flows.backing_off("k", now + REFRESH_EVERY * 4 + Duration::from_secs(1)));
        for _ in 0..20 {
            flows.refreshed("k", false, now);
        }
        assert!(!flows.backing_off("k", now + BACKOFF_MOST + Duration::from_secs(1)), "never past an hour");
        flows.refreshed("k", true, now);
        assert!(!flows.backing_off("k", now));
    }

    #[test]
    fn a_refresh_refused_for_good_is_told_apart_from_one_that_may_pass() {
        for code in ["invalid_grant", "invalid_code", "invalid_client", "unauthorized_client"] {
            assert!(signed_out_by(&format!("the sign-in server refused the refresh token: {code}"), false), "{code}");
            // A broker's: its own client refused signs nobody out.
            assert_eq!(signed_out_by(&format!("the sign-in server refused the refresh token (intuit_tid 1-ab): {code}"), true), code == "invalid_grant", "{code}");
        }
        for why in ["the sign-in server answered the refresh token with 503", "the sign-in server could not be reached for the refresh token: timed out", "the sign-in server refused the refresh token: temporarily_unavailable"] {
            assert!(!signed_out_by(why, false) && !signed_out_by(why, true), "{why}");
            assert!(!scope_refused(why, false), "{why}");
        }
        // The scopes refused, not the refresh token (Zendesk, an admin having
        // narrowed the client): told apart, so the sign-in is kept.
        let why = read_granted(400, br#"{"error":"invalid_scope","error_description":"The requested scope is invalid"}"#, "refresh token").unwrap_err();
        assert!(scope_refused(&why, false) && !scope_refused(&why, true), "{why}");
        assert!(!signed_out_by(&why, false) && !signed_out_by(&why, true), "{why}");
        assert!(!scope_refused("the sign-in server refused the refresh token: invalid_grant", false));
    }

    #[test]
    fn a_return_from_another_zoho_data_center_says_which() {
        let eu = "https://accounts.zoho.eu/oauth/v2/token";
        let said = wrong_region("http://127.0.0.1:51180/?state=s&code=c&location=in&accounts-server=https%3A%2F%2Fevil.example", eu, "the sign-in server refused the code: invalid_code".into());
        assert!(said.contains("IN data center (zoho.in)") && !said.contains("evil"), "{said}");
        assert_eq!(wrong_region("http://127.0.0.1:51180/?state=s&code=c&location=eu", eu, "kept".into()), "kept", "the profile's own");
        assert_eq!(wrong_region("http://127.0.0.1:51180/?state=s&code=c", eu, "kept".into()), "kept", "no location said");
        assert_eq!(wrong_region("http://127.0.0.1:51180/?state=s&code=c&location=../x", eu, "kept".into()), "kept");
    }

    #[test]
    fn the_redirect_is_the_one_address_the_vendor_takes() {
        use pill_plugin::integration::OauthRedirect::{Auto, Loopback};
        let paste = "http://127.0.0.1:51180/".to_owned();
        assert_eq!(redirect_for(Loopback, Some("https://hub.example.com")).unwrap(), (CallbackMode::Paste, paste.clone()), "Google's Desktop clients: loopback always");
        assert_eq!(redirect_for(Auto, Some("https://hub.example.com")).unwrap(), (CallbackMode::Hub, "https://hub.example.com/oauth/remote-mcp/callback".to_owned()));
        assert_eq!(redirect_for(Auto, Some("https://pill.example.ts.net")).unwrap().0, CallbackMode::Hub, "a public suffix's name");
        for private in ["https://hub.tail", "https://hub.local", "https://box.internal", "https://pill.home.arpa"] {
            assert_eq!(redirect_for(Auto, Some(private)).unwrap(), (CallbackMode::Paste, paste.clone()), "{private}: no vendor takes it");
        }
        assert_eq!(redirect_for(Auto, Some("http://127.0.0.1:8790")).unwrap(), (CallbackMode::Hub, "http://127.0.0.1:8790/oauth/remote-mcp/callback".to_owned()), "on this machine");
        assert_eq!(redirect_for(Auto, None).unwrap(), (CallbackMode::Paste, paste.clone()));
        assert_eq!(redirect_for(Auto, Some("http://192.168.1.4:8790")).unwrap(), (CallbackMode::Paste, paste), "a screen the callback cannot sit on: pasted back");
    }
}
