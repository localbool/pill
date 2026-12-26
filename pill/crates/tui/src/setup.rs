//! Setting this machine's hub up, and changing how it runs: the work behind
//! the screens, a step at a time.

use std::net::{TcpListener, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::json;

use crate::host::{is_here, user_named, Act, Host, HubService, What, Written, CLIENTS};
use crate::hub::{health, Health, Hub};
use crate::tailscale::{self, run_command};
use crate::text::tilde;

/// The answers to Set up.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Form {
    pub only: bool,
    pub background: bool,
    pub workspace: String,
    pub owner: String,
    pub data: String,
    pub clients: String,
    pub user: String,
    pub relay: String,
}

pub const RELAY: &str = "https://pill.link";

impl Form {
    /// Today's values where there is a hub, else the defaults.
    pub fn of(host: &Host, manager: bool, given: &crate::Given) -> Form {
        let written = host.written(What::Hub);
        let said = |name: &str| written.as_ref().and_then(|w| w.env.get(name)).cloned();
        let shown = |path: &Path| tilde(&path.display().to_string(), &host.home.display().to_string());
        Form {
            only: given.hub_only || said("PILL_HUB_LOCAL_NODE").is_some_and(|node| node == "off"),
            background: manager,
            workspace: "My hive".into(),
            owner: host.me.name.clone(),
            data: shown(&given.data.clone().or_else(|| said("PILL_HUB_DATA").map(PathBuf::from)).unwrap_or_else(|| host.hub_data())),
            clients: said("PILL_HUB_CLIENTS").unwrap_or_else(|| CLIENTS.into()),
            user: written.as_ref().and_then(|w| w.user.clone()).unwrap_or_else(|| host.me.name.clone()),
            relay: RELAY.into(),
        }
    }

    pub fn folder(&self, host: &Host) -> PathBuf {
        match self.data.strip_prefix('~') {
            Some(rest) if rest.is_empty() || rest.starts_with('/') => host.home.join(rest.trim_start_matches('/')),
            _ => PathBuf::from(&self.data),
        }
    }

    /// The user the service runs as, when it is not the one setting it up.
    fn service_user(&self, host: &Host) -> Option<String> {
        (host.root() && self.user != host.me.name).then(|| self.user.clone())
    }
}

pub fn check_name(text: &str) -> Result<(), &'static str> {
    if text.trim().is_empty() { Err("Give it a name") } else { Ok(()) }
}

pub fn check_folder(text: &str) -> Result<(), &'static str> {
    let whole = text.starts_with('/') || text == "~" || text.starts_with("~/");
    let climbs = text.split('/').any(|part| part == ".." || part == ".");
    if whole && !climbs { Ok(()) } else { Err("Use a whole path, like /srv/pill") }
}

pub fn check_clients(text: &str) -> Result<(), &'static str> {
    let ok = text.rsplit_once(':').is_some_and(|(host, port)| {
        let port = !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok_and(|p| p > 0);
        let six = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).is_some_and(|h| h.parse::<std::net::Ipv6Addr>().is_ok());
        let digits = !host.is_empty() && host.bytes().all(|b| b.is_ascii_digit() || b == b'.');
        let named = !host.is_empty() && !host.starts_with(['-', '.']) && !host.ends_with(['-', '.']) && host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'));
        port && (six || if digits { host.parse::<std::net::Ipv4Addr>().is_ok() } else { named })
    });
    if ok { Ok(()) } else { Err("Use host:port, like 127.0.0.1:7420") }
}

pub fn check_https(text: &str) -> Result<(), &'static str> {
    let rest = text.strip_prefix("https://").unwrap_or_default();
    let ok = !rest.is_empty() && !rest.starts_with(['/', ':', '-', '.']) && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~:/[]%".contains(&b));
    if ok { Ok(()) } else { Err("Use an https address") }
}

pub fn check_user(text: &str) -> Result<(), &'static str> {
    if user_named(text).is_some() { Ok(()) } else { Err("There's no such user here") }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Workspace,
    Service,
    Hub,
    Node,
    AfterLogout,
}

/// What setting up says as it goes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Said {
    Began(Step),
    Done(Step, String),
    Failed { step: Step, why: String, log: Vec<String> },
    /// Only an administrator can have it run on after a logout.
    NeedsAdmin,
    Finished,
}

/// Where a hub is asked on this machine, whatever it listens on.
pub fn probe(clients: &str) -> String {
    match clients.rsplit_once(':') {
        Some(("0.0.0.0" | "localhost", port)) => format!("127.0.0.1:{port}"),
        Some(("[::]", port)) => format!("[::1]:{port}"),
        _ => clients.to_owned(),
    }
}

/// How long a hub is given to say it is healthy, as the installer has it.
fn patience() -> Duration {
    Duration::from_secs(std::env::var("PILL_HUB_HEALTH_TIMEOUT").ok().and_then(|s| s.parse().ok()).unwrap_or(30))
}

/// Sets the hub up as `form` says, saying each step. `window` is given a hub
/// that runs in this window alone.
pub fn provision(host: &Host, form: &Form, say: &dyn Fn(Said), window: &dyn Fn(Child)) {
    let failed = |step: Step, why: String| {
        let log = host.log(What::Hub, &form.folder(host), 8);
        let log = if step == Step::Workspace { Vec::new() } else { log };
        say(Said::Failed { step, why, log });
    };
    let data = form.folder(host);
    let user = form.service_user(host);
    let owner = user.as_deref().and_then(user_named);

    say(Said::Began(Step::Workspace));
    for program in ["pill-hub", "pill-watchdog"] {
        if !host.bin.join(program).is_file() {
            return failed(Step::Workspace, format!("{program} isn't beside pill in {}", host.bin.display()));
        }
    }
    if let Err(why) = host.make_data(&data, owner.as_ref()) {
        return failed(Step::Workspace, why);
    }
    let made = data.join("record.db").exists();
    if !made {
        let mut init = Command::new(host.bin.join("pill-hub"));
        init.arg("init").arg(format!("--workspace={}", form.workspace)).arg(format!("--owner={}", form.owner)).env("PILL_HUB_DATA", &data);
        if let Some(owner) = &owner {
            owner.runs(&mut init);
        }
        match run_command(&mut init, Duration::from_secs(60), |_| false) {
            Some(ran) if ran.ok => {}
            ran => return failed(Step::Workspace, ran.map(|ran| crate::text::clean(&ran.all)).filter(|why| !why.is_empty()).unwrap_or_else(|| "The workspace wasn't made".into())),
        }
    }
    say(Said::Done(Step::Workspace, if made { "Kept as it is".into() } else { form.workspace.clone() }));

    say(Said::Began(Step::Service));
    let was = host.written(What::Hub);
    let address = probe(&form.clients);
    // What answers there may be this very hub, about to be started again.
    let ours = was.as_ref().is_some_and(|w| w.env.get("PILL_HUB_CLIENTS").is_some_and(|at| probe(at) == address)) && host.service(What::Hub, crate::now_ms()).running;
    if !ours && taken(&address) {
        say(Said::Done(Step::Service, if form.background { host.manager_name().into() } else { "This window".into() }));
        return failed(Step::Hub, port_taken(&form.clients));
    }
    if !form.background && was.is_some() {
        if let Err(why) = host.act(What::Hub, Act::Remove) {
            return failed(Step::Service, why);
        }
    }
    let service = HubService { data: data.clone(), clients: form.clients.clone(), only: form.only, user, nodes: was.as_ref().and_then(|w| host.nodes_ours(w)).and_then(Host::nodes_at) };
    if form.background {
        if let Err(why) = host.write_hub(&service) {
            return failed(Step::Service, why);
        }
        say(Said::Done(Step::Service, host.manager_name().into()));
        say(Said::Began(Step::Hub));
        if let Err(why) = host.act(What::Hub, Act::Restart) {
            return failed(Step::Hub, why);
        }
    } else {
        match in_window(host, &service, owner.as_ref()) {
            Ok(child) => window(child),
            Err(why) => return failed(Step::Service, why),
        }
        say(Said::Done(Step::Service, "This window".into()));
        say(Said::Began(Step::Hub));
    }
    if wait_healthy(&address, |_| true).is_none() {
        let log = host.log(What::Hub, &data, 60).join("\n").to_ascii_lowercase();
        let why = if log.contains("address already in use") {
            port_taken(&form.clients)
        } else if log.contains("permission denied") || log.contains("read-only file system") {
            format!("Can't write to {}", form.data)
        } else if host.service(What::Hub, 0).running || !form.background {
            format!("No answer after {} seconds", patience().as_secs())
        } else {
            "Didn't start".into()
        };
        return failed(Step::Hub, why);
    }
    say(Said::Done(Step::Hub, "Running".into()));
    let hub = Hub { data: data.clone(), user: owner };
    let relay = form.relay.trim_end_matches('/');
    if relay != RELAY && !relay.is_empty() {
        if let Err(why) = hub.set_connection(json!({ "relay_url": relay })) {
            return failed(Step::Hub, why.said());
        }
    }
    if !form.only {
        say(Said::Began(Step::Node));
        let _ = hub.local_node(true);
        if wait_healthy(&address, |health| health.node_connected).is_none() {
            return failed(Step::Node, "Didn't connect".into());
        }
        say(Said::Done(Step::Node, "Running".into()));
    }
    if form.background && !host.root() && !host.mac {
        say(Said::Began(Step::AfterLogout));
        if !host.linger() {
            return say(Said::NeedsAdmin);
        }
        say(Said::Done(Step::AfterLogout, "Keeps running".into()));
    }
    say(Said::Finished);
}

fn port_taken(clients: &str) -> String {
    format!("Port {} is already in use", clients.rsplit(':').next().unwrap_or_default())
}

/// Whether something else listens at `address` already.
fn taken(address: &str) -> bool {
    let Ok(at) = address.to_socket_addrs() else { return false };
    at.into_iter().any(|at| matches!(TcpListener::bind(at), Err(err) if err.kind() == std::io::ErrorKind::AddrInUse))
}

/// The hub as a child of this window's, which ends with it.
fn in_window(host: &Host, service: &HubService, owner: Option<&crate::host::User>) -> Result<Child, String> {
    let log = service.data.join("logs");
    let _ = std::fs::create_dir_all(&log);
    let log = std::fs::File::create(log.join("pill-hub.window.log")).map_err(|err| err.to_string())?;
    let mut command = Command::new(host.bin.join("pill-watchdog"));
    command
        .args(["--parent-pid", &std::process::id().to_string(), "--", "pill-hub", "run"])
        .envs(host.hub_env(service, &[]))
        .stdin(Stdio::null())
        .stdout(log.try_clone().map_err(|err| err.to_string())?)
        .stderr(log);
    if let Some(owner) = owner {
        owner.runs(&mut command);
    }
    command.spawn().map_err(|err| format!("pill-watchdog didn't start: {err}"))
}

fn wait_healthy(address: &str, wanted: impl Fn(&Health) -> bool) -> Option<Health> {
    let until = Instant::now() + patience();
    loop {
        if let Some(health) = health(address).filter(|health| health.healthy && wanted(health)) {
            return Some(health);
        }
        if Instant::now() > until {
            return None;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// The hub's service as it is written now, to be written again changed.
pub fn current(written: &Written, host: &Host) -> HubService {
    let said = |name: &str| written.env.get(name).cloned();
    HubService {
        data: said("PILL_HUB_DATA").map_or_else(|| host.hub_data(), PathBuf::from),
        clients: said("PILL_HUB_CLIENTS").unwrap_or_else(|| CLIENTS.into()),
        only: said("PILL_HUB_LOCAL_NODE").is_some_and(|node| node == "off"),
        user: written.user.clone(),
        nodes: host.nodes_ours(written).and_then(Host::nodes_at),
    }
}

/// Writes the service changed and starts the hub again on it. One that does
/// not come up is put back as it was: a change never costs the hub.
fn change(host: &Host, was: &HubService, new: &HubService) -> Result<(), String> {
    host.write_hub(new)?;
    host.act(What::Hub, Act::Restart).and_then(|()| wait_healthy(&probe(&new.clients), |_| true).map(drop).ok_or_else(|| "The hub didn't start that way".to_owned())).map_err(|why| {
        let _ = host.write_hub(was);
        let _ = host.act(What::Hub, Act::Restart);
        wait_healthy(&probe(&was.clients), |_| true);
        format!("{why}. It runs as before")
    })
}

/// Hub + Node, or Hub only.
pub fn set_mode(host: &Host, hub: &Hub, only: bool) -> Result<(), String> {
    let written = host.written(What::Hub);
    if only {
        // First, so the node takes no more work while the hub stops.
        hub.local_node(false).map_err(|why| why.said())?;
    }
    let done = match &written {
        Some(written) => {
            let was = current(written, host);
            change(host, &was, &HubService { only, ..was.clone() })
        }
        // No service of ours to say it to: the hub's own switch alone.
        None => Ok(()),
    };
    match (only, done) {
        (false, Ok(())) => hub.local_node(true).map_err(|why| why.said()),
        (true, Err(why)) => {
            let _ = hub.local_node(true);
            Err(why)
        }
        (_, done) => done,
    }
}

/// What came of having machines on the tailnet join here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Machines {
    /// They can.
    Join,
    /// Once the hub is next started: agents are at work on it now.
    AfterRestart,
    /// It was left as it is.
    Left,
}

/// Has the hub take nodes at this machine's tailnet address, when it takes
/// them on this machine alone, its service is ours to write and no one set
/// it another way.
pub fn open_to_machines(host: &Host, hub: &Hub) -> Machines {
    let Some(written) = host.written(What::Hub).filter(|w| w.plain) else { return Machines::Left };
    if written.env.contains_key("PILL_HUB_NODES") && host.nodes_ours(&written).is_none() {
        return Machines::Left;
    }
    let Ok(now) = hub.now() else { return Machines::Left };
    if now.takes_machines() {
        return Machines::Join;
    }
    let Some(nodes) = tailscale::address().filter(|ip| is_here(*ip)).and_then(Host::nodes_at) else { return Machines::Left };
    let was = current(&written, host);
    let new = HubService { nodes: Some(nodes), ..was.clone() };
    // A restart ends what runs here: never for this alone.
    if hub.agents_here(now.local_node.as_deref()).map_or(true, |n| n > 0) {
        return if host.write_hub(&new).is_ok() { Machines::AfterRestart } else { Machines::Left };
    }
    if change(host, &was, &new).is_ok() { Machines::Join } else { Machines::Left }
}

/// Starts the hub's service. One told to take nodes at a tailnet address
/// this machine does not have now (Tailscale off, or signed in as another)
/// could not start at all: it is given today's, or none.
pub fn start(host: &Host) -> Result<(), String> {
    if let Some(written) = host.written(What::Hub).filter(|w| w.plain) {
        if host.nodes_ours(&written).is_some_and(|ip| !is_here(ip)) {
            let nodes = tailscale::address().filter(|ip| is_here(*ip)).and_then(Host::nodes_at);
            host.write_hub(&HubService { nodes, ..current(&written, host) })?;
            // Its watchdog runs, trying the address that is gone again and
            // again: to start that would change nothing.
            return host.act(What::Hub, Act::Restart);
        }
    }
    host.act(What::Hub, Act::Start)
}

/// What answers at an address a person typed. One request, to it alone and
/// only when they ask (`SECURITY.md`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answers {
    Pill,
    SomethingElse,
    Nothing,
}

pub fn ask_address(url: &str) -> Answers {
    if check_https(url).is_err() {
        return Answers::Nothing;
    }
    let to = format!("{}/healthz", url.trim_end_matches('/'));
    // `-q` first: no `.curlrc` adds to it. No redirect is followed.
    let ran = tailscale::run("curl", &["-q", "--globoff", "--proto", "=https", "-sS", "--max-time", "8", "--max-filesize", "65536", "-A", "pill", "--", &to], Duration::from_secs(10), |_| false);
    match ran {
        Some(ran) if ran.ok => if crate::hub::health_of(&ran.out).is_some() { Answers::Pill } else { Answers::SomethingElse },
        _ => Answers::Nothing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_typed_is_held_to_what_it_can_be() {
        for ok in ["127.0.0.1:7420", "0.0.0.0:80", "atlas.lan:7420", "[::1]:7420", "localhost:1"] {
            assert_eq!(check_clients(ok), Ok(()), "{ok}");
        }
        for bad in ["", "7420", "127.0.0.1", "127.0.0.1:0", "127.0.0.1:70000", "300.0.0.1:1", "a b:1", "[::g]:1", "-a:1", "h:+1", "h:1\n"] {
            assert!(check_clients(bad).is_err(), "{bad:?}");
        }
        for bad in ["http://a", "https://", "https:///x", "https://a b", "a", "https://a\"b"] {
            assert!(check_https(bad).is_err(), "{bad}");
        }
        assert_eq!(check_https("https://pill.example.com:8443/x"), Ok(()));
        assert!(check_folder("~/x").is_ok() && check_folder("/srv/../etc").is_err() && check_folder("x").is_err());
    }

    #[test]
    fn a_hub_on_every_address_is_asked_on_this_machine() {
        assert_eq!(probe("0.0.0.0:7420"), "127.0.0.1:7420");
        assert_eq!(probe("[::]:7420"), "[::1]:7420");
        assert_eq!(probe("192.168.1.2:7420"), "192.168.1.2:7420");
    }

    #[test]
    fn a_port_in_use_is_known_before_the_hub_is_started_on_it() {
        let held = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = held.local_addr().unwrap().to_string();
        assert!(taken(&at));
        drop(held);
        assert!(!taken(&at));
    }
}
