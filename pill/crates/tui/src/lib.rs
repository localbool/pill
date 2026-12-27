//! `pill` at a terminal: set this machine up as a hub or a node, pair a
//! device, and see how it all stands.
//!
//! ```text
//! pill                    Home, or Welcome where there is nothing yet
//! pill setup              Welcome; Advanced settings with an option, or a hub here
//! pill pair [--via ...]   a link and its code, and the device let in
//! pill join               this machine as a node of a hub elsewhere
//! pill status [--json]    the same in a few printed lines
//! pill service [...]      the hub's service, or the node's
//! ```
//!
//! Drawn in Pill's own tones (`theme`), as cards and capsules made of half
//! cells (`ui`). The hub is spoken to over its local socket (`hub`); systemd
//! and launchd are written as `scripts/install.sh` writes them (`host`).
//! What the screens do is in `app` and `screens`, which touch nothing: the
//! work is a `Job`, done in `run`.
//!
//! Unix alone. On Windows the crate is empty and `pill` is as it was.
#![cfg(unix)]

mod app;
mod aside;
mod host;
mod hub;
mod join;
mod keys;
mod plain;
mod qr;
mod run;
mod screens;
mod setup;
mod tailscale;
mod term;
mod text;
mod theme;
mod ui;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod given {
    use super::*;

    #[test]
    fn a_data_folder_that_would_write_lines_of_its_own_is_refused() {
        let args = |data: &str| ["status".to_owned(), "--data".into(), data.into()];
        for bad in ["/srv/pill\nExecStart=/bin/sh", "/srv/pill\r", "/srv/\u{1b}[2J"] {
            assert!(read(&args(bad), "1").unwrap_err().contains("one line"), "{bad:?}");
        }
        assert_eq!(read(&args("/srv/my pill"), "1").unwrap().data, Some("/srv/my pill".into()));
    }

    #[test]
    fn hub_only_is_for_a_hub_being_enabled() {
        let given = |args: &str| read(&args.split(' ').map(Into::into).collect::<Vec<_>>(), "1");
        assert!(given("service enable --hub-only").unwrap().hub_only && given("service --hub-only enable").unwrap().hub_only);
        for args in ["service --hub-only", "service restart --hub-only", "service enable --node --hub-only", "status --hub-only"] {
            assert!(given(args).is_err(), "{args}");
        }
    }
}

use std::path::PathBuf;
use std::process::ExitCode;

/// What `pill` was asked to open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Asked {
    Home,
    Setup,
    Pair,
    Join,
    Status,
    Service,
}

/// How `pill` was started.
#[derive(Clone, Debug)]
pub(crate) struct Given {
    pub asked: Asked,
    pub version: &'static str,
    pub data: Option<PathBuf>,
    pub via: Option<hub::Way>,
    pub hub_only: bool,
    pub plain: bool,
    pub json: bool,
    /// `pill service <word>`, and whose: the hub's unless it says the node's.
    pub service: Option<String>,
    pub node: bool,
    /// `SSH_CONNECTION`: where the person came in.
    pub ssh: Option<String>,
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_millis() as i64)
}

/// Prints a line. Where no one is there to read it (a terminal closed) it
/// is lost, and what comes after is still done: `println!` would end here.
pub(crate) fn say(line: &str) {
    use std::io::Write;
    let _ = writeln!(std::io::stdout(), "{line}");
}

const SETUP: &str = "Sets this machine up as a hub, or changes how it is set up.

usage: pill setup [--hub-only] [--data <folder>]

  --hub-only        no node on this machine: agents run on your others
  --data <folder>   the hub's data
  --from-installer  started by install.sh";
const PAIR: &str = "Pairs a device: a link and its code, then the device let in here.

usage: pill pair [--via pill-link|tailscale|custom|local] [--plain] [--data <folder>]

  --via <way>       how the link goes, when not the way in use
  --plain           printed lines and questions, with no screen
  --data <folder>   the hub's data";
const JOIN: &str = "Joins a hub you already run, as a machine its agents run on.

usage: pill join [--plain]

  --plain           printed lines and questions, with no screen
  --from-installer  started by install.sh

Paste the command from Settings, Places, Add machine. With no terminal, use
install.sh --node.";
const STATUS: &str = "Says how the hub or the node here stands.

usage: pill status [--json] [--data <folder>]";
const SERVICE: &str = "The hub's service on this machine, or the node's.

usage: pill service [status|enable|disable|start|stop|restart|logs] [--hub|--node] [--hub-only]

  enable            run it in the background, and start it now: as it ran
                    before it was disabled, if it was
  disable           stop it and remove the service; its data stays
  --node            the node's service, not the hub's
  --hub-only        with enable: no node on this machine

With no word, at a terminal, its screen.";

/// Whether these arguments are this crate's to answer. No arguments at all
/// are only at a terminal: elsewhere `pill` answers as it always has.
pub fn takes(args: &[String]) -> bool {
    match args.first().map(String::as_str) {
        None => term::is_terminal(0) && term::is_terminal(1),
        Some("setup" | "pair" | "join" | "status" | "service") => true,
        Some(word) => aside::takes(word),
    }
}

/// Runs what [`takes`] said yes to. `version` is the build's.
pub fn run(args: &[String], version: &'static str) -> ExitCode {
    if args.first().is_some_and(|word| aside::takes(word)) {
        return aside::run(args);
    }
    // Answered before anything is looked at, with or without a terminal:
    // install.sh asks this to know a release has these screens.
    let help = match args.first().map(String::as_str) {
        Some("setup") => SETUP,
        Some("pair") => PAIR,
        Some("join") => JOIN,
        Some("status") => STATUS,
        _ => SERVICE,
    };
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        say(help);
        return ExitCode::SUCCESS;
    }
    let given = match read(args, version) {
        Ok(given) => given,
        Err(why) => {
            eprintln!("pill: {why}\n\n{help}");
            return ExitCode::from(2);
        }
    };
    match answer(given) {
        Ok(code) => code,
        Err(why) => {
            eprintln!("pill: {why}");
            ExitCode::FAILURE
        }
    }
}

fn read(args: &[String], version: &'static str) -> Result<Given, String> {
    let asked = match args.first().map(String::as_str) {
        None => Asked::Home,
        Some("setup") => Asked::Setup,
        Some("pair") => Asked::Pair,
        Some("join") => Asked::Join,
        Some("status") => Asked::Status,
        _ => Asked::Service,
    };
    let env = |name: &str| std::env::var(name).ok().filter(|value| !value.trim().is_empty());
    let mut given = Given {
        asked,
        version,
        data: env("PILL_HUB_DATA").map(PathBuf::from),
        via: None,
        hub_only: false,
        plain: env("TERM").as_deref() == Some("dumb"),
        json: false,
        service: None,
        node: false,
        ssh: env("SSH_CONNECTION"),
    };
    let mut rest = args.iter().skip(1);
    while let Some(word) = rest.next() {
        let (name, with) = word.split_once('=').map_or((word.as_str(), None), |(name, value)| (name, Some(value.to_owned())));
        let mut value = || with.clone().or_else(|| rest.next().cloned()).filter(|v| !v.is_empty()).ok_or_else(|| format!("{name} needs a value"));
        match (asked, name) {
            (Asked::Setup | Asked::Join, "--from-installer") => {}
            (Asked::Setup | Asked::Service, "--hub-only") => given.hub_only = true,
            (Asked::Setup | Asked::Pair | Asked::Status | Asked::Service, "--data") => given.data = Some(PathBuf::from(value()?)),
            (Asked::Pair, "--via") => {
                let way = value()?;
                given.via = Some(hub::Way::of(&way).ok_or_else(|| format!("{way} is no way to pair"))?);
            }
            (Asked::Pair | Asked::Join, "--plain") => given.plain = true,
            (Asked::Status, "--json") => given.json = true,
            (Asked::Service, "--node") => given.node = true,
            (Asked::Service, "--hub") => given.node = false,
            (Asked::Service, "status" | "enable" | "disable" | "start" | "stop" | "restart" | "logs") if given.service.is_none() => given.service = Some(name.to_owned()),
            _ => return Err(format!("{word} is not an option")),
        }
    }
    if asked == Asked::Service && given.hub_only && (given.node || given.service.as_deref() != Some("enable")) {
        return Err("--hub-only goes with pill service enable".into());
    }
    if given.data.as_ref().is_some_and(|data| data.is_relative()) {
        let here = std::env::current_dir().map_err(|err| err.to_string())?;
        given.data = given.data.map(|data| here.join(data));
    }
    // It goes in a service's file, a line of which it must not end.
    if given.data.as_ref().is_some_and(|data| data.to_str().is_none_or(|data| data.chars().any(char::is_control))) {
        return Err("the data folder is one line of text, with no control characters".into());
    }
    Ok(given)
}

fn answer(given: Given) -> Result<ExitCode, String> {
    let at_terminal = term::is_terminal(0) && term::is_terminal(1);
    let host = host::Host::here()?;
    let done = |done: Result<(), String>| done.map(|()| ExitCode::SUCCESS);
    match (given.asked, given.service.as_deref()) {
        (Asked::Status, _) | (Asked::Service, Some("status")) => return Ok(plain::status(&host, &given)),
        (Asked::Service, None) if !at_terminal || given.plain => return Ok(plain::status(&host, &given)),
        (Asked::Service, Some(word)) => return done(plain::service(&host, &given, word)),
        _ => {}
    }
    if !at_terminal {
        // Nothing is made that would be left in a log: no link, no token.
        return Err(match given.asked {
            Asked::Pair => "pairing needs a terminal: a link lets in whoever reads it",
            Asked::Join => "joining needs a terminal; without one, use install.sh --node",
            _ => "setting up needs a terminal; without one, use install.sh --hub",
        }
        .into());
    }
    match given.asked {
        Asked::Pair if given.plain => return done(plain::pair(&host, &given)),
        Asked::Join if given.plain => return done(plain::join(&host, &given)),
        // A screen that can't be drawn on still says how things stand.
        Asked::Home if given.plain => return Ok(plain::status(&host, &given)),
        _ => {}
    }
    for line in run::run(host, given)? {
        say(&line);
    }
    Ok(ExitCode::SUCCESS)
}
