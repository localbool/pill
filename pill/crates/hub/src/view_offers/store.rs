//! `view_offers.db`: the hub's private SQLite of what each member was
//! offered and answered, per scope. Never the record's, never synced across
//! members: no row of it reaches `record.rows`, a sync snapshot, a frame or
//! a URL. Bound parameters alone; no SQL is taken from anyone. Its evidence
//! is a fingerprint of coarse signal classes and bucketed counts, never a
//! message, a filename or a provider's record.
//!
//! - `view_offer_state`: one row per `(workspace, member, scope, workflow
//!   family, candidate family)`, compare-and-set on `cas_rev`. A workflow
//!   dismissed whole keeps one more row whose candidate family is
//!   [`WHOLE_WORKFLOW`].
//! - `view_offer_scope_lease`: one row per `(workspace, member, scope)`:
//!   the one card shown now, and the last unsolicited impression, a lease
//!   every proactive path shares (at most one per
//!   [`VIEW_OFFER_IMPRESSION_WINDOW_MS`]).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use pill_proto::view_offers::{ViewOfferAction, ViewOfferCard, VIEW_OFFER_IMPRESSION_WINDOW_MS, VIEW_OFFER_NOT_NOW_COOLDOWN_MS};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

/// The hub's file of it, beside the record.
pub const FILE: &str = "view_offers.db";

/// `last_impression_at` of a scope that never had one (any real time,
/// the clock's zero included, is one).
const NO_IMPRESSION: i64 = i64::MIN;

/// The candidate family of a workflow's whole-workflow dismissal row.
pub const WHOLE_WORKFLOW: &str = "*";

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS view_offer_state (
    workspace_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    workflow_family TEXT NOT NULL,
    candidate_family TEXT NOT NULL,
    state TEXT NOT NULL,
    cas_rev INTEGER NOT NULL,
    evidence_fingerprint TEXT NOT NULL,
    last_shown_at INTEGER NOT NULL,
    cooldown_until INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    active_offer_json TEXT,
    PRIMARY KEY (workspace_id, member_id, scope_key, workflow_family, candidate_family)
);
CREATE TABLE IF NOT EXISTS view_offer_scope_lease (
    workspace_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    last_impression_at INTEGER NOT NULL,
    impression_source TEXT NOT NULL,
    active_workflow_family TEXT,
    active_candidate_family TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, member_id, scope_key)
);
";

/// Where a family's state is kept.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct FamilyKey {
    pub member: String,
    pub scope_key: String,
    pub workflow_family: String,
    pub candidate_family: String,
}

/// A family's state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OfferState {
    /// Its card is shown now.
    Active,
    /// No card, nothing quieted: never shown, reset, or its card let go
    /// as stale.
    Idle,
    /// `Not now`: quiet until its cooldown passes and new evidence comes.
    NotNow,
    /// `Dismiss`: quiet until a deliberate reset.
    Dismissed,
    /// `Dismiss` of the whole workflow: every candidate in it quiet until a
    /// deliberate reset.
    WorkflowDismissed,
}

impl OfferState {
    pub fn as_str(self) -> &'static str {
        match self {
            OfferState::Active => "active",
            OfferState::Idle => "idle",
            OfferState::NotNow => "not_now",
            OfferState::Dismissed => "dismissed",
            OfferState::WorkflowDismissed => "workflow_dismissed",
        }
    }

    fn parse(text: &str) -> OfferState {
        match text {
            "active" => OfferState::Active,
            "not_now" => OfferState::NotNow,
            "dismissed" => OfferState::Dismissed,
            "workflow_dismissed" => OfferState::WorkflowDismissed,
            _ => OfferState::Idle,
        }
    }
}

/// One family's row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OfferRow {
    pub workflow_family: String,
    pub candidate_family: String,
    pub state: OfferState,
    pub cas_rev: u64,
    pub fingerprint: String,
    pub last_shown_at: i64,
    pub cooldown_until: i64,
    pub active: Option<ViewOfferCard>,
}

/// One scope's lease.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ScopeLease {
    /// The last unsolicited impression, any path's.
    pub last_impression_at: Option<i64>,
    pub source: String,
    /// The family whose card is shown now.
    pub active: Option<(String, String)>,
}

impl ScopeLease {
    /// Whether another unsolicited impression may be made at `now`.
    pub fn open_at(&self, now: i64) -> bool {
        self.active.is_none() && self.last_impression_at.is_none_or(|at| now.saturating_sub(at) >= VIEW_OFFER_IMPRESSION_WINDOW_MS)
    }
}

/// Why a family stays quiet whatever its score, from its rows alone: one
/// dismissed (or its workflow), or `Not now` still cooling down or with
/// the same evidence as when it was said.
pub fn quieted(rows: &[OfferRow], workflow_family: &str, candidate_family: &str, fingerprint: &str, now: i64) -> Option<&'static str> {
    if rows.iter().any(|r| r.workflow_family == workflow_family && r.candidate_family == WHOLE_WORKFLOW && r.state == OfferState::WorkflowDismissed) {
        return Some("workflow_dismissed");
    }
    let row = rows.iter().find(|r| r.workflow_family == workflow_family && r.candidate_family == candidate_family)?;
    match row.state {
        OfferState::Dismissed => Some("dismissed"),
        OfferState::WorkflowDismissed => Some("workflow_dismissed"),
        OfferState::NotNow if now < row.cooldown_until => Some("not_now_cooldown"),
        OfferState::NotNow if row.fingerprint == fingerprint => Some("not_now_same_evidence"),
        _ => None,
    }
}

/// What admitting an earned card came to: a short-lived answer, never
/// kept, so its card is held inline.
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum Admit {
    /// Shown: the card, at its new revision.
    Shown(ViewOfferCard),
    /// Not shown, nothing burned or changed.
    Quiet(&'static str),
}

/// What an answer to a card came to: a short-lived answer, never kept.
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(clippy::large_enum_variant)]
pub enum Responded {
    Done { state: OfferState, cas_rev: u64, card: Option<ViewOfferCard> },
    /// Another device answered first: the revision now.
    Conflict { cas_rev: u64 },
    NotFound,
    Invalid(&'static str),
}

/// The store, opened when first used.
pub struct Store {
    path: PathBuf,
    conn: Mutex<Option<Connection>>,
}

fn fail(err: rusqlite::Error) -> String {
    format!("view offers: {err}")
}

fn card_json(card: &ViewOfferCard) -> Result<String, String> {
    serde_json::to_string(card).map_err(|err| format!("view offers: {err}"))
}

fn read_row(tx: &Transaction<'_>, workspace: &str, member: &str, scope: &str, workflow: &str, candidate: &str) -> Result<Option<OfferRow>, String> {
    tx.query_row(
        "SELECT state, cas_rev, evidence_fingerprint, last_shown_at, cooldown_until, active_offer_json FROM view_offer_state
         WHERE workspace_id = ?1 AND member_id = ?2 AND scope_key = ?3 AND workflow_family = ?4 AND candidate_family = ?5",
        params![workspace, member, scope, workflow, candidate],
        |row| {
            let active: Option<String> = row.get(5)?;
            Ok(OfferRow {
                workflow_family: workflow.to_owned(),
                candidate_family: candidate.to_owned(),
                state: OfferState::parse(&row.get::<_, String>(0)?),
                cas_rev: row.get::<_, i64>(1)? as u64,
                fingerprint: row.get(2)?,
                last_shown_at: row.get(3)?,
                cooldown_until: row.get(4)?,
                active: active.and_then(|json| serde_json::from_str(&json).ok()),
            })
        },
    )
    .optional()
    .map_err(fail)
}

#[allow(clippy::too_many_arguments)]
fn write_row(tx: &Transaction<'_>, workspace: &str, member: &str, scope: &str, workflow: &str, candidate: &str, state: OfferState, cas_rev: u64, fingerprint: &str, last_shown_at: i64, cooldown_until: i64, active: Option<&str>, now: i64) -> Result<(), String> {
    tx.execute(
        "INSERT INTO view_offer_state (workspace_id, member_id, scope_key, workflow_family, candidate_family, state, cas_rev, evidence_fingerprint, last_shown_at, cooldown_until, updated_at, active_offer_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT (workspace_id, member_id, scope_key, workflow_family, candidate_family) DO UPDATE SET
           state = excluded.state, cas_rev = excluded.cas_rev, evidence_fingerprint = excluded.evidence_fingerprint, last_shown_at = excluded.last_shown_at,
           cooldown_until = excluded.cooldown_until, updated_at = excluded.updated_at, active_offer_json = excluded.active_offer_json",
        params![workspace, member, scope, workflow, candidate, state.as_str(), cas_rev as i64, fingerprint, last_shown_at, cooldown_until, now, active],
    )
    .map(|_| ())
    .map_err(fail)
}

fn read_lease(tx: &Transaction<'_>, workspace: &str, member: &str, scope: &str) -> Result<ScopeLease, String> {
    let found = tx
        .query_row(
            "SELECT last_impression_at, impression_source, active_workflow_family, active_candidate_family FROM view_offer_scope_lease WHERE workspace_id = ?1 AND member_id = ?2 AND scope_key = ?3",
            params![workspace, member, scope],
            |row| {
                let at: i64 = row.get(0)?;
                let workflow: Option<String> = row.get(2)?;
                let candidate: Option<String> = row.get(3)?;
                Ok(ScopeLease { last_impression_at: (at != NO_IMPRESSION).then_some(at), source: row.get(1)?, active: workflow.zip(candidate) })
            },
        )
        .optional()
        .map_err(fail)?;
    Ok(found.unwrap_or_default())
}

fn write_lease(tx: &Transaction<'_>, workspace: &str, member: &str, scope: &str, lease: &ScopeLease, now: i64) -> Result<(), String> {
    let (workflow, candidate) = match &lease.active {
        Some((w, c)) => (Some(w.as_str()), Some(c.as_str())),
        None => (None, None),
    };
    tx.execute(
        "INSERT INTO view_offer_scope_lease (workspace_id, member_id, scope_key, last_impression_at, impression_source, active_workflow_family, active_candidate_family, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT (workspace_id, member_id, scope_key) DO UPDATE SET
           last_impression_at = excluded.last_impression_at, impression_source = excluded.impression_source,
           active_workflow_family = excluded.active_workflow_family, active_candidate_family = excluded.active_candidate_family, updated_at = excluded.updated_at",
        params![workspace, member, scope, lease.last_impression_at.unwrap_or(NO_IMPRESSION), lease.source, workflow, candidate, now],
    )
    .map(|_| ())
    .map_err(fail)
}

impl Store {
    pub fn at(dir: &Path) -> Store {
        Store { path: dir.join(FILE), conn: Mutex::new(None) }
    }

    /// Runs `f` in one immediate transaction: every read and write of an
    /// admission or an answer is one atomic step, so two devices never
    /// both win.
    fn tx<T>(&self, f: impl FnOnce(&Transaction<'_>, &str) -> Result<T, String>) -> Result<T, String> {
        let mut held = self.conn.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if held.is_none() {
            let conn = Connection::open(&self.path).map_err(fail)?;
            conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;").map_err(fail)?;
            conn.execute_batch(SCHEMA).map_err(fail)?;
            *held = Some(conn);
        }
        let conn = held.as_mut().expect("opened above");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(fail)?;
        let out = f(&tx, pill_proto::WORKSPACE_KEY)?;
        tx.commit().map_err(fail)?;
        Ok(out)
    }

    /// Every family's row of a member's scope.
    pub fn rows(&self, member: &str, scope: &str) -> Result<Vec<OfferRow>, String> {
        self.tx(|tx, workspace| {
            let mut statement = tx
                .prepare(
                    "SELECT workflow_family, candidate_family, state, cas_rev, evidence_fingerprint, last_shown_at, cooldown_until, active_offer_json FROM view_offer_state
                     WHERE workspace_id = ?1 AND member_id = ?2 AND scope_key = ?3 ORDER BY workflow_family, candidate_family",
                )
                .map_err(fail)?;
            let rows = statement
                .query_map(params![workspace, member, scope], |row| {
                    let active: Option<String> = row.get(7)?;
                    Ok(OfferRow {
                        workflow_family: row.get(0)?,
                        candidate_family: row.get(1)?,
                        state: OfferState::parse(&row.get::<_, String>(2)?),
                        cas_rev: row.get::<_, i64>(3)? as u64,
                        fingerprint: row.get(4)?,
                        last_shown_at: row.get(5)?,
                        cooldown_until: row.get(6)?,
                        active: active.and_then(|json| serde_json::from_str(&json).ok()),
                    })
                })
                .map_err(fail)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(fail)?;
            Ok(rows)
        })
    }

    /// One family's row.
    pub fn row(&self, key: &FamilyKey) -> Result<Option<OfferRow>, String> {
        self.tx(|tx, workspace| read_row(tx, workspace, &key.member, &key.scope_key, &key.workflow_family, &key.candidate_family))
    }

    /// A member's scope's lease.
    pub fn lease(&self, member: &str, scope: &str) -> Result<ScopeLease, String> {
        self.tx(|tx, workspace| read_lease(tx, workspace, member, scope))
    }

    /// The card shown now in a member's scope, with its family's row.
    pub fn current(&self, member: &str, scope: &str) -> Result<Option<OfferRow>, String> {
        self.tx(|tx, workspace| {
            let lease = read_lease(tx, workspace, member, scope)?;
            let Some((workflow, candidate)) = lease.active else { return Ok(None) };
            let row = read_row(tx, workspace, member, scope, &workflow, &candidate)?;
            Ok(row.filter(|r| r.state == OfferState::Active && r.active.is_some()))
        })
    }

    /// Shows an earned card, all checks made again inside one transaction:
    /// the same evidence (or a repeated event) is a no-op that burns
    /// nothing; a dismissed family, a workflow dismissed whole or `Not now`
    /// cooling down stays quiet; a card already shown, or an impression
    /// within the window, holds the scope's lease.
    pub fn admit(&self, key: &FamilyKey, fingerprint: &str, card: &ViewOfferCard, now: i64) -> Result<Admit, String> {
        self.tx(|tx, workspace| {
            let (member, scope) = (key.member.as_str(), key.scope_key.as_str());
            let mut rows = Vec::new();
            if let Some(whole) = read_row(tx, workspace, member, scope, &key.workflow_family, WHOLE_WORKFLOW)? {
                rows.push(whole);
            }
            let row = read_row(tx, workspace, member, scope, &key.workflow_family, &key.candidate_family)?;
            if let Some(row) = &row {
                rows.push(row.clone());
                if !row.fingerprint.is_empty() && row.fingerprint == fingerprint {
                    return Ok(Admit::Quiet("same_evidence"));
                }
            }
            if let Some(why) = quieted(&rows, &key.workflow_family, &key.candidate_family, fingerprint, now) {
                return Ok(Admit::Quiet(why));
            }
            let mut lease = read_lease(tx, workspace, member, scope)?;
            if let Some((workflow, candidate)) = &lease.active {
                let live = read_row(tx, workspace, member, scope, workflow, candidate)?.is_some_and(|r| r.state == OfferState::Active);
                if live {
                    return Ok(Admit::Quiet("card_active"));
                }
                lease.active = None;
            }
            if !lease.open_at(now) {
                return Ok(Admit::Quiet("impression_window"));
            }
            let cas_rev = row.as_ref().map_or(0, |r| r.cas_rev) + 1;
            let card = ViewOfferCard { cas_rev, ..card.clone() };
            write_row(tx, workspace, member, scope, &key.workflow_family, &key.candidate_family, OfferState::Active, cas_rev, fingerprint, now, 0, Some(&card_json(&card)?), now)?;
            lease.last_impression_at = Some(now);
            lease.source = "view_offer".to_owned();
            lease.active = Some((key.workflow_family.clone(), key.candidate_family.clone()));
            write_lease(tx, workspace, member, scope, &lease, now)?;
            Ok(Admit::Shown(card))
        })
    }

    /// One answer to a family's card, compare-and-set on its revision.
    pub fn respond(&self, key: &FamilyKey, action: ViewOfferAction, offer_id: Option<&str>, expected_rev: u64, whole_workflow: bool, now: i64) -> Result<Responded, String> {
        self.tx(|tx, workspace| {
            let (member, scope, workflow, candidate) = (key.member.as_str(), key.scope_key.as_str(), key.workflow_family.as_str(), key.candidate_family.as_str());
            if candidate == WHOLE_WORKFLOW {
                return Ok(Responded::Invalid("name the candidate family; `whole_workflow` answers for the whole workflow"));
            }
            let Some(row) = read_row(tx, workspace, member, scope, workflow, candidate)? else { return Ok(Responded::NotFound) };
            if row.cas_rev != expected_rev {
                return Ok(Responded::Conflict { cas_rev: row.cas_rev });
            }
            let shown = row.state == OfferState::Active && row.active.as_ref().is_some_and(|card| offer_id == Some(card.offer_id.as_str()));
            if action != ViewOfferAction::Reset && !shown {
                return Ok(if row.state == OfferState::Active { Responded::NotFound } else { Responded::Invalid("that card is not shown now") });
            }
            let mut lease = read_lease(tx, workspace, member, scope)?;
            let let_go = |lease: &mut ScopeLease| {
                if lease.active.as_ref().is_some_and(|(w, c)| w == workflow && c == candidate) {
                    lease.active = None;
                    true
                } else {
                    false
                }
            };
            let cas_rev = row.cas_rev + 1;
            let (state, card) = match action {
                // Seen, nothing else: never pins, connects, binds or makes a View.
                ViewOfferAction::Preview => return Ok(Responded::Done { state: row.state, cas_rev: row.cas_rev, card: row.active }),
                ViewOfferAction::NotNow => {
                    write_row(tx, workspace, member, scope, workflow, candidate, OfferState::NotNow, cas_rev, &row.fingerprint, row.last_shown_at, now + VIEW_OFFER_NOT_NOW_COOLDOWN_MS, None, now)?;
                    (OfferState::NotNow, None)
                }
                ViewOfferAction::Dismiss => {
                    let state = if whole_workflow { OfferState::WorkflowDismissed } else { OfferState::Dismissed };
                    write_row(tx, workspace, member, scope, workflow, candidate, state, cas_rev, &row.fingerprint, row.last_shown_at, 0, None, now)?;
                    if whole_workflow {
                        let whole = read_row(tx, workspace, member, scope, workflow, WHOLE_WORKFLOW)?;
                        let rev = whole.map_or(0, |w| w.cas_rev) + 1;
                        write_row(tx, workspace, member, scope, workflow, WHOLE_WORKFLOW, OfferState::WorkflowDismissed, rev, "", 0, 0, None, now)?;
                    }
                    (state, None)
                }
                ViewOfferAction::Reset => {
                    write_row(tx, workspace, member, scope, workflow, candidate, OfferState::Idle, cas_rev, "", row.last_shown_at, 0, None, now)?;
                    if whole_workflow {
                        if let Some(whole) = read_row(tx, workspace, member, scope, workflow, WHOLE_WORKFLOW)? {
                            write_row(tx, workspace, member, scope, workflow, WHOLE_WORKFLOW, OfferState::Idle, whole.cas_rev + 1, "", 0, 0, None, now)?;
                        }
                    }
                    (OfferState::Idle, None)
                }
            };
            if let_go(&mut lease) {
                write_lease(tx, workspace, member, scope, &lease, now)?;
            }
            Ok(Responded::Done { state, cas_rev, card })
        })
    }

    /// Lets the card read as stale go (its grants, scope or live state
    /// changed): nothing quieted, its evidence kept so the same evidence
    /// never shows it again. Compare-and-set on the card read: only while
    /// that family's card is still the one shown, at the revision read, so
    /// a card another device answered or admitted since is never let go.
    /// Whether it was let go.
    pub fn cancel_active(&self, key: &FamilyKey, expected_rev: u64, now: i64) -> Result<bool, String> {
        self.tx(|tx, workspace| {
            let (member, scope) = (key.member.as_str(), key.scope_key.as_str());
            let mut lease = read_lease(tx, workspace, member, scope)?;
            if lease.active.as_ref() != Some(&(key.workflow_family.clone(), key.candidate_family.clone())) {
                return Ok(false);
            }
            let Some(row) = read_row(tx, workspace, member, scope, &key.workflow_family, &key.candidate_family)? else { return Ok(false) };
            if row.state != OfferState::Active || row.cas_rev != expected_rev {
                return Ok(false);
            }
            write_row(tx, workspace, member, scope, &key.workflow_family, &key.candidate_family, OfferState::Idle, row.cas_rev + 1, &row.fingerprint, row.last_shown_at, 0, None, now)?;
            lease.active = None;
            write_lease(tx, workspace, member, scope, &lease, now)?;
            Ok(true)
        })
    }

    /// Takes the scope's unsolicited-impression lease for `source` when it
    /// is open (no card shown, none in the window), in one step.
    pub fn try_claim_proactive_lease(&self, member: &str, scope: &str, source: &str, now: i64) -> Result<bool, String> {
        self.tx(|tx, workspace| {
            let mut lease = read_lease(tx, workspace, member, scope)?;
            if !lease.open_at(now) {
                return Ok(false);
            }
            lease.last_impression_at = Some(now);
            lease.source = source.to_owned();
            write_lease(tx, workspace, member, scope, &lease, now)?;
            Ok(true)
        })
    }

    /// Records an unsolicited impression another path made (`source`).
    pub fn record_proactive_impression(&self, member: &str, scope: &str, source: &str, now: i64) -> Result<(), String> {
        self.tx(|tx, workspace| {
            let mut lease = read_lease(tx, workspace, member, scope)?;
            lease.last_impression_at = Some(now);
            lease.source = source.to_owned();
            write_lease(tx, workspace, member, scope, &lease, now)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 24 * 60 * 60 * 1000;

    fn key(member: &str, candidate: &str) -> FamilyKey {
        FamilyKey { member: member.into(), scope_key: "prj_01JD0000000000000000000001".into(), workflow_family: "finance".into(), candidate_family: candidate.into() }
    }

    fn card(candidate: &str) -> ViewOfferCard {
        ViewOfferCard {
            offer_id: format!("vof_{candidate}"),
            template_id: "finance.budget".into(),
            template_version: "1.0.0".into(),
            workflow_family: "finance".into(),
            candidate_family: candidate.into(),
            title: "Budget".into(),
            icon: "wallet".into(),
            reason: "Your spending, by category".into(),
            sample_summary: "A month of sample spending".into(),
            cas_rev: 0,
        }
    }

    fn store() -> (tempdir::Dir, Store) {
        let dir = tempdir::Dir::new();
        let store = Store::at(dir.path());
        (dir, store)
    }

    /// A scratch folder, removed when dropped.
    mod tempdir {
        pub struct Dir(std::path::PathBuf);
        impl Dir {
            pub fn new() -> Dir {
                let mut bytes = [0u8; 8];
                getrandom::fill(&mut bytes).unwrap();
                let path = std::env::temp_dir().join(format!("pill-view-offers-{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()));
                std::fs::create_dir_all(&path).unwrap();
                Dir(path)
            }
            pub fn path(&self) -> &std::path::Path {
                &self.0
            }
        }
        impl Drop for Dir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
    }

    #[test]
    fn a_card_is_shown_once_and_the_same_evidence_burns_nothing() {
        let (_dir, store) = store();
        let k = key("mem_a", "budget");
        let Admit::Shown(shown) = store.admit(&k, "fp1", &card("budget"), 1_000).unwrap() else { panic!() };
        assert_eq!(shown.cas_rev, 1);
        assert_eq!(store.admit(&k, "fp1", &card("budget"), 2_000).unwrap(), Admit::Quiet("same_evidence"));
        assert_eq!(store.admit(&k, "fp2", &card("budget"), 2_000).unwrap(), Admit::Quiet("card_active"));
        assert_eq!(store.current("mem_a", &k.scope_key).unwrap().unwrap().active.unwrap(), shown);
        // Another family in the scope waits on the one card shown.
        assert_eq!(store.admit(&key("mem_a", "invoices"), "fp9", &card("invoices"), 2_000).unwrap(), Admit::Quiet("card_active"));
        // Another member's scope is their own.
        assert!(matches!(store.admit(&key("mem_b", "budget"), "fp1", &card("budget"), 2_000).unwrap(), Admit::Shown(_)));
    }

    #[test]
    fn not_now_waits_thirty_days_and_then_still_wants_new_evidence() {
        let (_dir, store) = store();
        let k = key("mem_a", "budget");
        let Admit::Shown(shown) = store.admit(&k, "fp1", &card("budget"), 0).unwrap() else { panic!() };
        let done = store.respond(&k, ViewOfferAction::NotNow, Some(&shown.offer_id), 1, false, DAY).unwrap();
        assert!(matches!(done, Responded::Done { state: OfferState::NotNow, cas_rev: 2, .. }), "{done:?}");
        assert_eq!(store.admit(&k, "fp2", &card("budget"), 20 * DAY).unwrap(), Admit::Quiet("not_now_cooldown"));
        // Expired alone never brings it back.
        assert_eq!(store.admit(&k, "fp1", &card("budget"), 40 * DAY).unwrap(), Admit::Quiet("same_evidence"));
        // Fresh evidence after the cooldown does.
        assert!(matches!(store.admit(&k, "fp2", &card("budget"), 40 * DAY).unwrap(), Admit::Shown(ViewOfferCard { cas_rev: 3, .. })));
    }

    #[test]
    fn a_dismissal_holds_until_a_deliberate_reset_and_a_whole_workflow_one_holds_every_candidate() {
        let (_dir, store) = store();
        let k = key("mem_a", "budget");
        let Admit::Shown(shown) = store.admit(&k, "fp1", &card("budget"), 0).unwrap() else { panic!() };
        store.respond(&k, ViewOfferAction::Dismiss, Some(&shown.offer_id), 1, false, 1).unwrap();
        assert_eq!(store.admit(&k, "fp2", &card("budget"), 400 * DAY).unwrap(), Admit::Quiet("dismissed"));
        assert!(matches!(store.respond(&k, ViewOfferAction::Reset, None, 2, false, 400 * DAY).unwrap(), Responded::Done { state: OfferState::Idle, cas_rev: 3, .. }));
        // Shown at 0: 400 days on, the week's lease is long open again.
        let Admit::Shown(again) = store.admit(&k, "fp2", &card("budget"), 400 * DAY).unwrap() else { panic!() };
        store.respond(&k, ViewOfferAction::Dismiss, Some(&again.offer_id), again.cas_rev, true, 400 * DAY).unwrap();
        let other = key("mem_a", "invoices");
        assert_eq!(store.admit(&other, "fp3", &card("invoices"), 800 * DAY).unwrap(), Admit::Quiet("workflow_dismissed"));
        // A candidate reset alone leaves the workflow quiet; the whole reset lifts it.
        let rev = store.row(&k).unwrap().unwrap().cas_rev;
        store.respond(&k, ViewOfferAction::Reset, None, rev, false, 800 * DAY).unwrap();
        assert_eq!(store.admit(&other, "fp3", &card("invoices"), 800 * DAY).unwrap(), Admit::Quiet("workflow_dismissed"));
        let rev = store.row(&k).unwrap().unwrap().cas_rev;
        store.respond(&k, ViewOfferAction::Reset, None, rev, true, 800 * DAY).unwrap();
        assert!(matches!(store.admit(&other, "fp3", &card("invoices"), 800 * DAY).unwrap(), Admit::Shown(_)));
    }

    #[test]
    fn two_devices_answering_at_once_never_lose_a_dismissal() {
        let (_dir, store) = store();
        let k = key("mem_a", "budget");
        let Admit::Shown(shown) = store.admit(&k, "fp1", &card("budget"), 0).unwrap() else { panic!() };
        assert!(matches!(store.respond(&k, ViewOfferAction::Dismiss, Some(&shown.offer_id), 1, false, 1).unwrap(), Responded::Done { .. }));
        assert_eq!(store.respond(&k, ViewOfferAction::NotNow, Some(&shown.offer_id), 1, false, 2).unwrap(), Responded::Conflict { cas_rev: 2 });
        assert_eq!(store.row(&k).unwrap().unwrap().state, OfferState::Dismissed);
        // A preview changes nothing, a wrong card is not found.
        let k2 = key("mem_b", "budget");
        let Admit::Shown(shown) = store.admit(&k2, "fp1", &card("budget"), 0).unwrap() else { panic!() };
        assert!(matches!(store.respond(&k2, ViewOfferAction::Preview, Some(&shown.offer_id), 1, false, 1).unwrap(), Responded::Done { state: OfferState::Active, cas_rev: 1, card: Some(_) }));
        assert_eq!(store.respond(&k2, ViewOfferAction::Dismiss, Some("vof_other"), 1, false, 1).unwrap(), Responded::NotFound);
        assert_eq!(store.respond(&key("mem_b", "nothing"), ViewOfferAction::Dismiss, Some("x"), 0, false, 1).unwrap(), Responded::NotFound);
    }

    #[test]
    fn the_proactive_lease_is_one_impression_a_week_shared_by_every_path() {
        let (_dir, store) = store();
        let scope = "home";
        assert!(store.try_claim_proactive_lease("mem_a", scope, "integration_suggest", 0).unwrap());
        assert!(!store.try_claim_proactive_lease("mem_a", scope, "integration_suggest", DAY).unwrap());
        let k = FamilyKey { scope_key: scope.into(), ..key("mem_a", "budget") };
        assert_eq!(store.admit(&k, "fp1", &card("budget"), 6 * DAY).unwrap(), Admit::Quiet("impression_window"));
        assert!(matches!(store.admit(&k, "fp1", &card("budget"), 7 * DAY).unwrap(), Admit::Shown(_)));
        // A card shown holds the lease for every other path.
        assert!(!store.try_claim_proactive_lease("mem_a", scope, "setup", 30 * DAY).unwrap());
        // A stale read never lets go a card at another revision.
        let shown_rev = store.row(&k).unwrap().unwrap().cas_rev;
        assert!(!store.cancel_active(&k, shown_rev + 1, 30 * DAY).unwrap());
        assert!(!store.cancel_active(&FamilyKey { candidate_family: "other".into(), ..k.clone() }, shown_rev, 30 * DAY).unwrap());
        assert!(!store.try_claim_proactive_lease("mem_a", scope, "setup", 30 * DAY).unwrap(), "still shown");
        assert!(store.cancel_active(&k, shown_rev, 30 * DAY).unwrap());
        assert!(store.try_claim_proactive_lease("mem_a", scope, "setup", 30 * DAY).unwrap());
        store.record_proactive_impression("mem_a", scope, "discussion", 40 * DAY).unwrap();
        assert_eq!(store.lease("mem_a", scope).unwrap().last_impression_at, Some(40 * DAY));
        // Cancelled as stale: the same evidence never shows it again.
        assert_eq!(store.admit(&k, "fp1", &card("budget"), 100 * DAY).unwrap(), Admit::Quiet("same_evidence"));
    }

    /// Review 1 m5: `current` read card A as stale; meanwhile another
    /// device dismissed A and a new card B was admitted. The late cancel of
    /// A lets nothing go: B stays shown, its evidence unburnt.
    #[test]
    fn a_late_stale_cancel_never_lets_a_newer_card_go() {
        let (_dir, store) = store();
        let a = key("mem_a", "budget");
        let Admit::Shown(read) = store.admit(&a, "fp1", &card("budget"), 0).unwrap() else { panic!() };
        store.respond(&a, ViewOfferAction::Dismiss, Some(&read.offer_id), read.cas_rev, false, 1).unwrap();
        let b = key("mem_a", "invoices");
        let Admit::Shown(newer) = store.admit(&b, "fp2", &card("invoices"), 8 * DAY).unwrap() else { panic!() };
        assert!(!store.cancel_active(&a, read.cas_rev, 8 * DAY).unwrap());
        assert_eq!(store.current("mem_a", &b.scope_key).unwrap().unwrap().active.unwrap(), newer);
        assert_eq!(store.row(&a).unwrap().unwrap().state, OfferState::Dismissed);
    }
}
