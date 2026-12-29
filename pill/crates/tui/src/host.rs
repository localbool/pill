//! This machine: whose it is, where Pill's programs are, and the hub and
//! node it keeps running, under systemd (Linux) or launchd (macOS).
//!
//! The units and plists are those `scripts/install.sh` writes, byte for
//! byte (a test holds them to it), so an upgrade by the installer finds
//! nothing changed and drains the hub rather than restarting it.

use std::collections::BTreeMap;
use std::ffi::CString;
use std::io::Write;
use std::net::Ipv4Addr;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use crate::aside;
use crate::tailscale::{found, is_tailnet, run, run_command, Ran};
use crate::text::clean;

/// The port machines on the tailnet join at.
pub const NODES_PORT: u16 = 7421;
pub const CLIENTS: &str = "127.0.0.1:7420";
/// How the word of a data folder that can't be used begins.
pub const CANT_WRITE: &str = "Can't write to";
const QUICK: Duration = Duration::from_secs(10);
/// A tailnet address the hub takes nodes at is there once Tailscale is up:
/// asked for in this order, and waited for by the hub all the same.
const HUB_AFTER: &str = "network-online.target tailscaled.service";
const AFTER: &str = "network-online.target";
/// A stop drains the hub first, and systemd waits for it.
const STOPPING: Duration = Duration::from_secs(120);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct User {
    pub name: String,
    pub uid: u32,
    pub gid: u32,
    pub home: PathBuf,
}

fn user(find: impl Fn(*mut libc::passwd, *mut libc::c_char, usize, *mut *mut libc::passwd) -> libc::c_int) -> Option<User> {
    let mut held = vec![0 as libc::c_char; 16 * 1024];
    let mut found = std::ptr::null_mut();
    // SAFETY: passwd is plain data; the call fills it with pointers into
    // `held`, which outlives every read of them below.
    unsafe {
        let mut entry: libc::passwd = std::mem::zeroed();
        if find(&mut entry, held.as_mut_ptr(), held.len(), &mut found) != 0 || found.is_null() {
            return None;
        }
        let text = |p: *const libc::c_char| std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned();
        Some(User { name: text(entry.pw_name), uid: entry.pw_uid, gid: entry.pw_gid, home: PathBuf::from(text(entry.pw_dir)) })
    }
}

pub fn user_named(name: &str) -> Option<User> {
    let name = CString::new(name).ok()?;
    // SAFETY: as `user` says; the name outlives the call.
    user(|entry, held, long, found| unsafe { libc::getpwnam_r(name.as_ptr(), entry, held, long, found) })
}

pub fn user_of(uid: u32) -> Option<User> {
    // SAFETY: as `user` says.
    user(|entry, held, long, found| unsafe { libc::getpwuid_r(uid, entry, held, long, found) })
}

/// The hub's service, or the node's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum What {
    Hub,
    Node,
}

/// What is asked of a service.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Act {
    Start,
    Stop,
    Restart,
    Remove,
}

#[derive(Clone, Debug)]
pub struct Host {
    pub mac: bool,
    pub me: User,
    pub home: PathBuf,
    /// The machine's own name.
    pub name: String,
    /// Where Pill's programs are.
    pub bin: PathBuf,
    /// Where units or plists go.
    pub units: PathBuf,
}

/// What a hub's service is to say.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HubService {
    pub data: PathBuf,
    pub clients: String,
    pub only: bool,
    pub user: Option<String>,
    /// Where nodes are taken: on macOS in the plist; on Linux in a drop-in,
    /// which an installer run later leaves alone.
    pub nodes: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NodeService {
    pub hub: String,
    pub data: PathBuf,
    pub user: Option<String>,
}

/// What a unit or a plist (with its drop-ins) says now.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Written {
    pub env: BTreeMap<String, String>,
    pub user: Option<String>,
    /// All of it was read as this writes it. A unit written by hand another
    /// way is shown, and never written over.
    pub plain: bool,
}

/// How a service stands.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Service {
    pub written: Option<Written>,
    pub running: bool,
    /// Meant to run: it does, or its manager is about to start it again.
    pub on: bool,
    pub since_ms: Option<i64>,
    /// Kept running after its user logs out: none where there is no asking.
    pub lingers: Option<bool>,
}

impl Host {
    pub fn here() -> Result<Host, String> {
        // SAFETY: takes nothing and cannot fail.
        let uid = unsafe { libc::geteuid() };
        let me = user_of(uid).ok_or("this user has no name here")?;
        let mac = cfg!(target_os = "macos");
        let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
        let home = var("HOME").unwrap_or_else(|| me.home.clone());
        let exe = std::env::current_exe().map_err(|err| err.to_string())?;
        let units = match (mac, uid) {
            (false, 0) => PathBuf::from("/etc/systemd/system"),
            (false, _) => var("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config")).join("systemd/user"),
            (true, 0) => PathBuf::from("/Library/LaunchDaemons"),
            (true, _) => home.join("Library/LaunchAgents"),
        };
        let bin = exe.parent().map(Path::to_owned).unwrap_or_default();
        let name = [("scutil", ["--get", "LocalHostName"].as_slice()), ("hostname", ["-s"].as_slice()), ("uname", ["-n"].as_slice())]
            .into_iter()
            .filter(|(program, _)| mac || *program != "scutil")
            .find_map(|(program, args)| run(program, args, QUICK, |_| false).filter(|ran| ran.ok).map(|ran| clean(&ran.out)).filter(|name| !name.is_empty()))
            .unwrap_or_else(|| "this machine".into());
        Ok(Host { mac, me, home, name: name.split('.').next().unwrap_or_default().to_owned(), bin, units })
    }

    pub fn root(&self) -> bool {
        self.me.uid == 0
    }

    fn share(&self) -> PathBuf {
        self.bin.parent().unwrap_or(Path::new("/")).join("share/pill")
    }

    /// Where the hub's data goes when no one says.
    pub fn hub_data(&self) -> PathBuf {
        match (self.root(), self.mac) {
            (true, true) => "/Library/Application Support/Pill/hub".into(),
            (true, false) => "/var/lib/pill-hub".into(),
            _ => std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()).map_or_else(|| self.home.join(".local/share"), PathBuf::from).join("pill-hub"),
        }
    }

    pub fn node_data(&self) -> PathBuf {
        match (self.root(), self.mac) {
            (true, true) => "/Library/Application Support/Pill/node".into(),
            (true, false) => "/var/lib/pill-node".into(),
            _ => self.home.join(".pill/node"),
        }
    }

    pub fn node_program(&self) -> PathBuf {
        let app = self.share().join("PillNode.app/Contents/MacOS/pill-node");
        if self.mac && runs(&app) { app } else { self.bin.join("pill-node") }
    }

    pub fn unit(&self, what: What) -> PathBuf {
        self.units.join(match (self.mac, what) {
            (false, What::Hub) => "pill-hub.service",
            (false, What::Node) => "pill-node.service",
            (true, What::Hub) => "dev.pill.hub.plist",
            (true, What::Node) => "dev.pill.node.plist",
        })
    }

    /// Ours alone among the hub's drop-ins: where machines on the tailnet
    /// join.
    fn nodes_drop_in(&self) -> PathBuf {
        self.units.join("pill-hub.service.d/pill-nodes.conf")
    }

    // ------------------------------------------------------- what is written

    fn path_line(&self) -> String {
        format!("{}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", self.bin.display())
    }

    /// The hub's variables. `kept` are a person's own ([`Host::kept`]).
    pub fn hub_env(&self, hub: &HubService, kept: &[(String, String)]) -> Vec<(String, String)> {
        let share = self.share();
        let mut env = vec![("PILL_HUB_DATA".to_owned(), hub.data.display().to_string()), ("PILL_HUB_CLIENTS".to_owned(), hub.clients.clone())];
        if let (true, Some(nodes)) = (self.mac, &hub.nodes) {
            env.push(("PILL_HUB_NODES".into(), nodes.clone()));
        }
        env.extend(kept.iter().cloned());
        for (name, folder) in [("PILL_HUB_APP", "app"), ("PILL_HUB_PLUGINS", "plugins"), ("PILL_HUB_HARNESSES", "harnesses")] {
            let folder = share.join(folder);
            if folder.is_dir() {
                env.push((name.into(), folder.display().to_string()));
            }
        }
        if hub.only {
            env.push(("PILL_HUB_LOCAL_NODE".into(), "off".into()));
        } else if runs(&self.node_program()) {
            env.push(("PILL_HUB_LOCAL_NODE".into(), self.node_program().display().to_string()));
        }
        let gateway = self.bin.join("pill-gateway");
        if runs(&gateway) {
            env.push(("PILL_HUB_GATEWAY".into(), gateway.display().to_string()));
        }
        env.push(("PATH".into(), self.path_line()));
        env
    }

    fn node_env(&self, node: &NodeService) -> Vec<(String, String)> {
        vec![("PILL_HUB".into(), node.hub.clone()), ("PILL_NODE_DATA".into(), node.data.display().to_string()), ("PATH".into(), self.path_line())]
    }

    fn systemd(&self, says: &Says) -> String {
        let mut out = format!("[Unit]\nDescription={}\nAfter={}\nWants=network-online.target\n\n[Service]\nType=simple\n", says.description, says.after);
        if let Some(user) = says.user {
            out += &format!("User={user}\n");
        }
        // ExecStart= expands $NAME as well: $$ is a $.
        out += &format!("ExecStart=\"{}\" {}\n", quoted(&says.program.display().to_string()).replace('$', "$$"), says.args.join(" "));
        if says.reloads {
            out += "ExecReload=/bin/kill -HUP $MAINPID\n";
        }
        out += &format!("Restart=on-failure\nRestartSec={}\nKillMode=mixed\nTimeoutStopSec=30\n", says.restart_after);
        if self.root() {
            out += "LimitNOFILE=65536\n";
        }
        for (name, value) in &says.env {
            out += &format!("Environment=\"{}\"\n", quoted(&format!("{name}={value}")));
        }
        out += &format!("\n[Install]\nWantedBy={}\n", if self.root() { "multi-user.target" } else { "default.target" });
        out
    }

    fn launchd(&self, says: &Says) -> String {
        let mut out = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n  <key>Label</key>\n  <string>{}</string>\n  <key>ProgramArguments</key>\n  <array>\n",
            says.label
        );
        out += &format!("    <string>{}</string>\n", xml(&says.program.display().to_string()));
        for arg in says.args {
            out += &format!("    <string>{}</string>\n", xml(arg));
        }
        out += "  </array>\n  <key>EnvironmentVariables</key>\n  <dict>\n";
        for (name, value) in &says.env {
            out += &format!("    <key>{name}</key>\n    <string>{}</string>\n", xml(value));
        }
        out += "  </dict>\n";
        if let Some(user) = says.user {
            out += &format!("  <key>UserName</key>\n  <string>{}</string>\n", xml(user));
        }
        let logs = says.logs.display().to_string();
        out += &format!(
            "  <key>RunAtLoad</key>\n  <true/>\n  <key>KeepAlive</key>\n  {}\n  <key>StandardOutPath</key>\n  <string>{}</string>\n  <key>StandardErrorPath</key>\n  <string>{}</string>\n</dict>\n</plist>\n",
            says.keep_alive,
            xml(&format!("{logs}.out.log")),
            xml(&format!("{logs}.err.log"))
        );
        out
    }

    pub fn hub_unit(&self, hub: &HubService, kept: &[(String, String)]) -> String {
        self.unit_of(&Says {
            description: "Pill Hub",
            after: HUB_AFTER,
            label: "dev.pill.hub",
            program: self.bin.join("pill-watchdog"),
            args: &["--", "pill-hub", "run"],
            user: hub.user.as_deref(),
            env: self.hub_env(hub, kept),
            logs: hub.data.join("logs/pill-hub"),
            reloads: true,
            restart_after: 2,
            keep_alive: "<true/>",
        })
    }

    /// No token is ever in it: a node is let in first, and its key is then
    /// in its own folder.
    pub fn node_unit(&self, node: &NodeService) -> String {
        self.unit_of(&Says {
            description: "Pill Node",
            after: AFTER,
            label: "dev.pill.node",
            program: self.node_program(),
            args: &["run"],
            user: node.user.as_deref(),
            env: self.node_env(node),
            logs: node.data.join("logs/pill-node"),
            reloads: false,
            restart_after: 5,
            keep_alive: "<dict><key>SuccessfulExit</key><false/></dict>",
        })
    }

    fn unit_of(&self, says: &Says) -> String {
        if self.mac { self.launchd(says) } else { self.systemd(says) }
    }

    // --------------------------------------------------------- what is there

    /// The service's file alone, a plist as XML; none when it cannot be read.
    fn text(&self, what: What) -> Option<String> {
        let unit = self.unit(what);
        let xml = || run("plutil", &["-convert", "xml1", "-o", "-", &unit.display().to_string()], QUICK, |_| false).filter(|ran| ran.ok).map(|ran| ran.out);
        self.mac.then(xml).flatten().or_else(|| std::fs::read_to_string(&unit).ok())
    }

    fn reads(&self, text: &str) -> Written {
        if self.mac { read_plist(text) } else { read_unit(text) }
    }

    /// What a person put in the hub's file that nothing here writes (where
    /// it takes nodes, say): written back with it, as the installer does.
    pub fn kept(&self, ours: &HubService) -> Vec<(String, String)> {
        const OURS: [&str; 8] = ["PILL_HUB_DATA", "PILL_HUB_CLIENTS", "PILL_HUB_APP", "PILL_HUB_PLUGINS", "PILL_HUB_HARNESSES", "PILL_HUB_LOCAL_NODE", "PILL_HUB_GATEWAY", "PATH"];
        let written = self.text(What::Hub).map(|text| self.reads(&text)).unwrap_or_default();
        let nodes_ours = self.mac && (ours.nodes.is_some() || self.nodes_ours(&written).is_some());
        written.env.into_iter().filter(|(name, _)| !OURS.contains(&name.as_str()) && !(nodes_ours && name == "PILL_HUB_NODES")).collect()
    }

    /// Whether every line of a service's file is one written here or by the
    /// installer: one changed by hand (its program wrapped in another, a
    /// limit added) is the person's, and never written over. `would` is the
    /// file as it would be written with today's values.
    fn untouched(&self, text: &str, would: &str, program: &str) -> bool {
        let would: Vec<&str> = would.lines().map(str::trim).collect();
        let mut was_variable = false;
        text.lines().map(str::trim).all(|line| {
            // A variable's value may have moved on; its name is held to
            // what is known elsewhere.
            let variable = line.starts_with("Environment=") || line.starts_with("<key>PILL_") || line == "<key>PATH</key>";
            let value = std::mem::replace(&mut was_variable, variable && self.mac) && line.starts_with("<string>");
            let runs = [format!("/{program}</string>"), format!("/{program}\" -- pill-hub run"), format!("/{program}\" run")];
            let ours = (line.starts_with("<string>/") || line.starts_with("ExecStart=\"/")) && runs.iter().any(|end| line.ends_with(end.as_str()));
            // A unit from before the hub started after Tailscale.
            let before = line == "After=network-online.target";
            line.is_empty() || variable || value || ours || before || would.contains(&line)
        })
    }

    /// What the service's file says, with its drop-ins; none when there is
    /// no service.
    pub fn written(&self, what: What) -> Option<Written> {
        let unit = self.unit(what);
        if !unit.exists() {
            return None;
        }
        let Some(mut text) = self.text(what) else { return Some(Written::default()) };
        if !self.mac {
            for drop_in in self.drop_ins(what) {
                let Ok(more) = std::fs::read_to_string(drop_in) else { return Some(Written::default()) };
                text = format!("{text}\n{more}\n");
            }
        }
        Some(self.reads(&text))
    }

    fn drop_ins(&self, what: What) -> Vec<PathBuf> {
        let folder = PathBuf::from(format!("{}.d", self.unit(what).display()));
        let mut found: Vec<PathBuf> = std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).filter(|path| path.extension().is_some_and(|ext| ext == "conf")).collect();
        found.sort();
        found
    }

    /// Whether systemd or launchd is here to run a service.
    pub fn manager(&self) -> bool {
        if self.mac {
            return run("launchctl", &["version"], QUICK, |_| false).is_some();
        }
        self.systemctl(&["show-environment"], QUICK).is_some_and(|ran| ran.ok)
    }

    pub fn manager_name(&self) -> &'static str {
        if self.mac { "launchd" } else { "systemd" }
    }

    fn systemctl(&self, args: &[&str], within: Duration) -> Option<Ran> {
        let mut command = Command::new(found("systemctl")?);
        if !self.root() {
            command.arg("--user");
        }
        run_command(command.arg("--no-ask-password").args(args), within, |_| false)
    }

    fn domain(&self) -> String {
        if self.root() { "system".into() } else { format!("gui/{}", self.me.uid) }
    }

    fn job(&self, what: What) -> String {
        format!("{}/{}", self.domain(), if what == What::Hub { "dev.pill.hub" } else { "dev.pill.node" })
    }

    fn systemd_name(what: What) -> &'static str {
        if what == What::Hub { "pill-hub.service" } else { "pill-node.service" }
    }

    pub fn service(&self, what: What, now: i64) -> Service {
        let written = self.written(what);
        if written.is_none() {
            return Service::default();
        }
        let mut service = Service { written, ..Service::default() };
        if self.mac {
            if let Some(ran) = run("launchctl", &["print", &self.job(what)], QUICK, |_| false).filter(|ran| ran.ok) {
                service.running = ran.out.lines().any(|line| line.trim() == "state = running");
                // Loaded, launchd keeps it going.
                service.on = true;
            }
            return service;
        }
        if let Some(ran) = self.systemctl(&["show", Self::systemd_name(what), "-p", "ActiveState", "-p", "ActiveEnterTimestampMonotonic"], QUICK) {
            let field = |name: &str| ran.out.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix('=')).unwrap_or_default().to_owned();
            service.running = field("ActiveState") == "active";
            service.on = service.running || field("ActiveState") == "activating";
            let up = std::fs::read_to_string("/proc/uptime").ok().and_then(|text| text.split('.').next()?.parse::<i64>().ok());
            if let (true, Ok(at), Some(up)) = (service.running, field("ActiveEnterTimestampMonotonic").parse::<i64>(), up) {
                service.since_ms = Some(now - (up * 1000 - at / 1000).max(0));
            }
        }
        if !self.root() {
            service.lingers = self.lingers();
        }
        service
    }

    // -------------------------------------------------------- what is changed

    /// Whether every value that goes in a service's file is one line: a
    /// line break in one would be a line of the file's own.
    fn one_line(values: impl IntoIterator<Item = impl AsRef<str>>) -> Result<(), String> {
        match values.into_iter().find(|value| value.as_ref().chars().any(char::is_control)) {
            Some(value) => Err(format!("{} holds a line break", clean(value.as_ref()))),
            None => Ok(()),
        }
    }

    /// Puts `text` in place of `path` whole, or leaves it as it was.
    fn put(&self, path: &Path, text: impl AsRef<[u8]>) -> Result<(), String> {
        let folder = path.parent().unwrap_or(Path::new("/"));
        let failed = |err: std::io::Error| format!("Can't write {}: {err}", self.shown(path));
        std::fs::create_dir_all(folder).map_err(failed)?;
        let new = folder.join(format!(".{}.new.{}", path.file_name().unwrap_or_default().to_string_lossy(), std::process::id()));
        let _ = std::fs::remove_file(&new);
        let written = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o644).open(&new).and_then(|mut file| {
            file.write_all(text.as_ref())?;
            file.set_permissions(std::fs::Permissions::from_mode(0o644))?;
            file.sync_all()
        });
        written.and_then(|()| std::fs::rename(&new, path)).map_err(|err| {
            let _ = std::fs::remove_file(&new);
            failed(err)
        })
    }

    /// A path as a person is told it.
    fn shown(&self, path: &Path) -> String {
        clean(&crate::text::tilde(&path.display().to_string(), &self.home.display().to_string()))
    }

    /// Whether the hub's service, if there is one, may be written over or
    /// taken away: not one changed by hand.
    pub fn hub_is_ours(&self) -> Result<(), String> {
        let Some(written) = self.written(What::Hub) else { return Ok(()) };
        let was = crate::setup::current(&written, self);
        let would = self.hub_unit(&was, &self.kept(&was));
        if written.plain && self.text(What::Hub).is_some_and(|text| self.untouched(&text, &would, "pill-watchdog")) {
            return Ok(());
        }
        Err(format!("{} was changed by hand. Change it there", self.shown(&self.unit(What::Hub))))
    }

    /// Writes a hub's service. It is held to what the file and its drop-ins
    /// then say together: a drop-in that says otherwise would win, so what
    /// was there is put back and the drop-in named.
    pub fn write_hub(&self, hub: &HubService) -> Result<(), String> {
        self.hub_is_ours()?;
        let kept = self.kept(hub);
        let values = self.hub_env(hub, &kept).into_iter().flat_map(|(name, value)| [name, value]).chain(hub.user.clone()).chain(hub.nodes.clone());
        Self::one_line(values)?;
        let (unit, drop_in) = (self.unit(What::Hub), self.nodes_drop_in());
        let was = [std::fs::read(&unit).ok(), std::fs::read(&drop_in).ok()];
        let write = || {
            self.put(&unit, self.hub_unit(hub, &kept))?;
            let now = self.written(What::Hub).unwrap_or_default();
            if self.hub_env(hub, &[]).iter().any(|(name, value)| now.env.get(name) != Some(value)) || now.user != hub.user || !now.plain {
                return Err(format!("A file in {}.d sets this another way. Remove it first", self.shown(&unit)));
            }
            if self.mac { Ok(()) } else { self.write_nodes(hub.nodes.as_deref()) }
        };
        write().inspect_err(|_| {
            self.put_back(&unit, was[0].as_deref());
            if !self.mac {
                self.put_back(&drop_in, was[1].as_deref());
            }
        })
    }

    /// Puts a file back as it was, or takes it away where there was none.
    fn put_back(&self, path: &Path, was: Option<&[u8]>) {
        let _ = match was {
            Some(was) => self.put(path, was),
            None => std::fs::remove_file(path).map_err(|err| err.to_string()),
        };
    }

    /// Where the hub takes nodes, kept beside its unit. One a person set in
    /// the unit or a drop-in of their own is theirs.
    fn write_nodes(&self, nodes: Option<&str>) -> Result<(), String> {
        let drop_in = self.nodes_drop_in();
        match nodes {
            Some(nodes) => self.put(
                &drop_in,
                format!("# Written by pill: where machines on your tailnet join this hub.\n[Service]\nEnvironment=\"PILL_HUB_NODES={}\"\n", quoted(nodes)),
            ),
            None => match std::fs::remove_file(&drop_in) {
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err.to_string()),
                _ => Ok(()),
            },
        }
    }

    pub fn write_node(&self, node: &NodeService) -> Result<(), String> {
        self.node_can_be(node)?;
        let unit = self.unit(What::Node);
        let was = std::fs::read(&unit).ok();
        let write = || {
            self.put(&unit, self.node_unit(node))?;
            let now = self.written(What::Node).unwrap_or_default();
            let wrong = self.node_env(node).iter().any(|(name, value)| now.env.get(name) != Some(value)) || now.user != node.user;
            if wrong { Err(self.node_overruled()) } else { Ok(()) }
        };
        write().inspect_err(|_| self.put_back(&unit, was.as_deref()))
    }

    fn node_overruled(&self) -> String {
        format!("A file in {}.d sets this another way. Remove it first", self.shown(&self.unit(What::Node)))
    }

    /// Whether a node's service could be written as `node`: asked before a
    /// token is spent on it, and before the one there is stopped.
    pub fn node_can_be(&self, node: &NodeService) -> Result<(), String> {
        self.node_is_ours()?;
        Self::one_line(self.node_env(node).into_iter().map(|(_, value)| value).chain(node.user.clone()))?;
        for drop_in in self.drop_ins(What::Node) {
            let over = std::fs::read_to_string(drop_in).map(|text| read_unit(&text)).unwrap_or_default();
            let says_other = self.node_env(node).iter().any(|(name, value)| over.env.get(name).is_some_and(|said| said != value));
            if !over.plain || says_other || over.user.is_some_and(|user| Some(user) != node.user) {
                return Err(self.node_overruled());
            }
        }
        Ok(())
    }

    /// Whether the node's service, if there is one, was written here or by
    /// the installer. One set up some other way may hold its key, its id or
    /// a token: written over, that node would be lost.
    pub fn node_is_ours(&self) -> Result<(), String> {
        let unit = self.unit(What::Node);
        if !unit.exists() {
            return Ok(());
        }
        let ours = self.text(What::Node).is_some_and(|text| {
            let written = self.reads(&text);
            let said = |name: &str| written.env.get(name).cloned().unwrap_or_default();
            let would = self.node_unit(&NodeService { hub: said("PILL_HUB"), data: said("PILL_NODE_DATA").into(), user: written.user.clone() });
            // launchd's word for "after a failure alone", over four lines as
            // plutil writes it.
            let would = format!("{would}\n<dict>\n<key>SuccessfulExit</key>\n<false/>\n</dict>\n");
            written.plain && written.env.keys().all(|name| ["PILL_HUB", "PILL_NODE_DATA", "PATH"].contains(&name.as_str())) && self.untouched(&text, &would, "pill-node")
        });
        let secret = self.drop_ins(What::Node).iter().any(|path| {
            let said = std::fs::read(path).map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
            said.map_or(true, |said| ["PILL_NODE_KEY", "PILL_NODE_ID", "PILL_NODE_JOIN"].iter().any(|name| said.contains(name)))
        });
        if ours && !secret { Ok(()) } else { Err(format!("{} holds a node set up another way", self.shown(&unit))) }
    }

    /// Starts, stops, restarts or removes a service, and waits for it.
    pub fn act(&self, what: What, act: Act) -> Result<(), String> {
        if self.mac { self.act_launchd(what, act) } else { self.act_systemd(what, act) }
    }

    fn act_systemd(&self, what: What, act: Act) -> Result<(), String> {
        let name = Self::systemd_name(what);
        let done = |args: &[&str]| match self.systemctl(args, STOPPING) {
            Some(ran) if ran.ok => Ok(()),
            Some(ran) => Err(ran.all.lines().map(clean).find(|line| !line.is_empty()).unwrap_or_else(|| "systemd didn't answer".into())),
            None => Err("systemd isn't running here".into()),
        };
        match act {
            Act::Start | Act::Restart => {
                done(&["daemon-reload"])?;
                // One that failed too often starts again when it is asked to.
                let _ = done(&["reset-failed", name]);
                done(&["enable", name])?;
                done(&[if act == Act::Start { "start" } else { "restart" }, name])
            }
            Act::Stop => done(&["stop", name]),
            Act::Remove => {
                done(&["disable", "--now", name])?;
                std::fs::remove_file(self.unit(what)).map_err(|err| err.to_string())?;
                if what == What::Hub {
                    self.write_nodes(None)?;
                    let _ = std::fs::remove_dir(self.units.join("pill-hub.service.d"));
                }
                done(&["daemon-reload"])
            }
        }
    }

    fn act_launchd(&self, what: What, act: Act) -> Result<(), String> {
        let (job, unit) = (self.job(what), self.unit(what).display().to_string());
        let ctl = |args: &[&str]| run("launchctl", args, STOPPING, |_| false).unwrap_or_default();
        let gone = || {
            // A job booted out can take a moment to be gone.
            (0..60).any(|_| {
                let gone = !ctl(&["print", &job]).ok;
                if !gone {
                    std::thread::sleep(Duration::from_millis(500));
                }
                gone
            })
        };
        if act != Act::Start && ctl(&["print", &job]).ok {
            ctl(&["bootout", &job]);
            if !gone() {
                return Err("It didn't stop".into());
            }
        }
        match act {
            Act::Stop => Ok(()),
            Act::Remove => std::fs::remove_file(self.unit(what)).map_err(|err| err.to_string()),
            Act::Start | Act::Restart => {
                ctl(&["enable", &job]);
                let loaded = ctl(&["print", &job]).ok
                    || (0..5).any(|n| {
                        if n > 0 {
                            std::thread::sleep(Duration::from_secs(1));
                        }
                        ctl(&["bootstrap", &self.domain(), &unit]).ok
                    });
                if !loaded {
                    // A user's own job needs that user's desktop session.
                    let seat = self.root() || ctl(&["print", &self.domain()]).ok;
                    return Err(if seat { "launchd didn't take the service".into() } else { "Log in on this Mac's screen, or install with sudo".into() });
                }
                ctl(&["kickstart", &job]);
                Ok(())
            }
        }
    }

    // ------------------------------------------------------------ logging out

    /// Whether what this user runs goes on after they log out.
    pub fn lingers(&self) -> Option<bool> {
        if !self.lingering() {
            return None;
        }
        let ran = run("loginctl", &["show-user", &self.me.name, "-p", "Linger", "--value"], QUICK, |_| false)?;
        Some(lingers_from(&ran, Path::new("/var/lib/systemd/linger"), &self.me.name))
    }

    /// Whether a service here ends with its user's last session unless that
    /// is asked for: a user's own, under systemd.
    pub fn lingering(&self) -> bool {
        !self.mac && !self.root()
    }

    /// Asks for it, never for a password: whether it is so now.
    pub fn linger(&self) -> bool {
        if self.lingers() != Some(true) {
            run("loginctl", &["--no-ask-password", "enable-linger"], QUICK, |_| false);
        }
        self.lingers() == Some(true)
    }

    /// What an administrator runs for it.
    pub fn linger_command(&self) -> String {
        format!("sudo loginctl enable-linger {}", self.me.name)
    }

    // ------------------------------------------------------------- the folders

    /// Makes a data folder only its owner can read. For root and a service
    /// user, never through a link, nor under a folder anyone else could swap
    /// it in: the user is then given it, and nothing in it is opened as root
    /// again (`aside`). Root with no such user never takes over a folder
    /// that is someone else's, nor one behind a link, nor makes one inside a
    /// folder of theirs.
    pub fn make_data(&self, data: &Path, owner: Option<&User>) -> Result<(), String> {
        let data = &aside::itself(data);
        let shown = self.shown(data);
        let failed = || format!("{CANT_WRITE} {shown}");
        let there = match std::fs::symlink_metadata(data) {
            Ok(meta) if (owner.is_some() || self.root()) && meta.is_symlink() => return Err(format!("{shown} is a link. Choose a folder")),
            Ok(_) => true,
            Err(_) => false,
        };
        if owner.is_none() {
            if let Some(theirs) = aside::keeper(self.root(), data, None)? {
                return Err(format!("{shown} belongs to {0}. Set Run as to {0}.", theirs.name));
            }
        }
        if !there {
            let parent = data.parent().ok_or_else(failed)?;
            if owner.is_some() {
                self.safe_to_make_in(parent)?;
            } else if self.root() {
                self.no_one_elses(parent)?;
            }
            // Whatever this one's umask, no one else may write in them.
            std::fs::DirBuilder::new().recursive(true).mode(0o755).create(parent).map_err(|_| failed())?;
            std::fs::DirBuilder::new().mode(0o700).create(data).map_err(|_| failed())?;
            if let Some(owner) = owner {
                // By the folder itself, held open, and not by its name.
                let held = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY).open(data).map_err(|_| failed())?;
                std::os::unix::fs::fchown(&held, Some(owner.uid), Some(owner.gid)).map_err(|_| failed())?;
            }
        }
        if aside::folder_ready(owner, data, self.mac) { Ok(()) } else { Err(failed()) }
    }

    /// No folder from `parent` up is another user's or open to others to
    /// write in, by its name or behind a link on the way: what root made in
    /// one would be theirs to swap for something else. One like `/tmp`
    /// (sticky) will do, where only its owner moves what is root's.
    fn no_one_elses(&self, parent: &Path) -> Result<(), String> {
        let there = parent.ancestors().find(|folder| folder.exists());
        let itself = there.and_then(|folder| std::fs::canonicalize(folder).ok()).unwrap_or_default();
        for folder in parent.ancestors().chain(itself.ancestors()) {
            let Ok(meta) = std::fs::symlink_metadata(folder) else { continue };
            if meta.uid() != 0 {
                let whose = user_of(meta.uid()).map_or_else(|| "another user".into(), |user| user.name);
                return Err(format!("{} belongs to {whose}. Choose a folder outside it", self.shown(folder)));
            }
            // A link's own mode says nothing (a Mac's `/var` is one, and
            // root's): what it leads to is looked at by its real name.
            if !meta.is_symlink() && meta.mode() & 0o022 != 0 && meta.mode() & 0o1000 == 0 {
                return Err(format!("{} isn't safe to make a folder in. Choose another", self.shown(folder)));
            }
        }
        Ok(())
    }

    /// Every folder from `parent` up is root's own and no one else's to
    /// write in; further up, one like `/tmp` (sticky) will do.
    fn safe_to_make_in(&self, parent: &Path) -> Result<(), String> {
        let mut nearest = true;
        for folder in parent.ancestors() {
            let Ok(meta) = std::fs::symlink_metadata(folder) else { continue };
            let theirs = meta.uid() != 0 && meta.uid() != self.me.uid;
            let open = meta.mode() & 0o022 != 0 && (nearest || meta.mode() & 0o1000 == 0);
            if meta.is_symlink() || !meta.is_dir() || theirs || open {
                return Err(format!("{} isn't safe to make a folder in. Choose another", folder.display()));
            }
            nearest = false;
        }
        Ok(())
    }

    /// The last `lines` a service wrote, clean enough to draw.
    pub fn log(&self, what: What, data: &Path, lines: usize) -> Vec<String> {
        let written = self.written(what);
        let in_folder = |name: &str| {
            let keeper = aside::keeper(self.root(), data, written.as_ref().and_then(|w| w.user.as_deref()));
            keeper.map(|user| aside::log_of(user.as_ref(), &data.join("logs").join(name))).unwrap_or_default()
        };
        let text = if what == What::Hub && written.is_none() {
            in_folder(aside::WINDOW_LOG)
        } else if self.mac {
            in_folder(if what == What::Hub { "pill-hub.err.log" } else { "pill-node.err.log" })
        } else {
            let count = lines.to_string();
            let mut args = vec!["--no-pager", "-o", "cat", "-n", &count, "-u", Self::systemd_name(what)];
            if !self.root() {
                args.insert(0, "--user");
            }
            run("journalctl", &args, QUICK, |_| false).map(|ran| ran.out).unwrap_or_default()
        };
        let all: Vec<String> = text.lines().map(clean).filter(|line| !line.is_empty()).collect();
        all[all.len().saturating_sub(lines)..].to_vec()
    }

    // -------------------------------------------------- machines on the tailnet

    /// The `PILL_HUB_NODES` that has machines on the tailnet join here:
    /// this machine's own address there, and never every address it has.
    pub fn nodes_at(ip: Ipv4Addr) -> Option<String> {
        is_tailnet(&ip).then(|| format!("{ip}:{NODES_PORT}"))
    }

    /// Whether where nodes are taken was written here, not by a person: a
    /// tailnet address on our port, in our own drop-in or the plist.
    pub fn nodes_ours(&self, written: &Written) -> Option<Ipv4Addr> {
        let ip = Host::tailnet_nodes(written.env.get("PILL_HUB_NODES")?)?;
        (self.mac || self.nodes_drop_in().exists()).then_some(ip)
    }

    /// The tailnet address in what [`Host::nodes_at`] wrote.
    pub fn tailnet_nodes(at: &str) -> Option<Ipv4Addr> {
        at.strip_suffix(&format!(":{NODES_PORT}"))?.parse().ok().filter(is_tailnet)
    }
}

/// What a service file says.
struct Says<'a> {
    description: &'a str,
    after: &'a str,
    label: &'a str,
    program: PathBuf,
    args: &'a [&'a str],
    user: Option<&'a str>,
    env: Vec<(String, String)>,
    logs: PathBuf,
    reloads: bool,
    restart_after: u8,
    keep_alive: &'a str,
}

/// Whether an address could be taken on this machine now.
pub fn is_here(ip: Ipv4Addr) -> bool {
    std::net::TcpListener::bind((ip, 0)).is_ok()
}

fn runs(program: &Path) -> bool {
    std::fs::metadata(program).is_ok_and(|meta| meta.is_file() && meta.mode() & 0o111 != 0)
}

/// Inside a unit's double quotes: no specifier or escape is left in it. A
/// line break has none, and is refused before ([`Host::one_line`]).
fn quoted(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"").replace('%', "%%")
}

fn xml(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

fn read_unit(text: &str) -> Written {
    let mut written = Written { plain: true, ..Written::default() };
    for line in text.lines() {
        let Some((name, value)) = line.split_once('=') else { continue };
        let (name, value) = (name.trim(), value.trim());
        match name {
            "User" => written.user = Some(value.to_owned()).filter(|u| !u.is_empty()),
            "EnvironmentFile" | "UnsetEnvironment" => written.plain = false,
            "Environment" => match assignment(value) {
                Some((name, value)) => drop(written.env.insert(name, value)),
                None => written.plain = false,
            },
            _ => {}
        }
    }
    written
}

/// One `NAME=value`, bare or in double quotes, as systemd reads it; none
/// for anything it would read some other way.
fn assignment(value: &str) -> Option<(String, String)> {
    let inside = value.strip_prefix('"').and_then(|v| v.strip_suffix('"'));
    let mut out = String::new();
    let mut letters = inside.unwrap_or(value).chars();
    while let Some(c) = letters.next() {
        out.push(match c {
            '%' => letters.next().filter(|c| *c == '%')?,
            '\\' if inside.is_some() => letters.next().filter(|c| matches!(c, '\\' | '"'))?,
            '\\' | '"' => return None,
            c if inside.is_none() && (c.is_whitespace() || c == '\'') => return None,
            c => c,
        });
    }
    let (name, value) = out.split_once('=')?;
    (!name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')).then(|| (name.to_owned(), value.to_owned()))
}

fn read_plist(text: &str) -> Written {
    let mut written = Written { plain: true, ..Written::default() };
    let plain = |value: &str| value.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&");
    // A key, then its string on the line after, as plutil and we write them.
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    for pair in lines.windows(2) {
        let Some(key) = pair[0].strip_prefix("<key>").and_then(|k| k.strip_suffix("</key>")) else { continue };
        let Some(value) = pair[1].strip_prefix("<string>").and_then(|v| v.strip_suffix("</string>")) else { continue };
        match key {
            "UserName" => written.user = Some(plain(value)),
            key if key.starts_with("PILL_") || key == "PATH" => drop(written.env.insert(key.to_owned(), plain(value))),
            _ => {}
        }
    }
    written.plain = !written.env.is_empty();
    written
}

/// What logind answered of `user`: its yes or no is the whole of it. Logged
/// in nowhere, it knows them only by their mark in `marks`.
fn lingers_from(ran: &Ran, marks: &Path, user: &str) -> bool {
    match ran.out.trim() {
        "yes" if ran.ok => true,
        "no" if ran.ok => false,
        _ => marks.join(user).exists(),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn host(mac: bool, root: &Path) -> Host {
        let me = User { name: "sam".into(), uid: 1000, gid: 1000, home: root.join("home") };
        Host { mac, me, home: root.join("home"), name: "atlas".into(), bin: root.join("bin"), units: root.join("units") }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pill-tui-host-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        for program in ["pill-node", "pill-gateway", "pill-watchdog", "pill-hub"] {
            std::fs::write(dir.join("bin").join(program), "").unwrap();
            std::fs::set_permissions(dir.join("bin").join(program), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        std::fs::create_dir_all(dir.join("share/pill/app")).unwrap();
        dir
    }

    fn service(root: &Path, only: bool) -> HubService {
        HubService { data: root.join("a \"b\" $HOME 100% \\ & <c> 'd'"), clients: "127.0.0.1:7420".into(), only, user: None, nodes: None }
    }

    #[test]
    fn a_linger_mark_counts_only_where_logind_says_neither_yes_nor_no() {
        let marks = scratch("linger");
        std::fs::write(marks.join("marked"), "").unwrap();
        let lingers = |ok, out: &str, user| lingers_from(&Ran { ok, out: out.into(), all: out.into() }, &marks, user);
        assert!(lingers(true, "yes\n", "sam"));
        assert!(!lingers(true, "no\n", "marked"), "its no stands, whatever this machine has");
        for (ok, out) in [(false, ""), (true, ""), (false, "no\n")] {
            assert!(lingers(ok, out, "marked"), "{ok} {out:?}");
            assert!(!lingers(ok, out, "sam"), "{ok} {out:?}");
        }
        std::fs::remove_dir_all(&marks).unwrap();
    }

    /// The units are the installer's own, byte for byte: its functions are
    /// run on the same machine and their output compared, so neither can
    /// drift from the other.
    #[test]
    fn a_unit_and_a_plist_are_the_installers_own() {
        let installer = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../scripts/install.sh")).unwrap();
        // One from before the hub waited for Tailscale differs in that line.
        let (before, now) = ("\"Description=Pill Hub\" \"After=network-online.target\"", "\"Description=Pill Hub\" \"After=network-online.target tailscaled.service\"");
        let installer = installer.replace(before, now);
        assert!(installer.contains(now), "the hub's unit is not written as it was");
        let function = |name: &str| {
            let start = installer.find(&format!("\n{name}() {{"))? + 1;
            let body = &installer[start..];
            // One on a line of its own, or up to the brace that ends it.
            let line = body.lines().next()?;
            Some(if line.ends_with('}') { line.to_owned() } else { body[..body.find("\n}\n")? + 2].to_owned() })
        };
        // An installer from before Hub only and `--node` writes neither.
        let newer = function("node_systemd_unit").is_some();
        let root = scratch("parity");
        for mac in [false, true] {
            for uid in [1000, 0] {
                for only in [false, true] {
                    if only && !newer {
                        continue;
                    }
                    let mut host = host(mac, &root);
                    host.me.uid = uid;
                    let mut hub = service(&root, only);
                    hub.user = (uid == 0).then(|| "pill".to_owned());
                    let node = NodeService { hub: "ws://atlas.tail1a2b3.ts.net:7421".into(), data: hub.data.clone(), user: hub.user.clone() };
                    // An installer that keeps where nodes are taken writes it
                    // back, and so is it here.
                    let keeps = function("hub_nodes_check").is_some();
                    let kept: Vec<(String, String)> = [("PILL_HUB_NODES", "10.0.0.4:7421"), ("PILL_HUB_NODES_URL", "ws://atlas.lan:7421")].iter().filter(|_| keeps).map(|(n, v)| ((*n).to_owned(), (*v).to_owned())).collect();
                    let mut render = vec![(if mac { "hub_launchd_plist" } else { "hub_systemd_unit" }, host.hub_unit(&hub, &kept))];
                    if newer {
                        render.push((if mac { "node_launchd_plist" } else { "node_systemd_unit" }, host.node_unit(&node)));
                    }
                    for (render, ours) in render {
                        let names = ["hub_sd_quote", "hub_xml", "hub_env", "hub_plist", "hub_systemd_unit", "hub_launchd_plist", "node_program", "node_env", "node_systemd_unit", "node_launchd_plist"];
                        let functions: Vec<String> = names.into_iter().filter_map(function).collect();
                        let script = format!("set -eu\n{}\n{render}\n", functions.join("\n"));
                        let out = Command::new("bash")
                            .arg("-c")
                            .arg(script)
                            .env("hub_os", if mac { "macos" } else { "linux" })
                            .env("hub_uid", uid.to_string())
                            .env("hub_data", &hub.data)
                            .env("node_data", &hub.data)
                            .env("node_hub", &node.hub)
                            .env("hub_nodes", if keeps { "10.0.0.4:7421" } else { "" })
                            .env("hub_nodes_url", if keeps { "ws://atlas.lan:7421" } else { "" })
                            .env("clients", &hub.clients)
                            .env("hub_mode", if only { "only" } else { "node" })
                            .env("service_user", hub.user.as_deref().unwrap_or_default())
                            .env("install_dir", &host.bin)
                            .env("share", host.share())
                            .output()
                            .unwrap();
                        assert!(out.status.success(), "{render}: {}", String::from_utf8_lossy(&out.stderr));
                        assert_eq!(String::from_utf8_lossy(&out.stdout), ours, "{render} as {uid}, only {only}");
                    }
                }
            }
        }
    }

    #[test]
    fn what_is_written_reads_back_whatever_is_in_it() {
        let root = scratch("read");
        for mac in [false, true] {
            let host = host(mac, &root);
            let mut hub = service(&root, true);
            hub.nodes = Some("100.101.102.103:7421".into());
            let text = host.hub_unit(&hub, &[]);
            let written = if mac { read_plist(&text) } else { read_unit(&text) };
            assert!(written.plain);
            assert_eq!(written.env["PILL_HUB_DATA"], hub.data.display().to_string());
            assert_eq!(written.env["PILL_HUB_LOCAL_NODE"], "off");
            assert_eq!(written.env.contains_key("PILL_HUB_NODES"), mac, "on Linux it is in the drop-in");
            assert!(!host.node_unit(&NodeService { hub: "ws://h:1".into(), data: "/d".into(), user: None }).contains("JOIN"));
        }
    }

    #[test]
    fn no_name_or_value_kept_from_the_file_is_a_line_of_its_own() {
        // Read a line at a time, neither holds a line's end; what else moves
        // a cursor, or ends a line for another reader, is refused.
        let root = scratch("kept-names");
        let host = host(true, &root);
        let hub = service(&root, false);
        std::fs::create_dir_all(&host.units).unwrap();
        for (name, value) in [("PILL_X\rExecStart=/bin/sh", "1"), ("PILL_X\u{1b}[2J", "1"), ("PILL_X", "1\r2")] {
            let own = format!("<key>EnvironmentVariables</key>\n  <dict>\n    <key>{name}</key>\n    <string>{value}</string>");
            let text = host.hub_unit(&hub, &[]).replacen("<key>EnvironmentVariables</key>\n  <dict>", &own, 1);
            assert!(text.contains(&own), "{text}");
            std::fs::write(host.unit(What::Hub), &text).unwrap();
            let why = host.write_hub(&hub).unwrap_err();
            assert!(why.contains("holds a line break") && !why.chars().any(char::is_control), "{why:?}");
            assert_eq!(std::fs::read_to_string(host.unit(What::Hub)).unwrap(), text, "left as it was");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_unit_written_some_other_way_is_not_taken_for_ours() {
        for line in ["EnvironmentFile=/etc/pill", "Environment=A=1 B=2", "Environment=\"A=%h\"", "UnsetEnvironment=A", "Environment="] {
            assert!(!read_unit(&format!("[Service]\n{line}\n")).plain, "{line}");
        }
        let two = read_unit("Environment=\"PILL_HUB_CLIENTS=a:1\"\n\nEnvironment=PILL_HUB_CLIENTS=b:2\nUser=pill\n");
        assert!(two.plain);
        assert_eq!((two.env["PILL_HUB_CLIENTS"].as_str(), two.user.as_deref()), ("b:2", Some("pill")), "the last one wins");
    }

    #[test]
    fn a_drop_in_that_says_otherwise_is_named_and_the_unit_put_back() {
        let root = scratch("drop-in");
        let host = host(false, &root);
        let hub = HubService { data: root.join("hub"), ..service(&root, false) };
        host.write_hub(&hub).unwrap();
        let before = std::fs::read_to_string(host.unit(What::Hub)).unwrap();
        let folder = host.units.join("pill-hub.service.d");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("mine.conf"), "[Service]\nEnvironment=PILL_HUB_LOCAL_NODE=/opt/node\n").unwrap();
        assert!(host.write_hub(&HubService { only: true, ..hub.clone() }).unwrap_err().contains("pill-hub.service.d"));
        assert_eq!(std::fs::read_to_string(host.unit(What::Hub)).unwrap(), before);
        // A unit by hand is never written over.
        std::fs::remove_file(folder.join("mine.conf")).unwrap();
        std::fs::write(host.unit(What::Hub), "[Service]\nEnvironmentFile=/etc/pill\n").unwrap();
        assert!(host.write_hub(&hub).unwrap_err().contains("by hand"));
    }

    #[test]
    fn machines_join_at_the_tailnets_address_alone_and_an_upgrade_keeps_it() {
        assert_eq!(Host::nodes_at("100.101.102.103".parse().unwrap()).as_deref(), Some("100.101.102.103:7421"));
        for never in ["0.0.0.0", "127.0.0.1", "192.168.1.2", "8.8.8.8"] {
            assert_eq!(Host::nodes_at(never.parse().unwrap()), None, "{never}");
        }
        let root = scratch("nodes");
        let host = host(false, &root);
        let hub = HubService { data: root.join("hub"), nodes: Some("100.101.102.103:7421".into()), ..service(&root, false) };
        host.write_hub(&hub).unwrap();
        let unit = std::fs::read_to_string(host.unit(What::Hub)).unwrap();
        assert!(!unit.contains("PILL_HUB_NODES"), "an installer that writes the unit again takes nothing away");
        let written = host.written(What::Hub).unwrap();
        assert_eq!(written.env["PILL_HUB_NODES"], "100.101.102.103:7421");
        assert_eq!(host.nodes_ours(&written), Some("100.101.102.103".parse().unwrap()));
        // One a person set is theirs.
        let theirs = Written { env: [("PILL_HUB_NODES".to_owned(), "10.0.0.4:7421".to_owned())].into(), ..Written::default() };
        assert_eq!(host.nodes_ours(&theirs), None);
        host.write_hub(&HubService { nodes: None, ..hub }).unwrap();
        assert!(!host.written(What::Hub).unwrap().env.contains_key("PILL_HUB_NODES"));
    }

    #[test]
    fn what_a_person_set_in_the_file_is_written_back_and_what_they_changed_is_theirs() {
        for mac in [false, true] {
            let root = scratch(if mac { "kept-mac" } else { "kept" });
            let host = host(mac, &root);
            let hub = HubService { data: root.join("hub"), ..service(&root, false) };
            host.write_hub(&hub).unwrap();
            // As written, and as an upgrade in another folder left it.
            host.write_hub(&hub).unwrap();
            let unit = host.unit(What::Hub);
            let ours = std::fs::read_to_string(&unit).unwrap();
            std::fs::write(&unit, ours.replace("/bin/pill-watchdog", "/old/pill-watchdog")).unwrap();
            host.write_hub(&hub).unwrap();
            assert_eq!(std::fs::read_to_string(&unit).unwrap(), ours);
            // Where they have nodes taken goes on being so in another mode.
            let theirs = if mac { "<key>PILL_HUB_NODES</key>\n    <string>10.0.0.4:7421</string>\n    <key>PATH</key>" } else { "Environment=\"PILL_HUB_NODES=10.0.0.4:7421\"\nEnvironment=\"PATH=" };
            std::fs::write(&unit, ours.replacen(if mac { "<key>PATH</key>" } else { "Environment=\"PATH=" }, theirs, 1)).unwrap();
            host.write_hub(&HubService { only: true, ..hub.clone() }).unwrap();
            let written = host.written(What::Hub).unwrap();
            assert_eq!((written.env["PILL_HUB_NODES"].as_str(), written.env["PILL_HUB_LOCAL_NODE"].as_str()), ("10.0.0.4:7421", "off"));
            // Its program wrapped, or a line added: not written over.
            let ours = std::fs::read_to_string(&unit).unwrap();
            let changes = if mac {
                [ours.replacen("<array>", "<array>\n    <string>/usr/bin/nice</string>", 1), ours.replacen("<key>RunAtLoad</key>", "<key>Nice</key>\n  <integer>5</integer>\n  <key>RunAtLoad</key>", 1)]
            } else {
                [ours.replacen("ExecStart=", "ExecStart=/usr/bin/nice ", 1), ours.replacen("[Service]", "[Service]\nMemoryMax=2G", 1)]
            };
            for changed in changes {
                assert_ne!(changed, ours);
                std::fs::write(&unit, &changed).unwrap();
                assert!(host.write_hub(&hub).unwrap_err().contains("by hand"), "{changed}");
                assert_eq!(std::fs::read_to_string(&unit).unwrap(), changed);
            }
        }
    }

    #[test]
    fn a_node_set_up_another_way_is_left_alone() {
        let root = scratch("foreign");
        let host = host(false, &root);
        std::fs::create_dir_all(&host.units).unwrap();
        std::fs::write(host.unit(What::Node), "[Service]\nEnvironment=PILL_NODE_KEY_FILE=/etc/key\n").unwrap();
        let node = NodeService { hub: "ws://h:1".into(), data: "/d".into(), user: None };
        assert!(host.write_node(&node).unwrap_err().contains("another way"));
        assert!(std::fs::read_to_string(host.unit(What::Node)).unwrap().contains("KEY_FILE"));
        for mac in [false, true] {
            let root = scratch(if mac { "foreign-mac" } else { "foreign-2" });
            let host = self::host(mac, &root);
            host.write_node(&node).unwrap();
            // Ours again, as plutil would write it too.
            host.write_node(&NodeService { hub: "ws://other:1".into(), ..node.clone() }).unwrap();
            let ours = std::fs::read_to_string(host.unit(What::Node)).unwrap();
            if mac {
                std::fs::write(host.unit(What::Node), ours.replace("<dict><key>SuccessfulExit</key><false/></dict>", "<dict>\n\t\t<key>SuccessfulExit</key>\n\t\t<false/>\n\t</dict>")).unwrap();
                host.write_node(&node).unwrap();
            }
            let ours = std::fs::read_to_string(host.unit(What::Node)).unwrap();
            let wrapped = if mac { ours.replacen("<array>", "<array>\n    <string>/usr/bin/op</string>", 1) } else { ours.replacen("ExecStart=", "ExecStart=/usr/bin/op run -- ", 1) };
            assert_ne!(wrapped, ours);
            std::fs::write(host.unit(What::Node), &wrapped).unwrap();
            assert!(host.write_node(&node).is_err(), "run through another program");
            assert_eq!(std::fs::read_to_string(host.unit(What::Node)).unwrap(), wrapped);
        }
    }

    #[test]
    fn root_never_takes_over_a_folder_that_is_someone_elses_or_behind_a_link() {
        let root = scratch("takes-over");
        let mut host = host(false, &root);
        let hub = root.join("hub");
        std::fs::create_dir(&hub).unwrap();
        std::os::unix::fs::symlink(&hub, root.join("link")).unwrap();
        // A person's own link to their own folder is theirs to have.
        assert_eq!(host.make_data(&root.join("link"), None), Ok(()));
        host.me.uid = 0;
        for link in ["link", "link/"] {
            assert!(host.make_data(&root.join(link), None).unwrap_err().ends_with("is a link. Choose a folder"), "{link}");
        }
        let theirs = crate::tests::someone_elses(&hub);
        assert!(host.make_data(&hub, None).unwrap_err().ends_with(&format!("/hub belongs to {theirs}. Set Run as to {theirs}.")));
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// As root, with no user named: nothing is made inside a folder of
    /// another's, however deep, nor through their link to one of root's.
    #[test]
    fn root_makes_no_folder_inside_someone_elses() {
        let root = scratch("inside");
        let mut host = host(false, &root);
        host.me.uid = 0;
        let theirs = root.join("theirs");
        std::fs::create_dir(&theirs).unwrap();
        let name = crate::tests::someone_elses(&theirs);
        for new in ["theirs/hub", "theirs/deeper/still/hub"] {
            let why = host.make_data(&root.join(new), None).unwrap_err();
            assert!(why.ends_with(&format!("/theirs belongs to {name}. Choose a folder outside it")), "{why}");
        }
        assert_eq!(std::fs::read_dir(&theirs).unwrap().count(), 0, "nothing was made");
        // SAFETY: takes nothing and cannot fail.
        if unsafe { libc::geteuid() } == 0 {
            // Only as root itself are there folders of root's own here.
            let own = root.join("own");
            std::fs::create_dir(&own).unwrap();
            let link = root.join("link");
            std::os::unix::fs::symlink(&own, &link).unwrap();
            std::os::unix::fs::lchown(&link, Some(65534), None).unwrap();
            assert!(host.make_data(&link.join("hub"), None).unwrap_err().contains("belongs to"));
            assert_eq!(std::fs::read_dir(&own).unwrap().count(), 0);
            assert_eq!(host.make_data(&own.join("new/hub"), None), Ok(()));
            // Root's own, and anyone's or a group's to write in: not that,
            // by its name or behind root's own link; a sticky one is.
            let (open, to_open, to_own) = (root.join("open"), root.join("to-open"), root.join("to-own"));
            std::fs::create_dir(&open).unwrap();
            std::os::unix::fs::symlink(&open, &to_open).unwrap();
            std::os::unix::fs::symlink(&own, &to_own).unwrap();
            for mode in [0o777, 0o775, 0o757] {
                std::fs::set_permissions(&open, std::fs::Permissions::from_mode(mode)).unwrap();
                for new in [open.join("hub"), open.join("deeper/hub"), to_open.join("hub")] {
                    let why = host.make_data(&new, None).unwrap_err();
                    assert!(why.ends_with("/open isn't safe to make a folder in. Choose another"), "{mode:o} {}: {why}", new.display());
                }
            }
            assert_eq!(std::fs::read_dir(&open).unwrap().count(), 0);
            std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o1777)).unwrap();
            assert_eq!(host.make_data(&open.join("hub"), None), Ok(()));
            assert_eq!(host.make_data(&to_own.join("by-link"), None), Ok(()), "root's own link, as a Mac's /var is");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_folder_for_a_service_user_is_never_made_where_another_could_swap_it() {
        let root = scratch("safe");
        let mut host = host(false, &root);
        // SAFETY: takes nothing and cannot fail.
        host.me.uid = unsafe { libc::geteuid() };
        let open = root.join("open");
        std::fs::create_dir(&open).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert!(host.safe_to_make_in(&open).is_err(), "anyone may write there");
        assert!(host.safe_to_make_in(&open.join("deeper")).is_err(), "a folder not there yet is held to the one above");
        let shut = root.join("shut");
        std::fs::create_dir(&shut).unwrap();
        std::os::unix::fs::symlink(&shut, root.join("link")).unwrap();
        assert!(host.safe_to_make_in(&root.join("link")).is_err(), "a link");
        assert_eq!(host.safe_to_make_in(&shut), Ok(()));
    }
}
