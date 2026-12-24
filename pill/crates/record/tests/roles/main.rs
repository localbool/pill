//! Roles, rules, playbooks and the registry.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test roles playbooks::`.

#[path = "../common/mod.rs"]
mod common;

mod playbooks;
mod registry;
mod role_used_active_work;
mod roles;
mod rule_add_answers_withdraw_guard;
mod rule_always_sealed_reach;
mod rules_and_roles;
