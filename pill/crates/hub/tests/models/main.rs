//! Models, harnesses and the accounts and providers that serve them.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test models api_providers::`.

#[path = "../common/mod.rs"]
mod common;

mod api_providers;
mod gateway_seat;
mod harness_models;
mod harness_sign_in;
mod harness_updates;
mod harness_upgrade;
mod model_catalog;
mod pill_router;
mod pill_router_model_states;
mod readers;
mod sent_attached_runner;
mod sign_in_descriptor;
mod start_turn_harness;
mod usage;
