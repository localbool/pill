//! The link on Windows: the hub serves it on a named pipe that only its
//! user may open, from this machine alone, and the file at the link's path
//! names that pipe. The gateway finds the pipe by that file.

#![cfg(windows)]

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use pill_gateway::link::{GatewayLink, HubLink, LinkSettings};
use pill_gateway::memory::MemoryHub;

/// A directory of this test's own, empty.
fn room(name: &str) -> PathBuf {
    let dir =
        Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("lw-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The names of what is in a directory, in order.
fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

fn within(ms: u64, holds: impl Fn() -> bool) -> bool {
    let until = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < until {
        if holds() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    holds()
}

#[test]
fn the_gateway_finds_the_hubs_pipe_by_the_file_and_a_second_hub_takes_its_place() {
    let dir = room("pipe");
    let path = dir.join("hub.link");
    let hub = MemoryHub::default();
    let first = HubLink::serve(&path, hub.hub()).unwrap();
    // One file, the link's own: nothing beside it.
    assert_eq!(names_in(&dir), ["hub.link"]);
    let named = std::fs::read_to_string(&path).unwrap();
    assert!(named.starts_with(r"\\.\pipe\pill-gw-"), "{named}");

    let link = GatewayLink::connect(LinkSettings {
        path: path.clone(),
        ask_ms: 500,
        ping_ms: 100,
        silent_ms: 400,
        start_ms: 5_000,
        ..LinkSettings::default()
    })
    .unwrap();
    assert!(within(10_000, || first.view().connected && link.view().up));

    // A second hub's link takes the place of the first: the file names its
    // pipe, and the first, stopped, leaves it be.
    let second = HubLink::serve(&path, hub.hub()).unwrap();
    let renamed = std::fs::read_to_string(&path).unwrap();
    assert_ne!(renamed, named);
    first.stop();
    assert_eq!(names_in(&dir), ["hub.link"]);
    assert!(within(10_000, || second.view().connected && link.view().up));

    link.stop();
    second.stop();
    assert_eq!(names_in(&dir), Vec::<String>::new());
    let _ = std::fs::remove_dir_all(&dir);
}
