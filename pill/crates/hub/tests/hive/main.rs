//! The Hive and its projects: jobs, check-ins, the board and the ledger.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test hive archive_preflight::`.

#[path = "../common/mod.rs"]
mod common;

mod archive_preflight;
mod ask_audience;
mod board;
mod board_schedule_wake_only;
mod check_in_micro;
mod check_in_scorecard;
mod discussion_refresh;
mod hive_jobs;
mod hive_sibling_propagation;
mod owner_cross_project_board;
mod project_ledger_holds_sight;
mod project_ledger_pending_asks_sight;
mod project_pulse;
mod project_setup;
mod registry_nudge;
mod starter_folder_lineage;
mod threads_index;
