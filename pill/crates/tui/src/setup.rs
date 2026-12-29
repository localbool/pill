//! Setting this machine's hub up, and changing how it runs: the work behind
//! the screens, a step at a time.

use std::net::{Ipv4Addr, TcpListener, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::Child;
use std::time::{Duration, Instant};

use serde_json::json;

use crate::aside;
use crate::host::{is_here, user_named, Act, Host, HubService, User, What, Written, CANT_WRITE, CLIENTS};
use crate::hub::{health, Error, Health, Hub, Link, Now, Way};
use crate::tailscale::{self, run_command, Tailscale};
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
    /// Where the relay is, once a person said so: none leaves the hub's own
    /// as it is.
    pub relay: Option<String>,
    /// Where a hub whose service was removed took nodes on the tailnet.
    pub nodes: Option<Ipv4Addr>,
}

/// How a hub ran whose service was removed, or that runs in a window: kept
/// in its folder, so its service comes back the same. For a service user's
/// hub that user wrote it, so each value is held to what it can be.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Kept {
    only: bool,
    clients: Option<String>,
    nodes: Option<Ipv4Addr>,
}

impl Kept {
    fn read(text: &str) -> Kept {
        let said: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
        Kept {
            only: said["hub_only"] == true,
            clients: said["address"].as_str().filter(|at| check_clients(at).is_ok()).map(Into::into),
            nodes: said["nodes_address"].as_str().and_then(Host::tailnet_nodes),
        }
    }

    /// None where nothing was kept.
    fn of(host: &Host, data: &Path) -> Option<Kept> {
        let user = aside::keeper(host.root(), data, None).ok()?;
        Some(aside::kept(user.as_ref(), data)).filter(|text| !text.is_empty()).map(|text| Kept::read(&text))
    }
}

/// Keeps how `service` runs, by whoever it runs as.
fn keep(service: &HubService, owner: Option<&User>) -> bool {
    let nodes = service.nodes.as_deref().and_then(Host::tailnet_nodes).and_then(Host::nodes_at);
    let text = json!({ "hub_only": service.only, "address": service.clients, "nodes_address": nodes });
    aside::keeps(owner, &service.data, Some(&text.to_string()))
}

pub const RELAY: &str = "https://pill.link";

impl Form {
    /// Today's values where there is a hub, or those its service had when it
    /// was removed, else the defaults.
    pub fn of(host: &Host, manager: bool, given: &crate::Given) -> Form {
        let written = host.written(What::Hub);
        let said = |name: &str| written.as_ref().and_then(|w| w.env.get(name)).cloned();
        let shown = |path: &Path| tilde(&path.display().to_string(), &host.home.display().to_string());
        let kept = if written.is_some() { Kept::default() } else { Kept::of(host, &given.data.clone().unwrap_or_else(|| host.hub_data())).unwrap_or_default() };
        Form {
            only: given.hub_only || kept.only || said("PILL_HUB_LOCAL_NODE").is_some_and(|node| node == "off"),
            background: manager,
            workspace: "My hive".into(),
            owner: host.me.name.clone(),
            data: shown(&given.data.clone().or_else(|| said("PILL_HUB_DATA").map(PathBuf::from)).unwrap_or_else(|| host.hub_data())),
            clients: said("PILL_HUB_CLIENTS").or(kept.clients).unwrap_or_else(|| CLIENTS.into()),
            user: Form::runs_as(host, written.as_ref(), given).unwrap_or_else(|| host.me.name.clone()),
            relay: None,
            nodes: kept.nodes,
        }
    }

    /// Whom the hub's service runs as, or did: with the service removed, its
    /// folder is still that user's, and root is not to take it over. Only
    /// what is offered: `provision` holds the answer to it.
    fn runs_as(host: &Host, written: Option<&Written>, given: &crate::Given) -> Option<String> {
        match written {
            Some(written) => written.user.clone(),
            None => {
                let data = given.data.clone().unwrap_or_else(|| host.hub_data());
                aside::keeper(host.root(), &data, None).ok().flatten().map(|user| user.name)
            }
        }
    }

    /// Takes up how the hub in the folder now named ran before its service
    /// was removed, all of it: whether anything was kept there to say so.
    /// Where nodes are taken goes with the folder either way.
    pub fn comes_back(&mut self, host: &Host) -> bool {
        let kept = Kept::of(host, &self.folder(host));
        self.nodes = kept.as_ref().and_then(|kept| kept.nodes);
        let Some(kept) = kept else { return false };
        self.only = kept.only;
        self.clients = kept.clients.unwrap_or_else(|| CLIENTS.into());
        true
    }

    pub fn folder(&self, host: &Host) -> PathBuf {
        aside::itself(&match self.data.strip_prefix('~') {
            Some(rest) if rest.is_empty() || rest.starts_with('/') => host.home.join(rest.trim_start_matches('/')),
            _ => PathBuf::from(&self.data),
        })
    }

    /// The user the service runs as, when it is not the one setting it up.
    fn service_user(&self, host: &Host) -> Option<String> {
        (host.root() && self.user != host.me.name).then(|| self.user.clone())
    }
}

pub fn check_name(text: &str) -> Result<(), &'static str> {
    if text.trim().is_empty() || text.chars().any(char::is_control) { Err("Give it a name") } else { Ok(()) }
}

pub fn check_folder(text: &str) -> Result<(), &'static str> {
    // It goes in a service's file, where a line break is a line of its own.
    if text.chars().any(char::is_control) {
        return Err("Use one line, with no control characters");
    }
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

/// The setting another choice of which has it start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fix {
    Address,
    Folder,
}

/// Why something failed, and what to change where that is known.
struct Why {
    said: String,
    fix: Option<Fix>,
}

impl From<String> for Why {
    fn from(said: String) -> Why {
        Why { said, fix: None }
    }
}

/// What setting up says as it goes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Said {
    Began(Step),
    Done(Step, String),
    Failed { step: Step, why: String, fix: Option<Fix>, log: Vec<String> },
    /// The workspace was made where another may have been lost: what was
    /// kept of that one, and where.
    Warned(String),
    /// Only an administrator can have it run on after a logout.
    NeedsAdmin,
    /// Nothing is done: so many agents at work here would be stopped, or an
    /// unknown number.
    Stops(Option<usize>),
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

/// Why the hub did not come up as `clients` says, out of what it wrote.
fn why_not(host: &Host, form: &Form) -> Why {
    let log = host.log(What::Hub, &form.folder(host), 60).join("\n").to_ascii_lowercase();
    if log.contains("address already in use") {
        port_taken(&form.clients)
    } else if log.contains("permission denied") || log.contains("read-only file system") {
        Why { said: format!("{CANT_WRITE} {}", form.data), fix: Some(Fix::Folder) }
    } else if host.service(What::Hub, 0).running || !form.background {
        format!("No answer after {} seconds", patience().as_secs()).into()
    } else {
        "Didn't start".to_owned().into()
    }
}

/// What `pill-hub init` warned of on its line (`out`), if it did.
fn warned(out: &str) -> Option<String> {
    let said: serde_json::Value = serde_json::from_str(out.trim()).ok()?;
    said["warning"].as_str().map(crate::text::clean).filter(|warning| !warning.is_empty())
}

/// Sets the hub up as `form` says, saying each step. `window` is given a hub
/// that runs in this window alone. A hub that ran before and does not come
/// up changed is put back as it was. `stops` is asked before one with agents
/// at work is stopped at all; `unheard`: the last start here is not up yet, so
/// one there is no word from has none.
pub fn provision(host: &Host, form: &Form, unheard: bool, say: &dyn Fn(Said), stops: &dyn Fn(Option<usize>) -> bool, window: &dyn Fn(Child)) {
    let failed = |step: Step, why: Why| {
        // Only what a hub wrote of its own start says more.
        let log = if matches!(step, Step::Workspace | Step::Service) { Vec::new() } else { last_of(host.log(What::Hub, &form.folder(host), 60)) };
        say(Said::Failed { step, why: why.said, fix: why.fix, log });
    };
    let data = form.folder(host);
    let user = form.service_user(host);
    let owner = match user.as_deref().map(|name| user_named(name).ok_or_else(|| format!("There's no user {name} here"))) {
        None => None,
        Some(Ok(owner)) => Some(owner),
        Some(Err(why)) => return failed(Step::Workspace, why.into()),
    };

    say(Said::Began(Step::Workspace));
    for program in ["pill-hub", "pill-watchdog"] {
        if !host.bin.join(program).is_file() {
            return failed(Step::Workspace, format!("{program} isn't beside pill in {}", host.bin.display()).into());
        }
    }
    if let Err(why) = check_folder(&data.display().to_string()) {
        return failed(Step::Workspace, why.to_owned().into());
    }
    if let Err(said) = host.make_data(&data, owner.as_ref()) {
        // Its other faults say themselves what to choose.
        let fix = said.starts_with(CANT_WRITE).then_some(Fix::Folder);
        return failed(Step::Workspace, Why { said, fix });
    }
    let made = std::fs::symlink_metadata(data.join("record.db")).is_ok();
    if !made {
        let mut init = aside::command(owner.as_ref(), &host.bin.join("pill-hub"));
        init.arg("init").arg(format!("--workspace={}", form.workspace)).arg(format!("--owner={}", form.owner)).env("PILL_HUB_DATA", &data);
        match run_command(&mut init, Duration::from_secs(60), |_| false) {
            Some(ran) if ran.ok => {
                if let Some(warning) = warned(&ran.out) {
                    say(Said::Warned(warning));
                }
            }
            ran => return failed(Step::Workspace, ran.map(|ran| crate::text::clean(&ran.all)).filter(|why| !why.is_empty()).unwrap_or_else(|| "The workspace wasn't made".into()).into()),
        }
    }
    say(Said::Done(Step::Workspace, if made { "Kept as it is".into() } else { form.workspace.clone() }));

    say(Said::Began(Step::Service));
    let written = host.written(What::Hub);
    let was = written.as_ref().map(|written| current(written, host));
    // Asked first of all: nothing is stopped, or written over, that a person
    // changed by hand.
    if let Err(why) = host.hub_is_ours() {
        return failed(Step::Service, why.into());
    }
    let address = probe(&form.clients);
    // What answers there may be this very hub, about to be started again.
    let runs = host.service(What::Hub, crate::now_ms()).running;
    let ours = runs && was.as_ref().is_some_and(|was| probe(&was.clients) == address);
    if !ours && taken(&address) {
        say(Said::Done(Step::Service, if form.background { host.manager_name().into() } else { "This window".into() }));
        return failed(Step::Hub, port_taken(&form.clients));
    }
    let service = HubService { data: data.clone(), clients: form.clients.clone(), only: form.only, user, nodes: written.as_ref().map_or(form.nodes, |w| host.nodes_ours(w)).and_then(nodes_today) };
    let same = form.background && ours && was.as_ref() == Some(&service) && health(&address).is_some_and(|health| health.healthy);
    if let Some(was) = was.as_ref().filter(|_| runs && !same) {
        let hub = Hub { user: aside::keeper(host.root(), &was.data, was.user.as_deref()), data: was.data.clone() };
        let agents = at_work(hub.now().and_then(|now| hub.agents_here(now.local_node.as_deref())), unheard);
        if agents != Some(0) && !stops(agents) {
            return;
        }
    }
    // By its own word: a service whose hub fails as it starts is said to run
    // too, between two tries.
    let ran = runs && was.as_ref().is_some_and(|was| healthy_within(ANSWERS, &probe(&was.clients), |_| true).is_some());
    // Back as it was, and whether it is, said after why. One that did not run
    // is not started, or spoken of: only its settings come back, where they
    // are not the ones that are written.
    let undo = |why: Why| match &was {
        Some(was) if ran => Why { said: put_back(host, was, &why.said), ..why },
        Some(was) if *was != service || !form.background => {
            let _ = host.act(What::Hub, Act::Stop);
            let _ = host.write_hub(was);
            why
        }
        _ => why,
    };
    if form.background {
        if !same {
            if let Err(why) = host.write_hub(&service) {
                return failed(Step::Service, why.into());
            }
        }
        say(Said::Done(Step::Service, host.manager_name().into()));
        say(Said::Began(Step::Hub));
        // As it was already, and well: nothing is gained by stopping it.
        if !same {
            if let Err(why) = host.act(What::Hub, Act::Restart) {
                return failed(Step::Hub, undo(why.into()));
            }
        }
    } else {
        let kept = host.kept(&service);
        // For its service to come back to: it runs all the same without.
        keep(&service, owner.as_ref());
        if was.is_some() {
            if let Err(why) = host.act(What::Hub, Act::Remove) {
                return failed(Step::Service, why.into());
            }
        }
        match in_window(host, &service, &kept, owner.as_ref()) {
            Ok(child) => window(child),
            Err(why) => return failed(Step::Service, undo(why.into())),
        }
        say(Said::Done(Step::Service, "This window".into()));
        say(Said::Began(Step::Hub));
    }
    if wait_healthy(&address, |_| true).is_none() {
        let why = why_not(host, form);
        // Its own window's hub is the window's to end.
        return failed(Step::Hub, if form.background { undo(why) } else { why });
    }
    say(Said::Done(Step::Hub, "Running".into()));
    if form.background {
        // Its service says how it runs now.
        aside::keeps(owner.as_ref(), &data, None);
    }
    let hub = Hub { data: data.clone(), user: Ok(owner) };
    // Only one a person typed here: the hub's own is not known while it is
    // stopped, and devices paired through it would be cut off from it.
    if let Some(relay) = &form.relay {
        let relay = relay.trim_end_matches('/');
        if let Err(why) = hub.set_connection(json!({ "relay_url": if relay == RELAY { "" } else { relay } })) {
            return failed(Step::Hub, why.said().into());
        }
    }
    if !form.only {
        say(Said::Began(Step::Node));
        let _ = hub.local_node(true);
        if wait_healthy(&address, |health| health.node_connected).is_none() {
            return failed(Step::Node, "Didn't connect".to_owned().into());
        }
        say(Said::Done(Step::Node, "Running".into()));
    }
    if form.background && host.lingering() {
        say(Said::Began(Step::AfterLogout));
        if !host.linger() {
            return say(Said::NeedsAdmin);
        }
        say(Said::Done(Step::AfterLogout, "Keeps running".into()));
    }
    say(Said::Finished);
}

/// How many agents a hub about to be stopped has at work, as far as it is
/// known. Its service is said to run while its hub fails to, again and again:
/// one just started here that nothing answers for has none, as they end with
/// their hub. Any other silence is no answer.
fn at_work(counted: Result<usize, Error>, unheard: bool) -> Option<usize> {
    match counted {
        Err(Error::Down(_)) if unheard => Some(0),
        counted => counted.ok(),
    }
}

/// How long a hub that runs is given to say so.
const ANSWERS: Duration = Duration::from_secs(3);

/// The end of a log, for the card that says why: a line written over and over,
/// by a hub that was started again and again, is there once.
fn last_of(mut log: Vec<String>) -> Vec<String> {
    log.dedup();
    log.split_off(log.len().saturating_sub(8))
}

fn port_taken(clients: &str) -> Why {
    Why { said: format!("Port {} is already in use", clients.rsplit(':').next().unwrap_or_default()), fix: Some(Fix::Address) }
}

/// Whether something else listens at `address` already.
fn taken(address: &str) -> bool {
    let Ok(at) = address.to_socket_addrs() else { return false };
    at.into_iter().any(|at| matches!(TcpListener::bind(at), Err(err) if err.kind() == std::io::ErrorKind::AddrInUse))
}

/// The hub as a child of this window's, which ends with it.
fn in_window(host: &Host, service: &HubService, kept: &[(String, String)], owner: Option<&User>) -> Result<Child, String> {
    let mut command = aside::in_window(owner, &service.data, &host.bin.join("pill-watchdog")).map_err(|err| err.to_string())?;
    command.args(["--parent-pid", &std::process::id().to_string(), "--", "pill-hub", "run"]).envs(host.hub_env(service, kept));
    if let Some(nodes) = &service.nodes {
        command.env("PILL_HUB_NODES", nodes);
    }
    command.spawn().map_err(|err| format!("pill-watchdog didn't start: {err}"))
}

fn wait_healthy(address: &str, wanted: impl Fn(&Health) -> bool) -> Option<Health> {
    healthy_within(patience(), address, wanted)
}

fn healthy_within(limit: Duration, address: &str, wanted: impl Fn(&Health) -> bool) -> Option<Health> {
    let until = Instant::now() + limit;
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

/// Puts the hub back as `was`, and says so after `why`: that it runs only
/// when it does.
fn put_back(host: &Host, was: &HubService, why: &str) -> String {
    let back = host.write_hub(was).and_then(|()| host.act(What::Hub, Act::Restart)).is_ok_and(|()| wait_healthy(&probe(&was.clients), |_| true).is_some());
    format!("{}. {}", why.trim_end_matches('.'), if back { "It runs as before" } else { "Your old settings didn't start either" })
}

/// Writes the service changed and starts the hub again on it. One that does
/// not come up is put back as it was: a change never costs the hub.
fn change(host: &Host, was: &HubService, new: &HubService) -> Result<(), String> {
    // Refused, it has changed nothing.
    host.write_hub(new)?;
    host.act(What::Hub, Act::Restart)
        .and_then(|()| wait_healthy(&probe(&new.clients), |_| true).map(drop).ok_or_else(|| "The hub didn't start that way".to_owned()))
        .map_err(|why| put_back(host, was, &why))
}

/// Where the hub is to take nodes now: at this machine's tailnet address of
/// today, if that is where `pill` had it take them. One it was signed in
/// with before is not this machine's any more. With Tailscale away it is
/// left as it is: the hub waits for the address, and runs meanwhile.
fn nodes_today(ours: Ipv4Addr) -> Option<String> {
    if is_here(ours) {
        return Host::nodes_at(ours);
    }
    let today = tailscale::address().filter(|ip| is_here(*ip));
    Host::nodes_at(today.unwrap_or(ours))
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
            change(host, &was, &HubService { only, nodes: host.nodes_ours(written).and_then(nodes_today), ..was.clone() })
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

/// Where the hub is to be told to take nodes, or what holds as it is. One
/// that waits for an address takes no node there: with Tailscale signed in
/// to another tailnet since, that address never comes back.
fn nodes_wanted(now: &Now, today: impl Fn() -> Option<String>) -> Result<String, Machines> {
    if now.takes_machines() && !now.nodes_waiting {
        return Err(Machines::Join);
    }
    match today() {
        // Back a moment ago: the hub is about to see it.
        Some(at) if now.nodes.as_deref() == Some(at.as_str()) => Err(Machines::Join),
        Some(at) => Ok(at),
        None => Err(Machines::Left),
    }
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
    let today = || tailscale::address().filter(|ip| is_here(*ip)).and_then(Host::nodes_at);
    let nodes = match nodes_wanted(&now, today) {
        Ok(nodes) => nodes,
        Err(as_it_is) => return as_it_is,
    };
    let was = current(&written, host);
    let new = HubService { nodes: Some(nodes), ..was.clone() };
    // A restart ends what runs here: never for this alone.
    if hub.agents_here(now.local_node.as_deref()).map_or(true, |n| n > 0) {
        return if host.write_hub(&new).is_ok() { Machines::AfterRestart } else { Machines::Left };
    }
    if change(host, &was, &new).is_ok() { Machines::Join } else { Machines::Left }
}

/// Starts, stops or removes a service. A hub started or started again is
/// first told today's tailnet address, where it takes nodes at one. How one
/// ran that is removed is kept, for `Form::of`.
pub fn act(host: &Host, what: What, act: Act) -> Result<(), String> {
    if what == What::Hub && act == Act::Remove {
        let Some(written) = host.written(What::Hub) else { return host.act(what, act) };
        let was = current(&written, host);
        let kept = written.plain && aside::keeper(host.root(), &was.data, written.user.as_deref()).is_ok_and(|owner| keep(&was, owner.as_ref()));
        host.act(what, act)?;
        // With its folder gone as well, there is nothing to come back to.
        return if kept || !was.data.exists() { Ok(()) } else { Err("The service is removed, but its mode and address couldn't be kept".into()) };
    }
    if what == What::Hub && matches!(act, Act::Start | Act::Restart) {
        if let Some(written) = host.written(What::Hub).filter(|w| w.plain) {
            let was = current(&written, host);
            let nodes = host.nodes_ours(&written).and_then(nodes_today);
            // One changed by hand is started as it is.
            if nodes != was.nodes && host.write_hub(&HubService { nodes, ..was }).is_ok() {
                return host.act(What::Hub, Act::Restart);
            }
        }
    }
    host.act(what, act)
}

/// Makes a pairing link. One over the tailnet only once the hub has looked
/// at Tailscale again: the address it keeps may be from before it was
/// signed out, and a code for it would open nothing. Not asked where
/// Tailscale does not answer: then the address may well be good.
pub fn pair_link(hub: &Hub, via: Way, replaces: Option<&str>) -> Result<Link, Error> {
    if via == Way::Tailscale {
        let port = hub.now()?.port().unwrap_or(7420);
        if tailscale::look(port) != Tailscale::NotAnswering {
            match hub.refresh() {
                Ok(_) if hub.now()?.on(Way::Tailscale) => {}
                Ok(_) => return Err(Error::Refused("Tailscale isn't sharing this hub now".into())),
                // What the hub has stands: Tailscale is silent, or the hub
                // is from before it could look again.
                Err(Error::Tailscale | Error::Older) => {}
                Err(why) => return Err(why),
            }
        }
    }
    hub.pair_link(via, replaces)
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
        for bad in ["/srv/pill\nExecStart=/bin/sh", "/srv\r/pill", "/srv/\u{1b}[2J"] {
            assert!(check_folder(bad).is_err(), "{bad:?}");
        }
        assert!(check_name("My\nhive").is_err());
        assert!(check_folder("~/x").is_ok() && check_folder("/srv/../etc").is_err() && check_folder("x").is_err());
    }

    #[test]
    fn how_a_removed_service_ran_comes_back_and_nothing_else_does() {
        let root = std::env::temp_dir().join(format!("pill-tui-setup-kept-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let host = crate::host::tests::host(false, &root);
        let given = crate::tests::given(crate::Asked::Service);
        let given = crate::Given { data: Some(root.clone()), ..given };
        let form = Form::of(&host, true, &given);
        assert_eq!((form.only, form.clients.as_str(), form.nodes), (false, CLIENTS, None));
        let service = HubService { data: root.clone(), clients: "192.168.1.2:9000".into(), only: true, user: None, nodes: Some("100.101.102.103:7421".into()) };
        assert!(keep(&service, None));
        let form = Form::of(&host, true, &given);
        assert_eq!((form.only, form.clients.as_str(), form.nodes), (true, "192.168.1.2:9000", Some("100.101.102.103".parse().unwrap())));
        // A line of a unit's own, an address anyone could reach.
        let kept = Kept::read(r#"{"hub_only":"yes","address":"h:1\nUser=root","nodes_address":"0.0.0.0:7421","data":"/etc"}"#);
        assert_eq!(kept, Kept::default());
        assert_eq!(Kept::read("no"), Kept::default());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_init_warned_of_is_heard_and_only_that() {
        for quiet in ["", "no", r#"{"ok":true,"owner":"mem_1"}"#, r#"{"ok":true,"warning":""}"#] {
            assert_eq!(warned(quiet), None, "{quiet}");
        }
        let line = json!({ "ok": true, "owner": "mem_1", "warning": "kept in /srv/\u{1b}[2Jbackups/pre-0.2.0" });
        assert_eq!(warned(&format!("{line}\n")).as_deref(), Some("kept in /srv/backups/pre-0.2.0"));
    }

    #[test]
    fn a_hub_on_every_address_is_asked_on_this_machine() {
        assert_eq!(probe("0.0.0.0:7420"), "127.0.0.1:7420");
        assert_eq!(probe("[::]:7420"), "[::1]:7420");
        assert_eq!(probe("192.168.1.2:7420"), "192.168.1.2:7420");
    }

    #[test]
    fn a_hub_that_waits_for_another_tailnets_address_is_given_todays() {
        let at = |nodes: &str, waiting: bool| Now { nodes: Some(nodes.into()), nodes_waiting: waiting, ..Now::default() };
        let today = || Some("100.101.102.103:7421".to_owned());
        assert_eq!(nodes_wanted(&at("127.0.0.1:41000", false), today), Ok("100.101.102.103:7421".into()));
        assert_eq!(nodes_wanted(&at("100.99.1.1:7421", false), today), Err(Machines::Join));
        assert_eq!(nodes_wanted(&at("100.99.1.1:7421", true), today), Ok("100.101.102.103:7421".into()));
        assert_eq!(nodes_wanted(&at("100.101.102.103:7421", true), today), Err(Machines::Join), "it is back");
        assert_eq!(nodes_wanted(&at("100.99.1.1:7421", true), || None), Err(Machines::Left));
    }

    #[test]
    fn only_a_hub_just_started_and_not_up_has_no_agents_unasked() {
        let down = || Err(Error::Down("no such file".into()));
        assert_eq!(at_work(down(), true), Some(0));
        assert_eq!(at_work(down(), false), None);
        for unheard in [true, false] {
            assert_eq!(at_work(Ok(2), unheard), Some(2));
            assert_eq!(at_work(Err(Error::Slow), unheard), None);
            assert_eq!(at_work(Err(Error::Refused("no".into())), unheard), None);
        }
    }

    #[test]
    fn a_line_a_hub_wrote_at_each_try_is_shown_once() {
        let log = |lines: &[&str]| lines.iter().map(|line| (*line).to_owned()).collect::<Vec<_>>();
        assert_eq!(last_of(log(&["up", "in use", "in use", "in use", "in use"])), log(&["up", "in use"]));
        assert_eq!(last_of(log(&["a", "b", "a", "b"])), log(&["a", "b", "a", "b"]), "only one after another");
        // The last eight there are once that is done.
        let long: Vec<String> = (0..10).flat_map(|n| [format!("line {n}"), format!("line {n}")]).collect();
        assert_eq!(last_of(long), (2..10).map(|n| format!("line {n}")).collect::<Vec<_>>());
        assert!(last_of(Vec::new()).is_empty());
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
