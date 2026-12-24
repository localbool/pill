//! A blocking client of a shim, and starting one.
//!
//! Each call opens what it needs: [`Client`] answers one request at a time;
//! [`Client::attach`] turns a connection into a stream of events. A node
//! keeps one attached connection per shim and opens short ones beside it
//! to write, resize or signal.
//!
//! On Unix a shim is reached at its socket; on Windows at the named pipe
//! its socket's path names (`pill_platform::transport::windows`), the pipe
//! checked to be this user's alone before a byte is sent.

use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(unix)]
type Stream = UnixStream;
#[cfg(windows)]
type Stream = pill_platform::transport::windows::PipeStream;

/// How long a client waits for a shim's busy pipe (Windows).
#[cfg(windows)]
const CONNECT_WAIT: Duration = Duration::from_secs(2);

use crate::proto::{b64, read_stream_line, Message, Request, Status};

fn other(msg: impl Into<String>) -> io::Error {
    io::Error::other(msg.into())
}

pub struct Client {
    stream: Stream,
    reader: BufReader<Stream>,
}

impl Client {
    pub fn connect(socket: &Path) -> io::Result<Client> {
        #[cfg(unix)]
        let stream = UnixStream::connect(socket)?;
        #[cfg(windows)]
        let stream = {
            use pill_platform::transport::windows as pipes;
            let socket = if socket.is_absolute() { socket.to_path_buf() } else { std::env::current_dir()?.join(socket) };
            pipes::connect(&pipes::endpoint_for_path("shim", &socket)?, CONNECT_WAIT)?
        };
        let reader = BufReader::new(stream.try_clone()?);
        Ok(Client { stream, reader })
    }

    /// How long a read or a write may wait. None: for ever.
    pub fn set_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.stream.set_read_timeout(timeout)?;
        self.stream.set_write_timeout(timeout)
    }

    fn send(&mut self, request: &Request) -> io::Result<()> {
        let mut line = serde_json::to_string(request).map_err(|e| other(e.to_string()))?;
        line.push('\n');
        self.stream.write_all(line.as_bytes())
    }

    fn read_line(&mut self) -> io::Result<String> {
        let mut line = String::new();
        if self.reader.read_line(&mut line)? == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the shim closed the connection"));
        }
        Ok(line)
    }

    /// The answer to one request: anything but a message this build reads
    /// is an error.
    fn recv(&mut self) -> io::Result<Message> {
        let line = self.read_line()?;
        serde_json::from_str(&line).map_err(|e| other(format!("the shim said something unreadable: {e}")))
    }

    fn ask(&mut self, request: &Request) -> io::Result<Message> {
        self.send(request)?;
        match self.recv()? {
            Message::Error { error } => Err(other(error)),
            answer => Ok(answer),
        }
    }

    fn ok(&mut self, request: &Request) -> io::Result<()> {
        match self.ask(request)? {
            Message::Ok => Ok(()),
            answer => Err(other(format!("the shim answered {answer:?}"))),
        }
    }

    pub fn status(&mut self) -> io::Result<Status> {
        match self.ask(&Request::Status)? {
            Message::Status(status) => Ok(status),
            answer => Err(other(format!("the shim answered {answer:?}"))),
        }
    }

    pub fn write(&mut self, data: &[u8]) -> io::Result<()> {
        self.ok(&Request::Write { data_b64: b64(data) })
    }

    pub fn close_stdin(&mut self) -> io::Result<()> {
        self.ok(&Request::CloseStdin)
    }

    pub fn resize(&mut self, cols: u16, rows: u16) -> io::Result<()> {
        self.ok(&Request::Resize { cols, rows })
    }

    pub fn signal(&mut self, sig: i32) -> io::Result<()> {
        self.ok(&Request::Signal { sig })
    }

    pub fn detach(&mut self) -> io::Result<()> {
        self.ok(&Request::Detach)
    }

    /// The child has ended: the shim cleans up and exits.
    pub fn release(&mut self) -> io::Result<()> {
        self.ok(&Request::Release)
    }

    /// Turn this connection into a stream of the events after `from_seq`.
    pub fn attach(mut self, from_seq: u64) -> io::Result<Attached> {
        self.send(&Request::Attach { from_seq })?;
        match self.recv()? {
            Message::Attached { from_seq, last_seq, oldest_seq } => Ok(Attached { client: self, from_seq, last_seq, oldest_seq, passed_over: 0 }),
            Message::Error { error } => Err(other(error)),
            answer => Err(other(format!("the shim answered {answer:?}"))),
        }
    }
}

/// An attached connection: events (and a gap first, when some were lost).
pub struct Attached {
    client: Client,
    /// Replay starts after this seq.
    pub from_seq: u64,
    /// The newest seq when it attached: replay is complete once it is read.
    pub last_seq: u64,
    pub oldest_seq: u64,
    /// Lines of a later shim's this build passed over
    /// ([`read_stream_line`]): messages it does not know.
    pub passed_over: u64,
}

impl Attached {
    /// The next message. `UnexpectedEof` once the shim is gone. A message
    /// of a later shim's this build does not know is passed over, and an
    /// event it cannot read is said as a gap of its seq
    /// ([`read_stream_line`]): the stream goes on to the child's exit,
    /// whichever release started the shim.
    #[allow(clippy::should_implement_trait)]
    pub fn next(&mut self) -> io::Result<Message> {
        loop {
            let line = self.client.read_line()?;
            match read_stream_line(&line).map_err(other)? {
                Some(message) => return Ok(message),
                None => self.passed_over += 1,
            }
        }
    }

    pub fn set_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.client.set_timeout(timeout)
    }

    /// Something that ends this connection from another thread, so a read
    /// blocked in [`Attached::next`] returns.
    pub fn closer(&self) -> io::Result<Closer> {
        #[cfg(unix)]
        {
            Ok(Closer(self.client.stream.try_clone()?))
        }
        #[cfg(windows)]
        {
            Ok(Closer(self.client.stream.closer()))
        }
    }
}

#[cfg(unix)]
pub struct Closer(UnixStream);
#[cfg(windows)]
pub struct Closer(pill_platform::transport::windows::PipeCloser);

impl Closer {
    pub fn close(&self) {
        #[cfg(unix)]
        let _ = self.0.shutdown(std::net::Shutdown::Both);
        #[cfg(windows)]
        self.0.close();
    }
}

/// How to start a shim.
#[derive(Clone, Debug, Default)]
pub struct SpawnOptions {
    pub socket: PathBuf,
    pub cmd: Vec<OsString>,
    pub ring_bytes: Option<usize>,
    /// A terminal of `(cols, rows)`.
    pub pty: Option<(u16, u16)>,
    pub tag: String,
    pub linger: Option<Duration>,
    /// Variables the shim (and so its child) does not inherit.
    pub env_remove: Vec<OsString>,
    pub env: Vec<(OsString, OsString)>,
    pub cwd: Option<PathBuf>,
}

/// A shim that started: its child's process id, and its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Spawned {
    pub pid: i32,
    pub shim_pid: i32,
}

/// Start a shim with `bin` (the `pill-shim` program). Returns once its
/// socket listens and its child runs; the shim is then on its own, in a
/// session of its own (on Windows a detached process that broke away from
/// the starter's Job where it may), and outlives whoever started it.
pub fn spawn(bin: &Path, opts: &SpawnOptions) -> io::Result<Spawned> {
    let mut command = std::process::Command::new(bin);
    command.arg("--socket").arg(&opts.socket);
    if let Some(bytes) = opts.ring_bytes {
        command.arg("--ring-bytes").arg(bytes.to_string());
    }
    if let Some((cols, rows)) = opts.pty {
        command.arg("--pty").arg("--cols").arg(cols.to_string()).arg("--rows").arg(rows.to_string());
    }
    if !opts.tag.is_empty() {
        command.arg("--tag").arg(&opts.tag);
    }
    if let Some(linger) = opts.linger {
        command.arg("--linger-ms").arg(linger.as_millis().to_string());
    }
    command.arg("--").args(&opts.cmd);
    for name in &opts.env_remove {
        command.env_remove(name);
    }
    for (name, value) in &opts.env {
        command.env(name, value);
    }
    if let Some(cwd) = &opts.cwd {
        command.current_dir(cwd);
    }
    command.stdin(std::process::Stdio::null());
    let output = command.output()?;
    let said = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() {
        let why = String::from_utf8_lossy(&output.stderr);
        return Err(other(format!("pill-shim did not start: {}", why.trim())));
    }
    parse_ready(&said).ok_or_else(|| other(format!("pill-shim said {:?}, not that it is ready", said.trim())))
}

/// `ready <pid> <shim_pid>`.
pub fn parse_ready(line: &str) -> Option<Spawned> {
    let mut words = line.split_whitespace();
    (words.next()? == "ready").then_some(())?;
    let pid = words.next()?.parse().ok()?;
    let shim_pid = words.next()?.parse().ok()?;
    Some(Spawned { pid, shim_pid })
}
