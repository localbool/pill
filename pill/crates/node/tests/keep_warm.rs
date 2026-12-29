//! The hub's keep-warm tier reaches the engine through the node's own
//! handling of its orders (`drive::apply`): each `StartTurn` sets the
//! thread's chat to the turn's tier (`Primary`, `Pinned`, `Off`) and idle
//! priority (`Low`, `Normal`), and the thread's end (and so its archive,
//! which ends it first) takes both out.
//!
//! In-process, a node of its own over the engine's stand-in harness, so the
//! engine's tier can be read back. A process of its own: it sets `HOME`.

mod common;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::free_port;
use pill_node::engine::{Engine, Options};
use pill_node::node::{Config, Node, Shared};
use pill_node::sessions::Sessions;
use pill_node::store::Store;
use pill_proto::transcript::MessageFrom;
use pill_proto::wire::{
    AskBefore, CreateThread, HubFrame, IdlePriority, KeepWarm, Settings, StartTurn, ThreadOrder, TurnMessage,
};
use pill_proto::{IdGen, MemberId, ThreadId};
use zeron_engine::{IdlePriority as EngineRank, KeepWarm as EngineTier};

/// The engine's stand-in harness: it calls nothing outside.
const STAND_IN: &str = "mock";

fn config(data: &Path, engine_port: u16) -> Config {
    Config {
        data: data.to_path_buf(),
        hub: "ws://127.0.0.1:9".into(),
        key: "a-key".into(),
        node: None,
        engine_port: Some(engine_port),
        engine_feed: "http://127.0.0.1:9".into(),
        heartbeat_ms: 15_000,
        key_file: None,
        stop_grace: Duration::from_secs(1),
        run_taken: Duration::from_secs(5),
        join: None,
    }
}

/// Apply an order as the hub's, and say whether the node did it.
async fn apply(node: &Arc<Node>, frame: HubFrame, id: &str) {
    let raw = serde_json::to_string(&frame).unwrap();
    pill_node::drive::apply(node, frame, raw).await;
    let done = node.store().done(id).unwrap();
    assert!(matches!(done, Some((true, _))), "the order {id} was not done: {done:?}");
}

fn turn(
    thread: &ThreadId,
    n: u32,
    member: &MemberId,
    keep_warm: KeepWarm,
    idle_priority: IdlePriority,
) -> (String, HubFrame) {
    let id = format!("turn-{n}");
    let frame = HubFrame::StartTurn(StartTurn {
        id: id.clone(),
        thread: thread.clone(),
        message: TurnMessage { id: format!("message-{n}"), from: MessageFrom::Member { member: member.clone() }, text: format!("turn {n}"), attachments: Vec::new(), mentions: Vec::new(), context: None, attachment_notes: None, files: Vec::new(), staged: Vec::new(), via: None, in_app: false, via_from: None, sender_name: None, attached: None, silent: false },
        opening: None,
        turn_rules: Vec::new(),
        harness: None,
        model: None,
        token: "a-token-for-the-test".into(),
        quiet_after_ms: None,
        isolated: None,
        fork: None,
        auth: None,
        api_models: Vec::new(),
        effort: None,
        model_options: serde_json::Map::new(),
        ask_before: None,
        reads_only: None,
        project: None,
        keep_warm,
        idle_priority,
        skills: Vec::new(),
        mcp_servers: Vec::new(),
        host_access: false,
        slot_id: None, generation: None, handoff: None,
        fresh_session: false,
        rotation_brief: None,
        rotation_kind: None,
        folder_threads: None,
        compact: None,
    });
    (id, frame)
}

#[tokio::test(flavor = "multi_thread")]
async fn each_turn_sets_its_threads_tier_and_the_threads_end_clears_it() {
    let root = std::env::temp_dir().join(format!("pill-node-keep-warm-{}", uuid::Uuid::new_v4()));
    let (data, home) = (root.join("data"), root.join("home"));
    for dir in [&data, &home] {
        std::fs::create_dir_all(dir).unwrap();
    }
    // SAFETY: this test binary runs this one test, before anything reads them.
    unsafe {
        std::env::set_var("HOME", &home);
        std::env::set_var(pill_node::harness_tools::REAL_HOME, &home);
    }

    let store = Store::open(&data.join("node.sqlite3")).unwrap();
    let port = free_port();
    let shared = Arc::new(Shared::open(config(&data, port), store, Settings::default()).unwrap());
    let options = Options { data_dir: data.join("engine"), port: Some(port), feed: "http://127.0.0.1:9".into(), forget: Vec::new() };
    let engine = Engine::start(options, shared.clone(), shared.clone()).await.unwrap();
    let past = Sessions::open(&data).unwrap();
    let node = Arc::new(Node::new(shared, engine, past));

    let mut ids = IdGen::new();
    let thread: ThreadId = ids.id(1);
    let member: MemberId = ids.id(2);
    apply(
        &node,
        HubFrame::CreateThread(CreateThread {
            id: "create".into(),
            thread: thread.clone(),
            title: "The owner's assistant".into(),
            harness: STAND_IN.into(),
            model: None,
            folder: None,
            ask_before: AskBefore::Nothing,
            worktree: false,
            reads_only: false,
            moved: false,
            base: 0,
            folder_threads: Vec::new(),
        }),
        "create",
    )
    .await;
    let chat = node.store().thread(&thread).unwrap().expect("the thread's row").chat;
    assert_eq!(node.engine.keeps_warm(&chat), EngineTier::Off, "a new thread is not pinned");
    assert_eq!(node.engine.idle_priority(&chat), EngineRank::Normal, "a new thread is normal");

    // Each turn says its tier and rank, and the engine holds them.
    for (n, (tier, held, rank, ranked)) in [
        (KeepWarm::Primary, EngineTier::Primary, IdlePriority::Normal, EngineRank::Normal),
        (KeepWarm::Pinned, EngineTier::Pinned, IdlePriority::Normal, EngineRank::Normal),
        (KeepWarm::Off, EngineTier::Off, IdlePriority::Low, EngineRank::Low),
        (KeepWarm::Off, EngineTier::Off, IdlePriority::Normal, EngineRank::Normal),
        (KeepWarm::Primary, EngineTier::Primary, IdlePriority::Low, EngineRank::Low),
    ]
    .into_iter()
    .enumerate()
    {
        let (id, frame) = turn(&thread, n as u32, &member, tier, rank);
        apply(&node, frame, &id).await;
        assert_eq!(node.engine.keeps_warm(&chat), held, "turn {n} said {tier:?}");
        assert_eq!(node.engine.idle_priority(&chat), ranked, "turn {n} said {rank:?}");
    }

    // The thread's end (an archive ends it first) takes it out.
    apply(&node, HubFrame::EndThread(ThreadOrder { id: "end".into(), thread: thread.clone() }), "end").await;
    assert_eq!(node.engine.keeps_warm(&chat), EngineTier::Off, "an ended thread is not kept warm");
    assert_eq!(node.engine.idle_priority(&chat), EngineRank::Normal, "nor ranked low");

    node.engine.shutdown().await;
    let _ = std::fs::remove_dir_all(&root);
}
