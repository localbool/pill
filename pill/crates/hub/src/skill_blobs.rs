//! The files of the skills the hub keeps (`skill.create`,
//! `skill.put_files`): one file per distinct content, named by the hex of
//! its SHA-256, under `<hub data>/skill_blobs/`. The record keeps each
//! skill's paths, hashes, sizes and executable bits (`SkillRow::files`),
//! never the bytes; this store keeps the bytes, never a path or a name.
//!
//! As the wiki's pictures (`wiki_assets`): a file is written whole beside
//! its place and then renamed into it, so a reader never sees half of one,
//! and bytes kept already are not written again. Every read checks the
//! bytes against their name and refuses a file that is not a plain file
//! (a link put there is never followed), so what is read back is what was
//! kept. A blob's age is the last time it was kept or found kept for a
//! command (bytes sent again, or named by the member's `kept`): each resets
//! it. A blob no live skill and no open ask names is let go once older than
//! a grace period ([`SkillBlobs::collect`]): a command still on its way to
//! the record kept or found its files moments ago, so none it names is old.
//!
//! [`prepare`] turns the files a command carries into entries and bytes,
//! checking each path, its encoding and the caps before anything is
//! written.

use std::collections::{BTreeSet, HashSet};
use std::ops::Bound;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, PoisonError, RwLock};
use std::time::Duration;

use pill_proto::{sha256_hex, sha256_hex_ok, skill_md_description, skill_path_check, skill_path_key, SkillFileEntry, SkillFileInput, SKILL_BUNDLE_MOST, SKILL_FILES_MOST, SKILL_FILE_MOST, SKILL_MD, SKILL_MD_MOST};

/// How long a blob no live skill names is kept before it is let go.
pub const SKILL_BLOB_GRACE: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// How many more names a half-written file is tried under when one is
/// taken already.
const PARTIAL_TRIES: usize = 8;

/// How often the hub sweeps the files no skill names (and once at its start).
pub const SKILL_BLOB_SWEEP_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// Where the hub keeps the skills' files.
///
/// A sweep ([`SkillBlobs::collect`]) holds `lock` alone; keeping a file or
/// finding it kept ([`SkillBlobs::put`], [`SkillBlobs::holds`]) shares it,
/// so a sweep that read a blob as old never lets it go between a command
/// finding it kept (and making it young) and the record naming it.
#[derive(Clone, Debug)]
pub struct SkillBlobs {
    dir: PathBuf,
    lock: Arc<RwLock<()>>,
    sweeps: Arc<Sweeps>,
}

/// The sweeps a burst of changes asks for, run one at a time: one runs,
/// and one more after it when any was asked for while it ran.
#[derive(Debug, Default)]
struct Sweeps {
    running: AtomicBool,
    asked: AtomicBool,
}

impl SkillBlobs {
    /// Files kept under `dir`, made when the first one is kept.
    pub fn new(dir: PathBuf) -> SkillBlobs {
        SkillBlobs { dir, lock: Arc::new(RwLock::new(())), sweeps: Arc::default() }
    }

    /// Asks for a sweep. True when the caller is to run it (none runs
    /// now); false when the one running will sweep again once it ends.
    pub fn sweep_asked(&self) -> bool {
        self.sweeps.asked.store(true, Ordering::SeqCst);
        self.sweeps.running.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }

    /// A sweep is starting: what was asked before now it covers.
    pub fn sweep_starting(&self) {
        self.sweeps.asked.store(false, Ordering::SeqCst);
    }

    /// A sweep ended. True when the caller is to sweep again (one was
    /// asked for while it ran, and no other caller took it up).
    pub fn sweep_ended(&self) -> bool {
        self.sweeps.running.store(false, Ordering::SeqCst);
        self.sweeps.asked.load(Ordering::SeqCst) && self.sweeps.running.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }

    /// The file a hash names, or none for anything but the lowercase hex
    /// of a SHA-256.
    fn path(&self, sha256: &str) -> Option<PathBuf> {
        sha256_hex_ok(sha256).then(|| self.dir.join(sha256))
    }

    /// Keeps bytes under the hex of their hash, and answers it. Blocking.
    pub fn put(&self, bytes: &[u8]) -> Result<String, String> {
        self.put_with(bytes, uniq)
    }

    /// [`SkillBlobs::put`], each half-written file named by `fresh` (a
    /// number no other write took).
    fn put_with(&self, bytes: &[u8], mut fresh: impl FnMut() -> String) -> Result<String, String> {
        let _shared = self.lock.read().unwrap_or_else(PoisonError::into_inner);
        let sha256 = sha256_hex(bytes);
        let path = self.path(&sha256).ok_or("the file could not be kept")?;
        if self.get(&sha256).is_some() {
            // Kept already: young again, so no sweep running now lets go
            // of what this command is about to name.
            touch(&path);
            return Ok(sha256);
        }
        std::fs::create_dir_all(&self.dir).map_err(|err| format!("the file could not be kept: {err}"))?;
        // Made new (`O_EXCL`): never one put there before it, nor a link.
        // A name taken already (left by a run before this one, whose
        // process had this one's number) is someone else's: another name is
        // tried, and that file is left as it is.
        let mut tries = 0;
        let (partial, mut file) = loop {
            let partial = self.dir.join(format!(".{sha256}.{}.partial", fresh()));
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&partial) {
                Ok(file) => break (partial, file),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists && tries < PARTIAL_TRIES => tries += 1,
                Err(err) => return Err(format!("the file could not be kept: {err}")),
            }
        };
        // On disk before it takes its name: a crash never leaves a named
        // file short of its bytes.
        let written = std::io::Write::write_all(&mut file, bytes).and_then(|()| file.sync_all());
        drop(file);
        let written = written.and_then(|()| std::fs::rename(&partial, &path));
        if let Err(err) = written {
            // Ours alone: made new above.
            let _ = std::fs::remove_file(&partial);
            return Err(format!("the file could not be kept: {err}"));
        }
        // The rename on disk too, so a crash never loses a name the record
        // is about to be given.
        #[cfg(unix)]
        if let Ok(dir) = std::fs::File::open(&self.dir) {
            let _ = dir.sync_all();
        }
        Ok(sha256)
    }

    /// Whether bytes of this hash are kept whole, of this size; one that is
    /// is made young again, as [`SkillBlobs::put`] makes it.
    pub fn holds(&self, sha256: &str, size: u64) -> bool {
        let _shared = self.lock.read().unwrap_or_else(PoisonError::into_inner);
        let Some(path) = self.path(sha256) else { return false };
        let whole = std::fs::symlink_metadata(&path).is_ok_and(|meta| meta.file_type().is_file() && meta.len() == size);
        if whole {
            touch(&path);
        }
        whole
    }

    /// The bytes kept under a hash, checked against it: none when nothing
    /// (or no plain file) is kept there, or what is there is not those
    /// bytes. Blocking.
    pub fn get(&self, sha256: &str) -> Option<Vec<u8>> {
        let path = self.path(sha256)?;
        let meta = std::fs::symlink_metadata(&path).ok()?;
        if !meta.file_type().is_file() || meta.len() > SKILL_FILE_MOST.max(SKILL_MD_MOST) {
            return None;
        }
        let bytes = std::fs::read(&path).ok()?;
        (sha256_hex(&bytes) == sha256).then_some(bytes)
    }

    /// Lets go of every blob no live skill names (`named`) and of writes
    /// left half done, once older than `grace`. Answers how many went.
    /// Anything in the folder that is not one of ours is left alone.
    /// Blocking.
    pub fn collect(&self, named: &HashSet<String>, grace: Duration) -> usize {
        let _alone = self.lock.write().unwrap_or_else(PoisonError::into_inner);
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return 0 };
        let mut gone = 0;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let ours = sha256_hex_ok(&name) || (name.starts_with('.') && name.ends_with(".partial"));
            if !ours || named.contains(&name) {
                continue;
            }
            let old = entry.metadata().and_then(|meta| meta.modified()).ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age >= grace);
            if old && std::fs::remove_file(entry.path()).is_ok() {
                gone += 1;
            }
        }
        gone
    }
}

/// The files a command carries, made ready to keep: each one's entry, its
/// bytes, and `SKILL.md`'s front-matter description when it is among them.
#[derive(Debug, Default)]
pub struct Prepared {
    pub entries: Vec<SkillFileEntry>,
    pub bytes: Vec<Vec<u8>>,
    pub description: Option<String>,
}

/// Checks the files a command carries and decodes them, before anything is
/// kept: each path a path in a skill (`skill_path_check`) and sent once
/// (case and canonical form aside, `skill_path_key`), each with its bytes as `utf8` or `base64` (one of them),
/// each within its cap (`SKILL.md` within its own, and text), the files
/// within the caps on their count and their total.
pub fn prepare(files: &[SkillFileInput]) -> Result<Prepared, String> {
    if files.len() > SKILL_FILES_MOST {
        return Err(format!("a skill holds at most {SKILL_FILES_MOST} files"));
    }
    let mut seen = BTreeSet::new();
    let mut out = Prepared::default();
    let mut total: u64 = 0;
    for file in files {
        skill_path_check(&file.path)?;
        if !seen.insert(skill_path_key(&file.path)) {
            return Err(format!("`{}` is sent twice", file.path));
        }
        let most = if file.path == SKILL_MD { SKILL_MD_MOST } else { SKILL_FILE_MOST };
        let too_big = || format!("`{}` is over {} KiB", file.path, most / 1024);
        let bytes = match (&file.utf8, &file.base64) {
            (Some(text), None) => {
                if text.len() as u64 > most {
                    return Err(too_big());
                }
                text.as_bytes().to_vec()
            }
            (None, Some(data)) => {
                // Too long to be within the cap, it is not decoded at all.
                if data.trim().len() as u64 > most.div_ceil(3) * 4 {
                    return Err(too_big());
                }
                crate::pictures::base64_decode(data.trim()).map_err(|_| format!("`{}`: `base64` is not standard base64", file.path))?
            }
            _ => return Err(format!("`{}`: give its bytes once, as `utf8` or `base64`", file.path)),
        };
        if bytes.len() as u64 > most {
            return Err(too_big());
        }
        if file.path == SKILL_MD {
            let text = std::str::from_utf8(&bytes).map_err(|_| format!("`{SKILL_MD}` is UTF-8 text"))?;
            out.description = skill_md_description(text);
        }
        total = total.saturating_add(bytes.len() as u64);
        if total > SKILL_BUNDLE_MOST {
            return Err(format!("a skill's files hold at most {} MiB together", SKILL_BUNDLE_MOST / (1024 * 1024)));
        }
        out.entries.push(SkillFileEntry { path: file.path.clone(), sha256: sha256_hex(&bytes), size: bytes.len() as u64, executable: file.executable.unwrap_or(false) });
        out.bytes.push(bytes);
    }
    for file in files {
        let folder = format!("{}/", skill_path_key(&file.path));
        // Paths under `folder` sort together, from `folder` on: the first
        // key at or after it is one of them, or there are none.
        if seen.range::<str, _>((Bound::Included(folder.as_str()), Bound::Unbounded)).next().is_some_and(|other| other.starts_with(&folder)) {
            return Err(format!("`{}` is a file and a folder", file.path));
        }
    }
    Ok(out)
}

/// Makes a kept file's age start now. A plain file only (the caller found
/// one); a failure leaves it as old as it was.
fn touch(path: &std::path::Path) {
    if let Ok(file) = std::fs::OpenOptions::new().write(true).open(path) {
        let _ = file.set_modified(std::time::SystemTime::now());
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

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-skill-blobs-{name}-{}", uniq()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn text(path: &str, body: &str) -> SkillFileInput {
        SkillFileInput { path: path.into(), utf8: Some(body.into()), base64: None, executable: None }
    }

    #[test]
    fn bytes_are_kept_once_by_their_hash_and_read_back_checked() {
        let dir = scratch("keep");
        let blobs = SkillBlobs::new(dir.clone());
        let sha = blobs.put(b"hello").unwrap();
        assert_eq!(sha, sha256_hex(b"hello"));
        assert_eq!(blobs.put(b"hello").unwrap(), sha, "the same bytes, the same place");
        assert_eq!(blobs.get(&sha).unwrap(), b"hello");
        assert!(blobs.holds(&sha, 5) && !blobs.holds(&sha, 4));
        assert!(blobs.get(&"0".repeat(64)).is_none());
        for bad in ["../x", "ABC", "", &"A".repeat(64), &format!("{sha}/..")] {
            assert!(blobs.get(bad).is_none(), "{bad}");
        }
        // Bytes changed on disk are never read back.
        std::fs::write(dir.join(&sha), b"jello").unwrap();
        assert!(blobs.get(&sha).is_none());
        // Kept again, they are put right.
        assert_eq!(blobs.put(b"hello").unwrap(), sha);
        assert_eq!(blobs.get(&sha).unwrap(), b"hello");
        assert!(std::fs::read_dir(&dir).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".partial")), "no half write left");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_store_is_never_followed() {
        let dir = scratch("link");
        let blobs = SkillBlobs::new(dir.clone());
        std::fs::create_dir_all(&dir).unwrap();
        let outside = dir.with_extension("outside");
        std::fs::write(&outside, b"secret").unwrap();
        let sha = sha256_hex(b"secret");
        std::os::unix::fs::symlink(&outside, dir.join(&sha)).unwrap();
        assert!(blobs.get(&sha).is_none() && !blobs.holds(&sha, 6));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_file(&outside);
    }

    #[test]
    fn only_old_blobs_no_skill_names_are_let_go() {
        let dir = scratch("gc");
        let blobs = SkillBlobs::new(dir.clone());
        let kept = blobs.put(b"kept").unwrap();
        let loose = blobs.put(b"loose").unwrap();
        std::fs::write(dir.join(".abc.1-1.partial"), b"half").unwrap();
        std::fs::write(dir.join("README"), b"not ours").unwrap();
        let named: HashSet<String> = [kept.clone()].into();
        assert_eq!(blobs.collect(&named, SKILL_BLOB_GRACE), 0, "nothing is old yet");
        assert_eq!(blobs.collect(&named, Duration::ZERO), 2, "the loose blob and the half write");
        assert!(blobs.get(&kept).is_some() && blobs.get(&loose).is_none());
        assert!(dir.join("README").exists(), "what is not ours stays");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bytes_kept_again_or_found_kept_are_young_again() {
        let dir = scratch("young");
        let blobs = SkillBlobs::new(dir.clone());
        let sha = blobs.put(b"again").unwrap();
        let old = std::time::SystemTime::now() - SKILL_BLOB_GRACE - Duration::from_secs(60);
        let age = |at: std::time::SystemTime| std::fs::OpenOptions::new().write(true).open(dir.join(&sha)).unwrap().set_modified(at).unwrap();
        let none = HashSet::new();
        // Old and named by nothing, but sent again: kept.
        age(old);
        assert_eq!(blobs.put(b"again").unwrap(), sha);
        assert_eq!(blobs.collect(&none, SKILL_BLOB_GRACE), 0, "kept again moments ago");
        // Old, and a member's `kept` names it: kept.
        age(old);
        assert!(blobs.holds(&sha, 5));
        assert_eq!(blobs.collect(&none, SKILL_BLOB_GRACE), 0, "found kept moments ago");
        // Old and nothing touched it: let go.
        age(old);
        assert_eq!(blobs.collect(&none, SKILL_BLOB_GRACE), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_sweep_never_lets_go_of_a_blob_found_kept_while_it_runs() {
        let dir = scratch("race");
        let blobs = SkillBlobs::new(dir.clone());
        let sha = blobs.put(b"raced").unwrap();
        let old = std::time::SystemTime::now() - SKILL_BLOB_GRACE - Duration::from_secs(60);
        let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let sweeper = {
            let (blobs, done) = (blobs.clone(), done.clone());
            std::thread::spawn(move || {
                let none = HashSet::new();
                while !done.load(std::sync::atomic::Ordering::Relaxed) {
                    blobs.collect(&none, SKILL_BLOB_GRACE);
                }
            })
        };
        for _ in 0..500 {
            // Old, as a sweep finds it; then kept again by a command: it is
            // there when the command goes on, whatever the sweep did.
            if let Ok(file) = std::fs::OpenOptions::new().write(true).open(dir.join(&sha)) {
                let _ = file.set_modified(old);
            }
            assert_eq!(blobs.put(b"raced").unwrap(), sha);
            assert!(blobs.holds(&sha, 5), "kept, and young");
        }
        done.store(true, std::sync::atomic::Ordering::Relaxed);
        sweeper.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_half_written_name_taken_already_is_left_alone_and_another_tried() {
        let dir = scratch("taken");
        let blobs = SkillBlobs::new(dir.clone());
        std::fs::create_dir_all(&dir).unwrap();
        let sha = sha256_hex(b"fresh");
        let theirs = dir.join(format!(".{sha}.1-0.partial"));
        std::fs::write(&theirs, b"left by a run before").unwrap();
        let mut names = ["1-0", "1-0", "1-1"].into_iter().map(str::to_owned);
        assert_eq!(blobs.put_with(b"fresh", || names.next().unwrap()).unwrap(), sha);
        assert_eq!(blobs.get(&sha).unwrap(), b"fresh");
        assert_eq!(std::fs::read(&theirs).unwrap(), b"left by a run before", "never written over nor let go");
        // Every name taken: refused, nothing of theirs touched.
        let sha2 = sha256_hex(b"other");
        let theirs2 = dir.join(format!(".{sha2}.2-0.partial"));
        std::fs::write(&theirs2, b"theirs").unwrap();
        assert!(blobs.put_with(b"other", || "2-0".to_owned()).is_err());
        assert_eq!(std::fs::read(&theirs2).unwrap(), b"theirs");
        assert!(blobs.get(&sha2).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_burst_of_sweeps_runs_one_at_a_time_and_once_more() {
        let blobs = SkillBlobs::new(scratch("sweeps"));
        assert!(blobs.sweep_asked(), "none runs: this caller runs it");
        blobs.sweep_starting();
        assert!(!blobs.sweep_asked() && !blobs.sweep_asked(), "asked while it runs: none more starts");
        assert!(blobs.sweep_ended(), "once more, for what was asked while it ran");
        blobs.sweep_starting();
        assert!(!blobs.sweep_ended(), "nothing asked since: done");
        assert!(blobs.sweep_asked(), "idle again: the next caller runs it");
        blobs.sweep_starting();
        assert!(!blobs.sweep_ended());
    }

    #[test]
    fn a_path_and_its_case_or_canonical_twin_are_one_file() {
        for (a, b) in [("Notes.md", "notes.md"), ("\u{130}.md", "i\u{307}.md")] {
            let err = prepare(&[text("SKILL.md", "# x"), text(a, "a"), text(b, "b")]).unwrap_err();
            assert!(err.contains("twice"), "{a:?} {b:?}: {err}");
        }
        let err = prepare(&[text("SKILL.md", "# x"), text("Docs", "a"), text("docs/a.md", "b")]).unwrap_err();
        assert!(err.contains("a file and a folder"), "{err}");
        let err = prepare(&[text("SKILL.md", "# x"), text("docs", "a"), text("docs-old", "c"), text("docs0", "d"), text("docs/a.md", "b")]).unwrap_err();
        assert!(err.contains("a file and a folder"), "{err}");
        assert!(prepare(&[text("SKILL.md", "# x"), text("docs", "a"), text("docs-old", "c"), text("docs0", "d"), text("more/a.md", "b")]).is_ok());
    }

    #[test]
    fn files_are_checked_and_decoded_before_anything_is_kept() {
        let ready = prepare(&[
            text("SKILL.md", "---\ndescription: Says hello.\n---\n# Hello"),
            SkillFileInput { path: "scripts/run.sh".into(), utf8: None, base64: Some("ZWNobyBoaQ==".into()), executable: Some(true) },
        ])
        .unwrap();
        assert_eq!(ready.description.as_deref(), Some("Says hello."));
        assert_eq!(ready.bytes[1], b"echo hi");
        assert_eq!(ready.entries[1], SkillFileEntry { path: "scripts/run.sh".into(), sha256: sha256_hex(b"echo hi"), size: 7, executable: true });
        for (files, why) in [
            (vec![text("../x", "a")], "`..`"),
            (vec![text("/etc/passwd", "a")], "relative"),
            (vec![text("a\0b", "a")], "control"),
            (vec![text(".git/config", "a")], "`.git`"),
            (vec![text("a", "x"), text("A", "y")], "twice"),
            (vec![SkillFileInput { path: "a".into(), utf8: Some("x".into()), base64: Some("eA==".into()), executable: None }], "once"),
            (vec![SkillFileInput { path: "a".into(), ..SkillFileInput::default() }], "once"),
            (vec![SkillFileInput { path: "a".into(), utf8: None, base64: Some("not base64!".into()), executable: None }], "base64"),
            (vec![SkillFileInput { path: "SKILL.md".into(), utf8: None, base64: Some("/w==".into()), executable: None }], "UTF-8"),
            (vec![text("SKILL.md", &"m".repeat(SKILL_MD_MOST as usize + 1))], "KiB"),
            (vec![text("big", &"b".repeat(SKILL_FILE_MOST as usize + 1))], "KiB"),
        ] {
            let err = prepare(&files).unwrap_err();
            assert!(err.contains(why), "{why}: {err}");
        }
        let many: Vec<SkillFileInput> = (0..=SKILL_FILES_MOST).map(|n| text(&format!("f{n}"), "x")).collect();
        assert!(prepare(&many).unwrap_err().contains("at most"));
        let full: Vec<SkillFileInput> = std::iter::once(text("SKILL.md", "# x")).chain((1..SKILL_FILES_MOST).map(|n| text(&format!("d{}/f{n}", n % 7), "x"))).collect();
        assert_eq!(full.len(), SKILL_FILES_MOST);
        assert_eq!(prepare(&full).expect("exactly at the cap: taken").entries.len(), SKILL_FILES_MOST);
        let heavy: Vec<SkillFileInput> = (0..6).map(|n| text(&format!("f{n}"), &"h".repeat(SKILL_FILE_MOST as usize))).collect();
        assert!(prepare(&heavy).unwrap_err().contains("MiB"));
    }
}
