//! How a request reaches an account: its address and path, and how its key
//! is put on it.
//!
//! The gateway is the hub's API provider passthrough and nothing more: a
//! thread's token is swapped for the one API key the hub holds for the
//! provider its harness runs on, and the request goes on to that provider's
//! base URL as the harness sent it. A key goes on the way its format, or its
//! row, says.
//!
//! A sign-in is never reached through the gateway. A harness on its own
//! account (Claude Code, Codex, Antigravity) runs straight against its
//! provider, through its own unmodified client, on a short-lived grant the
//! hub hands its node before each turn; its token never comes here, and the
//! gateway never presents a request as coming from a provider's own client.
//! A sign-in's row that reaches the gateway anyway is [`Via::Unfit`]: never
//! picked and never sent, so its token cannot leave as a key to whatever its
//! address names.

use hyper::header::HeaderMap;
use pill_proto::{AccountKind, KeyIn};

use crate::format;
use crate::hub::{AccountView, Credential};

/// How an account is reached.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Via {
    /// An API provider's key.
    Key,
    /// A sign-in: never picked, nothing is sent to it.
    Unfit,
}

impl Via {
    pub fn of(account: &AccountView) -> Via {
        match account.kind {
            AccountKind::Key => Via::Key,
            AccountKind::SignIn => Via::Unfit,
        }
    }

    /// Whether anything may be sent this way at all.
    pub fn sendable(self) -> bool {
        self == Via::Key
    }

    /// Whether `uri` may be sent this way: a key goes wherever its
    /// provider's base URL says (the hub checked it when it was given), but
    /// never to a cloud's metadata or a link-local address
    /// ([`crate::guard`]: one a name leads to is refused as the connection is
    /// made); a sign-in goes nowhere.
    pub fn may_reach(self, uri: &hyper::Uri) -> Result<(), String> {
        self.may_reach_for(uri, None)
    }

    /// The same, with the account.
    pub fn may_reach_for(self, uri: &hyper::Uri, _account: Option<&AccountView>) -> Result<(), String> {
        match self {
            Via::Key if crate::guard::names_off_limits(uri) => Err(format!("{}: nothing was sent", crate::guard::OFF_LIMITS)),
            Via::Key => Ok(()),
            Via::Unfit => Err("a sign-in is never reached through the gateway: its harness runs on it directly; nothing was sent".into()),
        }
    }

    /// Puts the key on the request's headers.
    pub fn put(self, headers: &mut HeaderMap, how: &KeyIn, credential: &Credential) -> Result<(), String> {
        match self {
            Via::Key => format::put_key(headers, how, credential.secret.expose()),
            Via::Unfit => Err("a sign-in's token is never put on a request by the gateway".into()),
        }
    }
}

/// The address of `path` at an account whose address is `base`. An
/// address given with the version the format's own paths start with (as
/// providers write their base URLs: `https://api.openai.com/v1`, or a
/// Gemini API's `…/v1beta`) is not given it twice.
pub fn join(base: &str, path: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    for version in ["/v1beta", "/v1"] {
        if let (Some(_), Some(rest)) = (base.strip_suffix(version), path.strip_prefix(version)) {
            if rest.is_empty() || rest.starts_with('/') || rest.starts_with('?') {
                return format!("{base}{rest}");
            }
        }
    }
    format!("{base}{path}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::Secret;
    use hyper::header::AUTHORIZATION;
    use std::collections::BTreeMap;

    fn account(provider: &str, kind: AccountKind) -> AccountView {
        AccountView {
            name: "a".into(),
            provider: provider.into(),
            kind,
            format: "messages".into(),
            address: "https://x".into(),
            credential: "c".into(),
            key_in: None,
            models: BTreeMap::new(),
            state: pill_proto::AccountState::Ok,
            cause: None,
            until: None,
            locks: vec![],
            windows: vec![],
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

    fn credential() -> Credential {
        Credential { secret: Secret::new("tok"), version: 1, expires_at: None, account_id: None, project: None }
    }

    #[test]
    fn a_key_goes_on_as_ever_and_a_sign_in_is_never_sent() {
        for provider in ["claude", "anthropic", "codex", "openai", "google-antigravity"] {
            let signed = account(provider, AccountKind::SignIn);
            assert_eq!(Via::of(&signed), Via::Unfit, "{provider}");
            assert!(!Via::of(&signed).sendable());
            let mut headers = HeaderMap::new();
            assert!(Via::Unfit.put(&mut headers, &KeyIn::Bearer, &credential()).is_err());
            assert!(headers.is_empty(), "nothing of a sign-in's token is put on a request");
            let uri: hyper::Uri = "https://api.anthropic.com/v1/messages".parse().unwrap();
            assert!(Via::Unfit.may_reach(&uri).is_err());
        }
        let key = account("api-custom", AccountKind::Key);
        assert_eq!(Via::of(&key), Via::Key);
        let mut headers = HeaderMap::new();
        Via::Key.put(&mut headers, &KeyIn::Bearer, &credential()).unwrap();
        assert_eq!(headers.get(AUTHORIZATION).unwrap(), "Bearer tok");
        let uri: hyper::Uri = "http://127.0.0.1:18080/v1/messages".parse().unwrap();
        assert!(Via::Key.may_reach(&uri).is_ok(), "a router of the member's own");
        for uri in ["http://169.254.169.254/v1/messages", "http://[fd00:ec2::254]/v1/messages", "http://[fe80::1]/v1/messages"] {
            assert!(Via::Key.may_reach(&uri.parse().unwrap()).is_err(), "{uri}");
        }
    }

    #[test]
    fn a_base_url_given_with_v1_is_not_given_it_twice() {
        assert_eq!(join("https://api.openai.com/v1", "/v1/responses"), "https://api.openai.com/v1/responses");
        assert_eq!(join("https://openrouter.ai/api/v1/", "/v1/responses"), "https://openrouter.ai/api/v1/responses");
        assert_eq!(join("https://api.anthropic.com", "/v1/messages"), "https://api.anthropic.com/v1/messages");
        assert_eq!(join("https://api.anthropic.com/", "/v1/models?limit=1000"), "https://api.anthropic.com/v1/models?limit=1000");
        assert_eq!(join("https://x.example/v1", "/v1/models?limit=1000"), "https://x.example/v1/models?limit=1000");
        // Only a whole `/v1` is taken as the same.
        assert_eq!(join("https://x.example/v1", "/v10/a"), "https://x.example/v1/v10/a");
        // A Gemini API's base, with its `/v1beta`.
        assert_eq!(join("http://host/v1beta", "/v1beta/models/m:generateContent"), "http://host/v1beta/models/m:generateContent");
        assert_eq!(join("https://generativelanguage.googleapis.com", "/v1beta/models"), "https://generativelanguage.googleapis.com/v1beta/models");
        assert_eq!(join("http://host/v1", "/v1beta/models"), "http://host/v1/v1beta/models");
    }
}
