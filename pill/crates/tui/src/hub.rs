//! The hub on this machine, spoken to over its own socket: a line of JSON
//! each way (`crates/hub/src/socket.rs`). Everything here runs off the
//! screen's thread and waits no longer than it is told to.

use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::aside;
use crate::host::User;
use crate::text::clean;

const QUICK: Duration = Duration::from_secs(10);
/// The hub itself gives up on Tailscale after 30 s, and says so.
const REFRESH: Duration = Duration::from_secs(40);
/// How the hub begins to refuse when Tailscale did not answer it, in both
/// places it does (`Places::look`, and the socket's own time limit).
const TAILSCALE_SILENT: &str = "Tailscale on this machine did not answer";
/// The longest answer read: a page of rows is far under it.
const ANSWER_MOST: u64 = 64 << 20;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// Nothing answers: it is stopped, or was never started.
    Down(String),
    /// It answered, and will not. Its own words.
    Refused(String),
    /// This hub is from before the terminal's screens.
    Older,
    /// It took longer than it should.
    Slow,
    /// The hub is well: Tailscale on its machine did not answer it, and how
    /// screens reach the hub is as it was.
    Tailscale,
}

impl Error {
    /// Why, for a person.
    pub fn said(&self) -> String {
        match self {
            Error::Down(_) => "The hub isn't running".into(),
            Error::Refused(why) => why.clone(),
            Error::Older => "This hub is an older version. Update it first".into(),
            Error::Slow => "The hub didn't answer".into(),
            Error::Tailscale => "No answer from Tailscale".into(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Hub {
    pub data: PathBuf,
    /// Whose hub it is, when that is not who runs this: root's `pill` and a
    /// hub that runs as a user of its own. The hub hears no one else, not
    /// even root, and root opens nothing in that user's folder: the line is
    /// held by a process of theirs, which says who asks (`aside`). Or why
    /// its folder is not to be gone near at all.
    pub user: Result<Option<User>, String>,
}

impl Hub {
    fn talk(&self) -> Result<Talk, Error> {
        let down = |err: std::io::Error| Error::Down(err.to_string());
        let user = self.user.as_ref().map_err(|why| Error::Refused(why.clone()))?;
        let Some(user) = user else {
            let caller = aside::caller(&self.data).map_err(down)?;
            let me = caller["member"].as_str().unwrap_or_default().to_owned();
            return Ok(Talk { line: UnixStream::connect(self.data.join("hub.sock")).map_err(down)?, caller: Some(caller), me });
        };
        let line = aside::line_as(user, &self.data).map_err(down)?;
        let said = read_answer(&line, Instant::now() + QUICK)?;
        match said["member"].as_str() {
            Some(me) => Ok(Talk { me: me.to_owned(), line, caller: None }),
            None => Err(Error::Down(clean(said["down"].as_str().unwrap_or("the hub is not there")))),
        }
    }

    /// One question and its answer's `result`.
    pub fn ask(&self, request: Value, within: Duration) -> Result<Value, Error> {
        self.talk()?.ask(request, within).and_then(|answer| result_of(&answer))
    }

    fn command(&self, name: &str, args: Value) -> Result<Value, Error> {
        self.ask(json!({ "do": "command", "name": name, "args": args }), QUICK).map(|mut result| result["output"].take())
    }

    pub fn status(&self) -> Result<Value, Error> {
        self.ask(json!({ "do": "status" }), QUICK)
    }

    pub fn refresh(&self) -> Result<Value, Error> {
        self.ask(json!({ "do": "connection_refresh" }), REFRESH)
    }

    pub fn pair_link(&self, via: Way, replaces: Option<&str>) -> Result<Link, Error> {
        let mut args = json!({ "via": via.word() });
        if let Some(old) = replaces {
            args["replaces"] = json!(old);
        }
        let out = self.command("device.pair_link", args)?;
        let text = |name: &str| out[name].as_str().map(str::to_owned);
        // The address is copied and drawn as it is: nothing but a link's
        // own characters is ever taken for one.
        let url = text("url").filter(|url| url.starts_with("http") && url.bytes().all(|b| b.is_ascii_graphic()));
        match (text("enrollment"), url) {
            (Some(enrollment), Some(url)) => Ok(Link { enrollment, url, via, expires_at: out["expires_at"].as_i64().unwrap_or(0) }),
            _ => Err(Error::Refused("The hub made no link".into())),
        }
    }

    pub fn answer(&self, request: &str, approve: bool) -> Result<(), Error> {
        let name = if approve { "device.approve_pairing" } else { "device.deny_pairing" };
        self.command(name, json!({ "request": request })).map(drop)
    }

    /// Ends a link nobody used.
    pub fn revoke(&self, enrollment: &str) -> Result<(), Error> {
        self.command("token.revoke", json!({ "enrollment": enrollment })).map(drop)
    }

    pub fn set_connection(&self, set: Value) -> Result<(), Error> {
        self.command("workspace.set_connection", set).map(drop)
    }

    /// The node beside the hub, on or off.
    pub fn local_node(&self, on: bool) -> Result<(), Error> {
        let done = if on { self.command("node.enable_on_hub", json!({})) } else { self.command("node.disable_on_hub", json!({ "mode": "off" })) };
        done.map(drop)
    }

    /// How many agents are at work on the hub's own machine.
    pub fn agents_here(&self, node: Option<&str>) -> Result<usize, Error> {
        let Some(node) = node else { return Ok(0) };
        Ok(self.talk()?.rows("thread")?.iter().filter(|thread| at_work_on(thread, node)).count())
    }

    /// Everything the screens show of the hub, read together.
    pub fn now(&self) -> Result<Now, Error> {
        let mut talk = self.talk()?;
        let status = talk.ask(json!({ "do": "status" }), QUICK).and_then(|answer| result_of(&answer))?;
        let workspace = talk.rows("workspace")?.into_iter().next().unwrap_or_default();
        let members = talk.rows("member")?;
        let me = talk.me.clone();
        let named = |id: &str| members.iter().find(|m| m["id"] == id).and_then(|m| m["name"].as_str()).map(clean).unwrap_or_default();
        let mut now = Now::of(&status, &workspace, &talk.rows("device")?, &talk.rows("node")?, &me, &named);
        let health = now.clients.as_deref().and_then(|at| health(&crate::setup::probe(at)));
        now.version = health.map(|health| release_of(&health.version)).unwrap_or_default();
        Ok(now)
    }

    /// Says when anything the screens show may have changed, until the line
    /// ends. Polling goes on beside it, so a hub that will not is no worse.
    pub fn follow(&self, changed: impl Fn() -> bool) -> Result<(), Error> {
        let rev = self.status()?["revision"].clone();
        let mut talk = self.talk()?;
        talk.say(json!({ "do": "follow", "rev": rev, "collections": ["core"] }))?;
        let _ = talk.line.set_read_timeout(None);
        let mut lines = BufReader::new(talk.line);
        loop {
            let mut said = Vec::new();
            match (&mut lines).take(ANSWER_MOST).read_until(b'\n', &mut said) {
                Ok(n) if n > 0 && changed() => {}
                _ => return Ok(()),
            }
        }
    }
}

/// A line to the hub, which takes one question after another.
struct Talk {
    line: UnixStream,
    /// Who asks, put on each question. None where the other end puts it.
    caller: Option<Value>,
    /// The member it speaks as.
    me: String,
}

impl Talk {
    fn say(&mut self, mut request: Value) -> Result<(), Error> {
        if let Some(caller) = &self.caller {
            request["as"] = caller.clone();
        }
        self.line.write_all(format!("{request}\n").as_bytes()).map_err(|err| Error::Down(err.to_string()))
    }

    /// The whole answer, done or refused.
    fn ask(&mut self, request: Value, within: Duration) -> Result<Value, Error> {
        let until = Instant::now() + within;
        let _ = self.line.set_write_timeout(Some(within));
        self.say(request)?;
        read_answer(&self.line, until)
    }

    fn rows(&mut self, kind: &str) -> Result<Vec<Value>, Error> {
        let mut rows = Vec::new();
        let mut request = json!({ "do": "rows", "kind": kind });
        for _ in 0..200 {
            let answer = self.ask(request.clone(), QUICK)?;
            let page = result_of(&answer)?;
            rows.extend(page.as_array().into_iter().flatten().map(|row| row["row"].clone()));
            // Said beside `result`, so read off the whole answer.
            if answer["has_more"] != true || answer["next_after"].is_null() {
                break;
            }
            request["after"] = answer["next_after"].clone();
        }
        Ok(rows)
    }
}

/// Whether a thread's agent is at work on `node`. One just started runs
/// before the hub has said on which machine: it is counted here, unless the
/// thread is to run elsewhere.
fn at_work_on(thread: &Value, node: &str) -> bool {
    if thread["state"] != "running" {
        return false;
    }
    if let Some(on) = thread["node"].as_str() {
        return on == node;
    }
    let sandboxed = thread["turn_in_sandbox"] == true || !thread["sandbox_provider"].is_null();
    let elsewhere = thread["target"].as_str().is_some_and(|target| target.strip_prefix("node:").or(target.strip_prefix("vm:")) != Some(node));
    !sandboxed && !elsewhere
}

fn read_answer(line: &UnixStream, until: Instant) -> Result<Value, Error> {
    let mut answer = Vec::new();
    let mut line = line;
    let mut piece = [0u8; 16 * 1024];
    loop {
        let Some(left) = until.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()) else { return Err(Error::Slow) };
        let _ = line.set_read_timeout(Some(left));
        match line.read(&mut piece) {
            Ok(0) => return Err(Error::Down("the hub hung up without an answer".into())),
            Ok(n) => {
                answer.extend_from_slice(&piece[..n]);
                if piece[..n].contains(&b'\n') {
                    break;
                }
                if answer.len() as u64 > ANSWER_MOST {
                    return Err(Error::Refused("The hub's answer is too long".into()));
                }
            }
            Err(err) if matches!(err.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => return Err(Error::Slow),
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => {}
            Err(err) => return Err(Error::Down(err.to_string())),
        }
    }
    serde_json::from_slice(answer.split(|b| *b == b'\n').next().unwrap_or_default()).map_err(|_| Error::Refused("The hub's answer could not be read".into()))
}

fn result_of(answer: &Value) -> Result<Value, Error> {
    if answer["ok"] == true {
        return Ok(answer["result"].clone());
    }
    let why = answer["rejected"]["reason"].as_str().or_else(|| answer["error"].as_str()).unwrap_or("The hub refused");
    // What a hub from before these screens says to them.
    if why.contains("is not something this socket does") || why.contains("already paired with this hub") {
        return Err(Error::Older);
    }
    if why.starts_with(TAILSCALE_SILENT) {
        return Err(Error::Tailscale);
    }
    let why = clean(why);
    let mut letters = why.chars();
    Err(Error::Refused(letters.next().map(|c| c.to_uppercase().chain(letters).collect()).unwrap_or_default()))
}

/// A way screens reach the hub.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    Relay,
    Tailscale,
    Custom,
    Local,
}

impl Way {
    pub const ALL: [Way; 4] = [Way::Relay, Way::Tailscale, Way::Custom, Way::Local];

    pub fn word(self) -> &'static str {
        match self {
            Way::Relay => "relay",
            Way::Tailscale => "tailscale",
            Way::Custom => "custom",
            Way::Local => "local",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Way::Relay => "pill.link",
            Way::Tailscale => "Tailscale",
            Way::Custom => "Your address",
            Way::Local => "This machine",
        }
    }

    /// As `--via` takes it.
    pub fn of(word: &str) -> Option<Way> {
        Some(match word {
            "relay" | "pill-link" | "pill.link" => Way::Relay,
            "tailscale" => Way::Tailscale,
            "custom" => Way::Custom,
            "local" | "localhost" => Way::Local,
            _ => return None,
        })
    }
}

/// When the hub made a row, by its id: a ULID begins with the time. (Its
/// list of `devices` has a `paired_at`, which the hub leaves at 0.)
fn made_at(id: &str) -> Option<i64> {
    let ulid = id.rsplit('_').next().filter(|ulid| ulid.len() == 26)?;
    ulid.bytes().take(10).try_fold(0i64, |at, b| Some(at << 5 | b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".iter().position(|l| *l == b)? as i64))
}

/// How the relay's connection stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Relay {
    #[default]
    Off,
    Connecting,
    Connected,
    Disconnected,
    Replaced,
    Error,
}

impl Relay {
    pub fn said(self) -> &'static str {
        match self {
            Relay::Off => "Off",
            Relay::Connecting => "Connecting",
            Relay::Connected => "Connected",
            Relay::Disconnected => "Reconnecting",
            Relay::Replaced => "In use elsewhere",
            Relay::Error => "Can't reach",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Link {
    pub enrollment: String,
    pub url: String,
    pub via: Way,
    pub expires_at: i64,
}

/// A screen that waits to be let in. What it calls itself is its own claim.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Waiting {
    pub id: String,
    pub enrollment: String,
    pub name: String,
    pub about: String,
    pub expires_at: i64,
    /// Who made its link, when that is not whose hub this speaks as: only
    /// they can let it in.
    pub only: Option<String>,
}

impl Waiting {
    pub fn name(&self) -> &str {
        if self.name.is_empty() { "A device" } else { &self.name }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Device {
    pub name: String,
    pub about: String,
    /// When it was let in. No hub says when one was last here: its rows
    /// have a `last_seen`, and nothing sets it.
    pub paired_at: Option<i64>,
}

impl Device {
    /// When it was let in, under the list's `Paired`.
    pub fn paired(&self, now: i64) -> String {
        match self.paired_at {
            Some(at) if now - at < 60_000 => "Just now".into(),
            Some(at) => crate::text::ago(Some(at), now),
            None => String::new(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Machine {
    pub name: String,
    pub os: String,
    pub here: bool,
    pub online: bool,
    /// Paused or off, in a word.
    pub held: Option<&'static str>,
    pub last_seen: Option<i64>,
}

/// The hub as it stands.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Now {
    pub workspace: String,
    pub owner: String,
    pub up_ms: i64,
    pub clients: Option<String>,
    /// The hub's own version, which need not be this program's.
    pub version: String,
    pub nodes: Option<String>,
    /// Nodes on other machines are not taken yet: the address is missing.
    pub nodes_waiting: bool,
    pub local: String,
    pub relay_on: bool,
    pub relay_url: Option<String>,
    pub relay: Relay,
    pub relay_error: Option<String>,
    pub tailscale: Option<String>,
    pub tailscale_on: bool,
    pub custom: Option<String>,
    pub prefer_tailnet: bool,
    pub local_node: Option<String>,
    pub devices: Vec<Device>,
    pub machines: Vec<Machine>,
    pub waiting: Vec<Waiting>,
}

impl Now {
    fn of(status: &Value, workspace: &Value, devices: &[Value], nodes: &[Value], me: &str, named: &dyn Fn(&str) -> String) -> Now {
        let text = |v: &Value| v.as_str().map(clean).filter(|t| !t.is_empty());
        let words = |v: &Value| text(v).unwrap_or_default();
        let about = |v: &Value| [words(&v["os"]), words(&v["client"])].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" · ");
        let connection = &workspace["connection"];
        let relay = &status["relay"];
        let connected: Vec<&str> = status["connected"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        let local_node = text(&workspace["local_node"]);
        let live = |row: &&Value| row["revoked"] != true;
        let mut paired: Vec<Device> = devices.iter().filter(live).map(|d| Device { name: words(&d["name"]), about: about(d), paired_at: d["id"].as_str().and_then(made_at) }).collect();
        paired.sort_by_key(|d| std::cmp::Reverse(d.paired_at));
        let mut machines: Vec<Machine> = nodes
            .iter()
            .filter(live)
            // A provider's sandbox and a server an integration keeps are no
            // machine a person added.
            .filter(|n| n["sandbox"].is_null() && n["agent_managed"].is_null())
            .map(|n| Machine {
                name: words(&n["name"]),
                os: words(&n["os"]),
                here: local_node.as_deref() == n["id"].as_str(),
                online: n["id"].as_str().is_some_and(|id| connected.contains(&id)),
                held: match n["state"].as_str() {
                    Some("paused") => Some("Paused"),
                    Some("off") => Some("Off"),
                    _ => None,
                },
                last_seen: n["last_seen"].as_i64(),
            })
            .collect();
        machines.sort_by_key(|m| std::cmp::Reverse((m.here, m.online, m.last_seen)));
        let made_by = |enrollment: &Value| workspace["enrollments"].as_array().into_iter().flatten().find(|e| e["id"] == *enrollment).and_then(|e| e["by"].as_str()).map(str::to_owned);
        let mut waiting: Vec<(i64, Waiting)> = workspace["pairing_requests"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|r| r["state"].as_str().unwrap_or("waiting") == "waiting")
            .filter_map(|r| {
                Some((r["asked_at"].as_i64().unwrap_or(0), Waiting {
                    // Sent back as it came, and never drawn.
                    id: r["id"].as_str()?.to_owned(),
                    enrollment: r["enrollment"].as_str().unwrap_or_default().to_owned(),
                    name: words(&r["name"]),
                    about: about(r),
                    expires_at: r["expires_at"].as_i64().unwrap_or(0),
                    only: made_by(&r["enrollment"]).filter(|by| by != me).map(|by| Some(named(&by)).filter(|n| !n.is_empty()).unwrap_or_else(|| "someone else".into())),
                }))
            })
            .collect();
        waiting.sort_by_key(|(asked, _)| *asked);
        Now {
            workspace: words(&workspace["name"]),
            owner: named(me),
            up_ms: status["up_ms"].as_i64().unwrap_or(0),
            clients: text(&status["clients_address"]),
            version: String::new(),
            nodes: text(&status["nodes_address"]),
            nodes_waiting: status["nodes_waiting"].is_string(),
            local: words(&connection["local"]),
            relay_on: connection["relay"]["on"] == true,
            relay_url: text(&connection["relay"]["url"]),
            relay: match relay["state"].as_str() {
                Some("connecting") => Relay::Connecting,
                Some("connected") => Relay::Connected,
                Some("disconnected") => Relay::Disconnected,
                Some("replaced") => Relay::Replaced,
                Some("error") => Relay::Error,
                _ => Relay::Off,
            },
            relay_error: text(&relay["error"]),
            tailscale: text(&connection["tailscale"]["found"]),
            tailscale_on: connection["tailscale"]["on"] != false,
            custom: text(&connection["custom"]),
            prefer_tailnet: connection["prefer_tailnet"] != false,
            local_node,
            devices: paired,
            machines,
            waiting: waiting.into_iter().map(|(_, w)| w).collect(),
        }
    }

    pub fn on(&self, way: Way) -> bool {
        match way {
            Way::Relay => self.relay_on,
            Way::Tailscale => self.tailscale.is_some() && self.tailscale_on,
            Way::Custom => self.custom.is_some(),
            Way::Local => true,
        }
    }

    /// The way a pairing link goes when none is named, as the hub picks it
    /// (`HubConnection::default_via`).
    pub fn way(&self) -> Way {
        match (self.on(Way::Tailscale), self.on(Way::Custom)) {
            (true, true) if !self.prefer_tailnet => Way::Custom,
            (true, _) => Way::Tailscale,
            (false, true) => Way::Custom,
            (false, false) if self.relay_on => Way::Relay,
            _ => Way::Local,
        }
    }

    /// Whether a link that goes `way` can be opened now.
    pub fn ready(&self, way: Way) -> bool {
        self.on(way) && (way != Way::Relay || self.relay == Relay::Connected)
    }

    /// The connection in use and how it stands: `pill.link · Connected`.
    pub fn connection(&self) -> String {
        let way = self.way();
        let said = match way {
            Way::Relay => format!("pill.link · {}", self.relay.said()),
            Way::Tailscale => "Tailscale · Ready".into(),
            Way::Custom => self.custom.as_deref().map(|url| url.trim_start_matches("https://").to_owned()).unwrap_or_default(),
            Way::Local => way.name().into(),
        };
        let others = [Way::Relay, Way::Tailscale, Way::Custom].into_iter().filter(|w| *w != way && self.on(*w)).count();
        if others > 0 { format!("{said} +{others}") } else { said }
    }

    /// Whether machines elsewhere can reach where the hub takes nodes.
    pub fn takes_machines(&self) -> bool {
        self.nodes.as_deref().is_some_and(|at| !crate::join::loopback(at.rsplit_once(':').map_or(at, |(host, _)| host)))
    }

    /// The port screens are taken at on this machine.
    pub fn port(&self) -> Option<u16> {
        self.clients.as_deref()?.rsplit_once(':')?.1.parse().ok()
    }
}

/// The release a built version names: no commit after it (`1.0.3-<sha>`,
/// `1.0.4-redpill.1+<sha>`), as the installer reads it.
fn release_of(built: &str) -> String {
    let version = built.split('+').next().unwrap_or_default();
    match version.rsplit_once('-') {
        Some((release, sha)) if sha.len() >= 12 && sha.bytes().all(|b| b.is_ascii_hexdigit()) => release.to_owned(),
        _ => version.to_owned(),
    }
}

/// What `/healthz` on this machine says.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Health {
    pub healthy: bool,
    pub version: String,
    pub node_runs: bool,
    pub node_connected: bool,
}

/// `GET /healthz` of what listens at `address` on this machine.
pub fn health(address: &str) -> Option<Health> {
    use std::net::ToSocketAddrs;
    let within = Duration::from_secs(2);
    let mut line = address.to_socket_addrs().ok()?.find_map(|at| std::net::TcpStream::connect_timeout(&at, within).ok())?;
    let _ = line.set_read_timeout(Some(within));
    let _ = line.set_write_timeout(Some(within));
    line.write_all(format!("GET /healthz HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n").as_bytes()).ok()?;
    let mut answer = Vec::new();
    let _ = line.take(64 * 1024).read_to_end(&mut answer);
    let text = String::from_utf8_lossy(&answer);
    health_of(text.split_once("\r\n\r\n")?.1)
}

/// A hub's own words about itself; none for anything else that answers.
pub fn health_of(body: &str) -> Option<Health> {
    let start = body.find('{')?;
    let end = body.rfind('}')?;
    let said: Value = serde_json::from_str(body.get(start..=end)?).ok()?;
    let phase = said["phase"].as_str()?;
    Some(Health {
        healthy: phase == "healthy",
        version: clean(said["version"].as_str().unwrap_or_default()),
        node_runs: said["local_node"] == true,
        node_connected: said["local_node_connected"] == true,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;

    /// A socket that gives `answers` in turn and keeps what it was asked.
    fn stand_in(name: &str, answers: Vec<String>) -> (Hub, std::thread::JoinHandle<Vec<Value>>) {
        let data = std::env::temp_dir().join(format!("pill-tui-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("owner"), "mem_1\n").unwrap();
        std::fs::write(data.join("local.key"), "key\n").unwrap();
        let listener = UnixListener::bind(data.join("hub.sock")).unwrap();
        let heard = std::thread::spawn(move || {
            answers
                .into_iter()
                .map(|answer| {
                    let (mut line, _) = listener.accept().unwrap();
                    let mut asked = String::new();
                    BufReader::new(line.try_clone().unwrap()).read_line(&mut asked).unwrap();
                    // In two pieces: an answer is read to its line's end.
                    let (a, b) = answer.split_at(answer.len() / 2);
                    line.write_all(a.as_bytes()).unwrap();
                    line.flush().unwrap();
                    std::thread::sleep(Duration::from_millis(5));
                    let _ = line.write_all(b.as_bytes());
                    serde_json::from_str(&asked).unwrap()
                })
                .collect()
        });
        (Hub { data, user: Ok(None) }, heard)
    }

    #[test]
    fn a_question_says_who_asks_and_a_link_is_read_off_the_answer() {
        let answer = json!({ "ok": true, "result": { "output": { "kind": "enrollment", "enrollment": "enr_2", "url": "https://pill.link/pair/x#k=y&t=pd_z", "expires_at": 9 } } });
        let (hub, heard) = stand_in("link", vec![format!("{answer}\n")]);
        let link = hub.pair_link(Way::Relay, Some("enr_1")).unwrap();
        assert_eq!((link.enrollment.as_str(), link.expires_at), ("enr_2", 9));
        assert_eq!(
            heard.join().unwrap()[0],
            json!({ "do": "command", "name": "device.pair_link", "args": { "via": "relay", "replaces": "enr_1" }, "as": { "kind": "member", "member": "mem_1", "key": "key" } })
        );
    }

    #[test]
    fn a_link_that_could_draw_is_no_link() {
        let answer = json!({ "ok": true, "result": { "output": { "enrollment": "enr_2", "url": "https://x\u{1b}[2J", "expires_at": 9 } } });
        let (hub, _) = stand_in("bad-link", vec![format!("{answer}\n")]);
        assert!(matches!(hub.pair_link(Way::Local, None), Err(Error::Refused(_))));
    }

    #[test]
    fn refusals_older_hubs_and_silence_are_told_apart() {
        let refused = json!({ "ok": false, "error": "x", "rejected": { "why": "invalid", "reason": "this request has \u{1b}[31mexpired" } });
        let older = json!({ "ok": false, "error": "`connection_refresh` is not something this socket does" });
        let paired = json!({ "ok": false, "error": "a device is already paired with this hub: add another there" });
        let (hub, _) = stand_in("refusals", vec![format!("{refused}\n"), format!("{older}\n"), format!("{paired}\n"), "not json\n".into(), String::new(), "{\"ok\":".into()]);
        assert_eq!(hub.answer("prq_1", true), Err(Error::Refused("This request has expired".into())));
        assert_eq!(hub.refresh(), Err(Error::Older));
        assert_eq!(hub.pair_link(Way::Local, None), Err(Error::Older));
        assert!(matches!(hub.status(), Err(Error::Refused(_))));
        assert!(matches!(hub.status(), Err(Error::Down(_))));
        assert!(matches!(hub.status(), Err(Error::Down(_))));
        assert!(matches!(Hub { data: "/nowhere".into(), user: Ok(None) }.status(), Err(Error::Down(_))));
    }

    #[test]
    fn tailscale_not_answering_the_hub_is_no_fault_of_the_hubs() {
        // As `Places::look` and the socket's own time limit say it.
        // The hub's own source, in both places it says it: worded otherwise
        // there, this fails, and not `pill` in someone's hands.
        for (file, source) in [("places.rs", include_str!("../../hub/src/places.rs")), ("socket.rs", include_str!("../../hub/src/socket.rs"))] {
            assert_eq!(source.matches(&format!("\"{TAILSCALE_SILENT}")).count(), 1, "{file}");
        }
        let kept = format!("{TAILSCALE_SILENT}, so how screens reach the hub is kept as it was");
        let refused = json!({ "ok": false, "error": kept, "rejected": { "why": "conflict", "reason": kept } });
        let late = json!({ "ok": false, "error": format!("{TAILSCALE_SILENT} within 30 seconds: try again") });
        let (hub, _) = stand_in("tailscale", vec![format!("{refused}\n"), format!("{late}\n")]);
        assert_eq!((hub.refresh(), hub.refresh()), (Err(Error::Tailscale), Err(Error::Tailscale)));
    }

    #[test]
    fn a_hub_that_says_nothing_is_not_waited_for_past_its_time() {
        let data = std::env::temp_dir().join(format!("pill-tui-slow-{}", std::process::id()));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("owner"), "m").unwrap();
        std::fs::write(data.join("local.key"), "k").unwrap();
        let _ = std::fs::remove_file(data.join("hub.sock"));
        let _held = UnixListener::bind(data.join("hub.sock")).unwrap();
        let began = Instant::now();
        assert_eq!(Hub { data, user: Ok(None) }.ask(json!({ "do": "status" }), Duration::from_millis(100)), Err(Error::Slow));
        assert!(began.elapsed() < Duration::from_secs(5));
    }

    pub fn now(status: Value, workspace: Value, devices: &[Value], nodes: &[Value]) -> Now {
        Now::of(&status, &workspace, devices, nodes, "mem_1", &|id| match id {
            "mem_1" => "Sam".into(),
            "mem_2" => "Alex".into(),
            _ => String::new(),
        })
    }

    #[test]
    fn what_a_waiting_screen_claims_is_cleaned_before_anything_holds_it() {
        let workspace = json!({
            "name": "My hive",
            "enrollments": [{ "id": "enr_1", "by": "mem_1" }, { "id": "enr_2", "by": "mem_2" }],
            "pairing_requests": [
                { "id": "prq_2", "enrollment": "enr_2", "name": "Pad", "asked_at": 2, "expires_at": 20, "state": "waiting" },
                { "id": "prq_1", "enrollment": "enr_1", "name": "\u{1b}[2J\u{1b}[HiPhone\r\n", "os": "iOS\u{7} 26", "client": "\u{202e}Safari", "asked_at": 1, "expires_at": 10, "state": "waiting" },
                { "id": "prq_0", "enrollment": "enr_1", "name": "Old", "asked_at": 0, "expires_at": 10, "state": "denied" },
            ],
        });
        let now = now(json!({}), workspace, &[], &[]);
        let [first, second] = &now.waiting[..] else { panic!("{:?}", now.waiting) };
        assert_eq!((first.name.as_str(), first.about.as_str(), &first.only), ("iPhone", "iOS 26 · Safari", &None), "the first to ask comes first");
        assert_eq!((second.id.as_str(), second.only.as_deref()), ("prq_2", Some("Alex")));
    }

    #[test]
    fn the_way_in_use_is_the_hubs_own_pick() {
        let connection = |c: Value| now(json!({ "relay": { "state": "connected" }, "clients_address": "127.0.0.1:7420", "nodes_address": "127.0.0.1:4100" }), json!({ "connection": c }), &[], &[]);
        let relay = connection(json!({ "local": "http://127.0.0.1:7420", "relay": { "on": true } }));
        assert_eq!((relay.way(), relay.connection().as_str(), relay.port()), (Way::Relay, "pill.link · Connected", Some(7420)));
        assert!(relay.ready(Way::Relay) && !relay.ready(Way::Tailscale) && !relay.takes_machines());
        let both = connection(json!({ "relay": { "on": true }, "tailscale": { "found": "https://atlas.ts.net", "on": true } }));
        assert_eq!((both.way(), both.connection().as_str()), (Way::Tailscale, "Tailscale · Ready +1"));
        let own = connection(json!({ "custom": "https://pill.example.com", "tailscale": { "found": "https://a", "on": true }, "prefer_tailnet": false }));
        assert_eq!((own.way(), own.connection().as_str()), (Way::Custom, "pill.example.com +1"));
        assert_eq!(connection(json!({})).connection(), "This machine");
    }

    #[test]
    fn an_agent_just_started_is_counted_before_its_machine_is_said() {
        let on = |more: Value| {
            let mut thread = json!({ "state": "running", "node": null });
            thread.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            at_work_on(&thread, "nod_1")
        };
        for here in [json!({ "node": "nod_1" }), json!({}), json!({ "target": "node:nod_1" }), json!({ "target": "vm:nod_1" })] {
            assert!(on(here.clone()), "{here}");
        }
        for away in [json!({ "node": "nod_2" }), json!({ "target": "node:nod_2" }), json!({ "target": "sandbox:auto" }), json!({ "sandbox_provider": "sbx_1" }), json!({ "turn_in_sandbox": true }), json!({ "node": "nod_1", "state": "warm" })] {
            assert!(!on(away.clone()), "{away}");
        }
    }

    #[test]
    fn devices_and_machines_leave_out_what_was_removed() {
        let devices = [json!({ "id": "dev_01ARYZ6S41TSV4RRFFQ69G5FAV", "name": "Old" }), json!({ "name": "Gone", "revoked": true }), json!({ "id": "dev_01BRYZ6S41TSV4RRFFQ69G5FAV", "name": "New", "os": "iOS 26" }), json!({ "name": "Never" })];
        let nodes = [json!({ "id": "nod_2", "name": "studio", "state": "running" }), json!({ "id": "nod_1", "name": "atlas", "state": "running" }), json!({ "id": "nod_3", "name": "box", "sandbox": {} }), json!({ "id": "nod_4", "name": "x", "revoked": true })];
        let now = now(json!({ "connected": ["nod_1"] }), json!({ "local_node": "nod_1" }), &devices, &nodes);
        assert_eq!(now.devices.iter().map(|d| d.name.as_str()).collect::<Vec<_>>(), ["New", "Old", "Never"]);
        assert_eq!(now.machines.iter().map(|m| (m.name.as_str(), m.here, m.online)).collect::<Vec<_>>(), [("atlas", true, true), ("studio", false, false)]);
    }

    #[test]
    fn when_a_device_was_let_in_is_in_its_id() {
        assert_eq!(made_at("dev_01ARYZ6S41TSV4RRFFQ69G5FAV"), Some(1_469_918_176_385));
        assert_eq!((made_at("dev_1"), made_at("dev_01ARYZ6S4!TSV4RRFFQ69G5FAV")), (None, None));
    }

    #[test]
    fn a_built_version_is_said_as_its_release() {
        for (built, release) in [("1.0.3-1a2b3c4d5e6f", "1.0.3"), ("1.0.4-redpill.1+1a2b3c4d5e6f", "1.0.4-redpill.1"), ("1.0.3", "1.0.3"), ("1.0.3-rc.1", "1.0.3-rc.1")] {
            assert_eq!(release_of(built), release);
        }
    }

    #[test]
    fn only_a_hub_reads_as_one() {
        assert_eq!(health_of("{\"phase\":\"healthy\",\"version\":\"1.0.3\",\"local_node\":true}"), Some(Health { healthy: true, version: "1.0.3".into(), node_runs: true, node_connected: false }));
        assert_eq!(health_of("5\r\n{\"phase\":\"booting\"}\r\n0").map(|h| h.healthy), Some(false));
        assert_eq!((health_of("<html>"), health_of("{\"ok\":true}"), health_of("}{")), (None, None, None));
    }
}
