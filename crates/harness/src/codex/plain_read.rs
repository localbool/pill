//! Which command approvals are plain reads, let through without asking.
//!
//! Under `untrusted` Codex 0.179 asks before every command no exec-policy
//! rule matches, a plain `cat` too. A rule that allows one also takes it out
//! of the sandbox, so none is written: Codex keeps asking, and in Supervised
//! and auto-accept edits the driver answers yes to what it knows only reads
//! the workspace. Anything it is not sure of is asked, as before.
//!
//! **The sandbox is not counted on.** A model may ask to leave it
//! (`sandbox_permissions: "require_escalated"`) and, giving no
//! `justification`, send the very same request as for an ordinary command:
//! Codex says nothing of it (0.179.0 and 0.180.0), and yes runs the command
//! with no sandbox. (A `prefix_rule` shows only where it would allow every
//! command of a pipeline; Codex drops any other unsaid.) So whatever passes must be harmless with
//! none, and is held to the workspace here:
//!
//! - its words ([`PlainRead::of`]): commands, flags and shell syntax known
//!   not to write, run a program, follow a link or print the environment. No
//!   flag that names a file passes at all;
//! - its files ([`PlainRead::stays_in`]): each word that may name one leads,
//!   links followed, into the workspace, and so does all a pattern may match;
//! - its programs ([`Workspace::program`]): none the workspace could hold, by
//!   a `PATH` with a folder of it or one named from wherever a command runs;
//! - its repositories ([`GitRead`]): wholly inside the workspace, or a
//!   worktree there of the one repository the host vouches for
//!   ([`VOUCHED_GIT_DIR_ENV`]), no link in their `.git`, their own
//!   configuration holding only settings known to run nothing, all read by
//!   the very `git` of the command, as the run would start it
//!   ([`RunContext`]).
//!
//! In a worktree vouched for, a `git` read reaches the whole repository, as
//! in an ordinary checkout of it: every branch (other worktrees' among them),
//! the stashes, and the remotes with whatever their addresses hold.
//!
//! What is checked can change before the command runs. An edit any Codex
//! session of this process makes is held apart from `git`, wherever it is
//! ([`EditFence`]). One by another harness, another process or the person is
//! not; a git folder vouched for has more such writers, as the repository's
//! other checkouts and the host write to it too. Nor is a login shell's
//! profile read: one may still change `PATH`. And `git status`, `diff` and
//! `describe` may refresh the file times kept in `.git/index`: Codex runs the
//! command as asked, without `GIT_OPTIONAL_LOCKS=0`. No hook runs for it, and
//! nothing else is written.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::fs;

use super::edits;
use crate::process::{Command, Stdio};

/// Where a shell, or a command named by its path, may live: folders the
/// system or its package manager owns, never the workspace.
const BIN_DIRS: [&str; 5] = [
    "/bin/",
    "/usr/bin/",
    "/usr/local/bin/",
    "/opt/homebrew/bin/",
    "/run/current-system/sw/bin/",
];

/// What a command approval says in Codex 0.179. A field not named here may be
/// a permission a later release asks for, so one that is set is asked.
const KNOWN_FIELDS: &str = "kind threadId turnId itemId startedAtMs approvalId environmentId reason \
    networkApprovalContext command cwd commandActions additionalPermissions \
    proposedExecpolicyAmendment proposedNetworkPolicyAmendments availableDecisions";

/// How long checking a command's files and repositories, or an edit's files,
/// may take.
pub(super) const CHECK: Duration = Duration::from_secs(5);

/// How many files a pattern's folders may hold and still be looked through.
const PATTERN_FILES: usize = 10_000;

/// How many files a repository's `.git` may hold, and how deep, and still be
/// looked through. (A clone packs its objects: most hold a few hundred.)
const GIT_FILES: usize = 200_000;
const GIT_DEPTH: usize = 64;

/// The host's mark (in [`zeron_proto::RunRequest::env`]) naming the git folder
/// (`--git-common-dir`, whole) of the repository it made the run's worktree
/// from: outside the workspace, and still one a `git` read there may read
/// ([`RunContext::vouches_for`]). The host says it from its own records, never
/// from what the worktree's `.git` says: whoever writes the worktree may point
/// that at any repository. Read by this driver alone; never reaches the child
/// ([`crate::DRIVER_MARKS`]).
pub const VOUCHED_GIT_DIR_ENV: &str = "ZERON_VOUCHED_GIT_DIR";

/// The most a worktree's record of where it is may hold.
const RECORD_BYTES: u64 = 64 << 10;

/// What the run's own commands start from, for looking at a repository with
/// the same `git`, the same personal configuration and the same machine.
/// (A login shell's profile may still change them for the command.)
pub(super) struct RunContext {
    /// The app-server's program.
    executable: PathBuf,
    /// The run's own variables ([`zeron_proto::RunRequest::env`]).
    env: BTreeMap<String, String>,
}

impl RunContext {
    pub(super) fn new(executable: &Path, env: &BTreeMap<String, String>) -> Self {
        Self {
            executable: executable.to_owned(),
            env: env.clone(),
        }
    }

    /// Whether the run's commands see this machine's files and settings. In
    /// an Isolated VM they see the workspace alone, and settings and programs
    /// that cannot be looked at from here. The host says so by `PILL_VM`, or
    /// by naming the program it starts the harness with; a spawn hook has to
    /// say that it starts what it is given on this machine.
    fn is_here(&self) -> bool {
        crate::process::spawns_on_this_machine()
            && !self.env.keys().any(|name| {
                ["PILL_VM", "CODEX_EXECUTABLE"]
                    .iter()
                    .any(|mark| name.eq_ignore_ascii_case(mark))
            })
    }

    /// Whether the worktree at `top`, its `.git` leading out of the workspace
    /// to `git_dir` and `common_dir`, is one of the repository the host
    /// vouches for: that very git folder, one of its own `worktrees`, and by
    /// git's record there the worktree at `top` and no other. (All three with
    /// their links followed.)
    async fn vouches_for(&self, top: &Path, git_dir: &Path, common_dir: &Path) -> bool {
        let Some(vouched) = self.env.get(VOUCHED_GIT_DIR_ENV).map(Path::new) else {
            return false;
        };
        let is_vouched = vouched.is_absolute()
            && fs::canonicalize(vouched)
                .await
                .is_ok_and(|vouched| vouched == common_dir);
        if !is_vouched || git_dir.parent() != Some(&common_dir.join("worktrees")) {
            return false;
        }
        let record = git_dir.join("gitdir");
        let read = tokio::task::spawn_blocking(move || read_record(&record));
        let Ok(Ok(named)) = read.await else {
            return false;
        };
        // From the folder it is in, where it is not whole.
        fs::canonicalize(git_dir.join(named.trim_end_matches(['\n', '\r'])))
            .await
            .is_ok_and(|dot_git| dot_git == top.join(".git"))
    }

    /// `program` started as the app-server is, and so its commands: its PATH
    /// and variables, and through the host's spawn hook.
    fn command(&self, program: &OsStr) -> Command {
        let mut command = Command::new(program);
        let ahead = crate::path_ahead(&self.env);
        crate::compose_child_path_ahead(&mut command, &self.executable, &ahead);
        crate::apply_run_env(&mut command, &self.env);
        command
    }

    /// The `PATH` its commands start with, if they have one.
    fn path(&self) -> Option<OsString> {
        let command = self.command(OsStr::new("git"));
        let mut set = command.as_std().get_envs();
        match set.find(|(name, _)| *name == "PATH") {
            Some((_, path)) => path.map(OsStr::to_owned),
            None => std::env::var_os("PATH"),
        }
    }

    /// The person's home, as this process and as the run's commands know it.
    fn homes(&self) -> Vec<PathBuf> {
        let own = std::env::var_os("HOME").map(PathBuf::from);
        own.into_iter()
            .chain(self.env.get("HOME").map(PathBuf::from))
            .collect()
    }
}

/// A command that only reads, as far as its words say.
#[derive(Debug, Default)]
pub(super) struct PlainRead {
    cwd: PathBuf,
    /// Each program it runs, as it names it.
    programs: Vec<String>,
    files: Vec<Named>,
    git: Vec<GitRead>,
}

/// A word that may name a file.
#[derive(Debug)]
struct Named {
    /// The folder it is named from.
    from: PathBuf,
    path: String,
    glob: bool,
    /// A folder will not do: the command would follow the links in it.
    file: bool,
}

/// A `git` command that reads the repository of `dir`.
#[derive(Debug)]
struct GitRead {
    /// As the command names it: `git`, or a path to one.
    program: String,
    /// Where the command runs.
    cwd: PathBuf,
    /// Where `git` does, by its `-C`.
    dir: PathBuf,
    /// It compares the working tree: it refreshes the index (which has a
    /// hook) and looks into submodules (which have their own configuration).
    worktree: bool,
}

/// One word of a command, as the shell would pass it on.
#[derive(Debug, Default)]
struct Word {
    text: String,
    /// It has an unquoted `*`, `?`, `[` or `^` (a pattern for a `zsh` set up
    /// so): one word may become many.
    glob: bool,
}

impl Word {
    fn literal(text: &str) -> Self {
        Self {
            text: text.to_owned(),
            glob: false,
        }
    }

    /// A file's name could make this word a flag.
    fn may_become_flag(&self) -> bool {
        self.glob && matches!(self.text.chars().next(), Some('*' | '?' | '[' | '^' | '-'))
    }
}

impl PlainRead {
    /// The plain read an `item/commandExecution/requestApproval` asks for,
    /// or `None`: it asks for more than to run a command as the mode runs
    /// it, or the command is not known to only read. Where it reads is for
    /// [`Self::stays_in`].
    pub(super) fn of(params: &Value) -> Option<Self> {
        if !cfg!(unix) || asks_for_more(params) {
            return None;
        }
        let argv = match &params["command"] {
            Value::String(command) => match <[_; 1]>::try_from(stages(command)?) {
                Ok([argv]) => argv,
                Err(_) => return None,
            },
            Value::Array(words) => words
                .iter()
                .map(|word| word.as_str().map(Word::literal))
                .collect::<Option<_>>()?,
            _ => return None,
        };
        let wrapped = match argv.as_slice() {
            [shell, flag, script]
                if is_shell(&shell.text) && matches!(flag.text.as_str(), "-c" | "-lc") =>
            {
                Some(stages(&script.text)?)
            }
            _ => None,
        };
        let shell = wrapped.is_some().then(|| argv[0].text.clone());
        // What Codex offers to always allow is the first command no rule
        // matched, so a pipeline's first alone, or the shell's whole argv
        // where it could not tell them apart (0.179.0, `exec_policy.rs:
        // 1036-1044`). Any other prefix is one the model gave, which it may
        // only do to escalate. This catches those Codex passes on, not every
        // escalation: hence nothing here counts on the sandbox.
        let amendment = &params["proposedExecpolicyAmendment"];
        let first = wrapped.as_ref().and_then(|stages| stages.first());
        let is_codex_own =
            is_words(amendment, &argv) || first.is_some_and(|first| is_words(amendment, first));
        if !amendment.is_null() && !is_codex_own {
            return None;
        }
        let mut read = Self {
            cwd: PathBuf::from(params["cwd"].as_str()?),
            programs: shell.into_iter().collect(),
            ..Self::default()
        };
        for stage in &wrapped.unwrap_or_else(|| vec![argv]) {
            read.stage(stage)?;
        }
        Some(read)
    }

    /// Whether it has a `git` command, for the [`EditFence`].
    pub(super) fn has_git(&self) -> bool {
        !self.git.is_empty()
    }

    /// Whether all it reads is in the workspace `root`, and no repository it
    /// reads has it run a program.
    pub(super) async fn stays_in(&self, root: &str, run: &RunContext) -> bool {
        if self.has_git() && !run.is_here() {
            return false;
        }
        let check = async {
            let Some(workspace) = Workspace::of(root, &run.homes()).await else {
                return false;
            };
            if !self.cwd.is_absolute() || !workspace.holds(&self.cwd, "").await {
                return false;
            }
            let Some(path) = run.path() else {
                return false;
            };
            let Some(folders) = workspace.folders_of(&path).await else {
                return false;
            };
            for program in &self.programs {
                // One that is not there runs nothing.
                if workspace.program(program, &folders).await.is_err() {
                    return false;
                }
            }
            for file in &self.files {
                if !workspace.holds_named(file).await {
                    return false;
                }
            }
            for git in &self.git {
                if !git.stays_in(&workspace, &folders, run).await {
                    return false;
                }
            }
            true
        };
        tokio::time::timeout(CHECK, check).await.unwrap_or(false)
    }

    /// Adds one command of the pipeline, or `None` when it is not known to
    /// only read.
    fn stage(&mut self, stage: &[Word]) -> Option<()> {
        let (command, args) = stage.split_first()?;
        if command.glob || args.iter().any(Word::may_become_flag) {
            return None;
        }
        let name = BIN_DIRS
            .iter()
            .find_map(|dir| command.text.strip_prefix(dir))
            .unwrap_or(&command.text);
        self.programs.push(command.text.clone());
        let mut from = self.cwd.clone();
        let files = match name {
            // These open no word of theirs. The shell still looks up a
            // pattern's.
            "echo" | "true" | "false" => patterns(args),
            // Some shells evaluate a number as arithmetic, which runs a
            // substitution kept from the shell by quotes.
            "printf" if args.first()?.text.starts_with('-') || may_substitute(args) => return None,
            "printf" => patterns(args),
            "basename" | "dirname" | "tr" => {
                flags_of(name)?.parse(args)?;
                patterns(args)
            }
            "test" | "[" => test_words(args)?,
            "xxd" => xxd_words(args)?,
            "find" => find_words(args)?,
            "sed" => sed_words(args)?,
            // A second file is written.
            "uniq" => {
                let given = UNIQ.parse(args)?;
                if given.operands.len() > 1 || given.operands.iter().any(|file| file.glob) {
                    return None;
                }
                given.words()
            }
            "git" => {
                let (git, words) = git(&command.text, args, &self.cwd)?;
                from.clone_from(&git.dir);
                self.git.push(git);
                words
            }
            _ => flags_of(name)?.parse(args)?.words(),
        };
        self.files.extend(files.into_iter().map(|word| Named {
            from: from.clone(),
            path: word.text.clone(),
            glob: word.glob,
            file: name == "diff",
        }));
        Some(())
    }
}

fn patterns(args: &[Word]) -> Vec<&Word> {
    args.iter().filter(|word| word.glob).collect()
}

fn may_substitute(args: &[Word]) -> bool {
    args.iter()
        .any(|word| word.text.contains(['$', '`', '(', '<', '>']))
}

/// Whether a command approval is for more than running the command as the
/// mode runs it: a retry out of the sandbox, a rule's own prompt or a stated
/// reason to escalate, permissions, network, input to a terminal, another
/// machine; or one that cannot be answered with a plain yes.
fn asks_for_more(params: &Value) -> bool {
    let set = |field: &str| !params[field].is_null();
    let other_than = |field: &str, usual: &str| set(field) && params[field] != usual;
    let Some(fields) = params.as_object() else {
        return true;
    };
    set("approvalId")
        || set("reason")
        || set("additionalPermissions")
        || set("networkApprovalContext")
        || set("proposedNetworkPolicyAmendments")
        || other_than("kind", "command")
        || other_than("environmentId", "local")
        || (set("availableDecisions")
            && !params["availableDecisions"]
                .as_array()
                .is_some_and(|decisions| decisions.iter().any(|decision| decision == "accept")))
        || fields
            .iter()
            .any(|(field, value)| !value.is_null() && !lists(KNOWN_FIELDS, field))
}

fn is_words(said: &Value, words: &[Word]) -> bool {
    said.as_array().is_some_and(|said| {
        said.len() == words.len()
            && said
                .iter()
                .zip(words)
                .all(|(said, word)| *said == word.text.as_str())
    })
}

fn is_shell(path: &str) -> bool {
    BIN_DIRS.iter().any(|dir| {
        path.strip_prefix(dir)
            .is_some_and(|name| matches!(name, "sh" | "bash" | "zsh"))
    })
}

/// `script` as the commands of one pipeline, each as its words, or `None`
/// for anything `sh`, `bash` or `zsh` could read as more than that:
/// redirections, substitutions, expansions, lists, groups, comments.
fn stages(script: &str) -> Option<Vec<Vec<Word>>> {
    if script.chars().any(|c| c.is_control() && c != '\t') {
        return None;
    }
    let mut stages = vec![Vec::new()];
    let mut word: Option<Word> = None;
    let mut chars = script.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            ' ' | '\t' => stages.last_mut()?.extend(word.take()),
            '|' => {
                stages.last_mut()?.extend(word.take());
                if stages.last()?.is_empty() {
                    return None;
                }
                stages.push(Vec::new());
            }
            '\'' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '\'' => break,
                        c => word.text.push(c),
                    }
                }
            }
            '"' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '"' => break,
                        '\\' => match chars.next()? {
                            c @ ('$' | '`' | '"' | '\\') => word.text.push(c),
                            c => word.text.extend(['\\', c]),
                        },
                        '`' => return None,
                        // A `$` that names nothing: a pattern's end.
                        '$' if !matches!(chars.peek(), Some('"' | ' ' | '|')) => return None,
                        c => word.text.push(c),
                    }
                }
            }
            '\\' => {
                let c = chars.next().filter(char::is_ascii)?;
                word.get_or_insert_default().text.push(c);
            }
            // `#` starts a comment, or for a `zsh` set up so repeats what is
            // before it, no times too.
            '$' | '`' | '&' | ';' | '<' | '>' | '(' | ')' | '{' | '}' | '#' => return None,
            // `=cat` is the path of `cat` for `zsh`.
            '=' if word.is_none() => return None,
            // The `[` command, or a pattern.
            '[' if word.is_none() && matches!(chars.peek(), None | Some(' ' | '\t' | '|')) => {
                word = Some(Word::literal("["))
            }
            '*' | '?' | '[' => {
                let word = word.get_or_insert_default();
                word.glob = true;
                word.text.push(c);
            }
            // A blank in some locale splits a word where none shows.
            c if !c.is_ascii() => return None,
            // Somebody's home, at a word's start or where it reads as a
            // variable's value: `x=~/a`. (`HEAD~2` is not.)
            '~' if word
                .as_ref()
                .is_none_or(|word| word.text.ends_with(['=', ':'])) =>
            {
                return None;
            }
            c => {
                let word = word.get_or_insert_default();
                word.glob |= c == '^';
                word.text.push(c);
            }
        }
    }
    let last = stages.last_mut()?;
    last.extend(word.take());
    (!last.is_empty()).then_some(stages)
}

/// The path with `.` and `..` worked out by its words alone.
fn normal(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            part => out.push(part),
        }
    }
    out
}

/// The run's own folder: where a plain read may read, and an edit may be made
/// unasked ([`edits`]).
pub(super) struct Workspace {
    /// Links followed.
    root: PathBuf,
    /// As the run names it.
    named: PathBuf,
}

/// Where a path leads, its links followed: its nearest folder that is there
/// (or the file itself), and what of it is not there yet.
pub(super) struct Place {
    real: PathBuf,
    rest: PathBuf,
}

impl Place {
    pub(super) fn is_in(&self, workspace: &Workspace) -> bool {
        self.real.starts_with(&workspace.root)
    }

    pub(super) fn path(&self) -> PathBuf {
        // Joined to nothing, a path gets a `/` at its end.
        if self.rest.as_os_str().is_empty() {
            self.real.clone()
        } else {
            self.real.join(&self.rest)
        }
    }
}

impl Workspace {
    /// The folder `root`, or `None` when there is nothing to hold a read or an
    /// edit to: no whole path to a folder, the whole disk, or what the kernel
    /// answers rather than files.
    pub(super) async fn at(root: &str) -> Option<Self> {
        let named = PathBuf::from(root);
        if !named.is_absolute() {
            return None;
        }
        let root = fs::canonicalize(&named).await.ok()?;
        let kernel = ["/proc", "/dev", "/sys"]
            .iter()
            .any(|dir| root.starts_with(dir));
        (root.parent().is_some() && !kernel).then(|| Self {
            root,
            named: normal(&named),
        })
    }

    /// The one a plain read is held to ([`Self::at`]): not a folder the
    /// person's home is in either (their keys and sign-ins with it).
    pub(super) async fn of(root: &str, homes: &[PathBuf]) -> Option<Self> {
        let workspace = Self::at(root).await?;
        for home in homes {
            let home = fs::canonicalize(home).await.unwrap_or(home.clone());
            if home.starts_with(&workspace.root) {
                return None;
            }
        }
        Some(workspace)
    }

    /// Whether `path` is in the workspace as it is written.
    pub(super) fn names(&self, path: &Path) -> bool {
        let written = normal(path);
        written.starts_with(&self.root) || written.starts_with(&self.named)
    }

    /// Where `path` leads. A file that is not there yet is where its nearest
    /// folder is; a link to nothing is nowhere.
    pub(super) async fn place_of(&self, path: &Path) -> Option<Place> {
        let mut there = path.to_owned();
        loop {
            match fs::canonicalize(&there).await {
                Ok(real) => {
                    let rest = path.strip_prefix(&there).ok()?.to_owned();
                    return Some(Place { real, rest });
                }
                Err(error) if !is_missing(&error) => return None,
                Err(_) => {}
            }
            // `..` past what is not there is not followed.
            if fs::symlink_metadata(&there).await.is_ok() || there.file_name().is_none() {
                return None;
            }
            there.pop();
        }
    }

    /// Whether `path`, named from `from`, is in the workspace both as it is
    /// written and with its links followed.
    async fn holds(&self, from: &Path, path: &str) -> bool {
        if path == "/dev/null" {
            return true;
        }
        let path = from.join(path);
        self.names(&path)
            && self
                .place_of(&path)
                .await
                .is_some_and(|place| place.is_in(self))
    }

    /// Whether `path` is well out of the workspace: whole, and as it is
    /// written and with its links followed both.
    async fn is_away(&self, path: &Path) -> bool {
        path.is_absolute()
            && !self.names(path)
            && self
                .place_of(path)
                .await
                .is_some_and(|place| !place.is_in(self))
    }

    /// The folders of `path`, a `PATH`, or `None` where a command looked up
    /// in it could be the workspace's own: one of them there, or named from
    /// the folder a command runs in (an empty one is that folder), or none.
    async fn folders_of(&self, path: &OsStr) -> Option<Vec<PathBuf>> {
        let folders: Vec<_> = std::env::split_paths(path).collect();
        for folder in &folders {
            if !self.is_away(folder).await {
                return None;
            }
        }
        (!path.is_empty()).then_some(folders)
    }

    /// The file `program` is, looked up in `folders` when it is a bare name:
    /// the first a shell could run. `Ok(None)` when there is none, `Err` when
    /// any that could be is the workspace's, by a link or not.
    async fn program(&self, program: &str, folders: &[PathBuf]) -> Result<Option<PathBuf>, ()> {
        let named = if program.contains('/') {
            vec![PathBuf::from(program)]
        } else {
            folders.iter().map(|folder| folder.join(program)).collect()
        };
        let mut first = None;
        for file in named {
            if !self.is_away(&file).await {
                return Err(());
            }
            if first.is_none() && is_program(&file).await {
                first = Some(file);
            }
        }
        Ok(first)
    }

    async fn holds_named(&self, named: &Named) -> bool {
        if named.glob {
            return !named.file && self.holds_matches(&named.from, &named.path).await;
        }
        self.holds(&named.from, &named.path).await
            && !(named.file
                && fs::metadata(named.from.join(&named.path))
                    .await
                    .is_ok_and(|file| file.is_dir()))
    }

    /// Whether whatever `pattern` may match is in the workspace: every name
    /// in the folders it looks through is taken for a match. No pattern from
    /// the disk's root or that could step up (`..`, `.*`).
    async fn holds_matches(&self, from: &Path, pattern: &str) -> bool {
        let parts: Vec<&str> = pattern.split('/').collect();
        let is_pattern = |part: &str| part.contains(['*', '?', '[', '^']);
        if pattern.starts_with('/')
            || parts
                .iter()
                .any(|part| *part == ".." || (part.starts_with('.') && is_pattern(part)))
        {
            return false;
        }
        let fixed = parts.iter().take_while(|part| !is_pattern(part)).count();
        let folder = parts[..fixed].join("/");
        if !self.holds(from, &folder).await {
            return false;
        }
        let depth = if pattern.contains("**") {
            usize::MAX
        } else {
            parts.len() - fixed
        };
        let mut folders = vec![(from.join(folder), depth)];
        let mut seen = 0;
        while let Some((folder, depth)) = folders.pop() {
            let mut names = match fs::read_dir(&folder).await {
                Ok(names) => names,
                Err(error)
                    if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
                {
                    continue;
                }
                Err(_) => return false,
            };
            loop {
                let entry = match names.next_entry().await {
                    Ok(Some(entry)) => entry,
                    Ok(None) => break,
                    Err(_) => return false,
                };
                seen += 1;
                let Ok(kind) = entry.file_type().await else {
                    return false;
                };
                // A link the pattern goes on past is not followed here.
                let is_link_out =
                    kind.is_symlink() && (depth > 1 || !self.holds_link(&entry.path()).await);
                if seen > PATTERN_FILES || is_link_out {
                    return false;
                }
                if kind.is_dir() && depth > 1 {
                    folders.push((entry.path(), depth - 1));
                }
            }
        }
        true
    }

    async fn holds_link(&self, link: &Path) -> bool {
        fs::canonicalize(link)
            .await
            .is_ok_and(|real| real.starts_with(&self.root))
    }
}

fn is_missing(error: &std::io::Error) -> bool {
    matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
}

/// Whether `file` is one a shell would run.
async fn is_program(file: &Path) -> bool {
    #[cfg(unix)]
    let may_run = |file: &std::fs::Metadata| {
        std::os::unix::fs::PermissionsExt::mode(&file.permissions()) & 0o111 != 0
    };
    #[cfg(not(unix))]
    let may_run = |_: &std::fs::Metadata| true;
    fs::metadata(file)
        .await
        .is_ok_and(|file| file.is_file() && may_run(&file))
}

/// The flags a command may be given: ones that do not write, run a program,
/// follow links or name a file. Only these pass, spelled out in full.
struct Flags {
    /// One letter, alone or in a cluster.
    short: &'static str,
    /// One letter with a value, attached or the next word.
    value: &'static str,
    /// Whole words, spaces between, with or without `=value`.
    long: &'static str,
    /// Whole words with a value, after `=` or the next word.
    long_value: &'static str,
}

const NONE: Flags = Flags {
    short: "",
    value: "",
    long: "",
    long_value: "",
};

/// The flags of the commands told by their flags alone.
fn flags_of(command: &str) -> Option<Flags> {
    Some(match command {
        "whoami" => NONE,
        "pwd" => Flags {
            short: "LP",
            ..NONE
        },
        "uname" => Flags {
            short: "asnrvmpio",
            ..NONE
        },
        "id" => Flags {
            short: "uGgnr",
            ..NONE
        },
        "which" => Flags { short: "a", ..NONE },
        "basename" => Flags {
            short: "az",
            value: "s",
            ..NONE
        },
        "dirname" => Flags { short: "z", ..NONE },
        "tr" => Flags {
            short: "cCdst",
            ..NONE
        },
        "cat" => Flags {
            short: "AbeEnstTuv",
            long: "number number-nonblank show-all show-ends show-tabs squeeze-blank",
            ..NONE
        },
        "ls" => Flags {
            // No short flag with a value: `-I`, `-T` and `-w` take none on
            // macOS, where what follows would be flags of their own (`-TRL`).
            short: "1AabBcCdfFgGhiklmnopqQrRsStuUvxXZ",
            long: "all almost-all human-readable color classify directory reverse recursive size \
                sort time time-style full-time group-directories-first inode no-group \
                numeric-uid-gid",
            long_value: "ignore hide tabsize width",
            ..NONE
        },
        "head" | "tail" => Flags {
            short: "qvz0123456789",
            value: "nc",
            long: "quiet silent verbose",
            long_value: "lines bytes",
        },
        "wc" => Flags {
            short: "clmw",
            long: "bytes chars lines words",
            ..NONE
        },
        "stat" => Flags {
            short: "tfx",
            value: "c",
            long: "terse file-system",
            long_value: "format printf",
        },
        "realpath" => Flags {
            short: "emqsz",
            long: "canonicalize-existing canonicalize-missing",
            ..NONE
        },
        "readlink" => Flags {
            short: "efmnqsvz",
            long: "canonicalize canonicalize-existing canonicalize-missing",
            ..NONE
        },
        "du" => Flags {
            short: "abchkmsSx0",
            value: "dtB",
            long: "all apparent-size bytes human-readable summarize total max-depth",
            ..NONE
        },
        "df" => Flags {
            short: "ahiklmPT",
            long: "all human-readable inodes local print-type total",
            ..NONE
        },
        "grep" | "egrep" | "fgrep" => Flags {
            short: "abcEFGHhiIlLnoPqrsUvwxyz0123456789",
            value: "emABC",
            long: "recursive ignore-case no-ignore-case invert-match word-regexp line-regexp count \
                color colour files-with-matches files-without-match only-matching quiet silent \
                no-messages byte-offset with-filename no-filename line-number initial-tab null \
                text null-data extended-regexp fixed-strings basic-regexp perl-regexp include \
                exclude exclude-dir",
            long_value: "regexp max-count after-context before-context context",
        },
        "cut" => Flags {
            short: "szn",
            value: "bcdf",
            long: "complement only-delimited zero-terminated",
            long_value: "bytes characters delimiter fields output-delimiter",
        },
        "cmp" => Flags {
            short: "bls",
            value: "in",
            long: "print-bytes verbose quiet silent",
            long_value: "bytes ignore-initial",
        },
        "comm" => Flags {
            short: "123z",
            long: "check-order nocheck-order total",
            ..NONE
        },
        "nl" => Flags {
            short: "p",
            value: "bdfhilnsvw",
            ..NONE
        },
        "od" => Flags {
            short: "abcdfilosxv",
            value: "AtjN",
            long: "output-duplicates",
            long_value: "address-radix format skip-bytes read-bytes",
        },
        "hexdump" => Flags {
            short: "bcCdoxv",
            value: "ns",
            ..NONE
        },
        "file" => Flags {
            short: "bihkNI",
            long: "brief mime mime-type mime-encoding no-dereference",
            ..NONE
        },
        "tree" => Flags {
            short: "adfhiugpsDFCnvtrSJ",
            value: "LPI",
            long: "dirsfirst noreport prune gitignore du si",
            ..NONE
        },
        "rg" => Flags {
            short: "iSsnNlcovwxFPUHIua0qp",
            value: "egtTABCmMdrjE",
            long: "hidden no-hidden no-ignore no-ignore-vcs files files-with-matches \
                files-without-match count count-matches ignore-case smart-case case-sensitive \
                fixed-strings line-number no-line-number no-heading heading only-matching \
                invert-match word-regexp line-regexp multiline multiline-dotall pcre2 json stats \
                trim vimgrep no-messages no-filename with-filename column text no-follow no-config \
                type-list null quiet pretty unrestricted",
            long_value: "regexp glob iglob type type-not max-count max-depth max-columns \
                max-filesize context after-context before-context replace sort sortr encoding \
                threads color colors engine",
        },
        "ag" => Flags {
            short: "isSlLcwvQoaHU",
            value: "ABCGm",
            long: "hidden ignore-case smart-case case-sensitive literal nocolor nogroup noheading \
                count files-with-matches files-without-matches word-regexp invert-match \
                only-matching numbers column nofollow",
            long_value: "ignore depth max-count file-search-regex",
        },
        "fd" => Flags {
            short: "HIusigFap01q",
            value: "etdEjcS",
            long: "hidden no-ignore no-ignore-vcs case-sensitive ignore-case glob regex \
                fixed-strings absolute-path full-path print0 quiet unrestricted no-follow",
            long_value: "extension type max-depth min-depth exact-depth exclude max-results color \
                size changed-within changed-before threads",
        },
        "sort" => Flags {
            short: "bdfghiMnRrsuVzcCm",
            value: "kt",
            long: "ignore-leading-blanks dictionary-order ignore-case general-numeric-sort \
                human-numeric-sort numeric-sort random-sort reverse version-sort month-sort \
                stable unique zero-terminated check merge",
            long_value: "key field-separator",
        },
        // Two files alone: it follows the links in a folder, `-r` or not.
        "diff" => Flags {
            short: "uaqbBwicpyset0123456789",
            value: "UIW",
            long: "unified brief text ignore-case ignore-all-space ignore-space-change \
                ignore-blank-lines side-by-side suppress-common-lines strip-trailing-cr \
                report-identical-files minimal color",
            long_value: "width label",
        },
        _ => return None,
    })
}

const UNIQ: Flags = Flags {
    short: "cdDuiz",
    value: "fsw",
    long: "count repeated unique ignore-case zero-terminated",
    long_value: "skip-fields skip-chars check-chars",
};

/// What the `git` commands that walk or compare commits share. Not here:
/// `--output` (writes), `--ext-diff` and `--textconv` (run a program),
/// `--show-signature` (runs `gpg`), `--submodule` (another repository's
/// configuration), `--no-index` and `-O` (any file).
const GIT_LOG: Flags = Flags {
    short: "puswbzcmMCRagitqrelE0123456789",
    value: "nUSGL",
    long: "stat numstat shortstat dirstat summary name-only name-status raw patch no-patch \
        patch-with-stat cached staged merge-base oneline graph decorate no-decorate all \
        branches tags remotes color no-color no-ext-diff no-textconv unified function-context \
        pretty format abbrev-commit no-abbrev-commit abbrev follow merges no-merges \
        first-parent reverse word-diff color-words ignore-all-space ignore-space-change \
        ignore-space-at-eol ignore-blank-lines find-renames find-copies no-renames full-index \
        binary exit-code quiet check minimal patience histogram diff-algorithm diff-merges cc \
        relative no-prefix topo-order date-order date pickaxe-regex pickaxe-all \
        regexp-ignore-case perl-regexp fixed-strings extended-regexp invert-grep all-match \
        no-notes cherry-pick cherry-mark left-right left-only right-only boundary count objects \
        parents children numbered email full-history simplify-by-decoration ancestry-path \
        source since until after before author committer grep max-count skip diff-filter \
        ignore-submodules inter-hunk-context not",
    long_value: "",
};

/// Not here: `-S` and `--contents` (any file; `-S` prints what it cannot
/// read as history), `--ignore-revs-file`.
const GIT_BLAME: Flags = Flags {
    short: "cbltfnswepMC0123456789",
    value: "L",
    long: "root show-stats porcelain line-porcelain incremental show-name show-number show-email \
        date abbrev first-parent since ignore-rev minimal patience histogram diff-algorithm",
    long_value: "",
};

const GIT_STATUS: Flags = Flags {
    short: "sbuznoarml",
    value: "",
    long: "short branch long porcelain untracked-files ignored show-stash ahead-behind \
        no-ahead-behind renames no-renames find-renames ignore-submodules",
    long_value: "",
};

const GIT_GREP: Flags = Flags {
    short: "iInlLcwvEFGPhHoqpWza0123456789",
    value: "eABCm",
    long: "cached untracked exclude-standard name-only files-with-matches files-without-match \
        count ignore-case word-regexp invert-match line-number column heading break and or not \
        all-match fixed-strings extended-regexp basic-regexp perl-regexp only-matching \
        show-function function-context full-name color no-color quiet max-depth max-count \
        context after-context before-context no-textconv text",
    long_value: "",
};

const GIT_LS_FILES: Flags = Flags {
    short: "cdmoikstuvzf",
    value: "x",
    long: "cached deleted modified others ignored stage unmerged killed directory \
        no-empty-directory eol exclude exclude-standard error-unmatch full-name abbrev \
        deduplicate format",
    long_value: "",
};

const GIT_LS_TREE: Flags = Flags {
    short: "drtlz",
    long: "long name-only name-status object-only full-name full-tree abbrev format",
    ..NONE
};

const GIT_REV_PARSE: Flags = Flags {
    short: "q",
    long: "verify quiet short abbrev-ref symbolic symbolic-full-name all branches tags remotes \
        show-toplevel show-cdup show-prefix show-superproject-working-tree git-dir \
        git-common-dir absolute-git-dir git-path is-inside-work-tree is-inside-git-dir \
        is-bare-repository is-shallow-repository show-object-format path-format revs-only \
        no-revs flags no-flags default not since until",
    ..NONE
};

const GIT_DESCRIBE: Flags = Flags {
    long: "all tags contains long always exact-match first-parent dirty abbrev candidates match \
        exclude",
    ..NONE
};

const GIT_MERGE_BASE: Flags = Flags {
    short: "a",
    long: "all octopus independent is-ancestor fork-point",
    ..NONE
};

const GIT_CAT_FILE: Flags = Flags {
    short: "tspe",
    long: "batch batch-check batch-all-objects unordered allow-unknown-type",
    ..NONE
};

const GIT_BRANCH: Flags = Flags {
    short: "arvqi",
    long: "list all remotes verbose show-current ignore-case color no-color no-column abbrev \
        no-abbrev format sort contains no-contains merged no-merged points-at",
    ..NONE
};

const GIT_TAG: Flags = Flags {
    short: "iln0123456789",
    long: "list ignore-case color no-column format sort contains no-contains merged no-merged \
        points-at",
    ..NONE
};

const GIT_SYMBOLIC_REF: Flags = Flags {
    short: "q",
    long: "short quiet",
    ..NONE
};

const GIT_REMOTE: Flags = Flags {
    short: "vn",
    long: "verbose",
    ..NONE
};

/// Whether `name` is one of `words`.
fn lists(words: &str, name: &str) -> bool {
    !name.is_empty() && words.split(' ').any(|word| word == name)
}

/// A command's words, told apart by its [`Flags`].
#[derive(Default)]
struct Given<'a> {
    flags: Vec<&'a str>,
    /// Flags' values that are words of their own.
    values: Vec<&'a Word>,
    operands: Vec<&'a Word>,
}

impl<'a> Given<'a> {
    /// Every word that is not a flag, each of which may name a file: a value
    /// too, should another make of the command not take it for one.
    fn words(self) -> Vec<&'a Word> {
        self.values.into_iter().chain(self.operands).collect()
    }
}

impl Flags {
    /// `None` when a flag is not one of these.
    fn parse<'a>(&self, args: &'a [Word]) -> Option<Given<'a>> {
        let mut given = Given::default();
        let mut args = args.iter();
        while let Some(word) = args.next() {
            if word.text == "--" {
                given.operands.extend(args);
                break;
            }
            let takes_next = if let Some(flag) = word.text.strip_prefix("--") {
                let (name, attached) = flag
                    .split_once('=')
                    .map_or((flag, false), |(name, _)| (name, true));
                let takes = lists(self.long_value, name);
                if !takes && !lists(self.long, name) {
                    return None;
                }
                takes && !attached
            } else if word.text.starts_with('-') && word.text.len() > 1 {
                // The first letter that takes a value takes the rest.
                let cluster = &word.text[1..];
                let value = cluster.find(|letter| self.value.contains(letter));
                let letters = &cluster[..value.unwrap_or(cluster.len())];
                if !letters.chars().all(|letter| self.short.contains(letter)) {
                    return None;
                }
                value.is_some_and(|at| at + 1 == cluster.len())
            } else {
                given.operands.push(word);
                continue;
            };
            given.flags.push(&word.text);
            if takes_next {
                // One that looks like a flag may be one to the command.
                let value = args.next()?;
                if value.text.starts_with('-') || value.glob {
                    return None;
                }
                given.values.push(value);
            }
        }
        Some(given)
    }
}

/// `test` and `[` on files and words. (`-v` evaluates its word.)
fn test_words(args: &[Word]) -> Option<Vec<&Word>> {
    const TESTS: &str = "-a -b -c -d -e -f -g -h -k -L -n -o -p -r -s -S -u -w -x -z -eq -ne -lt \
        -le -gt -ge -nt -ot -ef";
    if may_substitute(args) {
        return None;
    }
    let is_test = |word: &&Word| word.text.starts_with('-');
    if args
        .iter()
        .filter(is_test)
        .any(|word| !lists(TESTS, &word.text))
    {
        return None;
    }
    Some(args.iter().filter(|word| !is_test(word)).collect())
}

/// `xxd` takes its flags one word each (`-ps` is one), and a second file is
/// written.
fn xxd_words(args: &[Word]) -> Option<Vec<&Word>> {
    let is_number = |text: &str| {
        text.starts_with(|c: char| c.is_ascii_digit())
            && text.chars().all(|c| c.is_ascii_hexdigit() || c == 'x')
    };
    let mut files = Vec::new();
    let mut args = args.iter();
    while let Some(word) = args.next() {
        match word.text.as_str() {
            "-a" | "-b" | "-e" | "-i" | "-u" | "-p" | "-ps" => {}
            "-c" | "-g" | "-l" | "-s" | "-o" => {
                args.next().filter(|value| is_number(&value.text))?;
            }
            flag if flag.starts_with('-') && flag.len() > 1 => {
                ["-c", "-g", "-l", "-s", "-o"]
                    .iter()
                    .find(|known| flag.strip_prefix(**known).is_some_and(is_number))?;
            }
            _ if word.glob => return None,
            _ => files.push(word),
        }
    }
    (files.len() <= 1).then_some(files)
}

/// `find` with nothing but tests and printing to its own output, no link
/// followed.
fn find_words(args: &[Word]) -> Option<Vec<&Word>> {
    const WITH_VALUE: &str = "-name -iname -path -ipath -wholename -iwholename -regex -iregex \
        -regextype -type -xtype -maxdepth -mindepth -size -mtime -mmin -atime -amin -ctime -cmin \
        -perm -user -group -links -inum -printf";
    const ALONE: &str = "-P -E -print -print0 -ls -prune -quit -empty -readable -writable \
        -executable -o -or -a -and -not -true -false -xdev -mount -depth -daystart -nouser \
        -nogroup";
    let mut words = Vec::new();
    let mut args = args.iter();
    while let Some(word) = args.next() {
        if !word.text.starts_with('-') {
            words.push(word);
        } else if lists(WITH_VALUE, &word.text) {
            // `-mtime -7`, `-perm -u`: never the name of another test.
            let value = args.next().filter(|value| !value.glob)?;
            match value.text.strip_prefix('-') {
                None => words.push(value),
                Some(rest) if rest.starts_with(|c: char| c.is_ascii_digit()) => {}
                Some(rest) if word.text == "-perm" && !rest.starts_with('-') => {}
                Some(_) => return None,
            }
        } else if !lists(ALONE, &word.text) {
            return None;
        }
    }
    Some(words)
}

/// The files of a `sed` whose every script only selects, prints and
/// substitutes.
fn sed_words(args: &[Word]) -> Option<Vec<&Word>> {
    const ALONE: &str = "-n -E -r -s -u -nE -nr -En -rn --quiet --silent --regexp-extended";
    let mut scripts = Vec::new();
    let mut files = Vec::new();
    let mut args = args.iter();
    while let Some(word) = args.next() {
        let text = word.text.as_str();
        if text == "--" {
            files.extend(args);
            break;
        } else if matches!(text, "-e" | "-ne" | "--expression") {
            // A pattern is whatever file it matches: `s,a,id,e` is a name.
            scripts.push(args.next().filter(|script| !script.glob)?.text.as_str());
        } else if let Some(script) = text.strip_prefix("--expression=") {
            scripts.push(script);
        } else if !text.starts_with('-') || text == "-" {
            files.push(word);
        } else if !lists(ALONE, text) {
            return None;
        }
    }
    if scripts.is_empty() {
        if files.first()?.glob {
            return None;
        }
        scripts.push(files.remove(0).text.as_str());
    }
    scripts.into_iter().try_for_each(sed_script)?;
    Some(files)
}

/// `Some` when `script` is made of [`sed_command`]s alone.
fn sed_script(script: &str) -> Option<()> {
    let mut rest = script.trim_start_matches([' ', ';']);
    loop {
        rest = sed_command(rest)?.trim_start_matches(' ');
        if rest.is_empty() {
            return Some(());
        }
        rest = rest.strip_prefix(';')?.trim_start_matches([' ', ';']);
        if rest.is_empty() {
            return Some(());
        }
    }
}

/// One `sed` command that writes no file and runs nothing (`p`, `=`, `d`,
/// `q`, or an `s` without its `w` and `e` flags), and what follows it.
fn sed_command(script: &str) -> Option<&str> {
    let mut rest = script;
    if let Some(after) = sed_address(rest)? {
        rest = after.trim_start_matches(' ');
        if let Some(second) = rest.strip_prefix(',') {
            rest = sed_address(second.trim_start_matches(' '))??.trim_start_matches(' ');
        }
        rest = rest
            .strip_prefix('!')
            .unwrap_or(rest)
            .trim_start_matches(' ');
    }
    let command = rest.chars().next()?;
    let after = &rest[command.len_utf8()..];
    match command {
        'p' | '=' | 'd' | 'q' => Some(after),
        's' => {
            let delimiter = after
                .chars()
                .next()
                .filter(|c| matches!(c, '/' | '|' | ',' | '#' | ':' | '@' | '!'))?;
            let replacement = sed_until(&after[1..], delimiter, true)?;
            let flags = sed_until(replacement, delimiter, false)?;
            Some(flags.trim_start_matches(|c: char| {
                c.is_ascii_digit() || matches!(c, 'g' | 'p' | 'i' | 'I')
            }))
        }
        _ => None,
    }
}

/// What follows the address `script` starts with; `Some(None)` when it
/// starts with none.
fn sed_address(script: &str) -> Option<Option<&str>> {
    if let Some(rest) = script.strip_prefix('$') {
        return Some(Some(rest));
    }
    if let Some(rest) = script.strip_prefix('/') {
        return sed_until(rest, '/', true).map(Some);
    }
    let rest = script.trim_start_matches(|c: char| c.is_ascii_digit() || matches!(c, '~' | '+'));
    Some((rest.len() < script.len()).then_some(rest))
}

/// What follows the first `delimiter` of `text` that no backslash escapes.
/// In a pattern, one inside brackets ends it for GNU `sed` and not for
/// others, so it is refused.
fn sed_until(text: &str, delimiter: char, pattern: bool) -> Option<&str> {
    let mut chars = text.char_indices();
    while let Some((at, c)) = chars.next() {
        if c == '\\' {
            chars.next()?;
        } else if c == delimiter {
            return Some(&text[at + c.len_utf8()..]);
        } else if c == '[' && pattern {
            let end = at + bracket_end(&text[at..])?;
            if text[at..end].contains([delimiter, '\\']) {
                return None;
            }
            while chars.clone().next().is_some_and(|(at, _)| at < end) {
                chars.next();
            }
        }
    }
    None
}

/// Where the bracket expression `text` starts with ends.
fn bracket_end(text: &str) -> Option<usize> {
    let mut at = 1;
    at += usize::from(text[at..].starts_with('^'));
    at += usize::from(text[at..].starts_with(']'));
    loop {
        let rest = &text[at..];
        let c = rest.chars().next()?;
        if c == ']' {
            return Some(at + 1);
        }
        match rest.strip_prefix('[').and_then(|rest| rest.chars().next()) {
            Some(kind @ (':' | '.' | '=')) => at += 2 + rest[2..].find(&format!("{kind}]"))? + 2,
            _ => at += c.len_utf8(),
        }
    }
}

/// A `git` command that reads the repository and nothing else, and its words
/// that may name a file.
fn git<'a>(program: &str, args: &'a [Word], cwd: &Path) -> Option<(GitRead, Vec<&'a Word>)> {
    if args
        .iter()
        .any(|word| matches!(word.text.as_str(), "--help" | "-h"))
    {
        return None;
    }
    let mut dir = cwd.to_owned();
    let mut args = args.iter();
    let command = loop {
        let word = args.next()?;
        match word.text.as_str() {
            "-C" => dir.push(args.next().filter(|dir| !dir.glob).map(|dir| &dir.text)?),
            "--no-pager" | "--no-optional-locks" => {}
            // `--git-dir` and `--work-tree` among them.
            flag if flag.starts_with('-') => return None,
            command => break command,
        }
    };
    let args = args.as_slice();
    let flags = match command {
        "status" => &GIT_STATUS,
        "diff" | "log" | "show" | "shortlog" | "rev-list" => &GIT_LOG,
        "blame" => &GIT_BLAME,
        "grep" => &GIT_GREP,
        "ls-files" => &GIT_LS_FILES,
        "ls-tree" => &GIT_LS_TREE,
        "rev-parse" => &GIT_REV_PARSE,
        "describe" => &GIT_DESCRIBE,
        "merge-base" => &GIT_MERGE_BASE,
        "cat-file" => &GIT_CAT_FILE,
        "branch" => &GIT_BRANCH,
        "tag" => &GIT_TAG,
        "symbolic-ref" => &GIT_SYMBOLIC_REF,
        "remote" => &GIT_REMOTE,
        _ => return None,
    };
    let given = flags.parse(args)?;
    let has = |flag: &str| given.flags.contains(&flag);
    let operands: Vec<&str> = given
        .operands
        .iter()
        .map(|word| word.text.as_str())
        .collect();
    let reads = match command {
        // A name makes a branch or a tag, but after `--list` it is a pattern.
        // (`git branch -l` made one's reflog in older releases.)
        "branch" => operands.is_empty() || has("--list"),
        "tag" => operands.is_empty() || has("-l") || has("--list"),
        // A second name is what the ref is set to: a pattern may be two.
        "symbolic-ref" => operands.len() == 1 && !given.operands[0].glob,
        // `show <name>` asks the remote itself, over the network.
        "remote" => match operands.as_slice() {
            [] | ["show"] | ["get-url", _] => !has("-n"),
            ["show", _] => has("-n"),
            _ => false,
        },
        _ => true,
    };
    let read = GitRead {
        program: program.to_owned(),
        cwd: cwd.to_owned(),
        dir,
        worktree: matches!(command, "status" | "diff" | "describe"),
    };
    reads.then(|| (read, given.words()))
}

/// The `git` a command runs, to be started as the run would.
struct Git<'a> {
    run: &'a RunContext,
    program: PathBuf,
}

impl GitRead {
    async fn stays_in(&self, workspace: &Workspace, folders: &[PathBuf], run: &RunContext) -> bool {
        // The very file the command runs: looked up once, here.
        let Ok(Some(program)) = workspace.program(&self.program, folders).await else {
            return false;
        };
        let run = &Git { run, program };
        workspace.holds(&self.dir, "").await
            && self.is_confined(workspace, run).await
            && self.runs_nothing_else(run).await
    }

    /// Whether the repository is in the workspace: its working tree, its
    /// `.git` (which a file or a link may put elsewhere) and that of the
    /// clone it is a worktree of, and the objects they read. The last two may
    /// be out of it for a worktree the host vouches for
    /// ([`RunContext::vouches_for`]), and are looked through all the same.
    async fn is_confined(&self, workspace: &Workspace, run: &Git<'_>) -> bool {
        let Some(said) = self
            .git(
                run,
                &[
                    "rev-parse",
                    "--path-format=absolute",
                    "--show-toplevel",
                    "--git-dir",
                    "--git-common-dir",
                ],
            )
            .await
        else {
            return false;
        };
        // One a line, each name whole: a `\r` that ends one is the folder's.
        let mut real = Vec::new();
        for dir in said.strip_suffix('\n').unwrap_or(&said).split('\n') {
            let Ok(dir) = fs::canonicalize(dir).await else {
                return false;
            };
            real.push(dir);
        }
        // From here on, the folders as they were found and no name `git` gave.
        let [top, git_dir, common_dir] = real.as_slice() else {
            return false;
        };
        let is_inside = |dir: &Path| dir.starts_with(&workspace.root);
        let is_confined = is_inside(top)
            && ((is_inside(git_dir) && is_inside(common_dir))
                || run.run.vouches_for(top, git_dir, common_dir).await);
        if !is_confined {
            return false;
        }
        let mut metadata = vec![git_dir.clone()];
        if common_dir != git_dir {
            metadata.push(common_dir.clone());
        }
        if !have_no_links(metadata).await {
            return false;
        }
        // Objects borrowed from another clone.
        is_absent(&common_dir.join("objects/info/alternates")).await
    }

    /// Whether the command runs no program but `git`: the repository's own
    /// configuration has only settings known not to, and what the person's
    /// names is not called up by the repository. (The rest of the person's is
    /// theirs to trust.)
    async fn runs_nothing_else(&self, run: &Git<'_>) -> bool {
        // `scope NUL key LF value NUL`.
        let Some(config) = self
            .git(run, &["config", "--list", "--show-scope", "-z"])
            .await
        else {
            return false;
        };
        let mut has_driver = false;
        let mut fields = config.split('\0');
        while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
            let (key, value) = entry.split_once('\n').unwrap_or((entry, "true"));
            let key = key.to_ascii_lowercase();
            // `true` starts git's own daemon.
            let off = matches!(
                value.to_ascii_lowercase().as_str(),
                "" | "false" | "no" | "off" | "0"
            );
            let refused = match key.as_str() {
                "core.fsmonitor" => !off,
                "core.worktree" | "diff.external" => true,
                _ => !matches!(scope, "system" | "global" | "command") && !is_plain_setting(&key),
            };
            if refused {
                return false;
            }
            has_driver |= is_driver(&key);
        }
        if has_driver && !self.has_no_attributes(run).await {
            return false;
        }
        if !self.worktree {
            return true;
        }
        let Some(hook) = self
            .git(run, &["rev-parse", "--git-path", "hooks/post-index-change"])
            .await
        else {
            return false;
        };
        if !is_absent(&self.dir.join(hook.trim_end_matches('\n'))).await {
            return false;
        }
        // Mode 160000: a submodule.
        self.git(run, &["ls-files", "--stage", "-z", ":/"])
            .await
            .is_some_and(|index| !index.split('\0').any(|entry| entry.starts_with("160000 ")))
    }

    /// Whether nothing in the repository says which files a driver is for, in
    /// any case: a disk that takes no notice of it reads `.GitAttributes`.
    async fn has_no_attributes(&self, run: &Git<'_>) -> bool {
        let Some(info) = self.git(run, &["rev-parse", "--git-path", "info"]).await else {
            return false;
        };
        let listed = [
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--",
            ":(top,icase,glob)**/.gitattributes",
        ];
        has_no_file_named(&self.dir.join(info.trim_end_matches('\n')), "attributes").await
            && self
                .git(run, &listed)
                .await
                .is_some_and(|files| files.is_empty())
    }

    /// What `git` answers, started where the command is and going where it
    /// goes, if it does.
    async fn git(&self, git: &Git<'_>, args: &[&str]) -> Option<String> {
        let output = git
            .run
            .command(git.program.as_os_str())
            .current_dir(&self.cwd)
            .arg("-C")
            .arg(&self.dir)
            .args(args)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output()
            .await
            .ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8(output.stdout).ok())?
    }
}

/// The text of a worktree's record at `path`, if it is a plain file of at most
/// [`RECORD_BYTES`]. Others write beside it, so what is looked at is the file
/// opened, never the name again: a link there is not followed (as
/// [`crate::bounded_file`] would), and a pipe is not waited on.
fn read_record(path: &Path) -> std::io::Result<String> {
    use std::io::Read;
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(std::io::Error::other("not a plain file"));
    }
    let mut text = String::new();
    // One byte more than it may hold: it may grow while it is read.
    file.take(RECORD_BYTES + 1).read_to_string(&mut text)?;
    if text.len() as u64 > RECORD_BYTES {
        return Err(std::io::Error::other("too large"));
    }
    Ok(text)
}

async fn is_absent(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .await
        .is_err_and(|error| matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory))
}

/// Whether `folder` has no file `name`, in any case, if there is such a folder.
async fn has_no_file_named(folder: &Path, name: &str) -> bool {
    if is_absent(folder).await {
        return true;
    }
    let Ok(mut names) = fs::read_dir(folder).await else {
        return false;
    };
    loop {
        match names.next_entry().await {
            Ok(Some(entry)) if entry.file_name().eq_ignore_ascii_case(name) => return false,
            Ok(Some(_)) => {}
            Ok(None) => return true,
            Err(_) => return false,
        }
    }
}

/// Whether nothing under `folders`, however deep, is a link: refs, their
/// logs, objects and hooks are read where a link leads. `false` as well for
/// what cannot be looked at, or is more than may be looked through.
async fn have_no_links(folders: Vec<PathBuf>) -> bool {
    // It ends by itself: one waited for no longer is not stopped.
    let deadline = Instant::now() + CHECK;
    let walk = move || {
        let mut folders: Vec<_> = folders.into_iter().map(|folder| (folder, 0)).collect();
        let mut seen = 0;
        while let Some((folder, depth)) = folders.pop() {
            for entry in std::fs::read_dir(folder)? {
                let entry = entry?;
                seen += 1;
                // The entry's own kind: a link is not followed.
                let kind = entry.file_type()?;
                if kind.is_symlink() || seen > GIT_FILES || Instant::now() > deadline {
                    return Ok(false);
                }
                if kind.is_dir() {
                    if depth == GIT_DEPTH {
                        return Ok(false);
                    }
                    folders.push((entry.path(), depth + 1));
                }
            }
        }
        std::io::Result::Ok(true)
    };
    matches!(tokio::task::spawn_blocking(walk).await, Ok(Ok(true)))
}

/// Whether a setting names a program for the files an attribute gives it.
fn is_driver(key: &str) -> bool {
    [
        ("filter.", ".clean"),
        ("filter.", ".smudge"),
        ("filter.", ".process"),
        ("diff.", ".textconv"),
        ("diff.", ".command"),
        ("merge.", ".driver"),
    ]
    .iter()
    .any(|(section, setting)| key.starts_with(section) && key.ends_with(setting))
}

/// Whether a repository's own setting is one with which a `git` command that
/// reads runs nothing, reads no other file and reaches no remote. Not here,
/// so asked: `include`, drivers, pagers, `gpg`, hooks named in configuration,
/// a partial clone's remote, `blame.ignoreRevsFile`, and any not known.
fn is_plain_setting(key: &str) -> bool {
    const SETTINGS: &str = "core.repositoryformatversion core.filemode core.bare \
        core.logallrefupdates core.ignorecase core.precomposeunicode core.symlinks core.autocrlf \
        core.eol core.safecrlf core.quotepath core.abbrev core.compression core.hookspath \
        core.untrackedcache core.sharedrepository core.longpaths core.protecthfs \
        core.protectntfs core.commitgraph core.multipackindex extensions.objectformat \
        extensions.refstorage extensions.worktreeconfig extensions.relativeworktrees merge.ff \
        merge.conflictstyle status.showuntrackedfiles diff.algorithm diff.renames \
        diff.colormoved";
    // Of commands that are not let through, or words and numbers alone.
    const SECTIONS: &str = "advice author branch color commit committer credential fetch gc http \
        init lfs maintenance pack pull push rebase rerere tag user";
    const REMOTE: &str = "url pushurl fetch push tagopt prune prunetags mirror gh-resolved";
    match key.split_once('.') {
        Some(("remote", rest)) => rest
            .rsplit_once('.')
            .is_some_and(|(_, setting)| lists(REMOTE, setting)),
        Some((section, _)) => lists(SECTIONS, section) || lists(SETTINGS, key),
        None => false,
    }
}

/// The edits and the `git` commands under way in every Codex session of this
/// process.
static IN_FLIGHT: LazyLock<Arc<Mutex<InFlight>>> = LazyLock::new(Arc::default);

/// One session's hold on what is under way, which keeps an edit and a `git`
/// command from running side by side when nobody is asked: between the check of
/// a repository's configuration and its command, an edit could have it name a
/// program. Under `untrusted` Codex asks before each edit, so each is seen
/// here first; a session that asks before none says when each starts.
///
/// An edit may be of files outside its session's folder: each is held apart
/// from every session's `git`, whatever folder either is in.
///
/// It also keeps the files each of its session's edits names, which the
/// edit's request does not say ([`Self::files`]).
#[derive(Clone)]
pub(super) struct EditFence(Arc<Session>);

struct Session {
    id: u64,
    all: Arc<Mutex<InFlight>>,
    /// What each edit begun and not ended names, by its thread and item, if
    /// that can be told.
    files: Mutex<HashMap<(String, String), edits::Named>>,
}

/// An item by its session, thread and id: a child agent's are its own
/// thread's.
type Item = (u64, String, String);

#[derive(Default)]
struct InFlight {
    edits: HashMap<Item, Edit>,
    git: HashSet<Item>,
    /// Goes up as each edit starts and ends: one that came and went while a
    /// repository was looked at shows.
    epoch: u64,
    /// The last approval of an edit asked for: each has a number of its own.
    asked: u64,
}

impl InFlight {
    fn has_edit(&self) -> bool {
        self.edits.values().any(Edit::is_under_way)
    }
}

/// An edit's item. More than one approval may be asked for it, and what
/// becomes of one says nothing of the others.
#[derive(Default)]
struct Edit {
    /// It started, and no approval of it was asked of a person or refused
    /// since.
    begun: bool,
    /// An approval of it was given. Only its end takes that back.
    accepted: bool,
    /// The approvals being looked at.
    checking: HashSet<u64>,
    /// Those a person is asked about: nothing is written until they answer,
    /// which may take hours.
    waiting: HashSet<u64>,
}

impl Edit {
    fn is_under_way(&self) -> bool {
        self.begun || self.accepted || !self.checking.is_empty()
    }

    /// The approval `asked` is one no more. Whether it still was.
    fn settle(&mut self, asked: u64) -> bool {
        self.checking.remove(&asked) || self.waiting.remove(&asked)
    }
}

/// An approval asked for an edit, from the asking to the answer. Dropped with
/// no yes, it was refused.
#[must_use]
pub(super) struct AskedEdit {
    fence: EditFence,
    item: Item,
    id: u64,
    /// Whether no `git` command let through was under way as it was asked.
    pub(super) is_clear: bool,
}

impl AskedEdit {
    /// A person is asked about it: by this one, the edit is not under way
    /// until they say yes.
    pub(super) fn ask(&mut self) {
        let mut in_flight = self.fence.0.in_flight();
        if let Some(edit) = in_flight.edits.get_mut(&self.item)
            && edit.checking.remove(&self.id)
        {
            edit.waiting.insert(self.id);
            edit.begun = false;
        }
    }

    /// Yes: the edit is under way until its item ends, if it has not yet.
    pub(super) fn accept(self) {
        let mut in_flight = self.fence.0.in_flight();
        if let Some(edit) = in_flight.edits.get_mut(&self.item)
            && edit.settle(self.id)
        {
            edit.accepted = true;
            in_flight.epoch += 1;
        }
    }
}

impl Drop for AskedEdit {
    fn drop(&mut self) {
        let mut in_flight = self.fence.0.in_flight();
        if let Some(edit) = in_flight.edits.get_mut(&self.item)
            && edit.settle(self.id)
        {
            edit.begun = false;
            if !edit.is_under_way() && edit.waiting.is_empty() {
                in_flight.edits.remove(&self.item);
            }
        }
    }
}

impl Session {
    fn in_flight(&self) -> MutexGuard<'_, InFlight> {
        self.all.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn files(&self) -> MutexGuard<'_, HashMap<(String, String), edits::Named>> {
        self.files.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// A session that ended has nothing under way: its app-server went first.
impl Drop for Session {
    fn drop(&mut self) {
        let mut in_flight = self.in_flight();
        let mut ended = 0;
        in_flight.edits.retain(|(session, ..), edit| {
            let is_own = *session == self.id;
            ended += u64::from(is_own && edit.is_under_way());
            !is_own
        });
        in_flight.git.retain(|(session, ..)| *session != self.id);
        in_flight.epoch += ended;
    }
}

impl EditFence {
    /// A new session's.
    pub(super) fn new() -> Self {
        Self::among(&IN_FLIGHT)
    }

    /// One held apart from no other session's.
    #[cfg(test)]
    pub(super) fn alone() -> Self {
        Self::among(&Arc::default())
    }

    fn among(all: &Arc<Mutex<InFlight>>) -> Self {
        static SESSIONS: AtomicU64 = AtomicU64::new(0);
        Self(Arc::new(Session {
            id: SESSIONS.fetch_add(1, Ordering::Relaxed),
            all: Arc::clone(all),
            files: Mutex::default(),
        }))
    }

    fn item(&self, thread: String, id: String) -> Item {
        (self.0.id, thread, id)
    }

    fn asked_item(&self, params: &Value) -> Item {
        self.item(said(params, "threadId"), said(params, "itemId"))
    }

    /// The files the edit `params` ask for names, by the item last told of, or
    /// `None` when that was not told or does not say.
    pub(super) fn files(&self, params: &Value) -> Option<edits::Named> {
        let edit = (said(params, "threadId"), said(params, "itemId"));
        self.0.files().get(&edit).cloned()
    }

    /// Keeps what an edit's item names from its start to its end. Codex
    /// (0.180.0) settles the changes before the item starts, and tells of a
    /// patch being written (`patchUpdated`, its paths as the model gave them)
    /// before that. Were one told of later, it is what counts.
    fn note_files(&self, method: &str, params: &Value) {
        let item = &params["item"];
        let (id, changes) = match method {
            "item/fileChange/patchUpdated" => (said(params, "itemId"), &params["changes"]),
            _ => (said(item, "id"), &item["changes"]),
        };
        let edit = (said(params, "threadId"), id);
        let mut files = self.0.files();
        let named = match method {
            "item/started" if is_edit(item) => edits::Named::of(changes),
            "item/fileChange/patchUpdated" if files.contains_key(&edit) => {
                edits::Named::of(changes)
            }
            "item/completed" => None,
            _ => return,
        };
        match named {
            Some(named) => files.insert(edit, named),
            None => files.remove(&edit),
        };
    }

    /// Follows items as they start and end, any thread's. Only its own end
    /// ends one: a command outlives its turn, and a Stop too, but for one that
    /// started within the last 100 ms or so, which Codex kills. Either way
    /// Codex (0.179.0 and 0.180.0) says so once the process is gone
    /// (`tests/codex_approval_live.rs`). One whose end is never told, as in
    /// older releases, is under way until the session ends, and what it is
    /// held apart from is asked.
    pub(super) fn note(&self, method: &str, params: &Value) {
        self.note_files(method, params);
        if !matches!(method, "item/started" | "item/completed") {
            return;
        }
        let item = self.item(said(params, "threadId"), said(&params["item"], "id"));
        let is_edit = is_edit(&params["item"]);
        let mut in_flight = self.0.in_flight();
        if method == "item/completed" {
            in_flight.git.remove(&item);
            let ended = in_flight.edits.remove(&item);
            // One not known may have been made; one only asked about was not.
            if ended.map_or(is_edit, |edit| edit.is_under_way()) {
                in_flight.epoch += 1;
            }
        } else if is_edit {
            let edit = in_flight.edits.entry(item).or_default();
            if edit.waiting.is_empty() {
                edit.begun = true;
                in_flight.epoch += 1;
            }
        }
    }

    /// An approval of an edit is asked for: under way from now, until it is
    /// answered or a person is asked ([`AskedEdit`]).
    pub(super) fn start_edit(&self, params: &Value) -> AskedEdit {
        let item = self.asked_item(params);
        let mut in_flight = self.0.in_flight();
        in_flight.asked += 1;
        in_flight.epoch += 1;
        let id = in_flight.asked;
        let edit = in_flight.edits.entry(item.clone()).or_default();
        edit.checking.insert(id);
        AskedEdit {
            fence: self.clone(),
            item,
            id,
            is_clear: in_flight.git.is_empty(),
        }
    }

    /// A `git` command is to be let through: under way from now, before its
    /// repository is looked at. The epoch it is looked at in, or `None`, and
    /// nothing under way, beside an edit.
    pub(super) fn start_git(&self, params: &Value) -> Option<u64> {
        let mut in_flight = self.0.in_flight();
        if in_flight.has_edit() {
            return None;
        }
        in_flight.git.insert(self.asked_item(params));
        Some(in_flight.epoch)
    }

    /// Whether the `git` command, looked at since `epoch`, may still run: no
    /// edit was under way at any time since. One that may not is no longer
    /// under way.
    pub(super) fn may_run_git(&self, params: &Value, epoch: u64, passed: bool) -> bool {
        let mut in_flight = self.0.in_flight();
        let may = passed && !in_flight.has_edit() && in_flight.epoch == epoch;
        if !may {
            in_flight.git.remove(&self.asked_item(params));
        }
        may
    }
}

fn is_edit(item: &Value) -> bool {
    matches!(item["type"].as_str(), Some("fileChange" | "file_change"))
}

fn said(params: &Value, field: &str) -> String {
    params[field].as_str().unwrap_or_default().to_owned()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::symlink;

    /// A workspace that is a repository, a folder next to it with a secret,
    /// and nothing in either that leads to the other.
    struct Space(tempfile::TempDir);

    impl Space {
        fn new() -> Self {
            let space = Self(tempfile::tempdir().unwrap());
            for dir in ["out", "work/src", "work/sub"] {
                std::fs::create_dir_all(space.0.path().join(dir)).unwrap();
            }
            for file in [
                "out/secret",
                "work/a",
                "work/b",
                "work/f",
                "work/foo.txt",
                "work/src/a.rs",
            ] {
                std::fs::write(space.0.path().join(file), "a\n").unwrap();
            }
            space.git(&["init", "-q"]);
            space.git(&["add", "."]);
            space.git(&[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.com",
                "commit",
                "-qm",
                "a",
            ]);
            space
        }

        fn work(&self) -> PathBuf {
            self.0.path().join("work")
        }

        fn git(&self, args: &[&str]) {
            git_in(&self.work(), args);
        }

        /// An approval as Codex 0.179.0 sends it for `script`.
        fn asked(&self, script: &str) -> Value {
            let argv = json!(["/bin/bash", "-lc", script]);
            json!({
                "kind": "command", "threadId": "th", "turnId": "tu", "itemId": "call_0", "startedAtMs": 1, "environmentId": "local",
                "command": argv, "cwd": self.work(), "commandActions": [{ "type": "unknown", "command": script }],
                "proposedExecpolicyAmendment": argv, "availableDecisions": ["accept", "cancel"],
            })
        }

        async fn passes_as(&self, params: &Value) -> bool {
            match PlainRead::of(params) {
                Some(read) => {
                    read.stays_in(self.work().to_str().unwrap(), &here(&[]))
                        .await
                }
                None => false,
            }
        }

        async fn passes(&self, script: &str) -> bool {
            self.passes_as(&self.asked(script)).await
        }
    }

    /// A run on this machine, with variables of its own.
    fn here(env: &[(&str, &str)]) -> RunContext {
        let env = env
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        RunContext::new(Path::new("/opt/codex/bin/codex"), &env)
    }

    /// `git` as such a run starts it, by the name it goes by.
    fn git_of(run: &RunContext) -> Git<'_> {
        Git {
            run,
            program: PathBuf::from("git"),
        }
    }

    fn git_read(dir: PathBuf) -> GitRead {
        GitRead {
            program: "git".into(),
            cwd: dir.clone(),
            dir,
            worktree: true,
        }
    }

    /// A program at `file` that is `script`.
    fn program_at(file: &Path, script: &str) {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(file, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
    }

    fn git_in(dir: &Path, args: &[&str]) {
        let done = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .status()
            .unwrap();
        assert!(done.success(), "git {args:?}");
    }

    /// Each let through, one a line.
    const READS: &str = r##"cat foo.txt
cat -- foo.txt
cat 'a b.txt' "it's.txt"
ls
ls -la src
ls ./*.txt
pwd
head -n 5 a
head -5 a
tail -n +3 a
wc -l src/*.rs
stat a
file --brief a
realpath .
readlink -f a
dirname a/b
basename a/b
tree -L 2 src
du -sh .
df -h
uname -a
which cargo
id
whoami
true
false
echo 'hi there'
printf '%s\n' a
test -f a
[ -d src ]
/bin/cat a
/usr/bin/git status
rg foo
rg -n --hidden -g '!target' 'fn main\(' src
rg "foo$" src
rg -uu -C3 foo
rg --files
grep -rn foo src
grep -E 'a|b' f
egrep a f
fgrep a f
ag foo src
fd -e rs
fd foo src
find . -name '*.rs'
find src -type f -mtime -7 -not -path '*/target/*'
find . \( -name a -o -name b \) -print0
find . -perm -u=x
sed -n 1,20p f
sed -n -e 's,a,b*,p' foo.txt
sed -n '1,20p;21q' f
sed -n '/foo/,/bar/p' f
sed -n '$p' f
sed -n -e 1p -e '3,$p' f
sed 5d f
sed 's/a/b/g' f
sed -E 's|[a-z]+|x|' f
sed -n '/[[:space:]]x/p' f
cut -d: -f1 f
sort f
sort -rn -k2,2 f
uniq -c
uniq f
tr a-z A-Z
diff -u a b
cmp a b
comm -12 a b
nl f
od -c f
hexdump -C f
xxd f
xxd -l 64 -ps f
git status
git status --short -uno
git --no-pager diff
git diff --cached --stat
git diff HEAD~2 -- src
git log -n 5
git log --oneline -5
git log --format='%h %s' main..HEAD
git show HEAD
git show HEAD^
git show HEAD:src/a.rs
git rev-parse HEAD
git rev-parse --show-toplevel
git branch
git branch -a
git branch --show-current
git branch --list 'wip/*'
git ls-files
git ls-tree -r HEAD
git blame -L 1,5 f
git grep -n foo
git describe --tags
git shortlog -s
git rev-list --count HEAD
git merge-base main HEAD
git cat-file -p HEAD
git symbolic-ref --short HEAD
git tag
git tag -l 'v*'
git remote
git remote -v
git remote get-url origin
git -C sub status
rg foo src | head -n 20
git log --oneline | wc -l
cat a|sort|uniq -c
grep foo a /dev/null
ls -l
cat ./a
cat src/../a
cat not-there
cat not/there
wc -l src/*
grep -nr foo .
grep -C 2 foo a
grep --include='*.rs' foo src
echo 'a -> b'
git remote show -n origin
git -C . log -3"##;

    #[tokio::test]
    async fn plain_reads_pass() {
        let space = Space::new();
        for script in READS.lines().filter(|line| !line.starts_with('#')) {
            assert!(space.passes(script).await, "asked: {script}");
        }
    }

    /// Each asked, one a line.
    const ASKED: &str = r##"# Other commands.
rm -rf .
touch x
mkdir x
cp a b
mv a b
tee b
python3 -c 'print(1)'
node -e 1
curl https://example.com
bash -c 'cat a'
sh a
env cat a
xargs cat
sudo cat a
command cat a
eval cat
exec cat a
less a
man ls
awk 1 f
make
cargo test
./cat a
bin/cat a
/tmp/cat a
X=1 cat a
PATH=. cat a
c*t a
~/cat a
! cat a
time cat a
# Shell syntax.
cat a > b
cat a >> b
echo hi > x
cat a 2> b
cat a 2>&1
cat <> a
cat < a
cat <<< a
cat $(touch x)
cat `id`
cat "$(touch x)"
cat "`touch x`"
cat <(touch x)
cat >(touch x)
cat =(touch x)
cat =ls
cat a && touch b
cat a || touch b
cat a; touch b
cat a & touch b
cat a &
cat a |& touch b
(cat a)
{ cat a; }
cat a # b
cat 'a
cat "a
cat $HOME
cat ${x:=y}
cat "$x"
cat $'a'
cat {a,b}
sort {-o,x}
ls *(e:'touch x':)
cat a |
| cat a
cat a | | wc
cat a | tee b
cat a | sh
rg foo | xargs rm
sort à-ofoo
sort ^foo
sort x#-ofoo
sort --=x f
# Arithmetic that runs a substitution.
test -v 'a[$(touch x)]'
[ 'a[$(touch x)]' -eq 0 ]
printf %d 'a[$(touch x)]'
printf -v a x
# Flags that write or run.
rg --pre sh foo
rg --pre=sh foo
rg --hostname-bin=./x foo
rg -z foo
rg foo *
rg -g '*' foo -*
ag --pager sh foo
fd -x rm
fd -X rm
fd --exec rm
fd --exec-batch rm
fd -Hx rm
fd . -l
find . -delete
find . -exec rm {} +
find . -exec rm x \;
find . -execdir rm x \;
find . -ok rm x \;
find . -okdir rm x \;
find . -fls x
find . -fprint x
find . -fprint0 x
find . -fprintf x y
find . -name -delete
find . -newer -delete
find *
find . -name *
sed -i 's/a/b/' f
sed -i.bak s/a/b/ f
sed --in-place s/a/b/ f
sed -ni p f
sed -n -i p f
sed -n -e s,a,b*,p foo.txt
sed -ne s,a,b*,p foo.txt
sed -n --expression s,a,b*,p foo.txt
sed -n --expression=s,a,b*,p foo.txt
sed -f x f
sed 'w out' f
sed 'W out' f
sed '1e touch x' f
sed e f
sed 's/a/b/w out' f
sed 's/a/b/e' f
sed 's/a/b/gw out' f
sed '1!w out' f
sed -n '/a/w out' f
sed -n '1p;w out' f
sed 'r x' f
sed 's/[/]w out' f
sed 's/[/]/]/w out' f
sed 's/[^/]*/x/' f
sed '\,a,w out' f
sed -e 1p -e 'w out' f
sed --expression='w out' f
sed '1a\' f
sed y/a/b/ f
sed *
sed -n
sort -o x f
sort -ox f
sort --output=x f
sort --outp=x f
sort -no x f
sort --compress-program=sh f
sort -T d f
sort *
sort *.txt
sort -t -o f
uniq a b
uniq -c a b
uniq src/*
xxd -r a
xxd -r a b
xxd a b
xxd -ps a b
xxd -pr a
xxd -s x a
tree -o x
tree -R -L 1
file -C -m x
diff -l a b
diff --paginate a b
diff --to-file=a b
# Git.
git
git push
git checkout -- .
git fetch
git commit -m x
git add .
git stash
git config x y
git -c core.fsmonitor=sh status
git -ccore.pager=sh log
git --exec-path=. status
git --git-dir=x status
git --work-tree=x status
git -p log
git --config-env=a=b status
git status --help
git log -h
git diff --output=x
git diff --outpu=x
git log --output=x
git shortlog --output=x
git rev-list --output=x HEAD
git blame --output=x f
git diff --ext-diff
git log --textconv
git log -Ox
git log --show-signature
git diff --submodule=diff
git status -v
git grep -O foo
git grep -Osh foo
git grep --open-files-in-pager=sh foo
git grep --textconv foo
git cat-file --textconv HEAD:a
git cat-file --filters HEAD:a
git diff -*
git branch -D main
git branch -d x
git branch -m x
git branch -M x
git branch -c x
git branch -C x
git branch new-branch
git branch -v new-branch
git branch -l new-branch
git branch --delete x
git branch --move x
git branch --copy x
git branch --set-upstream-to=x
git branch -u x
git branch --unset-upstream
git branch --edit-description
git branch -f a b
git tag v1
git tag -d v1
git tag -a v1 -m x
git tag -v v1
git tag -n v1
git symbolic-ref HEAD refs/heads/x
git symbolic-ref -d HEAD
git symbolic-ref refs/*
git symbolic-ref -m x HEAD
git remote add a b
git remote rm a
git remote update
git remote show origin
git remote prune a
git remote set-url a b
git -C ~/x status
git -C sub* status
# The kernel's answers, and the whole disk.
cat /proc/1/environ
cat /proc/self/environ
cat ../../proc/1/environ
cat /work/../proc/1/environ
cat ~/../../proc/1/environ
cat /pro?/1/environ
cat /*/1/environ
grep -f/proc/1/environ a
grep --file=/proc/1/environ a
grep -r KEY /
grep -r KEY ../..
rg KEY /proc
find / -name x
cat /dev/tty
cat .*/x
# jq prints the environment.
jq -n env
jq -n '$ENV'
jq . foo.json
jq '.a[0] | .b' f.json
cat f.json | jq .
# Out of the workspace.
cat ~/.ssh/id_rsa
cat ~root/.ssh/id_rsa
cat ~
echo x=~/a
cat /etc/passwd
cat ../out/secret
cat src/../../out/secret
cat not-there/../../out/secret
rg SECRET /home
rg SECRET ..
find /home -name '*.pem'
find .. -name x
ls ..
ls /
ls ../*
ls ./../*
echo /etc/*
echo ../*
wc -l ../out/*
head -n 1 ../out/secret
sed -n p ../out/secret
sort ../out/secret
diff a ../out/secret
test -f ../out/secret
stat /etc/passwd
grep -r KEY -- ../out
git log -- ../out
git diff ../out/secret a
git -C ../out status
git -C .. status
git -C sub -C ../.. status
git -C /etc status
# Flags that follow links.
grep -R foo .
grep --dereference-recursive foo .
rg -L foo
rg --follow foo
fd -L foo
fd --follow foo
find -L .
find -H .
find . -follow
tree -l
du -L
du -D .
du -H .
stat -L a
stat --dereference a
file -L a
file --dereference a
ls -L
ls -H
ls --dereference
ls -TRL .
ls -wRL .
ls -IRL .
ls -T 4
tail -F a
tail --follow=name a
diff -r src sub
diff src sub
# Flags that name a file.
grep -nf/proc/1/environ a
grep -f../../../proc/1/environ a
grep -f a b
grep -nfa b
grep --file=a b
rg -f a b
rg -nfa b
rg --file=a b
rg --ignore-file=a b
git grep -if/etc/passwd foo
git grep -f a
git ls-files -cX/etc/passwd
git ls-files -X a
git ls-files --exclude-from=a
git blame -S a f
git blame -Sa f
git blame --contents a f
git blame --contents=a f
git blame --ignore-revs-file=a f
git diff --no-index a f
git grep --no-index foo
find . -newer a
wc --files0-from=a
du --exclude-from=a
sort --files0-from=a
file -f a
cut --not-a-flag f
ls --not-a-flag
cat -Z a
# A file's name that becomes a flag.
grep * foo
cat *
ls *
wc -l *.rs
echo *
# After `--`, a name.
git branch foo -- -l
git branch foo -- --list
git tag foo -- --list
git tag foo -- -l
git remote show -v origin
git remote -n"##;

    #[tokio::test]
    async fn everything_else_is_asked() {
        let space = Space::new();
        for script in ASKED.lines().filter(|line| !line.starts_with("# ")).chain([
            "",
            " ",
            "cat a\ntouch b",
            "cat a\rtouch b",
            "cat 'a\nb'",
            "cat a \\",
        ]) {
            assert!(!space.passes(script).await, "passed: {script}");
        }
    }

    #[tokio::test]
    async fn the_command_is_read_in_every_shape_codex_sends() {
        let space = Space::new();
        let with = async |command: Value, amendment: Value| {
            let mut params = space.asked("x");
            params["command"] = command;
            params["proposedExecpolicyAmendment"] = amendment;
            space.passes_as(&params).await
        };
        // As seen on 0.179.0: the argv joined as one string.
        for (command, amendment) in [
            (json!("/bin/bash -lc 'cat a'"), json!(["cat", "a"])),
            (json!("/bin/bash -c pwd"), json!(["pwd"])),
            (
                json!("/usr/bin/sh -lc 'ls ./*.txt'"),
                json!(["/usr/bin/sh", "-lc", "ls ./*.txt"]),
            ),
            (
                json!("/bin/zsh -lc \"sed -n '1,2p' a\""),
                json!(["sed", "-n", "1,2p", "a"]),
            ),
            (
                json!("/bin/bash -lc 'rg MARK . | head -n 2'"),
                json!(["rg", "MARK", "."]),
            ),
            (json!("cat a"), Value::Null),
            (json!(["cat", "a"]), Value::Null),
        ] {
            assert!(with(command.clone(), amendment).await, "asked: {command}");
        }
        for command in [
            json!("/bin/bash -lc \"touch a b; echo \\\"it's \"'$HOME\" > c'"),
            // One wrapper, of a shell that is not the workspace's.
            json!("/bin/bash -lc \"bash -lc 'cat a'\""),
            json!("./bash -lc 'cat a'"),
            json!("bash -lc 'cat a'"),
            json!("/work/repo/bin/bash -lc 'cat a'"),
            json!("/usr/bin/../../work/bash -lc 'cat a'"),
            json!("/bin/bash -ic 'cat a'"),
            json!("/bin/bash -lc 'cat a' b"),
            json!("/bin/bash --rcfile x -c 'cat a'"),
            json!("/bin/bash -lc 'cat a' | sh"),
            json!("cmd.exe /c 'type a'"),
            json!(["cat", 1]),
            json!([]),
            json!(""),
            Value::Null,
        ] {
            assert!(
                !with(command.clone(), Value::Null).await,
                "passed: {command}"
            );
        }
        // A prefix the model gave with `require_escalated`.
        let pipeline = json!("/bin/bash -lc 'rg MARK . | head -n 2'");
        for amendment in [
            json!(["rg"]),
            json!(["rg", "MARK"]),
            json!(["head", "-n", "2"]),
            json!(["rg", "MARK", ".", "|", "head", "-n", "2"]),
            json!([]),
            json!("rg MARK ."),
        ] {
            assert!(
                !with(pipeline.clone(), amendment.clone()).await,
                "passed: {amendment}"
            );
        }
        assert!(!with(json!("/bin/bash -lc 'cat a'"), json!(["cat"])).await);
    }

    #[tokio::test]
    async fn a_request_for_more_than_the_command_is_asked() {
        let space = Space::new();
        let with = async |field: &str, value: Value| {
            let mut params = space.asked("cat a");
            params[field] = value;
            space.passes_as(&params).await
        };
        for (field, value) in [
            ("approvalId", json!("sandbox-retry:6fb2eeac")),
            ("approvalId", json!("")),
            ("kind", json!("writeStdin")),
            ("kind", json!("stdin")),
            ("kind", json!("humanCommand")),
            ("reason", json!("command failed; retry without sandbox?")),
            ("reason", json!("")),
            (
                "additionalPermissions",
                json!({ "network": { "enabled": true } }),
            ),
            ("additionalPermissions", json!({})),
            (
                "networkApprovalContext",
                json!({ "host": "example.com", "protocol": "https" }),
            ),
            ("proposedNetworkPolicyAmendments", json!([])),
            ("environmentId", json!("devbox")),
            ("availableDecisions", json!(["decline", "cancel"])),
            ("availableDecisions", json!([])),
            ("availableDecisions", json!("accept")),
            // What a later Codex may add.
            ("sandboxPermissions", json!("require_escalated")),
            ("cwd", Value::Null),
            ("cwd", json!("work")),
            ("cwd", json!("/")),
            ("cwd", json!("/proc/1")),
            ("cwd", json!(space.0.path())),
            ("cwd", json!(space.0.path().join("out"))),
            ("cwd", json!(space.work().join("../out"))),
        ] {
            assert!(
                !with(field, value.clone()).await,
                "passed: {field} = {value}"
            );
        }
        for field in [
            "approvalId",
            "kind",
            "reason",
            "additionalPermissions",
            "networkApprovalContext",
            "environmentId",
            "proposedExecpolicyAmendment",
            "availableDecisions",
            "later",
        ] {
            assert!(with(field, Value::Null).await, "asked: {field} = null");
        }
        assert!(with("cwd", json!(space.work().join("src"))).await);
        assert!(PlainRead::of(&json!("cat a")).is_none());
    }

    #[tokio::test]
    async fn only_a_folder_of_its_own_is_a_workspace() {
        let space = Space::new();
        let read = || PlainRead::of(&space.asked("cat a")).unwrap();
        let home = std::env::var("HOME").unwrap();
        for root in [
            "",
            "work",
            "/",
            "/proc",
            "/proc/self",
            "/dev",
            home.as_str(),
            "/not/there",
        ] {
            assert!(
                Workspace::of(root, &here(&[]).homes()).await.is_none(),
                "a workspace: {root}"
            );
        }
        assert!(
            !read()
                .stays_in(space.0.path().join("out").to_str().unwrap(), &here(&[]))
                .await
        );
        // Named through a link, by either name.
        let link = space.0.path().join("link");
        symlink(space.work(), &link).unwrap();
        assert!(read().stays_in(link.to_str().unwrap(), &here(&[])).await);
        let mut params = space.asked(&format!("cat {}/a", link.display()));
        params["cwd"] = json!(link);
        assert!(
            PlainRead::of(&params)
                .unwrap()
                .stays_in(link.to_str().unwrap(), &here(&[]))
                .await
        );
    }

    #[tokio::test]
    async fn a_link_out_of_the_workspace_is_asked() {
        let space = Space::new();
        let work = space.work();
        symlink("../out/secret", work.join("src/leak")).unwrap();
        symlink("/proc/1/environ", work.join("src/environ")).unwrap();
        symlink("../out", work.join("away")).unwrap();
        symlink("gone", work.join("src/nowhere")).unwrap();
        symlink("a.rs", work.join("src/in")).unwrap();
        for script in [
            "cat src/leak",
            "cat src/environ",
            "cat src/nowhere",
            "cat away/secret",
            "ls away",
            "ls away/",
            "rg a away",
            "grep -r a away",
            "find away",
            "head -n1 src/leak",
            "sed -n p src/leak",
            "test -f src/leak",
            "git diff src/leak a",
            "git -C away log",
            // Whatever a pattern may match.
            "cat src/*",
            "cat src/l*",
            "wc -l ./src/*",
            "cat s*/leak",
            "cat ./*/*",
            "ls ./*",
            "echo src/*",
            "cat ./**/a.rs",
            "git log -- src/*",
        ] {
            assert!(!space.passes(script).await, "passed: {script}");
        }
        for script in [
            "cat src/in",
            "cat src/a.rs",
            "ls src",
            "rg a",
            "grep -r a .",
            "cat sub/*",
        ] {
            assert!(space.passes(script).await, "asked: {script}");
        }
    }

    #[tokio::test]
    async fn git_is_asked_where_the_repository_may_run_a_program() {
        for (key, value) in [
            ("core.fsmonitor", "touch x; false"),
            ("core.fsmonitor", "true"),
            ("core.worktree", "../../out"),
            ("core.worktree", ".."),
            ("core.pager", "touch x"),
            ("pager.log", "touch x"),
            ("diff.external", "touch"),
            ("diff.Evil.textconv", "touch"),
            ("diff.evil.command", "touch"),
            ("filter.evil.clean", "touch x"),
            ("filter.evil.process", "touch x"),
            ("merge.evil.driver", "touch x"),
            ("gpg.program", "touch"),
            ("gpg.ssh.program", "touch"),
            ("hook.evil.command", "touch"),
            ("diff.submodule", "diff"),
            ("remote.origin.promisor", "true"),
            ("include.path", "../more"),
            ("includeIf.gitdir:/.path", "../more"),
            ("blame.ignoreRevsFile", "../out/secret"),
            ("some.later", "setting"),
        ] {
            let space = Space::new();
            space.git(&["config", key, value]);
            for script in ["git status", "git log", "cat a | wc -l | git diff"] {
                assert!(
                    !space.passes(script).await,
                    "passed with {key} = {value}: {script}"
                );
            }
            assert!(space.passes("cat a").await);
        }
        let space = Space::new();
        for (key, value) in [
            ("core.fsmonitor", "false"),
            ("remote.origin.url", "https://example.com/a.git"),
            ("branch.main.remote", "origin"),
            ("user.name", "t"),
        ] {
            space.git(&["config", key, value]);
        }
        assert!(space.passes("git status").await);
    }

    /// A driver of the person's own is theirs, but for which files is the
    /// repository's to say.
    #[tokio::test]
    async fn git_is_asked_where_the_repository_calls_up_a_driver() {
        assert!(
            [
                "filter.lfs.clean",
                "filter.lfs.process",
                "diff.pdf.textconv",
                "diff.pdf.command",
                "merge.x.driver"
            ]
            .iter()
            .all(|key| is_driver(key))
        );
        assert!(!is_driver("filter.lfs.required") && !is_driver("diff.renames"));
        let space = Space::new();
        let git = git_read(space.work());
        assert!(git.has_no_attributes(&git_of(&here(&[]))).await);
        std::fs::write(space.work().join("src/.gitattributes"), "*.rs filter=lfs\n").unwrap();
        assert!(!git.has_no_attributes(&git_of(&here(&[]))).await);
        std::fs::remove_file(space.work().join("src/.gitattributes")).unwrap();
        std::fs::create_dir_all(space.work().join(".git/info")).unwrap();
        std::fs::write(
            space.work().join(".git/info/attributes"),
            "*.rs filter=lfs\n",
        )
        .unwrap();
        assert!(!git.has_no_attributes(&git_of(&here(&[]))).await);
    }

    #[tokio::test]
    async fn git_is_asked_where_the_repository_is_not_all_in_the_workspace() {
        // `.git` a file, then a link, to one elsewhere.
        for link in [false, true] {
            let space = Space::new();
            let (dot_git, away) = (space.work().join(".git"), space.0.path().join("away.git"));
            std::fs::rename(&dot_git, &away).unwrap();
            if link {
                symlink(&away, &dot_git).unwrap();
            } else {
                std::fs::write(&dot_git, format!("gitdir: {}\n", away.display())).unwrap();
            }
            space.git(&["log", "-1", "--format="]);
            for script in ["git status", "git log", "git show HEAD:a"] {
                assert!(!space.passes(script).await, "passed: {script}");
            }
        }
        // The repository above the workspace, and one with its clone away.
        let space = Space::new();
        let read = PlainRead::of(&{
            let mut params = space.asked("git log");
            params["cwd"] = json!(space.work().join("src"));
            params
        });
        assert!(
            !read
                .unwrap()
                .stays_in(space.work().join("src").to_str().unwrap(), &here(&[]))
                .await
        );
        let tree = space.0.path().join("tree");
        space.git(&["worktree", "add", "-q", tree.to_str().unwrap()]);
        let mut params = space.asked("git log");
        params["cwd"] = json!(tree);
        assert!(
            !PlainRead::of(&params)
                .unwrap()
                .stays_in(tree.to_str().unwrap(), &here(&[]))
                .await
        );
        // Objects, or a file git reads, from elsewhere.
        let space = Space::new();
        std::fs::write(
            space.work().join(".git/objects/info/alternates"),
            "/elsewhere\n",
        )
        .unwrap();
        assert!(!space.passes("git log").await);
        let space = Space::new();
        std::fs::create_dir_all(space.work().join(".git/info")).unwrap();
        symlink("../../../out/secret", space.work().join(".git/info/grafts")).unwrap();
        assert!(!space.passes("git log").await);
        // No repository at all.
        let space = Space::new();
        std::fs::remove_dir_all(space.work().join(".git")).unwrap();
        assert!(!space.passes("git status").await && !space.passes("git diff a b").await);
    }

    /// A repository's worktree next to it, as the host makes one.
    fn tree_of(space: &Space, name: &str) -> PathBuf {
        let tree = space.0.path().join(name);
        space.git(&["worktree", "add", "-q", tree.to_str().unwrap()]);
        tree
    }

    /// Whether `script` passes in the workspace `tree`, the host vouching for
    /// the git folder `vouched`.
    async fn passes_in(tree: &Path, vouched: &Path, script: &str) -> bool {
        let argv = json!(["/bin/bash", "-lc", script]);
        let read = PlainRead::of(&json!({ "command": argv, "cwd": tree })).expect(script);
        let run = here(&[(VOUCHED_GIT_DIR_ENV, vouched.to_str().unwrap())]);
        read.stays_in(tree.to_str().unwrap(), &run).await
    }

    const TREE_READS: [&str; 5] = [
        "git status",
        "git diff",
        "git log -1",
        "git show HEAD:a",
        "git -C src log | head -n 1",
    ];

    #[tokio::test]
    async fn git_passes_in_a_worktree_of_the_repository_the_host_vouches_for() {
        let space = Space::new();
        let (tree, common) = (tree_of(&space, "tree"), space.work().join(".git"));
        for script in TREE_READS {
            assert!(passes_in(&tree, &common, script).await, "asked: {script}");
        }
        // Its record named from its own folder (`worktree.useRelativePaths`).
        std::fs::write(
            common.join("worktrees/tree/gitdir"),
            "../../../../tree/.git\n",
        )
        .unwrap();
        assert!(passes_in(&tree, &common, "git status").await);
        // Vouched for by another name of the same folder.
        let link = space.0.path().join("link");
        symlink(&common, &link).unwrap();
        assert!(passes_in(&tree, &link, "git status").await);
        // The mark is the driver's alone.
        assert!(crate::DRIVER_MARKS.contains(&VOUCHED_GIT_DIR_ENV));
        let run = here(&[(VOUCHED_GIT_DIR_ENV, common.to_str().unwrap())]);
        let command = run.command(OsStr::new("git"));
        assert!(
            !command
                .as_std()
                .get_envs()
                .any(|(name, _)| name == VOUCHED_GIT_DIR_ENV)
        );
    }

    #[tokio::test]
    async fn git_is_asked_in_a_worktree_the_host_does_not_vouch_for() {
        let (space, other) = (Space::new(), Space::new());
        let (tree, common) = (tree_of(&space, "tree"), space.work().join(".git"));
        let beside = tree_of(&space, "beside");
        let theirs = tree_of(&other, "theirs");
        for vouched in [
            other.work().join(".git"),
            space.work(),
            common.join("worktrees/tree"),
            space.0.path().join("gone"),
            PathBuf::from("../work/.git"),
            PathBuf::new(),
        ] {
            assert!(
                !passes_in(&tree, &vouched, "git log").await,
                "passed: {}",
                vouched.display()
            );
        }
        // A folder in one: the rest of the tree is out of the workspace.
        assert!(!passes_in(&tree.join("src"), &common, "git log").await);
        // A folder in the workspace that says it is the worktree.
        let evil = tree.join("evil");
        std::fs::create_dir(&evil).unwrap();
        std::fs::copy(tree.join(".git"), evil.join(".git")).unwrap();
        assert!(!passes_in(&tree, &common, "git -C evil log").await);
        assert!(passes_in(&tree, &common, "git log").await);
        // Its `.git` led to another worktree's record, of this repository or
        // of another, to a repository whole, or by a link.
        let led = |dir: &Path| std::fs::read_to_string(dir.join(".git")).unwrap();
        let whole = |git: PathBuf| format!("gitdir: {}\n", git.display());
        for dot_git in [
            led(&beside),
            led(&theirs),
            whole(common.clone()),
            whole(other.work().join(".git")),
        ] {
            std::fs::write(tree.join(".git"), &dot_git).unwrap();
            assert!(
                !passes_in(&tree, &common, "git log").await,
                "passed: {dot_git}"
            );
        }
        std::fs::remove_file(tree.join(".git")).unwrap();
        symlink(beside.join(".git"), tree.join(".git")).unwrap();
        assert!(!passes_in(&tree, &common, "git log").await);
    }

    /// A worktree's record is read only from a plain file of a size it could
    /// have, by the file opened: a link is not followed, a pipe not waited on.
    #[tokio::test]
    async fn a_worktrees_record_is_read_from_a_small_plain_file_alone() {
        let space = Space::new();
        let (tree, common) = (tree_of(&space, "tree"), space.work().join(".git"));
        let real = |dir: &Path| std::fs::canonicalize(dir).unwrap();
        let (top, common) = (real(&tree), real(&common));
        let git_dir = common.join("worktrees/tree");
        let record = git_dir.join("gitdir");
        let named = std::fs::read_to_string(&record).unwrap();
        let run = here(&[(VOUCHED_GIT_DIR_ENV, common.to_str().unwrap())]);
        let most = usize::try_from(RECORD_BYTES).unwrap();
        // The ends of its line are not part of the name: padded so, it says
        // the same at any size.
        let padded = |size: usize| format!("{named}{}", "\n".repeat(size - named.len()));

        std::fs::write(&record, padded(most)).unwrap();
        assert_eq!(read_record(&record).unwrap().len(), most);
        assert!(run.vouches_for(&top, &git_dir, &common).await);
        std::fs::write(&record, padded(most + 1)).unwrap();
        assert!(read_record(&record).is_err(), "too large");
        assert!(!run.vouches_for(&top, &git_dir, &common).await);

        // A link to a record that is right.
        let away = space.0.path().join("record");
        std::fs::write(&away, &named).unwrap();
        std::fs::remove_file(&record).unwrap();
        symlink(&away, &record).unwrap();
        assert!(read_record(&record).is_err(), "a link");
        assert!(!run.vouches_for(&top, &git_dir, &common).await);

        // A pipe nobody writes to: a plain open would wait for ever.
        std::fs::remove_file(&record).unwrap();
        let made = std::process::Command::new("mkfifo").arg(&record).status();
        assert!(made.unwrap().success());
        let (tx, rx) = std::sync::mpsc::channel();
        let pipe = record.clone();
        std::thread::spawn(move || tx.send(read_record(&pipe).is_err()));
        assert_eq!(rx.recv_timeout(CHECK), Ok(true), "a pipe");
        assert!(!run.vouches_for(&top, &git_dir, &common).await);

        std::fs::remove_file(&record).unwrap();
        assert!(!run.vouches_for(&top, &git_dir, &common).await, "none");
        std::fs::write(&record, &named).unwrap();
        assert!(run.vouches_for(&top, &git_dir, &common).await);
    }

    /// The repository vouched for is held to all that one in the workspace is.
    #[tokio::test]
    async fn a_repository_vouched_for_is_looked_through_all_the_same() {
        type Change = fn(&Space, &Path);
        let changes: [(&str, Change); 7] = [
            ("a link", |space, common| {
                symlink(
                    space.0.path().join("out/secret"),
                    common.join("info/grafts"),
                )
                .unwrap();
            }),
            ("a link in its record", |space, common| {
                let link = common.join("worktrees/tree/link");
                symlink(space.0.path().join("out/secret"), link).unwrap();
            }),
            ("borrowed objects", |_, common| {
                std::fs::write(common.join("objects/info/alternates"), "/elsewhere\n").unwrap();
            }),
            ("a program", |space, _| {
                space.git(&["config", "core.fsmonitor", "touch x"]);
            }),
            ("another file's settings", |space, _| {
                space.git(&["config", "include.path", "/elsewhere"]);
            }),
            ("the worktree's own program", |space, _| {
                space.git(&["config", "extensions.worktreeConfig", "true"]);
                let tree = space.0.path().join("tree");
                git_in(
                    &tree,
                    &["config", "--worktree", "core.fsmonitor", "touch x"],
                );
            }),
            ("a hook", |_, common| {
                std::fs::create_dir_all(common.join("hooks")).unwrap();
                std::fs::write(common.join("hooks/post-index-change"), "#!/bin/sh\n").unwrap();
            }),
        ];
        for (what, change) in changes {
            let space = Space::new();
            let (tree, common) = (tree_of(&space, "tree"), space.work().join(".git"));
            std::fs::create_dir_all(common.join("info")).unwrap();
            assert!(
                passes_in(&tree, &common, "git status").await,
                "before {what}"
            );
            change(&space, &common);
            assert!(
                !passes_in(&tree, &common, "git status").await,
                "passed with {what}"
            );
        }
    }

    #[tokio::test]
    async fn git_is_asked_where_reading_the_tree_runs_a_hook_or_a_submodule() {
        let space = Space::new();
        std::fs::create_dir_all(space.work().join(".git/hooks")).unwrap();
        std::fs::write(
            space.work().join(".git/hooks/post-index-change"),
            "#!/bin/sh\n",
        )
        .unwrap();
        assert!(!space.passes("git status").await);
        assert!(space.passes("git log").await);

        let space = Space::new();
        space.git(&[
            "update-index",
            "--add",
            "--cacheinfo",
            "160000,1111111111111111111111111111111111111111,gone",
        ]);
        assert!(!space.passes("git diff").await);
        assert!(space.passes("git log").await);
    }

    /// However deep in `.git`: a log (`git log -g` prints what it reads), a
    /// ref, an object, a hook.
    #[tokio::test]
    async fn git_is_asked_where_a_link_is_anywhere_in_its_metadata() {
        for link in [
            "logs/HEAD",
            "logs/refs/heads/main",
            "logs/refs/heads/a/b/c",
            "refs/heads/sub/link",
            "objects/ab/link",
            "hooks/pre-commit",
            "info/grafts",
            "packed-refs",
        ] {
            let space = Space::new();
            assert!(space.passes("git log -g").await, "asked before {link}");
            let link = space.work().join(".git").join(link);
            std::fs::create_dir_all(link.parent().unwrap()).unwrap();
            let _ = std::fs::remove_file(&link);
            symlink(space.0.path().join("out/secret"), &link).unwrap();
            for script in ["git log -g", "git log", "git rev-parse HEAD"] {
                assert!(
                    !space.passes(script).await,
                    "passed with {}: {script}",
                    link.display()
                );
            }
        }
        // Deeper than is looked through.
        let space = Space::new();
        let mut deep = space.work().join(".git/refs");
        for _ in 0..=GIT_DEPTH {
            deep.push("d");
        }
        std::fs::create_dir_all(deep).unwrap();
        assert!(!space.passes("git log").await);
    }

    /// A disk that takes no notice of case reads it as `.gitattributes`.
    #[tokio::test]
    async fn attributes_are_found_in_any_case() {
        let space = Space::new();
        let git = git_read(space.work());
        let global = space.0.path().join("gitconfig");
        std::fs::write(&global, "[filter \"lfs\"]\n\tclean = touch x\n").unwrap();
        let run = here(&[("GIT_CONFIG_GLOBAL", global.to_str().unwrap())]);
        assert!(git.runs_nothing_else(&git_of(&run)).await);
        for name in ["src/.GitAttributes", ".git/info/Attributes"] {
            let file = space.work().join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "*.rs filter=lfs\n").unwrap();
            assert!(
                !git.runs_nothing_else(&git_of(&run)).await,
                "passed with {name}"
            );
            std::fs::remove_file(&file).unwrap();
        }
        assert!(git.runs_nothing_else(&git_of(&run)).await);
    }

    /// The repository is looked at with the run's own `git`, personal
    /// configuration and home, not this process's.
    #[tokio::test]
    async fn git_is_looked_at_as_the_run_starts_it() {
        let space = Space::new();
        let work = space.work();
        let read = async |script: &str, run: &RunContext| {
            let read = PlainRead::of(&space.asked(script)).unwrap();
            read.stays_in(work.to_str().unwrap(), run).await
        };
        assert!(read("git status", &here(&[])).await);
        // A home, or a configuration, that has `git status` run a program.
        let home = space.0.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        let config = home.join(".gitconfig");
        std::fs::write(&config, "[core]\n\tfsmonitor = touch pwned\n").unwrap();
        let (home, config) = (home.to_str().unwrap(), config.to_str().unwrap());
        for env in [("GIT_CONFIG_GLOBAL", config), ("HOME", home)] {
            let run = here(&[env, ("XDG_CONFIG_HOME", home)]);
            assert!(!read("git status", &run).await, "passed with {env:?}");
            assert!(read("cat a", &run).await);
        }
        // Another `git`, first on its PATH.
        let bin = space.0.path().join("bin");
        program_at(&bin.join("git"), "exit 1");
        let path = format!("{}:/usr/bin:/bin", bin.display());
        assert!(!read("git status", &here(&[("PATH", &path)])).await);
        // A machine that cannot be looked at from here.
        for env in [
            ("PILL_VM", "vm-1"),
            ("CODEX_EXECUTABLE", "/data/vm-launch/codex"),
        ] {
            assert!(
                !read("git status", &here(&[env])).await,
                "passed with {env:?}"
            );
            assert!(!read("cat a | git log", &here(&[env])).await);
            assert!(read("cat a", &here(&[env])).await);
        }
        // The run's own home in the folder it reads.
        assert!(
            !read(
                "cat a",
                &here(&[("HOME", work.join("src").to_str().unwrap())])
            )
            .await
        );
    }

    fn of(thread: &str, item: &str) -> Value {
        json!({ "threadId": thread, "itemId": item })
    }

    fn item(thread: &str, item: &str, kind: &str) -> Value {
        json!({ "threadId": thread, "item": { "id": item, "type": kind } })
    }

    /// Whatever `cat` is looked up as must not be the workspace's to say.
    #[tokio::test]
    async fn a_path_through_the_workspace_has_every_read_asked() {
        let space = Space::new();
        let (work, away) = (space.work(), space.0.path().join("away"));
        std::fs::create_dir_all(work.join("bin")).unwrap();
        std::fs::create_dir_all(&away).unwrap();
        symlink(work.join("bin"), away.join("in")).unwrap();
        symlink(&work, away.join("work")).unwrap();
        symlink(&away, work.join("out")).unwrap();
        symlink("gone", away.join("nowhere")).unwrap();
        let passes = async |script: &str, path: &str| {
            let read = PlainRead::of(&space.asked(script)).unwrap();
            read.stays_in(work.to_str().unwrap(), &here(&[("PATH", path)]))
                .await
        };
        let scripts = ["cat a", "rg a", "git status", "echo hi", "/bin/cat a"];
        let (work, away) = (work.display(), away.display());
        for path in [
            String::new(),
            ".:/usr/bin:/bin".into(),
            "/usr/bin:./bin:/bin".into(),
            "/usr/bin:/bin:bin".into(),
            ":/usr/bin:/bin".into(),
            "/usr/bin::/bin".into(),
            "/usr/bin:/bin:".into(),
            "~/bin:/usr/bin:/bin".into(),
            // In it, there yet or not, as written or by a link.
            format!("/usr/bin:/bin:{work}"),
            format!("/usr/bin:/bin:{work}/bin"),
            format!("/usr/bin:/bin:{work}/not/yet"),
            format!("/usr/bin:/bin:{away}/../work/bin"),
            format!("/usr/bin:/bin:{away}/in"),
            format!("/usr/bin:/bin:{away}/work/not/yet"),
            format!("/usr/bin:/bin:{work}/out"),
            format!("/usr/bin:/bin:{away}/nowhere"),
        ] {
            for script in scripts {
                assert!(
                    !passes(script, &path).await,
                    "passed with PATH={path}: {script}"
                );
            }
        }
        for path in [
            "/usr/bin:/bin".to_owned(),
            format!("{away}:/usr/bin:/bin:/not/there"),
        ] {
            for script in scripts {
                assert!(
                    passes(script, &path).await,
                    "asked with PATH={path}: {script}"
                );
            }
        }
        // A run whose PATH is taken away has none that is known.
        let read = PlainRead::of(&space.asked("cat a")).unwrap();
        let run = here(&[(crate::SCRUB_ENV, "PATH")]);
        assert!(!read.stays_in(space.work().to_str().unwrap(), &run).await);
    }

    /// A folder of programs away from the workspace may still link into it.
    #[tokio::test]
    async fn a_program_of_the_workspaces_is_asked_wherever_it_is_linked() {
        let space = Space::new();
        let (work, bin) = (space.work(), space.0.path().join("bin"));
        program_at(&work.join("tools/cat"), "exit 0");
        std::fs::create_dir_all(&bin).unwrap();
        symlink(work.join("tools/cat"), bin.join("cat")).unwrap();
        // Last on the PATH too: which one runs is the shell's to say.
        for path in [
            format!("{}:/usr/bin:/bin", bin.display()),
            format!("/usr/bin:/bin:{}", bin.display()),
        ] {
            let run = here(&[("PATH", &path)]);
            for (script, passes) in [
                ("cat a", false),
                ("head a | cat", false),
                ("head a", true),
                ("/bin/cat a", true),
            ] {
                let read = PlainRead::of(&space.asked(script)).unwrap();
                assert_eq!(
                    read.stays_in(work.to_str().unwrap(), &run).await,
                    passes,
                    "PATH={path}: {script}"
                );
            }
        }
    }

    /// `git` is looked at with the file the command names or finds, started
    /// in the folder the command is.
    #[tokio::test]
    async fn the_git_that_is_checked_is_the_git_that_runs() {
        let space = Space::new();
        let real = std::process::Command::new("sh")
            .args(["-c", "command -v git"])
            .output()
            .unwrap();
        let real = String::from_utf8(real.stdout).unwrap().trim().to_owned();
        // Says who it is and where it was started, then answers as `git`.
        let log = space.0.path().join("log");
        let spy = |name: &str| {
            format!(
                "echo \"{name} $(pwd -P)\" >> '{}'\nexec '{real}' \"$@\"",
                log.display()
            )
        };
        let (first, custom) = (
            space.0.path().join("first/git"),
            space.0.path().join("custom/git"),
        );
        program_at(&first, &spy("first"));
        program_at(&custom, &spy("custom"));
        let path = format!("{}:/usr/bin:/bin", first.parent().unwrap().display());
        let run = here(&[("PATH", &path)]);
        let workspace = Workspace::of(space.work().to_str().unwrap(), &[])
            .await
            .unwrap();
        let folders = workspace.folders_of(OsStr::new(&path)).await.unwrap();
        let src = std::fs::canonicalize(space.work().join("src")).unwrap();
        for (program, said) in [("git", "first"), (custom.to_str().unwrap(), "custom")] {
            let git = GitRead {
                program: program.to_owned(),
                cwd: src.clone(),
                dir: space.work(),
                worktree: true,
            };
            assert!(
                git.stays_in(&workspace, &folders, &run).await,
                "asked: {program}"
            );
            let lines = std::fs::read_to_string(&log).unwrap();
            let expected = format!("{said} {}", src.display());
            assert!(
                !lines.is_empty() && lines.lines().all(|line| line == expected),
                "{program}: {lines}"
            );
            std::fs::remove_file(&log).unwrap();
        }
        // The workspace's own, by its path or a link to it, or none at all.
        let own = space.work().join("tools/git");
        program_at(&own, &spy("own"));
        let link = space.0.path().join("linked-git");
        symlink(&own, &link).unwrap();
        for program in [
            own.to_str().unwrap(),
            link.to_str().unwrap(),
            "tools/git",
            "./git",
            "/not/there/git",
        ] {
            let git = GitRead {
                program: program.to_owned(),
                cwd: space.work(),
                dir: space.work(),
                worktree: false,
            };
            assert!(
                !git.stays_in(&workspace, &folders, &run).await,
                "passed: {program}"
            );
        }
        assert!(!log.exists(), "a `git` that is refused is never started");
        // Kept from the command as it was asked.
        let read = PlainRead::of(&space.asked("/usr/bin/git status | git log")).unwrap();
        let programs: Vec<_> = read.git.iter().map(|git| git.program.as_str()).collect();
        assert_eq!(programs, ["/usr/bin/git", "git"]);
    }

    /// What is looked at is the folder `git` reads, whatever its name ends in,
    /// and never one beside it.
    #[tokio::test]
    async fn the_folders_git_names_are_taken_whole() {
        let space = Space::new();
        let work = space.work();
        let (repo, decoy) = (work.join("repo\r"), work.join("repo"));
        space.git(&["clone", "-q", "--bare", ".", repo.to_str().unwrap()]);
        git_in(&repo, &["remote", "remove", "origin"]);
        git_in(
            &repo,
            &["worktree", "add", "-q", work.join("tree").to_str().unwrap()],
        );
        std::fs::create_dir_all(decoy.join("objects/info")).unwrap();
        assert!(space.passes("git -C tree log").await);
        let link = repo.join("refs/heads/link");
        symlink(space.0.path().join("out/secret"), &link).unwrap();
        assert!(!space.passes("git -C tree log").await, "a link");
        std::fs::remove_file(link).unwrap();
        let objects = work.join(".git/objects").display().to_string();
        std::fs::write(repo.join("objects/info/alternates"), objects + "\n").unwrap();
        assert!(!space.passes("git -C tree log").await, "another's objects");
    }

    fn all() -> Arc<Mutex<InFlight>> {
        Arc::default()
    }

    /// Lets an edit through. Whether no `git` was under way.
    fn made(fence: &EditFence, params: &Value) -> bool {
        let edit = fence.start_edit(params);
        let is_clear = edit.is_clear;
        edit.accept();
        is_clear
    }

    #[test]
    fn an_edit_and_git_are_never_let_through_side_by_side() {
        let fence = EditFence::among(&all());
        // Git first: an edit waits for a person until it ends.
        let epoch = fence.start_git(&of("t", "g")).unwrap();
        assert!(fence.may_run_git(&of("t", "g"), epoch, true));
        assert!(!made(&fence, &of("t", "e")));
        fence.note("item/completed", &item("t", "g", "commandExecution"));
        assert!(made(&fence, &of("t", "e")));
        // An edit under way, asked for or only started, a child agent's too.
        assert_eq!(fence.start_git(&of("t", "g")), None);
        fence.note("item/completed", &item("t", "e", "fileChange"));
        fence.note("item/started", &item("child", "e", "fileChange"));
        assert_eq!(fence.start_git(&of("t", "g")), None);
        fence.note("item/completed", &item("child", "e", "fileChange"));
        // One refused holds nothing up, nor does a `git` that did not pass.
        drop(fence.start_edit(&of("t", "e")));
        let epoch = fence.start_git(&of("t", "g")).unwrap();
        assert!(!fence.may_run_git(&of("t", "g"), epoch, false));
        assert!(made(&fence, &of("t", "e")));
    }

    #[test]
    fn an_edit_that_came_and_went_while_a_repository_was_looked_at_shows() {
        let fence = EditFence::among(&all());
        // Under way first: not looked at.
        made(&fence, &of("t", "e"));
        let refused = fence.start_git(&of("t", "g"));
        fence.note("item/completed", &item("t", "e", "fileChange"));
        assert_eq!(refused, None);
        // Asked for, or only told of, and over before the look is.
        let epoch = fence.start_git(&of("t", "g")).unwrap();
        assert!(!made(&fence, &of("t", "e")));
        fence.note("item/completed", &item("t", "e", "fileChange"));
        assert!(!fence.may_run_git(&of("t", "g"), epoch, true));
        let epoch = fence.start_git(&of("t", "g")).unwrap();
        fence.note("item/started", &item("t", "e", "fileChange"));
        fence.note("item/completed", &item("t", "e", "fileChange"));
        assert!(!fence.may_run_git(&of("t", "g"), epoch, true));
        let epoch = fence.start_git(&of("t", "g")).unwrap();
        fence.note("item/completed", &item("t", "e", "fileChange"));
        assert!(
            !fence.may_run_git(&of("t", "g"), epoch, true),
            "its end alone told"
        );
        let epoch = fence.start_git(&of("t", "g")).unwrap();
        assert!(fence.may_run_git(&of("t", "g"), epoch, true));
    }

    #[test]
    fn what_an_edit_names_is_kept_from_its_start_to_its_end() {
        let fence = EditFence::among(&all());
        let told = |method: &str, thread: &str, kind: &str, changes: Value| {
            let item = json!({ "id": "e", "type": kind, "changes": changes });
            fence.note(method, &json!({ "threadId": thread, "item": item }));
        };
        let at = |path: &str| json!([{ "path": path, "kind": { "type": "add" } }]);
        let of_files = |thread: &str| fence.files(&of(thread, "e"));
        assert_eq!(of_files("t"), None);
        // A child agent's item may have the same id.
        told("item/started", "t", "fileChange", at("/w/a"));
        told("item/started", "child", "fileChange", at("/o/b"));
        assert_eq!(of_files("t"), edits::Named::of(&at("/w/a")));
        assert_eq!(of_files("child"), edits::Named::of(&at("/o/b")));
        assert_eq!(fence.files(&of("t", "other")), None);
        // The latest told counts, one that does not say as well.
        let updated = |changes: Value| {
            let patch = json!({ "threadId": "t", "itemId": "e", "changes": changes });
            fence.note("item/fileChange/patchUpdated", &patch);
        };
        updated(at("/o/c"));
        assert_eq!(of_files("t"), edits::Named::of(&at("/o/c")));
        updated(json!([]));
        assert_eq!(of_files("t"), None);
        // A patch still being written is of no item yet.
        updated(at("/w/a"));
        assert_eq!(of_files("t"), None);
        told("item/started", "t", "commandExecution", at("/w/a"));
        assert_eq!(of_files("t"), None);
        told("item/started", "t", "fileChange", at("/w/a"));
        told("item/completed", "t", "fileChange", at("/w/a"));
        assert_eq!(of_files("t"), None);
        assert!(of_files("child").is_some());
    }

    #[test]
    fn git_that_outlives_its_turn_still_holds_edits_up() {
        let fence = EditFence::among(&all());
        let epoch = fence.start_git(&of("t", "g")).unwrap();
        assert!(fence.may_run_git(&of("t", "g"), epoch, true));
        for end in ["turn/completed", "turn/failed", "turn/aborted"] {
            fence.note(end, &json!({ "threadId": "t", "turn": { "id": "t-1" } }));
            assert!(!made(&fence, &of("t", "e")), "let through after {end}");
            fence.note("item/completed", &item("t", "e", "fileChange"));
        }
        fence.note("item/completed", &item("t", "g", "commandExecution"));
        assert!(made(&fence, &of("t", "e")));
        fence.note("turn/completed", &json!({ "threadId": "t" }));
        assert_eq!(
            fence.start_git(&of("t", "g")),
            None,
            "nor does an edit's turn end it"
        );
    }

    /// Whatever folder each is in: an edit may be of another session's
    /// repository.
    #[test]
    fn every_session_holds_every_other_up() {
        let all = all();
        let (a, b) = (EditFence::among(&all), EditFence::among(&all));
        // `git` in one: an edit in the other is asked, and shows if it is made.
        // The same ids: each session's are its own.
        let epoch = a.start_git(&of("t", "g")).unwrap();
        assert!(a.may_run_git(&of("t", "g"), epoch, true));
        b.note("item/completed", &item("t", "g", "commandExecution"));
        assert!(!made(&b, &of("t", "e")));
        a.note("item/completed", &item("t", "g", "commandExecution"));
        // An edit in the other: `git` is asked.
        assert_eq!(a.start_git(&of("t", "g")), None);
        b.note("item/completed", &item("t", "e", "fileChange"));
        // One made while a repository is looked at.
        let epoch = a.start_git(&of("t", "g")).unwrap();
        b.note("item/started", &item("t", "e", "fileChange"));
        b.note("item/completed", &item("t", "e", "fileChange"));
        assert!(!a.may_run_git(&of("t", "g"), epoch, true));
        // A session's end takes its own with it, and no one else's, and an
        // edit it left shows.
        made(&a, &of("t", "mine"));
        made(&b, &of("t", "e"));
        drop(b);
        assert_eq!(a.start_git(&of("t", "g")), None);
        a.note("item/completed", &item("t", "mine", "fileChange"));
        let b = EditFence::among(&all);
        let epoch = a.start_git(&of("t", "g")).unwrap();
        made(&b, &of("t", "e"));
        drop(b);
        assert!(!a.may_run_git(&of("t", "g"), epoch, true));
        let b = EditFence::among(&all);
        b.start_git(&of("t", "g")).unwrap();
        assert!(!a.start_edit(&of("t", "e")).is_clear);
        drop(b);
        assert!(made(&a, &of("t", "e")));
    }

    /// Nothing is written while a person has yet to answer, for hours maybe.
    #[test]
    fn an_edit_a_person_is_asked_about_holds_nothing_up_until_they_say_yes() {
        let all = all();
        let (a, b) = (EditFence::among(&all), EditFence::among(&all));
        b.note("item/started", &item("t", "e", "fileChange"));
        let mut asked = b.start_edit(&of("t", "e"));
        asked.ask();
        // Told of late, it still waits.
        b.note("item/started", &item("t", "e", "fileChange"));
        let epoch = a.start_git(&of("t", "g")).unwrap();
        // Yes: under way, and it shows.
        asked.accept();
        assert!(!a.may_run_git(&of("t", "g"), epoch, true));
        assert_eq!(a.start_git(&of("t", "g")), None);
        b.note("item/completed", &item("t", "e", "fileChange"));
        // No: nothing was made.
        let mut asked = b.start_edit(&of("t", "e"));
        asked.ask();
        let epoch = a.start_git(&of("t", "g")).unwrap();
        drop(asked);
        assert!(a.may_run_git(&of("t", "g"), epoch, true));
    }

    /// Codex may ask for one edit's approval more than once: what becomes of
    /// one takes nothing back that another was given.
    #[test]
    fn an_edits_approvals_do_not_undo_one_another() {
        let fence = EditFence::among(&all());
        let edit = || fence.start_edit(&of("t", "e"));
        let is_free = || {
            let epoch = fence.start_git(&of("t", "g"));
            epoch.is_some_and(|epoch| !fence.may_run_git(&of("t", "g"), epoch, false))
        };
        let end = || fence.note("item/completed", &item("t", "e", "fileChange"));
        // One given, and another asked of a person, then refused.
        edit().accept();
        let mut second = edit();
        second.ask();
        assert!(!is_free(), "a person is asked");
        drop(second);
        assert!(!is_free(), "refused");
        end();
        assert!(is_free());
        // One still looked at.
        let (first, mut second) = (edit(), edit());
        second.ask();
        drop(second);
        assert!(!is_free());
        drop(first);
        assert!(is_free());
        // Two a person is asked about: a no to one is not a yes to the other,
        // and the item told of late does not begin it.
        let (mut first, mut second) = (edit(), edit());
        first.ask();
        second.ask();
        drop(first);
        fence.note("item/started", &item("t", "e", "fileChange"));
        assert!(is_free());
        second.accept();
        assert!(!is_free());
        end();
        // A yes once it has ended holds nothing up, not even one of its id.
        let mut late = edit();
        late.ask();
        end();
        let mut next = edit();
        next.ask();
        late.accept();
        assert!(is_free());
    }
}
