//! Join a hub: one paste fills everything.

use std::path::PathBuf;

use super::home::hub_name;
use super::start::background_line;
use crate::app::{App, Copied, Done, Event, Job, Screen};
use crate::join::{address, host_of, loopback, read, Failed, Join, Pasted, Step};
use crate::keys::Key;
use crate::setup::{check_folder, check_user};
use crate::text::{tilde, wrap};
use crate::ui::{step, Button, Canvas, Card, Field, Mark, Piece};

/// Where values are, in from the card's edge.
const VALUE: u16 = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Item {
    Command,
    Hub,
    Token,
    Background,
    Data,
    User,
    Join,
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
        items.push(Item::Background);
        if self.advanced {
            items.push(Item::Data);
            if app.host.root() {
                items.push(Item::User);
            }
        }
        items.push(Item::Join);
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
            Key::Up => self.at = items[step(here, items.len(), false)],
            Key::Down => self.at = items[step(here, items.len(), true)],
            Key::Tab => self.at = items[(here + 1) % items.len()],
            Key::Left | Key::Right | Key::Char(' ') if self.at == Item::Background => self.change(app, *key == Key::Right, *key == Key::Char(' ')),
            Key::Char('a') => self.toggle(),
            Key::Enter => match self.at {
                Item::Join if self.hub.is_empty() => self.edit(Item::Hub, ""),
                Item::Join if self.token.is_empty() => self.edit(Item::Token, ""),
                Item::Join => {
                    let join = self.join(app);
                    app.jobs.push(Job::Join(join));
                    app.go(Screen::Joining(Joining::new(self, app)));
                }
                Item::Background => self.change(app, true, true),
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

    /// Off, or on; with nothing here to run it there is no other side.
    fn change(&mut self, app: &App, off: bool, round: bool) {
        if app.manager {
            self.background = if round { !self.background } else { !off };
        }
    }

    fn toggle(&mut self) {
        self.advanced = !self.advanced;
        self.at = if self.advanced { Item::Data } else { Item::Join };
        self.wrong = None;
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
        app.bar(c);
        if !self.filled() {
            return self.draw_empty(c);
        }
        let items: Vec<Item> = self.items(app).into_iter().filter(|item| *item != Item::Join).collect();
        // Rows as they are read: the machine's own name has no field.
        let mut rows: Vec<Option<Item>> = items.iter().map(|item| Some(*item)).collect();
        rows.insert(2, None);
        let said = match (self.wrong, self.at) {
            (Some(why), _) => why.to_owned(),
            (_, Item::Background) => background_line(app, self.background),
            // Not a choice here, so said without being asked.
            _ if !app.manager => background_line(app, false),
            _ => String::new(),
        };
        let chosen = rows.iter().position(|row| *row == Some(self.at));
        let (card, at) = panel(c, rows.len(), &said, self.wrong.is_some(), chosen.map_or(rows.len() + 2, |at| at + 1));
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        let start = self.token.split('_').next().unwrap_or_default();
        let token = if self.token.is_empty() { String::new() } else { format!("{start}_{}", "•".repeat(12)) };
        for (row, item) in rows.iter().enumerate() {
            let Some(y) = at[row + 1] else { continue };
            let selected = *item == Some(self.at);
            if selected {
                c.band(card.x, card.w, y, 1);
            }
            let (name, value) = match item {
                None => ("Name", app.host.name.as_str()),
                Some(Item::Hub) => ("Hub", self.hub.as_str()),
                Some(Item::Token) => ("Token", token.as_str()),
                Some(Item::Data) => ("Data folder", self.data.as_str()),
                Some(Item::User) => ("Run as", self.user.as_str()),
                Some(_) => ("Background", "Off"),
            };
            c.put_within(card.left(), y, name, card.x + VALUE - 1, if selected { strong } else { text2 });
            let (x, limit) = (card.x + VALUE, card.right());
            if let Some(field) = self.field.as_ref().filter(|_| selected) {
                // It may hold a token: shown by its length alone.
                c.field(x, y, limit, &if *item == Some(Item::Token) { dots(field) } else { field.clone() }, true);
            } else if *item == Some(Item::Background) && app.manager {
                c.choice(x, y, limit, &["On", "Off"], usize::from(!self.background), selected);
            } else {
                c.put_within(x, y, value, limit, text);
            }
        }
        if let Some(y) = at[rows.len() + 2] {
            c.button(card.left(), y, 22, &Button { label: "Join", key: if self.at == Item::Join { "Enter" } else { "" }, main: self.at == Item::Join, high: true, ..Button::default() });
        }
        if self.field.is_some() {
            return c.footer(&[("Enter", "Keep"), ("Esc", "Put back")]);
        }
        let mut keys = vec![("↑↓", "Move"), ("a", if self.advanced { "Close advanced" } else { "Advanced settings" }), ("Esc", "Back")];
        match self.at {
            Item::Join => {}
            Item::Background if app.manager => keys.insert(0, ("←→", "Change")),
            Item::Background => {}
            _ => keys.insert(0, ("Enter", "Edit")),
        }
        c.footer(&keys);
    }

    fn draw_empty(&self, c: &mut Canvas) {
        let wide = c.wide();
        let room = usize::from(wide.min(c.w().saturating_sub(2)).saturating_sub(6));
        let ask = wrap("Paste the join command from Settings › Places › Add machine", room);
        let why = self.wrong.map(|why| wrap(why, room.saturating_sub(3))).unwrap_or_default();
        let (card, at) = c.panel(wide, &[(false, 1), (true, ask.len() as u16), (true, 1), (!why.is_empty(), why.len() as u16)], 2);
        let (strong, text) = (c.theme.strong(), c.theme.text());
        if let Some(y) = at[0] {
            c.put_within(card.left(), y, TITLE, card.right(), strong);
        }
        if let Some(y) = at[1] {
            for (row, line) in ask.iter().enumerate() {
                c.put_within(card.left(), y + row as u16, line, card.right(), text);
            }
        }
        if let (Some(y), Some(field)) = (at[2], &self.field) {
            // It may hold a token: shown by its length alone.
            c.field(card.left() + 1, y, card.right(), &dots(field), false);
        }
        if let (Some(y), Some(why)) = (at[3], self.wrong) {
            c.why(card.left(), y, card.right(), why);
        }
        c.footer(&[("Enter", "Continue"), ("Esc", "Back")]);
    }
}

const TITLE: &str = "Join an existing hub";

/// The card of a join, filled in and then ticked off: its title, `rows`
/// rows, a line said under them, and its button.
fn panel(c: &mut Canvas, rows: usize, said: &str, fault: bool, focus: usize) -> (Card, Vec<Option<u16>>) {
    let wide = c.wide();
    let room = usize::from(wide.min(c.w().saturating_sub(2)).saturating_sub(if fault { 9 } else { 6 }));
    let lines = wrap(said, room);
    let mut pieces: Vec<Piece> = vec![(false, 1)];
    pieces.extend((0..rows).map(|at| (at == 0, 1)));
    // One line takes the blank row's place, so nothing moves for it.
    pieces.extend([(false, lines.len() as u16), (false, 3)]);
    let (card, at) = c.panel(wide, &pieces, focus);
    let strong = c.theme.strong();
    if let Some(y) = at[0] {
        c.put_within(card.left(), y, TITLE, card.right(), strong);
    }
    if let (Some(y), false) = (at[rows + 1], said.is_empty()) {
        if fault {
            c.why(card.left(), y, card.right(), said);
        } else {
            c.quiet_lines(card.left(), y, card.right(), &lines);
        }
    }
    (card, at)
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
    /// It would stop with a logout, and only an administrator can have it
    /// otherwise; and when that was last looked at.
    admin: bool,
    looked: u64,
    copied: Option<(u64, bool)>,
    /// How many rows the form's card had: this one is as tall.
    rows: usize,
}

impl Joining {
    fn new(form: &Form, app: &App) -> Joining {
        let manager = if form.background { app.host.manager_name() } else { "This window" };
        Joining { hub: form.hub.clone(), background: form.background, manager, done: Vec::new(), failed: None, finished: false, admin: false, looked: 0, copied: None, rows: form.items(app).len() }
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
            }
            Event::Done(Done::Copied(to)) => self.copied = Some((app.tick + 2000, *to == Copied::Here)),
            Event::Tick => {
                if self.copied.is_some_and(|(until, _)| until <= app.tick) {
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
            Event::Key(Key::Char('c')) if self.needs_admin() => app.jobs.push(Job::Copy(app.host.linger_command())),
            Event::Key(Key::Enter | Key::Esc) if self.finished => app.go_home(),
            _ => {}
        }
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        app.bar(c);
        let mut steps = vec![(Step::Hub, "Hub"), (Step::Service, "Service"), (Step::Node, "This machine")];
        if !self.background {
            steps.remove(1);
        }
        let admin = self.needs_admin();
        // What failed is said whole, under the rows; so is a logout's end.
        let failed = self.failed.as_ref();
        let command = app.host.linger_command();
        let extra = usize::from(admin);
        let rows = self.rows.max(steps.len() + extra);
        let (card, at) = panel(c, rows, "", false, rows + 2);
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        let hub = hub_name(&self.hub);
        // Joined, and still so as far as its service says.
        let lost = self.background && app.watched.node_service.running && !app.watched.node_connected && app.has_node();
        let node = format!("{} · {}", app.host.name, if lost { "Reconnecting" } else { "Connected" });
        let (mut row, mut busy) = (1, true);
        for (step, name) in &steps {
            let why = failed.filter(|(at, ..)| at == step).map(|(_, why, _)| why.as_str());
            let done = self.done.contains(step);
            let stops = *step == Step::Service && admin;
            let mark = match (why.is_some() || stops, done) {
                (true, _) => Mark::Fault,
                (_, true) if *step == Step::Node && lost => Mark::Busy,
                (_, true) => Mark::Ok,
                _ if busy && failed.is_none() => Mark::Busy,
                _ => Mark::None,
            };
            busy = busy && done;
            let value = match step {
                _ if why.is_some() => why.unwrap_or_default(),
                Step::Hub => hub.as_str(),
                Step::Service if stops => "Stops when you log out. To keep it running:",
                Step::Service if done => self.manager,
                Step::Node if done => node.as_str(),
                _ => "",
            };
            let Some(y) = at[row] else { break };
            c.mark(card.left(), y, mark);
            c.put_within(card.left() + 3, y, name, card.x + VALUE - 1, if mark == Mark::None { text2 } else { strong });
            let x = card.x + VALUE;
            if why.is_some() {
                for (at, line) in wrap(value, usize::from(card.right().saturating_sub(x))).iter().enumerate() {
                    c.put_within(x, y + at as u16, line, card.right(), text);
                }
                // Nothing after what stopped it is worth a row.
                break;
            }
            c.put_within(x, y, value, card.right(), text);
            row += 1;
            if stops {
                c.put_within(x, y + 1, &command, card.right(), text);
                row += 1;
            }
        }
        let button = match failed {
            Some((_, _, true)) => "Paste a new one",
            Some(_) => "Try again",
            None if self.finished => "Open dashboard",
            None => return c.footer(&[("q", "Quit")]),
        };
        if let Some(y) = at[rows + 2] {
            c.button(card.left(), y, 28.min(card.room() as u16), &Button { label: button, key: "Enter", main: true, ..Button::default() });
            if admin {
                c.keycap_on_card(card.left() + 31, y + 1, "c", if matches!(self.copied, Some((_, true))) { "Copied" } else { "Copy command" });
            }
        }
        c.footer(&[("q", "Quit")]);
    }
}
