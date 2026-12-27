//! Pairing from the terminal, end to end.

use std::process::{Command, Stdio};
use std::time::Duration;

use super::rig::{on_hub_stacks, Device, Rig, Scratch, PILL, TAILNET};
use super::terminal::{Look, Terminal, DARK, LIGHT};

/// The code on the screen, once there is one that reads.
#[track_caller]
fn code(terminal: &Terminal) -> String {
    terminal.shows("Waiting for your device");
    let mut read = None;
    terminal.until("a code that reads", |_| true);
    for _ in 0..50 {
        read = terminal.code();
        if read.is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    read.unwrap_or_else(|| panic!("no code that reads on\n{}", terminal.text()))
}

#[test]
fn a_device_is_let_in_from_the_code_and_so_is_the_next_with_nothing_to_type() {
    on_hub_stacks(|| async {
        let rig = Rig::start("pair", |config| config.tailscale_url = Some(TAILNET.into())).await;
        let feed = rig.feed().await;
        let mut terminal = Terminal::open(rig.pill(&["pair"]), &DARK, (100, 32));
        let link = code(&terminal);
        assert!(link.starts_with(&format!("{TAILNET}/#k=hpk_")) && link.contains("&t=pd_"), "{link}");
        // The link below the code is the same one, in one unbroken string.
        assert!(terminal.raw().windows(link.len()).any(|w| w == link.as_bytes()), "the link is written whole");

        // A device that says it is something that draws.
        let mut phone = Device::opens(&feed, &link, "\u{1b}[2J\u{1b}[1;1HiPhone\u{202e}", "iOS 26\u{7}", "Safari").await.expect("its link is good");
        // `a` is held down as it appears: nothing is let in by that.
        let seen = terminal.shows("iPhone wants to sign in as Sam");
        terminal.types("aa\r");
        assert!(seen.contains("iOS 26 · Safari") && seen.contains("Approve  a") && seen.contains("pill.dev"), "{seen}");
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert!(rig.devices().await.is_empty(), "let in by a key it was not shown for");
        tokio::time::sleep(Duration::from_millis(500)).await;
        terminal.types("\r");
        let token = phone.let_in().await.expect("it is let in");
        terminal.shows("iPhone is paired");
        Device::signed_in(&feed, &token).await.expect("its token signs it in");
        terminal.types("q");
        assert!(terminal.ends().success());
        assert!(!terminal.screen(|screen| screen.alternate_screen() || screen.hide_cursor() || screen.bracketed_paste()), "the terminal is as it was");

        // Any time later: a link of its own, approved the same way.
        let mut terminal = Terminal::open(rig.pill(&["pair"]), &LIGHT, (80, 24));
        let second = code(&terminal);
        assert_ne!(second, link);
        assert!(Device::opens(&feed, &link, "Another", "", "").await.is_err(), "the first link is spent");
        let mut pad = Device::opens(&feed, &second, "iPad", "iPadOS 26", "Safari").await.unwrap();
        terminal.shows("iPad wants to sign in as Sam");
        tokio::time::sleep(Duration::from_millis(600)).await;
        terminal.types("a");
        pad.let_in().await.expect("the second is let in");
        terminal.shows("iPad is paired");
        let names: Vec<String> = rig.devices().await.iter().map(|d| d["name"].as_str().unwrap().to_owned()).collect();
        assert_eq!(names.len(), 2, "{names:?}");

        // A third is turned away, and gets nothing.
        terminal.types("p");
        terminal.shows("Waiting for your device");
        let third = code(&terminal);
        let mut stranger = Device::opens(&feed, &third, "Stranger", "", "").await.unwrap();
        terminal.shows("Stranger wants to sign in as Sam");
        tokio::time::sleep(Duration::from_millis(600)).await;
        terminal.types("d");
        assert!(stranger.let_in().await.is_err());
        terminal.shows("Stranger was denied");
        // Then a link of its own accord; quitting unused, it is ended.
        let last = code(&terminal);
        assert_ne!(last, third);
        terminal.types("q");
        assert!(terminal.ends().success());
        assert!(Device::opens(&feed, &last, "Late", "", "").await.is_err(), "a link left behind lets no one in");
        assert_eq!(rig.devices().await.len(), 2);
        rig.hub.stop().await;
    });
}

/// An Enter too many as `install.sh` downloads waits in the terminal for
/// `pill setup`: it sets nothing up, nor does one pressed as the terminal is
/// asked its colours. What Welcome says is read first.
#[test]
fn an_enter_typed_before_welcome_is_seen_starts_nothing() {
    // Alone, with no `pill-hub` beside it, a start says so and ends there.
    let scratch = Scratch::new("early");
    let pill = scratch.0.join("pill");
    std::fs::copy(PILL, &pill).unwrap();
    let slow = Look { answers: Some(Duration::from_millis(150)), ..DARK };
    for (look, before, during) in [(&DARK, "\r", ""), (&DARK, "\r\r\r", ""), (&slow, "\r", "\r"), (&slow, "", "\r\r")] {
        let mut terminal = Terminal::open_after(scratch.command(&pill, &["setup", "--from-installer"]), look, (80, 24), before);
        terminal.types(during);
        terminal.shows("Start Pill  Enter");
        // Long past the half second, and any work that had begun.
        std::thread::sleep(Duration::from_millis(1500));
        let text = terminal.text();
        assert!(text.contains("Start Pill  Enter") && text.contains("Reach it through pill.link, encrypted"), "{before:?} {during:?} was taken for a yes:\n{text}");
        assert!(!scratch.home().join(".local/share/pill-hub").exists() && !scratch.home().join(".config").exists());
        // Pressed now, it is one.
        terminal.types("\r");
        terminal.shows("pill-hub isn't beside pill");
        terminal.types("q");
        terminal.ends();
    }
}

#[test]
fn a_terminals_late_answer_opens_nothing() {
    on_hub_stacks(|| async {
        let rig = Rig::start("late", |config| config.tailscale_url = Some(TAILNET.into())).await;
        // Its colours have a `d`, an `a` and a `c` in them, and come long
        // after they were asked for.
        let look = Look { back: (0xda, 0xca, 0xda), answers: Some(Duration::from_millis(900)), ..LIGHT };
        let mut terminal = Terminal::open(rig.pill(&[]), &look, (80, 24));
        terminal.shows("Pair a device");
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let text = terminal.text();
        assert!(text.contains("Pair a device  p") && text.contains("Machines"), "{text}");
        terminal.types("\x1b[B\r");
        terminal.shows("An https address you run");
        // Stopped from outside, it gives the terminal back all the same.
        terminal.types("\x03");
        assert!(terminal.ends().success());
        assert!(!terminal.screen(|screen| screen.alternate_screen()));
        rig.hub.stop().await;
    });
}

#[test]
fn status_and_plain_pairing_are_printed_lines() {
    on_hub_stacks(|| async {
        let rig = Rig::start("plain", |config| config.tailscale_url = Some(TAILNET.into())).await;
        let said = tokio::task::block_in_place(|| rig.pill(&["status"]).output().unwrap());
        let text = String::from_utf8(said.stdout).unwrap();
        assert!(said.status.success() && text.contains("Hub            Running, 1 min, v") && text.contains("Connection     Tailscale, ready") && text.contains("Devices        0"), "{text}");
        let said = tokio::task::block_in_place(|| rig.pill(&["status", "--json"]).output().unwrap());
        let json: serde_json::Value = serde_json::from_slice(&said.stdout).unwrap();
        assert_eq!((json["hub"]["way"].as_str(), json["hub"]["devices"].as_u64()), (Some("tailscale"), Some(0)), "{json}");

        let mut terminal = Terminal::open(rig.pill(&["pair", "--plain"]), &DARK, (200, 24));
        let text = terminal.shows("&t=pd_");
        let link = text.split_whitespace().find(|word| word.starts_with(TAILNET)).unwrap().to_owned();
        let mut phone = Device::opens(&rig.feed().await, &link, "iPhone", "iOS 26", "Safari").await.unwrap();
        terminal.shows("iPhone wants to sign in as Sam (iOS 26, Safari). Approve? [y/N]");
        terminal.types("y\r");
        phone.let_in().await.expect("let in");
        terminal.shows("iPhone paired.");
        assert!(terminal.ends().success());
        rig.hub.stop().await;
    });
}

fn without_a_terminal(scratch: &Scratch, args: &[&str]) -> (Option<i32>, String, String) {
    let out = scratch.pill(args).stdin(Stdio::null()).output().unwrap();
    (out.status.code(), String::from_utf8(out.stdout).unwrap(), String::from_utf8(out.stderr).unwrap())
}

#[test]
fn install_sh_and_scripts_find_pill_as_they_expect_it() {
    let scratch = Scratch::new("cli");
    // How install.sh knows a release has these screens.
    for word in ["setup", "join", "pair", "status", "service"] {
        let (code, out, err) = without_a_terminal(&scratch, &[word, "--help"]);
        assert!(code == Some(0) && out.contains(&format!("usage: pill {word}")) && err.is_empty(), "{word}: {out}{err}");
    }
    let (code, out, _) = without_a_terminal(&scratch, &["--version"]);
    assert!(code == Some(0) && out.lines().count() == 1 && out.starts_with("pill "), "{out}");
    // With no terminal nothing waits, and no link or token is made that a
    // log would keep.
    let (code, out, err) = without_a_terminal(&scratch, &[]);
    assert!(code == Some(2) && out.is_empty() && err.contains("No terminal here. Try pill status") && err.contains("usage: pill"), "{out}{err}");
    for args in [["pair", "--plain"], ["setup", "--from-installer"], ["join", "--from-installer"]] {
        let (code, out, err) = without_a_terminal(&scratch, &args);
        assert!(code == Some(1) && out.is_empty() && err.contains("needs a terminal"), "{args:?}: {out}{err}");
    }
    let (code, _, err) = without_a_terminal(&scratch, &["pair", "--via", "carrier-pigeon"]);
    assert!(code == Some(2) && err.contains("carrier-pigeon is no way to pair"), "{err}");
    let (code, out, _) = without_a_terminal(&scratch, &["status"]);
    assert!(code == Some(1) && out.contains("Not set up"), "{out}");
    // What was there before is as it was.
    let out = Command::new(PILL).args(["plugin", "check", "/no/such/package"]).stdin(Stdio::null()).output().unwrap();
    assert_eq!(out.status.code(), Some(2));
}

/// A `pill-node` that is let in at once, or, with `~/slow` there, never told.
const NODE: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "pill-node 0" ;;
  join)
    read -r _
    echo "$$" >"$HOME/joining"
    [ -f "$HOME/slow" ] || echo "hub: connected"
    exec sleep 1000 ;;
  *) echo "hub: connected"; exec sleep 1000 ;;
esac
"#;

#[test]
fn leaving_in_the_middle_of_a_join_puts_the_node_that_ran_back() {
    use std::os::unix::fs::PermissionsExt;
    // SAFETY: takes nothing and cannot fail.
    if unsafe { libc::geteuid() } == 0 {
        // Root's services are the whole machine's.
        return;
    }
    let scratch = Scratch::new("leave");
    let bin = scratch.0.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::copy(PILL, bin.join("pill")).unwrap();
    std::fs::write(bin.join("pill-node"), NODE).unwrap();
    std::fs::set_permissions(bin.join("pill-node"), std::fs::Permissions::from_mode(0o755)).unwrap();
    let services = super::setup::Services(&scratch);
    let pid = |file: &str| std::fs::read_to_string(scratch.home().join(file)).ok().and_then(|pid| pid.trim().parse::<i32>().ok());
    // SAFETY: asks whether there is such a process, and nothing more.
    let runs = |pid: Option<i32>| pid.is_some_and(|pid| unsafe { libc::kill(pid, 0) } == 0);
    let node = ".systemd/pill-node.service.pid";
    let join = |keys: &str| {
        let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["join"]), &DARK, (80, 24));
        terminal.shows("Paste the join command");
        terminal.types("\x1b[200~pill-node join pj_0123456789abcdef --hub ws://atlas.tail1a2b3.ts.net:7421\x1b[201~");
        terminal.shows("pj_•");
        terminal.types(keys);
        terminal
    };
    let mut terminal = join("\r");
    terminal.shows("Open dashboard  Enter");
    terminal.shows("✓  Service       systemd");
    assert!(scratch.home().join(".systemd/lingers").exists(), "it was not asked to go on after a logout");
    terminal.types("q");
    assert!(terminal.ends().success());
    let first = pid(node);
    assert!(runs(first), "the service runs it");

    std::fs::write(scratch.home().join("slow"), "").unwrap();
    std::fs::remove_file(scratch.home().join("joining")).unwrap();
    let mut terminal = join("\r");
    for _ in 0..200 {
        if pid("joining").is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let joining = pid("joining");
    assert!(runs(joining) && !runs(first), "one node at a time holds the folder");
    terminal.types("\x03");
    assert!(terminal.ends().success());
    assert!(!runs(joining), "nothing of the join is left");
    assert!(runs(pid(node)) && pid(node) != first, "the node that ran runs again");
    drop(services);
}

#[test]
fn a_joined_node_that_may_not_outlive_the_login_says_what_would_have_it_so() {
    use std::os::unix::fs::PermissionsExt;
    // SAFETY: takes nothing and cannot fail.
    if unsafe { libc::geteuid() } == 0 {
        // Root's services are the whole machine's, and end with no login.
        return;
    }
    let scratch = Scratch::new("linger");
    let bin = scratch.0.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::copy(PILL, bin.join("pill")).unwrap();
    std::fs::write(bin.join("pill-node"), NODE).unwrap();
    std::fs::set_permissions(bin.join("pill-node"), std::fs::Permissions::from_mode(0o755)).unwrap();
    let services = super::setup::Services(&scratch);
    let state = scratch.home().join(".systemd");
    std::fs::create_dir_all(&state).unwrap();
    // As logind answers a user whom polkit does not let.
    std::fs::write(state.join("linger-refused"), "").unwrap();
    let me = Command::new("id").arg("-un").output().unwrap();
    let command = format!("sudo loginctl enable-linger {}", String::from_utf8(me.stdout).unwrap().trim());
    let paste = "pill-node join pj_0123456789abcdef --hub ws://atlas.tail1a2b3.ts.net:7421";
    let asked = || std::fs::read_to_string(state.join("loginctl.log")).unwrap_or_default().matches("enable-linger").count();

    let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["join"]), &DARK, (80, 24));
    terminal.shows("Paste the join command");
    terminal.types(&format!("\x1b[200~{paste}\x1b[201~"));
    terminal.shows("pj_•");
    terminal.types("\r");
    terminal.shows("Open dashboard");
    let text = terminal.shows("!  Service       Stops when you log out. To keep it running:");
    assert!(text.contains(&command) && text.contains("Connected") && text.contains("Copy command"), "{text}");
    assert_eq!(asked(), 1, "logind was asked once");
    // An administrator has it so meanwhile.
    std::fs::write(state.join("lingers"), "").unwrap();
    terminal.shows("✓  Service       systemd");
    terminal.types("q");
    assert!(terminal.ends().success());

    // In printed lines the same is said.
    std::fs::remove_file(state.join("lingers")).unwrap();
    let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["join", "--plain"]), &DARK, (200, 24));
    terminal.shows("Join command:");
    terminal.types(&format!("{paste}\r"));
    terminal.shows("[y/N]");
    terminal.types("y\r");
    terminal.shows(&format!("To keep it running after you log out: {command}"));
    assert!(terminal.ends().success());
    assert_eq!(asked(), 2);
    drop(services);
}
