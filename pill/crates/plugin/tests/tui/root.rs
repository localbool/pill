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
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::rig::Scratch;
use super::setup::{free_port, install, Services};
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
    let mut set = |ups: &str, to: &str| {
        terminal.types(ups);
        terminal.types("\r\x15");
        terminal.types(&format!("{to}\r"));
        terminal.shows(to);
    };
    set("\x1b[A\x1b[A", &name);
    set("\x1b[A", &format!("127.0.0.1:{port}"));
    terminal.types("\x1b[B\x1b[B\x1b[B\r");
    terminal.until("Connection", |text| text.contains("How your devices reach this hub") || text.contains(" !  "));
    terminal.shows("2 of 3");
    let text = std::fs::read_to_string(unit).unwrap();
    assert!(text.contains(&format!("\nUser={name}\n")) && text.contains("After=network-online.target tailscaled.service\n"), "{text}");
    for made in ["", "record.db", "owner", "local.key", "hub.sock"] {
        assert_eq!(std::fs::symlink_metadata(data.join(made)).unwrap().uid(), uid, "{made} is theirs");
    }
    // Paired through, by the line held as them.
    terminal.types("4");
    terminal.shows("Open the link in a browser on this machine.");
    terminal.shows("Waiting for a device");
    for process in std::fs::read_dir("/proc").unwrap().flatten() {
        let theirs = std::fs::metadata(process.path()).is_ok_and(|meta| meta.uid() == uid);
        let environment = std::fs::read(process.path().join("environ")).unwrap_or_default();
        assert!(!theirs || !String::from_utf8_lossy(&environment).contains("ROOTS_OWN"), "{:?} runs as {name} with root's own", process.path());
    }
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
    drop(services);
}
