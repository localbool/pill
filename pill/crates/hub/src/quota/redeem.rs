//! Claiming a spent saved reset at its provider.
//!
//! The record spends a reset (`account.spend_reset`, or `hub.reset_spend`
//! for one the member armed) and says so (`account.reset_spent`); the hub
//! then claims it here:
//!
//! - Antigravity: `POST /v1internal:claimBankedQuotaReset` with the project,
//!   `resetId` and `requestId`. Its answer holds the new quota summary,
//!   which is written at once. Where a week's reset moved the week's end by
//!   more than an hour, the hub keeps that it restarts the week, for that
//!   scope.
//! - Claude: `POST /api/organizations/{org}/reset_rate_limits` with
//!   `program: cedar_ember`, `grant_id` and `request_id`; the organization
//!   comes from `/api/oauth/profile`.
//! - Codex: `POST /backend-api/wham/rate-limit-reset-credits/consume` with a
//!   `redeem_request_id` made from the workspace and the credit.
//!
//! Each spend is one claim in the store ([`crate::keys::claims`]) under one
//! request id: a dropped answer or a 5xx sends the same id again, a few
//! times over a quarter of an hour, and a hub that restarts takes up the
//! claims still open. Claude and Codex accounts are read again at once
//! after, and the account is back from `limited`.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use http_body_util::Full;
use hyper::body::Bytes;
use pill_gateway::hub::{AccountView, Credentials};
use pill_proto::{Millis, SavedReset, Window};
use serde_json::{json, Value};

use crate::keys::claims::{Claim, ClaimState};
use crate::providers::Descriptor;

/// How a claim ended this try.
#[derive(Clone, Debug, PartialEq)]
pub enum Outcome {
    Done,
    /// No answer that says: sent again under the same id.
    Unconfirmed(String),
    Failed(String),
    /// Its token was refused: renewed once, and sent again.
    Refused,
}

/// The waits between tries of an unconfirmed claim.
/// The hub's own tests wait none.
pub const RETRY_AFTER: [Duration; 4] = if cfg!(test) { [Duration::ZERO; 4] } else { [Duration::from_secs(5), Duration::from_secs(30), Duration::from_secs(120), Duration::from_secs(600)] };

/// How long one try may take.
const WITHIN: Duration = Duration::from_secs(25);

/// What the hub keeps of a claim's provider beside the store: Claude's
/// organization for each account.
fn organizations() -> &'static Mutex<HashMap<String, String>> {
    static ORGS: std::sync::OnceLock<Mutex<HashMap<String, String>>> = std::sync::OnceLock::new();
    ORGS.get_or_init(Mutex::default)
}

/// A fresh request id: a random UUID (v4).
pub fn fresh_id() -> String {
    let mut b = [0u8; 16];
    let _ = getrandom::fill(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

/// What a claim needs of its account, read once before it is sent.
pub struct Target<'a> {
    pub kind: &'a str,
    /// Cloud Code's paths follow the account's address; Claude's and
    /// Codex's its origin.
    pub base: &'a str,
    pub path: &'a str,
    pub access: &'a str,
    pub project: Option<&'a str>,
    /// Codex's workspace (`chatgpt-account-id`).
    pub workspace: Option<&'a str>,
    pub account: &'a str,
    pub descriptor: &'a Descriptor,
}

/// The request id a claim is sent under: Codex's is made from its
/// workspace and credit, so any client sends one id for one credit.
pub fn request_id_for(kind: &str, workspace: Option<&str>, account: &str, reset_id: &str) -> String {
    match kind {
        "codex" => super::codex::redeem_id(workspace.unwrap_or(account), reset_id),
        _ => fresh_id(),
    }
}

/// One HTTP call: its status (0 where no answer came) and its JSON.
async fn call(client: &crate::decisions::Https, method: hyper::Method, url: &str, headers: &[(&str, String)], body: Option<&Value>) -> (u16, Value) {
    let mut request = hyper::Request::builder().method(method).uri(url);
    for (name, value) in headers {
        request = request.header(*name, value.as_str());
    }
    let bytes = body.map(Value::to_string).unwrap_or_default();
    let Ok(request) = request.body(Full::new(Bytes::from(bytes))) else { return (0, Value::Null) };
    match crate::oauth::call(client, request, WITHIN).await {
        Ok((status, answer)) => (status, serde_json::from_slice(&answer).unwrap_or(Value::Null)),
        Err(_) => (0, Value::Null),
    }
}

/// The Claude Code version Claude calls name in their user agent
/// ([`claude_headers`]): the pinned one (`pill/packaging/harness-pins.json`).
pub(crate) const CLAUDE_CLIENT_VERSION: &str = "2.1.358";

/// The headers of a Claude call.
pub fn claude_headers(access: &str) -> Vec<(&'static str, String)> {
    vec![
        ("authorization", format!("Bearer {access}")),
        ("anthropic-beta", "oauth-2025-04-20".into()),
        ("anthropic-version", "2023-06-01".into()),
        ("user-agent", format!("claude-cli/{CLAUDE_CLIENT_VERSION} (external, cli)")),
        ("content-type", "application/json".into()),
        ("accept", "application/json".into()),
    ]
}

/// The headers of a Codex call.
pub fn codex_headers(access: &str, workspace: Option<&str>) -> Vec<(&'static str, String)> {
    let mut h = vec![
        ("authorization", format!("Bearer {access}")),
        ("content-type", "application/json".into()),
        ("accept", "application/json".into()),
        ("openai-beta", "codex-1".into()),
        ("originator", "codex_cli_rs".into()),
        ("user-agent", format!("codex_cli_rs/{}", super::discover::CODEX_CLIENT_VERSION)),
    ];
    if let Some(workspace) = workspace.filter(|w| !w.is_empty()) {
        h.push(("chatgpt-account-id", workspace.to_owned()));
    }
    h
}

/// The headers of a Cloud Code call, as its own client sends them.
pub fn cloudcode_headers(descriptor: &Descriptor, access: &str) -> Vec<(&'static str, String)> {
    let identity = descriptor.identity.clone().unwrap_or_default();
    let mut h = vec![("content-type", "application/json".into()), ("authorization", format!("Bearer {access}"))];
    if let Some(agent) = identity.user_agent.as_deref() {
        h.push(("user-agent", descriptor.fill(agent).replace("{model}", "unknown")));
    }
    match descriptor.flavor.as_deref() {
        Some("antigravity") => {
            if let Some(name) = identity.client_name.as_deref() {
                h.push(("x-client-name", name.to_owned()));
            }
            h.push(("x-client-version", identity.version.clone()));
        }
        _ => {
            if let Some(client) = identity.api_client.as_deref() {
                h.push(("x-goog-api-client", client.to_owned()));
            }
        }
    }
    h
}

/// Claude's organization for an account: kept once read.
async fn organization(client: &crate::decisions::Https, target: &Target<'_>) -> Result<String, String> {
    if let Some(org) = organizations().lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(target.account) {
        return Ok(org.clone());
    }
    let path = target.descriptor.quota.as_ref().and_then(|q| q.profile.as_deref()).unwrap_or("/api/oauth/profile");
    let (status, answer) = call(client, hyper::Method::GET, &format!("{}{path}", target.base), &claude_headers(target.access), None).await;
    match (status, super::claude::organization(&answer)) {
        (200..=299, Some(org)) => {
            organizations().lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(target.account.to_owned(), org.clone());
            Ok(org)
        }
        (401, _) => Err("refused".into()),
        (0, _) => Err("its profile did not answer".into()),
        (status, _) => Err(format!("its profile answered {status} with no organization")),
    }
}

/// What Cloud Code's answer to a claim says.
pub fn antigravity_outcome(status: u16, answer: &Value) -> Outcome {
    let said = answer.pointer("/error/status").and_then(Value::as_str).unwrap_or_default();
    match status {
        200..=299 => Outcome::Done,
        0 => Outcome::Unconfirmed("no answer".into()),
        401 => Outcome::Refused,
        // The same request id seen before: what it did stands, and the
        // account's next reading says what that was.
        409 if said == "ALREADY_EXISTS" => Outcome::Done,
        // Any other conflict (`ABORTED`: two at once) did nothing for sure:
        // sent again under the same id.
        409 => Outcome::Unconfirmed(format!("HTTP 409 {}", if said.is_empty() { "conflict" } else { said })),
        429 => Outcome::Unconfirmed("HTTP 429: asked too often".into()),
        s if s >= 500 => Outcome::Unconfirmed(format!("HTTP {s}")),
        s => Outcome::Failed(answer.pointer("/error/message").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("HTTP {s}"))),
    }
}

/// Sends one claim once. With it, Antigravity's answer: the quota summary.
pub async fn send(client: &crate::decisions::Https, target: &Target<'_>, reset_id: &str, request_id: &str) -> (Outcome, Option<Value>) {
    match target.kind {
        "antigravity" => {
            let body = json!({ "project": target.project.unwrap_or_default(), "resetId": reset_id, "requestId": request_id });
            let url = format!("{}{}", target.base, target.path);
            let (status, answer) = call(client, hyper::Method::POST, &url, &cloudcode_headers(target.descriptor, target.access), Some(&body)).await;
            let outcome = antigravity_outcome(status, &answer);
            let summary = answer.get("quotaSummary").cloned().filter(|_| outcome == Outcome::Done);
            (outcome, summary)
        }
        "claude" => {
            let org = match organization(client, target).await {
                Ok(org) => org,
                Err(why) if why == "refused" => return (Outcome::Refused, None),
                // Nothing was sent: the next try asks again.
                Err(why) => return (Outcome::Unconfirmed(why), None),
            };
            let url = format!("{}{}", target.base, target.path.replace("{org}", &org));
            let body = json!({ "program": "cedar_ember", "grant_id": reset_id, "request_id": request_id });
            let (status, answer) = call(client, hyper::Method::POST, &url, &claude_headers(target.access), Some(&body)).await;
            (super::claude::outcome(status, &answer), None)
        }
        "codex" => {
            let url = format!("{}{}", target.base, target.path);
            let body = json!({ "redeem_request_id": request_id, "credit_id": reset_id });
            let (status, answer) = call(client, hyper::Method::POST, &url, &codex_headers(target.access, target.workspace), Some(&body)).await;
            (super::codex::outcome(status, &answer), None)
        }
        other => (Outcome::Failed(format!("saved resets of the kind `{other}` are not claimed")), None),
    }
}

/// The scheme and host of an address: where Claude's and Codex's own
/// paths begin.
pub fn origin(address: &str) -> String {
    match address.parse::<hyper::Uri>() {
        Ok(uri) => match (uri.scheme_str(), uri.authority()) {
            (Some(scheme), Some(authority)) => format!("{scheme}://{authority}"),
            _ => address.trim_end_matches('/').to_owned(),
        },
        Err(_) => address.trim_end_matches('/').to_owned(),
    }
}

/// Where a claim is sent for an account of a provider, and how.
pub fn base_of(kind: &str, address: &str) -> String {
    match kind {
        "claude" | "codex" => origin(address),
        _ => address.trim_end_matches('/').to_owned(),
    }
}

/// Whether a claim seen to move a week's end by more than an hour means
/// the provider's resets of that scope start the week again.
pub fn restarted(before: &[Window], after: &[Window], cleared: &[&str]) -> bool {
    before.iter().filter(|w| cleared.contains(&w.name.as_str()) && w.span_ms() >= 24 * 3_600_000).any(|b| {
        after.iter().find(|a| a.name == b.name).is_some_and(|a| match (b.resets_at, a.resets_at) {
            (Some(was), Some(now)) => now - was > 3_600_000,
            _ => false,
        })
    })
}

/// Whether the hub may spend an armed reset by itself now: the plan says
/// now, the account was read within 10 minutes with no error, and the
/// provider says it can be spent and has not lapsed.
pub fn may_spend_by_itself(reset: &SavedReset, windows: &[Window], planned_now: bool, now: Millis) -> bool {
    let fresh = !windows.is_empty() && windows.iter().all(|w| w.error.is_none() && w.read_at.is_some_and(|at| now - at < 10 * 60_000 && at <= now));
    planned_now && fresh && reset.when_best && reset.usable && reset.ineligible_reason.is_none() && reset.left > 0 && !reset.expired(now)
}

/// Sends a claim until it is settled or its tries are spent: the same
/// request id each time. Never while a move copies the hub, nor once it has
/// moved: left open as it is, it is sent again by the hub that is left
/// standing, under that same id. Returns where it stands, and Antigravity's summary.
pub async fn settle<R, F>(
    keys: &crate::keys::Keys,
    client: &crate::decisions::Https,
    target: &Target<'_>,
    claim: &Claim,
    mut renew: R,
    now: &(dyn Fn() -> Millis + Send + Sync),
    waits: &[Duration],
) -> (ClaimState, Option<Value>)
where
    R: FnMut() -> F,
    F: std::future::Future<Output = Option<String>>,
{
    if !claim.state.open() {
        return (claim.state, None);
    }
    let mut access = target.access.to_owned();
    let mut renewed = false;
    let mut tries = 0usize;
    loop {
        // Each try, not the first alone: they go on for a quarter of an hour.
        if keys.not_moving().is_err() {
            return (claim.state, None);
        }
        let t = Target { access: &access, ..*target };
        let (outcome, summary) = send(client, &t, &claim.reset_id, &claim.request_id).await;
        match outcome {
            Outcome::Done => {
                let _ = keys.write(|keys| keys.claim_set(&claim.request_id, ClaimState::Done, "", true, now())).await;
                return (ClaimState::Done, summary);
            }
            Outcome::Failed(why) => {
                let _ = keys.write(|keys| keys.claim_set(&claim.request_id, ClaimState::Failed, &why, true, now())).await;
                eprintln!("pill-hub: the saved reset `{}` of `{}` was not claimed: {why}", claim.reset_id, claim.account);
                return (ClaimState::Failed, None);
            }
            Outcome::Refused if !renewed => {
                renewed = true;
                match renew().await {
                    Some(fresh) => access = fresh,
                    None => {
                        let _ = keys.write(|keys| keys.claim_set(&claim.request_id, ClaimState::Unconfirmed, "its sign-in was refused", true, now())).await;
                        return (ClaimState::Unconfirmed, None);
                    }
                }
            }
            Outcome::Refused => {
                let _ = keys.write(|keys| keys.claim_set(&claim.request_id, ClaimState::Unconfirmed, "its sign-in was refused", true, now())).await;
                return (ClaimState::Unconfirmed, None);
            }
            Outcome::Unconfirmed(why) => {
                let _ = keys.write(|keys| keys.claim_set(&claim.request_id, ClaimState::Unconfirmed, &why, true, now())).await;
                let Some(wait) = waits.get(tries) else { return (ClaimState::Unconfirmed, None) };
                tries += 1;
                tokio::time::sleep(*wait).await;
                // Settled meanwhile (a reading showed it spent): not sent again.
                if let Some(kept) = keys.claim(&claim.request_id).filter(|c| !c.state.open()) {
                    return (kept.state, None);
                }
            }
        }
    }
}

/// A claim for one spend of an account's reset, made or found.
#[allow(clippy::too_many_arguments)]
pub fn claim_for(keys: &crate::keys::Keys, kind: &str, account: &AccountView, workspace: Option<&str>, reset_id: &str, spend: &str, expect_left: Option<u32>, now: Millis) -> Result<Claim, String> {
    keys.claim_for(&account.name, reset_id, spend, || request_id_for(kind, workspace, &account.name, reset_id), expect_left, now)
}

/// The open claims of an account a fresh reading shows went through: each
/// sent at least once with no answer that said, whose reset the reading no
/// longer holds, or holds no more of than the record left once it was spent.
pub fn settled_by(open: &[Claim], resets: &[SavedReset]) -> Vec<String> {
    open.iter()
        .filter(|c| c.state == ClaimState::Unconfirmed && c.tries > 0)
        .filter(|c| match resets.iter().find(|r| r.id == c.reset_id) {
            None => true,
            Some(r) => c.expect_left.is_some_and(|left| r.left <= left),
        })
        .map(|c| c.request_id.clone())
        .collect()
}

/// The credential of an account as a claim sends it: its token, its
/// project and its workspace.
pub async fn credential_of(feed: &crate::gateway::Feed, account: &AccountView) -> Result<(String, Option<String>, Option<String>), String> {
    let credential = feed.current(account).await.map_err(|err| err.to_string())?;
    Ok((credential.secret.expose().to_owned(), credential.project.clone(), credential.account_id.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloudcode::tests::fake;
    use std::sync::Arc;

    fn scratch(name: &str) -> (crate::keys::Keys, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("pill-redeem-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        (crate::keys::Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap(), dir)
    }

    fn client() -> crate::decisions::Https {
        crate::decisions::https(&[]).unwrap()
    }

    /// Claude calls name the pinned Claude Code in their user agent.
    #[test]
    fn claude_calls_name_the_pinned_claude_code() {
        let headers = claude_headers("token");
        let agent = headers.iter().find(|(name, _)| *name == "user-agent").map(|(_, v)| v.as_str());
        assert_eq!(agent, Some("claude-cli/2.1.358 (external, cli)"));
        assert_eq!(CLAUDE_CLIENT_VERSION, "2.1.358");
        let pins: serde_json::Value = serde_json::from_str(crate::sandbox_warm::HARNESS_PINS_JSON).unwrap();
        assert_eq!(pins["harnesses"]["claude-code"]["version"].as_str(), Some(CLAUDE_CLIENT_VERSION), "the user agent follows the claude-code pin");
        assert!(headers.contains(&("authorization", "Bearer token".to_owned())));
    }

    fn view(name: &str, provider: &str, address: &str) -> AccountView {
        AccountView {
            name: name.into(),
            provider: provider.into(),
            kind: pill_proto::AccountKind::SignIn,
            format: "messages".into(),
            address: address.into(),
            credential: format!("account:{name}"),
            key_in: None,
            models: Default::default(),
            state: pill_proto::AccountState::Ok,
            cause: None,
            until: None,
            locks: Vec::new(),
            windows: Vec::new(),
            billed_by_use: false,
            threads: 0,
            created_rev: Default::default(),
            renew_lead_ms: None,
            harnesses: Vec::new(),
            only_harnesses: false,
            withheld: Default::default(),
            leased: false,
            model_caps: Default::default(),
        }
    }

    fn no_renew() -> impl FnMut() -> std::future::Ready<Option<String>> {
        || std::future::ready(None)
    }

    /// A provider that answers 503 `fails` times, then as `then` says; every
    /// request kept.
    async fn flaky(fails: usize, then: (u16, &'static str)) -> (String, Arc<std::sync::Mutex<Vec<crate::cloudcode::tests::Seen>>>) {
        let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        fake(move |seen| {
            if seen.path.ends_with("/api/oauth/profile") {
                return (200, r#"{"organization":{"uuid":"org-9"}}"#.into());
            }
            let n = count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if n < fails {
                (503, "{}".into())
            } else {
                (then.0, then.1.into())
            }
        })
        .await
    }

    fn body(seen: &crate::cloudcode::tests::Seen) -> Value {
        serde_json::from_str(&seen.body).unwrap_or(Value::Null)
    }

    #[tokio::test]
    async fn an_antigravity_claim_retried_after_5xx_sends_one_request_id_and_brings_the_summary_back() {
        let (keys, dir) = scratch("ag");
        let (base, seen) = flaky(2, (200, r#"{"quotaSummary":{"groups":[],"bankedResets":[]}}"#)).await;
        let descriptor = crate::providers::registry().find("google-antigravity").unwrap();
        let account = view("ag", "google-antigravity", &base);
        let claim = claim_for(&keys, "antigravity", &account, None, "rg", "spend:7", None, 1).unwrap();
        let target = Target { kind: "antigravity", base: &base, path: "/v1internal:claimBankedQuotaReset", access: "tok", project: Some("proj-1"), workspace: None, account: "ag", descriptor: &descriptor };
        let (state, summary) = settle(&keys, &client(), &target, &claim, no_renew(), &|| 5, &[Duration::ZERO; 4]).await;
        assert_eq!(state, ClaimState::Done);
        assert!(summary.is_some_and(|s| s.get("groups").is_some()));
        let sent = seen.lock().unwrap().clone();
        assert_eq!(sent.len(), 3);
        let ids: Vec<Value> = sent.iter().map(|s| body(s)["requestId"].clone()).collect();
        assert!(ids.iter().all(|id| *id == json!(claim.request_id)), "{ids:?}");
        assert_eq!(body(&sent[0])["resetId"], "rg");
        assert_eq!(body(&sent[0])["project"], "proj-1");
        assert_eq!(sent[0].header("authorization"), Some("Bearer tok"));
        assert_eq!(sent[0].header("x-client-name"), Some("antigravity"));
        let kept = keys.claim(&claim.request_id).unwrap();
        assert_eq!((kept.state, kept.tries), (ClaimState::Done, 3));
        // The same spend again: settled, nothing sent.
        let again = claim_for(&keys, "antigravity", &account, None, "rg", "spend:7", None, 9).unwrap();
        assert_eq!(settle(&keys, &client(), &target, &again, no_renew(), &|| 9, &[]).await.0, ClaimState::Done);
        assert_eq!(seen.lock().unwrap().len(), 3);
        drop(keys);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn an_unconfirmed_claim_is_taken_up_again_under_its_id_after_a_restart() {
        let (keys, dir) = scratch("restart");
        let (base, seen) = flaky(1, (200, r#"{"result":"reset"}"#)).await;
        let descriptor = crate::providers::registry().find("claude").unwrap();
        let account = view("cl", "claude", &base);
        let claim = claim_for(&keys, "claude", &account, None, "g-all", "spend:1", None, 1).unwrap();
        let target = Target { kind: "claude", base: &base, path: "/api/organizations/{org}/reset_rate_limits", access: "tok", project: None, workspace: None, account: "cl-restart", descriptor: &descriptor };
        // The first try gets a 503, and no more tries are left: unconfirmed.
        assert_eq!(settle(&keys, &client(), &target, &claim, no_renew(), &|| 2, &[]).await.0, ClaimState::Unconfirmed);
        // The hub restarts: the open claim is found, and sent again under its id.
        let open = keys.claims_open(0);
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].request_id, claim.request_id);
        // A second spend meanwhile joins it.
        assert_eq!(claim_for(&keys, "claude", &account, None, "g-all", "spend:2", None, 3).unwrap().request_id, claim.request_id);
        assert_eq!(settle(&keys, &client(), &target, &open[0], no_renew(), &|| 4, &[]).await.0, ClaimState::Done);
        let claims: Vec<_> = seen.lock().unwrap().iter().filter(|s| s.path.contains("reset_rate_limits")).cloned().collect();
        assert_eq!(claims.len(), 2);
        assert!(claims.iter().all(|s| s.path == "/api/organizations/org-9/reset_rate_limits"));
        assert!(claims.iter().all(|s| body(s)["request_id"] == json!(claim.request_id) && body(s)["grant_id"] == "g-all" && body(s)["program"] == "cedar_ember"));
        assert_eq!(claims[0].header("anthropic-beta"), Some("oauth-2025-04-20"));
        drop(keys);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn codex_calls_name_the_client_version_models_are_asked_for_as() {
        let h = codex_headers("tok", None);
        let agent = h.iter().find(|(k, _)| *k == "user-agent").map(|(_, v)| v.as_str());
        assert_eq!(agent, Some("codex_cli_rs/0.180.0"));
        assert_eq!(agent, Some(format!("codex_cli_rs/{}", super::super::discover::CODEX_CLIENT_VERSION).as_str()));
    }

    #[tokio::test]
    async fn a_codex_credit_is_consumed_under_its_workspace_id_and_a_refusal_fails_it() {
        let (keys, dir) = scratch("codex");
        let (base, seen) = flaky(1, (200, r#"{"code":"reset"}"#)).await;
        let descriptor = crate::providers::registry().find("codex").unwrap();
        let account = view("cx", "codex", &format!("{base}/backend-api/codex"));
        let target_base = base_of("codex", &account.address);
        assert_eq!(target_base, base);
        let claim = claim_for(&keys, "codex", &account, Some("ws-1"), "cr-1", "spend:1", None, 1).unwrap();
        assert_eq!(claim.request_id, super::super::codex::redeem_id("ws-1", "cr-1"));
        let target = Target { kind: "codex", base: &target_base, path: "/backend-api/wham/rate-limit-reset-credits/consume", access: "tok", project: None, workspace: Some("ws-1"), account: "cx", descriptor: &descriptor };
        assert_eq!(settle(&keys, &client(), &target, &claim, no_renew(), &|| 2, &[Duration::ZERO]).await.0, ClaimState::Done);
        let sent = seen.lock().unwrap().clone();
        assert_eq!(sent.len(), 2);
        assert!(sent.iter().all(|s| body(s)["redeem_request_id"] == json!(claim.request_id) && body(s)["credit_id"] == "cr-1"));
        assert_eq!(sent[0].header("chatgpt-account-id"), Some("ws-1"));
        // A credit the provider says is gone: failed, not sent again.
        let (base, seen) = flaky(0, (200, r#"{"code":"no_credit"}"#)).await;
        let target = Target { base: &base, ..target };
        let claim = claim_for(&keys, "codex", &account, Some("ws-1"), "cr-2", "spend:2", None, 3).unwrap();
        assert_eq!(settle(&keys, &client(), &target, &claim, no_renew(), &|| 4, &[Duration::ZERO; 3]).await.0, ClaimState::Failed);
        assert_eq!(seen.lock().unwrap().len(), 1);
        assert_eq!(keys.claim(&claim.request_id).unwrap().state, ClaimState::Failed);
        drop(keys);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_hub_spends_an_armed_reset_only_on_a_fresh_reading_that_says_it_can() {
        let now = 100 * 60_000;
        let w = |read_at: Millis, error: Option<&str>| Window { name: "seven_day".into(), kind: pill_proto::WindowKind::Week, used: 1.0, resets_at: None, read_at: Some(read_at), error: error.map(str::to_owned), allowance: None };
        let armed = SavedReset { id: "r".into(), clears: "seven_day".into(), left: 1, usable: true, when_best: true, expires_at: Some(now + 1), ..SavedReset::default() };
        assert!(may_spend_by_itself(&armed, &[w(now - 60_000, None)], true, now));
        assert!(!may_spend_by_itself(&armed, &[w(now - 60_000, None)], false, now), "the plan says later");
        assert!(!may_spend_by_itself(&armed, &[w(now - 11 * 60_000, None)], true, now), "read 11 minutes ago");
        assert!(!may_spend_by_itself(&armed, &[w(now, Some("HTTP 500"))], true, now), "the last read failed");
        assert!(!may_spend_by_itself(&armed, &[], true, now), "never read");
        assert!(!may_spend_by_itself(&SavedReset { when_best: false, ..armed.clone() }, &[w(now, None)], true, now), "not armed");
        assert!(!may_spend_by_itself(&SavedReset { usable: false, ..armed.clone() }, &[w(now, None)], true, now));
        let below = SavedReset { ineligible_reason: Some(pill_proto::ResetIneligibleReason::UsageBelowThreshold), ..armed.clone() };
        assert!(!may_spend_by_itself(&below, &[w(now, None)], true, now), "below its threshold");
        assert!(!may_spend_by_itself(&SavedReset { expires_at: Some(now), ..armed }, &[w(now, None)], true, now), "lapsed");
    }

    #[test]
    fn a_week_moved_by_a_claim_is_a_reset_that_restarts_it() {
        let w = |name: &str, at: Millis| Window { name: name.into(), kind: pill_proto::WindowKind::Scoped { models: vec![] }, used: 0.0, resets_at: Some(at), read_at: Some(0), error: None, allowance: None };
        let h = 3_600_000;
        assert!(!restarted(&[w("gemini-week", 10 * h)], &[w("gemini-week", 10 * h + 60_000)], &["gemini-week"]));
        assert!(restarted(&[w("gemini-week", 10 * h)], &[w("gemini-week", 100 * h)], &["gemini-week"]));
        assert!(!restarted(&[w("gemini-5h", 10 * h)], &[w("gemini-5h", 100 * h)], &["gemini-5h"]), "a 5-hour window always starts again");
        assert_eq!(origin("https://chatgpt.com/backend-api/codex"), "https://chatgpt.com");
        assert_eq!(base_of("antigravity", "https://daily-cloudcode-pa.googleapis.com/"), "https://daily-cloudcode-pa.googleapis.com");
        assert_eq!(fresh_id().len(), 36);
        assert_ne!(fresh_id(), fresh_id());
    }

    #[test]
    fn a_cloud_code_conflict_is_done_only_where_it_saw_the_request_before() {
        let err = |status: &str| json!({"error": {"code": 409, "status": status, "message": "x"}});
        assert_eq!(antigravity_outcome(409, &err("ALREADY_EXISTS")), Outcome::Done);
        assert!(matches!(antigravity_outcome(409, &err("ABORTED")), Outcome::Unconfirmed(why) if why.contains("ABORTED")));
        assert!(matches!(antigravity_outcome(409, &Value::Null), Outcome::Unconfirmed(_)), "a conflict that says nothing is sent again");
        assert!(matches!(antigravity_outcome(429, &Value::Null), Outcome::Unconfirmed(_)), "asked too often: sent again later");
        assert_eq!(antigravity_outcome(200, &Value::Null), Outcome::Done);
        assert_eq!(antigravity_outcome(401, &Value::Null), Outcome::Refused);
        assert!(matches!(antigravity_outcome(400, &json!({"error": {"message": "bad reset"}})), Outcome::Failed(why) if why == "bad reset"));
    }

    #[tokio::test]
    async fn an_antigravity_claim_aborted_then_seen_again_is_sent_under_one_id_until_done() {
        let (keys, dir) = scratch("aborted");
        let n = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let (base, seen) = fake(move |_| match n.fetch_add(1, std::sync::atomic::Ordering::SeqCst) {
            0 => (409, r#"{"error":{"code":409,"status":"ABORTED"}}"#.into()),
            1 => (429, "{}".into()),
            _ => (409, r#"{"error":{"code":409,"status":"ALREADY_EXISTS"}}"#.into()),
        })
        .await;
        let descriptor = crate::providers::registry().find("google-antigravity").unwrap();
        let account = view("ag", "google-antigravity", &base);
        let claim = claim_for(&keys, "antigravity", &account, None, "rg", "event:1", Some(0), 1).unwrap();
        let target = Target { kind: "antigravity", base: &base, path: "/v1internal:claimBankedQuotaReset", access: "tok", project: Some("p"), workspace: None, account: "ag", descriptor: &descriptor };
        assert_eq!(settle(&keys, &client(), &target, &claim, no_renew(), &|| 2, &[Duration::ZERO; 4]).await.0, ClaimState::Done);
        let sent = seen.lock().unwrap().clone();
        assert_eq!(sent.len(), 3);
        assert!(sent.iter().all(|s| body(s)["requestId"] == json!(claim.request_id)));
        drop(keys);
        let _ = std::fs::remove_dir_all(dir);
    }

    fn claim_of(request_id: &str, reset_id: &str, state: ClaimState, tries: u32, expect_left: Option<u32>) -> Claim {
        Claim { request_id: request_id.into(), account: "a".into(), reset_id: reset_id.into(), spend: "event:1".into(), state, detail: String::new(), tries, made_at: 0, at: 0, expect_left }
    }

    #[test]
    fn a_reading_that_shows_a_reset_spent_settles_the_claim_sent_for_it() {
        let reset = |id: &str, left: u32| SavedReset { id: id.into(), left, ..SavedReset::default() };
        let open = vec![
            // Sent, no answer; the provider now holds one fewer: done.
            claim_of("dropped", "r1", ClaimState::Unconfirmed, 1, Some(1)),
            // Sent, no answer; the provider still holds as many: open.
            claim_of("still", "r2", ClaimState::Unconfirmed, 2, Some(1)),
            // Sent, and its reset is gone from the reading: done.
            claim_of("gone", "r3", ClaimState::Unconfirmed, 1, Some(0)),
            // Never sent: whatever the reading, it is sent first.
            claim_of("unsent", "r4", ClaimState::Pending, 0, Some(0)),
            // What it was to leave not known: settled only by the reset going.
            claim_of("unknown", "r5", ClaimState::Unconfirmed, 1, None),
        ];
        let read = vec![reset("r1", 1), reset("r2", 2), reset("r4", 0), reset("r5", 1)];
        assert_eq!(settled_by(&open, &read), ["dropped", "gone"]);
    }

    #[tokio::test]
    async fn a_claim_a_reading_settled_meanwhile_is_not_sent_again() {
        let (keys, dir) = scratch("settled");
        let (base, seen) = flaky(10, (200, "{}")).await;
        let descriptor = crate::providers::registry().find("google-antigravity").unwrap();
        let account = view("ag", "google-antigravity", &base);
        let claim = claim_for(&keys, "antigravity", &account, None, "rg", "event:1", Some(0), 1).unwrap();
        let target = Target { kind: "antigravity", base: &base, path: "/v1internal:claimBankedQuotaReset", access: "tok", project: Some("p"), workspace: None, account: "ag", descriptor: &descriptor };
        // The first try gets a 503; a reading meanwhile shows it spent.
        let keys = Arc::new(keys);
        let k2 = keys.clone();
        let id = claim.request_id.clone();
        let settler = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            k2.claim_settle(&id, "a reading showed it spent", 3).unwrap();
        });
        let state = settle(&keys, &client(), &target, &claim, no_renew(), &|| 2, &[Duration::from_millis(400); 4]).await.0;
        settler.await.unwrap();
        assert_eq!(state, ClaimState::Done);
        assert_eq!(seen.lock().unwrap().len(), 1, "sent once, then left to the reading");
        drop(keys);
        let _ = std::fs::remove_dir_all(dir);
    }
}
