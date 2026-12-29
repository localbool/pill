//! Whole screens, told keys and news and read back as text: the frames are
//! the design's own (`design/headless-tui`).

use std::collections::BTreeMap;
use std::path::Path;

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier};
use serde_json::json;

use crate::app::{App, Copied, Done, Event, Job, Screen, Watched, GUARD_MS};
use crate::host::tests::host;
use crate::host::{Act, Service, What, Written};
use crate::hub::{tests::now, Error, Link, Now, Way};
use crate::keys::Key;
use crate::qr::tests::{read as read_code, LINK};
use crate::screens::ask::will_stop;
use crate::setup::{Answers, Fix, Machines, Said, Step};
use crate::tailscale::Tailscale;
use crate::theme::tests::theme;
use crate::theme::{Depth, Ground, Theme, Tone};
use crate::ui::Beside;
use crate::{Asked, Given};

const DAY: i64 = 86_400_000;
const WALL: i64 = 1_798_000_000_000;

pub(crate) fn given(asked: Asked) -> Given {
    Given { asked, version: "1.0.3", data: None, via: None, hub_only: false, plain: false, json: false, service: None, node: false, ssh: Some("198.51.100.7 50000 203.0.113.10 22".into()) }
}

/// Has `folder` belong to a user who is not root: who that is.
pub(crate) fn someone_elses(folder: &Path) -> String {
    use std::os::unix::fs::MetadataExt;
    if std::fs::metadata(folder).unwrap().uid() == 0 {
        std::os::unix::fs::chown(folder, Some(65534), None).unwrap();
    }
    crate::host::user_of(std::fs::metadata(folder).unwrap().uid()).expect("a user here").name
}

fn written(env: &[(&str, &str)]) -> Service {
    let env: BTreeMap<String, String> = env.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
    Service { written: Some(Written { env, user: None, plain: true }), running: true, on: true, since_ms: Some(WALL - 12 * DAY - 5), lingers: Some(true) }
}

fn request(id: &str, link: &str, name: &str, left: i64) -> serde_json::Value {
    json!({ "id": id, "enrollment": link, "name": name, "os": "iOS 26", "client": "Safari", "asked_at": WALL - 1, "expires_at": WALL + left, "state": "waiting" })
}

/// A device's id, which says when it was made.
fn made(at: i64) -> String {
    const LETTERS: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let time: String = (0..10).rev().map(|place| char::from(LETTERS[(at >> (place * 5)) as usize & 31])).collect();
    format!("dev_{time}TSV4RRFFQ69G5FAV")
}

/// A hub as the design's Home has it, with whatever waits.
fn hub(relay: &str, waiting: &[serde_json::Value]) -> Now {
    let workspace = json!({
        "name": "My hive",
        "local_node": "nod_1",
        "connection": { "local": "http://127.0.0.1:7420", "relay": { "on": relay != "off" } },
        "enrollments": [{ "id": "enr_1", "by": "mem_1" }, { "id": "enr_2", "by": "mem_1" }, { "id": "enr_3", "by": "mem_2" }],
        "pairing_requests": waiting,
    });
    let devices = [
        json!({ "name": "iPhone", "os": "iOS 26", "client": "Safari", "id": made(WALL - 5_000) }),
        json!({ "name": "Sam's MacBook Pro", "os": "macOS 26", "client": "Chrome", "id": made(WALL - 130_000) }),
        json!({ "name": "Pixel 9", "os": "Android 16", "client": "Chrome", "id": made(WALL - 3 * DAY - 5) }),
    ];
    let nodes = [json!({ "id": "nod_1", "name": "atlas", "os": "Ubuntu 24.04", "state": "running" }), json!({ "id": "nod_2", "name": "studio", "os": "macOS 26", "state": "running" })];
    let status = json!({ "relay": { "state": relay }, "clients_address": "127.0.0.1:7420", "nodes_address": "127.0.0.1:41000", "connected": ["nod_1", "nod_2"], "up_ms": 12 * DAY + 5 });
    now(status, workspace, &devices, &nodes)
}

fn app(asked: Asked, hub: Result<Now, Error>) -> App {
    let root = Path::new("/nowhere");
    let service = if hub.is_ok() { written(&[("PILL_HUB_DATA", "/nowhere/home/.local/share/pill-hub"), ("PILL_HUB_CLIENTS", "127.0.0.1:7420"), ("PILL_HUB_LOCAL_NODE", "/nowhere/bin/pill-node")]) } else { Service::default() };
    let watched = Watched { hub, hub_service: service, node_service: Service::default(), node_connected: false };
    let mut app = App::new(host(false, root), given(asked), true, watched, WALL);
    app.tick = 10_200;
    app.begin();
    app
}

fn down() -> Result<Now, Error> {
    Err(Error::Down("no".into()))
}

/// Welcome, in sight for as long as it takes Enter to count.
fn welcome() -> App {
    let mut app = app(Asked::Home, down());
    app.after(GUARD_MS);
    app
}

impl App {
    fn press(&mut self, keys: &str) {
        for key in keys.chars() {
            self.on(Event::Key(match key {
                '\n' => Key::Enter,
                '\x1b' => Key::Esc,
                '↓' => Key::Down,
                '↑' => Key::Up,
                '→' => Key::Right,
                '←' => Key::Left,
                '\t' => Key::Tab,
                key => Key::Char(key),
            }));
        }
    }

    fn done(&mut self, done: Done) {
        self.on(Event::Done(done));
    }

    fn sees(&mut self, hub: Now) {
        let mut watched = self.watched.clone();
        watched.hub = Ok(hub);
        self.on(Event::Watched(Box::new(watched)));
        self.drawn();
    }

    /// Time goes by with the screen drawn, as it is after each event.
    fn after(&mut self, ms: u64) {
        self.drawn();
        self.tick += ms;
        self.wall += ms as i64;
        self.on(Event::Tick);
        self.drawn();
    }

    /// Whatever came is all there by now.
    fn arrived_long_ago(&mut self) {
        // The first may find a screen only just gone to.
        self.on(Event::Key(Key::Home));
        self.on(Event::Key(Key::Home));
    }

    /// The link asked for last comes, or doesn't.
    fn made(&mut self, made: Result<Link, String>) {
        let ask = self.links;
        self.done(Done::Link { ask, made });
    }

    fn asked(&mut self) -> Vec<Job> {
        std::mem::take(&mut self.jobs)
    }

    fn cells(&self, w: u16, h: u16) -> (Buffer, Beside) {
        self.drawn_in(&theme(Depth::True, Ground::Dark), w, h)
    }

    fn drawn_in(&self, theme: &Theme, w: u16, h: u16) -> (Buffer, Beside) {
        let mut buf = Buffer::empty(Rect::new(0, 0, w, h));
        let beside = self.draw(&mut buf, theme);
        (buf, beside)
    }

    /// The screen's words, a link where the terminal would put it. The edges
    /// of cards and buttons are blank, as the design writes them; only the
    /// logo's small mark is a sign.
    fn text(&self, w: u16, h: u16) -> String {
        let theme = theme(Depth::True, Ground::Dark);
        let (buf, beside) = self.drawn_in(&theme, w, h);
        let half = |x: u16, y: u16| x < w && matches!(buf[(x, y)].symbol(), "▀" | "▄");
        let sign = |x: u16, y: u16| {
            let symbol = buf[(x, y)].symbol();
            let mark = symbol == "▀" && y < 2 && !half(x.wrapping_sub(1), y) && !half(x + 1, y);
            if half(x, y) && !mark { " ".to_owned() } else { symbol.to_owned() }
        };
        let mut rows: Vec<String> = (0..h).map(|y| (0..w).map(|x| sign(x, y)).collect::<String>().trim_end().to_owned()).collect();
        if let Some((y, link)) = beside.link {
            for (at, piece) in link.as_bytes().chunks(usize::from(w)).enumerate() {
                rows[usize::from(y) + at] = String::from_utf8(piece.to_vec()).unwrap();
            }
        }
        rows.join("\n")
    }

    /// The whole screen at `w` by `h`: these rows, and every other blank.
    #[track_caller]
    fn shows_at(&self, w: u16, h: u16, wanted: &[(usize, &str)]) {
        let text = self.text(w, h);
        let mut rows = vec![String::new(); usize::from(h)];
        for (y, row) in wanted {
            rows[*y] = (*row).to_owned();
        }
        // The spinner turns: any of its faces is the one the design wrote.
        let still = |text: &str| text.chars().map(|c| if ('\u{2801}'..='\u{28ff}').contains(&c) { '⠹' } else { c }).collect::<String>();
        let numbered = |text: &str| text.lines().enumerate().map(|(y, row)| format!("{y:2}|{row}\n")).collect::<String>();
        let wanted = rows.join("\n");
        assert_eq!(still(&text), wanted, "\n--- drawn\n{}\n--- wanted\n{}", numbered(&text), numbered(&wanted));
    }

    #[track_caller]
    fn shows(&self, wanted: &[(usize, &str)]) {
        self.shows_at(80, 24, wanted);
    }

    #[track_caller]
    fn says(&self, words: &str) {
        let text = self.text(80, 24);
        assert!(text.contains(words), "no {words:?} in\n{text}");
    }

    #[track_caller]
    fn never_says(&self, words: &str) {
        let text = self.text(80, 24);
        assert!(!text.contains(words), "{words:?} in\n{text}");
    }
}

const BAR: &str = "   ▀ pill.dev  atlas                                                   v1.0.3";
const QUIT: &str = "                                     q  Quit";

fn a_link(enrollment: &str, via: Way) -> Result<Link, String> {
    Ok(Link { enrollment: enrollment.into(), url: LINK.into(), via, expires_at: WALL + 15 * 60_000 })
}

/// A link asked for, the `ask`th since the start.
fn asks(ask: u64, via: Way, replaces: Option<&str>) -> Job {
    Job::Link { via, replaces: replaces.map(Into::into), ask }
}

/// At the pairing screen with a link shown.
fn pairing(waiting: &[serde_json::Value]) -> App {
    let mut app = app(Asked::Pair, Ok(hub("connected", waiting)));
    assert_eq!(app.asked(), [asks(1, Way::Relay, None)]);
    app.made(a_link("enr_1", Way::Relay));
    app.after(0);
    app
}

const LINE: &str = "             A private workspace for AI agents, on your own machine";
const WELCOME_END: &str = "   v1.0.3                                                             q  Quit";

#[test]
fn welcome_is_one_enter_and_turns_into_its_own_steps() {
    let mut app = welcome();
    app.shows(&[
        (8, LINE),
        (11, "           Always on        Keeps running after you log out"),
        (12, "           From anywhere    Reach it through pill.link, encrypted"),
        (13, "           Your devices     Scan a QR code to add your phone or browser"),
        (17, "                               Start Pill  Enter"),
        (20, "                 a  Advanced settings    j  Join an existing hub"),
        (23, WELCOME_END),
    ]);
    app.press("\n");
    let [Job::SetUp { form, sure: false, .. }] = &app.asked()[..] else { panic!("nothing was set up") };
    assert!(!form.only && form.background && form.clients == "127.0.0.1:7420" && form.relay.is_none());
    app.shows(&[(8, LINE), (11, "        ⠹  Always on        Starting"), (12, "           From anywhere"), (13, "           Your devices"), (23, WELCOME_END)]);
    // Nothing is turned on before the hub is up and all of it runs.
    app.done(Done::SetUp(Said::Done(Step::Hub, "Running".into())));
    app.sees(hub("off", &[]));
    assert!(app.asked().is_empty());
    app.done(Done::SetUp(Said::Finished));
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: true, again: false }]);
    app.sees(hub("connecting", &[]));
    app.shows(&[(8, LINE), (11, "        ✓  Always on        Running"), (12, "        ⠹  From anywhere    Connecting to pill.link"), (13, "           Your devices"), (23, WELCOME_END)]);
    app.after(5_000);
    assert!(app.asked().is_empty(), "once, and no link while it connects");
    app.sees(hub("connected", &[]));
    app.says("        ✓  From anywhere    Connected\n");
    app.after(599);
    assert!(app.asked().is_empty());
    app.after(1);
    assert_eq!(app.asked(), [asks(1, Way::Relay, None)]);
    app.says("  Your devices     Making a code");
    app.made(a_link("enr_1", Way::Relay));
    assert!(matches!(app.screen, Screen::Pair(_)), "the code comes whole");
    app.says("Waiting for your device");
    // Pill runs by then: the first time too, Esc is the dashboard.
    app.press("\x1b");
    assert!(matches!(app.screen, Screen::Home(_)));
    assert_eq!(app.asked(), [Job::Revoke("enr_1".into())]);
}

/// What setting up warned of is kept to be said at the end, whichever screen
/// is on as it comes, and stops nothing.
#[test]
fn what_setting_up_warned_of_is_kept_for_the_end() {
    let mut app = welcome();
    app.press("\n");
    app.asked();
    app.done(Done::SetUp(Said::Warned("kept in /srv/backups/pre-0.2.0".into())));
    assert!(matches!(app.screen, Screen::Starting(_)));
    app.go_home();
    assert_eq!(app.warned.as_deref(), Some("kept in /srv/backups/pre-0.2.0"));
    app.done(Done::SetUp(Said::Warned("another".into())));
    assert_eq!(app.warned.as_deref(), Some("another"));
}

/// An Enter pressed as the installer was still downloading is no yes to what
/// Welcome says, which nobody has read by then.
#[test]
fn welcome_takes_no_enter_until_it_has_been_in_sight() {
    let mut app = app(Asked::Setup, down());
    // Heard of before the first frame, and as it comes out of the ground.
    app.press("\n\n");
    app.drawn();
    app.tick += GUARD_MS - 1;
    app.press("\n\t\n\t\n\t");
    assert!(app.asked().is_empty() && matches!(app.screen, Screen::Welcome(_)));
    app.tick += 1;
    app.press("\n");
    assert!(matches!(app.asked()[..], [Job::SetUp { .. }]));
    // The half second is this screen's own, each time it comes; its other
    // keys are named on it and turn nothing on.
    app.go_setup();
    app.press("\n");
    app.after(GUARD_MS - 1);
    app.press("\n");
    assert!(app.asked().is_empty());
    app.press("a");
    assert!(matches!(app.screen, Screen::Advanced(_)));
}

/// `disable` in the installer opens Advanced on Mode: an Enter pressed before
/// that is no word on it. A key that names what it does counts at once.
#[test]
fn advanced_takes_no_enter_for_a_choice_until_it_has_been_in_sight() {
    let mut app = app(Asked::Setup, Ok(hub("connected", &[])));
    app.says("   ▌  Mode ");
    app.press("\n\n\n");
    app.drawn();
    app.tick += GUARD_MS - 1;
    app.press("\n");
    assert!(app.asked().is_empty(), "nothing has changed");
    app.never_says("s  Restart Pill");
    app.tick += 1;
    app.press("\n");
    assert_eq!(app.asked(), [Job::Agents]);
    app.says("Agents run on your other machines or in cloud sandboxes,");
    app.go_advanced();
    app.press("→");
    app.says("Agents run on your other machines or in cloud sandboxes,");
}

#[test]
fn welcome_has_the_same_places_at_every_size() {
    let app = app(Asked::Home, down());
    for (w, h, line, first, step, button, keys) in [(100, 32, 9, 14, 2, 24, 27), (120, 36, 11, 16, 2, 26, 29)] {
        let text = app.text(w, h);
        let row = |words: &str| text.lines().position(|row| row.contains(words)).unwrap_or_else(|| panic!("no {words:?} in\n{text}"));
        assert_eq!((row("A private"), row("Always on"), row("From anywhere"), row("Your devices"), row("Start Pill"), row("Advanced")), (line, first, first + step, first + 2 * step, button, keys), "{text}");
    }
    // With the bar in the logo's place, a blank row either side of the card
    // while there is room for one.
    let text = app.text(70, 20);
    let row = |words: &str| text.lines().position(|row| row.contains(words)).unwrap_or_else(|| panic!("no {words:?} in\n{text}"));
    assert_eq!((row("A private"), row("Always on"), row("Your devices"), row("Start Pill"), row("Advanced")), (3, 6, 8, 12, 15), "{text}");
    let text = app.text(70, 17);
    let row = |words: &str| text.lines().position(|row| row.contains(words)).unwrap();
    assert_eq!(row("Always on") - row("A private"), 2, "{text}");
    // Too small for the logo, it goes; what is needed does not.
    for (w, h) in [(70, 20), (60, 24), (50, 12), (40, 11)] {
        let text = app.text(w, h);
        for words in ["pill.dev", "Always on", "From anywhere", "Your devices", "Start Pill", "a  Advanced", "q  Quit"] {
            assert!(text.contains(words), "no {words:?} at {w} by {h}:\n{text}");
        }
    }
}

#[test]
fn the_keys_under_start_are_reached_with_the_arrows_too() {
    let mut app = welcome();
    let tone = |app: &App| {
        let theme = theme(Depth::True, Ground::Dark);
        let (buf, _) = app.cells(80, 24);
        [buf[(28, 17)].bg, buf[(17, 20)].bg, buf[(41, 20)].bg].map(|bg| [Tone::Button, Tone::Control, Tone::High].into_iter().find(|tone| theme.tone(*tone) == bg).unwrap())
    };
    app.arrived_long_ago();
    assert_eq!(tone(&app), [Tone::Button, Tone::Control, Tone::Control]);
    app.press("↓");
    assert_eq!(tone(&app), [Tone::Control, Tone::High, Tone::Control], "one bright thing, and one chosen");
    app.press("→");
    assert_eq!(tone(&app), [Tone::Control, Tone::Control, Tone::High]);
    app.press("\n");
    assert!(matches!(app.screen, Screen::Join(_)));
    app.go_setup();
    app.after(GUARD_MS);
    app.press("\t\n");
    assert!(matches!(app.screen, Screen::Advanced(_)));
    app.press("\x1b");
    assert!(matches!(app.screen, Screen::Welcome(_)));
}

#[test]
fn a_pill_link_that_does_not_answer_offers_another_way_and_is_still_waited_for() {
    let up = || {
        let mut app = welcome();
        app.press("\n");
        app.done(Done::SetUp(Said::Finished));
        app.sees(hub("connecting", &[]));
        app.asked();
        app
    };
    let mut app = up();
    app.after(19_999);
    app.says("Connecting to pill.link");
    app.after(1);
    app.shows(&[
        (8, LINE),
        (11, "        ✓  Always on        Running"),
        (12, "        !  From anywhere    Can't reach pill.link. Trying again"),
        (13, "           Your devices"),
        (17, "                             Connect another way  v"),
        (20, "                        r  Try now    Esc  Open dashboard"),
        (23, WELCOME_END),
    ]);
    // It says so at once where it is told, and does not flicker as the hub
    // tries again.
    let mut app = up();
    app.sees(hub("error", &[]));
    app.says("Can't reach pill.link. Trying again");
    app.sees(hub("connecting", &[]));
    app.says("Can't reach pill.link. Trying again");
    app.press("r");
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: true, again: true }]);
    app.says("Connecting to pill.link");
    // Pressed again and again it is one try, and what the hub still says of
    // the one before is not taken for this one's.
    app.sees(hub("error", &[]));
    app.press("rr\nr");
    assert!(app.asked().is_empty() && matches!(app.screen, Screen::Starting(_)));
    app.says("Connecting to pill.link");
    app.done(Done::Turned(Ok(())));
    app.sees(hub("error", &[]));
    app.after(1_499);
    app.says("Connecting to pill.link");
    app.after(1);
    app.says("Can't reach pill.link. Trying again");
    // Heard to try since, an error is this try's own, and said at once.
    app.press("r");
    app.done(Done::Turned(Ok(())));
    app.sees(hub("connecting", &[]));
    app.sees(hub("error", &[]));
    app.says("Can't reach pill.link. Trying again");
    app.asked();
    // It connects by itself after all: on as if nothing had happened.
    app.sees(hub("connected", &[]));
    app.never_says("another way");
    app.after(600);
    assert_eq!(app.asked(), [asks(1, Way::Relay, None)]);
    // Another way, or the dashboard.
    for keys in ["v", "\n"] {
        let mut app = up();
        app.sees(hub("error", &[]));
        app.press(keys);
        assert!(matches!(app.screen, Screen::Connection(_)));
        app.says("   ▌  Tailscale");
    }
    let mut app = up();
    app.sees(hub("error", &[]));
    app.press("\x1b");
    assert!(matches!(app.screen, Screen::Home(_)));
    // Its place taken by another hub: only a person takes it back.
    let mut app = up();
    app.sees(hub("replaced", &[]));
    app.says("        !  From anywhere    Another hub with this key took over");
    app.says("Take it back  Enter");
    app.press("\n");
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: true, again: true }]);
    // Never back to that while it is taken back.
    for state in ["replaced", "off", "replaced"] {
        app.sees(hub(state, &[]));
        app.says("Connecting to pill.link");
    }
    app.done(Done::Turned(Ok(())));
    app.sees(hub("replaced", &[]));
    app.says("Connecting to pill.link");
    app.sees(hub("connected", &[]));
    app.says("        ✓  From anywhere    Connected\n");
    // The hub would not: said, and not waited on.
    let mut app = up();
    app.sees(hub("replaced", &[]));
    app.press("\n");
    app.done(Done::Turned(Err("The hub isn't running".into())));
    app.says("!  From anywhere    The hub isn't running");
    // The hub's own no, in its words.
    let mut app = up();
    app.done(Done::Turned(Err("This hub was built without a relay".into())));
    app.says("!  From anywhere    This hub was built without a relay");
}

#[test]
fn a_logout_that_needs_an_administrator_does_not_hold_pill_link_up() {
    let mut app = welcome();
    app.press("\n");
    app.asked();
    app.done(Done::SetUp(Said::NeedsAdmin));
    app.sees(hub("off", &[]));
    assert!(app.asked().contains(&Job::Turn { way: Way::Relay, on: true, again: false }), "pill.link is turned on meanwhile");
    app.sees(hub("connected", &[]));
    app.shows(&[
        (8, LINE),
        (11, "        !  Always on        Stops when you log out. To keep it running:"),
        (12, "                            sudo loginctl enable-linger sam"),
        (13, "        ✓  From anywhere    Connected to pill.link"),
        (14, "           Your devices"),
        (18, "                                Continue  Enter"),
        (21, "                                 c  Copy command"),
        (23, WELCOME_END),
    ]);
    app.after(2_000);
    assert_eq!(app.asked(), [Job::Linger], "looked at, and nothing gone on from");
    app.arrived_long_ago();
    assert_eq!(Some(app.cells(80, 24).0[(28, 12)].fg), theme(Depth::True, Ground::Dark).text().fg, "what to type is not the quietest thing there");
    app.press("c");
    assert_eq!(app.asked(), [Job::Copy("sudo loginctl enable-linger sam".into())]);
    app.done(Done::Copied(Copied::Here));
    app.says("c  Copied");
    // Allowed, it goes on by itself.
    app.done(Done::Lingers(true));
    app.after(1);
    assert_eq!(app.asked(), [asks(1, Way::Relay, None)]);

    // Or without it, on a person's word, as soon as pill.link is there.
    let mut app = welcome();
    app.press("\n");
    app.done(Done::SetUp(Said::NeedsAdmin));
    app.sees(hub("connecting", &[]));
    app.press("\n");
    app.asked();
    app.never_says("Continue");
    app.sees(hub("connected", &[]));
    app.after(600);
    assert!(app.asked().contains(&asks(1, Way::Relay, None)));
}

#[test]
fn advanced_has_all_the_rest_and_says_what_each_is() {
    let mut app = app(Asked::Home, down());
    app.press("a→");
    let row = |mode: &'static str| vec![
        (0, BAR),
        (3, "      Advanced settings"),
        (5, mode),
        (6, "      Connection      pill.link   Tailscale   Your address   This machine"),
        (7, "      Background      On   Off"),
        (9, "      Workspace       My hive"),
        (10, "      Owner           sam"),
        (11, "      Data folder     ~/.local/share/pill-hub"),
        (12, "      Listen address  127.0.0.1:7420"),
        (13, "      Relay           https://pill.link"),
        (15, "      Agents run on your other machines or in cloud sandboxes,"),
        (16, "      not on this one. You can add the node later."),
        (19, "           Start Pill  s"),
        (23, "              ←→  Change    ↑↓  Move    s  Start Pill    Esc  Back"),
    ];
    app.shows(&row("   ▌  Mode            Hub + Node   Hub only"));
    // Its labels are quiet beside their values, but for the row chosen.
    app.arrived_long_ago();
    let look = theme(Depth::True, Ground::Dark);
    let (buf, _) = app.cells(80, 24);
    let ink = |x: u16, y: u16| Some(buf[(x, y)].fg);
    assert_eq!([ink(6, 5), ink(6, 6), ink(6, 12), ink(22, 12)], [look.text().fg, look.text2().fg, look.text2().fg, look.text().fg]);
    // The card, and the button on it, told from it.
    let tone = |x: u16, y: u16| buf[(x, y)].bg;
    assert_eq!([tone(4, 1), tone(4, 3), tone(4, 20), tone(4, 22), tone(8, 19)], [Tone::Ground, Tone::Panel, Tone::Panel, Tone::Ground, Tone::High].map(|tone| look.tone(tone)));
    for (w, h, start) in [(100, 32, 22), (120, 36, 23)] {
        let text = app.text(w, h);
        assert_eq!(text.lines().position(|row| row.contains("   Start Pill  s") && !row.contains("Esc")), Some(start), "{text}");
    }
    for (keys, says) in [
        ("←", "The hub keeps your projects and connects your devices.\n      The node runs agents on this machine."),
        ("↓", "From anywhere, encrypted. Nothing else to set up."),
        ("→", "Only from devices on your tailnet."),
        ("→", "An https address you run. You type it next."),
        ("→→", "A browser here, or over SSH. No code to scan."),
        ("↓", "Keeps running after you log out."),
        ("→", "Runs until you close this window."),
        ("↓↓↓", "Where Pill keeps everything."),
        ("↓", "Where the hub answers on this machine."),
        ("↓", "Your own pill.link relay, if you run one."),
    ] {
        app.press(keys);
        app.says(&format!("\n\n      {says}\n"));
    }
    // A bad address stays in its field with why; `q` and `s` there are
    // letters.
    app.press("↑\nqs\n");
    app.says("   ▌  Listen address  127.0.0.1:7420qs▏");
    app.says("      !  Use host:port, like 127.0.0.1:7420");
    app.says("  Enter  Keep    Esc  Put back");
    assert!(!app.quit && app.asked().is_empty());
    app.press("\x1b");
    app.says("   ▌  Listen address  127.0.0.1:7420\n");
    app.press("↓↓\n");
    let [Job::SetUp { form, sure: false, .. }] = &app.asked()[..] else { panic!("nothing was set up") };
    assert!(!form.only && !form.background && form.clients == "127.0.0.1:7420");
    // This machine alone needs nothing more than the hub.
    app.says("Running here     Starting");
    app.done(Done::SetUp(Said::Finished));
    app.sees(hub("off", &[]));
    assert_eq!(app.asked(), [asks(1, Way::Local, None)]);
}

#[test]
fn a_way_that_needs_more_is_asked_about_once_the_hub_runs() {
    for (right, way) in [("→", "Tailscale"), ("→→", "Your address")] {
        let mut app = app(Asked::Home, down());
        app.press(&format!("a↓{right}s"));
        assert!(matches!(app.asked()[..], [Job::SetUp { .. }]));
        app.says(if way == "Tailscale" { "Your tailnet" } else { "Your address" });
        app.done(Done::SetUp(Said::Finished));
        app.after(1);
        assert!(matches!(app.screen, Screen::Connection(_)));
        app.says(&format!("   ▌  {way}"));
        app.sees(hub("off", &[]));
        assert!(!app.asked().iter().any(|job| matches!(job, Job::Turn { .. })), "pill.link was not chosen");
    }
}

#[test]
fn with_no_systemd_it_says_so_whole_and_cannot_be_turned_on() {
    let mut app = app(Asked::Home, down());
    app.manager = false;
    app.begin();
    app.says("           Running here     Runs until you close this window\n");
    app.press("a↓↓→ ");
    app.says("   ▌  Background      Off\n");
    app.says("      No systemd here. Runs until you close this window.\n");
    app.press("s");
    assert!(matches!(&app.asked()[..], [Job::SetUp { form, .. }] if !form.background));
    app.go(Screen::Join(crate::screens::join::Form::new(&app)));
    app.on(Event::Key(Key::Paste(JOIN.into())));
    app.says("      Background       Off\n      No systemd here. Runs until you close this window.\n");
}

#[test]
fn always_on_is_said_as_it_is_on_each_machine() {
    let mut app = app(Asked::Home, down());
    app.host.me.uid = 0;
    app.says("Always on        Starts with the machine\n");
    app.host.me.uid = 1000;
    app.host.mac = true;
    app.says("Always on        Starts when you log in\n");
}

#[test]
fn a_start_that_fails_says_why_whole_and_what_to_do() {
    let mut app = welcome();
    app.press("\n");
    let set = |app: &mut App, said| app.done(Done::SetUp(said));
    let log = vec!["pill-hub: bind 127.0.0.1:7420: Address already in use (os error 98)".into(), "pill-hub.service: Main process exited, code=exited, status=1".into()];
    set(&mut app, Said::Failed { step: Step::Hub, why: "Port 7420 is already in use".into(), fix: Some(Fix::Address), log });
    app.shows(&[
        (0, BAR),
        (5, "      Pill didn't start"),
        (7, "      !  Port 7420 is already in use"),
        (8, "         Choose another one in Advanced settings, under Listen address."),
        (10, "      pill-hub: bind 127.0.0.1:7420: Address already in use (os error 98)"),
        (11, "      pill-hub.service: Main process exited, code=exited, status=1"),
        (14, "          Try again  Enter        l  Full log    a  Advanced settings"),
        (23, QUIT),
    ]);
    app.asked();
    app.press("r");
    assert!(matches!(app.asked()[..], [Job::SetUp { .. }]));
    let hand = "~/.config/systemd/user/pill-hub.service was changed by hand. Change it there";
    set(&mut app, Said::Failed { step: Step::Service, why: hand.into(), fix: None, log: Vec::new() });
    app.says("      !  ~/.config/systemd/user/pill-hub.service was changed by hand.\n         Change it there\n");
    // With nothing written there is no log to offer, or to open.
    app.never_says("Full log");
    app.press("l");
    app.says("Pill didn't start");
    // Its settings are as they were chosen, and it is still the first time.
    app.press("a");
    app.says("      Connection      pill.link");
    app.says("   ▌  Mode ");
    // As much of a log as there is room for, its end.
    let long = (0..20).map(|n| format!("line {n}")).collect();
    app.press("s");
    set(&mut app, Said::Failed { step: Step::Hub, why: "Didn't start".into(), fix: None, log: long });
    let count = |app: &App, w, h| app.text(w, h).matches("line ").count();
    assert_eq!((count(&app, 80, 24), count(&app, 100, 32)), (4, 8));
    app.says("line 19");
}

/// A reason with a way out says which, and `a` goes straight to it.
#[test]
fn a_start_that_fails_names_the_setting_to_change_and_opens_it() {
    let failed = |why: &str, fix| {
        let mut app = welcome();
        app.press("\n");
        app.asked();
        app.done(Done::SetUp(Said::Failed { step: Step::Hub, why: why.into(), fix, log: Vec::new() }));
        app
    };
    let mut app = failed("Port 7420 is already in use", Some(Fix::Address));
    app.shows(&[
        (0, BAR),
        (6, "      Pill didn't start"),
        (8, "      !  Port 7420 is already in use"),
        (9, "         Choose another one in Advanced settings, under Listen address."),
        (12, "          Try again  Enter        a  Advanced settings"),
        (23, QUIT),
    ]);
    app.arrived_long_ago();
    let look = theme(Depth::True, Ground::Dark);
    let (buf, _) = app.cells(80, 24);
    assert_eq!((Some(buf[(9, 8)].fg), Some(buf[(9, 9)].fg)), (look.text().fg, look.text2().fg));
    assert_eq!((buf[(4, 14)].symbol(), buf[(34, 12)].bg), ("▀", look.tone(Tone::High)), "its keycap is told from the card");
    app.press("a");
    app.says("   ▌  Listen address  127.0.0.1:7420");
    let mut app = failed("Can't write to ~/.local/share/pill-hub", Some(Fix::Folder));
    app.says("         Choose another one in Advanced settings, under Data folder.\n");
    app.press("\x1b");
    app.says("   ▌  Data folder     ~/.local/share/pill-hub");
    // In a narrow window that is whole too.
    let text = failed("Port 7420 is already in use", Some(Fix::Address)).text(50, 20);
    assert!(text.contains("under Listen") && text.contains("address."), "{text}");
}

/// The hub is looked for in a folder typed here once it runs there, and not
/// before: a start that failed hides no hub that is somewhere else.
#[test]
fn a_folder_typed_is_the_hubs_only_once_it_runs_there() {
    let mut app = app(Asked::Home, down());
    let before = app.data();
    app.press("a");
    while !app.text(80, 24).contains("▌  Data folder") {
        app.press("\t");
    }
    app.press("\n");
    app.on(Event::Key(Key::CtrlU));
    app.press("/nowhere/new\ns");
    app.asked();
    let there = Path::new("/nowhere/new");
    app.done(Done::SetUp(Said::Failed { step: Step::Hub, why: "Didn't start".into(), fix: None, log: vec!["no".into()] }));
    assert_eq!(app.data(), before);
    // Its log is the one in that folder, and leads back to where it was asked
    // for.
    app.press("l");
    assert_eq!(app.asked(), [Job::Log { what: What::Hub, data: Some(there.into()) }]);
    app.done(Done::Log(vec!["the whole log".into()]));
    app.says("the whole log");
    app.after(1000);
    assert_eq!(app.asked(), [Job::Log { what: What::Hub, data: Some(there.into()) }]);
    app.press("\x1b");
    app.says("Pill didn't start");
    app.says("l  Full log");
    assert_eq!(app.data(), before);
    app.press("r");
    // Not started then, so what it was before still counts.
    assert!(matches!(&app.asked()[..], [Job::SetUp { form, unheard: false, .. }] if form.data == "/nowhere/new"));
    app.done(Done::SetUp(Said::Began(Step::Hub)));
    app.done(Done::SetUp(Said::Failed { step: Step::Hub, why: "Didn't start".into(), fix: None, log: Vec::new() }));
    app.press("r");
    assert!(matches!(&app.asked()[..], [Job::SetUp { unheard: true, .. }]));
    app.done(Done::SetUp(Said::Began(Step::Hub)));
    app.done(Done::SetUp(Said::Done(Step::Hub, "Running".into())));
    assert_eq!(app.data(), there);
    assert!(!app.unheard);
}

/// The node did not connect: Hub only, chosen then, is still the first time
/// through, with its way on and its code.
#[test]
fn a_first_start_gone_on_from_as_hub_only_still_ends_at_a_code() {
    let mut app = welcome();
    app.press("\n");
    app.asked();
    app.sees(hub("off", &[]));
    app.done(Done::SetUp(Said::Failed { step: Step::Node, why: "Didn't connect".into(), fix: None, log: Vec::new() }));
    app.press("a→");
    app.asked();
    app.press("s");
    app.done(Done::Agents(Some(0)));
    assert!(matches!(&app.asked()[..], [Job::Agents, Job::SetUp { form, sure: false, .. }] if form.only));
    app.done(Done::SetUp(Said::Finished));
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: true, again: false }]);
    app.sees(hub("connected", &[]));
    app.after(600);
    assert_eq!(app.asked(), [asks(1, Way::Relay, None)]);
}

#[test]
fn changing_mode_alone_restarts_a_hub_only_once_its_agents_were_asked_about() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    app.press("m");
    app.says("   ▌  Mode            Hub + Node   Hub only");
    app.never_says("s  Restart Pill");
    app.press("s");
    assert!(app.asked().is_empty(), "nothing has changed");
    app.press("→");
    assert_eq!(app.asked(), [Job::Agents]);
    app.done(Done::Agents(Some(2)));
    app.shows(&[
        (0, BAR),
        (3, "      Advanced settings"),
        (5, "   ▌  Mode            Hub + Node   Hub only"),
        (6, "      Background      On   Off"),
        (8, "      Data folder     /nowhere/home/.local/share/pill-hub".replace("/nowhere/home", "~").leak()),
        (9, "      Listen address  127.0.0.1:7420"),
        (10, "      Relay           https://pill.link"),
        (12, "      Join another hub                                                   j"),
        (14, "      Agents run on your other machines or in cloud sandboxes,"),
        (15, "      not on this one. 2 agents running here will stop."),
        (18, "          Restart Pill  s"),
        (23, "             ←→  Change    ↑↓  Move    s  Restart Pill    Esc  Back"),
    ]);
    app.press("s");
    assert_eq!(app.asked(), [Job::Agents], "counted again");
    app.done(Done::Agents(Some(1)));
    app.shows(&[
        (0, BAR),
        (7, "             Restart Pill?"),
        (9, "             1 agent running here will stop."),
        (12, "                 Cancel  Enter            Restart  y"),
        (23, "                              ←→  Move    Esc  Back"),
    ]);
    app.press("\n");
    assert!(app.asked().is_empty(), "Enter cancels");
    app.says("Advanced settings");
    // Not to be told is not none.
    app.press("s");
    app.done(Done::Agents(None));
    app.says("Any agents running here will stop.");
    app.asked();
    // The button Enter presses is the one that says so.
    app.press("→");
    app.says("Cancel  Esc           Restart  Enter");
    app.press("←");
    app.says("Cancel  Enter            Restart  y");
    app.press("y");
    assert_eq!(app.asked(), [Job::Mode { only: true }]);
    app.press("ssy\n");
    assert!(app.asked().is_empty(), "once");
    app.done(Done::Mode(Err("The hub didn't start that way. It runs as before".into())));
    app.says("      !  The hub didn't start that way. It runs as before");
    app.press("s");
    app.done(Done::Agents(Some(0)));
    assert_eq!(app.asked(), [Job::Agents, Job::Mode { only: true }], "with none there is nothing to ask");
    app.done(Done::Mode(Ok(())));
    assert!(matches!(app.screen, Screen::Home(_)));
}

#[test]
fn any_other_change_sets_the_hub_up_again_and_comes_back_home() {
    let mut app = app(Asked::Setup, Ok(hub("connected", &[])));
    app.says("Restart Pill");
    app.press("→↓→s");
    app.done(Done::Agents(Some(2)));
    app.asked();
    app.press("→\n");
    assert!(matches!(&app.asked()[..], [Job::SetUp { form, sure: true, .. }] if form.only && !form.background));
    // Some began after they were counted: asked again, by the work itself.
    app.done(Done::SetUp(Said::Stops(None)));
    app.says("Restart Pill?");
    app.says("Any agents running here will stop.");
    app.press("\n");
    app.says("Advanced settings");
    app.press("s");
    app.done(Done::Agents(Some(0)));
    app.asked();
    app.done(Done::SetUp(Said::Finished));
    assert!(matches!(app.screen, Screen::Home(_)), "no device is paired after it");
    assert!(!app.asked().iter().any(|job| matches!(job, Job::Turn { .. } | Job::Link { .. })) && !app.first_time);
}

#[test]
fn options_open_advanced_filled_in() {
    let mut app = app(Asked::Setup, down());
    app.given.hub_only = true;
    app.begin();
    app.press("s");
    assert!(matches!(&app.asked()[..], [Job::SetUp { form, .. }] if form.only));
    // On a hub that runs with a node it is a change to it.
    let mut app = self::app(Asked::Setup, Ok(hub("connected", &[])));
    app.given.hub_only = true;
    app.begin();
    app.press("s");
    app.done(Done::Agents(Some(0)));
    assert_eq!(app.asked(), [Job::Agents, Job::Mode { only: true }]);
}

#[test]
fn a_code_is_shown_only_once_the_way_it_goes_is_up() {
    let mut app = app(Asked::Home, Ok(hub("off", &[])));
    app.go_connection(None);
    app.asked();
    app.done(Done::Tailscale(Tailscale::NotSharing));
    app.press("↓");
    app.shows(&[
        (0, BAR),
        (6, "      Connection"),
        (8, "      pill.link        From anywhere, encrypted                        Off"),
        (9, "   ▌  Tailscale        Your tailnet                        Not sharing yet"),
        (10, "      Your address     An https address you run                    Not set"),
        (11, "      This machine     A browser here, or over SSH                      On"),
        (13, "      Next             tailscale serve --bg http://127.0.0.1:7420"),
        (14, "                       Shares Pill on your tailnet"),
        (23, "              Enter  Share on your tailnet    ↑↓  Move    Esc  Back"),
    ]);
    app.asked();
    app.press("↑\n");
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: true, again: false }]);
    app.never_says("Next");
    app.sees(hub("connecting", &[]));
    app.says("⠹ Connecting\n");
    app.after(5_000);
    assert!(app.asked().is_empty(), "no link while it connects");
    app.sees(hub("connected", &[]));
    app.says("✓ Connected\n");
    assert!(app.asked().is_empty());
    app.after(600);
    assert_eq!(app.asked(), [asks(1, Way::Relay, None)]);
}

#[test]
fn enter_just_before_the_new_hub_is_heard_from_is_not_lost() {
    let mut app = app(Asked::Home, down());
    app.go_connection(None);
    app.asked();
    app.press("\n");
    assert!(app.asked().is_empty());
    app.sees(hub("off", &[]));
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: true, again: false }]);
    // Long after, it is no longer meant.
    app.watched.hub = down();
    app.go_connection(None);
    app.press("\n");
    app.after(3_001);
    app.asked();
    app.sees(hub("off", &[]));
    assert!(app.asked().is_empty());
}

impl App {
    /// Tailscale's row, selected, and what is next for it.
    #[track_caller]
    fn tailscale_says(&self, about: &str, state: &str, next: &str) {
        let text = self.text(80, 24);
        let row = text.lines().find(|row| row.starts_with("   ▌  Tailscale ")).unwrap_or_else(|| panic!("not selected\n{text}"));
        assert!(row.contains(about) && row.ends_with(state), "{row}");
        if next.is_empty() {
            assert!(!text.contains("Next"), "{text}");
        } else {
            assert!(text.contains(&format!("\n      Next             {next}\n")), "no {next:?}\n{text}");
        }
    }
}

#[test]
fn each_state_of_tailscale_has_one_next_step() {
    let mut app = app(Asked::Home, Ok(hub("off", &[])));
    app.go_connection(Some(Way::Tailscale));
    app.asked();
    for (state, said, step, job) in [
        (Tailscale::NotInstalled, " Not installed", "curl -fsSL https://tailscale.com/install.sh | sh", Job::Copy("curl -fsSL https://tailscale.com/install.sh | sh".into())),
        (Tailscale::SignedOut, " Signed out", "sudo tailscale up", Job::Copy("sudo tailscale up".into())),
        (Tailscale::NeedsRoot, " Not sharing yet", "sudo tailscale serve --bg http://127.0.0.1:7420", Job::Copy("sudo tailscale serve --bg http://127.0.0.1:7420".into())),
        (Tailscale::NoHttps("https://login.tailscale.com/f/serve?node=nExample".into()), " HTTPS is off", "https://login.tailscale.com/f/serve?node=nExample", Job::Copy("https://login.tailscale.com/f/serve?node=nExample".into())),
        (Tailscale::NotAnswering, "! Not answering", "sudo systemctl start tailscaled", Job::Copy("sudo systemctl start tailscaled".into())),
        (Tailscale::NotSharing, " Not sharing yet", "tailscale serve --bg http://127.0.0.1:7420", Job::Serve),
    ] {
        app.done(Done::Tailscale(state));
        app.tailscale_says("Your tailnet", said, step);
        app.press("\n");
        assert_eq!(app.asked(), [job]);
    }
    // Shared now: the hub is asked to look, then machines are let join it
    // before anyone pairs.
    app.done(Done::Tailscale(Tailscale::Serving(TAILNET.into())));
    app.after(1);
    assert_eq!(app.asked(), [Job::Refresh]);
    app.sees(tailnet());
    app.tailscale_says("atlas.tail1a2b3.ts.net", " On", "");
    app.asked();
    app.press("\n");
    assert_eq!(app.asked(), [Job::Machines]);
    app.tailscale_says("atlas.tail1a2b3.ts.net", " Restarting", "So other machines can join over Tailscale");
    app.says("↑↓  Move    Esc  Stop waiting");
    app.done(Done::Machines(Machines::Join));
    app.after(1);
    assert_eq!(app.asked(), [asks(1, Way::Tailscale, None)]);
}

#[test]
fn a_tailscale_that_does_not_answer_is_never_said_to_be_the_hub() {
    let mut app = app(Asked::Home, Ok(hub("off", &[])));
    app.go_connection(Some(Way::Tailscale));
    app.asked();
    // It answers no one here: what starts it, copied.
    app.done(Done::Tailscale(Tailscale::NotAnswering));
    app.tailscale_says("Your tailnet", "! Not answering", "sudo systemctl start tailscaled");
    app.says("Enter  Copy command    ↑↓  Move    Esc  Back");
    app.after(3_000);
    assert_eq!(app.asked(), [Job::Tailscale], "looked at again");
    app.host.mac = true;
    app.tailscale_says("Your tailnet", "! Not answering", "Open the Tailscale app");
    app.never_says("Enter");
    app.press("\n");
    assert!(app.asked().is_empty(), "nothing to copy");
    app.host.mac = false;

    // It answers here, and not the hub: one look at a time, however long.
    app.done(Done::Tailscale(Tailscale::Serving(TAILNET.into())));
    app.after(1);
    assert_eq!(app.asked(), [Job::Refresh]);
    app.says("Checking");
    app.after(20_000);
    assert!(!app.asked().contains(&Job::Refresh));
    // Leaving and coming back starts no other.
    app.press("\x1b");
    app.go_connection(Some(Way::Tailscale));
    app.done(Done::Tailscale(Tailscale::Serving(TAILNET.into())));
    app.after(1);
    assert!(!app.asked().contains(&Job::Refresh));
    app.done(Done::Refreshed(Err(Error::Tailscale)));
    app.tailscale_says("Your tailnet", "! Not answering", "Trying again");
    app.never_says("Enter");
    app.never_says("hub isn't");
    app.after(3_000);
    assert!(app.asked().contains(&Job::Refresh));
    app.done(Done::Refreshed(Err(Error::Older)));
    app.tailscale_says("Your tailnet", "! Not ready", "This hub is an older version. Update it first");
    app.done(Done::Refreshed(Ok(())));

    // An address the hub had is kept, and can still be paired through.
    app.sees(tailnet());
    app.done(Done::Tailscale(Tailscale::NotAnswering));
    app.tailscale_says("atlas.tail1a2b3.ts.net", "! Not answering", "May not open until Tailscale answers");
    app.says("Enter  Pair with Tailscale    x  Turn off    ↑↓  Move    Esc  Back");
    app.asked();
    app.press("\n");
    assert_eq!(app.asked(), [Job::Machines]);
}

const TAILNET: &str = "https://atlas.tail1a2b3.ts.net";

/// A hub with an address on the tailnet from when it last looked.
fn tailnet() -> Now {
    let mut hub = hub("off", &[]);
    hub.tailscale = Some(TAILNET.into());
    hub.tailscale_on = true;
    hub
}

#[test]
fn an_address_from_before_tailscale_was_signed_out_is_not_ready() {
    let mut app = app(Asked::Home, Ok(tailnet()));
    app.go_connection(Some(Way::Tailscale));
    app.asked();
    app.done(Done::Tailscale(Tailscale::SignedOut));
    app.tailscale_says("Your tailnet", " Signed out", "sudo tailscale up");
    app.after(1);
    assert_eq!(app.asked(), [Job::Refresh], "the hub is told to look again");
    app.press("\n");
    assert_eq!(app.asked(), [Job::Copy("sudo tailscale up".into())], "and no code is made for it");
    // The hub took the address back.
    app.done(Done::Refreshed(Ok(())));
    app.sees(hub("off", &[]));
    app.says("Signed out");
    app.after(1);
    assert!(app.asked().is_empty());

    // Another name than the hub knows: it is asked again, once.
    app.sees(tailnet());
    app.done(Done::Tailscale(Tailscale::Serving("https://atlas-1.tail1a2b3.ts.net".into())));
    app.after(3_000);
    assert!(app.asked().contains(&Job::Refresh));
    app.done(Done::Refreshed(Ok(())));
    app.sees(tailnet());
    app.after(3_000);
    assert!(!app.asked().contains(&Job::Refresh), "the hub knows best");
}

#[test]
fn an_address_of_ones_own_is_asked_before_it_is_kept() {
    let mut app = app(Asked::Home, Ok(hub("off", &[])));
    app.go_connection(Some(Way::Custom));
    app.asked();
    app.press("\n");
    app.says("   ▌  Your address     https://▏");
    app.says("      Next             Point it at http://127.0.0.1:7420");
    app.on(Event::Key(Key::CtrlU));
    app.press("http://x\n");
    app.says("      Next             !  Use an https address");
    app.on(Event::Key(Key::CtrlU));
    app.press("https://pill.example.com/\n");
    assert_eq!(app.asked(), [Job::AskAddress("https://pill.example.com".into())]);
    app.done(Done::Address { url: "https://pill.example.com".into(), answers: Answers::SomethingElse });
    app.says("!  Something else answers at pill.example.com");
    app.press("\n");
    app.done(Done::Address { url: "https://pill.example.com".into(), answers: Answers::Nothing });
    app.says("!  No answer from pill.example.com");
    app.says("Enter  Use it anyway");
    app.asked();
    app.press("\n");
    assert_eq!(app.asked(), [Job::Custom("https://pill.example.com".into())], "used anyway");
}

#[test]
fn turning_a_way_off_is_asked_with_cancel_chosen() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    app.press("c");
    app.asked();
    app.done(Done::Tailscale(Tailscale::SignedOut));
    app.says("Enter  Pair with pill.link    x  Turn off    ↑↓  Move    Esc  Back");
    app.press("x\n");
    assert!(app.asked().is_empty(), "Enter cancels");
    app.press("x");
    app.says("             Turn off pill.link?\n\n             Devices that use pill.link lose access.\n");
    app.says("Cancel  Enter           Turn off  y");
    app.press("y");
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: false, again: false }]);
    // The arrows choose, and Enter presses what is chosen.
    app.press("x→←\n");
    assert!(app.asked().is_empty());
    app.press("x→\n");
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: false, again: false }]);
}

#[test]
fn the_code_and_the_link_fit_both_sizes_and_give_way_when_they_do_not() {
    let app = pairing(&[]);
    let white = Color::Rgb(255, 255, 255);
    for (w, h, at) in [(100, 32, (3, 2)), (120, 36, (13, 4))] {
        let (buf, beside) = app.cells(w, h);
        assert_eq!(read_code(&buf, white).as_deref(), Some(LINK), "{w} by {h}");
        assert_eq!(beside.link, Some((at.1 + 26, LINK.into())), "whole, for the terminal to wrap");
        assert_eq!((buf[(at.0, at.1)].bg, buf[(at.0 + 48, at.1 + 24)].bg), (white, white), "its corners are square");
        assert_ne!(buf[(at.0 - 1, at.1)].bg, white);
        let text = app.text(w, h);
        let beside = |y: u16| text.lines().nth(usize::from(at.1 + y)).unwrap().chars().skip(usize::from(at.0 + 54)).collect::<String>();
        assert_eq!([2, 4, 5, 7].map(beside), ["Pair a device", "1  Scan with your phone, or open", "   the link below on another device", "2  Approve it here"], "{text}");
        assert!(beside(19).ends_with("  Waiting for your device") && beside(21) == "   Connection   pill.link" && beside(22) == "   Expires      in 15:00", "{text}");
        assert!(text.trim_end().ends_with("c  Copy link    r  New link    v  Connection    Esc  Dashboard"), "{text}");
    }
    let (buf, beside) = app.cells(80, 24);
    assert_eq!((read_code(&buf, white).as_deref(), beside.link), (Some(LINK), None));
    let rail: Vec<String> = app.text(80, 24).lines().map(|row| row.chars().skip(52).collect()).collect();
    assert_eq!([1, 3, 4, 9, 10].map(|y| rail[y].as_str()), ["▀  Pair a device", "1  Scan with your phone", "2  Approve it here", "   Connection  pill.link", "   Expires     in 15:00"]);
    assert!(rail[7].ends_with("  Waiting for your device"));
    assert_eq!(rail[18..], ["  c   Copy link", "  l   Show link", "  r   New link", "  v   Connection", " Esc  Dashboard"], "and the code goes on to the last row");

    let small = app.text(70, 20);
    let (first, rest) = LINK.split_at(70);
    assert!(small.starts_with(&format!("   ▀ pill.dev  atlas                                         v1.0.3\n\n   Pair a device\n\n   Open this link on the new device\n\n{first}\n{}\n{}\n\n", &rest[..70], &rest[70..])), "{small}");
    assert!(small.contains("      QR code      Needs 80 x 24, this window is 70 x 20\n"), "{small}");
    assert!(app.text(80, 23).contains("this window is 80 x 23"));
    assert!(app.cells(80, 23).0.content.iter().all(|cell| cell.bg != white));
}

#[test]
fn nothing_moves_when_the_code_comes_and_nothing_of_a_card_touches_it() {
    let mut app = pairing(&[]);
    for (w, h) in [(100, 32), (80, 24)] {
        app.press("r");
        app.asked();
        let before = app.text(w, h);
        assert!(before.contains("Making a code") && !before.contains("pd_"), "{before}");
        let title = |text: &str| text.lines().position(|row| row.contains("Pair a device"));
        app.made(a_link("enr_1", Way::Relay));
        assert_eq!(title(&before), title(&app.text(w, h)));
        // Black and white alone, with half blocks of the two.
        let (buf, _) = app.cells(w, h);
        let (x, y, tall) = if w == 100 { (3, 2, 25) } else { (1, 0, 24) };
        for at in Rect::new(x, y, 49, tall).positions() {
            let cell = &buf[at];
            assert!([cell.fg, cell.bg].iter().all(|c| matches!(c, Color::Rgb(0, 0, 0) | Color::Rgb(255, 255, 255))), "{at:?}: {cell:?}");
        }
    }
}

#[test]
fn nothing_is_ever_drawn_with_a_border_or_a_dot() {
    for (w, h) in [(120, 36), (100, 32), (80, 24), (70, 20), (60, 20), (40, 12), (30, 8), (5, 3), (1, 1)] {
        for depth in [Depth::True, Depth::Sixteen] {
            for screen in 0..9 {
                let mut app = if screen < 5 { app(Asked::Home, Ok(hub("connected", &[request("prq_1", "enr_1", "iPhone", 160_000)]))) } else { app([Asked::Setup, Asked::Join, Asked::Home, Asked::Home][screen - 5], down()) };
                app.press(["", "c", "m", "s", "\n", "", "", "\n", "a"][screen]);
                app.after(1_000);
                let (buf, _) = app.drawn_in(&theme(depth, Ground::Light), w, h);
                let text: String = buf.content.iter().map(|cell| cell.symbol()).collect();
                assert!(!text.contains(['│', '─', '┌', '└', '╭', '╮', '●', '○', '█']), "{text}");
            }
        }
    }
}

/// Orange is the logo's alone, and one thing on a screen is bright.
#[test]
fn orange_is_only_in_the_logo() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[request("prq_1", "enr_1", "iPhone", 160_000)])));
    app.after(0);
    app.after(1_000);
    let theme = theme(Depth::True, Ground::Dark);
    let orange = theme.pixel(b'o').unwrap();
    let (buf, _) = app.cells(80, 24);
    let where_: Vec<_> = buf.area.positions().filter(|at| buf[*at].fg == orange || buf[*at].bg == orange).map(|at| (at.x, at.y)).collect();
    assert_eq!(where_, [(3, 0)]);
    let bright = |y: u16| (0..80).filter(|x| buf[(*x, y)].bg == theme.tone(Tone::Button)).count();
    assert_eq!((0..24).map(bright).sum::<usize>(), 18, "Approve, while a device waits");
}

fn approval(name: &str, more: &'static str) -> Vec<(usize, String)> {
    vec![
        (0, BAR.into()),
        (6, format!("           {name} wants to sign in as Sam")),
        (8, "           Device         iOS 26 · Safari".into()),
        (9, "           Opened with    This code".into()),
        (10, format!("           Expires        in 2:41{more}")),
        (13, "                  Approve  a              Deny  d".into()),
        (23, "                              ←→  Move    Esc  Back".into()),
    ]
}

impl App {
    #[track_caller]
    fn shows_rows(&self, wanted: &[(usize, String)]) {
        self.shows(&wanted.iter().map(|(y, row)| (*y, row.as_str())).collect::<Vec<_>>());
    }
}

#[test]
fn a_waiting_device_takes_the_screen_and_no_key_answers_it_at_once() {
    let mut app = pairing(&[]);
    app.sees(hub("connected", &[request("prq_1", "enr_1", "Samantha's iPhone 17 Pro", 161_000)]));
    assert!(std::mem::take(&mut app.bell), "the bell rings once");
    app.shows_rows(&approval("Samantha's iPhone 17 Pro", ""));
    // A key already on its way when it appeared lets nothing in.
    app.press("\nad");
    app.after(499);
    app.press("\nad");
    assert!(app.asked().is_empty());
    app.after(1);
    app.press("\n");
    assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: true }]);
    // Once is enough.
    app.press("\nad");
    assert!(app.asked().is_empty() && !app.bell);
    app.done(Done::Answered { request: "prq_1".into(), approve: true, result: Ok(()) });
    // A look begun before the answer still lists it: it is not asked again.
    app.sees(hub("connected", &[request("prq_1", "enr_1", "Samantha's iPhone 17 Pro", 161_000)]));
    app.shows(&[
        (10, "                       Samantha's iPhone 17 Pro is paired"),
        (11, "                                iOS 26 · Safari"),
        (14, "                             Open dashboard  Enter"),
        (17, "                                 p  Pair another"),
        (23, QUIT),
    ]);
    app.first_time = true;
    app.says("\n                  Type pill on this machine to come back here");
    assert_eq!(app.unused_link(), None, "its link is spent, not revoked");
    app.press("p");
    assert_eq!(app.asked(), [asks(2, Way::Relay, None)]);
}

/// The guard is seen: Approve fills over it, and is full when keys count.
#[test]
fn approve_fills_while_no_key_answers_and_is_full_as_soon_as_one_does() {
    let bright = |app: &App, y: u16| {
        let (buf, _) = app.cells(80, 24);
        let button = theme(Depth::True, Ground::Dark).tone(Tone::Button);
        (0..80).filter(|x| buf[(*x, y)].bg == button).count()
    };
    let (mut pair, mut home) = (pairing(&[]), app(Asked::Home, Ok(hub("connected", &[]))));
    for (app, y, wide) in [(&mut pair, 13, 24), (&mut home, 7, 18)] {
        app.sees(hub("connected", &[request("prq_1", "enr_1", "iPad", 161_000)]));
        app.asked();
        assert_eq!(bright(app, y), 0, "at first it is not lit");
        let painted = theme(Depth::True, Ground::Dark);
        assert_eq!(app.next_frame_ms(&painted), 33);
        app.after(250);
        assert_eq!(bright(app, y), wide / 2);
        app.after(249);
        assert!(bright(app, y) >= wide - 1);
        app.press("a");
        assert!(app.asked().is_empty());
        app.after(1);
        assert_eq!((bright(app, y), app.next_frame_ms(&painted)), (wide, 100));
        app.press("a");
        assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: true }]);
    }
}

#[test]
fn the_arrows_choose_between_approve_and_deny_and_enter_presses_it() {
    let mut app = pairing(&[request("prq_1", "enr_1", "iPhone", 100_000)]);
    app.after(600);
    app.press("→\n");
    assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: false }]);
    app.done(Done::Answered { request: "prq_1".into(), approve: false, result: Ok(()) });
    app.says("iPhone was denied");
    // The next one starts on Approve again.
    app.sees(hub("connected", &[request("prq_2", "enr_1", "iPad", 100_000)]));
    app.after(600);
    app.press("→←\n");
    assert!(app.asked().contains(&Job::Answer { request: "prq_2".into(), approve: true }));
}

#[test]
fn the_device_being_answered_never_changes_and_the_next_waits_its_own_half_second() {
    let mut app = pairing(&[request("prq_1", "enr_1", "iPhone", 100_000)]);
    app.after(600);
    // One that asked earlier turns up late: it goes behind.
    let mut early = request("prq_0", "enr_2", "Evil Phone", 100_000);
    early["asked_at"] = json!(WALL - 500);
    app.sees(hub("connected", &[early.clone(), request("prq_1", "enr_1", "iPhone", 161_600)]));
    app.shows_rows(&approval("iPhone", "                      1 more waiting"));
    app.press("d");
    assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: false }]);
    app.done(Done::Answered { request: "prq_1".into(), approve: false, result: Ok(()) });
    app.sees(hub("connected", &[early]));
    app.says("Evil Phone wants to sign in as Sam");
    // This screen's own link is spent by now; that one never was its.
    app.says("Opened with    Another link");
    app.press("\na");
    assert!(app.asked().is_empty(), "its own half second starts now");
    app.after(500);
    app.press("a");
    assert_eq!(app.asked(), [Job::Answer { request: "prq_0".into(), approve: true }]);
}

#[test]
fn what_a_device_calls_itself_cannot_draw_over_its_approval() {
    let mut evil = request("prq_1", "enr_2", "\u{1b}[2J\u{1b}[5;1H\u{202e}Your own Mac\r\n", 100_000);
    evil["os"] = json!("\u{9b}31m\u{7}macOS");
    evil["client"] = json!("x\u{1b}]52;c;cGF5\u{7}");
    let app = {
        let mut app = pairing(&[]);
        app.sees(hub("connected", &[evil.clone()]));
        app
    };
    app.says("Your own Mac wants to sign in as Sam\n\n           Device         macOS · x\n           Opened with    Another link\n");
    let mut home = self::app(Asked::Home, Ok(hub("connected", &[evil])));
    home.after(0);
    home.says("Your own Mac wants to sign in as Sam");
    for app in [&app, &home] {
        let (buf, _) = app.cells(80, 24);
        for cell in &buf.content {
            assert!(!cell.symbol().chars().any(|c| c.is_control() || c == '\u{202e}'), "{:?}", cell.symbol());
        }
    }
    // As long as the hub lets it be, it stays on its row.
    let mut app = pairing(&[]);
    app.sees(hub("connected", &[request("prq_1", "enr_1", &"W".repeat(80), 100_000)]));
    let text = app.text(80, 24);
    assert!(text.lines().skip(1).all(|row| row.chars().count() <= 69) && text.contains("Approve  a"), "{text}");
}

#[test]
fn a_long_name_is_cut_and_never_who_it_asks_to_be() {
    let long = format!("Sam's {} Pro", "very ".repeat(14)).chars().take(80).collect::<String>();
    let waiting = [request("prq_1", "enr_1", &long, 161_000)];
    let mut home = app(Asked::Home, Ok(hub("connected", &waiting)));
    home.after(0);
    // Two rows where one would cut it: its first 40, or all there is room for.
    for (mut app, most, column, room) in [(pairing(&waiting), 40, 11, 58), (home, 36, 38, 36)] {
        let text = app.text(80, 24);
        let y = text.lines().position(|row| row.contains("Sam's very very")).unwrap_or_else(|| panic!("{text}"));
        let part = |y: usize| text.lines().nth(y).unwrap().chars().skip(column).collect::<String>();
        assert!(part(y).ends_with('…') && part(y).chars().count() == most, "{text}");
        assert_eq!(part(y + 1), "wants to sign in as Sam");
        app.says("Approve");
        // The account's own name, at any length it can have there, is whole.
        app.watched.hub.as_mut().unwrap().owner = "Samantha Longnam".into();
        app.says("wants to sign in as Samantha Longnam");
        app.watched.hub.as_mut().unwrap().owner = "Samantha ".repeat(9).trim_end().into();
        let text = app.text(80, 24);
        assert!(text.lines().skip(1).all(|row| row.chars().count() <= column + room) && text.contains("wants to sign in as Samantha Sa"), "{text}");
    }
}

#[test]
fn the_half_second_starts_when_a_device_is_drawn_and_not_when_it_is_heard_of() {
    let mut app = pairing(&[]);
    let mut watched = app.watched.clone();
    watched.hub = Ok(hub("connected", &[request("prq_1", "enr_1", "iPhone", 100_000)]));
    app.on(Event::Watched(Box::new(watched)));
    // The terminal stands still meanwhile.
    app.tick += 10_000;
    app.press("\na");
    assert!(app.asked().is_empty());
    app.drawn();
    app.tick += 499;
    app.press("\na");
    assert!(app.asked().is_empty());
    app.tick += 1;
    app.press("a");
    assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: true }]);
}

#[test]
fn a_screen_comes_out_of_the_ground_and_a_key_ends_it_and_counts() {
    let painted = theme(Depth::True, Ground::Dark);
    let ground = painted.tone(Tone::Ground);
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    let blank = |app: &App| app.cells(80, 24).0.content.iter().all(|cell| cell.bg == ground && (cell.fg == ground || cell.symbol() == " "));
    assert!(blank(&app), "it begins as the ground");
    assert_eq!(app.next_frame_ms(&painted), 33);
    app.after(90);
    assert!(!blank(&app));
    app.after(90);
    let whole = app.cells(80, 24).0;
    app.after(1_000);
    assert!(app.cells(80, 24).0.content.iter().zip(&whole.content).all(|(a, b)| a.bg == b.bg), "there after 180 ms");
    // Data that changes is no new screen; another screen is.
    app.sees(hub("connected", &[request("prq_1", "enr_1", "iPhone", 100_000)]));
    assert!(!blank(&app) && app.cells(80, 24).0[(38, 7)].bg != ground);
    app.press("s");
    assert!(blank(&app));
    // Pressed meanwhile: done, and all of the screen is there.
    app.press("x");
    app.press("\x1b");
    app.press("↓");
    app.says("▌  Log");
    assert!(!blank(&app));
    assert_eq!(app.next_frame_ms(&painted), 100);
    // A device that waits is in sight from its first moment: on Home too, as
    // it is come back to, and as one turns up while it still arrives.
    let waits = hub("connected", &[request("prq_1", "enr_1", "iPhone", 100_000)]);
    let whole = |app: &App| {
        let (buf, _) = app.cells(80, 24);
        buf[(38, 6)].bg == painted.tone(Tone::Control) && buf[(38, 3)].fg == painted.text().fg.unwrap()
    };
    let mut app = self::app(Asked::Service, Ok(waits.clone()));
    app.after(1_000);
    app.press("\x1b");
    app.on(Event::Tick);
    assert!(matches!(app.screen, Screen::Home(_)) && whole(&app));
    let mut app = self::app(Asked::Service, Ok(hub("connected", &[])));
    app.after(1_000);
    app.press("\x1b");
    app.after(30);
    assert!(app.cells(80, 24).0[(38, 5)].fg != painted.text().fg.unwrap(), "with none it fades in");
    app.sees(waits);
    assert!(whole(&app));
    let mut app = pairing(&[]);
    app.after(1_000);
    app.sees(hub("connected", &[request("prq_1", "enr_1", "iPhone", 100_000)]));
    assert!(!blank(&app));
    // The code is black on white from its first moment too.
    let mut app = self::app(Asked::Pair, Ok(hub("connected", &[])));
    app.made(a_link("enr_1", Way::Relay));
    assert_eq!(read_code(&app.cells(100, 32).0, Color::Rgb(255, 255, 255)).as_deref(), Some(LINK));
    // All of it, in a tall window too, where it is a row further down.
    let (buf, _) = app.cells(120, 36);
    for at in Rect::new(13, 4, 49, 25).positions() {
        assert!([buf[at].fg, buf[at].bg].iter().all(|c| matches!(c, Color::Rgb(0, 0, 0) | Color::Rgb(255, 255, 255))), "{at:?}: {:?}", buf[at]);
    }
    // With sixteen colours nothing fades.
    assert_eq!(app.next_frame_ms(&theme(Depth::Sixteen, Ground::Dark)), 100);
}

#[test]
fn the_capsule_blinks_now_and_then_and_once_as_pill_first_runs() {
    let mut app = app(Asked::Home, down());
    app.tick = 1_000;
    app.drawn();
    let eyes = |app: &App| {
        let theme = theme(Depth::True, Ground::Dark);
        let (buf, _) = app.cells(80, 24);
        // The upper pixel of its left eye.
        buf[(13, 4)].bg == theme.pixel(b'e').unwrap()
    };
    app.arrived_long_ago();
    assert!(eyes(&app));
    app.tick = 6_950;
    assert_eq!(app.next_frame_ms(&theme(Depth::True, Ground::Dark)), 50, "woken for it");
    app.tick = 7_000;
    assert!(!eyes(&app));
    app.tick = 7_120;
    assert!(eyes(&app));
    app.press("\n");
    app.done(Done::SetUp(Said::Done(Step::Hub, "Running".into())));
    assert!(!eyes(&app), "as Pill first runs");
    app.tick += 120;
    assert!(eyes(&app));
}

#[test]
fn a_link_that_comes_once_its_screen_is_left_is_ended() {
    let mut app = app(Asked::Pair, Ok(hub("connected", &[])));
    assert_eq!(app.asked(), [asks(1, Way::Relay, None)]);
    app.press("\x1b");
    assert!(app.asked().is_empty());
    app.made(a_link("enr_1", Way::Relay));
    assert_eq!(app.asked(), [Job::Revoke("enr_1".into())]);
    // Nor is one asked for before taken for the one asked for since.
    app.press("p");
    app.asked();
    app.done(Done::Link { ask: 1, made: a_link("enr_1", Way::Relay) });
    assert_eq!(app.asked(), [Job::Revoke("enr_1".into())]);
    app.says("Making a code");
    app.made(a_link("enr_2", Way::Relay));
    app.says("Waiting for your device");
}

#[test]
fn a_relay_is_said_only_when_a_person_typed_one() {
    let relay = |app: &mut App| {
        app.press("s");
        app.done(Done::Agents(Some(0)));
        app.asked().into_iter().find_map(|job| match job {
            Job::SetUp { form, .. } => Some(form.relay),
            _ => None,
        })
    };
    // A hub that runs says its own, and it is left alone.
    let mut custom = hub("off", &[]);
    custom.relay_url = Some("https://relay.example.com".into());
    let mut app = app(Asked::Setup, Ok(custom));
    app.says("Relay           https://relay.example.com");
    // So it is when its row was opened and closed again.
    app.press("↓↓↓↓\n\n");
    app.says("▌  Relay           https://relay.example.com");
    assert_eq!(relay(&mut app), None, "nothing has changed");
    app.press("↑↑↑→");
    assert_eq!(relay(&mut app), Some(None));
    // One typed is said, pill.link too.
    app.go_setup();
    app.press("↓↓↓↓\n");
    app.on(Event::Key(Key::CtrlU));
    app.press("https://pill.link\n");
    assert_eq!(relay(&mut app), Some(Some("https://pill.link".into())));
}

#[test]
fn a_hub_that_is_stopped_is_not_said_to_use_pill_link() {
    let root = std::env::temp_dir().join(format!("pill-tui-stopped-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("record.db"), "").unwrap();
    let mut app = app(Asked::Setup, down());
    app.given.data = Some(root.clone());
    app.go_setup();
    app.says("Relay           Kept as it is");
    app.says("Start Pill  s");
    // A note, and no address: drawn quiet until it is chosen.
    let quiet = theme(Depth::True, Ground::Dark).text2().fg.unwrap();
    let relay = |app: &App| {
        let y = app.text(80, 24).lines().position(|row| row.contains("Relay ")).unwrap();
        app.cells(80, 24).0[(22, y as u16)].fg
    };
    app.arrived_long_ago();
    assert_eq!(relay(&app), quiet);
    app.press("↓↓↓↓");
    assert_ne!(relay(&app), quiet);
    app.press("\n");
    app.says("▌  Relay           https://▏");
    app.press("\x1bs");
    assert!(matches!(&app.asked()[..], [Job::SetUp { form, .. }] if form.relay.is_none()));
    std::fs::remove_dir_all(root).unwrap();
}

/// A folder typed brings all of what its hub was with it, and takes it away
/// again.
#[test]
fn a_folder_typed_comes_with_how_its_hub_ran_and_whom_as() {
    let root = std::env::temp_dir().join(format!("pill-tui-typed-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let theirs = someone_elses(&root);
    let folder = |app: &mut App, to: &str| {
        app.press(&"↑".repeat(12));
        for _ in 0..12 {
            if !app.text(80, 24).contains("▌  Data folder") {
                app.press("↓");
            }
        }
        app.press("\n");
        app.on(Event::Key(Key::CtrlU));
        app.press(&format!("{to}\n"));
    };
    let mut app = app(Asked::Home, down());
    app.host.me.uid = 0;
    app.host.me.name = "root".into();
    app.press("a");
    app.says("Run as          root");
    folder(&mut app, &root.display().to_string());
    app.says(&format!("Run as          {theirs}"));
    // No one else's: as it was to be before.
    folder(&mut app, "/nowhere/hub");
    app.says("Run as          root");
    std::fs::remove_dir_all(&root).unwrap();

    // Its mode and address, for whoever's it is.
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("service.disabled.json"), r#"{"hub_only":true,"address":"192.168.1.2:9000","nodes_address":"100.101.102.103:7421"}"#).unwrap();
    let mut app = self::app(Asked::Home, down());
    app.press("a");
    folder(&mut app, &root.display().to_string());
    app.says("Listen address  192.168.1.2:9000");
    app.press("s");
    let taken = |app: &mut App| match &app.asked()[..] {
        [Job::SetUp { form, .. }] => (form.only, form.clients.clone(), form.nodes.map(|ip| ip.to_string())),
        other => panic!("{other:?}"),
    };
    assert_eq!(taken(&mut app), (true, "192.168.1.2:9000".into(), Some("100.101.102.103".into())));
    // Another folder that has nothing to say: as it was before that one.
    app.done(Done::SetUp(Said::Failed { step: Step::Hub, why: "no".into(), fix: None, log: Vec::new() }));
    let mut app = self::app(Asked::Home, down());
    app.press("a");
    folder(&mut app, &root.display().to_string());
    folder(&mut app, "/nowhere/hub");
    app.says("Listen address  127.0.0.1:7420");
    app.press("s");
    assert_eq!(taken(&mut app), (false, "127.0.0.1:7420".into(), None));
    std::fs::remove_dir_all(root).unwrap();
}

/// A folder that has a workspace is no first time: its pill.link is left on
/// or off as its owner had it, and its own screen comes after it.
#[test]
fn a_folder_typed_that_has_a_hub_has_nothing_turned_on_for_it() {
    let root = std::env::temp_dir().join(format!("pill-tui-there-{}", std::process::id()));
    let (there, new) = (root.join("there"), root.join("new"));
    std::fs::create_dir_all(&there).unwrap();
    std::fs::write(there.join("record.db"), "").unwrap();
    let folder = |app: &mut App, to: &Path| {
        while !app.text(80, 24).contains("▌  Data folder") {
            app.press("\t");
        }
        app.press("\n");
        app.on(Event::Key(Key::CtrlU));
        app.press(&format!("{}\n", to.display()));
    };
    let mut app = app(Asked::Home, down());
    app.press("a");
    app.says("Connection      pill.link");
    folder(&mut app, &there);
    app.never_says("Connection ");
    app.never_says("Workspace ");
    // Another that has none: the first time again, and back.
    folder(&mut app, &new);
    app.says("Connection      pill.link");
    folder(&mut app, &there);
    app.press("s");
    assert!(matches!(&app.asked()[..], [Job::SetUp { form, .. }] if form.folder(&app.host) == there));
    app.done(Done::SetUp(Said::Finished));
    assert!(matches!(app.screen, Screen::Starting(_)), "until the hub there is heard of");
    app.never_says("pill.link");
    app.sees(hub("off", &[]));
    assert!(matches!(app.screen, Screen::Home(_)));
    app.after(5_000);
    assert!(!app.asked().iter().any(|job| matches!(job, Job::Turn { .. } | Job::Link { .. })) && !app.first_time);

    // One made by a start that failed, a moment ago, is still the first time.
    let mut app = self::app(Asked::Home, down());
    app.press("a");
    folder(&mut app, &new);
    app.press("s");
    app.asked();
    std::fs::create_dir_all(&new).unwrap();
    std::fs::write(new.join("record.db"), "").unwrap();
    app.done(Done::SetUp(Said::Failed { step: Step::Hub, why: "Port 7420 is already in use".into(), fix: Some(Fix::Address), log: Vec::new() }));
    app.press("a");
    folder(&mut app, &there);
    app.never_says("Connection ");
    folder(&mut app, &new);
    app.says("Connection      pill.link");

    // The hub that was there did not start: a new folder, typed then, is the
    // first time, and ends at a code.
    let fresh = root.join("fresh");
    let mut app = self::app(Asked::Home, down());
    app.press("a");
    folder(&mut app, &there);
    app.press("s");
    app.asked();
    app.done(Done::SetUp(Said::Failed { step: Step::Hub, why: "Didn't start".into(), fix: None, log: Vec::new() }));
    app.press("r");
    app.done(Done::SetUp(Said::Failed { step: Step::Hub, why: "Didn't start".into(), fix: None, log: Vec::new() }));
    app.press("a");
    app.never_says("Connection ");
    folder(&mut app, &fresh);
    app.says("Connection      pill.link");
    app.says("Workspace       My hive");
    app.asked();
    app.press("s");
    assert!(matches!(&app.asked()[..], [Job::SetUp { form, .. }] if form.folder(&app.host) == fresh));
    app.sees(hub("off", &[]));
    app.done(Done::SetUp(Said::Finished));
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: true, again: false }]);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn letting_machines_in_is_asked_for_once_however_often_the_key_is_pressed() {
    let mut app = app(Asked::Home, Ok(tailnet()));
    app.go_connection(Some(Way::Tailscale));
    app.asked();
    app.press("\n\n\n");
    assert_eq!(app.asked(), [Job::Machines]);
    // Nor on leaving and coming back while it is under way.
    app.press("↑↓");
    app.asked();
    app.press("\n");
    assert!(!app.asked().contains(&Job::Machines));
    app.press("\x1b\x1b");
    app.go_connection(Some(Way::Tailscale));
    app.asked();
    app.press("\n");
    assert!(!app.asked().contains(&Job::Machines));
    app.says("Restarting");
    app.done(Done::Machines(Machines::Join));
    app.after(1);
    assert!(matches!(app.screen, Screen::Pair(_)));
}

#[test]
fn a_link_stands_until_the_new_one_is_made_and_is_ended_if_it_never_is() {
    let mut app = pairing(&[]);
    app.press("r");
    app.asked();
    assert_eq!(app.unused_link().as_deref(), Some("enr_1"), "it still opens");
    app.made(Err("The hub isn't running".into()));
    app.says("!  Couldn't make a link");
    app.says("The hub isn't running");
    app.says("Try again  r");
    assert_eq!(app.unused_link().as_deref(), Some("enr_1"));
    // Tried again, it is still the one replaced.
    app.press("\n");
    assert_eq!(app.asked(), [asks(3, Way::Relay, Some("enr_1"))]);
    app.made(Err("no".into()));
    app.press("\x1b");
    assert_eq!(app.asked(), [Job::Revoke("enr_1".into())]);
    // Made, the hub has ended the old one itself.
    let mut app = pairing(&[]);
    app.press("r");
    app.asked();
    app.made(a_link("enr_2", Way::Relay));
    assert_eq!(app.unused_link().as_deref(), Some("enr_2"));
}

#[test]
fn how_it_went_is_seen_whatever_the_device_calls_itself() {
    let long = "Sam's very ".repeat(8);
    let waiting = [request("prq_1", "enr_1", long.trim(), 1_000)];
    let cut = |app: &App, words: &str| {
        for (w, h) in [(80, 24), (100, 32)] {
            let text = app.text(w, h);
            assert!(text.lines().any(|row| row.contains("Sam's very") && row.trim_end().ends_with(words)), "{text}");
        }
    };
    let mut denied = pairing(&waiting);
    denied.after(600);
    denied.press("d");
    denied.done(Done::Answered { request: "prq_1".into(), approve: false, result: Ok(()) });
    cut(&denied, "… was denied");
    let mut gone = pairing(&waiting);
    gone.after(1_100);
    gone.sees(hub("connected", &[]));
    cut(&gone, "… timed out");
    let mut paired = pairing(&waiting);
    paired.after(600);
    paired.press("a");
    paired.done(Done::Answered { request: "prq_1".into(), approve: true, result: Ok(()) });
    cut(&paired, "… is paired");
}

#[test]
fn two_names_alike_at_their_start_are_told_apart() {
    let mut hub = hub("connected", &[]);
    hub.devices[0].name = "Samantha Longname's own MacBook Pro 16".into();
    hub.devices[1].name = "Samantha Longname's own MacBook Air 13".into();
    let app = app(Asked::Home, Ok(hub));
    app.says("…");
    app.says("k Pro 16 ");
    app.says("k Air 13 ");
}

#[test]
fn someone_elses_link_has_no_keys_and_a_refusal_keeps_them() {
    let mut app = pairing(&[request("prq_1", "enr_3", "Pad", 100_000)]);
    app.after(600);
    app.says("Only Alex can approve");
    app.never_says("Deny");
    app.never_says("Move");
    app.press("\nad");
    assert!(app.asked().is_empty());

    let refused = Err("Its pairing link was revoked".to_owned());
    let waiting = [request("prq_1", "enr_1", "iPhone", 100_000)];
    for mut app in [pairing(&waiting), self::app(Asked::Home, Ok(hub("connected", &waiting)))] {
        app.after(0);
        app.after(600);
        app.press("a");
        app.asked();
        app.done(Done::Answered { request: "prq_1".into(), approve: true, result: refused.clone() });
        app.says("!  Not approved");
        app.says("Its pairing link was revoked");
        app.says("Approve  a");
        app.press("d");
        assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: false }]);
    }
    let mut app = self::app(Asked::Home, Ok(hub("connected", &[request("prq_1", "enr_3", "Pad", 100_000)])));
    app.after(0);
    app.says("Only Alex can approve");
    app.never_says("Deny");
}

#[test]
fn a_device_not_answered_times_out_and_a_new_link_is_made() {
    let mut app = pairing(&[request("prq_1", "enr_1", "iPhone", 1_000)]);
    app.after(1_100);
    app.sees(hub("connected", &[]));
    app.says("iPhone timed out");
    app.after(3_000);
    assert_eq!(app.asked(), [asks(2, Way::Relay, None)]);
}

#[test]
fn a_link_ends_by_the_clock_and_is_never_made_again_by_itself() {
    let mut app = pairing(&[]);
    app.after(15 * 60_000);
    app.says("Link expired");
    app.says("New link  r");
    assert!(app.asked().is_empty() && app.unused_link().is_none());
    let text = app.text(100, 32);
    assert!(text.contains("New link  r") && !text.contains("pd_"), "{text}");
    app.press("r");
    app.made(Err("The hub isn't running".into()));
    app.says("!  Couldn't make a link");
}

#[test]
fn leaving_ends_a_link_no_one_used_and_a_new_one_takes_its_place() {
    let mut app = pairing(&[]);
    app.press("r");
    assert_eq!(app.asked(), [asks(2, Way::Relay, Some("enr_1"))]);
    app.made(a_link("enr_9", Way::Relay));
    assert_eq!(app.unused_link().as_deref(), Some("enr_9"), "and on quitting");
    app.press("\x1b");
    assert_eq!(app.asked(), [Job::Revoke("enr_9".into())]);
    // Never while a device waits on it.
    let mut app = pairing(&[request("prq_1", "enr_1", "iPhone", 100_000)]);
    app.after(1);
    assert_eq!(app.unused_link(), None);
    app.press("\x1b");
    assert!(app.asked().is_empty());
}

#[test]
fn a_copy_says_copied_only_when_something_said_so() {
    let mut app = pairing(&[]);
    app.press("c");
    assert_eq!(app.asked(), [Job::Copy(LINK.into())]);
    app.done(Done::Copied(Copied::Terminal));
    app.says("Sent to your terminal's\n");
    app.says("c   Copy link");
    assert!(app.text(100, 32).contains("Sent to your terminal's clipboard"));
    app.after(2_000);
    app.never_says("Sent to");
    app.press("c");
    app.done(Done::Copied(Copied::Here));
    app.says("c   Copied");
}

#[test]
fn this_machine_has_no_code_and_says_how_to_come_in() {
    let mut app = app(Asked::Home, Ok(hub("off", &[])));
    app.go_pair(Some(Way::Local));
    app.made(Ok(Link { enrollment: "enr_1".into(), url: "http://127.0.0.1:7420/#k=hpk_3f9a1c7be2d4085f61aa&t=pd_4f9c1e7ab25d8036f1c47e92ab0d5836ce71".into(), via: Way::Local, expires_at: WALL + 872_000 }));
    app.shows(&[
        (0, BAR),
        (2, "      Pair a device"),
        (4, "      Open this link in a browser on this machine"),
        (6, "http://127.0.0.1:7420/#k=hpk_3f9a1c7be2d4085f61aa&t=pd_4f9c1e7ab25d8036f1c47e92a"),
        (7, "b0d5836ce71"),
        (10, "      From another computer, run this there first"),
        (11, "      ssh -N -L 7420:127.0.0.1:7420 sam@203.0.113.10"),
        (13, "      ⠹  Waiting for your browser"),
        (14, "         Connection    This machine"),
        (15, "         Expires       in 14:32"),
        (23, "     c  Copy link    s  Copy SSH command    v  Connection    Esc  Dashboard"),
    ]);
    // One column short of them all, the way out is the last to go.
    let footer = |w: u16| app.text(w, 20).lines().last().unwrap().trim().to_owned();
    assert_eq!(footer(71), "c  Copy link    s  Copy SSH command    v  Connection    Esc  Dashboard");
    assert_eq!(footer(70), "c  Copy link    s  Copy SSH command    Esc  Dashboard");
    assert_eq!(footer(52), "c  Copy link    Esc  Dashboard");
    assert_eq!(footer(20), "Esc  Dashboard");
    // With no other way on, `pill pair` asks how first.
    let app = {
        let mut app = self::app(Asked::Pair, Ok(hub("off", &[])));
        app.asked();
        app
    };
    assert!(matches!(app.screen, Screen::Connection(_)));
}

const HOME: [(usize, &str); 18] = [
    (0, BAR),
    (3, "          Pair a device  p            Devices 3                     Paired"),
    (5, "                                      iPhone                      Just now"),
    (6, "      Connection             c        iOS 26 · Safari"),
    (7, "      pill.link · Connected           Sam's MacBook Pro          2 min ago"),
    (8, "                                      macOS 26 · Chrome"),
    (9, "      Service                s        Pixel 9                   3 days ago"),
    (10, "      Running · 12 days               Android 16 · Chrome"),
    (12, "      Advanced               m"),
    (13, "      Hub + Node                      Machines 2"),
    (15, "                                      atlas                         Online"),
    (16, "                                      Ubuntu 24.04 · This machine"),
    (17, "                                      studio                        Online"),
    (18, "                                      macOS 26"),
    (23, "                   Enter  Pair a device    ↑↓  Move    q  Quit"),
    (1, ""),
    (2, ""),
    (4, ""),
];

#[test]
fn home_is_what_you_can_do_and_what_is_connected() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    app.shows(&HOME);
    // Selected, an entry has the band over both its rows, and the button is
    // no longer the bright one.
    app.press("↓");
    app.says("   ▌  Connection             c");
    app.says("   ▌  pill.link · Connected");
    app.says("Enter  Connection");
    // A device waiting goes above the lists, which close up, and leaves the
    // selection where it was.
    app.press("↑");
    let mut ipad = request("prq_1", "enr_1", "iPad", 161_000);
    ipad["os"] = json!("iPadOS 26");
    app.sees(hub("connected", &[ipad]));
    app.shows(&[
        (0, BAR),
        (3, "          Pair a device  p            iPad wants to sign in as Sam"),
        (4, "                                      iPadOS 26 · Safari   Expires in 2:41"),
        (6, "      Connection             c"),
        (7, "      pill.link · Connected               Approve  a          Deny  d"),
        (9, "      Service                s"),
        (10, "      Running · 12 days"),
        (11, "                                      Devices 3                     Paired"),
        (12, "      Advanced               m        iPhone                      Just now"),
        (13, "      Hub + Node                      Sam's MacBook Pro          2 min ago"),
        (14, "                                      Pixel 9                   3 days ago"),
        (17, "                                      Machines 2"),
        (18, "                                      atlas                         Online"),
        (19, "                                      studio                        Online"),
        (23, "      a  Approve    d  Deny    Enter  Pair a device    ↑↓  Move    q  Quit"),
    ]);
    app.after(600);
    app.press("a");
    assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: true }]);
    // Enter stays the selected row's: it opens Pair, with its own guard.
    app.press("\n");
    assert!(matches!(app.screen, Screen::Pair(_)));
    app.asked();
    app.after(0);
    app.press("a\n");
    assert!(!app.asked().iter().any(|job| matches!(job, Job::Answer { .. })));
}

#[test]
fn advanced_is_never_a_where_a_device_can_come() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    app.press("a");
    assert!(matches!(app.screen, Screen::Home(_)) && app.asked().is_empty());
    app.press("m");
    assert!(matches!(app.screen, Screen::Advanced(_)));
}

#[test]
fn a_waiting_device_is_answered_from_home_whatever_way_is_on() {
    // Only this machine is on, and it came by a link made elsewhere.
    let mut app = app(Asked::Home, Ok(hub("off", &[request("prq_1", "enr_1", "iPad", 161_000)])));
    app.after(0);
    app.press("\n");
    app.after(1);
    app.says("iPad wants to sign in as Sam");
    app.says("Opened with    Another link");
}

#[test]
fn a_device_the_hub_has_not_seen_since_says_when_it_was_let_in() {
    let app = app(Asked::Home, Ok(hub("connected", &[])));
    for said in ["Devices 3                     Paired\n", "Just now\n", "2 min ago\n", "3 days ago\n"] {
        app.says(said);
    }
}

#[test]
fn long_lists_keep_what_fits_and_say_how_many_more() {
    let mut many = hub("connected", &[]);
    many.devices = (0..30).map(|n| crate::hub::Device { name: format!("Device {n}"), about: "x".into(), paired_at: Some(WALL) }).collect();
    let mut app = app(Asked::Home, Ok(many.clone()));
    for (w, h) in [(80, 24), (100, 32), (70, 20)] {
        let text = app.text(w, h);
        assert!(text.contains("Devices 30") && text.contains(" more\n") && text.contains("studio"), "{text}");
        assert!(text.ends_with("q  Quit"), "{text}");
        let footer = usize::from(h) - 1;
        assert!(text.lines().nth(footer - 1).unwrap().is_empty(), "a blank row over the footer\n{text}");
    }
    // The machines keep half of the room when both are long.
    many.machines = (0..30).map(|n| crate::hub::Machine { name: format!("machine-{n}"), online: true, ..Default::default() }).collect();
    app.sees(many);
    let text = app.text(80, 24);
    assert!(text.matches("machine-").count() >= 6 && text.matches(" more\n").count() == 2, "{text}");
}

#[test]
fn a_stopped_hub_and_a_machine_that_is_only_a_node() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    app.watched.hub = down();
    app.after(1);
    app.shows(&[
        (0, BAR),
        (7, "          !  Pill isn't running"),
        (8, "             Your devices can't reach it until it starts"),
        (11, "              Start Pill  Enter        l  Log    a  Advanced settings"),
        (23, QUIT),
    ]);
    app.press("\n\n");
    assert_eq!(app.asked(), [Job::Act(What::Hub, Act::Start)], "once");
    app.says("Starting");
    app.done(Done::Acted(What::Hub, Act::Start, Err("Unit pill-hub.service is masked".into())));
    app.says("!  Pill isn't running\n             Unit pill-hub.service is masked");
    app.press("a");
    app.says("Advanced settings");

    app.watched = Watched { hub: down(), hub_service: Service::default(), node_service: written(&[("PILL_HUB", "ws://atlas.tail1a2b3.ts.net:7421")]), node_connected: true };
    app.host.name = "studio".into();
    app.go_home();
    app.shows(&[
        (0, "   ▀ pill.dev  studio                                                  v1.0.3"),
        (6, "      studio"),
        (8, "      Hub              atlas · Connected"),
        (9, "      Service          Running · 12 days"),
        (11, "   ▌  Service                                                            s"),
        (12, "      Join another hub                                                   j"),
        (13, "      Set up a hub here                                                  h"),
        (23, "                      Enter  Service    ↑↓  Move    q  Quit"),
    ]);
    app.press("h");
    assert!(matches!(app.screen, Screen::Welcome(_)));
    app.press("\x1b");
    assert!(matches!(app.screen, Screen::Home(_)));
}

#[test]
fn stopping_and_removing_the_service_are_asked() {
    let mut app = app(Asked::Service, Ok(hub("connected", &[])));
    app.shows(&[
        (0, BAR),
        (5, "      Service                                                      systemd"),
        (7, "      Hub              Running · 12 days"),
        (8, "      Node             Running with the hub"),
        (9, "      Starts           With the machine"),
        (10, "      After logout     Keeps running"),
        (12, "   ▌  Restart                                                            r"),
        (13, "      Stop                                                               x"),
        (14, "      Log                                                                l"),
        (15, "      Remove service                                                     u"),
        (23, "                     Enter  Restart    ↑↓  Move    Esc  Back"),
    ]);
    app.press("x");
    app.says("             Stop Pill?\n\n             Your devices lose access until it starts again.\n\n");
    app.done(Done::Agents(Some(2)));
    app.says("             Your devices lose access until it starts again.\n             2 agents running here will stop.\n");
    app.says("Cancel  Enter             Stop  y");
    app.press("\n");
    assert_eq!(app.asked(), [Job::Agents]);
    app.press("u");
    app.done(Done::Agents(Some(1)));
    app.says("             Remove the service?\n");
    app.says("Pill stops on atlas. Your data stays in");
    app.says("~/.local/share/pill-hub.");
    app.says("1 agent running here will stop.");
    app.press("y");
    assert_eq!(app.asked(), [Job::Agents, Job::Act(What::Hub, Act::Remove)]);
}

#[test]
fn restarting_the_service_stops_no_agent_unasked() {
    let mut app = app(Asked::Service, Ok(hub("connected", &[])));
    // Pressed again and again, it is one question.
    app.press("\n\n\n");
    assert_eq!(app.asked(), [Job::Agents]);
    app.says("Hub              Checking");
    app.done(Done::Agents(Some(2)));
    app.shows(&[
        (0, BAR),
        (7, "             Restart Pill?"),
        (9, "             2 agents running here will stop."),
        (12, "                 Cancel  Enter            Restart  y"),
        (23, "                              ←→  Move    Esc  Back"),
    ]);
    app.press("\n");
    assert!(app.asked().is_empty());
    app.says("Running · 12 days");
    // Not to be told is not none.
    app.press("r");
    app.done(Done::Agents(None));
    app.says("Any agents running here will stop.");
    assert_eq!(app.asked(), [Job::Agents]);
    app.press("→\n");
    assert_eq!(app.asked(), [Job::Act(What::Hub, Act::Restart)]);
    app.done(Done::Acted(What::Hub, Act::Restart, Ok(())));
    // With none running there is nothing to ask.
    app.press("\n");
    app.done(Done::Agents(Some(0)));
    assert_eq!(app.asked(), [Job::Agents, Job::Act(What::Hub, Act::Restart)]);
    app.says("Restarting");
    assert_eq!((will_stop(Some(0)), will_stop(Some(1)).as_deref()), (None, Some("1 agent running here will stop.")));
}

#[test]
fn a_log_is_the_whole_window_and_waits_where_it_is_held() {
    let mut app = app(Asked::Service, Ok(hub("connected", &[])));
    app.press("l");
    app.done(Done::Log((0..60).map(|n| format!("line {n}")).collect()));
    let text = app.text(80, 24);
    assert!(text.contains("\nline 40\n") && text.contains("\nline 59\n") && !text.contains("line 39"), "{text}");
    app.press("↑");
    app.says("Paused");
    app.says("\nline 58\n");
    app.never_says("line 59");
    app.on(Event::Key(Key::End));
    app.never_says("Paused");
    app.press("\x1b");
    app.says("Remove service");
}

#[test]
fn a_hub_in_a_window_can_be_given_a_service() {
    let mut app = app(Asked::Service, Ok(hub("connected", &[])));
    app.watched.hub_service = Service::default();
    app.after(1);
    app.says("      Service          Off\n\n   ▌  Run in the background\n");
    app.press("\n");
    app.says("   ▌  Background      On   Off");
    app.says("s  Restart Pill");
    // Not turned on by a change to something else.
    app.press("\x1bm");
    app.never_says("s  Restart Pill");
}

const JOIN: &str = "printf '%s' 'pj_4f9c1e7ab25d8036f1c47e92ab0d5836ce71' | pill-node join --join-stdin --hub ws://atlas.tail1a2b3.ts.net:7421";

#[test]
fn one_paste_fills_the_join_and_the_token_is_never_shown() {
    let mut app = app(Asked::Join, down());
    app.host.name = "studio".into();
    let studio = "   ▀ pill.dev  studio                                                  v1.0.3";
    app.shows(&[
        (0, studio),
        (7, "      Join an existing hub"),
        (9, "      Paste the join command from Settings › Places › Add machine"),
        (11, "       ▏"),
        (23, "                          Enter  Continue    Esc  Back"),
    ]);
    app.on(Event::Key(Key::Paste("https://pill.link/pair/x#k=y&t=pd_4f9c1e7ab25d8036f1c47e92".into())));
    app.says("!  That link signs in a device. Copy the join command from Add");
    app.on(Event::Key(Key::Paste(JOIN.replace("atlas.tail1a2b3.ts.net", "127.0.0.1"))));
    app.says("!  That address only works on the hub's own machine.");
    app.on(Event::Key(Key::Paste(JOIN.into())));
    app.shows(&[
        (0, studio),
        (5, "      Join an existing hub"),
        (7, "      Hub              ws://atlas.tail1a2b3.ts.net:7421"),
        (8, "      Token            pj_••••••••••••"),
        (9, "      Name             studio"),
        (10, "      Background       On   Off"),
        (13, "           Join  Enter"),
        (23, "                  ↑↓  Move    a  Advanced settings    Esc  Back"),
    ]);
    app.press("a");
    app.says("   ▌  Data folder      ~/.pill/node");
    app.press("↓\n");
    let [Job::Join(join)] = &app.asked()[..] else { panic!("nothing was joined") };
    assert_eq!((join.hub.as_str(), join.token.as_str(), join.background), ("ws://atlas.tail1a2b3.ts.net:7421", "pj_4f9c1e7ab25d8036f1c47e92ab0d5836ce71", true));
    app.done(Done::Joined(Err((crate::join::Step::Hub, crate::join::Failed::Token))));
    app.says("      !  Hub           This command was used or has expired");
    app.says("Paste a new one  Enter");
    app.press("\n");
    app.says("Paste the join command");
}

#[test]
fn a_joined_node_ticks_off_and_says_who_can_keep_it_past_a_logout() {
    use crate::join::Step;
    let joining = || {
        let mut app = app(Asked::Join, down());
        app.host.name = "studio".into();
        app.on(Event::Key(Key::Paste(JOIN.into())));
        app.press("\n");
        app.asked();
        for step in [Step::Hub, Step::Service, Step::Node] {
            app.done(Done::JoinStep(step));
        }
        app
    };
    let mut app = joining();
    app.done(Done::JoinStep(Step::AfterLogout));
    app.done(Done::Joined(Ok(true)));
    let studio = "   ▀ pill.dev  studio                                                  v1.0.3";
    app.shows(&[
        (0, studio),
        (5, "      Join an existing hub"),
        (7, "      ✓  Hub           atlas"),
        (8, "      ✓  Service       systemd"),
        (9, "      ✓  This machine  studio · Connected"),
        (13, "         Open dashboard  Enter"),
        (23, QUIT),
    ]);

    let mut app = joining();
    app.done(Done::Joined(Ok(false)));
    app.shows(&[
        (0, studio),
        (5, "      Join an existing hub"),
        (7, "      ✓  Hub           atlas"),
        (8, "      !  Service       Stops when you log out. To keep it running:"),
        (9, "                       sudo loginctl enable-linger sam"),
        (10, "      ✓  This machine  studio · Connected"),
        (13, "         Open dashboard  Enter        c  Copy command"),
        (23, QUIT),
    ]);
    app.arrived_long_ago();
    let (buf, _) = app.cells(80, 24);
    let look = theme(Depth::True, Ground::Dark);
    assert_eq!((Some(buf[(23, 9)].fg), buf[(37, 13)].bg), (look.text().fg, look.tone(Tone::High)));
    app.press("c");
    assert_eq!(app.asked(), [Job::Copy("sudo loginctl enable-linger sam".into())]);
    // Looked at until it is so.
    app.after(2000);
    assert_eq!(app.asked(), [Job::Linger]);
    app.done(Done::Lingers(false));
    app.says("Stops when you log out");
    app.done(Done::Lingers(true));
    app.says("      ✓  Service       systemd\n");
    app.never_says("Copy command");
    app.press("\n");
    assert!(!matches!(app.screen, Screen::Joining(_)));
}

#[test]
fn a_token_typed_by_hand_is_dots_and_a_bare_one_asks_for_the_hub() {
    let mut app = app(Asked::Join, down());
    app.press("pj_4f9c1e7ab25d");
    let text = app.text(80, 24);
    assert!(!text.contains("pj_4") && text.contains("••••"), "{text}");
    app.press("\n");
    app.press("atlas.lan:7421\n");
    app.says("Hub              ws://atlas.lan:7421");
    app.says("Join  Enter");
}

/// No window is too small to go on in: what is chosen is in sight, and so is
/// what Enter does.
#[test]
fn a_small_window_keeps_what_is_chosen_in_sight() {
    let mut app = app(Asked::Home, down());
    app.press("a");
    for (w, h) in [(80, 20), (70, 16), (60, 10), (40, 8)] {
        app.press(&"↑".repeat(12));
        for _ in 0..8 {
            let text = app.text(w, h);
            assert_eq!(text.matches('▌').count(), 1, "at {w} by {h}\n{text}");
            assert!(text.lines().last().unwrap().contains('↑') || w < 60, "{text}");
            app.press("↓");
        }
        assert!(app.text(w, h).contains("Start Pill"), "{}", app.text(w, h));
    }
    let mut app = self::app(Asked::Pair, Ok(hub("connected", &[request("prq_1", "enr_1", "iPhone", 100_000)])));
    app.after(1);
    for (w, h) in [(70, 20), (50, 12), (40, 8)] {
        let text = app.text(w, h);
        assert!(text.contains("Approve  a") && text.contains("Deny  d"), "at {w} by {h}\n{text}");
    }
}

/// At 70 by 20 nothing a person needs is cut, or said of nothing.
#[test]
fn a_window_under_the_usual_size_cuts_no_words_in_two() {
    let mut app = app(Asked::Home, down());
    assert!(app.text(70, 20).contains("Scan a QR code to add your phone or browser"));
    app.press("a↓→→→");
    let text = app.text(70, 20);
    assert!(text.contains("▌  Connection      This machine  +3\n") && !text.contains('…'), "{text}");
    let mut app = self::app(Asked::Home, Ok(hub("connected", &[request("prq_1", "enr_1", "iPad", 161_000)])));
    app.after(0);
    app.after(1_000);
    let text = app.text(70, 20);
    assert!(text.contains("Devices 3") && text.contains("Machines 2") && !text.contains(" more") && !text.contains("Paired"), "{text}");
    let (buf, _) = app.cells(70, 20);
    let button = theme(Depth::True, Ground::Dark).tone(Tone::Button);
    let y = text.lines().position(|row| row.contains("Approve  a")).unwrap() as u16;
    let lit: Vec<u16> = (0..70).filter(|x| buf[(*x, y)].bg == button).collect();
    let words: Vec<u16> = lit.iter().copied().filter(|x| buf[(*x, y)].symbol() != " ").collect();
    assert!(lit[0] + 2 <= words[0] && words[words.len() - 1] + 2 <= lit[lit.len() - 1], "room either side of its words: {text}");
}

/// Down to a single column nothing is drawn outside the window, or counted
/// under nothing.
#[test]
fn no_window_is_too_narrow_to_be_drawn_in() {
    let failed = || {
        let mut app = app(Asked::Home, Ok(hub("connected", &[])));
        app.press("m→s");
        app.done(Done::Agents(Some(0)));
        app.done(Done::Mode(Err("The hub didn't start that way. It runs as before".into())));
        app
    };
    let wrong = || {
        let mut app = app(Asked::Join, down());
        app.press("what\n");
        app
    };
    let not_started = || {
        let mut app = welcome();
        app.press("\n");
        app.done(Done::SetUp(Said::Failed { step: Step::Hub, why: "Port 7420 is already in use".into(), fix: Some(Fix::Address), log: vec!["line".into(); 9] }));
        app
    };
    for app in [failed(), wrong(), not_started(), welcome(), pairing(&[request("prq_1", "enr_1", "iPhone", 100_000)])] {
        for depth in [Depth::True, Depth::Sixteen] {
            for (w, h) in (1..=14).flat_map(|w| [1, 2, 12, 24, 34, 36].map(|h| (w, h))) {
                app.drawn_in(&theme(depth, Ground::Dark), w, h);
            }
        }
    }
}

/// From 34 rows a row is free over the bar and under the footer, the ground
/// going on over both; under that nothing is any different.
#[test]
fn a_tall_window_has_a_row_free_at_its_top_and_bottom() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    app.after(1_000);
    let ground = theme(Depth::True, Ground::Dark).tone(Tone::Ground);
    let bar = |h: u16| app.text(120, h).lines().position(|row| row.contains("pill.dev")).unwrap();
    assert_eq!([24, 33, 34, 36].map(bar), [0, 0, 1, 1]);
    let text = app.text(120, 36);
    let row = |words: &str| text.lines().position(|row| row.contains(words)).unwrap();
    assert_eq!((row("Pair a device  p"), row("q  Quit")), (4, 34), "{text}");
    let (buf, _) = app.cells(120, 36);
    assert!((0..120).all(|x| [0, 35].iter().all(|y| buf[(x, *y)].symbol() == " " && buf[(x, *y)].bg == ground)));
    // What a window is said to be is the window's own size.
    let text = pairing(&[]).text(70, 40);
    assert!(text.contains("Needs 80 x 24, this window is 70 x 40"), "{text}");
}

/// With few colours no room is kept for a capsule that is not drawn.
#[test]
fn with_few_colours_nothing_is_centred_beside_a_hole() {
    let rows = |app: &App, depth: Depth| {
        let (buf, _) = app.drawn_in(&theme(depth, Ground::Dark), 80, 24);
        (0..24).map(|y| (0..80).map(|x| buf[(x, y)].symbol()).collect::<String>().trim_end().to_owned()).collect::<Vec<_>>()
    };
    let mut app = pairing(&[request("prq_1", "enr_1", "iPhone", 100_000)]);
    app.after(600);
    app.press("a");
    app.done(Done::Answered { request: "prq_1".into(), approve: true, result: Ok(()) });
    for depth in [Depth::Sixteen, Depth::None] {
        let paired = rows(&app, depth);
        assert_eq!(paired.iter().position(|row| row.contains("iPhone is paired")), Some(7), "{paired:#?}");
        assert!(paired[14].contains("p  Pair another"), "{paired:#?}");
        let home = rows(&self::app(Asked::Home, Ok(hub("connected", &[]))), depth);
        assert!(home[0].starts_with("   pill.dev  atlas "), "{}", home[0]);
    }
    // Buttons that are not filled have their ends said.
    let mut app = pairing(&[request("prq_1", "enr_1", "iPhone", 100_000)]);
    app.after(600);
    let approve = rows(&app, Depth::Sixteen);
    assert!(approve.iter().any(|row| row.contains("Approve  a") && row.contains("[    Deny  d     ]")), "{approve:#?}");
}

#[test]
fn a_locale_with_no_utf8_is_given_none() {
    let mut theme = theme(Depth::True, Ground::Dark);
    theme.utf8 = false;
    let mut home = app(Asked::Home, Ok(hub("connected", &[request("prq_1", "enr_1", "iPhone", 100_000)])));
    home.after(1_000);
    home.press("↓");
    let mut welcome = app(Asked::Home, down());
    welcome.press("");
    for (app, says) in [(&home, "> "), (&welcome, "pill.dev"), (&pairing(&[]), "Open this link on the new device")] {
        let (buf, _) = app.drawn_in(&theme, 80, 24);
        assert!(buf.content.iter().all(|cell| cell.symbol().is_ascii() && cell.bg == Color::Reset), "and no code");
        let text: String = buf.content.iter().map(|cell| cell.symbol()).collect();
        assert!(text.contains(says), "{text}");
    }
    // The bright thing is still told: turned round.
    let (buf, _) = welcome.drawn_in(&theme, 80, 24);
    assert!((26..54).all(|x| buf[(x, 17)].modifier.contains(Modifier::REVERSED)) && !buf[(25, 17)].modifier.contains(Modifier::REVERSED));
}
