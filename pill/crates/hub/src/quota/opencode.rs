//! OpenCode's console: the account's org and plan, and its Go limits.
//!
//! Every call to `opencode.ai` carries OpenCode's own user agent
//! (`identity.user_agent`): its console sits behind a wall that refuses a
//! call without one. The sign-in's token goes to the provider's own hosts
//! alone.
//!
//! - The org: `GET /console/api/orgs` (`quota.profile`), a list of
//!   `{id, name}`. The one the sign-in names (`org_id`, kept as
//!   `Held::account_id`), else the first, with its name.
//! - The plan: `GET /console/api/v2/config` (`quota.models`), with the org
//!   in `x-org-id`. An `opencode-go` among its `providers` is a paid Go
//!   subscription (tier `opencode-go`); without one the account is Free
//!   (tier `opencode`).
//! - Go's limits: `GET /zen/go/v1/usage` (`quota.summary`), with the org in
//!   `x-opencode-org-id`: `usage.rolling` (the five hours), `usage.weekly`
//!   and `usage.monthly`, each a `percent` used and when it `resetsAt`. A
//!   Free account is answered 403 with an `EntitlementError`: it has no Go
//!   limits, which is not a sign-in refused, so it reads as no windows at
//!   all. Any other 403 (the wall's own challenge page, or another refusal)
//!   is a read that failed, and says nothing of the plan.

use http_body_util::Full;
use hyper::body::Bytes;
use pill_proto::{Millis, Window, WindowKind};
use serde_json::Value;

use super::{Got, Reading, WITHIN};
use crate::decisions::Https;
use crate::oauth::call;
use crate::providers::Descriptor;
use crate::signed_in::Held;

/// Where Go's limits are read, where the descriptor names nowhere.
pub const USAGE_PATH: &str = "/zen/go/v1/usage";
/// Where the console's config (its providers, its models) is read.
pub const CONFIG_PATH: &str = "/console/api/v2/config";
/// Where the account's orgs are listed.
pub const ORGS_PATH: &str = "/console/api/orgs";
/// The tier of a Go subscription, and its provider in the config.
pub const GO: &str = "opencode-go";
/// The tier of an account with none.
pub const FREE: &str = "opencode";

/// The headers of a call to OpenCode's console, as its own client sends
/// them: the token, the org under `org_header` where one is known, and its
/// user agent.
pub fn headers(descriptor: &Descriptor, access: &str, org: Option<&str>, org_header: &'static str) -> Vec<(&'static str, String)> {
    let mut h = vec![("authorization", format!("Bearer {}", access.trim())), ("accept", "application/json".to_owned())];
    if let Some(org) = org.map(str::trim).filter(|o| !o.is_empty()) {
        h.push((org_header, org.to_owned()));
    }
    if let Some(agent) = descriptor.user_agent() {
        h.push(("user-agent", agent));
    }
    h
}

/// The console's origin, as an account names it (its address, else the
/// descriptor's), checked to be one of the provider's own hosts: the token
/// goes nowhere else.
pub fn base_of(descriptor: &Descriptor, address: &str) -> Result<String, String> {
    let address = if address.trim().is_empty() { descriptor.address.as_str() } else { address };
    let base = super::redeem::origin(address);
    crate::signed_in::token_address_among(&base, &descriptor.hosts())?;
    Ok(base)
}

/// One GET at the console: its status, and its answer as JSON where it is.
pub(crate) async fn get(client: &Https, url: &str, headers: &[(&'static str, String)]) -> Result<(u16, Option<Value>), String> {
    let mut request = hyper::Request::get(url);
    for (name, value) in headers {
        request = request.header(*name, value.as_str());
    }
    let request = request.body(Full::new(Bytes::new())).map_err(|_| "OpenCode's console cannot be called".to_owned())?;
    let (status, body) = call(client, request, WITHIN).await?;
    Ok((status, serde_json::from_slice::<Value>(&body).ok()))
}

/// A share of a window used, from its `percent`.
fn used(percent: Option<f64>) -> f64 {
    (percent.unwrap_or(0.0) / 100.0).clamp(0.0, 1.0)
}

/// Go's windows in a usage answer: the five hours, the week and the month.
/// There is no month among a window's kinds: it is read as a week-long one
/// named `monthly` (every model's, so a month used up stops the account as
/// any window used up does), with the reset OpenCode names.
pub fn windows(usage: &Value, now: Millis) -> Vec<Window> {
    let Some(usage) = usage.get("usage").filter(|u| u.is_object()) else { return Vec::new() };
    let mut out = Vec::new();
    for (key, name, kind) in [("rolling", "five_hour", WindowKind::Short), ("weekly", "seven_day", WindowKind::Week), ("monthly", "monthly", WindowKind::Week)] {
        let Some(w) = usage.get(key).filter(|w| w.is_object()) else { continue };
        let percent = w.get("percent").and_then(|p| p.as_f64().or_else(|| p.as_str()?.trim().parse().ok()));
        let status = w.get("status").and_then(Value::as_str).map(|s| s.trim().to_ascii_lowercase());
        if percent.is_none() && w.get("resetsAt").is_none() && status.is_none() {
            continue;
        }
        // No figure, and a state that is not `ok` (`exceeded`, `limited`,
        // `exhausted`): used up, never read as nothing used.
        let limited = status.as_deref().is_some_and(|s| !s.is_empty() && s != "ok");
        let used = match percent {
            Some(_) => used(percent),
            None if limited => 1.0,
            None => 0.0,
        };
        let resets_at = w.get("resetsAt").and_then(Value::as_str).and_then(pill_gateway::pick::rfc3339);
        out.push(Window { name: name.into(), kind, used, resets_at, read_at: Some(now), error: None, allowance: None });
    }
    out
}

/// Whether an answer names OpenCode's entitlement error: the account has
/// no Go plan (`{"type": "EntitlementError"}`, or under `error`). Never a
/// page that is not JSON (the wall's challenge), nor another refusal.
pub fn entitlement_refused(answer: Option<&Value>) -> bool {
    let Some(answer) = answer else { return false };
    let named = |v: &Value| v.get("type").and_then(Value::as_str).is_some_and(|t| t == "EntitlementError");
    named(answer) || answer.get("error").is_some_and(named)
}

/// What a usage call answered, read: a 403 naming the entitlement error is
/// an account with no Go plan (no windows, never a sign-in refused); any
/// other 403 a read that failed; 401 a token refused.
pub(super) fn got_of(status: u16, answer: Option<&Value>, now: Millis) -> Got {
    match status {
        200..=299 => match answer {
            Some(usage) => Got::Read(Reading { windows: windows(usage, now), resets: None }),
            None => Got::Failed("its limits came back with no JSON".into()),
        },
        401 => Got::Refused,
        403 if entitlement_refused(answer) => Got::Read(Reading::default()),
        status => Got::Failed(format!("its limits answered {status}")),
    }
}

/// Go's limits, read at the console, and whether the answer says the
/// account has a Go plan ([`plan_said`]): an upgrade, or a lapse, is
/// noticed on the next read.
pub(super) async fn read(client: &Https, descriptor: &Descriptor, address: &str, path: &str, access: &str, org: Option<&str>, now: Millis) -> (Got, Option<bool>) {
    let base = match base_of(descriptor, address) {
        Ok(base) => base,
        Err(why) => return (Got::Failed(why), None),
    };
    let path = if path.trim().is_empty() { USAGE_PATH } else { path };
    match get(client, &format!("{base}{path}"), &headers(descriptor, access, org, "x-opencode-org-id")).await {
        Ok((status, answer)) => (got_of(status, answer.as_ref(), now), plan_said(status, answer.as_ref())),
        Err(why) => (Got::Failed(why), None),
    }
}

/// A sign-in's plan as a usage read said it (`paid`): Go, else Free.
pub fn take_paid(held: &mut Held, paid: bool) {
    held.tier = Some(if paid { GO } else { FREE }.to_owned());
    held.tier_name = Some(if paid { "Go" } else { "Free" }.to_owned());
    held.paid = Some(paid);
}

/// The org a sign-in acts for, from the orgs listed: the one it names
/// (`held`), else the first. Its id and its name. None where none is
/// listed, or the one named is not among them.
pub fn org_of(orgs: &Value, held: Option<&str>) -> Option<(String, Option<String>)> {
    let list = orgs.as_array().or_else(|| orgs.get("orgs").and_then(Value::as_array)).or_else(|| orgs.get("data").and_then(Value::as_array))?;
    let id_of = |o: &Value| o.get("id").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()).map(str::to_owned);
    let name_of = |o: &Value| o.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).map(str::to_owned);
    let found = match held.map(str::trim).filter(|h| !h.is_empty()) {
        Some(held) => list.iter().find(|o| id_of(o).as_deref() == Some(held))?,
        None => list.iter().find(|o| id_of(o).is_some())?,
    };
    Some((id_of(found)?, name_of(found)))
}

/// The plan a console config says: Go where `opencode-go` is among its
/// providers, else Free. Its tier and whether it is paid.
pub fn plan_of(config: &Value) -> (&'static str, bool) {
    let go = config.get("providers").and_then(Value::as_object).is_some_and(|p| p.contains_key(GO));
    if go {
        (GO, true)
    } else {
        (FREE, false)
    }
}

/// Reads a sign-in's org (its id and name) and its plan, and keeps them
/// with it. Nothing here fails the sign-in: what cannot be read now is
/// read again later (the plan, with the limits).
pub async fn discover(client: &Https, descriptor: &Descriptor, address: &str, held: &mut Held) {
    let base = match base_of(descriptor, address) {
        Ok(base) => base,
        Err(why) => {
            eprintln!("pill-hub: OpenCode's console was not asked: {why}");
            return;
        }
    };
    let quota = descriptor.quota.clone().unwrap_or_default();
    let orgs_path = quota.profile.clone().filter(|p| !p.trim().is_empty()).unwrap_or_else(|| ORGS_PATH.to_owned());
    match get(client, &format!("{base}{orgs_path}"), &headers(descriptor, &held.access, None, "x-org-id")).await {
        Ok((200..=299, Some(orgs))) => {
            if let Some((id, name)) = org_of(&orgs, held.account_id.as_deref()) {
                held.account_id = Some(id);
                held.org_name = name;
            }
        }
        Ok((status, _)) => eprintln!("pill-hub: OpenCode's orgs answered {status}"),
        Err(why) => eprintln!("pill-hub: OpenCode's orgs were not read: {why}"),
    }
    let config_path = quota.models.clone().filter(|p| !p.trim().is_empty()).unwrap_or_else(|| CONFIG_PATH.to_owned());
    match get(client, &format!("{base}{config_path}"), &headers(descriptor, &held.access, held.account_id.as_deref(), "x-org-id")).await {
        Ok((200..=299, Some(config))) => take_plan(held, &config),
        Ok((status, _)) => eprintln!("pill-hub: OpenCode's config answered {status}"),
        Err(why) => eprintln!("pill-hub: OpenCode's config was not read: {why}"),
    }
}

/// The plan a config says, kept with the sign-in.
pub fn take_plan(held: &mut Held, config: &Value) {
    take_paid(held, plan_of(config).1);
}

/// The plan a usage call says of itself: answered, a Go plan; refused with
/// the entitlement error, none. Anything else (another 403 among it) says
/// nothing, and the plan kept stays as it is.
pub(crate) fn plan_said(status: u16, answer: Option<&Value>) -> Option<bool> {
    match status {
        200..=299 => Some(true),
        403 if entitlement_refused(answer) => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn opencode() -> std::sync::Arc<Descriptor> {
        crate::providers::registry().find("opencode").unwrap()
    }

    #[test]
    fn gos_rolling_weekly_and_monthly_usage_are_its_windows() {
        let usage = json!({ "usage": {
            "rolling": { "status": "ok", "percent": 42, "resetsAt": "2026-12-15T03:29:30.056Z" },
            "weekly": { "status": "ok", "percent": 0, "resetsAt": "2026-12-21T00:00:00.000Z" },
            "monthly": { "status": "ok", "percent": 150, "resetsAt": "2027-01-14T22:26:31.000Z" }
        } });
        let w = windows(&usage, 7);
        assert_eq!(w.iter().map(|w| (w.name.as_str(), w.kind.clone())).collect::<Vec<_>>(), [("five_hour", WindowKind::Short), ("seven_day", WindowKind::Week), ("monthly", WindowKind::Week)]);
        assert_eq!(w[0].used, 0.42);
        assert_eq!(w[1].used, 0.0);
        assert_eq!(w[2].used, 1.0, "never more than all of it");
        assert_eq!(w[0].resets_at, pill_gateway::pick::rfc3339("2026-12-15T03:29:30.056Z"));
        assert_eq!(w[0].resets_at, Some(1_797_305_370_056));
        assert!(w.iter().all(|w| w.read_at == Some(7) && w.error.is_none() && w.allowance.is_none()));
        // A month used up stops every model, as a week used up does.
        assert!(w[2].applies_to("opencode-go/anything"));
        // Missing or odd parts are left out, never made up.
        assert!(windows(&json!({}), 1).is_empty());
        assert!(windows(&json!({ "usage": { "rolling": "x" } }), 1).is_empty());
        assert_eq!(windows(&json!({ "usage": { "weekly": { "percent": "12.5" } } }), 1)[0].used, 0.125);
        // No figure: a limit state not `ok` is used up; `ok` is nothing used;
        // a figure given always wins.
        for state in ["exceeded", "limited", "exhausted", "LIMITED"] {
            assert_eq!(windows(&json!({ "usage": { "rolling": { "status": state } } }), 1)[0].used, 1.0, "{state}");
        }
        assert_eq!(windows(&json!({ "usage": { "rolling": { "status": "ok", "resetsAt": "2026-12-15T03:29:30Z" } } }), 1)[0].used, 0.0);
        assert_eq!(windows(&json!({ "usage": { "rolling": { "status": "exceeded", "percent": 40 } } }), 1)[0].used, 0.4);
    }

    #[test]
    fn a_free_accounts_403_is_no_windows_and_a_401_is_a_refusal() {
        let usage = json!({ "usage": { "rolling": { "percent": 10, "resetsAt": "2026-12-15T03:29:30Z" } } });
        assert!(matches!(got_of(200, Some(&usage), 1), Got::Read(r) if r.windows.len() == 1 && r.resets.is_none()));
        // Free: the entitlement error, top-level or under `error`. Not a
        // sign-in refused, no error, nothing to show.
        let entitlement = json!({ "type": "EntitlementError" });
        let nested = json!({ "error": { "type": "EntitlementError", "message": "no Go plan" } });
        for free in [&entitlement, &nested] {
            assert!(matches!(got_of(403, Some(free), 1), Got::Read(r) if r.windows.is_empty() && r.resets.is_none()), "{free}");
            assert_eq!(plan_said(403, Some(free)), Some(false), "{free}");
        }
        // The wall's challenge page (no JSON), or another JSON 403: a read
        // that failed, and the plan kept as it is.
        let generic = json!({ "error": "forbidden" });
        for (wall, answer) in [("cloudflare html", None), ("generic json", Some(&generic)), ("other type", Some(&json!({ "type": "RateLimitError" })))] {
            assert!(matches!(got_of(403, answer, 1), Got::Failed(why) if why == "its limits answered 403"), "{wall}");
            assert_eq!(plan_said(403, answer), None, "{wall}");
        }
        assert!(matches!(got_of(401, None, 1), Got::Refused));
        assert!(matches!(got_of(500, None, 1), Got::Failed(why) if why.contains("500")));
        assert!(matches!(got_of(200, None, 1), Got::Failed(_)));
        assert_eq!((plan_said(200, None), plan_said(401, None), plan_said(503, None)), (Some(true), None, None));
    }

    #[test]
    fn the_org_is_the_one_the_sign_in_names_else_the_first() {
        let orgs = json!([{ "id": "org_1", "name": "Personal" }, { "id": "org_2", "name": "Team" }]);
        assert_eq!(org_of(&orgs, None), Some(("org_1".into(), Some("Personal".into()))));
        assert_eq!(org_of(&orgs, Some("org_2")), Some(("org_2".into(), Some("Team".into()))));
        assert_eq!(org_of(&orgs, Some("org_9")), None, "one not listed is left as the sign-in named it");
        assert_eq!(org_of(&json!([{ "id": "org_3" }]), None), Some(("org_3".into(), None)));
        assert_eq!(org_of(&json!([]), None), None);
        assert_eq!(org_of(&json!({ "orgs": [{ "id": "org_4", "name": "N" }] }), None), Some(("org_4".into(), Some("N".into()))));
    }

    #[test]
    fn go_among_the_configs_providers_is_a_paid_plan() {
        let go = json!({ "providers": { "opencode-go": { "models": {} }, "opencode": { "models": {} } } });
        let free = json!({ "providers": { "opencode": { "models": { "x": { "disabled": true } } } } });
        assert_eq!(plan_of(&go), (GO, true));
        assert_eq!(plan_of(&free), (FREE, false));
        assert_eq!(plan_of(&json!({})), (FREE, false));
        let d = opencode();
        let mut held = Held::token("t".into());
        take_plan(&mut held, &go);
        assert_eq!((held.tier.as_deref(), held.paid, held.free()), (Some("opencode-go"), Some(true), false));
        assert_eq!(d.plan_of(held.tier.as_deref(), None).unwrap().name, "Go");
        take_plan(&mut held, &free);
        assert_eq!((held.tier.as_deref(), held.paid, held.free()), (Some("opencode"), Some(false), true));
        assert_eq!(d.plan_of(held.tier.as_deref(), None).unwrap().name, "Free");
    }

    #[test]
    fn every_call_names_the_user_agent_and_the_org_and_goes_only_to_opencode() {
        let d = opencode();
        let h = headers(&d, "tok", Some("org_1"), "x-opencode-org-id");
        let get = |n: &str| h.iter().find(|(k, _)| *k == n).map(|(_, v)| v.as_str());
        assert_eq!((get("authorization"), get("x-opencode-org-id"), get("user-agent")), (Some("Bearer tok"), Some("org_1"), Some("opencode/2.0.22")));
        assert!(headers(&d, "tok", None, "x-org-id").iter().all(|(k, _)| *k != "x-org-id"));
        assert_eq!(base_of(&d, "").unwrap(), "https://opencode.ai");
        assert_eq!(base_of(&d, "https://opencode.ai/zen/v1").unwrap(), "https://opencode.ai");
        for elsewhere in ["https://evil.example/zen/v1", "http://opencode.ai/zen/v1", "https://opencode.ai.evil.example"] {
            assert!(base_of(&d, elsewhere).is_err(), "{elsewhere}");
        }
    }

    /// The org and plan are read at a stand-in console, each call with the
    /// user agent and, for the config, the org found.
    #[tokio::test]
    async fn the_org_and_plan_are_read_with_the_user_agent_and_the_org() {
        let (base, seen) = crate::cloudcode::tests::fake(|s| {
            if s.path == "/console/api/orgs" {
                (200, json!([{ "id": "org_a", "name": "Personal" }, { "id": "org_b", "name": "Team" }]).to_string())
            } else if s.path == "/console/api/v2/config" {
                (200, json!({ "providers": { "opencode-go": {}, "opencode": {} } }).to_string())
            } else {
                (404, "{}".into())
            }
        })
        .await;
        let d = opencode();
        let client = crate::decisions::https(&[]).unwrap();
        let mut held = Held::token("access-1".into());
        discover(&client, &d, &base, &mut held).await;
        assert_eq!((held.account_id.as_deref(), held.org_name.as_deref()), (Some("org_a"), Some("Personal")));
        assert_eq!((held.tier.as_deref(), held.paid), (Some("opencode-go"), Some(true)));
        // The org the sign-in names stands.
        let mut named = Held::token("access-2".into());
        named.account_id = Some("org_b".into());
        discover(&client, &d, &base, &mut named).await;
        assert_eq!((named.account_id.as_deref(), named.org_name.as_deref()), (Some("org_b"), Some("Team")));
        // Never at a host that is not OpenCode's.
        let mut elsewhere = Held::token("access-3".into());
        discover(&client, &d, "https://evil.example", &mut elsewhere).await;
        assert!(elsewhere.tier.is_none() && elsewhere.account_id.is_none());
        let seen = seen.lock().unwrap();
        assert!(seen.iter().all(|s| s.header("user-agent") == Some("opencode/2.0.22")), "every call names OpenCode's user agent");
        let configs: Vec<_> = seen.iter().filter(|s| s.path == "/console/api/v2/config").collect();
        assert_eq!(configs.iter().map(|s| s.header("x-org-id")).collect::<Vec<_>>(), [Some("org_a"), Some("org_b")]);
        assert_eq!(configs[0].header("authorization"), Some("Bearer access-1"));
    }

    /// Go's limits are read with the org in `x-opencode-org-id`; a Free
    /// account's 403 reads as no windows.
    #[tokio::test]
    async fn gos_limits_are_read_with_the_org_and_a_free_account_has_none() {
        let (base, seen) = crate::cloudcode::tests::fake(|s| match s.header("x-opencode-org-id") {
            Some("org_go") => (200, json!({ "usage": { "rolling": { "percent": 5, "resetsAt": "2026-12-15T03:29:30.056Z" }, "weekly": { "percent": 1, "resetsAt": "2026-12-21T00:00:00Z" } } }).to_string()),
            Some("org_free") => (403, json!({ "type": "EntitlementError" }).to_string()),
            Some("org_wall") => (403, "<!DOCTYPE html><html><title>Just a moment...</title></html>".to_owned()),
            _ => (401, "{}".into()),
        })
        .await;
        let d = opencode();
        let client = crate::decisions::https(&[]).unwrap();
        let (go, paid) = read(&client, &d, &base, USAGE_PATH, "t", Some("org_go"), 9).await;
        assert!(matches!(&go, Got::Read(r) if r.windows.len() == 2 && r.windows[0].used == 0.05));
        assert_eq!(paid, Some(true));
        let (free, paid) = read(&client, &d, &base, "", "t", Some("org_free"), 9).await;
        assert!(matches!(free, Got::Read(r) if r.windows.is_empty()));
        assert_eq!(paid, Some(false));
        // Cloudflare's challenge page: failed, and the plan said nothing.
        let (wall, paid) = read(&client, &d, &base, USAGE_PATH, "t", Some("org_wall"), 9).await;
        assert!(matches!(wall, Got::Failed(why) if why == "its limits answered 403"));
        assert_eq!(paid, None, "a Go plan behind the wall is never read as Free");
        let (refused, paid) = read(&client, &d, &base, USAGE_PATH, "t", None, 9).await;
        assert!(matches!(refused, Got::Refused));
        assert_eq!(paid, None);
        assert!(matches!(read(&client, &d, "https://evil.example", USAGE_PATH, "t", None, 9).await, (Got::Failed(_), None)), "never sent elsewhere");
        let seen = seen.lock().unwrap();
        assert!(seen.iter().all(|s| s.path == USAGE_PATH && s.header("user-agent") == Some("opencode/2.0.22")));
    }
}
