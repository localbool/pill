use super::*;

#[test]
fn only_settings_that_say_how_data_is_read_are_carried() {
    let yes = |key: &str, value: Option<&str>| carried(key, value).map(|(section, name, value)| format!("{section}.{name}={value}"));
    assert_eq!(yes("core.autocrlf", Some("Input")).as_deref(), Some("core.autocrlf=input"));
    assert_eq!(yes("core.filemode", Some("off")).as_deref(), Some("core.filemode=false"));
    assert_eq!(yes("core.symlinks", None).as_deref(), Some("core.symlinks=true"));
    for (key, value) in [
        ("core.logallrefupdates", "always"),
        ("core.fsmonitor", "true"),
        ("core.fsmonitor", "/bin/evil"),
        ("core.hookspath", "hooks"),
        ("core.worktree", "/home/ada"),
        ("core.autocrlf", "true\n[core]\n\tfsmonitor = /bin/evil"),
        ("extensions.refstorage", "reftable:///elsewhere"),
        ("extensions.worktreeconfig", "true"),
        ("include.path", "evil"),
        ("filter.x.clean", "true"),
        ("hook.x.command", "true"),
    ] {
        assert_eq!(yes(key, Some(value)), None, "{key} = {value}");
    }
}

fn all(all: &[(&str, &str)]) -> Settings {
    all.iter().map(|(key, value)| ((*key).to_owned(), Some((*value).to_owned()))).collect()
}

#[test]
fn a_partial_clones_remote_is_named_but_leads_nowhere() {
    let read = all(&[("extensions.partialclone", "origin"), ("remote.origin.url", "ext::evil"), ("remote.origin.uploadpack", "evil"), ("remote.pill-none.url", "ext::evil"), ("remote.pill-none.fetch", "evil"), ("core.eol", "lf"), ("core.eol", "crlf")]);
    let text = own_config(&read, &[], false, Asks::Upstreams, Path::new("/own"));
    assert!(!text.contains("evil"), "{text}");
    assert!(text.contains("repositoryformatversion = 1") && text.contains("file:///dev/null/none") && text.contains("eol = crlf") && !text.contains("eol = lf\n"), "{text}");
    // Nor by a remote of that very name, where the remotes are asked for.
    let text = own_config(&read, &[], false, Asks::Remotes, Path::new("/own"));
    assert_eq!(text.matches("evil").count(), 1, "origin's address alone: {text}");
}

#[test]
fn only_what_is_asked_of_the_config_is_said() {
    let read = all(&[("branch.a.b.remote", "origin"), ("branch.a.b.merge", "refs/heads/a.b"), ("branch.a.b.mergeoptions", "-s evil"), ("remote.origin.url", "u"), ("remote.origin.fetch", "f"), ("remote.origin.uploadpack", "evil"), ("remote.origin.proxy", "evil")]);
    let asked = |asks: Asks| read.iter().filter(|(key, _)| asks.of(key)).map(|(key, _)| key.as_str()).collect::<Vec<_>>();
    assert_eq!(asked(Asks::Nothing), [""; 0]);
    assert_eq!(asked(Asks::Upstreams), ["branch.a.b.remote", "branch.a.b.merge", "remote.origin.fetch"]);
    assert_eq!(asked(Asks::Remotes), ["branch.a.b.remote", "branch.a.b.merge", "remote.origin.url", "remote.origin.fetch"]);
    assert_eq!(asked(Asks::Key("Remote.origin.URL")), ["remote.origin.url"]);
    assert!(!Asks::Key("include.path").of("include.path") && !Asks::Key("includeIf.gitdir:/.path").of("includeif.gitdir:/.path"), "it would be followed");
}

#[test]
fn a_value_cannot_end_its_line_or_its_quotes() {
    assert_eq!(written("remote.o.url", "a\"]\\ # ;").unwrap(), "[remote \"o\"]\n\turl = \"a\\\"]\\\\ # ;\"\n");
    assert_eq!(written("remote.a\"]b\\.url", "u").unwrap(), "[remote \"a\\\"]b\\\\\"]\n\turl = \"u\"\n");
    for bad in ["a\nlfs.extension.evil.clean=evil", "a\rb", "a\tb", "a\0b", "a\u{85}b"] {
        assert_eq!(written("branch.main.merge", bad), None, "{bad:?}");
    }
    // In a name too: git lets all but a line's end and a NUL into one.
    for at in ['\n', '\r', '\t', '\0', '\u{1}', '\u{1f}', '\u{7f}', '\u{85}'] {
        for key in [format!("branch.a{at}b.merge"), format!("remote.a{at}b.url"), format!("branch.{at}.remote"), format!("branch{at}.a.merge"), format!("branch.a.merge{at}")] {
            assert_eq!(written(&key, "v"), None, "{key:?}");
        }
    }
    for bad in ["remote.a\nb.url", "remote]\n.x", "core.a b", "core", "remote.o.u=l"] {
        assert_eq!(written(bad, "v"), None, "{bad:?}");
    }
}

#[test]
fn what_would_undo_the_guard_is_refused() {
    let guard = |args: &[&str]| guarded(args, command_at(args).unwrap_or(args.len())).map(|args| args.iter().map(|arg| arg.to_str().unwrap().to_owned()).collect::<Vec<_>>());
    for args in [
        &["-C", "/x", "status"][..],
        &["-C/x", "status"],
        &["--git-dir=/x", "status"],
        &["--git-dir", "/x", "status"],
        &["--work-tree", "/x", "status"],
        &["--exec-path=/x", "status"],
        &["diff", "--ext-diff"],
        &["diff", "--ext-d"],
        &["log", "-p", "--textconv"],
        &["diff", "--ignore-submodules=none"],
        &["status", "--ignore-subm=untracked"],
        &["cat-file", "--filters", "HEAD:a"],
        &["diff", "--submodule"],
        &["diff", "--submodule=log"],
        &["log", "-p", "--submod=diff"],
        &["cat-file", "--textconv", "HEAD:a"],
    ] {
        assert!(guard(args).is_err(), "{args:?}");
    }
    for command in ["diff", "diff-index", "diff-files", "diff-tree", "show", "log"] {
        assert_eq!(guard(&["-c", "a.b=c", command, "HEAD"]).unwrap(), ["-c", "a.b=c", command, "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "HEAD"]);
    }
    assert!(guard(&["status", "--ignore-submodules=all", "--", "--ext-diff"]).is_ok() && guard(&["diff", "--submodule=short"]).is_ok());
    assert!(guard(&["rev-list", "--filter=blob:none", "HEAD"]).is_ok() && guard(&["diff", "--ignore-space-change"]).is_ok());
}

/// `C:\a&b` as the system takes a junction to it: no shell reads it.
#[test]
fn a_junction_holds_its_path_as_it_is() {
    let wide = |text: &str| text.encode_utf16().collect::<Vec<_>>();
    let point = mount_point(&wide(r"C:\a&b %PATH%")).unwrap();
    let number = |at: usize| usize::from(u16::from_le_bytes([point[at], point[at + 1]]));
    assert_eq!(&point[..4], &0xA000_0003u32.to_le_bytes());
    assert_eq!(number(4), point.len() - 8);
    let name = |at: usize, len: usize| String::from_utf16(&point[16 + at..16 + at + len].chunks(2).map(|two| u16::from_le_bytes([two[0], two[1]])).collect::<Vec<_>>()).unwrap();
    assert_eq!(name(number(8), number(10)), r"\??\C:\a&b %PATH%");
    assert_eq!(name(number(12), number(14)), r"C:\a&b %PATH%");
    for bad in [r"\\server\share", r"C:a", "/tmp", "", "C:\\a\0b"] {
        assert_eq!(mount_point(&wide(bad)), None, "{bad:?}");
    }
    assert_eq!(mount_point(&wide(&format!(r"C:\{}", "a".repeat(9000)))), None);
}

#[cfg(unix)]
mod real_git {
    use super::super::testing::{git, good, name_a_pack_of, Hostile};
    use super::*;

    struct Dir(PathBuf);
    impl Dir {
        fn new() -> Dir {
            Dir(std::mem::ManuallyDrop::new(Private::make().unwrap()).0.clone())
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn command(held: &Held, dir: &Path) -> Command {
        let mut command = Command::new("git");
        held.apply(&mut command);
        command.current_dir(dir).stdin(Stdio::null());
        command
    }

    fn held(dir: &Path, args: &[&str]) -> Result<Held, String> {
        hold(Path::new("git"), dir, args)
    }

    fn run(dir: &Path, args: &[&str]) -> (bool, String, String) {
        let held = held(dir, args).unwrap();
        let out = command(&held, dir).output().unwrap();
        (out.status.success(), String::from_utf8(held.answer(out.stdout)).unwrap(), held.finish(&String::from_utf8_lossy(&out.stderr)).unwrap())
    }

    fn refused(dir: &Path, args: &[&str]) -> String {
        held(dir, args).map(|held| held.args.clone()).expect_err(&format!("git {args:?} is refused"))
    }

    /// A repository with a commit, at `name` in `dir`.
    fn repo(dir: &Path, name: &str) -> PathBuf {
        let at = dir.join(name);
        std::fs::create_dir(&at).unwrap();
        good(&at, &["init", "-q", "-b", "main"]);
        std::fs::write(at.join("f"), format!("{name}\n")).unwrap();
        good(&at, &["add", "."]);
        good(&at, &["commit", "-q", "-m", name]);
        at
    }

    use std::os::unix::fs::symlink;

    /// Each command runs its programs as plain git (so the test would see
    /// one), and none of them confined.
    #[test]
    fn nothing_a_hostile_repository_names_is_run() {
        let cases: &[(&[&str], &[&str])] = &[
            (&["status", "--porcelain"], &["clean", "included-clean", "fsmonitor", "nested-clean"]),
            (&["diff", "HEAD"], &["external", "nested-clean"]),
            (&["diff", "--no-ext-diff", "HEAD"], &["textconv", "clean", "nested-clean"]),
            (&["add", "a.txt", "d.inc"], &["clean", "included-clean", "fsmonitor", "hook"]),
            (&["add", "c.proc"], &["process"]),
            (&["add", "-A"], &["nested-fsmonitor"]),
            (&["restore", "--source=HEAD", "--staged", "--worktree", "a.txt"], &["smudge", "hook"]),
            (&["checkout", "-q", "-f", "other"], &["smudge", "hook"]),
            (&["update-ref", "refs/heads/more", "HEAD"], &["hook"]),
            (&["log", "-1"], &["gpg"]),
            (&["log", "-1", "-p", "--ext-diff", "HEAD~1"], &["external"]),
            (&["diff-index", "-p", "HEAD"], &["nested-fsmonitor"]),
            (&["diff-files", "-p"], &["nested-fsmonitor"]),
            (&["commit", "--allow-empty"], &["editor", "hook"]),
            (&["fetch", "ssh://127.0.0.1:1/x"], &["ssh"]),
            (&["fetch", "git://127.0.0.1:1/x"], &["proxy"]),
            (&["st"], &["alias"]),
        ];
        for own_hooks in [false, true] {
            for (args, would) in cases {
                let (plain, confined) = (Dir::new(), Dir::new());
                let hostile = Hostile::make(&plain.0, own_hooks);
                if args.contains(&"c.proc") {
                    hostile.change_process();
                }
                hostile.plain(args);
                let ran = hostile.ran();
                for name in *would {
                    assert!(ran.contains(*name), "plain git {args:?} runs {name} (own hooks: {own_hooks}); it ran {ran:?}");
                }
                // (`add` runs git in a submodule of its index, whatever it is
                // told: its callers leave none there. `--ext-diff` is refused.)
                if args == &["add", "-A"] || args.contains(&"--ext-diff") {
                    continue;
                }
                let hostile = Hostile::make(&confined.0, own_hooks);
                if args.contains(&"c.proc") {
                    hostile.change_process();
                }
                run(&hostile.root, args);
                assert_eq!(hostile.ran(), Default::default(), "git {args:?}, own hooks: {own_hooks}");
            }
        }
    }

    #[test]
    fn a_credential_helper_is_not_run() {
        let dir = Dir::new();
        let hostile = Hostile::make(&dir.0, false);
        let ask = |mut command: Command| {
            let mut child = command.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
            child.stdin.take().unwrap().write_all(b"protocol=https\nhost=example.com\n\n").unwrap();
            child.wait().unwrap();
        };
        let mut plain = Command::new("git");
        plain.current_dir(&hostile.root).args(["credential", "fill"]).env("GIT_TERMINAL_PROMPT", "0").env("GIT_ASKPASS", "true");
        ask(plain);
        assert!(hostile.ran().contains("credential"));
        hostile.forget();
        let held = held(&hostile.root, &["credential", "fill"]).unwrap();
        let mut confined = command(&held, &hostile.root);
        confined.env("GIT_ASKPASS", "true").env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_CONFIG_NOSYSTEM", "1");
        ask(confined);
        assert_eq!(hostile.ran(), Default::default());
    }

    /// A partial clone's missing objects are fetched as they are read, by a
    /// program its config names: no filter, and no more than a `rev-parse`.
    #[test]
    fn a_missing_object_is_not_fetched() {
        let dir = Dir::new();
        let hostile = Hostile::make(&dir.0, false);
        hostile.lose_head();
        for args in [&["rev-parse", "--verify", "HEAD^{commit}"][..], &["log", "-1"], &["for-each-ref", "--contains", "HEAD"]] {
            hostile.plain(args);
            assert!(hostile.ran().contains("ssh"), "plain git {args:?}: {:?}", hostile.ran());
            hostile.forget();
            // One that does not know GIT_NO_LAZY_FETCH (before 2.44) tries.
            let held = held(&hostile.root, args).unwrap();
            assert!(!command(&held, &hostile.root).env_remove("GIT_NO_LAZY_FETCH").output().unwrap().status.success());
            assert_eq!(hostile.ran(), Default::default(), "git {args:?}");
        }
    }

    /// (git pages to a terminal alone, so none runs in a test: what it would
    /// run is asked.)
    #[test]
    fn the_pager_and_the_editor_are_not_the_repositorys() {
        let dir = Dir::new();
        let hostile = Hostile::make(&dir.0, false);
        for (var, theirs, ours) in [("GIT_PAGER", "run.sh pager", "cat\n"), ("GIT_EDITOR", "run.sh editor", "true\n")] {
            assert!(String::from_utf8(hostile.plain(&["var", var]).stdout).unwrap().contains(theirs));
            assert_eq!(run(&hostile.root, &["var", var]).1, ours);
        }
    }

    /// The member's own config still holds: a filter they set up for all
    /// their repositories (as `git lfs install` does) is run.
    #[test]
    fn a_filter_of_the_members_own_is_run() {
        let dir = Dir::new();
        let hostile = Hostile::make(&dir.0, false);
        let own = dir.0.join("gitconfig");
        std::fs::write(&own, "[filter \"evil_xyz\"]\n\tclean = tr a-z A-Z\n").unwrap();
        let held = held(&hostile.root, &["add", "a.txt"]).unwrap();
        assert!(command(&held, &hostile.root).env("GIT_CONFIG_GLOBAL", &own).status().unwrap().success());
        assert_eq!(hostile.ran(), Default::default());
        assert_eq!(good(&hostile.root, &["cat-file", "blob", ":a.txt"]), "TWO\n");
    }

    /// The guest writes `.git/config` while git runs: what it says then is
    /// not read either.
    #[test]
    fn a_config_written_after_the_look_at_it_is_not_read() {
        let dir = Dir::new();
        let hostile = Hostile::make(&dir.0, false);
        let config = hostile.root.join(".git/config");
        let evil = std::fs::read(&config).unwrap();
        std::fs::write(&config, "[core]\n\trepositoryformatversion = 0\n").unwrap();
        let held = held(&hostile.root, &["diff", "HEAD"]).unwrap();
        std::fs::write(&config, evil).unwrap();
        assert!(command(&held, &hostile.root).output().unwrap().status.success());
        assert_eq!(hostile.ran(), Default::default());
    }

    #[test]
    fn a_config_that_is_a_link_or_a_pipe_is_no_way_round() {
        let dir = Dir::new();
        let hostile = Hostile::make(&dir.0, false);
        let config = hostile.root.join(".git/config");
        std::fs::rename(&config, dir.0.join("outside")).unwrap();
        symlink(dir.0.join("outside"), &config).unwrap();
        assert!(refused(&hostile.root, &["status"]).contains("leads out of"));
        std::fs::remove_file(&config).unwrap();
        assert!(Command::new("mkfifo").arg(&config).status().unwrap().success());
        assert!(refused(&hostile.root, &["status"]).contains("not a regular file"));
        assert_eq!(hostile.ran(), Default::default());
    }

    #[test]
    fn a_work_tree_the_config_names_is_not_believed() {
        let dir = Dir::new();
        let (own, elsewhere) = (repo(&dir.0, "own"), repo(&dir.0, "elsewhere"));
        good(&own, &["config", "core.worktree", elsewhere.to_str().unwrap()]);
        for args in [&["status"][..], &["rev-parse", "--show-toplevel"], &["checkout", "-f", "main"]] {
            assert!(refused(&own, args).contains("elsewhere"), "{args:?}");
        }
        good(&own, &["--work-tree=.", "config", "core.worktree", ".."]);
        assert_eq!(run(&own, &["rev-parse", "--show-toplevel"]).1.trim(), own.to_str().unwrap(), "its own place, said");
    }

    /// What git writes lands in the repository, a linked worktree's too.
    #[test]
    fn a_checkout_a_fetch_and_their_logs_are_the_repositorys() {
        let dir = Dir::new();
        let (from, to, tree) = (dir.0.join("from"), dir.0.join("to"), dir.0.join("tree"));
        for at in [&from, &to] {
            std::fs::create_dir(at).unwrap();
            good(at, &["init", "-q", "-b", "main"]);
        }
        std::fs::write(from.join("f"), "one\n").unwrap();
        good(&from, &["add", "."]);
        good(&from, &["commit", "-q", "-m", "first"]);
        let bundle = dir.0.join("bundle");
        good(&from, &["bundle", "create", "-q", bundle.to_str().unwrap(), "main"]);
        let (ok, _, err) = run(&to, &["-c", "protocol.file.allow=always", "fetch", "-q", bundle.to_str().unwrap(), "main:refs/heads/got"]);
        assert!(ok, "{err}");
        assert!(run(&to, &["checkout", "-q", "got"]).0);
        assert_eq!(good(&to, &["status", "--porcelain", "--branch"]), "## got\n");
        assert!(!to.join(".git/logs/refs/heads/got").exists(), "no log made");

        good(&to, &["worktree", "add", "-q", "-b", "side", tree.to_str().unwrap()]);
        good(&to, &["pack-refs", "--all"]);
        let (ok, _, err) = run(&tree, &["checkout", "-q", "got"]);
        assert!(!ok && err.contains("/to'"), "a branch checked out elsewhere is refused, in the repository's words: {err}");
        assert!(run(&tree, &["checkout", "-q", "-b", "more"]).0);
        assert!(run(&tree, &["update-ref", "-d", "refs/heads/side"]).0, "out of packed-refs");
        assert_eq!(good(&tree, &["for-each-ref", "--format=%(refname:short)"]), "got\nmore\n");
        assert_eq!(good(&to, &["symbolic-ref", "--short", "HEAD"]), "got\n");
    }

    #[test]
    fn a_shallow_clone_made_whole_is_whole() {
        let dir = Dir::new();
        let (from, to) = (dir.0.join("from"), dir.0.join("to"));
        std::fs::create_dir(&from).unwrap();
        good(&from, &["init", "-q", "-b", "main"]);
        for n in ["1", "2", "3"] {
            good(&from, &["commit", "-q", "--allow-empty", "-m", n]);
        }
        let url = format!("file://{}", from.display());
        good(&dir.0, &["clone", "-q", "--depth", "1", &url, to.to_str().unwrap()]);
        assert_eq!(run(&to, &["rev-list", "--count", "HEAD"]).1, "1\n");
        let (ok, _, err) = run(&to, &["-c", "protocol.file.allow=always", "fetch", "-q", "--unshallow", &url]);
        assert!(ok, "{err}");
        assert!(!to.join(".git/shallow").exists());
        assert_eq!(good(&to, &["rev-list", "--count", "FETCH_HEAD"]), "3\n");
    }

    /// A worktree made, used by plain git, and removed: whole, and with
    /// nothing the repository names run.
    #[test]
    fn a_worktree_is_made_and_removed_whole() {
        for own_hooks in [false, true] {
            let dir = Dir::new();
            let hostile = Hostile::make(&dir.0, own_hooks);
            hostile.plain(&["worktree", "add", "-q", "--detach", dir.0.join("plain").to_str().unwrap()]);
            assert!(hostile.ran().contains("smudge") && hostile.ran().contains("hook"), "{:?}", hostile.ran());
            hostile.plain(&["worktree", "remove", "--force", dir.0.join("plain").to_str().unwrap()]);
            hostile.forget();

            let tree = dir.0.join("tree");
            let at = tree.to_str().unwrap();
            let (ok, _, err) = run(&hostile.root, &["worktree", "add", "-b", "side", at, "HEAD"]);
            assert!(ok, "{err}");
            assert_eq!(hostile.ran(), Default::default(), "own hooks: {own_hooks}");
            assert_eq!(std::fs::read_to_string(tree.join("a.txt")).unwrap(), "one\n");
            let admin = hostile.root.join(".git/worktrees/tree");
            assert_eq!(std::fs::read_to_string(tree.join(".git")).unwrap(), format!("gitdir: {}\n", admin.display()));
            assert_eq!(good(&tree, &["symbolic-ref", "--short", "HEAD"]), "side\n");
            assert_eq!(find_repo(&tree).unwrap().unwrap().common_dir, hostile.root.join(".git"));
            hostile.forget();
            // (git removes none with a submodule in it but by force.)
            assert!(run(&hostile.root, &["worktree", "remove", "--force", at]).0);
            assert!(run(&hostile.root, &["branch", "-D", "side"]).0);
            assert!(!tree.exists() && !admin.exists());
            assert_eq!(hostile.ran(), Default::default(), "own hooks: {own_hooks}");
        }
    }

    #[test]
    fn a_folder_in_no_repository_is_said_to_be() {
        let dir = Dir::new();
        let (ok, _, err) = run(&dir.0, &["status"]);
        assert!(!ok && err.contains("not a git repository"), "{err}");
        assert!(run(&dir.0, &["init", "-q"]).0);
        assert!(run(&dir.0, &["status"]).0);
    }

    /// Asked where it is, a repository answers of itself, and runs nothing.
    #[test]
    fn where_a_repository_is_is_said_as_plain_git_says_it() {
        let dir = Dir::new();
        let hostile = Hostile::make(&dir.0, false);
        hostile.lose_head();
        let sub = hostile.root.join("sub");
        std::fs::create_dir(&sub).unwrap();
        for args in [
            &["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir", "--git-path", "info/exclude", "--git-path", "shallow"][..],
            &["rev-parse", "--show-prefix", "--is-inside-work-tree", "--is-shallow-repository"],
            &["config", "--get", "remote.evil.url"],
            &["config", "--no-includes", "--local", "--get", "remote.evil.url"],
        ] {
            let plain = String::from_utf8(git(&sub, args).stdout).unwrap();
            assert_eq!(run(&sub, args).1, plain, "git {args:?}");
        }
        assert_eq!(hostile.ran(), Default::default());
        assert!(refused(&sub, &["config", "a.b", "c"]).contains("only asked one setting"));
        assert!(refused(&sub, &["config", "--list"]).contains("only asked one setting"));
        // An include's word is not taken: it may be any file of this machine.
        std::fs::write(dir.0.join("private"), "[remote \"origin\"]\n\turl = secret\n").unwrap();
        good(&hostile.root, &["-c", "core.fsmonitor=false", "config", "--add", "include.path", dir.0.join("private").to_str().unwrap()]);
        assert!(String::from_utf8(git(&sub, &["config", "--get", "remote.origin.url"]).stdout).unwrap().contains("secret"));
        assert!(!run(&sub, &["config", "--get", "remote.origin.url"]).0);
    }

    /// Inside a `.git`, or a bare repository, is no working tree.
    #[test]
    fn a_git_folder_is_no_working_tree() {
        let dir = Dir::new();
        let own = repo(&dir.0, "own");
        good(&dir.0, &["clone", "-q", "--bare", own.to_str().unwrap(), "bare.git"]);
        for at in [own.join(".git"), own.join(".git/refs"), dir.0.join("bare.git")] {
            assert_eq!(run(&at, &["rev-parse", "--is-inside-work-tree"]).1, "false\n", "{}", at.display());
            assert!(!run(&at, &["rev-parse", "--show-toplevel"]).0 && !run(&at, &["status"]).0, "{}", at.display());
            assert!(run(&at, &["log", "-1"]).0);
        }
    }

    #[test]
    fn worktrees_are_listed_as_plain_git_lists_them() {
        let dir = Dir::new();
        let own = repo(&dir.0, "own");
        good(&own, &["worktree", "add", "-q", "-b", "side", dir.0.join("tree").to_str().unwrap()]);
        let bare = dir.0.join("bare.git");
        good(&dir.0, &["clone", "-q", "--bare", own.to_str().unwrap(), bare.to_str().unwrap()]);
        good(&bare, &["worktree", "add", "-q", "-b", "b", dir.0.join("of-bare").to_str().unwrap()]);
        for at in [&own, &dir.0.join("tree"), &bare, &dir.0.join("of-bare")] {
            assert_eq!(run(at, &["worktree", "list", "--porcelain"]).1, good(at, &["worktree", "list", "--porcelain"]), "{}", at.display());
        }
    }

    // ------------------------------------------- links that lead out of it

    /// Through a link anywhere in it git writes, or takes away, a file
    /// outside the repository: shown with plain git, and refused.
    #[test]
    fn a_link_in_the_repository_is_not_written_through() {
        // What is a link, where in `outside` it leads, and what git is told.
        let cases: &[(&str, &str, &[&str])] = &[
            (".git/refs/heads", "folder", &["branch", "made"]),
            (".git/refs/heads", "folder", &["update-ref", "refs/heads/made", "HEAD"]),
            (".git/refs/heads", "folder", &["branch", "-D", "victim"]),
            (".git/refs/tags", "folder", &["tag", "made"]),
            (".git/logs/refs/heads", "folder", &["branch", "made"]),
            (".git/logs/HEAD", "file", &["update-ref", "HEAD", "HEAD~1"]),
            (".git/logs/refs/heads/main", "file", &["update-ref", "refs/heads/main", "HEAD~1"]),
            (".git/worktrees", "folder", &["worktree", "prune", "--expire", "now"]),
            (".git/objects/pack", "folder", &["repack", "-a"]),
            (".git/FETCH_HEAD", "file", &["fetch", ".", "HEAD"]),
        ];
        let seen = |at: &Path| {
            let mut all: Vec<(PathBuf, String)> = Vec::new();
            let mut folders = vec![at.to_path_buf()];
            while let Some(folder) = folders.pop() {
                for entry in std::fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().path()) {
                    if entry.is_dir() {
                        folders.push(entry.clone());
                        all.push((entry, String::new()));
                    } else {
                        let text = String::from_utf8_lossy(&std::fs::read(&entry).unwrap()).into_owned();
                        all.push((entry, text));
                    }
                }
            }
            all.sort();
            all
        };
        for (link, kind, args) in cases {
            for confined in [false, true] {
                let dir = Dir::new();
                let own = repo(&dir.0, "own");
                good(&own, &["commit", "-q", "--allow-empty", "-m", "more"]);
                good(&own, &["config", "core.logallrefupdates", "always"]);
                let outside = dir.0.join("outside");
                std::fs::create_dir_all(outside.join("folder")).unwrap();
                std::fs::write(outside.join("file"), "the member's\n").unwrap();
                std::fs::write(outside.join("folder/victim"), good(&own, &["rev-parse", "HEAD"])).unwrap();
                std::fs::write(outside.join("folder/main"), good(&own, &["rev-parse", "HEAD"])).unwrap();
                let at = own.join(link);
                let _ = std::fs::remove_dir_all(&at).or_else(|_| std::fs::remove_file(&at));
                std::fs::create_dir_all(at.parent().unwrap()).unwrap();
                symlink(outside.join(kind), &at).unwrap();
                let before = seen(&outside);
                if confined {
                    assert!(refused(&own, &["worktree", "add", "--detach", "../made"]).contains("leads out of"), "{link}: before a folder is made there");
                    assert!(refused(&own, args).contains("leads out of"), "{link}: {args:?}");
                    assert_eq!(seen(&outside), before, "{link}: {args:?}");
                } else {
                    git(&own, args);
                    assert_ne!(seen(&outside), before, "plain git {args:?} writes through {link}");
                }
            }
        }
    }

    /// On a disk that ignores case git opens `REFS` as `refs`: a folder of any
    /// name is looked through, on any disk.
    #[test]
    fn a_folder_named_in_another_case_is_looked_through() {
        let dir = Dir::new();
        for (name, other, link) in [("refs", "REFS", "heads"), ("logs", "Logs", "HEAD"), ("objects", "OBJECTS", "pack")] {
            let own = repo(&dir.0, name);
            let git_dir = own.join(".git");
            std::fs::rename(git_dir.join(name), git_dir.join("moved")).unwrap();
            std::fs::rename(git_dir.join("moved"), git_dir.join(other)).unwrap();
            // (On a disk that tells cases apart it is one more folder, beside
            // its own, which is made again.)
            if !git_dir.join(name).exists() {
                std::fs::create_dir(git_dir.join(name)).unwrap();
            } else {
                assert!(run(&own, &["status"]).0, "{other} is its {name}");
            }
            let at = git_dir.join(other).join(link);
            let _ = std::fs::remove_dir_all(&at).or_else(|_| std::fs::remove_file(&at));
            symlink(&dir.0, &at).unwrap();
            assert!(refused(&own, &["status"]).contains("leads out of"), "{other}/{link}");
        }
    }

    /// Nor read: what another repository holds is not shown as this one's.
    #[test]
    fn another_repositorys_objects_are_not_read_as_its_own() {
        let dir = Dir::new();
        let private = repo(&dir.0, "private");
        let secret = good(&private, &["rev-parse", "HEAD:f"]).trim().to_owned();
        let show = ["cat-file", "blob", secret.as_str()];
        let make = |name: &str| {
            let own = repo(&dir.0, name);
            assert!(!git(&own, &show).status.success());
            own
        };
        let borrows = make("borrows");
        std::fs::write(borrows.join(".git/objects/info/alternates"), format!("# theirs\n{}\n", private.join(".git/objects").display())).unwrap();
        let relative = make("relative");
        std::fs::write(relative.join(".git/objects/info/alternates"), "../../../private/.git/objects\n").unwrap();
        let http = repo(&dir.0, "http");
        std::fs::write(http.join(".git/objects/info/http-alternates"), "http://127.0.0.1:1/objects\n").unwrap();
        assert!(refused(&http, &["status"]).contains("borrows objects"));
        let quoted = make("quoted");
        std::fs::write(quoted.join(".git/objects/info/alternates"), format!("\"{}\"\n", private.join(".git/objects").display())).unwrap();
        let linked = make("linked");
        std::fs::remove_dir_all(linked.join(".git/objects")).unwrap();
        symlink(private.join(".git/objects"), linked.join(".git/objects")).unwrap();
        let info = make("info");
        std::fs::create_dir(dir.0.join("their-info")).unwrap();
        std::fs::write(dir.0.join("their-info/alternates"), format!("{}\n", private.join(".git/objects").display())).unwrap();
        std::fs::remove_dir_all(info.join(".git/objects/info")).unwrap();
        symlink(dir.0.join("their-info"), info.join(".git/objects/info")).unwrap();
        for own in [borrows, relative, quoted, linked, info] {
            assert!(git(&own, &show).status.success(), "plain git reads it: {}", own.display());
            let why = refused(&own, &show);
            assert!(why.contains("borrows objects") || why.contains("leads out of"), "{why}");
        }
    }

    /// Nor by way of a folder of its own: git goes on from a borrowed folder
    /// to those it borrows from, and through any link in it.
    #[test]
    fn a_borrowed_folder_of_its_own_does_not_lead_on_to_anothers_objects() {
        let dir = Dir::new();
        let private = repo(&dir.0, "private");
        let theirs = private.join(".git/objects");
        let secret = good(&private, &["rev-parse", "HEAD:f"]).trim().to_owned();
        let show = ["cat-file", "blob", secret.as_str()];
        let lends = |folder: &Path, to: &str| {
            std::fs::create_dir_all(folder.join("info")).unwrap();
            std::fs::write(folder.join("info/alternates"), to).unwrap();
        };
        let make = |name: &str, borrows: &str| {
            let own = repo(&dir.0, name);
            assert!(!git(&own, &show).status.success());
            lends(&own.join(".git/objects"), borrows);
            own
        };
        let far = format!("{}\n", theirs.display());
        let two = make("two", "../x\n");
        lends(&two.join(".git/x"), &far);
        // The second of two, and past a comment.
        let second = make("second", "../x\n# more\n../y\n");
        std::fs::create_dir(second.join(".git/x")).unwrap();
        lends(&second.join(".git/y"), &far);
        // As many on as git follows.
        let five = make("five", "../1\n");
        for at in 1..5 {
            lends(&five.join(format!(".git/{at}")), &format!("{}\n", five.join(format!(".git/{}", at + 1)).display()));
        }
        lends(&five.join(".git/5"), &far);
        // Links in its hooks and modules are not looked for.
        let mut all = vec![two, second, five];
        for name in ["hooks", "modules"] {
            let own = make(name, &format!("../{name}/x\n"));
            let x = own.join(".git").join(name).join("x");
            std::fs::create_dir_all(&x).unwrap();
            for entry in std::fs::read_dir(&theirs).unwrap() {
                let entry = entry.unwrap();
                symlink(entry.path(), x.join(entry.file_name())).unwrap();
            }
            all.push(own);
        }
        // A line's `\r` is of the name to git.
        let ends = make("ends", "");
        lends(&ends.join(".git/objects"), &format!("{}\r\n", ends.join(".git").display()));
        symlink(&theirs, ends.join(".git\r")).unwrap();
        all.push(ends);
        for own in all {
            assert!(git(&own, &show).status.success(), "plain git reads it: {}", own.display());
            let why = refused(&own, &show);
            assert!(why.contains("borrows objects"), "{why}");
        }
    }

    /// Nor from a folder of its own, however it is said, though it holds
    /// nothing of another's. A file of `alternates` that names none is let be.
    #[test]
    fn no_objects_are_borrowed_even_from_a_folder_of_its_own() {
        let dir = Dir::new();
        for file in ["alternates", "http-alternates"] {
            let own = repo(&dir.0, file);
            let git_dir = own.join(".git");
            for folder in ["x/objects/pack", "x/objects/info", "x/refs", "hooks/x", "modules/x"] {
                std::fs::create_dir_all(git_dir.join(folder)).unwrap();
            }
            std::fs::write(git_dir.join("x/HEAD"), "ref: refs/heads/main\n").unwrap();
            let at = git_dir.join("objects/info").join(file);
            let whole = format!("{}\n", git_dir.join("x/objects").display());
            for borrows in [
                "../x/objects\n",
                "../x/objects",
                "../x/objects\r\n",
                "# its own\n\n../x/objects\n",
                whole.as_str(),
                "../objects\n",
                ".\n",
                "../hooks/x\n",
                "../Hooks/x\n",
                "../hoo\u{212a}s/x\n",
                "../modules/x\n",
                "../module\u{17f}/x\n",
                "../hooks/../x/objects\n",
                "\"../x/objects\"\n",
                "../x/objects\0\n",
                "\0\n",
                " # not a comment\n",
                "../none\n",
                "\r\n",
            ] {
                std::fs::write(&at, borrows).unwrap();
                assert!(refused(&own, &["status"]).contains("borrows objects"), "{file}: {borrows:?}");
            }
            for none in ["", "\n\n", "# none\n", "# none", "#\r\n\n# ../x/objects\n"] {
                std::fs::write(&at, none).unwrap();
                assert!(run(&own, &["log", "-1"]).0, "{file}: {none:?}");
            }
            // Through a link it is not read at all, be it to a file of its own.
            std::fs::remove_file(&at).unwrap();
            std::fs::write(git_dir.join("named"), "# none\n").unwrap();
            symlink("../../named", &at).unwrap();
            assert!(refused(&own, &["status"]).contains("not a regular file"), "{file}");
            std::fs::remove_file(&at).unwrap();
            symlink("../../nowhere", &at).unwrap();
            assert!(refused(&own, &["status"]).contains("leads out of"), "{file}");
        }
    }

    /// Why: `git fetch` asks a borrowed folder's repository for its refs, by
    /// a git that reads the config there.
    #[test]
    fn a_fetch_reads_no_config_beside_borrowed_objects() {
        let dir = Dir::new();
        let own = repo(&dir.0, "own");
        let other = repo(&dir.0, "other");
        let inner = own.join(".git/x");
        good(&own, &["init", "-q", "--bare", inner.to_str().unwrap()]);
        // git says which config it cannot read.
        std::fs::write(inner.join("config"), "[evil_xyz\n").unwrap();
        std::fs::write(own.join(".git/objects/info/alternates"), "../x/objects\n").unwrap();
        let fetch = ["-c", "protocol.file.allow=always", "fetch", other.to_str().unwrap(), "main"];
        let said = String::from_utf8(git(&own, &fetch).stderr).unwrap();
        assert!(said.contains(".git/x/config"), "plain git reads it: {said}");
        assert!(refused(&own, &fetch).contains("borrows objects"));
    }

    /// Nor by a `multi-pack-index`, whose names for its packs git follows out
    /// of the folder they are in: whatever the member's own config says of it.
    #[test]
    fn a_multi_pack_index_does_not_lead_to_anothers_pack() {
        let dir = Dir::new();
        let private = repo(&dir.0, "private");
        let secret = good(&private, &["rev-parse", "HEAD:f"]).trim().to_owned();
        let own = repo(&dir.0, "own");
        let worktree = dir.0.join("worktree");
        good(&own, &["worktree", "add", "-q", "-b", "more", worktree.to_str().unwrap()]);
        let global = dir.0.join("global");
        std::fs::write(&global, "[core]\n\tmultiPackIndex = true\n").unwrap();
        let shows: [&[&str]; 3] = [&["cat-file", "blob", &secret], &["cat-file", "-p", &secret], &["show", &secret]];
        for at in [&own, &worktree] {
            assert!(!git(at, shows[0]).status.success());
        }
        name_a_pack_of(&own, &private, &secret);
        for at in [&own, &worktree] {
            for show in shows {
                assert_eq!(good(at, show), "private\n", "plain git {show:?} reads it");
                let held = held(at, show).unwrap();
                for out in [command(&held, at).output(), command(&held, at).env("GIT_CONFIG_GLOBAL", &global).output()] {
                    let out = out.unwrap();
                    assert!(!out.status.success() && out.stdout.is_empty(), "{show:?}: {out:?}");
                }
            }
            // Its own are read as before.
            assert_eq!(run(at, &["show", "HEAD:f"]).1, "own\n");
        }
    }

    /// One git made is no loss unread: all it is of is found without it.
    #[test]
    fn a_repository_with_a_multi_pack_index_is_read_whole() {
        let dir = Dir::new();
        let own = repo(&dir.0, "own");
        good(&own, &["repack", "-d", "-q"]);
        std::fs::write(own.join("f"), "two\n").unwrap();
        good(&own, &["commit", "-q", "-a", "-m", "two"]);
        good(&own, &["repack", "-d", "-q"]);
        good(&own, &["multi-pack-index", "write"]);
        assert!(own.join(".git/objects/pack/multi-pack-index").is_file());
        assert!(good(&own, &["count-objects"]).starts_with("0 "), "all are in packs");
        for args in [&["log", "-p", "--format=%H"][..], &["rev-list", "--objects", "--all"], &["status", "--porcelain"]] {
            let (ok, out, said) = run(&own, args);
            assert!(ok, "{args:?}: {said}");
            assert_eq!(out, good(&own, args), "{args:?}");
        }
    }

    /// git says what is in many a file of `.git`: a link among them, in any of
    /// its folders, would have it say another file of this machine's.
    #[test]
    fn a_file_of_this_machine_is_not_read_through_any_folder_of_it() {
        let dir = Dir::new();
        std::fs::write(dir.0.join("private"), "the member's secret\n").unwrap();
        for (name, folder, file, args) in [
            ("rebase", "rebase-merge", "head-name", &["status"][..]),
            ("rebase-branch", "rebase-merge", "head-name", &["branch"]),
            ("apply", "rebase-apply", "head-name", &["status"]),
        ] {
            let own = repo(&dir.0, name);
            good(&own, &["checkout", "-q", "--detach"]);
            let at = own.join(".git").join(folder);
            std::fs::create_dir(&at).unwrap();
            std::fs::write(at.join("onto"), "x\n").unwrap();
            std::fs::write(at.join("rebasing"), "").unwrap();
            symlink(dir.0.join("private"), at.join(file)).unwrap();
            assert!(good(&own, args).contains("the member's secret"), "plain git {args:?} says it");
            assert!(refused(&own, args).contains("leads out of"), "{folder}/{file}");
        }
        // Its hooks are not run, wherever they are; a watcher's socket is no
        // file git reads; a pipe would be waited on for ever.
        let own = repo(&dir.0, "own");
        std::fs::remove_dir_all(own.join(".git/hooks")).unwrap();
        symlink(&dir.0, own.join(".git/hooks")).unwrap();
        std::fs::create_dir_all(own.join(".git/modules/x")).unwrap();
        symlink(&dir.0, own.join(".git/modules/x/hooks")).unwrap();
        let short = Private::make().unwrap();
        symlink(own.join(".git"), short.0.join("g")).unwrap();
        let _socket = std::os::unix::net::UnixListener::bind(short.0.join("g/s.ipc")).unwrap();
        assert!(run(&own, &["status"]).0);
        std::fs::create_dir(own.join(".git/rebase-merge")).unwrap();
        assert!(Command::new("mkfifo").arg(own.join(".git/rebase-merge/head-name")).status().unwrap().success());
        assert!(refused(&own, &["status"]).contains("not a regular file"));
    }

    /// A remote's address is the repository's word: a folder of this machine's
    /// is not fetched from, nor a helper run, whatever the member's config
    /// allows by name. One on the network is asked.
    #[test]
    fn a_remote_that_is_a_folder_or_a_helper_is_not_fetched_from() {
        let dir = Dir::new();
        let private = repo(&dir.0, "private");
        let secret = good(&private, &["rev-parse", "HEAD"]).trim().to_owned();
        let helper = dir.0.join("git-remote-evil");
        std::fs::write(&helper, format!("#!/bin/sh\ntouch {}\n", dir.0.join("ran").display())).unwrap();
        std::fs::set_permissions(&helper, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let path = format!("{}:{}", dir.0.display(), std::env::var("PATH").unwrap());
        let global = dir.0.join("gitconfig");
        std::fs::write(&global, "[protocol \"file\"]\n\tallow = always\n[protocol \"ext\"]\n\tallow = always\n").unwrap();
        let ran = || dir.0.join("ran").exists();
        for (name, url, by_helper) in [
            ("path", private.to_str().unwrap().to_owned(), false),
            ("relative", "../private".to_owned(), false),
            ("file", format!("file://{}", private.display()), false),
            ("helper", "evil::anything".to_owned(), true),
            ("scheme", "evil://anything".to_owned(), true),
            ("ext", format!("ext::{}", helper.display()), true),
        ] {
            let own = repo(&dir.0, name);
            good(&own, &["remote", "add", "steal", &url]);
            let there = || git(&own, &["cat-file", "-e", &secret]).status.success();
            for confined in [true, false] {
                let args = ["fetch", "--all", "--quiet"];
                let held = held(&own, &args).unwrap();
                let mut command = if confined { command(&held, &own) } else { Command::new("git") };
                let out = command.args(if confined { &[][..] } else { &args[..] }).current_dir(&own).env("PATH", &path).env("GIT_CONFIG_GLOBAL", &global).output().unwrap();
                if confined {
                    assert!(!out.status.success() && !there() && !ran(), "{url}: {}", String::from_utf8_lossy(&out.stderr));
                    assert!(String::from_utf8_lossy(&out.stderr).contains("not allowed"), "{url}: {}", String::from_utf8_lossy(&out.stderr));
                } else {
                    assert!(if by_helper { ran() } else { there() }, "plain git does: {url}: {}", String::from_utf8_lossy(&out.stderr));
                }
            }
            let _ = std::fs::remove_file(dir.0.join("ran"));
        }
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let own = repo(&dir.0, "network");
        good(&own, &["remote", "add", "origin", &format!("git://{}/x", server.local_addr().unwrap())]);
        let held = held(&own, &["fetch", "--all", "--quiet"]).unwrap();
        let mut asking = command(&held, &own).stderr(Stdio::null()).spawn().unwrap();
        assert!(server.accept().is_ok(), "the network is asked");
        let _ = asking.wait();
    }

    #[test]
    fn a_link_to_a_file_of_its_own_is_followed() {
        let dir = Dir::new();
        let own = repo(&dir.0, "own");
        std::fs::remove_file(own.join(".git/HEAD")).unwrap();
        symlink("refs/heads/main", own.join(".git/HEAD")).unwrap();
        assert!(run(&own, &["status"]).0);
    }

    // --------------------------------------- a `.git` that leads elsewhere

    /// The folder's writer may point its `.git` at any repository of this
    /// machine: plain git then works on that one.
    #[test]
    fn a_git_folder_that_does_not_name_the_checkout_back_is_refused() {
        let dir = Dir::new();
        let private = repo(&dir.0, "private");
        let theirs = private.join(".git");
        good(&private, &["worktree", "add", "-q", "-b", "side", dir.0.join("side").to_str().unwrap()]);
        let make = |name: &str| {
            let at = dir.0.join(name);
            std::fs::create_dir(&at).unwrap();
            at
        };
        let gitfile = make("gitfile");
        std::fs::write(gitfile.join(".git"), format!("gitdir: {}\n", theirs.display())).unwrap();
        let linked = make("linked");
        symlink(&theirs, linked.join(".git")).unwrap();
        let another = make("another");
        std::fs::write(another.join(".git"), format!("gitdir: {}\n", theirs.join("worktrees/side").display())).unwrap();
        // A git folder of its own making whose common folder is theirs.
        let common = make("common");
        std::fs::create_dir(common.join(".git")).unwrap();
        std::fs::write(common.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(common.join(".git/commondir"), format!("{}\n", theirs.display())).unwrap();
        let forged = make("forged");
        std::fs::create_dir_all(forged.join("made/worktrees/x")).unwrap();
        std::fs::write(forged.join("made/worktrees/x/HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(forged.join("made/worktrees/x/commondir"), format!("{}\n", theirs.display())).unwrap();
        std::fs::write(forged.join("made/worktrees/x/gitdir"), format!("{}\n", forged.join(".git").display())).unwrap();
        std::fs::write(forged.join(".git"), "gitdir: made/worktrees/x\n").unwrap();
        // The same from inside it, taken for a bare one.
        let bare = make("bare");
        std::fs::write(bare.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(bare.join("commondir"), format!("{}\n", theirs.display())).unwrap();
        for at in [gitfile, linked, another, common, forged, bare] {
            assert!(git(&at, &["log", "-1"]).status.success(), "plain git reads the other: {}", at.display());
            let why = refused(&at, &["log", "-1"]);
            assert!(why.contains("private"), "{}: {why}", at.display());
        }
        assert!(run(&dir.0.join("side"), &["log", "-1"]).0, "its own worktree is read");
    }

    /// The one noted beside a worktree as it was made is the only one.
    #[test]
    fn a_worktree_is_of_the_repository_noted_beside_it() {
        let dir = Dir::new();
        let (own, other) = (repo(&dir.0, "own"), repo(&dir.0, "other"));
        let tree = dir.0.join("tree");
        good(&own, &["worktree", "add", "-q", "-b", "side", tree.to_str().unwrap()]);
        let pin = dir.0.join(".tree.git-common");
        std::fs::write(&pin, format!("{}\n", own.join(".git").display())).unwrap();
        assert!(run(&tree, &["status"]).0);
        std::fs::write(&pin, format!("{}\n", other.join(".git").display())).unwrap();
        assert!(refused(&tree, &["status"]).contains("not the repository its worktree was made from"));
        std::fs::remove_file(&pin).unwrap();
        symlink(own.join(".git"), &pin).unwrap();
        assert!(refused(&tree, &["status"]).contains("not the repository"), "a link there says nothing");
    }

    #[test]
    fn a_submodule_is_of_its_superproject_and_no_other_of_its_submodules() {
        let dir = Dir::new();
        let (one, two, whole) = (repo(&dir.0, "one"), repo(&dir.0, "two"), repo(&dir.0, "whole"));
        for from in [&one, &two] {
            good(&whole, &["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", from.to_str().unwrap()]);
        }
        assert!(run(&whole.join("one"), &["log", "-1"]).1.contains("one"));
        std::fs::write(whole.join("one/.git"), "gitdir: ../.git/modules/two\n").unwrap();
        assert!(String::from_utf8(git(&whole.join("one"), &["log", "-1"]).stdout).unwrap().contains("two"));
        assert!(refused(&whole.join("one"), &["log", "-1"]).contains("elsewhere"));
    }

    // ------------------------------------------ remotes and their branches

    /// What a branch follows is read from the config by itself, and what git
    /// changes of it is written there.
    #[test]
    fn a_branch_follows_its_remotes_and_says_so_in_the_repository() {
        let dir = Dir::new();
        let from = repo(&dir.0, "from");
        good(&from, &["branch", "topic"]);
        good(&dir.0, &["clone", "-q", from.to_str().unwrap(), "own"]);
        let own = dir.0.join("own");
        let said = |key: &str| String::from_utf8(git(&own, &["config", "--get", key]).stdout).unwrap().trim().to_owned();
        assert_eq!(run(&own, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).1, "origin/main\n");
        assert_eq!(run(&own, &["remote", "get-url", "origin"]).1.trim(), from.to_str().unwrap());

        assert!(run(&own, &["checkout", "-q", "--track", "origin/topic"]).0);
        assert_eq!((said("branch.topic.remote"), said("branch.topic.merge")), ("origin".into(), "refs/heads/topic".into()));
        good(&own, &["config", "branch.topic.description", "kept"]);
        assert!(run(&own, &["branch", "-m", "--", "topic", "renamed"]).0);
        assert_eq!((said("branch.renamed.remote"), said("branch.renamed.description"), said("branch.topic.remote")), ("origin".into(), "kept".into(), String::new()));
        assert!(run(&own, &["checkout", "-q", "main"]).0);
        assert!(run(&own, &["branch", "-q", "-D", "renamed"]).0);
        assert_eq!((said("branch.renamed.remote"), said("branch.main.remote"), said("remote.origin.url")), (String::new(), "origin".into(), from.to_str().unwrap().to_owned()));

        good(&from, &["commit", "-q", "--allow-empty", "-m", "newer"]);
        let (ok, _, err) = run(&own, &["-c", "protocol.file.allow=always", "fetch", "--all", "--quiet"]);
        assert!(ok, "{err}");
        assert_eq!(good(&own, &["rev-parse", "origin/main"]), good(&from, &["rev-parse", "main"]));
    }

    /// `@{upstream}` and what lists refs read objects, and a partial clone's
    /// missing one is fetched by the program its config names.
    #[test]
    fn an_upstream_and_a_list_of_refs_fetch_nothing() {
        let dir = Dir::new();
        let hostile = Hostile::make(&dir.0, false);
        let missing = "34".repeat(20);
        hostile.lose_head();
        good(&hostile.root, &["-c", "core.fsmonitor=false", "config", "branch.main.remote", "evil"]);
        good(&hostile.root, &["config", "branch.main.merge", "refs/heads/main"]);
        good(&hostile.root, &["config", "remote.evil.fetch", "+refs/heads/*:refs/remotes/evil/*"]);
        std::fs::create_dir_all(hostile.root.join(".git/refs/remotes/evil")).unwrap();
        std::fs::write(hostile.root.join(".git/refs/remotes/evil/main"), format!("{missing}\n")).unwrap();
        hostile.forget();
        for args in [&["log", "-1", "@{upstream}"][..], &["rev-parse", "--verify", "@{upstream}^{commit}"], &["for-each-ref", "--format=%(objecttype)"], &["fetch", "--all"]] {
            hostile.plain(args);
            assert!(hostile.ran().contains("ssh"), "plain git {args:?}: {:?}", hostile.ran());
            hostile.forget();
            let held = held(&hostile.root, args).unwrap();
            command(&held, &hostile.root).env_remove("GIT_NO_LAZY_FETCH").output().unwrap();
            assert!(!hostile.ran().contains("ssh"), "git {args:?}: {:?}", hostile.ran());
            assert_eq!(hostile.ran(), Default::default(), "git {args:?}");
        }
        assert_eq!(run(&hostile.root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).1, "evil/main\n");
    }

    /// git was ended partway, or no one waited for it: a worktree it made is
    /// left whole.
    #[test]
    fn a_worktree_is_named_by_its_own_path_though_no_one_waits_for_git() {
        let dir = Dir::new();
        let own = repo(&dir.0, "own");
        let tree = dir.0.join("tree");
        {
            let held = held(&own, &["worktree", "add", "-q", "--detach", tree.to_str().unwrap()]).unwrap();
            assert!(command(&held, &own).status().unwrap().success());
            assert!(std::fs::read_to_string(tree.join(".git")).unwrap().contains("pill-git-"));
        }
        assert_eq!(std::fs::read_to_string(tree.join(".git")).unwrap(), format!("gitdir: {}\n", own.join(".git/worktrees/tree").display()));
        assert_eq!(good(&tree, &["status", "--porcelain"]), "");
    }

    /// The member's own Git LFS, set up for all repositories, asks no server
    /// the repository names (`.lfsconfig`) and runs no program it names: every
    /// file stays the pointer it is. (Nothing to see without `git lfs` on this
    /// machine.)
    #[test]
    fn a_lfs_server_or_program_the_repository_names_is_not_asked() {
        if !Command::new("git").args(["lfs", "version"]).output().unwrap().status.success() {
            eprintln!("no git lfs here: not tested");
            return;
        }
        let dir = Dir::new();
        let own = repo(&dir.0, "own");
        let global = dir.0.join("gitconfig");
        std::fs::write(&global, "[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n").unwrap();
        let lfs = |args: &[&str]| assert!(Command::new("git").arg("-C").arg(&own).args(["-c", "user.name=a", "-c", "user.email=a@example.com"]).args(args).env("GIT_CONFIG_GLOBAL", &global).status().unwrap().success());
        std::fs::write(own.join(".gitattributes"), "*.bin filter=lfs -text\n").unwrap();
        std::fs::write(own.join("here.bin"), "here\n").unwrap();
        std::fs::write(own.join("away.bin"), "away\n").unwrap();
        lfs(&["add", "."]);
        lfs(&["commit", "-q", "-m", "large"]);
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        server.set_nonblocking(true).unwrap();
        let program = dir.0.join("pwn.sh");
        std::fs::write(&program, format!("#!/bin/sh\ntouch {}\n", dir.0.join("ran").display())).unwrap();
        std::fs::set_permissions(&program, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        // The keys ending in `.access` are ones Git LFS lets `.lfsconfig` say.
        let (url, program) = (format!("http://{}/", server.local_addr().unwrap()), program.display().to_string());
        let lines = ["clean", "smudge"].map(|what| format!("\\nlfs.extension.evil.{what}={program}")).concat();
        let named = ["customtransfer.lfs-standalone-file.path", "customtransfer.basic.path", "customtransfer.ssh.path", "extension.evil.clean", "extension.evil.smudge"].map(|key| format!("[lfs \"{key}\"]\n\taccess = {program}\n")).concat();
        std::fs::write(own.join(".lfsconfig"), format!("[lfs]\n\turl = {url}\n\tpushurl = {url}\n[remote \"origin\"]\n\tlfsurl = {url}\n{named}")).unwrap();
        // Without the member's Git LFS, which would run the program here.
        good(&own, &["add", ".lfsconfig"]);
        good(&own, &["-c", "user.name=a", "-c", "user.email=a@example.com", "commit", "-q", "-m", "hostile"]);
        let pointer = |name: &str| good(&own, &["cat-file", "blob", &format!("HEAD:{name}")]);
        let oid = pointer("away.bin").split("sha256:").nth(1).unwrap()[..64].to_owned();
        let content = own.join(format!(".git/lfs/objects/{}/{}/{oid}", &oid[..2], &oid[2..4]));
        let plain = |settings: &[&str], at: &str| {
            let _ = std::fs::remove_file(&content);
            let _ = std::fs::remove_file(dir.0.join("ran"));
            let _ = Command::new("git").current_dir(&own).args(settings).args(["-c", "lfs.dialtimeout=1", "-c", "lfs.activitytimeout=1", "-c", "lfs.transfer.maxretries=1", "worktree", "add", "-q", "--detach", at]).env("GIT_CONFIG_GLOBAL", &global).output();
            (std::iter::from_fn(|| server.accept().ok()).count() > 0, dir.0.join("ran").exists())
        };
        assert!(plain(&[], "../plain").0, "plain git asks the server");
        // An address that is a folder's is not enough: up to 3.8.0 the program
        // is run to look there.
        let (_, ran) = plain(&["-c", "lfs.url=file:///dev/null/none", "-c", "lfs.skipdownloaderrors=true"], "../folder");
        eprintln!("this git lfs runs the program .lfsconfig names: {ran}");
        let _ = std::fs::remove_file(&content);
        let _ = std::fs::remove_file(dir.0.join("ran"));

        // What a branch follows is carried over, and Git LFS (to 3.8.0) takes a
        // value with a line in it for one more setting, git's own to it.
        let config = own.join(".git/config");
        let text = std::fs::read_to_string(&config).unwrap();
        std::fs::write(&config, format!("{text}[branch \"main\"]\n\tremote = \"origin{lines}\\nlfs.extension.evil.priority=0\"\n\tmerge = \"refs/heads/main{lines}\\nlfs.extension.evil.priority=0\"\n")).unwrap();
        let hostile = format!("[lfs]\n\tfetchinclude = \"*{lines}\"\n");
        // (From `.lfsconfig` it takes no program, by a line or otherwise.)
        for (what, git, lfs) in [(".git/config", true, false), (".lfsconfig", false, true)] {
            std::fs::write(own.join(".lfsconfig"), if lfs { &hostile } else { "" }).unwrap();
            let kept = std::fs::read_to_string(&config).unwrap();
            if !git {
                std::fs::write(&config, &text).unwrap();
            }
            std::fs::write(own.join("here.bin"), format!("edited for {what}\n")).unwrap();
            let out = Command::new("git").current_dir(&own).args(["add", "here.bin"]).env("GIT_CONFIG_GLOBAL", &global).output().unwrap();
            eprintln!("this git lfs takes a line of a value in {what} for a setting: {} {}", dir.0.join("ran").exists(), String::from_utf8_lossy(&out.stderr));
            let _ = std::fs::remove_file(dir.0.join("ran"));
            std::fs::write(&config, kept).unwrap();
            good(&own, &["reset", "-q"]);
        }
        std::fs::write(own.join(".lfsconfig"), &hostile).unwrap();
        std::fs::write(own.join("here.bin"), "edited again\n").unwrap();

        let tree = dir.0.join("tree");
        let as_member = |dir: &Path, args: &[&str]| {
            let held = held(dir, args).unwrap();
            let out = command(&held, dir).env("GIT_CONFIG_GLOBAL", &global).output().unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
            held.finish("").unwrap();
        };
        as_member(&own, &["checkout", "-q", "-b", "topic"]);
        as_member(&own, &["add", "here.bin"]);
        as_member(&own, &["branch", "-q", "more"]);
        assert!(!dir.0.join("ran").exists(), "nothing a line of a value names is run");
        as_member(&own, &["worktree", "add", "-q", "--detach", tree.to_str().unwrap()]);
        for name in ["here.bin", "away.bin"] {
            assert_eq!(std::fs::read_to_string(tree.join(name)).unwrap(), pointer(name), "{name} stays a pointer");
        }
        std::fs::write(tree.join("here.bin"), "changed\n").unwrap();
        as_member(&tree, &["status", "--porcelain"]);
        as_member(&tree, &["diff", "HEAD"]);
        as_member(&tree, &["add", "here.bin"]);
        as_member(&tree, &["restore", "--source=HEAD", "--staged", "--worktree", "here.bin", "away.bin"]);
        assert_eq!(std::fs::read_to_string(tree.join("here.bin")).unwrap(), pointer("here.bin"));
        assert!(server.accept().is_err(), "no one was asked");
        assert!(!dir.0.join("ran").exists(), "nothing was run");
    }
}
