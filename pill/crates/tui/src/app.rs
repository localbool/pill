//! What is on the screen and what each key does to it. Nothing here waits
//! or touches the machine: work is asked for as a [`Job`], run elsewhere
//! (`run`), and what came of it is handed back as a [`Done`].

use std::path::PathBuf;

use ratatui::buffer::Buffer;

use crate::host::{Act, Host, Service, What};
use crate::hub::{Error, Hub, Link, Now, Way};
use crate::join;
use crate::keys::Key;
use crate::screens::{connection, home, join as joining, mode, pair, service, setup as setting};
use crate::setup::{self, Answers, Form, Machines};
use crate::tailscale::Tailscale;
use crate::theme::Theme;
use crate::ui::{Beside, Canvas};

/// How long an answer to a waiting device is not taken after it appears or
/// comes first: a key on its way to something else must not let it in.
pub const GUARD_MS: u64 = 500;

/// Work to be done off the screen's thread.
#[derive(Clone, Debug, PartialEq)]
pub enum Job {
    SetUp(Form),
    Linger,
    Link { via: Way, replaces: Option<String> },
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
    Log(What),
    Join(join::Join),
    Copy(String),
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
    Link(Result<Link, String>),
    Answered { request: String, approve: bool, result: Result<(), String> },
    Turned(Result<(), String>),
    Custom(Result<(), String>),
    Address { url: String, answers: Answers },
    Tailscale(Tailscale),
    Refreshed(Result<(), String>),
    Machines(Machines),
    Agents(usize),
    Mode(Result<(), String>),
    Acted(What, Act, Result<(), String>),
    Log(Vec<String>),
    JoinStep(join::Step),
    Joined(Result<(), (join::Step, join::Failed)>),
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
    Setup(setting::Setup),
    SettingUp(setting::SettingUp),
    Connection(connection::Connection),
    Pair(pair::Pair),
    Home(home::Home),
    Mode(mode::Mode),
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
    /// Set up for the first time in this run: quitting says how to be back.
    pub first_time: bool,
}

impl App {
    pub fn new(host: Host, given: crate::Given, manager: bool, watched: Watched, wall: i64) -> App {
        App { host, given, manager, tick: 0, wall, watched, in_window: false, screen: Screen::None, jobs: Vec::new(), bell: false, quit: false, answered: Vec::new(), first_time: false }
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
        self.now().is_some() || self.watched.hub_service.written.is_some() || self.data().join("record.db").exists()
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

    /// Home, or Set up where there is nothing to be home to.
    pub fn go_home(&mut self) {
        self.screen = if self.has_hub() || self.has_node() || self.in_window { Screen::Home(home::Home::default()) } else { Screen::Setup(setting::Setup::new(self)) };
    }

    /// Pairs a device through `via` (or the way in use): Connection first
    /// where that way is not ready, so a code is never shown that would not
    /// work.
    pub fn go_pair(&mut self, via: Option<Way>, setup: bool) {
        let ready = self.now().and_then(|now| match via {
            Some(way) => now.ready(way).then_some(way),
            // This machine alone is a choice to make, not to fall into.
            None => Some(now.way()).filter(|way| *way != Way::Local && now.ready(*way)),
        });
        match ready {
            Some(way) => {
                self.jobs.push(Job::Link { via: way, replaces: None });
                self.screen = Screen::Pair(pair::Pair::new(way, setup));
            }
            None => self.go_connection(setup, via),
        }
    }

    pub fn go_connection(&mut self, setup: bool, at: Option<Way>) {
        let mut screen = connection::Connection::new(setup, at);
        screen.look(self);
        self.screen = Screen::Connection(screen);
    }

    /// Where a run of `pill` begins.
    pub fn begin(&mut self) {
        use crate::Asked;
        match self.given.asked {
            Asked::Setup => self.screen = Screen::Setup(setting::Setup::new(self)),
            Asked::Join => self.screen = Screen::Join(joining::Form::new(self)),
            Asked::Pair if self.now().is_some() => self.go_pair(self.given.via, false),
            Asked::Service if self.has_hub() || self.has_node() => self.screen = Screen::Service(service::View::new(self)),
            _ => self.go_home(),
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
        let quits = matches!(event, Event::Key(Key::Char('q'))) && !self.typing();
        if quits {
            self.quit = true;
            return;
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
            Screen::Setup(s) => s.on(self, event),
            Screen::SettingUp(s) => s.on(self, event),
            Screen::Connection(s) => s.on(self, event),
            Screen::Pair(s) => s.on(self, event),
            Screen::Home(s) => s.on(self, event),
            Screen::Mode(s) => s.on(self, event),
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
    }

    /// Whether letters go into a field.
    fn typing(&self) -> bool {
        match &self.screen {
            Screen::Setup(s) => s.typing(),
            Screen::Connection(s) => s.typing(),
            Screen::Join(s) => s.typing(),
            _ => false,
        }
    }

    /// How often the hub is looked at: often while someone may be waiting.
    pub fn watch_every_ms(&self) -> u64 {
        match self.screen {
            Screen::Pair(_) | Screen::Home(_) | Screen::Connection(_) => 750,
            _ => 2000,
        }
    }

    /// A link no one used, to be ended as the screen goes.
    pub fn unused_link(&self) -> Option<String> {
        match &self.screen {
            Screen::Pair(pair) => pair.unused(),
            _ => None,
        }
    }

    pub fn draw(&self, buf: &mut Buffer, theme: &Theme) -> Beside {
        let mut canvas = Canvas { buf, theme, tick: self.tick, beside: Beside::default() };
        let c = &mut canvas;
        match &self.screen {
            Screen::None => {}
            Screen::Setup(s) => s.draw(self, c),
            Screen::SettingUp(s) => s.draw(self, c),
            Screen::Connection(s) => s.draw(self, c),
            Screen::Pair(s) => s.draw(self, c),
            Screen::Home(s) => s.draw(self, c),
            Screen::Mode(s) => s.draw(self, c),
            Screen::Service(s) => s.draw(self, c),
            Screen::Join(s) => s.draw(self, c),
            Screen::Joining(s) => s.draw(self, c),
        }
        canvas.beside
    }
}

pub fn data_of(given: &crate::Given, host: &Host, service: &Service) -> PathBuf {
    let written = || service.written.as_ref()?.env.get("PILL_HUB_DATA").map(PathBuf::from);
    given.data.clone().or_else(written).unwrap_or_else(|| host.hub_data())
}

/// The hub here, spoken to as whoever it runs as.
pub fn hub_of(given: &crate::Given, host: &Host, service: &Service) -> Hub {
    use std::os::unix::fs::MetadataExt;
    let data = data_of(given, host, service);
    // The folder's own owner: right for a service set up any way at all.
    let owner = std::fs::metadata(&data).ok().map(|meta| meta.uid());
    let user = owner.filter(|uid| host.root() && *uid != 0).and_then(crate::host::user_of);
    Hub { data, user }
}
