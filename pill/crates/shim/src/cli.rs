//! `pill-shim --socket <path> [--ring-bytes N] [--pty] [--cols C --rows R]
//! [--tag T] [--linger-ms N] [--foreground] -- <cmd> <args...>`
//!
//! Without `--foreground` the shim detaches: it forks, leads a session of
//! its own, forks again (so it is nobody's child and never gets a
//! terminal), binds its socket and starts the child, and only then tells
//! the process that started it `ready <child pid> <shim pid>` on standard
//! output. That process exits at once, 0 when the shim runs, 1 (with the
//! reason on standard error) when it did not start.
//!
//! On Windows it starts itself again as a detached process (no console, a
//! process group of its own, out of the starter's Job where the Job lets
//! it, no handle inherited), which says `ready` (or why not) on a
//! single-use private pipe ([`READY_PIPE`]) once its pipe is bound and its
//! child runs; a detached shim that dies before it says so is seen at once
//! by its process ending, never waited on for ever.

use std::ffi::OsString;
#[cfg(unix)]
use std::io::Read;
use std::io::Write;
#[cfg(unix)]
use std::os::fd::FromRawFd;
use std::path::PathBuf;
use std::time::Duration;

use crate::server::{self, Options, DEFAULT_LINGER, DEFAULT_RING_BYTES};

pub const USAGE: &str = "pill-shim --socket <path> [--ring-bytes N] [--pty] [--cols C --rows R] [--tag T] [--linger-ms N] [--foreground] -- <cmd> <args...>";

struct Args {
    opts: Options,
    foreground: bool,
}

fn parse(args: Vec<OsString>) -> Result<Args, String> {
    let mut socket: Option<PathBuf> = None;
    let mut ring_bytes = DEFAULT_RING_BYTES;
    let mut pty = false;
    let (mut cols, mut rows) = (80u16, 24u16);
    let mut tag = String::new();
    let mut linger = DEFAULT_LINGER;
    let mut foreground = false;
    let mut cmd = Vec::new();
    let mut it = args.into_iter();
    let value = |it: &mut std::vec::IntoIter<OsString>, name: &str| it.next().ok_or_else(|| format!("{name} needs a value"));
    let number = |text: OsString, name: &str| text.to_string_lossy().parse::<u64>().map_err(|_| format!("{name} takes a number"));
    while let Some(arg) = it.next() {
        match arg.to_string_lossy().as_ref() {
            "--socket" => socket = Some(value(&mut it, "--socket")?.into()),
            "--ring-bytes" => ring_bytes = number(value(&mut it, "--ring-bytes")?, "--ring-bytes")? as usize,
            "--pty" => pty = true,
            "--cols" => cols = number(value(&mut it, "--cols")?, "--cols")?.clamp(1, u16::MAX as u64) as u16,
            "--rows" => rows = number(value(&mut it, "--rows")?, "--rows")?.clamp(1, u16::MAX as u64) as u16,
            "--tag" => tag = value(&mut it, "--tag")?.to_string_lossy().into_owned(),
            "--linger-ms" => linger = Duration::from_millis(number(value(&mut it, "--linger-ms")?, "--linger-ms")?),
            "--foreground" => foreground = true,
            "--" => {
                cmd.extend(it.by_ref());
                break;
            }
            other => return Err(format!("unknown argument {other}")),
        }
    }
    let socket = socket.ok_or("--socket is needed")?;
    if cmd.is_empty() {
        return Err("no command after --".into());
    }
    Ok(Args { opts: Options { socket, ring_bytes, pty: pty.then_some((cols, rows)), cmd, tag, linger }, foreground })
}

/// The program. Returns its exit code (the detached shim never returns).
pub fn main(args: impl IntoIterator<Item = OsString>) -> i32 {
    let mut all = args.into_iter();
    let argv0 = all.next().unwrap_or_default();
    let args: Vec<OsString> = all.collect();
    // A detached shim's pipe to say it is ready on: its child never sees it.
    #[cfg(windows)]
    let ready_pipe = std::env::var_os(READY_PIPE).inspect(|_| std::env::remove_var(READY_PIPE));
    // `pill-tool`, by its name or as `pill-shim tool`.
    let as_tool = crate::tool::called_as_tool(&argv0);
    if as_tool || args.first().is_some_and(|a| a == "tool") {
        let words: Vec<String> = args.iter().skip(usize::from(!as_tool)).map(|a| a.to_string_lossy().into_owned()).collect();
        return crate::tool::main(&words);
    }
    if args.first().is_some_and(|a| a == "--version" || a == "-V") {
        println!("pill-shim {}", env!("CARGO_PKG_VERSION"));
        return 0;
    }
    let args = match parse(args) {
        Ok(args) => args,
        Err(why) => {
            eprintln!("pill-shim: {why}\nusage: {USAGE}");
            return 2;
        }
    };
    let mut opts = args.opts;
    if !opts.socket.is_absolute() {
        if let Ok(cwd) = std::env::current_dir() {
            opts.socket = cwd.join(&opts.socket);
        }
    }
    if args.foreground {
        return match server::prepare(opts) {
            Ok(prepared) => {
                println!("ready {} {}", prepared.child_pid(), std::process::id());
                let _ = std::io::stdout().flush();
                server::serve(prepared)
            }
            Err(err) => {
                eprintln!("pill-shim: {err}");
                1
            }
        };
    }
    #[cfg(windows)]
    if let Some(pipe) = ready_pipe {
        return windows::detached(&pipe, opts);
    }
    #[cfg(unix)]
    {
        detach(opts)
    }
    #[cfg(windows)]
    {
        windows::detach(&opts)
    }
}

#[cfg(unix)]
fn detach(opts: Options) -> i32 {
    let mut fds = [0 as libc::c_int; 2];
    // SAFETY: the process has one thread here; fork, setsid, dup2 and the
    // pipe are used as POSIX describes, and the children exit with _exit.
    unsafe {
        if libc::pipe(fds.as_mut_ptr()) != 0 {
            eprintln!("pill-shim: pipe: {}", std::io::Error::last_os_error());
            return 1;
        }
        for fd in fds {
            let flags = libc::fcntl(fd, libc::F_GETFD);
            libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
        }
        let (r, w) = (fds[0], fds[1]);
        match libc::fork() {
            -1 => {
                eprintln!("pill-shim: fork: {}", std::io::Error::last_os_error());
                1
            }
            0 => {
                libc::close(r);
                libc::setsid();
                match libc::fork() {
                    -1 => libc::_exit(1),
                    0 => shim(w, opts),
                    _ => libc::_exit(0),
                }
            }
            first => {
                libc::close(w);
                let mut status = 0;
                libc::waitpid(first, &mut status, 0);
                let mut said = String::new();
                let _ = std::fs::File::from_raw_fd(r).read_to_string(&mut said);
                match said.lines().next() {
                    Some(line) if line.starts_with("ready ") => {
                        println!("{line}");
                        0
                    }
                    Some(line) => {
                        eprintln!("pill-shim: {}", line.trim_start_matches("error: "));
                        1
                    }
                    None => {
                        eprintln!("pill-shim: the shim did not start");
                        1
                    }
                }
            }
        }
    }
}

/// The detached shim.
#[cfg(unix)]
fn shim(w: libc::c_int, opts: Options) -> ! {
    // SAFETY: descriptors this process holds; /dev/null stands in for the
    // standard streams of whoever started it, which it must not keep open.
    unsafe {
        let null = libc::open(c"/dev/null".as_ptr(), libc::O_RDWR);
        if null >= 0 {
            libc::dup2(null, 0);
            libc::dup2(null, 1);
            libc::dup2(null, 2);
            if null > 2 {
                libc::close(null);
            }
        }
    }
    // SAFETY: the write end of the pipe, owned here from now on.
    let mut pipe = unsafe { std::fs::File::from_raw_fd(w) };
    match server::prepare(opts) {
        Ok(prepared) => {
            let _ = writeln!(pipe, "ready {} {}", prepared.child_pid(), std::process::id());
            drop(pipe);
            server::serve(prepared)
        }
        Err(err) => {
            let _ = writeln!(pipe, "error: {err}");
            drop(pipe);
            // SAFETY: ends this process at once.
            unsafe { libc::_exit(1) }
        }
    }
}

/// The arguments a detached shim is started with, written again from
/// what was parsed (never patched in place: a value that looks like a
/// flag, `--tag --socket`, stays a value).
#[cfg_attr(not(windows), allow(dead_code))]
fn detached_args(opts: &Options) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec!["--socket".into(), opts.socket.clone().into_os_string(), "--ring-bytes".into(), opts.ring_bytes.to_string().into()];
    if let Some((cols, rows)) = opts.pty {
        args.extend(["--pty".into(), "--cols".into(), cols.to_string().into(), "--rows".into(), rows.to_string().into()]);
    }
    if !opts.tag.is_empty() {
        args.extend(["--tag".into(), OsString::from(&opts.tag)]);
    }
    args.extend(["--linger-ms".into(), opts.linger.as_millis().to_string().into(), "--".into()]);
    args.extend(opts.cmd.iter().cloned());
    args
}

/// The variable a detached shim on Windows finds its ready pipe in.
#[cfg(windows)]
pub const READY_PIPE: &str = "PILL_SHIM_READY_PIPE";

#[cfg(windows)]
mod windows {
    use std::ffi::OsString;
    use std::io::{BufRead, BufReader, Write};
    use std::time::{Duration, Instant};

    use pill_platform::terminal::windows as term;
    use pill_platform::transport::windows as pipes;
    use pill_platform::transport::Endpoint;

    use super::READY_PIPE;
    use crate::server::{self, Options};

    /// `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW`.
    const DETACHED: u32 = 0x0000_0008 | 0x0000_0200 | 0x0800_0000;
    /// `CREATE_BREAKAWAY_FROM_JOB`.
    const BREAKAWAY: u32 = 0x0100_0000;
    /// `ERROR_ACCESS_DENIED`: a Job that lets nothing break away.
    const ACCESS_DENIED: i32 = 5;
    /// How long the detached shim may take to say it is ready.
    const READY_WAIT: Duration = Duration::from_secs(30);

    /// Starts this program again, detached, with `opts` as its arguments
    /// (no `--foreground`), and says what it said.
    pub(super) fn detach(opts: &Options) -> i32 {
        match start(opts) {
            Ok(line) => {
                println!("{line}");
                let _ = std::io::stdout().flush();
                0
            }
            Err(why) => {
                eprintln!("pill-shim: {why}");
                1
            }
        }
    }

    fn start(opts: &Options) -> Result<String, String> {
        let exe = std::env::current_exe().map_err(|e| format!("its own program: {e}"))?;
        static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        let id = format!("{}-{nanos}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        let ready = pipes::endpoint("shim-ready", &id).map_err(|e| format!("its ready pipe: {e}"))?;
        let listener = pipes::bind(&ready).map_err(|e| format!("its ready pipe: {e}"))?;
        // The socket is absolute by now (the detached shim starts in this
        // folder all the same).
        let args = super::detached_args(opts);
        let add = [(OsString::from(READY_PIPE), ready.as_os_str().to_owned())];
        let spawned = match term::spawn_detached(&exe, &args, DETACHED | BREAKAWAY, &[], &add) {
            Err(err) if err.raw_os_error() == Some(ACCESS_DENIED) => term::spawn_detached(&exe, &args, DETACHED, &[], &add),
            done => done,
        };
        let (process, _pid) = spawned.map_err(|e| format!("it could not start: {e}"))?;
        let deadline = Instant::now() + READY_WAIT;
        loop {
            match listener.accept_timeout(Some(Duration::from_millis(100))) {
                Ok(Some(stream)) => {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                    let mut line = String::new();
                    BufReader::new(stream).read_line(&mut line).map_err(|e| format!("its ready pipe: {e}"))?;
                    let line = line.trim();
                    return match line.strip_prefix("error: ") {
                        Some(why) => Err(why.to_owned()),
                        None if line.starts_with("ready ") => Ok(line.to_owned()),
                        None => Err(format!("the shim said {line:?}, not that it is ready")),
                    };
                }
                Ok(None) => {}
                Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {}
                Err(err) => return Err(format!("its ready pipe: {err}")),
            }
            if let Ok(Some(code)) = term::wait_process(&process, Some(Duration::ZERO)) {
                return Err(format!("the shim did not start (it ended with {code})"));
            }
            if Instant::now() >= deadline {
                return Err("the shim did not say it was ready".into());
            }
        }
    }

    /// The detached shim: prepares, says so on `pipe`, serves.
    pub(super) fn detached(pipe: &std::ffi::OsStr, opts: Options) -> i32 {
        let said = server::prepare(opts);
        let line = match &said {
            Ok(prepared) => format!("ready {} {}\n", prepared.child_pid(), std::process::id()),
            Err(err) => format!("error: {err}\n"),
        };
        if let Ok(mut stream) = pipes::connect(&Endpoint::from(pipe.to_owned()), Duration::from_secs(5)) {
            let _ = stream.write_all(line.as_bytes());
        }
        match said {
            Ok(prepared) => server::serve(prepared),
            Err(_) => 1,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A detached shim's arguments read back as the options they were
    /// written from, whatever the values look like.
    #[test]
    fn detached_args_read_back_as_written() {
        let opts = Options {
            socket: PathBuf::from("/tmp/x/a b.sock"),
            ring_bytes: 4096,
            pty: Some((120, 40)),
            cmd: vec!["prog".into(), "--tag".into(), "--socket".into(), "--".into()],
            tag: "--socket".into(),
            linger: Duration::from_millis(1500),
        };
        let back = parse(detached_args(&opts)).unwrap();
        assert!(!back.foreground);
        let back = back.opts;
        assert_eq!(back.socket, opts.socket);
        assert_eq!((back.ring_bytes, back.pty, back.tag.as_str(), back.linger), (4096, Some((120, 40)), "--socket", Duration::from_millis(1500)));
        assert_eq!(back.cmd, opts.cmd);
        let plain = Options { pty: None, tag: String::new(), ..opts };
        let back = parse(detached_args(&plain)).unwrap().opts;
        assert_eq!((back.pty, back.tag.as_str()), (None, ""));
    }
}
