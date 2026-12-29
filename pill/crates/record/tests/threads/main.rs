//! Threads and turns, begun to settled.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test threads approvals_and_settling::`.

#[path = "../common/mod.rs"]
mod common;

mod approvals_and_settling;
mod auto_settle;
mod cold_compaction;
mod forks;
mod keepers;
mod member_bumps;
mod rewinds;
mod session_rotation;
mod settle;
mod settle_idle;
mod thread_commands;
mod thread_create_paused_outcomes;
mod thread_wakes;
mod turn_begun;
mod turn_started_member_origin;
mod turns;
