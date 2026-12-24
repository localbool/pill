//! What a run's error means for the person reading it: the provider needs a
//! sign-in, its usage limit was reached, or something else. Both the desktop
//! and the phone read the same error text the harnesses and engine write, and
//! offer the same fix (signing in to that provider) for the first two.

/// A provider-side reason a turn couldn't run that signing in can fix.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderProblem {
    /// Not signed in, signed out, or a dead/expired login.
    SignedOut,
    /// The account's usage or rate limit was hit (another account helps).
    LimitReached,
}

impl ProviderProblem {
    /// The button that fixes it.
    pub fn action_label(self) -> &'static str {
        "Log in"
    }
}

const SIGNED_OUT: &[&str] = &[
    "isn't signed in",
    "is not signed in",
    "not signed in",
    "not logged in",
    "please run /login",
    "run `claude login`",
    "run codex login",
    "authentication failed",
    "authentication_error",
    "sign in to claude again",
    "sign in again",
    "log in again",
    "invalid api key",
    "invalid x-api-key",
    "oauth token has expired",
    "token has expired",
    "token expired",
    "refresh token",
    "unauthorized",
    "http 401",
    "status 401",
    "(401)",
    "401 ",
    "logged out",
    // Antigravity's banner when Google wants the account verified (its
    // link cut of its one-time token by the harness).
    "verify your account to continue",
];

/// The pill.dev gateway's own refusals of its own token: `401` with one of
/// four codes (`pill/crates/gateway/src/relay.rs`, `error.rs`):
///
/// - `no_token`: "pill.dev gateway: the request carries no token"
/// - `unknown_token`: "pill.dev gateway: the token belongs to no thread"
/// - `thread_ended`: "pill.dev gateway: the token's thread has ended"
/// - `turn_closed`: "pill.dev gateway: the token's thread has no open turn"
///   (since B50, the closed-seat race mostly comes back as this one)
///
/// The token is pill.dev's, not the provider's, so signing in to the
/// provider fixes nothing. Every body shape carries the code (`"code"`, or
/// `"reason"` in Gemini's `details`), the gateway's words, or both; Pi keeps
/// only `(401): <code>`. Only these refusals are matched, never everything
/// with `origin: gateway`: the gateway's `no_room` "every account that serves
/// `{model}` needs signing in again" is a real sign-in problem.
const GATEWAY_TOKEN_REFUSALS: &[&str] = &[
    "no_token",
    "unknown_token",
    "thread_ended",
    "turn_closed",
    "pill.dev gateway: the token",
    "the request carries no token",
];

/// The three of [`GATEWAY_TOKEN_REFUSALS`] no attempt can mend: no token,
/// a token the hub never issued, a token whose thread has ended. Never
/// `turn_closed` ("no open turn"): since B50 a request racing its turn's
/// opening is refused so, and the same request is good a moment later.
const TERMINAL_GATEWAY_TOKEN_REFUSALS: &[&str] = &[
    "no_token",
    "unknown_token",
    "thread_ended",
    "pill.dev gateway: the request carries no token",
    "pill.dev gateway: the token belongs to no thread",
    "pill.dev gateway: the token's thread has ended",
];

/// Whether `message` is one of the pill.dev gateway's four refusals of its
/// own token (any case): pill.dev's token, not the provider's, so signing
/// in to the provider fixes nothing.
pub fn is_gateway_token_refusal(message: &str) -> bool {
    let text = message.to_ascii_lowercase();
    GATEWAY_TOKEN_REFUSALS
        .iter()
        .any(|needle| text.contains(needle))
}

/// Whether `message` is one of the gateway's own-token refusals that no
/// retry can mend (`no_token`, `unknown_token`, `thread_ended`; any case).
/// `turn_closed` is not: it is good again once the thread's turn opens.
pub fn is_terminal_gateway_token_refusal(message: &str) -> bool {
    let text = message.to_ascii_lowercase();
    TERMINAL_GATEWAY_TOKEN_REFUSALS
        .iter()
        .any(|needle| text.contains(needle))
}

/// The pill-router's deterministic refusal of a turn whose upstream answered
/// with nothing: `upstream returned an empty completion on 2 targets; not
/// trying further targets (last: empty completion from upstream ...)`. The
/// same request gets the same empty answer every time, so no retry (by the
/// harness or anyone) can mend it. Bare "empty completion" is not enough:
/// only the router's own phrasings are matched. Keep these needles in step
/// with the hub's `pill/crates/hub/src/runner/retry.rs`
/// (`is_context_poison_or_refusal`) and the gateway's
/// `pill/crates/gateway/src/relay.rs` (`is_empty_completion_refusal`).
const TERMINAL_UPSTREAM_EMPTY_COMPLETION: &[&str] = &[
    "empty completion on",
    "upstream returned an empty completion",
    "not trying further targets",
];

/// Whether `message` is the pill-router's terminal empty-completion refusal
/// (any case): the upstream answered with nothing on every target it tried,
/// and sending the same request again gets the same.
pub fn is_terminal_upstream_empty_completion(message: &str) -> bool {
    let text = message.to_ascii_lowercase();
    TERMINAL_UPSTREAM_EMPTY_COMPLETION
        .iter()
        .any(|needle| text.contains(needle))
}

const LIMIT_REACHED: &[&str] = &[
    "usage limit",
    "limit reached",
    "rate limit",
    "rate-limit",
    "you've hit your",
    "you have hit your",
    "hit your limit",
    "quota",
    "http 429",
    "status 429",
    "(429)",
    "too many requests",
];

/// The problem `message` reports, if signing in can fix it.
pub fn provider_problem(message: &str) -> Option<ProviderProblem> {
    let text = message.to_ascii_lowercase();
    // Cloud credits are Zeron's, not the provider's: not a sign-in.
    if text.contains("out of credits") || text.contains("cloud credits") {
        return None;
    }
    // The gateway's token is pill.dev's, not the provider's: not a sign-in.
    if is_gateway_token_refusal(&text) {
        return None;
    }
    if SIGNED_OUT.iter().any(|needle| text.contains(needle)) {
        return Some(ProviderProblem::SignedOut);
    }
    if LIMIT_REACHED.iter().any(|needle| text.contains(needle)) {
        return Some(ProviderProblem::LimitReached);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_errors_the_harnesses_and_engine_write() {
        for signed_out in [
            "Claude Code isn't signed in on Cloud. Sign in with Claude, pick an account or add an Anthropic API key in Settings → Providers → Cloud, then send again.",
            "Codex isn't signed in on Cloud. Sign in with ChatGPT, pick an account or add an OpenAI API key in Settings → Providers → Cloud, then send again.",
            "Authentication failed — sign in to Claude again.",
            "Invalid API key · Please run /login",
            "OAuth token has expired. Please obtain a new token or refresh your existing token.",
            "Not logged in · Please run /login",
        ] {
            assert_eq!(
                provider_problem(signed_out),
                Some(ProviderProblem::SignedOut),
                "{signed_out}"
            );
        }
        for limited in [
            "Claude usage limit reached — try again after the limit resets.",
            "Claude 5-hour limit reached — the turn was blocked. Try again after it resets.",
            "You've hit your usage limit. Upgrade to Pro or try again later.",
            "429 Too Many Requests",
        ] {
            assert_eq!(
                provider_problem(limited),
                Some(ProviderProblem::LimitReached),
                "{limited}"
            );
        }
        for other in [
            "Claude is overloaded right now — try again shortly.",
            "The selected model isn't available.",
            "You're out of Cloud credits. Add credits to keep going.",
            "Harness exited with status 1",
            "Listening on port 4012",
        ] {
            assert_eq!(provider_problem(other), None, "{other}");
        }
    }

    /// Antigravity's account-verification banner, as the harness says it
    /// (its link cut of its query) or whole, reads as a sign-in to fix;
    /// prose that only asks to verify something does not.
    #[test]
    fn antigravitys_verification_banner_reads_as_signed_out() {
        for said in [
            "Verify your account to continue.\n\nVerify your account: https://accounts.google.com/v3/signin/continue",
            "Verify your account to continue.\n\nVerify your account: https://accounts.google.com/v3/signin/continue?plt=AK&continue=https://developers.google.com/x",
            "VERIFY YOUR ACCOUNT TO CONTINUE.",
        ] {
            assert_eq!(provider_problem(said), Some(ProviderProblem::SignedOut), "{said}");
        }
        for other in ["Verify the build passes.", "Please verify your account settings."] {
            assert_eq!(provider_problem(other), None, "{other}");
        }
    }

    /// The gateway's four own-token refusals: (code, its words).
    const GATEWAY_REFUSALS: [(&str, &str); 4] = [
        ("no_token", "pill.dev gateway: the request carries no token"),
        (
            "unknown_token",
            "pill.dev gateway: the token belongs to no thread",
        ),
        (
            "thread_ended",
            "pill.dev gateway: the token's thread has ended",
        ),
        (
            "turn_closed",
            "pill.dev gateway: the token's thread has no open turn",
        ),
    ];

    /// Would read as a sign-out without the gateway exclusion: a case that
    /// does not is no test of it.
    fn reads_as_a_sign_out(message: &str) -> bool {
        let text = message.to_ascii_lowercase();
        SIGNED_OUT.iter().any(|needle| text.contains(needle))
    }

    /// The pill.dev gateway's own-token 401s are never a provider sign-out
    /// (no "Log in" offered), in every body shape the gateway writes and
    /// every form a harness passes it on in.
    #[test]
    fn the_gateways_own_token_refusals_are_not_a_provider_sign_out() {
        for (code, words) in GATEWAY_REFUSALS {
            let shapes = [
                // Pi keeps only the status and the code.
                format!("pill API error (401): {code}"),
                format!("PILL API ERROR (401): {}", code.to_ascii_uppercase()),
                // Messages (`format/messages.rs`).
                format!(
                    r#"API Error: 401 {{"type":"error","error":{{"type":"authentication_error","message":"{words}","code":"{code}","origin":"gateway"}}}}"#
                ),
                // Chat and Responses (`format/chat.rs`, `format/responses.rs`).
                format!(
                    r#"HTTP 401 Unauthorized: {{"error":{{"message":"{words}","type":"authentication_error","param":null,"code":"{code}","origin":"gateway"}}}}"#
                ),
                // A Responses stream's error event.
                format!(
                    r#"status 401: event: error data: {{"type":"error","code":"{code}","message":"{words}","param":null,"origin":"gateway"}}"#
                ),
                // Gemini (`format/gemini.rs`).
                format!(
                    r#"HTTP 401: {{"error":{{"code":401,"message":"{words}","status":"UNAUTHENTICATED","details":[{{"reason":"{code}","origin":"gateway"}}]}}}}"#
                ),
                // A request of no format (`format/mod.rs`, `plain_refusal`).
                format!(
                    r#"(401) {{"error":{{"type":"{code}","code":"{code}","message":"{words}","origin":"gateway"}}}}"#
                ),
            ];
            for shape in shapes {
                assert!(reads_as_a_sign_out(&shape), "not a test: {shape}");
                assert_eq!(provider_problem(&shape), None, "{shape}");
            }
        }
    }

    /// The gateway's words alone, with a 401 and no code, still say it is
    /// the gateway's token: each phrase needle is tested on its own.
    #[test]
    fn the_gateways_words_alone_are_not_a_provider_sign_out() {
        for (_, words) in GATEWAY_REFUSALS {
            for shape in [
                format!("pill API error (401): {words}"),
                format!("401 Unauthorized: {words}"),
            ] {
                assert!(reads_as_a_sign_out(&shape), "not a test: {shape}");
                let text = shape.to_ascii_lowercase();
                for (code, _) in GATEWAY_REFUSALS {
                    assert!(!text.contains(code), "carries a code: {shape}");
                }
                assert_eq!(provider_problem(&shape), None, "{shape}");
            }
        }
    }

    /// The gateway's other refusals are not swallowed: its `no_room` for
    /// accounts that need signing in again is a real sign-in problem.
    #[test]
    fn only_the_gateways_token_refusals_are_excluded() {
        let sign_in = "pill.dev gateway: every account that serves `claude-sonnet-5-5` needs signing in again";
        let text = sign_in.to_ascii_lowercase();
        assert!(
            !GATEWAY_TOKEN_REFUSALS
                .iter()
                .any(|needle| text.contains(needle)),
            "{sign_in}"
        );
        assert_eq!(
            provider_problem(&format!("401 Unauthorized: {sign_in}")),
            Some(ProviderProblem::SignedOut)
        );
    }

    /// A provider's own 401s and sign-outs still read as signed out.
    #[test]
    fn a_providers_own_401_still_reads_as_signed_out() {
        for signed_out in [
            "401 Unauthorized",
            "HTTP 401: invalid x-api-key",
            r#"API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}"#,
            "pill API error (401): Invalid API key",
            "OpenAI API error (401): Incorrect API key provided",
            "Codex: unauthorized, run codex login",
            "Google API status 401: request had invalid authentication credentials",
            "Your refresh token was already used; please log in again",
            "Authentication failed — sign in to Claude again.",
        ] {
            assert_eq!(
                provider_problem(signed_out),
                Some(ProviderProblem::SignedOut),
                "{signed_out}"
            );
        }
    }

    /// Every own-token refusal, by code or by words and in any case, is the
    /// gateway's; a provider's 401 and the gateway's `no_room` are not.
    #[test]
    fn tells_the_gateways_token_refusals_from_everything_else() {
        for (code, words) in GATEWAY_REFUSALS {
            for shape in [
                code.to_owned(),
                code.to_ascii_uppercase(),
                words.to_owned(),
                words.to_ascii_uppercase(),
                format!(
                    "unexpected status 401 Unauthorized: {words}, url: http://127.0.0.1:1/v1/responses"
                ),
                format!("Failed to authenticate. API Error: 401 {words}"),
                format!("pill API error (401): {code}"),
            ] {
                assert!(is_gateway_token_refusal(&shape), "{shape}");
            }
        }
        for other in [
            "401 Unauthorized",
            "HTTP 401: invalid x-api-key",
            "Authentication failed — sign in to Claude again.",
            "Codex: unauthorized, run codex login",
            "no_room",
            "pill.dev gateway: every account that serves `claude-sonnet-5-5` needs signing in again",
            "",
        ] {
            assert!(!is_gateway_token_refusal(other), "{other}");
        }
    }

    /// Only `no_token`, `unknown_token` and `thread_ended` are terminal;
    /// `turn_closed` ("no open turn") never is (B50), nor anything else.
    #[test]
    fn only_three_gateway_token_refusals_are_terminal() {
        for (code, words) in GATEWAY_REFUSALS {
            let terminal = code != "turn_closed";
            for shape in [
                code.to_owned(),
                code.to_ascii_uppercase(),
                words.to_owned(),
                words.to_ascii_uppercase(),
                format!(
                    "unexpected status 401 Unauthorized: {words}, url: http://127.0.0.1:1/v1/responses"
                ),
                format!(
                    r#"API Error: 401 {{"type":"error","error":{{"type":"authentication_error","message":"{words}","code":"{code}","origin":"gateway"}}}}"#
                ),
                format!("pill API error (401): {code}"),
            ] {
                assert_eq!(
                    is_terminal_gateway_token_refusal(&shape),
                    terminal,
                    "{shape}"
                );
            }
        }
        for other in [
            "turn_closed",
            "pill.dev gateway: the token's thread has no open turn",
            "401 Unauthorized",
            "HTTP 401: invalid x-api-key",
            "Authentication failed — sign in to Claude again.",
            "no_room",
            "pill.dev gateway: every account that serves `claude-sonnet-5-5` needs signing in again",
            "",
        ] {
            assert!(!is_terminal_gateway_token_refusal(other), "{other}");
        }
    }

    /// The router's empty-completion 502, whole, as Codex passes it on, in
    /// any case, or by each of its phrases, is terminal; a 502 or 503 of
    /// anything else, bare "empty completion", or nothing, is not.
    #[test]
    fn tells_the_routers_terminal_empty_completion_from_everything_else() {
        let router = "upstream returned an empty completion on 2 targets; not trying further targets (last: empty completion from upstream (stop_reason=end_turn, output_tokens=4)).";
        for shape in [
            router.to_owned(),
            router.to_ascii_uppercase(),
            format!("unexpected status 502 Bad Gateway: {router}, url: http://127.0.0.1:4012/v1/responses"),
            format!(r#"HTTP 502 Bad Gateway: {{"error":{{"message":"{router}","type":"upstream_error"}}}}"#),
            "Empty completion on 3 targets".to_owned(),
            "UPSTREAM RETURNED AN EMPTY COMPLETION".to_owned(),
            "502: Not trying further targets".to_owned(),
        ] {
            assert!(is_terminal_upstream_empty_completion(&shape), "{shape}");
        }
        for other in [
            "502 Bad Gateway",
            "unexpected status 502 Bad Gateway: upstream connect error, url: http://127.0.0.1:4012/v1/responses",
            "503 Service Unavailable",
            "unexpected status 503 Service Unavailable: overloaded",
            "empty completion",
            "the model returned an empty completion",
            "exceeded retry limit, last status: 502 Bad Gateway",
            "",
        ] {
            assert!(!is_terminal_upstream_empty_completion(other), "{other}");
        }
    }
}
