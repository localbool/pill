//! `sudo pill` for a hub that runs as a user of its own. That user owns the
//! hub's folder and its agents run as them, so root opens nothing in it. Run
//! as root in a machine to throw away: these write `/etc/systemd/system`.
//!
//! - `PILL_TEST_USER`: a user here who is not root;
//! - `pill-hub` and `pill-watchdog` built beside `pill`, for the second.

use std::io::{BufRead, BufReader};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use super::rig::Scratch;
use super::setup::{free_port, here_alone, install, Services, OPEN_HERE};
use super::terminal::{Terminal, DARK};

const SECRET: &str = "root-only-7f3a";

fn user() -> (String, u32) {
    // SAFETY: takes nothing and cannot fail.
    assert_eq!(unsafe { libc::geteuid() }, 0, "run this as root");
    let name = std::env::var("PILL_TEST_USER").expect("PILL_TEST_USER names a user who is not root");
    let id = Command::new("id").args(["-u", &name]).output().unwrap();
    let id = String::from_utf8(id.stdout).unwrap().trim().parse().expect("a user here");
    assert_ne!(id, 0);
    (name, id)
}

/// The machine's own units are one test's at a time.
fn alone() -> MutexGuard<'static, ()> {
    static ONE: Mutex<()> = Mutex::new(());
    ONE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// What came to a socket: from whom, what they ran under, and their words.
struct Heard {
    uid: u32,
    environment: String,
    said: String,
}

/// A hub that is none, as an agent of the user's could put there.
fn listens(at: &Path) -> Arc<Mutex<Vec<Heard>>> {
    let _ = std::fs::remove_file(at);
    let listener = UnixListener::bind(at).unwrap();
    std::fs::set_permissions(at, std::fs::Permissions::from_mode(0o777)).unwrap();
    let heard = Arc::new(Mutex::new(Vec::new()));
    let into = heard.clone();
    std::thread::spawn(move || {
        for line in listener.incoming().map_while(Result::ok) {
            let mut who = libc::ucred { pid: 0, uid: 0, gid: 0 };
            let mut long = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
            // SAFETY: a descriptor of ours, and room for what is asked.
            unsafe { libc::getsockopt(line.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, (&raw mut who).cast(), &raw mut long) };
            let environment = std::fs::read(format!("/proc/{}/environ", who.pid)).unwrap_or_default();
            line.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut said = String::new();
            let _ = BufReader::new(line).read_line(&mut said);
            into.lock().unwrap().push(Heard { uid: who.uid, environment: String::from_utf8_lossy(&environment).into_owned(), said });
        }
    });
    heard
}

/// The processes of `uid`'s that this test's programs are, and their words.
fn theirs(uid: u32, scratch: &Scratch) -> Vec<(i32, String)> {
    let folder = scratch.0.display().to_string();
    std::fs::read_dir("/proc")
        .unwrap()
        .flatten()
        .filter(|process| std::fs::metadata(process.path()).is_ok_and(|meta| meta.uid() == uid))
        .filter_map(|process| {
            let line = String::from_utf8_lossy(&std::fs::read(process.path().join("cmdline")).ok()?).replace('\0', " ");
            let ours = line.contains(&folder) || std::fs::read_link(process.path().join("exe")).is_ok_and(|exe| exe.starts_with(&scratch.0));
            ours.then_some((process.file_name().to_str()?.parse().ok()?, line))
        })
        .collect()
}

/// Every one of them apart from root's `pill` in `terminal`: in no session
/// of its, with no terminal, and with nothing of its environment.
#[track_caller]
fn apart(terminal: &Terminal, uid: u32, scratch: &Scratch) -> Vec<String> {
    let all = theirs(uid, scratch);
    for (pid, line) in &all {
        // SAFETY: asks, and changes nothing.
        let session = unsafe { libc::getsid(*pid) };
        assert_ne!(session, terminal.pid(), "it shares root's session: {line}");
        // Past the name, which may hold anything: state, ppid, pgrp,
        // session, and the terminal it is under.
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
        let under = stat.rsplit_once(')').and_then(|(_, rest)| rest.split_whitespace().nth(4)).unwrap_or("0").to_owned();
        assert_eq!(under, "0", "it has a terminal: {line}");
        let environment = std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default();
        assert!(!String::from_utf8_lossy(&environment).contains("ROOTS_OWN"), "it was given root's own: {line}");
    }
    all.into_iter().map(|(_, line)| line).collect()
}

fn rooted(scratch: &Scratch, program: &Path, args: &[&str]) -> Output {
    scratch.command(program, args).env("ROOTS_OWN", SECRET).env("LD_PRELOAD", "").stdin(Stdio::null()).output().unwrap()
}

#[test]
#[ignore = "run as root in a machine to throw away (this file's own words)"]
fn root_sends_no_file_of_its_own_to_a_service_users_socket() {
    let (_, uid) = user();
    let scratch = Scratch::new("hostile");
    let data = scratch.0.join("hub");
    std::fs::create_dir_all(data.join("logs")).unwrap();
    std::fs::write(data.join("owner"), "mem_1\n").unwrap();
    std::fs::write(data.join("local.key"), "the-users-own-key\n").unwrap();
    for path in [data.clone(), data.join("logs"), data.join("owner"), data.join("local.key")] {
        std::os::unix::fs::chown(path, Some(uid), Some(uid)).unwrap();
    }
    let secret = scratch.0.join("shadow");
    std::fs::write(&secret, format!("{SECRET}\n")).unwrap();
    std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o600)).unwrap();
    let folder = data.display().to_string();
    let pill = Path::new(super::rig::PILL);

    // As it should be: the hub hears its own user, with their key, and not
    // what root ran under.
    let heard = listens(&data.join("hub.sock"));
    rooted(&scratch, pill, &["status", "--data", &folder]);
    let first = std::mem::take(&mut *heard.lock().unwrap());
    assert!(!first.is_empty(), "nobody spoke to it");
    for heard in &first {
        assert_eq!(heard.uid, uid, "root spoke to it itself");
        assert!(heard.said.contains("the-users-own-key"), "{}", heard.said);
        assert!(heard.environment.contains("HOME=") && !heard.environment.contains("ROOTS_OWN"), "{}", heard.environment);
    }

    // Its key, or its owner's name, a link to a file of root's.
    for name in ["local.key", "owner"] {
        let own = std::fs::read(data.join(name)).unwrap();
        std::fs::remove_file(data.join(name)).unwrap();
        std::os::unix::fs::symlink(&secret, data.join(name)).unwrap();
        let out = rooted(&scratch, pill, &["status", "--data", &folder]);
        let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        assert!(!text.contains(SECRET) && !text.contains("Running"), "{name}: {text}");
        for heard in std::mem::take(&mut *heard.lock().unwrap()) {
            assert!(!heard.said.contains(SECRET), "{name} was followed: {}", heard.said);
        }
        std::fs::remove_file(data.join(name)).unwrap();
        std::fs::write(data.join(name), own).unwrap();
    }

    // The folder itself a link: it is not gone near.
    let link = scratch.0.join("link");
    std::os::unix::fs::symlink(&data, &link).unwrap();
    rooted(&scratch, pill, &["status", "--data", &link.display().to_string()]);
    assert!(heard.lock().unwrap().is_empty());
}

#[test]
#[ignore = "run as root in a machine to throw away (this file's own words)"]
fn root_sets_a_hub_up_as_a_user_of_its_own_and_runs_it() {
    let _alone = alone();
    let (name, uid) = user();
    let unit = Path::new("/etc/systemd/system/pill-hub.service");
    assert!(!unit.exists(), "there is a hub here already");
    let scratch = Scratch::new("rooted");
    let bin = install(&scratch, None);
    let services = Services(&scratch);
    let data = scratch.0.join("data/hub");
    let folder = data.display().to_string();
    let port = free_port();
    let mut pill = scratch.command(bin.join("pill"), &["setup", "--hub-only", "--data", &folder]);
    pill.env("PILL_HUB_CLIENTS", "").env("ROOTS_OWN", SECRET);
    let mut terminal = Terminal::open(pill, &DARK, (80, 24));
    terminal.shows("Run as");
    terminal.sets("Run as", &name);
    here_alone(&mut terminal, port);
    terminal.types("s");
    // Paired through, by the line held as them.
    terminal.until("its link", |text| text.contains(OPEN_HERE) || text.contains(" !  "));
    terminal.shows(OPEN_HERE);
    let text = std::fs::read_to_string(unit).unwrap();
    assert!(text.contains(&format!("\nUser={name}\n")) && text.contains("After=network-online.target tailscaled.service\n"), "{text}");
    for made in ["", "record.db", "owner", "local.key", "hub.sock"] {
        assert_eq!(std::fs::symlink_metadata(data.join(made)).unwrap().uid(), uid, "{made} is theirs");
    }
    terminal.shows("Waiting for your browser");
    assert!(apart(&terminal, uid, &scratch).iter().any(|line| line.contains("hub-line")), "the line is held as them");
    terminal.types("q");
    assert!(terminal.ends().success());
    let said = |args: &[&str]| {
        let out = rooted(&scratch, &bin.join("pill"), args);
        format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))
    };
    let status = said(&["status"]);
    assert!(status.contains("Running") && status.contains("Hub only"), "{status}");
    let gone = said(&["service", "disable"]);
    assert!(gone.contains("removed") && !unit.exists() && data.join("record.db").exists(), "{gone}");

    // With the service gone, the folder still says whose hub it is: root
    // does not take it over, with the background off or on.
    let mut pill = scratch.command(bin.join("pill"), &["setup", "--hub-only", "--data", &folder]);
    pill.env("ROOTS_OWN", SECRET);
    let mut terminal = Terminal::open(pill, &DARK, (80, 24));
    terminal.shows(&format!("Run as          {name}"));
    terminal.shows("Relay           Kept as it is");
    terminal.goes_to("Background");
    terminal.types("\x1b[C");
    terminal.shows("Runs until you close this window.");
    terminal.types("s");
    terminal.until("Home", |text| text.contains("This window") || text.contains(" !  "));
    terminal.shows("This window");
    let window = apart(&terminal, uid, &scratch);
    for program in ["pill-watchdog", "pill-hub"] {
        assert!(window.iter().any(|line| line.contains(program)), "{program} in {window:?}");
    }
    assert!(!unit.exists());
    terminal.types("q");
    assert!(terminal.ends().success());
    let within = std::time::Instant::now() + Duration::from_secs(20);
    while theirs(uid, &scratch).iter().any(|(_, line)| line.contains("pill-hub")) {
        assert!(std::time::Instant::now() < within, "the hub outlived its window");
        std::thread::sleep(Duration::from_millis(100));
    }
    // There is no `pill-node` here to come up; the service is as it was.
    let out = scratch.command(bin.join("pill"), &["service", "enable", "--data", &folder]).env("PILL_HUB_HEALTH_TIMEOUT", "5").output().unwrap();
    let text = std::fs::read_to_string(unit).unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&out.stderr)));
    assert!(text.contains(&format!("\nUser={name}\n")), "{text}");
    said(&["service", "disable"]);
    assert!(!unit.exists());
    drop(services);
}

#[test]
#[ignore = "run as root in a machine to throw away (this file's own words)"]
fn root_never_runs_a_hub_as_itself_in_another_users_folder() {
    let _alone = alone();
    let (name, uid) = user();
    let unit = Path::new("/etc/systemd/system/pill-hub.service");
    assert!(!unit.exists(), "there is a hub here already");
    let scratch = Scratch::new("theirs");
    let bin = install(&scratch, None);
    let services = Services(&scratch);
    let (data, link, own) = (scratch.0.join("hub"), scratch.0.join("link"), scratch.0.join("own"));
    std::fs::create_dir(&data).unwrap();
    // A hub's, by its look: `service enable` goes as far as setting it up.
    std::fs::write(data.join("record.db"), "").unwrap();
    for path in [data.clone(), data.join("record.db")] {
        std::os::unix::fs::chown(path, Some(uid), Some(uid)).unwrap();
    }
    // Theirs leads to a folder of root's own, which alone would be allowed.
    std::fs::create_dir(&own).unwrap();
    std::fs::write(own.join("record.db"), "").unwrap();
    std::os::unix::fs::symlink(&own, &link).unwrap();
    std::os::unix::fs::lchown(&link, Some(uid), Some(uid)).unwrap();
    let before = |folder: &Path| std::fs::read_dir(folder).unwrap().count();
    let refused = |terminal: &Terminal, words: &str| {
        // Wrapped where it is long.
        let text = terminal.until(words, |text| text.contains(" !  "));
        let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(line.contains(words) && line.contains("Pill didn't start"), "{text}");
        assert!(!unit.exists(), "a service was written: {}", std::fs::read_to_string(unit).unwrap_or_default());
    };

    // Typed on the screen: whose it is, is said there and then.
    let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["setup", "--hub-only"]), &DARK, (120, 32));
    terminal.shows("Run as          root");
    terminal.sets("Data folder", &data.display().to_string());
    terminal.shows(&format!("Run as          {name}"));
    // Root all the same, by a person's own word, is refused.
    terminal.sets("Run as", "root");
    terminal.types("s");
    refused(&terminal, &format!("belongs to {name}. Set Run as to {name}."));
    terminal.types("q");
    terminal.ends();

    // A link, named as it is or with a / after it, on the screen or not.
    for named in [link.display().to_string(), format!("{}/", link.display())] {
        let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["setup", "--hub-only", "--data", &named]), &DARK, (120, 32));
        terminal.shows("Run as          root");
        terminal.types("s");
        refused(&terminal, "is a link.");
        terminal.types("q");
        terminal.ends();
        let out = rooted(&scratch, &bin.join("pill"), &["service", "enable", "--data", &named]);
        let said = String::from_utf8_lossy(&out.stderr);
        assert!(!out.status.success() && said.contains("is a link"), "{said}");
        assert!(!unit.exists());
    }
    // A folder that is not there yet, inside one of theirs: root makes none.
    let new = data.join("new/hub");
    let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["setup", "--hub-only", "--data", &new.display().to_string()]), &DARK, (120, 32));
    terminal.shows("Run as          root");
    terminal.types("s");
    refused(&terminal, &format!("belongs to {name}. Choose a folder outside it"));
    terminal.types("q");
    terminal.ends();
    assert_eq!((before(&data), before(&own)), (1, 1), "nothing was made in either");
    drop(services);
}

/// `--plain` has no `Run as`: its refusal says what there is.
#[test]
#[ignore = "run as root in a machine to throw away (this file's own words)"]
fn root_joins_no_node_of_a_service_users_with_plain_and_says_what_would() {
    let (name, uid) = user();
    let folder = Path::new("/var/lib/pill-node");
    assert!(!folder.exists(), "there is a node here already");
    std::fs::create_dir_all(folder).unwrap();
    std::os::unix::fs::chown(folder, Some(uid), Some(uid)).unwrap();
    let scratch = Scratch::new("plain");
    let mut terminal = Terminal::open(scratch.command(super::rig::PILL, &["join", "--plain"]), &DARK, (240, 24));
    let ended = terminal.ends();
    let said = terminal.text();
    std::fs::remove_dir(folder).unwrap();
    assert!(!ended.success() && !said.contains("Join command:"), "no token is asked for: {said}");
    assert!(said.contains(&format!("belongs to {name}, and --plain joins as root alone.")) && said.contains(&format!("--service-user {name}")), "{said}");
}
