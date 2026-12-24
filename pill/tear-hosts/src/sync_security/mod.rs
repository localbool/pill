//! TEAR-W9: sealed-compartment noninterference, attachment streaming and
//! the feed codec, against the real `pill-record`, `pill-files` and
//! `pill-sync` (wiki `engineering/tear-testing`, `waves/active #31236`).
//!
//! Four tests, each driving the real code a hub or node runs and holding
//! what comes out of it to the shared kit's oracles ([`crate::sim`]):
//!
//! - `compartment-sight` ([`sight`]): the record's sight
//!   (`reduce/sight.rs` and `pill_proto::registry::sees_thread`, through
//!   `SqliteStore::sees_thread_ids` and `threads_index`) over root threads
//!   and children whose parent chains cross walls, while the member seals
//!   and unseals compartments, moves projects between them and threads
//!   between projects ([`TaintOracle`](crate::sim::TaintOracle):
//!   `sealed-noninterference`). Its feed cursor is host glue that asks
//!   that sight again on each delivery; the hub's own cursors are not
//!   reached.
//! - `files-walls` ([`walls`]): a node's walled reads and listings
//!   (`pill_files::Walls`, `read_unrestricted_walled`,
//!   `list_unrestricted_walled`, one level and two) of threads' own
//!   folders and the node's record files, by direct paths, `..`, symbolic
//!   and hard links, while grants are given and taken back under open file
//!   streams (`sealed-noninterference`). Each piece and listing is ordered
//!   with the grants as they stand then: the host's idealisation of what
//!   the hub sends, not what `pill-hub` does today (see below).
//! - `files-stage` ([`stage`]): chunked saves (`pill_files::write::
//!   StageStore`, `commit_staged`) begun, streamed, replayed after a lost
//!   ack, finished against the client's digest and committed, while the
//!   source changes under them, `StageStore::prune_stale` and
//!   `abort_actor` drop idle stages and the node crashes
//!   ([`CrashInjector`](crate::sim::CrashInjector)) just before or after a
//!   commit (`stage-digest-verified`).
//! - `sync-catchup` ([`catchup`]): the rows the hub's feed serves
//!   `pill-sync` (`rows_in` whole, `changes_since` after a revision, as
//!   `hub/src/clients.rs` reads them), sent as `pill_sync::codec` frames
//!   and folded into clients' copies while items close, threads are
//!   removed and history is let go of (`sync-catchup-converges`).
//!
//! TEAR-W9-FU2 added two more, and the seams around them:
//!
//! - `sync-feed` ([`feed`]): `pill-sync`'s engine run for real:
//!   `Feed::start` over the real record behind the hub's four traits and
//!   `Feed::serve` per client over in-memory WebSockets
//!   (`tokio::io::duplex`) on a current-thread runtime with a paused clock
//!   (`tokio` `test-util`, a direct dependency here). The pump, the
//!   slow-consumer `conn` queue (dropped, behind, caught up), `tails` gap
//!   fill after a listener is let go and blocks taken back, a hello's
//!   stale or future revisions, `Feed::revoke` and `Feed::to_member`
//!   (`sync-feed-converges`, `sync-feed-slow-consumer-recovers`,
//!   `sync-feed-sight-noninterference`). The warm set is off: `warm.rs`
//!   reads the wall clock. Its sight is the feed's own: `pill_sync`
//!   applies no compartment walls (every paired device mirrors the whole
//!   record), so it holds `Feed::to_member` (one member's frames reach
//!   that member's open lines alone, and all of them) and `Feed::revoke`
//!   (exactly the device's line cut, with its goodbye); sealed
//!   compartments' walls stay with `compartment-sight`, `files-walls` and
//!   `crates/hub/tests/files_walls_revocation.rs`.
//! - `egress-allowlist` ([`egress`]): the integration egress proxy's
//!   policy (`pill_proto::integrations_exec::{network_host_check,
//!   host_matches_allowlist, ip_is_public}`, in the order
//!   `node/src/integration_egress.rs` checks them) held to a
//!   [`TaintOracle`](crate::sim::TaintOracle) whose allowlist follows the
//!   member's grants (`allow_host`, `disallow_host`, `check_redirect`),
//!   through redirects followed after a host is taken back
//!   (`egress-allowlist-noninterference`).
//!
//! Beside them, outside this crate (it never links `pill-hub` or
//! `pill-node`): `crates/hub/tests/remote_mcp_refresh_seams.rs` (remote
//! MCP OAuth rotating refresh), `crates/hub/tests/attachments_sweep_seams.rs`
//! (attachments' keep and sweep) and `crates/node/tests/staging_sweep_seams.rs`
//! (the node's staging sweep).
//!
//! [`pbt`] holds `tear_pbt` properties of the same seams: chunk assembly
//! (`StageStore`), attachments taken in (`pill_files::ingest`: the byte
//! cap, the hash taken as the bytes stream, the move into place and one
//! copy of the same bytes), and `pill_sync::codec`'s deflate bound (a body
//! never inflates past what the reader allows).
//!
//! The hub's allowed-threads policy for the files it reads for agents
//! (`hub/src/files.rs`: a listing's scope pinned to the record's revision,
//! the walls held before every piece of a read, `thread_file`, warm finds
//! and recent files) is held by `crates/hub/tests/files_walls_revocation.rs`
//! (TEAR-W9-FU1); `files-walls` holds the node's `Walls` to fresh grants
//! per piece.

pub mod catchup;
pub mod egress;
pub mod feed;
pub mod sight;
pub mod stage;
pub mod walls;

#[cfg(test)]
mod pbt;

use std::path::{Path, PathBuf};

use std::sync::atomic::{AtomicU64, Ordering};

/// A folder of the trial's own, made fresh under the trial's data folder
/// (or the system's temporary one), removed when dropped. Its path never
/// goes into a reply or a snapshot: it differs between runs.
pub struct Scratch {
    root: PathBuf,
}

impl Scratch {
    pub fn new(data_dir: &str, label: &str) -> Result<Scratch, String> {
        static COUNT: AtomicU64 = AtomicU64::new(0);
        let base = if data_dir.trim().is_empty() { std::env::temp_dir() } else { PathBuf::from(data_dir) };
        let n = COUNT.fetch_add(1, Ordering::Relaxed);
        let root = base.join(format!("w9-{label}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).map_err(|e| format!("a scratch folder: {e}"))?;
        // Resolved, so the paths the trial names are the ones the code
        // under test resolves them to (a temporary folder behind a link).
        let root = std::fs::canonicalize(&root).map_err(|e| format!("the scratch folder resolved: {e}"))?;
        Ok(Scratch { root })
    }

    pub fn join(&self, rest: impl AsRef<Path>) -> PathBuf {
        self.root.join(rest)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// An id the trial names by number (`n` from 1), in the shape the record's
/// ids have (`thr_01JD…`).
pub fn fixed<T: std::str::FromStr>(prefix: &str, n: usize) -> T
where
    T::Err: std::fmt::Debug,
{
    format!("{prefix}01JD{n:022}").parse().expect("a fixed id")
}

/// What a read gave as bytes: its text, or its base64 decoded. Base64
/// that does not decode fails the trial (`scene`): its letters read as
/// bytes would be taken for a file's own.
pub fn piece_bytes(text: Option<&str>, base64: Option<&str>) -> Result<Vec<u8>, tear_host::Failure> {
    match (text, base64) {
        (Some(text), _) => Ok(text.as_bytes().to_vec()),
        (None, Some(b64)) => pill_proto::sandbox_tunnel::b64_decode(b64).map_err(|e| tear_host::Failure::assert("scene", format!("a piece's base64 did not decode: {e}"))),
        (None, None) => Ok(Vec::new()),
    }
}
