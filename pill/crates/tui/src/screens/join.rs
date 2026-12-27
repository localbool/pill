//! Join a hub: one paste fills everything.

use std::path::PathBuf;

use ratatui::style::Style;

use super::home::hub_name;
use crate::app::{App, Done, Event, Job, Screen};
use crate::join::{address, host_of, loopback, read, Failed, Join, Pasted, Step};
use crate::keys::Key;
use crate::setup::{check_folder, check_user};
use crate::text::{tilde, wrap};
use crate::ui::{step, Canvas, Field, Mark, Row, Said, NAME, VALUE, VALUES};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Item {
    Command,
    Hub,
    Token,
    Background,
    Data,
    User,
    Join,
    Advanced,
}

pub struct Form {
    hub: String,
    token: String,
    background: bool,
    data: String,
    user: String,
    advanced: bool,
    at: Item,
    field: Option<Field>,
    wrong: Option<&'static str>,
    /// Where `Esc` goes: home, when it came from there.
    from_home: bool,
}

const A_DEVICES: &str = "That link signs in a device. Copy the join command from Add machine.";
const ITS_OWN: &str = "That address only works on the hub's own machine.";
const NO_JOIN: &str = "There's no join command in that.";

impl Form {
    pub fn new(app: &App) -> Form {
        let written = app.watched.node_service.written.as_ref();
        let data = written.and_then(|w| w.env.get("PILL_NODE_DATA")).cloned().unwrap_or_else(|| app.host.node_data().display().to_string());
        Form {
            hub: String::new(),
            token: String::new(),
            background: app.manager,
            data: tilde(&data, &app.host.home.display().to_string()),
            user: written.and_then(|w| w.user.clone()).unwrap_or_else(|| app.host.me.name.clone()),
            advanced: false,
            at: Item::Command,
            field: Some(Field::default()),
            wrong: None,
            from_home: app.has_hub() || app.has_node(),
        }
    }

    pub fn typing(&self) -> bool {
        self.field.is_some()
    }

    fn filled(&self) -> bool {
        !self.hub.is_empty() || !self.token.is_empty()
    }

    fn items(&self, app: &App) -> Vec<Item> {
        if !self.filled() {
            return vec![Item::Command];
        }
        let mut items = vec![Item::Hub, Item::Token];
        if app.manager {
            items.push(Item::Background);
        }
        if self.advanced {
            items.push(Item::Data);
            if app.host.root() {
                items.push(Item::User);
            }
        }
        items.push(Item::Join);
        if !self.advanced {
            items.push(Item::Advanced);
        }
        items
    }

    /// Takes a paste in, whichever field it was put in.
    fn paste(&mut self, text: &str) {
        self.wrong = None;
        match read(text) {
            Pasted::Join { hub, token } => {
                if let Some(hub) = hub {
                    self.hub = hub;
                }
                if let Some(token) = token {
                    self.token = token;
                }
                // Straight to what is still missing.
                (self.at, self.field) = match (self.hub.is_empty(), self.token.is_empty()) {
                    (true, _) => (Item::Hub, Some(Field::default())),
                    (_, true) => (Item::Token, Some(Field::default())),
                    _ => (Item::Join, None),
                };
            }
            said => {
                self.field = Some(Field::default());
                self.wrong = Some(match said {
                    Pasted::Device => A_DEVICES,
                    Pasted::Loopback => ITS_OWN,
                    _ => NO_JOIN,
                });
            }
        }
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        let Event::Key(key) = event else { return };
        let filled = self.filled();
        if let Some(field) = &mut self.field {
            match key {
                Key::Paste(text) if matches!(self.at, Item::Command | Item::Hub | Item::Token) && read(text) != Pasted::Nothing => self.paste(text),
                Key::Esc if filled => {
                    self.field = None;
                    self.wrong = None;
                }
                Key::Esc => self.leave(app),
                Key::Enter => {
                    let text = field.text.trim().to_owned();
                    self.keep(&text);
                }
                key => {
                    if field.key(key) {
                        self.wrong = None;
                    }
                }
            }
            return;
        }
        let items = self.items(app);
        let here = items.iter().position(|item| *item == self.at).unwrap_or(0);
        match key {
            Key::Paste(text) => self.paste(text),
            Key::Up | Key::Char('k') => self.at = items[step(here, items.len(), false)],
            Key::Down | Key::Char('j') => self.at = items[step(here, items.len(), true)],
            Key::Left | Key::Right | Key::Char(' ') if self.at == Item::Background => self.background = !self.background,
            Key::Char('a') => self.toggle(),
            Key::Enter => match self.at {
                Item::Join if self.hub.is_empty() => self.edit(Item::Hub, ""),
                Item::Join if self.token.is_empty() => self.edit(Item::Token, ""),
                Item::Join => {
                    let join = self.join(app);
                    app.jobs.push(Job::Join(join));
                    app.go(Screen::Joining(Joining::new(self, app)));
                }
                Item::Advanced => self.toggle(),
                Item::Background => self.background = !self.background,
                Item::Hub => self.edit(Item::Hub, &self.hub.clone()),
                Item::Token => self.edit(Item::Token, ""),
                Item::Data => self.edit(Item::Data, &self.data.clone()),
                Item::User => self.edit(Item::User, &self.user.clone()),
                Item::Command => {}
            },
            Key::Esc => self.leave(app),
            _ => {}
        }
    }

    fn leave(&self, app: &mut App) {
        if self.from_home { app.go_home() } else { app.quit = true }
    }

    fn edit(&mut self, at: Item, text: &str) {
        self.at = at;
        self.wrong = None;
        self.field = Some(Field::of(text));
    }

    fn toggle(&mut self) {
        self.advanced = !self.advanced;
        self.at = if self.advanced { Item::Data } else { Item::Join };
    }

    fn keep(&mut self, text: &str) {
        let checked = match self.at {
            Item::Data => check_folder(text),
            Item::User => check_user(text),
            // A hub's name and port will do: `ws://` is only how it is said.
            Item::Hub if !text.contains("://") && address(&format!("ws://{text}")).is_some() => return self.paste(&format!("ws://{text}")),
            Item::Hub => match address(text) {
                Some(hub) if loopback(host_of(&hub)) => Err(ITS_OWN),
                Some(_) => return self.paste(text),
                None => Err("Use a ws:// or wss:// address"),
            },
            _ => return self.paste(text),
        };
        match checked {
            Err(why) => self.wrong = Some(why),
            Ok(()) => {
                match self.at {
                    Item::Data => self.data = text.into(),
                    _ => self.user = text.into(),
                }
                self.field = None;
            }
        }
    }

    fn join(&self, app: &App) -> Join {
        let data = match self.data.strip_prefix("~/") {
            Some(rest) => app.host.home.join(rest),
            None => PathBuf::from(&self.data),
        };
        Join { hub: self.hub.clone(), token: self.token.clone(), data, user: (app.host.root() && self.user != app.host.me.name).then(|| self.user.clone()), background: self.background }
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        c.header("Join a hub", "");
        let wrong = |c: &mut Canvas, y: u16| {
            if let Some(why) = self.wrong {
                let style = c.theme.fault();
                c.put(if width_fits(why) { VALUE } else { NAME }, y, why, style);
            }
        };
        if !self.filled() {
            c.put(NAME, 2, "Paste the join command from Settings › Places › Add machine", Style::new());
            c.row(4, &Row { name: "Join command", selected: true, own_value: true, ..Row::default() });
            if let Some(field) = &self.field {
                // It may hold a token: shown by its length alone.
                c.field(VALUE, 4, &dots(field));
            }
            wrong(c, 5);
            c.footer(&[("Enter", "Read"), ("Esc", "Back")]);
            return;
        }
        let mut y = 2;
        let start = self.token.split('_').next().unwrap_or_default();
        let token = if self.token.is_empty() { String::new() } else { format!("{start}_{}", "•".repeat(12)) };
        let mut rows = vec![(Item::Hub, "Hub", self.hub.as_str()), (Item::Token, "Token", token.as_str())];
        if self.advanced {
            rows.push((Item::Data, "Data folder", self.data.as_str()));
            if app.host.root() {
                rows.push((Item::User, "Run as", self.user.as_str()));
            }
        }
        for (at, (item, name, value)) in rows.into_iter().enumerate() {
            // The machine's own name, which the node says itself.
            if at == 2 {
                y = self.draw_machine(app, c, y);
            }
            let selected = self.at == item;
            let field = self.field.as_ref().filter(|_| selected);
            c.row(y, &Row { name, value, selected, own_value: field.is_some(), ..Row::default() });
            if let Some(field) = field {
                c.field(VALUE, y, &if item == Item::Token { dots(field) } else { field.clone() });
                if self.wrong.is_some() {
                    y += 1;
                    wrong(c, y);
                }
            }
            y += 1;
        }
        if !self.advanced {
            y = self.draw_machine(app, c, y);
        }
        y += 1;
        c.row(y, &Row { name: "Join", selected: self.at == Item::Join, primary: true, ..Row::default() });
        if !self.advanced {
            c.row(y + 1, &Row { mark: Mark::Key("a"), name: "Advanced", selected: self.at == Item::Advanced, ..Row::default() });
        }
        if self.field.is_some() {
            return c.footer(&[("Enter", "Keep"), ("Esc", "Put back")]);
        }
        let enter = match self.at {
            Item::Join => ("Enter", "Join"),
            Item::Background => ("←→", "Change"),
            Item::Advanced => ("Enter", "Advanced"),
            _ => ("Enter", "Edit"),
        };
        c.footer(&[enter, ("↑↓", "Move"), ("a", if self.advanced { "Close advanced" } else { "Advanced" }), ("Esc", "Back")]);
    }

    fn draw_machine(&self, app: &App, c: &mut Canvas, y: u16) -> u16 {
        c.row(y, &Row { name: "Name", value: &app.host.name, ..Row::default() });
        let selected = self.at == Item::Background;
        let sides = ["On", "Off"];
        let off = usize::from(!self.background);
        c.row(y + 1, &Row { name: "Background", value: sides[off], selected, own_value: selected, ..Row::default() });
        if selected {
            c.choice(y + 1, &sides, off);
        }
        let line = match (self.background, app.manager) {
            (_, false) if !app.host.mac => "No systemd here. Runs until you close this window.",
            (false, _) | (_, false) => "Runs until you close this window.",
            _ if app.host.mac && !app.host.root() => "Starts when you log in.",
            _ if app.host.root() => "Starts with the machine.",
            _ => "Starts with the machine. Stays on after you log out.",
        };
        c.under(VALUE, y + 2, &wrap(line, VALUES))
    }
}

fn width_fits(text: &str) -> bool {
    crate::text::width(text) <= 56
}

fn dots(field: &Field) -> Field {
    Field::of(&"•".repeat(field.text.chars().count().min(40)))
}

pub struct Joining {
    hub: String,
    background: bool,
    manager: &'static str,
    done: Vec<Step>,
    failed: Option<(Step, String, bool)>,
    finished: bool,
    /// Whether it is asked to go on after a logout; and, once only an
    /// administrator can have it so, when that was last looked at.
    lingers: bool,
    admin: bool,
    looked: u64,
    copied: Option<u64>,
    selected: usize,
}

impl Joining {
    fn new(form: &Form, app: &App) -> Joining {
        let manager = if form.background { app.host.manager_name() } else { "This window" };
        let lingers = form.background && app.host.lingering();
        Joining { hub: form.hub.clone(), background: form.background, manager, done: Vec::new(), failed: None, finished: false, lingers, admin: false, looked: 0, copied: None, selected: 0 }
    }

    /// Joined, and it would stop with a logout as things are.
    fn needs_admin(&self) -> bool {
        self.admin && !self.done.contains(&Step::AfterLogout)
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        match event {
            Event::Done(Done::JoinStep(step)) => self.done.push(*step),
            Event::Done(Done::Joined(Ok(stays))) => {
                self.finished = true;
                self.admin = !stays;
            }
            Event::Done(Done::Lingers(true)) if self.needs_admin() => {
                self.done.push(Step::AfterLogout);
                self.selected = 0;
            }
            Event::Done(Done::Copied(_)) => self.copied = Some(app.tick + 2000),
            Event::Tick => {
                if self.copied.is_some_and(|until| until <= app.tick) {
                    self.copied = None;
                }
                if self.needs_admin() && app.tick.saturating_sub(self.looked) >= 2000 {
                    self.looked = app.tick;
                    app.jobs.push(Job::Linger);
                }
            }
            Event::Done(Done::Joined(Err((step, why)))) => {
                let (said, token) = match why {
                    Failed::NoAnswer => (format!("No answer from {}", host_of(&self.hub)), false),
                    Failed::Token => ("This command was used or has expired".into(), true),
                    Failed::Other(why) => (why.clone(), false),
                };
                self.failed = Some((*step, said, token));
            }
            Event::Key(Key::Enter | Key::Esc) if self.failed.is_some() => app.go(Screen::Join(Form::new(app))),
            Event::Key(Key::Up | Key::Down | Key::Char('k' | 'j')) if self.needs_admin() => self.selected = 1 - self.selected,
            Event::Key(Key::Char('c')) if self.needs_admin() => app.jobs.push(Job::Copy(app.host.linger_command())),
            Event::Key(Key::Enter) if self.selected == 1 => app.jobs.push(Job::Copy(app.host.linger_command())),
            Event::Key(Key::Enter | Key::Esc) if self.finished => app.go_home(),
            _ => {}
        }
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        c.header("Join a hub", "");
        let mut steps = vec![(Step::Hub, "Hub"), (Step::Service, "Service"), (Step::Node, "Node"), (Step::AfterLogout, "After logout")];
        steps.retain(|(step, _)| match step {
            Step::Service => self.background,
            Step::AfterLogout => self.lingers,
            _ => true,
        });
        let hub = hub_name(&self.hub);
        let mut y = 2;
        let mut busy = true;
        for (step, name) in &steps {
            let refused = *step == Step::AfterLogout && self.needs_admin();
            let failed = self.failed.as_ref().filter(|(at, ..)| at == step);
            let done = self.done.contains(step);
            let mark = match (failed.is_some() || refused, done) {
                (true, _) => Mark::Fault,
                (_, true) => Mark::Ok,
                _ if busy && self.failed.is_none() => Mark::Busy,
                _ => Mark::None,
            };
            busy = busy && done;
            let value = match (failed, step) {
                (Some((_, why, _)), _) => why.as_str(),
                (None, Step::Hub) => hub.as_str(),
                (None, Step::Service) if done => self.manager,
                (None, Step::Node) if done => app.host.name.as_str(),
                (None, Step::AfterLogout) if done => "Keeps running",
                (None, Step::AfterLogout) if refused => "Needs an administrator",
                _ => "",
            };
            // Joined, and still so as far as its service says.
            let lost = self.background && app.watched.node_service.running && !app.watched.node_connected && app.has_node();
            let said = (*step == Step::Node && done).then(|| if lost { Said::Busy("Reconnecting".into()) } else { Said::Plain("Connected".into()) });
            c.row(y, &Row { mark, name, value, said, own_value: failed.is_some() || refused, ..Row::default() });
            y = if failed.is_some() || refused { c.why(VALUE, y, value) } else { y + 1 };
        }
        if let Some((_, _, token)) = &self.failed {
            let name = if *token { "Paste a new one" } else { "Try again" };
            c.row(y + 1, &Row { name, selected: true, ..Row::default() });
            c.footer(&[("Enter", name), ("q", "Quit")]);
        } else if self.needs_admin() {
            c.quiet(VALUE, y, &app.host.linger_command());
            c.row(y + 2, &Row { name: "Done", selected: self.selected == 0, primary: true, ..Row::default() });
            c.row(y + 3, &Row { mark: Mark::Key("c"), name: if self.copied.is_some() { "Copied" } else { "Copy command" }, selected: self.selected == 1, ..Row::default() });
            c.footer(&[("Enter", ["Done", "Copy command"][self.selected]), ("↑↓", "Move"), ("q", "Quit")]);
        } else if self.finished {
            c.row(y + 1, &Row { name: "Done", selected: true, primary: true, ..Row::default() });
            c.footer(&[("Enter", "Done"), ("q", "Quit")]);
        }
    }
}

