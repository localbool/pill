//! Accounts, sign-ins, their upkeep, and what spends through them.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test accounts account_type_gating::`.

#[path = "../common/mod.rs"]
mod common;

mod account_type_gating;
mod accounts;
mod antigravity_broker;
mod cards;
mod codex_security_auth;
mod own_sign_in;
mod pill_router;
mod sign_in_upkeep_routing;
mod skills_mcp;
mod spent_scope;
mod stripe_link_record;
mod tp3_owner_admin_and_key_setup;
mod upkeep;
mod vault_policy_synced;
mod vault_source_status;
