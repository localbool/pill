//! The record itself: its invariants, whole stories over it, and its store.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test invariants events_since_plan::`.

#[path = "../common/mod.rs"]
mod common;

mod bounded_reads;
mod events_since_plan;
mod invariants;
mod open;
mod retention;
mod scenarios;
mod smoke;
mod status_from_events;
mod spotlight;
mod storage;
