//! Model catalog + effort mapping for Codex, ported from zeron's
//! `packages/harness/src/codex.ts`.
//!
//! The live catalog comes from the app server's paginated `model/list`
//! (experimentalApi). This snapshot is the failure/offline fallback, kept in
//! newest-first order so a picker remains useful when discovery cannot run.

use zeron_proto::{Model, ModelOption, ModelOptionChoice, ReasoningLevel, SandboxLevel};

/// The unified reasoning ladder Codex accepts (`minimal` is offered but clamped
/// on the wire — see [`to_effort`]).
pub(crate) const REASONING_LEVELS: &[ReasoningLevel] = &[
    ReasoningLevel::Minimal,
    ReasoningLevel::Low,
    ReasoningLevel::Medium,
    ReasoningLevel::High,
    ReasoningLevel::XHigh,
    ReasoningLevel::Max,
    ReasoningLevel::Ultra,
    ReasoningLevel::Persistent,
];

/// Codex's API rejects `minimal` when default tools (web_search, image_gen)
/// are enabled, and doesn't know Claude's ultracode/ultrathink modes. It DOES
/// accept `max` and `ultra` natively (gpt-5.6+), and `persistent` (gpt-6.3-astra+), so those pass straight
/// through — only the levels Codex can't take are clamped to the nearest
/// effort (port of codex.ts `toEffort`).
pub(crate) fn to_effort(reasoning: Option<ReasoningLevel>) -> Option<&'static str> {
    Some(match reasoning? {
        ReasoningLevel::Minimal | ReasoningLevel::Low => "low",
        ReasoningLevel::Medium => "medium",
        ReasoningLevel::High => "high",
        ReasoningLevel::XHigh | ReasoningLevel::Ultracode | ReasoningLevel::Ultrathink => "xhigh",
        ReasoningLevel::Max => "max",
        ReasoningLevel::Ultra => "ultra",
        ReasoningLevel::Persistent => "persistent",
    })
}

/// `reasoning` as `model` can take it. Codex sends a level only to a model
/// whose catalog lists it: anything else goes out as the model's default
/// effort, or none (live, codex 0.178.0 and codex-security 0.14.1: `ultra`
/// and `persistent` on a model without them went as `medium` / disabled).
/// So a level the model's ladder lacks is clamped here instead, to the
/// highest one it lists below it (`persistent` → `ultra`, `ultra` → `max`),
/// or its lowest when it lists none below. Claude's ultracode/ultrathink
/// read as `xhigh` first, as [`to_effort`] sends them. A model not found
/// in `models`, or listing no efforts, is unknown: the level is unchanged.
/// `model` `None` is the catalog's default model.
pub(crate) fn clamp_to_model(
    reasoning: Option<ReasoningLevel>,
    models: &[Model],
    model: Option<&str>,
) -> Option<ReasoningLevel> {
    let level = match reasoning? {
        ReasoningLevel::Ultracode | ReasoningLevel::Ultrathink => ReasoningLevel::XHigh,
        level => level,
    };
    let ladder = match model {
        Some(id) => models.iter().find(|m| m.id == id),
        None => models.iter().find(|m| m.default),
    }
    .map(|m| m.reasoning_levels.as_slice())
    .unwrap_or_default();
    if ladder.is_empty() || ladder.contains(&level) {
        return Some(level);
    }
    let rank = |l: &ReasoningLevel| REASONING_LEVELS.iter().position(|r| r == l);
    let Some(want) = rank(&level) else {
        return Some(level);
    };
    let ranked = || ladder.iter().filter_map(|l| rank(l).map(|r| (r, *l)));
    ranked()
        .filter(|(r, _)| *r < want)
        .max_by_key(|(r, _)| *r)
        .or_else(|| ranked().min_by_key(|(r, _)| *r))
        .map(|(_, l)| l)
        .or(Some(level))
}

/// `thread/start`'s `sandbox` param (kebab-case wire words).
pub(crate) fn sandbox_mode(sandbox: SandboxLevel) -> &'static str {
    match sandbox {
        SandboxLevel::ReadOnly => "read-only",
        SandboxLevel::WorkspaceWrite => "workspace-write",
        SandboxLevel::DangerFullAccess => "danger-full-access",
    }
}

/// `turn/start`'s `sandboxPolicy.type` (camelCase variant of the same policy).
pub(crate) fn sandbox_policy_type(sandbox: SandboxLevel) -> &'static str {
    match sandbox {
        SandboxLevel::ReadOnly => "readOnly",
        SandboxLevel::WorkspaceWrite => "workspaceWrite",
        SandboxLevel::DangerFullAccess => "dangerFullAccess",
    }
}

/// `turn/start`'s full `sandboxPolicy` object. Workspace-write (auto-accept
/// edits) keeps network access: zeron agents fetch deps and hit APIs, and a
/// network-less sandbox would ask before every one of those commands.
pub(crate) fn sandbox_policy_value(sandbox: SandboxLevel) -> serde_json::Value {
    let mut policy = serde_json::Map::new();
    policy.insert("type".into(), sandbox_policy_type(sandbox).into());
    if matches!(sandbox, SandboxLevel::WorkspaceWrite) {
        policy.insert("networkAccess".into(), true.into());
    }
    serde_json::Value::Object(policy)
}

/// gpt-6.3-astra's ladder: everything ULTRA_LADDER has plus `persistent`
/// (codex 0.179.0 lists it in `model/list`).
const PERSISTENT_LADDER: &[ReasoningLevel] = &[
    ReasoningLevel::Low,
    ReasoningLevel::Medium,
    ReasoningLevel::High,
    ReasoningLevel::XHigh,
    ReasoningLevel::Max,
    ReasoningLevel::Ultra,
    ReasoningLevel::Persistent,
];

const ULTRA_LADDER: &[ReasoningLevel] = &[
    ReasoningLevel::Low,
    ReasoningLevel::Medium,
    ReasoningLevel::High,
    ReasoningLevel::XHigh,
    ReasoningLevel::Max,
    ReasoningLevel::Ultra,
];

const MAX_LADDER: &[ReasoningLevel] = &[
    ReasoningLevel::Low,
    ReasoningLevel::Medium,
    ReasoningLevel::High,
    ReasoningLevel::XHigh,
    ReasoningLevel::Max,
];

const XHIGH_LADDER: &[ReasoningLevel] = &[
    ReasoningLevel::Low,
    ReasoningLevel::Medium,
    ReasoningLevel::High,
    ReasoningLevel::XHigh,
];

/// The service-tier select the app server reports per model (`serviceTiers` /
/// `additionalSpeedTiers` in `model/list`); "default" means Standard and is
/// omitted from the wire params entirely.
fn service_tier() -> ModelOption {
    ModelOption {
        id: "serviceTier".into(),
        label: "Service Tier".into(),
        choices: vec![
            ModelOptionChoice {
                id: "default".into(),
                label: "Standard".into(),
            },
            ModelOptionChoice {
                id: "fast".into(),
                label: "Fast".into(),
            },
        ],
        default_choice: "default".into(),
    }
}

fn model(
    id: &str,
    label: &str,
    description: &str,
    ladder: &[ReasoningLevel],
    options: Vec<ModelOption>,
) -> Model {
    Model {
        default: false,
        id: id.into(),
        label: label.into(),
        provider: None,
        description: (!description.is_empty()).then(|| description.into()),
        reasoning_levels: ladder.to_vec(),
        options,
    }
}

/// The curated fallback catalog: newest family first, with efforts as the
/// app server reports them. Daybreak Blue reports NO service tiers, so it
/// carries no trait — sending `serviceTier: priority` for it would be
/// rejected. The live `model/list` remains authoritative whenever available.
pub(crate) fn static_models() -> Vec<Model> {
    vec![
        model(
            "gpt-6.3-astra",
            "GPT-6.3-Astra",
            "Our most capable model, with a persistent effort that keeps going.",
            PERSISTENT_LADDER,
            vec![service_tier()],
        ),
        model(
            "gpt-6-astra",
            "GPT-6-Astra",
            "Previous flagship for complex, demanding work.",
            ULTRA_LADDER,
            vec![service_tier()],
        ),
        model(
            "gpt-5.6-sol",
            "GPT-5.6-Sol",
            "Frontier reasoning flagship",
            ULTRA_LADDER,
            vec![service_tier()],
        ),
        model(
            "gpt-5.6-terra",
            "GPT-5.6-Terra",
            "Deep multi-step agentic work",
            ULTRA_LADDER,
            vec![service_tier()],
        ),
        model(
            "gpt-5.6-luna",
            "GPT-5.6-Luna",
            "Fast frontier model",
            MAX_LADDER,
            vec![service_tier()],
        ),
        model(
            "gpt-daybreak-blue-latest",
            "Daybreak Blue",
            "Frontier model for defensive cybersecurity work",
            ULTRA_LADDER,
            Vec::new(),
        ),
        model(
            "gpt-5.5",
            "GPT-5.5",
            "Previous generation flagship",
            XHIGH_LADDER,
            vec![service_tier()],
        ),
        model(
            "gpt-5.4",
            "GPT-5.4",
            "Reliable general coding",
            XHIGH_LADDER,
            vec![service_tier()],
        ),
        model(
            "gpt-5.4-mini",
            "GPT-5.4-Mini",
            "Small, fast and capable",
            XHIGH_LADDER,
            vec![service_tier()],
        ),
        model(
            "gpt-5.3-codex-spark",
            "GPT-5.3-Codex-Spark",
            "Ultra-fast lightweight coding",
            XHIGH_LADDER,
            vec![service_tier()],
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn effort_clamps_like_codex_ts() {
        assert_eq!(to_effort(None), None);
        assert_eq!(to_effort(Some(ReasoningLevel::Minimal)), Some("low"));
        assert_eq!(to_effort(Some(ReasoningLevel::Ultracode)), Some("xhigh"));
        assert_eq!(to_effort(Some(ReasoningLevel::Ultrathink)), Some("xhigh"));
        assert_eq!(to_effort(Some(ReasoningLevel::Max)), Some("max"));
        assert_eq!(to_effort(Some(ReasoningLevel::Ultra)), Some("ultra"));
        assert_eq!(
            to_effort(Some(ReasoningLevel::Persistent)),
            Some("persistent")
        );
    }

    fn ladder(id: &str, default: bool, levels: &[ReasoningLevel]) -> Model {
        let mut m = model(id, id, "", levels, vec![]);
        m.default = default;
        m
    }

    /// What Codex really sends for a level a model's catalog lacks is its
    /// default effort (live, 0.178.0): the level is clamped down the
    /// model's own ladder first, so the wire carries the nearest real one.
    #[test]
    fn levels_a_model_lacks_clamp_down_its_ladder() {
        use ReasoningLevel::*;
        let models = vec![
            ladder("max-model", true, MAX_LADDER),
            ladder("ultra-model", false, ULTRA_LADDER),
            ladder("persistent-model", false, PERSISTENT_LADDER),
            ladder("high-only", false, &[Medium, High]),
            ladder("unlisted", false, &[]),
        ];
        let clamp = |level, model| clamp_to_model(Some(level), &models, model);
        // A level the ladder lists is sent as is.
        assert_eq!(clamp(Max, Some("max-model")), Some(Max));
        assert_eq!(clamp(Ultra, Some("ultra-model")), Some(Ultra));
        // ultra / persistent fall to the highest level listed below them.
        assert_eq!(clamp(Ultra, Some("max-model")), Some(Max));
        assert_eq!(clamp(Persistent, Some("max-model")), Some(Max));
        assert_eq!(clamp(Persistent, Some("ultra-model")), Some(Ultra));
        assert_eq!(clamp(Persistent, Some("persistent-model")), Some(Persistent));
        assert_eq!(clamp(Ultra, Some("persistent-model")), Some(Ultra));
        assert_eq!(clamp(Minimal, Some("persistent-model")), Some(Low));
        assert_eq!(clamp(Ultra, Some("high-only")), Some(High));
        // ultracode / ultrathink read as xhigh, then clamp like it.
        assert_eq!(clamp(Ultracode, Some("ultra-model")), Some(XHigh));
        assert_eq!(clamp(Ultrathink, Some("high-only")), Some(High));
        // minimal: nothing listed below it, so the lowest listed — low on
        // the wire, as to_effort and Codex both send it.
        assert_eq!(clamp(Minimal, Some("max-model")), Some(Low));
        assert_eq!(to_effort(clamp(Minimal, Some("max-model"))), Some("low"));
        assert_eq!(clamp(Low, Some("high-only")), Some(Medium));
        // No model named: the catalog's default model's ladder.
        assert_eq!(clamp(Ultra, None), Some(Max));
        // An unknown model, or one listing no efforts: unchanged.
        assert_eq!(clamp(Ultra, Some("not-in-catalog")), Some(Ultra));
        assert_eq!(clamp(Persistent, Some("unlisted")), Some(Persistent));
        assert_eq!(clamp_to_model(Some(Ultra), &[], None), Some(Ultra));
        // No level asked for: none sent.
        assert_eq!(clamp_to_model(None, &models, Some("max-model")), None);
    }

    /// The fallback catalog clamps every level onto its own ladder: no
    /// model is ever sent a level it does not list.
    #[test]
    fn every_level_lands_on_the_fallback_models_ladders() {
        let models = static_models();
        for m in &models {
            for level in REASONING_LEVELS
                .iter()
                .chain(&[ReasoningLevel::Ultracode, ReasoningLevel::Ultrathink])
            {
                let got = clamp_to_model(Some(*level), &models, Some(m.id.as_str())).unwrap();
                assert!(
                    m.reasoning_levels.contains(&got),
                    "{}: {level:?} clamped to {got:?}, off its ladder",
                    m.id
                );
            }
        }
        // gpt-6.3-astra takes `persistent` as is; gpt-6-astra tops out at ultra.
        let clamp = |id| clamp_to_model(Some(ReasoningLevel::Persistent), &models, Some(id));
        assert_eq!(clamp("gpt-6.3-astra"), Some(ReasoningLevel::Persistent));
        assert_eq!(to_effort(clamp("gpt-6.3-astra")), Some("persistent"));
        assert_eq!(clamp("gpt-6-astra"), Some(ReasoningLevel::Ultra));
    }

    #[test]
    fn catalog_is_newest_first_with_service_tiers() {
        let models = static_models();
        assert_eq!(models.len(), 10);
        assert_eq!(models[0].id, "gpt-6.3-astra");
        assert_eq!(models[0].label, "GPT-6.3-Astra");
        assert_eq!(models[0].reasoning_levels, PERSISTENT_LADDER);
        // Only gpt-6.3-astra lists `persistent`; the rest clamp it down.
        for m in &models[1..] {
            assert!(!m.reasoning_levels.contains(&ReasoningLevel::Persistent), "{} lists persistent", m.id);
        }
        assert_eq!(models[1].id, "gpt-6-astra");
        assert!(models[1].reasoning_levels.contains(&ReasoningLevel::Ultra));
        assert!(!models[6].reasoning_levels.contains(&ReasoningLevel::Max));
        for m in &models {
            let tier = m.options.iter().find(|o| o.id == "serviceTier");
            // Daybreak Blue reports no service tiers on the wire.
            if m.id == "gpt-daybreak-blue-latest" {
                assert!(tier.is_none(), "{} must not carry serviceTier", m.id);
            } else {
                assert!(tier.is_some(), "{} missing serviceTier", m.id);
            }
        }
    }

    #[test]
    fn daybreak_blue_rides_the_full_ultra_ladder() {
        let models = static_models();
        let daybreak = models
            .iter()
            .find(|m| m.id == "gpt-daybreak-blue-latest")
            .expect("daybreak blue in catalog");
        assert_eq!(daybreak.label, "Daybreak Blue");
        assert!(daybreak.reasoning_levels.contains(&ReasoningLevel::Ultra));
        assert!(daybreak.options.is_empty());
    }
}
