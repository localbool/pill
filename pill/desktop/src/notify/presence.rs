//! Whether the person is at Pill: the window in focus, and the screen neither
//! locked nor asleep. The page hears it as `pill://window-focus` and reads it
//! with `pill_window_is_focused`, both from this one state, so a page that
//! asks again after a reconnect hears what the events said.
//!
//! Each thing that can take the person away is its own source, so one
//! clearing (a screensaver going off) cannot hide another still on (logind's
//! lock). This is plain state: what the OS says is fed in by `notify::macos`
//! and `notify::linux`, and the window's focus by `notify::watch_focus`.

/// One thing that can take the person away from the screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(any(target_os = "linux", target_os = "macos")), allow(dead_code))]
pub enum Source {
    /// The screen's lock: logind's `LockedHint` (and `Lock`/`Unlock`) on
    /// Linux, `com.apple.screenIsLocked` on macOS.
    ScreenLock,
    /// `org.freedesktop.ScreenSaver` active.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    ScreenSaver,
    /// `org.gnome.ScreenSaver` active.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    GnomeScreenSaver,
    /// Another person's session in front (macOS fast user switching).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Session,
    /// The displays asleep.
    Displays,
    /// The machine going to sleep, until it wakes.
    System,
}

impl Source {
    fn bit(self) -> u8 {
        1 << (self as u8)
    }

    #[cfg(test)]
    fn sleeps(self) -> bool {
        matches!(self, Source::Displays | Source::System)
    }
}

#[derive(Debug, Default)]
pub struct PresenceState {
    window_focused: bool,
    /// Sources on, one bit each.
    away: u8,
    /// What the page was last told; `None` before anything was.
    last_emitted: Option<bool>,
}

impl PresenceState {
    #[cfg(test)]
    pub fn window_focused(&self) -> bool {
        self.window_focused
    }

    pub fn screen_locked(&self) -> bool {
        self.away & !SLEEPS != 0
    }

    pub fn screen_asleep(&self) -> bool {
        self.away & SLEEPS != 0
    }

    /// In front of the person: the window focused, the screen unlocked and awake.
    pub fn effective_focused(&self) -> bool {
        self.window_focused && !self.screen_locked() && !self.screen_asleep()
    }

    pub fn set_window_focused(&mut self, focused: bool) {
        self.window_focused = focused;
    }

    /// Sets one source. `true` when this brought the screen back (nothing
    /// keeps the person away any more): the window's focus is then worth
    /// reading again, since its events may have come while it was away.
    pub fn set(&mut self, source: Source, on: bool) -> bool {
        let was_away = self.away != 0;
        if on {
            self.away |= source.bit();
        } else {
            self.away &= !source.bit();
        }
        was_away && self.away == 0
    }

    /// What to tell the page, when it differs from what it was last told.
    pub fn take_change(&mut self) -> Option<bool> {
        let now = self.effective_focused();
        if self.last_emitted == Some(now) {
            return None;
        }
        self.last_emitted = Some(now);
        Some(now)
    }
}

const SLEEPS: u8 = (1 << Source::Displays as u8) | (1 << Source::System as u8);

/// What a macOS notification of this name says, from a table of the names
/// the observers were registered for.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn lookup(table: &[(String, Source, bool)], name: &str) -> Option<(Source, bool)> {
    table.iter().find(|(n, _, _)| n == name).map(|(_, source, on)| (*source, *on))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn focused() -> PresenceState {
        let mut p = PresenceState::default();
        p.set_window_focused(true);
        assert_eq!(p.take_change(), Some(true));
        p
    }

    #[test]
    fn sleep_sources_are_sleep_and_the_rest_locks() {
        let mut sleeps = 0;
        for source in [Source::ScreenLock, Source::ScreenSaver, Source::GnomeScreenSaver, Source::Session, Source::Displays, Source::System] {
            let mut p = PresenceState::default();
            p.set(source, true);
            assert_eq!(p.screen_asleep(), source.sleeps(), "{source:?}");
            assert_eq!(p.screen_locked(), !source.sleeps(), "{source:?}");
            sleeps += usize::from(source.sleeps());
        }
        assert_eq!(sleeps, 2);
    }

    #[test]
    fn focus_lock_and_unlock() {
        let mut p = focused();
        assert!(!p.set(Source::ScreenLock, true));
        assert_eq!(p.take_change(), Some(false));
        assert!(!p.effective_focused());
        // Told once.
        assert!(!p.set(Source::ScreenLock, true));
        assert_eq!(p.take_change(), None);
        assert!(p.set(Source::ScreenLock, false));
        assert_eq!(p.take_change(), Some(true));
        assert_eq!(p.take_change(), None);
    }

    #[test]
    fn the_first_word_is_always_told_and_repeats_are_not() {
        let mut p = PresenceState::default();
        assert_eq!(p.take_change(), Some(false));
        p.set_window_focused(false);
        assert_eq!(p.take_change(), None);
        p.set_window_focused(true);
        assert_eq!(p.take_change(), Some(true));
        p.set_window_focused(true);
        assert_eq!(p.take_change(), None);
    }

    #[test]
    fn waking_while_still_locked_stays_away() {
        let mut p = focused();
        p.set(Source::ScreenLock, true);
        p.set(Source::System, true);
        p.set(Source::Displays, true);
        assert_eq!(p.take_change(), Some(false));
        assert!(!p.set(Source::System, false));
        assert!(!p.set(Source::Displays, false));
        assert_eq!(p.take_change(), None);
        assert!(p.screen_locked() && !p.screen_asleep());
        assert!(p.set(Source::ScreenLock, false));
        assert_eq!(p.take_change(), Some(true));
    }

    #[test]
    fn unlocking_while_unfocused_stays_away() {
        let mut p = focused();
        p.set(Source::ScreenLock, true);
        assert_eq!(p.take_change(), Some(false));
        // Another app took focus while locked: the window's focus is read
        // again on the way back.
        let back = p.set(Source::ScreenLock, false);
        assert!(back);
        p.set_window_focused(false);
        assert_eq!(p.take_change(), None);
        assert!(!p.effective_focused());
        assert!(!p.window_focused());
    }

    #[test]
    fn one_source_clearing_does_not_unlock_another() {
        let mut p = focused();
        p.set(Source::ScreenLock, true);
        p.set(Source::GnomeScreenSaver, true);
        p.set(Source::ScreenSaver, true);
        assert_eq!(p.take_change(), Some(false));
        assert!(!p.set(Source::GnomeScreenSaver, false));
        assert!(!p.set(Source::ScreenSaver, false));
        assert_eq!(p.take_change(), None);
        assert!(p.set(Source::ScreenLock, false));
        assert_eq!(p.take_change(), Some(true));
        // A source going off that was never on brings nothing back.
        assert!(!p.set(Source::Session, false));
    }

    #[test]
    fn focus_changes_while_away_are_not_told() {
        let mut p = focused();
        p.set(Source::Displays, true);
        assert_eq!(p.take_change(), Some(false));
        p.set_window_focused(false);
        p.set_window_focused(true);
        assert_eq!(p.take_change(), None);
        p.set(Source::Displays, false);
        assert_eq!(p.take_change(), Some(true));
    }

    #[test]
    fn mac_names_are_looked_up() {
        let table = vec![("com.apple.screenIsLocked".to_string(), Source::ScreenLock, true), ("com.apple.screenIsUnlocked".to_string(), Source::ScreenLock, false)];
        assert_eq!(lookup(&table, "com.apple.screenIsLocked"), Some((Source::ScreenLock, true)));
        assert_eq!(lookup(&table, "com.apple.screenIsUnlocked"), Some((Source::ScreenLock, false)));
        assert_eq!(lookup(&table, "other"), None);
    }
}
