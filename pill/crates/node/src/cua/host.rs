//! Where the node's computer use says what it does: each thread's entries
//! into that thread's own list, live frames and the status to the hub.

use std::sync::{Arc, Weak};

use pill_proto::cua::{ComputerUseStatus, CuaPipFrameEvent};
use pill_proto::transcript::EntryBody;
use pill_proto::wire::NodeFrame;
use pill_proto::ThreadId;

use crate::node::Node;
use crate::threads::{self, Note};

/// The node, held weakly: the node holds its computer use, never the other
/// way round.
pub struct NodeHost {
    node: Weak<Node>,
}

impl NodeHost {
    pub fn new(node: &Arc<Node>) -> Arc<Self> {
        Arc::new(Self { node: Arc::downgrade(node) })
    }
}

impl super::CuaHost for NodeHost {
    fn entry(&self, thread: &ThreadId, key: &str, open: bool, entry: EntryBody) {
        if let Some(node) = self.node.upgrade() {
            threads::note(&node, thread, Note::Cua { key: key.to_owned(), open, entry: Box::new(entry) });
        }
    }

    fn pip(&self, frame: CuaPipFrameEvent) {
        // A frame is only worth its moment: none waits for a line that is down.
        if let Some(node) = self.node.upgrade() {
            node.link.pip(frame);
        }
    }

    fn status(&self, status: ComputerUseStatus) {
        if let Some(node) = self.node.upgrade() {
            // Every required permission granted again: what the check after
            // an update said was lost is resolved, its ask taken back.
            let resolved = post_update_cua_resolved(&status);
            node.link.send(NodeFrame::Cua(status));
            if resolved {
                node.link.permission_resolved(crate::update::POST_UPDATE_CUA_KEY);
            }
        }
    }

    fn turn_running(&self, thread: &ThreadId) -> bool {
        let Some(node) = self.node.upgrade() else { return false };
        node.store().thread(thread).ok().flatten().is_some_and(|row| node.engine.turn_running(&row.chat))
    }

    fn turn_mark(&self, thread: &ThreadId) -> Option<i64> {
        let node = self.node.upgrade()?;
        let row = node.store().thread(thread).ok().flatten()?;
        node.engine.turn_began(&row.chat)
    }

    fn desktop_refused(&self, thread: &ThreadId) -> Option<String> {
        let Some(node) = self.node.upgrade() else { return Some("the node is stopping".into()) };
        node.shared.desktop_refusal(thread).map(str::to_owned)
    }

    fn remote_desktop_refused(&self, thread: &ThreadId) -> Option<String> {
        let Some(node) = self.node.upgrade() else { return Some("the node is stopping".into()) };
        node.shared.thread_desktop_refusal(thread).map(str::to_owned)
    }

    fn send_frame(&self, frame: NodeFrame) -> bool {
        match self.node.upgrade() {
            Some(node) => {
                node.link.send(frame);
                true
            }
            None => false,
        }
    }

    fn stopping(&self, thread: &ThreadId) -> bool {
        self.node.upgrade().is_some_and(|node| node.threads.stopping(thread))
    }
}

/// Whether `status` says every required computer-use permission is
/// granted again, from a look that has landed: a report not checked yet
/// (a node just started, its first look still running) resolves nothing
/// ([`crate::update::cua_alert`]).
pub(crate) fn post_update_cua_resolved(status: &ComputerUseStatus) -> bool {
    status.permissions.all_required_granted() && crate::update::cua_alert(&status.permissions, 0).is_none()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cua::CuaHost;
    use pill_proto::cua::{CuaPermission, CuaPermissionState, CuaPermissions};

    /// In a cloud sandbox a thread is refused the sandbox's own desktop and
    /// not another machine's; one in an Isolated VM, under one, or that only
    /// reads is refused both, and every thread is once the node is gone.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_cloud_sandboxs_thread_may_drive_another_machine_and_a_confined_one_none() {
        let place = crate::node::test_node::Place::new("cua-host");
        let node = place.node().await;
        let plain = place.thread(node.store(), "plain", None);
        let inside = place.thread(node.store(), "inside", None);
        let under = place.thread(node.store(), "under", Some(&inside));
        let reader = place.thread(node.store(), "reader", None);
        node.shared.vm.keep_in(inside.thread.as_str()).unwrap();
        node.store().set_reads_only(&reader.thread, true).unwrap();
        let host = NodeHost::new(&node);
        node.shared.set_gateway_override(Some("http://127.0.0.1:9".into()));
        assert_eq!(host.desktop_refused(&plain.thread).as_deref(), Some(crate::node::IN_SANDBOX));
        assert_eq!(host.remote_desktop_refused(&plain.thread), None);
        for (row, why) in [(&inside, "Isolated VM"), (&under, "Isolated VM"), (&reader, "only reads")] {
            let refused = host.remote_desktop_refused(&row.thread).expect(&row.title);
            assert!(refused.contains(why), "{}: {refused}", row.title);
        }
        node.engine.shutdown().await;
        let gone = NodeHost { node: Weak::new() };
        assert!(gone.remote_desktop_refused(&plain.thread).is_some(), "a node that is gone refuses");
    }

    /// The check after an update's computer-use alert is resolved once every
    /// required permission is granted again, and only then.
    #[test]
    fn computer_use_granted_again_resolves_the_post_update_alert() {
        let required = |name: &str, state| CuaPermission { required: true, ..CuaPermission::new(name, state) };
        let with = |items| ComputerUseStatus { permissions: CuaPermissions { items, checked_at: Some(1), ..CuaPermissions::default() }, ..ComputerUseStatus::default() };
        // Not looked at yet (a node just started): nothing resolved.
        assert!(!post_update_cua_resolved(&ComputerUseStatus::default()));
        assert!(!post_update_cua_resolved(&with(vec![required("accessibility", CuaPermissionState::Denied)])));
        assert!(post_update_cua_resolved(&with(vec![required("accessibility", CuaPermissionState::Granted), required("screen_recording", CuaPermissionState::Granted)])));
        // And the link says it resolved only when it stood.
        let link = crate::link::Link::new();
        link.alerts.welcomed(&[pill_proto::wire::OS_PERMISSION_ALERT_FEATURE.to_owned()], |_| {});
        link.permission_blocked(pill_proto::wire::OsPermissionAlert { key: crate::update::POST_UPDATE_CUA_KEY.into(), permissions: vec!["accessibility".into()], ..Default::default() });
        assert!(link.alerts.active(crate::update::POST_UPDATE_CUA_KEY));
        link.permission_resolved(crate::update::POST_UPDATE_CUA_KEY);
        assert!(!link.alerts.active(crate::update::POST_UPDATE_CUA_KEY));
    }
}
