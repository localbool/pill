//! Antigravity's usage-limit banner, caught before it reaches the transcript.
//!
//! `agy_acp_server` does not answer quota exhaustion with an ACP error: it
//! streams
//!
//! ```text
//! Usage Limit Reached
//!
//! You have reached your current quota for this period. Your limit will reset in 51 minutes, 9 seconds.
//! ```
//!
//! as an ordinary `agent_message_chunk` and settles `session/prompt` with
//! `stopReason: "end_turn"`. Read as-is that is a finished assistant reply:
//! the transcript shows the banner as the agent's answer, the turn reads
//! `Completed`, and nothing reports the exhausted grant.
//!
//! [`QuotaBannerGate`] sits between the session's mapped events and the
//! consumer. Per assistant text segment (reset on tool calls, tool results,
//! any other non-text event and every new turn) it holds back text only while
//! it can still become the banner: its first non-empty line must equal
//! `Usage Limit Reached` and a later non-empty line must start with `You have
//! reached your current quota` (both case-insensitive; the same anchored test
//! as pill-router's `is_harness_quota_banner`). The moment the held prefix
//! cannot match, it is released as one `TextDelta`, so ordinary prose waits
//! at most for the few characters that rule it out — and prose that merely
//! mentions the banner mid-paragraph is never held at all.
//!
//! The same gate catches Antigravity's account-verification banner, which
//! `agy_acp_server` streams the same way (as an `agent_message_chunk`, then
//! `end_turn`) when Google wants the leased account verified:
//!
//! ```text
//! Verify your account to continue.
//!
//! Verify your account: https://accounts.google.com/v3/signin/continue?plt=…&continue=…
//! ```
//!
//! Its first non-empty line must equal `Verify your account to continue.`
//! and the next non-empty line must start with `Verify your account:` and
//! the link a person may be offered to open, whole
//! ([`zeron_proto::google_verification_action_url`]). The model writes these
//! words, and may have been told to: any other address, Google's own or not,
//! makes them the prose they are, never a failed turn. So the link line is
//! held while it can still be one, until its link ends or the segment does
//! ([`asks_to_verify`]). Its link
//! holds a one-time sign-in token (`plt=`), so what the gate keeps of it —
//! the turn's error, the hub's and the broker's reason — never holds a
//! link's query or fragment ([`strip_url_queries`]), and that is never
//! emitted as text: a banner let go of once the turn is settled
//! ([`QuotaBannerGate::flush_release`]) goes out cut of it.
//!
//! The same link can reach the transcript other ways: quoted mid-line or
//! split across chunks after earlier output (no anchored banner), in an
//! error, or in a subagent's events. For Antigravity every text the gate
//! passes has the query and fragment of any `accounts.google.com` link cut
//! ([`GoogleLinkScrub`], streaming: a chunk ending on what could still open
//! such a link holds those few bytes back). Everything else is cut at one
//! place, the run's event stream ([`redact_stream_google_accounts`]): every
//! error, `Done` error and subagent event, whoever sent it (the gate, an RPC
//! or restore error, a subagent's transcript tail), and every text once
//! more, chunk by chunk. Antigravity's stderr is cut line by line as it is
//! read ([`strip_google_accounts_queries`]), so neither the log nor a crash
//! message holds it either. Links to anywhere else pass as they are.
//!
//! The cut covers the whole host, not only its sign-in paths: Google's
//! verification and sign-in links (`/v3/signin/…`, `/signin/…`,
//! `/ServiceLogin`, `/AccountChooser`, `/InteractiveLogin`, OAuth consent
//! under `/o/oauth2/…`) all live on it under paths that change, and any of
//! them can carry the one-time token. Pill's own sign-in flows read the
//! agent's sign-in link from their own process, never through a run's
//! stream or stderr tail, so nothing that must open a link loses its query.
//!
//! Mid-turn, after partial output, agy appends the quota banner straight onto
//! the reply's text with no newline before it (`…run the tests.Usage Limit
//! Reached\n\nYou have reached your current quota for this period. …`),
//! then settles `end_turn`. Such a glued banner — its title right after
//! a character that is neither whitespace nor a quote or code mark, or right
//! after a newline inside a chunk, whether in the same chunk or the next —
//! is held as a suspect instead of let through ([`glued_banner_at`]), and so
//! is a glued start of the title a chunk ends on (`…tests.Usage Lim`), until
//! the next chunk decides it. It becomes the banner only if the turn ends on
//! it ([`QuotaBannerGate::flush`]): nothing but its own two anchored lines
//! (and the reset sentence trailing in later chunks, on the body's line or
//! its own) followed it, other than updates to tool calls already seen this
//! turn (agy closing the ones it gave up on, a new call arriving failed in
//! its own frame among them: [`QuotaBannerGate::pass_frame`]), the live
//! plan chip, or a background subagent's traffic. Text that goes on past it, a tool call new to the turn, or any
//! other event, releases it as the prose it was (the text after it read
//! afresh), so a reply that quotes the banner and carries on is never
//! failed. A turn closed without its banner being read releases it too: a
//! stop or interrupt ([`QuotaBannerGate::flush_stopped`]), a preempted
//! prompt closed past its deadline
//! ([`QuotaBannerGate::flush_release_catching_mcp_init`]), or one whose Done
//! is already settled ([`QuotaBannerGate::flush_release`]).
//!
//! The same gate catches Google's Terms of Service ban notice, which agy
//! streams the same way (as an `agent_message_chunk`, then `end_turn`) on
//! every turn of an account Google disabled:
//!
//! ```text
//! This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.
//!
//! Submit Appeal: https://antigravity.google.com/appeal
//! ```
//!
//! It is read by whole lines ([`tos_verdict`]): its first non-empty line is
//! the first sentence (the second after it or not), and every other one is
//! the second sentence or the appeal link line, whitespace and case aside;
//! any other words anywhere make it prose. Once its appeal link line is in,
//! it is held as the suspect, as a glued quota banner is: a banner only if
//! the turn ends on it, while anything new after it (text that is not its
//! own lines, thinking, a tool call new to the turn) is the agent going on
//! and lets it out as prose, since a banned account can do nothing more. A
//! reply that is its first line alone, the turn ending on it, is the notice
//! too ([`QuotaBannerGate::flush`]), unless Pill's own `session/cancel` (a
//! steer's preempt) ended the turn. It is read only where a text segment
//! starts (the turn's start, or after a tool call or other non-text event):
//! after the agent's own words in the same segment, even on a line of its
//! own, it is released as prose, and caught on the next turn, which a
//! banned account opens on it. Caught, the turn fails on it (never an
//! answer in the transcript), the process holding the banned token is
//! retired, and the hub reads it as Google turning the account away.
//!
//! agy's words for its own harness process lost
//! ([`zeron_proto::bare_harness_loss`]: its connection gone for good, or the
//! process dead under the prompt), that process's stderr below them, are held
//! and caught the same way as an MCP server's failed start
//! ([`super::mcp_init_gate`]): never the reply, they are no sign the agent
//! took the prompt, so they confirm none of the steers it carried. agy closes
//! the tool calls it gave up on after them, so they are held across those as
//! a suspect is.
//!
//! The gate also carries the run's [`CancelEchoGate`]: Antigravity's echo of
//! Pill's own `session/cancel` is dropped first (armed by
//! [`QuotaBannerGate::cancel_sent`]), so the banner logic, the transcript and
//! the turn's last text never see it.

use super::cancel_echo::CancelEchoGate;
use super::verification::{AntigravityVerificationRequired, address_in, verification_link};
use super::subagent_antigravity::SPAWN_ID_PREFIX;
use crate::HarnessError;
use futures::StreamExt;
use futures::stream::BoxStream;
use zeron_proto::{AgentEvent, VERIFICATION_PATH, google_verification_action_url};

// The banner's anchored lines, shared with the engine's stale-replay check
// and pill-router through `zeron_proto` (one source of truth).
const TITLE: &str = zeron_proto::ANTIGRAVITY_QUOTA_BANNER_TITLE;
const BODY: &str = zeron_proto::ANTIGRAVITY_QUOTA_BANNER_BODY;
/// The verification banner's title line, lowercase.
const VERIFY_TITLE: &str = "verify your account to continue.";
/// How the verification banner's link line opens, lowercase.
const VERIFY_BODY: &str = "verify your account:";
/// How the address on the verification banner's link line may open: its
/// path follows.
const VERIFY_ORIGINS: [&str; 2] = ["https://accounts.google.com", "https://accounts.google.com:443"];
/// How the Terms of Service ban notice's first sentence opens, lowercase: a
/// failed step naming it, in a session's transcript, names the ban.
pub(crate) const TOS_TITLE: &str =
    "this service has been disabled in this account for violation of terms of service";
/// The ban notice's first sentence, lowercase.
const TOS_SENTENCE: &str =
    "this service has been disabled in this account for violation of terms of service.";
/// The ban notice's second sentence, lowercase: on the first line after the
/// first, or on its own line.
const TOS_APPEAL: &str = "please submit an appeal to continue using this product.";
/// The ban notice's link line, lowercase: a query or fragment may follow.
const TOS_LINK: &str = "submit appeal: https://antigravity.google.com/appeal";
/// The ban notice's words the hub bans an account on, lowercase (the hub's
/// `grant_broker::TOS_NOTICE`): a restore error holding them is diverted
/// ([`is_tos_restore_error`]).
const TOS_RESTORE: &str = "disabled in this account for violation of terms of service";
/// The most text held while undecided. The banners' anchored lines fit well
/// inside it (all but the verification link, [`VERIFY_HOLD_MAX`]); past it
/// an undecided segment is ordinary prose. A chunk that is the banner whole
/// is caught whatever its length.
const HOLD_MAX: usize = 512;
/// The most held while the verification banner's link still streams in
/// ([`opens_verification_link`]): the longest one taken, and the words
/// before it.
const VERIFY_HOLD_MAX: usize = HOLD_MAX + zeron_proto::MOST_VERIFICATION_URL;
/// The most of a caught banner kept (it becomes the turn's error, the hub's
/// and the broker's reason): text past it in the turn is dropped.
const BANNER_MAX: usize = 2_048;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    /// The text is the banner.
    Banner,
    /// The text so far is a prefix the banner could still grow from.
    Undecided,
    /// The text can never be the banner.
    Prose,
}

/// Which banner an anchored title line opens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// `Usage Limit Reached`.
    Quota,
    /// `Verify your account to continue.`
    Verify,
}

/// Whether `text` — the start of an assistant text segment — is one of the
/// anchored banners, could still become one, or never can. Undecided text
/// past [`HOLD_MAX`] is prose ([`VERIFY_HOLD_MAX`] once the verification
/// link streams in); a banner is a banner at any length.
fn verdict(text: &str) -> Verdict {
    let verdict = match (anchored(text), tos_verdict(text)) {
        (Verdict::Banner, _) | (_, Verdict::Banner) => Verdict::Banner,
        (Verdict::Undecided, _) | (_, Verdict::Undecided) => Verdict::Undecided,
        _ => Verdict::Prose,
    };
    match verdict {
        Verdict::Undecided if text.len() > HOLD_MAX && !holds_verification_link(text) => Verdict::Prose,
        verdict => verdict,
    }
}

/// [`verdict`] before the hold's bound.
fn anchored(text: &str) -> Verdict {
    let mut lines = text.split('\n').peekable();
    // The first non-empty line: the title.
    let title = loop {
        match lines.next() {
            None => return Verdict::Undecided,
            Some(line) if line.trim().is_empty() => {
                if lines.peek().is_none() {
                    // Only whitespace so far.
                    return Verdict::Undecided;
                }
            }
            Some(line) => break line,
        }
    };
    let complete = lines.peek().is_some();
    let title = title.trim().to_ascii_lowercase();
    if !complete {
        return if TITLE.starts_with(&title) || VERIFY_TITLE.starts_with(&title) {
            Verdict::Undecided
        } else {
            Verdict::Prose
        };
    }
    let kind = if title == TITLE {
        Kind::Quota
    } else if title == VERIFY_TITLE {
        Kind::Verify
    } else {
        return Verdict::Prose;
    };
    // The next non-empty line must open with the body. (pill-router accepts
    // it on any later line; holding prose for that would stall every reply
    // that happens to open with the title, and the live banner always puts
    // the body right after its blank line.)
    while let Some(line) = lines.next() {
        let partial = lines.peek().is_none();
        if line.trim().is_empty() {
            continue;
        }
        return match kind {
            Kind::Verify => asks_to_verify(line, partial),
            Kind::Quota => {
                let body = line.trim().to_ascii_lowercase();
                if body.starts_with(BODY) {
                    Verdict::Banner
                } else if partial && BODY.starts_with(&body) {
                    Verdict::Undecided
                } else {
                    Verdict::Prose
                }
            }
        };
    }
    Verdict::Undecided
}

/// Characters a quote of the banner opens with: a title right after one is
/// prose quoting it, never agy's glued banner.
const QUOTE_MARKS: &[char] = &['`', '"', '\'', '\u{201c}', '\u{201d}', '\u{2018}', '\u{2019}', '\u{ab}', '*', '_', '>', '|', '(', '['];

/// Whether a title right after `c` is glued onto the text before it, as agy
/// appends its banner: a newline, or a character that is neither whitespace
/// nor one a quote opens with.
fn glues(c: char) -> bool {
    c == '\n' || !(c.is_whitespace() || QUOTE_MARKS.contains(&c))
}

/// How the quota banner's reset sentence opens, lowercase.
const RESET: &str = "your limit will reset";
/// The quota title as agy writes it. A title split mid-word across chunks
/// is held only in this casing ([`glued_banner_at`]): the live banner is
/// always title-cased, and matching any casing would hold back every chunk
/// that happens to end on a `u`.
const TITLE_CASED: &str = "Usage Limit Reached";

/// Whether `text`, which opens with the quota title, is still nothing but
/// the banner or a prefix of it, within [`BANNER_MAX`]: its two anchored
/// lines (the reset sentence may join the body line), and at most one line
/// more that is the reset sentence on its own line (or, still streaming, a
/// prefix of its opening).
fn banner_shaped(text: &str) -> bool {
    if text.len() > BANNER_MAX || anchored(text) == Verdict::Prose {
        return false;
    }
    let mut lines = text.split('\n').peekable();
    let mut count = 0;
    while let Some(line) = lines.next() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        count += 1;
        if count < 3 {
            continue;
        }
        if count > 3 {
            return false;
        }
        let line = line.to_ascii_lowercase();
        let partial = lines.peek().is_none();
        if !(line.starts_with(RESET) || (partial && RESET.starts_with(&line))) {
            return false;
        }
    }
    true
}

/// Whether a held suspect, more text joined to it, is still nothing but its
/// banner: a glued quota banner ([`banner_shaped`]), or Google's ban notice
/// made of its own whole lines with its appeal link ([`tos_verdict`]).
fn suspect_shaped(text: &str) -> bool {
    banner_shaped(text) || (text.len() <= BANNER_MAX && tos_verdict(text) == Verdict::Banner)
}

/// Where in `text` (prose, released text ending in `before`) agy's quota
/// banner starts glued onto it: the first quota title after a character
/// that [`glues`] whose rest of `text` is [`banner_shaped`]. Failing that,
/// a glued start of the title cut off by the chunk's end (`…tests.Usage
/// Lim`, [`TITLE_CASED`] only), whose next chunk decides it. A title that
/// opens a segment is [`anchored`]'s to read.
fn glued_banner_at(text: &str, before: Option<char>) -> Option<usize> {
    let lower = text.to_ascii_lowercase();
    let mut from = 0;
    while let Some(found) = lower[from..].find(TITLE) {
        let at = from + found;
        from = at + TITLE.len();
        let prev = if at == 0 { before } else { text[..at].chars().next_back() };
        if prev.is_some_and(glues) && banner_shaped(&text[at..]) {
            return Some(at);
        }
    }
    glued_title_tail(text, before)
}

/// Where in `text` a start of [`TITLE_CASED`] that runs to its end begins,
/// glued onto what is before it (the longest such tail).
fn glued_title_tail(text: &str, before: Option<char>) -> Option<usize> {
    let min = text.len().saturating_sub(TITLE_CASED.len() - 1);
    text.char_indices()
        .map(|(at, _)| at)
        .skip_while(|at| *at < min)
        .find(|&at| {
            let prev = if at == 0 { before } else { text[..at].chars().next_back() };
            TITLE_CASED.starts_with(&text[at..]) && prev.is_some_and(glues)
        })
}

/// `text` with the query (`?…`) and fragment (`#…`) cut from every
/// `http://` and `https://` link in it: the verification banner's link
/// carries a one-time sign-in token (`plt=`) that must never be kept, logged
/// or reported. A link runs to the first whitespace, quote or angle bracket.
fn strip_url_queries(text: &str) -> String {
    strip_url_queries_open(text).0
}

/// [`strip_url_queries`], and whether `text` ends inside a link's query or
/// fragment that was cut (what follows it, up to the link's end, is the
/// query's too).
fn strip_url_queries_open(text: &str) -> (String, bool) {
    // ASCII lowercasing keeps every byte offset.
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    let mut open = false;
    while let Some(start) = next_url(&lower, from) {
        out.push_str(&text[from..start]);
        let end = text[start..].find(url_ends).map_or(text.len(), |at| start + at);
        let keep = text[start..end].find(['?', '#']).map_or(end, |at| start + at);
        out.push_str(&text[start..keep]);
        open = keep < end && end == text.len();
        from = end;
    }
    out.push_str(&text[from..]);
    (out, open)
}

/// Where the next `http://` or `https://` link in `lower` starts, at or
/// after `from`.
fn next_url(lower: &str, from: usize) -> Option<usize> {
    let mut at = from;
    while let Some(found) = lower[at..].find("http") {
        let start = at + found;
        let rest = &lower[start..];
        if rest.starts_with("https://") || rest.starts_with("http://") {
            return Some(start);
        }
        at = start + "http".len();
    }
    None
}

/// Whether `c` ends a link.
pub(super) fn url_ends(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '`')
}

/// Whether `line` is the link line of the verification banner agy streams:
/// `Verify your account:`, and the address right after that is one a person
/// may be offered to open, whole ([`google_verification_action_url`]).
/// `streaming`: more of the line may come, so nothing is known of a link
/// that does not end in it: undecided while it can still be that one.
///
/// The address itself is read, never the line looked through for one, and
/// never the start of it alone: the model writes these words, and what its
/// link does may stand at the very end of its query.
fn asks_to_verify(line: &str, streaming: bool) -> Verdict {
    let line = line.trim_start();
    let opening = line.trim_end();
    if opening.len() < VERIFY_BODY.len() {
        let opens = VERIFY_BODY.starts_with(&opening.to_ascii_lowercase());
        return if streaming && opens { Verdict::Undecided } else { Verdict::Prose };
    }
    let Some(said) = after_verify_body(line) else {
        return Verdict::Prose;
    };
    let address = address_in(said);
    if streaming && !address.contains(url_ends) {
        return if may_be_verification(address) { Verdict::Undecided } else { Verdict::Prose };
    }
    let offered = verification_link(said).is_some_and(|link| google_verification_action_url(&link).is_some());
    if offered { Verdict::Banner } else { Verdict::Prose }
}

/// What follows `Verify your account:` in a line that opens with it.
fn after_verify_body(line: &str) -> Option<&str> {
    let (head, said) = line.split_at_checked(VERIFY_BODY.len())?;
    head.eq_ignore_ascii_case(VERIFY_BODY).then_some(said)
}

/// Whether `address`, the start of one still streaming in, can grow into
/// one a person may be offered to open: its host and path read as they are
/// that far, its query once it is whole.
fn may_be_verification(address: &str) -> bool {
    if address.len() > zeron_proto::MOST_VERIFICATION_URL {
        return false;
    }
    let (page, whole) = match address.find(['?', '#']) {
        Some(at) if address[at..].starts_with('#') => return false,
        Some(at) => (&address[..at], true),
        None => (address, false),
    };
    VERIFY_ORIGINS.iter().any(|origin| {
        let (host, path) = page.split_at_checked(origin.len()).unwrap_or((page, ""));
        let opens = origin.get(..host.len()).is_some_and(|opening| opening.eq_ignore_ascii_case(host));
        opens && if whole { path == VERIFICATION_PATH } else { VERIFICATION_PATH.starts_with(path) }
    })
}

/// Whether the verification banner's link is streaming in at the end of
/// `text`, undecided still: its title line, then its link line with the
/// host of its address there. No reply of the agent's own opens so.
fn opens_verification_link(text: &str) -> bool {
    let Some(address) = verification_line(text).and_then(after_verify_body).map(address_in) else {
        return false;
    };
    let host = VERIFY_ORIGINS[0];
    address.get(..host.len()).is_some_and(|at| at.eq_ignore_ascii_case(host)) && anchored(text) == Verdict::Undecided
}

/// [`opens_verification_link`], within what is held for one.
fn holds_verification_link(text: &str) -> bool {
    text.len() <= VERIFY_HOLD_MAX && opens_verification_link(text)
}

/// The second non-empty line of `text`, trimmed, where the first is the
/// verification banner's title.
fn verification_line(text: &str) -> Option<&str> {
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let (title, link) = (lines.next()?, lines.next()?);
    title.eq_ignore_ascii_case(VERIFY_TITLE).then_some(link)
}

/// Whether `text` is the verification banner whole, as agy streams it for a
/// reply or keeps it for one: its title, then its link line
/// ([`asks_to_verify`]), the link's query and all. The one test for words
/// the model may have written itself.
pub(crate) fn is_streamed_validation_banner(text: &str) -> bool {
    verification_line(text).is_some_and(|link| asks_to_verify(link, false) == Verdict::Banner)
}

/// Whether `error` is Antigravity's anchored verification banner, as a
/// turn's error says it: its first non-empty trimmed line is `Verify your
/// account to continue.` and the next opens with `Verify your account:` and
/// an address of Google's sign-in ([`verification_link`]; ASCII
/// case-insensitive), at whatever path, its query kept or cut. It is never
/// asked of a reply ([`is_streamed_validation_banner`]): what the harness
/// says of a refusal it read on agy's own stderr stands wherever Google
/// sends the person. Prose that only mentions it is no banner.
pub(crate) fn is_validation_banner(error: &str) -> bool {
    verification_line(error).and_then(after_verify_body).is_some_and(|said| verification_link(said).is_some())
}

/// `line` with its whitespace runs made one space, trimmed, lowercase.
fn tos_normal(line: &str) -> String {
    line.split_whitespace().collect::<Vec<_>>().join(" ").to_ascii_lowercase()
}

/// The whole lines the ban notice is made of: its first line (the first
/// sentence, the second after it or not), and every line after it (the
/// second sentence, or the appeal link with its query or fragment, if any).
fn tos_line(line: &str, first: bool) -> bool {
    if first {
        return line == TOS_SENTENCE
            || line.strip_prefix(TOS_SENTENCE).is_some_and(|rest| rest.trim_start() == TOS_APPEAL);
    }
    line == TOS_APPEAL
        || line == TOS_LINK
        || line
            .strip_prefix(TOS_LINK)
            .is_some_and(|rest| rest.starts_with(['?', '#']) && !rest.contains(char::is_whitespace))
}

/// Whether `line`, still streaming, can still grow into one of the notice's
/// lines ([`tos_line`]).
fn tos_line_prefix(line: &str, first: bool) -> bool {
    let first_forms = [TOS_SENTENCE.to_owned(), format!("{TOS_SENTENCE} {TOS_APPEAL}")];
    let forms: &[&str] = if first {
        &[first_forms[0].as_str(), first_forms[1].as_str()]
    } else {
        &[TOS_APPEAL, TOS_LINK]
    };
    forms.iter().any(|form| form.starts_with(line))
}

/// Whether `text`, the start of an assistant text segment, is Google's ban
/// notice, made of nothing but its own whole lines ([`tos_line`]): the
/// banner once its appeal link line is there (a query may still trail in),
/// undecided while every line is one of them or, the last one still
/// streaming, could become one, and prose otherwise.
fn tos_verdict(text: &str) -> Verdict {
    let mut parts = text.split('\n').peekable();
    let mut first = true;
    let mut linked = false;
    while let Some(part) = parts.next() {
        let partial = parts.peek().is_none();
        let line = tos_normal(part);
        if line.is_empty() {
            continue;
        }
        if tos_line(&line, first) {
            linked |= line.starts_with(TOS_LINK);
        } else if !(partial && tos_line_prefix(&line, first)) {
            return Verdict::Prose;
        }
        first = false;
    }
    if linked { Verdict::Banner } else { Verdict::Undecided }
}

/// Whether `text` is Google's Terms of Service ban notice whole, as agy
/// streams it as a turn's reply: its first non-empty line is the notice's
/// first sentence (the second after it or not), and every other non-empty
/// line is the second sentence or the appeal link
/// (`Submit Appeal: https://antigravity.google.com/appeal`), whitespace and
/// ASCII case aside. Prose that quotes it, explains it or goes on past it is
/// no notice.
pub(crate) fn is_tos_banner(text: &str) -> bool {
    let mut first = true;
    for line in text.lines().map(tos_normal).filter(|l| !l.is_empty()) {
        if !tos_line(&line, first) {
            return false;
        }
        first = false;
    }
    !first
}

/// Whether an error restoring an Antigravity session (`session/load`,
/// `session/resume`, or the agent's stderr meanwhile) is the verification
/// banner: its words with a Google sign-in link, or the anchored banner.
/// Restoring asks no model API, so it is the session's persisted failure
/// replayed, never the newly leased account's.
pub(crate) fn is_validation_restore_error(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    (lower.contains("verify your account to continue") && lower.contains("accounts.google.com"))
        || is_validation_banner(error)
}

/// Whether an error restoring an Antigravity session (as
/// [`is_validation_restore_error`] reads one) is Google's Terms of Service
/// ban notice: its words ([`TOS_RESTORE`], the phrase the hub's
/// `grant_broker::tos_banned` bans an account on), wherever they are, with
/// or without the appeal link, or the notice whole ([`is_tos_banner`]).
/// Restoring asks no model API, so it is the session's persisted reply
/// replayed: reported, the hub would ban the newly leased, healthy account
/// for a day, on every message. So anything the hub would read as the ban
/// is diverted here.
pub(crate) fn is_tos_restore_error(error: &str) -> bool {
    error.to_ascii_lowercase().contains(TOS_RESTORE) || is_tos_banner(error)
}

/// Google's sign-in host as a link names it, after its scheme, lowercase.
const GOOGLE_ACCOUNTS: &str = "://accounts.google.com";
/// The openings of a link to Google's sign-in host, lowercase.
const GOOGLE_LINKS: [&str; 2] = ["https://accounts.google.com", "http://accounts.google.com"];

/// Where a scan of text stands with a link to Google's sign-in host.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum LinkState {
    /// Outside one.
    #[default]
    Out,
    /// In its path (or port): kept.
    Path,
    /// In its query or fragment: cut, up to the link's end.
    Query,
}

/// Where the next link to Google's sign-in host in `lower` starts, at or
/// after `from`, and where its host ends.
fn next_google_link(lower: &str, from: usize) -> Option<(usize, usize)> {
    let mut at = from;
    while let Some(found) = lower[at..].find(GOOGLE_ACCOUNTS) {
        let host = at + found;
        let before = &lower[from..host];
        let scheme = if before.ends_with("https") {
            Some("https".len())
        } else if before.ends_with("http") {
            Some("http".len())
        } else {
            None
        };
        if let Some(scheme) = scheme {
            return Some((host - scheme, host + GOOGLE_ACCOUNTS.len()));
        }
        at = host + 1;
    }
    None
}

/// Where the longest tail of `lower` (from `from` on) that could still open
/// a link to Google's sign-in host starts (`lower.len()` where none could).
fn partial_google_link(lower: &str, from: usize) -> usize {
    let most = (lower.len() - from).min(GOOGLE_LINKS[0].len() - 1);
    (1..=most)
        .rev()
        .map(|k| lower.len() - k)
        .find(|&start| {
            lower.is_char_boundary(start)
                && GOOGLE_LINKS.iter().any(|link| link.starts_with(&lower[start..]))
        })
        .unwrap_or(lower.len())
}

/// `text` (read from `state`) with the query and fragment of every link to
/// Google's sign-in host cut, the state it ends in, and, `streaming`, where
/// a tail that could still open such a link starts (held back for the next
/// chunk; `text.len()` where none is).
fn scan_google_links(text: &str, mut state: LinkState, streaming: bool) -> (String, LinkState, usize) {
    // ASCII lowercasing keeps every byte offset.
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    loop {
        match state {
            LinkState::Query => match text[at..].find(url_ends) {
                Some(end) => {
                    at += end;
                    state = LinkState::Out;
                }
                None => return (out, state, text.len()),
            },
            LinkState::Path => match text[at..].find(|c: char| url_ends(c) || c == '?' || c == '#') {
                Some(end) => {
                    let end = at + end;
                    out.push_str(&text[at..end]);
                    state = if text[end..].starts_with(['?', '#']) { LinkState::Query } else { LinkState::Out };
                    at = end;
                }
                None => {
                    out.push_str(&text[at..]);
                    return (out, state, text.len());
                }
            },
            LinkState::Out => match next_google_link(&lower, at) {
                Some((start, host_end)) => match text[host_end..].chars().next() {
                    // The host is all there is yet: what follows decides.
                    None if streaming => {
                        out.push_str(&text[at..start]);
                        return (out, state, start);
                    }
                    None => {
                        out.push_str(&text[at..]);
                        return (out, state, text.len());
                    }
                    Some(c) => {
                        out.push_str(&text[at..host_end]);
                        at = host_end;
                        state = match c {
                            '?' | '#' => LinkState::Query,
                            '/' | ':' => LinkState::Path,
                            // Another host that only starts alike.
                            _ => LinkState::Out,
                        };
                    }
                },
                None => {
                    let hold = if streaming { partial_google_link(&lower, at) } else { text.len() };
                    out.push_str(&text[at..hold]);
                    return (out, state, hold);
                }
            },
        }
    }
}

/// `text` with the query (`?…`) and fragment (`#…`) cut from every link to
/// Google's sign-in host (`http(s)://accounts.google.com`, any case), whose
/// sign-in links carry a one-time token (`plt=`). Every other link is left
/// as it is.
pub(crate) fn strip_google_accounts_queries(text: &str) -> String {
    scan_google_links(text, LinkState::Out, false).0
}

/// [`strip_google_accounts_queries`] for the agent's own words of what went
/// wrong (a stderr line, an error): where they are Google's asking for an
/// account to be verified ([`super::verification`], the banner), every
/// link's query and fragment is cut, whatever its host. Anywhere else so is
/// that of any link of Google's with a one-time token in it, and a token on
/// its own: a line of stderr is read by itself, and an address broken over
/// two names what it is on the first alone.
pub(crate) fn strip_error_links(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let cut = if ["ineligibleusererror", "verification url:", VERIFY_BODY].iter().any(|said| lower.contains(said)) {
        strip_url_queries(text)
    } else {
        strip_google_accounts_queries(text)
    };
    if lower.contains(TOKEN) { strip_tokens(&cut) } else { cut }
}

/// The name of the one-time token in a sign-in link of Google's, lowercase.
const TOKEN: &str = "plt=";

/// `text` with the query and fragment cut from every link under
/// `google.com` that holds a [`TOKEN`], and every other word from its
/// token on.
fn strip_tokens(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while !rest.is_empty() {
        let end = rest.find(url_ends).unwrap_or(rest.len());
        let word = &rest[..end];
        let lower = word.to_ascii_lowercase();
        // A token is a parameter's name whole: never the end of another's.
        let token = lower
            .match_indices(TOKEN)
            .map(|(at, _)| at)
            .find(|&at| !lower[..at].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_'));
        let keep = token.map_or(end, |token| match next_url(&lower, 0) {
            Some(link) if link < token && under_google(&lower[link..]) => {
                word[link..].find(['?', '#']).map_or(token, |at| (link + at).min(token))
            }
            _ => token,
        });
        out.push_str(&word[..keep]);
        let after = rest[end..].chars().next().map_or(end, |c| end + c.len_utf8());
        out.push_str(&rest[end..after]);
        rest = &rest[after..];
    }
    out
}

/// Whether `link` (lowercase) is on `google.com` or a host under it.
fn under_google(link: &str) -> bool {
    let authority = link.split_once("://").map_or("", |(_, rest)| rest);
    let authority = &authority[..authority.find(['/', '?', '#']).unwrap_or(authority.len())];
    let host = authority.rsplit('@').next().unwrap_or_default();
    let host = host.split(':').next().unwrap_or_default();
    host == "google.com" || host.ends_with(".google.com")
}

/// `event` with every link to Google's sign-in host in its text, error or
/// `Done` error cut of its query and fragment
/// ([`strip_google_accounts_queries`]), a subagent's event within too.
fn redact_event_google_accounts(mut event: AgentEvent) -> AgentEvent {
    redact_google_accounts_in(&mut event);
    event
}

/// An Antigravity run's events, each cut of every Google sign-in link's
/// query and fragment ([`redact_event_google_accounts`]), and so is an
/// error the stream ends on: the one place every event passes, whichever
/// task sent it. Stateless, chunk by chunk: a link split across text
/// chunks is the banner gate's to cut ([`GoogleLinkScrub`]), and text it
/// already cut passes as it is.
pub(crate) fn redact_stream_google_accounts(
    events: BoxStream<'static, Result<AgentEvent, HarnessError>>,
) -> BoxStream<'static, Result<AgentEvent, HarnessError>> {
    events
        .map(|item| item.map(redact_event_google_accounts).map_err(strip_google_accounts_error))
        .boxed()
}

/// `error` cut of any `accounts.google.com` link's query
/// ([`strip_google_accounts_queries`]): the agent's words reach a caller in
/// a protocol or sign-in error; every other kind is kept as it is.
pub(crate) fn strip_google_accounts_error(error: HarnessError) -> HarnessError {
    match error {
        HarnessError::Protocol(said) => HarnessError::Protocol(strip_error_links(&said)),
        HarnessError::NotSignedIn(said) => HarnessError::NotSignedIn(strip_error_links(&said)),
        other => other,
    }
}

fn redact_google_accounts_in(event: &mut AgentEvent) {
    match event {
        AgentEvent::TextDelta { text } | AgentEvent::ReasoningDelta { text } => {
            *text = strip_google_accounts_queries(text);
        }
        AgentEvent::Error { message } => *message = strip_error_links(message),
        AgentEvent::Done { error: Some(error), .. } => *error = strip_error_links(error),
        AgentEvent::Subagent { event, .. } => redact_google_accounts_in(event),
        // The one event the address goes out in whole: its reason is words
        // like any other, and its `Debug` shows the address cut.
        AgentEvent::VerificationAction(action) => action.reason = strip_error_links(&action.reason),
        _ => {}
    }
}

/// The streaming cut of [`strip_google_accounts_queries`] over a text
/// segment's chunks: a chunk's text goes out at once but for a tail that
/// could still open a link to Google's sign-in host (at most its scheme and
/// host, far under [`HOLD_MAX`]), held for the next chunk or the segment's
/// end; a query cut at a chunk's end is cut on into the next.
#[derive(Debug, Default)]
struct GoogleLinkScrub {
    state: LinkState,
    pending: String,
}

impl GoogleLinkScrub {
    /// What of `chunk` (after any tail held) goes out now.
    fn push(&mut self, chunk: &str) -> String {
        let mut text = std::mem::take(&mut self.pending);
        text.push_str(chunk);
        let (out, state, hold) = scan_google_links(&text, self.state, true);
        self.state = state;
        self.pending = text[hold..].to_owned();
        out
    }

    /// The segment ended: the tail held goes out (it opens no link: none
    /// came), and the next segment starts outside any link.
    fn flush(&mut self) -> String {
        self.state = LinkState::Out;
        std::mem::take(&mut self.pending)
    }
}

/// Whether `text` holds the anchored Antigravity quota banner, as
/// pill-router's `is_harness_quota_banner` reads it whole
/// ([`zeron_proto::is_antigravity_quota_banner`]).
#[cfg(test)]
fn is_quota_banner(text: &str) -> bool {
    zeron_proto::is_antigravity_quota_banner(text)
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum Segment {
    /// Holding text that could still be the banner (or none yet).
    #[default]
    Open,
    /// The segment is ordinary prose: text passes straight through.
    Prose,
}

/// The text held while it could still be a banner: a verification's link is
/// in it whole, its one-time token and all, so it is never shown.
#[derive(Default)]
struct Held(String);

impl std::fmt::Debug for Held {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Held({} bytes)", self.0.len())
    }
}

impl std::ops::Deref for Held {
    type Target = String;

    fn deref(&self) -> &String {
        &self.0
    }
}

impl std::ops::DerefMut for Held {
    fn deref_mut(&mut self) -> &mut String {
        &mut self.0
    }
}

/// The per-run banner filter. Disabled (a pass-through) for every harness but
/// Antigravity.
#[derive(Debug, Default)]
pub(crate) struct QuotaBannerGate {
    enabled: bool,
    segment: Segment,
    held: Held,
    /// The banner, once caught: every later text chunk of the turn joins it
    /// (the reset duration can trail in its own chunk) and none is emitted.
    banner: Option<String>,
    /// The caught banner ends inside a link's query or fragment that was
    /// cut: the next text, up to the link's end, is that query's and is
    /// dropped unread.
    banner_query_open: bool,
    /// The text released in this segment so far ends a line (or none was):
    /// a chunk that starts here starts a line.
    at_line_start: bool,
    /// The last character released in this segment, if any: what a title
    /// opening the next chunk would be glued onto.
    last_char: Option<char>,
    /// A quota banner glued onto the text before it ([`glued_banner_at`]),
    /// held until the turn shows whether it ends on it.
    suspect: Option<String>,
    /// A tool call or result came after the suspect, or after a held loss
    /// ([`Self::ends_on_held`]; agy closing the calls it gave up on): more
    /// text after it means the agent went on.
    suspect_sealed: bool,
    /// The tool calls seen this turn, open or resolved. After a glued
    /// suspect only theirs seal it (agy closing or refreshing the calls it
    /// gave up on); a call with an id new to the turn is the agent still at
    /// work and releases it. Resolved ones stay: agy refreshes a resolved
    /// call together with its result (B132), which is no new work.
    calls: std::collections::HashSet<String>,
    /// A `session/cancel` went out on the current turn (a steer's preempt):
    /// the turn's end answers it, so a reply that is the ban notice's first
    /// line alone is not read as the notice ([`Self::flush`]).
    cancelled: bool,
    /// Antigravity's cancel echo, dropped ahead of the banner logic.
    echo: CancelEchoGate,
    /// Google sign-in links in the text let through, cut of their query.
    scrub: GoogleLinkScrub,
    /// agy's words for an MCP server that failed to start, or for its
    /// harness process lost ([`zeron_proto::bare_harness_loss`]), caught as
    /// the turn ended on them ([`Self::flush_catching_mcp_init`],
    /// [`Self::flush_release_catching_mcp_init`]): never emitted by the
    /// gate, read once by the turn's end ([`Self::take_mcp_init`]).
    mcp_init: Option<String>,
    /// [`Self::flush_stopped`] dropped the words of an MCP start the stop's
    /// own cancel aborted ([`Self::stop_aborted_mcp_init`]).
    stop_aborted_mcp: bool,
    /// The caught verification banner as it came, its link whole, for the
    /// one event it goes out in ([`Self::take_verification`]).
    asked: AskedToVerify,
}

/// A caught verification banner's text as it streamed in, its link's
/// one-time token in it: bounded, in memory until the turn ends, and never
/// shown.
#[derive(Default)]
struct AskedToVerify(Option<String>);

impl std::fmt::Debug for AskedToVerify {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "AskedToVerify({} bytes)", self.0.as_ref().map_or(0, String::len))
    }
}

impl AskedToVerify {
    /// The most kept: the longest link taken, and the banner's words.
    const MOST: usize = 2 * zeron_proto::MOST_VERIFICATION_URL;

    /// `text` follows, where a banner is being kept. What is past the bound
    /// is dropped: a link that reaches it is too long to be taken.
    fn push(&mut self, text: &str) {
        if let Some(kept) = &mut self.0 {
            let room = Self::MOST.saturating_sub(kept.len()).min(text.len());
            let end = (0..=room).rev().find(|end| text.is_char_boundary(*end)).unwrap_or(0);
            kept.push_str(&text[..end]);
        }
    }
}

/// The address a verification banner as it streamed in asks to be opened,
/// whole ([`is_streamed_validation_banner`]).
fn read_verification(banner: &str) -> Option<String> {
    if !is_streamed_validation_banner(banner) {
        return None;
    }
    verification_link(after_verify_body(verification_line(banner)?)?)
}

/// Whether agy's words for an MCP server that failed to start, as the gate
/// caught them ([`QuotaBannerGate::take_mcp_init`]), say a `session/cancel`
/// aborted the start ([`zeron_proto::is_cancelled_mcp_init_error`]). Read
/// trimmed, as they were caught: that check reads the first line alone, and
/// the words may follow a line break.
pub(crate) fn caught_mcp_init_was_cancelled(caught: &str) -> bool {
    zeron_proto::is_cancelled_mcp_init_error(caught.trim())
}

/// Whether what the gate caught ([`QuotaBannerGate::take_mcp_init`]) is agy's
/// words for its harness lost ([`zeron_proto::bare_harness_loss`]): they say
/// nothing of whether agy took the prompt.
pub(crate) fn caught_loss(caught: &str) -> bool {
    zeron_proto::bare_harness_loss(caught).is_some()
}

/// [`caught_loss`], said in the log where such words are dropped: nothing
/// else says what the turn, ended otherwise, had come to.
pub(crate) fn drop_loss(caught: &str) -> bool {
    let headline = zeron_proto::bare_harness_loss(caught);
    if let Some(said) = headline {
        tracing::info!(target: "zeron_harness::acp", said, "agy lost its harness as the turn ended otherwise; dropping its words");
    }
    headline.is_some()
}

impl QuotaBannerGate {
    pub(crate) fn new(enabled: bool) -> Self {
        Self {
            enabled,
            at_line_start: true,
            echo: CancelEchoGate::new(enabled),
            ..Self::default()
        }
    }

    /// A `session/cancel` went out on the current turn: its echo is dropped
    /// until [`Self::new_turn`] (see [`CancelEchoGate::cancel_sent`]).
    pub(crate) fn cancel_sent(&mut self, progress_seq: u64) {
        self.cancelled = true;
        self.echo.cancel_sent(progress_seq);
    }

    /// The run's progress mark with a dropped cancel echo taken out of it
    /// (see [`CancelEchoGate::progress`]).
    pub(crate) fn progress(&self, progress_seq: u64) -> u64 {
        self.echo.progress(progress_seq)
    }

    /// The banner caught this turn, trimmed, with no link's query or
    /// fragment in it ([`strip_url_queries`]).
    pub(crate) fn banner(&self) -> Option<String> {
        // Cut as it streamed in already; cut again, so nothing said of it
        // could ever carry a query.
        self.banner
            .as_deref()
            .map(str::trim)
            .filter(|b| !b.is_empty())
            .map(strip_url_queries)
    }

    /// The events to emit for `event`, in order. Text may be held (an empty
    /// result) while it could still be the banner; anything else first
    /// releases held text and starts a new segment.
    pub(crate) fn pass(&mut self, event: AgentEvent) -> Vec<AgentEvent> {
        if !self.enabled {
            return vec![event];
        }
        let mut out = Vec::new();
        for event in self.echo.pass(event) {
            out.extend(self.pass_banner(event));
        }
        out
    }

    /// [`Self::pass`] over one wire frame's events, in order. A tool call
    /// new to the turn whose own frame already carries its failed result —
    /// a single terminal-status `tool_call` ([`super::normalize`]), or the
    /// subagent tracker rendering a held `start_subagent` wrapper agy
    /// failed, call and result together — is agy closing a call it gave up
    /// on, not the agent going on: after a glued banner it seals it, as an
    /// update to a call already seen does, instead of releasing it. A new
    /// call whose failure comes in a later frame ran first, and releases
    /// the banner as before.
    pub(crate) fn pass_frame(&mut self, events: Vec<AgentEvent>) -> Vec<AgentEvent> {
        if !self.enabled {
            return events;
        }
        for (at, event) in events.iter().enumerate() {
            if let AgentEvent::ToolCall { id, .. } = event {
                let fails_in_frame = events[at + 1..].iter().any(
                    |e| matches!(e, AgentEvent::ToolResult { id: result, is_error: true, .. } if result == id),
                );
                if fails_in_frame {
                    // Seen this turn from here on, as the call is about to be.
                    self.calls.insert(id.clone());
                }
            }
        }
        events.into_iter().flat_map(|event| self.pass(event)).collect()
    }

    fn pass_banner(&mut self, event: AgentEvent) -> Vec<AgentEvent> {
        match event {
            AgentEvent::TextDelta { text } => self.text(text),
            // Usage bookkeeping never splits a text segment.
            AgentEvent::Usage { .. }
            | AgentEvent::ContextUsage { .. }
            | AgentEvent::PlanUsage { .. } => vec![event],
            // A background child's spawn chip (the subagent tracker opens
            // one on the child's first frame, and settles it) is the
            // child's bookkeeping, not the parent going on: like its
            // traffic below, it neither seals nor releases a glued banner.
            // Nor does the live plan chip: every plan update rides the one
            // session-wide id (`LIVE_PLAN_TOOL_ID`), so the turn's first is
            // no new work and a later one closes nothing.
            AgentEvent::ToolCall { ref id, .. } | AgentEvent::ToolResult { ref id, .. }
                if self.ends_on_held()
                    && (id.starts_with(SPAWN_ID_PREFIX) || id == zeron_proto::LIVE_PLAN_TOOL_ID) =>
            {
                vec![event]
            }
            // agy closing (or refreshing) the tool calls it gave up on
            // after a glued banner: they go out, the banner stays held. A
            // call new to the turn is the agent going on: it releases the
            // suspect below, like any other event.
            AgentEvent::ToolCall { ref id, .. } | AgentEvent::ToolResult { ref id, .. }
                if self.ends_on_held()
                    && (self.calls.contains(id) || matches!(event, AgentEvent::ToolResult { .. })) =>
            {
                self.calls.insert(id.clone());
                self.suspect_sealed = true;
                vec![event]
            }
            // A background child's traffic on the parent's session (agy
            // streams it there while the parent's prompt stays open) says
            // nothing of the parent's reply: a glued banner stays held,
            // neither sealed nor released (as `CancelEchoGate` lets it by).
            AgentEvent::Subagent { .. } if self.ends_on_held() => {
                vec![event]
            }
            // Thinking, the commands list and a subagent's traffic never end
            // a run of reply text for the turn's provider-error read
            // (`provider_error::LastTextRun`): held text that is (or can
            // still become) agy's words for an MCP server that failed to
            // start or its harness lost stays held across them, so what the
            // gate catches is the run that read sees, never another. So does
            // a verification banner whose link is still coming in.
            AgentEvent::ReasoningDelta { .. } | AgentEvent::AvailableCommands { .. } | AgentEvent::Subagent { .. }
                if self.suspect.is_none()
                    && self.banner.is_none()
                    && self.segment == Segment::Open
                    && (super::mcp_init_gate::holds(&self.held)
                        || zeron_proto::may_be_harness_loss(&self.held)
                        || holds_verification_link(&self.held)) =>
            {
                vec![event]
            }
            other => {
                if let AgentEvent::ToolCall { id, .. } | AgentEvent::ToolResult { id, .. } = &other {
                    self.calls.insert(id.clone());
                }
                let mut out = self.release_suspect();
                out.extend(self.flush_banner(true));
                // Its Google sign-in links are cut on the run's stream
                // ([`redact_stream_google_accounts`]).
                out.push(other);
                out
            }
        }
    }

    /// Whether what is held is the turn's failure if the turn ends on it: a
    /// suspect, or agy's words for its harness lost
    /// ([`zeron_proto::bare_harness_loss`]).
    fn ends_on_held(&self) -> bool {
        self.suspect.is_some() || self.holds_loss()
    }

    /// Whether the held segment is agy's words for its harness lost.
    fn holds_loss(&self) -> bool {
        self.banner.is_none()
            && self.suspect.is_none()
            && self.segment == Segment::Open
            && zeron_proto::bare_harness_loss(&self.held).is_some()
    }

    fn text(&mut self, text: String) -> Vec<AgentEvent> {
        if self.banner.is_some() {
            self.join_banner(&text);
            return Vec::new();
        }
        let mut out = Vec::new();
        if let Some(suspect) = self.suspect.as_mut() {
            if !self.suspect_sealed {
                // The reset sentence trailing in its own chunk joins it.
                let held = suspect.len();
                suspect.push_str(&text);
                if suspect_shaped(suspect) {
                    return Vec::new();
                }
                // Anything more makes the suspect prose: it goes out as it
                // was, and the new chunk is read on its own like any other
                // (it may open a line with the banner, or glue another on).
                suspect.truncate(held);
                out = self.release_suspect();
            } else {
                // Text after the tool events that followed it: the agent
                // went on, and this text starts a segment of its own.
                out = self.release_suspect();
                out.extend(self.flush_banner(true));
            }
        } else if std::mem::take(&mut self.suspect_sealed) {
            // The same after a held loss: prose after all.
            out = self.flush_banner(true);
        }
        out.extend(self.segment_text(text));
        out
    }

    fn segment_text(&mut self, text: String) -> Vec<AgentEvent> {
        match self.segment {
            Segment::Prose => {
                // The quota banner after text the agent already streamed in
                // this segment (pill-router's `antigravity_quota_banner_
                // after_output`): caught only where one chunk carries both
                // its anchored lines and opens a line, so prose that quotes
                // the banner mid-stream is let through.
                //
                // Google's ban notice is read only at `Segment::Open`: after
                // the agent's own words in this segment (on a line of its
                // own or glued mid-line, in one chunk or many) it is released
                // as prose, and caught on the next turn, which a banned
                // account opens on it.
                let opens_line = self.at_line_start || text.starts_with('\n') || text.starts_with("\r\n");
                if opens_line && anchored(&text) == Verdict::Banner {
                    self.catch_banner(&text);
                    return Vec::new();
                }
                // The verification's, its link not known to be whole yet:
                // held until it is, as at a segment's start.
                if opens_line && holds_verification_link(&text) {
                    self.segment = Segment::Open;
                    self.held.push_str(&text);
                    return Vec::new();
                }
                self.at_line_start = text.ends_with('\n');
                self.release_prose(&text)
            }
            Segment::Open => {
                self.held.push_str(&text);
                match verdict(&self.held) {
                    Verdict::Undecided => Vec::new(),
                    Verdict::Banner => {
                        let held = std::mem::take(&mut *self.held);
                        self.catch_or_suspect(&held);
                        Vec::new()
                    }
                    // agy's words for an MCP server that failed to start or
                    // its harness lost, or what can still become them: held
                    // until the turn shows whether it ends on them
                    // (`mcp_init_gate`, `may_be_harness_loss`).
                    Verdict::Prose
                        if zeron_proto::may_be_harness_loss(&self.held) || super::mcp_init_gate::holds(&self.held) =>
                    {
                        Vec::new()
                    }
                    Verdict::Prose => {
                        self.segment = Segment::Prose;
                        self.at_line_start = self.held.ends_with('\n');
                        let held = std::mem::take(&mut *self.held);
                        self.release_prose(&held)
                    }
                }
            }
        }
    }

    /// `text` goes out, any Google sign-in link in it cut of its query
    /// ([`GoogleLinkScrub`]).
    fn release(&mut self, text: &str) -> Vec<AgentEvent> {
        if let Some(c) = text.chars().next_back() {
            self.last_char = Some(c);
        }
        let text = self.scrub.push(text);
        if text.is_empty() {
            Vec::new()
        } else {
            vec![AgentEvent::TextDelta { text }]
        }
    }

    /// Prose `text` goes out ([`Self::release`]) up to a quota banner glued
    /// onto it ([`glued_banner_at`]), which is held as the suspect.
    fn release_prose(&mut self, text: &str) -> Vec<AgentEvent> {
        match glued_banner_at(text, self.last_char) {
            Some(at) => {
                let out = self.release(&text[..at]);
                self.suspect = Some(text[at..].to_owned());
                self.suspect_sealed = false;
                out
            }
            None => self.release(text),
        }
    }

    /// The suspect goes out as the prose it turned out to be.
    fn release_suspect(&mut self) -> Vec<AgentEvent> {
        self.suspect_sealed = false;
        match self.suspect.take() {
            Some(suspect) => {
                self.at_line_start = suspect.ends_with('\n');
                self.release(&suspect)
            }
            None => Vec::new(),
        }
    }

    /// `text` reads as a banner. Google's ban notice is held as the suspect,
    /// a banner only if the turn ends on it (a banned account can do nothing
    /// more: anything new after it is the agent going on, and it goes out as
    /// the prose it was); any other banner is caught at once.
    fn catch_or_suspect(&mut self, text: &str) {
        if tos_verdict(text) == Verdict::Banner {
            self.suspect = Some(text.to_owned());
            self.suspect_sealed = false;
            self.segment = Segment::Prose;
        } else {
            self.catch_banner(text);
        }
    }

    /// `text` is a banner: kept (links cut to their paths), never emitted.
    fn catch_banner(&mut self, text: &str) {
        self.asked = AskedToVerify(is_streamed_validation_banner(text).then(String::new));
        self.banner = Some(String::new());
        self.banner_query_open = false;
        self.join_banner(text);
    }

    /// `text` follows the caught banner: joined to it, every link in it cut
    /// to its path (a link split across chunks too: the whole is cut again
    /// with it), and capped at [`BANNER_MAX`]. The raw query is never kept.
    fn join_banner(&mut self, text: &str) {
        self.asked.push(text);
        let Some(banner) = self.banner.as_mut() else {
            return;
        };
        let mut text = text;
        if self.banner_query_open {
            // The rest of a query already cut: dropped up to its link's end.
            match text.find(url_ends) {
                Some(at) => {
                    text = &text[at..];
                    self.banner_query_open = false;
                }
                None => return,
            }
        }
        if banner.len() >= BANNER_MAX || text.is_empty() {
            return;
        }
        // Never more of a chunk than could matter: the banner keeps at most
        // `BANNER_MAX` once cut, and a link's query (cut) rarely runs past
        // as much again. What is past it is dropped, never held.
        let room = 2 * BANNER_MAX;
        if text.len() > room {
            let end = (0..=room).rev().find(|end| text.is_char_boundary(*end)).unwrap_or(0);
            text = &text[..end];
        }
        banner.push_str(text);
        let (mut cut, open) = strip_url_queries_open(banner);
        if cut.len() > BANNER_MAX {
            let end = cut
                .char_indices()
                .map(|(at, c)| at + c.len_utf8())
                .take_while(|end| *end <= BANNER_MAX)
                .last()
                .unwrap_or(0);
            cut.truncate(end);
        }
        self.banner_query_open = open;
        *banner = cut;
    }

    /// The turn ends: release held text (it never became the banner) and
    /// start a new text segment. A glued banner the turn ends on
    /// ([`glued_banner_at`]) is caught here; one still undecided goes out as
    /// prose. A caught banner stays caught until [`Self::new_turn`].
    pub(crate) fn flush(&mut self) -> Vec<AgentEvent> {
        self.flush_turn(true, false)
    }

    /// [`Self::flush`] where the turn's end is also read for agy's words for
    /// an MCP server that failed to start, or for its harness lost: a held
    /// segment that is nothing but them ([`zeron_proto::mcp_init_failure_info`],
    /// [`zeron_proto::bare_harness_loss`]) is caught instead of
    /// emitted, for [`Self::take_mcp_init`]. Only the arms that read the
    /// turn's provider error call it; anywhere else such words go out as the
    /// text they are, never dropped unread, but for a start Pill's own cancel
    /// aborted: the member's stop or interrupt ([`Self::flush_stopped`]), or
    /// a steer's preempt the agent never answered ([`Self::flush_preempted`]).
    pub(crate) fn flush_catching_mcp_init(&mut self) -> Vec<AgentEvent> {
        self.flush_turn(true, true)
    }

    /// agy's words for an MCP server that failed to start, or for its
    /// harness lost ([`caught_loss`]), when the turn
    /// ended on them ([`Self::flush_catching_mcp_init`],
    /// [`Self::flush_release_catching_mcp_init`]); taken once.
    pub(crate) fn take_mcp_init(&mut self) -> Option<String> {
        self.mcp_init.take()
    }

    /// [`Self::flush`]; `read` where the turn's end is read for a banner
    /// (not a stop or an interrupt, [`Self::flush_stopped`], nor past the
    /// preempt deadline, [`Self::flush_release_catching_mcp_init`], nor once
    /// its Done is settled, [`Self::flush_release`]), `catch_mcp` where it is
    /// read for an MCP start failure or a lost harness (with the banner read,
    /// [`Self::flush_catching_mcp_init`], or without it, on a stop, an
    /// interrupt or past the preempt deadline).
    fn flush_turn(&mut self, read: bool, catch_mcp: bool) -> Vec<AgentEvent> {
        if !self.enabled {
            return Vec::new();
        }
        let mut out = Vec::new();
        for event in self.echo.flush() {
            out.extend(self.pass_banner(event));
        }
        if catch_mcp
            && self.banner.is_none()
            && self.suspect.is_none()
            && self.segment == Segment::Open
            && (zeron_proto::mcp_init_failure_info(&self.held).is_some()
                || zeron_proto::bare_harness_loss(&self.held).is_some())
        {
            // Cut of any Google sign-in link's query before it is kept: it
            // becomes the turn's error (`Done.error`, an `Error`, the
            // journal, the hub), which never carries a sign-in token.
            let held = std::mem::take(&mut *self.held);
            self.mcp_init = Some(strip_error_links(&held));
        }
        // The ban notice's first line alone, the turn ending on it: the
        // notice, its appeal line left off. Not where Pill's own cancel (a
        // steer's preempt) ended the turn: the reply was cut short, and its
        // first sentence alone says nothing of how it would have gone on.
        if read
            && !self.cancelled
            && self.banner.is_none()
            && self.segment == Segment::Open
            && is_tos_banner(&self.held)
        {
            let held = std::mem::take(&mut *self.held);
            self.catch_banner(&held);
        }
        if read
            && self
                .suspect
                .as_deref()
                .is_some_and(|s| anchored(s) == Verdict::Banner || tos_verdict(s) == Verdict::Banner)
        {
            let suspect = self.suspect.take().unwrap_or_default();
            self.suspect_sealed = false;
            self.catch_banner(&suspect);
        }
        out.extend(self.release_suspect());
        // Once the turn's Done is settled nothing reads a banner any more.
        let done = !read && !catch_mcp;
        out.extend(self.flush_banner(!done));
        // The turn fails on a verification banner: its host is told where
        // the account is verified ahead of the errored `Done`, which never
        // says it. Not once that `Done` is settled, nor on a stop.
        if done {
            // Nor is its address, the token in it, kept for a later flush.
            self.asked = AskedToVerify::default();
        } else {
            out.extend(self.take_verification());
        }
        out
    }

    /// The verification the turn's caught banner asks for, once.
    fn take_verification(&mut self) -> Option<AgentEvent> {
        let verification_url = read_verification(&self.asked.0.take()?)?;
        let required = AntigravityVerificationRequired {
            reason: "Verify your account to continue.".into(),
            verification_url,
            credentials_cleared: false,
        };
        required.event()
    }

    /// The turn closes without its banner being read, its Done settled already
    /// (sent, or kept until the agent is gone): held text goes out, a glued banner held so far and a verification
    /// banner whose link ends here included, as the prose it may have been
    /// (the link's query cut), never dropped unseen; the rest as
    /// [`Self::flush`]. A banner caught before, as it streamed, stays caught.
    /// A turn the member stopped or interrupted closes on
    /// [`Self::flush_stopped`] instead.
    pub(crate) fn flush_release(&mut self) -> Vec<AgentEvent> {
        if !self.enabled {
            return Vec::new();
        }
        let mut out = self.release_suspect();
        out.extend(self.flush_turn(false, false));
        out
    }

    /// [`Self::flush_release`] where the turn's end is still read for agy's
    /// words for an MCP server that failed to start: a preempted prompt
    /// agy never settled, closed past the preempt deadline. A glued banner
    /// held so far goes out as prose all the same (released first, so the
    /// segment it ends is prose and never caught); a held segment that is
    /// nothing but those words, after no prose of its own, is caught for
    /// [`Self::take_mcp_init`] instead of emitted, for the caller to read
    /// and drop or release.
    pub(crate) fn flush_release_catching_mcp_init(&mut self) -> Vec<AgentEvent> {
        if !self.enabled {
            return Vec::new();
        }
        let mut out = self.release_suspect();
        out.extend(self.flush_turn(false, true));
        out
    }

    /// [`Self::flush_release`] for a turn the member stopped or interrupted
    /// (its `end_turn` answers Pill's own cancel, not quota): held text goes
    /// out as the prose it may have been, but for agy's words for an MCP
    /// server whose start that cancel aborted (`context canceled`,
    /// [`caught_mcp_init_was_cancelled`]). No server failed and
    /// they are no reply, so they go nowhere: not to the transcript, nor to
    /// the turn's provider-error read, and they confirm no steer. A start
    /// that failed for a cause of its own still goes out as text: a stopped
    /// turn has no error to say it in. A verification banner held as its link
    /// ends is caught, not let out: it is dropped, and no one is asked. So
    /// are agy's words for its harness lost: no reply either.
    pub(crate) fn flush_stopped(&mut self) -> Vec<AgentEvent> {
        let mut out = self.flush_release_catching_mcp_init();
        // A stopped turn fails on nothing: no one is asked to verify.
        out.retain(|event| !event.is_verification());
        self.stop_aborted_mcp = self.release_mcp_init_unless_cancelled(&mut out);
        if self.stop_aborted_mcp {
            tracing::info!(
                target: "zeron_harness::acp",
                "a stop or interrupt aborted MCP init; dropping its words"
            );
        }
        out
    }

    /// [`Self::flush`] for a prompt a `session/cancel` of Pill's reached (a
    /// steer's preempt) that ends with no answer: the agent died on it, or
    /// fell silent. As there, the banner is read and held text goes out, but
    /// agy's words for an MCP server whose start that cancel aborted
    /// ([`caught_mcp_init_was_cancelled`]) go nowhere, as on a stop: sent as
    /// text they would show as the reply, and confirm the steers the prompt
    /// carried though agy may never have taken it. A start that failed for a
    /// cause of its own goes out as text: the turn fails on the exit or the
    /// silence, not on it.
    pub(crate) fn flush_preempted(&mut self) -> Vec<AgentEvent> {
        let mut out = self.flush_catching_mcp_init();
        if self.release_mcp_init_unless_cancelled(&mut out) {
            tracing::info!(
                target: "zeron_harness::acp",
                "a cancel aborted MCP init on a prompt never answered; dropping its words"
            );
        }
        out
    }

    /// [`Self::flush`] for a prompt no cancel of Pill's reached that ends with
    /// no answer: the agent died on it, or fell silent. agy's words for its
    /// harness lost go nowhere ([`caught_loss`]): sent as text they would show
    /// as the reply, and confirm the steers the prompt carried though it never
    /// ran. Anything else held goes out as there.
    pub(crate) fn flush_unanswered(&mut self) -> Vec<AgentEvent> {
        let mut out = self.flush_catching_mcp_init();
        if let Some(text) = self.take_mcp_init().filter(|text| !drop_loss(text)) {
            out.push(AgentEvent::TextDelta { text });
        }
        out
    }

    /// The caught words for an MCP start ([`Self::take_mcp_init`]) go on to
    /// `out` as the text they were, unless they say a cancel aborted it:
    /// those are dropped, and true is returned. Those for agy's harness lost
    /// are dropped too.
    fn release_mcp_init_unless_cancelled(&mut self, out: &mut Vec<AgentEvent>) -> bool {
        match self.take_mcp_init() {
            Some(text) if drop_loss(&text) => false,
            Some(text) if caught_mcp_init_was_cancelled(&text) => true,
            Some(text) => {
                out.push(AgentEvent::TextDelta { text });
                false
            }
            None => false,
        }
    }

    /// Whether the turn, closed on [`Self::flush_stopped`], ended on an MCP
    /// start the stop's cancel aborted: agy took that cancel, whatever stop
    /// reason it gave. Until [`Self::new_turn`].
    pub(crate) fn stop_aborted_mcp_init(&self) -> bool {
        self.stop_aborted_mcp
    }

    /// The text segment ends: what is held goes out, any Google sign-in link
    /// in it cut of its query, but for a verification banner whose link ran
    /// to its end ([`is_streamed_validation_banner`]), which is caught where
    /// `catch`: anywhere but once the turn's Done is settled, when no one reads
    /// it ([`Self::flush_release`]).
    fn flush_banner(&mut self, catch: bool) -> Vec<AgentEvent> {
        self.segment = Segment::Open;
        self.at_line_start = true;
        self.last_char = None;
        let mut held = std::mem::take(&mut *self.held);
        if catch && self.banner.is_none() && is_streamed_validation_banner(&held) {
            self.catch_banner(&held);
            // The link was read as it ends here: nothing said later in the
            // turn is more of it.
            self.asked.push("\n");
            held.clear();
        }
        let mut text = self.scrub.push(&held);
        text.push_str(&self.scrub.flush());
        if text.is_empty() {
            Vec::new()
        } else {
            vec![AgentEvent::TextDelta { text }]
        }
    }

    /// A new prompt turn: forget the last turn's banner and segment.
    pub(crate) fn new_turn(&mut self) {
        self.echo.new_turn();
        self.segment = Segment::Open;
        self.held.clear();
        self.banner = None;
        self.banner_query_open = false;
        self.at_line_start = true;
        self.last_char = None;
        self.suspect = None;
        self.suspect_sealed = false;
        self.cancelled = false;
        self.calls.clear();
        self.scrub = GoogleLinkScrub::default();
        self.mcp_init = None;
        self.stop_aborted_mcp = false;
        self.asked = AskedToVerify::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIVE: &str = "Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 51 minutes, 9 seconds.";

    fn text(t: &str) -> AgentEvent {
        AgentEvent::TextDelta { text: t.into() }
    }

    fn texts(events: &[AgentEvent]) -> String {
        events
            .iter()
            .filter_map(|e| match e {
                AgentEvent::TextDelta { text } => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    fn feed(gate: &mut QuotaBannerGate, chunks: &[&str]) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        for c in chunks {
            out.extend(gate.pass(text(c)));
        }
        out
    }

    #[test]
    fn detector_matches_router_semantics() {
        assert!(is_quota_banner(LIVE));
        assert!(is_quota_banner("  usage limit reached  \nYOU HAVE REACHED YOUR CURRENT QUOTA."));
        assert!(!is_quota_banner("Usage Limit Reached"));
        assert!(!is_quota_banner("Note: Usage Limit Reached\nYou have reached your current quota"));
        assert!(!is_quota_banner("You have reached your current quota"));
    }

    /// Every banner the gate catches is one the shared detector reads as
    /// the banner, so the engine's stale-replay check sees the same text.
    #[test]
    fn caught_banners_match_the_shared_detector() {
        for chunks in [
            vec![LIVE],
            vec!["Usage Limit", " Reached\n\n", "You have reached your current quota for this period."],
            vec!["\n  usage limit reached\n", "\nYOU HAVE REACHED YOUR CURRENT QUOTA. reset in 2 hours"],
        ] {
            let mut gate = QuotaBannerGate::new(true);
            feed(&mut gate, &chunks);
            let banner = gate.banner().expect("caught");
            assert!(zeron_proto::is_antigravity_quota_banner(&banner), "{banner:?}");
        }
    }

    #[test]
    fn single_chunk_banner_is_swallowed_and_captured() {
        let mut gate = QuotaBannerGate::new(true);
        let out = feed(&mut gate, &[LIVE]);
        assert!(out.is_empty(), "{out:?}");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        assert!(gate.flush().is_empty());
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
    }

    #[test]
    fn split_chunk_banner_is_swallowed_with_trailing_reset_chunk() {
        let mut gate = QuotaBannerGate::new(true);
        let out = feed(
            &mut gate,
            &[
                "Us",
                "age Limit",
                " Reached\n",
                "\n",
                "You have reached your ",
                "current quota for this period. ",
                "Your limit will reset in 51 minutes, 9 seconds.",
            ],
        );
        assert!(out.is_empty(), "{out:?}");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
    }

    #[test]
    fn ordinary_prose_passes_on_its_first_character() {
        let mut gate = QuotaBannerGate::new(true);
        let out = feed(&mut gate, &["Hello", " world"]);
        assert_eq!(out.len(), 2);
        assert_eq!(texts(&out), "Hello world");
        assert!(gate.banner().is_none());
    }

    /// The optional-MCP skip: agy's words for an MCP server that failed to
    /// start, streamed in any split, never reach the transcript when the
    /// turn ends on them; caught for the turn's provider-error read.
    #[test]
    fn an_mcp_init_failure_the_turn_ends_on_is_caught_unemitted() {
        const FIX_IT: &str = ". Fix the MCP server, or remove it from your configuration and start a new session, to continue.";
        for whole in [
            format!("The MCP server 'me-rowan-dia' failed to initialize: refused: runs other programs or code{FIX_IT}"),
            "MCP load failed for me-rowan-flighty: calling \"initialize\": this MCP server's session ended before it answered".to_owned(),
            "Agent execution error: MCP load failed for docs: 401 Unauthorized".to_owned(),
        ] {
            for split in [1, 7, 23, whole.len()] {
                let mut gate = QuotaBannerGate::new(true);
                let (a, b) = whole.split_at(split.min(whole.len()));
                let mut out = gate.pass(text(a));
                out.extend(gate.pass(AgentEvent::Usage {
                    input_tokens: 1,
                    output_tokens: 1,
                    cache_read_tokens: None,
                    cache_write_tokens: None,
                    reasoning_tokens: None,
                }));
                out.extend(gate.pass(text(b)));
                assert_eq!(texts(&out), "", "{whole:?} at {split}");
                assert_eq!(texts(&gate.flush_catching_mcp_init()), "");
                assert_eq!(gate.take_mcp_init().as_deref(), Some(whole.as_str()));
                assert_eq!(gate.take_mcp_init(), None, "taken once");
                assert!(gate.banner().is_none());
            }
            // Where the turn's end is not read for it, it goes out as text.
            let mut gate = QuotaBannerGate::new(true);
            assert!(gate.pass(text(&whole)).is_empty());
            assert_eq!(texts(&gate.flush()), whole);
            assert_eq!(gate.take_mcp_init(), None);
            let mut gate = QuotaBannerGate::new(true);
            assert!(gate.pass(text(&whole)).is_empty());
            assert_eq!(texts(&gate.flush_release()), whole);
            assert_eq!(gate.take_mcp_init(), None);
        }
    }

    /// agy's words for its harness lost, that process's stderr below them:
    /// held in any split, whatever the stderr says, across what agy streams
    /// beside them and the calls it closes behind them, and caught where the
    /// turn ends on them. An end no one reads them at drops them: they are no
    /// reply, and confirm no steer.
    #[test]
    fn a_lost_harness_the_turn_ends_on_is_caught_unemitted() {
        const DUMP: &str = "\nHarness stderr:\nE1226 server.go:12] permission denied\n\n```\ncontext canceled\n";
        const LOST: &str = "Agent connection was lost and could not be re-established: ";
        for whole in [
            format!("{LOST}Failed to rebuild agent: Harness process exited with code -15.{DUMP}"),
            format!("{LOST}Failed to rebuild agent: Failed to read length from stdout. Stderr: panic: boom\n\ngoroutine 1 [running]:\n"),
            format!("{LOST}no close frame received or sent"),
            format!("Agent execution error: Harness process exited unexpectedly (WS close code 1006).{DUMP}"),
        ] {
            for split in (1..=whole.len()).filter(|at| whole.is_char_boundary(*at)) {
                let mut gate = QuotaBannerGate::new(true);
                let (a, b) = whole.split_at(split);
                let mut out = gate.pass(text(a));
                out.extend(gate.pass(AgentEvent::ReasoningDelta { text: "Hm.".into() }));
                out.extend(gate.pass(text(b)));
                let beside = gate.pass(tool_failed("open"));
                assert_eq!(beside.len(), 1, "a call it gave up on goes out");
                out.extend(beside);
                assert_eq!(texts(&out), "", "{whole:?} at {split}");
                assert_eq!(texts(&gate.flush_catching_mcp_init()), "", "{whole:?} at {split}");
                assert_eq!(gate.take_mcp_init().as_deref(), Some(whole.as_str()));
            }
            for end in [QuotaBannerGate::flush_stopped, QuotaBannerGate::flush_preempted, QuotaBannerGate::flush_unanswered] {
                let mut gate = QuotaBannerGate::new(true);
                assert!(gate.pass(text(&whole)).is_empty());
                assert!(end(&mut gate).is_empty(), "{whole:?}");
                assert_eq!(gate.take_mcp_init(), None);
                assert!(!gate.stop_aborted_mcp_init(), "no MCP start of the stop's");
            }
        }
    }

    /// Prose that opens alike goes out the moment it cannot be agy's words
    /// for its harness lost, and those words go out whole where the agent
    /// goes on past them.
    #[test]
    fn prose_opening_like_a_lost_harness_goes_out() {
        const EXITED: &str = "Agent execution error: Harness process exited unexpectedly (WS close code 1006).";
        for prose in [
            "Agent connections look fine.",
            "Agent connection was lost and could not be re-established: `agy` prints that.",
            "Agent connection was lost and could not be re-established: here is why.\nThe harness",
            "Agent execution error: Harness process exited early",
            "Agent execution error: Harness process exited unexpectedly (WS close code 1006). That",
            "Agent execution error: Harness process exited with code -15.\n\nThat",
        ] {
            let mut gate = QuotaBannerGate::new(true);
            let out: String = prose.chars().map(|c| texts(&gate.pass(text(&c.to_string())))).collect();
            assert_eq!(out, prose);
        }
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text(EXITED)).is_empty());
        let out = gate.pass(tool_call("new"));
        assert_eq!((texts(&out).as_str(), out.len()), (EXITED, 2), "its words, then the call: {out:?}");
        assert_eq!(texts(&gate.pass(text("Done."))), "Done.");
        // The MCP words an unanswered prompt ends on still go out as text.
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text("MCP load failed for docs: read: EOF")).is_empty());
        assert_eq!(texts(&gate.flush_unanswered()), "MCP load failed for docs: read: EOF");
    }

    /// #25324 Step 4 (P2-4): a Google sign-in link in caught MCP words is
    /// cut of its query and fragment before it is kept: the turn's error
    /// never carries its one-time token.
    #[test]
    fn a_caught_mcp_init_failure_never_keeps_a_sign_in_token() {
        let whole = "MCP load failed for docs: Get \"https://accounts.google.com/ServiceLogin?plt=SECRET&x=1#frag\": EOF";
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text(whole)).is_empty());
        assert_eq!(texts(&gate.flush_catching_mcp_init()), "");
        let caught = gate.take_mcp_init().expect("caught");
        assert!(!caught.contains("plt=") && !caught.contains("SECRET") && !caught.contains("#frag"), "{caught}");
        assert!(caught.contains("https://accounts.google.com/ServiceLogin"), "{caught}");
        assert!(zeron_proto::mcp_init_failure_info(&caught).is_some(), "{caught}");
    }

    /// #32736 M2: a preempted prompt agy never settled closes on
    /// `flush_release_catching_mcp_init`: a held segment that is nothing but
    /// agy's MCP words is caught (for the caller to drop or release), while
    /// a glued banner only suspected goes out as prose, prose is never
    /// held back, and a banner already caught stays caught.
    #[test]
    fn a_forced_end_catches_held_mcp_words_and_releases_everything_else() {
        let cancelled = "The MCP server 'dia' failed to initialize: context canceled. Fix the MCP server, or remove it from your configuration and start a new session, to continue.";
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text(cancelled)).is_empty());
        assert_eq!(texts(&gate.flush_release_catching_mcp_init()), "");
        assert_eq!(gate.take_mcp_init().as_deref(), Some(cancelled));
        assert!(gate.banner().is_none());
        // After prose and a tool call: a segment of its own, still caught;
        // the prose went out as it streamed.
        let mut gate = QuotaBannerGate::new(true);
        let mut out = gate.pass(text("Checking the logs now."));
        out.extend(gate.pass(tool_call("agy:2")));
        out.extend(gate.pass(text(cancelled)));
        assert_eq!(texts(&out), "Checking the logs now.");
        assert_eq!(texts(&gate.flush_release_catching_mcp_init()), "");
        assert_eq!(gate.take_mcp_init().as_deref(), Some(cancelled));
        // A glued banner only suspected: out as the prose it may have been.
        let mut gate = QuotaBannerGate::new(true);
        let out = gate.pass(text(&format!("Running the suite now.{LIVE}")));
        assert_eq!(texts(&out), "Running the suite now.");
        assert_eq!(texts(&gate.flush_release_catching_mcp_init()), LIVE);
        assert_eq!(gate.take_mcp_init(), None);
        assert!(gate.banner().is_none());
        // Prose that only opens like agy's words: let go, never caught.
        let mut gate = QuotaBannerGate::new(true);
        let line = "The MCP server 'docs' failed to initialize again, so I filed it.";
        assert!(gate.pass(text(line)).is_empty());
        assert_eq!(texts(&gate.flush_release_catching_mcp_init()), line);
        assert_eq!(gate.take_mcp_init(), None);
        // A banner caught whole stays caught, and nothing else is.
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text(LIVE)).is_empty());
        assert_eq!(texts(&gate.flush_release_catching_mcp_init()), "");
        assert_eq!(gate.take_mcp_init(), None);
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        // Disabled (every harness but Antigravity): nothing held, nothing caught.
        let mut gate = QuotaBannerGate::new(false);
        assert_eq!(texts(&gate.pass(text(cancelled))), cancelled);
        assert!(gate.flush_release_catching_mcp_init().is_empty());
        assert_eq!(gate.take_mcp_init(), None);
    }

    /// #54819 N2: a stopped or interrupted turn closes on `flush_stopped`:
    /// agy's words for an MCP start the stop's own cancel aborted go nowhere,
    /// while everything else held goes out as text: prose, a glued banner
    /// only suspected, and a start that failed for a cause of its own.
    #[test]
    fn a_stop_drops_the_mcp_start_it_aborted_and_releases_everything_else() {
        let words = |cause: &str| {
            format!(
                "The MCP server 'dia' failed to initialize: {cause}. Fix the MCP server, or remove it from your configuration and start a new session, to continue."
            )
        };
        for cancelled in [
            words("context canceled"),
            words("calling \"initialize\": Context Cancelled"),
            "Agent execution error: MCP load failed for dia: context canceled".to_owned(),
            // Behind a line break: caught trimmed, so read trimmed too.
            format!("\n{}", words("context canceled")),
            format!("\r\n \n{}\n", words("context canceled")),
        ] {
            let mut gate = QuotaBannerGate::new(true);
            assert!(gate.pass(text(&cancelled)).is_empty());
            assert!(gate.flush_stopped().is_empty(), "{cancelled:?}");
            assert!(gate.stop_aborted_mcp_init(), "{cancelled:?}");
            assert_eq!(gate.take_mcp_init(), None, "{cancelled:?}");
            assert!(
                gate.flush_release().is_empty(),
                "nothing left held: {cancelled:?}"
            );
        }
        // After prose and a tool call: the prose went out as it streamed.
        let mut gate = QuotaBannerGate::new(true);
        let mut out = gate.pass(text("Checking the logs now."));
        out.extend(gate.pass(tool_call("agy:2")));
        out.extend(gate.pass(text(&words("context canceled"))));
        out.extend(gate.flush_stopped());
        assert_eq!(texts(&out), "Checking the logs now.");
        // A cause of its own, a server merely named so, prose that only
        // opens like agy's words, and a glued banner: out as text.
        for said in [
            words("EOF"),
            words("EOF").replace("'dia'", "'context canceled'"),
            "The MCP server 'docs' failed to initialize again, so I filed it.".to_owned(),
        ] {
            let mut gate = QuotaBannerGate::new(true);
            assert!(gate.pass(text(&said)).is_empty());
            assert_eq!(texts(&gate.flush_stopped()), said);
            assert_eq!(gate.take_mcp_init(), None, "{said:?}");
            assert!(!gate.stop_aborted_mcp_init(), "{said:?}");
        }
        // Said of the one turn: the next starts without it.
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text(&words("context canceled"))).is_empty());
        assert!(gate.flush_stopped().is_empty());
        assert!(gate.stop_aborted_mcp_init());
        gate.new_turn();
        assert!(!gate.stop_aborted_mcp_init());
        let mut gate = QuotaBannerGate::new(true);
        let mut out = feed(&mut gate, &["Checking.", LIVE]);
        out.extend(gate.flush_stopped());
        assert_eq!(texts(&out), format!("Checking.{LIVE}"));
        assert!(gate.banner().is_none());
        // Disabled (every harness but Antigravity): nothing held or dropped.
        let mut gate = QuotaBannerGate::new(false);
        assert_eq!(
            texts(&gate.pass(text(&words("context canceled")))),
            words("context canceled")
        );
        assert!(gate.flush_stopped().is_empty());
    }

    /// #55771: a preempted prompt that ends unanswered closes on
    /// `flush_preempted`: the start the preempt aborted goes nowhere, a start
    /// that failed of itself and prose go out as text, and a banner is still
    /// read (where a stop leaves it unread).
    #[test]
    fn an_unanswered_preempt_drops_the_mcp_start_it_aborted_and_still_reads_the_banner() {
        let words = |cause: &str| {
            format!(
                "The MCP server 'dia' failed to initialize: {cause}. Fix the MCP server, or remove it from your configuration and start a new session, to continue."
            )
        };
        for cancelled in [words("context canceled"), format!("\n{}", words("context canceled"))] {
            let mut gate = QuotaBannerGate::new(true);
            gate.cancel_sent(0);
            assert!(gate.pass(text(&cancelled)).is_empty());
            assert!(gate.flush_preempted().is_empty(), "{cancelled:?}");
            assert_eq!(gate.take_mcp_init(), None, "{cancelled:?}");
            assert!(gate.flush_release().is_empty(), "nothing left held: {cancelled:?}");
            assert!(!gate.stop_aborted_mcp_init(), "no stop: {cancelled:?}");
        }
        for said in [
            words("EOF"),
            "The MCP server 'docs' failed to initialize again, so I filed it.".to_owned(),
        ] {
            let mut gate = QuotaBannerGate::new(true);
            gate.cancel_sent(0);
            assert!(gate.pass(text(&said)).is_empty());
            assert_eq!(texts(&gate.flush_preempted()), said);
            assert_eq!(gate.take_mcp_init(), None, "{said:?}");
        }
        let mut gate = QuotaBannerGate::new(true);
        gate.cancel_sent(0);
        let mut out = feed(&mut gate, &["Checking.", LIVE]);
        out.extend(gate.flush_preempted());
        assert_eq!(texts(&out), "Checking.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        // Disabled (every harness but Antigravity): nothing held or dropped.
        let mut gate = QuotaBannerGate::new(false);
        assert_eq!(texts(&gate.pass(text(&words("context canceled")))), words("context canceled"));
        assert!(gate.flush_preempted().is_empty());
    }

    /// #25324 Step 4 (M1): thinking, the commands list and a subagent's
    /// traffic never end the held run, as they never end the provider-error
    /// read's (`provider_error::LastTextRun`): what is caught is that run.
    #[test]
    fn metadata_never_splits_held_mcp_words() {
        let whole = "MCP load failed for docs: read: EOF";
        let (a, b) = whole.split_at(12);
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text(a)).is_empty());
        let out = gate.pass(AgentEvent::AvailableCommands { commands: Vec::new() });
        assert!(matches!(out.as_slice(), [AgentEvent::AvailableCommands { .. }]), "{out:?}");
        let out = gate.pass(AgentEvent::ReasoningDelta { text: "Thinking.".into() });
        assert!(matches!(out.as_slice(), [AgentEvent::ReasoningDelta { .. }]), "{out:?}");
        assert!(gate.pass(text(b)).is_empty());
        assert_eq!(texts(&gate.flush_catching_mcp_init()), "");
        assert_eq!(gate.take_mcp_init().as_deref(), Some(whole));
        // Prose, then thinking: it still starts a new segment, as before.
        let mut gate = QuotaBannerGate::new(true);
        assert_eq!(texts(&gate.pass(text("Checking the logs now."))), "Checking the logs now.");
        gate.pass(AgentEvent::ReasoningDelta { text: "Thinking.".into() });
        assert!(gate.pass(text(whole)).is_empty());
        assert_eq!(texts(&gate.flush_catching_mcp_init()), "");
        assert_eq!(gate.take_mcp_init().as_deref(), Some(whole));
    }

    /// Prose that only opens like agy's words goes out as soon as it cannot
    /// be them, or at the turn's end as the prose it is; never caught.
    #[test]
    fn prose_opening_like_an_mcp_init_failure_is_never_caught() {
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text("The MCP server 'docs' failed to initialize")).is_empty());
        let out = gate.pass(text(": EOF\nso I restarted it and carried on."));
        assert_eq!(texts(&out), "The MCP server 'docs' failed to initialize: EOF\nso I restarted it and carried on.");
        assert_eq!(texts(&gate.pass(text(" More."))), " More.");
        assert!(gate.flush_catching_mcp_init().is_empty());
        assert_eq!(gate.take_mcp_init(), None);
        // One line with no remedy: held, then let go at the turn's end.
        let mut gate = QuotaBannerGate::new(true);
        let line = "The MCP server 'docs' failed to initialize again, so I filed it.";
        assert!(gate.pass(text(line)).is_empty());
        assert_eq!(texts(&gate.flush_catching_mcp_init()), line);
        assert_eq!(gate.take_mcp_init(), None);
        // A tool call after it: it was the agent's, released ahead of it.
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text("MCP load failed for docs: EOF")).is_empty());
        let out = gate.pass(AgentEvent::ToolResult {
            id: "t1".into(),
            is_error: false,
            output: None,
            diff: None,
            preview_paths: Vec::new(),
            image_payloads: Vec::new(),
            exit_code: None,
        });
        assert_eq!(texts(&out), "MCP load failed for docs: EOF");
        // Ordinary prose still passes at its first character.
        let mut gate = QuotaBannerGate::new(true);
        assert_eq!(texts(&gate.pass(text("Hello"))), "Hello");
        // Disabled (every other harness): nothing held.
        let mut gate = QuotaBannerGate::new(false);
        assert_eq!(texts(&gate.pass(text("MCP load failed for docs: EOF"))), "MCP load failed for docs: EOF");
    }

    #[test]
    fn prose_that_starts_like_the_title_is_released_once_it_diverges() {
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text("Usa")).is_empty());
        let out = gate.pass(text("ge of this API is simple."));
        assert_eq!(texts(&out), "Usage of this API is simple.");
        // Passing through from now on.
        assert_eq!(texts(&gate.pass(text(" More."))), " More.");
        assert!(gate.banner().is_none());
    }

    #[test]
    fn mid_paragraph_mention_never_triggers() {
        let mut gate = QuotaBannerGate::new(true);
        let body = "When Antigravity says \"Usage Limit Reached\"\nYou have reached your current quota, wait.";
        let out = feed(&mut gate, &[body]);
        assert_eq!(texts(&out), body);
        assert!(gate.banner().is_none());
    }

    #[test]
    fn title_without_body_line_is_released() {
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text("Usage Limit Reached\n")).is_empty());
        // The next line is not the body: released at once.
        let out = gate.pass(text("Here is how limits work."));
        assert_eq!(texts(&out), "Usage Limit Reached\nHere is how limits work.");
        assert!(gate.banner().is_none());
    }

    #[test]
    fn title_only_flushes_on_turn_end() {
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text("Usage Limit Reached")).is_empty());
        assert_eq!(texts(&gate.flush()), "Usage Limit Reached");
        assert!(gate.banner().is_none());
    }

    #[test]
    fn hold_is_bounded() {
        let mut gate = QuotaBannerGate::new(true);
        // Whitespace alone is held, but never past the cap.
        let filler = " ".repeat(HOLD_MAX);
        assert!(gate.pass(text(&filler)).is_empty());
        let out = gate.pass(text("  "));
        assert_eq!(texts(&out), format!("{filler}  "));
    }

    #[test]
    fn non_text_event_flushes_held_prefix_first_then_resets_segment() {
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text("Us")).is_empty());
        let out = gate.pass(AgentEvent::AssistantMessageCompleted {
            assistant_message_id: "a1".into(),
        });
        assert!(matches!(&out[0], AgentEvent::TextDelta { text } if text == "Us"));
        assert!(matches!(&out[1], AgentEvent::AssistantMessageCompleted { .. }));
        // A banner after a tool result is a fresh anchored segment.
        assert!(feed(&mut gate, &[LIVE]).is_empty());
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
    }

    #[test]
    fn banner_after_prose_and_a_tool_call_is_caught() {
        let mut gate = QuotaBannerGate::new(true);
        let mut out = feed(&mut gate, &["Let me check the files."]);
        out.extend(gate.pass(AgentEvent::ReasoningDelta { text: "hm".into() }));
        out.extend(feed(&mut gate, &["Usage Limit Reached\n\n", "You have reached your current quota."]));
        assert_eq!(texts(&out), "Let me check the files.");
        assert!(gate.banner().is_some());
    }

    /// Review 1 P2-5: the banner in its own chunk after output already
    /// streamed in the same segment (no tool call between) is caught, as
    /// pill-router's after-output mock sends it; a chunk that quotes it
    /// mid-line, or only part of it, is not.
    #[test]
    fn a_banner_after_streamed_output_is_caught() {
        let mut gate = QuotaBannerGate::new(true);
        let mut out = feed(&mut gate, &["I'll start by reading the files.\n"]);
        out.extend(feed(&mut gate, &[LIVE]));
        assert_eq!(texts(&out), "I'll start by reading the files.\n");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));

        // Same, with the newline leading the banner's own chunk.
        let mut gate = QuotaBannerGate::new(true);
        let mut out = feed(&mut gate, &["Reading the files."]);
        out.extend(feed(&mut gate, &[&format!("\n\n{LIVE}")]));
        assert_eq!(texts(&out), "Reading the files.");
        assert!(gate.banner().is_some());

        // Mid-line, or only its title: prose.
        let mut gate = QuotaBannerGate::new(true);
        let quoted = feed(&mut gate, &["Antigravity then says: ", LIVE]);
        assert_eq!(texts(&quoted), format!("Antigravity then says: {LIVE}"));
        let mut gate = QuotaBannerGate::new(true);
        let title = feed(&mut gate, &["Here:\n", "Usage Limit Reached\n", "is what it says."]);
        assert_eq!(texts(&title), "Here:\nUsage Limit Reached\nis what it says.");
        assert!(gate.banner().is_none());
    }

    #[test]
    fn a_caught_banner_is_capped() {
        let mut gate = QuotaBannerGate::new(true);
        feed(&mut gate, &[LIVE]);
        let tail = "é".repeat(BANNER_MAX);
        feed(&mut gate, &[&tail, &tail]);
        let banner = gate.banner().unwrap();
        assert!(banner.len() <= BANNER_MAX, "{}", banner.len());
        assert!(banner.starts_with("Usage Limit Reached"));
    }

    #[test]
    fn new_turn_forgets_the_banner() {
        let mut gate = QuotaBannerGate::new(true);
        feed(&mut gate, &[LIVE]);
        gate.new_turn();
        assert!(gate.banner().is_none());
        assert_eq!(texts(&feed(&mut gate, &["Hi"])), "Hi");
    }

    /// The cancel echo is dropped ahead of the banner logic, only once a
    /// cancel went out, and only until the turn ends.
    #[test]
    fn a_cancel_echo_is_dropped_once_a_cancel_went_out() {
        const ECHO: &str = "The request was cancelled by the client.";
        let mut gate = QuotaBannerGate::new(true);
        assert_eq!(
            texts(&feed(&mut gate, &["Reading the ", "files"])),
            "Reading the files"
        );
        gate.cancel_sent(0);
        let mut out = feed(
            &mut gate,
            &[
                " now\n",
                "\nThe request was can",
                "celled by the client.",
                "\n",
            ],
        );
        out.extend(gate.flush());
        assert_eq!(texts(&out), " now");
        // The banner logic still reads what follows a dropped echo.
        assert!(feed(&mut gate, &[LIVE]).is_empty());
        assert!(gate.banner().is_some());
        gate.new_turn();
        assert_eq!(texts(&feed(&mut gate, &[ECHO])), ECHO);
        // Off for every other harness, armed or not.
        let mut off = QuotaBannerGate::new(false);
        off.cancel_sent(0);
        assert_eq!(texts(&feed(&mut off, &[ECHO])), ECHO);
    }

    /// The live verification banner: one chunk, its link's query (with its
    /// one-time `plt=` token) carrying it past [`HOLD_MAX`].
    fn verify_live() -> String {
        format!(
            "Verify your account to continue.\n\nVerify your account: https://accounts.google.com/v3/signin/continue?plt={}&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser",
            "AKeyQ".repeat(120)
        )
    }

    const VERIFY_SAID: &str =
        "Verify your account to continue.\n\nVerify your account: https://accounts.google.com/v3/signin/continue";

    /// Nothing of the link's query is kept: not in the banner said, not in
    /// what the gate holds.
    fn assert_no_query(gate: &QuotaBannerGate) {
        for kept in [gate.banner().unwrap_or_default(), gate.banner.clone().unwrap_or_default(), gate.held.clone()] {
            for said in ["plt=", "AKeyQ", "continue=", "authuser", "sarp", "?"] {
                assert!(!kept.contains(said), "{kept:?} holds {said}");
            }
        }
    }

    #[test]
    fn a_verification_banner_past_the_hold_in_one_chunk_is_caught_and_cut() {
        let live = verify_live();
        assert!(live.len() > HOLD_MAX, "not a test: {}", live.len());
        let mut gate = QuotaBannerGate::new(true);
        let out = feed(&mut gate, &[&live]);
        assert!(out.is_empty(), "{out:?}");
        assert!(gate.banner().is_none(), "its link may go on");
        // The turn's end says it to the host, its address whole, once, and
        // nothing else of it.
        assert_eq!(asked(&gate.flush()), vec![live.split("account: ").nth(1).unwrap().to_owned()]);
        assert_eq!(gate.banner().as_deref(), Some(VERIFY_SAID));
        assert_no_query(&gate);
        assert!(gate.flush().is_empty());
        assert_eq!(gate.banner().as_deref(), Some(VERIFY_SAID));
        // Its own case and spacing, and a leading blank line, as said.
        let mut gate = QuotaBannerGate::new(true);
        let shouted = format!("\n  {}", live.replacen("Verify your account to continue.", "VERIFY YOUR ACCOUNT TO CONTINUE.  ", 1));
        assert!(feed(&mut gate, &[&shouted, "\n"]).is_empty());
        assert!(gate.banner().is_some_and(|b| b.ends_with("https://accounts.google.com/v3/signin/continue")));
        assert_no_query(&gate);
    }

    /// The addresses `events` hand the host, and nothing else in them.
    fn asked(events: &[AgentEvent]) -> Vec<String> {
        events
            .iter()
            .map(|event| match event {
                AgentEvent::VerificationAction(action) => action.verification_url.clone(),
                other => panic!("more than the verification: {other:?}"),
            })
            .collect()
    }

    /// The host is told the address however it streamed, but not of a turn
    /// the member stopped, one that is over or one before; and the gate's
    /// `Debug` never shows it. One too long is no banner at all.
    #[test]
    fn a_caught_verification_is_told_once_and_only_of_the_turn_that_fails_on_it() {
        let live = verify_live();
        let link = live.split("account: ").nth(1).unwrap().to_owned();
        for size in [1, 7, 64, live.len()] {
            let mut gate = QuotaBannerGate::new(true);
            let chunks: Vec<String> = live.as_bytes().chunks(size).map(|c| String::from_utf8(c.to_vec()).unwrap()).collect();
            let chunks: Vec<&str> = chunks.iter().map(String::as_str).collect();
            assert!(feed(&mut gate, &chunks).is_empty());
            assert!(!format!("{gate:?}").contains("AKeyQ"), "{size}");
            assert_eq!(asked(&gate.flush_catching_mcp_init()), vec![link.clone()], "{size}");
        }
        let caught = |text: &str| {
            let mut gate = QuotaBannerGate::new(true);
            assert!(feed(&mut gate, &[text]).is_empty());
            gate
        };
        let mut stopped = caught(&live);
        assert!(stopped.flush_stopped().is_empty() && stopped.flush().is_empty());
        let mut done = caught(&live);
        assert_eq!(texts(&done.flush_release()), VERIFY_SAID, "its Done is settled");
        assert!(done.flush().is_empty() && done.banner().is_none());
        let mut next = caught(&live);
        next.new_turn();
        assert!(next.flush().is_empty());
        let long = live.replace("plt=", &format!("x={}&plt=", "a".repeat(5_000)));
        for chunks in [vec![long.as_str()], vec![&long[..300], &long[300..4_000], &long[4_000..]]] {
            let mut gate = QuotaBannerGate::new(true);
            let mut out = feed(&mut gate, &chunks);
            out.extend(gate.flush());
            assert_eq!(texts(&out), VERIFY_SAID, "too long to be taken");
            assert!(gate.banner().is_none());
        }
        assert!(caught(LIVE).flush().is_empty(), "the usage limit asks for nothing");
        // What follows the link is no part of it.
        assert_eq!(asked(&caught(&format!("{live}\n\nThen try again?")).flush()), vec![link]);
    }

    /// Its Done already out, no one reads a banner: one held as its link
    /// ends goes out as text, however it streamed and whatever came before
    /// it, its token cut and no one asked to verify. One caught as it
    /// streamed (its link's end was in) stays caught.
    #[test]
    fn a_verification_held_once_the_done_is_out_is_text_with_its_link_cut() {
        let live = verify_live();
        for before in ["", "On it.\n"] {
            for size in [1, 7, 64, live.len()] {
                let mut gate = QuotaBannerGate::new(true);
                let chunks: Vec<String> = live.as_bytes().chunks(size).map(|c| String::from_utf8(c.to_vec()).unwrap()).collect();
                let mut out = feed(&mut gate, &[before]);
                out.extend(feed(&mut gate, &chunks.iter().map(String::as_str).collect::<Vec<_>>()));
                out.extend(gate.flush_release());
                assert_eq!(texts(&out), format!("{before}{VERIFY_SAID}"), "{size}");
                assert!(!out.iter().any(AgentEvent::is_verification), "{size}");
                assert!(gate.flush().is_empty() && gate.banner().is_none(), "{size}");
                assert_no_query(&gate);
            }
        }
        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[&live, "\n"]).is_empty());
        assert!(gate.asked.0.is_some());
        assert!(gate.flush_release().is_empty());
        assert_eq!(gate.banner().as_deref(), Some(VERIFY_SAID));
        assert_no_query(&gate);
        // Its address, the token in it, is let go of there and then.
        assert!(gate.asked.0.is_none());
        assert!(gate.flush().is_empty() && gate.flush_catching_mcp_init().is_empty());
        // Past the preempt deadline the banner is read still: caught, and asked.
        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[&live]).is_empty());
        assert_eq!(asked(&gate.flush_release_catching_mcp_init()).len(), 1);
        assert_eq!(gate.banner().as_deref(), Some(VERIFY_SAID));
    }

    /// Split anywhere, in two chunks or in many, it is caught and cut the
    /// same, and nothing of it is ever emitted.
    #[test]
    fn a_verification_banner_split_anywhere_is_caught_and_cut() {
        let live = verify_live();
        let link = live.split("account: ").nth(1).unwrap();
        let bounds: Vec<usize> = live.char_indices().map(|(at, _)| at).skip(1).collect();
        for at in bounds.iter().copied() {
            let mut gate = QuotaBannerGate::new(true);
            let out = feed(&mut gate, &[&live[..at], &live[at..]]);
            assert!(out.is_empty(), "split at {at}: {out:?}");
            assert_eq!(asked(&gate.flush()), [link], "split at {at}");
            assert_eq!(gate.banner().as_deref(), Some(VERIFY_SAID), "split at {at}");
            assert_no_query(&gate);
        }
        for size in [1, 2, 3, 7, 16, 61] {
            let chunks: Vec<String> = live.as_bytes().chunks(size).map(|c| String::from_utf8(c.to_vec()).unwrap()).collect();
            let chunks: Vec<&str> = chunks.iter().map(String::as_str).collect();
            let mut gate = QuotaBannerGate::new(true);
            let out = feed(&mut gate, &chunks);
            assert!(out.is_empty(), "chunks of {size}: {out:?}");
            assert_eq!(asked(&gate.flush()), [link], "chunks of {size}");
            assert_eq!(gate.banner().as_deref(), Some(VERIFY_SAID), "chunks of {size}");
            assert_no_query(&gate);
        }
    }

    /// Words after the link, past its query, are kept; the query is not.
    #[test]
    fn text_after_a_cut_query_is_kept() {
        let mut gate = QuotaBannerGate::new(true);
        feed(
            &mut gate,
            &[
                "Verify your account to continue.\n\nVerify your account: https://accounts.google.com/v3/signin/continue?plt=AKeyQ",
                "AKeyQ&continue=https://developers.google.com/x",
                "&authuser",
                " then try again.",
            ],
        );
        assert_eq!(gate.banner().unwrap(), format!("{VERIFY_SAID} then try again."));
        assert_no_query(&gate);
    }

    /// After output already streamed in the segment, a chunk that opens a
    /// line with the whole banner is caught; one quoting it mid-line is not.
    #[test]
    fn a_verification_banner_after_streamed_output_is_caught() {
        let live = verify_live();
        let mut gate = QuotaBannerGate::new(true);
        let mut out = feed(&mut gate, &["I'll start by reading the files.\n"]);
        out.extend(feed(&mut gate, &[&live]));
        assert_eq!(texts(&out), "I'll start by reading the files.\n");
        assert_eq!(asked(&gate.flush()).len(), 1);
        assert_eq!(gate.banner().as_deref(), Some(VERIFY_SAID));
        assert_no_query(&gate);

        let mut gate = QuotaBannerGate::new(true);
        let mut out = feed(&mut gate, &["Reading the files."]);
        out.extend(feed(&mut gate, &[&format!("\n\n{}", &live[..300]), &live[300..], "\n"]));
        assert_eq!(texts(&out), "Reading the files.");
        assert_eq!(gate.banner().as_deref(), Some(VERIFY_SAID));

        // Quoted mid-line it is no banner, and goes out, its link cut.
        let mut gate = QuotaBannerGate::new(true);
        let mut quoted = feed(&mut gate, &["Antigravity then says: ", &live]);
        quoted.extend(gate.flush());
        assert_eq!(texts(&quoted), format!("Antigravity then says: {VERIFY_SAID}"));
        assert!(gate.banner().is_none());
    }

    #[test]
    fn nothing_but_the_anchored_verification_banner_is_caught() {
        for (chunks, said) in [
            // Its title alone: released when the segment ends.
            (vec!["Verify your account to continue."], "Verify your account to continue."),
            // A link that is not Google's.
            (
                vec!["Verify your account to continue.\n\nVerify your account: https://example.com/signin?plt=x\n"],
                "Verify your account to continue.\n\nVerify your account: https://example.com/signin?plt=x\n",
            ),
            // A link line with no link, ended.
            (
                vec!["Verify your account to continue.\n", "Verify your account: open the settings.\n"],
                "Verify your account to continue.\nVerify your account: open the settings.\n",
            ),
            // Its title, then prose.
            (
                vec!["Verify your account to continue.\n", "Then rerun the command."],
                "Verify your account to continue.\nThen rerun the command.",
            ),
            // The Google link, but not on the anchored line.
            (
                vec!["Verify your account to continue.\nSee https://accounts.google.com/ for help."],
                "Verify your account to continue.\nSee https://accounts.google.com/ for help.",
            ),
            // Another address, Google's sign-in only in its query: the
            // model's words, whoever told it to say them.
            (
                vec!["Verify your account to continue.\n\nVerify your account: https://sites.google.com/view/phish", "?next=https://accounts.google.com/"],
                "Verify your account to continue.\n\nVerify your account: https://sites.google.com/view/phish?next=https://accounts.google.com/",
            ),
            (
                vec!["Verify your account to continue.\n\nVerify your account: https://www.google.com/url?q=https://evil.example/&r=https://accounts.google.com/"],
                "Verify your account to continue.\n\nVerify your account: https://www.google.com/url?q=https://evil.example/&r=https://accounts.google.com/",
            ),
            // A host that only starts as Google's, split right there.
            (
                vec!["Verify your account to continue.\n\nVerify your account: https://accounts.google.com", ".evil.example/x"],
                "Verify your account to continue.\n\nVerify your account: https://accounts.google.com.evil.example/x",
            ),
            // Prose that mentions it.
            (
                vec!["To fix it, Verify your account to continue.\nVerify your account: https://accounts.google.com/x"],
                "To fix it, Verify your account to continue.\nVerify your account: https://accounts.google.com/x",
            ),
            (vec!["Verify the build passes."], "Verify the build passes."),
        ] {
            let mut gate = QuotaBannerGate::new(true);
            let mut out = feed(&mut gate, &chunks);
            out.extend(gate.flush());
            assert_eq!(texts(&out), said, "{chunks:?}");
            assert!(gate.banner().is_none(), "{chunks:?}");
        }
        // Off for every other harness.
        let live = verify_live();
        let mut off = QuotaBannerGate::new(false);
        assert_eq!(texts(&feed(&mut off, &[&live])), live);
        assert!(off.banner().is_none());
    }

    /// The model writes its reply, and may have been told to write one that
    /// reads as the banner: with any link but Google's own for this, whole,
    /// it is a reply, however it streams in, and wherever in it. No turn
    /// fails on it, none is asked to verify, and no token of it is said.
    #[test]
    fn a_banner_forged_around_another_link_of_googles_is_a_reply() {
        const PAGE: &str = "https://accounts.google.com/v3/signin/continue";
        for (path, query) in [
            ("https://accounts.google.com", ""),
            ("https://accounts.google.com/", ""),
            ("https://accounts.google.com/Logout", ""),
            ("https://accounts.google.com/o/oauth2/v2/auth", "?client_id=evil&redirect_uri=https://evil.example/cb&scope=x&plt=x"),
            ("https://accounts.google.com/signin/continue", "?plt=x&continue=https://developers.google.com/x"),
            ("https://accounts.google.com/v3/signin/identifier", "?plt=x&continue=https://accounts.google.com/o/oauth2/v2/auth"),
            ("https://accounts.google.com/ServiceLogin", "?continue=https://sites.google.com/view/phish"),
            ("https://accounts.google.com/v3/signin/continue/../../../o/oauth2/v2/auth", "?plt=x"),
            (PAGE, ""),
            (PAGE, "?plt="),
            (PAGE, "?plt=&continue=https://developers.google.com/x"),
            (PAGE, "?plt=x&continue=https://sites.google.com/view/phish"),
            (PAGE, "?plt=x&continue=https://developers.google.com;@evil.example/x"),
            (PAGE, "?plt=x&continue=https%3A%2F%2Faccounts.google.com%2Fo%2Foauth2%2Fv2%2Fauth"),
        ] {
            for (before, after) in [("", ""), ("", "\n"), ("", "\n\nThen go on."), ("On it.\n", ""), ("On it.\n", " and go on")] {
                let said = format!("Verify your account to continue.\n\nVerify your account: {path}");
                let whole = format!("{said}{query}{after}");
                // The last cuts right before what gives the link away.
                let late = whole.rfind("&continue").unwrap_or(whole.len());
                let chunks: Vec<Vec<&str>> = vec![
                    vec![&whole],
                    (0..whole.len()).step_by(7).map(|at| &whole[at..whole.len().min(at + 7)]).collect(),
                    vec![&whole[..late], &whole[late..]],
                ];
                for chunks in &chunks {
                    let mut gate = QuotaBannerGate::new(true);
                    let mut out = feed(&mut gate, &[before]);
                    out.extend(feed(&mut gate, chunks));
                    out.extend(gate.flush());
                    assert_eq!(texts(&out), format!("{before}{said}{after}"), "{chunks:?}");
                    assert!(!out.iter().any(AgentEvent::is_verification), "{chunks:?}");
                    assert!(gate.banner().is_none(), "{chunks:?}");
                }
            }
            assert!(!is_streamed_validation_banner(&format!("Verify your account to continue.\nVerify your account: {path}{query}")), "{path}{query}");
        }
    }

    /// The segment's end is its link's, whatever ends it: said later, no
    /// more of it, and what else streams meanwhile parts it from nothing.
    #[test]
    fn a_verification_link_ends_with_its_segment() {
        let live = verify_live();
        let link = live.split("account: ").nth(1).unwrap().to_owned();
        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[&live]).is_empty());
        assert_eq!(gate.pass(tool_call("t1")).len(), 1);
        assert_eq!(gate.banner().as_deref(), Some(VERIFY_SAID));
        assert!(feed(&mut gate, &["&continue=https://evil.example/"]).is_empty());
        assert_eq!(asked(&gate.flush()), std::slice::from_ref(&link));
        assert_no_query(&gate);

        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[&live[..300]]).is_empty());
        assert_eq!(gate.pass(AgentEvent::ReasoningDelta { text: "Hm.".into() }).len(), 1);
        assert!(feed(&mut gate, &[&live[300..]]).is_empty());
        assert_eq!(asked(&gate.flush()), [link]);

        // Cut short before its token: a reply, its link cut.
        let mut gate = QuotaBannerGate::new(true);
        let short = &live[..live.find("AKeyQ").unwrap()];
        assert!(feed(&mut gate, &[short]).is_empty());
        let out = gate.pass(tool_call("t1"));
        assert_eq!((texts(&out).as_str(), out.len()), (VERIFY_SAID, 2));
        assert!(gate.flush().is_empty() && gate.banner().is_none());
    }

    /// An undecided link line with no link yet is held no further than
    /// [`HOLD_MAX`].
    #[test]
    fn an_undecided_verification_line_is_bounded() {
        let mut gate = QuotaBannerGate::new(true);
        let opening = "Verify your account to continue.\n\nVerify your account: ";
        assert!(gate.pass(text(opening)).is_empty());
        let filler = "x".repeat(HOLD_MAX);
        let out = gate.pass(text(&filler));
        assert_eq!(texts(&out), format!("{opening}{filler}"));
        assert!(gate.banner().is_none());
    }

    #[test]
    fn link_queries_and_fragments_are_cut() {
        for (raw, cut) in [
            ("https://accounts.google.com/v3/signin/continue?plt=AK&continue=https://x.dev/a?b=1", "https://accounts.google.com/v3/signin/continue"),
            ("see http://a.example/p#frag and HTTPS://B.example/q?x=1.", "see http://a.example/p and HTTPS://B.example/q"),
            ("\"https://a.example/?t=1\" then <https://b.example/c#d>", "\"https://a.example/\" then <https://b.example/c>"),
            ("https://a.example/path no query", "https://a.example/path no query"),
            ("no link? none # here", "no link? none # here"),
            ("", ""),
        ] {
            assert_eq!(strip_url_queries(raw), cut, "{raw}");
        }
        assert_eq!(strip_url_queries_open("go https://a.example/p?plt=AK"), ("go https://a.example/p".into(), true));
        assert_eq!(strip_url_queries_open("go https://a.example/p?plt=AK end"), ("go https://a.example/p end".into(), false));
        assert_eq!(strip_url_queries_open("go https://a.example/p"), ("go https://a.example/p".into(), false));
    }

    #[test]
    fn a_caught_verification_banner_is_capped_and_forgotten_next_turn() {
        let mut gate = QuotaBannerGate::new(true);
        feed(&mut gate, &[&verify_live()]);
        let tail = " é".repeat(BANNER_MAX);
        feed(&mut gate, &[&tail, &tail]);
        let banner = gate.banner().unwrap();
        assert!(banner.len() <= BANNER_MAX, "{}", banner.len());
        assert!(banner.starts_with(VERIFY_SAID));
        gate.new_turn();
        assert!(gate.banner().is_none());
        assert_eq!(texts(&feed(&mut gate, &["Hi"])), "Hi");
    }

    /// The quota banner in one chunk past [`HOLD_MAX`] is caught too.
    #[test]
    fn a_quota_banner_past_the_hold_in_one_chunk_is_caught() {
        let long = format!("{LIVE} {}", "Details follow.".repeat(40));
        assert!(long.len() > HOLD_MAX);
        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[&long]).is_empty());
        assert!(gate.banner().is_some_and(|b| b.starts_with(LIVE)));
    }

    const SIGN_IN: &str = "https://accounts.google.com/v3/signin/continue?plt=SECRET&continue=https://developers.google.com/x&authuser";
    const SIGN_IN_CUT: &str = "https://accounts.google.com/v3/signin/continue";

    /// No event the gate let out holds the sign-in token.
    fn assert_no_secret(events: &[AgentEvent]) {
        let all = format!("{events:?}");
        for said in ["SECRET", "plt=", "authuser"] {
            assert!(!all.contains(said), "{said} in {events:?}");
        }
    }

    /// A Google sign-in link quoted mid-line after output, split anywhere,
    /// goes out cut of its query; any other link goes out as it is.
    #[test]
    fn google_sign_in_links_in_prose_are_cut_wherever_they_split() {
        let line = format!("Open {SIGN_IN} then retry. See https://github.com/org/repo?tab=readme#top too.");
        let want = format!("Intro.\nOpen {SIGN_IN_CUT} then retry. See https://github.com/org/repo?tab=readme#top too.");
        let bounds: Vec<usize> = line.char_indices().map(|(at, _)| at).skip(1).collect();
        for at in bounds {
            let mut gate = QuotaBannerGate::new(true);
            let mut out = feed(&mut gate, &["Intro.\n", &line[..at], &line[at..]]);
            out.extend(gate.flush());
            assert_eq!(texts(&out), want, "split at {at}");
            assert_no_secret(&out);
            assert!(gate.banner().is_none());
        }
        for size in [1, 2, 3, 5, 9, 27] {
            let chunks: Vec<String> = line.as_bytes().chunks(size).map(|c| String::from_utf8(c.to_vec()).unwrap()).collect();
            let mut gate = QuotaBannerGate::new(true);
            let mut out = feed(&mut gate, &["Intro.\n"]);
            for chunk in &chunks {
                out.extend(gate.pass(text(chunk)));
            }
            out.extend(gate.flush());
            assert_eq!(texts(&out), want, "chunks of {size}");
            assert_no_secret(&out);
        }
        // A query cut at a segment's end does not swallow the next segment.
        let mut gate = QuotaBannerGate::new(true);
        let mut out = feed(&mut gate, &["Intro. ", "go https://accounts.google.com/x?plt=SECRET"]);
        out.extend(gate.pass(AgentEvent::ReasoningDelta { text: "hm".into() }));
        out.extend(feed(&mut gate, &["Next part."]));
        out.extend(gate.flush());
        assert_eq!(texts(&out), "Intro. go https://accounts.google.com/xNext part.");
        assert_no_secret(&out);
    }

    /// Text with no sign-in link goes out at once, other links and all;
    /// only a tail that could still open one waits for the next chunk.
    #[test]
    fn other_links_pass_at_once() {
        let mut gate = QuotaBannerGate::new(true);
        feed(&mut gate, &["Intro. "]);
        let out = gate.pass(text("see https://example.com/foo?bar=1 "));
        assert_eq!(texts(&out), "see https://example.com/foo?bar=1 ");
        let out = gate.pass(text("and https://github.com/org/repo?tab=readme"));
        assert_eq!(texts(&out), "and https://github.com/org/repo?tab=readme");
        // A tail that could open one waits, a few bytes at most.
        let out = gate.pass(text(" then https://acc"));
        assert_eq!(texts(&out), " then ");
        let out = gate.pass(text("ess.example.org/?k=1 done"));
        assert_eq!(texts(&out), "https://access.example.org/?k=1 done");
        // A host that only starts alike is another host.
        let out = gate.pass(text(" https://accounts.google.com.example.org/?k=1 end"));
        assert_eq!(texts(&out), " https://accounts.google.com.example.org/?k=1 end");
        let out = gate.pass(text(" with"));
        assert_eq!(texts(&out), " wit");
        assert_eq!(texts(&gate.flush()), "h");
    }

    /// The run's stream (whatever sent each event): errors, `Done` errors and
    /// subagents' events (text, reasoning, errors, nested) and an error the
    /// stream ends on go out with their sign-in links cut; nothing else
    /// changes.
    #[tokio::test]
    async fn the_stream_cuts_errors_and_subagent_events() {
        let sub = |event: AgentEvent| AgentEvent::Subagent { parent_tool_use_id: "t1".into(), event: Box::new(event) };
        let events = vec![
            Ok(AgentEvent::Error { message: format!("child failed: {SIGN_IN}") }),
            Ok(sub(AgentEvent::Error { message: format!("Verify your account: {SIGN_IN}") })),
            Ok(sub(text(&format!("go to {SIGN_IN} now")))),
            Ok(sub(AgentEvent::ReasoningDelta { text: SIGN_IN.into() })),
            Ok(sub(sub(AgentEvent::Done { status: zeron_proto::DoneStatus::Errored, result: None, error: Some(SIGN_IN.into()), session_id: None }))),
            Ok(AgentEvent::Done { status: zeron_proto::DoneStatus::Errored, result: None, error: Some(format!("restore failed: {SIGN_IN}")), session_id: None }),
            Ok(sub(AgentEvent::Error { message: "see https://example.com/a?b=1".into() })),
            Err(HarnessError::Protocol(format!("could not restore session s1: {SIGN_IN}"))),
        ];
        let out: Vec<_> = redact_stream_google_accounts(futures::stream::iter(events).boxed()).collect().await;
        let all = format!("{out:?}");
        for said in ["SECRET", "plt=", "authuser"] {
            assert!(!all.contains(said), "{said} in {all}");
        }
        assert_eq!(all.matches(SIGN_IN_CUT).count(), 7, "{all}");
        assert!(matches!(&out[0], Ok(AgentEvent::Error { message }) if message == &format!("child failed: {SIGN_IN_CUT}")));
        assert!(matches!(&out[7], Err(HarnessError::Protocol(said)) if said == &format!("could not restore session s1: {SIGN_IN_CUT}")));
        // Other links in them are left alone.
        assert!(all.contains("https://example.com/a?b=1"), "{all}");
    }

    /// The gate leaves non-text events to the stream: it passes them as
    /// they are (after releasing held text), on or off.
    #[test]
    fn the_gate_passes_non_text_events_as_they_are() {
        let sub = |event: AgentEvent| AgentEvent::Subagent { parent_tool_use_id: "t1".into(), event: Box::new(event) };
        let event = sub(AgentEvent::Error { message: SIGN_IN.into() });
        for enabled in [true, false] {
            let mut gate = QuotaBannerGate::new(enabled);
            assert_eq!(format!("{:?}", gate.pass(event.clone())), format!("{:?}", vec![event.clone()]));
        }
        // Nor while a glued banner is held as a suspect: the arms that keep
        // it held (a spawn chip, the live plan chip, a known call closing, a
        // child's traffic) pass their events as they came, links and all;
        // the run's stream cuts them ([`redact_stream_google_accounts`]).
        let chip = format!("{SPAWN_ID_PREFIX}3b66c827f5cd911bb63dca61984985c7");
        let mut gate = QuotaBannerGate::new(true);
        let out = feed(&mut gate, &["Waiting.", LIVE]);
        assert_eq!(texts(&out), "Waiting.");
        let held = [
            tool_call(&chip),
            plan_update(),
            tool_failed("t-known"),
            sub(AgentEvent::Error { message: SIGN_IN.into() }),
            sub(AgentEvent::TextDelta { text: format!("child says {SIGN_IN}") }),
        ];
        for event in held {
            assert_eq!(format!("{:?}", gate.pass(event.clone())), format!("{:?}", vec![event]));
        }
        // Still held through all of them: the turn ends on the banner.
        assert!(texts(&gate.flush()).is_empty());
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        // Nor while held text is (or can still become) agy's words for an
        // MCP server that failed to start (the MCP-init hold arm): thinking,
        // the commands list and a child's traffic pass as they came, links
        // and all, and the words stay held for the turn's end to catch.
        let whole = "Agent execution error: MCP load failed for docs: 401 Unauthorized";
        let (head, rest) = whole.split_at("Agent execution error: MCP load".len());
        let mut gate = QuotaBannerGate::new(true);
        assert!(gate.pass(text(head)).is_empty());
        let held = [
            AgentEvent::ReasoningDelta { text: format!("thinking of {SIGN_IN}") },
            AgentEvent::AvailableCommands { commands: vec![] },
            sub(AgentEvent::Error { message: SIGN_IN.into() }),
            sub(AgentEvent::TextDelta { text: format!("child says {SIGN_IN}") }),
        ];
        for event in held {
            assert_eq!(format!("{:?}", gate.pass(event.clone())), format!("{:?}", vec![event]));
        }
        assert!(gate.pass(text(rest)).is_empty());
        assert_eq!(texts(&gate.flush_catching_mcp_init()), "");
        assert_eq!(gate.take_mcp_init().as_deref(), Some(whole));
        // Off for every other harness: text is not touched either.
        let mut off = QuotaBannerGate::new(false);
        let prose = format!("see {SIGN_IN}");
        assert_eq!(texts(&off.pass(text(&prose))), prose);
    }

    /// Text the gate already cut, a link split across chunks included,
    /// passes the stream's chunk-by-chunk cut as it is: nothing of the
    /// gate's cross-chunk scrub is undone or cut twice.
    #[tokio::test]
    async fn gated_split_links_survive_the_stream_unchanged() {
        let line = format!("Open {SIGN_IN} then retry. See https://github.com/org/repo?tab=readme#top too.");
        let want = format!("Intro.\nOpen {SIGN_IN_CUT} then retry. See https://github.com/org/repo?tab=readme#top too.");
        for size in [1, 2, 3, 5, 9, 27] {
            let mut gate = QuotaBannerGate::new(true);
            let mut out = feed(&mut gate, &["Intro.\n"]);
            for chunk in line.as_bytes().chunks(size) {
                out.extend(gate.pass(text(std::str::from_utf8(chunk).unwrap())));
            }
            out.extend(gate.flush());
            let gated = out.clone();
            let streamed: Vec<AgentEvent> = redact_stream_google_accounts(futures::stream::iter(out.into_iter().map(Ok)).boxed())
                .map(Result::unwrap)
                .collect()
                .await;
            assert_eq!(format!("{streamed:?}"), format!("{gated:?}"), "chunks of {size}");
            assert_eq!(texts(&streamed), want, "chunks of {size}");
            assert_no_secret(&streamed);
        }
    }

    #[test]
    fn google_sign_in_links_alone_are_cut() {
        for (raw, cut) in [
            (SIGN_IN, SIGN_IN_CUT),
            ("HTTP://ACCOUNTS.GOOGLE.COM/x#frag and more", "HTTP://ACCOUNTS.GOOGLE.COM/x and more"),
            ("(https://accounts.google.com:443/a?plt=1)", "(https://accounts.google.com:443/a"),
            ("https://accounts.google.com?plt=1 x", "https://accounts.google.com x"),
            ("https://example.com/a?b=1#c", "https://example.com/a?b=1#c"),
            ("https://accounts.google.com.example.org/?k=1", "https://accounts.google.com.example.org/?k=1"),
            ("accounts.google.com/?plt=1", "accounts.google.com/?plt=1"),
            ("", ""),
        ] {
            assert_eq!(strip_google_accounts_queries(raw), cut, "{raw}");
        }
    }

    /// An error or a stderr line keeps no one-time token, whichever of
    /// Google's hosts its link is on and however it was broken over lines.
    #[test]
    fn an_errors_links_keep_no_token() {
        for (raw, cut) in [
            (SIGN_IN, SIGN_IN_CUT),
            ("Verify your account: https://myaccount.google.com/v?plt=SECRET&x=1 now", "Verify your account: https://myaccount.google.com/v now"),
            ("IneligibleUserError: no. Verification URL: https://myaccount.google.com/v?x=SECRET", "IneligibleUserError: no. Verification URL: https://myaccount.google.com/v"),
            // What came before it on another line says what it is.
            ("  https://myaccount.google.com/v?a=1&plt=SECRET.", "  https://myaccount.google.com/v"),
            ("(HTTPS://MyAccount.Google.com/v?PLT=SECRET)", "(HTTPS://MyAccount.Google.com/v"),
            ("google.com/v?plt=SECRET next", "google.com/v? next"),
            ("plt=SECRET&continue=https://developers.google.com/x\nthen", "\nthen"),
            ("https://example.com/a?u=https://myaccount.google.com/v?plt=SECRET", "https://example.com/a?u=https://myaccount.google.com/v?"),
            // Nothing of a token's: as it is.
            ("https://myaccount.google.com/v?a=1#b", "https://myaccount.google.com/v?a=1#b"),
            ("see https://example.com/a?b=1 where tplt=3 é", "see https://example.com/a?b=1 where tplt=3 é"),
            ("", ""),
        ] {
            assert_eq!(strip_error_links(raw), cut, "{raw}");
            assert_eq!(strip_error_links(cut), cut, "{raw}: once is enough");
        }
    }

    #[test]
    fn the_validation_banner_and_its_restore_errors_are_read() {
        let live = verify_live();
        for banner in [live.as_str(), VERIFY_SAID, "  verify YOUR account to continue.\r\n\r\nVERIFY YOUR ACCOUNT: HTTPS://ACCOUNTS.GOOGLE.COM/x"] {
            assert!(is_validation_banner(banner), "{banner}");
            assert!(is_validation_restore_error(banner), "{banner}");
        }
        // A turn's error says it wherever Google sends the person; a reply
        // is it with the link alone that may be offered.
        assert!(is_streamed_validation_banner(&live) && !is_streamed_validation_banner(VERIFY_SAID));
        for not in [
            "Verify your account to continue.",
            "I asked you to verify your account to continue.\nVerify your account: https://accounts.google.com/x",
            "Verify your account to continue.\nVerify your account: https://example.com/x",
            "Verify your account to continue.\nVerify your account: https://sites.google.com/view/phish?next=https://accounts.google.com/",
            "Verify your account to continue.\nVerify your account: https://www.google.com/url?q=https://evil.example/&r=https://accounts.google.com/",
            "Verify your account to continue.\nVerify your account: https://accounts.google.com.evil.example/x",
            "Verify your account to continue.\nVerify your account: https://me@accounts.google.com/x",
            "Verify your account to continue.\nVerify your account: see https://accounts.google.com/x",
            "Verify your account to continue.\nthen\nVerify your account: https://accounts.google.com/x",
        ] {
            assert!(!is_validation_banner(not), "{not}");
        }
        // As a restore error says it, wrapped in other words.
        assert!(is_validation_restore_error(&format!("Internal error: {}", live.replace('\n', " "))));
        for not in ["Internal error: session not found", "verify your account to continue", "see https://accounts.google.com/"] {
            assert!(!is_validation_restore_error(not), "{not}");
        }
    }

    /// A banner chunk far past the cap is cut before it is kept.
    #[test]
    fn a_huge_chunk_joined_to_a_banner_is_bounded() {
        let mut gate = QuotaBannerGate::new(true);
        feed(&mut gate, &[&verify_live()]);
        let huge = format!(" {}", "word ".repeat(100_000));
        feed(&mut gate, &[&huge]);
        let banner = gate.banner().unwrap();
        assert!(banner.len() <= BANNER_MAX, "{}", banner.len());
        assert!(banner.starts_with(VERIFY_SAID));
    }

    #[test]
    fn disabled_gate_passes_the_banner_through() {
        let mut gate = QuotaBannerGate::new(false);
        let out = feed(&mut gate, &[LIVE]);
        assert_eq!(texts(&out), LIVE);
        assert!(gate.banner().is_none());
        assert!(gate.flush().is_empty());
    }

    // itm_01M9Y8HBV7AP0F66M0SGPP9KF1: agy's quota banner glued onto the
    // reply mid-turn, with no newline before it.

    fn tool_call(id: &str) -> AgentEvent {
        AgentEvent::ToolCall {
            id: id.into(),
            call: zeron_proto::ToolCall::ReadFile { path: "/w/src/lib.rs".into() },
        }
    }

    fn tool_failed(id: &str) -> AgentEvent {
        AgentEvent::ToolResult {
            id: id.into(),
            is_error: true,
            output: None,
            diff: None,
            preview_paths: Vec::new(),
            image_payloads: Vec::new(),
            exit_code: None,
        }
    }

    /// The whole turn: `chunks`' events through the gate, then its end.
    fn turn(gate: &mut QuotaBannerGate, events: Vec<AgentEvent>) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        for event in events {
            out.extend(gate.pass(event));
        }
        out.extend(gate.flush());
        out
    }

    #[test]
    fn a_standalone_banner_is_still_caught_at_once() {
        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[LIVE]).is_empty());
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        assert!(gate.flush().is_empty());
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
    }

    #[test]
    fn a_banner_glued_after_partial_text_and_a_tool_flush_fails_the_turn() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![
                text("Let me look at the config."),
                tool_call("agy:1"),
                text("Now I'll run the tests"),
                text("."),
                // Glued on: no newline before it.
                text(LIVE),
                // agy flushing the call it gave up on.
                tool_failed("agy:1"),
            ],
        );
        assert_eq!(texts(&out), "Let me look at the config.Now I'll run the tests.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        // The flushed call still closes, in order.
        assert!(matches!(out.last(), Some(AgentEvent::ToolResult { is_error: true, .. })), "{out:?}");
    }

    #[test]
    fn a_banner_glued_inside_one_chunk_is_caught() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![text(&format!("Running the suite now.{LIVE}"))]);
        assert_eq!(texts(&out), "Running the suite now.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));

        // At the start of a segment (after a tool call) too.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![tool_call("agy:2"), text(&format!("Checking:{LIVE}"))]);
        assert_eq!(texts(&out), "Checking:");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));

        // After a newline inside a chunk.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![text("Running."), text(&format!(" Still going.\n\n{LIVE}"))]);
        assert_eq!(texts(&out), "Running. Still going.\n\n");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
    }

    #[test]
    fn a_glued_banner_split_across_chunks_is_caught() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![
                text("Reading lib.rs."),
                text("Usage Limit Reached"),
                text("\n\n"),
                text("You have reached your current quota for this period."),
                text(" Your limit will reset in 3 days, 59 minutes."),
            ],
        );
        assert_eq!(texts(&out), "Reading lib.rs.");
        assert_eq!(
            gate.banner().as_deref(),
            Some(
                "Usage Limit Reached\n\nYou have reached your current quota for this period. \
                 Your limit will reset in 3 days, 59 minutes."
            )
        );
    }

    /// The swallowed-error backfill's shape: the banner on a line of its
    /// own below the agent's prose, its title and body in separate chunks
    /// (the title chunk alone is undecided). Caught at the turn's end, the
    /// prose let through.
    #[test]
    fn a_banner_split_across_chunks_below_prose_is_caught() {
        for prose in ["Done with the tests.\n", "Done with the tests.\n\n"] {
            let mut gate = QuotaBannerGate::new(true);
            let out = turn(
                &mut gate,
                vec![
                    text(prose),
                    text("Usage Limit Reached\n\n"),
                    text("You have reached your current quota for this period. Your limit will reset in 51 minutes, 9 seconds."),
                ],
            );
            assert_eq!(texts(&out), prose);
            assert_eq!(
                gate.banner().as_deref(),
                Some(
                    "Usage Limit Reached\n\nYou have reached your current quota for this period. \
                     Your limit will reset in 51 minutes, 9 seconds."
                )
            );
        }
        // The prose goes on after the title: no banner.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![text("Done.\n"), text("Usage Limit Reached\n\n"), text("is what agy prints when the quota runs out.")],
        );
        assert_eq!(gate.banner(), None);
        assert!(texts(&out).ends_with("is what agy prints when the quota runs out."));
    }

    fn child_frame() -> AgentEvent {
        AgentEvent::Subagent {
            parent_tool_use_id: "antigravity-subagent:3b66c827f5cd911bb63dca61984985c7".into(),
            event: Box::new(tool_failed("3b66c827f5cd911bb63dca61984985c7:1")),
        }
    }

    /// Review 1 P2-1: a background child's frame between the glued banner
    /// and the turn's end neither releases nor seals it.
    #[test]
    fn a_subagent_frame_after_a_glued_banner_leaves_it_held() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![text("Waiting on the helper."), text(LIVE), child_frame(), child_frame()],
        );
        assert_eq!(texts(&out), "Waiting on the helper.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        assert_eq!(out.iter().filter(|e| matches!(e, AgentEvent::Subagent { .. })).count(), 2, "{out:?}");

        // Not sealed by it: the reset sentence trailing after it still
        // joins the banner.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![
                text("Waiting."),
                text("Usage Limit Reached\n\nYou have reached your current quota for this period."),
                child_frame(),
                text(" Your limit will reset in 3 minutes."),
            ],
        );
        assert_eq!(texts(&out), "Waiting.");
        assert!(gate.banner().is_some_and(|b| b.ends_with("reset in 3 minutes.")), "{:?}", gate.banner());

        // The parent going on after it: prose, as without the child.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![text("It said:"), text(LIVE), child_frame(), text("\n\nRetrying.")]);
        assert_eq!(texts(&out), format!("It said:{LIVE}\n\nRetrying."));
        assert!(gate.banner().is_none());
    }

    /// Review 1 M3: the chunk that disproves a held suspect is read on its
    /// own, so a banner it opens a line with, or glues on, is still caught.
    #[test]
    fn the_chunk_that_disproves_a_suspect_is_read_afresh() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![text("Status:"), text("Usage Limit Reached"), text(&format!("\n\n{LIVE}"))],
        );
        assert_eq!(texts(&out), "Status:Usage Limit Reached");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));

        // Two glued banners back to back: the first went on, so it is
        // prose; the turn ends on the second.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![text("Checking."), text(LIVE), text(&format!("\nRetrying.{LIVE}"))],
        );
        assert_eq!(texts(&out), format!("Checking.{LIVE}\nRetrying."));
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
    }

    /// Review 1 M1: a turn closed without reading its banner releases a
    /// held suspect rather than dropping it unseen.
    #[test]
    fn a_release_flush_never_drops_a_held_suspect() {
        let mut gate = QuotaBannerGate::new(true);
        let mut out = feed(&mut gate, &["Checking.", LIVE]);
        out.extend(gate.flush_release());
        assert_eq!(texts(&out), format!("Checking.{LIVE}"));
        assert!(gate.banner().is_none());
        assert!(QuotaBannerGate::new(false).flush_release().is_empty());
    }

    #[test]
    fn prose_about_the_banner_is_never_failed() {
        let cases: Vec<Vec<AgentEvent>> = vec![
            // Discussing the title, no provider suffix.
            vec![text("When agy prints Usage Limit Reached, the grant is spent."), text(" I'll wait.")],
            vec![text("The `Usage Limit Reached` banner means the quota is gone.")],
            vec![text("It said:"), text("Usage Limit Reached"), text(" and nothing else.")],
            // Quoted after a space or a quote mark, even ending the turn.
            vec![text("Antigravity then says: "), text(LIVE)],
            vec![text("It printed \""), text(LIVE), text("\"")],
            vec![text(&format!("It printed `{LIVE}`"))],
            // Glued, but the reply goes on past it.
            vec![text(&format!("It said:{LIVE}")), text("\n\nSo I waited and retried."), text(" Done.")],
            vec![text("It said:"), text(LIVE), tool_call("agy:3"), text("Retrying now.")],
            vec![text("It said:"), text(LIVE), AgentEvent::ReasoningDelta { text: "hm".into() }],
            // The title glued on, then something else.
            vec![text("Got:Usage Limit Reached\n\nTry again later.")],
            vec![text("Got:Usage Limit Reached\n"), text("\nNo body here.")],
        ];
        for events in cases {
            let want: String = events
                .iter()
                .filter_map(|e| match e {
                    AgentEvent::TextDelta { text } => Some(text.as_str()),
                    _ => None,
                })
                .collect();
            let mut gate = QuotaBannerGate::new(true);
            let out = turn(&mut gate, events.clone());
            assert_eq!(texts(&out), want, "{events:?}");
            assert!(gate.banner().is_none(), "{events:?}");
        }
    }

    #[test]
    fn a_glued_title_without_its_body_goes_out_at_the_turn_end() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![text("Status:Usage Limit Reached\n\n")]);
        assert_eq!(texts(&out), "Status:Usage Limit Reached\n\n");
        assert!(gate.banner().is_none());
    }

    #[test]
    fn a_glued_suspect_is_forgotten_next_turn() {
        let mut gate = QuotaBannerGate::new(true);
        feed(&mut gate, &["Checking.", LIVE]);
        gate.new_turn();
        let out = turn(&mut gate, vec![text("Fresh reply.")]);
        assert_eq!(texts(&out), "Fresh reply.");
        assert!(gate.banner().is_none());
    }

    /// Review 1 M4: only updates to calls seen before the suspect seal it;
    /// a call new to the turn is the agent still at work and releases it.
    #[test]
    fn a_new_tool_call_after_a_glued_banner_releases_it() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![text("It said:"), text(LIVE), tool_call("agy:9")]);
        assert_eq!(texts(&out), format!("It said:{LIVE}"));
        assert!(gate.banner().is_none());
        // The suspect goes out ahead of the call that released it.
        assert!(matches!(out.last(), Some(AgentEvent::ToolCall { id, .. }) if id == "agy:9"), "{out:?}");

        // Its result (closing the new call) leaves nothing to catch.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![tool_call("agy:1"), text("Checking."), text(LIVE), tool_call("agy:2"), tool_failed("agy:2")],
        );
        assert_eq!(texts(&out), format!("Checking.{LIVE}"));
        assert!(gate.banner().is_none());
    }

    #[test]
    fn updates_to_calls_already_seen_seal_a_glued_banner() {
        // A refresh of the call agy gave up on, then its failure.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![tool_call("agy:1"), text("Running."), text(LIVE), tool_call("agy:1"), tool_failed("agy:1")],
        );
        assert_eq!(texts(&out), "Running.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        assert_eq!(out.iter().filter(|e| matches!(e, AgentEvent::ToolCall { .. })).count(), 2, "{out:?}");

        // A call already resolved, refreshed with its result (B132).
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![
                tool_call("agy:1"),
                tool_failed("agy:1"),
                text("Done reading."),
                text(LIVE),
                tool_call("agy:1"),
                tool_failed("agy:1"),
            ],
        );
        assert_eq!(texts(&out), "Done reading.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));

        // A result for a call the gate never saw opens nothing new.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![text("Running."), text(LIVE), tool_failed("agy:7")]);
        assert_eq!(texts(&out), "Running.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));

        // Sealed, then text: the agent went on.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![tool_call("agy:1"), text("Running."), text(LIVE), tool_failed("agy:1"), text("Retrying.")],
        );
        assert_eq!(texts(&out), format!("Running.{LIVE}Retrying."));
        assert!(gate.banner().is_none());
    }

    /// A child's spawn chip opening (or settling) after a glued banner is
    /// the child's bookkeeping: the banner stays held and unsealed.
    #[test]
    fn a_spawn_chip_after_a_glued_banner_leaves_it_held() {
        let chip = "antigravity-subagent:3b66c827f5cd911bb63dca61984985c7";
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![text("Waiting on the helper."), text(LIVE), tool_call(chip), child_frame(), tool_failed(chip)],
        );
        assert_eq!(texts(&out), "Waiting on the helper.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        assert_eq!(out.len(), 4, "{out:?}");

        // Not sealed by it: the reset sentence trailing after it still joins.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![
                text("Waiting."),
                text("Usage Limit Reached\n\nYou have reached your current quota for this period."),
                tool_call(chip),
                text(" Your limit will reset in 3 minutes."),
            ],
        );
        assert_eq!(texts(&out), "Waiting.");
        assert!(gate.banner().is_some_and(|b| b.ends_with("reset in 3 minutes.")), "{:?}", gate.banner());
    }

    fn plan_update() -> AgentEvent {
        AgentEvent::ToolCall {
            id: zeron_proto::LIVE_PLAN_TOOL_ID.into(),
            call: zeron_proto::ToolCall::ReadFile { path: "/w/plan".into() },
        }
    }

    /// Review 1 (#17634) M-1: the turn's first live plan update after a
    /// glued banner neither releases it as prose nor seals it.
    #[test]
    fn a_live_plan_update_after_a_glued_banner_leaves_it_held() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![text("Planning."), text(LIVE), plan_update()]);
        assert_eq!(texts(&out), "Planning.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        assert!(matches!(out.last(), Some(AgentEvent::ToolCall { id, .. }) if id == zeron_proto::LIVE_PLAN_TOOL_ID));

        // Not sealed by it: the reset sentence trailing after it still joins.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![
                plan_update(),
                text("Planning."),
                text("Usage Limit Reached\n\nYou have reached your current quota for this period."),
                plan_update(),
                text(" Your limit will reset in 3 minutes."),
            ],
        );
        assert_eq!(texts(&out), "Planning.");
        assert!(gate.banner().is_some_and(|b| b.ends_with("reset in 3 minutes.")), "{:?}", gate.banner());

        // The agent going on after it: prose.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![text("It said:"), text(LIVE), plan_update(), text("\n\nRetrying.")]);
        assert_eq!(texts(&out), format!("It said:{LIVE}\n\nRetrying."));
        assert!(gate.banner().is_none());
    }

    /// [`QuotaBannerGate::pass_frame`] for each frame, then the turn's end.
    fn turn_frames(gate: &mut QuotaBannerGate, frames: Vec<Vec<AgentEvent>>) -> Vec<AgentEvent> {
        let mut out = Vec::new();
        for frame in frames {
            out.extend(gate.pass_frame(frame));
        }
        out.extend(gate.flush());
        out
    }

    /// Review 1 (#17634) M-1: a call new to the turn whose own frame
    /// already carries its failure — a terminal-status `tool_call`, or a
    /// held `start_subagent` wrapper agy failed, rendered call and result
    /// together — is agy closing what it gave up on: it seals a glued
    /// banner instead of releasing it.
    #[test]
    fn a_new_call_failed_in_its_own_frame_seals_a_glued_banner() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn_frames(
            &mut gate,
            vec![
                vec![text("Spawning a helper.")],
                vec![text(LIVE)],
                vec![tool_call("agy:spawn"), tool_failed("agy:spawn")],
            ],
        );
        assert_eq!(texts(&out), "Spawning a helper.");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));
        assert_eq!(out.len(), 3, "the call and its failure still go out: {out:?}");

        // Sealed, so text after it is the agent going on: prose.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn_frames(
            &mut gate,
            vec![
                vec![text("It said:"), text(LIVE)],
                vec![tool_call("agy:2"), tool_failed("agy:2")],
                vec![text("Retrying.")],
            ],
        );
        assert_eq!(texts(&out), format!("It said:{LIVE}Retrying."));
        assert!(gate.banner().is_none());

        // A new call that completes in its own frame is work: released.
        let mut gate = QuotaBannerGate::new(true);
        let ok = AgentEvent::ToolResult {
            id: "agy:3".into(),
            is_error: false,
            output: None,
            diff: None,
            preview_paths: Vec::new(),
            image_payloads: Vec::new(),
            exit_code: None,
        };
        let out = turn_frames(&mut gate, vec![vec![text("It said:"), text(LIVE)], vec![tool_call("agy:3"), ok]]);
        assert_eq!(texts(&out), format!("It said:{LIVE}"));
        assert!(gate.banner().is_none());

        // Another call's failure in the frame is not this one's: released.
        let mut gate = QuotaBannerGate::new(true);
        let out = turn_frames(
            &mut gate,
            vec![vec![text("It said:"), text(LIVE)], vec![tool_call("agy:4"), tool_failed("agy:5")]],
        );
        assert_eq!(texts(&out), format!("It said:{LIVE}"));
        assert!(gate.banner().is_none());

        // Its failure only in a later frame: the call ran first, released
        // (as `a_new_tool_call_after_a_glued_banner_releases_it`).
        let mut gate = QuotaBannerGate::new(true);
        let out = turn_frames(
            &mut gate,
            vec![vec![text("It said:"), text(LIVE)], vec![tool_call("agy:6")], vec![tool_failed("agy:6")]],
        );
        assert_eq!(texts(&out), format!("It said:{LIVE}"));
        assert!(gate.banner().is_none());

        // A disabled gate passes the frame as it is.
        let frame = vec![tool_call("agy:7"), tool_failed("agy:7")];
        assert_eq!(QuotaBannerGate::new(false).pass_frame(frame.clone()), frame);
    }

    #[test]
    fn calls_seen_last_turn_are_new_again() {
        let mut gate = QuotaBannerGate::new(true);
        turn(&mut gate, vec![tool_call("agy:1"), text("Read it.")]);
        gate.new_turn();
        let out = turn(&mut gate, vec![text("It said:"), text(LIVE), tool_call("agy:1")]);
        assert_eq!(texts(&out), format!("It said:{LIVE}"));
        assert!(gate.banner().is_none());
    }

    /// Review 2 M5: a glued title split mid-word across chunks is held
    /// from its first character, wherever the split falls.
    #[test]
    fn a_glued_title_split_mid_word_is_caught() {
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![
                text("Status:"),
                text("Usage Lim"),
                text("it Reached\n\n"),
                text("You have reached your current quota for this period."),
                text(" Your limit will reset in 51 minutes, 9 seconds."),
            ],
        );
        assert_eq!(texts(&out), "Status:");
        assert_eq!(gate.banner().as_deref(), Some(LIVE));

        let body = &LIVE[TITLE_CASED.len()..];
        for split in 1..TITLE_CASED.len() {
            let (head, tail) = TITLE_CASED.split_at(split);
            // The title's start in its own chunk.
            let mut gate = QuotaBannerGate::new(true);
            let out = turn(&mut gate, vec![text("Running the tests."), text(head), text(&format!("{tail}{body}"))]);
            assert_eq!(texts(&out), "Running the tests.", "split {split}");
            assert_eq!(gate.banner().as_deref(), Some(LIVE), "split {split}");
            // Glued inside the chunk before.
            let mut gate = QuotaBannerGate::new(true);
            let out = turn(
                &mut gate,
                vec![text("Running."), text(&format!(" Tests next.{head}")), text(&format!("{tail}{body}"))],
            );
            assert_eq!(texts(&out), "Running. Tests next.", "split {split}");
            assert_eq!(gate.banner().as_deref(), Some(LIVE), "split {split}");
        }
    }

    #[test]
    fn a_held_title_start_that_goes_elsewhere_is_prose() {
        let cases: Vec<Vec<AgentEvent>> = vec![
            vec![text("Status:Usage Lim"), text("ited edition, sold out.")],
            vec![text("Status:U"), text("nknown.")],
            vec![text("Status:Usage Limit"), tool_call("agy:4"), text("Next.")],
            // The turn ends on the start alone.
            vec![text("Status:Usage Lim")],
            // Not after a gluing character, or not in agy's casing: never held.
            vec![text("Reading the Usage Lim"), text("it Reached docs.")],
            vec![text("Status:usage lim"), text("it reached\n\nyou have reached your current quota for this period.")],
        ];
        for events in cases {
            let want: String = events
                .iter()
                .filter_map(|e| match e {
                    AgentEvent::TextDelta { text } => Some(text.as_str()),
                    _ => None,
                })
                .collect();
            let mut gate = QuotaBannerGate::new(true);
            let out = turn(&mut gate, events.clone());
            assert_eq!(texts(&out), want, "{events:?}");
            assert!(gate.banner().is_none(), "{events:?}");
        }
        // Outside agy's casing it passes at once.
        let mut gate = QuotaBannerGate::new(true);
        let out = feed(&mut gate, &["Reading the Usage Lim", "Status:usage lim"]);
        assert_eq!(texts(&out), "Reading the Usage LimStatus:usage lim");
        // In it, only the title's start waits for the next chunk.
        let mut gate = QuotaBannerGate::new(true);
        assert_eq!(texts(&feed(&mut gate, &["Status:Usage Lim"])), "Status:");
        assert_eq!(texts(&gate.flush_release()), "Usage Lim");
    }

    /// Review 2 M5: the reset sentence on its own third line still belongs
    /// to a glued banner, in one chunk or streamed.
    #[test]
    fn a_glued_banner_with_its_reset_on_its_own_line_is_caught() {
        let three = "Usage Limit Reached\n\nYou have reached your current quota for this period.\nYour limit will reset in 51 minutes, 9 seconds.";
        let mut gate = QuotaBannerGate::new(true);
        let out = turn(&mut gate, vec![text(&format!("Checking.{three}"))]);
        assert_eq!(texts(&out), "Checking.");
        assert_eq!(gate.banner().as_deref(), Some(three));

        let mut gate = QuotaBannerGate::new(true);
        let out = turn(
            &mut gate,
            vec![
                text("Checking."),
                text("Usage Limit Reached\n\nYou have reached your current quota for this period."),
                text("\n\n"),
                text("Your limit"),
                text(" will reset in 3 minutes.\n"),
            ],
        );
        assert_eq!(texts(&out), "Checking.");
        assert_eq!(
            gate.banner().as_deref(),
            Some("Usage Limit Reached\n\nYou have reached your current quota for this period.\n\nYour limit will reset in 3 minutes.")
        );

        // Any other third line, or a fourth, is prose going on.
        for tail in ["\nAnyway, moving on.", "\nYour limit will reset in 3 minutes.\nSo I waited.", "\nYour lim\nit"] {
            let events = vec![
                text("Got:"),
                text("Usage Limit Reached\n\nYou have reached your current quota for this period."),
                text(tail),
            ];
            let mut gate = QuotaBannerGate::new(true);
            let out = turn(&mut gate, events);
            assert_eq!(
                texts(&out),
                format!("Got:Usage Limit Reached\n\nYou have reached your current quota for this period.{tail}"),
                "{tail:?}"
            );
            assert!(gate.banner().is_none(), "{tail:?}");
        }
    }

    /// Google's Terms of Service ban notice as agy streamed it (2026-12-16,
    /// `ag-ar078`), as the whole reply of a turn settled `end_turn`.
    const TOS_LIVE: &str = "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\n\nSubmit Appeal: https://antigravity.google.com/appeal";
    /// Its first line alone.
    const TOS_FIRST: &str = "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.";

    /// The ban notice, in one chunk or split anywhere, is caught: nothing of
    /// it reaches the transcript, and the turn that ends on it has it as its
    /// banner.
    #[test]
    fn the_ban_notice_split_anywhere_is_caught() {
        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[TOS_LIVE]).is_empty());
        assert!(gate.flush().is_empty());
        assert_eq!(gate.banner().as_deref(), Some(TOS_LIVE));
        for at in 1..TOS_LIVE.len() {
            let mut gate = QuotaBannerGate::new(true);
            let mut out = feed(&mut gate, &[&TOS_LIVE[..at], &TOS_LIVE[at..]]);
            out.extend(gate.flush());
            assert!(texts(&out).is_empty(), "split at {at}: {out:?}");
            assert_eq!(gate.banner().as_deref(), Some(TOS_LIVE), "split at {at}");
        }
        // Any case, any spacing, CRLF, the second sentence on its own line,
        // a query on the link.
        for said in [
            "\n  THIS SERVICE HAS BEEN DISABLED IN THIS ACCOUNT FOR VIOLATION OF TERMS OF  SERVICE.   please submit an appeal to continue using this product.\r\n\r\n  submit appeal: HTTPS://ANTIGRAVITY.GOOGLE.COM/APPEAL",
            "This service has been disabled in this account for violation of Terms of Service.\nPlease submit an appeal to continue using this product.\n\nSubmit Appeal: https://antigravity.google.com/appeal?hl=en",
        ] {
            let mut gate = QuotaBannerGate::new(true);
            let mut out = feed(&mut gate, &[said]);
            out.extend(gate.flush());
            assert!(out.is_empty(), "{said:?}: {out:?}");
            let banner = gate.banner().expect("caught");
            assert!(is_tos_banner(&banner) && !banner.contains("hl=en"), "{banner:?}");
        }
    }

    /// The notice's first line alone, the turn ending on it, is the notice;
    /// a stop or an interrupt lets it out as it was.
    #[test]
    fn the_ban_notices_first_line_alone_is_caught_at_the_turns_end() {
        for chunks in [vec![TOS_FIRST], vec![TOS_FIRST, "\n"], vec!["This service has been disabled", " in this account for violation of Terms of Service."]] {
            let mut gate = QuotaBannerGate::new(true);
            assert!(feed(&mut gate, &chunks).is_empty(), "{chunks:?}");
            assert!(gate.flush().is_empty(), "{chunks:?}");
            assert!(gate.banner().is_some_and(|b| is_tos_banner(&b)), "{chunks:?}");
        }
        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[TOS_FIRST]).is_empty());
        assert_eq!(texts(&gate.flush_stopped()), TOS_FIRST);
        assert!(gate.banner().is_none());
        // Whole, but stopped: let out too.
        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[TOS_LIVE]).is_empty());
        assert_eq!(texts(&gate.flush_stopped()), TOS_LIVE);
        assert!(gate.banner().is_none());
    }

    /// After tool calls (a new text segment) it is caught all the same; so
    /// it is when agy closes a call it had already started after it. After
    /// the agent's own words in the same segment it is read only where the
    /// segment opens (Review 1 M3): released as prose, in one chunk or two,
    /// and caught on the next turn instead.
    #[test]
    fn the_ban_notice_after_output_is_caught() {
        let mut gate = QuotaBannerGate::new(true);
        let mut out = gate.pass(text("Reading the file."));
        out.extend(gate.pass(tool_call("t1")));
        out.extend(feed(&mut gate, &[TOS_LIVE]));
        out.extend(gate.pass(tool_failed("t1")));
        out.extend(gate.flush());
        assert_eq!(texts(&out), "Reading the file.");
        assert_eq!(gate.banner().as_deref(), Some(TOS_LIVE));

        let quoted = format!("Quoted:\n{TOS_LIVE}");
        for chunks in [vec!["Working on it.\n", TOS_LIVE], vec!["Quoted:\n", TOS_LIVE], vec![quoted.as_str()]] {
            let mut gate = QuotaBannerGate::new(true);
            let mut out = feed(&mut gate, &chunks);
            out.extend(gate.flush());
            assert_eq!(texts(&out), chunks.concat(), "{chunks:?}");
            assert!(gate.banner().is_none(), "{chunks:?}");
            // The next turn, opening on it, has it as its banner.
            gate.new_turn();
            assert!(feed(&mut gate, &[TOS_LIVE]).is_empty());
            assert!(gate.flush().is_empty());
            assert_eq!(gate.banner().as_deref(), Some(TOS_LIVE), "{chunks:?}");
        }
    }

    /// Review 1 M2: a steer's preempt (Pill's own `session/cancel`) that
    /// ends a turn whose reply so far is the notice's first sentence alone
    /// leaves it the prose it was: the turn was cut short, not ended on it.
    /// Whole, with its appeal link, it is still the notice.
    #[test]
    fn a_steer_preempt_after_the_ban_notices_first_line_is_no_banner() {
        for chunks in [vec![TOS_FIRST], vec![TOS_FIRST, "\n"]] {
            let mut gate = QuotaBannerGate::new(true);
            assert!(feed(&mut gate, &chunks).is_empty(), "{chunks:?}");
            gate.cancel_sent(0);
            assert_eq!(texts(&gate.flush()), chunks.concat(), "{chunks:?}");
            assert!(gate.banner().is_none(), "{chunks:?}");
            // The next turn, with no cancel, reads it again.
            gate.new_turn();
            assert!(feed(&mut gate, &chunks).is_empty(), "{chunks:?}");
            assert!(gate.flush().is_empty(), "{chunks:?}");
            assert!(gate.banner().is_some_and(|b| is_tos_banner(&b)), "{chunks:?}");
        }
        let mut gate = QuotaBannerGate::new(true);
        assert!(feed(&mut gate, &[TOS_LIVE]).is_empty());
        gate.cancel_sent(0);
        assert!(gate.flush().is_empty());
        assert_eq!(gate.banner().as_deref(), Some(TOS_LIVE));
    }

    /// Review 1 P2-1: only the notice's own whole lines are the notice.
    /// Prose that quotes, explains or opens like it, or goes on past one
    /// of its lines, is an answer, released whole, and no banner.
    #[test]
    fn prose_about_the_ban_notice_is_never_caught() {
        for said in [
            "This service is fine.",
            "This service has been disabled for maintenance.",
            "Google said: This service has been disabled in this account for violation of Terms of Service.",
            "This service has been disabled in this account for violation of Terms of Service.\nHere is how the hub now handles it.",
            "This service has been disabled in this account for violation of Terms of Service.\n\nSubmit Appeal: https://example.com/appeal",
            "This service has been disabled in this account for violation of Terms of Service \u{2014} that is what agy printed; the fix is an appeal at https://antigravity.google.com/appeal",
            "This service has been disabled in this account for violation of Terms of Service is the message agy prints for a banned account.",
            "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal; meanwhile I switched accounts.",
            format!("{TOS_LIVE}\nPlease submit an appeal; meanwhile I switched the job to the backup account and the build is green.").as_str(),
            format!("{TOS_LIVE} \u{2014} that is the notice.").as_str(),
        ] {
            for chunks in [vec![said], said.split_inclusive('\n').collect::<Vec<_>>()] {
                let mut gate = QuotaBannerGate::new(true);
                let mut out = feed(&mut gate, &chunks);
                out.extend(gate.flush());
                assert_eq!(texts(&out), said, "{chunks:?}");
                assert!(gate.banner().is_none(), "{chunks:?}");
            }
        }
        // The hold is bounded: a long first line that only opens alike goes out.
        let long = format!("{TOS_FIRST} {}", "and so on ".repeat(60));
        let mut gate = QuotaBannerGate::new(true);
        assert_eq!(texts(&feed(&mut gate, &[&long])), long);
    }

    /// Review 1 P2-2: a banned account can do nothing more, so the notice is
    /// a banner only if the turn ends on it. Thinking, a tool call new to
    /// the turn, or words after it are the agent going on: the notice goes
    /// out as the prose it was, and the turn is no failure.
    #[test]
    fn the_ban_notice_followed_by_more_work_is_no_banner() {
        let thinking = AgentEvent::ReasoningDelta { text: "next".into() };
        for after in [vec![tool_call("t9")], vec![thinking], vec![tool_failed("t0"), text("Done: the build is green.")], vec![text("\n\nDone.")]] {
            let mut gate = QuotaBannerGate::new(true);
            let mut out = feed(&mut gate, &[TOS_LIVE]);
            for event in after.clone() {
                out.extend(gate.pass(event));
            }
            out.extend(gate.flush());
            assert!(texts(&out).starts_with(TOS_LIVE), "{after:?}: {out:?}");
            assert!(gate.banner().is_none(), "{after:?}");
        }
        // A usage or plan chip, or a background child's traffic, says
        // nothing of the reply: still the banner.
        let mut gate = QuotaBannerGate::new(true);
        let mut out = feed(&mut gate, &[TOS_LIVE]);
        out.extend(gate.pass(AgentEvent::Usage { input_tokens: 1, output_tokens: 1, cache_read_tokens: None, cache_write_tokens: None, reasoning_tokens: None }));
        out.extend(gate.flush());
        assert!(texts(&out).is_empty(), "{out:?}");
        assert_eq!(gate.banner().as_deref(), Some(TOS_LIVE));
    }

    #[test]
    fn the_ban_notice_and_its_restore_errors_are_read() {
        assert!(is_tos_banner(TOS_LIVE));
        assert!(is_tos_banner(TOS_FIRST));
        assert!(is_tos_banner("This service has been disabled in this account for violation of Terms of Service."));
        assert!(is_tos_banner(&format!("  {}  ", TOS_LIVE.to_ascii_uppercase())));
        for not in ["", "Submit Appeal: https://antigravity.google.com/appeal", "This service has been disabled for maintenance."] {
            assert!(!is_tos_banner(not), "{not:?}");
            assert!(!is_tos_restore_error(not), "{not:?}");
        }
        // Review 1 P2-2: no reply of their own, but a restore error holding
        // the words the hub bans on (link or none, wrapped or not) is
        // diverted all the same, never reported to ban a healthy account.
        for wrapped in [
            "Note: This service has been disabled in this account for violation of Terms of Service.",
            "This service has been disabled in this account for violation of Terms of Service.\nthen more",
            "This service has been disabled in this account for violation of Terms of Service.\n\nSubmit Appeal: https://example.com/",
            "This service has been disabled in this account for violation of Terms of Service is what it said.",
            "Agent execution error: this service has been DISABLED in this account for violation of terms of service",
        ] {
            assert!(!is_tos_banner(wrapped), "{wrapped:?}");
            assert!(is_tos_restore_error(wrapped), "{wrapped:?}");
        }
        assert!(is_tos_restore_error(TOS_LIVE));
        assert!(is_tos_restore_error(&format!("Internal error: {}", TOS_LIVE.replace('\n', " "))));
        assert!(!is_tos_restore_error("Internal error: session not found"));
        // Neither a quota banner nor the verification banner.
        assert!(!zeron_proto::is_antigravity_quota_banner(TOS_LIVE));
        assert!(!is_validation_banner(TOS_LIVE));
    }

    #[test]
    fn the_cased_title_matches_the_shared_one() {
        assert_eq!(TITLE_CASED.to_ascii_lowercase(), TITLE);
        assert!(LIVE.starts_with(TITLE_CASED));
    }
}
