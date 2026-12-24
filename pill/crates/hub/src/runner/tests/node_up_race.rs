//! A node's line takes frames from the moment it is put, before the runner
//! has taken its `NodeUp` (itm_01MAH0XH4TWRMW4A7EC0TF79AX): a turn handed in
//! between is made for what that very line's hello said, never for nothing
//! or for what the connection before it read; it goes out once; and one the
//! connection before never took is made again for the newer.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use pill_proto::transcript::EntryBody;
use pill_proto::vm::{Isolation, VmDriverKind, VmNetwork, VmReport, VmSettings};
use pill_proto::wire::{
    Applied, EntryFrame, NodeFrame, Steer, TurnMark, TurnOutcome, CROSS_HARNESS_HANDOFF_FEATURE, HUB_COMPACT_FEATURE, PROJECT_MENTIONS_FEATURE, STEER_ONLY_RUNNING_FEATURE, THREAD_ENTRY_FEATURE, WIRE_VERSION,
};
use pill_proto::{Envelope, Output, TurnMention};
use serde_json::json;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use super::*;

const KEY: &str = "the-key-this-node-was-given";
/// Reads a project tag, and takes the hub's handoffs (so is told its slot).
const READS: &[&str] = &["durable_steer", PROJECT_MENTIONS_FEATURE, CROSS_HARNESS_HANDOFF_FEATURE, THREAD_ENTRY_FEATURE];
/// From before both.
const OLDER: &[&str] = &["durable_steer"];
const SOON: Duration = Duration::from_secs(20);
/// How long a line is listened to for what must not come.
const A_WHILE: Duration = Duration::from_millis(500);

/// A hub with a paired node and a thread, whose first message waits to be
/// sent ([`World::send`]).
struct World {
    hub: crate::Hub,
    owner: Actor,
    dir: std::path::PathBuf,
    node: NodeId,
    thread: ThreadId,
    project: pill_proto::ProjectId,
}

impl World {
    async fn start(name: &str) -> World {
        World::start_on(name, "a-harness").await
    }

    /// [`World::start`], its thread on `harness`.
    async fn start_on(name: &str, harness: &str) -> World {
        let dir = std::env::temp_dir().join(format!("pill-hub-node-up-race-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let clock = Arc::new(crate::ManualClock::at(1_900_000_000_000));
        let config = crate::Config::at(&dir);
        let member = crate::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
        let hub = crate::Hub::start(config, clock).await.unwrap();
        let owner = Actor::Member { member };
        let made = |id: &'static str, command: Command| {
            let (record, owner) = (hub.record.clone(), owner.clone());
            async move {
                match record.apply(Envelope::new(id, owner, command)).await.unwrap().output {
                    Output::Created { row } => row.id,
                    _ => String::new(),
                }
            }
        };
        let node = made("node", Command::NodePair(serde_json::from_value(json!({ "name": "Studio", "public_key": crate::keys::digest(KEY) })).unwrap())).await;
        made("harness", Command::HarnessAdd(serde_json::from_value(json!({ "name": harness, "version": "1" })).unwrap())).await;
        let project = made("project", Command::ProjectCreate(serde_json::from_value(json!({ "name": "Website" })).unwrap())).await;
        let thread = made("thread", Command::ThreadCreate(serde_json::from_value(json!({ "title": "Errands", "harness": harness })).unwrap())).await;
        crate::mirror(&hub.record, &hub.keys).await.unwrap();
        hub.settle().await;
        World { node: node.parse().unwrap(), thread: thread.parse().unwrap(), project: project.parse().unwrap(), hub, owner, dir }
    }

    /// The owner's message, which tags the project.
    async fn send(&self) {
        self.command("send", "thread.send", self.tagged("Ask @Website")).await;
    }

    /// What says `text`, tagging the project.
    fn tagged(&self, text: &str) -> serde_json::Value {
        json!({ "thread": self.thread, "text": text, "mentions": [{ "kind": "project", "project": self.project }] })
    }

    /// The owner's command `name`, under `id`.
    async fn command(&self, id: &str, name: &str, args: serde_json::Value) {
        let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"));
        self.hub.record.apply(Envelope::new(id, self.owner.clone(), command)).await.unwrap_or_else(|err| panic!("{name}: {err:?}"));
    }

    async fn row(&self) -> Thread {
        let id = self.thread.clone();
        self.hub.record.read(move |store| store.find::<Thread>(id.as_str())).await.unwrap().expect("the thread")
    }

    /// Waits until `is` holds of the thread's row.
    async fn row_is(&self, what: &str, is: impl Fn(&Thread) -> bool) {
        let until = tokio::time::Instant::now() + SOON;
        loop {
            let row = self.row().await;
            if is(&row) {
                return;
            }
            assert!(tokio::time::Instant::now() < until, "{what}: {row:?}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// The runner stops at `point` once `ask` has it come there: the signal
    /// that lets it go on.
    async fn stopped_at(&self, point: &'static str, ask: impl std::future::Future<Output = ()>) -> Arc<tokio::sync::Notify> {
        let (reached, go) = self.hub.nodes.outbox().pause_at(point);
        ask.await;
        tokio::time::timeout(SOON, reached.notified()).await.unwrap_or_else(|_| panic!("the runner never came to {point}"));
        go
    }

    /// The thread's first turn, begun on `line` and still running there.
    async fn running(&self, line: &mut Dialled) -> StartTurn {
        self.send().await;
        // Made there, and given its tools, as a node says of each: a thread
        // its node never said it made is one it lost.
        let heard = line.until_its_turn().await;
        for frame in &heard {
            match frame {
                HubFrame::CreateThread(create) => line.applied(&create.id).await,
                HubFrame::Tools(tools) => line.applied(&tools.id).await,
                _ => {}
            }
        }
        let turn = turn_in(&heard).clone();
        line.begin(&turn, 1).await;
        let until = tokio::time::Instant::now() + SOON;
        while !self.hub.transcripts.view(&self.thread).is_some_and(|view| view.turn_open) {
            assert!(tokio::time::Instant::now() < until, "its turn is open");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        self.hub.settle().await;
        turn
    }

    /// The thread's first turn, run to its end on `line`.
    async fn ran(&self, line: &mut Dialled) {
        self.running(line).await;
        line.piece(2, Some(EntryBody::Text { text: "Asked them.".into() }), None).await;
        line.piece(3, None, Some(TurnMark::Ended { outcome: TurnOutcome::Completed, error: None, how: None, grant: None, prompt_persisted: false })).await;
        self.row_is("its first turn over", |row| row.last_turn.is_some() && row.turn.is_none()).await;
        self.hub.settle().await;
    }

    /// The node dials, its hello saying it reads `features` and that the
    /// turns of `live` still run there.
    async fn dial_running(&self, features: &[&str], live: &[ThreadId]) -> Dialled {
        let (mut socket, _) = tokio_tungstenite::connect_async(format!("ws://{}", self.hub.node_address())).await.unwrap();
        let mut hello = json!({ "frame": "hello", "wire": WIRE_VERSION, "node": self.node, "key": KEY, "engine": "stand-in", "version": crate::config::VERSION, "features": features, "live": live });
        if features.contains(&"microvm") {
            hello["microvm"] = json!(VmReport { available: true, reason: None, driver: VmDriverKind::VirtualizationFramework, settings: VmSettings::default(), active: Vec::new() });
        }
        socket.send(Message::Text(hello.to_string())).await.unwrap();
        Dialled { socket, thread: self.thread.clone() }
    }

    /// The node dials and stops in the window: its line put and taking
    /// frames, its `NodeUp` not yet said to the runner until the second
    /// signal is given.
    async fn dial_into_the_window(&self, features: &[&str]) -> (Dialled, Arc<tokio::sync::Notify>) {
        self.dial_running_into_the_window(features, &[]).await
    }

    /// [`World::dial_into_the_window`], saying the turns of `live` still run
    /// there.
    async fn dial_running_into_the_window(&self, features: &[&str], live: &[ThreadId]) -> (Dialled, Arc<tokio::sync::Notify>) {
        let before = self.hub.nodes.outbox().connection(&self.node);
        let (reached, go) = self.hub.nodes.pause_before_still_in();
        let line = self.dial_running(features, live).await;
        tokio::time::timeout(SOON, reached.notified()).await.expect("its line is put");
        let now = self.hub.nodes.outbox().connection(&self.node);
        assert!(now.is_some() && now != before, "the new line is the node's: {before:?}, {now:?}");
        (line, go)
    }

    /// Its `NodeUp` is taken, and all it asked for done.
    async fn up(&self, go: &tokio::sync::Notify) {
        go.notify_one();
        tokio::time::timeout(SOON, async {
            while !self.hub.nodes.online().contains(&self.node) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("shown connected");
        // Said to the runner a few awaits after it is shown: behind every
        // frame of its link-up, which the hub answers in order.
        tokio::time::sleep(Duration::from_millis(500)).await;
        self.hub.settle().await;
    }

    async fn end(self) {
        self.hub.stop().await;
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// The node's end of a line.
struct Dialled {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    thread: ThreadId,
}

impl Dialled {
    /// The next frame of the thread's, whatever it orders, if one comes
    /// `within`.
    async fn any(&mut self, within: Duration) -> Option<HubFrame> {
        tokio::time::timeout(within, async {
            while let Some(Ok(message)) = self.socket.next().await {
                let Message::Text(text) = message else { continue };
                let Ok(frame) = serde_json::from_str::<HubFrame>(&text) else { continue };
                let of = match &frame {
                    HubFrame::CreateThread(create) => &create.thread,
                    HubFrame::Tools(tools) => &tools.thread,
                    HubFrame::ThreadEntry(entry) => &entry.thread,
                    HubFrame::StartTurn(turn) => &turn.thread,
                    HubFrame::Steer(steer) => &steer.thread,
                    HubFrame::Interrupt(order) => &order.thread,
                    _ => continue,
                };
                if *of == self.thread {
                    return Some(frame);
                }
            }
            None
        })
        .await
        .ok()
        .flatten()
    }

    /// The next frame of the thread's that starts or stops a turn, if one
    /// comes `within`.
    async fn next(&mut self, within: Duration) -> Option<HubFrame> {
        let until = tokio::time::Instant::now() + within;
        while let Some(frame) = self.any(until.saturating_duration_since(tokio::time::Instant::now())).await {
            if matches!(frame, HubFrame::StartTurn(_) | HubFrame::Interrupt(_)) {
                return Some(frame);
            }
        }
        None
    }

    /// Every frame of the thread's up to its next turn's start, that start
    /// last.
    async fn until_its_turn(&mut self) -> Vec<HubFrame> {
        let mut heard = Vec::new();
        while let Some(frame) = self.any(SOON).await {
            let last = matches!(frame, HubFrame::StartTurn(_));
            heard.push(frame);
            if last {
                return heard;
            }
        }
        panic!("no turn came: {heard:?}");
    }

    /// Nothing at all of the thread's comes on this line for a while.
    async fn hears_nothing(&mut self, why: &str) {
        let heard = self.any(A_WHILE).await;
        assert!(heard.is_none(), "{why}: {heard:?}");
    }

    async fn steer(&mut self) -> Steer {
        match self.any(SOON).await {
            Some(HubFrame::Steer(steer)) => steer,
            other => panic!("not the steer: {other:?}"),
        }
    }

    async fn say(&mut self, frame: NodeFrame) {
        self.socket.send(Message::Text(serde_json::to_string(&frame).unwrap())).await.unwrap();
    }

    async fn applied(&mut self, id: &str) {
        self.say(NodeFrame::Applied(Applied { id: id.to_owned(), ok: true, error: None, stopped: false, rotated: false })).await;
    }

    async fn piece(&mut self, seq: u64, entry: Option<EntryBody>, turn: Option<TurnMark>) {
        let thread = self.thread.clone();
        self.say(NodeFrame::Entry(EntryFrame { thread, seq, at: 1_900_000_000_000, block: seq, open: false, entry, detail: None, turn, ask: None, retract: false })).await;
    }

    /// Takes `turn` and begins it, its start at piece `seq`.
    async fn begin(&mut self, turn: &StartTurn, seq: u64) {
        self.applied(&turn.id).await;
        self.piece(seq, None, Some(TurnMark::Started { harness: None, model: None, member: false, grant: None })).await;
    }

    async fn turn(&mut self) -> StartTurn {
        match self.next(SOON).await {
            Some(HubFrame::StartTurn(turn)) => turn,
            other => panic!("not the thread's turn: {other:?}"),
        }
    }

    /// Nothing more of the turn is sent on this line: neither it again nor
    /// a stop of it.
    async fn hears_no_more(&mut self) {
        let more = self.next(A_WHILE).await;
        assert!(more.is_none(), "sent once, and never stopped: {more:?}");
    }
}

/// `turn` is what a node that reads project tags and takes handoffs is sent
/// (`reads`), or what one from before both is.
fn made_for(turn: &StartTurn, reads: bool, project: &pill_proto::ProjectId) {
    let tag = TurnMention::Project { project: project.clone(), name: "Website".into() };
    assert_eq!(turn.message.mentions, if reads { vec![tag] } else { Vec::new() }, "its project tag, as its line reads one");
    assert_eq!(turn.slot_id.is_some(), reads, "its slot, as its line takes handoffs: {:?}", turn.slot_id);
    assert!(turn.message.context.as_deref().unwrap_or_default().contains("@Website"), "told of the project either way");
}

/// A node's first line: a turn handed on it before its `NodeUp` is taken
/// holds all that line reads, and that `NodeUp` neither sends it again nor
/// stops it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_handed_before_the_node_up_holds_what_its_line_reads() {
    let world = World::start("first").await;
    let (mut line, go) = world.dial_into_the_window(READS).await;
    world.send().await;
    let turn = line.turn().await;
    made_for(&turn, true, &world.project);
    world.up(&go).await;
    line.hears_no_more().await;
    world.end().await;
}

/// A node back as another build, its new line in place of the old and its
/// `NodeUp` not yet taken: a turn handed then is made for the new line,
/// neither for what the old one read (an older build would refuse the
/// frame) nor for less than the new one does.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_handed_as_a_node_is_back_is_made_for_its_new_line() {
    for (name, was, is) in [("updated", OLDER, READS), ("put-back", READS, OLDER)] {
        let world = World::start(name).await;
        let _old = {
            let (line, go) = world.dial_into_the_window(was).await;
            world.up(&go).await;
            line
        };
        let (mut line, go) = world.dial_into_the_window(is).await;
        world.send().await;
        let turn = line.turn().await;
        made_for(&turn, is == READS, &world.project);
        world.up(&go).await;
        line.hears_no_more().await;
        world.end().await;
    }
}

/// A turn the connection before never took is handed again on the newer
/// one, once, under the same frame id, made again for what that one reads.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_an_ended_line_never_took_is_made_again_for_the_newer() {
    let world = World::start("again").await;
    let (mut old, go) = world.dial_into_the_window(READS).await;
    world.up(&go).await;
    world.send().await;
    let first = old.turn().await;
    made_for(&first, true, &world.project);
    let (mut line, go) = world.dial_into_the_window(OLDER).await;
    world.up(&go).await;
    let again = line.turn().await;
    assert_eq!(again.id, first.id, "the same frame, which a node does once");
    made_for(&again, false, &world.project);
    line.hears_no_more().await;
    world.end().await;
}

/// A frame made for one connection waits its turn behind what is being
/// written, and is not sent on one that took its place meanwhile.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_frame_made_for_a_replaced_line_is_not_sent_on_the_newer() {
    let world = World::start("pinned").await;
    let (_old, go) = world.dial_into_the_window(READS).await;
    let before = world.hub.nodes.outbox().connection(&world.node).unwrap();
    world.up(&go).await;
    let (mut line, go) = world.dial_into_the_window(OLDER).await;
    let now = world.hub.nodes.outbox().connection(&world.node).unwrap();
    for (id, conn) in [("for-the-old", before), ("for-the-new", now)] {
        let order = HubFrame::Interrupt(ThreadOrder { id: id.into(), thread: world.thread.clone() });
        world.hub.transcripts.send_after_on(&world.node, conn, &order);
    }
    match line.next(SOON).await {
        Some(HubFrame::Interrupt(order)) => assert_eq!(order.id, "for-the-new"),
        other => panic!("not the order for this line: {other:?}"),
    }
    world.up(&go).await;
    world.end().await;
}

/// What `frames` order, in order.
fn kinds(frames: &[HubFrame]) -> Vec<&'static str> {
    frames
        .iter()
        .map(|frame| match frame {
            HubFrame::CreateThread(_) => "create",
            HubFrame::Tools(_) => "tools",
            HubFrame::ThreadEntry(_) => "entry",
            HubFrame::StartTurn(_) => "turn",
            HubFrame::Steer(_) => "steer",
            HubFrame::Interrupt(_) => "stop",
            _ => "other",
        })
        .collect()
}

fn turn_in(frames: &[HubFrame]) -> &StartTurn {
    match frames.last() {
        Some(HubFrame::StartTurn(turn)) => turn,
        other => panic!("not a turn: {other:?}"),
    }
}

/// The node's line replaced while a turn is being handed on it: all that
/// was made for the old line is dropped, nothing of it reaches the new one
/// ahead of its `NodeUp`, and that has each made again for the new line,
/// once and in order.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_whose_line_is_replaced_as_it_is_handed_is_made_again_whole() {
    for (name, was, is) in [("mid-updated", OLDER, READS), ("mid-put-back", READS, OLDER)] {
        let world = World::start(name).await;
        let (_old, go) = world.dial_into_the_window(was).await;
        world.up(&go).await;
        let on = world.stopped_at("dispatch:linked", world.send()).await;
        let (mut line, go) = world.dial_into_the_window(is).await;
        on.notify_one();
        line.hears_nothing("made for the line before, and its own `NodeUp` still to come").await;
        world.up(&go).await;
        let heard = line.until_its_turn().await;
        assert_eq!(kinds(&heard), ["create", "tools", "turn"], "{name}: each once, in order");
        made_for(turn_in(&heard), is == READS, &world.project);
        line.hears_nothing("handed once").await;
        world.end().await;
    }
}

/// The same for a turn that moves the thread to another harness: the entry
/// that says so goes with the turn, never ahead of it to a line it was not
/// made for.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_handoffs_entry_goes_only_with_its_turn() {
    let world = World::start("handoff").await;
    world.command("other-harness", "harness.add", json!({ "name": "b-harness", "version": "1" })).await;
    let (mut old, go) = world.dial_into_the_window(READS).await;
    world.up(&go).await;
    world.ran(&mut old).await;
    world.command("move", "thread.handoff", json!({ "thread": world.thread, "model": "m-1", "harness": "b-harness" })).await;
    let on = world.stopped_at("dispatch:linked", world.command("next", "thread.send", world.tagged("And now?"))).await;
    let (mut line, go) = world.dial_into_the_window(READS).await;
    on.notify_one();
    line.hears_nothing("its entry was made for the line before").await;
    world.up(&go).await;
    let heard = line.until_its_turn().await;
    let turn = turn_in(&heard);
    let generation = turn.handoff.as_ref().expect("moved, its history with it").generation;
    let opened = heard.iter().rev().find_map(|frame| match frame {
        HubFrame::ThreadEntry(entry) => Some(entry),
        _ => None,
    });
    let opened = opened.expect("its entry, ahead of the turn");
    assert_eq!((opened.key.clone(), opened.open), (format!("handoff:{generation}"), true), "said running last: {heard:?}");
    assert_eq!(kinds(&heard).iter().filter(|kind| **kind == "turn").count(), 1);
    world.end().await;
}

/// A turn placed in its node's Isolated VM, the node back as a build from
/// before them ere the turn is handed: never sent there, where it would run
/// on the machine itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_isolated_turn_is_never_handed_to_a_line_that_runs_no_vm() {
    let world = World::start("isolated").await;
    let vm: Vec<&str> = READS.iter().copied().chain(["microvm", "microvm_network"]).collect();
    let (_old, go) = world.dial_into_the_window(&vm).await;
    world.up(&go).await;
    let node = world.node.clone();
    let until = tokio::time::Instant::now() + SOON;
    loop {
        let id = node.clone();
        let row = world.hub.record.read(move |store| store.find::<pill_proto::Node>(id.as_str())).await.unwrap().unwrap();
        if row.microvm.is_some_and(|vm| vm.available) {
            break;
        }
        assert!(tokio::time::Instant::now() < until, "its VM is in the record");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    world.command("target", "thread.set_target", json!({ "thread": world.thread, "target": format!("vm:{node}") })).await;
    let on = world.stopped_at("dispatch:placed", world.send()).await;
    let (mut line, go) = world.dial_into_the_window(READS).await;
    on.notify_one();
    line.hears_nothing("placed in a VM this line does not run").await;
    world.up(&go).await;
    line.hears_nothing("nor once it is taken up").await;
    world.end().await;
}

/// [`isolated_on`]: held to the connection the turn is handed on.
#[test]
fn an_isolated_turn_is_held_to_what_its_line_runs() {
    let none = Speaks::default();
    let vm = Speaks { microvm: true, ..none };
    let told = Speaks { microvm_network: true, ..vm };
    let name = || "Studio".to_owned();
    let on = |network: Option<VmNetwork>| Some(Isolation { key: "thr".into(), compartment: None, label: String::new(), network });
    let off = Some(VmNetwork::OFF);
    let open = Some(VmNetwork::default());
    assert_eq!(isolated_on(None, &none, name), Ok(None), "on the machine itself: nothing to hold it to");
    assert_eq!(isolated_on(on(open), &none, name), Err("Studio runs a version of pill that cannot run an Isolated VM: update it there".to_owned()));
    assert_eq!(isolated_on(on(off), &vm, name), Err("Studio cannot keep this thread's VM off the network: update it".to_owned()));
    assert_eq!(isolated_on(on(open), &vm, name), Ok(on(None)), "no narrower than the default: run, with none named");
    assert_eq!(isolated_on(on(off), &told, name), Ok(on(off)));
}

/// A steer into a running turn as its node's line goes or is replaced,
/// just before it is sent or just after: never sent on the new line ahead
/// of its `NodeUp`, then sent once, made for that one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steer_whose_line_goes_is_sent_once_on_the_next_and_made_for_it() {
    let reads: Vec<&str> = READS.iter().copied().chain([STEER_ONLY_RUNNING_FEATURE]).collect();
    for (name, point, gone, is) in [
        ("steer-gone", "steer:ready", true, reads.as_slice()),
        ("steer-gone-older", "steer:ready", true, OLDER),
        ("steer-before", "steer:ready", false, OLDER),
        ("steer-after", "steer:linked", false, OLDER),
        ("steer-after-same", "steer:linked", false, reads.as_slice()),
    ] {
        let world = World::start(name).await;
        let (mut old, go) = world.dial_into_the_window(&reads).await;
        world.up(&go).await;
        world.running(&mut old).await;
        let on = world.stopped_at(point, world.command("steer", "thread.steer", world.tagged("And ask @Website twice"))).await;
        if gone {
            world.hub.nodes.outbox().drop_node(&world.node, "gone, for the test");
            on.notify_one();
            world.hub.settle().await;
        }
        let (mut line, go) = world.dial_running_into_the_window(is, std::slice::from_ref(&world.thread)).await;
        on.notify_one();
        line.hears_nothing("not made for this line, whose `NodeUp` is still to come").await;
        world.up(&go).await;
        let steer = line.steer().await;
        assert_eq!(steer.message.text, "And ask @Website twice", "{name}");
        assert_eq!(steer.message.mentions.len(), usize::from(is != OLDER), "{name}: its project tag, as this line reads one");
        line.hears_nothing("sent once").await;
        world.end().await;
    }
}

/// A steer and a stop the record takes once its node's new line is put, its
/// `NodeUp` still to come, that node back without the turn: neither is sent
/// for the turn that is gone. The stop is that turn's end, and the steer the
/// thread's next message.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steer_taken_before_the_node_up_never_reaches_a_turn_that_is_gone() {
    for (name, stopped) in [("steer-for-gone", false), ("steer-and-stop-for-gone", true)] {
        let world = World::start(name).await;
        let (mut old, go) = world.dial_into_the_window(READS).await;
        world.up(&go).await;
        world.running(&mut old).await;
        let (mut line, go) = world.dial_into_the_window(READS).await;
        world.command("steer", "thread.steer", world.tagged("Leave out the hidden ones")).await;
        if stopped {
            world.command("stop", "thread.interrupt", json!({ "thread": world.thread })).await;
        }
        world.hub.settle().await;
        line.hears_nothing("what this line has live is not known yet").await;
        world.up(&go).await;
        let heard = line.until_its_turn().await;
        assert!(!heard.iter().any(|frame| matches!(frame, HubFrame::Steer(_))), "{name}: never steered into a turn that is gone: {heard:?}");
        let text = &turn_in(&heard).message.text;
        assert!(text.contains("Leave out the hidden ones"), "{name}: in the next message, never lost: {text}");
        if stopped {
            assert_eq!(text, "Leave out the hidden ones", "{name}: the steer alone, never a carry-on");
        }
        world.end().await;
    }
}

/// The same, its node back with the turn still live: each is sent once that
/// `NodeUp` is taken, once and in the order it came.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_steer_taken_before_the_node_up_goes_after_it_to_a_live_turn() {
    let world = World::start("steer-for-live").await;
    let (mut old, go) = world.dial_into_the_window(READS).await;
    world.up(&go).await;
    world.running(&mut old).await;
    let (mut line, go) = world.dial_running_into_the_window(READS, std::slice::from_ref(&world.thread)).await;
    world.command("steer", "thread.steer", world.tagged("Also the folders")).await;
    world.command("stop", "thread.interrupt", json!({ "thread": world.thread })).await;
    world.hub.settle().await;
    line.hears_nothing("what this line has live is not known yet").await;
    world.up(&go).await;
    assert_eq!(line.steer().await.message.text, "Also the folders");
    assert!(matches!(line.any(SOON).await, Some(HubFrame::Interrupt(_))), "then the stop");
    line.hears_nothing("each sent once").await;
    world.end().await;
}

/// A turn handed on the new line itself before its `NodeUp` is taken: a
/// steer and a stop for it go to it at once, behind it. Its hello could not
/// name that turn.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_handed_before_the_node_up_is_steered_and_stopped_at_once() {
    let world = World::start("steer-for-handed").await;
    let (mut line, go) = world.dial_into_the_window(READS).await;
    world.send().await;
    line.turn().await;
    world.command("steer", "thread.steer", world.tagged("Also the folders")).await;
    assert_eq!(line.steer().await.message.text, "Also the folders");
    world.command("stop", "thread.interrupt", json!({ "thread": world.thread })).await;
    assert!(matches!(line.any(SOON).await, Some(HubFrame::Interrupt(_))), "stopped there");
    world.up(&go).await;
    world.end().await;
}

/// A turn's end its node wrote, the runner still to be told of it, and the
/// thread looked at meanwhile: the message that waits is never handed for
/// the turn that is over, but for the one that end asks for.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_message_waiting_is_never_handed_for_a_turn_whose_end_is_untold() {
    let world = World::start("end-untold").await;
    let dropped = world.dir.join("dropped-ends");
    std::fs::create_dir_all(&dropped).unwrap();
    std::fs::write(dropped.join(world.thread.as_str()), b"").unwrap();
    // Names this thread's alone: no other test's end is kept from it.
    std::env::set_var("PILL_HUB_TEST_DROP_END_MARKS", &dropped);
    let (mut line, go) = world.dial_into_the_window(READS).await;
    world.up(&go).await;
    let first = world.running(&mut line).await;
    world.command("next", "thread.send", world.tagged("And now?")).await;
    let ended = TurnMark::Ended { outcome: TurnOutcome::Completed, error: None, how: None, grant: None, prompt_persisted: false };
    line.piece(2, None, Some(ended.clone())).await;
    let until = tokio::time::Instant::now() + SOON;
    while world.hub.transcripts.view(&world.thread).is_some_and(|view| view.turn_open) {
        assert!(tokio::time::Instant::now() < until, "its end is written");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    world.hub.settle().await;
    // Anything that has the thread's turn looked at.
    world.hub.runner.send(Msg::SandboxReady { thread: world.thread.clone() }).unwrap_or_else(|_| panic!("the runner takes messages"));
    world.hub.settle().await;
    line.hears_no_more().await;
    let over = world.row().await.turn.expect("the record is still to be told").to_string();
    std::fs::remove_file(dropped.join(world.thread.as_str())).unwrap();
    world.hub.runner.send(Msg::Mark { thread: world.thread.clone(), seq: 2, mark: ended }).unwrap_or_else(|_| panic!("the runner takes messages"));
    let next = line.turn().await;
    assert!(first.id.contains(&over) && !next.id.contains(&over), "for a turn of its own: {} then {}", first.id, next.id);
    assert_eq!(next.message.text, "And now?");
    line.begin(&next, 3).await;
    world.command("steer", "thread.steer", world.tagged("Twice")).await;
    assert_eq!(line.steer().await.message.text, "Twice", "steered as any turn");
    world.end().await;
}

/// A compaction handed on a line that was replaced, every thread looked at
/// before the new line's `NodeUp`: never held again on that line, where
/// nothing would end it but its deadline; the message it held back runs as
/// that `NodeUp` is taken.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_compaction_lost_with_its_line_is_not_held_on_the_next() {
    let world = World::start_on("compaction", "claude-code").await;
    let compacts: Vec<&str> = READS.iter().copied().chain([HUB_COMPACT_FEATURE]).collect();
    let (mut old, go) = world.dial_into_the_window(&compacts).await;
    world.up(&go).await;
    world.ran(&mut old).await;
    world.command("compact", "thread.compact", json!({ "thread": world.thread, "handoff": "Keep the list." })).await;
    world.command("next", "thread.send", world.tagged("And now?")).await;
    let compaction = old.turn().await;
    assert!(compaction.compact.is_some(), "compacted first: {compaction:?}");
    let (mut line, go) = world.dial_into_the_window(&compacts).await;
    world.hub.runner.send(Msg::Reconcile { node: None, conn: None }).unwrap_or_else(|_| panic!("the runner takes messages"));
    world.hub.settle().await;
    line.hears_nothing("its `NodeUp` decides").await;
    world.up(&go).await;
    let turn = line.turn().await;
    assert!(turn.compact.is_none() && turn.message.text == "And now?", "its message runs: {turn:?}");
    world.end().await;
}
