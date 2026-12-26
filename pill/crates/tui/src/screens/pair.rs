//! Pair a device: the code and the link, then the device that used it.

use ratatui::style::Style;

use crate::app::{App, Copied, Done, Event, Job, GUARD_MS};
use crate::hub::{Link, Relay, Waiting, Way};
use crate::keys::Key;
use crate::qr::{Code, Layout, COMFORTABLE, COMPACT};
use crate::text::{countdown, fit, width, wrap};
use crate::ui::{link_rows, Canvas, Mark, Row, KEY, NAME, VALUE};

#[derive(Clone, Debug, PartialEq, Eq)]
enum Stage {
    Making,
    Showing,
    Failed(String),
    Expired,
    /// A device turned away or gone, said for a moment.
    Gone { said: String, until: u64 },
    Paired { name: String, about: String },
}

/// A device being answered. It never changes under a finger on its way to a
/// key: others wait behind it.
#[derive(Clone, Debug)]
pub struct Answering {
    pub device: Waiting,
    /// When it was first in sight: drawn, and not only heard of.
    seen: Option<u64>,
    pub sent: bool,
    pub refused: Option<String>,
}

impl Answering {
    pub fn new(device: Waiting) -> Answering {
        Answering { device, seen: None, sent: false, refused: None }
    }

    pub fn drawn(&mut self, tick: u64) {
        self.seen.get_or_insert(tick);
    }

    /// Whether a key may answer it now.
    pub fn open(&self, tick: u64) -> bool {
        !self.sent && self.device.only.is_none() && self.seen.is_some_and(|seen| tick.saturating_sub(seen) >= GUARD_MS)
    }

    pub fn answer(&mut self, app: &mut App, approve: bool) {
        if self.open(app.tick) {
            self.sent = true;
            self.refused = None;
            app.jobs.push(Job::Answer { request: self.device.id.clone(), approve });
        }
    }

    /// Who asks, in bold, and as whom. A device names itself, at any
    /// length: its name is cut, never the account it asks for.
    pub fn draw_wants(&self, app: &App, c: &mut Canvas, y: u16) {
        const LEAST: usize = 8;
        let owner = app.now().map(|now| now.owner.clone()).filter(|name| !name.is_empty()).unwrap_or_else(|| "you".into());
        let row = usize::from(c.w().min(80).saturating_sub(2 + NAME));
        let wants = " wants to sign in as ";
        let rest = format!("{wants}{}", fit(&owner, row.saturating_sub(width(wants) + LEAST)));
        let strong = c.theme.strong();
        let x = c.put(NAME, y, &fit(self.device.name(), row.saturating_sub(width(&rest)).min(40)), strong);
        c.put(x, y, &rest, Style::new());
    }

    pub fn left(&self, app: &App) -> String {
        format!("in {}", countdown(self.device.expires_at - app.wall))
    }

    /// How it went, taken in if it is about this device.
    pub fn told(&mut self, request: &str, result: &Result<(), String>) -> bool {
        if request != self.device.id {
            return false;
        }
        if let Err(why) = result {
            self.sent = false;
            self.refused = Some(why.clone());
        }
        true
    }
}

/// What a copy key shows for a moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CopySaid {
    key: char,
    to: Option<Copied>,
    until: u64,
}

pub struct Pair {
    via: Way,
    setup: bool,
    /// The last link asked for: only that one is shown.
    asked: u64,
    link: Option<Link>,
    /// The one a new link is to replace: still good until the new one is
    /// made, and to be ended if it never is.
    old: Option<String>,
    code: Option<Code>,
    stage: Stage,
    link_only: bool,
    answering: Option<Answering>,
    copied: Option<CopySaid>,
    selected: usize,
}

const DAY_MS: i64 = 86_400_000;

impl Pair {
    /// The screen, and a link asked for it.
    pub fn new(app: &mut App, via: Way, setup: bool) -> Pair {
        Pair { via, setup, asked: app.ask_link(via, None), link: None, old: None, code: None, stage: Stage::Making, link_only: false, answering: None, copied: None, selected: 0 }
    }

    /// Whether this is the link it waits for.
    pub fn waits_for(&self, ask: u64) -> bool {
        self.asked == ask && self.link.is_none()
    }

    pub fn drawn(&mut self, tick: u64) {
        if let Some(answering) = &mut self.answering {
            answering.drawn(tick);
        }
    }

    /// The link shown, or the one before it that still stands, if no device
    /// waits on it and none was let in by it.
    pub fn unused(&self) -> Option<String> {
        let link = self.link.as_ref().map(|link| &link.enrollment).or(self.old.as_ref())?;
        let held = self.answering.as_ref().is_some_and(|a| a.device.enrollment == *link);
        (!held).then(|| link.clone())
    }

    fn new_link(&mut self, app: &mut App) {
        self.old = self.link.take().map(|link| link.enrollment).or(self.old.take());
        self.code = None;
        self.link_only = false;
        self.stage = Stage::Making;
        self.asked = app.ask_link(self.via, self.old.clone());
    }

    fn spent(&mut self, enrollment: &str) {
        if self.link.as_ref().is_some_and(|link| link.enrollment == enrollment) {
            self.link = None;
            self.code = None;
        }
        self.old.take_if(|old| old == enrollment);
    }

    /// The device answered or gone: its word for a moment, then a link.
    fn gone(&mut self, app: &App, said: String) {
        self.stage = Stage::Gone { said, until: app.tick + 3000 };
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        match event {
            Event::Tick => self.tick(app),
            Event::Key(key) => self.key(app, key),
            // An error of one asked for before is of no interest now.
            Event::Done(Done::Link { ask, made }) if *ask == self.asked => match made {
                Ok(link) => {
                    self.code = Code::of(&link.url);
                    self.old = None;
                    self.link = Some(link.clone());
                    self.stage = Stage::Showing;
                }
                Err(why) => self.stage = Stage::Failed(why.clone()),
            },
            Event::Done(Done::Answered { request, approve, result }) => {
                let Some(mut answering) = self.answering.take() else { return };
                if !answering.told(request, result) || result.is_err() {
                    self.answering = Some(answering);
                    return;
                }
                let device = answering.device;
                self.spent(&device.enrollment);
                self.selected = 0;
                if *approve {
                    self.stage = Stage::Paired { name: short(&device), about: device.about };
                } else {
                    self.gone(app, format!("Denied {}", short(&device)));
                }
            }
            Event::Done(Done::Copied(to)) => {
                if let Some(copied) = &mut self.copied {
                    copied.to = Some(*to);
                    copied.until = app.tick + 2000;
                }
            }
            _ => {}
        }
    }

    fn tick(&mut self, app: &mut App) {
        if self.copied.is_some_and(|c| c.until <= app.tick) {
            self.copied = None;
        }
        let waiting = app.now().map(|now| now.waiting.clone());
        if let (Some(answering), Some(waiting)) = (&mut self.answering, &waiting) {
            match waiting.iter().find(|w| w.id == answering.device.id) {
                Some(still) => answering.device = still.clone(),
                // Our own answer took it off the list: that is said when it
                // comes back.
                None if answering.sent => {}
                None => {
                    let device = self.answering.take().map(|a| a.device).unwrap_or_default();
                    self.spent(&device.enrollment);
                    let timed_out = app.wall >= device.expires_at - 1000;
                    self.gone(app, format!("{} {}", short(&device), if timed_out { "timed out" } else { "isn't waiting any more" }));
                }
            }
        }
        if self.answering.is_none() && !matches!(self.stage, Stage::Paired { .. }) {
            if let Some(first) = waiting.and_then(|all| all.into_iter().next()) {
                self.take(app, first);
                return;
            }
        }
        if self.answering.is_some() {
            return;
        }
        match &self.stage {
            Stage::Gone { until, .. } if *until <= app.tick => {
                if self.link.is_some() { self.stage = Stage::Showing } else { self.new_link(app) }
            }
            Stage::Showing if self.link.as_ref().is_some_and(|link| link.expires_at <= app.wall) => {
                self.link = None;
                self.code = None;
                self.link_only = false;
                self.stage = Stage::Expired;
            }
            _ => {}
        }
    }

    fn take(&mut self, app: &mut App, device: Waiting) {
        // The person is looking at the phone in their hand.
        app.bell = true;
        self.link_only = false;
        self.selected = 0;
        if matches!(self.stage, Stage::Gone { .. } | Stage::Paired { .. }) {
            self.stage = if self.link.is_some() { Stage::Showing } else { Stage::Expired };
        }
        self.answering = Some(Answering::new(device));
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        if let Some(answering) = &mut self.answering {
            match key {
                Key::Up | Key::Char('k') => self.selected = 0,
                Key::Down | Key::Char('j') => self.selected = 1,
                Key::Enter => answering.answer(app, self.selected == 0),
                Key::Char('a') => answering.answer(app, true),
                Key::Char('d') => answering.answer(app, false),
                Key::Esc => self.leave(app),
                _ => {}
            }
            return;
        }
        if let Stage::Paired { .. } = self.stage {
            let next = |pair: &mut Pair, app: &mut App| match app.now().and_then(|now| now.waiting.first().cloned()) {
                Some(device) => pair.take(app, device),
                None => pair.new_link(app),
            };
            match key {
                Key::Up | Key::Char('k') => self.selected = 0,
                Key::Down | Key::Char('j') => self.selected = 1,
                Key::Enter if self.selected == 1 => next(self, app),
                Key::Char('p') => next(self, app),
                Key::Enter | Key::Esc => app.go_home(),
                _ => {}
            }
            return;
        }
        match key {
            Key::Esc if self.link_only => self.link_only = false,
            Key::Esc => self.leave(app),
            Key::Char('c') => self.copy(app, 'c', self.link.as_ref().map(|link| link.url.clone())),
            Key::Char('s') if self.via == Way::Local => self.copy(app, 's', app.now().and_then(|now| now.port()).map(|port| ssh(app, port))),
            Key::Char('l') if self.link.is_some() && self.via != Way::Local => self.link_only = !self.link_only,
            Key::Char('r') if self.stage != Stage::Making => self.new_link(app),
            Key::Enter if matches!(self.stage, Stage::Expired | Stage::Failed(_)) => self.new_link(app),
            Key::Char('v') => app.go_connection(self.setup, Some(self.via)),
            _ => {}
        }
    }

    fn leave(&mut self, app: &mut App) {
        if self.setup { app.go_connection(true, Some(self.via)) } else { app.go_home() }
    }

    fn copy(&mut self, app: &mut App, key: char, text: Option<String>) {
        if let Some(text) = text {
            self.copied = Some(CopySaid { key, to: None, until: app.tick + 5000 });
            app.jobs.push(Job::Copy(text));
        }
    }

    /// What a copy key says: that it was done, only where that is known.
    fn copy_label(&self, key: char, label: &'static str) -> &'static str {
        match self.copied {
            Some(c) if c.key == key && c.to == Some(Copied::Here) => "Copied",
            _ => label,
        }
    }

    fn copy_note(&self) -> Option<&'static str> {
        (self.copied?.to? == Copied::Terminal).then_some("Sent to your terminal's clipboard")
    }

    // -------------------------------------------------------------- drawing

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        if let Some(answering) = &self.answering {
            return self.draw_answering(app, c, answering);
        }
        match &self.stage {
            Stage::Paired { name, about } => {
                c.header("Pair a device", "");
                c.mark(KEY, 2, Mark::Ok);
                let strong = c.theme.strong();
                let x = c.put(NAME, 2, name, strong);
                c.put(x, 2, " paired", Style::new());
                c.quiet(NAME, 3, about);
                c.row(5, &Row { name: "Done", selected: self.selected == 0, primary: true, ..Row::default() });
                let more = app.now().map_or(0, |now| now.waiting.len());
                let next = if more > 0 { format!("{more} more waiting") } else { "Pair another".into() };
                c.row(6, &Row { mark: Mark::Key("p"), name: &next, selected: self.selected == 1, ..Row::default() });
                c.footer(&[("Enter", if self.selected == 0 { "Done" } else { "Pair another" }), ("↑↓", "Move"), ("q", "Quit")]);
                return;
            }
            Stage::Gone { said, .. } => {
                c.header("Pair a device", "");
                c.put(NAME, 2, said, Style::new());
                return;
            }
            _ => {}
        }
        let place = if self.setup { "3 of 3" } else { "" };
        if self.via == Way::Local {
            c.header("Pair a device", place);
            return self.draw_local(app, c);
        }
        if let (true, Some(link)) = (self.link_only, &self.link) {
            c.header("Pair a device", place);
            c.link(2, &link.url);
            c.footer(&[("c", self.copy_label('c', "Copy link")), ("l", "Show code"), ("Esc", "Back")]);
            return;
        }
        // Laid out as for a real link while there is none, so nothing moves
        // when it comes.
        let rows = self.link.as_ref().map_or(2, |link| link_rows(&link.url, c.w()));
        let layout = match &self.code {
            // Half a block is no ASCII letter.
            _ if !c.theme.utf8 => Layout::NoCode,
            Some(code) => code.layout(c.w(), c.h(), rows),
            None => Code::of(&"x".repeat(143)).map_or(Layout::NoCode, |code| code.layout(c.w(), c.h(), rows)),
        };
        match layout {
            Layout::Comfortable => self.draw_comfortable(app, c, place),
            Layout::Compact => self.draw_compact(app, c),
            Layout::NoCode => self.draw_no_code(app, c, place),
        }
    }

    /// The connection, and how it stands when that is not as it should be.
    fn connection(&self, app: &App, narrow: bool) -> String {
        let dropped = app.now().map(|now| now.relay).filter(|relay| self.via == Way::Relay && *relay != Relay::Connected);
        match dropped {
            Some(relay) if narrow => relay.said().into(),
            Some(relay) => format!("pill.link · {}", relay.said()),
            None => self.via.name().into(),
        }
    }

    fn expires(&self, app: &App) -> String {
        self.link.as_ref().filter(|link| link.expires_at < i64::MAX - DAY_MS).map(|link| format!("in {}", countdown(link.expires_at - app.wall))).unwrap_or_default()
    }

    /// Where the pairing stands, at `x` and `x + 3`.
    fn draw_stage(&self, c: &mut Canvas, x: u16, y: u16) {
        let faint = c.theme.text2();
        match &self.stage {
            Stage::Making => {
                c.mark(x, y, Mark::Busy);
                c.put(x + 3, y, "Making a link", Style::new());
            }
            Stage::Showing => {
                c.mark(x, y, Mark::Busy);
                c.put(x + 3, y, "Waiting for a device", Style::new());
            }
            Stage::Expired | Stage::Failed(_) => {
                let mut y = y;
                let key = if let Stage::Failed(why) = &self.stage {
                    c.mark(x, y, Mark::Fault);
                    c.put(x + 3, y, "Couldn't make a link", Style::new());
                    let room = usize::from(c.w().saturating_sub(x + 5));
                    for line in wrap(why, room) {
                        y += 1;
                        c.put(x + 3, y, &line, faint);
                    }
                    "Try again"
                } else {
                    c.put(x + 3, y, "Link expired", Style::new());
                    "New link"
                };
                let strong = c.theme.strong();
                c.put(x - 2, y + 2, "›", strong);
                c.put(x, y + 2, "r", Style::new());
                c.put(x + 3, y + 2, key, strong);
            }
            Stage::Gone { .. } | Stage::Paired { .. } => {}
        }
    }

    fn draw_comfortable(&self, app: &App, c: &mut Canvas, place: &str) {
        c.header("Pair a device", place);
        let side = self.code.as_ref().map_or(49, |code| code.cells(COMFORTABLE).0);
        let tall = self.code.as_ref().map_or(25, |code| code.cells(COMFORTABLE).1);
        let x = KEY + side + 4;
        if let Some(code) = &self.code {
            let theme = c.theme;
            code.draw(c.buf, KEY, 2, COMFORTABLE, theme);
            c.put(x, 3, "Scan, or open the link on the new device.", Style::new());
            c.put(x, 5, "Connection", Style::new());
            c.put(x + 14, 5, &self.connection(app, false), Style::new());
            c.put(x, 6, "Expires", Style::new());
            c.put(x + 14, 6, &self.expires(app), Style::new());
        }
        self.draw_stage(c, x, 8);
        if let Some(note) = self.copy_note() {
            c.quiet(x + 3, 10, note);
        }
        if let Some(link) = &self.link {
            c.link(2 + tall + 1, &link.url);
            c.footer(&[("c", self.copy_label('c', "Copy link")), ("r", "New link"), ("v", "Change connection"), ("Esc", "Back")]);
        } else {
            c.footer(&[("v", "Change connection"), ("Esc", "Back")]);
        }
    }

    fn draw_compact(&self, app: &App, c: &mut Canvas) {
        let side = self.code.as_ref().map_or(49, |code| code.cells(COMPACT).0);
        let tall = self.code.as_ref().map_or(24, |code| code.cells(COMPACT).1);
        let x = side + 2;
        c.capsule(x, 0);
        let strong = c.theme.strong();
        c.put(x + 3, 0, "Pair a device", strong);
        if self.setup {
            let faint = c.theme.text2();
            c.right(0, "3 of 3", faint);
        }
        if let Some(code) = &self.code {
            let theme = c.theme;
            code.draw(c.buf, 0, 0, COMPACT, theme);
            c.put(x, 2, "Scan, or open the link on", Style::new());
            c.put(x, 3, "the new device.", Style::new());
            c.put(x, 5, "Connection", Style::new());
            c.put(x + 12, 5, &self.connection(app, true), Style::new());
            c.put(x, 6, "Expires", Style::new());
            c.put(x + 12, 6, &self.expires(app), Style::new());
        }
        self.draw_stage(c, x, 8);
        if let Some(note) = self.copy_note() {
            for (at, line) in wrap(note, usize::from(c.w().saturating_sub(x + 2))).iter().enumerate() {
                c.quiet(x, 10 + at as u16, line);
            }
        }
        let faint = c.theme.text2();
        let all = [("c", self.copy_label('c', "Copy link")), ("l", "Show link"), ("r", "New link"), ("v", "Change connection"), ("Esc", "Back")];
        let from = if self.link.is_some() { 0 } else { 3 };
        for (at, (key, verb)) in all.iter().enumerate().skip(from) {
            let y = tall - all.len() as u16 + at as u16;
            c.put(x, y, key, Style::new());
            c.put(x + 5, y, verb, faint);
        }
    }

    fn draw_no_code(&self, app: &App, c: &mut Canvas, place: &str) {
        c.header("Pair a device", place);
        let Some(link) = &self.link else {
            self.draw_stage(c, KEY, 2);
            return;
        };
        c.put(NAME, 2, "Open the link on the new device.", Style::new());
        let y = c.link(4, &link.url) + 1;
        c.row(y, &Row { name: "Connection", value: &self.connection(app, false), ..Row::default() });
        c.row(y + 1, &Row { name: "Expires", value: &self.expires(app), ..Row::default() });
        let mut next = y + 2;
        if let Some(code) = &self.code {
            let (w, h) = code.needs();
            c.row(next, &Row { name: "QR code", value: &format!("Needs {w} x {h}. This window is {} x {}.", c.w(), c.h()), ..Row::default() });
            next += 1;
        }
        self.draw_stage(c, KEY, next + 1);
        if next + 1 < c.h().saturating_sub(1) {
            c.footer(&[("c", self.copy_label('c', "Copy link")), ("r", "New link"), ("v", "Change connection"), ("Esc", "Back")]);
        }
    }

    fn draw_local(&self, app: &App, c: &mut Canvas) {
        let Some(link) = &self.link else {
            self.draw_stage(c, KEY, 2);
            c.footer(&[("v", "Change connection"), ("Esc", "Back")]);
            return;
        };
        c.put(NAME, 2, "Open the link in a browser on this machine.", Style::new());
        let mut y = c.link(4, &link.url) + 1;
        if let Some(port) = app.now().and_then(|now| now.port()) {
            c.put(NAME, y, "From another computer, run this there first", Style::new());
            c.quiet(NAME, y + 1, &ssh(app, port));
            y += 3;
        }
        c.row(y, &Row { name: "Connection", value: "This machine", ..Row::default() });
        c.row(y + 1, &Row { name: "Expires", value: &self.expires(app), ..Row::default() });
        self.draw_stage(c, KEY, y + 3);
        if let Some(note) = self.copy_note() {
            c.quiet(VALUE + 4, y + 3, note);
        }
        c.footer(&[("c", self.copy_label('c', "Copy link")), ("s", self.copy_label('s', "Copy SSH command")), ("v", "Change connection"), ("Esc", "Back")]);
    }

    fn draw_answering(&self, app: &App, c: &mut Canvas, answering: &Answering) {
        c.header("Pair a device", "");
        answering.draw_wants(app, c, 2);
        let mut y = c.under(NAME, 3, &[&answering.device.about]);
        // Known here alone: another screen's link is not this one's code.
        if self.link.as_ref().is_some_and(|link| link.enrollment != answering.device.enrollment) {
            y = c.under(NAME, y, &["Used another link"]);
        }
        y += 1;
        if let Some(only) = &answering.device.only {
            c.put(NAME, y, &format!("Only {only} can approve"), Style::new());
            y += 2;
        } else {
            for (at, (key, name)) in [("a", "Approve"), ("d", "Deny")].into_iter().enumerate() {
                let mark = if answering.sent && at == self.selected { Mark::Busy } else { Mark::Key(key) };
                c.row(y, &Row { mark, name, selected: self.selected == at, primary: at == 0, ..Row::default() });
                y += 1;
            }
            y += 1;
        }
        c.row(y, &Row { name: "Connection", value: &self.connection(app, false), ..Row::default() });
        c.row(y + 1, &Row { name: "Expires", value: &answering.left(app), ..Row::default() });
        y += 2;
        let more = app.now().map_or(0, |now| now.waiting.iter().filter(|w| w.id != answering.device.id).count());
        if more > 0 {
            c.row(y, &Row { name: "Waiting", value: &format!("{more} more"), ..Row::default() });
            y += 1;
        }
        if let Some(why) = &answering.refused {
            c.mark(KEY, y + 1, Mark::Fault);
            c.put(NAME, y + 1, "Not approved", Style::new());
            c.quiet(NAME, y + 2, why);
        }
        if answering.device.only.is_some() {
            c.footer(&[("Esc", "Back")]);
        } else if self.selected == 0 {
            c.footer(&[("Enter", "Approve"), ("d", "Deny"), ("Esc", "Back")]);
        } else {
            c.footer(&[("Enter", "Deny"), ("a", "Approve"), ("Esc", "Back")]);
        }
    }
}

/// A device's name with room beside it for how it went. It names itself, at
/// any length.
fn short(device: &Waiting) -> String {
    fit(device.name(), 40)
}

/// What makes this machine's port another's, from where they came in.
fn ssh(app: &App, port: u16) -> String {
    let came = app.given.ssh.as_deref().map(|ssh| ssh.split(' ').collect::<Vec<_>>());
    let (to, on) = match came.as_deref() {
        Some([_, _, server, on, ..]) if server.parse::<std::net::IpAddr>().is_ok() && on.parse::<u16>().is_ok() => ((*server).to_owned(), *on),
        _ => (app.host.name.clone(), "22"),
    };
    let on = if on == "22" { String::new() } else { format!("-p {on} ") };
    format!("ssh -N {on}-L {port}:127.0.0.1:{port} {}", shell_word(&format!("{}@{to}", app.host.me.name)))
}

/// `text` as one word of a shell's: it is copied, and pasted into one.
fn shell_word(text: &str) -> String {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"@.:_-%+".contains(&b);
    if !text.is_empty() && text.bytes().all(plain) { text.to_owned() } else { format!("'{}'", text.replace('\'', "'\\''")) }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_name_is_one_word_of_the_shells() {
        assert_eq!(super::shell_word("sam@atlas.lan"), "sam@atlas.lan");
        assert_eq!(super::shell_word("sam@fe80::1%eth0"), "sam@fe80::1%eth0");
        assert_eq!(super::shell_word("sam@a; rm -rf ~"), "'sam@a; rm -rf ~'");
        assert_eq!(super::shell_word("sam@it's"), "'sam@it'\\''s'");
    }
}
