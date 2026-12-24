//! Wave A3b: the hub and the node refuse exactly what the plugin runner
//! refuses (the runner calls the proto matcher itself), and the
//! host's own setup steps are held to neither blocked list.

// The tests that run programs or make links are Unix-only: elsewhere what
// only they use is unused.
#![cfg_attr(not(unix), allow(unused_imports, dead_code))]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use pill_plugin::integration::{BlockedFlag, IntegrationManifest};
use pill_plugin::runner::{blocked_flag_in, blocked_prefix_in, exec_integration, exec_setup_step, normalized_blocked_flag_in, ExecRequest, ProfileId, RunnerError};
use pill_proto::integrations_exec::{blocked_flag, blocked_prefix, normalized_blocked_flag, tier_allows, BlockedFlagRule, IntegrationTierRules};
use serde_json::json;

fn v(words: &[&str]) -> Vec<String> {
    words.iter().map(|w| (*w).to_owned()).collect()
}

/// Every vector of up to `len` words over `alphabet`.
fn vectors(alphabet: &[&str], len: usize) -> Vec<Vec<String>> {
    let mut out = vec![Vec::new()];
    let mut last = vec![Vec::new()];
    for _ in 0..len {
        let mut next = Vec::new();
        for prefix in &last {
            for word in alphabet {
                let mut longer: Vec<String> = prefix.clone();
                longer.push((*word).to_owned());
                next.push(longer);
            }
        }
        out.extend(next.iter().cloned());
        last = next;
    }
    out
}

const ALPHABET: &[&str] = &["", "-", "--", "-v", "--flag", "--flag=x", "listen", "LISTEN", "extension", "install", "x", "-L", "-sL", "--webhook"];

#[test]
fn the_proto_matcher_agrees_with_the_runners_on_every_short_vector() {
    let blocked = vec![v(&["listen"]), v(&["extension", "install"]), v(&["x", "listen"])];
    let fixeds = [v(&[]), v(&["--profile", "listen"])];
    let manifests = [v(&[]), v(&["--quiet"]), v(&["extension"])];
    let callers = vectors(ALPHABET, 4);
    let mut checked = 0usize;
    for fixed in &fixeds {
        for manifest in &manifests {
            for caller in &callers {
                let runner = blocked_prefix_in(&blocked, fixed, manifest, caller);
                let proto = blocked_prefix(&blocked, fixed, manifest, caller);
                assert_eq!(runner, proto, "fixed {fixed:?} manifest {manifest:?} caller {caller:?}");
                checked += 1;
            }
        }
    }
    assert!(checked > 100_000, "{checked}");
}

#[test]
fn the_proto_flag_rule_agrees_with_the_runners_on_every_short_vector() {
    let runner_rules = vec![
        BlockedFlag { subcommand: None, flag: "--webhook".into(), tier: None },
        BlockedFlag { subcommand: Some(v(&["listen"])), flag: "-L".into(), tier: None },
        BlockedFlag { subcommand: Some(v(&["extension", "install"])), flag: "--flag".into(), tier: None },
    ];
    let proto_rules: Vec<BlockedFlagRule> = runner_rules.iter().map(|r| BlockedFlagRule { subcommand: r.subcommand.clone(), flag: r.flag.clone() }).collect();
    let manifests = [v(&[]), v(&["listen"]), v(&["--webhook"])];
    for manifest in &manifests {
        for caller in vectors(ALPHABET, 4) {
            let runner = blocked_flag_in(&runner_rules, &[], manifest, &caller).map(|r| r.flag.clone());
            let proto = blocked_flag(&proto_rules, &[], manifest, &caller).map(|r| r.flag.clone());
            assert_eq!(runner, proto, "manifest {manifest:?} caller {caller:?}");
        }
    }
}

/// Words a caller may spell a blocked flag with: by line terminators
/// (`itm_01MA965VW00ER296EPZP4WQN86`) and other spellings
/// (`itm_01MA5RBKF4PTHMCHHGBJH7RFMG`), with multi-line values that run.
const SPELLINGS: &[&str] = &[
    "listen",
    "--",
    "--webhook\u{2028}x",
    "--webhook\n",
    "--WEBHOOK\r=1",
    "--web-\nhook",
    "--webHook",
    "--web_hook=x",
    "--\u{fb06}ream",
    "--L",
    "--L=x",
    "--L\u{2029}x",
    "--l",
    "-s\nL",
    "--body=a\nb",
    "-m\"a\nb\"",
    "-- comment\nSELECT 1",
];

/// The runner's exact and normalized rules are the hub's and the node's
/// (proto's `blocked_flag` and `normalized_blocked_flag`) on every short
/// vector of line-terminated and folded spellings.
#[test]
fn the_proto_exact_and_normalized_rules_agree_with_the_runners_on_every_spelling() {
    let runner_rules = vec![
        BlockedFlag { subcommand: None, flag: "--webhook".into(), tier: None },
        BlockedFlag { subcommand: Some(v(&["listen"])), flag: "-L".into(), tier: None },
        BlockedFlag { subcommand: None, flag: "--stream".into(), tier: None },
    ];
    let proto_rules: Vec<BlockedFlagRule> = runner_rules.iter().map(|r| BlockedFlagRule { subcommand: r.subcommand.clone(), flag: r.flag.clone() }).collect();
    let mut refused = (0usize, 0usize);
    for manifest in [v(&[]), v(&["listen"])] {
        for caller in vectors(SPELLINGS, 3) {
            let runner = blocked_flag_in(&runner_rules, &[], &manifest, &caller).map(|r| r.flag.clone());
            let proto = blocked_flag(&proto_rules, &[], &manifest, &caller).map(|r| r.flag.clone());
            assert_eq!(runner, proto, "exact: manifest {manifest:?} caller {caller:?}");
            refused.0 += usize::from(runner.is_some());
            let runner = normalized_blocked_flag_in(&runner_rules, &[], &manifest, &caller).map(|r| r.flag.clone());
            let proto = normalized_blocked_flag(&proto_rules, &[], &manifest, &caller).map(|r| r.flag.clone());
            assert_eq!(runner, proto, "normalized: manifest {manifest:?} caller {caller:?}");
            refused.1 += usize::from(runner.is_some());
        }
    }
    assert!(refused.0 > 0 && refused.1 > 0, "{refused:?}");
    // The line-terminated exact spellings, and the multi-line values.
    for word in ["--webhook\u{2028}x", "--webhook\n", "--WEBHOOK\r=1"] {
        assert!(blocked_flag(&proto_rules, &[], &[], &v(&[word])).is_some(), "{word:?}");
    }
    for word in ["--body=a\nb", "-m\"a\nb\"", "-- comment\nSELECT 1", "--web-\nhook", "--web_hook"] {
        assert!(blocked_flag(&proto_rules, &[], &[], &v(&["listen", word])).is_none(), "{word:?}: the exact rule");
    }
    for word in ["--web-\nhook", "--webHook", "--web_hook=x", "--\u{fb06}ream"] {
        assert!(normalized_blocked_flag(&proto_rules, &[], &[], &v(&[word])).is_some(), "{word:?}");
    }
    for word in ["--L", "--L=x", "--L\u{2029}x"] {
        assert!(normalized_blocked_flag(&proto_rules, &[], &[], &v(&["listen", word])).is_some(), "{word:?}");
        assert!(normalized_blocked_flag(&proto_rules, &[], &[], &v(&["send", word])).is_none(), "{word:?}: scoped to `listen`");
    }
    for word in ["--l", "--body=a\nb", "-m\"a\nb\"", "-- comment\nSELECT 1"] {
        assert!(normalized_blocked_flag(&proto_rules, &[], &[], &v(&["listen", word])).is_none(), "{word:?}");
    }
}

/// `itm_01MA4B25S8WFJA0Y9SV90ZRPDC` (`waves/active` #25548): the runner,
/// the hub's `plan_run` (the runner's `blocked_prefix_in` and proto's
/// `blocked_flag`) and the node (proto's `blocked_prefix` and
/// `blocked_flag`) read a flag taking many values alike, and all refuse
/// what hides behind it.
#[test]
fn the_runner_hub_and_node_refuse_what_hides_behind_a_flag_taking_many_values() {
    let blocked = vec![v(&["migrate"]), v(&["unpublish"]), v(&["listen"]), v(&["auth", "token"]), v(&["extension", "install"])];
    let runner_rules = vec![BlockedFlag { subcommand: Some(v(&["alias", "set"])), flag: "--shell".into(), tier: None }];
    let proto_rules: Vec<BlockedFlagRule> = runner_rules.iter().map(|r| BlockedFlagRule { subcommand: r.subcommand.clone(), flag: r.flag.clone() }).collect();
    let none: Vec<String> = Vec::new();
    let refused: &[&[&str]] = &[
        &["-f", "F", "F", "--dir", "/repo", "migrate"],
        &["-f", "F", "F", "-v", "migrate"],
        &["-f", "F", "F", "--dry-run", "unpublish", "-r", "/repo"],
        &["-f", "", "F", "migrate"],
        &["-f", "-", "F", "migrate"],
        &["-f", "F", "--dir=/repo", "F2", "migrate"],
        &["--pair", "a", "b", "listen"],
        &["--pair", "--x=1", "b", "listen"],
        &["--", "a", "b", "listen"],
        &["auth", "--pair", "a", "b", "token"],
        &["extension", "--pair", "a", "b", "install"],
        // A value given with `=` closes nothing (click `nargs=N`, yargs arrays).
        &["--pair=a", "b", "listen"],
        &["-p=a", "b", "listen"],
        &["-vp=a", "b", "--k=1", "listen"],
        &["--format=json", "pr", "list", "--search", "listen"],
        &["--output=-", "file", "listen"],
        &["auth", "--format=json", "x", "token"],
    ];
    for caller in refused {
        let caller = v(caller);
        let runner = blocked_prefix_in(&blocked, &none, &none, &caller);
        assert!(runner.is_some(), "{caller:?}");
        assert_eq!(runner, blocked_prefix(&blocked, &none, &none, &caller), "{caller:?}");
        // Behind a profile's own flag and a manifest's trailing bare flag too.
        let fixed = v(&["--profile", "work"]);
        let manifest = v(&["--no-color"]);
        assert!(blocked_prefix_in(&blocked, &fixed, &manifest, &caller).is_some(), "{caller:?}");
        assert_eq!(blocked_prefix_in(&blocked, &fixed, &manifest, &caller), blocked_prefix(&blocked, &fixed, &manifest, &caller));
    }
    let flagged = v(&["--pair", "a", "b", "alias", "set", "x", "y", "--shell"]);
    assert!(blocked_flag_in(&runner_rules, &none, &none, &flagged).is_some());
    assert!(blocked_flag(&proto_rules, &none, &none, &flagged).is_some());
    for benign in [&["pr", "list", "--search", "listen"][..], &["rides", "status", "--json"], &["pr", "list", "--format=json", "--search", "listen"], &["pr", "list", "--pair=a", "b", "listen"], &["", "rides", "listen"], &["pr", "--", "listen"]] {
        let caller = v(benign);
        assert_eq!(blocked_prefix_in(&blocked, &none, &none, &caller), None, "{caller:?}");
        assert_eq!(blocked_prefix(&blocked, &none, &none, &caller), None, "{caller:?}");
    }
    assert_eq!(blocked_prefix_in(&blocked, &none, &v(&["--no-color"]), &v(&["rides", "listen"])), None);
    assert_eq!(blocked_prefix_in(&blocked, &v(&["--profile", "listen"]), &none, &v(&["pr", "list"])), None);
}

#[test]
fn the_proto_tier_rule_agrees_with_b07s_runtime() {
    use pill_plugin::integration::{CapabilityTier as Level, TierSubcommands};
    use pill_proto::CapabilityTier as Tier;
    let lists = |options: &[Option<Vec<Vec<String>>>]| options.to_vec();
    let read_only = lists(&[None, Some(vec![v(&["status"])]), Some(vec![v(&["session", "start"]), v(&["read"])])]);
    let standard = lists(&[None, Some(vec![v(&["click"])])]);
    let admin = lists(&[None, Some(vec![v(&["status"]), v(&["click"])])]);
    let callers = vectors(&["status", "session", "start", "read", "click", "--flag=x", "-f=x", "--flag", "--", "-", "STATUS"], 3);
    let mut manifest = helper_manifest();
    let mut checked = 0usize;
    for r in &read_only {
        for st in &standard {
            for a in &admin {
                manifest.runtime.tier_subcommands = Some(TierSubcommands { read_only: r.clone(), standard: st.clone(), admin: a.clone() });
                let rules = IntegrationTierRules { read_only: r.clone(), standard: st.clone(), admin: a.clone() };
                for (level, tier) in [(Level::ReadOnly, Tier::ReadOnly), (Level::Standard, Tier::Standard), (Level::Admin, Tier::Admin)] {
                    for caller in &callers {
                        let b07 = manifest.runtime.tier_allows(level, caller);
                        // A read-only sign-in: the hub's one rule more never applies.
                        assert_eq!(tier_allows(&rules, tier, Tier::ReadOnly, caller).is_ok(), b07, "{rules:?} {tier:?} {caller:?}");
                        // Any other sign-in: the same, but for a read-only grant
                        // with no read-only list, which the hub refuses.
                        let hub = tier_allows(&rules, tier, Tier::Admin, caller).is_ok();
                        if tier == Tier::ReadOnly && r.is_none() {
                            assert!(!hub && b07, "{caller:?}");
                        } else {
                            assert_eq!(hub, b07, "{rules:?} {tier:?} {caller:?}");
                        }
                        checked += 1;
                    }
                }
            }
        }
    }
    assert!(checked > 10_000, "{checked}");
    // `itm_01MA6QHKP3F6RWJ1N98G6AJCJV`: both refuse any leading flag, `=` or not.
    manifest.runtime.tier_subcommands = Some(TierSubcommands { read_only: Some(vec![v(&["status"])]), standard: None, admin: None });
    let rules = IntegrationTierRules { read_only: Some(vec![v(&["status"])]), standard: None, admin: None };
    for caller in [&["--pair=a", "status", "listen"][..], &["-p=a", "status", "listen"], &["--arr=a", "status", "--k=1", "listen"], &["--flag=x", "status"]] {
        assert!(!manifest.runtime.tier_allows(Level::ReadOnly, &v(caller)), "{caller:?}");
        assert!(tier_allows(&rules, Tier::ReadOnly, Tier::ReadOnly, &v(caller)).is_err(), "{caller:?}");
    }
    assert!(manifest.runtime.tier_allows(Level::ReadOnly, &v(&["status", "--flag=x"])));
    assert!(tier_allows(&rules, Tier::ReadOnly, Tier::ReadOnly, &v(&["status", "--flag=x"])).is_ok());
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("pill-a3b-{label}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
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

fn helper_manifest() -> IntegrationManifest {
    IntegrationManifest::from_value(json!({
        "spec": 1,
        "id": "dev.example.helper",
        "name": "Helper",
        "version": "1.0.0",
        "kind": "integration",
        "publisher": "Example",
        "icon": "icon.svg",
        "summary": "A helper with a setup of its own",
        "category": "software_cloud",
        "tier": "custom",
        "license": "Apache-2.0",
        "runtime": {
            "mode": "cli",
            "command": "echo",
            "blocked_subcommands": [["daemon", "pair"], ["daemon", "revoke"]],
            "blocked_flags": [{ "flag": "--all" }],
            "os_support": ["macos", "linux"],
            "execution_locality": "any_node",
            "capability_tiers": ["read_only", "standard"]
        },
        "profiles": { "multi_profile": true, "isolation": "xdg_env", "default_profile": "work" },
        "auth": { "flow": "none" },
        "agent_hints": { "summary_line": "A helper.", "capability_tags": ["helper"], "quick_examples": [], "safety_notes": [] }
    }))
    .expect("parses")
}

#[cfg(unix)]
#[tokio::test]
async fn setup_steps_bypass_both_blocked_lists_and_agents_never_do() {
    let manifest = helper_manifest();
    let program = echo();
    let root = TempDir::new("setup");
    let profile = ProfileId::parse("work").unwrap();
    let secrets = BTreeMap::new();
    for (argv, blocked) in [(v(&["daemon", "pair"]), "blocked"), (v(&["daemon", "revoke", "--all"]), "blocked")] {
        let request = || ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
        let refused = exec_integration(request()).await.unwrap_err();
        assert!(matches!(refused, RunnerError::Blocked { .. } | RunnerError::BlockedFlag { .. }), "an agent's call is refused: {refused}");
        assert!(refused.to_string().contains(blocked), "{refused}");
        let ran = exec_setup_step(request()).await.unwrap();
        assert_eq!(ran.stdout_text().trim(), argv.join(" "), "the host's own setup step runs");
    }
    // `auth.login_args` blocked for agents (`["login"]`, `--authType`):
    // the host's own login still runs (`#11809`).
    let mut login_manifest = helper_manifest();
    login_manifest.runtime.blocked_subcommands.push(v(&["login"]));
    login_manifest.runtime.blocked_flags.push(BlockedFlag { subcommand: None, flag: "--authType".into(), tier: None });
    let login = v(&["login", "--authType", "deviceCode"]);
    let request = || ExecRequest { manifest: &login_manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &login, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
    assert!(matches!(exec_integration(request()).await, Err(RunnerError::Blocked { .. })), "an agent never logs in");
    assert_eq!(exec_setup_step(request()).await.unwrap().stdout_text().trim(), "login --authType deviceCode");
    // The flag alone, outside any blocked subcommand.
    let argv = v(&["session", "stop", "--all"]);
    let request = ExecRequest { manifest: &manifest, program: &program, profiles_root: root.path(), profile: &profile, secrets: &secrets, argv: &argv, timeout_ms: 5_000, max_output_bytes: 1024, cwd: None, package_dir: None };
    assert!(matches!(exec_integration(request).await, Err(RunnerError::BlockedFlag { .. })));
}
