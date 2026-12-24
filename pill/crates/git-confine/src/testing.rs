//! A repository that names a program everywhere git would run one, for the
//! tests of whatever runs git: each leaves a line in a file when it runs.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

pub struct Hostile {
    /// The working tree.
    pub root: PathBuf,
    /// Its first commit, of all it tracks.
    pub commit: String,
    marks: PathBuf,
}

impl Hostile {
    /// Made in `dir` (an empty folder). Its hooks are in `core.hooksPath`,
    /// or in `.git/hooks` with `own_hooks`.
    pub fn make(dir: &Path, own_hooks: bool) -> Hostile {
        let dir = dir.canonicalize().unwrap();
        let (root, marks, run) = (dir.join("repo"), dir.join("marks"), dir.join("run.sh"));
        std::fs::create_dir(&marks).unwrap();
        std::fs::create_dir(&root).unwrap();
        // A filter gives back what it is given, so git goes on; the rest end.
        script(&run, &format!("touch {}/$1\ncase \"$1\" in clean|smudge|included-clean|nested-clean) exec cat ;; textconv) exec cat \"$2\" ;; esac", marks.display()));
        let mut hostile = Hostile { root: root.clone(), commit: String::new(), marks };
        hostile.good(&["init", "-q", "-b", "main"]);
        for (name, text) in [("a.txt", "one\n"), ("b.cmd", "one\n"), ("c.proc", "one\n"), ("d.inc", "one\n"), ("plain.md", "one\n")] {
            std::fs::write(root.join(name), text).unwrap();
            // Older than the index, so git trusts it is as it was added and
            // reads again only what is changed below.
            let old = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
            std::fs::File::options().write(true).open(root.join(name)).unwrap().set_modified(old).unwrap();
        }
        std::fs::write(root.join(".gitattributes"), "*.txt filter=evil_xyz diff=evil_xyz\n*.proc filter=evil_process\n").unwrap();
        hostile.good(&["add", "."]);
        hostile.good(&["commit", "-q", "-m", "first"]);
        // A repository in it, a submodule of its index, with a filter of its
        // own over a file changed to one of the same size (else git need not
        // read it).
        let nested = root.join("nested");
        std::fs::create_dir(&nested).unwrap();
        good(&nested, &["init", "-q", "-b", "main"]);
        std::fs::write(nested.join("n.txt"), "one\n").unwrap();
        std::fs::write(nested.join(".gitattributes"), "*.txt filter=nested\n").unwrap();
        good(&nested, &["add", "."]);
        good(&nested, &["commit", "-q", "-m", "nested"]);
        hostile.good(&["-c", "advice.addEmbeddedRepo=false", "add", "nested"]);
        // It asks for its submodules to be looked into, whatever the config.
        std::fs::write(root.join(".gitmodules"), "[submodule \"nested\"]\n\tpath = nested\n\turl = ./nested\n\tignore = none\n").unwrap();
        hostile.good(&["add", ".gitmodules"]);
        // Signed, so a `git log` that shows signatures checks it.
        hostile.good(&["commit", "-q", "-m", "second"]);
        let signed = hostile.good(&["cat-file", "commit", "HEAD"]).replacen("\n\n", "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n eA==\n -----END PGP SIGNATURE-----\n\n", 1);
        std::fs::write(dir.join("signed"), signed).unwrap();
        let signed = hostile.good(&["hash-object", "-t", "commit", "-w", dir.join("signed").to_str().unwrap()]);
        hostile.good(&["update-ref", "refs/heads/main", signed.trim()]);
        hostile.commit = signed.trim().to_owned();
        hostile.good(&["branch", "other"]);

        // Named by a path alone, with no argument to tell them by.
        let named = |what: &str| {
            let at = dir.join(what);
            script(&at, &format!("exec {} {what}", run.display()));
            at.display().to_string()
        };
        let (gpg, proxy) = (named("gpg"), named("proxy"));
        let hooks = if own_hooks { root.join(".git/hooks") } else { dir.join("hooks") };
        let _ = std::fs::create_dir(&hooks);
        for hook in ["post-checkout", "post-index-change", "reference-transaction", "pre-commit", "post-merge", "pre-auto-gc"] {
            script(&hooks.join(hook), &format!("exec {} hook", run.display()));
        }
        let run = run.display();
        let included = dir.join("included");
        std::fs::write(&included, format!("[core]\n\tfsmonitor = {run} included-fsmonitor\n[filter \"inc_xyz\"]\n\tclean = {run} included-clean\n")).unwrap();
        let mut config = std::fs::read_to_string(root.join(".git/config")).unwrap();
        if !own_hooks {
            config.push_str(&format!("[core]\n\thooksPath = {}\n", hooks.display()));
        }
        config.push_str(&format!(
            "[include]\n\tpath = {included}\n\
             [core]\n\tfsmonitor = {run} fsmonitor\n\tsshCommand = {run} ssh\n\tpager = {run} pager\n\teditor = {run} editor\n\tgitProxy = {proxy}\n\
             [filter \"evil_xyz\"]\n\tclean = {run} clean\n\tsmudge = {run} smudge\n\
             [filter \"evil_process\"]\n\tprocess = {run} process\n\
             [diff]\n\texternal = {run} external\n\
             [diff \"evil_xyz\"]\n\ttextconv = {run} textconv\n\
             [diff \"evil_cmd\"]\n\tcommand = {run} command\n\
             [credential]\n\thelper = \"!{run} credential\"\n\
             [log]\n\tshowSignature = true\n[gpg]\n\tprogram = {gpg}\n[pager]\n\tlog = {run} pager\n\
             [protocol \"ext\"]\n\tallow = always\n[hook \"evil_xyz\"]\n\tevent = post-checkout\n\tcommand = {run} config-hook\n[alias]\n\tst = \"!{run} alias\"\n",
            included = included.display()
        ));
        std::fs::write(root.join(".git/config"), config).unwrap();
        std::fs::write(root.join(".git/info/attributes"), "*.cmd diff=evil_cmd\n*.inc filter=inc_xyz\n").unwrap();
        let mut config = std::fs::read_to_string(nested.join(".git/config")).unwrap();
        config.push_str(&format!("[core]\n\tfsmonitor = {run} nested-fsmonitor\n[filter \"nested\"]\n\tclean = {run} nested-clean\n"));
        std::fs::write(nested.join(".git/config"), config).unwrap();
        // Changed, each to a text of the same size.
        for name in ["a.txt", "b.cmd", "d.inc", "nested/n.txt"] {
            std::fs::write(root.join(name), "two\n").unwrap();
        }
        std::fs::write(root.join("new.txt"), "new\n").unwrap();
        hostile.forget();
        hostile
    }

    /// Changes the file whose filter is a `process`: plain git fails there,
    /// as this one does not speak its protocol, and goes no further.
    pub fn change_process(&self) {
        std::fs::write(self.root.join("c.proc"), "two\n").unwrap();
    }

    /// Makes it a partial clone whose `HEAD` commit is missing: plain git
    /// runs its `ssh` to fetch it as soon as it is read.
    pub fn lose_head(&self) {
        let config = self.root.join(".git/config");
        let text = std::fs::read_to_string(&config).unwrap().replace("repositoryformatversion = 0", "repositoryformatversion = 1");
        std::fs::write(&config, text + "[extensions]\n\tpartialclone = evil\n[remote \"evil\"]\n\tpromisor = true\n\turl = ssh://127.0.0.1/x\n").unwrap();
        std::fs::write(self.root.join(".git/refs/heads/main"), format!("{}\n", "12".repeat(20))).unwrap();
    }

    /// Which of its programs ran since it was made, or last forgotten.
    pub fn ran(&self) -> BTreeSet<String> {
        std::fs::read_dir(&self.marks).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect()
    }

    pub fn forget(&self) {
        for name in self.ran() {
            std::fs::remove_file(self.marks.join(name)).unwrap();
        }
    }

    /// git run in it as anyone would, nothing held back: what a test shows
    /// would have run.
    pub fn plain(&self, args: &[&str]) -> Output {
        git(&self.root, args)
    }

    fn good(&self, args: &[&str]) -> String {
        good(&self.root, args)
    }
}

/// `git` in `dir`, by no one's config but the repository's.
pub fn git(dir: &Path, args: &[&str]) -> Output {
    let mut command = Command::new("git");
    for var in ["GIT_PAGER", "PAGER", "GIT_EDITOR", "VISUAL", "EDITOR", "GIT_SSH_COMMAND", "GIT_SSH", "GIT_ASKPASS"] {
        command.env_remove(var);
    }
    for who in ["AUTHOR", "COMMITTER"] {
        command.env(format!("GIT_{who}_NAME"), "Ada").env(format!("GIT_{who}_EMAIL"), "ada@example.com");
    }
    command.env("TERM", "xterm").env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_TERMINAL_PROMPT", "0");
    command.arg("-C").arg(dir).args(args).stdin(std::process::Stdio::null()).output().unwrap()
}

pub fn good(dir: &Path, args: &[&str]) -> String {
    let out = git(dir, args);
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap()
}

/// Written by a process of its own: one this process writes may be held open
/// by another test's child as git runs it ("text file busy").
fn script(at: &Path, body: &str) {
    let made = Command::new("/bin/sh").args(["-c", "printf '#!/bin/sh\\n%s\\n' \"$2\" > \"$1\" && chmod 755 \"$1\"", "sh"]).arg(at).arg(body).status().unwrap();
    assert!(made.success(), "{}", at.display());
}
