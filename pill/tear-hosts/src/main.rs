//! `pill-tear-hosts`: anomalyco/tear model tests over the hub's record,
//! served to `tear test pill/tear-hosts/Cargo.toml` (one binary, a test
//! each; `--test ID` picks one). See README.md and wiki
//! `engineering/tear-testing`.
//!
//! - `item-lease` ([`lease`]): lease lapse, double claims and fenced closes.
//! - `turn-fencing` ([`turns`]): turn admission, `turn_begun` over room, and
//!   late or repeated ends and cuts from a node that reconnects.
//! - `sandbox-jobs` ([`jobs`]): sandbox jobs placed, failed over, stopped
//!   and read across providers the member reorders.
//! - `node-link` ([`link_queue`]): a node's job, routine and bulk queues
//!   (`pill_proto::link_queue`) drained turn by turn on a virtual clock.
//!
//! [`registry`] lists them; [`sim`] is the shared kit Phase 2 hosts
//! (TEAR-W7..W12) build on. `pill-tear-hosts --list-manifest` prints one
//! `<id>\t<planted-bug assertion>` line per test (for `campaign.sh`) and
//! exits; any other start serves tear's stdio protocol.

mod handoff;
mod infra;
mod jobs;
mod lease;
mod link_queue;
mod mobility;
mod orchestration;
mod registry;
mod routines;
// The kit's hosts land in TEAR-W7..W12; until then only its tests use it.
#[allow(dead_code)]
mod sim;
mod sync_security;
mod turns;
mod updates;
mod world;

use std::io::Write;

use tear_host::serve_tests;

fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--list-manifest")) {
        let mut out = std::io::stdout().lock();
        if let Err(err) = out.write_all(registry::manifest().as_bytes()).and_then(|()| out.flush()) {
            eprintln!("pill-tear-hosts: --list-manifest: {err}");
            std::process::exit(1);
        }
        return;
    }
    if let Err(err) = serve_tests(registry::build_all()) {
        eprintln!("pill-tear-hosts: {err}");
        std::process::exit(1);
    }
}
