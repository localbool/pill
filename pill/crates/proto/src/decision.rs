//! The decision ledger (Wave HM-5): what a project's conversations settled
//! (a choice, a constraint, a reversal), kept as one small row per
//! decision, apart from the project's rules. A decision is provisional:
//! a later one supersedes it cleanly (`supersedes`), or it is retracted,
//! and neither pollutes the canonical rules.
//!
//! Nothing here names a project, a tool or a person: `title`, `statement`
//! and `rationale` are what the conversation said, held to clean lines.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ids::{DecisionId, Millis, ProjectId, ThreadId};
use crate::rows::Revision;

/// The longest `title`, in characters.
pub const DECISION_TITLE_MOST: usize = 120;
/// The longest `statement`, in characters.
pub const DECISION_STATEMENT_MOST: usize = 600;
/// The longest `rationale`, in characters.
pub const DECISION_RATIONALE_MOST: usize = 1_200;
/// The longest `message_id`, in characters.
pub const DECISION_MESSAGE_ID_MOST: usize = 200;
/// The most active decisions one project keeps: superseded and retracted
/// ones are not counted.
pub const DECISIONS_ACTIVE_MOST: i64 = 1_000;

/// Who stated a decision: the owner, or an agent (its claim, never the
/// owner's ruling).
///
/// The owner's: a member's, or what the hub captured from a member's own
/// message; an agent's: any thread's.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DecisionAuthor {
    Owner,
    /// A row that does not say is an agent's: never taken for the owner's.
    #[default]
    Agent,
}

impl DecisionAuthor {
    pub fn as_str(self) -> &'static str {
        match self {
            DecisionAuthor::Owner => "owner",
            DecisionAuthor::Agent => "agent",
        }
    }
}

/// Where a decision stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DecisionStatus {
    /// In force.
    #[default]
    Active,
    /// A later decision took its place (`superseded_by`): kept, for what
    /// was decided before.
    Superseded,
    /// Called off, with nothing in its place: out of recall and the pulse.
    Retracted,
}

impl DecisionStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            DecisionStatus::Active => "active",
            DecisionStatus::Superseded => "superseded",
            DecisionStatus::Retracted => "retracted",
        }
    }
}

/// One decision a project's conversation settled. Named `DecisionRow` as
/// [`crate::Decision`] is an overlap's verdict.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DecisionRow {
    pub id: DecisionId,
    pub project: ProjectId,
    /// What it is about, in one line.
    pub title: String,
    /// What was decided, in one line.
    pub statement: String,
    /// Why, when it was said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rationale: Option<String>,
    /// The Discussion it was settled in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<ThreadId>,
    /// The message that said it, in that thread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    /// Where in its thread's transcript it was settled: the piece of the
    /// message it came from (a capture), or the thread's newest piece as
    /// it was recorded. An edit of that thread at or before it retracts it
    /// ([`DecisionStatus::Retracted`]); none for one recorded outside a
    /// thread's history.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_seq: Option<u64>,
    #[serde(default)]
    pub decided_by: DecisionAuthor,
    #[serde(default)]
    pub status: DecisionStatus,
    /// The decision it took the place of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supersedes: Option<DecisionId>,
    /// The decision that took its place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub superseded_by: Option<DecisionId>,
    /// When it was decided.
    pub at: Millis,
    /// When it was last changed (superseded or retracted).
    pub updated_at: Millis,
    /// Integrations whose data its words came from (hub-stamped, never a
    /// caller's): purged with them, by `hub.retention_purge`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub retention_sources: Vec<crate::integrations::RetentionSource>,
    pub rev: Revision,
    pub created_rev: Revision,
}

/// `decision.record`: record a decision in a project. With `supersedes`,
/// the active decision of the same project it takes the place of is
/// marked superseded in the same step.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DecisionRecord {
    /// Left out by a project's thread: its own project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<ProjectId>,
    /// What it is about: one line, at most 120 characters.
    pub title: String,
    /// What was decided: one line, at most 600.
    pub statement: String,
    /// Why, at most 1200.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rationale: Option<String>,
    /// An active decision of the project it replaces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supersedes: Option<DecisionId>,
    /// The Discussion it was settled in: a thread's is its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<ThreadId>,
    /// The message that said it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    /// The hub's alone: the transcript piece of the message a capture came
    /// from. Never in a tool's schema; a thread's is its newest piece.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(skip)]
    pub source_seq: Option<u64>,
    /// Who stated it: a thread's is always `agent`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decided_by: Option<DecisionAuthor>,
    // The hub's alone: the retention-bound integrations the writing
    // thread called this session (`RetentionSource`). Kept out of the
    // tools' schemas; the hub replaces whatever a thread sends.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schemars(skip)]
    pub retention_sources: Vec<crate::integrations::RetentionSource>,
}

/// `decision.retract`: call an active decision off.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DecisionRetract {
    pub id: DecisionId,
}

/// Text held to one line and its most characters: trimmed, every control
/// character and run of whitespace one space, every invisible format mark
/// gone. Err naming `what` when empty or too long.
fn one_line(text: &str, what: &str, most: usize) -> Result<String, String> {
    let shown: String = text.chars().filter(|c| !crate::outward::is_format(*c)).collect();
    let line = shown.split(|c: char| c.is_whitespace() || c.is_control()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return Err(format!("say the decision's {what}"));
    }
    if line.chars().count() > most {
        return Err(format!("a decision's {what} holds at most {most} characters"));
    }
    Ok(line)
}

/// A decision's `title`, checked: one line, 1 to 120 characters.
pub fn decision_title(text: &str) -> Result<String, String> {
    one_line(text, "`title`", DECISION_TITLE_MOST)
}

/// A decision's `statement`, checked: one line, 1 to 600 characters.
pub fn decision_statement(text: &str) -> Result<String, String> {
    one_line(text, "`statement`", DECISION_STATEMENT_MOST)
}

/// A decision's `rationale`, checked: one line of at most 1200
/// characters; blank (or invisible marks alone) is none.
pub fn decision_rationale(text: Option<&str>) -> Result<Option<String>, String> {
    match text {
        Some(text) if !blank(text) => one_line(text, "`rationale`", DECISION_RATIONALE_MOST).map(Some),
        _ => Ok(None),
    }
}

/// Whether a text says nothing: whitespace, control characters and
/// invisible format marks alone.
fn blank(text: &str) -> bool {
    text.chars().all(|c| c.is_whitespace() || c.is_control() || crate::outward::is_format(c))
}

/// A decision's `message_id`, checked: one word of at most 200
/// characters; blank is none.
pub fn decision_message_id(text: Option<&str>) -> Result<Option<String>, String> {
    match text {
        Some(text) if !blank(text) => {
            let id = one_line(text, "`message_id`", DECISION_MESSAGE_ID_MOST)?;
            if id.contains(' ') {
                return Err("a decision's `message_id` is one word".into());
            }
            Ok(Some(id))
        }
        _ => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_are_held_to_clean_lines_within_their_limits() {
        assert_eq!(decision_title("  Database\n choice ").unwrap(), "Database choice");
        assert!(decision_title(" \u{200B} ").is_err());
        assert!(decision_title(&"x".repeat(121)).is_err());
        assert_eq!(decision_title(&"é".repeat(120)).unwrap().chars().count(), 120, "characters, not bytes");
        assert_eq!(decision_statement("Use\u{202E} Postgres\t16").unwrap(), "Use Postgres 16");
        assert!(decision_statement(&"y".repeat(601)).is_err());
        assert_eq!(decision_rationale(Some("   ")).unwrap(), None);
        assert_eq!(decision_rationale(None).unwrap(), None);
        // Invisible marks alone are blank, never refused (m6).
        assert_eq!(decision_rationale(Some("\u{200B}")).unwrap(), None);
        assert_eq!(decision_message_id(Some(" \u{FEFF}\u{200D} ")).unwrap(), None);
        assert!(decision_rationale(Some(&"z".repeat(1_201))).is_err());
        assert_eq!(decision_message_id(Some(" msg-1 ")).unwrap().as_deref(), Some("msg-1"));
        assert!(decision_message_id(Some("two words")).is_err());
    }

    #[test]
    fn a_row_that_does_not_say_is_an_active_agents_decision() {
        let row = serde_json::json!({
            "id": "dec_01JD0000000000000000000001", "project": "prj_01JD0000000000000000000002",
            "title": "t", "statement": "s", "at": 1, "updated_at": 1, "rev": 1, "created_rev": 1
        });
        let read: DecisionRow = serde_json::from_value(row).unwrap();
        assert_eq!((read.decided_by, read.status), (DecisionAuthor::Agent, DecisionStatus::Active));
        assert_eq!(serde_json::to_value(DecisionStatus::Superseded).unwrap(), "superseded");
        assert_eq!(serde_json::to_value(DecisionAuthor::Owner).unwrap(), "owner");
    }
}
