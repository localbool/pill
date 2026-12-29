//! The one card for all that stops or takes something away: asked first,
//! with `Cancel` chosen.

use crate::app::App;
use crate::keys::Key;
use crate::ui::{Button, Canvas};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Question {
    /// The other button is chosen, not `Cancel`.
    yes: bool,
}

impl Question {
    /// What a key answers, if it does.
    pub fn key(&mut self, key: &Key) -> Option<bool> {
        match key {
            Key::Left | Key::Up => self.yes = false,
            Key::Right | Key::Down => self.yes = true,
            Key::Tab | Key::Char(' ') => self.yes = !self.yes,
            Key::Char('y') => return Some(true),
            Key::Enter => return Some(self.yes),
            Key::Esc => return Some(false),
            _ => {}
        }
        None
    }

    pub fn draw(&self, app: &App, c: &mut Canvas, title: &str, lines: &[String], yes: &str) {
        app.bar(c);
        const WIDE: u16 = 60;
        let room = usize::from(WIDE.min(c.w().saturating_sub(2)).saturating_sub(6));
        let lines: Vec<String> = lines.iter().filter(|line| !line.is_empty()).flat_map(|line| crate::text::wrap(line, room)).collect();
        let (card, at) = c.panel(WIDE, &[(false, 1), (true, lines.len() as u16), (true, 3)], 2);
        let (strong, text) = (c.theme.strong(), c.theme.text());
        if let Some(y) = at[0] {
            c.put_within(card.left(), y, title, card.right(), strong);
        }
        if let Some(y) = at[1] {
            for (row, line) in lines.iter().enumerate() {
                c.put_within(card.left(), y + row as u16, line, card.right(), text);
            }
        }
        if let Some(y) = at[2] {
            let cancel = Button { label: "Cancel", key: if self.yes { "Esc" } else { "Enter" }, main: !self.yes, high: true, ..Button::default() };
            c.buttons(card, y, (22, 20), &cancel, &Button { label: yes, key: if self.yes { "Enter" } else { "y" }, main: self.yes, high: true, ..Button::default() });
        }
        c.footer(&[("←→", "Move"), ("Esc", "Back")]);
    }
}

/// What a hub started again costs the agents on its machine: nothing where
/// none run. One that can't be asked may have some, and is not passed over.
pub fn will_stop(agents: Option<usize>) -> Option<String> {
    match agents {
        Some(0) => None,
        Some(1) => Some("1 agent running here will stop.".into()),
        Some(n) => Some(format!("{n} agents running here will stop.")),
        None => Some("Any agents running here will stop.".into()),
    }
}
