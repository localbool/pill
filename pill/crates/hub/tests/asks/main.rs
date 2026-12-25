//! Asks and notices: raised, shown, answered and settled.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test asks ask_media_snapshot::`.

#[path = "../common/mod.rs"]
mod common;

mod ask_media_snapshot;
mod ask_wakes;
mod auto_settle;
mod background_asks;
mod cua_ask;
mod expect_oracle;
mod inbox_history;
mod interactive_asks;
mod ni_p3_ask_parts;
mod pasted_secrets;
mod replay_ask_side_effects;
mod reply_media_snapshot;
mod secret_asks;
