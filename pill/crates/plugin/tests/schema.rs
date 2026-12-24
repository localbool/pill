//! The JSON Schema in docs/plugins says what the manifest's types say:
//! the same fields, the same names for every kind, and every package
//! shipped reads and is sound.

mod common;

use std::collections::BTreeSet;

use common::*;
use pill_plugin::manifest::{Address, Audience, AuthKind, ConversationKind, Feature, Inbound, Package, PartKind, Signal, Trigger, VerifyScheme};
use serde_json::Value;

fn schema() -> Value {
    serde_json::from_str(&std::fs::read_to_string(pill_dir().join("docs/plugins/pill-plugin.schema.json")).unwrap()).unwrap()
}

fn names(value: &Value) -> BTreeSet<String> {
    value.as_array().unwrap().iter().map(|name| name.as_str().unwrap().to_owned()).collect()
}

fn keys(value: &Value) -> BTreeSet<String> {
    value.as_object().unwrap().keys().cloned().collect()
}

#[test]
fn the_schema_names_every_field_and_every_kind_the_types_do() {
    let schema = schema();
    let props = &schema["properties"];
    // A manifest with every field filled, as the types write it.
    let full = Package::open(&pill_dir().join("plugins/sendblue")).unwrap().manifest;
    let mut written = serde_json::to_value(&full).unwrap();
    written["capabilities"]["voices"] = Value::Bool(true);
    written["capabilities"]["limits"] = serde_json::json!({ "per_minute": 1, "text_length": 1, "media_bytes": 1, "media_mimes": ["image/*"], "burst_per_second": 1 });
    written["capabilities"]["conversations"] = serde_json::json!(["direct", "group"]);
    written["capabilities"]["features"] = serde_json::json!({ "direct": ["typing"], "group": ["reply_to"] });
    written["capabilities"]["emits"] = serde_json::json!(["typing"]);
    written["capabilities"]["debounce"] = serde_json::json!({ "quiet_ms": 2000, "triggers": ["typing"], "typing_stale_ms": 8000, "max_hold_ms": 90000, "steer_quiet_ms": 2000,
        "fallback": { "when": ["group"], "quiet_ms": 4000, "triggers": [] }, "skip_for": ["reaction"] });
    written["capabilities"]["backfill"] = Value::Bool(true);
    written["permissions"]["files"] = serde_json::json!(["~/x"]);
    written["min_version"] = serde_json::json!(1);
    written["max_version"] = serde_json::json!(1);
    written["features"] = serde_json::json!(["voices"]);
    for (path, inner) in [("", &written), ("capabilities", &written["capabilities"]), ("permissions", &written["permissions"]), ("run", &written["run"])] {
        let declared = if path.is_empty() { keys(props) } else { keys(&props[path]["properties"]) };
        assert_eq!(keys(inner), declared, "the fields of {path:?}");
    }
    // Sendblue's own fields are bare keys; one with every field (a webhook
    // secret, as a plugin that takes webhooks declares it), as the type
    // writes it.
    let full_field: pill_plugin::manifest::AuthField = serde_json::from_value(serde_json::json!({ "name": "webhook", "kind": "webhook_secret", "label": "Webhook secret", "required": false, "verify": { "header": "x-signature", "scheme": "hmac_sha256", "prefix": "sha256=" }, "hint": "In the dashboard", "placeholder": "whsec_...", "pattern": "whsec_.+" })).unwrap();
    let full_field = serde_json::to_value(&full_field).unwrap();
    assert_eq!(keys(&full_field), keys(&props["auth"]["items"]["properties"]));
    assert_eq!(keys(&full_field["verify"]), keys(&props["auth"]["items"]["properties"]["verify"]["properties"]));
    // A setting with every field, as the type writes it.
    let full_setting: pill_plugin::manifest::Setting = serde_json::from_value(serde_json::json!({ "name": "plan", "label": "Plan", "kind": "text", "required": true, "default": "auto", "options": [{ "value": "auto", "label": "Auto" }], "hint": "Your plan", "placeholder": "auto", "pattern": "[a-z]+" })).unwrap();
    assert_eq!(keys(&serde_json::to_value(&full_setting).unwrap()), keys(&props["settings"]["items"]["properties"]));
    assert_eq!(names(&props["pairing"]["properties"]["mode"]["enum"]), pill_plugin::manifest::PAIRING_MODES.iter().map(|mode| mode.to_string()).collect());
    assert_eq!(keys(&written["capabilities"]["limits"]), keys(&props["capabilities"]["properties"]["limits"]["properties"]));
    assert_eq!(keys(&written["capabilities"]["debounce"]), keys(&props["capabilities"]["properties"]["debounce"]["properties"]));
    assert_eq!(keys(&written["capabilities"]["features"]), keys(&props["capabilities"]["properties"]["features"]["properties"]));
    // The written debounce reads back as the type: the schema's fields are
    // the type's.
    let caps: pill_plugin::manifest::Capabilities = serde_json::from_value(written["capabilities"].clone()).unwrap();
    assert_eq!(serde_json::to_value(&caps).unwrap()["debounce"], written["capabilities"]["debounce"]);

    let strs = |all: &[&str]| all.iter().map(|name| name.to_string()).collect::<BTreeSet<_>>();
    assert_eq!(names(&schema["$defs"]["address"]["enum"]), strs(&Address::ALL.map(Address::as_str)));
    assert_eq!(names(&schema["$defs"]["part"]["enum"]), strs(&PartKind::ALL.map(PartKind::as_str)));
    assert_eq!(names(&props["capabilities"]["properties"]["audience"]["enum"]), strs(&Audience::ALL.map(Audience::as_str)));
    assert_eq!(names(&props["capabilities"]["properties"]["inbound"]["enum"]), strs(&Inbound::ALL.map(Inbound::as_str)));
    assert_eq!(names(&schema["$defs"]["conversation"]["enum"]), strs(&ConversationKind::ALL.map(ConversationKind::as_str)));
    assert_eq!(names(&schema["$defs"]["feature"]["enum"]), strs(&Feature::ALL.map(Feature::as_str)));
    assert_eq!(names(&schema["$defs"]["signal"]["enum"]), strs(&Signal::ALL.map(Signal::as_str)));
    assert_eq!(names(&schema["$defs"]["trigger"]["enum"]), strs(&Trigger::ALL.map(Trigger::as_str)));
    assert_eq!(names(&props["auth"]["items"]["properties"]["kind"]["enum"]), strs(&AuthKind::ALL.map(AuthKind::as_str)));
    assert_eq!(names(&props["auth"]["items"]["properties"]["verify"]["properties"]["scheme"]["enum"]), strs(&VerifyScheme::ALL.map(VerifyScheme::as_str)));
    // Each kind's name is what serde writes.
    for kind in PartKind::ALL {
        assert_eq!(serde_json::to_value(kind).unwrap(), Value::String(kind.as_str().into()));
    }
    for kind in Address::ALL {
        assert_eq!(serde_json::to_value(kind).unwrap(), Value::String(kind.as_str().into()));
    }
}

#[test]
fn every_shipped_package_and_fixture_is_sound() {
    for dir in [pill_dir().join("plugins/sendblue"), pill_dir().join("plugins/template-channel"), fixture("webhook-channel"), fixture("speaker"), fixture("texter"), fixture("broken"), fixture("spec2"), fixture("chat")] {
        let package = Package::open(&dir).unwrap();
        let wrong = package.manifest.check(Some(&dir));
        assert!(wrong.is_empty(), "{}: {wrong:?}", dir.display());
    }
    let sendblue = Package::open(&pill_dir().join("plugins/sendblue")).unwrap().manifest;
    assert!(sendblue.built_in && sendblue.id == "dev.pill.sendblue");
    let template = Package::open(&pill_dir().join("plugins/template-channel")).unwrap().manifest;
    assert!(!template.built_in, "a template is never built in");
    assert!(template.capabilities.check_only, "a channel made from the template can be checked before it is kept");
    assert!(template.capabilities.inbound == Some(Inbound::Poll) && template.capabilities.backfill, "the template reaches out and backfills");
    assert!(template.webhook_secret().is_none() && !template.permissions.public_webhook, "the template takes no webhooks");
    // The legacy webhook path stays covered, by a fixture for the tests only.
    let legacy = Package::open(&fixture("webhook-channel")).unwrap().manifest;
    assert!(legacy.capabilities.inbound == Some(Inbound::Webhook) && legacy.webhook_secret().is_some() && legacy.permissions.public_webhook);
}
