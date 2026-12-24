//! Claude's limits, as `GET /api/oauth/usage?cedar_ember=1&skip_spend=1`
//! gives them (`anthropic-beta: oauth-2025-04-20`), made into an account's
//! windows and saved resets.
//!
//! - `five_hour` and `seven_day` are the account's short and weekly windows
//!   (`utilization` is a percentage).
//! - A `weekly_scoped` limit (`limits[]`, with its share of the week in
//!   `weekly_scoped_shares[]`) is a limit on one model within the week, as
//!   Fable's: one window named `<model>-week`, over the account's models of
//!   that name, with its `allowance` of the week.
//! - `cedar_ember.grants[]` are the saved resets: each clears the windows it
//!   names (`seven_day` clears every model's week; any other name clears the
//!   model's own limit) and never moves the week's reset (`restarts_week`
//!   false). `cedar_ember.cooldown_until` holds every one back until then.
//!
//! A grant is claimed at `POST /api/organizations/{org}/reset_rate_limits`;
//! the organization is read from `/api/oauth/profile`.

use std::collections::BTreeMap;

use pill_proto::{Millis, ResetIneligibleReason, SavedReset, Window, WindowKind};
use serde_json::Value;

fn rfc3339(value: Option<&Value>) -> Option<Millis> {
    value.and_then(Value::as_str).and_then(pill_gateway::pick::rfc3339)
}

fn share(percent: Option<&Value>) -> Option<f64> {
    percent.and_then(Value::as_f64).map(|p| (p / 100.0).clamp(0.0, 1.0))
}

/// A model's name made a window's: `Fable` is `fable`.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_owned()
}

/// What one reading gave.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Read {
    pub windows: Vec<Window>,
    pub resets: Vec<SavedReset>,
}

/// The windows and saved resets in a usage answer. `models` are the
/// account's, by its names and their names there.
pub fn from_usage(usage: &Value, models: &BTreeMap<String, String>, now: Millis) -> Read {
    let mut windows = Vec::new();
    for (key, name, kind) in [("five_hour", "five_hour", WindowKind::Short), ("seven_day", "seven_day", WindowKind::Week)] {
        let Some(w) = usage.get(key).filter(|w| w.is_object()) else { continue };
        let Some(used) = share(w.get("utilization")) else { continue };
        windows.push(Window { name: name.into(), kind, used, resets_at: rfc3339(w.get("resets_at")), read_at: Some(now), error: None, allowance: None });
    }
    // A limit on one model within the week (Fable's).
    let shares: Vec<&Value> = usage.get("weekly_scoped_shares").and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default();
    let mut scoped: Vec<(String, Vec<String>)> = Vec::new();
    for (index, limit) in usage.get("limits").and_then(Value::as_array).into_iter().flatten().enumerate() {
        if limit.get("kind").and_then(Value::as_str) != Some("weekly_scoped") {
            continue;
        }
        let model = limit.pointer("/scope/model/display_name").and_then(Value::as_str).unwrap_or("scoped");
        let slug = slug(model);
        if slug.is_empty() {
            continue;
        }
        let share_of = shares.iter().find(|s| s.get("limit_index").and_then(Value::as_u64) == Some(index as u64)).copied();
        let allowance = share_of.and_then(|s| share(s.get("allowance_percent_of_weekly"))).unwrap_or(0.5);
        let covered: Vec<String> = models.iter().filter(|(name, there)| name.contains(&slug) || there.contains(&slug)).map(|(name, _)| name.clone()).collect();
        let name = format!("{slug}-week");
        windows.push(Window {
            name: name.clone(),
            kind: WindowKind::Scoped { models: covered.clone() },
            used: share(limit.get("percent").or_else(|| limit.get("utilization"))).unwrap_or(0.0),
            resets_at: rfc3339(limit.get("resets_at")),
            read_at: Some(now),
            error: None,
            allowance: Some(allowance),
        });
        scoped.push((name, covered));
    }
    let ember = usage.get("cedar_ember").filter(|e| e.is_object());
    let cooldown = rfc3339(ember.and_then(|e| e.get("cooldown_until"))).filter(|at| *at > now);
    let mut resets = Vec::new();
    for grant in ember.and_then(|e| e.get("grants")).and_then(Value::as_array).into_iter().flatten() {
        let Some(id) = grant.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()) else { continue };
        let left = grant.get("resets_left").and_then(Value::as_u64).unwrap_or(0).min(u32::MAX as u64) as u32;
        let expires_at = rfc3339(grant.get("ends_at"));
        if left == 0 || expires_at.is_some_and(|at| at <= now) {
            continue;
        }
        let names: Vec<&str> = grant.get("clears").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
        let (clears, mut covered, scope) = cleared_by(&names, &scoped);
        let starts_at = rfc3339(grant.get("starts_at"));
        let paused = grant.get("paused").and_then(Value::as_bool).unwrap_or(false);
        let usable_now = grant.get("usable_now").and_then(Value::as_bool).unwrap_or(false);
        let requires_limit = grant.get("use_requires_limit").and_then(Value::as_bool).unwrap_or(false);
        let reason = grant.get("unavailable_reason").and_then(Value::as_str).filter(|r| !r.is_empty());
        let ineligible = if paused {
            Some(ResetIneligibleReason::Paused)
        } else if starts_at.is_some_and(|at| at > now) {
            Some(ResetIneligibleReason::NotStarted)
        } else if cooldown.is_some() {
            Some(ResetIneligibleReason::Cooldown)
        } else if usable_now {
            None
        } else if requires_limit {
            Some(ResetIneligibleReason::RequiresLimit)
        } else if reason.is_some_and(|r| r.contains("threshold") || r.contains("below")) {
            Some(ResetIneligibleReason::UsageBelowThreshold)
        } else {
            Some(ResetIneligibleReason::Other(reason.unwrap_or("not usable now").to_owned()))
        };
        covered.sort();
        covered.dedup();
        resets.push(SavedReset {
            id: id.to_owned(),
            label: grant.get("label").and_then(Value::as_str).unwrap_or(id).to_owned(),
            clears: clears.first().cloned().unwrap_or_default(),
            clears_windows: clears,
            models: covered,
            scope,
            restarts_week: false,
            left,
            starts_at,
            expires_at,
            usable: ineligible.is_none(),
            min_usage_to_claim: requires_limit.then_some(1.0),
            ineligible_reason: ineligible,
            cooldown_until: cooldown,
            ..SavedReset::default()
        });
    }
    Read { windows, resets }
}

/// The windows a grant's `clears[]` names, the models those cover and the
/// grant's scope. `seven_day` is every model's week, and each model's own
/// limit in it; `five_hour` the session; `seven_day_<model>` that model's
/// own weekly limit. A name for a model's limit that matches none, where the
/// account has just one such limit, is that one (`seven_day_overage_included`
/// is Fable's). A grant of the session alone is every model's.
fn cleared_by(names: &[&str], scoped: &[(String, Vec<String>)]) -> (Vec<String>, Vec<String>, String) {
    let all = names.contains(&"seven_day");
    let mut clears: Vec<String> = Vec::new();
    let mut covered: Vec<String> = Vec::new();
    let mut scopes: Vec<String> = Vec::new();
    if all {
        clears.push("seven_day".into());
        clears.extend(scoped.iter().map(|(name, _)| name.clone()));
    } else {
        for name in names.iter().filter(|n| **n != "five_hour") {
            let rest = slug(name.trim_start_matches("seven_day").trim_start_matches(['_', '-']));
            let by_name = scoped.iter().find(|(window, _)| {
                let model = window.trim_end_matches("-week");
                !rest.is_empty() && (model == rest || model.contains(&rest) || rest.contains(model))
            });
            let found = by_name.or(match scoped {
                [only] => Some(only),
                _ => None,
            });
            if let Some((window, models)) = found {
                if !clears.contains(window) {
                    clears.push(window.clone());
                    covered.extend(models.iter().cloned());
                    scopes.push(window.trim_end_matches("-week").to_owned());
                }
            }
        }
    }
    if names.contains(&"five_hour") {
        clears.push("five_hour".into());
    }
    // A grant of a model's limit that matches none of the account's is not
    // every model's: its scope is not known.
    let scope = if all || (clears.len() == 1 && clears[0] == "five_hour") {
        "all".to_owned()
    } else if !scopes.is_empty() {
        scopes.join("-")
    } else {
        "unknown".to_owned()
    };
    (clears, covered, scope)
}

/// The organization in a profile answer.
pub fn organization(profile: &Value) -> Option<String> {
    profile.pointer("/organization/uuid").and_then(Value::as_str).filter(|id| !id.is_empty()).map(str::to_owned)
}

/// How a claim ended, from `reset_rate_limits`' answer.
pub fn outcome(status: u16, answer: &Value) -> super::redeem::Outcome {
    use super::redeem::Outcome;
    if status == 0 || status >= 500 {
        return Outcome::Unconfirmed(if status == 0 { "no answer".into() } else { format!("HTTP {status}") });
    }
    if status == 401 {
        return Outcome::Refused;
    }
    // Too many asks: nothing was done, and it is sent again later.
    if status == 429 {
        return Outcome::Unconfirmed("HTTP 429: asked too often".into());
    }
    if !(200..300).contains(&status) {
        return Outcome::Failed(format!("HTTP {status}"));
    }
    match answer.get("result").and_then(Value::as_str) {
        Some("reset") => Outcome::Done,
        // Spent already: by an earlier try of this same request.
        Some("already_used") => Outcome::Done,
        Some("not_limited") => Outcome::Failed("nothing to reset on this account".into()),
        Some("ineligible") => Outcome::Failed("the account may not use this reset".into()),
        Some("cooldown") => Outcome::Failed("resets are cooling down on this account".into()),
        Some("unavailable") => Outcome::Unconfirmed("Anthropic could not confirm".into()),
        other => Outcome::Unconfirmed(format!("an answer that says {}", other.unwrap_or("nothing"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn models() -> BTreeMap<String, String> {
        BTreeMap::from([
            ("claude-opus-5-5".to_string(), "claude-opus-5-5".to_string()),
            ("claude-fable-5-2".to_string(), "claude-fable-5-2".to_string()),
        ])
    }

    fn usage() -> Value {
        json!({
            "five_hour": {"utilization": 42.0, "resets_at": "2026-11-26T15:00:00Z"},
            "seven_day": {"utilization": 88.5, "resets_at": "2026-11-30T00:00:00Z"},
            "seven_day_opus": null,
            "limits": [
                {"kind": "weekly", "percent": 88.5},
                {"kind": "weekly_scoped", "percent": 96.0, "resets_at": "2026-11-30T00:00:00Z", "scope": {"model": {"display_name": "Fable"}}}
            ],
            "weekly_scoped_shares": [{"limit_index": 1, "allowance_percent_of_weekly": 50, "used_percent_of_weekly": 48}],
            "cedar_ember": {
                "eligible": true,
                "cooldown_until": null,
                "grants": [
                    {"id": "g-all", "label": "Weekly reset", "clears": ["five_hour", "seven_day"], "gives_back_weekly": false, "resets_left": 2,
                     "starts_at": "2026-11-01T00:00:00Z", "ends_at": "2026-12-10T00:00:00Z", "usable_now": true, "paused": false, "use_requires_limit": false},
                    {"id": "g-fable", "label": "Fable weekly reset", "clears": ["seven_day_overage_included"], "gives_back_weekly": true, "resets_left": 1,
                     "ends_at": "2026-11-28T00:00:00Z", "usable_now": false, "paused": false, "use_requires_limit": true},
                    {"id": "g-paused", "clears": ["seven_day"], "resets_left": 1, "usable_now": true, "paused": true},
                    {"id": "g-spent", "clears": ["seven_day"], "resets_left": 0, "usable_now": true}
                ]
            }
        })
    }

    #[test]
    fn the_week_the_session_fables_share_and_the_grants_are_read() {
        let now = pill_gateway::pick::rfc3339("2026-11-26T12:00:00Z").unwrap();
        let read = from_usage(&usage(), &models(), now);
        let names: Vec<&str> = read.windows.iter().map(|w| w.name.as_str()).collect();
        assert_eq!(names, ["five_hour", "seven_day", "fable-week"]);
        assert!((read.windows[0].used - 0.42).abs() < 1e-9 && read.windows[0].kind == WindowKind::Short);
        assert!((read.windows[1].used - 0.885).abs() < 1e-9 && read.windows[1].kind == WindowKind::Week);
        let fable = &read.windows[2];
        assert_eq!(fable.kind, WindowKind::Scoped { models: vec!["claude-fable-5-2".into()] });
        assert_eq!(fable.allowance, Some(0.5));
        assert!((fable.used - 0.96).abs() < 1e-9);
        let ids: Vec<&str> = read.resets.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["g-all", "g-fable", "g-paused"]);
        let all = &read.resets[0];
        assert_eq!((all.scope.as_str(), all.clears.as_str(), all.left, all.usable, all.restarts_week), ("all", "seven_day", 2, true, false));
        assert_eq!(all.clears_windows, ["seven_day", "fable-week", "five_hour"]);
        assert!(all.models.is_empty());
        let fable = &read.resets[1];
        assert_eq!((fable.scope.as_str(), fable.clears.as_str(), fable.usable), ("fable", "fable-week", false));
        assert_eq!(fable.models, ["claude-fable-5-2"]);
        assert_eq!(fable.ineligible_reason, Some(ResetIneligibleReason::RequiresLimit));
        assert_eq!(read.resets[2].ineligible_reason, Some(ResetIneligibleReason::Paused));
    }

    #[test]
    fn each_name_a_grant_clears_is_its_own_window() {
        let scoped = vec![("opus-week".to_string(), vec!["claude-opus-5-5".to_string()]), ("fable-week".to_string(), vec!["claude-fable-5-2".to_string()])];
        // Two models' own limits: the grant for Fable's clears Fable's alone.
        let (clears, covered, scope) = cleared_by(&["seven_day_fable"], &scoped);
        assert_eq!((clears, covered, scope.as_str()), (vec!["fable-week".to_string()], vec!["claude-fable-5-2".to_string()], "fable"));
        let (clears, _, scope) = cleared_by(&["seven_day_opus", "seven_day_fable"], &scoped);
        assert_eq!((clears, scope.as_str()), (vec!["opus-week".to_string(), "fable-week".to_string()], "opus-fable"));
        // A name that matches neither, with two limits: none taken for it.
        let (clears, _, scope) = cleared_by(&["seven_day_overage_included"], &scoped);
        assert_eq!((clears.is_empty(), scope.as_str()), (true, "unknown"));
        // One limit: it is that one.
        assert_eq!(cleared_by(&["seven_day_overage_included"], &scoped[1..]).0, ["fable-week"]);
        // The session alone: every model's, and no week.
        let (clears, covered, scope) = cleared_by(&["five_hour"], &scoped);
        assert_eq!((clears, covered.is_empty(), scope.as_str()), (vec!["five_hour".to_string()], true, "all"));
    }

    #[test]
    fn a_cooldown_holds_every_grant_back() {
        let now = pill_gateway::pick::rfc3339("2026-11-26T12:00:00Z").unwrap();
        let mut u = usage();
        u["cedar_ember"]["cooldown_until"] = json!("2026-11-26T14:00:00Z");
        let read = from_usage(&u, &models(), now);
        assert!(read.resets.iter().all(|r| !r.usable));
        assert_eq!(read.resets[0].ineligible_reason, Some(ResetIneligibleReason::Cooldown));
        assert_eq!(read.resets[0].cooldown_until, pill_gateway::pick::rfc3339("2026-11-26T14:00:00Z"));
        // Past: no cooldown.
        let later = pill_gateway::pick::rfc3339("2026-11-26T15:00:00Z").unwrap();
        assert!(from_usage(&u, &models(), later).resets[0].usable);
        assert_eq!(slug("Claude Fable 5"), "claude-fable-5");
        assert_eq!(organization(&json!({"organization": {"uuid": "org-1"}})).as_deref(), Some("org-1"));
    }

    #[test]
    fn a_claims_answer_is_read_for_what_it_says() {
        use super::super::redeem::Outcome;
        assert_eq!(outcome(200, &json!({"result": "reset"})), Outcome::Done);
        assert_eq!(outcome(200, &json!({"result": "already_used"})), Outcome::Done);
        assert!(matches!(outcome(200, &json!({"result": "cooldown"})), Outcome::Failed(_)));
        assert!(matches!(outcome(200, &json!({"result": "unavailable"})), Outcome::Unconfirmed(_)));
        assert!(matches!(outcome(503, &json!({})), Outcome::Unconfirmed(_)));
        assert!(matches!(outcome(0, &json!({})), Outcome::Unconfirmed(_)));
        assert_eq!(outcome(401, &json!({})), Outcome::Refused);
        assert!(matches!(outcome(400, &json!({})), Outcome::Failed(_)));
        assert!(matches!(outcome(429, &json!({})), Outcome::Unconfirmed(_)), "asked too often: sent again later");
    }
}
