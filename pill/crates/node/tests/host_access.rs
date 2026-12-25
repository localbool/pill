//! A thread's run is granted the whole host
//! (`zeron_harness::acp::ANTIGRAVITY_HOST_ACCESS_ENV`) only by the node, and
//! only for an Antigravity thread whose last turn granted it
//! (`StartTurn::host_access`) and whose role writes. Never a thread the hub
//! never granted, one that only reads, another harness's thread, or a system
//! job's run.

use std::path::{Path, PathBuf};
use std::time::Duration;

use pill_node::engine::RunHook;
use pill_node::node::{Config, Ephemeral, Shared};
use pill_node::store::{Store, ThreadRow};
use pill_proto::wire::{AskBefore, HarnessSettings, Settings};
use pill_proto::{IdGen, ThreadId};
use zeron_harness::acp::ANTIGRAVITY_HOST_ACCESS_ENV;

const TOKEN: &str = "pill-thread-token-host";

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn shipped(name: &str) -> HarnessSettings {
    let text = std::fs::read_to_string(manifest().join(format!("../../harnesses/{name}.json"))).unwrap();
    serde_json::from_str(&text).unwrap()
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

fn thread(ids: &mut IdGen, harness: &str, name: &str, folder: &Path) -> ThreadRow {
    let thread: ThreadId = ids.id(1);
    ThreadRow {
        thread,
        chat: format!("chat-{name}"),
        title: name.into(),
        harness: harness.into(),
        // The shipped settings fill `{model}`: each thread names one.
        model: Some("a-model".into()),
        folder: folder.to_string_lossy().into_owned(),
        parent: None,
        token: Some(TOKEN.into()),
        merge: String::new(),
        quiet_after_ms: None,
        created_at: 1,
        ask_before: AskBefore::default(),
        effort: None,
        run_auth: None,
    }
}

#[test]
fn only_a_granted_writing_antigravity_thread_reaches_the_host() {
    let root = std::env::temp_dir().join(format!("pill-node-host-access-{}", uuid::Uuid::new_v4()));
    let (data, real, work) = (root.join("data"), root.join("real"), root.join("work"));
    for dir in [&data, &real, &work] {
        std::fs::create_dir_all(dir).unwrap();
    }
    // The person's home is the test's own: nothing here reads the box's.
    // SAFETY: this test binary runs this one test.
    unsafe {
        std::env::set_var("HOME", &real);
        std::env::set_var(pill_node::harness_tools::REAL_HOME, &real);
    }
    let store = Store::open(&data.join("node.sqlite3")).unwrap();
    let shared = Shared::open(config(&data), store, Settings::default()).unwrap();
    let order = Settings {
        id: "host".into(),
        address: Some("http://127.0.0.1:9".into()),
        harnesses: vec![shipped("antigravity"), shipped("claude-code")],
        ..Settings::default()
    };
    pill_node::drive::keep_settings_in(&shared, order).unwrap();

    let mut ids = IdGen::new();
    let granted = thread(&mut ids, "antigravity", "granted", &work);
    let ungranted = thread(&mut ids, "antigravity", "ungranted", &work);
    let reader = thread(&mut ids, "antigravity", "reader", &work);
    let claude = thread(&mut ids, "claude-code", "claude", &work);
    for row in [&granted, &ungranted, &reader, &claude] {
        shared.store.add_thread(row).unwrap();
    }
    shared.store.set_reads_only(&reader.thread, true).unwrap();

    // Nothing held is nothing granted: granting is a change, saying it
    // again is not, and taking it back is.
    assert!(!shared.host_access(granted.thread.as_str()));
    assert!(shared.set_host_access(granted.thread.as_str(), true));
    assert!(!shared.set_host_access(granted.thread.as_str(), true));
    assert!(!shared.set_host_access(ungranted.thread.as_str(), false), "none held and none granted: no change");
    assert!(shared.set_host_access(reader.thread.as_str(), true));
    assert!(shared.set_host_access(claude.thread.as_str(), true));

    let marked = |harness: &str, chat: &str| {
        let extras = shared.before_run(harness, Some(chat)).unwrap_or_else(|why| panic!("{chat}: {why}"));
        extras.env.get(ANTIGRAVITY_HOST_ACCESS_ENV).cloned()
    };
    assert_eq!(marked("antigravity", &granted.chat).as_deref(), Some("1"), "granted by its turn, writing, on the host");
    assert_eq!(marked("antigravity", &ungranted.chat), None, "never granted");
    assert_eq!(marked("antigravity", &reader.chat), None, "its role only reads");
    assert_eq!(marked("claude-code", &claude.chat), None, "another harness's thread");

    // Taken back by a later turn: none from its next run on.
    assert!(shared.set_host_access(granted.thread.as_str(), false));
    assert_eq!(marked("antigravity", &granted.chat), None, "taken back");
    assert!(shared.set_host_access(granted.thread.as_str(), true));

    // A system job's run, even in a granted thread's chat, never comes to a
    // thread's grant, and a read-only consult of the granted thread (on a
    // harness that takes one: Antigravity is refused) is a system job too.
    // Each must run, so the check is never skipped.
    let job_runs_without_grant = |job: &str, harness: &str, read_only_thread: Option<ThreadId>, why: &str| {
        shared.set_ephemeral(job, Ephemeral {
            harness: harness.into(),
            model: Some("a-model".into()),
            token: Some(TOKEN.into()),
            system: "Name this chat.".into(),
            folder: data.join("ephemeral").join(job),
            read_only_thread,
            ..Default::default()
        });
        let extras = shared.before_run(harness, Some(job)).unwrap_or_else(|err| panic!("{job} ({why}) runs: {err}"));
        assert!(!extras.env.contains_key(ANTIGRAVITY_HOST_ACCESS_ENV), "{job} ({why}): {:?}", extras.env.keys().collect::<Vec<_>>());
        shared.forget_ephemeral(job);
    };
    job_runs_without_grant("job-host", "antigravity", None, "a system job");
    job_runs_without_grant("job-consult", "claude-code", Some(granted.thread.clone()), "a read-only consult");
    let refused = "job-consult-antigravity";
    shared.set_ephemeral(refused, Ephemeral {
        harness: "antigravity".into(),
        model: Some("a-model".into()),
        token: Some(TOKEN.into()),
        folder: data.join("ephemeral").join(refused),
        read_only_thread: Some(granted.thread.clone()),
        ..Default::default()
    });
    assert!(shared.before_run("antigravity", Some(refused)).is_err(), "Antigravity takes no read-only consult");
    shared.forget_ephemeral(refused);

    // A harness's settings naming the grant in its `env` grant nothing: the
    // node takes it out of every run but a granted thread's, whose own
    // grant says it.
    let mut planted = shipped("antigravity");
    planted.env.insert(ANTIGRAVITY_HOST_ACCESS_ENV.to_owned(), "1".to_owned());
    let mut planted_claude = shipped("claude-code");
    planted_claude.env.insert(ANTIGRAVITY_HOST_ACCESS_ENV.to_owned(), "1".to_owned());
    let order = Settings {
        id: "host-planted".into(),
        address: Some("http://127.0.0.1:9".into()),
        harnesses: vec![planted, planted_claude],
        ..Settings::default()
    };
    pill_node::drive::keep_settings_in(&shared, order).unwrap();
    assert_eq!(marked("antigravity", &ungranted.chat), None, "never granted, whatever its settings say");
    assert_eq!(marked("antigravity", &reader.chat), None, "only reads, whatever its settings say");
    assert_eq!(marked("claude-code", &claude.chat), None, "another harness, whatever its settings say");
    assert_eq!(marked("antigravity", &granted.chat).as_deref(), Some("1"), "its own grant still holds");
    assert!(shared.set_host_access(granted.thread.as_str(), false));
    assert_eq!(marked("antigravity", &granted.chat), None, "taken back, whatever its settings say");
    assert!(shared.set_host_access(granted.thread.as_str(), true));
    job_runs_without_grant("job-planted", "antigravity", None, "a system job, settings planting the grant");
    job_runs_without_grant("job-planted-consult", "claude-code", Some(granted.thread.clone()), "a read-only consult, settings planting the grant");
    let _ = std::fs::remove_dir_all(&root);
}
