//! Pair a device: the code and the link, then the device that used it.

use ratatui::layout::Rect;

use crate::app::{App, Copied, Done, Event, Job, Scene, GUARD_MS};
use crate::hub::{Link, Relay, Waiting, Way};
use crate::keys::Key;
use crate::qr::{Code, Layout, Quiet, COMFORTABLE, COMPACT};
use crate::text::{countdown, fit, shell_word, width, wrap};
use crate::theme::Tone;
use crate::ui::{link_rows, Button, Canvas, Card, Mark, MARGIN};

/// The faces of [`Pair`] another module asks for.
pub const ANSWERING: Scene = (4, 2);
pub const PAIRED: Scene = (4, 3);

#[derive(Clone, Debug, PartialEq, Eq)]
enum Stage {
    Making,
    Showing,
    Failed(String),
    Expired,
    /// A device turned away or gone, said for a moment.
    Gone { name: String, how: &'static str, until: u64 },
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
    /// What was sent: yes, not no.
    approves: bool,
    pub refused: Option<String>,
}

impl Answering {
    pub fn new(device: Waiting) -> Answering {
        Answering { device, seen: None, sent: false, approves: false, refused: None }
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
            self.approves = approve;
            self.refused = None;
            app.jobs.push(Job::Answer { request: self.device.id.clone(), approve });
        }
    }

    /// How much of the guard has passed, while no key answers it yet.
    fn guard(&self, tick: u64) -> Option<f64> {
        let passed = self.seen.map_or(0, |seen| tick.saturating_sub(seen));
        (passed < GUARD_MS).then_some(passed as f64 / GUARD_MS as f64)
    }

    /// Whether that is on the screen, filling up.
    pub fn guarding(&self, tick: u64) -> bool {
        self.device.only.is_none() && self.guard(tick).is_some()
    }

    /// Who asks, and as whom, in one line or two. A device names itself, at
    /// any length: its name is cut, never the account it asks for.
    fn wants(&self, app: &App, room: usize) -> (String, String, bool) {
        let owner = app.now().map(|now| now.owner.clone()).filter(|name| !name.is_empty()).unwrap_or_else(|| "you".into());
        let name = fit(self.device.name(), room.min(40));
        let rest = format!("wants to sign in as {owner}");
        let one = width(&name) + 1 + width(&rest) <= room;
        (name, rest, one)
    }

    /// How many rows those take.
    pub fn wants_rows(&self, app: &App, room: usize) -> u16 {
        if self.wants(app, room).2 { 1 } else { 2 }
    }

    pub fn draw_wants(&self, app: &App, c: &mut Canvas, card: Card, y: u16) {
        let (name, rest, one) = self.wants(app, card.room());
        let (strong, text) = (c.theme.strong(), c.theme.text());
        let x = c.put_within(card.left(), y, &name, card.right(), strong);
        let (x, y) = if one { (x + 1, y) } else { (card.left(), y + 1) };
        c.put_within(x, y, &rest, card.right(), text);
    }

    /// Why the hub would not, in a card `room` wide.
    pub fn refusal(&self, room: usize) -> Vec<String> {
        self.refused.as_deref().map(|why| wrap(why, room.saturating_sub(3))).unwrap_or_default()
    }

    pub fn draw_refusal(&self, c: &mut Canvas, card: Card, y: u16) {
        let text = c.theme.text();
        c.mark(card.left(), y, Mark::Fault);
        c.put_within(card.left() + 3, y, "Not approved", card.right(), text);
        for (at, line) in self.refusal(card.room()).iter().enumerate() {
            c.put_within(card.left() + 3, y + 1 + at as u16, line, card.right(), text);
        }
    }

    /// Approve and Deny, `wide` each. `deny`: that one is chosen.
    pub fn draw_buttons(&self, app: &App, c: &mut Canvas, card: Card, y: u16, wide: (u16, u16), deny: bool) {
        let guard = self.guard(app.tick).filter(|_| !self.sent);
        let approve = Button { label: "Approve", key: "a", main: !deny, busy: self.sent && self.approves, high: true, filled: guard, ..Button::default() };
        c.buttons(card, y, wide, &approve, &Button { label: "Deny", key: "d", main: deny, busy: self.sent && !self.approves, high: true, filled: guard, ..Button::default() });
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
    /// The last link asked for: only that one is shown.
    asked: u64,
    link: Option<Link>,
    /// Every one that was shown here, spent or not: only what came by one of
    /// these came by this code.
    mine: Vec<String>,
    /// The one a new link is to replace: still good until the new one is
    /// made, and to be ended if it never is.
    old: Option<String>,
    code: Option<Code>,
    stage: Stage,
    link_only: bool,
    answering: Option<Answering>,
    copied: Option<CopySaid>,
    /// The second of two buttons is chosen.
    second: bool,
}

const DAY_MS: i64 = 86_400_000;

impl Pair {
    /// The screen, and a link asked for it.
    pub fn new(app: &mut App, via: Way) -> Pair {
        Pair { via, asked: app.ask_link(via, None), link: None, mine: Vec::new(), old: None, code: None, stage: Stage::Making, link_only: false, answering: None, copied: None, second: false }
    }

    /// Whether this is the link it waits for.
    pub fn waits_for(&self, ask: u64) -> bool {
        self.asked == ask && self.link.is_none()
    }

    /// Whether there is more to it than a link being made.
    pub fn has_begun(&self) -> bool {
        self.stage != Stage::Making || self.answering.is_some()
    }

    pub fn face(&self) -> u8 {
        match (&self.answering, &self.stage) {
            (Some(_), _) => ANSWERING.1,
            (_, Stage::Paired { .. }) => PAIRED.1,
            _ => u8::from(self.link_only),
        }
    }

    pub fn drawn(&mut self, tick: u64) {
        if let Some(answering) = &mut self.answering {
            answering.drawn(tick);
        }
    }

    pub fn guarding(&self, tick: u64) -> bool {
        self.answering.as_ref().is_some_and(|answering| answering.guarding(tick))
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
    fn gone(&mut self, app: &App, device: &Waiting, how: &'static str) {
        self.stage = Stage::Gone { name: device.name().to_owned(), how, until: app.tick + 3000 };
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
                    self.mine.push(link.enrollment.clone());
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
                self.second = false;
                if *approve {
                    self.stage = Stage::Paired { name: fit(device.name(), 40), about: device.about };
                } else {
                    self.gone(app, &device, "was denied");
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
                    self.gone(app, &device, if timed_out { "timed out" } else { "isn't waiting any more" });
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
        self.second = false;
        if matches!(self.stage, Stage::Gone { .. } | Stage::Paired { .. }) {
            self.stage = if self.link.is_some() { Stage::Showing } else { Stage::Expired };
        }
        self.answering = Some(Answering::new(device));
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        if let Some(answering) = &mut self.answering {
            match key {
                Key::Left | Key::Up => self.second = false,
                Key::Right | Key::Down => self.second = true,
                Key::Tab => self.second = !self.second,
                Key::Enter => answering.answer(app, !self.second),
                Key::Char('a') => answering.answer(app, true),
                Key::Char('d') => answering.answer(app, false),
                Key::Esc => app.go_home(),
                _ => {}
            }
            return;
        }
        if let Stage::Paired { .. } = self.stage {
            match key {
                Key::Char('p') => match app.now().and_then(|now| now.waiting.first().cloned()) {
                    Some(device) => self.take(app, device),
                    None => self.new_link(app),
                },
                Key::Enter | Key::Esc => app.go_home(),
                _ => {}
            }
            return;
        }
        match key {
            Key::Esc if self.link_only => self.link_only = false,
            // Pill runs by now, the first time too.
            Key::Esc => app.go_home(),
            Key::Char('c') => self.copy(app, 'c', self.link.as_ref().map(|link| link.url.clone())),
            Key::Char('s') if self.via == Way::Local => self.copy(app, 's', app.now().and_then(|now| now.port()).map(|port| ssh(app, port))),
            Key::Char('l') if self.link.is_some() && self.via != Way::Local => self.link_only = !self.link_only,
            Key::Char('r') if self.stage != Stage::Making => self.new_link(app),
            Key::Enter if matches!(self.stage, Stage::Expired | Stage::Failed(_)) => self.new_link(app),
            Key::Char('v') => app.go_connection(Some(self.via)),
            _ => {}
        }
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
        if let Stage::Paired { name, about } = &self.stage {
            return self.draw_paired(app, c, name, about);
        }
        if self.via == Way::Local {
            return self.draw_local(app, c);
        }
        if let (true, Some(link)) = (self.link_only, &self.link) {
            app.bar(c);
            c.link(2, &link.url);
            c.footer(&[("c", self.copy_label('c', "Copy link")), ("l", "Show code"), ("Esc", "Back")]);
            return;
        }
        // Laid out as for a real link while there is none, so nothing moves
        // when it comes.
        let rows = self.link.as_ref().map_or(2, |link| link_rows(&link.url, c.w()));
        let stand_in = || Code::of(&"x".repeat(143));
        let code = if self.link.is_some() { self.code.clone() } else { stand_in() };
        match code {
            // Half a block is no ASCII letter.
            Some(code) if c.theme.utf8 => match code.layout(c.w(), c.h(), rows) {
                Layout::Comfortable => self.draw_comfortable(app, c, code.cells(COMFORTABLE), rows),
                Layout::Compact => self.draw_compact(app, c, code.cells(COMPACT)),
                Layout::NoCode => self.draw_no_code(app, c),
            },
            _ => self.draw_no_code(app, c),
        }
    }

    /// The code, or a card in its place while there is none.
    fn draw_code(&self, c: &mut Canvas, x: u16, y: u16, quiet: Quiet, (w, h): (u16, u16)) {
        match &self.code {
            Some(code) => {
                let theme = c.theme;
                code.draw(c.buf, x, y, quiet, theme);
                c.still = Some(Rect::new(x, y, w, h));
            }
            None => c.tall_card(Card { x, y, w, h }, Tone::Panel),
        }
    }

    /// The connection, and how it stands when that is not as it should be.
    fn connection(&self, app: &App) -> String {
        let dropped = app.now().map(|now| now.relay).filter(|relay| self.via == Way::Relay && *relay != Relay::Connected);
        dropped.map_or_else(|| self.via.name().into(), |relay| relay.said().into())
    }

    fn expires(&self, app: &App) -> String {
        self.link.as_ref().filter(|link| link.expires_at < i64::MAX - DAY_MS).map(|link| format!("in {}", countdown(link.expires_at - app.wall))).unwrap_or_default()
    }

    /// Where the pairing stands: a mark, what it is, why, and the button that
    /// goes on from it.
    fn stands(&self, room: usize) -> (Mark, String, Vec<String>, Option<&'static str>) {
        match &self.stage {
            Stage::Making => (Mark::Busy, "Making a code".into(), Vec::new(), None),
            Stage::Showing if self.via == Way::Local => (Mark::Busy, "Waiting for your browser".into(), Vec::new(), None),
            Stage::Showing | Stage::Paired { .. } => (Mark::Busy, "Waiting for your device".into(), Vec::new(), None),
            Stage::Expired => (Mark::None, "Link expired".into(), Vec::new(), Some("New link")),
            Stage::Failed(why) => (Mark::Fault, "Couldn't make a link".into(), wrap(why, room), Some("Try again")),
            // How it went is seen, whatever the device calls itself.
            Stage::Gone { name, how, .. } => (Mark::None, format!("{} {how}", fit(name, room.saturating_sub(width(how) + 1))), Vec::new(), None),
        }
    }

    /// That, from row `y` at `x`, and under it the way and what is left of
    /// the link, their values `value` in; a blank row between with `gap`. The
    /// row after it all.
    #[allow(clippy::too_many_arguments)]
    fn draw_stands(&self, app: &App, c: &mut Canvas, x: u16, y: u16, limit: u16, value: u16, gap: bool) -> u16 {
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        let (mark, said, why, button) = self.stands(usize::from(limit.saturating_sub(x + 3)));
        c.mark(x, y, mark);
        c.put_within(x + 3, y, &said, limit, strong);
        let mut y = c.quiet_lines(x + 3, y + 1, limit, &why);
        if let Some(label) = button {
            c.button(x, y + 1, 24.min(limit.saturating_sub(x)), &Button { label, key: "r", main: true, ..Button::default() });
            return y + 4;
        }
        y += u16::from(gap);
        if self.link.is_some() {
            for (name, said) in [("Connection", self.connection(app)), ("Expires", self.expires(app))] {
                c.put_within(x + 3, y, name, limit, text2);
                c.put_within(x + 3 + value, y, &said, limit, text);
                y += 1;
            }
            if let Some(note) = self.copy_note() {
                y = c.quiet_lines(x + 3, y, limit, &wrap(note, usize::from(limit.saturating_sub(x + 3))));
            }
        }
        y
    }

    /// How many rows are kept for that at the foot of a card.
    fn stands_rows(&self, room: usize) -> u16 {
        let (_, _, why, button) = self.stands(room);
        if button.is_some() { 6 + why.len() as u16 } else { 6 }
    }

    fn keys(&self) -> Vec<(&'static str, &'static str)> {
        let mut keys = vec![("v", "Connection"), ("Esc", "Dashboard")];
        if self.link.is_some() {
            keys.splice(0..0, [("c", self.copy_label('c', "Copy link")), ("r", "New link")]);
        }
        keys
    }

    fn draw_comfortable(&self, app: &App, c: &mut Canvas, (side, tall): (u16, u16), rows: u16) {
        app.bar(c);
        const BESIDE: u16 = 43;
        let whole = side + 2 + BESIDE;
        // As much above as below, with the link's rows and the two bars.
        let (x, y) = (c.w().saturating_sub(whole) / 2, 2 + c.h().saturating_sub(tall + 5 + rows) / 2);
        self.draw_code(c, x, y, COMFORTABLE, (side, tall));
        let card = Card { x: x + side + 2, y, w: BESIDE, h: tall };
        c.tall_card(card, Tone::Panel);
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        let (left, right) = (card.left(), card.right());
        c.put_within(left, y + 2, "Pair a device", right, strong);
        for (at, number, line) in [(4, "1", "Scan with your phone, or open"), (5, "", "the link below on another device"), (7, "2", "Approve it here")] {
            c.put_within(left, y + at, number, right, text2);
            c.put_within(left + 3, y + at, line, right, text);
        }
        let kept = self.stands_rows(card.room() - 3);
        self.draw_stands(app, c, left, y + tall - kept, right, 13, true);
        if let Some(link) = &self.link {
            c.link(y + tall + 1, &link.url);
        }
        c.footer(&self.keys());
    }

    fn draw_compact(&self, app: &App, c: &mut Canvas, (side, tall): (u16, u16)) {
        let x = c.w().saturating_sub(side + 29) / 2;
        self.draw_code(c, x, 0, COMPACT, (side, tall));
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        let (x, limit) = (x + side + 2, c.w());
        c.small_mark(x, 1);
        c.put_within(x + 3, 1, "Pair a device", limit, strong);
        for (at, number, line) in [(3, "1", "Scan with your phone"), (4, "2", "Approve it here")] {
            c.put_within(x, at, number, limit, text2);
            c.put_within(x + 3, at, line, limit, text);
        }
        self.draw_stands(app, c, x, 7, limit, 12, true);
        let mut keys = self.keys();
        if self.link.is_some() {
            keys.insert(1, ("l", "Show link"));
        }
        let first = tall - 1 - keys.len() as u16;
        for (at, (key, verb)) in keys.iter().enumerate() {
            c.keycap_row(x, first + at as u16, key, verb);
        }
    }

    fn draw_no_code(&self, app: &App, c: &mut Canvas) {
        app.bar(c);
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        c.put(MARGIN, 2, "Pair a device", strong);
        let mut y = 4;
        if let Some(link) = &self.link {
            c.put(MARGIN, 4, "Open this link on the new device", text);
            y = c.link(6, &link.url) + 1;
        }
        let limit = c.w().saturating_sub(MARGIN);
        y = self.draw_stands(app, c, MARGIN, y, limit, 13, true);
        if let Some((w, h)) = self.code.as_ref().filter(|_| c.theme.utf8).map(Code::needs) {
            c.put(MARGIN + 3, y, "QR code", text2);
            c.put(MARGIN + 16, y, &format!("Needs {w} x {h}, this window is {} x {}", c.window.0, c.window.1), text);
        }
        c.footer(&self.keys());
    }

    fn draw_local(&self, app: &App, c: &mut Canvas) {
        app.bar(c);
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        let x = (c.w().saturating_sub(74)) / 2;
        c.put(x + 3, 2, "Pair a device", strong);
        let mut y = 4;
        if let Some(link) = &self.link {
            c.put(x + 3, 4, "Open this link in a browser on this machine", text);
            y = c.link(6, &link.url) + 1;
        }
        let ssh = app.now().and_then(|now| now.port()).filter(|_| self.link.is_some()).map(|port| ssh(app, port));
        let room = usize::from(74.min(c.w()).saturating_sub(9));
        let rows = u16::from(ssh.is_some()) * 3
            + match self.stands(room) {
                (_, _, why, Some(_)) => 5 + why.len() as u16,
                _ if self.link.is_none() => 1,
                _ => 3 + u16::from(self.copy_note().is_some()),
            };
        let card = Card { x, y, w: 74.min(c.w()), h: rows + 2 };
        c.card(card, Tone::Panel);
        y += 1;
        if let Some(ssh) = &ssh {
            c.put_within(card.left(), y, "From another computer, run this there first", card.right(), text2);
            c.put_within(card.left(), y + 1, ssh, card.right(), text);
            y += 3;
        }
        self.draw_stands(app, c, card.left(), y, card.right(), 14, false);
        let mut keys = vec![("v", "Connection"), ("Esc", "Dashboard")];
        if self.link.is_some() {
            keys.splice(0..0, [("c", self.copy_label('c', "Copy link")), ("s", self.copy_label('s', "Copy SSH command"))]);
        }
        c.footer(&keys);
    }

    fn draw_answering(&self, app: &App, c: &mut Canvas, answering: &Answering) {
        app.bar(c);
        const WIDE: u16 = 64;
        let room = usize::from(WIDE.min(c.w().saturating_sub(2)).saturating_sub(6));
        let device = &answering.device;
        let refusal = answering.refusal(room);
        let said = answering.refused.as_ref().map_or(0, |_| 1 + refusal.len() as u16);
        let last = if device.only.is_some() { 1 } else { 3 };
        let (card, at) = c.panel(WIDE, &[(false, answering.wants_rows(app, room)), (true, 3), (said > 0, said), (true, last)], 3);
        let (text, text2) = (c.theme.text(), c.theme.text2());
        if let Some(y) = at[0] {
            answering.draw_wants(app, c, card, y);
        }
        if let Some(y) = at[1] {
            // Said only of what is known: a link made anywhere else is not
            // this one's code, whether or not that is still shown.
            let ours = self.mine.contains(&device.enrollment);
            let rows = [("Device", device.about.clone()), ("Opened with", if ours { "This code" } else { "Another link" }.into()), ("Expires", answering.left(app))];
            for (at, (name, value)) in rows.iter().enumerate() {
                c.put_within(card.left(), y + at as u16, name, card.right(), text2);
                c.put_within(card.left() + 15, y + at as u16, value, card.right(), text);
            }
            let more = app.now().map_or(0, |now| now.waiting.iter().filter(|w| w.id != device.id).count());
            if more > 0 {
                c.right(card.right(), y + 2, &format!("{more} more waiting"), text2);
            }
        }
        if let (Some(y), true) = (at[2], said > 0) {
            answering.draw_refusal(c, card, y);
        }
        if let Some(y) = at[3] {
            match &device.only {
                Some(only) => drop(c.put_within(card.left(), y, &format!("Only {only} can approve"), card.right(), text)),
                None => answering.draw_buttons(app, c, card, y, (24, 18), self.second),
            }
        }
        let keys = [("←→", "Move"), ("Esc", "Back")];
        // With no buttons there is nothing to move between.
        c.footer(if device.only.is_some() { &keys[1..] } else { &keys });
    }

    fn draw_paired(&self, app: &App, c: &mut Canvas, name: &str, about: &str) {
        let (strong, text2) = (c.theme.strong(), c.theme.text2());
        let h = c.h();
        // The capsule goes first where there is no room for all of it, and
        // leaves no hole where it cannot be drawn.
        let (capsule, top) = if h >= 18 && c.theme.painted() { (true, (h - 17) / 2) } else { (false, h.saturating_sub(10) / 2) };
        let mut y = top;
        if capsule {
            c.capsule(c.w().saturating_sub(8) / 2, y);
            y += 7;
        }
        let how = " is paired";
        c.centred(y, &format!("{}{how}", fit(name, usize::from(c.w()).saturating_sub(how.len()))), strong);
        c.centred(y + 1, about, text2);
        let wide = 28.min(c.w());
        c.button((c.w() - wide) / 2, y + 3, wide, &Button { label: "Open dashboard", key: "Enter", main: true, ..Button::default() });
        let more = app.now().map_or(0, |now| now.waiting.len());
        let next = if more > 0 { format!("{more} more waiting") } else { "Pair another".into() };
        c.keycaps(y + 7, &[("p", &next)], None);
        if app.first_time {
            let (before, name, after) = ("Type ", "pill", " on this machine to come back here");
            let x = c.w().saturating_sub((before.len() + name.len() + after.len()) as u16) / 2;
            let (x, last, edge) = (c.put_within(x, h.saturating_sub(1), before, c.w(), text2), h.saturating_sub(1), c.w());
            let x = c.put_within(x, last, name, edge, strong);
            c.put_within(x, last, after, edge, text2);
        } else {
            c.footer(&[("q", "Quit")]);
        }
    }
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
