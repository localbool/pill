//! A command whose answer the hub holds a while (`channel.pair_finish`,
//! up to about 20 s for a pairing claim) never holds up the commands the
//! same device sends after it: they are answered at once, in their order.

mod common;

use std::sync::Arc;
use std::time::{Duration, Instant};

use common::*;
use pill_proto::client::{FeedFrame, Hello};
use pill_proto::command::*;
use pill_proto::*;
use pill_sync::{Commands, Feed, Fut, Needs};
use tokio::net::TcpListener;
use tokio::sync::watch;

/// The record's commands, but `channel.pair_finish` held, as the hub holds
/// it for a claim, until the test lets it go; then not paired yet.
#[derive(Clone)]
struct Holding {
    record: Record,
    go: watch::Receiver<bool>,
    held: Arc<std::sync::atomic::AtomicU64>,
}

impl Commands for Holding {
    fn apply(&self, envelope: Envelope) -> Fut<'_, Result<Applied, Rejected>> {
        Box::pin(async move {
            let Command::ChannelPairFinish(on) = &envelope.command else {
                return self.record.apply_envelope(&envelope);
            };
            self.held.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let mut go = self.go.clone();
            let _ = tokio::time::timeout(Duration::from_secs(25), go.wait_for(|go| *go)).await;
            let output = Output::ChannelPaired(Box::new(pill_proto::ChannelPaired { channel: on.channel.clone(), paired: false, member_address: None, own_address: None, label: None, state: "waiting".into(), reason: None, chat_url: None }));
            Ok(Applied { revision: self.record.rev(), events: Vec::new(), output, replayed: false })
        })
    }
}

async fn serve(record: Record, commands: Holding) -> std::net::SocketAddr {
    let tokens = Tokens::default();
    tokens.pair("owner", &record.owner);
    let needs = Needs { rows: Arc::new(record.clone()), pieces: Arc::new(Store::default()), devices: Arc::new(tokens), commands: Arc::new(commands) };
    let feed = Feed::start(quick(), needs).await.expect("the feed starts");
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let addr = listener.local_addr().expect("an address");
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let _ = stream.set_nodelay(true);
            let feed: Feed = feed.clone();
            tokio::spawn(async move { feed.serve(stream).await });
        }
    });
    addr
}

fn answer_to<'a>(client: &'a Client, id: &str) -> Option<&'a FeedFrame> {
    client.answers.iter().find(|frame| match frame {
        FeedFrame::Done(done) => done.id == id,
        FeedFrame::Refused(refused) => refused.id == id,
        _ => false,
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_pairing_finish_never_holds_up_the_commands_sent_after_it() {
    let record = Record::in_memory();
    let project = record.project("A launch");
    let (let_go, go) = watch::channel(false);
    let held = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let addr = serve(record.clone(), Holding { record: record.clone(), go, held: held.clone() }).await;
    let mut client = Client::dial(addr, Hello { token: "owner".into(), ..Hello::default() }).await;
    client.catch_up().await;

    // The pairing wait goes first and is held; Save, Enable, Remove (here
    // two thread commands) come right behind it on the same line.
    let finish = Command::ChannelPairFinish(OnChannel { channel: "Bot".into() });
    client.command("finish-1", &finish).await;
    let asked = Instant::now();
    client.command("make-1", &Command::ThreadCreate(new_thread(Some(&project), "Made while pairing waits"))).await;
    client.command("make-2", &Command::ThreadCreate(new_thread(Some(&project), "Made after it"))).await;
    assert!(
        client.until(Duration::from_secs(5), |c| answer_to(c, "make-1").is_some() && answer_to(c, "make-2").is_some()).await,
        "the commands behind a held pair_finish were not answered: {:?}",
        client.answers
    );
    assert!(asked.elapsed() < Duration::from_secs(3), "answered only after {:?}", asked.elapsed());
    assert!(matches!(answer_to(&client, "make-1"), Some(FeedFrame::Done(_))), "{:?}", client.answers);
    assert!(matches!(answer_to(&client, "make-2"), Some(FeedFrame::Done(_))), "{:?}", client.answers);
    assert_eq!(held.load(std::sync::atomic::Ordering::SeqCst), 1, "the pairing finish is being held");
    assert!(answer_to(&client, "finish-1").is_none(), "the pairing finish is still held: {:?}", client.answers);
    // Still in the order they were sent, behind each other.
    let at = |id: &str| client.answers.iter().position(|frame| matches!(frame, FeedFrame::Done(done) if done.id == id)).unwrap();
    assert!(at("make-1") < at("make-2"), "{:?}", client.answers);

    // A second ask while the first is held waits behind it on its own
    // lane, never on the others: a command after it is answered at once.
    client.command("finish-2", &finish).await;
    client.command("make-3", &Command::ThreadCreate(new_thread(Some(&project), "Made with two waiting"))).await;
    assert!(client.until(Duration::from_secs(5), |c| answer_to(c, "make-3").is_some()).await, "{:?}", client.answers);
    assert!(answer_to(&client, "finish-1").is_none() && answer_to(&client, "finish-2").is_none(), "{:?}", client.answers);

    // Let go: both are answered, the first first.
    let_go.send_replace(true);
    assert!(
        client.until(Duration::from_secs(5), |c| answer_to(c, "finish-1").is_some() && answer_to(c, "finish-2").is_some()).await,
        "{:?}",
        client.answers
    );
    let finished = |id: &str| client.answers.iter().position(|frame| matches!(frame, FeedFrame::Done(done) if done.id == id && matches!(&done.output, Output::ChannelPaired(paired) if !paired.paired)));
    assert!(finished("finish-1").unwrap() < finished("finish-2").unwrap(), "{:?}", client.answers);
    assert_eq!(held.load(std::sync::atomic::Ordering::SeqCst), 2);

    // Asked again under its id (a reconnect): the first answer, not held.
    client.command("finish-1", &finish).await;
    assert!(
        client.until(Duration::from_secs(5), |c| c.answers.iter().filter(|frame| matches!(frame, FeedFrame::Done(done) if done.id == "finish-1")).count() == 2).await,
        "{:?}",
        client.answers
    );
    assert_eq!(held.load(std::sync::atomic::Ordering::SeqCst), 2, "a repeat was applied again");
}

/// The record's commands, and the hub's own integration setup steps:
/// `integration.install` held until the test lets it go (an install takes
/// minutes), every other one answered at once.
#[derive(Clone)]
struct Installing {
    record: Record,
    go: watch::Receiver<bool>,
}

impl Commands for Installing {
    fn apply(&self, envelope: Envelope) -> Fut<'_, Result<Applied, Rejected>> {
        Box::pin(async move { self.record.apply_envelope(&envelope) })
    }

    fn send_unrecorded(&self, _member: MemberId, _id: String, name: String, _args: serde_json::Value, _expect: Vec<Expect>) -> Fut<'_, Option<Result<Applied, Rejected>>> {
        Box::pin(async move {
            if !pill_proto::integrations_exec::UNRECORDED_INTEGRATION_COMMANDS.contains(&name.as_str()) {
                return None;
            }
            if name == "integration.install" {
                let mut go = self.go.clone();
                let _ = tokio::time::timeout(Duration::from_secs(25), go.wait_for(|go| *go)).await;
            }
            Some(Ok(Applied { revision: self.record.rev(), events: Vec::new(), output: Output::Done, replayed: false }))
        })
    }
}

/// Wave B-API Review 1 P2-3: an install the hub holds for minutes never
/// holds up the device's other setup steps (a secret saved, a profile
/// tested, a pairing step, a plugin's file checked and added), nor its
/// record commands.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_long_install_never_holds_up_the_devices_other_setup_steps() {
    let record = Record::in_memory();
    let project = record.project("A launch");
    let (let_go, go) = watch::channel(false);
    let tokens = Tokens::default();
    tokens.pair("owner", &record.owner);
    let needs = Needs { rows: Arc::new(record.clone()), pieces: Arc::new(Store::default()), devices: Arc::new(tokens), commands: Arc::new(Installing { record: record.clone(), go }) };
    let feed = Feed::start(quick(), needs).await.expect("the feed starts");
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let addr = listener.local_addr().expect("an address");
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let feed: Feed = feed.clone();
            tokio::spawn(async move { feed.serve(stream).await });
        }
    });
    let mut client = Client::dial(addr, Hello { token: "owner".into(), ..Hello::default() }).await;
    client.catch_up().await;
    let step = |name: &str| pill_proto::client::ClientFrame::Cmd(pill_proto::client::CommandFrame { id: name.replace('.', "-"), name: name.into(), args: serde_json::json!({ "integration_id": "aws" }), expect: Vec::new(), raw: None });

    client.send(step("integration.install")).await;
    let asked = Instant::now();
    for name in ["integration.profile_secret_set", "integration.profile_test", "integration.extension_pair", "integration.plugin_check", "integration.plugin_add"] {
        client.send(step(name)).await;
    }
    client.command("make-1", &Command::ThreadCreate(new_thread(Some(&project), "Made while installing"))).await;
    let others = ["integration-profile_secret_set", "integration-profile_test", "integration-extension_pair", "integration-plugin_check", "integration-plugin_add", "make-1"];
    assert!(client.until(Duration::from_secs(5), |c| others.iter().all(|id| answer_to(c, id).is_some())).await, "held up behind the install: {:?}", client.answers);
    assert!(asked.elapsed() < Duration::from_secs(3), "answered only after {:?}", asked.elapsed());
    assert!(answer_to(&client, "integration-install").is_none(), "the install is still held: {:?}", client.answers);
    let_go.send_replace(true);
    assert!(client.until(Duration::from_secs(5), |c| answer_to(c, "integration-install").is_some()).await, "{:?}", client.answers);
    assert!(matches!(answer_to(&client, "integration-install"), Some(FeedFrame::Done(_))), "{:?}", client.answers);
}

/// The record's commands, and an extension's pairing steps: a `start`
/// held until the test lets it go, each step's entering and leaving kept
/// in order.
#[derive(Clone)]
struct Pairing {
    record: Record,
    go: watch::Receiver<bool>,
    steps: Arc<std::sync::Mutex<Vec<String>>>,
}

impl Commands for Pairing {
    fn apply(&self, envelope: Envelope) -> Fut<'_, Result<Applied, Rejected>> {
        Box::pin(async move { self.record.apply_envelope(&envelope) })
    }

    fn send_unrecorded(&self, _member: MemberId, _id: String, name: String, args: serde_json::Value, _expect: Vec<Expect>) -> Fut<'_, Option<Result<Applied, Rejected>>> {
        Box::pin(async move {
            if name != pill_proto::integrations_exec::EXTENSION_PAIR_COMMAND {
                return None;
            }
            let step = args["step"].as_str().unwrap_or_default().to_owned();
            self.steps.lock().unwrap().push(format!("{step}-in"));
            if step == "start" {
                let mut go = self.go.clone();
                let _ = tokio::time::timeout(Duration::from_secs(25), go.wait_for(|go| *go)).await;
            }
            self.steps.lock().unwrap().push(format!("{step}-out"));
            Some(Ok(Applied { revision: self.record.rev(), events: Vec::new(), output: Output::Done, replayed: false }))
        })
    }
}

/// Track 1b R5: an extension's pairing steps from one screen run one after
/// another, in the order sent: a `cancel` never enters while the `start`
/// before it is still at work, and is answered after it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_screens_pairing_steps_run_one_after_another_in_the_order_sent() {
    let record = Record::in_memory();
    let (let_go, go) = watch::channel(false);
    let steps = Arc::new(std::sync::Mutex::new(Vec::new()));
    let tokens = Tokens::default();
    tokens.pair("owner", &record.owner);
    let needs = Needs { rows: Arc::new(record.clone()), pieces: Arc::new(Store::default()), devices: Arc::new(tokens), commands: Arc::new(Pairing { record: record.clone(), go, steps: steps.clone() }) };
    let feed = Feed::start(quick(), needs).await.expect("the feed starts");
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let addr = listener.local_addr().expect("an address");
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let feed: Feed = feed.clone();
            tokio::spawn(async move { feed.serve(stream).await });
        }
    });
    let mut client = Client::dial(addr, Hello { token: "owner".into(), ..Hello::default() }).await;
    client.catch_up().await;
    let pair = |id: &str, step: &str| pill_proto::client::ClientFrame::Cmd(pill_proto::client::CommandFrame { id: id.into(), name: pill_proto::integrations_exec::EXTENSION_PAIR_COMMAND.into(), args: serde_json::json!({ "integration": "your-browser", "step": step }), expect: Vec::new(), raw: None });

    client.send(pair("pair-start", "start")).await;
    client.send(pair("pair-cancel", "cancel")).await;
    // The start is at work; the cancel waits behind it.
    let started = Instant::now();
    while steps.lock().unwrap().is_empty() && started.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(*steps.lock().unwrap(), vec!["start-in".to_owned()], "the cancel never enters while the start is at work");
    assert!(answer_to(&client, "pair-start").is_none() && answer_to(&client, "pair-cancel").is_none(), "{:?}", client.answers);

    let_go.send_replace(true);
    assert!(client.until(Duration::from_secs(5), |c| answer_to(c, "pair-start").is_some() && answer_to(c, "pair-cancel").is_some()).await, "{:?}", client.answers);
    assert_eq!(*steps.lock().unwrap(), ["start-in", "start-out", "cancel-in", "cancel-out"].map(str::to_owned).to_vec());
    let at = |id: &str| client.answers.iter().position(|frame| matches!(frame, FeedFrame::Done(done) if done.id == id)).unwrap();
    assert!(at("pair-start") < at("pair-cancel"), "answered in the order sent: {:?}", client.answers);
}
