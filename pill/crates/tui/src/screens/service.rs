//! Service: the hub or the node this machine keeps running, and its log.

use super::ask::{will_stop, Question};
use super::home::service_value;
use super::start::Starting;
use crate::app::{App, Done, Event, Job, Screen};
use crate::host::{Act, What};
use crate::keys::Key;
use crate::text::{fit, tilde};
use crate::ui::{step, Canvas, Piece};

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
    /// Asked before it is done.
    sure: Option<(Act, Question)>,
    /// Restart waits to be told how many agents run here: with none it is
    /// done, else it is asked first.
    counting: bool,
    /// What is stopped with them, once it is told.
    stops: Option<String>,
    doing: Option<Act>,
    failed: Option<String>,
    log: Option<Log>,
    /// The start that failed whose log it is: that is gone back to.
    of: Option<Box<Starting>>,
}

impl View {
    pub fn new(app: &App) -> View {
        let what = if app.has_hub() { What::Hub } else { What::Node };
        View { what, selected: 0, sure: None, counting: false, stops: None, doing: None, failed: None, log: None, of: None }
    }

    pub fn face(&self) -> u8 {
        if self.log.is_some() { 1 } else { 2 * u8::from(self.sure.is_some()) }
    }

    /// Its log at once.
    pub fn log(app: &mut App) -> View {
        let mut view = View::new(app);
        view.open_log(app);
        view
    }

    /// The log of a start that failed, in the folder it was for: `pill` goes on
    /// looking for the hub where it did.
    pub fn log_of(app: &mut App, start: Starting) -> View {
        let mut view = View { what: What::Hub, of: Some(Box::new(start)), ..View::new(app) };
        view.open_log(app);
        view
    }

    fn open_log(&mut self, app: &mut App) {
        self.log = Some(Log { lines: Vec::new(), up: None, asked: app.tick });
        self.ask_log(app);
    }

    fn ask_log(&self, app: &mut App) {
        let data = self.of.as_ref().map(|start| start.folder(app));
        app.jobs.push(Job::Log { what: self.what, data });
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
                        self.sure = Some((Act::Restart, Question::default()));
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
                    self.ask_log(app);
                }
            }
            Event::Key(key) => self.key(app, key),
            _ => {}
        }
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        if let Some(log) = &mut self.log {
            match key {
                Key::Up => log.up = Some((log.up.unwrap_or(0) + 1).min(log.lines.len())),
                Key::Down => log.up = log.up.map(|up| up.saturating_sub(1)).filter(|up| *up > 0),
                Key::End => log.up = None,
                Key::Esc => match self.of.take() {
                    Some(start) => app.go(Screen::Starting(*start)),
                    None => self.log = None,
                },
                _ => {}
            }
            return;
        }
        if let Some((act, question)) = &mut self.sure {
            let act = *act;
            match question.key(key) {
                Some(true) => self.act(app, act),
                Some(false) => self.sure = None,
                None => {}
            }
            return;
        }
        let items = self.items(app);
        match key {
            Key::Up => self.selected = step(self.selected, items.len(), false),
            Key::Down => self.selected = step(self.selected, items.len(), true),
            Key::Tab => self.selected = (self.selected + 1) % items.len(),
            Key::Enter => self.open(app, items[self.selected]),
            Key::Char(c) => {
                if let Some(at) = items.iter().position(|item| item.words().0.chars().eq([*c])) {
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
                match self.what {
                    What::Hub => {
                        let screen = super::advanced::Advanced::in_background(app);
                        app.go(Screen::Advanced(screen));
                    }
                    What::Node => app.go(Screen::Join(super::join::Form::new(app))),
                }
            }
        }
    }

    /// Asks first, and says what is stopped with it as soon as that is told.
    fn ask(&mut self, app: &mut App, act: Act) {
        self.sure = Some((act, Question::default()));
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
            return draw_log(app, c, log);
        }
        let hub = self.what == What::Hub;
        if let Some((act, question)) = self.sure {
            let (title, yes, said) = match (act, hub) {
                (Act::Restart, true) => ("Restart Pill?", "Restart", String::new()),
                (Act::Restart, false) => ("Restart this node?", "Restart", String::new()),
                (Act::Stop, true) => ("Stop Pill?", "Stop", "Your devices lose access until it starts again.".to_owned()),
                (Act::Stop, false) => ("Stop this node?", "Stop", "Agents can't run here until it starts again.".into()),
                _ => {
                    let written = app.watched.node_service.written.as_ref().and_then(|w| w.env.get("PILL_NODE_DATA")).cloned();
                    let data = if hub { app.data().display().to_string() } else { written.unwrap_or_default() };
                    ("Remove the service?", "Remove", format!("Pill stops on {}. Your data stays in {}.", app.host.name, tilde(&data, &app.host.home.display().to_string())))
                }
            };
            return question.draw(app, c, title, &[said, self.stops.clone().unwrap_or_default()], yes);
        }
        app.bar(c);
        let service = if hub { &app.watched.hub_service } else { &app.watched.node_service };
        let mut rows: Vec<(&str, String)> = Vec::new();
        if service.written.is_none() {
            rows.push(("Service", "Off".into()));
        } else {
            let running = match self.doing {
                Some(Act::Restart) => "Restarting".into(),
                Some(Act::Start) => "Starting".into(),
                Some(Act::Stop | Act::Remove) => "Stopping".into(),
                None if self.counting => "Checking".into(),
                None => service_value(app, self.what),
            };
            rows.push((if hub { "Hub" } else { "Node" }, running));
            if hub && !app.hub_only() {
                rows.push(("Node", if self.runs(app) { "Running with the hub" } else { "Stopped with the hub" }.into()));
            }
            rows.push(("Starts", if app.host.mac && !app.host.root() { "When you log in" } else { "With the machine" }.into()));
            if let Some(lingers) = service.lingers {
                rows.push(("After logout", if lingers { "Keeps running" } else { "Stops when you log out" }.into()));
            }
        }
        let items = self.items(app);
        let chosen = self.selected.min(items.len() - 1);
        let wide = c.wide();
        let why = self.failed.as_deref().map(|why| crate::text::wrap(why, usize::from(wide.min(c.w().saturating_sub(2)).saturating_sub(9)))).unwrap_or_default();
        let mut pieces: Vec<Piece> = vec![(false, 1)];
        pieces.extend((0..rows.len()).map(|at| (at == 0, 1)));
        pieces.push((!why.is_empty(), why.len() as u16));
        pieces.extend((0..items.len()).map(|at| (at == 0, 1)));
        let first = rows.len() + 2;
        let (card, at) = c.panel(wide, &pieces, first + chosen);
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        if let Some(y) = at[0] {
            c.put_within(card.left(), y, "Service", card.right(), strong);
            if service.written.is_some() {
                c.right(card.right(), y, app.host.manager_name(), text2);
            }
        }
        for (row, (name, value)) in rows.iter().enumerate() {
            let Some(y) = at[row + 1] else { continue };
            c.put_within(card.left(), y, name, card.right(), text2);
            c.put_within(card.x + 20, y, value, card.right(), text);
        }
        if let (Some(y), Some(why)) = (at[first - 1], &self.failed) {
            c.why(card.left(), y, card.right(), why);
        }
        for (row, item) in items.iter().enumerate() {
            let Some(y) = at[first + row] else { continue };
            let ((key, name), selected) = (item.words(), row == chosen);
            if selected {
                c.band(card.x, card.w, y, 1);
            }
            c.put_within(card.left(), y, name, card.right(), if selected { strong } else { text });
            c.right(card.right(), y, key, if selected { text } else { text2 });
        }
        c.footer(&[("Enter", items[chosen].words().1), ("↑↓", "Move"), ("Esc", "Back")]);
    }
}

/// The end of the log at the window's full width.
fn draw_log(app: &App, c: &mut Canvas, log: &Log) {
    c.bar(&app.host.name, if log.up.is_some() { "Paused" } else { "Log" });
    let rows = usize::from(c.h().saturating_sub(4));
    let end = log.lines.len().saturating_sub(log.up.unwrap_or(0)).max(rows.min(log.lines.len()));
    let from = end.saturating_sub(rows);
    let (w, text) = (c.w(), c.theme.text());
    for (at, line) in log.lines[from..end].iter().enumerate() {
        c.put_within(0, 2 + at as u16, &fit(line, usize::from(w)), w, text);
    }
    if log.lines.is_empty() {
        c.quiet(crate::ui::MARGIN, 2, "Nothing yet");
    }
    c.footer(&[("↑", "Pause"), ("End", "Follow"), ("Esc", "Back")]);
}
