//! Built-in address fields whose format rule refuses a port the hub would
//! refuse, and Better Stack's hosted install.
//!
//! - Argo CD, Jira, Confluence and Splunk take ports 1 to 65535 only, so the
//!   sheet refuses `:0` before the hub does.
//! - Better Stack names its hosted install like every other hosted server.
//!
//! The setup checks themselves are pinned beside each integration's other
//! facts: Nextcloud Files' MCP read in `nextcloud_files_integration.rs`,
//! Shopify's `--no-input` in `integration_manifest.rs`.

use std::path::Path;

use pill_plugin::installer::InstallStrategy;
use pill_plugin::integration::IntegrationManifest;
use regex::Regex;

fn built_in(id: &str) -> IntegrationManifest {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations").join(id).join("pill-plugin.json");
    let manifest: IntegrationManifest = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap_or_else(|why| panic!("{id}: {why}"));
    assert_eq!(manifest.check(None, true), Ok(()), "{id}");
    manifest
}

/// Each field's rule as the hub and the sheet match it: whole (`^(?:…)$`).
fn field_rule(id: &str, field: &str) -> Regex {
    let manifest = built_in(id);
    let way = manifest.auth.ways().pop().expect("one way in");
    let pattern = way.fields.iter().find(|f| f.name == field).and_then(|f| f.pattern.clone()).unwrap_or_else(|| panic!("{id}.{field} has a pattern"));
    Regex::new(&format!("^(?:{pattern})$")).unwrap()
}

/// An address field's value with a port (`""` for none) put in its place.
type WithPort<'a> = &'a dyn Fn(&str) -> String;

#[test]
fn address_fields_take_ports_one_to_65535() {
    let host = |port: &str| format!("ci.example.com{port}");
    let splunk = |port: &str| format!("https://acme.splunkcloud.com{port}/services/mcp");
    let cases: [(&str, &str, WithPort); 4] = [("argocd", "server", &host), ("jira", "site", &host), ("confluence", "site", &host), ("splunk", "endpoint", &splunk)];
    for (id, field, value) in cases {
        let rule = field_rule(id, field);
        for port in ["", ":1", ":80", ":443", ":8443", ":9999", ":10000", ":59999", ":64999", ":65499", ":65529", ":65535"] {
            assert!(rule.is_match(&value(port)), "{id}.{field} takes {:?}", value(port));
        }
        for port in [":0", ":00", ":080", ":65536", ":65540", ":65600", ":66000", ":70000", ":99999", ":100000", ":", ":x"] {
            assert!(!rule.is_match(&value(port)), "{id}.{field} refuses {:?}", value(port));
        }
    }
}

#[test]
fn better_stack_names_its_hosted_install() {
    let install = built_in("better-stack").install.expect("an install block");
    assert_eq!(install.strategy, InstallStrategy::RemoteMcp);
    assert!(install.no_auto_update && install.version.is_none() && install.download_urls.is_empty() && install.package_spec.is_none());
}
