//! Cloud sandboxes: the threads and jobs that run in them.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test sandboxes sandbox_antigravity::`.

#[path = "../common/mod.rs"]
mod common;

mod sandbox_antigravity;
mod sandbox_jobs;
mod sandbox_threads;
mod sandbox_ui_audit;
