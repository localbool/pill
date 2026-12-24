//! TEAR-W7: updates, rollbacks, release trust and the shim's drain, each a
//! test over the real crate (wiki `engineering/tear-testing`):
//!
//! - `update-swap-rollback` ([`swap`]): `pill-watchdog`'s swap, probation
//!   and rollback steps on a real folder, stopped at every durable step and
//!   started again.
//! - `release-trust` ([`trust`]): `pill-release`'s `TrustState` against an
//!   adversary that forges, replays, tampers, mixes binaries and rotates
//!   keys.
//! - `shim-drain` ([`drain`]): `pill-shim`'s event ring read by node
//!   generations that each attach from 0 and replay it all, as `pill-node`
//!   does, stopping between and inside the shim's turns, through the
//!   node's real stream reader, and the shim protocol read a version
//!   apart either way.
//!
//! TEAR-W7-FU1, the follow-ups:
//!
//! - `fleet-rollout` ([`fleet`]): the record's rollout moved by a member
//!   and by a hub reporting what it read a moment ago, the clock stepping
//!   back: only the member makes a rollout roll (no `N <-> N+1` ping-pong
//!   after a rollback), and its word wins over a stale report.
//! - `probation-sleep` ([`probation`]): `pill-watchdog`'s probation and
//!   gateway-stage clocks across a [`crate::sim::VirtualClock`] that sleeps:
//!   verdicts of awake time alone.
//!
//! Not here: a cancel or a resume in the middle of a node's download or
//! verify. That is `pill-node`'s (`update.rs`: its fetch and its
//! `Cancel`), which this crate does not link (its manifest wires the
//! libraries the hub and node share, never the node itself); it is left
//! to the real-binary tests.

pub mod drain;
pub mod fleet;
pub mod probation;
pub mod swap;
pub mod trust;

use tear_host::Failure;

fn fail<T>(name: &str, message: impl Into<String>) -> Result<T, Failure> {
    Err(Failure::assert(name, message))
}

/// A host's own trouble (a folder it cannot make, a file it cannot write):
/// never one of the invariants, so no planted bug is taken for it.
fn setup<E: std::fmt::Display>(what: &str) -> impl FnOnce(E) -> Failure + '_ {
    move |err| Failure::assert("host-setup", format!("{what}: {err}"))
}
