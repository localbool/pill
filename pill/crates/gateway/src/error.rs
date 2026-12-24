//! The gateway's own refusals, and where an answer came from.
//!
//! A caller must be able to tell an answer the gateway made from one a
//! provider made. Every answer carries the header [`ORIGIN_HEADER`], and the
//! gateway's own refusals also say `"origin": "gateway"` in their body. A
//! provider's answer is passed on as it came, error or not.

use serde::{Deserialize, Serialize};

/// The header that says where an answer came from: `gateway` or `provider`.
pub const ORIGIN_HEADER: &str = "x-pill-origin";

/// The header that tells a caller's SDK whether sending the same request
/// again can help. Anthropic's SDK honours `x-should-retry: false` even on a
/// 401, so a token that can never be good again fails at once instead of
/// running the SDK's whole backoff.
pub const SHOULD_RETRY_HEADER: &str = "x-should-retry";

/// Where an answer, or a fault, came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    Gateway,
    Provider,
}

impl Origin {
    pub fn as_str(self) -> &'static str {
        match self {
            Origin::Gateway => "gateway",
            Origin::Provider => "provider",
        }
    }
}

/// Why the gateway answers with a refusal of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Fault {
    /// The request carries no token.
    NoToken,
    /// The token belongs to nothing the hub knows.
    UnknownToken,
    /// The token belongs to a thread that has ended.
    ThreadEnded,
    /// The token belongs to a thread with no turn open: good again in its
    /// next turn.
    TurnClosed,
    /// The address has no such path.
    NoSuchPath,
    /// A path the gateway knows of and serves nothing at: a provider's own
    /// product route (Meta's `/muse-code/search`, `/muse-code/browser_open`,
    /// ...) that no account behind it answers.
    NotServed,
    /// The request cannot be read: not JSON, or no model named.
    BadRequest,
    /// The request is larger than the gateway takes.
    TooLarge,
    /// No account lists the model at all.
    NoSuchModel,
    /// Accounts serve the model, and none has room now.
    NoRoom,
    /// Accounts serve the model, and none reaches the thread.
    OutOfReach,
    /// The account's credential could not be had.
    NoCredential,
    /// The gateway cannot serve the request as it stands, and can serve
    /// the same request sent again.
    Again,
    /// The hub cannot be reached, and the request needs something of it
    /// that the gateway has not been told. Never said as "the token is
    /// wrong": the same request is good once the hub is back.
    HubAway,
    /// The account's address could not be reached.
    Unreachable,
    /// The provider sent no first byte in time.
    Slow,
    /// The provider's answer went silent in the middle.
    Silent,
    /// The provider's connection was cut.
    Cut,
    /// The whole time for the request ran out.
    Deadline,
    /// The caller stopped reading.
    CallerStalled,
    /// The gateway is stopping.
    Stopping,
}

impl Fault {
    pub fn status(self) -> u16 {
        match self {
            Fault::NoToken | Fault::UnknownToken | Fault::ThreadEnded | Fault::TurnClosed => 401,
            Fault::NoSuchPath | Fault::NoSuchModel => 404,
            Fault::NotServed => 501,
            Fault::BadRequest => 400,
            Fault::OutOfReach => 403,
            Fault::TooLarge => 413,
            // "No room" is never "not found".
            Fault::NoRoom | Fault::NoCredential | Fault::Again => 503,
            // The hub away, or the gateway stopping, is a relay that cannot
            // pass the request on now (`502`), never the provider's own
            // `503`/`529`: a caller (and the hub reading its error) must
            // not take a hub restart for an overloaded provider.
            Fault::HubAway | Fault::Stopping => 502,
            Fault::Unreachable | Fault::Cut => 502,
            Fault::Slow | Fault::Silent | Fault::Deadline | Fault::CallerStalled => 504,
        }
    }

    /// Whose fault it is. The words are the gateway's either way, and say so.
    pub fn origin(self) -> Origin {
        match self {
            Fault::Unreachable | Fault::Slow | Fault::Silent | Fault::Cut => Origin::Provider,
            _ => Origin::Gateway,
        }
    }

    /// What to say in [`SHOULD_RETRY_HEADER`], if anything.
    ///
    /// `Some(false)` only for a token that no later attempt can make good:
    /// none sent, one the hub never issued, or one whose thread has ended.
    /// [`Fault::TurnClosed`] says nothing: a request racing the opening of
    /// its thread's turn is good once the turn opens, so the caller's own
    /// retry must stay free to try once more.
    pub fn should_retry(self) -> Option<bool> {
        match self {
            Fault::NoToken | Fault::UnknownToken | Fault::ThreadEnded => Some(false),
            _ => None,
        }
    }

    /// A short fixed word for it.
    pub fn code(self) -> &'static str {
        match self {
            Fault::NoToken => "no_token",
            Fault::UnknownToken => "unknown_token",
            Fault::ThreadEnded => "thread_ended",
            Fault::TurnClosed => "turn_closed",
            Fault::NoSuchPath => "no_such_path",
            Fault::NotServed => "not_served",
            Fault::BadRequest => "bad_request",
            Fault::TooLarge => "too_large",
            Fault::NoSuchModel => "no_such_model",
            Fault::NoRoom => "no_room",
            Fault::OutOfReach => "out_of_reach",
            Fault::NoCredential => "no_credential",
            Fault::Again => "send_again",
            Fault::HubAway => "hub_away",
            Fault::Unreachable => "provider_unreachable",
            Fault::Slow => "provider_slow",
            Fault::Silent => "provider_silent",
            Fault::Cut => "provider_cut",
            Fault::Deadline => "deadline",
            Fault::CallerStalled => "caller_stalled",
            Fault::Stopping => "stopping",
        }
    }
}

/// A refusal ready to be answered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub fault: Fault,
    pub message: String,
    /// Seconds after which trying again may work.
    pub retry_after: Option<u64>,
    /// What to say in [`SHOULD_RETRY_HEADER`], if anything: the fault's own
    /// word ([`Fault::should_retry`]) unless this refusal says otherwise
    /// ([`Refusal::no_retry`]).
    pub should_retry: Option<bool>,
}

impl Refusal {
    pub fn new(fault: Fault, message: impl Into<String>) -> Self {
        Self {
            fault,
            message: message.into(),
            retry_after: None,
            should_retry: fault.should_retry(),
        }
    }

    /// The caller's SDK is told not to send the same request again
    /// ([`SHOULD_RETRY_HEADER`]): where its own backoff could only land it
    /// on the same refusal, and its turn is better told at once.
    pub fn no_retry(mut self) -> Self {
        self.should_retry = Some(false);
        self
    }

    pub fn after(mut self, seconds: u64) -> Self {
        self.retry_after = Some(seconds.max(1));
        self
    }

    /// The message with its origin in front, so that it stays with the text
    /// wherever a caller copies it.
    pub fn text(&self) -> String {
        match self.fault.origin() {
            Origin::Gateway => format!("pill.dev gateway: {}", self.message),
            Origin::Provider => format!("pill.dev gateway, about the provider: {}", self.message),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_token_no_retry_can_mend_says_do_not_retry() {
        let all = [
            Fault::NoToken,
            Fault::UnknownToken,
            Fault::ThreadEnded,
            Fault::TurnClosed,
            Fault::NoSuchPath,
            Fault::NotServed,
            Fault::BadRequest,
            Fault::TooLarge,
            Fault::NoSuchModel,
            Fault::NoRoom,
            Fault::OutOfReach,
            Fault::NoCredential,
            Fault::Again,
            Fault::HubAway,
            Fault::Unreachable,
            Fault::Slow,
            Fault::Silent,
            Fault::Cut,
            Fault::Deadline,
            Fault::CallerStalled,
            Fault::Stopping,
        ];
        for fault in all {
            let expected = match fault {
                Fault::NoToken | Fault::UnknownToken | Fault::ThreadEnded => Some(false),
                _ => None,
            };
            assert_eq!(fault.should_retry(), expected, "{fault:?}");
        }
        // [B50]: a closed turn is still a 401, and still free to retry.
        assert_eq!(Fault::TurnClosed.status(), 401);
        assert_eq!(Fault::TurnClosed.should_retry(), None);
    }

    /// The hub away or the gateway stopping is a `502` of the gateway's own,
    /// never read as the provider's `503`/`529`; "no room" stays a `503`.
    #[test]
    fn a_hub_away_or_stopping_is_the_gateways_502_and_no_room_stays_503() {
        for fault in [Fault::HubAway, Fault::Stopping] {
            assert_eq!(fault.status(), 502, "{fault:?}");
            assert_eq!(fault.origin(), Origin::Gateway, "{fault:?}");
            assert_eq!(fault.should_retry(), None, "{fault:?}");
            assert!(
                Refusal::new(fault, "x")
                    .text()
                    .starts_with("pill.dev gateway: "),
                "{fault:?}"
            );
        }
        assert_eq!(Fault::HubAway.code(), "hub_away");
        assert_eq!(Fault::Stopping.code(), "stopping");
        assert_eq!(
            Refusal::new(Fault::HubAway, "x").after(1).retry_after,
            Some(1)
        );
        for fault in [Fault::NoRoom, Fault::NoCredential, Fault::Again] {
            assert_eq!(fault.status(), 503, "{fault:?}");
            assert_eq!(fault.origin(), Origin::Gateway, "{fault:?}");
        }
    }
}
