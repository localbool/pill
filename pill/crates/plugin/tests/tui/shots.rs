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
//! Connection and pairing are pictured as setting up for the first time
//! shows them: by the hub it just set up, so `pill-hub` and `pill-watchdog`
//! are to be built beside `pill`. The pairing screens show a real pill.link
//! link, so that hub, gone after, connects to pill.link. Its links are ended
//! as each screen is left.

use std::path::{Path, PathBuf};
use std::time::Duration;

use ab_glyph::{Font, FontVec, PxScale, ScaleFont};
use serde_json::json;

use super::rig::{on_hub_stacks, own_node, Device, Machines, Rig, Scratch};
use super::setup::{free_port, install, Services};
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
    std::fs::write(&chooser, format!("set -euo pipefail\nwaited() {{ :; }}\ndesktop_pick() {{ return 1; }}\nnode_where() {{ :; }}\nversion={version} os=linux install_dir=/nowhere hub_unit=/nowhere/u node_unit=/nowhere/n mode=\n{functions}\ntty_looks\nchoose\n", version = env!("CARGO_PKG_VERSION"))).unwrap();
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

/// A machine whose hub `pill setup` set up, under the stand-in for systemd.
struct Fresh {
    scratch: Scratch,
    bin: PathBuf,
    /// Its own: another hub may be on the usual one.
    port: u16,
}

impl Drop for Fresh {
    fn drop(&mut self) {
        drop(Services(&self.scratch));
    }
}

impl Fresh {
    fn new(name: &str) -> Fresh {
        let fresh = Fresh::made(name, None);
        fresh.set_up(&["--hub-only"], "\x1b[A\x1b[A");
        fresh
    }

    /// Hub + Node, the node's part taken by the test, with two agents at
    /// work on it.
    async fn busy(name: &str) -> (Fresh, Machines) {
        let fresh = Fresh::made(name, Some(Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/tui/bin/pill-node"))));
        let data = fresh.data();
        let node = tokio::spawn(async move { Machines(vec![own_node(&data).await]) });
        tokio::task::block_in_place(|| fresh.set_up(&[], "a\x1b[B\x1b[B\x1b[B"));
        let node = node.await.expect("its node");
        let here = fresh.rows("workspace")[0]["row"]["local_node"].as_str().expect("this machine's node").to_owned();
        fresh.command("harness.add", json!({ "name": "a-harness", "version": "1" }));
        for title in ["Spring launch", "Print run"] {
            let thread = fresh.command("thread.create", json!({ "title": title, "harness": "a-harness", "target": format!("node:{here}") }))["row"]["id"].clone();
            fresh.command("thread.send", json!({ "thread": thread, "text": "Go on" }));
        }
        // At work on this machine, and still so a moment later.
        let mut held = 0;
        for _ in 0..300 {
            held = if fresh.at_work(&here) == 2 { held + 1 } else { 0 };
            if held == 10 {
                return (fresh, node);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let rows: Vec<_> = fresh.rows("thread").into_iter().map(|row| ["title", "state", "node", "turn", "last_turn", "last_line", "queued"].map(|name| row["row"][name].clone())).collect();
        panic!("no two agents at work on {here}: {rows:#?}");
    }

    /// How many agents are at work on `node`.
    fn at_work(&self, node: &str) -> usize {
        self.rows("thread").iter().filter(|row| row["row"]["state"] == "running" && row["row"]["node"] == node).count()
    }

    fn made(name: &str, node: Option<&Path>) -> Fresh {
        let scratch = Scratch::new(name);
        let bin = install(&scratch, node);
        let fresh = Fresh { scratch, bin, port: free_port() };
        // Its owner as the other pictures have them; the rest is set up.
        let made = fresh.hub(&["init", "--workspace=My hive", "--owner=Sam"]).output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        fresh
    }

    /// Set up from its first screen; `to_address` are the keys that lead to
    /// the Address row.
    fn set_up(&self, args: &[&str], to_address: &str) {
        let mut terminal = Terminal::open(self.pill(&[&["setup"], args].concat()), &DARK, (80, 24));
        terminal.shows("Set up atlas");
        let address = format!("127.0.0.1:{}", self.port);
        terminal.types(to_address);
        terminal.types("\r\x15");
        terminal.types(&format!("{address}\r"));
        terminal.shows(&format!("Address         {address}"));
        terminal.types("\x1b[B\x1b[B\r");
        terminal.until("Connection", |text| text.contains("How your devices reach this hub") || text.contains(" !  "));
        terminal.shows("How your devices reach this hub");
        terminal.types("q");
        terminal.ends();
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

    fn pill(&self, args: &[&str]) -> std::process::Command {
        self.scratch.command(self.bin.join("pill"), args)
    }

    /// `pill setup` as far as Connection. The hub there already is left as
    /// it is, so each picture is of the same one.
    fn connection(&self, look: &Look, size: (u16, u16)) -> Terminal {
        let mut terminal = Terminal::open(self.pill(&["setup", "--hub-only"]), look, size);
        terminal.shows("1 of 3");
        terminal.types("\r");
        terminal.until("Connection", |text| text.contains("How your devices reach this hub") || text.contains(" !  "));
        terminal.shows("2 of 3");
        terminal
    }
}

#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_connection() {
    let camera = Camera::from_env();
    let fresh = Fresh::new("sh-conn");
    // A relay that is there and never answers: connecting, for as long as
    // the picture takes.
    let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    fresh.command("workspace.set_connection", json!({ "relay_url": format!("https://{}", silent.local_addr().unwrap()) }));
    for (look, size) in matrix() {
        fresh.command("workspace.set_connection", json!({ "relay": false }));
        let mut terminal = fresh.connection(&look, size);
        terminal.shows("Not sharing yet");
        terminal.types("\r");
        terminal.shows("Connecting");
        let text = terminal.shows("Esc Stop waiting");
        assert!(text.contains("2 of 3"), "{text}");
        camera.take(&terminal, &name(3, "connection", &look, size));
        terminal.types("q");
        terminal.ends();
    }
    // Tailscale is here, and what runs it is not up.
    std::fs::write(fresh.scratch.home().join(".tailscale-away"), "").unwrap();
    fresh.command("workspace.set_connection", json!({ "relay": false }));
    for look in [DARK, LIGHT] {
        let mut terminal = fresh.connection(&look, (80, 24));
        terminal.types("\x1b[B");
        terminal.shows("sudo systemctl start tailscaled");
        camera.take(&terminal, &name(8, "tailscale-not-answering", &look, (80, 24)));
        terminal.types("q");
        terminal.ends();
    }
}

#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_pair_and_approve() {
    on_hub_stacks(|| async {
        let camera = Camera::from_env();
        let fresh = Fresh::new("sh-pair");
        let feed = format!("127.0.0.1:{}", fresh.port);
        assert_eq!(LONG_NAME.chars().count(), 40);
        for (look, size) in matrix().chain(EXTRAS.map(|look| (look, (80, 24)))) {
            let extra = ![DARK.name, LIGHT.name].contains(&look.name);
            let mut terminal = fresh.connection(&look, size);
            terminal.types("\r");
            let text = terminal.shows("Waiting for a device");
            assert!(text.contains("3 of 3"), "{text}");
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
                terminal.shows(&format!("{LONG_NAME} wants to sign in as Sam"));
                let other = fresh.command("device.pair_link", json!({ "via": "local" }))["url"].as_str().unwrap().to_owned();
                let _second = Device::opens(&feed, &other, "iPad", "iPadOS 26", "Safari").await.unwrap();
                terminal.shows("Waiting         1 more");
                camera.take(&terminal, &name(5, "approve", &look, size));
                // The next begins with no one waiting.
                for denied in [LONG_NAME, "iPad"] {
                    terminal.shows(&format!("{denied} wants to sign in as Sam"));
                    tokio::time::sleep(Duration::from_millis(700)).await;
                    terminal.types("d");
                }
                terminal.shows("Denied iPad");
            }
            terminal.types("q");
            terminal.ends();
        }
        // One row short: the code gives way to the link.
        let mut terminal = fresh.connection(&DARK, (80, 23));
        terminal.types("\r");
        terminal.shows("Needs 80 x 24. This window is 80 x 23.");
        camera.take(&terminal, "polish/pair-dark-80x23");
        terminal.types("q");
        terminal.ends();
        // One let in: last, as from then on the hub has a device.
        for look in [DARK, LIGHT] {
            let mut terminal = fresh.connection(&look, (80, 24));
            terminal.types("\r");
            terminal.shows("Waiting for a device");
            terminal.until("the link's code", |_| terminal.code().is_some());
            let link = terminal.code().unwrap();
            let mut phone = Device::opens(&feed, &link, "iPhone", "iOS 26", "Safari").await.unwrap();
            terminal.shows("iPhone wants to sign in as Sam");
            tokio::time::sleep(Duration::from_millis(700)).await;
            terminal.types("a");
            phone.let_in().await.expect("it is let in");
            terminal.shows("iPhone paired");
            camera.take(&terminal, &name(12, "paired", &look, (80, 24)));
            terminal.types("q");
            terminal.ends();
        }
    });
}

/// The screens that ask before agents are stopped, and the service's, on a
/// hub with two at work; and a join filled in with a real token of its.
#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_with_agents_at_work() {
    on_hub_stacks(|| async {
        let camera = Camera::from_env();
        let (fresh, _node) = Fresh::busy("sh-busy").await;
        let token = fresh.command("node.join_token", json!({}))["token"].as_str().unwrap().to_owned();
        let join = format!("printf '%s' '{token}' | pill-node join --join-stdin --hub ws://atlas.tail1a2b3.ts.net:7421");
        let studio = Scratch::new("sh-join");
        std::fs::write(studio.home().join(".hostname"), "studio").unwrap();
        const SIZE: (u16, u16) = (80, 24);
        for look in [DARK, LIGHT] {
            let mut terminal = Terminal::open(fresh.pill(&["setup"]), &look, SIZE);
            terminal.shows("Set up atlas");
            terminal.types("a\x1b[C");
            terminal.shows("You can add the node later.");
            terminal.types(&"\x1b[B".repeat(10));
            terminal.types("\r");
            terminal.shows("2 agents running here will stop.");
            camera.take(&terminal, &name(9, "setup-asks", &look, SIZE));
            terminal.types("\r");
            terminal.shows("Set up atlas");
            terminal.types("q");
            terminal.ends();

            let mut terminal = Terminal::open(studio.pill(&["join"]), &look, SIZE);
            terminal.shows("Paste the join command");
            terminal.types(&format!("\x1b[200~{join}\x1b[201~"));
            let text = terminal.shows("pj_•");
            assert!(text.contains("Name            studio") && !text.contains(&token), "{text}");
            camera.take(&terminal, &name(10, "join", &look, SIZE));
            terminal.types("q");
            terminal.ends();

            let mut terminal = Terminal::open(fresh.pill(&[]), &look, SIZE);
            terminal.shows("Machines        1");
            terminal.types("m");
            terminal.shows("Switch to Hub only");
            terminal.shows("2 agents running here will stop.");
            camera.take(&terminal, &name(13, "mode", &look, SIZE));
            terminal.types("\x1b");
            terminal.shows("Machines        1");
            terminal.types("s");
            terminal.shows("After logout    Keeps running");
            camera.take(&terminal, &name(14, "service", &look, SIZE));
            terminal.types("q");
            terminal.ends();
        }
        // Nothing of it was stopped.
        let here = fresh.rows("workspace")[0]["row"]["local_node"].as_str().unwrap().to_owned();
        assert_eq!(fresh.at_work(&here), 2);
    });
}

/// Setting up where another program has the hub's port.
#[test]
#[ignore = "takes pictures: scripts/tui-screenshots.sh"]
fn shots_setup_failed() {
    let camera = Camera::from_env();
    let _held = std::net::TcpListener::bind("127.0.0.1:7420").expect("the hub's usual port is free here");
    for look in [DARK, LIGHT] {
        let scratch = Scratch::new("sh-failed");
        let bin = install(&scratch, None);
        let mut terminal = Terminal::open(scratch.command(bin.join("pill"), &["setup"]), &look, (80, 24));
        terminal.shows("Set up atlas");
        terminal.types("\r");
        let text = terminal.shows("Port 7420 is already in use");
        assert!(text.contains("✓  Service         systemd") && text.contains("Try again"), "{text}");
        camera.take(&terminal, &name(11, "setup-failed", &look, (80, 24)));
        terminal.types("q");
        terminal.ends();
    }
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
        for (ago, name, os, client) in [(3 * DAY + 5_000, "Sam's MacBook Air", "macOS 26", "Safari"), (130_000, "Sam's MacBook Pro", "macOS 26", "Chrome"), (0, "iPhone", "iOS 26", "Safari")] {
            rig.clock.by(-ago);
            paired.push(rig.device(name, os, client).await);
        }
        relay_on(&rig).await;
        let _machines = rig.machines(paired.last_mut().expect("a device")).await;
        let feed = rig.feed().await;
        for look in [DARK, LIGHT] {
            let mut terminal = Terminal::open(rig.pill(&[]), &look, (80, 24));
            let text = terminal.shows("Machines        2");
            for words in [concat!("v", env!("CARGO_PKG_VERSION")), "Sam's M…ook Pro", "Sam's M…ook Air", "Paired", "Just now"] {
                assert!(text.contains(words), "no {words:?} in\n{text}");
            }
            camera.take(&terminal, &name(7, "home-idle", &look, (80, 24)));
            terminal.types("q");
            terminal.ends();
        }
        for (look, size) in matrix().chain(EXTRAS.map(|look| (look, (80, 24)))) {
            let extra = ![DARK.name, LIGHT.name].contains(&look.name);
            let link = rig.command("device.pair_link", json!({ "via": "local" })).await["url"].as_str().unwrap().to_owned();
            let waiting = Device::opens(&feed, &link, "iPad", "iPadOS 26", "Safari").await.unwrap();
            let mut terminal = Terminal::open(rig.pill(&[]), &look, size);
            let text = terminal.shows("iPad wants to sign in as Sam");
            for words in ["3 days ago", "Sam's M…ook Pro", "Sam's M…ook Air", "Devices         3", "Machines        2", "pill.link · Connected", "Hub + Node", "studio", "This machine"] {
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
