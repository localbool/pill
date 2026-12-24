//! "Build one with an agent": the first message of the thread an agent
//! writes a plugin in. It holds the specification, the template package
//! and the conformance command; the agent writes the plugin, runs the test
//! until it passes, then raises an install ask (the package's source is
//! `made_here`).
//!
//! The manifest schema covers every kind; a channel brief carries only the
//! channel's slice of it ([`channel_schema`]): the shared fields as a
//! channel reads them, the channel's own `$defs`, and the legacy webhook
//! fields refused, as a new channel may not use them.

use std::sync::OnceLock;

use serde_json::{json, Map, Value};

const SPEC: &str = include_str!("../../../docs/plugins/channel.md");
const SCHEMA: &str = include_str!("../../../docs/plugins/pill-plugin.schema.json");
const TEMPLATE_MANIFEST: &str = include_str!("../../../plugins/template-channel/pill-plugin.json");
const TEMPLATE_MAIN: &str = include_str!("../../../plugins/template-channel/main.mjs");
const TEMPLATE_ICON: &str = include_str!("../../../plugins/template-channel/icon.svg");

/// The brief for a channel the member describes, written in `folder`.
pub fn agent_brief(what: &str, folder: &str) -> String {
    let schema = channel_schema();
    format!(
        "Write a pill.dev channel plugin: {what}\n\n\
         Work in {folder}. Copy the template package below into it, change the manifest's id, name, \
         capabilities, auth, settings and permissions to fit, and write the program. Declare only what it \
         does, and only the hosts it must reach. It reaches out for messages: `capabilities.inbound` is \
         `poll` or `socket`, it answers `backfill`, and it declares no `webhook_secret` and no \
         `public_webhook` (Pill takes no webhooks). The template already polls (`inbound: poll`) from a cursor \
         it keeps, passing each message on once, and answers `backfill` with every message since the time \
         asked (Pill drops repeats by id): fill in its `pollOnce` and `backfill` with your provider's calls, \
         or keep a socket open instead (`inbound: socket`) if the provider streams. Then run\n\n    \
         pill plugin test {folder}\n\n\
         and fix what fails until every check passes (use --allow and --setting to point it at a stand-in \
         of the provider while you test; never use a real account's key in a test). When it passes, raise \
         an install ask for it with the permissions it asks for.\n\n\
         ## The specification\n\n{SPEC}\n\n## The manifest's JSON Schema (the channel kind)\n\n```json\n{schema}\n```\n\n\
         ## The template\n\n### pill-plugin.json\n\n```json\n{TEMPLATE_MANIFEST}```\n\n### main.mjs\n\n```js\n{TEMPLATE_MAIN}```\n\n\
         ### icon.svg\n\n```xml\n{TEMPLATE_ICON}```\n"
    )
}

/// The channel kind's slice of `docs/plugins/pill-plugin.schema.json`, as
/// pretty JSON: a Draft 2020-12 schema of its own that every outbound
/// channel manifest Pill ships validates against, and that refuses the
/// legacy webhook fields.
pub fn channel_schema() -> &'static str {
    static SLICE: OnceLock<String> = OnceLock::new();
    SLICE.get_or_init(|| {
        let full: Value = serde_json::from_str(SCHEMA).expect("the manifest schema is JSON");
        serde_json::to_string_pretty(&channel_slice(&full)).expect("a JSON value prints")
    })
}

/// The channel's slice of the whole schema `full`: its shared fields with
/// what they say of the other kinds taken out, `kind` fixed to `channel`,
/// webhooks refused, and only the `$defs` the channel reaches.
///
/// The Settings brief makes the same slice in TypeScript: keep the two
/// alike (`client/app/src/settings/briefs.ts`, `channelSchema`). Each
/// string and list set here is checked there word for word
/// (`tests/schema_validation.rs`, `the_settings_brief_slices_alike`).
fn channel_slice(full: &Value) -> Value {
    let mut properties = full["properties"].clone();
    let set = |properties: &mut Value, pointer: &str, value: Value| {
        if let Some(slot) = properties.pointer_mut(pointer) {
            *slot = value;
        }
    };
    set(&mut properties, "/kind", json!({ "const": "channel" }));
    set(&mut properties, "/spec/description", json!("The newest protocol version the plugin speaks (2 today; 1 still spoken). A plugin that says only this speaks only it."));
    set(&mut properties, "/run/description", json!("The program the channel runs."));
    set(&mut properties, "/capabilities/description", json!("What the channel does, declared, never guessed."));
    set(&mut properties, "/capabilities/properties/inbound", json!({ "enum": ["poll", "socket"], "description": "How messages reach it: it polls the provider or keeps a socket open to it, outbound only. Pill takes no webhooks." }));
    set(&mut properties, "/auth/type", json!("array"));
    set(&mut properties, "/auth/description", json!("What the channel needs to sign in: named fields, each a `secret` the member pastes, an `oauth` sign-in, or a `pairing` (a QR or a code shown to the member)."));
    set(&mut properties, "/auth/items/properties/kind", json!({ "enum": ["secret", "oauth", "pairing"] }));
    // No webhooks: neither the secret's check nor the public address.
    set(&mut properties, "/auth/items/properties/verify", Value::Bool(false));
    set(&mut properties, "/permissions/properties/public_webhook", Value::Bool(false));

    let mut slice = Map::new();
    for key in ["$schema", "type", "required"] {
        if let Some(value) = full.get(key) {
            slice.insert(key.into(), value.clone());
        }
    }
    // Its own resource: a 2020-12 `$id` takes no fragment.
    if let Some(id) = full["$id"].as_str() {
        slice.insert("$id".into(), json!(id.replace(".schema.json", ".channel.schema.json")));
    }
    slice.insert("title".into(), json!("Pill channel plugin manifest (pill-plugin.json, kind channel)"));
    slice.insert(
        "description".into(),
        json!("The channel kind's slice of pill-plugin.schema.json (docs/plugins/channel.md). A new channel reaches out (poll or socket) and takes no webhooks."),
    );
    slice.insert("properties".into(), properties);
    slice.insert("allOf".into(), json!([{ "$ref": "#/$defs/channel" }]));

    // Only the definitions the slice reaches. This serde_json keeps an
    // object's keys sorted, so the slice prints them by name where
    // briefs.ts keeps the whole schema's order: equal as JSON, not as bytes.
    let defs = full["$defs"].as_object().cloned().unwrap_or_default();
    let mut reached: Vec<String> = Vec::new();
    let mut pending = Vec::new();
    references(&Value::Object(slice.clone()), &mut pending);
    while let Some(name) = pending.pop() {
        if reached.contains(&name) {
            continue;
        }
        if let Some(def) = defs.get(&name) {
            references(def, &mut pending);
        }
        reached.push(name);
    }
    let kept: Map<String, Value> = defs.into_iter().filter(|(name, _)| reached.contains(name)).collect();
    slice.insert("$defs".into(), Value::Object(kept));
    Value::Object(slice)
}

/// The `$defs` names every local `$ref` under `value` points at.
fn references(value: &Value, into: &mut Vec<String>) {
    match value {
        Value::Object(fields) => {
            for (key, inner) in fields {
                if let (true, Some(name)) = (key == "$ref", inner.as_str().and_then(|target| target.strip_prefix("#/$defs/"))) {
                    into.push(name.split('/').next().unwrap_or(name).to_owned());
                }
                references(inner, into);
            }
        }
        Value::Array(items) => items.iter().for_each(|item| references(item, into)),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    #[test]
    fn the_brief_carries_the_spec_the_template_and_the_test() {
        let brief = super::agent_brief("Telegram through a bot", "~/plugins/telegram");
        for part in ["Telegram through a bot", "pill plugin test ~/plugins/telegram", "## The protocol", "\"$schema\"", "dev.example.channel", "function readLines", "install ask", "`poll` or `socket`"] {
            assert!(brief.contains(part), "{part}");
        }
        // The channel's slice, never the whole schema with every kind.
        assert!(brief.contains(super::channel_schema()));
        assert!(!brief.contains(super::SCHEMA.trim()));
        for other in ["\"integration_auth\"", "\"place_capabilities\"", "\"install\":", "\"runtime\":", "### tests/webhook.json"] {
            assert!(!brief.contains(other), "{other}");
        }
        // The template it copies reaches out and backfills: no webhook in it.
        // (The schema slice above names `public_webhook` only to refuse it,
        // so the template's own section is the one looked in.)
        assert!(brief.contains("backfill"));
        let template = &brief[brief.find("## The template").expect("the template's section")..];
        assert!(template.contains("\"inbound\": \"poll\"") && template.contains("\"backfill\": true") && template.contains("async backfill("), "the template polls and backfills");
        for legacy in ["\"webhook_secret\"", "\"public_webhook\"", "async webhook(", "webhook_url"] {
            assert!(!template.contains(legacy), "{legacy}");
        }
        assert!(!brief.contains("\"public_webhook\": true") && !brief.contains("async webhook("));
    }

    #[test]
    fn the_channel_schema_is_a_small_slice() {
        let slice = super::channel_schema();
        let whole = super::SCHEMA.len();
        assert!(slice.len() < 25 * 1024, "{} bytes", slice.len());
        assert!(slice.len() * 4 < whole, "{} of {whole} bytes", slice.len());
        let parsed: Value = serde_json::from_str(slice).unwrap();
        assert_eq!(parsed["$schema"], "https://json-schema.org/draft/2020-12/schema");
        assert_eq!(parsed["$id"], "https://pill.dev/schemas/pill-plugin.channel.schema.json");
        assert_eq!(parsed["properties"]["kind"]["const"], "channel");
        let defs: Vec<&str> = parsed["$defs"].as_object().unwrap().keys().map(String::as_str).collect();
        assert!(defs.contains(&"channel") && defs.contains(&"address"), "{defs:?}");
        for gone in ["integration", "place", "sandbox", "install", "runtime", "integration_auth", "place_capabilities"] {
            assert!(!defs.contains(&gone), "{gone} in {defs:?}");
        }
        // Webhooks are named only to be refused.
        for legacy in ["webhook_secret", "\"webhook\"", "deprecated", "egacy"] {
            assert!(!slice.contains(legacy), "{legacy}");
        }
        assert_eq!(parsed["properties"]["permissions"]["properties"]["public_webhook"], Value::Bool(false));
        assert_eq!(parsed["properties"]["auth"]["items"]["properties"]["verify"], Value::Bool(false));
        assert_eq!(parsed["properties"]["capabilities"]["properties"]["inbound"]["enum"], serde_json::json!(["poll", "socket"]));
    }

    #[test]
    fn every_reference_in_the_slice_resolves_inside_it() {
        let parsed: Value = serde_json::from_str(super::channel_schema()).unwrap();
        let mut names = Vec::new();
        super::references(&parsed, &mut names);
        assert!(!names.is_empty());
        for name in names {
            assert!(parsed["$defs"].get(&name).is_some(), "#/$defs/{name}");
        }
    }
}
