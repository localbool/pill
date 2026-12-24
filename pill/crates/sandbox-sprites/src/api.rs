//! Sprites 2's REST API (`https://api.sprites.dev`, version `2026-12-01`):
//! JSON calls through `pill-sandbox-sdk`'s client, and the calls Sprites 2
//! answers as NDJSON or that carry a raw body through [`crate::raw`]. Every
//! request says the API version it speaks (`Sprites-Api-Version`).

use crate::raw::{Body, Raw};
pub use pill_sandbox_sdk::http::{query, segment, Api, ApiError, Method};
use pill_sandbox_sdk::{Auth, Provider};
use serde_json::Value;
use std::time::Duration;

/// Where Sprites answers, unless `SPRITES_API_URL` says otherwise.
pub const DEFAULT_URL: &str = "https://api.sprites.dev";
/// The API version every request says it speaks: Sprites 2 GA.
pub const API_VERSION: &str = "2026-12-01";
pub const VERSION_HEADER: &str = "Sprites-Api-Version";

/// Sprites as its errors name it. 402 is `payment_required` and 429
/// `rate_limited` (Protocol v1.2). Passed on by their own code: a 403 that
/// is not a bad key (`sprite_spend_limit_reached`: the Sprite hit its
/// monthly spend limit), and the plan's running-Sprites limits, which
/// `create` tells as `capacity_exhausted`.
pub static SPRITES: Provider =
    Provider { name: "sprites.dev", passed_on: &["sprite_spend_limit_reached", "org_limit_exceeded", "concurrent_sprite_limit_exceeded"], v12_codes: true };

/// The codes a create answers when the plan runs no more Sprites at once.
pub const AT_CAPACITY: &[&str] = &["org_limit_exceeded", "concurrent_sprite_limit_exceeded"];

const USER_AGENT: &str = concat!("pill-sandbox-sprites/", env!("CARGO_PKG_VERSION"));

/// How a token is sent: a Fly.io macaroon given as `FlyV1 fm2_...` as it
/// is, anything else (a Sprites or organization token) as a bearer token.
pub fn auth(token: &str) -> Auth {
    if token.starts_with("FlyV1 ") {
        Auth::Header("Authorization".into(), token.to_owned())
    } else {
        Auth::Bearer(token.to_owned())
    }
}

/// The `Authorization` header's value for `token`.
pub fn authorization(token: &str) -> String {
    if token.starts_with("FlyV1 ") {
        token.to_owned()
    } else {
        format!("Bearer {token}")
    }
}

/// Every form of `token` that must never be printed: the whole of it and,
/// for `FlyV1 <macaroon>`, the macaroon alone and each of its
/// comma-separated parts (`fm2_A,fm2_B`), any of which an error may echo.
pub fn token_secrets(token: &str) -> Vec<String> {
    let mut held = vec![token.to_owned()];
    let bare = token.strip_prefix("FlyV1 ").unwrap_or(token).trim();
    if bare != token {
        held.push(bare.to_owned());
    }
    if bare.contains(',') {
        held.extend(bare.split(',').map(str::trim).filter(|p| !p.is_empty()).map(str::to_owned));
    }
    held.retain(|s| !s.is_empty());
    held.dedup();
    held
}

/// The forms of `token` that identify it, and that a successful answer
/// must never show: the whole of it, the bare macaroon and its first
/// (permission) part. A Fly.io macaroon's other comma parts are discharge
/// macaroons a narrowed copy keeps as they are (attenuation re-signs the
/// first part alone), so they stand in a successful `endpoint`'s header and
/// are hidden from failures alone ([`token_secrets`]).
pub fn identifying_secrets(token: &str) -> Vec<String> {
    let mut held = vec![token.to_owned()];
    let bare = token.strip_prefix("FlyV1 ").unwrap_or(token).trim();
    if bare != token {
        held.push(bare.to_owned());
    }
    if let Some(first) = bare.split(',').map(str::trim).find(|p| !p.is_empty()).filter(|p| *p != bare) {
        held.push(first.to_owned());
    }
    held.retain(|s| !s.is_empty());
    held.dedup();
    held
}

/// The `Authorization` value for a narrowed copy of `own`: in `own`'s
/// scheme (`FlyV1` for a Fly.io macaroon given so, else `Bearer`).
pub fn narrowed_authorization(own: &str, narrowed: &str) -> String {
    if own.starts_with("FlyV1 ") && !narrowed.starts_with("FlyV1 ") {
        format!("FlyV1 {narrowed}")
    } else {
        authorization(narrowed)
    }
}

/// A client of Sprites at `base`, with its token.
pub struct Client {
    api: Api,
    raw: Raw,
}

impl Client {
    pub fn new(base: &str, token: &str) -> Result<Client, String> {
        let api = Api::new(&SPRITES, base, auth(token), USER_AGENT)?;
        let headers = vec![("Authorization".to_owned(), authorization(token)), ("User-Agent".to_owned(), USER_AGENT.to_owned()), (VERSION_HEADER.to_owned(), API_VERSION.to_owned())];
        let raw = Raw::new(&SPRITES, base, headers, token_secrets(token))?;
        Ok(Client { api, raw })
    }

    /// A JSON request.
    pub fn call(&self, method: Method, path: &str, body: Option<&Value>, within: Duration) -> Result<Value, ApiError> {
        self.api.call(method, path, body, &[(VERSION_HEADER, API_VERSION)], within)
    }

    /// A request Sprites answers as an NDJSON stream: every line's object.
    pub fn stream(&self, method: Method, path: &str, body: &Value, within: Duration) -> Result<Vec<Value>, ApiError> {
        self.raw.ndjson(method, path, Body::Json(body), within)
    }

    /// A JSON read whose error hides `extra` too before it is cut.
    pub fn call_hiding(&self, method: Method, path: &str, extra: &[&str], within: Duration) -> Result<Value, ApiError> {
        self.raw.json_hiding(method, path, Body::None, extra, within)
    }

    /// A raw body (a file's bytes), answered in JSON.
    pub fn upload(&self, path: &str, bytes: &[u8], within: Duration) -> Result<Value, ApiError> {
        self.raw.json(Method::PUT, path, Body::Bytes(bytes), within)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_is_sent_as_it_must_be_and_hidden_in_every_form() {
        assert_eq!(authorization("org/123/abc"), "Bearer org/123/abc");
        assert_eq!(authorization("FlyV1 fm2_abc,fm2_def"), "FlyV1 fm2_abc,fm2_def");
        assert!(matches!(auth("fm2_x"), Auth::Bearer(_)));
        assert!(matches!(auth("FlyV1 fm2_x"), Auth::Header(ref n, _) if n == "Authorization"));
        assert_eq!(token_secrets("FlyV1 fm2_abc"), vec!["FlyV1 fm2_abc".to_owned(), "fm2_abc".to_owned()]);
        assert_eq!(token_secrets("tok_1234"), vec!["tok_1234".to_owned()]);
        // Each part of a comma-joined macaroon is hidden on its own too.
        let parts = token_secrets("FlyV1 fm2_partA111,fm2_partB222");
        assert_eq!(parts, vec!["FlyV1 fm2_partA111,fm2_partB222", "fm2_partA111,fm2_partB222", "fm2_partA111", "fm2_partB222"]);
        let said = pill_sandbox_sdk::redact_secrets("bad fm2_partB222 here", &parts.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(said, "bad [redacted] here");
        // What identifies it: never its discharge parts, which a narrowed
        // copy keeps and a successful endpoint's header shows.
        assert_eq!(identifying_secrets("FlyV1 fm2_partA111,fm2_partB222"), vec!["FlyV1 fm2_partA111,fm2_partB222", "fm2_partA111,fm2_partB222", "fm2_partA111"]);
        assert_eq!(identifying_secrets("tok_1234"), vec!["tok_1234"]);
        assert_eq!(narrowed_authorization("FlyV1 fm2_a,fm2_d", "fm2_c,fm2_d"), "FlyV1 fm2_c,fm2_d");
        assert_eq!(narrowed_authorization("org/tok", "fm2_c"), "Bearer fm2_c");
    }
}
