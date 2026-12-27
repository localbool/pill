//! A hub or node that stops, crashes or hangs, and what is picked up after.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test restarts crash_and_restart_recovery::`.

#[path = "../common/mod.rs"]
mod common;

mod crash_and_restart_recovery;
mod durable;
mod gateway_restart_auth;
mod hub_restart_preserves_turns;
mod job_output_restart;
mod local_lifeline;
mod ran_ahead;
mod reconcile_told;
mod reconcile_unhanded;
mod resume_kind_restart;
mod startup_gate;
mod stuck_turns;
