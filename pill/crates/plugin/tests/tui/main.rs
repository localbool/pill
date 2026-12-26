//! `pill` at a terminal: the real program in a pseudo-terminal, against a
//! real hub, its screen read as the cells a terminal would show.
//!
//! ```text
//! cargo test -p pill-plugin --test tui                      pairing, end to end
//! cargo build -p pill-hub -p pill-watchdog
//! cargo test -p pill-plugin --test tui -- --ignored setup   setting up, as a user (not root)
//! scripts/tui-screenshots.sh <folder>                       the pictures
//! ```
#![cfg(unix)]

mod live;
mod rig;
mod setup;
mod shots;
mod terminal;
