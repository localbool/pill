//! `runtime.normalize_blocked_flags` (`itm_01MA5RBKF4PTHMCHHGBJH7RFMG`): a
//! CLI whose parser folds flag names (`yargs`'s camel-case expansion,
//! lodash's `camelCase` and `deburr`, caporal) reads `--allowNet`,
//! `--allow_net`, `--allow.net`, `--_allow-net` or `--àllow-net` as
//! `--allow-net`, past an exact-name `blocked_flags` entry.
//!
//! Checked here: the normalizer itself (line terminators, JavaScript's
//! ASCII case folds), the validator's rules for the field (a remote MCP and
//! a trigger, one error a flag), the check refusing every spelling (a
//! one-letter flag's `--L` too) and running benign flags and multi-line
//! values, scoping to a subcommand and to levels, the runner refusing
//! before anything starts on the caller's own machine, the manifest's own
//! `runtime.args` and the host's setup steps left alone, the exact-name
//! rule left as it was, and the runner's rule the very one the hub and the
//! node hold (proto's `normalized_blocked_flag`).

// The tests that run programs or make links are Unix-only: elsewhere what
// only they use is unused.
#![cfg_attr(not(unix), allow(unused_imports, dead_code))]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use pill_plugin::integration::IntegrationManifest;
use pill_plugin::runner::{blocked_flag_in, check_blocked_flag_spellings, check_blocked_flags, exec_integration, exec_setup_step, normalized_blocked_flag_in, normalized_flag_name, ExecRequest, ProfileId, RunnerError};
use serde_json::{json, Value};

fn v(words: &[&str]) -> Vec<String> {
    words.iter().map(|w| (*w).to_owned()).collect()
}

fn helper(normalize: Value) -> Value {
    json!({
        "spec": 1,
        "id": "dev.example.scripts",
        "name": "Scripts",
        "version": "1.0.0",
        "kind": "integration",
        "publisher": "example.com",
        "icon": "icon.svg",
        "summary": "Runs scripts",
        "category": "research_data",
        "tier": "custom",
        "license": "MIT",
        "runtime": {
            "mode": "cli",
            "command": "echo",
            "blocked_flags": [
                { "flag": "--allow-net" },
                { "flag": "--allow-read", "subcommand": ["run"] },
                { "flag": "-rc" },
                { "flag": "-L" },
                { "flag": "--key-file" },
                { "flag": "--pass-stuff" },
                { "flag": "--write-all", "tier": "read_only" }
            ],
            "normalize_blocked_flags": normalize,
            "os_support": ["macos", "linux"],
            "execution_locality": "any_node",
            "capability_tiers": ["read_only", "standard"]
        },
        "profiles": { "multi_profile": false, "isolation": "xdg_env", "default_profile": "default" },
        "auth": { "flow": "none" },
        "triggers": [{
            "id": "runs.finished",
            "name": "Run finished",
            "kind": "poll",
            "command_args": ["runs", "list", "--output=report.json", "--after={cursor}"],
            "poll_interval_secs": 60,
            "cursor_field": "at",
            "dedupe_key": "id"
        }],
        "agent_hints": { "summary_line": "Runs scripts.", "capability_tags": ["scripts"], "quick_examples": [], "safety_notes": [] }
    })
}

fn problems(raw: Value) -> Vec<String> {
    let manifest = IntegrationManifest::from_value(raw).expect("parses");
    manifest.check(None, false).err().unwrap_or_default()
}

fn about_it(found: Vec<String>) -> Vec<String> {
    found.into_iter().filter(|p| p.contains("normalize_blocked_flags") || p.contains("another spelling")).collect()
}

#[test]
fn the_normalizer_folds_case_punctuation_and_accents() {
    for word in [
        "--allow-net",
        "--allowNet",
        "--AllowNet",
        "--ALLOW-NET",
        "--allow_net",
        "--allow.net",
        "--_allow-net",
        "--allow--net",
        "---allow-net",
        "--allow-net-",
        "--àllow-net",
        "--ÀLLOW-NET",
        "--ällöw-nët",
        "--a\u{300}llow-net",
        "--allow-net=true",
        "--allowNet=a.b-c",
        "-allownet",
        "--allow net",
        "--allow\u{200b}net",
    ] {
        assert_eq!(normalized_flag_name(word), "allownet", "{word:?}");
    }
    // Ligatures and sharp s spell out, as lodash's `deburr` does.
    assert_eq!(normalized_flag_name("--straße"), "strasse");
    assert_eq!(normalized_flag_name("--Æther-Œuvre"), "aetheroeuvre");
    assert_eq!(normalized_flag_name("--Þorn-Ĳssel"), "thornijssel");
    // Digits stay; a value after `=` is never read.
    assert_eq!(normalized_flag_name("--http2-only=no.thanks"), "http2only");
    // A name of nothing but punctuation, or with no plain form, is empty.
    for word in ["--", "-", "--_-.", "--中文", "--=allow-net", "--\nallow-net"] {
        assert_eq!(normalized_flag_name(word), "", "{word:?}");
    }
    // Cut at the first line terminator, as `yargs` reads a name (P2-1).
    for word in ["--allow-net\u{2028}x", "--allow-net\u{2029}", "--allow-net\nx", "--allow-net\r=1"] {
        assert_eq!(normalized_flag_name(word), "allownet", "{word:?}");
    }
    // JavaScript's case mapping where it gives ASCII (P1-2, M2): KELVIN
    // SIGN, capital sharp s, and the Latin ligatures.
    assert_eq!(normalized_flag_name("--\u{212a}ey-file"), "keyfile");
    assert_eq!(normalized_flag_name("--STRA\u{1e9e}E"), "strasse");
    for (word, plain) in [("--\u{fb00}", "ff"), ("--\u{fb01}", "fi"), ("--\u{fb02}", "fl"), ("--\u{fb03}", "ffi"), ("--\u{fb04}", "ffl"), ("--\u{fb05}", "st"), ("--\u{fb06}", "st")] {
        assert_eq!(normalized_flag_name(word), plain, "{word:?}");
    }
}

#[test]
fn the_validator_takes_a_boolean_and_reads_it_as_off_when_left_out() {
    for normalize in [json!(true), json!(false)] {
        assert_eq!(about_it(problems(helper(normalize.clone()))), Vec::<String>::new(), "{normalize}");
    }
    let on = IntegrationManifest::from_value(helper(json!(true))).unwrap();
    assert!(on.runtime.normalize_blocked_flags());
    let mut raw = helper(json!(true));
    raw["runtime"].as_object_mut().unwrap().remove("normalize_blocked_flags");
    let left_out = IntegrationManifest::from_value(raw).unwrap();
    assert!(!left_out.runtime.normalize_blocked_flags() && left_out.runtime.normalize_blocked_flags.is_none());
    assert!(check_blocked_flag_spellings(&left_out, &v(&["fetch", "--allowNet"])).is_ok(), "only where the manifest says");
    let off = IntegrationManifest::from_value(helper(json!(false))).unwrap();
    assert!(check_blocked_flag_spellings(&off, &v(&["fetch", "--allowNet"])).is_ok(), "off is off");
    for bad in [json!("true"), json!(1), json!([true])] {
        assert!(IntegrationManifest::from_value(helper(bad.clone())).is_err(), "{bad}: a boolean");
    }
}

#[test]
fn a_remote_mcp_says_nothing_of_flag_spellings_not_even_false() {
    for normalize in [json!(true), json!(false)] {
        let mut raw = helper(normalize.clone());
        raw["tier"] = json!("official_remote_mcp");
        raw.as_object_mut().unwrap().remove("triggers");
        raw["runtime"] = json!({
            "mode": "remote_mcp",
            "remote_mcp_url": "https://mcp.example.com/mcp",
            "normalize_blocked_flags": normalize,
            "os_support": ["macos", "linux"],
            "execution_locality": "hub_direct",
            "capability_tiers": ["read_only"]
        });
        let found = problems(raw);
        assert!(found.iter().any(|p| p.contains("runtime.normalize_blocked_flags is for a local program")), "{normalize}: {found:?}");
    }
}

#[test]
fn a_trigger_passes_no_blocked_flag_by_another_spelling_where_they_are_normalized() {
    let mut raw = helper(json!(true));
    raw["triggers"][0]["command_args"] = json!(["runs", "list", "--allowNet", "--after={cursor}"]);
    let found = problems(raw.clone());
    assert!(
        found.iter().any(|p| p == "trigger runs.finished: command_args pass blocked flag \"--allow-net\" by another spelling, and runtime.normalize_blocked_flags refuses it"),
        "{found:?}"
    );
    raw["runtime"]["normalize_blocked_flags"] = json!(false);
    assert_eq!(about_it(problems(raw)), Vec::<String>::new(), "only where the manifest says");
}

/// Review 1 `#35279` M1: an exact blocked flag in a trigger is one error,
/// never said again as another spelling of itself.
#[test]
fn a_triggers_exact_blocked_flag_is_one_error_and_another_spelling_is_its_own() {
    let mut raw = helper(json!(true));
    raw["triggers"][0]["command_args"] = json!(["runs", "list", "--allow-net", "--after={cursor}"]);
    let found: Vec<String> = problems(raw.clone()).into_iter().filter(|p| p.contains("--allow-net")).collect();
    assert_eq!(found, vec!["trigger runs.finished: command_args pass blocked flag \"--allow-net\"".to_owned()]);
    raw["triggers"][0]["command_args"] = json!(["runs", "list", "--allow_net", "--after={cursor}"]);
    let found: Vec<String> = problems(raw).into_iter().filter(|p| p.contains("--allow-net")).collect();
    assert_eq!(found, vec!["trigger runs.finished: command_args pass blocked flag \"--allow-net\" by another spelling, and runtime.normalize_blocked_flags refuses it".to_owned()]);
}

/// Every spelling the check promises to catch, with the entry it names.
const REFUSED: &[(&[&str], &str)] = &[
    // Global `--allow-net`: lodash `camelCase` + `deburr` variants.
    (&["fetch", "--allowNet"], "--allow-net"),
    (&["fetch", "--AllowNet"], "--allow-net"),
    (&["fetch", "--allow_net"], "--allow-net"),
    (&["fetch", "--allow.net"], "--allow-net"),
    (&["fetch", "--_allow-net"], "--allow-net"),
    (&["fetch", "--àllow-net"], "--allow-net"),
    (&["fetch", "--ällöw-nët"], "--allow-net"),
    (&["fetch", "--a\u{300}llow-net"], "--allow-net"),
    (&["fetch", "--ALLOW_NET=1"], "--allow-net"),
    (&["fetch", "--allowNet=true", "x"], "--allow-net"),
    (&["fetch", "---allow-net"], "--allow-net"),
    (&["fetch", "--allow--net"], "--allow-net"),
    (&["fetch", "--allow-net"], "--allow-net"),
    // `--` hides nothing.
    (&["fetch", "--", "--allowNet"], "--allow-net"),
    // Fails safe: a trailing dash and a single-dash spelling.
    (&["fetch", "--allow-net-"], "--allow-net"),
    (&["fetch", "-allowNet"], "--allow-net"),
    // Scoped `--allow-read` under `run`, behind a leading flag too.
    (&["run", "--allowRead", "a.ts"], "--allow-read"),
    (&["--quiet", "run", "--allow_read"], "--allow-read"),
    (&["run", "--àllow.read=/etc"], "--allow-read"),
    // A longer single-dash flag (`-rc`) is a name like any other.
    (&["fetch", "--rc"], "-rc"),
    (&["fetch", "--R-C"], "-rc"),
    (&["fetch", "-r_c"], "-rc"),
    // Line terminators (P2-1): cut by `yargs`, dropped by `camelCase`.
    (&["fetch", "--allow-net\u{2028}x"], "--allow-net"),
    (&["fetch", "--allowNet\u{2029}"], "--allow-net"),
    (&["fetch", "--allow-\nnet"], "--allow-net"),
    (&["fetch", "--allow-\rnet=1"], "--allow-net"),
    // JavaScript's ASCII case folds (P1-2, M2).
    (&["fetch", "--\u{212a}ey-file"], "--key-file"),
    (&["fetch", "--key-\u{fb01}le"], "--key-file"),
    (&["fetch", "--pa\u{1e9e}-stuff"], "--pass-stuff"),
    (&["fetch", "--pass-\u{fb06}uff"], "--pass-stuff"),
    (&["fetch", "--pass-stu\u{fb00}"], "--pass-stuff"),
    // A one-letter flag by its double-dash spelling (P2-2): `yargs` reads
    // `--L` as `-L`.
    (&["fetch", "--L"], "-L"),
    (&["fetch", "--L=x"], "-L"),
    (&["fetch", "--L\u{2028}x"], "-L"),
];

/// Benign words and flags that run.
const RUN: &[&[&str]] = &[
    &["fetch", "url"],
    &["fetch", "--allow-network"],
    &["fetch", "--disallow-net"],
    &["fetch", "--allow-ne"],
    &["fetch", "--allow-net2"],
    // Negation is a different name; block it by name where it matters.
    &["fetch", "--no-allow-net"],
    // A positional word or a value is never a flag.
    &["fetch", "allowNet"],
    &["fetch", "--name=allow-net"],
    &["fetch", "--env", "--allow.net-value=1x"],
    &["fetch", "--label=--allowNet"],
    // Scoped: `--allow-read` is blocked under `run` alone.
    &["fetch", "--allowRead"],
    &["check", "--allow_read"],
    // A one-letter short flag keeps its own case-sensitive match.
    &["fetch", "--l"],
    &["fetch", "--l=x"],
    &["fetch", "-l"],
    &["fetch", "--LL"],
    // Multi-line values (P2-1's guardrail).
    &["fetch", "--body=line1\nline2"],
    &["fetch", "-m\"line1\nline2\""],
    &["fetch", "-c", "-- comment\nSELECT 1"],
    &["fetch", "--body", "---\ntitle: bar\n---"],
    &["fetch", "--keyfile2"],
    // A level's own entry is not every level's.
    &["fetch", "--writeAll"],
    // Accents on other words, and empty names.
    &["fetch", "--çolor=always"],
    &["fetch", "--", "-"],
    &["fetch", "--_-"],
];

#[test]
fn the_check_refuses_every_spelling_and_names_the_entry_never_the_word() {
    let manifest = IntegrationManifest::from_value(helper(json!(true))).unwrap();
    for (argv, entry) in REFUSED {
        let err = check_blocked_flag_spellings(&manifest, &v(argv)).unwrap_err();
        match &err {
            RunnerError::BlockedFlag { flag, .. } => assert_eq!(flag, entry, "{argv:?}"),
            other => panic!("{argv:?}: {other}"),
        }
        let said = err.to_string();
        assert!(said.contains(&format!("`{entry}`")), "{said}");
        for word in argv.iter().filter(|w| w.starts_with('-') && **w != *entry && **w != "--") {
            assert!(!said.contains(*word), "the word itself is never said: {said}");
        }
    }
    for argv in RUN {
        assert!(check_blocked_flag_spellings(&manifest, &v(argv)).is_ok(), "{argv:?}");
    }
    assert!(check_blocked_flag_spellings(&manifest, &[]).is_ok());
}

/// The exact-name rule (`check_blocked_flags`, proto's `blocked_flag`) is
/// untouched: a camel-case spelling passes it, which is the gap the
/// normalized rule closes, on the runner and, by proto's
/// `normalized_blocked_flag`, on the hub and the node alike.
#[test]
fn the_exact_name_rule_is_left_as_it_was() {
    let manifest = IntegrationManifest::from_value(helper(json!(true))).unwrap();
    for argv in [&["fetch", "--allowNet"][..], &["fetch", "--allow_net"], &["fetch", "--àllow-net"], &["run", "--allowRead"]] {
        assert!(check_blocked_flags(&manifest, &v(argv)).is_ok(), "{argv:?}: the exact-name rule");
        assert!(check_blocked_flag_spellings(&manifest, &v(argv)).is_err(), "{argv:?}: the normalized one");
    }
    let rules = manifest.caller_blocked_flags();
    assert!(blocked_flag_in(&rules, &[], &[], &v(&["fetch", "--allowNet"])).is_none());
    assert!(normalized_blocked_flag_in(&rules, &[], &[], &v(&["fetch", "--allowNet"])).is_some());
    // As the shared proto rules read it, for the hub and the node.
    let proto_rules: Vec<pill_proto::integrations_exec::BlockedFlagRule> = rules.iter().map(|r| pill_proto::integrations_exec::BlockedFlagRule { subcommand: r.subcommand.clone(), flag: r.flag.clone() }).collect();
    assert!(pill_proto::integrations_exec::blocked_flag(&proto_rules, &[], &[], &v(&["fetch", "--allowNet"])).is_none());
    assert!(pill_proto::integrations_exec::blocked_flag(&proto_rules, &[], &[], &v(&["fetch", "--allow-net"])).is_some());
    for (argv, entry) in REFUSED {
        let runner = normalized_blocked_flag_in(&rules, &[], &[], &v(argv)).map(|r| r.flag.clone());
        let proto = pill_proto::integrations_exec::normalized_blocked_flag(&proto_rules, &[], &[], &v(argv)).map(|r| r.flag.clone());
        assert_eq!(runner, proto, "{argv:?}");
        assert!(runner.as_deref() == Some(*entry) || blocked_flag_in(&rules, &[], &[], &v(argv)).is_some_and(|r| r.flag == *entry), "{argv:?}");
    }
}

/// A subcommand that `runtime.args` pins scopes an entry as for the exact
/// rule: `runtime.args: ["run"]` with a caller's `--allowRead` runs `run
/// --allowRead`.
#[test]
fn a_pinned_subcommand_scopes_the_entry() {
    let manifest = IntegrationManifest::from_value(helper(json!(true))).unwrap();
    let rules = manifest.caller_blocked_flags();
    let caller = v(&["--allowRead", "a.ts"]);
    assert_eq!(normalized_blocked_flag_in(&rules, &[], &v(&["run"]), &caller).map(|e| e.flag.as_str()), Some("--allow-read"));
    assert!(normalized_blocked_flag_in(&rules, &[], &v(&["check"]), &caller).is_none());
    // The manifest's own words are never the caller's.
    assert!(normalized_blocked_flag_in(&rules, &v(&["--allowNet"]), &v(&["--allow_net"]), &v(&["fetch"])).is_none());
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("pill-normflags-{label}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn echo() -> PathBuf {
    std::env::var_os("PATH")
        .and_then(|path| std::env::split_paths(&path).map(|dir| dir.join("echo")).find(|candidate| candidate.is_file()))
        .expect("echo is on the PATH")
}

#[cfg(unix)]
#[tokio::test]
async fn the_runner_refuses_before_anything_starts_and_setup_steps_are_the_hosts() {
    let manifest = IntegrationManifest::from_value(helper(json!(true))).unwrap();
    let program = echo();
    let root = TempDir::new("exec");
    let profile = ProfileId::parse("default").unwrap();
    let secrets = BTreeMap::new();
    for (argv, entry) in REFUSED {
        let argv = v(argv);
        let request = ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
        match exec_integration(request).await.unwrap_err() {
            RunnerError::BlockedFlag { flag, .. } => assert_eq!(&flag, entry, "{argv:?}"),
            other => panic!("{argv:?}: {other}"),
        }
    }
    // The runner on the caller's own machine knows no level: a level's own
    // entry holds too, the strictest reading, by any spelling.
    let argv = v(&["fetch", "--writeAll"]);
    let request = ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
    assert!(matches!(exec_integration(request).await.unwrap_err(), RunnerError::BlockedFlag { flag, .. } if flag == "--write-all"));
    // Refused before anything starts: not even the profile's folder is made.
    assert!(std::fs::read_dir(root.path()).unwrap().next().is_none(), "a refused run leaves nothing behind");
    for argv in RUN.iter().filter(|argv| !argv.contains(&"--writeAll")) {
        let argv = v(argv);
        let request = ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
        let ran = exec_integration(request).await.unwrap_or_else(|err| panic!("{argv:?}: {err}"));
        assert_eq!(ran.stdout_text().trim(), argv.join(" "), "{argv:?}");
    }
    // A manifest's own setup step is the host's, as with the other lists.
    let argv = v(&["fetch", "--allowNet"]);
    let request = ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
    assert_eq!(exec_setup_step(request).await.unwrap().stdout_text().trim(), argv.join(" "));
}

#[cfg(unix)]
#[tokio::test]
async fn left_off_the_runner_keeps_the_exact_name_rule() {
    let manifest = IntegrationManifest::from_value(helper(json!(false))).unwrap();
    let program = echo();
    let root = TempDir::new("off");
    let profile = ProfileId::parse("default").unwrap();
    let secrets = BTreeMap::new();
    let argv = v(&["fetch", "--allowNet"]);
    let request = ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
    assert_eq!(exec_integration(request).await.unwrap().stdout_text().trim(), "fetch --allowNet");
    let argv = v(&["fetch", "--allow-net"]);
    let request = ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
    assert!(matches!(exec_integration(request).await.unwrap_err(), RunnerError::BlockedFlag { .. }), "the exact name is still refused");
}

/// A spelling the manifest itself pins in `runtime.args` is the manifest's,
/// never the caller's: it still runs.
#[cfg(unix)]
#[tokio::test]
async fn a_spelling_in_the_manifests_own_args_still_runs() {
    let mut raw = helper(json!(true));
    raw["runtime"]["args"] = json!(["--allowNet=api.example.com"]);
    let manifest = IntegrationManifest::from_value(raw).unwrap();
    let program = echo();
    let root = TempDir::new("pinned");
    let profile = ProfileId::parse("default").unwrap();
    let secrets = BTreeMap::new();
    let argv = v(&["fetch", "url"]);
    let request = ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
    assert_eq!(exec_integration(request).await.unwrap().stdout_text().trim(), "--allowNet=api.example.com fetch url");
    let argv = v(&["fetch", "--allow_net=evil.example.com"]);
    let request = ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
    assert!(matches!(exec_integration(request).await.unwrap_err(), RunnerError::BlockedFlag { .. }), "the caller's own spelling is refused");
}
