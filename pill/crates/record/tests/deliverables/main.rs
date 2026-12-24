//! Deliverables, pages, drafts and files.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test deliverables attachments_named::`.

#[path = "../common/mod.rs"]
mod common;

mod attachments_named;
mod canvas;
mod deliverables;
mod drafts;
mod edits;
mod file_uploads;
mod inline_chips;
mod page_notes;
mod sidebar_pages;
