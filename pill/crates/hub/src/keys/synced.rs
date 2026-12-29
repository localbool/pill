//! Synced vault items' provenance and write-back queue in `keys.db`
//! (VS-1): beside each item a password manager source synced, its source,
//! the manager's own id and revision, the keyed fingerprint it had at its
//! last sync, whether it is read only, its sync state and when it was seen
//! gone upstream; and the write-backs owed to two-way sources. Never a
//! value: the item itself is sealed in `secret` as every secret is.

use std::collections::HashSet;

use pill_proto::vault::SyncState;
use pill_proto::Millis;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{Keys, Typed};

/// The columns `secret_meta` gains for a synced item, with their types.
pub(crate) const PROVENANCE_COLUMNS: [(&str, &str); 12] = [
    ("source_id", "TEXT"),
    ("external_id", "TEXT"),
    ("external_hash", "TEXT"),
    ("synced_hash", "TEXT"),
    ("external_updated_at", "INTEGER"),
    ("synced_at", "INTEGER"),
    ("read_only", "INTEGER NOT NULL DEFAULT 0"),
    ("sync_state", "TEXT"),
    ("tombstoned_at", "INTEGER"),
    ("field_hashes", "TEXT"),
    ("vault", "TEXT"),
    ("upstream_meta", "TEXT"),
];

/// What `meta` notes what becomes of a disconnected source's items under,
/// before its id ([`Keys::note_disposition`]).
const DISPOSITION: &str = "vault_source_let_go:";

/// What becomes of a source's items as the owner disconnects it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Disposition {
    /// They go with it.
    Drop,
    /// They are the owner's own from then on, but for `valueless`, which go:
    /// those with no value here to keep, and those deleted already, here or
    /// upstream, which are never kept with the rest.
    Keep { valueless: Vec<String> },
}

impl Disposition {
    /// Those of a source's items `names` that go with it.
    pub(crate) fn going<'a>(&self, names: &'a [String]) -> HashSet<&'a str> {
        let names = names.iter().map(String::as_str);
        match self {
            Disposition::Drop => names.collect(),
            Disposition::Keep { valueless } => {
                let valueless: HashSet<&str> = valueless.iter().map(String::as_str).collect();
                names.filter(|name| valueless.contains(name)).collect()
            }
        }
    }
}

/// Where a synced item came from and how its sync stands.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Provenance {
    pub source_id: String,
    pub external_id: String,
    /// The manager's revision of it as last seen (what a write-back is
    /// checked upstream against).
    pub external_hash: Option<String>,
    /// Its keyed fingerprint at its last sync: what both sides are told
    /// changed against.
    pub synced_hash: Option<String>,
    pub external_updated_at: Option<Millis>,
    pub synced_at: Option<Millis>,
    pub read_only: bool,
    pub sync_state: SyncState,
    pub tombstoned_at: Option<Millis>,
    /// Each field's keyed fingerprint at its last sync (JSON, field to
    /// fingerprint): what a write-back is told changed, field by field.
    pub field_hashes: Option<String>,
    /// The manager's vault (folder, collection) it is in, as its last pull
    /// said (VS-1R3): named on its write-backs and live fetches. None for
    /// one kept before it was noted.
    pub vault: Option<String>,
    /// While it is in conflict, upstream's side as safe metadata alone
    /// (JSON `{label, username, urls}`, never a value, VS-1R3): what the
    /// owner compares before settling it. Never kept once it is settled.
    pub upstream_meta: Option<String>,
}

impl Provenance {
    /// Whether no use of it is allowed now: gone upstream.
    pub fn tombstoned(&self) -> bool {
        self.tombstoned_at.is_some() || self.sync_state == SyncState::Tombstoned
    }
}

/// One write-back owed to a two-way source.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueuedWriteback {
    pub source_id: String,
    pub name: String,
    /// `upsert` or `delete`.
    pub op: String,
    pub payload_hash: Option<String>,
    pub queued_at: Millis,
    pub attempts: u32,
    pub last_error: Option<String>,
}

/// One source's write-backs, oldest first, as [`writeback_from`] reads them.
const SELECT_WRITEBACKS: &str = "SELECT source_id, name, op, payload_hash, queued_at, attempts, last_error FROM vault_sync_queue WHERE source_id = ?1 ORDER BY queued_at, name";

fn writeback_from(row: &rusqlite::Row<'_>) -> rusqlite::Result<QueuedWriteback> {
    Ok(QueuedWriteback {
        source_id: row.get(0)?,
        name: row.get(1)?,
        op: row.get(2)?,
        payload_hash: row.get(3)?,
        queued_at: row.get(4)?,
        attempts: row.get::<_, i64>(5)?.max(0) as u32,
        last_error: row.get(6)?,
    })
}

const SELECT_PROVENANCE: &str = "m.source_id, m.external_id, m.external_hash, m.synced_hash, m.external_updated_at, m.synced_at, m.read_only, m.sync_state, m.tombstoned_at, m.field_hashes, m.vault, m.upstream_meta";

fn provenance_of(row: &rusqlite::Row<'_>, at: usize) -> rusqlite::Result<Provenance> {
    Ok(Provenance {
        source_id: row.get::<_, Option<String>>(at)?.unwrap_or_default(),
        external_id: row.get::<_, Option<String>>(at + 1)?.unwrap_or_default(),
        external_hash: row.get(at + 2)?,
        synced_hash: row.get(at + 3)?,
        external_updated_at: row.get(at + 4)?,
        synced_at: row.get(at + 5)?,
        read_only: row.get::<_, Option<i64>>(at + 6)?.unwrap_or(0) != 0,
        sync_state: row.get::<_, Option<String>>(at + 7)?.as_deref().and_then(SyncState::parse).unwrap_or_default(),
        tombstoned_at: row.get(at + 8)?,
        field_hashes: row.get(at + 9)?,
        vault: row.get(at + 10)?,
        upstream_meta: row.get(at + 11)?,
    })
}

fn note_provenance(conn: &Connection, name: &str, prov: &Provenance) -> Result<(), String> {
    conn.execute(
        "INSERT INTO secret_meta (name, source_id, external_id, external_hash, synced_hash, external_updated_at, synced_at, read_only, sync_state, tombstoned_at, field_hashes, vault, upstream_meta) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13) \
         ON CONFLICT(name) DO UPDATE SET source_id = excluded.source_id, external_id = excluded.external_id, external_hash = excluded.external_hash, \
         synced_hash = excluded.synced_hash, external_updated_at = excluded.external_updated_at, synced_at = excluded.synced_at, \
         read_only = excluded.read_only, sync_state = excluded.sync_state, tombstoned_at = excluded.tombstoned_at, field_hashes = excluded.field_hashes, vault = excluded.vault, upstream_meta = excluded.upstream_meta",
        params![
            name,
            (!prov.source_id.is_empty()).then_some(prov.source_id.as_str()),
            prov.external_id,
            prov.external_hash,
            prov.synced_hash,
            prov.external_updated_at,
            prov.synced_at,
            i64::from(prov.read_only),
            prov.sync_state.as_str(),
            prov.tombstoned_at,
            prov.field_hashes,
            prov.vault,
            // Settled, it is let go: kept only while in conflict.
            prov.upstream_meta.as_deref().filter(|_| prov.sync_state == SyncState::Conflict)
        ],
    )
    .map(|_| ())
    .map_err(|err| err.to_string())
}

impl Keys {
    /// Keeps a synced item: its sealed value, what is noted of it and its
    /// provenance, in one write, for the workspace. Its version. With a
    /// Vault password on, sealed to the vault's key, nothing opened.
    pub(crate) fn put_synced_secret(&self, name: &str, value: &str, now: Millis, typed: &Typed, prov: &Provenance) -> Result<u64, String> {
        if name.trim().is_empty() || value.is_empty() {
            return Err("a synced item needs a name and a value".into());
        }
        if prov.source_id.is_empty() {
            return Err("a synced item names its source".into());
        }
        let mut conn = self.conn_to_write()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|err| err.to_string())?;
        let existed: bool = tx.query_row("SELECT 1 FROM secret WHERE name = ?1", [name], |_| Ok(())).optional().map_err(|err| err.to_string())?.is_some();
        let version = Self::next_version(&tx, name)?;
        let (sealed, locked) = self.sealed_for_vault(&tx, name, version, value, None)?;
        tx.execute(
            "INSERT INTO secret (name, value, version, set_at, vault_sealed) VALUES (?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT(name) DO UPDATE SET value = excluded.value, version = excluded.version, set_at = excluded.set_at, vault_sealed = excluded.vault_sealed",
            params![name, sealed, version as i64, now, i64::from(locked)],
        )
        .map_err(|err| err.to_string())?;
        Self::note_version(&tx, name, version)?;
        Self::note_typed(&tx, name, typed)?;
        if !existed {
            tx.execute("INSERT INTO secret_meta (name, owner) VALUES (?1, 'workspace') ON CONFLICT(name) DO UPDATE SET owner = excluded.owner", [name]).map_err(|err| err.to_string())?;
        }
        note_provenance(&tx, name, prov)?;
        tx.commit().map_err(|err| err.to_string())?;
        drop(conn);
        self.secret_changed(name);
        Ok(version)
    }

    /// Sets a kept item's provenance (its value untouched). False when no
    /// secret is kept under `name`.
    pub(crate) fn set_provenance(&self, name: &str, prov: &Provenance) -> Result<bool, String> {
        let conn = self.conn_to_write()?;
        let kept = conn.query_row("SELECT 1 FROM secret WHERE name = ?1", [name], |_| Ok(())).optional().map_err(|err| err.to_string())?.is_some();
        if !kept {
            return Ok(false);
        }
        note_provenance(&conn, name, prov)?;
        // Deleted here or gone upstream, it is used no more: what was
        // unlocked of it ends with it (VP-1).
        if !prov.source_id.is_empty() && crate::vault::gone_upstream(prov) {
            self.unlocks.revoke_secret(name);
        }
        Ok(true)
    }

    /// A kept secret's provenance, when a source synced it.
    pub fn provenance(&self, name: &str) -> Option<Provenance> {
        self.try_provenance(name).ok().flatten()
    }

    /// [`Keys::provenance`], or why it could not be read: for what is let go
    /// of only where there is none.
    pub(crate) fn try_provenance(&self, name: &str) -> Result<Option<Provenance>, String> {
        let conn = self.conn();
        conn.query_row(
            &format!("SELECT {SELECT_PROVENANCE} FROM secret_meta m JOIN secret s ON s.name = m.name WHERE m.name = ?1 AND m.source_id IS NOT NULL"),
            [name],
            |row| provenance_of(row, 0),
        )
        .optional()
        .map_err(|err| format!("keys.db: {err}"))
    }

    /// Every synced item's provenance, by name.
    pub fn provenances(&self) -> std::collections::HashMap<String, Provenance> {
        let conn = self.conn();
        let Ok(mut stmt) = conn.prepare(&format!("SELECT m.name, {SELECT_PROVENANCE} FROM secret_meta m JOIN secret s ON s.name = m.name WHERE m.source_id IS NOT NULL")) else {
            return Default::default();
        };
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, provenance_of(row, 1)?)));
        rows.map(|rows| rows.filter_map(Result::ok).collect()).unwrap_or_default()
    }

    /// One source's synced items, by name, sorted.
    pub fn synced_items(&self, source_id: &str) -> Vec<(String, Provenance)> {
        let conn = self.conn();
        let Ok(mut stmt) = conn.prepare(&format!("SELECT m.name, {SELECT_PROVENANCE} FROM secret_meta m JOIN secret s ON s.name = m.name WHERE m.source_id = ?1 ORDER BY m.name")) else {
            return Vec::new();
        };
        let rows = stmt.query_map([source_id], |row| Ok((row.get::<_, String>(0)?, provenance_of(row, 1)?)));
        rows.map(|rows| rows.filter_map(Result::ok).collect()).unwrap_or_default()
    }

    /// The names of one source's items, or why they could not be read: for
    /// what is let go of once none is left, where "not read" is never "none"
    /// (as [`Keys::synced_items`] has it).
    pub(crate) fn synced_names(&self, source_id: &str) -> Result<Vec<String>, String> {
        let read = || -> rusqlite::Result<Vec<String>> {
            let conn = self.conn();
            let mut stmt = conn.prepare("SELECT m.name FROM secret_meta m JOIN secret s ON s.name = m.name WHERE m.source_id = ?1 ORDER BY m.name")?;
            let names = stmt.query_map([source_id], |row| row.get(0))?;
            names.collect()
        };
        read().map_err(|err| format!("keys.db: {err}"))
    }

    /// Every source something is kept of here: its key, an item it synced, or
    /// a write-back owed to it.
    pub(crate) fn vault_source_ids(&self) -> Result<Vec<String>, String> {
        let read = || -> rusqlite::Result<Vec<String>> {
            let conn = self.conn();
            let mut stmt = conn.prepare(
                "SELECT substr(name, length(?1) + 1) AS id FROM secret WHERE substr(name, 1, length(?1)) = ?1 \
                 UNION SELECT m.source_id FROM secret_meta m JOIN secret s ON s.name = m.name WHERE m.source_id IS NOT NULL \
                 UNION SELECT source_id FROM vault_sync_queue ORDER BY id",
            )?;
            let ids = stmt.query_map([pill_proto::vault::VAULT_SOURCE_SECRET_PREFIX], |row| row.get(0))?;
            ids.collect()
        };
        Ok(read().map_err(|err| format!("keys.db: {err}"))?.into_iter().filter(|id| !id.is_empty()).collect())
    }

    /// Notes, before the record lets source `id` go, what becomes of its
    /// items, either way: should the hub stop on the way, its next start knows
    /// ([`Keys::disposition`]). `None`: noted no more. It says nothing of a
    /// source the record has.
    pub(crate) fn note_disposition(&self, id: &str, disposition: Option<&Disposition>) -> Result<(), String> {
        let name = format!("{DISPOSITION}{id}");
        let done = match disposition {
            Some(disposition) => {
                let noted = serde_json::to_string(disposition).map_err(|err| err.to_string())?;
                self.conn_to_write()?.execute("INSERT INTO meta (name, value) VALUES (?1, ?2) ON CONFLICT(name) DO UPDATE SET value = excluded.value", params![name, noted])
            }
            None => self.conn_to_write()?.execute("DELETE FROM meta WHERE name = ?1", [name]),
        };
        done.map(|_| ()).map_err(|err| format!("keys.db: {err}"))
    }

    /// What was to become of the items of source `id`, being let go
    /// ([`Keys::note_disposition`]); none where nobody noted it.
    pub(crate) fn disposition(&self, id: &str) -> Result<Option<Disposition>, String> {
        let noted: Option<String> = self.conn().query_row("SELECT value FROM meta WHERE name = ?1", [format!("{DISPOSITION}{id}")], |row| row.get(0)).optional().map_err(|err| format!("keys.db: {err}"))?;
        noted.map(|noted| serde_json::from_str(&noted).map_err(|err| format!("keys.db: what becomes of the items of `{id}`: {err}"))).transpose()
    }

    /// The name a source's item (by the manager's id) is kept under.
    pub fn synced_name_of(&self, source_id: &str, external_id: &str) -> Option<String> {
        let conn = self.conn();
        conn.query_row(
            "SELECT m.name FROM secret_meta m JOIN secret s ON s.name = m.name WHERE m.source_id = ?1 AND m.external_id = ?2 ORDER BY m.name LIMIT 1",
            params![source_id, external_id],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
    }

    /// Whether a secret is kept under `name`, whatever it is.
    pub fn secret_kept(&self, name: &str) -> bool {
        self.conn().query_row("SELECT 1 FROM secret WHERE name = ?1", [name], |_| Ok(())).optional().ok().flatten().is_some()
    }

    /// Owes a two-way source the write-back of `name` (`upsert` or
    /// `delete`), replacing one owed already (its attempts start again).
    pub(crate) fn queue_writeback(&self, source_id: &str, name: &str, op: &str, payload_hash: Option<&str>, now: Millis) -> Result<(), String> {
        self.conn_to_write()?
            .execute(
                "INSERT INTO vault_sync_queue (source_id, name, op, payload_hash, queued_at, attempts, last_error) VALUES (?1, ?2, ?3, ?4, ?5, 0, NULL) \
                 ON CONFLICT(source_id, name) DO UPDATE SET op = excluded.op, payload_hash = excluded.payload_hash, queued_at = excluded.queued_at, attempts = 0, last_error = NULL",
                params![source_id, name, op, payload_hash, now],
            )
            .map(|_| ())
            .map_err(|err| err.to_string())
    }

    /// The write-backs owed to a source, oldest first; one that cannot be
    /// read is left out.
    pub fn writebacks(&self, source_id: &str) -> Vec<QueuedWriteback> {
        let conn = self.conn();
        let Ok(mut stmt) = conn.prepare(SELECT_WRITEBACKS) else { return Vec::new() };
        let rows = stmt.query_map([source_id], writeback_from);
        rows.map(|rows| rows.filter_map(Result::ok).collect()).unwrap_or_default()
    }

    /// [`Keys::writebacks`], or why any of them could not be read: for a
    /// caller that must never take "not read" for "none owed".
    pub(crate) fn try_writebacks(&self, source_id: &str) -> Result<Vec<QueuedWriteback>, String> {
        let read = || -> rusqlite::Result<Vec<QueuedWriteback>> {
            let conn = self.conn();
            let mut stmt = conn.prepare(SELECT_WRITEBACKS)?;
            let rows = stmt.query_map([source_id], writeback_from)?;
            rows.collect()
        };
        read().map_err(|err| format!("keys.db: {err}"))
    }

    /// A write-back done (or owed no longer).
    pub(crate) fn writeback_done(&self, source_id: &str, name: &str) -> Result<(), String> {
        self.conn_to_write()?.execute("DELETE FROM vault_sync_queue WHERE source_id = ?1 AND name = ?2", params![source_id, name]).map(|_| ()).map_err(|err| err.to_string())
    }

    /// A write-back done only while the one owed is still the one queued at
    /// `queued_at`: a newer edit queued meanwhile stays owed. Whether it
    /// was let go.
    pub(crate) fn writeback_done_if(&self, source_id: &str, name: &str, queued_at: Millis) -> Result<bool, String> {
        self.conn_to_write()?
            .execute("DELETE FROM vault_sync_queue WHERE source_id = ?1 AND name = ?2 AND queued_at = ?3", params![source_id, name, queued_at])
            .map(|gone| gone > 0)
            .map_err(|err| err.to_string())
    }

    /// The write-back owed for `name` now, if any.
    pub fn writeback_of(&self, source_id: &str, name: &str) -> Option<QueuedWriteback> {
        self.writebacks(source_id).into_iter().find(|queued| queued.name == name)
    }

    /// A write-back's attempts started again (the owner's own sync).
    pub(crate) fn writeback_retry(&self, source_id: &str, name: &str) -> Result<(), String> {
        self.conn_to_write()?.execute("UPDATE vault_sync_queue SET attempts = 0, last_error = NULL WHERE source_id = ?1 AND name = ?2", params![source_id, name]).map(|_| ()).map_err(|err| err.to_string())
    }

    /// A write-back that failed: its attempts so far, with the error's
    /// fixed code.
    pub(crate) fn writeback_failed(&self, source_id: &str, name: &str, code: &str) -> Result<u32, String> {
        let conn = self.conn_to_write()?;
        conn.execute("UPDATE vault_sync_queue SET attempts = attempts + 1, last_error = ?3 WHERE source_id = ?1 AND name = ?2", params![source_id, name, code]).map_err(|err| err.to_string())?;
        conn.query_row("SELECT attempts FROM vault_sync_queue WHERE source_id = ?1 AND name = ?2", params![source_id, name], |row| row.get::<_, i64>(0))
            .optional()
            .map(|n| n.unwrap_or(0).max(0) as u32)
            .map_err(|err| err.to_string())
    }

    /// A write-back the manager refused for good (read only, a request it
    /// cannot make, VS-1R3 X4): its tries used up at once, `code` noted,
    /// so it is tried again on the owner's own sync alone, never unasked.
    pub(crate) fn writeback_gave_up(&self, source_id: &str, name: &str, code: &str, tries: u32) -> Result<(), String> {
        self.conn_to_write()?.execute("UPDATE vault_sync_queue SET attempts = MAX(attempts, ?4), last_error = ?3 WHERE source_id = ?1 AND name = ?2", params![source_id, name, code, i64::from(tries)]).map(|_| ()).map_err(|err| err.to_string())
    }

    /// Every write-back owed to a source let go (a source disconnected).
    pub(crate) fn drop_writebacks(&self, source_id: &str) -> Result<usize, String> {
        self.conn_to_write()?.execute("DELETE FROM vault_sync_queue WHERE source_id = ?1", [source_id]).map_err(|err| err.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-hub-synced-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A synced item's provenance is kept beside its sealed value in one
    /// write, read back by name, by source and by the manager's id; a
    /// write-back is owed, failed and done; and none of it holds a value.
    #[test]
    fn provenance_and_writebacks_round_trip_without_a_value() {
        let dir = scratch("round-trip");
        let keys = Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap();
        let typed = Typed { kind: pill_proto::vault::SecretKind::Password, label: Some("GitHub".into()), meta: Some(serde_json::json!({ "username": "alice" })) };
        let prov = Provenance { source_id: "vs_a".into(), external_id: "ext-1".into(), external_hash: Some("rev-1".into()), synced_hash: Some("h1:aa".into()), synced_at: Some(5), read_only: true, ..Default::default() };
        let value = r#"{"v":2,"kind":"password","username":"alice","password":"s3cret-value"}"#;
        keys.put_synced_secret("1p/github", value, 5, &typed, &prov).unwrap();
        assert_eq!(keys.provenance("1p/github"), Some(prov.clone()));
        assert_eq!(keys.synced_name_of("vs_a", "ext-1").as_deref(), Some("1p/github"));
        assert_eq!(keys.synced_items("vs_a").len(), 1);
        assert!(keys.synced_items("vs_b").is_empty());
        assert_eq!(keys.secret_owner("1p/github"), Some(crate::keys::SecretOwner::Workspace));
        assert_eq!(keys.secret_typed("1p/github").unwrap().kind, pill_proto::vault::SecretKind::Password);
        // A plain secret has none.
        keys.put_secret("PLAIN", "v", 6).unwrap();
        assert!(keys.provenance("PLAIN").is_none());
        // Tombstoned, it is told so.
        let gone = Provenance { sync_state: SyncState::Tombstoned, tombstoned_at: Some(9), ..prov.clone() };
        assert!(keys.set_provenance("1p/github", &gone).unwrap());
        assert!(keys.provenance("1p/github").unwrap().tombstoned());
        assert!(!keys.set_provenance("nope", &gone).unwrap());
        // The queue.
        keys.queue_writeback("vs_a", "1p/github", "upsert", Some("h1:bb"), 10).unwrap();
        assert_eq!(keys.writeback_failed("vs_a", "1p/github", "provider_locked").unwrap(), 1);
        let owed = keys.writebacks("vs_a");
        assert_eq!(owed.len(), 1);
        assert_eq!((owed[0].attempts, owed[0].last_error.as_deref()), (1, Some("provider_locked")));
        keys.queue_writeback("vs_a", "1p/github", "upsert", Some("h1:cc"), 11).unwrap();
        assert_eq!(keys.writebacks("vs_a")[0].attempts, 0, "owed again, its attempts start again");
        keys.writeback_done("vs_a", "1p/github").unwrap();
        assert!(keys.writebacks("vs_a").is_empty());
        // The provenance goes with the secret.
        assert!(keys.drop_secret("1p/github").unwrap());
        assert!(keys.provenance("1p/github").is_none() && keys.synced_name_of("vs_a", "ext-1").is_none());
        // No column of `secret_meta` holds the value.
        let conn = keys.file();
        let text: String = conn.query_row("SELECT group_concat(COALESCE(meta_json, '') || COALESCE(external_hash, '') || COALESCE(synced_hash, ''), '|') FROM secret_meta", [], |row| row.get::<_, Option<String>>(0)).unwrap().unwrap_or_default();
        assert!(!text.contains("s3cret-value"), "{text}");
    }

    /// One write-back that cannot be read is said to be, never taken for none
    /// owed; [`Keys::writebacks`] leaves it out.
    #[test]
    fn a_writeback_that_cannot_be_read_is_never_none_owed() {
        let dir = scratch("unread-writeback");
        let keys = Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap();
        assert_eq!(keys.try_writebacks("vs_a").unwrap(), []);
        keys.queue_writeback("vs_a", "1p/one", "delete", None, 10).unwrap();
        keys.queue_writeback("vs_a", "1p/two", "upsert", Some("h1:bb"), 11).unwrap();
        keys.queue_writeback("vs_b", "1p/three", "upsert", None, 12).unwrap();
        assert_eq!(keys.try_writebacks("vs_a").unwrap(), keys.writebacks("vs_a"));
        assert_eq!(keys.writebacks("vs_a").len(), 2);
        keys.file().execute("UPDATE vault_sync_queue SET attempts = X'ff' WHERE name = '1p/one'", []).unwrap();
        assert!(keys.try_writebacks("vs_a").unwrap_err().starts_with("keys.db: "));
        assert_eq!(keys.writebacks("vs_a").len(), 1);
        assert_eq!(keys.try_writebacks("vs_b").unwrap().len(), 1, "another source's is no matter");
        keys.file().execute("DROP TABLE vault_sync_queue", []).unwrap();
        assert!(keys.try_writebacks("vs_b").is_err() && keys.writebacks("vs_b").is_empty());
    }

    /// The migration runs again on a store that has it, adding nothing.
    #[test]
    fn the_migration_is_idempotent() {
        let dir = scratch("migrate");
        drop(Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap());
        let keys = Keys::open(&dir.join("keys.db"), &dir.join("local.key")).unwrap();
        let conn = keys.file();
        for (column, _) in PROVENANCE_COLUMNS {
            let has: bool = conn.prepare("SELECT 1 FROM pragma_table_info('secret_meta') WHERE name = ?1").and_then(|mut stmt| stmt.exists([column])).unwrap();
            assert!(has, "{column}");
        }
        let queue: bool = conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'vault_sync_queue'").and_then(|mut stmt| stmt.exists([])).unwrap();
        assert!(queue);
    }
}
