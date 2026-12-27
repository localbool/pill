//! Which threads are kept warm for a client.
//!
//! Without being asked, a client is sent the last screenful of the threads
//! its member is most likely to open next, and those are kept current:
//!
//! 1. every thread with an open ask (a workspace has one member, and every
//!    ask is theirs);
//! 2. every project's Hive, the thread its member talks to first there;
//! 3. the threads the member opened in the last day, on any device;
//! 4. the busiest threads a list shows of the project on screen: those at
//!    work, then those that last did something most recently. On Home, where
//!    no project is on screen, those of no project.
//!
//! The set is bounded. Each of the four has a share, taken in that order;
//! what a share leaves unused goes to the others, in the same order.
//!
//! "Opened in the last day" is known two ways. The feed remembers which
//! threads each member put on screen and when. And a member's `seen` rows
//! say which threads they have looked at and when (`at`). A row without a
//! time (written before the record kept one) is dated by when the feed saw
//! its revision pass; one from before the feed started counts as within the
//! day for the feed's first day and not after.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet, VecDeque};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use pill_proto::{Millis, MemberId, ProjectId, ProjectState, Revision, ThreadId, ThreadState};

use crate::mirror::Mirror;

/// The bounds of the warm set.
#[derive(Clone, Copy, Debug)]
pub struct Warmth {
    /// The most threads kept warm for one client.
    pub most: usize,
    /// The share of threads with an open ask for the member.
    pub asks: usize,
    /// The share of projects' Hive threads.
    pub hives: usize,
    /// The share of threads the member opened lately.
    pub opened: usize,
    /// The share of the busiest threads of the project on screen, or of
    /// Home.
    pub busiest: usize,
    /// How long ago "lately" reaches.
    pub lately: Duration,
}

impl Default for Warmth {
    fn default() -> Warmth {
        Warmth { most: 96, asks: 24, hives: 24, opened: 24, busiest: 24, lately: Duration::from_secs(24 * 60 * 60) }
    }
}

/// Which threads each member put on screen, and when.
#[derive(Default)]
pub(crate) struct Opened {
    by: HashMap<MemberId, HashMap<ThreadId, Instant>>,
}

impl Opened {
    pub(crate) fn note(&mut self, member: &MemberId, thread: &ThreadId, now: Instant) {
        self.by.entry(member.clone()).or_default().insert(thread.clone(), now);
    }

    /// Forgets what is older than `lately`.
    pub(crate) fn trim(&mut self, now: Instant, lately: Duration) {
        for opened in self.by.values_mut() {
            opened.retain(|_, at| now.duration_since(*at) < lately);
        }
        self.by.retain(|_, opened| !opened.is_empty());
    }

    fn of(&self, member: &MemberId) -> Vec<(ThreadId, Instant)> {
        let mut opened: Vec<(ThreadId, Instant)> =
            self.by.get(member).map(|opened| opened.iter().map(|(t, at)| (t.clone(), *at)).collect()).unwrap_or_default();
        opened.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        opened
    }
}

/// When the feed saw each revision pass.
pub(crate) struct Times {
    started: Instant,
    /// The revision the feed started at: anything at or before it cannot
    /// be dated.
    first: Revision,
    samples: VecDeque<(Revision, Instant)>,
    every: Duration,
}

impl Times {
    pub(crate) fn new(first: Revision, now: Instant) -> Times {
        Times { started: now, first, samples: VecDeque::new(), every: Duration::from_secs(60) }
    }

    /// Notes that the record is at `rev` now. Kept once a minute.
    pub(crate) fn note(&mut self, rev: Revision, now: Instant, lately: Duration) {
        if self.samples.back().is_some_and(|(_, at)| now.duration_since(*at) < self.every) {
            return;
        }
        self.samples.push_back((rev, now));
        while self.samples.len() > 2 && self.samples.front().is_some_and(|(_, at)| now.duration_since(*at) > lately * 2) {
            self.samples.pop_front();
        }
    }

    /// Whether `rev` was made within `lately` of `now`, as far as the feed
    /// can tell.
    pub(crate) fn lately(&self, rev: Revision, now: Instant, lately: Duration) -> bool {
        if rev <= self.first {
            return now.duration_since(self.started) < lately;
        }
        // The first time the feed saw this revision or a later one.
        match self.samples.iter().find(|(seen, _)| *seen >= rev) {
            Some((_, at)) => now.duration_since(*at) < lately,
            // Later than every sample: within the last minute.
            None => true,
        }
    }
}

/// The threads to keep warm for a member's client, most wanted first.
pub(crate) fn choose(
    mirror: &Mirror,
    member: &MemberId,
    on_screen: Option<&ProjectId>,
    opened: &Opened,
    times: &Times,
    now: Instant,
    warmth: &Warmth,
) -> Vec<ThreadId> {
    // 1. Threads with an open ask, the latest ask first.
    let mut asks: Vec<(Revision, &ThreadId)> = mirror
        .asks
        .values()
        .filter_map(|ask| ask.thread.as_ref().map(|thread| (ask.rev, thread)))
        .collect();
    asks.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(b.1)));
    let asks: Vec<ThreadId> = asks.into_iter().map(|(_, thread)| thread.clone()).collect();

    // 2. Hive threads: each project's latest discussion (by its last
    // activity, then the newest), the project on screen first, then in
    // the projects' own order.
    let mut latest: HashMap<&ProjectId, (&ThreadId, (Option<Millis>, Revision))> = HashMap::new();
    for (id, thread) in &mirror.threads {
        let Some(project) = thread.project.as_ref().filter(|_| thread.discussion && thread.state != ThreadState::Archived) else {
            continue;
        };
        let key = (thread.last_at, thread.created);
        let slot = latest.entry(project).or_insert((id, key));
        if key > slot.1 {
            *slot = (id, key);
        }
    }
    let mut hives: Vec<(bool, &pill_proto::Rank, &ProjectId, &ThreadId)> = mirror
        .projects
        .iter()
        .filter(|(_, project)| project.state != ProjectState::Archived)
        .filter_map(|(id, project)| latest.get(id).map(|(hive, _)| (Some(id) != on_screen, &project.rank, id, *hive)))
        .collect();
    hives.sort();
    let hives: Vec<ThreadId> = hives.into_iter().map(|(_, _, _, hive)| hive.clone()).collect();

    // 3. Opened lately: what the feed saw put on screen, then what the
    // member's `seen` rows say.
    let mut lately: Vec<ThreadId> = opened
        .of(member)
        .into_iter()
        .filter(|(_, at)| now.duration_since(*at) < warmth.lately)
        .map(|(thread, _)| thread)
        .collect();
    if let Some(seen) = mirror.seen.get(member) {
        // A row with its time is dated by it; one without, by when the feed
        // saw its revision pass.
        let wall = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        let day = warmth.lately.as_millis() as i64;
        let mut seen: Vec<(i64, Revision, &ThreadId)> = seen
            .iter()
            .filter(|(_, (rev, at))| if *at > 0 { wall - *at < day } else { times.lately(*rev, now, warmth.lately) })
            .map(|(thread, (rev, at))| (*at, *rev, thread))
            .collect();
        seen.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)).then_with(|| a.2.cmp(b.2)));
        lately.extend(seen.into_iter().map(|(_, _, thread)| thread.clone()));
    }

    // 4. The busiest threads of the project on screen, or of no project on
    // Home: those a list shows, which the member can go to.
    let mut there: Vec<(bool, Reverse<Millis>, &ThreadId)> = mirror
        .threads
        .iter()
        .filter(|(_, thread)| thread.project.as_ref() == on_screen && thread.listed && thread.state != ThreadState::Archived)
        .map(|(id, thread)| {
            let at_work = thread.state == ThreadState::Running || thread.holds_work;
            (!at_work, Reverse(thread.last_at.unwrap_or(Millis::MIN)), id)
        })
        .collect();
    there.sort();
    let busiest: Vec<ThreadId> = there.into_iter().map(|(_, _, id)| id.clone()).collect();

    let mut chosen = Vec::new();
    let mut taken: HashSet<ThreadId> = HashSet::new();
    let lists = [(&asks, warmth.asks), (&hives, warmth.hives), (&lately, warmth.opened), (&busiest, warmth.busiest)];
    // Each takes its share; then what is left over, in the same order.
    for pass in 0..2 {
        for (list, share) in &lists {
            let mut left = if pass == 0 { *share } else { usize::MAX };
            for thread in list.iter() {
                if chosen.len() >= warmth.most || left == 0 {
                    break;
                }
                // A thread that is gone, or archived, is not kept warm.
                if mirror.lives(thread) && taken.insert(thread.clone()) {
                    chosen.push(thread.clone());
                    left -= 1;
                }
            }
        }
    }
    chosen
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::TypedId;

    #[test]
    fn a_revision_is_dated_by_when_the_feed_saw_it_pass() {
        let start = Instant::now();
        let day = Duration::from_secs(24 * 60 * 60);
        let hour = Duration::from_secs(60 * 60);
        let mut times = Times::new(Revision(100), start);
        times.note(Revision(100), start, day);
        times.note(Revision(150), start + hour, day);
        times.note(Revision(200), start + 30 * hour, day);
        // Made before the feed started: within the day for its first day.
        assert!(times.lately(Revision(40), start + hour, day));
        assert!(!times.lately(Revision(40), start + 25 * hour, day));
        // Made in the feed's first hour.
        assert!(times.lately(Revision(120), start + 20 * hour, day));
        assert!(!times.lately(Revision(120), start + 26 * hour, day));
        // Made after its last note.
        assert!(times.lately(Revision(201), start + 31 * hour, day));
    }

    #[test]
    fn what_was_opened_is_forgotten_after_a_day() {
        let start = Instant::now();
        let day = Duration::from_secs(24 * 60 * 60);
        let member = MemberId::parse("mem_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap();
        let (a, b) = (
            ThreadId::parse("thr_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap(),
            ThreadId::parse("thr_01BX5ZZKBKACTAV9WEVGEMMVRZ").unwrap(),
        );
        let mut opened = Opened::default();
        opened.note(&member, &a, start);
        opened.note(&member, &b, start + Duration::from_secs(3_600));
        // The latest first.
        assert_eq!(opened.of(&member).into_iter().map(|(t, _)| t).collect::<Vec<_>>(), vec![b.clone(), a]);
        opened.trim(start + day + Duration::from_secs(60), day);
        assert_eq!(opened.of(&member).into_iter().map(|(t, _)| t).collect::<Vec<_>>(), vec![b]);
    }

    fn nth(n: u64) -> ThreadId {
        ThreadId::from_ulid(ulid::Ulid::from_parts(n, 1))
    }

    /// A thread: its number, its project, its state, when it last did
    /// something, and whether it is another thread's helper, which no list
    /// shows.
    type Made<'a> = (u64, Option<&'a ProjectId>, &'a str, Option<i64>, bool);

    fn copy_of(threads: &[Made<'_>]) -> Mirror {
        let origin = serde_json::json!({ "kind": "member", "member": "mem_01ARZ3NDEKTSV4RRFFQ69G5FAV" });
        let rows = threads
            .iter()
            .map(|(n, project, state, last_at, helper)| {
                let parent = helper.then(|| serde_json::json!({ "thread": nth(999), "as": "helper" }));
                let row = serde_json::json!({ "id": nth(*n), "project": project, "state": state, "origin": origin, "parent": parent, "last_at": last_at, "rev": n, "created_rev": n });
                pill_proto::AnyRow::from_json(pill_proto::RowKind::Thread, &row.to_string()).unwrap()
            })
            .collect();
        let mut mirror = Mirror::new(crate::Packing::default(), 100);
        mirror.load(rows, Revision(1_000));
        mirror
    }

    fn chosen(mirror: &Mirror, on_screen: Option<&ProjectId>, warmth: &Warmth) -> Vec<ThreadId> {
        let now = Instant::now();
        let member = MemberId::parse("mem_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap();
        choose(mirror, &member, on_screen, &Opened::default(), &Times::new(Revision(1_000), now), now, warmth)
    }

    #[test]
    fn on_home_the_busiest_threads_of_no_project_are_warm() {
        let project = ProjectId::parse("prj_01ARZ3NDEKTSV4RRFFQ69G5FAV").unwrap();
        let mirror = copy_of(&[
            (1, None, "asleep", Some(50), false),
            (2, None, "running", Some(10), false),
            (3, None, "asleep", None, false),
            (4, None, "archived", Some(90), false),
            (5, None, "warm", Some(70), false),
            (6, None, "running", Some(20), false),
            (7, None, "asleep", Some(50), false),
            (8, Some(&project), "running", Some(99), false),
            (9, None, "running", Some(95), true),
        ]);
        // Those running, then the latest, then by id; none archived, none
        // no list shows, and none of a project.
        assert_eq!(chosen(&mirror, None, &Warmth::default()), [6, 2, 5, 1, 7, 3].map(nth));
        let few = Warmth { most: 2, ..Warmth::default() };
        assert_eq!(chosen(&mirror, None, &few), [6, 2].map(nth));
    }

    #[test]
    fn in_a_project_the_threads_at_work_come_first_then_the_latest() {
        let [project, other] = ["prj_01ARZ3NDEKTSV4RRFFQ69G5FAV", "prj_01BX5ZZKBKACTAV9WEVGEMMVRZ"].map(|id| ProjectId::parse(id).unwrap());
        let mirror = copy_of(&[
            (1, Some(&project), "asleep", Some(80), false),
            (2, Some(&project), "asleep", Some(30), false),
            (3, Some(&project), "running", Some(40), false),
            (4, Some(&project), "asleep", Some(90), true),
            (5, Some(&project), "asleep", Some(85), false),
            (6, Some(&project), "archived", Some(99), false),
            (7, Some(&other), "running", Some(99), false),
            (8, None, "running", Some(99), false),
        ]);
        assert_eq!(chosen(&mirror, Some(&project), &Warmth::default()), [3, 5, 1, 2].map(nth));
    }

    #[test]
    fn as_it_comes_the_warm_set_leaves_every_kind_its_share() {
        let warmth = Warmth::default();
        assert_eq!((warmth.most, warmth.asks, warmth.hives, warmth.opened, warmth.busiest), (96, 24, 24, 24, 24));
        // Past the shares, what the others leave unused goes to the busiest.
        let threads: Vec<_> = (1..=200).map(|n| (n, None, "asleep", Some(n as i64), false)).collect();
        let warm = chosen(&copy_of(&threads), None, &warmth);
        assert_eq!(warm, (105..=200).rev().map(nth).collect::<Vec<_>>());
    }
}
