//! The workspace's pill-router, looked at: what it says it can do, and the
//! models it routes.
//!
//! The hub asks `GET /v1/capabilities` first (with pill-router's key, where
//! it holds one): which wires it serves, whether its model endpoints take
//! no key, whether it leases Antigravity's accounts, and each model with
//! the wires it is served in and the harnesses it is meant for. A model
//! that makes pictures is no agent's to run, and is left out. Refused
//! there (401 or 403), pill-router wants a key, or another one: said so,
//! and nothing else is asked. A pill-router from before it said what it can
//! do (404, 405 or 501 there) is asked `GET /healthz` and `GET /v1/models`
//! instead, and what each model is served in is read from its maker's
//! family ([`pill_proto::catalog::model_family`]).
//!
//! Every look goes to the address the member gave, never anywhere a
//! redirect points (the hub's client follows none); is given 5 s to
//! connect and 10 s to answer in all; and reads at most 2 MiB. Neither the key nor anything it was sent with is ever
//! written to a log or said back.
//!
//! [`Syncer`] looks while pill-router is connected and on: as the hub
//! starts, each time it is asked (`workspace.pill_router_sync_wanted`) and
//! every five minutes, one look at a time, a look asked for while another
//! runs made once after it. What it found is kept
//! (`hub.pill_router_synced`) only where pill-router is still as it was
//! looked at: an address, a switch or a key changed meanwhile, it looks
//! again instead. A pill-router that answered last time and does not now
//! (restarting, say) is looked at once more [`TRANSIENT_RETRY_WAIT`] later
//! before it is said to be unreachable; one that stays unreachable is looked
//! at again soon ([`RETRY_BACKOFF_BASE`], doubling to [`RETRY_BACKOFF_MAX`])
//! rather than five minutes on. A refusal for its key is never retried
//! sooner: a key is the member's to give.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper_rustls::HttpsConnector;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use pill_proto::api::{gateway_unreachable, harness_id, PillRouterModel, PillRouterSound, PillRouterStatus, PillRouterWire, PILL_ROUTER_LIST_MOST, PILL_ROUTER_MODELS_MOST};
use pill_proto::command::HubPillRouterSynced;
use pill_proto::{Command, PillRouter, Workspace, WORKSPACE_KEY};
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::Notify;
use zeroize::Zeroizing;

use crate::clock::Clock;
use crate::decisions::Https;
use crate::keys::Keys;
use crate::record::{Record, RecordError};

/// How long a look waits to connect.
pub const CONNECT_WITHIN: Duration = Duration::from_secs(5);
/// How long a look waits for the whole of an answer.
pub const ANSWER_WITHIN: Duration = Duration::from_secs(10);
/// The most of an answer a look reads.
pub const BODY_MOST: usize = 2 * 1024 * 1024;
/// How often pill-router is looked at again while it is connected and on.
pub const REFRESH_EVERY: Duration = Duration::from_secs(5 * 60);
/// How long a look waits before trying once more, where a pill-router that
/// answered last time does not answer now: a restart is not an outage.
pub const TRANSIENT_RETRY_WAIT: Duration = Duration::from_secs(2);
/// How long the syncer waits to look again after the first look in a row
/// that found pill-router unreachable; it doubles with each one after.
pub const RETRY_BACKOFF_BASE: Duration = Duration::from_secs(10);
/// The longest the syncer waits to look again while pill-router stays
/// unreachable.
pub const RETRY_BACKOFF_MAX: Duration = Duration::from_secs(60);
/// Where a member's look goes when they name no address: pill-router on
/// this machine, at its own port.
pub const DEFAULT_URL: &str = "http://127.0.0.1:8317";

/// What a look found: how pill-router answered, and the models it routes
/// (none where it did not answer as it should).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Probed {
    pub status: PillRouterStatus,
    pub models: Vec<PillRouterModel>,
}

impl Probed {
    /// Not answered as it should: why, in words.
    fn failed(cause: impl Into<String>, capabilities_endpoint: bool) -> Probed {
        Probed { status: PillRouterStatus { ok: false, capabilities_endpoint, cause: Some(cause.into()), ..PillRouterStatus::default() }, models: Vec::new() }
    }

    /// Refused for its key (401 or 403): it protects its model endpoints.
    fn refused(cause: &str, capabilities_endpoint: bool) -> Probed {
        Probed {
            status: PillRouterStatus { ok: false, capabilities_endpoint, data_plane_protected: Some(true), cause: Some(cause.to_owned()), ..PillRouterStatus::default() },
            models: Vec::new(),
        }
    }
}

/// An answer: its status, and its body.
pub(crate) struct Answer {
    pub(crate) status: u16,
    pub(crate) body: Vec<u8>,
}

impl Answer {
    pub(crate) fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub(crate) fn refused(&self) -> bool {
        matches!(self.status, 401 | 403)
    }
}

/// The client a look uses: the gateway's TLS settings (rustls, never the
/// system's OpenSSL), [`CONNECT_WITHIN`] to connect. It never follows a
/// redirect: an answer of 3xx is read as it is.
pub(crate) fn client() -> Result<Https, String> {
    let tls = pill_gateway::tls::client_config(&[])?;
    let mut http = HttpConnector::new();
    http.enforce_http(false);
    http.set_connect_timeout(Some(CONNECT_WITHIN));
    Ok(Client::builder(TokioExecutor::new()).build(HttpsConnector::from((http, tls))))
}

/// `GET url`, with `key` as a bearer where one is given, within
/// [`ANSWER_WITHIN`] in all, reading at most [`BODY_MOST`] of the answer.
/// Why not, where not, in words that never carry the key.
pub(crate) async fn get(client: &Https, url: &str, key: Option<&str>) -> Result<Answer, String> {
    request(client, hyper::Method::GET, url, key, None).await
}

/// `POST url` with a JSON body, as [`get`] asks: the same key, wait, cap
/// and words.
pub(crate) async fn post_json(client: &Https, url: &str, key: Option<&str>, body: &Value) -> Result<Answer, String> {
    let body = serde_json::to_vec(body).map_err(|_| "pill-router's request could not be written".to_owned())?;
    request(client, hyper::Method::POST, url, key, Some(body)).await
}

async fn request(client: &Https, method: hyper::Method, url: &str, key: Option<&str>, body: Option<Vec<u8>>) -> Result<Answer, String> {
    use hyper::header::{HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE};
    let mut request = hyper::Request::builder().method(method).uri(url).header(ACCEPT, HeaderValue::from_static("application/json"));
    if body.is_some() {
        request = request.header(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    if let Some(key) = key {
        let mut value = HeaderValue::from_str(&format!("Bearer {key}")).map_err(|_| "pill-router's key cannot go in a header".to_owned())?;
        value.set_sensitive(true);
        request = request.header(AUTHORIZATION, value);
    }
    let request = request.body(Full::new(Bytes::from(body.unwrap_or_default()))).map_err(|_| "pill-router's address cannot be asked".to_owned())?;
    let too_big = || format!("pill-router's answer is larger than {} MiB", BODY_MOST / (1024 * 1024));
    tokio::time::timeout(ANSWER_WITHIN, async {
        let response = client.request(request).await.map_err(|err| {
            // A certificate refused is a connection that failed too: said
            // as it is, never as an address with nothing there.
            if let Some(why) = pill_gateway::tls::handshake_failure(&err) {
                tls_refused(&why)
            } else if err.is_connect() {
                "pill-router could not be reached at its address".to_owned()
            } else {
                "pill-router's answer could not be read".to_owned()
            }
        })?;
        let status = response.status().as_u16();
        let said = response.headers().get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok());
        if said.is_some_and(|n| n > BODY_MOST as u64) {
            return Err(too_big());
        }
        let body = Limited::new(response.into_body(), BODY_MOST).collect().await.map_err(|err| {
            if err.downcast_ref::<http_body_util::LengthLimitError>().is_some() {
                too_big()
            } else {
                "pill-router's answer could not be read".to_owned()
            }
        })?;
        Ok(Answer { status, body: body.to_bytes().to_vec() })
    })
    .await
    .map_err(|_| "pill-router did not answer in time".to_owned())?
}

/// `GET url` as a look does ([`get`]), with `key` as a bearer where one is
/// given: the answer's status and body, or why there is none. For asking an
/// API provider whether it is a pill-router
/// ([`crate::codex_security::probe_is_pill_router`]).
pub(crate) async fn fetch(url: &str, key: Option<&str>) -> Result<(u16, Vec<u8>), String> {
    let client = client()?;
    let answer = get(&client, url, key).await?;
    Ok((answer.status, answer.body))
}

/// The longest [`tls_refused`] says, for a TLS failure of no class it
/// knows: rustls's own words, cut to fit.
const TLS_FALLBACK_MOST: usize = 220;

/// Why a call to pill-router failed where the TLS handshake did, from
/// [`pill_gateway::tls::handshake_failure`]'s words, as one short sentence
/// for its class: what is wrong and what to do, never more than 240
/// characters (the record keeps 300 of a cause, the app shows 240) and with
/// no code in it. Only an untrusted certificate is told to trust a CA, with
/// the hub restarted after, since the hub reads the system's certificates
/// once as it starts (`pill_gateway::tls::system_roots`). Never the key,
/// which the handshake never carries.
pub(crate) fn tls_refused(why: &str) -> String {
    let lower = why.to_ascii_lowercase();
    // A certificate for another address is known by how its words start,
    // ahead of anything else: the names it gives follow, and are anyone's
    // (one may well hold "expired"), and may be cut off with the class.
    let not_for_this_address = why.trim_start().starts_with(pill_gateway::tls::NOT_FOR_THIS_ADDRESS);
    if why.contains("CaUsedAsEndEntity") && !not_for_this_address {
        return "pill-router's TLS certificate is a CA certificate, not a server certificate (CaUsedAsEndEntity): serve a leaf certificate (CA:FALSE) signed by that CA".to_owned();
    }
    if not_for_this_address || why.contains("NotValidForName") {
        return "pill-router's TLS certificate does not match this address (NotValidForName): use a certificate whose subjectAltName lists this host or IP".to_owned();
    }
    if why.contains("UnknownIssuer") {
        return "pill-router's TLS certificate was not trusted (UnknownIssuer): add its CA to the system certificates on the hub's machine and restart the hub, or use http:// on a private network".to_owned();
    }
    // A revocation list out of date is the CA's, not the certificate's.
    let crl = lower.contains("revocation");
    if !crl && (lower.contains("expired") || lower.contains("notvalidyet") || lower.contains("not valid yet")) {
        return "pill-router's TLS certificate is expired or not yet valid: renew the certificate on pill-router".to_owned();
    }
    if why.contains("InvalidContentType") || lower.contains("corrupt message") {
        return "pill-router did not speak TLS at this https:// address: use http:// on this machine, a private network, or your tailnet".to_owned();
    }
    let mut said = format!("pill-router's TLS handshake failed: {}", why.trim());
    if said.len() > TLS_FALLBACK_MOST {
        let cut = (0..=TLS_FALLBACK_MOST).rev().find(|at| said.is_char_boundary(*at)).unwrap_or(0);
        said.truncate(cut);
    }
    said
}

/// What pill-router's own paths (`/v1/…`) go after: its address, with no
/// `/` at its end; one given with its `/v1` is asked from above it.
pub(crate) fn root_of(url: &str) -> &str {
    let base = url.trim().trim_end_matches('/');
    base.strip_suffix("/v1").unwrap_or(base)
}

/// Looks at pill-router at `url` (checked already:
/// [`pill_proto::api::check_pill_router_url`]), with `key` where one is
/// given. Never fails: what went wrong is in what it found.
pub async fn probe(url: &str, key: Option<&str>) -> Probed {
    let key = key.map(str::trim).filter(|k| !k.is_empty());
    let client = match client() {
        Ok(client) => client,
        Err(why) => return Probed::failed(why, false),
    };
    let root = root_of(url);
    match get(&client, &format!("{root}/v1/capabilities"), key).await {
        Err(why) => Probed::failed(why, false),
        Ok(answer) if answer.ok() => from_capabilities(&answer.body),
        Ok(answer) if answer.refused() => Probed::refused(if key.is_some() { "pill-router rejected the API key" } else { "pill-router requires an API key" }, true),
        // From before it said what it can do: its health, and its models.
        Ok(answer) if matches!(answer.status, 404 | 405 | 501) => fallback(&client, root, key).await,
        Ok(answer) if (300..400).contains(&answer.status) => {
            Probed::failed(format!("pill-router answered {} with a redirect, which the hub never follows: give the address it answers at", answer.status), false)
        }
        Ok(answer) => Probed::failed(format!("pill-router answered {} at /v1/capabilities", answer.status), false),
    }
}

/// What `/v1/capabilities` says. Anything it says besides is passed over.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Capabilities {
    service: String,
    version: Option<Value>,
    /// Left out: whether its model endpoints take no key is not known.
    auth: Option<CapabilitiesAuth>,
    grant_brokers: GrantBrokers,
    models: Vec<Value>,
    /// The version of the per-interval usage reports of a lease its grant
    /// broker takes (`outcome: "usage"`), at its top alone
    /// ([`feedback_usage_version`]): 0 left out (a router from before them),
    /// and none is sent. Read as a bare value, so a later router saying
    /// more there never fails the look.
    grant_feedback_usage: Value,
    /// Its Sound MCP server ([`sound_of`]). Read as a bare value, so one
    /// this hub cannot read never fails the look.
    sound: Value,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct CapabilitiesAuth {
    data_plane_protected: bool,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct GrantBrokers {
    antigravity: GrantBroker,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct GrantBroker {
    available: bool,
    models: Vec<Value>,
}

/// One model as `/v1/capabilities` names it.
#[derive(Deserialize)]
struct CapabilitiesModel {
    id: String,
    #[serde(default)]
    aliases: Vec<String>,
    #[serde(default)]
    image_generation: bool,
    #[serde(default = "yes")]
    available: bool,
    #[serde(default)]
    http_tools_supported: bool,
    #[serde(default)]
    wires: Vec<String>,
    #[serde(default)]
    recommended_harnesses: Vec<String>,
    /// The efforts it is offered at (pill-router 0.1.19+); an older one
    /// says none, and the record falls back to the model's family's.
    #[serde(default)]
    efforts: Vec<String>,
    /// The effort it runs at when none is named: one it offers.
    #[serde(default)]
    default_effort: Option<String>,
    /// The speeds (service tiers) it is offered at, slowest first
    /// (pill-router `2e4d0bf`+): `["standard"]` for a route whose known
    /// targets serve `standard` alone (an ACP-only account, Gemini); left
    /// out for a route with no known target, and by an older pill-router.
    #[serde(default)]
    speeds: Vec<String>,
    /// The speed its upstream runs at when none is named: for the catalog
    /// alone, never applied (a request naming no speed runs at `standard`).
    #[serde(default)]
    default_speed: Option<String>,
    /// What it takes as input (`routing/multimodal-input`); an older
    /// pill-router says nothing. Read loosely ([`input_of`]): a block the
    /// hub cannot read is as none, never the model's loss. Its tiers' kinds
    /// stand in for `tier_kinds` where those are absent ([`tier_kinds_of`]).
    #[serde(default)]
    input: Option<Value>,
    /// The kinds of tier set up to serve it (`subscription`, `api`), in its
    /// route's tier order, where pill-router says them outright: present,
    /// even empty (none set up; an image route with no `input`), they are
    /// the word. Absent (an older pill-router), they are unknown, and its
    /// input's tiers are read instead.
    #[serde(default)]
    tier_kinds: Option<Vec<String>>,
}

/// The kinds of tier a model is served on, as `/v1/capabilities` says
/// ([`pill_proto::api::known_tier_kinds`]: `subscription`, `api`, in
/// order, each once): its `tier_kinds` where it has them, even none; only
/// where it has none at all (an older pill-router), its
/// `input.tiers[].kind`.
fn tier_kinds_of(model: &CapabilitiesModel) -> Vec<String> {
    match &model.tier_kinds {
        Some(said) => pill_proto::api::known_tier_kinds(said.iter().map(String::as_str)),
        None => pill_proto::api::known_tier_kinds(
            model.input.as_ref().and_then(|input| input.get("tiers")).and_then(Value::as_array).into_iter().flatten().filter_map(|tier| tier.get("kind").and_then(Value::as_str)),
        ),
    }
}

/// A `/v1/capabilities` model's `input` block, read field by field: a
/// field of another shape is passed over, never the block. None where it
/// is not an object or names no list of `modalities` (`{}`, a string): a
/// block that says nothing of what it takes is as an older pill-router's,
/// never taken for text alone. Each tier's `advertised` (a harness's own
/// claim) is never read: it routes nothing.
pub fn input_of(value: &Value) -> Option<pill_proto::PillRouterInput> {
    let block = value.as_object()?;
    let modalities = block.get("modalities").and_then(Value::as_array)?;
    let words = |v: Option<&Value>| -> Vec<String> { v.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect() };
    let text = |v: Option<&Value>| v.and_then(Value::as_str).map(str::to_owned);
    let limits = block.get("limits");
    let mime = block
        .get("mime")
        .and_then(Value::as_object)
        .map(|m| m.iter().map(|(k, v)| (k.clone(), words(Some(v)))).collect())
        .unwrap_or_default();
    let tiers = block
        .get("tiers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|t| t.is_object())
        .map(|t| pill_proto::PillRouterInputTier {
            kind: text(t.get("kind")).unwrap_or_default(),
            provider: text(t.get("provider")).unwrap_or_default(),
            dialect: text(t.get("dialect")),
            modalities: words(t.get("modalities")),
            source: text(t.get("source")).unwrap_or_default(),
        })
        .collect();
    let said = pill_proto::PillRouterInput {
        modalities: modalities.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        limits: pill_proto::PillRouterInputLimits {
            inline_max_bytes: limits.and_then(|l| l.get("inline_max_bytes")).and_then(Value::as_u64),
            max_parts: limits.and_then(|l| l.get("max_parts")).and_then(Value::as_u64).map(|n| u32::try_from(n).unwrap_or(u32::MAX)),
        },
        mime,
        tiers,
    };
    Some(said.normalized())
}

fn yes() -> bool {
    true
}

/// A wire by pill-router's name for it; one it names that this hub does not
/// know (a later pill-router's) is passed over.
pub fn wire_of(name: &str) -> Option<PillRouterWire> {
    match name.trim().to_ascii_lowercase().as_str() {
        "anthropic" => Some(PillRouterWire::Anthropic),
        "openai_responses" => Some(PillRouterWire::OpenaiResponses),
        "openai_chat" => Some(PillRouterWire::OpenaiChat),
        "antigravity_grant" => Some(PillRouterWire::AntigravityGrant),
        _ => None,
    }
}

/// Each once, in the order given, at most [`PILL_ROUTER_LIST_MOST`].
fn once<T: PartialEq>(items: impl IntoIterator<Item = T>) -> Vec<T> {
    let mut out: Vec<T> = Vec::new();
    for item in items {
        if !out.contains(&item) && out.len() < PILL_ROUTER_LIST_MOST {
            out.push(item);
        }
    }
    out
}

/// What `/v1/capabilities` answered, read.
fn from_capabilities(body: &[u8]) -> Probed {
    let Ok(said) = serde_json::from_slice::<Capabilities>(body) else {
        return Probed::failed("pill-router answered /v1/capabilities with JSON the hub cannot read", true);
    };
    if said.service.trim() != "pill-router" {
        return Probed::failed("the server at this address is not pill-router (its /v1/capabilities names another service)", true);
    }
    let mut models: Vec<PillRouterModel> = Vec::new();
    // Gemini slugs listed among the models in Antigravity's leased wire
    // alone: taken as the grant broker's own, by base name, below.
    let mut leased_slugs: Vec<(String, Vec<String>, bool)> = Vec::new();
    for value in said.models {
        if models.len() >= PILL_ROUTER_MODELS_MOST {
            break;
        }
        let Ok(model) = serde_json::from_value::<CapabilitiesModel>(value) else { continue };
        let id = model.id.trim();
        // A model that makes pictures is no agent's to run.
        if model.image_generation || id.is_empty() || models.iter().any(|m| m.id == id) {
            continue;
        }
        let wires: Vec<PillRouterWire> = once(model.wires.iter().filter_map(|w| wire_of(w)));
        // Served over HTTP too, a slug is a model of its own there (the
        // gateway names it as pill-router does): never split.
        if wires == [PillRouterWire::AntigravityGrant] {
            if let Some((base, efforts)) = grant_model(&Value::String(id.to_owned())).filter(|(base, _)| base != id) {
                leased_slugs.push((base, efforts, model.available));
                continue;
            }
        }
        // One that never reaches the gateway ([`gateway_unreachable`]; none
        // shipped now) is no harness pill-router can serve, whatever it
        // recommends. A model it
        // recommends for none but those is left out: an empty list would
        // open it to every harness of its maker, not close it.
        let recommended: Vec<String> = once(model.recommended_harnesses.iter().map(|h| harness_id(h)).filter(|h| !h.is_empty()));
        let harnesses: Vec<String> = recommended.iter().filter(|h| !gateway_unreachable(h)).cloned().collect();
        if !recommended.is_empty() && harnesses.is_empty() {
            continue;
        }
        // Known efforts alone, least first, `ultra` and `persistent` kept;
        // its default is one it offers. A default with no efforts beside it
        // says nothing of the rest: none, so the record falls back to the
        // model's family's instead of offering that one alone.
        let said = pill_proto::api::known_efforts(model.efforts.iter().map(String::as_str));
        let efforts = if said.is_empty() { said } else { pill_proto::api::known_efforts(said.iter().chain(&model.default_effort).map(String::as_str)) };
        // Known speeds alone, canonical and slowest first: `["standard"]`
        // kept as said (known to run at `standard` alone), none for none
        // said (not known). Its default speed is kept for the catalog
        // alone: never put on a pick, nor added to its speeds.
        let speeds = pill_proto::api::known_speeds(model.speeds.iter().map(String::as_str));
        let default_speed = model.default_speed.as_deref().and_then(pill_proto::catalog::normalize_speed).map(str::to_owned);
        let tier_kinds = tier_kinds_of(&model);
        models.push(PillRouterModel {
            id: id.to_owned(),
            aliases: once(model.aliases.iter().map(|a| a.trim().to_owned()).filter(|a| !a.is_empty() && a != id)),
            wires,
            harnesses,
            available: model.available,
            http_tools_supported: model.http_tools_supported,
            enabled: true,
            efforts,
            speeds,
            default_speed,
            input: model.input.as_ref().and_then(input_of),
            tier_kinds,
        });
    }
    // Antigravity's models its grant broker leases, whether it leases now
    // or not (a passing `available: false` never drops them, nor the
    // member's switch of them): one listed among its models too gains the
    // leased wire and Antigravity; one listed only here is added, available
    // as the broker is. Each goes by its base name with its efforts beside
    // it ([`grant_model`]), as Antigravity's models do on its own account:
    // `gemini-4-neon-high` and `gemini-4-neon-low` are `gemini-4-neon` at
    // `low` and `high`, and a turn names the slug for its effort to the
    // broker (`harness_route::model_named_for`).
    //
    // Whether it can serve the base now: any of its leased slugs can (one
    // effort out of capacity leaves the others), whatever came first. The
    // broker's own `available` says only whether it leases at all: it is
    // a model's only where nothing else said anything of that model.
    let broker = &said.grant_brokers.antigravity;
    let from_slugs = leased_slugs.into_iter().map(|(id, efforts, available)| (id, efforts, available, true));
    let from_broker = broker.models.iter().filter_map(|value| grant_model(value).map(|(id, efforts)| (id, efforts, broker.available, false)));
    for (id, efforts, available, per_model) in from_slugs.chain(from_broker) {
        if let Some(listed) = models.iter_mut().find(|m| m.id == id) {
            if per_model {
                listed.available |= available;
            }
            if !listed.wires.contains(&PillRouterWire::AntigravityGrant) && listed.wires.len() < PILL_ROUTER_LIST_MOST {
                listed.wires.push(PillRouterWire::AntigravityGrant);
            }
            if !listed.harnesses.is_empty() && !listed.harnesses.iter().any(|h| h == "antigravity") && listed.harnesses.len() < PILL_ROUTER_LIST_MOST {
                listed.harnesses.push("antigravity".to_owned());
            }
            listed.efforts = pill_proto::api::known_efforts(listed.efforts.iter().chain(&efforts).map(String::as_str));
            continue;
        }
        if models.len() >= PILL_ROUTER_MODELS_MOST {
            continue;
        }
        models.push(PillRouterModel {
            id,
            aliases: Vec::new(),
            wires: vec![PillRouterWire::AntigravityGrant],
            harnesses: vec!["antigravity".to_owned()],
            available,
            http_tools_supported: false,
            enabled: true,
            efforts,
            speeds: Vec::new(),
            default_speed: None,
            input: None,
            tier_kinds: Vec::new(),
        });
    }
    // Codex Security: Codex's models on the Responses API, never one
    // Antigravity's, Google's or Gemini's (the owner's anti-ban rule).
    crate::codex_security::pill_router_models(&mut models, true);
    let version = said.version.as_ref().and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map(str::to_owned);
    Probed {
        status: PillRouterStatus {
            ok: true,
            checked_at: 0,
            version,
            data_plane_protected: said.auth.as_ref().map(|auth| auth.data_plane_protected),
            antigravity_broker: broker.available,
            capabilities_endpoint: true,
            grant_feedback_usage: feedback_usage_version(&said.grant_feedback_usage),
            cause: None,
            sound: sound_of(&said.sound),
        },
        models,
    }
}

/// The version of usage reports `/v1/capabilities` says its grant broker
/// takes: a whole number (above `u32::MAX` read as it); 0 for anything
/// else (left out, a boolean, a string, a fraction, a negative number).
fn feedback_usage_version(said: &Value) -> u32 {
    said.as_u64().map_or(0, |v| u32::try_from(v).unwrap_or(u32::MAX))
}

/// The Sound MCP server `/v1/capabilities` names: of the version this hub
/// speaks, at a plain path of pill-router's own
/// ([`PillRouterSound::checked`]). None for anything else (left out,
/// malformed, a later version, another address): fail closed.
fn sound_of(said: &Value) -> Option<PillRouterSound> {
    PillRouterSound::deserialize(said).ok()?.checked()
}

/// One model Antigravity's grant broker names (its id, or an object with
/// one and, where it says them, its `efforts`): its base name and the
/// efforts it is offered at, in [`pill_proto::catalog::EFFORT_ORDER`]. A
/// Gemini slug with an effort after its last dash
/// ([`pill_proto::catalog::split_effort`], as the hub reads Antigravity's
/// own models) is its base at that effort; an id with none is its own base,
/// as is any other maker's model (`gpt-oss-120b-medium` is a model, never
/// `gpt-oss-120b` at `medium`). None where it names no id.
fn grant_model(value: &Value) -> Option<(String, Vec<String>)> {
    let (id, said) = match value {
        Value::String(id) => (id.trim(), Vec::new()),
        other => {
            let id = other.get("id").and_then(Value::as_str).map(str::trim).unwrap_or_default();
            let said: Vec<&str> = other.get("efforts").and_then(Value::as_array).map(|all| all.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            (id, said)
        }
    };
    if id.is_empty() {
        return None;
    }
    let gemini = id.get(..7).is_some_and(|head| head.eq_ignore_ascii_case("gemini-"));
    let (base, effort) = if gemini { pill_proto::catalog::split_effort(id) } else { (id, None) };
    Some((base.to_owned(), pill_proto::api::known_efforts(said.into_iter().chain(effort))))
}

/// A pill-router from before `/v1/capabilities`: `/healthz` must answer,
/// then `/v1/models` says what it routes.
async fn fallback(client: &Https, root: &str, key: Option<&str>) -> Probed {
    let health = match get(client, &format!("{root}/healthz"), None).await {
        Err(why) => return Probed::failed(why, false),
        Ok(answer) if !answer.ok() => return Probed::failed(format!("pill-router answered {} at /healthz", answer.status), false),
        Ok(answer) => answer,
    };
    let version = serde_json::from_slice::<Value>(&health.body)
        .ok()
        .and_then(|v| v.get("version").and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map(str::to_owned));
    let listed = match get(client, &format!("{root}/v1/models"), key).await {
        Err(why) => return Probed::failed(why, false),
        Ok(answer) if answer.refused() => {
            return Probed::refused(if key.is_some() { "pill-router rejected the API key at /v1/models" } else { "pill-router requires an API key for /v1/models" }, false);
        }
        Ok(answer) if !answer.ok() => return Probed::failed(format!("pill-router answered {} at /v1/models", answer.status), false),
        Ok(answer) => answer,
    };
    let Some(data) = serde_json::from_slice::<Value>(&listed.body).ok().and_then(|v| v.get("data").and_then(Value::as_array).cloned()) else {
        return Probed::failed("pill-router answered /v1/models with JSON the hub cannot read", false);
    };
    let mut models: Vec<PillRouterModel> = Vec::new();
    for entry in data {
        let Some(id) = entry.get("id").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()) else { continue };
        if models.len() >= PILL_ROUTER_MODELS_MOST || models.iter().any(|m| m.id == id) {
            continue;
        }
        let (wires, harnesses) = inferred(id);
        models.push(PillRouterModel {
            id: id.to_owned(),
            aliases: Vec::new(),
            wires,
            harnesses: harnesses.iter().map(|h| (*h).to_owned()).collect(),
            available: true,
            http_tools_supported: true,
            enabled: true,
            efforts: Vec::new(),
            // Before `/v1/capabilities`: no speed is known.
            speeds: Vec::new(),
            default_speed: None,
            input: None,
            tier_kinds: Vec::new(),
        });
    }
    // From before `/v1/capabilities`: what it serves Codex Security is not
    // known, so nothing (the owner's anti-ban rule fails closed).
    crate::codex_security::pill_router_models(&mut models, false);
    Probed {
        status: PillRouterStatus {
            ok: true,
            checked_at: 0,
            version,
            // It answered with no key: its model endpoints are open. With
            // one, whether it needs one is not known.
            data_plane_protected: if key.is_some() { None } else { Some(false) },
            antigravity_broker: false,
            capabilities_endpoint: false,
            grant_feedback_usage: 0,
            cause: None,
            sound: None,
        },
        models,
    }
}

/// The wires a model a pill-router from before `/v1/capabilities` lists is
/// served in, and the harnesses it is meant for, by its maker's family.
pub fn inferred(id: &str) -> (Vec<PillRouterWire>, &'static [&'static str]) {
    use PillRouterWire::*;
    match pill_proto::catalog::model_family(id) {
        Some("claude") => (vec![Anthropic, OpenaiChat], &["claude-code", "opencode", "pi"]),
        Some("codex" | "openai" | "gpt") => (vec![OpenaiResponses, OpenaiChat], &["codex", "opencode", "pi"]),
        Some("gemini") => (vec![AntigravityGrant, OpenaiChat], &["antigravity", "opencode", "pi"]),
        // Meta's models: Muse Code sends OpenAI's Responses API alone.
        Some("muse") => (vec![OpenaiResponses, OpenaiChat], &["muse", "opencode", "pi"]),
        _ => (vec![OpenaiChat], &["opencode", "pi"]),
    }
}

// ------------------------------------------------------------ the syncer

/// How the syncer paces its looks: [`Pace::DEFAULT`] in the hub, shorter
/// in tests.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Pace {
    /// The wait after a look that found pill-router answering, refusing its
    /// key, or not connected and on ([`REFRESH_EVERY`]).
    pub(crate) refresh_every: Duration,
    /// The wait before the one retry of a look at a pill-router that
    /// answered last time ([`TRANSIENT_RETRY_WAIT`]).
    pub(crate) transient_retry_wait: Duration,
    /// The wait after the first unreachable look in a row
    /// ([`RETRY_BACKOFF_BASE`]), doubled for each one after it.
    pub(crate) retry_backoff_base: Duration,
    /// The longest wait while it stays unreachable ([`RETRY_BACKOFF_MAX`]).
    pub(crate) retry_backoff_max: Duration,
}

impl Pace {
    pub(crate) const DEFAULT: Pace = Pace {
        refresh_every: REFRESH_EVERY,
        transient_retry_wait: TRANSIENT_RETRY_WAIT,
        retry_backoff_base: RETRY_BACKOFF_BASE,
        retry_backoff_max: RETRY_BACKOFF_MAX,
    };

    /// The wait after the `streak`th unreachable look in a row (the first
    /// is 1; 0 is taken as 1): the base, doubled for each one after the
    /// first, never more than the most.
    pub(crate) fn retry_wait(&self, streak: u32) -> Duration {
        let doublings = streak.saturating_sub(1).min(31);
        self.retry_backoff_base.saturating_mul(1u32 << doublings).min(self.retry_backoff_max)
    }
}

/// The hub's wait after the `streak`th unreachable look in a row:
/// 10 s, 20 s, 40 s, then 60 s on.
pub fn next_retry_wait(streak: u32) -> Duration {
    Pace::DEFAULT.retry_wait(streak)
}

/// What one look came to, for how long the syncer waits before the next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SyncOutcome {
    /// pill-router answered as it should.
    Ok,
    /// pill-router refused for its key (401 or 403).
    KeyNeeded,
    /// pill-router did not answer as it should, for anything but its key.
    Unreachable,
    /// Not connected, or switched off: nothing was looked at.
    Idle,
    /// Changed while it was looked at: nothing kept, looked at again now.
    Changed,
}

/// The pill-router a look was of: its address, and the key the hub held
/// for it (whether, and which version). Another one is another streak.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Looked {
    url: String,
    has_key: bool,
    key_version: Option<u64>,
}

/// The run of unreachable looks in a row at one pill-router, and the wait
/// it calls for.
#[derive(Debug, Default)]
pub(crate) struct Backoff {
    streak: u32,
    last: Option<Looked>,
}

impl Backoff {
    /// The wait before the next look, after one that came to `outcome`
    /// looking at `looked`. A look at another pill-router than the last
    /// (another address or key, or none) starts a new streak; anything
    /// but an unreachable one ends it.
    pub(crate) fn after(&mut self, outcome: SyncOutcome, looked: Option<Looked>, pace: &Pace) -> Duration {
        if looked != self.last {
            self.streak = 0;
            self.last = looked;
        }
        match outcome {
            SyncOutcome::Changed => {
                self.streak = 0;
                Duration::ZERO
            }
            SyncOutcome::Ok | SyncOutcome::KeyNeeded | SyncOutcome::Idle => {
                self.streak = 0;
                pace.refresh_every
            }
            SyncOutcome::Unreachable => {
                self.streak = self.streak.saturating_add(1);
                pace.retry_wait(self.streak)
            }
        }
    }
}

/// Not answered as it should, for anything but its key: worth one more
/// look soon. A refusal for its key never is.
fn transient(probed: &Probed) -> bool {
    !probed.status.ok && probed.status.data_plane_protected != Some(true)
}

/// The workspace's pill-router as it is connected now, and the key the hub
/// holds for it ([`connected`]).
pub(crate) struct Connected {
    pub router: PillRouter,
    /// The key and its version, kept for `router`'s address. None where the
    /// record says the hub holds none (one left in the store is never sent),
    /// and where the one held was not given for that address
    /// ([`Keys::try_pill_router_key`]).
    pub key: Option<(Zeroizing<String>, u64)>,
}

/// pill-router's address and its key, read as one: no change of the two is
/// under way meanwhile ([`Keys::pill_router_change`]). None where none is
/// connected; one switched off is said as it is. Never called by what holds
/// `pill_router_change` already, which would wait for itself.
pub(crate) async fn connected(record: &Record, keys: &Keys) -> Result<Option<Connected>, RecordError> {
    let _unchanging = keys.pill_router_change.read().await;
    // On the short readers: a change waits for this.
    let Some(router) = record.read_fast(|store| Ok(store.find::<Workspace>(WORKSPACE_KEY)?.and_then(|ws| ws.pill_router))).await? else { return Ok(None) };
    let key = if router.has_key { keys.pill_router_key(&router.url) } else { None };
    Ok(Some(Connected { router, key }))
}

/// `text` as the record keeps it: trimmed, with no control characters, at
/// most `most` characters; none where nothing is left (as
/// `hub.pill_router_synced` keeps it).
fn kept_text(text: &Option<String>, most: usize) -> Option<String> {
    text.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(|t| t.chars().filter(|c| !c.is_control()).take(most).collect())
}

/// Whether a look that found pill-router unreachable as `next` says is the
/// one the record keeps as `kept` already: both failed, alike in all the
/// record keeps of a failure. When it was looked at, and what a failed look
/// keeps from the last answer (the usage reports its grant broker takes,
/// and whether it leases Antigravity's account), are passed over.
fn same_unreachable(kept: &PillRouterStatus, next: &PillRouterStatus) -> bool {
    !kept.ok
        && !next.ok
        && kept.data_plane_protected == next.data_plane_protected
        && kept.capabilities_endpoint == next.capabilities_endpoint
        && kept.version == kept_text(&next.version, 80)
        && kept.cause == kept_text(&next.cause, 300)
}

/// Looks at the workspace's pill-router while it is connected and on, and
/// keeps what it found: as it starts, when woken ([`Syncer::start`]'s
/// wake), every [`REFRESH_EVERY`], and sooner while it is unreachable
/// ([`RETRY_BACKOFF_BASE`] doubling to [`RETRY_BACKOFF_MAX`]). One look at
/// a time: a wake while one runs is one more look after it, however many
/// came.
pub struct Syncer {
    record: Record,
    keys: Arc<Keys>,
    clock: Arc<dyn Clock>,
    wake: Arc<Notify>,
    seq: AtomicU64,
    pace: Pace,
}

impl Syncer {
    /// Starts the syncer: the wake to look now, and its task.
    pub fn start(record: Record, keys: Arc<Keys>, clock: Arc<dyn Clock>) -> (Arc<Notify>, tokio::task::JoinHandle<()>) {
        Syncer::start_paced(record, keys, clock, Pace::DEFAULT)
    }

    /// [`Syncer::start`], paced as `pace` says.
    pub(crate) fn start_paced(record: Record, keys: Arc<Keys>, clock: Arc<dyn Clock>, pace: Pace) -> (Arc<Notify>, tokio::task::JoinHandle<()>) {
        let wake = Arc::new(Notify::new());
        let syncer = Syncer { record, keys, clock, wake: wake.clone(), seq: AtomicU64::new(0), pace };
        (wake, tokio::spawn(async move { syncer.run().await }))
    }

    async fn run(self) {
        let mut backoff = Backoff::default();
        loop {
            let (outcome, looked) = self.once().await;
            let wait = backoff.after(outcome, looked, &self.pace);
            // A wake first: one asked for while that look ran (or a change
            // that ended it) is the next look, made at once.
            tokio::select! {
                biased;
                _ = self.wake.notified() => {}
                _ = tokio::time::sleep(wait) => {}
            }
        }
    }

    /// pill-router as the record has it, while it is connected and on, and
    /// the key the hub holds for it with its version (none where the record
    /// says it holds none: a key left in the store is never sent).
    async fn current(&self) -> Option<(PillRouter, Option<(Zeroizing<String>, u64)>)> {
        let now = connected(&self.record, &self.keys).await.ok()??;
        now.router.enabled.then_some((now.router, now.key))
    }

    /// pill-router as the record has it now, while it is still connected
    /// and on as `looked` was: the same address, and the same key (or
    /// none). None where it changed.
    async fn still_current(&self, looked: &Looked) -> Option<PillRouter> {
        let (now, now_key) = self.current().await?;
        (now.url == looked.url && now.has_key == looked.has_key && now_key.map(|(_, v)| v) == looked.key_version).then_some(now)
    }

    /// One look, kept where pill-router is still as it was looked at: what
    /// it came to, and what it was of.
    async fn once(&self) -> (SyncOutcome, Option<Looked>) {
        let Some((pr, key)) = self.current().await else { return (SyncOutcome::Idle, None) };
        let looked = Looked { url: pr.url.clone(), has_key: pr.has_key, key_version: key.as_ref().map(|(_, v)| *v) };
        let key = key.as_ref().map(|(value, _)| value.as_str());
        let mut probed = probe(&pr.url, key).await;
        // It answered last time and does not now: once more, a moment
        // later, before it is said to be unreachable (a restart takes
        // seconds). A change meanwhile (woken, and another address, switched
        // off or disconnected, a key put or let go) ends the wait, and
        // nothing is looked at again here. A wake with nothing changed (one
        // asked for while it was looked at, or a second ask) neither cuts
        // the wait short nor starts it over: the look after it is that ask's.
        if pr.status.as_ref().is_some_and(|s| s.ok) && transient(&probed) {
            let grace = tokio::time::sleep_until(tokio::time::Instant::now() + self.pace.transient_retry_wait);
            tokio::pin!(grace);
            loop {
                tokio::select! {
                    biased;
                    _ = &mut grace => break,
                    _ = self.wake.notified() => {
                        if self.still_current(&looked).await.is_none() {
                            return (SyncOutcome::Changed, Some(looked));
                        }
                    }
                }
            }
            if self.still_current(&looked).await.is_none() {
                return (SyncOutcome::Changed, Some(looked));
            }
            probed = probe(&pr.url, key).await;
        }
        // Changed while it was looked at (another address, switched off or
        // disconnected, a key put or let go): what was found is of the one
        // before, and never kept. Looked at again as it is now.
        let Some(now_pr) = self.still_current(&looked).await else {
            return (SyncOutcome::Changed, Some(looked));
        };
        let outcome = if probed.status.ok {
            SyncOutcome::Ok
        } else if probed.status.data_plane_protected == Some(true) {
            SyncOutcome::KeyNeeded
        } else {
            SyncOutcome::Unreachable
        };
        // Unreachable just as the record has it already (the same cause, and
        // all else the same): nothing is kept, so a pill-router that stays
        // down writes nothing new each look while it is still looked at
        // soon. Its first failure, another cause, and recovery are kept.
        if outcome == SyncOutcome::Unreachable && now_pr.status.as_ref().is_some_and(|kept| same_unreachable(kept, &probed.status)) {
            return (outcome, Some(looked));
        }
        let n = self.seq.fetch_add(1, Ordering::Relaxed);
        let id = format!("pill-router-synced:{}:{n}", self.clock.now());
        // The address looked at, and whether the key was sent: the record
        // keeps nothing of a look at a pill-router changed between here and
        // there.
        let command = Command::HubPillRouterSynced(HubPillRouterSynced { status: probed.status, models: probed.models, url: Some(pr.url.clone()), has_key: Some(pr.has_key) });
        if let Err(err) = self.record.hub(id, command).await {
            eprintln!("pill-hub: what pill-router answered was not kept: {err}");
        }
        (outcome, Some(looked))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A request a stub was sent: its path, and its `authorization`.
    #[derive(Clone, Debug, PartialEq)]
    pub(crate) struct Seen {
        pub path: String,
        pub authorization: Option<String>,
    }

    /// A stand-in pill-router: each path answered as given, any other with
    /// 404, and what it was sent.
    pub(crate) struct Stub {
        pub url: String,
        seen: Arc<Mutex<Vec<Seen>>>,
    }

    impl Stub {
        pub(crate) fn seen(&self) -> Vec<Seen> {
            self.seen.lock().unwrap().clone()
        }

        pub(crate) fn paths(&self) -> Vec<String> {
            self.seen().into_iter().map(|s| s.path).collect()
        }
    }

    /// A route: its path, the status and extra headers it answers with,
    /// and its body.
    pub(crate) type Route = (&'static str, u16, &'static str, Vec<u8>);

    pub(crate) async fn stub(routes: Vec<Route>) -> Stub {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let noted = seen.clone();
        let routes = Arc::new(routes);
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else { return };
                let (noted, routes) = (noted.clone(), routes.clone());
                tokio::spawn(async move {
                    let mut read = Vec::new();
                    let mut chunk = [0u8; 4096];
                    while !read.windows(4).any(|w| w == b"\r\n\r\n") {
                        let Ok(n) = stream.read(&mut chunk).await else { return };
                        if n == 0 {
                            return;
                        }
                        read.extend_from_slice(&chunk[..n]);
                    }
                    let head = String::from_utf8_lossy(&read).into_owned();
                    let path = head.split_whitespace().nth(1).unwrap_or_default().to_owned();
                    let authorization = head.lines().find_map(|l| l.split_once(':').filter(|(n, _)| n.eq_ignore_ascii_case("authorization")).map(|(_, v)| v.trim().to_owned()));
                    noted.lock().unwrap().push(Seen { path: path.clone(), authorization: authorization.clone() });
                    // A route for a path asked with a bearer (`/v1/models|Bearer k`)
                    // before the path's own.
                    let keyed = authorization.as_deref().map(|a| format!("{path}|{a}"));
                    let (status, extra, body) = routes
                        .iter()
                        .find(|(p, ..)| keyed.as_deref() == Some(*p))
                        .or_else(|| routes.iter().find(|(p, ..)| *p == path))
                        .map(|(_, s, e, b)| (*s, *e, b.clone()))
                        .unwrap_or((404, "", b"{}".to_vec()));
                    let head = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n{extra}\r\n", body.len());
                    let _ = stream.write_all(head.as_bytes()).await;
                    let _ = stream.write_all(&body).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        Stub { url, seen }
    }

    pub(crate) fn capabilities() -> Value {
        json!({
            "service": "pill-router",
            "version": "0.2.0",
            "auth": { "data_plane_protected": true },
            "wires": ["anthropic", "openai_responses", "openai_chat", "antigravity_grant", "quantum_wire"],
            "grant_brokers": { "antigravity": { "available": true, "active_accounts": 2, "models": ["gemini-4-neon", { "id": "gemini-4-flash" }] } },
            "models": [
                { "id": "claude-opus-5-5", "aliases": ["opus", "claude-opus-5-5", "opus"], "available": true, "http_tools_supported": true, "wires": ["anthropic", "openai_chat", "quantum_wire"], "recommended_harnesses": ["Claude Code", "opencode", "pi"] },
                { "id": "gpt-6-sol", "available": false, "http_tools_supported": true, "wires": ["openai_responses", "openai_chat"], "recommended_harnesses": ["codex", "opencode"] },
                { "id": "gemini-4-neon", "wires": ["antigravity_grant", "openai_chat"], "recommended_harnesses": ["agy", "opencode"] },
                { "id": "gemini-nano-banana-3", "image_generation": true, "wires": ["openai_chat"] },
                { "id": 7 },
            ],
        })
    }

    fn body(value: Value) -> Vec<u8> {
        serde_json::to_vec(&value).unwrap()
    }

    /// `/v1/capabilities` read whole: its models with their wires (a wire
    /// this hub does not know passed over) and harnesses (by id), a
    /// picture-making model left out, the grant broker's own models added,
    /// and the key sent as a bearer.
    #[tokio::test]
    async fn capabilities_are_read_and_a_picture_model_is_left_out() {
        let router = stub(vec![("/v1/capabilities", 200, "", body(capabilities()))]).await;
        let probed = probe(&router.url, Some(" sk-router ")).await;
        assert_eq!(router.seen(), vec![Seen { path: "/v1/capabilities".into(), authorization: Some("Bearer sk-router".into()) }]);
        let status = &probed.status;
        assert!(status.ok && status.capabilities_endpoint && status.antigravity_broker && status.cause.is_none(), "{status:?}");
        assert_eq!((status.version.as_deref(), status.data_plane_protected), (Some("0.2.0"), Some(true)));
        let ids: Vec<&str> = probed.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["claude-opus-5-5", "gpt-6-sol", "gemini-4-neon", "gemini-4-flash"]);
        let claude = &probed.models[0];
        assert_eq!(claude.aliases, ["opus"]);
        assert_eq!(claude.wires, [PillRouterWire::Anthropic, PillRouterWire::OpenaiChat]);
        assert_eq!(claude.harnesses, ["claude-code", "opencode", "pi"]);
        assert!(claude.available && claude.http_tools_supported && claude.enabled);
        assert!(!probed.models[1].available, "out of quota now, still listed");
        assert_eq!(probed.models[2].harnesses, ["antigravity", "opencode"]);
        assert_eq!(probed.models[3].wires, [PillRouterWire::AntigravityGrant]);
        // Codex Security runs Codex's OpenAI model on the Responses API, and
        // never a Gemini one Antigravity's broker leases.
        assert_eq!(probed.models[1].harnesses, ["codex", "opencode", "codex-security"]);
        assert!(probed.models.iter().filter(|m| m.id.starts_with("gemini")).all(|m| !m.harnesses.iter().any(|h| h == "codex-security")));
        // At its address with `/v1` given, looked at from above it.
        let probed = probe(&format!("{}/v1", router.url), None).await;
        assert!(probed.status.ok);
        assert_eq!(router.seen().last().unwrap(), &Seen { path: "/v1/capabilities".into(), authorization: None });
    }

    /// Refused for its key at `/v1/capabilities`: said so, and nothing else
    /// is asked (never `/v1/models` in its stead).
    #[tokio::test]
    async fn a_refusal_for_the_key_is_said_and_never_falls_back() {
        for (status, key, cause) in [(401, None, "pill-router requires an API key"), (403, Some("sk-wrong"), "pill-router rejected the API key"), (401, Some("sk-wrong"), "pill-router rejected the API key")] {
            let router = stub(vec![("/v1/capabilities", status, "", b"{}".to_vec()), ("/healthz", 200, "", b"{}".to_vec()), ("/v1/models", 200, "", body(json!({ "data": [{ "id": "x" }] })))]).await;
            let probed = probe(&router.url, key).await;
            assert_eq!(router.paths(), ["/v1/capabilities"], "{status}");
            let s = &probed.status;
            assert!(!s.ok && s.capabilities_endpoint && s.data_plane_protected == Some(true), "{s:?}");
            assert_eq!(s.cause.as_deref(), Some(cause));
            assert!(probed.models.is_empty());
            let said = serde_json::to_string(&probed.status).unwrap();
            assert!(!said.contains("sk-wrong"), "{said}");
        }
    }

    /// A pill-router from before `/v1/capabilities` (404, 405, 501 there):
    /// its health, then its models, each one's wires and harnesses read
    /// from its family. The key goes to `/v1/models` alone.
    #[tokio::test]
    async fn an_older_pill_router_falls_back_to_its_health_and_models() {
        let models = body(json!({ "object": "list", "data": [{ "id": "claude-sonnet-5-5" }, { "id": "gpt-6-sol" }, { "id": "gemini-4-neon" }, { "id": "muse-spark-1.3" }, { "id": "glm-5" }, { "id": "glm-5" }, { "nope": 1 }] }));
        for status in [404, 405, 501] {
            let router = stub(vec![("/v1/capabilities", status, "", b"{}".to_vec()), ("/healthz", 200, "", body(json!({ "status": "ok", "version": "0.1.11" }))), ("/v1/models", 200, "", models.clone())]).await;
            let probed = probe(&router.url, Some("sk-router")).await;
            assert_eq!(router.paths(), ["/v1/capabilities", "/healthz", "/v1/models"], "{status}");
            let seen = router.seen();
            assert_eq!(seen[1].authorization, None, "never the key to /healthz");
            assert_eq!(seen[2].authorization.as_deref(), Some("Bearer sk-router"));
            let s = &probed.status;
            assert!(s.ok && !s.capabilities_endpoint && !s.antigravity_broker && s.cause.is_none(), "{s:?}");
            assert_eq!((s.version.as_deref(), s.data_plane_protected), (Some("0.1.11"), None), "with a key sent, whether it needs one is not known");
            use PillRouterWire::*;
            let read: Vec<(&str, Vec<PillRouterWire>, Vec<String>)> = probed.models.iter().map(|m| (m.id.as_str(), m.wires.clone(), m.harnesses.clone())).collect();
            let h = |list: &[&str]| list.iter().map(|x| (*x).to_owned()).collect::<Vec<_>>();
            assert_eq!(
                read,
                vec![
                    ("claude-sonnet-5-5", vec![Anthropic, OpenaiChat], h(&["claude-code", "opencode", "pi"])),
                    ("gpt-6-sol", vec![OpenaiResponses, OpenaiChat], h(&["codex", "opencode", "pi"])),
                    ("gemini-4-neon", vec![AntigravityGrant, OpenaiChat], h(&["antigravity", "opencode", "pi"])),
                    ("muse-spark-1.3", vec![OpenaiResponses, OpenaiChat], h(&["muse", "opencode", "pi"])),
                    ("glm-5", vec![OpenaiChat], h(&["opencode", "pi"])),
                ]
            );
            assert!(probed.models.iter().all(|m| m.available && m.http_tools_supported && m.enabled));
        }
        // With no key, answered: its model endpoints are open.
        let router = stub(vec![("/healthz", 200, "", b"ok".to_vec()), ("/v1/models", 200, "", models)]).await;
        let probed = probe(&router.url, None).await;
        assert!(probed.status.ok && probed.status.version.is_none());
        assert_eq!(probed.status.data_plane_protected, Some(false));
    }

    /// The fallback's own refusals and failures: `/v1/models` refused for
    /// its key, `/healthz` not answering as it should.
    #[tokio::test]
    async fn an_older_pill_router_that_refuses_or_is_unhealthy_is_said() {
        let router = stub(vec![("/healthz", 200, "", b"{}".to_vec()), ("/v1/models", 401, "", b"{}".to_vec())]).await;
        let probed = probe(&router.url, None).await;
        let s = &probed.status;
        assert!(!s.ok && !s.capabilities_endpoint && s.data_plane_protected == Some(true), "{s:?}");
        assert!(s.cause.as_deref().is_some_and(|c| c.contains("requires an API key")), "{s:?}");
        let router = stub(vec![("/healthz", 503, "", b"{}".to_vec())]).await;
        let probed = probe(&router.url, Some("sk")).await;
        assert!(!probed.status.ok && probed.status.cause.as_deref() == Some("pill-router answered 503 at /healthz"));
        assert_eq!(router.paths(), ["/v1/capabilities", "/healthz"], "never /v1/models once unhealthy");
    }

    /// A redirect is never followed: the address it points at is never
    /// asked, and the key never goes there.
    #[tokio::test]
    async fn a_redirect_is_never_followed() {
        let elsewhere = stub(vec![("/v1/capabilities", 200, "", body(capabilities()))]).await;
        let location: &'static str = Box::leak(format!("location: {}/v1/capabilities\r\n", elsewhere.url).into_boxed_str());
        let router = stub(vec![("/v1/capabilities", 302, location, Vec::new())]).await;
        let probed = probe(&router.url, Some("sk-router")).await;
        assert!(!probed.status.ok, "{:?}", probed.status);
        assert!(probed.status.cause.as_deref().is_some_and(|c| c.contains("redirect")));
        assert!(elsewhere.seen().is_empty(), "the redirect's target was never asked");
    }

    /// Antigravity's broker models are always kept: while it leases nothing
    /// for now (available as it is), and merged into a model listed among
    /// the others that names neither the leased wire nor Antigravity.
    /// `/v1/capabilities` saying nothing of `auth`: whether its endpoints
    /// take no key is not known.
    #[tokio::test]
    async fn broker_models_are_always_merged_and_a_missing_auth_is_unknown() {
        let said = json!({
            "service": "pill-router",
            "grant_brokers": { "antigravity": { "available": false, "models": ["gemini-4-neon", "gemini-4-flash", { "id": "claude-opus-5-5" }] } },
            "models": [
                { "id": "gemini-4-neon", "wires": ["openai_chat"], "recommended_harnesses": ["opencode"] },
                { "id": "claude-opus-5-5", "wires": ["anthropic"] },
            ],
        });
        let router = stub(vec![("/v1/capabilities", 200, "", body(said))]).await;
        let probed = probe(&router.url, None).await;
        assert!(probed.status.ok && !probed.status.antigravity_broker);
        assert_eq!(probed.status.data_plane_protected, None, "no `auth` said");
        let by = |id: &str| probed.models.iter().find(|m| m.id == id).unwrap_or_else(|| panic!("{id} kept: {:?}", probed.models)).clone();
        let neon = by("gemini-4-neon");
        assert_eq!(neon.wires, [PillRouterWire::OpenaiChat, PillRouterWire::AntigravityGrant]);
        assert_eq!(neon.harnesses, ["opencode", "antigravity"]);
        let flash = by("gemini-4-flash");
        assert!(!flash.available, "the broker leases nothing now");
        assert_eq!((flash.wires.as_slice(), flash.harnesses.as_slice()), (&[PillRouterWire::AntigravityGrant][..], &["antigravity".to_owned()][..]));
        let claude = by("claude-opus-5-5");
        assert_eq!(claude.wires, [PillRouterWire::Anthropic, PillRouterWire::AntigravityGrant]);
        assert!(claude.harnesses.is_empty(), "naming none, it runs where its family says");
        // And Antigravity runs it too: the broker leases it.
        assert!(pill_proto::api::pill_router_model_runs_in("antigravity", &claude) && pill_proto::api::pill_router_model_runs_in("claude-code", &claude));
        assert_eq!(probed.models.len(), 3);
    }

    /// Not there, not pill-router, unreadable or too large: said, with no
    /// models.
    #[tokio::test]
    async fn what_is_not_pill_router_or_cannot_be_read_is_said() {
        // Nothing listening.
        let gone = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", gone.local_addr().unwrap());
        drop(gone);
        let probed = probe(&url, Some("sk-router")).await;
        assert!(!probed.status.ok && probed.status.cause.as_deref() == Some("pill-router could not be reached at its address"), "{:?}", probed.status);
        // Another service.
        let other = stub(vec![("/v1/capabilities", 200, "", body(json!({ "service": "not-it", "models": [{ "id": "x" }] })))]).await;
        let probed = probe(&other.url, None).await;
        assert!(!probed.status.ok && probed.models.is_empty() && probed.status.cause.as_deref().is_some_and(|c| c.contains("not pill-router")));
        // Not JSON.
        let broken = stub(vec![("/v1/capabilities", 200, "", b"<html>".to_vec())]).await;
        assert!(!probe(&broken.url, None).await.status.ok);
        // Larger than 2 MiB.
        let mut big = capabilities();
        big["padding"] = Value::String("x".repeat(BODY_MOST));
        let large = stub(vec![("/v1/capabilities", 200, "", body(big))]).await;
        let probed = probe(&large.url, None).await;
        assert!(!probed.status.ok && probed.status.cause.as_deref().is_some_and(|c| c.contains("larger than 2 MiB")), "{:?}", probed.status);
        // Any other answer.
        let odd = stub(vec![("/v1/capabilities", 500, "", b"{}".to_vec())]).await;
        assert_eq!(probe(&odd.url, None).await.status.cause.as_deref(), Some("pill-router answered 500 at /v1/capabilities"));
    }

    /// A TLS server at 127.0.0.1 that shows a certificate for that address
    /// (`CA:FALSE`, a subjectAltName naming it) signed by itself, which no
    /// system trusts; it answers nothing past the handshake.
    pub(crate) async fn untrusted_tls() -> String {
        use rustls::pki_types::pem::PemObject;
        use rustls::pki_types::{CertificateDer, PrivateKeyDer};
        static MADE: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("pill-router-tls-{}-{}", std::process::id(), MADE.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        let (key, certificate, config) = (dir.join("key.pem"), dir.join("cert.pem"), dir.join("req.cnf"));
        std::fs::write(
            &config,
            "[req]\ndistinguished_name = dn\nx509_extensions = ext\nprompt = no\n\
             [dn]\nCN = a stand-in pill-router\n\
             [ext]\nbasicConstraints = critical,CA:FALSE\nkeyUsage = critical,digitalSignature\n\
             extendedKeyUsage = serverAuth\nsubjectAltName = IP:127.0.0.1,DNS:localhost\n",
        )
        .unwrap();
        let made = std::process::Command::new("openssl")
            .args(["req", "-x509", "-nodes", "-days", "2", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-config"])
            .arg(&config)
            .arg("-keyout")
            .arg(&key)
            .arg("-out")
            .arg(&certificate)
            .output()
            .expect("the openssl program makes the certificate");
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        let chain = CertificateDer::pem_file_iter(&certificate).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
        let key = PrivateKeyDer::from_pem_file(&key).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let config = rustls::ServerConfig::builder_with_provider(provider).with_safe_default_protocol_versions().unwrap().with_no_client_auth().with_single_cert(chain, key).unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("https://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { return };
                let acceptor = acceptor.clone();
                tokio::spawn(async move {
                    let _ = acceptor.accept(stream).await;
                });
            }
        });
        url
    }

    /// A certificate the hub does not trust is said as that, in words: never
    /// as an address with nothing there, nor an answer that could not be
    /// read.
    #[tokio::test]
    async fn an_untrusted_certificate_is_said_as_a_tls_failure() {
        let url = untrusted_tls().await;
        let probed = probe(&url, Some("sk-router")).await;
        let s = &probed.status;
        assert!(!s.ok && probed.models.is_empty(), "{s:?}");
        let cause = s.cause.as_deref().unwrap_or_default();
        assert!(cause.contains("not trusted (UnknownIssuer)") && cause.contains("and restart the hub"), "says what to do: {cause}");
        assert!(cause.len() <= 240 && plain_enough(cause), "{cause}");
        assert!(!cause.contains("could not be reached") && !cause.contains("could not be read"), "{cause}");
        assert!(!cause.contains("sk-router"), "{cause}");
        // Nothing listening is still said as before.
        let gone = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("https://{}", gone.local_addr().unwrap());
        drop(gone);
        assert_eq!(probe(&url, None).await.status.cause.as_deref(), Some("pill-router could not be reached at its address"));
    }

    /// Whether `said` reads as the app's plain words (`plainWords` in
    /// `client/app/src/shell/refusals.ts`): no code spans, brackets, `::`,
    /// `a.b` or `a_b` names, and none of the words it takes for a
    /// developer's.
    pub(crate) fn plain_enough(said: &str) -> bool {
        if said.chars().any(|c| "`{}<>[]".contains(c)) || said.contains("::") {
            return false;
        }
        let words: Vec<&str> = said.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.')).collect();
        let named = |w: &&str| {
            let lower = w.trim_end_matches('.').to_ascii_lowercase();
            let joined = |sep: char| lower.split_once(sep).is_some_and(|(a, b)| !a.is_empty() && a.chars().all(|c| c.is_ascii_lowercase()) && b.starts_with(|c: char| c.is_ascii_lowercase() || c == '_'));
            joined('.') || joined('_') || ["error", "errno", "panic", "serde", "json", "unwrap", "rpc"].contains(&lower.as_str())
        };
        !words.iter().any(named)
    }

    /// Each class of TLS failure said in one short sentence of its own: what
    /// is wrong and what to do, at most 240 characters and in plain words.
    /// Only an untrusted certificate is told to trust a CA, and to restart
    /// the hub after; anything else is rustls's words, cut to 220.
    #[test]
    fn each_tls_failure_is_said_in_a_short_plain_sentence_of_its_own() {
        use rustls::{CertificateError, Error as Tls};
        let why = |error: Tls| pill_gateway::tls::handshake_failure(&error).expect("a TLS failure");
        let name = Tls::InvalidCertificate(CertificateError::NotValidForNameContext {
            expected: rustls::pki_types::ServerName::try_from("router.example").unwrap(),
            presented: vec!["DNS:elsewhere.example".into(), "IP:10.0.0.1".into()],
        });
        let cases = [
            (why(Tls::InvalidCertificate(CertificateError::UnknownIssuer)), "not trusted (UnknownIssuer)"),
            (why(name), "does not match this address (NotValidForName)"),
            (why(Tls::InvalidCertificate(CertificateError::NotValidForName)), "does not match this address"),
            // webpki's own, which rustls has no variant for: as webpki says it.
            (why(ca_used_as_end_entity()), "is a CA certificate, not a server certificate"),
            (why(Tls::InvalidCertificate(CertificateError::Expired)), "expired or not yet valid"),
            (why(Tls::InvalidCertificate(CertificateError::NotValidYet)), "expired or not yet valid"),
            (why(Tls::InvalidMessage(rustls::InvalidMessage::InvalidContentType)), "did not speak TLS at this https:// address"),
            (why(Tls::InvalidCertificate(CertificateError::BadSignature)), "TLS handshake failed: invalid peer certificate: BadSignature"),
            (why(Tls::InvalidCertificate(CertificateError::ExpiredRevocationList)), "TLS handshake failed: invalid peer certificate: ExpiredRevocationList"),
        ];
        for (why, says) in &cases {
            let said = tls_refused(why);
            assert!(said.contains(says), "{why} → {said}");
            assert!(said.len() <= 240 && plain_enough(&said), "{why} → {said} ({} characters)", said.len());
            let trusts = said.contains("add its CA");
            assert_eq!(trusts, said.contains("and restart the hub"), "{said}");
            assert_eq!(trusts, why.contains("UnknownIssuer"), "only an untrusted certificate is told to trust a CA: {said}");
            assert!(said.starts_with("pill-router"), "{said}");
        }
        // Anything else, however long: rustls's words, cut at a character.
        let long = format!("invalid peer certificate: {}", "é".repeat(400));
        let said = tls_refused(&long);
        assert!(said.len() <= 220 && said.starts_with("pill-router's TLS handshake failed: invalid peer certificate: é"), "{said}");
        assert!(!plain_enough("account.add failed") && !plain_enough("bad <host>") && !plain_enough("an error") && plain_enough(&tls_refused("UnknownIssuer")));
    }

    /// A CA's certificate (`basicConstraints = critical,CA:TRUE`, for
    /// `router.example`, good until 2126) that `openssl req -x509` made.
    const A_CA_CERTIFICATE: &str = "MIIBbjCCARSgAwIBAgIBATAKBggqhkjOPQQDAjAYMRYwFAYDVQQDDA1hIHN0YW5kLWluIENBMCAXDTI2MTIxNzA5MTkyOVoYDzIxMjYxMTIzMDkxOTI5WjAYMRYwFAYDVQQDDA1hIHN0YW5kLWluIENBMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEVN6KSL9eeTldxUvoLW85Xi2D/+Hld9MwHcbqWCMPFmXDByzOIP1NfAZatsemEcivYzYB/0QnmmGM8M1k4PRUP6NNMEswDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4EFgQUlSN9GXgA6EJDlLQdGcoMNYxAH/cwGQYDVR0RBBIwEIIOcm91dGVyLmV4YW1wbGUwCgYIKoZIzj0EAwIDSAAwRQIgP9+FRBDWrM3X/4aZMc873LFAA5zwpQxvdWa65b+gM28CIQCxt2FtJgxjXW72BhcxGL3thQxC0mbhxKADVhH10Imbng==";

    /// What rustls's own verifier says of a CA's certificate shown as the
    /// server's: webpki's `CaUsedAsEndEntity`, which rustls has no variant
    /// for, as it comes out of a handshake.
    fn ca_used_as_end_entity() -> rustls::Error {
        use base64::Engine as _;
        use rustls::client::danger::ServerCertVerifier as _;
        use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
        let der = CertificateDer::from(base64::engine::general_purpose::STANDARD.decode(A_CA_CERTIFICATE).unwrap());
        let mut roots = rustls::RootCertStore::empty();
        roots.add(der.clone()).unwrap();
        let verifier = rustls::client::WebPkiServerVerifier::builder_with_provider(Arc::new(roots), Arc::new(rustls::crypto::ring::default_provider()))
            .build()
            .unwrap();
        // A moment in the certificate's life, so only its being a CA's is wrong.
        let now = UnixTime::since_unix_epoch(std::time::Duration::from_secs(1_800_000_000));
        let error = verifier.verify_server_cert(&der, &[], &ServerName::try_from("router.example").unwrap(), &[], now).unwrap_err();
        assert!(
            matches!(&error, rustls::Error::InvalidCertificate(rustls::CertificateError::Other(other)) if format!("{:?}", other.0) == "CaUsedAsEndEntity"),
            "{error:?}"
        );
        error
    }

    /// A certificate for another address that gives many long names, one of
    /// them holding "expired": cut at 300 bytes by the gateway, the names go
    /// and the class stays, so it is said as a certificate for another
    /// address, never as one expired, nor in rustls's words.
    #[test]
    fn a_certificate_for_another_address_with_many_long_names_is_still_said_as_one() {
        use rustls::{CertificateError, Error as Tls};
        let presented = vec![
            "DNS:expired-proxy.internal.example.com".to_owned(),
            "DNS:UnknownIssuer-and-CaUsedAsEndEntity.example.com".to_owned(),
            "DNS:a-rather-long-name-for-the-first-load-balancer.internal.example.com".to_owned(),
            "DNS:a-rather-long-name-for-the-second-load-balancer.internal.example.com".to_owned(),
            "DNS:a-rather-long-name-for-the-third-load-balancer.internal.example.com".to_owned(),
            "IP:10.0.0.1".to_owned(),
        ];
        let error = Tls::InvalidCertificate(CertificateError::NotValidForNameContext {
            expected: rustls::pki_types::ServerName::try_from("router.example").unwrap(),
            presented,
        });
        let why = pill_gateway::tls::handshake_failure(&error).expect("a TLS failure");
        assert!(why.len() <= 300, "{} bytes: {why}", why.len());
        assert!(why.starts_with(pill_gateway::tls::NOT_FOR_THIS_ADDRESS) && why.contains("(NotValidForName)"), "{why}");
        assert!(why.contains("expired-proxy") && why.contains("CaUsedAsEndEntity.example"), "the names that fit are kept: {why}");
        let said = tls_refused(&why);
        assert_eq!(said, tls_refused("NotValidForName"), "{why}");
        assert!(said.contains("does not match this address (NotValidForName)"), "{said}");
        assert!(!said.contains("expired") && !said.contains("handshake failed") && !said.contains("add its CA"), "{said}");
        assert!(said.len() <= 240 && plain_enough(&said), "{said}");
        // Even with the class itself cut off, how the words start says it.
        let cut = &why[..pill_gateway::tls::NOT_FOR_THIS_ADDRESS.len()];
        assert_eq!(tls_refused(&format!("{cut} (it names DNS:expired.example)")), said);
    }

    /// `/v1/capabilities`' `input` block (`routing/multimodal-input`), as
    /// pill-router serves it: canonical modalities, its limits, MIME lists
    /// and tiers kept (`document` read as `pdf`, unknown words and each
    /// tier's `advertised` hint passed over); a block of another shape is
    /// as none, never the model's loss; an older pill-router's model, with
    /// none, has none.
    #[test]
    fn a_capabilities_model_carries_its_input() {
        let said = json!({
            "service": "pill-router",
            "models": [
                { "id": "claude-opus-5-5", "wires": ["anthropic"], "input": {
                    "modalities": ["text", "image", "pdf", "file"],
                    "limits": { "inline_max_bytes": 50331648 },
                    "tiers": [
                        { "kind": "subscription", "provider": "claude_code", "modalities": ["text", "image", "pdf", "file"], "advertised": ["image"], "source": "probe" },
                        { "kind": "api", "provider": "api:openai_chat", "dialect": "openai_chat", "modalities": ["text", "image"], "source": "static" }
                    ]
                } },
                { "id": "gemini-4-neon", "wires": ["openai_chat"], "input": {
                    "modalities": ["video", "Document", "audio", "text", "image", "hologram", 7],
                    "limits": { "inline_max_bytes": 0, "max_parts": 8 },
                    "mime": { "audio": ["audio/wav", "Audio/MPEG"], "text": ["text/plain"], "smell": ["x/y"], "pdf": "application/pdf" },
                    "tiers": [{ "kind": "api", "provider": "api:gemini", "dialect": "gemini_native", "modalities": ["text", "image", "pdf", "audio", "video"], "source": "a-later-source" }, "not a tier"]
                } },
                { "id": "odd-input", "wires": ["openai_chat"], "input": "everything" },
                { "id": "empty-input", "wires": ["openai_chat"], "input": {} },
                { "id": "odd-modalities", "wires": ["openai_chat"], "input": { "modalities": "image", "limits": { "inline_max_bytes": 1 } } },
                { "id": "said-none", "wires": ["openai_chat"], "input": { "modalities": [] } },
                { "id": "null-input", "wires": ["openai_chat"], "input": null },
                { "id": "glm-5.3", "wires": ["openai_chat"] },
            ],
        });
        let probed = from_capabilities(&body(said));
        assert!(probed.status.ok, "{:?}", probed.status);
        let by = |id: &str| probed.models.iter().find(|m| m.id == id).unwrap_or_else(|| panic!("{id} kept")).clone();
        let opus = by("claude-opus-5-5").input.unwrap();
        assert_eq!(opus.modalities, ["text", "image", "pdf"]);
        assert_eq!(opus.limits, pill_proto::PillRouterInputLimits { inline_max_bytes: Some(50_331_648), max_parts: None });
        assert!(opus.mime.is_empty());
        assert_eq!(opus.tiers.len(), 2);
        assert_eq!((opus.tiers[0].kind.as_str(), opus.tiers[0].provider.as_str(), opus.tiers[0].dialect.as_deref(), opus.tiers[0].source.as_str()), ("subscription", "claude_code", None, "probe"));
        assert_eq!(opus.tiers[0].modalities, ["text", "image", "pdf"], "`file` passed over; `advertised` never read");
        assert_eq!(opus.tiers[1].dialect.as_deref(), Some("openai_chat"));
        assert!(!serde_json::to_string(&opus).unwrap().contains("advertised"));
        let neon = by("gemini-4-neon").input.unwrap();
        assert_eq!(neon.modalities, ["text", "image", "pdf", "audio", "video"]);
        assert_eq!(neon.limits, pill_proto::PillRouterInputLimits { inline_max_bytes: None, max_parts: Some(8) }, "a limit of 0 says none");
        assert_eq!(neon.mime, std::collections::BTreeMap::from([("audio".to_owned(), vec!["audio/wav".to_owned(), "audio/mpeg".to_owned()])]));
        assert_eq!((neon.tiers.len(), neon.tiers[0].source.as_str()), (1, "a-later-source"));
        assert!(neon.takes("video") && !neon.takes("file"));
        // Of another shape, null, naming no list of modalities, or not
        // said: none (as an older pill-router), the model kept.
        for id in ["odd-input", "null-input", "empty-input", "odd-modalities", "glm-5.3"] {
            assert_eq!(by(id).input, None, "{id}");
        }
        // An empty list is a word: it takes nothing beside text.
        let none = by("said-none").input.unwrap();
        assert!(none.modalities.is_empty() && !none.takes("image"));
    }

    /// `/v1/capabilities` naming a model's speeds (pill-router `2e4d0bf`):
    /// known ones alone, canonical and slowest first; `["standard"]` kept as
    /// known standard-only; none (an older router, or no known target) is
    /// not known; its `default_speed` read for the catalog, never added to
    /// its speeds nor applied.
    #[test]
    fn a_capabilities_model_carries_its_speeds_and_never_applies_its_default() {
        let probed = from_capabilities(&body(json!({ "service": "pill-router", "models": [
            { "id": "gpt-6-sol", "wires": ["openai_responses"], "speeds": ["ultrafast", "standard", "priority", "turbo"], "default_speed": "fast" },
            { "id": "gemini-4-neon", "wires": ["openai_chat"], "speeds": ["standard"], "default_speed": "standard" },
            { "id": "kimi-k3", "wires": ["openai_chat"] },
            { "id": "odd", "wires": ["openai_chat"], "speeds": ["turbo"], "default_speed": "turbo" },
        ] })));
        assert!(probed.status.ok, "{:?}", probed.status);
        let by = |id: &str| probed.models.iter().find(|m| m.id == id).unwrap().clone();
        let sol = by("gpt-6-sol");
        assert_eq!(sol.speeds, ["standard", "fast", "ultrafast"]);
        assert_eq!(sol.default_speed.as_deref(), Some("fast"), "kept for the catalog");
        assert_eq!(pill_proto::api::clamp_speed(None, &sol.speeds), None, "a pick naming no speed runs at standard whatever the default");
        let neon = by("gemini-4-neon");
        assert_eq!((neon.speeds.as_slice(), neon.default_speed.as_deref()), (&["standard".to_owned()][..], Some("standard")));
        let kimi = by("kimi-k3");
        assert!(kimi.speeds.is_empty() && kimi.default_speed.is_none(), "none said: not known");
        let odd = by("odd");
        assert!(odd.speeds.is_empty() && odd.default_speed.is_none(), "no known speed");
    }

    /// `/v1/capabilities` naming a model's efforts (and its default): known
    /// ones kept, least first, `ultra` and `persistent` among them; a model
    /// naming none, from an older pill-router, has none here (the record
    /// falls back to its family's).
    #[test]
    fn a_capabilities_model_carries_its_efforts() {
        let said = json!({
            "service": "pill-router",
            "models": [
                { "id": "gpt-6.3-astra", "wires": ["openai_responses"], "efforts": ["persistent", "low", "medium", "high", "xhigh", "max", "ultra", "turbo"], "default_effort": "medium" },
                { "id": "kimi-k3", "wires": ["openai_chat"], "efforts": ["high", "low"], "default_effort": "medium" },
                { "id": "glm-5.3", "wires": ["openai_chat"] },
                { "id": "deepseek-v4.1-flash", "wires": ["openai_chat"], "efforts": [] },
                // A default alone: no list, so none (the family's apply).
                { "id": "glm-5.1", "wires": ["openai_chat"], "default_effort": "high" },
                { "id": "qwen4-max", "wires": ["openai_chat"], "efforts": [], "default_effort": "medium" },
                { "id": "odd-model", "wires": ["openai_chat"], "efforts": ["turbo"], "default_effort": "high" },
            ],
        });
        let probed = from_capabilities(&body(said));
        assert!(probed.status.ok, "{:?}", probed.status);
        let by = |id: &str| probed.models.iter().find(|m| m.id == id).unwrap().clone();
        assert_eq!(by("gpt-6.3-astra").efforts, ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);
        assert_eq!(by("kimi-k3").efforts, ["low", "medium", "high"], "its default is one it offers");
        assert!(by("glm-5.3").efforts.is_empty());
        assert!(by("deepseek-v4.1-flash").efforts.is_empty());
        for id in ["glm-5.1", "qwen4-max", "odd-model"] {
            assert!(by(id).efforts.is_empty(), "{id}: a default with no known efforts beside it is no list");
        }
    }

    /// `/v1/capabilities` saying where a model is served from: its
    /// `tier_kinds` where present (even empty), in order; only where absent
    /// (an older pill-router), its `input.tiers[].kind`.
    #[test]
    fn a_capabilities_model_carries_its_tier_kinds() {
        let tiers = |kinds: &[&str]| json!({ "modalities": ["text"], "tiers": kinds.iter().map(|k| json!({ "kind": k, "provider": "p", "modalities": ["text"], "source": "static" })).collect::<Vec<_>>() });
        let said = json!({
            "service": "pill-router",
            "models": [
                { "id": "claude-opus-5-5", "wires": ["anthropic"], "tier_kinds": ["subscription", "api"], "input": tiers(&["subscription", "api"]) },
                { "id": "gpt-6.1", "wires": ["openai_responses"], "tier_kinds": ["api", "subscription", "API"] },
                { "id": "kimi-k3", "wires": ["openai_chat"], "tier_kinds": ["bogus", "api"] },
                { "id": "none-now", "wires": ["openai_chat"], "tier_kinds": [], "input": tiers(&["api"]) },
                { "id": "older", "wires": ["openai_chat"], "input": tiers(&["api", "subscription", "api"]) },
                { "id": "oldest", "wires": ["openai_chat"] },
            ],
        });
        let probed = from_capabilities(&body(said));
        assert!(probed.status.ok, "{:?}", probed.status);
        let by = |id: &str| {
            let m = probed.models.iter().find(|m| m.id == id).unwrap();
            (m.tier_kinds.clone(), m.api_backed(), m.subscription_backed())
        };
        let kinds = |k: &[&str]| k.iter().map(|k| (*k).to_owned()).collect::<Vec<_>>();
        assert_eq!(by("claude-opus-5-5"), (kinds(&["subscription", "api"]), true, true));
        assert_eq!(by("gpt-6.1"), (kinds(&["api", "subscription"]), true, true), "in the route's order, each once");
        assert_eq!(by("kimi-k3"), (kinds(&["api"]), true, false), "known kinds alone");
        assert_eq!(by("none-now"), (Vec::new(), false, false), "present and empty (none set up) is the word, never the input's");
        assert_eq!(by("older"), (kinds(&["api", "subscription"]), true, true), "an older pill-router: by its input's tiers");
        assert_eq!(by("oldest"), (Vec::new(), false, false));
    }

    /// Antigravity's grant broker listing a model once per effort: each
    /// Gemini slug goes on its base name, its efforts beside it in order,
    /// merged into the base the other models list; an id with no effort is
    /// its own base as before; an object may name its efforts; another
    /// maker's model is never split.
    #[test]
    fn effort_suffixed_grant_models_go_by_their_base_name_with_their_efforts() {
        let said = json!({
            "service": "pill-router",
            "grant_brokers": { "antigravity": { "available": true, "models": [
                "gemini-4-neon-high", "gemini-4-neon-low", { "id": "gemini-4-neon-medium" }, "gemini-4-neon-high",
                "gemini-4-flash",
                { "id": "gemini-3.1-pro", "efforts": ["high", "turbo"] }, "gemini-3.1-pro-low",
                "gpt-oss-120b-medium",
                "gemini-4-hydrogen-xhigh", "gemini-4-hydrogen-low",
                "gemini-3.8-flash-high",
            ] } },
            "models": [
                { "id": "gemini-4-neon", "wires": ["openai_chat"], "recommended_harnesses": ["opencode"] },
                // Served over HTTP: a model of its own, never split.
                { "id": "surplus-gemini-3.8-flash-high", "wires": ["openai_chat"] },
                { "id": "gemini-3.8-flash-high", "wires": ["openai_chat", "antigravity_grant"], "recommended_harnesses": ["opencode"] },
                // In the leased wire alone: the broker's, by base name.
                { "id": "gemini-4-argon-high", "wires": ["antigravity_grant"], "available": false },
                { "id": "gemini-4-neon-low", "wires": ["antigravity_grant"] },
            ],
        });
        let probed = from_capabilities(&body(said));
        assert!(probed.status.ok && probed.status.antigravity_broker, "{:?}", probed.status);
        let ids: Vec<&str> = probed.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(
            ids,
            ["gemini-4-neon", "surplus-gemini-3.8-flash-high", "gemini-3.8-flash-high", "gemini-4-argon", "gemini-4-flash", "gemini-3.1-pro", "gpt-oss-120b-medium", "gemini-4-hydrogen", "gemini-3.8-flash"],
            "each base once, no row twice"
        );
        let by = |id: &str| probed.models.iter().find(|m| m.id == id).unwrap().clone();
        let neon = by("gemini-4-neon");
        assert_eq!(neon.wires, [PillRouterWire::OpenaiChat, PillRouterWire::AntigravityGrant]);
        assert_eq!(neon.harnesses, ["opencode", "antigravity"]);
        assert_eq!(neon.efforts, ["low", "medium", "high"]);
        let flash = by("gemini-4-flash");
        assert!(flash.efforts.is_empty() && flash.wires == [PillRouterWire::AntigravityGrant] && flash.available);
        assert_eq!(by("gemini-3.1-pro").efforts, ["low", "high"]);
        assert!(by("gpt-oss-120b-medium").efforts.is_empty());
        assert_eq!(by("gemini-4-hydrogen").efforts, ["low", "xhigh"]);
        // HTTP-wired slugs are left as pill-router names them.
        let surplus = by("surplus-gemini-3.8-flash-high");
        assert!(surplus.efforts.is_empty() && surplus.wires == [PillRouterWire::OpenaiChat]);
        let http = by("gemini-3.8-flash-high");
        assert!(http.efforts.is_empty() && http.wires == [PillRouterWire::OpenaiChat, PillRouterWire::AntigravityGrant], "{http:?}");
        assert_eq!(by("gemini-3.8-flash").efforts, ["high"]);
        // A single effort is one all the same; available as it was listed.
        let argon = by("gemini-4-argon");
        assert_eq!((argon.efforts.as_slice(), argon.available), (&["high".to_owned()][..], false));
        assert_eq!(argon.wires, [PillRouterWire::AntigravityGrant]);

        // Antigravity on pill-router is served the base name, and a turn on
        // it at an effort leases the slug for that effort.
        let mut pr = PillRouter { url: "http://127.0.0.1:8317".into(), enabled: true, has_key: false, status: Some(probed.status.clone()), models: Default::default() };
        for m in &probed.models {
            pr.models.insert(m.id.clone(), m.clone());
        }
        assert!(pill_proto::api::pill_router_serves(Some(&pr), "gemini-4-neon", "antigravity"));
        assert!(pill_proto::api::pill_router_serves(Some(&pr), "gemini-4-flash", "antigravity"));
        assert!(!pill_proto::api::pill_router_serves(Some(&pr), "gemini-4-neon-high", "antigravity"), "by its base name alone");
        // Read as the record writes it, so a field a row gains later never
        // breaks this test.
        let row: pill_proto::Model = serde_json::from_value(json!({ "name": "gemini-4-neon", "efforts": neon.efforts, "from_pill_router": true, "state": { "state": "up" }, "rev": 1, "created_rev": 1 })).unwrap();
        let leased = |effort: Option<&str>| crate::harness_route::model_named_for(Some("gemini-4-neon"), effort, "antigravity", &pill_proto::wire::TurnAuth::Account { grant: None }, Some(&row), None);
        assert_eq!(leased(Some("high")).as_deref(), Some("gemini-4-neon-high"));
        assert_eq!(leased(Some("low")).as_deref(), Some("gemini-4-neon-low"));
        assert_eq!(leased(None).as_deref(), Some("gemini-4-neon-high"), "high where none is chosen");
    }

    /// B130: a base Gemini model is available while any of its leased
    /// slugs is, whichever is listed first (`-high` out of capacity, `-low`
    /// not: available); with every slug out it is not, however the broker
    /// says it leases (its `available` is only a model's where nothing else
    /// said anything of that model).
    #[test]
    fn a_base_is_available_while_any_of_its_slugs_is_and_never_by_the_broker_alone() {
        let said = json!({
            "service": "pill-router",
            "grant_brokers": { "antigravity": { "available": true, "models": ["gemini-4-neon-high", "gemini-4-neon-low", "gemini-4-argon-high", "gemini-4-argon-low", "gemini-4-flash"] } },
            "models": [
                { "id": "gemini-4-neon-high", "wires": ["antigravity_grant"], "available": false },
                { "id": "gemini-4-neon-low", "wires": ["antigravity_grant"], "available": true },
                { "id": "gemini-4-argon-high", "wires": ["antigravity_grant"], "available": false },
                { "id": "gemini-4-argon-low", "wires": ["antigravity_grant"], "available": false },
            ],
        });
        let probed = from_capabilities(&body(said));
        let by = |id: &str| probed.models.iter().find(|m| m.id == id).unwrap_or_else(|| panic!("{id}")).clone();
        let neon = by("gemini-4-neon");
        assert!(neon.available, "-low can serve it: {neon:?}");
        assert_eq!(neon.efforts, ["low", "high"]);
        let argon = by("gemini-4-argon");
        assert!(!argon.available, "every slug out, the broker leasing never makes it so: {argon:?}");
        assert!(by("gemini-4-flash").available, "the broker's own, said of nothing else: as it is");
        // Listed the other way round: the same.
        let said = json!({
            "service": "pill-router",
            "grant_brokers": { "antigravity": { "available": false, "models": [] } },
            "models": [
                { "id": "gemini-4-neon-low", "wires": ["antigravity_grant"], "available": true },
                { "id": "gemini-4-neon-high", "wires": ["antigravity_grant"], "available": false },
            ],
        });
        assert!(from_capabilities(&body(said)).models.iter().find(|m| m.id == "gemini-4-neon").unwrap().available);
    }

    #[test]
    fn muse_code_is_kept_on_the_models_recommended_for_it() {
        let said = json!({
            "service": "pill-router",
            "models": [
                { "id": "gpt-6", "wires": ["openai_responses"], "recommended_harnesses": ["codex", "muse", "Muse Code", "opencode", "antigravity", "musecode"] },
                { "id": "muse-only", "wires": ["openai_chat"], "recommended_harnesses": ["muse", "Muse Code"] },
                { "id": "any-harness", "wires": ["openai_chat"], "recommended_harnesses": [] },
            ],
        });
        let probed = from_capabilities(&body(said));
        let by = |id: &str| probed.models.iter().find(|m| m.id == id).unwrap_or_else(|| panic!("{id}")).clone();
        // Muse Code reaches the gateway now: kept, once, by any of its names.
        assert_eq!(by("gpt-6").harnesses, ["codex", "muse", "opencode", "antigravity"]);
        assert_eq!(by("muse-only").harnesses, ["muse"]);
        // Recommended for none: still kept, open to every harness as before.
        assert!(by("any-harness").harnesses.is_empty());
    }

    #[test]
    fn wires_this_hub_does_not_know_are_passed_over() {
        assert_eq!(wire_of(" OpenAI_Chat "), Some(PillRouterWire::OpenaiChat));
        assert_eq!(wire_of("antigravity_grant"), Some(PillRouterWire::AntigravityGrant));
        assert_eq!(wire_of("gemini_native"), None);
    }

    /// `grant_feedback_usage` at the top of `/v1/capabilities`: the version
    /// of usage reports it takes, a whole number; 0 for a boolean, left
    /// out, said of the broker alone or anything else, which never fails
    /// the look. A router from before `/v1/capabilities` takes none.
    #[tokio::test]
    async fn grant_feedback_usage_is_read_from_capabilities() {
        let with = |key: Option<Value>, nested: Option<Value>| {
            let mut said = capabilities();
            if let Some(value) = key {
                said["grant_feedback_usage"] = value;
            }
            if let Some(value) = nested {
                said["grant_brokers"]["antigravity"]["grant_feedback_usage"] = value;
            }
            from_capabilities(&body(said)).status
        };
        for (key, nested, version) in [
            (Some(json!(1)), None, 1),
            (Some(json!(2)), None, 2),
            (Some(json!(0)), None, 0),
            (None, None, 0),
            (Some(json!(true)), None, 0),
            (Some(json!(false)), None, 0),
            (None, Some(json!(1)), 0),
            (Some(json!(0)), Some(json!(3)), 0),
            (Some(json!(2)), Some(json!(0)), 2),
            (Some(json!("1")), None, 0),
            (Some(json!(1.5)), None, 0),
            (Some(json!(-1)), None, 0),
            (Some(json!({ "v": 1 })), None, 0),
            (Some(json!(u64::MAX)), None, u32::MAX),
        ] {
            let status = with(key.clone(), nested.clone());
            assert!(status.ok && status.grant_feedback_usage == version, "{key:?} {nested:?}: {status:?}");
        }
        // A router from before `/v1/capabilities`: none.
        let old = stub(vec![("/v1/capabilities", 404, "", b"{}".to_vec()), ("/healthz", 200, "", body(json!({ "status": "ok" }))), ("/v1/models", 200, "", body(json!({ "data": [{ "id": "x" }] })))]).await;
        let status = probe(&old.url, None).await.status;
        assert!(status.ok && status.grant_feedback_usage == 0, "{status:?}");
    }

    /// `sound` at the top of `/v1/capabilities`: kept at version 1 and a
    /// plain path of the router's own, available or not; anything else is
    /// none, and never fails the look.
    #[test]
    fn sound_is_read_from_capabilities_or_left_out() {
        let with = |sound: Option<Value>| {
            let mut said = capabilities();
            if let Some(sound) = sound {
                said["sound"] = sound;
            }
            let status = from_capabilities(&body(said)).status;
            assert!(status.ok, "{status:?}");
            status.sound
        };
        let sound = |version: Value, mcp: &str, available: Value| Some(json!({ "version": version, "mcp": mcp, "available": available }));
        for available in [true, false] {
            assert_eq!(with(sound(json!(1), "/v1/mcp/sound", json!(available))), Some(PillRouterSound { version: 1, mcp: "/v1/mcp/sound".into(), available }));
        }
        assert_eq!(with(None), None);
        for wrong in [
            sound(json!(2), "/v1/mcp/sound", json!(true)),
            sound(json!(0), "/v1/mcp/sound", json!(true)),
            sound(json!("1"), "/v1/mcp/sound", json!(true)),
            sound(json!(1), "/v1/mcp/sound", json!("yes")),
            sound(json!(1), "https://evil.example/mcp", json!(true)),
            sound(json!(1), "//evil.example/mcp", json!(true)),
            sound(json!(1), "/v1/../admin", json!(true)),
            sound(json!(1), "/v1/mcp?x=1", json!(true)),
            sound(json!(1), "/v1/mcp#x", json!(true)),
            sound(json!(1), "/v1/ mcp", json!(true)),
            sound(json!(1), "", json!(true)),
            Some(json!({ "version": 1, "available": true })),
            Some(json!(true)),
            Some(Value::Null),
        ] {
            assert_eq!(with(wrong.clone()), None, "{wrong:?}");
        }
    }

    /// pill-router's own paths go after its address, one given with its
    /// `/v1` included.
    #[test]
    fn a_routers_paths_go_after_its_root() {
        for url in ["http://127.0.0.1:8317", "http://127.0.0.1:8317/", "http://127.0.0.1:8317/v1", "http://127.0.0.1:8317/v1/"] {
            assert_eq!(root_of(url), "http://127.0.0.1:8317", "{url}");
        }
        assert_eq!(root_of("https://box.example/router"), "https://box.example/router");
    }

    // ------------------------------------------------- the syncer, paced

    /// The hub's waits while pill-router stays unreachable: 10 s, 20 s, 40 s,
    /// then 60 s on, never overflowing however long the streak.
    #[test]
    fn the_retry_wait_doubles_from_ten_seconds_to_a_minute() {
        let secs: Vec<u64> = (1..=8).map(|streak| next_retry_wait(streak).as_secs()).collect();
        assert_eq!(secs, [10, 20, 40, 60, 60, 60, 60, 60]);
        assert_eq!(next_retry_wait(0), RETRY_BACKOFF_BASE, "no streak yet is the first wait");
        for streak in [31, 32, 33, 1_000, u32::MAX - 1, u32::MAX] {
            assert_eq!(next_retry_wait(streak), RETRY_BACKOFF_MAX, "{streak}");
        }
        assert_eq!(Pace::DEFAULT.refresh_every, Duration::from_secs(300));
        assert_eq!(Pace::DEFAULT.transient_retry_wait, Duration::from_secs(2));
    }

    fn looked(url: &str, key_version: Option<u64>) -> Option<Looked> {
        Some(Looked { url: url.to_owned(), has_key: key_version.is_some(), key_version })
    }

    /// The streak grows with each unreachable look at one pill-router, and
    /// ends with anything else: an answer, a refusal for its key, nothing
    /// connected, a change (looked at again at once), or a look at another
    /// address or key.
    #[test]
    fn the_backoff_streak_grows_while_unreachable_and_resets_on_anything_else() {
        use SyncOutcome::*;
        let pace = Pace::DEFAULT;
        let s = Duration::from_secs;
        let a = || looked("http://a", None);
        let mut b = Backoff::default();
        let waits: Vec<Duration> = (0..5).map(|_| b.after(Unreachable, a(), &pace)).collect();
        assert_eq!(waits, [s(10), s(20), s(40), s(60), s(60)]);
        for ended in [Ok, KeyNeeded] {
            assert!(b.after(Unreachable, a(), &pace) >= s(20), "a streak under way");
            assert_eq!(b.after(ended, a(), &pace), REFRESH_EVERY, "{ended:?}");
            assert_eq!(b.after(Unreachable, a(), &pace), s(10), "after {ended:?}, a new streak");
        }
        assert_eq!(b.after(Idle, None, &pace), REFRESH_EVERY);
        assert_eq!(b.after(Unreachable, a(), &pace), s(10));
        assert_eq!(b.after(Unreachable, a(), &pace), s(20));
        assert_eq!(b.after(Changed, a(), &pace), Duration::ZERO, "changed: at once");
        assert_eq!(b.after(Unreachable, a(), &pace), s(10));
        // Another address, or another key at the same one: a new streak.
        assert_eq!(b.after(Unreachable, a(), &pace), s(20));
        assert_eq!(b.after(Unreachable, looked("http://b", None), &pace), s(10));
        assert_eq!(b.after(Unreachable, looked("http://b", None), &pace), s(20));
        assert_eq!(b.after(Unreachable, looked("http://b", Some(1)), &pace), s(10));
        assert_eq!(b.after(Unreachable, looked("http://b", Some(2)), &pace), s(10));
        assert_eq!(b.after(Unreachable, looked("http://b", Some(2)), &pace), s(20));
    }

    /// A stand-in pill-router answering `/v1/capabilities` in the order
    /// given (200 with [`capabilities`], anything else with `{}`), then as
    /// `otherwise`, noting when it was asked.
    struct Scripted {
        url: String,
        hits: Arc<Mutex<Vec<std::time::Instant>>>,
    }

    impl Scripted {
        fn hits(&self) -> Vec<std::time::Instant> {
            self.hits.lock().unwrap().clone()
        }
    }

    async fn scripted(then: Vec<u16>, otherwise: u16) -> Scripted {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let hits: Arc<Mutex<Vec<std::time::Instant>>> = Arc::default();
        let noted = hits.clone();
        let then = Arc::new(then);
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else { return };
                let (noted, then) = (noted.clone(), then.clone());
                tokio::spawn(async move {
                    let mut read = Vec::new();
                    let mut chunk = [0u8; 4096];
                    while !read.windows(4).any(|w| w == b"\r\n\r\n") {
                        let Ok(n) = stream.read(&mut chunk).await else { return };
                        if n == 0 {
                            return;
                        }
                        read.extend_from_slice(&chunk[..n]);
                    }
                    let status = {
                        let mut hits = noted.lock().unwrap();
                        hits.push(std::time::Instant::now());
                        then.get(hits.len() - 1).copied().unwrap_or(otherwise)
                    };
                    let body = if status == 200 { body(capabilities()) } else { b"{}".to_vec() };
                    let head = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
                    let _ = stream.write_all(head.as_bytes()).await;
                    let _ = stream.write_all(&body).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        Scripted { url, hits }
    }

    /// A record with pill-router connected at `url` (no key, not looked at
    /// yet) and a syncer on it, paced as `pace` says.
    struct Syncing {
        record: Record,
        wake: Arc<Notify>,
        task: tokio::task::JoinHandle<()>,
        member: pill_proto::Actor,
        dir: std::path::PathBuf,
        _transcripts: crate::transcripts::Transcripts,
    }

    impl Drop for Syncing {
        fn drop(&mut self) {
            self.task.abort();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// Short waits, so each case runs in a moment; five minutes is never
    /// reached in a test.
    const TEST_PACE: Pace = Pace {
        refresh_every: Duration::from_secs(60),
        transient_retry_wait: Duration::from_millis(50),
        retry_backoff_base: Duration::from_millis(100),
        retry_backoff_max: Duration::from_millis(400),
    };

    async fn syncing(name: &str, url: &str, pace: Pace) -> Syncing {
        use crate::keys::Kek;
        static MADE: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("pill-router-syncer-{name}-{}-{}", std::process::id(), MADE.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let clock = Arc::new(crate::clock::ManualClock::at(1_800_000_000_000));
        let path = dir.join("record.db");
        let owner = crate::record::init(&path, "A workspace", "Its owner", clock.as_ref()).unwrap();
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let grouping = crate::transcripts::Grouping { every: Duration::from_millis(5), most: 1_000, backlog: 10_000 };
        let transcripts = crate::transcripts::Transcripts::open(&dir.join("transcripts.db"), grouping, crate::outbox::Outbox::with_bound(64), tx.clone()).unwrap();
        let record = Record::open(&path, transcripts.said().unwrap(), clock.clone(), tx, false, pill_proto::DEFAULT_REGISTRY_NUDGE_MS, pill_record::DEFAULT_BOARD_SWEEP_MS).unwrap();
        let keys = Arc::new(Keys::open_with_key(&dir.join("keys.db"), &dir.join("local.key"), Kek::random().unwrap()).unwrap());
        let member = pill_proto::Actor::Member { member: owner };
        apply(&record, &member, "connect", "pill_router.connect", json!({ "url": url, "verify": false })).await;
        let (wake, task) = Syncer::start_paced(record.clone(), keys, clock, pace);
        Syncing { record, wake, task, member, dir, _transcripts: transcripts }
    }

    async fn apply(record: &Record, actor: &pill_proto::Actor, id: &str, name: &str, args: Value) {
        let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap();
        record.apply(pill_proto::Envelope::new(id.to_owned(), actor.clone(), command)).await.unwrap_or_else(|err| panic!("{name}: {err:?}"));
    }

    /// What each look kept said (`hub.pill_router_synced`'s events), oldest
    /// first.
    async fn synced(record: &Record) -> Vec<Value> {
        use pill_record::RecordStore as _;
        let events = record.read(|store| store.events_since(pill_proto::Revision::ZERO)).await.unwrap();
        events.into_iter().filter(|e| e.kind == pill_proto::EventKind::PillRouterSynced).map(|e| e.detail).collect()
    }

    /// Waits for `done` to hold of what the looks kept, up to 5 s.
    async fn until_synced(record: &Record, what: &str, done: impl Fn(&[Value]) -> bool) -> Vec<Value> {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let said = synced(record).await;
            if done(&said) {
                return said;
            }
            assert!(std::time::Instant::now() < deadline, "timed out waiting for {what}: {said:?}");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    async fn until_hits(router: &Scripted, what: &str, n: usize) {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while router.hits().len() < n {
            assert!(std::time::Instant::now() < deadline, "timed out waiting for {what}: {} looks", router.hits().len());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    fn oks(said: &[Value]) -> Vec<bool> {
        said.iter().map(|d| d["ok"] == true).collect()
    }

    /// A pill-router that answered, failing one look (restarting): looked
    /// at once more a moment later, and still said to answer; never kept
    /// as unreachable.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_healthy_router_failing_once_is_retried_and_never_said_unreachable() {
        let router = scripted(vec![200, 503], 200).await;
        let s = syncing("transient", &router.url, TEST_PACE).await;
        until_synced(&s.record, "the first look", |said| said.len() == 1).await;
        s.wake.notify_one();
        let said = until_synced(&s.record, "the look after it", |said| said.len() == 2).await;
        assert_eq!(oks(&said), [true, true], "{said:?}");
        assert_eq!(said[1]["recovered"], false, "{said:?}");
        let hits = router.hits();
        assert_eq!(hits.len(), 3, "the failed look, retried once");
        assert!(hits[2] - hits[1] >= TEST_PACE.transient_retry_wait, "the retry waited");
        // Answered: the next look is five minutes (here, a minute) on.
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(router.hits().len(), 3);
        assert_eq!(synced(&s.record).await.len(), 2);
    }

    /// Failing the retry too: said to be unreachable, then looked at again
    /// soon (well before five minutes on) and, answering, said to have
    /// recovered.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_unreachable_router_is_looked_at_again_soon_and_recovers() {
        let router = scripted(vec![200, 503, 503], 200).await;
        let s = syncing("recovers", &router.url, TEST_PACE).await;
        until_synced(&s.record, "the first look", |said| said.len() == 1).await;
        s.wake.notify_one();
        let said = until_synced(&s.record, "it to recover", |said| said.len() == 3).await;
        assert_eq!(oks(&said), [true, false, true], "{said:?}");
        assert_eq!((said[1]["recovered"].clone(), said[2]["recovered"].clone()), (json!(false), json!(true)), "{said:?}");
        let hits = router.hits();
        assert_eq!(hits.len(), 4, "the look, its retry, and the one that found it back");
        let waited = hits[3] - hits[2];
        assert!(waited >= TEST_PACE.retry_backoff_base && waited < TEST_PACE.refresh_every, "{waited:?}");
    }

    /// Refused for its key: never retried, and never looked at again sooner
    /// than five minutes on (here, a minute).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_refusal_for_the_key_is_neither_retried_nor_looked_at_sooner() {
        let router = scripted(vec![200], 401).await;
        let s = syncing("key-needed", &router.url, TEST_PACE).await;
        until_synced(&s.record, "the first look", |said| said.len() == 1).await;
        s.wake.notify_one();
        let said = until_synced(&s.record, "the refusal", |said| said.len() == 2).await;
        assert_eq!(oks(&said), [true, false], "{said:?}");
        // Longer than the retry wait and the longest backoff in this pace.
        tokio::time::sleep(TEST_PACE.retry_backoff_max + Duration::from_millis(300)).await;
        assert_eq!(router.hits().len(), 2, "one look, never retried");
        assert_eq!(synced(&s.record).await.len(), 2);
        let pr = s.record.read(|store| Ok(store.find::<Workspace>(WORKSPACE_KEY)?.and_then(|ws| ws.pill_router))).await.unwrap().unwrap();
        assert_eq!(pr.status.and_then(|st| st.data_plane_protected), Some(true));
    }

    /// Unreachable and backing off, then moved to another address: looked
    /// at there at once (never waiting out the old wait), with a streak of
    /// its own.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_change_while_backing_off_is_looked_at_at_once_with_a_new_streak() {
        let pace = Pace { retry_backoff_base: Duration::from_millis(200), retry_backoff_max: Duration::from_secs(10), ..TEST_PACE };
        let (a, b) = (scripted(Vec::new(), 503).await, scripted(Vec::new(), 503).await);
        let s = syncing("changed", &a.url, pace).await;
        // Looks at 0, 200, 600 and 1400 ms: now waiting 1.6 s for the fifth.
        // The first is kept; the three after it failed just as it did, and
        // keep nothing.
        until_hits(&a, "four looks at the old address", 4).await;
        assert_eq!(oks(&synced(&s.record).await), [false], "one failure kept, however many looks found it");
        let changed = std::time::Instant::now();
        apply(&s.record, &s.member, "move", "pill_router.update", json!({ "url": b.url, "verify": false })).await;
        s.wake.notify_one();
        until_hits(&b, "two looks at the new address", 2).await;
        let hits = b.hits();
        assert!(hits[0] - changed < Duration::from_millis(1_000), "at once, not 1.6 s on: {:?}", hits[0] - changed);
        let second = hits[1] - hits[0];
        assert!(second >= pace.retry_backoff_base && second < Duration::from_millis(1_500), "a new streak's first wait, not the old one's 3.2 s: {second:?}");
        assert_eq!(a.hits().len(), 4, "the old address is never looked at again");
        // The new address's first failure is kept, its second (the same) not.
        assert_eq!(oks(&synced(&s.record).await), [false, false]);
    }

    /// pill-router as the record keeps it.
    async fn kept(record: &Record) -> PillRouter {
        record.read(|store| Ok(store.find::<Workspace>(WORKSPACE_KEY)?.and_then(|ws| ws.pill_router))).await.unwrap().unwrap()
    }

    /// A failure is the one kept already when all the record keeps of it is
    /// alike, its words as the record keeps them (trimmed, no control
    /// characters, 300 at most; a version 80): when it was looked at, and
    /// the usage reports and the grant broker kept from the last answer, are
    /// passed over.
    #[test]
    fn the_same_unreachable_look_is_told_apart_from_another() {
        let long = "x".repeat(400);
        let next = PillRouterStatus {
            ok: false,
            checked_at: 1,
            version: Some(format!("  {}\u{7}  ", "v".repeat(90))),
            data_plane_protected: Some(false),
            antigravity_broker: false,
            capabilities_endpoint: true,
            grant_feedback_usage: 0,
            cause: Some(format!(" pill-router\u{0} answered 503\n {long} ")),
            sound: None,
        };
        let kept = PillRouterStatus {
            checked_at: 99,
            grant_feedback_usage: 2,
            version: kept_text(&next.version, 80),
            cause: kept_text(&next.cause, 300),
            ..next.clone()
        };
        assert_eq!(kept.version.as_deref().map(|v| v.chars().count()), Some(80));
        assert_eq!(kept.cause.as_deref().map(|c| c.chars().count()), Some(300));
        assert!(same_unreachable(&kept, &next), "alike as kept");
        // A failed look keeps the last answer's word on the grant broker
        // (`hub.pill_router_synced`), whatever this one says.
        assert!(same_unreachable(&PillRouterStatus { antigravity_broker: true, ..kept.clone() }, &next), "the broker kept from the last answer");
        let unlike = [
            PillRouterStatus { cause: Some("pill-router answered 502 at /v1/capabilities".into()), ..next.clone() },
            PillRouterStatus { cause: None, ..next.clone() },
            PillRouterStatus { version: Some("0.3.0".into()), ..next.clone() },
            PillRouterStatus { ok: true, ..next.clone() },
            PillRouterStatus { data_plane_protected: None, ..next.clone() },
            PillRouterStatus { capabilities_endpoint: false, ..next.clone() },
        ];
        for other in unlike {
            assert!(!same_unreachable(&kept, &other), "{other:?}");
        }
        // Kept as answering: never the same failure.
        assert!(!same_unreachable(&PillRouterStatus { ok: true, ..kept.clone() }, &next));
        // None kept of words on either side is alike.
        let bare = PillRouterStatus { version: None, cause: None, ..next.clone() };
        assert!(same_unreachable(&bare, &PillRouterStatus { version: Some(" \t ".into()), ..bare.clone() }));
    }

    /// A healthy pill-router failing one look, with a wake asked for while
    /// it was looked at (nothing changed): the retry still waits out its
    /// moment, never made at once, and the router is never kept as
    /// unreachable. That ask is the retry's: no look after it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_pending_wake_never_cuts_the_retry_wait_short() {
        let pace = Pace { transient_retry_wait: Duration::from_millis(400), ..TEST_PACE };
        let router = scripted(vec![200, 503], 200).await;
        let s = syncing("pending-wake", &router.url, pace).await;
        until_synced(&s.record, "the first look", |said| said.len() == 1).await;
        s.wake.notify_one();
        until_hits(&router, "the failed look", 2).await;
        // Asked again, twice, while that look runs or waits to retry.
        s.wake.notify_one();
        tokio::time::sleep(Duration::from_millis(20)).await;
        s.wake.notify_one();
        let said = until_synced(&s.record, "the look after it", |said| said.len() == 2).await;
        assert_eq!(oks(&said), [true, true], "{said:?}");
        let hits = router.hits();
        assert_eq!(hits.len(), 3, "the failed look, retried once");
        assert!(hits[2] - hits[1] >= pace.transient_retry_wait, "the retry waited its whole moment: {:?}", hits[2] - hits[1]);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(router.hits().len(), 3, "no look after the retry");
        assert_eq!(synced(&s.record).await.len(), 2);
    }

    /// A healthy pill-router failing one look, then moved to another
    /// address while the retry waits: the wait ends at once, the old
    /// address is never retried, and the new one is looked at now.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_change_while_the_retry_waits_ends_the_wait_at_once() {
        let pace = Pace { transient_retry_wait: Duration::from_secs(5), ..TEST_PACE };
        let (a, b) = (scripted(vec![200, 503], 200).await, scripted(Vec::new(), 200).await);
        let s = syncing("changed-in-grace", &a.url, pace).await;
        until_synced(&s.record, "the first look", |said| said.len() == 1).await;
        s.wake.notify_one();
        until_hits(&a, "the failed look", 2).await;
        let changed = std::time::Instant::now();
        apply(&s.record, &s.member, "move", "pill_router.update", json!({ "url": b.url, "verify": false })).await;
        s.wake.notify_one();
        until_hits(&b, "the look at the new address", 1).await;
        let waited = b.hits()[0] - changed;
        assert!(waited < Duration::from_secs(2), "at once, not after the retry's {:?}: {waited:?}", pace.transient_retry_wait);
        let said = until_synced(&s.record, "the new address kept", |said| said.len() == 2).await;
        assert_eq!(oks(&said), [true, true], "{said:?}");
        assert_eq!(kept(&s.record).await.url, b.url);
        assert_eq!(a.hits().len(), 2, "the old address is never retried");
    }

    /// pill-router staying unreachable: its first failure is kept, and the
    /// same failure again keeps nothing, however many looks find it; another
    /// cause is kept, and so is its recovery.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_same_failure_again_is_never_kept_but_another_and_recovery_are() {
        let pace = Pace { retry_backoff_base: Duration::from_millis(20), retry_backoff_max: Duration::from_millis(50), ..TEST_PACE };
        let router = scripted(vec![503, 503, 503, 503, 503, 502, 502], 200).await;
        let s = syncing("dedup", &router.url, pace).await;
        // The fifth look under way: the four before it are done, and it
        // keeps nothing either.
        until_hits(&router, "five looks", 5).await;
        assert_eq!(oks(&synced(&s.record).await), [false], "five 503s, one kept");
        assert_eq!(kept(&s.record).await.status.and_then(|st| st.cause).as_deref(), Some("pill-router answered 503 at /v1/capabilities"));
        // The seventh under way: the first 502 is done, kept; the second not.
        until_hits(&router, "seven looks", 7).await;
        assert_eq!(oks(&synced(&s.record).await), [false, false], "another cause kept");
        assert_eq!(kept(&s.record).await.status.and_then(|st| st.cause).as_deref(), Some("pill-router answered 502 at /v1/capabilities"));
        let said = until_synced(&s.record, "it to recover", |said| said.len() == 3).await;
        assert_eq!(oks(&said), [false, false, true], "{said:?}");
        assert_eq!(said[2]["recovered"], true, "{said:?}");
        assert_eq!(router.hits().len(), 8);
        let status = kept(&s.record).await.status.unwrap();
        assert!(status.ok && status.cause.is_none(), "{status:?}");
    }

    /// A pill-router that leased Antigravity's account at its last answer,
    /// then unreachable: its first failure is kept, with the broker kept as
    /// that answer said it, and the same failure again keeps nothing (a
    /// failed look says no broker, which the record never takes from it).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_same_failure_after_a_broker_answer_is_kept_once() {
        let pace = Pace { retry_backoff_base: Duration::from_millis(20), retry_backoff_max: Duration::from_millis(50), ..TEST_PACE };
        let router = scripted(vec![200], 503).await;
        let s = syncing("broker-down", &router.url, pace).await;
        until_synced(&s.record, "the first look", |said| said.len() == 1).await;
        assert!(kept(&s.record).await.status.is_some_and(|st| st.ok && st.antigravity_broker), "it leases Antigravity's account");
        s.wake.notify_one();
        // The failed look, its retry (kept), and four more alike.
        until_hits(&router, "seven looks", 7).await;
        assert_eq!(oks(&synced(&s.record).await), [true, false], "one failure kept, however many looks found it");
        let status = kept(&s.record).await.status.unwrap();
        assert!(!status.ok && status.antigravity_broker, "the broker kept through the failure: {status:?}");
    }
}
