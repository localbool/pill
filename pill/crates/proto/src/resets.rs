//! What the hub's planner says of the saved resets (`hub.reset_plan`): a
//! verdict, the resets to spend and when, those that lapse soon, those that
//! more use would unlock, and for each provider and scope whether every reset
//! of it will be needed before it lapses. Shares are of the window a reset
//! clears, from 0 to 1; hours are of the account's own use at its recent pace. One account per
//! harness: nothing here weighs one account against another.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ids::Millis;

/// The plan, as of `at`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ResetPlan {
    pub at: Millis,
    /// Every saved reset left, on every account seen.
    pub banked: u32,
    pub verdict: Verdict,
    /// The verdict in plain words.
    pub line: String,
    /// The resets to spend, soonest first.
    #[serde(default)]
    pub steps: Vec<PlanStep>,
    /// Moments the account runs short and no reset is worth spending yet.
    #[serde(default)]
    pub held: Vec<HeldAt>,
    /// Resets that lapse within 72 hours, or in their last weekly cycle, and
    /// are not in the steps.
    #[serde(default)]
    pub expiring: Vec<ExpiringReset>,
    /// Resets below their claim threshold that more use would unlock.
    #[serde(default)]
    pub unlock: Vec<UnlockReset>,
    /// Per provider and scope.
    #[serde(default)]
    pub outlook: Vec<ScopeOutlook>,
}

/// The plan in one word, with what it is about.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Verdict {
    /// No saved reset at all.
    #[default]
    None,
    /// Nothing is short within the week: hold them all.
    Covered { days: u32 },
    /// Spend this one now.
    Spend { account: String, reset_id: String, scope: String, restores: f64, hours: f64 },
    /// This one lapses soon below its claim threshold.
    Unlock { account: String, reset_id: String, scope: String, expires_at: Option<Millis> },
    /// The next spend is later.
    Later { account: String, reset_id: String, at: Millis },
    /// Short, and nothing is worth spending yet.
    Hold,
}

/// One reset to spend.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PlanStep {
    pub account: String,
    pub provider: String,
    pub reset_id: String,
    pub label: String,
    pub scope: String,
    /// When: the plan's hour.
    pub at: Millis,
    /// Whether that is now.
    pub now: bool,
    /// The share of what it clears it gives back.
    pub restores: f64,
    /// About how many hours of the account's use that is.
    pub hours: f64,
    /// Of what it could give back at best.
    pub efficiency: f64,
    #[serde(default)]
    pub expires_at: Option<Millis>,
    /// Weekly cycles left before it lapses.
    pub cycles_left: u32,
    /// When what it clears would reset by itself.
    #[serde(default)]
    pub natural_reset_at: Option<Millis>,
    pub restarts_week: bool,
    /// When what it clears resets next after the spend.
    #[serde(default)]
    pub next_reset_at: Option<Millis>,
    /// The member armed it.
    pub armed: bool,
    /// Every reset of its scope will be needed before it lapses.
    pub scarce: bool,
    /// What a narrower reset of the same account would give back then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub narrower: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct HeldAt {
    pub provider: String,
    pub at: Millis,
    /// The best any reset would have returned of itself then.
    pub best_efficiency: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ExpiringReset {
    pub account: String,
    pub provider: String,
    pub reset_id: String,
    pub label: String,
    pub scope: String,
    #[serde(default)]
    pub expires_at: Option<Millis>,
    /// The best hour to spend it before it lapses.
    pub at: Millis,
    pub restores: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct UnlockReset {
    pub account: String,
    pub provider: String,
    pub reset_id: String,
    pub label: String,
    pub scope: String,
    #[serde(default)]
    pub expires_at: Option<Millis>,
    /// The models whose work would unlock it. Empty: all of the account's.
    #[serde(default)]
    pub models: Vec<String>,
    /// The share that must be used first, where known.
    #[serde(default)]
    pub min_usage: Option<f64>,
    /// Lapses within 72 hours.
    pub expiring_soon: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ScopeOutlook {
    pub provider: String,
    pub scope: String,
    pub banked: u32,
    /// The first of them to lapse.
    #[serde(default)]
    pub expires_at: Option<Millis>,
    /// How many the account will need before then, at its pace.
    pub needed: f64,
    /// Every one of them will be needed.
    pub scarce: bool,
}
