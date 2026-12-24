//! agy's words for an MCP server that failed to start, held back from the
//! transcript.
//!
//! agy_acp_server and google's CLI stream an MCP server that failed
//! `initialize` as the turn's whole reply and settle the prompt `end_turn`
//! (B97). The turn fails on it ([`super::provider_error`]), and when the
//! server is an optional one the engine leaves it out and runs the turn
//! again; a bubble saying `The MCP server 'x' failed to initialize…` ahead
//! of the real answer would be noise the member never needed.
//!
//! [`holds`] tells the usage-limit gate ([`super::quota_banner`]) to keep
//! holding a text segment while it is (or can still become) one of agy's
//! three shapes ([`zeron_proto::mcp_init_failure_info`]): it opens with
//! `The MCP server '`, `MCP load failed for ` or either behind `Agent
//! execution error:` and any whitespace (any case, leading whitespace and
//! agy's warning sign, [`zeron_proto::strip_warning_sign`], aside), and has
//! no blank line, no code fence, and nothing past the run cap; agy's own
//! message and the SDK's bare words are one line. The moment it cannot be
//! one, it goes out as the prose it is; ordinary prose waits at most for
//! the few characters that rule it out. Where the turn ends on it, the gate
//! catches it instead ([`super::quota_banner::QuotaBannerGate::flush_catching_mcp_init`],
//! or [`super::quota_banner::QuotaBannerGate::flush_release_catching_mcp_init`]
//! past the preempt deadline), never emitted, and the turn's provider-error
//! read gets it. Not on a turn the member stopped or interrupted
//! ([`super::quota_banner::QuotaBannerGate::flush_stopped`]): it has no error
//! to say it in, so a start the stop itself aborted (`context canceled`) is
//! dropped there, and any other goes out as text. The same holds for a
//! prompt a steer's preempt cancelled and agy never answered, dying on it or
//! falling silent ([`super::quota_banner::QuotaBannerGate::flush_preempted`]):
//! that turn fails on the exit or the silence, and the aborted start's words
//! must confirm none of the steers the prompt carried.

/// How agy's words for an MCP server that failed to start open, lowercase.
const OPENERS: &[&str] = &["the mcp server '", "mcp load failed for "];

/// agy's wrapper for an execution error, lowercase; whatever whitespace
/// follows it (none included) is skipped, as zeron-proto's parser skips it
/// ([`zeron_proto::mcp_init_failure_info`]).
const WRAPPER: &str = "agent execution error:";

/// More held text than this is never agy's ([`zeron_proto::BARE_REFUSAL_CAP`]).
const HOLD_CAP: usize = zeron_proto::BARE_REFUSAL_CAP;

/// Whether `held`, a text segment's text so far, is (or can still become)
/// agy's words for an MCP server that failed to start, and so stays held.
pub(crate) fn holds(held: &str) -> bool {
    if held.trim_start().is_empty() {
        // Nothing but whitespace: the usage-limit gate's own hold decides.
        return false;
    }
    // agy may set its warning sign in front, as zeron-proto reads it
    // ([`zeron_proto::strip_warning_sign`]); the sign alone (or with its
    // variation selector or the whitespace after it) can still become one.
    let text = zeron_proto::strip_warning_sign(held);
    if text.is_empty() {
        return true;
    }
    // Measured as zeron-proto measures it, trimmed and past the sign: what
    // runs past the cap trimmed only grows.
    if text.trim_end().len() > HOLD_CAP || text.contains("```") || text.contains("\n\n") || text.contains("\r\n\r\n") {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    // Behind agy's wrapper, or not yet past it.
    let (said, wrapped) = match lower.strip_prefix(WRAPPER) {
        Some(rest) => (rest.trim_start(), true),
        None if WRAPPER.starts_with(lower.as_str()) => return true,
        None => (lower.as_str(), false),
    };
    if said.is_empty() {
        return true;
    }
    let Some(opener) = OPENERS
        .iter()
        .find(|opener| said.starts_with(**opener) || opener.starts_with(said))
    else {
        return false;
    };
    // agy's own message, and the SDK's words on their own, are one line;
    // behind the wrapper the SDK's may go on to another.
    let multi_line_ok = wrapped && *opener == OPENERS[1];
    multi_line_ok || !text.trim_end().contains(['\n', '\r'])
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIX_IT: &str = ". Fix the MCP server, or remove it from your configuration and start a new session, to continue.";

    #[test]
    fn every_prefix_of_agys_words_is_held() {
        for whole in [
            format!("The MCP server 'me-rowan-dia' failed to initialize: refused{FIX_IT}"),
            format!("Agent execution error: The MCP server 'docs' failed to initialize: EOF{FIX_IT}"),
            "Agent execution error: MCP load failed for docs: read: EOF".to_owned(),
            "MCP load failed for me-rowan-flighty: calling \"initialize\": this MCP server's session ended before it answered".to_owned(),
            "  MCP load failed for docs: EOF".to_owned(),
        ] {
            // Whitespace alone (an empty prefix too) is the usage-limit gate's to hold.
            for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end) && !whole[..*end].trim().is_empty()) {
                assert!(holds(&whole[..end]), "{:?}", &whole[..end]);
            }
        }
    }

    #[test]
    fn prose_is_let_go_as_soon_as_it_cannot_be_one() {
        for prose in [
            "Done.",
            "I",
            "The build passed.",
            "The MCP servers are all up.",
            "MCP is a protocol.",
            "Agent execution error: could not find doneCh for checkpoint",
            "Agent executed it.",
            "The MCP server 'docs' failed to initialize: EOF\nso I restarted it.",
            "MCP load failed for docs: EOF\nso I restarted it.",
            "The MCP server 'docs' failed to initialize: EOF\n\nI restarted it.",
            "```\nMCP load failed for docs: EOF\n```",
        ] {
            assert!(!holds(prose), "{prose:?}");
        }
        assert!(!holds(&format!("MCP load failed for docs: {}", "x".repeat(HOLD_CAP))));
        // The wrapped SDK words may run to a second line; never a blank one.
        assert!(holds("Agent execution error: MCP load failed for docs: calling \"initialize\":\nEOF"));
        assert!(!holds("Agent execution error: MCP load failed for docs: EOF\n\nmore"));
        // Whitespace alone is the usage-limit gate's to hold.
        assert!(!holds("\n  "));
    }

    /// agy's warning sign in front (`⚠`, `⚠️`, with or without the space
    /// after it) is read past as zeron-proto reads it: every prefix of a
    /// signed shape is held, so a reply the turn fails on never shows.
    #[test]
    fn every_prefix_of_agys_signed_words_is_held() {
        for whole in [
            format!("\u{26a0} The MCP server 'me-rowan-dia' failed to initialize: refused{FIX_IT}"),
            format!("\u{26a0}\u{fe0f} The MCP server 'docs' failed to initialize: EOF{FIX_IT}"),
            format!("\u{26a0}The MCP server 'docs' failed to initialize: EOF{FIX_IT}"),
            format!("  \u{26a0} Agent execution error: The MCP server 'docs' failed to initialize: EOF{FIX_IT}"),
            "\u{26a0}\u{fe0f} Agent execution error: MCP load failed for docs: read: EOF".to_owned(),
            "\u{26a0} MCP load failed for me-rowan-flighty: calling \"initialize\": this MCP server's session ended before it answered".to_owned(),
        ] {
            assert!(zeron_proto::mcp_init_failure_info(&whole).is_some(), "{whole:?}");
            for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end) && !whole[..*end].trim().is_empty()) {
                assert!(holds(&whole[..end]), "{:?}", &whole[..end]);
            }
        }
        // Prose behind the sign is let go as soon as it cannot be one.
        for prose in [
            "\u{26a0} The build failed.",
            "\u{26a0}\u{fe0f} request failed (code 503): overloaded",
            "\u{26a0} The MCP server 'docs' failed to initialize: EOF\nso I restarted it.",
        ] {
            assert!(!holds(prose), "{prose:?}");
        }
        // The cap is measured past the sign and the whitespace around it,
        // as zeron-proto measures it.
        let said = "Agent execution error: MCP load failed for docs: ";
        let at_cap = format!("\u{26a0}\u{fe0f}  {said}{}", "x".repeat(HOLD_CAP - said.len()));
        assert!(zeron_proto::mcp_init_failure_info(&at_cap).is_some());
        assert!(holds(&at_cap) && holds(&format!("{at_cap} \n")));
        assert!(!holds(&format!("{at_cap}x")));
    }

    /// #25324 Step 4 (M4): the wrapper is read as zeron-proto reads it,
    /// whatever whitespace follows it, none included.
    #[test]
    fn the_wrapper_holds_whatever_whitespace_follows_it() {
        for whole in [
            "Agent execution error:MCP load failed for docs: read: EOF".to_owned(),
            "Agent execution error:  MCP load failed for docs: read: EOF".to_owned(),
            "Agent execution error:\tMCP load failed for docs: read: EOF".to_owned(),
            format!("agent execution error:The MCP server 'docs' failed to initialize: EOF{FIX_IT}"),
        ] {
            assert!(zeron_proto::mcp_init_failure_info(&whole).is_some(), "{whole:?}");
            for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end) && !whole[..*end].trim().is_empty()) {
                assert!(holds(&whole[..end]), "{:?}", &whole[..end]);
            }
        }
        assert!(!holds("Agent execution error:could not find doneCh for checkpoint"));
    }
}
