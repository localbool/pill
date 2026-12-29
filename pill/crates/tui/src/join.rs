//! Joining a hub elsewhere as a node: what was pasted, read as text and
//! never run, and the machine let in with it.

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use crate::aside;
use crate::host::{Act, Host, NodeService, What};
use crate::text::clean;

/// What a paste holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pasted {
    /// A hub's address, a token, or both.
    Join { hub: Option<String>, token: Option<String> },
    /// A link that signs a device in.
    Device,
    /// An address only the hub's own machine can dial.
    Loopback,
    Nothing,
}

/// Reads the app's join line, with or without the install line before it, a
/// bare token, or an address. Only the two values are taken out of it, each
/// held to the few characters it can have: nothing else in it is kept, and
/// none of it ever meets a shell.
pub fn read(text: &str) -> Pasted {
    let token = ["pj_", "pm_"].iter().find_map(|start| token_after(text, start));
    let hub = text.split(|c: char| c.is_whitespace() || matches!(c, '\'' | '"' | '|' | ';' | '`' | '=')).find_map(address);
    if hub.as_deref().is_some_and(|hub| loopback(host_of(hub))) {
        return Pasted::Loopback;
    }
    match (hub, token) {
        (None, None) if token_after(text, "pd_").is_some() => Pasted::Device,
        (None, None) => Pasted::Nothing,
        (hub, token) => Pasted::Join { hub, token },
    }
}

/// `start` and the letters after it, where it starts a word.
fn token_after(text: &str, start: &str) -> Option<String> {
    text.match_indices(start).find_map(|(at, _)| {
        let word = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-');
        if text[..at].chars().next_back().is_some_and(word) {
            return None;
        }
        let token: String = text[at..].chars().take_while(|c| word(*c)).collect();
        (start.len() + 8..=256).contains(&token.len()).then_some(token)
    })
}

/// A `ws://` or `wss://` address and nothing after it, or none: it is said
/// to `pill-node` and written into a service file.
pub fn address(text: &str) -> Option<String> {
    let text = text.trim().trim_end_matches('/');
    let rest = text.strip_prefix("wss://").or_else(|| text.strip_prefix("ws://"))?;
    let (at, path) = rest.split_once('/').map_or((rest, ""), |(at, path)| (at, path));
    let (host, port) = match at.strip_prefix('[') {
        Some(six) => {
            let (host, port) = six.split_once(']')?;
            host.parse::<std::net::Ipv6Addr>().ok()?;
            (host, port)
        }
        None => {
            let (host, port) = at.split_at(at.find(':').unwrap_or(at.len()));
            let named = !host.is_empty() && !host.starts_with(['-', '.']) && host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'));
            (named.then_some(host)?, port)
        }
    };
    let port_ok = port.is_empty() || port.strip_prefix(':').and_then(|p| p.parse::<u16>().ok()).is_some_and(|p| p > 0);
    // A number for a name is an address in another form (`2130706433` and
    // `0x7f000001` are this machine): only one written plainly is taken.
    let number = host.rsplit('.').next().is_some_and(|last| last.bytes().all(|b| b.is_ascii_digit()) || last.get(..2).is_some_and(|start| start.eq_ignore_ascii_case("0x")));
    if !at.starts_with('[') && number && host.parse::<std::net::Ipv4Addr>().is_err() && !loopback(host) {
        return None;
    }
    let path_ok = !path.split('/').any(|part| part == "..") && path.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~' | b'/'));
    (!host.is_empty() && port_ok && path_ok && text.len() <= 512).then(|| text.to_owned())
}

/// The host of an address.
pub fn host_of(address: &str) -> &str {
    let rest = address.split_once("://").map_or(address, |(_, rest)| rest);
    let at = rest.split('/').next().unwrap_or(rest);
    match at.strip_prefix('[') {
        Some(six) => six.split(']').next().unwrap_or(six),
        None => at.split(':').next().unwrap_or(at),
    }
}

/// Whether `host` is this machine and no other: a loopback address, or
/// every address there is.
pub fn loopback(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']).trim_end_matches('.');
    host.eq_ignore_ascii_case("localhost")
        || host.to_ascii_lowercase().ends_with(".localhost")
        || match host.parse::<std::net::IpAddr>() {
            Ok(std::net::IpAddr::V4(ip)) => ip.is_loopback() || ip.is_unspecified(),
            Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unspecified() || ip.to_ipv4_mapped().is_some_and(|ip| ip.is_loopback() || ip.is_unspecified()),
            // `127.1` and `0`, which dial it as well.
            Err(_) => !host.is_empty() && (host == "0" || host.starts_with("127.")) && host.bytes().all(|b| b.is_ascii_digit() || b == b'.'),
        }
}

#[derive(Clone, PartialEq, Eq)]
pub struct Join {
    pub hub: String,
    /// Given to `pill-node` on its input, and to nothing else.
    pub token: String,
    pub data: PathBuf,
    pub user: Option<String>,
    pub background: bool,
}

impl std::fmt::Debug for Join {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.debug_struct("Join").field("hub", &self.hub).field("token", &"…").field("data", &self.data).finish_non_exhaustive()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Hub,
    Service,
    Node,
    AfterLogout,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Failed {
    /// The hub was not reached.
    NoAnswer,
    /// The token was used, has expired or is not one of the hub's.
    Token,
    Other(String),
}

/// How long the hub is given to let the machine in.
const WITHIN: Duration = Duration::from_secs(60);
const CONNECTED: &str = "hub: connected";

/// Joins, then has the service keep it. Until the hub has let the machine in
/// it can be `called_off`; past that the token is spent, and it goes on to
/// the end. Either way a node that ran before is left running. The hub lets the machine in first,
/// on the token: its key is then in its own folder, so the service's file
/// never holds a token. With no service the node goes on in this window.
///
/// Joined, says whether the node goes on after a logout: false where only an
/// administrator can have it so. One that would stop is joined all the same.
pub fn join(host: &Host, join: &Join, called_off: &AtomicBool, said: &dyn Fn(Step), window: &dyn Fn(Child)) -> Result<bool, (Step, Failed)> {
    let other = |step: Step| move |why: String| (step, Failed::Other(why));
    let program = host.node_program();
    if !program.is_file() {
        return Err((Step::Hub, Failed::Other("pill-node isn't installed here".into())));
    }
    let user = match &join.user {
        Some(name) => Some(crate::host::user_named(name).ok_or((Step::Hub, Failed::Other(format!("There's no user {name} here"))))?),
        None => None,
    };
    // All that could stand in the service's way is known before the token is
    // spent, and before a node that runs is stopped for it.
    let service = NodeService { hub: join.hub.clone(), data: join.data.clone(), user: join.user.clone() };
    host.node_can_be(&service).map_err(other(Step::Service))?;
    host.make_data(&join.data, user.as_ref()).map_err(other(Step::Hub))?;
    // One node at a time holds the folder: also one that is between two
    // starts now, and would take it in the middle of this.
    let node = host.service(What::Node, 0);
    let had = node.on;
    if node.written.is_some() {
        host.act(What::Node, Act::Stop).map_err(other(Step::Hub))?;
    }
    let mut command = aside::command(user.as_ref(), &program);
    command.args(["join", "--join-stdin", "--hub", &join.hub]).env("PILL_NODE_DATA", &join.data).env("RUST_LOG", "info").env("NO_COLOR", "1");
    // As it was before, where it ran: whatever went wrong, it runs again.
    let back = |step: Step, failed: Failed| {
        let down = had.then(|| host.act(What::Node, Act::Start)).and_then(Result::err);
        Err((step, match (failed, down) {
            (Failed::Other(why), Some(also)) => Failed::Other(format!("{why}. The node is stopped: {also}")),
            (failed, _) => failed,
        }))
    };
    let child = match let_in(command, &join.token, WITHIN, called_off) {
        Ok(child) => child,
        Err(failed) => return back(Step::Hub, failed),
    };
    said(Step::Hub);
    if !join.background {
        window(child);
        said(Step::Node);
        return Ok(true);
    }
    end(child);
    if let Err(why) = host.write_node(&service).and_then(|()| host.act(What::Node, Act::Restart)) {
        return back(Step::Service, Failed::Other(why));
    }
    said(Step::Service);
    // Up, and still up once it has had time to fall over.
    let until = Instant::now() + Duration::from_secs(20);
    let now = crate::now_ms;
    let mut up = 0;
    while up < 3 {
        std::thread::sleep(Duration::from_secs(1));
        up = if host.service(What::Node, now()).running { up + 1 } else { 0 };
        if Instant::now() > until {
            return Err((Step::Node, Failed::Other("It didn't stay up".into())));
        }
    }
    said(Step::Node);
    if host.lingering() {
        if !host.linger() {
            return Ok(false);
        }
        said(Step::AfterLogout);
    }
    Ok(true)
}

/// Runs `command` with `token` on its input until it says the hub let it
/// in. What it writes is read for as long as it runs.
fn let_in(mut command: Command, token: &str, within: Duration, called_off: &AtomicBool) -> Result<Child, Failed> {
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|err| Failed::Other(err.to_string()))?;
    let wrote = child.stdin.take().map(|mut input| input.write_all(format!("{token}\n").as_bytes()));
    let (say, heard) = mpsc::channel::<String>();
    let pipes: [Option<Box<dyn std::io::Read + Send>>; 2] = [child.stdout.take().map(|p| Box::new(p) as _), child.stderr.take().map(|p| Box::new(p) as _)];
    for pipe in pipes.into_iter().flatten() {
        let say = say.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(pipe).split(b'\n').map_while(Result::ok) {
                // No one may be listening any more: read all the same, or
                // the node would block on a full pipe.
                let _ = say.send(String::from_utf8_lossy(&line).into_owned());
            }
        });
    }
    drop(say);
    let until = Instant::now() + within;
    let mut last = String::new();
    let mut failed = Failed::NoAnswer;
    if !matches!(wrote, Some(Ok(()))) {
        failed = Failed::Other("pill-node didn't take the token".into());
    }
    loop {
        if called_off.load(Ordering::Acquire) {
            failed = Failed::Other("Stopped".into());
            break;
        }
        match heard.recv_timeout(until.saturating_duration_since(Instant::now()).min(Duration::from_millis(100))) {
            Ok(line) if line.contains(CONNECTED) => return Ok(child),
            Ok(line) => {
                if refused(&line) {
                    failed = Failed::Token;
                    break;
                }
                // The hub's own words may be in it, and never the token.
                last = clean(&line.replace(token, "…"));
            }
            Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() < until => {}
            Err(mpsc::RecvTimeoutError::Timeout) => break,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                if !last.is_empty() {
                    failed = Failed::Other(last.rsplit("Error: ").next().unwrap_or(&last).to_owned());
                }
                break;
            }
        }
    }
    end(child);
    Err(failed)
}

/// Whether a line says the hub would not have the token.
fn refused(line: &str) -> bool {
    ["join token was refused", "token was used already", "this token has expired", "this token was revoked", "not one the hub made", "has been used as many times"].iter().any(|why| line.contains(why))
}

/// Stops a program as a service manager does, and ends it if it will not.
pub fn end(mut child: Child) {
    // SAFETY: a signal to a child of ours not yet waited for.
    unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM) };
    for _ in 0..300 {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;

    const INSTALL: &str = "curl --proto '=https' --tlsv1.2 -fsSL https://pill.dev/install.sh | bash";
    const JOIN: &str = "printf '%s' 'pj_4f9c1e7ab25d8036f1c47e92ab0d5836ce71' | pill-node join --join-stdin --hub ws://atlas.tail1a2b3.ts.net:7421";

    fn both(hub: &str, token: &str) -> Pasted {
        Pasted::Join { hub: Some(hub.into()), token: Some(token.into()) }
    }

    #[test]
    fn the_apps_line_fills_the_hub_and_the_token() {
        let wanted = both("ws://atlas.tail1a2b3.ts.net:7421", "pj_4f9c1e7ab25d8036f1c47e92ab0d5836ce71");
        assert_eq!(read(JOIN), wanted);
        assert_eq!(read(&format!("{INSTALL}\n{JOIN}\n")), wanted);
        assert_eq!(read(&format!("  {INSTALL} && {JOIN}  ")), wanted);
        assert_eq!(read("pill-node join pm_0123456789abcdef --hub=wss://hub.example.com/nodes"), both("wss://hub.example.com/nodes", "pm_0123456789abcdef"));
        assert_eq!(read("pj_0123456789abcdef"), Pasted::Join { hub: None, token: Some("pj_0123456789abcdef".into()) });
        assert_eq!(read("ws://[fd7a::1]:7421"), Pasted::Join { hub: Some("ws://[fd7a::1]:7421".into()), token: None });
    }

    #[test]
    fn a_devices_link_and_the_hubs_own_address_are_told_apart() {
        assert_eq!(read("https://pill.link/pair/abc#k=x&t=pd_4f9c1e7ab25d8036f1c47e92ab0d5836ce71"), Pasted::Device);
        for hub in ["ws://127.0.0.1:41233", "ws://localhost:7421", "ws://[::1]:7421", "ws://0.0.0.0:7421", "ws://127.1:7421", "ws://[::ffff:127.0.0.1]:7421", "wss://x.localhost"] {
            assert_eq!(read(&format!("printf '%s' 'pj_0123456789abcdef' | pill-node join --join-stdin --hub {hub}")), Pasted::Loopback, "{hub}");
        }
        for host in ["100.101.102.103", "atlas.ts.net", "127-0-0-1.example.com", "10.0.0.1", "fd7a::1"] {
            assert!(!loopback(host), "{host}");
        }
        for nothing in ["", "hello", "pj_", "pj_short", "xpj_0123456789abcdef", INSTALL] {
            assert_eq!(read(nothing), Pasted::Nothing, "{nothing}");
        }
    }

    /// Whatever else is in a paste, what comes out is a plain address and a
    /// plain token, or nothing.
    #[test]
    fn nothing_a_shell_would_act_on_is_ever_kept() {
        for evil in [
            "printf '%s' 'pj_0123456789abcdef; touch /tmp/pwned' | pill-node join --hub ws://h:1$(touch /tmp/pwned)",
            "pj_0123456789abcdef`id` --hub ws://h`id`:7421",
            "pj_0123456789abcdef --hub 'ws://h:1/$(id)'",
            "pj_0123456789abcdef --hub ws://h:1/&&rm",
            "pj_0123456789abcdef --hub ws://-oProxyCommand=x:1",
            "pj_0123456789abcdef --hub ws://h:99999",
            "pj_0123456789abcdef --hub ws://2130706433:7421",
            "pj_0123456789abcdef --hub ws://0x7f000001:7421",
            "pj_0123456789abcdef --hub ws://0X7F000001:7421",
            "pj_0123456789abcdef --hub ws://h:1/../x",
            "pj_0123456789abcdef --hub ws://user:pw@h:1",
            "pj_0123456789abcdef --hub ws://h\u{202e}:1",
            "pj_0123456789abcdef --hub \"ws://h:1\\\nExecStart=/bin/sh\"",
        ] {
            match read(evil) {
                Pasted::Join { hub, token } => {
                    assert_eq!(token.as_deref(), Some("pj_0123456789abcdef"), "{evil:?}");
                    if let Some(hub) = hub {
                        assert!(hub.bytes().all(|b| b.is_ascii_alphanumeric() || b":/.-_~[]".contains(&b)), "{evil:?}: {hub:?}");
                    }
                }
                other => panic!("{evil:?}: {other:?}"),
            }
        }
        assert!(!std::path::Path::new("/tmp/pwned").exists());
    }

    fn sh(script: &str) -> Command {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        command
    }

    #[test]
    fn a_token_goes_in_on_the_input_and_what_comes_of_it_is_read() {
        let quick = Duration::from_secs(20);
        let no = AtomicBool::new(false);
        let let_in = |command, token: &str, within| let_in(command, token, within, &no);
        let child = let_in(sh("read t; [ \"$t\" = pj_x ] && echo 'INFO hub: connected hub=ws://h' >&2; exec sleep 30"), "pj_x", quick).unwrap();
        end(child);
        let used = let_in(sh("read t; echo 'hub: not connected error=this token was used already: it works on one machine'; sleep 30"), "pj_x", quick);
        assert_eq!(used.err(), Some(Failed::Token));
        let gone = let_in(sh("read t; echo \"Error: no home for $t\" >&2; exit 1"), "pj_x", quick);
        assert_eq!(gone.err(), Some(Failed::Other("no home for …".into())), "the token is never said back");
        assert_eq!(let_in(sh("read t; exec sleep 30"), "pj_x", Duration::from_millis(200)).err(), Some(Failed::NoAnswer));
    }

    #[test]
    fn a_join_called_off_ends_at_once_and_leaves_nothing_running() {
        let called_off = std::sync::Arc::new(AtomicBool::new(false));
        std::thread::spawn({
            let called_off = called_off.clone();
            move || {
                std::thread::sleep(Duration::from_millis(300));
                called_off.store(true, Ordering::Release);
            }
        });
        let began = Instant::now();
        let mark = format!("pill-tui-called-off-{}", std::process::id());
        let stopped = let_in(sh(&format!("read t; : {mark}; while :; do sleep 0.1; done")), "pj_x", Duration::from_secs(30), &called_off);
        assert_eq!(stopped.err(), Some(Failed::Other("Stopped".into())));
        assert!(began.elapsed() < Duration::from_secs(10));
        let left = Command::new("pgrep").args(["-f", &mark]).output();
        assert!(left.map_or(true, |out| out.stdout.is_empty()), "it was left running");
    }

    #[test]
    fn a_token_is_not_written_where_it_could_be_read() {
        let join = Join { hub: "ws://h:1".into(), token: "pj_secret".into(), data: "/d".into(), user: None, background: true };
        assert!(!format!("{join:?}").contains("pj_secret"));
    }
}
