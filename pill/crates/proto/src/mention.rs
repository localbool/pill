//! Who a message tags: a role of the thread's project, a model, or a project.
//!
//! A message to a thread may tag roles (in a project's discussion: "do this
//! with @Review"), models (in a thread outside any project, which works
//! across harnesses by model rather than by role), or projects of the
//! workspace (anywhere the thread can see them: "ask @Website about it"). The tags travel with the
//! message as data, beside its words: the record checks each one when the
//! message is sent, the hub tells the turn's agent what was tagged, and the
//! transcript keeps them on the message so it is drawn with them.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ids::{ProjectId, RoleId};

/// The most tags one message carries.
pub const MAX_MENTIONS: usize = 16;

/// The longest label a model tag may carry, in characters.
pub const MAX_MENTION_LABEL: usize = 80;

/// One tag: role, model or project.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TurnMention {
    // Role of the thread's project, or of the workspace, tagged in a project's
    // thread. The record fills `name` with the role's own name.
    Role {
        role: RoleId,
        // Display label (defaults to the role's own name).
        #[serde(default)]
        name: String,
    },
    // Model, by its name in the record, optionally with the harness that runs
    // it, an effort it offers, and a display label (at most 80 characters).
    Model {
        model: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        harness: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    // Project of the workspace, tagged in any thread that can see it. The
    // record fills `name` with the project's own name.
    Project {
        project: ProjectId,
        // Display label (filled by the record with the project's own name).
        #[serde(default)]
        name: String,
    },
}

impl TurnMention {
    /// What the tag reads as, without the `@`.
    pub fn shown(&self) -> &str {
        match self {
            TurnMention::Role { name, .. } => name,
            TurnMention::Model { model, label, .. } => label.as_deref().unwrap_or(model),
            TurnMention::Project { name, .. } => name,
        }
    }

    /// Two tags of the same role, of the same model in the same harness, or
    /// of the same project, are one tag.
    pub fn same(&self, other: &TurnMention) -> bool {
        match (self, other) {
            (TurnMention::Role { role: a, .. }, TurnMention::Role { role: b, .. }) => a == b,
            (TurnMention::Model { model: a, harness: ha, .. }, TurnMention::Model { model: b, harness: hb, .. }) => a == b && ha == hb,
            (TurnMention::Project { project: a, .. }, TurnMention::Project { project: b, .. }) => a == b,
            _ => false,
        }
    }
}

/// `mentions` with each tag once, in the order first given.
pub fn dedupe_mentions(mentions: &[TurnMention]) -> Vec<TurnMention> {
    let mut out: Vec<TurnMention> = Vec::new();
    for m in mentions {
        if !out.iter().any(|o| o.same(m)) {
            out.push(m.clone());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_role_tag_reads_and_writes_with_its_kind() {
        let role = RoleId::parse("rol_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap();
        let tag = TurnMention::Role { role: role.clone(), name: "Review".into() };
        let v = serde_json::to_value(&tag).unwrap();
        assert_eq!(v, json!({ "kind": "role", "role": role, "name": "Review" }));
        let back: TurnMention = serde_json::from_value(json!({ "kind": "role", "role": role })).unwrap();
        assert_eq!(back, TurnMention::Role { role, name: String::new() });
    }

    #[test]
    fn a_model_tag_leaves_out_what_it_does_not_say() {
        let tag = TurnMention::Model { model: "opus".into(), harness: None, effort: None, label: None };
        assert_eq!(serde_json::to_value(&tag).unwrap(), json!({ "kind": "model", "model": "opus" }));
        assert_eq!(tag.shown(), "opus");
        let labelled: TurnMention = serde_json::from_value(json!({ "kind": "model", "model": "opus", "harness": "claude", "effort": "high", "label": "Opus" })).unwrap();
        assert_eq!(labelled.shown(), "Opus");
    }

    #[test]
    fn the_same_tag_twice_is_one() {
        let a = TurnMention::Model { model: "opus".into(), harness: Some("claude".into()), effort: None, label: None };
        let b = TurnMention::Model { model: "opus".into(), harness: Some("claude".into()), effort: Some("high".into()), label: None };
        let c = TurnMention::Model { model: "opus".into(), harness: Some("other".into()), effort: None, label: None };
        assert_eq!(dedupe_mentions(&[a.clone(), b, c.clone()]), vec![a, c]);
    }

    #[test]
    fn a_project_tag_reads_and_writes_with_its_kind() {
        let project = ProjectId::parse("prj_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap();
        let tag = TurnMention::Project { project: project.clone(), name: "Website".into() };
        assert_eq!(serde_json::to_value(&tag).unwrap(), json!({ "kind": "project", "project": project, "name": "Website" }));
        assert_eq!(tag.shown(), "Website");
        let back: TurnMention = serde_json::from_value(json!({ "kind": "project", "project": project })).unwrap();
        assert_eq!(back, TurnMention::Project { project, name: String::new() });
    }

    #[test]
    fn the_same_project_twice_is_one_and_never_a_role_of_its_name() {
        let p = ProjectId::parse("prj_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap();
        let q = ProjectId::parse("prj_01ARZ3NDEKTSV4RRFFQ69G5FAW").unwrap();
        let a = TurnMention::Project { project: p.clone(), name: "Website".into() };
        let b = TurnMention::Project { project: p, name: "Renamed".into() };
        let c = TurnMention::Project { project: q, name: "Website".into() };
        let r = TurnMention::Role { role: RoleId::parse("rol_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap(), name: "Website".into() };
        assert!(!a.same(&r));
        assert_eq!(dedupe_mentions(&[a.clone(), b, c.clone(), r.clone()]), vec![a, c, r]);
    }
}
