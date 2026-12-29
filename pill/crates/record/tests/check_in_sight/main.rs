//! What a check-in, a pulse or an id may give away.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test check_in_sight check_in_ask_sight::`.

#[path = "../common/mod.rs"]
mod common;

mod check_in_ask_sight;
mod check_in_hold_sight;
mod check_in_item_sight;
mod check_in_move_isolation;
mod check_in_stalled_sight;
mod check_in_unseen_item_isolation;
mod check_in_waiting_claims;
mod chosen_id_oracle;
mod expect_oracle;
mod item_sight_unified;
mod project_pulse_delta;
mod recall_thread_oracle;
mod routine_check_in_isolation;
mod sealed_check_in_behind;
mod sealed_check_in_rev_oracle;
