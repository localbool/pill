//! Home: on the left what can be done, each with how it stands; on the
//! right what is connected.

use super::pair::Answering;
use crate::app::{App, Done, Event, Job, Screen};
use crate::host::{Act, What};
use crate::hub::{Now, Way};
use crate::keys::Key;
use crate::text::{ago, fit_middle, lasted, width};
use crate::theme::Tone;
use crate::ui::{lay, step, Button, Canvas, Card, Mark, INSET, MARGIN};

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
    Service,
    Advanced,
    Join,
    SetUp,
}

fn items(app: &App) -> &'static [Item] {
    if app.now().is_some() {
        &[Item::Pair, Item::Connection, Item::Service, Item::Advanced]
    } else if app.has_hub() {
        &[Item::Start]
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
    pub fn face(&self, app: &App) -> u8 {
        if app.now().is_some() { 0 } else if app.has_hub() { 1 } else { 2 }
    }

    pub fn drawn(&mut self, tick: u64) {
        if let Some(answering) = &mut self.answering {
            answering.drawn(tick);
        }
    }

    pub fn guarding(&self, tick: u64) -> bool {
        self.answering.as_ref().is_some_and(|answering| answering.guarding(tick))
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
        let item = match key {
            Key::Up => return self.selected = step(self.selected, all.len(), false),
            Key::Down => return self.selected = step(self.selected, all.len(), true),
            Key::Tab => return self.selected = (self.selected + 1) % all.len(),
            // Enter stays the selected row's: only these two answer, and
            // they do nothing else while a hub runs that a device can come to.
            Key::Char('a' | 'd') if app.now().is_some() => {
                if let Some(answering) = &mut self.answering {
                    answering.answer(app, *key == Key::Char('a'));
                }
                return;
            }
            Key::Enter => all.get(self.selected).copied(),
            Key::Char(c) if app.now().is_some() => match c {
                'p' => Some(Item::Pair),
                'c' => Some(Item::Connection),
                's' => Some(Item::Service),
                'm' => Some(Item::Advanced),
                'j' => Some(Item::Join),
                _ => None,
            },
            Key::Char(c) if app.has_hub() => match c {
                's' => Some(Item::Start),
                'l' => Some(Item::Log),
                'a' | 'm' => Some(Item::Advanced),
                _ => None,
            },
            Key::Char(c) => match c {
                's' => Some(Item::Service),
                'j' => Some(Item::Join),
                'h' => Some(Item::SetUp),
                _ => None,
            },
            _ => None,
        };
        if let Some(item) = item {
            self.selected = all.iter().position(|other| *other == item).unwrap_or(self.selected);
            self.open(app, item);
        }
    }

    fn open(&mut self, app: &mut App, item: Item) {
        match item {
            Item::Pair => {
                // One that waits is answered whichever way is in use.
                let ready = app.now().is_some_and(|now| now.way() != Way::Local && now.ready(now.way()));
                app.go_pair((self.answering.is_some() && !ready).then_some(Way::Local));
            }
            Item::Connection => app.go_connection(app.now().map(Now::way)),
            Item::Advanced => app.go_advanced(),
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
            // It has no service: how it should run is asked again.
            Item::Start => app.go_advanced(),
        }
    }

    // -------------------------------------------------------------- drawing

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        app.bar(c);
        match app.now() {
            Some(now) => self.draw_hub(app, now, c),
            None if app.has_hub() => self.draw_stopped(c),
            None => self.draw_node(app, c),
        }
    }

    fn draw_hub(&self, app: &App, now: &Now, c: &mut Canvas) {
        let whole = c.w().saturating_sub(2 * MARGIN).min(106);
        let x = (c.w() - whole) / 2;
        let side = if c.w() >= 100 { 34 } else { 30 };
        // Too narrow for both: what can be done, under a device that waits.
        let beside = whole >= side + 2 + 24;
        let (left, mut top) = (Card { x, y: 2, w: if beside { side } else { whole }, h: 0 }, 2);
        let end = c.h().saturating_sub(2);
        let lists = if beside { Card { x: x + side + 2, y: 2, w: whole - side - 2, h: 0 } } else { left };
        let mut from = 2;
        if let Some(answering) = &self.answering {
            from += self.draw_waiting(app, c, lists, answering);
            if !beside {
                top = from;
            }
        }
        self.draw_actions(app, now, c, Card { y: top, ..left });
        if beside {
            draw_lists(app, now, c, Card { y: from, ..lists }, end);
        }
        let verb = match items(app)[self.selected] {
            Item::Pair => "Pair a device",
            Item::Connection => "Connection",
            Item::Service => "Service",
            _ => "Advanced",
        };
        let mut keys = vec![("Enter", verb), ("↑↓", "Move"), ("q", "Quit")];
        if self.answering.as_ref().is_some_and(|answering| answering.device.only.is_none()) {
            keys.splice(0..0, [("a", "Approve"), ("d", "Deny")]);
        }
        c.footer(&keys);
    }

    fn draw_actions(&self, app: &App, now: &Now, c: &mut Canvas, column: Card) {
        let room = c.h().saturating_sub(column.y + 1);
        let (at, _) = lay(&[(false, 3), (true, 2), (true, 2), (true, 2)], room, self.selected);
        let (text, strong, text2) = (c.theme.text(), c.theme.strong(), c.theme.text2());
        if let Some(y) = at[0] {
            let (chosen, waits) = (self.selected == 0, self.answering.is_some());
            c.button(column.x, column.y + y, column.w, &Button { label: "Pair a device", key: "p", main: chosen && !waits, high: chosen && waits, ..Button::default() });
        }
        let rows = [("Connection", now.connection(), "c"), ("Service", service_value(app, What::Hub), "s"), ("Advanced", app.mode_name().into(), "m")];
        for (row, (name, value, key)) in rows.into_iter().enumerate() {
            let Some(y) = at[row + 1].map(|y| column.y + y) else { continue };
            let selected = self.selected == row + 1;
            if selected {
                c.band(column.x, column.w, y, 2);
            }
            c.put_within(column.left(), y, name, column.right(), if selected { strong } else { text });
            let quiet = if selected { text } else { text2 };
            c.right(column.right(), y, key, quiet);
            c.put_within(column.left(), y + 1, &value, column.right(), quiet);
        }
    }

    /// The device that waits, on the brightest card there is; how many rows
    /// it takes.
    fn draw_waiting(&self, app: &App, c: &mut Canvas, card: Card, answering: &Answering) -> u16 {
        let (wants, refusal) = (answering.wants_rows(app, card.room()), answering.refusal(card.room()));
        let said = answering.refused.as_ref().map_or(0, |_| 2 + refusal.len() as u16);
        let only = answering.device.only.as_ref();
        let card = Card { h: 3 + wants + said + if only.is_some() { 2 } else { 4 }, ..card };
        c.card(card, Tone::Control);
        let text = c.theme.text();
        let mut y = card.y + 1;
        answering.draw_wants(app, c, card, y);
        y += wants;
        let left = format!("Expires {}", answering.left(app));
        let x = c.right(card.right(), y, &left, text);
        c.put_within(card.left(), y, &answering.device.about, x.saturating_sub(1), text);
        y += 2;
        if said > 0 {
            answering.draw_refusal(c, card, y);
            y += said;
        }
        match only {
            Some(only) => drop(c.put_within(card.left(), y, &format!("Only {only} can approve"), card.right(), text)),
            None => answering.draw_buttons(app, c, card, y, (18, 16), false),
        }
        card.h
    }

    fn draw_stopped(&self, c: &mut Canvas) {
        const WIDE: u16 = 66;
        let room = usize::from(WIDE.min(c.w().saturating_sub(2)).saturating_sub(9));
        let why = self.failed.as_deref().map_or_else(|| vec!["Your devices can't reach it until it starts".to_owned()], |why| crate::text::wrap(why, room));
        let (card, at) = c.panel(WIDE, &[(false, 1), (false, why.len() as u16), (true, 3)], 2);
        let strong = c.theme.strong();
        let (mark, said) = if self.starting { (Mark::Busy, "Starting") } else { (Mark::Fault, "Pill isn't running") };
        if let Some(y) = at[0] {
            c.mark(card.left(), y, mark);
            c.put_within(card.left() + 3, y, said, card.right(), strong);
        }
        if let Some(y) = at[1] {
            c.quiet_lines(card.left() + 3, y, card.right(), &why);
        }
        if let Some(y) = at[2] {
            c.button(card.left(), y, 25, &Button { label: "Start Pill", key: "Enter", main: true, busy: self.starting, ..Button::default() });
            let x = c.keycap_on_card(card.left() + 28, y + 1, "l", "Log");
            c.keycap_on_card(x + 3, y + 1, "a", "Advanced settings");
        }
        c.footer(&[("q", "Quit")]);
    }

    fn draw_node(&self, app: &App, c: &mut Canvas) {
        let rows = [("Service", "s"), ("Join another hub", "j"), ("Set up a hub here", "h")];
        let wide = c.wide();
        let (card, at) = c.panel(wide, &[(false, 1), (true, 1), (false, 1), (true, 1), (false, 1), (false, 1)], self.selected + 3);
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        if let Some(y) = at[0] {
            c.put_within(card.left(), y, &app.host.name, card.right(), strong);
        }
        let hub = app.watched.node_service.written.as_ref().and_then(|w| w.env.get("PILL_HUB")).map(|hub| hub_name(hub)).unwrap_or_default();
        let lost = !app.watched.node_connected;
        for (row, (name, value)) in [("Hub", format!("{hub} · {}", if lost { "Reconnecting" } else { "Connected" })), ("Service", service_value(app, What::Node))].into_iter().enumerate() {
            let Some(y) = at[row + 1] else { continue };
            c.put_within(card.left(), y, name, card.right(), text2);
            c.put_within(card.x + 20, y, &value, card.right(), text);
        }
        for (row, (name, key)) in rows.into_iter().enumerate() {
            let Some(y) = at[row + 3] else { continue };
            let selected = row == self.selected;
            if selected {
                c.band(card.x, card.w, y, 1);
            }
            c.put_within(card.left(), y, name, card.right(), if selected { strong } else { text });
            c.right(card.right(), y, key, if selected { text } else { text2 });
        }
        c.footer(&[("Enter", rows[self.selected.min(2)].0), ("↑↓", "Move"), ("q", "Quit")]);
    }
}

/// `atlas` out of `ws://atlas.tail1a2b3.ts.net:7421`; an address as it is.
pub fn hub_name(address: &str) -> String {
    let host = crate::join::host_of(address);
    if host.parse::<std::net::IpAddr>().is_ok() { host.to_owned() } else { host.split('.').next().unwrap_or(host).to_owned() }
}

/// How close a list is: a blank row under its heading, one between its
/// entries, and a second row to each.
#[derive(Clone, Copy)]
struct Close {
    under: u16,
    between: u16,
    each: u16,
}

const CLOSE: [Close; 4] = [Close { under: 1, between: 1, each: 2 }, Close { under: 1, between: 0, each: 2 }, Close { under: 0, between: 0, each: 2 }, Close { under: 0, between: 0, each: 1 }];

impl Close {
    /// A card's rows with `count` in it.
    fn rows(self, count: usize) -> u16 {
        let count = count as u16;
        // An empty one is its heading alone.
        3 + if count == 0 { 0 } else { self.under + count * self.each + (count - 1) * self.between }
    }
}

struct Entry {
    name: String,
    about: String,
    when: String,
}

/// The devices and the machines, one card under the other, as close as they
/// have to be to fit above `end`.
fn draw_lists(app: &App, now: &Now, c: &mut Canvas, at: Card, end: u16) {
    let devices: Vec<Entry> = now.devices.iter().map(|device| Entry { name: device.name.clone(), about: device.about.clone(), when: device.paired(app.wall) }).collect();
    let machines: Vec<Entry> = now
        .machines
        .iter()
        .map(|machine| Entry {
            name: machine.name.clone(),
            about: if machine.here { format!("{} · This machine", machine.os).trim_start_matches(" · ").to_owned() } else { machine.os.clone() },
            when: match (machine.held, machine.online) {
                (Some(held), _) => held.to_owned(),
                (None, true) => "Online".into(),
                (None, false) => machine.last_seen.map_or_else(|| "Offline".into(), |seen| ago(Some(seen), app.wall)),
            },
        })
        .collect();
    let room = end.saturating_sub(at.y);
    let close = CLOSE.into_iter().find(|close| close.rows(devices.len()) + close.rows(machines.len()) <= room);
    let (close, shown) = match close {
        Some(close) => (close, (devices.len(), machines.len())),
        None => {
            // What fits, a row each; the machines keep half of it at least.
            let rows = usize::from(room.saturating_sub(6));
            let for_machines = machines.len().min((rows / 2).max(rows.saturating_sub(devices.len())));
            // One row for several would say `3 more` than none: the heading
            // says how many there are.
            let some = |rows: usize, count: usize| if rows < 2 && count > rows { 0 } else { rows };
            (CLOSE[3], (some(rows - for_machines, devices.len()), some(for_machines, machines.len())))
        }
    };
    // What the times beside them are, where there are any.
    let paired = if devices.is_empty() || shown.0 == 0 { "" } else { "Paired" };
    let first = draw_list(c, at, "Devices", paired, &devices, close, shown.0);
    draw_list(c, Card { y: at.y + first, ..at }, "Machines", "", &machines, close, shown.1);
}

/// One of them, in `rows` entries' room at the most; how many rows it takes.
fn draw_list(c: &mut Canvas, at: Card, title: &str, right: &str, all: &[Entry], close: Close, rows: usize) -> u16 {
    let shown = if all.len() <= rows { all.len() } else { rows.saturating_sub(1) };
    let card = Card { h: close.rows(all.len().min(rows)), ..at };
    c.card(card, Tone::Panel);
    let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
    let mut y = card.y + 1;
    let x = c.put_within(card.left(), y, title, card.right(), strong);
    c.put_within(x + 1, y, &all.len().to_string(), card.right(), text2);
    c.right(card.right(), y, right, text2);
    y += 1 + close.under;
    for entry in &all[..shown] {
        let x = c.right(card.right(), y, &entry.when, text);
        // Cut in its middle: two that differ at the end stay two.
        let room = usize::from(x.saturating_sub(card.left() + if entry.when.is_empty() { 0 } else { 2 }));
        c.put_within(card.left(), y, &fit_middle(&entry.name, room), card.right(), text);
        if close.each == 2 {
            c.put_within(card.left(), y + 1, &entry.about, card.right(), text2);
        }
        y += close.each + close.between;
    }
    if shown < all.len() && rows > 0 {
        c.put_within(card.left(), y, &format!("{} more", all.len() - shown), card.right(), text2);
    }
    debug_assert!(width(title) + usize::from(INSET) < usize::from(card.w.max(20)));
    card.h
}
