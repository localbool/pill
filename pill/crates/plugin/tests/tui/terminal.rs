//! A terminal: a pseudo-terminal with a program in it, and its cells.

use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, ExitStatus};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub type Rgb = (u8, u8, u8);

/// How the terminal looks and what it says of itself.
#[derive(Clone, Debug)]
pub struct Look {
    pub name: &'static str,
    pub back: Rgb,
    pub text: Rgb,
    pub env: &'static [(&'static str, &'static str)],
    /// How late it answers what its colours are; never, if none.
    pub answers: Option<Duration>,
}

pub const DARK: Look = Look { name: "dark", back: (0x28, 0x2c, 0x34), text: (255, 255, 255), env: &[("TERM", "xterm-256color"), ("COLORTERM", "truecolor")], answers: Some(Duration::ZERO) };
pub const LIGHT: Look = Look { name: "light", back: (255, 255, 255), text: (0, 0, 0), env: &[("TERM", "xterm-256color"), ("COLORTERM", "truecolor")], answers: Some(Duration::ZERO) };

pub struct Terminal {
    pub look: Look,
    pub size: (u16, u16),
    master: File,
    cells: Arc<Mutex<vt100::Parser>>,
    raw: Arc<Mutex<Vec<u8>>>,
    child: Child,
}

fn dimension(n: u16) -> std::num::NonZeroU16 {
    std::num::NonZeroU16::new(n).expect("a terminal has a size")
}

impl Terminal {
    pub fn open(command: Command, look: &Look, size: (u16, u16)) -> Terminal {
        Terminal::open_after(command, look, size, "")
    }

    /// One in which `typed` was typed before the program began: it waits
    /// there, as while an installer downloads.
    pub fn open_after(mut command: Command, look: &Look, size: (u16, u16), typed: &str) -> Terminal {
        let (mut master, mut slave) = (0, 0);
        let mut window = libc::winsize { ws_col: size.0, ws_row: size.1, ws_xpixel: 0, ws_ypixel: 0 };
        // SAFETY: two descriptors to fill, no name wanted, a valid size.
        let opened = unsafe { libc::openpty(&mut master, &mut slave, std::ptr::null_mut(), std::ptr::null_mut(), &raw mut window) };
        assert_eq!(opened, 0, "a pseudo-terminal");
        // SAFETY: both were just opened and are ours alone.
        let (mut master, slave) = unsafe { (File::from_raw_fd(master), File::from_raw_fd(slave)) };
        master.write_all(typed.as_bytes()).expect("typed");
        // SAFETY: sets a flag on a descriptor of ours.
        unsafe { libc::fcntl(master.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) };
        command.envs(look.env.iter().copied()).stdin(slave.try_clone().unwrap()).stdout(slave.try_clone().unwrap()).stderr(slave);
        // SAFETY: calls only what may be called between fork and exec.
        unsafe {
            command.pre_exec(|| {
                libc::setsid();
                libc::ioctl(0, libc::TIOCSCTTY as _, 0);
                Ok(())
            });
        }
        let child = command.spawn().expect("the program runs");
        // The command holds the other end open until it is dropped.
        drop(command);
        let cells = Arc::new(Mutex::new(vt100::Parser::new(dimension(size.1), dimension(size.0), 0)));
        let raw = Arc::new(Mutex::new(Vec::new()));
        std::thread::spawn({
            let (cells, raw, look, mut from, to) = (cells.clone(), raw.clone(), look.clone(), master.try_clone().unwrap(), master.try_clone().unwrap());
            move || {
                let mut piece = [0u8; 16 * 1024];
                let mut held = Vec::new();
                while let Ok(n) = from.read(&mut piece) {
                    if n == 0 {
                        return;
                    }
                    held.extend_from_slice(&piece[..n]);
                    let shown: Vec<u8> = held.drain(..whole(&held)).collect();
                    cells.lock().unwrap().process(&shown);
                    raw.lock().unwrap().extend_from_slice(&piece[..n]);
                    if piece[..n].windows(3).any(|w| w == b"\x1b[c") {
                        answer(&look, to.try_clone().unwrap());
                    }
                }
            }
        });
        Terminal { look: look.clone(), size, master, cells, raw, child }
    }

    /// The program's process, which is its session too.
    pub fn pid(&self) -> i32 {
        self.child.id() as i32
    }

    pub fn types(&mut self, keys: &str) {
        self.master.write_all(keys.as_bytes()).expect("typed");
    }

    pub fn text(&self) -> String {
        self.cells.lock().unwrap().screen().contents()
    }

    /// Everything written to it, as it came.
    pub fn raw(&self) -> Vec<u8> {
        self.raw.lock().unwrap().clone()
    }

    pub fn screen<T>(&self, look: impl FnOnce(&vt100::Screen) -> T) -> T {
        look(self.cells.lock().unwrap().screen())
    }

    /// The screen as it is now, once `wanted` of it.
    #[track_caller]
    pub fn once(&self, what: &str, wanted: impl Fn(&vt100::Screen) -> bool) -> vt100::Screen {
        let within = Instant::now() + Duration::from_secs(45);
        loop {
            if let Some(screen) = self.screen(|screen| wanted(screen).then(|| screen.clone())) {
                return screen;
            }
            assert!(Instant::now() < within, "never {what}:\n{}", self.text());
            std::thread::sleep(Duration::from_millis(3));
        }
    }

    /// Moves to the row that says `name`, on a card with rows to choose from.
    #[track_caller]
    pub fn goes_to(&mut self, name: &str) {
        let here = format!("▌  {name}");
        self.types(&"\x1b[A".repeat(12));
        std::thread::sleep(Duration::from_millis(150));
        for _ in 0..12 {
            if self.text().contains(&here) {
                return;
            }
            self.types("\x1b[B");
            std::thread::sleep(Duration::from_millis(60));
        }
        self.shows(&here);
    }

    /// Has the row `name` say `to`, typed over what it said.
    #[track_caller]
    pub fn sets(&mut self, name: &str, to: &str) {
        self.goes_to(name);
        self.types("\r\x15");
        self.types(&format!("{to}\r"));
        self.until(&format!("{name} {to}"), |text| text.lines().any(|row| row.contains(name) && row.trim_end().ends_with(to)));
    }

    /// The screen once it shows `words`.
    #[track_caller]
    pub fn shows(&self, words: &str) -> String {
        self.until(words, |text| text.contains(words))
    }

    #[track_caller]
    pub fn until(&self, what: &str, wanted: impl Fn(&str) -> bool) -> String {
        let within = Instant::now() + Duration::from_secs(45);
        loop {
            let text = self.text();
            if wanted(&text) {
                return text;
            }
            assert!(Instant::now() < within, "never showed {what:?}:\n{text}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The code on the screen, read as a camera would: off its colours.
    pub fn code(&self) -> Option<String> {
        const DOT: usize = 4;
        let (w, h) = (usize::from(self.size.0), usize::from(self.size.1));
        let look = &self.look;
        let halves: Vec<bool> = self.screen(|screen| {
            let mut halves = vec![false; w * h * 2];
            for (at, light) in halves.iter_mut().enumerate() {
                let (x, y) = (at % w, at / w);
                let Some(cell) = screen.cell((y / 2) as u16, x as u16) else { continue };
                let colour = if y % 2 == 1 && cell.contents() == "▄" { rgb(cell.fgcolor(), look.text) } else { rgb(cell.bgcolor(), look.back) };
                *light = u32::from(colour.0) + u32::from(colour.1) + u32::from(colour.2) > 384;
            }
            halves
        });
        let mut image = rqrr::PreparedImage::prepare_from_greyscale(w * DOT, h * 2 * DOT, |x, y| if halves[y / DOT * w + x / DOT] { 255 } else { 0 });
        let grids = image.detect_grids();
        grids.first()?.decode().ok().map(|(_, text)| text)
    }

    /// Waits for the program to end, and says how.
    #[track_caller]
    pub fn ends(&mut self) -> ExitStatus {
        let within = Instant::now() + Duration::from_secs(45);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                // What it wrote last is read off the line after it is gone.
                std::thread::sleep(Duration::from_millis(100));
                return status;
            }
            assert!(Instant::now() < within, "it did not end:\n{}", self.text());
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// How much of what was written is to be shown: an update that is
/// synchronized (`CSI ? 2026 h` to `l`) is shown whole or not yet, as a
/// terminal does.
fn whole(written: &[u8]) -> usize {
    let last = |mark: &[u8]| written.windows(mark.len()).rposition(|w| w == mark);
    match (last(b"\x1b[?2026h"), last(b"\x1b[?2026l")) {
        (Some(begun), ended) if ended.is_none_or(|ended| ended < begun) => begun,
        _ => written.len(),
    }
}

fn answer(look: &Look, mut to: File) {
    let Some(late) = look.answers else { return };
    let part = |c: u8| format!("{c:02x}{c:02x}");
    let colour = |(r, g, b): Rgb| format!("rgb:{}/{}/{}", part(r), part(g), part(b));
    let said = format!("\x1b]10;{}\x1b\\\x1b]11;{}\x1b\\\x1b[?62;22;52c", colour(look.text), colour(look.back));
    std::thread::spawn(move || {
        std::thread::sleep(late);
        let _ = to.write_all(said.as_bytes());
    });
}

/// A cell's colour, `own` where it is the terminal's.
pub fn rgb(colour: vt100::Color, own: Rgb) -> Rgb {
    const SIXTEEN: [Rgb; 16] = [
        (0, 0, 0), (205, 49, 49), (13, 188, 121), (229, 229, 16), (36, 114, 200), (188, 63, 188), (17, 168, 205), (229, 229, 229),
        (102, 102, 102), (241, 76, 76), (35, 209, 139), (245, 245, 67), (59, 142, 234), (214, 112, 214), (41, 184, 219), (255, 255, 255),
    ];
    let level = |n: u8| if n == 0 { 0 } else { 55 + 40 * n };
    match colour {
        vt100::Color::Default => own,
        vt100::Color::Rgb(r, g, b) => (r, g, b),
        vt100::Color::Idx(n @ 0..=15) => SIXTEEN[usize::from(n)],
        vt100::Color::Idx(n @ 16..=231) => (level((n - 16) / 36), level((n - 16) / 6 % 6), level((n - 16) % 6)),
        vt100::Color::Idx(n) => (8 + 10 * (n - 232), 8 + 10 * (n - 232), 8 + 10 * (n - 232)),
    }
}
