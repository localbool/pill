//! Sealed work: commands that may not reach across the wall.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test sealed_commands sealed_a2a_send_guard::`.

#[path = "../common/mod.rs"]
mod common;

mod sealed_a2a_send_guard;
mod sealed_ask_gone_connect_reads;
mod sealed_ask_routine_reach;
mod sealed_chosen_ids_and_waits;
mod sealed_handoff_removal;
mod sealed_held_routine_ask;
mod sealed_hold_release_guard;
mod sealed_project_set_places;
mod sealed_queue_reach;
mod sealed_queue_runner_guard;
mod sealed_resource_account_role_guard;
mod sealed_thread_send_visibility;
mod sealed_to_open_project_guard;
mod sealed_wake_and_thread_mutators;
