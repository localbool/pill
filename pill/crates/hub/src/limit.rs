//! Attempts counted in memory, before anything is written.
//!
//! A small sliding window per key (a remote address, say): at most
//! `per_window` attempts in any `window`. What a guess at a token costs is
//! then one look at a map, not a write to the record. Kept in memory only:
//! a restart forgets it, which is fine for a limit meant to slow guessing.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How many keys are tracked at once. Past it, keys whose window has
/// passed are dropped, and then the one seen longest ago.
const KEYS: usize = 4096;

pub struct Attempts {
    per_window: usize,
    window: Duration,
    seen: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl Attempts {
    pub fn new(per_window: usize, window: Duration) -> Self {
        Self { per_window, window, seen: Mutex::new(HashMap::new()) }
    }

    /// Whether one more attempt for `key` is let through now. An attempt
    /// let through is counted; one turned away is not.
    pub fn allow(&self, key: &str) -> bool {
        self.allow_at(key, Instant::now())
    }

    fn allow_at(&self, key: &str, now: Instant) -> bool {
        let mut seen = self.seen.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let window = self.window;
        let fresh = |at: &Instant| now.saturating_duration_since(*at) < window;
        if !seen.contains_key(key) && seen.len() >= KEYS {
            seen.retain(|_, times| times.back().is_some_and(fresh));
            if seen.len() >= KEYS {
                let oldest = seen.iter().min_by_key(|(_, times)| times.back().copied()).map(|(key, _)| key.clone());
                if let Some(oldest) = oldest {
                    seen.remove(&oldest);
                }
            }
        }
        let times = seen.entry(key.to_owned()).or_default();
        while times.front().is_some_and(|at| !fresh(at)) {
            times.pop_front();
        }
        if times.len() >= self.per_window {
            return false;
        }
        times.push_back(now);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_let_through_so_many_times_in_a_window_and_again_after_it() {
        let limit = Attempts::new(3, Duration::from_secs(60));
        let start = Instant::now();
        for n in 0..3 {
            assert!(limit.allow_at("10.0.0.1", start + Duration::from_secs(n)), "attempt {n}");
        }
        assert!(!limit.allow_at("10.0.0.1", start + Duration::from_secs(10)), "the fourth in the window");
        assert!(limit.allow_at("10.0.0.2", start + Duration::from_secs(10)), "another key has its own window");
        // Turned away attempts are not counted: the first one leaves the
        // window a minute after it was made.
        assert!(!limit.allow_at("10.0.0.1", start + Duration::from_secs(59)));
        assert!(limit.allow_at("10.0.0.1", start + Duration::from_secs(60)));
        assert!(!limit.allow_at("10.0.0.1", start + Duration::from_secs(60)));
        assert!(limit.allow_at("10.0.0.1", start + Duration::from_secs(61)));
    }

    #[test]
    fn the_keys_tracked_are_bounded() {
        let limit = Attempts::new(1, Duration::from_secs(60));
        let start = Instant::now();
        for n in 0..(KEYS + 10) {
            assert!(limit.allow_at(&format!("k{n}"), start + Duration::from_millis(n as u64)));
        }
        assert!(limit.seen.lock().unwrap().len() <= KEYS);
        // The most recent keys are still held to their window.
        assert!(!limit.allow_at(&format!("k{}", KEYS + 9), start + Duration::from_secs(1)));
    }
}
