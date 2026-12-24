//! The pictures a project's wiki keeps (`wiki.asset_upload`): logos,
//! diagrams, screenshots a page shows as `pill-wiki-asset://was_…`. The hub
//! keeps their bytes here, one file per picture named by the hash of its
//! bytes, and gives the record only where they are (`sha256:` and the
//! hash), what they are and their size. The record keeps the asset (its id,
//! its project, its name, its alt text) and says who may read it; the
//! bytes are read back only through an asset the caller may see.
//!
//! What a picture is, is found by its first bytes, never by what a sender
//! says: PNG, JPEG, GIF, WebP and AVIF up to 8 MiB, and SVG up to 2 MiB,
//! only from a file named `.svg` (`pill_proto::wiki_asset_check`). The same
//! bytes are kept once on disk whichever projects upload them, and no
//! answer names a file by its hash or says it was kept already for another
//! project. Only the time an upload takes may differ (bytes kept already
//! are not written again), and only for an uploader who holds those exact
//! bytes.
//!
//! Nothing is written before the record says yes (`wiki_asset_admit`):
//! the sender's project, and room for one more picture there, so a refused
//! upload never leaves a file behind.
//!
//! There is no web address for a kept picture: the app reads its bytes
//! over its own line (`wiki.asset_read`), as it reads a message's
//! pictures, so no page of the hub's origin ever serves an SVG that could
//! run a script there. An SVG is drawn from a `data:` address alone
//! (`client/app/src/md/imageRef.ts`, `svgUrl`), never a `blob:` one.

use std::path::PathBuf;

use sha2::{Digest, Sha256};

/// Where the hub keeps the pictures of every project's wiki.
#[derive(Clone, Debug)]
pub struct WikiAssets {
    dir: PathBuf,
    /// What each upload made of a kept file it took ([`Promoted`]), by
    /// its command, beside `dir`.
    promoted: PathBuf,
}

/// What the hub filled into an upload made of a kept file
/// (`wiki.asset_upload` with `attachment`), noted by its command id: told
/// again once that file is forgotten, the same command is filled the
/// same, and the record gives its first answer.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Promoted {
    pub filename: String,
    pub at: String,
    pub media_type: String,
    pub size: u64,
}

/// How long a [`Promoted`] note is kept: long past any command told again.
pub const PROMOTED_KEPT: std::time::Duration = std::time::Duration::from_secs(7 * 24 * 60 * 60);

/// A kept picture: what its bytes are, and the bytes.
#[derive(Clone, Debug, PartialEq)]
pub struct Kept {
    pub media_type: &'static str,
    pub bytes: Vec<u8>,
}

impl WikiAssets {
    /// Pictures kept under `dir`, made when the first one is kept.
    pub fn new(dir: PathBuf) -> WikiAssets {
        let promoted = dir.with_extension("promoted");
        WikiAssets { dir, promoted }
    }

    /// Where bytes are kept: `sha256:` and the hex of their hash.
    pub fn at_of(bytes: &[u8]) -> String {
        format!("sha256:{}", crate::keys::hex(&Sha256::digest(bytes)))
    }

    /// The file a place names, or none for anything but a hash of ours.
    fn path(&self, at: &str) -> Option<PathBuf> {
        let hex = at.strip_prefix("sha256:")?;
        (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())).then(|| self.dir.join(hex))
    }

    /// What bytes uploaded under `filename` are and where they would be
    /// kept, or why they are not kept (`pill_proto::wiki_asset_check`): one
    /// sniff and one hash. Blocking: run it off the runtime.
    pub fn check(bytes: &[u8], filename: &str) -> Result<(String, &'static str), String> {
        let kind = pill_proto::wiki_asset_check(bytes, filename)?;
        Ok((WikiAssets::at_of(bytes), kind))
    }

    /// Keeps a wiki picture uploaded under `filename`: where it is kept and
    /// what it is, or why it is not ([`WikiAssets::check`], then
    /// [`WikiAssets::put_at`]).
    pub fn put(&self, bytes: &[u8], filename: &str) -> Result<(String, &'static str), String> {
        let (at, kind) = WikiAssets::check(bytes, filename)?;
        self.put_at(bytes, &at)?;
        Ok((at, kind))
    }

    /// Keeps bytes [`WikiAssets::check`] passed, at the place it gave
    /// (`at`, their hash), without sniffing or hashing them again. Written
    /// whole beside its place and then put there, so a reader never sees
    /// half of one; bytes kept already are not written again.
    pub fn put_at(&self, bytes: &[u8], at: &str) -> Result<(), String> {
        let path = self.path(at).ok_or("the picture could not be kept: no place of ours")?;
        // The place is the bytes' own hash, as `check` gave it: a debug
        // build checks it still is.
        debug_assert_eq!(WikiAssets::at_of(bytes), at, "kept where its check said");
        if path.exists() {
            return Ok(());
        }
        std::fs::create_dir_all(&self.dir).map_err(|err| format!("the picture could not be kept: {err}"))?;
        // A name of its own for each write, so two uploads of the same
        // bytes at once never write into one file.
        let partial = self.dir.join(format!(".{}.{}.partial", &at[7..], uniq()));
        let written = std::fs::write(&partial, bytes).and_then(|()| std::fs::rename(&partial, &path));
        if let Err(err) = written {
            let _ = std::fs::remove_file(&partial);
            return Err(format!("the picture could not be kept: {err}"));
        }
        Ok(())
    }

    /// The note of a command's [`Promoted`], by the hash of its id (any id
    /// is a safe file name so).
    fn promoted_note(&self, command: &str) -> PathBuf {
        self.promoted.join(format!("{}.json", crate::keys::hex(&Sha256::digest(command.as_bytes()))))
    }

    /// Notes what an upload of a kept file was filled with, by its command
    /// id, and lets go of notes older than [`PROMOTED_KEPT`]. Blocking.
    pub fn note_promoted(&self, command: &str, promoted: &Promoted) {
        if std::fs::create_dir_all(&self.promoted).is_err() {
            return;
        }
        if let Ok(entries) = std::fs::read_dir(&self.promoted) {
            for entry in entries.flatten() {
                let old = entry.metadata().and_then(|m| m.modified()).ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age > PROMOTED_KEPT);
                if old {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
        let Ok(json) = serde_json::to_vec(promoted) else { return };
        let note = self.promoted_note(command);
        let partial = self.promoted.join(format!(".{}.partial", uniq()));
        if std::fs::write(&partial, json).and_then(|()| std::fs::rename(&partial, &note)).is_err() {
            let _ = std::fs::remove_file(&partial);
        }
    }

    /// What an upload of a kept file was filled with, if one under this
    /// command id was noted ([`WikiAssets::note_promoted`]).
    pub fn promoted(&self, command: &str) -> Option<Promoted> {
        serde_json::from_slice(&std::fs::read(self.promoted_note(command)).ok()?).ok()
    }

    /// Whether bytes are kept there.
    pub fn has(&self, at: &str) -> bool {
        self.path(at).is_some_and(|path| path.is_file())
    }

    /// A kept picture, or none when nothing is kept there. Its type is
    /// found again from its bytes, and its size and hash held to what was
    /// checked when it was kept: a file changed on the disk since is as
    /// good as none, and one grown past the largest picture kept is never
    /// read further than that. Blocking: run it off the runtime.
    pub fn get(&self, at: &str) -> Option<Kept> {
        use std::io::Read;
        let mut bytes = Vec::new();
        let file = std::fs::File::open(self.path(at)?).ok()?;
        file.take(pill_proto::WIKI_ASSET_RASTER_MOST + 1).read_to_end(&mut bytes).ok()?;
        // The cheap checks first, the hash of at most 8 MiB last.
        if bytes.len() as u64 > pill_proto::WIKI_ASSET_RASTER_MOST {
            return None;
        }
        let media_type = pill_proto::wiki_asset_kind(&bytes)?;
        if bytes.len() as u64 > pill_proto::wiki_asset_most(media_type) || WikiAssets::at_of(&bytes) != at {
            return None;
        }
        Some(Kept { media_type, bytes })
    }
}

/// A number no other write in this process has taken.
fn uniq() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    format!("{}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::{WIKI_ASSET_RASTER_MOST, WIKI_ASSET_SVG_MOST};

    /// The smallest PNG there is: one transparent pixel.
    const PIXEL: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
    ];
    const SVG: &[u8] = b"<?xml version=\"1.0\"?>\n<!-- logo -->\n<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"/>";

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-wiki-assets-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn a_picture_is_kept_once_under_its_hash_and_read_back_as_it_was() {
        let dir = scratch("once");
        let store = WikiAssets::new(dir.clone());
        let (at, kind) = store.put(PIXEL, "pixel.png").unwrap();
        assert_eq!((at.as_str(), kind), (WikiAssets::at_of(PIXEL).as_str(), "image/png"));
        // The same bytes under another name: the same place, kept once.
        assert_eq!(store.put(PIXEL, "again.png").unwrap().0, at);
        assert_eq!(store.get(&at), Some(Kept { media_type: "image/png", bytes: PIXEL.to_vec() }));
        let (svg_at, svg_kind) = store.put(SVG, "logo.svg").unwrap();
        assert_eq!(svg_kind, "image/svg+xml");
        assert_eq!(store.get(&svg_at).unwrap().bytes, SVG);
        let names: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names.len(), 2, "kept once each, nothing partial left: {names:?}");
        // Only a hash of ours names a file.
        for bad in ["sha256:../../etc/passwd", "sha256:ABC", "md5:00", &at[7..], &at.to_uppercase()] {
            assert_eq!(store.get(bad), None, "{bad}");
        }
        assert_eq!(store.get(&WikiAssets::at_of(b"never kept")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// What is read back is what was kept: a file changed on the disk (other
    /// bytes of the same kind, some added, some lost), or one past its
    /// kind's cap though its name is its hash, is as good as none.
    #[test]
    fn a_picture_changed_on_disk_or_past_its_cap_is_not_read_back() {
        let dir = scratch("changed");
        let store = WikiAssets::new(dir.clone());
        let (at, _) = store.put(PIXEL, "pixel.png").unwrap();
        let file = dir.join(&at[7..]);
        let mut other = PIXEL.to_vec();
        *other.last_mut().unwrap() ^= 0xff;
        let mut longer = PIXEL.to_vec();
        longer.push(0);
        for changed in [other.as_slice(), &longer, &PIXEL[..PIXEL.len() - 1], SVG] {
            std::fs::write(&file, changed).unwrap();
            assert_eq!(store.get(&at), None, "{} bytes", changed.len());
        }
        std::fs::write(&file, PIXEL).unwrap();
        assert_eq!(store.get(&at).unwrap().bytes, PIXEL, "as it was kept again");
        // Named by their own hash, so their size alone refuses them.
        for (start, most) in [(PIXEL, WIKI_ASSET_RASTER_MOST), (SVG, WIKI_ASSET_SVG_MOST)] {
            let mut sized = start.to_vec();
            for (size, read) in [(most as usize, true), (most as usize + 1, false)] {
                sized.resize(size, b' ');
                let at = WikiAssets::at_of(&sized);
                std::fs::write(dir.join(&at[7..]), &sized).unwrap();
                assert_eq!(store.get(&at).is_some(), read, "{size} bytes");
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_checked_picture_is_kept_where_its_check_said_and_a_promotion_is_noted() {
        let dir = scratch("checked");
        let store = WikiAssets::new(dir.clone());
        let (at, kind) = WikiAssets::check(PIXEL, "pixel.png").unwrap();
        assert_eq!((at.as_str(), kind), (WikiAssets::at_of(PIXEL).as_str(), "image/png"));
        assert!(!store.has(&at), "a check keeps nothing");
        store.put_at(PIXEL, &at).unwrap();
        assert_eq!(store.get(&at).unwrap().bytes, PIXEL);
        // Only a place of ours.
        assert!(store.put_at(PIXEL, "sha256:../../x").is_err());
        assert!(WikiAssets::check(b"<script>", "x.svg").is_err());
        // A note per command, read back by its id; another id has none.
        let noted = Promoted { filename: "chart.png".into(), at: at.clone(), media_type: kind.into(), size: PIXEL.len() as u64 };
        store.note_promoted("cmd/../1", &noted);
        assert_eq!(store.promoted("cmd/../1"), Some(noted));
        assert_eq!(store.promoted("cmd-2"), None);
        let names: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, [at[7..].to_owned()], "notes are kept beside the pictures, never among them");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(dir.with_extension("promoted"));
    }

    #[test]
    fn only_pictures_are_kept_found_by_their_bytes_within_their_caps() {
        let dir = scratch("refused");
        let store = WikiAssets::new(dir.clone());
        // Markup that is no SVG, under any name; an SVG not named `.svg`.
        for (bytes, name) in [
            (&b"<html><script>alert(1)</script></html>"[..], "page.svg"),
            (b"<script>alert(1)</script>", "x.png"),
            (b"#!/bin/sh\nrm -rf /", "run.png"),
            (b"%PDF-1.7", "doc.png"),
            (SVG, "logo.png"),
            (SVG, "logo"),
            (SVG, ".svg"),
            (b"", "empty.png"),
        ] {
            assert!(store.put(bytes, name).is_err(), "{name}: {}", String::from_utf8_lossy(bytes));
        }
        // Too large: a raster past 8 MiB, an SVG past 2 MiB.
        let mut large = PIXEL.to_vec();
        large.resize(WIKI_ASSET_RASTER_MOST as usize + 1, 0);
        assert!(store.put(&large, "big.png").unwrap_err().contains("8 MiB"));
        large.truncate(WIKI_ASSET_RASTER_MOST as usize);
        assert!(store.put(&large, "big.png").is_ok(), "8 MiB itself is kept");
        let mut svg = SVG.to_vec();
        svg.resize(WIKI_ASSET_SVG_MOST as usize + 1, b' ');
        assert!(store.put(&svg, "big.svg").unwrap_err().contains("2 MiB"));
        svg.truncate(WIKI_ASSET_SVG_MOST as usize);
        assert!(store.put(&svg, "big.svg").is_ok(), "2 MiB itself is kept");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
