//! Welcome, where one key is the whole setup, and what that key does: its
//! three promises tick off in place, and the code to scan follows.

use std::path::PathBuf;

use super::ask::{will_stop, Question};
use super::pair::Pair;
use crate::app::{App, Copied, Done, Event, Job, Screen, GUARD_MS};
use crate::hub::{Relay, Way};
use crate::keys::Key;
use crate::setup::{Fix, Form, Said, Step};
use crate::text::wrap;
use crate::ui::{Button, Canvas, Card, Mark, LOCKUP, MARGIN};

/// How long `✓ Connected` is shown before the code takes its place.
pub const HELD_MS: u64 = 600;
/// How long pill.link is waited for before another way is offered. The hub
/// goes on trying all the same.
const PATIENCE_MS: u64 = 20_000;
/// How long after it was turned off and on the hub may still be heard to say
/// how it was before that.
const SETTLES_MS: u64 = 1500;
/// How long a hub that is up is waited for to be heard of.
const HEARD_MS: u64 = 5000;
const LINE: &str = "A private workspace for AI agents, on your own machine";
const DEVICES: &str = "Your devices";

/// The faces of [`Starting`].
pub const STAGE: u8 = 0;
const FAILED: u8 = 1;
const ASKS: u8 = 2;

pub struct Welcome {
    form: Form,
    /// The button, then the two keys under it.
    at: usize,
    /// When it was first in sight.
    seen: Option<u64>,
}

/// What `Always on` comes to here.
fn always(app: &App, background: bool) -> (&'static str, &'static str) {
    let value = match (background && app.manager, app.host.root(), app.host.mac) {
        (false, ..) => return ("Running here", "Runs until you close this window"),
        (_, true, _) => "Starts with the machine",
        (_, _, true) => "Starts when you log in",
        _ => "Keeps running after you log out",
    };
    ("Always on", value)
}

/// The same as a sentence, for where the background is turned on and off.
pub fn background_line(app: &App, background: bool) -> String {
    match (app.manager, app.host.mac) {
        (false, true) => "No launchd here. Runs until you close this window.".into(),
        (false, false) => "No systemd here. Runs until you close this window.".into(),
        _ => format!("{}.", always(app, background).1),
    }
}

impl Welcome {
    pub fn new(app: &App) -> Welcome {
        Welcome { form: Form::of(&app.host, app.manager, &app.given), at: 0, seen: None }
    }

    pub fn drawn(&mut self, tick: u64) {
        self.seen.get_or_insert(tick);
    }

    /// Whether Enter counts: it opens this machine to the outside, which is
    /// said here, so one pressed before that could be read (as the installer
    /// was still downloading) is not taken for a yes.
    fn open(&self, tick: u64) -> bool {
        self.seen.is_some_and(|seen| tick.saturating_sub(seen) >= GUARD_MS)
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        let Event::Key(key) = event else { return };
        let pressed = match key {
            Key::Enter if !self.open(app.tick) => return,
            Key::Enter => ['s', 'a', 'j'][self.at],
            Key::Char(c) => *c,
            Key::Tab => return self.at = (self.at + 1) % 3,
            Key::Down => return self.at = self.at.max(1),
            Key::Up => return self.at = 0,
            Key::Right if self.at > 0 => return self.at = 2,
            Key::Left if self.at > 0 => return self.at = 1,
            Key::Esc if app.has_node() => return app.go_home(),
            _ => return,
        };
        match pressed {
            's' if *key == Key::Enter => begin(app, self.form.clone(), Way::Relay, Then::Pair, true, false),
            'a' => app.go_advanced(),
            'j' => app.go(Screen::Join(super::join::Form::new(app))),
            _ => {}
        }
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        let stage = Stage::of(c, 3);
        stage.draw(app, c);
        let (name, value) = always(app, self.form.background);
        let rows = [(name, value), ("From anywhere", "Reach it through pill.link, encrypted"), (DEVICES, "Scan a QR code to add your phone or browser")];
        for (at, (name, value)) in rows.into_iter().enumerate() {
            stage.row(c, at as u16, Mark::None, name, true, value, false);
        }
        stage.button(c, &Button { label: "Start Pill", key: "Enter", main: self.at == 0, ..Button::default() });
        c.keycaps(stage.keys, &[("a", "Advanced settings"), ("j", "Join an existing hub")], self.at.checked_sub(1));
    }
}

/// Where everything on a stage is: centred both ways, a card in the middle.
struct Stage {
    /// The logo's first row, where there is room for it.
    lockup: Option<u16>,
    line: Option<u16>,
    card: Card,
    /// A blank row between the card's rows.
    airy: bool,
    button: u16,
    keys: u16,
}

impl Stage {
    /// For a card of `rows` rows, three or a few more: those push down what
    /// is under them, and nothing over them moves.
    fn of(c: &Canvas, rows: u16) -> Stage {
        let (w, h) = (c.w(), c.h());
        let more = rows.saturating_sub(3);
        let wide = 70.min(w.saturating_sub(2));
        let card = |y: u16, h: u16| Card { x: (w - wide.min(w)) / 2, y, w: wide, h };
        if w >= LOCKUP + 8 && h >= 22 + more {
            let airy = h >= 29 + more;
            let (tall, below) = if airy { (9 + more, 10) } else { (5 + more, 9) };
            let top = (h - 1 - (if airy { 26 } else { 20 })) / 2;
            let after = top + below + tall;
            let button = after + if airy { 2 } else { 1 };
            return Stage { lockup: Some(top), line: Some(top + 7), card: card(top + below, tall), airy, button, keys: button + 4 };
        }
        // The bar in the logo's place, and with even less room, only what is
        // needed to go on.
        let tall = rows + 2;
        if h >= rows + 15 {
            let top = 2 + (h - tall - 12) / 2;
            let button = top + 3 + tall;
            return Stage { lockup: None, line: Some(top), card: card(top + 2, tall), airy: false, button, keys: button + 4 };
        }
        if h >= tall + 10 {
            let top = 2 + (h - tall - 10) / 2;
            return Stage { lockup: None, line: Some(top), card: card(top + 1, tall), airy: false, button: top + 1 + tall, keys: top + 5 + tall };
        }
        let button = (1 + tall).min(h.saturating_sub(5));
        Stage { lockup: None, line: None, card: card(1, tall), airy: false, button, keys: button + 3 }
    }

    fn draw(&self, app: &App, c: &mut Canvas) {
        let text2 = c.theme.text2();
        match self.lockup {
            Some(y) => {
                c.lockup(y);
                let last = c.h().saturating_sub(1);
                c.quiet(MARGIN, last, &app.version());
                c.keycap(c.w().saturating_sub(MARGIN + 8), last, "q", "Quit", false);
            }
            None => {
                app.bar(c);
                c.footer(&[("q", "Quit")]);
            }
        }
        if let Some(y) = self.line {
            c.centred(y, LINE, text2);
        }
        c.card(self.card, crate::theme::Tone::Panel);
    }

    /// The row of the card's `at`th line.
    fn y(&self, at: u16) -> u16 {
        if self.airy { self.card.y + 2 + at * 2 } else { self.card.y + 1 + at }
    }

    /// `now`: the value says how it is, not what it will be.
    #[allow(clippy::too_many_arguments)]
    fn row_at(&self, c: &mut Canvas, y: u16, mark: Mark, name: &str, begun: bool, value: &str, now: bool) {
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        c.mark(self.card.x + 3, y, mark);
        c.put_within(self.card.x + 6, y, name, self.card.x + 22, if begun { strong } else { text2 });
        // Up to the card's last column but one, where it is a narrow one.
        c.put_within(self.card.x + 23, y, value, self.card.right() + 2, if now { text } else { text2 });
    }

    #[allow(clippy::too_many_arguments)]
    fn row(&self, c: &mut Canvas, at: u16, mark: Mark, name: &str, begun: bool, value: &str, now: bool) {
        self.row_at(c, self.y(at), mark, name, begun, value, now);
    }

    fn button(&self, c: &mut Canvas, button: &Button) {
        let wide = 28.min(c.w());
        c.button((c.w() - wide) / 2, self.button, wide, button);
    }
}

/// Where setting up leads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Then {
    /// The first time: a device is paired next.
    Pair,
    /// A hub that was here, changed or started.
    Home,
}

/// Starts setting up. `anew`: `pill` was opened with no hub here, whatever the
/// folder now named has. `sure`: agents at work here may be stopped by it.
pub fn begin(app: &mut App, form: Form, via: Way, then: Then, anew: bool, sure: bool) {
    app.first_time |= then == Then::Pair;
    if then == Then::Pair {
        app.begun.push(form.folder(&app.host));
    }
    app.jobs.push(Job::SetUp { form: form.clone(), sure, unheard: app.unheard });
    app.go(Screen::Starting(Starting::new(form, via, then, anew)));
}

/// What keeps pill.link from being used, once that is worth a word.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Offline {
    /// It does not answer, or not yet: the hub goes on trying.
    Trying,
    /// Another hub has this one's place there.
    Replaced,
    /// The hub would not turn it on.
    Refused(String),
}

/// pill.link turned off and on by a person: until that is done and heard of,
/// what the hub says of it is how it was before.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Again {
    Asked,
    /// It was done at this tick.
    Done(u64),
}

/// Why it didn't start, what to change for it, and the end of its log.
struct Failed {
    why: String,
    fix: Option<Fix>,
    log: Vec<String>,
}

pub struct Starting {
    form: Form,
    via: Way,
    then: Then,
    anew: bool,
    /// Since when the hub is set up and answers.
    up: Option<u64>,
    /// All of `Always on` is so.
    runs: bool,
    /// It would stop with a logout, and only an administrator can have it
    /// otherwise.
    admin: bool,
    /// Gone on from all the same.
    passed: bool,
    looked: u64,
    /// When pill.link was asked for, and since when it is there.
    turned: Option<u64>,
    connected: Option<u64>,
    again: Option<Again>,
    offline: Option<Offline>,
    /// The next screen, until it has a code to show.
    pair: Option<Box<Pair>>,
    failed: Option<Failed>,
    /// It stops what runs here, which is asked first.
    stops: Option<(Question, String)>,
    copied: Option<(u64, bool)>,
}

impl Starting {
    fn new(form: Form, via: Way, then: Then, anew: bool) -> Starting {
        Starting { form, via, then, anew, up: None, runs: false, admin: false, passed: false, looked: 0, turned: None, again: None, connected: None, offline: None, pair: None, failed: None, stops: None, copied: None }
    }

    /// Where its hub's data is.
    pub fn folder(&self, app: &App) -> PathBuf {
        self.form.folder(&app.host)
    }

    pub fn face(&self) -> u8 {
        match (&self.failed, &self.stops) {
            (Some(_), _) => FAILED,
            (_, Some(_)) => ASKS,
            _ => STAGE,
        }
    }

    pub fn waits_for(&self, ask: u64) -> bool {
        self.pair.as_ref().is_some_and(|pair| pair.waits_for(ask))
    }

    pub fn unused(&self) -> Option<String> {
        self.pair.as_ref()?.unused()
    }

    /// Whether the logout is still to be answered.
    fn held(&self) -> bool {
        self.admin && !self.runs && !self.passed
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        if let Some(pair) = &mut self.pair {
            pair.on(app, event);
            if pair.has_begun() {
                if let Some(pair) = self.pair.take() {
                    app.go(Screen::Pair(*pair));
                }
            }
            return;
        }
        match event {
            Event::Done(Done::SetUp(said)) => self.said(app, said),
            Event::Done(Done::Lingers(true)) if self.admin => self.runs = true,
            Event::Done(Done::Turned(done)) => {
                self.again = self.again.filter(|_| done.is_ok()).map(|_| Again::Done(app.tick));
                if let Err(why) = done {
                    self.offline = Some(Offline::Refused(why.clone()));
                }
            }
            Event::Done(Done::Copied(to)) => self.copied = Some((app.tick + 2000, *to == Copied::Here)),
            Event::Tick => self.tick(app),
            Event::Key(key) => self.key(app, key),
            _ => {}
        }
    }

    fn said(&mut self, app: &mut App, said: &Said) {
        match said {
            Said::Began(Step::Hub) => app.unheard = true,
            Said::Began(_) => {}
            Said::Done(Step::Hub, _) => {
                app.blinked = Some(app.tick);
                app.unheard = false;
                // It is looked for where it is from here on: one with no
                // service has nothing else that says so. Not before it runs,
                // or a start that failed would hide the hub that is here.
                app.given.data = Some(self.folder(app));
            }
            // Said as `pill` ends (`App::warned`): this screen goes on by
            // itself, before it could be read here.
            Said::Done(..) | Said::Warned(_) => {}
            Said::Failed { why, fix, log, .. } => self.failed = Some(Failed { why: why.clone(), fix: *fix, log: log.clone() }),
            Said::Stops(agents) => self.stops = will_stop(*agents).map(|stops| (Question::default(), stops)),
            Said::NeedsAdmin => (self.up, self.admin) = (Some(app.tick), true),
            Said::Finished => (self.up, self.runs) = (Some(app.tick), true),
        }
        self.tick(app);
    }

    fn tick(&mut self, app: &mut App) {
        if self.copied.is_some_and(|(until, _)| until <= app.tick) {
            self.copied = None;
        }
        let Some(up) = self.up else { return };
        if self.then == Then::Home {
            // Once it is heard of; one that is not says why on Home.
            if app.now().is_some() || app.tick.saturating_sub(up) >= HEARD_MS {
                app.go_home();
            }
            return;
        }
        if self.admin && !self.runs && app.tick.saturating_sub(self.looked) >= 2000 {
            self.looked = app.tick;
            app.jobs.push(Job::Linger);
        }
        match self.via {
            Way::Relay => self.relay(app),
            // Connection asks for what these still need.
            Way::Tailscale | Way::Custom if !self.held() => app.go_connection(Some(self.via)),
            Way::Local if !self.held() && app.now().is_some() => self.pair = Some(Box::new(Pair::new(app, Way::Local))),
            _ => {}
        }
    }

    /// Turns pill.link on, waits for it, and goes on once it is there, as
    /// soon as it is, whatever was said meanwhile.
    fn relay(&mut self, app: &mut App) {
        let Some(now) = app.now() else { return };
        let (on, relay, ready) = (now.relay_on, now.relay, now.ready(Way::Relay));
        let since = match self.turned {
            Some(since) => since,
            None => {
                if !on {
                    app.jobs.push(Job::Turn { way: Way::Relay, on: true, again: false });
                }
                self.turned = Some(app.tick);
                app.tick
            }
        };
        match self.again {
            Some(Again::Asked) => return,
            Some(Again::Done(at)) if matches!(relay, Relay::Error | Relay::Replaced) && app.tick.saturating_sub(at) < SETTLES_MS => return,
            _ => self.again = None,
        }
        if ready {
            self.offline = None;
            let at = *self.connected.get_or_insert(app.tick);
            if app.tick.saturating_sub(at) >= HELD_MS && !self.held() {
                self.pair = Some(Box::new(Pair::new(app, Way::Relay)));
            }
            return;
        }
        self.connected = None;
        match relay {
            Relay::Replaced => self.offline = Some(Offline::Replaced),
            Relay::Error if self.offline.is_none() => self.offline = Some(Offline::Trying),
            _ if self.offline == Some(Offline::Replaced) => self.offline = None,
            _ if self.offline.is_none() && app.tick.saturating_sub(since) >= PATIENCE_MS => self.offline = Some(Offline::Trying),
            _ => {}
        }
    }

    /// Has the hub try pill.link now: turned off and on, it dials at once,
    /// where by itself it waits up to half a minute between two tries.
    fn try_now(&mut self, app: &mut App) {
        self.offline = None;
        self.turned = Some(app.tick);
        self.again = Some(Again::Asked);
        app.jobs.push(Job::Turn { way: Way::Relay, on: true, again: true });
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        if let Some((question, _)) = &mut self.stops {
            match question.key(key) {
                Some(true) => begin(app, self.form.clone(), self.via, self.then, self.anew, true),
                Some(false) => self.advanced(app),
                None => {}
            }
            return;
        }
        if let Some(Failed { log, .. }) = &self.failed {
            match key {
                Key::Enter | Key::Char('r') => begin(app, self.form.clone(), self.via, self.then, self.anew, false),
                Key::Char('l') if !log.is_empty() => {
                    let start = Starting { failed: self.failed.take(), ..Starting::new(self.form.clone(), self.via, self.then, self.anew) };
                    let log = super::service::View::log_of(app, start);
                    app.go(Screen::Service(log));
                }
                Key::Char('a') | Key::Esc => self.advanced(app),
                _ => {}
            }
            return;
        }
        match (&self.offline, key) {
            (_, Key::Char('c')) if self.held() => app.jobs.push(Job::Copy(app.host.linger_command())),
            (Some(Offline::Replaced), Key::Enter) | (Some(_), Key::Char('r')) => self.try_now(app),
            (Some(_), Key::Enter | Key::Char('v')) => app.go_connection(Some(Way::Tailscale)),
            (Some(_), Key::Esc) => app.go_home(),
            (None, Key::Enter) if self.held() => {
                self.passed = true;
                self.tick(app);
            }
            _ => {}
        }
    }

    fn advanced(&self, app: &mut App) {
        let screen = super::advanced::Advanced::again(self.form.clone(), self.via, self.then, self.anew, self.failed.as_ref().and_then(|failed| failed.fix), app);
        app.go(Screen::Advanced(screen));
    }

    // -------------------------------------------------------------- drawing

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        if let Some((question, stops)) = &self.stops {
            return question.draw(app, c, "Restart Pill?", std::slice::from_ref(stops), "Restart");
        }
        if let Some(failed) = &self.failed {
            return draw_failed(app, c, failed);
        }
        let logs_out = self.admin && !self.runs;
        let stage = Stage::of(c, 3 + u16::from(logs_out));
        stage.draw(app, c);
        let name = always(app, self.form.background).0;
        let mut y = stage.y(0);
        if logs_out {
            stage.row_at(c, y, Mark::Fault, name, true, "Stops when you log out. To keep it running:", true);
            y += 1;
            c.put_within(stage.card.x + 23, y, &app.host.linger_command(), stage.card.right(), c.theme.text());
        } else {
            let (mark, value) = if self.runs { (Mark::Ok, "Running") } else { (Mark::Busy, "Starting") };
            stage.row_at(c, y, mark, name, true, value, true);
        }
        let step = if stage.airy { 2 } else { 1 };
        y += step;
        let way = match self.via {
            Way::Relay => "From anywhere",
            Way::Tailscale => "Your tailnet",
            Way::Custom => "Your address",
            Way::Local => "This machine",
        };
        let (mark, value) = self.reach();
        stage.row_at(c, y, mark, way, mark != Mark::None, &value, true);
        y += step;
        let (mark, value) = if self.pair.is_some() { (Mark::Busy, "Making a code") } else { (Mark::None, "") };
        stage.row_at(c, y, mark, DEVICES, mark != Mark::None, value, true);

        let copy = ("c", if matches!(self.copied, Some((_, true))) { "Copied" } else { "Copy command" });
        let button = match &self.offline {
            Some(Offline::Replaced) => ("Take it back", "Enter"),
            Some(_) => ("Connect another way", "v"),
            None if self.held() => ("Continue", "Enter"),
            None => return,
        };
        stage.button(c, &Button { label: button.0, key: button.1, main: true, ..Button::default() });
        let mut keys = Vec::new();
        match &self.offline {
            Some(Offline::Replaced) => keys.extend([("v", "Connect another way"), ("Esc", "Open dashboard")]),
            Some(_) => keys.extend([("r", "Try now"), ("Esc", "Open dashboard")]),
            None => {}
        }
        if self.held() {
            keys.push(copy);
        }
        c.keycaps(stage.keys, &keys, None);
    }

    /// How the hub is reached, once it is up.
    fn reach(&self) -> (Mark, String) {
        match (self.via, &self.offline) {
            _ if self.up.is_none() || self.then == Then::Home => (Mark::None, String::new()),
            (Way::Relay, Some(Offline::Trying)) => (Mark::Fault, "Can't reach pill.link. Trying again".into()),
            (Way::Relay, Some(Offline::Replaced)) => (Mark::Fault, "Another hub with this key took over".into()),
            (Way::Relay, Some(Offline::Refused(why))) => (Mark::Fault, why.clone()),
            (Way::Relay, None) if self.connected.is_some() || self.pair.is_some() => (Mark::Ok, if self.held() { "Connected to pill.link" } else { "Connected" }.into()),
            (Way::Relay, None) => (Mark::Busy, "Connecting to pill.link".into()),
            (Way::Local, _) => (Mark::Ok, "Ready".into()),
            _ => (Mark::None, String::new()),
        }
    }
}

/// It didn't start: why, whole, what to do about it, and the end of its log.
fn draw_failed(app: &App, c: &mut Canvas, Failed { why, fix, log }: &Failed) {
    app.bar(c);
    let wide = c.wide();
    let room = usize::from(wide.min(c.w().saturating_sub(2)).saturating_sub(9));
    let most = if c.h() >= 30 { 8 } else { 4 };
    let log = &log[log.len().saturating_sub(most)..];
    let under = match fix {
        Some(Fix::Address) => "Choose another one in Advanced settings, under Listen address.",
        Some(Fix::Folder) => "Choose another one in Advanced settings, under Data folder.",
        None => "",
    };
    let under = if under.is_empty() { Vec::new() } else { wrap(under, room) };
    let rows = (wrap(why, room).len() + under.len()) as u16;
    let pieces = [(false, 1), (true, rows), (!log.is_empty(), log.len() as u16), (true, 3)];
    let (card, at) = c.panel(wide, &pieces, 3);
    let strong = c.theme.strong();
    if let Some(y) = at[0] {
        c.put_within(card.left(), y, "Pill didn't start", card.right(), strong);
    }
    if let Some(y) = at[1] {
        let y = c.why(card.left(), y, card.right(), why);
        c.quiet_lines(card.left() + 3, y, card.right(), &under);
    }
    if let Some(y) = at[2] {
        c.quiet_lines(card.left(), y, card.right(), log);
    }
    if let Some(y) = at[3] {
        c.button(card.left(), y, 24, &Button { label: "Try again", key: "Enter", main: true, ..Button::default() });
        let mut x = card.left() + 27;
        // With nothing written there is no log to open.
        if !log.is_empty() {
            x = c.keycap_on_card(x, y + 1, "l", "Full log") + 3;
        }
        c.keycap_on_card(x, y + 1, "a", "Advanced settings");
    }
    c.footer(&[("q", "Quit")]);
}
