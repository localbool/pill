//! What a snapshot of the hub's folder is kept as, and what it keeps of the
//! hub's keys.
//!
//! - **Private**: `backups/` and each folder in it is its owner's alone
//!   (`0700`; on Windows an owner-only access list what is made inside
//!   inherits), and so is each file copied there or back (`0600`, or `0400`
//!   where it was read-only), through the descriptor it was made with, from
//!   before its first byte is in it.
//! - **No key older than the lock** ([`refresh_key_backups`]): a snapshot
//!   from before the Vault password was set holds every vault item under the
//!   hub's master key alone, and one from before it was changed still opens
//!   with the password before.

use std::fs::{self, File};
use std::io::{self, BufReader};
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// The hub's own keys and secrets.
pub const KEYS_DB: &str = "keys.db";

/// Makes the folder `path` and those missing above it, each its owner's
/// alone, and takes others' access from one there already. A folder that is
/// there and cannot be tightened (a disk that keeps no modes, another
/// user's) is said and used as it is: a swap never stops on it.
pub fn make_dir(path: &Path) -> io::Result<()> {
    let there = fs::symlink_metadata(path).is_ok();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().recursive(true).mode(0o700).create(path)?;
    }
    #[cfg(not(unix))]
    fs::create_dir_all(path)?;
    if there || cfg!(windows) {
        if let Err(err) = tighten_dir(path) {
            eprintln!("pill-watchdog: {} could not be made its owner's alone: {err}", path.display());
        }
    }
    Ok(())
}

/// Makes the folder `path`, its owner's alone, in one that is there: never
/// one there already, nor what a link there names (`AlreadyExists`).
pub fn make_new_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir(path)?;
        if let Err(err) = tighten_dir(path) {
            eprintln!("pill-watchdog: {} could not be made its owner's alone: {err}", path.display());
        }
        Ok(())
    }
}

/// Takes others' access from the folder `path`. A link is left as it is:
/// the folder it names is someone's to share as they mean to, and what is
/// made in it here is private by itself.
fn tighten_dir(path: &Path) -> io::Result<()> {
    if fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Ok(());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let folder = fs::OpenOptions::new().read(true).custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW).open(path)?;
        let mode = folder.metadata()?.permissions().mode() & 0o7777;
        if mode & 0o077 != 0 {
            folder.set_permissions(fs::Permissions::from_mode(mode & 0o700))?;
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        pill_platform::storage::windows::protect_dir(path)
    }
    #[cfg(not(any(unix, windows)))]
    Ok(())
}

/// The mode a copy of a file of `mode` has: its owner's reads and writes.
#[cfg(unix)]
pub(crate) fn owner_only(mode: u32) -> u32 {
    (mode & 0o600) | 0o400
}

/// A new file only its owner may open, for writing. Nothing may be there.
fn new_file(path: &Path) -> io::Result<File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)
    }
    #[cfg(windows)]
    {
        use pill_platform::storage::{OsStorage, PrivateStorage};
        OsStorage.create_file_private(path)
    }
    #[cfg(not(any(unix, windows)))]
    fs::OpenOptions::new().write(true).create_new(true).open(path)
}

/// Copies `src` to the new file `dst`, its owner's alone from the start.
pub(crate) fn copy_file(src: &Path, dst: &Path) -> io::Result<u64> {
    let from = File::open(src)?;
    let mut to = new_file(dst)?;
    let copied = io::copy(&mut BufReader::with_capacity(1 << 20, &from), &mut to)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        to.set_permissions(fs::Permissions::from_mode(owner_only(from.metadata()?.permissions().mode())))?;
    }
    Ok(copied)
}

/// Takes others' access from the file `path`, a copy made another way (a
/// clone, the hub's warm copy).
pub(crate) fn tighten_file(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let file = fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
        let mode = file.metadata()?.permissions().mode() & 0o7777;
        if mode != owner_only(mode) {
            file.set_permissions(fs::Permissions::from_mode(owner_only(mode)))?;
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        pill_platform::storage::windows::protect(path)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = path;
        Ok(())
    }
}

/// Whether a file of the hub's folder, or of a copy of it, holds its keys:
/// `keys.db` with its log and journal, a key's own file, or one of those
/// half written by [`refresh_key_backups`].
fn holds_keys(name: &str) -> bool {
    let name = name.strip_prefix('.').unwrap_or(name);
    let name = name.strip_suffix(NEW).unwrap_or(name);
    name == KEYS_DB || name.strip_prefix(KEYS_DB).is_some_and(|rest| rest.starts_with('-')) || name.ends_with(".key")
}

/// What a file being put in a snapshot is named until it is whole:
/// `.<name>.new`.
const NEW: &str = ".new";

fn names_in(dir: &Path) -> io::Result<Vec<String>> {
    Ok(fs::read_dir(dir)?.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_owned)).collect())
}

/// Nothing there is what was wanted: a folder a prune took meanwhile.
fn gone_is_fine(done: io::Result<()>) -> io::Result<()> {
    match done {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        done => done,
    }
}

/// Leaves no key in `<data>/backups` older than `fresh`, a whole copy of
/// `keys.db` as it is now (one file, no log beside it).
///
/// A snapshot a rollback may put back (`pre-*`) is given `fresh` and the key
/// files the hub has now in place of its own, never left without: a rollback
/// moves the live ones aside and puts back what the snapshot lists, so one
/// with none would start the old hub with no secrets at all. Every other
/// folder there (what a failed run left, a warm copy, one being deleted) is
/// never put back, and only loses them. All else a snapshot holds stays.
///
/// Each folder is done whatever became of the others; the first error is
/// answered, and it is safe to do again.
pub fn refresh_key_backups(data: &Path, fresh: &Path) -> io::Result<()> {
    let _one = crate::PRUNING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let backups = data.join("backups");
    let folders = match fs::read_dir(&backups) {
        Ok(folders) => folders,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    let mut failed = None;
    for folder in folders.flatten() {
        if !folder.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let dir = folder.path();
        if let Err(err) = tighten_dir(&dir) {
            eprintln!("pill-watchdog: {} could not be made its owner's alone: {err}", dir.display());
        }
        let snapshot = folder.file_name().to_str().is_some_and(|name| name.starts_with("pre-"));
        let done = match if snapshot { listed_in(&dir) } else { Ok(None) } {
            Ok(Some(listed)) => refresh_snapshot(data, &dir, listed, fresh),
            Ok(None) => drop_keys(&dir),
            Err(err) => Err(err),
        };
        if let Err(err) = gone_is_fine(done) {
            failed.get_or_insert(io::Error::new(err.kind(), format!("{}: {err}", dir.display())));
        }
    }
    failed.map_or(Ok(()), Err)
}

/// A whole snapshot's `snapshot.json`. None for one cut off before it was
/// whole, which nothing puts back; an error where it is there and could not
/// be read, when the snapshot is one a rollback may still need.
fn listed_in(dir: &Path) -> io::Result<Option<Value>> {
    let bytes = match fs::read(dir.join("snapshot.json")) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    Ok(serde_json::from_slice::<Value>(&bytes).ok().filter(|listed| listed["files"].is_array()))
}

fn drop_keys(dir: &Path) -> io::Result<()> {
    for name in names_in(dir)?.iter().filter(|name| holds_keys(name)) {
        gone_is_fine(crate::remove_any(&dir.join(name)))?;
    }
    Ok(())
}

/// [`refresh_key_backups`] for one snapshot. A stop at any step leaves one a
/// rollback can still use: a file is listed only once it is there, and a log
/// goes, and is unlisted, before the database it is not of takes its place.
fn refresh_snapshot(data: &Path, dir: &Path, mut listed: Value, fresh: &Path) -> io::Result<()> {
    let put = |from: &Path, name: &str| -> io::Result<PathBuf> {
        let new = dir.join(format!(".{name}{NEW}"));
        crate::remove_any(&new)?;
        copy_file(from, &new)?;
        File::open(&new)?.sync_all()?;
        Ok(new)
    };
    let keys: Vec<String> = names_in(data)?.into_iter().filter(|name| name.ends_with(".key") && !name.starts_with('.') && data.join(name).is_file()).collect();
    for name in &keys {
        fs::rename(put(&data.join(name), name)?, dir.join(name))?;
    }
    let new = put(fresh, KEYS_DB)?;
    let at = dir.join(KEYS_DB);
    if fs::symlink_metadata(&at).is_err() {
        // Its log, if it left one, is of no database.
        for name in names_in(dir)?.iter().filter(|name| holds_keys(name) && name.starts_with("keys.db-")) {
            crate::remove_any(&dir.join(name))?;
        }
        fs::rename(&new, &at)?;
    }
    let mut files: Vec<String> = listed["files"].as_array().into_iter().flatten().filter_map(|name| name.as_str()).filter(|name| !holds_keys(name)).map(str::to_owned).collect();
    files.push(KEYS_DB.to_owned());
    files.extend(keys.iter().cloned());
    files.sort();
    listed["files"] = json!(files);
    crate::write_json(&dir.join("snapshot.json"), &listed)?;
    for name in names_in(dir)?.iter().filter(|name| name.starts_with("keys.db-")) {
        crate::remove_any(&dir.join(name))?;
    }
    if fs::symlink_metadata(&new).is_ok() {
        fs::rename(&new, &at)?;
    }
    for name in names_in(dir)?.iter().filter(|name| holds_keys(name) && !files.contains(name)) {
        crate::remove_any(&dir.join(name))?;
    }
    if let Ok(folder) = File::open(dir) {
        let _ = folder.sync_all();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{restore, snapshot, warm_dir};

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-watchdog-private-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read(path: impl AsRef<Path>) -> String {
        fs::read_to_string(path).unwrap()
    }

    /// A folder made anew is its owner's alone, and never one there already
    /// nor what a link there names: each is refused and left as it was.
    #[cfg(unix)]
    #[test]
    fn a_new_folder_is_its_owners_alone_and_never_one_there_already() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("new-dir");
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        make_new_dir(&dir.join("new")).unwrap();
        assert_eq!(mode(&dir.join("new")), 0o700);
        let there = dir.join("there");
        fs::create_dir(&there).unwrap();
        fs::set_permissions(&there, fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink(&there, dir.join("link")).unwrap();
        std::os::unix::fs::symlink(dir.join("nowhere"), dir.join("dangling")).unwrap();
        for name in ["there", "link", "dangling"] {
            assert_eq!(make_new_dir(&dir.join(name)).unwrap_err().kind(), io::ErrorKind::AlreadyExists, "{name}");
        }
        assert_eq!(mode(&there), 0o755, "left as it was");
        assert!(!dir.join("nowhere").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    /// Every file under `dir` that holds `what`.
    fn holding(dir: &Path, what: &str) -> Vec<PathBuf> {
        let mut found = Vec::new();
        for entry in fs::read_dir(dir).unwrap().flatten() {
            if entry.path().is_dir() {
                found.extend(holding(&entry.path(), what));
            } else if String::from_utf8_lossy(&fs::read(entry.path()).unwrap()).contains(what) {
                found.push(entry.path());
            }
        }
        found
    }

    /// The hub's folder with a snapshot, a failed run, a warm copy and one
    /// being deleted, each holding the keys from before.
    fn hub(name: &str) -> (PathBuf, PathBuf) {
        let data = scratch(name);
        fs::write(data.join("record.db"), "the record").unwrap();
        fs::write(data.join("keys.db"), "OLD keys").unwrap();
        fs::write(data.join("keys.db-wal"), "OLD log").unwrap();
        fs::write(data.join("master.key"), "a master key").unwrap();
        fs::write(data.join("local.key"), "OLD local").unwrap();
        let snap = snapshot(&data, "0.2.0").unwrap();
        for other in [data.join("backups/failed-0.1.0-7"), warm_dir(&data, "0.3.0"), data.join("backups/.trash-pre-0.0.9-5")] {
            fs::create_dir_all(&other).unwrap();
            fs::write(other.join("keys.db"), "OLD keys").unwrap();
            fs::write(other.join("keys.db-journal"), "OLD journal").unwrap();
            fs::write(other.join("master.key"), "OLD master").unwrap();
            fs::write(other.join("record.db"), "its record").unwrap();
        }
        fs::remove_file(data.join("keys.db-wal")).unwrap();
        fs::write(data.join("keys.db"), "NEW keys").unwrap();
        fs::write(data.join("local.key"), "NEW local").unwrap();
        fs::write(data.join("fresh"), "NEW keys").unwrap();
        (data, snap)
    }

    #[test]
    fn no_backup_keeps_the_keys_from_before_and_a_rollback_still_has_some() {
        let (data, snap) = hub("refresh");
        assert!(!holding(&data.join("backups"), "OLD").is_empty(), "the premise");
        refresh_key_backups(&data, &data.join("fresh")).unwrap();
        assert_eq!(holding(&data.join("backups"), "OLD"), Vec::<PathBuf>::new());
        // What is no key stays, everywhere.
        for other in ["pre-0.2.0", "failed-0.1.0-7", ".pre-0.3.0.warm", ".trash-pre-0.0.9-5"] {
            assert!(data.join("backups").join(other).join("record.db").exists(), "{other}");
        }
        assert_eq!((read(snap.join("keys.db")), read(snap.join("master.key")), read(snap.join("local.key"))), ("NEW keys".into(), "a master key".into(), "NEW local".into()));
        let listed: Value = serde_json::from_slice(&fs::read(snap.join("snapshot.json")).unwrap()).unwrap();
        assert_eq!(listed["files"], json!(["keys.db", "local.key", "master.key", "record.db"]));
        assert!(listed["at"].is_i64(), "the rest of it stands");
        // Done again, it is the same.
        refresh_key_backups(&data, &data.join("fresh")).unwrap();
        assert_eq!(names_in(&snap).unwrap().len(), 5);

        fs::write(data.join("record.db"), "migrated").unwrap();
        restore(&data, &snap, "0.2.0").unwrap();
        assert_eq!((read(data.join("record.db")), read(data.join("keys.db")), read(data.join("master.key"))), ("the record".into(), "NEW keys".into(), "a master key".into()));
        let _ = fs::remove_dir_all(data);
    }

    /// Cut off at any file it writes, it leaves a snapshot that can be put
    /// back, and is finished the next time.
    #[test]
    fn one_cut_short_is_still_put_back_and_done_the_next_time() {
        let (data, snap) = hub("cut");
        fs::write(snap.join(".keys.db.new"), "OLD half").unwrap();
        // The log is gone and unlisted, the database not yet replaced.
        let mut listed = listed_in(&snap).unwrap().unwrap();
        listed["files"] = json!(["keys.db", "local.key", "master.key", "record.db"]);
        crate::write_json(&snap.join("snapshot.json"), &listed).unwrap();
        fs::remove_file(snap.join("keys.db-wal")).unwrap();
        refresh_key_backups(&data, &data.join("fresh")).unwrap();
        assert_eq!(holding(&data.join("backups"), "OLD"), Vec::<PathBuf>::new());
        // A key the hub keeps elsewhere now is not left in the snapshot, nor
        // is one listed that is not there.
        fs::remove_file(data.join("master.key")).unwrap();
        fs::remove_file(snap.join("keys.db")).unwrap();
        refresh_key_backups(&data, &data.join("fresh")).unwrap();
        assert!(!snap.join("master.key").exists());
        restore(&data, &snap, "0.2.0").unwrap();
        assert_eq!(read(data.join("keys.db")), "NEW keys");
        // One never whole only loses its keys; no backups at all is fine.
        let part = data.join("backups/pre-0.4.0");
        fs::create_dir_all(&part).unwrap();
        fs::write(part.join("keys.db"), "OLD keys").unwrap();
        refresh_key_backups(&data, &data.join("fresh")).unwrap();
        assert!(part.exists() && !part.join("keys.db").exists());
        fs::remove_dir_all(data.join("backups")).unwrap();
        refresh_key_backups(&data, &data.join("fresh")).unwrap();
        let _ = fs::remove_dir_all(data);
    }

    #[test]
    fn what_holds_keys_is_told_by_name() {
        for name in ["keys.db", "keys.db-wal", "keys.db-shm", "keys.db-journal", "master.key", "local.key", ".keys.db.new", ".master.key.new"] {
            assert!(holds_keys(name), "{name}");
        }
        for name in ["record.db", "record.db-wal", "snapshot.json", "keys.dbx", "monkeys.db", "master.key.lock", "warm.json"] {
            assert!(!holds_keys(name), "{name}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_snapshot_and_what_it_puts_back_are_the_owners_alone() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        let set = |path: &Path, mode| fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
        let data = scratch("modes");
        for (name, was) in [("record.db", 0o644), ("keys.db", 0o666), ("master.key", 0o400)] {
            fs::write(data.join(name), name).unwrap();
            set(&data.join(name), was);
        }
        // One an older watchdog made, open to all.
        fs::create_dir(data.join("backups")).unwrap();
        set(&data.join("backups"), 0o755);
        for reflink in [true, false] {
            let snap = crate::snapshot_with(&data, "0.2.0", None, reflink).unwrap().dir;
            assert_eq!((mode(&data.join("backups")), mode(&snap)), (0o700, 0o700));
            assert_eq!((mode(&snap.join("record.db")), mode(&snap.join("keys.db")), mode(&snap.join("master.key"))), (0o600, 0o600, 0o400));
        }
        let kept = restore(&data, &data.join("backups/pre-0.2.0"), "0.2.0").unwrap();
        assert_eq!((mode(&kept), mode(&data.join("record.db")), mode(&data.join("master.key"))), (0o700, 0o600, 0o400));
        let _ = fs::remove_dir_all(data);
    }
}
