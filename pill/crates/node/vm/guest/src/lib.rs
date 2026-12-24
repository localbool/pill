//! The guest agent: one exec request per connection (`pill_proto::vm::exec`).
//!
//! A connection carries a request (argv, cwd, env), then standard input; the
//! agent answers with standard output and error as they come, and the exit
//! last. A command that cannot start is answered with an error frame. A
//! connection whose first frame is `PING` is a readiness probe: it is
//! answered `PONG` at once and closed, with nothing forked or run, so the
//! node knows the agent is up in one round trip.
//!
//! Each command runs in a process group of its own. The node never closes
//! its side while a command runs (its input ends with a frame), so the
//! connection ending is the command's caller gone: killed, or timed out.
//! Then the whole group is ended, `SIGTERM` and, a moment later, `SIGKILL`,
//! and nothing it started keeps the VM awake.
//!
//! In a VM (`Runner::as_owner`) no command runs as root: each runs as the
//! owner of its working folder (on a share, the machine's user who owns
//! those files), or as `pill` (1000) where that owner is root. There is no
//! way back to root from a command: the image has no sudo or su.

//!
//! A whole harness runs the same way ([`wire::Launch`] with `harness`): the
//! node's `pill-node vm-exec --harness` sends it, with the signals its own
//! caller gets ([`wire::SIGNAL`]) passed on to the harness's group, a
//! terminal of its own when asked ([`wire::Launch::pty`]), and everything
//! it started ended with it when it exits. A harness not installed in the
//! guest is answered with [`wire::NOT_FOUND`], and its run fails: it never runs
//! on the machine.
//!
//! A command that asks for it ([`wire::LaunchVia::loopback_egress`]) has a
//! port of its own on `127.0.0.1` that leads to the machine's egress proxy,
//! for as long as it runs; and a connection whose first frame is
//! [`wire::TCP_CONNECT`] becomes one to a server on the guest's `127.0.0.1`
//! ([`loopback`]).

#![cfg(unix)]

pub mod loopback;

use std::process::Stdio;

use pill_proto::vm::exec::{self, Exit};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::mpsc;

/// What the guest agent takes beyond `pill_proto::vm::exec`'s frames, and
/// the frames themselves: `pill-vm-wire`, which every node links (Windows
/// too) while only Unix builds this agent.
pub use pill_vm_wire as wire;
pub use pill_vm_wire::{read_frame, write_frame};

/// Folders a harness is looked for in besides `PATH`: the user's own, where
/// a harness installed without root lands.
pub const HARNESS_DIRS: &[&str] = &["/home/pill/.local/bin", "/opt/pill/harness/bin"];

/// Where `program` is: itself when it names a path, else the first runnable
/// file of that name in `path` (a `PATH` value) and `extra`.
pub fn find_program(program: &str, path: &str, extra: &[&str]) -> Option<std::path::PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let runnable = |p: &std::path::Path| std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0);
    if program.contains('/') {
        let p = std::path::PathBuf::from(program);
        return runnable(&p).then_some(p);
    }
    path.split(':').filter(|d| !d.is_empty()).chain(extra.iter().copied()).map(|dir| std::path::Path::new(dir).join(program)).find(|p| runnable(p))
}

/// How long a command's group has, after `SIGTERM`, before `SIGKILL`.
pub const TERM_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// Sends `signal` to every process of group `pgid`.
#[cfg(unix)]
fn signal_group(pgid: u32, signal: libc::c_int) {
    if pgid > 1 {
        // SAFETY: a plain kill(2) of a process group this agent made.
        unsafe {
            libc::kill(-(pgid as libc::pid_t), signal);
        }
    }
}

/// Ends a command whose caller is gone: its whole group, politely first.
async fn end_group(child: &mut tokio::process::Child, pgid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pgid) = pgid {
        signal_group(pgid, libc::SIGTERM);
        if tokio::time::timeout(TERM_GRACE, child.wait()).await.is_ok() {
            // The leader went; what it left in its group goes too.
            signal_group(pgid, libc::SIGKILL);
            return;
        }
        signal_group(pgid, libc::SIGKILL);
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
}

/// What the agent runs a command with.
#[derive(Clone, Debug, Default)]
pub struct Runner {
    /// Variables every command gets before the request's own (the guest's
    /// `PATH` and `HOME`).
    pub base_env: Vec<(String, String)>,
    /// Starts each command with an empty environment and `base_env`, as in
    /// the VM; otherwise the agent's own environment is the base.
    pub clear_env: bool,
    /// Runs each command as the owner of its working folder, never as
    /// root (the VM's agent, which runs as root itself).
    pub as_owner: bool,
    /// Where a command's loopback egress leads: the machine.
    pub gateway: loopback::Gateway,
    /// The places for TCP connections into the guest, shared by the clones.
    pub tunnels: loopback::Tunnels,
}

/// The user a command runs as when its folder's owner is root.
pub const PILL_UID: u32 = 1000;
/// Every command's home in the VM, its owner's.
pub const HOME: &str = "/home/pill";

/// Who runs a command in `cwd`: its owner, unless that is root.
pub fn owner_of(cwd: &std::path::Path) -> (u32, u32) {
    use std::os::unix::fs::MetadataExt;
    match std::fs::metadata(cwd) {
        Ok(meta) if meta.uid() != 0 => (meta.uid(), if meta.gid() != 0 { meta.gid() } else { meta.uid() }),
        _ => (PILL_UID, PILL_UID),
    }
}

/// Gives `uid` a name (`pill`, or `pill<uid>` when `pill` is taken) and
/// `home`, owned by it, so tools that look a user up find one.
pub fn make_user(uid: u32, gid: u32, passwd: &std::path::Path, group: &std::path::Path, home: &std::path::Path) -> std::io::Result<()> {
    use std::io::Write;
    let has = |file: &std::path::Path, id: u32, field: usize| std::fs::read_to_string(file).unwrap_or_default().lines().any(|line| line.split(':').nth(field) == Some(&id.to_string()));
    let named = |file: &std::path::Path, name: &str| std::fs::read_to_string(file).unwrap_or_default().lines().any(|line| line.split(':').next() == Some(name));
    let name = if named(passwd, "pill") && !has(passwd, uid, 2) { format!("pill{uid}") } else { "pill".to_owned() };
    if !has(group, gid, 2) {
        let group_name = if named(group, &name) { format!("pill{gid}") } else { name.clone() };
        writeln!(std::fs::OpenOptions::new().append(true).create(true).open(group)?, "{group_name}:x:{gid}:")?;
    }
    if !has(passwd, uid, 2) {
        writeln!(std::fs::OpenOptions::new().append(true).create(true).open(passwd)?, "{name}:x:{uid}:{gid}:pill:{}:/bin/bash", home.display())?;
    }
    std::fs::create_dir_all(home)?;
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::metadata(home)?;
    if meta.uid() != uid {
        std::os::unix::fs::chown(home, Some(uid), Some(gid))?;
    }
    Ok(())
}

/// Serves one connection: a request, its command, its exit; or a TCP
/// connection into the guest.
pub async fn serve<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(mut stream: S, runner: Runner) -> anyhow::Result<()> {
    let first = read_frame(&mut stream).await?;
    if let Some((wire::TCP_CONNECT, body)) = &first {
        return Ok(loopback::tunnel(stream, body, &runner.tunnels).await?);
    }
    let (mut rx, tx) = tokio::io::split(stream);
    let (out_tx, mut out_rx) = mpsc::channel::<(u8, Vec<u8>)>(64);
    // The caller went away: the connection ended or could not be written.
    let gone = std::sync::Arc::new(tokio::sync::Notify::new());
    // Every frame back goes through one writer.
    let writer = {
        let gone = gone.clone();
        tokio::spawn(async move {
            let mut tx = tx;
            while let Some((kind, body)) = out_rx.recv().await {
                let last = kind == exec::EXIT || kind == exec::ERROR || kind == wire::NOT_FOUND || kind == exec::PONG;
                if write_frame(&mut tx, kind, &body).await.is_err() {
                    gone.notify_one();
                    break;
                }
                if last {
                    break;
                }
            }
            let _ = tx.shutdown().await;
        })
    };
    // Says one last frame and lets the writer finish.
    let last = |kind: u8, body: Vec<u8>, out_tx: mpsc::Sender<(u8, Vec<u8>)>, writer: tokio::task::JoinHandle<()>| async move {
        let _ = out_tx.send((kind, body)).await;
        drop(out_tx);
        let _ = writer.await;
    };
    let launch = match first {
        // A readiness probe: answered at once, nothing run.
        Some((exec::PING, _)) => {
            last(exec::PONG, Vec::new(), out_tx, writer).await;
            return Ok(());
        }
        Some((exec::REQUEST, body)) => serde_json::from_slice::<wire::LaunchVia>(&body)
            .map_err(|err| anyhow::anyhow!("the request: {err}"))
            .and_then(|l| if l.launch.request.argv.is_empty() { Err(anyhow::anyhow!("the request names no command")) } else { Ok(l) }),
        Some((kind, _)) => Err(anyhow::anyhow!("a frame of kind {kind} came before the request")),
        None => return Ok(()),
    };
    let wire::LaunchVia { launch: wire::Launch { request, pty, harness }, loopback_egress } = match launch {
        Ok(l) => l,
        Err(err) => {
            last(exec::ERROR, err.to_string().into_bytes(), out_tx, writer).await;
            return Ok(());
        }
    };
    // Its own port to the machine's egress proxy, open before it starts.
    // Every way out of here closes it.
    let bridge = match loopback_egress {
        None => None,
        Some(ask) => match loopback::Bridge::open(ask, runner.gateway).await {
            Ok(bridge) => Some(bridge),
            Err(why) => {
                last(exec::ERROR, format!("the loopback egress of {}: {why}", request.argv[0]).into_bytes(), out_tx, writer).await;
                return Ok(());
            }
        },
    };
    let mut env: Vec<(String, String)> = runner.base_env.clone();
    match &bridge {
        None => env.extend(request.env.iter().map(|(k, v)| (k.clone(), v.clone()))),
        Some(bridge) => {
            let port = bridge.port.to_string();
            env.extend(request.env.iter().map(|(k, v)| (k.clone(), v.replace(wire::LOOPBACK_PORT_TOKEN, &port))));
            env.push((wire::LOOPBACK_PORT_VAR.to_owned(), port));
        }
    }
    let path_now = env.iter().rev().find(|(k, _)| k == "PATH").map(|(_, v)| v.clone()).or_else(|| (!runner.clear_env).then(|| std::env::var("PATH").unwrap_or_default())).unwrap_or_default();
    // A whole harness is looked for first: one the guest does not have is
    // said so, and its run fails.
    let program = if harness {
        match find_program(&request.argv[0], &path_now, HARNESS_DIRS) {
            Some(found) => found,
            None => {
                last(wire::NOT_FOUND, request.argv[0].clone().into_bytes(), out_tx, writer).await;
                return Ok(());
            }
        }
    } else {
        std::path::PathBuf::from(&request.argv[0])
    };
    if harness {
        // What it runs finds its siblings in the user's own folders too.
        let extended = std::iter::once(path_now.as_str()).chain(HARNESS_DIRS.iter().copied()).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(":");
        env.push(("PATH".to_owned(), extended));
    }
    let mut command = Command::new(&program);
    command.args(&request.argv[1..]).kill_on_drop(true);
    // Each command starts with the default for every signal the caller may
    // pass on, whatever the agent inherited: a signal ignored at exec
    // cannot even be trapped, and an interrupt would then do nothing.
    #[cfg(unix)]
    // SAFETY: signal(2) is async-signal-safe, between fork and exec.
    unsafe {
        command.pre_exec(|| {
            for signal in [libc::SIGINT, libc::SIGQUIT, libc::SIGTERM, libc::SIGHUP, libc::SIGUSR1, libc::SIGUSR2, libc::SIGWINCH] {
                libc::signal(signal, libc::SIG_DFL);
            }
            Ok(())
        });
    }
    if runner.clear_env {
        command.env_clear();
    }
    command.envs(env);
    let cwd = (!request.cwd.is_empty() && std::path::Path::new(&request.cwd).is_dir()).then(|| std::path::PathBuf::from(&request.cwd));
    if let Some(cwd) = &cwd {
        command.current_dir(cwd);
    }
    #[cfg(unix)]
    if runner.as_owner {
        let (uid, gid) = owner_of(cwd.as_deref().unwrap_or(std::path::Path::new("/")));
        if let Err(err) = make_user(uid, gid, std::path::Path::new("/etc/passwd"), std::path::Path::new("/etc/group"), std::path::Path::new(HOME)) {
            eprintln!("pill-vm-guest: the user {uid}: {err}");
        }
        // std drops every supplementary group too (setgroups(0)) when it
        // changes the user of a child of root.
        command.uid(uid).gid(gid);
    }
    // A terminal of its own, when asked: the command leads a session on it.
    // Otherwise pipes, and a group of its own, so that all it starts ends
    // with it.
    let terminal = match pty.map(Terminal::open).transpose() {
        Ok(t) => t,
        Err(err) => {
            last(exec::ERROR, format!("a terminal for {}: {err}", request.argv[0]).into_bytes(), out_tx, writer).await;
            return Ok(());
        }
    };
    match &terminal {
        Some(t) => t.attach(&mut command)?,
        None => {
            command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
            #[cfg(unix)]
            command.process_group(0);
        }
    }
    let spawned = command.spawn();
    // The terminal's other end is the command's alone now: its output ends
    // once the command and all it left on it are gone.
    drop(command);
    let mut child = match spawned {
        Ok(child) => child,
        Err(err) => {
            last(exec::ERROR, format!("{} could not start: {err}", request.argv[0]).into_bytes(), out_tx, writer).await;
            return Ok(());
        }
    };
    // The group's id is the leader's pid, known only until it is reaped.
    let pgid = child.id();
    if let Some(bridge) = &bridge {
        let _ = out_tx.send((wire::EGRESS_READY, serde_json::to_vec(&wire::EgressReady { port: bridge.port })?)).await;
    }
    if harness {
        let _ = out_tx.send((wire::STARTED, Vec::new())).await;
    }
    let pump = |kind: u8, mut from: Box<dyn AsyncRead + Unpin + Send>, out: mpsc::Sender<(u8, Vec<u8>)>| {
        tokio::spawn(async move {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match from.read(&mut buf).await {
                    // A terminal whose last holder closed it reads EIO.
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if out.send((kind, buf[..n].to_vec())).await.is_err() {
                            break;
                        }
                    }
                }
            }
        })
    };
    let (mut stdin, out, err): (Option<Box<dyn AsyncWrite + Unpin + Send>>, _, _) = match &terminal {
        Some(t) => (Some(Box::new(t.writer()?)), pump(exec::STDOUT, Box::new(t.reader()?), out_tx.clone()), tokio::spawn(async {})),
        None => (
            child.stdin.take().map(|s| Box::new(s) as Box<dyn AsyncWrite + Unpin + Send>),
            pump(exec::STDOUT, Box::new(child.stdout.take().expect("piped")), out_tx.clone()),
            pump(exec::STDERR, Box::new(child.stderr.take().expect("piped")), out_tx.clone()),
        ),
    };
    let resize = terminal.as_ref().map(Terminal::resizer);
    let with_terminal = terminal.is_some();
    drop(terminal);
    // Standard input, until its end; signals and the terminal's size; then
    // the connection's end, which is the caller gone.
    let input = {
        let gone = gone.clone();
        tokio::spawn(async move {
            while let Ok(Some((kind, body))) = read_frame(&mut rx).await {
                match kind {
                    exec::STDIN => {
                        if let Some(pipe) = stdin.as_mut()
                            && (pipe.write_all(&body).await.is_err() || pipe.flush().await.is_err())
                        {
                            stdin = None;
                        }
                    }
                    // A terminal stays open: its end would hang the
                    // command up.
                    exec::STDIN_END if !with_terminal => stdin = None,
                    wire::SIGNAL => {
                        #[cfg(unix)]
                        if let (Some(pgid), Some(signal)) = (pgid, wire::signal_number(&String::from_utf8_lossy(&body))) {
                            signal_group(pgid, signal);
                        }
                    }
                    wire::RESIZE => {
                        if let (Some(resize), Ok(size)) = (resize.as_ref(), serde_json::from_slice::<wire::Pty>(&body)) {
                            resize(size);
                        }
                    }
                    _ => {}
                }
            }
            drop(stdin);
            gone.notify_one();
        })
    };
    let ran = async {
        let status = child.wait().await;
        // A harness takes what it started with it (its tool servers, a
        // command it left running): nothing of a turn outlives it.
        #[cfg(unix)]
        if harness && let Some(pgid) = pgid {
            end_leftovers(pgid).await;
        }
        // What it printed, to the end, unless the caller goes first.
        let _ = out.await;
        let _ = err.await;
        status
    };
    let status = tokio::select! {
        status = ran => Some(status?),
        () = gone.notified() => None,
    };
    let Some(status) = status else {
        end_group(&mut child, pgid).await;
        if let Some(bridge) = bridge {
            bridge.close().await;
        }
        input.abort();
        drop(out_tx);
        writer.abort();
        return Ok(());
    };
    // Ended by itself, what a command (not a harness) started on purpose to
    // outlive it (a server left running) is left alone: it does not hold
    // the VM awake. The way to the machine it was given ends with it.
    input.abort();
    if let Some(bridge) = bridge {
        bridge.close().await;
    }
    #[cfg(unix)]
    let signal = std::os::unix::process::ExitStatusExt::signal(&status);
    #[cfg(not(unix))]
    let signal = None;
    let exit = Exit { code: status.code().unwrap_or(-1), signal };
    last(exec::EXIT, serde_json::to_vec(&exit)?, out_tx, writer).await;
    Ok(())
}

/// Ends what is left of a group whose leader exited: `SIGTERM`, and
/// `SIGKILL` for what is still there after [`TERM_GRACE`].
#[cfg(unix)]
async fn end_leftovers(pgid: u32) {
    // SAFETY: kill(2) with signal 0 only asks whether the group has anyone.
    let anyone = || unsafe { libc::kill(-(pgid as libc::pid_t), 0) } == 0;
    if pgid <= 1 || !anyone() {
        return;
    }
    signal_group(pgid, libc::SIGTERM);
    let until = tokio::time::Instant::now() + TERM_GRACE;
    while anyone() && tokio::time::Instant::now() < until {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    signal_group(pgid, libc::SIGKILL);
}

/// A command's terminal: the agent keeps the controlling end.
struct Terminal {
    master: std::os::fd::OwnedFd,
    slave: std::os::fd::OwnedFd,
}

impl Terminal {
    fn open(size: wire::Pty) -> std::io::Result<Self> {
        use std::os::fd::FromRawFd;
        let (mut master, mut slave) = (-1, -1);
        let winsize = libc::winsize { ws_row: size.rows, ws_col: size.cols, ws_xpixel: 0, ws_ypixel: 0 };
        // SAFETY: openpty fills both descriptors; the name buffer and the
        // termios are not asked for.
        let opened = unsafe { libc::openpty(&mut master, &mut slave, std::ptr::null_mut(), std::ptr::null_mut(), &winsize as *const libc::winsize as *mut libc::winsize) };
        if opened != 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: both were just opened and are this value's alone.
        let (master, slave) = unsafe { (std::os::fd::OwnedFd::from_raw_fd(master), std::os::fd::OwnedFd::from_raw_fd(slave)) };
        for fd in [&master, &slave] {
            use std::os::fd::AsRawFd;
            // SAFETY: setting FD_CLOEXEC on a descriptor this value owns.
            unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) };
        }
        Ok(Self { master, slave })
    }

    /// The command's standard input, output and error are the terminal; it
    /// starts a session and takes the terminal as its own.
    fn attach(&self, command: &mut Command) -> std::io::Result<()> {
        command.stdin(Stdio::from(self.slave.try_clone()?)).stdout(Stdio::from(self.slave.try_clone()?)).stderr(Stdio::from(self.slave.try_clone()?));
        // SAFETY: only async-signal-safe calls between fork and exec.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                #[allow(clippy::useless_conversion)]
                if libc::ioctl(0, libc::TIOCSCTTY.into(), 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        Ok(())
    }

    fn reader(&self) -> std::io::Result<tokio::fs::File> {
        Ok(tokio::fs::File::from_std(std::fs::File::from(self.master.try_clone()?)))
    }

    fn writer(&self) -> std::io::Result<tokio::fs::File> {
        Ok(tokio::fs::File::from_std(std::fs::File::from(self.master.try_clone()?)))
    }

    /// Sets the terminal's size (and the command gets `SIGWINCH`).
    fn resizer(&self) -> impl Fn(wire::Pty) + Send + Sync + 'static {
        let master = self.master.try_clone().ok();
        move |size: wire::Pty| {
            use std::os::fd::AsRawFd;
            if let Some(master) = &master {
                let winsize = libc::winsize { ws_row: size.rows, ws_col: size.cols, ws_xpixel: 0, ws_ypixel: 0 };
                // SAFETY: TIOCSWINSZ reads the winsize given.
                #[allow(clippy::useless_conversion)]
                unsafe {
                    libc::ioctl(master.as_raw_fd(), libc::TIOCSWINSZ.into(), &winsize);
                }
            }
        }
    }
}

/// Listens on vsock `port` (Linux), serving each connection.
#[cfg(target_os = "linux")]
pub async fn listen_vsock(port: u32, runner: Runner) -> anyhow::Result<()> {
    use std::os::fd::FromRawFd;
    // SAFETY: plain socket calls on a descriptor this function owns.
    let fd = unsafe { libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0) };
    if fd < 0 {
        anyhow::bail!("vsock: {}", std::io::Error::last_os_error());
    }
    let mut addr: libc::sockaddr_vm = unsafe { std::mem::zeroed() };
    addr.svm_family = libc::AF_VSOCK as libc::sa_family_t;
    addr.svm_cid = libc::VMADDR_CID_ANY;
    addr.svm_port = port;
    // SAFETY: `addr` is a valid sockaddr_vm for the call's length.
    let bound = unsafe { libc::bind(fd, (&addr as *const libc::sockaddr_vm).cast(), std::mem::size_of::<libc::sockaddr_vm>() as libc::socklen_t) };
    if bound < 0 || unsafe { libc::listen(fd, 64) } < 0 {
        let err = std::io::Error::last_os_error();
        unsafe { libc::close(fd) };
        anyhow::bail!("vsock port {port}: {err}");
    }
    loop {
        // Accepted on a blocking thread: the listening socket stays blocking.
        let (conn, peer) = tokio::task::spawn_blocking(move || {
            let mut peer: libc::sockaddr_vm = unsafe { std::mem::zeroed() };
            let mut len = std::mem::size_of::<libc::sockaddr_vm>() as libc::socklen_t;
            // SAFETY: accept4 fills `peer` up to `len`.
            let conn = unsafe { libc::accept4(fd, (&mut peer as *mut libc::sockaddr_vm).cast(), &mut len, libc::SOCK_CLOEXEC) };
            (conn, peer.svm_cid)
        })
        .await?;
        if conn < 0 {
            continue;
        }
        // Only the machine (the host, CID 2) sends commands: not the guest
        // itself, nor another VM.
        if peer != libc::VMADDR_CID_HOST {
            eprintln!("pill-vm-guest: a connection from CID {peer} is refused");
            // SAFETY: closing the connection just accepted.
            unsafe { libc::close(conn) };
            continue;
        }
        // SAFETY: `conn` is a connected stream socket this process owns; read
        // and write behave as on any stream socket.
        let std_stream = unsafe { std::os::unix::net::UnixStream::from_raw_fd(conn) };
        std_stream.set_nonblocking(true)?;
        let stream = tokio::net::UnixStream::from_std(std_stream)?;
        let runner = runner.clone();
        tokio::spawn(async move {
            if let Err(err) = serve(stream, runner).await {
                eprintln!("pill-vm-guest: {err:#}");
            }
        });
    }
}

/// Listens on a unix socket, serving each connection (tests, and a guest
/// reached through a socket).
#[cfg(unix)]
pub async fn listen_unix(path: &std::path::Path, runner: Runner) -> anyhow::Result<()> {
    let _ = std::fs::remove_file(path);
    let listener = tokio::net::UnixListener::bind(path)?;
    loop {
        let (stream, _) = listener.accept().await?;
        let runner = runner.clone();
        tokio::spawn(async move {
            if let Err(err) = serve(stream, runner).await {
                eprintln!("pill-vm-guest: {err:#}");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::vm::exec::Request;

    async fn run(argv: &[&str], input: &[u8]) -> (Vec<u8>, Vec<u8>, Option<Exit>, Option<String>) {
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        tokio::spawn(serve(theirs, Runner::default()));
        let (mut rx, mut tx) = tokio::io::split(ours);
        let request = Request { vm: "vm-t".into(), argv: argv.iter().map(|a| (*a).to_owned()).collect(), cwd: String::new(), env: [("GREETING".to_owned(), "hello".to_owned())].into() };
        write_frame(&mut tx, exec::REQUEST, &serde_json::to_vec(&request).unwrap()).await.unwrap();
        if !input.is_empty() {
            write_frame(&mut tx, exec::STDIN, input).await.unwrap();
        }
        write_frame(&mut tx, exec::STDIN_END, &[]).await.unwrap();
        let (mut out, mut err, mut exit, mut error) = (Vec::new(), Vec::new(), None, None);
        while let Some((kind, body)) = read_frame(&mut rx).await.unwrap() {
            match kind {
                exec::STDOUT => out.extend(body),
                exec::STDERR => err.extend(body),
                exec::EXIT => exit = Some(serde_json::from_slice(&body).unwrap()),
                exec::ERROR => error = Some(String::from_utf8(body).unwrap()),
                _ => {}
            }
        }
        (out, err, exit, error)
    }

    /// Whether the process is there, and not only waiting to be reaped. Where there
    /// is a /proc, it alone says: a process reaped between two questions would be
    /// there for the first and unreadable for the second.
    fn alive(pid: i32) -> bool {
        match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
            Ok(stat) => !stat.contains(") Z "),
            Err(_) if cfg!(target_os = "linux") => false,
            // SAFETY: kill(2) with signal 0 only asks whether the process is there.
            Err(_) => unsafe { libc::kill(pid, 0) == 0 },
        }
    }

    #[tokio::test]
    async fn a_command_runs_with_its_input_env_and_exit() {
        let (out, err, exit, _) = run(&["/bin/sh", "-c", "cat; echo \"$GREETING\"; echo oops >&2; exit 3"], b"piped in\n").await;
        assert_eq!(String::from_utf8(out).unwrap(), "piped in\nhello\n");
        assert_eq!(String::from_utf8(err).unwrap(), "oops\n");
        assert_eq!(exit.unwrap().code, 3);
    }

    #[tokio::test]
    async fn a_caller_that_goes_away_ends_the_command_and_all_it_started() {
        let dir = std::env::temp_dir().join(format!("pill-guest-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pids = dir.join("pids");
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        let served = tokio::spawn(serve(theirs, Runner::default()));
        let (rx, mut tx) = tokio::io::split(ours);
        // A command and a child of its own, both waiting a long time.
        let script = format!("sleep 120 & echo $! > {p}.child; echo $$ > {p}; wait", p = pids.display());
        let request = Request { vm: "vm-t".into(), argv: vec!["/bin/sh".into(), "-c".into(), script], cwd: String::new(), env: Default::default() };
        write_frame(&mut tx, exec::REQUEST, &serde_json::to_vec(&request).unwrap()).await.unwrap();
        write_frame(&mut tx, exec::STDIN_END, &[]).await.unwrap();
        let child_file = dir.join("pids.child");
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !(pids.exists() && child_file.exists()) && std::time::Instant::now() < until {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let read = |p: &std::path::Path| std::fs::read_to_string(p).unwrap().trim().parse::<i32>().unwrap();
        let (leader, child) = (read(&pids), read(&child_file));
        // The caller is killed: the connection ends.
        drop(tx);
        drop(rx);
        tokio::time::timeout(std::time::Duration::from_secs(10), served).await.expect("the agent lets go of the command").unwrap().unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while (alive(leader) || alive(child)) && std::time::Instant::now() < until {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(!alive(leader), "the command outlived its caller");
        assert!(!alive(child), "what the command started outlived its caller");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_command_runs_as_its_folders_owner_never_root_and_that_owner_gets_a_name_and_home() {
        use std::os::unix::fs::MetadataExt;
        let dir = std::env::temp_dir().join(format!("pill-guest-user-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let me = std::fs::metadata(&dir).unwrap().uid();
        if me != 0 {
            assert_eq!(owner_of(&dir).0, me);
        }
        // A folder root owns: pill's own user.
        assert_eq!(owner_of(std::path::Path::new("/")), (PILL_UID, PILL_UID));
        assert_eq!(owner_of(&dir.join("gone")), (PILL_UID, PILL_UID));
        let (passwd, group, home) = (dir.join("passwd"), dir.join("group"), dir.join("home"));
        std::fs::write(&passwd, "root:x:0:0:root:/root:/bin/sh\npill:x:1000:1000:pill:/home/pill:/bin/bash\n").unwrap();
        std::fs::write(&group, "root:x:0:\npill:x:1000:\n").unwrap();
        let gid = std::fs::metadata(&dir).unwrap().gid();
        for _ in 0..2 {
            make_user(me, gid, &passwd, &group, &home).unwrap();
        }
        let users = std::fs::read_to_string(&passwd).unwrap();
        assert_eq!(users.lines().filter(|l| l.split(':').nth(2) == Some(&me.to_string())).count(), 1, "{users}");
        if me != 1000 {
            assert!(users.contains(&format!("pill{me}:x:{me}:{gid}:pill:{}:/bin/bash", home.display())), "{users}");
        }
        assert_eq!(std::fs::metadata(&home).unwrap().uid(), me);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_command_that_cannot_start_says_why() {
        let (_, _, exit, error) = run(&["/no/such/program"], b"").await;
        assert!(exit.is_none());
        assert!(error.unwrap().contains("could not start"));
    }

    #[tokio::test]
    async fn a_ping_is_answered_pong_at_once_with_nothing_run() {
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        let served = tokio::spawn(serve(theirs, Runner::default()));
        let (mut rx, mut tx) = tokio::io::split(ours);
        let started = std::time::Instant::now();
        write_frame(&mut tx, exec::PING, &[]).await.unwrap();
        assert_eq!(read_frame(&mut rx).await.unwrap(), Some((exec::PONG, Vec::new())));
        // The last frame: the agent closes its side, and its task ends without
        // waiting for anything more from the caller.
        assert_eq!(read_frame(&mut rx).await.unwrap(), None);
        tokio::time::timeout(std::time::Duration::from_secs(5), served).await.expect("the probe's task ended").unwrap().unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "a probe took {:?}", started.elapsed());
    }

    #[tokio::test]
    async fn a_frame_this_agent_does_not_know_before_the_request_is_an_error() {
        // What an agent from before `PING` says to one (as this one says to
        // any frame it does not know): the node falls back to `/bin/true`.
        let (ours, theirs) = tokio::io::duplex(1 << 16);
        tokio::spawn(serve(theirs, Runner::default()));
        let (mut rx, mut tx) = tokio::io::split(ours);
        write_frame(&mut tx, 200, &[]).await.unwrap();
        let (kind, body) = read_frame(&mut rx).await.unwrap().unwrap();
        assert_eq!(kind, exec::ERROR);
        assert!(String::from_utf8_lossy(&body).contains("before the request"));
        assert_eq!(read_frame(&mut rx).await.unwrap(), None);
    }

    /// A session with the agent: frames sent as the test goes, frames back
    /// collected until the last.
    struct Session {
        tx: tokio::io::WriteHalf<tokio::io::DuplexStream>,
        rx: tokio::io::ReadHalf<tokio::io::DuplexStream>,
        out: Vec<u8>,
    }

    impl Session {
        async fn start(launch: wire::Launch) -> Self {
            let (ours, theirs) = tokio::io::duplex(1 << 16);
            tokio::spawn(serve(theirs, Runner::default()));
            let (rx, mut tx) = tokio::io::split(ours);
            write_frame(&mut tx, exec::REQUEST, &serde_json::to_vec(&launch).unwrap()).await.unwrap();
            Self { tx, rx, out: Vec::new() }
        }

        /// Reads output until it holds `text`.
        async fn until(&mut self, text: &str) {
            let read = async {
                while !String::from_utf8_lossy(&self.out).contains(text) {
                    match read_frame(&mut self.rx).await.unwrap() {
                        Some((exec::STDOUT | exec::STDERR, body)) => self.out.extend(body),
                        Some((wire::STARTED, _)) => {}
                        Some((kind, body)) => panic!("frame {kind} before {text:?}: {}", String::from_utf8_lossy(&body)),
                        None => panic!("the end before {text:?}: {}", String::from_utf8_lossy(&self.out)),
                    }
                }
            };
            tokio::time::timeout(std::time::Duration::from_secs(10), read).await.unwrap_or_else(|_| panic!("no {text:?} in {:?}", String::from_utf8_lossy(&self.out)));
        }

        async fn send(&mut self, kind: u8, body: &[u8]) {
            write_frame(&mut self.tx, kind, body).await.unwrap();
        }

        /// The rest of the output, and the last frame.
        async fn end(mut self) -> (String, u8, Vec<u8>) {
            let read = async {
                loop {
                    match read_frame(&mut self.rx).await.unwrap() {
                        Some((exec::STDOUT | exec::STDERR, body)) => self.out.extend(body),
                        Some((kind, body)) if kind == exec::EXIT || kind == exec::ERROR || kind == wire::NOT_FOUND => return (kind, body),
                        Some(_) => {}
                        None => panic!("the end with no last frame"),
                    }
                }
            };
            let (kind, body) = tokio::time::timeout(std::time::Duration::from_secs(15), read).await.expect("a last frame");
            (String::from_utf8_lossy(&self.out).into_owned(), kind, body)
        }
    }

    fn launch(argv: &[&str], harness: bool, pty: Option<wire::Pty>) -> wire::Launch {
        wire::Launch { request: Request { vm: "vm-t".into(), argv: argv.iter().map(|a| (*a).to_owned()).collect(), cwd: String::new(), env: Default::default() }, pty, harness }
    }

    fn exit_of(kind: u8, body: &[u8]) -> Exit {
        assert_eq!(kind, exec::EXIT, "{}", String::from_utf8_lossy(body));
        serde_json::from_slice(body).unwrap()
    }

    #[tokio::test]
    async fn a_harness_the_guest_does_not_have_is_said_not_found() {
        let mut s = Session::start(launch(&["no-such-harness-pill"], true, None)).await;
        let first = read_frame(&mut s.rx).await.unwrap().unwrap();
        assert_eq!(first.0, wire::NOT_FOUND, "nothing comes before it");
        let (kind, body) = first;
        assert_eq!(kind, wire::NOT_FOUND);
        assert_eq!(body, b"no-such-harness-pill");
        // A command (not a harness) that cannot start says why, as before.
        let (_, kind, body) = Session::start(launch(&["/no/such/program"], false, None)).await.end().await;
        assert_eq!(kind, exec::ERROR);
        assert!(String::from_utf8_lossy(&body).contains("could not start"));
    }

    #[tokio::test]
    async fn a_harness_streams_its_output_and_input_and_exits_with_its_code() {
        let mut s = Session::start(launch(&["sh", "-c", "echo ready; read line; echo \"got $line\"; echo err >&2; exit 4"], true, None)).await;
        // It started, said so first.
        assert_eq!(read_frame(&mut s.rx).await.unwrap().unwrap().0, wire::STARTED);
        s.until("ready").await;
        s.send(exec::STDIN, b"hello\n").await;
        let (out, kind, body) = s.end().await;
        assert!(out.contains("got hello") && out.contains("err"), "{out}");
        assert_eq!(exit_of(kind, &body).code, 4);
    }

    #[tokio::test]
    async fn a_signal_from_the_caller_reaches_the_harness_and_it_ends_cleanly() {
        let mut s = Session::start(launch(&["sh", "-c", "trap 'echo got-int; exit 7' INT; echo ready; while :; do sleep 0.1; done"], true, None)).await;
        s.until("ready").await;
        s.send(wire::SIGNAL, b"INT").await;
        let (out, kind, body) = s.end().await;
        assert!(out.contains("got-int"), "{out}");
        assert_eq!(exit_of(kind, &body).code, 7);
        // TERM with no trap: ended by the signal, and said so.
        let mut s = Session::start(launch(&["sh", "-c", "echo ready; while :; do sleep 0.1; done"], true, None)).await;
        s.until("ready").await;
        s.send(wire::SIGNAL, b"TERM").await;
        let (_, kind, body) = s.end().await;
        let exit = exit_of(kind, &body);
        assert_eq!(exit.signal, Some(libc::SIGTERM), "{exit:?}");
        assert_eq!(exit.shell_code(), 128 + libc::SIGTERM);
        // KILL is never taken from the caller.
        assert_eq!(wire::signal_number("KILL"), None);
        assert_eq!(wire::signal_number("SIGINT"), Some(libc::SIGINT));
    }

    #[tokio::test]
    async fn what_a_harness_leaves_running_ends_with_it() {
        let dir = std::env::temp_dir().join(format!("pill-guest-left-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pid_file = dir.join("left");
        let script = format!("sleep 120 >/dev/null 2>&1 & echo $! > {}; exit 0", pid_file.display());
        let (_, kind, body) = Session::start(launch(&["sh", "-c", &script], true, None)).await.end().await;
        assert_eq!(exit_of(kind, &body).code, 0);
        let left: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while alive(left) && std::time::Instant::now() < until {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(!alive(left), "what the harness left outlived it");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_harness_on_a_terminal_has_one_of_its_size_and_follows_a_resize() {
        let pty = Some(wire::Pty { rows: 30, cols: 100 });
        let script = "test -t 0 && test -t 1 && echo on-a-tty; stty size; trap 'stty size; exit 0' WINCH; echo ready; while :; do sleep 0.1; done";
        let mut s = Session::start(launch(&["sh", "-c", script], true, pty)).await;
        s.until("ready").await;
        assert!(String::from_utf8_lossy(&s.out).contains("on-a-tty"), "{}", String::from_utf8_lossy(&s.out));
        assert!(String::from_utf8_lossy(&s.out).contains("30 100"), "{}", String::from_utf8_lossy(&s.out));
        s.send(wire::RESIZE, &serde_json::to_vec(&wire::Pty { rows: 40, cols: 120 }).unwrap()).await;
        let (out, kind, body) = s.end().await;
        assert!(out.contains("40 120"), "{out}");
        assert_eq!(exit_of(kind, &body).code, 0);
    }

    #[test]
    fn a_harness_is_found_on_path_or_in_the_users_own_folders() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pill-guest-find-{}", std::process::id()));
        let (on_path, own) = (dir.join("bin"), dir.join("own"));
        std::fs::create_dir_all(&on_path).unwrap();
        std::fs::create_dir_all(&own).unwrap();
        for (folder, mode) in [(&on_path, 0o755), (&own, 0o755)] {
            let p = folder.join("harness");
            std::fs::write(&p, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
        }
        std::fs::write(on_path.join("not-runnable"), "x").unwrap();
        let path = format!("/nowhere:{}", on_path.display());
        assert_eq!(find_program("harness", &path, &[]), Some(on_path.join("harness")));
        assert_eq!(find_program("harness", "/nowhere", &[own.to_str().unwrap()]), Some(own.join("harness")));
        assert_eq!(find_program("not-runnable", &path, &[]), None);
        assert_eq!(find_program("missing", &path, &[]), None);
        assert_eq!(find_program(own.join("harness").to_str().unwrap(), "", &[]), Some(own.join("harness")));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
