//! The parts every screen is made of: tones, cards with their corners off,
//! capsule buttons, keycaps and the logo. No border is ever drawn: half a
//! cell (`▀`, `▄`) is a square pixel, and shapes are made of those.

use ratatui::buffer::{Buffer, CellDiffOption};
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier, Style};

use crate::text::{fit, width, wrap};
use crate::theme::{Depth, Theme, Tone};

/// What is left free at the window's sides.
pub const MARGIN: u16 = 3;
/// How far in from a card's edge its text begins, and ends.
pub const INSET: u16 = 3;

const SPINNER: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_ASCII: [&str; 4] = ["-", "\\", "|", "/"];

/// The logo in pixels, two rows to a cell's one: the capsule, 4 pixels of
/// nothing, the word. What each letter is, is `Theme::pixel`'s.
const CAPSULE: [&[u8; 8]; 12] =
    [b"..oooo..", b".oOOooo.", b"oOOooooq", b"oOoooooq", b"oooooooq", b"oooooooq", b"Ccccccck", b"Ccecceck", b"ccecceck", b"ccccccck", b".cccccc.", b"..cccc.."];
const WORD: [&[u8; 46]; 12] = [
    b"........##..##..##..........##................",
    b"........##..##..##..........##................",
    b"............##..##..........##................",
    b"#####...##..##..##.......#####...####...##..##",
    b"##..##..##..##..##......##..##..##..##..##..##",
    b"##..##..##..##..##......##..##..######..##..##",
    b"##..##..##..##..##......##..##..##......##..##",
    b"##..##..##..##..##..##..##..##..##.......####.",
    b"#####...##..##..##..##...#####...#####....##..",
    b"oo............................................",
    b"oo............................................",
    b"..............................................",
];
pub const LOCKUP: u16 = 58;
/// The upper pixels of its eyes, which close as it blinks.
const EYES: [(usize, usize); 2] = [(2, 7), (5, 7)];

/// What stands before a word that says how something is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mark {
    #[default]
    None,
    Ok,
    Fault,
    Busy,
}

/// A card's place, its corners off by half a cell.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Card {
    pub x: u16,
    pub y: u16,
    pub w: u16,
    pub h: u16,
}

impl Card {
    /// Where its text begins.
    pub fn left(&self) -> u16 {
        self.x + INSET
    }

    /// The column after the last its text may be in.
    pub fn right(&self) -> u16 {
        (self.x + self.w).saturating_sub(INSET)
    }

    pub fn room(&self) -> usize {
        usize::from(self.right().saturating_sub(self.left()))
    }
}

/// A capsule of three rows. The main one is the screen's one bright thing.
#[derive(Clone, Copy, Debug, Default)]
pub struct Button<'a> {
    pub label: &'a str,
    /// The key that presses it, written on it.
    pub key: &'a str,
    pub main: bool,
    /// On a card, where one that is not the main one, or not filled yet, is
    /// `High`: `Control` is hardly told from the card, and looks turned off.
    pub high: bool,
    /// Pressed, and not done yet: the spinner takes the key's place.
    pub busy: bool,
    /// There is nothing for it to do yet.
    pub quiet: bool,
    /// Not to be pressed yet: how much of it is filled, from the left.
    pub filled: Option<f64>,
}

/// What is put on the terminal beside the cells.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Beside {
    /// A link from column 0 of a row, for the terminal to wrap: broken by
    /// us, a line break would be in what is copied.
    pub link: Option<(u16, String)>,
}

pub struct Canvas<'a> {
    pub buf: &'a mut Buffer,
    pub theme: &'a Theme,
    /// Milliseconds since the start: the spinner's place.
    pub tick: u64,
    /// The capsule has its eyes closed.
    pub blinks: bool,
    pub beside: Beside,
    /// The code: it never fades, or a camera could not read it.
    pub still: Option<Rect>,
    /// The window's own size, of which `buf` may leave a row free at the top
    /// and bottom.
    pub window: (u16, u16),
}

/// A piece of what is in a card: how many rows it takes, and whether a blank
/// one goes before it where there is room.
pub type Piece = (bool, u16);

/// Where each piece goes in `room` rows, and how many are used. Too little
/// room takes the blank rows away, the last first; still too little, and only
/// what is about `focus` is in sight, so no window is too small to go on in.
pub fn lay(pieces: &[Piece], room: u16, focus: usize) -> (Vec<Option<u16>>, u16) {
    let mut gaps: Vec<bool> = pieces.iter().map(|(gap, _)| *gap).collect();
    let total = |gaps: &[bool]| pieces.iter().map(|(_, rows)| *rows).sum::<u16>() + gaps.iter().filter(|gap| **gap).count() as u16;
    while total(&gaps) > room {
        let Some(last) = gaps.iter().rposition(|gap| *gap) else { break };
        gaps[last] = false;
    }
    let mut at = 0;
    let tops: Vec<u16> = pieces.iter().zip(&gaps).map(|((_, rows), gap)| {
        let top = at + u16::from(*gap);
        at = top + rows;
        top
    }).collect();
    let end = tops.get(focus).map_or(0, |top| top + pieces[focus].1);
    let past = end.saturating_sub(room);
    let placed = tops.iter().zip(pieces).map(|(top, (_, rows))| top.checked_sub(past).filter(|top| top + rows <= room)).collect();
    (placed, at.min(room))
}

impl Canvas<'_> {
    pub fn w(&self) -> u16 {
        self.buf.area.width
    }

    pub fn h(&self) -> u16 {
        self.buf.area.height
    }

    // --------------------------------------------------------------- the tones

    /// Fills the window with its ground.
    pub fn ground(&mut self) {
        let style = self.theme.text().bg(self.theme.tone(Tone::Ground));
        self.buf.set_style(self.buf.area, style);
    }

    fn paint(&mut self, x: u16, y: u16, tone: Tone) {
        let paper = self.theme.tone(tone);
        if let Some(cell) = self.buf.cell_mut((x, y)) {
            cell.set_bg(paper);
        }
    }

    /// Half a cell of `tone` on whatever is there: `▀` its upper half.
    fn half(&mut self, x: u16, y: u16, upper: bool, tone: Tone) {
        let ink = self.theme.tone(tone);
        if let Some(cell) = self.buf.cell_mut((x, y)) {
            cell.set_symbol(if upper { "▀" } else { "▄" }).set_fg(ink);
        }
    }

    pub fn card(&mut self, card: Card, tone: Tone) {
        if !self.theme.painted() || card.h < 2 {
            return;
        }
        let (last, end) = (card.y + card.h - 1, card.x + card.w);
        for x in card.x + 1..end.saturating_sub(1) {
            self.half(x, card.y, false, tone);
            self.half(x, last, true, tone);
        }
        for y in card.y + 1..last {
            for x in card.x..end {
                self.paint(x, y, tone);
            }
        }
    }

    /// A card that is full in every row, its four corner cells alone halved:
    /// its top and bottom are where a code's beside it are.
    pub fn tall_card(&mut self, card: Card, tone: Tone) {
        if !self.theme.painted() || card.h < 2 || card.w < 2 {
            return;
        }
        for y in card.y..card.y + card.h {
            for x in card.x..card.x + card.w {
                self.paint(x, y, tone);
            }
        }
        for (y, upper) in [(card.y, false), (card.y + card.h - 1, true)] {
            for x in [card.x, card.x + card.w - 1] {
                self.paint(x, y, Tone::Ground);
                self.half(x, y, upper, tone);
            }
        }
    }

    /// One card of a screen, `wide` where it fits, under the bar and over
    /// the footer: two fifths of what is left goes above it. Its pieces'
    /// rows come back with it.
    pub fn panel(&mut self, wide: u16, pieces: &[Piece], focus: usize) -> (Card, Vec<Option<u16>>) {
        let (w, h) = (self.w(), self.h());
        // Between the bar and the footer, less the card's own two edges.
        let (placed, used) = lay(pieces, h.saturating_sub(4), focus);
        let airy = h >= 28 && used + 6 <= h;
        let tall = used + if airy { 4 } else { 2 };
        let wide = wide.min(w.saturating_sub(2));
        let top = (h.saturating_sub(tall) * 2 / 5).max(2).min(h.saturating_sub(1 + tall));
        let card = Card { x: (w - wide.min(w)) / 2, y: top, w: wide, h: tall };
        self.card(card, Tone::Panel);
        let first = top + if airy { 2 } else { 1 };
        (card, placed.into_iter().map(|at| Some(first + at?)).collect())
    }

    /// How wide a panel of settings or states is.
    pub fn wide(&self) -> u16 {
        if self.w() >= 100 { 84 } else { 74 }
    }

    // ---------------------------------------------------------------- the text

    /// Writes `text` from `x`, cut before `limit`; where it ended.
    pub fn put_within(&mut self, x: u16, y: u16, text: &str, limit: u16, style: Style) -> u16 {
        if y >= self.h() || x >= limit.min(self.w()) {
            return x;
        }
        let limit = limit.min(self.w());
        let text = if self.theme.utf8 { fit(text, usize::from(limit - x)) } else { ascii(&fit(text, usize::from(limit - x))) };
        self.buf.set_stringn(x, y, text, usize::from(limit - x), style).0
    }

    /// Up to the window's margin.
    pub fn put(&mut self, x: u16, y: u16, text: &str, style: Style) -> u16 {
        self.put_within(x, y, text, self.w().saturating_sub(MARGIN), style)
    }

    pub fn quiet(&mut self, x: u16, y: u16, text: &str) -> u16 {
        let style = self.theme.text2();
        self.put(x, y, text, style)
    }

    /// Ends before `end`; where it begins.
    pub fn right(&mut self, end: u16, y: u16, text: &str, style: Style) -> u16 {
        let x = end.saturating_sub(width(text) as u16);
        self.put_within(x, y, text, end, style);
        x
    }

    pub fn centred(&mut self, y: u16, text: &str, style: Style) {
        let x = self.w().saturating_sub(width(text) as u16) / 2;
        self.put_within(x, y, text, self.w(), style);
    }

    /// Lines in the quiet tone, no further than `limit`; the row after them.
    pub fn quiet_lines(&mut self, x: u16, mut y: u16, limit: u16, lines: &[String]) -> u16 {
        let style = self.theme.text2();
        for line in lines {
            self.put_within(x, y, line, limit, style);
            y += 1;
        }
        y
    }

    pub fn spinner(&self) -> &'static str {
        let at = (self.tick / 100) as usize;
        if self.theme.utf8 { SPINNER[at % SPINNER.len()] } else { SPINNER_ASCII[at % SPINNER_ASCII.len()] }
    }

    pub fn mark(&mut self, x: u16, y: u16, mark: Mark) {
        let (text, style) = match mark {
            Mark::None => return,
            Mark::Ok => ("✓", self.theme.ok()),
            Mark::Fault => ("!", self.theme.fault()),
            Mark::Busy => (self.spinner(), self.theme.text2()),
        };
        self.put(x, y, text, style);
    }

    /// A state that ends before `end`: a word, and what may stand before it.
    pub fn state(&mut self, end: u16, y: u16, mark: Mark, word: &str) {
        let style = self.theme.text();
        let x = self.right(end, y, word, style);
        self.mark(x.saturating_sub(2), y, mark);
    }

    /// What is wrong: a `!` at `x`, and why, whole, over as many rows as it
    /// takes; the row after them.
    pub fn why(&mut self, x: u16, mut y: u16, limit: u16, why: &str) -> u16 {
        let style = self.theme.text();
        self.mark(x, y, Mark::Fault);
        for line in wrap(why, usize::from(limit.saturating_sub(x + 3))) {
            self.put_within(x + 3, y, &line, limit, style);
            y += 1;
        }
        y
    }

    // --------------------------------------------------------------- the parts

    /// The band of what is selected, over `rows` rows of a card or a column:
    /// a tone and a bar at its edge.
    pub fn band(&mut self, x: u16, w: u16, y: u16, rows: u16) {
        for y in y..(y + rows).min(self.h()) {
            if self.theme.painted() {
                for x in x..x + w {
                    self.paint(x, y, Tone::Control);
                }
            }
            let bar = if self.theme.utf8 { "▌" } else { ">" };
            let style = self.theme.strong();
            self.put_within(x, y, bar, x + 1, style);
        }
    }

    /// Draws `button`, `w` wide, its middle row at `y + 1`.
    pub fn button(&mut self, x: u16, y: u16, w: u16, button: &Button) {
        let painted = self.theme.painted();
        let second = if button.high && !button.quiet { Tone::High } else { Tone::Control };
        let filled = |at: u16| button.main && button.filled.is_none_or(|how| (f64::from(at) + 0.5) / f64::from(w.max(1)) < how);
        for at in 0..w {
            let tone = if filled(at) { Tone::Button } else { second };
            let inside = at > 0 && at + 1 < w;
            if painted {
                if inside {
                    self.half(x + at, y, false, tone);
                    self.half(x + at, y + 2, true, tone);
                }
                self.paint(x + at, y + 1, tone);
            } else if filled(at) {
                if inside && self.theme.utf8 {
                    self.half(x + at, y, false, tone);
                    self.half(x + at, y + 2, true, tone);
                }
                if let Some(cell) = self.buf.cell_mut((x + at, y + 1)) {
                    cell.set_style(Style::new().add_modifier(Modifier::REVERSED));
                }
            }
        }
        let key = if button.busy { self.spinner() } else { button.key };
        let after = if key.is_empty() { 0 } else { 2 + width(key) as u16 };
        let from = x + w.saturating_sub(width(button.label) as u16 + after) / 2;
        let (text, text2, on, on2) = (self.theme.text(), self.theme.text2(), self.theme.on(), self.theme.on2());
        let strong = Style::new().add_modifier(Modifier::BOLD);
        let end = self.put_within(from, y + 1, button.label, x + w, strong);
        if after > 0 {
            self.put_within(end + 2, y + 1, key, x + w, Style::new());
        }
        // Each letter by what is under it, half filled or not.
        for at in from..x + w {
            let label = at < end;
            let style = match (filled(at - x), label) {
                (true, true) => on,
                (true, false) => on2,
                (false, true) if button.quiet => text2,
                (false, false) if button.quiet || !button.high => text2,
                (false, _) => text,
            };
            if let Some(cell) = self.buf.cell_mut((at, y + 1)) {
                cell.set_style(style);
            }
        }
        if painted || w < 2 {
            return;
        }
        // With no tone to fill it, its two ends say it is a button.
        for (at, end) in [(0, "["), (w - 1, "]")] {
            if let Some(cell) = self.buf.cell_mut((x + at, y + 1)).filter(|cell| !filled(at) && cell.symbol() == " ") {
                cell.modifier = Modifier::empty();
                cell.set_symbol(end).set_style(if button.quiet { text2 } else { text });
            }
        }
    }

    /// Two of them side by side in `card`, as wide as they are asked to be
    /// where both fit; else as wide as their words need, or half of it each.
    pub fn buttons(&mut self, card: Card, y: u16, wide: (u16, u16), first: &Button, second: &Button) {
        let room = card.room() as u16;
        let needs = |button: &Button| (width(button.label) + width(button.key)) as u16 + 6;
        let half = room.saturating_sub(1) / 2;
        let wide = [wide, (needs(first), needs(second))].into_iter().find(|wide| wide.0 + 1 + wide.1 <= room).unwrap_or((half, half));
        let gap = if wide.0 + 2 + wide.1 <= room { 2 } else { 1 };
        self.button(card.left(), y, wide.0, first);
        self.button(card.left() + wide.0 + gap, y, wide.1, second);
    }

    /// ` key ` on a tone, then what it does; where that ended.
    pub fn keycap(&mut self, x: u16, y: u16, key: &str, verb: &str, chosen: bool) -> u16 {
        let style = if chosen && !self.theme.painted() { Style::new().add_modifier(Modifier::REVERSED) } else { self.cap(if chosen { Tone::High } else { Tone::Control }) };
        self.keycap_of(x, y, &format!(" {key} "), verb, style)
    }

    /// The same inside a card.
    pub fn keycap_on_card(&mut self, x: u16, y: u16, key: &str, verb: &str) -> u16 {
        let style = self.cap(Tone::High);
        self.keycap_of(x, y, &format!(" {key} "), verb, style)
    }

    /// The same five columns for any key, so a column of them lines up.
    pub fn keycap_row(&mut self, x: u16, y: u16, key: &str, verb: &str) {
        let style = self.cap(Tone::Control);
        self.keycap_of(x, y, &format!("{key:^5}"), verb, style);
    }

    fn cap(&self, tone: Tone) -> Style {
        self.theme.text().bg(self.theme.tone(tone))
    }

    fn keycap_of(&mut self, x: u16, y: u16, cap: &str, verb: &str, style: Style) -> u16 {
        // With no colour at all its verb is as plain as it is.
        let style = if self.theme.depth == Depth::None { style.add_modifier(Modifier::BOLD) } else { style };
        let edge = self.w();
        let end = self.put_within(x, y, cap, edge, style);
        let text2 = self.theme.text2();
        self.put_within(end + 1, y, verb, edge, text2)
    }

    /// Keycaps in the middle of a row, `chosen` the one Enter presses. The
    /// arrows go where the window's margins would; what else a key does is
    /// left out only where the window itself has no room for it, the last
    /// first, and `Esc`, the way out, after every other.
    pub fn keycaps(&mut self, y: u16, pairs: &[(&str, &str)], chosen: Option<usize>) {
        let long = |pairs: &[(&str, &str)]| pairs.iter().map(|(key, verb)| width(key) + width(verb) + 3).sum::<usize>() + pairs.len().saturating_sub(1) * 3;
        let mut pairs = pairs.to_vec();
        while long(&pairs) > usize::from(self.w().saturating_sub(2 * MARGIN)) && pairs.len() > 1 {
            match pairs.iter().position(|(key, _)| matches!(*key, "↑↓" | "←→")) {
                Some(arrows) => {
                    pairs.remove(arrows);
                }
                None if long(&pairs) > usize::from(self.w()) => {
                    let last = pairs.iter().rposition(|(key, _)| *key != "Esc").unwrap_or(pairs.len() - 1);
                    pairs.remove(last);
                }
                None => break,
            }
        }
        let mut x = self.w().saturating_sub(long(&pairs) as u16) / 2;
        for (at, (key, verb)) in pairs.iter().enumerate() {
            x = self.keycap(x, y, key, verb, chosen == Some(at)) + 3;
        }
    }

    pub fn footer(&mut self, pairs: &[(&str, &str)]) {
        self.keycaps(self.h().saturating_sub(1), pairs, None);
    }

    /// The top row: whose machine this is, and `right` at its end.
    pub fn bar(&mut self, host: &str, right: &str) {
        let (strong, text2, end) = (self.theme.strong(), self.theme.text2(), self.w().saturating_sub(MARGIN));
        self.small_mark(MARGIN, 0);
        // Where no mark is drawn, no room is left for one.
        let x = MARGIN + if self.theme.painted() { 2 } else { 0 };
        self.put(x, 0, "pill.dev", strong);
        self.put_within(x + 10, 0, host, end.saturating_sub(width(right) as u16 + 2), text2);
        self.right(end, 0, right, text2);
    }

    /// The capsule in one cell, or nothing where it cannot be drawn.
    pub fn small_mark(&mut self, x: u16, y: u16) {
        if self.theme.painted() {
            self.pixels(x, y, b'o', b'c');
        }
    }

    fn pixels(&mut self, x: u16, y: u16, upper: u8, lower: u8) {
        let (upper, lower) = (self.theme.pixel(upper), self.theme.pixel(lower));
        let Some(cell) = self.buf.cell_mut((x, y)) else { return };
        match (upper, lower) {
            (None, None) => {}
            // With no colour of ours to fill it, a whole cell is turned round.
            (Some(Color::Reset), Some(_)) => drop(cell.set_style(Style::new().add_modifier(Modifier::REVERSED))),
            (Some(upper), Some(lower)) if upper == lower => drop(cell.set_bg(upper)),
            (Some(upper), Some(lower)) => drop(cell.set_symbol("▀").set_fg(upper).set_bg(lower)),
            (Some(upper), None) => drop(cell.set_symbol("▀").set_fg(upper)),
            (None, Some(lower)) => drop(cell.set_symbol("▄").set_fg(lower)),
        }
    }

    /// The capsule, 8 by 6.
    pub fn capsule(&mut self, x: u16, y: u16) {
        if !self.theme.painted() {
            return;
        }
        let blinks = self.blinks;
        let pixel = |column: usize, row: usize| if blinks && EYES.contains(&(column, row)) { b'c' } else { CAPSULE[row][column] };
        for row in 0..6 {
            for column in 0..8 {
                self.pixels(x + column as u16, y + row as u16, pixel(column, row * 2), pixel(column, row * 2 + 1));
            }
        }
    }

    /// The capsule and `pill.dev`, in the middle, from row `y`: the word by
    /// itself where no capsule is drawn.
    pub fn lockup(&mut self, y: u16) {
        if !self.theme.utf8 {
            let strong = self.theme.strong();
            return self.centred(y + 3, "pill.dev", strong);
        }
        const WORD_WIDE: u16 = 46;
        let word = if self.theme.painted() {
            let x = self.w().saturating_sub(LOCKUP) / 2;
            self.capsule(x, y);
            x + LOCKUP - WORD_WIDE
        } else {
            self.w().saturating_sub(WORD_WIDE) / 2
        };
        for row in 0..6 {
            for column in 0..usize::from(WORD_WIDE) {
                self.pixels(word + column as u16, y + row as u16, WORD[row * 2][column], WORD[row * 2 + 1][column]);
            }
        }
    }

    /// The sides of a choice, one space round each: the chosen one is bold,
    /// and on the selected row has a tone of its own. Where they do not all
    /// fit it is shown alone, and how many more there are: none is ever cut.
    pub fn choice(&mut self, x: u16, y: u16, limit: u16, sides: &[&str], chosen: usize, selected: bool) {
        let all = sides.iter().map(|side| width(side) + 3).sum::<usize>().saturating_sub(3);
        let fits = all <= usize::from(limit.saturating_sub(x));
        let mut x = x - 1;
        for (at, side) in sides.iter().enumerate().filter(|(at, _)| fits || *at == chosen) {
            let style = match (at == chosen, selected) {
                (true, true) if self.theme.painted() => self.theme.strong().bg(self.theme.tone(Tone::High)),
                (true, true) => Style::new().add_modifier(Modifier::BOLD | Modifier::REVERSED),
                (true, false) => self.theme.strong(),
                (false, true) => self.theme.text(),
                (false, false) => self.theme.text2(),
            };
            x = self.put_within(x, y, &format!(" {side} "), limit + 1, style) + 1;
        }
        let more = format!("+{}", sides.len().saturating_sub(1));
        if !fits && x + width(&more) as u16 <= limit {
            let text2 = self.theme.text2();
            self.put_within(x, y, &more, limit, text2);
        }
    }

    /// A field being typed in, up to `limit`, its cursor always in sight.
    /// `band`: it is on the selected row's.
    pub fn field(&mut self, x: u16, y: u16, limit: u16, field: &Field, band: bool) {
        for at in x - 1..limit {
            self.paint(at, y, if band { Tone::High } else { Tone::Control });
        }
        let room = usize::from(limit.saturating_sub(x + 1));
        let before: String = field.text[..field.at].to_owned();
        let mut from = 0;
        while width(&before[from..]) > room {
            from += before[from..].chars().next().map_or(1, char::len_utf8);
        }
        let cursor = if self.theme.utf8 { "▏" } else { "_" };
        let (text, strong) = (self.theme.text(), self.theme.strong());
        let next = self.put_within(x, y, &before[from..], limit, text);
        self.put_within(next, y, cursor, limit, strong);
        let after = &field.text[field.at..];
        if !after.is_empty() {
            self.put_within(next + 1, y, after, limit, text);
        }
    }

    /// `link` from column 0 of row `y`, over the terminal's own wrapping:
    /// its cells are left alone. The row after it.
    pub fn link(&mut self, y: u16, link: &str) -> u16 {
        let rows = link_rows(link, self.w());
        for row in y..(y + rows).min(self.h()) {
            for x in 0..self.w() {
                if let Some(cell) = self.buf.cell_mut((x, row)) {
                    cell.set_diff_option(CellDiffOption::Skip);
                }
            }
        }
        self.beside.link = Some((y, link.to_owned()));
        y + rows
    }
}

/// How many rows a link takes at `w` columns.
pub fn link_rows(link: &str, w: u16) -> u16 {
    (width(link) as u16).div_ceil(w.max(1))
}

/// What a terminal with no UTF-8 is given for the few signs used here.
fn ascii(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '›' => '>',
            '✓' => '*',
            '·' => ',',
            '…' => '~',
            '↑' => '^',
            '↓' => 'v',
            '←' => '<',
            '→' => '>',
            '•' => '*',
            '’' => '\'',
            c if c.is_ascii() => c,
            _ => '?',
        })
        .collect()
}

/// A line of text being typed.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Field {
    pub text: String,
    /// Where the next letter goes, in bytes.
    pub at: usize,
}

impl Field {
    pub fn of(text: &str) -> Field {
        Field { text: text.to_owned(), at: text.len() }
    }

    fn insert(&mut self, text: &str) {
        const MOST: usize = 4096;
        // One line, whatever was pasted.
        let text: String = text.chars().filter(|c| !c.is_control()).collect();
        if self.text.len() + text.len() <= MOST {
            self.text.insert_str(self.at, &text);
            self.at += text.len();
        }
    }

    /// Whether it took the key.
    pub fn key(&mut self, key: &crate::keys::Key) -> bool {
        use crate::keys::Key;
        let before = |field: &Field| field.text[..field.at].chars().next_back().map_or(0, char::len_utf8);
        match key {
            Key::Char(c) => self.insert(c.encode_utf8(&mut [0; 4])),
            Key::Paste(text) => self.insert(text.trim()),
            Key::Backspace => {
                let long = before(self);
                self.at -= long;
                self.text.replace_range(self.at..self.at + long, "");
            }
            Key::Delete => {
                let long = self.text[self.at..].chars().next().map_or(0, char::len_utf8);
                self.text.replace_range(self.at..self.at + long, "");
            }
            Key::Left => self.at -= before(self),
            Key::Right => self.at += self.text[self.at..].chars().next().map_or(0, char::len_utf8),
            Key::Home => self.at = 0,
            Key::End => self.at = self.text.len(),
            Key::CtrlU => *self = Field::default(),
            _ => return false,
        }
        true
    }
}

/// Moves a selection by one, stopping at the ends.
pub fn step(at: usize, count: usize, down: bool) -> usize {
    if down { (at + 1).min(count.saturating_sub(1)) } else { at.saturating_sub(1) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::Key;
    use crate::theme::{tests::theme, Ground};

    #[test]
    fn a_field_takes_letters_in_the_middle_and_a_paste_as_one_line() {
        let mut field = Field::of("ab");
        field.key(&Key::Left);
        field.key(&Key::Char('é'));
        assert_eq!((field.text.as_str(), field.at), ("aéb", 3));
        field.key(&Key::Backspace);
        field.key(&Key::Delete);
        field.key(&Key::Paste(" x\r\ny\x1b[31m ".into()));
        assert_eq!(field.text, "axy[31m");
        assert!(!field.key(&Key::Enter));
        field.key(&Key::CtrlU);
        assert_eq!(field, Field::default());
    }

    #[test]
    fn little_room_takes_the_blank_rows_first_and_then_what_is_far_from_the_focus() {
        let pieces = [(false, 1), (true, 1), (false, 1), (true, 3)];
        assert_eq!(lay(&pieces, 20, 0), (vec![Some(0), Some(2), Some(3), Some(5)], 8));
        assert_eq!(lay(&pieces, 7, 0), (vec![Some(0), Some(2), Some(3), Some(4)], 7));
        assert_eq!(lay(&pieces, 6, 0), (vec![Some(0), Some(1), Some(2), Some(3)], 6));
        assert_eq!(lay(&pieces, 4, 0), (vec![Some(0), Some(1), Some(2), None], 4));
        assert_eq!(lay(&pieces, 4, 3), (vec![None, None, Some(0), Some(1)], 4), "the focus is in sight");
        assert_eq!(lay(&pieces, 0, 3).0, vec![None; 4]);
    }

    fn drawn(depth: Depth, w: u16, h: u16, draw: impl FnOnce(&mut Canvas)) -> Buffer {
        let theme = theme(depth, Ground::Dark);
        let mut buf = Buffer::empty(Rect::new(0, 0, w, h));
        let mut canvas = Canvas { buf: &mut buf, theme: &theme, tick: 0, blinks: false, beside: Beside::default(), still: None, window: (w, h) };
        canvas.ground();
        draw(&mut canvas);
        buf
    }

    /// The logo in cells is the logo in pixels, and orange is nowhere else.
    #[test]
    fn the_logo_is_drawn_pixel_for_pixel() {
        let buf = drawn(Depth::True, LOCKUP, 6, |c| c.lockup(0));
        let theme = theme(Depth::True, Ground::Dark);
        let ground = theme.tone(Tone::Ground);
        for row in 0..12 {
            for column in 0..usize::from(LOCKUP) {
                let letter = match column {
                    0..8 => CAPSULE[row][column],
                    12.. => WORD[row][column - 12],
                    _ => b'.',
                };
                let cell = &buf[(column as u16, row as u16 / 2)];
                let shown = match (cell.symbol(), row % 2) {
                    ("▀", 0) | ("▄", 1) => cell.fg,
                    _ => cell.bg,
                };
                assert_eq!(shown, theme.pixel(letter).unwrap_or(ground), "{column}, {row}");
            }
        }
        // With sixteen colours the word alone, in the middle by itself, in
        // the terminal's own.
        let buf = drawn(Depth::Sixteen, 80, 6, |c| c.lockup(0));
        let drawn_in = |x: u16| (0..6).any(|y| buf[(x, y)].symbol() != " " || !buf[(x, y)].modifier.is_empty());
        assert_eq!(((0..80).find(|x| drawn_in(*x)), (0..80).rfind(|x| drawn_in(*x))), (Some(17), Some(62)));
        assert!(buf.content.iter().all(|cell| cell.fg == Color::Reset && cell.bg == Color::Reset));
        assert!(buf.content.iter().any(|cell| cell.modifier.contains(Modifier::REVERSED)));
    }

    #[test]
    fn a_button_fills_from_the_left_and_is_a_capsule_without_colour_too() {
        let theme = theme(Depth::True, Ground::Dark);
        let button = Button { label: "Approve", key: "a", main: true, filled: Some(0.5), ..Button::default() };
        let buf = drawn(Depth::True, 20, 3, |c| c.button(0, 0, 20, &button));
        let tones: Vec<_> = (0..20).map(|x| buf[(x, 1)].bg).collect();
        assert!(tones[..10].iter().all(|t| *t == theme.tone(Tone::Button)) && tones[10..].iter().all(|t| *t == theme.tone(Tone::Control)));
        assert_eq!((buf[(0, 0)].symbol(), buf[(1, 0)].symbol(), buf[(18, 2)].symbol(), buf[(19, 2)].symbol()), (" ", "▄", "▀", " "));
        let whole = Button { filled: None, ..button };
        let buf = drawn(Depth::None, 20, 3, |c| c.button(0, 0, 20, &whole));
        assert!((0..20).all(|x| buf[(x, 1)].modifier.contains(Modifier::REVERSED)) && buf[(1, 0)].symbol() == "▄");
        // One that is not filled has its two ends said, and so has what is
        // not filled yet; quiet ones where there is nothing to do.
        let ends = |button: &Button, depth: Depth| {
            let buf = drawn(depth, 20, 3, |c| c.button(0, 0, 20, button));
            [0, 19].map(|x| (buf[(x, 1)].symbol().to_owned(), buf[(x, 1)].modifier))
        };
        let said = |by: Modifier| [("[".to_owned(), by), ("]".to_owned(), by)];
        let second = Button { label: "Deny", key: "d", ..Button::default() };
        assert_eq!(ends(&second, Depth::Sixteen), said(Modifier::empty()));
        assert_eq!(ends(&second, Depth::None), said(Modifier::empty()));
        assert_eq!(ends(&Button { quiet: true, ..second }, Depth::Sixteen), said(Modifier::DIM));
        assert_eq!(ends(&button, Depth::Sixteen).map(|(end, by)| (end, by.contains(Modifier::REVERSED))), [(" ".to_owned(), true), ("]".to_owned(), false)]);
        assert_eq!(ends(&second, Depth::True).map(|(end, _)| end), [" ", " "]);
    }

    /// On a card, what can be pressed stands out of it; what has nothing to
    /// do yet does not.
    #[test]
    fn a_second_button_on_a_card_is_high_and_its_key_is_read() {
        let theme = theme(Depth::True, Ground::Dark);
        let second = Button { label: "Deny", key: "d", high: true, ..Button::default() };
        let look = |button: &Button| {
            let buf = drawn(Depth::True, 20, 3, |c| c.button(0, 0, 20, button));
            let key = (0..20).rfind(|x| buf[(*x, 1)].symbol() == "d").unwrap();
            (buf[(1, 1)].bg, Some(buf[(key, 1)].fg))
        };
        assert_eq!(look(&second), (theme.tone(Tone::High), theme.text().fg));
        assert_eq!(look(&Button { quiet: true, ..second }), (theme.tone(Tone::Control), theme.text2().fg));
        let buf = drawn(Depth::True, 20, 1, |c| {
            c.keycap_on_card(0, 0, "l", "Log");
        });
        assert_eq!((buf[(1, 0)].bg, Some(buf[(1, 0)].fg)), (theme.tone(Tone::High), theme.text().fg));
        // With no colour at all a key is told from its verb by its weight.
        let buf = drawn(Depth::None, 20, 1, |c| {
            c.keycap(0, 0, "l", "Log", false);
        });
        assert!(buf[(1, 0)].modifier.contains(Modifier::BOLD) && !buf[(4, 0)].modifier.contains(Modifier::BOLD));
    }

    #[test]
    fn a_choice_with_no_room_for_all_says_how_many_more() {
        let row = |limit: u16| {
            let buf = drawn(Depth::True, 60, 1, |c| c.choice(1, 0, limit, &["pill.link", "Tailscale", "Your address", "This machine"], 0, true));
            (0..60).map(|x| buf[(x, 0)].symbol().to_owned()).collect::<String>().trim_end().to_owned()
        };
        assert_eq!(row(58), " pill.link   Tailscale   Your address   This machine");
        assert_eq!(row(40), " pill.link  +3");
        assert_eq!(row(12), " pill.link", "nothing is cut to say it");
    }

    #[test]
    fn a_footer_too_long_for_the_window_keeps_what_answers() {
        let pairs = [("a", "Approve"), ("d", "Deny"), ("Enter", "Pair a device"), ("↑↓", "Move"), ("q", "Quit")];
        let row = |w: u16| {
            let buf = drawn(Depth::True, w, 1, |c| c.footer(&pairs));
            (0..w).map(|x| buf[(x, 0)].symbol().to_owned()).collect::<String>()
        };
        assert!(row(80).contains("↑↓  Move") && row(80).contains("q  Quit"));
        // The arrows go before its margins do: 69 columns of it.
        assert!(row(75).contains("↑↓  Move") && row(75).starts_with("   ") && !row(74).contains("↑↓"), "{}", row(74));
        assert!(!row(68).contains("↑↓") && row(68).contains("q  Quit"), "{}", row(68));
        // The margins, before what a key does.
        assert!(row(58).contains("q  Quit") && !row(56).contains("q  Quit"), "{}", row(58));
        assert!(row(30).contains("a  Approve") && row(30).contains("d  Deny"), "{}", row(30));
    }
}
