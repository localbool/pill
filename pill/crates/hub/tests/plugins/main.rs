//! MCP servers, skills and plugins, their sign-ins and their password
//! managers.
//!
//! One test binary: each file here is a module of it, and `common` is built
//! once for them all. A new file goes in this folder and in the list below.
//! One file's tests: `cargo test -p pill-hub --test plugins bridge::`.

#[path = "../common/mod.rs"]
mod common;

mod bridge;
mod built_in_plugins;
mod built_ins;
mod centralized_skills_mcp_e2e;
mod connections;
mod hub_skills;
mod mcp_integrations_bridge;
mod mcp_proxy;
mod media_render;
mod remote_mcp_api_key;
mod remote_mcp_oauth_bridge2;
mod remote_mcp_refresh_seams;
mod skills_mcp;
mod sound_mcp;
mod vault_sync;
