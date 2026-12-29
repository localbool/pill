//! The screens as pictures, for the design's polish round and the owner's
//! sign-off: the real program in a pseudo-terminal on a real hub, its cells
//! drawn as a terminal draws them. `scripts/tui-screenshots.sh` runs this.
//!
//! - `PILL_SCREENSHOTS`: the folder they go in.
//! - `PILL_SCREENSHOT_FONT`, `_BOLD` and `_FALLBACK`: JetBrains Mono, its
//!   bold, and a font for the signs it lacks (TrueType).
//! - `PILL_SCREENSHOT_INSTALLER`: an `install.sh` that has the chooser, when
//!   this tree's own does not.
//!
//! What is pictured is what a person comes to: Starting, its two ways to go
//! wrong and Paired are the first run itself, by the hub it sets up, so
//! `pill-hub` and `pill-watchdog` are to be built beside `pill`. The pairing
//! screens show a real pill.link link, so those hubs, gone after, connect to
//! pill.link. Their links are ended as each screen is left.

use std::path::{Path, PathBuf};
use std::time::Duration;

use ab_glyph::{Font, FontVec, PxScale, ScaleFont};
use serde_json::json;

use super::rig::{on_hub_stacks, own_node, Device, Machines, Rig, Scratch};
use super::setup::{free_port, install, Services};
use super::terminal::{rgb, Look, Rgb, Terminal, DARK, LIGHT};

/// A cell is 10 by 20, drawn at twice that.
const CELL: (usize, usize) = (20, 40);
const SMALL: (u16, u16) = (80, 24);
const MIDDLE: (u16, u16) = (100, 32);
const LARGE: (u16, u16) = (120, 36);
/// As the design's own frames have it.
const PHONE: &str = "Samantha's iPhone 17 Pro";
/// As long as a name is shown.
const LONG_NAME: &str = "Samantha's second-hand iPhone 17 Pro Max";

/// Terminals for the polish round alone.
const EXTRAS: [Look; 5] = [
    Look { name: "dark-256", env: &[("TERM", "xterm-256color")], ..DARK },
    Look { name: "light-256", env: &[("TERM", "xterm-256color")], ..LIGHT },
    Look { name: "16-colours", env: &[("TERM", "xterm")], ..DARK },
    Look { name: "no-color", env: &[("TERM", "xterm-256color"), ("NO_COLOR", "1")], ..DARK },
    Look { name: "unknown", back: (255, 255, 255), text: (0, 0, 0), answers: None, ..DARK },
];

/// The two of them with 16 colours.
const SIXTEEN: [Look; 2] = [Look { name: "16-colours", env: &[("TERM", "xterm")], ..DARK }, Look { name: "light-16-colours", env: &[("TERM", "xterm")], ..LIGHT }];

/// The eyes of the capsule, open: it blinks, and is not to be caught at it.
const EYES: vt100::Color = vt100::Color::Rgb(0x1a, 0x16, 0x13);

struct Camera {
    out: PathBuf,
    fonts: [FontVec; 3],
}

impl Camera {
    fn from_env() -> Camera {
        let var = |name: &str| PathBuf::from(std::env::var_os(name).unwrap_or_else(|| panic!("{name} is not set: run scripts/tui-screenshots.sh")));
        let font = |name: &str| FontVec::try_from_vec(std::fs::read(var(name)).unwrap_or_else(|err| panic!("{name}: {err}"))).expect("a TrueType font");
        let out = var("PILL_SCREENSHOTS");
        std::fs::create_dir_all(out.join("polish")).expect("the folder for them");
        Camera { out, fonts: [font("PILL_SCREENSHOT_FONT"), font("PILL_SCREENSHOT_BOLD"), font("PILL_SCREENSHOT_FALLBACK")] }
    }

    /// Takes the picture, and gives where it is.
    fn take(&self, terminal: &Terminal, name: &str) -> PathBuf {
        // All of it there: it has come out of the ground (180 ms), and
        // nothing is still being drawn.
        std::thread::sleep(Duration::from_millis(450));
        self.print(terminal, &terminal.screen(vt100::Screen::clone), name)
    }

    /// As [`Camera::take`], of a screen with the capsule on it.
    fn take_awake(&self, terminal: &Terminal, name: &str) -> PathBuf {
        std::thread::sleep(Duration::from_millis(450));
        let (columns, rows) = terminal.size;
        // Two eyes, each the lower half of one cell and the upper of the next.
        let eye = |cell: &vt100::Cell| cell.contents() == "▀" && (cell.bgcolor() == EYES || cell.fgcolor() == EYES);
        let open = |screen: &vt100::Screen| (0..rows).flat_map(|y| (0..columns).map(move |x| (y, x))).filter(|(y, x)| screen.cell(*y, *x).is_some_and(eye)).count() == 4;
        self.print(terminal, &terminal.once("with its eyes open", open), name)
    }

    fn print(&self, terminal: &Terminal, screen: &vt100::Screen, name: &str) -> PathBuf {
        let (columns, rows) = (usize::from(terminal.size.0), usize::from(terminal.size.1));
        let (w, h) = (columns * CELL.0, rows * CELL.1);
        let mut picture = vec![0u8; w * h * 3];
        let look = &terminal.look;
        for row in 0..rows {
            for column in 0..columns {
                let Some(cell) = screen.cell(row as u16, column as u16) else { continue };
                let (mut ink, mut paper) = (rgb(cell.fgcolor(), look.text), rgb(cell.bgcolor(), look.back));
                if cell.inverse() {
                    std::mem::swap(&mut ink, &mut paper);
                }
                if cell.dim() {
                    ink = mix(paper, ink, 0.6);
                }
                self.cell(&mut picture, w, (column * CELL.0, row * CELL.1), cell.contents(), cell.bold(), ink, paper);
            }
        }
        let path = self.out.join(format!("{name}.png"));
        let mut encoder = png::Encoder::new(std::io::BufWriter::new(std::fs::File::create(&path).unwrap()), w as u32, h as u32);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_pixel_dims(Some(png::PixelDimensions { xppu: 5669, yppu: 5669, unit: png::Unit::Meter }));
        encoder.write_header().unwrap().write_image_data(&picture).unwrap();
        path
    }

    #[allow(clippy::too_many_arguments)]
    fn cell(&self, picture: &mut [u8], w: usize, (left, top): (usize, usize), text: &str, bold: bool, ink: Rgb, paper: Rgb) {
        // Blocks are drawn to the cell's edges, as terminals draw them.
        let block = |x: usize, y: usize| match text {
            "▀" => y < CELL.1 / 2,
            "▄" => y >= CELL.1 / 2,
            "▌" => x < CELL.0 / 2,
            "▐" => x >= CELL.0 / 2,
            "▏" => x < 3,
            _ => false,
        };
        for y in 0..CELL.1 {
            for x in 0..CELL.0 {
                let at = ((top + y) * w + left + x) * 3;
                let (r, g, b) = if block(x, y) { ink } else { paper };
                picture[at..at + 3].copy_from_slice(&[r, g, b]);
            }
        }
        let Some(letter) = text.chars().next().filter(|c| !matches!(c, ' ' | '▀' | '▄' | '▌' | '▐' | '▏')) else { return };
        let own = &self.fonts[usize::from(bold)];
        let font = if own.glyph_id(letter).0 == 0 { &self.fonts[2] } else { own };
        assert_ne!(font.glyph_id(letter).0, 0, "no font here has {letter:?}: PILL_SCREENSHOT_FALLBACK names another");
        // As wide as a cell, whichever font it is.
        let advance = |font: &FontVec, letter: char| font.as_scaled(PxScale::from(100.0)).h_advance(font.glyph_id(letter));
        let line = own.as_scaled(PxScale::from(100.0 * CELL.0 as f32 / advance(own, 'M')));
        let baseline = (CELL.1 as f32 - line.height()) / 2.0 + line.ascent();
        let scale = PxScale::from(100.0 * CELL.0 as f32 / advance(font, letter));
        let glyph = font.glyph_id(letter).with_scale_and_position(scale, ab_glyph::point(0.0, baseline.round()));
        if let Some(outline) = font.outline_glyph(glyph) {
            let bounds = outline.px_bounds();
            let mut dots = Vec::new();
            outline.draw(|x, y, how| dots.push((bounds.min.x + x as f32, bounds.min.y + y as f32, how)));
            for (x, y, how) in dots {
                if x >= 0.0 && y >= 0.0 && (x as usize) < CELL.0 && (y as usize) < CELL.1 {
                    let at = ((top + y as usize) * w + left + x as usize) * 3;
                    let (r, g, b) = mix((picture[at], picture[at + 1], picture[at + 2]), ink, how);
                    picture[at..at + 3].copy_from_slice(&[r, g, b]);
                }
            }
        }
    }
}

fn mix(from: Rgb, to: Rgb, how: f32) -> Rgb {
    let part = |a: u8, b: u8| (f32::from(a) + (f32::from(b) - f32::from(a)) * how.clamp(0.0, 1.0)).round() as u8;
    (part(from.0, to.0), part(from.1, to.1), part(from.2, to.2))
}

/// The code read back off the picture itself, at `1 / shrink` its size.
fn read_code(path: &Path, shrink: usize) -> Option<String> {
    let mut reader = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(path).unwrap())).read_info().unwrap();
    let mut picture = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut picture).unwrap();
    let (w, h) = (info.width as usize, info.height as usize);
    let mut image = rqrr::PreparedImage::prepare_from_greyscale(w / shrink, h / shrink, |x, y| {
        let mut sum = 0;
        for (dx, dy) in (0..shrink).flat_map(|dx| (0..shrink).map(move |dy| (dx, dy))) {
            let at = ((y * shrink + dy) * w + x * shrink + dx) * 3;
            sum += picture[at..at + 3].iter().map(|c| usize::from(*c)).sum::<usize>();
        }
        (sum / (3 * shrink * shrink)) as u8
    });
    let grids = image.detect_grids();
    grids.first()?.decode().ok().map(|(_, text)| text)
}

fn name(number: u8, screen: &str, look: &Look, size: (u16, u16)) -> String {
    format!("{number:02}-{screen}-{}-{}x{}", look.name, size.0, size.1)
}

/// The two looks the owner is shown, at `sizes`.
fn matrix(sizes: &'static [(u16, u16)]) -> impl Iterator<Item = (Look, (u16, u16))> {
    [DARK, LIGHT].into_iter().flat_map(|look| sizes.iter().map(move |size| (look.clone(), *size)))
}

/// One picture for the polish round.
fn extra(screen: &str, look: &Look, size: (u16, u16)) -> String {
    format!("polish/{screen}-{}-{}x{}", look.name, size.0, size.1)
}

const TWO: &[(u16, u16)] = &[MIDDLE, SMALL];
const THREE: &[(u16, u16)] = &[LARGE, MIDDLE, SMALL];

#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_installer() {
    let camera = Camera::from_env();
    let script = std::env::var_os("PILL_SCREENSHOT_INSTALLER").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../scripts/install.sh")), PathBuf::from);
    let text = std::fs::read_to_string(&script).unwrap();
    // Its own functions, run as it runs them once the signature is checked;
    // what looks at the machine says there is nothing yet.
    let function = |name: &str| {
        let start = text.find(&format!("\n{name}() {{")).unwrap_or_else(|| panic!("{} has no {name}(): set PILL_SCREENSHOT_INSTALLER to one with the chooser", script.display()));
        let line = text[start + 1..].lines().next().unwrap();
        if line.ends_with('}') { line.to_owned() } else { text[start + 1..start + text[start..].find("\n}\n").unwrap() + 2].to_owned() }
    };
    let scratch = Scratch::new("sh-installer");
    let chooser = scratch.0.join("chooser.sh");
    let functions = ["tty_looks", "choice", "choose"].map(function).join("\n");
    std::fs::write(&chooser, format!("set -euo pipefail\nwaited() {{ :; }}\ndesktop_pick() {{ return 1; }}\nnode_where() {{ :; }}\nversion={version} os=linux install_dir=/nowhere hub_unit=/nowhere/u node_unit=/nowhere/n mode=\n{functions}\ntty_looks\nchoose\n", version = env!("CARGO_PKG_VERSION"))).unwrap();
    let open = |look: &Look, size| {
        let mut command = scratch.command("bash", &[chooser.to_str().unwrap()]);
        command.env("SSH_CONNECTION", "198.51.100.7 50000 203.0.113.10 22");
        let terminal = Terminal::open(command, look, size);
        terminal.shows("Press Enter for Server, or type 1 or 3:");
        terminal
    };
    // On a person's own background, which it leaves as it is.
    for (look, size) in matrix(TWO) {
        camera.take(&open(&look, size), &name(1, "installer", &look, size));
    }
    for look in &EXTRAS[2..4] {
        camera.take(&open(look, SMALL), &extra("installer", look, SMALL));
    }
}

#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_welcome_and_advanced() {
    let camera = Camera::from_env();
    let scratch = Scratch::new("sh-setup");
    let extras = EXTRAS.map(|look| (look, SMALL)).into_iter().chain([(DARK, (80, 23)), (DARK, (70, 20)), (LIGHT, (70, 20))]);
    for ((look, size), more) in matrix(THREE).map(|one| (one, false)).chain(extras.map(|one| (one, true))) {
        let called = |number, screen| if more { extra(screen, &look, size) } else { name(number, screen, &look, size) };
        let mut terminal = Terminal::open(scratch.pill(&[]), &look, size);
        terminal.shows("Start Pill  Enter");
        if look.env.iter().any(|(_, value)| *value == "truecolor") && size.1 > 22 {
            camera.take_awake(&terminal, &called(2, "welcome"));
        } else {
            camera.take(&terminal, &called(2, "welcome"));
        }
        terminal.types("a");
        terminal.shows("Advanced settings");
        terminal.shows("The node runs agents on this machine.");
        camera.take(&terminal, &called(8, "advanced"));
        if !more && size == SMALL {
            terminal.types("\x1b[C");
            terminal.shows("You can add the node later.");
            camera.take(&terminal, &extra("advanced-hub-only", &look, size));
        }
        terminal.types("q");
        terminal.ends();
    }
}

/// A machine a hub was never on, and what the first run makes of it, under
/// the stand-in for systemd.
struct Fresh {
    scratch: Scratch,
    bin: PathBuf,
}

impl Drop for Fresh {
    fn drop(&mut self) {
        drop(Services(&self.scratch));
    }
}

/// Presses `Start Pill`, once Enter counts.
fn starts(terminal: &mut Terminal) {
    terminal.shows("Start Pill  Enter");
    std::thread::sleep(Duration::from_millis(700));
    terminal.types("\r");
}

/// The hub's usual port, which the pictures show: one test at a time has it.
const PORT: u16 = 7420;

const NODE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/tui/bin/pill-node");

impl Fresh {
    fn new(name: &str, node: bool) -> Fresh {
        let scratch = Scratch::new(name);
        let bin = install(&scratch, node.then_some(Path::new(NODE)));
        Fresh { scratch, bin }
    }

    /// One that has a hub, whose owner is `Sam` as in the design; its node's
    /// part is taken by the test.
    async fn with_a_hub(name: &str, node: bool) -> (Fresh, Option<Machines>) {
        let fresh = Fresh::new(name, node);
        let made = fresh.hub(&["init", "--workspace=My hive", "--owner=Sam"]).output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        let data = fresh.data();
        let machine = node.then(|| tokio::spawn(async move { Machines(vec![own_node(&data).await]) }));
        tokio::task::block_in_place(|| {
            let mut terminal = Terminal::open(fresh.pill(if node { &["setup"] } else { &["setup", "--hub-only"] }), &DARK, SMALL);
            terminal.shows(&format!("Listen address  127.0.0.1:{PORT}"));
            terminal.types("s");
            terminal.until("Home", |text| text.contains("Pair a device  p") || text.contains(" !  "));
            terminal.shows("Pair a device  p");
            terminal.types("q");
            terminal.ends();
        });
        let machine = match machine {
            Some(machine) => Some(machine.await.expect("its node")),
            None => None,
        };
        (fresh, machine)
    }

    fn data(&self) -> PathBuf {
        self.scratch.home().join(".local/share/pill-hub")
    }

    fn rows(&self, kind: &str) -> Vec<serde_json::Value> {
        let out = self.hub(&["get", "rows", &json!({ "kind": kind }).to_string()]).output().unwrap();
        let answer: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap_or_else(|_| panic!("{kind}: {}", String::from_utf8_lossy(&out.stderr)));
        answer["result"].as_array().unwrap_or_else(|| panic!("{kind}: {answer}")).clone()
    }

    fn hub(&self, args: &[&str]) -> std::process::Command {
        let data = self.data();
        std::fs::create_dir_all(&data).unwrap();
        let mut command = self.scratch.command(self.bin.join("pill-hub"), args);
        command.env("PILL_HUB_DATA", data);
        command
    }

    fn command(&self, name: &str, args: serde_json::Value) -> serde_json::Value {
        let out = self.hub(&["cmd", name, &args.to_string()]).output().unwrap();
        let answer: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap_or_else(|_| panic!("{name}: {}", String::from_utf8_lossy(&out.stderr)));
        assert_ne!(answer["result"]["output"], json!(null), "{name}: {answer}");
        answer["result"]["output"].clone()
    }

    /// Where it takes screens.
    fn feed(&self) -> String {
        let unit = std::fs::read_to_string(self.scratch.home().join(".config/systemd/user/pill-hub.service")).unwrap();
        unit.split("PILL_HUB_CLIENTS=").nth(1).unwrap().split('"').next().unwrap().to_owned()
    }

    fn pill(&self, args: &[&str]) -> std::process::Command {
        self.scratch.command(self.bin.join("pill"), args)
    }

    /// `pill pair`, once its hub is on pill.link: with a real link's code.
    fn pair(&self, look: &Look, size: (u16, u16)) -> Terminal {
        let terminal = Terminal::open(self.pill(&["pair"]), look, size);
        terminal.until("the pairing screen", |text| text.contains("Waiting for your device") || text.contains("An https address you run"));
        terminal.shows("Waiting for your device");
        terminal
    }

    fn turn_relay_on(&self) {
        self.command("workspace.set_connection", json!({ "relay": true }));
        let mut terminal = Terminal::open(self.pill(&[]), &DARK, SMALL);
        terminal.shows("pill.link · Connected");
        terminal.types("q");
        terminal.ends();
    }
}

/// What was waited for is what the picture just taken is of.
#[track_caller]
fn still(terminal: &Terminal, words: &str) {
    let text = terminal.text();
    assert!(text.contains(words), "{words:?} had gone by when the picture was taken:\n{text}");
}

/// The first run on its way, and pill.link out of reach: a relay that never
/// answers, and a port with none.
#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_starting_and_offline() {
    let camera = Camera::from_env();
    // Held to the end: let go of, it would be one with nothing there too.
    let listens = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let (silent, none) = (listens.local_addr().unwrap().port(), free_port());
    let first_run = |look: &Look, size, relay: u16, refused: bool| {
        let fresh = Fresh::new("sh-first", false);
        if refused {
            std::fs::create_dir_all(fresh.scratch.home().join(".systemd")).unwrap();
            std::fs::write(fresh.scratch.home().join(".systemd/linger-refused"), "").unwrap();
        }
        let mut terminal = Terminal::open(fresh.pill(&["setup", "--hub-only"]), look, size);
        terminal.shows("Advanced settings");
        terminal.sets("Listen address", &format!("127.0.0.1:{}", free_port()));
        terminal.sets("Relay", &format!("https://127.0.0.1:{relay}"));
        terminal.types("s");
        (fresh, terminal)
    };
    for (look, size) in matrix(TWO) {
        let (_fresh, terminal) = first_run(&look, size, silent, false);
        terminal.shows("Connecting to pill.link");
        terminal.shows("✓  Always on        Running");
        camera.take_awake(&terminal, &name(3, "starting", &look, size));
        still(&terminal, "Connecting to pill.link");
    }
    for look in [DARK, LIGHT] {
        let (_fresh, terminal) = first_run(&look, SMALL, none, false);
        terminal.shows("Can't reach pill.link. Trying again");
        camera.take_awake(&terminal, &name(9, "offline", &look, SMALL));
        still(&terminal, "Can't reach pill.link");
        let (_fresh, terminal) = first_run(&look, SMALL, silent, true);
        terminal.shows("Stops when you log out. To keep it running:");
        terminal.shows("Continue  Enter");
        camera.take_awake(&terminal, &extra("after-logout", &look, SMALL));
        still(&terminal, "Continue  Enter");
    }
}

/// Setting up where another program has the hub's port, and with none in the
/// way: Welcome, one Enter, and the next thing is the code. Its phone is let
/// in, so this is the whole first run, by pill.link itself. The last of it
/// with 16 colours too, for the polish round.
#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_first_run_failed_and_paired() {
    on_hub_stacks(|| async {
        let camera = Camera::from_env();
        for (look, more) in [DARK, LIGHT].map(|look| (look, false)).into_iter().chain(SIXTEEN.map(|look| (look, true))) {
            if !more {
                let held = std::net::TcpListener::bind(("127.0.0.1", PORT)).expect("the hub's usual port is free here");
                let fresh = Fresh::new("sh-paired", true);
                let mut terminal = Terminal::open(fresh.pill(&[]), &look, SMALL);
                starts(&mut terminal);
                let text = terminal.shows("Port 7420 is already in use");
                assert!(text.contains("Try again  Enter") && text.contains("under Listen address.") && !text.contains("Full log"), "{text}");
                camera.take(&terminal, &name(10, "failed", &look, SMALL));
                terminal.types("q");
                terminal.ends();
                drop((held, fresh));
            }

            let fresh = Fresh::new("sh-paired", true);
            let data = fresh.data();
            let node = tokio::spawn(async move { Machines(vec![own_node(&data).await]) });
            let mut terminal = Terminal::open(fresh.pill(&[]), &look, SMALL);
            starts(&mut terminal);
            let text = tokio::task::block_in_place(|| terminal.until("the code", |text| text.contains("Waiting for your device") || text.contains(" !  ")));
            assert!(text.contains("Connection  pill.link"), "one key, and nothing else asked:\n{text}");
            let _node = node.await.expect("its node");
            terminal.until("the link's code", |_| terminal.code().is_some());
            let link = terminal.code().unwrap();
            assert!(link.starts_with("https://pill.link/pair/"), "{link}");
            let mut phone = Device::opens("127.0.0.1:7420", &link, "iPhone", "iOS 26", "Safari").await.unwrap();
            terminal.shows("wants to sign in as");
            tokio::time::sleep(Duration::from_millis(700)).await;
            terminal.types("a");
            phone.let_in().await.expect("it is let in");
            terminal.shows("iPhone is paired");
            terminal.shows("Type pill on this machine to come back here");
            if more {
                camera.take(&terminal, &extra("paired", &look, SMALL));
            } else {
                camera.take_awake(&terminal, &name(11, "paired", &look, SMALL));
            }
            terminal.types("q");
            terminal.ends();
        }
    });
}

/// The hub itself finds its port taken, and says so in its log: it is to
/// answer on every address of this machine, and another program has the port
/// on one that is not asked before it starts. Each try adds a line to it.
#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_failed_with_its_log() {
    let camera = Camera::from_env();
    let _held = std::net::TcpListener::bind(("127.0.0.2", PORT)).expect("the hub's usual port is free here");
    for look in [DARK, LIGHT] {
        let fresh = Fresh::new("sh-log", false);
        let mut pill = fresh.pill(&["setup", "--hub-only"]);
        pill.env("PILL_HUB_HEALTH_TIMEOUT", "2");
        let mut terminal = Terminal::open(pill, &look, SMALL);
        terminal.shows("Advanced settings");
        terminal.sets("Listen address", &format!("0.0.0.0:{PORT}"));
        terminal.types("s");
        terminal.shows("Port 7420 is already in use");
        for _ in 0..3 {
            terminal.types("\r");
            terminal.shows("Always on        Starting");
            terminal.shows("Port 7420 is already in use");
        }
        let text = terminal.shows("l  Full log");
        let under = text.lines().skip_while(|row| !row.contains("under Listen address.")).skip(2).take_while(|row| !row.trim().is_empty()).count();
        assert_eq!(under, 4, "four lines of its log:\n{text}");
        camera.take(&terminal, &extra("failed-with-log", &look, SMALL));
        terminal.types("q");
        terminal.ends();
    }
}

#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_pair_and_approve() {
    on_hub_stacks(|| async {
        let camera = Camera::from_env();
        let (fresh, _) = Fresh::with_a_hub("sh-pair", false).await;
        fresh.turn_relay_on();
        let feed = fresh.feed();
        let button = |screen: &vt100::Screen, look: &Look| {
            let lit = if look.name == "light" { vt100::Color::Rgb(0x12, 0x13, 0x11) } else { vt100::Color::Rgb(0xf4, 0xf4, 0xf1) };
            (0..80).filter(|x| screen.cell(13, *x).is_some_and(|cell| cell.bgcolor() == lit)).count()
        };
        for ((look, size), more) in matrix(THREE).map(|one| (one, false)).chain(EXTRAS.map(|look| ((look, SMALL), true))) {
            let mut terminal = fresh.pair(&look, size);
            terminal.until("the link's code", |_| terminal.code().is_some());
            let link = terminal.code().unwrap();
            assert!(link.starts_with("https://pill.link/pair/") && link.len() == 143, "{link}");
            let picture = camera.take(&terminal, &if more { extra("pair", &look, size) } else { name(4, "pair", &look, size) });
            for shrink in [1, 2] {
                assert_eq!(read_code(&picture, shrink).as_deref(), Some(link.as_str()), "{} at 1/{shrink}", picture.display());
            }
            // Beside the picture, what its code has to say, for other readers.
            std::fs::write(picture.with_extension("txt"), &link).unwrap();
            if size != LARGE {
                let _first = Device::opens(&feed, &link, PHONE, "iOS 26", "Safari").await.unwrap();
                if !more && size == SMALL {
                    // Part of the way through the half second no key counts in.
                    let screen = terminal.once("half filled", |screen| (6..=18).contains(&button(screen, &look)));
                    camera.print(&terminal, &screen, &extra("approve-half-filled", &look, size));
                }
                terminal.shows(&format!("{PHONE} wants to sign in as Sam"));
                let other = fresh.command("device.pair_link", json!({ "via": "local" }))["url"].as_str().unwrap().to_owned();
                let _second = Device::opens(&feed, &other, LONG_NAME, "iPadOS 26", "Safari").await.unwrap();
                terminal.shows("1 more waiting");
                tokio::time::sleep(Duration::from_millis(500)).await;
                camera.take(&terminal, &if more { extra("approve", &look, size) } else { name(5, "approve", &look, size) });
                // The next begins with no one waiting.
                terminal.types("d");
                terminal.shows(LONG_NAME);
                if !more && size == SMALL {
                    tokio::time::sleep(Duration::from_millis(600)).await;
                    camera.take(&terminal, &extra("approve-long-name", &look, size));
                }
                tokio::time::sleep(Duration::from_millis(700)).await;
                terminal.types("d");
                terminal.shows("was denied");
            }
            terminal.types("q");
            terminal.ends();
        }
        // One row short, and smaller still: the code gives way to the link.
        for (look, size) in [(DARK, (80, 23)), (DARK, (70, 20)), (LIGHT, (70, 20))] {
            let mut terminal = fresh.pair(&look, size);
            terminal.shows(&format!("Needs 80 x 24, this window is {} x {}", size.0, size.1));
            camera.take(&terminal, &extra("pair", &look, size));
            terminal.types("q");
            terminal.ends();
        }
        // The link for this machine, which has no code.
        for look in [DARK, LIGHT] {
            let mut terminal = Terminal::open(fresh.pill(&["pair", "--via", "local"]), &look, SMALL);
            terminal.shows("Waiting for your browser");
            camera.take(&terminal, &extra("this-machine", &look, SMALL));
            terminal.types("q");
            terminal.ends();
        }
    });
}

/// Connection, the service's screen, what is asked before agents are
/// stopped, and a join filled in with a real token: on a hub that has two at
/// work.
#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_with_agents_at_work() {
    on_hub_stacks(|| async {
        let camera = Camera::from_env();
        let (fresh, _node) = Fresh::with_a_hub("sh-busy", true).await;
        fresh.turn_relay_on();
        let here = fresh.rows("workspace")[0]["row"]["local_node"].as_str().expect("this machine's node").to_owned();
        let at_work = || fresh.rows("thread").iter().filter(|row| row["row"]["state"] == "running" && row["row"]["node"] == here.as_str()).count();
        fresh.command("harness.add", json!({ "name": "a-harness", "version": "1" }));
        for title in ["Spring launch", "Print run"] {
            let thread = fresh.command("thread.create", json!({ "title": title, "harness": "a-harness", "target": format!("node:{here}") }))["row"]["id"].clone();
            fresh.command("thread.send", json!({ "thread": thread, "text": "Go on" }));
        }
        // At work on this machine, and still so a moment later.
        let mut held = 0;
        for _ in 0..300 {
            held = if at_work() == 2 { held + 1 } else { 0 };
            if held == 10 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(held, 10, "no two agents at work on {here}: {:#?}", fresh.rows("thread"));
        let token = fresh.command("node.join_token", json!({}))["token"].as_str().unwrap().to_owned();
        let join = format!("printf '%s' '{token}' | pill-node join --join-stdin --hub ws://atlas.tail1a2b3.ts.net:7421");
        let studio = Scratch::new("sh-join");
        std::fs::write(studio.home().join(".hostname"), "studio").unwrap();
        for look in [DARK, LIGHT] {
            let mut terminal = Terminal::open(fresh.pill(&[]), &look, SMALL);
            terminal.shows("Machines 1");
            terminal.types("c");
            terminal.shows("Not sharing yet");
            terminal.types("\x1b[B");
            terminal.shows("Shares Pill on your tailnet");
            camera.take(&terminal, &name(12, "connection", &look, SMALL));
            terminal.types("\x1b");
            terminal.shows("Machines 1");
            terminal.types("s");
            terminal.shows("After logout     Keeps running");
            camera.take(&terminal, &name(13, "service", &look, SMALL));
            terminal.types("r");
            terminal.shows("2 agents running here will stop.");
            camera.take(&terminal, &extra("question", &look, SMALL));
            terminal.types("\r");
            terminal.shows("Remove service");
            // Apart, or the two are read as one key with Alt.
            terminal.types("\x1b");
            terminal.shows("Machines 1");
            terminal.types("m");
            terminal.shows("▌  Mode");
            terminal.types("\x1b[C");
            terminal.shows("2 agents running here will stop.");
            camera.take(&terminal, &extra("advanced-set-up-already", &look, SMALL));
            terminal.types("q");
            terminal.ends();

            let mut terminal = Terminal::open(studio.pill(&["join"]), &look, SMALL);
            terminal.shows("Paste the join command");
            terminal.types(&format!("\x1b[200~{join}\x1b[201~"));
            let text = terminal.shows("pj_•");
            assert!(text.contains("Name             studio") && !text.contains(&token), "{text}");
            camera.take(&terminal, &name(14, "join", &look, SMALL));
            terminal.types("q");
            terminal.ends();
        }
        // Nothing of it was stopped.
        assert_eq!(at_work(), 2);
        // Then it is, on purpose.
        let stopped = fresh.pill(&["service", "stop"]).output().unwrap();
        assert!(stopped.status.success(), "{}", String::from_utf8_lossy(&stopped.stderr));
        for look in [DARK, LIGHT] {
            let mut terminal = Terminal::open(fresh.pill(&[]), &look, SMALL);
            terminal.shows("Pill isn't running");
            camera.take(&terminal, &extra("stopped", &look, SMALL));
            terminal.types("q");
            terminal.ends();
        }
    });
}

/// Turns pill.link on and waits until it is connected.
async fn relay_on(rig: &Rig) {
    rig.command("workspace.set_connection", json!({ "relay": true })).await;
    for _ in 0..300 {
        if rig.ask(json!({ "do": "status" })).await["relay"]["state"] == "connected" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("pill.link was not reached: {}", rig.ask(json!({ "do": "status" })).await["relay"]);
}

#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_home() {
    on_hub_stacks(|| async {
        const DAY: i64 = 86_400_000;
        let camera = Camera::from_env();
        let rig = Rig::start_at("sh-home", -(3 * DAY + 60_000), Rig::local_node).await;
        let mut paired = Vec::new();
        for (ago, name, os, client) in [(3 * DAY + 5_000, "Pixel 9", "Android 16", "Chrome"), (130_000, "Sam's MacBook Pro", "macOS 26", "Chrome"), (0, "iPhone", "iOS 26", "Safari")] {
            rig.clock.by(-ago);
            paired.push(rig.device(name, os, client).await);
        }
        relay_on(&rig).await;
        let _machines = rig.machines(paired.last_mut().expect("a device")).await;
        let feed = rig.feed().await;
        let small = [(DARK, (80, 23)), (DARK, (70, 20)), (LIGHT, (70, 20))];
        let all = || matrix(THREE).map(|one| (one, false)).chain(EXTRAS.map(|look| (look, SMALL)).into_iter().chain(small.clone()).map(|one| (one, true)));
        for ((look, size), more) in all() {
            let mut terminal = Terminal::open(rig.pill(&[]), &look, size);
            let text = terminal.shows("Machines 2");
            let laptop = if size.0 < 80 { "Sam's M…ook Pro" } else { "Sam's MacBook Pro" };
            for words in [concat!("v", env!("CARGO_PKG_VERSION")), laptop, "Paired", "Just now", "3 days ago", "pill.link · Connected", "Hub + Node", "studio"] {
                assert!(text.contains(words), "no {words:?} in\n{text}");
            }
            camera.take(&terminal, &if more { extra("home", &look, size) } else { name(6, "home", &look, size) });
            terminal.types("q");
            terminal.ends();
        }
        for ((look, size), more) in all().filter(|((_, size), _)| *size != LARGE) {
            let link = rig.command("device.pair_link", json!({ "via": "local" })).await["url"].as_str().unwrap().to_owned();
            let waiting = Device::opens(&feed, &link, "iPad", "iPadOS 26", "Safari").await.unwrap();
            let mut terminal = Terminal::open(rig.pill(&[]), &look, size);
            let text = terminal.shows("wants to sign in as Sam");
            let laptop = if size.0 < 80 { "Sam's M…ook Pro" } else { "Sam's MacBook Pro" };
            for words in if size.1 < 24 { vec!["Devices 3", "Machines 2", "Approve  a"] } else { vec!["3 days ago", laptop, "Devices 3", "Machines 2", "Approve  a", "studio"] } {
                assert!(text.contains(words), "no {words:?} in\n{text}");
            }
            // Approve is whole once keys count.
            tokio::time::sleep(Duration::from_millis(400)).await;
            camera.take(&terminal, &if more { extra("waiting", &look, size) } else { name(7, "waiting", &look, size) });
            terminal.types("q");
            terminal.ends();
            drop(waiting);
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    });
}
