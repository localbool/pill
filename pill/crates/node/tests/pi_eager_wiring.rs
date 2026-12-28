//! A Pi thread's own tools (`PI_MCP_EAGER_TOOLS` on its `pill` tool server)
//! as the node's run hook names them (`Shared::before_run`), ranked for the
//! tier the store says the thread is in:
//!
//! - **In a project** (its last turn named one, `drive::remember_project`)
//!   with the Hive's marker in its list: Pi's own order
//!   (`PI_FIRST_REACHED`: `thread_send`, `item_claim`, `item_close`,
//!   `board_post`, `record_rows`...), then the Hive's
//!   (`first_reached(Core::Hive)`), never the hub's meta-tools.
//! - **Outside every project** (its last turn named none): Home's order,
//!   `thread_send`, `record_rows`, `channel_send`, and none of a project's
//!   items, board or wiki.
//! - **A helper** with no turn of its own yet: its parent's project, so the
//!   same order as its.
//!
//! Run with `cargo test -p pill-node --test pi_eager_wiring`.

use std::path::{Path, PathBuf};
use std::sync::Once;
use std::time::Duration;

use pill_node::drive::remember_project;
use pill_node::engine::RunHook;
use pill_node::lazy_tools::PI_DEFER_THRESHOLD;
use pill_node::node::{Config, Shared};
use pill_node::store::{Store, ThreadRow};
use pill_proto::command::{first_reached, Core, HIVE_TIER_MARKER, PI_FIRST_REACHED};
use pill_proto::wire::{AskBefore, Settings, ToolSpec};
use pill_proto::{IdGen, ProjectId, ThreadId};
use serde_json::json;

/// The Hive's tiered list as the hub serves it (`lazy_tools`'s
/// `live_tiered(Core::Hive)`): the two meta-tools, then its core list.
const HIVE_TIERED: &[&str] = &[
    "tool_find", "tool_run", "ask_raise", "board_post", "board_read", "board_reply", "board_task_create", "channel_edit", "channel_react", "channel_send", "channel_unsend", "item_claim", "item_close", "item_file", "item_hold", "item_renew",
    "item_stuck", "job_start", "outcome_propose", "record_rows", "thread_answer_peer", "thread_ask_peer", "thread_create", "thread_send", "wiki_read",
];

/// Tools a thread outside every project never has named to it.
const PROJECT_TOOLS: &[&str] = &["item_", "board_", "wiki_"];

/// Over Pi's per-tool cap (`lazy_tools::PI_EAGER_PER_TOOL_MAX`), as the
/// live `thread_create` is: passed over, so the tiers' next tools lead.
const OVERSIZED: &[&str] = &["thread_create", "item_file"];

fn tiered() -> Vec<ToolSpec> {
    assert_eq!(HIVE_TIER_MARKER.replace('.', "_"), "outcome_propose");
    let tools: Vec<ToolSpec> = HIVE_TIERED
        .iter()
        .map(|name| {
            let pad = if OVERSIZED.contains(name) { 5_000 } else { 120 };
            ToolSpec { name: (*name).into(), description: format!("{name}."), input: json!({"type": "object", "description": "s".repeat(pad)}), ..ToolSpec::default() }
        })
        .collect();
    assert!(tools.len() > PI_DEFER_THRESHOLD, "over the threshold: ranked, not registered whole");
    tools
}

fn config(data: &Path) -> Config {
    Config {
        data: data.to_path_buf(),
        hub: "ws://127.0.0.1:9".into(),
        key: "a-key".into(),
        node: None,
        engine_port: Some(9),
        engine_feed: "http://127.0.0.1:9".into(),
        heartbeat_ms: 15_000,
        key_file: None,
        stop_grace: Duration::from_secs(1),
        run_taken: Duration::from_secs(5),
        join: None,
    }
}

/// A node of its own in a fresh folder, under a `HOME` that is the tests'
/// own (set once, before any node opens).
fn node(name: &str) -> (Shared, PathBuf) {
    static HOME: Once = Once::new();
    let root = std::env::temp_dir().join(format!("pill-node-pi-eager-{name}-{}", uuid::Uuid::new_v4()));
    let (data, work) = (root.join("data"), root.join("work"));
    for dir in [&data, &work] {
        std::fs::create_dir_all(dir).unwrap();
    }
    HOME.call_once(|| {
        let real = std::env::temp_dir().join(format!("pill-node-pi-eager-home-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&real).unwrap();
        // SAFETY: once, before any node of these tests opens; every test
        // waits here first.
        unsafe {
            std::env::set_var("HOME", &real);
            std::env::set_var(pill_node::harness_tools::REAL_HOME, &real);
        }
    });
    let store = Store::open(&data.join("node.sqlite3")).unwrap();
    let shared = Shared::open(config(&data), store, Settings { id: "s".into(), ..Settings::default() }).unwrap();
    (shared, work)
}

fn pi_thread(shared: &Shared, ids: &mut IdGen, chat: &str, work: &Path, parent: Option<ThreadId>) -> ThreadRow {
    let thread: ThreadId = ids.id(1);
    let row = ThreadRow {
        thread,
        chat: chat.into(),
        title: chat.into(),
        harness: "pi".into(),
        model: None,
        folder: work.to_string_lossy().into_owned(),
        parent,
        token: Some("thread-token".into()),
        merge: String::new(),
        quiet_after_ms: None,
        created_at: 1,
        ask_before: AskBefore::default(),
        effort: None,
        run_auth: None,
    };
    shared.store.add_thread(&row).unwrap();
    shared.store.set_tools(&row.thread, &tiered()).unwrap();
    row
}

/// What `before_run` names to Pi's bridge on the thread's `pill` server.
fn eager(shared: &Shared, chat: &str) -> Vec<String> {
    let extras = shared.before_run("pi", Some(chat)).unwrap_or_else(|why| panic!("{chat}: {why}"));
    let server = extras.tool_servers.iter().rev().find(|server| server.name == "pill").unwrap_or_else(|| panic!("{chat}: no pill server"));
    let named = server.env.get("PI_MCP_EAGER_TOOLS").unwrap_or_else(|| panic!("{chat}: no PI_MCP_EAGER_TOOLS: {:?}", server.env.keys().collect::<Vec<_>>()));
    assert_eq!(server.env.get("PI_MCP_EAGER_UNPREFIXED").map(String::as_str), Some("1"));
    named.split(',').filter(|name| !name.is_empty()).map(str::to_owned).collect()
}

/// A Hive's names: led by Pi's own order (`PI_FIRST_REACHED`) as offered
/// here, then the Hive's (`HIVE_FIRST_REACHED`), the ones over Pi's per-tool
/// cap passed over; never a list of names kept here alone.
fn hive_first(names: &[String]) {
    let then = first_reached(Core::Hive).iter().filter(|name| !PI_FIRST_REACHED.contains(*name));
    let offered: Vec<String> = PI_FIRST_REACHED.iter().chain(then).map(|name| name.replace('.', "_")).filter(|name| HIVE_TIERED.contains(&name.as_str()) && !OVERSIZED.contains(&name.as_str())).collect();
    let lead = offered.len().min(names.len());
    assert!(lead > 0, "{names:?}");
    assert_eq!(&names[..lead], &offered[..lead], "{names:?}");
    assert_eq!(&names[..5], ["thread_send", "item_claim", "item_close", "board_post", "record_rows"], "{names:?}");
}

fn no_meta(names: &[String]) {
    for meta in ["tool_find", "tool_run"] {
        assert!(!names.iter().any(|name| name == meta), "{meta}: {names:?}");
    }
}

#[tokio::test]
async fn a_pi_hive_in_its_project_is_given_the_hives_first_tools() {
    let (shared, work) = node("hive");
    let mut ids = IdGen::new();
    let row = pi_thread(&shared, &mut ids, "chat-pi-hive", &work, None);
    let project: ProjectId = ids.id(1);
    remember_project(&shared.store, &row.thread, Some(&project)).unwrap();
    let names = eager(&shared, &row.chat);
    hive_first(&names);
    no_meta(&names);
    // A project's board and wiki are named.
    assert!(names.iter().any(|name| name == "wiki_read") && names.iter().any(|name| name == "board_read"), "{names:?}");
}

#[tokio::test]
async fn a_pi_thread_outside_every_project_is_given_homes_first_tools_and_no_projects() {
    let (shared, work) = node("home");
    let mut ids = IdGen::new();
    let row = pi_thread(&shared, &mut ids, "chat-pi-home", &work, None);
    // In a project first, then its last turn names none: it moved out.
    let project: ProjectId = ids.id(1);
    remember_project(&shared.store, &row.thread, Some(&project)).unwrap();
    remember_project(&shared.store, &row.thread, None).unwrap();
    let names = eager(&shared, &row.chat);
    assert_eq!(&names[..3], ["thread_send", "record_rows", "channel_send"], "{names:?}");
    no_meta(&names);
    for name in &names {
        assert!(!PROJECT_TOOLS.iter().any(|prefix| name.starts_with(prefix)), "{name}: {names:?}");
    }
}

#[tokio::test]
async fn a_pi_helper_with_no_turn_of_its_own_is_in_its_parents_project() {
    let (shared, work) = node("helper");
    let mut ids = IdGen::new();
    let parent = pi_thread(&shared, &mut ids, "chat-pi-parent", &work, None);
    let project: ProjectId = ids.id(1);
    remember_project(&shared.store, &parent.thread, Some(&project)).unwrap();
    let helper = pi_thread(&shared, &mut ids, "chat-pi-helper", &work, Some(parent.thread.clone()));
    assert!(pill_node::drive::project_of(&shared.store, &helper).is_some(), "the parent's project");
    let names = eager(&shared, &helper.chat);
    hive_first(&names);
    no_meta(&names);
    assert!(names.iter().any(|name| name == "wiki_read") && names.iter().any(|name| name == "board_read"), "the Hive's order, not Home's: {names:?}");
}
