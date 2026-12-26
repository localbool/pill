//! Home: what is here and how it stands, each action showing its value.

use ratatui::style::Style;

use super::pair::Answering;
use crate::app::{App, Done, Event, Job, Screen};
use crate::host::{Act, What};
use crate::keys::Key;
use crate::text::{ago, fit_middle, lasted};
use crate::ui::{step, Canvas, Mark, Row, Said, KEY, NAME, STATE};

#[derive(Default)]
pub struct Home {
    selected: usize,
    answering: Option<Answering>,
    starting: bool,
    failed: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Item {
    Start,
    Log,
    Pair,
    Connection,
    Mode,
    Service,
    Join,
    SetUp,
}

impl Item {
    fn key(self) -> &'static str {
        match self {
            Item::Start | Item::Service => "s",
            Item::Log => "l",
            Item::Pair => "p",
            Item::Connection => "c",
            Item::Mode => "m",
            Item::Join => "j",
            Item::SetUp => "h",
        }
    }
}

fn items(app: &App) -> &'static [Item] {
    if app.now().is_some() {
        &[Item::Pair, Item::Connection, Item::Mode, Item::Service, Item::Join]
    } else if app.has_hub() {
        &[Item::Start, Item::Log, Item::Mode]
    } else {
        &[Item::Service, Item::Join, Item::SetUp]
    }
}

/// `Running · 12 days`, for the hub's service or the node's.
pub fn service_value(app: &App, what: What) -> String {
    let service = if what == What::Hub { &app.watched.hub_service } else { &app.watched.node_service };
    let up = if what == What::Hub { app.now().map(|now| now.up_ms) } else { service.since_ms.map(|since| app.wall - since) };
    let runs = if what == What::Hub { app.now().is_some() } else { service.running };
    match up {
        _ if service.written.is_none() && app.in_window => "This window".into(),
        _ if !runs => "Stopped".into(),
        Some(up) => format!("Running · {}", lasted(up)),
        None => "Running".into(),
    }
}

impl Home {
    pub fn drawn(&mut self, tick: u64) {
        if let Some(answering) = &mut self.answering {
            answering.drawn(tick);
        }
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        match event {
            Event::Tick => {
                let waiting = app.now().map(|now| now.waiting.clone()).unwrap_or_default();
                if let Some(answering) = &mut self.answering {
                    match waiting.iter().find(|w| w.id == answering.device.id) {
                        Some(still) => answering.device = still.clone(),
                        None if answering.sent => {}
                        None => self.answering = None,
                    }
                }
                if let (None, Some(first)) = (&self.answering, waiting.into_iter().next()) {
                    app.bell = true;
                    self.answering = Some(Answering::new(first));
                }
                if app.now().is_some() {
                    self.starting = false;
                }
                self.selected = self.selected.min(items(app).len() - 1);
            }
            Event::Done(Done::Answered { request, result, .. }) => {
                if self.answering.as_mut().is_some_and(|a| a.told(request, result)) && result.is_ok() {
                    self.answering = None;
                }
            }
            Event::Done(Done::Acted(What::Hub, _, Err(why))) => {
                self.starting = false;
                self.failed = Some(why.clone());
            }
            Event::Key(key) => self.key(app, key),
            _ => {}
        }
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        let all = items(app);
        match key {
            Key::Up => self.selected = step(self.selected, all.len(), false),
            Key::Down => self.selected = step(self.selected, all.len(), true),
            // Enter stays the selected row's: only these two answer.
            Key::Char('a' | 'd') => {
                if let Some(answering) = &mut self.answering {
                    answering.answer(app, *key == Key::Char('a'));
                }
            }
            Key::Enter => {
                if let Some(item) = all.get(self.selected) {
                    self.open(app, *item);
                }
            }
            Key::Char(c) => {
                if let Some(at) = all.iter().position(|item| item.key().starts_with(*c)) {
                    self.selected = at;
                    self.open(app, all[at]);
                }
            }
            _ => {}
        }
    }

    fn open(&mut self, app: &mut App, item: Item) {
        match item {
            Item::Pair => app.go_pair(None, false),
            Item::Connection => app.go_connection(false, app.now().map(|now| now.way())),
            Item::Mode => {
                let mode = super::mode::Mode::new(app);
                app.go(Screen::Mode(mode));
            }
            Item::Service => app.go(Screen::Service(super::service::View::new(app))),
            Item::Log => {
                let log = super::service::View::log(app);
                app.go(Screen::Service(log));
            }
            Item::Join => app.go(Screen::Join(super::join::Form::new(app))),
            Item::SetUp => app.go_setup(),
            Item::Start if self.starting => {}
            Item::Start if app.watched.hub_service.written.is_some() => {
                self.starting = true;
                self.failed = None;
                app.jobs.push(Job::Act(What::Hub, Act::Start));
            }
            // Never had a service: how it should run is asked again.
            Item::Start => app.go_setup(),
        }
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        // The hub's, which an update may have moved on from this program's.
        let version = app.now().map(|now| now.version.as_str()).filter(|version| !version.is_empty()).unwrap_or(app.given.version);
        c.header(&app.host.name, &format!("v{version}"));
        let mut y = 2;
        if let Some(answering) = &self.answering {
            answering.draw_wants(app, c, y);
            c.quiet(STATE, y + 1, &format!("Expires {}", answering.left(app)));
            y = c.under(NAME, y + 1, &[&answering.device.about]);
            if let Some(only) = &answering.device.only {
                c.put(NAME, y, &format!("Only {only} can approve"), Style::new());
                y += 1;
            } else {
                let mark = |key| if answering.sent { Mark::Busy } else { Mark::Key(key) };
                c.row(y, &Row { mark: mark("a"), name: "Approve", ..Row::default() });
                c.row(y + 1, &Row { mark: Mark::Key("d"), name: "Deny", ..Row::default() });
                y += 2;
            }
            if let Some(why) = &answering.refused {
                c.mark(KEY, y, Mark::Fault);
                c.put(NAME, y, &format!("Not approved. {why}"), Style::new());
                y += 1;
            }
            y += 1;
        }
        if app.now().is_none() && app.has_hub() {
            let (mark, said) = if self.starting { (Mark::Busy, "Starting") } else { (Mark::Fault, "The hub isn't running") };
            c.mark(KEY, y, mark);
            c.put(NAME, y, said, Style::new());
            y += 1;
            if let Some(why) = &self.failed {
                y = c.why(NAME, y, why);
            }
            y += 1;
        }
        for (at, item) in items(app).iter().enumerate() {
            let node = !app.has_hub();
            let (name, value) = match item {
                Item::Start => ("Start", String::new()),
                Item::Log => ("Log", String::new()),
                Item::Pair => ("Pair a device", String::new()),
                Item::Connection => ("Connection", app.now().map(|now| now.connection()).unwrap_or_default()),
                Item::Mode => ("Mode", app.mode_name().into()),
                Item::Service => ("Service", service_value(app, if node { What::Node } else { What::Hub })),
                Item::Join => (if node { "Join another hub" } else { "Join a hub" }, String::new()),
                Item::SetUp => ("Set up a hub", String::new()),
            };
            c.row(y, &Row { mark: Mark::Key(item.key()), name, value: &value, selected: at == self.selected, ..Row::default() });
            y += 1;
        }
        match app.now() {
            Some(now) => draw_lists(app, now, c, y),
            None if !app.has_hub() => {
                let hub = app.watched.node_service.written.as_ref().and_then(|w| w.env.get("PILL_HUB")).map(|hub| hub_name(hub)).unwrap_or_default();
                let said = if app.watched.node_connected { Said::Plain("Connected".into()) } else { Said::Busy("Reconnecting".into()) };
                c.row(y + 2, &Row { name: "Hub", value: &hub, said: Some(said), ..Row::default() });
            }
            None => {}
        }
        c.footer(&[("Enter", "Open"), ("↑↓", "Move"), ("q", "Quit")]);
    }
}

/// `atlas` out of `ws://atlas.tail1a2b3.ts.net:7421`; an address as it is.
pub fn hub_name(address: &str) -> String {
    let host = crate::join::host_of(address);
    if host.parse::<std::net::IpAddr>().is_ok() { host.to_owned() } else { host.split('.').next().unwrap_or(host).to_owned() }
}

/// How long a name in a list may be: two that differ at the end stay two.
const NAMES: usize = 15;

/// The devices and the machines, in the rows left above the footer.
fn draw_lists(app: &App, now: &crate::hub::Now, c: &mut Canvas, y: u16) {
    let room = c.h().saturating_sub(y + 2);
    let (devices, machines) = (now.devices.len() as u16, now.machines.len() as u16);
    // Two blank rows before each list where they fit, else one, and always
    // the same before both.
    let gap = if 4 + 2 + devices + machines <= room { 2 } else { 1 };
    let rows = room.saturating_sub(gap * 2 + 2);
    let for_machines = machines.min((rows / 2).max(rows.saturating_sub(devices)));
    let for_devices = rows - for_machines;
    let mut y = y + gap;
    c.row(y, &Row { name: "Devices", value: &devices.to_string(), said: (devices > 0).then(|| Said::Quiet("Paired".into())), heading: true, ..Row::default() });
    y += 1;
    y = draw_list(c, y, for_devices, now.devices.len(), |c, y, at| {
        let device = &now.devices[at];
        c.row(y, &Row { name: &fit_middle(&device.name, NAMES), value: &device.about, about: true, said: Some(Said::Plain(device.paired(app.wall))), ..Row::default() });
    });
    y += gap;
    c.row(y, &Row { name: "Machines", value: &machines.to_string(), heading: true, ..Row::default() });
    draw_list(c, y + 1, for_machines, now.machines.len(), |c, y, at| {
        let machine = &now.machines[at];
        let about = if machine.here { format!("{} · This machine", machine.os).trim_start_matches(" · ").to_owned() } else { machine.os.clone() };
        let said = match (machine.held, machine.online) {
            (Some(held), _) => held.to_owned(),
            (None, true) => "Online".into(),
            (None, false) => machine.last_seen.map_or_else(|| "Offline".into(), |seen| ago(Some(seen), app.wall)),
        };
        c.row(y, &Row { name: &fit_middle(&machine.name, NAMES), value: &about, about: true, said: Some(Said::Plain(said)), ..Row::default() });
    });
}

/// As many as `rows` holds, then how many more; the row after them.
fn draw_list(c: &mut Canvas, y: u16, rows: u16, count: usize, draw: impl Fn(&mut Canvas, u16, usize)) -> u16 {
    let shown = if count <= usize::from(rows) { count } else { usize::from(rows.saturating_sub(1)) };
    for at in 0..shown {
        draw(c, y + at as u16, at);
    }
    if shown < count && rows > 0 {
        c.quiet(NAME, y + shown as u16, &format!("{} more", count - shown));
        return y + shown as u16 + 1;
    }
    y + shown as u16
}
