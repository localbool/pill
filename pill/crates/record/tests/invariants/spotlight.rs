//! A Mac's Spotlight exclusions: the member's settings on its row
//! (`node.spotlight_configure`), a fresh look (`node.spotlight_refresh`),
//! and how the Mac says they stand (`hub.node_spotlight_reported`).
//!
//! Run with `cargo test -p pill-record --test invariants spotlight::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::spotlight::*;
use pill_proto::*;

fn node(w: &World, id: &NodeId) -> Node {
    w.store.find::<Node>(id.as_str()).unwrap().unwrap()
}

/// A machine that said it runs `os`.
fn machine(w: &mut World, name: &str, n: u8, os: &str) -> NodeId {
    let id: NodeId = made(&w.ok(w.member(), Command::NodePair(NodePair { id: None, name: name.into(), public_key: format!("sha256:{}", format!("{n:02x}").repeat(32)) })));
    w.hub(Command::HubNodeReported(NodeReported { node: id.clone(), os: os.into(), sandbox: None, capacity: None, threads_dir: None, home: None })).unwrap();
    id
}

fn set(node: &NodeId) -> NodeSpotlightConfigure {
    NodeSpotlightConfigure { node: node.clone(), reset: false, enabled: None, add_extra_paths: vec![], remove_extra_paths: vec![], add_keep_indexed: vec![], remove_keep_indexed: vec![] }
}

fn paths(of: &[&str]) -> Vec<String> {
    of.iter().map(|path| (*path).to_owned()).collect()
}

fn report(at: u64) -> NodeSpotlightReport {
    NodeSpotlightReport {
        available: true,
        enabled: true,
        settings_rev: 1,
        managed_count: 1,
        entries: vec![NodeSpotlightEntry { path: "~/Code".into(), category: SpotlightCategory::Code, state: SpotlightEntryState::ExcludedByPill, reason: None }],
        home: Some("/Users/sam".into()),
        checked_at: Some(at),
        ..Default::default()
    }
}

/// Off until the member turns it on; every change raises `rev`, the same
/// again does not; a folder is in one list at most.
#[test]
fn a_macs_exclusions_are_off_until_set_and_each_change_raises_the_rev() {
    let mut w = World::new();
    let mac = machine(&mut w, "MacBook Pro", 1, "macOS 27");
    let row = node(&w, &mac);
    assert!(row.spotlight.is_default() && row.spotlight_status.is_none());
    let json = serde_json::to_value(&row).unwrap();
    assert!(json.get("spotlight").is_none() && json.get("spotlight_status").is_none(), "{json}");

    let on = w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), add_extra_paths: paths(&["~/Exports/", "/Volumes/Studio/app"]), ..set(&mac) }));
    let said = events_of(&on.events, EventKind::NodeSpotlightConfigured);
    assert_eq!(said.len(), 1);
    assert_eq!((said[0].detail["rev"].as_u64(), said[0].detail["extra_paths"].as_u64()), (Some(1), Some(2)));
    assert!(!said[0].detail.to_string().contains("Exports"), "an event names no folder");
    assert_eq!(node(&w, &mac).spotlight, NodeSpotlightSettings { enabled: true, extra_paths: paths(&["~/Exports", "/Volumes/Studio/app"]), keep_indexed_paths: vec![], rev: 1 });

    let again = w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), add_extra_paths: paths(&["~/Exports"]), ..set(&mac) }));
    assert!(matches!(again.output, Output::Skipped { .. }), "{:?}", again.output);
    assert_eq!(node(&w, &mac).spotlight.rev, 1);

    // Kept indexed, then added: excluded again, not refused.
    w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { add_keep_indexed: paths(&["~/Code"]), ..set(&mac) }));
    assert_eq!(node(&w, &mac).spotlight.keep_indexed_paths, paths(&["~/Code"]));
    w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { add_extra_paths: paths(&["~/Code"]), ..set(&mac) }));
    let now = node(&w, &mac).spotlight;
    assert!(now.keep_indexed_paths.is_empty() && now.extra_paths.contains(&"~/Code".to_owned()) && now.rev == 3, "{now:?}");

    // Off, then never set again: the rev goes on, so the Mac is told.
    w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(false), ..set(&mac) }));
    w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { reset: true, ..set(&mac) }));
    assert_eq!(node(&w, &mac).spotlight, NodeSpotlightSettings { rev: 5, ..Default::default() });
}

/// Once the Mac said its user's home, a path in full is the `~/...` one.
#[test]
fn a_path_in_full_is_the_one_under_home_once_that_is_known() {
    let mut w = World::new();
    let mac = machine(&mut w, "MacBook Pro", 1, "macOS 27");
    w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), add_extra_paths: paths(&["/Users/sam/Exports"]), ..set(&mac) }));
    assert_eq!(node(&w, &mac).spotlight.extra_paths, paths(&["/Users/sam/Exports"]), "not known yet: as it was given");
    w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: mac.clone(), report: report(1) })).unwrap();
    let same = w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { add_extra_paths: paths(&["~/Exports"]), ..set(&mac) }));
    assert!(matches!(same.output, Output::Skipped { .. }), "the same folder: {:?}", same.output);
    w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { remove_extra_paths: paths(&["~/Exports"]), ..set(&mac) }));
    assert!(node(&w, &mac).spotlight.extra_paths.is_empty(), "removed by the spelling the Mac reports");
}

/// Refused, in plain words: a path that is none, one too broad, too many,
/// and any machine that is no Mac.
#[test]
fn what_no_mac_should_exclude_is_refused() {
    let mut w = World::new();
    let mac = machine(&mut w, "MacBook Pro", 1, "macOS 27");
    for (bad, why) in [("Code", "Start with"), ("~/a/../..", "No .."), ("~/Documents", "too broad"), ("/", "too broad"), ("/Volumes/Studio", "too broad"), ("", "Enter a folder")] {
        let refused = w.refused(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { add_extra_paths: paths(&[bad]), ..set(&mac) }));
        assert!(refused.to_string().contains(why), "{bad}: {refused}");
    }
    let many: Vec<String> = (0..=MAX_EXTRA_PATHS).map(|n| format!("~/w/{n}")).collect();
    let refused = w.refused(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { add_extra_paths: many.clone(), ..set(&mac) }));
    assert!(refused.to_string().contains("At most 64"), "{refused}");
    let refused = w.refused(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { add_keep_indexed: many, ..set(&mac) }));
    assert!(refused.to_string().contains("At most 64"), "{refused}");
    assert!(node(&w, &mac).spotlight.is_default(), "nothing of a refused one is kept");

    let linux = machine(&mut w, "Build server", 2, "Ubuntu 24.04");
    let silent = machine(&mut w, "Quiet box", 3, "");
    let gone = machine(&mut w, "Old Mac", 4, "macOS 15");
    w.ok(w.member(), Command::NodeRevoke(OnNode { node: gone.clone() }));
    for (id, why) in [(&linux, "only a Mac"), (&silent, "only a Mac"), (&gone, "revoked")] {
        for command in [Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), ..set(id) }), Command::NodeSpotlightRefresh(OnNode { node: id.clone() })] {
            let refused = w.refused(w.member(), command);
            assert!(refused.to_string().contains(why), "{refused}");
        }
    }
}

/// An agent's change is asked of the member, never applied.
#[test]
fn an_agents_change_is_asked_of_the_member() {
    let mut w = World::new();
    let mac = machine(&mut w, "MacBook Pro", 1, "macOS 27");
    let t = w.thread(None, "An agent");
    let asked = w.ok(World::agent(&t), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), ..set(&mac) }));
    assert!(matches!(asked.output, Output::Raised { .. }), "{:?}", asked.output);
    assert!(node(&w, &mac).spotlight.is_default(), "asked, not applied");
    assert!(matches!(w.ok(w.member(), Command::NodeSpotlightRefresh(OnNode { node: mac.clone() })).output, Output::Done));
}

/// The words the member is asked in: the title, before and after.
fn asked(w: &mut World, t: &ThreadId, change: NodeSpotlightConfigure) -> (String, String, String) {
    let Output::Raised { ask } = w.ok(World::agent(t), Command::NodeSpotlightConfigure(change)).output else { panic!("not asked") };
    let PartSpec::Change { before, after, .. } = &ask.parts[0].spec else { panic!("{:?}", ask.parts[0].spec) };
    (ask.title.clone(), before.clone(), after.clone())
}

/// A folder an agent names in full is named to the member, not counted: put
/// on a list, taken off one, or kept. One it did not name is counted.
#[test]
fn a_folder_given_in_full_is_named_in_the_ask() {
    let mut w = World::new();
    let mac = machine(&mut w, "MacBook Pro", 1, "macOS 27");
    w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: mac.clone(), report: report(1) })).unwrap();
    w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), add_extra_paths: paths(&["~/Private", "~/Old"]), ..set(&mac) }));
    let t = w.thread(None, "An agent");
    let (_, before, after) = asked(&mut w, &t, NodeSpotlightConfigure { add_extra_paths: paths(&["/Users/sam/Exports/"]), ..set(&mac) });
    assert_eq!((before.as_str(), after.as_str()), ("On · added: 2", "On · added: ~/Exports, 2 more"));
    let (_, before, after) = asked(&mut w, &t, NodeSpotlightConfigure { remove_extra_paths: paths(&["/Users/sam/Old"]), ..set(&mac) });
    assert_eq!((before.as_str(), after.as_str()), ("On · added: ~/Old, 1 more", "On · added: 1"));
    let (_, before, after) = asked(&mut w, &t, NodeSpotlightConfigure { add_keep_indexed: paths(&["/Users/sam/Code"]), ..set(&mac) });
    assert_eq!((before.as_str(), after.as_str()), ("On · added: 2", "On · added: 2 · kept indexed: ~/Code"));

    // Kept in full from before its home was known: the same folder.
    let early = machine(&mut w, "Mac Studio", 2, "macOS 27");
    w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), add_extra_paths: paths(&["/Users/sam/Exports"]), ..set(&early) }));
    w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: early.clone(), report: report(1) })).unwrap();
    let (_, before, after) = asked(&mut w, &t, NodeSpotlightConfigure { remove_extra_paths: paths(&["~/Exports"]), ..set(&early) });
    assert_eq!((before.as_str(), after.as_str()), ("On · added: ~/Exports", "On"));
}

/// What the member's yes would refuse is refused the agent now, and what
/// would change nothing is skipped: neither is put to the member.
#[test]
fn an_agents_change_that_could_not_apply_is_never_asked() {
    let mut w = World::new();
    let mac = machine(&mut w, "MacBook Pro", 1, "macOS 27");
    let linux = machine(&mut w, "Build server", 2, "Ubuntu 24.04");
    let t = w.thread(None, "An agent");
    for command in [Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), ..set(&linux) }), Command::NodeSpotlightRefresh(OnNode { node: linux.clone() })] {
        let refused = w.refused(World::agent(&t), command);
        assert!(refused.to_string().contains("only a Mac"), "{refused}");
    }
    for (bad, why) in [("~/Documents", "too broad"), ("Code", "Start with")] {
        let refused = w.refused(World::agent(&t), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { add_extra_paths: paths(&[bad]), ..set(&mac) }));
        assert!(refused.to_string().contains(why), "{refused}");
    }
    for same in [NodeSpotlightConfigure { enabled: Some(false), ..set(&mac) }, set(&mac), NodeSpotlightConfigure { reset: true, ..set(&mac) }] {
        match w.ok(World::agent(&t), Command::NodeSpotlightConfigure(same)).output {
            Output::Skipped { reason } => assert_eq!(reason, "it is set that way already"),
            other => panic!("{other:?}"),
        }
    }
}

/// An Agent-Managed server is no machine of the workspace's own, a Mac or
/// not: it is never set, and what it says is not kept.
#[test]
fn an_agent_managed_mac_is_refused() {
    const CLOUD: &str = "hetzner-cloud";
    let mut w = World::new();
    let shop = w.project("Shop");
    let ops = w.thread(Some(&shop), "Ops");
    w.ok(w.member(), Command::IntegrationConnect(IntegrationConnect { integration_id: CLOUD.into(), tier: IntegrationTier::OpenSourceCli, default_node: None, way: None, vault: None, enabled: None, capability_tiers: Vec::new() }));
    w.ok(
        w.member(),
        Command::IntegrationProfileAdd(IntegrationProfileAdd {
            start_unchecked: false,
            integration_id: CLOUD.into(),
            name: "Work".into(),
            slug: None,
            account_label: "ops".into(),
            host: None,
            node: None,
            capability_tier: CapabilityTier::Admin,
            git: None,
            provider: None,
            fields: Default::default(),
        }),
    );
    let digest = format!("sha256:{}", "a1".repeat(32));
    w.ok(
        w.member(),
        Command::AgentNodeAttach(AgentNodeAttach {
            integration_id: CLOUD.into(),
            profile: "work".into(),
            label: "Build Mac".into(),
            purpose: "Build the app".into(),
            external_id: Some("4711".into()),
            transport: AgentManagedTransport::OutboundJoin,
            persistent: false,
            ssh: None,
            host_display: None,
            thread: Some(ops.clone()),
            integration_name: "Hetzner Cloud".into(),
            digest: digest.clone(),
        }),
    );
    let server: NodeId = made(&w.hub(Command::HubNodeJoined(NodeJoined { digest, id: None, name: "build-mac-1".into(), os: "macOS 27".into(), public_key: format!("sha256:{}", "b2".repeat(32)) })).unwrap());
    for actor in [w.member(), World::agent(&ops)] {
        let refused = w.refused(actor, Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), ..set(&server) }));
        assert!(refused.to_string().contains("Agent-Managed"), "{refused}");
    }
    let passed = w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: server.clone(), report: report(1) })).unwrap();
    assert!(matches!(passed.output, Output::Skipped { .. }) && node(&w, &server).spotlight_status.is_none(), "{:?}", passed.output);
}

/// A kept folder that is gone from the Mac has no row there to be taken
/// away by, so it does not count toward the most that are kept.
#[test]
fn a_kept_folder_that_is_gone_does_not_count_toward_the_most() {
    let mut w = World::new();
    let mac = machine(&mut w, "MacBook Pro", 1, "macOS 27");
    let kept: Vec<String> = (0..MAX_KEEP_INDEXED_PATHS).map(|n| format!("~/w/{n:02}")).collect();
    w.ok(w.member(), Command::NodeSpotlightConfigure(NodeSpotlightConfigure { enabled: Some(true), add_keep_indexed: kept.clone(), ..set(&mac) }));
    let more = |path: &str| Command::NodeSpotlightConfigure(NodeSpotlightConfigure { add_keep_indexed: paths(&[path]), ..set(&mac) });
    let entries = |kept: &[String]| kept.iter().map(|path| NodeSpotlightEntry { path: path.clone(), category: SpotlightCategory::Project, state: SpotlightEntryState::KeptIndexed, reason: None }).collect::<Vec<_>>();
    // All there: one more is refused.
    w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: mac.clone(), report: NodeSpotlightReport { entries: entries(&kept), ..report(1) } })).unwrap();
    let refused = w.refused(w.member(), more("~/Code"));
    assert!(refused.to_string().contains("At most 64"), "{refused}");
    // Two of them gone: they make room, and the rest stay.
    w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: mac.clone(), report: NodeSpotlightReport { entries: entries(&kept[2..]), ..report(2) } })).unwrap();
    w.ok(w.member(), more("~/Code"));
    let now = node(&w, &mac).spotlight.keep_indexed_paths;
    assert_eq!((now.len(), &now[..62], now[62].as_str()), (63, &kept[2..], "~/Code"));
}

/// What a Mac says is kept once, and again as only the time moved; the hub
/// alone says it; one that is no Mac says nothing.
#[test]
fn how_a_mac_says_they_stand_is_kept() {
    let mut w = World::new();
    let mac = machine(&mut w, "MacBook Pro", 1, "macOS 27");
    assert!(w.send(w.member(), Command::HubNodeSpotlightReported(NodeSpotlightReported { node: mac.clone(), report: report(1) })).is_err());
    let kept = w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: mac.clone(), report: report(1) })).unwrap();
    let said = events_of(&kept.events, EventKind::NodeSpotlightReported);
    assert_eq!(said.len(), 1);
    assert!(!said[0].detail.to_string().contains("Code"), "an event names no folder");
    let again = w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: mac.clone(), report: report(1) })).unwrap();
    assert!(matches!(again.output, Output::Skipped { .. }), "{:?}", again.output);
    w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: mac.clone(), report: report(2) })).unwrap();
    assert_eq!(node(&w, &mac).spotlight_status.unwrap().checked_at, Some(2), "Check now ends on the time alone");

    let linux = machine(&mut w, "Build server", 2, "Ubuntu 24.04");
    let passed = w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: linux.clone(), report: report(1) })).unwrap();
    assert!(matches!(passed.output, Output::Skipped { .. }) && node(&w, &linux).spotlight_status.is_none());
    // Its system not said yet: kept, as its hello may still be on its way.
    let quiet = machine(&mut w, "New Mac", 3, "");
    w.hub(Command::HubNodeSpotlightReported(NodeSpotlightReported { node: quiet.clone(), report: NodeSpotlightReport::needs_update() })).unwrap();
    assert_eq!(node(&w, &quiet).spotlight_status.unwrap().unavailable_reason.as_deref(), Some(NEEDS_UPDATE));
}

/// A row from before reads as never set.
#[test]
fn a_node_row_from_before_spotlight_reads_as_never_set() {
    let row: Node = serde_json::from_value(serde_json::json!({ "id": "nod_01JD0000000000000000000001", "name": "studio", "public_key": "sha256:00", "rev": 3, "created_rev": 1 })).unwrap();
    assert!(row.spotlight.is_default() && row.spotlight_status.is_none());
}
