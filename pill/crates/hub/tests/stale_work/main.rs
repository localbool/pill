//! Threads told that what they work from has changed.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test stale_work reactive_stale_work::`.

#[path = "../common/mod.rs"]
mod common;

mod reactive_stale_work;
mod stale_work_matcher;
