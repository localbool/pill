//! Pictures through the hub: a member uploads a picture with
//! `picture.upload`, the hub keeps its bytes and gives the record only where
//! they are, a project's icon names it by where, and a client reads it back
//! over sync. Pictures only, at most 1 MiB.
//!
//! Run with `cargo test -p pill-hub --test files pictures::`.

use crate::common;

use std::sync::Arc;

use common::*;
use pill_hub::pictures::{base64_encode, Pictures};
use pill_hub::tools::{allowed, caller_in, AssistantCaller};
use pill_hub::{Config, Hub, ManualClock, ToolSurface, ToolSurfaces};
use pill_proto::client::{ClientFrame, GetRequest, Wanted};
use pill_proto::wire::{HubFrame, NodeFrame, StartTurn, ToolCallFrame, ToolResult, TurnOutcome};
use pill_proto::{Icon, IdGen, NodeId, Project, ProjectId, ThreadId, PICTURE_MOST};
use serde_json::{json, Value};

/// The smallest PNG there is: one transparent pixel.
const PIXEL: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89,
];

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_picture_is_kept_by_the_hub_named_by_an_icon_and_read_over_sync() {
    let scratch = Scratch::new("pictures");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(now_ms()));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(
        &config.record_path(),
        "A workspace",
        "Its owner",
        clock.as_ref(),
    )
    .unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let needs = hub.needs();
    let mut client = Client::connect(
        &hub.config.socket,
        json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }),
    );
    let project = client.created(
        "project.create",
        json!({ "name": "CI capacity", "icon": { "kind": "glyph", "glyph": "server" } }),
    );
    let project = ProjectId::parse(&project).unwrap();

    let kept = client.done("picture.upload", json!({ "data": base64_encode(PIXEL) }));
    let at = kept["output"]["at"]
        .as_str()
        .unwrap_or_else(|| panic!("where it is kept: {kept}"))
        .to_owned();
    assert_eq!(at, Pictures::at_of(PIXEL));
    // The record holds where it is, not the picture.
    let log = std::fs::read(hub.config.record_path()).unwrap();
    assert!(
        !String::from_utf8_lossy(&log).contains(&base64_encode(PIXEL)),
        "the picture never reaches the record's file"
    );
    // The same picture again is kept once, where it was.
    let again = client.done("picture.upload", json!({ "data": base64_encode(PIXEL) }));
    assert_eq!(again["output"]["at"], at.as_str());

    client.done(
        "project.set_icon",
        json!({ "project": project, "icon": { "kind": "picture", "at": at } }),
    );
    let row: Project = hub
        .record
        .read({
            let id = project.clone();
            move |store| store.find::<Project>(id.as_str())
        })
        .await
        .unwrap()
        .unwrap();
    assert_eq!(row.icon, Some(Icon::Picture { at: at.clone() }));
    let read = needs
        .rows
        .picture(at.clone())
        .await
        .unwrap()
        .expect("the picture");
    assert_eq!(
        (read.media_type.as_str(), read.data.as_str()),
        ("image/png", base64_encode(PIXEL).as_str())
    );
    assert!(needs
        .rows
        .picture(Pictures::at_of(b"never sent"))
        .await
        .unwrap()
        .is_none());

    // Not a picture, whatever it is called; too large; not base64; or
    // nothing sent: refused, and nothing kept.
    let mut large = PIXEL.to_vec();
    large.resize(PICTURE_MOST as usize + 1, 0);
    for args in [
        json!({ "data": base64_encode(b"<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"), "media_type": "image/png" }),
        json!({ "data": base64_encode(b"<html><script>alert(1)</script></html>") }),
        json!({ "data": base64_encode(&large) }),
        json!({ "data": "not base64!" }),
        json!({ "at": at, "media_type": "image/png", "size": PIXEL.len() }),
    ] {
        assert!(
            client.cmd("picture.upload", args.clone()).is_err(),
            "{args}"
        );
    }
    assert_eq!(
        std::fs::read_dir(hub.config.data.join("pictures"))
            .unwrap()
            .count(),
        1,
        "only the one picture is kept"
    );

    // An icon names only a picture this hub keeps, and only a glyph every
    // client draws.
    assert!(client.cmd("project.set_icon", json!({ "project": project, "icon": { "kind": "picture", "at": Pictures::at_of(b"never sent") } })).is_err());
    assert!(client
        .cmd(
            "project.set_icon",
            json!({ "project": project, "icon": { "kind": "glyph", "glyph": "rocket" } })
        )
        .is_err());
    assert!(client.cmd("project.create", json!({ "name": "Other", "icon": { "kind": "picture", "at": "https://example.com/logo.png" } })).is_err());

    // How a client asks for it.
    let frame: ClientFrame =
        serde_json::from_value(json!({ "t": "get", "req": 7, "what": "picture", "at": at }))
            .unwrap();
    assert_eq!(
        frame,
        ClientFrame::Get(GetRequest {
            req: 7,
            what: Wanted::Picture { at: at.clone() }
        })
    );
}

/// A tool called by a thread through its node, and what the hub answered.
async fn call(node: &mut StandIn, n: &str, thread: &ThreadId, tool: &str, arguments: Value) -> ToolResult {
    node.send(&NodeFrame::ToolCall(ToolCallFrame { call: n.into(), thread: thread.clone(), tool: tool.into(), arguments, at: now_ms() })).await;
    node.until("the tool's result", |frame| match frame {
        HubFrame::ToolResult(result) if result.call == n => Some(result.clone()),
        _ => None,
    })
    .await
}

/// Sends a thread a message and takes the turn it starts, running.
async fn running(client: &mut Client, node: &mut StandIn, thread: &ThreadId, seq: u64) -> StartTurn {
    client.done("thread.send", json!({ "thread": thread, "text": "Set the project up" }));
    let turn = node
        .until("its turn", |frame| match frame {
            HubFrame::StartTurn(turn) if &turn.thread == thread => Some(turn.clone()),
            _ => None,
        })
        .await;
    node.applied(&turn.id).await;
    node.send(&NodeFrame::Entry(mark_piece(thread, seq, started()))).await;
    node.until("the start, acknowledged", |frame| acked(frame, thread, seq)).await;
    turn
}

/// A project's Hive is offered `picture_upload` and `project_set_icon`: it
/// uploads its project's icon and sets it at once, nothing asked. Another
/// project's icon it only proposes: the member is asked, naming that
/// project, and the icon is unchanged until he says yes. A worker of the
/// project is not offered the upload, and its call is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_projects_hive_uploads_and_sets_its_own_icon_at_once() {
    let scratch = Scratch::new("pictures-hive");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(now_ms()));
    let mut config = Config::at(&data);
    // Written for the full tool surface (every tool listed, the untiered opening).
    config.tool_surface = ToolSurfaces::all(ToolSurface::Full);
    config.tick_ms = 50;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let node_id: NodeId = IdGen::new().id(1);
    let key = "the-key-this-node-was-given";
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    client.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
    client.harness("a-harness");
    let (launch, _) = client.project_with("Spring launch", json!({ "harness": "a-harness" }));
    let design = client.created("project.create", json!({ "name": "Design" }));
    let worker_role = client.created("role.create", json!({ "scope": { "kind": "project", "project": launch }, "name": "Worker", "harness": "a-harness" }));
    // A thread the member starts in the project is its Hive.
    let hive = thread_id(&client.created("thread.create", json!({ "title": "Spring launch's Hive", "project": launch })));
    let (mut node, _) = StandIn::welcomed(&format!("ws://{}", hub.node_address()), node_id.as_str(), key).await;
    let id = hive.clone();
    let caller = hub.record.read(move |store| caller_in(store, &id)).await.unwrap();
    assert_eq!(caller, AssistantCaller::Hive);
    let (_, offered) = hub.tools.list_for(&hive).await;
    for wanted in ["picture_upload", "project_set_icon"] {
        assert!(offered.iter().any(|tool| tool.name == wanted), "the Hive is not offered {wanted}");
    }
    running(&mut client, &mut node, &hive, 1).await;

    // Uploaded and kept at once: where, never an ask.
    let uploaded = call(&mut node, "u1", &hive, "picture_upload", json!({ "data": base64_encode(PIXEL) })).await;
    assert_eq!(uploaded.error, None, "{uploaded:?}");
    let kept: Value = serde_json::from_str(&uploaded.content).unwrap();
    assert_eq!(kept["output"]["kind"], "picture", "{kept}");
    let at = kept["output"]["at"].as_str().unwrap().to_owned();
    assert_eq!(at, Pictures::at_of(PIXEL));
    assert!(Pictures::new(data.join("pictures")).get(&at).is_some(), "the hub keeps the picture");
    let asks = hub.record.read(|store| store.all::<pill_proto::Ask>()).await.unwrap();
    assert!(asks.is_empty(), "the upload was asked: {asks:?}");
    // Its own project's icon, set at once.
    let set = call(&mut node, "i1", &hive, "project_set_icon", json!({ "project": launch, "icon": { "kind": "picture", "at": at } })).await;
    assert_eq!(set.error, None, "{set:?}");
    let project = launch.clone();
    let icon = hub.record.read(move |store| store.find::<Project>(&project)).await.unwrap().unwrap().icon;
    assert_eq!(icon, Some(Icon::Picture { at: at.clone() }));
    // Another open project's: on the member's own word this turn took, set
    // at once as him too (direct-instruction authority), never asked.
    let theirs = call(&mut node, "i2", &hive, "project_set_icon", json!({ "project": design, "icon": { "kind": "picture", "at": at } })).await;
    assert_eq!(theirs.error, None, "{theirs:?}");
    let done: Value = serde_json::from_str(&theirs.content).unwrap();
    assert_ne!(done["output"]["kind"], "raised", "{done}");
    let asks = hub.record.read(|store| store.all::<pill_proto::Ask>()).await.unwrap();
    assert!(asks.is_empty(), "{asks:?}");
    let project = design.clone();
    assert_eq!(hub.record.read(move |store| store.find::<Project>(&project)).await.unwrap().unwrap().icon, Some(Icon::Picture { at: at.clone() }));

    // A worker of the project: not offered the upload, and refused it.
    let made = call(&mut node, "w1", &hive, "thread_create", json!({ "project": launch, "role": worker_role, "title": "Draw the banner" })).await;
    assert_eq!(made.error, None, "{made:?}");
    let made: Value = serde_json::from_str(&made.content).unwrap();
    let worker = thread_id(made["output"]["row"]["id"].as_str().unwrap_or_else(|| panic!("no thread: {made}")));
    node.send(&NodeFrame::Entry(mark_piece(&hive, 2, ended(TurnOutcome::Completed)))).await;
    node.until("the end, acknowledged", |frame| acked(frame, &hive, 2)).await;
    let id = worker.clone();
    let caller = hub.record.read(move |store| caller_in(store, &id)).await.unwrap();
    assert!(matches!(caller, AssistantCaller::Worker { .. }), "{caller:?}");
    assert!(!allowed("picture_upload", &caller));
    let (_, offered) = hub.tools.list_for(&worker).await;
    assert!(!offered.iter().any(|tool| tool.name == "picture_upload"), "a worker is offered the upload");
    running(&mut client, &mut node, &worker, 1).await;
    let refused = call(&mut node, "u2", &worker, "picture_upload", json!({ "data": base64_encode(b"GIF89a another picture") })).await;
    assert_eq!(refused.error.as_deref(), Some("`picture_upload` is a Hive-only tool: finish your task and say in your report if the Hive should run it"), "{refused:?}");
    assert!(Pictures::new(data.join("pictures")).get(&Pictures::at_of(b"GIF89a another picture")).is_none());
    hub.stop().await;
}

/// The assistant's picture names only a picture this hub keeps, as an
/// icon does: refused before it is uploaded, set once it is, and taken
/// off. It is told where the workspace's row is read.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_assistants_picture_names_a_picture_the_hub_keeps() {
    let scratch = Scratch::new("pictures-assistant");
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(now_ms()));
    let config = Config::at(&data);
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
    let hub = Hub::start(config, clock.clone()).await.unwrap();
    let mut client = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
    let picture = || async { hub.record.read(|store| store.find::<pill_proto::Workspace>(pill_proto::WORKSPACE_KEY)).await.unwrap().unwrap().assistant_picture };

    let at = Pictures::at_of(PIXEL);
    let refused = client.cmd("workspace.set_assistant_picture", json!({ "picture": at })).unwrap_err();
    assert!(refused.to_string().contains("no picture is kept there"), "{refused}");
    assert!(client.cmd("workspace.set_assistant_picture", json!({ "picture": "https://example.com/me.png" })).is_err());
    assert_eq!(picture().await, None);

    let kept = client.done("picture.upload", json!({ "data": base64_encode(PIXEL) }));
    assert_eq!(kept["output"]["at"], at.as_str());
    client.done("workspace.set_assistant_picture", json!({ "picture": at }));
    assert_eq!(picture().await.as_deref(), Some(at.as_str()));
    client.done("workspace.set_assistant_picture", json!({}));
    assert_eq!(picture().await, None);
    hub.stop().await;
}

/// Whoever may name the assistant may give it a picture, and upload one
/// for it: the same callers, as the tool parity asks.
#[test]
fn whoever_names_the_assistant_may_give_it_a_picture() {
    let contact = |run_tools: bool| {
        let caps = pill_proto::assistant::Capabilities { run_tools, auto_reply: true, ..Default::default() };
        AssistantCaller::Contact(pill_hub::tools::ContactCaller { caps, ..Default::default() })
    };
    for caller in [AssistantCaller::Owner, AssistantCaller::Work, AssistantCaller::Hive, AssistantCaller::Worker { drafts_outward: false }, AssistantCaller::Worker { drafts_outward: true }, contact(false), contact(true)] {
        let names = allowed("workspace_name_assistant", &caller);
        assert_eq!(allowed("workspace_set_assistant_picture", &caller), names, "{caller:?}");
        if names {
            assert!(allowed("picture_upload", &caller), "{caller:?} may set the picture but not upload one");
        }
    }
    assert!(allowed("workspace_set_assistant_picture", &AssistantCaller::Owner));
}
