//! `pill-gateway`: the gateway for model requests, run as its own process.
//!
//! ```text
//! pill-gateway <setup.json>          run until told to stop
//! pill-gateway --check <setup.json>  read the file, check the waits, and say
//!                                    what a caller's waits must be
//! ```
//!
//! When it is listening it prints one line to standard output: the
//! addresses it took and how many files it may hold open, as JSON. It
//! stops on the terminate or interrupt signal, after writing out what it
//! has recorded. Sent the drain signal (`SIGUSR2`, [`DRAIN_SIGNAL`]) it goes
//! on serving, and stops the same way once no request is under way and
//! every answer is in its caller's connection: a hub that puts a new build
//! of it in place has it make way for that build without cutting an
//! answer. Linked, it stops only while a hub is there to start that build;
//! with none it goes on serving what it knows. Terminate or interrupt while
//! it drains stop it at once.
//!
//! A setup with a `link` is the gateway as a hub starts it: accounts,
//! threads, secrets and bindings come over the link, records and reports
//! go back over it, and the program keeps no file of its own.

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use pill_gateway::link::GatewayLink;
#[cfg(unix)]
use pill_gateway::link::DRAIN_SIGNAL;
use pill_gateway::standalone::{raise_file_limit, Setup};
use pill_gateway::Gateway;

/// How often the bindings are written out, if any changed.
const SAVE_EVERY: Duration = Duration::from_millis(100);
/// How often a draining gateway looks whether a request is under way.
const IDLE_EVERY: Duration = Duration::from_millis(100);

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let (check, path) = match (args.next(), args.next()) {
        (Some(flag), Some(path)) if flag == "--check" => (true, PathBuf::from(path)),
        (Some(path), None) if !path.starts_with('-') => (false, PathBuf::from(path)),
        _ => {
            eprintln!("usage: pill-gateway [--check] <setup.json>");
            return ExitCode::from(2);
        }
    };
    match run(check, &path) {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("pill-gateway: {why}");
            ExitCode::from(1)
        }
    }
}

/// The line said on stdout once the gateway listens. An optional address
/// that could not be had is said there too; with none, the line is as it
/// always was.
fn startup_line(gateway: &Gateway, files: impl serde::Serialize, link: bool) -> serde_json::Value {
    let mut said = serde_json::json!({ "listen": gateway.addrs(), "live": gateway.live_addr(), "files": files });
    if link {
        said["link"] = serde_json::json!(true);
    }
    if !gateway.failed_optional().is_empty() {
        said["failed_optional"] = serde_json::json!(gateway.failed_optional());
    }
    said
}

fn run(check: bool, path: &Path) -> Result<(), String> {
    let setup = Setup::read(path)?;
    setup.gateway.waits.check()?;
    if check {
        let callers = setup.gateway.waits.for_callers();
        println!(
            "{}",
            serde_json::json!({ "ok": true, "caller_waits": callers })
        );
        return Ok(());
    }
    let files = raise_file_limit();
    // Before the link says hello: the hello says it drains, and a drain
    // signal that came before its handler would end the process at once.
    let mut signals = Signals::install()?;
    if let Some(link) = setup.link.clone() {
        // Everything comes from the hub: the gateway does not listen until
        // the hub has welcomed it.
        let link = GatewayLink::connect(link)?;
        let gateway = Gateway::start_linked(setup.gateway.clone(), link)?;
        println!("{}", startup_line(&gateway, files, true));
        signals.wait(&gateway)?;
        gateway.stop();
        return Ok(());
    }
    let (hub, accounts) = setup.hub()?;
    let gateway = Gateway::start(setup.gateway.clone(), hub)?;
    println!("{}", startup_line(&gateway, files, false));

    // The bindings are written from this thread, never from a request.
    let stopping = Arc::new(AtomicBool::new(false));
    let saver = {
        let (stopping, accounts) = (stopping.clone(), accounts.clone());
        std::thread::Builder::new()
            .name("pill-gw-state".into())
            .spawn(move || {
                let mut told = false;
                while !stopping.load(Ordering::Relaxed) {
                    std::thread::sleep(SAVE_EVERY);
                    if let Err(why) = accounts.save_if_changed() {
                        if !std::mem::replace(&mut told, true) {
                            eprintln!("pill-gateway: {why}");
                        }
                    }
                }
            })
            .map_err(|e| e.to_string())?
    };

    signals.wait(&gateway)?;
    stopping.store(true, Ordering::Relaxed);
    let _ = saver.join();
    gateway.stop();
    accounts.save_if_changed()
}

/// The signals that stop the gateway, taken from the start and held until it
/// has stopped.
///
/// On Windows a console event's listener only counts while it is held: with
/// none for an event, Windows ends the process there and then (0xC000013A).
/// So there they are never let go of: a stop asked again while the gateway
/// still writes out what it recorded, up to the process's last moment, does
/// not cut it short, as a second SIGTERM does not on Unix.
struct Signals {
    runtime: tokio::runtime::Runtime,
    terminate: Terminate,
    interrupt: Interrupt,
    drain: Drain,
}

#[cfg(unix)]
type Terminate = tokio::signal::unix::Signal;
#[cfg(unix)]
type Interrupt = tokio::signal::unix::Signal;
#[cfg(unix)]
type Drain = tokio::signal::unix::Signal;

/// On Windows the console's break, close and shutdown events terminate
/// it: each stops it at once, as SIGTERM does on Unix.
#[cfg(windows)]
type Terminate = &'static mut ConsoleStop;

#[cfg(windows)]
struct ConsoleStop {
    brk: tokio::signal::windows::CtrlBreak,
    close: tokio::signal::windows::CtrlClose,
    shutdown: tokio::signal::windows::CtrlShutdown,
}

#[cfg(windows)]
impl ConsoleStop {
    async fn recv(&mut self) -> Option<()> {
        tokio::select! {
            got = self.brk.recv() => got,
            got = self.close.recv() => got,
            got = self.shutdown.recv() => got,
        }
    }
}

/// Ctrl-C interrupts it, as SIGINT does on Unix.
#[cfg(windows)]
type Interrupt = &'static mut tokio::signal::windows::CtrlC;

/// Windows has no drain signal (the hub's link is told it does not drain:
/// [`pill_gateway::link::FEATURES`]): nothing ever comes.
#[cfg(windows)]
struct Drain;

#[cfg(windows)]
impl Drain {
    async fn recv(&mut self) -> Option<()> {
        std::future::pending().await
    }
}

impl Signals {
    #[cfg(unix)]
    fn install() -> Result<Signals, String> {
        use tokio::signal::unix::{signal, SignalKind};
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        // Each handler is in place from here on: what comes before `wait`
        // is kept for it.
        let entered = runtime.enter();
        let terminate = signal(SignalKind::terminate()).map_err(|e| e.to_string())?;
        let interrupt = signal(SignalKind::interrupt()).map_err(|e| e.to_string())?;
        let drain = signal(SignalKind::from_raw(DRAIN_SIGNAL)).map_err(|e| e.to_string())?;
        drop(entered);
        Ok(Signals {
            runtime,
            terminate,
            interrupt,
            drain,
        })
    }

    #[cfg(windows)]
    fn install() -> Result<Signals, String> {
        use tokio::signal::windows::{ctrl_break, ctrl_c, ctrl_close, ctrl_shutdown};
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        // Each handler is in place from here on: what comes before `wait`
        // is kept for it.
        let entered = runtime.enter();
        let terminate = ConsoleStop {
            brk: ctrl_break().map_err(|e| e.to_string())?,
            close: ctrl_close().map_err(|e| e.to_string())?,
            shutdown: ctrl_shutdown().map_err(|e| e.to_string())?,
        };
        let interrupt = ctrl_c().map_err(|e| e.to_string())?;
        drop(entered);
        Ok(Signals {
            runtime,
            // The listeners alone are leaked, never the runtime.
            terminate: Box::leak(Box::new(terminate)),
            interrupt: Box::leak(Box::new(interrupt)),
            drain: Drain,
        })
    }

    /// Waits until the process is told to stop: at once, on terminate or
    /// interrupt; or, told to drain, once no request is under way.
    fn wait(&mut self, gateway: &Gateway) -> Result<(), String> {
        let Signals {
            runtime,
            terminate,
            interrupt,
            drain,
        } = self;
        runtime.block_on(async {
            let mut draining = false;
            // The requests begun when it was last seen with none under way:
            // two looks in a row with none, and none begun between, is idle.
            let mut quiet: Option<u64> = None;
            loop {
                tokio::select! {
                    _ = terminate.recv() => return Ok(()),
                    _ = interrupt.recv() => return Ok(()),
                    _ = drain.recv(), if !draining => {
                        draining = true;
                        eprintln!("pill-gateway: told to drain: it stops once no request is under way");
                    }
                    _ = tokio::time::sleep(IDLE_EVERY), if draining => {
                        let now = gateway.snapshot();
                        // Nothing under way: no request, no answer being
                        // carried or still queued for its caller, nothing
                        // held. And, linked, a hub is there to start the
                        // gateway that takes over: with none (it went away,
                        // or a watchdog holds with no hub) this one goes on
                        // serving what it knows.
                        let idle = now.in_flight == 0
                            && now.answers_under_way == 0
                            && now.held_now == 0
                            && now.link.as_ref().is_none_or(|link| link.up);
                        match (idle, quiet) {
                            (true, Some(begun)) if begun == now.requests => {
                                eprintln!("pill-gateway: drained: no request is under way; stopping");
                                return Ok(());
                            }
                            (true, _) => quiet = Some(now.requests),
                            (false, _) => quiet = None,
                        }
                    }
                }
            }
        })
    }
}

#[cfg(all(test, windows))]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    use windows_sys::Win32::System::Console::{
        GenerateConsoleCtrlEvent, GetConsoleProcessList, CTRL_BREAK_EVENT,
    };
    use windows_sys::Win32::System::Threading::CREATE_NEW_PROCESS_GROUP;

    use super::*;

    /// The other side of [`a_stop_asked_again_while_it_stops_never_cuts_it_short`],
    /// run by it alone: a gateway that stops as [`run`] does, but slowly. At
    /// each stage it waits to hear that it was told again, and gives that
    /// event time to come.
    #[test]
    #[ignore = "started by the test of a stop asked again, as a process of its own"]
    fn stops_slowly_once_told() {
        let told_again = |stage: &str| {
            eprintln!("{stage}");
            std::io::stdin().read_line(&mut String::new()).unwrap();
            std::thread::sleep(Duration::from_secs(1));
        };
        let setup: Setup = serde_json::from_value(serde_json::json!({
            "gateway": { "listen": ["127.0.0.1:0"], "workers": 1 },
            "accounts": [],
            "threads": [],
        }))
        .unwrap();
        let mut signals = Signals::install().unwrap();
        let (hub, accounts) = setup.hub().unwrap();
        let gateway = Gateway::start(setup.gateway.clone(), hub).unwrap();
        eprintln!("waiting to be told");
        signals.wait(&gateway).unwrap();
        told_again("stopping");
        gateway.stop();
        accounts.save_if_changed().unwrap();
        // Nor once `run` has returned, while the process still ends.
        drop(signals);
        told_again("let go");
        eprintln!("saved");
    }

    /// CTRL_BREAK_EVENT, what a hub stops its gateway with, sent again while
    /// the gateway is still stopping, never has Windows end it (0xC000013A)
    /// before it has written out what it recorded. A process of its own is
    /// told, as this one runs others.
    #[test]
    fn a_stop_asked_again_while_it_stops_never_cuts_it_short() {
        // SAFETY: one id is written at most, into the one there is room for.
        if unsafe { GetConsoleProcessList(&mut 0, 1) } == 0 {
            eprintln!("skipped: no console, so no console event can be sent");
            return;
        }
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "tests::stops_slowly_once_told",
                "--ignored",
                "--nocapture",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NEW_PROCESS_GROUP)
            .spawn()
            .unwrap();
        let pid = child.id();
        let mut answers = child.stdin.take().unwrap();
        let mut said = BufReader::new(child.stderr.take().unwrap()).lines();
        let mut hear = |word: &str| {
            let heard = said.by_ref().map_while(Result::ok).any(|line| line == word);
            assert!(heard, "it ended before it said `{word}`");
        };
        let tell = || {
            // SAFETY: an event to the group the child started above leads.
            let sent = unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid) };
            assert_ne!(sent, 0, "{}", std::io::Error::last_os_error());
        };
        hear("waiting to be told");
        tell();
        for stage in ["stopping", "let go"] {
            hear(stage);
            tell();
            writeln!(answers).unwrap();
        }
        hear("saved");
        let ended = child.wait().unwrap();
        assert_eq!(ended.code(), Some(0), "{ended:?}");
    }
}
