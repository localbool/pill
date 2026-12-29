//! `pill-release-sign`: signs a release from a browser.
//!
//! A console on the owner's tailnet (`https://<rp_id>`, a proxy in front of
//! a loopback port). It holds no key and can sign nothing: every signature
//! is a tap of a YubiKey, with its PIN, in the browser that is open on it,
//! and is checked here against the release root before it is kept. What it
//! can do without one is read a draft release and say what is wrong with it.
//!
//! - `/enroll`: a new YubiKey read into a release key, and tried
//!   ([`enroll`]).
//! - `/r/<version>`: a draft release checked, signed and published
//!   ([`release`]).
//!
//! A page of another site can reach a console on a tailnet as its owner's
//! browser can, so nothing but this site's own pages is answered: `Host` is
//! this site's, and a `POST` carries its `Origin` and says it is
//! same-origin. The pages run their own script and style alone.

pub mod cbor;
pub mod enroll;
pub mod pages;
pub mod progress;
pub mod release;
pub mod tools;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use pill_release::root::{Root, RootKey};
use pill_release::{webauthn, WebAuthnKey, WebAuthnSig};
use serde::Deserialize;
use serde_json::{json, Value};

/// How long a session is good for.
pub const TTL: Duration = Duration::from_secs(30 * 60);
const SELFTEST_NAMESPACE: &str = "pill-enroll-selftest";
const ENROLLS: usize = 16;

pub struct Config {
    /// The site: its host name, which the keys are for.
    pub rp_id: String,
    pub repo: String,
    /// The root every signature is checked against.
    pub root: Root,
    /// Given on the command line, for a fork: passed on to `pill-release`.
    pub root_file: Option<PathBuf>,
    pub releases_url: String,
    /// Where releases are downloaded to, each in a folder of its own.
    pub work: PathBuf,
    pub gh: PathBuf,
    pub curl: PathBuf,
    pub pill_release: PathBuf,
    /// Whether there is somewhere to publish to (R2_ENDPOINT).
    pub can_publish: bool,
    /// How long a download that was cut short waits to go on: longer, up to
    /// 30 times this, while it gets nowhere.
    pub retry_pause: Duration,
}

pub struct App {
    pub config: Config,
    enrolls: Mutex<HashMap<String, Enroll>>,
    release: Mutex<Option<release::Release>>,
}

/// An enrollment begun: waiting for the new key, or for the key to be tried.
struct Enroll {
    begun: Instant,
    id: String,
    /// The YubiKey it is on ([`RootKey::device`]).
    device: String,
    stage: EnrollStage,
}

enum EnrollStage {
    New { challenge: String },
    Try { key: Box<WebAuthnKey>, nonce: [u8; 32] },
}

/// A request refused, and why in words for the owner.
#[derive(Debug)]
pub struct Refusal {
    status: StatusCode,
    pub error: String,
}

impl Refusal {
    fn new(status: StatusCode, error: impl Into<String>) -> Refusal {
        Refusal { status, error: error.into() }
    }
    pub fn bad(error: impl Into<String>) -> Refusal {
        Refusal::new(StatusCode::BAD_REQUEST, error)
    }
    pub fn conflict(error: impl Into<String>) -> Refusal {
        Refusal::new(StatusCode::CONFLICT, error)
    }
    pub fn not_found(error: impl Into<String>) -> Refusal {
        Refusal::new(StatusCode::NOT_FOUND, error)
    }
    pub fn failed(error: impl Into<String>) -> Refusal {
        Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, error)
    }
    /// A session that never was, was used, or is too old: which is not said.
    pub fn gone() -> Refusal {
        Refusal::new(StatusCode::GONE, "this was used already or is too old: start again")
    }
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.error }))).into_response()
    }
}

/// What a browser answers a request for a signature with, in base64url.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Assertion {
    credential_id: String,
    authenticator_data: String,
    client_data: String,
    signature: String,
}

fn bytes_of(text: &str, what: &str) -> Result<Vec<u8>, String> {
    URL_SAFE_NO_PAD.decode(text).map_err(|_| format!("the browser's {what} is not base64url"))
}

fn random<const N: usize>() -> Result<[u8; N], Refusal> {
    let mut out = [0; N];
    getrandom::fill(&mut out).map_err(|err| Refusal::failed(format!("no random numbers: {err}")))?;
    Ok(out)
}

pub fn random_id() -> Result<String, Refusal> {
    Ok(random::<32>()?.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn challenge_of(namespace: &str, message: &[u8]) -> String {
    webauthn::challenge_text(namespace, message).unwrap_or_default()
}

/// The signature `assertion` holds over `message`, by whichever of `keys`
/// made it and `check` takes: that key's id, and the signature armored.
pub fn sign_with(
    keys: &[(String, WebAuthnKey)],
    rp_id: &str,
    namespace: &str,
    message: &[u8],
    assertion: &Assertion,
    check: impl Fn(String) -> Result<(), pill_release::Error>,
) -> Result<(String, String), String> {
    let credential = bytes_of(&assertion.credential_id, "credential id")?;
    let auth = bytes_of(&assertion.authenticator_data, "authenticatorData")?;
    let client = bytes_of(&assertion.client_data, "clientDataJSON")?;
    let signature = bytes_of(&assertion.signature, "signature")?;
    enroll::check_hardware(webauthn::check_authenticator_data(&auth, rp_id, true).map_err(|e| e.to_string())?)?;
    let mut last = "this YubiKey is not one of the release keys".to_owned();
    for (id, key) in keys {
        // A key whose credential is known is the only one that can match it.
        if key.credential_id.as_ref().is_some_and(|known| *known != credential) {
            continue;
        }
        let sig = WebAuthnSig {
            namespace: namespace.to_owned(),
            rp_id: key.rp_id.clone(),
            spki: key.spki,
            authenticator_data: auth.clone(),
            client_data: client.clone(),
            signature: signature.clone(),
        };
        let armored = sig.to_armored();
        match sig.verify(message, namespace, true).and_then(|()| check(armored.clone())) {
            Ok(()) => return Ok((id.clone(), armored)),
            Err(err) => last = err.to_string(),
        }
    }
    Err(last)
}

impl App {
    pub fn new(config: Config) -> Arc<App> {
        Arc::new(App { config, enrolls: Mutex::default(), release: Mutex::default() })
    }

    fn release(&self) -> MutexGuard<'_, Option<release::Release>> {
        self.release.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether a release is being published now.
    pub fn is_publishing(&self) -> bool {
        self.release().as_ref().is_some_and(release::Release::is_publishing)
    }

    /// Makes the release open now `by` older, for the tests alone.
    pub fn age_release_for_tests(&self, by: Duration) {
        if let Some(release) = self.release().as_mut() {
            release.age(by);
        }
    }

    /// Changes the release of `id`, if it is still the one open.
    fn with_release(&self, id: &str, change: impl FnOnce(&mut release::Release)) {
        if let Some(release) = self.release().as_mut().filter(|r| r.id == id) {
            change(release);
        }
    }

    /// The root's WebAuthn keys for this site that are not revoked.
    pub fn keys(&self) -> Vec<(String, WebAuthnKey)> {
        self.config.root.webauthn().into_iter().filter(|(_, key)| key.rp_id == self.config.rp_id).map(|(root, key)| (root.id.clone(), key)).collect()
    }

    /// Their credentials, for the browser to ask for.
    fn credentials(&self) -> Vec<String> {
        self.keys().iter().filter_map(|(_, key)| key.credential_id.as_ref()).map(|id| URL_SAFE_NO_PAD.encode(id)).collect()
    }

    /// Takes an enrollment out: whatever comes of it, it is used.
    fn take_enroll(&self, session: &str) -> Result<Enroll, Refusal> {
        let enroll = self.enrolls.lock().unwrap_or_else(PoisonError::into_inner).remove(session);
        enroll.filter(|e| e.begun.elapsed() <= TTL).ok_or_else(Refusal::gone)
    }

    fn put_enroll(&self, enroll: Enroll) -> Result<String, Refusal> {
        let session = random_id()?;
        let mut held = self.enrolls.lock().unwrap_or_else(PoisonError::into_inner);
        held.retain(|_, e| e.begun.elapsed() <= TTL);
        // Never more than a few: the oldest gives way.
        while held.len() >= ENROLLS {
            let Some(oldest) = held.iter().min_by_key(|(_, e)| e.begun).map(|(k, _)| k.clone()) else { break };
            held.remove(&oldest);
        }
        held.insert(session.clone(), enroll);
        Ok(session)
    }
}

/// Refuses to listen anywhere but on this machine: the tailnet's proxy is
/// the only way in.
pub fn check_bind(addr: SocketAddr) -> Result<(), String> {
    if addr.ip().is_loopback() {
        Ok(())
    } else {
        Err(format!("{addr} is not a loopback address: pill-release-sign listens on this machine alone, behind a proxy on the tailnet"))
    }
}

/// Refuses a releases address that is not https, but for one on this machine.
pub fn check_releases_url(url: &str) -> Result<(), String> {
    let plain = |rest: &str| !rest.is_empty() && !rest.starts_with('/') && !rest.contains(|c: char| c.is_whitespace() || c.is_control() || matches!(c, '@' | '?' | '#' | '\\'));
    let host = |rest: &str| {
        let authority = rest.split('/').next().unwrap_or_default().to_owned();
        match authority.rsplit_once(':') {
            Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => host.to_owned(),
            _ => authority,
        }
    };
    let good = match (url.strip_prefix("https://"), url.strip_prefix("http://")) {
        (Some(rest), _) => plain(rest),
        (_, Some(rest)) => plain(rest) && matches!(host(rest).as_str(), "127.0.0.1" | "[::1]" | "localhost"),
        _ => false,
    };
    if good {
        Ok(())
    } else {
        Err(format!("{url} is not an https:// address (http:// is for this machine alone)"))
    }
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/healthz", get(|| async { Json(json!({ "ok": true })) }))
        .route("/", get(home))
        .route("/r", get(find))
        .route("/r/{version}", get(release_page))
        .route("/enroll", get(enroll_page))
        .route("/static/app.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], pages::JS) }))
        .route("/static/app.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], pages::CSS) }))
        .route("/api/enroll/begin", post(enroll_begin))
        .route("/api/enroll/finish", post(enroll_finish))
        .route("/api/enroll/selftest-finish", post(enroll_try))
        .route("/api/release/{version}/prepare", post(prepare))
        .route("/api/release/{version}/sign-manifest", post(sign_manifest))
        .route("/api/release/{version}/sign-whats-new", post(sign_whats_new))
        .route("/api/release/{version}/publish", post(publish))
        .fallback(|| async { Refusal::not_found("there is nothing here") })
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(axum::middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

/// The one value of a header, or none when it is missing, said twice or not
/// text.
fn only<'a>(headers: &'a HeaderMap, name: &HeaderName) -> Option<&'a str> {
    let mut all = headers.get_all(name).iter();
    match (all.next(), all.next()) {
        (Some(value), None) => value.to_str().ok(),
        _ => None,
    }
}

/// Whether a request is of this site, and may change something if it asks to.
fn admit(config: &Config, request: &Request) -> Result<(), &'static str> {
    let site = |host: &str| host.eq_ignore_ascii_case(&config.rp_id) || host.strip_suffix(":443").is_some_and(|h| h.eq_ignore_ascii_case(&config.rp_id));
    let headers = request.headers();
    let host = only(headers, &header::HOST).ok_or("no Host")?;
    // The proxy's own check that this is up comes by address.
    let health = request.uri().path() == "/healthz" && request.method() == Method::GET && host.parse::<SocketAddr>().is_ok_and(|a| a.ip().is_loopback());
    if !(site(host) || health) || request.uri().authority().is_some_and(|a| !site(a.as_str())) {
        return Err("not this site's Host");
    }
    if matches!(*request.method(), Method::GET | Method::HEAD) {
        return Ok(());
    }
    if only(headers, &header::ORIGIN) != Some(format!("https://{}", config.rp_id).as_str()) {
        return Err("not from this site (Origin)");
    }
    if only(headers, &HeaderName::from_static("sec-fetch-site")) != Some("same-origin") {
        return Err("not from this site (Sec-Fetch-Site)");
    }
    Ok(())
}

async fn guard(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    let mut response = match admit(&app.config, &request) {
        Ok(()) => next.run(request).await,
        Err(why) => Refusal::new(StatusCode::FORBIDDEN, why).into_response(),
    };
    for (name, value) in [
        (
            "content-security-policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        ),
        ("x-frame-options", "DENY"),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("cache-control", "no-store"),
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-resource-policy", "same-origin"),
        ("permissions-policy", "publickey-credentials-get=(self), publickey-credentials-create=(self)"),
    ] {
        response.headers_mut().insert(HeaderName::from_static(name), HeaderValue::from_static(value));
    }
    response
}

async fn home(State(app): State<Arc<App>>) -> Html<String> {
    Html(pages::home(&app))
}

#[derive(Deserialize)]
struct Find {
    version: String,
}

async fn find(Query(find): Query<Find>) -> Result<Redirect, Refusal> {
    let version = release::version_of(find.version.trim().trim_start_matches('v'))?;
    Ok(Redirect::to(&format!("/r/{version}")))
}

async fn release_page(State(app): State<Arc<App>>, Path(version): Path<String>) -> Result<Html<String>, Refusal> {
    Ok(Html(pages::release(&app, &release::version_of(&version)?)))
}

async fn enroll_page(State(app): State<Arc<App>>) -> Html<String> {
    Html(pages::enroll(&app))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EnrollBegin {}

async fn enroll_begin(State(app): State<Arc<App>>, Json(EnrollBegin {}): Json<EnrollBegin>) -> Result<Json<Value>, Refusal> {
    let challenge = URL_SAFE_NO_PAD.encode(random::<32>()?);
    let user = URL_SAFE_NO_PAD.encode(random::<16>()?);
    let session = app.put_enroll(Enroll { begun: Instant::now(), id: String::new(), device: String::new(), stage: EnrollStage::New { challenge: challenge.clone() } })?;
    Ok(Json(json!({ "session": session, "challenge": challenge, "user": user, "rp_id": app.config.rp_id, "known": app.credentials() })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EnrollFinish {
    session: String,
    id: String,
    device: String,
    attestation_object: String,
    client_data: String,
}

async fn enroll_finish(State(app): State<Arc<App>>, Json(body): Json<EnrollFinish>) -> Result<Json<Value>, Refusal> {
    let begun = app.take_enroll(&body.session)?;
    let EnrollStage::New { challenge } = begun.stage else { return Err(Refusal::gone()) };
    if !enroll::valid_id(&body.id) {
        return Err(Refusal::bad("a key's name is letters, digits, `.`, `_` and `-`"));
    }
    if !enroll::valid_id(&body.device) {
        return Err(Refusal::bad("say which YubiKey it is, in letters, digits, `.`, `_` and `-`: the same name for every key on it"));
    }
    if app.config.root.keys.iter().any(|k| k.id == body.id) {
        return Err(Refusal::conflict(format!("a release key is named {} already", body.id)));
    }
    let object = bytes_of(&body.attestation_object, "attestation object").map_err(Refusal::bad)?;
    let client = bytes_of(&body.client_data, "clientDataJSON").map_err(Refusal::bad)?;
    let key = enroll::read_new_key(&object, &client, &challenge, &app.config.rp_id).map_err(Refusal::bad)?;
    let nonce = random::<32>()?;
    let credential = key.credential_id.as_ref().map(|id| URL_SAFE_NO_PAD.encode(id));
    let ask = json!({ "challenge": challenge_of(SELFTEST_NAMESPACE, &nonce), "credentials": [credential] });
    let session = app.put_enroll(Enroll { begun: Instant::now(), id: body.id, device: body.device, stage: EnrollStage::Try { key: Box::new(key), nonce } })?;
    Ok(Json(json!({ "session": session, "ask": ask })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Signed {
    session: String,
    assertion: Assertion,
}

/// The new key signs once before it is shown: one that cannot (its PIN not
/// set, its answer not read right here) is found out now, not at a release.
async fn enroll_try(State(app): State<Arc<App>>, Json(body): Json<Signed>) -> Result<Json<Value>, Refusal> {
    let begun = app.take_enroll(&body.session)?;
    let EnrollStage::Try { key, nonce } = begun.stage else { return Err(Refusal::gone()) };
    let entry = RootKey { id: begun.id.clone(), key: key.to_line(), require_uv: true, device: Some(begun.device) };
    let fingerprint = key.fingerprint();
    sign_with(&[(begun.id, *key)], &app.config.rp_id, SELFTEST_NAMESPACE, &nonce, &body.assertion, |_| Ok(())).map_err(Refusal::bad)?;
    // As a root would hold it, beside the keys there are.
    let mut root = app.config.root.clone();
    root.keys.push(entry.clone());
    root.validate().map_err(|err| Refusal::conflict(err.to_string()))?;
    Ok(Json(json!({ "key": entry, "fingerprint": fingerprint })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prepare {
    /// Given: where that release is. Left out: its checks are started.
    session: Option<String>,
    #[serde(default)]
    manifest: release::Wanted,
}

async fn prepare(State(app): State<Arc<App>>, Path(version): Path<String>, Json(body): Json<Prepare>) -> Result<Json<Value>, Refusal> {
    let version = release::version_of(&version)?;
    match body.session {
        Some(session) => release::status(&app, &version, &session),
        None => release::open(&app, &version, body.manifest),
    }
    .map(Json)
}

async fn sign_manifest(State(app): State<Arc<App>>, Path(version): Path<String>, Json(body): Json<Signed>) -> Result<Json<Value>, Refusal> {
    release::sign(&app, &release::version_of(&version)?, &body.session, release::Tap::Manifest, &body.assertion).map(Json)
}

async fn sign_whats_new(State(app): State<Arc<App>>, Path(version): Path<String>, Json(body): Json<Signed>) -> Result<Json<Value>, Refusal> {
    release::sign(&app, &release::version_of(&version)?, &body.session, release::Tap::WhatsNew, &body.assertion).map(Json)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Publish {
    session: String,
    dry_run: bool,
}

async fn publish(State(app): State<Arc<App>>, Path(version): Path<String>, Json(body): Json<Publish>) -> Result<Json<Value>, Refusal> {
    release::publish(&app, &release::version_of(&version)?, &body.session, body.dry_run).await.map(Json)
}
