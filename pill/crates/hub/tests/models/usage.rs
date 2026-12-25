//! Usage through a real hub: a node's imported history over the wire and
//! acknowledged, and who may change the usage settings.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::client::{FeedFrame, Wanted};
use pill_proto::usage::{UsageChange, UsageFilter, UsageGroup, UsageRange};
use pill_proto::wire::{HubFrame, NodeFrame, UsageFrame};
use pill_proto::{IdGen, Member, MemberId, MemberRole, NodeId, Revision};
use serde_json::json;

/// Fri 27 Nov 2026, 10:00 UTC: the node's fixture is a week before.
const NOW: i64 = 1_795_773_600_000;

/// What the node's importer sends for its fixture transcript
/// (`crates/node/tests/usage.rs` checks it makes exactly this).
const NODE_FRAME: &str = include_str!("../../../node/tests/fixtures/usage_frame.json");

struct Started {
    hub: Hub,
    owner: MemberId,
    member: MemberId,
    _scratch: Scratch,
}

/// A hub with its owner and a second member who is not the owner, written
/// into the record before the hub opens it (no command makes one yet).
async fn started(name: &str) -> Started {
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(NOW));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let member: MemberId = IdGen::new().id(2);
    {
        let row = Member { id: member.clone(), name: "Bea".into(), role: MemberRole::Member, revoked: false, whats_new_seen: None, ui_prefs: None, notification_prefs: None, in_app_read_at: None, rev: Revision(1), created_rev: Revision(1) };
        let db = rusqlite::Connection::open(config.record_path()).unwrap();
        db.execute("INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) VALUES (?1, 1, 1, 0, ?2, 0)", rusqlite::params![member.as_str(), serde_json::to_string(&row).unwrap()]).unwrap();
    }
    let hub = Hub::start(config, clock).await.unwrap();
    Started { hub, owner, member, _scratch: scratch }
}

fn client_as(hub: &Hub, member: &MemberId) -> Client {
    Client::connect(&hub.config.socket, json!({ "kind": "member", "member": member.to_string(), "key": hub.keys.local_key() }))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_nodes_imported_history_is_kept_once_and_acknowledged() {
    let s = started("usage-import").await;
    let mut owner = client_as(&s.hub, &s.owner);
    let node_id: NodeId = IdGen::new().id(3);
    let key = "the-key-this-node-was-given";
    owner.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    let frame: UsageFrame = serde_json::from_str(NODE_FRAME).expect("the node's fixture frame reads");
    assert_eq!(frame.events.len(), 2);

    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", s.hub.node_address()), node_id.as_str(), key).await;
    node.send(&NodeFrame::Usage(frame.clone())).await;
    let ack = node.until("the usage ack", |frame| match frame {
        HubFrame::UsageAck(ack) => Some(ack.clone()),
        _ => None,
    })
    .await;
    assert_eq!((ack.upto, ack.epoch.as_str()), (2, "fixture-epoch"));
    // Sent again (the ack was lost): acknowledged, and kept once.
    node.send(&NodeFrame::Usage(frame)).await;
    let again = node.until("the usage ack again", |frame| match frame {
        HubFrame::UsageAck(ack) => Some(ack.clone()),
        _ => None,
    })
    .await;
    assert_eq!(again.upto, 2);
    assert_eq!(s.hub.usage.import_held(node_id.as_str()), (2, "fixture-epoch".to_owned()));
    let ask = pill_hub::usage::read::Ask { range: UsageRange::D30, tz: Some("UTC".into()), group_by: UsageGroup::Model, filter: UsageFilter::default(), now: NOW, scope: None };
    let view = s.hub.usage.dashboard(&ask).unwrap();
    assert_eq!(view["totals"]["events"], 2);
    assert_eq!(view["totals"]["output"], 12);
    // And the socket reads the same.
    let read = owner.ask(json!({ "do": "usage", "range": "30d", "tz": "UTC" }));
    assert_eq!(read["ok"], true, "{read}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_the_owner_changes_the_usage_settings_and_every_member_reads_them() {
    let s = started("usage-owner").await;
    let mut bea = client_as(&s.hub, &s.member);
    let mut owner = client_as(&s.hub, &s.owner);
    let plan = json!({ "op": "plan", "name": "Max", "provider": "anthropic", "usd_month": 200.0 });

    // The command socket: reads for any member.
    for read in [json!({ "do": "usage", "range": "7d" }), json!({ "do": "usage", "settings": true })] {
        let answer = bea.ask(read.clone());
        assert_eq!(answer["ok"], true, "{read}: {answer}");
    }
    // Changes for the owner alone.
    for change in [json!({ "do": "usage", "change": { "op": "tz", "tz": "UTC" } }), json!({ "do": "usage", "change": plan }), json!({ "do": "usage", "rebuild": true })] {
        let answer = bea.ask(change.clone());
        assert_eq!(answer["ok"], false, "{change}: {answer}");
        assert!(answer.to_string().contains(pill_hub::usage::OWNER_ONLY), "{answer}");
    }
    let made = owner.ask(json!({ "do": "usage", "change": plan }));
    assert_eq!(made["ok"], true, "{made}");
    // Asked again with no id: still one plan.
    let again = owner.ask(json!({ "do": "usage", "change": plan }));
    assert_eq!(again["result"]["plans"].as_array().map(Vec::len), Some(1), "{again}");
    assert_eq!(owner.ask(json!({ "do": "usage", "rebuild": true }))["ok"], true);

    // The sync line: the same.
    let needs = s.hub.needs();
    let change = Some(UsageChange::Tz { tz: "UTC".into() });
    let refused = needs.rows.ask(s.member.clone(), 1, Wanted::UsageSettings { change: change.clone() }).await;
    assert_eq!(refused.unwrap_err(), pill_hub::usage::OWNER_ONLY);
    let read = needs.rows.ask(s.member.clone(), 2, Wanted::UsageSettings { change: None }).await.unwrap();
    assert!(matches!(read, FeedFrame::UsageSettings(_)), "{read:?}");
    let changed = needs.rows.ask(s.owner.clone(), 3, Wanted::UsageSettings { change }).await.unwrap();
    assert!(matches!(changed, FeedFrame::UsageSettings(ref got) if got.settings["tz"] == "UTC"), "{changed:?}");
}

/// The dashboard by thread and outcome, through a real hub: an outcome
/// holds its sub-outcomes' threads, the socket and the sync line read the
/// same, a filter that matches nothing reads nothing (never everything), a
/// link made after a read is seen at the next read though no usage came in,
/// and the reads by the rollups are as they were.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_dashboard_by_thread_and_outcome_follows_the_records_links() {
    use pill_proto::usage::{ImportedUsage, Tokens};
    let s = started("usage-by-outcome").await;
    let mut owner = client_as(&s.hub, &s.owner);
    let project = owner.created("project.create", json!({ "name": "Engineering" }));
    let parent = owner.created("outcome.create", json!({ "project": project, "title": "Ship it" }));
    let part = owner.created("outcome.create", json!({ "project": project, "parent": parent, "title": "The read path" }));
    let linked = owner.created("thread.create", json!({ "project": project, "title": "Linked", "outcomes": [part] }));
    let other = owner.created("thread.create", json!({ "project": project, "title": "Other" }));
    let used = |key: &str, at: i64, thread: Option<&str>, output: u64| ImportedUsage {
        key: key.into(),
        at,
        harness: "claude-code".into(),
        provider: Some("anthropic".into()),
        model: Some("claude-opus-5-5".into()),
        tokens: Tokens { input: 100, output, ..Tokens::default() },
        thread: thread.map(str::to_owned),
        ..ImportedUsage::default()
    };
    let frame = UsageFrame {
        epoch: "by-outcome".into(),
        upto: 4,
        events: vec![
            used("msg:anthropic:o1", NOW - 3 * 3_600_000, Some(&linked), 10),
            used("msg:anthropic:o2", NOW - 2 * 3_600_000, Some(&linked), 20),
            used("msg:anthropic:o3", NOW - 3_600_000, Some(&other), 40),
            used("msg:anthropic:o4", NOW - 1_800_000, None, 80),
        ],
        progress: vec![],
    };
    // Each thread's usage is kept under it where the hub placed it.
    let placed = pill_hub::usage::Placed { role: String::new(), project: project.clone() };
    let places = std::collections::HashMap::from([(linked.clone(), placed.clone()), (other.clone(), placed)]);
    s.hub.usage.import_placed("a-node", &frame, NOW, &places).unwrap();
    let mut read = |group_by: &str, filter: serde_json::Value| {
        let answer = owner.ask(json!({ "do": "usage", "range": "30d", "tz": "UTC", "group_by": group_by, "filter": filter }));
        assert_eq!(answer["ok"], true, "{answer}");
        answer["result"].clone()
    };
    // Unfiltered by the rollups: all four, and no word of threads.
    let all = read("model", json!(null));
    assert_eq!(all["totals"]["events"], 4, "{all}");
    assert!(all["dims"].get("threads").is_none() && all["breakdown"].get("thread").is_none() && all["range"].get("eventsCut").is_none(), "{all}");
    // The parent outcome holds its part's thread.
    let under = read("outcome", json!({ "include": { "outcomes": [parent] } }));
    assert_eq!((under["totals"]["events"].as_u64(), under["totals"]["output"].as_u64()), (Some(2), Some(30)), "{under}");
    assert_eq!(under["dims"]["outcomes"], json!([[1, part]]), "{under}");
    assert_eq!(under["breakdown"]["outcome"][0][0], 1, "{under}");
    assert!(under["series"]["usd"].get("1").is_some(), "{under}");
    assert_eq!(under["range"]["alignment"], "events", "{under}");
    // By thread, all of it: every thread and the usage of none (""), each
    // numbered by its name.
    let by_thread = read("thread", json!(null));
    assert_eq!(by_thread["totals"]["events"], 4, "{by_thread}");
    let mut names = [String::new(), linked.clone(), other.clone()];
    names.sort();
    let want: Vec<serde_json::Value> = names.iter().enumerate().map(|(n, name)| json!([n + 1, name])).collect();
    assert_eq!(by_thread["dims"]["threads"], json!(want), "{by_thread}");
    let thread_sum: u64 = by_thread["breakdown"]["thread"].as_array().unwrap().iter().map(|row| row[1].as_u64().unwrap()).sum();
    let outcome_sum: u64 = by_thread["breakdown"]["outcome"].as_array().unwrap().iter().map(|row| row[1].as_u64().unwrap()).sum();
    assert_eq!((thread_sum, outcome_sum), (4, 4), "every event once in each split: {by_thread}");
    // Include and exclude.
    assert_eq!(read("model", json!({ "include": { "threads": [other] } }))["totals"]["events"], 1);
    assert_eq!(read("model", json!({ "include": { "threads": [other], "outcomes": [parent] } }))["totals"]["events"], 0, "both are kept to");
    assert_eq!(read("model", json!({ "exclude": { "outcomes": [parent] } }))["totals"]["events"], 2, "the other thread and the usage of none");
    assert_eq!(read("model", json!({ "include": { "outcomes": ["out_01M9XHG3RHWWYJYD7ST07SN000"] } }))["totals"]["events"], 0, "an outcome not there matches nothing");
    assert_eq!(read("model", json!({ "include": { "threads": ["not-a-thread"] } }))["totals"]["events"], 0);
    // The sync line reads the same.
    let needs = s.hub.needs();
    let filter: UsageFilter = serde_json::from_value(json!({ "include": { "outcomes": [parent] } })).unwrap();
    let got = needs.rows.ask(s.owner.clone(), 1, Wanted::UsageDashboard { range: UsageRange::D30, tz: Some("UTC".into()), group_by: UsageGroup::Outcome, filter: Box::new(filter.clone()), live: false }).await.unwrap();
    let FeedFrame::UsageDashboard(got) = got else { panic!("{got:?}") };
    assert_eq!(got.view["totals"], under["totals"]);
    // A link made now is read at once, though no usage came in.
    owner.done("thread.link", json!({ "thread": other, "outcome": parent }));
    let mut read = |group_by: &str, filter: serde_json::Value| {
        let answer = owner.ask(json!({ "do": "usage", "range": "30d", "tz": "UTC", "group_by": group_by, "filter": filter }));
        assert_eq!(answer["ok"], true, "{answer}");
        answer["result"].clone()
    };
    let now_under = read("outcome", json!({ "include": { "outcomes": [parent] } }));
    assert_eq!(now_under["totals"]["events"], 3, "{now_under}");
    assert_eq!(now_under["watermark"], under["watermark"]);
    // The part holds only its own thread: one linked to the parent alone is
    // not under it.
    let by_part = read("outcome", json!({ "include": { "outcomes": [part] } }));
    assert_eq!(by_part["totals"]["events"], 2, "{by_part}");
    let alone = read("model", json!({ "include": { "threads": [other, linked] } }));
    let spent = owner.get("read", json!({ "name": "usage.thread", "args": { "threads": [other, linked], "range": "30d", "tz": "UTC" } }));
    assert_eq!((spent["threads"][0]["thread"].as_str(), spent["threads"][0]["events"].as_u64(), spent["threads"][1]["events"].as_u64()), (Some(other.as_str()), Some(1), Some(2)), "{spent}");
    assert_eq!(spent["totals"]["events"], 3, "{spent}");
    assert_eq!(spent["totals"]["usd"], alone["totals"]["usd"], "the same cents as the dashboard");
}

/// A stand-in pill-router: answers every request `200 {"ok":true}`, noting
/// each request's path and JSON body.
async fn router_stand_in() -> (String, Arc<std::sync::Mutex<Vec<(String, serde_json::Value)>>>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let took = Arc::new(std::sync::Mutex::new(Vec::new()));
    let noted = took.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let noted = noted.clone();
            tokio::spawn(async move {
                let mut read = Vec::new();
                let mut chunk = [0u8; 4096];
                let head_end = loop {
                    let Ok(n) = stream.read(&mut chunk).await else { return };
                    if n == 0 {
                        return;
                    }
                    read.extend_from_slice(&chunk[..n]);
                    if let Some(at) = read.windows(4).position(|w| w == b"\r\n\r\n") {
                        break at + 4;
                    }
                };
                let head = String::from_utf8_lossy(&read[..head_end]).to_string();
                let length: usize = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap_or(0))).unwrap_or(0);
                while read.len() < head_end + length {
                    let Ok(n) = stream.read(&mut chunk).await else { return };
                    if n == 0 {
                        break;
                    }
                    read.extend_from_slice(&chunk[..n]);
                }
                let path = head.split_whitespace().nth(1).unwrap_or_default().to_owned();
                noted.lock().unwrap().push((path, serde_json::from_slice(&read[head_end..]).unwrap_or(serde_json::Value::Null)));
                let body = r#"{"ok":true}"#;
                let reply = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                let _ = stream.write_all(reply.as_bytes()).await;
                let _ = stream.shutdown().await;
            });
        }
    });
    (url, took)
}

/// A node's batch of its own runs' usage on a lease of pill-router's,
/// taken by the hub, is told to pill-router (where it takes usage reports)
/// as the lease that served it: `outcome: "usage"`, the lease's token and
/// the router's model it was leased for, never the transcript's; the batch
/// sent again tells nothing more.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_nodes_leased_usage_is_told_to_pill_router_as_the_lease_that_served_it() {
    use pill_hub::grant_broker::Lease;
    use pill_hub::grants::TurnOf;
    use pill_proto::usage::{ImportedUsage, Tokens};
    let s = started("usage-leased-told").await;
    let mut owner = client_as(&s.hub, &s.owner);
    let node_id: NodeId = IdGen::new().id(3);
    let key = "the-key-this-node-was-given";
    owner.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    let (router, took) = router_stand_in().await;
    let grants = s.hub.nodes.grants().expect("the hub's grants");
    let status = pill_proto::PillRouterStatus { ok: true, antigravity_broker: true, capabilities_endpoint: true, grant_feedback_usage: 1, ..Default::default() };
    grants.reconfigure_pill_router(Some(&pill_proto::PillRouter { url: router.clone(), enabled: true, has_key: false, status: Some(status), models: Default::default() }), None);
    // The node's lease, as a turn on pill-router is handed it.
    let mut routing = pill_proto::Routing::default();
    routing.harnesses.insert("antigravity".into(), pill_proto::HarnessAuth { mode: pill_proto::AuthMode::PillRouter, provider: None });
    let turn = TurnOf { thread: Some("thr_01JD0000000000000000000001"), message: Some("m1"), turn: Some("t1"), model: Some("gemini-4-neon-high"), keeps_grant: false };
    let request = grants.lease_needed(&node_id, "antigravity", &routing, &[], &turn, NOW).expect("a lease is needed");
    let lease = Lease { account_id: "ag-1".into(), account_label: None, plan_tier: None, access_token: "ya29.e2e-lease".into(), token_type: Some("Bearer".into()), expires_at: None, expires_at_ms: Some(NOW + 3_600_000), token_uri: None, scopes: None, project_id: None };
    grants.lease_taken(&node_id, &request, Ok(lease), NOW).unwrap();

    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", s.hub.node_address()), node_id.as_str(), key).await;
    let used = |key: &str, at: i64, output: u64| ImportedUsage { key: key.into(), at, harness: "antigravity".into(), model: Some("gemini-4-neon".into()), session: Some("ag-session".into()), tokens: Tokens { input: 100, output, reasoning: 2, cache_read: 7, ..Tokens::default() }, account: Some("pill-router:ag-1".into()), ..ImportedUsage::default() };
    let frame = UsageFrame { epoch: "e2e-epoch".into(), upto: 2, events: vec![used("msg:google:e2e-1", NOW - 60_000, 10), used("msg:google:e2e-2", NOW - 30_000, 20)], progress: vec![] };
    node.send(&NodeFrame::Usage(frame.clone())).await;
    node.until("the usage ack", |frame| matches!(frame, HubFrame::UsageAck(_)).then_some(())).await;
    let feedback = || took.lock().unwrap().iter().filter(|(path, _)| path == "/v1/grants/antigravity/feedback").map(|(_, body)| body.clone()).collect::<Vec<_>>();
    let until = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    while feedback().is_empty() && tokio::time::Instant::now() < until {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let told = feedback();
    assert_eq!(told.len(), 1, "{told:?}");
    let body = &told[0];
    assert_eq!(body["outcome"], "usage");
    assert_eq!(body["account_id"], "ag-1");
    assert_eq!(body["access_token"], "ya29.e2e-lease");
    assert_eq!(body["model"], "gemini-4-neon-high", "the router's model of the lease, never the transcript's");
    assert_eq!(body["node"], node_id.as_str());
    assert_eq!(body["usage"], json!({ "input": 200, "output": 30, "cache_read": 14, "cache_write": 0, "reasoning": 4, "requests": 2 }));
    assert_eq!((body["interval_start"].as_i64(), body["interval_end"].as_i64()), (Some(NOW - 60_000), Some(NOW - 30_000)));
    assert_eq!(body["report_id"].as_str().map(str::len), Some(64));
    // The batch sent again (its ack lost): nothing more told.
    node.send(&NodeFrame::Usage(frame)).await;
    node.until("the usage ack again", |frame| matches!(frame, HubFrame::UsageAck(_)).then_some(())).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(feedback().len(), 1);
}

/// `#14206 R1`, end to end: a node's usage for a thread whose parent row is
/// not in the record at all (`Reaching::unknown_wall`) is kept under
/// `UNKNOWN_WALL_KEY` (`nodes::usage_places`, `ingest::placed_key`), never
/// under its open project or the workspace's own usage outside projects; an
/// open thread of the same project is kept under the project as before.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_nodes_usage_of_a_thread_behind_an_unknown_wall_is_kept_apart() {
    use pill_hub::usage::ingest::UNKNOWN_WALL_KEY;
    use pill_proto::usage::{ImportedUsage, Tokens, UsageSets};
    let s = started("usage-unknown-wall").await;
    let mut owner = client_as(&s.hub, &s.owner);
    let node_id: NodeId = IdGen::new().id(3);
    let key = "the-key-this-node-was-given";
    owner.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    let launch = owner.created("project.create", json!({ "name": "Spring launch" }));
    let doomed = owner.created("thread.create", json!({ "project": launch, "title": "Doomed" }));
    let lost = owner.created("thread.create", json!({ "project": launch, "title": "Lost", "parent": { "thread": doomed, "as": "helper" } }));
    let open = owner.created("thread.create", json!({ "project": launch, "title": "Print run" }));
    // Both on the node, and the parent taken out of the record altogether.
    {
        let raw = rusqlite::Connection::open(s.hub.config.record_path()).unwrap();
        raw.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
        for thread in [&lost, &open] {
            let changed = raw.execute("UPDATE r_thread SET body = json_set(body, '$.node', ?1) WHERE id = ?2", [node_id.as_str(), thread.as_str()]).unwrap();
            assert_eq!(changed, 1, "{thread} placed on the node");
        }
        assert_eq!(raw.execute("DELETE FROM r_thread WHERE id = ?1", [doomed.as_str()]).unwrap(), 1, "{doomed} taken away");
    }

    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", s.hub.node_address()), node_id.as_str(), key).await;
    let used = |key: &str, thread: &str, at: i64| ImportedUsage { key: key.into(), at, harness: "claude".into(), model: Some("claude-opus-5-5".into()), thread: Some(thread.into()), tokens: Tokens { input: 10, output: 5, ..Tokens::default() }, ..ImportedUsage::default() };
    let frame = UsageFrame { epoch: "wall-epoch".into(), upto: 2, events: vec![used("msg:anthropic:lost", &lost, NOW - 60_000), used("msg:anthropic:open", &open, NOW - 30_000)], progress: vec![] };
    node.send(&NodeFrame::Usage(frame)).await;
    node.until("the usage ack", |frame| matches!(frame, HubFrame::UsageAck(_)).then_some(())).await;

    let count = |projects: Vec<String>| {
        let filter = UsageFilter { include: UsageSets { projects, ..UsageSets::default() }, ..UsageFilter::default() };
        let ask = pill_hub::usage::read::Ask { range: UsageRange::D30, tz: Some("UTC".into()), group_by: UsageGroup::Model, filter, now: NOW, scope: None };
        s.hub.usage.dashboard(&ask).unwrap()["totals"]["events"].clone()
    };
    assert_eq!(count(vec![UNKNOWN_WALL_KEY.to_owned()]), json!(1), "the lost thread's usage is kept apart");
    assert_eq!(count(vec![launch.clone()]), json!(1), "only the open thread's usage is its project's");
    assert_eq!(count(vec![String::new()]), json!(0), "none is the workspace's own outside projects");
    assert_eq!(count(Vec::new()), json!(2), "the owner reads both");
}
