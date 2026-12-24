//! The agent board, notices and notes.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test board board_schedule_wake_only::`.

#[path = "../common/mod.rs"]
mod common;

mod board;
mod board_schedule_wake_only;
mod notice_withdraw;
mod notices;
mod sealed_board_attachment_guard;
mod sealed_note_source_guard;
mod sealed_notice_key_scope;
mod sealed_notice_reach;
mod sealed_notice_thread_target;
mod sealed_would_ring_oracle;
