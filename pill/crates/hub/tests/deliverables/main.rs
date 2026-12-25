//! Deliverables and the office documents they hold.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test deliverables deliverable_providers_e2e::`.

#[path = "../common/mod.rs"]
mod common;

mod deliverable_providers_e2e;
mod deliverables_e2e;
mod deliverables_mcp;
mod office_accel;
