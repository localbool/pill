//! Codex's limits, as `GET /backend-api/wham/usage` gives them, and its
//! reset credits (`GET /backend-api/wham/rate-limit-reset-credits`, read
//! only when the usage says some are available).
//!
//! The usage's `rate_limit` has a primary and a secondary window, each
//! with `used_percent`, `reset_at` (seconds) and its length: under a day is
//! the short window (`five_hour`), the rest the week (`seven_day`). Each
//! available credit is one saved reset that clears both and starts the week
//! again from the spend (`restarts_week`). It can be spent only once at least
//! a fifth of a window it clears is used.
//!
//! A credit is spent at `POST /backend-api/wham/rate-limit-reset-credits/consume`
//! with `redeem_request_id`, a UUID made from the workspace and the credit,
//! so every try of one credit sends the same one.

use pill_proto::{Millis, ResetIneligibleReason, SavedReset, Window, WindowKind};
use serde_json::Value;

/// The share of a window a credit needs used before it can be spent.
pub const CLAIM_THRESHOLD: f64 = 0.2;

/// The namespace the redeem ids are made in: the same as the hub's own
/// quota console's, so both send one id for one credit.
const NAMESPACE: [u8; 16] = [0x6f, 0x1c, 0x2a, 0x9e, 0x2d, 0x4b, 0x4c, 0x1e, 0x9a, 0x7f, 0x3b, 0x8d, 0x5e, 0x0c, 0x1a, 0x42];

/// Whether the usage says reset credits are to be read.
pub fn has_credits(usage: &Value) -> bool {
    usage.pointer("/rate_limit_reset_credits/available_count").and_then(Value::as_u64).unwrap_or(0) > 0
}

/// The windows in a usage answer.
pub fn windows(usage: &Value, now: Millis) -> Vec<Window> {
    let mut out: Vec<Window> = Vec::new();
    let Some(limits) = usage.get("rate_limit") else { return out };
    for (key, default_seconds) in [("primary_window", 18_000), ("secondary_window", 604_800)] {
        let Some(w) = limits.get(key).filter(|w| w.is_object()) else { continue };
        let Some(percent) = w.get("used_percent").and_then(Value::as_f64) else { continue };
        let seconds = w.get("limit_window_seconds").and_then(Value::as_i64).unwrap_or(default_seconds);
        let (name, kind) = if seconds < 86_400 { ("five_hour", WindowKind::Short) } else { ("seven_day", WindowKind::Week) };
        if out.iter().any(|o| o.name == name) {
            continue;
        }
        let resets_at = w.get("reset_at").and_then(Value::as_i64).map(|s| s * 1000);
        out.push(Window { name: name.into(), kind, used: (percent / 100.0).clamp(0.0, 1.0), resets_at, read_at: Some(now), error: None, allowance: None });
    }
    out
}

/// The saved resets in a credits answer, as the windows read say whether
/// each can be spent yet.
pub fn resets(credits: &Value, windows: &[Window], now: Millis) -> Vec<SavedReset> {
    let used = windows.iter().filter(|w| w.read_at.is_some()).map(|w| w.used).fold(0.0, f64::max);
    let usable = used >= CLAIM_THRESHOLD;
    let mut out = Vec::new();
    for credit in credits.get("credits").and_then(Value::as_array).into_iter().flatten() {
        if credit.get("status").and_then(Value::as_str) != Some("available") {
            continue;
        }
        let Some(id) = credit.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()) else { continue };
        let expires_at = credit.get("expires_at").and_then(Value::as_str).and_then(pill_gateway::pick::rfc3339);
        if expires_at.is_some_and(|at| at <= now) {
            continue;
        }
        out.push(SavedReset {
            id: id.to_owned(),
            label: "Rate limit reset".into(),
            clears: "seven_day".into(),
            clears_windows: vec!["seven_day".into(), "five_hour".into()],
            scope: "all".into(),
            restarts_week: true,
            left: 1,
            expires_at,
            usable,
            ineligible_reason: (!usable).then_some(ResetIneligibleReason::UsageBelowThreshold),
            min_usage_to_claim: Some(CLAIM_THRESHOLD),
            ..SavedReset::default()
        });
    }
    out
}

/// The redeem id of one credit: UUID v5 of `<workspace>:<credit>`.
pub fn redeem_id(workspace: &str, credit: &str) -> String {
    uuid5(&NAMESPACE, &format!("{workspace}:{credit}"))
}

/// A name-based UUID (RFC 4122 version 5, SHA-1).
fn uuid5(namespace: &[u8; 16], name: &str) -> String {
    use sha1::{Digest, Sha1};
    let mut hash = Sha1::new();
    hash.update(namespace);
    hash.update(name.as_bytes());
    let digest = hash.finalize();
    let mut b = [0u8; 16];
    b.copy_from_slice(&digest[..16]);
    b[6] = (b[6] & 0x0f) | 0x50;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

/// How a claim ended, from `consume`'s answer.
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
    match answer.get("code").and_then(Value::as_str) {
        Some("reset") | Some("already_redeemed") => Outcome::Done,
        Some("nothing_to_reset") => Outcome::Failed("nothing to reset on this account".into()),
        Some("no_credit") => Outcome::Failed("no reset credit is left".into()),
        other => Outcome::Unconfirmed(format!("an answer that says {}", other.unwrap_or("nothing"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn usage(weekly: f64) -> Value {
        json!({
            "plan_type": "pro",
            "rate_limit": {
                "allowed": true, "limit_reached": false,
                "primary_window": {"used_percent": 12.0, "limit_window_seconds": 18000, "reset_at": 1_764_200_000},
                "secondary_window": {"used_percent": weekly, "limit_window_seconds": 604800, "reset_at": 1_764_600_000}
            },
            "rate_limit_reset_credits": {"available_count": 2}
        })
    }

    fn credits() -> Value {
        json!({"credits": [
            {"id": "cr-1", "status": "available", "expires_at": "2026-12-20T00:00:00Z"},
            {"id": "cr-2", "status": "available", "expires_at": "2026-11-28T00:00:00Z"},
            {"id": "cr-3", "status": "redeemed"},
            {"id": "cr-4", "status": "available", "expires_at": "2026-01-01T00:00:00Z"}
        ]})
    }

    #[test]
    fn the_windows_and_the_credits_are_read_and_a_credit_waits_for_a_fifth_used() {
        let now = pill_gateway::pick::rfc3339("2026-11-26T12:00:00Z").unwrap();
        let w = windows(&usage(85.0), now);
        assert_eq!(w.iter().map(|w| w.name.as_str()).collect::<Vec<_>>(), ["five_hour", "seven_day"]);
        assert!((w[1].used - 0.85).abs() < 1e-9 && w[1].kind == WindowKind::Week);
        assert_eq!(w[1].resets_at, Some(1_764_600_000_000));
        assert!(has_credits(&usage(85.0)) && !has_credits(&json!({})));
        let r = resets(&credits(), &w, now);
        assert_eq!(r.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["cr-1", "cr-2"]);
        assert!(r.iter().all(|r| r.usable && r.restarts_week && r.scope == "all" && r.left == 1));
        assert_eq!(r[0].clears_windows, ["seven_day", "five_hour"]);
        assert_eq!(r[0].min_usage_to_claim, Some(0.2));
        // Below a fifth used: below the claim threshold.
        let low = windows(&usage(15.0), now);
        let held = resets(&credits(), &low, now);
        assert!(held.iter().all(|r| !r.usable && r.ineligible_reason == Some(ResetIneligibleReason::UsageBelowThreshold)));
    }

    #[test]
    fn a_credits_redeem_id_is_one_uuid_v5_for_the_workspace_and_the_credit() {
        let a = redeem_id("ws-1", "cr-1");
        assert_eq!(a, redeem_id("ws-1", "cr-1"));
        assert_ne!(a, redeem_id("ws-1", "cr-2"));
        assert_ne!(a, redeem_id("ws-2", "cr-1"));
        assert_eq!(a.len(), 36);
        assert_eq!(&a[14..15], "5", "{a}");
        assert!(matches!(&a[19..20], "8" | "9" | "a" | "b"), "{a}");
        // RFC 4122's own example: v5 of "python.org" in the DNS namespace.
        let dns = [0x6b, 0xa7, 0xb8, 0x10, 0x9d, 0xad, 0x11, 0xd1, 0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8];
        assert_eq!(uuid5(&dns, "python.org"), "886313e1-3b8a-5372-9b90-0c9aee199e5d");
    }

    #[test]
    fn a_consumes_answer_is_read_for_what_it_says() {
        use super::super::redeem::Outcome;
        assert_eq!(outcome(200, &json!({"code": "reset"})), Outcome::Done);
        assert_eq!(outcome(200, &json!({"code": "already_redeemed"})), Outcome::Done);
        assert!(matches!(outcome(200, &json!({"code": "no_credit"})), Outcome::Failed(_)));
        assert!(matches!(outcome(502, &json!({})), Outcome::Unconfirmed(_)));
        assert!(matches!(outcome(429, &json!({})), Outcome::Unconfirmed(_)), "asked too often: sent again later");
    }
}
