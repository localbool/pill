//! A pairing link as a code a phone's camera reads off a terminal.
//!
//! Half a cell is one module. Both colours of every cell are set, black on
//! white on every theme and with `NO_COLOR` too: a camera reads the code,
//! not the person's taste.

use qrcode::{EcLevel, QrCode};
use ratatui::buffer::Buffer;
use ratatui::style::{Color, Style};

use crate::theme::{Depth, Theme};

/// A code's modules, dark or not, in rows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Code {
    pub side: u16,
    dark: Vec<bool>,
}

/// The light modules round a code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quiet {
    pub above: u16,
    pub below: u16,
    pub beside: u16,
}

/// How the pairing screen is laid out in the room there is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layout {
    /// The code under the header, words to its right, the link below.
    Comfortable,
    /// The code at the full height on the left, everything else beside it.
    Compact,
    /// The link alone.
    NoCode,
}

/// The quiet zone above stays an even 2, or a terminal's extra line spacing
/// cuts through the finder squares: a row to spare is taken from below.
pub const COMFORTABLE: Quiet = Quiet { above: 2, below: 3, beside: 2 };
pub const COMPACT: Quiet = Quiet { above: 2, below: 1, beside: 2 };

impl Code {
    /// Always at level L: the smallest code, on a screen that has no dirt.
    pub fn of(link: &str) -> Option<Code> {
        let code = QrCode::with_error_correction_level(link, EcLevel::L).ok()?;
        let side = u16::try_from(code.width()).ok()?;
        Some(Code { side, dark: code.to_colors().into_iter().map(|c| c == qrcode::Color::Dark).collect() })
    }

    fn dark_at(&self, x: i32, y: i32) -> bool {
        let side = i32::from(self.side);
        (0..side).contains(&x) && (0..side).contains(&y) && self.dark[(y * side + x) as usize]
    }

    /// Its size in cells with its quiet zone.
    pub fn cells(&self, quiet: Quiet) -> (u16, u16) {
        (self.side + 2 * quiet.beside, (self.side + quiet.above + quiet.below).div_ceil(2))
    }

    /// The layout that fits in `w` by `h`, the link taking `link_rows`.
    pub fn layout(&self, w: u16, h: u16, link_rows: u16) -> Layout {
        let (wide, tall) = self.cells(COMFORTABLE);
        let (_, short) = self.cells(COMPACT);
        if w >= self.side + 54 && h >= tall + 5 + link_rows {
            Layout::Comfortable
        } else if w >= wide + 31 && h >= short {
            Layout::Compact
        } else {
            Layout::NoCode
        }
    }

    /// The smallest window that shows it.
    pub fn needs(&self) -> (u16, u16) {
        let (wide, short) = self.cells(COMPACT);
        (wide + 31, short)
    }

    pub fn draw(&self, buf: &mut Buffer, x: u16, y: u16, quiet: Quiet, theme: &Theme) {
        let (wide, tall) = self.cells(quiet);
        let (black, white) = inks(theme);
        let ink = |dark: bool| if dark { black } else { white };
        for row in 0..tall {
            for column in 0..wide {
                let Some(cell) = buf.cell_mut((x + column, y + row)) else { continue };
                let at = |half: i32| self.dark_at(i32::from(column) - i32::from(quiet.beside), i32::from(row) * 2 + half - i32::from(quiet.above));
                let (upper, lower) = (at(0), at(1));
                cell.reset();
                // Never a full block: a space filled by its background has
                // no edge, so line spacing leaves no seam in it.
                if upper == lower {
                    cell.set_symbol(" ").set_style(Style::new().fg(ink(!upper)).bg(ink(upper)));
                } else {
                    cell.set_symbol("▄").set_style(Style::new().fg(ink(lower)).bg(ink(upper)));
                }
            }
        }
    }
}

/// Black and white no theme repaints: never ANSI 0, 7 or 15 where there are
/// others to use.
fn inks(theme: &Theme) -> (Color, Color) {
    match theme.depth {
        Depth::True => (Color::Rgb(0, 0, 0), Color::Rgb(255, 255, 255)),
        Depth::Indexed => (Color::Indexed(16), Color::Indexed(231)),
        _ if theme.console => (Color::Black, Color::Gray),
        _ => (Color::Black, Color::White),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::theme::tests::theme;
    use ratatui::layout::Rect;

    /// A made-up link as long as a real one through pill.link: 143 bytes.
    pub const LINK: &str = "https://pill.link/pair/k3v7m2qax4ab6cdt5hwnpy2rsz7efgj3#k=Qm9ndXNLZXlGb3JTcGVjT25seU5vdFJlYWxfMDEyMzQ&t=pd_4f9c1e7ab25d8036f1c47e92ab0d5836ce71";

    /// Reads the code back out of the cells it was drawn in.
    pub fn read(buf: &Buffer, white: Color) -> Option<String> {
        let (w, h) = (usize::from(buf.area.width), usize::from(buf.area.height));
        const DOT: usize = 4;
        let light = |x: usize, y: usize| {
            let cell = &buf[((x / DOT) as u16, (y / DOT / 2) as u16)];
            let lower = (y / DOT) % 2 == 1;
            (if lower && cell.symbol() == "▄" { cell.fg } else { cell.bg }) == white
        };
        let mut image = rqrr::PreparedImage::prepare_from_greyscale(w * DOT, h * 2 * DOT, |x, y| if light(x, y) { 255 } else { 0 });
        let grids = image.detect_grids();
        grids.first()?.decode().ok().map(|(_, text)| text)
    }

    #[test]
    fn a_pairing_link_is_version_seven_and_fits_the_two_layouts_exactly() {
        assert_eq!(LINK.len(), 143);
        let code = Code::of(LINK).unwrap();
        assert_eq!(code.side, 45);
        assert_eq!((code.cells(COMFORTABLE), code.cells(COMPACT)), ((49, 25), (49, 24)));
        assert_eq!(code.needs(), (80, 24));
        for (w, h, layout) in [
            (100, 32, Layout::Comfortable),
            (99, 32, Layout::Comfortable),
            (98, 32, Layout::Compact),
            (100, 31, Layout::Compact),
            (80, 24, Layout::Compact),
            (80, 23, Layout::NoCode),
            (79, 24, Layout::NoCode),
        ] {
            assert_eq!(code.layout(w, h, 2), layout, "{w} by {h}");
        }
        // 154 bytes is the most version 7 holds: longer, 80 by 24 loses it.
        assert_eq!(Code::of(&"x".repeat(154)).unwrap().side, 45);
        assert_eq!(Code::of(&"x".repeat(155)).unwrap().side, 49);
    }

    #[test]
    fn the_drawn_code_reads_back_as_the_link_on_every_theme() {
        let code = Code::of(LINK).unwrap();
        for (depth, white) in [(Depth::True, Color::Rgb(255, 255, 255)), (Depth::Indexed, Color::Indexed(231)), (Depth::Sixteen, Color::White), (Depth::None, Color::White)] {
            for back in [(0, 0, 0), (0x28, 0x2c, 0x34), (255, 255, 255)] {
                for quiet in [COMFORTABLE, COMPACT] {
                    let theme = theme(depth, back, (128, 128, 128));
                    let (w, h) = code.cells(quiet);
                    let mut buf = Buffer::empty(Rect::new(0, 0, w, h));
                    code.draw(&mut buf, 0, 0, quiet, &theme);
                    assert_eq!(read(&buf, white).as_deref(), Some(LINK), "{depth:?} {quiet:?}");
                    for cell in &buf.content {
                        assert!(cell.fg != Color::Reset && cell.bg != Color::Reset, "both colours are set");
                        assert!(cell.symbol() == " " || cell.symbol() == "▄", "{:?}", cell.symbol());
                    }
                }
            }
        }
    }
}
