//! P2-4: the member's saves of a thread's files in the layout a node runs
//! in for real, its data folder in the home folder's `.pill`
//! (`~/.pill/node`, named by `PILL_NODE_DATA` too), which is never read
//! as a whole: a thread's own folder there is saved, stat'd, listed and
//! restored, by the member and by that thread; nothing else of Pill's
//! state is, by anyone.
//!
//! A test binary of its own: the home folder is the process's, and what is
//! never read is worked out from it once.
//!
//! Run with `cargo test -p pill-node --test file_write_home`.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use pill_node::file_write::FileWriteState;
use pill_proto::node_files::{FileCommitArgs, FileCommitOutcome, FileHistoryArgs, FileRestoreArgs, FileStageArgs, FileStatArgs};
use pill_proto::wire::{FileCommitOrder, FileHistoryOrder, FileRestoreOrder, FileStageOrder, FileStatOrder, FileWriteErrorKind, FileWriteFailure, WriteAuthority};
use pill_proto::ThreadId;

const THREAD: &str = "thr_01JD0000000000000000000001";
const OTHER: &str = "thr_01JD0000000000000000000002";

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn stage(state: &FileWriteState, authority: &WriteAuthority, actor: &str, path: &str, body: &[u8]) -> Result<String, FileWriteFailure> {
    let args = FileStageArgs { path: path.into(), base64: base64::engine::general_purpose::STANDARD.encode(body), last: true, ..FileStageArgs::default() };
    let result = state.stage(&FileStageOrder { id: "s".into(), actor: actor.into(), authority: authority.clone(), args });
    match (result.reply, result.error) {
        (Some(reply), None) => Ok(reply.token),
        (_, Some(err)) => Err(err),
        _ => panic!("neither"),
    }
}

fn commit(state: &FileWriteState, authority: &WriteAuthority, actor: &str, path: &str, token: &str, lease: u64) -> Result<FileCommitOutcome, FileWriteFailure> {
    let result = state.commit(&FileCommitOrder { id: "c".into(), actor: actor.into(), authority: authority.clone(), lease_epoch: lease, args: FileCommitArgs { path: path.into(), token: token.into(), ..FileCommitArgs::default() } });
    match (result.outcome, result.error) {
        (Some(outcome), None) => Ok(outcome),
        (_, Some(err)) => Err(err),
        _ => panic!("neither"),
    }
}

fn layout() -> (PathBuf, PathBuf, PathBuf) {
    let root = std::env::temp_dir().join(format!("pill-node-fw-home-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let root = std::fs::canonicalize(root).unwrap();
    let home = root.join("home");
    let data = home.join(".pill").join("node");
    for thread in [THREAD, OTHER] {
        std::fs::create_dir_all(data.join("threads").join(thread)).unwrap();
    }
    std::fs::create_dir_all(home.join(".ssh")).unwrap();
    // SAFETY: the only test in this binary, before anything reads them.
    unsafe {
        std::env::set_var("HOME", &home);
        std::env::set_var("PILL_NODE_DATA", &data);
    }
    (root, home, data)
}

#[test]
fn a_threads_files_are_saved_in_the_real_layout_and_nothing_else_of_pills_state_is() {
    let (root, home, data) = layout();
    let state = FileWriteState::with_budget(&data, 1 << 20).unwrap();
    let own = data.join("threads").join(THREAD);
    let file = text(&own.join("plan.md"));
    std::fs::write(&file, b"one").unwrap();
    let member = WriteAuthority::Member;

    // The member: stat, save, history and restore of a thread's deliverable.
    let stat = state.stat(&FileStatOrder { id: "st".into(), authority: member.clone(), args: FileStatArgs { path: file.clone(), ..FileStatArgs::default() } });
    let seen = stat.reply.unwrap_or_else(|| panic!("{:?}", stat.error));
    assert!(seen.writable, "the member may save a thread's file");
    let token = stage(&state, &member, "member:ana", &file, b"two").unwrap();
    let Ok(FileCommitOutcome::Committed { snapshot_id: Some(first), .. }) = commit(&state, &member, "member:ana", &file, &token, 1) else { panic!("not committed") };
    assert_eq!(std::fs::read(&file).unwrap(), b"two");
    let history_of = |authority: &WriteAuthority, path: &str| state.history(&FileHistoryOrder { id: "h".into(), authority: authority.clone(), args: FileHistoryArgs { path: path.into(), ..FileHistoryArgs::default() } });
    let history = history_of(&member, &file);
    let history = history.reply.unwrap_or_else(|| panic!("{:?}", history.error));
    assert_eq!(history.entries.len(), 1, "the member reads a thread's file's history");
    // P2-R1: the thread itself reads its own file's history; another thread,
    // or an order that names no one, never does.
    let itself = WriteAuthority::Scoped { roots: Vec::new(), thread: Some(ThreadId::parse(THREAD).unwrap()) };
    let mine = history_of(&itself, "plan.md");
    assert_eq!(mine.reply.unwrap_or_else(|| panic!("{:?}", mine.error)).entries.len(), 1, "its own, by a path not absolute");
    let other = WriteAuthority::Scoped { roots: Vec::new(), thread: Some(ThreadId::parse(OTHER).unwrap()) };
    for authority in [&other, &WriteAuthority::None] {
        let theirs = history_of(authority, &file);
        assert_eq!(theirs.error.map(|e| e.kind), Some(FileWriteErrorKind::Refused), "{authority:?}");
    }
    let restored = state.restore(&FileRestoreOrder { id: "r".into(), actor: "member:ana".into(), authority: member.clone(), lease_epoch: 2, args: FileRestoreArgs { path: file.clone(), snapshot_id: first, ..FileRestoreArgs::default() } });
    assert!(matches!(restored.outcome, Some(FileCommitOutcome::Committed { .. })), "{restored:?}");
    assert_eq!(std::fs::read(&file).unwrap(), b"one");

    // The thread itself, in its own folder, by a path not absolute.
    let agent = WriteAuthority::Scoped { roots: Vec::new(), thread: Some(ThreadId::parse(THREAD).unwrap()) };
    let token = stage(&state, &agent, &format!("thread:{THREAD}"), "notes.md", b"mine").unwrap();
    assert!(matches!(commit(&state, &agent, &format!("thread:{THREAD}"), "notes.md", &token, 1), Ok(FileCommitOutcome::Committed { .. })));
    assert_eq!(std::fs::read(own.join("notes.md")).unwrap(), b"mine");
    // Never another thread's folder, written or read.
    let theirs = text(&data.join("threads").join(OTHER).join("x.md"));
    assert_eq!(stage(&state, &agent, &format!("thread:{THREAD}"), &theirs, b"x").unwrap_err().kind, FileWriteErrorKind::Refused);
    let peek = state.stat(&FileStatOrder { id: "st".into(), authority: agent.clone(), args: FileStatArgs { path: theirs.clone(), ..FileStatArgs::default() } });
    assert_eq!(peek.error.map(|e| e.kind), Some(FileWriteErrorKind::Refused));

    // Nothing else of Pill's state, nor a secret, by anyone.
    for path in [data.join("store.db"), data.join("threads").join("x.txt"), state.history_dir().join("x"), home.join(".pill").join("hub.toml"), home.join(".ssh").join("config"), own.join(".ssh").join("id")] {
        for authority in [&member, &agent] {
            let refused = stage(&state, authority, "member:ana", &text(&path), b"x").expect_err(&text(&path));
            assert_eq!(refused.kind, FileWriteErrorKind::Refused, "{}", path.display());
        }
    }
    assert_eq!(state.staged(), 0);
    let _ = std::fs::remove_dir_all(&root);
}
