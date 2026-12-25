//! Views and sidebar pages, and what whole pages of rows hold.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test views compact_reads::`.

#[path = "../common/mod.rs"]
mod common;

mod compact_reads;
mod sidebar_pages;
mod view_contracts;
mod view_contracts_conformance;
mod view_offers;
mod wave3_projection_pagination;
