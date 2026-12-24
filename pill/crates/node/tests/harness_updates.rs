//! An installed harness's CLI against its newest release, asked of the node
//! from the app (`HubFrame::HarnessUpdates`), against a stand-in hub: the
//! node says it takes the order, answers each under its id off its line,
//! and never looks upstream for a harness it does not have.
//!
//! Run with `cargo test -p pill-node --test harness_updates`.

mod common;

use std::time::Duration;

use common::*;
use pill_proto::wire::{HarnessUpdatesAction, HarnessUpdatesOrder, HubFrame, HARNESS_NOT_INSTALLED, HARNESS_UPDATES_FEATURE};

const SOON: Duration = Duration::from_secs(60);

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_harness_updates_order_is_answered_under_its_id_and_a_harness_not_here_says_so() {
    let scratch = Scratch::new("harness-updates");
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    hub.seen(|seen| assert!(seen.hellos[0].features.iter().any(|feature| feature == HARNESS_UPDATES_FEATURE), "the node says it takes them"));

    for (id, action) in [("updates-status", HarnessUpdatesAction::Status), ("updates-check", HarnessUpdatesAction::Check), ("updates-apply", HarnessUpdatesAction::Apply), ("updates-cancel", HarnessUpdatesAction::Cancel)] {
        let order = HubFrame::HarnessUpdates(HarnessUpdatesOrder { id: id.into(), harness: "no-such-harness".into(), action });
        assert!(hub.send(&order));
        let said = hub.wait(id, SOON, |seen| seen.harness_updates.get(id).cloned()).await;
        assert_eq!((said.harness.as_str(), said.state.as_str()), ("no-such-harness", HARNESS_NOT_INSTALLED), "{action:?}: {said:?}\n{}", node.log_tail());
        assert_eq!((said.installed_version.as_deref(), said.latest_version.as_deref(), said.can_apply), (None, None, false));
    }
    node.stop();
}
