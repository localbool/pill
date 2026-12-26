//! The one row every screen is made of: a key, a name, a value, a state.
//! Columns, blank rows and one tone step; no border characters anywhere.

use ratatui::buffer::{Buffer, CellDiffOption};
use ratatui::style::{Modifier, Style};

use crate::text::{fit, width};
use crate::theme::Theme;

pub const SELECT: u16 = 1;
pub const KEY: u16 = 3;
pub const NAME: u16 = 6;
pub const VALUE: u16 = 22;
pub const STATE: u16 = 54;
/// How wide a line under a value may be at 80 columns.
pub const VALUES: usize = 56;

const SPINNER: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_ASCII: [&str; 4] = ["-", "\\", "|", "/"];

/// A state is a word, and what may stand before it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Said {
    Plain(String),
    Quiet(String),
    Ok(String),
    Fault(String),
    Busy(String),
}

/// What stands in the key's column.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mark {
    #[default]
    None,
    Key(&'static str),
    Ok,
    Fault,
    Busy,
}

#[derive(Default)]
pub struct Row<'a> {
    pub mark: Mark,
    pub name: &'a str,
    pub value: &'a str,
    pub said: Option<Said>,
    pub selected: bool,
    /// The one thing the screen is for: reversed while selected.
    pub primary: bool,
    /// Its value is a choice or a field, drawn on its own.
    pub own_value: bool,
    /// Its value says what the row is, not how it stands: quiet.
    pub about: bool,
    /// A list's heading.
    pub heading: bool,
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
    pub beside: Beside,
}

impl Canvas<'_> {
    pub fn w(&self) -> u16 {
        self.buf.area.width
    }

    pub fn h(&self) -> u16 {
        self.buf.area.height
    }

    /// The right edge of what is set in columns, at every size.
    fn frame(&self) -> u16 {
        self.w().min(80).saturating_sub(2)
    }

    fn edge(&self) -> u16 {
        self.w().saturating_sub(2)
    }

    /// Writes `text` from `x`, cut before `limit`; where it ended.
    pub fn put_within(&mut self, x: u16, y: u16, text: &str, limit: u16, style: Style) -> u16 {
        if y >= self.h() || x >= limit.min(self.w()) {
            return x;
        }
        let limit = limit.min(self.w());
        let text = if self.theme.utf8 { fit(text, usize::from(limit - x)) } else { ascii(&fit(text, usize::from(limit - x))) };
        self.buf.set_stringn(x, y, text, usize::from(limit - x), style).0
    }

    /// Up to the last column but one: the edge is for what is set against it.
    pub fn put(&mut self, x: u16, y: u16, text: &str, style: Style) -> u16 {
        self.put_within(x, y, text, self.w().saturating_sub(1), style)
    }

    pub fn quiet(&mut self, x: u16, y: u16, text: &str) -> u16 {
        let style = self.theme.text2();
        self.put(x, y, text, style)
    }

    pub fn right(&mut self, y: u16, text: &str, style: Style) {
        let x = self.frame().saturating_sub(width(text) as u16);
        self.put(x, y, text, style);
    }

    /// The capsule at `x`, or nothing where it cannot be drawn.
    pub fn capsule(&mut self, x: u16, y: u16) {
        if let Some(style) = self.theme.mark() {
            self.put(x, y, "▀", style);
        }
    }

    pub fn header(&mut self, title: &str, right: &str) {
        let (strong, text2) = (self.theme.strong(), self.theme.text2());
        self.capsule(KEY, 0);
        self.put(NAME, 0, "pill.dev", strong);
        self.put_within(VALUE, 0, title, self.frame().saturating_sub(width(right) as u16 + 2), strong);
        self.right(0, right, text2);
    }

    /// At most four `Key Verb` pairs on the last row.
    pub fn footer(&mut self, pairs: &[(&str, &str)]) {
        let text2 = self.theme.text2();
        let y = self.h().saturating_sub(1);
        let mut x = NAME;
        for (key, verb) in pairs {
            x = self.put(x, y, key, Style::new());
            x = self.put(x + 1, y, verb, text2) + 3;
        }
    }

    pub fn spinner(&self) -> &'static str {
        let at = (self.tick / 100) as usize;
        if self.theme.utf8 { SPINNER[at % SPINNER.len()] } else { SPINNER_ASCII[at % SPINNER_ASCII.len()] }
    }

    pub fn mark(&mut self, x: u16, y: u16, mark: Mark) {
        let (text, style) = match mark {
            Mark::None => return,
            Mark::Key(key) => (key, Style::new()),
            Mark::Ok => ("✓", self.theme.ok()),
            Mark::Fault => ("!", self.theme.fault()),
            Mark::Busy => (self.spinner(), self.theme.text2()),
        };
        self.put(x, y, text, style);
    }

    pub fn row(&mut self, y: u16, row: &Row) {
        if y >= self.h() {
            return;
        }
        if row.selected {
            self.band(SELECT, self.frame(), y);
            self.put(SELECT, y, "›", self.theme.strong());
        }
        self.mark(KEY, y, row.mark);
        let bold = if row.selected || row.primary || row.heading { self.theme.strong() } else { Style::new() };
        if row.selected && row.primary {
            let style = self.theme.primary().bg(ratatui::style::Color::Reset).add_modifier(Modifier::BOLD);
            self.put(NAME - 1, y, &format!(" {} ", row.name), style);
        } else {
            let limit = if row.value.is_empty() && !row.own_value { if row.said.is_some() { STATE - 1 } else { self.edge() } } else { VALUE - 1 };
            self.put_within(NAME, y, row.name, limit, bold);
        }
        if !row.own_value {
            let limit = if row.said.is_some() { STATE - 1 } else { self.edge() };
            let style = if (row.about || row.heading) && !row.selected { self.theme.text2() } else { Style::new() };
            self.put_within(VALUE, y, row.value, limit, style);
        }
        if let Some(said) = &row.said {
            // On the band the words are plain: the quiet and the red are not
            // read well there. The sign keeps its colour.
            match said {
                Said::Quiet(text) if row.selected => drop(self.put(STATE, y, text, Style::new())),
                Said::Fault(text) if row.selected => {
                    self.mark(STATE, y, Mark::Fault);
                    let strong = self.theme.strong();
                    self.put(STATE + 2, y, text, strong);
                }
                said => drop(self.said(STATE, y, said)),
            }
        }
    }

    /// The tone step from `from` up to `to`.
    pub fn band(&mut self, from: u16, to: u16, y: u16) {
        let step = self.theme.step();
        for x in from..to.min(self.w()) {
            if let Some(cell) = self.buf.cell_mut((x, y)) {
                cell.set_style(step);
            }
        }
    }

    pub fn said(&mut self, x: u16, y: u16, said: &Said) -> u16 {
        match said {
            Said::Plain(text) => self.put(x, y, text, Style::new()),
            Said::Quiet(text) => self.quiet(x, y, text),
            Said::Ok(text) => {
                self.mark(x, y, Mark::Ok);
                self.put(x + 2, y, text, Style::new())
            }
            Said::Fault(text) => {
                self.mark(x, y, Mark::Fault);
                let style = self.theme.fault();
                self.put(x + 2, y, text, style)
            }
            Said::Busy(text) => {
                self.mark(x, y, Mark::Busy);
                self.put(x + 2, y, text, Style::new())
            }
        }
    }

    /// The sides of a choice, the chosen one told by its tone (and, with no
    /// tone to give it, reversed).
    pub fn choice(&mut self, y: u16, sides: &[&str], chosen: usize) {
        let mut x = VALUE;
        for (at, side) in sides.iter().enumerate() {
            let style = if at == chosen { self.theme.chosen() } else { Style::new() };
            // Its word stays where the unselected row's value is.
            x = self.put(x - 1, y, &format!(" {side} "), style) + 3;
        }
    }

    /// A field being typed in, its end always in sight.
    pub fn field(&mut self, x: u16, y: u16, field: &Field) {
        let end = self.w().min(80).saturating_sub(2);
        let tone = self.theme.step2();
        for at in x..end.min(self.w()) {
            if let Some(cell) = self.buf.cell_mut((at, y)) {
                cell.set_style(tone);
            }
        }
        let room = usize::from(end.saturating_sub(x + 1));
        let before: String = field.text[..field.at].to_owned();
        let mut from = 0;
        while width(&before[from..]) > room {
            from += before[from..].chars().next().map_or(1, char::len_utf8);
        }
        let cursor = if self.theme.utf8 { "▏" } else { "_" };
        let next = self.put_within(x, y, &before[from..], end, Style::new());
        self.put_within(next, y, cursor, end, self.theme.strong());
        let after = &field.text[field.at..];
        if !after.is_empty() {
            self.put_within(next + 1, y, after, end, Style::new());
        }
    }

    /// Why something failed, whole, over as many rows as it takes; the row
    /// after them.
    pub fn why(&mut self, x: u16, mut y: u16, why: &str) -> u16 {
        for line in crate::text::wrap(why, usize::from(self.frame().saturating_sub(x))) {
            self.put(x, y, &line, Style::new());
            y += 1;
        }
        y
    }

    /// Lines under a value, in the quiet tone; the row after them.
    pub fn under(&mut self, x: u16, mut y: u16, lines: &[impl AsRef<str>]) -> u16 {
        for line in lines {
            self.quiet(x, y, line.as_ref());
            y += 1;
        }
        y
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
}
