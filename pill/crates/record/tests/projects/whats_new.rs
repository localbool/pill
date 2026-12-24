//! The Redpill track and What's New as the record keeps them: `redpill` is
//! a release channel the fleet may follow beside `stable`, and a member's
//! dismissal of a release's What's New is one mark on his own member row,
//! synced to every device of his.
//!
//! Run with `cargo test -p pill-record --test projects whats_new::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::fleet::SetReleaseChannel;
use pill_proto::*;

fn dismissed(version: &str) -> Command {
    Command::MemberWhatsNewSeen(MemberWhatsNewSeen { version: version.into() })
}

fn me(w: &World) -> Member {
    let id = w.member().member().cloned().unwrap();
    w.store.find::<Member>(id.as_str()).unwrap().expect("the owner's row")
}

fn channel(w: &World) -> String {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().release_channel
}

fn set_channel(name: &str) -> Command {
    Command::WorkspaceSetReleaseChannel(SetReleaseChannel { release_channel: name.into() })
}

#[test]
fn the_fleet_follows_stable_or_redpill_and_no_other_channel() {
    let mut w = World::new();
    assert_eq!(channel(&w), "stable");
    assert_eq!(fleet::CHANNELS, ["stable", "redpill"]);
    assert_eq!(fleet::REDPILL_CHANNEL, "redpill");
    w.ok(w.member(), set_channel("redpill"));
    assert_eq!(channel(&w), "redpill");
    // Said again, nothing changes.
    assert!(matches!(w.ok(w.member(), set_channel(" redpill ")).output, Output::Skipped { .. }));
    for unknown in ["beta", "", "Redpill", "nightly", "stable-ish"] {
        assert!(matches!(w.refused(w.member(), set_channel(unknown)), Rejected::Invalid { .. }), "{unknown:?}");
        assert_eq!(channel(&w), "redpill", "{unknown:?} left it as it was");
    }
    w.ok(w.member(), set_channel("stable"));
    assert_eq!(channel(&w), "stable");
}

#[test]
fn a_dismissed_whats_new_is_the_members_own_mark_on_every_device() {
    let mut w = World::new();
    assert_eq!(me(&w).whats_new_seen, None, "nothing dismissed yet");
    let done = w.ok(w.member(), dismissed("1.6.0"));
    assert_eq!(events_of(&done.events, EventKind::WhatsNewSeen).len(), 1);
    assert_eq!(me(&w).whats_new_seen.as_deref(), Some("1.6.0"));
    // The same release again, however it is written: nothing to do.
    for again in ["1.6.0", "  1.6.0 ", "v1.6.0"] {
        let applied = w.ok(w.member(), dismissed(again));
        assert!(matches!(applied.output, Output::Skipped { .. }), "{again:?}");
        assert!(events_of(&applied.events, EventKind::WhatsNewSeen).is_empty());
    }
    // A Redpill build's version, then another.
    w.ok(w.member(), dismissed("v1.7.0-redpill.6"));
    assert_eq!(me(&w).whats_new_seen.as_deref(), Some("1.7.0-redpill.6"));
    // A device catching up is sent the member row with the mark on it.
    let (_, rows) = w.store.rows_in(SyncCollection::Core).unwrap();
    let synced = rows.iter().any(|row| matches!(row, AnyRow::Member(m) if m.whats_new_seen.as_deref() == Some("1.7.0-redpill.6")));
    assert!(synced, "the member row with its mark is synced");
}

/// Device A on 1.6.0 dismisses; device B, still on 1.5.0 (or slow to
/// send), dismisses its older modal after: the mark stays at 1.6.0, so no
/// device is shown 1.6.0's What's New again.
#[test]
fn the_mark_only_moves_forward_in_release_order() {
    let mut w = World::new();
    w.ok(w.member(), dismissed("1.6.0"));
    for older in ["1.5.0", "1.6.0-rc.3", "v1.5.9", "1.6.0-redpill.9", "0.9.0"] {
        let applied = w.ok(w.member(), dismissed(older));
        assert!(matches!(applied.output, Output::Skipped { .. }), "{older:?}");
        assert!(events_of(&applied.events, EventKind::WhatsNewSeen).is_empty());
        assert_eq!(me(&w).whats_new_seen.as_deref(), Some("1.6.0"), "{older:?} took it back");
    }
    // Build metadata never orders, and is not kept.
    assert!(matches!(w.ok(w.member(), dismissed("1.6.0+abc")).output, Output::Skipped { .. }));
    assert_eq!(me(&w).whats_new_seen.as_deref(), Some("1.6.0"));
    // Redpill builds order as semver: .6 < .10 < the release itself.
    w.ok(w.member(), dismissed("1.7.0-redpill.6"));
    w.ok(w.member(), dismissed("1.7.0-redpill.10+boat"));
    assert_eq!(me(&w).whats_new_seen.as_deref(), Some("1.7.0-redpill.10"));
    assert!(matches!(w.ok(w.member(), dismissed("1.7.0-redpill.9")).output, Output::Skipped { .. }));
    assert!(matches!(w.ok(w.member(), dismissed("1.7.0-redpill.6")).output, Output::Skipped { .. }));
    w.ok(w.member(), dismissed("1.7.0"));
    assert_eq!(me(&w).whats_new_seen.as_deref(), Some("1.7.0"));
    assert!(matches!(w.ok(w.member(), dismissed("1.7.0-redpill.11")).output, Output::Skipped { .. }));
    // A first mark from a fresh workspace: any valid release.
    let mut fresh = World::new();
    fresh.ok(fresh.member(), dismissed("v0.1.0+build.7"));
    assert_eq!(me(&fresh).whats_new_seen.as_deref(), Some("0.1.0"));
}

#[test]
fn only_a_member_marks_and_only_his_own_row() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Print quotes");
    // An idle project thread (no word of the member's) never dismisses
    // What's New for him by itself: the mark is the workspace's, out of its
    // project's scope, so it is asked of him (TP-3). On his direct word an
    // unsealed thread applies it as him (`cross_scope_and_lineage`,
    // `15a35edd89`), never across a sealed wall.
    assert!(matches!(w.ok(World::agent(&worker), dismissed("1.6.0")).output, Output::Raised { .. }));
    assert_eq!(me(&w).whats_new_seen, None);
    // Another member (here one with no row) marks his own row or nothing:
    // the command names no member, so the owner's mark is never touched.
    let stranger = Actor::Member { member: IdGen::new().id(1_900_000_000_123) };
    w.refused(stranger, dismissed("1.6.0"));
    assert_eq!(me(&w).whats_new_seen, None);
}

#[test]
fn a_version_is_needed_short_and_plain() {
    let mut w = World::new();
    let long = format!("1.0.0-{}", "a".repeat(WHATS_NEW_SEEN_MAX));
    for bad in [
        "", "   ", "v", "vv1.0.0", "latest", "-1.0.0", long.as_str(), "1.6.0; drop", "1.6 .0", "1.6.0/../x", "ünï", "1.6.0\u{0}", "1", "1.6", "1..2",
        "9_9", "9_9.0.0", "1.2.3-", "1.2.3-<b>", "1.2.3+", "1.2.3.4", "+1.2.3",
    ] {
        assert!(matches!(w.refused(w.member(), dismissed(bad)), Rejected::Invalid { .. }), "{bad:?}");
    }
    assert_eq!(me(&w).whats_new_seen, None);
    // Exactly the longest taken.
    let longest = format!("1.0.0-{}", "a".repeat(WHATS_NEW_SEEN_MAX - 6));
    assert_eq!(longest.len(), WHATS_NEW_SEEN_MAX);
    w.ok(w.member(), dismissed(&longest));
    assert_eq!(me(&w).whats_new_seen.as_deref(), Some(longest.as_str()));
}

#[test]
fn a_member_row_from_before_the_mark_reads_and_writes_as_it_was() {
    let mut w = World::new();
    let row = me(&w);
    // An older build's row: no `whats_new_seen`.
    let mut json = serde_json::to_value(&row).unwrap();
    assert!(json.get("whats_new_seen").is_none(), "left out while none: {json}");
    json.as_object_mut().unwrap().remove("whats_new_seen");
    let back: Member = serde_json::from_value(json.clone()).unwrap();
    assert_eq!(back.whats_new_seen, None);
    assert_eq!(serde_json::to_value(&back).unwrap(), json, "written back the same");
    // With a mark it round-trips.
    w.ok(w.member(), dismissed("2.0.0"));
    let marked = me(&w);
    let again: Member = serde_json::from_value(serde_json::to_value(&marked).unwrap()).unwrap();
    assert_eq!(again.whats_new_seen.as_deref(), Some("2.0.0"));
}

#[test]
fn whats_new_seen_is_a_threads_tool_applied_on_the_members_own_turn_else_asked() {
    // TP-3: a thread's tool. Applied as the member on his own turn by a
    // thread outside projects (`TURN_APPLIES_AT_WORKSPACE`), and on his
    // direct word by any unsealed thread (`15a35edd89`); asked of him on a
    // turn that carries no word of his.
    assert!(!pill_proto::human_only("member.whats_new_seen"));
    assert!(pill_proto::thread_may_send("member.whats_new_seen"));
    assert!(pill_proto::turn_applies_at_workspace("member.whats_new_seen"));
    let specs = registry();
    let spec = specs.iter().find(|s| s.name == "member.whats_new_seen").expect("registered");
    assert_eq!(spec.caller, Caller::Member);
}
