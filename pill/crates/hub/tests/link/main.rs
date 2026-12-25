//! The link between hub, nodes and clients, and what is asked over it.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test link clients::`.

#[path = "../common/mod.rs"]
mod common;

mod clients;
mod e2e;
mod free_port;
mod hub_status_cli;
mod id_alias;
mod link;
mod measure;
mod ops;
mod pill_json_cors;
mod relay;
mod resource_wait;
mod shadow_hub;
mod socket_paging;
