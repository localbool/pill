//! boat.dev's REST API, called one request at a time through
//! `pill-sandbox-sdk`'s client (rustls with `ring`, never OpenSSL).

pub use pill_sandbox_sdk::http::{query, segment, Api, ApiError, Method};
use pill_sandbox_sdk::{Auth, Provider};

/// Where boat.dev answers, unless `BOAT_API_URL` says otherwise.
pub const DEFAULT_URL: &str = "https://boat.dev/api/v1";

/// boat.dev as its errors name it. Its refusals passed on by their own
/// code: a 403 that is not a bad key (`inbound_closed`: the sandbox is
/// `boat-only`; `api_key_action_forbidden`: the key lacks `network.write`).
/// Every other code is boat.dev's own, 402 and 429 included.
pub static BOAT: Provider = Provider { name: "boat.dev", passed_on: &["inbound_closed", "api_key_action_forbidden"], v12_codes: false };

/// A client of boat.dev at `base`, with its key.
pub fn client(base: &str, token: &str) -> Result<Api, String> {
    Api::new(&BOAT, base, Auth::Bearer(token.to_owned()), concat!("pill-sandbox-boat/", env!("CARGO_PKG_VERSION")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_segment_never_leaves_its_place() {
        assert_eq!(segment("sbx_01ABC-x.y"), "sbx_01ABC-x.y");
        assert_eq!(segment("a/../b?c#d"), "a%2F..%2Fb%3Fc%23d");
        assert_eq!(segment(".."), "%2E%2E");
        assert_eq!(segment("é"), "%C3%A9");
    }
}
