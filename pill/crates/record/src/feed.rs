//! The change feed: what a client that has revision n needs to have exactly
//! the hub's rows.
//!
//! Every row carries the revision that last changed it. A row that left a
//! collection (it was removed, or an item closed, an ask was answered, a
//! wake fired, a notice turned seven days old) comes back as `Gone`, so the
//! client drops it.

use pill_proto::*;
use rusqlite::Connection;

use crate::ctx::R;
use crate::schema;

/// Every row of one kind.
pub(crate) fn rows(conn: &Connection, kind: RowKind) -> R<Vec<AnyRow>> {
    let sql = format!(
        "SELECT body FROM {} WHERE gone = 0 ORDER BY id",
        schema::table(kind)
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut found = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(row) = found.next()? {
        let body: String = row.get(0)?;
        out.push(AnyRow::from_json(kind, &body)?);
    }
    Ok(out)
}

/// Whether an item is still owed: read for each item link and pull
/// request the feed weighs.
pub(crate) const ITEM_OWED: &str =
    "SELECT COUNT(*) FROM r_item WHERE id = ? AND gone = 0 AND state IN ('open', 'later')";

/// Whether `RECALLS_HELD` or more recalls are newer than one (`?3` is
/// `RECALLS_HELD - 1`): read once per recall the feed weighs, so it stops
/// at the first row past what a device holds instead of counting every
/// newer recall. Answered from `r_recall`'s index on `gone, at` alone.
///
/// Newer is `at > ?1 OR (at = ?1 AND id > ?2)`, written as an explicit
/// lower bound on the indexed time (`at >= ?1`) beside the tie-breaker
/// `OR`: the same rows, and the bound the index search starts from.
pub(crate) const RECALLS_PAST_HELD: &str =
    "SELECT EXISTS (SELECT 1 FROM r_recall WHERE gone = 0 AND at >= ?1 AND (at > ?1 OR id > ?2) \
     LIMIT 1 OFFSET ?3)";

/// Whether `RUNS_HELD` or more of a routine's runs are newer than one (`?4`
/// is `RUNS_HELD - 1`), stopping there: through
/// `schema::RUN_ROUTINE_STARTED`'s index, written exactly as it is, with
/// the same explicit lower bound and tie-breaker as `RECALLS_PAST_HELD`.
pub(crate) const RUNS_PAST_HELD: &str =
    "SELECT EXISTS (SELECT 1 FROM r_run WHERE gone = 0 AND json_extract(body, '$.routine') = ?1 \
     AND json_extract(body, '$.started') >= ?2 AND (json_extract(body, '$.started') > ?2 OR id > ?3) \
     LIMIT 1 OFFSET ?4)";

/// Whether `JOBS_HELD` or more of a thread's jobs are newer than one (`?4`
/// is `JOBS_HELD - 1`), stopping there: through `schema::JOB_THREAD_AT`'s
/// index, written exactly as it is, with the same explicit lower bound and
/// tie-breaker as `RECALLS_PAST_HELD`. Read once per job when the hub
/// starts, so neither a scan nor a count of a busy thread's every job
/// belongs here.
pub(crate) const JOBS_PAST_HELD: &str =
    "SELECT EXISTS (SELECT 1 FROM r_job WHERE gone = 0 AND json_extract(body, '$.thread') = ?1 \
     AND json_extract(body, '$.at') >= ?2 AND (json_extract(body, '$.at') > ?2 OR id > ?3) \
     LIMIT 1 OFFSET ?4)";

/// Whether a thing is linked to an item still owed.
pub(crate) const THING_OWED: &str =
    "SELECT COUNT(*) FROM r_item_thing l JOIN r_item i ON i.id = l.item \
     WHERE l.thing = ? AND l.gone = 0 AND i.gone = 0 AND i.state IN ('open', 'later')";

fn item_owed(conn: &Connection, item: &ItemId) -> R<bool> {
    let mut stmt = conn.prepare_cached(ITEM_OWED)?;
    let found: i64 = stmt.query_row([item.as_str()], |row| row.get(0))?;
    Ok(found > 0)
}

/// How many recalls the feed sends: the newest. A device holds no more.
pub const RECALLS_HELD: i64 = 200;

/// How many runs of each routine the feed sends: its newest.
pub const RUNS_HELD: i64 = 10;

/// Whether a row is in the collection its kind belongs to.
fn belongs(conn: &Connection, row: &AnyRow) -> R<bool> {
    Ok(match row {
        // Open items: everything still owed, parked items included.
        AnyRow::Item(item) => item.state.owed(),
        AnyRow::Ask(ask) => ask.state == AskState::Open,
        AnyRow::Wake(wake) => wake.state == WakeState::Pending,
        // The last seven days of notices.
        AnyRow::Notice(notice) => !notice.past,
        // The newest recalls: what Memory's `Recent` lists.
        AnyRow::Recall(recall) => {
            let mut stmt = conn.prepare_cached(RECALLS_PAST_HELD)?;
            let past: bool = stmt.query_row(
                rusqlite::params![recall.at, recall.id.as_str(), RECALLS_HELD - 1],
                |r| r.get(0),
            )?;
            !past
        }
        // Each routine's newest runs: Runs shows the last one's result.
        AnyRow::Run(run) => {
            let mut stmt = conn.prepare_cached(RUNS_PAST_HELD)?;
            let past: bool = stmt.query_row(
                rusqlite::params![run.routine.as_str(), run.started, run.id.as_str(), RUNS_HELD - 1],
                |r| r.get(0),
            )?;
            !past
        }
        // Each thread's newest jobs: its terminal and its Play buttons.
        AnyRow::Job(job) => {
            let mut stmt = conn.prepare_cached(JOBS_PAST_HELD)?;
            let past: bool = stmt.query_row(
                rusqlite::params![
                    job.thread.as_str(),
                    job.at,
                    job.id.as_str(),
                    crate::reduce::job::JOBS_HELD - 1
                ],
                |r| r.get(0),
            )?;
            !past
        }
        AnyRow::ItemThing(link) => item_owed(conn, &link.item)?,
        // Pull requests still open, and those of items still owed.
        AnyRow::PrLink(pr) => {
            pr.state.open()
                || pr
                    .item
                    .as_ref()
                    .map_or(Ok(false), |item| item_owed(conn, item))?
        }
        // A thread's request for an integration, until it is answered.
        AnyRow::IntegrationAccessRequest(request) => request.state == IntegrationRequestState::Open,
        // A metered session still running, or still owing a stop.
        AnyRow::IntegrationSession(session) => session.state.live(),
        // The things of open items.
        AnyRow::Thing(thing) => {
            let mut stmt = conn.prepare_cached(THING_OWED)?;
            let found: i64 = stmt.query_row([thing.id.as_str()], |r| r.get(0))?;
            found > 0
        }
        _ => true,
    })
}

/// What a kind's rows must be to be in their collection, as SQL on the
/// kind's own table: [`belongs`] said once for every row of the kind, in
/// one read, instead of once for each row. `None`: every row the kind
/// keeps. Each holds exactly what `belongs` holds (`tests` asserts so, row
/// for row and in order); `?1`, where there is one, is what
/// [`held_of`] binds.
///
/// The newest of a group (recalls, each routine's runs, each thread's
/// jobs) are numbered newest first, `id` breaking a tie on the time, as
/// `belongs`' `*_PAST_HELD` checks count what is newer. The hub writes
/// every recall's `at`, every run's `started` and every job's `at`. A row
/// without one (only one written before the field was, if any is left)
/// is numbered after those with one here, where `belongs` counted no row
/// without one as newer than another: the two may differ for such rows
/// alone.
fn condition(kind: RowKind) -> Option<&'static str> {
    Some(match kind {
        // Open items: everything still owed, parked items included.
        RowKind::Item => "state IN ('open', 'later')",
        RowKind::Ask => "state = 'open'",
        RowKind::Wake => "state = 'pending'",
        // The last seven days of notices.
        RowKind::Notice => "past = 0",
        // The newest recalls: what Memory's `Recent` lists.
        RowKind::Recall => "id IN (SELECT id FROM r_recall WHERE gone = 0 ORDER BY at DESC, id DESC LIMIT ?1)",
        // Each routine's newest runs: Runs shows the last one's result.
        RowKind::Run => {
            "id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY json_extract(body, '$.routine') \
             ORDER BY json_extract(body, '$.started') DESC, id DESC) AS rn FROM r_run WHERE gone = 0) WHERE rn <= ?1)"
        }
        // Each thread's newest jobs: its terminal and its Play buttons.
        RowKind::Job => {
            "id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY json_extract(body, '$.thread') \
             ORDER BY json_extract(body, '$.at') DESC, id DESC) AS rn FROM r_job WHERE gone = 0) WHERE rn <= ?1)"
        }
        // The links of items still owed.
        RowKind::ItemThing => {
            "EXISTS (SELECT 1 FROM r_item i WHERE i.id = r_item_thing.item AND i.gone = 0 AND i.state IN ('open', 'later'))"
        }
        // Pull requests still open (`PrState::open`: open or a draft, open
        // when the row leaves it out), and those of items still owed.
        RowKind::PrLink => {
            "(COALESCE(json_extract(body, '$.state'), 'open') IN ('open', 'draft') \
             OR EXISTS (SELECT 1 FROM r_item i WHERE i.id = json_extract(r_pr_link.body, '$.item') \
             AND i.gone = 0 AND i.state IN ('open', 'later')))"
        }
        // A thread's request for an integration, until it is answered.
        RowKind::IntegrationAccessRequest => "state = 'open'",
        RowKind::IntegrationSession => "state IN ('active', 'stopping', 'teardown_failed')",
        // The things of open items.
        RowKind::Thing => {
            "EXISTS (SELECT 1 FROM r_item_thing l JOIN r_item i ON i.id = l.item \
             WHERE l.thing = r_thing.id AND l.gone = 0 AND i.gone = 0 AND i.state IN ('open', 'later'))"
        }
        _ => return None,
    })
}

/// How many of each group a kind's [`condition`] keeps, as its `?1`.
fn held_of(kind: RowKind) -> Option<i64> {
    match kind {
        RowKind::Recall => Some(RECALLS_HELD),
        RowKind::Run => Some(RUNS_HELD),
        RowKind::Job => Some(crate::reduce::job::JOBS_HELD),
        _ => None,
    }
}

/// The rows of one kind that are in its collection, in `id` order: one
/// read of the kind's table, never one more read for each row.
fn rows_belonging(conn: &Connection, kind: RowKind) -> R<Vec<AnyRow>> {
    let table = schema::table(kind);
    let sql = match condition(kind) {
        Some(cond) => format!("SELECT body FROM {table} WHERE gone = 0 AND ({cond}) ORDER BY id"),
        None => format!("SELECT body FROM {table} WHERE gone = 0 ORDER BY id"),
    };
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut found = match held_of(kind) {
        Some(held) => stmt.query([held])?,
        None => stmt.query([])?,
    };
    let mut out = Vec::new();
    while let Some(row) = found.next()? {
        let body: String = row.get(0)?;
        out.push(AnyRow::from_json(kind, &body)?);
    }
    Ok(out)
}

/// The rows of a collection as they are now, with nothing that left it:
/// what [`belongs`] keeps of every row, kind by kind in the collection's
/// order and each kind's in `id` order, read with one query a kind. A
/// device starting afresh, and the hub as it starts, reads every
/// collection so: with a row's own reads (`belongs`) that was a read for
/// each of tens of thousands of jobs and runs.
pub(crate) fn rows_in(conn: &Connection, collection: SyncCollection) -> R<Vec<AnyRow>> {
    let mut out = Vec::new();
    for kind in collection.kinds() {
        out.extend(rows_belonging(conn, *kind)?);
    }
    Ok(out)
}

pub(crate) fn changes_since(
    conn: &Connection,
    collection: SyncCollection,
    rev: Revision,
) -> R<Vec<Change>> {
    let mut changes = Vec::new();
    for kind in collection.kinds() {
        let sql = format!(
            "SELECT id, rev, gone, body FROM {} WHERE rev > ? ORDER BY rev, id",
            schema::table(*kind)
        );
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut found = stmt.query([rev.0 as i64])?;
        while let Some(row) = found.next()? {
            let id: String = row.get(0)?;
            let at = Revision(row.get::<_, i64>(1)? as u64);
            let gone: i64 = row.get(2)?;
            if gone != 0 {
                changes.push(Change::Gone {
                    row: RowRef::new(*kind, id),
                    rev: at,
                });
                continue;
            }
            let body: String = row.get(3)?;
            let any = AnyRow::from_json(*kind, &body)?;
            if belongs(conn, &any)? {
                changes.push(Change::Put { row: any });
            } else {
                changes.push(Change::Gone {
                    row: RowRef::new(*kind, id),
                    rev: at,
                });
            }
        }
    }
    changes.sort_by_key(|change| change.rev());
    Ok(changes)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Wave B-API Review 1 P2-4: a thread's request for an integration is in
    /// the Open collection while it waits, and leaves it (`Gone`) once it is
    /// answered.
    #[test]
    fn an_access_request_is_open_until_answered_then_gone() {
        let conn = Connection::open_in_memory().unwrap();
        // The Open collection's tables, as the record makes them.
        for kind in SyncCollection::Open.kinds() {
            let cols: String = schema::extra_cols(*kind).iter().map(|(col, ty)| format!(", \"{col}\" {ty}")).collect();
            conn.execute_batch(&format!("CREATE TABLE {} (id TEXT PRIMARY KEY, rev INTEGER NOT NULL, created_rev INTEGER NOT NULL, gone INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL{cols}) WITHOUT ROWID;", schema::table(*kind))).unwrap();
        }
        let request = |state: &str, rev: u64| {
            serde_json::json!({
                "id": "irq_01ARZ3NDEKTSV4RRFFQ69G5F01", "thread": "thr_01ARZ3NDEKTSV4RRFFQ69G5F01", "place": { "kind": "home" },
                "integration_id": "github", "requested_tier": "standard", "asked_tier": "standard", "reason": "to list pull requests",
                "state": state, "created_at": 1, "rev": rev, "created_rev": 1
            })
            .to_string()
        };
        let put = |state: &str, rev: u64| {
            conn.execute(
                "INSERT OR REPLACE INTO r_integration_access_request (id, rev, created_rev, gone, body, thread, integration_id, state) VALUES (?1, ?2, 1, 0, ?3, ?4, 'github', ?5)",
                rusqlite::params!["irq_01ARZ3NDEKTSV4RRFFQ69G5F01", rev as i64, request(state, rev), "thr_01ARZ3NDEKTSV4RRFFQ69G5F01", state],
            )
            .unwrap();
        };
        put("open", 1);
        let open = rows_in(&conn, SyncCollection::Open).unwrap();
        assert!(open.iter().any(|row| matches!(row, AnyRow::IntegrationAccessRequest(r) if r.state == IntegrationRequestState::Open)), "{open:?}");
        assert!(matches!(changes_since(&conn, SyncCollection::Open, Revision(0)).unwrap().as_slice(), [Change::Put { .. }]));
        put("answered", 2);
        assert!(!rows_in(&conn, SyncCollection::Open).unwrap().iter().any(|row| matches!(row, AnyRow::IntegrationAccessRequest(_))), "an answered request is no longer open");
        match changes_since(&conn, SyncCollection::Open, Revision(1)).unwrap().as_slice() {
            [Change::Gone { row, rev }] => assert_eq!((row.kind, row.id.as_str(), *rev), (RowKind::IntegrationAccessRequest, "irq_01ARZ3NDEKTSV4RRFFQ69G5F01", Revision(2))),
            other => panic!("{other:?}"),
        }
    }
}
