//! How far a release's checks or its publication are, for the page to show.
//!
//! A [`Tracker`] is told what was seen (the files downloaded so far, a line
//! of `pill-release --progress`) and is asked at any time what to show: the
//! time gone, and how long nothing has moved, are of the moment it is asked,
//! whatever the program it follows is doing.

use std::collections::VecDeque;
use std::path::Path;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// What the speed is taken over.
const WINDOW: Duration = Duration::from_secs(8);
/// The least time a speed is told from.
const SETTLED: Duration = Duration::from_secs(1);
/// Counts closer together than this are kept as one, so that however often
/// they come, those of a [`WINDOW`] are few.
const SAMPLE: Duration = Duration::from_millis(100);
/// The most characters of a file's name that are kept to be shown.
const NAME: usize = 255;
/// Nothing moved for this long: stalled, for all that can be seen here.
pub const STALLED: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Draft,
    Live,
    Download,
    Notes,
    Verify,
    Upload,
}

impl Phase {
    pub fn label(self) -> &'static str {
        match self {
            Phase::Draft => "Checking draft",
            Phase::Live => "Reading live release",
            Phase::Download => "Downloading files",
            Phase::Notes => "Reading release notes",
            Phase::Verify => "Verifying files",
            Phase::Upload => "Uploading files",
        }
    }

    /// Whether it says how far it is, so that nothing moving means something.
    fn moves(self) -> bool {
        matches!(self, Phase::Download | Phase::Verify | Phase::Upload)
    }
}

/// The phases of a check, in order, and those of a publication.
const CHECK: [Phase; 5] = [Phase::Draft, Phase::Live, Phase::Download, Phase::Notes, Phase::Verify];
const PUBLISH: [Phase; 2] = [Phase::Verify, Phase::Upload];

/// What the page is told.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Progress {
    pub phase: Phase,
    pub label: &'static str,
    /// Which phase this is, from 1, and of how many.
    pub phase_index: usize,
    pub phase_total: usize,
    /// None while there is nothing to tell it from.
    pub percent: Option<u8>,
    pub files_done: Option<u64>,
    pub files_total: Option<u64>,
    pub bytes_done: Option<u64>,
    pub bytes_total: Option<u64>,
    pub rate_bps: Option<u64>,
    /// Of this phase.
    pub elapsed_secs: u64,
    pub eta_secs: Option<u64>,
    /// How long nothing has moved, once that is long.
    pub stalled_secs: Option<u64>,
    pub current_file: Option<String>,
}

/// What was seen at one moment.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Seen {
    pub files_done: Option<u64>,
    pub files_total: Option<u64>,
    pub bytes_done: Option<u64>,
    pub bytes_total: Option<u64>,
    pub current_file: Option<String>,
}

/// One phase, followed.
pub struct Tracker {
    phases: &'static [Phase],
    phase: Phase,
    began: Instant,
    seen: Seen,
    /// When a file or a byte was last seen done.
    moved: Instant,
    /// The bytes done each time they changed, back to [`WINDOW`] ago.
    samples: VecDeque<(Instant, u64)>,
    stalled: Duration,
}

impl Tracker {
    fn new(phases: &'static [Phase], phase: Phase, now: Instant) -> Tracker {
        Tracker { phases, phase, began: now, seen: Seen::default(), moved: now, samples: VecDeque::new(), stalled: STALLED }
    }

    /// A phase of a check, begun `now`.
    pub fn check(phase: Phase, now: Instant) -> Tracker {
        Tracker::new(&CHECK, phase, now)
    }

    /// A phase of a publication, begun `now`.
    pub fn publish(phase: Phase, now: Instant) -> Tracker {
        Tracker::new(&PUBLISH, phase, now)
    }

    /// Called stalled after another time than [`STALLED`].
    #[must_use]
    pub fn stalled_after(mut self, stalled: Duration) -> Tracker {
        self.stalled = stalled;
        self
    }

    pub fn see(&mut self, seen: Seen, now: Instant) {
        if (seen.files_done, seen.bytes_done) != (self.seen.files_done, self.seen.bytes_done) {
            self.moved = now;
        }
        if let Some(bytes) = seen.bytes_done {
            // The first count is where the speed is taken from: nothing, for
            // a phase that began with none.
            if self.samples.is_empty() {
                self.samples.push_back((self.began, 0));
            }
            // Where it began is left as it is.
            let began = self.samples.len() == 1;
            match self.samples.back_mut() {
                Some((_, last)) if *last == bytes => {}
                Some((at, last)) if !began && now.duration_since(*at) < SAMPLE => *last = bytes,
                _ => self.samples.push_back((now, bytes)),
            }
            // One from before the window stays: what there was as it began.
            while self.samples.get(1).is_some_and(|(at, _)| now.duration_since(*at) >= WINDOW) {
                self.samples.pop_front();
            }
        }
        self.seen = seen;
    }

    /// Takes a line of `pill-release --progress`: one of another phase of
    /// the same run begins that phase. One that is not understood is nothing.
    pub fn hear(&mut self, line: &str, now: Instant) {
        #[derive(Deserialize)]
        struct Event {
            phase: String,
            done: u64,
            total: u64,
            bytes: Option<u64>,
            total_bytes: Option<u64>,
            item: Option<String>,
        }
        let Ok(event) = serde_json::from_str::<Event>(line) else { return };
        let phase = match event.phase.as_str() {
            "verify" => Phase::Verify,
            "upload" => Phase::Upload,
            _ => return,
        };
        if !self.phases.contains(&phase) {
            return;
        }
        if phase != self.phase {
            *self = Tracker::new(self.phases, phase, now).stalled_after(self.stalled);
        }
        let current_file = event.item.map(|item| item.chars().take(NAME).collect());
        self.see(Seen { files_done: Some(event.done), files_total: Some(event.total), bytes_done: event.bytes, bytes_total: event.total_bytes, current_file }, now);
    }

    /// The bytes a second over the last [`WINDOW`], or since they were last
    /// counted when that is longer ago; None when there were none.
    fn rate(&self, now: Instant) -> Option<u64> {
        let (_, last) = self.samples.back()?;
        let (at, first) = self.samples.iter().rev().find(|(at, _)| now.duration_since(*at) >= WINDOW).or(self.samples.front())?;
        let over = now.duration_since(*at);
        let rate = (last.saturating_sub(*first) as f64 / over.as_secs_f64()) as u64;
        (over >= SETTLED && rate > 0).then_some(rate)
    }

    fn percent(&self) -> Option<u8> {
        let Seen { files_done, files_total, bytes_done, bytes_total, .. } = self.seen;
        let of = |done: Option<u64>, total: Option<u64>| Some((done?, total.filter(|total| *total > 0)?));
        // By bytes where they are known: files differ by a thousand times.
        let (done, total) = of(bytes_done, bytes_total).or(of(files_done, files_total))?;
        let percent = u8::try_from(u128::from(done.min(total)) * 100 / u128::from(total)).ok()?;
        // All of a download is there before its last file is moved, and all the
        // bytes of a publication are up before its last step is done.
        let ended = self.phase != Phase::Download && files_done >= files_total;
        Some(if ended { percent } else { percent.min(99) })
    }

    pub fn progress(&self, now: Instant) -> Progress {
        let Seen { files_done, files_total, bytes_done, bytes_total, ref current_file } = self.seen;
        let rate_bps = self.rate(now);
        let left = bytes_total.zip(bytes_done).map(|(total, done)| total.saturating_sub(done)).filter(|left| *left > 0);
        let still = now.duration_since(self.moved);
        Progress {
            phase: self.phase,
            label: self.phase.label(),
            phase_index: self.phases.iter().position(|phase| *phase == self.phase).map_or(1, |at| at + 1),
            phase_total: self.phases.len(),
            percent: self.percent(),
            files_done,
            files_total,
            bytes_done,
            bytes_total,
            rate_bps,
            elapsed_secs: now.duration_since(self.began).as_secs(),
            eta_secs: left.zip(rate_bps).map(|(left, rate)| left.div_ceil(rate)),
            stalled_secs: (self.phase.moves() && still >= self.stalled).then_some(still.as_secs()),
            current_file: current_file.clone(),
        }
    }
}

/// What of `files` (their names and sizes, as GitHub lists them) is there so
/// far: each comes in `parts`, and is moved to `dist` once whole.
pub fn downloaded(parts: &Path, dist: &Path, files: &[(&str, u64)]) -> Seen {
    let (mut done, mut bytes, mut total, mut current) = (0, 0u64, 0u64, None);
    for (name, size) in files {
        total = total.saturating_add(*size);
        // In this order: one moved in between is then seen in `dist`.
        let Some(len) = [parts, dist].iter().find_map(|folder| std::fs::symlink_metadata(folder.join(name)).ok().filter(|meta| meta.is_file())).map(|meta| meta.len()) else { continue };
        bytes = bytes.saturating_add(len.min(*size));
        if len >= *size {
            done += 1;
        } else if current.is_none() {
            // A few come at once: the first of them, so that the name shown
            // stays until its file is done.
            current = Some((*name).to_owned());
        }
    }
    Seen { files_done: Some(done), files_total: Some(files.len() as u64), bytes_done: Some(bytes), bytes_total: Some(total), current_file: current }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MB: u64 = 1_000_000;

    fn secs(n: u64) -> Duration {
        Duration::from_secs(n)
    }

    fn bytes(done: u64, total: u64) -> Seen {
        Seen { files_done: Some(0), files_total: Some(2), bytes_done: Some(done), bytes_total: Some(total), current_file: Some("a".into()) }
    }

    #[test]
    fn a_download_has_a_speed_of_its_last_seconds_and_a_time_left() {
        let t = Instant::now();
        let mut tracker = Tracker::check(Phase::Download, t);
        let said = tracker.progress(t);
        assert_eq!((said.phase_index, said.phase_total, said.label, said.percent, said.rate_bps, said.eta_secs), (3, 5, "Downloading files", None, None, None));
        // 10 MB a second for 20 seconds, of 1 GB.
        for half in 1..=40 {
            tracker.see(bytes(half * 5 * MB, 1000 * MB), t + Duration::from_millis(500) * u32::try_from(half).unwrap());
        }
        let said = tracker.progress(t + secs(20));
        assert_eq!((said.percent, said.rate_bps, said.eta_secs, said.elapsed_secs, said.stalled_secs), (Some(20), Some(10 * MB), Some(80), 20, None));
        // Then 1 MB a second: the speed is the last 8 seconds' alone.
        for n in 1..=8 {
            tracker.see(bytes((200 + n) * MB, 1000 * MB), t + secs(20 + n));
        }
        assert_eq!(tracker.progress(t + secs(28)).rate_bps, Some(MB));
        // Half a window with nothing: half the speed; a whole one: none.
        assert_eq!(tracker.progress(t + secs(32)).rate_bps, Some(MB / 2));
        let said = tracker.progress(t + secs(36));
        assert_eq!((said.rate_bps, said.eta_secs), (None, None));
    }

    #[test]
    fn no_speed_is_told_from_the_first_moment() {
        let t = Instant::now();
        let mut tracker = Tracker::check(Phase::Download, t);
        tracker.see(bytes(50 * MB, 100 * MB), t + Duration::from_millis(500));
        assert_eq!(tracker.progress(t + Duration::from_millis(500)).rate_bps, None);
        assert_eq!(tracker.progress(t + secs(1)).rate_bps, Some(50 * MB));
    }

    /// Counted once a minute, a speed is over that minute.
    #[test]
    fn a_speed_is_over_the_time_its_bytes_took() {
        let t = Instant::now();
        let mut tracker = Tracker::publish(Phase::Upload, t);
        tracker.see(bytes(480 * MB, 960 * MB), t + secs(60));
        let said = tracker.progress(t + secs(60));
        assert_eq!((said.rate_bps, said.eta_secs), (Some(8 * MB), Some(60)));
    }

    /// However often it is told, what is kept of a window is bounded, and the
    /// speed is the same.
    #[test]
    fn counts_that_come_often_are_kept_as_few() {
        let t = Instant::now();
        let mut tracker = Tracker::publish(Phase::Upload, t);
        for ms in 1..=20_000 {
            tracker.see(bytes(ms * 1000, 100 * MB), t + Duration::from_millis(ms));
            assert!(tracker.samples.len() <= 82, "{} after {ms} ms", tracker.samples.len());
        }
        let rate = tracker.progress(t + secs(20)).rate_bps.unwrap();
        assert!((980_000..=1_020_000).contains(&rate), "{rate}");
    }

    #[test]
    fn a_name_is_kept_no_longer_than_one_is() {
        let t = Instant::now();
        let mut tracker = Tracker::check(Phase::Verify, t);
        tracker.hear(&serde_json::json!({ "phase": "verify", "done": 0, "total": 1, "item": "é".repeat(5000) }).to_string(), t);
        assert_eq!(tracker.progress(t).current_file, Some("é".repeat(NAME)));
    }

    #[test]
    fn a_phase_where_nothing_moves_is_stalled_until_something_does() {
        let t = Instant::now();
        let mut tracker = Tracker::check(Phase::Download, t);
        tracker.see(bytes(5, 10), t + secs(1));
        // Seen again, and no further.
        tracker.see(bytes(5, 10), t + secs(20));
        assert_eq!(tracker.progress(t + secs(30)).stalled_secs, None);
        assert_eq!(tracker.progress(t + secs(31)).stalled_secs, Some(30));
        assert_eq!(tracker.progress(t + secs(46)).stalled_secs, Some(45));
        tracker.see(bytes(6, 10), t + secs(47));
        assert_eq!(tracker.progress(t + secs(48)).stalled_secs, None);
        // Files alone move it too, and the time it takes is the tracker's.
        let mut tracker = Tracker::publish(Phase::Verify, t).stalled_after(secs(2));
        assert_eq!(tracker.progress(t + secs(2)).stalled_secs, Some(2));
        tracker.hear(r#"{"phase":"verify","done":1,"total":3,"item":"b"}"#, t + secs(3));
        assert_eq!(tracker.progress(t + secs(4)).stalled_secs, None);
        tracker.hear(r#"{"phase":"upload","done":0,"total":3,"bytes":0,"total_bytes":9,"item":"b"}"#, t + secs(4));
        assert_eq!(tracker.progress(t + secs(6)).stalled_secs, Some(2), "kept from phase to phase");
        // One that never says how far it is is not known to be.
        for phase in [Phase::Draft, Phase::Live, Phase::Notes] {
            assert_eq!(Tracker::check(phase, t).progress(t + secs(999)).stalled_secs, None);
        }
    }

    #[test]
    fn a_publication_is_verified_then_uploaded() {
        let t = Instant::now();
        let mut tracker = Tracker::publish(Phase::Verify, t);
        tracker.hear(r#"{"phase":"verify","done":1,"total":4,"item":"Pill.dmg"}"#, t + secs(1));
        let said = tracker.progress(t + secs(2));
        assert_eq!((said.phase_index, said.phase_total, said.percent, said.files_done, said.files_total, said.bytes_done, said.current_file.as_deref()), (1, 2, Some(25), Some(1), Some(4), None, Some("Pill.dmg")));
        tracker.hear(r#"{"phase":"verify","done":4,"total":4,"item":"Pill.dmg"}"#, t + secs(3));
        assert_eq!(tracker.progress(t + secs(3)).percent, Some(100));
        tracker.hear(r#"{"phase":"upload","done":2,"total":9,"bytes":30,"total_bytes":120,"item":"Pill.dmg"}"#, t + secs(10));
        let said = tracker.progress(t + secs(12));
        assert_eq!((said.phase, said.phase_index, said.label, said.percent, said.elapsed_secs), (Phase::Upload, 2, "Uploading files", Some(25), 2));
        // Every byte is up, and the last step is not done.
        tracker.hear(r#"{"phase":"upload","done":8,"total":9,"bytes":120,"total_bytes":120,"item":"channels/stable.json"}"#, t + secs(13));
        assert_eq!(tracker.progress(t + secs(13)).percent, Some(99));
        tracker.hear(r#"{"phase":"upload","done":9,"total":9,"bytes":120,"total_bytes":120,"item":"channels/stable.json"}"#, t + secs(14));
        assert_eq!(tracker.progress(t + secs(14)).percent, Some(100));
    }

    #[test]
    fn a_line_that_is_not_understood_changes_nothing() {
        let t = Instant::now();
        let mut tracker = Tracker::check(Phase::Verify, t);
        tracker.hear(r#"{"phase":"verify","done":1,"total":4,"item":"a"}"#, t);
        let before = tracker.progress(t);
        for line in ["", "{", "[]", r#"{"phase":"verify"}"#, r#"{"phase":"dance","done":1,"total":2}"#, r#"{"phase":"verify","done":-1,"total":2}"#, r#"{"phase":"upload","done":1,"total":2}"#] {
            tracker.hear(line, t);
            assert_eq!(tracker.progress(t), before, "{line}");
        }
    }

    #[test]
    fn what_is_downloaded_is_what_is_in_the_two_folders() {
        let dir = std::env::temp_dir().join(format!("pill-release-sign-progress-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (parts, dist) = (dir.join("parts"), dir.join("dist"));
        let files = [("a", 4), ("b", 10), ("c", 6)];
        let look = || downloaded(&parts, &dist, &files);
        assert_eq!((look().bytes_done, look().bytes_total), (Some(0), Some(20)), "no folder yet");
        std::fs::create_dir_all(&parts).unwrap();
        std::fs::create_dir_all(&dist).unwrap();
        std::fs::write(dist.join("a"), "1234").unwrap();
        std::fs::write(parts.join("b"), "123").unwrap();
        std::fs::write(parts.join("c"), "1").unwrap();
        std::fs::write(dist.join("stranger"), "12345678").unwrap();
        assert_eq!(look(), Seen { files_done: Some(1), files_total: Some(3), bytes_done: Some(8), bytes_total: Some(20), current_file: Some("b".into()) });
        let t = Instant::now();
        let mut tracker = Tracker::check(Phase::Download, t);
        tracker.see(look(), t);
        assert_eq!(tracker.progress(t).percent, Some(40));
        // Begun again from nothing: less than there was.
        std::fs::remove_file(parts.join("b")).unwrap();
        tracker.see(look(), t + secs(2));
        let said = tracker.progress(t + secs(3));
        assert_eq!((said.percent, said.rate_bps, said.current_file.as_deref()), (Some(25), Some(5 / 3), Some("c")));
        // All of it there, more than all of one, and the last not yet moved.
        std::fs::write(dist.join("b"), "1234567890").unwrap();
        std::fs::write(parts.join("c"), "123456789").unwrap();
        tracker.see(look(), t + secs(4));
        let said = tracker.progress(t + secs(4));
        assert_eq!((said.files_done, said.bytes_done, said.percent, said.current_file), (Some(3), Some(20), Some(99), None));
        // Sizes no file has are no reason to stop.
        assert_eq!(downloaded(&parts, &dist, &[("x", u64::MAX), ("y", u64::MAX)]).bytes_total, Some(u64::MAX));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
