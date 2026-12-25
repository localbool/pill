//! What memory keeps: the wiki, pages, decisions and guides, and the
//! planner that finds them.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test memory contact_wiki_withdrawn::`.

#[path = "../common/mod.rs"]
mod common;

mod contact_wiki_withdrawn;
mod decision_capture;
mod decisions;
mod memory_filters;
mod memory_import;
mod page_notes;
mod pages;
mod recall_m5;
mod wiki_assets;
mod wiki_review_seat;
mod workflow_guides;
