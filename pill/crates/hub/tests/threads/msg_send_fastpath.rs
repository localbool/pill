//! What a member's message and a client's catch-up wait on is read on the
//! record's point look-up readers (`Record::read_fast`), never queued
//! behind the long reads (whole snapshots, every thread's reach, searches)
//! that can hold every reader of the shared queue on a busy hub:
//!
//! - a client's sync since a revision a few revisions behind
//!   (`Rows::since`, at most `FAST_SINCE_MAX_REV_GAP`), and the boards it
//!   follows (`board_touched`, `board_schedules_touched`), and the
//!   deliverables it watches (`deliverables_touched`); a catch-up from
//!   revision zero, or across a wider gap, is a long read itself and stays
//!   on the shared queue;
//! - a member's `thread.create` at Home, whose setup check reads a few
//!   small rows (`setup_needs`);
//! - the runner's seat of a thread whose own row changed (a batch that
//!   moved nothing that reaches others: `reach::reseat` by key), which
//!   tells the gateway what that thread's token is now.
//!
//! - a turn's whole start (`Runner::dispatch`, Latency Wave A3): a
//!   project Discussion's, and the owner's assistant thread's on his line,
//!   each handed to its node (`StartTurn`); what it is told that only the
//!   shared queue can read (its project's pulse, the cross-project pulse)
//!   is waited for a moment at most and left out, then told on a later
//!   turn once the readers are free.
//! - a thread's claim of work its duplicates stand down for (Wave HM-10):
//!   the claim's narrow view, its matches' walls, and the matches read
//!   again by key (`Runner::read_targets`), so the running duplicate is
//!   steered to stand down.
//!
//! Each is proved with every shared reader held by a long read, and a
//! shared read shown to wait behind them.
//!
//! Run with `cargo test -p pill-hub --test threads msg_send_fastpath::`.

use crate::common;

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::*;
use pill_gateway::hub::Whose;
use pill_hub::record::Record;
use pill_hub::{Config, Hub, ManualClock};
use pill_proto::{Actor, Command, Envelope, Rejected, Revision, SyncCollection, ThreadId};
use pill_sync::needs::Since;
use serde_json::json;
use tokio::task::JoinHandle;

const T0: i64 = 1_900_000_000_000;
/// Well past any read by key alone, on the slowest runner; a read queued
/// behind the held shared readers never comes in it.
const PROMPTLY: Duration = Duration::from_secs(5);

struct Hubbed {
    hub: Hub,
    member: Client,
    owner: String,
    _scratch: Scratch,
}

/// A hub that takes no work of its own between commands: no progress
/// ticks (`progress_ms: 0`), so its runner reads only for what it is told.
async fn started(name: &str) -> Hubbed {
    std::env::set_var("PILL_RELEASE_GITHUB", "off");
    let scratch = Scratch::new(name);
    let data = scratch.dir.join("hub");
    std::fs::create_dir_all(&data).unwrap();
    let clock = Arc::new(ManualClock::at(T0));
    let mut config = Config::at(&data);
    config.progress_ms = 0;
    let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap().to_string();
    let hub = Hub::start(config, clock).await.unwrap();
    let member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner, "key": hub.keys.local_key() }));
    Hubbed { hub, member, owner, _scratch: scratch }
}

impl Hubbed {
    fn actor(&self) -> Actor {
        serde_json::from_value(json!({ "kind": "member", "member": self.owner })).unwrap()
    }

    fn command(name: &str, args: serde_json::Value) -> Command {
        serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
    }
}

/// Every reader of the record's shared queue held by a long read, until
/// [`Held::release`] (or a drop: a failed assertion never holds the hub's
/// stop for ever).
struct Held {
    held: Arc<AtomicBool>,
    reads: Vec<JoinHandle<Result<(), pill_hub::record::RecordError>>>,
}

impl Held {
    async fn every_shared_reader(record: &Record) -> Held {
        let readers = record.readers();
        let held = Arc::new(AtomicBool::new(true));
        let inside = Arc::new(AtomicUsize::new(0));
        let reads = (0..readers)
            .map(|_| {
                let (record, held, inside) = (record.clone(), held.clone(), inside.clone());
                tokio::spawn(async move {
                    record
                        .read(move |_| {
                            inside.fetch_add(1, Ordering::SeqCst);
                            while held.load(Ordering::SeqCst) {
                                std::thread::sleep(Duration::from_millis(5));
                            }
                            Ok(())
                        })
                        .await
                })
            })
            .collect();
        let pinned = Held { held, reads };
        let until = Instant::now() + Duration::from_secs(10);
        while inside.load(Ordering::SeqCst) < readers && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(inside.load(Ordering::SeqCst), readers, "every shared reader held");
        assert!(tokio::time::timeout(Duration::from_millis(300), record.read(|_| Ok(()))).await.is_err(), "a shared read waits behind the held ones");
        pinned
    }

    async fn release(mut self) {
        self.held.store(false, Ordering::SeqCst);
        for read in std::mem::take(&mut self.reads) {
            read.await.unwrap().unwrap();
        }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        self.held.store(false, Ordering::SeqCst);
    }
}

/// The hub opens at least one reader of each pool, as many as its files
/// allow (or `PILL_HUB_READERS` says), never more than the default
/// short-read pool.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_hub_opens_both_reader_pools() {
    let h = started("fast-readers").await;
    let (readers, fast) = (h.hub.record.readers(), h.hub.record.fast_readers());
    assert!(readers >= 1, "{readers} shared readers");
    assert!((1..=pill_hub::record::FAST_READERS).contains(&fast), "{fast} short-read readers");
    drop(h.member);
    h.hub.stop().await;
}

/// A client's catch-up since a revision, and the boards it follows, are
/// read while every shared reader is held; a whole snapshot still waits
/// behind them, on the shared queue where long reads belong.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_clients_catch_up_never_waits_behind_the_shared_readers() {
    let mut h = started("fast-since").await;
    let before = h.hub.record.revision();
    let (project, _) = h.member.project_with("Launch", json!({}));
    let project: pill_proto::ProjectId = project.parse().unwrap();
    let registered = h.member.done("deliverable.register", json!({ "project": project, "name": "Poster.png", "media_type": "image/png", "source": { "kind": "provider", "provider": "drive", "external_id": "poster" } }));
    let deliverable: pill_proto::DeliverableId = registered["output"]["deliverable"]["deliverable"].as_str().unwrap_or_else(|| panic!("{registered}")).parse().unwrap();
    let rows = h.hub.needs().rows;

    let held = Held::every_shared_reader(&h.hub.record).await;
    let began = Instant::now();
    let since = tokio::time::timeout(PROMPTLY, rows.since(SyncCollection::ALL.to_vec(), before)).await;
    let since_took = began.elapsed();
    let touched = tokio::time::timeout(PROMPTLY, rows.board_touched(vec![project.clone()], before)).await;
    let schedules = tokio::time::timeout(PROMPTLY, rows.board_schedules_touched(vec![project.clone()], before)).await;
    let deliverables = tokio::time::timeout(PROMPTLY, rows.deliverables_touched(before)).await;
    let whole = tokio::time::timeout(Duration::from_millis(300), rows.whole(SyncCollection::ALL.to_vec())).await;
    held.release().await;

    let since = since.unwrap_or_else(|_| panic!("`since` waited behind the shared readers")).unwrap();
    eprintln!("since took {since_took:?} with every shared reader held");
    match since {
        Since::Changes { rev, changes } => {
            assert!(rev > before, "the revision the changes run to");
            assert!(changes.iter().any(|change| change.rev() > before), "the project made is among the changes: {changes:?}");
        }
        other => panic!("{other:?}"),
    }
    touched.unwrap_or_else(|_| panic!("`board_touched` waited behind the shared readers")).unwrap();
    schedules.unwrap_or_else(|_| panic!("`board_schedules_touched` waited behind the shared readers")).unwrap();
    let deliverables = deliverables.unwrap_or_else(|_| panic!("`deliverables_touched` waited behind the shared readers")).unwrap();
    assert!(deliverables.iter().any(|place| place.project.as_ref() == Some(&project) && place.deliverables == [deliverable.clone()]), "{deliverables:?}");
    assert!(whole.is_err(), "a whole snapshot is a long read: it stays on the shared queue");
    drop(h.member);
    h.hub.stop().await;
}

/// A catch-up from revision zero is every row: a long read, on the shared
/// queue, so it waits behind the held shared readers (and never takes the
/// few short-read ones), as do the boards touched since zero. A catch-up a
/// few revisions behind is answered at once beside it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_catch_up_from_zero_or_across_a_wide_gap_waits_on_the_shared_readers() {
    let mut h = started("since-zero").await;
    let before = h.hub.record.revision();
    let (project, _) = h.member.project_with("Launch", json!({}));
    let project: pill_proto::ProjectId = project.parse().unwrap();
    let now = h.hub.record.revision();
    assert!(now > before && pill_hub::clients::since_is_short(now, before), "a small gap");
    assert!(!pill_hub::clients::since_is_short(now, Revision::ZERO));
    let wide = Revision(now.0 + pill_hub::clients::FAST_SINCE_MAX_REV_GAP + 1);
    assert!(!pill_hub::clients::since_is_short(wide, before), "past the bound");
    let rows = h.hub.needs().rows;

    let held = Held::every_shared_reader(&h.hub.record).await;
    let from_zero = tokio::time::timeout(Duration::from_millis(300), rows.since(SyncCollection::ALL.to_vec(), Revision::ZERO)).await;
    let touched_from_zero = tokio::time::timeout(Duration::from_millis(300), rows.board_touched(vec![project.clone()], Revision::ZERO)).await;
    let deliverables_from_zero = tokio::time::timeout(Duration::from_millis(300), rows.deliverables_touched(Revision::ZERO)).await;
    let fast_queue_idle = h.hub.record.fast_read_queue_depth() == 0;
    let short = tokio::time::timeout(PROMPTLY, rows.since(SyncCollection::ALL.to_vec(), before)).await;
    held.release().await;

    assert!(from_zero.is_err(), "a catch-up from zero is a long read: it waits on the shared queue");
    assert!(touched_from_zero.is_err(), "so are the boards touched since zero");
    assert!(deliverables_from_zero.is_err(), "and the deliverables");
    assert!(fast_queue_idle, "neither queued on the short-read readers");
    match short.unwrap_or_else(|_| panic!("a short `since` waited behind the shared readers")).unwrap() {
        Since::Changes { changes, .. } => assert!(changes.iter().any(|change| change.rev() > before), "{changes:?}"),
        other => panic!("{other:?}"),
    }
    // Once the shared readers are free, the catch-up from zero is answered.
    match tokio::time::timeout(PROMPTLY, rows.since(SyncCollection::ALL.to_vec(), Revision::ZERO)).await.expect("answered once free").unwrap() {
        Since::Changes { rev, .. } => assert!(rev >= now),
        other => panic!("{other:?}"),
    }
    drop(h.member);
    h.hub.stop().await;
}

/// A member's `thread.create` at Home that names nothing to run on is
/// checked against what is set up (`setup_needs`) while every shared
/// reader is held: refused in words at once, never stalled.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_home_thread_create_never_waits_behind_the_shared_readers() {
    let h = started("fast-create").await;
    let held = Held::every_shared_reader(&h.hub.record).await;
    let began = Instant::now();
    let create = Envelope::new("home-create".to_owned(), h.actor(), Hubbed::command("thread.create", json!({ "title": "Plan the week" })));
    let done = tokio::time::timeout(PROMPTLY, h.hub.way.apply(create)).await;
    let took = began.elapsed();
    held.release().await;
    let done = done.unwrap_or_else(|_| panic!("a Home `thread.create` waited behind the shared readers"));
    eprintln!("thread.create took {took:?} with every shared reader held");
    // Nothing is set up here (no harness added, no account): refused in
    // words, as `hub.status` says.
    match done {
        Err(Rejected::NotSetUp { needs, .. }) => assert!(needs.iter().any(|need| need == "harness" || need == "account"), "{needs:?}"),
        other => panic!("{other:?}"),
    }
    drop(h.member);
    h.hub.stop().await;
}

/// A thread archived while every shared reader is held is ended at once:
/// the runner seats it again from its own row, by key, on the point
/// look-up readers (the batch moved nothing that reaches other threads),
/// so the gateway stops serving its token without waiting for a reader.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_threads_own_reseat_never_waits_behind_the_shared_readers() {
    let mut h = started("fast-reseat").await;
    h.member.harness("a-harness");
    let thread = h.member.created("thread.create", json!({ "title": "Setting up", "harness": "a-harness" }));
    let id = ThreadId::parse(&thread).unwrap();
    let token = h.hub.tokens.for_thread(&id, T0).unwrap();
    // Seated once the runner has taken its making.
    wait("its seat", Duration::from_secs(10), || matches!(h.hub.tokens.whose_now(&token), Whose::Thread(_)).then_some(()));
    // What else the runner was told (the harness added, the thread made)
    // is done before the readers are held: the hub settled (the runner has
    // dealt with all it heard of), and no read left waiting in either pool.
    h.hub.settle().await;
    wait("the record's read queues empty", Duration::from_secs(10), || {
        (h.hub.record.read_queue_depth() == 0 && h.hub.record.fast_read_queue_depth() == 0).then_some(())
    });

    let held = Held::every_shared_reader(&h.hub.record).await;
    let began = Instant::now();
    // Straight to the record's writer: only the runner's seat of the
    // thread's row ends its token.
    let archive = Envelope::new("archive-it".to_owned(), h.actor(), Hubbed::command("thread.archive", json!({ "thread": thread })));
    tokio::time::timeout(PROMPTLY, h.hub.record.apply(archive)).await.expect("the writer never waits for a reader").unwrap();
    let mut ended = false;
    while began.elapsed() < PROMPTLY {
        if matches!(h.hub.tokens.whose_now(&token), Whose::Ended(ref t) if *t == id) {
            ended = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let took = began.elapsed();
    held.release().await;
    assert!(ended, "the archived thread's seat waited behind the shared readers ({took:?})");
    eprintln!("the archived thread's token ended {took:?} after, with every shared reader held");
    drop(h.member);
    h.hub.stop().await;
}

/// Latency Wave A3: a turn's start end to end (`Runner::dispatch` to the
/// node's `StartTurn`), with every shared reader held.
mod dispatch {
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use super::{Held, Hubbed, PROMPTLY, T0};
    use crate::common::*;
    use pill_hub::clock::Clock;
    use pill_hub::{Config, Hub, ManualClock};
    use pill_proto::command::{ChannelAdd, ChannelReceived, PluginInstall};
    use pill_proto::transcript::EntryBody;
    use pill_proto::wire::{EntryFrame, HubFrame, NodeFrame, StartTurn, TurnOutcome, SYSTEM_MESSAGE_FEATURE};
    use pill_proto::{Actor, ChannelAddress, Command, Envelope, IdGen, NodeId, ThreadId};
    use serde_json::json;

    const MINUTE: i64 = 60_000;
    const HOUR: i64 = 3_600_000;
    const SENDBLUE: &str = "dev.pill.sendblue";
    const LINE: &str = "imessage";
    const OWNER_PHONE: &str = "+15550100";
    /// Long enough for a turn's start with nothing held, on the slowest
    /// runner.
    const UNHELD: Duration = Duration::from_secs(30);

    /// A hub in this process with a node on it, a harness, and the hub's
    /// default harness set (for the owner's assistant thread).
    struct Turned {
        hub: Hub,
        clock: Arc<ManualClock>,
        member: Client,
        owner: Actor,
        node: StandIn,
        node_id: NodeId,
        seq: HashMap<ThreadId, u64>,
        said: usize,
        _scratch: Scratch,
    }

    impl Turned {
        async fn start(name: &str) -> Turned {
            Turned::start_with(name, &[]).await
        }

        /// [`Turned::start`], its node saying it has `features` (none: as
        /// a node greets with no more).
        async fn start_with(name: &str, features: &[&str]) -> Turned {
            std::env::set_var("PILL_RELEASE_GITHUB", "off");
            let scratch = Scratch::new(name);
            let data = scratch.dir.join("hub");
            std::fs::create_dir_all(&data).unwrap();
            let clock = Arc::new(ManualClock::at(T0));
            let mut config = Config::at(&data);
            config.tick_ms = 50;
            config.progress_ms = 0;
            config.harness = Some("a-harness".into());
            let owner = pill_hub::record::init(&config.record_path(), "A workspace", "Its owner", clock.as_ref()).unwrap();
            let hub = Hub::start(config, clock.clone()).await.unwrap();
            let mut member = Client::connect(&hub.config.socket, json!({ "kind": "member", "member": owner.to_string(), "key": hub.keys.local_key() }));
            member.harness("a-harness");
            let node_id: NodeId = IdGen::new().id(1);
            let key = "the-key-this-node-was-given";
            member.done("node.pair", json!({ "id": node_id, "name": "the machine", "public_key": pill_hub::keys::digest(key) }));
            let address = format!("ws://{}", hub.node_address());
            let node = if features.is_empty() {
                StandIn::welcomed(&address, node_id.as_str(), key).await.0
            } else {
                match StandIn::hello_full(&address, node_id.as_str(), key, None, false, features).await {
                    Greeted::Welcomed(node, _) => node,
                    Greeted::Refused(why) => panic!("not welcomed: {why}"),
                }
            };
            Turned { hub, clock, member, owner: Actor::Member { member: owner }, node, node_id, seq: HashMap::new(), said: 0, _scratch: scratch }
        }

        fn next_seq(&mut self, thread: &ThreadId) -> u64 {
            let seq = self.seq.entry(thread.clone()).or_insert(0);
            *seq += 1;
            *seq
        }

        /// A piece as the node writes it, stamped on the hub's clock.
        async fn piece(&mut self, piece: EntryFrame) {
            let piece = EntryFrame { at: self.clock.now(), ..piece };
            self.node.send(&NodeFrame::Entry(piece)).await;
        }

        /// A member's message to `thread`, straight to the record's writer,
        /// which never waits for a reader.
        async fn send(&mut self, thread: &ThreadId, text: &str) {
            self.send_tagging(thread, text, json!([])).await;
        }

        /// [`Turned::send`], the message tagging `mentions`.
        async fn send_tagging(&mut self, thread: &ThreadId, text: &str, mentions: serde_json::Value) {
            self.clock.advance(MINUTE);
            self.said += 1;
            let send = Envelope::new(format!("send-{}", self.said), self.owner.clone(), Hubbed::command("thread.send", json!({ "thread": thread, "text": text, "mentions": mentions })));
            tokio::time::timeout(PROMPTLY, self.hub.record.apply(send)).await.expect("the writer never waits for a reader").unwrap();
        }

        /// The owner writes on his line, as its plugin host gives it to the
        /// record.
        async fn owner_texts(&mut self, id: &str, text: &str) {
            self.clock.advance(MINUTE);
            let mut came = ChannelReceived::text(LINE, ChannelAddress { kind: "phone".into(), address: OWNER_PHONE.into() }, text, self.clock.now());
            came.id = Some(id.into());
            self.said += 1;
            let line = Envelope::new(format!("line-{}", self.said), Actor::Hub, Command::HubChannelReceived(came));
            tokio::time::timeout(PROMPTLY, self.hub.record.apply(line)).await.expect("the writer never waits for a reader").unwrap();
        }

        /// The turn of `thread` its node is handed within `within`, its
        /// start taken. What else the hub asks of the node on the way (the
        /// thread made there, its settings, its tools) is answered as done.
        async fn turn_of(&mut self, thread: &ThreadId, within: Duration) -> StartTurn {
            let id = thread.clone();
            let wanted = move |frame: &HubFrame| match frame {
                HubFrame::StartTurn(turn) if turn.thread == id => Some(turn.clone()),
                _ => None,
            };
            let turn = tokio::time::timeout(within, self.node.until(&format!("the turn of {thread}"), wanted)).await.unwrap_or_else(|_| panic!("no turn of {thread} handed within {within:?}"));
            self.node.applied(&turn.id).await;
            turn
        }

        /// The turn taken started, and left running.
        async fn begin(&mut self, thread: &ThreadId) {
            let seq = self.next_seq(thread);
            self.piece(mark_piece(thread, seq, started())).await;
            self.node.until("the start, acknowledged", |frame| acked(frame, thread, seq)).await;
        }

        /// The turn taken run to its end: its words written, started, a
        /// line said, ended completed, and the thread at rest.
        async fn run(&mut self, thread: &ThreadId, turn: &StartTurn) {
            let seq = self.next_seq(thread);
            let words = EntryBody::Message { from: turn.message.from.clone(), text: turn.message.text.clone(), mentions: turn.message.mentions.clone(), files: Vec::new(), via: None, in_app: true, via_from: None, sender_name: None, attached: None };
            self.piece(EntryFrame { entry: Some(words), ..text_piece(thread, seq, seq, false, "") }).await;
            let seq = self.next_seq(thread);
            self.piece(mark_piece(thread, seq, started())).await;
            self.node.until("the start, acknowledged", |frame| acked(frame, thread, seq)).await;
            let seq = self.next_seq(thread);
            self.piece(text_piece(thread, seq, seq, false, "Looked into it")).await;
            let seq = self.next_seq(thread);
            self.piece(mark_piece(thread, seq, ended(TurnOutcome::Completed))).await;
            self.node.until("the end, acknowledged", |frame| acked(frame, thread, seq)).await;
            self.member.at_rest(thread.as_str(), 0, Duration::from_secs(10));
        }

        /// The hub settled, with no read waiting in either pool: what the
        /// runner was told before is done before the readers are held.
        async fn quiet(&self) {
            self.hub.settle().await;
            wait("the record's read queues empty", Duration::from_secs(10), || {
                (self.hub.record.read_queue_depth() == 0 && self.hub.record.fast_read_queue_depth() == 0).then_some(())
            });
        }

        async fn stop(self) {
            self.node.close().await;
            drop(self.member);
            self.hub.stop().await;
        }
    }

    /// The project pulse a turn was told, from its head on.
    fn pulse_of(turn: &StartTurn) -> Option<String> {
        let context = turn.message.context.as_deref()?;
        context.find("[Project pulse]").map(|at| context[at..].to_owned())
    }

    /// A project Discussion's turn goes the whole way to its node while
    /// every shared reader is held: the stale-work check of its first
    /// message's registration (a batch of work taken on alone, before the
    /// turn is even started), its context, its line's allowed threads, its
    /// tags, its tool list, its channel's note and the duplicate check all
    /// read on the short readers, and its project's pulse waited for a
    /// moment at most, then left out. Nothing is noted as handed: once the
    /// readers are free, its next turn is told the pulse whole.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_discussions_turn_starts_end_to_end_while_every_shared_reader_is_held() {
        let mut w = Turned::start("fast-dispatch-discussion").await;
        let (project, hive) = w.member.project_with("Spring launch", json!({ "harness": "a-harness" }));
        // A Discussion with a turn behind it, for the other's pulse to tell.
        let migration = thread_id(&w.member.created("thread.create", json!({ "title": "Migration talk", "project": project })));
        w.send(&migration, "Plan the Postgres migration for the EU tenants").await;
        let turn = w.turn_of(&migration, UNHELD).await;
        w.run(&migration, &turn).await;
        let talk = thread_id(&w.member.created("thread.create", json!({ "title": "Launch plan", "project": project })));
        w.quiet().await;

        let held = Held::every_shared_reader(&w.hub.record).await;
        let began = Instant::now();
        // Tagging its project's Hive role: its tags are read too
        // (`mentions::told`).
        w.send_tagging(&talk, "Where do we stand?", json!([{ "kind": "role", "role": hive }])).await;
        let turn = w.turn_of(&talk, PROMPTLY).await;
        let took = began.elapsed();
        held.release().await;
        eprintln!("the Discussion's turn was handed {took:?} after its message, with every shared reader held");
        assert_eq!(turn.message.text, "Where do we stand?");
        assert!(!turn.message.mentions.is_empty(), "its role tag, read and sent: {:?}", turn.message.mentions);
        assert!(pulse_of(&turn).is_none(), "its pulse, unread in time, is left out: {:?}", turn.message.context);

        // The readers free: its next turn is told the pulse it was not.
        w.run(&talk, &turn).await;
        w.send(&talk, "And the migration?").await;
        let next = w.turn_of(&talk, UNHELD).await;
        let pulse = pulse_of(&next).unwrap_or_else(|| panic!("the pulse is told once the readers are free: {:?}", next.message.context));
        assert!(pulse.contains("Migration talk"), "{pulse}");
        w.run(&talk, &next).await;
        w.stop().await;
    }

    /// The owner's assistant thread, bound to his line, with his contact
    /// (`You`) and others beside it: his message's turn goes the whole way
    /// to its node while every shared reader is held. His contact is found
    /// by its index, his message is his by his line's address (never by
    /// reading every contact), and the cross-project pulse is skipped in
    /// its cooldown or waited for a moment at most.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn the_owners_assistant_turn_starts_end_to_end_while_every_shared_reader_is_held() {
        let mut w = Turned::start("fast-dispatch-assistant").await;
        let plugin = PluginInstall {
            id: SENDBLUE.into(),
            name: "iMessage".into(),
            version: "1.0.0".into(),
            kind: "channel".into(),
            manifest_hash: "sha256:1".into(),
            source: pill_proto::PluginSource::BuiltIn,
            package: format!("/hub/plugins/{SENDBLUE}"),
            permissions: pill_proto::PluginPermissions::default(),
            offers: pill_proto::PluginOffers { audience: pill_proto::Audience::Groups, addresses: vec!["phone".into()], voices: false, ..Default::default() },
        };
        w.hub.record.apply(Envelope::new("plugin", Actor::Hub, Command::HubPluginBuiltIn(plugin))).await.unwrap();
        let line = ChannelAdd { name: LINE.into(), plugin: Some(SENDBLUE.into()), assistant: true, member_address: Some(ChannelAddress { kind: "phone".into(), address: OWNER_PHONE.into() }), ..ChannelAdd::default() };
        w.hub.record.apply(Envelope::new("line", w.owner.clone(), Command::ChannelAdd(line))).await.unwrap();
        for (n, name) in ["Dana", "Noor", "Sam"].iter().enumerate() {
            w.member.created("contact.add", json!({ "name": name, "addresses": [{ "channel": LINE, "address": format!("+1555020{n}"), "kind": "phone" }] }));
        }
        let mine = w.hub.record.read(|store| Ok(store.find::<pill_proto::Workspace>(pill_proto::WORKSPACE_KEY)?.and_then(|w| w.assistant_thread))).await.unwrap().expect("the owner's assistant thread");
        // His first message, with nothing held: his contact is made, and
        // his thread bound to his line.
        w.owner_texts("m-1", "Are we on for 6?").await;
        let turn = w.turn_of(&mine, UNHELD).await;
        w.run(&mine, &turn).await;
        let at = mine.clone();
        let (row, owner, contacts) = w
            .hub
            .record
            .read(move |store| Ok((store.find::<pill_proto::Thread>(at.as_str())?, store.owner_contact()?, store.all::<pill_proto::Contact>()?)))
            .await
            .unwrap();
        let row = row.expect("his thread");
        assert!(row.reply_on.as_ref().is_some_and(|on| on.channel == LINE), "the premise: he answers on his line: {:?}", row.reply_on);
        assert_eq!(owner.expect("his contact").tier(), pill_proto::Tier::Owner);
        assert!(contacts.len() >= 4, "the premise: his contact and others beside it: {}", contacts.len());
        w.quiet().await;

        let held = Held::every_shared_reader(&w.hub.record).await;
        let began = Instant::now();
        w.owner_texts("m-2", "And tomorrow at 7?").await;
        let turn = w.turn_of(&mine, PROMPTLY).await;
        let took = began.elapsed();
        held.release().await;
        eprintln!("the owner's assistant turn was handed {took:?} after his message, with every shared reader held");
        assert!(turn.message.text.contains("And tomorrow at 7?"), "{:?}", turn.message.text);
        w.run(&mine, &turn).await;
        w.stop().await;
    }

    /// Latency Wave A3 follow-up (`-r2` #39338): a thread's claim of an
    /// item reaches the running thread doing the same work, steered to
    /// stand down, while every shared reader is held. The claim is a batch
    /// of work taken on alone: its leader's narrow view
    /// (`prepare_stale_work`) and its matches' walls read on the short
    /// readers, and so are the matches read again as they are now
    /// (`Runner::read_targets`), on the runner's own loop before the steer
    /// is sent: one of these on the shared queue would hold the stand-down
    /// behind the held readers. The leader is never told to stand down.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_claims_duplicate_is_told_to_stand_down_while_every_shared_reader_is_held() {
        const REQUEST: &str = "Fix the checkout coupon rounding bug in the cart totals";
        const ITEM: &str = "Fix the checkout coupon rounding bug";
        const DUPLICATE: &str = "[System message — Duplicate work detected]";
        // A hub's own steer goes only to a node that keeps it.
        let mut w = Turned::start_with("fast-duplicate-stand-down", &["durable_steer", SYSTEM_MESSAGE_FEATURE]).await;
        let places = w.member.get("rows", json!({ "kind": "place" }));
        // Its place runs both at once.
        if let Some(place) = places.as_array().unwrap().iter().map(|place| &place["row"]).find(|place| place["node"].as_str() == Some(w.node_id.as_str())) {
            let place = place["id"].as_str().unwrap().to_owned();
            w.member.done("place.update", json!({ "place": place, "at_once": 8 }));
        }
        let (project, _) = w.member.project_with("Shop", json!({ "harness": "a-harness" }));
        // Two threads asked the same work at one instant, both running
        // before either turn starts: asked later, behind a running turn, the
        // twin would be told on its first turn that the work is underway
        // (`[Active duplicate work]`), and so never again by the claim.
        let leader = thread_id(&w.member.created("thread.create", json!({ "title": "Drive 1", "project": project, "harness": "a-harness" })));
        let twin = thread_id(&w.member.created("thread.create", json!({ "title": "Drive 2", "project": project, "harness": "a-harness" })));
        w.clock.advance(MINUTE);
        for (n, thread) in [&leader, &twin].into_iter().enumerate() {
            let send = Envelope::new(format!("ask-{n}"), w.owner.clone(), Hubbed::command("thread.send", json!({ "thread": thread, "text": REQUEST })));
            tokio::time::timeout(PROMPTLY, w.hub.record.apply(send)).await.expect("the writer never waits for a reader").unwrap();
        }
        // Both turns handed before either is started (the node passes over
        // every frame it does not wait for).
        let mut turns: HashMap<ThreadId, StartTurn> = HashMap::new();
        while turns.len() < 2 {
            let (one, other) = (leader.clone(), twin.clone());
            let wanted = |frame: &HubFrame| match frame {
                HubFrame::StartTurn(turn) if (turn.thread == one || turn.thread == other) && !turns.contains_key(&turn.thread) => Some(turn.clone()),
                _ => None,
            };
            let turn = tokio::time::timeout(UNHELD, w.node.until("the drives' turns", wanted)).await.expect("both drives' turns handed");
            turns.insert(turn.thread.clone(), turn);
        }
        for thread in [&leader, &twin] {
            let turn = &turns[thread];
            assert!(!turn.message.context.as_deref().unwrap_or_default().contains("[Active duplicate work]"), "the premise: {thread} is told by the claim alone: {:?}", turn.message.context);
            w.node.applied(&turn.id).await;
        }
        for thread in [&leader, &twin] {
            w.begin(thread).await;
        }
        let answer = w.member.done("item.file", json!({ "project": project, "title": ITEM, "auto_dispatch": false, "paths": ["/srv/shop/cart/totals.rs"] }));
        let item = answer["output"]["item"].as_str().unwrap_or_else(|| panic!("no item: {answer}")).to_owned();
        w.quiet().await;

        let held = Held::every_shared_reader(&w.hub.record).await;
        let began = Instant::now();
        // The leader claims it, as itself, straight to the record's writer.
        let claim = Envelope::new("claim".to_owned(), Actor::Thread { thread: leader.clone() }, Hubbed::command("item.claim", json!({ "item": item, "lease": HOUR })));
        tokio::time::timeout(PROMPTLY, w.hub.record.apply(claim)).await.expect("the writer never waits for a reader").unwrap();
        // Every frame the node is sent while the readers are held, said
        // should the stand-down not come.
        let mut seen: Vec<String> = Vec::new();
        let stand_down = |frame: &HubFrame, leader: &ThreadId, twin: &ThreadId| match frame {
            HubFrame::Steer(steer) if steer.message.text.contains(DUPLICATE) => {
                assert_ne!(&steer.thread, leader, "the leader was told to stand down: {}", steer.message.text);
                (&steer.thread == twin).then(|| steer.clone())
            }
            _ => None,
        };
        let held_read = tokio::time::timeout(
            PROMPTLY,
            w.node.until("the twin's stand-down", |frame| {
                let mut said = format!("{frame:?}");
                said.truncate(240);
                seen.push(said);
                stand_down(frame, &leader, &twin)
            }),
        )
        .await;
        let took = began.elapsed();
        let steer = match held_read {
            Ok(steer) => steer,
            Err(_) => {
                held.release().await;
                let after = tokio::time::timeout(Duration::from_secs(20), w.node.until("the twin's stand-down, the readers free", |frame| stand_down(frame, &leader, &twin))).await;
                panic!(
                    "the duplicate's stand-down did not come within {PROMPTLY:?} with every shared reader held; once they were free it {} (leader {leader}, twin {twin}); frames while held: {seen:#?}",
                    if after.is_ok() { format!("came {:?} after the claim: it waited behind the shared readers", began.elapsed()) } else { "never came".to_owned() },
                );
            }
        };
        held.release().await;
        eprintln!("the duplicate was told to stand down {took:?} after the claim, with every shared reader held");
        assert!(steer.message.text.contains("'Drive 1' is already actively working on this") && steer.message.text.contains("Stand down"), "{}", steer.message.text);
        w.stop().await;
    }
}
