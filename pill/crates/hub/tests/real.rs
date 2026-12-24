//! A real turn from end to end.
//!
//! The hub's program with the gateway it keeps, a real node in the home
//! folder of the machine the test runs on, real harnesses, and real
//! accounts. A member's message goes in through the socket; the queue
//! admits the turn; the hub starts it on the node with a token of the
//! thread's own; the harness's model requests go to the gateway, which
//! asks the hub whose the token is and sends them on with the account's
//! key; the answer comes back into the thread's list piece by piece.
//!
//! Which harnesses, models and accounts is data: a scenario, in the file
//! `PILL_REAL` names. The accounts' key is a variable of the run, named by
//! the scenario. It goes into the hub's store on standard input and is
//! printed nowhere; neither is a thread's token.
//!
//! These tests make model requests, so each is run only when asked for:
//!
//! ```text
//! PILL_REAL=/path/to/scenario.json PILL_NODE_BIN=/path/to/pill-node \
//!   cargo test --test real -- --ignored --nocapture --test-threads=1
//! ```
//!
//! With `"dry": true` the scenario's accounts are expected to refuse, no
//! model is asked anything, and the one test that runs stops where the
//! gateway has recorded the harness's request.

mod common;

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use common::*;
use pill_proto::transcript::EntryBody;
use pill_proto::wire::{EntryFrame, TurnOutcome};
use serde::Deserialize;
use serde_json::{json, Value};

/// How long a real harness is given for one turn.
const A_TURN: Duration = Duration::from_secs(240);
/// How long a node is given to install a harness.
const AN_INSTALL: Duration = Duration::from_secs(600);

#[derive(Deserialize)]
struct Scenario {
    /// The variable of this run that holds the accounts' key.
    key_variable: String,
    /// The name the key is kept under in the hub's store.
    secret: String,
    /// Each as `model.add`, `account.add` and `harness.add` take it.
    #[serde(default)]
    models: Vec<Value>,
    accounts: Vec<Value>,
    harnesses: Vec<Value>,
    /// Where what was seen is written.
    out: PathBuf,
    /// The log of a forwarder in front of the accounts' address, where the
    /// run has one: a line of JSON for each request that reached it.
    #[serde(default)]
    tap_log: Option<PathBuf>,
    /// No model is to be asked anything.
    #[serde(default)]
    dry: bool,
    /// The commands a thread is offered as tools, where not all of them:
    /// as `PILL_HUB_TOOLS` takes them.
    #[serde(default)]
    tools: Option<String>,
    #[serde(default)]
    turns: Vec<Turn>,
    #[serde(default)]
    leave: Option<Turn>,
    #[serde(default)]
    long: Option<Long>,
    #[serde(default)]
    call: Option<Call>,
    #[serde(default)]
    past: Option<PastScenario>,
}

/// A session a harness keeps itself, gone on from through the hub.
#[derive(Clone, Deserialize)]
struct PastScenario {
    harness: String,
    /// The harness's own folder of sessions, as its settings name it.
    source: String,
    /// What the first thread is told to remember: `{word}` is a word made
    /// for this run.
    remember: String,
    /// What the thread that goes on from the session is asked.
    ask: String,
}

#[derive(Clone, Deserialize)]
struct Turn {
    harness: String,
    /// What the member says. `{path}` is a file in the test's own folder.
    text: String,
    /// Words the answer must hold.
    expect: String,
}

#[derive(Clone, Deserialize)]
struct Call {
    harness: String,
    /// It asks the harness to post a notice through the hub's tool.
    text: String,
    /// Words the notice must hold, and words the answer must hold.
    holds: String,
    expect: String,
}

#[derive(Clone, Deserialize)]
struct Long {
    harness: String,
    /// It asks for every number from 1 to `numbers`, each on its own line.
    text: String,
    numbers: u64,
}

struct Real {
    scenario: Scenario,
    client: Client,
    node: NodeProcess,
    hub: HubProcess,
    scratch: Scratch,
    began: Instant,
    seen: Vec<Value>,
    name: String,
}

fn scenario() -> Option<Scenario> {
    let Some(path) = std::env::var_os("PILL_REAL") else {
        eprintln!("PILL_REAL is not set: nothing to run");
        return None;
    };
    let text = std::fs::read_to_string(&path).expect("the scenario file");
    Some(serde_json::from_str(&text).expect("the scenario, as JSON"))
}

fn gateway_program() -> String {
    let path = match std::env::var_os("PILL_GATEWAY_BIN") {
        Some(path) => PathBuf::from(path),
        None => beside_hub("pill-gateway"),
    };
    assert!(path.exists(), "{}: no such program; build `pill-gateway`, or name it in PILL_GATEWAY_BIN", path.display());
    path.to_string_lossy().into_owned()
}

fn unix_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|since| since.as_millis() as i64).unwrap_or(0)
}

fn cut(text: &str, most: usize) -> String {
    let mut short: String = text.chars().take(most).collect();
    if short.len() < text.len() {
        short.push('…');
    }
    short
}

fn alive(pid: u64) -> bool {
    #[cfg(unix)]
    // SAFETY: signal 0 only asks whether the process is there.
    return unsafe { libc::kill(pid as i32, 0) == 0 };
    #[cfg(windows)]
    pill_hub::win_os::is_alive(pid as u32)
}

/// The gateway as the hub shows it, once it is linked.
fn linked(client: &mut Client, what: &str, wanted: impl Fn(&Value) -> bool) -> Value {
    wait(what, SOON, || {
        let view = client.get("gateway", json!({}));
        (view["process"]["link"]["connected"] == true && view["process"]["pid"].is_u64() && wanted(&view["process"])).then_some(view)
    })
}

fn requests_of(client: &mut Client, thread: &str) -> Vec<Value> {
    client.get("requests", json!({ "thread": thread })).as_array().cloned().unwrap_or_default()
}

/// One request's record, without what would only fill the line.
fn record_line(record: &Value) -> String {
    format!(
        "thread {} account {} model {} format {} status {} streamed {} in {} out {} first byte {} ms, whole {} ms, ended {}",
        record["thread"], record["account"], record["model"], record["format"], record["status"], record["streamed"],
        record["sizes"]["input"], record["sizes"]["output"], record["first_byte_ms"], record["total_ms"], record["ended"]
    )
}

/// One plain request to the gateway with a token, as a harness would make
/// one in the `messages` format. Returns the status.
fn ask_gateway(address: &str, token: &str, model: &str) -> u16 {
    let body = json!({ "model": model, "max_tokens": 1, "messages": [{ "role": "user", "content": "." }] }).to_string();
    let mut line = TcpStream::connect(address).expect("the gateway's address");
    line.set_read_timeout(Some(Duration::from_secs(30))).ok();
    let request = format!(
        "POST /v1/messages HTTP/1.1\r\nhost: {address}\r\nauthorization: Bearer {token}\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    line.write_all(request.as_bytes()).expect("the request is sent");
    let mut got = Vec::new();
    let mut buf = [0u8; 4096];
    while !got.windows(2).any(|pair| pair == b"\r\n") {
        match line.read(&mut buf) {
            Ok(n) if n > 0 => got.extend_from_slice(&buf[..n]),
            _ => break,
        }
    }
    String::from_utf8_lossy(&got).split(' ').nth(1).and_then(|status| status.parse().ok()).unwrap_or(0)
}

/// The requests that reached the accounts' address, as the forwarder in
/// front of it noted them.
fn tapped(scenario: &Scenario) -> Vec<Value> {
    let Some(path) = &scenario.tap_log else { return Vec::new() };
    let text = std::fs::read_to_string(path).unwrap_or_default();
    text.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()).filter(|row| row["method"] == "POST").collect()
}

/// What the agent said in a list, block by block.
fn said(list: &[EntryFrame]) -> String {
    joined(list).iter().filter_map(|line| line.strip_prefix("text:")).collect::<Vec<_>>().join("\n")
}

/// The pieces of a list that carry the agent's words.
fn text_pieces(list: &[EntryFrame]) -> usize {
    list.iter().filter(|piece| matches!(piece.entry, Some(EntryBody::Text { .. }))).count()
}

impl Real {
    /// A hub with its gateway, the accounts, models and harnesses of the
    /// scenario in its record, and a node in this machine's home folder
    /// that has every harness installed.
    fn start(name: &str) -> Option<Real> {
        let scenario = scenario()?;
        std::fs::create_dir_all(&scenario.out).expect("the folder for results");
        let key = std::env::var(&scenario.key_variable).unwrap_or_default();
        assert!(scenario.dry || !key.is_empty(), "the variable {} holds no key", scenario.key_variable);
        let began = Instant::now();
        let scratch = Scratch::new(&format!("real-{name}"));
        let mut env = vec![("PILL_HUB_GATEWAY", gateway_program()), ("PILL_HUB_TICK_MS", "200".to_owned())];
        if let Some(tools) = &scenario.tools {
            env.push(("PILL_HUB_TOOLS", tools.clone()));
        }
        let env: Vec<(&str, &str)> = env.iter().map(|(name, value)| (*name, value.as_str())).collect();
        let hub = HubProcess::start(&scratch.dir, &env);
        let mut client = hub.client();
        let gateway = linked(&mut client, "the gateway, linked", |process| process["starts"] == 1);
        eprintln!("[{name}] the hub started its gateway: pid {}, model requests at {}", gateway["process"]["pid"], gateway["process"]["address"]);

        // The accounts' key: into the hub's store on standard input.
        let put = hub.cli_with(&["secret", &scenario.secret], if key.is_empty() { "no-key-in-a-dry-run" } else { &key });
        assert_eq!(put["ok"], true, "the secret was not kept");
        for model in &scenario.models {
            client.done("model.add", model.clone());
        }
        for account in &scenario.accounts {
            client.done("account.add", account.clone());
        }
        for harness in &scenario.harnesses {
            client.done("harness.add", harness.clone());
        }
        let accounts: Vec<String> = scenario
            .accounts
            .iter()
            .map(|account| format!("{} ({}, at {})", account["name"], account["format"], account["address"]))
            .collect();
        eprintln!("[{name}] in the record: accounts {accounts:?}, key kept as secret {:?}", scenario.secret);

        let (id, node_key) = hub.pair("this machine");
        let node = NodeProcess::start_at_home(&scratch.dir, &hub.address(), &id, &node_key, &[]);
        wait("the node, welcomed", SOON, || {
            let nodes = client.get("nodes", json!({}));
            nodes["nodes"].as_array()?.iter().find(|row| row["id"] == id.as_str() && row["connected"] == true).map(|_| ())
        });
        // A harness the node has not installed is ordered by the hub.
        for harness in &scenario.harnesses {
            let wanted = harness["name"].as_str().expect("a harness's name").to_owned();
            let waited = Instant::now();
            let state = wait(&format!("{wanted}, installed on the node"), AN_INSTALL, || {
                let nodes = client.get("nodes", json!({}));
                let row = nodes["nodes"].as_array()?.iter().find(|row| row["id"] == id.as_str())?.clone();
                let state = row["carries"]["harnesses"].as_array()?.iter().find(|state| state["name"] == wanted.as_str())?.clone();
                (state["installed"] == true).then_some(state)
            });
            eprintln!("[{name}] the node carries {wanted}, version {} (waited {:?})", state["version"], waited.elapsed());
        }
        Some(Real { scenario, client, node, hub, scratch, began, seen: Vec::new(), name: name.to_owned() })
    }

    fn say(&mut self, hop: &str, what: String) {
        eprintln!("[{} +{:>6.2}s] {hop}: {what}", self.name, self.began.elapsed().as_secs_f64());
        self.seen.push(json!({ "at_ms": self.began.elapsed().as_millis() as u64, "hop": hop, "seen": what }));
    }

    /// A thread on a harness, in a project whose Hive asks as `asks_first`
    /// says: a member names no role himself.
    fn thread(&mut self, harness: &str, asks_first: &str, title: &str) -> String {
        // Its Hive runs what the thread's harness names as its default.
        let fields = json!({ "harness": harness, "asks_first": asks_first, "clear": ["model"] });
        let (project, _) = self.client.project_with(&format!("{title} ({asks_first})"), fields);
        self.client.created("thread.create", json!({ "title": title, "harness": harness, "project": project }))
    }

    /// The kinds of the record's events about a thread, in order.
    fn trail(&mut self, thread: &str) -> Vec<String> {
        self.client
            .events()
            .iter()
            .filter(|event| event["row"]["id"] == thread || event["data"]["thread"] == thread)
            .filter_map(|event| event["kind"].as_str().map(str::to_owned))
            .collect()
    }

    /// The thread's token as its node holds it now. Never printed.
    fn token_at_node(&self, thread: &str, within: Duration) -> String {
        wait("the thread's token, at its node", within, || kept_token(&self.node, thread))
    }

    fn model_of(&self, harness: &str) -> String {
        let row = self.scenario.harnesses.iter().find(|row| row["name"] == harness).expect("the harness, in the scenario");
        row["settings"]["models.default"].as_str().unwrap_or_default().to_owned()
    }

    fn write_out(&self) {
        let path = self.scenario.out.join(format!("{}.json", self.name));
        let _ = std::fs::write(&path, serde_json::to_vec_pretty(&self.seen).unwrap_or_default());
        // The logs go with the results, whether the test passed or not.
        for (from, to) in [("hub.log", "hub.log"), ("node.log", "node.log"), ("hub/gateway.log", "gateway.log")] {
            let _ = std::fs::copy(self.scratch.dir.join(from), self.scenario.out.join(format!("{}.{to}", self.name)));
        }
    }
}

impl Drop for Real {
    fn drop(&mut self) {
        self.write_out();
    }
}

#[test]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
fn a_members_message_is_answered_by_a_real_harness_through_the_gateway() {
    let Some(mut real) = Real::start("turns") else { return };
    let gateway = real.client.get("gateway", json!({}));
    let address = gateway["process"]["address"].as_str().expect("where model requests are taken").to_owned();
    let turns = real.scenario.turns.clone();
    assert!(!turns.is_empty(), "the scenario has no turn");
    for turn in turns {
        let harness = turn.harness.as_str();
        let asked_before = real.client.get("gateway", json!({}))["process"]["link"]["asked"].as_u64().unwrap_or(0);
        let tapped_before = tapped(&real.scenario).len();
        let thread = real.thread(harness, "nothing", &format!("A turn on {harness}"));

        // In through the socket, as the workspace's owner.
        let sent = real.client.done("thread.send", json!({ "thread": thread, "text": turn.text }));
        let kinds: Vec<&str> = sent["events"].as_array().map(|events| events.iter().filter_map(|event| event["kind"].as_str()).collect()).unwrap_or_default();
        real.say("socket", format!("{harness}: thread.send taken for thread {thread} at revision {}; its events: {kinds:?}", sent["revision"]));

        // The hub starts the turn on the node, with the thread's token.
        let token = real.token_at_node(&thread, SOON);
        let key = std::env::var(&real.scenario.key_variable).unwrap_or_default();
        assert!(token.len() >= 32 && token != key, "the thread's token is its own");
        let (row, hub) = real.client.thread(&thread);
        let good = real.client.get("thread", json!({ "thread": thread }))["token_good"].clone();
        let trail = real.trail(&thread);
        real.say("queue", format!("{harness}: the record's events about the thread: {trail:?}"));
        real.say(
            "node",
            format!(
                "{harness}: the node holds a token for the thread ({} characters, not the accounts' key); row state {}, on node {}, token good for model requests: {good}",
                token.len(),
                row["state"],
                hub["node"]
            ),
        );

        if real.scenario.dry {
            // No model is asked: the request reaches the gateway, the
            // gateway asks the hub and tries the account, which refuses.
            let records = wait("the request's record", A_TURN, || Some(requests_of(&mut real.client, &thread)).filter(|records| !records.is_empty()));
            let asked = real.client.get("gateway", json!({}))["process"]["link"]["asked"].as_u64().unwrap_or(0);
            real.say("gateway", format!("{harness}: the hub answered {} questions of the gateway; first record: {}", asked - asked_before, record_line(&records[0])));
            assert_eq!(records[0]["thread"], json!(thread));
            let _ = real.client.cmd("thread.interrupt", json!({ "thread": thread }));
            let hub = real.client.at_rest(&thread, 0, A_TURN);
            real.say("transcript", format!("{harness}: the turn was stopped; outcome {}", hub["outcome"]));
            continue;
        }

        // The answer, in the thread's list.
        let hub = real.client.at_rest(&thread, 0, A_TURN);
        let list = real.client.list(&thread);
        assert_whole(&list);
        let lines = joined(&list);
        let answer = said(&list);
        real.say(
            "transcript",
            format!(
                "{harness}: {} pieces in the list, {} of them the answer's words; outcome {}; it said {:?}",
                list.len(),
                text_pieces(&list),
                hub["outcome"],
                cut(&answer, 120)
            ),
        );
        assert_eq!(messages(&list), std::slice::from_ref(&turn.text), "the member's message is in the list once");
        assert_eq!(outcomes(&list), [TurnOutcome::Completed], "{lines:?}");
        assert!(answer.to_lowercase().contains(&turn.expect.to_lowercase()), "the answer holds {:?}: {answer:?}", turn.expect);

        // The gateway asked the hub whose the token is, and its record of
        // each request names the thread and the account.
        let records = wait("the requests' records", SOON, || Some(requests_of(&mut real.client, &thread)).filter(|records| !records.is_empty()));
        let asked = real.client.get("gateway", json!({}))["process"]["link"]["asked"].as_u64().unwrap_or(0);
        real.say("gateway", format!("{harness}: the hub answered {} questions of the gateway in this turn; {} request(s) recorded", asked - asked_before, records.len()));
        for record in &records {
            real.say("gateway", format!("{harness}: {}", record_line(record)));
            assert_eq!(record["thread"], json!(thread), "{record}");
            assert!(record["account"].is_string(), "the record names the account: {record}");
            assert!(!record.to_string().contains(&token), "a record holds no token");
        }
        assert!(records.iter().any(|record| record["status"] == 200), "{records:?}");
        let row = wait("the thread's account, in the record", SOON, || Some(real.client.thread(&thread).0).filter(|row| row["account"]["name"].is_string()));
        real.say("record", format!("{harness}: the thread's row names its account: {}", row["account"]));

        // At the accounts' address: the account's key, and no token.
        let reached = tapped(&real.scenario);
        if real.scenario.tap_log.is_some() {
            let new = &reached[tapped_before..];
            let lines: Vec<String> = new
                .iter()
                .map(|row| format!("{} model {} status {} came with {}, {} bytes back in {} chunks", row["path"], row["model"], row["status"], row["auth"], row["respBytes"], row["chunks"]))
                .collect();
            real.say("account", format!("{harness}: {} request(s) reached the accounts' address: {lines:?}", new.len()));
            assert!(!new.is_empty(), "no request reached the accounts' address");
            assert!(new.iter().all(|row| row["auth"] == "the accounts' key"), "every request came with the accounts' key");
        }

        // Between turns the token is refused, and nothing reaches the
        // account.
        let model = real.model_of(harness);
        wait("the token, no longer good", SOON, || (real.client.get("thread", json!({ "thread": thread }))["token_good"] == false).then_some(()));
        std::thread::sleep(Duration::from_millis(300));
        let before = tapped(&real.scenario).len();
        let status = wait("a refusal between turns", SOON, || Some(ask_gateway(&address, &token, &model)).filter(|status| *status == 401));
        let good = real.client.get("thread", json!({ "thread": thread }))["token_good"].clone();
        real.say(
            "between turns",
            format!(
                "{harness}: a request with the thread's token is answered {status}; token good: {good}; requests that reached the accounts' address meanwhile: {}",
                tapped(&real.scenario).len() - before
            ),
        );
        assert_eq!(tapped(&real.scenario).len(), before, "a refused request reaches no account");
        wait("the node lets the token go", SOON, || kept_token(&real.node, &thread).is_none().then_some(()));
        real.say("between turns", format!("{harness}: the node no longer holds the token"));
    }
}

#[test]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
fn a_real_harness_asks_leave_and_a_person_answers() {
    let Some(mut real) = Real::start("leave") else { return };
    if real.scenario.dry {
        return;
    }
    let Some(case) = real.scenario.leave.clone() else {
        eprintln!("the scenario has no turn that asks leave");
        return;
    };
    let harness = case.harness.as_str();
    let made = real.scratch.dir.join("made-with-leave");
    let thread = real.thread(harness, "everything", &format!("Leave on {harness}"));
    real.client.done("thread.send", json!({ "thread": thread, "text": case.text.replace("{path}", &made.to_string_lossy()) }));
    real.say("socket", format!("{harness}: thread.send taken for thread {thread}"));

    // What the harness asks is an ask of the record, for a person.
    let ask = wait("the harness's ask", A_TURN, || real.client.asks_of(&thread).into_iter().find(|ask| ask["state"] == "open"));
    let id = ask["id"].as_str().expect("the ask's id").to_owned();
    let part = ask["parts"][0]["id"].as_str().expect("the ask's first part").to_owned();
    real.say("ask", format!("{harness}: an open ask {id}: {}", cut(&ask.to_string(), 700)));
    assert!(!made.exists(), "nothing is done before leave is given");
    let (row, _) = real.client.thread(&thread);
    real.say("ask", format!("{harness}: while it waits the thread's row is {}", row["state"]));

    let answered = real.client.done("ask.answer", json!({ "ask": id, "part": part, "value": { "kind": "yes" } }));
    real.say("answer", format!("{harness}: the owner said yes to part {part} (revision {})", answered["revision"]));

    // Whatever else it asks before the turn ends is given leave too.
    let mut given = vec![id.clone()];
    let hub = wait("the turn's end", A_TURN, || {
        for more in real.client.asks_of(&thread) {
            let Some(other) = more["id"].as_str().filter(|other| more["state"] == "open" && !given.iter().any(|seen| seen == other)) else { continue };
            let part = more["parts"][0]["id"].as_str().unwrap_or("q1").to_owned();
            if real.client.cmd("ask.answer", json!({ "ask": other, "part": part, "value": { "kind": "yes" } })).is_ok() {
                eprintln!("[leave] another ask, {other}, was given leave: {}", cut(&more["title"].to_string(), 120));
                given.push(other.to_owned());
            }
        }
        let (row, hub) = real.client.thread(&thread);
        (row["state"] == "warm" && hub["turn_open"] == false && hub["ended_seq"].as_u64().unwrap_or(0) > 0).then_some(hub)
    });
    real.say("answer", format!("{harness}: asks given leave in this turn: {}", given.len()));
    let list = real.client.list(&thread);
    assert_whole(&list);
    let answer = said(&list);
    let row = real.client.ask_row(&id);
    real.say(
        "transcript",
        format!(
            "{harness}: outcome {}; the ask is {}; the file is there: {}; it said {:?}; the list block by block: {:?}",
            hub["outcome"],
            row["state"],
            made.exists(),
            cut(&answer, 120),
            joined(&list).iter().map(|line| cut(line, 60)).collect::<Vec<_>>()
        ),
    );
    assert_eq!(row["state"], "answered");
    assert!(made.exists(), "with leave, the command ran");
    assert_eq!(outcomes(&list), [TurnOutcome::Completed]);
    assert!(answer.to_lowercase().contains(&case.expect.to_lowercase()), "the answer holds {:?}: {answer:?}", case.expect);
    let records = requests_of(&mut real.client, &thread);
    for record in &records {
        real.say("gateway", format!("{harness}: {}", record_line(record)));
    }
    assert!(records.iter().all(|record| record["thread"] == json!(thread)), "{records:?}");
}

#[test]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
fn the_hub_is_killed_in_the_middle_of_an_answer_and_the_answer_arrives_whole() {
    let Some(mut real) = Real::start("restart") else { return };
    if real.scenario.dry {
        return;
    }
    let Some(case) = real.scenario.long.clone() else {
        eprintln!("the scenario has no long answer");
        return;
    };
    let harness = case.harness.as_str();
    let before = real.client.get("gateway", json!({}));
    let gateway_pid = before["process"]["pid"].as_u64().expect("the gateway's pid");
    let thread = real.thread(harness, "nothing", &format!("A long answer on {harness}"));
    real.client.done("thread.send", json!({ "thread": thread, "text": case.text }));
    real.say("socket", format!("{harness}: thread.send taken for thread {thread}"));

    // The answer is under way: some of its words are in the list.
    let early = wait("the first words of the answer", A_TURN, || {
        let list = real.client.list(&thread);
        assert!(outcomes(&list).is_empty(), "the turn ended before its answer was seen under way: {:?}", joined(&list));
        (text_pieces(&list) >= 2).then_some(list)
    });
    let arriving = real.client.get("thread", json!({ "thread": thread }))["arriving"].clone();
    real.say(
        "before",
        format!("{harness}: {} pieces in the list, {} of them the answer's words; the gateway says of the answer on its way: {arriving}", early.len(), text_pieces(&early)),
    );
    let killed_at = unix_ms();
    real.hub.kill();
    real.say("kill", format!("the hub was killed; the gateway (pid {gateway_pid}) is alive: {}", alive(gateway_pid)));
    assert!(alive(gateway_pid), "the gateway is not the hub's to end");
    real.hub.start_again();
    let back_at = unix_ms();
    let after = linked(&mut real.client, "the gateway, taken by the hub that came back", |process| process["adopted"] == true);
    real.say(
        "restart",
        format!("the hub is back {} ms after it was killed; it took the gateway it found: pid {}, adopted {}", back_at - killed_at, after["process"]["pid"], after["process"]["adopted"]),
    );
    assert_eq!(after["process"]["pid"].as_u64(), Some(gateway_pid));

    // The answer arrives whole.
    let hub = real.client.at_rest(&thread, 0, A_TURN);
    let list = real.client.list(&thread);
    assert_whole(&list);
    let answer = said(&list);
    let numbers: Vec<u64> = answer.split(|c: char| !c.is_ascii_digit()).filter_map(|word| word.parse().ok()).collect();
    real.say(
        "transcript",
        format!(
            "{harness}: outcome {}; {} pieces in the list ({} when the hub was killed), {} of them the answer's words; the numbers in the answer: {} of them, from {:?} to {:?}",
            hub["outcome"],
            list.len(),
            early.len(),
            text_pieces(&list),
            numbers.len(),
            numbers.first(),
            numbers.last()
        ),
    );
    assert_eq!(outcomes(&list), [TurnOutcome::Completed]);
    let wanted: Vec<u64> = (1..=case.numbers).collect();
    assert!(numbers.windows(wanted.len()).any(|run| run == wanted.as_slice()), "every number from 1 to {}, in order: {answer:?}", case.numbers);
    assert!(list.len() > early.len(), "pieces arrived after the hub came back");

    // The request that was under way spans the time the hub was away, and
    // is in the records once.
    let records = wait("the requests' records", SOON, || {
        Some(requests_of(&mut real.client, &thread)).filter(|records| records.iter().any(|record| record["streamed"] == true && record["status"] == 200))
    });
    for record in &records {
        let (at, whole) = (record["at"].as_i64().unwrap_or(0), record["total_ms"].as_i64().unwrap_or(0));
        real.say(
            "gateway",
            format!("{harness}: {}; began {} ms before the kill, ended {} ms after the hub was back", record_line(record), killed_at - at, at + whole - back_at),
        );
        assert_eq!(record["thread"], json!(thread), "{record}");
    }
    let spanned = records.iter().any(|record| {
        let (at, whole) = (record["at"].as_i64().unwrap_or(0), record["total_ms"].as_i64().unwrap_or(0));
        at <= killed_at && at + whole >= killed_at
    });
    assert!(spanned, "a request was under way when the hub was killed: {records:?}");
    let mut ids: Vec<&str> = records.iter().filter_map(|record| record["id"].as_str()).collect();
    let all = ids.len();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), all, "each request is in the records once");
}

#[test]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
fn a_real_harness_calls_one_of_the_hubs_tools() {
    let Some(mut real) = Real::start("call") else { return };
    if real.scenario.dry {
        return;
    }
    let Some(case) = real.scenario.call.clone() else {
        eprintln!("the scenario has no turn that calls a tool");
        return;
    };
    let harness = case.harness.as_str();
    let offered = real.client.get("tools", json!({}));
    real.say("tools", format!("the hub offers a thread {} tool(s), {} bytes as sent", offered["tools"], offered["bytes"]));
    let thread = real.thread(harness, "nothing", &format!("A tool call on {harness}"));
    real.client.done("thread.send", json!({ "thread": thread, "text": case.text }));
    real.say("socket", format!("{harness}: thread.send taken for thread {thread}"));

    let hub = real.client.at_rest(&thread, 0, A_TURN);
    let list = real.client.list(&thread);
    assert_whole(&list);
    let answer = said(&list);
    let rows = real.client.get("rows", json!({ "kind": "notice" })).as_array().cloned().unwrap_or_default();
    let notices: Vec<Value> = rows.into_iter().map(|row| row["row"].clone()).filter(|notice| notice["from"] == json!({ "kind": "thread", "thread": thread })).collect();
    real.say(
        "transcript",
        format!(
            "{harness}: outcome {}; it said {:?}; notices from the thread in the record: {:?}; the list block by block: {:?}",
            hub["outcome"],
            cut(&answer, 120),
            notices.iter().map(|notice| notice["text"].clone()).collect::<Vec<_>>(),
            joined(&list).iter().map(|line| cut(line, 60)).collect::<Vec<_>>()
        ),
    );
    assert_eq!(outcomes(&list), [TurnOutcome::Completed]);
    assert_eq!(notices.len(), 1, "the harness's call is the thread's command, done once");
    assert!(notices[0]["text"].as_str().unwrap_or_default().contains(&case.holds), "{}", notices[0]);
    assert!(answer.to_lowercase().contains(&case.expect.to_lowercase()), "the answer holds {:?}: {answer:?}", case.expect);
    for record in &requests_of(&mut real.client, &thread) {
        real.say("gateway", format!("{harness}: {}", record_line(record)));
    }
}

/// The SHA-256 of a file, in hex.
fn digest_of(path: &std::path::Path) -> String {
    use sha2::{Digest, Sha256};
    let bytes = std::fs::read(path).unwrap_or_default();
    Sha256::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

#[test]
#[ignore = "makes model requests: set PILL_REAL and ask for it"]
fn a_past_session_is_found_and_read_through_the_hub_and_never_continued() {
    let Some(mut real) = Real::start("past") else { return };
    let Some(past) = real.scenario.past.clone() else {
        eprintln!("the scenario names no past session to go on from");
        return;
    };
    let nodes = real.client.get("nodes", json!({}));
    let node = nodes["nodes"][0]["id"].as_str().expect("the node").to_owned();
    let word = format!("quoll{}", unix_ms() % 100_000);

    // A session the harness keeps itself: a thread told a word, whose
    // processes are then ended so the harness has written it whole.
    let thread = real.thread(&past.harness, "nothing", "Remember a word");
    real.client.done("thread.send", json!({ "thread": thread, "text": past.remember.replace("{word}", &word) }));
    let rest = real.client.at_rest(&thread, 0, A_TURN);
    let list = real.client.list(&thread);
    real.say("first", format!("{}: outcome {}; it said {:?}", past.harness, rest["outcome"], cut(&said(&list), 60)));
    real.client.done("thread.archive", json!({ "thread": thread }));

    // The harness's own folder, added in the record: the hub tells the
    // node to read it, and the record's row says how that goes.
    let added = Instant::now();
    real.client.done("source.add", json!({ "node": node, "path": past.source, "format": { "kind": "harness", "harness": past.harness } }));
    let key = format!("{node}:{}", past.source);
    let source = wait("the folder, read", Duration::from_secs(120), || {
        let row = real.client.get("row", json!({ "kind": "source", "id": key }))["row"].clone();
        (row["state"]["kind"] == "ready").then_some(row)
    });
    real.say("source", format!("{} ready {:?} after it was added: {} sessions, {} indexed", past.source, added.elapsed(), source["sessions"], source["indexed"]));

    // Found by a word of its first message.
    let found = wait("the session, found by its word", Duration::from_secs(60), || {
        let found = real.client.get("sessions", json!({ "words": word, "node": node }));
        found.as_array()?.first().cloned()
    });
    let session = found["id"].as_str().expect("the session's id").to_owned();
    real.say("found", format!("session {session}: title {:?}, first message {:?}", cut(found["title"].as_str().unwrap_or_default(), 60), cut(found["first"].as_str().unwrap_or_default(), 80)));
    let home = std::env::var("HOME").unwrap_or_default();
    let file = std::path::PathBuf::from(past.source.replacen('~', &home, 1)).join(found["path"].as_str().unwrap_or_default());
    // The first thread's harness may still be writing its last lines as it
    // exits after the archive: the file is taken as it is once it has been
    // still for three seconds.
    let still = Instant::now();
    let mut last = digest_of(&file);
    let mut since = Instant::now();
    while since.elapsed() < Duration::from_secs(3) && still.elapsed() < Duration::from_secs(60) {
        std::thread::sleep(Duration::from_millis(250));
        let now = digest_of(&file);
        if now != last {
            last = now;
            since = Instant::now();
        }
    }
    real.say("original", format!("the session's own file still after {:?}", still.elapsed()));
    let before = digest_of(&file);

    // Read in pages, from the node.
    let page = real.client.get("session", json!({ "node": node, "source": past.source, "session": session, "from": 0, "limit": 50 }));
    let entries = page["entries"].as_array().cloned().unwrap_or_default();
    let holds = entries.iter().any(|entry| entry.to_string().contains(&word));
    real.say("read", format!("{} entries on the first page, next {}; the word is among them: {holds}", entries.len(), page["next"]));
    assert!(holds, "{page}");

    // Memory only: an imported session is never continued into a thread,
    // and its own file is only read.
    let refused = real.client.ask(json!({ "do": "continue", "node": node, "source": past.source, "session": session, "text": past.ask }));
    real.say("continue", format!("refused: {}", refused["error"]));
    assert_eq!(refused["ok"], false, "{refused}");
    let after = digest_of(&file);
    assert_eq!(before, after, "the session's own file is only read");
}
