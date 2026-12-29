//! Connection: how the person's devices reach this hub.

use super::ask::Question;
use super::start::HELD_MS;
use crate::app::{App, Copied, Done, Event, Job};
use crate::hub::{Error, Now, Relay, Way};
use crate::keys::Key;
use crate::setup::{check_https, Answers, Machines};
use crate::tailscale::{serve_command, Tailscale};
use crate::text::wrap;
use crate::ui::{step, Canvas, Field, Mark};

/// Where a way is described, in from the card's edge.
const ABOUT: u16 = 20;
/// How often Tailscale is looked at while its row is selected.
const LOOK_MS: u64 = 3000;
/// How long ago an `Enter` may have been for it still to be meant.
const EARLY_MS: u64 = 3000;
/// Under a Tailscale that answers here, and not the hub.
const AGAIN: &str = "Trying again";
/// Under one that answers neither, where the hub has its address already.
const KEPT: &str = "May not open until Tailscale answers";
const NODES: &str = "Machines can join after the hub's next restart";

/// What `Enter` set going, and is waited for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Going {
    /// A way asked to be on, then paired through.
    Way(Way),
    Serve,
    /// Machines on the tailnet let join, before pairing through it.
    Machines,
    Custom,
}

pub struct Connection {
    selected: usize,
    going: Option<Going>,
    /// `Enter` pressed before the hub was first heard from, as it can be
    /// just after it was set up: done once it is.
    early: Option<u64>,
    failed: Option<(Way, String)>,
    /// When the way asked for was ready.
    ready_at: Option<u64>,
    tailscale: Option<Tailscale>,
    looked_at: Option<u64>,
    looking: bool,
    refreshed_at: Option<u64>,
    /// Why the hub's last look came to nothing.
    unseen: Option<Error>,
    /// What Tailscale said here when the hub last looked and answered: where
    /// the two still differ after that, the hub knows best.
    settled: Option<Tailscale>,
    machines: Option<Machines>,
    field: Option<Field>,
    /// Under the field: why not, and an address no one answered at that can
    /// be used all the same.
    wrong: Option<String>,
    anyway: Option<String>,
    turning_off: Option<Question>,
    copied: Option<u64>,
}

impl Connection {
    pub fn new(at: Option<Way>) -> Connection {
        let selected = Way::ALL.iter().position(|way| Some(*way) == at).unwrap_or(0);
        Connection { selected, going: None, early: None, failed: None, ready_at: None, tailscale: None, looked_at: None, looking: false, refreshed_at: None, unseen: None, settled: None, machines: None, field: None, wrong: None, anyway: None, turning_off: None, copied: None }
    }

    pub fn face(&self) -> u8 {
        u8::from(self.turning_off.is_some())
    }

    pub fn typing(&self) -> bool {
        self.field.is_some()
    }

    fn way(&self) -> Way {
        Way::ALL[self.selected]
    }

    /// Whether Tailscale says other here than the hub has it.
    fn differs(&self, now: &Now) -> bool {
        match (&self.tailscale, &now.tailscale) {
            (None | Some(Tailscale::NotAnswering), _) | (Some(Tailscale::Failed(_)), None) => false,
            (Some(Tailscale::Serving(url)), Some(had)) => url != had && self.settled != self.tailscale,
            // Not seen by the hub yet: until it is.
            (Some(Tailscale::Serving(_)), None) => true,
            (Some(_), Some(_)) => self.settled != self.tailscale,
            (Some(_), None) => false,
        }
    }

    /// The address the hub is shared at, while that still stands: not once
    /// Tailscale here says it is signed out, say.
    fn shared<'a>(&self, now: &'a Now) -> Option<&'a String> {
        let gone = !matches!(self.tailscale, None | Some(Tailscale::Serving(_) | Tailscale::NotAnswering));
        now.tailscale.as_ref().filter(|_| !gone || self.settled == self.tailscale)
    }

    /// Looks at Tailscale now.
    pub fn look(&mut self, app: &mut App) {
        if !self.looking {
            self.looking = true;
            self.looked_at = Some(app.tick);
            app.jobs.push(Job::Tailscale);
        }
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        match event {
            Event::Tick => self.tick(app),
            Event::Key(key) => self.key(app, key),
            Event::Done(done) => self.done(app, done),
            Event::Watched(_) => {}
        }
    }

    fn done(&mut self, app: &mut App, done: &Done) {
        match done {
            Done::Tailscale(state) => {
                self.looking = false;
                if self.going == Some(Going::Serve) {
                    self.going = None;
                }
                self.tailscale = Some(state.clone());
            }
            Done::Refreshed(looked) => {
                self.refreshed_at = Some(app.tick);
                self.unseen = looked.clone().err();
                if looked.is_ok() {
                    self.settled = self.tailscale.clone();
                }
            }
            Done::Turned(Err(why)) => {
                if let Some(Going::Way(way)) = self.going.take() {
                    self.failed = Some((way, why.clone()));
                } else {
                    self.failed = Some((self.way(), why.clone()));
                }
            }
            Done::Address { url, answers } => {
                if self.going != Some(Going::Custom) {
                    return;
                }
                let host = crate::join::host_of(url).to_owned();
                match answers {
                    Answers::Pill => return app.jobs.push(Job::Custom(url.clone())),
                    Answers::SomethingElse => self.wrong = Some(format!("Something else answers at {host}")),
                    Answers::Nothing => {
                        self.wrong = Some(format!("No answer from {host}"));
                        self.anyway = Some(url.clone());
                    }
                }
                self.going = None;
            }
            Done::Custom(set) => match set {
                Ok(()) => {
                    self.field = None;
                    self.going = Some(Going::Way(Way::Custom));
                }
                Err(why) => {
                    self.going = None;
                    self.wrong = Some(why.clone());
                }
            },
            Done::Machines(came) => {
                self.machines = Some(*came);
                if self.going == Some(Going::Machines) {
                    self.going = Some(Going::Way(Way::Tailscale));
                }
            }
            Done::Copied(to) => self.copied = (*to == Copied::Here || self.copied.is_some()).then_some(app.tick + 2000),
            _ => {}
        }
    }

    fn tick(&mut self, app: &mut App) {
        if self.copied.is_some_and(|until| until <= app.tick) {
            self.copied = None;
        }
        let tick = app.tick;
        let due = |at: Option<u64>| at.is_none_or(|at| tick.saturating_sub(at) >= LOOK_MS);
        if self.way() == Way::Tailscale && self.going.is_none() && due(self.looked_at) {
            self.look(app);
        }
        if let Some(at) = self.early.filter(|_| app.now().is_some()) {
            self.early = None;
            if tick.saturating_sub(at) <= EARLY_MS {
                self.enter(app);
            }
        }
        let Some(now) = app.now() else { return };
        // Shared since the hub last looked, or no more: it is asked again.
        if self.differs(now) && !app.refreshing && due(self.refreshed_at) {
            app.refreshing = true;
            self.refreshed_at = Some(app.tick);
            app.jobs.push(Job::Refresh);
            return;
        }
        if let Some(Going::Way(way)) = self.going {
            if now.ready(way) {
                let at = *self.ready_at.get_or_insert(app.tick);
                if way != Way::Relay || app.tick.saturating_sub(at) >= HELD_MS {
                    app.go_pair(Some(way));
                }
            } else {
                self.ready_at = None;
            }
        }
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        if let Some(question) = &mut self.turning_off {
            if let Some(yes) = question.key(key) {
                self.turning_off = None;
                if yes {
                    app.jobs.push(Job::Turn { way: self.way(), on: false, again: false });
                }
            }
            return;
        }
        if let Some(field) = &mut self.field {
            if self.going == Some(Going::Custom) {
                if *key == Key::Esc {
                    self.going = None;
                }
                return;
            }
            match key {
                Key::Esc => {
                    self.field = None;
                    self.wrong = None;
                    self.anyway = None;
                }
                Key::Enter => self.use_address(app),
                key => {
                    if field.key(key) {
                        self.wrong = None;
                        self.anyway = None;
                    }
                }
            }
            return;
        }
        match key {
            Key::Up => self.select(step(self.selected, 4, false)),
            Key::Down => self.select(step(self.selected, 4, true)),
            Key::Tab => self.select((self.selected + 1) % 4),
            Key::Enter if self.waits(app) => {}
            Key::Enter => self.enter(app),
            Key::Char('x') if self.goes_off(app) => self.turning_off = Some(Question::default()),
            Key::Esc if self.going.is_some() => self.going = None,
            Key::Esc => app.go_home(),
            _ => {}
        }
    }

    /// Whether `Enter` has been pressed and its end is waited for. Not with
    /// the relay in use elsewhere: that wants it pressed again.
    fn waits(&self, app: &App) -> bool {
        self.going.is_some() && !(self.way() == Way::Relay && app.now().is_some_and(|now| now.relay == Relay::Replaced))
    }

    /// Whether the way selected can be turned off.
    fn goes_off(&self, app: &App) -> bool {
        self.way() != Way::Local && app.now().is_some_and(|now| now.on(self.way()))
    }

    fn select(&mut self, to: usize) {
        if to != self.selected {
            self.selected = to;
            self.going = None;
            self.early = None;
            self.failed = None;
            self.ready_at = None;
        }
    }

    fn enter(&mut self, app: &mut App) {
        let Some(now) = app.now() else {
            self.early = Some(app.tick);
            return;
        };
        self.failed = None;
        let way = self.way();
        match way {
            Way::Relay => {
                if now.relay == Relay::Replaced {
                    app.jobs.push(Job::Turn { way, on: true, again: true });
                } else if !now.relay_on {
                    app.jobs.push(Job::Turn { way, on: true, again: false });
                }
                self.going = Some(Going::Way(way));
            }
            Way::Local => app.go_pair(Some(way)),
            Way::Custom => match &now.custom {
                Some(_) => app.go_pair(Some(way)),
                None => self.field = Some(Field::of("https://")),
            },
            Way::Tailscale => self.enter_tailscale(app),
        }
    }

    fn enter_tailscale(&mut self, app: &mut App) {
        let Some(now) = app.now() else { return };
        let port = now.port().unwrap_or(7420);
        if self.shared(now).is_some() {
            if !now.tailscale_on {
                app.jobs.push(Job::Turn { way: Way::Tailscale, on: true, again: false });
            }
            self.going = Some(match self.machines {
                Some(_) => Going::Way(Way::Tailscale),
                None => {
                    if !app.opening {
                        app.opening = true;
                        app.jobs.push(Job::Machines);
                    }
                    Going::Machines
                }
            });
            return;
        }
        let copy = match &self.tailscale {
            Some(Tailscale::NotSharing | Tailscale::Failed(_)) => {
                self.going = Some(Going::Serve);
                app.jobs.push(Job::Serve);
                return;
            }
            Some(Tailscale::NoHttps(url)) => url.clone(),
            Some(state) => match next_step(state, port, app.host.mac) {
                Some((step, true)) => step,
                _ => return,
            },
            None => return,
        };
        self.copied = Some(app.tick + 5000);
        app.jobs.push(Job::Copy(copy));
    }

    fn use_address(&mut self, app: &mut App) {
        if let Some(url) = self.anyway.take() {
            self.wrong = None;
            self.going = Some(Going::Custom);
            app.jobs.push(Job::Custom(url));
            return;
        }
        let url = self.field.as_ref().map(|field| field.text.trim().trim_end_matches('/').to_owned()).unwrap_or_default();
        match check_https(&url) {
            Err(why) => self.wrong = Some(why.into()),
            Ok(()) => {
                self.wrong = None;
                self.going = Some(Going::Custom);
                app.jobs.push(Job::AskAddress(url));
            }
        }
    }

    // -------------------------------------------------------------- drawing

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        if let Some(question) = self.turning_off {
            let way = self.way();
            let whose = if way == Way::Custom { "your address" } else { way.name() };
            return question.draw(app, c, &format!("Turn off {whose}?"), &[format!("Devices that use {whose} lose access.")], "Turn off");
        }
        app.bar(c);
        let wide = c.wide();
        let room = usize::from(wide.min(c.w().saturating_sub(2)).saturating_sub(3 + ABOUT));
        let next = self.row(app, self.way()).next(room);
        let rows = next.lines.len().max(2) as u16;
        let (card, at) = c.panel(wide, &[(false, 1), (true, 1), (false, 1), (false, 1), (false, 1), (true, rows)], self.selected + 1);
        let (strong, text, text2) = (c.theme.strong(), c.theme.text(), c.theme.text2());
        if let Some(y) = at[0] {
            c.put_within(card.left(), y, "Connection", card.right(), strong);
        }
        for (row, way) in Way::ALL.into_iter().enumerate() {
            let Some(y) = at[row + 1] else { continue };
            let selected = row == self.selected;
            if selected {
                c.band(card.x, card.w, y, 1);
            }
            c.put_within(card.left(), y, way.name(), card.x + ABOUT - 1, if selected { strong } else { text });
            if let Some(field) = self.field.as_ref().filter(|_| way == Way::Custom) {
                c.field(card.x + ABOUT, y, card.right(), field, true);
                continue;
            }
            let shown = self.row(app, way);
            c.state(card.right(), y, shown.mark, &shown.state);
            let long = crate::text::width(&shown.state) as u16 + if shown.mark == Mark::None { 1 } else { 3 };
            c.put_within(card.x + ABOUT, y, &shown.about, card.right().saturating_sub(long), if selected || shown.address { text } else { text2 });
        }
        if let (Some(y), false) = (at[5], next.lines.is_empty()) {
            c.put_within(card.left(), y, "Next", card.x + ABOUT - 1, text2);
            for (row, line) in next.lines.iter().enumerate() {
                let x = card.x + ABOUT + if next.fault { 3 } else { 0 };
                c.put_within(x, y + row as u16, line, card.right(), if row < next.first { text } else { text2 });
            }
            if next.fault {
                c.mark(card.x + ABOUT, y, Mark::Fault);
            }
        }
        self.draw_footer(app, c);
    }

    /// How a way stands.
    fn row(&self, app: &App, way: Way) -> Shown {
        let now = app.now().cloned().unwrap_or_default();
        let on = |yes: bool| (Mark::None, if yes { "On" } else { "Off" });
        let mut shown = Shown::default();
        let (about, (mark, state)) = match way {
            Way::Relay => {
                let going = self.going == Some(Going::Way(Way::Relay));
                let state = match now.relay {
                    // Asked for a moment ago, and not begun yet.
                    Relay::Off if going => (Mark::Busy, "Connecting"),
                    _ if !now.relay_on && !going => on(false),
                    Relay::Off | Relay::Connecting => (Mark::Busy, "Connecting"),
                    Relay::Connected if going => (Mark::Ok, "Connected"),
                    Relay::Connected => on(true),
                    Relay::Disconnected => (Mark::Busy, "Reconnecting"),
                    Relay::Error => {
                        shown.step = now.relay_error.as_deref().map_or_else(|| "No answer from pill.link".into(), sentence);
                        shown.why = AGAIN.into();
                        (Mark::Fault, "Can't reach")
                    }
                    Relay::Replaced => {
                        shown.step = "Another hub with this key took over".into();
                        (Mark::Fault, "In use elsewhere")
                    }
                };
                ("From anywhere, encrypted".into(), state)
            }
            Way::Tailscale => self.tailscale_row(app, &now, &mut shown),
            Way::Custom => {
                if self.field.is_some() {
                    match (&self.wrong, self.going) {
                        (_, Some(Going::Custom)) => shown.step = "Checking".into(),
                        (Some(why), _) => (shown.step, shown.fault) = (why.clone(), true),
                        _ => shown.step = format!("Point it at http://127.0.0.1:{}", now.port().unwrap_or(7420)),
                    }
                }
                shown.address = now.custom.is_some();
                match &now.custom {
                    Some(url) => (url.clone(), on(true)),
                    None => ("An https address you run".into(), (Mark::None, "Not set")),
                }
            }
            Way::Local => ("A browser here, or over SSH".into(), on(true)),
        };
        (shown.about, shown.mark, shown.state) = (about, mark, state.into());
        if let Some((_, why)) = self.failed.as_ref().filter(|(failed, _)| *failed == way) {
            (shown.step, shown.why, shown.fault) = (why.clone(), String::new(), true);
        }
        shown
    }

    fn tailscale_row(&self, app: &App, now: &Now, shown: &mut Shown) -> (String, (Mark, &'static str)) {
        if let Some(url) = self.shared(now) {
            shown.address = true;
            let host = url.trim_start_matches("https://").to_owned();
            // The address is kept: only whether it works now is not known.
            if self.tailscale == Some(Tailscale::NotAnswering) && self.going.is_none() {
                shown.step = KEPT.into();
                return (host, (Mark::Fault, "Not answering"));
            }
            if self.machines == Some(Machines::AfterRestart) {
                shown.step = NODES.into();
            }
            return (host, match self.going {
                Some(Going::Machines) => {
                    shown.step = "So other machines can join over Tailscale".into();
                    (Mark::Busy, "Restarting")
                }
                _ if !now.tailscale_on => (Mark::None, "Off"),
                _ => (Mark::None, "On"),
            });
        }
        let word = "Your tailnet".to_owned();
        if self.going == Some(Going::Serve) {
            return (word, (Mark::Busy, "Sharing"));
        }
        let Some(state) = &self.tailscale else { return (word, (Mark::Busy, "Checking")) };
        if let Some((step, _)) = next_step(state, now.port().unwrap_or(7420), app.host.mac) {
            shown.step = step;
        }
        let said = match state {
            Tailscale::NotInstalled => (Mark::None, "Not installed"),
            Tailscale::SignedOut => (Mark::None, "Signed out"),
            Tailscale::Off => (Mark::None, "Off"),
            Tailscale::NotSharing | Tailscale::NeedsRoot => {
                shown.why = "Shares Pill on your tailnet".into();
                (Mark::None, "Not sharing yet")
            }
            Tailscale::NoHttps(_) => {
                shown.why = "Turn on HTTPS for your tailnet, once".into();
                (Mark::None, "HTTPS is off")
            }
            // The hub is asked to see it, and could not: Tailscale's doing,
            // or the hub's own words.
            Tailscale::Serving(_) => match &self.unseen {
                None => (Mark::Busy, "Checking"),
                Some(Error::Tailscale) => {
                    shown.step = AGAIN.into();
                    (Mark::Fault, "Not answering")
                }
                Some(why) => {
                    shown.step = sentence(&why.said());
                    (Mark::Fault, "Not ready")
                }
            },
            Tailscale::NotAnswering => (Mark::Fault, "Not answering"),
            Tailscale::Failed(why) => {
                shown.step = why.clone();
                (Mark::Fault, "Not shared")
            }
        };
        (word, said)
    }

    fn draw_footer(&self, app: &App, c: &mut Canvas) {
        if self.field.is_some() {
            let enter = if self.anyway.is_some() { "Use it anyway" } else { "Use this address" };
            return c.footer(&[("Enter", enter), ("Esc", "Cancel")]);
        }
        let now = app.now().cloned().unwrap_or_default();
        let way = self.way();
        let shared = self.shared(&now).is_some();
        let on = now.on(way) && (way != Way::Tailscale || shared);
        if self.waits(app) {
            return c.footer(&[("↑↓", "Move"), ("Esc", "Stop waiting")]);
        }
        let copied = self.copied.is_some();
        let enter = match way {
            Way::Relay if now.relay == Relay::Replaced => "Take it back",
            Way::Relay if on => "Pair with pill.link",
            Way::Relay => "Use pill.link",
            Way::Custom if !on => "Type the address",
            Way::Custom => "Pair with your address",
            Way::Local => "Pair on this machine",
            Way::Tailscale if on => "Pair with Tailscale",
            Way::Tailscale if shared => "Use Tailscale",
            Way::Tailscale => match &self.tailscale {
                Some(Tailscale::NotSharing | Tailscale::Failed(_)) => "Share on your tailnet",
                Some(Tailscale::NoHttps(_)) => if copied { "Copied" } else { "Copy link" },
                Some(state) if next_step(state, 0, app.host.mac).is_some_and(|(_, copies)| copies) => if copied { "Copied" } else { "Copy command" },
                _ => "",
            },
        };
        let mut pairs = Vec::new();
        if !enter.is_empty() {
            pairs.push(("Enter", enter));
        }
        if self.goes_off(app) {
            pairs.push(("x", "Turn off"));
        }
        pairs.extend([("↑↓", "Move"), ("Esc", "Back")]);
        c.footer(&pairs);
    }
}

/// A way as it is shown: what it is or where, how it stands, and what is
/// next for it.
#[derive(Default)]
struct Shown {
    about: String,
    /// That is an address, and not what the way is.
    address: bool,
    mark: Mark,
    state: String,
    step: String,
    /// What that step does, or what comes after it.
    why: String,
    fault: bool,
}

/// `Next` as lines: the first few are the step, the rest say why.
struct Next {
    lines: Vec<String>,
    first: usize,
    fault: bool,
}

impl Shown {
    fn next(&self, room: usize) -> Next {
        let room = if self.fault { room.saturating_sub(3) } else { room };
        // One word (a link, that no space breaks) is cut; what is copied is
        // all of it.
        let mut lines = if self.step.is_empty() { Vec::new() } else { wrap(&self.step, room) };
        let first = lines.len();
        if !self.why.is_empty() {
            lines.push(self.why.clone());
        }
        Next { lines, first, fault: self.fault }
    }
}

/// The one next step a state of Tailscale's has, and whether it is copied.
fn next_step(state: &Tailscale, port: u16, mac: bool) -> Option<(String, bool)> {
    Some(match state {
        Tailscale::NotInstalled if mac => ("tailscale.com/download".into(), true),
        Tailscale::NotInstalled => ("curl -fsSL https://tailscale.com/install.sh | sh".into(), true),
        Tailscale::SignedOut | Tailscale::Off if mac => ("Sign in from the Tailscale app".into(), false),
        Tailscale::SignedOut | Tailscale::Off => ("sudo tailscale up".into(), true),
        Tailscale::NotSharing => (serve_command(port), false),
        Tailscale::NeedsRoot => (format!("sudo {}", serve_command(port)), true),
        Tailscale::NoHttps(url) => (url.clone(), true),
        Tailscale::NotAnswering if mac => ("Open the Tailscale app".into(), false),
        Tailscale::NotAnswering => ("sudo systemctl start tailscaled".into(), true),
        Tailscale::Serving(_) | Tailscale::Failed(_) => return None,
    })
}

/// Another's words with a capital, and no full stop: a caption.
fn sentence(text: &str) -> String {
    let mut letters = text.trim_end_matches('.').chars();
    letters.next().map(|c| c.to_uppercase().chain(letters).collect()).unwrap_or_default()
}
