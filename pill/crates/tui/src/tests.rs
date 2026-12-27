//! Whole screens, told keys and news and read back as text: the frames are
//! the design's own (`design/headless-tui`).

use std::collections::BTreeMap;
use std::path::Path;

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Color;
use serde_json::json;

use crate::app::{App, Copied, Done, Event, Job, Screen, Watched};
use crate::host::tests::host;
use crate::host::{Act, Service, What, Written};
use crate::hub::{tests::now, Error, Link, Now, Way};
use crate::keys::Key;
use crate::qr::tests::{read as read_code, LINK};
use crate::setup::{Answers, Machines, Said, Step};
use crate::tailscale::Tailscale;
use crate::theme::tests::theme;
use crate::theme::Depth;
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
        json!({ "name": "MacBook Pro", "os": "macOS 26", "client": "Chrome", "id": made(WALL - 130_000) }),
        json!({ "name": "Pixel 9", "os": "Android 16", "client": "Chrome", "id": made(WALL - 3 * DAY - 5) }),
    ];
    let nodes = [json!({ "id": "nod_1", "name": "atlas", "os": "Linux", "state": "running" }), json!({ "id": "nod_2", "name": "studio", "os": "macOS 26", "state": "running" })];
    let status = json!({ "relay": { "state": relay }, "clients_address": "127.0.0.1:7420", "nodes_address": "127.0.0.1:41000", "connected": ["nod_1", "nod_2"], "up_ms": 12 * DAY + 5 });
    now(status, workspace, &devices, &nodes)
}

fn app(asked: Asked, hub: Result<Now, Error>) -> App {
    let root = Path::new("/nowhere");
    let service = if hub.is_ok() { written(&[("PILL_HUB_DATA", "/nowhere/home/.local/share/pill-hub"), ("PILL_HUB_CLIENTS", "127.0.0.1:7420"), ("PILL_HUB_LOCAL_NODE", "/nowhere/bin/pill-node")]) } else { Service::default() };
    let watched = Watched { hub, hub_service: service, node_service: Service::default(), node_connected: false };
    let mut app = App::new(host(false, root), given(asked), true, watched, WALL);
    app.tick = 10_000;
    app.begin();
    app
}

fn down() -> Result<Now, Error> {
    Err(Error::Down("no".into()))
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

    /// The link asked for last comes, or doesn't.
    fn made(&mut self, made: Result<Link, String>) {
        let ask = self.links;
        self.done(Done::Link { ask, made });
    }

    fn asked(&mut self) -> Vec<Job> {
        std::mem::take(&mut self.jobs)
    }

    fn cells(&self, w: u16, h: u16) -> (Buffer, Beside) {
        let theme = theme(Depth::True, (0x28, 0x2c, 0x34), (255, 255, 255));
        let mut buf = Buffer::empty(Rect::new(0, 0, w, h));
        let beside = self.draw(&mut buf, &theme);
        (buf, beside)
    }

    /// The screen as text, a link where the terminal would put it.
    fn text(&self, w: u16, h: u16) -> String {
        let (buf, beside) = self.cells(w, h);
        let mut rows: Vec<String> = (0..h).map(|y| (0..w).map(|x| buf[(x, y)].symbol().to_owned()).collect::<String>().trim_end().to_owned()).collect();
        if let Some((y, link)) = beside.link {
            for (at, piece) in link.as_bytes().chunks(usize::from(w)).enumerate() {
                rows[usize::from(y) + at] = String::from_utf8(piece.to_vec()).unwrap();
            }
        }
        rows.join("\n").trim_end().to_owned()
    }

    /// The whole screen at 80 by 24, as the design writes one: the rows at
    /// the end that are blank are cut to one, and the footer stands after.
    #[track_caller]
    fn shows(&self, frame: &str) {
        let frame = frame.trim_matches('\n');
        let text = self.text(80, 24);
        let rows: Vec<&str> = text.lines().collect();
        let text = if rows.len() == 24 { format!("{}\n\n{}", rows[..23].join("\n").trim_end(), rows[23]) } else { text };
        assert_eq!(text, frame, "\n--- drawn\n{text}\n--- wanted\n{frame}\n");
    }

    #[track_caller]
    fn says(&self, words: &str) {
        let text = self.text(80, 24);
        assert!(text.contains(words), "no {words:?} in\n{text}");
    }
}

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

#[test]
fn set_up_is_one_enter_with_hub_only_under_advanced() {
    let mut app = app(Asked::Home, down());
    app.shows(
        "
   ▀  pill.dev        Set up atlas                                      1 of 3

      Runs            Hub + Node
                      The hub keeps your projects and connects your devices.
                      The node runs agents on this machine.

      Background      On
                      Starts with the machine. Stays on after you log out.

 ›    Set up
   a  Advanced

      Enter Set up   a Advanced   q Quit
",
    );
    app.press("a→");
    app.shows(
        "
   ▀  pill.dev        Set up atlas                                      1 of 3

 ›    Runs            Hub + Node    Hub only
                      Agents run on your other machines or in cloud sandboxes,
                      not on this one. You can add the node later.

      Background      On
                      Starts with the machine. Stays on after you log out.

      Workspace       My hive
      Owner           sam
      Data folder     ~/.local/share/pill-hub
      Address         127.0.0.1:7420
      Relay           https://pill.link

      Set up

      ←→ Change   ↑↓ Move   a Close advanced   q Quit
",
    );
    // A bad address stays in its field with why; `q` there is a letter.
    app.press("↓↓↓↓↓\nq\n");
    app.says("Use host:port, like 127.0.0.1:7420");
    assert!(!app.quit);
    app.press("\x1b");
    app.says("Address         127.0.0.1:7420");
    app.press("↓↓\n");
    let [Job::SetUp { form, sure: false }] = &app.asked()[..] else { panic!("nothing was set up") };
    assert!(form.only && form.background && form.clients == "127.0.0.1:7420");
}

#[test]
fn with_no_systemd_it_says_so_whole_and_cannot_be_turned_on() {
    let mut app = app(Asked::Home, down());
    app.manager = false;
    app.begin();
    app.says("      Background      Off\n                      No systemd here. Runs until you close this window.\n");
    app.press("↑→\n");
    app.asked();
    app.press("\n");
    app.go(Screen::Join(crate::screens::join::Form::new(&app)));
    app.on(Event::Key(Key::Paste(JOIN.into())));
    app.says("      Background      Off\n                      No systemd here. Runs until you close this window.\n");
}

#[test]
fn setting_up_says_each_step_and_a_failure_what_to_do() {
    let mut app = app(Asked::Setup, down());
    app.press("\n");
    let set = |app: &mut App, said| app.done(Done::SetUp(said));
    set(&mut app, Said::Done(Step::Workspace, "My hive".into()));
    set(&mut app, Said::Done(Step::Service, "systemd".into()));
    set(&mut app, Said::Began(Step::Hub));
    let rows = app.text(80, 24);
    assert!(rows.contains("   ✓  Workspace       My hive\n   ✓  Service         systemd\n") && rows.contains("  Hub             Starting\n      Node\n      After logout"), "{rows}");
    set(&mut app, Said::Failed { step: Step::Hub, why: "Port 7420 is already in use".into(), log: vec!["pill-hub: bind 127.0.0.1:7420: Address already in use (os error 98)".into()] });
    app.shows(
        "
   ▀  pill.dev        Setting up atlas                                  1 of 3

   ✓  Workspace       My hive
   ✓  Service         systemd
   !  Hub             Port 7420 is already in use

      pill-hub: bind 127.0.0.1:7420: Address already in use (os error 98)

 › r  Try again
   l  Full log
   a  Change settings

      Enter Try again   ↑↓ Move   q Quit
",
    );
    // Why is told whole, and with it what to do.
    app.asked();
    app.press("r");
    assert!(matches!(app.asked()[..], [Job::SetUp { .. }]));
    set(&mut app, Said::Failed { step: Step::Service, why: "~/.config/systemd/user/pill-hub.service was changed by hand. Change it there".into(), log: Vec::new() });
    app.says("   !  Service         ~/.config/systemd/user/pill-hub.service was changed by\n                      hand. Change it there\n\n › r  Try again");
    app.asked();
    app.press("r");
    assert!(matches!(app.asked()[..], [Job::SetUp { .. }]));
    set(&mut app, Said::NeedsAdmin);
    app.says("   !  After logout    Needs an administrator\n                      sudo loginctl enable-linger sam\n\n ›    Continue\n   c  Copy command");
    app.after(2500);
    assert_eq!(app.asked(), [Job::Linger]);
    app.done(Done::Lingers(true));
    app.says("✓  After logout    Keeps running");
    app.press("\n");
    assert!(matches!(app.screen, Screen::Connection(_)));
}

#[test]
fn a_code_is_shown_only_once_the_way_it_goes_is_up() {
    let mut app = app(Asked::Home, Ok(hub("off", &[])));
    app.go_connection(true, None);
    app.asked();
    app.done(Done::Tailscale(Tailscale::NotSharing));
    app.shows(
        "
   ▀  pill.dev        Connection                                        2 of 3

      How your devices reach this hub

 › 1  pill.link       From anywhere, encrypted        Recommended
   2  Tailscale       Your tailnet                    Not sharing yet
   3  Your address    An https address you run
   4  This machine    A browser here, or over SSH

      Enter Use pill.link   ↑↓ Move   Esc Back
",
    );
    app.press("\n");
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: true, again: false }]);
    app.sees(hub("connecting", &[]));
    app.says("Connecting");
    app.after(5_000);
    assert!(app.asked().is_empty(), "no link while it connects");
    app.sees(hub("connected", &[]));
    app.says("✓ Connected");
    assert!(app.asked().is_empty());
    app.after(600);
    assert_eq!(app.asked(), [asks(1, Way::Relay, None)]);
    assert!(app.text(100, 32).contains("3 of 3"));
}

#[test]
fn enter_just_before_the_new_hub_is_heard_from_is_not_lost() {
    let mut app = app(Asked::Home, down());
    app.go_connection(true, None);
    app.asked();
    app.press("\n");
    assert!(app.asked().is_empty());
    app.sees(hub("off", &[]));
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: true, again: false }]);
    // Long after, it is no longer meant.
    app.watched.hub = down();
    app.go_connection(true, None);
    app.press("\n");
    app.after(3_001);
    app.asked();
    app.sees(hub("off", &[]));
    assert!(app.asked().is_empty());
}

#[test]
fn each_state_of_tailscale_has_one_next_step() {
    let mut app = app(Asked::Home, Ok(hub("off", &[])));
    app.go_connection(true, Some(Way::Tailscale));
    app.asked();
    for (state, said, step, job) in [
        (Tailscale::NotInstalled, "Not installed", "curl -fsSL https://tailscale.com/install.sh | sh", Job::Copy("curl -fsSL https://tailscale.com/install.sh | sh".into())),
        (Tailscale::SignedOut, "Signed out", "sudo tailscale up", Job::Copy("sudo tailscale up".into())),
        (Tailscale::NeedsRoot, "Not sharing yet", "sudo tailscale serve --bg http://127.0.0.1:7420", Job::Copy("sudo tailscale serve --bg http://127.0.0.1:7420".into())),
        (Tailscale::NoHttps("https://login.tailscale.com/f/serve?node=nExample".into()), "HTTPS is off", "https://login.tailscale.com/f/serve?node=nExample", Job::Copy("https://login.tailscale.com/f/serve?node=nExample".into())),
        (Tailscale::NotAnswering, "! Not answering", "sudo systemctl start tailscaled", Job::Copy("sudo systemctl start tailscaled".into())),
        (Tailscale::NotSharing, "Not sharing yet", "tailscale serve --bg http://127.0.0.1:7420", Job::Serve),
    ] {
        app.done(Done::Tailscale(state));
        app.says(&format!(" › 2  Tailscale       Your tailnet                    {said}\n"));
        app.says(&format!("                      {step}\n"));
        app.press("\n");
        assert_eq!(app.asked(), [job]);
    }
    // Shared now: the hub is asked to look, then machines are let join it
    // before anyone pairs.
    app.done(Done::Tailscale(Tailscale::Serving("https://atlas.tail1a2b3.ts.net".into())));
    app.after(1);
    assert_eq!(app.asked(), [Job::Refresh]);
    let mut ready = hub("off", &[]);
    ready.tailscale = Some("https://atlas.tail1a2b3.ts.net".into());
    ready.tailscale_on = true;
    app.sees(ready);
    app.says(" › 2  Tailscale       atlas.tail1a2b3.ts.net          ✓ Ready");
    app.asked();
    app.press("\n");
    assert_eq!(app.asked(), [Job::Machines]);
    app.says("⠋ Restarting\n                      So other machines can join over Tailscale.\n");
    app.says("      ↑↓ Move   Esc Stop waiting");
    app.done(Done::Machines(Machines::Join));
    app.after(1);
    assert_eq!(app.asked(), [asks(1, Way::Tailscale, None)]);
}

#[test]
fn a_tailscale_that_does_not_answer_is_never_said_to_be_the_hub() {
    let mut app = app(Asked::Home, Ok(hub("off", &[])));
    app.go_connection(true, Some(Way::Tailscale));
    app.asked();
    // It answers no one here: what starts it, copied.
    app.done(Done::Tailscale(Tailscale::NotAnswering));
    app.says(" › 2  Tailscale       Your tailnet                    ! Not answering\n                      sudo systemctl start tailscaled\n");
    app.says("      Enter Copy command   ↑↓ Move   Esc Back");
    app.after(3_000);
    assert_eq!(app.asked(), [Job::Tailscale], "looked at again");
    app.host.mac = true;
    app.says("! Not answering\n                      Open the Tailscale app\n");
    app.says("\n      ↑↓ Move   Esc Back");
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
    app.go_connection(true, Some(Way::Tailscale));
    app.done(Done::Tailscale(Tailscale::Serving(TAILNET.into())));
    app.after(1);
    assert!(!app.asked().contains(&Job::Refresh));
    app.done(Done::Refreshed(Err(Error::Tailscale)));
    app.says(" › 2  Tailscale       Your tailnet                    ! Not answering\n                      Trying again.\n");
    app.says("\n      ↑↓ Move   Esc Back");
    assert!(!app.text(80, 24).contains("hub isn't"), "nor is the hub blamed");
    app.after(3_000);
    assert!(app.asked().contains(&Job::Refresh));
    app.done(Done::Refreshed(Err(Error::Older)));
    app.says("! Not ready\n                      This hub is an older version. Update it first.\n");
    app.done(Done::Refreshed(Ok(())));

    // An address the hub had is kept, and can still be paired through.
    app.sees(tailnet());
    app.done(Done::Tailscale(Tailscale::NotAnswering));
    app.says(" › 2  Tailscale       atlas.tail1a2b3.ts.net          ! Not answering\n                      May not open until Tailscale answers.\n");
    app.says("      Enter Pair with Tailscale   ↑↓ Move   Esc Back");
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
    app.go_connection(true, Some(Way::Tailscale));
    app.asked();
    app.done(Done::Tailscale(Tailscale::SignedOut));
    app.says(" › 2  Tailscale       Your tailnet                    Signed out\n                      sudo tailscale up\n");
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
    app.go_connection(false, Some(Way::Custom));
    app.asked();
    app.press("\n");
    app.on(Event::Key(Key::CtrlU));
    app.press("http://x\n");
    app.says("Use an https address");
    app.on(Event::Key(Key::CtrlU));
    app.press("https://pill.example.com/\n");
    assert_eq!(app.asked(), [Job::AskAddress("https://pill.example.com".into())]);
    app.done(Done::Address { url: "https://pill.example.com".into(), answers: Answers::SomethingElse });
    app.says("Something else answers at pill.example.com");
    app.press("\n");
    app.done(Done::Address { url: "https://pill.example.com".into(), answers: Answers::Nothing });
    app.says("No answer from pill.example.com");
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
    app.says(" › 1  pill.link       From anywhere, encrypted        On");
    app.says("   3  Your address    An https address you run        Not set");
    app.says("      Enter Pair with pill.link   x Turn off   Esc Back");
    app.press("x\n");
    assert!(app.asked().is_empty(), "Enter cancels");
    app.press("x");
    app.says("Devices that use pill.link lose access.");
    app.press("y");
    assert_eq!(app.asked(), [Job::Turn { way: Way::Relay, on: false, again: false }]);
}

#[test]
fn the_code_and_the_link_fit_both_sizes_and_give_way_when_they_do_not() {
    let app = pairing(&[]);
    let white = Color::Rgb(255, 255, 255);
    let (buf, beside) = app.cells(100, 32);
    assert_eq!(read_code(&buf, white).as_deref(), Some(LINK));
    assert_eq!(beside.link, Some((28, LINK.into())), "whole, for the terminal to wrap");
    let wide = app.text(100, 32);
    assert!(wide.lines().nth(3).unwrap().ends_with("    Scan, or open the link on the new device."), "{wide}");
    assert!(wide.ends_with("      c Copy link   r New link   v Change connection   Esc Back"), "{wide}");

    let (buf, beside) = app.cells(80, 24);
    assert_eq!((read_code(&buf, white).as_deref(), beside.link), (Some(LINK), None));
    let rail: Vec<String> = app.text(80, 24).lines().map(|row| row.chars().skip(51).collect()).collect();
    assert_eq!(rail[0], "▀  Pair a device");
    assert_eq!((rail[2].as_str(), rail[3].as_str(), rail[5].as_str()), ("Scan, or open the link on", "the new device.", "Connection  pill.link"));
    assert!(rail[8].ends_with("Waiting for a device"));
    assert_eq!(rail[19..], ["c    Copy link", "l    Show link", "r    New link", "v    Change connection", "Esc  Back"]);

    let small = app.text(80, 23);
    assert!(small.contains("QR code         Needs 80 x 24. This window is 80 x 23."), "{small}");
    assert!(small.contains(&LINK[..80]) && !small.contains('▄'), "{small}");
}

#[test]
fn nothing_is_ever_drawn_with_a_border_or_a_dot() {
    for (w, h) in [(80, 24), (100, 32), (60, 20), (30, 8), (1, 1)] {
        for screen in 0..8 {
            let mut app = if screen < 4 { app(Asked::Home, Ok(hub("connected", &[request("prq_1", "enr_1", "iPhone", 160_000)]))) } else { app([Asked::Setup, Asked::Join, Asked::Home, Asked::Home][screen - 4], down()) };
            app.press(["", "c", "m", "s", "a", "", "", ""][screen]);
            let text = app.text(w, h);
            assert!(!text.contains(['│', '─', '┌', '└', '●', '○', '█']), "{text}");
        }
    }
}

#[test]
fn a_waiting_device_takes_the_screen_and_no_key_answers_it_at_once() {
    let mut app = pairing(&[]);
    app.sees(hub("connected", &[request("prq_1", "enr_1", "iPhone", 161_000)]));
    assert!(std::mem::take(&mut app.bell), "the bell rings once");
    app.shows(
        "
   ▀  pill.dev        Pair a device

      iPhone wants to sign in as Sam
      iOS 26 · Safari

 › a  Approve
   d  Deny

      Connection      pill.link
      Expires         in 2:41

      Enter Approve   d Deny   Esc Back
",
    );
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
    app.sees(hub("connected", &[request("prq_1", "enr_1", "iPhone", 161_000)]));
    app.shows(
        "
   ▀  pill.dev        Pair a device

   ✓  iPhone paired
      iOS 26 · Safari

 ›    Done
   p  Pair another

      Enter Done   ↑↓ Move   q Quit
",
    );
    assert_eq!(app.unused_link(), None, "its link is spent, not revoked");
    app.press("p");
    assert_eq!(app.asked(), [asks(2, Way::Relay, None)]);
}

#[test]
fn the_device_being_answered_never_changes_and_the_next_waits_its_own_half_second() {
    let mut app = pairing(&[request("prq_1", "enr_1", "iPhone", 100_000)]);
    app.after(600);
    // One that asked earlier turns up late: it goes behind.
    let mut early = request("prq_0", "enr_2", "Evil Phone", 100_000);
    early["asked_at"] = json!(WALL - 500);
    app.sees(hub("connected", &[early.clone(), request("prq_1", "enr_1", "iPhone", 100_000)]));
    app.says("iPhone wants to sign in as Sam");
    app.says("      Waiting         1 more");
    app.press("d");
    assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: false }]);
    app.done(Done::Answered { request: "prq_1".into(), approve: false, result: Ok(()) });
    app.sees(hub("connected", &[early]));
    app.says("Evil Phone wants to sign in as Sam");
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
        app.sees(hub("connected", &[evil]));
        app
    };
    app.says("Your own Mac wants to sign in as Sam\n      macOS · x\n      Used another link");
    let (buf, _) = app.cells(80, 24);
    for cell in &buf.content {
        assert!(!cell.symbol().chars().any(|c| c.is_control() || c == '\u{202e}'), "{:?}", cell.symbol());
    }
    // As long as the hub lets it be, it stays on its row.
    let mut app = pairing(&[]);
    app.sees(hub("connected", &[request("prq_1", "enr_1", &"W".repeat(80), 100_000)]));
    let text = app.text(80, 24);
    assert!(text.lines().all(|row| row.chars().count() <= 80) && text.contains("› a  Approve"), "{text}");
}

#[test]
fn a_long_name_is_cut_and_never_who_it_asks_to_be() {
    let long = format!("Sam's {} Pro", "very ".repeat(14)).chars().take(80).collect::<String>();
    let waiting = [request("prq_1", "enr_1", &long, 161_000)];
    let mut home = app(Asked::Home, Ok(hub("connected", &waiting)));
    home.after(0);
    for app in [pairing(&waiting), home] {
        let text = app.text(80, 24);
        let row = text.lines().nth(2).unwrap();
        assert!(row.starts_with("      Sam's very very") && row.ends_with("… wants to sign in as Sam"), "{text}");
        let name = row.trim_start().strip_suffix(" wants to sign in as Sam").unwrap();
        assert_eq!(name.chars().count(), 40);
        app.says("Approve");
        // The account's own name, at any length, leaves room for both.
        let mut app = app;
        app.watched.hub.as_mut().unwrap().owner = "Samantha ".repeat(9).trim_end().into();
        let text = app.text(80, 24);
        assert!(text.lines().nth(2).unwrap().starts_with("      Sam's v… wants to sign in as Samantha Samantha "), "{text}");
        assert!(text.lines().all(|row| row.chars().count() <= 80), "{text}");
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
    app.says("Making a link");
    app.made(a_link("enr_2", Way::Relay));
    app.says("Waiting for a device");
}

#[test]
fn setting_up_a_hub_with_agents_at_work_is_asked_first() {
    let mut app = app(Asked::Setup, Ok(hub("connected", &[])));
    app.press("\n");
    assert!(matches!(app.asked()[..], [Job::SetUp { sure: false, .. }]));
    app.done(Done::SetUp(Said::Stops(Some(2))));
    app.shows(
        "
   ▀  pill.dev        Setting up atlas                                  1 of 3

      2 agents running here will stop.

 ›    Cancel
   y  Set up

      Enter Cancel   ↑↓ Move   Esc Back
",
    );
    app.press("\n");
    assert!(app.asked().is_empty() && matches!(app.screen, Screen::Setup(_)));
    app.press("↓↓↓↓↓↓↓↓\n");
    app.asked();
    app.done(Done::SetUp(Said::Stops(None)));
    app.says("Any agents running here will stop.");
    app.press("y");
    assert!(matches!(app.asked()[..], [Job::SetUp { sure: true, .. }]));
}

#[test]
fn a_relay_is_said_only_when_a_person_typed_one() {
    let relay = |app: &mut App| {
        let [Job::SetUp { form, .. }] = &app.asked()[..] else { panic!("nothing was set up") };
        form.relay.clone()
    };
    // A hub that runs says its own, and it is left alone.
    let mut custom = hub("off", &[]);
    custom.relay_url = Some("https://relay.example.com".into());
    let mut app = app(Asked::Setup, Ok(custom));
    app.press("a");
    app.says("Relay           https://relay.example.com");
    app.press("↓↓↓↓↓↓↓↓\n");
    assert_eq!(relay(&mut app), None);
    // So it is when its row was opened and closed again.
    app.go_setup();
    app.press("a↓↓↓↓↓↓↓↓↑\n\n↓\n");
    assert_eq!(relay(&mut app), None);
    // One typed is said, pill.link too.
    app.go_setup();
    app.press("a↓↓↓↓↓↓↓↓↑\n");
    app.on(Event::Key(Key::CtrlU));
    app.press("https://pill.link\n↓\n");
    assert_eq!(relay(&mut app).as_deref(), Some("https://pill.link"));
}

#[test]
fn a_hub_that_is_stopped_is_not_said_to_use_pill_link() {
    let root = std::env::temp_dir().join(format!("pill-tui-stopped-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("record.db"), "").unwrap();
    let mut app = app(Asked::Setup, down());
    app.given.data = Some(root.clone());
    app.go_setup();
    app.press("a");
    app.says("Relay           Kept as it is");
    // A note, and no address: drawn quiet until it is chosen.
    let quiet = theme(Depth::True, (0x28, 0x2c, 0x34), (255, 255, 255)).text2().fg.unwrap();
    let relay = |app: &App| {
        let y = app.text(80, 24).lines().position(|row| row.contains("Relay")).unwrap();
        app.cells(80, 24).0[(crate::ui::VALUE, y as u16)].fg
    };
    assert_eq!(relay(&app), quiet);
    app.press("↓↓↓↓↓↓↓↓↑");
    assert_ne!(relay(&app), quiet);
    app.press("\n");
    app.says("Relay           https://▏");
    app.press("\x1b↓\n");
    assert!(matches!(&app.asked()[..], [Job::SetUp { form, .. }] if form.relay.is_none()));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_folder_typed_as_root_says_whom_the_hub_runs_as() {
    let root = std::env::temp_dir().join(format!("pill-tui-typed-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let theirs = someone_elses(&root);
    let mut app = app(Asked::Setup, down());
    app.host.me.uid = 0;
    app.host.me.name = "root".into();
    app.go_setup();
    app.press("a");
    app.says("Run as          root");
    let folder = |app: &mut App, to: &str| {
        app.press(&format!("{}{}\n", "↑".repeat(10), "↓".repeat(4)));
        app.says("Data folder     /");
        app.on(Event::Key(Key::CtrlU));
        app.press(&format!("{to}\n"));
    };
    folder(&mut app, &root.display().to_string());
    app.says(&format!("Run as          {theirs}"));
    // No one else's: as it was to be before.
    folder(&mut app, "/nowhere/hub");
    app.says("Run as          root");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn letting_machines_in_is_asked_for_once_however_often_the_key_is_pressed() {
    let mut app = app(Asked::Home, Ok(tailnet()));
    app.go_connection(false, Some(Way::Tailscale));
    app.asked();
    app.press("22\n2");
    assert_eq!(app.asked(), [Job::Machines]);
    // Nor on leaving and coming back while it is under way.
    app.press("1");
    app.asked();
    app.press("2");
    assert!(!app.asked().contains(&Job::Machines));
    app.press("\x1b\x1b");
    app.go_connection(false, Some(Way::Tailscale));
    app.asked();
    app.press("2");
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
    app.says("Couldn't make a link");
    assert_eq!(app.unused_link().as_deref(), Some("enr_1"));
    // Tried again, it is still the one replaced.
    app.press("r");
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
        let row = app.text(80, 24).lines().nth(2).unwrap().trim().to_owned();
        assert!(row.contains("Sam's very Sam's") && row.contains(words) && row.contains('…'), "{row}");
    };
    let mut denied = pairing(&waiting);
    denied.after(600);
    denied.press("d");
    denied.done(Done::Answered { request: "prq_1".into(), approve: false, result: Ok(()) });
    cut(&denied, "Denied ");
    let mut gone = pairing(&waiting);
    gone.after(1_100);
    gone.sees(hub("connected", &[]));
    cut(&gone, "… timed out");
    let mut paired = pairing(&waiting);
    paired.after(600);
    paired.press("a");
    paired.done(Done::Answered { request: "prq_1".into(), approve: true, result: Ok(()) });
    cut(&paired, "… paired");
}

#[test]
fn two_names_alike_at_their_start_are_told_apart() {
    let mut hub = hub("connected", &[]);
    hub.devices[0].name = "Sam's MacBook Pro".into();
    hub.devices[1].name = "Sam's MacBook Air".into();
    let app = app(Asked::Home, Ok(hub));
    app.says("\n      Sam's M…ook Pro ");
    app.says("\n      Sam's M…ook Air ");
}

#[test]
fn someone_elses_link_has_no_keys_and_a_refusal_keeps_them() {
    let mut app = pairing(&[request("prq_1", "enr_3", "Pad", 100_000)]);
    app.after(600);
    app.says("Only Alex can approve");
    app.press("\nad");
    assert!(app.asked().is_empty());

    let mut app = pairing(&[request("prq_1", "enr_1", "iPhone", 100_000)]);
    app.after(600);
    app.press("a");
    app.asked();
    app.done(Done::Answered { request: "prq_1".into(), approve: true, result: Err("Its pairing link was revoked".into()) });
    app.says("   !  Not approved\n      Its pairing link was revoked");
    app.press("d");
    assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: false }]);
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
    app.says("› r  New link");
    assert!(app.asked().is_empty() && app.unused_link().is_none());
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
    app.says("Sent to your terminal's");
    app.says("c    Copy link");
    app.after(2_000);
    assert!(!app.text(80, 24).contains("Sent to"));
    app.press("c");
    app.done(Done::Copied(Copied::Here));
    app.says("c    Copied");
}

#[test]
fn this_machine_has_no_code_and_says_how_to_come_in() {
    let mut app = app(Asked::Home, Ok(hub("off", &[])));
    app.go_pair(Some(Way::Local), true);
    app.made(Ok(Link { enrollment: "enr_1".into(), url: "http://127.0.0.1:7420/#k=hpk_3f9a1c7be2d4085f61aa&t=pd_4f9c1e7ab25d8036f1c47e92ab0d5836ce71".into(), via: Way::Local, expires_at: WALL + 1 }));
    let text = app.text(80, 24);
    assert!(!text.contains('▄'), "{text}");
    app.says("      From another computer, run this there first\n      ssh -N -L 7420:127.0.0.1:7420 sam@203.0.113.10\n");
    // With no other way on, `pill pair` asks how first.
    let app = {
        let mut app = self::app(Asked::Pair, Ok(hub("off", &[])));
        app.asked();
        app
    };
    assert!(matches!(app.screen, Screen::Connection(_)));
}

#[test]
fn home_shows_each_action_with_its_value() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    app.shows(
        "
   ▀  pill.dev        atlas                                             v1.0.3

 › p  Pair a device
   c  Connection      pill.link · Connected
   m  Mode            Hub + Node
   s  Service         Running · 12 days
   j  Join a hub


      Devices         3                               Paired
      iPhone          iOS 26 · Safari                 Just now
      MacBook Pro     macOS 26 · Chrome               2 min ago
      Pixel 9         Android 16 · Chrome             3 days ago


      Machines        2
      atlas           Linux · This machine            Online
      studio          macOS 26                        Online

      Enter Open   ↑↓ Move   q Quit
",
    );
    // A device waiting goes above and leaves the selection where it was.
    app.press("↓");
    app.sees(hub("connected", &[request("prq_1", "enr_1", "iPhone", 161_000)]));
    let text = app.text(80, 24);
    assert!(
        text.contains(
            "
      iPhone wants to sign in as Sam
      iOS 26 · Safari                                 Expires in 2:41
   a  Approve
   d  Deny

   p  Pair a device
 › c  Connection      pill.link · Connected
"
        ),
        "{text}"
    );
    assert!(text.contains("studio          macOS 26"), "both lists still fit:\n{text}");
    app.after(600);
    app.press("a");
    assert_eq!(app.asked(), [Job::Answer { request: "prq_1".into(), approve: true }]);
    // Enter stays the selected row's.
    app.press("\n");
    assert!(matches!(app.screen, Screen::Connection(_)));
}

#[test]
fn a_device_the_hub_has_not_seen_since_says_when_it_was_let_in() {
    let app = app(Asked::Home, Ok(hub("connected", &[])));
    for said in ["Devices         3                               Paired\n", "Safari                 Just now\n", "Chrome               2 min ago\n", "Chrome             3 days ago\n"] {
        app.says(said);
    }
}

#[test]
fn long_lists_keep_what_fits_and_say_how_many_more() {
    let mut many = hub("connected", &[]);
    many.devices = (0..30).map(|n| crate::hub::Device { name: format!("Device {n}"), about: "x".into(), paired_at: Some(WALL) }).collect();
    let app = app(Asked::Home, Ok(many));
    let text = app.text(80, 24);
    assert!(text.contains("Devices         30") && text.contains(" more\n") && text.contains("studio"), "{text}");
    assert!(text.ends_with("      Enter Open   ↑↓ Move   q Quit"), "{text}");
}

#[test]
fn a_stopped_hub_and_a_machine_that_is_only_a_node() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    app.watched.hub = down();
    app.after(1);
    app.shows(
        "
   ▀  pill.dev        atlas                                             v1.0.3

   !  The hub isn't running

 › s  Start
   l  Log
   m  Mode            Hub + Node

      Enter Open   ↑↓ Move   q Quit
",
    );
    app.press("s");
    assert_eq!(app.asked(), [Job::Act(What::Hub, Act::Start)]);

    app.watched = Watched { hub: down(), hub_service: Service::default(), node_service: written(&[("PILL_HUB", "ws://atlas.tail1a2b3.ts.net:7421")]), node_connected: true };
    app.host.name = "studio".into();
    app.go_home();
    app.says(" › s  Service         Running · 12 days\n   j  Join another hub\n   h  Set up a hub\n\n\n      Hub             atlas                           Connected");
}

#[test]
fn switching_to_hub_only_says_what_stops() {
    let mut app = app(Asked::Home, Ok(hub("connected", &[])));
    app.press("m");
    assert_eq!(app.asked(), [Job::Agents]);
    app.done(Done::Agents(Some(2)));
    app.says("   1  Hub + Node      The node runs agents on this machine.\n › 2  Hub only        Agents run on other machines or in cloud sandboxes.\n\n      2 agents running here will stop.");
    app.says("      Enter Switch to Hub only   ↑↓ Move   Esc Back");
    // Not to be told is not none.
    app.done(Done::Agents(None));
    app.says("      Any agents running here will stop.");
    app.press("\n\n");
    assert_eq!(app.asked(), [Job::Mode { only: true }], "once");
}

#[test]
fn stopping_and_removing_the_service_are_asked() {
    let mut app = app(Asked::Service, Ok(hub("connected", &[])));
    app.says("      Hub             Running · 12 days               systemd\n      Node            Running · 12 days               With the hub\n      Starts          With the machine\n      After logout    Keeps running\n\n › r  Restart\n   x  Stop\n   l  Log\n   u  Remove service");
    app.press("x");
    app.says("      Your devices lose access until it starts again.\n\n ›    Cancel\n   y  Stop");
    app.done(Done::Agents(Some(2)));
    app.says("      Your devices lose access until it starts again.\n      2 agents running here will stop.\n\n ›    Cancel\n   y  Stop");
    app.press("\n");
    assert_eq!(app.asked(), [Job::Agents]);
    app.press("u");
    app.done(Done::Agents(Some(1)));
    app.says("      Pill stops on atlas. Your data stays in ~/.local/share/pill-hub.\n      1 agent running here will stop.\n");
    app.press("y");
    assert_eq!(app.asked(), [Job::Agents, Job::Act(What::Hub, Act::Remove)]);
}

#[test]
fn restarting_the_service_stops_no_agent_unasked() {
    let mut app = app(Asked::Service, Ok(hub("connected", &[])));
    // Pressed again and again, it is one question.
    app.press("\n\n\n");
    assert_eq!(app.asked(), [Job::Agents]);
    app.says("Hub             Checking");
    app.done(Done::Agents(Some(2)));
    app.shows(
        "
   ▀  pill.dev        Service

      2 agents running here will stop.

 ›    Cancel
   y  Restart

      Enter Cancel   ↑↓ Move   Esc Back
",
    );
    app.press("\n");
    assert!(app.asked().is_empty());
    app.says("Running · 12 days");
    // Not to be told is not none.
    app.press("r");
    app.done(Done::Agents(None));
    app.says("Any agents running here will stop.");
    assert_eq!(app.asked(), [Job::Agents]);
    app.press("↓\n");
    assert_eq!(app.asked(), [Job::Act(What::Hub, Act::Restart)]);
    app.done(Done::Acted(What::Hub, Act::Restart, Ok(())));
    // With none running there is nothing to ask.
    app.press("\n");
    app.done(Done::Agents(Some(0)));
    assert_eq!(app.asked(), [Job::Agents, Job::Act(What::Hub, Act::Restart)]);
    app.says("Restarting");
}

const JOIN: &str = "printf '%s' 'pj_4f9c1e7ab25d8036f1c47e92ab0d5836ce71' | pill-node join --join-stdin --hub ws://atlas.tail1a2b3.ts.net:7421";

#[test]
fn one_paste_fills_the_join_and_the_token_is_never_shown() {
    let mut app = app(Asked::Join, down());
    app.host.name = "studio".into();
    app.on(Event::Key(Key::Paste("https://pill.link/pair/x#k=y&t=pd_4f9c1e7ab25d8036f1c47e92".into())));
    app.says("That link signs in a device. Copy the join command from Add machine.");
    app.on(Event::Key(Key::Paste(JOIN.replace("atlas.tail1a2b3.ts.net", "127.0.0.1"))));
    app.says("That address only works on the hub's own machine.");
    app.on(Event::Key(Key::Paste(JOIN.into())));
    app.shows(
        "
   ▀  pill.dev        Join a hub

      Hub             ws://atlas.tail1a2b3.ts.net:7421
      Token           pj_••••••••••••
      Name            studio
      Background      On
                      Starts with the machine. Stays on after you log out.

 ›    Join
   a  Advanced

      Enter Join   ↑↓ Move   a Advanced   Esc Back
",
    );
    app.press("\n");
    let [Job::Join(join)] = &app.asked()[..] else { panic!("nothing was joined") };
    assert_eq!((join.hub.as_str(), join.token.as_str(), join.background), ("ws://atlas.tail1a2b3.ts.net:7421", "pj_4f9c1e7ab25d8036f1c47e92ab0d5836ce71", true));
    app.done(Done::Joined(Err((crate::join::Step::Hub, crate::join::Failed::Token))));
    app.says("   !  Hub             This command was used or has expired");
    app.says(" ›    Paste a new one");
}

#[test]
fn a_joined_node_that_would_stop_with_a_logout_says_who_can_keep_it() {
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
    app.says("   ✓  After logout    Keeps running\n\n ›    Done\n\n");
    app.says("      Enter Done   q Quit");

    let mut app = joining();
    app.done(Done::Joined(Ok(false)));
    app.shows(
        "
   ▀  pill.dev        Join a hub

   ✓  Hub             atlas
   ✓  Service         systemd
   ✓  Node            studio                          Connected
   !  After logout    Needs an administrator
                      sudo loginctl enable-linger sam

 ›    Done
   c  Copy command

      Enter Done   ↑↓ Move   q Quit
",
    );
    app.press("↓\n");
    assert_eq!(app.asked(), [Job::Copy("sudo loginctl enable-linger sam".into())]);
    // Looked at until it is so.
    app.after(2000);
    assert_eq!(app.asked(), [Job::Linger]);
    app.done(Done::Lingers(false));
    app.says("Needs an administrator");
    app.done(Done::Lingers(true));
    app.says("   ✓  After logout    Keeps running\n\n ›    Done\n\n");
    app.says("      Enter Done   q Quit");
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
    app.says("Hub             ws://atlas.lan:7421");
    app.says(" ›    Join");
}

#[test]
fn a_locale_with_no_utf8_is_given_none() {
    let app = pairing(&[]);
    let mut theme = theme(Depth::Sixteen, (0, 0, 0), (255, 255, 255));
    theme.utf8 = false;
    let mut home = self::app(Asked::Home, Ok(hub("connected", &[])));
    home.press("");
    let mut buf = Buffer::empty(Rect::new(0, 0, 80, 24));
    home.draw(&mut buf, &theme);
    assert!(buf.content.iter().all(|cell| cell.symbol().is_ascii()));
    let mut buf = Buffer::empty(Rect::new(0, 0, 80, 24));
    app.draw(&mut buf, &theme);
    assert!(buf.content.iter().all(|cell| cell.symbol().is_ascii()), "and no code");
}
