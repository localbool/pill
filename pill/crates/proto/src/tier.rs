//! A plugin's plan with its provider, and what that plan lets it do: one
//! contract for every plugin, channel or sandbox, built in or not.
//!
//! A plugin reports its tier from `health` (`tier`), detected from the
//! provider's API or its settings (the built-in plugins take no webhooks;
//! `source::WEBHOOK` stays for third-party plugins). The hub keeps it on the
//! plugin's health row and shows it in Settings, so a member sees which
//! features their plan lacks before the agent tries one, and a plugin
//! refuses a restricted feature in words naming the plan it needs.
//!
//! The wire shape is fixed: clients read these exact field names.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// How a tier was found out.
pub mod source {
    /// The provider's API said so.
    pub const API: &str = "api";
    /// A webhook from the provider carried it: only a third-party plugin
    /// that takes webhooks says so; kept so its reports still read.
    pub const WEBHOOK: &str = "webhook";
    /// The member's settings said so.
    pub const CONFIG: &str = "config";
    /// Not found out yet.
    pub const UNKNOWN: &str = "unknown";
}

/// The tier id for a plan not found out yet.
pub const UNKNOWN_TIER: &str = "unknown";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct PluginTier {
    /// Machine key: e.g. "free", "ai_agent", "blue_ocean", "paid", "enterprise", "unknown".
    pub id: String,
    /// Human-readable label: e.g. "Free (shared line)", "AI Agent (dedicated)", "Blue Ocean", "Enterprise".
    pub label: String,
    /// How detected: "api", "config", "unknown".
    ///
    /// Third-party plugins that take webhooks may also report "webhook".
    #[serde(default)]
    pub source: String,
    /// Feature keys enabled on this tier (e.g. ["direct_dm", "typing", "media"]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available: Vec<String>,
    /// Features restricted/unavailable on this tier.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unavailable: Vec<TierRestriction>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct TierRestriction {
    /// Feature key (e.g. "group_create", "proactive_outbound", "dedicated_line").
    pub feature: String,
    /// Human-readable name (e.g. "Create group chats", "Proactive outbound messages").
    pub label: String,
    /// Plain-English reason / plan requirement (e.g. "Requires Blue Ocean plan").
    pub reason: String,
}

impl TierRestriction {
    pub fn new(feature: &str, label: &str, reason: &str) -> TierRestriction {
        TierRestriction { feature: feature.into(), label: label.into(), reason: reason.into() }
    }
}

impl PluginTier {
    /// A plan not found out yet: nothing is refused for it.
    pub fn unknown(label: &str, available: &[&str]) -> PluginTier {
        PluginTier {
            id: UNKNOWN_TIER.into(),
            label: label.into(),
            source: source::UNKNOWN.into(),
            available: available.iter().map(|f| (*f).to_owned()).collect(),
            unavailable: Vec::new(),
        }
    }

    /// Whether the plan is not known yet.
    pub fn is_unknown(&self) -> bool {
        self.id.is_empty() || self.id == UNKNOWN_TIER
    }

    /// The restriction on `feature` on this plan, if it has one. A feature
    /// the plan does not name either way is not restricted.
    pub fn restriction(&self, feature: &str) -> Option<&TierRestriction> {
        self.unavailable.iter().find(|r| r.feature == feature)
    }

    /// Whether `feature` may be used on this plan: anything not marked
    /// unavailable.
    pub fn allows(&self, feature: &str) -> bool {
        self.restriction(feature).is_none()
    }

    /// The words a plugin refuses a restricted feature in: the feature, the
    /// plan it is on and what it needs.
    pub fn refusal(&self, feature: &str) -> Option<String> {
        self.restriction(feature).map(|r| format!("{} is not available on the {} plan: {}", r.label, self.label, r.reason))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_wire_shape_is_the_contract() {
        let tier = PluginTier {
            id: "free".into(),
            label: "Free (shared line)".into(),
            source: source::API.into(),
            available: vec!["direct_dm".into()],
            unavailable: vec![TierRestriction::new("group_create", "Create group chats", "Requires Sendblue Blue Ocean plan")],
        };
        let json = serde_json::to_value(&tier).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "id": "free", "label": "Free (shared line)", "source": "api",
                "available": ["direct_dm"],
                "unavailable": [{ "feature": "group_create", "label": "Create group chats", "reason": "Requires Sendblue Blue Ocean plan" }]
            })
        );
        assert_eq!(serde_json::from_value::<PluginTier>(json).unwrap(), tier);
        assert!(!tier.allows("group_create") && tier.allows("direct_dm") && tier.allows("anything_else"));
        assert!(tier.refusal("group_create").unwrap().contains("Requires Sendblue Blue Ocean plan"));
        // Empty lists are left out, and a bare tier reads.
        let bare: PluginTier = serde_json::from_value(serde_json::json!({ "id": "unknown", "label": "Plan pending detection" })).unwrap();
        assert!(bare.is_unknown() && bare.source.is_empty());
        assert_eq!(serde_json::to_value(PluginTier::unknown("x", &[])).unwrap(), serde_json::json!({ "id": "unknown", "label": "x", "source": "unknown" }));
    }
}
