//! `pill-shim`: a tiny, stable supervisor for one long-lived process.
//!
//! A node runs a process it wants to survive the node's own restart (a
//! binary swap during a self-update, a crash) under a shim. The shim owns
//! the process (pipes, or a terminal), keeps its last output as numbered
//! events in a bounded ring, and answers on a Unix socket (on Windows a
//! named pipe its socket's path names) that only its own user may use. The node attaches with the last seq it read, gets every
//! retained event after it (and an explicit gap when the ring dropped
//! some), then the live stream. When the node goes away the shim and its
//! process go on, and a new node attaches again where the old one stopped.
//!
//! - [`proto`]: the JSON-lines protocol.
//! - [`ring`]: the bounded ring and its gap rule.
//! - [`server`]: the shim itself.
//! - [`client`]: a blocking client, and starting a shim.
//! - [`cli`]: the `pill-shim` program.
//! - [`tool`]: `pill-tool`, the same program by another name: an
//!   integration run through the hub from a shell, on the machine that
//!   keeps it.
//!
//! The protocol, permissions and ring semantics are in `pill/docs/shim.md`.

pub mod proto;
pub mod ring;
pub mod tool;

pub mod cli;
pub mod client;
pub mod server;

pub use proto::{Event, EventKind, Message, Metadata, Request, Status};

pub use client::{spawn, Attached, Client, Closer, SpawnOptions, Spawned};

/// This build's version, as `pill-shim --version` says it.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
