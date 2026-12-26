//! Mode: whether agents run on this machine.

use ratatui::style::Style;

use crate::app::{App, Done, Event, Job};
use crate::keys::Key;
use crate::ui::{Canvas, Mark, Row, Said, KEY, NAME};

pub struct Mode {
    selected: usize,
    /// How many agents run here: not told yet, or not to be told.
    agents: Option<Option<usize>>,
    switching: bool,
    failed: Option<String>,
}

const MODES: [(&str, &str); 2] = [("Hub + Node", "The node runs agents on this machine."), ("Hub only", "Agents run on other machines or in cloud sandboxes.")];

impl Mode {
    pub fn new(app: &mut App) -> Mode {
        app.jobs.push(Job::Agents);
        // On the other one: that is what a person comes here for.
        Mode { selected: usize::from(!app.hub_only()), agents: None, switching: false, failed: None }
    }

    pub fn on(&mut self, app: &mut App, event: &Event) {
        match event {
            Event::Done(Done::Agents(count)) => self.agents = Some(*count),
            Event::Done(Done::Mode(done)) => {
                self.switching = false;
                match done {
                    Ok(()) => app.go_home(),
                    Err(why) => self.failed = Some(why.clone()),
                }
            }
            Event::Key(_) if self.switching => {}
            Event::Key(key) => match key {
                Key::Up | Key::Left | Key::Char('k' | '1') => self.selected = 0,
                Key::Down | Key::Right | Key::Char('j' | '2') => self.selected = 1,
                Key::Char(' ') => self.selected = 1 - self.selected,
                Key::Enter if (self.selected == 1) == app.hub_only() => app.go_home(),
                Key::Enter => {
                    self.switching = true;
                    self.failed = None;
                    app.jobs.push(Job::Mode { only: self.selected == 1 });
                }
                Key::Esc => app.go_home(),
                _ => {}
            },
            _ => {}
        }
    }

    pub fn draw(&self, app: &App, c: &mut Canvas) {
        c.header("Mode", "");
        for (at, (name, value)) in MODES.iter().enumerate() {
            c.row(2 + at as u16, &Row { mark: Mark::Key(["1", "2"][at]), name, value, about: true, selected: at == self.selected, ..Row::default() });
        }
        let only = app.hub_only();
        let switches = (self.selected == 1) != only;
        if self.switching {
            c.said(NAME - 3, 5, &Said::Busy(String::new()));
            c.put(NAME, 5, "Restarting the hub", Style::new());
        } else if let Some(why) = &self.failed {
            c.mark(KEY, 5, Mark::Fault);
            c.why(NAME, 5, why);
        } else if switches && !only {
            if let Some(stops) = self.agents.and_then(will_stop) {
                c.put(NAME, 5, &stops, Style::new());
            }
        }
        if switches {
            c.footer(&[("Enter", if self.selected == 1 { "Switch to Hub only" } else { "Switch to Hub + Node" }), ("↑↓", "Move"), ("Esc", "Back")]);
        } else {
            c.footer(&[("Enter", "Keep"), ("↑↓", "Move"), ("Esc", "Back")]);
        }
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
