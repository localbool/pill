//! Set up, where `Enter` is enough, and setting up.

use ratatui::style::Style;

use super::mode::will_stop;
use crate::app::{App, Done, Event, Job, Screen};
use crate::aside::keeper;
use crate::keys::Key;
use crate::setup::{check_clients, check_folder, check_https, check_name, check_user, Form, Said as Step, Step as At, RELAY};
use crate::text::wrap;
use crate::ui::{step, Canvas, Field, Mark, Row, Said, KEY, NAME, VALUE, VALUES};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Item {
    Runs,
    Background,
    Workspace,
    Owner,
    Data,
    Clients,
    User,
    Relay,
    SetUp,
    Advanced,
}

pub struct Setup {
    form: Form,
    advanced: bool,
    at: Item,
    field: Option<(Field, Option<&'static str>)>,
    /// A workspace is here already: its name and owner are its own.
    made: bool,
    /// Whom it was to run as before its folder was found to be another
    /// user's.
    before: Option<String>,
}

const NODE_LINES: [&str; 2] = ["The hub keeps your projects and connects your devices.", "The node runs agents on this machine."];
const ONLY_LINES: [&str; 2] = ["Agents run on your other machines or in cloud sandboxes,", "not on this one. You can add the node later."];

impl Setup {
    pub fn new(app: &App) -> Setup {
        let form = Form::of(&app.host, app.manager, &app.given);
        Setup { made: made(&form, app), advanced: app.given.hub_only, form, at: Item::SetUp, field: None, before: None }
    }

    /// As it was, after setting up stopped part way.
    fn again(form: Form, app: &App) -> Setup {
        Setup { made: made(&form, app), form, advanced: true, at: Item::Runs, field: None, before: None }
    }

    pub fn typing(&self) -> bool {
        self.field.is_some()
    }

    fn items(&self, app: &App) -> Vec<Item> {
        if !self.advanced {
            let mut items = vec![Item::SetUp, Item::Advanced];
            if app.manager {
                items.insert(0, Item::Background);
            }
            return items;
        }
        let mut items = vec![Item::Runs];
        if app.manager {
            items.push(Item::Background);
        }
        if !self.made {
            items.extend([Item::Workspace, Item::Owner]);
        }
        items.extend([Item::Data, Item::Clients]);
        if app.host.root() {
            items.push(Item::User);
        }
        items.extend([Item::Relay, Item::SetUp]);
        items
    }

    fn text(&mut self, item: Item) -> Option<&mut String> {
        Some(match item {
            Item::Workspace => &mut self.form.workspace,
            Item::Owner => &mut self.form.owner,
            Item::Data => &mut self.form.data,
            Item::Clients => &mut self.form.clients,
            Item::User => &mut self.form.user,
            _ => return None,
        })
    }

    /// Has the hub run as whoever the folder just typed belongs to, and as
    /// it was to before once it is no one else's. It is there to be read,
    /// and to be changed: setting up holds it to the folder again.
    fn runs_as_its_folder(&mut self, app: &App) {
        match keeper(app.host.root(), &self.form.folder(&app.host), None) {
            Ok(Some(theirs)) => {
                let was = std::mem::replace(&mut self.form.user, theirs.name);
                self.before.get_or_insert(was);
            }
            _ => {
                if let Some(was) = self.before.take() {
                    self.form.user = was;
                }
            }
        }
    }

    /// The relay as far as it is known: a hub that is stopped does not say
    /// which it has.
    fn relay(&self, app: &App) -> Option<String> {
        let now = app.now().map(|now| now.relay_url.clone());
        self.form.relay.clone().or(now.map(|url| url.unwrap_or_else(|| RELAY.into()))).or_else(|| (!self.made).then(|| RELAY.into()))
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        let Event::Key(key) = event else { return };
        if let Some((field, wrong)) = &mut self.field {
            match key {
                Key::Esc => self.field = None,
                Key::Enter => {
                    let text = field.text.trim().to_owned();
                    let checked = match self.at {
                        Item::Data => check_folder(&text),
                        Item::Clients => check_clients(&text),
                        Item::Relay => check_https(&text),
                        Item::User => check_user(&text),
                        _ => check_name(&text),
                    };
                    match checked {
                        Err(why) => *wrong = Some(why),
                        Ok(()) => {
                            if self.at == Item::Relay {
                                // Left as it was, it is no word on it.
                                if self.relay(app).as_ref() != Some(&text) {
                                    self.form.relay = Some(text);
                                }
                            } else if let Some(kept) = self.text(self.at) {
                                let changed = *kept != text;
                                *kept = text;
                                match self.at {
                                    Item::Data if changed => {
                                        self.runs_as_its_folder(app);
                                        // Another hub's.
                                        self.form.nodes = None;
                                    }
                                    Item::User => self.before = None,
                                    _ => {}
                                }
                            }
                            self.field = None;
                            self.made = made(&self.form, app);
                        }
                    }
                }
                key => {
                    if field.key(key) {
                        *wrong = None;
                    }
                }
            }
            return;
        }
        let items = self.items(app);
        let here = items.iter().position(|item| *item == self.at).unwrap_or(0);
        match key {
            Key::Up | Key::Char('k') => self.at = items[step(here, items.len(), false)],
            Key::Down | Key::Char('j') => self.at = items[step(here, items.len(), true)],
            Key::Left | Key::Right | Key::Char(' ') => self.change(),
            Key::Char('a') => self.toggle(app),
            Key::Enter => match self.at {
                Item::SetUp => {
                    app.first_time = !app.has_hub();
                    begin(app, self.form.clone(), false);
                }
                Item::Advanced => self.toggle(app),
                Item::Runs | Item::Background => self.change(),
                at => {
                    let text = match at {
                        Item::Relay => self.relay(app).unwrap_or_else(|| "https://".into()),
                        at => self.text(at).cloned().unwrap_or_default(),
                    };
                    self.field = Some((Field::of(&text), None));
                }
            },
            Key::Esc if app.has_hub() || app.has_node() => app.go_home(),
            _ => {}
        }
    }

    fn change(&mut self) {
        match self.at {
            Item::Runs => self.form.only = !self.form.only,
            Item::Background => self.form.background = !self.form.background,
            _ => {}
        }
    }

    fn toggle(&mut self, app: &App) {
        self.advanced = !self.advanced;
        self.at = if self.advanced { Item::Runs } else { Item::SetUp };
        debug_assert!(self.items(app).contains(&self.at));
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        c.header(&format!("Set up {}", app.host.name), "1 of 3");
        let mut y = 2;
        let choice = |c: &mut Canvas, y: u16, item: Item, name: &str, sides: [&str; 2], second: bool| {
            let selected = self.at == item;
            c.row(y, &Row { name, value: sides[usize::from(second)], selected, own_value: selected, ..Row::default() });
            if selected {
                c.choice(y, &sides, usize::from(second));
            }
        };
        choice(c, y, Item::Runs, "Runs", ["Hub + Node", "Hub only"], self.form.only);
        y = c.under(VALUE, y + 1, if self.form.only { &ONLY_LINES } else { &NODE_LINES }) + 1;
        choice(c, y, Item::Background, "Background", ["On", "Off"], !self.form.background);
        y = c.under(VALUE, y + 1, &wrap(self.background_line(app), VALUES)) + 1;
        if self.advanced {
            let relay = self.relay(app);
            let unknown = relay.is_none();
            let relay = relay.unwrap_or_else(|| "Kept as it is".into());
            let mut last = [
                (Item::Workspace, "Workspace", &self.form.workspace),
                (Item::Owner, "Owner", &self.form.owner),
                (Item::Data, "Data folder", &self.form.data),
                (Item::Clients, "Address", &self.form.clients),
                (Item::User, "Run as", &self.form.user),
                (Item::Relay, "Relay", &relay),
            ]
            .to_vec();
            let items = self.items(app);
            last.retain(|(item, ..)| items.contains(item));
            for (item, name, value) in last {
                let selected = self.at == item;
                let field = self.field.as_ref().filter(|_| selected);
                let about = item == Item::Relay && unknown;
                c.row(y, &Row { name, value, about, selected, own_value: field.is_some(), ..Row::default() });
                if let Some((field, wrong)) = field {
                    c.field(VALUE, y, field);
                    if let Some(wrong) = wrong {
                        y += 1;
                        let style = c.theme.fault();
                        c.put(VALUE, y, wrong, style);
                    }
                }
                y += 1;
            }
            y += 1;
        }
        c.row(y, &Row { name: "Set up", selected: self.at == Item::SetUp, primary: true, ..Row::default() });
        if !self.advanced {
            c.row(y + 1, &Row { mark: Mark::Key("a"), name: "Advanced", selected: self.at == Item::Advanced, ..Row::default() });
        }
        if self.field.is_some() {
            return c.footer(&[("Enter", "Keep"), ("Esc", "Put back")]);
        }
        let advanced = ("a", if self.advanced { "Close advanced" } else { "Advanced" });
        match self.at {
            Item::SetUp => c.footer(&[("Enter", "Set up"), advanced, ("q", "Quit")]),
            Item::Advanced => c.footer(&[("Enter", "Advanced"), ("↑↓", "Move"), ("q", "Quit")]),
            Item::Runs | Item::Background => c.footer(&[("←→", "Change"), ("↑↓", "Move"), advanced, ("q", "Quit")]),
            _ => c.footer(&[("Enter", "Edit"), ("↑↓", "Move"), advanced, ("q", "Quit")]),
        }
    }

    fn background_line(&self, app: &App) -> &'static str {
        match (self.form.background, app.manager) {
            (_, false) if app.host.mac => "No launchd here. Runs until you close this window.",
            (_, false) => "No systemd here. Runs until you close this window.",
            (false, _) => "Runs until you close this window.",
            _ if app.host.root() => "Starts with the machine.",
            _ if app.host.mac => "Starts when you log in.",
            _ => "Starts with the machine. Stays on after you log out.",
        }
    }
}

/// Whether there is a workspace where `form` says. Looked at by its name
/// alone, and never opened.
fn made(form: &Form, app: &App) -> bool {
    std::fs::symlink_metadata(form.folder(&app.host).join("record.db")).is_ok()
}

/// Starts setting up. `sure`: agents at work here may be stopped by it.
fn begin(app: &mut App, form: Form, sure: bool) {
    app.jobs.push(Job::SetUp { form: form.clone(), sure });
    let setting_up = SettingUp::new(form, app);
    app.go(Screen::SettingUp(setting_up));
}

struct Stage {
    at: At,
    mark: Mark,
    value: String,
}

pub struct SettingUp {
    form: Form,
    stages: Vec<Stage>,
    failed: Option<Vec<String>>,
    /// It stops what runs here, which is asked first, `Cancel` chosen.
    stops: Option<String>,
    /// Waiting for an administrator, or for a word that it is not wanted.
    admin: bool,
    looked: u64,
    copied: Option<u64>,
    selected: usize,
}

impl SettingUp {
    fn new(form: Form, app: &App) -> SettingUp {
        let mut all = vec![At::Workspace, At::Service, At::Hub];
        if !form.only {
            all.push(At::Node);
        }
        if form.background && app.host.lingering() {
            all.push(At::AfterLogout);
        }
        let stages = all.into_iter().map(|at| Stage { at, mark: Mark::None, value: String::new() }).collect();
        SettingUp { form, stages, failed: None, stops: None, admin: false, looked: 0, copied: None, selected: 0 }
    }

    fn set(&mut self, at: At, mark: Mark, value: String) {
        if let Some(stage) = self.stages.iter_mut().find(|stage| stage.at == at) {
            stage.mark = mark;
            stage.value = value;
        }
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        match event {
            Event::Done(Done::SetUp(said)) => match said {
                Step::Began(at) => {
                    let value = if *at == At::Workspace { "" } else { "Starting" };
                    self.set(*at, Mark::Busy, value.into());
                }
                Step::Done(at, value) => self.set(*at, Mark::Ok, value.clone()),
                Step::Failed { step, why, log } => {
                    self.set(*step, Mark::Fault, why.clone());
                    self.failed = Some(log.clone());
                    self.selected = 0;
                }
                Step::NeedsAdmin => {
                    self.set(At::AfterLogout, Mark::Fault, "Needs an administrator".into());
                    self.admin = true;
                    self.selected = 0;
                }
                Step::Stops(agents) => {
                    self.stops = will_stop(*agents);
                    self.selected = 0;
                }
                Step::Finished => app.go_connection(true, None),
            },
            Event::Done(Done::Lingers(true)) => self.set(At::AfterLogout, Mark::Ok, "Keeps running".into()),
            Event::Done(Done::Copied(_)) => self.copied = Some(app.tick + 2000),
            Event::Tick => {
                if self.copied.is_some_and(|until| until <= app.tick) {
                    self.copied = None;
                }
                let waits = self.stages.last().is_some_and(|stage| stage.mark == Mark::Fault);
                if self.admin && waits && app.tick.saturating_sub(self.looked) >= 2000 {
                    self.looked = app.tick;
                    app.jobs.push(Job::Linger);
                }
            }
            Event::Key(key) => self.key(app, key),
            _ => {}
        }
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        if self.stops.is_some() {
            match key {
                Key::Up | Key::Char('k') => self.selected = 0,
                Key::Down | Key::Char('j') => self.selected = 1,
                Key::Char('y') => begin(app, self.form.clone(), true),
                Key::Enter if self.selected == 1 => begin(app, self.form.clone(), true),
                Key::Enter | Key::Esc => {
                    let setup = Setup::again(self.form.clone(), app);
                    app.go(Screen::Setup(setup));
                }
                _ => {}
            }
            return;
        }
        let count = if self.failed.is_some() { 3 } else if self.admin { 2 } else { return };
        let act = match key {
            Key::Up | Key::Char('k') => return self.selected = step(self.selected, count, false),
            Key::Down | Key::Char('j') => return self.selected = step(self.selected, count, true),
            Key::Enter => self.selected,
            Key::Char('r') if count == 3 => 0,
            Key::Char('l') if count == 3 => 1,
            Key::Char('a') | Key::Esc if count == 3 => 2,
            Key::Char('c') if count == 2 => 1,
            _ => return,
        };
        match (count, act) {
            (3, 0) => {
                // Asked again only where nothing was stopped yet.
                begin(app, self.form.clone(), false);
            }
            (3, 1) => {
                app.given.data = Some(self.form.folder(&app.host));
                let log = super::service::View::log(app);
                app.go(Screen::Service(log));
            }
            (3, _) => {
                let setup = Setup::again(self.form.clone(), app);
                app.go(Screen::Setup(setup));
            }
            (_, 0) => app.go_connection(true, None),
            _ => app.jobs.push(Job::Copy(app.host.linger_command())),
        }
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        c.header(&format!("Setting up {}", app.host.name), "1 of 3");
        if let Some(stops) = &self.stops {
            let yes = self.selected == 1;
            c.put(NAME, 2, stops, Style::new());
            c.row(4, &Row { name: "Cancel", selected: !yes, ..Row::default() });
            c.row(5, &Row { mark: Mark::Key("y"), name: "Set up", selected: yes, ..Row::default() });
            return c.footer(&[("Enter", if yes { "Set up" } else { "Cancel" }), ("↑↓", "Move"), ("Esc", "Back")]);
        }
        let mut y = 2;
        for stage in &self.stages {
            // The step that failed is the last one worth a row.
            let name = match stage.at {
                At::Workspace => "Workspace",
                At::Service => "Service",
                At::Hub => "Hub",
                At::Node => "Node",
                At::AfterLogout => "After logout",
            };
            let fault = stage.mark == Mark::Fault;
            c.row(y, &Row { mark: stage.mark, name, value: &stage.value, own_value: fault, ..Row::default() });
            y = if fault { c.why(VALUE, y, &stage.value) } else { y + 1 };
            if stage.mark == Mark::Fault && self.failed.is_some() {
                break;
            }
        }
        if let Some(log) = &self.failed {
            y += 1;
            for line in log {
                c.quiet(NAME, y, line);
                y += 1;
            }
            y += u16::from(!log.is_empty());
            for (at, (key, name)) in [("r", "Try again"), ("l", "Full log"), ("a", "Change settings")].into_iter().enumerate() {
                c.row(y + at as u16, &Row { mark: Mark::Key(key), name, selected: self.selected == at, ..Row::default() });
            }
            c.footer(&[("Enter", ["Try again", "Full log", "Change settings"][self.selected]), ("↑↓", "Move"), ("q", "Quit")]);
        } else if self.admin {
            if self.stages.last().is_some_and(|stage| stage.mark == Mark::Fault) {
                c.quiet(VALUE, y, &app.host.linger_command());
                y += 1;
            }
            c.row(y + 1, &Row { name: "Continue", selected: self.selected == 0, ..Row::default() });
            c.row(y + 2, &Row { mark: Mark::Key("c"), name: if self.copied.is_some() { "Copied" } else { "Copy command" }, selected: self.selected == 1, ..Row::default() });
            c.footer(&[("Enter", ["Continue", "Copy command"][self.selected]), ("↑↓", "Move"), ("q", "Quit")]);
        } else if self.stages.iter().all(|stage| stage.mark == Mark::None) {
            c.said(KEY, y + 1, &Said::Busy(String::new()));
        }
    }
}

