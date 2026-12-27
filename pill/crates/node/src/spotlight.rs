//! A Mac's Spotlight exclusions, brought to what its member set
//! ([`pill_proto::spotlight`]): Pill's own folder, the workspace's projects'
//! folders, coding agents' and where code is commonly kept are put on
//! macOS's own Search Privacy list, and taken off it again.
//!
//! What holds, whatever goes wrong:
//!
//! - Off until the member turns it on, and only this list is ever changed:
//!   never a volume's indexing.
//! - Pill takes off the list only what it put there. What it is about to
//!   add is noted first ([`Ledger`]), so a stop between the two never leaves
//!   a folder excluded that no one will give back; what was on the list
//!   before is noted nowhere, and so never touched.
//! - The list is read again after every change. An entry of someone else's
//!   that went with it stops the look there and is said.
//! - A node leaves nothing excluded that no one could give back: all of it
//!   goes back as the hub says the node is no longer its own
//!   ([`Live::closed`]), and before the node's folder is removed
//!   ([`undo`]).
//! - A folder that is a link, holds a person's own files or everything, or
//!   is a volume is never excluded, whoever names it ([`Machine::find`]).
//!
//! One look at a time ([`run`]'s own task makes them all). Nothing is done
//! until a hub that speaks of this has welcomed the node: one from before it
//! sends settings that say nothing of Spotlight, which is not "off".

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use pill_proto::spotlight::{
    HOME_PROTECTED, NOT_SUPPORTED, NodeSpotlightEntry, NodeSpotlightReport, NodeSpotlightSettings, ROOTS_PROTECTED, SKIPPED_LINK, SKIPPED_MISSING, SKIPPED_PROTECTED, SpotlightCategory, SpotlightEntryState, path_ok, too_broad, under_home,
};
use serde::{Deserialize, Serialize};

use crate::node::Node;

#[cfg(target_os = "macos")]
mod macos;

/// How often a Mac looks again by itself while it has anything excluded, or
/// is to have.
pub const EVERY: Duration = Duration::from_secs(15 * 60);

/// The folders Pill excluded, in the node's folder.
pub const LEDGER_FILE: &str = "spotlight-managed.json";

/// Coding agents' own folders, under a home.
const AI_FOLDERS: [&str; 12] = [
    ".claude",
    ".codex",
    ".gemini",
    ".copilot",
    ".local/share/opencode",
    ".pi",
    ".paseo",
    ".cursor",
    ".windsurf",
    ".aider",
    "Library/Application Support/Claude",
    "Library/Application Support/Codex",
];
/// Folders whose name alone says they hold code.
const CODE_FOLDERS: [&str; 6] = ["Code", "Developer", "Repos", "src", "dev", "git"];
/// Folders that may as well hold a person's papers: taken only with a
/// [`CODE_MARKS`] in them.
const MAYBE_CODE_FOLDERS: [&str; 2] = ["Projects", "workspace"];
const CODE_MARKS: [&str; 7] = [".git", "package.json", "Cargo.toml", "go.mod", "pyproject.toml", "Package.swift", "Makefile"];
/// The most names read in a [`MAYBE_CODE_FOLDERS`] one before it is taken
/// to hold none.
const MARKS_LOOKED_AT: usize = 4000;

// --- macOS's list ---------------------------------------------------------

/// The folders a system keeps out of its search.
pub trait ExclusionStore: Send + Sync {
    /// Whether this system has such a list that Pill can change.
    fn available(&self) -> bool;
    /// Every folder on it, whoever put it there.
    fn list(&self) -> Result<Vec<String>, String>;
    /// Puts one folder on it, or takes one off.
    /// Refused in plain words, as the member reads them; what the system
    /// said besides is logged ([`refused_with`]).
    fn set(&self, path: &str, excluded: bool) -> Result<(), String>;
}

/// macOS refused a change: its own number for why, which no one is shown.
#[cfg(any(target_os = "macos", test))]
fn refused_with(status: i32) -> String {
    tracing::warn!(status, "macOS refused a change to its list of excluded folders");
    REFUSED.into()
}

/// Why a folder is not as asked, as the member reads it.
#[cfg(any(target_os = "macos", test))]
const REFUSED: &str = "macOS refused the change";
const NOT_KEPT: &str = "macOS did not keep the change";
const NO_PERMISSION: &str = "No permission to read it";
const NOT_READ: &str = "It could not be read";

/// Why a folder could not be looked at, in those words.
fn unreadable(err: &std::io::Error) -> Found {
    tracing::info!(error = %err, "a folder named for Spotlight could not be looked at");
    Found::Unreadable(if err.kind() == std::io::ErrorKind::PermissionDenied { NO_PERMISSION } else { NOT_READ })
}

/// A system without one: any but macOS, and a macOS without the calls.
pub struct UnsupportedStore;

impl ExclusionStore for UnsupportedStore {
    fn available(&self) -> bool {
        false
    }
    fn list(&self) -> Result<Vec<String>, String> {
        Err("this system has no Spotlight".into())
    }
    fn set(&self, _: &str, _: bool) -> Result<(), String> {
        Err("this system has no Spotlight".into())
    }
}

/// This machine's.
fn system_store() -> Arc<dyn ExclusionStore> {
    #[cfg(target_os = "macos")]
    if let Some(store) = macos::CoreServices::load() {
        return Arc::new(store);
    }
    Arc::new(UnsupportedStore)
}

/// A folder as the list names it, in the form paths are compared in: no
/// slash at its end, the startup disk's data volume by its usual name.
fn plain(listed: &str) -> &str {
    let listed = match listed.trim_end_matches('/') {
        "" => "/",
        listed => listed,
    };
    match listed.strip_prefix("/System/Volumes/Data") {
        Some("") => "/",
        Some(rest) if rest.starts_with('/') => rest,
        _ => listed,
    }
}

/// Whether `path` is somewhere inside `folder`.
fn inside(path: &str, folder: &str) -> bool {
    folder == "/" && path != "/" || path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/'))
}

// --- the folders Pill excluded --------------------------------------------

/// What Pill put on the list, kept in the node's folder ([`LEDGER_FILE`]):
/// each folder's real path, and what it was excluded as.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Ledger {
    #[serde(default)]
    version: u32,
    /// Always written, so one without it is not whole.
    folders: BTreeMap<String, SpotlightCategory>,
    /// Those of them macOS was asked to exclude and has not been seen to:
    /// marked with the first note, let go of once the list shows them.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    late: BTreeSet<String>,
}

impl Ledger {
    /// None kept yet reads as empty. One that cannot be read is an error,
    /// never empty: taken for empty, all Pill excluded would be someone
    /// else's from then on.
    fn read(data: &Path) -> Result<Ledger, String> {
        let failed = |why: String| {
            tracing::warn!(why, file = LEDGER_FILE, "the folders Pill excluded could not be read");
            "The list of folders Pill excluded could not be read. Nothing was changed.".to_owned()
        };
        match std::fs::read(data.join(LEDGER_FILE)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|err| failed(err.to_string())),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Ledger::default()),
            Err(err) => Err(failed(err.to_string())),
        }
    }

    /// Written whole beside the old one, then put in its place.
    fn write(&self, data: &Path) -> Result<(), String> {
        use pill_platform::storage::{OsStorage, PrivateStorage};
        let write = || -> std::io::Result<()> {
            let beside = data.join(format!(".{LEDGER_FILE}.{}", uuid::Uuid::new_v4()));
            let done = (|| {
                let mut file = OsStorage.create_file_private(&beside)?;
                std::io::Write::write_all(&mut file, &serde_json::to_vec_pretty(&Ledger { version: 1, ..self.clone() })?)?;
                file.sync_all()?;
                drop(file);
                OsStorage.replace_atomic(&beside, &data.join(LEDGER_FILE))
            })();
            if done.is_err() {
                let _ = std::fs::remove_file(&beside);
            }
            done
        };
        write().map_err(|err| {
            tracing::warn!(error = %err, file = LEDGER_FILE, "the folders Pill excluded could not be saved");
            "The list of folders Pill excluded could not be saved.".to_owned()
        })
    }
}

// --- the machine's folders ------------------------------------------------

/// A folder by what it is, however its path is written.
type FileId = (u64, u64);

#[cfg(unix)]
fn id_of(meta: &std::fs::Metadata) -> Option<FileId> {
    use std::os::unix::fs::MetadataExt;
    Some((meta.dev(), meta.ino()))
}
#[cfg(not(unix))]
fn id_of(_: &std::fs::Metadata) -> Option<FileId> {
    None
}

/// Whether a volume is mounted at `path`.
fn mount_root(path: &Path) -> bool {
    let device = |path: &Path| std::fs::symlink_metadata(path).ok().and_then(|meta| id_of(&meta)).map(|(device, _)| device);
    match (device(path), path.parent().and_then(device)) {
        (Some(own), Some(parent)) => own != parent,
        _ => false,
    }
}

/// Where a Mac's folders are looked for.
#[derive(Clone, Debug)]
pub struct Machine {
    /// The user's home.
    pub home: PathBuf,
    /// The node's folder: Pill's own on this machine (its threads' folders,
    /// worktrees, harness homes and engine are in it).
    pub data: PathBuf,
    /// Where volumes are mounted: `/Volumes`.
    pub volumes: PathBuf,
    /// How long a change is given to show on the list, between looks.
    pub settle: Duration,
}

/// A folder there that may be excluded.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Folder {
    /// Its path with no link in it: what goes on the list.
    real: String,
    id: Option<FileId>,
}

/// What a path came to.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Found {
    Folder(Folder),
    /// Not there, or no folder.
    Missing,
    /// A symbolic link itself: what it leads to was never named.
    Link,
    /// Never excluded.
    Protected,
    /// Why, in plain words.
    Unreadable(&'static str),
}

impl Machine {
    /// This one, its node's folder at `data`.
    fn at(data: PathBuf) -> Machine {
        Machine { home: crate::harness_tools::real_home(), data, volumes: PathBuf::from("/Volumes"), settle: Duration::from_millis(100) }
    }

    /// The home with no link in it, as the list's paths are.
    fn real_home(&self) -> PathBuf {
        std::fs::canonicalize(&self.home).unwrap_or_else(|_| self.home.clone())
    }

    /// A path in full as the member is told it: `~/...` under the home.
    fn told(&self, path: &str) -> String {
        let told = under_home(path, self.home.to_str());
        under_home(&told, self.real_home().to_str())
    }

    /// The path a `~/...` (or full) one names here.
    fn full(&self, path: &str) -> PathBuf {
        match path.strip_prefix('~') {
            Some(rest) => self.home.join(rest.trim_start_matches('/')),
            None => PathBuf::from(path),
        }
    }

    /// The folders that are never excluded, by what they are: one named in
    /// another case, or by another path, is the same folder.
    fn protected_ids(&self) -> Vec<FileId> {
        HOME_PROTECTED.iter().map(|name| self.home.join(titled(name))).chain(ROOTS_PROTECTED.iter().map(|path| PathBuf::from(titled(path)))).chain([self.home.clone(), PathBuf::from("/")]).filter_map(|path| std::fs::metadata(path).ok().as_ref().and_then(id_of)).collect()
    }

    /// What `path` is here, as it may be excluded.
    fn find(&self, path: &Path, protected: &[FileId]) -> Found {
        if path.to_str().is_some_and(|path| too_broad(&self.told(path))) {
            return Found::Protected;
        }
        let meta = match std::fs::symlink_metadata(path) {
            Ok(meta) => meta,
            Err(err) if matches!(err.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => return Found::Missing,
            Err(err) => return unreadable(&err),
        };
        if meta.file_type().is_symlink() {
            return Found::Link;
        }
        if !meta.is_dir() {
            return Found::Missing;
        }
        // The links on the way to it are followed: only the folder itself
        // must be none.
        let real = match std::fs::canonicalize(path) {
            Ok(real) => real,
            Err(err) => return unreadable(&err),
        };
        let Some(text) = real.to_str() else { return Found::Unreadable(NOT_READ) };
        let id = id_of(&meta);
        if too_broad(&self.told(text)) || self.real_home().starts_with(&real) || id.is_some_and(|id| protected.contains(&id)) || mount_root(&real) {
            return Found::Protected;
        }
        Found::Folder(Folder { real: plain(text).to_owned(), id })
    }

    /// Whether `path`, not there now, is on a volume that is not mounted:
    /// its own exclusions are on it, and off the list until it is back.
    fn volume_away(&self, path: &str) -> bool {
        let Ok(under) = Path::new(path).strip_prefix(&self.volumes) else { return false };
        under.components().next().is_some_and(|name| !mount_root(&self.volumes.join(name)))
    }

    /// The folders to exclude, those of the first category first. The last
    /// field: said even when it is not there.
    fn candidates(&self, want: &Want) -> Vec<(SpotlightCategory, String, PathBuf, bool)> {
        use SpotlightCategory::{Ai, Code, Custom, Pill, Project};
        let mut out = Vec::new();
        if let Some(data) = std::fs::canonicalize(&self.data).unwrap_or_else(|_| self.data.clone()).to_str() {
            out.push((Pill, self.told(data), PathBuf::from(data), false));
        }
        // One the settings name in a form no path has is one from a hub
        // that checks less: passed over.
        let named = |category, paths: &[String]| -> Vec<_> { paths.iter().filter_map(|path| path_ok(path).ok()).map(|path| (category, self.told(&path), self.full(&path), true)).collect() };
        out.extend(named(Project, &want.projects));
        let under = |category, name: &str| (category, format!("~/{name}"), self.home.join(name), false);
        out.extend(AI_FOLDERS.iter().map(|name| under(Ai, name)));
        out.extend(CODE_FOLDERS.iter().map(|name| under(Code, name)));
        out.extend(MAYBE_CODE_FOLDERS.iter().filter(|name| holds_code(&self.home.join(name))).map(|name| under(Code, name)));
        out.extend(named(Custom, &want.settings.extra_paths));
        out
    }
}

/// A protected folder's name as macOS writes it, from the lower case
/// [`too_broad`] goes by.
fn titled(path: &str) -> String {
    let title = |part: &str| part.split(' ').map(|word| word.get(..1).map(|first| first.to_uppercase() + &word[1..]).unwrap_or_default()).collect::<Vec<_>>().join(" ");
    match path {
        "/private" | "/private/etc" | "/private/tmp" | "/private/var" | "/tmp" | "/var" => path.to_owned(),
        _ => path.split('/').map(title).collect::<Vec<_>>().join("/"),
    }
}

/// Whether a folder holds code: one of [`CODE_MARKS`] in it, or in a folder
/// of its own. No link is followed.
fn holds_code(folder: &Path) -> bool {
    let is_dir = |path: &Path| std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir());
    let marked = |folder: &Path| CODE_MARKS.iter().any(|mark| std::fs::symlink_metadata(folder.join(mark)).is_ok());
    if !is_dir(folder) {
        return false;
    }
    marked(folder) || std::fs::read_dir(folder).is_ok_and(|entries| entries.take(MARKS_LOOKED_AT).flatten().any(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()) && marked(&entry.path())))
}

// --- one look -------------------------------------------------------------

/// What the member set, and the folders the workspace's projects have here.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Want {
    pub settings: NodeSpotlightSettings,
    pub projects: Vec<String>,
}

/// The list as it is changed.
struct Hand<'a> {
    store: &'a dyn ExclusionStore,
    machine: &'a Machine,
    ledger: Ledger,
    /// As last read.
    list: Vec<String>,
}

/// Why a look stopped where it was: nothing more is changed in it.
struct Stopped(String);

/// How often the list is read for a change to show on it, a
/// [`Machine::settle`] apart: half a second in all.
const SHOWS_WITHIN: u32 = 6;

/// What came of one change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Change {
    Shows,
    /// macOS took it, and the list does not show it yet.
    Late,
}

/// A folder that did not go back: its real path, what it was excluded as,
/// and why.
type Left = (String, SpotlightCategory, String);

impl Hand<'_> {
    /// The list's own name for the folder at `real` (`id`: what it is), if
    /// it is on it. By its path; by what it is only where the two could be
    /// one folder's: another case, or letters written another way.
    fn listed(&self, real: &str, id: Option<FileId>) -> Option<&String> {
        self.list.iter().find(|listed| plain(listed) == real).or_else(|| {
            let id = id?;
            self.list.iter().find(|listed| {
                let listed = plain(listed);
                let alike = listed.eq_ignore_ascii_case(real) || ((!listed.is_ascii() || !real.is_ascii()) && listed.split('/').count() == real.split('/').count());
                alike && std::fs::symlink_metadata(listed).ok().as_ref().and_then(id_of) == Some(id)
            })
        })
    }

    /// Pill's own note of a folder, by its path or the list's name for it.
    fn noted(&self, real: &str, listed: Option<&str>) -> Option<String> {
        [Some(real), listed.map(plain)].into_iter().flatten().find(|path| self.ledger.folders.contains_key(*path)).map(str::to_owned)
    }

    fn save(&self) -> Result<(), Stopped> {
        self.ledger.write(&self.machine.data).map_err(Stopped)
    }

    /// Changes one folder on the list and reads it again. What came of it,
    /// or why macOS refused it; stopped if an entry of anyone else's went.
    fn change(&mut self, on_list: &str, real: &str, id: Option<FileId>, excluded: bool) -> Result<Result<Change, String>, Stopped> {
        let before = std::mem::take(&mut self.list);
        let said = self.store.set(on_list, excluded);
        for look in 1..=SHOWS_WITHIN {
            self.list = match self.store.list() {
                Ok(list) => list,
                // What was last read, and this change if it was taken: as
                // near as is known to what is excluded.
                Err(why) => {
                    self.list = before;
                    if said.is_ok() {
                        self.list.retain(|had| plain(had) != plain(on_list));
                        self.list.extend(excluded.then(|| on_list.to_owned()));
                    }
                    return Err(Stopped(why));
                }
            };
            let gone = before.iter().any(|had| plain(had) != plain(on_list) && !self.list.iter().any(|now| plain(now) == plain(had)));
            if gone {
                return Err(Stopped("Another folder left Spotlight's list as Pill changed it, so Pill stopped. Check again.".into()));
            }
            if self.listed(real, id).is_some() == excluded {
                return Ok(Ok(Change::Shows));
            }
            if said.is_err() {
                break;
            }
            if look < SHOWS_WITHIN {
                std::thread::sleep(self.machine.settle);
            }
        }
        Ok(said.map(|()| Change::Late))
    }

    /// Excludes a folder that is not on the list, noted first, and as not
    /// seen there yet. One macOS took that does not show stays so, as does
    /// one whose list could not be read after: it may show later, and would
    /// be taken for the member's own from then on.
    fn add(&mut self, folder: &Folder, category: SpotlightCategory) -> Result<Result<Change, String>, Stopped> {
        self.ledger.folders.insert(folder.real.clone(), category);
        // Asked for before and never seen: that one may show yet, whatever
        // comes of this.
        let asked_before = !self.ledger.late.insert(folder.real.clone());
        self.save()?;
        let done = self.change(&folder.real.clone(), &folder.real, folder.id, true)?;
        match done {
            Ok(Change::Shows) => {
                self.ledger.late.remove(&folder.real);
                self.save()?;
            }
            Err(_) if !asked_before => {
                self.ledger.folders.remove(&folder.real);
                self.ledger.late.remove(&folder.real);
                self.save()?;
            }
            Ok(Change::Late) | Err(_) => {}
        }
        Ok(done)
    }

    /// Those that did not show as they were excluded and are on the list
    /// now: Pill's as any other is.
    fn shown_since(&mut self) -> Result<(), Stopped> {
        let shown: Vec<String> = self.ledger.late.iter().filter(|path| self.listed(path, None).is_some()).cloned().collect();
        if shown.is_empty() {
            return Ok(());
        }
        self.ledger.late.retain(|path| !shown.contains(path));
        self.save()
    }

    /// Gives back each folder Pill excluded that is not among `keep`: gives
    /// those that would not go, and why.
    fn give_back(&mut self, keep: &[String]) -> Result<Vec<Left>, Stopped> {
        let mut left = Vec::new();
        for (path, category) in self.ledger.folders.clone() {
            if keep.contains(&path) {
                continue;
            }
            let id = std::fs::symlink_metadata(&path).ok().as_ref().and_then(id_of);
            let why = match self.listed(&path, id).cloned() {
                // On its volume's own list, which is not here to change.
                None if id.is_none() && self.machine.volume_away(&path) => continue,
                // It may be about to show: taken back as it was asked for,
                // or it would be no one's once it does.
                None if self.ledger.late.contains(&path) => self.store.set(&path, false).err(),
                None => None,
                Some(listed) => match self.change(&listed, &path, id, false)? {
                    Ok(Change::Shows) => None,
                    Ok(Change::Late) => Some(NOT_KEPT.to_owned()),
                    Err(why) => Some(why),
                },
            };
            if let Some(why) = why {
                // Still noted. Not there: it hides nothing, so it is tried
                // again and not said.
                if std::fs::symlink_metadata(&path).is_ok() {
                    left.push((path, category, why));
                }
                continue;
            }
            self.ledger.folders.remove(&path);
            self.ledger.late.remove(&path);
            self.save()?;
        }
        Ok(left)
    }

    /// Every folder of the member's, brought to what they set.
    fn bring(&mut self, want: &Want) -> Result<Vec<NodeSpotlightEntry>, Stopped> {
        let mut entries: Vec<(Option<String>, NodeSpotlightEntry)> = Vec::new();
        let entry = |path: &str, category, state, reason: Option<&str>| NodeSpotlightEntry { path: path.to_owned(), category, state, reason: reason.map(str::to_owned) };
        self.shown_since()?;
        if !want.settings.enabled {
            let left = self.give_back(&[])?;
            return Ok(left.into_iter().map(|(path, category, why)| entry(&self.machine.told(&path), category, SpotlightEntryState::StillExcluded, Some(&why))).collect());
        }

        // Each folder once, as the first category it is of.
        let protected = self.machine.protected_ids();
        let mut folders: Vec<(SpotlightCategory, String, Folder)> = Vec::new();
        // Pill's own that could not be looked at now: left as they are.
        let mut unseen: Vec<(SpotlightCategory, String, String)> = Vec::new();
        for (category, told, path, said_missing) in self.machine.candidates(want) {
            let skipped = match self.machine.find(&path, &protected) {
                Found::Folder(folder) => {
                    match folders.iter().find(|(_, _, had)| had.real == folder.real || (had.id.is_some() && had.id == folder.id)) {
                        None => folders.push((category, told, folder)),
                        // Added by another path than the one it is found
                        // under: in sight by its own, to be taken away.
                        Some((_, had, _)) if category == SpotlightCategory::Custom && *had != told => {
                            let had = had.clone();
                            entries.push((None, entry(&told, category, SpotlightEntryState::Covered, Some(&had))));
                        }
                        Some(_) => {}
                    }
                    continue;
                }
                Found::Unreadable(why) => {
                    if let Some(noted) = self.ledger.folders.keys().find(|noted| self.machine.told(noted) == told).cloned() {
                        if !unseen.iter().any(|(_, _, had)| *had == noted) {
                            unseen.push((category, told, noted));
                        }
                        continue;
                    }
                    if !said_missing {
                        continue;
                    }
                    entry(&told, category, SpotlightEntryState::Error, Some(why))
                }
                Found::Missing if !said_missing => continue,
                Found::Missing => entry(&told, category, SpotlightEntryState::Skipped, Some(SKIPPED_MISSING)),
                Found::Link => entry(&told, category, SpotlightEntryState::Skipped, Some(SKIPPED_LINK)),
                Found::Protected => entry(&told, category, SpotlightEntryState::Skipped, Some(SKIPPED_PROTECTED)),
            };
            if !entries.iter().any(|(_, had)| had.path == skipped.path) {
                entries.push((None, skipped));
            }
        }
        let kept: Vec<(String, Option<Folder>)> = want
            .settings
            .keep_indexed_paths
            .iter()
            .filter_map(|path| path_ok(path).ok())
            .map(|path| {
                let folder = match self.machine.find(&self.machine.full(&path), &protected) {
                    Found::Folder(folder) => Some(folder),
                    _ => None,
                };
                (self.machine.told(&path), folder)
            })
            .collect();
        let is_kept = |category: SpotlightCategory, told: &str, folder: &Folder| {
            category != SpotlightCategory::Custom && kept.iter().any(|(path, at)| path == told || at.as_ref().is_some_and(|at| at.real == folder.real || (at.id.is_some() && at.id == folder.id)))
        };

        // The outermost first: what is inside an excluded folder needs no
        // entry of its own, and one whose outer folder macOS refused does.
        folders.sort_by_key(|(_, _, folder)| (folder.real.matches('/').count(), folder.real.clone()));
        // What is excluded already and is not Pill's to give back.
        let mut covers: Vec<String> = self.list.iter().map(|listed| plain(listed).to_owned()).filter(|listed| !self.ledger.folders.contains_key(listed)).collect();
        let mut managed: Vec<String> = Vec::new();
        let (kept_folders, wanted): (Vec<_>, Vec<_>) = folders.into_iter().partition(|(category, told, folder)| is_kept(*category, told, folder));
        unseen.retain(|(category, told, _)| *category == SpotlightCategory::Custom || !kept.iter().any(|(path, _)| path == told));
        let on_list = |list: &[String], real: &str| list.iter().any(|listed| plain(listed) == real);
        covers.extend(unseen.iter().filter(|(_, _, real)| on_list(&self.list, real)).map(|(_, _, real)| real.clone()));
        for (category, told, folder) in wanted {
            if let Some(by) = covers.iter().find(|by| inside(&folder.real, by)) {
                // The member's own stays in sight, to be taken away again.
                if category == SpotlightCategory::Custom {
                    entries.push((None, entry(&told, category, SpotlightEntryState::Covered, Some(&self.machine.told(by)))));
                }
                continue;
            }
            let listed = self.listed(&folder.real, folder.id).cloned();
            let noted = self.noted(&folder.real, listed.as_deref());
            let (state, why) = match (listed.is_some(), noted) {
                (true, Some(noted)) => {
                    managed.push(noted);
                    (SpotlightEntryState::ExcludedByPill, None)
                }
                (true, None) => (SpotlightEntryState::AlreadyExcluded, None),
                // Not on it, or taken off it by hand since: put there.
                (false, _) => match self.add(&folder, category)? {
                    Ok(Change::Shows) => {
                        managed.push(folder.real.clone());
                        (SpotlightEntryState::ExcludedByPill, None)
                    }
                    // Not said to be excluded, nor let go of below.
                    Ok(Change::Late) => {
                        managed.push(folder.real.clone());
                        (SpotlightEntryState::Error, Some(NOT_KEPT.to_owned()))
                    }
                    Err(why) => {
                        // Noted still, where an earlier one may show yet.
                        if self.ledger.folders.contains_key(&folder.real) {
                            managed.push(folder.real.clone());
                        }
                        (SpotlightEntryState::Error, Some(why))
                    }
                },
            };
            if state != SpotlightEntryState::Error {
                covers.push(folder.real.clone());
            }
            entries.push((Some(folder.real), entry(&told, category, state, why.as_deref())));
        }
        for (category, told, real) in unseen {
            if let Some(by) = covers.iter().find(|by| inside(&real, by)) {
                if category == SpotlightCategory::Custom {
                    entries.push((None, entry(&told, category, SpotlightEntryState::Covered, Some(&self.machine.told(by)))));
                }
                continue;
            }
            let state = if on_list(&self.list, &real) { SpotlightEntryState::ExcludedByPill } else { SpotlightEntryState::Error };
            let why = (state == SpotlightEntryState::Error).then_some(NOT_READ);
            entries.push((Some(real.clone()), entry(&told, category, state, why)));
            managed.push(real);
        }
        for (category, told, folder) in kept_folders {
            // Out of Spotlight with the folder around it, whatever was set.
            if covers.iter().any(|by| inside(&folder.real, by)) {
                continue;
            }
            let listed = self.listed(&folder.real, folder.id).cloned();
            let others = listed.is_some() && self.noted(&folder.real, listed.as_deref()).is_none();
            let state = if others { SpotlightEntryState::AlreadyExcluded } else { SpotlightEntryState::KeptIndexed };
            entries.push((Some(folder.real), entry(&told, category, state, None)));
        }

        // Only now what is no longer wanted: a folder is never back in
        // Spotlight for the moment before the one around it is out.
        for (path, category, why) in self.give_back(&managed)? {
            match entries.iter_mut().find(|(real, _)| real.as_deref() == Some(path.as_str())) {
                Some((_, had)) => (had.state, had.reason) = (SpotlightEntryState::StillExcluded, Some(why)),
                None => entries.push((None, entry(&self.machine.told(&path), category, SpotlightEntryState::StillExcluded, Some(&why)))),
            }
        }
        Ok(entries.into_iter().map(|(_, entry)| entry).collect())
    }

    /// The folders Pill has excluded now.
    fn managed(&self) -> usize {
        self.ledger.folders.keys().filter(|path| self.list.iter().any(|listed| plain(listed) == path.as_str())).filter(|path| std::fs::symlink_metadata(path).is_ok()).count()
    }
}

fn counted(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// When a look made at `now_ms` is said to be: later than the last one said,
/// whatever the clock did since.
fn later(had: Option<&NodeSpotlightReport>, now_ms: u64) -> Option<u64> {
    Some(had.and_then(|had| had.checked_at).map_or(now_ms, |last| now_ms.max(last.saturating_add(1))))
}

/// Brings the list to `want` and says how it stands. `had`: what was last
/// said, whose folders stay where a look could not finish.
pub fn look(store: &dyn ExclusionStore, machine: &Machine, want: &Want, had: Option<&NodeSpotlightReport>, now_ms: u64) -> NodeSpotlightReport {
    let mut report = NodeSpotlightReport {
        available: store.available(),
        enabled: want.settings.enabled,
        settings_rev: want.settings.rev,
        home: machine.home.to_str().filter(|home| home.starts_with('/')).map(str::to_owned),
        checked_at: later(had, now_ms),
        ..Default::default()
    };
    let ledger = Ledger::read(&machine.data);
    if !report.available {
        report.unavailable_reason = Some(NOT_SUPPORTED.into());
        report.enabled = false;
        report.managed_count = counted(ledger.map(|ledger| ledger.folders.len()).unwrap_or(0));
        return report;
    }
    // Off, and nothing of Pill's there: macOS is asked nothing, so a Mac
    // that never had this on never says it failed.
    let idle = !want.settings.enabled && ledger.as_ref().is_ok_and(|ledger| ledger.folders.is_empty());
    let (entries, managed) = match (ledger, if idle { Ok(Vec::new()) } else { store.list() }) {
        (Ok(ledger), Ok(list)) => {
            let mut hand = Hand { store, machine, ledger, list };
            let entries = hand.bring(want).map_err(|Stopped(why)| why);
            (entries, hand.managed())
        }
        (Ok(ledger), Err(why)) => (Err(why), had.map_or(ledger.folders.len(), |had| had.managed_count as usize)),
        (Err(why), _) => (Err(why), had.map_or(0, |had| had.managed_count as usize)),
    };
    report.managed_count = counted(managed);
    let mut entries = entries.unwrap_or_else(|why| {
        report.last_error = Some(why);
        report.more_count = had.map_or(0, |had| had.more_count);
        had.filter(|had| had.enabled == want.settings.enabled).map(|had| had.entries.clone()).unwrap_or_default()
    });
    entries.sort_by(|a, b| (a.category, &a.path).cmp(&(b.category, &b.path)));
    let count = |state| counted(entries.iter().filter(|entry| entry.state == state).count());
    report.already_excluded_count = count(SpotlightEntryState::AlreadyExcluded);
    report.kept_indexed_count = count(SpotlightEntryState::KeptIndexed);
    report.error_count = count(SpotlightEntryState::Error).saturating_add(count(SpotlightEntryState::StillExcluded));
    report.entries = entries;
    report.kept()
}

/// Gives back every folder Pill excluded, as the node's folder at `data` is
/// about to be removed and the note of them with it. How many went back; an
/// error, for the folder to be left where it is, where any did not.
pub fn undo(data: &Path) -> Result<usize, String> {
    undo_on(system_store().as_ref(), &Machine::at(data.to_owned()))
}

fn undo_on(store: &dyn ExclusionStore, machine: &Machine) -> Result<usize, String> {
    let by_hand = format!("Nothing was removed. Try again, or take what Pill excluded off the list in System Settings, Spotlight, Search Privacy, then delete {} and try again.", machine.data.join(LEDGER_FILE).display());
    let noted = || Ledger::read(&machine.data).map(|ledger| ledger.folders).map_err(|why| format!("{why} {by_hand}"));
    let had = noted()?.len();
    if had == 0 {
        return Ok(0);
    }
    let report = look(store, machine, &Want::default(), None, 0);
    // One that is gone hides nothing and holds nothing up; one on a volume
    // that is away is still excluded there.
    let holds = |path: &String| std::fs::symlink_metadata(path).map_or_else(|err| err.kind() != std::io::ErrorKind::NotFound, |_| true) || machine.volume_away(path);
    let left: Vec<String> = noted()?.into_keys().filter(holds).map(|path| machine.told(&path)).collect();
    if left.is_empty() {
        return Ok(had);
    }
    let why = match (report.last_error, report.entries.into_iter().find_map(|entry| entry.reason)) {
        (Some(why), _) | (None, Some(why)) => why,
        (None, None) if report.available => "they are on a volume that is not connected".into(),
        (None, None) => "this macOS has not the calls for it".into(),
    };
    Err(format!("Pill could not put these folders back into Spotlight ({}): {}. {by_hand}", why.trim_end_matches('.'), left.join(", ")))
}

// --- as the node runs -----------------------------------------------------

/// A Mac's Spotlight exclusions as its node runs
/// ([`crate::node::Shared::spotlight`]).
#[derive(Debug, Default)]
pub struct Live {
    /// Look now. One asked for while a look is under way is another look,
    /// after it.
    wake: tokio::sync::Notify,
    /// The hub of this connection speaks of this.
    hub_speaks: AtomicBool,
    /// Welcomed, and the settings a hub sends after its welcome not taken
    /// yet: the ones held may be from before.
    awaits_settings: AtomicBool,
    /// The hub said this node is no longer its own: all goes back, and
    /// nothing is excluded, until a hub welcomes it again.
    removed: AtomicBool,
    /// What the last look went by, and what it said.
    last: Mutex<(Option<Want>, Option<NodeSpotlightReport>)>,
}

impl Live {
    fn last(&self) -> std::sync::MutexGuard<'_, (Option<Want>, Option<NodeSpotlightReport>)> {
        self.last.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Welcomed (`speaks`: by a hub that speaks of this).
    fn welcomed(&self, speaks: bool) {
        self.removed.store(false, Ordering::Release);
        self.hub_speaks.store(speaks, Ordering::Release);
        self.awaits_settings.store(speaks, Ordering::Release);
    }

    /// The hub closed the line, or turned the node away, for `reason`. Only
    /// one that says the node is no longer its own changes anything: past
    /// any other end, what is excluded stands as it is set.
    fn closed(&self, reason: &str) {
        if !pill_proto::wire::says_node_removed(reason) {
            return;
        }
        self.hub_speaks.store(false, Ordering::Release);
        self.removed.store(true, Ordering::Release);
        self.wake.notify_one();
    }

    /// The hub's settings were taken, `held` now: looked at if they are the
    /// first since its welcome, or say something else of Spotlight.
    fn taken(&self, held: &Want) {
        let first = self.awaits_settings.swap(false, Ordering::AcqRel);
        if first || self.last().0.as_ref() != Some(held) {
            self.wake.notify_one();
        }
    }

    /// What to look by now, if at all. `asked`: something asked for the
    /// look. `left`: whether Pill has anything excluded, or cannot tell.
    fn due(&self, asked: bool, held: Want, left: impl FnOnce() -> bool) -> Option<Want> {
        if self.removed.load(Ordering::Acquire) {
            let off = Want { settings: NodeSpotlightSettings { rev: held.settings.rev, ..Default::default() }, projects: Vec::new() };
            return left().then_some(off);
        }
        // Before the settings of the hub it is on have come, never by ones
        // that may be from before: their coming asks again.
        if !self.hub_speaks.load(Ordering::Acquire) || self.awaits_settings.load(Ordering::Acquire) {
            return None;
        }
        // Off, with nothing of Pill's left there: nothing to look at.
        (asked || held.settings.enabled || left()).then_some(held)
    }
}

/// Whether this node has a Spotlight of its member's: a Mac, no cloud
/// sandbox.
fn has_spotlight(node: &Node) -> bool {
    cfg!(target_os = "macos") && !node.shared.is_sandbox_server()
}

fn want_of(node: &Node) -> Want {
    let held = node.shared.raw_settings();
    Want { settings: held.spotlight.clone(), projects: held.spotlight_project_folders.clone() }
}

/// Looks whenever something asks for it, and by itself every [`EVERY`]
/// while anything is excluded or is to be. On a Mac alone.
pub fn run(node: &Arc<Node>) {
    if !has_spotlight(node) {
        return;
    }
    let node = node.clone();
    tokio::spawn(async move {
        let store = system_store();
        loop {
            let asked = tokio::select! {
                () = node.shared.spotlight.wake.notified() => true,
                () = tokio::time::sleep(EVERY) => false,
            };
            let live = &node.shared.spotlight;
            let machine = Machine::at(node.shared.config.data.clone());
            let left = || !Ledger::read(&machine.data).is_ok_and(|ledger| ledger.folders.is_empty());
            let Some(want) = live.due(asked, want_of(&node), left) else { continue };
            let had = {
                let mut last = live.last();
                last.0 = Some(want.clone());
                last.1.clone()
            };
            let (at, by, before) = (store.clone(), want.clone(), had.clone());
            let now = u64::try_from(crate::node::now_ms()).unwrap_or(0);
            let report = match tokio::task::spawn_blocking(move || look(at.as_ref(), &machine, &by, before.as_ref(), now)).await {
                Ok(report) => report,
                Err(err) => {
                    tracing::warn!(error = %err, "the look at this Mac's Spotlight exclusions stopped");
                    NodeSpotlightReport { available: true, enabled: want.settings.enabled, settings_rev: want.settings.rev, last_error: Some("The check stopped before it was done.".into()), checked_at: later(had.as_ref(), now), ..had.unwrap_or_default() }
                }
            };
            if let Some(why) = &report.last_error {
                tracing::warn!(why, "this Mac's Spotlight exclusions could not all be looked at");
            }
            tracing::info!(enabled = report.enabled, excluded = report.managed_count, errors = report.error_count, available = report.available, "looked at this Mac's Spotlight exclusions");
            live.last().1 = Some(report.clone());
            say(&node, report);
        }
    });
}

fn say(node: &Node, report: NodeSpotlightReport) {
    if node.shared.spotlight.hub_speaks.load(Ordering::Acquire) {
        node.link.send(pill_proto::wire::NodeFrame::Spotlight(report));
    }
}

/// The node was welcomed (`speaks`: by a hub that speaks of this). It looks
/// once it has the settings that hub sends next ([`settings_taken`]).
pub fn hub_welcomed(node: &Arc<Node>, speaks: bool) {
    if !has_spotlight(node) {
        return;
    }
    node.shared.spotlight.welcomed(speaks);
}

/// The hub closed this node's line for `reason`, or answered its hello with
/// it. One it no longer has, whenever it hears of that, gives back all Pill
/// excluded: no page is left to turn it off on.
pub fn hub_closed(node: &Arc<Node>, reason: &str) {
    if has_spotlight(node) {
        node.shared.spotlight.closed(reason);
    }
}

/// The hub's settings were taken, changed or not ([`Live::taken`]).
pub fn settings_taken(node: &Arc<Node>) {
    if !has_spotlight(node) {
        return;
    }
    node.shared.spotlight.taken(&want_of(node));
}

/// A fresh look the hub asked for: said as it is done
/// ([`NodeFrame::Spotlight`](pill_proto::wire::NodeFrame::Spotlight)).
pub fn refresh(node: &Arc<Node>) -> anyhow::Result<()> {
    anyhow::ensure!(has_spotlight(node), "only a Mac has Spotlight");
    node.shared.spotlight.wake.notify_one();
    Ok(())
}

#[cfg(test)]
mod tests;
