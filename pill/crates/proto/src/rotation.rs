//! Session rotation for channel and assistant threads.
//!
//! A thread that answers on a channel (the member's assistant thread, or a
//! contact's conversation) lives for weeks under one id: its contact routing,
//! its routines and its single chat stay on it. Its harness session should
//! not live as long. Past a while ([`DEFAULT_ROTATE_AFTER_MS`], four hours by
//! default) the hub rotates the session in place: the thread keeps its id,
//! and its next turn starts a fresh harness session told a short continuity
//! brief of what came before.
//!
//! A thread that is busy (a turn running, background work or helpers of its
//! own, asks open) is never cut short: it is nudged to wrap up and call
//! `thread.rotate` when ready, again every [`DEFAULT_NUDGE_EVERY_MS`], and
//! rotated by itself once it drains idle.
//!
//! What the record keeps is here: the thread's [`SessionRotation`] state and
//! the workspace's [`SessionRotationSettings`]. What the hub decides from
//! them lives in the hub (`session_rotation`).

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ids::Millis;

/// A channel thread's session rotates after this long by default: 4 hours.
pub const DEFAULT_ROTATE_AFTER_MS: Millis = 4 * 3_600_000;
/// A busy thread past its rotation time is nudged again this often by
/// default: every hour.
pub const DEFAULT_NUDGE_EVERY_MS: Millis = 3_600_000;
/// The least a rotation or nudge interval may be set to, when on: a minute.
pub const ROTATION_LEAST_MS: Millis = 60_000;
/// The most a rotation or nudge interval may be set to: 30 days.
pub const ROTATION_MOST_MS: Millis = 30 * 24 * 3_600_000;
/// The most characters of a handoff note kept for the next session.
pub const HANDOFF_MOST_CHARS: usize = 2_000;

fn is_zero(n: &u64) -> bool {
    *n == 0
}

/// Where a thread's harness session stands, kept on its row. Every field
/// defaults, so a row written before rotation reads as a thread on its first
/// session whose clock starts at its next turn.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct SessionRotation {
    /// When its current harness session began: stamped at its first turn,
    /// and again when a rotated session starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_started_at: Option<Millis>,
    /// When it was last nudged to wrap up and rotate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation_nudged_at: Option<Millis>,
    /// A rotation asked for and not done yet: its next turn starts a fresh
    /// session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation_pending: Option<PendingSessionRotation>,
    /// How many times its session has rotated: 0 on its first session.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub session_generation: u64,
    /// The turn frame (`{turn}:{message}`) whose fresh session the current
    /// one is, as the hub said with `started`: the same frame's answer said
    /// again (a link's retransmit, a node's inbox replaying it for a frame
    /// sent again) never starts another one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<String>,
}

impl SessionRotation {
    pub fn is_pending(&self) -> bool {
        self.rotation_pending.is_some()
    }
}

/// Who asked for a rotation.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RotationBy {
    /// The thread's own agent (`thread_rotate`).
    #[default]
    Agent,
    /// The member.
    Member,
    /// Another thread allowed to (its project's Hive).
    Hive,
    /// The hub, by the rotation policy: the thread was idle past its time.
    Policy,
    /// A routine whose thread reached its context ceiling: its context is
    /// cleared in place on the same thread before the routine's next turn.
    Routine,
}

/// What a rotation did to the thread's context, as its timeline divider
/// says: `rotated` carries the last messages over in a continuity brief;
/// `cleared` starts clean, replaying none of them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RotationKind {
    #[default]
    Rotated,
    Cleared,
}

fn default_true() -> bool {
    true
}

fn is_true(b: &bool) -> bool {
    *b
}

/// A rotation asked for and not done yet.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct PendingSessionRotation {
    pub requested_at: Millis,
    /// What the agent asked to be told on its next session: what is in
    /// flight, what it was about to do.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff_note: Option<String>,
    #[serde(default)]
    pub by: RotationBy,
    /// Whether the fresh session's brief carries the last messages over
    /// (`true`, a rotation), or starts clean with none of them replayed
    /// (`false`, a context clear). A row written before it was kept reads
    /// as a rotation.
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub include_recent: bool,
    /// The record's revision when it was last asked for or changed (its
    /// note, its mode): a brief made from it says the rotation as of this
    /// stamp, so a `started` for an older one keeps it pending. 0 on a row
    /// written before stamps were kept.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rev: u64,
    /// No brief for it was made before this revision: when it was first
    /// asked for, or when a session started while it stayed pending. A
    /// `started` that cannot say what it was told (the hub restarted)
    /// keeps it pending only when it changed since (`rev` past this).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub floor_rev: u64,
}

impl PendingSessionRotation {
    /// A rotation asked for at `rev`, unchanged since.
    pub fn asked(requested_at: Millis, handoff_note: Option<String>, by: RotationBy, include_recent: bool, rev: u64) -> Self {
        Self { requested_at, handoff_note, by, include_recent, rev, floor_rev: rev }
    }

    /// Whether a fresh session that started told the rotation as of
    /// `told` (its stamp; `None` when that is not known) leaves this one
    /// still owed: it changed after what that session was told.
    pub fn newer_than(&self, told: Option<u64>) -> bool {
        self.rev > told.unwrap_or(self.floor_rev)
    }

    /// What the fresh session's divider says it was.
    pub fn kind(&self) -> RotationKind {
        if self.include_recent { RotationKind::Rotated } else { RotationKind::Cleared }
    }
}

/// One rotation policy: how long a session lives, and how often a busy
/// thread past that is nudged. Left out, a field is the default; `0` turns
/// it off (no rotation at all for `after_ms`, a single nudge for
/// `nudge_ms`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct SessionRotationPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_ms: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nudge_ms: Option<Millis>,
}

/// The workspace's rotation settings (`workspace.set_session_rotation`):
/// its own policy, and any channel's own over it, by the channel's name.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct SessionRotationSettings {
    #[serde(default, flatten)]
    pub policy: SessionRotationPolicy,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub channels: BTreeMap<String, SessionRotationPolicy>,
}

impl SessionRotationSettings {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// The rotation in force for a thread on `channel` (None: the member's
    /// assistant thread, which answers on every assistant line): the
    /// channel's own fields first, then the workspace's, then the defaults.
    /// None when rotation is off there.
    pub fn effective(&self, channel: Option<&str>) -> Option<EffectiveRotation> {
        let own = channel.and_then(|name| self.channels.get(name));
        let after = own.and_then(|p| p.after_ms).or(self.policy.after_ms).unwrap_or(DEFAULT_ROTATE_AFTER_MS);
        let nudge = own.and_then(|p| p.nudge_ms).or(self.policy.nudge_ms).unwrap_or(DEFAULT_NUDGE_EVERY_MS);
        (after > 0).then_some(EffectiveRotation { after_ms: after, nudge_ms: nudge.max(0) })
    }
}

/// A rotation policy with its defaults filled in, and on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EffectiveRotation {
    pub after_ms: Millis,
    /// 0: nudged once, never again.
    pub nudge_ms: Millis,
}

/// Checks one interval a member sets: 0 (off), or a minute to 30 days.
pub fn check_interval(what: &str, ms: Option<Millis>) -> Result<(), String> {
    match ms {
        None | Some(0) => Ok(()),
        Some(ms) if (ROTATION_LEAST_MS..=ROTATION_MOST_MS).contains(&ms) => Ok(()),
        Some(ms) => Err(format!(
            "`{what}` is 0 (off) or from a minute ({ROTATION_LEAST_MS} ms) to 30 days ({ROTATION_MOST_MS} ms), not {ms} ms; null is the default"
        )),
    }
}

/// A handoff note as kept: trimmed, blank as none, cut at
/// [`HANDOFF_MOST_CHARS`] characters.
pub fn handoff_kept(note: Option<&str>) -> Option<String> {
    let note = note.map(str::trim).filter(|note| !note.is_empty())?;
    if note.chars().count() <= HANDOFF_MOST_CHARS {
        return Some(note.to_owned());
    }
    let cut: String = note.chars().take(HANDOFF_MOST_CHARS).collect();
    Some(format!("{}…", cut.trim_end()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_four_hours_and_hourly_nudges() {
        let settings = SessionRotationSettings::default();
        assert!(settings.is_default());
        let on = settings.effective(Some("imessage")).expect("on by default");
        assert_eq!(on, EffectiveRotation { after_ms: 14_400_000, nudge_ms: 3_600_000 });
        assert_eq!(settings.effective(None), Some(on));
    }

    #[test]
    fn a_channel_overrides_the_workspace_and_zero_turns_it_off() {
        let mut settings = SessionRotationSettings { policy: SessionRotationPolicy { after_ms: Some(7_200_000), nudge_ms: None }, ..Default::default() };
        settings.channels.insert("telegram".into(), SessionRotationPolicy { after_ms: Some(0), nudge_ms: None });
        settings.channels.insert("slack".into(), SessionRotationPolicy { after_ms: None, nudge_ms: Some(600_000) });
        assert_eq!(settings.effective(Some("imessage")), Some(EffectiveRotation { after_ms: 7_200_000, nudge_ms: 3_600_000 }));
        assert_eq!(settings.effective(Some("telegram")), None);
        assert_eq!(settings.effective(Some("slack")), Some(EffectiveRotation { after_ms: 7_200_000, nudge_ms: 600_000 }));
    }

    #[test]
    fn old_rows_read_as_a_first_session_and_write_nothing_new() {
        #[derive(Serialize, Deserialize, Default, PartialEq, Debug)]
        struct Row {
            #[serde(default)]
            id: String,
            #[serde(flatten)]
            rotation: SessionRotation,
        }
        let row: Row = serde_json::from_value(serde_json::json!({ "id": "t" })).expect("old row");
        assert_eq!(row.rotation, SessionRotation::default());
        assert_eq!(serde_json::to_value(&row).unwrap(), serde_json::json!({ "id": "t" }));
        let pending = Row {
            id: "t".into(),
            rotation: SessionRotation {
                session_started_at: Some(5),
                rotation_nudged_at: None,
                rotation_pending: Some(PendingSessionRotation::asked(9, Some("note".into()), RotationBy::Agent, true, 0)),
                session_generation: 2,
                started_by: None,
            },
        };
        let back: Row = serde_json::from_value(serde_json::to_value(&pending).unwrap()).unwrap();
        assert_eq!(back, pending);
    }

    #[test]
    fn a_pending_rotation_reads_as_one_with_recent_messages_unless_it_clears() {
        let old: PendingSessionRotation = serde_json::from_value(serde_json::json!({ "requested_at": 9, "by": "agent" })).expect("an old row");
        assert!(old.include_recent);
        assert_eq!(old.kind(), RotationKind::Rotated);
        assert!(serde_json::to_value(&old).unwrap().get("include_recent").is_none(), "a rotation writes nothing new");
        let clear = PendingSessionRotation::asked(9, None, RotationBy::Routine, false, 0);
        let said = serde_json::to_value(&clear).unwrap();
        assert_eq!(said["include_recent"], false);
        assert_eq!(said["by"], "routine");
        let back: PendingSessionRotation = serde_json::from_value(said).unwrap();
        assert_eq!(back, clear);
        assert_eq!(back.kind(), RotationKind::Cleared);
        assert_eq!(serde_json::to_value(RotationKind::Cleared).unwrap(), "cleared");
        assert_eq!(serde_json::to_value(RotationKind::Rotated).unwrap(), "rotated");
        assert_eq!(RotationKind::default(), RotationKind::Rotated);
    }

    #[test]
    fn stamps_read_as_zero_on_old_rows_and_say_what_is_newer() {
        let old: PendingSessionRotation = serde_json::from_value(serde_json::json!({ "requested_at": 9, "handoff_note": "n" })).expect("an old row");
        assert_eq!((old.rev, old.floor_rev), (0, 0));
        assert!(serde_json::to_value(&old).unwrap().get("rev").is_none(), "an unstamped row writes nothing new");
        // Unstamped, or told as of its stamp: done with.
        assert!(!old.newer_than(None));
        assert!(!old.newer_than(Some(0)));
        let mut pending = PendingSessionRotation::asked(9, Some("n".into()), RotationBy::Agent, true, 40);
        assert!(!pending.newer_than(Some(40)), "told as of its own stamp");
        assert!(pending.newer_than(Some(39)), "changed after what was told");
        assert!(!pending.newer_than(None), "not known what was told, and unchanged since it was asked: done with");
        pending.rev = 41;
        assert!(pending.newer_than(None), "not known what was told, and changed since it was asked: still owed");
        let said = serde_json::to_value(&pending).unwrap();
        assert_eq!((said["rev"].as_u64(), said["floor_rev"].as_u64()), (Some(41), Some(40)));
        let back: PendingSessionRotation = serde_json::from_value(said).unwrap();
        assert_eq!(back, pending);
        let row = SessionRotation { started_by: Some("t1:m1".into()), ..Default::default() };
        let back: SessionRotation = serde_json::from_value(serde_json::to_value(&row).unwrap()).unwrap();
        assert_eq!(back, row);
    }

    #[test]
    fn intervals_are_off_or_a_minute_to_thirty_days() {
        assert!(check_interval("after_ms", None).is_ok());
        assert!(check_interval("after_ms", Some(0)).is_ok());
        assert!(check_interval("after_ms", Some(60_000)).is_ok());
        assert!(check_interval("after_ms", Some(59_999)).is_err());
        assert!(check_interval("after_ms", Some(-1)).is_err());
        assert!(check_interval("after_ms", Some(ROTATION_MOST_MS + 1)).is_err());
    }

    #[test]
    fn a_handoff_is_trimmed_and_capped() {
        assert_eq!(handoff_kept(None), None);
        assert_eq!(handoff_kept(Some("  \n ")), None);
        assert_eq!(handoff_kept(Some(" wrap up X ")).as_deref(), Some("wrap up X"));
        let long = "é".repeat(HANDOFF_MOST_CHARS + 50);
        let kept = handoff_kept(Some(&long)).unwrap();
        assert_eq!(kept.chars().count(), HANDOFF_MOST_CHARS + 1);
        assert!(kept.ends_with('…'));
    }
}
