//! Wave AMN-1b (`waves/active` #20904, wiki
//! `architecture/agent-managed-cloud-nodes`): `profiles.secret_config_file`
//! as the Rust validator reads and renders it, and Contabo (`dev.pill.contabo`,
//! `cntb`), the built-in that reads its credentials from a config file alone.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use pill_plugin::integration::{IntegrationManifest, SecretConfigSource};
use pill_plugin::runner::{check_blocked_flags, check_blocked_subcommands};
use pill_proto::integrations_exec::{secret_config_spec_check, SecretConfigFileSpec, SecretConfigFormat, SecretConfigValue};
use serde_json::{json, Value};

fn pill_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn contabo_raw() -> Value {
    let path = pill_dir().join("plugins/integrations/contabo/pill-plugin.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn contabo() -> IntegrationManifest {
    IntegrationManifest::from_value(contabo_raw()).unwrap()
}

fn strings(words: &[&str]) -> Vec<String> {
    words.iter().map(|w| w.to_string()).collect()
}

fn fields(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
}

/// What the validator says of Contabo with `change` made: read, then checked
/// as a package pill ships.
fn verdict(change: impl Fn(&mut Value)) -> Result<(), String> {
    let mut raw = contabo_raw();
    change(&mut raw);
    IntegrationManifest::from_value(raw)?.check(None, true).map_err(|wrong| wrong.join("; "))
}

fn refused(change: impl Fn(&mut Value), why: &str) {
    let said = verdict(change).expect_err(why);
    assert!(said.contains(why), "{why}: {said}");
}

#[test]
fn contabo_validates_and_names_its_file() {
    let manifest = contabo();
    assert_eq!(manifest.check(Some(&pill_dir().join("plugins/integrations/contabo")), true), Ok(()));
    assert_eq!((manifest.id.as_str(), manifest.name.as_str(), manifest.binary_name.as_deref()), ("dev.pill.contabo", "Contabo", Some("cntb")));
    assert_eq!(manifest.aliases, strings(&["cntb"]));
    let install = manifest.install.as_ref().unwrap();
    assert!(install.no_auto_update);
    let config = manifest.profiles.as_ref().and_then(|profiles| profiles.secret_config_file.as_ref()).expect("a secret config file");
    assert_eq!((config.flag.as_str(), config.format), ("--config", SecretConfigFormat::Yaml));
    assert_eq!(config.entries.get("oauth2-client-secret"), Some(&SecretConfigSource::Secret("client_secret".into())));
    assert_eq!(config.entries.get("oauth2-clientid"), Some(&SecretConfigSource::Field("client_id".into())));
    assert_eq!(manifest.secret_config_secret_envs(), BTreeSet::from(["CNTB_OAUTH2_CLIENT_SECRET".to_owned(), "CNTB_OAUTH2_PASSWORD".to_owned()]));
    assert!(manifest.runtime.proxy_allowed.is_none(), "kept to the owner's switch");
    assert_eq!(manifest.permissions.network, strings(&["api.contabo.com", "auth.contabo.com"]));
    // Its fields reach cntb through the file alone, never a variable.
    let way = manifest.way(None).unwrap();
    assert!(way.fields.iter().all(|field| field.env.is_none()));
}

/// The hub's plan of the file: each secret by its variable alone, each
/// field by the profile's own value; a field with no value yet left out,
/// and nothing at all from another manifest.
#[test]
fn the_file_is_rendered_from_names_and_the_profiles_own_values() {
    let manifest = contabo();
    let spec = manifest.render_secret_config_file(None, &fields(&[("client_id", "INT-1234567"), ("api_user", "ops@example.com")])).unwrap().expect("a file");
    let want = SecretConfigFileSpec {
        flag: "--config".into(),
        format: SecretConfigFormat::Yaml,
        entries: [
            ("oauth2-client-secret".to_owned(), SecretConfigValue::SecretEnv("CNTB_OAUTH2_CLIENT_SECRET".into())),
            ("oauth2-clientid".to_owned(), SecretConfigValue::Literal("INT-1234567".into())),
            ("oauth2-password".to_owned(), SecretConfigValue::SecretEnv("CNTB_OAUTH2_PASSWORD".into())),
            ("oauth2-user".to_owned(), SecretConfigValue::Literal("ops@example.com".into())),
        ]
        .into(),
    };
    assert_eq!(spec, want);
    let secret_envs: Vec<String> = manifest.secret_envs().into_iter().collect();
    assert_eq!(secret_config_spec_check(&spec, &secret_envs, &[]), Ok(()), "the node takes what the hub plans");
    // Before the member has typed anything: the secrets alone.
    let bare = manifest.render_secret_config_file(None, &BTreeMap::new()).unwrap().unwrap();
    assert_eq!(bare.entries.len(), 2);
    assert!(bare.entries.values().all(|value| matches!(value, SecretConfigValue::SecretEnv(_))));
    // A value that could split a line is refused, never written.
    assert!(manifest.render_secret_config_file(None, &fields(&[("client_id", "a\nb")])).is_err());
    // A manifest that names none has none.
    let mut plain = contabo_raw();
    plain["profiles"].as_object_mut().unwrap().remove("secret_config_file");
    let plain = IntegrationManifest::from_value(plain).unwrap();
    assert_eq!(plain.render_secret_config_file(None, &BTreeMap::new()), Ok(None));
    assert!(plain.secret_config_secret_envs().is_empty());
}

/// A way in that keeps none of the file's secrets refuses the run: it is
/// never run without its file.
#[test]
fn a_way_in_with_none_of_its_secrets_fails_closed() {
    let mut raw = contabo_raw();
    let auth = raw["auth"].take();
    let mut contabo_way = auth.clone();
    contabo_way["id"] = json!("contabo");
    contabo_way["name"] = json!("Contabo");
    let mut other = json!({ "id": "other", "name": "Other", "flow": "api_key_guided", "secrets": [{ "name": "token", "env": "CNTB_OTHER_TOKEN", "label": "Token" }], "test_args": ["get", "instances"] });
    other["fields"] = auth["fields"].clone();
    raw["auth"] = json!({ "providers": [contabo_way, other] });
    let manifest = IntegrationManifest::from_value(raw).unwrap();
    assert!(manifest.render_secret_config_file(Some("contabo"), &BTreeMap::new()).unwrap().is_some());
    let why = manifest.render_secret_config_file(Some("other"), &BTreeMap::new()).unwrap_err();
    assert!(why.contains("keeps none of its secrets"), "{why}");
    assert!(manifest.render_secret_config_file(None, &BTreeMap::new()).is_err(), "no way named of two");
}

#[test]
fn the_validator_refuses_each_bad_file_for_its_own_reason() {
    fn file(m: &mut Value) -> &mut Value {
        &mut m["profiles"]["secret_config_file"]
    }
    refused(|m| m["runtime"]["blocked_flags"].as_array_mut().unwrap().retain(|entry| entry["flag"] != "--config"), "not in runtime.blocked_flags");
    refused(
        |m| {
            m["runtime"]["blocked_flags"].as_array_mut().unwrap().retain(|entry| entry["flag"] != "--config");
            m["runtime"]["blocked_flags"].as_array_mut().unwrap().push(json!({ "flag": "--config", "subcommand": ["get"] }));
        },
        "not in runtime.blocked_flags for every subcommand",
    );
    refused(
        |m| {
            m["runtime"]["capability_tiers"] = json!(["read_only", "standard"]);
            for entry in m["runtime"]["blocked_flags"].as_array_mut().unwrap() {
                if entry["flag"] == "--config" {
                    entry["tier"] = json!("read_only");
                }
            }
        },
        "for every subcommand and level",
    );
    refused(|m| file(m)["flag"] = json!("--config/x"), "is not a flag");
    refused(|m| file(m)["flag"] = json!("-cc"), "not a config file flag");
    refused(
        |m| {
            m["profiles"]["isolation"] = json!("config_dir_flag");
            m["profiles"]["config_dir_flag"] = json!("--config=");
        },
        "is profiles.config_dir_flag too",
    );
    refused(
        |m| {
            m["profiles"]["isolation"] = json!("profile_flag");
            m["profiles"]["profile_flag"] = json!("--config");
        },
        "is profiles.profile_flag too",
    );
    refused(|m| m["profiles"]["arg_bindings"] = json!([{ "subcommand": ["get", "instances"], "flag": "--config", "field": "client_id" }]), "a profiles.arg_bindings flag too");
    refused(|m| m["runtime"]["args"] = json!(["--CONFIG=/etc/cntb.yaml"]), "passed by runtime.args too");
    refused(|m| file(m)["entries"] = json!({}), "1 to 32");
    refused(
        |m| {
            let many: serde_json::Map<String, Value> = (0..33).map(|i| (format!("k{i}"), json!({ "secret": "client_secret" }))).collect();
            file(m)["entries"] = Value::Object(many);
        },
        "1 to 32",
    );
    refused(|m| file(m)["entries"]["oauth2.password"] = json!({ "secret": "api_password" }), "not a config file key");
    refused(|m| file(m)["entries"]["OAUTH2-USER"] = json!({ "field": "api_user" }), "another key in another case");
    refused(|m| file(m)["entries"] = json!({ "oauth2-user": { "field": "api_user" } }), "names no secret");
    refused(|m| file(m)["entries"]["x"] = json!({ "secret": "token" }), "is not one of auth.secrets");
    refused(|m| file(m)["entries"]["x"] = json!({ "secret": "Client_Secret" }), "is not snake_case");
    refused(
        |m| {
            m["auth"]["secrets"][1]["kind"] = json!("file");
        },
        "is kept as a file",
    );
    refused(|m| file(m)["entries"]["x"] = json!({ "field": "region" }), "is no field, port or preset");
    refused(|m| file(m)["entries"]["x"] = json!({ "field": "client_secret" }), "is a secret: name it as secret");
    // Step 4 (Review 1 M1): the owner's own steps never pass the flag, the
    // tool keeping the last value it is given.
    for (list, words) in [("test_args", json!(["get", "instances", "--config", "/tmp/x.yaml"])), ("login_args", json!(["--CONFIG=/tmp/x.yaml", "get", "instances"])), ("logout_args", json!(["get", "--", "--config", "x"])), ("test_cleanup_args", json!(["get", "instances", "--config=x"]))] {
        refused(|m| m["auth"][list] = words.clone(), &format!("is passed by auth.{list} too"));
    }
    // A secret kept as a file under any way in, never hidden behind a text
    // one of the same name under another.
    refused(
        |m| {
            let auth = m["auth"].take();
            let mut text = auth.clone();
            text["id"] = json!("text");
            text["name"] = json!("Text");
            let mut filed = auth.clone();
            filed["id"] = json!("filed");
            filed["name"] = json!("Filed");
            filed["secrets"][1]["kind"] = json!("file");
            m["auth"] = json!({ "providers": [text, filed] });
        },
        "is kept as a file",
    );
    // Read as JSON first: an unknown key, or a source of two kinds.
    assert!(verdict(|m| file(m)["path"] = json!("x")).is_err());
    assert!(verdict(|m| file(m)["entries"]["oauth2-password"] = json!({ "secret": "api_password", "field": "api_user" })).is_err());
    assert!(verdict(|m| file(m)["entries"]["oauth2-password"] = json!({ "env": "CNTB_OAUTH2_PASSWORD" })).is_err());
    // A remote MCP server runs no program.
    let remote = json!({
        "spec": 1, "id": "dev.example.remote", "name": "Remote", "version": "1.0.0", "kind": "integration", "publisher": "Example", "icon": "icon.svg",
        "category": "files_documents", "tier": "custom", "license": "MIT",
        "runtime": { "mode": "remote_mcp", "remote_mcp_url": "https://mcp.example.com/mcp", "os_support": ["macos", "linux"], "execution_locality": "hub_direct", "blocked_flags": [{ "flag": "--config" }] },
        "profiles": { "multi_profile": false, "isolation": "xdg_env", "secret_config_file": { "flag": "--config", "entries": { "token": { "secret": "token" } } } },
        "auth": { "flow": "api_key_guided", "secrets": [{ "name": "token", "env": "EXAMPLE_TOKEN", "label": "Token" }] },
        "agent_hints": { "summary_line": "Example's hosted MCP server." }
    });
    let said = IntegrationManifest::from_value(remote).map(|manifest| manifest.check(None, false).map_err(|wrong| wrong.join("; "))).unwrap().unwrap_err();
    assert!(said.contains("a remote MCP server runs no program to give a file to"), "{said}");
}

/// What a caller may never pass to cntb, as the audit names it, and what
/// agents run every day.
#[test]
fn contabo_refuses_what_its_audit_names_and_runs_the_rest() {
    let manifest = contabo();
    for call in [
        &["--config", "/tmp/other.yaml", "get", "instances"][..],
        &["get", "instances", "--config=/tmp/other.yaml"],
        &["--api", "https://evil.example", "get", "instances"],
        &["get", "instances", "--oauth2-tokenurl=https://evil.example/token"],
        &["--oauth2-clientid", "x", "get", "instances"],
        &["--oauth2-client-secret=x", "get", "instances"],
        &["--oauth2-user", "x", "get", "instances"],
        &["--oauth2-password", "x", "get", "instances"],
        &["--debug", "debug", "get", "instances"],
        &["get", "instances", "--debug=trace"],
        &["-d", "trace", "get", "instances"],
        &["get", "instances", "-dtrace"],
        &["config", "set-credentials"],
        &["config", "set-debug-level", "--debug", "trace"],
        &["completion", "bash"],
        &["edit", "instance", "12345"],
        &["edit", "secret", "21"],
        // Step 4 (Review 1 P1-1, P2-1): a rotated client secret, S3 keys,
        // and files read or written on this machine.
        &["generateSecret", "user"],
        &["-o", "json", "generatesecret", "user"],
        &["get", "user-credentials", "--userId", "u1", "--storageId", "s1"],
        &["regenerate", "user-credentials", "u1"],
        &["get", "object", "--storageId", "s1", "--bucket", "b", "--path", "x"],
        &["create", "object", "--storageId", "s1", "--bucket", "b", "--path", "/etc"],
        &["--output", "json", "create", "object", "--path", "/Users/me/.ssh"],
    ] {
        let argv = strings(call);
        assert!(check_blocked_subcommands(&manifest, &argv).is_err() || check_blocked_flags(&manifest, &argv).is_err(), "{argv:?} is refused");
    }
    for call in [
        &["get", "instances", "-o", "json"][..],
        &["get", "instance", "12345", "-o", "json"],
        &["get", "images", "-o", "json"],
        &["create", "secret", "--name", "pill-node-web", "--type", "ssh", "--value", "ssh-ed25519 AAAA pill-node-web"],
        &["create", "instance", "--imageId", "afecbb85-e2fc-46f0-9684-b46b1faf00bb", "--productId", "V45", "--region", "EU", "--period", "1", "--displayName", "pill-node-web", "--defaultUser", "root", "--sshKeys", "123", "--userData", "#cloud-config\\npackages: [git]"],
        &["create", "firewall", "--name", "pill-node-web", "--status", "active", "--rules", "{\"inbound\":[]}"],
        &["assign", "firewall", "6bf66896-76db-4e32-9631-a77d3dc1c7f3", "12345"],
        &["cancel", "instance", "12345"],
        &["delete", "secret", "21"],
        &["update", "firewall-rules", "6bf66896", "--rules", "{\"inbound\":[]}"],
        &["get", "objects", "--storageId", "s1", "--bucket", "b"],
        &["get", "buckets", "--storageId", "s1"],
        &["get", "users"],
        &["resetPassword", "user", "u1"],
    ] {
        let argv = strings(call);
        assert!(check_blocked_subcommands(&manifest, &argv).is_ok() && check_blocked_flags(&manifest, &argv).is_ok(), "{argv:?} runs");
    }
    // Its own sign-in check, the hint's quick examples and every step's
    // command pass too.
    let test_args = manifest.way(None).unwrap().test_args.to_vec();
    assert!(check_blocked_flags(&manifest, &test_args).is_ok() && check_blocked_subcommands(&manifest, &test_args).is_ok());
}
