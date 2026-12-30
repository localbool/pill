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
use pill_proto::{Device, Millis, Node, NodeId};
use tokio::task::AbortHandle;

use super::{Inner, Nodes};
use crate::record::Record;

/// How often, at most, a machine that stays connected has its time written
/// to the record: the time a hub that stops without a word forgets of it.
pub(super) const NODE_SEEN_PERSIST_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// How many more times a machine's coming or leaving is written where the
/// record could not keep it (its disk full a moment), as a device's leave is
/// ([`crate::clients::Lines`]): one that left says no more, and other
/// screens would show its devices as connected till it is back.
const NODE_SEEN_RETRIES: u32 = 5;

/// How long before the first of them. Each later one waits twice as long as
/// the one before: half a minute in all.
const NODE_SEEN_RETRY_AFTER: Duration = Duration::from_secs(1);

/// When a machine was last seen, and the newest such time handed to the
/// record: `None` before the first, and again once a write of it failed.
/// Neither ever moves back, whatever the clock does.
#[derive(Clone, Copy)]
struct SeenNode {
    at: Millis,
    persisted_at: Option<Millis>,
    /// The record failed to keep that it connected or left: its next write
    /// says so, whatever it is of.
    owed: bool,
}

/// The machines known here: those the record had a time of as the hub
/// started, and those welcomed since. The workspace's own alone
/// (`Node::is_machine`): never a sandbox, a server an agent made, nor one
/// revoked ([`Nodes::forget_seen`]).
#[derive(Default)]
struct Known {
    nodes: HashMap<NodeId, SeenNode>,
    /// The waits to write one again, each called off by a newer write of
    /// its machine, its access gone or the hub stopping. Each by its number:
    /// one that ended just as it was called off finds another's here, or
    /// none, and does nothing ([`Seen::again`]).
    waits: HashMap<NodeId, (u64, AbortHandle)>,
    /// How many waits there were: the last one's number.
    waited: u64,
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
        self.nodes.entry(node.clone()).or_insert(SeenNode { at: now, persisted_at: None, owed: false });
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
        let force = force || seen.owed;
        (seen.persisted_at, seen.owed) = (Some(at), false);
        self.call_off(node);
        Some(SeenWrite { id: format!("node-seen:{}", self.ids.ulid(now)), seen: NodeSeen { node: node.clone(), at, force } })
    }

    fn call_off(&mut self, node: &NodeId) {
        if let Some((_, wait)) = self.waits.remove(node) {
            wait.abort();
        }
    }

    /// Keeps the wait to write `node` again that `start` starts, in place of
    /// any before it: handed its number, which it gives back as it ends.
    fn wait(&mut self, node: &NodeId, start: impl FnOnce(u64) -> AbortHandle) {
        self.call_off(node);
        self.waited += 1;
        self.waits.insert(node.clone(), (self.waited, start(self.waited)));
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

    /// The write `failed` was never made, so the next is due at once; unless
    /// a newer one was handed on since, which says it all. True where it
    /// told of the machine's coming or leaving, still to be said.
    fn failed(&self, failed: &NodeSeen) -> bool {
        let mut known = self.held();
        let Some(seen) = known.nodes.get_mut(&failed.node).filter(|seen| seen.persisted_at == Some(failed.at)) else { return false };
        (seen.persisted_at, seen.owed) = (None, failed.force);
        failed.force && !known.stopped
    }

    /// Nothing more is known of `node`: it is no machine, or no longer one.
    pub(super) fn forget(&self, node: &NodeId) {
        let mut known = self.held();
        known.nodes.remove(node);
        known.call_off(node);
    }

    /// The wait `wait` to write `node` again is over: what to write of it,
    /// unless a newer write said it, or that wait was called off as it
    /// ended. A newer one's in its place is left alone.
    fn again(&self, node: &NodeId, wait: u64) -> Option<SeenWrite> {
        let mut known = self.held();
        if known.waits.get(node).is_none_or(|(newest, _)| *newest != wait) {
            return None;
        }
        known.waits.remove(node);
        let at = known.nodes.get(node).filter(|seen| seen.owed)?.at;
        known.saw(node, at, true)
    }

    /// Hands `write`, that failed `tries` times before, to the record's
    /// writer ([`Inner::write_seen`]).
    fn write(&self, record: &Record, write: SeenWrite, tries: u32) {
        if record.is_demoted() {
            return;
        }
        let SeenWrite { id, seen: said } = write;
        let (to, command) = (record.clone(), pill_proto::Command::HubNodeSeen(said.clone()));
        let mut writing = Box::pin(async move { to.hub(id, command).await });
        // Its first poll puts it in the writer's queue, so whatever is waited
        // on after ([`Record::barrier`], a freeze) comes after it.
        match (&mut writing).now_or_never() {
            Some(done) => self.wrote(record, &said, tries, done.err()),
            None => {
                if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                    let (seen, record) = (self.clone(), record.clone());
                    runtime.spawn(async move {
                        let done = writing.await;
                        seen.wrote(&record, &said, tries, done.err());
                    });
                }
            }
        }
    }

    /// How the write of `said` ended. A coming or leaving that failed is
    /// written again a little later, up to [`NODE_SEEN_RETRIES`] times: not
    /// one refused by a freeze, said as the record thaws
    /// ([`Nodes::say_again`]).
    fn wrote(&self, record: &Record, said: &NodeSeen, tries: u32, err: Option<pill_proto::Rejected>) {
        let Some(err) = err else { return };
        eprintln!("pill-hub: when a machine was last seen could not be kept: {err:?}");
        if !self.failed(said) || crate::record::is_frozen_out(&err) {
            return;
        }
        if tries >= NODE_SEEN_RETRIES {
            return eprintln!("pill-hub: that {} came or left was not kept after {tries} more tries: other screens may show its devices as they were until its next word or the hub starts again", said.node);
        }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        let mut known = self.held();
        // A newer write, a revoke or a stop since: nothing is owed.
        if known.stopped || known.nodes.get(&said.node).is_none_or(|seen| !seen.owed) {
            return;
        }
        let (seen, record, node) = (self.clone(), record.clone(), said.node.clone());
        known.wait(&said.node, |wait| {
            let waiting = runtime.spawn(async move {
                tokio::time::sleep(NODE_SEEN_RETRY_AFTER * 2u32.pow(tries)).await;
                if let Some(write) = seen.again(&node, wait) {
                    seen.write(&record, write, tries + 1);
                }
            });
            waiting.abort_handle()
        });
    }
}

impl Inner {
    /// Hands a machine's time to the record's writer, waiting for nothing,
    /// as [`crate::clients::Lines`] does a device's: always after how the
    /// machine stands changed here, so whoever reads the rows it moves is
    /// told how it stands by then. Never on a hub a move left behind. One
    /// the record refuses or fails to keep is said, and made again
    /// ([`Seen::wrote`]).
    pub(super) fn write_seen(&self, write: Option<SeenWrite>) {
        if let (Some(write), Some(record)) = (write, self.record.get()) {
            self.seen.write(record, write, 0);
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
    /// the time it had. What the harnesses of a node that is no machine of
    /// the workspace's listed, kept from before the hub started, is let go of.
    pub(crate) async fn seed_seen(&self, record: &Record) {
        let nodes = match record.read(|store| store.all::<Node>()).await {
            Ok(nodes) => nodes,
            Err(err) => return eprintln!("pill-hub: when each machine was last seen could not be read: {err}"),
        };
        let machines: Vec<Node> = nodes.into_iter().filter(Node::is_machine).collect();
        self.inner.keep_harness_models_of(&machines.iter().map(|node| node.id.clone()).collect());
        let mut known = self.inner.seen.held();
        for node in machines {
            if let Some(at) = node.last_seen {
                let seen = known.nodes.entry(node.id).or_insert(SeenNode { at, persisted_at: Some(at), owed: false });
                seen.at = seen.at.max(at);
            }
        }
    }

    /// Lets go of when `node` was last seen, and of the models its harnesses
    /// listed: it lost its access, and says nothing more of any device.
    pub(crate) fn forget_seen(&self, node: &NodeId) {
        self.inner.seen.forget(node);
        self.inner.forget_harness_models(node);
    }

    /// Whether `node` is connected now, and when it was last seen: since the
    /// hub started, or before as the record kept it. Nothing of one not
    /// known: revoked, a cloud sandbox, or a server an agent made.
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
        let mut known = self.inner.seen.held();
        known.stopped = true;
        for (_, (_, wait)) in known.waits.drain() {
            wait.abort();
        }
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
        for node in nodes.into_iter().filter(Node::is_machine) {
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
    use pill_proto::command::NodeSeen;
    use pill_proto::{IdGen, Millis, NodeId};

    const EVERY: Millis = NODE_SEEN_PERSIST_INTERVAL.as_millis() as Millis;

    /// A wait to write `node` again that never ends by itself: its number.
    fn waiting(seen: &Seen, node: &NodeId) -> u64 {
        let mut known = seen.held();
        known.wait(node, |_| tokio::spawn(std::future::pending::<()>()).abort_handle());
        known.waited
    }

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
    /// machine is written, and says it came or left where that was what
    /// failed, unless a newer one was handed on since.
    #[tokio::test]
    async fn a_time_the_record_did_not_take_is_due_again() {
        let (seen, mac) = (Seen::default(), IdGen::new().id::<NodeId>(1));
        let said = |at: Millis, force: bool| NodeSeen { node: mac.clone(), at, force };
        seen.came(&mac, 1_000).unwrap();
        assert!(!seen.failed(&said(999, true)), "an older one's failure says nothing");
        let wait = waiting(&seen, &mac);
        assert!(seen.saw(&mac, 1_001, false).is_none() && seen.again(&mac, wait).is_none());
        assert!(seen.failed(&said(1_000, true)), "that it came is still to be said");
        let wait = waiting(&seen, &mac);
        let beat = seen.saw(&mac, 1_002, false).expect("due at once");
        assert_eq!((beat.seen.at, beat.seen.force), (1_002, true), "and it says so");
        assert!(seen.again(&mac, wait).is_none(), "said by then");

        let left = seen.saw(&mac, 1_003, true).unwrap().seen;
        assert!(seen.failed(&left));
        let wait = waiting(&seen, &mac);
        let again = seen.again(&mac, wait).expect("it says no more, so its leave is written again");
        assert_eq!((again.seen.at, again.seen.force), (1_003, true));

        // A time alone waits for the next, and nothing waits past a stop.
        let beat = seen.saw(&mac, 1_003 + EVERY, false).unwrap().seen;
        let wait = waiting(&seen, &mac);
        assert!(!seen.failed(&beat) && seen.again(&mac, wait).is_none());
        let left = seen.saw(&mac, 1_004 + EVERY, true).unwrap().seen;
        let wait = waiting(&seen, &mac);
        seen.held().stopped = true;
        assert!(!seen.failed(&left) && seen.again(&mac, wait).is_none());
    }

    /// A wait that ended just as a newer write called it off, too late to be
    /// stopped, finds the wait of that one in its place: it writes nothing,
    /// and leaves the newer one to write, and to be called off by a revoke.
    #[tokio::test]
    async fn a_wait_called_off_as_it_ended_leaves_the_newer_one_alone() {
        let (seen, mac) = (Seen::default(), IdGen::new().id::<NodeId>(1));
        let came = seen.came(&mac, 1_000).unwrap().seen;
        assert!(seen.failed(&came));
        let first = waiting(&seen, &mac);
        let left = seen.saw(&mac, 2_000, true).unwrap().seen;
        assert!(seen.failed(&left));
        let second = waiting(&seen, &mac);
        assert_ne!(first, second);

        assert!(seen.again(&mac, first).is_none(), "called off: it is the newer one's to say");
        assert!(seen.held().waits.contains_key(&mac) && seen.held().nodes[&mac].owed, "which still waits to");
        let again = seen.again(&mac, second).expect("and says it");
        assert_eq!((again.seen.at, again.seen.force), (2_000, true));
        assert!(seen.again(&mac, second).is_none(), "once");

        // Its access gone, nothing of it is waited for, nor known.
        let left = seen.saw(&mac, 3_000, true).unwrap().seen;
        assert!(seen.failed(&left));
        let third = waiting(&seen, &mac);
        let waits = seen.held().waits[&mac].1.clone();
        seen.forget(&mac);
        tokio::task::yield_now().await;
        assert!(waits.is_finished() && seen.again(&mac, third).is_none());
        assert!(seen.held().nodes.is_empty() && seen.held().waits.is_empty());
    }
}
