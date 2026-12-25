//! Threads: found, read, forked, rewound and woken.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test threads edits::`.

#[path = "../common/mod.rs"]
mod common;

mod composer_sync;
mod edits;
mod entity_hover;
mod first_send;
mod forks;
mod inline_chips;
mod mentions;
mod msg_send_fastpath;
mod removed_transcripts;
mod rewinds;
mod thread_search;
mod thread_wakes;
