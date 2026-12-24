//! Finding a Google subscription's Cloud Code project.
//!
//! Every request to Cloud Code names the account's project
//! (`cloudaicompanionProject`). After a sign-in, and again when Cloud Code
//! refuses the project, the hub asks `loadCodeAssist` for it; an account
//! with none yet is onboarded (`onboardUser`, its default tier), and the
//! answer is waited for at most twice. A project is never made up: an
//! account with none is told so, and its requests wait for one.
//!
//! What these calls carry is the descriptor's to say, as its own client
//! sends them. Antigravity's sends no `X-Goog-Api-Client` and no
//! `Client-Metadata` (Google does not give a project to a call that has
//! them). A descriptor may name a `mode` for `loadCodeAssist`, never sent on
//! `onboardUser`, which refuses it with a 400.

use std::time::Duration;

use http_body_util::Full;
use hyper::body::Bytes;
use serde_json::{json, Value};

use crate::decisions::Https;
use crate::oauth::call;
use crate::providers::{platform_enum, Descriptor};

/// How long one call may take.
const WITHIN: Duration = Duration::from_secs(30);
/// How many times an onboarding is asked for before giving up for now.
const ONBOARD_TRIES: u32 = 2;
/// The most of an error answer's body kept in the reason given.
const SNIPPET_MOST: usize = 300;

/// What was found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub project: String,
    /// The tier's id (`paidTier`, else `currentTier`).
    pub tier: Option<String>,
    /// Its name, as the provider gives it.
    pub tier_name: Option<String>,
    /// Whether Google named a paid tier (`paidTier`): an account with none
    /// is a free one.
    pub paid: bool,
}

/// Why nothing was found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Missed {
    /// The token was refused (401): renew it and ask again.
    Refused(String),
    /// Nothing for now: try later.
    Later(String),
}

impl std::fmt::Display for Missed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Missed::Refused(why) | Missed::Later(why) => f.write_str(why),
        }
    }
}

/// The `metadata` its own client sends, with this machine's platform.
fn metadata(descriptor: &Descriptor) -> Value {
    let mut metadata = descriptor.identity.as_ref().map(|i| i.metadata.clone()).unwrap_or(Value::Null);
    if let Some(map) = metadata.as_object_mut() {
        if map.get("platform").and_then(Value::as_str) == Some("{platform}") {
            map.insert("platform".into(), json!(platform_enum()));
        }
    }
    if metadata.is_null() {
        json!({})
    } else {
        metadata
    }
}

/// The headers of a project call, as its own client sends them.
pub fn headers(descriptor: &Descriptor, access: &str) -> Vec<(&'static str, String)> {
    let identity = descriptor.identity.clone().unwrap_or_default();
    let mut headers = vec![("content-type", "application/json".to_owned()), ("authorization", format!("Bearer {access}"))];
    if let Some(agent) = identity.load_user_agent.as_deref().or(identity.user_agent.as_deref()) {
        headers.push(("user-agent", descriptor.fill(agent).replace("{model}", "unknown")));
    }
    if let Some(client) = identity.load_api_client.as_deref() {
        headers.push(("x-goog-api-client", client.to_owned()));
    }
    if identity.load_client_metadata {
        headers.push(("client-metadata", metadata(descriptor).to_string()));
    }
    headers
}

/// The body of `loadCodeAssist`: the metadata, and the `mode` the
/// descriptor names.
fn load_body(descriptor: &Descriptor) -> Value {
    let mut body = json!({ "metadata": metadata(descriptor) });
    if let Some(mode) = descriptor.identity.as_ref().and_then(|i| i.load_mode) {
        body["mode"] = json!(mode);
    }
    body
}

/// The body of `onboardUser`: the tier and the metadata, never a `mode`
/// (Google answers 400 to one).
fn onboard_body(descriptor: &Descriptor, tier_id: &str) -> Value {
    json!({ "tierId": tier_id, "metadata": metadata(descriptor) })
}

/// A short look at an error answer for the reason given: one line, at most
/// [`SNIPPET_MOST`] characters, the token never in it.
fn snippet(answer: &[u8], access: &str) -> String {
    let text = String::from_utf8_lossy(answer);
    let mut text: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if !access.trim().is_empty() {
        text = text.replace(access.trim(), "[token]");
    }
    let mut short: String = text.chars().take(SNIPPET_MOST).collect();
    if short.len() < text.len() {
        short.push('…');
    }
    short
}

async fn post(client: &Https, descriptor: &Descriptor, access: &str, method: &str, body: Value) -> Result<Value, Missed> {
    let base = descriptor.control_address.as_deref().unwrap_or(&descriptor.address).trim_end_matches('/');
    let url = format!("{base}/v1internal:{method}");
    let mut request = hyper::Request::post(&url);
    for (name, value) in headers(descriptor, access) {
        request = request.header(name, value);
    }
    let request = request.body(Full::new(Bytes::from(body.to_string()))).map_err(|_| Missed::Later(format!("{method} cannot be called")))?;
    let (status, answer) = call(client, request, WITHIN).await.map_err(Missed::Later)?;
    match status {
        200..=299 => serde_json::from_slice(&answer).map_err(|_| Missed::Later(format!("{method} answered with no JSON"))),
        401 => Err(Missed::Refused(format!("{method} refused the token (401)"))),
        _ => {
            let said = snippet(&answer, access);
            Err(Missed::Later(if said.is_empty() { format!("{method} answered {status}") } else { format!("{method} answered {status}: {said}") }))
        }
    }
}

/// The project in a `cloudaicompanionProject`: a string, or `{id}`.
pub fn project_in(value: &Value) -> Option<String> {
    let project = value.get("cloudaicompanionProject")?;
    let id = project.as_str().or_else(|| project.get("id").and_then(Value::as_str))?;
    let id = id.trim();
    (!id.is_empty()).then(|| id.to_owned())
}

/// The tier in a `loadCodeAssist` answer: its paid tier, else its current one.
pub fn tier_in(value: &Value) -> (Option<String>, Option<String>) {
    let tier = value.get("paidTier").filter(|t| t.get("id").is_some()).or_else(|| value.get("currentTier"));
    let field = |key: &str| tier.and_then(|t| t.get(key)).and_then(Value::as_str).map(str::to_owned);
    (field("id"), field("name"))
}

/// Whether a `loadCodeAssist` answer names a paid tier.
pub fn paid_in(value: &Value) -> bool {
    value.get("paidTier").and_then(|t| t.get("id")).and_then(Value::as_str).is_some_and(|id| !id.trim().is_empty())
}

/// The tier an account with no project is onboarded to: the default of
/// those allowed, else its current one, else the free tier.
fn onboard_tier(value: &Value) -> String {
    let allowed = value.get("allowedTiers").and_then(Value::as_array);
    allowed
        .and_then(|tiers| tiers.iter().find(|t| t.get("isDefault").and_then(Value::as_bool) == Some(true)))
        .and_then(|t| t.get("id"))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| tier_in(value).0)
        .unwrap_or_else(|| "free-tier".to_owned())
}

/// Finds the account's project, onboarding it where it has none. `wait`
/// is how long to wait between onboarding tries (12 s and a little more,
/// except in tests).
pub async fn discover_project(client: &Https, descriptor: &Descriptor, access: &str, wait: Duration) -> Result<Found, Missed> {
    let loaded = post(client, descriptor, access, "loadCodeAssist", load_body(descriptor)).await?;
    let (tier, tier_name) = tier_in(&loaded);
    let paid = paid_in(&loaded);
    if let Some(project) = project_in(&loaded) {
        return Ok(Found { project, tier, tier_name, paid });
    }
    let tier_id = onboard_tier(&loaded);
    for attempt in 0..ONBOARD_TRIES {
        if attempt > 0 {
            tokio::time::sleep(wait).await;
        }
        let answer = post(client, descriptor, access, "onboardUser", onboard_body(descriptor, &tier_id)).await?;
        let done = answer.get("done").and_then(Value::as_bool).unwrap_or(false);
        let project = answer.get("response").and_then(project_in).or_else(|| project_in(&answer));
        if let (true, Some(project)) = (done, project) {
            return Ok(Found { project, tier: tier.clone().or(Some(tier_id.clone())), tier_name: tier_name.clone(), paid });
        }
    }
    Err(Missed::Later("Google has not given the account a Cloud Code project yet; it is asked again later".into()))
}

/// The wait between onboarding tries: 12 s and up to 3 s more.
pub fn onboard_wait() -> Duration {
    let mut byte = [0u8; 1];
    let _ = getrandom::fill(&mut byte);
    Duration::from_millis(12_000 + (byte[0] as u64 * 3_000 / 255))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A request the fake Cloud Code saw.
    #[derive(Clone, Debug)]
    pub(crate) struct Seen {
        pub path: String,
        pub headers: Vec<(String, String)>,
        pub body: String,
    }

    impl Seen {
        pub fn header(&self, name: &str) -> Option<&str> {
            self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
        }
    }

    /// A Cloud Code on a local port: each request is answered by `answer`
    /// from its path, and kept.
    pub(crate) async fn fake(answer: impl Fn(&Seen) -> (u16, String) + Send + Sync + 'static) -> (String, Arc<Mutex<Vec<Seen>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let kept = seen.clone();
        let answer = Arc::new(answer);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let (kept, answer) = (kept.clone(), answer.clone());
                tokio::spawn(async move {
                    let mut got = Vec::new();
                    let mut buf = [0u8; 8192];
                    let seen = loop {
                        let n = socket.read(&mut buf).await.unwrap_or(0);
                        got.extend_from_slice(&buf[..n]);
                        let text = String::from_utf8_lossy(&got).to_string();
                        if let Some(head) = text.find("\r\n\r\n") {
                            let mut lines = text[..head].lines();
                            let path = lines.next().unwrap_or_default().split(' ').nth(1).unwrap_or_default().to_owned();
                            let headers: Vec<(String, String)> = lines.filter_map(|l| l.split_once(':')).map(|(n, v)| (n.trim().to_ascii_lowercase(), v.trim().to_owned())).collect();
                            let length = headers.iter().find(|(n, _)| n == "content-length").and_then(|(_, v)| v.parse::<usize>().ok()).unwrap_or(0);
                            if got.len() >= head + 4 + length {
                                break Seen { path, headers, body: text[head + 4..].to_owned() };
                            }
                        }
                        if n == 0 {
                            return;
                        }
                    };
                    let (status, body) = answer(&seen);
                    kept.lock().unwrap().push(seen);
                    let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                    let _ = socket.write_all(reply.as_bytes()).await;
                });
            }
        });
        (base, seen)
    }

    fn at(flavor: &str, base: &str) -> Descriptor {
        let mut d = (*crate::providers::registry().find(flavor).unwrap()).clone();
        d.control_address = Some(base.to_owned());
        d
    }

    /// Antigravity's descriptor, as one whose client sends its API client,
    /// its metadata header and a `mode` on `loadCodeAssist`.
    fn with_load_options(base: &str) -> Descriptor {
        let mut d = at("google-antigravity", base);
        let identity = d.identity.get_or_insert_with(Default::default);
        identity.load_user_agent = Some("google-api-nodejs-client/9.15.1".into());
        identity.load_api_client = Some("google-cloud-sdk vscode_cloudshelleditor/0.1".into());
        identity.load_client_metadata = true;
        identity.load_mode = Some(1);
        d
    }

    #[tokio::test]
    async fn a_project_is_read_as_a_string_or_an_object_with_the_flavors_own_headers() {
        let client = crate::decisions::https(&[]).unwrap();
        let (base, seen) = fake(|_| (200, r#"{"cloudaicompanionProject":"proj-a","currentTier":{"id":"free-tier","name":"Free"},"paidTier":{"id":"g1-pro-tier","name":"Google AI Pro"}}"#.into())).await;
        let found = discover_project(&client, &at("google-antigravity", &base), "acc", Duration::ZERO).await.unwrap();
        assert_eq!(found, Found { project: "proj-a".into(), tier: Some("g1-pro-tier".into()), tier_name: Some("Google AI Pro".into()), paid: true });
        let s = seen.lock().unwrap()[0].clone();
        assert_eq!(s.path, "/v1internal:loadCodeAssist");
        assert_eq!(s.header("authorization"), Some("Bearer acc"));
        assert!(s.header("user-agent").unwrap().starts_with("antigravity/hub/2.24.0 "));
        assert!(s.header("x-goog-api-client").is_none() && s.header("client-metadata").is_none(), "Antigravity's own client sends neither");
        let body: Value = serde_json::from_str(&s.body).unwrap();
        assert_eq!(body["metadata"]["ideType"], 9);
        assert!(body["metadata"]["platform"].is_number());
        assert!(body.get("mode").is_none());

        let (base, seen) = fake(|_| (200, r#"{"cloudaicompanionProject":{"id":"proj-b"},"currentTier":{"id":"standard-tier"}}"#.into())).await;
        let found = discover_project(&client, &with_load_options(&base), "acc", Duration::ZERO).await.unwrap();
        assert_eq!((found.project.as_str(), found.tier.as_deref(), found.paid), ("proj-b", Some("standard-tier"), false), "no paid tier named: free");
        let s = seen.lock().unwrap()[0].clone();
        assert_eq!(s.header("user-agent"), Some("google-api-nodejs-client/9.15.1"));
        assert!(s.header("x-goog-api-client").is_some() && s.header("client-metadata").is_some());
        assert_eq!(serde_json::from_str::<Value>(&s.body).unwrap()["mode"], 1);
    }

    #[tokio::test]
    async fn an_account_with_no_project_is_onboarded_and_waited_for_and_none_is_ever_made_up() {
        let client = crate::decisions::https(&[]).unwrap();
        let tries = Arc::new(Mutex::new(0));
        let counted = tries.clone();
        let (base, seen) = fake(move |s| {
            if s.path.ends_with("loadCodeAssist") {
                return (200, r#"{"allowedTiers":[{"id":"legacy-tier"},{"id":"free-tier","isDefault":true}]}"#.into());
            }
            let mut n = counted.lock().unwrap();
            *n += 1;
            if *n == 1 {
                (200, r#"{"done":false}"#.into())
            } else {
                (200, r#"{"done":true,"response":{"cloudaicompanionProject":{"id":"proj-new"}}}"#.into())
            }
        })
        .await;
        let found = discover_project(&client, &at("google-antigravity", &base), "acc", Duration::from_millis(10)).await.unwrap();
        assert_eq!((found.project.as_str(), found.tier.as_deref()), ("proj-new", Some("free-tier")));
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen.iter().filter(|s| s.path.ends_with("onboardUser")).count(), 2);
        assert_eq!(serde_json::from_str::<Value>(&seen[1].body).unwrap()["tierId"], "free-tier");

        // Never done: nothing is made up.
        let (base, _) = fake(|s| if s.path.ends_with("loadCodeAssist") { (200, "{}".into()) } else { (200, r#"{"done":false}"#.into()) }).await;
        let missed = discover_project(&client, &at("google-antigravity", &base), "acc", Duration::from_millis(1)).await.unwrap_err();
        assert!(matches!(missed, Missed::Later(_)), "{missed:?}");
        // A refused token says so, for a renewal.
        let (base, _) = fake(|_| (401, r#"{"error":{"code":401}}"#.into())).await;
        assert!(matches!(discover_project(&client, &at("google-antigravity", &base), "acc", Duration::ZERO).await, Err(Missed::Refused(_))));
    }

    /// A `mode` is named on `loadCodeAssist` alone: Google's `onboardUser`
    /// refuses one with a 400.
    #[tokio::test]
    async fn a_mode_is_never_sent_on_onboarding() {
        let client = crate::decisions::https(&[]).unwrap();
        let (base, seen) = fake(|s| {
            if s.path.ends_with("loadCodeAssist") {
                return (200, r#"{"allowedTiers":[{"id":"free-tier","isDefault":true}]}"#.into());
            }
            if serde_json::from_str::<Value>(&s.body).unwrap().get("mode").is_some() {
                return (400, r#"{"error":{"code":400,"message":"Invalid JSON payload received. Unknown name \"mode\"","status":"INVALID_ARGUMENT"}}"#.into());
            }
            (200, r#"{"done":true,"response":{"cloudaicompanionProject":{"id":"proj-g"}}}"#.into())
        })
        .await;
        let found = discover_project(&client, &with_load_options(&base), "acc", Duration::ZERO).await.unwrap();
        assert_eq!(found.project, "proj-g");
        let seen = seen.lock().unwrap().clone();
        let load: Value = serde_json::from_str(&seen[0].body).unwrap();
        let onboard: Value = serde_json::from_str(&seen[1].body).unwrap();
        assert_eq!((seen[0].path.as_str(), &load["mode"]), ("/v1internal:loadCodeAssist", &json!(1)));
        assert_eq!(seen[1].path, "/v1internal:onboardUser");
        assert!(onboard.get("mode").is_none(), "{onboard}");
        assert_eq!(onboard["tierId"], "free-tier");
        assert!(onboard["metadata"]["platform"].is_number());
    }

    /// An error answer is shown in part, on one line, never with the token.
    #[tokio::test]
    async fn an_error_answer_is_told_in_part_and_never_with_the_token() {
        let client = crate::decisions::https(&[]).unwrap();
        let long = "x".repeat(2_000);
        let (base, _) = fake(move |_| (403, format!("{{\"error\":{{\"message\":\"PERMISSION_DENIED for ya29.secret-token\n{long}\"}}}}"))).await;
        let missed = discover_project(&client, &at("google-antigravity", &base), "ya29.secret-token", Duration::ZERO).await.unwrap_err();
        let Missed::Later(why) = missed else { panic!("{missed:?}") };
        assert!(why.starts_with("loadCodeAssist answered 403: ") && why.contains("PERMISSION_DENIED"), "{why}");
        assert!(!why.contains("ya29.secret-token") && !why.contains('\n'), "{why}");
        assert!(why.chars().count() < SNIPPET_MOST + 60, "{}", why.len());
        assert_eq!(snippet(b"", "t"), "");
    }
}
