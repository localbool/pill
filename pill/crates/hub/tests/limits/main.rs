//! Limits met, waited out and lifted, and the leases and claims kept
//! meanwhile.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test limits antigravity_lease::`.

#[path = "../common/mod.rs"]
mod common;

mod antigravity_lease;
mod handoff_and_ceilings;
mod lease_lapse_no_wake;
mod limit_claim_keepalive;
mod limit_watch;
