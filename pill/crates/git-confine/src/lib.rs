//! Runs git in a folder someone else may write, running nothing it names.
//!
//! A repository's own `.git/config` can name programs git runs by itself:
//! `core.fsmonitor`, `core.hooksPath`, `filter.<any name>.clean`,
//! `diff.<any name>.textconv`, `gpg.program`, whatever an `[include]` brings
//! in, and more with each git release. An Isolated VM's guest writes the
//! thread's folder, `.git` included, and the machine outside it runs git
//! there. Naming the settings to turn off cannot hold: drivers have any name,
//! and the guest may write the file between a look at it and git's run.
//!
//! So git never opens that file. It keeps a repository's config in its
//! *common* folder, and `GIT_COMMON_DIR` says where that is. [`Confined`]
//! makes one of our own, out of the repository's reach: a `config` we write,
//! and links to the repository's `objects`, `refs` and the rest that is only
//! data. `HEAD` and the index are read from `GIT_DIR`, which stays the real
//! one, so what git writes lands in the repository.
//!
//! What still applies is the member's own (global and system) config: a
//! `git lfs install` there works as before. An attribute that names a driver
//! only the repository defines names nothing, and git leaves the file as is.
//! A few settings that say how files are read (line endings, file modes, the
//! object format) are carried over, each checked against the values it may
//! have ([`carried`]).
//!
//! The rest of a repository is checked before each run ([`contained`]): no
//! link in it leads out of it, it borrows no objects at all, and a `.git`
//! that leads elsewhere is believed only where that place, which its writer
//! does not write, names this folder back ([`find_repo`]). What is checked
//! can still be changed before git reads it; its config alone cannot matter.
//!
//! Submodules: `git status` and `git diff` start another git *in* each one,
//! which reads that one's own config. [`hold`] adds the options that keep
//! them from it. `git add` has no such option: leave no submodule in the
//! index it is given.

use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(all(unix, any(test, feature = "testing")))]
pub mod testing;

/// The most of a repository's config that is read.
const CONFIG_MOST: u64 = 1 << 20;

/// The most entries of a repository's own folders that are looked at, and how
/// deep: one with more is refused.
const ENTRIES_MOST: usize = 1_000_000;
const DEPTH_MOST: usize = 64;

/// Written in our config, over the member's own: none of these is wanted in a
/// run made for them in the background, and a relative path in one would be
/// looked for in the repository. (`core.hooksPath` is written beside them.)
///
/// Only what goes over the network is fetched: a remote's address is the
/// repository's word, and a folder's or a helper's (`fd::`, any `<name>::`)
/// would copy another repository of this machine's, or run a program. The
/// three known ones are named too, as the member's own config may allow one
/// by its name. (A caller that fetches a bundle of its own says so, `-c
/// protocol.file.allow=always`.)
///
/// `multiPackIndex`: that file (`objects/pack/multi-pack-index`) names the
/// packs it is of, and git opens each by its name, `../` and all: another
/// repository's of this machine. Unread, git takes the packs that are in the
/// folder, each by its own index. (Said here, not looked for in the file: it
/// may be written after a look at it.)
///
/// `lfs`: should the member's own Git LFS look for a file all the same
/// ([`Confined::env`] tells it not to), it asks no server `.lfsconfig` names.
const FIXED: &str = "\
[core]
\tfsmonitor = false
\tpager = cat
\tlogAllRefUpdates = false
\tmultiPackIndex = false
[diff]
\tsubmodule = short
[submodule]
\trecurse = false
[fetch]
\trecurseSubmodules = false
[protocol]
\tallow = never
[protocol \"file\"]
\tallow = never
[protocol \"ext\"]
\tallow = never
[protocol \"fd\"]
\tallow = never
[protocol \"https\"]
\tallow = always
[protocol \"http\"]
\tallow = always
[protocol \"ssh\"]
\tallow = always
[protocol \"git\"]
\tallow = always
[log]
\tshowSignature = false
[worktree]
\tuseRelativePaths = false
[lfs]
\turl = file:///dev/null/none
\tpushurl = file:///dev/null/none
\tskipDownloadErrors = true
[gc]
\tauto = 0
[maintenance]
\tauto = false
";

/// The remote a partial clone's missing objects are said to be promised by:
/// one that is nowhere.
const NO_REMOTE: &str = "pill-none";

/// Where a repository's parts are, found as git finds them but for
/// `core.worktree`, which is the repository's word and not believed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Repo {
    /// `HEAD` and the index (a linked worktree has its own).
    pub git_dir: PathBuf,
    /// Its objects, refs and config.
    pub common_dir: PathBuf,
    /// The folder its `.git` is in; none for a bare one.
    pub work_tree: Option<PathBuf>,
}

/// The repository `dir` is in, if any. Refused when its `.git` leads out of
/// the folder it is in to a repository that does not name that folder back:
/// whoever writes the folder may point it at any repository of this machine.
pub fn find_repo(dir: &Path) -> Result<Option<Repo>, String> {
    let dir = dir.canonicalize().map_err(|e| format!("{}: {e}", dir.display()))?;
    for at in dir.ancestors() {
        let dot_git = at.join(".git");
        if let Ok(meta) = std::fs::metadata(&dot_git) {
            let git_dir = if meta.is_file() { Some(gitfile(&dot_git)?) } else { Some(dot_git.clone()).filter(|p| is_git_dir(p)) };
            if let Some(git_dir) = git_dir {
                let git_dir = git_dir.canonicalize().map_err(|e| format!("{}: {e}", git_dir.display()))?;
                if !is_git_dir(&git_dir) {
                    return Err(format!("not a git repository: {}", git_dir.display()));
                }
                let repo = Repo { common_dir: common_of(&git_dir)?, git_dir, work_tree: Some(at.to_path_buf()) };
                if !repo.git_dir.starts_with(at) || !repo.common_dir.starts_with(at) {
                    names_back(&repo, at)?;
                }
                return Ok(Some(repo));
            }
        }
        if is_git_dir(at) {
            let common_dir = common_of(at)?;
            if !common_dir.starts_with(at) && at.parent() != Some(&common_dir.join("worktrees")) {
                return Err(format!("{}: its `commondir` leads to a repository it is not of ({})", at.display(), common_dir.display()));
            }
            return Ok(Some(Repo { common_dir, git_dir: at.to_path_buf(), work_tree: None }));
        }
    }
    Ok(None)
}

/// Whether the repository outside `at` that its `.git` leads to is one it is
/// a checkout of, by what is outside it alone: a linked worktree's, whose
/// record there names `at` (and which is the one noted beside `at` as it was
/// made, where the node noted it), or its superproject's own `modules`
/// (whose config must name `at` too: [`hold`] reads it).
fn names_back(repo: &Repo, at: &Path) -> Result<(), String> {
    let led = if repo.git_dir.starts_with(at) { &repo.common_dir } else { &repo.git_dir };
    let refused = |why: &str| Err(format!("{}: its `.git` leads to {}, {why}; git is not run there", at.display(), led.display()));
    let dot_git = at.join(".git");
    if !dot_git.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
        return refused("through a link or a `commondir`");
    }
    if repo.git_dir.parent() == Some(&repo.common_dir.join("worktrees")) {
        let back = small_file(&repo.git_dir.join("gitdir"), 64 << 10).ok().and_then(|named| path_in(&named, &repo.git_dir).canonicalize().ok());
        if back.as_deref() != Some(&*dot_git) {
            return refused("which does not name it back (a worktree that was moved? `git worktree repair` says so there)");
        }
        let pin = at.file_name().map(|name| {
            let mut pin = OsString::from(".");
            pin.push(name);
            pin.push(".git-common");
            at.with_file_name(pin)
        });
        if let Some(pin) = pin.filter(|pin| pin.symlink_metadata().is_ok()) {
            let noted = small_file(&pin, 64 << 10).ok().and_then(|noted| path_in(&noted, at).canonicalize().ok());
            if noted.as_deref() != Some(&*repo.common_dir) {
                return refused("not the repository its worktree was made from");
            }
        }
        return Ok(());
    }
    if repo.common_dir == repo.git_dir {
        let outer = at.parent().map_or(Ok(None), find_repo)?;
        if outer.is_some_and(|outer| [&outer.git_dir, &outer.common_dir].iter().any(|dir| repo.git_dir.starts_with(dir.join("modules")))) {
            return Ok(());
        }
    }
    refused("a repository it is not known to be a checkout of")
}

/// As git tells one: a `HEAD`, and `objects` and `refs` in its common folder.
fn is_git_dir(dir: &Path) -> bool {
    dir.join("HEAD").symlink_metadata().is_ok() && common_of(dir).is_ok_and(|common| common.join("objects").is_dir() && common.join("refs").is_dir())
}

/// A small file's bytes: never through a link, never a pipe or a device,
/// which would not end.
fn small_file(path: &Path, most: u64) -> std::io::Result<Vec<u8>> {
    let is = path.symlink_metadata()?;
    if !is.is_file() {
        return Err(std::io::Error::other("not a regular file"));
    }
    let mut open = std::fs::OpenOptions::new();
    open.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.custom_flags(O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        open.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = open.open(path)?;
    let opened = file.metadata()?;
    #[cfg(unix)]
    let same = {
        use std::os::unix::fs::MetadataExt;
        (is.dev(), is.ino()) == (opened.dev(), opened.ino())
    };
    #[cfg(not(unix))]
    let same = true;
    if !opened.is_file() || !same {
        return Err(std::io::Error::other("not a regular file"));
    }
    let mut bytes = Vec::new();
    file.take(most + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > most {
        return Err(std::io::Error::other("too large"));
    }
    Ok(bytes)
}

#[cfg(windows)]
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
#[cfg(any(target_os = "linux", target_os = "android"))]
const O_NONBLOCK: i32 = 0o4000;
#[cfg(all(unix, not(any(target_os = "linux", target_os = "android"))))]
const O_NONBLOCK: i32 = 0x0004;

/// A path one of git's own small files holds, against the folder `base`.
fn path_in(bytes: &[u8], base: &Path) -> PathBuf {
    let end = bytes.iter().rposition(|b| !matches!(b, b'\n' | b'\r')).map_or(0, |at| at + 1);
    #[cfg(unix)]
    let path = {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(OsStr::from_bytes(&bytes[..end]))
    };
    #[cfg(not(unix))]
    let path = PathBuf::from(String::from_utf8_lossy(&bytes[..end]).into_owned());
    base.join(path)
}

fn gitfile(file: &Path) -> Result<PathBuf, String> {
    let bytes = small_file(file, 64 << 10).map_err(|e| format!("{}: {e}", file.display()))?;
    let named = bytes.strip_prefix(b"gitdir: ").ok_or_else(|| format!("not a git repository: {} names none", file.display()))?;
    Ok(path_in(named, file.parent().unwrap_or(Path::new("/"))))
}

fn common_of(git_dir: &Path) -> Result<PathBuf, String> {
    let file = git_dir.join("commondir");
    match small_file(&file, 64 << 10) {
        Ok(bytes) => path_in(&bytes, git_dir).canonicalize().map_err(|e| format!("{}: {e}", file.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(git_dir.to_path_buf()),
        Err(e) => Err(format!("{}: {e}", file.display())),
    }
}

/// Refuses a repository some part of which is not in it: git reads and writes
/// through a link as if what it leads to were there.
fn contained(repo: &Repo) -> Result<(), String> {
    let out = |at: &Path, why: &str| Err(format!("{} {why}, so git is not run there", at.display()));
    let unread = |at: &Path, e: std::io::Error| format!("{}: {e}", at.display());
    let inside = |led: &Path| led.starts_with(&repo.common_dir) || led.starts_with(&repo.git_dir);
    // A link to a file of its own is one git may have made (an old `HEAD`).
    let to_own_file = |at: &Path| at.canonicalize().is_ok_and(|led| inside(&led) && led.is_file());
    let mut bases = vec![&repo.common_dir];
    if repo.git_dir != repo.common_dir {
        bases.push(&repo.git_dir);
    }
    // Every folder of it is looked through, whatever its name: git reads more
    // of them than it is given links to (a rebase's, a merge's), and a disk
    // that ignores case (a Mac's, Windows's) opens `REFS` as `refs`.
    let mut looked = 0usize;
    let mut folders: Vec<(PathBuf, usize, bool)> = bases.into_iter().map(|base| (base.clone(), 0, false)).collect();
    while let Some((folder, depth, no_links)) = folders.pop() {
        for entry in std::fs::read_dir(&folder).map_err(|e| unread(&folder, e))? {
            let entry = entry.map_err(|e| unread(&folder, e))?;
            let at = entry.path();
            let kind = entry.file_type().map_err(|e| unread(&at, e))?;
            looked += 1;
            if looked > ENTRIES_MOST || depth > DEPTH_MOST {
                return Err(format!("{} holds too much to be looked through, so git is not run there", repo.common_dir.display()));
            }
            let named = |name: &str| depth == 0 && entry.file_name().eq_ignore_ascii_case(name);
            // Its hooks are not run; a submodule's own git folder is looked
            // through when git is run in that one.
            if named("hooks") || (named("modules") && kind.is_dir()) {
                continue;
            }
            if kind.is_dir() {
                folders.push((at, depth + 1, no_links || named("logs") || named("worktrees")));
            } else if kind.is_symlink() {
                if no_links || !to_own_file(&at) {
                    return out(&at, "is a link that leads out of its repository");
                }
            } else if !kind.is_file() && !is_socket(&kind) {
                // (A pipe is waited on for ever. git's own file watcher
                // leaves a socket there.)
                return out(&at, "is not a regular file");
            }
        }
    }
    // Objects borrowed from another repository are that one's. None may be
    // borrowed from a folder of its own either: git goes on to what that one
    // borrows, `git fetch` starts a git in it that reads its config, and
    // which folder a line leads to is git's and the disk's to say, not ours.
    // (A line is taken whole, a `\r` at its end too, as git takes it.)
    let info = repo.common_dir.join("objects").join("info");
    for name in ["alternates", "http-alternates"] {
        let alternates = info.join(name);
        let borrowed = match small_file(&alternates, CONFIG_MOST) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(unread(&alternates, e)),
        };
        if borrowed.split(|b| *b == b'\n').any(|line| !line.is_empty() && !line.starts_with(b"#")) {
            return out(&alternates, "borrows objects from another folder");
        }
    }
    Ok(())
}

#[cfg(unix)]
fn is_socket(kind: &std::fs::FileType) -> bool {
    std::os::unix::fs::FileTypeExt::is_socket(kind)
}
#[cfg(not(unix))]
fn is_socket(_kind: &std::fs::FileType) -> bool {
    false
}

/// A setting carried over from the repository, as it is written in ours;
/// none for any other, or a value it does not have. Each says how to read
/// data. None may ever name a program, a file or an address.
fn carried(key: &str, value: Option<&str>) -> Option<(&'static str, &'static str, String)> {
    // `key` with no `=` is true, as git reads it.
    let value = value.unwrap_or("true").to_ascii_lowercase();
    let flag = match value.as_str() {
        "true" | "yes" | "on" | "1" => Some("true"),
        "" | "false" | "no" | "off" | "0" => Some("false"),
        _ => None,
    };
    let one_of = |all: &[&'static str]| all.iter().copied().find(|v| *v == value);
    let (section, name, value) = match key {
        "core.filemode" => ("core", "filemode", flag),
        "core.symlinks" => ("core", "symlinks", flag),
        "core.ignorecase" => ("core", "ignorecase", flag),
        "core.precomposeunicode" => ("core", "precomposeunicode", flag),
        "core.longpaths" => ("core", "longpaths", flag),
        "core.trustctime" => ("core", "trustctime", flag),
        "core.checkstat" => ("core", "checkstat", one_of(&["default", "minimal"])),
        "core.autocrlf" => ("core", "autocrlf", flag.or(one_of(&["input"]))),
        "core.eol" => ("core", "eol", one_of(&["lf", "crlf", "native"])),
        "core.safecrlf" => ("core", "safecrlf", flag.or(one_of(&["warn"]))),
        "core.sparsecheckout" => ("core", "sparsecheckout", flag),
        "core.sparsecheckoutcone" => ("core", "sparsecheckoutcone", flag),
        "index.sparse" => ("index", "sparse", flag),
        "extensions.objectformat" => ("extensions", "objectformat", one_of(&["sha1", "sha256"])),
        "extensions.refstorage" => ("extensions", "refstorage", one_of(&["files", "reftable"])),
        _ => return None,
    };
    value.map(|value| (section, name, value.to_owned()))
}

/// What a repository's config says beside [`carried`], for the commands that
/// ask it. Each is a name or an address git would use only to fetch or push
/// with; none is given to a run that does not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Asks<'a> {
    Nothing,
    /// Which remote's branch each branch follows.
    Upstreams,
    /// That, and where each remote is.
    Remotes,
    /// One setting, to say it.
    Key(&'a str),
}

impl Asks<'_> {
    fn of(self, key: &str) -> bool {
        let Some((section, rest)) = key.split_once('.') else { return false };
        // Said in our config, an include would be followed.
        if matches!(section, "include" | "includeif") {
            return false;
        }
        let named = rest.rsplit_once('.');
        let upstream = match (section, named) {
            ("branch", Some((_, name))) => matches!(name, "remote" | "merge" | "pushremote" | "rebase"),
            ("remote", Some((remote, name))) => remote != NO_REMOTE && name == "fetch",
            _ => false,
        };
        match self {
            Asks::Nothing => false,
            Asks::Upstreams => upstream,
            Asks::Remotes => upstream || (section == "remote" && named.is_some_and(|(remote, name)| remote != NO_REMOTE && matches!(name, "url" | "pushurl" | "prune" | "tagopt"))),
            // (Section and name are in lower case as git lists them.)
            Asks::Key(asked) => {
                let lower = |key: &str| match (key.find('.'), key.rfind('.')) {
                    (Some(first), Some(last)) => format!("{}{}{}", key[..first].to_ascii_lowercase(), &key[first..last], key[last..].to_ascii_lowercase()),
                    _ => key.to_owned(),
                };
                lower(asked) == key
            }
        }
    }
}

/// `key = value` as a config file says it; none when it cannot, or with a
/// character in it that no name or address has. git would keep a line break
/// within its quotes, but what git runs reads its config too: Git LFS, to
/// 3.8.0, takes each line of a value for a setting (CVE-2026-105802), and
/// what is in our config for the member's word.
fn written(key: &str, value: &str) -> Option<String> {
    let (section, rest) = key.split_once('.')?;
    let (named, name) = rest.rsplit_once('.').map_or((None, rest), |(named, name)| (Some(named), name));
    let plain = |word: &str| !word.is_empty() && word.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if !plain(section) || !plain(name) || named.unwrap_or_default().chars().chain(value.chars()).any(char::is_control) {
        return None;
    }
    let escaped = |text: &str| text.replace('\\', "\\\\").replace('"', "\\\"");
    let named = named.map(|named| format!(" \"{}\"", escaped(named))).unwrap_or_default();
    Some(format!("[{section}{named}]\n\t{name} = \"{}\"\n", escaped(value)))
}

/// git's `config` run on one file by itself, from our own folder `at` and in
/// no repository.
fn config_command(git: &Path, at: &Path) -> Command {
    let mut command = Command::new(git);
    quiet(&mut command);
    for var in REPOSITORY_VARS {
        command.env_remove(var);
    }
    command.arg("config").current_dir(at).env("GIT_CEILING_DIRECTORIES", plain(at.parent().unwrap_or(at)));
    command.env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_PAGER", "cat").env("GIT_TERMINAL_PROMPT", "0");
    command
}

type Settings = Vec<(String, Option<String>)>;

/// The settings a config file holds (`key`, `value`), its includes left
/// unread. git parses it, given its bytes: it opens nothing itself.
fn settings(git: &Path, at: &Path, file: &Path) -> Result<Settings, String> {
    let said = |e: &dyn std::fmt::Display| format!("the repository's config could not be read ({}): {e}", file.display());
    let bytes = match small_file(file, CONFIG_MOST) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(said(&e)),
    };
    let mut command = config_command(git, at);
    command.args(["--file", "-", "--no-includes", "--null", "--list"]);
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| said(&e))?;
    let mut stdin = child.stdin.take();
    let writer = std::thread::spawn(move || {
        if let Some(stdin) = stdin.as_mut() {
            let _ = stdin.write_all(&bytes);
        }
    });
    let out = child.wait_with_output().map_err(|e| said(&e))?;
    let _ = writer.join();
    if !out.status.success() {
        return Err(said(&String::from_utf8_lossy(&out.stderr).trim()));
    }
    let entries = out.stdout.split(|b| *b == 0).filter(|entry| !entry.is_empty());
    Ok(entries
        .map(|entry| {
            let entry = String::from_utf8_lossy(entry);
            match entry.split_once('\n') {
                Some((key, value)) => (key.to_owned(), Some(value.to_owned())),
                None => (entry.into_owned(), None),
            }
        })
        .collect())
}

/// The last value of `key`, as git takes it.
fn setting<'a>(read: &'a [(String, Option<String>)], key: &str) -> Option<&'a str> {
    read.iter().rev().find(|(named, _)| named == key).map(|(_, value)| value.as_deref().unwrap_or("true"))
}

fn is_true(value: Option<&str>) -> bool {
    value.is_some_and(|value| !matches!(value.to_ascii_lowercase().as_str(), "false" | "no" | "off" | "0" | ""))
}

/// The config git is given in the repository's stead.
fn own_config(read: &[(String, Option<String>)], of_worktree: &[(String, Option<String>)], bare: bool, asks: Asks<'_>, own: &Path) -> String {
    let mut kept: Vec<(&str, &str, String)> = Vec::new();
    let sparse = of_worktree.iter().filter(|(key, _)| key.starts_with("core.sparse") || key == "index.sparse");
    for (key, value) in read.iter().chain(sparse) {
        if let Some(entry) = carried(key, value.as_deref()) {
            // The last one said wins.
            kept.retain(|(section, name, _)| (*section, *name) != (entry.0, entry.1));
            kept.push(entry);
        }
    }
    // A partial clone's missing objects are not a broken repository. Named
    // as one that promised them, though none can be asked: its remote is
    // nowhere.
    let partial = read.iter().any(|(key, _)| key == "extensions.partialclone" || (key.starts_with("remote.") && key.ends_with(".promisor")));
    let version = u8::from(partial || kept.iter().any(|(section, ..)| *section == "extensions"));
    let mut text = format!("[core]\n\trepositoryformatversion = {version}\n\tbare = {bare}\n");
    for (section, name, value) in &kept {
        text.push_str(&format!("[{section}]\n\t{name} = {value}\n"));
    }
    for (key, value) in read.iter().filter(|(key, _)| asks.of(key)) {
        text.push_str(&written(key, value.as_deref().unwrap_or("true")).unwrap_or_default());
    }
    text.push_str(FIXED);
    // A folder that is not there, on any system, nor can be made (what it
    // would be in is a file: Git LFS puts its hooks in one it can make).
    text.push_str(&written("core.hooksPath", &plain(&own.join("config").join("none")).to_string_lossy()).unwrap_or_default());
    if partial {
        text.push_str(&format!("[extensions]\n\tpartialclone = {NO_REMOTE}\n[remote \"{NO_REMOTE}\"]\n\turl = file:///dev/null/none\n\tpromisor = true\n"));
    }
    text
}

/// What says which repository git is in: never the caller's own.
const REPOSITORY_VARS: &[&str] = &["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_NAMESPACE", "GIT_PREFIX"];

#[cfg(windows)]
fn quiet(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x0800_0000);
}
#[cfg(not(windows))]
fn quiet(_command: &mut Command) {}

/// A path as other programs take it: without the `\\\\?\\` Windows puts before
/// one it resolved, which git does not read.
#[cfg(windows)]
fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{share}"));
    }
    text.strip_prefix(r"\\?\").map_or_else(|| path.to_path_buf(), PathBuf::from)
}
#[cfg(not(windows))]
fn plain(path: &Path) -> PathBuf {
    path.to_path_buf()
}

/// A name no one else can tell beforehand.
fn unguessed() -> String {
    use std::hash::{BuildHasher, Hasher};
    let word = || std::collections::hash_map::RandomState::new().build_hasher().finish();
    format!("{:016x}{:016x}", word(), word())
}

/// A folder of our own, gone with its guard.
#[derive(Debug)]
struct Private(PathBuf);

impl Private {
    fn make() -> Result<Private, String> {
        let base = std::env::temp_dir();
        let base = base.canonicalize().map_err(|e| format!("{}: {e}", base.display()))?;
        let at = base.join(format!("pill-git-{}", unguessed()));
        #[cfg(unix)]
        let builder = {
            use std::os::unix::fs::DirBuilderExt;
            let mut builder = std::fs::DirBuilder::new();
            builder.mode(0o700);
            builder
        };
        #[cfg(not(unix))]
        let builder = std::fs::DirBuilder::new();
        // Made anew, never one already there.
        builder.create(&at).map_err(|e| format!("{}: {e}", at.display()))?;
        Ok(Private(at))
    }
}

impl Drop for Private {
    fn drop(&mut self) {
        // The links go, never what they lead to.
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Folders of a repository's common folder that hold only data.
const DIRS: &[&str] = &["objects", "refs", "logs", "info", "worktrees", "reftable", "lfs"];
/// Files of it that do, which git may write anew.
const FILES: &[&str] = &["packed-refs", "shallow"];

#[cfg(unix)]
fn link(to: &Path, at: &Path, _dir: bool) -> std::io::Result<()> {
    std::os::unix::fs::symlink(to, at)
}

/// Links need a right most Windows accounts lack: a junction for a folder,
/// a copy for a file ([`Confined::settle`] brings a changed one back).
#[cfg(windows)]
fn link(to: &Path, at: &Path, dir: bool) -> std::io::Result<()> {
    if dir {
        return junction(to, at);
    }
    match small_file(to, COPIED_MOST) {
        Ok(bytes) => std::fs::write(at, bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// The most of a file that is copied (a repository's `packed-refs`).
#[cfg(windows)]
const COPIED_MOST: u64 = 256 << 20;

/// A junction at `at` to the folder `to`, made by the system itself: a path is
/// never a word of a command line, whose `&` or `%` would be read.
#[cfg(windows)]
fn junction(to: &Path, at: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
    #[link(name = "kernel32")]
    extern "system" {
        fn DeviceIoControl(device: *mut core::ffi::c_void, code: u32, input: *const core::ffi::c_void, input_len: u32, output: *mut core::ffi::c_void, output_len: u32, returned: *mut u32, overlapped: *mut core::ffi::c_void) -> i32;
    }
    let target: Vec<u16> = plain(to).as_os_str().encode_wide().collect();
    let point = mount_point(&target).ok_or_else(|| std::io::Error::other("a junction leads to a folder of this machine's own drives alone"))?;
    std::fs::create_dir(at)?;
    let made = (|| {
        let folder = std::fs::OpenOptions::new().write(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(at)?;
        let mut returned = 0u32;
        // SAFETY: `folder` is open across the call; `point` is read for its
        // own length; nothing is asked back, and the call is not overlapped.
        let done = unsafe { DeviceIoControl(folder.as_raw_handle().cast(), FSCTL_SET_REPARSE_POINT, point.as_ptr().cast(), point.len() as u32, std::ptr::null_mut(), 0, &mut returned, std::ptr::null_mut()) };
        if done == 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
    })();
    if made.is_err() {
        let _ = std::fs::remove_dir(at);
    }
    made
}

/// What a junction to `target` (`C:\\…`, in UTF-16) holds: a
/// `REPARSE_DATA_BUFFER` of a mount point. None for any other path, or one
/// too long for it.
#[cfg(any(windows, test))]
fn mount_point(target: &[u16]) -> Option<Vec<u8>> {
    const MOUNT_POINT: u32 = 0xA000_0003;
    let ascii = |at: usize, is: fn(&u8) -> bool| target.get(at).and_then(|unit| u8::try_from(*unit).ok()).is_some_and(|b| is(&b));
    if !(ascii(0, u8::is_ascii_alphabetic) && ascii(1, |b| *b == b':') && ascii(2, |b| *b == b'\\')) || target.contains(&0) {
        return None;
    }
    let real: Vec<u16> = r"\??\".encode_utf16().chain(target.iter().copied()).collect();
    let (real_len, shown_len) = (real.len() * 2, target.len() * 2);
    // The four lengths, then each name and its NUL.
    let data = 8 + real_len + 2 + shown_len + 2;
    // MAXIMUM_REPARSE_DATA_BUFFER_SIZE.
    if 8 + data > 16 * 1024 {
        return None;
    }
    let mut out = MOUNT_POINT.to_le_bytes().to_vec();
    for number in [data, 0, 0, real_len, real_len + 2, shown_len] {
        out.extend((number as u16).to_le_bytes());
    }
    for unit in real.iter().chain(&[0]).chain(target).chain(&[0]) {
        out.extend(unit.to_le_bytes());
    }
    Some(out)
}

/// One run of git in a repository whose config is not read.
#[derive(Debug)]
struct Confined {
    git: PathBuf,
    repo: Repo,
    /// Gone last. Named so that git tells a main worktree from it: it is the
    /// `.git` of the folder it is in.
    outer: Private,
    own: PathBuf,
    /// The files that are copies, not links (Windows), as they were.
    copied: Vec<(&'static str, Option<Vec<u8>>)>,
    /// Our config as it was given, for what git changed in it.
    config: String,
    /// Where a worktree is to be made.
    adds: Option<PathBuf>,
}

impl Confined {
    /// For a run in `dir`, by the git at `git` (which reads the settings
    /// that are carried over). None when it is in no repository.
    fn open(git: &Path, dir: &Path, asks: Asks<'_>, adds: Option<PathBuf>) -> Result<Option<Confined>, String> {
        let Some(repo) = find_repo(dir)? else { return Ok(None) };
        contained(&repo)?;
        let outer = Private::make()?;
        let own = outer.0.join(".git");
        std::fs::create_dir(&own).map_err(|e| format!("{}: {e}", own.display()))?;
        // Somewhere whoever writes the repository could reach: the config
        // would be theirs again.
        if own.starts_with(repo.work_tree.as_deref().unwrap_or(&repo.git_dir)) || own.starts_with(&repo.common_dir) {
            return Err(format!("git is not run in {}: this machine's temporary folder is inside it", dir.display()));
        }
        let read = settings(git, &outer.0, &repo.common_dir.join("config"))?;
        let linked = repo.git_dir != repo.common_dir;
        // Its word on where its working tree is may be any folder of this
        // machine. (A linked worktree's is never asked, by git either.)
        if let (Some(work_tree), false) = (&repo.work_tree, linked) {
            let said = setting(&read, "core.worktree").map(|said| repo.git_dir.join(said));
            let is_own = said.as_ref().map(|said| said.canonicalize().is_ok_and(|said| said == *work_tree));
            if is_own == Some(false) || (is_own.is_none() && !repo.git_dir.starts_with(work_tree)) {
                let said = said.map_or_else(|| "nowhere".to_owned(), |said| said.display().to_string());
                return Err(format!("{} says its working tree is elsewhere ({said})", work_tree.display()));
            }
        }
        let of_worktree = if is_true(setting(&read, "extensions.worktreeconfig")) { settings(git, &outer.0, &repo.git_dir.join("config.worktree"))? } else { Vec::new() };
        let failed = |name: &str, e: std::io::Error| format!("git's own folder could not be made ({name}): {e}");
        let bare = repo.work_tree.is_none() || (linked && is_true(setting(&read, "core.bare")));
        let config = own_config(&read, &of_worktree, bare, asks, &own);
        std::fs::write(own.join("config"), &config).map_err(|e| failed("config", e))?;
        if adds.is_some() {
            match std::fs::create_dir(repo.common_dir.join("worktrees")) {
                Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(failed("worktrees", e)),
                _ => {}
            }
        }
        for name in DIRS {
            let to = repo.common_dir.join(name);
            if to.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
                link(&to, &own.join(name), true).map_err(|e| failed(name, e))?;
            }
        }
        for name in ["HEAD"].iter().chain(FILES) {
            link(&repo.common_dir.join(name), &own.join(name), false).map_err(|e| failed(name, e))?;
        }
        let copied = if cfg!(windows) { FILES.iter().map(|name| (*name, std::fs::read(own.join(name)).ok())).collect() } else { Vec::new() };
        Ok(Some(Confined { git: git.to_path_buf(), repo, outer, own, copied, config, adds }))
    }

    fn env(&self) -> Vec<(&'static str, Option<OsString>)> {
        let mut env: Vec<(&'static str, Option<OsString>)> = REPOSITORY_VARS.iter().map(|var| (*var, None)).collect();
        // In no working tree (a bare one, or a repository's own `.git`), git
        // takes the folder it is run in for one unless told otherwise: it
        // reads `core.bare` in no config a `GIT_COMMON_DIR` is given for.
        if self.repo.work_tree.is_none() {
            env.push(("GIT_IMPLICIT_WORK_TREE", Some("0".into())));
        }
        env.extend([
            ("GIT_DIR", Some(plain(&self.repo.git_dir).into())),
            ("GIT_COMMON_DIR", Some(plain(&self.own).into())),
            ("GIT_WORK_TREE", self.repo.work_tree.as_deref().map(|at| plain(at).into())),
            ("GIT_NO_LAZY_FETCH", Some("1".into())),
            ("GIT_TERMINAL_PROMPT", Some("0".into())),
            ("GIT_EDITOR", Some("true".into())),
            ("GIT_PAGER", Some("cat".into())),
            // The member's own Git LFS leaves every file the pointer it is,
            // those whose content is here too. To look for one that is not, it
            // may run a program `.lfsconfig` names (to 3.8.0, by a key ending
            // in `.access`: CVE-2026-105803).
            ("GIT_LFS_SKIP_SMUDGE", Some("1".into())),
        ]);
        env
    }

    /// Once git has ended: what it wrote in place of a link (it removes
    /// `shallow` rather than empty it) is brought to the repository, as are
    /// the branches it changed in the config and the worktree it made. A
    /// file git left as it was is not touched.
    fn settle(&self) -> Result<(), String> {
        for name in FILES {
            let ours = self.own.join(name);
            let now = match ours.symlink_metadata() {
                Ok(meta) if meta.file_type().is_symlink() => continue,
                Ok(_) => Some(std::fs::read(&ours).map_err(|e| format!("{}: {e}", ours.display()))?),
                Err(_) => None,
            };
            if self.copied.iter().any(|(copied, before)| copied == name && *before == now) {
                continue;
            }
            self.replace(name, now.as_deref())?;
        }
        self.settle_branches()?;
        self.adds.as_deref().map_or(Ok(()), |at| self.settle_worktree(at))
    }

    /// The repository's file `name` is `now`, or gone. As git does it: made
    /// anew (never through a link that is there), then put in its place.
    fn replace(&self, name: &str, now: Option<&[u8]>) -> Result<(), String> {
        let real = self.repo.common_dir.join(name);
        let failed = |e: std::io::Error| format!("{}: {e}", real.display());
        let Some(now) = now else {
            return match std::fs::remove_file(&real) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(failed(e)),
                _ => Ok(()),
            };
        };
        put(&self.repo.common_dir.join(format!("{name}.lock")), &real, now).map_err(failed)
    }

    /// A branch renamed or removed, or one that follows a remote's: git says
    /// so in the config it was given, which is ours.
    fn settle_branches(&self) -> Result<(), String> {
        let ours = self.own.join("config");
        if std::fs::read(&ours).is_ok_and(|now| now == self.config.as_bytes()) {
            return Ok(());
        }
        let before = self.outer.0.join("before");
        std::fs::write(&before, &self.config).map_err(|e| format!("{}: {e}", before.display()))?;
        let branches = |file: &Path| -> Result<Vec<(String, Settings)>, String> {
            let mut all: Vec<(String, Settings)> = Vec::new();
            for (key, value) in settings(&self.git, &self.outer.0, file)? {
                let Some((branch, _)) = key.strip_prefix("branch.").and_then(|rest| rest.rsplit_once('.')) else { continue };
                match all.iter_mut().find(|(named, _)| named == branch) {
                    Some((_, of)) => of.push((key, value)),
                    None => all.push((branch.to_owned(), vec![(key, value)])),
                }
            }
            Ok(all)
        };
        let (was, is) = (branches(&before)?, branches(&ours)?);
        let gone: Vec<&String> = was.iter().map(|(named, _)| named).filter(|named| !is.iter().any(|(now, _)| now == *named)).collect();
        let changed: Vec<&(String, Settings)> = is.iter().filter(|now| !was.contains(now)).collect();
        if gone.is_empty() && changed.is_empty() {
            return Ok(());
        }
        // On a copy of theirs, put back whole.
        let real = self.repo.common_dir.join("config");
        let theirs = self.outer.0.join("theirs");
        let bytes = small_file(&real, CONFIG_MOST).map_err(|e| format!("{}: {e}", real.display()))?;
        std::fs::write(&theirs, bytes).map_err(|e| format!("{}: {e}", theirs.display()))?;
        let edit = |args: &[&str]| {
            let _ = config_command(&self.git, &self.outer.0).arg("--file").arg(plain(&theirs)).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
        };
        if let ([gone], [(now, _)]) = (&gone[..], &changed[..]) {
            edit(&["--rename-section", &format!("branch.{gone}"), &format!("branch.{now}")]);
        } else {
            for gone in &gone {
                edit(&["--remove-section", &format!("branch.{gone}")]);
            }
            for (key, value) in changed.iter().flat_map(|(_, of)| of) {
                edit(&["--replace-all", key, value.as_deref().unwrap_or("true")]);
            }
        }
        let edited = std::fs::read(&theirs).map_err(|e| format!("{}: {e}", theirs.display()))?;
        self.replace("config", Some(&edited))
    }

    /// `git worktree add` names the new worktree's git folder, in its `.git`
    /// file, by the way it went there: through ours. Named by its own path:
    /// only that worktree's, and only where its record names it back.
    fn settle_worktree(&self, at: &Path) -> Result<(), String> {
        let Some(at) = at.parent().and_then(|parent| parent.canonicalize().ok()).zip(at.file_name()).map(|(parent, name)| parent.join(name)) else { return Ok(()) };
        let dot_git = at.join(".git");
        if !at.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
            return Ok(());
        }
        let Ok(led) = gitfile(&dot_git) else { return Ok(()) };
        let Some(name) = led.strip_prefix(self.own.join("worktrees")).or_else(|_| led.strip_prefix(plain(&self.own).join("worktrees"))).ok().filter(|rest| rest.components().count() == 1) else { return Ok(()) };
        let admin = self.repo.common_dir.join("worktrees").join(name);
        let back = small_file(&admin.join("gitdir"), 64 << 10).ok().and_then(|named| path_in(&named, &admin).canonicalize().ok());
        if !admin.symlink_metadata().is_ok_and(|meta| meta.is_dir()) || back != dot_git.canonicalize().ok() {
            return Err(format!("{}: git's record of it is not its own", at.display()));
        }
        let mut line = OsString::from("gitdir: ");
        line.push(plain(&admin));
        line.push("\n");
        put(&at.join(format!(".git.pill-{}", unguessed())), &dot_git, line.as_encoded_bytes()).map_err(|e| format!("{}: {e}", dot_git.display()))
    }

    /// What git wrote, the paths of our folder in it the repository's again.
    fn named(&self, text: &[u8]) -> Vec<u8> {
        let main = match self.repo.common_dir.file_name() {
            Some(name) if name == ".git" => self.repo.common_dir.parent().unwrap_or(&self.repo.common_dir),
            _ => &self.repo.common_dir,
        };
        let mut text = text.to_vec();
        for (ours, theirs) in [(&*self.own, &*self.repo.common_dir), (&*self.outer.0, main)] {
            let (ours, theirs) = (plain(ours), plain(theirs));
            text = replaced(&text, ours.as_os_str().as_encoded_bytes(), theirs.as_os_str().as_encoded_bytes());
            if cfg!(windows) {
                let slashed = |path: &Path| path.to_string_lossy().replace('\\', "/");
                text = replaced(&text, slashed(&ours).as_bytes(), slashed(&theirs).as_bytes());
            }
        }
        text
    }
}

fn replaced(text: &[u8], from: &[u8], to: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.windows(from.len()).position(|window| window == from) {
        out.extend_from_slice(&rest[..at]);
        out.extend_from_slice(to);
        rest = &rest[at + from.len()..];
    }
    out.extend_from_slice(rest);
    out
}

/// `bytes` at `real`, written as `beside` first: made anew, never through a
/// link, and closed before it is moved (Windows moves no open file).
fn put(beside: &Path, real: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(beside)?;
    let written = file.write_all(bytes);
    if let Ok(meta) = real.symlink_metadata() {
        if meta.is_file() {
            let _ = file.set_permissions(meta.permissions());
        }
    }
    drop(file);
    let put = written.and_then(|()| std::fs::rename(beside, real));
    if put.is_err() {
        let _ = std::fs::remove_file(beside);
    }
    put
}

/// Where git's command is in `args`, after git's own options.
pub fn command_at<S: AsRef<OsStr>>(args: &[S]) -> Option<usize> {
    let mut at = 0;
    while let Some(arg) = args.get(at) {
        match arg.as_ref().to_str() {
            Some("-c" | "-C" | "--git-dir" | "--work-tree" | "--namespace" | "--shallow-file" | "--exec-path") => at += 2,
            Some(option) if option.starts_with('-') => at += 1,
            _ => return Some(at),
        }
    }
    None
}

/// `args` with the options that keep git from what a submodule's config and
/// the member's own diff programs name; refused where they say which
/// repository to be in, or take one of those options back.
fn guarded<S: AsRef<OsStr>>(args: &[S], at: usize) -> Result<Vec<OsString>, String> {
    let word = |arg: &S| arg.as_ref().to_str().unwrap_or_default().to_owned();
    let refused = |arg: &str| Err(format!("git is not run with {arg} there"));
    for arg in args[..at].iter().map(word) {
        let name = arg.split('=').next().unwrap_or_default();
        if arg.starts_with("-C") || ["--git-dir", "--work-tree", "--namespace", "--exec-path", "--bare", "--config-env"].contains(&name) {
            return refused(&arg);
        }
    }
    let command = args.get(at).map(word).unwrap_or_default();
    for arg in args.iter().skip(at + 1).map(word).take_while(|arg| arg != "--") {
        let (name, value) = arg.split_once('=').map_or((arg.as_str(), None), |(name, value)| (name, Some(value)));
        // git takes a long option by any beginning of it that is its alone.
        let short_for = |option: &str, least: usize| name.len() >= least && option.starts_with(name);
        let takes_back = short_for("--ext-diff", "--ext".len()) || short_for("--textconv", "--textc".len()) || (short_for("--ignore-submodules", "--ignore-su".len()) && !matches!(value, None | Some("all" | "dirty"))) || (short_for("--submodule", "--sub".len()) && value != Some("short")) || (command == "cat-file" && name.starts_with("--filt"));
        if takes_back {
            return refused(&arg);
        }
    }
    let more: &[&str] = match command.as_str() {
        "diff" | "diff-index" | "diff-files" | "diff-tree" | "show" | "log" | "whatchanged" => &["--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty"],
        "status" => &["--ignore-submodules=dirty"],
        _ => &[],
    };
    let mut out: Vec<OsString> = args.iter().map(|arg| arg.as_ref().to_owned()).collect();
    let after = (at + 1).min(out.len());
    out.splice(after..after, more.iter().map(OsString::from));
    Ok(out)
}

/// A git command as it is to be run in a folder someone else may write. Kept
/// until git has ended, then [`Held::finish`]ed, whether it succeeded or not
/// (dropped before that, it is finished then, unsaid).
#[derive(Debug)]
pub struct Held {
    pub args: Vec<OsString>,
    /// Set over the caller's own; one with no value is taken away. A
    /// `GIT_INDEX_FILE` or `GIT_OBJECT_DIRECTORY` of the caller's own is set
    /// after them.
    pub env: Vec<(&'static str, Option<OsString>)>,
    confined: Option<Confined>,
    /// Its answer names folders.
    says_where: bool,
    finished: AtomicBool,
}

/// `args` (git's own options, a command and its arguments) for the git at
/// `git`, run in `dir`: without the config of the repository `dir` is in, if
/// any. Refused where that repository is not whole in itself ([`find_repo`],
/// [`contained`]). Blocking, for a few milliseconds.
///
/// `config` is only asked one setting (`--get`), and is answered without the
/// repository's includes.
pub fn hold<S: AsRef<OsStr>>(git: &Path, dir: &Path, args: &[S]) -> Result<Held, String> {
    let word = |at: usize| args.get(at).and_then(|arg| arg.as_ref().to_str());
    let at = command_at(args).unwrap_or(args.len());
    let command = word(at).unwrap_or_default();
    let held = |args: Vec<OsString>, env, confined| Held { args, env, confined, says_where: ["rev-parse", "worktree"].contains(&command), finished: AtomicBool::new(false) };
    // (These two make a repository, by the member's own config.)
    if ["init", "clone"].contains(&command) {
        return Ok(held(args.iter().map(|arg| arg.as_ref().to_owned()).collect(), Vec::new(), None));
    }
    let args = &guarded(args, at)?[..];
    let word = |at: usize| args.get(at).and_then(|arg| arg.to_str());
    let asks = match command {
        "remote" | "fetch" => Asks::Remotes,
        "config" => match (at + 1..args.len()).filter(|at| !matches!(word(*at), Some("--no-includes" | "--local"))).collect::<Vec<_>>()[..] {
            [get, key] if word(get) == Some("--get") => Asks::Key(word(key).unwrap_or_default()),
            _ => return Err("git config is only asked one setting there".into()),
        },
        "branch" | "checkout" | "switch" | "worktree" => Asks::Upstreams,
        _ if args.iter().any(|arg| arg.as_encoded_bytes().windows(2).any(|two| two == b"@{")) => Asks::Upstreams,
        _ => Asks::Nothing,
    };
    let adds = (command == "worktree" && word(at + 1) == Some("add")).then(|| {
        let mut rest = args[at + 2..].iter();
        while let Some(arg) = rest.next() {
            match arg.to_str() {
                Some("-b" | "-B" | "--reason") => drop(rest.next()),
                Some("--") => return rest.next().map(|at| dir.join(at)),
                Some(option) if option.starts_with('-') => {}
                _ => return Some(dir.join(arg)),
            }
        }
        None
    });
    Ok(match Confined::open(git, dir, asks, adds.flatten())? {
        Some(confined) => held(args.to_vec(), confined.env(), Some(confined)),
        // In none: said by git, which finds none made since either.
        None => held(args.to_vec(), vec![("GIT_DIR", Some("/dev/null/none".into()))], None),
    })
}

impl Held {
    /// Gives `command` its arguments and variables.
    pub fn apply(&self, command: &mut Command) {
        command.args(&self.args);
        for (var, value) in &self.env {
            match value {
                Some(value) => command.env(var, value),
                None => command.env_remove(var),
            };
        }
    }

    /// Once git has ended: what it wrote is put in its place. Its words,
    /// about the repository again.
    pub fn finish(&self, said: &str) -> Result<String, String> {
        let Some(confined) = &self.confined else { return Ok(said.to_owned()) };
        if !self.finished.swap(true, Ordering::AcqRel) {
            confined.settle()?;
        }
        Ok(String::from_utf8_lossy(&confined.named(said.as_bytes())).into_owned())
    }

    /// Its answer, about the repository again where it is asked of a folder.
    pub fn answer(&self, out: Vec<u8>) -> Vec<u8> {
        match &self.confined {
            Some(confined) if self.says_where => confined.named(&out),
            _ => out,
        }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        // git was ended, or its caller stopped waiting: a worktree it made
        // must not be left naming a folder that goes now.
        if let (Some(confined), false) = (&self.confined, *self.finished.get_mut()) {
            let _ = confined.settle();
        }
    }
}

#[cfg(test)]
mod tests;
