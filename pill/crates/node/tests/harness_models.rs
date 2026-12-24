//! The models Muse Code lists on the node's machine, sent to a stand-in hub
//! (`NodeFrame::HarnessModels`) as the node is welcomed, as the hub's
//! settings change a harness's table, and again on a reconnect; never to a
//! hub that does not take them, and not again for settings that change no
//! harness. Muse is the stand-in (`tests/fixtures/stand-in-muse.py`),
//! signed in in its home inside the node's folder.

// Unix only: its one test runs a Muse stand-in that is a shell script.
#![cfg(unix)]

mod common;

use std::path::PathBuf;
use std::time::Duration;

use common::*;
use pill_proto::wire::{HarnessSettings, HubFrame, Settings};

const SOON: Duration = Duration::from_secs(60);
/// Long enough for a look the node would have started to have been sent.
const QUIET: Duration = Duration::from_secs(4);

fn muse() -> HarnessSettings {
    let text = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../harnesses/muse.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

fn sent(hub: &Hub) -> usize {
    hub.seen(|seen| seen.harness_models.len())
}

async fn until_sent(hub: &Hub, what: &str, count: usize) {
    hub.wait(what, SOON, |seen| (seen.harness_models.len() >= count).then_some(())).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn muses_models_go_to_a_hub_that_takes_them_once_per_welcome_and_per_changed_harness() {
    let scratch = Scratch::new("harness-models");
    let bin = scratch.dir.join("muse-bin");
    std::fs::create_dir_all(&bin).unwrap();
    let exe = bin.join("muse");
    write_executable(&exe, std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/stand-in-muse.py")).unwrap());
    let path = std::env::join_paths(std::iter::once(bin.clone()).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()))).unwrap();
    // Muse signed in here, in its home inside the node's folder.
    let config = scratch.dir.join("node/homes/muse/xdg/config/muse");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(config.join("auth.json"), r#"{"label":"a@example.com"}"#).unwrap();

    let hub = Hub::start().await;
    hub.takes_harness_models(true);
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("PATH", path.to_str().unwrap())]);
    hub.hellos(1, SOON).await;

    // Welcomed: one list, of all six, the default first.
    until_sent(&hub, "the list on the welcome", 1).await;
    let frame = hub.seen(|seen| seen.harness_models[0].clone());
    assert_eq!(frame.harness, "muse");
    assert_eq!(
        frame.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["muse-wonder-1.0", "muse-wonder-full-1.0", "muse-ember-1.1", "muse-ember-1.0", "muse-spark-1.3", "muse-spark-1.2"],
        "{}",
        node.log_tail()
    );
    assert!(frame.models[0].is_default);
    tokio::time::sleep(QUIET).await;
    assert_eq!(sent(&hub), 1, "one look for one welcome");

    // Settings that name Muse's table for the first time: sent again,
    // though the list is the same (the hub may have passed it over).
    let settings = |id: &str, table: HarnessSettings| HubFrame::Settings(Settings { id: id.into(), harnesses: vec![table], ..Settings::default() });
    assert!(hub.order("settings-1", &settings("settings-1", muse())).await.ok);
    until_sent(&hub, "the list for a changed harness", 2).await;
    // The same settings again: nothing new.
    assert!(hub.order("settings-2", &settings("settings-2", muse())).await.ok);
    tokio::time::sleep(QUIET).await;
    assert_eq!(sent(&hub), 2, "settings that change no harness send nothing");
    // Muse's table changed: sent again.
    let mut changed = muse();
    changed.env.insert("STAND_IN_NOTE".into(), "changed".into());
    assert!(hub.order("settings-3", &settings("settings-3", changed)).await.ok);
    until_sent(&hub, "the list for a changed table", 3).await;

    // A reconnect: welcomed again, sent again.
    hub.cut();
    hub.hellos(2, SOON).await;
    until_sent(&hub, "the list on the second welcome", 4).await;

    // A hub that does not take them is sent none.
    tokio::time::sleep(QUIET).await;
    let before = sent(&hub);
    hub.takes_harness_models(false);
    hub.cut();
    hub.hellos(3, SOON).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(sent(&hub), before, "never to a hub without `harness_models`");
    assert!(hub.seen(|seen| seen.harness_models.iter().all(|frame| frame.models.len() == 6)));
    node.stop();
}
