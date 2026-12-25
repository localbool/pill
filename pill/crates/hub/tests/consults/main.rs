//! Threads asking, helping and waking one another.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test consults consult::`.

#[path = "../common/mod.rs"]
mod common;

mod consult;
mod dead_coordinator;
mod helper_wake;
mod peer_ask;
mod peer_ask_entries;
mod peer_isolation;
mod queued_helpers_context;
