//! Memory asked and searched, within its budget and its reader's sight.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test recall assistant_lineage_recall_oracle::`.

#[path = "../common/mod.rs"]
mod common;

mod assistant_lineage_recall_oracle;
mod recall_budget;
mod recall_m4;
mod recall_registry;
mod recall_sender_redaction;
mod recall_sift;
mod recall_thread_oracle;
mod recall_v2;
mod recall_when;
