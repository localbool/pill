//! A checkout whose own config, attributes and hooks name programs, as the
//! guest of an Isolated VM can leave its thread's folder: none is run here.

use pill_git_confine::testing::{Hostile, good};

use super::*;

fn fixture(own_hooks: bool) -> (tempfile::TempDir, Hostile, Repos) {
    let tmp = tempfile::tempdir().expect("tempdir");
    let hostile = Hostile::make(tmp.path(), own_hooks);
    let data = tmp.path().join("data");
    let repos = Repos::with_worktrees_root(&data, "device-test", data.join("worktrees"));
    (tmp, hostile, repos)
}

fn paths(diff: &DiffSnapshot) -> Vec<&str> {
    diff.files.iter().map(|file| file.path.as_str()).collect()
}

#[track_caller]
fn plain_git_runs(hostile: &Hostile, args: &[&str], would: &[&str]) {
    hostile.plain(args);
    let ran = hostile.ran();
    for name in would {
        assert!(
            ran.contains(*name),
            "plain git {args:?} runs {name}: {ran:?}"
        );
    }
    hostile.forget();
}

#[tokio::test]
async fn a_capture_runs_nothing_the_checkout_names() {
    for own_hooks in [false, true] {
        let (_tmp, hostile, repos) = fixture(own_hooks);
        plain_git_runs(
            &hostile,
            &["diff", "--no-ext-diff", "HEAD"],
            &["clean", "textconv", "nested-clean"],
        );
        plain_git_runs(
            &hostile,
            &["diff", "--name-status", "HEAD"],
            &["clean", "included-clean"],
        );
        plain_git_runs(&hostile, &["status", "--porcelain"], &["fsmonitor"]);

        let diff = capture_diff(&repos, &hostile.root).await.expect("captured");
        assert_eq!(paths(&diff), ["a.txt", "b.cmd", "d.inc", "new.txt"]);
        assert!(diff.patch.contains("+two"), "{}", diff.patch);
        capture_commit_diff(&repos, &hostile.root, &hostile.commit)
            .await
            .expect("captured");
        assert!(
            hostile.ran().is_empty(),
            "own hooks: {own_hooks}, ran {:?}",
            hostile.ran()
        );
    }
}

/// As each turn starts, unasked, and again for "Latest turn".
#[tokio::test]
async fn a_turn_snapshot_runs_nothing_the_checkout_names() {
    for own_hooks in [false, true] {
        let (_tmp, control, _) = fixture(own_hooks);
        plain_git_runs(
            &control,
            &["add", "-A"],
            &[
                "clean",
                "included-clean",
                "fsmonitor",
                "nested-fsmonitor",
                "hook",
            ],
        );
        control.change_process();
        plain_git_runs(&control, &["add", "-A"], &["process"]);

        let (_tmp, hostile, repos) = fixture(own_hooks);
        let turn = snapshot_tree(&repos, &hostile.root)
            .await
            .expect("snapshot");
        assert!(
            hostile.ran().is_empty(),
            "own hooks: {own_hooks}, ran {:?}",
            hostile.ran()
        );
        hostile.change_process();
        std::fs::write(hostile.root.join("nested/n.txt"), "six\n").expect("write");
        let diff = capture_turn_diff(&repos, &hostile.root, &turn)
            .await
            .expect("captured");
        assert_eq!(paths(&diff), ["c.proc"]);
        assert!(
            hostile.ran().is_empty(),
            "own hooks: {own_hooks}, ran {:?}",
            hostile.ran()
        );
    }
}

#[tokio::test]
async fn a_discard_runs_nothing_the_checkout_names() {
    for own_hooks in [false, true] {
        let (_tmp, control, _) = fixture(own_hooks);
        plain_git_runs(
            &control,
            &[
                "restore",
                "--source=HEAD",
                "--staged",
                "--worktree",
                "a.txt",
            ],
            &["smudge", "hook"],
        );

        let (_tmp, hostile, repos) = fixture(own_hooks);
        let seen = capture_diff(&repos, &hostile.root).await.expect("captured");
        let refused = discard_working_tree(&repos, &hostile.root, &seen.checksum)
            .await
            .expect_err("a submodule's own changes");
        assert!(refused.to_string().contains("submodule"), "{refused}");
        assert_eq!(
            std::fs::read_to_string(hostile.root.join("a.txt")).unwrap(),
            "two\n",
            "nothing discarded"
        );

        std::fs::write(hostile.root.join("nested/n.txt"), "one\n").expect("write");
        discard_working_tree(&repos, &hostile.root, &seen.checksum)
            .await
            .expect("discarded");
        assert_eq!(
            std::fs::read_to_string(hostile.root.join("a.txt")).unwrap(),
            "one\n"
        );
        assert!(!hostile.root.join("new.txt").exists());
        assert!(
            hostile.ran().is_empty(),
            "own hooks: {own_hooks}, ran {:?}",
            hostile.ran()
        );
    }
}

/// The engine's own reads of a repository, and what it does there: each runs
/// nothing the repository names, a partial clone's missing commit included.
#[tokio::test]
async fn a_repository_is_read_and_changed_without_its_config() {
    for own_hooks in [false, true] {
        let (tmp, hostile, repos) = fixture(own_hooks);
        let root = &hostile.root;
        // One on a branch of the engine's own, named after its folder.
        let folder = tmp.path().join("quiet-lake");
        // (Nothing checked out: a filter of the fixture's fails plain git.)
        let args = [
            "worktree",
            "add",
            "-q",
            "--no-checkout",
            "-b",
            "zeron/quiet-lake",
        ];
        hostile.plain(&[&args[..], &[folder.to_str().expect("utf-8")]].concat());
        assert!(
            hostile.ran().contains("hook") && folder.exists(),
            "plain git runs them"
        );
        hostile.forget();

        let renamed = repos
            .rename_worktree_branch(&folder, "zeron/quiet-lake", "A Title")
            .await
            .expect("renamed");
        assert_eq!(renamed, "zeron/a-title");
        repos.history(root, 0, 10).await.expect("history");
        repos
            .search_history(root, "second", 0, 10)
            .await
            .expect("found");
        repos.refs(root).await.expect("refs");
        repos.repository_identity(root).await.expect("identity");
        assert_eq!(
            repos.switch_ref(&folder, "other").await.expect("switched"),
            "other"
        );
        repos.delete_worktree(root, &folder).await.expect("deleted");
        assert!(!folder.exists());
        assert!(
            hostile.ran().is_empty(),
            "own hooks: {own_hooks}, ran {:?}",
            hostile.ran()
        );

        hostile.lose_head();
        hostile.plain(&["for-each-ref", "--format=%(objecttype)"]);
        assert!(hostile.ran().contains("ssh"), "plain git fetches it");
        hostile.forget();
        let _ = repos.history(root, 0, 10).await;
        let _ = repos.head_sha(root).await;
        let _ = repos.fetch_all(root).await;
        let source = crate::source_control::ChangeRequestResolver::new();
        let _ = source.inspect_checkout(root).await;
        assert!(
            hostile.ran().is_empty(),
            "own hooks: {own_hooks}, ran {:?}",
            hostile.ran()
        );
    }
}

/// The guest points its checkout at another repository of this machine, by
/// each way git has: nothing of that one is shown, nor written into.
#[tokio::test]
async fn another_repository_is_not_taken_for_the_checkout() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let private = tmp.path().join("private");
    let own = tmp.path().join("own");
    for (at, name) in [(&private, "secret.txt"), (&own, "own.txt")] {
        std::fs::create_dir(at).expect("dir");
        good(at, &["init", "-q", "-b", "main"]);
        std::fs::write(at.join(name), "text\n").expect("write");
        good(at, &["add", "."]);
        good(at, &["commit", "-q", "-m", "first"]);
        good(
            at,
            &[
                "remote",
                "add",
                "origin",
                &format!("git@github.com:acme/{name}.git"),
            ],
        );
    }
    let data = tmp.path().join("data");
    let repos = Repos::with_worktrees_root(&data, "device-test", data.join("worktrees"));
    let source = crate::source_control::ChangeRequestResolver::new();
    source.inspect_checkout(&own).await.expect("its own");
    let refused = async |what: &str| {
        assert!(
            capture_diff(&repos, &own).await.is_err(),
            "{what}: captured"
        );
        assert!(
            snapshot_tree(&repos, &own).await.is_err(),
            "{what}: snapshot"
        );
        assert!(
            repos.checkout_identity(&own).await.is_err(),
            "{what}: identity"
        );
        assert!(repos.history(&own, 0, 10).await.is_err(), "{what}: history");
        assert!(
            source.inspect_checkout(&own).await.is_err(),
            "{what}: pull request"
        );
        assert!(!own.join("secret.txt").exists(), "{what}: written");
    };
    good(
        &own,
        &["config", "core.worktree", private.to_str().expect("utf-8")],
    );
    refused("core.worktree").await;
    good(&own, &["config", "--unset", "core.worktree"]);
    let alternates = own.join(".git/objects/info/alternates");
    std::fs::write(
        &alternates,
        format!("{}\n", private.join(".git/objects").display()),
    )
    .expect("write");
    refused("alternates").await;
    std::fs::remove_file(alternates).expect("remove");
    capture_diff(&repos, &own).await.expect("its own again");
    std::fs::remove_dir_all(own.join(".git")).expect("remove");
    std::fs::write(
        own.join(".git"),
        format!("gitdir: {}\n", private.join(".git").display()),
    )
    .expect("write");
    refused("gitdir").await;
}

/// A repository where a tracked file was may be another one of this machine's,
/// whose commit git would say: it is in no diff and no snapshot, nor where
/// only the turn's first snapshot still tracks it.
#[tokio::test]
async fn a_repository_in_place_of_a_file_is_not_looked_into() {
    let (tmp, hostile, repos) = fixture(false);
    let root = &hostile.root;
    let private = tmp.path().join("private");
    std::fs::create_dir(&private).expect("mkdir");
    good(&private, &["init", "-q", "-b", "main"]);
    good(
        &private,
        &["commit", "-q", "--allow-empty", "-m", "private"],
    );
    std::fs::write(root.join("made.md"), "by the turn\n").expect("write");
    let before = snapshot_tree(&repos, root).await.expect("a snapshot");

    let replace = |name: &str| {
        std::fs::remove_file(root.join(name)).expect("remove");
        std::fs::create_dir(root.join(name)).expect("mkdir");
        std::fs::write(
            root.join(name).join(".git"),
            format!("gitdir: {}\n", private.join(".git").display()),
        )
        .expect("write");
    };
    replace("made.md");
    std::fs::write(root.join(".git/info/exclude"), "made.md\n").expect("write");
    capture_diff(&repos, root).await.expect("not tracked");
    let refused = |error: EngineError| {
        let error = error.to_string();
        assert!(error.contains(pill_git_confine::REFUSED), "{error}");
    };
    refused(
        turn_snapshot::snapshot_tree_onto(&repos, root, Some(&before))
            .await
            .expect_err("tracked by the first"),
    );
    replace("plain.md");
    refused(capture_diff(&repos, root).await.expect_err("tracked"));
    refused(snapshot_tree(&repos, root).await.expect_err("tracked"));
}

/// A link on the way to a submodule leads to some other repository: it is not
/// looked at, and nothing is discarded.
#[tokio::test]
async fn a_submodule_behind_a_link_is_not_known_to_be_clean() {
    let (tmp, hostile, repos) = fixture(false);
    let outside = tmp.path().join("outside");
    std::fs::rename(hostile.root.join("nested"), &outside).expect("moved");
    std::os::unix::fs::symlink(&outside, hostile.root.join("nested")).expect("link");
    assert!(a_submodule_is_dirty(&hostile.root).await.expect("looked"));
    assert!(leads_through_a_link(
        &hostile.root,
        &hostile.root.join("nested/deeper")
    ));
    assert!(!leads_through_a_link(
        &hostile.root,
        &hostile.root.join("plain.md")
    ));
    let _ = repos;
}

/// `core.worktree` may name any folder of this machine: a discard there would
/// write what the guest committed into it.
#[tokio::test]
async fn a_working_tree_only_the_config_names_is_no_checkout() {
    let (tmp, hostile, repos) = fixture(false);
    let elsewhere = tmp.path().join("elsewhere");
    std::fs::create_dir(&elsewhere).expect("dir");
    repos
        .checkout_identity(&hostile.root)
        .await
        .expect("a checkout");
    hostile.plain(&[
        "config",
        "core.worktree",
        elsewhere.to_str().expect("utf-8"),
    ]);
    let refused = repos
        .checkout_identity(&hostile.root)
        .await
        .expect_err("refused");
    assert!(refused.to_string().contains("elsewhere"), "{refused}");
}

/// `PATH` may name the folder git is started in ahead of the system's.
#[test]
fn a_git_planted_in_the_checkout_is_never_run() {
    let test = "a_git_planted_in_the_checkout_is_never_run";
    pill_git_confine::testing::with_a_planted_git(module_path!(), test, |planted| {
        std::fs::write(planted.root.join("a.txt"), "two\n").unwrap();
        let data = planted.dir.join("data");
        let repos = Repos::with_worktrees_root(&data, "device-test", data.join("worktrees"));
        let run = tokio::runtime::Runtime::new().unwrap();
        let diff = run.block_on(capture_diff(&repos, &planted.root));
        assert_eq!(paths(&diff.expect("captured")), ["a.txt", "git"]);
    });
}
