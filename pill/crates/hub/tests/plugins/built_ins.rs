//! Agents in pill use pill's own views, review, memory, goals, plugins and
//! connections. Every harness pill ships has the built-ins that compete with
//! those, or publish outside pill, switched off in the settings it ships
//! (`pill/harnesses/*.json`), through the gateway and on its own account.
//! What the node writes from them is checked in `pill-node`'s settings tests.
//!
//! Run with `cargo test -p pill-hub --test plugins built_ins::`.

use std::path::{Path, PathBuf};

fn harnesses() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../harnesses").canonicalize().unwrap()
}

fn harness(name: &str) -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(harnesses().join(name)).unwrap()).unwrap()
}

/// The bodies of the files named `ends_with`, through the gateway and on
/// the harness's own account.
fn bodies(table: &serde_json::Value, ends_with: &str) -> Vec<String> {
    let mut out = Vec::new();
    for files in [&table["files"], &table["account"]["files"]] {
        for file in files.as_array().into_iter().flatten() {
            if file["path"].as_str().is_some_and(|path| path.ends_with(ends_with)) {
                out.push(file["body"].as_str().unwrap().to_owned());
            }
        }
    }
    out
}

#[test]
fn every_shipped_harness_switches_off_the_built_ins_that_compete_with_pill() {
    let mut shipped: Vec<String> = std::fs::read_dir(harnesses())
        .unwrap()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    shipped.sort();
    assert_eq!(
        shipped,
        ["antigravity.json", "claude-code.json", "codex-security.json", "codex.json", "muse.json", "opencode.json", "pi.json"],
        "a new harness needs its competing built-ins checked here"
    );

    // Codex (and Codex Security, which runs Codex's engine): goals,
    // memories and plugin suggestions off, and the plugins (and their apps)
    // that draw, publish pages and sites, keep pets or manage plugins and
    // connections outside pill. Its templates stay. Codex's own pets, pet
    // creation and import of another agent's memories (Codex 0.177+) are off
    // too; Codex Security bundles Codex 0.175, which has none of them, and
    // takes them when its bundled Codex moves to 0.177+.
    let codex = harness("codex.json");
    let mut configs = bodies(&codex, "config.toml");
    assert_eq!(configs.len(), 2, "through the gateway and on its account");
    let security = bodies(&harness("codex-security.json"), "config.toml");
    assert_eq!(security.len(), 2, "codex-security: through the gateway and on its account");
    configs.extend(security);
    for config in &configs[..2] {
        assert!(
            config.contains("[features]\ngoals = false\nmemories = false\ntool_suggest = false\npets = false\npets_creation = false\nexternal_agent_memory_import = false\n"),
            "{config}"
        );
    }
    for config in &configs {
        assert!(config.contains("[features]\ngoals = false\nmemories = false\ntool_suggest = false\n"), "{config}");
        assert!(config.contains("[memories]\ngenerate_memories = false\nuse_memories = false\n"), "{config}");
        for plugin in [
            "visualize@openai-curated-remote",
            "visualize@openai-bundled",
            "sites@openai-curated-remote",
            "sites@openai-bundled",
            "pages@openai-curated-remote",
            "work-pets@openai-curated-remote",
            "plugin-management@openai-curated-remote",
        ] {
            assert!(config.contains(&format!("[plugins.\"{plugin}\"]\nenabled = false\n")), "{plugin}: {config}");
        }
        assert!(!config.contains("openai-templates"), "its templates make files pill shows: kept");
        // No effort for every thread: a role's or a thread's own is given
        // on each turn, and Codex's own default where there is none.
        assert!(!config.contains("model_reasoning_effort"), "{config}");
    }

    // Claude Code: auto memory, the Artifact tool (pages on claude.ai),
    // claude.ai connectors and synced plugins and skills off, and its
    // official plugin marketplace never added.
    let claude = harness("claude-code.json");
    for body in bodies(&claude, ".claude/settings.json") {
        let settings: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(settings["autoMemoryEnabled"], false);
        assert_eq!(settings["enableArtifact"], false);
        assert_eq!(settings["disableClaudeAiConnectors"], true);
        assert_eq!(settings["syncClaudeAiPlugins"], false);
        assert_eq!(settings["syncClaudeAiSkills"], false);
    }
    assert_eq!(claude["env"]["CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL"], "1");

    // Antigravity: its own artifact review gate never holds a turn; review
    // is pill's.
    let agy = harness("antigravity.json");
    let settings = bodies(&agy, "antigravity-acp/settings.json");
    assert_eq!(settings.len(), 2, "through the gateway and on its account");
    for body in settings {
        let settings: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(settings["artifactReviewPolicy"], "always-proceed", "{body}");
    }

    // OpenCode: sharing off, and none of Claude Code's `CLAUDE.md`, skills or
    // settings read, through the gateway and on its own account alike. Its
    // automations switch is not written: whether every OpenCode from 2.3.1
    // (the earliest Pill takes) knows that key is unchecked, and an
    // OpenCode refuses settings with a key it does not know.
    let opencode = harness("opencode.json");
    let settings: serde_json::Value = serde_json::from_str(&bodies(&opencode, "opencode.json")[0]).unwrap();
    assert_eq!(settings["share"], "disabled");
    assert_eq!(opencode["env"]["OPENCODE_DISABLE_CLAUDE_CODE"], "1");
    let dropped = opencode["account"]["drop_env"].as_array().unwrap();
    assert!(!dropped.iter().any(|name| name == "OPENCODE_DISABLE_CLAUDE_CODE"), "kept on its own account too: {dropped:?}");
}
