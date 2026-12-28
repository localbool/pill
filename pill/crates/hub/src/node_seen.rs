//! When each machine was last seen, kept in the record as each device's time
//! is ([`crate::clients::Lines`]): as it connects, as it leaves, and once
//! every [`NODE_SEEN_PERSIST_INTERVAL`] at most while it is connected. A
//! device linked to a machine (`Device::node`) is told by the machine's time
//! too ([`Nodes::standing`]), so a machine's coming and going moves its
//! devices' rows with its own (`hub.node_seen`, `force`).
//!
//! The lock here is held for a moment alone and takes no other with it, nor
//! is it ever held with `now`, `heard` or the clients' lines' own: how a
//! device stands is read from the lines, then from here, one after the other.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Duration;

use futures_util::FutureExt;
use pill_proto::command::NodeSeen;
use pill_proto::{Applied, Device, Millis, Node, NodeId, Rejected};

use super::{Inner, Nodes};
use crate::record::Record;

/// How often, at most, a machine that stays connected has its time written
/// to the record: the time a hub that stops without a word forgets of it.
pub(super) const NODE_SEEN_PERSIST_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// When a machine was last seen, and the newest such time handed to the
/// record: `None` before the first, and again once a write of it failed.
/// Neither ever moves back, whatever the clock does.
#[derive(Clone, Copy)]
struct SeenNode {
    at: Millis,
    persisted_at: Option<Millis>,
}

/// The machines known here: those the record had a time of as the hub
/// started, and those welcomed since. Never a sandbox, nor one revoked
/// ([`Nodes::forget_seen`]).
#[derive(Default)]
struct Known {
    nodes: HashMap<NodeId, SeenNode>,
    /// The hub has stopped: what a connection still ending says is written
    /// no more ([`Nodes::stopping_seen`]).
    stopped: bool,
    /// Makes the id of each write of a machine's time.
    ids: pill_proto::IdGen,
}

/// One write of when a machine was last seen, by its command's id.
pub(super) struct SeenWrite {
    id: String,
    seen: NodeSeen,
}

impl Known {
    /// `node` was welcomed at `now`: always written.
    fn came(&mut self, node: &NodeId, now: Millis) -> Option<SeenWrite> {
        self.nodes.entry(node.clone()).or_insert(SeenNode { at: now, persisted_at: None });
        self.saw(node, now, true)
    }

    /// `node` was seen at `now`: what to write of it, if it is time to.
    /// `force`: it connected or left just now, always written. One not known
    /// (a sandbox, one revoked) is left so.
    fn saw(&mut self, node: &NodeId, now: Millis, force: bool) -> Option<SeenWrite> {
        let seen = self.nodes.get_mut(node)?;
        seen.at = seen.at.max(now);
        let at = seen.at;
        let due = seen.persisted_at.is_none_or(|last| at.saturating_sub(last) >= NODE_SEEN_PERSIST_INTERVAL.as_millis() as Millis);
        if self.stopped || !force && !due {
            return None;
        }
        seen.persisted_at = Some(at);
        Some(SeenWrite { id: format!("node-seen:{}", self.ids.ulid(now)), seen: NodeSeen { node: node.clone(), at, force } })
    }
}

/// [`Known`], shared with the tasks that wait for a write's outcome.
#[derive(Clone, Default)]
pub(super) struct Seen(Arc<Mutex<Known>>);

impl Seen {
    fn held(&self) -> MutexGuard<'_, Known> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(super) fn came(&self, node: &NodeId, now: Millis) -> Option<SeenWrite> {
        self.held().came(node, now)
    }

    pub(super) fn saw(&self, node: &NodeId, now: Millis, force: bool) -> Option<SeenWrite> {
        self.held().saw(node, now, force)
    }

    /// How the write of `node`'s time `at` ended. One that failed was never
    /// written, so the next is due at once; unless a newer one was handed on
    /// since, which says it all.
    fn wrote(&self, node: &NodeId, at: Millis, done: Result<Applied, Rejected>) {
        let Err(err) = done else { return };
        eprintln!("pill-hub: when a machine was last seen could not be kept: {err:?}");
        if let Some(seen) = self.held().nodes.get_mut(node).filter(|seen| seen.persisted_at == Some(at)) {
            seen.persisted_at = None;
        }
    }
}

impl Inner {
    /// Hands a machine's time to the record's writer, waiting for nothing,
    /// as [`crate::clients::Lines`] does a device's: always after how the
    /// machine stands changed here, so whoever reads the rows it moves is
    /// told how it stands by then. Never on a hub a move left behind. One
    /// the record refuses or fails to keep is said, and made again with the
    /// next word of the machine.
    pub(super) fn write_seen(&self, write: Option<SeenWrite>) {
        let (Some(SeenWrite { id, seen }), Some(record)) = (write, self.record.get()) else { return };
        if record.is_demoted() {
            return;
        }
        let (node, at, record) = (seen.node.clone(), seen.at, record.clone());
        let mut writing = Box::pin(async move { record.hub(id, pill_proto::Command::HubNodeSeen(seen)).await });
        // Its first poll puts it in the writer's queue, so whatever is waited
        // on after ([`Record::barrier`], a freeze) comes after it.
        match (&mut writing).now_or_never() {
            Some(done) => self.seen.wrote(&node, at, done),
            None => {
                if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                    let seen = self.seen.clone();
                    runtime.spawn(async move {
                        let done = writing.await;
                        seen.wrote(&node, at, done);
                    });
                }
            }
        }
    }
}

/// The nodes, held weakly by the clients' lines ([`crate::clients::Lines`]),
/// which the nodes hold: neither ever keeps the other.
#[derive(Clone)]
pub struct WeakNodes(Weak<Inner>);

impl WeakNodes {
    pub fn upgrade(&self) -> Option<Nodes> {
        self.0.upgrade().map(|inner| Nodes { inner })
    }
}

impl Nodes {
    pub fn downgrade(&self) -> WeakNodes {
        WeakNodes(Arc::downgrade(&self.inner))
    }

    /// When each machine was last seen, as the record kept it: read once as
    /// the hub starts, so a machine that does not come back is still told by
    /// the time it had.
    pub(crate) async fn seed_seen(&self, record: &Record) {
        let nodes = match record.read(|store| store.all::<Node>()).await {
            Ok(nodes) => nodes,
            Err(err) => return eprintln!("pill-hub: when each machine was last seen could not be read: {err}"),
        };
        let mut known = self.inner.seen.held();
        for node in nodes.into_iter().filter(|node| !node.revoked && node.sandbox.is_none()) {
            if let Some(at) = node.last_seen {
                let seen = known.nodes.entry(node.id).or_insert(SeenNode { at, persisted_at: Some(at) });
                seen.at = seen.at.max(at);
            }
        }
    }

    /// Lets go of when `node` was last seen: it lost its access, and says
    /// nothing more of any device.
    pub(crate) fn forget_seen(&self, node: &NodeId) {
        self.inner.seen.held().nodes.remove(node);
    }

    /// Whether `node` is connected now, and when it was last seen: since the
    /// hub started, or before as the record kept it. Nothing of one not
    /// known, revoked, or a cloud sandbox.
    pub fn standing(&self, node: &NodeId) -> (bool, Option<Millis>) {
        let kept = self.inner.seen.held().nodes.get(node).map(|seen| seen.at);
        let Some(kept) = kept else { return (false, None) };
        let now = {
            let now = self.inner.now.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            now.get(node).map(|now| (now.sandbox.is_some(), now.connected, now.last_seen.max(now.away_since).max(now.heartbeat_read)))
        };
        match now {
            Some((true, _, _)) => (false, None),
            Some((false, connected, seen)) => (connected, Some(kept).max(seen).max(self.heard(node))),
            None => (false, Some(kept)),
        }
    }

    /// The hub is stopping: every machine still connected was seen until
    /// now, handed to the record before this returns, and none after it (a
    /// node's connection ends in a task of its own, which a stop never waits
    /// for).
    pub(crate) fn stopping_seen(&self) {
        let connected: Vec<NodeId> = {
            let now = self.inner.now.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            now.iter().filter(|(_, now)| now.connected).map(|(node, _)| node.clone()).collect()
        };
        let at = self.inner.clock.now();
        for node in connected {
            self.inner.write_seen(self.inner.seen.saw(&node, at, true));
        }
        self.inner.seen.held().stopped = true;
    }

    /// Says again how each machine a device is linked to stands, and any
    /// whose time the record has not heard: for the screens that missed it
    /// ([`crate::clients::Lines::say_again`]). A device never connected
    /// itself has no time of its own to be said again with, and is given
    /// none: its row moves with its machine's.
    pub(crate) async fn say_again(&self, record: &Record, devices: &[Device]) {
        let linked: HashSet<&NodeId> = devices.iter().filter(|device| !device.revoked).filter_map(|device| device.node.as_ref()).collect();
        let nodes = match record.read(|store| store.all::<Node>()).await {
            Ok(nodes) => nodes,
            Err(err) => return eprintln!("pill-hub: which machines are connected was not said again: {err}"),
        };
        for node in nodes.into_iter().filter(|node| !node.revoked && node.sandbox.is_none()) {
            let (_, seen) = self.standing(&node.id);
            let Some(at) = node.last_seen.max(seen) else { continue };
            if linked.contains(&node.id) || node.last_seen < Some(at) {
                self.inner.write_seen(self.inner.seen.came(&node.id, at));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Known, Seen, NODE_SEEN_PERSIST_INTERVAL};
    use pill_proto::{IdGen, Millis, NodeId, Rejected};

    const EVERY: Millis = NODE_SEEN_PERSIST_INTERVAL.as_millis() as Millis;

    /// A machine that stays connected is written once every five minutes at
    /// most, its time never back whatever the clock does; as it comes and as
    /// it leaves, always.
    #[test]
    fn a_connected_machine_is_written_once_every_five_minutes() {
        let (mut known, mac) = (Known::default(), IdGen::new().id::<NodeId>(1));
        assert!(known.saw(&mac, 500, true).is_none(), "one never welcomed is not known");
        let came = known.came(&mac, 1_000).expect("a welcome is written");
        assert_eq!((came.seen.at, came.seen.force), (1_000, true));
        assert!(known.saw(&mac, 999 + EVERY, false).is_none());
        assert_eq!(known.nodes[&mac].at, 999 + EVERY, "but known here");
        let beat = known.saw(&mac, 1_000 + EVERY, false).expect("five minutes on");
        assert_eq!((beat.seen.at, beat.seen.force), (1_000 + EVERY, false));
        assert_ne!(came.id, beat.id, "each write is its own command");
        let left = known.saw(&mac, 5, true).expect("a leave is written, whatever the clock says");
        assert_eq!((left.seen.at, left.seen.force), (1_000 + EVERY, true), "never back");
        known.stopped = true;
        assert!(known.saw(&mac, 9 * EVERY, true).is_none(), "nothing after a stop");
    }

    /// A write the record refused was never made: the next word of the
    /// machine is written, unless a newer one was handed on since.
    #[test]
    fn a_time_the_record_did_not_take_is_due_again() {
        let (seen, mac) = (Seen::default(), IdGen::new().id::<NodeId>(1));
        let full = || Err(Rejected::Failed { error: "the disk is full".into() });
        seen.came(&mac, 1_000).unwrap();
        seen.wrote(&mac, 999, full());
        assert!(seen.saw(&mac, 1_001, false).is_none(), "an older one's failure says nothing");
        seen.wrote(&mac, 1_000, full());
        assert!(seen.saw(&mac, 1_002, false).is_some());
    }
}
