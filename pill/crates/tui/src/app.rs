//! What is on the screen and what each key does to it. Nothing here waits
//! or touches the machine: work is asked for as a [`Job`], run elsewhere
//! (`run`), and what came of it is handed back as a [`Done`].

use std::path::PathBuf;

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;

use crate::host::{Act, Host, Service, What};
use crate::hub::{Error, Hub, Link, Now, Way};
use crate::join;
use crate::keys::Key;
use crate::screens::{advanced, connection, home, join as joining, pair, service, start};
use crate::setup::{self, Answers, Form, Machines};
use crate::tailscale::Tailscale;
use crate::theme::{Theme, Tone};
use crate::ui::{Beside, Canvas};

/// How long an answer to a waiting device is not taken after it appears or
/// comes first: a key on its way to something else must not let it in.
pub const GUARD_MS: u64 = 500;
/// How long a new screen takes to come out of the ground.
const ARRIVES_MS: u64 = 180;
/// From how many rows a window has one free at its top and bottom: nearly
/// empty, it is no place for a bar and a footer on its very edges.
const TALL: u16 = 34;
/// How often the capsule blinks, and for how long.
const BLINKS_EVERY_MS: u64 = 7000;
const BLINKS_MS: u64 = 120;
/// How often what moves is drawn, and what does not.
const FRAME_MS: u64 = 33;
const IDLE_MS: u64 = 100;

/// Work to be done off the screen's thread.
#[derive(Clone, Debug, PartialEq)]
pub enum Job {
    /// `sure`: agents at work here may be stopped by it. `unheard`: as the
    /// app's.
    SetUp { form: Form, sure: bool, unheard: bool },
    Linger,
    /// `ask`: which of the links asked for it is, told with the link, so one
    /// that comes when no screen waits for it any more is known and ended.
    Link { via: Way, replaces: Option<String>, ask: u64 },
    Revoke(String),
    Answer { request: String, approve: bool },
    /// Turns a way on or off; `again` turns one that is on off first.
    Turn { way: Way, on: bool, again: bool },
    Custom(String),
    AskAddress(String),
    Tailscale,
    Serve,
    /// Has the hub look at how it is reached again.
    Refresh,
    /// Has machines on the tailnet join this hub.
    Machines,
    Agents,
    Mode { only: bool },
    Act(What, Act),
    /// `data`: a folder of the hub's other than the one it is looked for in.
    Log { what: What, data: Option<PathBuf> },
    Join(join::Join),
    Copy(String),
}

impl Job {
    /// Whether it is seen through before `pill` ends: work that would leave
    /// a service stopped, a change half made or a link behind.
    pub fn is_seen_through(&self) -> bool {
        !matches!(self, Job::Log { .. } | Job::Tailscale | Job::AskAddress(_) | Job::Refresh | Job::Agents | Job::Linger | Job::Copy(_) | Job::Serve)
    }
}

/// Where a copy went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Copied {
    /// This machine's clipboard: a program said so.
    Here,
    /// The terminal's, which never answers.
    Terminal,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Done {
    SetUp(setup::Said),
    Lingers(bool),
    Link { ask: u64, made: Result<Link, String> },
    Answered { request: String, approve: bool, result: Result<(), String> },
    Turned(Result<(), String>),
    Custom(Result<(), String>),
    Address { url: String, answers: Answers },
    Tailscale(Tailscale),
    Refreshed(Result<(), Error>),
    Machines(Machines),
    /// How many agents run on the hub's machine; none, if it can't be told.
    Agents(Option<usize>),
    Mode(Result<(), String>),
    Acted(What, Act, Result<(), String>),
    Log(Vec<String>),
    JoinStep(join::Step),
    /// Whether it goes on after a logout, once joined.
    Joined(Result<bool, (join::Step, join::Failed)>),
    Copied(Copied),
}

/// This machine and its hub, looked at a moment ago.
#[derive(Clone, Debug, PartialEq)]
pub struct Watched {
    pub hub: Result<Now, Error>,
    pub hub_service: Service,
    pub node_service: Service,
    /// The node of a service here has its hub.
    pub node_connected: bool,
}

pub enum Event {
    Key(Key),
    Tick,
    Watched(Box<Watched>),
    Done(Done),
}

pub enum Screen {
    /// Taken out while it is being told something.
    None,
    Welcome(start::Welcome),
    Starting(start::Starting),
    Advanced(advanced::Advanced),
    Connection(connection::Connection),
    Pair(pair::Pair),
    Home(home::Home),
    Service(service::View),
    Join(joining::Form),
    Joining(joining::Joining),
}

pub struct App {
    pub host: Host,
    pub given: crate::Given,
    /// systemd or launchd is here to run a service.
    pub manager: bool,
    /// Milliseconds since the start, which only ever go up.
    pub tick: u64,
    /// The time of day, in Unix milliseconds.
    pub wall: i64,
    pub watched: Watched,
    /// The hub, or the node, runs in this window alone.
    pub in_window: bool,
    pub screen: Screen,
    pub jobs: Vec<Job>,
    pub bell: bool,
    pub quit: bool,
    /// Requests answered here, which a look begun before that still lists.
    answered: Vec<String>,
    /// How many links were asked for.
    pub links: u64,
    /// The hub is looking at how it is reached: one look can take it half a
    /// minute, and a second would only wait behind it.
    pub refreshing: bool,
    /// The hub is being told to take machines on the tailnet, which starts it
    /// again: asked for once, whatever screen is on.
    pub opening: bool,
    /// Set up for the first time in this run: quitting says how to be back.
    pub first_time: bool,
    /// What setting up warned of, said once the screens are gone: it stays in
    /// the terminal then.
    pub warned: Option<String>,
    /// The folders a hub was set up in for the first time, in this run: a
    /// workspace in one is this run's own, from a start that failed.
    pub begun: Vec<PathBuf>,
    /// The hub last started in this window is not up yet: until one answers,
    /// no agent is at work here.
    pub unheard: bool,
    /// When the screen shown came, while it is still arriving.
    arrived: Option<u64>,
    scene: Scene,
    /// When the capsule last had a reason of its own to blink.
    pub blinked: Option<u64>,
}

/// What is on the screen, as a person tells one from another: a screen's
/// number, and which of its faces. One that only changes stays the same.
pub type Scene = (u8, u8);

impl App {
    pub fn new(host: Host, given: crate::Given, manager: bool, watched: Watched, wall: i64) -> App {
        App { host, given, manager, tick: 0, wall, watched, in_window: false, screen: Screen::None, jobs: Vec::new(), bell: false, quit: false, answered: Vec::new(), links: 0, refreshing: false, opening: false, first_time: false, warned: None, begun: Vec::new(), unheard: false, arrived: None, scene: (0, 0), blinked: None }
    }

    /// The hub as it is, while it answers.
    pub fn now(&self) -> Option<&Now> {
        self.watched.hub.as_ref().ok()
    }

    /// Where this machine's hub keeps its data.
    pub fn data(&self) -> PathBuf {
        data_of(&self.given, &self.host, &self.watched.hub_service)
    }

    /// Whether there is a hub here: its service, or a workspace.
    pub fn has_hub(&self) -> bool {
        self.now().is_some() || self.watched.hub_service.written.is_some() || std::fs::symlink_metadata(self.data().join("record.db")).is_ok()
    }

    pub fn has_node(&self) -> bool {
        self.watched.node_service.written.is_some()
    }

    /// Whether the hub runs with no node beside it.
    pub fn hub_only(&self) -> bool {
        if let Some(node) = self.watched.hub_service.written.as_ref().and_then(|w| w.env.get("PILL_HUB_LOCAL_NODE")) {
            return node == "off";
        }
        self.now().is_some_and(|now| !now.machines.iter().any(|m| m.here && m.held.is_none()))
    }

    pub fn mode_name(&self) -> &'static str {
        if self.hub_only() { "Hub only" } else { "Hub + Node" }
    }

    // ----------------------------------------------------------- the screens

    pub fn go(&mut self, screen: Screen) {
        self.screen = screen;
    }

    /// Home, or Welcome where there is nothing to be home to.
    pub fn go_home(&mut self) {
        self.screen = if self.has_hub() || self.has_node() || self.in_window { Screen::Home(home::Home::default()) } else { Screen::Welcome(start::Welcome::new(self)) };
    }

    /// Setting up a hub: one key, where there is none yet.
    pub fn go_setup(&mut self) {
        if self.has_hub() { self.go_advanced() } else { self.screen = Screen::Welcome(start::Welcome::new(self)) }
    }

    pub fn go_advanced(&mut self) {
        self.screen = Screen::Advanced(advanced::Advanced::new(self));
    }

    /// Asks for a pairing link: which one it is.
    pub fn ask_link(&mut self, via: Way, replaces: Option<String>) -> u64 {
        self.links += 1;
        self.jobs.push(Job::Link { via, replaces, ask: self.links });
        self.links
    }

    /// The screen as it is was shown just now: a key that answers what is on
    /// it counts from here, and not from when it was heard of.
    pub fn drawn(&mut self) {
        let tick = self.tick;
        match &mut self.screen {
            Screen::Pair(pair) => pair.drawn(tick),
            Screen::Home(home) => home.drawn(tick),
            Screen::Welcome(welcome) => welcome.drawn(tick),
            Screen::Advanced(advanced) => advanced.drawn(tick),
            _ => {}
        }
    }

    /// Pairs a device through `via` (or the way in use): Connection first
    /// where that way is not ready, so a code is never shown that would not
    /// work.
    pub fn go_pair(&mut self, via: Option<Way>) {
        let ready = self.now().and_then(|now| match via {
            Some(way) => now.ready(way).then_some(way),
            // This machine alone is a choice to make, not to fall into.
            None => Some(now.way()).filter(|way| *way != Way::Local && now.ready(*way)),
        });
        match ready {
            Some(way) => {
                let pair = pair::Pair::new(self, way);
                self.screen = Screen::Pair(pair);
            }
            None => self.go_connection(via),
        }
    }

    pub fn go_connection(&mut self, at: Option<Way>) {
        let mut screen = connection::Connection::new(at);
        screen.look(self);
        self.screen = Screen::Connection(screen);
    }

    /// Where a run of `pill` begins.
    pub fn begin(&mut self) {
        use crate::Asked;
        match self.given.asked {
            // What was said with it is shown, to be looked over.
            Asked::Setup if self.has_hub() || self.given.hub_only || self.given.data.is_some() => self.go_advanced(),
            Asked::Setup => self.go_setup(),
            Asked::Join => self.screen = Screen::Join(joining::Form::new(self)),
            Asked::Pair if self.now().is_some() => self.go_pair(self.given.via),
            Asked::Service if self.has_hub() || self.has_node() => self.screen = Screen::Service(service::View::new(self)),
            _ => self.go_home(),
        }
        self.arrives();
    }

    // ------------------------------------------------------------ what moves

    fn scene_now(&self) -> Scene {
        match &self.screen {
            Screen::None => (0, 0),
            // Welcome turns into the steps in place.
            Screen::Welcome(_) => (1, 0),
            Screen::Starting(s) => (1, s.face()),
            Screen::Advanced(s) => (2, s.face()),
            Screen::Connection(s) => (3, s.face()),
            Screen::Pair(s) => (4, s.face()),
            Screen::Home(s) => (5, s.face(self)),
            Screen::Service(s) => (6, s.face()),
            // Joining ticks off in the form's own card.
            Screen::Join(_) | Screen::Joining(_) => (7, 0),
        }
    }

    /// Notes a screen that was not there before. A device that waits is in
    /// sight at once, on Home too: the half second in which no key answers it
    /// starts with it, and not in the dark.
    fn arrives(&mut self) {
        let now = self.scene_now();
        if now != std::mem::replace(&mut self.scene, now) {
            self.arrived = Some(self.tick);
        }
        let waits = now == pair::ANSWERING || (matches!(self.screen, Screen::Home(_)) && self.now().is_some_and(|now| !now.waiting.is_empty()));
        if waits {
            self.arrived = None;
        }
    }

    /// How much of the screen has come out of the ground; none once it is
    /// all there.
    fn arriving(&self) -> Option<f64> {
        let gone = self.tick.saturating_sub(self.arrived?);
        (gone < ARRIVES_MS).then(|| 1.0 - (1.0 - gone as f64 / ARRIVES_MS as f64).powi(3))
    }

    /// Whether the capsule is on the screen.
    fn has_capsule(&self) -> bool {
        match &self.screen {
            Screen::Welcome(_) => true,
            Screen::Starting(s) => s.face() == start::STAGE,
            Screen::Pair(s) => s.face() == pair::PAIRED.1,
            _ => false,
        }
    }

    /// Whether its eyes are closed now, and in how long that changes.
    fn blinking(&self) -> (bool, u64) {
        let since = self.tick.saturating_sub(self.blinked.unwrap_or(0)) % BLINKS_EVERY_MS;
        // The first is a while after the start, and at once after a reason.
        if self.blinked.is_some() || self.tick >= BLINKS_EVERY_MS {
            if since < BLINKS_MS { (true, BLINKS_MS - since) } else { (false, BLINKS_EVERY_MS - since) }
        } else {
            (false, BLINKS_EVERY_MS - self.tick)
        }
    }

    /// In how long the screen is to be drawn again, with nothing new to show.
    pub fn next_frame_ms(&self, theme: &Theme) -> u64 {
        let guarding = match &self.screen {
            Screen::Pair(pair) => pair.guarding(self.tick),
            Screen::Home(home) => home.guarding(self.tick),
            _ => false,
        };
        if guarding || (theme.painted() && self.arriving().is_some()) {
            FRAME_MS
        } else if theme.painted() && self.has_capsule() {
            self.blinking().1.clamp(1, IDLE_MS)
        } else {
            IDLE_MS
        }
    }

    // -------------------------------------------------------- what is told it

    pub fn on(&mut self, event: Event) {
        if let Event::Key(Key::CtrlC) = event {
            self.quit = true;
            return;
        }
        if let Event::Watched(watched) = event {
            self.watched = *watched;
            self.forget_answered();
            self.tell(&Event::Tick);
            return;
        }
        if matches!(event, Event::Key(_)) {
            // Pressed while a screen arrives, it counts, and the screen is there.
            self.arrived = None;
        }
        let quits = matches!(event, Event::Key(Key::Char('q'))) && !self.typing();
        if quits {
            self.quit = true;
            return;
        }
        if let Event::Done(Done::SetUp(crate::setup::Said::Warned(warning))) = &event {
            // Whatever screen is on by now.
            self.warned = Some(warning.clone());
        }
        if let Event::Done(Done::Refreshed(_)) = &event {
            self.refreshing = false;
        }
        if let Event::Done(Done::Machines(_)) = &event {
            self.opening = false;
        }
        if let Event::Done(Done::Link { ask, made: Ok(link) }) = &event {
            // Made for a screen that was left, or for a link before the last.
            let waited = match &self.screen {
                Screen::Pair(pair) => pair.waits_for(*ask),
                Screen::Starting(starting) => starting.waits_for(*ask),
                _ => false,
            };
            if !waited {
                self.jobs.push(Job::Revoke(link.enrollment.clone()));
                return;
            }
        }
        if let Event::Done(Done::Answered { request, result: Ok(()), .. }) = &event {
            self.answered.push(request.clone());
            self.forget_answered();
        }
        self.tell(&event);
    }

    fn forget_answered(&mut self) {
        let (answered, wall) = (&self.answered, self.wall);
        if let Ok(now) = &mut self.watched.hub {
            now.waiting.retain(|w| w.expires_at > wall && !answered.contains(&w.id));
        }
    }

    fn tell(&mut self, event: &Event) {
        let mut screen = std::mem::replace(&mut self.screen, Screen::None);
        match &mut screen {
            Screen::None => {}
            Screen::Welcome(s) => s.on(self, event),
            Screen::Starting(s) => s.on(self, event),
            Screen::Advanced(s) => s.on(self, event),
            Screen::Connection(s) => s.on(self, event),
            Screen::Pair(s) => s.on(self, event),
            Screen::Home(s) => s.on(self, event),
            Screen::Service(s) => s.on(self, event),
            Screen::Join(s) => s.on(self, event),
            Screen::Joining(s) => s.on(self, event),
        }
        // Left as it was unless it went somewhere else.
        if matches!(self.screen, Screen::None) {
            self.screen = screen;
        } else if let Screen::Pair(left) = screen {
            self.jobs.extend(left.unused().map(Job::Revoke));
        }
        self.arrives();
    }

    /// Whether letters go into a field.
    fn typing(&self) -> bool {
        match &self.screen {
            Screen::Advanced(s) => s.typing(),
            Screen::Connection(s) => s.typing(),
            Screen::Join(s) => s.typing(),
            _ => false,
        }
    }

    /// How often the hub is looked at: often while someone may be waiting.
    pub fn watch_every_ms(&self) -> u64 {
        match self.screen {
            Screen::Pair(_) | Screen::Home(_) | Screen::Connection(_) | Screen::Starting(_) => 750,
            _ => 2000,
        }
    }

    /// A link no one used, to be ended as the screen goes.
    pub fn unused_link(&self) -> Option<String> {
        match &self.screen {
            Screen::Pair(pair) => pair.unused(),
            Screen::Starting(starting) => starting.unused(),
            _ => None,
        }
    }

    /// The screen as it is now, over all of `buf`: a tall window's is laid
    /// out for two rows fewer, one of them left free over it and one under.
    pub fn draw(&self, buf: &mut Buffer, theme: &Theme) -> Beside {
        let (w, h) = (buf.area.width, buf.area.height);
        if h < TALL {
            return self.draw_in(buf, theme, (w, h));
        }
        let mut inner = Buffer::empty(Rect::new(0, 0, w, h - 2));
        let mut beside = self.draw_in(&mut inner, theme, (w, h));
        buf.set_style(buf.area, theme.text().bg(theme.tone(Tone::Ground)));
        for at in inner.area.positions() {
            buf[(at.x, at.y + 1)] = inner[at].clone();
        }
        // Written beside the cells, so it is moved by itself.
        if let Some((row, _)) = &mut beside.link {
            *row += 1;
        }
        beside
    }

    /// The same, as large as `buf`, in a window of `window`'s size.
    fn draw_in(&self, buf: &mut Buffer, theme: &Theme, window: (u16, u16)) -> Beside {
        let mut canvas = Canvas { buf, theme, tick: self.tick, blinks: self.blinking().0, beside: Beside::default(), still: None, window };
        let c = &mut canvas;
        c.ground();
        match &self.screen {
            Screen::None => {}
            Screen::Welcome(s) => s.draw(self, c),
            Screen::Starting(s) => s.draw(self, c),
            Screen::Advanced(s) => s.draw(self, c),
            Screen::Connection(s) => s.draw(self, c),
            Screen::Pair(s) => s.draw(self, c),
            Screen::Home(s) => s.draw(self, c),
            Screen::Service(s) => s.draw(self, c),
            Screen::Join(s) => s.draw(self, c),
            Screen::Joining(s) => s.draw(self, c),
        }
        if let Some(how) = self.arriving().filter(|_| theme.painted()) {
            let (area, still, ground) = (c.buf.area, c.still, theme.tone(Tone::Ground));
            for at in area.positions().filter(|at| !still.is_some_and(|still| still.contains(*at))) {
                let cell = &mut c.buf[at];
                let (ink, paper) = (theme.arriving(cell.fg, how), if cell.bg == ground { ground } else { theme.arriving(cell.bg, how) });
                cell.set_fg(ink).set_bg(paper);
            }
        }
        canvas.beside
    }

    /// The bar over every screen but the first: this machine, and the hub's
    /// version, which an update may have moved on from this program's.
    pub fn bar(&self, c: &mut Canvas) {
        c.bar(&self.host.name, &self.version());
    }

    pub fn version(&self) -> String {
        format!("v{}", self.now().map(|now| now.version.as_str()).filter(|version| !version.is_empty()).unwrap_or(self.given.version))
    }
}

pub fn data_of(given: &crate::Given, host: &Host, service: &Service) -> PathBuf {
    let written = || service.written.as_ref()?.env.get("PILL_HUB_DATA").map(PathBuf::from);
    given.data.clone().or_else(written).unwrap_or_else(|| host.hub_data())
}

/// The hub here, spoken to as whoever it runs as.
pub fn hub_of(given: &crate::Given, host: &Host, service: &Service) -> Hub {
    let data = data_of(given, host, service);
    let configured = service.written.as_ref().and_then(|written| written.user.as_deref());
    let user = crate::aside::keeper(host.root(), &data, configured);
    Hub { data, user }
}
