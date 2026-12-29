//! The terminal itself: taken over whole, and always given back.

use std::io::{self, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ratatui::buffer::{Buffer, Cell};
use ratatui::crossterm::{cursor, execute, queue, style, terminal};
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier};

use crate::theme::{Theme, Tone};
use crate::ui::Beside;

/// Set by `SIGTERM` and `SIGHUP`: quit.
static STOP: AtomicBool = AtomicBool::new(false);
/// Set by `SIGTSTP`: give the terminal back and stop.
static SUSPEND: AtomicBool = AtomicBool::new(false);
/// The terminal is ours now, so it is given back on a panic as well.
static TAKEN: AtomicBool = AtomicBool::new(false);

extern "C" fn on_signal(signal: libc::c_int) {
    let flag = if signal == libc::SIGTSTP { &SUSPEND } else { &STOP };
    flag.store(true, Ordering::Release);
}

pub fn stopped() -> bool {
    STOP.load(Ordering::Acquire)
}

pub fn suspended() -> bool {
    SUSPEND.swap(false, Ordering::AcqRel)
}

pub fn is_terminal(fd: i32) -> bool {
    // SAFETY: isatty takes a descriptor and touches nothing.
    unsafe { libc::isatty(fd) == 1 }
}

pub enum Read {
    Some(Vec<u8>),
    Nothing,
    /// The terminal is gone.
    Closed,
}

/// What was typed, waiting for it at most `within`.
pub fn read(within: Duration) -> Read {
    let mut poll = libc::pollfd { fd: 0, events: libc::POLLIN, revents: 0 };
    let ms = libc::c_int::try_from(within.as_millis()).unwrap_or(libc::c_int::MAX);
    // SAFETY: one valid pollfd, and its count.
    match unsafe { libc::poll(&mut poll, 1, ms) } {
        0 => return Read::Nothing,
        n if n < 0 => return if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted { Read::Nothing } else { Read::Closed },
        _ => {}
    }
    let mut bytes = [0u8; 4096];
    // SAFETY: the buffer is ours and as long as it is said to be.
    let n = unsafe { libc::read(0, bytes.as_mut_ptr().cast(), bytes.len()) };
    match n {
        n if n > 0 => Read::Some(bytes[..n as usize].to_vec()),
        n if n < 0 && matches!(io::Error::last_os_error().kind(), io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock) => Read::Nothing,
        _ => Read::Closed,
    }
}

fn enter() -> io::Result<()> {
    execute!(io::stdout(), terminal::EnterAlternateScreen, cursor::Hide)?;
    // Bracketed paste. Mouse capture is never turned on: selecting text
    // with the mouse stays the terminal's.
    io::stdout().write_all(b"\x1b[?2004h")?;
    io::stdout().flush()
}

/// Gives the terminal back as it was, however this ends.
pub fn leave() {
    if TAKEN.swap(false, Ordering::AcqRel) {
        let mut out = io::stdout();
        let _ = out.write_all(b"\x1b[?2026l\x1b[?2004l");
        let _ = execute!(out, style::ResetColor, terminal::EnableLineWrap, cursor::Show, terminal::LeaveAlternateScreen);
        let _ = terminal::disable_raw_mode();
    }
}

/// The frame shown now, and what turns it into the next. Not `ratatui`'s own
/// `Terminal`: to clear, that asks the terminal where its cursor is, and the
/// answer would be read as keys (`run::type_in` has the input). Nor its
/// backend, which drops every colour under `NO_COLOR`, the code's too.
pub struct Screen {
    shown: Buffer,
    beside: Beside,
}

impl Screen {
    /// Raw mode, so the terminal can be asked its colours; then
    /// [`Screen::open`].
    pub fn raw() -> io::Result<()> {
        let before = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            leave();
            before(info);
        }));
        hears_signals();
        TAKEN.store(true, Ordering::Release);
        terminal::enable_raw_mode()
    }

    pub fn open() -> io::Result<Screen> {
        enter()?;
        // Nothing shown yet, at no size: the first frame clears and is whole.
        Ok(Screen { shown: Buffer::empty(Rect::ZERO), beside: Beside::default() })
    }

    /// Draws a frame: only the cells that changed, in one update the
    /// terminal shows whole. What is written beside the cells (a link) is
    /// written again only when it moved or changed, over a cleared screen.
    pub fn draw(&mut self, theme: &Theme, draw: impl FnOnce(&mut Buffer) -> Beside) -> io::Result<()> {
        let (w, h) = terminal::size()?;
        let mut next = Buffer::empty(Rect::new(0, 0, w, h));
        let beside = if w > 0 && h > 0 { draw(&mut next) } else { Beside::default() };
        let afresh = next.area != self.shown.area || beside != self.beside;
        let mut out = io::stdout();
        out.write_all(b"\x1b[?2026h")?;
        // Our ground, and our ink on it, or the terminal's own.
        let ours = format!("\x1b[0{}{}m", sgr(theme.text().fg.unwrap_or_default(), 30), sgr(theme.tone(Tone::Ground), 40));
        if afresh {
            // Cleared with the ground set, the cells a link is over have it
            // too: they are never written.
            out.write_all(format!("{ours}\x1b[2J").as_bytes())?;
            self.shown = Buffer::empty(next.area);
        }
        out.write_all(painted(&self.shown.diff(&next)).as_bytes())?;
        if let (true, Some((y, link))) = (afresh, &beside.link) {
            queue!(out, cursor::MoveTo(0, *y))?;
            out.write_all(written(link, w, &ours).as_bytes())?;
        }
        self.shown = next;
        self.beside = beside;
        out.write_all(b"\x1b[?2026l")?;
        out.flush()
    }

    pub fn bell(&self) {
        let _ = io::stdout().write_all(b"\x07").and_then(|()| io::stdout().flush());
    }

    /// Text put on the clipboard of the terminal this is shown in, however
    /// far away: `OSC 52`, which never says whether it was taken.
    pub fn clipboard(&self, text: &str) {
        let _ = io::stdout().write_all(format!("\x1b]52;c;{}\x07", base64(text.as_bytes())).as_bytes()).and_then(|()| io::stdout().flush());
    }

    /// Stops as any program does on `Ctrl-Z`, the terminal given back, and
    /// takes it again when brought back.
    pub fn suspend(&mut self) -> io::Result<()> {
        leave();
        // SAFETY: stops this process, as the default for SIGTSTP would.
        unsafe { libc::raise(libc::SIGSTOP) };
        TAKEN.store(true, Ordering::Release);
        terminal::enable_raw_mode()?;
        enter()?;
        self.shown = Buffer::empty(Rect::ZERO);
        Ok(())
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        leave();
    }
}

/// A link as it is written, in the style `ours`: one string, and after it
/// the rest of its last row cleared. One that ends with the row leaves
/// nothing to clear, and the cursor on its last letter, which that would
/// take away.
fn written(link: &str, w: u16, ours: &str) -> String {
    let ends = crate::text::width(link).is_multiple_of(usize::from(w.max(1)));
    format!("{ours}{link}{}\x1b[0m", if ends { "" } else { "\x1b[K" })
}

/// What writes `cells` where they are, each in its own style.
fn painted(cells: &[(u16, u16, &Cell)]) -> String {
    let mut out = String::new();
    let mut style = None;
    let mut next = None;
    for (x, y, cell) in cells {
        if next != Some((*x, *y)) {
            out += &format!("\x1b[{};{}H", y + 1, x + 1);
        }
        let now = (cell.fg, cell.bg, cell.modifier);
        if style != Some(now) {
            style = Some(now);
            out += "\x1b[0";
            for (modifier, sgr) in [(Modifier::BOLD, ";1"), (Modifier::DIM, ";2"), (Modifier::REVERSED, ";7")] {
                if cell.modifier.contains(modifier) {
                    out += sgr;
                }
            }
            out += &(sgr(cell.fg, 30) + &sgr(cell.bg, 40) + "m");
        }
        out += cell.symbol();
        next = Some((x + crate::text::width(cell.symbol()) as u16, *y));
    }
    if !cells.is_empty() {
        out += "\x1b[0m";
    }
    out
}

/// A colour's part of an SGR: from 30 for the ink, from 40 for the ground.
/// The sixteen are written the old way (`30`, `107`), which a console with
/// no more than those knows.
fn sgr(colour: Color, base: u8) -> String {
    let at = match colour {
        Color::Black => 0,
        Color::Red => 1,
        Color::Green => 2,
        Color::Gray => 7,
        Color::White => 67,
        Color::Indexed(n) => return format!(";{};5;{n}", base + 8),
        Color::Rgb(r, g, b) => return format!(";{};2;{r};{g};{b}", base + 8),
        // The terminal's own.
        _ => return String::new(),
    };
    format!(";{}", base + at)
}

/// Hears `SIGINT` and the rest from now on, for what must be put right
/// before this ends ([`stopped`]).
pub fn hears_signals() {
    for signal in [libc::SIGTERM, libc::SIGHUP, libc::SIGINT, libc::SIGTSTP] {
        let handler = on_signal as extern "C" fn(libc::c_int);
        // SAFETY: the handler only stores to an atomic.
        unsafe { libc::signal(signal, handler as *const () as libc::sighandler_t) };
    }
}

/// A line typed, none when it ended or was stopped first. `unseen`: with
/// nothing shown, for what holds a token; however it ends, what is typed is
/// shown again after it.
pub fn line(unseen: bool) -> io::Result<Option<String>> {
    hears_signals();
    // SAFETY: termios is plain data, and each call is given a valid one.
    let was = unsafe {
        let mut was: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(0, &mut was) != 0 {
            return Err(io::Error::last_os_error());
        }
        was
    };
    if unseen {
        let mut quiet = was;
        quiet.c_lflag &= !libc::ECHO;
        // SAFETY: as above.
        if unsafe { libc::tcsetattr(0, libc::TCSANOW, &quiet) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    let mut typed = Vec::new();
    let ended = loop {
        if stopped() {
            break false;
        }
        match read(Duration::from_millis(200)) {
            Read::Some(bytes) => {
                typed.extend(bytes);
                if typed.contains(&b'\n') {
                    break true;
                }
            }
            Read::Nothing => {}
            Read::Closed => break false,
        }
    };
    if unseen {
        // SAFETY: as above.
        unsafe { libc::tcsetattr(0, libc::TCSANOW, &was) };
        crate::say("");
    }
    Ok(ended.then(|| String::from_utf8_lossy(&typed).trim().to_owned()))
}

pub fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for three in bytes.chunks(3) {
        let n = three.iter().fold(0u32, |n, b| n << 8 | u32::from(*b)) << (8 * (3 - three.len()));
        for at in 0..4 {
            out.push(if at <= three.len() { LETTERS[(n >> (18 - 6 * at)) as usize & 63] as char } else { '=' });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::style::Style;

    #[test]
    fn cells_are_written_in_place_with_the_colours_every_terminal_knows() {
        let mut buf = Buffer::empty(Rect::new(0, 0, 4, 2));
        buf.set_string(0, 0, "ab", Style::new());
        buf.set_string(2, 0, "▄", Style::new().fg(Color::Black).bg(Color::White));
        buf.set_string(1, 1, "\u{6c99}", Style::new().fg(Color::Indexed(78)).add_modifier(Modifier::BOLD));
        buf.set_string(3, 1, "x", Style::new().fg(Color::Rgb(1, 2, 3)).bg(Color::Gray));
        let was = Buffer::empty(buf.area);
        assert_eq!(painted(&was.diff(&buf)), "\x1b[1;1H\x1b[0mab\x1b[0;30;107m▄\x1b[2;2H\x1b[0;1;38;5;78m\u{6c99}\x1b[0;38;2;1;2;3;47mx\x1b[0m");
        assert_eq!(painted(&buf.diff(&buf)), "");
    }

    #[test]
    fn a_link_is_one_string_and_loses_no_letter_at_the_edge() {
        assert_eq!(written("https://a", 80, "\x1b[0m"), "\x1b[0mhttps://a\x1b[K\x1b[0m");
        assert_eq!(written("https://a", 9, "\x1b[0m"), "\x1b[0mhttps://a\x1b[0m");
        assert_eq!(written("https://a", 3, "\x1b[0m"), "\x1b[0mhttps://a\x1b[0m");
        assert_eq!(written("https://a", 4, "\x1b[0m"), "\x1b[0mhttps://a\x1b[K\x1b[0m");
    }

    #[test]
    fn base64_is_base64() {
        for (given, wanted) in [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foobar", "Zm9vYmFy")] {
            assert_eq!(base64(given.as_bytes()), wanted);
        }
    }
}
