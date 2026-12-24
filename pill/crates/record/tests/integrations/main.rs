//! Integrations, Git accounts and pull request links.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test integrations git::`.

#[path = "../common/mod.rs"]
mod common;

mod git;
mod integration_health_record;
mod integration_scope;
mod integration_sessions;
mod integrations;
mod integrations_record;
mod pr_link_home_wall_pin;
mod pr_link_move_reconcile;
