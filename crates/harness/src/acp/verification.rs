//! Google asking for the person's account to be verified before Antigravity
//! serves it, as `agy_acp_server` says it on stderr while it onboards the
//! account, before any session opens:
//!
//! ```text
//! …ccpa_connection.onboard.IneligibleUserError: User is ineligible for free-tier. Reason: Your current account is not eligible for Antigravity. Verify your account to continue. …. Verification URL: https://accounts.google.com/v3/signin/continue?plt=…&continue=…
//! …credential_store.py:123] Cleared credential file at PosixPath('…')
//! ```
//!
//! It then lets its own sign-in go and asks to be signed in, answers
//! `auth_required`, or exits: read alone, that is an account signed out.
//! The stderr reader notes the refusal here ([`VerificationSlot`]) from the
//! line as it came, before its address is cut, and the run fails on it
//! instead: with the same words the streamed banner fails a turn on
//! ([`super::quota_banner`], which the hub's grant broker reads), their
//! address cut, right after [`AgentEvent::VerificationAction`] with the
//! address whole.
//!
//! The address holds a one-time sign-in token (`plt=`). It is kept in memory
//! alone, shown cut by every `Debug` here, and leaves only in that event.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use zeron_proto::{
    AgentEvent, VerificationAction, cut_link, google_verification_action_url,
    google_verification_url,
};

use super::quota_banner::strip_error_links;

/// What names the refusal in agy's stderr.
const REFUSAL: &str = "IneligibleUserError";
/// What the refusal's reason, and its address, stand after.
const REASON: &str = "Reason:";
const ADDRESS: &str = "Verification URL:";
/// agy's own word that it let its sign-in go.
const CLEARED: &str = "Cleared credential file";
/// The reason, where the refusal gives none.
const NO_REASON: &str =
    "Your current account is not eligible for Antigravity. Verify your account to continue.";
/// The most characters of a reason kept.
const REASON_MOST: usize = 400;

/// Google wants the account verified before it serves Antigravity.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct AntigravityVerificationRequired {
    /// Why, in Google's words, with no sign-in link's query in them.
    pub(crate) reason: String,
    /// The address to open, whole ([`google_verification_url`]).
    pub(crate) verification_url: String,
    /// agy let its own sign-in go: it must be signed in again.
    pub(crate) credentials_cleared: bool,
}

/// The address is shown cut of its query and fragment, always.
impl std::fmt::Debug for AntigravityVerificationRequired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Self {
            reason,
            verification_url,
            credentials_cleared,
        } = self;
        f.debug_struct("AntigravityVerificationRequired")
            .field("reason", reason)
            .field("verification_url", &cut_link(verification_url))
            .field("credentials_cleared", credentials_cleared)
            .finish()
    }
}

impl AntigravityVerificationRequired {
    /// The turn's error: the verification banner's own two lines (what
    /// [`super::quota_banner::is_validation_banner`] and the hub's broker
    /// read), then the reason, then `detail` (the agent's stderr) where there
    /// is any. No link in it has a query.
    pub(crate) fn error(&self, detail: Option<&str>) -> String {
        let mut said = format!(
            "Verify your account to continue.\n\nVerify your account: {}\n\nReason: {}",
            cut_link(&self.verification_url),
            self.reason
        );
        if let Some(detail) = detail.map(str::trim).filter(|detail| !detail.is_empty()) {
            said.push_str("\n\n");
            said.push_str(&strip_error_links(detail));
        }
        said
    }

    /// What the host is told, right before the errored `Done`: nothing where
    /// the address is none to offer ([`google_verification_action_url`]).
    /// The turn fails as Google's refusal all the same ([`Self::error`]).
    pub(crate) fn event(self) -> Option<AgentEvent> {
        let Self {
            reason,
            verification_url,
            credentials_cleared,
        } = self;
        if google_verification_action_url(&verification_url).is_none() {
            tracing::warn!(
                target: "zeron_harness::acp",
                "Google wants the account verified at an address that is none to offer: only its refusal is said"
            );
            return None;
        }
        Some(AgentEvent::VerificationAction(VerificationAction {
            harness: "antigravity".into(),
            reason,
            verification_url,
            credentials_cleared,
        }))
    }
}

/// The refusal one of agy's stderr lines says, its address whole. None for
/// any other line, and for one whose address is not Google's.
pub(crate) fn parse_ineligible_user_error(line: &str) -> Option<AntigravityVerificationRequired> {
    let said = &line[line.find(REFUSAL)? + REFUSAL.len()..];
    let (before, address) = said.split_once(ADDRESS)?;
    let verification_url = verification_link(address)?;
    let reason = before.split_once(REASON).map_or("", |(_, reason)| reason);
    // A sentence and the template's own full stop: `account.. Verification`.
    let mut reason = strip_error_links(reason)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    while reason.contains("..") {
        reason = reason.replace("..", ".");
    }
    let reason = match reason.trim() {
        "" => NO_REASON.to_owned(),
        reason => reason.chars().take(REASON_MOST).collect(),
    };
    Some(AntigravityVerificationRequired {
        reason,
        verification_url,
        credentials_cleared: false,
    })
}

/// The address `text` opens with, up to the first space, quote or angle
/// bracket and without the punctuation of the sentence it ends, when it is
/// one a person may be sent to ([`google_verification_url`]).
pub(crate) fn verification_link(text: &str) -> Option<String> {
    let text = address_in(text);
    let end = text
        .find(super::quota_banner::url_ends)
        .unwrap_or(text.len());
    let link = text[..end].trim_end_matches(['.', ',', ')', ']', ';']);
    google_verification_url(link).map(str::to_owned)
}

/// `text` from the address it opens with on, past the space, quote or
/// bracket before it.
pub(crate) fn address_in(text: &str) -> &str {
    text.trim_start()
        .trim_start_matches(['"', '\'', '<', '(', '['])
}

/// The refusal a child's stderr said, and whether it let its sign-in go,
/// whichever came first.
#[derive(Default)]
struct Said {
    required: Option<AntigravityVerificationRequired>,
    cleared: bool,
}

impl Said {
    fn read(&self) -> Option<AntigravityVerificationRequired> {
        let mut required = self.required.clone()?;
        required.credentials_cleared |= self.cleared;
        Some(required)
    }
}

/// Where the stderr reader notes the refusal for the run: apart from the
/// rolling tail, whose lines have their links cut, and in memory alone.
#[derive(Clone, Default)]
pub(crate) struct VerificationSlot(Arc<(Mutex<Said>, tokio::sync::Notify)>);

impl VerificationSlot {
    fn said(&self) -> std::sync::MutexGuard<'_, Said> {
        self.0.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Reads one of agy's stderr lines as it came, its links whole.
    pub(crate) fn read_line(&self, line: &str) {
        let required = parse_ineligible_user_error(line);
        let cleared = line.contains(CLEARED);
        if required.is_none() && !cleared {
            return;
        }
        {
            let mut said = self.said();
            said.cleared |= cleared;
            if required.is_some() {
                said.required = required;
            }
        }
        self.0.1.notify_waiters();
    }

    /// The refusal noted, if any.
    pub(crate) fn get(&self) -> Option<AntigravityVerificationRequired> {
        self.said().read()
    }

    /// The refusal noted, waited for up to `within` as the reader catches up
    /// (agy asks to be signed in on stdout, read apart from its stderr):
    /// until it is in, with agy's word that its sign-in is gone.
    pub(crate) async fn wait(&self, within: Duration) -> Option<AntigravityVerificationRequired> {
        let deadline = tokio::time::Instant::now() + within;
        loop {
            // Armed before the look, so a line between the two is heard.
            let noted = self.0.1.notified();
            tokio::pin!(noted);
            noted.as_mut().enable();
            let now = self.get();
            if now
                .as_ref()
                .is_some_and(|required| required.credentials_cleared)
            {
                return now;
            }
            if tokio::time::timeout_at(deadline, noted).await.is_err() {
                return self.get();
            }
        }
    }

    /// A turn was served since: the refusal is no reason to fail a later one.
    pub(crate) fn clear(&self) {
        *self.said() = Said::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp::quota_banner::is_validation_banner;

    pub(crate) const LIVE: &str = "E1228 01:02:03.000000 1 onboard.py:77] google3.ccpa_connection.onboard.IneligibleUserError: User is ineligible for free-tier. Reason: Your current account is not eligible for Antigravity. Verify your account to continue. Alternatively, try signing in with another personal Google account.. Verification URL: https://accounts.google.com/v3/signin/continue?plt=SECRET&continue=https://developers.google.com/SECRET";
    const CUT: &str = "https://accounts.google.com/v3/signin/continue";

    fn leaks(text: &str) -> bool {
        text.contains("SECRET") || text.contains("plt=")
    }

    #[test]
    fn the_live_refusal_is_read_whole_and_said_cut() {
        let required = parse_ineligible_user_error(LIVE).expect("the refusal");
        assert_eq!(
            required.reason,
            "Your current account is not eligible for Antigravity. Verify your account to continue. Alternatively, try signing in with another personal Google account."
        );
        assert_eq!(
            required.verification_url,
            LIVE.split("Verification URL: ").nth(1).unwrap()
        );
        assert!(!required.credentials_cleared);
        assert!(!leaks(&format!("{required:?} {required:#?}")));
        let error = required.error(Some(LIVE));
        assert!(!leaks(&error), "{error}");
        assert!(is_validation_banner(&error), "{error}");
        assert!(error.starts_with(&format!(
            "Verify your account to continue.\n\nVerify your account: {CUT}\n\nReason: Your current account is not eligible"
        )));
        let Some(AgentEvent::VerificationAction(action)) = required.event() else {
            panic!("the event")
        };
        assert_eq!(action.harness, "antigravity");
        assert!(action.verification_url.contains("plt=SECRET"));
    }

    #[test]
    fn an_address_keeps_no_punctuation_and_must_be_googles() {
        let of = |address: &str| {
            parse_ineligible_user_error(&format!(
                "IneligibleUserError: no. Verification URL: {address}"
            ))
            .map(|r| r.verification_url)
        };
        for (said, read) in [
            (
                "https://accounts.google.com/x?plt=a.",
                "https://accounts.google.com/x?plt=a",
            ),
            (
                "'https://accounts.google.com/x?plt=a',",
                "https://accounts.google.com/x?plt=a",
            ),
            (
                "(https://accounts.google.com/x?plt=a).",
                "https://accounts.google.com/x?plt=a",
            ),
            (
                "[https://accounts.google.com/x?plt=a] more",
                "https://accounts.google.com/x?plt=a",
            ),
            (
                "\"https://accounts.google.com/x?plt=a\"",
                "https://accounts.google.com/x?plt=a",
            ),
        ] {
            assert_eq!(of(said).as_deref(), Some(read), "{said}");
        }
        for bad in [
            "",
            "http://accounts.google.com/x",
            "https://myaccount.google.com/x",
            "https://sites.google.com/view/phish?next=https://accounts.google.com/",
            "https://evilgoogle.com/x",
            "https://google.com.evil.com/x",
            "https://me@accounts.google.com/x",
            "javascript:alert(1)",
        ] {
            assert_eq!(of(bad), None, "{bad}");
        }
        assert_eq!(
            parse_ineligible_user_error("Verification URL: https://accounts.google.com/x"),
            None
        );
        assert_eq!(
            parse_ineligible_user_error("IneligibleUserError: no address"),
            None
        );
    }

    /// Refused at an address of Google's that is none to offer, the account
    /// is to be verified all the same: the turn's error says so, to the hub
    /// and to the screen, and no address goes with it.
    #[test]
    fn a_refusal_at_another_page_of_googles_stands_with_no_address_to_offer() {
        for link in [
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&plt=SECRET",
            "https://accounts.google.com/v3/signin/identifier?plt=SECRET",
            "https://accounts.google.com/signin/continue?plt=SECRET&continue=https://developers.google.com/x",
            "https://accounts.google.com/ServiceLogin?continue=https://sites.google.com/SECRET",
            "https://accounts.google.com/v3/signin/continue",
            "https://accounts.google.com/v3/signin/continue?plt=&continue=https://developers.google.com/SECRET",
            "https://accounts.google.com/v3/signin/continue?plt=SECRET&continue=https://accounts.google.com/o/oauth2/v2/auth",
            "https://accounts.google.com/v3/signin/continue?plt=SECRET&continue=https://sites.google.com/x",
        ] {
            let required = parse_ineligible_user_error(&format!(
                "IneligibleUserError: no. Reason: Not eligible. Verification URL: {link}"
            ))
            .expect(link);
            let error = required.error(None);
            assert!(is_validation_banner(&error), "{error}");
            assert!(!leaks(&error), "{error}");
            assert_eq!(required.event(), None, "{link}");
        }
    }

    #[test]
    fn a_reason_is_plain_bounded_and_never_empty() {
        let of = |reason: &str| {
            parse_ineligible_user_error(&format!(
                "IneligibleUserError: x.{reason} Verification URL: https://accounts.google.com/x"
            ))
            .unwrap()
            .reason
        };
        assert_eq!(of(""), NO_REASON);
        assert_eq!(of(" Reason: "), NO_REASON);
        assert_eq!(
            of(" Reason: See  https://accounts.google.com/y?plt=SECRET now..."),
            "See https://accounts.google.com/y now."
        );
        assert_eq!(
            of(&format!(" Reason: {}", "é".repeat(900))).chars().count(),
            REASON_MOST
        );
    }

    #[test]
    fn a_link_under_another_google_host_is_no_one_s_to_open_and_cut_in_the_error_too() {
        let line = LIVE.replace("accounts.google.com", "myaccount.google.com");
        assert_eq!(parse_ineligible_user_error(&line), None);
        let error = parse_ineligible_user_error(LIVE)
            .unwrap()
            .error(Some(&line));
        assert!(!leaks(&error), "{error}");
    }

    #[tokio::test(start_paused = true)]
    async fn the_slot_joins_both_lines_in_either_order_and_waits_for_a_late_reader() {
        const GONE: &str =
            "I1228 credential_store.py:123] Cleared credential file at PosixPath('/x')";
        for lines in [[LIVE, GONE], [GONE, LIVE]] {
            let slot = VerificationSlot::default();
            lines.iter().for_each(|line| slot.read_line(line));
            assert!(slot.get().unwrap().credentials_cleared);
        }
        // Its sign-in gone says nothing by itself.
        let slot = VerificationSlot::default();
        slot.read_line(GONE);
        assert_eq!(slot.wait(Duration::from_millis(50)).await, None);

        let slot = VerificationSlot::default();
        let late = slot.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            late.read_line(LIVE);
            late.read_line(GONE);
        });
        assert!(
            slot.wait(Duration::from_millis(250))
                .await
                .unwrap()
                .credentials_cleared
        );
        slot.clear();
        assert_eq!(slot.get(), None);
        slot.read_line(LIVE);
        assert!(
            !slot
                .wait(Duration::from_millis(50))
                .await
                .unwrap()
                .credentials_cleared
        );
    }
}
