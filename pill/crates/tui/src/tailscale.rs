//! Tailscale on this machine, asked directly: the hub says the same of
//! "not installed" and "signed out", and the two want different next steps.

use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Tailscale {
    NotInstalled,
    SignedOut,
    /// Signed in, and turned off.
    Off,
    /// On the tailnet, and the hub is not shared there yet.
    NotSharing,
    /// `tailscale serve` runs for root alone here.
    NeedsRoot,
    /// The tailnet has HTTPS off: where its owner turns it on.
    NoHttps(String),
    /// Shared at this address.
    Serving(String),
    /// It would not share, in its own words.
    Failed(String),
}

/// Where the hub looks for it too (`Places::tailscale`).
const PROGRAMS: [&str; 4] = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"];
const QUICK: Duration = Duration::from_secs(3);

/// What sharing the hub takes, as it is shown and run.
pub fn serve_command(port: u16) -> String {
    format!("tailscale serve --bg http://127.0.0.1:{port}")
}

fn program() -> Option<(&'static str, Value)> {
    PROGRAMS.into_iter().find_map(|program| {
        let out = run(program, &["status", "--json"], QUICK, |_| false)?.out;
        // Signed out, it says so in the JSON and exits as it likes.
        Some((program, serde_json::from_str(&out).unwrap_or(Value::Null)))
    })
}

pub fn look(port: u16) -> Tailscale {
    let Some((program, status)) = program() else { return Tailscale::NotInstalled };
    match state(&status) {
        Some(other) => other,
        None => match run(program, &["serve", "status", "--json"], QUICK, |_| false).and_then(|ran| served(&ran.out, port)) {
            Some(url) => Tailscale::Serving(url),
            None => Tailscale::NotSharing,
        },
    }
}

/// Shares the hub on the tailnet, which only a person asks for.
pub fn serve(port: u16) -> Tailscale {
    let Some((program, status)) = program() else { return Tailscale::NotInstalled };
    if let Some(other) = state(&status) {
        return other;
    }
    let to = format!("http://127.0.0.1:{port}");
    // With HTTPS off it prints where to turn it on and waits there for ever.
    let ran = run(program, &["serve", "--bg", &to], Duration::from_secs(20), |said| turn_on(said).is_some());
    let said = ran.map(|ran| ran.all).unwrap_or_default();
    match look(port) {
        Tailscale::NotSharing => refused(&said),
        now => now,
    }
}

/// This machine's own address on the tailnet, which `ip -4` gives: never
/// anything but one of Tailscale's own.
pub fn address() -> Option<std::net::Ipv4Addr> {
    let (program, _) = program()?;
    let ran = run(program, &["ip", "-4"], QUICK, |_| false)?;
    ran.out.lines().next().filter(|_| ran.ok)?.trim().parse().ok().filter(is_tailnet)
}

/// Whether `ip` is in `100.64/10`, where Tailscale's addresses are.
pub fn is_tailnet(ip: &std::net::Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 100 && (64..128).contains(&b)
}

/// What stands in the way of sharing; none when it is on the tailnet.
fn state(status: &Value) -> Option<Tailscale> {
    match status["BackendState"].as_str() {
        Some("Running") if status["Self"]["DNSName"].as_str().is_some_and(|name| !name.trim_matches('.').is_empty()) => None,
        Some("Stopped") => Some(Tailscale::Off),
        _ => Some(Tailscale::SignedOut),
    }
}

/// The https address `serve status --json` says goes to `port` here from
/// its root, as the hub reads it (`places::served_url`).
fn served(out: &str, port: u16) -> Option<String> {
    let serve: Value = serde_json::from_str(out).ok()?;
    let sessions = serve["Foreground"].as_object().into_iter().flat_map(|all| all.values());
    let mut found = Vec::new();
    for config in std::iter::once(&serve).chain(sessions) {
        for (at, site) in config["Web"].as_object().into_iter().flatten() {
            let Some((host, on)) = at.rsplit_once(':') else { continue };
            let Some(proxy) = site["Handlers"]["/"]["Proxy"].as_str() else { continue };
            let to = proxy.trim().trim_start_matches("http://").trim_end_matches('/');
            let ours = [format!("127.0.0.1:{port}"), format!("localhost:{port}")].iter().any(|own| own == to);
            if ours && !host.is_empty() && config["TCP"][on]["HTTPS"] == true {
                found.push((on != "443", if on == "443" { format!("https://{host}") } else { format!("https://{host}:{on}") }));
            }
        }
    }
    found.sort();
    found.into_iter().next().map(|(_, url)| crate::text::clean(&url))
}

/// The page that turns HTTPS on, out of what `serve` printed.
fn turn_on(said: &str) -> Option<String> {
    let at = said.find("https://login.tailscale.com/")?;
    let url: String = said[at..].chars().take_while(|c| c.is_ascii_graphic() && !matches!(c, '"' | '\'' | '<' | '>')).collect();
    // Whole only once something follows it.
    (said.len() > at + url.len()).then_some(url)
}

fn refused(said: &str) -> Tailscale {
    if let Some(url) = turn_on(said) {
        return Tailscale::NoHttps(url);
    }
    let lower = said.to_ascii_lowercase();
    if lower.contains("access denied") || lower.contains("sudo") || lower.contains("operator") || lower.contains("permission denied") {
        return Tailscale::NeedsRoot;
    }
    let why = said.lines().map(crate::text::clean).find(|line| !line.is_empty());
    Tailscale::Failed(why.unwrap_or_else(|| "Tailscale didn't answer".into()))
}

/// What a program run did and said.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Ran {
    pub ok: bool,
    /// Its standard output alone.
    pub out: String,
    /// Its errors as well, as they came.
    pub all: String,
}

/// Runs a program with nothing on its input, at most `within` a time or
/// until it has said `enough`. None when it is not there.
pub fn run(program: &str, args: &[&str], within: Duration, enough: impl Fn(&str) -> bool) -> Option<Ran> {
    run_command(Command::new(program).args(args), within, enough)
}

pub fn run_command(command: &mut Command, within: Duration, enough: impl Fn(&str) -> bool) -> Option<Ran> {
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
    let (say, heard) = mpsc::channel::<(bool, Vec<u8>)>();
    let pipes: [Option<Box<dyn Read + Send>>; 2] = [child.stdout.take().map(|p| Box::new(p) as _), child.stderr.take().map(|p| Box::new(p) as _)];
    for (at, pipe) in pipes.into_iter().enumerate() {
        let Some(mut pipe) = pipe else { continue };
        let say = say.clone();
        std::thread::spawn(move || {
            let mut piece = [0u8; 4096];
            while let Ok(n) = pipe.read(&mut piece) {
                if n == 0 || say.send((at == 0, piece[..n].to_vec())).is_err() {
                    return;
                }
            }
        });
    }
    drop(say);
    let until = Instant::now() + within;
    let (mut out, mut all) = (Vec::new(), Vec::new());
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    loop {
        let left = until.saturating_duration_since(Instant::now());
        match heard.recv_timeout(left) {
            Ok((output, piece)) => {
                if output {
                    out.extend_from_slice(&piece);
                }
                all.extend(piece);
                if enough(&text(&all)) {
                    break;
                }
            }
            // Both pipes closed: it is done, or as good as.
            Err(mpsc::RecvTimeoutError::Disconnected) => return Some(Ran { ok: ended(&mut child, until), out: text(&out), all: text(&all) }),
            Err(mpsc::RecvTimeoutError::Timeout) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Some(Ran { ok: false, out: text(&out), all: text(&all) })
}

fn ended(child: &mut Child, until: Instant) -> bool {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn signed_out_off_and_ready_are_three_things() {
        assert_eq!(state(&json!({ "BackendState": "NeedsLogin" })), Some(Tailscale::SignedOut));
        assert_eq!(state(&json!({ "BackendState": "Stopped" })), Some(Tailscale::Off));
        assert_eq!(state(&Value::Null), Some(Tailscale::SignedOut));
        assert_eq!(state(&json!({ "BackendState": "Running", "Self": { "DNSName": "atlas.tail1a2b3.ts.net." } })), None);
    }

    #[test]
    fn what_is_served_is_read_only_when_it_is_this_hub_over_https() {
        let serve = |tls: bool, proxy: &str| json!({ "TCP": { "443": { "HTTPS": tls } }, "Web": { "atlas.tail1a2b3.ts.net:443": { "Handlers": { "/": { "Proxy": proxy } } } } }).to_string();
        assert_eq!(served(&serve(true, "http://127.0.0.1:7420"), 7420).as_deref(), Some("https://atlas.tail1a2b3.ts.net"));
        assert_eq!(served(&serve(true, "http://localhost:7420/"), 7420).as_deref(), Some("https://atlas.tail1a2b3.ts.net"));
        assert_eq!(served(&serve(false, "http://127.0.0.1:7420"), 7420), None);
        assert_eq!(served(&serve(true, "http://127.0.0.1:74200"), 7420), None);
        assert_eq!((served("{}", 7420), served("", 7420)), (None, None));
    }

    #[test]
    fn why_it_would_not_share_is_told_apart() {
        let off = "\nServe is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nExample\n";
        assert_eq!(refused(off), Tailscale::NoHttps("https://login.tailscale.com/f/serve?node=nExample".into()));
        assert_eq!(turn_on("visit https://login.tailscale.com/f/serve?no"), None, "still being printed");
        assert_eq!(refused("sending serve config: Access denied: serve config denied\n\nUse 'sudo tailscale serve'"), Tailscale::NeedsRoot);
        assert_eq!(refused("\u{1b}[31mport taken\n"), Tailscale::Failed("port taken".into()));
    }

    #[test]
    fn only_a_tailnets_own_address_is_one() {
        for (ip, is) in [("100.64.0.1", true), ("100.127.255.254", true), ("100.128.0.1", false), ("0.0.0.0", false), ("192.168.1.4", false), ("127.0.0.1", false)] {
            assert_eq!(is_tailnet(&ip.parse().unwrap()), is, "{ip}");
        }
    }

    #[test]
    fn a_program_that_waits_for_ever_is_ended_once_it_has_said_enough() {
        let began = Instant::now();
        let ran = run("sh", &["-c", "echo visit https://login.tailscale.com/f/x; sleep 30"], Duration::from_secs(20), |said| turn_on(said).is_some()).unwrap();
        assert!(!ran.ok && ran.all.contains("login.tailscale.com") && began.elapsed() < Duration::from_secs(10));
        assert_eq!(run("sh", &["-c", "echo a; echo b >&2; exit 3"], QUICK, |_| false).map(|ran| (ran.ok, ran.out, ran.all.len())), Some((false, "a\n".into(), 4)));
        assert!(run("/no/such/program", &[], QUICK, |_| false).is_none());
    }
}
