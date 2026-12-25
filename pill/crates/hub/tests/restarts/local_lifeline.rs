//! The hub's own node is started with a lifeline: `run --exit-with-parent`
//! and a pipe for standard input that the hub holds, never writes to, and
//! lets go of only when it is gone. The node here is a stand-in that reads
//! its standard input to the end, says so in a file, and then sleeps.
//!
//! Run with `cargo test -p pill-hub --test restarts local_lifeline::`.
//!
//! Unix only: its stand-in node is a `/bin/sh` script, ended by a `SIGKILL`.
#![cfg(unix)]

use crate::common;

use std::os::unix::fs::PermissionsExt;
use std::time::{Duration, Instant};

use common::*;

const QUICK: Duration = Duration::from_secs(20);

#[test]
fn the_hubs_own_node_reads_its_lifeline_to_the_end_only_when_the_hub_is_killed() {
    let scratch = Scratch::new("local-lifeline");
    let ended = scratch.dir.join("ended");
    let args = scratch.dir.join("args");
    let pid = scratch.dir.join("pid");
    let stand_in = scratch.dir.join("node.sh");
    std::fs::write(
        &stand_in,
        format!(
            "#!/bin/sh\necho $$ > '{pid}'\necho \"$@\" > '{args}'\ncat >/dev/null\ntouch '{ended}'\nexec sleep 3600\n",
            pid = pid.display(),
            args = args.display(),
            ended = ended.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&stand_in, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut hub = HubProcess::start(&scratch.dir, &[("PILL_HUB_LOCAL_NODE", stand_in.to_str().unwrap())]);
    let node: i32 = wait("the hub's own node to start", QUICK, || std::fs::read_to_string(&pid).ok().and_then(|text| text.trim().parse().ok()));
    assert_eq!(std::fs::read_to_string(&args).unwrap().trim(), "run --exit-with-parent");

    // While the hub runs, the node's standard input stays open: the hub kept
    // its end, through `keep`'s wait for the node.
    std::thread::sleep(Duration::from_secs(3));
    assert!(!ended.exists(), "the lifeline ended with the hub running: the node would stop and start again");

    // The hub killed outright: its end of the pipe goes with it.
    let killed = Instant::now();
    hub.kill();
    wait("the lifeline to end", QUICK, || ended.exists().then_some(()));
    eprintln!("the hub was killed; its node read the end {:?} later", killed.elapsed());
    // SAFETY: a signal to the stand-in this test started through the hub.
    unsafe { libc::kill(node, libc::SIGKILL) };
}
