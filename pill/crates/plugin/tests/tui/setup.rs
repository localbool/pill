//! Setting a machine up from nothing, with the real hub and watchdog run by
//! a stand-in for systemd. `cargo test` builds neither, nor `pill-node`, so
//! these are asked for by name, as a user who is not root:
//!
//! - `pill-hub` and `pill-watchdog` built beside `pill`;
//! - `PILL_TEST_NODE`: a `pill-node`, for a node beside the hub and a join;
//! - `100.101.102.103` on this machine and named `atlas.tail1a2b3.ts.net`,
//!   for machines to join over a tailnet there is not.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use super::rig::{on_hub_stacks, put, Device, Scratch, PILL};
use super::terminal::{Terminal, DARK};

/// Where Pill is installed for the test: the programs, copied beside each
/// other.
pub fn install(scratch: &Scratch, node: Option<&Path>) -> PathBuf {
    let bin = scratch.0.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let built = Path::new(PILL).parent().unwrap();
    for program in ["pill", "pill-hub", "pill-watchdog"] {
        put(built.join(program), bin.join(program));
    }
    if let Some(node) = node {
        put(node, bin.join("pill-node"));
    }
    // The hub looks for Tailscale on the PATH its unit gives it, which
    // starts here.
    put(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/tui/bin/tailscale"), bin.join("tailscale"));
    bin
}

/// Stops what the stand-in for systemd still runs, however the test ends.
pub struct Services<'a>(pub &'a Scratch);

impl Drop for Services<'_> {
    fn drop(&mut self) {
        for unit in ["pill-node.service", "pill-hub.service"] {
            let _ = self.0.command(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/tui/bin/systemctl"), &["stop", unit]).status();
        }
    }
}

pub fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

/// From Advanced settings, a hub at `port` that is reached on this machine
/// alone: nothing of a test's dials out.
pub fn here_alone(terminal: &mut Terminal, port: u16) {
    terminal.shows("Advanced settings");
    terminal.goes_to("Connection");
    terminal.types("\x1b[C\x1b[C\x1b[C");
    terminal.shows("No code to scan.");
    terminal.sets("Listen address", &format!("127.0.0.1:{port}"));
}

/// Where that ends: a link to open here.
pub const OPEN_HERE: &str = "Open this link in a browser on this machine";

fn unit(scratch: &Scratch, name: &str) -> String {
    std::fs::read_to_string(scratch.home().join(".config/systemd/user").join(name)).unwrap_or_default()
}

#[test]
#[ignore = "needs pill-hub, pill-watchdog and pill-node built or given (this file's own words)"]
fn setup_from_nothing_to_a_paired_phone_and_a_joined_machine() {
    // SAFETY: takes nothing and cannot fail.
    assert_ne!(unsafe { libc::geteuid() }, 0, "root's units are the whole machine's: run this as a user");
    let node = PathBuf::from(std::env::var_os("PILL_TEST_NODE").expect("PILL_TEST_NODE names a pill-node"));
    on_hub_stacks(move || async move {
        let scratch = Scratch::new("setup");
        let bin = install(&scratch, Some(&node));
        let services = Services(&scratch);
        let port = free_port();
        let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &[]), &DARK, (100, 32));
        let welcome = terminal.shows("Start Pill  Enter");
        assert!(welcome.contains("Keeps running after you log out") && welcome.contains("Reach it through pill.link, encrypted"), "{welcome}");
        // The port is changed, as another hub may be on the usual one, and
        // the way to one there is a stand-in for.
        terminal.types("a");
        terminal.shows("Advanced settings");
        terminal.sets("Listen address", &format!("127.0.0.1:{port}"));
        terminal.goes_to("Connection");
        terminal.types("\x1b[C");
        terminal.shows("Only from devices on your tailnet.");
        terminal.types("s");
        terminal.until("Connection", |text| text.contains("An https address you run") || text.contains(" !  "));
        assert!(scratch.home().join(".systemd/lingers").exists(), "it keeps running after a logout, unasked");
        assert!(unit(&scratch, "pill-hub.service").contains(&format!("PILL_HUB_CLIENTS=127.0.0.1:{port}")));

        // Tailscale: the command shown is run, and the hub sees it with no
        // restart of its own; then it is restarted once, for machines.
        terminal.shows(&format!("tailscale serve --bg http://127.0.0.1:{port}"));
        let shared = |text: &str| text.lines().any(|row| row.contains("▌  Tailscale        atlas.tail1a2b3.ts.net") && row.trim_end().ends_with(" On"));
        terminal.types("\r");
        terminal.until("its address there", shared);
        terminal.types("\r");
        terminal.shows("Waiting for your device");
        let nodes = unit(&scratch, "pill-hub.service.d/pill-nodes.conf");
        assert!(nodes.contains("Environment=\"PILL_HUB_NODES=100.101.102.103:7421\""), "{nodes}");
        assert!(!unit(&scratch, "pill-hub.service").contains("PILL_HUB_NODES"));
        // For the machine below: once a device is paired, a token is made on
        // one, and not from this machine.
        let made = scratch.command(bin.join("pill-hub"), &["cmd", "node.join_token", "{}"]).env("PILL_HUB_DATA", scratch.home().join(".local/share/pill-hub")).output().unwrap();
        let made: serde_json::Value = serde_json::from_slice(&made.stdout).unwrap();
        let link = terminal.code().expect("a code that reads");
        let mut phone = Device::opens(&format!("127.0.0.1:{port}"), &link, "iPhone", "iOS 26", "Safari").await.unwrap();
        terminal.shows("iPhone wants to sign in as");
        tokio::time::sleep(Duration::from_millis(600)).await;
        terminal.types("a");
        phone.let_in().await.expect("the first device is let in");
        terminal.shows("iPhone is paired");
        terminal.types("\r");
        let home = terminal.shows("Machines");
        assert!(home.contains("Hub + Node") && home.contains("Tailscale · Ready") && home.contains("Running ·"), "{home}");
        terminal.types("q");
        assert!(terminal.ends().success());
        let left = terminal.text();
        assert!(left.contains("pill pair            Pair a device"), "how to be back is said on the way out:\n{left}");

        // Another machine joins with the app's line, over the "tailnet".
        let output = &made["result"]["output"];
        let join = output["join"].as_str().unwrap_or_else(|| panic!("no join line: {made}")).to_owned();
        let token = output["token"].as_str().unwrap().to_owned();
        assert!(join.ends_with("--hub ws://atlas.tail1a2b3.ts.net:7421"), "{join}");
        let studio = Scratch::new("studio");
        let studio_bin = install(&studio, Some(&node));
        let studio_services = Services(&studio);
        let mut terminal = Terminal::open(studio.command(studio_bin.join("pill"), &["join"]), &DARK, (80, 24));
        terminal.shows("Paste the join command");
        terminal.types(&format!("\x1b[200~{join}\x1b[201~"));
        let filled = terminal.shows("ws://atlas.tail1a2b3.ts.net:7421");
        assert!(filled.contains("pj_••••••••••••"), "{filled}");
        terminal.types("\r");
        let joined = terminal.until("joined", |text| text.contains("Open dashboard") || text.contains(" !  "));
        assert!(joined.contains("✓  Hub           atlas") && joined.contains("✓  Service       systemd") && joined.contains("Connected"), "{joined}");
        terminal.types("\r");
        terminal.shows("Join another hub");
        terminal.types("q");
        assert!(terminal.ends().success());
        let written = unit(&studio, "pill-node.service");
        assert!(written.contains("PILL_HUB=ws://atlas.tail1a2b3.ts.net:7421") && !written.contains(&token) && !written.contains("pj_"), "{written}");
        assert!(!terminal.raw().windows(token.len()).any(|w| w == token.as_bytes()), "the token was drawn");

        // The same command on a third machine: spent, and no service of it.
        let third = Scratch::new("third");
        let third_bin = install(&third, Some(&node));
        let mut terminal = Terminal::open(third.command(third_bin.join("pill"), &["join"]), &DARK, (80, 24));
        terminal.shows("Paste the join command");
        terminal.types(&format!("\x1b[200~{join}\x1b[201~"));
        terminal.shows("pj_•");
        terminal.types("\r");
        let text = terminal.until("why not", |text| text.contains(" !  "));
        assert!(text.contains("This command was used or has expired") && text.contains("Paste a new one"), "{text}");
        assert!(unit(&third, "pill-node.service").is_empty());
        drop(terminal);

        // Hub only and back, from the terminal; the devices stay.
        let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &[]), &DARK, (80, 24));
        terminal.shows("Machines");
        terminal.types("m");
        terminal.shows("▌  Mode");
        terminal.types("\x1b[C");
        terminal.shows("not on this one.");
        terminal.types("s");
        terminal.until("Home, Hub only", |text| text.contains("Pair a device  p") && text.contains("Hub only"));
        assert!(unit(&scratch, "pill-hub.service").contains("PILL_HUB_LOCAL_NODE=off"));
        assert!(unit(&scratch, "pill-hub.service.d/pill-nodes.conf").contains("100.101.102.103"), "machines still join");
        terminal.shows("iPhone");
        terminal.types("s");
        terminal.shows("Remove service");
        terminal.types("u");
        terminal.shows("Your data stays in");
        terminal.shows("~/.local/share/pill-hub.");
        terminal.types("y");
        terminal.shows("Pill isn't running");
        assert!(unit(&scratch, "pill-hub.service").is_empty() && scratch.home().join(".local/share/pill-hub/record.db").exists());
        drop(terminal);

        // A relay of the owner's own outlives the service, and a hub set up
        // again while it is stopped.
        let own = "https://relay.example.com";
        let hub = |args: &[&str]| {
            let out = scratch.command(bin.join("pill-hub"), args).env("PILL_HUB_DATA", scratch.home().join(".local/share/pill-hub")).output().unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8(out.stdout).unwrap()
        };
        let relay = || hub(&["get", "rows", "{\"kind\":\"workspace\"}"]).contains(own);
        let service = |word: &str| {
            let out = scratch.command(bin.join("pill"), &["service", word]).output().unwrap();
            assert!(out.status.success(), "{word}: {}", String::from_utf8_lossy(&out.stderr));
        };
        service("enable");
        assert!(!relay());
        hub(&["cmd", "workspace.set_connection", &format!("{{\"relay_url\":\"{own}\"}}")]);
        assert!(relay());
        service("disable");
        service("enable");
        assert!(relay(), "taking the service away and back cleared the relay");
        service("stop");
        let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["setup"]), &DARK, (80, 24));
        terminal.shows("Relay           Kept as it is");
        terminal.types("s");
        terminal.shows("Pair a device  p");
        assert!(relay(), "Set up on a stopped hub cleared the relay");
        terminal.types("q");
        assert!(terminal.ends().success());
        drop(studio_services);
        drop(services);
    });
}

#[test]
#[ignore = "needs pill-hub and pill-watchdog built (this file's own words)"]
fn setup_with_no_systemd_runs_the_hub_until_the_window_closes() {
    // SAFETY: takes nothing and cannot fail.
    assert_ne!(unsafe { libc::geteuid() }, 0, "run this as a user");
    let scratch = Scratch::new("window");
    let bin = install(&scratch, None);
    let port = free_port();
    // Only this machine's own programs: no stand-in for systemd.
    let mut pill = scratch.command(bin.join("pill"), &["setup", "--hub-only"]);
    pill.env("PATH", format!("{}:/usr/bin:/bin", bin.display())).env("PILL_HUB_CLIENTS", "");
    if pill_has_systemd() {
        return;
    }
    // Something else holds the port first: said, and put right in place.
    let held = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    let mut terminal = Terminal::open(pill, &DARK, (80, 24));
    terminal.shows("Agents run on your other machines or in cloud sandboxes,");
    terminal.goes_to("Background");
    let text = terminal.shows("No systemd here. Runs until you close this window.");
    assert!(text.contains("▌  Background      Off"), "{text}");
    here_alone(&mut terminal, port);
    terminal.types("s");
    terminal.shows(&format!("Port {port} is already in use"));
    drop(held);
    terminal.types("r");
    terminal.shows(OPEN_HERE);
    let up = || std::net::TcpStream::connect(("127.0.0.1", port)).is_ok();
    assert!(up());
    terminal.types("q");
    assert!(terminal.ends().success());
    let within = Instant::now() + Duration::from_secs(20);
    while up() {
        assert!(Instant::now() < within, "the hub outlived its window");
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// A hub with no service, in a folder typed on the screen: nothing but this
/// window knows where it is.
#[test]
#[ignore = "needs pill-hub and pill-watchdog built (this file's own words)"]
fn setup_with_no_systemd_goes_on_in_a_folder_typed_there() {
    if !pill_has_systemd() {
        in_a_folder_typed("typed", false);
    }
}

/// The same with Background turned off, and pill.link, which does not answer.
#[test]
#[ignore = "needs pill-hub and pill-watchdog built (this file's own words)"]
fn setup_with_background_off_goes_on_in_a_folder_typed_there() {
    in_a_folder_typed("typed-off", true);
}

fn in_a_folder_typed(name: &str, manager: bool) {
    // SAFETY: takes nothing and cannot fail.
    assert_ne!(unsafe { libc::geteuid() }, 0, "run this as a user");
    let scratch = Scratch::new(name);
    let bin = install(&scratch, None);
    let services = Services(&scratch);
    let port = free_port();
    let own = scratch.0.join("own");
    let folder = own.display().to_string();
    let open = || {
        let mut pill = scratch.command(bin.join("pill"), &["setup", "--hub-only"]);
        if !manager {
            pill.env("PATH", format!("{}:/usr/bin:/bin", bin.display()));
        }
        let mut terminal = Terminal::open(pill, &DARK, (100, 32));
        terminal.shows("Advanced settings");
        terminal.sets("Data folder", &folder);
        if manager {
            terminal.goes_to("Background");
            terminal.types("\x1b[C");
        }
        terminal.shows("Advanced settings");
        terminal
    };
    let leaves = |mut terminal: Terminal| {
        terminal.types("q");
        assert!(terminal.ends().success());
        let left = terminal.text();
        let within = Instant::now() + Duration::from_secs(20);
        while std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
            assert!(Instant::now() < within, "the hub outlived its window");
            std::thread::sleep(Duration::from_millis(100));
        }
        left
    };

    // A new one: the first time, to its end.
    let mut terminal = open();
    if manager {
        terminal.sets("Listen address", &format!("127.0.0.1:{port}"));
        terminal.sets("Relay", &format!("https://127.0.0.1:{}", free_port()));
        terminal.types("s");
        terminal.shows("Can't reach pill.link. Trying again");
        terminal.types("\x1b");
        terminal.shows("Pair a device  p");
    } else {
        here_alone(&mut terminal, port);
        terminal.types("s");
        terminal.shows(OPEN_HERE);
    }
    let left = leaves(terminal);
    assert!(left.contains(&format!("pill setup --data {folder}")), "how to be back names the folder:\n{left}");
    assert!(own.join("record.db").exists() && !scratch.home().join(".local/share/pill-hub").exists());

    // The same one, which has a hub now: its own ways, and its Home.
    let mut terminal = open();
    let text = terminal.shows(&format!("Listen address  127.0.0.1:{port}"));
    assert!(!text.contains("Connection "), "{text}");
    terminal.types("s");
    let text = terminal.until("Home", |text| text.contains("Pair a device  p") || text.contains(" !  "));
    assert!(text.contains("Hub only") && !text.contains(" !  "), "{text}");
    leaves(terminal);
    drop(services);
}

/// A folder whose hub does not start, tried again, then a new one typed: that
/// is the first time, and ends where the first time does. Its service runs all
/// the while, starting it again and again, and no agent is asked about.
#[test]
#[ignore = "needs pill-hub and pill-watchdog built (this file's own words)"]
fn setup_in_a_new_folder_after_one_that_did_not_start_is_the_first_time() {
    // SAFETY: takes nothing and cannot fail.
    assert_ne!(unsafe { libc::geteuid() }, 0, "root's units are the whole machine's: run this as a user");
    let scratch = Scratch::new("broken");
    let bin = install(&scratch, None);
    let services = Services(&scratch);
    let port = free_port();
    let (broken, new) = (scratch.0.join("broken"), scratch.0.join("new"));
    std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700).create(&broken).unwrap();
    std::fs::write(broken.join("record.db"), "no record of any hub's").unwrap();
    let more = scratch.home().join(".config/systemd/user/pill-hub.service.d");
    std::fs::create_dir_all(&more).unwrap();
    std::fs::write(more.join("tries.conf"), "[Service]\nEnvironment=\"PILL_WATCHDOG_MAX_CRASHES=0\"\n").unwrap();
    let tries = || std::fs::read_to_string(scratch.home().join(".systemd/pill-hub.service.pid")).is_ok_and(|pid| Path::new("/proc").join(pid.trim()).exists());
    let mut pill = scratch.command(bin.join("pill"), &["setup", "--hub-only"]);
    pill.env("PILL_HUB_HEALTH_TIMEOUT", "12");
    let mut terminal = Terminal::open(pill, &DARK, (100, 32));
    terminal.shows("Advanced settings");
    terminal.sets("Listen address", &format!("127.0.0.1:{port}"));
    terminal.sets("Data folder", &broken.display().to_string());
    terminal.types("s");
    let why = |text: &str| text.lines().find(|row| row.contains(" !  ")).map(|row| row.trim().to_owned());
    let first = why(&terminal.shows("Pill didn't start"));
    assert!(tries(), "its service gave up");
    terminal.types("r");
    terminal.shows("Starting");
    assert_eq!(why(&terminal.shows("Pill didn't start")), first, "tried again, it says no more than it did");
    assert!(tries(), "its service gave up");
    terminal.types("a");
    let text = terminal.shows("Advanced settings");
    assert!(!text.contains("Connection "), "{text}");
    terminal.sets("Data folder", &new.display().to_string());
    terminal.shows("Workspace       My hive");
    here_alone(&mut terminal, port);
    terminal.types("s");
    terminal.shows(OPEN_HERE);
    assert!(unit(&scratch, "pill-hub.service").contains(&new.display().to_string()));
    terminal.types("q");
    assert!(terminal.ends().success());
    drop(services);
}

#[test]
#[ignore = "needs pill-hub and pill-watchdog built (this file's own words)"]
fn setup_again_leaves_a_hub_that_runs_alone_and_undoes_what_fails() {
    // SAFETY: takes nothing and cannot fail.
    assert_ne!(unsafe { libc::geteuid() }, 0, "root's units are the whole machine's: run this as a user");
    let scratch = Scratch::new("again");
    let bin = install(&scratch, None);
    let services = Services(&scratch);
    let (port, other) = (free_port(), free_port());
    let state = scratch.home().join(".systemd");
    let pid = || std::fs::read_to_string(state.join("pill-hub.service.pid")).unwrap_or_default();
    let up = |port: u16| std::net::TcpStream::connect(("127.0.0.1", port)).is_ok();
    let open = || {
        let mut pill = scratch.command(bin.join("pill"), &["setup", "--hub-only"]);
        pill.env("PILL_HUB_HEALTH_TIMEOUT", "20");
        let terminal = Terminal::open(pill, &DARK, (100, 32));
        terminal.shows("Advanced settings");
        terminal
    };
    let at = |port: u16| {
        let mut terminal = open();
        terminal.sets("Listen address", &format!("127.0.0.1:{port}"));
        terminal.types("s");
        terminal
    };
    let leave = |mut terminal: Terminal| {
        terminal.types("q");
        assert!(terminal.ends().success());
    };
    let mut terminal = open();
    here_alone(&mut terminal, port);
    terminal.types("s");
    terminal.shows(OPEN_HERE);
    leave(terminal);
    let first = pid();
    assert!(up(port) && !first.is_empty());

    // Nothing changed: it is not started again.
    let mut terminal = open();
    terminal.types("s");
    std::thread::sleep(Duration::from_millis(500));
    terminal.shows("Advanced settings");
    leave(terminal);
    assert_eq!(pid(), first, "started again for nothing");

    // A change it does not come up with is undone, and said to be only then.
    std::fs::write(state.join("refuse"), format!("127.0.0.1:{other}")).unwrap();
    let terminal = at(other);
    terminal.shows("Refused. It runs as before");
    assert!(up(port) && !up(other));
    leave(terminal);
    let written = unit(&scratch, "pill-hub.service");
    assert!(written.contains(&format!("PILL_HUB_CLIENTS=127.0.0.1:{port}")) && !written.contains(&other.to_string()), "{written}");
    std::fs::write(state.join("refuse"), "ExecStart").unwrap();
    let terminal = at(other);
    terminal.shows("Refused. Your old settings didn't start either");
    assert!(!up(port));
    // Tried again, there is no hub that ran to put back, or to speak of; its
    // settings are kept all the same.
    let mut terminal = terminal;
    terminal.types("r");
    terminal.until("the reason alone", |text| text.contains("Pill didn't start") && text.contains("Refused") && !text.contains("Refused."));
    let written = unit(&scratch, "pill-hub.service");
    assert!(written.contains(&format!("PILL_HUB_CLIENTS=127.0.0.1:{port}")) && !written.contains(&other.to_string()), "{written}");
    leave(terminal);
    std::fs::remove_file(state.join("refuse")).unwrap();
    let started = scratch.command(bin.join("pill"), &["service", "start"]).output().unwrap();
    assert!(started.status.success(), "{}", String::from_utf8_lossy(&started.stderr));
    // By its own word: the watchdog has the port before the hub is up.
    let until = Instant::now() + Duration::from_secs(30);
    while !scratch.command(bin.join("pill"), &["status"]).output().is_ok_and(|out| String::from_utf8_lossy(&out.stdout).contains("Running,")) {
        assert!(Instant::now() < until, "it was started");
        std::thread::sleep(Duration::from_millis(100));
    }

    // Background off: never over a file a person changed.
    let off = || {
        let mut terminal = open();
        terminal.goes_to("Background");
        terminal.types("\x1b[C");
        terminal.shows("Runs until you close this window.");
        terminal.types("s");
        terminal
    };
    let file = scratch.home().join(".config/systemd/user/pill-hub.service");
    let own = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, own.replace("[Service]\n", "[Service]\nNice=5\n")).unwrap();
    let runs = pid();
    let terminal = off();
    terminal.shows("was changed by hand.");
    assert!(up(port) && pid() == runs && file.exists());
    leave(terminal);
    // A variable of the person's own goes with it.
    std::fs::write(&file, own.replace("[Service]\n", "[Service]\nEnvironment=\"HTTPS_PROXY=http://proxy.lan:3128\"\n")).unwrap();
    let terminal = off();
    terminal.shows("This window");
    assert!(up(port) && !file.exists());
    let hub = std::fs::read_dir("/proc").unwrap().flatten().find(|process| std::fs::read_link(process.path().join("exe")).is_ok_and(|exe| exe == bin.join("pill-hub")) && std::fs::read(process.path().join("cmdline")).is_ok_and(|line| line.ends_with(b"\0run\0")));
    let environment = std::fs::read(hub.expect("it runs in this window").path().join("environ")).unwrap();
    assert!(String::from_utf8_lossy(&environment).contains("HTTPS_PROXY=http://proxy.lan:3128"));
    leave(terminal);
    drop(services);
}

#[test]
#[ignore = "needs pill-hub and pill-watchdog built (this file's own words)"]
fn setup_disabled_and_enabled_again_is_the_same_hub() {
    // SAFETY: takes nothing and cannot fail.
    assert_ne!(unsafe { libc::geteuid() }, 0, "root's units are the whole machine's: run this as a user");
    let scratch = Scratch::new("kept");
    let bin = install(&scratch, None);
    let services = Services(&scratch);
    let port = free_port();
    let data = scratch.home().join(".local/share/pill-hub");
    let kept = data.join("service.disabled.json");
    let service = |args: &[&str]| {
        let out = scratch.command(bin.join("pill"), &[&["service"], args].concat()).output().unwrap();
        (out.status.success(), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
    };
    let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["setup", "--hub-only"]), &DARK, (100, 32));
    here_alone(&mut terminal, port);
    terminal.types("s");
    terminal.shows(OPEN_HERE);
    terminal.types("q");
    assert!(terminal.ends().success());
    let was = unit(&scratch, "pill-hub.service");
    assert!(was.contains("PILL_HUB_LOCAL_NODE=off") && was.contains(&format!("PILL_HUB_CLIENTS=127.0.0.1:{port}")), "{was}");

    // Twice over: from the terminal's words, and from its screen.
    for by_screen in [false, true] {
        if by_screen {
            let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["service"]), &DARK, (80, 24));
            terminal.shows("Remove service");
            terminal.types("u");
            terminal.shows("Your data stays in");
            terminal.types("y");
            terminal.shows("Pill isn't running");
            terminal.types("q");
            assert!(terminal.ends().success());
        } else {
            let (ok, said) = service(&["disable"]);
            assert!(ok && said.contains("removed. Its data stays"), "{said}");
        }
        assert!(unit(&scratch, "pill-hub.service").is_empty());
        let meta = std::fs::metadata(&kept).unwrap();
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o777, 0o600);
        let (ok, said) = service(&["enable"]);
        assert!(ok && said.contains(&format!("The hub's service is running: Hub only, at 127.0.0.1:{port}.")), "{said}");
        assert_eq!(unit(&scratch, "pill-hub.service"), was);
        assert!(!kept.exists(), "its service says it now");
    }

    // One with a node is made Hub only as it is enabled, and by no word that
    // would go unheard.
    service(&["disable"]);
    let text = std::fs::read_to_string(&kept).unwrap();
    std::fs::write(&kept, text.replace("true", "false")).unwrap();
    let (ok, said) = service(&["enable", "--hub-only"]);
    assert!(ok && said.contains("Hub only, at"), "{said}");
    let (ok, said) = service(&["enable", "--hub-only"]);
    assert!(ok && said.contains("Hub only, at"), "{said}");
    let file = scratch.home().join(".config/systemd/user/pill-hub.service");
    std::fs::write(&file, was.replace("PILL_HUB_LOCAL_NODE=off", "PILL_HUB_LOCAL_NODE=/no/node")).unwrap();
    let (ok, said) = service(&["enable", "--hub-only"]);
    assert!(!ok && said.contains("pill setup --hub-only"), "{said}");

    // In a folder of the person's own: it is named as the service goes, and
    // typed on the screen it brings its mode and address back.
    std::fs::write(&file, &was).unwrap();
    service(&["disable"]);
    let own = scratch.0.join("my hub");
    std::fs::rename(&data, &own).unwrap();
    let folder = own.display().to_string();
    let (ok, said) = service(&["enable", "--data", &folder]);
    assert!(ok, "{said}");
    let (ok, said) = service(&["disable"]);
    assert!(ok && said.contains(&format!("Its data stays in {folder}\n")) && said.contains(&format!("pill service enable --data '{folder}'")), "{said}");
    let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &[]), &DARK, (100, 32));
    terminal.shows("Start Pill  Enter");
    terminal.types("a");
    terminal.sets("Data folder", &folder);
    // It has a hub, whose ways are its owner's: none is asked about, or
    // turned on.
    let text = terminal.shows(&format!("Listen address  127.0.0.1:{port}"));
    assert!(!text.contains("Connection "), "{text}");
    terminal.types("s");
    let text = terminal.until("Home", |text| text.contains("Pair a device  p") || text.contains(" !  "));
    assert!(text.contains("This machine") && !text.contains("pill.link"), "{text}");
    terminal.types("q");
    assert!(terminal.ends().success());
    let again = unit(&scratch, "pill-hub.service");
    assert!(again.contains("PILL_HUB_LOCAL_NODE=off") && again.contains(&format!("PILL_HUB_CLIENTS=127.0.0.1:{port}")) && again.contains(&folder), "{again}");
    drop(services);
}

/// pill.link does not answer: the hub runs all the same, and the way on is
/// shown, not a screen that waits for ever.
#[test]
#[ignore = "needs pill-hub and pill-watchdog built (this file's own words)"]
fn setup_with_no_way_out_offers_another_and_the_dashboard() {
    // SAFETY: takes nothing and cannot fail.
    assert_ne!(unsafe { libc::geteuid() }, 0, "root's units are the whole machine's: run this as a user");
    let scratch = Scratch::new("offline");
    let bin = install(&scratch, None);
    let services = Services(&scratch);
    // As logind answers a user whom polkit does not let: said beside it, and
    // no reason not to go on.
    std::fs::create_dir_all(scratch.home().join(".systemd")).unwrap();
    std::fs::write(scratch.home().join(".systemd/linger-refused"), "").unwrap();
    let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["setup", "--hub-only"]), &DARK, (80, 24));
    terminal.shows("Advanced settings");
    terminal.sets("Listen address", &format!("127.0.0.1:{}", free_port()));
    // A port nothing listens at.
    terminal.sets("Relay", &format!("https://127.0.0.1:{}", free_port()));
    terminal.types("s");
    terminal.shows("Can't reach pill.link. Trying again");
    let text = terminal.shows("Stops when you log out. To keep it running:");
    assert!(text.contains("sudo loginctl enable-linger") && text.contains("Connect another way  v") && text.contains("r  Try now") && text.contains("Copy command"), "{text}");
    terminal.types("\x1b");
    terminal.shows("Pair a device  p");
    terminal.types("q");
    assert!(terminal.ends().success());
    drop(services);
}

/// A machine whose own systemd would be found.
fn pill_has_systemd() -> bool {
    std::process::Command::new("systemctl").args(["--user", "show-environment"]).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|status| status.success())
}
