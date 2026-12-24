//! TEAR-W12: the hub's infrastructure seams, each driven for real (wiki
//! `engineering/tear-testing`):
//!
//! - `gateway-failover` ([`gateway`]): model requests through
//!   `pill-gateway`'s picker and learning: cooldowns, unanswering
//!   addresses, sticky threads, bounded waits, backed-off locks, every
//!   request resolved once.
//! - `sandbox-kept` ([`sandbox`]): kept sandboxes in the record: never
//!   shared across threads or projects, never reused once destroyed or past
//!   their time to live, never run in for longer than is left of it,
//!   bounded or asked; the hub notes each sandbox it makes at once
//!   (create, ledger note, the record's word, the run), so a crashed hub's
//!   leftovers are destroyed and reconciled when it starts again.
//! - `git-handoff-retry` ([`handoff`]): `pill-git-handoff`'s fetch and push
//!   retried, cut short and rewritten: idempotent fetches, atomic refusals,
//!   fast-forward-only pushes, keys never left behind.

pub mod gateway;
pub mod handoff;
pub mod sandbox;
