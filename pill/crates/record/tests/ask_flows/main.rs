//! Asks by kind, and who may see or answer one.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test ask_flows attach_held_conversation_oracle::`.

#[path = "../common/mod.rs"]
mod common;

mod attach_held_conversation_oracle;
mod blocking_ask_ready;
mod cua;
mod cua_ask;
mod held_ask_oracles;
mod held_conversation_ask_oracles;
mod hub_project_ask;
mod interactive_asks;
mod keep_asks_scope;
mod large_asks;
mod member_only_asks_no_tell_hive;
mod native_asks_ux;
mod ni_p3_ask_parts;
mod removed_thread_sight;
mod role_update_asks;
mod secret_asks;
