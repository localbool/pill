//! Routines and their runs.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test routines idle_compact::`.

#[path = "../common/mod.rs"]
mod common;

mod idle_compact;
mod routine_integration_triggers;
mod routine_limits;
mod routine_runs;
mod routine_scripts;
mod routine_thread_create_parent_sight;
mod routine_thread_create_scope_sight;
mod routine_thread_send_sight;
mod routine_turn_failures;
mod routines;
mod workspace_routine_channel_block;
