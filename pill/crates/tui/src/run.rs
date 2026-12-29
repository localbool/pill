//! The screen's loop, and the work it asks for run beside it.

use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;

use crate::app::{data_of, hub_of, App, Copied, Done, Event, Job, Watched};
use crate::host::{Host, What};
use crate::hub::{Hub, Way};
use crate::keys::{Key, Reader};
use crate::term::{self, Read, Screen};
use crate::theme::{self, Theme};
use crate::{join, now_ms, setup, tailscale, Given};

/// Programs that end with this window.
type Window = Arc<Mutex<Vec<Child>>>;

/// The work under way that is seen through before `pill` ends.
#[derive(Default)]
struct Busy {
    count: Mutex<usize>,
    done: Condvar,
    /// Held by what starts the hub again, or turns a way off and on, so two
    /// never do at once: the second begins where the first has ended.
    one: Mutex<()>,
    /// The person has left: a join not yet let in is called off.
    leaving: AtomicBool,
}

/// One piece of it, for as long as it is held: let go of as its thread ends,
/// however it ends.
struct Piece(Arc<Busy>);

impl Busy {
    fn begin(self: &Arc<Self>) -> Piece {
        *self.count.lock().unwrap_or_else(|e| e.into_inner()) += 1;
        Piece(self.clone())
    }

    fn idle(&self) -> bool {
        *self.count.lock().unwrap_or_else(|e| e.into_inner()) == 0
    }

    /// Waits for all of it. Each piece has a time of its own, so this ends.
    fn wait(&self) {
        self.leaving.store(true, Ordering::Release);
        let count = self.count.lock().unwrap_or_else(|e| e.into_inner());
        drop(self.done.wait_while(count, |count| *count > 0).unwrap_or_else(|e| e.into_inner()));
    }
}

impl Drop for Piece {
    fn drop(&mut self) {
        *self.0.count.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
        self.0.done.notify_all();
    }
}

/// This machine and its hub, looked at now.
pub fn look(host: &Host, given: &Given) -> Watched {
    look_after(host, given, None)
}

/// As [`look`], with the services as they were a moment ago: asking systemd
/// takes a program run each time, the hub one line.
fn look_after(host: &Host, given: &Given, services: Option<&Watched>) -> Watched {
    let now = now_ms();
    let (hub_service, node_service, node_connected) = match services {
        Some(was) => (was.hub_service.clone(), was.node_service.clone(), was.node_connected),
        None => {
            let node = host.service(What::Node, now);
            let connected = node.running && node_has_hub(host, &node);
            (host.service(What::Hub, now), node, connected)
        }
    };
    let hub = hub_of(given, host, &hub_service).now();
    Watched { hub, hub_service, node_service, node_connected }
}

/// Whether the node of the service here has its hub, by the last word it
/// wrote of it.
fn node_has_hub(host: &Host, service: &crate::host::Service) -> bool {
    let data = service.written.as_ref().and_then(|w| w.env.get("PILL_NODE_DATA")).map_or_else(|| host.node_data(), Into::into);
    let log = host.log(What::Node, &data, 400);
    let last = log.iter().rev().find_map(|line| {
        let line = &line[line.find("hub: ")?..];
        if line.starts_with("hub: connected") {
            return Some(true);
        }
        ["hub: not connected", "hub: received close frame", "hub: the line ended", "hub: the line is torn down"].iter().any(|lost| line.starts_with(lost)).then_some(false)
    });
    // One that has been up so long that it scrolled off has said nothing
    // since: it is as it was.
    last.unwrap_or(true)
}

/// Why the machine is looked at before its time.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Poke {
    /// The hub said something changed.
    Hub,
    /// Work was done here, to the services perhaps.
    Work,
}

/// A hub at work says something many times a second: it is looked at no more
/// often than this for that.
const LOOKS_APART: Duration = Duration::from_millis(300);
const SERVICES_EVERY: Duration = Duration::from_secs(2);

/// Looks at the machine again and again, sooner when told to.
#[derive(Default)]
struct Watch {
    every_ms: AtomicU64,
    /// The folder the hub is looked for in, once one is known: `Given::data`
    /// as the screens have it now.
    data: Mutex<Option<PathBuf>>,
    poked: Mutex<Option<Poke>>,
    bell: Condvar,
    gone: AtomicBool,
    /// A line that says each change is open.
    following: AtomicBool,
}

impl Watch {
    fn poke(&self, why: Poke) {
        let mut poked = self.poked.lock().unwrap_or_else(|e| e.into_inner());
        *poked = (*poked).max(Some(why));
        drop(poked);
        self.bell.notify_all();
    }

    /// Has the hub looked for in `data`, and at once where that is news.
    fn look_in(&self, data: &Option<PathBuf>) {
        let mut now = self.data.lock().unwrap_or_else(|e| e.into_inner());
        if *now != *data {
            now.clone_from(data);
            drop(now);
            self.poke(Poke::Work);
        }
    }

    fn run(self: Arc<Self>, host: Host, mut given: Given, to: Sender<Event>) {
        let mut followed: Option<Instant> = None;
        let mut last: Option<(Instant, Watched)> = None;
        let mut why = None;
        while !self.gone.load(Ordering::Acquire) {
            given.data.clone_from(&self.data.lock().unwrap_or_else(|e| e.into_inner()));
            let fresh = last.as_ref().filter(|(at, _)| at.elapsed() < SERVICES_EVERY && why != Some(Poke::Work)).map(|(_, was)| was);
            let services_at = last.as_ref().filter(|_| fresh.is_some()).map_or_else(Instant::now, |(at, _)| *at);
            let watched = look_after(&host, &given, fresh);
            last = Some((services_at, watched.clone()));
            let up = watched.hub.is_ok();
            let hub = hub_of(&given, &host, &watched.hub_service);
            if to.send(Event::Watched(Box::new(watched))).is_err() {
                return;
            }
            // Told of each change as well, so a device that waits is shown
            // at once. A line that ends is taken up again.
            if up && followed.is_none_or(|at| at.elapsed() > Duration::from_secs(5)) && !self.following.swap(true, Ordering::AcqRel) {
                followed = Some(Instant::now());
                let watch = self.clone();
                std::thread::spawn(move || {
                    let _ = hub.follow(|| {
                        watch.poke(Poke::Hub);
                        !watch.gone.load(Ordering::Acquire)
                    });
                    watch.following.store(false, Ordering::Release);
                });
            }
            let every = Duration::from_millis(self.every_ms.load(Ordering::Acquire).max(100));
            let began = Instant::now();
            let poked = self.poked.lock().unwrap_or_else(|e| e.into_inner());
            let (mut poked, _) = self.bell.wait_timeout_while(poked, every, |poked| poked.is_none()).unwrap_or_else(|e| e.into_inner());
            why = poked.take();
            drop(poked);
            if why == Some(Poke::Hub) {
                std::thread::sleep(LOOKS_APART.saturating_sub(began.elapsed()));
            }
        }
    }
}

struct Worker {
    host: Host,
    given: Given,
    window: Window,
    busy: Arc<Busy>,
    to: Sender<Event>,
}

impl Worker {
    fn hub(&self) -> Hub {
        hub_of(&self.given, &self.host, &self.host.service(What::Hub, 0))
    }

    /// Does a job, on a thread of its own.
    fn run(self, job: Job) {
        let done = |done: Done| drop(self.to.send(Event::Done(done)));
        let keep = |child: Child| self.window.lock().unwrap_or_else(|e| e.into_inner()).push(child);
        let one = matches!(job, Job::SetUp { .. } | Job::Machines | Job::Mode { .. } | Job::Act(What::Hub, _) | Job::Turn { .. });
        let _one = one.then(|| self.busy.one.lock().unwrap_or_else(|e| e.into_inner()));
        let port = || self.hub().status().ok().and_then(|status| status["clients_address"].as_str()?.rsplit_once(':')?.1.parse().ok()).unwrap_or(7420);
        match job {
            Job::SetUp { form, sure, unheard } => {
                let stops = |agents| {
                    if !sure {
                        done(Done::SetUp(setup::Said::Stops(agents)));
                    }
                    sure
                };
                setup::provision(&self.host, &form, unheard, &|said| done(Done::SetUp(said)), &stops, &keep);
            }
            Job::Linger => done(Done::Lingers(self.host.lingers() == Some(true))),
            Job::Link { via, replaces, ask } => {
                let made = setup::pair_link(&self.hub(), via, replaces.as_deref()).map_err(|why| why.said());
                done(Done::Link { ask, made });
            }
            Job::Revoke(enrollment) => drop(self.hub().revoke(&enrollment)),
            Job::Answer { request, approve } => {
                let result = self.hub().answer(&request, approve).map_err(|why| why.said());
                done(Done::Answered { request, approve, result });
            }
            Job::Turn { way, on, again } => {
                let hub = self.hub();
                let set = |on: bool| {
                    hub.set_connection(match way {
                        Way::Relay => json!({ "relay": on }),
                        Way::Tailscale => json!({ "tailscale": on }),
                        // An address is on by being there.
                        _ => json!({ "custom": "" }),
                    })
                };
                let result = if again { set(false).and_then(|()| set(on)) } else { set(on) };
                done(Done::Turned(result.map_err(|why| why.said())));
            }
            Job::Custom(url) => done(Done::Custom(self.hub().set_connection(json!({ "custom": url })).map_err(|why| why.said()))),
            Job::AskAddress(url) => {
                let answers = setup::ask_address(&url);
                done(Done::Address { url, answers });
            }
            Job::Tailscale => done(Done::Tailscale(tailscale::look(port()))),
            Job::Serve => {
                let state = tailscale::serve(port());
                if matches!(state, tailscale::Tailscale::Serving(_)) {
                    let _ = self.hub().refresh();
                }
                done(Done::Tailscale(state));
            }
            Job::Refresh => done(Done::Refreshed(self.hub().refresh().map(drop))),
            Job::Machines => done(Done::Machines(setup::open_to_machines(&self.host, &self.hub()))),
            Job::Agents => {
                let hub = self.hub();
                let here = hub.now().and_then(|now| hub.agents_here(now.local_node.as_deref()));
                done(Done::Agents(here.ok()));
            }
            Job::Mode { only } => done(Done::Mode(setup::set_mode(&self.host, &self.hub(), only))),
            Job::Act(what, act) => {
                let result = setup::act(&self.host, what, act);
                done(Done::Acted(what, act, result));
            }
            Job::Log { what, data } => {
                let service = self.host.service(what, 0);
                let data = match what {
                    What::Hub if data.is_some() => data.unwrap_or_default(),
                    What::Hub => data_of(&self.given, &self.host, &service),
                    What::Node => service.written.as_ref().and_then(|w| w.env.get("PILL_NODE_DATA")).map_or_else(|| self.host.node_data(), Into::into),
                };
                done(Done::Log(self.host.log(what, &data, 500)));
            }
            Job::Join(join) => {
                let result = join::join(&self.host, &join, &self.busy.leaving, &|step| done(Done::JoinStep(step)), &keep);
                done(Done::Joined(result));
            }
            // Put on the clipboard by the loop, which has the terminal.
            Job::Copy(_) => {}
        }
    }
}

/// Puts `text` on this machine's clipboard: whether a program took it.
fn copy_here(text: &str) -> bool {
    let var = |name: &str| std::env::var_os(name).is_some_and(|v| !v.is_empty());
    let programs: &[(&str, &[&str])] = if var("SSH_CONNECTION") || var("SSH_TTY") {
        return false;
    } else if cfg!(target_os = "macos") {
        &[("pbcopy", &[])]
    } else if var("WAYLAND_DISPLAY") {
        &[("wl-copy", &[])]
    } else if var("DISPLAY") {
        &[("xclip", &["-selection", "clipboard"])]
    } else {
        return false;
    };
    programs.iter().any(|(program, args)| {
        let Some(program) = tailscale::found(program) else { return false };
        let Ok(mut child) = Command::new(program).args(*args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else { return false };
        let wrote = child.stdin.take().is_some_and(|mut input| input.write_all(text.as_bytes()).is_ok());
        wrote && tailscale::ended(&mut child, Instant::now() + Duration::from_secs(2))
    })
}

/// The screens, from the first to the last. What is said on the way out.
pub fn run(host: Host, given: Given) -> Result<Vec<String>, String> {
    let manager = host.manager();
    let watched = look(&host, &given);
    Screen::raw().map_err(|err| format!("this terminal can't be drawn on: {err}"))?;
    let mut theme = Theme::of_env(&theme::Env(&|name| std::env::var(name).ok()));
    let mut early = Vec::new();
    if theme.depth != theme::Depth::None {
        let answer = theme::ask(Duration::from_millis(200));
        theme.told(&answer);
        // Keys pressed meanwhile are among it.
        early = answer;
    }
    let mut screen = Screen::open().map_err(|err| {
        term::leave();
        err.to_string()
    })?;
    let (to, events) = mpsc::channel::<Event>();
    let window: Window = Window::default();
    let busy = Arc::new(Busy::default());
    let watch = Arc::new(Watch::default());
    let mut app = App::new(host.clone(), given.clone(), manager, watched, now_ms());
    app.begin();
    watch.look_in(&app.given.data);
    watch.every_ms.store(app.watch_every_ms(), Ordering::Release);
    std::thread::spawn({
        let (watch, host, given, to) = (watch.clone(), host.clone(), given.clone(), to.clone());
        move || watch.run(host, given, to)
    });
    std::thread::spawn({
        let to = to.clone();
        move || type_in(&early, &to)
    });
    let ended = show(&mut app, &mut screen, &theme, &events, &to, &watch, &window, &busy);
    watch.gone.store(true, Ordering::Release);
    drop(screen);
    // Nothing is left half done: a node stopped to join again, a hub between
    // two modes. A second Ctrl-C does not cut it short.
    if !busy.idle() {
        crate::say("Finishing");
    }
    busy.wait();
    let hub = hub_of(&app.given, &host, &app.watched.hub_service);
    let mut unused: Vec<String> = app.unused_link().into_iter().collect();
    // What was done after the last frame.
    for event in events.try_iter() {
        match event {
            Event::Done(Done::Link { made: Ok(link), .. }) => unused.push(link.enrollment),
            Event::Done(Done::SetUp(setup::Said::Warned(warning))) => app.warned = Some(warning),
            _ => {}
        }
    }
    for enrollment in unused {
        let _ = hub.revoke(&enrollment);
    }
    for child in window.lock().unwrap_or_else(|e| e.into_inner()).drain(..) {
        crate::say("Stopping");
        join::end(child);
    }
    if let Some(warning) = &app.warned {
        crate::say(&format!("Warning: {warning}"));
    }
    ended.map_err(|err| err.to_string())?;
    if app.first_time && app.now().is_some() {
        let service = &app.watched.hub_service;
        let data = data_of(&app.given, &host, service);
        // It ended with this window, and `pill` alone would not find it: no
        // service says where it is.
        if service.written.is_none() && data != data_of(&given, &host, service) {
            let data = crate::text::clean(&data.display().to_string());
            return Ok(vec![format!("  pill setup --data {}    Start it again", crate::text::shell_word(&data))]);
        }
        return Ok(vec!["  pill                 Dashboard".into(), "  pill pair            Pair a device".into()]);
    }
    Ok(Vec::new())
}

/// Reads the keys, and says each.
fn type_in(early: &[u8], to: &Sender<Event>) {
    let mut reader = Reader::default();
    let say = |keys: Vec<Key>| keys.into_iter().all(|key| to.send(Event::Key(key)).is_ok());
    if !say(reader.take(early)) {
        return;
    }
    loop {
        // An `ESC` that nothing follows for a moment is the key itself.
        let within = Duration::from_millis(if reader.waits() { 60 } else { 1000 });
        let keys = match term::read(within) {
            Read::Some(bytes) => reader.take(&bytes),
            Read::Nothing => reader.settle(),
            Read::Closed => {
                let _ = to.send(Event::Key(Key::CtrlC));
                return;
            }
        };
        if !say(keys) {
            return;
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn show(app: &mut App, screen: &mut Screen, theme: &Theme, events: &Receiver<Event>, to: &Sender<Event>, watch: &Arc<Watch>, window: &Window, busy: &Arc<Busy>) -> std::io::Result<()> {
    let began = Instant::now();
    let clock = |app: &mut App| {
        app.tick = began.elapsed().as_millis() as u64;
        app.wall = now_ms();
    };
    loop {
        screen.draw(theme, |buf| app.draw(buf, theme))?;
        // Written, and so in sight, however long the terminal took over it.
        clock(app);
        app.drawn();
        // Woken by a key or by news, ten times a second for the clock, and
        // oftener for the little that moves.
        let first = events.recv_timeout(Duration::from_millis(app.next_frame_ms(theme)));
        clock(app);
        app.in_window = !window.lock().unwrap_or_else(|e| e.into_inner()).is_empty();
        for event in first.into_iter().chain(events.try_iter()) {
            let suspends = matches!(event, Event::Key(Key::Suspend));
            app.on(event);
            if suspends || term::suspended() {
                screen.suspend()?;
            }
        }
        app.on(Event::Tick);
        watch.look_in(&app.given.data);
        if term::suspended() {
            screen.suspend()?;
        }
        for job in std::mem::take(&mut app.jobs) {
            if let Job::Copy(text) = job {
                let copied = if copy_here(&text) {
                    Copied::Here
                } else {
                    screen.clipboard(&text);
                    Copied::Terminal
                };
                let _ = to.send(Event::Done(Done::Copied(copied)));
                continue;
            }
            let worker = Worker { host: app.host.clone(), given: app.given.clone(), window: window.clone(), busy: busy.clone(), to: to.clone() };
            let watch = watch.clone();
            let piece = job.is_seen_through().then(|| busy.begin());
            std::thread::spawn(move || {
                worker.run(job);
                drop(piece);
                // What it did is looked at at once.
                watch.poke(Poke::Work);
            });
        }
        watch.every_ms.store(app.watch_every_ms(), Ordering::Release);
        if std::mem::take(&mut app.bell) {
            screen.bell();
        }
        if app.quit || term::stopped() {
            return Ok(());
        }
    }
}
