//! Service: the hub or the node this machine keeps running, and its log.

use ratatui::style::Style;

use super::home::service_value;
use super::mode::will_stop;
use crate::app::{App, Done, Event, Job, Screen};
use crate::host::{Act, What};
use crate::keys::Key;
use crate::text::{fit, tilde};
use crate::ui::{step, Canvas, Mark, Row, Said, KEY, NAME};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Item {
    Restart,
    Start,
    Stop,
    Log,
    Remove,
    Background,
}

impl Item {
    fn words(self) -> (&'static str, &'static str) {
        match self {
            Item::Restart => ("r", "Restart"),
            Item::Start => ("s", "Start"),
            Item::Stop => ("x", "Stop"),
            Item::Log => ("l", "Log"),
            Item::Remove => ("u", "Remove service"),
            Item::Background => ("", "Run in the background"),
        }
    }
}

struct Log {
    lines: Vec<String>,
    /// How far up from the end; none follows it.
    up: Option<usize>,
    asked: u64,
}

pub struct View {
    what: What,
    selected: usize,
    /// Asked before it is done, `Cancel` first.
    sure: Option<(Act, bool)>,
    /// Restart waits to be told how many agents run here: with none it is
    /// done, else it is asked first.
    counting: bool,
    /// What is stopped with them, once it is told.
    stops: Option<String>,
    doing: Option<Act>,
    failed: Option<String>,
    log: Option<Log>,
}

impl View {
    pub fn new(app: &App) -> View {
        let what = if app.has_hub() { What::Hub } else { What::Node };
        View { what, selected: 0, sure: None, counting: false, stops: None, doing: None, failed: None, log: None }
    }

    /// Its log at once.
    pub fn log(app: &mut App) -> View {
        let mut view = View::new(app);
        view.open_log(app);
        view
    }

    fn open_log(&mut self, app: &mut App) {
        self.log = Some(Log { lines: Vec::new(), up: None, asked: app.tick });
        app.jobs.push(Job::Log(self.what));
    }

    fn runs(&self, app: &App) -> bool {
        match self.what {
            What::Hub => app.now().is_some() || app.watched.hub_service.running,
            What::Node => app.watched.node_service.running,
        }
    }

    fn items(&self, app: &App) -> &'static [Item] {
        let written = match self.what {
            What::Hub => app.watched.hub_service.written.is_some(),
            What::Node => app.watched.node_service.written.is_some(),
        };
        match (written, self.runs(app)) {
            (false, _) => &[Item::Background],
            (true, true) => &[Item::Restart, Item::Stop, Item::Log, Item::Remove],
            (true, false) => &[Item::Start, Item::Log, Item::Remove],
        }
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        match event {
            Event::Done(Done::Acted(what, act, done)) if *what == self.what => {
                self.doing = None;
                self.failed = done.clone().err();
                if done.is_ok() && *act == Act::Remove {
                    app.go_home();
                }
            }
            Event::Done(Done::Agents(count)) => {
                let restarts = matches!(self.sure, Some((Act::Restart, _)));
                if !restarts {
                    self.stops = will_stop(*count);
                }
                if std::mem::take(&mut self.counting) {
                    if self.stops.is_some() {
                        self.sure = Some((Act::Restart, false));
                    } else {
                        self.act(app, Act::Restart);
                    }
                }
            }
            Event::Done(Done::Log(lines)) => {
                if let Some(log) = &mut self.log {
                    log.lines = lines.clone();
                }
            }
            Event::Tick => {
                self.selected = self.selected.min(self.items(app).len() - 1);
                if let Some(log) = self.log.as_mut().filter(|log| log.up.is_none() && app.tick.saturating_sub(log.asked) >= 1000) {
                    log.asked = app.tick;
                    app.jobs.push(Job::Log(self.what));
                }
            }
            Event::Key(key) => self.key(app, key),
            _ => {}
        }
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        if let Some(log) = &mut self.log {
            match key {
                Key::Up | Key::Char('k') => log.up = Some((log.up.unwrap_or(0) + 1).min(log.lines.len())),
                Key::Down | Key::Char('j') => log.up = log.up.map(|up| up.saturating_sub(1)).filter(|up| *up > 0),
                Key::End => log.up = None,
                Key::Esc => self.log = None,
                _ => {}
            }
            return;
        }
        if let Some((act, yes)) = self.sure {
            match key {
                Key::Up | Key::Char('k') => self.sure = Some((act, false)),
                Key::Down | Key::Char('j') => self.sure = Some((act, true)),
                Key::Char('y') => self.act(app, act),
                Key::Enter if yes => self.act(app, act),
                Key::Enter | Key::Esc => self.sure = None,
                _ => {}
            }
            return;
        }
        let items = self.items(app);
        match key {
            Key::Up | Key::Char('k') => self.selected = step(self.selected, items.len(), false),
            Key::Down | Key::Char('j') => self.selected = step(self.selected, items.len(), true),
            Key::Enter => self.open(app, items[self.selected]),
            Key::Char(c) => {
                if let Some(at) = items.iter().position(|item| item.words().0.starts_with(*c)) {
                    self.selected = at;
                    self.open(app, items[at]);
                }
            }
            Key::Esc => app.go_home(),
            _ => {}
        }
    }

    fn open(&mut self, app: &mut App, item: Item) {
        if (self.doing.is_some() || self.counting) && item != Item::Log {
            return;
        }
        match item {
            Item::Log => self.open_log(app),
            Item::Stop => self.ask(app, Act::Stop),
            Item::Remove => self.ask(app, Act::Remove),
            Item::Restart => {
                self.failed = None;
                self.counting = true;
                app.jobs.push(Job::Agents);
            }
            Item::Start => self.act(app, Act::Start),
            Item::Background => {
                app.first_time = false;
                match self.what {
                    What::Hub => app.go_setup(),
                    What::Node => app.go(Screen::Join(super::join::Form::new(app))),
                }
            }
        }
    }

    /// Asks first, and says what is stopped with it as soon as that is told.
    fn ask(&mut self, app: &mut App, act: Act) {
        self.sure = Some((act, false));
        self.stops = None;
        if self.runs(app) {
            app.jobs.push(Job::Agents);
        }
    }

    fn act(&mut self, app: &mut App, act: Act) {
        self.sure = None;
        self.failed = None;
        self.doing = Some(act);
        app.jobs.push(Job::Act(self.what, act));
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        if let Some(log) = &self.log {
            return self.draw_log(c, log);
        }
        let hub = self.what == What::Hub;
        if let Some((act, yes)) = self.sure {
            let (title, name) = match act {
                Act::Restart => ("Service", "Restart"),
                Act::Stop => ("Service", "Stop"),
                _ => ("Remove service", "Remove service"),
            };
            c.header(title, "");
            let said = match (act, hub) {
                (Act::Restart, _) => String::new(),
                (Act::Stop, true) => "Your devices lose access until it starts again.".to_owned(),
                (Act::Stop, false) => "Agents can't run here until it starts again.".into(),
                _ => {
                    let written = app.watched.node_service.written.as_ref().and_then(|w| w.env.get("PILL_NODE_DATA")).cloned();
                    let data = if hub { app.data().display().to_string() } else { written.unwrap_or_default() };
                    format!("Pill stops on {}. Your data stays in {}.", app.host.name, tilde(&data, &app.host.home.display().to_string()))
                }
            };
            let mut y = 2;
            for line in [Some(&said), self.stops.as_ref()].into_iter().flatten().filter(|line| !line.is_empty()) {
                c.put(NAME, y, line, Style::new());
                y += 1;
            }
            c.row(y + 1, &Row { name: "Cancel", selected: !yes, ..Row::default() });
            c.row(y + 2, &Row { mark: Mark::Key("y"), name, selected: yes, ..Row::default() });
            c.footer(&[("Enter", if yes { name } else { "Cancel" }), ("↑↓", "Move"), ("Esc", "Back")]);
            return;
        }
        c.header("Service", "");
        let service = if hub { &app.watched.hub_service } else { &app.watched.node_service };
        let mut y = 2;
        if service.written.is_none() {
            c.row(y, &Row { name: "Service", value: "Off", ..Row::default() });
            y += 1;
        } else {
            let doing = |running: String| match self.doing {
                Some(Act::Restart) => "Restarting".into(),
                Some(Act::Start) => "Starting".into(),
                Some(Act::Stop | Act::Remove) => "Stopping".into(),
                None if self.counting => "Checking".into(),
                None => running,
            };
            let manager = Some(Said::Quiet(app.host.manager_name().into()));
            if hub {
                let value = doing(service_value(app, What::Hub));
                c.row(y, &Row { name: "Hub", value: &value, said: manager, ..Row::default() });
                if !app.hub_only() {
                    y += 1;
                    c.row(y, &Row { name: "Node", value: &value, said: Some(Said::Quiet("With the hub".into())), ..Row::default() });
                }
            } else {
                c.row(y, &Row { name: "Node", value: &doing(service_value(app, What::Node)), said: manager, ..Row::default() });
            }
            y += 1;
            c.row(y, &Row { name: "Starts", value: if app.host.mac && !app.host.root() { "When you log in" } else { "With the machine" }, ..Row::default() });
            y += 1;
            if let Some(lingers) = service.lingers {
                c.row(y, &Row { name: "After logout", value: if lingers { "Keeps running" } else { "Stops when you log out" }, ..Row::default() });
                y += 1;
            }
        }
        if let Some(why) = &self.failed {
            c.mark(KEY, y + 1, Mark::Fault);
            y = c.why(NAME, y + 1, why);
        }
        y += 1;
        for (at, item) in self.items(app).iter().enumerate() {
            let (key, name) = item.words();
            let mark = if key.is_empty() { Mark::None } else { Mark::Key(key) };
            c.row(y, &Row { mark, name, selected: at == self.selected, ..Row::default() });
            y += 1;
        }
        let name = self.items(app)[self.selected.min(self.items(app).len() - 1)].words().1;
        c.footer(&[("Enter", name), ("↑↓", "Move"), ("Esc", "Back")]);
    }

    /// The end of the log at the window's full width.
    fn draw_log(&self, c: &mut Canvas, log: &Log) {
        c.header("Log", if log.up.is_some() { "Paused" } else { "" });
        let rows = usize::from(c.h().saturating_sub(4));
        let end = log.lines.len().saturating_sub(log.up.unwrap_or(0)).max(rows.min(log.lines.len()));
        let from = end.saturating_sub(rows);
        let w = c.w();
        for (at, line) in log.lines[from..end].iter().enumerate() {
            c.put_within(0, 2 + at as u16, &fit(line, usize::from(w)), w, Style::new());
        }
        if log.lines.is_empty() {
            c.quiet(NAME, 2, "Nothing yet");
        }
        c.footer(&[("↑", "Pause"), ("End", "Follow"), ("Esc", "Back")]);
    }
}
