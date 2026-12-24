//! A harness's contract snapshot: what its handshake looks like, normalized
//! so a fixture can record it and a live run can be compared with it.
//! Shared by `tests/harness_contracts.rs` (offline) and
//! `tests/harness_smoke_live.rs` (live).
//!
//! A fixture (`fixtures/contracts/<harness>.json`) records the normalized
//! shapes. A value of `"*"` in a fixture stands for anything present (a
//! catalog the vendor changes from day to day); everything else must match
//! exactly, so an upstream change to a capability, an auth method, a config
//! option, a category or an effort ladder fails until the fixture is
//! reviewed and updated.
#![allow(dead_code)]

use serde_json::{Map, Value, json};

/// The normalized ACP `initialize` result: protocol version, the capability
/// paths set (a `true` flag, or an object or list that is there), and the
/// auth method ids. Names and descriptions are left out (copy, not contract).
pub fn initialize_shape(init: &Value) -> Value {
    let mut caps = Vec::new();
    if let Some(agent) = init.get("agentCapabilities") {
        capability_paths(agent, "", &mut caps);
    }
    caps.sort();
    let mut auth: Vec<String> = init
        .get("authMethods")
        .and_then(Value::as_array)
        .map(|methods| {
            methods
                .iter()
                .filter_map(|m| m.get("id").and_then(Value::as_str).map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    auth.sort();
    json!({
        "protocolVersion": init.get("protocolVersion").cloned().unwrap_or(Value::Null),
        "agentCapabilities": caps,
        "authMethods": auth,
    })
}

/// A vendor `_meta` block carries ids, paths and counts that change per
/// machine and per run: its keys are kept, one level deep, not its values.
fn capability_paths(value: &Value, at: &str, out: &mut Vec<String>) {
    let join = |key: &str| if at.is_empty() { key.to_owned() } else { format!("{at}.{key}") };
    match value {
        Value::Object(map) if map.is_empty() => out.push(at.to_owned()),
        Value::Object(map) => {
            for (key, inner) in map {
                let path = join(key);
                match (key.as_str(), inner) {
                    ("_meta", Value::Object(meta)) => {
                        out.extend(meta.keys().map(|k| format!("{path}.{k}")));
                    }
                    _ => capability_paths(inner, &path, out),
                }
            }
        }
        Value::Bool(true) => out.push(at.to_owned()),
        Value::Bool(false) | Value::Null => {}
        _ => out.push(at.to_owned()),
    }
}

/// The model catalog an agent puts in its `initialize` (Grok's
/// `_meta.modelState`, whose `session/new` needs a sign-in): each model id
/// with its effort ids, sorted. `Null` when there is none.
pub fn init_model_state(init: &Value) -> Value {
    let Some(models) = init.pointer("/_meta/modelState/availableModels").and_then(Value::as_array) else {
        return Value::Null;
    };
    let mut out: Vec<Value> = models
        .iter()
        .map(|m| {
            let efforts: Vec<Value> = m
                .pointer("/_meta/reasoningEfforts")
                .and_then(Value::as_array)
                .map(|e| e.iter().filter_map(|e| e.get("value").cloned()).collect())
                .unwrap_or_default();
            json!({"id": m.get("modelId").cloned().unwrap_or(Value::Null), "efforts": efforts})
        })
        .collect();
    out.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    Value::Array(out)
}

/// Muse's MSP wire schema (`muse schema generate-json-schema`'s
/// `msp.schema.json`): its compatibility epoch and the names of its methods
/// and notifications, sorted.
pub fn msp_methods(schema: &Value) -> Value {
    let names = |v: &Value| -> Vec<String> {
        let mut out: Vec<String> = match v {
            Value::Object(o) => o.keys().cloned().collect(),
            Value::Array(a) => a
                .iter()
                .filter_map(|x| x.as_str().map(str::to_owned).or_else(|| x.get("name").or_else(|| x.get("method")).and_then(Value::as_str).map(str::to_owned)))
                .collect(),
            _ => Vec::new(),
        };
        out.sort();
        out
    };
    json!({
        "compatibilityEpoch": schema.get("compatibilityEpoch").cloned().unwrap_or(Value::Null),
        "methods": names(schema.get("methods").unwrap_or(&Value::Null)),
        "notifications": names(schema.get("notifications").unwrap_or(&Value::Null)),
    })
}

/// The values a select config option offers, flattening ACP's option
/// groups.
pub fn option_values(option: &Value) -> Vec<String> {
    let mut values = Vec::new();
    for choice in option.get("options").and_then(Value::as_array).into_iter().flatten() {
        if let Some(group) = choice.get("options").and_then(Value::as_array) {
            values.extend(
                group
                    .iter()
                    .filter_map(|c| c.get("value").and_then(Value::as_str).map(str::to_owned)),
            );
        } else if let Some(value) = choice.get("value").and_then(Value::as_str) {
            values.push(value.to_owned());
        }
    }
    values
}

/// The normalized ACP `session/new` (or `session/load`) result: the first-
/// class `models` state (its model ids) and every config option's id,
/// category, type and offered values, sorted by id. Current values are
/// left out: they are what a run sets, checked separately.
pub fn session_shape(session: &Value) -> Value {
    let models = session.get("models").map(|models| {
        let mut ids: Vec<String> = models
            .get("availableModels")
            .and_then(Value::as_array)
            .map(|m| {
                m.iter()
                    .filter_map(|m| m.get("modelId").and_then(Value::as_str).map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        ids.sort();
        json!({ "availableModels": ids })
    });
    let mut options: Vec<Value> = session
        .get("configOptions")
        .and_then(Value::as_array)
        .map(|options| {
            options
                .iter()
                .map(|o| {
                    let kind = o.get("type").and_then(Value::as_str).unwrap_or("");
                    json!({
                        "id": o.get("id").cloned().unwrap_or(Value::Null),
                        "category": o.get("category").cloned().unwrap_or(Value::Null),
                        "type": kind,
                        "values": if kind == "select" { json!(option_values(o)) } else { Value::Null },
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    options.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    json!({
        "models": models.unwrap_or(Value::Null),
        "configOptions": options,
    })
}

/// The `thought_level` select of a session, if it offers one: its id and
/// values.
pub fn effort_option(session: &Value) -> Option<(String, Vec<String>)> {
    session
        .get("configOptions")
        .and_then(Value::as_array)?
        .iter()
        .find(|o| {
            o.get("category").and_then(Value::as_str) == Some("thought_level")
                && o.get("type").and_then(Value::as_str) == Some("select")
        })
        .map(|o| {
            (
                o.get("id").and_then(Value::as_str).unwrap_or_default().to_owned(),
                option_values(o),
            )
        })
}

/// A config option's current value in a session (or `set_config_option`)
/// response's `configOptions`.
pub fn current_value(response: &Value, config_id: &str) -> Option<Value> {
    response
        .get("configOptions")
        .and_then(Value::as_array)?
        .iter()
        .find(|o| o.get("id").and_then(Value::as_str) == Some(config_id))?
        .get("currentValue")
        .cloned()
}

/// Every difference between a fixture's recorded shape (`want`) and a live
/// one (`got`), as `path: want != got` lines. `"*"` in `want` takes any
/// value that is present.
pub fn diff(want: &Value, got: &Value) -> Vec<String> {
    let mut out = Vec::new();
    diff_at("", want, got, &mut out);
    out
}

fn diff_at(at: &str, want: &Value, got: &Value, out: &mut Vec<String>) {
    let here = if at.is_empty() { "$" } else { at };
    match (want, got) {
        (Value::String(star), got) if star == "*" => {
            if got.is_null() {
                out.push(format!("{here}: expected a value, got none"));
            }
        }
        (Value::Object(w), Value::Object(g)) => {
            for (key, wv) in w {
                let path = format!("{at}.{key}");
                match g.get(key) {
                    Some(gv) => diff_at(&path, wv, gv, out),
                    None => out.push(format!("{path}: missing (expected {})", short(wv))),
                }
            }
            for key in g.keys().filter(|k| !w.contains_key(*k)) {
                out.push(format!("{at}.{key}: unexpected (got {})", short(&g[key])));
            }
        }
        (Value::Array(w), Value::Array(g)) => {
            // Lists of strings: name what was added and what went.
            if w.iter().chain(g.iter()).all(Value::is_string) {
                let gone: Vec<&Value> = w.iter().filter(|v| !g.contains(v)).collect();
                let added: Vec<&Value> = g.iter().filter(|v| !w.contains(v)).collect();
                if !gone.is_empty() || !added.is_empty() {
                    out.push(format!(
                        "{here}: removed {} added {}",
                        short(&json!(gone)),
                        short(&json!(added))
                    ));
                } else if w != g {
                    out.push(format!("{here}: reordered {} -> {}", short(want), short(got)));
                }
                return;
            }
            if w.len() != g.len() {
                out.push(format!("{here}: {} entries expected, {} found ({})", w.len(), g.len(), short(got)));
                return;
            }
            for (i, (wv, gv)) in w.iter().zip(g).enumerate() {
                diff_at(&format!("{at}[{i}]"), wv, gv, out);
            }
        }
        (w, g) if w == g => {}
        (w, g) => out.push(format!("{here}: expected {} got {}", short(w), short(g))),
    }
}

fn short(v: &Value) -> String {
    let s = v.to_string();
    if s.len() > 160 { format!("{}…", &s[..s.char_indices().nth(157).map(|(i, _)| i).unwrap_or(s.len())]) } else { s }
}

/// A fixture as checked in.
pub struct Fixture {
    pub raw: Value,
}

impl Fixture {
    pub fn load(path: &std::path::Path) -> Result<Self, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let raw: Value = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
        Ok(Self { raw })
    }
    pub fn harness(&self) -> &str {
        self.raw["harness"].as_str().unwrap_or_default()
    }
    pub fn version(&self) -> &str {
        self.raw["version"].as_str().unwrap_or_default()
    }
    pub fn wire(&self) -> &str {
        self.raw["wire"].as_str().unwrap_or_default()
    }
    pub fn object(&self) -> &Map<String, Value> {
        self.raw.as_object().expect("a fixture is an object")
    }
}
