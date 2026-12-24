//! RC-1: a remote command on this machine. The node says it runs them
//! (`remote_job`); it runs one only while the hub's settings say the
//! member has remote commands on here; it runs it in the folder named
//! (absolute, or under `~`), else in the machine's home; and it never runs
//! one for a thread in an Isolated VM, nor in a folder that is not here.
//!
//! Run with `cargo test -p pill-node --test remote_commands`.

mod common;

use std::path::Path;
use std::time::Duration;

use common::*;
use pill_proto::wire::{HubFrame, JobOutKind, JobStream, RunJob, Settings, REMOTE_JOB_FEATURE};
use pill_proto::{IdGen, JobId, ThreadId};

const SOON: Duration = Duration::from_secs(60);

/// How a job ended: what it printed on stdout and its exit code, or why it
/// failed.
async fn run(hub: &Hub, order: RunJob) -> Result<(String, Option<i32>), String> {
    let wanted = order.job.clone();
    assert!(hub.send(&HubFrame::RunJob(order)));
    hub.wait("the job's end", SOON, move |seen| {
        let mine: Vec<_> = seen.job_out.iter().filter(|o| o.job == wanted).collect();
        let end = mine.iter().find_map(|o| match &o.out {
            JobOutKind::Ended { exit_code, .. } => Some(Ok(*exit_code)),
            JobOutKind::Failed { reason } => Some(Err(reason.clone())),
            _ => None,
        })?;
        let out = mine
            .iter()
            .filter_map(|o| match &o.out {
                JobOutKind::Printed { stream: JobStream::Stdout, text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<String>();
        Some(end.map(|code| (out, code)))
    })
    .await
}

/// A remote command for a thread that is not on this machine.
fn remote(folder: Option<&str>, command: &str) -> RunJob {
    let job: JobId = IdGen::new().id(now_ms());
    let thread: ThreadId = IdGen::new().id(now_ms());
    RunJob { job, thread, command: command.into(), isolated: false, env: Default::default(), folder: folder.map(str::to_owned), remote: true }
}

async fn remote_commands(hub: &Hub, id: &str, on: bool) {
    let settings = Settings { id: id.into(), remote_commands: on, ..Settings::default() };
    let applied = hub.order(id, &HubFrame::Settings(settings)).await;
    assert!(applied.ok, "{:?}", applied.error);
}

fn canonical(path: &Path) -> String {
    std::fs::canonicalize(path).unwrap().to_string_lossy().into_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_remote_command_runs_only_while_on_in_the_folder_named_or_home() {
    let scratch = Scratch::new("remote-commands");
    let hub = Hub::start().await;
    let _node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    // It says it runs remote commands.
    assert!(hub.seen(|seen| seen.hellos[0].features.iter().any(|f| f == REMOTE_JOB_FEATURE)), "no `remote_job` in its hello");
    let home = scratch.dir.join("home");
    let work = home.join("work");
    std::fs::create_dir_all(&work).unwrap();
    let elsewhere = scratch.dir.join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();

    // Off until the hub says the member turned them on.
    let why = run(&hub, remote(None, "pwd")).await.unwrap_err();
    assert_eq!(why, pill_node::jobs::REMOTE_OFF);
    remote_commands(&hub, "settings-rc-on", true).await;

    // In the folder named, absolute or under `~`; none named: home.
    let (out, code) = run(&hub, remote(Some(elsewhere.to_str().unwrap()), "pwd")).await.unwrap();
    assert_eq!((out.trim(), code), (canonical(&elsewhere).as_str(), Some(0)));
    let (out, _) = run(&hub, remote(Some("~/work"), "pwd")).await.unwrap();
    assert_eq!(out.trim(), canonical(&work));
    let (out, _) = run(&hub, remote(Some("~"), "pwd")).await.unwrap();
    assert_eq!(out.trim(), canonical(&home));
    let (out, _) = run(&hub, remote(None, "pwd")).await.unwrap();
    assert_eq!(out.trim(), canonical(&home));
    // Its exit code and output come back as any job's.
    let (out, code) = run(&hub, remote(Some("~/work"), "echo hi; exit 3")).await.unwrap();
    assert_eq!((out.as_str(), code), ("hi\n", Some(3)));

    // A folder not here, or not absolute: refused in plain words, unrun.
    let missing = home.join("nowhere");
    let why = run(&hub, remote(Some(missing.to_str().unwrap()), "pwd")).await.unwrap_err();
    assert_eq!(why, pill_node::jobs::folder_missing(&missing));
    let why = run(&hub, remote(Some("work"), "pwd")).await.unwrap_err();
    assert!(why.contains("absolute or under ~"), "{why}");

    // Never for a thread in an Isolated VM.
    let mut boxed = remote(Some("~/work"), "touch ran");
    boxed.isolated = true;
    let why = run(&hub, boxed).await.unwrap_err();
    assert_eq!(why, pill_node::jobs::ISOLATED);
    assert!(!work.join("ran").exists(), "it ran on the machine");

    // A thread's own job given a folder runs only for a thread on this
    // machine: one for a thread not here is refused, unrun.
    let mut not_here = remote(Some(work.to_str().unwrap()), "touch ran");
    not_here.remote = false;
    let why = run(&hub, not_here).await.unwrap_err();
    assert_eq!(why, "This thread isn't on that machine");
    assert!(!work.join("ran").exists(), "it ran for a thread not here");

    // Turned off again: refused, whatever the hub sends.
    remote_commands(&hub, "settings-rc-off", false).await;
    let why = run(&hub, remote(Some("~/work"), "touch ran")).await.unwrap_err();
    assert_eq!(why, pill_node::jobs::REMOTE_OFF);
    assert!(!work.join("ran").exists());
}

#[test]
fn a_jobs_folder_is_its_own_absolute_or_under_home_and_never_odd() {
    use pill_node::jobs::job_folder;
    let scratch = Scratch::new("remote-folder");
    let home = scratch.dir.join("home");
    std::fs::create_dir_all(home.join("code")).unwrap();
    // A thread's own job naming none: its thread's folder.
    assert_eq!(job_folder(None, false, Some(&home)).unwrap(), None);
    // A remote one naming none: home.
    assert_eq!(job_folder(None, true, Some(&home)).unwrap(), Some(home.clone()));
    assert_eq!(job_folder(Some("~"), true, Some(&home)).unwrap(), Some(home.clone()));
    assert_eq!(job_folder(Some("~/code"), true, Some(&home)).unwrap(), Some(home.join("code")));
    assert_eq!(job_folder(Some(home.to_str().unwrap()), false, None).unwrap(), Some(home.clone()));
    // Never relative, never with a NUL, never `~` with no home, never one
    // not here.
    assert!(job_folder(Some("code"), true, Some(&home)).is_err());
    assert!(job_folder(Some("~other/code"), true, Some(&home)).is_err());
    assert!(job_folder(Some("/a\0b"), true, Some(&home)).is_err());
    assert!(job_folder(None, true, None).is_err());
    assert!(job_folder(Some("~/code"), true, None).is_err());
    assert_eq!(job_folder(Some("~/gone"), true, Some(&home)).unwrap_err(), pill_node::jobs::folder_missing(&home.join("gone")));
    // One `~/` is taken off, never more: `~/~/code` is a folder named `~`
    // under home, not home's `code`.
    use pill_node::jobs::job_folder_path;
    assert_eq!(job_folder_path(Some("~/~/code"), true, Some(&home)).unwrap(), Some(home.join("~/code")));
    assert!(job_folder(Some("~/~/code"), true, Some(&home)).is_err(), "no such folder");
    // The path alone looks at no disk.
    assert_eq!(job_folder_path(Some("~/gone"), true, Some(&home)).unwrap(), Some(home.join("gone")));
}
