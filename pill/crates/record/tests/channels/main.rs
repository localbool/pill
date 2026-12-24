//! Channels, group chats and mentions.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-record --test channels channel_setup::`.

#[path = "../common/mod.rs"]
mod common;

mod channel_setup;
mod channels;
mod group_chat;
mod in_app;
mod joined_at;
mod mentions;
mod notifications;
mod silence;
