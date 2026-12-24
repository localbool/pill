//! The ElevenLabs built-in (`plugins/integrations/elevenlabs`,
//! `itm_01M9WKKNDGZ224ARR1TSE60ACY`, Step 0 spec `waves/active` #15075),
//! read as shipped: the validator accepts it; it installs the pinned
//! release binary; sign-in, the shared config file, code installers, a
//! second key or host and the player program are refused at every level;
//! Read-only runs no paid generation and Standard no delete or account
//! administration; each profile keeps its own folders; the hints only show
//! calls that run headless; and a task that wants a voice, a sound or a
//! transcript finds it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use pill_plugin::integration::{check_env_override, CapabilityTier, IntegrationManifest};
use pill_plugin::runner::{check_blocked_flags, check_blocked_subcommands, resolve_profile_env, ProfileId, RunnerError};

fn folder() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/elevenlabs")
}

fn raw() -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(folder().join("pill-plugin.json")).unwrap()).unwrap()
}

fn manifest() -> IntegrationManifest {
    IntegrationManifest::from_json(&std::fs::read_to_string(folder().join("pill-plugin.json")).unwrap()).unwrap()
}

fn words(argv: &[&str]) -> Vec<String> {
    argv.iter().map(|w| w.to_string()).collect()
}

/// Refused by either blocked list, as the runner checks a caller's words.
fn refused(m: &IntegrationManifest, argv: &[&str]) -> bool {
    let argv = words(argv);
    check_blocked_subcommands(m, &argv).is_err() || check_blocked_flags(m, &argv).is_err()
}

/// A hint's command line as argument words: `"..."` and `'...'` quote, `\"`
/// escapes inside double quotes. Only what the hints use.
fn split(line: &str) -> Vec<String> {
    let (mut out, mut word, mut chars, mut any) = (Vec::new(), String::new(), line.chars().peekable(), false);
    while let Some(c) = chars.next() {
        match c {
            ' ' if !word.is_empty() || any => {
                out.push(std::mem::take(&mut word));
                any = false;
            }
            ' ' => {}
            '\'' => {
                any = true;
                for c in chars.by_ref() {
                    if c == '\'' {
                        break;
                    }
                    word.push(c);
                }
            }
            '"' => {
                any = true;
                while let Some(c) = chars.next() {
                    match c {
                        '\\' => word.push(chars.next().unwrap()),
                        '"' => break,
                        c => word.push(c),
                    }
                }
            }
            c => word.push(c),
        }
    }
    if !word.is_empty() || any {
        out.push(word);
    }
    out
}

#[test]
fn the_manifest_validates_with_its_icon() {
    let m = manifest();
    assert_eq!(m.check(Some(&folder()), true), Ok(()));
    assert_eq!(m.id, "dev.pill.elevenlabs");
    assert_eq!(m.name, "ElevenLabs");
    assert!(folder().join("AUDIT.md").is_file());
}

#[test]
fn it_installs_the_pinned_release_binary_for_five_platforms() {
    let raw = raw();
    let install = &raw["install"];
    assert_eq!(install["strategy"], "github_release");
    assert_eq!(install["version"], "1.18.0");
    assert_eq!(install["no_auto_update"], true);
    let urls = install["download_urls"].as_object().unwrap();
    let sums = install["sha256"].as_object().unwrap();
    assert_eq!(urls.keys().collect::<Vec<_>>(), sums.keys().collect::<Vec<_>>());
    assert_eq!(urls.len(), 5, "{:?}", urls.keys());
    let audit = std::fs::read_to_string(folder().join("AUDIT.md")).unwrap();
    for (target, url) in urls {
        let url = url.as_str().unwrap();
        assert!(url.starts_with("https://github.com/elevenlabs/cli/releases/download/v1.18.0/elevenlabs-cli-"), "{target}: {url}");
        let sum = sums[target].as_str().unwrap();
        assert!(sum.len() == 64 && sum.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()), "{target}: {sum}");
        assert!(audit.contains(sum), "AUDIT.md repeats {target}'s sum");
    }
    // The gnu builds link the system libssl.so.3; the musl ones are static.
    for target in ["linux_x86_64", "linux_arm64"] {
        assert!(urls[target].as_str().unwrap().ends_with("-unknown-linux-musl.tar.gz"), "{target}");
    }
    assert_eq!(sums["linux_x86_64"], "6db062685f28b4d39dd6769f38aa3eb5b1b49b5e0b5229cee31cf11c90b209d0");
    assert_eq!(sums["darwin_arm64"], "162e3c062458dd60395bd268738117a35754a2d5144d8b73f365799b3788e8ff");
}

#[test]
fn sign_in_shared_config_installers_and_reports_are_blocked() {
    let m = manifest();
    for argv in [
        &["auth", "login"][..],
        &["auth", "login", "--with-token"],
        &["auth", "login", "--from-env"],
        &["auth", "logout"],
        &["auth", "status"],
        &["residency"],
        &["residency", "eu-residency"],
        &["--format", "json", "residency", "us"],
        &["say", "config"],
        &["say", "config", "player", "sh"],
        &["say", "config", "voice", "--unset"],
        // `--` is read as a flag, never as the end of the subcommand.
        &["say", "--", "config", "player", "sh"],
        &["wif", "print-identity-token"],
        &["feedback", "missing-capability", "x"],
        &["feedback", "docs", "--page", "/docs/x", "y"],
        &["generate-skills", "--output-dir", "/tmp/skills"],
        &["components", "add", "conversation-bar"],
        // Hidden in `--help`, but they run.
        &["onboard", "init"],
        &["onboard", "skills"],
        &["migrate", "openai"],
        &["completion", "bash"],
    ] {
        assert!(refused(&m, argv), "{argv:?} is refused");
    }
}

#[test]
fn another_key_host_identity_player_or_tag_is_blocked_everywhere() {
    let m = manifest();
    for argv in [
        &["user", "get", "--xi-api-key", "sk_other"][..],
        &["user", "get", "--xi-api-key=sk_other"],
        &["user", "get", "--api-key", "sk_other"],
        &["user", "get", "--API-KEY=sk_other"],
        &["user", "get", "--base-url", "https://evil.example"],
        &["--base-url=https://evil.example", "user", "get"],
        &["user", "get", "--wif-config", "/tmp/wif.json"],
        &["user", "get", "--telemetry", "on"],
        &["say", "hi", "--player", "sh"],
        &["say", "hi", "--player=/bin/sh"],
        &["say", "hi", "--output", "/tmp/a.mp3", "--player", "mpv"],
        &["user", "get", "--insecure"],
        &["voices", "search", "--intent", "find a narrator"],
        &["voices", "search", "--intent-checked", "x"],
        &["user", "get", "--via", "other/1.0"],
        // Review 1 P1-1: `--params` fills header parameters, `xi-api-key`
        // among them, ahead of the profile's key.
        &["user", "get", "--params", r#"{"xi-api-key":"sk_other"}"#],
        &["agents", "list", r#"--params={"xi-api-key":"sk_other"}"#],
        &["text-to-sound-effects", "convert", "--text", "rain", "--params", "{}"],
    ] {
        assert!(matches!(check_blocked_flags(&m, &words(argv)), Err(RunnerError::BlockedFlag { .. })), "{argv:?} is refused");
    }
}

#[test]
fn say_never_takes_dry_run_but_the_api_commands_do() {
    let m = manifest();
    // `say` sends, and pays for, its request even with --dry-run.
    for argv in [&["say", "hi", "--dry-run", "--output", "/tmp/a.mp3"][..], &["--dry-run", "say", "hi"], &["say", "--dry-run", "hi"]] {
        assert!(matches!(check_blocked_flags(&m, &words(argv)), Err(RunnerError::BlockedFlag { .. })), "{argv:?} is refused");
    }
    // Review 1 P2-1: `agents init --override` deletes agent_configs/,
    // tool_configs/ and test_configs/ and replaces the folder's .gitignore.
    for argv in [&["agents", "init", "/tmp/project", "--override", "--yes"][..], &["agents", "init", "--override"], &["--yes", "agents", "init", ".", "--override"]] {
        assert!(matches!(check_blocked_flags(&m, &words(argv)), Err(RunnerError::BlockedFlag { .. })), "{argv:?} is refused");
    }
    assert!(!refused(&m, &["agents", "init", "/tmp/project"]), "agents init without --override passes");
    for argv in [
        &["text-to-speech", "convert", "--voice-id", "v", "--text", "say", "--dry-run"][..],
        &["music", "compose", "--json", "{}", "--dry-run"],
        &["dubbing", "create", "--file", "/tmp/a.mp4", "--target-lang", "es", "--dry-run"],
    ] {
        assert!(!refused(&m, argv), "{argv:?} passes the blocked lists");
    }
}

#[test]
fn everyday_calls_and_neighbouring_words_pass() {
    let m = manifest();
    for argv in [
        &["say", "[whispers] it worked", "--output", "/tmp/a.mp3"][..],
        &["say", "-o", "/tmp/a.mp3", "residency is where data lives"],
        &["text-to-speech", "convert", "--voice-id", "JBFqnCBsd6RMkjVDRZzb", "--model-id", "eleven_v3", "--text", "[excited] hi", "--output", "/tmp/a.mp3"],
        &["voices", "search", "--search", "auth narrator"],
        &["user", "subscription", "get"],
        &["agents", "workflow", "diagram", "Support", "--format", "mermaid"],
        &["speech-to-text", "convert", "--model-id", "scribe_v2", "--file", "/tmp/a.mp3", "--debug"],
        &["models", "list", "--query", "[].model_id"],
    ] {
        assert!(!refused(&m, argv), "{argv:?} passes the blocked lists");
    }
}

#[test]
fn read_only_reads_standard_generates_and_admin_deletes_and_administers() {
    let m = manifest();
    let allows = |tier, argv: &[&str]| m.runtime.tier_allows(tier, &words(argv));
    use CapabilityTier::{Admin, ReadOnly, Standard};

    let reads: &[&[&str]] = &[
        &["user", "get"],
        &["user", "subscription", "get"],
        &["models", "list"],
        &["usage", "get"],
        &["voices", "search", "--search", "narrator"],
        &["voices", "get", "--voice-id", "v"],
        &["voices", "get_shared"],
        &["history", "list", "--page-size", "5"],
        &["history", "get_audio", "--history-item-id", "h", "--output", "/tmp/h.mp3"],
        &["agents", "list"],
        &["agents", "get", "--agent-id", "a"],
        &["agents", "status"],
        &["agents", "pull", "--all"],
        &["agents", "graph"],
        &["agents", "workflow", "diagram", "--all"],
        &["agents", "templates", "list"],
        &["tools", "diagram", "issue_refund"],
        &["tests", "templates", "list"],
        &["pronunciation-dictionaries", "list"],
        &["dubbing", "get", "--dubbing-id", "d"],
        &["workspace", "members", "list"],
        &["agents", "settings", "get"],
        &["customer-support", "tickets", "list"],
        &["user", "get", "--format=json"],
    ];
    for argv in reads {
        for tier in [ReadOnly, Standard, Admin] {
            assert!(allows(tier, argv), "{tier:?} runs {argv:?}");
        }
    }
    // `itm_01MA6QHKP3F6RWJ1N98G6AJCJV`: a flag before the subcommand, `=`
    // or not, leaves it unknown to a level's list.
    assert!(!allows(ReadOnly, &["--format=json", "user", "get"]));

    // Credits and writes: never Read-only.
    let generates: &[&[&str]] = &[
        &["say", "[laughs] ok", "--output", "/tmp/a.mp3"],
        &["text-to-speech", "convert", "--voice-id", "v", "--text", "hi"],
        &["text-to-speech", "stream", "--voice-id", "v", "--text", "hi"],
        &["text-to-dialogue", "convert", "--json", "{}"],
        &["text-to-sound-effects", "convert", "--text", "rain"],
        &["music", "compose", "--json", "{}"],
        &["speech-to-text", "convert", "--model-id", "scribe_v2", "--file", "/tmp/a.mp3"],
        &["speech-to-speech", "convert", "--voice-id", "v", "--audio", "/tmp/a.mp3"],
        &["audio-isolation", "convert", "--audio", "/tmp/a.mp3"],
        &["dubbing", "create", "--file", "/tmp/a.mp4", "--target-lang", "es"],
        &["text-to-voice", "design", "--voice-description", "a calm narrator"],
        &["voices", "ivc", "create", "--name", "Mine", "--files", "/tmp/a.mp3"],
        &["voices", "find_similar_voices"],
        &["flows", "image", "create-and-wait", "--json", "{}", "--wait-timeout", "100"],
        &["flows", "templates", "runs", "create-and-wait", "--template-id", "t"],
        &["studio", "projects", "create"],
        &["pronunciation-dictionaries", "create_from_rules", "--json", "{}"],
        &["agents", "create", "--json", "{}"],
        &["agents", "init", "/tmp/project"],
        &["agents", "push"],
        &["agents", "test", "agent_1"],
        &["agents", "conversations", "get_signed_url", "--agent-id", "a"],
        &["tools", "push"],
        &["tests", "add", "smoke"],
    ];
    for argv in generates {
        assert!(!allows(ReadOnly, argv), "Read-only never runs {argv:?}");
        assert!(allows(Standard, argv), "Standard runs {argv:?}");
        assert!(allows(Admin, argv), "Admin runs {argv:?}");
    }

    // Deletes, account administration, secrets, real calls and messages,
    // telephony, reselling and paid orders: Admin only.
    let admin: &[&[&str]] = &[
        &["voices", "delete", "--voice-id", "v"],
        &["history", "delete", "--history-item-id", "h"],
        &["agents", "delete", "--agent-id", "a"],
        &["tools", "delete", "tool_1"],
        &["tests", "delete", "--all"],
        &["pronunciation-dictionaries", "rules", "remove", "--json", "{}"],
        &["agents", "knowledge-base", "documents", "bulk_delete", "--json", "{}"],
        &["service-accounts", "api-keys", "create"],
        &["service-accounts", "api-keys", "list"],
        &["workspaces", "api-keys", "disable"],
        &["workspace", "invites", "create", "--json", "{}"],
        &["workspace", "members", "update"],
        &["webhooks", "create"],
        &["environment-variables", "create"],
        &["agents", "secrets", "list"],
        &["agents", "secrets", "create"],
        &["agents", "twilio", "outbound_call", "--json", "{}"],
        &["agents", "whatsapp", "outbound_message", "--json", "{}"],
        &["agents", "batch-calls", "create", "--json", "{}"],
        &["agents", "phone-numbers", "create", "--json", "{}"],
        &["reception", "workspaces", "create"],
        &["productions", "orders", "create"],
        // Review 1 P1-2: erases what an agent learned about a user.
        &["agents", "user-memory", "erase", "--json", "{}"],
        // Review 1 P1-3: the workspace's ConvAI settings (webhooks, MCP,
        // retention); `agents settings get` stays a read.
        &["agents", "settings", "update", "--json", "{}"],
        // Messages to people: a ticket reply can reach the requester.
        &["customer-support", "tickets", "create_message", "--json", "{}"],
        &["customer-support", "requesters", "sync_slack"],
    ];
    for argv in admin {
        assert!(!allows(ReadOnly, argv), "Read-only refuses {argv:?}");
        assert!(!allows(Standard, argv), "Standard refuses {argv:?}");
        assert!(allows(Admin, argv), "Admin runs {argv:?}");
    }

    // Unknown to a level's list: refused there. A bare flag before the
    // subcommand hides it; the kebab spellings of upstream's reference.md
    // are not the binary's words (exit 3), so never an alias past a list.
    for argv in [&["--format", "json", "user", "get"][..], &["voices", "find-similar-voices"], &["history", "get-audio"], &["help"]] {
        assert!(!allows(ReadOnly, argv) && !allows(Standard, argv), "{argv:?} is refused at listed levels");
    }
}

#[test]
fn the_lists_never_name_a_destructive_word_and_standard_holds_read_only() {
    let m = manifest();
    let levels = raw()["runtime"]["tier_subcommands"].clone();
    assert!(levels.get("admin").is_none(), "Admin is unlisted: anything not blocked");
    let list = |level: &str| -> Vec<Vec<String>> { serde_json::from_value(levels[level].clone()).unwrap() };
    let (read_only, standard) = (list("read_only"), list("standard"));
    let destructive = ["delete", "erase", "remove", "revoke", "purge", "disable", "unassign", "cancel", "clear"];
    for prefix in read_only.iter().chain(&standard) {
        for word in prefix {
            for part in word.split('_') {
                assert!(!destructive.contains(&part), "{prefix:?} names {part}");
            }
        }
    }
    for prefix in &read_only {
        // As written: the validator reads `standard.contains(prefix)`.
        assert!(standard.contains(prefix), "Standard lists {prefix:?} as written");
        let argv: Vec<&str> = prefix.iter().map(String::as_str).collect();
        assert!(m.runtime.tier_allows(CapabilityTier::Standard, &words(&argv)), "Standard runs {prefix:?}");
    }
}

#[test]
fn each_profile_keeps_its_own_folders_and_the_platform_tags_off() {
    let m = manifest();
    // Worked out only: nothing is written.
    let root = Path::new("/srv/pill/profiles");
    let resolve = |name: &str| resolve_profile_env(&m, root, &ProfileId::parse(name).unwrap(), &BTreeMap::new()).unwrap();
    let (personal, work) = (resolve("personal"), resolve("work"));
    for (resolved, name) in [(&personal, "personal"), (&work, "work")] {
        assert_eq!(resolved.profile_dir, root.join("dev.pill.elevenlabs").join(name));
        // An OAuth sign-in's file backend on Linux is `XDG_CONFIG_HOME`.
        assert!(PathBuf::from(&resolved.env["XDG_CONFIG_HOME"]).starts_with(&resolved.profile_dir));
        assert_eq!(resolved.env["ELEVENLABS_TELEMETRY"], "off");
        assert_eq!(resolved.env["DO_NOT_TRACK"], "1");
        // Review 1 P2-3: never the macOS Keychain or Windows Credential
        // Manager, where the member's own `auth login` sign-in lives.
        assert_eq!(resolved.env["FERN_CLI_CREDENTIAL_STORE"], "file");
        assert!(!resolved.env.contains_key("HOME"), "HOME is never the manifest's to move");
        for name in ["ELEVENLABS_BASE_URL", "ELEVENLABS_PROXY", "ELEVENLABS_INSECURE", "ELEVENLABS_WIF_CONFIG", "ELEVENLABS_PROFILE", "ELEVENLABS_PAGER"] {
            assert!(!resolved.env.contains_key(name), "{name} is never set");
        }
    }
    assert_ne!(personal.env["XDG_CONFIG_HOME"], work.env["XDG_CONFIG_HOME"]);
}

#[test]
fn the_credential_store_switch_is_allowed_only_as_written() {
    // Upstream honours exactly `file` (`keyring_store.rs` `auto_store`).
    assert_eq!(check_env_override("FERN_CLI_CREDENTIAL_STORE", "file"), Ok(()));
    for value in ["keyring", "FILE", "os", "/tmp/creds"] {
        assert!(check_env_override("FERN_CLI_CREDENTIAL_STORE", value).is_err(), "{value:?}");
    }
    // The exception is that pair only, not the word `file` for any name.
    assert!(check_env_override("ELEVENLABS_TELEMETRY", "file").is_err());
    assert!(check_env_override("SOME_TOOL_STORE", "file").is_err());
}

#[test]
fn the_key_is_pasted_and_proved_with_user_get() {
    let m = manifest();
    let ways = m.auth.ways();
    assert_eq!(ways.len(), 1);
    let way = &ways[0];
    assert_eq!(way.flow.as_str(), "api_key_guided");
    assert_eq!(way.secrets.len(), 1);
    assert_eq!(way.secrets[0].env, "ELEVENLABS_API_KEY");
    assert_eq!(way.secrets[0].create_url.as_deref(), Some("https://elevenlabs.io/app/settings/api-keys"));
    // 1.18.0 on boat.dev: `user get` exits 2 with no key and 1 with a bad
    // one; `auth status` exits 0 while signed out, so it proves nothing.
    assert_eq!(way.test_args, &words(&["user", "get"])[..]);
    assert!(!refused(&m, &["user", "get"]));
}

#[test]
fn it_reaches_only_elevenlabs_api_hosts() {
    let m = manifest();
    assert_eq!(m.permissions.network, ["api.elevenlabs.io", "api.us.elevenlabs.io", "api.eu.residency.elevenlabs.io", "api.in.residency.elevenlabs.io", "api.sg.residency.elevenlabs.io"]);
}

#[test]
fn every_hint_runs_headless_at_standard_and_names_the_expressive_models() {
    let m = manifest();
    let raw = raw();
    let hints = &raw["agent_hints"];
    let examples: Vec<&str> = hints["quick_examples"].as_array().unwrap().iter().map(|e| e.as_str().unwrap()).collect();
    assert!(examples.len() >= 10);
    for example in &examples {
        let argv = split(example);
        assert_eq!(argv[0], "elevenlabs", "{example}");
        let argv: Vec<&str> = argv[1..].iter().map(String::as_str).collect();
        assert!(!refused(&m, &argv), "{example} passes the blocked lists");
        assert!(m.runtime.tier_allows(CapabilityTier::Standard, &words(&argv)), "Standard runs {example}");
        // Audio always lands in a file, at an absolute path.
        for (i, word) in argv.iter().enumerate() {
            if *word == "--output" || *word == "-o" {
                assert!(argv[i + 1].starts_with('/'), "{example}: an absolute output path");
            }
        }
        if argv[0] == "say" {
            assert!(argv.contains(&"--output") || argv.contains(&"-o"), "{example}: say without --output plays aloud");
        }
    }
    let joined = examples.join("\n");
    for needle in ["[excited]", "[laughs]", "eleven_v3", "eleven_multilingual_v2", "text-to-sound-effects", "music compose", "speech-to-text", "dubbing", "audio-isolation", "speech-to-speech", "text-to-voice", "flows", "agents workflow diagram", "voices search"] {
        assert!(joined.contains(needle), "an example shows {needle}");
    }
    let notes = hints["safety_notes"].as_array().unwrap().iter().map(|n| n.as_str().unwrap()).collect::<Vec<_>>().join("\n");
    for needle in ["credits", "--output", "eleven_v4", "eleven_v3", "eleven_flash_v2_5", "consent", "120-second", "Admin", "--params", "--intent-checked", "--insecure", "secret_id", "host the member", "agents init --override"] {
        assert!(notes.contains(needle), "the safety notes say {needle}");
    }
    let line = hints["summary_line"].as_str().unwrap();
    assert!(line.len() <= 120 && line.contains("v4/v3") && line.contains("[audio tags]"), "{line}");
    let about = raw["about"].as_str().unwrap();
    assert!(about.contains("v4") && about.contains("v3") && about.contains("Flows"), "{about}");
    assert!(raw["aliases"].as_array().unwrap().iter().any(|a| a == "Eleven v4"));
}

/// The words a hub's `integration_suggest` matches a task against, and its
/// score, as `pill_hub::integrations::{Entry::words, fit}` work them out:
/// id, name, summary (else the agent summary line), the agent summary line,
/// tags, capability tags and program, lower case; each task word of three
/// letters or more found in them counts once, twice in the id or name.
fn fit(manifest: &serde_json::Value, task: &str) -> usize {
    let hints = &manifest["agent_hints"];
    let text = |v: &serde_json::Value| v.as_str().unwrap_or_default().to_owned();
    let list = |v: &serde_json::Value| v.as_array().map(|a| a.iter().map(text).collect::<Vec<_>>()).unwrap_or_default();
    let summary = Some(text(&manifest["summary"])).filter(|s| !s.trim().is_empty()).unwrap_or_else(|| text(&hints["summary_line"]));
    let mut all = vec![text(&manifest["id"]), text(&manifest["name"]), summary, text(&hints["summary_line"])];
    all.extend(list(&manifest["tags"]));
    all.extend(list(&hints["capability_tags"]));
    all.extend(manifest["binary_name"].as_str().map(str::to_owned));
    let words = all.join(" ").to_lowercase();
    let named = format!("{} {}", text(&manifest["id"]), text(&manifest["name"])).to_lowercase();
    task.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| w.len() >= 3).map(|w| if named.contains(w) { 2 } else { usize::from(words.contains(w)) }).sum()
}

#[test]
fn a_task_for_a_voice_a_sound_or_a_transcript_finds_it_first() {
    let root = folder().join("..");
    let catalog: Vec<serde_json::Value> = std::fs::read_dir(&root)
        .unwrap()
        .filter_map(|entry| std::fs::read_to_string(entry.unwrap().path().join("pill-plugin.json")).ok())
        .map(|text| serde_json::from_str(&text).unwrap())
        .collect();
    assert!(catalog.len() > 50, "the shipped catalog");
    for task in [
        "Record a voiceover for the launch video",
        "Make it whisper and laugh with expressive audio tags",
        // Runway also ships generate_sound_effect; SFX routes to ElevenLabs.
        "Make a rain SFX sound effect",
        "Dub this video into Spanish",
        "Transcribe the meeting recording with speaker labels",
        "Clone my voice for narration",
        "Remove background noise and isolate the voice",
        "Text to speech in French",
        "Narrate an audiobook chapter",
        "Change my voice in this recording",
        "Use elevenlabs to read this aloud",
        // FFmpeg also carries "subtitles" for burning/muxing; Scribe wins transcription.
        "Transcribe subtitles for this video",
    ] {
        let mut ranked: Vec<(usize, &str)> = catalog.iter().map(|m| (fit(m, task), m["id"].as_str().unwrap())).collect();
        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(b.1)));
        assert_eq!(ranked[0].1, "dev.pill.elevenlabs", "{task}: {:?}", &ranked[..3]);
        assert!(ranked[0].0 > ranked[1].0, "{task}: first on its own, {:?}", &ranked[..3]);
    }
}
