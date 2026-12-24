//! A claim used (a pairing phrase, a `/start <token>`) is remembered by the
//! host for as long as a pairing holds: the same words in again, read
//! again after a restart or texted twice, are a claim, never a message.
//!
//! Run with `cargo test -p pill-plugin --test claims`.

mod common;

use std::sync::Arc;

use common::*;
use pill_plugin::host::{Host, Options};

#[tokio::test]
async fn a_used_claim_said_again_is_known_on_its_channel_alone() {
    let host = Host::new(Arc::new(StandInBook::default()), Options { built_in_programs: vec![programs()], ..Options::default() });
    assert!(!host.claim_used("Line", "pill-amber-cove-krtv"), "nothing used yet");
    host.remember_claim("Line", &["pill-amber-cove-krtv".to_owned()]);
    for said in ["pill-amber-cove-krtv", "  PILL amber cove KRTV! ", "pill—amber–cove-krtv"] {
        assert!(host.claim_used("Line", said), "{said:?}");
    }
    assert!(!host.claim_used("Line", "hello there") && !host.claim_used("Other line", "pill-amber-cove-krtv"));
    assert!(!host.claim_used("Line", "my phrase was pill-amber-cove-krtv, right?"), "a sentence about it is a message");
    // A bot's `/start <token>`, by the command, the link or the token alone.
    host.remember_claim("Bot", &["https://t.me/pill_bot?start=pill_AbCdEf123456".to_owned(), "/start pill_AbCdEf123456".to_owned()]);
    for said in ["/start pill_AbCdEf123456", "/start@pill_bot pill_AbCdEf123456", "pill_AbCdEf123456"] {
        assert!(host.claim_used("Bot", said), "{said:?}");
    }
    assert!(!host.claim_used("Bot", "/start"), "the bare command is no claim");
}
