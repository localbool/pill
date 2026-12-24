//! Every test `pill-tear-hosts` serves, in one list: `main` serves them,
//! `--list-manifest` prints them for `campaign.sh`, and a new host (TEAR-W7..
//! W12) is one entry here, with no edit to `main.rs` or `campaign.sh`.

use tear_host::ErasedTest;

use crate::orchestration::{board, channel, waits};
use crate::sync_security::{catchup, egress, feed, sight, stage, walls};
use crate::{handoff, jobs, lease, link_queue, mobility, routines, turns, updates};

pub struct HostEntry {
    /// The test's id (`tear test … --test ID`): its `TestInfo::id`.
    pub id: &'static str,
    /// The assertion its planted bug must fail (`failed: assert:NAME`): a
    /// failure for any other reason is no proof the test catches its bug.
    pub planted_bug_assertion: &'static str,
    pub build: fn() -> Box<dyn ErasedTest>,
}

pub const HOSTS: &[HostEntry] = &[
    HostEntry { id: "item-lease", planted_bug_assertion: "item-close-fenced", build: || Box::new(lease::LeaseTest) },
    HostEntry { id: "turn-fencing", planted_bug_assertion: "turn-end-fenced", build: || Box::new(turns::TurnTest) },
    HostEntry { id: "sandbox-jobs", planted_bug_assertion: "job-provider-pin-respected", build: || Box::new(jobs::JobTest) },
    HostEntry { id: "node-link", planted_bug_assertion: "bulk-ttl-and-fairness", build: || Box::new(link_queue::LinkTest) },
    HostEntry { id: "session-rotation", planted_bug_assertion: "rotation-once", build: || Box::new(handoff::rotation::RotTest) },
    HostEntry { id: "pending-replies", planted_bug_assertion: "reply-bound-to-turn", build: || Box::new(handoff::replies::ReplyTest) },
    HostEntry { id: "update-swap-rollback", planted_bug_assertion: "update-last-says-what-runs", build: || Box::new(updates::swap::SwapTest) },
    HostEntry { id: "release-trust", planted_bug_assertion: "release-installed-authentic", build: || Box::new(updates::trust::TrustTest) },
    HostEntry { id: "shim-drain", planted_bug_assertion: "shim-no-silent-loss", build: || Box::new(updates::drain::DrainTest) },
    HostEntry { id: "mcp-elicitation", planted_bug_assertion: "unused-answer-noticed", build: || Box::new(handoff::replies::ElicitTest) },
    HostEntry { id: "hub-move", planted_bug_assertion: "move-cursor-not-ahead", build: || Box::new(mobility::MoveTest) },
    HostEntry { id: "node-pairing", planted_bug_assertion: "revoked-node-disconnected", build: || Box::new(mobility::PairTest) },
    HostEntry { id: "routine-scheduler", planted_bug_assertion: "routine-script-runs-once", build: || Box::new(routines::RoutineTest) },
    HostEntry { id: "fleet-rollout", planted_bug_assertion: "fleet-member-wins", build: || Box::new(updates::fleet::FleetTest) },
    HostEntry { id: "probation-sleep", planted_bug_assertion: "probation-sleep-neutral", build: || Box::new(updates::probation::ProbTest) },
    // TEAR-W9: sealed-compartment noninterference and attachment streaming.
    HostEntry { id: "compartment-sight", planted_bug_assertion: "sealed-noninterference", build: || Box::new(sight::SightTest) },
    HostEntry { id: "files-walls", planted_bug_assertion: "sealed-noninterference", build: || Box::new(walls::WallTest) },
    HostEntry { id: "files-stage", planted_bug_assertion: "stage-digest-verified", build: || Box::new(stage::StageTest) },
    HostEntry { id: "sync-catchup", planted_bug_assertion: "sync-catchup-converges", build: || Box::new(catchup::CatchTest) },
    // TEAR-W9-FU2: the feed run for real, and the egress allowlist.
    HostEntry { id: "sync-feed", planted_bug_assertion: "sync-feed-converges", build: || Box::new(feed::FeedTest) },
    HostEntry { id: "egress-allowlist", planted_bug_assertion: "egress-allowlist-noninterference", build: || Box::new(egress::EgressTest) },
    // TEAR-W11: waits and cascades, the channel outbox, board CAS and watches.
    HostEntry { id: "orch-waits", planted_bug_assertion: "wait-wake-once", build: || Box::new(waits::WaitTest) },
    HostEntry { id: "channel-outbox", planted_bug_assertion: "outbox-send-once", build: || Box::new(channel::ChanTest) },
    HostEntry { id: "board-cas", planted_bug_assertion: "board-cas-linearizable", build: || Box::new(board::BoardTest) },
    // TEAR-W12: gateway failover, kept sandboxes and git handoff retries.
    HostEntry { id: "gateway-failover", planted_bug_assertion: "gw-cooldown-respected", build: || Box::new(crate::infra::gateway::GwTest) },
    HostEntry { id: "sandbox-kept", planted_bug_assertion: "sandbox-destroyed-not-reused", build: || Box::new(crate::infra::sandbox::SbxTest) },
    HostEntry { id: "git-handoff-retry", planted_bug_assertion: "push-fast-forward-only", build: || Box::new(crate::infra::handoff::GitTest) },
];

/// Every test, in the order of [`HOSTS`].
pub fn build_all() -> Vec<Box<dyn ErasedTest>> {
    HOSTS.iter().map(|h| (h.build)()).collect()
}

/// `--list-manifest`: one `<id>\t<planted_bug_assertion>` line per test.
pub fn manifest() -> String {
    HOSTS.iter().map(|h| format!("{}\t{}\n", h.id, h.planted_bug_assertion)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    // What `campaign.sh` reads as an id or an assertion: one word, no tab,
    // no space, no line break.
    fn word(s: &str) -> bool {
        !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    }

    #[test]
    fn entries_are_unique_and_match_their_tests() {
        assert!(!HOSTS.is_empty());
        let mut ids = BTreeSet::new();
        for h in HOSTS {
            assert!(ids.insert(h.id), "{} is registered twice", h.id);
            assert!(word(h.id), "id {:?} is not one word", h.id);
            assert!(word(h.planted_bug_assertion), "{}: planted-bug assertion {:?} is not one word", h.id, h.planted_bug_assertion);
            let info = (h.build)().info();
            assert_eq!(info.id, h.id, "the entry's id is its test's own");
            assert!(info.bug.is_some(), "{} plants no bug to prove it with", h.id);
        }
        assert_eq!(build_all().len(), HOSTS.len());
    }

    #[test]
    fn manifest_is_one_line_per_test() {
        let m = manifest();
        let lines: Vec<&str> = m.lines().collect();
        assert_eq!(lines.len(), HOSTS.len());
        for (line, h) in lines.iter().zip(HOSTS) {
            assert_eq!(line.split('\t').collect::<Vec<_>>(), vec![h.id, h.planted_bug_assertion]);
        }
        assert!(m.ends_with('\n'));
        assert!(m.starts_with("item-lease\titem-close-fenced\n"));
    }
}
