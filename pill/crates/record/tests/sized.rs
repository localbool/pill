//! The record at the size the architecture names: ten thousand threads and
//! five thousand open items in one project, in a store on disk.
//!
//! It times what a hub does all day (file, claim, close, a report arriving)
//! one command per commit and many per commit, and the derived values a
//! client asks for (what waits behind an item, an outcome's counts, the
//! change feed). The times are printed, not asserted: run it with
//! `cargo test --test sized -- --nocapture` to read them. What is asserted
//! is that the answers are right at this size.
//!
//! It ends with the record's writer: commands handed in from outside, at
//! two thousand a second for a while and then ten thousand at once, each
//! group of them forced to disk before anyone is answered, while readers
//! on connections of their own keep asking for derived values.
//!
//! The items form the worst case for `behind`: every item but the first
//! waits on an earlier one, eight to each, so all 4,999 others wait behind
//! the first.

mod common;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::{GroupCommit, Groups, Pending, RecordStore, SqliteStore, Writer};

const THREADS: usize = 10_000;
const ITEMS: usize = 5_000;
/// How many of the items are filed one command per commit, and timed.
const FILED_ALONE: usize = 500;
const OUTCOMES: usize = 50;
const BATCH: usize = 500;
const FAN: usize = 8;
/// Readers that run while the writer commits in groups.
const READERS: usize = 4;
/// What a reader asks for, in turn.
const READS: [&str; 5] = [
    "read: the change feed, a hundred revisions behind",
    "read: outcome counts (one part)",
    "read: outcome counts (the top outcome)",
    "read: behind (one item)",
    "read: item status (one item)",
];

/// What handing a run of commands to the writer came to.
struct Handed {
    count: usize,
    took: Duration,
    /// From handing a command in until its answer, which comes when its
    /// group is on disk.
    answered: Vec<Duration>,
    events: usize,
    refused: usize,
    groups: Groups,
}

impl Handed {
    fn line(self, what: &str) -> String {
        let secs = self.took.as_secs_f64();
        let commits = self.groups.groups.max(1);
        let mut answered = self.answered;
        answered.sort();
        let n = answered.len();
        let at = |q: f64| answered[((n as f64 * q) as usize).min(n - 1)];
        format!(
            "{what:<46} {:>6} in {:>8.1?}: {:>7.0} commands/s {:>7.0} events/s; answered in p50 {:>8.1?} p99 {:>8.1?} max {:>8.1?}; {} commits, {:.0} in each, {} at most",
            self.count,
            self.took,
            self.count as f64 / secs,
            self.events as f64 / secs,
            at(0.50),
            at(0.99),
            answered[n - 1],
            commits,
            self.groups.commands as f64 / commits as f64,
            self.groups.largest,
        )
    }
}

/// Hands commands to the writer without waiting for each answer, so many
/// are under way at once, as they are when they come from many
/// connections. At `per_second` they are handed in at that pace; with none,
/// all at once.
fn hand_in(
    writer: &Writer,
    now: Millis,
    commands: Vec<Envelope>,
    per_second: Option<u32>,
) -> Handed {
    let count = commands.len();
    let before = writer.groups();
    let (handed, answers) = mpsc::channel::<(Instant, Pending)>();
    let (took, (answered, events, refused)) = thread::scope(|scope| {
        let collector = scope.spawn(move || {
            let mut answered = Vec::with_capacity(count);
            let (mut events, mut refused) = (0, 0);
            for (at, pending) in answers {
                match pending.wait() {
                    Ok(applied) => events += applied.events.len(),
                    Err(_) => refused += 1,
                }
                answered.push(at.elapsed());
            }
            (answered, events, refused)
        });
        let start = Instant::now();
        for (n, envelope) in commands.into_iter().enumerate() {
            if let Some(rate) = per_second {
                let due = start + Duration::from_secs_f64(n as f64 / rate as f64);
                loop {
                    let left = due.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    if left > Duration::from_micros(300) {
                        thread::sleep(left - Duration::from_micros(200));
                    } else {
                        std::hint::spin_loop();
                    }
                }
            }
            let at = Instant::now();
            handed
                .send((at, writer.submit(envelope, now)))
                .expect("the collector is there");
        }
        drop(handed);
        let collected = collector.join().expect("the collector ends");
        (start.elapsed(), collected)
    });
    let after = writer.groups();
    Handed {
        count,
        took,
        answered,
        events,
        refused,
        groups: Groups {
            groups: after.groups - before.groups,
            commands: after.commands - before.commands,
            largest: after.largest,
        },
    }
}

struct Times(Vec<Duration>);

impl Times {
    fn line(mut self, what: &str) -> String {
        self.0.sort();
        let n = self.0.len();
        let total: Duration = self.0.iter().sum();
        let at = |q: f64| self.0[((n as f64 * q) as usize).min(n - 1)];
        format!(
            "{what:<46} {n:>6} times  mean {:>9.1?}  p50 {:>9.1?}  p99 {:>9.1?}  max {:>9.1?}  {:>7.0}/s",
            total / n as u32,
            at(0.50),
            at(0.99),
            self.0[n - 1],
            n as f64 / total.as_secs_f64(),
        )
    }
}

fn timed<T>(run: impl FnOnce() -> T) -> (T, Duration) {
    let start = Instant::now();
    let out = run();
    (out, start.elapsed())
}

struct Sized {
    w: World,
}

impl Sized {
    /// Says a line as soon as its step is done, so a slow step shows where
    /// it is.
    fn say(&mut self, line: String) {
        println!("{line}");
    }

    /// Applies commands many per commit and says how fast that went.
    fn together(&mut self, what: &str, commands: Vec<(Actor, Command)>) -> Vec<Applied> {
        let count = commands.len();
        let envelopes: Vec<Envelope> = commands
            .into_iter()
            .map(|(actor, command)| self.w.envelope(actor, command))
            .collect();
        let mut applied = Vec::with_capacity(count);
        let mut events = 0;
        let start = Instant::now();
        for batch in envelopes.chunks(BATCH) {
            for result in self.w.store.apply_all(batch, self.w.now) {
                let result = result.unwrap_or_else(|refused| panic!("{what}: {refused}"));
                events += result.events.len();
                applied.push(result);
            }
        }
        let took = start.elapsed();
        self.say(format!(
            "{what:<46} {count:>6} in commits of {BATCH}: {took:>8.1?}  {:>7.0} commands/s  {:>7.0} events/s",
            count as f64 / took.as_secs_f64(),
            events as f64 / took.as_secs_f64(),
        ));
        applied
    }

    /// Applies commands one per commit and says how long each took.
    fn alone(&mut self, what: &str, commands: Vec<(Actor, Command)>) -> Vec<Applied> {
        let mut times = Vec::with_capacity(commands.len());
        let mut applied = Vec::with_capacity(commands.len());
        for (actor, command) in commands {
            let envelope = self.w.envelope(actor, command);
            let (result, took) = timed(|| self.w.store.apply(&envelope, self.w.now));
            times.push(took);
            applied.push(result.unwrap_or_else(|refused| panic!("{what}: {refused}")));
        }
        self.say(Times(times).line(what));
        applied
    }
}

fn filed(applied: &Applied) -> ItemId {
    match &applied.output {
        Output::Filed { item, .. } => item.clone(),
        other => panic!("filing gave {other:?}"),
    }
}

#[test]
fn the_record_at_ten_thousand_threads_and_five_thousand_open_items() {
    let dir = std::env::temp_dir().join(format!("pill-sized-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("a directory for the store");
    let path = dir.join("workspace.db");
    let mut s = Sized {
        w: World::with(SqliteStore::open(&path).expect("a store on disk opens")),
    };
    println!("\n--- the record at size ---");
    let member = s.w.member();

    // One project, a top outcome with fifty parts.
    let project = s.w.project("The annual conference");
    let top = s.w.outcome(&project, "The conference is held");
    let parts: Vec<OutcomeId> = (0..OUTCOMES)
        .map(|n| s.w.part(&project, Some(&top), &format!("Part {}", n + 1)))
        .collect();

    // Ten thousand threads.
    let commands = (0..THREADS)
        .map(|n| {
            (
                member.clone(),
                Command::ThreadCreate(new_thread(Some(&project), &format!("Thread {}", n + 1))),
            )
        })
        .collect();
    let threads: Vec<ThreadId> = s
        .together("thread.create", commands)
        .iter()
        .map(made::<ThreadId>)
        .collect();

    // Five thousand items, each about a thing of its own, each but the
    // first waiting on an earlier one. Most are filed many per commit; the
    // last five hundred one per commit.
    let file = |n: usize, items: &[ItemId]| {
        let mut file = item_under(&parts[n % OUTCOMES], &format!("Task {}", n + 1));
        file.things = vec![about(&format!("document {}", n + 1))];
        if n > 0 {
            file.waits_on = vec![waits_on_item(&items[(n - 1) / FAN])];
        }
        (member.clone(), Command::ItemFile(file))
    };
    let mut items: Vec<ItemId> = Vec::with_capacity(ITEMS);
    // An item waits on one filed before it, so each layer of the tree is
    // filed before the next.
    while items.len() < ITEMS - FILED_ALONE {
        let from = items.len();
        let to = (from * FAN + 1).clamp(from + 1, ITEMS - FILED_ALONE);
        let commands = (from..to).map(|n| file(n, &items)).collect();
        let what = format!("item.file (items {} to {})", from + 1, to);
        let applied = s.together(&what, commands);
        items.extend(applied.iter().map(filed));
    }
    let commands = (items.len()..ITEMS).map(|n| file(n, &items)).collect();
    let applied = s.alone("item.file", commands);
    items.extend(applied.iter().map(filed));
    assert_eq!(items.len(), ITEMS);

    // The size is what it says.
    let counts = s.w.store.outcome_counts(&top, s.w.now).unwrap();
    assert_eq!(counts.open as usize, ITEMS);
    // Besides them, the hidden check-ins the hub opened to place what was
    // filed: never more than a handful, the rest coalesced.
    let every_thread = s.w.store.all::<Thread>().unwrap();
    let check_ins = every_thread.iter().filter(|t| t.origin.is_hidden_hub()).count();
    assert_eq!(every_thread.len() - check_ins, THREADS);
    assert!(check_ins <= 3, "{check_ins} check-ins");
    s.say(format!(
        "the record now: {THREADS} threads, {} open items under {} outcomes, revision {}",
        counts.open,
        OUTCOMES + 1,
        s.w.store.revision().0
    ));

    // Claims: a thousand threads each claim an item.
    let commands = (0..1_000)
        .map(|n| {
            (
                World::agent(&threads[n]),
                Command::ItemClaim(ItemClaim {
                    item: items[ITEMS - 1 - n].clone(),
                    thread: Some(threads[n].clone()),
                    lease: 10 * MINUTE,
                }),
            )
        })
        .collect();
    s.alone("item.claim", commands);
    let commands = (0..1_000)
        .map(|n| {
            (
                World::agent(&threads[n]),
                Command::ItemRenew(ItemClaim {
                    item: items[ITEMS - 1 - n].clone(),
                    thread: Some(threads[n].clone()),
                    lease: 10 * MINUTE,
                }),
            )
        })
        .collect();
    s.alone("item.renew", commands);

    // What waits behind an item: the first has every other item behind it.
    let (behind, took) = timed(|| s.w.store.behind(&items[0]).unwrap());
    assert_eq!(behind.count as usize, ITEMS - 1);
    s.say(format!(
        "{:<46} {:>6} behind it: {took:>8.1?}",
        "behind (the first item)", behind.count
    ));
    let mut times = Vec::new();
    let mut total = 0u64;
    for n in (0..ITEMS).step_by(5) {
        let (behind, took) = timed(|| s.w.store.behind(&items[n]).unwrap());
        total += behind.count as u64;
        times.push(took);
    }
    s.say(Times(times).line("behind (every fifth item)"));
    assert!(total > 0);

    // An outcome's counts: the top one covers all five thousand.
    let mut times = Vec::new();
    for _ in 0..20 {
        let (counts, took) = timed(|| s.w.store.outcome_counts(&top, s.w.now).unwrap());
        assert_eq!(counts.open as usize, ITEMS);
        // The thousand that are claimed wait on another item; the rest
        // have nobody working on them.
        assert_eq!(counts.waiting, 1_000);
        assert_eq!(counts.stuck as usize, ITEMS - 1_000);
        assert_eq!(
            counts.you + counts.moving + counts.waiting + counts.stuck,
            counts.open
        );
        times.push(took);
    }
    s.say(Times(times).line("outcome counts (the top outcome, 5,000 items)"));
    let mut times = Vec::new();
    for part in &parts {
        let (counts, took) = timed(|| s.w.store.outcome_counts(part, s.w.now).unwrap());
        assert_eq!(counts.open as usize, ITEMS / OUTCOMES);
        times.push(took);
    }
    s.say(Times(times).line("outcome counts (one part, 100 items)"));

    // An item's status, for every item.
    let (stuck, took) = timed(|| {
        items
            .iter()
            .filter(|item| s.w.status(item) == Some(Status::Stuck))
            .count()
    });
    s.say(format!(
        "{:<46} {ITEMS:>6} items: {took:>8.1?} ({stuck} stuck)",
        "item status (every item)"
    ));

    // A client that has nothing reads the whole of what it always holds; a
    // client that is a hundred revisions behind reads what changed.
    let (changes, took) = timed(|| {
        SyncCollection::ALL
            .iter()
            .map(|c| s.w.store.changes_since(*c, Revision::ZERO).unwrap().len())
            .sum::<usize>()
    });
    s.say(format!(
        "{:<46} {changes:>6} rows: {took:>8.1?}",
        "the change feed, from nothing"
    ));
    let recent = Revision(s.w.store.revision().0 - 100);
    let (changes, took) = timed(|| {
        SyncCollection::ALL
            .iter()
            .map(|c| s.w.store.changes_since(*c, recent).unwrap().len())
            .sum::<usize>()
    });
    s.say(format!(
        "{:<46} {changes:>6} rows: {took:>8.1?}",
        "the change feed, a hundred revisions behind"
    ));

    // Reports arrive: a thing has a new version.
    let things: Vec<ThingId> =
        s.w.store
            .all::<Thing>()
            .unwrap()
            .into_iter()
            .map(|thing| thing.id)
            .collect();
    assert_eq!(things.len(), ITEMS);
    let report = |n: usize, version: &str| {
        (
            Actor::Hub,
            Command::ThingReport(ThingReport {
                thing: things[n].clone(),
                state: None,
                version: Some(version.into()),
                event: None,
                check: None,
            }),
        )
    };
    let commands = (0..1_000).map(|n| report(n, "v2")).collect();
    s.alone("thing.report", commands);
    let commands = (0..ITEMS).map(|n| report(n, "v3")).collect();
    s.together("thing.report", commands);

    // A mix, many per commit: the burst a busy hub sees.
    let commands = (0..10_000)
        .map(|n| match n % 4 {
            0 => (
                World::agent(&threads[n % 1_000]),
                Command::ItemRenew(ItemClaim {
                    item: items[ITEMS - 1 - n % 1_000].clone(),
                    thread: Some(threads[n % 1_000].clone()),
                    lease: 10 * MINUTE,
                }),
            ),
            1 => report(n % ITEMS, &format!("w{n}")),
            2 => (
                member.clone(),
                Command::ThreadRename(ThreadRename {
                    thread: threads[n % THREADS].clone(),
                    title: format!("Thread {n}, renamed"),
                }),
            ),
            _ => (
                Actor::Hub,
                Command::HubTurnWanted(TurnWanted {
                    thread: threads[5_000 + n % 5_000].clone(),
                    person_waiting: false,
                    move_up_only_if_queued: false,
                }),
            ),
        })
        .collect();
    s.together("a mix: renew, report, rename, a turn", commands);

    // The hub's tick, with a thousand claims held and nothing due, and
    // then with all of them lapsed.
    let (events, took) = timed(|| s.w.tick());
    assert!(events.is_empty());
    s.say(format!(
        "{:<46} {:>6} events: {took:>8.1?}",
        "tick (nothing due)",
        events.len()
    ));
    s.w.pass(11 * MINUTE);
    let (events, took) = timed(|| s.w.tick());
    assert_eq!(
        events_of(&events, EventKind::ItemLeaseLapsed).len(),
        1_000,
        "every lease lapsed"
    );
    s.say(format!(
        "{:<46} {:>6} events: {took:>8.1?}",
        "tick (a thousand leases lapse)",
        events.len()
    ));

    // Closing: a thousand items nothing waits on, then the items at the
    // top of the tree, each with eight waiting on it.
    let close = |n: usize| {
        (
            member.clone(),
            Command::ItemClose(ItemClose {
                retention_sources: Default::default(),
                item: items[n].clone(),
                proof: ProofOf::Manual {
                    note: "Done.".into(),
                },
                version: None,
                epoch: None,
                result: None,
                tags: Vec::new(),
            }),
        )
    };
    let commands = (ITEMS - 1_000..ITEMS).map(close).collect();
    s.alone("item.close (nothing waits on it)", commands);
    let commands = (0..500).map(close).collect();
    s.alone("item.close (eight wait on it)", commands);
    let counts = s.w.store.outcome_counts(&top, s.w.now).unwrap();
    assert_eq!(counts.open as usize, ITEMS - 1_500);
    assert_eq!(counts.closed, 1_500);
    // Nothing waits on a closed item any more.
    let waiting_on_closed = items[500..ITEMS - 1_000]
        .iter()
        .filter(|item| {
            let row = s.w.item(item);
            row.open_waits().next().is_some()
                && matches!(
                    &row.waits_on[0].on,
                    WaitOn::Item { item } if s.w.item(item).state == ItemState::Closed
                )
        })
        .count();
    assert_eq!(waiting_on_closed, 0);

    // Why filing costs more than a claim: the same command with and
    // without what it carries.
    let variants = [
        ("item.file: no thing, waits on nothing", false, false),
        ("item.file: about a new thing", true, false),
        ("item.file: waits on an item", false, true),
        ("item.file: about a new thing, waits on an item", true, true),
    ];
    for (what, thing, waits) in variants {
        let commands = (0..300)
            .map(|n| {
                let mut file = item_under(&parts[n % OUTCOMES], &format!("{what} {n}"));
                if thing {
                    file.things = vec![about(&format!("{what} document {n}"))];
                }
                if waits {
                    file.waits_on = vec![waits_on_item(&items[1_000 + n])];
                }
                (member.clone(), Command::ItemFile(file))
            })
            .collect();
        let applied = s.alone(what, commands);
        s.say(format!(
            "{:<46} {} events for each",
            "",
            applied[0].events.len()
        ));
    }

    // ------------------------------------------------------------------
    // The writer. Commands are handed in from outside; it gathers what
    // arrives for two milliseconds, commits the group, forces the commit
    // to disk, and only then answers. Readers run all the while on
    // connections of their own.
    let now = s.w.now;
    let World { store, .. } = s.w;
    let open_before = store.outcome_counts(&top, now).unwrap().open as usize;

    // The commands: a fifth each of filing, a report, a rename, a turn
    // starting or ending, and a claim or its renewal. Each is accepted in
    // the order given.
    let mut sent = 0usize;
    let mut filed_here = 0usize;
    let mut mix = |count: usize, filed_here: &mut usize| -> Vec<Envelope> {
        (0..count)
            .map(|_| {
                let n = sent;
                sent += 1;
                let j = n / 5;
                let (actor, command) = match n % 5 {
                    0 => {
                        *filed_here += 1;
                        let mut file =
                            item_under(&parts[j % OUTCOMES], &format!("Later task {}", j + 1));
                        file.things = vec![about(&format!("later document {}", j + 1))];
                        (member.clone(), Command::ItemFile(file))
                    }
                    1 => report(j % ITEMS, &format!("g{j}")),
                    2 => (
                        member.clone(),
                        Command::ThreadRename(ThreadRename {
                            thread: threads[j % THREADS].clone(),
                            title: format!("Thread {j}, renamed again"),
                        }),
                    ),
                    3 => {
                        let thread = threads[1_000 + j % 2_000].clone();
                        let command = if (j / 2_000).is_multiple_of(2) {
                            Command::HubTurnWanted(TurnWanted {
                                thread,
                                person_waiting: false,
                                move_up_only_if_queued: false,
                            })
                        } else {
                            Command::HubTurnEnded(OnThread { thread })
                        };
                        (Actor::Hub, command)
                    }
                    _ => {
                        let slot = j % 3_500;
                        let claim = ItemClaim {
                            item: items[500 + slot].clone(),
                            thread: Some(threads[slot % 1_000].clone()),
                            lease: 10 * MINUTE,
                        };
                        let command = if j < 3_500 {
                            Command::ItemClaim(claim)
                        } else {
                            Command::ItemRenew(claim)
                        };
                        (World::agent(&threads[slot % 1_000]), command)
                    }
                };
                Envelope::new(format!("g{n}"), actor, command)
            })
            .collect()
    };

    // What a reader does until it is told to stop: each read is one state
    // of the record, whatever the writer commits meanwhile.
    let read_until = |stop: &AtomicBool, reader_no: usize| -> Vec<(usize, Duration)> {
        let reader = SqliteStore::open_reader(&path).expect("a reader opens beside the writer");
        let mut times = Vec::new();
        let mut last = Revision::ZERO;
        let mut k = reader_no * 7;
        while !stop.load(Ordering::Relaxed) {
            let which = k % READS.len();
            let (_, took) = timed(|| {
                reader
                    .snapshot(|r| match which {
                        0 => {
                            let now_at = r.revision();
                            assert!(now_at >= last, "a reader never goes back");
                            last = now_at;
                            let since = Revision(now_at.0.saturating_sub(100));
                            for collection in SyncCollection::ALL {
                                r.changes_since(collection, since).unwrap();
                            }
                        }
                        1 | 2 => {
                            let outcome = if which == 1 {
                                &parts[k % OUTCOMES]
                            } else {
                                &top
                            };
                            let counts = r.outcome_counts(outcome, now).unwrap();
                            assert_eq!(
                                counts.you + counts.moving + counts.waiting + counts.stuck,
                                counts.open,
                                "an outcome's counts are of one state of the record"
                            );
                        }
                        3 => {
                            r.behind(&items[2_000 + k % 1_000]).unwrap();
                        }
                        _ => {
                            r.item_status(&items[500 + k % 3_500], now).unwrap();
                        }
                    })
                    .expect("a snapshot read");
            });
            times.push((which, took));
            k += 1;
            // A client does not read without rest.
            thread::sleep(Duration::from_millis(2));
        }
        times
    };
    let said = |times: Vec<Vec<(usize, Duration)>>, when: &str| {
        for (which, what) in READS.iter().enumerate() {
            let of_kind: Vec<Duration> = times
                .iter()
                .flatten()
                .filter(|(kind, _)| *kind == which)
                .map(|(_, took)| *took)
                .collect();
            println!("{}", Times(of_kind).line(&format!("{what}, {when}")));
        }
    };

    let wal = || {
        let mut name = path.clone().into_os_string();
        name.push("-wal");
        std::fs::metadata(name).map(|m| m.len()).unwrap_or(0) as f64 / 1_048_576.0
    };
    println!(
        "the writer and {READERS} readers, on {} processors",
        thread::available_parallelism().map_or(0, |n| n.get())
    );
    let accepted = |handed: Handed, what: &str| {
        assert_eq!(handed.refused, 0, "{what}: every command is accepted");
        println!("{}", handed.line(what));
    };
    let files = |from: usize, count: usize| -> Vec<Envelope> {
        (from..from + count)
            .map(|n| {
                let mut file = item_under(&parts[n % OUTCOMES], &format!("Burst task {}", n + 1));
                file.things = vec![about(&format!("burst document {}", n + 1))];
                Envelope::new(format!("f{n}"), member.clone(), Command::ItemFile(file))
            })
            .collect()
    };

    // The writer with nobody reading: each group forced to disk, then one
    // command to a commit (what a group saves), then groups that are not
    // forced (what the forced write costs).
    let writer = Writer::start(store, GroupCommit::default()).expect("the writer starts");
    let commands = mix(10_000, &mut filed_here);
    accepted(
        hand_in(&writer, now, commands, Some(2_000)),
        "alone: the mix at 2,000 a second, forced",
    );
    let commands = mix(10_000, &mut filed_here);
    accepted(
        hand_in(&writer, now, commands, None),
        "alone: the mix, 10,000 at once, forced",
    );
    filed_here += 5_000;
    accepted(
        hand_in(&writer, now, files(0, 5_000), None),
        "alone: item.file, 5,000 at once, forced",
    );
    let store = writer.stop().expect("the writer gives the store back");
    assert!(store.writes_forced().unwrap());
    let one_each = GroupCommit {
        gather: Duration::ZERO,
        at_most: 1,
        ..GroupCommit::default()
    };
    let writer = Writer::start(store, one_each).expect("the writer starts");
    // For three seconds at most: a forced write for each command is slow
    // on some disks.
    let started = Instant::now();
    let mut times = Vec::new();
    while times.len() < 2_000 && started.elapsed() < Duration::from_secs(3) {
        let envelope = mix(1, &mut filed_here).remove(0);
        let (result, took) = timed(|| writer.apply(envelope, now));
        result.expect("accepted");
        times.push(took);
    }
    println!(
        "{}",
        Times(times).line("alone: the mix, one to a commit, forced")
    );
    let store = writer.stop().expect("the writer gives the store back");
    let unforced = GroupCommit {
        forced: false,
        ..GroupCommit::default()
    };
    let writer = Writer::start(store, unforced).expect("the writer starts");
    let commands = mix(10_000, &mut filed_here);
    accepted(
        hand_in(&writer, now, commands, None),
        "alone: the mix, 10,000 at once, not forced",
    );
    let store = writer.stop().expect("the writer gives the store back");
    println!(
        "the log beside the store after the writer alone: {:.1} MB",
        wal()
    );

    // Readers with nothing being written, to compare.
    let stop = AtomicBool::new(false);
    let alone = thread::scope(|scope| {
        let readers: Vec<_> = (0..READERS)
            .map(|n| {
                let (stop, read_until) = (&stop, &read_until);
                scope.spawn(move || read_until(stop, n))
            })
            .collect();
        thread::sleep(Duration::from_secs(2));
        stop.store(true, Ordering::Relaxed);
        readers
            .into_iter()
            .map(|reader| reader.join().expect("a reader ends"))
            .collect::<Vec<_>>()
    });
    said(alone, "nothing written");

    // The writer with the readers running, each group forced to disk.
    let stop = AtomicBool::new(false);
    let (store, while_writing) = thread::scope(|scope| {
        let readers: Vec<_> = (0..READERS)
            .map(|n| {
                let (stop, read_until) = (&stop, &read_until);
                scope.spawn(move || read_until(stop, n))
            })
            .collect();
        let writer = Writer::start(store, GroupCommit::default()).expect("the writer starts");
        let commands = mix(10_000, &mut filed_here);
        accepted(
            hand_in(&writer, now, commands, Some(2_000)),
            "with readers: the mix at 2,000 a second, forced",
        );
        let commands = mix(10_000, &mut filed_here);
        accepted(
            hand_in(&writer, now, commands, None),
            "with readers: the mix, 10,000 at once, forced",
        );
        filed_here += 5_000;
        accepted(
            hand_in(&writer, now, files(5_000, 5_000), None),
            "with readers: item.file, 5,000 at once, forced",
        );
        let store = writer.stop().expect("the writer gives the store back");
        stop.store(true, Ordering::Relaxed);
        let times: Vec<_> = readers
            .into_iter()
            .map(|reader| reader.join().expect("a reader ends"))
            .collect();
        (store, times)
    });
    said(while_writing, "while the writer ran");
    println!(
        "the log beside the store after the readers: {:.1} MB",
        wal()
    );

    // Everything handed in is in the record.
    let counts = store.outcome_counts(&top, now).unwrap();
    assert_eq!(counts.open as usize, open_before + filed_here);

    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    println!(
        "the store on disk: {:.1} MB at revision {}, {} events in the history",
        size as f64 / 1_048_576.0,
        store.revision().0,
        store.events_since(Revision::ZERO).unwrap().len(),
    );

    println!("--- end ---\n");
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}
