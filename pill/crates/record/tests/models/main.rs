//! Models, efforts and the harnesses that run them.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test models discovered_models::`.

#[path = "../common/mod.rs"]
mod common;

mod discovered_models;
mod fallback_effort;
mod harness_default_model;
mod harness_model_toggles;
mod harness_models;
mod hub_discussion_default_model;
mod last_used_model;
mod model_cascade;
mod model_efforts;
mod model_for_default_fallback;
mod model_off_debounce;
mod model_scoping;
mod model_speeds;
mod multi_source_harnesses;
mod thread_create_project_default;
mod thread_effort;
