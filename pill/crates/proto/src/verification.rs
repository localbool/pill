//! A provider that asks a thread's person to verify their account before it
//! serves them (Antigravity's `Verify your account to continue.`), said
//! apart from the turn's error: the address to open carries a one-time
//! sign-in token.
//!
//! The node says it once ([`VerificationRequiredFrame`]), only of a turn on
//! an account of the person's own, never of one leased. The hub keeps it in
//! memory alone, for [`VERIFICATION_TTL_MS`], and tells only the
//! workspace's owner, on the screens that have the thread open
//! ([`VerificationRequired`]), then that it is over
//! ([`VerificationCleared`]). Every `Debug` here shows the address cut, and
//! nothing writes it anywhere.

use serde::{Deserialize, Serialize};

use crate::{Millis, ThreadId};

/// The feature that says a hub reads [`crate::wire::NodeFrame::VerificationRequired`].
/// A node never says one to a hub without it.
pub const VERIFICATION_REQUIRED_FEATURE: &str = "verification_required";

/// How long a verification's address is kept and offered.
pub const VERIFICATION_TTL_MS: Millis = 15 * 60_000;

/// The longest verification address taken.
pub const MOST_VERIFICATION_URL: usize = 4096;

/// The longest reason passed on, in characters.
pub const MOST_VERIFICATION_REASON: usize = 400;

/// A thread's turn fails on an account its person must verify, from the node
/// that runs it.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct VerificationRequiredFrame {
    pub thread: ThreadId,
    /// The harness, by its id (`antigravity`).
    pub harness: String,
    /// Why, in the provider's words.
    #[serde(default)]
    pub reason: String,
    /// The address to open, whole: its query holds a one-time token.
    pub verification_url: String,
    /// The harness let its own sign-in go: it must be signed in again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub credentials_cleared: bool,
}

/// [`VerificationRequiredFrame`] to a screen of the workspace's owner that has
/// the thread open: sent as it comes, and again to one that opens the thread
/// while it stands.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct VerificationRequired {
    pub thread: ThreadId,
    pub harness: String,
    #[serde(default)]
    pub reason: String,
    pub verification_url: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub credentials_cleared: bool,
    /// Offered no longer from here on.
    pub expires_at: Millis,
}

/// A thread's verification stands no longer: a turn of it completed, or
/// Antigravity was signed in again.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct VerificationCleared {
    pub thread: ThreadId,
}

impl std::fmt::Debug for VerificationRequiredFrame {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Self { thread, harness, reason, verification_url, credentials_cleared } = self;
        f.debug_struct("VerificationRequiredFrame")
            .field("thread", thread)
            .field("harness", harness)
            .field("reason", reason)
            .field("verification_url", &cut_link(verification_url))
            .field("credentials_cleared", credentials_cleared)
            .finish()
    }
}

impl std::fmt::Debug for VerificationRequired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Self { thread, harness, reason, verification_url, credentials_cleared, expires_at } = self;
        f.debug_struct("VerificationRequired")
            .field("thread", thread)
            .field("harness", harness)
            .field("reason", reason)
            .field("verification_url", &cut_link(verification_url))
            .field("credentials_cleared", credentials_cleared)
            .field("expires_at", expires_at)
            .finish()
    }
}

/// `link` without its query (`?…`) and fragment (`#…`).
pub fn cut_link(link: &str) -> &str {
    link.find(['?', '#']).map_or(link, |at| &link[..at])
}

/// The one host a person is sent to: Google's sign-in. No other of Google's
/// is taken: `sites.google.com` and its like serve anyone's pages, and
/// `www.google.com/url` sends on to any address.
pub const VERIFICATION_HOST: &str = "accounts.google.com";

/// `link`, when it is an address of Google's a person may be sent to:
/// `https`, no name or password in it, no port but 443, its host
/// [`VERIFICATION_HOST`] itself, and at most [`MOST_VERIFICATION_URL`] bytes of
/// visible ASCII with no backslash (a slash to a browser). The rule the
/// harness holds it to (`zeron_proto::google_verification_url`), held again
/// here: neither side takes the other's word.
pub fn google_verification_url(link: &str) -> Option<&str> {
    let link = link.trim();
    if link.len() > MOST_VERIFICATION_URL || !is_plain(link.as_bytes()) {
        return None;
    }
    https_host(link)?.eq_ignore_ascii_case(VERIFICATION_HOST).then_some(link)
}

/// The one path a person is sent to: where Google goes on with the check it
/// asked for, in every refusal of its seen. Others of the host's do more:
/// `/o/oauth2/…` asks for a grant to anyone's app, `/ServiceLogin` and its
/// like send whoever is signed in on to another address, `/Logout` signs out.
pub const VERIFICATION_PATH: &str = "/v3/signin/continue";

/// Where Google may send a person on once they are verified (the address's
/// `continue=`, and the `followup=` it reads beside it): its own pages, none
/// that anyone may write (`gemini.google.com` serves shared chats) or that
/// send on. Never [`VERIFICATION_HOST`] itself, whose other paths do.
const FINISH_HOSTS: [&str; 5] = [
    "developers.google.com",
    "cloud.google.com",
    "codeassist.google.com",
    "antigravity.google.com",
    "antigravity.google",
];

/// `link`, when it is one a person may be offered to open: an address of
/// [`google_verification_url`]'s at [`VERIFICATION_PATH`] itself as it is
/// written, with Google's one-time token in it (`plt=`), that sends on only
/// to [`FINISH_HOSTS`]. Whoever says an address, a model told what to say
/// among them, chooses all of it: the button that opens it is Pill's.
///
/// Whether an error is Google's refusal at all is never asked here but of
/// [`google_verification_url`]: one at an address that changed is a refusal
/// still, with none to offer. The harness's own rule
/// (`zeron_proto::google_verification_action_url`), held again here.
pub fn google_verification_action_url(link: &str) -> Option<&str> {
    let link = google_verification_url(link)?;
    let page = link.split('#').next()?;
    let (page, query) = page.split_once('?')?;
    let path = &page["https://".len()..];
    if path[path.find('/')?..] != *VERIFICATION_PATH {
        return None;
    }
    // `;` parts parameters to some that read them and to others is a value's
    // own (`…=https://ours;@theirs/`): written so, none is known to say what
    // it seems to.
    if query.contains(';') {
        return None;
    }
    let mut token = false;
    for said in query.split('&') {
        let (name, value) = said.split_once('=').unwrap_or((said, ""));
        let name = percent_decoded(name)?;
        if name == "plt" {
            if value.is_empty() {
                return None;
            }
            token = true;
        } else if name.eq_ignore_ascii_case("continue") || name.eq_ignore_ascii_case("followup") {
            let to = percent_decoded(value)?;
            let host = https_host(&to)?;
            if !FINISH_HOSTS.iter().any(|own| host.eq_ignore_ascii_case(own)) {
                return None;
            }
        }
    }
    token.then_some(link)
}

/// The host an `https` address names: all that stands before its path, a
/// port of 443 aside, so a name before the host (`@`) or another port is no
/// host anyone knows.
fn https_host(link: &str) -> Option<&str> {
    let scheme = link.get(.."https://".len())?;
    if !scheme.eq_ignore_ascii_case("https://") {
        return None;
    }
    let rest = &link[scheme.len()..];
    let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    Some(authority.strip_suffix(":443").unwrap_or(authority))
}

/// Whether a browser reads `bytes` as they are written: visible ASCII, no
/// backslash (a slash to one).
fn is_plain(bytes: &[u8]) -> bool {
    bytes.iter().all(|b| b.is_ascii_graphic() && *b != b'\\')
}

/// `text` with its `%xx` read, once. None where one is broken, or what it
/// says is not [`is_plain`].
fn percent_decoded(text: &str) -> Option<String> {
    let mut bytes = text.bytes();
    let mut out = Vec::with_capacity(text.len());
    while let Some(byte) = bytes.next() {
        out.push(if byte == b'%' {
            let mut digit = || char::from(bytes.next()?).to_digit(16);
            u8::try_from(digit()? * 16 + digit()?).ok()?
        } else {
            byte
        });
    }
    if !is_plain(&out) {
        return None;
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client::FeedFrame;
    use crate::wire::{NodeFrame, WIRE_FEATURES};

    const LINK: &str = "https://accounts.google.com/v3/signin/continue?plt=SECRET&continue=x#SECRET";

    fn thread() -> ThreadId {
        ThreadId::parse("thr_01JD0000000000000000000002").unwrap()
    }

    #[test]
    fn only_googles_own_https_addresses_pass() {
        for good in ["https://accounts.google.com/x?plt=a", "https://accounts.google.com", "HTTPS://Accounts.Google.COM:443/x", " https://accounts.google.com/v#a "] {
            assert_eq!(google_verification_url(good), Some(good.trim()), "{good}");
        }
        for bad in [
            "http://accounts.google.com/x",
            "https://google.com",
            "https://myaccount.google.com/v",
            "https://sites.google.com/view/phish?next=https://accounts.google.com/",
            "https://www.google.com/url?q=https://evil.example/&r=https://accounts.google.com/",
            "https://x.accounts.google.com/x",
            "https://evilgoogle.com/x",
            "https://google.com.evil.com/x",
            "https://accounts.google.com@evil.com/x",
            "https://user:pw@accounts.google.com/x",
            "https://accounts.google.com:8443/x",
            "https://evil.com\\@accounts.google.com/x",
            "https://evil.com\\.google.com/x",
            "https://evil.com?.google.com",
            "https://evil.com#.google.com",
            "https://.google.com/x",
            "https://accounts.google.com./x",
            "https://accounts.google.com/a b",
            "https:///accounts.google.com/x",
            "javascript:alert(1)",
            "",
        ] {
            assert_eq!(google_verification_url(bad), None, "{bad}");
        }
        let long = |n: usize| format!("https://accounts.google.com/{}", "a".repeat(n - "https://accounts.google.com/".len()));
        assert!(google_verification_url(&long(MOST_VERIFICATION_URL)).is_some() && google_verification_url(&long(MOST_VERIFICATION_URL + 1)).is_none());
    }

    /// What the live refusal was seen to ask for, and how else it may be
    /// written.
    #[test]
    fn a_verification_is_offered_at_googles_own_page_for_it_alone() {
        const PAGE: &str = "https://accounts.google.com/v3/signin/continue";
        for good in [
            "?plt=AKeyQ&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser",
            "?plt=AKeyQ",
            "?authuser&plt=AKeyQ#a;b",
            "?continue=https%3A%2F%2Fcloud.google.com%2Fx%3Fa%3Db&plt=AKeyQ",
            "?plt=a&continue=HTTPS://Cloud.Google.com:443",
            "?plt=a&followup=https://developers.google.com/x",
            "?plt=a&continue=https://developers.google.com/x&followup=https%3A%2F%2Fcloud.google.com%2Fx",
            "?plt=a&FollowUp=https://antigravity.google/x&followup=https://codeassist.google.com/x",
            // Another name, whatever it says.
            "?plt=a&xfollowup=https://sites.google.com/view/x",
            "?plt=a&continue=https://codeassist.google.com/x",
            "?plt=a&continue=https://antigravity.google.com?x",
            "?plt=a&continue=https://antigravity.google/x",
        ] {
            let link = format!("{PAGE}{good}");
            assert_eq!(google_verification_action_url(&link), Some(link.as_str()), "{link}");
        }
        let shouted = " HTTPS://Accounts.Google.com:443/v3/signin/continue?plt=a ";
        assert_eq!(google_verification_action_url(shouted), Some(shouted.trim()));

        // Google's own host each time, and a refusal of its still
        // (`google_verification_url`): only none to offer.
        for bad in [
            "",
            "/",
            "/o/oauth2/v2/auth?client_id=x&redirect_uri=https://evil.example/cb&plt=x",
            "/o/oauth2/auth?plt=x",
            "/signin/oauth/consent?plt=x",
            "/signin/continue?plt=x&continue=https://developers.google.com/x",
            "/v3/signin/identifier?plt=x&continue=https://developers.google.com/x",
            "/ServiceLogin?plt=x&continue=https://sites.google.com/view/phish",
            "/AccountChooser?plt=x&continue=https://developers.google.com/x",
            "/CheckCookie?plt=x&continue=https://developers.google.com/x",
            "/Logout",
            "/Logout?plt=x",
            "/V3/signin/continue?plt=x",
            "/v2/signin/continue?plt=x",
            "//v3/signin/continue?plt=x",
            "/v3//signin/continue?plt=x",
            "/v3/signin/continue/?plt=x",
            "/v3/signin/continue/x?plt=x",
            "/v3/signin/continue;x?plt=x",
            "/v3/signin/continue/../../../o/oauth2/v2/auth?plt=x",
            "/v3/signin/./continue?plt=x",
            "/o/%2e%2e/v3/signin/continue?plt=x",
            "/v3/signin%2fcontinue?plt=x",
            "/v3/signin/%63ontinue?plt=x",
            "/v3/signin/continue",
            "/v3/signin/continue?",
            "/v3/signin/continue#?plt=x",
            "/v3/signin/continue?plt",
            "/v3/signin/continue?plt=",
            "/v3/signin/continue?plt=&continue=https://developers.google.com/x",
            "/v3/signin/continue?plt=x&plt=",
            "/v3/signin/continue?plt=x;",
            "/v3/signin/continue?plt=x;continue=https://developers.google.com/x",
            "/v3/signin/continue?plt=x&continue=https://developers.google.com/x;y",
            "/v3/signin/continue?xplt=x",
            "/v3/signin/continue?x=plt=x",
            "/v3/signin/continue?continue=https://developers.google.com/x",
        ] {
            let link = format!("https://accounts.google.com{bad}");
            assert_eq!(google_verification_action_url(&link), None, "{link}");
            assert!(google_verification_url(&link).is_some(), "{link}");
        }
        for to in [
            "",
            "x",
            "/o/oauth2/v2/auth",
            "//developers.google.com/x",
            "http://developers.google.com/x",
            "javascript:alert(1)",
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x",
            "https%3A%2F%2Faccounts.google.com%2Fo%2Foauth2%2Fv2%2Fauth",
            "https://sites.google.com/view/phish",
            "https://gemini.google.com/share/x",
            "https%3a%2f%2fsites.google.com%2fview%2fphish",
            "https://script.google.com/macros/s/x/exec",
            "https://docs.google.com/forms/x",
            "https://www.google.com/url?q=https://evil.example/",
            "https://google.com/x",
            "https://evil.example/",
            "https://developers.google.com.evil.example/",
            "https://x.developers.google.com/",
            "https://developers.google.com@evil.example/",
            "https://me@developers.google.com/",
            "https://developers.google.com:8443/",
            "https://evil.example%5C@developers.google.com/",
            // Ours up to the `;`, and a name before another's host after it.
            "https://developers.google.com;@evil.example/x",
            "https://developers.google.com;@sites.google.com/view/phish",
            "https://developers.google.com;@gemini.google.com/share/x",
            "https://developers.google.com:443;@accounts.google.com/o/oauth2/v2/auth",
            "https://developers.google.com;.evil.example/x",
            "https://developers.google.com%3B@evil.example/x",
            "https://developers.google.com%00.evil.example/",
            "https://developers.google.com/%0d%0ax",
            "https://developers.google.com/%C3%A9",
            "https://developers.google.com/%zz",
            "https://developers.google.com/%2",
            "https%253A%252F%252Fdevelopers.google.com%252F",
        ] {
            for said in [
                format!("plt=x&continue={to}"),
                format!("continue={to}&plt=x"),
                // The first is one it may send on to; Google may read the last.
                format!("plt=x&continue=https://developers.google.com/&continue={to}"),
                format!("plt=x;continue={to}"),
                format!("plt=x&%63ontinue={to}"),
                format!("plt=x&Continue={to}"),
                format!("plt=x&followup={to}"),
                format!("followup={to}&plt=x"),
                format!("plt=x&continue=https://developers.google.com/&followup={to}"),
                format!("plt=x&followup={to}&continue=https://developers.google.com/"),
                format!("plt=x&followup=https://developers.google.com/&followup={to}"),
                format!("plt=x;followup={to}"),
                format!("plt=x&%66ollowup={to}"),
                format!("plt=x&FollowUp={to}"),
            ] {
                let link = format!("{PAGE}?{said}");
                assert_eq!(google_verification_action_url(&link), None, "{link}");
                assert!(google_verification_url(&link).is_some(), "{link}");
            }
        }
        // Not Google's at all.
        for bad in ["http://accounts.google.com", "https://me@accounts.google.com", "https://accounts.google.com:8443", "https://accounts.google.com.evil.example", "https://sites.google.com"] {
            assert_eq!(google_verification_action_url(&format!("{bad}{VERIFICATION_PATH}?plt=x")), None, "{bad}");
        }
        let long = format!("{PAGE}?plt={}", "a".repeat(MOST_VERIFICATION_URL));
        assert_eq!(google_verification_action_url(&long), None);
    }

    #[test]
    fn the_frames_cross_whole_and_never_show_the_token() {
        let said = VerificationRequiredFrame { thread: thread(), harness: "antigravity".into(), reason: "why".into(), verification_url: LINK.into(), credentials_cleared: true };
        let shown = VerificationRequired { thread: thread(), harness: "antigravity".into(), reason: "why".into(), verification_url: LINK.into(), credentials_cleared: false, expires_at: 9 };
        let node = NodeFrame::VerificationRequired(said.clone());
        let feed = FeedFrame::VerificationRequired(shown.clone());
        for debug in [format!("{said:?}"), format!("{shown:#?}"), format!("{node:?}"), format!("{feed:#?}")] {
            assert!(!debug.contains("SECRET") && !debug.contains("plt="), "{debug}");
            assert!(debug.contains("https://accounts.google.com/v3/signin/continue"), "{debug}");
        }
        let text = serde_json::to_string(&node).unwrap();
        assert!(text.starts_with(r#"{"frame":"verification_required","thread":"thr_"#), "{text}");
        assert_eq!(serde_json::from_str::<NodeFrame>(&text).unwrap(), node);
        let text = serde_json::to_string(&feed).unwrap();
        assert!(text.starts_with(r#"{"t":"verification_required""#) && !text.contains("credentials_cleared"), "{text}");
        assert_eq!(serde_json::from_str::<FeedFrame>(&text).unwrap(), feed);
        let over = FeedFrame::VerificationCleared(VerificationCleared { thread: thread() });
        assert_eq!(serde_json::to_string(&over).unwrap(), format!(r#"{{"t":"verification_cleared","thread":"{}"}}"#, thread()));
        assert!(WIRE_FEATURES.contains(&VERIFICATION_REQUIRED_FEATURE));
    }
}
