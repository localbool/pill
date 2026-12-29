//! The claims of saved resets at their providers, kept beside the hub's
//! keys so that one survives the hub. Each spend of a saved reset is one
//! claim, under one request id: a retry after a dropped answer or a 5xx, or
//! after the hub restarted, sends that same id, and a second spend of the
//! same reset while one is unconfirmed joins it rather than sending another.
//! So a reset is never spent twice by a retry.

use pill_proto::Millis;
use rusqlite::{params, OptionalExtension};

use super::Keys;

/// Where a claim stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClaimState {
    /// Made, and not yet sent or not yet answered.
    Pending,
    /// Sent, and the answer did not say: it is sent again under the same id.
    Unconfirmed,
    /// The provider spent it (or had spent it already).
    Done,
    /// The provider refused it.
    Failed,
}

impl ClaimState {
    pub fn as_str(self) -> &'static str {
        match self {
            ClaimState::Pending => "pending",
            ClaimState::Unconfirmed => "unconfirmed",
            ClaimState::Done => "done",
            ClaimState::Failed => "failed",
        }
    }

    fn parse(text: &str) -> ClaimState {
        match text {
            "unconfirmed" => ClaimState::Unconfirmed,
            "done" => ClaimState::Done,
            "failed" => ClaimState::Failed,
            _ => ClaimState::Pending,
        }
    }

    /// Whether it may still be sent.
    pub fn open(self) -> bool {
        matches!(self, ClaimState::Pending | ClaimState::Unconfirmed)
    }
}

/// How long an open claim is joined by a later spend of its reset, and
/// taken up again: one older was left to a reading to settle, and a later
/// spend claims the reset again.
pub const JOIN_WITHIN_MS: Millis = 24 * 3_600_000;

/// One claim.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Claim {
    pub request_id: String,
    pub account: String,
    pub reset_id: String,
    /// The spend it is for: the record's event, so one spend is one claim.
    pub spend: String,
    pub state: ClaimState,
    pub detail: String,
    pub tries: u32,
    pub made_at: Millis,
    pub at: Millis,
    /// How many of the reset the record said were left once it was spent:
    /// a reading that shows no more than that says the claim went through.
    pub expect_left: Option<u32>,
}

fn claim_of(row: &rusqlite::Row<'_>) -> rusqlite::Result<Claim> {
    Ok(Claim {
        request_id: row.get(0)?,
        account: row.get(1)?,
        reset_id: row.get(2)?,
        spend: row.get(3)?,
        state: ClaimState::parse(&row.get::<_, String>(4)?),
        detail: row.get(5)?,
        tries: row.get::<_, i64>(6)?.max(0) as u32,
        made_at: row.get(7)?,
        at: row.get(8)?,
        expect_left: row.get::<_, Option<i64>>(9)?.map(|n| n.max(0) as u32),
    })
}

const COLUMNS: &str = "request_id, account, reset_id, spend, state, detail, tries, made_at, at, expect_left";

impl Keys {
    /// The claim for one spend of a saved reset, kept before anything is
    /// sent. The spend's own claim where it has one; else an open claim of
    /// the same reset made within [`JOIN_WITHIN_MS`], which this spend joins
    /// (its id is sent again); else a claim under `fresh_id`. Where a claim
    /// under that id is kept already (Codex's id is made from its credit),
    /// one that failed, or was left open too long, is opened again for this
    /// spend under the same id; one done stays done. Every spend is kept
    /// with the claim it went to, so none is taken up twice and none lost.
    pub fn claim_for(&self, account: &str, reset_id: &str, spend: &str, fresh_id: impl FnOnce() -> String, expect_left: Option<u32>, now: Millis) -> Result<Claim, String> {
        let mut conn = self.conn_to_write()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|err| err.to_string())?;
        let find = |tx: &rusqlite::Transaction<'_>, request_id: &str| {
            tx.query_row(&format!("SELECT {COLUMNS} FROM reset_claim WHERE request_id = ?1"), params![request_id], claim_of).optional().map_err(|err| err.to_string())
        };
        let own: Option<String> = tx
            .query_row("SELECT request_id FROM reset_spend WHERE account = ?1 AND spend = ?2", params![account, spend], |row| row.get(0))
            .optional()
            .map_err(|err| err.to_string())?;
        if let Some(own) = own.as_deref().map(|id| find(&tx, id)).transpose()?.flatten() {
            return Ok(own);
        }
        let keep_spend = |tx: &rusqlite::Transaction<'_>, request_id: &str| {
            tx.execute("INSERT OR REPLACE INTO reset_spend (account, spend, request_id, at) VALUES (?1, ?2, ?3, ?4)", params![account, spend, request_id, now]).map(|_| ()).map_err(|err| err.to_string())
        };
        let open = tx
            .query_row(
                &format!("SELECT {COLUMNS} FROM reset_claim WHERE account = ?1 AND reset_id = ?2 AND state IN ('pending', 'unconfirmed') AND made_at >= ?3 ORDER BY made_at DESC LIMIT 1"),
                params![account, reset_id, now - JOIN_WITHIN_MS],
                claim_of,
            )
            .optional()
            .map_err(|err| err.to_string())?;
        if let Some(open) = open {
            keep_spend(&tx, &open.request_id)?;
            tx.commit().map_err(|err| err.to_string())?;
            return Ok(open);
        }
        let request_id = fresh_id();
        let claim = match find(&tx, &request_id)? {
            Some(done) if done.state == ClaimState::Done => done,
            Some(_) => {
                // Failed, or open too long: opened again for this spend,
                // under the same id.
                tx.execute(
                    "UPDATE reset_claim SET account = ?2, reset_id = ?3, spend = ?4, state = 'pending', detail = '', tries = 0, made_at = ?5, at = ?5, expect_left = ?6 WHERE request_id = ?1",
                    params![request_id, account, reset_id, spend, now, expect_left.map(i64::from)],
                )
                .map_err(|err| err.to_string())?;
                find(&tx, &request_id)?.ok_or("the claim opened again was not kept")?
            }
            None => {
                tx.execute(
                    "INSERT INTO reset_claim (request_id, account, reset_id, spend, state, detail, tries, made_at, at, expect_left) VALUES (?1, ?2, ?3, ?4, 'pending', '', 0, ?5, ?5, ?6)",
                    params![request_id, account, reset_id, spend, now, expect_left.map(i64::from)],
                )
                .map_err(|err| err.to_string())?;
                Claim { request_id: request_id.clone(), account: account.to_owned(), reset_id: reset_id.to_owned(), spend: spend.to_owned(), state: ClaimState::Pending, detail: String::new(), tries: 0, made_at: now, at: now, expect_left }
            }
        };
        keep_spend(&tx, &request_id)?;
        tx.commit().map_err(|err| err.to_string())?;
        Ok(claim)
    }

    /// Whether a spend was kept with a claim already.
    pub fn spend_kept(&self, account: &str, spend: &str) -> bool {
        self.conn()
            .query_row("SELECT 1 FROM reset_spend WHERE account = ?1 AND spend = ?2", params![account, spend], |_| Ok(()))
            .optional()
            .ok()
            .flatten()
            .is_some()
    }

    /// Where a claim stands now; `sent` counts one more try.
    pub fn claim_set(&self, request_id: &str, state: ClaimState, detail: &str, sent: bool, now: Millis) -> Result<(), String> {
        self.conn_to_write()?
            .execute(
                "UPDATE reset_claim SET state = ?2, detail = ?3, tries = tries + ?4, at = ?5 WHERE request_id = ?1",
                params![request_id, state.as_str(), detail, i64::from(sent), now],
            )
            .map(|_| ())
            .map_err(|err| err.to_string())
    }

    /// Settles a claim still open as done: a reading said it went through.
    /// False where it was not open.
    pub fn claim_settle(&self, request_id: &str, detail: &str, now: Millis) -> Result<bool, String> {
        self.conn_to_write()?
            .execute("UPDATE reset_claim SET state = 'done', detail = ?2, at = ?3 WHERE request_id = ?1 AND state IN ('pending', 'unconfirmed')", params![request_id, detail, now])
            .map(|n| n > 0)
            .map_err(|err| err.to_string())
    }

    pub fn claim(&self, request_id: &str) -> Option<Claim> {
        self.conn().query_row(&format!("SELECT {COLUMNS} FROM reset_claim WHERE request_id = ?1"), params![request_id], claim_of).optional().ok().flatten()
    }

    /// The claims still open, made since `since`, oldest first.
    pub fn claims_open(&self, since: Millis) -> Vec<Claim> {
        let conn = self.conn();
        let Ok(mut stmt) = conn.prepare_cached(&format!("SELECT {COLUMNS} FROM reset_claim WHERE state IN ('pending', 'unconfirmed') AND made_at >= ?1 ORDER BY made_at")) else {
            return Vec::new();
        };
        stmt.query_map(params![since], claim_of).map(|rows| rows.filter_map(Result::ok).collect()).unwrap_or_default()
    }

    /// The claims of one account still open, whenever made, oldest first.
    pub fn claims_open_of(&self, account: &str) -> Vec<Claim> {
        let conn = self.conn();
        let Ok(mut stmt) = conn.prepare_cached(&format!("SELECT {COLUMNS} FROM reset_claim WHERE account = ?1 AND state IN ('pending', 'unconfirmed') ORDER BY made_at")) else {
            return Vec::new();
        };
        stmt.query_map(params![account], claim_of).map(|rows| rows.filter_map(Result::ok).collect()).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(name: &str) -> (Keys, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("pill-claims-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        (Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap(), dir)
    }

    #[test]
    fn a_spend_keeps_its_one_request_id_and_another_joins_an_open_claim() {
        let (keys, dir) = keys("ids");
        let first = keys.claim_for("ag", "r1", "spend:1", || "req-a".into(), None, 10).unwrap();
        assert_eq!((first.request_id.as_str(), first.state), ("req-a", ClaimState::Pending));
        // Asked again for the same spend: the same claim, whatever id is offered.
        assert_eq!(keys.claim_for("ag", "r1", "spend:1", || "req-b".into(), None, 11).unwrap().request_id, "req-a");
        keys.claim_set("req-a", ClaimState::Unconfirmed, "HTTP 503", true, 12).unwrap();
        // A second spend while the first is unconfirmed sends the same id.
        assert_eq!(keys.claim_for("ag", "r1", "spend:2", || "req-c".into(), None, 13).unwrap().request_id, "req-a");
        assert_eq!(keys.claims_open(0).len(), 1);
        keys.claim_set("req-a", ClaimState::Done, "", true, 14).unwrap();
        let done = keys.claim("req-a").unwrap();
        assert_eq!((done.state, done.tries), (ClaimState::Done, 2));
        // Once done, a new spend is a new claim; the old spend stays done.
        assert_eq!(keys.claim_for("ag", "r1", "spend:3", || "req-d".into(), None, 15).unwrap().request_id, "req-d");
        assert_eq!(keys.claim_for("ag", "r1", "spend:1", || "req-e".into(), None, 16).unwrap().state, ClaimState::Done);
        // Another reset is its own.
        assert_eq!(keys.claim_for("ag", "r2", "spend:4", || "req-f".into(), None, 17).unwrap().request_id, "req-f");
        assert_eq!(keys.claims_open(0).iter().map(|c| c.request_id.as_str()).collect::<Vec<_>>(), ["req-d", "req-f"]);
        assert!(keys.claims_open(16).iter().all(|c| c.made_at >= 16));
        drop(keys);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_codex_claim_that_failed_is_opened_again_for_the_next_spend_under_the_same_request_id() {
        let (keys, dir) = keys("reopen");
        // Codex's id is made from its credit: every spend of it offers one id.
        let id = || "uuid5-ws-cr".to_owned();
        let first = keys.claim_for("cx", "cr-1", "event:1", id, Some(0), 10).unwrap();
        keys.claim_set(&first.request_id, ClaimState::Failed, "nothing_to_reset", true, 11).unwrap();
        // The next spend of the same credit: the same id, open again.
        let again = keys.claim_for("cx", "cr-1", "event:2", id, Some(0), 20).unwrap();
        assert_eq!(again.request_id, "uuid5-ws-cr");
        assert_eq!((again.state, again.tries, again.spend.as_str(), again.detail.as_str()), (ClaimState::Pending, 0, "event:2", ""));
        assert!(keys.spend_kept("cx", "event:1") && keys.spend_kept("cx", "event:2"));
        keys.claim_set("uuid5-ws-cr", ClaimState::Done, "", true, 21).unwrap();
        // Done: a later spend of a credit already redeemed sends nothing.
        assert_eq!(keys.claim_for("cx", "cr-1", "event:3", id, Some(0), 30).unwrap().state, ClaimState::Done);
        drop(keys);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_open_claim_left_too_long_is_not_joined_by_a_new_spend() {
        let (keys, dir) = keys("stale");
        let old = keys.claim_for("ag", "r1", "event:1", || "req-old".into(), Some(1), 0).unwrap();
        keys.claim_set(&old.request_id, ClaimState::Unconfirmed, "HTTP 503", true, 1).unwrap();
        let later = keys.claim_for("ag", "r1", "event:2", || "req-new".into(), Some(0), JOIN_WITHIN_MS + 10).unwrap();
        assert_eq!(later.request_id, "req-new");
        // Within the day it is joined.
        let joined = keys.claim_for("ag", "r1", "event:3", || "req-other".into(), Some(0), JOIN_WITHIN_MS + 20).unwrap();
        assert_eq!(joined.request_id, "req-new");
        // A reading settles one still open.
        assert!(keys.claim_settle("req-old", "a reading showed it spent", 30).unwrap());
        assert!(!keys.claim_settle("req-old", "again", 31).unwrap());
        assert_eq!(keys.claims_open_of("ag").iter().map(|c| c.request_id.as_str()).collect::<Vec<_>>(), ["req-new"]);
        drop(keys);
        let _ = std::fs::remove_dir_all(dir);
    }
}
