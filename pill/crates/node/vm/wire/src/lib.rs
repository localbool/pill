//! `pill-vm-wire`: how a node and the guest agent of its Isolated VM talk,
//! with nothing of either side's OS in it, so every node builds it (Windows
//! too) while only Unix builds the agent (`pill-vm-guest`, which re-exports
//! this as `pill_vm_guest::wire`).
//!
//! - [`read_frame`] and [`write_frame`]: `pill_proto::vm::exec`'s frames on
//!   any async stream.
//! - What the agent takes beyond those frames: a whole program (a harness)
//!   run in the VM. Every addition is optional, so a request from a node
//!   that sends none of it runs as before, and frames of a kind an older
//!   agent does not know are ignored by it.
//! - Two ways across the VM's edge for a harness that takes neither pipes
//!   nor a gateway off loopback: [`LoopbackEgress`] (a command's own port on
//!   the guest's `127.0.0.1` that leads to the machine's egress proxy, and
//!   nowhere else) and [`TcpConnect`] (the node reaching a server a harness
//!   runs on the guest's `127.0.0.1`). Neither names an address: only a port.
//!
//! The names of the signals [`SIGNAL`] carries map to this machine's
//! numbers ([`signal_number`], [`signal_name`]) on Unix only: a machine
//! with no such signals has nothing to pass on.

use pill_proto::vm::exec::{self, Request};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// A signal for the command's group, by name (`INT`, `TERM`, `HUP`,
/// `QUIT`, `USR1`, `USR2`, `WINCH`): signal numbers differ between the
/// machine and the guest.
pub const SIGNAL: u8 = 7;
/// The terminal's new size, JSON [`Pty`]; only for a command with a
/// terminal.
pub const RESIZE: u8 = 8;
/// The program is not in the guest (as text, its name); the last frame.
pub const NOT_FOUND: u8 = 9;
/// A harness started (empty): from here its input is its own. The
/// node holds the harness's input back until it comes.
pub const STARTED: u8 = 10;
/// A connection's first frame, instead of a request: JSON [`TcpConnect`].
/// Answered with [`TCP_CONNECTED`], or `exec::ERROR` (as text, why; the last
/// frame). An agent from before it answers `exec::ERROR` too. (11 and 12 are
/// `exec::PING` and `exec::PONG`.)
pub const TCP_CONNECT: u8 = 13;
/// The server on the guest's loopback took the connection (empty). The last
/// frame: every byte after it, either way, is the TCP connection's own.
pub const TCP_CONNECTED: u8 = 14;
/// A command that asked for [`LaunchVia::loopback_egress`] has it: JSON
/// [`EgressReady`]. Sent before [`STARTED`] and before any output. An agent
/// from before it never sends it: a node that asked, and gets another frame
/// first, has no bridge and ends the run.
pub const EGRESS_READY: u8 = 15;
/// A connection's first frame, instead of a request: the caller of the command
/// named so ([`LaunchVia::run`], as text) is gone, and the command is to end.
/// Answered with the same frame, empty (the last), whether there was such a
/// command or not. On a connection of its own, as the command's may be full of
/// input the command does not read, with its end behind that. An agent from
/// before it answers `exec::ERROR`.
pub const END: u8 = 16;

/// The machine as the guest reaches it: the VM network's gateway, and the
/// only address a [`LoopbackEgress`] ever leads to.
pub const EGRESS_GATEWAY: std::net::Ipv4Addr = std::net::Ipv4Addr::new(192, 168, 127, 1);
/// The port of the machine's egress proxy on [`EGRESS_GATEWAY`].
pub const EGRESS_PORT: u16 = 7422;
/// In the value of any variable of the request's `env`, the port of the
/// command's [`LoopbackEgress`], in digits. Left as it is when none was
/// asked for.
pub const LOOPBACK_PORT_TOKEN: &str = "{{PILL_LOOPBACK_PORT}}";
/// The variable that holds that port too, whatever the request set it to.
pub const LOOPBACK_PORT_VAR: &str = "PILL_GUEST_LOOPBACK_EGRESS_PORT";

/// The size of a command's terminal.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pty {
    pub rows: u16,
    pub cols: u16,
}

/// A request, with what a whole harness needs.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Launch {
    #[serde(flatten)]
    pub request: Request,
    /// Runs it on a terminal of its own (its standard input, output and
    /// error), of this size; standard error then comes with its output.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pty: Option<Pty>,
    /// A whole harness: a program not in the guest is answered with
    /// [`NOT_FOUND`]; it is looked for in the user's own folders too
    /// (`~/.local/bin`, `/opt/pill/harness/bin`); and when it exits,
    /// whatever it started is ended with it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub harness: bool,
}

/// A [`Launch`], with what reaches the machine's egress proxy for it. Sent as
/// the same `exec::REQUEST`: with nothing asked for, the same bytes a
/// [`Launch`] is.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaunchVia {
    #[serde(flatten)]
    pub launch: Launch,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loopback_egress: Option<LoopbackEgress>,
    /// The name [`END`] ends it by, the node's to give: no other command's.
    /// An agent from before it leaves it alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
}

/// Asks for a port of the command's own on the guest's `127.0.0.1`, each
/// connection to it carried to `port` of [`EGRESS_GATEWAY`]: for a harness
/// that refuses plain http to any other host. It is there before the command
/// starts and gone before its exit is told.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoopbackEgress {
    /// Never 0. The address is not the caller's to name.
    #[serde(default = "egress_port")]
    pub port: u16,
}

impl Default for LoopbackEgress {
    fn default() -> Self {
        Self { port: EGRESS_PORT }
    }
}

fn egress_port() -> u16 {
    EGRESS_PORT
}

/// The port the guest gave a [`LoopbackEgress`] on its `127.0.0.1`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EgressReady {
    pub port: u16,
}

/// Asks the agent to connect to `port` of the guest's own `127.0.0.1`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TcpConnect {
    /// Never 0. The address is not the caller's to name.
    pub port: u16,
}

/// The node's side of [`TcpConnect`], on a new connection to the agent: once
/// it returns, `stream` is the TCP connection to the guest's
/// `127.0.0.1:<port>`. An error is why there is none (nothing listens there
/// yet, say) and ends that connection to the agent: another try needs another.
pub async fn tcp_connect<S: AsyncRead + AsyncWrite + Unpin>(stream: &mut S, port: u16) -> std::io::Result<()> {
    let ask = serde_json::to_vec(&TcpConnect { port })?;
    write_frame(stream, TCP_CONNECT, &ask).await?;
    match read_frame(stream).await? {
        Some((TCP_CONNECTED, _)) => Ok(()),
        Some((exec::ERROR, why)) => Err(std::io::Error::other(String::from_utf8_lossy(&why).into_owned())),
        Some((kind, _)) => Err(std::io::Error::new(std::io::ErrorKind::InvalidData, format!("a frame of kind {kind} answered a TCP connection"))),
        None => Err(std::io::ErrorKind::UnexpectedEof.into()),
    }
}

/// The node's side of [`END`], on a new connection to the agent: returns once
/// the agent has told the command named `run` to end, if it runs one.
pub async fn end_run<S: AsyncRead + AsyncWrite + Unpin>(stream: &mut S, run: &str) -> std::io::Result<()> {
    write_frame(stream, END, run.as_bytes()).await?;
    match read_frame(stream).await? {
        Some((END, _)) => Ok(()),
        Some((exec::ERROR, why)) => Err(std::io::Error::other(String::from_utf8_lossy(&why).into_owned())),
        Some((kind, _)) => Err(std::io::Error::new(std::io::ErrorKind::InvalidData, format!("a frame of kind {kind} answered a command's end"))),
        None => Err(std::io::ErrorKind::UnexpectedEof.into()),
    }
}

/// The guest's number for a signal named by [`SIGNAL`]; None for one it
/// does not pass on (`KILL` and `STOP` are the agent's own to send).
#[cfg(unix)]
pub fn signal_number(name: &str) -> Option<libc::c_int> {
    Some(match name.trim().trim_start_matches("SIG") {
        "INT" => libc::SIGINT,
        "TERM" => libc::SIGTERM,
        "HUP" => libc::SIGHUP,
        "QUIT" => libc::SIGQUIT,
        "USR1" => libc::SIGUSR1,
        "USR2" => libc::SIGUSR2,
        "WINCH" => libc::SIGWINCH,
        _ => return None,
    })
}

/// The name [`SIGNAL`] carries for this machine's signal `number`.
#[cfg(unix)]
pub fn signal_name(number: libc::c_int) -> Option<&'static str> {
    Some(match number {
        libc::SIGINT => "INT",
        libc::SIGTERM => "TERM",
        libc::SIGHUP => "HUP",
        libc::SIGQUIT => "QUIT",
        libc::SIGUSR1 => "USR1",
        libc::SIGUSR2 => "USR2",
        libc::SIGWINCH => "WINCH",
        _ => return None,
    })
}

/// Reads one frame, or `None` at a clean end before one starts.
pub async fn read_frame<R: AsyncRead + Unpin>(from: &mut R) -> std::io::Result<Option<(u8, Vec<u8>)>> {
    let mut head = [0u8; 5];
    match from.read_exact(&mut head[..1]).await {
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(err) => return Err(err),
    }
    from.read_exact(&mut head[1..]).await?;
    let len = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
    if len > exec::MOST {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, format!("a frame of {len} bytes is over the most, {}", exec::MOST)));
    }
    let mut body = vec![0u8; len];
    from.read_exact(&mut body).await?;
    Ok(Some((head[0], body)))
}

/// Writes one frame of `kind`: a body over the most goes as several, an
/// empty one as one empty frame.
pub async fn write_frame<W: AsyncWrite + Unpin>(to: &mut W, kind: u8, body: &[u8]) -> std::io::Result<()> {
    for chunk in body.chunks(exec::MOST).chain(body.is_empty().then_some(&[][..])) {
        to.write_all(&exec::frame(kind, chunk)).await?;
    }
    to.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn frames_round_trip_and_a_long_body_comes_in_parts() {
        // A small pipe, written while it is read: a long body never fits
        // in it whole.
        let (mut ours, mut theirs) = tokio::io::duplex(1 << 16);
        let writer = tokio::spawn(async move {
            let long = vec![7u8; exec::MOST + 10];
            write_frame(&mut ours, exec::STDOUT, b"hi").await.unwrap();
            write_frame(&mut ours, exec::STDIN_END, &[]).await.unwrap();
            write_frame(&mut ours, exec::STDERR, &long).await.unwrap();
        });
        assert_eq!(read_frame(&mut theirs).await.unwrap(), Some((exec::STDOUT, b"hi".to_vec())));
        assert_eq!(read_frame(&mut theirs).await.unwrap(), Some((exec::STDIN_END, Vec::new())));
        let (kind, first) = read_frame(&mut theirs).await.unwrap().unwrap();
        assert_eq!((kind, first.len()), (exec::STDERR, exec::MOST));
        assert_eq!(read_frame(&mut theirs).await.unwrap(), Some((exec::STDERR, vec![7u8; 10])));
        writer.await.unwrap();
        assert_eq!(read_frame(&mut theirs).await.unwrap(), None, "a clean end between frames is no frame");
    }

    #[tokio::test]
    async fn a_frame_over_the_most_or_cut_short_is_an_error() {
        let (mut ours, mut theirs) = tokio::io::duplex(64);
        let mut head = vec![exec::STDOUT];
        head.extend(u32::try_from(exec::MOST + 1).unwrap().to_be_bytes());
        ours.write_all(&head).await.unwrap();
        assert_eq!(read_frame(&mut theirs).await.unwrap_err().kind(), std::io::ErrorKind::InvalidData);

        let (mut ours, mut theirs) = tokio::io::duplex(64);
        ours.write_all(&[exec::STDOUT, 0, 0]).await.unwrap();
        drop(ours);
        assert_eq!(read_frame(&mut theirs).await.unwrap_err().kind(), std::io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn the_agents_own_frames_never_share_a_tag_with_the_protocols() {
        let own = [SIGNAL, RESIZE, NOT_FOUND, STARTED, TCP_CONNECT, TCP_CONNECTED, EGRESS_READY, END];
        let protocol = [exec::REQUEST, exec::STDIN, exec::STDIN_END, exec::STDOUT, exec::STDERR, exec::EXIT, exec::ERROR, exec::PING, exec::PONG];
        let mut all: Vec<u8> = own.iter().chain(&protocol).copied().collect();
        all.sort_unstable();
        all.dedup();
        assert_eq!(all.len(), own.len() + protocol.len(), "every frame kind has a tag of its own");
    }

    #[test]
    fn a_launch_reads_a_plain_request_and_a_plain_request_reads_a_launch() {
        // A node from before whole harnesses: a plain request.
        let plain = serde_json::to_vec(&Request { vm: "v".into(), argv: vec!["/bin/true".into()], cwd: "/w".into(), env: Default::default() }).unwrap();
        let read: Launch = serde_json::from_slice(&plain).unwrap();
        assert!(!read.harness && read.pty.is_none());
        assert_eq!(read.request.cwd, "/w");
        // An agent from before them reads a launch as its request.
        let full = serde_json::to_vec(&Launch { request: Request { argv: vec!["claude".into()], ..Default::default() }, pty: Some(Pty { rows: 1, cols: 2 }), harness: true }).unwrap();
        let old: Request = serde_json::from_slice(&full).unwrap();
        assert_eq!(old.argv, ["claude"]);
    }

    #[test]
    fn a_launch_with_no_egress_asked_is_the_same_bytes_and_one_with_it_still_reads_as_a_launch() {
        let env = [("A".to_owned(), "1".to_owned())].into();
        let launch = Launch { request: Request { vm: "v".into(), argv: vec!["agy".into()], cwd: "/w".into(), env }, pty: Some(Pty { rows: 1, cols: 2 }), harness: true };
        let plain = serde_json::to_vec(&launch).unwrap();
        assert_eq!(serde_json::to_vec(&LaunchVia { launch: launch.clone(), ..Default::default() }).unwrap(), plain);
        // Today's node to this agent.
        assert_eq!(serde_json::from_slice::<LaunchVia>(&plain).unwrap(), LaunchVia { launch: launch.clone(), ..Default::default() });
        // A node that asks, to this agent and to one from before.
        let asked = LaunchVia { launch: launch.clone(), loopback_egress: Some(LoopbackEgress { port: 7500 }), run: Some("r".into()) };
        let bytes = serde_json::to_vec(&asked).unwrap();
        assert_eq!(serde_json::from_slice::<LaunchVia>(&bytes).unwrap(), asked);
        assert_eq!(serde_json::from_slice::<Launch>(&bytes).unwrap(), launch);
        // Asked for with no port: the egress proxy's.
        assert_eq!(serde_json::from_str::<LoopbackEgress>("{}").unwrap(), LoopbackEgress { port: 7422 });
    }

    #[test]
    fn an_address_in_a_request_changes_nothing_and_a_port_out_of_range_is_refused() {
        let read: TcpConnect = serde_json::from_str(r#"{"port":4096,"host":"10.0.0.1","addr":"10.0.0.1"}"#).unwrap();
        assert_eq!(read, TcpConnect { port: 4096 }, "there is no field for one");
        for bad in [r#"{"port":65536}"#, r#"{"port":-1}"#, r#"{"port":"80"}"#, "{}"] {
            assert!(serde_json::from_str::<TcpConnect>(bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn a_tcp_connection_asked_for_says_why_it_was_refused() {
        // An agent from before it: a frame it does not know.
        let (mut ours, mut theirs) = tokio::io::duplex(1 << 10);
        let agent = tokio::spawn(async move {
            assert_eq!(read_frame(&mut theirs).await.unwrap(), Some((TCP_CONNECT, br#"{"port":4096}"#.to_vec())));
            write_frame(&mut theirs, exec::ERROR, b"a frame of kind 13 came before the request").await.unwrap();
        });
        assert!(tcp_connect(&mut ours, 4096).await.unwrap_err().to_string().contains("kind 13"));
        agent.await.unwrap();
        // One that goes away with no answer.
        let (mut ours, theirs) = tokio::io::duplex(1 << 10);
        drop(theirs);
        assert!(tcp_connect(&mut ours, 4096).await.is_err());
    }

    #[tokio::test]
    async fn a_commands_end_asked_for_says_why_it_was_not_heard() {
        use std::io::ErrorKind;
        // As asked; by an agent from before it; with something else; not at all.
        for (answer, want) in [
            (Some((END, &b""[..])), Ok(())),
            (Some((exec::ERROR, &b"a frame of kind 16 came before the request"[..])), Err((ErrorKind::Other, "kind 16"))),
            (Some((exec::PONG, &b""[..])), Err((ErrorKind::InvalidData, "answered a command's end"))),
            (None, Err((ErrorKind::UnexpectedEof, ""))),
        ] {
            let (mut ours, mut theirs) = tokio::io::duplex(1 << 10);
            let agent = tokio::spawn(async move {
                assert_eq!(read_frame(&mut theirs).await.unwrap(), Some((END, b"a-run".to_vec())));
                if let Some((kind, body)) = answer {
                    write_frame(&mut theirs, kind, body).await.unwrap();
                }
            });
            match (end_run(&mut ours, "a-run").await, want) {
                (Ok(()), Ok(())) => {}
                (Err(err), Err((kind, says))) => assert!(err.kind() == kind && err.to_string().contains(says), "{err:?}"),
                (got, want) => panic!("{got:?}, not {want:?}"),
            }
            agent.await.unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn every_signal_passed_on_maps_both_ways_and_kill_and_stop_are_not() {
        for name in ["INT", "TERM", "HUP", "QUIT", "USR1", "USR2", "WINCH"] {
            let number = signal_number(name).unwrap();
            assert_eq!(signal_name(number), Some(name));
            assert_eq!(signal_number(&format!("SIG{name}")), Some(number));
        }
        assert_eq!(signal_number("KILL"), None);
        assert_eq!(signal_number("STOP"), None);
        assert_eq!(signal_name(libc::SIGKILL), None);
    }
}
