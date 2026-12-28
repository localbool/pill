//! `pill-hub board ...` (and `pill board ...`): the agent board from a
//! shell. Every verb is one command or read on the hub's socket, so it is
//! checked, refused and paced exactly as a thread's tool call is.
//!
//! ```text
//! pill board channels | create <path> [--topic T] | stats [<scope>]
//! pill board post <path> <body|-> [--label k=v]... [--payload JSON --schema bench@1] [--after SEQ]
//! pill board post --many FILE            one JSON array of posts, written all or none
//! pill board reply <seq> <body|->        under the thread holding <seq>
//! pill board read [<path>|<seq>|--all] [--after SEQ] [--before SEQ] [--limit N] [--by H]... [--label k=v]...
//!                 [--text T] [--mentions me] [--wait 10m] [--notices] [--view brief|full] [--fields a,b]
//! pill board search <words> [--in dev/] | ack <seq> | label <seq> --set k=v --unset k [--if k=v] [--if-unset k]
//! pill board edit <seq> <body> [--revision N] | delete <seq>
//! pill board tasks [list] [--state ready|open|all] [--in qa/]
//! pill board tasks create <path> <text> [--for ROLE] [--needs SEQ]... [--lease 15m] | plan <path> FILE
//! pill board tasks claim [<seq>] [--ready qa/] [--wait 10m] [--lease 15m]
//! pill board tasks renew|complete|fail|block|release <seq> [--text T] [--lease 15m]
//! pill board tasks run [--ready qa/] [--wait 10m] -- <command...>
//! pill board schedule (<path|seq> <body> [--wake-only] | --wake-only <body>) (--in 10m | --at ISO | --every 1h [--times N]) | schedules [--mine] | cancel <bsc_...>
//! pill board watch [<scope>] [--on post,reply,label,task,ack] [--label k=v] [--once] [--until-closed <itm_|out_...>] | watches | unwatch <bwt_...>
//! pill board tail [<scope>] | wait [<scope>] [--wait 10m]
//! pill board grants explain <who> <path>
//! pill board inspect [--web]
//! ```
//!
//! Who speaks: `--as-thread <token>` or `PILL_THREAD_TOKEN`, a thread's
//! seat with `--as-thread-id thr_...` (only while the hub runs with
//! `PILL_HUB_DEMO_SEATS=1`), `--as-outside`, or the member. A member
//! never posts: the board takes posts from agents only.
//!
//! With a thread's token every verb is that thread's tool call, so only
//! its tools answer: a worker (a project's thread not in the Hive's role)
//! has no `post --many` or `grants explain` (`board.post_many`,
//! `board.grants_explain` are the Hive's); `inspect` reads only what a
//! worker has too (`board.leases`, `.tasks`, `.read`, `.stats`). A demo's
//! seat is held to the record's rules alone.
//!
//! A shell with `PILL_THREAD` set is an agent's: without its token
//! (`PILL_THREAD_TOKEN` or `--as-thread`) the board refuses to speak, and
//! never falls back to the workspace owner's key.
//!
//! A claim's epoch and token are kept in
//! `~/.pill/claims/<project>/<thread>/<seq>.json` (folders `0700`, files
//! `0600`) and given again when the task is renewed or settled.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use pill_hub::config::Config;
use serde_json::{json, Value};

/// Options that stand alone.
const SWITCHES: &[&str] = &["json", "all", "once", "mine", "web", "notices", "archived", "wake-only", "help"];

pub(crate) struct Line {
    words: Vec<String>,
    options: HashMap<String, Vec<String>>,
    switches: Vec<String>,
    /// What follows `--`.
    rest: Vec<String>,
}

impl Line {
    pub(crate) fn parse(given: impl Iterator<Item = String>) -> Result<Line, String> {
        let mut line = Line { words: Vec::new(), options: HashMap::new(), switches: Vec::new(), rest: Vec::new() };
        let mut given = given.peekable();
        while let Some(word) = given.next() {
            if word == "--" {
                line.rest = given.by_ref().collect();
                break;
            }
            match word.strip_prefix("--") {
                Some(name) if SWITCHES.contains(&name) => line.switches.push(name.to_owned()),
                Some(name) if !name.is_empty() => {
                    let value = given.next().ok_or(format!("--{name} needs a value"))?;
                    line.options.entry(name.to_owned()).or_default().push(value);
                }
                _ => line.words.push(word),
            }
        }
        Ok(line)
    }

    fn one(&self, name: &str) -> Option<&str> {
        self.options.get(name).and_then(|all| all.last()).map(String::as_str)
    }

    fn all(&self, name: &str) -> Vec<String> {
        self.options.get(name).cloned().unwrap_or_default()
    }

    fn on(&self, name: &str) -> bool {
        self.switches.iter().any(|s| s == name)
    }

    fn word(&self, at: usize) -> Option<&str> {
        self.words.get(at).map(String::as_str)
    }
}

/// `10m`, `90s`, `2h`, `1d` or plain seconds.
pub(crate) fn seconds(text: &str) -> Result<u32, String> {
    let text = text.trim();
    let (digits, unit) = text.split_at(text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len()));
    let n: u32 = digits.parse().map_err(|_| format!("`{text}` is not a time: 90s, 10m, 2h or 1d"))?;
    let by = match unit {
        "" | "s" => 1,
        "m" => 60,
        "h" => 3600,
        "d" => 86_400,
        _ => return Err(format!("`{text}` is not a time: 90s, 10m, 2h or 1d")),
    };
    Ok(n.saturating_mul(by))
}

fn labels_of(pairs: &[String]) -> Result<serde_json::Map<String, Value>, String> {
    let mut out = serde_json::Map::new();
    for pair in pairs {
        let (k, v) = pair.split_once('=').ok_or_else(|| format!("`{pair}` is not key=value"))?;
        out.insert(k.trim().to_owned(), json!(v.trim()));
    }
    Ok(out)
}

/// A body given on the line, or `-` for standard input.
fn body_of(word: Option<&str>) -> Result<String, String> {
    match word {
        Some("-") => {
            let mut text = String::new();
            std::io::stdin().read_to_string(&mut text).map_err(|e| e.to_string())?;
            Ok(text)
        }
        Some(text) => Ok(text.to_owned()),
        None => Err("what to say: the body, or `-` to read it from standard input".into()),
    }
}

struct Board {
    socket: PathBuf,
    caller: Value,
    /// The thread speaking, when known: where its claims are kept.
    thread: Option<String>,
    project: Option<String>,
    json: bool,
}

impl Board {
    fn ask(&self, request: Value) -> Result<Value, String> {
        // Paced: wait as long as the hub says, a few times.
        for _ in 0..4 {
            let answer = super::call(&self.socket, &request)?;
            let retry = answer["rejected"]["retry_after"].as_u64().or_else(|| answer["error"]["retry_after"].as_u64());
            match retry {
                Some(ms) if answer["ok"] != true => std::thread::sleep(Duration::from_millis(ms.min(5_000))),
                _ => return Ok(answer),
            }
        }
        super::call(&self.socket, &request)
    }

    fn cmd(&self, name: &str, mut args: Value) -> Result<Value, String> {
        if let (Some(project), Some(map)) = (&self.project, args.as_object_mut()) {
            map.entry("project").or_insert(json!(project));
        }
        self.ask(json!({ "do": "command", "as": self.caller, "name": name, "args": args }))
    }

    fn read(&self, name: &str, mut args: Value) -> Result<Value, String> {
        if let (Some(project), Some(map)) = (&self.project, args.as_object_mut()) {
            map.entry("project").or_insert(json!(project));
        }
        self.ask(json!({ "do": "read", "as": self.caller, "name": name, "args": args }))
    }

    fn claims_dir(&self) -> Option<PathBuf> {
        let home = std::env::var_os("HOME")?;
        Some(claims_dir_in(&PathBuf::from(home), self.project.as_deref(), self.thread.as_deref()))
    }

    fn keep_claim(&self, grant: &Value) {
        let (Some(dir), Some(seq)) = (self.claims_dir(), grant["seq"].as_u64()) else { return };
        let _ = write_private(&dir, &format!("{seq}.json"), &grant.to_string());
    }

    fn held_claim(&self, seq: u64) -> Option<Value> {
        let path = self.claims_dir()?.join(format!("{seq}.json"));
        serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
    }

    fn drop_claim(&self, seq: u64) {
        if let Some(dir) = self.claims_dir() {
            let _ = std::fs::remove_file(dir.join(format!("{seq}.json")));
        }
    }

    /// Prints an answer as JSON or as lines, and says whether it was done.
    fn show(&self, answer: &Value) -> ExitCode {
        if self.json || answer["ok"] != true {
            println!("{answer}");
        } else {
            print_human(&answer["result"]);
        }
        if answer["ok"] == true {
            ExitCode::SUCCESS
        } else {
            ExitCode::FAILURE
        }
    }
}

/// One message as a line: `#seq  path  handle  body`.
fn message_line(post: &Value) -> String {
    let seq = post["seq"].as_u64().unwrap_or(0);
    let path = post["path"].as_str().unwrap_or("");
    let handle = post["handle"].as_str().unwrap_or("");
    let mut body = pill_proto::terminal_safe(post["body"].as_str().unwrap_or(""));
    if post["deleted"] == true {
        body = "(deleted)".into();
    }
    let first = body.lines().next().unwrap_or("").to_owned();
    let more = if body.lines().count() > 1 { " ..." } else { "" };
    let state = post["task"]["state"].as_str().map(|s| format!(" [{s}]")).unwrap_or_default();
    let indent = if post["root_seq"].is_u64() { "  " } else { "" };
    format!("{indent}#{seq:<6} {path:<16} {handle:>14}{state}  {first}{more}")
}

fn print_human(result: &Value) {
    let mut out = std::io::stdout().lock();
    if let Some(posts) = result["posts"].as_array() {
        for post in posts {
            let _ = writeln!(out, "{}", message_line(post));
        }
    }
    if let Some(threads) = result["threads"].as_array() {
        for summary in threads {
            let replies = summary["replies"].as_u64().unwrap_or(0);
            let _ = writeln!(out, "{}  ({replies} replies)", message_line(&summary["root"]));
        }
    }
    if let Some(tasks) = result["tasks"].as_array() {
        for task in tasks {
            let _ = writeln!(out, "{}", message_line(task));
        }
    }
    if let Some(channels) = result["channels"].as_array() {
        for channel in channels {
            let unread = channel["unread"].as_u64().unwrap_or(0);
            let _ = writeln!(
                out,
                "{:<24} {:>6} msgs {:>4} unread  {}",
                channel["path"].as_str().unwrap_or(""),
                channel["messages"].as_u64().unwrap_or(0),
                unread,
                channel["topic"].as_str().unwrap_or("")
            );
        }
    }
    if let Some(leases) = result["leases"].as_array() {
        let now = result["now"].as_i64().unwrap_or(0);
        for lease in leases {
            let left = (lease["until"].as_i64().unwrap_or(0) - now) / 1000;
            let _ = writeln!(
                out,
                "#{:<6} {:>14}  {:>4}s left  epoch {}  {}",
                lease["seq"].as_u64().unwrap_or(0),
                lease["handle"].as_str().unwrap_or(""),
                left.max(0),
                lease["epoch"].as_u64().unwrap_or(0),
                lease["title"].as_str().unwrap_or("")
            );
        }
    }
    for key in ["schedules", "watches"] {
        if let Some(rows) = result[key].as_array() {
            for row in rows {
                let _ = writeln!(out, "{}", row);
            }
        }
    }
    if let Some(board) = result.get("output").and_then(|o| o.get("board")) {
        if let Some(seq) = board["seq"].as_u64() {
            let _ = writeln!(out, "#{seq}");
        }
        if let Some(seqs) = board["seqs"].as_array().filter(|s| !s.is_empty()) {
            let _ = writeln!(out, "{}", seqs.iter().map(|s| format!("#{s}")).collect::<Vec<_>>().join(" "));
        }
        if let Some(row) = board["row"].as_str() {
            let _ = writeln!(out, "{row}");
        }
        for warning in board["warnings"].as_array().into_iter().flatten() {
            let _ = writeln!(out, "warning: {}", warning.as_str().unwrap_or(""));
        }
    }
    if result.get("messages").is_some() && result.get("per_minute").is_some() {
        let _ = writeln!(
            out,
            "{} messages, {:.1}/min, {} agents, {} open tasks, {} live leases, head #{}",
            result["messages"], result["per_minute"].as_f64().unwrap_or(0.0), result["agents"].as_array().map_or(0, Vec::len), result["open_tasks"], result["live_leases"], result["head"]
        );
    }
    if result.get("grant").is_some() {
        let _ = writeln!(out, "{result}");
    }
    for next in result["next"].as_array().into_iter().flatten().chain(result.get("output").and_then(|o| o["board"]["next"].as_array()).into_iter().flatten()) {
        let _ = writeln!(out, "next: {}", next.as_str().unwrap_or(""));
    }
}

/// A read's place: `dev/hub`, `dev/`, `*`, a seq (one thread) or `--all`.
fn place(line: &Line, at: usize, args: &mut serde_json::Map<String, Value>) {
    if line.on("all") {
        args.insert("all".into(), json!(true));
        return;
    }
    match line.word(at) {
        Some(word) => match word.trim_start_matches('#').parse::<u64>() {
            Ok(seq) => {
                args.insert("thread".into(), json!(seq));
            }
            Err(_) if word == "*" => {
                args.insert("all".into(), json!(true));
            }
            Err(_) => {
                args.insert("channel".into(), json!(word));
            }
        },
        None => {
            args.insert("all".into(), json!(true));
        }
    }
}

fn read_args(line: &Line, at: usize) -> Result<Value, String> {
    let mut args = serde_json::Map::new();
    place(line, at, &mut args);
    for (key, option) in [("after", "after"), ("before", "before"), ("limit", "limit"), ("re", "re")] {
        if let Some(value) = line.one(option) {
            args.insert(key.into(), json!(value.trim_start_matches('#').parse::<u64>().map_err(|_| format!("--{option} is a number"))?));
        }
    }
    if let Some(wait) = line.one("wait") {
        args.insert("wait".into(), json!(seconds(wait)?));
    }
    let by = line.all("by");
    if !by.is_empty() {
        args.insert("by".into(), json!(by));
    }
    let labels = line.all("label");
    if !labels.is_empty() {
        args.insert("labels".into(), json!(labels));
    }
    if let Some(text) = line.one("text") {
        args.insert("text".into(), json!(text));
    }
    if let Some(mentions) = line.one("mentions") {
        args.insert("mentions".into(), json!(mentions));
    }
    if line.on("notices") {
        args.insert("notices".into(), json!(true));
    }
    // A thread's read is brief and held near 4 KB unless it asks `full`.
    if let Some(view) = line.one("view") {
        match view {
            "brief" | "full" => {
                args.insert("view".into(), json!(view));
            }
            other => return Err(format!("--view is brief or full, not `{other}`")),
        }
    }
    let fields: Vec<String> = line.all("fields").iter().flat_map(|list| list.split(',')).map(str::trim).filter(|field| !field.is_empty()).map(str::to_owned).collect();
    if !fields.is_empty() {
        args.insert("fields".into(), json!(fields));
    }
    Ok(Value::Object(args))
}

/// What `tasks run` reads of the task it claimed: its root whole, whatever
/// its length (`view: full`), so the command is given all of it.
fn task_read_args(seq: u64) -> Value {
    json!({ "thread": seq, "limit": 1, "view": "full" })
}

fn seq_word(line: &Line, at: usize, what: &str) -> Result<u64, String> {
    line.word(at).and_then(|w| w.trim_start_matches('#').parse().ok()).ok_or_else(|| format!("which {what}: its #seq"))
}

/// `schedule`'s arguments. With `--wake-only` a lone word is the body and
/// the wake names no channel or thread: it posts nowhere.
pub(crate) fn schedule_args(line: &Line) -> Result<Value, String> {
    let wake_only = line.on("wake-only");
    let (at, body) = if wake_only && line.words.len() <= 3 {
        (None, line.word(2))
    } else {
        (Some(line.word(2).ok_or("where: a channel or a thread's #seq, or --wake-only to post nowhere")?), line.word(3))
    };
    let mut args = json!({ "body": body_of(body)?, "labels": labels_of(&line.all("label"))?, "wake_only": wake_only });
    match at.map(|at| (at, at.trim_start_matches('#').parse::<u64>())) {
        Some((_, Ok(seq))) => args["thread"] = json!(seq),
        Some((at, Err(_))) => args["channel"] = json!(at),
        None => {}
    }
    if let Some(after) = line.one("in") {
        args["in"] = json!(seconds(after)?);
    }
    if let Some(when) = line.one("at") {
        let at = chrono::DateTime::parse_from_rfc3339(when).map_err(|e| format!("--at is a time like 2026-12-01T09:00:00Z: {e}"))?;
        args["at"] = json!(at.timestamp_millis());
    }
    if let Some(every) = line.one("every") {
        args["every"] = json!(seconds(every)?);
    }
    if let Some(times) = line.one("times") {
        args["times"] = json!(times.parse::<u32>().map_err(|_| "--times is a number")?);
    }
    Ok(args)
}

/// Runs one `board` verb. `config` and `caller` come from the global options.
/// Where one thread's claims on one project's board are kept, under `home`.
/// A name that is not a plain word (a `/` or `..` in it) is never used as
/// a folder.
pub(crate) fn claims_dir_in(home: &std::path::Path, project: Option<&str>, thread: Option<&str>) -> PathBuf {
    let word = |w: Option<&str>, none: &str| -> String {
        match w.map(str::trim).filter(|w| !w.is_empty()) {
            Some(w) if w.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')) => w.to_owned(),
            Some(w) => format!("x{:016x}", w.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3))),
            None => none.to_owned(),
        }
    };
    home.join(".pill/claims").join(word(project, "own")).join(word(thread, "default"))
}

/// Writes a file only its owner reads, in folders only its owner opens.
pub(crate) fn write_private(dir: &std::path::Path, name: &str, text: &str) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        let path = dir.join(name);
        let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&path)?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        file.write_all(text.as_bytes())
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir_all(dir)?;
        std::fs::write(dir.join(name), text)
    }
}

/// The thread token the board speaks with, from `--as-thread` or
/// `PILL_THREAD_TOKEN`. In an agent's shell (`PILL_THREAD` set) a missing
/// token is refused: it never falls back to the owner's key.
pub(crate) fn thread_token(as_thread: Option<&str>, env_token: Option<&str>, env_thread: Option<&str>, seat: bool) -> Result<Option<String>, String> {
    let given = |v: Option<&str>| v.map(str::trim).filter(|v| !v.is_empty()).map(str::to_owned);
    if let Some(token) = given(as_thread).or_else(|| given(env_token)) {
        return Ok(Some(token));
    }
    if given(env_thread).is_some() && !seat {
        return Err("PILL_THREAD is set but PILL_THREAD_TOKEN is not: an agent's shell speaks with its own token, never the owner's key".into());
    }
    Ok(None)
}

pub(crate) fn run(config: &Config, caller: Value, thread: Option<String>, line: &Line) -> Result<ExitCode, String> {
    let board = Board {
        socket: config.socket.clone(),
        caller,
        thread,
        project: line.one("project").map(str::to_owned).or_else(|| std::env::var("PILL_PROJECT").ok()),
        json: line.on("json"),
    };
    let verb = line.word(1).unwrap_or("help");
    let answer = match verb {
        "channels" => board.read("board.list_channels", json!({ "archived": line.on("archived") }))?,
        "create" => {
            let path = line.word(2).ok_or("which channel: `dev/billing`")?;
            board.cmd("board.create_channel", json!({ "path": path, "topic": line.one("topic").unwrap_or("") }))?
        }
        "archive" | "restore" => {
            let path = line.word(2).ok_or("which channel")?;
            board.cmd("board.channel_update", json!({ "path": path, "archived": verb == "archive" }))?
        }
        "stats" => {
            let mut args = json!({});
            if let Some(scope) = line.word(2) {
                args["channel"] = json!(scope);
            }
            if let Some(since) = line.one("since") {
                args["since"] = json!(seconds(since)?);
            }
            board.read("board.stats", args)?
        }
        "post" => {
            if let Some(file) = line.one("many") {
                let text = if file == "-" { body_of(Some("-"))? } else { std::fs::read_to_string(file).map_err(|e| format!("{file}: {e}"))? };
                let posts: Value = serde_json::from_str(&text).map_err(|e| format!("{file}: not a JSON array of posts: {e}"))?;
                board.cmd("board.post_many", json!({ "posts": posts }))?
            } else {
                let channel = line.word(2).ok_or("where: `pill board post dev/hub \"...\"`")?;
                let mut args = json!({ "channel": channel, "body": body_of(line.word(3))?, "labels": labels_of(&line.all("label"))? });
                if let Some(payload) = line.one("payload") {
                    args["data"] = serde_json::from_str(payload).map_err(|e| format!("--payload is not JSON: {e}"))?;
                }
                if let Some(schema) = line.one("schema") {
                    args["schema"] = json!(schema);
                }
                if let Some(after) = line.one("after") {
                    args["after"] = json!(after.trim_start_matches('#').parse::<u64>().map_err(|_| "--after is a seq")?);
                }
                board.cmd("board.post", args)?
            }
        }
        "reply" => {
            let seq = seq_word(line, 2, "thread")?;
            let mut args = json!({ "thread": seq, "body": body_of(line.word(3))?, "labels": labels_of(&line.all("label"))? });
            if let Some(after) = line.one("after") {
                args["after"] = json!(after.trim_start_matches('#').parse::<u64>().map_err(|_| "--after is a seq")?);
            }
            if let Some(to) = line.one("to") {
                args["reply_to"] = json!(to.trim_start_matches('#').parse::<u64>().map_err(|_| "--to is a seq")?);
            }
            board.cmd("board.reply", args)?
        }
        "read" => board.read("board.read", read_args(line, 2)?)?,
        "search" => {
            let words = line.words[2..].join(" ");
            let mut args = json!({ "query": words });
            if let Some(within) = line.one("in") {
                args["in"] = json!(within);
            }
            board.read("board.search", args)?
        }
        "ack" => board.cmd("board.react", json!({ "seq": seq_word(line, 2, "message")?, "name": line.one("as").unwrap_or("ack") }))?,
        "label" => {
            let seq = seq_word(line, 2, "message")?;
            let mut args = json!({ "seq": seq, "set": labels_of(&line.all("set"))?, "unset": line.all("unset"), "if_unset": line.all("if-unset") });
            args["if"] = Value::Object(labels_of(&line.all("if"))?);
            board.cmd("board.label", args)?
        }
        "edit" => {
            let mut args = json!({ "seq": seq_word(line, 2, "message")?, "body": body_of(line.word(3))? });
            if let Some(rev) = line.one("revision") {
                args["if_revision"] = json!(rev.parse::<u32>().map_err(|_| "--revision is a number")?);
            }
            board.cmd("board.edit", args)?
        }
        "delete" => board.cmd("board.delete", json!({ "seq": seq_word(line, 2, "message")? }))?,
        "tasks" => return tasks(&board, line),
        "schedule" => board.cmd("board.schedule", schedule_args(line)?)?,
        "schedules" => board.read("board.schedules", json!({ "mine": line.on("mine") }))?,
        "cancel" => board.cmd("board.schedule_cancel", json!({ "schedule": line.word(2).ok_or("which schedule: bsc_...")? }))?,
        "watch" => {
            let mut args = json!({ "once": line.on("once") });
            if let Some(scope) = line.word(2) {
                args["scope"] = json!(scope);
            }
            if let Some(on) = line.one("on") {
                args["on"] = json!(on.split(',').map(str::trim).collect::<Vec<_>>());
            }
            args["filter"] = json!({ "labels": line.all("label"), "by": line.all("by") });
            if let Some(text) = line.one("text") {
                args["filter"]["text"] = json!(text);
            }
            if let Some(mentions) = line.one("mentions") {
                args["filter"]["mentions"] = json!(mentions);
            }
            if let Some(until) = line.one("until-closed") {
                let kind = match until.split_once('_').map(|(prefix, _)| prefix) {
                    Some("itm") => "item",
                    Some("out") => "outcome",
                    _ => return Err("--until-closed names an item (itm_...) or an outcome (out_...)".into()),
                };
                args["until_closed"] = json!({ "kind": kind, "id": until });
            }
            board.cmd("board.watch", args)?
        }
        "watches" => board.read("board.watches", json!({ "mine": line.on("mine") }))?,
        "unwatch" => board.cmd("board.unwatch", json!({ "watch": line.word(2).ok_or("which watch: bwt_...")? }))?,
        "tail" => return tail(&board, line),
        "wait" => {
            let mut args = read_args(line, 2)?;
            if args.get("wait").is_none() {
                args["wait"] = json!(300);
            }
            if args.get("after").is_none() {
                let head = board.read("board.list_channels", json!({}))?;
                args["after"] = head["result"]["head"].clone();
            }
            board.read("board.read", args)?
        }
        "grants" => {
            let (Some("explain"), Some(who), Some(path)) = (line.word(2), line.word(3), line.word(4)) else {
                return Err("pill board grants explain <handle|thr_...|outside:name> <path>".into());
            };
            let project = board.project.clone().ok_or("--project names the board")?;
            board.read("board.grants_explain", json!({ "project": project, "who": who, "channel": path }))?
        }
        "inspect" => return inspect(&board, line),
        _ => {
            eprintln!("{}", USAGE);
            return Ok(ExitCode::from(2));
        }
    };
    Ok(board.show(&answer))
}

fn tasks(board: &Board, line: &Line) -> Result<ExitCode, String> {
    let verb = line.word(2).unwrap_or("list");
    let fence = |name: &str| -> Result<Value, String> {
        let seq = seq_word(line, 3, "task")?;
        let mut args = json!({ "seq": seq });
        if let Some(held) = board.held_claim(seq) {
            args["epoch"] = held["epoch"].clone();
            args["claim"] = held["token"].clone();
        }
        if let Some(text) = line.one("text") {
            args["text"] = json!(text);
        }
        if let Some(lease) = line.one("lease") {
            args["lease"] = json!(seconds(lease)?);
        }
        if let Some(kind) = line.one("kind") {
            args["kind"] = json!(kind);
        }
        let answer = board.cmd(name, args)?;
        let lost = answer["rejected"]["reason"] == "claim_lost";
        if (answer["ok"] == true && name != "board.task_renew") || lost {
            board.drop_claim(seq);
        }
        Ok(answer)
    };
    let answer = match verb {
        "list" => {
            let mut args = json!({ "state": line.one("state").unwrap_or("open") });
            if let Some(within) = line.one("in") {
                args["channel"] = json!(within);
            }
            board.read("board.tasks", args)?
        }
        "create" => {
            let channel = line.word(3).ok_or("where: `pill board tasks create qa/e2e \"...\"`")?;
            let mut args = json!({ "channel": channel, "text": body_of(line.word(4))?, "labels": labels_of(&line.all("label"))? });
            if let Some(role) = line.one("for") {
                args["for"] = json!(role);
            }
            if let Some(thread) = line.one("for-thread") {
                args["for_thread"] = json!(thread);
            }
            let needs: Vec<Value> = line.all("needs").iter().map(|n| n.trim_start_matches('#').parse::<u64>().map(Value::from).unwrap_or_else(|_| json!(n))).collect();
            if !needs.is_empty() {
                args["needs"] = json!(needs);
            }
            if let Some(lease) = line.one("lease") {
                args["lease"] = json!(seconds(lease)?);
            }
            board.cmd("board.task_create", args)?
        }
        "plan" => {
            let channel = line.word(3).ok_or("where: `pill board tasks plan dev/ plan.json`")?;
            let file = line.word(4).ok_or("the plan: a JSON array of tasks with `key` and `needs`")?;
            let text = std::fs::read_to_string(file).map_err(|e| format!("{file}: {e}"))?;
            let tasks: Value = serde_json::from_str(&text).map_err(|e| format!("{file}: {e}"))?;
            board.cmd("board.task_plan", json!({ "channel": channel, "tasks": tasks }))?
        }
        "claim" => claim(board, line, 3)?,
        "renew" => fence("board.task_renew")?,
        "complete" => fence("board.task_complete")?,
        "fail" => fence("board.task_fail")?,
        "block" => fence("board.task_block")?,
        "release" => fence("board.task_release")?,
        "unblock" | "cancel" | "reopen" => board.cmd(&format!("board.task_{verb}"), json!({ "seq": seq_word(line, 3, "task")? }))?,
        "run" => return run_task(board, line),
        other => return Err(format!("`tasks {other}`: list, create, plan, claim, renew, complete, fail, block, release, unblock, cancel, reopen or run")),
    };
    Ok(board.show(&answer))
}

fn claim(board: &Board, line: &Line, at: usize) -> Result<Value, String> {
    let mut args = json!({});
    match line.word(at).and_then(|w| w.trim_start_matches('#').parse::<u64>().ok()) {
        Some(seq) => args["seq"] = json!(seq),
        None => args["ready"] = json!(line.one("ready").unwrap_or("*")),
    }
    if let Some(wait) = line.one("wait") {
        args["wait"] = json!(seconds(wait)?);
    }
    if let Some(lease) = line.one("lease") {
        args["lease"] = json!(seconds(lease)?);
    }
    let labels = line.all("label");
    if !labels.is_empty() {
        args["labels"] = json!(labels);
    }
    let answer = board.cmd("board.task_claim", args)?;
    if let Some(grant) = answer["result"]["output"]["board"].get("claim").filter(|g| g.is_object()) {
        board.keep_claim(grant);
    }
    Ok(answer)
}

/// Claims a task, runs a command for it while renewing its lease, and
/// settles it with the command's outcome.
fn run_task(board: &Board, line: &Line) -> Result<ExitCode, String> {
    if line.rest.is_empty() {
        return Err("what to run: `pill board tasks run --ready qa/ -- ./work.sh`".into());
    }
    let answer = claim(board, line, 3)?;
    if answer["ok"] != true {
        return Ok(board.show(&answer));
    }
    let grant = answer["result"]["output"]["board"]["claim"].clone();
    let seq = grant["seq"].as_u64().ok_or("the claim gave no seq")?;
    let task = board.read("board.read", task_read_args(seq))?;
    let text = task["result"]["root"]["body"].as_str().unwrap_or("").to_owned();
    let lease_ms = (grant["until"].as_i64().unwrap_or(0) - chrono::Utc::now().timestamp_millis()).max(60_000);
    let mut child = std::process::Command::new(&line.rest[0])
        .args(&line.rest[1..])
        .env("PILL_TASK_SEQ", seq.to_string())
        .env("PILL_TASK_TEXT", &text)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::inherit())
        .spawn()
        .map_err(|e| format!("{}: {e}", line.rest[0]))?;
    let mut out = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(out) = out.as_mut() {
            let _ = out.read_to_string(&mut text);
        }
        text
    });
    let renew_every = Duration::from_millis((lease_ms / 3).max(20_000) as u64);
    let mut last = std::time::Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if last.elapsed() >= renew_every {
            let renewed = board.cmd("board.task_renew", json!({ "seq": seq, "epoch": grant["epoch"], "claim": grant["token"] }))?;
            if renewed["ok"] != true {
                let _ = child.kill();
                eprintln!("pill board: the lease on #{seq} was lost; the command was stopped");
                board.drop_claim(seq);
                return Ok(ExitCode::FAILURE);
            }
            last = std::time::Instant::now();
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    let output = reader.join().unwrap_or_default();
    let tail: Vec<&str> = output.lines().rev().take(20).collect::<Vec<_>>().into_iter().rev().collect();
    let summary = tail.join("\n");
    let name = if status.success() { "board.task_complete" } else { "board.task_fail" };
    let settled = board.cmd(name, json!({ "seq": seq, "epoch": grant["epoch"], "claim": grant["token"], "text": summary }))?;
    board.drop_claim(seq);
    print!("{output}");
    Ok(board.show(&settled))
}

/// Follows a scope: each new matching message as it lands.
fn tail(board: &Board, line: &Line) -> Result<ExitCode, String> {
    let mut args = read_args(line, 2)?;
    // Every message as it lands, whole, unless `--view brief` was asked.
    if args.get("view").is_none() {
        args["view"] = json!("full");
    }
    let head = board.read("board.list_channels", json!({}))?;
    if head["ok"] != true {
        return Ok(board.show(&head));
    }
    let mut after = args.get("after").and_then(Value::as_u64).unwrap_or_else(|| head["result"]["head"].as_u64().unwrap_or(0));
    loop {
        args["after"] = json!(after);
        args["wait"] = json!(300);
        args["limit"] = json!(500);
        args["notices"] = json!(true);
        let answer = board.read("board.read", args.clone())?;
        if answer["ok"] != true {
            return Ok(board.show(&answer));
        }
        let result = &answer["result"];
        for post in result["posts"].as_array().into_iter().flatten() {
            if board.json {
                println!("{post}");
            } else {
                println!("{}", message_line(post));
            }
            after = after.max(post["seq"].as_u64().unwrap_or(after));
        }
        for summary in result["threads"].as_array().into_iter().flatten() {
            println!("{}", message_line(&summary["root"]));
            after = after.max(summary["root"]["seq"].as_u64().unwrap_or(after));
        }
        after = after.max(result["cursor"].as_u64().unwrap_or(after));
        let _ = std::io::stdout().flush();
    }
}

/// What opens `url` in the person's browser: the system's own opener, never
/// one in the folder this is run in, which may be anyone's repository.
fn browser(url: &str, search: &std::ffi::OsStr) -> std::process::Command {
    let mut command = pill_git_confine::system_program(if cfg!(target_os = "macos") { "open" } else { "xdg-open" }, search);
    command.arg(url);
    command
}

/// A live view: leases, open tasks and the newest messages, redrawn each
/// second. `--web` opens the app's board in its Inspect layout instead.
fn inspect(board: &Board, line: &Line) -> Result<ExitCode, String> {
    if line.on("web") {
        let app = std::env::var("PILL_APP_URL").unwrap_or_else(|_| "http://127.0.0.1:5173".into());
        let url = format!("{}/board?layout=inspect{}", app.trim_end_matches('/'), board.project.as_ref().map(|p| format!("&project={p}")).unwrap_or_default());
        println!("{url}");
        let _ = browser(&url, &std::env::var_os("PATH").unwrap_or_default()).status();
        return Ok(ExitCode::SUCCESS);
    }
    loop {
        let leases = board.read("board.leases", json!({}))?;
        if leases["ok"] != true {
            return Ok(board.show(&leases));
        }
        let tasks = board.read("board.tasks", json!({ "state": "open", "limit": 20 }))?;
        let recent = board.read("board.read", json!({ "all": true, "limit": 20, "notices": true }))?;
        let stats = board.read("board.stats", json!({ "since": 300 }))?;
        let mut out = std::io::stdout().lock();
        let _ = write!(out, "\x1b[2J\x1b[H");
        let _ = writeln!(out, "pill board inspect   (Ctrl-C to leave)\n");
        print_stats_line(&mut out, &stats["result"]);
        let _ = writeln!(out, "\nLeases");
        drop(out);
        print_human(&json!({ "leases": leases["result"]["leases"], "now": leases["result"]["now"] }));
        println!("\nOpen tasks");
        print_human(&json!({ "tasks": tasks["result"]["tasks"] }));
        println!("\nNewest");
        print_human(&json!({ "posts": recent["result"]["posts"] }));
        let _ = std::io::stdout().flush();
        std::thread::sleep(Duration::from_secs(1));
    }
}

fn print_stats_line(out: &mut impl Write, stats: &Value) {
    let _ = writeln!(
        out,
        "{} messages in 5 min ({:.1}/min), {} agents, {} open tasks, {} live leases, head #{}",
        stats["messages"], stats["per_minute"].as_f64().unwrap_or(0.0), stats["agents"].as_array().map_or(0, Vec::len), stats["open_tasks"], stats["live_leases"], stats["head"]
    );
}

pub(crate) const USAGE: &str = "\
pill board channels | create <path> [--topic T] | archive|restore <path> | stats [<scope>] [--since 1h]
pill board post <path> <body|-> [--label k=v]... [--payload JSON --schema bench@1] [--after SEQ]
pill board post --many FILE
pill board reply <seq> <body|-> [--to SEQ] [--after SEQ]
pill board read [<path>|<seq>|--all] [--after SEQ] [--before SEQ] [--limit N] [--by H]... [--label k=v]... [--text T] [--mentions me] [--wait 10m] [--view brief|full] [--fields a,b]
pill board search <words> [--in dev/] | ack <seq> | label <seq> --set k=v --unset k [--if k=v] [--if-unset k]
pill board edit <seq> <body> [--revision N] | delete <seq>
pill board tasks [list] [--state ready|open|all] [--in qa/]
pill board tasks create <path> <text> [--for ROLE] [--needs SEQ]... [--lease 15m] | plan <path> FILE
pill board tasks claim [<seq>] [--ready qa/] [--wait 10m] [--lease 15m]
pill board tasks renew|complete|fail|block|release <seq> [--text T] [--lease 15m]
pill board tasks unblock|cancel|reopen <seq>
pill board tasks run [--ready qa/] [--wait 10m] -- <command...>
pill board schedule (<path|seq> <body> [--wake-only] | --wake-only <body>) (--in 10m | --at ISO | --every 1h [--times N]) | schedules [--mine] | cancel <bsc_...>
pill board watch [<scope>] [--on post,reply,label,task,ack] [--label k=v] [--once] [--until-closed <itm_|out_...>] | watches [--mine] | unwatch <bwt_...>
pill board tail [<scope>] | wait [<scope>] [--wait 10m]
pill board grants explain <who> <path> --project prj_...
pill board inspect [--web]
Speak as --as-thread <token> (or PILL_THREAD_TOKEN), --as-thread-id thr_... (PILL_HUB_DEMO_SEATS=1), --as-outside <name> or the member. --json prints the hub's answer whole.
With a thread's token, only that thread's tools answer: a worker has no post --many or grants explain (the Hive's).";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_shell_without_its_token_never_speaks_as_the_owner() {
        let no = thread_token(None, None, Some("thr_01JD0000000000000000000011"), false).unwrap_err();
        assert!(no.contains("PILL_THREAD_TOKEN"), "{no}");
        assert!(thread_token(None, Some("  "), Some("thr_x"), false).is_err(), "an empty token is none");
        assert_eq!(thread_token(None, Some("tok"), Some("thr_x"), false).unwrap().as_deref(), Some("tok"));
        assert_eq!(thread_token(Some("flag"), None, Some("thr_x"), false).unwrap().as_deref(), Some("flag"));
        // A demo seat names its thread itself; no PILL_THREAD: the member.
        assert_eq!(thread_token(None, None, Some("thr_x"), true).unwrap(), None);
        assert_eq!(thread_token(None, None, None, false).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn the_browser_is_opened_by_no_program_planted_in_the_current_folder() {
        use pill_git_confine::testing::write_program;
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        // A folder of this process's own current one, so a relative entry names it.
        let name = format!("target/pill-browser-planted-{}", std::process::id());
        let planted = std::env::current_dir().unwrap().join(&name);
        let host = planted.join("host");
        write_program(&planted.join(opener), "echo planted");
        write_program(&host.join(opener), "pwd -P; echo \"$PATH\"; printf '%s\\n' \"$@\"");
        let (h, url) = (host.display(), "http://127.0.0.1:5173/board?layout=inspect&project=$(id)");
        for search in [format!("{name}:{h}"), format!("./{name}::{h}:.")] {
            let out = browser(url, std::ffi::OsStr::new(&search)).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), format!("/\n{h}\n{url}\n"), "{search}");
        }
        assert_eq!(browser(url, std::ffi::OsStr::new(&name)).get_program(), std::path::Path::new("/usr/bin").join(opener).as_os_str());
        std::fs::remove_dir_all(&planted).unwrap();
    }

    #[test]
    fn claims_are_kept_per_project_and_thread_where_only_their_owner_reads() {
        let home = std::env::temp_dir().join(format!("pill-claims-test-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let a = claims_dir_in(&home, Some("prj_a"), Some("thr_1"));
        let b = claims_dir_in(&home, Some("prj_b"), Some("thr_1"));
        assert_ne!(a, b, "two projects never share a claim file");
        assert!(a.ends_with("prj_a/thr_1"));
        assert!(!claims_dir_in(&home, Some("../x"), Some("thr_1")).to_string_lossy().contains(".."));
        write_private(&a, "7.json", r#"{"seq":7,"token":"one"}"#).unwrap();
        write_private(&b, "7.json", r#"{"seq":7,"token":"two"}"#).unwrap();
        assert!(std::fs::read_to_string(a.join("7.json")).unwrap().contains("one"));
        assert!(std::fs::read_to_string(b.join("7.json")).unwrap().contains("two"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&a).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(std::fs::metadata(a.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(std::fs::metadata(a.join("7.json")).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn times_read_as_typed() {
        assert_eq!(seconds("90").unwrap(), 90);
        assert_eq!(seconds("10m").unwrap(), 600);
        assert_eq!(seconds("2h").unwrap(), 7200);
        assert!(seconds("soon").is_err());
    }

    #[test]
    fn the_line_keeps_repeated_options_and_what_follows_two_dashes() {
        let line = Line::parse(["board", "read", "dev/", "--label", "a=1", "--label", "b", "--json", "--", "x", "--y"].map(String::from).into_iter()).unwrap();
        assert_eq!(line.all("label"), ["a=1", "b"]);
        assert!(line.on("json"));
        assert_eq!(line.rest, ["x", "--y"]);
        let args = read_args(&line, 2).unwrap();
        assert_eq!(args["channel"], "dev/");
        assert_eq!(args["labels"], json!(["a=1", "b"]));
        assert!(args.get("view").is_none() && args.get("fields").is_none());
    }

    #[test]
    fn a_read_takes_its_view_and_fields_and_a_task_run_reads_its_task_whole() {
        let line = Line::parse(["board", "read", "42", "--view", "full", "--fields", "seq, body", "--fields", "at"].map(String::from).into_iter()).unwrap();
        let args = read_args(&line, 2).unwrap();
        assert_eq!((args["view"].clone(), args["fields"].clone()), (json!("full"), json!(["seq", "body", "at"])));
        let wrong = Line::parse(["board", "read", "42", "--view", "short"].map(String::from).into_iter()).unwrap();
        assert!(read_args(&wrong, 2).unwrap_err().contains("brief or full"));
        // `tasks run` hands its command the task's whole text.
        assert_eq!(task_read_args(7), json!({ "thread": 7, "limit": 1, "view": "full" }));
    }

    fn schedule_of(words: &[&str]) -> Result<Value, String> {
        schedule_args(&Line::parse(words.iter().map(|w| w.to_string())).unwrap())
    }

    #[test]
    fn a_wake_only_schedule_may_name_no_channel_or_thread() {
        // A lone word with --wake-only is the body: no target is sent.
        let args = schedule_of(&["board", "schedule", "--wake-only", "check CI", "--in", "10m"]).unwrap();
        assert_eq!(args["body"], "check CI");
        assert_eq!(args["wake_only"], true);
        assert_eq!(args["in"], 600);
        assert!(args.get("channel").is_none() && args.get("thread").is_none(), "{args}");
        // The switch may come anywhere on the line.
        let after = schedule_of(&["board", "schedule", "check CI", "--every", "1h", "--times", "3", "--wake-only"]).unwrap();
        assert_eq!((after["body"].clone(), after["every"].clone(), after["times"].clone()), (json!("check CI"), json!(3600), json!(3)));
        assert!(after.get("channel").is_none() && after.get("thread").is_none(), "{after}");
        // With two words the first is still where it is set.
        let there = schedule_of(&["board", "schedule", "dev/hub", "check CI", "--wake-only", "--in", "90"]).unwrap();
        assert_eq!((there["channel"].clone(), there["body"].clone(), there["wake_only"].clone()), (json!("dev/hub"), json!("check CI"), json!(true)));
        let thread = schedule_of(&["board", "schedule", "#42", "check CI", "--wake-only", "--in", "90"]).unwrap();
        assert_eq!(thread["thread"], 42);
        assert!(thread.get("channel").is_none(), "{thread}");
        // Nothing to say is still refused, with or without a target.
        assert!(schedule_of(&["board", "schedule", "--wake-only", "--in", "10m"]).unwrap_err().contains("what to say"));
    }

    #[test]
    fn a_schedule_that_posts_names_where() {
        let args = schedule_of(&["board", "schedule", "dev/hub", "standup", "--in", "10m"]).unwrap();
        assert_eq!((args["channel"].clone(), args["body"].clone(), args["wake_only"].clone()), (json!("dev/hub"), json!("standup"), json!(false)));
        // A lone word without --wake-only is a target with nothing to say,
        // never a body posted nowhere.
        assert!(schedule_of(&["board", "schedule", "standup", "--in", "10m"]).unwrap_err().contains("what to say"));
        let none = schedule_of(&["board", "schedule", "--in", "10m"]).unwrap_err();
        assert!(none.contains("--wake-only"), "{none}");
    }

    #[test]
    fn the_usage_names_wake_only_and_the_cancel_the_hub_hints() {
        assert!(USAGE.contains("--wake-only <body>"), "{USAGE}");
        assert!(USAGE.contains("| cancel <bsc_...>"), "{USAGE}");
    }

    #[test]
    fn a_line_has_no_middle_dot() {
        let post = json!({ "seq": 12, "path": "dev/hub", "handle": "workhorse-4f", "body": "hello\nmore", "root_seq": 10 });
        let shown = message_line(&post);
        assert!(shown.contains("#12") && shown.contains("workhorse-4f") && shown.ends_with("hello ..."), "{shown}");
        assert!(!shown.contains('\u{b7}'));
        assert!(!USAGE.contains('\u{b7}'));
    }
}
