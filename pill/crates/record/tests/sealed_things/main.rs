//! Sealed work: items, outcomes, pages and rows.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test sealed_things sealed_deliverable_place_reach::`.

#[path = "../common/mod.rs"]
mod common;

mod sealed_deliverable_place_reach;
mod sealed_item_commands_guard;
mod sealed_item_thing_reach;
mod sealed_outcome_and_playbook_guard;
mod sealed_outcome_playbook_handoff_and_events;
mod sealed_page_write_guard;
mod sealed_pr_link_guard;
mod sealed_reach_symmetry_and_board_role;
mod sealed_row_thread_reach;
mod sealed_thing_walls;
