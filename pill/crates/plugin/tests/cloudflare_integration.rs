//! Cloudflare (`dev.pill.cloudflare`, `cf` 1.4.0): its two ways to connect,
//! the check both are held to, what agents may never run, and its read-only
//! level. What `cf` itself did for each is in the integration's AUDIT.md.

use std::path::Path;

use pill_plugin::integration::{AuthFlow, CapabilityTier, IntegrationManifest};
use pill_plugin::runner::{check_blocked_arg_substrings, check_blocked_flags, check_blocked_flags_for_tier, check_blocked_subcommands, RunnerError};
use pill_proto::integrations_exec::expect_json_matches;

fn load() -> IntegrationManifest {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/cloudflare/pill-plugin.json");
    IntegrationManifest::from_json(&std::fs::read_to_string(path).expect("the manifest ships")).unwrap_or_else(|err| panic!("cloudflare: {err}"))
}

fn words(line: &str) -> Vec<String> {
    line.split(' ').map(str::to_owned).collect()
}

/// The read-only list, the `:file` block and `CF_DELEGATION` were each
/// checked against this release (AUDIT.md): a new pin needs them again.
#[test]
fn the_pin_is_the_release_the_audit_checked() {
    let manifest = load();
    assert_eq!(manifest.install.as_ref().and_then(|install| install.version.as_deref()), Some("1.4.0"));
    // Else a project's own `node_modules/cf` runs with the profile's sign-in.
    assert_eq!(manifest.runtime.env_overrides.get("CF_DELEGATION").map(String::as_str), Some("1"));
}

#[test]
fn it_connects_with_an_account_first_and_a_token_second() {
    let manifest = load();
    assert_eq!(manifest.check(None, true), Ok(()));
    let account = manifest.way(Some("oauth")).unwrap();
    assert_eq!(account.flow, AuthFlow::DeviceCode);
    // No callback server, no browser, nothing in the keychain, whose item
    // every profile would share.
    assert_eq!(account.login_args, words("auth login --device --no-browser --no-use-keyring --force"));
    assert_eq!(account.logout_args, words("auth logout"));
    assert!(account.secrets.is_empty());
    assert_eq!(manifest.runtime.env_overrides.get("CLOUDFLARE_AUTH_USE_KEYRING").map(String::as_str), Some("false"));
    let token = manifest.way(Some("api_token")).unwrap();
    assert_eq!(token.flow, AuthFlow::ApiKeyGuided);
    assert_eq!((token.secrets.len(), token.secrets[0].name.as_str(), token.secrets[0].env.as_str()), (1, "api_token", "CLOUDFLARE_API_TOKEN"), "as before there were two ways");
    assert_eq!(manifest.auth.providers.first().map(|way| way.id.as_str()), Some("oauth"));
    assert_eq!(manifest.way(None).unwrap().provider, Some("api_token"), "a profile from before keeps its token");
}

/// `cf auth whoami --json` exits 0 whatever it finds, and says
/// `authenticated: true` of any token set at all: only both fields prove one.
#[test]
fn the_check_fails_closed_on_every_answer_but_a_working_sign_in() {
    let manifest = load();
    for id in ["oauth", "api_token"] {
        let way = manifest.way(Some(id)).unwrap();
        assert_eq!(way.test_args, words("auth whoami --json"));
        let passes = |said: &str| expect_json_matches(said, way.test_json_match).is_ok();
        assert!(passes(r#"{"authenticated":true,"authSource":"x","tokenValid":true,"accounts":[],"profile":{"name":"default"}}"#));
        for said in [
            r#"{"authenticated":false,"error":"Not logged in","profile":{"name":"default","source":"default","overridden":false}}"#,
            r#"{"authenticated":true,"tokenValid":null,"accounts":[]}"#,
            r#"{"authenticated":true,"tokenValid":false,"accounts":[{"id":"a","name":"b"}]}"#,
            r#"{"authenticated":true,"tokenValid":"true"}"#,
            r#"{"authenticated":true}"#,
            r#"{"tokenValid":true}"#,
            "Authenticated",
            "",
        ] {
            assert!(!passes(said), "{id}: {said}");
        }
    }
}

#[test]
fn agents_never_change_the_sign_in_and_never_make_a_throwaway_account() {
    let manifest = load();
    for line in [
        "auth login", "auth login --no-device", "login", "LOGIN --device", "auth logout", "auth create work", "auth delete work", "auth activate work .", "auth deactivate", "--quiet auth login", "auth --quiet login", "self-update", "self-upgrade", "update", "tunnels run x", "access ssh", "dev",
    ] {
        assert!(matches!(check_blocked_subcommands(&manifest, &words(line)), Err(RunnerError::Blocked { .. })), "{line}");
    }
    for line in ["auth whoami --json", "auth scopes", "auth list", "whoami", "cli search login", "zones edit", "kv namespaces update x"] {
        assert!(check_blocked_subcommands(&manifest, &words(line)).is_ok(), "{line}");
    }
    // cf 1.3.0 reads any flag's value from a file as `--<flag>:file <path>`.
    for flag in ["--temporary-account", "--temporaryAccount", "--temporary-account=true", "--temporary-account:file t", "--temporary-account:file=t", "--temporaryAccount:file=t"] {
        for line in [format!("deploy {flag}"), format!("{flag} deploy")] {
            assert!(matches!(check_blocked_flags(&manifest, &words(&line)), Err(RunnerError::BlockedFlag { .. })), "{line}");
        }
    }
    // Local simulation starts a server of its own: not at read-only.
    for line in ["kv keys list --local", "kv keys list --local:file=t"] {
        assert!(check_blocked_flags_for_tier(&manifest, CapabilityTier::ReadOnly, &words(line)).is_err(), "{line}");
        assert!(check_blocked_flags_for_tier(&manifest, CapabilityTier::Standard, &words(line)).is_ok(), "{line}");
    }
}

/// `cf` 1.3.0's `--<flag>:file <path>` puts a file's contents in any flag,
/// and `--dry-run` prints them: the profile's own sign-in file, refresh token
/// and all. No level may use it, in any flag's name.
#[test]
fn no_flag_takes_its_value_from_a_file() {
    let manifest = load();
    let creds = "../../profiles/cloudflare/work/config/cloudflare/config/default.json";
    for line in [
        format!("zones list --name:file {creds} --dry-run"),
        format!("zones list --name:file={creds} --dry-run"),
        format!("dns records list --zone:file {creds} --dry-run"),
        format!("--zone:file {creds} dns records list"),
        format!("dns records create --content:file {creds} --dry-run"),
        format!("dns records create --body.content:file {creds}"),
        "zones list --name:FILE x".to_owned(),
        "zones list -- --name:file x".to_owned(),
    ] {
        let err = check_blocked_arg_substrings(&manifest, &words(&line)).unwrap_err();
        assert!(matches!(&err, RunnerError::BlockedArgSubstring { substring } if substring == ":file"), "{line}: {err}");
        assert!(!err.to_string().contains("default.json"), "the call is never said back: {err}");
    }
    for line in ["zones list --name example.com --dry-run", "dns records list --zone example.com", "pages deploy dist --file x", "kv keys put user:profile x", "r2 objects get bucket/files/a.txt", "auth whoami --json"] {
        assert!(check_blocked_arg_substrings(&manifest, &words(line)).is_ok(), "{line}");
    }
}

/// A run is given a caller's files, and none `cf` runs as code with the
/// profile's sign-in in reach (AUDIT.md, "Files given to a run"): the
/// owner's `block_js_configs`. No list of names holds `workers types
/// --config <any file>`, so that command is blocked.
#[test]
fn a_run_is_given_a_build_and_never_a_config_cf_runs_as_code() {
    use pill_proto::integrations_exec::exec_input_allowed;
    let manifest = load();
    assert!(manifest.runtime.allow_input_files());
    let allowed = |path: &str| exec_input_allowed(path, &manifest.runtime.blocked_input_files);
    for good in [".cloudflare/output", ".cloudflare/output/v1/config.json", ".cloudflare/output/v1/worker/package.json", "site/index.html", "dist/app.js", "wrangler.toml", "wrangler.jsonc", "secrets.json"] {
        assert_eq!(allowed(good), Ok(()), "{good}");
    }
    for ext in ["ts", "mts", "cts", "js", "mjs", "cjs"] {
        for bad in [format!("cloudflare.config.{ext}"), format!("sub/dir/cloudflare.config.{ext}"), format!("CloudFlare.Config.{}", ext.to_uppercase())] {
            assert!(allowed(&bad).is_err(), "{bad}");
        }
    }
    for bad in ["package.json", "Package.JSON", ".git/config", ".npmrc", "bunfig.toml", ".env", ".env.local"] {
        assert!(allowed(bad).is_err(), "{bad}");
    }
    for line in ["workers types -c notes.ts", "workers types --config=notes.ts", "workers types --c=notes.ts", "workers types", "--quiet workers types -c x", "WORKERS types -cx.ts"] {
        assert!(matches!(check_blocked_subcommands(&manifest, &words(line)), Err(RunnerError::Blocked { .. })), "{line}");
    }
    for line in ["deploy --prebuilt", "workers versions create --prebuilt", "workers deployments list --worker types"] {
        assert!(check_blocked_subcommands(&manifest, &words(line)).is_ok(), "{line}");
    }
    let notes = manifest.agent_hints.safety_notes.join(" ");
    assert!(notes.contains("--prebuilt") && notes.contains(".cloudflare/output") && !notes.contains("[\"cloudflare.config.ts\""), "agents are sent to the build, never to give the config: {notes}");
}

/// A token an agent made would be printed into its thread and outlive the
/// profile's sign-out: none is made, rolled or changed, at any level.
#[test]
fn agents_never_make_roll_or_change_an_api_token() {
    let manifest = load();
    for whose in ["accounts", "user"] {
        for does in ["create", "roll", "update"] {
            for line in [format!("{whose} tokens {does}"), format!("{whose} tokens {does} --name x"), format!("--quiet {whose} tokens {does} x"), format!("{whose} TOKENS {does}"), format!("{whose} --quiet tokens {does}")] {
                assert!(matches!(check_blocked_subcommands(&manifest, &words(&line)), Err(RunnerError::Blocked { .. })), "{line}");
            }
        }
        for does in ["list", "get x", "verify", "permission-groups list"] {
            assert!(check_blocked_subcommands(&manifest, &words(&format!("{whose} tokens {does}"))).is_ok(), "{whose} tokens {does}");
        }
    }
}

#[test]
fn read_only_runs_what_reads_and_nothing_that_writes_or_gives_a_credential() {
    let manifest = load();
    let runs = |line: &str| manifest.runtime.tier_allows(CapabilityTier::ReadOnly, &words(line));
    for line in [
        "auth whoami --json", "whoami", "cli search dns", "docs search workers", "schema dns records create", "zones list", "zones get --zone example.com", "dns records list --zone example.com", "dns records export", "r2 objects list", "d1 list", "kv keys list",
        "workers deployments list", "workers deployments get", "workers secrets list", "builds logs", "pages deployments history logs get", "tunnels list", "rulesets list",
    ] {
        assert!(runs(line), "{line}");
    }
    for line in [
        // Writes.
        "zones create", "zones delete", "dns records create", "dns records import", "cache purge", "workers delete x", "workers secrets update", "deploy", "pages deploy", "kv keys put", "r2 objects delete", "tunnels create", "rulesets replace", "auth", "zones", "d1",
        // Any SQL, writes with it.
        "d1 query", "d1 raw", "d1 migrations apply", "d1 migrations list",
        // Reads that give a credential.
        "tunnels token get", "turnstile widgets get", "dns zone-transfers tsigs get", "stream keys list", "stream live-inputs get", "images keys list", "logpush account-jobs get", "builds deploy-hooks list", "accounts tokens create", "user tokens create",
        // Reads that give environment variables, header values, recorded
        // changes or application data.
        "pages list", "pages get", "pages deployments list", "pages deployments get", "workers list", "workers get", "workers versions list", "workers versions get", "builds list", "builds get", "rulesets get", "rulesets entrypoint get", "audit-logs list", "workflows instances get", "kv keys get", "r2 objects get",
        // A flag first hides the subcommand.
        "--zone x zones list",
    ] {
        assert!(!runs(line), "{line}");
    }
    let listed = manifest.runtime.tier_subcommands.as_ref().and_then(|levels| levels.given(CapabilityTier::ReadOnly)).unwrap();
    assert_eq!(listed.len(), 63, "each read against cf's own list and Cloudflare's schema (AUDIT.md)");
    // The last word of each is a read's: a write added here by mistake says so.
    for prefix in listed {
        let last = prefix.last().unwrap().as_str();
        assert!(matches!(last, "list" | "list-all" | "get" | "whoami" | "scopes" | "search" | "schema" | "verify" | "export" | "logs"), "{prefix:?}");
    }
    // The rest is Standard's and Admin's, held by `blocked_subcommands` alone.
    assert!(manifest.runtime.tier_allows(CapabilityTier::Standard, &words("dns records create")));
}
