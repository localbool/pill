//! Files the hub derives from a deliverable's revision (a thumbnail, a
//! page's picture, waveform peaks, a video proxy, a CAD model's GLB), kept
//! by their content under `<hub data>/derived-assets` and read back by
//! `(revision, asset key)`: what `files.stream_ticket`'s `derived_asset`
//! target streams ([`crate::file_stream`]).
//!
//! - **Named safely.** A revision and an asset key are each 1 to 128 of
//!   `[A-Za-z0-9._-]`, never starting with a dot (so never `.`, `..` or a
//!   hidden file) and never holding `..`: neither is ever a path of its own.
//! - **Kept by content.** A payload is written once under its SHA-256
//!   (`objects/<sha256>`, a temporary file renamed into place) and never
//!   changed after; an entry's record (`entries/<revision>/<key>.json`)
//!   says its type, name, hash, size and when it was last read. Two entries
//!   with the same bytes share one payload.
//! - **Bounded.** At most [`ENTRIES_MOST`] entries and the cache's bytes
//!   (`PILL_DERIVED_CACHE_BYTES`, 512 MiB by default) are kept: the least
//!   lately read go first when one is added. A single asset over
//!   [`ASSET_MOST`] is refused.
//! - **Safe to show.** A type that can run script where a browser shows it
//!   ([`crate::file_stream::is_active`]) is kept as
//!   `application/octet-stream`, and a type that is not `type/subtype` is
//!   too: what streams it never runs it.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// The most bytes one asset may be.
pub const ASSET_MOST: u64 = 32 << 20;
/// The most entries kept at once.
pub const ENTRIES_MOST: usize = 2_048;
/// The most characters of a revision or an asset key.
pub const NAME_MOST: usize = 128;
/// The most characters of an asset's file name.
const FILE_NAME_MOST: usize = 255;
/// The type an asset is kept as when its own is unsafe to show or unknown.
pub const OPAQUE: &str = "application/octet-stream";

/// One asset, as its record says it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DerivedAsset {
    pub revision: String,
    pub asset_key: String,
    pub media_type: String,
    pub name: String,
    /// Its bytes' SHA-256, lowercase hex: its payload's name.
    pub sha256: String,
    pub byte_size: u64,
    /// When it was last read or written, in milliseconds since the epoch.
    pub last_accessed: i64,
    /// The SHA-256 of the bytes it was derived from, when it was kept by
    /// them ([`DerivedAssetCache::put_for_source`]): the same document's
    /// asset found again under another revision ([`DerivedAssetCache::get_by_source`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_sha256: Option<String>,
}

/// What the cache holds in memory: every entry's record, by its key.
#[derive(Default)]
struct Index {
    entries: HashMap<(String, String), DerivedAsset>,
    bytes: u64,
}

impl Index {
    /// The bytes of the payloads kept: each payload once, however many
    /// entries share it.
    fn payload_bytes(&self) -> u64 {
        let mut seen = std::collections::HashSet::new();
        self.entries.values().filter(|e| seen.insert(e.sha256.clone())).map(|e| e.byte_size).sum()
    }
}

/// The derived asset cache.
pub struct DerivedAssetCache {
    root: PathBuf,
    max_bytes: u64,
    max_entries: usize,
    index: Mutex<Index>,
    /// Held through each `put` and `get` whole: a payload is never let go
    /// by one while another names it.
    ops: Mutex<()>,
    /// Revisions forgotten ([`DerivedAssetCache::forget_revisions`]) since
    /// the cache was opened: nothing is kept as theirs again, so work under
    /// way when they were forgotten (a picture being drawn) leaves nothing
    /// behind. Read and written under `ops`.
    forgotten: Mutex<std::collections::HashSet<String>>,
}

/// Whether a revision or an asset key is safe to name a file by: 1 to
/// [`NAME_MOST`] of `[A-Za-z0-9._-]`, not starting with a dot, with no `..`.
pub fn safe_name(name: &str) -> bool {
    (1..=NAME_MOST).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !name.starts_with('.')
        && !name.contains("..")
}

/// A media type as it is kept: lowercased, `type/subtype` with its
/// parameters, else [`OPAQUE`]; one that can run script, [`OPAQUE`].
pub fn kept_media_type(media_type: &str) -> String {
    let lowered = media_type.trim().to_ascii_lowercase();
    if lowered.is_empty() || lowered.len() > 255 || lowered.chars().any(|c| c.is_control()) {
        return OPAQUE.into();
    }
    let essence = lowered.split(';').next().unwrap_or("").trim();
    let token = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$&^_.+-".contains(&b));
    let well_formed = matches!(essence.split_once('/'), Some((kind, sub)) if token(kind) && token(sub));
    if !well_formed || crate::file_stream::is_active(&lowered) {
        return OPAQUE.into();
    }
    lowered
}

/// A file name as it is kept: no control character or path separator, at
/// most 255 characters; `asset` when nothing is left.
fn kept_name(name: &str) -> String {
    let clean: String = name.chars().filter(|c| !c.is_control()).map(|c| if c == '/' || c == '\\' { '_' } else { c }).take(FILE_NAME_MOST).collect();
    let clean = clean.trim().to_owned();
    if clean.is_empty() || clean == "." || clean == ".." { "asset".into() } else { clean }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn now_ms() -> i64 {
    crate::now_ms()
}

impl DerivedAssetCache {
    /// Opens (making it if need be) the cache at `root`, holding at most
    /// `max_bytes` of payloads and `max_entries` entries; the records found
    /// there read back, and any that are unreadable or whose payload is
    /// gone dropped.
    pub fn open(root: impl AsRef<Path>, max_bytes: u64, max_entries: usize) -> Result<Arc<DerivedAssetCache>, String> {
        let root = root.as_ref().to_path_buf();
        for dir in [root.join("objects"), root.join("entries"), root.join("tmp")] {
            std::fs::create_dir_all(&dir).map_err(|err| format!("{}: {err}", dir.display()))?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700));
        }
        // Left over from a write cut short: never a payload.
        if let Ok(list) = std::fs::read_dir(root.join("tmp")) {
            for entry in list.flatten() {
                let _ = std::fs::remove_file(entry.path());
            }
        }
        let cache = DerivedAssetCache { root, max_bytes: max_bytes.max(1), max_entries: max_entries.max(1), index: Mutex::default(), ops: Mutex::default(), forgotten: Mutex::default() };
        let mut index = Index::default();
        if let Ok(revisions) = std::fs::read_dir(cache.root.join("entries")) {
            for revision in revisions.flatten() {
                let Ok(keys) = std::fs::read_dir(revision.path()) else { continue };
                for key in keys.flatten() {
                    let path = key.path();
                    let read = std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<DerivedAsset>(&bytes).ok());
                    let kept = read.filter(|asset| {
                        safe_name(&asset.revision) && safe_name(&asset.asset_key) && pill_proto::node_files::sha256_hex_ok(&asset.sha256) && asset.source_sha256.as_deref().is_none_or(pill_proto::node_files::sha256_hex_ok) && cache.payload_size(&asset.sha256) == Some(asset.byte_size) && path == cache.entry_path(&asset.revision, &asset.asset_key)
                    });
                    match kept {
                        Some(asset) => {
                            index.entries.insert((asset.revision.clone(), asset.asset_key.clone()), asset);
                        }
                        None => {
                            let _ = std::fs::remove_file(&path);
                        }
                    }
                }
            }
        }
        index.bytes = index.payload_bytes();
        *cache.index.lock().unwrap_or_else(|p| p.into_inner()) = index;
        // Payloads no entry names, and a cache over its bounds (they were
        // lowered since), put right.
        cache.collect_garbage();
        cache.evict_until(0, None);
        Ok(Arc::new(cache))
    }

    /// Where payloads are kept: every one is inside it.
    pub fn objects_dir(&self) -> PathBuf {
        self.root.join("objects")
    }

    /// Where an asset's payload is.
    pub fn object_path(&self, asset: &DerivedAsset) -> PathBuf {
        self.objects_dir().join(&asset.sha256)
    }

    fn entry_path(&self, revision: &str, asset_key: &str) -> PathBuf {
        self.root.join("entries").join(revision).join(format!("{asset_key}.json"))
    }

    fn payload_size(&self, sha256: &str) -> Option<u64> {
        let meta = std::fs::symlink_metadata(self.objects_dir().join(sha256)).ok()?;
        meta.file_type().is_file().then_some(meta.len())
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Index> {
        self.index.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// How many entries are kept.
    pub fn len(&self) -> usize {
        self.held().entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// How many bytes of payloads are kept.
    pub fn total_bytes(&self) -> u64 {
        self.held().bytes
    }

    /// Keeps `bytes` as `revision`'s asset `asset_key`, replacing what was
    /// kept under that key; the least lately read let go first while the
    /// cache would be over its bounds. Blocking: run it off the runtime.
    pub fn put(&self, revision: &str, asset_key: &str, media_type: &str, name: &str, bytes: &[u8]) -> Result<DerivedAsset, String> {
        self.keep(revision, asset_key, None, media_type, name, bytes)
    }

    /// [`DerivedAssetCache::put`], the asset said to be derived from bytes
    /// whose SHA-256 is `source_sha256`: found again by them with
    /// [`DerivedAssetCache::get_by_source`]. Still kept as `revision`'s, so
    /// [`DerivedAssetCache::forget_revisions`] lets it go with the
    /// revision. Blocking.
    pub fn put_for_source(&self, revision: &str, asset_key: &str, source_sha256: &str, media_type: &str, name: &str, bytes: &[u8]) -> Result<DerivedAsset, String> {
        if !pill_proto::node_files::sha256_hex_ok(source_sha256) {
            return Err("a source is named by its SHA-256, 64 hex digits".into());
        }
        self.keep(revision, asset_key, Some(source_sha256.to_ascii_lowercase()), media_type, name, bytes)
    }

    fn keep(&self, revision: &str, asset_key: &str, source_sha256: Option<String>, media_type: &str, name: &str, bytes: &[u8]) -> Result<DerivedAsset, String> {
        let _ops = self.ops.lock().unwrap_or_else(|p| p.into_inner());
        if self.forgotten.lock().unwrap_or_else(|p| p.into_inner()).contains(revision) {
            return Err("that revision was forgotten: nothing is kept as its".into());
        }
        if !safe_name(revision) {
            return Err(format!("a revision is named by 1 to {NAME_MOST} letters, digits, `.`, `_` or `-`"));
        }
        if !safe_name(asset_key) {
            return Err(format!("an asset key is 1 to {NAME_MOST} letters, digits, `.`, `_` or `-`, never starting with `.` or holding `..`"));
        }
        let size = bytes.len() as u64;
        if size > ASSET_MOST {
            return Err(format!("a derived asset is at most {} MiB", ASSET_MOST >> 20));
        }
        if size > self.max_bytes {
            return Err("the asset is larger than the whole derived asset cache".into());
        }
        let sha256 = hex(&Sha256::digest(bytes));
        // The payload first: an entry never names bytes that are not there.
        if self.payload_size(&sha256) != Some(size) {
            self.write_atomically(&self.objects_dir().join(&sha256), bytes)?;
        }
        let asset = DerivedAsset { revision: revision.to_owned(), asset_key: asset_key.to_owned(), media_type: kept_media_type(media_type), name: kept_name(name), sha256, byte_size: size, last_accessed: now_ms(), source_sha256 };
        let entry = self.entry_path(revision, asset_key);
        if let Some(dir) = entry.parent() {
            std::fs::create_dir_all(dir).map_err(|err| err.to_string())?;
        }
        let record = serde_json::to_vec(&asset).map_err(|err| err.to_string())?;
        self.write_atomically(&entry, &record)?;
        let key = (revision.to_owned(), asset_key.to_owned());
        {
            let mut index = self.held();
            index.entries.insert(key.clone(), asset.clone());
            index.bytes = index.payload_bytes();
        }
        self.evict_until(0, Some(&key));
        self.collect_garbage();
        Ok(asset)
    }

    /// The asset kept as `revision`'s `asset_key`, its last read now; none
    /// when there is none, or its payload is gone or changed size. Blocking.
    pub fn get(&self, revision: &str, asset_key: &str) -> Option<DerivedAsset> {
        let _ops = self.ops.lock().unwrap_or_else(|p| p.into_inner());
        if !safe_name(revision) || !safe_name(asset_key) {
            return None;
        }
        let key = (revision.to_owned(), asset_key.to_owned());
        let found = self.held().entries.get(&key).cloned()?;
        if self.payload_size(&found.sha256) != Some(found.byte_size) {
            self.remove(&key);
            return None;
        }
        let mut index = self.held();
        let entry = index.entries.get_mut(&key)?;
        entry.last_accessed = now_ms().max(entry.last_accessed);
        Some(entry.clone())
    }

    /// An asset kept as `asset_key` of any revision, derived from bytes
    /// whose SHA-256 is `source_sha256` ([`DerivedAssetCache::put_for_source`]),
    /// its payload still there; its last read now. The most lately read when
    /// there are several. Blocking.
    pub fn get_by_source(&self, source_sha256: &str, asset_key: &str) -> Option<DerivedAsset> {
        let _ops = self.ops.lock().unwrap_or_else(|p| p.into_inner());
        if !pill_proto::node_files::sha256_hex_ok(source_sha256) || !safe_name(asset_key) {
            return None;
        }
        let source = source_sha256.to_ascii_lowercase();
        loop {
            let found = {
                let index = self.held();
                let mut matching: Vec<&DerivedAsset> = index.entries.values().filter(|e| e.asset_key == asset_key && e.source_sha256.as_deref() == Some(source.as_str())).collect();
                matching.sort_by_key(|e| std::cmp::Reverse(e.last_accessed));
                matching.first().map(|e| (*e).clone())
            }?;
            let key = (found.revision.clone(), found.asset_key.clone());
            if self.payload_size(&found.sha256) != Some(found.byte_size) {
                self.remove(&key);
                continue;
            }
            let mut index = self.held();
            let entry = index.entries.get_mut(&key)?;
            entry.last_accessed = now_ms().max(entry.last_accessed);
            return Some(entry.clone());
        }
    }

    /// An asset's bytes, read back whole and checked: its size and its
    /// SHA-256 must be the record's, else it is not there. Blocking.
    pub fn read_bytes(&self, asset: &DerivedAsset) -> Result<Vec<u8>, String> {
        const GONE: &str = "the derived asset is not there";
        if !pill_proto::node_files::sha256_hex_ok(&asset.sha256) || asset.byte_size > ASSET_MOST {
            return Err(GONE.into());
        }
        let (file, size) = crate::visual_render::kept_file(&self.objects_dir(), self.object_path(asset)).map_err(|_| GONE)?;
        if size != asset.byte_size {
            return Err(GONE.into());
        }
        let mut bytes = Vec::with_capacity(size as usize);
        std::io::Read::read_to_end(&mut std::io::Read::take(file, ASSET_MOST + 1), &mut bytes).map_err(|_| GONE)?;
        if bytes.len() as u64 != asset.byte_size || hex(&Sha256::digest(&bytes)) != asset.sha256 {
            return Err(GONE.into());
        }
        Ok(bytes)
    }

    /// Every asset derived from one of `revisions` let go, however lately it
    /// was read, and none kept as theirs again while the cache is open: how
    /// many. What a disconnected provider account's synced
    /// copies leave, and the assets of synced revisions past their time
    /// (`crate::deliverable_providers`). Blocking.
    pub fn forget_revisions(&self, revisions: &std::collections::HashSet<String>) -> usize {
        let _ops = self.ops.lock().unwrap_or_else(|p| p.into_inner());
        self.forgotten.lock().unwrap_or_else(|p| p.into_inner()).extend(revisions.iter().cloned());
        let keys: Vec<(String, String)> = self.held().entries.iter().filter(|(_, asset)| revisions.contains(&asset.revision)).map(|(key, _)| key.clone()).collect();
        for key in &keys {
            self.remove(key);
        }
        keys.len()
    }

    /// An entry let go: its record, and its payload when no other entry
    /// names it.
    fn remove(&self, key: &(String, String)) {
        let gone = {
            let mut index = self.held();
            let gone = index.entries.remove(key);
            index.bytes = index.payload_bytes();
            gone
        };
        if let Some(gone) = gone {
            let _ = std::fs::remove_file(self.entry_path(&gone.revision, &gone.asset_key));
            if let Some(dir) = self.entry_path(&gone.revision, &gone.asset_key).parent() {
                let _ = std::fs::remove_dir(dir);
            }
            let shared = self.held().entries.values().any(|e| e.sha256 == gone.sha256);
            if !shared {
                let _ = std::fs::remove_file(self.objects_dir().join(&gone.sha256));
            }
        }
    }

    /// The least lately read let go until `room` more bytes fit and the
    /// cache is within its bounds; `keep` never goes.
    fn evict_until(&self, room: u64, keep: Option<&(String, String)>) {
        loop {
            let victim = {
                let index = self.held();
                let over = index.entries.len() > self.max_entries || index.bytes.saturating_add(room) > self.max_bytes;
                if !over {
                    return;
                }
                index.entries.iter().filter(|(key, _)| Some(*key) != keep).min_by_key(|(_, e)| e.last_accessed).map(|(key, _)| key.clone())
            };
            match victim {
                Some(key) => self.remove(&key),
                None => return,
            }
        }
    }

    /// Payloads no entry names, let go.
    fn collect_garbage(&self) {
        let named: std::collections::HashSet<String> = self.held().entries.values().map(|e| e.sha256.clone()).collect();
        if let Ok(list) = std::fs::read_dir(self.objects_dir()) {
            for entry in list.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if !named.contains(&name) {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }

    /// `bytes` written to `to` whole or not at all: a temporary file in the
    /// cache's own `tmp`, synced, then renamed into place.
    fn write_atomically(&self, to: &Path, bytes: &[u8]) -> Result<(), String> {
        let mut random = [0u8; 12];
        getrandom::fill(&mut random).map_err(|err| err.to_string())?;
        let temp = self.root.join("tmp").join(hex(&random));
        let written = (|| -> std::io::Result<()> {
            let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            std::fs::rename(&temp, to)
        })();
        if let Err(err) = written {
            let _ = std::fs::remove_file(&temp);
            return Err(format!("the derived asset could not be kept: {err}"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-derived-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn names_are_a_safe_charset_never_a_path() {
        for good in ["rev_01JD0000000000000000000001", "thumb-256.png", "a", "peaks_v2", &"a".repeat(128)] {
            assert!(safe_name(good), "{good}");
        }
        for bad in ["", ".", "..", ".hidden", "a/b", "a\\b", "a..b", "../etc", "a b", "é", &"a".repeat(129), "a\0", "%2e%2e"] {
            assert!(!safe_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn an_unsafe_or_unknown_type_is_kept_opaque() {
        assert_eq!(kept_media_type("image/PNG"), "image/png");
        assert_eq!(kept_media_type("video/mp4; codecs=\"avc1\""), "video/mp4; codecs=\"avc1\"");
        for unsafe_type in ["text/html", "image/svg+xml", "application/xhtml+xml", "text/javascript", "application/xml", "", "nonsense", "a/b/c", "text/plain\r\nx: y"] {
            assert_eq!(kept_media_type(unsafe_type), OPAQUE, "{unsafe_type:?}");
        }
    }

    #[test]
    fn an_asset_is_kept_by_content_read_back_and_survives_a_reopen() {
        let dir = scratch("keep");
        let cache = DerivedAssetCache::open(&dir, 1 << 20, 16).unwrap();
        let kept = cache.put("rev_1", "thumb.png", "image/png", "q3/plan.png", b"PNGBYTES").unwrap();
        assert_eq!((kept.media_type.as_str(), kept.name.as_str(), kept.byte_size), ("image/png", "q3_plan.png", 8));
        assert_eq!(kept.sha256, hex(&Sha256::digest(b"PNGBYTES")));
        assert_eq!(std::fs::read(cache.object_path(&kept)).unwrap(), b"PNGBYTES");
        assert!(cache.object_path(&kept).starts_with(cache.objects_dir()));
        let got = cache.get("rev_1", "thumb.png").expect("kept");
        assert_eq!((got.sha256.as_str(), got.media_type.as_str()), (kept.sha256.as_str(), "image/png"));
        assert!(cache.get("rev_1", "other").is_none() && cache.get("rev_2", "thumb.png").is_none());
        assert!(cache.get("../rev_1", "thumb.png").is_none());
        // The same bytes under two keys: one payload.
        cache.put("rev_2", "thumb.png", "image/png", "x.png", b"PNGBYTES").unwrap();
        assert_eq!((cache.len(), cache.total_bytes()), (2, 8));
        drop(cache);
        let again = DerivedAssetCache::open(&dir, 1 << 20, 16).unwrap();
        assert_eq!(again.len(), 2);
        assert_eq!(again.get("rev_2", "thumb.png").unwrap().sha256, kept.sha256);
        // A payload gone from under its record: not there.
        std::fs::remove_file(again.object_path(&kept)).unwrap();
        assert!(again.get("rev_1", "thumb.png").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unsafe_names_oversized_assets_and_active_types_are_refused_or_neutralised() {
        let dir = scratch("refuse");
        let cache = DerivedAssetCache::open(&dir, 64 << 20, 16).unwrap();
        assert!(cache.put("../x", "k", "image/png", "a", b"x").is_err());
        assert!(cache.put("rev", "a/b", "image/png", "a", b"x").is_err());
        assert!(cache.put("rev", "..", "image/png", "a", b"x").is_err());
        let big = vec![0u8; (ASSET_MOST + 1) as usize];
        assert!(cache.put("rev", "big", "video/mp4", "a", &big).unwrap_err().contains("at most"));
        let page = cache.put("rev", "page", "text/html", "x.html", b"<script>").unwrap();
        assert_eq!(page.media_type, OPAQUE);
        assert!(cache.is_empty() || cache.len() == 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn puts_and_gets_at_once_never_leave_an_entry_without_its_payload() {
        let dir = scratch("race");
        let cache = DerivedAssetCache::open(&dir, 1 << 20, 3).unwrap();
        let workers: Vec<_> = (0..6)
            .map(|n| {
                let cache = cache.clone();
                std::thread::spawn(move || {
                    for i in 0..60 {
                        // The same bytes under many keys share one payload.
                        let body = if i % 2 == 0 { b"shared".to_vec() } else { format!("own-{n}-{i}").into_bytes() };
                        cache.put("rev", &format!("k{}", (n + i) % 5), "image/png", "a.png", &body).unwrap();
                        if let Some(asset) = cache.get("rev", &format!("k{}", i % 5)) {
                            assert_eq!(asset.revision, "rev");
                        }
                    }
                })
            })
            .collect();
        for worker in workers {
            worker.join().unwrap();
        }
        assert!(cache.len() <= 3);
        let entries: Vec<DerivedAsset> = cache.held().entries.values().cloned().collect();
        assert!(!entries.is_empty());
        for asset in entries {
            assert_eq!(cache.payload_size(&asset.sha256), Some(asset.byte_size), "{}'s payload is there", asset.asset_key);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_least_lately_read_go_first_within_bytes_and_entries() {
        let dir = scratch("evict");
        let cache = DerivedAssetCache::open(&dir, 30, 3).unwrap();
        cache.put("r", "a", "image/png", "a", &[1u8; 10]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        cache.put("r", "b", "image/png", "b", &[2u8; 10]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        cache.put("r", "c", "image/png", "c", &[3u8; 10]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        // `a` read: `b` is now the least lately read.
        assert!(cache.get("r", "a").is_some());
        std::thread::sleep(std::time::Duration::from_millis(3));
        cache.put("r", "d", "image/png", "d", &[4u8; 10]).unwrap();
        assert!(cache.get("r", "b").is_none(), "the least lately read went");
        assert!(cache.get("r", "a").is_some() && cache.get("r", "c").is_some() && cache.get("r", "d").is_some());
        assert!(cache.total_bytes() <= 30 && cache.len() <= 3);
        // Its payload went with it.
        let payloads = std::fs::read_dir(cache.objects_dir()).unwrap().count();
        assert_eq!(payloads, 3);
        // One larger than the whole cache: refused.
        assert!(cache.put("r", "e", "image/png", "e", &[5u8; 31]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn source(of: &[u8]) -> String {
        hex(&Sha256::digest(of))
    }

    #[test]
    fn an_asset_kept_for_its_source_is_found_again_under_another_revision_and_read_back_checked() {
        let dir = scratch("source");
        let cache = DerivedAssetCache::open(&dir, 1 << 20, 16).unwrap();
        let doc = source(b"the document");
        assert!(cache.put_for_source("rev_1", "thumb.png", "not-a-hash", "image/png", "a.png", b"PNG").is_err());
        assert!(cache.get_by_source(&doc, "thumb.png").is_none());
        let kept = cache.put_for_source("rev_1", "thumb.png", &doc.to_ascii_uppercase(), "image/png", "a.png", b"PNGBYTES").unwrap();
        assert_eq!(kept.source_sha256.as_deref(), Some(doc.as_str()), "kept lowercase");
        // Found by its source from any revision, read back whole.
        let found = cache.get_by_source(&doc, "thumb.png").expect("by its source");
        assert_eq!((found.revision.as_str(), found.sha256.as_str()), ("rev_1", kept.sha256.as_str()));
        assert_eq!(cache.read_bytes(&found).unwrap(), b"PNGBYTES");
        assert!(cache.get_by_source(&doc, "other.png").is_none() && cache.get_by_source(&source(b"else"), "thumb.png").is_none());
        assert!(cache.get_by_source("../x", "thumb.png").is_none() && cache.get_by_source(&doc, "../x").is_none());
        // Aliased to a second revision: one payload, both found.
        let again = cache.put_for_source("rev_2", "thumb.png", &doc, "image/png", "a.png", &cache.read_bytes(&found).unwrap()).unwrap();
        assert_eq!((cache.len(), cache.total_bytes(), again.sha256.as_str()), (2, 8, kept.sha256.as_str()));
        // A plain put says no source, and is never found by one.
        let plain = cache.put("rev_3", "thumb.png", "image/png", "a.png", b"OTHER").unwrap();
        assert_eq!(plain.source_sha256, None);
        // Truncated or changed under its record: not read back.
        std::fs::write(cache.object_path(&kept), b"PNGBYTEZ").unwrap();
        assert!(cache.read_bytes(&kept).is_err(), "changed bytes of the same size");
        std::fs::write(cache.object_path(&kept), b"PNG").unwrap();
        assert!(cache.read_bytes(&kept).is_err(), "truncated");
        assert!(cache.get_by_source(&doc, "thumb.png").is_none(), "a payload not its size is let go");
        assert_eq!(cache.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_record_without_a_source_reads_back_and_forgetting_revisions_lets_go_of_every_payload() {
        let dir = scratch("legacy");
        let cache = DerivedAssetCache::open(&dir, 1 << 20, 16).unwrap();
        let old = cache.put("rev_old", "thumb.png", "image/png", "a.png", b"OLD").unwrap();
        let record = std::fs::read_to_string(cache.entry_path("rev_old", "thumb.png")).unwrap();
        assert!(!record.contains("source_sha256"), "a record with no source is written as before: {record}");
        let doc = source(b"doc");
        cache.put_for_source("rev_a", "office-inspect-v1.json", &doc, "application/json", "i.json", b"{}").unwrap();
        cache.put_for_source("rev_a", "office-thumb.png", &doc, "image/png", "t.png", b"THUMB").unwrap();
        cache.put_for_source("rev_b", "office-thumb.png", &doc, "image/png", "t.png", b"THUMB").unwrap();
        drop(cache);
        let cache = DerivedAssetCache::open(&dir, 1 << 20, 16).unwrap();
        // Read once: every get sets last_accessed to the time it was read.
        let read = cache.get("rev_old", "thumb.png").unwrap();
        assert_eq!(read, DerivedAsset { last_accessed: read.last_accessed, ..old });
        assert_eq!(cache.get_by_source(&doc, "office-thumb.png").unwrap().source_sha256.as_deref(), Some(doc.as_str()));
        // Both revisions forgotten: every entry and payload derived from them gone.
        let forgotten = cache.forget_revisions(&["rev_a".to_owned(), "rev_b".to_owned()].into_iter().collect());
        assert_eq!(forgotten, 3);
        assert!(cache.get_by_source(&doc, "office-thumb.png").is_none() && cache.get_by_source(&doc, "office-inspect-v1.json").is_none());
        assert_eq!((cache.len(), cache.total_bytes()), (1, 3));
        assert_eq!(std::fs::read_dir(cache.objects_dir()).unwrap().count(), 1, "only rev_old's payload is left");
        assert!(!cache.root.join("entries").join("rev_a").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_forgotten_revision_keeps_nothing_again_and_leaves_nothing_on_disk() {
        let dir = scratch("forgotten");
        let cache = DerivedAssetCache::open(&dir, 1 << 20, 16).unwrap();
        let doc = source(b"doc");
        cache.put_for_source("rev_gone", "office-thumb.png", &doc, "image/png", "t.png", b"THUMB").unwrap();
        cache.put_for_source("rev_kept", "office-thumb.png", &doc, "image/png", "t.png", b"OTHER").unwrap();
        assert_eq!(cache.forget_revisions(&["rev_gone".to_owned()].into_iter().collect()), 1);
        // What was under way when it was forgotten: refused, nothing written.
        assert!(cache.put("rev_gone", "office-thumb.png", "image/png", "t.png", b"LATE").unwrap_err().contains("forgotten"));
        assert!(cache.put_for_source("rev_gone", "office-inspect-v1.json", &doc, "application/json", "i.json", b"{}").unwrap_err().contains("forgotten"));
        assert!(cache.get("rev_gone", "office-thumb.png").is_none());
        assert!(!cache.root.join("entries").join("rev_gone").exists());
        assert_eq!(std::fs::read_dir(cache.objects_dir()).unwrap().count(), 1, "only rev_kept's payload");
        assert_eq!(std::fs::read_dir(cache.root.join("tmp")).unwrap().count(), 0);
        // Other revisions are kept as before.
        cache.put("rev_new", "office-thumb.png", "image/png", "t.png", b"NEW").unwrap();
        assert_eq!(cache.len(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
