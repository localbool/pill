//! A release bundle's built-in plugins: the Sendblue, Linq, Photon, WhatsApp
//! and Telegram packages, copied into `plugins/<dir>` of a bundle laid out
//! as Deploy #1 ships one (`bin/pill-hub`, `bin/pill-sendblue`,
//! `bin/pill-linq`, `bin/pill-photon`, `bin/pill-whatsapp`,
//! `bin/pill-telegram`, `plugins/<dir>/pill-plugin.json`), are installed by
//! the hub when `PILL_HUB_PLUGINS` names that folder, and every one of them
//! is offered in `channels.catalog`.
//!
//! Run with `cargo test -p pill-hub --test plugins built_in_plugins::`.

use crate::common;

use std::path::Path;
use std::time::Duration;

use common::*;
use serde_json::{json, Value};

fn rows(client: &mut Client, kind: &str) -> Vec<Value> {
    client.get("rows", json!({ "kind": kind })).as_array().cloned().unwrap_or_default().into_iter().map(|row| row["row"].clone()).collect()
}

/// Copies every built-in package of the repo's `plugins/` into
/// `bundle/plugins`, as the bundle build does.
fn stage(bundle: &Path) {
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    for entry in std::fs::read_dir(&from).unwrap().flatten() {
        let manifest = entry.path().join("pill-plugin.json");
        let Ok(text) = std::fs::read_to_string(&manifest) else { continue };
        let parsed: Value = serde_json::from_str(&text).unwrap();
        if parsed["built_in"] != json!(true) {
            continue;
        }
        let to = bundle.join("plugins").join(entry.file_name());
        std::fs::create_dir_all(&to).unwrap();
        std::fs::copy(&manifest, to.join("pill-plugin.json")).unwrap();
        let icon = parsed["icon"].as_str().unwrap();
        std::fs::copy(entry.path().join(icon), to.join(icon)).unwrap();
    }
    std::fs::create_dir_all(bundle.join("bin")).unwrap();
}

/// The channel plugins pill.dev ships: the folder each is packaged in, its
/// id and its name.
const BUILT_INS: &[(&str, &str, &str)] = &[
    ("sendblue", "dev.pill.sendblue", "iMessage (Sendblue)"),
    ("linq", "dev.pill.linq", "iMessage (Linq)"),
    ("photon", "dev.pill.photon", "iMessage (Photon)"),
    ("whatsapp", "dev.pill.whatsapp", "WhatsApp"),
    ("telegram", "dev.pill.telegram", "Telegram"),
];

/// The In-app channel's plugin: built into the hub, never packaged.
const IN_APP: &str = "dev.pill.inapp";

/// With no folder of packages at all, the In-app channel is still
/// installed and offered.
#[test]
fn the_in_app_channel_is_installed_without_any_package() {
    let scratch = Scratch::new("in-app-plugin");
    let hub = HubProcess::start(&scratch.dir, &[]);
    let mut client = hub.client();
    let plugin = wait("the In-app plugin row", Duration::from_secs(20), || rows(&mut client, "plugin").into_iter().find(|row| row["id"] == IN_APP));
    assert_eq!(plugin["name"], "In-app", "{plugin}");
    assert_eq!(plugin["source"]["kind"], "built_in", "{plugin}");
    let catalog = client.get("read", json!({ "name": "channels.catalog", "args": {} }));
    assert!(catalog["plugins"].as_array().unwrap_or_else(|| panic!("{catalog}")).iter().any(|p| p["id"] == IN_APP), "{catalog}");
}

#[test]
fn a_bundles_packaged_channel_plugins_are_installed_as_built_in() {
    let scratch = Scratch::new("built-in-plugins");
    let bundle = scratch.dir.join("bundle");
    stage(&bundle);
    for (dir, _, name) in BUILT_INS {
        assert!(bundle.join("plugins").join(dir).join("pill-plugin.json").is_file(), "the bundle carries the {name} manifest");
    }
    assert!(!bundle.join("plugins/template-channel").exists(), "only built-in packages are staged");
    let plugins = bundle.join("plugins").display().to_string();
    let hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_PLUGINS", &plugins)]);
    let mut client = hub.client();
    for (_, id, name) in BUILT_INS {
        let plugin = wait(&format!("the {name} plugin row"), Duration::from_secs(20), || rows(&mut client, "plugin").into_iter().find(|row| row["id"] == *id));
        assert_eq!(plugin["name"], *name, "{plugin}");
        assert_eq!(plugin["source"]["kind"], "built_in", "{plugin}");
    }
    // Every one is offered to add a channel with: the three iMessage
    // providers side by side, each by its provider.
    let catalog = client.get("read", json!({ "name": "channels.catalog", "args": {} }));
    let offered: Vec<(String, String, Value)> = catalog["plugins"].as_array().unwrap_or_else(|| panic!("{catalog}")).iter().map(|p| (p["id"].as_str().unwrap().to_owned(), p["name"].as_str().unwrap().to_owned(), p["via"].clone())).collect();
    let mut ids: Vec<&str> = offered.iter().map(|(id, _, _)| id.as_str()).collect();
    ids.sort_unstable();
    // The In-app channel is the hub's own, offered beside every package.
    let mut want: Vec<&str> = BUILT_INS.iter().map(|(_, id, _)| *id).chain([IN_APP]).collect();
    want.sort_unstable();
    assert_eq!(ids, want, "{catalog}");
    let in_app = catalog["plugins"].as_array().unwrap().iter().find(|p| p["id"] == IN_APP).unwrap();
    assert_eq!((in_app["name"].as_str(), in_app["built_in"].as_bool(), in_app["audience"].as_str()), (Some("In-app"), Some(true), Some("self_only")), "{in_app}");
    assert_eq!(in_app["summary"], "Text your assistant right inside Pill.", "{in_app}");
    assert_eq!((in_app["auth"].clone(), in_app["pairing"]["mode"].clone()), (json!([]), json!("none")), "{in_app}");
    for (id, via) in [("dev.pill.sendblue", "Sendblue"), ("dev.pill.linq", "Linq"), ("dev.pill.photon", "Photon")] {
        assert!(offered.contains(&(id.to_owned(), "iMessage".to_owned(), json!(via))), "{id}: {catalog}");
    }
    for (id, name) in [("dev.pill.whatsapp", "WhatsApp"), ("dev.pill.telegram", "Telegram")] {
        assert!(offered.contains(&(id.to_owned(), name.to_owned(), Value::Null)), "{id}: {catalog}");
    }
    // Each was installed cleanly: the whole log, not just its tail, has no
    // built-in the hub gave up on.
    let log = std::fs::read_to_string(scratch.dir.join("hub.log")).unwrap_or_else(|_| hub.log_tail());
    assert!(!log.contains("was not installed"), "{log}");
}
