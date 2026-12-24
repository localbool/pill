//! P2-6 (`itm_01M9S6K6814NF6F8RGW6D67CNC`): a node whose data is kept
//! somewhere other than `~/.pill` (`PILL_NODE_DATA`) holds a thread's folder
//! under its `threads/` to the threads the hub says it may use
//! (`CreateThread::folder_threads`: its own and its line's), never taking
//! "named outright" as leave. The record knows a thread's folder only under
//! `~/.pill/node/threads`, so here it would pass any `<data>/threads/<id>`:
//! the node alone stands between a thread and a sealed thread's workspace.
//!
//! Run with `cargo test -p pill-node --test starter_folder_lineage`.

mod common;

use std::path::Path;
use std::time::Duration;

use common::*;
use pill_proto::wire::{AskBefore, CreateThread, HubFrame, StartTurn};
use pill_proto::ThreadId;

const SOON: Duration = Duration::from_secs(60);
const STAND_IN: &str = "mock";

fn create(id: &str, thread: &ThreadId, folder: Option<&Path>, folder_threads: Vec<ThreadId>) -> HubFrame {
    HubFrame::CreateThread(CreateThread {
        id: id.into(),
        thread: thread.clone(),
        title: id.into(),
        harness: STAND_IN.into(),
        model: None,
        folder: folder.map(|folder| folder.to_string_lossy().into_owned()),
        ask_before: AskBefore::default(),
        worktree: false,
        reads_only: false,
        moved: false,
        base: 0,
        folder_threads,
    })
}

/// A turn of `thread` that says its line as `folder_threads` does: `None`,
/// as a hub from before; `Some`, as the hub says it every turn now.
fn turn_saying(hub: &Hub, thread: &ThreadId, text: &str, folder_threads: Option<Vec<ThreadId>>) -> (String, HubFrame) {
    let (id, frame) = hub.turn_frame(thread, text, None);
    let HubFrame::StartTurn(turn) = frame else { panic!("not a turn") };
    (id, HubFrame::StartTurn(StartTurn { folder_threads, ..turn }))
}

fn refused_as_not_of_its_line(applied: &pill_proto::wire::Applied, what: &str) {
    assert!(!applied.ok, "{what} was made");
    let why = applied.error.as_deref().unwrap_or_default();
    assert!(why.contains("another thread's folder") && why.contains("not one of its line"), "{what}: {why}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_its_data_kept_elsewhere_a_thread_works_only_in_its_own_and_its_lines_folders() {
    let scratch = Scratch::new("lineage-custom-data");
    // The node's data, kept outside `~/.pill`.
    let data = scratch.dir.join("srv/pill-data");
    std::fs::create_dir_all(&data).unwrap();
    assert!(!data.components().any(|part| part.as_os_str() == ".pill"), "the premise: its data is not under ~/.pill");
    let hub = Hub::start().await;
    let data_env = data.to_string_lossy().into_owned();
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("PILL_NODE_DATA", data_env.as_str())]);
    hub.hellos(1, SOON).await;
    let made = |applied: &pill_proto::wire::Applied, what: &str| assert!(applied.ok, "{what} was not made: {:?}", applied.error);

    // A starter, and a thread unrelated to it (a sealed project's, say),
    // each in a folder of its own.
    let starter = hub.new_thread_id();
    made(&hub.order("create-starter", &create("create-starter", &starter, None, vec![starter.clone()])).await, "the starter");
    let sealed = hub.new_thread_id();
    made(&hub.order("create-sealed", &create("create-sealed", &sealed, None, vec![sealed.clone()])).await, "the sealed thread");
    let starters = data.join("threads").join(starter.as_str());
    let sealeds = data.join("threads").join(sealed.as_str());
    assert!(starters.is_dir() && sealeds.is_dir(), "the premise: each has its folder in the node's data");

    // A thread of the starter's line, given its folder named outright: made.
    let reader = hub.new_thread_id();
    made(&hub.order("create-reader", &create("create-reader", &reader, Some(&starters), vec![reader.clone(), starter.clone()])).await, "the starter's reader");

    // An unrelated thread's folder named outright, under the node's data:
    // refused, whatever else its line holds.
    let intruder = hub.new_thread_id();
    let applied = hub.order("create-intruder", &create("create-intruder", &intruder, Some(&sealeds), vec![intruder.clone(), starter.clone()])).await;
    refused_as_not_of_its_line(&applied, "a thread in an unrelated thread's folder");
    // Nor with no line said at all (a hub from before): its own folder only.
    let unsaid = hub.new_thread_id();
    let applied = hub.order("create-unsaid", &create("create-unsaid", &unsaid, Some(&starters), Vec::new())).await;
    refused_as_not_of_its_line(&applied, "a thread named no line, in a starter's folder");
    // Nor by a path that climbs back into one from a folder of its line.
    let climber = hub.new_thread_id();
    let climb = starters.join("..").join(sealed.as_str());
    let applied = hub.order("create-climber", &create("create-climber", &climber, Some(&climb), vec![climber.clone(), starter.clone()])).await;
    refused_as_not_of_its_line(&applied, "a thread climbing into an unrelated thread's folder");
    // Nor through a link from a folder of its line.
    #[cfg(unix)]
    {
        let link = starters.join("to-sealed");
        std::os::unix::fs::symlink(&sealeds, &link).unwrap();
        let linked = hub.new_thread_id();
        let applied = hub.order("create-linked", &create("create-linked", &linked, Some(&link), vec![linked.clone(), starter.clone()])).await;
        refused_as_not_of_its_line(&applied, "a thread linked into an unrelated thread's folder");
        std::fs::remove_file(&link).unwrap();
    }

    // Its own folder named outright, with no line said: made.
    let own = hub.new_thread_id();
    let owns = data.join("threads").join(own.as_str());
    std::fs::create_dir_all(&owns).unwrap();
    made(&hub.order("create-own", &create("create-own", &own, Some(&owns), Vec::new())).await, "a thread in its own folder");

    // The reader's line is kept with it: its turns run in its starter's
    // folder.
    hub.start_turn(&reader, "Look around").await;
    hub.turns_ended(&reader, 1, SOON).await;
    // Made again by the hub with a line that no longer holds the starter
    // (moved across a sealed wall, say): its next turn is refused before
    // anything runs there.
    made(&hub.order("create-reader-again", &create("create-reader-again", &reader, Some(&starters), vec![reader.clone()])).await, "the reader, made again");
    let (id, frame) = hub.turn_frame(&reader, "Go on", None);
    refused_as_not_of_its_line(&hub.order(&id, &frame).await, "a turn in a starter's folder no longer of its line");
    node.stop();
}

/// P1-1 (Step 3 audit): a thread made before its node kept a line (its row
/// in its starter's `<data>/threads/<starter>/tree`, none kept) is healed by
/// the line its next turn says (`StartTurn::folder_threads`), kept before its
/// folder is asked again; a turn whose line lost the starter shrinks what is
/// kept and is refused (R1); and a turn from a hub from before (`None`)
/// leaves what was kept as it is, either way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_turn_says_the_line_a_thread_is_held_to_and_one_from_before_leaves_it() {
    let scratch = Scratch::new("lineage-each-turn");
    let data = scratch.dir.join("srv/pill-data");
    std::fs::create_dir_all(&data).unwrap();
    let hub = Hub::start().await;
    let data_env = data.to_string_lossy().into_owned();
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("PILL_NODE_DATA", data_env.as_str())]);
    hub.hellos(1, SOON).await;
    let made = |applied: &pill_proto::wire::Applied, what: &str| assert!(applied.ok, "{what} was not made: {:?}", applied.error);

    let starter = hub.new_thread_id();
    made(&hub.order("create-starter", &create("create-starter", &starter, None, vec![starter.clone()])).await, "the starter");
    let tree = data.join("threads").join(starter.as_str()).join("tree");
    std::fs::create_dir_all(&tree).unwrap();
    let helper = hub.new_thread_id();
    made(&hub.order("create-helper", &create("create-helper", &helper, Some(&tree), vec![helper.clone(), starter.clone()])).await, "the starter's helper");
    // As a node from before left it: its row in the starter's tree, and no
    // line kept (made again with none said, which a thread the node has
    // already keeps as it is but for its line).
    made(&hub.order("create-helper-before", &create("create-helper-before", &helper, Some(&tree), Vec::new())).await, "the helper, made again by a hub from before");
    // A hub from before says no line with its turn either: its own folder
    // alone, so the starter's tree is refused.
    let (id, frame) = turn_saying(&hub, &helper, "From before", None);
    refused_as_not_of_its_line(&hub.order(&id, &frame).await, "a turn from before, no line kept");

    // The hub says its line with its turn: kept first, and it runs there.
    let (id, frame) = turn_saying(&hub, &helper, "Healed", Some(vec![helper.clone(), starter.clone()]));
    made(&hub.order(&id, &frame).await, "a turn saying its line");
    hub.turns_ended(&helper, 1, SOON).await;
    // A turn from a hub from before keeps that line: it runs there too.
    let (id, frame) = turn_saying(&hub, &helper, "Kept", None);
    made(&hub.order(&id, &frame).await, "a turn saying nothing, the line kept");
    hub.turns_ended(&helper, 2, SOON).await;

    // The line lost the starter (sealed away, say): what is kept shrinks,
    // and the turn is refused before anything runs there (R1).
    let (id, frame) = turn_saying(&hub, &helper, "Shrunk", Some(vec![helper.clone()]));
    refused_as_not_of_its_line(&hub.order(&id, &frame).await, "a turn whose line no longer holds the starter");
    // And one from before keeps it shrunk.
    let (id, frame) = turn_saying(&hub, &helper, "Still shrunk", None);
    refused_as_not_of_its_line(&hub.order(&id, &frame).await, "a turn from before, after the line shrank");
    node.stop();
}
