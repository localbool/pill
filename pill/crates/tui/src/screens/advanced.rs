//! Advanced settings: everything that is not on Welcome, and what of it can
//! still be changed once there is a hub.

use super::ask::{will_stop, Question};
use super::start::{background_line, begin, Then};
use crate::app::{App, Done, Event, Job, Screen, GUARD_MS};
use crate::aside::keeper;
use crate::hub::Way;
use crate::keys::Key;
use crate::setup::{check_clients, check_folder, check_https, check_name, check_user, Fix, Form, RELAY};
use crate::text::{width, wrap};
use crate::ui::{step, Button, Canvas, Field, Piece};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Item {
    Mode,
    Connection,
    Background,
    Workspace,
    Owner,
    Data,
    Clients,
    User,
    Relay,
    Join,
    Start,
}

/// Where values are, in from the card's edge.
const VALUE: u16 = 19;
const MODES: [&str; 2] = ["Hub + Node", "Hub only"];
const NODE_LINES: [&str; 2] = ["The hub keeps your projects and connects your devices.", "The node runs agents on this machine."];
const ONLY_LINES: [&str; 2] = ["Agents run on your other machines or in cloud sandboxes,", "not on this one. You can add the node later."];
/// The second of those where agents are about to stop.
const ONLY_SHORT: &str = "not on this one.";

pub struct Advanced {
    form: Form,
    /// As it was when the screen opened: what changed since is what counts.
    was: Form,
    via: Way,
    /// Setting up for the first time: a device is paired after it.
    then: Then,
    /// Opened for that: whether it still is goes with the folder named.
    anew: bool,
    /// A workspace is here already: its name and owner are its own.
    made: bool,
    at: Item,
    field: Option<(Field, Option<&'static str>)>,
    /// Whom it was to run as before its folder was found to be another
    /// user's.
    before: Option<String>,
    /// Mode and address as they were before a folder brought its own.
    before_kept: Option<(bool, String)>,
    /// How many agents run here: not asked yet, or not to be told.
    agents: Option<Option<usize>>,
    /// Start was pressed, and waits to be told how many.
    counting: bool,
    asks: Option<Question>,
    switching: bool,
    failed: Option<String>,
    /// When it was first in sight.
    seen: Option<u64>,
}

impl Advanced {
    pub fn new(app: &App) -> Advanced {
        let mut form = Form::of(&app.host, app.manager, &app.given);
        // One that runs with no service is not to be given one unasked.
        if app.now().is_some() && app.watched.hub_service.written.is_none() {
            form.background = false;
        }
        Advanced::of(form, Way::Relay, if app.has_hub() { Then::Home } else { Then::Pair }, app)
    }

    /// As it was, after setting up stopped part way, at what is to be
    /// changed for it to go on. `anew` as [`begin`] was given it: a folder
    /// with no hub, typed now, is still the first time.
    pub fn again(form: Form, via: Way, then: Then, anew: bool, fix: Option<Fix>, app: &App) -> Advanced {
        let mut screen = Advanced { anew, ..Advanced::of(form, via, then, app) };
        screen.at = match fix {
            Some(Fix::Address) => Item::Clients,
            Some(Fix::Folder) => Item::Data,
            None => Item::Mode,
        };
        if then == Then::Home {
            // The hub is as it was, and not as it was to be.
            screen.was = Advanced::new(app).was;
        }
        screen
    }

    /// With the background about to be turned on.
    pub fn in_background(app: &App) -> Advanced {
        let mut screen = Advanced::new(app);
        screen.form.background = app.manager;
        screen.at = Item::Background;
        screen
    }

    fn of(form: Form, via: Way, then: Then, app: &App) -> Advanced {
        // What a hub was asked for with is a change to one that is here.
        let mut was = form.clone();
        if app.now().is_some() {
            was.only = app.hub_only();
        }
        Advanced { made: made(&form, app), was, form, via, then, anew: then == Then::Pair, at: Item::Mode, field: None, before: None, before_kept: None, agents: None, counting: false, asks: None, switching: false, failed: None, seen: None }
    }

    pub fn drawn(&mut self, tick: u64) {
        self.seen.get_or_insert(tick);
    }

    /// Whether Enter changes a choice: one pressed before the screen could be
    /// read (as the installer was still at work) is not taken for that.
    fn open(&self, tick: u64) -> bool {
        self.seen.is_some_and(|seen| tick.saturating_sub(seen) >= GUARD_MS)
    }

    pub fn face(&self) -> u8 {
        u8::from(self.asks.is_some())
    }

    pub fn typing(&self) -> bool {
        self.field.is_some()
    }

    fn first(&self) -> bool {
        self.then == Then::Pair
    }

    fn changed(&self) -> bool {
        self.form != self.was
    }

    fn mode_alone(&self) -> bool {
        self.changed() && Form { only: self.was.only, ..self.form.clone() } == self.was
    }

    /// Whether Start has something to do.
    fn ready(&self, app: &App) -> bool {
        self.first() || app.now().is_none() || self.changed()
    }

    fn items(&self, app: &App) -> Vec<Item> {
        let mut items = vec![Item::Mode];
        if self.first() {
            items.push(Item::Connection);
        }
        items.push(Item::Background);
        if self.first() && !self.made {
            items.extend([Item::Workspace, Item::Owner]);
        }
        items.extend([Item::Data, Item::Clients]);
        if app.host.root() {
            items.push(Item::User);
        }
        items.push(Item::Relay);
        if !self.first() {
            items.push(Item::Join);
        }
        items.push(Item::Start);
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
    /// it did there before its service was removed; and as it was to before
    /// once the folder says nothing of either. All of it is there to be
    /// read, and to be changed: setting up holds it to the folder again.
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
        let had = (self.form.only, self.form.clients.clone());
        if self.form.comes_back(&app.host) {
            self.before_kept.get_or_insert(had);
        } else if let Some((only, clients)) = self.before_kept.take() {
            (self.form.only, self.form.clients) = (only, clients);
        }
    }

    /// The relay as far as it is known: a hub that is stopped does not say
    /// which it has.
    fn relay(&self, app: &App) -> Option<String> {
        let now = app.now().map(|now| now.relay_url.clone());
        self.form.relay.clone().or(now.map(|url| url.unwrap_or_else(|| RELAY.into()))).or_else(|| (!self.made).then(|| RELAY.into()))
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        match event {
            Event::Key(key) if !self.switching => {
                self.key(app, key);
                // Counted as soon as there is something they would stop for.
                if app.now().is_some() && self.changed() && self.agents.is_none() && !self.counting {
                    // Asked once; none are said to stop until it is told.
                    self.agents = Some(Some(0));
                    app.jobs.push(Job::Agents);
                }
            }
            Event::Done(Done::Agents(count)) => {
                self.agents = Some(*count);
                if std::mem::take(&mut self.counting) {
                    if will_stop(*count).is_some() { self.asks = Some(Question::default()) } else { self.apply(app, false) }
                }
            }
            Event::Done(Done::Mode(done)) => {
                self.switching = false;
                match done {
                    Ok(()) => app.go_home(),
                    Err(why) => self.failed = Some(why.clone()),
                }
            }
            _ => {}
        }
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        if let Some(asks) = &mut self.asks {
            if let Some(yes) = asks.key(key) {
                self.asks = None;
                if yes {
                    self.apply(app, true);
                }
            }
            return;
        }
        if self.field.is_some() {
            return self.type_in(app, key);
        }
        let items = self.items(app);
        let here = items.iter().position(|item| *item == self.at).unwrap_or(0);
        match key {
            Key::Up => self.at = items[step(here, items.len(), false)],
            Key::Down => self.at = items[step(here, items.len(), true)],
            Key::Tab => self.at = items[(here + 1) % items.len()],
            Key::Left => self.change(app, false, false),
            Key::Right => self.change(app, true, false),
            Key::Char(' ') => self.change(app, true, true),
            Key::Char('s') => self.start(app),
            Key::Char('j') if !self.first() => app.go(Screen::Join(super::join::Form::new(app))),
            Key::Enter => match self.at {
                Item::Start => self.start(app),
                Item::Mode | Item::Connection | Item::Background if !self.open(app.tick) => {}
                Item::Mode | Item::Connection | Item::Background => self.change(app, true, true),
                Item::Join => app.go(Screen::Join(super::join::Form::new(app))),
                at => {
                    let text = match at {
                        Item::Relay => self.relay(app).unwrap_or_else(|| "https://".into()),
                        at => self.text(at).cloned().unwrap_or_default(),
                    };
                    self.field = Some((Field::of(&text), None));
                }
            },
            Key::Esc => app.go_home(),
            _ => {}
        }
    }

    fn type_in(&mut self, app: &App, key: &Key) {
        let Some((field, wrong)) = &mut self.field else { return };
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
                if let Err(why) = checked {
                    return *wrong = Some(why);
                }
                self.field = None;
                self.failed = None;
                if self.at == Item::Relay {
                    // Left as it was, it is no word on it.
                    if self.relay(app).as_ref() != Some(&text) {
                        self.form.relay = Some(text);
                    }
                } else if let Some(kept) = self.text(self.at) {
                    let changed = *kept != text;
                    *kept = text;
                    match self.at {
                        Item::Data if changed => self.runs_as_its_folder(app),
                        Item::Clients if changed => self.before_kept = None,
                        Item::User => self.before = None,
                        _ => {}
                    }
                }
                self.made = made(&self.form, app);
                if self.at == Item::Data && self.anew {
                    // A workspace that is there has its ways on or off as
                    // its owner left them: nothing is turned on for it.
                    let begun = app.begun.contains(&self.form.folder(&app.host));
                    self.then = if self.made && !begun { Then::Home } else { Then::Pair };
                }
            }
            key => {
                if field.key(key) {
                    *wrong = None;
                }
            }
        }
    }

    /// The next side of a choice, or the one before; `round` goes on from
    /// the last to the first.
    fn change(&mut self, app: &App, next: bool, round: bool) {
        let side = |at: usize, count: usize| if round { (at + 1) % count } else { step(at, count, next) };
        match self.at {
            Item::Mode => {
                self.form.only = side(usize::from(self.form.only), 2) == 1;
                self.before_kept = None;
            }
            Item::Connection => {
                let at = Way::ALL.iter().position(|way| *way == self.via).unwrap_or(0);
                self.via = Way::ALL[side(at, Way::ALL.len())];
            }
            // With nothing here to run it there is no other side.
            Item::Background if app.manager => self.form.background = side(usize::from(!self.form.background), 2) == 0,
            _ => return,
        }
        self.failed = None;
    }

    fn start(&mut self, app: &mut App) {
        if self.counting || !self.ready(app) {
            return;
        }
        self.failed = None;
        if app.now().is_none() {
            return begin(app, self.form.clone(), self.via, self.then, self.anew, false);
        }
        // Counted again: some may have begun since.
        self.counting = true;
        app.jobs.push(Job::Agents);
    }

    /// Does it. `sure`: agents at work here may be stopped by it.
    fn apply(&mut self, app: &mut App, sure: bool) {
        // The first time there is more to do than that: a way on, and a device.
        if self.mode_alone() && !self.first() {
            self.switching = true;
            app.jobs.push(Job::Mode { only: self.form.only });
        } else {
            begin(app, self.form.clone(), self.via, self.then, self.anew, sure);
        }
    }

    // -------------------------------------------------------------- drawing

    /// What is said of the selected row, and whether it is what is wrong.
    fn detail(&self, app: &App, room: usize) -> (Vec<String>, bool) {
        if let Some((_, Some(wrong))) = &self.field {
            return (vec![(*wrong).to_owned()], true);
        }
        if let Some(why) = &self.failed {
            return (wrap(why, room.saturating_sub(3)), true);
        }
        let stops = self.agents.filter(|_| self.changed() && app.now().is_some()).and_then(will_stop);
        let mut lines: Vec<String> = match self.at {
            Item::Mode if self.form.only && stops.is_some() => vec![ONLY_LINES[0].into(), ONLY_SHORT.into()],
            Item::Mode if self.form.only => ONLY_LINES.map(Into::into).into(),
            Item::Mode => NODE_LINES.map(Into::into).into(),
            Item::Connection => vec![match self.via {
                Way::Relay => "From anywhere, encrypted. Nothing else to set up.",
                Way::Tailscale => "Only from devices on your tailnet.",
                Way::Custom => "An https address you run. You type it next.",
                Way::Local => "A browser here, or over SSH. No code to scan.",
            }
            .into()],
            Item::Background => vec![background_line(app, self.form.background)],
            Item::Data => vec!["Where Pill keeps everything.".into()],
            Item::Clients => vec!["Where the hub answers on this machine.".into()],
            Item::User => vec!["The user the service runs as.".into()],
            Item::Relay => vec!["Your own pill.link relay, if you run one.".into()],
            Item::Workspace | Item::Owner | Item::Join | Item::Start => Vec::new(),
        };
        if let Some(stops) = stops {
            let full = lines.len() == 2;
            match lines.last_mut() {
                Some(last) if width(last) + 1 + width(&stops) <= room => {
                    last.push(' ');
                    last.push_str(&stops);
                }
                Some(last) if full => *last = stops,
                _ => lines.push(stops),
            }
        }
        (lines, false)
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        if let Some(asks) = &self.asks {
            let stops = self.agents.and_then(will_stop).unwrap_or_default();
            return asks.draw(app, c, "Restart Pill?", &[stops], "Restart");
        }
        app.bar(c);
        let items = self.items(app);
        let wide = c.wide();
        let room = usize::from(wide.min(c.w().saturating_sub(2)).saturating_sub(6));
        let (lines, wrong) = self.detail(app, room);
        // The title, each row, the detail lines (two rows, whatever they
        // say), and the button.
        let mut pieces: Vec<Piece> = vec![(false, 1)];
        for (at, item) in items.iter().enumerate() {
            match item {
                Item::Start => pieces.extend([(true, lines.len().max(2) as u16), (true, 3)]),
                Item::Mode | Item::Join => pieces.push((true, 1)),
                _ => pieces.push((at > 0 && items[at - 1] == Item::Background, 1)),
            }
        }
        let here = items.iter().position(|item| *item == self.at).unwrap_or(0);
        let focus = if self.at == Item::Start { pieces.len() - 1 } else { here + 1 };
        let (card, at) = c.panel(wide, &pieces, focus);
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        if let Some(y) = at[0] {
            c.put_within(card.left(), y, "Advanced settings", card.right(), strong);
        }
        let relay = self.relay(app);
        let unknown = relay.is_none();
        for (row, item) in items.iter().enumerate() {
            let (Some(y), false) = (at[row + 1], *item == Item::Start) else { continue };
            let selected = *item == self.at;
            if selected {
                c.band(card.x, card.w, y, 1);
            }
            let name = match item {
                Item::Mode => "Mode",
                Item::Connection => "Connection",
                Item::Background => "Background",
                Item::Workspace => "Workspace",
                Item::Owner => "Owner",
                Item::Data => "Data folder",
                Item::Clients => "Listen address",
                Item::User => "Run as",
                Item::Relay => "Relay",
                Item::Join => "Join another hub",
                Item::Start => "",
            };
            // A label is quiet beside its value; what Join does has none.
            let label = match item {
                _ if selected => strong,
                Item::Join => text,
                _ => text2,
            };
            c.put_within(card.left(), y, name, card.x + VALUE + 12, label);
            let (x, limit) = (card.x + VALUE, card.right());
            if let Some((field, _)) = self.field.as_ref().filter(|_| selected) {
                c.field(x, y, limit, field, true);
                continue;
            }
            match item {
                Item::Mode => c.choice(x, y, limit, &MODES, usize::from(self.form.only), selected),
                Item::Connection => {
                    let at = Way::ALL.iter().position(|way| *way == self.via).unwrap_or(0);
                    c.choice(x, y, limit, &Way::ALL.map(Way::name), at, selected);
                }
                Item::Background if app.manager => c.choice(x, y, limit, &["On", "Off"], usize::from(!self.form.background), selected),
                Item::Join => drop(c.right(limit, y, "j", if selected { text } else { text2 })),
                item => {
                    let value = match item {
                        Item::Background => "Off",
                        Item::Workspace => &self.form.workspace,
                        Item::Owner => &self.form.owner,
                        Item::Data => &self.form.data,
                        Item::Clients => &self.form.clients,
                        Item::User => &self.form.user,
                        _ => relay.as_deref().unwrap_or("Kept as it is"),
                    };
                    let quiet = *item == Item::Relay && unknown && !selected;
                    c.put_within(x, y, value, limit, if quiet { text2 } else { text });
                }
            }
        }
        let (details, button) = (at[at.len() - 2], at[at.len() - 1]);
        if let Some(y) = details {
            if wrong {
                c.why(card.left(), y, card.right(), &lines.join(" "));
            } else {
                c.quiet_lines(card.left(), y, card.right(), &lines);
            }
        }
        let (start, ready) = (if self.first() || app.now().is_none() { "Start Pill" } else { "Restart Pill" }, self.ready(app));
        let busy = self.counting || self.switching;
        if let Some(y) = button {
            c.button(card.left(), y, 24, &Button { label: start, key: "s", main: self.at == Item::Start, high: true, quiet: !ready, busy, ..Button::default() });
        }
        if self.field.is_some() {
            return c.footer(&[("Enter", "Keep"), ("Esc", "Put back")]);
        }
        let mut keys = match self.at {
            Item::Start if ready => vec![("Enter", start), ("↑↓", "Move")],
            Item::Start => vec![("↑↓", "Move")],
            Item::Mode | Item::Connection => vec![("←→", "Change"), ("↑↓", "Move")],
            Item::Background if app.manager => vec![("←→", "Change"), ("↑↓", "Move")],
            Item::Background => vec![("↑↓", "Move")],
            Item::Join => vec![("Enter", "Join another hub"), ("↑↓", "Move")],
            _ => vec![("Enter", "Edit"), ("↑↓", "Move")],
        };
        if ready && self.at != Item::Start {
            keys.push(("s", start));
        }
        keys.push(("Esc", "Back"));
        c.footer(&keys);
    }
}

/// Whether there is a workspace where `form` says. Looked at by its name
/// alone, and never opened.
fn made(form: &Form, app: &App) -> bool {
    std::fs::symlink_metadata(form.folder(&app.host).join("record.db")).is_ok()
}
