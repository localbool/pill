//! Pill's AppImage, added to the applications menu ("Add to Applications").
//!
//! An AppImage is one file, run from wherever it was downloaded to; nothing
//! puts it in the desktop's menu. Asked to, Pill copies itself to
//! `~/.local/bin/Pill.AppImage` ([`Places::canonical`]), writes the menu entry
//! (`dev.pill.app.desktop`) and its icon beside the person's others, and opens
//! again from there: the places `install.sh` puts them, so one put there by
//! hand reads as added here too. Linux alone has this module, and it does
//! something only while Pill runs from its own AppImage
//! ([`update::own_appimage`]).
//!
//! What stands is read from the disk ([`AppImageService::look`]): whose entry
//! opens what. What is under way, and why the last try did not go, is kept
//! beside it ([`Work`]). The page is told a fixed code ([`Code`]) alone; the
//! system's own words go to the log.
//!
//! A try that fails leaves nothing behind. Before anything is put in place,
//! what was there is kept (`undo/`, and the AppImage itself beside the new one
//! as `.Pill.AppImage.pill-prev`): it is put back by [`AppImageService::take_back`]
//! when a step fails, by the next launch when Pill ended in the middle
//! ([`AppImageService::recover`]), and by the helper that opens Pill again
//! ([`REOPEN_SCRIPT`]) when the new copy does not start.
//!
//! A copy that is there already is replaced by a newer one alone, in the menu
//! or not: which version it is, is kept beside what the file looked like
//! ([`Known`]). One no older than this, or that nobody can tell the version
//! of, is left as it is, and only gets its entry ([`Found::blocks`]).
//!
//! An AppImage in Downloads or a temporary folder is moved: a copy whose
//! original goes last, only once the new one has come up
//! ([`AppImageService::on_boot_healthy`]) and only if the original is still,
//! byte for byte, the file that was copied. Any other is left alone.
//!
//! The updater swaps the same file, so one of the two runs at a time
//! ([`UpdaterService::hold`]), and from the add on it swaps the new one
//! ([`UpdaterService::set_target`]).

use std::ffi::{OsStr, OsString};
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use pill_release::trust::{sha256_file, sha256_of};
use pill_release::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, Url, WebviewWindow};

use crate::i18n::{self, DesktopLocale, T};
use crate::notify::MAIN;
use crate::update::{self, Held, UpdaterService, BUSY};

/// The menu entry's name: the bundle's identifier (`tauri.conf.json`).
const ENTRY: &str = "dev.pill.app.desktop";
const ICON: &str = "dev.pill.app.png";
/// The app's file, where it is added.
const BINARY: &str = "Pill.AppImage";
/// Said in the entry: which version the file it opens is.
const VERSION_KEY: &str = "X-AppImage-Version";
/// The icon this build came with, where the mounted one cannot be read.
const OWN_ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");

/// Room left free beside the copy.
const SPARE: u64 = 16 << 20;
const CHUNK: usize = 256 * 1024;
/// The least time between two words of the copy's progress.
const TELL_EVERY: Duration = Duration::from_millis(150);
/// How long a × keeps the prompt away, in seconds. The second is for good.
const SNOOZE: u64 = 7 * 24 * 60 * 60;
/// The largest menu entry read, and how many of a folder's are.
const ENTRY_MAX: u64 = 64 * 1024;
const ENTRIES_MAX: usize = 4096;
const ICON_MAX: u64 = 4 << 20;

/// Why a try did not go, as the page is told it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Code {
    NoSpace,
    NotWritable,
    /// The AppImage Pill runs from is not where it was, or is another file.
    SourceGone,
    CopyFailed,
    /// The copy did not open.
    StartFailed,
    Other,
}

impl Code {
    /// Every one, for the tests: the page's words are held to these.
    #[cfg(test)]
    pub const ALL: &'static [Code] = &[Code::NoSpace, Code::NotWritable, Code::SourceGone, Code::CopyFailed, Code::StartFailed, Code::Other];

    pub fn code(self) -> &'static str {
        match self {
            Code::NoSpace => "no_space",
            Code::NotWritable => "not_writable",
            Code::SourceGone => "source_gone",
            Code::CopyFailed => "copy_failed",
            Code::StartFailed => "start_failed",
            Code::Other => "other",
        }
    }
}

/// A [`Code`], what the page shows beside it, and what it was in its own
/// words, for the log alone.
#[derive(Clone, Debug)]
struct Failure {
    code: Code,
    /// The folder that refused, for [`Code::NotWritable`].
    folder: Option<PathBuf>,
    /// For [`Code::NoSpace`]: what it takes, and what there is.
    room: Option<(u64, u64)>,
    said: String,
}

impl Failure {
    fn new(code: Code, said: impl Into<String>) -> Failure {
        Failure { code, folder: None, room: None, said: said.into() }
    }

    fn refused_by(folder: &Path, said: impl Into<String>) -> Failure {
        Failure { folder: Some(folder.to_path_buf()), ..Failure::new(Code::NotWritable, said) }
    }

    /// `at` could not be written: in which folder, and `needed` bytes of it.
    fn write(at: &Path, needed: u64, err: &std::io::Error) -> Failure {
        let folder = at.parent().unwrap_or(at);
        let said = format!("{}: {err}", at.display());
        match err.kind() {
            ErrorKind::StorageFull | ErrorKind::QuotaExceeded => Failure { room: Some((needed, disk(folder).map_or(0, |disk| disk.free))), ..Failure::new(Code::NoSpace, said) },
            ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => Failure::refused_by(folder, said),
            _ => Failure::new(Code::Other, said),
        }
    }
}

// ---------------------------------------------------------------- where things are

/// How the AppImage Pill runs from comes to be the one in the menu.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MoveMode {
    /// Copied, and the original deleted once the copy has opened.
    Move,
    /// Copied, and the original left alone.
    Copy,
    /// It is there already.
    InPlace,
}

/// The folders of the person Pill runs as.
#[derive(Clone, Debug)]
struct Places {
    home: PathBuf,
    /// `~/.local/bin/Pill.AppImage`.
    canonical: PathBuf,
    /// Their own menu entries and icons.
    data_home: PathBuf,
    /// Everyone's: read alone, never the AppImage's own mount.
    data_dirs: Vec<PathBuf>,
    /// Where an entry's program with no folder is looked for.
    path: Vec<PathBuf>,
    /// An AppImage in one of these is moved.
    passing: Vec<PathBuf>,
}

impl Places {
    /// None with no home folder to speak of.
    fn of(var: impl Fn(&str) -> Option<OsString>) -> Option<Places> {
        let absolute = |name: &str| var(name).map(PathBuf::from).filter(|path| path.is_absolute());
        let home = absolute("HOME").filter(|home| home.parent().is_some())?;
        let appdir = var("APPDIR");
        // By either name, where a link leads to it.
        let mounts: Vec<PathBuf> = update::mount_of(appdir.as_deref()).into_iter().flat_map(|mount| [Some(mount.to_path_buf()), mount.canonicalize().ok()]).flatten().collect();
        let mounted = |dir: &Path| mounts.iter().any(|mount| dir.starts_with(mount) || dir.canonicalize().is_ok_and(|real| real.starts_with(mount)));
        let listed = |name: &str| -> Vec<PathBuf> {
            let given = var(name).unwrap_or_default();
            std::env::split_paths(&given).filter(|dir| dir.is_absolute() && !mounted(dir)).collect()
        };
        let mut data_dirs = listed("XDG_DATA_DIRS");
        if data_dirs.is_empty() {
            data_dirs = vec!["/usr/local/share".into(), "/usr/share".into()];
        }
        let config = absolute("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config"));
        let downloads = std::fs::read_to_string(config.join("user-dirs.dirs")).ok().and_then(|dirs| downloads_in(&dirs, &home)).unwrap_or_else(|| home.join("Downloads"));
        let passing = [Some(downloads), Some(PathBuf::from("/tmp")), absolute("XDG_RUNTIME_DIR").filter(|dir| dir.parent().is_some())].into_iter().flatten().collect();
        Some(Places { canonical: home.join(".local/bin").join(BINARY), data_home: absolute("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share")), home, data_dirs, path: listed("PATH"), passing })
    }

    fn bin(&self) -> &Path {
        self.canonical.parent().unwrap_or(&self.home)
    }

    fn applications(&self) -> PathBuf {
        self.data_home.join("applications")
    }

    fn entry(&self) -> PathBuf {
        self.applications().join(ENTRY)
    }

    fn icon(&self) -> PathBuf {
        self.data_home.join("icons").join(ICON)
    }

    /// The new copy until it is whole, the one it replaced until the new one
    /// has come up.
    fn part(&self) -> PathBuf {
        self.canonical.with_file_name(format!(".{BINARY}.pill-new"))
    }

    fn previous(&self) -> PathBuf {
        self.canonical.with_file_name(format!(".{BINARY}.pill-prev"))
    }

    /// Whether `running`, a file itself and never a link, is what the menu's
    /// file is.
    fn is_canonical(&self, running: &Path) -> bool {
        self.canonical.canonicalize().is_ok_and(|canonical| canonical == running)
    }

    fn mode(&self, running: &Path) -> MoveMode {
        if self.is_canonical(running) {
            MoveMode::InPlace
        } else if self.passes(running) {
            MoveMode::Move
        } else {
            MoveMode::Copy
        }
    }

    /// Whether `file` lies in a folder things pass through, as the folder is
    /// and not as it is named: one that is the home folder, or holds it, is
    /// none, whatever `..` or link leads there. Nor is what another disk
    /// mounted in one holds (a share, under `$XDG_RUNTIME_DIR/gvfs`): the
    /// file's own folder is asked, as a file on overlayfs (a live system's
    /// home) says another disk than the folder it is in.
    fn passes(&self, file: &Path) -> bool {
        let (Ok(home), Some(Ok(on))) = (self.home.canonicalize(), file.parent().map(Path::metadata)) else { return false };
        let real = self.passing.iter().filter_map(|dir| dir.canonicalize().ok());
        real.filter(|dir| !home.starts_with(dir) && file.starts_with(dir)).any(|dir| dir.metadata().is_ok_and(|dir| dir.dev() == on.dev()))
    }

    /// The file a menu entry's program is, whatever links lead to it.
    fn resolve(&self, program: &str) -> Option<PathBuf> {
        let program = Path::new(program);
        let found = if program.is_absolute() {
            program.canonicalize().ok()
        } else if program.components().count() == 1 {
            self.path.iter().find_map(|dir| dir.join(program).canonicalize().ok().filter(|file| file.is_file()))
        } else {
            None
        };
        found.filter(|file| file.is_file())
    }
}

/// The Downloads folder `user-dirs.dirs` names. One that is the home folder
/// itself, or holds it, says there is none: all a person has would be in it
/// ([`Places::passes`] asks the same of the folder itself).
fn downloads_in(dirs: &str, home: &Path) -> Option<PathBuf> {
    let named = dirs.lines().filter_map(|line| line.trim().strip_prefix("XDG_DOWNLOAD_DIR=")).next_back()?;
    let named = named.trim().trim_matches('"');
    let dir = match named.strip_prefix("$HOME") {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => home.join(rest.trim_start_matches('/')),
        // `$HOME_x` is another variable, and one this file may not hold.
        _ => PathBuf::from(named),
    };
    (dir.is_absolute() && !home.starts_with(&dir)).then_some(dir)
}

struct Disk {
    free: u64,
    noexec: bool,
}

/// The disk `path` lies on, or would: its nearest folder that is there.
#[allow(clippy::unnecessary_cast)]
fn disk(path: &Path) -> Option<Disk> {
    use std::os::unix::ffi::OsStrExt;
    let there = path.ancestors().find(|dir| dir.is_dir())?;
    let there = std::ffi::CString::new(there.as_os_str().as_bytes()).ok()?;
    let mut said = std::mem::MaybeUninit::<libc::statvfs>::zeroed();
    // SAFETY: `there` is NUL-terminated and outlives the call, which fills `said` when it answers 0.
    let said = unsafe {
        if libc::statvfs(there.as_ptr(), said.as_mut_ptr()) != 0 {
            return None;
        }
        said.assume_init()
    };
    Some(Disk { free: (said.f_bavail as u64).saturating_mul(said.f_frsize as u64), noexec: said.f_flag as u64 & libc::ST_NOEXEC as u64 != 0 })
}

// ---------------------------------------------------------------- the menu entry

/// A value as an entry's line holds it.
fn escaped(value: &str) -> String {
    value.replace('\\', "\\\\")
}

/// `path` as one argument of `Exec=`: in double quotes, with what a quoted
/// argument escapes, no field code of its own, and the line's own escape over
/// both (so a backslash is written four times).
fn quoted(path: &str) -> String {
    let mut argument = String::with_capacity(path.len() + 2);
    for c in path.chars() {
        match c {
            '"' | '`' | '$' | '\\' => argument.extend(['\\', c]),
            '%' => argument.push_str("%%"),
            _ => argument.push(c),
        }
    }
    format!("\"{}\"", escaped(&argument))
}

/// What the menu says of Pill. The desktop picks the line in its own
/// language, so the Chinese ones are there only when the person has Pill in
/// Chinese.
fn comments(locale: DesktopLocale) -> String {
    let english = format!("Comment={}\n", T::AppComment.of(DesktopLocale::En));
    if locale == DesktopLocale::En {
        return english;
    }
    format!("{english}Comment[zh_CN]={}\nComment[zh_TW]={}\n", T::AppComment.of(DesktopLocale::ZhCn), T::AppComment.of(DesktopLocale::ZhTw))
}

/// The menu entry of `version` at `places`, saying none where it is not
/// known. A path with a line's end or another control character in it can be
/// in none.
fn entry_text(places: &Places, version: Option<&str>) -> Result<String, Failure> {
    let icon = places.icon();
    let written = |path: &Path| path.to_str().filter(|path| !path.chars().any(char::is_control)).map(str::to_owned);
    let (Some(program), Some(icon)) = (written(&places.canonical), written(&icon)) else {
        return Err(Failure::new(Code::Other, "the home folder's name cannot be written in a menu entry"));
    };
    let version = version.map(|version| format!("{VERSION_KEY}={version}\n")).unwrap_or_default();
    let comment = comments(i18n::current());
    Ok(format!(
        "[Desktop Entry]\nType=Application\nName=Pill\n{comment}Exec={} %U\nIcon={}\nTerminal=false\nCategories=Development;\nStartupWMClass=pill-desktop\n{version}",
        quoted(&program),
        escaped(&icon)
    ))
}

/// The lines of an entry's own group, `[Desktop Entry]`: those of its actions
/// name programs too.
fn own_lines(text: &str) -> impl Iterator<Item = &str> {
    text.lines().skip_while(|line| line.trim() != "[Desktop Entry]").skip(1).take_while(|line| !line.trim_start().starts_with('['))
}

fn value<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    own_lines(text).filter_map(|line| line.split_once('=')).find(|(name, _)| name.trim() == key).map(|(_, value)| value.trim())
}

/// `text` saying `version`, and all else as it was: the person may have
/// changed the entry. None when it says so already.
fn with_version(text: &str, version: &str) -> Option<String> {
    if value(text, VERSION_KEY) == Some(version) {
        return None;
    }
    let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
    let head = lines.iter().position(|line| line.trim() == "[Desktop Entry]")?;
    let end = lines[head + 1..].iter().position(|line| line.trim_start().starts_with('[')).map_or(lines.len(), |at| head + 1 + at);
    let said = format!("{VERSION_KEY}={version}");
    match lines[head + 1..end].iter().position(|line| line.split_once('=').is_some_and(|(name, _)| name.trim() == VERSION_KEY)) {
        Some(at) => lines[head + 1 + at] = said,
        None => {
            // After the group's last line, before the blank ones that part it from the next.
            let last = lines[head..end].iter().rposition(|line| !line.trim().is_empty()).map_or(head, |at| head + at);
            lines.insert(last + 1, said);
        }
    }
    Some(lines.join("\n") + "\n")
}

/// A line's value without its escapes: a `TryExec=` is that, a path and no
/// more.
fn unescaped(value: &str) -> String {
    let mut line = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            line.push(c);
            continue;
        }
        match chars.next() {
            Some('s') => line.push(' '),
            Some('n') => line.push('\n'),
            Some('t') => line.push('\t'),
            Some('r') => line.push('\r'),
            Some('\\') => line.push('\\'),
            Some(other) => line.extend(['\\', other]),
            None => line.push('\\'),
        }
    }
    line
}

/// The program an `Exec=` value starts, as the desktop reads it: the line's
/// escapes, then the quotes, then `%%`. Started through `env`, the one after it
/// and its variables.
fn program_of(value: &str) -> Option<String> {
    let mut words = words(&unescaped(value)).into_iter();
    let first = words.next()?;
    let program = if Path::new(&first).file_name() != Some(OsStr::new("env")) {
        first
    } else {
        loop {
            let word = words.next()?;
            match word.as_str() {
                "-u" | "-C" | "--unset" | "--chdir" => drop(words.next()),
                _ if word.starts_with('-') || word.contains('=') => {}
                _ => break word,
            }
        }
    };
    Some(program.replace("%%", "%")).filter(|program| !program.is_empty())
}

fn words(line: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut quote: Option<char> = None;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some('"'), '\\') if chars.peek().is_some_and(|next| matches!(next, '"' | '`' | '$' | '\\')) => word.get_or_insert_default().extend(chars.next()),
            (Some(open), _) if c == open => quote = None,
            (Some(_), _) => word.get_or_insert_default().push(c),
            (None, '"' | '\'') => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            (None, '\\') => word.get_or_insert_default().extend(chars.next()),
            (None, _) if c.is_whitespace() => words.extend(word.take()),
            (None, _) => word.get_or_insert_default().push(c),
        }
    }
    words.extend(word);
    words
}

/// All of a file, or None for what is none (a pipe would be waited on for
/// good) or holds more than `most`, whatever size it says it is.
fn read_whole(path: &Path, most: u64) -> std::io::Result<Option<Vec<u8>>> {
    let file = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(path)?;
    if !file.metadata()?.is_file() {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.take(most + 1).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= most).then_some(bytes))
}

/// A menu entry; None for what is too large to be one, or is not text.
fn read_entry(path: &Path) -> Option<String> {
    String::from_utf8(read_whole(path, ENTRY_MAX).ok()??).ok()
}

// ---------------------------------------------------------------- what stands

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Kind {
    #[default]
    NotAdded,
    /// Added, and this window still runs from the file it was added from.
    RestartPending,
    Added,
    /// Added, and this window is another AppImage.
    OtherCopy,
    /// Another entry opens this AppImage, or ours is not the person's to change.
    External,
}

/// What the menu and the disk say.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Found {
    kind: Kind,
    /// Another copy is at [`Places::canonical`], and in no menu.
    unlisted: bool,
    /// The version of the copy there, in the menu or not, where it is known.
    other_version: Option<String>,
    /// An entry's file name, for [`Kind::External`].
    external_entry: Option<String>,
}

impl Found {
    /// Whether the copy there, in no menu, is one `current` may not take the
    /// place of. It is not in the way of the menu's entry: that opens it.
    fn blocks(&self, current: &str) -> bool {
        self.kind == Kind::NotAdded && self.unlisted && !newer(current, self.other_version.as_deref())
    }
}

/// `known`: the version of the file at [`Places::canonical`], as it was kept.
fn find(places: &Places, running: &Path, pending: Option<&Pending>, known: Option<String>) -> Found {
    let ours = places.entry();
    let external = |name: &str| Found { kind: Kind::External, external_entry: Some(name.to_owned()), ..Found::default() };
    if ours.symlink_metadata().is_ok() {
        if let Some(text) = read_entry(&ours) {
            if let Some(opens) = value(&text, "Exec").and_then(program_of).and_then(|program| places.resolve(&program)) {
                if !(update::writable(&ours) && update::writable(&places.applications())) || !places.is_canonical(&opens) {
                    return external(ENTRY);
                }
                if opens == running {
                    return Found { kind: Kind::Added, ..Found::default() };
                }
                if pending.is_some_and(|pending| pending.is_of(running)) {
                    return Found { kind: Kind::RestartPending, ..Found::default() };
                }
                // Updated at a quit and not opened since: the entry still says the version before.
                let said = || value(&text, VERSION_KEY).filter(|said| Version::parse(said).is_ok() && update::on_probation(&places.canonical).is_none()).map(str::to_owned);
                return Found { kind: Kind::OtherCopy, other_version: known.or_else(said), ..Found::default() };
            }
        }
        // Opens nothing that is there, and not ours to write anew.
        if !update::writable(&places.applications()) {
            return external(ENTRY);
        }
    }
    for dir in std::iter::once(&places.data_home).chain(&places.data_dirs) {
        if let Some(name) = opener_in(places, &dir.join("applications"), running, 1) {
            return external(&name);
        }
    }
    if places.canonical.is_file() && !places.is_canonical(running) {
        return Found { unlisted: true, other_version: known, ..Found::default() };
    }
    Found::default()
}

/// The name of an entry in `dir`, or a folder of it, that opens `running`.
fn opener_in(places: &Places, dir: &Path, running: &Path, deeper: usize) -> Option<String> {
    for entry in std::fs::read_dir(dir).ok()?.flatten().take(ENTRIES_MAX) {
        let path = entry.path();
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            if let Some(name) = (deeper > 0).then(|| opener_in(places, &path, running, deeper - 1)).flatten() {
                return Some(name);
            }
            continue;
        }
        if path.extension() != Some(OsStr::new("desktop")) || path == places.entry() {
            continue;
        }
        let Some(text) = read_entry(&path) else { continue };
        // Deleted, or shown in no menu.
        if ["Hidden", "NoDisplay"].iter().any(|key| value(&text, key) == Some("true")) {
            continue;
        }
        let programs = [value(&text, "Exec").and_then(program_of), value(&text, "TryExec").map(unescaped)];
        if programs.into_iter().flatten().any(|program| places.resolve(&program).is_some_and(|file| file == running)) {
            return Some(entry.file_name().to_string_lossy().into_owned());
        }
    }
    None
}

/// Whether a copy of `current` may take the place of one of `other`: a newer
/// one alone.
fn newer(current: &str, other: Option<&str>) -> bool {
    matches!((Version::parse(current), other.map(Version::parse)), (Ok(current), Some(Ok(other))) if current > other)
}

// ---------------------------------------------------------------- what is kept

/// What tells the file at one path from another put there since. Not its
/// disk's number, which may be another one after a reboot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Identity {
    ino: u64,
    size: u64,
    mtime_sec: i64,
    mtime_nsec: i64,
}

impl Identity {
    fn of(meta: &std::fs::Metadata) -> Identity {
        Identity { ino: meta.ino(), size: meta.len(), mtime_sec: meta.mtime(), mtime_nsec: meta.mtime_nsec() }
    }
}

/// The version of a file that was at [`Places::canonical`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Known {
    version: String,
    file: Identity,
}

/// How many are kept: the one there, and those it may be put back to.
const KNOWN_MOST: usize = 4;

/// What an add is to do, by what was there as it was asked for.
#[derive(Clone, Debug, Default)]
struct Plan {
    /// Only the entry and its icon, for the copy that is there.
    entry_only: bool,
    /// The version the entry says.
    version: Option<String>,
    /// The file at [`Places::canonical`], itself and no link followed: another
    /// one there since is not what was decided about.
    there: Option<Identity>,
}

/// The file an add copied, until Pill has come up from the copy.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Pending {
    /// Whether it goes then ([`MoveMode::Move`]).
    moves: bool,
    original_path: PathBuf,
    original_dir: PathBuf,
    dev: u64,
    ino: u64,
    size: u64,
    mtime_sec: i64,
    mtime_nsec: i64,
    uid: u32,
    sha256: String,
}

impl Pending {
    /// Whether `running` is that file, as far as opening it again goes.
    fn is_of(&self, running: &Path) -> bool {
        running == self.original_path && running.symlink_metadata().is_ok_and(|meta| (meta.len(), meta.mtime(), meta.mtime_nsec()) == (self.size, self.mtime_sec, self.mtime_nsec))
    }

    /// Whether `meta` is the very file that was copied, unchanged. Its disk's
    /// number is left out, as in [`Identity`]: after a reboot it may be another
    /// one. What is asked of a file to delete besides is where it is and its
    /// SHA-256 ([`AppImageService::unlink_original`]).
    fn is_same(&self, meta: &std::fs::Metadata) -> bool {
        meta.file_type().is_file() && (meta.ino(), meta.len(), meta.mtime(), meta.mtime_nsec(), meta.uid()) == (self.ino, self.size, self.mtime_sec, self.mtime_nsec, self.uid)
    }
}

/// What an add did to the file at [`Places::canonical`], to be undone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Placed {
    /// Nothing was there.
    New,
    /// One was, and waits as [`Places::previous`].
    Replaced,
    /// It was Pill's own already.
    Kept,
}

/// Written before an add changes anything; the entry and the icon there were
/// lie beside it.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct Journal {
    binary: Placed,
    entry: bool,
    icon: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Prompt {
    dismiss_count: u32,
    /// Unix seconds.
    snooze_until: Option<u64>,
    suppressed: bool,
}

impl Prompt {
    fn snoozed(&self, now: u64) -> bool {
        // Past the snooze's own length, the clock was set back: over.
        self.snooze_until.is_some_and(|until| now < until && until - now <= SNOOZE)
    }

    fn closed(&mut self, now: u64) {
        if self.snoozed(now) {
            return;
        }
        self.dismiss_count += 1;
        if self.dismiss_count >= 2 {
            self.suppressed = true;
        } else {
            self.snooze_until = Some(now + SNOOZE);
        }
    }
}

const INSTALLED_FILE: &str = "installed.json";
const PROMPT_FILE: &str = "prompt.json";
const PENDING_FILE: &str = "pending-move.json";
/// Left by [`REOPEN_SCRIPT`] when the new copy did not open.
const FAILED_FILE: &str = "failed";
const UNDO: &str = "undo";
const JOURNAL_FILE: &str = "journal.json";

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// Puts `bytes` at `path` for all to read, whole or not at all. A link there
/// is replaced, never written through.
fn write_shared(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let part = path.with_file_name(format!(".{name}.pill-new"));
    let written = update::create_private(&part).and_then(|mut file| {
        file.write_all(bytes)?;
        file.set_permissions(std::fs::Permissions::from_mode(0o644))?;
        file.sync_all()
    });
    written.and_then(|()| std::fs::rename(&part, path)).inspect_err(|_| {
        let _ = std::fs::remove_file(&part);
    })
}

/// Keeps what is at `path` as `to`, a link as the link it is; whether there
/// was anything. What cannot be kept whole is an error: it would be lost.
fn keep(path: &Path, to: &Path, most: u64) -> Result<bool, String> {
    let said = |err: std::io::Error| format!("{}: {err}", path.display());
    let meta = match path.symlink_metadata() {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(false),
        meta => meta.map_err(said)?,
    };
    if meta.file_type().is_symlink() {
        gone(to).and_then(|()| std::os::unix::fs::symlink(std::fs::read_link(path)?, to)).map_err(said)?;
        return Ok(true);
    }
    let bytes = read_whole(path, most).map_err(said)?.ok_or_else(|| format!("{} is no file to keep", path.display()))?;
    update::keep_private(to, &bytes).map_err(|err| err.to_string())?;
    Ok(true)
}

/// Puts back what [`keep`] kept.
fn put_back(from: &Path, path: &Path) -> std::io::Result<()> {
    if from.is_symlink() {
        gone(path)?;
        return std::os::unix::fs::symlink(std::fs::read_link(from)?, path);
    }
    write_shared(path, &std::fs::read(from)?)
}

/// `name` in the folder open as `folder`, itself and never through a link.
fn open_in(folder: &std::fs::File, name: &OsStr) -> std::io::Result<std::fs::File> {
    use std::os::fd::{AsRawFd, FromRawFd};
    let name = c_name(name)?;
    // SAFETY: `folder` is open and `name` NUL-terminated for the call; the descriptor it answers is this file's alone.
    unsafe {
        let fd = libc::openat(folder.as_raw_fd(), name.as_ptr(), libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC);
        if fd < 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(std::fs::File::from_raw_fd(fd))
    }
}

/// Deletes `name` in the folder open as `folder`.
fn unlink_in(folder: &std::fs::File, name: &OsStr) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    let name = c_name(name)?;
    // SAFETY: as in `open_in`.
    match unsafe { libc::unlinkat(folder.as_raw_fd(), name.as_ptr(), 0) } {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

fn c_name(name: &OsStr) -> std::io::Result<std::ffi::CString> {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(name.as_bytes()).map_err(|err| std::io::Error::new(ErrorKind::InvalidInput, err))
}

fn gone(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(err) if err.kind() != ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------- the service

/// What is under way, beside what stands.
#[derive(Clone, Debug, Default)]
enum Work {
    #[default]
    Settled,
    Adding {
        done: u64,
        total: u64,
    },
    Restarting,
    Failed(Failure),
}

#[derive(Default)]
struct Inner {
    work: Work,
    found: Found,
    prompt: Prompt,
    /// Said once, after the add: the page takes it ([`AppImageService::ack_notice`]).
    just_added: bool,
    /// The folder the original is still in, though it was to be moved.
    original_kept: Option<PathBuf>,
    /// What `remove` took: the entry, the icon, and what the prompt was.
    removed: Option<(Vec<u8>, Option<Vec<u8>>, Prompt)>,
    /// From the restart on, until Pill ends.
    held: Option<Held>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Standing {
    NotAdded,
    Adding,
    RestartPending,
    Restarting,
    Added,
    OtherCopy,
    External,
    Error,
}

/// Where the add stands, as the page is told it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AppImageState {
    pub state: Standing,
    pub move_mode: MoveMode,
    pub home: String,
    pub running_from: String,
    pub canonical_path: String,
    pub current_version: String,
    /// Another copy is the one in the menu: whether or not a try to replace it failed.
    pub other_copy: bool,
    /// Another copy is where Pill is added, in no menu, and this one may not take its place: an add gives it its entry.
    pub copy_there: bool,
    pub other_version: Option<String>,
    /// This one is newer than it.
    pub can_replace: bool,
    pub external_entry: Option<String>,
    pub bytes_done: Option<u64>,
    pub bytes_total: Option<u64>,
    pub bytes_needed: Option<u64>,
    pub bytes_free: Option<u64>,
    pub error_code: Option<&'static str>,
    /// The folder that refused, for `not_writable`.
    pub error_folder: Option<String>,
    /// The person has not turned the prompt off, nor put it off.
    pub prompt: bool,
    /// Nothing can be added yet: this version has not come up. The app's own update is the updater's to tell (`UpdaterState::phase`).
    pub busy: bool,
    pub just_added: bool,
    pub original_kept: Option<String>,
}

type Tell = Box<dyn Fn(&AppImageState) + Send + Sync>;

pub struct AppImageService {
    /// `<app data>/appimage-integration`.
    dir: PathBuf,
    data: PathBuf,
    places: Places,
    /// The AppImage this program runs from, itself and no link to it, and
    /// which file that was as it started.
    running: PathBuf,
    identity: Option<(u64, u64)>,
    /// Where it is mounted.
    mount: Option<PathBuf>,
    current: String,
    updater: Arc<UpdaterService>,
    inner: Mutex<Inner>,
    tell: OnceLock<Tell>,
    /// This version has come up: nothing is moved or deleted before.
    healthy: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

impl AppImageService {
    /// None anywhere but in Pill's own AppImage: the page is offered nothing then.
    pub fn new(data: &Path, updater: &Arc<UpdaterService>) -> Option<Arc<AppImageService>> {
        let places = Places::of(|name| std::env::var_os(name))?;
        let mount = std::env::var_os("APPDIR").map(PathBuf::from);
        Some(Arc::new(AppImageService::of(data, update::current(), places, update::swap_target()?, mount, updater)))
    }

    fn of(data: &Path, current: &str, places: Places, running: PathBuf, mount: Option<PathBuf>, updater: &Arc<UpdaterService>) -> AppImageService {
        let service = AppImageService {
            dir: data.join("appimage-integration"),
            data: data.to_path_buf(),
            identity: running.symlink_metadata().ok().map(|meta| (meta.dev(), meta.ino())),
            running,
            mount,
            current: current.to_owned(),
            places,
            updater: updater.clone(),
            inner: Mutex::default(),
            tell: OnceLock::new(),
            healthy: AtomicBool::new(false),
        };
        service.recover();
        let failed = service.dir.join(FAILED_FILE);
        let mut inner = lock(&service.inner);
        inner.prompt = read_json(&service.dir.join(PROMPT_FILE)).unwrap_or_default();
        if failed.exists() {
            let _ = std::fs::remove_file(&failed);
            // The helper took the copy back, and could not say so where the versions are kept.
            service.forget_gone();
            let failure = Failure::new(Code::StartFailed, "Pill did not open from the copy; the one it was copied from is back");
            service.log(&failure.said);
            inner.work = Work::Failed(failure);
        }
        drop(inner);
        service
    }

    /// Who is told each move. Once: a second is dropped.
    pub fn on_state(&self, tell: impl Fn(&AppImageState) + Send + Sync + 'static) {
        let _ = self.tell.set(Box::new(tell));
    }

    fn log(&self, line: &str) {
        crate::hub::say(&self.data, &format!("applications: {line}"));
    }

    fn pending(&self) -> Option<Pending> {
        read_json(&self.dir.join(PENDING_FILE))
    }

    /// The version of the file at [`Places::canonical`], if it is still one it
    /// was kept for.
    fn known(&self) -> Option<String> {
        let there = Identity::of(&self.places.canonical.metadata().ok()?);
        let known: Vec<Known> = read_json(&self.dir.join(INSTALLED_FILE))?;
        known.into_iter().find(|known| known.file == there).map(|known| known.version)
    }

    /// Keeps that the file at [`Places::canonical`] is this version. Not kept,
    /// it is one nobody knows the version of, which is never replaced.
    fn remember(&self) {
        if self.known().as_deref() == Some(&self.current) {
            return;
        }
        let Ok(meta) = self.places.canonical.metadata() else { return };
        let file = Identity::of(&meta);
        let mut known: Vec<Known> = read_json(&self.dir.join(INSTALLED_FILE)).unwrap_or_default();
        known.retain(|known| known.file != file);
        known.insert(0, Known { version: self.current.clone(), file });
        known.truncate(KNOWN_MOST);
        self.keep_known(&known);
    }

    /// Drops the versions of files that are gone, once an add was taken back:
    /// each try is another file, and enough of them would push out the version
    /// of the copy that stays. Kept are the one there and those it may be put
    /// back to; where one cannot be asked about, all of them.
    fn forget_gone(&self) {
        let Some(mut known) = read_json::<Vec<Known>>(&self.dir.join(INSTALLED_FILE)) else { return };
        let canonical = &self.places.canonical;
        let mut there = Vec::new();
        for path in [canonical, &self.places.previous(), &update::old_of(canonical)] {
            match path.metadata() {
                Ok(meta) => there.push(Identity::of(&meta)),
                Err(err) if err.kind() == ErrorKind::NotFound => {}
                Err(_) => return,
            }
        }
        let all = known.len();
        known.retain(|known| there.contains(&known.file));
        if known.len() != all {
            self.keep_known(&known);
        }
    }

    fn keep_known(&self, known: &[Known]) {
        let kept = crate::files_native::ensure_private_dir(&self.dir)
            .and_then(|()| serde_json::to_vec(known).map_err(|err| err.to_string()))
            .and_then(|said| update::keep_private(&self.dir.join(INSTALLED_FILE), &said).map_err(|err| err.to_string()));
        if let Err(err) = kept {
            self.log(&format!("the versions there were not kept: {err}"));
        }
    }

    /// Reads the menu again, and has the updater swap the file Pill opens from
    /// next: the menu's, once it was added and not opened from there yet, else
    /// the one it runs from.
    fn look(&self, inner: &mut Inner) {
        inner.found = find(&self.places, &self.running, self.pending().as_ref(), self.known());
        let added = (inner.found.kind == Kind::RestartPending).then(|| self.places.canonical.canonicalize().ok()).flatten();
        self.updater.set_target(added.unwrap_or_else(|| self.running.clone()));
    }

    /// As it stands now, the menu read again unless something is under way.
    pub fn state(&self) -> AppImageState {
        let mut inner = lock(&self.inner);
        if matches!(inner.work, Work::Settled | Work::Failed(_)) {
            self.look(&mut inner);
        }
        self.said(&inner)
    }

    fn said(&self, inner: &Inner) -> AppImageState {
        let kind = inner.found.kind;
        let state = match (&inner.work, kind) {
            (Work::Adding { .. }, _) => Standing::Adding,
            (Work::Restarting, _) => Standing::Restarting,
            (Work::Failed(_), Kind::NotAdded | Kind::OtherCopy) => Standing::Error,
            (_, Kind::NotAdded) => Standing::NotAdded,
            (_, Kind::RestartPending) => Standing::RestartPending,
            (_, Kind::Added) => Standing::Added,
            (_, Kind::OtherCopy) => Standing::OtherCopy,
            (_, Kind::External) => Standing::External,
        };
        let failure = match &inner.work {
            Work::Failed(failure) if state == Standing::Error => Some(failure),
            _ => None,
        };
        let (done, total) = match inner.work {
            Work::Adding { done, total } => (Some(done), Some(total)),
            _ => (None, None),
        };
        let other = inner.found.other_version.clone();
        AppImageState {
            state,
            move_mode: self.places.mode(&self.running),
            home: text(&self.places.home),
            running_from: text(&self.running),
            canonical_path: text(&self.places.canonical),
            current_version: self.current.clone(),
            other_copy: kind == Kind::OtherCopy,
            copy_there: inner.found.blocks(&self.current),
            can_replace: kind == Kind::OtherCopy && newer(&self.current, other.as_deref()),
            other_version: other,
            external_entry: inner.found.external_entry.clone(),
            bytes_done: done,
            bytes_total: total,
            bytes_needed: failure.and_then(|failure| failure.room).map(|(needed, _)| needed),
            bytes_free: failure.and_then(|failure| failure.room).map(|(_, free)| free),
            error_code: failure.map(|failure| failure.code.code()),
            error_folder: failure.and_then(|failure| failure.folder.as_deref()).map(text),
            prompt: kind == Kind::NotAdded && !inner.found.blocks(&self.current) && !inner.prompt.suppressed && !inner.prompt.snoozed(update::now_secs()),
            busy: !self.healthy.load(Ordering::SeqCst),
            just_added: inner.just_added,
            original_kept: inner.original_kept.as_deref().map(text),
        }
    }

    /// Tells the page, with `inner` still held: two moves are heard in the
    /// order they were made.
    fn told(&self, inner: &Inner) -> AppImageState {
        let state = self.said(inner);
        if let Some(tell) = self.tell.get() {
            tell(&state);
        }
        state
    }

    // ------------------------------------------------------------ add

    /// Begins the add, in the background: asked again while it goes on, it
    /// goes on. Refused with [`BUSY`] while the updater moves the same file or
    /// this version has not come up. Where there is nothing to add (it is
    /// there, another program's, or a copy no older than this one): as it is.
    /// Such a copy in no menu gets its entry, and is not touched.
    pub fn add(self: &Arc<Self>) -> Result<AppImageState, String> {
        let mut inner = lock(&self.inner);
        if matches!(inner.work, Work::Adding { .. } | Work::Restarting) {
            return Ok(self.said(&inner));
        }
        self.look(&mut inner);
        let takes = match inner.found.kind {
            Kind::NotAdded => true,
            Kind::OtherCopy => newer(&self.current, inner.found.other_version.as_deref()),
            Kind::RestartPending | Kind::Added | Kind::External => false,
        };
        if !takes {
            return Ok(self.told(&inner));
        }
        if !self.healthy.load(Ordering::SeqCst) {
            return Err(BUSY.into());
        }
        let held = self.updater.hold().ok_or(BUSY)?;
        let entry_only = inner.found.blocks(&self.current);
        let plan = Plan {
            entry_only,
            version: if entry_only { inner.found.other_version.clone() } else { Some(self.current.clone()) },
            there: self.places.canonical.symlink_metadata().ok().as_ref().map(Identity::of),
        };
        let total = self.running.metadata().map_or(0, |meta| meta.len());
        inner.work = Work::Adding { done: 0, total };
        inner.removed = None;
        let state = self.told(&inner);
        drop(inner);
        let service = self.clone();
        std::thread::spawn(move || service.adding(&plan, held));
        Ok(state)
    }

    fn adding(&self, plan: &Plan, held: Held) {
        let mut last = Instant::now();
        let put = self.put(plan, &mut |done| {
            if last.elapsed() < TELL_EVERY {
                return;
            }
            last = Instant::now();
            let mut inner = lock(&self.inner);
            if let Work::Adding { done: so_far, .. } = &mut inner.work {
                *so_far = done;
                self.told(&inner);
            }
        });
        let mut inner = lock(&self.inner);
        let done = put.is_ok();
        match put {
            Ok(()) => {
                inner.work = Work::Settled;
                self.look(&mut inner);
                // Where a copy was already, nothing opens again to say so.
                inner.just_added = matches!(inner.found.kind, Kind::Added | Kind::OtherCopy);
            }
            Err(failure) => {
                self.log(&failure.said);
                self.look(&mut inner);
                inner.work = Work::Failed(failure);
            }
        }
        // Once the updater knows which file to swap, and before the page hears: the restart it asks for next takes the
        // hold itself.
        drop(held);
        self.told(&inner);
        drop(inner);
        if done {
            self.refresh_menu();
        }
    }

    /// The copy, the icon and the entry, in that order; whatever fails, what
    /// was there is back.
    fn put(&self, plan: &Plan, told: &mut dyn FnMut(u64)) -> Result<(), Failure> {
        let places = &self.places;
        let entry = entry_text(places, plan.version.as_deref())?;
        let copies = !plan.entry_only && !places.is_canonical(&self.running);
        let source = if copies { Some(self.source()?) } else { None };
        let room = source.as_ref().map_or(SPARE, |meta| meta.len() + SPARE);
        let on = disk(places.bin());
        if let Some(free) = on.as_ref().map(|disk| disk.free).filter(|free| copies && *free < room) {
            return Err(Failure { room: Some((room, free)), ..Failure::new(Code::NoSpace, format!("{}: {free} of {room} bytes free", places.bin().display())) });
        }
        if copies && on.is_some_and(|disk| disk.noexec) {
            return Err(Failure::new(Code::StartFailed, format!("{} is on a disk that runs no programs", places.bin().display())));
        }
        let mut made = Vec::new();
        let done = (|| {
            for dir in [places.applications().as_path(), &places.data_home.join("icons")].into_iter().chain(copies.then(|| places.bin())) {
                make_dir(dir, &mut made)?;
            }
            crate::files_native::ensure_private_dir(&self.dir).map_err(|err| Failure::new(Code::Other, format!("{}: {err}", self.dir.display())))?;
            let copied = source.map(|meta| self.copy(&meta, room, told)).transpose()?;
            self.forget_last().map_err(|err| Failure::new(Code::Other, err))?;
            self.begin(plan, copied.is_some())?;
            self.commit(&entry, copied.as_ref()).inspect_err(|_| self.take_back())
        })();
        if done.is_err() {
            let _ = std::fs::remove_file(places.part());
            // Only those still empty go.
            for dir in made.iter().rev() {
                let _ = std::fs::remove_dir(dir);
            }
        }
        done
    }

    /// The AppImage to copy: the very file this program was started from.
    fn source(&self) -> Result<std::fs::Metadata, Failure> {
        let gone = |said: String| Failure::new(Code::SourceGone, format!("{}: {said}", self.running.display()));
        let meta = self.running.symlink_metadata().map_err(|err| gone(err.to_string()))?;
        if !meta.is_file() || self.identity != Some((meta.dev(), meta.ino())) {
            return Err(gone("another file is there now".into()));
        }
        Ok(meta)
    }

    /// Copies the running AppImage beside its new place, whole and checked:
    /// read again from the disk, it is what the original is.
    fn copy(&self, source: &std::fs::Metadata, room: u64, told: &mut dyn FnMut(u64)) -> Result<Pending, Failure> {
        let (from, to) = (&self.running, self.places.part());
        let read = |err: std::io::Error| Failure::new(if err.kind() == ErrorKind::NotFound { Code::SourceGone } else { Code::CopyFailed }, format!("{}: {err}", from.display()));
        let wrote = |err: std::io::Error| Failure::write(&to, room, &err);
        // One file from here on, whatever its path names meanwhile.
        let mut reader = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(from).map_err(read)?;
        let mut writer = update::create_private(&to).map_err(wrote)?;
        let mut buf = vec![0u8; CHUNK];
        let mut done = 0u64;
        loop {
            let n = reader.read(&mut buf).map_err(read)?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n]).map_err(wrote)?;
            done += n as u64;
            told(done);
        }
        writer.set_permissions(std::fs::Permissions::from_mode(0o755)).map_err(wrote)?;
        writer.sync_all().map_err(wrote)?;
        // Closed: a file still open to write cannot be run.
        drop(writer);
        let sha256 = sha256_file(&to).map_err(|err| Failure::new(Code::CopyFailed, err.to_string()))?;
        let pending = Pending {
            moves: self.places.mode(from) == MoveMode::Move,
            original_path: from.clone(),
            original_dir: from.parent().unwrap_or(from).to_path_buf(),
            dev: source.dev(),
            ino: source.ino(),
            size: source.len(),
            mtime_sec: source.mtime(),
            mtime_nsec: source.mtime_nsec(),
            uid: source.uid(),
            sha256,
        };
        std::io::Seek::rewind(&mut reader).map_err(read)?;
        let again = sha256_of(&reader).map_err(read)?;
        let read_from = reader.metadata().map_err(read)?;
        let same = read_from.dev() == pending.dev && pending.is_same(&read_from) && pending.is_same(&self.source()?);
        if done != source.len() || !same || again != pending.sha256 {
            return Err(Failure::new(Code::CopyFailed, format!("{} and its copy differ", from.display())));
        }
        Ok(pending)
    }

    /// Before an add changes anything, what an earlier one kept to go back to
    /// is let go: it stands from here on. [`PENDING_FILE`] goes last, and only
    /// once nothing is left to go back by: without it, [`Self::recover`] would
    /// take a finished add back.
    fn forget_last(&self) -> Result<(), String> {
        let undo = self.dir.join(UNDO);
        let let_go = |path: &Path| gone(path).map_err(|err| format!("{}: {err}", path.display()));
        if undo.symlink_metadata().is_ok() {
            let_go(&undo.join(JOURNAL_FILE))?;
            std::fs::remove_dir_all(&undo).map_err(|err| format!("{}: {err}", undo.display()))?;
        }
        let _ = gone(&self.places.previous());
        let_go(&self.dir.join(PENDING_FILE))
    }

    /// Keeps what there is, and says what is about to be done ([`Journal`]).
    fn begin(&self, plan: &Plan, copies: bool) -> Result<(), Failure> {
        let undo = self.dir.join(UNDO);
        let kept = |err: String| Failure::new(Code::Other, format!("{}: {err}", undo.display()));
        crate::files_native::ensure_private_dir(&undo).map_err(kept)?;
        let binary = match self.places.canonical.symlink_metadata() {
            _ if !copies => Placed::Kept,
            // Decided for the file that was there, and no other.
            there if there.as_ref().ok().map(Identity::of) != plan.there => return Err(Failure::new(Code::Other, format!("{} is another file now", self.places.canonical.display()))),
            Err(_) => Placed::New,
            Ok(meta) if meta.is_dir() => return Err(Failure::refused_by(self.places.bin(), format!("{} is a folder", self.places.canonical.display()))),
            Ok(_) => Placed::Replaced,
        };
        let keep = |path: &Path, name: &str, most: u64| keep(path, &undo.join(name), most).map_err(kept);
        let journal = Journal { binary, entry: keep(&self.places.entry(), "entry", ENTRY_MAX)?, icon: keep(&self.places.icon(), "icon", ICON_MAX)? };
        let said = serde_json::to_vec(&journal).map_err(|err| kept(err.to_string()))?;
        update::keep_private(&undo.join(JOURNAL_FILE), &said).map_err(|err| kept(err.to_string()))
    }

    fn commit(&self, entry: &str, copied: Option<&Pending>) -> Result<(), Failure> {
        let places = &self.places;
        let put = |path: &Path, bytes: &[u8]| write_shared(path, bytes).map_err(|err| Failure::write(path, SPARE, &err));
        if copied.is_some() {
            let moved = |from: &Path, to: &Path| std::fs::rename(from, to).map_err(|err| Failure::write(to, SPARE, &err));
            if places.canonical.symlink_metadata().is_ok() {
                moved(&places.canonical, &places.previous())?;
            }
            moved(&places.part(), &places.canonical)?;
            self.remember();
        }
        put(&places.icon(), &self.icon())?;
        put(&places.entry(), entry.as_bytes())?;
        match copied {
            // From here on the add stands, and is finished by the next start from the copy.
            Some(pending) => {
                let said = serde_json::to_vec(pending).map_err(|err| Failure::new(Code::Other, err.to_string()))?;
                update::keep_private(&self.dir.join(PENDING_FILE), &said).map_err(|err| Failure::new(Code::Other, err.to_string()))
            }
            None => {
                let _ = std::fs::remove_dir_all(self.dir.join(UNDO));
                Ok(())
            }
        }
    }

    /// Puts back what [`Journal`] says was there. Each step is as good done
    /// twice: Pill may have ended in the middle of it.
    fn take_back(&self) {
        let (places, undo) = (&self.places, self.dir.join(UNDO));
        let Some(journal) = read_json::<Journal>(&undo.join(JOURNAL_FILE)) else { return };
        let mut failed = Vec::new();
        let mut tried = |path: &Path, done: std::io::Result<()>| {
            if let Err(err) = done {
                failed.push(format!("{}: {err}", path.display()));
            }
        };
        let previous = places.previous();
        match journal.binary {
            Placed::New => tried(&places.canonical, gone(&places.canonical)),
            // Not moved aside yet, or back already: the one there is the one that was.
            Placed::Replaced if previous.symlink_metadata().is_err() => {}
            Placed::Replaced => tried(&places.canonical, std::fs::rename(&previous, &places.canonical)),
            Placed::Kept => {}
        }
        for (there, path, name) in [(journal.entry, places.entry(), "entry"), (journal.icon, places.icon(), "icon")] {
            let done = if there { put_back(&undo.join(name), &path) } else { gone(&path) };
            tried(&path, done);
        }
        let _ = std::fs::remove_file(self.dir.join(PENDING_FILE));
        let _ = std::fs::remove_dir_all(&undo);
        for line in failed {
            self.log(&format!("not put back: {line}"));
        }
        self.forget_gone();
    }

    /// At the start: what an add cut off in the middle left is taken back. Not
    /// the copy Pill runs from, which is whole: that one stands, once it has
    /// come up ([`Self::on_boot_healthy`]).
    fn recover(&self) {
        let _ = gone(&self.places.part());
        if self.placed().is_some_and(|binary| binary != Placed::Kept) && self.places.is_canonical(&self.running) {
            return;
        }
        if self.dir.join(UNDO).exists() && !self.dir.join(PENDING_FILE).exists() {
            self.take_back();
            let _ = std::fs::remove_dir_all(self.dir.join(UNDO));
        }
    }

    /// What the last add did to the file there, while it can be undone.
    fn placed(&self) -> Option<Placed> {
        read_json::<Journal>(&self.dir.join(UNDO).join(JOURNAL_FILE)).map(|journal| journal.binary)
    }

    /// The icon this AppImage carries, else the one the program was built with.
    fn icon(&self) -> Vec<u8> {
        let carried = self.mount.iter().flat_map(|mount| ["usr/share/icons/hicolor/256x256@2/apps/pill-desktop.png", ".DirIcon"].map(|name| mount.join(name)));
        for path in carried {
            // Whole and a picture: never a link to nothing, or another kind of file.
            let bytes = read_whole(&path, ICON_MAX).ok().flatten();
            if let Some(bytes) = bytes.filter(|bytes| bytes.starts_with(b"\x89PNG\r\n\x1a\n")) {
                return bytes;
            }
        }
        OWN_ICON.to_vec()
    }

    /// Has the desktop read its menu again, where it has the program for it:
    /// most see the new entry by themselves.
    fn refresh_menu(&self) {
        self.refresh_menu_as(std::env::vars_os(), std::env::current_exe().ok().as_deref());
    }

    /// [`Self::refresh_menu`], by the program the `PATH` of `vars` has
    /// for this one (`exe`).
    fn refresh_menu_as(&self, vars: impl IntoIterator<Item = (OsString, OsString)>, exe: Option<&Path>) {
        let Some(mut command) = crate::files_native::desktop_program("update-desktop-database", vars, exe) else { return };
        let _ = command.arg(self.places.applications()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }

    // ------------------------------------------------------------ restart

    /// Before Pill quits to open from the menu's file: `true` when it is to.
    pub fn ready_to_restart(&self) -> Result<(AppImageState, bool), String> {
        let mut inner = lock(&self.inner);
        if matches!(inner.work, Work::Adding { .. } | Work::Restarting) {
            return Ok((self.said(&inner), false));
        }
        self.look(&mut inner);
        if inner.found.kind != Kind::RestartPending {
            return Ok((self.told(&inner), false));
        }
        inner.held = Some(self.updater.hold().ok_or(BUSY)?);
        inner.work = Work::Restarting;
        Ok((self.told(&inner), true))
    }

    /// Whether Pill opens again after this quit through [`AppImageService::quitting`]:
    /// for the add, or for an update of the file it was added as. By the menu
    /// as it is now: with the entry gone since, Pill opens, and is updated,
    /// where it runs from.
    pub fn reopens(&self, for_update: bool) -> bool {
        let mut inner = lock(&self.inner);
        if matches!(inner.work, Work::Settled | Work::Failed(_)) {
            self.look(&mut inner);
        }
        matches!(inner.work, Work::Restarting) || (for_update && inner.found.kind == Kind::RestartPending)
    }

    /// As Pill ends. `reopen`: it opens from the menu's file once this process
    /// and `swap`, the updater's helper, have ended.
    pub fn quitting(&self, reopen: bool, swap: Option<u32>) {
        // A copy under way ends with this process, and leaves nothing.
        if matches!(lock(&self.inner).work, Work::Adding { .. }) {
            let _ = gone(&self.places.part());
        }
        if !reopen {
            return;
        }
        if let Err(err) = self.reopen_command(std::process::id(), swap, SWAP_TRIES).spawn() {
            self.log(&format!("could not start the helper that opens Pill again: {err}"));
            if let Err(err) = update::relaunch(&self.running) {
                self.log(&format!("Pill did not open again: {err}"));
            }
        }
    }

    fn reopen_command(&self, pid: u32, swap: Option<u32>, swap_tries: u32) -> Command {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(REOPEN_SCRIPT).arg("pill-reopen").arg(pid.to_string()).arg(swap.map(|pid| pid.to_string()).unwrap_or_default());
        command.args([&self.places.canonical, &self.running, &self.places.entry(), &self.places.icon(), &self.dir]);
        // With no word of what was there, nothing is taken back.
        command.arg(match self.placed() {
            Some(Placed::New) => "new",
            Some(Placed::Replaced) => "replaced",
            Some(Placed::Kept) | None => "",
        });
        command.arg(swap_tries.to_string());
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        update::leave_mount(&mut command, &self.places.canonical, std::env::vars_os(), std::env::current_exe().ok().as_deref());
        // Not ended with this one, by a Ctrl-C where Pill was started from a terminal.
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        command
    }

    // ------------------------------------------------------------ once it is up

    /// Once this version has come up (past an update's probation). Opened from
    /// the menu's file, an add is finished: the original goes, if it was a
    /// move. And at each such launch the entry says this version, with this
    /// version's icon: an update swaps the AppImage alone.
    pub fn on_boot_healthy(&self) {
        let mut inner = lock(&self.inner);
        self.look(&mut inner);
        if self.places.is_canonical(&self.running) {
            let added = inner.found.kind == Kind::Added;
            self.remember();
            let pending = self.pending();
            // Let go first: an add still there to be taken back is not one to delete the original for, nor to say again
            // at each launch.
            let stands = self.forget_last().inspect_err(|err| self.log(&format!("the last add is not finished: {err}"))).is_ok();
            if let Some(pending) = pending.filter(|_| added && stands) {
                if pending.moves && !self.drop_original(&pending) && pending.original_path.symlink_metadata().is_ok() {
                    inner.original_kept = Some(pending.original_dir);
                }
                inner.just_added = true;
            }
            if added {
                self.freshen();
            }
        }
        self.healthy.store(true, Ordering::SeqCst);
        self.told(&inner);
    }

    /// Deletes the file that was moved, if it is still the very one that was
    /// copied, in a folder things pass through, reached by no link.
    fn drop_original(&self, pending: &Pending) -> bool {
        self.unlink_original(pending).inspect_err(|err| self.log(&format!("{} stays: {err}", pending.original_path.display()))).is_ok()
    }

    /// Both the folder and the file are held open from the first look to the
    /// last: a path that names another one meanwhile leads nowhere else.
    fn unlink_original(&self, pending: &Pending) -> std::io::Result<()> {
        let path = &pending.original_path;
        let another = |what: &str| Err(std::io::Error::other(what.to_owned()));
        let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else { return another("it is no file's path") };
        let folder = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW).open(dir)?;
        let is = |meta: std::fs::Metadata| (meta.dev(), meta.ino());
        if path.canonicalize()? != *path || self.places.mode(path) != MoveMode::Move || is(dir.symlink_metadata()?) != is(folder.metadata()?) {
            return another("it is not in a folder things pass through");
        }
        let file = open_in(&folder, name)?;
        // SAFETY: it only answers this process's user.
        let own = pending.uid == unsafe { libc::geteuid() };
        let same = own && pending.is_same(&file.metadata()?) && sha256_of(&file)? == pending.sha256 && pending.is_same(&file.metadata()?);
        if !same || is(open_in(&folder, name)?.metadata()?) != is(file.metadata()?) {
            return another("it is not the file that was copied any more");
        }
        unlink_in(&folder, name)
    }

    fn freshen(&self) {
        let (entry, icon) = (self.places.entry(), self.places.icon());
        let write = |path: &Path, bytes: &[u8]| {
            // A link is someone's own arrangement: left as it is.
            if !path.is_symlink() {
                if let Err(err) = write_shared(path, bytes) {
                    self.log(&format!("{}: {err}", path.display()));
                }
            }
        };
        if let Some(text) = read_entry(&entry).and_then(|text| with_version(&text, &self.current)) {
            write(&entry, text.as_bytes());
        }
        let own = self.icon();
        if read_whole(&icon, ICON_MAX).ok().flatten().as_ref() != Some(&own) && icon.parent().is_some_and(|dir| std::fs::create_dir_all(dir).is_ok()) {
            write(&icon, &own);
        }
    }

    // ------------------------------------------------------------ remove, and the prompt

    /// Takes Pill out of the menu, and the prompt with it. The AppImage stays,
    /// and Pill goes on running.
    pub fn remove(&self) -> Result<AppImageState, String> {
        let mut inner = lock(&self.inner);
        if matches!(inner.work, Work::Adding { .. } | Work::Restarting) {
            return Err(BUSY.into());
        }
        self.look(&mut inner);
        if inner.found.kind != Kind::Added {
            return Ok(self.told(&inner));
        }
        let (entry, icon) = (self.places.entry(), self.places.icon());
        let failed = |path: &Path, err: std::io::Error| {
            self.log(&format!("{}: {err}", path.display()));
            Failure::write(path, 0, &err).code.code().to_owned()
        };
        let kept = read_whole(&entry, ENTRY_MAX).and_then(|kept| kept.ok_or_else(|| std::io::Error::other("no entry to keep"))).map_err(|err| failed(&entry, err))?;
        let kept_icon = read_whole(&icon, ICON_MAX).ok().flatten();
        // What stays there is told from an older one by this, once the entry no longer says it.
        self.remember();
        let was = inner.prompt.clone();
        self.keep_prompt(&mut inner, |prompt| prompt.suppressed = true)?;
        let gone_both = gone(&entry).map_err(|err| failed(&entry, err)).and_then(|()| gone(&icon).map_err(|err| failed(&icon, err)));
        if let Err(code) = gone_both {
            let _ = write_shared(&entry, &kept);
            let _ = self.keep_prompt(&mut inner, |prompt| *prompt = was);
            return Err(code);
        }
        inner.removed = Some((kept, kept_icon, was));
        inner.work = Work::Settled;
        self.look(&mut inner);
        let state = self.told(&inner);
        drop(inner);
        self.refresh_menu();
        Ok(state)
    }

    /// Puts back what [`AppImageService::remove`] took, once.
    pub fn undo_remove(&self) -> Result<AppImageState, String> {
        let mut inner = lock(&self.inner);
        if matches!(inner.work, Work::Adding { .. } | Work::Restarting) {
            return Err(BUSY.into());
        }
        let Some((entry, icon, prompt)) = inner.removed.clone() else { return Ok(self.told(&inner)) };
        let put = |path: PathBuf, bytes: &[u8]| {
            write_shared(&path, bytes).map_err(|err| {
                self.log(&format!("{}: {err}", path.display()));
                Failure::write(&path, 0, &err).code.code().to_owned()
            })
        };
        put(self.places.icon(), &icon.unwrap_or_else(|| self.icon()))?;
        put(self.places.entry(), &entry)?;
        inner.removed = None;
        self.keep_prompt(&mut inner, |was| *was = prompt)?;
        self.look(&mut inner);
        let state = self.told(&inner);
        drop(inner);
        self.refresh_menu();
        Ok(state)
    }

    fn keep_prompt(&self, inner: &mut Inner, change: impl FnOnce(&mut Prompt)) -> Result<(), String> {
        let mut prompt = inner.prompt.clone();
        change(&mut prompt);
        let kept = crate::files_native::ensure_private_dir(&self.dir)
            .and_then(|()| serde_json::to_vec(&prompt).map_err(|err| err.to_string()))
            .and_then(|said| update::keep_private(&self.dir.join(PROMPT_FILE), &said).map_err(|err| err.to_string()));
        // Closed for as long as Pill runs all the same.
        inner.prompt = prompt;
        kept.map_err(|err| {
            self.log(&format!("the prompt's answer was not kept: {err}"));
            Code::Other.code().to_owned()
        })
    }

    /// The prompt was closed: `later` (its ×) asks once more in a week, and is
    /// final the second time; `never` is final.
    pub fn dismiss(&self, mode: &str) -> Result<AppImageState, String> {
        self.dismiss_at(mode, update::now_secs())
    }

    fn dismiss_at(&self, mode: &str, now: u64) -> Result<AppImageState, String> {
        let mut inner = lock(&self.inner);
        match mode {
            "later" => self.keep_prompt(&mut inner, |prompt| prompt.closed(now))?,
            "never" => self.keep_prompt(&mut inner, |prompt| prompt.suppressed = true)?,
            _ => return Err("unknown_mode".into()),
        }
        Ok(self.told(&inner))
    }

    /// The page has said that Pill was added.
    pub fn ack_notice(&self) -> AppImageState {
        let mut inner = lock(&self.inner);
        inner.just_added = false;
        inner.original_kept = None;
        self.told(&inner)
    }
}

/// The helper that opens Pill from its new place: `sh -c <script> pill-reopen <pid> <swap pid> <canonical> <original> <entry> <icon> <state dir> <new|replaced> <swap tries>`.
///
/// It waits a minute at most for this process to end, touching nothing of one
/// that still runs, and then for the updater's swap of the same file, when
/// there is one ([`SWAP_TRIES`]). One that goes on longer has the file in hand:
/// nothing is touched, and the original is opened. A copy that ends at once with a failure (a disk that runs no
/// programs, a file it may not run) is taken back as [`AppImageService::take_back`]
/// does, that it did so is said in `failed`, and the original is opened: the
/// person is never left with no Pill. One that ends well has brought another
/// copy forward.
///
/// Its umask is the one Pill was started with, and stays so: Pill, its hub and
/// all that they run have it from here.
const REOPEN_SCRIPT: &str = r#"set -u
pid="$1" swap="$2" new="$3" original="$4" entry="$5" icon="$6" state="$7" placed="$8"
prev="$(dirname "$new")/.$(basename "$new").pill-prev"
old="$(dirname "$new")/.$(basename "$new").pill-old"
ended() {
  tries=0
  while kill -0 "$1" 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -le "$2" ] || return 1
    sleep 0.2
  done
}
original_opens() {
  [ -x "$original" ] && { "$original" </dev/null >/dev/null 2>&1 & }
}
ended "$pid" 300 || exit 1
if [ -n "$swap" ] && ! ended "$swap" "$9"; then
  original_opens
  exit 1
fi
"$new" </dev/null >/dev/null 2>&1 &
child=$!
code=0
tries=0
while [ "$tries" -lt 15 ]; do
  sleep 0.2
  tries=$((tries + 1))
  # One that has ended is still there, as `Z`, until it is waited for.
  case "$(sed -n 's/^State:[[:space:]]*//p' "/proc/$child/status" 2>/dev/null)" in
    '' | Z* | X*)
      wait "$child"
      code=$?
      break
      ;;
  esac
done
[ "$code" -ne 0 ] || exit 0
back() {
  rm -f "$2"
  if [ -L "$state/undo/$1" ]; then
    cp -P "$state/undo/$1" "$2"
  elif [ -f "$state/undo/$1" ]; then
    cp "$state/undo/$1" "$2" && chmod 644 "$2"
  fi
}
if [ -n "$placed" ]; then
  rm -rf "$old"
  if [ "$placed" = new ]; then
    rm -f "$new"
  elif [ -e "$prev" ] || [ -L "$prev" ]; then
    mv -f "$prev" "$new"
  fi
  back entry "$entry"
  back icon "$icon"
  rm -f "$state/pending-move.json"
  rm -rf "$state/undo"
fi
echo start_failed >"$state/failed"
original_opens
exit 1
"#;

/// How often, a fifth of a second apart, the helper asks whether the updater's
/// swap has ended: five minutes, for a build of hundreds of megabytes on a slow
/// disk.
const SWAP_TRIES: u32 = 1500;

/// Makes `dir` when it is not there, those made added to `made`, and sees that
/// it can be written to.
fn make_dir(dir: &Path, made: &mut Vec<PathBuf>) -> Result<(), Failure> {
    let missing: Vec<&Path> = dir.ancestors().take_while(|dir| dir.symlink_metadata().is_err()).collect();
    for dir in missing.into_iter().rev() {
        // Said of the folder that was wanted, not of the one above it.
        std::fs::create_dir(dir).map_err(|err| match Failure::write(dir, SPARE, &err) {
            full if full.code == Code::NoSpace => full,
            other => Failure::refused_by(dir, other.said),
        })?;
        made.push(dir.to_path_buf());
    }
    if !dir.is_dir() || !update::writable(dir) {
        return Err(Failure::refused_by(dir, format!("{} cannot be written to", dir.display())));
    }
    Ok(())
}

// ---------------------------------------------------------------- what the page may ask

/// Where the add stands, told the main window as it moves.
pub const STATE_EVENT: &str = "pill:appimage-state";

/// The page's commands: the main window's alone, on the hub's own origin.
pub const COMMANDS: &[&str] =
    &["pill_appimage_get_state", "pill_appimage_add", "pill_appimage_restart", "pill_appimage_remove", "pill_appimage_undo_remove", "pill_appimage_dismiss", "pill_appimage_ack_notice"];

/// The service, for the app's page in the main window and no other.
fn for_caller(window: &WebviewWindow, app: &AppHandle) -> Result<Arc<AppImageService>, String> {
    let shell = app.state::<crate::Shell>();
    let port = shell.workspace.port()?;
    let url: Url = window.url().map_err(|_| "no page".to_owned())?;
    if !crate::host_proof::is_allowed_caller(window.label(), &url, port) {
        return Err("not allowed".into());
    }
    shell.appimage.clone().ok_or_else(|| "not an AppImage".into())
}

/// `work` off the main thread: it reads the menu's folders.
async fn apart<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|_| "not done".to_owned())?
}

#[tauri::command]
pub async fn pill_appimage_get_state(window: WebviewWindow, app: AppHandle) -> Result<AppImageState, String> {
    let service = for_caller(&window, &app)?;
    apart(move || Ok(service.state())).await
}

#[tauri::command]
pub async fn pill_appimage_add(window: WebviewWindow, app: AppHandle) -> Result<AppImageState, String> {
    let service = for_caller(&window, &app)?;
    apart(move || service.add()).await
}

/// Quits as the updater's restart does (`update::pill_updater_restart`).
#[tauri::command]
pub async fn pill_appimage_restart(window: WebviewWindow, app: AppHandle) -> Result<AppImageState, String> {
    let service = for_caller(&window, &app)?;
    let (state, quit) = apart(move || service.ready_to_restart()).await?;
    if quit {
        crate::tray::quitting(&app);
        app.exit(0);
    }
    Ok(state)
}

#[tauri::command]
pub async fn pill_appimage_remove(window: WebviewWindow, app: AppHandle) -> Result<AppImageState, String> {
    let service = for_caller(&window, &app)?;
    apart(move || service.remove()).await
}

#[tauri::command]
pub async fn pill_appimage_undo_remove(window: WebviewWindow, app: AppHandle) -> Result<AppImageState, String> {
    let service = for_caller(&window, &app)?;
    apart(move || service.undo_remove()).await
}

/// `mode`: `later` or `never`.
#[tauri::command]
pub async fn pill_appimage_dismiss(window: WebviewWindow, app: AppHandle, mode: String) -> Result<AppImageState, String> {
    let service = for_caller(&window, &app)?;
    apart(move || service.dismiss(&mode)).await
}

#[tauri::command]
pub async fn pill_appimage_ack_notice(window: WebviewWindow, app: AppHandle) -> Result<AppImageState, String> {
    let service = for_caller(&window, &app)?;
    apart(move || Ok(service.ack_notice())).await
}

/// The IPC the page in the main window gets for this, and nothing else: the
/// commands above and hearing [`STATE_EVENT`], for exactly
/// `http://127.0.0.1:<port>`.
pub fn capability(port: u16) -> String {
    let mut permissions: Vec<String> = COMMANDS.iter().map(|c| format!("allow-{}", c.replace('_', "-"))).collect();
    permissions.push("core:event:allow-listen".into());
    permissions.push("core:event:allow-unlisten".into());
    serde_json::json!({
        "identifier": format!("appimage-{port}"),
        "description": "The app's page in the main window may add Pill's AppImage to the applications menu, and take it out.",
        "local": false,
        "remote": { "urls": [crate::script::origin(port)] },
        "windows": [MAIN],
        "permissions": permissions,
    })
    .to_string()
}

/// Gives the page these commands, once per port.
pub fn allow_ipc<R: Runtime>(app: &AppHandle<R>, port: u16) -> Result<(), String> {
    static ALLOWED: Mutex<Vec<u16>> = Mutex::new(Vec::new());
    let mut allowed = lock(&ALLOWED);
    if allowed.contains(&port) {
        return Ok(());
    }
    app.add_capability(capability(port)).map_err(|e| format!("the applications capability: {e}"))?;
    allowed.push(port);
    Ok(())
}

#[cfg(test)]
mod tests;
