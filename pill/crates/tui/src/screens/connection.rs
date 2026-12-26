//! Connection: how the person's devices reach this hub.

use ratatui::style::Style;

use crate::app::{App, Copied, Done, Event, Job};
use crate::hub::{Error, Now, Relay, Way};
use crate::keys::Key;
use crate::setup::{check_https, Answers, Machines};
use crate::tailscale::{serve_command, Tailscale};
use crate::ui::{step, Canvas, Field, Mark, Row, Said, NAME, VALUE};

/// How long `✓ Connected` is shown before the code takes its place.
const HELD_MS: u64 = 600;
/// How often Tailscale is looked at while its row is selected.
const LOOK_MS: u64 = 3000;
/// How long ago an `Enter` may have been for it still to be meant.
const EARLY_MS: u64 = 3000;
/// Under a Tailscale that answers here, and not the hub.
const AGAIN: &str = "Trying again.";
/// Under one that answers neither, where the hub has its address already.
const KEPT: &str = "May not open until Tailscale answers.";
const NODES: &str = "Machines can join after the hub's next restart.";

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
    setup: bool,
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
    turning_off: Option<bool>,
    copied: Option<u64>,
}

impl Connection {
    pub fn new(setup: bool, at: Option<Way>) -> Connection {
        let selected = Way::ALL.iter().position(|way| Some(*way) == at).unwrap_or(0);
        Connection { setup, selected, going: None, early: None, failed: None, ready_at: None, tailscale: None, looked_at: None, looking: false, refreshed_at: None, unseen: None, settled: None, machines: None, field: None, wrong: None, anyway: None, turning_off: None, copied: None }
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
                    app.go_pair(Some(way), self.setup);
                }
            } else {
                self.ready_at = None;
            }
        }
    }

    fn key(&mut self, app: &mut App, key: &Key) {
        if let Some(on_yes) = &mut self.turning_off {
            match key {
                Key::Up | Key::Char('k') => *on_yes = false,
                Key::Down | Key::Char('j') => *on_yes = true,
                Key::Char('y') => self.turn_off(app),
                Key::Enter if *on_yes => self.turn_off(app),
                Key::Enter | Key::Esc => self.turning_off = None,
                _ => {}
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
            Key::Up | Key::Char('k') => self.select(step(self.selected, 4, false)),
            Key::Down | Key::Char('j') => self.select(step(self.selected, 4, true)),
            Key::Char(c @ '1'..='4') => {
                self.select(*c as usize - '1' as usize);
                if !self.waits(app) {
                    self.enter(app);
                }
            }
            Key::Enter if self.waits(app) => {}
            Key::Enter => self.enter(app),
            Key::Char('x') if !self.setup && self.way() != Way::Local && app.now().is_some_and(|now| now.on(self.way())) => self.turning_off = Some(false),
            Key::Esc if self.going.is_some() => self.going = None,
            Key::Esc if self.setup => app.go_setup(),
            Key::Esc => app.go_home(),
            _ => {}
        }
    }

    /// Whether `Enter` has been pressed and its end is waited for. Not with
    /// the relay in use elsewhere: that wants it pressed again.
    fn waits(&self, app: &App) -> bool {
        self.going.is_some() && !(self.way() == Way::Relay && app.now().is_some_and(|now| now.relay == Relay::Replaced))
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

    fn turn_off(&mut self, app: &mut App) {
        self.turning_off = None;
        app.jobs.push(Job::Turn { way: self.way(), on: false, again: false });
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
            Way::Local => app.go_pair(Some(way), self.setup),
            Way::Custom => match &now.custom {
                Some(_) => app.go_pair(Some(way), self.setup),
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
        c.header("Connection", if self.setup { "2 of 3" } else { "" });
        if let Some(on_yes) = self.turning_off {
            let way = self.way();
            c.put(NAME, 2, &format!("Devices that use {} lose access.", if way == Way::Custom { "your address" } else { way.name() }), Style::new());
            c.row(4, &Row { name: "Cancel", selected: !on_yes, ..Row::default() });
            c.row(5, &Row { mark: Mark::Key("y"), name: "Turn off", selected: on_yes, ..Row::default() });
            c.footer(&[("Enter", if on_yes { "Turn off" } else { "Cancel" }), ("Esc", "Back")]);
            return;
        }
        c.quiet(NAME, 2, "How your devices reach this hub");
        let mut y = 4;
        for (at, way) in Way::ALL.into_iter().enumerate() {
            let selected = at == self.selected;
            let (value, said, under) = self.row(app, way, selected);
            let field = self.field.as_ref().filter(|_| way == Way::Custom);
            // What a way is, said quietly; where the hub is, plainly.
            let is_address = match way {
                Way::Tailscale => app.now().is_some_and(|now| self.shared(now).is_some()),
                Way::Custom => app.now().is_some_and(|now| now.custom.is_some()),
                Way::Relay | Way::Local => false,
            };
            c.row(y, &Row { mark: Mark::Key(["1", "2", "3", "4"][at]), name: way.name(), value: &value, said: said.filter(|_| field.is_none()), selected, about: !is_address, own_value: field.is_some(), ..Row::default() });
            if let Some(field) = field {
                c.field(VALUE, y, field);
            }
            y += 1;
            for line in under {
                c.quiet(VALUE, y, &line);
                y += 1;
            }
        }
        self.draw_footer(app, c);
    }

    /// A way's value, its state, and the lines under it while selected.
    fn row(&self, app: &App, way: Way, selected: bool) -> (String, Option<Said>, Vec<String>) {
        let now = app.now().cloned().unwrap_or_default();
        let on = |yes: bool| (!self.setup).then(|| Said::Plain(if yes { "On" } else { "Off" }.into()));
        let mut under = Vec::new();
        let (value, said) = match way {
            Way::Relay => {
                let going = self.going == Some(Going::Way(Way::Relay));
                let said = match now.relay {
                    // Asked for a moment ago, and not begun yet.
                    Relay::Off if going => Some(Said::Busy("Connecting".into())),
                    _ if !now.relay_on && !going => if self.setup { Some(Said::Quiet("Recommended".into())) } else { on(false) },
                    Relay::Off | Relay::Connecting => Some(Said::Busy("Connecting".into())),
                    Relay::Connected if self.setup || going => Some(Said::Ok("Connected".into())),
                    Relay::Connected => on(true),
                    Relay::Disconnected => Some(Said::Busy("Reconnecting".into())),
                    Relay::Error => {
                        let why = now.relay_error.clone().map_or_else(|| "No answer from pill.link.".to_owned(), |why| sentence(&why));
                        under.push(format!("{why} Trying again."));
                        Some(Said::Fault("Can't reach".into()))
                    }
                    Relay::Replaced => {
                        under.push("Another hub with this key took over.".into());
                        Some(Said::Fault("In use elsewhere".into()))
                    }
                };
                ("From anywhere, encrypted".into(), said)
            }
            Way::Tailscale => self.tailscale_row(app, &now, &mut under),
            Way::Custom => {
                if self.field.is_some() {
                    match (&self.wrong, self.going) {
                        (_, Some(Going::Custom)) => under.push("Checking".into()),
                        (Some(why), _) => {
                            under.push(why.clone());
                            if self.anyway.is_some() {
                                under.push("Use it anyway".into());
                            }
                        }
                        _ => under.push(format!("Point it at http://127.0.0.1:{}", now.port().unwrap_or(7420))),
                    }
                }
                match &now.custom {
                    Some(url) => (url.clone(), Some(Said::Plain("On".into()))),
                    None => ("An https address you run".into(), (!self.setup).then(|| Said::Quiet("Not set".into()))),
                }
            }
            Way::Local => ("A browser here, or over SSH".into(), on(true)),
        };
        if let Some((_, why)) = self.failed.as_ref().filter(|(failed, _)| *failed == way) {
            under.push(why.clone());
        }
        (value, said, if selected { under } else { Vec::new() })
    }

    fn tailscale_row(&self, app: &App, now: &crate::hub::Now, under: &mut Vec<String>) -> (String, Option<Said>) {
        if let Some(url) = self.shared(now) {
            let host = url.trim_start_matches("https://").to_owned();
            // The address is kept: only whether it works now is not known.
            if self.tailscale == Some(Tailscale::NotAnswering) && self.going.is_none() {
                under.push(KEPT.into());
                return (host, Some(Said::Fault("Not answering".into())));
            }
            let said = match self.going {
                Some(Going::Machines) => {
                    under.push("So other machines can join over Tailscale.".into());
                    Said::Busy("Restarting".into())
                }
                _ if !now.tailscale_on => Said::Plain("Off".into()),
                _ if self.setup => Said::Ok("Ready".into()),
                _ => Said::Plain("On".into()),
            };
            if self.machines == Some(Machines::AfterRestart) {
                under.push(NODES.into());
            }
            return (host, Some(said));
        }
        let word = "Your tailnet".to_owned();
        if self.going == Some(Going::Serve) {
            return (word, Some(Said::Busy("Sharing".into())));
        }
        let Some(state) = &self.tailscale else { return (word, Some(Said::Busy("Checking".into()))) };
        if let Some((step, _)) = next_step(state, now.port().unwrap_or(7420), app.host.mac) {
            if matches!(state, Tailscale::NoHttps(_)) {
                under.push("Turn on HTTPS for your tailnet, once".into());
            }
            under.push(step);
        }
        let said = match state {
            Tailscale::NotInstalled => Said::Quiet("Not installed".into()),
            Tailscale::SignedOut => Said::Quiet("Signed out".into()),
            Tailscale::Off => Said::Quiet("Off".into()),
            Tailscale::NotSharing | Tailscale::NeedsRoot => Said::Quiet("Not sharing yet".into()),
            Tailscale::NoHttps(_) => Said::Quiet("HTTPS is off".into()),
            // The hub is asked to see it, and could not: Tailscale's doing,
            // or the hub's own words.
            Tailscale::Serving(_) => match &self.unseen {
                None => Said::Busy("Checking".into()),
                Some(Error::Tailscale) => {
                    under.push(AGAIN.into());
                    Said::Fault("Not answering".into())
                }
                Some(why) => {
                    under.push(sentence(&why.said()));
                    Said::Fault("Not ready".into())
                }
            },
            Tailscale::NotAnswering => Said::Fault("Not answering".into()),
            Tailscale::Failed(why) => {
                under.push(why.clone());
                Said::Fault("Not shared".into())
            }
        };
        (word, Some(said))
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
            Way::Relay if !self.setup && on => "Pair with pill.link",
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
        if !self.setup && on && way != Way::Local {
            pairs.push(("x", "Turn off"));
        } else {
            pairs.push(("↑↓", "Move"));
        }
        pairs.push(("Esc", "Back"));
        c.footer(&pairs);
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

fn sentence(text: &str) -> String {
    let mut letters = text.chars();
    let whole: String = letters.next().map(|c| c.to_uppercase().chain(letters).collect()).unwrap_or_default();
    if whole.ends_with('.') { whole } else { format!("{whole}.") }
}
