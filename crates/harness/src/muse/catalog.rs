//! `model/list` → [`Model`]s, and the reasoning tiers both ways.
use serde_json::Value;
use zeron_proto::{Model, ReasoningLevel};

use super::normalize::string;

/// Muse's tier for a Zeron reasoning level (its closed vocabulary also has
/// `none`, which no Zeron level selects). `persistent`, above Muse's top
/// tier, runs at `ultra`. Levels Muse has no tier for (`ultracode`,
/// `ultrathink`) leave the model's default.
pub(super) fn effort(level: Option<ReasoningLevel>) -> Option<&'static str> {
    Some(match level? {
        ReasoningLevel::Minimal => "minimal",
        ReasoningLevel::Low => "low",
        ReasoningLevel::Medium => "medium",
        ReasoningLevel::High => "high",
        ReasoningLevel::XHigh => "xhigh",
        ReasoningLevel::Max => "max",
        ReasoningLevel::Ultra => "ultra",
        ReasoningLevel::Persistent => "ultra",
        ReasoningLevel::Ultracode | ReasoningLevel::Ultrathink => return None,
    })
}

fn level(tier: &str) -> Option<ReasoningLevel> {
    Some(match tier {
        "minimal" => ReasoningLevel::Minimal,
        "low" => ReasoningLevel::Low,
        "medium" => ReasoningLevel::Medium,
        "high" => ReasoningLevel::High,
        "xhigh" => ReasoningLevel::XHigh,
        "max" => ReasoningLevel::Max,
        "ultra" => ReasoningLevel::Ultra,
        "persistent" => ReasoningLevel::Persistent,
        _ => return None,
    })
}

/// The tiers older hosts imply when a row reports none (`"unknown"`).
const FALLBACK_TIERS: &[&str] = &["low", "medium", "high", "xhigh", "max"];

/// One Meta row of `model/list`, as Muse Code 1.4.28's `ModelCatalogEntry`
/// says it.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct CatalogEntry {
    pub model: Model,
    /// `isDefault`: the catalog's default row (may be false for every row).
    pub is_default: bool,
    /// `defaultReasoningEffort`: the row's own default tier, always one of
    /// its variants; absent on older hosts and under `"unknown"` variants.
    pub default_effort: Option<ReasoningLevel>,
    /// `contextLimit` / `outputLimit`, when the catalog declared them.
    pub context_limit: Option<u64>,
    pub output_limit: Option<u64>,
}

/// Meta's rows from a `model/list` result, the catalog default first, as
/// [`Model`]s.
#[cfg(test)]
pub(super) fn models(result: &Value) -> Vec<Model> {
    entries(result).into_iter().map(|entry| entry.model).collect()
}

/// Meta's rows from a `model/list` result, the catalog default first.
pub(super) fn entries(result: &Value) -> Vec<CatalogEntry> {
    let mut seen = std::collections::HashSet::new();
    let mut entries: Vec<CatalogEntry> = result["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| matches!(row["providerId"].as_str(), None | Some("meta")))
        .filter_map(|row| {
            let id = string(row, "modelId").trim();
            if id.is_empty() || !seen.insert(id.to_string()) {
                return None;
            }
            let label = string(row, "displayLabel").trim();
            let label = if label.is_empty() || (label == id && id.starts_with("muse-")) {
                pretty(id)
            } else {
                label.to_string()
            };
            // `variants` is the complete ordered set (or the `"unknown"`
            // singleton); `reasoningEffortVariants` a described subset of it,
            // used only where a host sends no `variants` array.
            let described: Vec<&str> = row["reasoningEffortVariants"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v["tier"].as_str())
                .collect();
            let tiers: Vec<&str> = match row["variants"].as_array() {
                Some(tiers) => tiers.iter().filter_map(Value::as_str).collect(),
                None if !described.is_empty() && row["variants"].is_null() => described,
                None => FALLBACK_TIERS.to_vec(),
            };
            let is_default = row["isDefault"] == true;
            Some(CatalogEntry {
                model: Model {
                    default: is_default,
                    id: id.into(),
                    label,
                    provider: None,
                    description: row["description"]
                        .as_str()
                        .filter(|d| !d.trim().is_empty())
                        .map(str::to_owned),
                    reasoning_levels: tiers.into_iter().filter_map(level).collect(),
                    options: vec![],
                },
                is_default,
                default_effort: row["defaultReasoningEffort"].as_str().and_then(level),
                context_limit: row["contextLimit"].as_u64().filter(|n| *n > 0),
                output_limit: row["outputLimit"].as_u64().filter(|n| *n > 0),
            })
        })
        .collect();
    // Stable: the default first, the host's order (newest first) after it.
    entries.sort_by_key(|entry| !entry.is_default);
    entries
}

/// Muse's closed effort vocabulary (`ReasoningEffort`).
const TIERS: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

/// Each Meta row's `defaultReasoningEffort` from a `model/list` result,
/// verbatim (`none` included), and the row to read when the session's model
/// is not known: the one Muse marked active for the session, else the
/// catalog's default.
pub(super) fn default_tiers(
    result: &Value,
) -> (std::collections::HashMap<String, String>, Option<String>) {
    let rows: Vec<&Value> = result["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| matches!(row["providerId"].as_str(), None | Some("meta")))
        .collect();
    let tiers = rows
        .iter()
        .filter_map(|row| {
            let id = string(row, "modelId").trim();
            let tier = row["defaultReasoningEffort"].as_str()?;
            (!id.is_empty() && TIERS.contains(&tier)).then(|| (id.to_owned(), tier.to_owned()))
        })
        .collect();
    let pick = |key: &str| {
        rows.iter()
            .find(|row| row[key] == true)
            .map(|row| string(row, "modelId").trim().to_owned())
            .filter(|id| !id.is_empty())
    };
    (tiers, pick("isActive").or_else(|| pick("isDefault")))
}

/// `muse-spark-1.2` → `Muse Spark 1.2`.
fn pretty(id: &str) -> String {
    id.split('-')
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) if first.is_ascii_lowercase() => {
                    first.to_ascii_uppercase().to_string() + chars.as_str()
                }
                _ => word.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn meta_rows_map_with_their_tiers_default_first() {
        let models = models(&json!({"providerId":"meta","models":[
            {"modelId":"muse-spark-1.3","displayLabel":"muse-spark-1.3","providerId":"meta","isDefault":false,
             "variants":["low","medium","high"],"description":null},
            {"modelId":"muse-spark-1.2","displayLabel":"Muse Spark","providerId":"meta","isDefault":true,
             "variants":"unknown","description":"Fast"},
            {"modelId":"other","displayLabel":"Other","providerId":"elsewhere","isDefault":false},
            {"modelId":"muse-spark-1.3","displayLabel":"dup","providerId":"meta","isDefault":false}
        ]}));
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["muse-spark-1.2", "muse-spark-1.3"]
        );
        assert!(models[0].default, "the catalog's default is marked");
        assert!(!models[1].default);
        assert_eq!(models[0].description.as_deref(), Some("Fast"));
        // `"unknown"` variants fall back to the common ladder.
        assert_eq!(models[0].reasoning_levels.len(), 5);
        assert_eq!(models[1].label, "Muse Spark 1.3");
        assert_eq!(
            models[1].reasoning_levels,
            [
                ReasoningLevel::Low,
                ReasoningLevel::Medium,
                ReasoningLevel::High
            ]
        );
    }

    /// A Muse Code 1.4.28 `ModelCatalogEntry`, every member it serves.
    #[test]
    fn a_1_4_28_catalog_entry_carries_its_default_effort_and_limits() {
        let result = json!({"providerId":"meta","profileId":null,"source":"live","models":[
            {"modelId":"muse-spark-1.3","displayLabel":"Muse Spark 1.3","providerId":"meta",
             "profileId":null,"isDefault":true,"isActive":false,"description":"Coding",
             "releaseDate":"2026-11-01","cost":null,"contextLimit":1000000,"outputLimit":64000,
             "variants":["none","low","medium","high","xhigh","max"],
             "defaultReasoningEffort":"high",
             "reasoningEffortVariants":[{"tier":"low","description":"Fast"},{"tier":"high"}]},
            {"modelId":"muse-lite","displayLabel":"Muse Lite","providerId":"meta","profileId":null,
             "isDefault":false,"isActive":false,"description":null,"releaseDate":null,"cost":null,
             "contextLimit":null,"outputLimit":null,"variants":"unknown"},
            {"modelId":"muse-described","displayLabel":"Described","providerId":"meta",
             "isDefault":false,"contextLimit":null,"outputLimit":null,
             "reasoningEffortVariants":[{"tier":"medium"},{"tier":"max"}]}
        ]});
        let entries = entries(&result);
        assert_eq!(entries.len(), 3);
        let spark = &entries[0];
        assert!(spark.is_default && spark.model.default);
        assert_eq!(spark.default_effort, Some(ReasoningLevel::High));
        assert_eq!(spark.context_limit, Some(1_000_000));
        assert_eq!(spark.output_limit, Some(64_000));
        // `none` is a Muse tier no Zeron level selects.
        assert_eq!(
            spark.model.reasoning_levels,
            [
                ReasoningLevel::Low,
                ReasoningLevel::Medium,
                ReasoningLevel::High,
                ReasoningLevel::XHigh,
                ReasoningLevel::Max
            ]
        );
        let lite = &entries[1];
        assert_eq!(lite.default_effort, None);
        assert_eq!(lite.context_limit, None);
        assert_eq!(lite.model.reasoning_levels.len(), FALLBACK_TIERS.len());
        // No `variants` at all: the described tiers stand in.
        assert_eq!(
            entries[2].model.reasoning_levels,
            [ReasoningLevel::Medium, ReasoningLevel::Max]
        );
    }

    #[test]
    fn default_tiers_are_read_verbatim_with_the_active_row() {
        let (tiers, current) = default_tiers(&json!({"providerId":"meta","models":[
            {"modelId":"muse-spark-1.3","providerId":"meta","isDefault":true,"isActive":false,"defaultReasoningEffort":"medium"},
            {"modelId":"muse-lite","providerId":"meta","isDefault":false,"isActive":true,"defaultReasoningEffort":"none"},
            {"modelId":"odd","providerId":"meta","defaultReasoningEffort":"Turbo"},
            {"modelId":"other","providerId":"elsewhere","defaultReasoningEffort":"high"}
        ]}));
        assert_eq!(tiers.len(), 2);
        assert_eq!(tiers["muse-spark-1.3"], "medium");
        assert_eq!(tiers["muse-lite"], "none");
        assert_eq!(current.as_deref(), Some("muse-lite"));
        let (_, fallback) = default_tiers(&json!({"models":[{"modelId":"a","isDefault":true}]}));
        assert_eq!(fallback.as_deref(), Some("a"));
    }

    /// `persistent` is read, but Muse has no such tier: it is sent as
    /// `ultra`, Muse's top one, never a word Muse would refuse.
    #[test]
    fn persistent_is_sent_as_musess_top_tier() {
        assert_eq!(level("persistent"), Some(ReasoningLevel::Persistent));
        assert_eq!(effort(Some(ReasoningLevel::Persistent)), Some("ultra"));
        assert!(TIERS.contains(&"ultra") && !TIERS.contains(&"persistent"));
    }

    #[test]
    fn levels_round_trip_to_tiers() {
        for tier in [
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
            "ultra",
        ] {
            assert_eq!(effort(level(tier)), Some(tier));
        }
        assert_eq!(effort(Some(ReasoningLevel::Ultrathink)), None);
        assert_eq!(effort(None), None);
    }
}
