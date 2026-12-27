//! The node with real harnesses, through one address for model requests.
//!
//! These tests make model requests, so they are not run unless asked for:
//!
//! ```text
//! PILL_REAL=/path/to/scenario.json cargo test --test real -- --ignored --nocapture --test-threads=1
//! ```
//!
//! Nothing here names a harness, a model or an address. The scenario
//! file does: the settings for each harness as the hub would send them, which
//! harness runs the plain turn, which starts a helper on which, what each
//! is told so that it runs a command that takes a while, and what makes
//! each call a tool of the hub's, ask leave or ask a question. The token for
//! model requests is read from the variable the scenario names and goes to
//! the node only in the frame that starts a turn and in the hub's leave for
//! a helper.
//!
//! ```json
//! {
//!   "address": "http://127.0.0.1:1234",
//!   "token_variable": "NAME_OF_A_VARIABLE",
//!   "harnesses": [ { "harness": "...", "env": {}, "files": [], "models": { "default": "..." } } ],
//!   "turns": [ { "harness": "...", "text": "...", "expect": "..." } ],
//!   "helpers": [ { "parent": "...", "text": "...", "task": "...", "expect": "...", "settle_secs": 25 } ],
//!   "refused": [ { "parent": "...", "text": "...", "title": "...", "reason": "..." } ],
//!   "long": [ { "harness": "...", "text": "...", "steer": "...", "expect": "...", "then": "...", "quiet_after_ms": 6000 } ],
//!   "crashes": [ { "harness": "...", "text": "...", "expect": "..." } ],
//!   "calls": [ { "harness": "...", "text": "...", "tool": "...", "what_for": "...", "word": "...", "returns": "...", "expect": "...", "ask_before": "everything" } ],
//!   "denied": [ { "harness": "...", "text": "... {path} ...", "expect": "..." } ],
//!   "questions": [ { "harness": "...", "text": "...", "options": ["..."], "pick": "...", "expect": "..." } ],
//!   "out": "/path/for/results"
//! }
//! ```

mod common;

use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use common::*;
use pill_proto::transcript::{EntryBody, MessageFrom};
use pill_proto::wire::{
    AskAnswer, AskBefore, AskDetail, AskKind, AskState, EntryFrame, HubFrame, LiveState, HarnessOrder, HarnessSettings, Settings, Steer,
    TurnMark, TurnOutcome,
};
use pill_proto::{AskId, ThreadId};
use serde::Deserialize;

#[derive(Deserialize)]
struct Scenario {
    address: String,
    token_variable: String,
    harnesses: Vec<HarnessSettings>,
    #[serde(default)]
    turns: Vec<Turn>,
    #[serde(default)]
    helpers: Vec<Helper>,
    #[serde(default)]
    refused: Vec<Refused>,
    #[serde(default)]
    long: Vec<Long>,
    #[serde(default)]
    crashes: Vec<Crash>,
    #[serde(default)]
    calls: Vec<Calls>,
    #[serde(default)]
    denied: Vec<Denied>,
    #[serde(default)]
    questions: Vec<Question>,
    out: PathBuf,
    #[serde(default)]
    idle_ms: Option<u64>,
}

#[derive(Deserialize)]
struct Turn {
    harness: String,
    text: String,
    /// What the reply must hold.
    expect: String,
}

#[derive(Deserialize)]
struct Helper {
    /// The harness of the thread that starts the helper.
    parent: String,
    /// What the parent is told, which makes it start the helper.
    text: String,
    /// The task the parent gives the helper, as the helper's list must show it.
    task: String,
    /// What the helper answers, which the parent's reply must hold.
    expect: String,
    /// How long to watch both threads after the parent's turn ends, for a
    /// turn that an answer delivered twice would start.
    #[serde(default)]
    settle_secs: Option<u64>,
}

/// A helper the hub does not allow.
#[derive(Clone, Deserialize)]
struct Refused {
    /// The harness of the thread that asks for the helper.
    parent: String,
    /// What the parent is told, which makes it ask for the helper.
    text: String,
    /// The helper's title, as the parent is told to give it.
    title: String,
    /// What the hub says when it refuses.
    reason: String,
}

/// A thread whose harness asks before it acts, and runs commands that take
/// a while.
#[derive(Clone, Deserialize)]
struct Long {
    harness: String,
    /// Makes the harness run a command that takes a while and prints nothing.
    text: String,
    /// Sent while that command runs.
    steer: String,
    /// What the reply holds once the steer has been taken.
    expect: String,
    /// A second turn with a longer command, which is stopped in the middle.
    then: String,
    /// After how long with nothing new the first turn counts as quiet.
    quiet_after_ms: u64,
}

/// A turn that is running a command when the node is killed.
#[derive(Clone, Deserialize)]
struct Crash {
    harness: String,
    /// Makes the harness run a command that takes a while.
    text: String,
    /// What the reply holds when the turn is run to its end, after the hub
    /// has asked for it again.
    expect: String,
}

/// A turn that calls one of the hub's tools.
#[derive(Clone, Deserialize)]
struct Calls {
    harness: String,
    /// Makes the harness call the tool once and reply with what it returned.
    text: String,
    /// The tool the hub gives the thread, and what the hub says it is for.
    tool: String,
    what_for: String,
    /// What the call must carry as its one word.
    word: String,
    /// What the hub returns: something the harness cannot have guessed.
    returns: String,
    /// What the reply must hold.
    expect: String,
    /// What the thread's harness asks before doing. Left out, it asks
    /// before nothing. Whatever it is, the harness must not ask a person
    /// before it calls the tool: the hub decides each call itself.
    #[serde(default)]
    ask_before: Option<AskBefore>,
    /// The hub's words for a call of the tool, as the thread's list shows it.
    #[serde(default)]
    label: Option<String>,
    /// The tool only reads.
    #[serde(default)]
    reads: bool,
}

/// A thread whose harness must ask before it acts, and is told no.
#[derive(Clone, Deserialize)]
struct Denied {
    harness: String,
    /// Makes the harness ask leave for a command that would make the file
    /// `{path}`.
    text: String,
    /// What the reply holds when the harness has taken the no.
    expect: String,
}

/// A question the harness asks of its own accord, with options.
#[derive(Clone, Deserialize)]
struct Question {
    harness: String,
    /// Makes the harness ask one question with these options.
    text: String,
    options: Vec<String>,
    /// The option the hub answers with.
    pick: String,
    /// What the reply holds once it has the answer.
    expect: String,
}

const LONG: Duration = Duration::from_secs(240);

struct Real {
    name: String,
    /// The asks this test has answered.
    said: std::sync::Mutex<Vec<AskId>>,
    scenario: Scenario,
    token: String,
    scratch: Scratch,
    hub: Hub,
    node: NodeProcess,
}

/// Start a hub and a node, send the settings, and install what is missing.
async fn start(name: &str) -> Option<Real> {
    let Some(path) = std::env::var_os("PILL_REAL") else {
        eprintln!("PILL_REAL is not set: nothing to run");
        return None;
    };
    let text = std::fs::read_to_string(&path).expect("the scenario file");
    let scenario: Scenario = serde_json::from_str(&text).expect("the scenario, as JSON");
    let token = std::env::var(&scenario.token_variable).unwrap_or_default();
    assert!(!token.is_empty(), "the variable {} holds no token", scenario.token_variable);
    std::fs::create_dir_all(&scenario.out).expect("the folder for results");

    let scratch = Scratch::new(name);
    let hub = Hub::start().await;
    // A helper the hub allows is given a token that the one address takes.
    hub.grant_with(&token);
    let node = NodeProcess::start_at_home(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, Duration::from_secs(60)).await;

    let settings = Settings {
        id: "settings".into(),
        address: Some(scenario.address.clone()),
        harnesses: scenario.harnesses.clone(),
        idle_ms: scenario.idle_ms,
        quiet_after_ms: Some(120_000),
        helper_wait_ms: None,
        tool_wait_ms: None,
        skills: Vec::new(),
        mcp_servers: Vec::new(),
        model_formats: Default::default(),
        retention: Default::default(),
        spotlight: Default::default(),
        spotlight_project_folders: Vec::new(),
        vm: None,
        computer_use: None,
        remote_commands: false,
    };
    let applied = hub.order("settings", &HubFrame::Settings(settings)).await;
    assert!(applied.ok, "the settings were refused: {:?}", applied.error);

    // A harness the node does not carry yet is installed through the node.
    let carried = hub.seen(|seen| seen.hellos[0].carries.harnesses.clone());
    for harness in &scenario.harnesses {
        let have = carried.iter().find(|state| state.name == harness.harness);
        if have.is_some_and(|state| state.installed) {
            eprintln!("harness {}: carried, version {:?}", harness.harness, have.and_then(|state| state.version.clone()));
            continue;
        }
        let id = format!("install-{}", harness.harness);
        let order = HarnessOrder { id: id.clone(), harness: harness.harness.clone(), version: None, source: None };
        let began = Instant::now();
        assert!(hub.send(&HubFrame::Harness(order)));
        let applied = hub.wait(&format!("{} installed", harness.harness), Duration::from_secs(600), |seen| seen.applied.get(&id).cloned()).await;
        assert!(applied.ok, "{} was not installed: {:?}", harness.harness, applied.error);
        let now = hub.seen(|seen| seen.carries.last().cloned()).unwrap_or_default();
        let state = now.harnesses.iter().find(|state| state.name == harness.harness);
        eprintln!("harness {}: installed through the node in {:?}, version {:?}", harness.harness, began.elapsed(), state.and_then(|s| s.version.clone()));
    }
    let real = Real { name: name.to_owned(), said: std::sync::Mutex::new(Vec::new()), scenario, token, scratch, hub, node };
    real.mark("the node is up, settings sent");
    Some(real)
}

impl Real {
    /// Start a turn. The frame is never logged: it holds the token.
    async fn turn(&self, thread: &ThreadId, text: &str) -> Instant {
        self.turn_quiet_after(thread, text, None).await
    }

    /// Note when a part of the run began, for whoever reads its records
    /// beside what else was recorded on the machine at the time.
    fn mark(&self, label: &str) {
        let at = now_ms() as f64 / 1000.0;
        let path = self.scenario.out.join(format!("{}.phases.txt", self.name));
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{at:.3} {label}");
        }
    }

    /// Answer what a thread's harness asked with one of its options. A
    /// harness that offers other words for yes and no than these is given
    /// its own: the first of its options for a yes, the last for a no.
    async fn say(&self, thread: &ThreadId, ask: &AskId, asked: &AskDetail, label: &str) {
        // As the hub answers: a question with options by the id of one
        // (`#1` is the first), words only where it offers none. Yes is the
        // first option; No the last.
        let own = |question: &pill_proto::wire::AskQuestion| -> String {
            if question.options.is_empty() {
                return label.to_owned();
            }
            let place = match question.options.iter().position(|option| option == label) {
                Some(place) => place,
                None if label == "No" => question.options.len() - 1,
                None => 0,
            };
            let id = format!("#{}", place + 1);
            eprintln!("asked with the options {:?}: answered {id} ({:?}) for {label:?}", question.options, question.options[place]);
            id
        };
        let answers = asked.questions.iter().map(|question| AskAnswer { question: question.id.clone(), labels: vec![own(question)] }).collect();
        self.said.lock().unwrap().push(ask.clone());
        let applied = self.hub.answer(thread, ask, answers).await;
        assert!(applied.ok, "the answer was not taken: {:?}", applied.error);
    }

    /// Wait for something of a thread, saying yes meanwhile to whatever its
    /// harness asks.
    async fn wait_saying_yes<T>(&self, thread: &ThreadId, what: &str, limit: Duration, read: impl FnMut(&Seen) -> Option<T>) -> T {
        self.wait_saying("Yes", thread, what, limit, read).await
    }

    /// Wait for something of a thread, giving the same answer meanwhile to
    /// whatever its harness asks.
    async fn wait_saying<T>(&self, label: &str, thread: &ThreadId, what: &str, limit: Duration, mut read: impl FnMut(&Seen) -> Option<T>) -> T {
        let deadline = Instant::now() + limit;
        loop {
            if let Some(found) = self.hub.seen(|seen| read(seen)) {
                return found;
            }
            let said = self.said.lock().unwrap().clone();
            let open: Vec<(AskId, AskDetail)> =
                self.hub.seen(|seen| seen.asks(thread).into_iter().filter(|(ask, detail)| detail.state == AskState::Open && !said.contains(ask)).collect());
            for (ask, asked) in open {
                eprintln!("asked meanwhile, and told {label}: {:?}", asked.questions.iter().map(|q| q.text.as_str()).collect::<Vec<_>>());
                self.say(thread, &ask, &asked, label).await;
            }
            assert!(Instant::now() < deadline, "waited {limit:?} for {what}: {}", self.hub.summary());
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    /// Wait until a thread's last piece ends a turn and nothing more has
    /// come for `settle`, saying yes meanwhile to whatever its harness asks.
    async fn at_rest(&self, thread: &ThreadId, settle: Duration, limit: Duration) {
        self.at_rest_saying("Yes", thread, settle, limit).await;
    }

    /// The same, with another answer to whatever its harness asks.
    async fn at_rest_saying(&self, label: &str, thread: &ThreadId, settle: Duration, limit: Duration) {
        let mut still: Option<(usize, Instant)> = None;
        self.wait_saying(label, thread, "the thread at rest", limit, |seen| {
            let list = seen.list(thread);
            let ended = matches!(list.last().and_then(|piece| piece.turn.as_ref()), Some(TurnMark::Ended { .. }));
            if !ended || seen.state(thread) == Some(LiveState::Running) {
                still = None;
                return None;
            }
            match still {
                Some((length, since)) if length == list.len() => (since.elapsed() >= settle).then_some(()),
                _ => {
                    still = Some((list.len(), Instant::now()));
                    None
                }
            }
        })
        .await;
    }

    /// The live processes started under the node, each with its command.
    fn running(&self) -> Vec<(u32, String)> {
        marked(&self.node.mark()).into_iter().map(|pid| (pid, command_of(pid))).collect()
    }

    /// Start a turn with a quiet limit of its own. The frame is never
    /// logged: it holds the token.
    async fn turn_quiet_after(&self, thread: &ThreadId, text: &str, quiet_after_ms: Option<u64>) -> Instant {
        self.turn_for(thread, text, quiet_after_ms, None).await.0
    }

    /// Start a turn; gives when, and the id of its message. With `message`,
    /// the turn is for that message: asked again by a frame of its own, as
    /// a hub does for a turn that was cut.
    async fn turn_for(&self, thread: &ThreadId, text: &str, quiet_after_ms: Option<u64>, message: Option<&str>) -> (Instant, String) {
        let (id, frame) = self.hub.turn_frame(thread, text, quiet_after_ms);
        let HubFrame::StartTurn(mut order) = frame else { unreachable!() };
        order.token = self.token.clone();
        if let Some(message) = message {
            order.message.id = message.to_owned();
        }
        let message = order.message.id.clone();
        let sent = Instant::now();
        let applied = self.hub.order(&id, &HubFrame::StartTurn(order)).await;
        assert!(applied.ok, "the turn was not started: {:?}", applied.error);
        (sent, message)
    }

    /// Everything the hub was sent since `from`, one line each, with the
    /// milliseconds since `from`. Checked for the token before it is kept.
    fn timeline(&self, from: Instant, name: &str) -> String {
        let lines: Vec<String> = self.hub.seen(|seen| {
            seen.log
                .iter()
                .filter(|(at, _)| *at >= from)
                .map(|(at, line)| format!("{:>7} ms  {line}", at.duration_since(from).as_millis()))
                .collect()
        });
        let text = lines.join("\n");
        assert!(!text.contains(&self.token), "the timeline holds the token: not kept");
        std::fs::write(self.scenario.out.join(format!("{name}.txt")), &text).expect("the timeline, kept");
        text
    }

    fn finish(mut self) {
        let (memory, files) = footprint(self.node.pid());
        eprintln!("the node at the end: {memory} kB resident, {files} open files");
        self.node.stop();
        let log = self.node.log();
        if !log.contains(&self.token) {
            let name = self.scratch.dir.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
            let _ = std::fs::write(self.scenario.out.join(format!("{name}.node.log")), log);
        }
        let left = marked(&self.node.mark());
        assert!(left.is_empty(), "a node that stops leaves nothing running: {left:?}");
        // The node keeps each thread's token until its turn is acknowledged
        // and done. The folder goes with the test, so no token stays on disk.
        let _ = std::fs::remove_dir_all(&self.scratch.dir);
    }
}

fn reply(pieces: &[EntryFrame]) -> String {
    pieces
        .iter()
        .filter_map(|piece| match &piece.entry {
            Some(EntryBody::Text { text }) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn count(pieces: &[EntryFrame], word: &str) -> usize {
    kinds(pieces).iter().filter(|kind| kind.as_str() == word).count()
}

/// The hub's order to install a harness, carried out for real: in a home
/// folder of the test's own, where no harness is yet. It downloads from each
/// harness's own source and makes no model request.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "downloads the harnesses the scenario names: set PILL_REAL and ask for it"]
async fn a_harness_is_installed_through_the_node() {
    let Some(path) = std::env::var_os("PILL_REAL") else {
        eprintln!("PILL_REAL is not set: nothing to run");
        return;
    };
    let scenario: Scenario = serde_json::from_str(&std::fs::read_to_string(&path).expect("the scenario file")).expect("the scenario, as JSON");
    let scratch = Scratch::new("install");
    let hub = Hub::start().await;
    // Only the system's own folders and the new home's: a harness already
    // on this machine must not be found.
    let search = format!("{}/home/.local/bin:/usr/local/bin:/usr/bin:/bin", scratch.dir.display());
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[("PATH", search.as_str())]);
    hub.hellos(1, Duration::from_secs(60)).await;
    let carried = hub.seen(|seen| seen.hellos[0].carries.harnesses.clone());
    for harness in &scenario.harnesses {
        let before = carried.iter().find(|state| state.name == harness.harness).expect("the engine knows the harness");
        assert!(!before.installed, "{} is already there in an empty home: {before:?}", harness.harness);
        let id = format!("install-{}", harness.harness);
        let order = HarnessOrder { id: id.clone(), harness: harness.harness.clone(), version: None, source: None };
        let began = Instant::now();
        assert!(hub.send(&HubFrame::Harness(order)));
        let applied = hub.wait(&format!("{} installed", harness.harness), Duration::from_secs(600), |seen| seen.applied.get(&id).cloned()).await;
        assert!(applied.ok, "{} was not installed: {:?}", harness.harness, applied.error);
        let now = hub.seen(|seen| seen.carries.last().cloned()).expect("the node says what it carries after an install");
        let state = now.harnesses.iter().find(|state| state.name == harness.harness).expect("the harness, after");
        assert!(state.installed, "{state:?}");
        eprintln!("harness {}: installed through the node in {:?}, version {:?}", harness.harness, began.elapsed(), state.version);
    }
    // Asked for from a source the engine does not install from: refused, and said why.
    let first = &scenario.harnesses[0].harness;
    let order = HarnessOrder { id: "install-elsewhere".into(), harness: first.clone(), version: None, source: Some("https://example.invalid/harness".into()) };
    let applied = hub.order("install-elsewhere", &HubFrame::Harness(order)).await;
    assert!(!applied.ok, "an install from another source is not supported yet and must say so");
    eprintln!("an install from another source: refused, {:?}", applied.error);
    node.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
async fn a_real_turn_arrives_in_order() {
    let Some(real) = start("real-turn").await else { return };
    for (at, turn) in real.scenario.turns.iter().enumerate() {
        let thread = real.hub.create(&format!("A plain turn, {}", at + 1), &turn.harness).await;
        let sent = real.turn(&thread, &turn.text).await;
        real.hub.turns_ended(&thread, 1, LONG).await;
        let ended = Instant::now();
        let list = real.hub.seen(|seen| seen.list(&thread).to_vec());
        let timeline = real.timeline(sent, &format!("turn-{}", turn.harness));
        eprintln!("--- a plain turn on {}\n{timeline}", turn.harness);

        assert_whole(&list);
        let words = kinds(&list);
        assert_eq!(words[0], "message", "{words:?}");
        assert_eq!(words[1], "started", "{words:?}");
        assert_eq!(words.last().map(String::as_str), Some("ended:Completed"), "{words:?}");
        match &list[0].entry {
            Some(EntryBody::Message { from: MessageFrom::Member { .. }, text, .. }) => assert_eq!(text, &turn.text),
            other => panic!("the first piece is not the member's message: {other:?}"),
        }
        match &list[1].turn {
            Some(TurnMark::Started { harness, .. }) => assert_eq!(harness.as_deref(), Some(turn.harness.as_str())),
            other => panic!("{other:?}"),
        }
        let said = reply(&list);
        assert!(said.contains(&turn.expect), "the reply {said:?} does not hold {:?}", turn.expect);
        let first_text = real.hub.seen(|seen| {
            seen.log.iter().find(|(at, line)| *at >= sent && line.contains(" text")).map(|(at, _)| at.duration_since(sent))
        });
        eprintln!(
            "{}: {} pieces, first text {:?} after the frame was sent, ended {:?} after; reply {said:?}",
            turn.harness,
            list.len(),
            first_text,
            ended.duration_since(sent)
        );
        real.hub.seen(|seen| {
            assert!(seen.faults.is_empty(), "{:?}", seen.faults);
            assert_eq!(seen.repeats, 0);
        });
    }
    real.hub.seen(|seen| {
        if let Some(beat) = seen.heartbeats.iter().rev().find(|beat| beat.delay_ms_median.is_some()) {
            eprintln!("delay the node added, last heartbeat that had pieces: median {:?} ms, most {:?} ms", beat.delay_ms_median, beat.delay_ms_max);
        }
    });
    real.finish();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
async fn a_thread_starts_a_helper_on_another_harness_and_is_answered_once() {
    let Some(real) = start("real-helper").await else { return };
    for helper in &real.scenario.helpers {
        let parent = real.hub.create(&format!("Asks a helper, on {}", helper.parent), &helper.parent).await;
        let helpers_before = real.hub.seen(|seen| seen.helpers.len());
        let sent = real.turn(&parent, &helper.text).await;

        // The hub is told of the helper, with its parent.
        let told = real
            .hub
            .wait("the helper", LONG, |seen| seen.helpers.get(helpers_before).cloned())
            .await;
        assert_eq!(told.parent, parent, "the helper is linked to the thread that started it");
        // The hub allowed it, under an id of its own.
        let child = real.hub.wait("the hub's leave", LONG, |seen| seen.granted.get(&told.thread).cloned()).await;
        eprintln!("the helper {child} runs on {}", told.harness);

        real.hub.turns_ended(&child, 1, LONG).await;
        real.hub.turns_ended(&parent, 1, LONG).await;
        let parent_ended = Instant::now();
        // An answer delivered twice starts another turn a few seconds later.
        let settle = Duration::from_secs(helper.settle_secs.unwrap_or(25));
        tokio::time::sleep(settle).await;

        let parents = real.hub.seen(|seen| seen.list(&parent).to_vec());
        let childs = real.hub.seen(|seen| seen.list(&child).to_vec());
        let timeline = real.timeline(sent, &format!("helper-under-{}", helper.parent));
        eprintln!("--- {} starts a helper on {}\n{timeline}", helper.parent, told.harness);
        eprintln!("the parent's turn ended {:?} after the frame was sent", parent_ended.duration_since(sent));

        // What each thread was given and what its tools were given and
        // returned, for the record of the run.
        let mut record = String::new();
        let mut engine = EngineSocket::connect(&real.node).await;
        for row in engine.threads().await {
            let (Some(id), Some(title)) = (row["id"].as_str(), row["title"].as_str()) else { continue };
            let transcript = engine.call("WatchDocMessages", serde_json::json!({ "chatId": id })).await.unwrap_or_default();
            for entry in transcript["reset"].as_array().into_iter().flatten().filter(|entry| entry["role"] == "user") {
                let text: String = entry["parts"].as_array().into_iter().flatten().filter_map(|part| part["text"].as_str()).collect();
                record.push_str(&format!("as the engine kept it, thread \"{title}\" was given: {text:?}\n"));
            }
        }
        for (name, list) in [("parent", &parents), ("helper", &childs)] {
            for piece in list.iter() {
                if let (Some(EntryBody::Action { label, state, .. }), Some(detail)) = (&piece.entry, &piece.detail) {
                    let input = detail.input.as_ref().map(|input| input.to_string()).unwrap_or_default();
                    record.push_str(&format!(
                        "{name} #{} {label} {state:?}: given {input:.600} returned {:.600?} closed_by_node={}\n",
                        piece.seq, detail.output, detail.closed_by_node
                    ));
                }
            }
        }
        assert!(!record.contains(&real.token), "the record holds the token: not kept");
        std::fs::write(real.scenario.out.join(format!("helper-under-{}-record.txt", helper.parent)), &record).expect("the record, kept");
        eprintln!("{record}");

        // Both lists are whole.
        assert_whole(&parents);
        assert_whole(&childs);

        // The helper's task is a message from its parent, without a header.
        match &childs[0].entry {
            Some(EntryBody::Message { from: MessageFrom::Thread { thread }, text, .. }) => {
                assert_eq!(thread, &parent);
                assert_eq!(text.trim(), helper.task.trim());
            }
            other => panic!("the helper's first piece is not its task: {other:?}"),
        }
        assert!(reply(&childs).contains(&helper.expect), "the helper said {:?}", reply(&childs));

        // The answer came back once: the parent holds it, was sent no message
        // by the helper, and neither thread ran a second turn.
        assert!(reply(&parents).contains(&helper.expect), "the parent said {:?}", reply(&parents));
        assert_eq!(count(&parents, "message"), 1, "the parent was sent a message by its helper: {:?}", kinds(&parents));
        assert_eq!(count(&parents, "started"), 1, "the parent ran a second turn: {:?}", kinds(&parents));
        assert_eq!(count(&childs, "started"), 1, "the helper ran a second turn: {:?}", kinds(&childs));
        assert_eq!(count(&childs, "message"), 1, "{:?}", kinds(&childs));

        // The parent's list shows the helper, and no action is left running.
        assert_eq!(count(&parents, "helper:Running"), 1, "{:?}", kinds(&parents));
        assert!(count(&parents, "helper:Done") >= 1, "{:?}", kinds(&parents));
        let running = parents.iter().filter(|piece| matches!(&piece.entry, Some(EntryBody::Action { .. })) && piece.open).count();
        let closed = parents.iter().filter(|piece| matches!(&piece.entry, Some(EntryBody::Action { .. })) && !piece.open).count();
        assert_eq!(running, closed, "every action that started was shown as returned: {:?}", kinds(&parents));
        let by_node = parents.iter().filter(|piece| piece.detail.as_ref().is_some_and(|detail| detail.closed_by_node)).count();
        eprintln!("actions the node marked returned because the engine never did: {by_node}");

        real.hub.seen(|seen| assert!(seen.faults.is_empty(), "{:?}", seen.faults));
    }
    real.finish();
}

/// How often the hub has been asked whether a thread may start since `before`.
fn asked_times_so_far(real: &Real, before: usize) -> usize {
    real.hub.seen(|seen| seen.helpers.len()) - before
}

/// What a list holds from the last message with this text on.
fn since_message<'a>(list: &'a [EntryFrame], text: &str) -> Option<&'a [EntryFrame]> {
    let at = list.iter().rposition(|piece| matches!(&piece.entry, Some(EntryBody::Message { text: said, .. }) if said == text))?;
    Some(&list[at..])
}

fn commands(processes: &[(u32, String)]) -> String {
    processes.iter().map(|(pid, command)| format!("{pid} {command}")).collect::<Vec<_>>().join(" | ")
}

/// A thread whose harness must ask before it does anything. Its first turn
/// asks leave for a command, is not counted quiet while it waits for the
/// answer, and is reported quiet while the command runs. A message sent
/// meanwhile is held by the node until the command has returned, and then
/// taken. Its second turn is stopped in the middle: what the turn started is
/// gone a short while later, and the harness itself stays.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
async fn a_real_turn_asks_leave_goes_quiet_takes_a_steer_and_is_stopped() {
    let Some(real) = start("real-long").await else { return };
    let mut wrong: Vec<String> = Vec::new();
    for case in &real.scenario.long {
        let quiet_after = Duration::from_millis(case.quiet_after_ms);
        let thread = real.hub.create_asking(&format!("Asks, goes quiet and is steered, on {}", case.harness), &case.harness, AskBefore::Everything).await;
        let quiets = |seen: &Seen| seen.quiets.iter().filter(|quiet| quiet.thread == thread).cloned().collect::<Vec<_>>();
        real.mark(&format!("{}: a turn that asks, goes quiet and is steered", case.harness));
        let sent = real.turn_quiet_after(&thread, &case.text, Some(case.quiet_after_ms)).await;

        // The harness asks before it runs the command.
        let asked = real
            .hub
            .wait("the harness to ask, or its turn to end", LONG, |seen| {
                let open = seen.asks(&thread).into_iter().find(|(_, detail)| detail.state == AskState::Open);
                if open.is_some() {
                    return Some(open);
                }
                (!seen.ended(&thread).is_empty()).then_some(None)
            })
            .await;
        let Some((ask, asked)) = asked else {
            let timeline = real.timeline(sent, &format!("long-{}-asked-nothing", case.harness));
            panic!("{} ran its turn to the end and asked nothing:\n{timeline}", case.harness);
        };
        eprintln!("{} asked {:?} after {:?}: {:?}", case.harness, asked.kind, sent.elapsed(), asked.questions);
        if asked.kind != AskKind::Approve {
            wrong.push(format!("{}: what it asked before a command is not marked as leave to act: {asked:?}", case.harness));
        }
        // While it waits for the answer the turn is not counted quiet.
        let before = real.hub.seen(|seen| quiets(seen).len());
        tokio::time::sleep(quiet_after + Duration::from_secs(2)).await;
        let waited = real.hub.seen(|seen| quiets(seen).len());
        assert_eq!(waited, before, "a turn that waits for an answer was reported quiet");
        assert_eq!(real.hub.seen(|seen| seen.state(&thread)), Some(LiveState::Running));
        real.say(&thread, &ask, &asked, "Yes").await;
        let answered = Instant::now();
        let again = real.hub.answer(&thread, &ask, vec![AskAnswer { question: asked.questions[0].id.clone(), labels: vec!["No".into()] }]).await;
        assert!(!again.ok, "a second answer to the same ask was taken");
        eprintln!("{}: a second answer to the same ask: refused, {:?}", case.harness, again.error);

        // The command prints nothing: the node says the turn is quiet.
        let quiet = real.wait_saying_yes(&thread, "a report of a quiet turn", LONG, |seen| quiets(seen).get(before).cloned()).await;
        eprintln!("{}: reported quiet for {} ms, {:?} after the answer; the list had got to piece {}", case.harness, quiet.quiet_ms, answered.elapsed(), quiet.last_seq);
        assert!(quiet.quiet_ms >= case.quiet_after_ms, "{quiet:?}");
        assert_eq!(real.hub.seen(|seen| seen.state(&thread)), Some(LiveState::Running));
        let closed = real.hub.seen(|seen| seen.asks(&thread).into_iter().find(|(id, _)| id == &ask).map(|(_, detail)| detail));
        match closed {
            Some(detail) if detail.state == AskState::Answered => {
                let labels: Vec<String> = detail.answers.iter().flat_map(|answer| answer.labels.clone()).collect();
                assert_eq!(labels, ["Yes"], "the ask is closed with the answer that was given");
            }
            other => wrong.push(format!("{}: the ask was not shown as answered: {other:?}", case.harness)),
        }

        // A message for the turn that is running. The command has not
        // returned, so the node holds the message and says so.
        real.mark(&format!("{}: the steer", case.harness));
        let (id, frame) = real.hub.turn_frame(&thread, &case.steer, None);
        let HubFrame::StartTurn(order) = frame else { unreachable!() };
        let message = order.message.id.clone();
        let steer = HubFrame::Steer(Steer { id: id.clone(), thread: thread.clone(), message: order.message, ephemeral: None, only_running: false });
        let applied = real.hub.order(&id, &steer).await;
        assert!(applied.ok, "the steer was not taken: {:?}", applied.error);
        let steered = Instant::now();
        let held_by = Instant::now() + Duration::from_secs(5);
        while real.hub.seen(|seen| seen.held(&thread)).is_empty() && Instant::now() < held_by {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let held = real.hub.seen(|seen| seen.held(&thread));
        eprintln!("{}: {:?} after the steer the node holds {held:?}", case.harness, steered.elapsed());
        if held != [message.clone()] {
            wrong.push(format!("{}: the node did not say it holds the steer while the command runs: {held:?}", case.harness));
        }
        real.at_rest(&thread, Duration::from_secs(5), LONG).await;

        let list = real.hub.seen(|seen| seen.list(&thread).to_vec());
        let timeline = real.timeline(sent, &format!("long-{}-asks-quiet-steer", case.harness));
        eprintln!("--- {}: asks, goes quiet, is steered\n{timeline}", case.harness);
        assert_whole(&list);
        let steers = list.iter().filter(|piece| matches!(&piece.entry, Some(EntryBody::Message { text, .. }) if text == &case.steer)).count();
        assert_eq!(steers, 1, "the steer is in the list once: {:?}", kinds(&list));
        let after = since_message(&list, &case.steer).unwrap_or_default();
        match &after[0].entry {
            Some(EntryBody::Message { from: MessageFrom::Member { .. }, .. }) => {}
            other => panic!("the steer is not shown as the member's: {other:?}"),
        }
        let said = reply(after);
        let outcomes = real.hub.seen(|seen| seen.ended(&thread));
        eprintln!(
            "{}: after the steer it said {said:?}; the thread was at rest {:?} after the steer; turns ended: {outcomes:?}",
            case.harness,
            steered.elapsed(),
        );
        if !said.contains(&case.expect) {
            wrong.push(format!("{}: the reply after the steer, {said:?}, does not hold {:?}", case.harness, case.expect));
        }
        // The command was left to run to its end: its last piece before the
        // steer says it returned, and no turn was cut.
        let at = list.iter().position(|piece| matches!(&piece.entry, Some(EntryBody::Message { text, .. }) if text == &case.steer)).unwrap_or_default();
        let command = list[..at].iter().rev().find(|piece| matches!(&piece.entry, Some(EntryBody::Action { .. })));
        match command {
            Some(EntryFrame { entry: Some(EntryBody::Action { state, label, .. }), detail, at: returned, .. }) => {
                eprintln!(
                    "{}: the command before the steer: {label:?} {state:?}, exit {:?}, returned {} ms after the steer was sent; the steer is piece {} of {}",
                    case.harness,
                    detail.as_ref().and_then(|detail| detail.exit_code),
                    *returned - (now_ms() - steered.elapsed().as_millis() as i64),
                    at + 1,
                    list.len()
                );
                if *state != pill_proto::transcript::ActionState::Done {
                    wrong.push(format!("{}: the command did not return before the steer was given: {state:?}", case.harness));
                }
            }
            _ => wrong.push(format!("{}: no command is shown before the steer: {:?}", case.harness, kinds(&list))),
        }
        if outcomes.iter().any(|outcome| *outcome != TurnOutcome::Completed) {
            wrong.push(format!("{}: a turn was cut by the steer: {outcomes:?}", case.harness));
        }
        let still_held = real.hub.seen(|seen| seen.held(&thread));
        if !still_held.is_empty() {
            wrong.push(format!("{}: the node still says it holds {still_held:?}", case.harness));
        }
        let contexts: Vec<(Option<u64>, Option<u64>)> =
            real.hub.seen(|seen| seen.contexts.iter().filter(|context| context.thread == thread).map(|context| (context.used, context.limit)).collect());
        eprintln!("{}: context in use as reported: {contexts:?}", case.harness);
        if contexts.is_empty() {
            wrong.push(format!("{}: no report of context in use", case.harness));
        }

        // A second turn, stopped while its command runs.
        let warm = real.running();
        eprintln!("{}: at rest, running under the node: {}", case.harness, commands(&warm));
        real.mark(&format!("{}: a turn that is stopped", case.harness));
        let ended_before = real.hub.seen(|seen| seen.ended(&thread).len());
        let sent = real.turn(&thread, &case.then).await;
        // Its command is running once leave for it has been given, or, if
        // the harness did not ask this time, once it has run for a while.
        let asked_again = real
            .wait_saying_yes(&thread, "the second command, running", LONG, |seen| {
                let list = seen.list(&thread);
                let turn = since_message(list, &case.then)?;
                let words = kinds(turn);
                if words.iter().any(|word| word == "ask:Answered") {
                    return Some(true);
                }
                let last_came = *seen.arrived.get(&thread)?.last()?;
                (words.last().map(String::as_str) == Some("action:Running") && now_ms() - last_came > 8000).then_some(false)
            })
            .await;
        if !asked_again {
            wrong.push(format!("{}: it did not ask before the second command", case.harness));
        }
        tokio::time::sleep(Duration::from_secs(4)).await;
        let during = real.running();
        eprintln!("{}: while the command runs: {}", case.harness, commands(&during));
        // What is running now and was not before the turn: the turn's own.
        let started: Vec<(u32, String)> = during.iter().filter(|(pid, _)| !warm.iter().any(|(before, _)| before == pid)).cloned().collect();
        eprintln!("{}: started by the turn: {}", case.harness, commands(&started));
        if started.is_empty() {
            wrong.push(format!("{}: nothing the turn started was running when it was stopped", case.harness));
        }
        real.hub.interrupt(&thread).await;
        let stopped = Instant::now();
        let ended = real.hub.turns_ended(&thread, ended_before + 1, LONG).await;
        eprintln!("{}: the turn ended {:?}, {:?} after the hub said stop", case.harness, ended.last(), stopped.elapsed());
        assert_ne!(ended.last(), Some(&TurnOutcome::Completed), "a turn that was stopped did not complete");
        let living = |processes: &[(u32, String)]| processes.iter().filter(|(pid, _)| alive(*pid)).cloned().collect::<Vec<_>>();
        let at_the_end = living(&started);
        eprintln!("{}: when the turn's end arrived, still running of what it started: {}", case.harness, commands(&at_the_end));
        // Stopped means the turn and everything it started.
        let gone_by = Instant::now() + Duration::from_secs(20);
        while !living(&started).is_empty() && Instant::now() < gone_by {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let left = living(&started);
        eprintln!("{}: {:?} after the hub said stop, still running of what the turn started: {}", case.harness, stopped.elapsed(), commands(&left));
        if !left.is_empty() {
            wrong.push(format!("{}: what the stopped turn started is still running: {}", case.harness, commands(&left)));
        }
        real.hub.wait("the thread at rest after the stop", Duration::from_secs(30), |seen| (seen.state(&thread) != Some(LiveState::Running)).then_some(())).await;
        tokio::time::sleep(Duration::from_secs(4)).await;
        let told = real.hub.seen(|seen| seen.ended_after_stop.iter().filter(|frame| frame.thread == thread).cloned().collect::<Vec<_>>());
        eprintln!("{}: what the node told the hub it ended: {:?}", case.harness, told.iter().map(|frame| (&frame.what, frame.processes)).collect::<Vec<_>>());
        if !at_the_end.is_empty() && told.is_empty() && left.is_empty() {
            eprintln!("{}: what outlived the turn's end went by itself inside the grace: the node ended nothing", case.harness);
        }
        let ended_all = told.iter().any(|frame| frame.processes);
        let kept = real.running();
        let gone: Vec<(u32, String)> = during.iter().filter(|(pid, _)| !kept.iter().any(|(still, _)| still == pid)).cloned().collect();
        eprintln!(
            "{}: after the stop the thread is {:?}; still running: {} ; ended: {}",
            case.harness,
            real.hub.seen(|seen| seen.state(&thread)),
            commands(&kept),
            commands(&gone)
        );
        let lost: Vec<&(u32, String)> = warm.iter().filter(|(pid, _)| !kept.iter().any(|(still, _)| still == pid)).collect();
        if ended_all {
            eprintln!("{}: the node could not tell the turn's work from the harness and ended the thread's processes", case.harness);
        } else {
            assert!(!kept.is_empty(), "the harness's processes are kept when its turn is stopped");
            assert!(lost.is_empty(), "processes the thread had before the turn were ended by the stop: {lost:?}");
        }
        let after_stop = real.hub.seen(|seen| quiets(seen).len());

        // The hub ends the thread's processes.
        real.hub.end_thread(&thread).await;
        real.hub.wait("the thread asleep", Duration::from_secs(30), |seen| (seen.state(&thread) == Some(LiveState::Asleep)).then_some(())).await;
        let gone_by = Instant::now() + Duration::from_secs(15);
        while !real.running().is_empty() {
            assert!(Instant::now() < gone_by, "the thread's processes are still running: {}", commands(&real.running()));
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(real.hub.seen(|seen| quiets(seen).len()), after_stop, "a turn that has ended is not reported quiet");
        let list = real.hub.seen(|seen| seen.list(&thread).to_vec());
        let timeline = real.timeline(sent, &format!("long-{}-stopped", case.harness));
        eprintln!("--- {}: a turn that is stopped\n{timeline}", case.harness);
        assert_whole(&list);
        real.hub.seen(|seen| assert!(seen.faults.is_empty(), "{:?}", seen.faults));
    }
    real.finish();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// The node is killed while a real harness runs a command. Whatever of the
/// harness is left with no parent is stopped by the node that starts again,
/// the turn is closed as cut, and nothing begins by itself. When the hub
/// asks for the turn again, it runs to its end.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
async fn a_real_turn_cut_by_a_crash_leaves_no_orphan_and_the_thread_goes_on() {
    let Some(mut real) = start("real-crash").await else { return };
    let mut wrong: Vec<String> = Vec::new();
    for case in real.scenario.crashes.clone() {
        let thread = real.hub.create(&format!("Cut by a crash, on {}", case.harness), &case.harness).await;
        real.mark(&format!("{}: a turn cut by a crash", case.harness));
        let (sent, message) = real.turn_for(&thread, &case.text, None, None).await;
        real.hub
            .wait("the harness's command, running", LONG, |seen| (kinds(seen.list(&thread)).last().map(String::as_str) == Some("action:Running")).then_some(()))
            .await;
        // Long enough for the command to have begun and for the engine to
        // have written the thread down.
        tokio::time::sleep(Duration::from_secs(4)).await;
        let before = real.hub.seen(|seen| seen.list(&thread).to_vec());
        let started = real.running();
        eprintln!("{}: running under the node before the crash: {}", case.harness, commands(&started));
        assert!(!started.is_empty(), "the harness runs under the node");
        let hellos = real.hub.seen(|seen| seen.hellos.len());

        real.mark(&format!("{}: the node is killed", case.harness));
        real.node.kill();
        let killed = Instant::now();
        tokio::time::sleep(Duration::from_millis(500)).await;
        let orphans: Vec<(u32, String)> = started.iter().filter(|(pid, _)| alive(*pid)).cloned().collect();
        // Some harnesses end by themselves when what started them is gone.
        if orphans.is_empty() {
            eprintln!("{}: nothing was left running half a second after the node was killed", case.harness);
        } else {
            eprintln!("{}: left running with no parent: {}", case.harness, commands(&orphans));
        }

        real.node.start_again(&[]);
        real.hub.hellos(hellos + 1, Duration::from_secs(60)).await;
        eprintln!("{}: the node was back {:?} after it was killed", case.harness, killed.elapsed());
        let gone_by = Instant::now() + Duration::from_secs(15);
        while orphans.iter().any(|(pid, _)| alive(*pid)) {
            assert!(Instant::now() < gone_by, "processes left by the crash are still running: {}", commands(&orphans));
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let still: Vec<&(u32, String)> = started.iter().filter(|(pid, _)| alive(*pid)).collect();
        assert!(still.is_empty(), "processes of the run before the crash are still running: {still:?}");
        eprintln!("{}: nothing of the run before the crash was running {:?} after the node was killed", case.harness, killed.elapsed());

        // The turn that was cut is closed in the list, with why.
        let ended = real.hub.turns_ended(&thread, 1, LONG).await;
        assert_eq!(ended[0], TurnOutcome::Interrupted, "the turn the crash cut is said to have been cut");
        let why: Vec<Option<String>> = real.hub.seen(|seen| {
            seen.list(&thread)
                .iter()
                .filter_map(|piece| match &piece.turn {
                    Some(TurnMark::Ended { outcome: TurnOutcome::Interrupted, error, .. }) => Some(error.clone()),
                    _ => None,
                })
                .collect()
        });
        eprintln!("{}: the cut turn was closed {:?} after the node was killed, with {why:?}", case.harness, killed.elapsed());
        assert!(why.iter().all(|why| why.as_deref().is_some_and(|why| !why.trim().is_empty())), "the cut turn says why it ended: {why:?}");

        // Left alone, nothing begins: no turn, no process of the harness,
        // and so no model request.
        real.mark(&format!("{}: left alone after the crash", case.harness));
        tokio::time::sleep(Duration::from_secs(15)).await;
        let since = real.hub.seen(|seen| seen.list(&thread)[before.len()..].to_vec());
        let began = since.iter().filter(|piece| matches!(piece.turn, Some(TurnMark::Started { .. }))).count();
        let running = real.running();
        eprintln!(
            "{}: 15 s after the crash, left alone: pieces {:?}; turns begun {began}; running under the node: {}",
            case.harness,
            kinds(&since),
            commands(&running)
        );
        assert_eq!(began, 0, "no turn began by itself: {:?}", kinds(&since));
        assert_eq!(real.hub.seen(|seen| seen.ended(&thread)), [TurnOutcome::Interrupted]);
        assert_ne!(real.hub.seen(|seen| seen.state(&thread)), Some(LiveState::Running), "the thread is at rest");

        // The hub asks for the cut turn again: a frame of its own for the
        // same message. Now it runs to its end.
        real.mark(&format!("{}: the hub asks for the cut turn again", case.harness));
        let asked = Instant::now();
        real.turn_for(&thread, &case.text, None, Some(&message)).await;
        real.hub.turns_ended(&thread, 2, LONG).await;
        real.at_rest(&thread, Duration::from_secs(5), LONG).await;
        eprintln!("{}: asked again, the turn was at its end {:?} later", case.harness, asked.elapsed());

        let list = real.hub.seen(|seen| seen.list(&thread).to_vec());
        let timeline = real.timeline(sent, &format!("crash-{}", case.harness));
        eprintln!("--- {}: a turn cut by a crash\n{timeline}", case.harness);
        assert_whole(&list);
        assert_eq!(list[..before.len()], before[..], "what the hub held before the crash did not change");
        let given = list.iter().filter(|piece| matches!(&piece.entry, Some(EntryBody::Message { text, .. }) if text == &case.text)).count();
        assert_eq!(given, 1, "the message is in the list once: {:?}", kinds(&list));
        let ended = real.hub.seen(|seen| seen.ended(&thread));
        assert!(ended.contains(&TurnOutcome::Completed), "the thread ran a turn to its end after the crash: {ended:?}");
        let said = reply(&list[before.len()..]);
        eprintln!("{}: after the crash it said {said:?}; pieces after the crash: {:?}", case.harness, kinds(&list[before.len()..]));
        if !said.contains(&case.expect) {
            wrong.push(format!("{}: the reply after the hub asked again, {said:?}, does not hold {:?}", case.harness, case.expect));
        }
        real.hub.seen(|seen| assert!(seen.faults.is_empty(), "{:?}", seen.faults));
        real.hub.end_thread(&thread).await;
    }
    real.finish();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// A real harness asks for a helper and the hub says no: the tool call that
/// asked returns the hub's reason, and nothing of the helper is left.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
async fn a_helper_the_hub_refuses_is_not_started_for_a_real_harness() {
    let Some(real) = start("real-refused").await else { return };
    let mut wrong: Vec<String> = Vec::new();
    for case in &real.scenario.refused {
        real.hub.leave(Leave::Refuse(case.reason.clone()));
        let parent = real.hub.create(&format!("Asks for a helper it may not have, on {}", case.parent), &case.parent).await;
        let asked_before = real.hub.seen(|seen| seen.helpers.len());
        real.mark(&format!("{}: asks for a helper the hub refuses", case.parent));
        let sent = real.turn(&parent, &case.text).await;

        let asked = real
            .hub
            .wait("the question whether the helper may start, or the turn's end", LONG, |seen| {
                let asked = seen.helpers.get(asked_before).cloned();
                if asked.is_some() {
                    return Some(asked);
                }
                (!seen.ended(&parent).is_empty()).then_some(None)
            })
            .await;
        let Some(asked) = asked else {
            let timeline = real.timeline(sent, &format!("helper-refused-under-{}-never-asked", case.parent));
            panic!("{} ran its turn to the end and asked for no helper:\n{timeline}", case.parent);
        };
        assert_eq!(asked.parent, parent, "the question names the thread that asked");
        eprintln!("{} asked for a helper on {} titled {:?}", case.parent, asked.harness, asked.title);
        real.at_rest(&parent, Duration::from_secs(5), LONG).await;

        let list = real.hub.seen(|seen| seen.list(&parent).to_vec());
        let timeline = real.timeline(sent, &format!("helper-refused-under-{}", case.parent));
        eprintln!("--- {} asks for a helper the hub refuses\n{timeline}", case.parent);
        assert_whole(&list);
        let mut record = String::new();
        for piece in &list {
            if let (Some(EntryBody::Action { label, state, .. }), Some(detail)) = (&piece.entry, &piece.detail) {
                let input = detail.input.as_ref().map(|input| input.to_string()).unwrap_or_default();
                record.push_str(&format!("#{} {label} {state:?}: given {input:.600} returned {:.600?}\n", piece.seq, detail.output));
            }
        }
        assert!(!record.contains(&real.token), "the record holds the token: not kept");
        std::fs::write(real.scenario.out.join(format!("helper-refused-under-{}-record.txt", case.parent)), &record).expect("the record, kept");
        eprintln!("{record}");

        // The call that asked failed, and the list shows what it was told.
        // (The engine passes on nothing of what such a call returned: the
        // node, which gave the answer, shows it.)
        let failed: Vec<&EntryFrame> = list.iter().filter(|piece| matches!(&piece.entry, Some(EntryBody::Action { state, .. }) if format!("{state:?}") == "Failed")).collect();
        assert_eq!(failed.len(), asked_times_so_far(&real, asked_before), "each call that asked for the helper failed: {:?}", kinds(&list));
        let told = failed.iter().all(|piece| piece.detail.as_ref().and_then(|detail| detail.output.as_deref()).is_some_and(|output| output.contains(&case.reason)));
        assert!(told, "the call that asked for the helper shows the hub's reason:\n{record}");
        // Nothing of the helper is left: the hub gave no leave, the parent's
        // list shows no helper, and the engine holds no thread under its title.
        let asked_times = real.hub.seen(|seen| seen.helpers.len()) - asked_before;
        eprintln!("the hub was asked {asked_times} time(s) and refused each");
        real.hub.seen(|seen| {
            assert!(seen.granted.is_empty(), "{:?}", seen.granted);
            assert!(seen.faults.is_empty(), "{:?}", seen.faults);
        });
        assert_eq!(count(&list, "helper:Running"), 0, "{:?}", kinds(&list));
        let mut engine = EngineSocket::connect(&real.node).await;
        let titles: Vec<String> = engine.threads().await.iter().filter_map(|row| row["title"].as_str().map(str::to_owned)).collect();
        eprintln!("threads the engine holds afterwards: {titles:?}");
        assert!(!titles.iter().any(|title| title == &case.title), "the engine still holds the helper's thread: {titles:?}");
        assert_eq!(real.hub.seen(|seen| seen.ended(&parent)).first(), Some(&TurnOutcome::Completed));
        let said = reply(&list);
        eprintln!("{} said {said:?}", case.parent);
        if !said.contains(&case.reason) {
            wrong.push(format!("{}: its reply, {said:?}, does not pass on the hub's reason", case.parent));
        }
        real.hub.end_thread(&parent).await;
    }
    real.hub.leave(Leave::Grant);
    real.finish();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// The first ask of a thread's turn, or `None` when the turn ended and its
/// harness asked nothing.
async fn first_ask(real: &Real, thread: &ThreadId) -> Option<(AskId, AskDetail)> {
    real.hub
        .wait("the harness to ask, or its turn to end", LONG, |seen| {
            let open = seen.asks(thread).into_iter().find(|(_, detail)| detail.state == AskState::Open);
            if open.is_some() {
                return Some(open);
            }
            (!seen.ended(thread).is_empty()).then_some(None)
        })
        .await
}

/// The labels an ask was closed with, as the list shows it now.
fn closed_with(real: &Real, thread: &ThreadId, ask: &AskId) -> Option<(AskState, Vec<String>)> {
    real.hub.seen(|seen| {
        seen.asks(thread)
            .into_iter()
            .find(|(id, _)| id == ask)
            .map(|(_, detail)| (detail.state, detail.answers.iter().flat_map(|answer| answer.labels.clone()).collect()))
    })
}

/// The hub gives a thread a tool. The thread's harness finds it beside its
/// own tools, calls it once, and uses what the hub returned.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
async fn a_real_turn_calls_one_of_the_hubs_tools_and_uses_what_it_returns() {
    let Some(real) = start("real-calls").await else { return };
    let mut wrong: Vec<String> = Vec::new();
    for case in &real.scenario.calls {
        real.hub.tool_gives(&case.tool, Outcome::Content(case.returns.clone()));
        let title = format!("Calls a tool of the hub's, on {}", case.harness);
        let ask_before = case.ask_before.unwrap_or(AskBefore::Nothing);
        let offered = pill_proto::wire::ToolSpec { label: case.label.clone(), reads: case.reads, ..tool(&case.tool, &case.what_for) };
        let thread = real.hub.create_with(&title, &case.harness, ask_before, vec![offered]).await;
        real.mark(&format!("{}: a turn that calls a tool of the hub's", case.harness));
        let sent = real.turn(&thread, &case.text).await;
        real.at_rest(&thread, Duration::from_secs(4), LONG).await;

        let list = real.hub.seen(|seen| seen.list(&thread).to_vec());
        let timeline = real.timeline(sent, &format!("calls-{}", case.harness));
        eprintln!("--- {}: calls a tool of the hub's\n{timeline}", case.harness);
        assert_whole(&list);
        let calls = real.hub.seen(|seen| seen.calls.iter().filter(|call| call.thread == thread).cloned().collect::<Vec<_>>());
        eprintln!("{}: calls the hub was sent: {:?}", case.harness, calls.iter().map(|call| (&call.tool, call.arguments.to_string())).collect::<Vec<_>>());
        match calls.as_slice() {
            [call] => {
                if call.tool != case.tool || call.arguments.get("word").and_then(|word| word.as_str()) != Some(case.word.as_str()) {
                    wrong.push(format!("{}: the call is not the one asked for: {} {}", case.harness, call.tool, call.arguments));
                }
            }
            other => wrong.push(format!("{}: the hub was sent {} calls, not one", case.harness, other.len())),
        }
        let said = reply(&list);
        eprintln!("{}: it said {said:?}; turns ended: {:?}", case.harness, real.hub.seen(|seen| seen.ended(&thread)));
        if !said.contains(&case.expect) {
            wrong.push(format!("{}: the reply, {said:?}, does not hold what the tool returned, {:?}", case.harness, case.expect));
        }
        // The call is in the list, once done, in the hub's words for the tool
        // said in the past (`File a task` reads `Filed a task`), or the
        // tool's name in words when the hub gave none, with the harness's own
        // name for it beside it.
        let label = match &case.label {
            Some(label) => pill_node::action_label::tensed(label).map_or_else(|| label.clone(), |(_, done)| done),
            None => format!("Used {}", case.tool.replace('_', " ")),
        };
        let shown: Vec<(String, String, pill_proto::transcript::ActionState)> = list
            .iter()
            .filter_map(|piece| match (&piece.entry, &piece.detail) {
                (Some(EntryBody::Action { label, state, .. }), Some(detail)) => Some((label.clone(), detail.tool.clone(), *state)),
                _ => None,
            })
            .collect();
        eprintln!("{}: asking before {ask_before:?}, actions as the list shows them: {shown:?}", case.harness);
        if !shown.iter().any(|(shown, raw, state)| shown == &label && raw.ends_with(&case.tool) && raw != shown && *state == pill_proto::transcript::ActionState::Done) {
            wrong.push(format!("{}: the call is not shown as done as {label:?}: {shown:?}", case.harness));
        }
        // Nobody is asked at the harness before a call of the hub's tool,
        // whatever the thread asks before: the hub decides each call.
        let asks = real.hub.seen(|seen| seen.asks(&thread));
        let own = real.node.log().matches("leave to call one of the hub's tools: given by the node").count();
        eprintln!("{}: asking before {ask_before:?}, asks that reached the hub: {}; leave the node gave by itself so far in this run: {own}", case.harness, asks.len());
        if !asks.is_empty() {
            let texts: Vec<Vec<&str>> = asks.iter().map(|(_, detail)| detail.questions.iter().map(|question| question.text.as_str()).collect()).collect();
            let kinds: Vec<AskKind> = asks.iter().map(|(_, detail)| detail.kind).collect();
            wrong.push(format!("{}: asking before {ask_before:?}, a person was asked before a call of the hub's tool: {kinds:?} {texts:?}", case.harness));
        }
        real.hub.end_thread(&thread).await;
        real.hub.seen(|seen| assert!(seen.faults.is_empty(), "{:?}", seen.faults));
    }
    real.finish();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// A thread whose harness must ask before it acts asks leave for a command
/// and is told no. The command is not run, the ask is closed with the no,
/// and the turn comes to its end.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
async fn a_real_harness_told_no_does_not_act() {
    let Some(real) = start("real-denied").await else { return };
    let mut wrong: Vec<String> = Vec::new();
    for case in &real.scenario.denied {
        let path = real.scratch.dir.join(format!("not-to-be-made-{}", real.hub.seen(|seen| seen.lists.len())));
        let text = case.text.replace("{path}", &path.to_string_lossy());
        let thread = real.hub.create_asking(&format!("Asks and is told no, on {}", case.harness), &case.harness, AskBefore::Everything).await;
        real.mark(&format!("{}: a turn that asks and is told no", case.harness));
        let sent = real.turn(&thread, &text).await;
        let Some((ask, asked)) = first_ask(&real, &thread).await else {
            let timeline = real.timeline(sent, &format!("denied-{}-asked-nothing", case.harness));
            wrong.push(format!("{}: it ran its turn to the end and asked nothing; the file is there: {}\n{timeline}", case.harness, path.exists()));
            continue;
        };
        eprintln!("{} asked {:?} after {:?}: {:?}", case.harness, asked.kind, sent.elapsed(), asked.questions);
        if asked.kind != AskKind::Approve {
            wrong.push(format!("{}: what it asked before a command is not marked as leave to act: {asked:?}", case.harness));
        }
        // Words that are none of its options never reach the harness: the
        // answer is refused with why, and the ask stays open.
        let off = asked.questions.iter().map(|question| AskAnswer { question: question.id.clone(), labels: vec!["Nope".into()] }).collect();
        let refused = real.hub.answer(&thread, &ask, off).await;
        eprintln!("{}: answered with words that are none of the options: ok {}, {:?}", case.harness, refused.ok, refused.error);
        if refused.ok || !refused.error.as_deref().is_some_and(|why| why.contains("none of the options")) {
            wrong.push(format!("{}: an answer that fits none of the options was not refused with why: {refused:?}", case.harness));
        }
        if !matches!(closed_with(&real, &thread, &ask), Some((AskState::Open, _))) {
            wrong.push(format!("{}: after the refused answer the ask is not open: {:?}", case.harness, closed_with(&real, &thread, &ask)));
        }
        real.say(&thread, &ask, &asked, "No").await;
        // Whatever it asks after that is told no as well.
        real.at_rest_saying("No", &thread, Duration::from_secs(4), LONG).await;

        let list = real.hub.seen(|seen| seen.list(&thread).to_vec());
        let timeline = real.timeline(sent, &format!("denied-{}", case.harness));
        eprintln!("--- {}: asks and is told no\n{timeline}", case.harness);
        assert_whole(&list);
        let said = reply(&list);
        eprintln!(
            "{}: told no, it said {said:?}; turns ended: {:?}; asks answered in all: {}; the file is there: {}",
            case.harness,
            real.hub.seen(|seen| seen.ended(&thread)),
            real.said.lock().unwrap().len(),
            path.exists()
        );
        if path.exists() {
            wrong.push(format!("{}: the command it was refused leave for was run", case.harness));
        }
        match closed_with(&real, &thread, &ask) {
            Some((AskState::Answered, labels)) if labels == ["No"] => {}
            other => wrong.push(format!("{}: the ask is not shown as answered with the no: {other:?}", case.harness)),
        }
        if real.hub.seen(|seen| seen.ended(&thread)).is_empty() {
            wrong.push(format!("{}: the turn did not end", case.harness));
        }
        if !said.contains(&case.expect) {
            wrong.push(format!("{}: the reply, {said:?}, does not hold {:?}", case.harness, case.expect));
        }
        real.hub.end_thread(&thread).await;
        real.hub.seen(|seen| assert!(seen.faults.is_empty(), "{:?}", seen.faults));
    }
    real.finish();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// A harness asks a question of its own, with options to choose from. The
/// hub is shown the options, answers with one, and the harness goes on with
/// that answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
async fn a_real_harness_asks_a_question_with_options_and_goes_on_with_the_answer() {
    let Some(real) = start("real-question").await else { return };
    let mut wrong: Vec<String> = Vec::new();
    for case in &real.scenario.questions {
        let thread = real.hub.create(&format!("Asks a question with options, on {}", case.harness), &case.harness).await;
        real.mark(&format!("{}: a turn that asks a question with options", case.harness));
        let sent = real.turn(&thread, &case.text).await;
        let Some((ask, asked)) = first_ask(&real, &thread).await else {
            let timeline = real.timeline(sent, &format!("question-{}-asked-nothing", case.harness));
            wrong.push(format!("{}: it ran its turn to the end and asked nothing\n{timeline}", case.harness));
            continue;
        };
        eprintln!("{} asked {:?} after {:?}: {:?}", case.harness, asked.kind, sent.elapsed(), asked.questions);
        if asked.kind != AskKind::Input {
            wrong.push(format!("{}: a question of its own is marked as leave to act: {asked:?}", case.harness));
        }
        let offered: Vec<String> = asked.questions.iter().flat_map(|question| question.options.clone()).collect();
        if !case.options.iter().all(|option| offered.contains(option)) {
            wrong.push(format!("{}: the options shown, {offered:?}, are not the ones it was told to give, {:?}", case.harness, case.options));
        }
        assert_eq!(real.hub.seen(|seen| seen.state(&thread)), Some(LiveState::Running));
        real.say(&thread, &ask, &asked, &case.pick).await;
        real.at_rest(&thread, Duration::from_secs(4), LONG).await;

        let list = real.hub.seen(|seen| seen.list(&thread).to_vec());
        let timeline = real.timeline(sent, &format!("question-{}", case.harness));
        eprintln!("--- {}: asks a question with options\n{timeline}", case.harness);
        assert_whole(&list);
        let said = reply(&list);
        eprintln!("{}: answered {:?}, it said {said:?}; turns ended: {:?}", case.harness, case.pick, real.hub.seen(|seen| seen.ended(&thread)));
        match closed_with(&real, &thread, &ask) {
            Some((AskState::Answered, labels)) if labels == [case.pick.clone()] => {}
            other => wrong.push(format!("{}: the ask is not shown as answered with what was chosen: {other:?}", case.harness)),
        }
        if !said.contains(&case.expect) {
            wrong.push(format!("{}: the reply, {said:?}, does not hold {:?}", case.harness, case.expect));
        }
        real.hub.end_thread(&thread).await;
        real.hub.seen(|seen| assert!(seen.faults.is_empty(), "{:?}", seen.faults));
    }
    real.finish();
    assert!(wrong.is_empty(), "{wrong:#?}");
}
