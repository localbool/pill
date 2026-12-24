//! The subscription providers the hub knows: data, not code.
//!
//! Each provider the hub can sign in and reach is described by one JSON
//! file in the repository's `providers/` folder: its id, the request format
//! its accounts speak, its address, how it is signed in (its public
//! installed-app OAuth client, scopes and token endpoint), the identity its
//! own client sends, how its limits are read, the models a new account of
//! it serves by default, and its plans. The files are built into the hub;
//! a file of the same name in `<hub data>/providers/` or in the folder
//! `PILL_HUB_PROVIDERS_DIR` names takes the place of a built-in one, and a
//! new name adds a provider. So a new provider, a new client version or a
//! new model is a data change.
//!
//! A descriptor holds no personal or project data: public endpoints,
//! public installed-app clients and version strings. An installed-app
//! client's "secret" (Google's says it is not confidential for installed
//! apps) is still kept out of the repository's files, so secret scanners
//! never stop a push: a descriptor with none is given it at load from
//! `PILL_HUB_<ID>_CLIENT_SECRET` (the id upper-cased, dashes as
//! underscores; `PILL_HUB_GOOGLE_ANTIGRAVITY_CLIENT_SECRET`), as the hub
//! runs, else as the hub was built (see [`client_secret_for`]). The client
//! secret is never shown: [`Providers::public`], the `providers.list` read,
//! leaves it out, and a descriptor's `Debug` does too.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, OnceLock, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::signed_in::Body;

/// The descriptors built into the hub.
const BUILT_IN: &[(&str, &str)] = &[
    ("claude.json", include_str!("../../../providers/claude.json")),
    ("codex.json", include_str!("../../../providers/codex.json")),
    ("google-antigravity.json", include_str!("../../../providers/google-antigravity.json")),
    ("muse.json", include_str!("../../../providers/muse.json")),
    ("opencode.json", include_str!("../../../providers/opencode.json")),
];

/// The installed-app client secrets given to the build (by the release
/// job, from its own secrets) for the built-in descriptors whose files
/// hold none.
const BUILT_SECRETS: &[(&str, Option<&str>)] = &[("google-antigravity", option_env!("PILL_HUB_GOOGLE_ANTIGRAVITY_CLIENT_SECRET"))];

/// The variable a provider's client secret is read from:
/// `PILL_HUB_GOOGLE_ANTIGRAVITY_CLIENT_SECRET` for `google-antigravity`.
pub fn client_secret_var(id: &str) -> String {
    let id: String = id.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_uppercase() } else { '_' }).collect();
    format!("PILL_HUB_{id}_CLIENT_SECRET")
}

/// The client secret for a descriptor whose file holds none: the hub's
/// environment's first, else the one it was built with. Empty is none.
pub fn client_secret_for(id: &str) -> Option<String> {
    let built = BUILT_SECRETS.iter().find(|(built, _)| *built == id).and_then(|(_, secret)| *secret);
    resolve_client_secret(std::env::var(client_secret_var(id)).ok().as_deref(), built)
}

/// The environment's value, trimmed, unless it is empty (a template that
/// passes an unset variable on): else the built one, trimmed. Empty is none.
fn resolve_client_secret(runtime: Option<&str>, built: Option<&str>) -> Option<String> {
    let given = |secret: Option<&str>| secret.map(str::trim).filter(|secret| !secret.is_empty()).map(str::to_owned);
    given(runtime).or_else(|| given(built))
}

/// Every variable a provider's client secret may be read from
/// (`PILL_HUB_<ID>_CLIENT_SECRET`): taken out of what a child of the hub
/// inherits, as the hub's own keys are.
pub fn scrub_client_secrets(command: &mut std::process::Command) {
    for (name, _) in std::env::vars_os() {
        if name.to_str().is_some_and(|name| name.starts_with("PILL_HUB_") && name.ends_with("_CLIENT_SECRET")) {
            command.env_remove(name);
        }
    }
}

/// Gives `descriptor` its client secret where its file holds none.
fn fill_client_secret(descriptor: &mut Descriptor) {
    let id = descriptor.id.clone();
    if let Some(oauth) = descriptor.oauth.as_mut().filter(|o| o.client_secret.is_none()) {
        oauth.client_secret = client_secret_for(&id);
    }
}

// Providers the hub no longer knows (Gemini CLI's own sign-in): a
// descriptor file naming one is left out, and the record drops the
// accounts an earlier hub kept on one when the hub starts.
use pill_proto::api::RETIRED_PROVIDERS as RETIRED;

/// A provider's OAuth client and endpoints.
#[derive(Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct OAuth {
    #[serde(default)]
    pub authorize_url: Option<String>,
    pub token_url: String,
    #[serde(default)]
    pub userinfo_url: Option<String>,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub client_secret: Option<String>,
    #[serde(default)]
    pub refresh_body: Body,
    /// The scope a renewal names, where the provider wants one.
    #[serde(default)]
    pub refresh_scope: Option<String>,
    #[serde(default)]
    pub pkce: bool,
    /// The loopback port the browser is sent back to.
    #[serde(default)]
    pub redirect_port: Option<u16>,
    #[serde(default)]
    pub extra_authorize: BTreeMap<String, String>,
    /// More hosts its token endpoint answers on.
    #[serde(default)]
    pub extra_token_hosts: Vec<String>,
    /// Where the browser is sent back to, where the provider names one
    /// (Claude's page that shows `code#state` to paste; Codex's
    /// `http://localhost:1455/auth/callback`). Left out: this machine, on
    /// `redirect_port`.
    #[serde(default)]
    pub redirect_uri: Option<String>,
    /// The issuer a return names (`iss`), where the provider names one.
    #[serde(default)]
    pub issuer: Option<String>,
    /// How the code is traded for tokens: a form (OAuth's own) or JSON
    /// (Claude's).
    #[serde(default = "form_body")]
    pub exchange_body: Body,
    /// Whether the trade names the flow's `state` too (Claude's).
    #[serde(default)]
    pub exchange_state: bool,
    /// Its device-code sign-in (RFC 8628), where it offers one: the person
    /// enters a short code on the provider's page, and the hub polls.
    #[serde(default)]
    pub device: Option<DeviceOAuth>,
    /// Whether its sign-in is renewed with a refresh token. False for one
    /// whose token endpoint renews nothing (Meta's, for Muse Code): its
    /// answer is taken with no refresh token, any it gives is dropped, and
    /// once its token lapses the account is signed in again.
    #[serde(default = "yes")]
    pub renews: bool,
    /// Where the hub, and only the hub, trades the sign-in's token for an
    /// API key its harness runs on (Muse Code's `POST /muse-code/key`): the
    /// token itself never leaves the hub. HTTPS, at one of the provider's
    /// own hosts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mint_url: Option<String>,
    /// Whether its sign-in calls (a device code asked for, polled, renewed,
    /// the person read, a key minted) carry its own client's user agent
    /// (`identity.user_agent`): OpenCode's console sits behind a wall that
    /// refuses a call without one, and Meta's OIDC endpoints and Muse
    /// Code's mint (`mint_url`) redirect one to an "unsupported browser"
    /// page.
    #[serde(default)]
    pub send_user_agent: bool,
}

fn yes() -> bool {
    true
}

fn form_body() -> Body {
    Body::Form
}

/// A provider's device-code sign-in (RFC 8628).
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct DeviceOAuth {
    /// Where a device code is asked for.
    pub authorization_url: String,
    /// The scope it names, where it is not the authorize scopes.
    #[serde(default)]
    pub scope: Option<String>,
    /// How a device code is asked for and polled: a form (RFC 8628's own)
    /// or JSON (OpenCode's console).
    #[serde(default)]
    pub body: Body,
    /// More fields the ask for a device code names, as JSON values
    /// (OpenCode's `supports_org_scope: true`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, Value>,
}

impl std::fmt::Debug for OAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OAuth")
            .field("token_url", &self.token_url)
            .field("client_id", &self.client_id)
            .field("client_secret", &self.client_secret.is_some())
            .field("renews", &self.renews)
            .field("mint_url", &self.mint_url)
            .field("send_user_agent", &self.send_user_agent)
            .finish_non_exhaustive()
    }
}

/// Where a provider's own auth file keeps its tokens.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct TokenFile {
    /// The key at the file's top that holds them (`claudeAiOauth`).
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub body: Body,
}

/// The identity a provider's own client sends.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Identity {
    #[serde(default)]
    pub user_agent: Option<String>,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub client_name: Option<String>,
    #[serde(default)]
    pub api_client: Option<String>,
    /// The user agent of its project calls (`loadCodeAssist`, `onboardUser`).
    #[serde(default)]
    pub load_user_agent: Option<String>,
    #[serde(default)]
    pub load_api_client: Option<String>,
    /// Whether its project calls carry `Client-Metadata`.
    #[serde(default)]
    pub load_client_metadata: bool,
    /// A `mode` its project calls name.
    #[serde(default)]
    pub load_mode: Option<i64>,
    /// The `metadata` of its project calls. `"{platform}"` is filled.
    #[serde(default)]
    pub metadata: Value,
}

/// A family of models whose limits are read together.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Family {
    pub name: String,
    /// Words the provider's group name holds, every one (any case).
    #[serde(default)]
    pub group: Vec<String>,
    /// Words it does not hold.
    #[serde(default)]
    pub group_not: Vec<String>,
    /// How a model's name there begins, one of them.
    #[serde(default)]
    pub models: Vec<String>,
    /// Words a model's name there holds, every one.
    #[serde(default)]
    pub models_with: Vec<String>,
    /// Words it does not hold.
    #[serde(default)]
    pub models_not: Vec<String>,
}

impl Family {
    pub fn takes_group(&self, group: &str) -> bool {
        let group = group.to_ascii_lowercase();
        self.group.iter().all(|w| group.contains(&w.to_ascii_lowercase())) && !self.group_not.iter().any(|w| group.contains(&w.to_ascii_lowercase()))
    }

    pub fn takes_model(&self, there: &str) -> bool {
        let there = there.to_ascii_lowercase();
        (self.models.is_empty() || self.models.iter().any(|p| there.starts_with(&p.to_ascii_lowercase())))
            && self.models_with.iter().all(|w| there.contains(&w.to_ascii_lowercase()))
            && !self.models_not.iter().any(|w| there.contains(&w.to_ascii_lowercase()))
    }
}

/// How a provider's limits are read.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Quota {
    /// `antigravity`, `claude`, `codex`, `opencode` or `muse`.
    pub kind: String,
    /// Where the limits are read. Cloud Code's paths follow the account's
    /// address; Claude's and Codex's its origin (scheme and host). Empty:
    /// the hub reads no limits of it, and only asks for its models (Muse
    /// Code's).
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub models: Option<String>,
    #[serde(default = "five_minutes")]
    pub every_ms: i64,
    #[serde(default)]
    pub families: Vec<Family>,
    /// Where a saved reset is claimed (`{org}` is Claude's organization).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claim_reset: Option<String>,
    /// Codex: where its reset credits are listed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credits: Option<String>,
    /// Claude: where the account's organization is read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
}

impl Quota {
    /// Whether the hub reads the provider's limits: it names where. One
    /// that names none (Muse Code's) has only its models asked for.
    pub fn reads_limits(&self) -> bool {
        !self.summary.trim().is_empty()
    }

    /// Kinds whose quota only lists models, and names no limits to read.
    const DISCOVERY_ONLY: &'static [&'static str] = &["muse"];

    /// A quota names where its limits are read (`summary`), but for a kind
    /// whose quota only lists models (Muse Code's); and where it lists
    /// them (`models`), a path at the provider's own host alone, never an
    /// address (or `@`) that would send its token elsewhere.
    pub fn check(&self) -> Result<(), String> {
        if !self.reads_limits() && !Self::DISCOVERY_ONLY.contains(&self.kind.as_str()) {
            return Err(format!("its quota (`{}`) names no `summary` to read its limits at", self.kind));
        }
        if let Some(models) = self.models.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
            if !models.starts_with('/') || models.starts_with("//") || models.chars().any(|c| c == '@' || c == '\\' || c.is_whitespace() || c.is_control()) {
                return Err(format!("its quota's `models` (`{models}`) is not a path at its own host"));
            }
        }
        Ok(())
    }
}

fn five_minutes() -> i64 {
    300_000
}

/// One of a provider's plans.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Plan {
    pub name: String,
    /// What its window is worth beside the others'.
    #[serde(default = "one")]
    pub worth: f64,
    /// The provider's tier ids it goes by.
    #[serde(default)]
    pub tiers: Vec<String>,
}

fn one() -> f64 {
    1.0
}

/// One provider.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Descriptor {
    pub id: String,
    /// The provider names an account may give that mean this one.
    #[serde(default)]
    pub aliases: Vec<String>,
    pub name: String,
    pub format: String,
    /// How its accounts are reached: `claude`, `codex`, `cloudcode`.
    #[serde(default)]
    pub dialect: Option<String>,
    #[serde(default)]
    pub flavor: Option<String>,
    pub address: String,
    /// Where its project is found (Cloud Code's `loadCodeAssist`).
    #[serde(default)]
    pub control_address: Option<String>,
    /// `oauth`: signed in through the hub. `paste`: a token is pasted.
    #[serde(default = "paste")]
    pub sign_in: String,
    #[serde(default)]
    pub token_file: Option<TokenFile>,
    #[serde(default)]
    pub oauth: Option<OAuth>,
    #[serde(default)]
    pub identity: Option<Identity>,
    #[serde(default)]
    pub renew_lead_ms: Option<i64>,
    #[serde(default)]
    pub quota: Option<Quota>,
    #[serde(default)]
    pub models: BTreeMap<String, String>,
    #[serde(default)]
    pub plans: Vec<Plan>,
    #[serde(default)]
    pub risk_notice: bool,
    /// Whether a member may paste a token or an auth file to sign it in.
    /// False for one whose own auth file holds nothing to take (Muse Code's
    /// is a pointer into the Keychain on a Mac): it is signed in at the
    /// provider alone.
    #[serde(default = "yes")]
    pub allow_paste: bool,
}

fn paste() -> String {
    "paste".into()
}

/// The OS and machine names an identity is written with.
pub fn os_arch() -> (&'static str, &'static str) {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "x86",
        other => other,
    };
    (os, arch)
}

/// Cloud Code's platform number for this machine.
pub fn platform_enum() -> i64 {
    match os_arch() {
        ("darwin", "x64") => 1,
        ("darwin", "arm64") => 2,
        ("linux", "x64") => 3,
        ("linux", "arm64") => 4,
        ("win32", "x64") => 5,
        _ => 0,
    }
}

impl Descriptor {
    /// Whether an account naming `provider` is of this one.
    pub fn is(&self, provider: &str) -> bool {
        let provider = provider.trim().to_ascii_lowercase();
        self.id == provider || self.aliases.iter().any(|a| a.eq_ignore_ascii_case(&provider))
    }

    /// Where its sign-in's token is traded for an API key, where it is.
    pub fn mint_url(&self) -> Option<&str> {
        self.oauth.as_ref().and_then(|o| o.mint_url.as_deref())
    }

    /// Its own client's user agent, filled (`{version}`, `{os}`, `{arch}`),
    /// where its descriptor names one.
    pub fn user_agent(&self) -> Option<String> {
        let agent = self.identity.as_ref()?.user_agent.as_deref()?.trim();
        (!agent.is_empty()).then(|| self.fill(agent).replace("{model}", "unknown"))
    }

    /// The user agent its sign-in calls carry, where it wants one sent
    /// ([`OAuth::send_user_agent`]).
    pub fn sign_in_user_agent(&self) -> Option<String> {
        self.oauth.as_ref().filter(|o| o.send_user_agent).and_then(|_| self.user_agent())
    }

    /// Whether its sign-in acts for an org its token answers name
    /// (`org_id`): one whose device sign-in asks for the org scope
    /// (OpenCode's `supports_org_scope: true`). No other provider's answer
    /// is read for an org, so none can take the place of the account its
    /// tokens name otherwise (Codex's ChatGPT account).
    pub fn names_orgs(&self) -> bool {
        self.oauth.as_ref().and_then(|o| o.device.as_ref()).is_some_and(|d| d.extra.get("supports_org_scope").and_then(Value::as_bool) == Some(true))
    }

    /// Whether its sign-in is renewed with a refresh token.
    pub fn renews(&self) -> bool {
        self.oauth.as_ref().is_none_or(|o| o.renews)
    }

    /// Whether `url` (a minted key's base URL) is one of its own: HTTPS at
    /// one of its hosts, or a loopback stand-in its operator named.
    pub fn owns_address(&self, url: &str) -> bool {
        let Ok(uri) = url.trim().parse::<hyper::Uri>() else { return false };
        let (Some(scheme), Some(authority)) = (uri.scheme_str(), uri.authority()) else { return false };
        if authority.as_str().contains('@') {
            return false;
        }
        let host = authority.host().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
        if crate::signed_in::loopback_named(&host) && matches!(scheme, "http" | "https") {
            return true;
        }
        scheme == "https" && authority.port_u16().is_none_or(|p| p == 443) && self.hosts().contains(&host)
    }

    /// Whether it is reached through Cloud Code.
    pub fn cloudcode(&self) -> bool {
        self.dialect.as_deref() == Some("cloudcode")
    }

    /// `{version}`, `{os}` and `{arch}` filled; `{model}` left for the
    /// gateway.
    pub fn fill(&self, template: &str) -> String {
        let (os, arch) = os_arch();
        let version = self.identity.as_ref().map(|i| i.version.as_str()).unwrap_or_default();
        template.replace("{version}", version).replace("{os}", os).replace("{arch}", arch)
    }

    /// The hosts its token may be sent to.
    pub fn hosts(&self) -> Vec<String> {
        let mut hosts = Vec::new();
        for address in std::iter::once(&self.address).chain(self.control_address.iter()) {
            if let Some(host) = host_of(address) {
                if !hosts.contains(&host) {
                    hosts.push(host);
                }
            }
        }
        hosts
    }

    /// Whether an account of this provider, held by the hub, may name
    /// `format` and `address`: the descriptor's own format (its other names
    /// aside), and an address over HTTPS at one of its hosts. A loopback
    /// host the operator named is let through, for local stand-ins only.
    /// So a sign-in's token is never pointed at a host the provider is not.
    pub fn may_serve(&self, format: &str, address: &str) -> Result<(), String> {
        let format = pill_proto::request_format(format);
        if !format.trim().is_empty() && !format.eq_ignore_ascii_case(&pill_proto::request_format(&self.format)) {
            return Err(format!("a {} sign-in speaks the `{}` format, not `{format}`", self.name, self.format));
        }
        let address = address.trim();
        if address.is_empty() {
            return Ok(());
        }
        let bad = || format!("a {} sign-in is reached only at {}: its token is never sent elsewhere", self.name, self.hosts().iter().map(|h| format!("https://{h}")).collect::<Vec<_>>().join(" or "));
        let uri: hyper::Uri = address.parse().map_err(|_| bad())?;
        let (Some(scheme), Some(authority)) = (uri.scheme_str(), uri.authority()) else { return Err(bad()) };
        if authority.as_str().contains('@') {
            return Err(bad());
        }
        let host = authority.host().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
        if crate::signed_in::loopback_named(&host) && matches!(scheme, "http" | "https") {
            return Ok(());
        }
        let port_ok = authority.port_u16().is_none_or(|p| p == 443);
        if scheme == "https" && port_ok && self.hosts().contains(&host) {
            return Ok(());
        }
        // A descriptor pointed at a local stand-in itself (tests): its own address.
        if self.hosts().contains(&host) && host_is_loopback(&host) && address_of(&self.address) == address_of(address) {
            return Ok(());
        }
        Err(bad())
    }

    /// The plan a tier goes by: by its id, else by a name the tier's name
    /// holds.
    pub fn plan_of(&self, tier_id: Option<&str>, tier_name: Option<&str>) -> Option<&Plan> {
        if let Some(id) = tier_id.map(str::trim).filter(|t| !t.is_empty()) {
            if let Some(plan) = self.plans.iter().find(|p| p.tiers.iter().any(|t| t.eq_ignore_ascii_case(id))) {
                return Some(plan);
            }
        }
        let name = tier_name.unwrap_or_default().to_ascii_lowercase();
        if name.is_empty() {
            return None;
        }
        self.plans.iter().find(|p| name.contains(&p.name.to_ascii_lowercase()))
    }

    /// What its window is worth under `plan`, by name.
    pub fn worth_of(&self, plan: Option<&str>) -> Option<f64> {
        let plan = plan?.trim();
        self.plans.iter().find(|p| p.name.eq_ignore_ascii_case(plan)).map(|p| p.worth)
    }

    /// The fields anyone may see: never a client secret.
    pub fn view(&self) -> pill_proto::client::ProviderView {
        pill_proto::client::ProviderView {
            address: self.address.clone(),
            dialect: self.dialect.clone(),
            format: self.format.clone(),
            id: self.id.clone(),
            models: self.models.clone(),
            name: self.name.clone(),
            plans: self
                .plans
                .iter()
                .map(|p| pill_proto::client::ProviderPlan { name: p.name.clone(), worth: p.worth })
                .collect(),
            renew_lead_ms: self.renew_lead_ms,
            risk_notice: self.risk_notice,
            sign_in: self.sign_in.clone(),
        }
    }

    /// [`Self::view`], as the `providers.list` read gives it, with how it
    /// is signed in: `sign_in_ways` (`browser`: the hub runs OAuth with
    /// PKCE; `device`: a code entered on the provider's page; `paste`: a
    /// token or the provider's own auth file), and for a browser sign-in
    /// where the browser lands (`code_page`: a provider's page that shows a
    /// code to paste back; `loopback`: an address on the person's machine,
    /// caught by a helper or pasted back whole).
    pub fn public(&self) -> Value {
        let mut value = serde_json::to_value(self.view()).unwrap_or(Value::Null);
        if let Some(map) = value.as_object_mut() {
            let mut ways = Vec::new();
            if crate::oauth::offers_browser(self) {
                ways.push("browser");
            }
            if crate::oauth::offers_device(self) {
                ways.push("device");
            }
            if self.allow_paste {
                ways.push("paste");
            }
            map.insert("sign_in_ways".into(), json!(ways));
            // Its models come from the subscription, asked by the hub.
            let source = if crate::quota::discover::lists_models(self) { pill_proto::ModelSource::Discovered } else { pill_proto::ModelSource::Custom };
            map.insert("model_source".into(), json!(source));
            if crate::oauth::offers_browser(self) {
                let redirect = self.oauth.as_ref().and_then(|o| o.redirect_uri.clone()).unwrap_or_default();
                let lands = if redirect.is_empty() || secure_or_loopback(&redirect) && !redirect.starts_with("https://") { "loopback" } else { "code_page" };
                map.insert("lands_on".into(), json!(lands));
            }
        }
        value
    }

    fn check(&self) -> Result<(), String> {
        let id = &self.id;
        if id.trim().is_empty() || id.chars().any(|c| !(c.is_ascii_alphanumeric() || c == '-' || c == '_')) {
            return Err(format!("`{id}` is not a provider id: letters, digits and dashes"));
        }
        if RETIRED.iter().any(|retired| self.is(retired)) {
            return Err(format!("{id}: Gemini CLI is no longer supported; Google sign-ins go through Antigravity"));
        }
        // Every address a token or a code goes to: HTTPS, or plain HTTP to
        // this machine alone (a local stand-in), never plain HTTP elsewhere.
        if !secure_or_loopback(&self.address) {
            return Err(format!("{id}: its address is not an HTTPS address"));
        }
        if let Some(control) = &self.control_address {
            if !secure_or_loopback(control) {
                return Err(format!("{id}: its control address is not an HTTPS address"));
            }
        }
        if let Some(oauth) = &self.oauth {
            for (what, url) in [("authorize URL", &oauth.authorize_url), ("userinfo URL", &oauth.userinfo_url), ("issuer", &oauth.issuer)] {
                if let Some(url) = url {
                    if !secure_or_loopback(url) {
                        return Err(format!("{id}: its {what} is not an HTTPS address"));
                    }
                }
            }
            crate::signed_in::token_address_among(&oauth.token_url, &self.token_hosts()).map_err(|why| format!("{id}: {why}"))?;
            if let Some(redirect) = &oauth.redirect_uri {
                if !secure_or_loopback(redirect) {
                    return Err(format!("{id}: its redirect URI is not an HTTPS address or this machine's"));
                }
            }
            if let Some(device) = &oauth.device {
                if !secure_or_loopback(&device.authorization_url) {
                    return Err(format!("{id}: its device authorization URL is not an HTTPS address"));
                }
            }
            if let Some(mint) = &oauth.mint_url {
                // The sign-in's token goes there: HTTPS (or this machine),
                // and only to one of the provider's own hosts.
                if !secure_or_loopback(mint) {
                    return Err(format!("{id}: its mint URL is not an HTTPS address"));
                }
                let host = host_of(mint).unwrap_or_default();
                if !self.hosts().contains(&host) {
                    return Err(format!("{id}: its mint URL is not at one of its own hosts"));
                }
            }
            if self.sign_in == "oauth" && (oauth.authorize_url.is_none() && oauth.device.is_none() || oauth.client_id.is_none()) {
                return Err(format!("{id}: an OAuth sign-in needs an authorize URL (or a device sign-in) and a client id"));
            }
        } else if self.sign_in == "oauth" {
            return Err(format!("{id}: an OAuth sign-in needs its `oauth` block"));
        }
        if let Some(quota) = &self.quota {
            quota.check().map_err(|why| format!("{id}: {why}"))?;
        }
        if self.cloudcode() && self.flavor.as_deref() != Some("antigravity") {
            return Err(format!("{id}: a Cloud Code provider's flavor is `antigravity`"));
        }
        if self.cloudcode() && self.format != "gemini" {
            return Err(format!("{id}: a Cloud Code provider speaks the `gemini` format"));
        }
        Ok(())
    }

    /// The hosts its token endpoint answers on.
    pub fn token_hosts(&self) -> Vec<String> {
        let Some(oauth) = &self.oauth else { return Vec::new() };
        let mut hosts: Vec<String> = host_of(&oauth.token_url).into_iter().collect();
        hosts.extend(oauth.extra_token_hosts.iter().map(|h| h.to_ascii_lowercase()));
        hosts
    }
}

fn host_is_loopback(host: &str) -> bool {
    host == "localhost" || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// An address's scheme and authority, lower case.
fn address_of(url: &str) -> Option<(String, String)> {
    let uri: hyper::Uri = url.trim().parse().ok()?;
    Some((uri.scheme_str()?.to_ascii_lowercase(), uri.authority()?.as_str().to_ascii_lowercase()))
}

/// Whether `url` is over HTTPS, or over plain HTTP to this machine only.
fn secure_or_loopback(url: &str) -> bool {
    let Ok(uri) = url.trim().parse::<hyper::Uri>() else { return false };
    let Some(host) = uri.host() else { return false };
    if uri.authority().is_some_and(|a| a.as_str().contains('@')) {
        return false;
    }
    let host = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    match uri.scheme_str() {
        Some("https") => true,
        Some("http") => host_is_loopback(&host),
        _ => false,
    }
}

fn host_of(url: &str) -> Option<String> {
    let uri: hyper::Uri = url.parse().ok()?;
    Some(uri.host()?.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase())
}

/// Every provider the hub knows.
#[derive(Clone, Debug, Default)]
pub struct Providers {
    all: Vec<Arc<Descriptor>>,
}

impl Providers {
    /// The built-in descriptors, with those in `dirs` over them. A file
    /// that cannot be read, is not a good descriptor, or names an id
    /// another file has is left out with a warning (on stderr), and the
    /// built-in one of its name, if any, stays: one bad file never stops
    /// the hub.
    pub fn load(dirs: &[&Path]) -> Providers {
        let (providers, warnings) = Providers::load_reporting(dirs);
        for warning in &warnings {
            eprintln!("pill-hub: a provider descriptor was left out: {warning}");
        }
        providers
    }

    /// The same, with what was left out and why.
    pub fn load_reporting(dirs: &[&Path]) -> (Providers, Vec<String>) {
        let mut warnings = Vec::new();
        let mut by_file: BTreeMap<String, Descriptor> = BTreeMap::new();
        for (file, text) in BUILT_IN {
            let descriptor: Descriptor = serde_json::from_str(text).unwrap_or_else(|err| panic!("providers/{file}: {err}"));
            descriptor.check().unwrap_or_else(|why| panic!("providers/{file}: {why}"));
            by_file.insert(file.to_string(), descriptor);
        }
        for dir in dirs {
            let Ok(entries) = std::fs::read_dir(dir) else { continue };
            // `prices.json` is the usage price book, not a provider.
            let mut names: Vec<_> = entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "json") && !p.ends_with("prices.json")).collect();
            names.sort();
            for path in names {
                let file = path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
                let read = std::fs::read_to_string(&path)
                    .map_err(|err| err.to_string())
                    .and_then(|text| serde_json::from_str::<Descriptor>(&text).map_err(|err| err.to_string()))
                    .and_then(|descriptor| descriptor.check().map(|_| descriptor));
                let descriptor = match read {
                    Ok(descriptor) => descriptor,
                    Err(why) => {
                        warnings.push(format!("{}: {why}", path.display()));
                        continue;
                    }
                };
                // An id another file has: the one known first stays.
                if by_file.iter().any(|(other, d)| *other != file && d.id == descriptor.id) {
                    warnings.push(format!("{}: the id `{}` is another file's too", path.display(), descriptor.id));
                    continue;
                }
                by_file.insert(file, descriptor);
            }
        }
        let all = by_file
            .into_values()
            .map(|mut descriptor| {
                fill_client_secret(&mut descriptor);
                Arc::new(descriptor)
            })
            .collect();
        (Providers { all }, warnings)
    }

    /// The built-in descriptors alone.
    pub fn built_in() -> Providers {
        Providers::load(&[])
    }

    /// The provider an account naming `provider` is of.
    pub fn find(&self, provider: &str) -> Option<Arc<Descriptor>> {
        self.all.iter().find(|d| d.is(provider)).cloned()
    }

    /// The provider whose token endpoint is `token_url`, where only one is.
    pub fn by_token_url(&self, token_url: &str) -> Option<Arc<Descriptor>> {
        let mut found = self.all.iter().filter(|d| d.oauth.as_ref().is_some_and(|o| o.token_url == token_url));
        let first = found.next()?;
        found.next().is_none().then(|| first.clone())
    }

    pub fn all(&self) -> &[Arc<Descriptor>] {
        &self.all
    }

    /// Every token endpoint host the descriptors name.
    pub fn token_hosts(&self) -> Vec<String> {
        let mut hosts: Vec<String> = self.all.iter().flat_map(|d| d.token_hosts()).collect();
        hosts.sort();
        hosts.dedup();
        hosts
    }

    /// Every provider, public fields only.
    pub fn views(&self) -> Vec<pill_proto::client::ProviderView> {
        self.all.iter().map(|d| d.view()).collect()
    }

    /// The `providers.list` read: public fields only.
    pub fn public(&self) -> Value {
        json!({ "providers": self.all.iter().map(|d| d.public()).collect::<Vec<_>>() })
    }
}

/// The `providers.list` read with the API presets beside the subscription
/// providers: each preset's label, the wires it speaks with its base URL,
/// the harnesses it serves, its suggested model ids and where a key is
/// made. A custom provider names its own base URL and wire.
pub fn with_api_presets(mut list: Value) -> Value {
    let presets: Vec<Value> = pill_proto::api::PRESETS
        .iter()
        .map(|p| {
            let info = pill_proto::api::preset(*p);
            json!({
                "preset": p,
                "label": info.label,
                "wires": info.wires.iter().map(|(wire, base)| json!({ "wire": wire, "base_url": base })).collect::<Vec<_>>(),
                "harnesses": info.harnesses,
                "models": info.models.iter().map(|(wire, id)| {
                    let (caps, tier) = pill_proto::catalog::default_caps(wire.format(), id);
                    json!({ "wire": wire, "id": id, "caps": caps, "tier": tier })
                }).collect::<Vec<_>>(),
                "keys_at": info.keys_at,
                // An API provider's models are named by hand (what it lists
                // is offered, off), each with what it can do.
                "model_source": pill_proto::ModelSource::Custom,
            })
        })
        .collect();
    if let Some(map) = list.as_object_mut() {
        map.insert("api_presets".into(), Value::Array(presets));
        // Where each harness's models come from on its own account: its
        // subscription, or named by hand (OpenCode, Pi and any other). A
        // harness switched to an API provider runs that provider's models,
        // which are named by hand (each preset's `model_source`).
        map.insert(
            "harness_model_sources".into(),
            json!(["claude-code", "codex", "antigravity", "muse", "opencode", "pi"].iter().map(|h| (h.to_string(), pill_proto::catalog::harness_model_source(h))).collect::<std::collections::BTreeMap<_, _>>()),
        );
    }
    list
}

fn held() -> &'static RwLock<Arc<Providers>> {
    static HELD: OnceLock<RwLock<Arc<Providers>>> = OnceLock::new();
    HELD.get_or_init(|| RwLock::new(Arc::new(Providers::built_in())))
}

/// The providers the hub knows now: the built-in ones until [`install`].
pub fn registry() -> Arc<Providers> {
    held().read().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
}

/// Loads the descriptors from the hub's data folder and the folder
/// `PILL_HUB_PROVIDERS_DIR` names, over the built-in ones, and makes them
/// the ones the hub knows. A bad file is left out with a warning, and the
/// built-in one of its name stays: the hub starts all the same.
pub fn install(data: &Path) -> Result<(), String> {
    let own = data.join("providers");
    let named = std::env::var_os("PILL_HUB_PROVIDERS_DIR").map(std::path::PathBuf::from);
    let mut dirs: Vec<&Path> = vec![own.as_path()];
    if let Some(named) = named.as_deref() {
        dirs.push(named);
    }
    let loaded = Providers::load(&dirs);
    *held().write().unwrap_or_else(std::sync::PoisonError::into_inner) = Arc::new(loaded);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_built_in_providers_load_and_are_found_by_any_of_their_names() {
        let all = Providers::built_in();
        assert_eq!(all.all().len(), 5);
        assert_eq!(all.find("anthropic").unwrap().id, "claude");
        assert_eq!(all.find("ChatGPT").unwrap().id, "codex");
        assert_eq!(all.find("antigravity").unwrap().id, "google-antigravity");
        assert!(all.find("google-gemini-cli").is_none() && all.find("gemini-cli").is_none(), "Gemini CLI is retired");
        assert!(all.find("north").is_none());
        let ag = all.find("google-antigravity").unwrap();
        assert!(ag.cloudcode() && ag.risk_notice && ag.renew_lead_ms == Some(300_000));
        assert_eq!(ag.models.get("gemini-4-neon-high").map(String::as_str), Some("gemini-4-neon-high(high)"));
        assert_eq!(ag.hosts(), ["daily-cloudcode-pa.googleapis.com", "cloudcode-pa.googleapis.com"]);
        assert!(all.token_hosts().contains(&"oauth2.googleapis.com".to_string()));
        assert!(all.token_hosts().contains(&"platform.claude.com".to_string()));
        assert_eq!(all.find("muse-code").unwrap().id, "muse");
        assert_eq!(all.find("Meta").unwrap().id, "muse");
    }

    #[test]
    fn muse_code_signs_in_with_a_code_at_meta_and_never_by_a_paste() {
        let muse = Providers::built_in().find("muse").unwrap();
        assert!(crate::oauth::offers_device(&muse) && !crate::oauth::offers_browser(&muse));
        assert!(!muse.renews() && muse.mint_url() == Some("https://api.meta.ai/muse-code/key"));
        assert!(!muse.allow_paste && muse.dialect.is_none() && muse.token_file.is_none());
        assert_eq!(muse.public()["sign_in_ways"], json!(["device"]), "no paste way for Muse Code");
        assert_eq!(muse.hosts(), ["api.meta.ai"]);
        assert!(Providers::built_in().token_hosts().contains(&"auth.meta.com".to_string()));
        // Meta turns away a sign-in call with no user agent: Muse Code's own is named.
        assert_eq!(muse.user_agent().as_deref(), Some("muse-code/1.4.28"));
        assert_eq!(muse.sign_in_user_agent().as_deref(), Some("muse-code/1.4.28"));
        // Its key's base URL is one of its own, or nothing.
        assert!(muse.owns_address("https://api.meta.ai/v1"));
        for elsewhere in ["http://api.meta.ai/v1", "https://api.meta.ai.evil.example/v1", "https://user@api.meta.ai/v1", "https://api.meta.ai:8443/v1", "https://graph.meta.ai/v1"] {
            assert!(!muse.owns_address(elsewhere), "{elsewhere}");
        }
        // Every other provider keeps its paste way and its renewals.
        let claude = Providers::built_in().find("claude").unwrap();
        assert!(claude.allow_paste && claude.renews() && claude.mint_url().is_none());
        assert!(claude.public()["sign_in_ways"].as_array().unwrap().contains(&json!("paste")));
    }

    #[test]
    fn opencode_signs_in_at_its_console_and_its_token_goes_to_opencode_alone() {
        let all = Providers::built_in();
        let oc = all.find("opencode").unwrap();
        assert_eq!(all.find("OpenCode-Go").unwrap().id, "opencode");
        assert_eq!(oc.hosts(), ["opencode.ai"]);
        assert!(all.token_hosts().contains(&"opencode.ai".to_string()));
        assert_eq!(oc.public()["sign_in_ways"], json!(["device"]));
        assert_eq!(oc.public()["model_source"], json!(pill_proto::ModelSource::Discovered));
        assert_eq!(oc.user_agent().as_deref(), Some("opencode/2.0.22"));
        assert_eq!(oc.quota.as_ref().map(|q| q.kind.as_str()), Some("opencode"));
        assert_eq!(oc.plan_of(Some("opencode-go"), None).unwrap().name, "Go");
        assert_eq!(oc.plan_of(Some("opencode"), None).unwrap().name, "Free");
        assert!(oc.may_serve("responses", "https://opencode.ai/zen/v1").is_ok());
        for elsewhere in ["https://opencode.ai.evil.example/zen/v1", "http://opencode.ai/zen/v1", "https://models.dev"] {
            assert!(oc.may_serve("responses", elsewhere).is_err(), "{elsewhere}");
        }
        // The client secret it has none of; nothing to show.
        assert!(oc.oauth.as_ref().unwrap().client_secret.is_none());
    }

    #[test]
    fn a_mint_url_is_https_at_one_of_the_providers_own_hosts() {
        let muse = |edit: &dyn Fn(&mut Value)| {
            let mut d: Value = serde_json::from_str(BUILT_IN[3].1).unwrap();
            edit(&mut d);
            serde_json::from_value::<Descriptor>(d).unwrap().check()
        };
        assert!(muse(&|_| {}).is_ok());
        assert!(muse(&|d| d["oauth"]["mint_url"] = json!("http://api.meta.ai/muse-code/key")).unwrap_err().contains("mint URL"));
        assert!(muse(&|d| d["oauth"]["mint_url"] = json!("https://evil.example/muse-code/key")).unwrap_err().contains("own hosts"));
        assert!(muse(&|d| d["oauth"]["mint_url"] = json!("https://user@api.meta.ai/muse-code/key")).is_err());
    }

    #[test]
    fn the_public_list_never_shows_a_client_secret() {
        let all = Providers::built_in();
        let shown = all.public().to_string();
        for d in all.all() {
            if let Some(secret) = d.oauth.as_ref().and_then(|o| o.client_secret.as_deref()) {
                assert!(!shown.contains(secret), "{}", d.id);
                assert!(!format!("{d:?}").contains(secret), "{}", d.id);
            }
        }
        assert!(shown.contains("\"risk_notice\":true"));
        assert!(!shown.contains("client_secret") && !shown.contains("client_id"));
    }

    #[test]
    fn no_descriptor_file_holds_a_client_secret_and_one_is_given_at_load() {
        for (file, text) in BUILT_IN {
            let d: Value = serde_json::from_str(text).unwrap();
            assert!(d["oauth"].get("client_secret").is_none(), "providers/{file} holds a client secret: keep it in the build or the environment");
            assert!(!text.contains("GOCSPX-"), "providers/{file}");
        }
        assert_eq!(client_secret_var("google-antigravity"), "PILL_HUB_GOOGLE_ANTIGRAVITY_CLIENT_SECRET");
        let var = client_secret_var("test-secretless");
        assert_eq!(client_secret_for("test-secretless"), None, "none named, none built");
        std::env::set_var(&var, "  ");
        assert_eq!(client_secret_for("test-secretless"), None, "an empty one is none");
        std::env::set_var(&var, "installed-app-secret");
        assert_eq!(client_secret_for("test-secretless").as_deref(), Some("installed-app-secret"));
        let mut d: Descriptor = serde_json::from_str(BUILT_IN[2].1).unwrap();
        d.id = "test-secretless".into();
        fill_client_secret(&mut d);
        assert_eq!(d.oauth.as_ref().unwrap().client_secret.as_deref(), Some("installed-app-secret"));
        // A file's own secret stays its own.
        d.oauth.as_mut().unwrap().client_secret = Some("the-files-own".into());
        fill_client_secret(&mut d);
        assert_eq!(d.oauth.as_ref().unwrap().client_secret.as_deref(), Some("the-files-own"));
        std::env::remove_var(&var);
    }

    #[test]
    fn an_empty_variable_falls_back_to_the_built_secret() {
        assert_eq!(resolve_client_secret(Some(""), Some("built")).as_deref(), Some("built"), "an empty variable hides nothing");
        assert_eq!(resolve_client_secret(Some("  "), Some(" built ")).as_deref(), Some("built"));
        assert_eq!(resolve_client_secret(Some(" given "), Some("built")).as_deref(), Some("given"), "the environment's first");
        assert_eq!(resolve_client_secret(None, Some("built")).as_deref(), Some("built"));
        assert_eq!(resolve_client_secret(Some(""), Some("")), None);
        assert_eq!(resolve_client_secret(None, None), None);
    }

    #[test]
    fn a_descriptor_loaded_from_a_folder_is_given_its_secret_and_never_shows_it() {
        let dir = std::env::temp_dir().join(format!("pill-providers-secret-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut d: Value = serde_json::from_str(BUILT_IN[2].1).unwrap();
        d["id"] = json!("test-loadpath");
        d["aliases"] = json!(["test-loadpath"]);
        assert!(d["oauth"].get("client_secret").is_none());
        std::fs::write(dir.join("test-loadpath.json"), d.to_string()).unwrap();
        const STAND_IN: &str = "loadpath-stand-in-secret-6c1f";
        std::env::set_var(client_secret_var("test-loadpath"), STAND_IN);
        let all = Providers::load(&[&dir]);
        std::env::remove_var(client_secret_var("test-loadpath"));
        let found = all.find("test-loadpath").expect("loaded from the folder");
        assert_eq!(found.oauth.as_ref().unwrap().client_secret.as_deref(), Some(STAND_IN), "given at load");
        assert!(!all.public().to_string().contains(STAND_IN), "never in the public list");
        assert!(!found.public().to_string().contains(STAND_IN));
        assert!(!format!("{found:?}").contains(STAND_IN), "never in a debug print");
        assert!(!format!("{all:?}").contains(STAND_IN));
        // And never handed on to a child of the hub.
        std::env::set_var(client_secret_var("test-loadpath"), STAND_IN);
        let mut child = std::process::Command::new("env");
        scrub_client_secrets(&mut child);
        std::env::remove_var(client_secret_var("test-loadpath"));
        assert!(child.get_envs().any(|(k, v)| k == client_secret_var("test-loadpath").as_str() && v.is_none()), "taken out of the child's environment");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_in_the_data_folder_takes_a_built_in_ones_place_and_a_bad_one_is_left_out() {
        let dir = std::env::temp_dir().join(format!("pill-providers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut ag: Value = serde_json::from_str(BUILT_IN[2].1).unwrap();
        ag["identity"]["version"] = json!("9.9.9");
        std::fs::write(dir.join("google-antigravity.json"), ag.to_string()).unwrap();
        let all = Providers::load(&[&dir]);
        assert_eq!(all.find("antigravity").unwrap().identity.as_ref().unwrap().version, "9.9.9");
        // Bad files: left out with why, and the rest (the built-in ones of their names too) stay.
        std::fs::write(dir.join("bad.json"), r#"{"id":"bad","name":"b","format":"messages","address":"https://x","oauth":{"token_url":"http://evil.example/token"}}"#).unwrap();
        std::fs::write(dir.join("claude.json"), "{ not json").unwrap();
        std::fs::write(dir.join("twin.json"), BUILT_IN[1].1).unwrap();
        let (all, warnings) = Providers::load_reporting(&[&dir]);
        assert!(warnings.iter().any(|w| w.contains("bad.json")), "{warnings:?}");
        assert!(warnings.iter().any(|w| w.contains("claude.json")), "{warnings:?}");
        assert!(warnings.iter().any(|w| w.contains("twin.json") && w.contains("codex")), "{warnings:?}");
        assert!(all.find("bad").is_none());
        assert_eq!(all.find("anthropic").unwrap().address, "https://api.anthropic.com", "the built-in Claude stays");
        assert_eq!(all.all().len(), 5);
        assert_eq!(all.find("antigravity").unwrap().identity.as_ref().unwrap().version, "9.9.9", "the good override stays");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_malformed_file_in_the_hubs_data_folder_does_not_stop_it() {
        let data = std::env::temp_dir().join(format!("pill-providers-install-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(data.join("providers")).unwrap();
        std::fs::write(data.join("providers").join("google-antigravity.json"), "{\"id\": ").unwrap();
        assert_eq!(install(&data), Ok(()));
        let known = registry();
        assert_eq!(known.all().len(), 5);
        assert_eq!(known.find("antigravity").unwrap().address, "https://daily-cloudcode-pa.googleapis.com", "the built-in one stays");
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn a_gemini_cli_descriptor_an_earlier_hub_was_given_is_left_out() {
        let dir = std::env::temp_dir().join(format!("pill-providers-retired-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // As Gemini CLI's own descriptor was, and one that only names it.
        let mut gc: Value = serde_json::from_str(BUILT_IN[2].1).unwrap();
        gc["id"] = json!("google-gemini-cli");
        gc["aliases"] = json!(["google-gemini-cli", "gemini-cli"]);
        gc["flavor"] = json!("gemini-cli");
        std::fs::write(dir.join("google-gemini-cli.json"), gc.to_string()).unwrap();
        let mut aliased: Value = serde_json::from_str(BUILT_IN[2].1).unwrap();
        aliased["id"] = json!("north");
        aliased["aliases"] = json!(["gemini-cli"]);
        std::fs::write(dir.join("north.json"), aliased.to_string()).unwrap();
        let (all, warnings) = Providers::load_reporting(&[&dir]);
        assert!(warnings.iter().any(|w| w.contains("google-gemini-cli.json") && w.contains("no longer supported")), "{warnings:?}");
        assert!(warnings.iter().any(|w| w.contains("north.json") && w.contains("no longer supported")), "{warnings:?}");
        assert!(all.find("gemini-cli").is_none() && all.find("north").is_none());
        assert_eq!(all.all().len(), 5);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn with(edit: impl FnOnce(&mut Value)) -> Result<(), String> {
        let mut d: Value = serde_json::from_str(BUILT_IN[2].1).unwrap();
        edit(&mut d);
        serde_json::from_value::<Descriptor>(d).unwrap().check()
    }

    /// A quota names where its limits are read, but Muse Code's, which only
    /// lists models; and where it lists them is a path alone.
    #[test]
    fn a_quota_names_its_limits_but_muse_codes_and_its_models_path_stays_at_home() {
        let err = with(|d| d["quota"]["summary"] = json!("")).unwrap_err();
        assert!(err.contains("names no `summary`"), "{err}");
        assert!(with(|d| d["quota"]["summary"] = json!("   ")).is_err());
        assert!(with(|d| d["quota"].as_object_mut().unwrap().remove("summary").map(drop).unwrap_or(())).is_err());
        assert!(with(|d| {
            d["quota"]["kind"] = json!("muse");
            d["quota"]["summary"] = json!("");
        })
        .is_ok());
        for path in ["@evil.example/x", "//evil.example/x", "https://evil.example/x", "x", "/a b", "/x@y"] {
            let err = with(|d| d["quota"]["models"] = json!(path)).unwrap_err();
            assert!(err.contains("not a path"), "{path}: {err}");
        }
        let muse = registry().find("muse").unwrap();
        assert_eq!(muse.quota.as_ref().map(Quota::check), Some(Ok(())));
        assert_eq!(muse.quota.as_ref().map(|q| q.every_ms), Some(300_000), "the default pace");
    }

    #[test]
    fn every_address_a_descriptor_names_is_https_or_this_machines() {
        assert!(with(|_| {}).is_ok());
        for (field, what) in [("address", "its address"), ("control_address", "its control address")] {
            assert!(with(|d| d[field] = json!("http://cloudcode-pa.googleapis.com")).unwrap_err().contains(what), "{field}");
            assert!(with(|d| d[field] = json!("http://10.0.0.5:8080")).is_err(), "{field}");
            assert!(with(|d| d[field] = json!("ftp://cloudcode-pa.googleapis.com")).is_err(), "{field}");
            // A local stand-in, over plain HTTP: tests and local mocks.
            assert!(with(|d| d[field] = json!("http://127.0.0.1:9000")).is_ok(), "{field}");
            assert!(with(|d| d[field] = json!("http://localhost:9000")).is_ok(), "{field}");
        }
        for (field, what) in [("authorize_url", "its authorize URL"), ("userinfo_url", "its userinfo URL")] {
            assert!(with(|d| d["oauth"][field] = json!("http://accounts.google.com/x")).unwrap_err().contains(what), "{field}");
            assert!(with(|d| d["oauth"][field] = json!("http://user@127.0.0.1.evil.example/x")).is_err(), "{field}");
            assert!(with(|d| d["oauth"][field] = json!("http://127.0.0.1:9000/x")).is_ok(), "{field}");
        }
    }

    #[test]
    fn a_held_account_names_only_its_providers_format_and_hosts() {
        let ag = Providers::built_in().find("google-antigravity").unwrap();
        assert!(ag.may_serve("gemini", "https://daily-cloudcode-pa.googleapis.com").is_ok());
        assert!(ag.may_serve("google", "https://cloudcode-pa.googleapis.com/").is_ok());
        assert!(ag.may_serve("", "").is_ok());
        assert!(ag.may_serve("messages", "https://cloudcode-pa.googleapis.com").is_err());
        assert!(ag.may_serve("responses", "").is_err());
        for elsewhere in [
            "https://evil.example",
            "http://cloudcode-pa.googleapis.com",
            "https://cloudcode-pa.googleapis.com:8443",
            "https://cloudcode-pa.googleapis.com.evil.example",
            "https://user@cloudcode-pa.googleapis.com",
            "http://10.0.0.1",
            "not an address",
        ] {
            assert!(ag.may_serve("gemini", elsewhere).is_err(), "{elsewhere}");
        }
        // A loopback stand-in the operator named (the tests name 127.0.0.1).
        assert!(ag.may_serve("gemini", "http://127.0.0.1:9000").is_ok());
        let claude = Providers::built_in().find("anthropic").unwrap();
        assert!(claude.may_serve("anthropic", "https://api.anthropic.com").is_ok());
        assert!(claude.may_serve("messages", "https://evil.example").is_err());
    }

    #[test]
    fn a_tier_goes_by_its_plan() {
        let ag = Providers::built_in().find("google-antigravity").unwrap();
        assert_eq!(ag.plan_of(Some("g1-ultra-tier"), None).unwrap().name, "Ultra");
        assert_eq!(ag.plan_of(Some("free-tier"), None).unwrap().worth, 0.25);
        assert_eq!(ag.plan_of(Some("odd-tier"), Some("Google AI Pro")).unwrap().name, "Pro");
        assert!(ag.plan_of(None, None).is_none());
        assert_eq!(ag.worth_of(Some("ultra")), Some(4.0));
    }
}
