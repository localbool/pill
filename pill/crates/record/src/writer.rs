//! A writer that commits in groups.
//!
//! The record has one writer. Many callers want a command applied, and none
//! may act on the answer before the command is on disk. Forcing each
//! command to disk on its own costs a disk write for each. The writer here
//! takes the first command that arrives, gathers what else arrives for a few
//! milliseconds, applies them all under one commit, forces that commit to
//! disk once, and then answers every caller in the group. Nobody is
//! answered before their command is durable, and a command that is refused
//! undoes only itself.
//!
//! The writer owns the store on a thread of its own. Reads go through other
//! connections ([`SqliteStore::open_reader`]) and are not held up by it.
//!
//! The log beside the store's file is kept small by a [`LogKeeper`], on a
//! thread and a connection of its own: a reader that pins the log never
//! holds up a commit.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use pill_proto::*;

use rusqlite::{Connection, OpenFlags};

use crate::store::{checkpoint_on, Checkpoint, Checkpointed, RecordStore, SqliteStore, StoreError};

/// How the writer gathers commands into a commit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GroupCommit {
    /// How long it waits for more commands after the first of a group
    /// arrives. Zero: it takes only what is already waiting.
    pub gather: Duration,
    /// The most commands in one group.
    pub at_most: usize,
    /// Whether each group is forced to disk before its callers are
    /// answered.
    pub forced: bool,
    /// The size, in bytes, past which the log beside the store's file is
    /// folded back and emptied, beside the writer ([`LogKeeper`]). Zero:
    /// never. Without this the log grows for as long as some reader is
    /// always in the middle of a read.
    pub empty_log_over: u64,
}

impl Default for GroupCommit {
    fn default() -> Self {
        GroupCommit {
            gather: Duration::from_millis(2),
            at_most: 1_000,
            forced: true,
            empty_log_over: 64 * 1024 * 1024,
        }
    }
}

/// What the writer has committed so far.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Groups {
    /// How many commits.
    pub groups: u64,
    /// How many commands in them.
    pub commands: u64,
    /// The most commands in one commit.
    pub largest: usize,
}

#[allow(clippy::large_enum_variant)]
enum Job {
    Apply {
        command: Envelope,
        now: Millis,
        answer: Sender<Result<Applied, Rejected>>,
    },
    Tick {
        now: Millis,
        answer: Sender<Result<Vec<Event>, StoreError>>,
    },
    Groups {
        answer: Sender<Groups>,
    },
    Stop,
}

/// A command handed to the writer and not yet answered.
pub struct Pending(Receiver<Result<Applied, Rejected>>);

fn stopped<T>() -> Result<T, Rejected> {
    Err(Rejected::Failed {
        error: "the record's writer has stopped".into(),
    })
}

impl Pending {
    /// Waits until the command's group is committed, and gives its answer.
    pub fn wait(self) -> Result<Applied, Rejected> {
        match self.0.recv() {
            Ok(answer) => answer,
            Err(_) => stopped(),
        }
    }
}

/// The record's one writer, committing in groups. Any thread may hand it
/// commands.
pub struct Writer {
    jobs: Sender<Job>,
    thread: Option<JoinHandle<SqliteStore>>,
}

impl Writer {
    /// Starts the writer on a thread of its own, which takes the store.
    pub fn start(store: SqliteStore, how: GroupCommit) -> Result<Writer, StoreError> {
        store.force_writes(how.forced)?;
        let (jobs, inbox) = mpsc::channel();
        let thread = thread::Builder::new()
            .name("record-writer".into())
            .spawn(move || run(store, how, inbox))
            .map_err(|error| StoreError::Other(format!("the writer did not start: {error}")))?;
        Ok(Writer {
            jobs,
            thread: Some(thread),
        })
    }

    /// Hands a command to the writer and returns at once. The answer comes
    /// when the command's group is committed.
    pub fn submit(&self, command: Envelope, now: Millis) -> Pending {
        let (answer, pending) = mpsc::channel();
        // If the writer is gone the answer's sender is dropped with the
        // job, and waiting says so.
        let _ = self.jobs.send(Job::Apply {
            command,
            now,
            answer,
        });
        Pending(pending)
    }

    /// Applies a command and waits until it is committed.
    pub fn apply(&self, command: Envelope, now: Millis) -> Result<Applied, Rejected> {
        self.submit(command, now).wait()
    }

    /// The hub's tick, in its turn between groups.
    pub fn tick(&self, now: Millis) -> Result<Vec<Event>, StoreError> {
        let (answer, pending) = mpsc::channel();
        let gone = || StoreError::Other("the record's writer has stopped".into());
        self.jobs
            .send(Job::Tick { now, answer })
            .map_err(|_| gone())?;
        pending.recv().map_err(|_| gone())?
    }

    /// What it has committed so far.
    pub fn groups(&self) -> Groups {
        let (answer, pending) = mpsc::channel();
        let _ = self.jobs.send(Job::Groups { answer });
        pending.recv().unwrap_or_default()
    }

    /// Stops the writer once what it was handed is committed, and gives the
    /// store back.
    pub fn stop(mut self) -> Option<SqliteStore> {
        let _ = self.jobs.send(Job::Stop);
        self.thread.take().and_then(|thread| thread.join().ok())
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        let _ = self.jobs.send(Job::Stop);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run(mut store: SqliteStore, how: GroupCommit, inbox: Receiver<Job>) -> SqliteStore {
    // A store with no file has no log. One whose keeper cannot start still
    // commits: SQLite's own checkpoints go on.
    let keeper = (how.empty_log_over > 0)
        .then(|| store.path())
        .flatten()
        .and_then(|path| LogKeeper::start(&path, LogKeeping { over: how.empty_log_over, ..LogKeeping::default() }, |_| {}).ok());
    commit_groups(&mut store, how, inbox, keeper.as_ref());
    // Nobody waits any more: what is left in the log is folded back.
    if let Some(keeper) = keeper {
        keeper.finish();
    }
    store
}

fn commit_groups(store: &mut SqliteStore, how: GroupCommit, inbox: Receiver<Job>, keeper: Option<&LogKeeper>) {
    let mut groups = Groups::default();
    // A job that is not a command, met while a group was being gathered.
    let mut held: Option<Job> = None;
    loop {
        let job = match held.take() {
            Some(job) => job,
            None => match inbox.recv() {
                Ok(job) => job,
                Err(_) => return,
            },
        };
        match job {
            Job::Stop => return,
            Job::Tick { now, answer } => {
                let _ = answer.send(store.tick(now));
            }
            Job::Groups { answer } => {
                let _ = answer.send(groups);
            }
            Job::Apply {
                command,
                now,
                answer,
            } => {
                let mut commands = vec![command];
                let mut answers = vec![answer];
                let mut at = now;
                let until = Instant::now() + how.gather;
                while commands.len() < how.at_most.max(1) {
                    let next = match inbox.try_recv() {
                        Ok(job) => Some(job),
                        Err(TryRecvError::Disconnected) => None,
                        Err(TryRecvError::Empty) => {
                            let left = until.saturating_duration_since(Instant::now());
                            if left.is_zero() {
                                None
                            } else {
                                inbox.recv_timeout(left).ok()
                            }
                        }
                    };
                    match next {
                        Some(Job::Apply {
                            command,
                            now,
                            answer,
                        }) => {
                            at = at.max(now);
                            commands.push(command);
                            answers.push(answer);
                        }
                        Some(other) => {
                            held = Some(other);
                            break;
                        }
                        None => break,
                    }
                }
                // One commit for the group. It returns when the group is on
                // disk, and only then is anyone answered.
                let results = store.apply_all(&commands, at);
                groups.groups += 1;
                groups.commands += commands.len() as u64;
                groups.largest = groups.largest.max(commands.len());
                for (answer, result) in answers.into_iter().zip(results) {
                    let _ = answer.send(result);
                }
                // Everyone is answered. A log grown past its size is
                // emptied beside the writer, which goes on to the next
                // group at once.
                if let Some(keeper) = keeper {
                    keeper.look(store);
                }
            }
        }
    }
}

// ------------------------------------------------------------ the log kept

/// How a [`LogKeeper`] goes about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LogKeeping {
    /// The size, in bytes, past which the log is folded back and emptied.
    pub over: u64,
    /// The size at or past which a log that cannot be emptied is warned of.
    pub high_water: u64,
    /// A log that could not be emptied for this long is warned of, whatever
    /// its size; and how long before it is warned of again.
    pub pinned_for: Duration,
    /// The least time between two passes.
    pub rest: Duration,
    /// How long after a pass a reader or the writer kept from finishing the
    /// next one is, doubled for each one more that got no further, up to
    /// `retry_most`.
    pub retry_first: Duration,
    pub retry_most: Duration,
}

impl Default for LogKeeping {
    fn default() -> Self {
        LogKeeping {
            over: 64 * 1024 * 1024,
            high_water: 256 * 1024 * 1024,
            pinned_for: Duration::from_secs(60),
            rest: Duration::from_millis(250),
            retry_first: Duration::from_millis(500),
            retry_most: Duration::from_secs(10),
        }
    }
}

/// What one pass of a [`LogKeeper`] did. Being kept from finishing
/// (`busy`, or fewer frames folded back than there are) and failing
/// (`error`) are told apart.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LogPass {
    /// The log's size before the pass and after it.
    pub wal_bytes: u64,
    pub wal_bytes_after: u64,
    /// What the passive checkpoint did, and how long it took.
    pub passive: Option<Checkpointed>,
    pub passive_ms: u64,
    /// What cutting the log did, when it was tried: only once a passive
    /// checkpoint folded every frame back.
    pub truncate: Option<Checkpointed>,
    pub truncate_ms: u64,
    /// SQLite's own words, when a step failed.
    pub error: Option<String>,
    /// How long the log has been past its size without being emptied.
    pub pinned_ms: u64,
    /// Whether to warn of it now: past the high-water mark, or pinned too
    /// long; said again only every [`LogKeeping::pinned_for`].
    pub warn: bool,
    /// When the next pass is, when one is owed.
    pub retry_in_ms: Option<u64>,
}

impl LogPass {
    /// Whether the log was emptied.
    pub fn emptied(&self) -> bool {
        self.truncate.is_some_and(|done| !done.busy)
    }
}

/// What a [`LogKeeper`] has done so far.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LogKept {
    pub passes: u64,
    /// Passes that emptied the log; that were kept from it; that failed.
    pub emptied: u64,
    pub held_back: u64,
    pub failed: u64,
    pub last: Option<LogPass>,
}

/// Keeps the log beside a store's file from growing without end, on a
/// thread and a connection of its own, one pass at a time.
///
/// The writer only says the log is past its size ([`LogKeeper::look`]) and
/// goes on: however often it does, one pass is owed. A pass folds back what
/// no reader needs (passive: no commit waits for it), and only once that
/// took in every frame does it try to cut the log, waiting for no lock. A
/// pass a reader kept from finishing is made again after a wait that
/// doubles while it gets no further, so a pinned log costs next to nothing,
/// and progress resumes by itself once the reader is done.
pub struct LogKeeper {
    over: u64,
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

#[derive(Default)]
struct Shared {
    asked: Mutex<Asked>,
    wake: Condvar,
    kept: Mutex<LogKept>,
}

#[derive(Default)]
struct Asked {
    look: bool,
    stop: bool,
}

fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

impl LogKeeper {
    /// Starts keeping the log beside the store at `path`. `told` hears of
    /// every pass, on the keeper's thread. The connection is opened at the
    /// first pass, never for a log that stays small.
    pub fn start(path: &Path, how: LogKeeping, told: impl Fn(&LogPass) + Send + 'static) -> Result<LogKeeper, StoreError> {
        let shared = Arc::new(Shared::default());
        let (at, seen) = (path.to_path_buf(), shared.clone());
        let thread = thread::Builder::new()
            .name("pill-record-log".into())
            .spawn(move || keep_log(at, how, &seen, &told))
            .map_err(|error| StoreError::Other(format!("the log's keeper did not start: {error}")))?;
        Ok(LogKeeper { over: how.over, shared, thread: Some(thread) })
    }

    /// Asks for a pass when the store's log is past its size. Returns at
    /// once; asked again before the pass, it is the same one.
    pub fn look(&self, store: &SqliteStore) {
        if store.log_size() > self.over {
            let mut asked = held(&self.shared.asked);
            if !asked.look {
                asked.look = true;
                self.shared.wake.notify_one();
            }
        }
    }

    /// What it has done so far.
    pub fn kept(&self) -> LogKept {
        held(&self.shared.kept).clone()
    }

    /// Stops it, once a last pass over a log past its size is made.
    pub fn finish(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        held(&self.shared.asked).stop = true;
        self.shared.wake.notify_one();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for LogKeeper {
    fn drop(&mut self) {
        self.stop();
    }
}

fn log_bytes(path: &Path) -> u64 {
    let mut log = path.as_os_str().to_owned();
    log.push("-wal");
    std::fs::metadata(PathBuf::from(log)).map_or(0, |log| log.len())
}

fn keep_log(path: PathBuf, how: LogKeeping, shared: &Shared, told: &dyn Fn(&LogPass)) {
    let mut conn: Option<Connection> = None;
    // When the next pass owed is (none owed: None), and the earliest any is.
    let mut due: Option<Instant> = None;
    let mut rested = Instant::now();
    let mut wait = how.retry_first;
    let mut folded = 0;
    let mut pinned_since: Option<Instant> = None;
    let mut warned: Option<Instant> = None;
    loop {
        let stopping = {
            let mut asked = held(&shared.asked);
            loop {
                if asked.stop {
                    break true;
                }
                // A look asked for while a pass is owed waits for that one:
                // it never brings a pass that was kept from finishing nearer.
                let at = match (due, asked.look) {
                    (Some(due), _) => due,
                    (None, true) => rested,
                    (None, false) => {
                        asked = shared.wake.wait(asked).unwrap_or_else(PoisonError::into_inner);
                        continue;
                    }
                };
                let left = at.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    asked.look = false;
                    break false;
                }
                asked = shared.wake.wait_timeout(asked, left).unwrap_or_else(PoisonError::into_inner).0;
            }
        };
        let size = log_bytes(&path);
        if size <= how.over {
            if stopping {
                return;
            }
            (due, pinned_since, warned, wait) = (None, None, None, how.retry_first);
            continue;
        }
        let mut pass = LogPass { wal_bytes: size, ..LogPass::default() };
        if let Err(error) = one_pass(&path, &mut conn, &mut pass) {
            pass.error = Some(error.to_string());
            // Opened afresh for the next one.
            conn = None;
        }
        pass.wal_bytes_after = log_bytes(&path);
        let now = Instant::now();
        rested = now + how.rest;
        if pass.emptied() {
            (due, pinned_since, warned, wait, folded) = (None, None, None, how.retry_first, 0);
        } else {
            let since = *pinned_since.get_or_insert(now);
            pass.pinned_ms = u64::try_from(now.duration_since(since).as_millis()).unwrap_or(u64::MAX);
            let sustained = now.duration_since(since) >= how.pinned_for;
            pass.warn = (pass.wal_bytes_after >= how.high_water || sustained) && warned.is_none_or(|at| now.duration_since(at) >= how.pinned_for);
            if pass.warn {
                warned = Some(now);
            }
            // Further than the last pass, though not to the end: the
            // readers are moving on, and so is this. A log started again
            // from its beginning counts from there.
            let done = pass.passive.map_or(folded, |done| done.checkpointed_frames);
            if done != folded && pass.truncate.is_none() && pass.error.is_none() {
                wait = how.retry_first;
            }
            folded = done;
            let next = wait.max(how.rest);
            pass.retry_in_ms = Some(u64::try_from(next.as_millis()).unwrap_or(u64::MAX));
            due = Some(now + next);
            wait = (wait * 2).min(how.retry_most);
        }
        {
            let mut kept = held(&shared.kept);
            kept.passes += 1;
            match (pass.emptied(), pass.error.is_some()) {
                (true, _) => kept.emptied += 1,
                (_, true) => kept.failed += 1,
                _ => kept.held_back += 1,
            }
            kept.last = Some(pass.clone());
        }
        told(&pass);
        if stopping {
            return;
        }
    }
}

/// One pass over the log: folded back passively, then, with every frame in
/// the store's file, cut to nothing. It waits for no lock.
fn one_pass(path: &Path, conn: &mut Option<Connection>, pass: &mut LogPass) -> rusqlite::Result<()> {
    let conn = match conn {
        Some(conn) => conn,
        None => {
            // Never made: a store whose file went is not brought back empty.
            let opened = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
            opened.busy_timeout(Duration::ZERO)?;
            opened.execute_batch("PRAGMA synchronous = NORMAL; PRAGMA cache_size = -1024;")?;
            conn.insert(opened)
        }
    };
    let ms = |at: Instant| u64::try_from(at.elapsed().as_millis()).unwrap_or(u64::MAX);
    let at = Instant::now();
    let passive = checkpoint_on(conn, Checkpoint::Passive);
    pass.passive_ms = ms(at);
    let passive = passive?;
    pass.passive = Some(passive);
    if passive.complete() {
        let at = Instant::now();
        let cut = checkpoint_on(conn, Checkpoint::Truncate);
        pass.truncate_ms = ms(at);
        pass.truncate = Some(cut?);
    }
    Ok(())
}
