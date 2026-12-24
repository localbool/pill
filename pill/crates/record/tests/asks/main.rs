//! An ask's life: raised, updated, answered, escalated, withdrawn.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test asks answer_in_words::`.

#[path = "../common/mod.rs"]
mod common;

mod answer_in_words;
mod ask_answered_wakes;
mod ask_blocks;
mod ask_comment_attachments;
mod ask_escalate;
mod ask_gate_context;
mod ask_retry_dedup;
mod ask_sealed_nested;
mod ask_updates_branching;
mod ask_withdraw;
mod ask_withdraw_wakes;
mod asks_v2_context_comments;
