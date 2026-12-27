//! What changed among deliverables and pages after a revision: what the feed
//! tells the clients that have a list of them on screen
//! (`pill_proto::client::DeliverablesChanged`). They are in no collection a
//! client holds, so no batch of rows carries them.

use std::collections::{BTreeMap, BTreeSet};

use pill_proto::deliverable::{DeliverablesTouched, DELIVERABLES_TOUCHED_MOST};
use pill_proto::{DeliverableId, ProjectId, Revision, RowKind};
use rusqlite::Connection;

use crate::ctx::R;
use crate::schema::table;

/// Each deliverable that changed after `?1`, itself (registered, a revision
/// committed, archived, promoted), in a revision (one proposed, turned down)
/// or in a note, with its project; and each page's project, with no
/// deliverable. A row changed more than once, or in more than one way, comes
/// more than once.
///
/// Each part walks its table's `rev` index, so it costs what changed, never
/// what there is; `CROSS JOIN` keeps SQLite from starting at the
/// deliverables instead. No `DISTINCT` or `ORDER BY` (a temporary B-tree):
/// [`touched`] keeps each once. Rows removed since (a squashed autosave, a
/// discarded note) keep their body and count too.
pub fn deliverables_touched_sql() -> String {
    format!(
        "SELECT project, id FROM {deliverables} WHERE rev > ?1 \
         UNION ALL SELECT d.project, d.id FROM {revisions} r CROSS JOIN {deliverables} d ON d.id = r.deliverable WHERE r.rev > ?1 \
         UNION ALL SELECT d.project, d.id FROM {notes} n CROSS JOIN {deliverables} d ON d.id = n.deliverable WHERE n.rev > ?1 \
         UNION ALL SELECT json_extract(body, '$.project'), NULL FROM {pages} WHERE rev > ?1",
        deliverables = table(RowKind::Deliverable),
        revisions = table(RowKind::DeliverableRevision),
        notes = table(RowKind::DeliverableNote),
        pages = table(RowKind::Page),
    )
}

/// What changed after `rev`, by place, outside projects first; nothing when
/// nothing did. A place names [`DELIVERABLES_TOUCHED_MOST`] deliverables at
/// most: past it none, and says so (`more`).
pub(crate) fn touched(conn: &Connection, rev: Revision) -> R<Vec<DeliverablesTouched>> {
    let mut stmt = conn.prepare_cached(&deliverables_touched_sql())?;
    let mut found = stmt.query([rev.0 as i64])?;
    let mut places: BTreeMap<Option<ProjectId>, (BTreeSet<DeliverableId>, bool)> = BTreeMap::new();
    while let Some(row) = found.next()? {
        let project = match row.get::<_, Option<String>>(0)? {
            Some(id) => match ProjectId::parse(&id) {
                Ok(id) => Some(id),
                Err(_) => continue,
            },
            None => None,
        };
        // Read before its place is made: a place with nothing in it would
        // say that anything there may have changed.
        let deliverable = match row.get::<_, Option<String>>(1)? {
            Some(id) => match DeliverableId::parse(&id) {
                Ok(id) => Some(id),
                Err(_) => continue,
            },
            None => None,
        };
        let place = places.entry(project).or_default();
        match deliverable {
            // One past the most is enough to know there are more.
            Some(id) if place.0.len() <= DELIVERABLES_TOUCHED_MOST => {
                place.0.insert(id);
            }
            Some(_) => {}
            None => place.1 = true,
        }
    }
    Ok(places
        .into_iter()
        .map(|(project, (deliverables, pages))| {
            let more = deliverables.len() > DELIVERABLES_TOUCHED_MOST;
            DeliverablesTouched { project, deliverables: if more { Vec::new() } else { deliverables.into_iter().collect() }, pages, more }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use pill_proto::ids::TypedId;

    use super::*;

    /// A row whose id cannot be read names nothing, and makes no place of
    /// its own: one with nothing in it reads as "anything may have changed".
    #[test]
    fn a_deliverable_whose_id_cannot_be_read_makes_no_place() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(&format!(
            "CREATE TABLE {} (id TEXT, project TEXT, rev INTEGER); \
             CREATE TABLE {} (deliverable TEXT, rev INTEGER); \
             CREATE TABLE {} (deliverable TEXT, rev INTEGER); \
             CREATE TABLE {} (body TEXT, rev INTEGER);",
            table(RowKind::Deliverable),
            table(RowKind::DeliverableRevision),
            table(RowKind::DeliverableNote),
            table(RowKind::Page),
        ))
        .unwrap();
        let [broken, whole] = [ProjectId::from_ulid(ulid::Ulid::new()), ProjectId::from_ulid(ulid::Ulid::new())];
        let id = DeliverableId::from_ulid(ulid::Ulid::new());
        let insert = format!("INSERT INTO {} (id, project, rev) VALUES (?1, ?2, 5)", table(RowKind::Deliverable));
        for (id, project) in [("not an id", &broken), ("nor this", &whole), (id.as_str(), &whole)] {
            conn.execute(&insert, [id, project.as_str()]).unwrap();
        }
        assert_eq!(
            touched(&conn, Revision(4)).unwrap(),
            [DeliverablesTouched { project: Some(whole), deliverables: vec![id], pages: false, more: false }]
        );
        assert!(touched(&conn, Revision(5)).unwrap().is_empty());
    }
}
