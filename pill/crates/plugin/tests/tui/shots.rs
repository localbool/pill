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
//! The pairing screens show a real pill.link link, so the hub, made for this
//! and gone after, connects to pill.link. Its links are ended as each screen
//! is left.

use std::path::{Path, PathBuf};
use std::time::Duration;

use ab_glyph::{Font, FontVec, PxScale, ScaleFont};
use serde_json::json;

use super::rig::{on_hub_stacks, Device, Rig, Scratch};
use super::terminal::{rgb, Look, Rgb, Terminal, DARK, LIGHT};

/// A cell is 10 by 20, drawn at twice that.
const CELL: (usize, usize) = (20, 40);
const SIZES: [(u16, u16); 2] = [(100, 32), (80, 24)];
/// Forty characters, as the design asks.
const LONG_NAME: &str = "Samantha's second-hand iPhone 17 Pro Max";

/// Themes for the polish round alone.
const EXTRAS: [Look; 6] = [
    Look { name: "black", back: (0, 0, 0), ..DARK },
    Look { name: "solarized-dark", back: (0, 0x2b, 0x36), text: (0x83, 0x94, 0x96), ..DARK },
    Look { name: "solarized-light", back: (0xfd, 0xf6, 0xe3), text: (0x65, 0x7b, 0x83), ..LIGHT },
    Look { name: "16-colours", env: &[("TERM", "xterm")], ..DARK },
    Look { name: "no-color", env: &[("TERM", "xterm-256color"), ("NO_COLOR", "1")], ..DARK },
    Look { name: "unknown", answers: None, ..DARK },
];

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
        // Whole: nothing is still being drawn.
        std::thread::sleep(Duration::from_millis(250));
        let (columns, rows) = (usize::from(terminal.size.0), usize::from(terminal.size.1));
        let (w, h) = (columns * CELL.0, rows * CELL.1);
        let mut picture = vec![0u8; w * h * 3];
        let look = &terminal.look;
        terminal.screen(|screen| {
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
        });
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
        let Some(letter) = text.chars().next().filter(|c| !matches!(c, ' ' | '▀' | '▄' | '▏')) else { return };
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

/// Every look and size the owner is shown.
fn matrix() -> impl Iterator<Item = (Look, (u16, u16))> {
    [DARK, LIGHT].into_iter().flat_map(|look| SIZES.into_iter().map(move |size| (look.clone(), size)))
}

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
    std::fs::write(&chooser, format!("set -euo pipefail\nwaited() {{ :; }}\ndesktop_pick() {{ return 1; }}\nnode_where() {{ :; }}\nversion=1.0.3 os=linux install_dir=/nowhere hub_unit=/nowhere/u node_unit=/nowhere/n mode=\n{functions}\ntty_looks\nchoose\n")).unwrap();
    for (look, size) in matrix() {
        let mut command = scratch.command("bash", &[chooser.to_str().unwrap()]);
        command.env("SSH_CONNECTION", "198.51.100.7 50000 203.0.113.10 22");
        let terminal = Terminal::open(command, &look, size);
        terminal.shows("Choose 1, 2 or 3 [2]");
        camera.take(&terminal, &name(1, "installer", &look, size));
    }
}

#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_setup() {
    let camera = Camera::from_env();
    let scratch = Scratch::new("sh-setup");
    for (look, size) in matrix() {
        let mut terminal = Terminal::open(scratch.pill(&["setup"]), &look, size);
        terminal.shows("Set up atlas");
        terminal.types("a");
        terminal.shows("Address");
        terminal.types("\x1b[C");
        terminal.shows("You can add the node later.");
        camera.take(&terminal, &name(2, "setup", &look, size));
        terminal.types("q");
    }
    // A failure: `pill` alone in its folder has no hub to start.
    let mut terminal = Terminal::open(scratch.pill(&["setup"]), &DARK, (80, 24));
    terminal.shows("Set up atlas");
    std::fs::create_dir_all(scratch.home().join(".local/share")).unwrap();
    std::fs::write(scratch.home().join(".local/share/pill-hub"), "a file in the way").unwrap();
    terminal.types("\r");
    terminal.shows("Try again");
    camera.take(&terminal, "polish/setup-failed-dark-80x24");
}

#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_connection() {
    on_hub_stacks(|| async {
        let camera = Camera::from_env();
        let rig = Rig::start("sh-conn", |_| {}).await;
        // A relay that is there and never answers: connecting, for as long
        // as the picture takes.
        let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        rig.command("workspace.set_connection", json!({ "relay_url": format!("https://{}", silent.local_addr().unwrap()) })).await;
        for (look, size) in matrix() {
            rig.command("workspace.set_connection", json!({ "relay": false })).await;
            let mut terminal = Terminal::open(rig.pill(&["pair"]), &look, size);
            terminal.shows("Not sharing yet");
            terminal.types("\r");
            terminal.shows("Connecting");
            camera.take(&terminal, &name(3, "connection", &look, size));
            terminal.types("q");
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
fn shots_pair_and_approve() {
    on_hub_stacks(|| async {
        let camera = Camera::from_env();
        let rig = Rig::start("sh-pair", Rig::local_node).await;
        relay_on(&rig).await;
        let feed = rig.feed().await;
        assert_eq!(LONG_NAME.chars().count(), 40);
        for (look, size) in matrix().chain(EXTRAS.map(|look| (look, (80, 24)))) {
            let extra = ![DARK.name, LIGHT.name].contains(&look.name);
            let mut terminal = Terminal::open(rig.pill(&["pair"]), &look, size);
            terminal.shows("Waiting for a device");
            terminal.until("the link's code", |_| terminal.code().is_some());
            let link = terminal.code().unwrap();
            assert!(link.starts_with("https://pill.link/pair/") && link.len() == 143, "{link}");
            let picture = camera.take(&terminal, &if extra { format!("polish/pair-{}-80x24", look.name) } else { name(4, "pair", &look, size) });
            for shrink in [1, 2] {
                assert_eq!(read_code(&picture, shrink).as_deref(), Some(link.as_str()), "{} at 1/{shrink}", picture.display());
            }
            // Beside the picture, what its code has to say, for other readers.
            std::fs::write(picture.with_extension("txt"), &link).unwrap();
            if !extra {
                let _first = Device::opens(&feed, &link, LONG_NAME, "iOS 26", "Safari").await.unwrap();
                terminal.shows("wants to sign in as Sam");
                let other = rig.command("device.pair_link", json!({ "via": "local" })).await["url"].as_str().unwrap().to_owned();
                let _second = Device::opens(&feed, &other, "iPad", "iPadOS 26", "Safari").await.unwrap();
                terminal.shows("1 more waiting");
                camera.take(&terminal, &name(5, "approve", &look, size));
            }
            terminal.types("q");
            terminal.ends();
            // The next begins with no one waiting.
            for _ in 0..100 {
                let waiting = rig.ask(json!({ "do": "read", "name": "device.pairing_requests", "args": {} })).await;
                if waiting["waiting"] == json!([]) {
                    break;
                }
                for request in waiting["waiting"].as_array().unwrap() {
                    rig.command("device.deny_pairing", json!({ "request": request["id"] })).await;
                }
            }
        }
        // One row short: the code gives way to the link.
        let mut terminal = Terminal::open(rig.pill(&["pair"]), &DARK, (80, 23));
        terminal.shows("Needs 80 x 24. This window is 80 x 23.");
        camera.take(&terminal, "polish/pair-dark-80x23");
        terminal.types("q");
        terminal.ends();
    });
}

#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_home() {
    on_hub_stacks(|| async {
        const DAY: i64 = 86_400_000;
        let camera = Camera::from_env();
        let rig = Rig::start_at("sh-home", -(3 * DAY + 60_000), Rig::local_node).await;
        let mut paired = Vec::new();
        for (ago, name, os, client) in [(3 * DAY + 5_000, "Pixel 9", "Android 16", "Chrome"), (130_000, "MacBook Pro", "macOS 26", "Chrome"), (0, "iPhone", "iOS 26", "Safari")] {
            rig.clock.by(-ago);
            paired.push(rig.device(name, os, client).await);
        }
        relay_on(&rig).await;
        let _machines = rig.machines().await;
        let feed = rig.feed().await;
        for (look, size) in matrix().chain(EXTRAS.map(|look| (look, (80, 24)))) {
            let extra = ![DARK.name, LIGHT.name].contains(&look.name);
            let link = rig.command("device.pair_link", json!({ "via": "local" })).await["url"].as_str().unwrap().to_owned();
            let waiting = Device::opens(&feed, &link, "iPad", "iPadOS 26", "Safari").await.unwrap();
            let mut terminal = Terminal::open(rig.pill(&[]), &look, size);
            let text = terminal.shows("iPad wants to sign in as Sam");
            for words in ["Paired just now", "Paired 2 min ago", "Paired 3 days ago", "Devices         3", "Machines        2", "pill.link · Connected", "Hub + Node", "studio", "This machine"] {
                assert!(text.contains(words), "no {words:?} in\n{text}");
            }
            camera.take(&terminal, &if extra { format!("polish/home-{}-80x24", look.name) } else { name(6, "home", &look, size) });
            terminal.types("q");
            terminal.ends();
            drop(waiting);
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    });
}
