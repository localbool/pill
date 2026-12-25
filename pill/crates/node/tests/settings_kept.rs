//! Settings the hub sends are kept whole, even when one harness's settings
//! cannot be filled in.
//!
//! A hub once sent settings in which Codex named no default model while its
//! `config.toml` asked for one. Writing that one file failed, and the node
//! dropped the whole of the settings in memory (while keeping them in its
//! store): every harness then ran with none, so no harness was told its home
//! (`CLAUDE_CONFIG_DIR`, `ANTHROPIC_MODEL`, ...). Here the same arrives,
//! with a harness whose file truly cannot be filled in beside them.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use pill_node::engine::RunHook;
use pill_node::node::{Config, Shared};
use pill_node::store::{Store, ThreadRow};
use pill_proto::wire::{AskBefore, HarnessSettings, Settings, SettingsFile};
use pill_proto::{IdGen, ThreadId};

const TOKEN: &str = "pill-thread-token-kept";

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

fn thread(ids: &mut IdGen, harness: &str, model: Option<&str>, folder: &Path) -> ThreadRow {
    let thread: ThreadId = ids.id(1);
    ThreadRow {
        thread,
        chat: format!("chat-{harness}-{}", model.unwrap_or("none")),
        title: harness.into(),
        harness: harness.into(),
        model: model.map(str::to_owned),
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
fn settings_with_an_unconfigured_harness_are_kept_whole_and_every_other_harness_keeps_its_home() {
    let root = std::env::temp_dir().join(format!("pill-node-settings-kept-{}", uuid::Uuid::new_v4()));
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

    let mut claude = shipped("claude-code");
    claude.models.insert("default".into(), "a-model".into());
    // Codex as a hub sends it with no default model named.
    let codex = shipped("codex");
    assert!(codex.models.is_empty());
    // And one whose file cannot be filled in at all.
    let broken = HarnessSettings {
        harness: "broken".into(),
        files: vec![SettingsFile { path: "{home}/config".into(), body: "model = \"{models.default}\"\n".into() }],
        ..HarnessSettings::default()
    };
    let order = Settings {
        id: "kept".into(),
        address: Some("http://127.0.0.1:9".into()),
        // The ones that cannot be written come first.
        harnesses: vec![broken, codex, claude],
        ..Settings::default()
    };

    let store = Store::open(&data.join("node.sqlite3")).unwrap();
    let shared = Shared::open(config(&data), store, Settings::default()).unwrap();
    pill_node::drive::keep_settings_in(&shared, order.clone()).expect("settings with one unconfigured harness are taken");

    // What the store keeps and what runs read are the same, and whole.
    assert_eq!(shared.settings(), order);
    let kept: Settings = serde_json::from_str(&shared.store.meta("settings").unwrap().unwrap()).unwrap();
    assert_eq!(kept, order);

    // Every harness's files that can be written are.
    let homes = data.join("homes");
    assert!(homes.join("claude-code/.claude/settings.json").is_file());
    // Codex's `config.toml` is one mode's alone (its account has its own):
    // written for each run in that run's mode, never as settings arrive
    // (B126).
    assert!(!homes.join("broken/config").exists());

    let mut ids = IdGen::new();
    let rows = [
        thread(&mut ids, "claude-code", None, &work),
        thread(&mut ids, "codex", None, &work),
        thread(&mut ids, "codex", Some("gpt-x"), &work),
        thread(&mut ids, "broken", None, &work),
    ];
    for row in &rows {
        shared.store.add_thread(row).unwrap();
    }

    // Claude Code is still isolated in its home, on its model.
    let extras = shared.before_run("claude-code", Some(&rows[0].chat)).unwrap();
    let env: &BTreeMap<String, String> = &extras.env;
    assert!(env.get("CLAUDE_CONFIG_DIR").is_some_and(|dir| Path::new(dir).starts_with(&homes)), "{env:?}");
    assert_eq!(env.get("ANTHROPIC_MODEL").map(String::as_str), Some("a-model"));
    assert_eq!(env.get("ANTHROPIC_AUTH_TOKEN").map(String::as_str), Some(TOKEN));

    // Codex runs in its home, with the thread's model given in the run.
    let extras = shared.before_run("codex", Some(&rows[1].chat)).unwrap();
    assert!(extras.env.get("CODEX_HOME").is_some_and(|dir| Path::new(dir).starts_with(&homes)), "{:?}", extras.env);
    let codex_config = std::fs::read_to_string(homes.join("codex/.modes/api/config.toml")).unwrap();
    assert!(!codex_config.contains("model ="), "{codex_config}");
    assert_eq!(extras.model, None);
    let extras = shared.before_run("codex", Some(&rows[2].chat)).unwrap();
    assert_eq!(extras.model.as_deref(), Some("gpt-x"));

    // The harness that cannot be written still does not run.
    let why = shared.before_run("broken", Some(&rows[3].chat)).err().expect("a run whose own settings cannot be written stops");
    assert!(why.contains("no model called default"), "{why}");

    // Settings for one harness alone (a helper's leave) keep the rest.
    let mut more = shared.settings();
    more.harnesses.retain(|table| table.harness != "broken");
    pill_node::drive::keep_settings_in(&shared, more.clone()).unwrap();
    assert_eq!(shared.settings(), more);
    assert_eq!(serde_json::from_str::<Settings>(&shared.store.meta("settings").unwrap().unwrap()).unwrap(), more);

    let _ = std::fs::remove_dir_all(root);
}
